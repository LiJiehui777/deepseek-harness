/** Shared V3 approval form for the workbench and conversation. */
import { useState } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { HumanReviewDecision, HumanReviewView } from '../shared/runtime.ts'
import type { WorkbenchKey } from './locales.ts'
import css from './ConversationReviews.module.css'

interface Props {
  review: HumanReviewView
  disabled: boolean
  t: Translate<WorkbenchKey>
  decide: (approved: boolean, decision: HumanReviewDecision) => void
}

/**
 * Collect the operator's decision against one active receipt.
 * @param props - review policy, current gate availability, and submission callback.
 * @returns the typed fields, comment and decision buttons.
 */
export function ReviewControls({ review, disabled, t, decide }: Props) {
  const [comment, setComment] = useState('')
  const [values, setValues] = useState<Record<string, string>>({})
  const [error, setError] = useState<'reviewCommentError' | 'reviewFieldsError' | null>(null)
  const submit = (approved: boolean): void => {
    if (!approved && review.requireCommentOnReject && !comment.trim()) { setError('reviewCommentError'); return }
    const fields: NonNullable<HumanReviewDecision['fields']> = Object.create(null)
    for (const field of review.fields) {
      const raw = values[field.name]?.trim() ?? ''
      if (raw === '') {
        if (approved && field.required) { setError('reviewFieldsError'); return }
        continue
      }
      const value = field.type === 'number' ? Number(raw) : field.type === 'boolean' ? raw === 'true' : raw
      if (typeof value === 'number' && !Number.isFinite(value)) { setError('reviewFieldsError'); return }
      fields[field.name] = value
    }
    setError(null)
    decide(approved, { comment, fields })
  }
  const next = review.reworkCount + 1
  const reject = review.targetName && next <= review.maxReworks
    ? t('reviewReturnTo', { name: review.targetName, count: next, maximum: review.maxReworks }) : t('engineReject')
  return <section className={css.reviewForm} aria-label={t('reviewSettings')}>
    <label><span>{t('reviewComment')}{review.requireCommentOnReject ? ' *' : ''}</span>
      <textarea rows={3} maxLength={4096} disabled={disabled} value={comment}
        onChange={(event) => { setComment(event.target.value); setError(null) }} /></label>
    {review.fields.map((field) => {
      const change = (value: string): void => { setValues(state => ({ ...state, [field.name]: value })); setError(null) }
      return <label key={field.name}><span>{field.description || field.name}{field.required ? ' *' : ''}</span>
        {field.type === 'boolean' ? <select disabled={disabled} value={values[field.name] ?? ''}
          onChange={(event) => { change(event.target.value) }}>
          <option value="">{t('none')}</option><option value="true">{t('optionTrue')}</option><option value="false">{t('optionFalse')}</option>
        </select> : <Input disabled={disabled} value={values[field.name] ?? ''} type={field.type === 'number' ? 'number' : 'text'}
          step="any" maxLength={4096} onChange={(event) => { change(event.target.value) }} />}
      </label>
    })}
    {error && <p role="alert" className={css.error}>{t(error)}</p>}
    <div className={css.reviewActions}>
      <Button variant="outline" disabled={disabled} onClick={() => { submit(false) }}>{reject}</Button>
      <Button variant="primary" disabled={disabled} onClick={() => { submit(true) }}>{t('engineApprove')}</Button>
    </div>
  </section>
}
