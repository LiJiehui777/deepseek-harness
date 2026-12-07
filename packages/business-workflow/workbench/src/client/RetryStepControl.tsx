/** Operator control for retrying an exact failed workflow step. */
import { useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EngineWorkItem, RetryWorkflowStepOptions, WorkItemId } from '../shared/runtime.ts'
import type { WorkbenchKey } from './locales.ts'

/** Offer an explicit confirmation when an external write may already have taken effect. */
export function RetryStepControl({ item, busy, retry, t }: {
  item: EngineWorkItem
  busy: boolean
  retry: (receipt: WorkItemId, options: RetryWorkflowStepOptions) => void
  t: Translate<WorkbenchKey>
}) {
  const [confirmation, setConfirmation] = useState<WorkItemId>()
  if (!item.retryable) return null
  const close = () => { setConfirmation(undefined) }
  return <>
    <Button variant="outline" size="sm" disabled={busy} onClick={() => {
      if (item.uncertainStep) setConfirmation(item.id)
      else retry(item.id, {})
    }}>{t('engineRetryStep')}</Button>
    <Modal open={confirmation === item.id} onClose={close} title={t('retryUncertainTitle')} closeLabel={t('retryCancel')}
      footer={<>
        <Button variant="outline" onClick={close}>{t('retryCancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => { close(); retry(item.id, { confirmUncertain: true }) }}>
          {t('retryVerified')}
        </Button>
      </>}>
      <p>{t('retryUncertainBody')}</p>
    </Modal>
  </>
}
