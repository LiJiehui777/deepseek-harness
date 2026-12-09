/** Edit the fields of a structured analysis result using its existing schema format. */
import { useState } from 'react'
import clsx from 'clsx'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseActionParams } from '../shared/action-params.ts'
import { validActionParams } from '../shared/draft.ts'
import type { WorkbenchKey } from './locales.ts'
import css from './NodeInspector.module.css'

const scalars = ['string', 'number', 'integer', 'boolean'] as const
const fieldKinds = [...scalars, 'array'] as const
type Scalar = typeof scalars[number]
type FieldKind = typeof fieldKinds[number]

interface Field {
  name: string
  type: FieldKind
  items: Scalar
  required: boolean
}
interface FieldSchema {
  fields: Field[]
  additionalProperties?: boolean
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function describeFields(text: string): FieldSchema | null {
  if (!text.trim()) return { fields: [], additionalProperties: false }
  if (!validActionParams(text)) return null
  const source = parseActionParams(text)
  if (!source || source.type !== 'object' || Object.keys(source).some(key =>
    !['type', 'properties', 'required', 'additionalProperties'].includes(key))) return null
  const properties = asRecord(source.properties)
  const required = source.required ?? []
  const additionalProperties = source.additionalProperties
  if (!properties || !Array.isArray(required) || required.some(name => typeof name !== 'string' || !Object.hasOwn(properties, name))
    || (additionalProperties !== undefined && typeof additionalProperties !== 'boolean')) return null
  const fields: Field[] = []
  for (const [name, value] of Object.entries(properties)) {
    const schema = asRecord(value), type = fieldKinds.find(item => item === schema?.type)
    if (!schema || !type) return null
    const items = asRecord(schema.items)
    const itemType = scalars.find(item => item === items?.type)
    if (type === 'array' ? !itemType || !items || Object.keys(items).some(key => key !== 'type')
      || Object.keys(schema).some(key => key !== 'type' && key !== 'items')
      : Object.keys(schema).some(key => key !== 'type')) return null
    fields.push({ name, type, items: itemType ?? 'string', required: required.includes(name) })
  }
  return { fields, ...(additionalProperties !== undefined && { additionalProperties }) }
}

function encodeFields(schema: FieldSchema): string {
  return JSON.stringify({
    type: 'object',
    properties: Object.fromEntries(schema.fields.map(({ name, type, items }) => [
      name, type === 'array' ? { type, items: { type: items } } : { type },
    ])),
    required: schema.fields.filter(item => item.required).map(item => item.name),
    additionalProperties: schema.additionalProperties,
  }, null, 2)
}

/** Configure common types in a form and retain the source editor for complex schemas. */
export function OutputSchemaForm({ value, t, update }: {
  value: string
  t: Translate<WorkbenchKey>
  update: (value: string) => void
}) {
  const model = describeFields(value)
  const [nameError, setNameError] = useState(false)
  function replace(position: number, patch: Partial<Field>): void {
    if (!model) return
    update(encodeFields({ ...model, fields: model.fields.map((item, index) => index === position ? { ...item, ...patch } : item) }))
  }
  return <div className={css.outputForm}>
    <h4>{t('outputFields')}</h4>
    <p className={css.hint}>{t('dataOutputSchemaHint')}</p>
    {model?.fields.map((field, index) => <div key={field.name} className={css.outputRow}>
      <label className={css.field}><span>{t('dataFieldName')}</span><Input className={clsx(css.control)} defaultValue={field.name}
        onBlur={(event) => {
          const name = event.target.value.trim()
          const valid = name === field.name || (/^[A-Za-z0-9_-]{1,128}$/u.test(name)
            && !model.fields.some(item => item.name === name) && validActionParams(JSON.stringify({ [name]: null })))
          setNameError(!valid)
          if (valid && name !== field.name) replace(index, { name })
          else event.target.value = field.name
        }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
      <label className={css.field}><span>{t('inputType')}</span><select aria-label={t('inputType')} className={clsx(css.control, css.nativeSelect)} value={field.type}
        onChange={(event) => {
          const type = fieldKinds.find(item => item === event.target.value)
          if (type) replace(index, { type })
        }}>
        {fieldKinds.map(item => <option key={item} value={item}>{t(`outputType.${item}`)}</option>)}
      </select></label>
      {field.type === 'array' && <label className={css.field}><span>{t('outputItemType')}</span>
        <select aria-label={t('outputItemType')} className={clsx(css.control, css.nativeSelect)} value={field.items}
          onChange={(event) => {
            const items = scalars.find(item => item === event.target.value)
            if (items) replace(index, { items })
          }}>
          {scalars.map(item => <option key={item} value={item}>{t(`outputType.${item}`)}</option>)}
        </select></label>}
      <div className={css.outputOptions}>
        <label><input type="checkbox" checked={field.required} onChange={(event) => { replace(index, { required: event.target.checked }) }} />
          {t('inputRequired')}</label>
        <Button size="sm" variant="ghost" aria-label={t('dataRemoveField', { field: field.name })}
          onClick={() => { update(encodeFields({ ...model, fields: model.fields.filter((_item, at) => index !== at) })) }}>
          {t('removeOutputField')}
        </Button>
      </div>
    </div>)}
    {nameError && <p className={css.hint} role="status">{t('dataFieldConflict')}</p>}
    {model && <Button size="sm" variant="outline" onClick={() => {
      let index = model.fields.length + 1
      while (model.fields.some(item => item.name === 'field' + String(index))) index++
      update(encodeFields({ ...model, fields: [...model.fields, { name: 'field' + String(index), type: 'string', items: 'string', required: true }] }))
    }}>{t('addOutputField')}</Button>}
    {value && <Button size="sm" variant="ghost" onClick={() => { setNameError(false); update('') }}>{t('clearOutputFields')}</Button>}
    <details className={css.source} open={model ? undefined : true}>
      <summary>{t('parameterSource')}</summary>
      <label className={css.field}><span>{t('dataOutputSchema')}</span>
        <textarea className={clsx(css.control, css.code)} rows={4} value={value} spellCheck={false}
          aria-invalid={!validActionParams(value)} onChange={(event) => { update(event.target.value) }} />
      </label>
      <p className={css.hint}>{t(validActionParams(value) ? 'outputSchemaAdvanced' : 'issue.dataConfig')}</p>
    </details>
  </div>
}
