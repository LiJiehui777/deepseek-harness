/** Compile the current editor format into the versioned, layout-independent execution graph. */
import { mappingDependencies, workflowGraphSchema, workflowNodeSchema } from '@deepseek-ai/dsh-business-workflow-core'
import type { WorkflowBinding, WorkflowGraphV2, WorkflowNodeV2, WorkflowSideEffect } from '@deepseek-ai/dsh-business-workflow-core'
import { upstreamNodeIds, upstreamNodes, validateDraft, validateNodeConfig } from '../shared/draft.ts'
import type { DraftNode, WorkflowDraft } from '../shared/types.ts'
import { analysisOutputSchema } from './agent.ts'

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
    case 'end': return { ...identity, kind: 'end',
      ...(node.outputMappingJson?.trim() ? { outputMappingJson: node.outputMappingJson } : {}) }
    case 'action': return { ...identity, input, kind: 'action', action: node.action,
      ...(node.paramsJson?.trim() ? { paramsJson: node.paramsJson } : {}),
      ...(node.bindingsJson?.trim() ? { bindingsJson: node.bindingsJson } : {}),
      sideEffect: policy?.actionSideEffect(node.action) }
    case 'agent': return { ...identity, input, kind: 'agent', instruction: node.instruction,
      ...(node.bindingsJson?.trim() ? { bindingsJson: node.bindingsJson } : {}),
      ...(node.outputSchemaJson?.trim() ? { outputSchemaJson: node.outputSchemaJson } : {}) }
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
  for (const node of graph.nodes) assertNodeData(node, upstreamNodeIds(draft, node.id))
  if (policy?.requireHumanBeforeWrite !== false) assertReviewedWrites(graph)
  return graph
}

function assertNodeData(node: WorkflowNodeV2, allowed: ReadonlySet<string>): void {
  if (node.kind === 'agent' && node.outputSchemaJson !== undefined) analysisOutputSchema(node.outputSchemaJson)
  const mapping = node.kind === 'action' || node.kind === 'agent' ? node.bindingsJson
    : node.kind === 'end' ? node.outputMappingJson : undefined
  if (mapping === undefined) return
  for (const dependency of mappingDependencies(mapping)) {
    if (!allowed.has(dependency)) throw new Error('WORKFLOW_BINDING_NOT_UPSTREAM')
  }
}

/**
 * Compile just the selected trial node and its ancestor references.
 * @param draft - editor graph, which can have unconnected successors.
 * @param id - selected node id.
 * @returns the node and ancestor ids admitted as trial sample keys.
 */
export function compileTrialNode(draft: WorkflowDraft, id: string) {
  const node = draft.nodes.find(value => value.id === id)
  if (!node) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
  const upstream = upstreamNodes(draft, id)
  if (upstream.cyclic) throw new Error('WORKFLOW_TRIAL_UPSTREAM_CYCLE')
  const issues = validateNodeConfig(node, upstream.ids)
  if (issues.includes('source')) throw new Error('WORKFLOW_BINDING_NOT_UPSTREAM')
  if (issues.length) throw new Error('WORKFLOW_NODE_DATA_INVALID')
  const compiled = workflowNodeSchema.parse(convertNode(node))
  assertNodeData(compiled, upstream.ids)
  return { node: compiled, upstream: upstream.ids }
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
