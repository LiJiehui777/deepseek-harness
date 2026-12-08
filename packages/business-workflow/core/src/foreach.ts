/** Shared loop admission and item binding for the scheduler and single-node trials. */
import type { ExecutableWorkflowNode, WorkflowNodeV3 } from './index.ts'
import { evaluateMapping, mergeWorkflowParams, resolveBinding, type WorkflowValues } from './data-flow.ts'

/** Runtime configuration of one ordered collection loop. */
export type ForeachNode = Extract<WorkflowNodeV3, { kind: 'foreach' }>

/**
 * Read the pinned collection and apply its explicit overflow policy.
 * @param node - current loop configuration.
 * @param values - committed run inputs and upstream outputs.
 * @returns bounded collection in its original order.
 */
export function foreachItems(node: ForeachNode, values: WorkflowValues): unknown[] {
  const items = resolveBinding(node.itemsSource, values.inputs, id => values.output(id))
  if (!Array.isArray(items)) throw new Error('WORKFLOW_FOREACH_ARRAY_REQUIRED')
  if (items.length > node.maxIterations && node.overflowPolicy !== 'truncate') throw new Error('WORKFLOW_FOREACH_LIMIT_EXCEEDED')
  return items.slice(0, node.maxIterations)
}

/**
 * Use the existing execution seam for the loop's single selected body.
 * @param node - current loop.
 * @returns an equivalent executable action or analysis node.
 */
export function foreachBody(node: ForeachNode): ExecutableWorkflowNode {
  const shared = { id: node.id, name: node.name, input: node.itemsSource, bindingsJson: node.itemBindingsJson }
  if (node.bodyKind === 'agent') {
    if (!node.instruction) throw new Error('WORKFLOW_FOREACH_BODY_REQUIRED')
    return { ...shared, kind: 'agent', instruction: node.instruction, outputSchemaJson: node.outputSchemaJson }
  }
  if (!node.action) throw new Error('WORKFLOW_FOREACH_BODY_REQUIRED')
  return { ...shared, kind: 'action', action: node.action, paramsJson: node.paramsJson, sideEffect: node.sideEffect }
}

/**
 * Bind one item to the body; without explicit parameters the item is the input.
 * @param node - loop configuration.
 * @param values - admitted inputs and upstream outputs.
 * @param item - the current collection element.
 * @param index - zero-based position.
 * @returns body payload.
 */
export function foreachInput(node: ForeachNode, values: WorkflowValues, item: unknown, index: number): unknown {
  const bindings = node.itemBindingsJson
    ? evaluateMapping(node.itemBindingsJson, { ...values, loop: { item, index } }, ['item', 'index', 'feedback'])
    : undefined
  return node.paramsJson ? mergeWorkflowParams(node.paramsJson, bindings) : bindings ?? item
}
