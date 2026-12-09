/** Variable choices from known input declarations, node schemas, and local trial samples. */
import { useState } from 'react'
import clsx from 'clsx'
import { Button, IconCodeOutlineRegular, Menu, Tag, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { upstreamNodeIds } from '../shared/draft.ts'
import type { DraftNode, WorkflowDraft } from '../shared/types.ts'
import { outputSample } from '../shared/debug-samples.ts'
import type { DraftDebugState } from '../shared/debug-samples.ts'
import type { WorkbenchKey } from './locales.ts'
import { rankVariableGroups, validVariableSegment, type VariableExpectedType, type VariableGroup,
  type VariableValueType, type WorkflowVariable } from './variable-tokens.ts'
import css from './NodeInspector.module.css'

export type { VariableGroup, WorkflowVariable } from './variable-tokens.ts'

type Translator = Translate<WorkbenchKey>
type JsonRecord = Record<string, unknown>

const maximumFields = 120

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

type PathField = Pick<WorkflowVariable, 'path' | 'label' | 'preview' | 'valueType'>

function valueType(value: unknown): VariableValueType | undefined {
  if (Array.isArray(value)) return 'array'
  if (value === null) return undefined
  if (typeof value === 'object') return 'object'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  if (typeof value === 'string') return 'string'
  if (typeof value === 'boolean') return 'boolean'
  return undefined
}

function schemaType(value: unknown): VariableValueType | undefined {
  switch (value) {
    case 'string': case 'integer': case 'number': case 'boolean': case 'object': case 'array': return value
    default: return undefined
  }
}

function paths(value: unknown, shape: boolean, t: Translator): { fields: PathField[]; openPaths: string[] } {
  const fields: PathField[] = []
  const openPaths: string[] = []
  const pending = [{ path: '', depth: 0, value }]
  while (pending.length && fields.length < maximumFields) {
    const current = pending.pop()
    if (!current) break
    const item = record(current.value)
    const properties = shape ? record(item?.properties) : undefined
    const type = shape ? schemaType(item?.type) ?? (properties ? 'object' : undefined) : valueType(current.value)
    const title = shape && typeof item?.title === 'string' ? item.title.trim().slice(0, 80) : undefined
    const label = title || (current.path === 'result' ? t('variableResult') : undefined)
    const preview = shape ? '' : Array.isArray(current.value) ? '[…]' : item ? '{…}' : String(current.value).slice(0, 60)
    if (current.path) fields.push({ path: current.path, label, preview, valueType: type })
    if (shape && (type === undefined || (type === 'object' && item?.additionalProperties !== false)
      || (type === 'array' && item?.items === undefined))) openPaths.push(current.path)
    if (current.depth >= 10) continue
    const children = shape
      ? Object.entries(properties ?? (item?.items ? { 0: item.items } : {}))
      : Object.entries(item ?? (Array.isArray(current.value) ? current.value.slice(0, maximumFields) : {}))
    for (const [key, value] of children.slice(0, maximumFields).reverse()) {
      if (!validVariableSegment(key)) continue
      pending.push({ path: current.path ? current.path + '.' + key : key, depth: current.depth + 1, value })
    }
  }
  return { fields, openPaths }
}

/**
 * Get addressable variables for a single node.
 * @param draft - current editable graph and input declarations.
 * @param nodeId - node that will consume the expression.
 * @param catalog - registered action schemas.
 * @param debug - pinned and recently observed outputs for the draft.
 * @param t - workbench translator.
 * @returns startup and ancestor groups in editor order, including open outputs.
 */
export function workflowVariables(draft: WorkflowDraft, nodeId: string, catalog: readonly WorkflowActionDescriptor[],
  debug: DraftDebugState, t: Translator): VariableGroup[] {
  const upstream = upstreamNodeIds(draft, nodeId)
  const input: VariableGroup = { key: 'inputs', name: t('variableStart'), fields: draft.inputs.filter(field => validVariableSegment(field.name))
    .map((field) => {
      const description = field.description.trim()
      return { source: '', path: field.name, expression: '{{inputs.' + field.name + '}}',
        label: description && description.length <= 24 ? description : field.name, valueType: field.type, preview: description }
    }) }
  const outputs = draft.nodes.flatMap((node) => {
    if (!upstream.has(node.id) || !validVariableSegment(node.id)) return []
    const schema = paths(schemaFor(node, draft, catalog), true, t)
    const fields = new Map(schema.fields.map(field => [field.path, field]))
    const sample = outputSample(debug, node.id)
    const observed = sample === undefined ? [] : paths(sample, false, t).fields.map((field) => {
      const normalized = field.path.split('.').map(part => /^\d+$/u.test(part) ? '0' : part).join('.')
      const source = fields.get(field.path) ?? fields.get(normalized)
      return { ...field, label: source?.label ?? field.label, valueType: field.valueType ?? source?.valueType }
    })
    const sampleFields = new Set(observed.map(field => field.path))
    const available = [...observed, ...schema.fields.filter(field => !sampleFields.has(field.path))].slice(0, maximumFields)
    return [{ key: 'nodes.' + node.id, name: node.name, openPaths: schema.openPaths, fields: available.map(field => ({
      ...field, source: node.id, expression: '{{nodes.' + node.id + '.' + field.path + '}}',
    })) }]
  })
  return [input, ...outputs]
}

/**
 * Render a variable choice with its exact path and type or sample preview.
 * @param props - the catalog field and translator.
 * @returns row content shared by the menu and the slash listbox.
 */
export function VariableChoice({ field, t }: { field: WorkflowVariable; t: Translator }) {
  const title = field.label || field.path.split('.').at(-1) || field.expression
  return <span className={css.variableChoice}>
    <span className={css.variableChoiceText}>
      <span>{title}</span>
      {field.path && field.path !== title && <small>{field.path}</small>}
    </span>
    {field.valueType ? <Tag tone="neutral">{t(`parameterType.${field.valueType}`)}</Tag>
      : field.preview && <small className={css.variablePreview}>{field.preview}</small>}
  </span>
}

/**
 * Offer searchable variables from declared inputs and connected ancestors.
 * @param props - available variables, type preference, and the owning field's apply callback.
 * @returns a localized menu trigger, or no control if there are no addressable fields.
 */
export function VariablePicker({ groups, label, compact, expectedType, selectedExpression, triggerText, t, onPick }: {
  groups: readonly VariableGroup[]
  label?: string | undefined
  compact?: boolean
  expectedType?: VariableExpectedType | undefined
  selectedExpression?: string | undefined
  triggerText?: string | undefined
  t: Translator
  onPick: (variable: WorkflowVariable) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  if (!groups.some(group => group.fields.length > 0)) return null
  const name = label ? t(selectedExpression ? 'variableReplaceFor' : 'variableFor', { field: label })
    : triggerText ?? t('variableInsert')
  const close = (): void => { setOpen(false); setQuery('') }
  const items = open ? rankVariableGroups(groups, query, expectedType).flatMap((group, index): MenuEntry[] => [
    ...(index ? [{ type: 'separator' as const, id: 'separator:' + group.key }] : []),
    { type: 'label', id: 'group:' + group.key, text: group.name },
    ...group.fields.map(field => ({ id: field.expression, label: <VariableChoice field={field} t={t} /> })),
  ]) : []
  return <Menu open={open} portal compact align="end" side="bottom" maxVisibleRows={8} selectedId={selectedExpression}
    listClassName={css.variableMenu} className={css.variableAnchor} onClose={close}
    anchor={<Button size="sm" variant="ghost" icon={<IconCodeOutlineRegular />}
      className={clsx(css.variableTrigger, compact && css.variableTriggerCompact)} aria-label={name}
      aria-haspopup="menu" aria-expanded={open} onClick={() => { if (open) close(); else setOpen(true) }}>
      {triggerText ?? t('variableInsert')}
    </Button>}
    search={{ label: t('variableSearch'), clearLabel: t('variableSearchClear'), value: query, onChange: setQuery,
      emptyMessage: t('variableNoMatches'), skipAutoFocusOnTouch: true }}
    items={items} onSelect={(id) => {
      const selected = groups.flatMap(group => group.fields).find(field => field.expression === id)
      close()
      if (selected) onPick(selected)
    }} />
}
