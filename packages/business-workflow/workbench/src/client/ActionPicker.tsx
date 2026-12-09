/** Labeled inspector selection and shared workflow action choices. */
import { useState, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, Toast, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import { actionLabel, stepErrorText, type WorkbenchKey } from './locales.ts'
import css from './NodeInspector.module.css'

type Selection = { value: string; onChange: (value: string) => void }

/**
 * Display a native select inside an inspector field.
 * @param props - label, current value, change callback and options.
 * @returns a labeled, keyboard-operable select.
 */
export function InspectorSelect({ label, value, onChange, children }: Selection & { label: string; children: ReactNode }) {
  return <label className={css.field}><span>{label}</span><span className={css.selectWrap}>
    <select className={css.control} value={value} onChange={(event) => { onChange(event.target.value) }}>{children}</select>
    <IconChevronDownOutlineRegular className={css.selectArrow} />
  </span></label>
}

const categories = ['builtin', 'connector', 'plugin', 'mcp', 'subworkflow'] as const

/**
 * Display available action choices and retain a draft's missing selection.
 * @param props - catalog, localized labels, selected action id and change callback.
 * @returns the selector, action description, and any availability or write hint.
 */
export function ActionPicker({ catalog, value, onChange, t }: Selection & {
  catalog: readonly WorkflowActionDescriptor[]
  t: Translate<WorkbenchKey>
}) {
  const selected = catalog.find(action => action.id === value)
  const description = selected?.description[t('actionLanguage') === 'zh' ? 'zh' : 'en']
  return <>
    <InspectorSelect label={t('action')} value={value} onChange={onChange}>
      {!selected && <option value={value}>{actionLabel(t, value)}</option>}
      {categories.map((category) => {
        const group = catalog.filter(action => action.category === category)
        return group.length > 0 && <optgroup key={category} label={t(`actionCategory.${category}`)}>
          {group.map(action => <option key={action.id} value={action.id}>
            {actionLabel(t, action.id, action)} · {t(action.sideEffect === 'read' ? 'actionRead' : 'actionWrite')}
          </option>)}
        </optgroup>
      })}
    </InspectorSelect>
    {description && <p className={css.actionDescription}>{description}</p>}
    {!selected?.available && <p className={css.hint}>{stepErrorText(t, selected?.unavailableReason ?? '') ?? t('actionSetup')}</p>}
    {selected?.available && selected.sideEffect === 'write' && <p className={css.hint}>{t('actionWriteReview')}</p>}
  </>
}

/**
 * Copy a selected action's exact ID, including IDs retained by imported drafts.
 * @param props - current action ID and localized feedback.
 * @returns the ID and its clipboard control.
 */
export function ActionReference({ id, t }: { id: string; t: Translate<WorkbenchKey> }) {
  const [copyNotice, setCopyNotice] = useState<{ copied: boolean; sequence: number } | null>(null)
  return <>
    <div className={css.actionReference}>
      <span>{t('actionId')}</span>
      <Button size="sm" aria-label={t('copyActionId')} onClick={() => {
        void writeClipboard(id).then((copied) => {
          setCopyNotice(previous => ({ copied, sequence: (previous?.sequence ?? 0) + 1 }))
        })
      }}>{t('reviewCopy')}</Button>
      <code>{id}</code>
    </div>
    {copyNotice && <Toast key={copyNotice.sequence} text={t(copyNotice.copied ? 'actionIdCopied' : 'actionIdCopyFailed')}
      {...copyNotice.copied && { tone: 'success' }} onDone={() => { setCopyNotice(null) }} />}
  </>
}
