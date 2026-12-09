/** Startup parameters and explicit run confirmation in the workbench. */
import { useId, useState } from 'react'
import clsx from 'clsx'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseDraft } from '../shared/draft.ts'
import type { WorkflowPublication } from '../shared/runtime.ts'
import type { WorkflowDraft, WorkflowInputField } from '../shared/types.ts'
import { operationErrorText, type WorkbenchKey } from './locales.ts'
import css from './Workbench.module.css'

type Translator = Translate<WorkbenchKey>
const types = ['string', 'number', 'boolean'] as const
const namePattern = /^[A-Za-z][A-Za-z0-9_]{0,47}$/u

/** Configure the fields presented when an operator or DH starts this draft. */
export function WorkflowInputSettings({ draft, publishing, t, close, apply }: {
  draft: WorkflowDraft
  publishing: boolean
  t: Translator
  close: () => void
  apply: (fields: WorkflowInputField[], description: string) => void
}) {
  const [fields, setFields] = useState(draft.inputs)
  const [description, setDescription] = useState(draft.description)
  const update = (index: number, patch: Partial<WorkflowInputField>): void => {
    setFields(current => current.map((field, position) => position === index ? { ...field, ...patch } : field))
  }
  const names = fields.map(field => field.name)
  const invalid = names.some(name => !namePattern.test(name) || name === 'constructor' || name === 'prototype')
    || new Set(names).size !== fields.length
  return <Modal open onClose={close} title={t('inputFields')} closeLabel={t('dismiss')} className={clsx(css.dialog)} footer={<>
    <Button variant="ghost" onClick={close}>{t('retryCancel')}</Button>
    <Button variant="primary" disabled={invalid || (publishing && !description.trim())} onClick={() => { apply(fields, description) }}>
      {t(publishing ? 'publish' : 'applySettings')}
    </Button>
  </>}>
    <label className={css.field}><span>{t('description')}</span>
      <textarea value={description} onChange={(event) => { setDescription(event.target.value) }} maxLength={4096} rows={2} />
    </label>
    <p className={css.caption}>{t(publishing ? 'publishDescriptionRequired' : 'inputFieldsHint')}</p>
    {fields.map((field, index) => <div className={css.inputRow} key={index}>
      <label className={css.field}><span>{t('inputName')}</span>
        <Input value={field.name} onChange={(event) => { update(index, { name: event.target.value }) }} maxLength={48} />
      </label>
      <label className={css.field}><span>{t('description')}</span>
        <Input value={field.description} onChange={(event) => { update(index, { description: event.target.value }) }} maxLength={512} />
      </label>
      <label className={css.field}><span>{t('inputType')}</span>
        <select aria-label={t('inputType')} value={field.type} onChange={(event) => {
          const type = types.find(item => item === event.target.value)
          if (type) update(index, { type })
        }}>
          {types.map(type => <option key={type} value={type}>{t(`input.${type}`)}</option>)}
        </select>
      </label>
      <div className={css.inputOptions}>
        <label><input type="checkbox" checked={field.required}
          onChange={(event) => { update(index, { required: event.target.checked }) }} />{t('inputRequired')}</label>
        <Button size="sm" variant="ghost" onClick={() => { setFields(current => current.filter((_item, at) => index !== at)) }}>
          {t('removeInput')}
        </Button>
      </div>
    </div>)}
    {invalid && <p className={css.formError} role="status">{t('inputNamesInvalid')}</p>}
    <Button variant="outline" size="sm" disabled={fields.length >= 16} onClick={() => {
      let number = fields.length + 1
      while (names.includes('field' + String(number))) number++
      setFields([...fields, { name: 'field' + String(number), description: '', type: 'string', required: true }])
    }}>{t('addInput')}</Button>
  </Modal>
}

function runInput(fields: WorkflowInputField[], values: Record<string, string>): Record<string, string | number | boolean> | null {
  const entries: Array<[string, string | number | boolean]> = []
  for (const { name, type, required } of fields) {
    const value = Object.hasOwn(values, name) ? values[name] : undefined
    if (value === undefined || value === '') {
      if (required) return null
      continue
    }
    if (type === 'number' && !Number.isFinite(Number(value))) return null
    entries.push([name, type === 'string' ? value : type === 'boolean' ? value === 'true' : Number(value)])
  }
  return Object.fromEntries(entries)
}

/** Confirm a real run using the declarations of the selected draft or published version. */
export function WorkflowRunDialog({ draft, publication, dirty, canRunDraft, connected, busy, error, t, close, run }: {
  draft: WorkflowDraft
  publication: WorkflowPublication | null
  dirty: boolean
  canRunDraft: boolean
  connected: boolean
  busy: boolean
  error: string
  t: Translator
  close: () => void
  run: (version: number, inputJson: string) => Promise<void>
}) {
  const form = useId()
  const [version, selectVersion] = useState(dirty ? 0 : publication?.version ?? 0)
  const [values, setValues] = useState<Record<string, string>>({})
  const published = publication?.version === version ? publication : null
  const current = published ? parseDraft(published.draftJson) : draft
  const payload = runInput(current.inputs, values)
  const available = (version ? !!published : canRunDraft) && connected
  return <Modal open onClose={close} title={t('runWorkflow')} closeLabel={t('dismiss')} className={clsx(css.dialog)} footer={<>
    <Button variant="outline" disabled={busy} onClick={close}>{t('retryCancel')}</Button>
    <Button variant="primary" disabled={!available || busy || !payload} type="submit" form={form}>
      {t(busy ? 'runStarting' : 'runConfirm')}
    </Button>
  </>}>
    <form id={form} className={css.runForm} onSubmit={(event) => {
      event.preventDefault()
      if (available && !busy && payload) void run(version, JSON.stringify(payload))
    }}>
      {publication ? <label className={css.field}><span>{t('runVersion')}</span>
        <select aria-label={t('runVersion')} value={version} disabled={busy} onChange={(event) => {
          selectVersion(Number(event.target.value)); setValues({})
        }}>
          <option value={0}>{t('runDraft')}</option>
          <option value={publication.version}>{t('published', { version: publication.version })}</option>
        </select>
      </label> : <p className={css.caption}>{t('runDraft')}</p>}
      {!current.inputs.length && <p className={css.caption}>{t('runNoInputs')}</p>}
      {current.inputs.map(({ name, description, required, type }, index) => {
        const value = Object.hasOwn(values, name) ? values[name] : ''
        const update = (text: string) => { setValues(previous => ({ ...previous, [name]: text })) }
        return <label className={css.field} key={name}>
          <span>{name}{required && <span aria-label={t('inputRequired')}> *</span>}</span>
          {type === 'boolean' ? <select aria-label={name} value={value} required={required} disabled={busy}
            data-modal-autofocus={index === 0 || undefined} onChange={(event) => { update(event.target.value) }}>
            <option value="">{t('parameterNone')}</option>
            <option value="true">{t('optionTrue')}</option>
            <option value="false">{t('optionFalse')}</option>
          </select> : <Input aria-label={name} type={type === 'number' ? 'number' : 'text'} step="any" value={value}
            required={required} disabled={busy} maxLength={type === 'string' ? 4096 : undefined} data-modal-autofocus={index === 0 || undefined}
            onChange={(event) => { update(event.target.value) }} />}
          {description && <small>{description}</small>}
        </label>
      })}
      <p className={css.caption}>{t('runRealHint')}</p>
      {!available && <p className={css.formError} role="status">{t(connected ? 'runDraftInvalid' : 'engineOffline')}</p>}
      {error && <p className={css.formError} role="alert">{operationErrorText(t, error)}</p>}
    </form>
  </Modal>
}
