/** Shared package export settings and browser download. */
import { useId, useState } from 'react'
import clsx from 'clsx'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkflowDraft } from '../shared/types.ts'
import type { WorkflowPackageExposure } from '../shared/runtime.ts'
import {
  buildWorkflowPlugin, WORKFLOW_PLUGIN_REPOSITORY, workflowPluginExportDefaults, workflowPluginExportSchema,
} from '../shared/workflow-plugin-export.ts'
import { zipWorkflowPlugin } from '../shared/workflow-plugin-zip.ts'
import css from './Workbench.module.css'

const repositoryStorageKey = 'dsh.workflow-plugin-export.repository-url'
const repositorySchema = workflowPluginExportSchema.shape.repositoryUrl

function savedRepositoryUrl(): string {
  try {
    const saved = repositorySchema.safeParse(localStorage.getItem(repositoryStorageKey) ?? undefined)
    return saved.success ? saved.data : WORKFLOW_PLUGIN_REPOSITORY
  } catch (_storageUnavailable) {
    return WORKFLOW_PLUGIN_REPOSITORY
  }
}

function rememberRepositoryUrl(input: string): void {
  const parsed = repositorySchema.safeParse(input)
  if (!parsed.success) return
  try {
    localStorage.setItem(repositoryStorageKey, parsed.data)
  } catch (_storageUnavailable) {
    // Export can continue when the browser cannot persist the preference.
  }
}

const modes: readonly WorkflowPackageExposure[] = ['manual', 'auto', 'direct_tool']
const fields = [
  ['packageName', 'packageExportName', 214],
  ['id', 'packageExportId', 80],
  ['version', 'packageExportVersion', 128],
  ['directory', 'packageExportDirectory', 80],
] as const

interface Props extends PropsLocale<'business-workflow'> {
  draft: WorkflowDraft
  download: (content: Blob, filename: string) => void
  close: () => void
}

/**
 * Configure and download the current draft as a content plugin.
 * @param props - draft, download callback and localization.
 * @returns the export settings dialog.
 */
export function WorkflowPluginExportDialog(props: Props) {
  const { draft, download, close, t } = props
  const [options, setOptions] = useState(() => ({ ...workflowPluginExportDefaults(draft), repositoryUrl: savedRepositoryUrl() }))
  const repositoryHint = useId()
  const repositoryInvalid = !repositorySchema.safeParse(options.repositoryUrl).success
  const [error, setError] = useState(false)
  const valid = workflowPluginExportSchema.safeParse(options).success
  const submit = (): void => {
    try {
      const bundle = buildWorkflowPlugin(draft, options)
      download(new Blob([zipWorkflowPlugin(bundle)], { type: 'application/zip' }), bundle.directory + '-v' + bundle.version + '.zip')
      close()
    } catch { setError(true) }
  }
  return <Modal open title={t('packageExport')} closeLabel={t('dismiss')} onClose={close} className={clsx(css.dialog)} footer={<>
    <Button variant="ghost" onClick={close}>{t('retryCancel')}</Button>
    <Button variant="primary" disabled={!valid} onClick={submit}>{t('packageDownload')}</Button>
  </>}>
    <div className={css.packageExportFields}>
      {fields.map(([field, label, maxLength]) => <label className={css.field} key={field}><span>{t(label)}</span>
        <Input value={options[field]} maxLength={maxLength} onChange={(event) => {
          const value = event.target.value.trim()
          setOptions(current => ({ ...current, [field]: value }))
        }} />
      </label>)}
      <label className={css.field}><span>{t('subPluginExposure')}</span>
        <select value={options.exposureMode} onChange={(event) => {
          const exposureMode = modes.find(mode => mode === event.target.value)
          if (exposureMode) setOptions(current => ({ ...current, exposureMode }))
        }}>{modes.map(mode => <option value={mode} key={mode}>{t(`packageMode.${mode}`)}</option>)}</select>
      </label>
      <label className={css.field}><span>{t('packageExportCommit')}</span>
        <Input value={options.commit ?? ''} maxLength={40} onChange={(event) => {
          const commit = event.target.value.trim()
          setOptions(current => ({ ...current, commit }))
        }} />
      </label>
    </div>
    <p className={css.caption}>{t('packageExportCommitHint')}</p>
    <label className={css.field}><span>{t('packageExportRepository')}</span>
      <Input type="url" value={options.repositoryUrl} maxLength={2048} spellCheck={false} autoComplete="off"
        aria-invalid={repositoryInvalid} aria-describedby={repositoryHint}
        onChange={(event) => {
          const repositoryUrl = event.currentTarget.value
          setOptions(current => ({ ...current, repositoryUrl }))
          rememberRepositoryUrl(repositoryUrl)
        }} />
    </label>
    <p id={repositoryHint} className={repositoryInvalid ? css.formError : css.caption} role={repositoryInvalid ? 'alert' : undefined}>
      {t(repositoryInvalid ? 'packageExportRepositoryInvalid' : 'packageExportRepositoryHint')}
    </p>
    {options.dependencies.length > 0 && <fieldset className={css.packageExportDependencies}>
      <legend>{t('packageExportDependencies')}</legend>
      {options.dependencies.map(dependency => <label className={css.field} key={dependency.actionId}>
        <code>{dependency.actionId}</code>
        <Input aria-label={t('packageExportHintFor', { action: dependency.actionId })}
          value={dependency.pluginHint ?? ''} placeholder={t('packageExportPluginHint')} maxLength={256}
          onChange={(event) => {
            const pluginHint = event.target.value
            setOptions(current => ({ ...current, dependencies: current.dependencies.map(item =>
              item.actionId === dependency.actionId ? { ...item, pluginHint } : item) }))
          }} />
      </label>)}
    </fieldset>}
    {(error || (!valid && !repositoryInvalid)) && <p role="alert" className={css.formError}>{t('packageExportInvalid')}</p>}
  </Modal>
}
