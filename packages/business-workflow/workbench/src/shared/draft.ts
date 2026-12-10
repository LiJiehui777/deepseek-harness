/** Draft editing and bounded, manual simulation with no model or business-system calls. */
import { conditionOperatorSchema } from '@deepseek-ai/dsh-business-workflow-core/control-wire'
import { advancedDraftSchema, outletsOf, patchOutlet, usesExtendedWorkflow } from './draft-controls.ts'
import { parseActionParams, workflowActionId } from './action-params.ts'
import type { DraftIssue, DraftNode, NodeKind, PreviewDecision, PreviewRun, WorkflowDraft, WorkflowInputField, WorkflowPosition } from './types.ts'

export const NODE_KINDS: readonly NodeKind[] = ['start', 'action', 'agent', 'condition', 'human', 'wait', 'end', 'foreach', 'parallel', 'join']

/** Create a node with explicit empty bindings and a default read action. */
export function createNode(id: string, kind: NodeKind, name: string): DraftNode {
  return { id, kind, name, action: (kind === 'action' || kind === 'foreach') ? 'core.echo' : 'mes.read', instruction: '', source: '', field: '', role: '', next: '', otherwise: '', operator: 'eq', expected: 'true' }
}

/** Create a connected template; all localized sample names come from the caller. */
export function createTemplate(id: string, name: string, description: string, steps: Array<{
  kind: NodeKind
  name: string
  action?: string
  instruction?: string
  role?: string
}>): WorkflowDraft {
  const nodes = steps.map((step, index) => ({
    ...createNode(`${id}-${index}`, step.kind, step.name),
    action: step.action ?? 'mes.read', instruction: step.instruction ?? '', role: step.role ?? '',
    source: index > 0 ? `${id}-${index - 1}` : '',
    field: index > 0 ? 'result' : '',
    next: index < steps.length - 1 ? `${id}-${index + 1}` : '',
  }))
  return { id, name, description, inputs: [], nodes }
}

/** Return an independent snapshot for import, duplication, and pinned previews. */
export function copyDraft(draft: WorkflowDraft): WorkflowDraft {
  // The editor store can pass an Immer draft proxy. Its fields are all JSON data.
  return JSON.parse(JSON.stringify(draft)) as WorkflowDraft
}

/**
 * Find the ancestors of one node and detect a cycle in that part of the graph.
 * @param draft - graph containing the target.
 * @param id - node being configured or tested.
 * @returns ancestor ids and whether a cycle feeds into the target.
 */
export function upstreamNodes(draft: { nodes: readonly DraftNode[] }, id: string): { ids: Set<string>; cyclic: boolean } {
  const ids = new Set<string>(), visiting = new Set<string>()
  let cyclic = false
  const visit = (target: string): void => {
    if (visiting.has(target)) { cyclic = true; return }
    if (ids.has(target)) return
    visiting.add(target)
    for (const node of draft.nodes) {
      if (outletsOf(node).some(outlet => outlet.target === target)) visit(node.id)
    }
    visiting.delete(target)
    ids.add(target)
  }
  visit(id)
  ids.delete(id)
  return { ids, cyclic }
}

/** List the possible upstream nodes for an editor field.
 * @param draft - current graph.
 * @param id - consuming node id.
 * @returns ids of the graph's possible data sources for this node.
 */
export function upstreamNodeIds(draft: { nodes: readonly DraftNode[] }, id: string): Set<string> {
  return upstreamNodes(draft, id).ids
}

/** Validate the configuration of a node without requiring connected successors.
 * @param node - node under examination.
 * @param upstream - admitted ancestor ids.
 * @returns validation issues belonging to this node.
 */
export function validateNodeConfig(node: DraftNode, upstream: ReadonlySet<string>): DraftIssue['code'][] {
  const issues: DraftIssue['code'][] = []
  if (!node.name.trim() || ((node.kind === 'agent' || node.kind === 'condition') && !node.instruction.trim())
    || (node.kind === 'human' && !node.role.trim())) issues.push('required')
  if ((node.kind === 'action' || (node.kind === 'foreach' && node.bodyKind !== 'agent'))
    && (!workflowActionId.test(node.action) || !validActionParams(node.paramsJson))) issues.push('actionParams')
  if (node.kind === 'foreach' && node.bodyKind === 'agent' && !node.instruction.trim()) issues.push('required')
  if (!validNodeDataConfig(node)) issues.push('dataConfig')
  const mapped = node.bindingsJson?.trim() || node.outputMappingJson?.trim()
    || node.itemsSource || node.cases?.length || node.kind === 'parallel' || node.kind === 'join'
  if (!mapped && node.source && (!upstream.has(node.source) || !node.field.trim())) issues.push('source')
  return issues
}

/** Check graph structure and upstream bindings without claiming business authorization. */
export function validateDraft(draft: WorkflowDraft): DraftIssue[] {
  const issues: DraftIssue[] = []
  const nodes = new Map(draft.nodes.map(node => [node.id, node]))
  const starts = draft.nodes.filter(node => node.kind === 'start')
  const add = (code: DraftIssue['code'], nodeId = ''): void => { issues.push({ code, nodeId }) }
  if (starts.length !== 1) add('start')
  if (!draft.nodes.some(node => node.kind === 'end')) add('end')
  if (!draft.name.trim()) add('required')
  for (const node of draft.nodes) {
    for (const code of validateNodeConfig(node, upstreamNodeIds(draft, node.id))) add(code, node.id)
    const targets = outletsOf(node).map(outlet => outlet.target)
    if (targets.some(target => !nodes.has(target))) add('target', node.id)
    if (node.kind === 'end' && (node.next || node.otherwise)) add('target', node.id)
  }
  const visited = new Set<string>(), active = new Set<string>()
  const visit = (id: string): void => {
    if (active.has(id)) { add('cycle', id); return }
    if (visited.has(id)) return
    visited.add(id)
    const node = nodes.get(id)
    if (!node) return
    active.add(id)
    for (const outlet of outletsOf(node)) visit(outlet.target)
    active.delete(id)
  }
  const [start] = starts
  if (starts.length === 1 && start) {
    visit(start.id)
    for (const node of draft.nodes) if (!visited.has(node.id)) add('unreachable', node.id)
  }
  return issues
}

/** Insert after a selected node, preserving its successor and existing incoming edges. */
export function insertNode(draft: WorkflowDraft, node: DraftNode, selectedId: string): WorkflowDraft {
  const result = copyDraft(draft)
  const index = result.nodes.findIndex(item => item.id === selectedId)
  const selected = result.nodes[index]
  if (!selected || selected.kind === 'end') return draft
  const [first] = outletsOf(selected)
  node = { ...node, next: first?.target ?? '', source: selected.id, field: 'result' }
  if (first) Object.assign(selected, patchOutlet(selected, first.outlet, node.id))
  result.nodes.splice(index + 1, 0, node)
  return result
}

/**
 * Delete an intermediate node and clear references that configure pairing or review returns.
 * @param draft - editable graph.
 * @param id - node to delete.
 * @returns the updated graph, with explicit data bindings available for validation.
 */
export function removeNode(draft: WorkflowDraft, id: string): WorkflowDraft {
  const removed = draft.nodes.find(node => node.id === id)
  if (!removed || removed.kind === 'start' || removed.kind === 'end') return draft
  const layout = draft.layout && Object.fromEntries(Object.entries(draft.layout).filter(([key]) => key !== id))
  return { ...draft, ...(layout && { layout }), nodes: draft.nodes.filter(node => node.id !== id).map((node) => {
    const copy = { ...node }
    for (const { outlet, target } of outletsOf(node)) if (target === id) Object.assign(copy, patchOutlet(copy, outlet, removed.next))
    if (copy.joinNodeId === id) delete copy.joinNodeId
    if (copy.parallelNodeId === id) delete copy.parallelNodeId
    if (copy.rejectTargetNodeId === id) delete copy.rejectTargetNodeId
    return copy
  }) }
}

/** Start a manual preview only after draft validation, using an independent graph snapshot. */
export function startPreview(draft: WorkflowDraft, id: string, conditionPasses: boolean): PreviewRun | undefined {
  if (draft.nodes.some(usesExtendedWorkflow) || validateDraft(draft).length) return undefined
  const start = draft.nodes.find(node => node.kind === 'start')
  if (!start) return undefined
  return { id, draft: copyDraft(draft), current: start.id,
    status: 'ready', completed: [], conditionPasses }
}

/** Advance only the expected preview action; approval and arrival are explicitly simulated. */
export function advancePreview(run: PreviewRun, decision: PreviewDecision): PreviewRun {
  const node = run.draft.nodes.find(item => item.id === run.current)
  if (!node || ['completed', 'rejected', 'stopped'].includes(run.status)) return run
  if (node.kind === 'human') {
    if (decision === 'reject') return { ...run, status: 'rejected' }
    if (decision !== 'approve') return { ...run, status: 'human' }
  } else if (node.kind === 'wait') {
    if (decision !== 'arrived') return { ...run, status: 'event' }
  } else if (decision !== 'next') return run
  const completed = [...run.completed, node.id]
  if (node.kind === 'end') return { ...run, completed, status: 'completed' }
  const next = node.kind === 'condition' && !run.conditionPasses ? node.otherwise : node.next
  const target = draftNode(run.draft, next)
  return { ...run, current: next, completed,
    status: target.kind === 'human' ? 'human' : target.kind === 'wait' ? 'event' : 'ready' }
}

const dataFields = [
  { field: 'bindingsJson', kinds: ['action', 'agent'] },
  { field: 'outputSchemaJson', kinds: ['agent', 'foreach'] },
  { field: 'outputMappingJson', kinds: ['end'] },
] as const satisfies readonly { field: keyof DraftNode; kinds: readonly NodeKind[] }[]
type NodeDataConfig = Pick<DraftNode, (typeof dataFields)[number]['field'] | 'callbackCredentialRef'>
const callbackRef = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u

function supportsDataField(kinds: readonly NodeKind[], kind: unknown): boolean {
  return kinds.some(value => value === kind)
}

function readNodeData(value: Record<string, unknown>): NodeDataConfig {
  const result: NodeDataConfig = {}
  for (const { field, kinds } of dataFields) {
    const text = value[field]
    if (text === undefined) continue
    if (typeof text !== 'string' || !validActionParams(text) || (text.trim() && !supportsDataField(kinds, value.kind))) {
      throw new Error('WORKFLOW_NODE_DATA_INVALID')
    }
    if (text.trim()) result[field] = text
  }
  const reference = value.callbackCredentialRef
  if (reference !== undefined) {
    if (typeof reference !== 'string' || (reference.trim() && (value.kind !== 'wait' || !callbackRef.test(reference.trim())))) {
      throw new Error('WORKFLOW_NODE_DATA_INVALID')
    }
    if (reference.trim()) result.callbackCredentialRef = reference.trim()
  }
  return result
}

/** Check that a node's optional data configuration can be saved as bounded JSON. */
export function validNodeDataConfig(node: DraftNode): boolean {
  const ref = node.callbackCredentialRef?.trim()
  if (ref && (node.kind !== 'wait' || !callbackRef.test(ref))) return false
  if (!advancedDraftSchema.safeParse(node).success || !validActionParams(node.itemBindingsJson)) return false
  return dataFields.every(({ field, kinds }) => validActionParams(node[field])
    && (supportsDataField(kinds, node.kind) || !node[field]?.trim()))
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function trialTarget(value: unknown): string {
  return typeof value === 'string' && value.length <= 128 ? value : ''
}

function trialBranchRows(value: unknown): Array<{ id: string; label: string; next: string }> | undefined {
  if (!Array.isArray(value)) return undefined
  return value.map((entry: unknown, index) => {
    const id = String(index + 1)
    return { id, label: id, next: trialTarget(object(entry) ? entry.next : undefined) }
  })
}

/**
 * Project a non-selected node into the forward graph used by isolated trials.
 * @param id - node identity from the draft.
 * @param kind - node type that determines its outlets.
 * @param routing - possibly unfinished editor data.
 * @returns the node identity and connections with placeholder configuration.
 */
export function trialTopologyNode(id: string, kind: NodeKind, { next, otherwise, cases, branches }: {
  next: unknown
  otherwise: unknown
  cases?: unknown
  branches?: unknown
}): DraftNode {
  const node = { ...createNode(id, kind, ''), next: trialTarget(next), otherwise: trialTarget(otherwise) }
  if (kind === 'condition') node.cases = trialBranchRows(cases)?.map(row => ({
    ...row, match: 'all', rules: [{ input: { from: 'inputs', path: [] }, operator: 'exists' }],
  }))
  if (kind === 'parallel') node.branches = trialBranchRows(branches)
  return node
}

function readLayout(value: unknown, ids: ReadonlySet<string>): Record<string, WorkflowPosition> | undefined {
  if (value === undefined) return undefined
  if (!object(value)) throw new Error('WORKFLOW_LAYOUT_INVALID')
  return Object.fromEntries(Object.entries(value).map(([id, position]) => {
    if (!ids.has(id) || id === '__proto__' || id === 'constructor' || id === 'prototype' || !object(position)) {
      throw new Error('WORKFLOW_LAYOUT_INVALID')
    }
    const { x, y } = position
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('WORKFLOW_LAYOUT_INVALID')
    }
    return [id, { x, y }]
  }))
}

/**
 * Read versioned draft data, optionally retaining configuration only for one node trial.
 * @param text - bounded interchange document.
 * @param trialNodeId - selected node when parsing a partial draft for isolated execution.
 * @returns validated draft metadata and nodes needed for the requested operation.
 */
export function parseDraft(text: string, trialNodeId?: string): WorkflowDraft {
  if (text.length > 131072) throw new Error('draft-size')
  const input: unknown = JSON.parse(text)
  if (!object(input) || input.version !== 1 || !object(input.draft)) throw new Error('draft-format')
  const draft = input.draft
  if (typeof draft.id !== 'string' || !draft.id || typeof draft.name !== 'string'
    || typeof draft.description !== 'string' || !Array.isArray(draft.nodes)
    || draft.nodes.length < (trialNodeId === undefined ? 2 : 1) || draft.nodes.length > 64) throw new Error('draft-format')
  const ids = new Set<string>()
  const nodes = draft.nodes.map((value: unknown): DraftNode => {
    if (!object(value) || typeof value.id !== 'string' || !value.id || value.id.length > 128 || ids.has(value.id)
      || !NODE_KINDS.includes(value.kind as NodeKind)) throw new Error('draft-node')
    const kind = value.kind as NodeKind
    ids.add(value.id)
    if (trialNodeId !== undefined && value.id !== trialNodeId) {
      const { next, otherwise, cases, branches } = value
      return trialTopologyNode(value.id, kind, { next, otherwise, cases, branches })
    }
    if (typeof value.action !== 'string' || (trialNodeId === undefined && !workflowActionId.test(value.action))) throw new Error('draft-node')
    const fields = ['name', 'instruction', 'source', 'field', 'role', 'next', 'otherwise'] as const
    for (const key of fields) if (typeof value[key] !== 'string' || value[key].length > 4096) throw new Error('draft-node')
    if ((value.name as string).length > 256) throw new Error('draft-node')
    if (value.operator !== undefined && !conditionOperatorSchema.safeParse(value.operator).success) throw new Error('draft-node')
    if (value.expected !== undefined && (typeof value.expected !== 'string' || value.expected.length > 4096)) throw new Error('draft-node')
    if (value.paramsJson !== undefined
      && (typeof value.paramsJson !== 'string' || !validActionParams(value.paramsJson))) {
      throw new Error('WORKFLOW_ACTION_PARAMS_INVALID')
    }
    const controls = advancedDraftSchema.safeParse(value)
    if (!controls.success) throw new Error('WORKFLOW_NODE_DATA_INVALID')
    return { ...controls.data, id: value.id, kind, action: value.action, ...readNodeData(value),
      ...(typeof value.paramsJson === 'string' && value.paramsJson.trim() ? { paramsJson: value.paramsJson } : {}),
      operator: (value.operator ?? 'eq') as DraftNode['operator'], expected: (value.expected ?? 'true'),
      name: value.name as string, instruction: value.instruction as string, source: value.source as string,
      field: value.field as string, role: value.role as string, next: value.next as string, otherwise: value.otherwise as string }
  })
  const fields = trialNodeId === undefined ? draft.inputs ?? [] : []
  if (!Array.isArray(fields) || fields.length > 16) throw new Error('draft-inputs')
  const names = new Set<string>()
  const inputs = fields.map((field: unknown): WorkflowInputField => {
    if (!object(field) || typeof field.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(field.name)
      || ['constructor', 'prototype', '__proto__'].includes(field.name) || names.has(field.name)
      || typeof field.description !== 'string' || field.description.length > 512
      || !['string', 'number', 'boolean'].includes(String(field.type)) || typeof field.required !== 'boolean') throw new Error('draft-inputs')
    names.add(field.name)
    return { name: field.name, description: field.description, type: field.type as WorkflowInputField['type'], required: field.required }
  })
  if (draft.id.length > 128 || draft.name.length > 256 || draft.description.length > 4096) throw new Error('draft-format')
  const layout = trialNodeId === undefined ? readLayout(draft.layout, ids) : undefined
  return { id: draft.id, name: draft.name, description: draft.description, inputs, nodes, ...(layout && { layout }) }
}

/**
 * Test whether the optional editor text is safe to save or export.
 * @param text - fixed JSON parameters, if configured.
 * @returns whether a draft can persist this value.
 */
export function validActionParams(text: string | undefined): boolean {
  try { parseActionParams(text ?? ''); return true }
  catch { return false }
}

/**
 * Collect unique actions called by nodes and loop bodies.
 * @param draft - workflow graph to inspect.
 * @returns action identifiers in stable order.
 */
export function workflowActionIds(draft: WorkflowDraft): string[] {
  return [...new Set(draft.nodes.flatMap(node =>
    node.kind === 'action' || (node.kind === 'foreach' && node.bodyKind !== 'agent') ? [node.action] : []))].sort()
}

/** Serialize only draft configuration, excluding preview records, accounts, and credentials. */
export function serializeDraft(draft: WorkflowDraft): string {
  if (draft.nodes.some(node => !validActionParams(node.paramsJson))) throw new Error('WORKFLOW_ACTION_PARAMS_INVALID')
  if (draft.nodes.some(node => !validNodeDataConfig(node))) throw new Error('WORKFLOW_NODE_DATA_INVALID')
  return JSON.stringify({ version: 1, draft }, null, 2)
}

/** Resolve a node in an editor draft or pinned preview; inconsistent local selections fail loud.
 * @param draft - selected draft or preview snapshot.
 * @param id - node identifier; omission selects the first node.
 * @returns the selected node.
 */
export function draftNode(draft: WorkflowDraft, id = draft.nodes[0]?.id): DraftNode {
  const node = draft.nodes.find(item => item.id === id)
  if (!node) throw new Error('workflow-node-missing')
  return node
}
