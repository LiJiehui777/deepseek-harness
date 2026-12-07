/** Render engine state and explicit local-operator actions. */
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EngineFace, EngineState } from './engine-controller.ts'
import { parseDraft } from '../shared/draft.ts'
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
  const run = state.detail
  const blocked = run?.items.some(item => item.status === 'failed' || item.status === 'unavailable')
  const draft = run ? parseDraft(run.draftJson) : null
  return <div>
    <div className={css.sectionHeader}><p className={css.caption}>{t(native ? 'nativeStateSource' : 'engineStateSource')}</p>
      <Button variant="outline" disabled={state.busy} onClick={props.refreshEngine}>{t('refreshEngine')}</Button></div>
    {state.health && !state.health.connected && <p role="status" className={css.feedback}>{t(native ? 'nativeOffline' : 'engineOffline')} · {state.health.error}</p>}
    {state.error && <p role="alert" className={css.feedback}>{t('engineError')} · {stepErrorText(t, state.error) ?? state.error}</p>}
    {state.runs.length === 0 ? <p className={css.empty}>{t('emptyInstances')}</p> : <div className={css.runs}>
      <aside className={css.runList}>{state.runs.map(item => <button key={item.id} type="button"
        className={css.runRow} disabled={state.busy} onClick={() => { props.openProcess(item.id) }}>
        <strong>{item.name}</strong><span>{t(`process.${item.status}`)}</span><small>{item.id}</small>
      </button>)}</aside>
      {run && <section className={css.runDetail} data-engine-process={run.id}>
        <header className={css.sectionHeader}><h3>{run.name}</h3><Tag>{t(blocked ? 'progressPhase.blocked' : `process.${run.status}`)}</Tag></header>
        <p className={css.caption}>{t('engineInstanceId')} · {run.id}</p>
        <p>{t('localOperator')}</p>{run.ownerSessionId && <p className={css.caption}>{t('fromConversation')} · {run.ownerSessionId}</p>}
        {run.childRunId && <Button variant="outline" size="sm" disabled={state.busy}
          onClick={() => { if (run.childRunId) props.openProcess(run.childRunId) }}>{t('subWorkflowRun')}</Button>}
        {(props.inbox ? run.items.filter(item => item.kind === 'human') : run.items).map(item => <div key={item.id} className={css.feedback}>
          <strong>{item.name}</strong><p>{t(`work.${item.status}`)}</p>
          {item.error && <p>{stepErrorText(t, item.error) ?? item.error}</p>}
          <div className={css.actions}>
            <RetryStepControl item={item} busy={state.busy} t={t}
              retry={(receipt, options) => { props.retryProcess(run.id, receipt, options) }} />
            {item.kind === 'human' && item.status === 'waiting' && <>
              <Button variant="primary" disabled={state.busy} onClick={() => { props.reviewProcess(run.id, item.id, true) }}>{t('engineApprove')}</Button>
              <Button variant="outline" disabled={state.busy} onClick={() => { props.reviewProcess(run.id, item.id, false) }}>{t('engineReject')}</Button>
            </>}
            {item.kind === 'wait' && item.status === 'waiting' && <Button variant="primary" disabled={state.busy}
              onClick={() => { props.arriveProcess(run.id, item.id) }}>{t('engineArrive')}</Button>}
          </div>
        </div>)}
        {props.inbox && !run.items.some(item => item.kind === 'human' && item.status === 'waiting') && <p>{t('emptyInbox')}</p>}
        <h4>{t('engineCompleted')}</h4><ol>{run.completed.map(id => <li key={id}>{draft?.nodes.find(node => node.id === id)?.name}</li>)}</ol>
        {run.results.length > 0 && <><h4>{t('engineResults')}</h4>{run.results.map(result => <details key={result.nodeId}>
          <summary>{draft?.nodes.find(node => node.id === result.nodeId)?.name}</summary>
          <pre className={css.result}>{outputText(result.json)}</pre>
        </details>)}</>}
        {run.status === 'running' && <div className={css.actions}><Button variant="outline" disabled={state.busy}
          onClick={() => { props.cancelProcess(run.id) }}>{t('engineCancel')}</Button></div>}
      </section>}
    </div>}
  </div>
}
