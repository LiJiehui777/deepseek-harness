/** Review cards above the conversation composer, with DH-owned details over the same engine task. */
import { useMemo } from 'react'
import clsx from 'clsx'
import { Button, Modal, MarkdownText, Tag, IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ReviewFace } from './review-controller.ts'
import { parseDraft } from '../shared/draft.ts'
import { ConversationProcessCard } from './ConversationProcessCard.tsx'
import { ReviewControls } from './ReviewControls.tsx'
import { ConversationProgress } from './ConversationProgress.tsx'
import css from './ConversationReviews.module.css'

type Props = PropsRuntime<'conversation.input.dock'> & PropsLocale<'business-workflow'> & InjectFace<ReviewFace>

/** Show only the current conversation's reviews; inspection never submits a decision.
 * @param props - Session runtime, localized text, and scoped review controls.
 * @returns a pending-task card and an optional task-addressed review dialog.
 */
export function ConversationReviews({ useSession, useWorkflowReviews, refreshReviews, openReview, closeReview,
  decideReview, followProcess, unfollowProcess, cancelProcess, openProgress, closeProgress, retryProgress, t }: Props) {
  const session = useSession(value => value)
  const state = useWorkflowReviews(value => value)
  const labels = useMemo(() => ({ code: { copyLabel: t('reviewCopy'), copiedLabel: t('reviewCopied') }, footnotes: t('reviewFootnotes') }), [t])
  if (session.subagent !== null || session.removed || session.openState !== 'open') return null
  const { inbox, selected, detail, decision, progress, processActionError } = state
  const following = inbox?.following ?? []
  const actionError = processActionError ? t(`progressActionError.${processActionError.action}`) : ''
  const progressActionError = processActionError?.id === progress?.id ? actionError : ''
  const cardActionError = progressActionError ? '' : actionError
  const progressFollow = following.find(value => value.processId === progress?.id)
  const canUnfollowProgress = !!progressFollow && progressFollow.phase !== 'human'
    && !inbox?.items.some(value => value.processId === progress?.id)
  if (!selected && !progress && !inbox?.items.length && !following.length
    && !state.inboxError && !state.followError && !cardActionError) return null
  const run = detail?.process
  const processes = [...new Set([...following.map(value => value.processId), ...(inbox?.items ?? []).map(value => value.processId)])]
    .map(id => ({ id, follow: following.find(value => value.processId === id),
      tasks: (inbox?.items ?? []).filter(value => value.processId === id) }))
  const draft = run ? parseDraft(run.draftJson) : null
  const item = run?.items.find(value => value.id === selected?.taskId && value.kind === 'human')
  const node = draft?.nodes.find(value => value.id === item?.nodeId)
  const readError = state.inboxError ? t('reviewListFailed') : state.detailError ? t('reviewDetailFailed') : ''
  const submissionError = state.submitError === 'stale' ? t('reviewStale')
    : state.submitError === 'unconfirmed' ? t('reviewSubmitUnconfirmed') : ''
  const invalidDecision = state.submitError === 'comment' ? t('reviewCommentError')
    : state.submitError === 'fields' ? t('reviewFieldsError') : state.submitError === 'target' ? t('controlFlowReworkTarget') : ''
  const canReview = !!item && detail?.inputJson !== null && !state.busy && !readError && !submissionError && !decision
  const value: unknown = detail?.inputJson ? JSON.parse(detail.inputJson) : null
  return <>
    {(!!inbox?.items.length || !!following.length || !!state.inboxError || state.followError || !!cardActionError) && <section
      className={css.card} aria-label={t('progressRegion')} data-conversation-reviews>
      {state.inboxError && !selected && <p role="alert" className={css.error}>{t('reviewListFailed')}
        <Button variant="ghost" size="sm" onClick={refreshReviews} disabled={state.busy}>{t('progressRefresh')}</Button>
      </p>}
      {state.followError && <p role="alert" className={css.error}>{t('followUnconfirmed')}
        <Button variant="ghost" size="sm" onClick={refreshReviews} disabled={state.busy}>{t('progressRefresh')}</Button>
      </p>}
      {cardActionError && <p role="alert" className={css.error}>{cardActionError}
        <Button variant="ghost" size="sm" onClick={refreshReviews} disabled={state.busy}>{t('progressRefresh')}</Button>
      </p>}
      <div className={css.processes}>{processes.map(process => <ConversationProcessCard key={process.id}
        id={process.id} follow={process.follow} tasks={process.tasks}
        name={process.follow?.name ?? (run?.id === process.id ? run.name : t('reviewWorkflowInstance'))}
        running={session.running} busy={state.busy} t={t} openReview={openReview} openProgress={openProgress}
        followProcess={followProcess} refreshReviews={refreshReviews} unfollowProcess={unfollowProcess}
        cancelProcess={cancelProcess} />)}</div>
      {inbox && inbox.total > inbox.items.length && <p className={css.caption}>{t('reviewWindow', { count: inbox.items.length })}</p>}
    </section>}
    <ConversationProgress progress={progress} busy={state.busy} t={t} closeProgress={closeProgress} canUnfollow={canUnfollowProgress}
      actionError={progressActionError} refreshReviews={refreshReviews} openReview={openReview} openProgress={openProgress}
      retryProgress={retryProgress} unfollowProcess={unfollowProcess} cancelProcess={cancelProcess} />
    <Modal open={!!selected} onClose={closeReview} title={t('reviewTitle')} closeLabel={t('reviewClose')}
      className={clsx(css.dialog)} contentClassName={clsx(css.content)}
      footer={<>
        {!item?.review && (canReview || state.busy) ? <><Button variant="outline" disabled={!canReview} onClick={() => { decideReview(false) }}>{t('engineReject')}</Button>
          <Button variant="primary" disabled={!canReview} onClick={() => { decideReview(true) }}>{state.busy ? t('reviewSubmitting') : t('engineApprove')}</Button></>
          : <Button variant="outline" onClick={closeReview}>{t('reviewClose')}</Button>}
      </>}>
      <div data-conversation-review-detail>
        <header className={css.detailHeader}><span className={css.eyebrow}>{run?.name ?? t('reviewLoading')}</span>
          <h3>{selected?.name}</h3><p className={css.caption}>{t('engineInstanceId')} · {selected?.processId}</p>
          {run && <Tag>{t(`process.${run.status}`)}</Tag>}
        </header>
        {readError && <p role="alert" className={css.error}>{readError}
          {!submissionError && <Button variant="ghost" onClick={refreshReviews} disabled={state.busy}>{t('progressRefresh')}</Button>}
        </p>}
        {submissionError && <p role="alert" className={css.error}>{submissionError}
          <Button variant="ghost" onClick={refreshReviews} disabled={state.busy}>{t('progressRefresh')}</Button>
        </p>}
        {invalidDecision && <p role="alert" className={css.error}>{invalidDecision}</p>}
        {decision && <p role="status" className={css.success}><IconCheckOutlineRegular />{
          t(decision === 'approved' ? 'reviewApproved' : decision === 'reworked' ? 'reviewReworked' : 'reviewRejected')
        }</p>}
        {!detail && !readError && <p role="status">{t('reviewLoading')}</p>}
        {detail && !item && !decision && <p role="status" className={css.notice}>{t('reviewResolved')}</p>}
        {item && <>
          <p className={css.notice}>{t('reviewWaiting')}</p>
          <section className={css.section}><h4>{t('reviewInput')}</h4>
            {typeof value === 'string' ? <MarkdownText text={value} labels={labels} /> : <pre className={css.json}>{JSON.stringify(value, null, 2)}</pre>}
          </section>
          {node?.instruction && <section className={css.section}><h4>{t('reviewInstructions')}</h4><p className={css.instructions}>{node.instruction}</p></section>}
        </>}
        {!!run?.results.length && <section className={css.section}><h4>{t('reviewEvidence')}</h4>
          {run.results.map(result => <details key={result.nodeId} className={css.evidence}>
            <summary>{draft?.nodes.find(value => value.id === result.nodeId)?.name}</summary>
            <pre className={css.json}>{JSON.stringify(JSON.parse(result.json) as unknown, null, 2)}</pre>
          </details>)}
        </section>}
        {item?.review && <ReviewControls key={item.id} review={item.review} disabled={!canReview} t={t} decide={decideReview} />}
        <p className={css.caption}>{t('localOperator')}</p>
      </div>
    </Modal>
  </>
}
