/** Readable display and scoped editing controls for stored variable references. */
import clsx from 'clsx'
import { Button, IconCloseOutlineRegular, IconEditOutlineRegular, IconWarningOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkbenchKey } from './locales.ts'
import { parseTemplateTokens, type ResolvedVariable, type VariableExpectedType, type VariableGroup } from './variable-tokens.ts'
import { VariablePicker } from './VariablePicker.tsx'
import css from './NodeInspector.module.css'

type Translator = Translate<WorkbenchKey>

/**
 * Display a variable's current node and field labels with an optional removal action.
 * @param props - resolved reference, optional binding name and removal callback.
 * @returns a readable reference with a diagnostic for stale or malformed bindings.
 */
export function VariablePill({ variable, alias, t, onRemove }: {
  variable: ResolvedVariable
  alias?: string | undefined
  t: Translator
  onRemove?: (() => void) | undefined
}) {
  const invalid = variable.status !== 'valid'
  const field = [variable.groupName, variable.fieldLabel].filter(Boolean).join(' · ')
  const label = alias ? alias + ' ← ' + field : field
  const reference = label === variable.expression ? label : label + ' · ' + variable.expression
  const detail = invalid ? t('variableStatus.' + variable.status as WorkbenchKey) + ' · ' + reference : reference
  return <span className={clsx(css.variablePill, invalid && css.variablePillInvalid)} title={detail} data-variable-status={variable.status}>
    {invalid && <IconWarningOutlineRegular aria-hidden />}
    <span className={css.variablePillText}>{label}</span>
    {onRemove && <Button size="sm" className={css.variableIcon} icon={<IconCloseOutlineRegular />}
      aria-label={t('variableRemove', { field: alias ?? field })} onClick={onRemove} />}
  </span>
}

/**
 * Present one whole-value binding with replace, clear, and optional text editing.
 * @param props - current reference, available replacements, and edit callbacks.
 * @returns a labeled control in place of the fixed-value field.
 */
export function WholeVariableControl({ id, label, variable, expectedType, groups, t, onPick, onClear, onTextEdit }: {
  id?: string | undefined
  label: string
  variable: ResolvedVariable
  expectedType?: VariableExpectedType | undefined
  groups: readonly VariableGroup[]
  t: Translator
  onPick: Parameters<typeof VariablePicker>[0]['onPick']
  onClear: () => void
  onTextEdit?: (() => void) | undefined
}) {
  const type = variable.valueType
  return <div id={id} role="group" aria-label={t('variableBound', { field: label })}
    className={clsx(css.variableBar, variable.status !== 'valid' && css.variableBarInvalid)}>
    <VariablePill variable={variable} t={t} />
    {type && <Tag tone="neutral">{t('parameterType.' + type as WorkbenchKey)}</Tag>}
    <span className={css.variableBarActions}>
      {onTextEdit && <Button size="sm" className={css.variableIcon} icon={<IconEditOutlineRegular />}
        aria-label={t('variableEditText')} title={t('variableEditText')} onClick={onTextEdit} />}
      <VariablePicker groups={groups} label={label} expectedType={expectedType} compact
        selectedExpression={variable.expression} triggerText={t('variableReplace')} t={t} onPick={onPick} />
      <Button size="sm" className={css.variableIcon} icon={<IconCloseOutlineRegular />}
        aria-label={t('variableClear', { field: label })} onClick={onClear} />
    </span>
  </div>
}

/**
 * Present the editable references in a native template text field.
 * @param props - exact template text, applicable variables, and the edited-text callback.
 * @returns compact pills that can remove one occurrence while preserving the surrounding text.
 */
export function TemplateVariablePills({ text, groups, knownNodes, t, onChange }: {
  text: string
  groups: readonly VariableGroup[]
  knownNodes?: ReadonlyMap<string, string> | undefined
  t: Translator
  onChange: (text: string) => void
}) {
  const references = parseTemplateTokens(text, groups, knownNodes).filter(token => token.kind === 'var')
  if (!references.length) return null
  return <>
    <div className={css.variablePills}>{references.map(({ start, end, variable }) =>
      <VariablePill key={String(start) + ':' + variable.expression} variable={variable} t={t}
        onRemove={() => { onChange(text.slice(0, start) + text.slice(end)) }} />)}</div>
    {references.some(({ variable }) => variable.status !== 'valid') &&
      <p role="status" className={css.variableWarning}>{t('variableReferenceInvalid')}</p>}
  </>
}
