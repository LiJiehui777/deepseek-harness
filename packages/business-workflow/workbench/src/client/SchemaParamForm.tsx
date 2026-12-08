/** Schema-backed parameters and editable expression maps for the current node. */
import { useState } from 'react'
import clsx from 'clsx'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseActionParams } from '../shared/action-params.ts'
import { validActionParams } from '../shared/draft.ts'
import type { DraftNode } from '../shared/types.ts'
import type { WorkbenchKey } from './locales.ts'
import { VariablePicker } from './VariablePicker.tsx'
import type { VariableGroup } from './VariablePicker.tsx'
import css from './NodeInspector.module.css'

type Translator = Translate<WorkbenchKey>
type JsonRecord = Record<string, unknown>
type Scalar = string | number | boolean | null
type ParameterType = 'string' | 'integer' | 'number' | 'boolean' | 'enum'
type NodePatch = Partial<Pick<DraftNode, 'paramsJson' | 'bindingsJson'>>

interface Parameter {
  name: string
  type: ParameterType
  description: string
  required: boolean
  choices: Scalar[]
}

function record(value: unknown): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value))
}

function scalar(value: unknown): value is Scalar {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

function parameterFields(schema: JsonRecord): Parameter[] {
  if (schema.type !== 'object') return []
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  return Object.entries(record(schema.properties)).flatMap(([name, entry]): Parameter[] => {
    const { type, description, enum: options } = record(entry)
    const choices = Array.isArray(options) ? options.filter(scalar) : []
    const kind = choices.length ? 'enum' : type
    if (kind !== 'string' && kind !== 'integer' && kind !== 'number' && kind !== 'boolean' && kind !== 'enum') return []
    if (!validActionParams(JSON.stringify({ [name]: null }))) return []
    return [{ name, type: kind, required: required.has(name), choices, description: typeof description === 'string' ? description : '' }]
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
  return asText && current && !/^\{\{[^{}]+\}\}$/u.test(current.trim()) ? current + next : next
}

function ParamField({ parameter, fixed, expression, groups, t, onValue }: {
  parameter: Parameter
  fixed: unknown
  expression: unknown
  groups: readonly VariableGroup[]
  t: Translator
  onValue: (value: Scalar | undefined, dynamic?: boolean) => void
}) {
  const { name, type, description, required, choices } = parameter
  const text = displayValue(expression ?? fixed)
  const isBound = expression !== undefined
  const isNumber = type === 'number' || type === 'integer'
  const usesChoices = (type === 'boolean' || type === 'enum') && !isBound
  const options = type === 'boolean' ? [true, false] : choices
  const invalid = isNumber && !isBound && fixed !== undefined && typeof fixed !== 'number'
  return <div className={css.parameter}>
    <div className={css.parameterRow}>
      <label className={css.field}><span>{name}{required && <span aria-label={t('parameterRequired')}> *</span>}</span>
        {usesChoices ? <select aria-label={name} className={clsx(css.control, css.nativeSelect)}
          value={fixed === undefined ? '' : String(options.findIndex(option => Object.is(option, fixed)))}
          onChange={(event) => { onValue(event.target.value === '' ? undefined : options[Number(event.target.value)]) }}>
          <option value="">{t('parameterNone')}</option>
          {options.map((value, index) => <option key={index} value={index}>{type === 'boolean'
            ? t(value === true ? 'parameterTrue' : 'parameterFalse') : displayValue(value)}</option>)}
        </select> : <Input aria-label={name} className={clsx(css.control, css.code)} value={text}
          aria-invalid={invalid} onChange={(event) => {
            const value = event.target.value
            const reference = containsReference(value)
            onValue(reference ? value : fieldValue(value, type), reference)
          }} />}
      </label>
      <VariablePicker groups={groups} label={name} t={t} onPick={(variable) => {
        onValue(insertReference(text, variable.expression, type === 'string'), true)
      }} />
    </div>
    {description && <p className={css.hint}>{description}</p>}
    {invalid && <p className={css.hint} role="status">{t('parameterInvalid')}</p>}
  </div>
}

/**
 * Edit primitive schema parameters with a source view for compound values.
 * @param props - action schema, saved parameters, and available variable choices.
 * @returns parameter controls and the underlying editable JSON fields.
 */
export function SchemaParamForm({ node, schema, groups, t, onChange, allowBindings }: {
  node: DraftNode
  schema: JsonRecord
  groups: readonly VariableGroup[]
  t: Translator
  onChange: (patch: NodePatch) => void
  allowBindings: boolean
}) {
  const parameters = parameterFields(schema)
  const valid = validActionParams(node.paramsJson) && validActionParams(node.bindingsJson)
  const fixed = valid ? parseActionParams(node.paramsJson ?? '') ?? {} : {}
  const dynamic = valid ? parseActionParams(node.bindingsJson ?? '') ?? {} : {}
  const edit = (name: string, value: Scalar | undefined, bound = false): void => {
    const nextFixed = Object.fromEntries(Object.entries(fixed).filter(([key]) => key !== name))
    const nextDynamic = Object.fromEntries(Object.entries(dynamic).filter(([key]) => key !== name))
    if (value !== undefined) {
      if (bound) nextDynamic[name] = value
      else nextFixed[name] = value
    }
    onChange({ paramsJson: Object.keys(nextFixed).length ? JSON.stringify(nextFixed, null, 2) : '',
      bindingsJson: Object.keys(nextDynamic).length ? JSON.stringify(nextDynamic, null, 2) : '' })
  }
  const source = <>
    <label className={css.field}><span>{t('actionParams')}</span>
      <textarea className={clsx(css.control, css.code)} rows={3} value={node.paramsJson ?? ''} spellCheck={false}
        aria-invalid={!validActionParams(node.paramsJson)} onChange={(event) => { onChange({ paramsJson: event.target.value }) }} />
    </label>
    {allowBindings && <label className={css.field}><span>{t('dataBindings')}</span>
      <textarea className={clsx(css.control, css.code)} rows={4} value={node.bindingsJson ?? ''} spellCheck={false}
        aria-invalid={!validActionParams(node.bindingsJson)} onChange={(event) => { onChange({ bindingsJson: event.target.value }) }} />
    </label>}
    <p className={css.hint}>{t(valid ? 'actionParamsHint' : 'issue.actionParams')}</p>
  </>
  if (!parameters.length) return source
  return <>
    {valid && parameters.map(parameter => <ParamField key={parameter.name} parameter={parameter}
      fixed={Object.hasOwn(fixed, parameter.name) ? fixed[parameter.name] : undefined}
      expression={Object.hasOwn(dynamic, parameter.name) ? dynamic[parameter.name] : undefined}
      groups={allowBindings ? groups : []} t={t} onValue={(value, bound) => { edit(parameter.name, value, allowBindings && bound) }} />)}
    <details className={css.source} open={valid ? undefined : true}><summary>{t('parameterSource')}</summary>{source}</details>
  </>
}

/**
 * Compose named analysis inputs or explicit workflow outputs.
 * @param props - JSON mapping text and variables offered to each field.
 * @returns a row editor and JSON source field for nested mappings.
 */
export function MappingFields({ value, label, groups, t, onChange }: {
  value: string
  label: string
  groups: readonly VariableGroup[]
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
      {scalar(item) && <label className={css.field}><span>{t('dataMappedValue')}</span>
        <Input className={clsx(css.control, css.code)} value={displayValue(item)}
          onChange={(event) => { apply({ ...fields, [key]: event.target.value }) }} />
      </label>}
      <div className={css.mappingActions}>
        <VariablePicker groups={groups} label={key} t={t} onPick={(variable) => { apply({ ...fields, [key]: variable.expression }) }} />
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
