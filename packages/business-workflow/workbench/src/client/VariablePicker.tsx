/** Variable choices from known input declarations, node schemas, and local trial samples. */
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { upstreamNodeIds } from '../shared/draft.ts'
import type { DraftNode, WorkflowDraft } from '../shared/types.ts'
import { outputSample } from '../shared/debug-samples.ts'
import type { DraftDebugState } from '../shared/debug-samples.ts'
import type { WorkbenchKey } from './locales.ts'
import css from './NodeInspector.module.css'

type Translator = Translate<WorkbenchKey>
type JsonRecord = Record<string, unknown>

/** One available runtime field and its editor spelling. */
export interface WorkflowVariable {
  source: string
  path: string
  expression: string
  preview: string
}

/** Choices grouped by the named startup or node output. */
export interface VariableGroup { key: string; name: string; fields: WorkflowVariable[] }

const invalidPathKeys = new Set(['__proto__', 'constructor', 'prototype'])
const fieldPattern = /^[A-Za-z0-9_-]{1,128}$/u
const maximumFields = 120

function validSegment(value: string): boolean {
  return fieldPattern.test(value) && !invalidPathKeys.has(value)
}

function record(value: unknown): JsonRecord | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function schemaFor(node: DraftNode, draft: WorkflowDraft, catalog: readonly WorkflowActionDescriptor[]): unknown {
  if (node.kind === 'action') return catalog.find(action => action.id === node.action)?.outputSchema
  const result = (properties: JsonRecord) => ({ properties: { result: { properties } } })
  if (node.kind === 'start') return result(Object.fromEntries(draft.inputs.map(field => [field.name, { type: field.type }])))
  if (node.kind === 'condition') return { properties: { result: { type: 'boolean' },
    ...(node.cases?.length && { matchedCaseId: { type: 'string' }, matchedLabel: { type: 'string' } }) } }
  if (node.kind === 'foreach') {
    const action = catalog.find(item => item.id === node.action)
    return { properties: { result: { type: 'array', items: node.bodyKind === 'action' ? action?.outputSchema ?? {} : {} },
      failures: { type: 'array' }, total: { type: 'number' }, succeeded: { type: 'number' }, failed: { type: 'number' } } }
  }
  if (node.kind === 'join') {
    const fork = draft.nodes.find(item => item.id === node.parallelNodeId)
    return result(Object.fromEntries((fork?.branches ?? []).map(branch => [branch.id, { type: 'object' }])))
  }
  if (node.kind === 'human') return { properties: { result: {}, approved: { type: 'boolean' }, comment: { type: 'string' },
    fields: { properties: Object.fromEntries((node.reviewFields ?? []).map(field => [field.name, { type: field.type }])) } } }
  if (node.kind === 'wait') return { properties: { result: {}, arrived: { type: 'boolean' },
    ...(node.callbackCredentialRef && { deliveryId: { type: 'string' }, event: { type: 'object' } }) } }
  if (node.kind === 'agent' && node.outputSchemaJson) {
    try {
      const schema: unknown = JSON.parse(node.outputSchemaJson)
      return { properties: { result: schema } }
    } catch { return undefined }
  }
  return node.kind === 'agent' ? { properties: { result: { type: 'string' } } } : undefined
}

function paths(value: unknown, shape: boolean): Array<{ path: string; preview: string }> {
  const found: Array<{ path: string; preview: string }> = []
  const pending = [{ path: '', depth: 0, value }]
  while (pending.length && found.length < maximumFields) {
    const current = pending.pop()
    if (!current) break
    const item = record(current.value)
    const label = shape ? (typeof item?.type === 'string' ? item.type : '')
      : Array.isArray(current.value) ? '[…]' : item ? '{…}' : String(current.value).slice(0, 60)
    if (current.path) found.push({ path: current.path, preview: label })
    if (current.depth >= 10) continue
    const children = shape
      ? Object.entries(record(item?.properties) ?? (item?.items ? { 0: item.items } : {}))
      : Object.entries(item ?? (Array.isArray(current.value) ? current.value.slice(0, maximumFields) : {}))
    for (const [key, value] of children.slice(0, maximumFields).reverse()) {
      if (!validSegment(key)) continue
      pending.push({ path: current.path ? current.path + '.' + key : key, depth: current.depth + 1, value })
    }
  }
  return found
}

/**
 * Get addressable variables for a single node.
 * @param draft - current editable graph and input declarations.
 * @param nodeId - node that will consume the expression.
 * @param catalog - registered action schemas.
 * @param debug - pinned and recently observed outputs for the draft.
 * @param t - workbench translator.
 * @returns startup and ancestor groups in editor order.
 */
export function workflowVariables(draft: WorkflowDraft, nodeId: string, catalog: readonly WorkflowActionDescriptor[],
  debug: DraftDebugState, t: Translator): VariableGroup[] {
  const upstream = upstreamNodeIds(draft, nodeId)
  const input: VariableGroup = { key: 'inputs', name: t('variableStart'), fields: draft.inputs.filter(field => validSegment(field.name))
    .map(field => ({ source: '', path: field.name, expression: '{{inputs.' + field.name + '}}', preview: field.type })) }
  const outputs = draft.nodes.flatMap((node) => {
    if (!upstream.has(node.id) || !validSegment(node.id)) return []
    const sample = outputSample(debug, node.id)
    const available = sample !== undefined ? paths(sample, false) : paths(schemaFor(node, draft, catalog), true)
    if (!available.length) return []
    return [{ key: 'nodes.' + node.id, name: node.name, fields: available.map(({ path, preview }) => ({
      source: node.id, path, expression: '{{nodes.' + node.id + '.' + path + '}}', preview,
    })) }]
  })
  return [...(input.fields.length ? [input] : []), ...outputs]
}

/**
 * Offer variables from declared inputs and connected ancestors.
 * @param props - available variables and the owning field's apply callback.
 * @returns a labeled selector, or no control if there are no addressable fields.
 */
export function VariablePicker({ groups, label, t, onPick }: {
  groups: readonly VariableGroup[]
  label?: string | undefined
  t: Translator
  onPick: (variable: WorkflowVariable) => void
}) {
  if (!groups.length) return null
  const name = label ? t('variableFor', { field: label }) : t('variableInsert')
  return <select className={css.variable} aria-label={name} title={name} value="" onChange={(event) => {
    const selected = groups.flatMap(group => group.fields).find(field => field.expression === event.target.value)
    if (selected) onPick(selected)
  }}>
    <option value="">{t('variableInsert')}</option>
    {groups.map(group => <optgroup key={group.key} label={group.name}>
      {group.fields.map(field => <option key={field.expression} value={field.expression}>
        {field.path}{field.preview ? ' · ' + field.preview : ''}
      </option>)}
    </optgroup>)}
  </select>
}
