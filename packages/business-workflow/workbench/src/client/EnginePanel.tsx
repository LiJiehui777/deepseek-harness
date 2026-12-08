/** Render engine state and explicit local-operator actions. */
import { useEffect } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EngineFace, EngineState } from './engine-controller.ts'
import { parseDraft } from '../shared/draft.ts'
import { workflowHookPrefix } from '../shared/triggers.ts'
import { ReviewControls } from './ReviewControls.tsx'
import { RetryStepControl } from './RetryStepControl.tsx'
import { stepErrorText } from './locales.ts'
import css from './Workbench.module.css'

type Props = InjectFace<EngineFace> & PropsLocale<'business-workflow'> & { state: EngineState; inbox: boolean }

function outputText(json: string): string {
  const value: unknown = JSON.parse(json)
  if (value && typeof value === 'object' && 'result' in value && typeof value.result === 'string') return value.result
  return JSON.stringify(value, null, 2)
}

/** Display durable runs, current review/wait items, and stored node outputs. */
export function EnginePanel(props: Props) {
  const { state, t } = props
  const native = state.health?.engine === 'typescript'
  const { inbox, openProcess } = props
  const firstReview = state.runs.find(item => item.pendingReview)?.id
  const selectedReview = state.detail?.items.some(item => item.kind === 'human')
  useEffect(() => {
    if (inbox && firstReview && !selectedReview) openProcess(firstReview)
  }, [inbox, firstReview, selectedReview, openProcess])
  const listed = inbox ? state.runs.filter(item => item.pendingReview !== false
    || (item.id === state.detail?.id && selectedReview)) : state.runs
  const run = state.detail
  const blocked = run?.items.some(item => item.status === 'failed' || item.status === 'unavailable')
  const draft = run ? parseDraft(run.draftJson) : null
  return <div>
    <div className={css.sectionHeader}><p className={css.caption}>{t(native ? 'nativeStateSource' : 'engineStateSource')}</p>
      <Button variant="outline" disabled={state.busy} onClick={props.refreshEngine}>{t('refreshEngine')}</Button></div>
    {state.health && !state.health.connected && <p role="status" className={css.feedback}>{t(native ? 'nativeOffline' : 'engineOffline')} · {state.health.error}</p>}
    {state.error && <p role="alert" className={css.feedback}>{t('engineError')} · {stepErrorText(t, state.error) ?? state.error}</p>}
    {listed.length === 0 ? <p className={css.empty}>{t('emptyInstances')}</p> : <div className={css.runs}>
      <aside className={css.runList}>{listed.map(item => <button key={item.id} type="button"
        className={css.runRow} disabled={state.busy} onClick={() => { props.openProcess(item.id) }}>
        <strong>{item.name}</strong><span>{t(`process.${item.status}`)}{item.source && ' · ' + t(`runSource.${item.source}`)}</span>
        <small>{item.id}</small>
      </button>)}</aside>
      {run && <section className={css.runDetail} data-engine-process={run.id}>
        <header className={css.sectionHeader}><h3>{run.name}</h3><Tag>{t(blocked ? 'progressPhase.blocked' : `process.${run.status}`)}</Tag></header>
        <p className={css.caption}>{t('engineInstanceId')} · {run.id}</p>
        {run.source && <p className={css.caption}>{t('runSourceLabel')} · {t(`runSource.${run.source}`)}</p>}
        <p>{t('localOperator')}</p>{run.ownerSessionId && <p className={css.caption}>{t('fromConversation')} · {run.ownerSessionId}</p>}
        {run.childRunId && <Button variant="outline" size="sm" disabled={state.busy}
          onClick={() => { if (run.childRunId) props.openProcess(run.childRunId) }}>{t('subWorkflowRun')}</Button>}
        {(props.inbox ? run.items.filter(item => item.kind === 'human') : run.items).map(item => <div key={item.id} className={css.feedback}>
          <strong>{item.name}</strong><p>{t(`work.${item.status}`)}</p>
          {item.error && <p>{stepErrorText(t, item.error) ?? item.error}</p>}
          {item.kind === 'wait' && item.status === 'waiting' && state.health?.webhooksEnabled
            && draft?.nodes.find(node => node.id === item.nodeId)?.callbackCredentialRef
            && <label className={css.field}><span>{t('triggerCallback')}</span>
              <input className={css.result} readOnly value={workflowHookPrefix + '/wait/' + run.id + '/' + item.id}
                onFocus={(event) => { event.target.select() }} /></label>}
          <div className={css.actions}>
            <RetryStepControl item={item} busy={state.busy} t={t}
              retry={(receipt, options) => { props.retryProcess(run.id, receipt, options) }} />
            {item.kind === 'human' && item.status === 'waiting' && !item.review && <>
              <Button variant="primary" disabled={state.busy} onClick={() => { props.reviewProcess(run.id, item.id, true) }}>{t('engineApprove')}</Button>
              <Button variant="outline" disabled={state.busy} onClick={() => { props.reviewProcess(run.id, item.id, false) }}>{t('engineReject')}</Button>
            </>}
            {item.kind === 'wait' && item.status === 'waiting' && <Button variant="primary" disabled={state.busy}
              onClick={() => { props.arriveProcess(run.id, item.id) }}>{t('engineArrive')}</Button>}
          </div>
          {item.kind === 'human' && item.status === 'waiting' && item.review && <ReviewControls key={item.id} review={item.review}
            disabled={state.busy} t={t} decide={(approved, decision) => { props.reviewProcess(run.id, item.id, approved, decision) }} />}
        </div>)}
        {props.inbox && !run.items.some(item => item.kind === 'human' && item.status === 'waiting') && <p>{t('emptyInbox')}</p>}
        <h4>{t('engineCompleted')}</h4><ol>{run.completed.map(id => <li key={id}>{draft?.nodes.find(node => node.id === id)?.name}</li>)}</ol>
        {run.results.length > 0 && <><h4>{t('engineResults')}</h4>{run.results.map(result => <details key={result.nodeId}>
          <summary>{draft?.nodes.find(node => node.id === result.nodeId)?.name}</summary>
          <pre className={css.result}>{outputText(result.json)}</pre>
        </details>)}</>}
        {!!run.outputHistory?.length && <details>
          <summary>{t('engineOutputHistory')}</summary>
          {run.outputHistory.map(output => <details key={[output.nodeId, output.visit, output.itemIndex].join(':')}>
            <summary>{draft?.nodes.find(node => node.id === output.nodeId)?.name ?? output.nodeId} · {
              t('engineOutputVisit', { visit: output.visit })}{output.itemIndex === undefined ? '' :
              ' · ' + t('engineOutputItem', { item: output.itemIndex + 1 })}</summary>
            <pre className={css.result}>{outputText(output.json)}</pre>
          </details>)}
        </details>}
        {run.status === 'running' && <div className={css.actions}><Button variant="outline" disabled={state.busy}
          onClick={() => { props.cancelProcess(run.id) }}>{t('engineCancel')}</Button></div>}
      </section>}
    </div>}
  </div>
}
