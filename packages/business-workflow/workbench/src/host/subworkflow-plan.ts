/** Resolve and pin a bounded dependency closure before admitting a native run. */
import { subworkflowActionPrefix, workflowGraphSchema } from '@deepseek-ai/dsh-business-workflow-core'
import type { WorkflowGraph } from '@deepseek-ai/dsh-business-workflow-core'
import type { NativeSubworkflow } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import type { WorkflowPublication } from '../shared/runtime.ts'
import type { WorkflowDraft } from '../shared/types.ts'
import type { WorkflowSubPluginHost } from './subplugin-host.ts'
import { compileTypescript } from './typescript-graph.ts'

/** Old native publications keep the read effects of their original graph. */
export function publishedGraph(draft: WorkflowDraft, publication: WorkflowPublication): WorkflowGraph {
  return publication.executionGraphJson === undefined ? compileTypescript(draft)
    : workflowGraphSchema.parse(JSON.parse(publication.executionGraphJson) as unknown)
}

/** Reject cycles or changes to side effects, then return each exact child definition once. */
export function pinSubworkflows(host: WorkflowSubPluginHost, workflowId: string, graph: WorkflowGraph,
  limit: number): Record<string, NativeSubworkflow> | undefined {
  const nested = host.nestable()
  const definitions = new Map<string, NativeSubworkflow>()
  const path = new Set<string>()
  const heights = new Map<string, number>()
  const rootAction = subworkflowActionPrefix + host.slug(workflowId)
  const visit = (current: WorkflowGraph, id: string, depth: number): number => {
    const savedHeight = heights.get(id)
    if (savedHeight !== undefined) {
      if (depth + savedHeight > limit) throw new Error('WORKFLOW_SUBWORKFLOW_DEPTH')
      return savedHeight
    }
    let height = 0
    path.add(id)
    for (const node of current.nodes) {
      if ((node.kind !== 'action' && node.kind !== 'foreach') || !node.action?.startsWith(subworkflowActionPrefix)) continue
      const child = nested.get(node.action)
      if (node.action === rootAction || (child && path.has(child.settings.workflowId))) throw new Error('WORKFLOW_SUBWORKFLOW_CYCLE')
      if (!child) throw new Error('WORKFLOW_SUBWORKFLOW_UNAVAILABLE')
      if (depth >= limit) throw new Error('WORKFLOW_SUBWORKFLOW_DEPTH')
      const { draft, publication } = child
      const sideEffect = host.effect(child)
      if (node.sideEffect !== sideEffect) throw new Error('WORKFLOW_ACTION_POLICY_CHANGED')
      const pinned = definitions.get(node.action) ?? { name: draft.name, draftJson: publication.draftJson,
        workflowId: draft.id, workflowVersion: publication.version, graph: publishedGraph(draft, publication), sideEffect }
      definitions.set(node.action, pinned)
      height = Math.max(height, visit(pinned.graph, draft.id, depth + 1) + 1)
    }
    path.delete(id)
    heights.set(id, height)
    return height
  }
  visit(graph, workflowId, 0)
  if (!definitions.size) return undefined
  const snapshot = Object.fromEntries(definitions)
  if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 2 * 1024 * 1024) throw new Error('WORKFLOW_SUBWORKFLOW_SNAPSHOT_TOO_LARGE')
  return snapshot
}
