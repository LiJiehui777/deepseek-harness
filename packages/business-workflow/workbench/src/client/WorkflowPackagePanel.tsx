/** Installed workflow cards and read-only preview in the workbench. */
import { useMemo, useState } from 'react'
import { Button, Tag, IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseDraft } from '../shared/draft.ts'
import type { WorkflowPackageView } from '../shared/runtime.ts'
import type { EngineFace, EngineState } from './engine-controller.ts'
import { operationErrorText, stepErrorText } from './locales.ts'
import { WorkflowSubPluginControls } from './SubPluginPanel.tsx'
import { WorkflowCanvas } from './WorkflowCanvas.tsx'
import css from './Workbench.module.css'

type Locale = PropsLocale<'business-workflow'>

interface CardsProps extends Locale,
  Pick<InjectFace<EngineFace>, 'activateWorkflowPackage' | 'deactivateWorkflowPackage' | 'configureSubPlugin'> {
  engine: EngineState
  preview: (id: string) => void
  fork: (id: string) => void
}

/**
 * List installed workflow packages with their health and publication controls.
 * @param props - live catalog, operator actions and localization.
 * @returns the plugin workflow section.
 */
export function WorkflowPackageCards(props: CardsProps) {
  const { engine, t } = props
  return <section className={css.flowSection}>
    <h2 className={css.listHeading}>{t('workflowPackageSection')}</h2>
    <div className={css.flowGrid}>{engine.workflowPackages.map((item) => {
      const policy = engine.subPlugins.find(value => value.workflowId === item.managedTemplateId)
      return <article key={item.id} data-workflow-package={item.id} className={css.flowCard}>
        <header className={css.flowCardHead}>
          <h2 title={item.title}>{item.title}</h2>
          <Tag tone={item.enabled ? 'success' : 'neutral'} className={css.cardTag}>
            {item.enabled ? t('packageEnabled', { version: item.workflowVersion ?? 0 }) : t('packageDisabled')}
          </Tag>
        </header>
        <div className={css.packageMeta}><code>{item.packageName}</code><Tag>{t('packageVersion', { version: item.version })}</Tag></div>
        {item.description && <p className={css.flowCardDesc} title={item.description}>{item.description}</p>}
        <div className={css.packageMeta}>
          <Tag tone={item.ready ? 'success' : 'warning'}>{t(item.ready ? 'packageReady' : 'packageBlocked')}</Tag>
          {item.updateAvailable && <Tag tone="warning">{t('packageUpdateAvailable', { version: item.version })}</Tag>}
          {policy?.maxSideEffect === 'write' && <Tag tone="warning">{t('actionWrite')}</Tag>}
          {item.tags.map(tag => <Tag key={tag}>{tag}</Tag>)}
        </div>
        {engine.health && engine.health.engine !== 'typescript' && <p className={css.flowCardDesc}>{t('packageNativeRequired')}</p>}
        {!item.ready && <ul className={css.packageDependencies}>{item.missingDependencies.map(dependency => <li key={dependency.actionId}>
          <code>{dependency.actionId}</code>{' · '}{t(dependency.status === 'missing' ? 'packageActionMissing' : 'packageActionUnavailable')}
          {dependency.pluginHint && <span> · {dependency.pluginHint}</span>}
          {dependency.unavailableReason && <span> · {stepErrorText(t, dependency.unavailableReason) ?? dependency.unavailableReason}</span>}
        </li>)}</ul>}
        {policy && <div className={css.publicationOptions}>
          <WorkflowSubPluginControls t={t} view={policy} disabled={engine.busy} configure={props.configureSubPlugin} policyOnly />
        </div>}
        <div className={css.flowCardActions}>
          <Button size="sm" variant="outline" onClick={() => { props.preview(item.id) }}>{t('packageViewGraph')}</Button>
          {(!item.enabled || item.updateAvailable) && <Button size="sm" variant="primary"
            disabled={engine.busy || !item.ready || engine.health?.engine !== 'typescript' || !engine.health.connected}
            onClick={() => { void props.activateWorkflowPackage(item.id) }}>
            {item.updateAvailable ? t('packageApplyUpdate', { version: item.version }) : t('packageActivate')}
          </Button>}
          {item.workflowVersion !== null && <Button size="sm" variant="ghost" disabled={engine.busy}
            onClick={() => { void props.deactivateWorkflowPackage(item.id) }}>{t('packageDeactivate')}</Button>}
          <Button size="sm" variant="ghost" disabled={engine.busy} onClick={() => { props.fork(item.id) }}>{t('packageFork')}</Button>
        </div>
      </article>
    })}</div>
  </section>
}

interface PreviewProps extends Locale {
  item: WorkflowPackageView
  engine: EngineState
  close: () => void
  fork: () => void
}

/**
 * Show the installed draft without any node mutation controls.
 * @param props - active package and navigation actions.
 * @returns an immersive read-only workflow canvas.
 */
export function WorkflowPackagePreview(props: PreviewProps) {
  const { item, engine, t, close, fork } = props
  const draft = useMemo(() => parseDraft(item.draftJson), [item.draftJson])
  const [selected, choose] = useState(draft.nodes[0]?.id ?? '')
  return <div className={css.editorShell} data-business-workflow-view="package-preview">
    <header className={css.editorHeader}>
      <Button variant="ghost" size="sm" icon={<IconChevronLeftOutlineRegular />} onClick={close}>{t('back')}</Button>
      <h1 className={css.packagePreviewTitle}>{item.title}</h1>
      <Button variant="outline" size="sm" disabled={engine.busy} onClick={fork}>{t('packageFork')}</Button>
    </header>
    <p className={css.editorFeedback}>{t('packageReadOnly', { name: item.packageName, version: item.version })}</p>
    {engine.error && <p role="alert" className={css.editorFeedback}>{operationErrorText(t, engine.error)}</p>}
    <div className={css.packageCanvas}>
      <WorkflowCanvas draft={draft} selected={selected} choose={choose} actions={engine.actions} t={t} />
    </div>
  </div>
}
