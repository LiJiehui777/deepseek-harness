/** Single-node trial controls and local test sample management. */
import { useState } from 'react'
import clsx from 'clsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import type { DraftNode } from '../shared/types.ts'
import { formatTestJson } from '../shared/debug-samples.ts'
import type { DraftDebugState } from '../shared/debug-samples.ts'
import { stepErrorText } from './locales.ts'
import type { WorkbenchKey } from './locales.ts'
import css from './NodeInspector.module.css'

type Translator = Translate<WorkbenchKey>

/** Debug commands owned by the editor registration instead of the settings panel. */
export interface NodeDebugControls {
  debug: DraftDebugState
  testingNodeId: string | null
  test: () => Promise<void>
  editInputs: (json: string) => void
  pin: (json: string) => void
  unpin: () => void
}

function trialBlock(node: DraftNode, action: WorkflowActionDescriptor | undefined, t: Translator): string | undefined {
  if (node.kind === 'action' || (node.kind === 'foreach' && node.bodyKind !== 'agent')) {
    if (node.action.startsWith('subworkflow.')) return t('nodeTestUnsupported')
    if (action?.sideEffect === 'write') return t('nodeTestWriteForbidden')
    if (!action || !action.available) return stepErrorText(t, action?.unavailableReason ?? '') ?? t('actionSetup')
    return undefined
  }
  if (node.kind === 'agent' || node.kind === 'foreach' || node.kind === 'condition' || (node.kind === 'end' && node.outputMappingJson?.trim())) return undefined
  return t('nodeTestUnsupported')
}

/**
 * Render preview inputs, one-node execution, and browser-local pinned JSON.
 * @param props - selected node, current action state, and draft-owned debug commands.
 * @returns the debug section for the selected node.
 */
export function NodeTestSection({ node, action, controls, t }: {
  node: DraftNode
  action?: WorkflowActionDescriptor | undefined
  controls: NodeDebugControls
  t: Translator
}) {
  const { debug, testingNodeId, test, editInputs, pin, unpin } = controls
  const pinned = Object.hasOwn(debug.pinnedOutputs, node.id) ? debug.pinnedOutputs[node.id] : undefined
  const previous = Object.hasOwn(debug.lastTests, node.id) ? debug.lastTests[node.id] : undefined
  const [manual, setManual] = useState(pinned === undefined ? '' : formatTestJson(pinned))
  const [sampleError, setSampleError] = useState(false)
  const blocked = trialBlock(node, action, t)
  const loading = testingNodeId === node.id
  const commit = (json: string): void => {
    try { pin(json); setSampleError(false) }
    catch { setSampleError(true) }
  }
  return <details className={clsx(css.section, css.dataConfig)} data-node-tests>
    <summary>{t('testSection')}</summary>
    <div className={css.debugPanel} aria-busy={loading}>
      {blocked === undefined && <label className={css.field}><span>{t('testInputs')}</span>
        <textarea className={clsx(css.control, css.code)} rows={3} value={debug.inputsJson} spellCheck={false}
          onChange={(event) => { editInputs(event.target.value) }} />
      </label>}
      <Button variant="outline" size="sm" disabled={blocked !== undefined || testingNodeId !== null}
        onClick={() => { void test() }}>{t(loading ? 'testRunning' : 'testRunNode')}</Button>
      {blocked && <p className={css.hint}>{blocked}</p>}
      {previous?.error && <p className={css.debugError} role="status">{stepErrorText(t, previous.error) ?? t('testUnknownError')}</p>}
      {previous?.outputJson && <>
        <details className={css.source}><summary>{t('testResolved')}</summary>
          <pre aria-label={t('testResolved')}>{formatTestJson(previous.inputJson)}</pre>
        </details>
        <details className={css.source} open><summary>{t('testOutput')}</summary>
          <pre aria-label={t('testOutput')}>{formatTestJson(previous.outputJson)}</pre>
        </details>
        <Button size="sm" variant="outline" onClick={() => { commit(previous.outputJson) }}>{t('testPin')}</Button>
      </>}
      {pinned !== undefined && <div className={css.pinnedPreview} data-node-pinned>
        <p className={css.hint}>{t('testPinSaved')}</p>
        <pre aria-label={t('pinBadge')}>{formatTestJson(pinned)}</pre>
        <Button size="sm" variant="ghost" onClick={() => { unpin() }}>{t('testUnpin')}</Button>
      </div>}
      <details className={css.source}><summary>{t('testPinManual')}</summary>
        <label className={css.field}><span>{t('testPinJson')}</span>
          <textarea className={clsx(css.control, css.code)} value={manual} rows={4} spellCheck={false}
            onChange={(event) => { setManual(event.target.value); setSampleError(false) }} />
        </label>
        <p className={css.hint}>{t('testPinHint')}</p>
        <Button size="sm" variant="outline" disabled={!manual.trim()} onClick={() => { commit(manual) }}>{t('testPinSave')}</Button>
      </details>
      {sampleError && <p role="status" className={css.debugError}>{t('testInvalidSample')}</p>}
    </div>
  </details>
}
