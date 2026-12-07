/** Compile the current editor format into the versioned, layout-independent execution graph. */
import { workflowGraphSchema } from '@deepseek-ai/dsh-business-workflow-core'
import type { WorkflowBinding, WorkflowGraphV2, WorkflowNodeV2, WorkflowSideEffect } from '@deepseek-ai/dsh-business-workflow-core'
import { validateDraft } from '../shared/draft.ts'
import type { DraftNode, WorkflowDraft } from '../shared/types.ts'

interface CompilePolicy {
  actionSideEffect(id: string): WorkflowSideEffect | undefined
  requireHumanBeforeWrite: boolean
}

function convertNode(node: DraftNode, policy?: CompilePolicy): WorkflowNodeV2 {
  const identity = { id: node.id, name: node.name }
  const path = node.field ? node.field.split('.') : []
  const input: WorkflowBinding = node.source ? { from: 'node', nodeId: node.source, path } : { from: 'inputs', path }
  switch (node.kind) {
    case 'start': return { ...identity, kind: 'start' }
    case 'end': return { ...identity, kind: 'end' }
    case 'action': return { ...identity, input, kind: 'action', action: node.action,
      ...(node.paramsJson?.trim() ? { paramsJson: node.paramsJson } : {}),
      sideEffect: policy?.actionSideEffect(node.action) }
    case 'agent': return { ...identity, input, kind: 'agent', instruction: node.instruction }
    case 'human': return { ...identity, input, kind: 'human' }
    case 'wait': return { ...identity, input, kind: 'wait' }
    case 'condition': {
      const expected = node.operator === 'exists' ? null : JSON.parse(node.expected) as unknown
      if (expected !== null && typeof expected !== 'boolean' && typeof expected !== 'number' && typeof expected !== 'string') {
        throw new Error('CONDITION_EXPECTS_JSON_SCALAR')
      }
      return { ...identity, input, kind: 'condition', operator: node.operator, expected }
    }
  }
}

/**
 * Convert an existing draft after validating the same acyclic subset admitted by Flowable.
 * @param draft - parsed editor draft.
 * @param policy - current action effects and the deployment's approval requirement.
 * @returns a validated graph that can be pinned in a TypeScript runtime checkpoint.
 */
export function compileTypescript(draft: WorkflowDraft, policy?: CompilePolicy): WorkflowGraphV2 {
  const issues = validateDraft(draft)
  if (issues.length) throw new Error(`INVALID_DRAFT: ${issues.map(issue => issue.code).join(', ')}`)
  const edges: WorkflowGraphV2['edges'] = []
  for (const node of draft.nodes) {
    if (node.kind === 'end') continue
    if (node.kind === 'condition') {
      edges.push({ source: node.id, target: node.next, on: 'true' })
      edges.push({ source: node.id, target: node.otherwise, on: 'false' })
    } else {
      edges.push({ source: node.id, target: node.next, on: 'next' })
    }
  }
  const graph = workflowGraphSchema.parse({ schemaVersion: 2, requireHumanBeforeWrite: policy?.requireHumanBeforeWrite,
    nodes: draft.nodes.map(node => convertNode(node, policy)), edges })
  if (policy?.requireHumanBeforeWrite !== false) assertReviewedWrites(graph)
  return graph
}

function assertReviewedWrites(graph: WorkflowGraphV2): void {
  const start = graph.nodes.find(node => node.kind === 'start')
  if (!start) return
  const pending = [start.id]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    const node = graph.nodes.find(node => node.id === id)
    if (node?.kind === 'human') continue
    if (node?.kind === 'action' && node.sideEffect === 'write') throw new Error(`WORKFLOW_WRITE_APPROVAL_REQUIRED: ${node.name}`)
    pending.push(...graph.edges.filter(edge => edge.source === id).map(edge => edge.target))
  }
}
