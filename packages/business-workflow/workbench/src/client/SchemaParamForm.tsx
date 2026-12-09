/** Schema-backed parameters and editable expression maps for the current node. */
import { useId, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseActionParams } from '../shared/action-params.ts'
import { validActionParams } from '../shared/draft.ts'
import { connectorParameters } from '../shared/connector-parameters.ts'
import type { DraftNode } from '../shared/types.ts'
import type { WorkbenchKey } from './locales.ts'
import { VariablePicker } from './VariablePicker.tsx'
import type { VariableGroup } from './VariablePicker.tsx'
import { TemplateVariablePills, WholeVariableControl } from './VariablePill.tsx'
import { applySlashSelection, isSingleVariableExpression, resolveVariable } from './variable-tokens.ts'
import { useSlashVariables } from './SlashVariablePopover.tsx'
import css from './NodeInspector.module.css'

type Translator = Translate<WorkbenchKey>
type JsonRecord = Record<string, unknown>
type Scalar = string | number | boolean | null
type CompoundType = 'array' | 'object'
type CompoundValue = JsonRecord | readonly unknown[]
type ParameterValue = Scalar | CompoundValue
type ParameterType = 'string' | 'integer' | 'number' | 'boolean' | 'enum' | CompoundType
type NodePatch = Partial<Pick<DraftNode, 'paramsJson' | 'bindingsJson'>>

interface Parameter {
  name: string
  title: string
  type: ParameterType
  description: string
  required: boolean
  choices: Scalar[]
  defaultValue: unknown
  example: unknown
}

function record(value: unknown): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value))
}

function scalar(value: unknown): value is Scalar {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

/**
 * Determine whether an action declares fields in a parameter object.
 * @param schema - catalog schema for the selected action.
 * @returns whether the inspector can group the action's input properties.
 */
export function hasSchemaParameters(schema: JsonRecord): boolean {
  return schema.type === 'object' && Object.keys(record(schema.properties)).length > 0
}

function parameterFields(schema: JsonRecord, action: string, t: Translator): Parameter[] {
  if (schema.type !== 'object') return []
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  const locale = t('actionLanguage') === 'zh' ? 'zh' : 'en'
  return Object.entries(record(schema.properties)).flatMap(([name, entry]): Parameter[] => {
    const { type, title, description, default: defaultValue, examples, enum: options } = record(entry)
    const localized = connectorParameters[action]?.[name]
    const example = localized?.examples?.[0]
    const choices = Array.isArray(options) ? options.filter(scalar) : []
    const kind = choices.length ? 'enum' : type
    if (kind !== 'string' && kind !== 'integer' && kind !== 'number' && kind !== 'boolean'
      && kind !== 'enum' && kind !== 'array' && kind !== 'object') return []
    if (!validActionParams(JSON.stringify({ [name]: null }))) return []
    return [{ name, type: kind, required: required.has(name), choices, defaultValue,
      title: localized?.title[locale] ?? (typeof title === 'string' && title.trim() ? title : name),
      description: localized?.description[locale] ?? (typeof description === 'string' ? description : ''),
      example: (typeof example === 'string' ? example : example?.[locale]) ?? (Array.isArray(examples) ? examples[0] : undefined) }]
  })
}

function fieldValue(text: string, type: ParameterType): string | number | undefined {
  if (text === '') return undefined
  if (type !== 'integer' && type !== 'number') return text
  const number = Number(text)
  if (!text.trim() || !Number.isFinite(number) || (type === 'integer' && !Number.isInteger(number))) return text
  return number
}

function displayValue(value: unknown): string {
  if (value === undefined) return ''
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function containsReference(value: string): boolean {
  return value.includes('{{') || value.includes('}}')
}

function insertReference(current: string, next: string, asText: boolean): string {
  return asText && current && !isSingleVariableExpression(current) ? current + next : next
}

function compoundTypeMatches(value: unknown, type: CompoundType): value is CompoundValue {
  return type === 'array' ? Array.isArray(value) : value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseCompoundParameter(text: string, type: CompoundType, name: string): CompoundValue | null {
  try {
    const value: unknown = JSON.parse(text)
    return compoundTypeMatches(value, type) && validActionParams(JSON.stringify({ [name]: value })) ? value : null
  } catch (_invalidJson) {
    // Keep incomplete or invalid input in the field until it has the declared type.
    return null
  }
}

function parameterPlaceholder(parameter: Parameter, t: Translator): string {
  if (parameter.example !== undefined) return t('parameterExample', { value: displayValue(parameter.example) })
  if (parameter.defaultValue !== undefined) return t('parameterDefault', { value: displayValue(parameter.defaultValue) })
  if (parameter.type === 'array' || parameter.type === 'object') {
    return t('parameterExample', { value: parameter.type === 'array' ? '["id1", "id2"]' : '{"key": "value"}' })
  }
  return t(parameter.required ? 'parameterEnter' : 'parameterOptionalHint')
}

function focusEditor(root: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const editor = root?.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')
    editor?.focus({ preventScroll: true })
    if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
      editor.setSelectionRange(editor.value.length, editor.value.length)
    }
  })
}

function TemplateTextEditor({ id, value, placeholder, required, showReferences, groups, knownNodes, t, onChange }: {
  id: string
  value: string
  placeholder?: string | undefined
  required?: boolean | undefined
  showReferences: boolean
  groups: readonly VariableGroup[]
  knownNodes?: ReadonlyMap<string, string> | undefined
  t: Translator
  onChange: (text: string) => void
}) {
  const slash = useSlashVariables({ groups, expectedType: 'string', t, onPick: (field, text, range) => {
    const next = applySlashSelection(text, range, field.expression)
    onChange(next.nextText)
    return next.nextCaret
  } })
  return <>
    <div className={css.variableInputAnchor} ref={slash.anchor}>
      <Input id={id} className={clsx(css.control)} value={value} placeholder={placeholder} aria-required={required}
        {...slash.inputProps} onChange={(event) => { slash.onChange(event); onChange(event.currentTarget.value) }} />
      {slash.popover}
    </div>
    {showReferences && <TemplateVariablePills text={value} groups={groups} knownNodes={knownNodes} t={t} onChange={onChange} />}
  </>
}

function CompoundParameter({ id, placeholder, parameter, type, value, bound, groups, t, onValue }: {
  id: string
  placeholder: string
  parameter: Parameter
  type: CompoundType
  value: unknown
  bound: boolean
  groups: readonly VariableGroup[]
  t: Translator
  onValue: (value: ParameterValue | undefined, dynamic?: boolean) => void
}) {
  const [edit, setEdit] = useState<{ source: string; text: string; slashQuery?: boolean }>()
  const source = displayValue(value)
  const text = edit?.source === source ? edit.text : source
  const invalid = value !== undefined && !bound && !compoundTypeMatches(value, type)
  const slash = useSlashVariables({ groups, expectedType: type, t,
    accepts: (text, range) => !text.slice(0, range.start).trim() && !text.slice(range.end).trim(),
    onDismiss: () => { setEdit(current => current?.slashQuery ? undefined : current) },
    onPick: (field) => { onValue(field.expression, true); return undefined },
  })
  return <div className={css.variableInputAnchor} ref={slash.anchor}>
    <textarea id={id} className={clsx(css.control, css.code)} rows={3} value={text}
      aria-required={parameter.required} spellCheck={false} aria-invalid={invalid} placeholder={placeholder}
      {...slash.inputProps} onChange={(event) => {
        const next = event.currentTarget.value
        if (slash.onChange(event)) {
          setEdit({ source, text: next, slashQuery: true })
          return
        }
        const trimmed = next.trim()
        const reference = groups.length > 0 ? isSingleVariableExpression(next) : undefined
        const value = reference ?? (trimmed ? parseCompoundParameter(next, type, parameter.name) : undefined)
        setEdit({ source: displayValue(value), text: next })
        onValue(value, reference !== undefined)
      }} />
    {slash.popover}
    {invalid && <span className={css.hint} role="status">{t('parameterInvalid')}</span>}
  </div>
}

function ParamField({ parameter, fixed, expression, groups, knownNodes, t, onValue }: {
  parameter: Parameter
  fixed: unknown
  expression: unknown
  groups: readonly VariableGroup[]
  knownNodes?: ReadonlyMap<string, string> | undefined
  t: Translator
  onValue: (value: ParameterValue | undefined, dynamic?: boolean) => void
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const [textMode, setTextMode] = useState(false)
  const { name, title, type, description, required, choices } = parameter
  const isBound = expression !== undefined
  const value = isBound ? expression : fixed
  const text = displayValue(value)
  const whole = isBound && !textMode && typeof expression === 'string' ? isSingleVariableExpression(expression) : undefined
  const placeholder = parameterPlaceholder(parameter, t)
  const isNumber = type === 'number' || type === 'integer'
  const options = type === 'boolean' ? [true, false] : choices
  const invalid = isNumber && !isBound && fixed !== undefined && typeof fixed !== 'number'
  const updateText = (typed: string): void => {
    const reference = containsReference(typed)
    onValue(reference ? typed : fieldValue(typed, type), reference)
  }
  let control: ReactNode
  if (whole) {
    control = <WholeVariableControl id={id} label={title} variable={resolveVariable(whole, groups, knownNodes)}
      groups={groups} expectedType={type} t={t} onPick={(field) => { onValue(field.expression, true) }}
      onClear={() => { setTextMode(false); onValue(undefined); focusEditor(root.current) }}
      onTextEdit={type === 'string' ? () => { setTextMode(true); focusEditor(root.current) } : undefined} />
  } else if (type === 'array' || type === 'object') {
    control = <CompoundParameter key={isBound ? 'binding' : 'value'}
      id={id} placeholder={placeholder} parameter={parameter} type={type} value={value} bound={isBound}
      groups={groups} t={t} onValue={onValue} />
  } else if (!isBound && (type === 'boolean' || type === 'enum')) {
    control = <select id={id} aria-required={required} className={clsx(css.control, css.nativeSelect)}
      value={fixed === undefined ? '' : String(options.findIndex(option => Object.is(option, fixed)))}
      onChange={(event) => { onValue(event.target.value === '' ? undefined : options[Number(event.target.value)]) }}>
      <option value="">{placeholder}</option>
      {options.map((option, index) => <option key={index} value={index}>{type === 'boolean'
        ? t(option === true ? 'parameterTrue' : 'parameterFalse') : displayValue(option)}</option>)}
    </select>
  } else if (type === 'string') {
    control = <TemplateTextEditor id={id} required={required} value={text} placeholder={placeholder}
      showReferences={isBound} groups={groups} knownNodes={knownNodes} t={t} onChange={updateText} />
  } else {
    control = <Input id={id} aria-required={required} className={clsx(css.control)} value={text}
      placeholder={placeholder} aria-invalid={invalid} onChange={(event) => { updateText(event.currentTarget.value) }} />
  }
  return <div className={css.parameter} ref={root}>
    <div className={css.fieldHeading}>
      <span className={css.fieldName}>
        <label htmlFor={whole ? undefined : id}>{title}</label>
        {title !== name && <code>{name}</code>}
        <small>{t(`parameterType.${type}`)}</small>
        {required && <small className={css.required}>{t('parameterRequired')}</small>}
      </span>
      {!whole && <VariablePicker groups={groups} label={name} expectedType={type} compact t={t} onPick={(variable) => {
        onValue(insertReference(text, variable.expression, type === 'string'), true)
      }} />}
    </div>
    {control}
    {description && <p className={css.hint}>{description}</p>}
    {invalid && <p className={css.hint} role="status">{t('parameterInvalid')}</p>}
  </div>
}

type ParameterSourceProps = {
  node: Pick<DraftNode, 'paramsJson' | 'bindingsJson'>
  t: Translator
  onChange: (patch: NodePatch) => void
  allowBindings: boolean
}

/**
 * Edit the raw JSON underneath the parameter form.
 * @param props - node parameter text and draft edit callback.
 * @returns the fixed parameters and enabled bindings source fields.
 */
export function SchemaParamSource({ node, t, onChange, allowBindings }: ParameterSourceProps) {
  const fixedValid = validActionParams(node.paramsJson)
  const bindingsValid = validActionParams(node.bindingsJson)
  return <>
    <label className={css.field}><span>{t('actionParams')}</span>
      <textarea className={clsx(css.control, css.code)} rows={3} value={node.paramsJson ?? ''} spellCheck={false}
        aria-invalid={!fixedValid} onChange={(event) => { onChange({ paramsJson: event.target.value }) }} />
    </label>
    {allowBindings && <label className={css.field}><span>{t('dataBindings')}</span>
      <textarea className={clsx(css.control, css.code)} rows={4} value={node.bindingsJson ?? ''} spellCheck={false}
        aria-invalid={!bindingsValid} onChange={(event) => { onChange({ bindingsJson: event.target.value }) }} />
    </label>}
    <p className={css.hint}>{t(fixedValid && bindingsValid ? 'actionParamsHint' : 'issue.actionParams')}</p>
  </>
}

/**
 * Edit required and optional action parameters using their declared field types.
 * @param props - action schema, saved parameters, and available variable choices.
 * @returns the typed editor without modifying values that the operator leaves blank.
 */
export function SchemaParamForm({ node, schema, groups, knownNodes, t, onChange, allowBindings }: {
  node: DraftNode
  schema: JsonRecord
  groups: readonly VariableGroup[]
  knownNodes?: ReadonlyMap<string, string> | undefined
  t: Translator
  onChange: (patch: NodePatch) => void
  allowBindings: boolean
}) {
  const [optionalOpen, setOptionalOpen] = useState<boolean>()
  const parameters = parameterFields(schema, node.action, t)
  if (!parameters.length) return null
  if (!validActionParams(node.paramsJson) || !validActionParams(node.bindingsJson)) {
    return <p className={css.hint}>{t('parameterSourceInvalid')}</p>
  }
  const fixed = parseActionParams(node.paramsJson ?? '') ?? {}
  const dynamic = parseActionParams(node.bindingsJson ?? '') ?? {}
  const edit = (name: string, value: ParameterValue | undefined, bound = false): void => {
    const nextFixed = Object.fromEntries(Object.entries(fixed).filter(([key]) => key !== name))
    const nextDynamic = Object.fromEntries(Object.entries(dynamic).filter(([key]) => key !== name))
    if (value !== undefined) {
      if (bound) nextDynamic[name] = value
      else nextFixed[name] = value
    }
    onChange({ paramsJson: Object.keys(nextFixed).length ? JSON.stringify(nextFixed, null, 2) : '',
      bindingsJson: Object.keys(nextDynamic).length ? JSON.stringify(nextDynamic, null, 2) : '' })
  }
  const required = parameters.filter(parameter => parameter.required)
  const optional = parameters.filter(parameter => !parameter.required)
  const hasOptionalValues = optional.some(({ name }) => Object.hasOwn(fixed, name) || Object.hasOwn(dynamic, name))
  const field = (parameter: Parameter) => <ParamField key={parameter.name} parameter={parameter}
    fixed={Object.hasOwn(fixed, parameter.name) ? fixed[parameter.name] : undefined}
    expression={Object.hasOwn(dynamic, parameter.name) ? dynamic[parameter.name] : undefined}
    groups={allowBindings ? groups : []} knownNodes={knownNodes} t={t}
    onValue={(value, bound) => { edit(parameter.name, value, allowBindings && bound) }} />
  return <>
    {required.map(field)}
    {!required.length && !hasOptionalValues && !(Array.isArray(schema.required) && schema.required.length) &&
      <p className={css.parameterNotice}>{t('parameterNoRequired')}</p>}
    {optional.length > 0 && <details className={css.source} open={optionalOpen ?? hasOptionalValues}
      onToggle={(event) => { setOptionalOpen(event.currentTarget.open) }}>
      <summary>{t('parameterOptional', { count: optional.length })}</summary>
      {optional.map(field)}
    </details>}
  </>
}

function MappingValue({ name, value, groups, knownNodes, t, onChange }: {
  name: string
  value: Scalar
  groups: readonly VariableGroup[]
  knownNodes?: ReadonlyMap<string, string> | undefined
  t: Translator
  onChange: (text: string) => void
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const [textMode, setTextMode] = useState(false)
  const whole = typeof value === 'string' && !textMode ? isSingleVariableExpression(value) : undefined
  return <div ref={root}>
    <div className={css.fieldHeading}>
      <label htmlFor={whole ? undefined : id}>{t('dataMappedValue')}</label>
      {!whole && <VariablePicker groups={groups} label={name} compact t={t}
        onPick={(field) => { onChange(field.expression) }} />}
    </div>
    {whole ? <WholeVariableControl id={id} label={name} variable={resolveVariable(whole, groups, knownNodes)}
      groups={groups} t={t} onPick={(field) => { onChange(field.expression) }}
      onClear={() => { setTextMode(false); onChange(''); focusEditor(root.current) }}
      onTextEdit={() => { setTextMode(true); focusEditor(root.current) }} />
      : <TemplateTextEditor id={id} value={displayValue(value)} showReferences groups={groups}
        knownNodes={knownNodes} t={t} onChange={onChange} />}
  </div>
}

/**
 * Compose named analysis inputs or explicit workflow outputs.
 * @param props - JSON mapping text and variables offered to each field.
 * @returns a row editor and JSON source field for nested mappings.
 */
export function MappingFields({ value, label, groups, knownNodes, t, onChange }: {
  value: string
  label: string
  groups: readonly VariableGroup[]
  knownNodes?: ReadonlyMap<string, string> | undefined
  t: Translator
  onChange: (value: string) => void
}) {
  const [nameConflict, setNameConflict] = useState(false)
  const valid = validActionParams(value)
  const fields = valid ? parseActionParams(value) ?? {} : {}
  const apply = (next: JsonRecord): void => { onChange(Object.keys(next).length ? JSON.stringify(next, null, 2) : '') }
  const rename = (key: string, next: string): boolean => {
    if (key === next) return true
    const admitted = next.trim() !== '' && !Object.hasOwn(fields, next) && validActionParams(JSON.stringify({ [next]: fields[key] }))
    setNameConflict(!admitted)
    if (admitted) apply(Object.fromEntries(Object.entries(fields).map(([field, item]) => [field === key ? next : field, item])))
    return admitted
  }
  return <>
    {Object.entries(fields).map(([key, item]) => <div className={css.mappingRow} key={key}>
      <label className={css.field}><span>{t('dataFieldName')}</span>
        <Input className={clsx(css.control)} defaultValue={key} onBlur={(event) => {
          if (!rename(key, event.target.value)) event.target.value = key
        }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
      </label>
      {scalar(item) && <MappingValue name={key} value={item} groups={groups} knownNodes={knownNodes} t={t}
        onChange={(text) => { apply({ ...fields, [key]: text }) }} />}
      <div className={css.mappingActions}>
        {!scalar(item) && <VariablePicker groups={groups} label={key} t={t} onPick={(field) => {
          apply({ ...fields, [key]: field.expression })
        }} />}
        <Button size="sm" variant="ghost" aria-label={t('dataRemoveField', { field: key })} onClick={() => {
          apply(Object.fromEntries(Object.entries(fields).filter(([name]) => name !== key)))
        }}>{t('removeInput')}</Button>
      </div>
    </div>)}
    {nameConflict && <p className={css.hint} role="status">{t('dataFieldConflict')}</p>}
    {valid && <Button size="sm" variant="outline" onClick={() => {
      let index = 1
      while (Object.hasOwn(fields, 'field' + String(index))) index++
      apply({ ...fields, ['field' + String(index)]: '' })
    }}>{t('dataAddField')}</Button>}
    <details className={css.source} open={valid ? undefined : true}><summary>{t('parameterSource')}</summary>
      <label className={css.field}><span>{label}</span>
        <textarea className={clsx(css.control, css.code)} rows={4} value={value} spellCheck={false}
          aria-invalid={!valid} onChange={(event) => { onChange(event.target.value) }} />
      </label>
      {!valid && <p className={css.hint}>{t('issue.dataConfig')}</p>}
    </details>
  </>
}
