/** Compile a versioned native execution graph from the layout-independent draft. */
import { conditionRuleSchema, mappingDependencies, workflowGraphV2Schema, workflowGraphV3Schema, workflowNodeSchema,
  workflowNodeV3Schema } from '@deepseek-ai/dsh-business-workflow-core'
import type { WorkflowBinding, WorkflowGraph, WorkflowNode, WorkflowNodeV3, WorkflowSideEffect } from '@deepseek-ai/dsh-business-workflow-core'
import { outletsOf, usesExtendedWorkflow } from '../shared/draft-controls.ts'
import { upstreamNodeIds, upstreamNodes, validateDraft, validateNodeConfig } from '../shared/draft.ts'
import type { DraftNode, WorkflowDraft } from '../shared/types.ts'
import { analysisOutputSchema } from './agent.ts'

interface CompilePolicy {
  actionSideEffect(id: string): WorkflowSideEffect | undefined
  requireHumanBeforeWrite: boolean
}
type Edge = WorkflowGraph['edges'][number]
type Human = Extract<WorkflowNodeV3, { kind: 'human' }>
type Fork = Extract<WorkflowNodeV3, { kind: 'parallel' }>

function convertNode(node: DraftNode, extended: boolean, policy?: CompilePolicy): WorkflowNodeV3 {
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
    case 'human': return { ...identity, input, kind: 'human', rejectAction: node.rejectAction, rejectTargetNodeId: node.rejectTargetNodeId,
      maxReworks: node.maxReworks, requireCommentOnReject: node.requireCommentOnReject, reviewFields: node.reviewFields }
    case 'wait': return { ...identity, input, kind: 'wait',
      ...(node.callbackCredentialRef?.trim() ? { callbackCredentialRef: node.callbackCredentialRef.trim() } : {}) }
    case 'condition': {
      const cases = node.cases?.length ? node.cases.map(({ next: _next, ...branch }) => branch) : undefined
      const expected: unknown = cases || ['exists', 'not_exists', 'is_empty', 'not_empty'].includes(node.operator) ? null : JSON.parse(node.expected)
      if (!extended) return workflowNodeSchema.parse({ ...identity, input, kind: 'condition', operator: node.operator, expected })
      const rule = conditionRuleSchema.parse({ input, operator: node.operator, expected })
      return { ...identity, input, kind: 'condition', operator: rule.operator, expected: rule.expected, ...(cases && { cases }) }
    }
    case 'foreach': return { ...identity, kind: 'foreach', itemsSource: node.itemsSource ?? input, maxIterations: node.maxIterations ?? 20,
      overflowPolicy: node.overflowPolicy ?? 'fail', onItemError: node.onItemError ?? 'stop', bodyKind: node.bodyKind ?? 'action',
      ...(node.bodyKind === 'agent' ? { instruction: node.instruction, outputSchemaJson: node.outputSchemaJson }
        : { action: node.action, paramsJson: node.paramsJson, sideEffect: policy?.actionSideEffect(node.action) }),
      itemBindingsJson: node.itemBindingsJson }
    case 'parallel': return { ...identity, kind: 'parallel',
      branches: (node.branches ?? []).map(({ next: _next, ...branch }) => branch), joinNodeId: node.joinNodeId ?? '' }
    case 'join': return { ...identity, kind: 'join', parallelNodeId: node.parallelNodeId ?? '', onBranchError: node.onBranchError }
  }
}

function forward(graph: WorkflowGraph, id: string): Edge[] {
  return graph.edges.filter(edge => edge.source === id && edge.on !== 'rework')
}

function reached(origin: string, walk: (id: string) => string[], stop?: string): Set<string> {
  const open = [origin]
  const nodes = new Set<string>()
  while (open.length) {
    const id = open.pop()
    if (id === undefined || nodes.has(id)) continue
    nodes.add(id)
    if (id !== stop) open.push(...walk(id))
  }
  return nodes
}

/** Action dependencies for publication, including a foreach body's pinned subworkflow. */
export function workflowActionIds(draft: WorkflowDraft): string[] {
  return [...new Set(draft.nodes.flatMap(node =>
    node.kind === 'action' || (node.kind === 'foreach' && node.bodyKind !== 'agent') ? [node.action] : []))].sort()
}

/**
 * Compile a complete editor graph and validate routing and write approvals.
 * @param draft - parsed editor draft.
 * @param policy - provider side effects and approval requirements.
 * @returns complete and pinned V2 or V3 execution graph.
 */
export function compileTypescript(draft: WorkflowDraft, policy?: CompilePolicy): WorkflowGraph {
  const issues = validateDraft(draft)
  if (issues.length) throw new Error(`INVALID_DRAFT: ${issues.map(issue => issue.code).join(', ')}`)
  const extended = draft.nodes.some(usesExtendedWorkflow)
  const edges: Edge[] = draft.nodes.flatMap(node => outletsOf(node).map(({ outlet, target }): Edge => ({
    source: node.id, target, on: outlet === 'otherwise' ? 'false' : outlet === 'next' ? node.kind === 'condition' ? 'true' : 'next' : outlet,
  })))
  for (const node of draft.nodes) {
    if (node.kind === 'human' && node.rejectAction === 'rework' && node.rejectTargetNodeId) {
      edges.push({ source: node.id, target: node.rejectTargetNodeId, on: 'rework' })
    }
  }
  const nodes = draft.nodes.map((node) => {
    const converted = convertNode(node, extended, policy)
    // The older strict human schema owns exactly the identity and input.
    if (!extended && converted.kind === 'human') return {
      id: converted.id, name: converted.name, input: converted.input, kind: converted.kind,
    }
    return converted
  })
  const data = { requireHumanBeforeWrite: policy?.requireHumanBeforeWrite, nodes, edges }
  const graph = extended ? workflowGraphV3Schema.parse({ schemaVersion: 3, ...data })
    : workflowGraphV2Schema.parse({ schemaVersion: 2, ...data })
  for (const node of graph.nodes) assertNodeData(node, upstreamNodeIds(draft, node.id), graph.schemaVersion === 3)
  const regions = validateParallel(graph)
  for (const node of graph.nodes) if (node.kind === 'human' && 'rejectAction' in node) validateRework(graph, node, regions)
  if (policy?.requireHumanBeforeWrite !== false) assertReviewedWrites(graph)
  return graph
}

function compareInputs(rule: { operator: string; expected?: unknown }): void {
  if (['gt', 'gte', 'lt', 'lte'].includes(rule.operator) && typeof rule.expected !== 'number') {
    throw new Error('WORKFLOW_CONDITION_NUMBER_REQUIRED')
  }
  if (['in', 'not_in'].includes(rule.operator) && !Array.isArray(rule.expected)) throw new Error('WORKFLOW_CONDITION_ARRAY_REQUIRED')
  if (['starts_with', 'ends_with'].includes(rule.operator) && typeof rule.expected !== 'string') {
    throw new Error('WORKFLOW_CONDITION_TEXT_REQUIRED')
  }
}

function assertNodeData(node: WorkflowNode, allowed: ReadonlySet<string>, extended: boolean): void {
  const upstream = (input: WorkflowBinding): void => {
    if (input.from === 'node' && !allowed.has(input.nodeId)) throw new Error('WORKFLOW_BINDING_NOT_UPSTREAM')
  }
  if (node.kind === 'condition') {
    if ('cases' in node && node.cases) {
      if (new Set(node.cases.map(item => item.id)).size !== node.cases.length) throw new Error('WORKFLOW_CONDITION_DUPLICATE_CASE')
      for (const branch of node.cases) for (const rule of branch.rules) { upstream(rule.input); compareInputs(rule) }
    } else { upstream(node.input); compareInputs(node) }
  }
  if (node.kind === 'human' && 'reviewFields' in node && node.reviewFields) {
    const names = new Set(node.reviewFields.map(field => field.name))
    if (names.size !== node.reviewFields.length || ['__proto__', 'constructor', 'prototype'].some(name => names.has(name))) {
      throw new Error('WORKFLOW_REVIEW_FIELDS_INVALID')
    }
  }
  if (node.kind === 'foreach') {
    upstream(node.itemsSource)
    if (node.bodyKind === 'agent' ? !node.instruction?.trim() : !node.action) throw new Error('WORKFLOW_FOREACH_BODY_REQUIRED')
  }
  if ((node.kind === 'agent' || node.kind === 'foreach') && node.outputSchemaJson !== undefined) analysisOutputSchema(node.outputSchemaJson)
  const mapping = node.kind === 'action' || node.kind === 'agent' ? node.bindingsJson
    : node.kind === 'end' ? node.outputMappingJson : node.kind === 'foreach' ? node.itemBindingsJson : undefined
  if (mapping === undefined) return
  const roots = node.kind === 'foreach' ? ['item', 'index', 'feedback'] as const : extended ? ['feedback'] as const : []
  for (const dependency of mappingDependencies(mapping, roots)) {
    if (!allowed.has(dependency)) throw new Error('WORKFLOW_BINDING_NOT_UPSTREAM')
  }
}

/**
 * Validate a selected node and its possible inputs without requiring successors.
 * @param draft - possibly incomplete editor data.
 * @param id - trial node.
 * @returns validated trial configuration and allowed sample sources.
 */
export function compileTrialNode(draft: WorkflowDraft, id: string) {
  const node = draft.nodes.find(value => value.id === id)
  if (!node) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
  const upstream = upstreamNodes(draft, id)
  if (upstream.cyclic) throw new Error('WORKFLOW_TRIAL_UPSTREAM_CYCLE')
  const issues = validateNodeConfig(node, upstream.ids)
  if (issues.includes('source')) throw new Error('WORKFLOW_BINDING_NOT_UPSTREAM')
  if (issues.length) throw new Error('WORKFLOW_NODE_DATA_INVALID')
  const extended = usesExtendedWorkflow(node)
  const converted = convertNode(node, extended)
  const input = !extended && converted.kind === 'human' ? {
    id: converted.id, name: converted.name, input: converted.input, kind: converted.kind,
  } : converted
  const compiled = extended ? workflowNodeV3Schema.parse(input) : workflowNodeSchema.parse(input)
  assertNodeData(compiled, upstream.ids, extended)
  return { node: compiled, upstream: upstream.ids, extended }
}

function writeNode(node: WorkflowNode | undefined): boolean {
  return (node?.kind === 'action' || node?.kind === 'foreach') && node.sideEffect === 'write'
}

function assertReviewedWrites(graph: WorkflowGraph): void {
  const start = graph.nodes.find(node => node.kind === 'start')
  if (!start) return
  const pending = [start.id]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    const node = graph.nodes.find(candidate => candidate.id === id)
    if (node?.kind === 'human') continue
    if (writeNode(node)) throw new Error(`WORKFLOW_WRITE_APPROVAL_REQUIRED: ${node?.name}`)
    pending.push(...forward(graph, id).map(edge => edge.target))
  }
}

function validateRework(graph: WorkflowGraph, node: Human, regions: ReadonlyMap<string, string>): void {
  if (node.rejectAction !== 'rework') return
  const target = graph.nodes.find(current => current.id === node.rejectTargetNodeId)
  if (!target || target.kind === 'start' || target.kind === 'join' || target.id === node.id) throw new Error('WORKFLOW_REWORK_TARGET_INVALID')
  const region = regions.get(node.id)
  if (region !== regions.get(target.id)) throw new Error('WORKFLOW_REWORK_CROSSES_PARALLEL')
  const ancestors = reached(node.id, id => graph.edges.filter(edge => edge.on !== 'rework' && edge.target === id).map(edge => edge.source))
  if (!ancestors.has(target.id)) throw new Error('WORKFLOW_REWORK_TARGET_INVALID')
  const afterTarget = reached(target.id, id => forward(graph, id).map(edge => edge.target), node.id)
  if (graph.nodes.some(current => ancestors.has(current.id) && afterTarget.has(current.id) && writeNode(current))) {
    throw new Error('WORKFLOW_REWORK_CROSSES_WRITE')
  }
}

function validateParallel(graph: WorkflowGraph): Map<string, string> {
  const membership = new Map<string, string>()
  const joins = new Set<string>()
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const invalid = (): never => { throw new Error('WORKFLOW_PARALLEL_STRUCTURE_INVALID') }
  function branchNodes(fork: Fork, branchId: string): Set<string> {
    const edge = forward(graph, fork.id).find(item => item.on === `branch:${branchId}`)
    if (!edge) return invalid()
    const inside = reached(edge.target, (id) => {
      const node = nodes.get(id)
      if (!node || node.kind === 'parallel' || node.kind === 'join' || node.kind === 'end') return invalid()
      return forward(graph, id).map(item => item.target)
    }, fork.joinNodeId)
    if (!inside.delete(fork.joinNodeId)) return invalid()
    return inside
  }
  for (const fork of graph.nodes) {
    if (fork.kind !== 'parallel') continue
    const join = nodes.get(fork.joinNodeId)
    if (join?.kind !== 'join' || join.parallelNodeId !== fork.id || joins.has(join.id)) invalid()
    joins.add(fork.joinNodeId)
    if (new Set(fork.branches.map(row => row.id)).size !== fork.branches.length) invalid()
    const block = new Set<string>()
    for (const branch of fork.branches) {
      const inside = branchNodes(fork, branch.id)
      for (const id of inside) {
        if (membership.has(id)) invalid()
        membership.set(id, fork.id + ':' + branch.id)
        block.add(id)
      }
      for (const edge of graph.edges) {
        if (edge.on === 'rework') continue
        if (inside.has(edge.target) && !inside.has(edge.source)
          && (edge.source !== fork.id || edge.on !== `branch:${branch.id}`)) invalid()
        if (inside.has(edge.source) && !inside.has(edge.target) && edge.target !== fork.joinNodeId) invalid()
      }
    }
    if (graph.edges.some(edge => edge.on !== 'rework' && edge.target === fork.joinNodeId && edge.source !== fork.id && !block.has(edge.source))) invalid()
  }
  if (graph.nodes.some(node => node.kind === 'join' && !joins.has(node.id))) invalid()
  return membership
}
