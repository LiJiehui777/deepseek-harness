/** Shared controls for native publication settings in Plugins and the workflow list. */
import { Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ConfigureWorkflowSubPluginRequest, WorkflowExposureMode, WorkflowSubPluginView } from '../shared/runtime.ts'
import type { EngineFace } from './engine-controller.ts'
import { stepErrorText } from './locales.ts'
import css from './SubPluginPanel.module.css'

const modes: readonly WorkflowExposureMode[] = ['exclusive-session', 'catalog', 'direct-tool']
type Locale = PropsLocale<'business-workflow'>

export function WorkflowSubPluginControls({ view, disabled, configure, t, policyOnly = false }: Locale & {
  view: WorkflowSubPluginView
  disabled: boolean
  policyOnly?: boolean
  configure: (request: ConfigureWorkflowSubPluginRequest) => void
}) {
  function change(patch: Partial<Pick<ConfigureWorkflowSubPluginRequest, 'enabled' | 'exposure' | 'allowSubworkflow'>>): void {
    configure({ workflowId: view.workflowId, expectedRevision: view.revision, enabled: view.enabled,
      exposure: view.exposure, allowSubworkflow: view.allowSubworkflow, ...patch })
  }
  return <div className={css.controls} aria-label={t('subPluginControls')} data-workflow-subplugin={view.workflowId}>
    {!policyOnly && <div className={css.row}>
      <span>{t('subPluginEnabled')}</span>
      <div className={css.value}>
        <Tag tone={view.ready ? 'success' : view.enabled ? 'warning' : 'neutral'}>
          {t(view.ready ? 'subPluginReady' : view.enabled ? 'subPluginBlocked' : 'subPluginDisabled')}
        </Tag>
        {view.maxSideEffect === 'write' && <Tag tone="warning">{t('actionWrite')}</Tag>}
        <Switch checked={view.enabled} onChange={(enabled) => { change({ enabled }) }} label={t('subPluginEnabled')} disabled={disabled} />
      </div>
    </div>}
    <label className={css.row}>
      <span>{t('subPluginExposure')}</span>
      <select className={css.mode} aria-label={t('subPluginExposure')} value={view.exposure} disabled={disabled || !view.native}
        onChange={(event) => { change({ exposure: event.target.value as WorkflowExposureMode }) }}>
        {modes.map(mode => <option key={mode} value={mode}>{t(`subPluginMode.${mode}`)}</option>)}
      </select>
    </label>
    <div className={css.row}>
      <span>{t('subPluginNested')}</span>
      <Switch checked={view.allowSubworkflow} onChange={(allowSubworkflow) => { change({ allowSubworkflow }) }}
        label={t('subPluginNested')} disabled={disabled || !view.native} />
    </div>
    {view.directTool && <code>{view.directTool}</code>}
    {!policyOnly && view.missingActions.length > 0 && <p>{t('subPluginMissing')} <code>{view.missingActions.join(', ')}</code></p>}
    {!policyOnly && view.unavailableActions.length > 0 && <p>{t('subPluginUnavailable')} <code>{view.unavailableActions.join(', ')}</code></p>}
  </div>
}

/** Render the same controls inside the authenticated DH Plugins page. */
export function WorkflowSubPluginsPanel({ t, view, useEngine, configureSubPlugin }: Locale
  & PropsRuntime<'plugins.item'> & InjectFace<EngineFace>) {
  const { subPlugins, error, busy, health } = useEngine(state => state)
  if (view === 'summary') return <>{t('subPluginSummary')}</>
  return <section className={css.panel} aria-label={t('subPluginTitle')} data-workflow-plugin-settings>
    {error && <p role="alert">{stepErrorText(t, error) ?? error}</p>}
    {subPlugins.length === 0 && <p>{t(health ? 'subPluginEmpty' : 'subPluginLoading')}</p>}
    {subPlugins.map(plugin => <article key={plugin.workflowId} className={css.card} aria-label={plugin.name}>
      <header className={css.cardHead}><h3>{plugin.name}</h3><Tag>{t('published', { version: plugin.version })}</Tag></header>
      <WorkflowSubPluginControls t={t} view={plugin} disabled={busy} configure={configureSubPlugin} />
    </article>)}
  </section>
}
