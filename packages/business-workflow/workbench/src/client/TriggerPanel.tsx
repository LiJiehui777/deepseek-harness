/** Local operator management of scheduled and signed workflow starts. */
import { useEffect, useState } from 'react'
import { Button, Input, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EngineFace } from './engine-controller.ts'
import { stepErrorText } from './locales.ts'
import type { WorkbenchKey } from './locales.ts'
import type { SaveWorkflowTriggerRequest, ScheduleTriggerRule, WorkflowTriggerView } from '../shared/triggers.ts'
import css from './TriggerPanel.module.css'

type Translator = Translate<WorkbenchKey>
type WorkflowChoice = { id: string; name: string }
type TriggerActions = Pick<EngineFace, 'listTriggers' | 'saveTrigger' | 'deleteTrigger' | 'runTriggerNow'>

const defaultRule: ScheduleTriggerRule = { kind: 'daily', timezone: 'Asia/Shanghai', timeOfDay: '09:00',
  intervalSeconds: 60, weekdays: [1], cron: '0 9 * * 1-5' }
const cadence = ['every', 'daily', 'weekly', 'cron'] as const
const days = [0, 1, 2, 3, 4, 5, 6] as const

function startEdit(workflowId: string): SaveWorkflowTriggerRequest {
  return { expectedRevision: 0, workflowId, name: '', kind: 'schedule', enabled: true, inputsJson: '{}',
    schedule: { ...defaultRule }, maxConcurrentRuns: 1, minIntervalSeconds: 60 }
}

function formatTime(value: string, t: Translator, timeZone?: string): string {
  if (!value) return t('none')
  const date = new Intl.DateTimeFormat(t('actionLanguage'), { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value))
  return timeZone ? date + ' · ' + timeZone : date
}

interface FormProps {
  workflows: readonly WorkflowChoice[]
  value: SaveWorkflowTriggerRequest
  update: (value: SaveWorkflowTriggerRequest) => void
  submit: () => void
  close: () => void
  busy: boolean
  t: Translator
}

function TriggerForm({ workflows, value, update, submit, close, busy, t }: FormProps) {
  const write = (patch: Partial<SaveWorkflowTriggerRequest>): void => { update({ ...value, ...patch }) }
  const schedule = value.schedule ?? defaultRule
  const webhook = value.webhook ?? { secretCredentialRef: '' }
  const timing = (patch: Partial<ScheduleTriggerRule>): void => { write({ schedule: { ...schedule, ...patch } }) }
  return <form className={css.form} onSubmit={(event) => { event.preventDefault(); submit() }}>
    <div className={css.fields}>
      <label><span>{t('triggerWorkflow')}</span>
        <select aria-label={t('triggerWorkflow')} value={value.workflowId} required disabled={!!value.id} onChange={(event) => { write({ workflowId: event.target.value }) }}>
          <option value="">{t('none')}</option>
          {workflows.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label><span>{t('triggerName')}</span><Input value={value.name} maxLength={120} required
        onChange={(event) => { write({ name: event.target.value }) }} /></label>
      <label><span>{t('triggerKind')}</span>
        <select aria-label={t('triggerKind')} value={value.kind} disabled={!!value.id} onChange={(event) => {
          const kind = event.target.value === 'webhook' ? 'webhook' : 'schedule'
          write({ kind, schedule: kind === 'schedule' ? defaultRule : undefined,
            webhook: kind === 'webhook' ? { secretCredentialRef: '' } : undefined })
        }}>
          <option value="schedule">{t('trigger.schedule')}</option><option value="webhook">{t('trigger.webhook')}</option>
        </select>
      </label>
      {value.kind === 'schedule' ? <>
        <label><span>{t('triggerCadence')}</span>
          <select aria-label={t('triggerCadence')} value={schedule.kind} onChange={(event) => {
            const kind = cadence.find(entry => entry === event.target.value)
            if (kind) timing({ ...defaultRule, timezone: schedule.timezone, kind })
          }}>{cadence.map(kind => <option key={kind} value={kind}>{t(`triggerCadence.${kind}`)}</option>)}</select>
        </label>
        <label><span>{t('triggerTimezone')}</span><Input value={schedule.timezone} required
          onChange={(event) => { timing({ timezone: event.target.value }) }} /></label>
        {schedule.kind === 'every' && <label><span>{t('triggerInterval')}</span>
          <Input type="number" min={60} required value={schedule.intervalSeconds ?? ''}
            onChange={(event) => { timing({ intervalSeconds: Number(event.target.value) }) }} /></label>}
        {(schedule.kind === 'daily' || schedule.kind === 'weekly') && <label><span>{t('triggerClock')}</span>
          <Input type="time" required value={schedule.timeOfDay ?? ''}
            onChange={(event) => { timing({ timeOfDay: event.target.value }) }} /></label>}
        {schedule.kind === 'weekly' && <fieldset className={css.weekdays}><legend>{t('triggerWeekdays')}</legend>{days.map((day) => {
          const selected = schedule.weekdays ?? []
          return <label key={day}><input type="checkbox" checked={selected.includes(day)} onChange={(event) => {
            timing({ weekdays: event.target.checked ? [...selected, day] : selected.filter(value => value !== day) })
          }} />{t(`triggerDay.${day}`)}</label>
        })}</fieldset>}
        {schedule.kind === 'cron' && <label><span>{t('triggerCron')}</span><Input value={schedule.cron ?? ''} required
          onChange={(event) => { timing({ cron: event.target.value }) }} /></label>}
      </> : <>
        <label><span>{t('triggerSecretRef')}</span><Input value={webhook.secretCredentialRef} maxLength={128} required
          onChange={(event) => { write({ webhook: { ...webhook, secretCredentialRef: event.target.value } }) }} /></label>
        <label><span>{t('triggerBodyLimit')}</span><Input type="number" min={1} max={131072} value={webhook.maxBodyBytes ?? 65536}
          onChange={(event) => { write({ webhook: { ...webhook, maxBodyBytes: Number(event.target.value) } }) }} /></label>
        <label><span>{t('triggerSkew')}</span><Input type="number" min={1} max={900} value={webhook.timestampSkewSeconds ?? 300}
          onChange={(event) => { write({ webhook: { ...webhook, timestampSkewSeconds: Number(event.target.value) } }) }} /></label>
        <label className={css.wide}><span>{t('triggerMapping')}</span>
          <textarea rows={3} value={webhook.inputMappingJson ?? ''} spellCheck={false}
            onChange={(event) => { write({ webhook: { ...webhook, inputMappingJson: event.target.value } }) }} /></label>
      </>}
      <label><span>{t('triggerConcurrency')}</span><Input type="number" min={1} max={32} required value={value.maxConcurrentRuns ?? 1}
        onChange={(event) => { write({ maxConcurrentRuns: Number(event.target.value) }) }} /></label>
      <label><span>{t('triggerCooldown')}</span><Input type="number" min={1} max={86400} required value={value.minIntervalSeconds ?? 60}
        onChange={(event) => { write({ minIntervalSeconds: Number(event.target.value) }) }} /></label>
      <label className={css.wide}><span>{t('triggerInputs')}</span><textarea rows={3} value={value.inputsJson} spellCheck={false}
        onChange={(event) => { write({ inputsJson: event.target.value }) }} /></label>
    </div>
    <div className={css.controls}>
      <label><input type="checkbox" checked={value.enabled} onChange={(event) => { write({ enabled: event.target.checked }) }} />
        {t('triggerEnabled')}</label>
      <Button type="submit" variant="primary" disabled={busy}>{t('triggerSave')}</Button>
      <Button variant="outline" disabled={busy} onClick={close}>{t('triggerCloseEdit')}</Button>
    </div>
  </form>
}

function editable(row: WorkflowTriggerView): SaveWorkflowTriggerRequest {
  const { id, revision, workflowId, name, kind, enabled, inputsJson, maxConcurrentRuns, minIntervalSeconds, schedule, webhook } = row
  return { id, expectedRevision: revision, workflowId, name, kind, enabled, inputsJson, maxConcurrentRuns,
    minIntervalSeconds, schedule, webhook }
}

/** View and configure automation attached to current native publications. */
interface PanelProps extends TriggerActions {
  workflows: readonly WorkflowChoice[]
  webhooksEnabled: boolean
  revision?: number | undefined
  t: Translator
  openRun: (id: string) => void
}

export function TriggerPanel({
  workflows, webhooksEnabled, revision, t, openRun, listTriggers, saveTrigger, deleteTrigger, runTriggerNow,
}: PanelProps) {
  const [rows, setRows] = useState<WorkflowTriggerView[]>([])
  const [edit, setEdit] = useState<SaveWorkflowTriggerRequest | null>(null)
  const [pendingDelete, setPendingDelete] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')

  const errorText = (cause: unknown): string => cause instanceof Error ? cause.message : 'WORKFLOW_TRIGGER_FAILED'
  useEffect(() => {
    let current = true
    setBusy(true)
    void listTriggers().then((result) => { if (current) setRows(result) })
      .catch((cause: unknown) => { if (current) setError(errorText(cause)) })
      .finally(() => { if (current) setBusy(false) })
    return () => { current = false }
  }, [listTriggers, revision])

  const perform = (operation: () => Promise<unknown>, after?: () => void): void => {
    if (busy) return
    setBusy(true)
    setError('')
    void operation().then(listTriggers).then((result) => { setRows(result); after?.() })
      .catch((cause: unknown) => { setError(errorText(cause)) }).finally(() => { setBusy(false) })
  }

  const availableWorkflows = edit?.id && !workflows.some(value => value.id === edit.workflowId)
    ? [...workflows, { id: edit.workflowId, name: edit.workflowId }] : workflows
  return <section className={css.panel} aria-label={t('triggers')} data-workflow-triggers>
    <header className={css.header}>
      <h2>{t('triggers')}</h2>
      <div className={css.controls}>
        <Button variant="outline" disabled={busy} onClick={() => { perform(() => Promise.resolve()) }}>{t('refreshEngine')}</Button>
        <Button variant="primary" disabled={busy || !workflows.length} onClick={() => { setEdit(startEdit(workflows[0]?.id ?? '')) }}>
          {t('triggerNew')}
        </Button>
      </div>
    </header>
    {error && <p className={css.notice} role="alert">{stepErrorText(t, error) ?? t('triggerFailed')}</p>}
    {!webhooksEnabled && <p className={css.caption}>{t('triggerHooksDisabled')}</p>}
    {!workflows.length && <p className={css.caption}>{t('triggerNoPublications')}</p>}
    {edit && <TriggerForm key={edit.id ?? 'new'} value={edit} update={setEdit} workflows={availableWorkflows} busy={busy} t={t}
      close={() => { setEdit(null) }} submit={() => { perform(() => saveTrigger(edit), () => { setEdit(null) }) }} />}
    {!rows.length && !busy && <p className={css.caption}>{t('triggerEmpty')}</p>}
    <div className={css.grid}>
      {rows.map(row => <article key={row.id} className={css.card} data-trigger-id={row.id}>
        <header className={css.header}><h3>{row.name}</h3><Tag tone={row.enabled ? 'success' : 'warning'}>
          {t(row.enabled ? 'triggerEnabled' : 'triggerDisabled')}</Tag></header>
        <p className={css.caption}>{workflows.find(item => item.id === row.workflowId)?.name ?? row.workflowId} · {t(`trigger.${row.kind}`)}</p>
        <dl className={css.facts}>
          {!!row.schedule && <><dt>{t('triggerNextAt')}</dt><dd>{formatTime(row.nextRunAt, t, row.schedule.timezone)}</dd></>}
          <dt>{t('triggerLastAt')}</dt><dd>{formatTime(row.lastTriggeredAt, t)}</dd>
          {row.lastError && <><dt>{t('triggerLastError')}</dt><dd>{stepErrorText(t, row.lastError) ?? row.lastError}</dd></>}
          {row.webhook && <>
            <dt>{t('triggerSecretRef')}</dt>
            <dd><code>{row.webhook.secretCredentialRef}</code> · {t(row.secretReady ? 'triggerSecretReady' : 'triggerSecretMissing')}</dd>
            <dt>{t('triggerCallback')}</dt>
            <dd><code>{row.webhookPath.slice(0, -54)}…</code></dd>
          </>}
        </dl>
        <div className={css.controls}>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => { setEdit(editable(row)) }}>{t('edit')}</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => {
            perform(() => saveTrigger({ ...editable(row), enabled: !row.enabled }))
          }}>{t(row.enabled ? 'triggerDisable' : 'triggerEnable')}</Button>
          <Button variant="outline" size="sm" disabled={busy || !row.enabled} onClick={() => {
            perform(() => runTriggerNow(row.id))
          }}>{t('triggerRunNow')}</Button>
          {row.lastRunId && <Button variant="outline" size="sm" onClick={() => { openRun(row.lastRunId) }}>{t('triggerLastRun')}</Button>}
          {row.webhookPath && <Button variant="outline" size="sm" onClick={() => {
            void Promise.resolve().then(() => navigator.clipboard.writeText(row.webhookPath))
              .then(() => { setCopied(row.id) }).catch(() => { setError('WORKFLOW_TRIGGER_COPY_FAILED') })
          }}>{t(copied === row.id ? 'triggerCopied' : 'triggerCopy')}</Button>}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setPendingDelete(row.id) }}>{t('triggerDelete')}</Button>
          {pendingDelete === row.id && <>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => {
              perform(() => deleteTrigger(row.id, row.revision), () => { setPendingDelete(''); if (edit?.id === row.id) setEdit(null) })
            }}>{t('triggerConfirmDelete')}</Button>
            <Button variant="ghost" size="sm" onClick={() => { setPendingDelete('') }}>{t('triggerCloseEdit')}</Button>
          </>}
        </div>
      </article>)}
    </div>
  </section>
}
