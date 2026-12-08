/** Labeled inspector selection and shared workflow action choices. */
import type { ReactNode } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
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

const categories = ['builtin', 'connector', 'mcp', 'subworkflow'] as const

/**
 * Display available action choices and retain a draft's missing selection.
 * @param props - catalog, localized labels, selected action id and change callback.
 * @returns the action selector and its availability or write hint.
 */
export function ActionPicker({ catalog, value, onChange, t }: Selection & {
  catalog: readonly WorkflowActionDescriptor[]
  t: Translate<WorkbenchKey>
}) {
  const selected = catalog.find(action => action.id === value)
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
    {!selected?.available && <p className={css.hint}>{stepErrorText(t, selected?.unavailableReason ?? '') ?? t('actionSetup')}</p>}
    {selected?.available && selected.sideEffect === 'write' && <p className={css.hint}>{t('actionWrite')}</p>}
  </>
}
