/** Show durable workflow runs and pending operator work. */
import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { Button, Tag, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EngineFace, EngineState } from './engine-controller.ts'
import type { EngineWorkItem, ProcessDetail, ProcessId } from '../shared/runtime.ts'
import { parseDraft } from '../shared/draft.ts'
import { workflowHookPrefix } from '../shared/triggers.ts'
import { RunInspection, RunReference } from './RunInspection.tsx'
import { shortRunId } from './run-evidence.ts'
import { ReviewControls } from './ReviewControls.tsx'
import { RetryStepControl } from './RetryStepControl.tsx'
import { operationErrorText, stepErrorText } from './locales.ts'
import css from './Workbench.module.css'

type Props = InjectFace<EngineFace> & PropsLocale<'business-workflow'> & { state: EngineState; inbox: boolean }

function StepWork({ item, run, panel }: { item: EngineWorkItem; run: ProcessDetail; panel: Props }) {
  const { state, t } = panel
  const canReview = item.kind === 'human' && item.status === 'waiting'
  const canArrive = item.kind === 'wait' && item.status === 'waiting'
  const callback = canArrive && state.health?.webhooksEnabled
    && parseDraft(run.draftJson).nodes.find(node => node.id === item.nodeId)?.callbackCredentialRef
  return <section className={css.stepWork}>
    {item.error && <p role="status" className={css.formError}>{stepErrorText(t, item.error) ?? t('progressBlockedHint')}</p>}
    {callback && <details className={css.runData}><summary>{t('triggerCallback')}</summary>
      <label className={css.field}><span>{t('triggerCallback')}</span>
        <input className={css.result} readOnly value={workflowHookPrefix + '/wait/' + run.id + '/' + item.id}
          onFocus={(event) => { event.target.select() }} />
      </label>
    </details>}
    <RetryStepControl item={item} busy={state.busy} t={t}
      retry={(receipt, options) => { panel.retryProcess(run.id, receipt, options) }} />
    {canReview && (item.review ? <ReviewControls review={item.review} disabled={state.busy} t={t}
      decide={(approved, decision) => { panel.reviewProcess(run.id, item.id, approved, decision) }} />
      : <div className={css.actions}>
        <Button variant="primary" disabled={state.busy} onClick={() => { panel.reviewProcess(run.id, item.id, true) }}>{t('engineApprove')}</Button>
        <Button variant="outline" disabled={state.busy} onClick={() => { panel.reviewProcess(run.id, item.id, false) }}>{t('engineReject')}</Button>
      </div>)}
    {canArrive && <Button variant="primary" disabled={state.busy} onClick={() => { panel.arriveProcess(run.id, item.id) }}>
      {t('engineArrive')}
    </Button>}
    {item.error && <details className={css.runData}><summary>{t('progressErrorDetails')}</summary>
      <pre className={css.result}>{item.error}</pre>
    </details>}
  </section>
}

/** Display the recorded run graph with selected-node evidence and local operator actions. */
export function EnginePanel(props: Props) {
  const { state, inbox, openProcess, t } = props
  const [selection, setSelection] = useState<ProcessId | null>(null)
  const reviews = state.runs.filter(item => item.pendingReview || (item.id === state.detail?.id
    && state.detail.items.some(task => task.kind === 'human' && task.status === 'waiting')))
  const legacy = state.runs.filter(item => item.status === 'running' && item.pendingReview === undefined
    && !reviews.some(review => review.id === item.id))
  const desired = selection ?? (inbox ? reviews[0]?.id : state.detail?.id) ?? (inbox ? undefined : state.runs[0]?.id)
  const run = state.detail?.id === desired ? state.detail : null
  useEffect(() => {
    if (desired && desired !== state.detail?.id) openProcess(desired)
  }, [desired, state.detail?.id, openProcess])
  const listed = inbox ? reviews : state.runs
  const blocked = run?.items.some(item => item.status === 'failed' || item.status === 'unavailable')
  const hasReview = run?.items.some(item => item.kind === 'human' && item.status === 'waiting')
  return <div>
    <div className={css.runToolbar}><Button variant="outline" size="sm" icon={<IconRefreshOutlineRegular />}
      disabled={state.busy} onClick={props.refreshEngine}>{t('refreshEngine')}</Button></div>
    {state.health && !state.health.connected && <p role="status" className={css.feedback}>{t('engineOffline')}</p>}
    {state.error && <p role="alert" className={css.feedback}>{operationErrorText(t, state.error)}</p>}
    {!listed.length && !run && <p className={css.empty}>{t(inbox ? 'emptyInbox' : 'emptyInstances')}</p>}
    <div className={css.runs}>
      {(listed.length > 0 || (inbox && legacy.length > 0)) && <aside className={css.runList} aria-label={t(inbox ? 'inbox' : 'instances')}>
        {listed.map(item => <button key={item.id} type="button" disabled={state.busy} aria-pressed={item.id === desired}
          className={clsx(css.runRow, item.id === desired && css.runSelected)} onClick={() => { setSelection(item.id) }}>
          <strong>{item.name}</strong>
          <span>{shortRunId(item.id)} · {t(reviews.includes(item) ? 'canvasState.review' : `process.${item.status}`)}</span>
        </button>)}
        {inbox && legacy.length > 0 && <details className={css.runData}>
          <summary>{t('checkEarlierRuns')}</summary>
          {legacy.map(item => <button key={item.id} type="button" disabled={state.busy}
            aria-pressed={item.id === desired} className={clsx(css.runRow, item.id === desired && css.runSelected)}
            onClick={() => { setSelection(item.id) }}>
            <strong>{item.name}</strong><span>{shortRunId(item.id)}</span>
          </button>)}
        </details>}
      </aside>}
      {run && <section className={css.runDetail} data-engine-process={run.id} data-run-status={run.status}>
        <div className={css.sectionHeader}><h3>{run.name}</h3>
          <Tag tone={blocked ? 'danger' : hasReview ? 'warning' : run.status === 'completed' ? 'success' : 'neutral'}>
            {t(blocked ? 'progressPhase.blocked' : hasReview ? 'canvasState.review' : `process.${run.status}`)}
          </Tag>
        </div>
        <div className={css.runMeta}>
          <RunReference key={run.id} id={run.id} t={t} />
          {run.source && <span>{t(`runSource.${run.source}`)}</span>}
          <span>{run.workflowVersion ? t('published', { version: run.workflowVersion }) : t('draft')}</span>
          {run.childRunId && <Button variant="outline" size="sm" disabled={state.busy}
            onClick={() => { if (run.childRunId) setSelection(run.childRunId) }}>{t('subWorkflowRun')}</Button>}
          {run.parentRunId && <Button variant="outline" size="sm" disabled={state.busy}
            onClick={() => { if (run.parentRunId) setSelection(run.parentRunId) }}>{t('parentWorkflowRun')}</Button>}
        </div>
        {inbox && !hasReview && <p className={css.caption}>{t('runNoReview')}</p>}
        <RunInspection key={run.id} run={run} actions={state.actions} t={t} preferReview={inbox}
          renderWork={item => <StepWork key={item.id} item={item} run={run} panel={props} />} />
        {run.status === 'running' && <div className={css.runFooter}><Button variant="outline" size="sm" disabled={state.busy}
          onClick={() => { props.cancelProcess(run.id) }}>{t('engineCancel')}</Button></div>}
      </section>}
    </div>
  </div>
}
