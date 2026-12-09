/** Read-only projection of the execution evidence available in the workbench. */
import { resolveBinding, resolveNodeInput } from '@deepseek-ai/dsh-business-workflow-core/control-wire'
import type { WorkflowBinding, WorkflowValues } from '@deepseek-ai/dsh-business-workflow-core'
import { outletsOf, type WorkflowOutlet } from '../shared/draft-controls.ts'
import type { ProcessDetail } from '../shared/runtime.ts'
import type { DraftNode, WorkflowDraft } from '../shared/types.ts'
import { canvasRouteId, type CanvasNodeStatus } from './WorkflowCanvas.tsx'

interface RunEvidence {
  statuses: ReadonlyMap<string, CanvasNodeStatus>
  results: ReadonlyMap<string, string>
  routes: ReadonlySet<string>
  values: WorkflowValues
  reworked: boolean
}

function property(value: unknown, name: string): unknown {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, name)
    ? (value as Record<string, unknown>)[name] : undefined
}

function reachedOutlets(node: DraftNode, value: unknown, reached: ReadonlyMap<string, CanvasNodeStatus>): WorkflowOutlet[] {
  const targets = outletsOf(node).filter(edge => reached.has(edge.target))
  if (node.kind !== 'condition') return targets.map(edge => edge.outlet)
  const matched = property(value, 'matchedCaseId')
  const result = property(value, 'result')
  if (typeof matched === 'string') return targets.filter(edge => edge.outlet === 'case:' + matched).map(edge => edge.outlet)
  if (typeof result === 'boolean') return targets.filter(edge => edge.outlet === (result ? 'next' : 'otherwise')).map(edge => edge.outlet)
  return targets.length === 1 ? targets.map(edge => edge.outlet) : []
}

/** Project statuses and routes backed by the saved execution data. */
export function projectRun(run: ProcessDetail, draft: WorkflowDraft): RunEvidence {
  const statuses = new Map<string, CanvasNodeStatus>(run.completed.map(id => [id, 'done']))
  for (const item of run.items) {
    statuses.set(item.nodeId, item.status === 'failed' || item.status === 'unavailable' ? 'failed'
      : item.kind === 'human' && item.status === 'waiting' ? 'review'
        : item.status === 'executing' ? 'running' : 'waiting')
  }
  const results = new Map(run.results.map(({ nodeId, json }) => [nodeId, json]))
  const values: WorkflowValues = { inputs: JSON.parse(run.inputJson), output: (nodeId) => {
    const json = results.get(nodeId)
    return json === undefined ? undefined : JSON.parse(json) as unknown
  } }
  const routes = new Set<string>()
  for (const node of draft.nodes) {
    if (statuses.get(node.id) !== 'done') continue
    const value = node.kind === 'condition' ? values.output(node.id) : undefined
    for (const outlet of reachedOutlets(node, value, statuses)) routes.add(canvasRouteId(node.id, outlet))
  }
  let reworked = false
  const decisions = new Set(draft.nodes.filter(node => node.rejectAction === 'rework').map(node => node.id))
  for (const item of run.outputHistory ?? []) {
    if (!decisions.has(item.nodeId) || property(JSON.parse(item.json), 'decision') !== 'rework') continue
    routes.add(canvasRouteId(item.nodeId, 'rework'))
    reworked = true
  }
  return { statuses, results, routes, values, reworked }
}

/** Recover the selected step input where the persisted evidence determines it. */
export function selectedStepInput(node: DraftNode, run: RunEvidence): unknown {
  if (!run.statuses.has(node.id)) return undefined
  if (node.kind === 'start') return run.values.inputs
  if (node.kind === 'parallel' || node.kind === 'join' || node.kind === 'end' || node.cases?.length) return undefined
  const binding: WorkflowBinding = node.source ? { from: 'node', nodeId: node.source, path: node.field ? node.field.split('.') : [] }
    : { from: 'inputs', path: node.field ? node.field.split('.') : [] }
  const value = node.kind === 'human' || node.kind === 'wait' ? property(run.values.output(node.id), 'result') : undefined
  if (value !== undefined) return value
  // After a return, saved current values may belong to a different visit from the selected result.
  if (run.reworked && run.statuses.get(node.id) === 'done') return undefined
  try {
    if (node.kind === 'foreach') return resolveBinding(node.itemsSource ?? binding, run.values.inputs, run.values.output)
    if (node.kind === 'agent' || node.kind === 'action') return resolveNodeInput({
      kind: node.kind, id: node.id, name: node.name, input: binding, action: node.action, instruction: node.instruction,
      paramsJson: node.paramsJson?.trim() || undefined, bindingsJson: node.bindingsJson?.trim() || undefined,
    }, run.values)
    return resolveBinding(binding, run.values.inputs, run.values.output)
  } catch {
    return undefined
  }
}

/** Display the first six characters of the engine identity without its prefix. */
export function shortRunId(id: string): string {
  return '#' + id.replace(/^ts-/u, '').slice(0, 6)
}
