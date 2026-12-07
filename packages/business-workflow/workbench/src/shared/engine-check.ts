/** The engine integration example is available to both the editor and Host checks. */
import { createTemplate } from './draft.ts'
import type { WorkflowDraft } from './types.ts'

type Label = 'engineSample' | 'engineSampleDescription' | 'start' | 'echo' | 'review' | 'reviewer'
  | 'waitReceipt' | 'gate' | 'defaultCondition' | 'endPassed' | 'endFailed'

/**
 * Create the bundled draft for data passing, review, manual receipt and a Boolean branch.
 * @param t - presentation labels for the example.
 * @returns a fresh editable v1 draft.
 */
export function createEngineCheckDraft(t: (key: Label) => string): WorkflowDraft {
  const engineSample = createTemplate('engine-check', t('engineSample'), t('engineSampleDescription'), [
    { kind: 'start', name: t('start') },
    { kind: 'action', name: t('echo'), action: 'core.echo' },
    { kind: 'human', name: t('review'), role: t('reviewer') },
    { kind: 'wait', name: t('waitReceipt') },
    { kind: 'condition', name: t('gate'), instruction: t('defaultCondition') },
    { kind: 'end', name: t('endPassed') },
    { kind: 'end', name: t('endFailed') },
  ])
  engineSample.inputs = [{ name: 'approved', description: t('gate'), type: 'boolean', required: true }]
  const condition = engineSample.nodes[4], firstEnd = engineSample.nodes[5]
  if (condition && firstEnd) {
    condition.source = ''; condition.field = 'approved'; condition.otherwise = 'engine-check-6'
    firstEnd.next = ''
    const lastEnd = engineSample.nodes[6]
    if (lastEnd) lastEnd.source = condition.id
  }
  return engineSample
}
