/** Business workflow navigation, local drafts, and published flows. */
import { useId, useRef, useState } from 'react'
import { isNativeDefinitionId } from '@deepseek-ai/dsh-business-workflow-core/control-wire'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Button, SegmentedTabs, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ProcessId } from '../shared/runtime.ts'
import { parseDraft } from '../shared/draft.ts'
import { isBuiltinWorkflowDraft, type createWorkbenchStore } from './store.ts'
import type { EngineFace } from './engine-controller.ts'
import { EnginePanel } from './EnginePanel.tsx'
import { TriggerPanel } from './TriggerPanel.tsx'
import { WorkflowSubPluginControls } from './SubPluginPanel.tsx'
import { WorkflowEditor } from './WorkflowEditor.tsx'
import { WorkflowPackageCards, WorkflowPackagePreview } from './WorkflowPackagePanel.tsx'
import { operationErrorText } from './locales.ts'
import css from './Workbench.module.css'

type Props = PropsStore<ReturnType<typeof createWorkbenchStore>> & PropsLocale<'business-workflow'> & InjectFace<EngineFace> & {
  download: (text: string) => void
  downloadPackage: (data: Blob, filename: string) => void
}
type WorkbenchTab = 'flows' | 'instances' | 'inbox' | 'triggers'

/** Workflow glyph used in the DH sidebar. */
export function WorkflowIcon({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    <rect x="3" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="16" width="7" height="5" rx="1.5" />
    <path d="M6.5 8v8a2.5 2.5 0 0 0 2.5 2.5h5M10 5.5h5A2.5 2.5 0 0 1 17.5 8v8" />
  </svg>
}

function FlowDeleteActions({ t, busy = false, published = false, remove }: Pick<Props, 't'> & {
  busy?: boolean
  published?: boolean
  remove: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const hint = useId()
  return <>
    <Button variant="ghost" size="sm" disabled={busy || published} aria-describedby={published ? hint : undefined}
      aria-expanded={published ? undefined : confirming} onClick={() => { setConfirming(true) }}>{t('deleteFlow')}</Button>
    {published && <p id={hint} className={css.deleteHint}>{t('deletePublishedFlowHint')}</p>}
    {confirming && !published && <>
      <Button variant="outline" size="sm" className={css.deleteConfirm} disabled={busy} onClick={() => {
        setConfirming(false)
        remove()
      }}>{t('confirmDeleteFlow')}</Button>
      <Button variant="ghost" size="sm" onClick={() => { setConfirming(false) }}>{t('cancelDeleteFlow')}</Button>
    </>}
  </>
}

/** Render the workflow workbench through the DH main panel slot. */
export function WorkbenchPage(props: Props) {
  const { useStore, actions, t } = props
  const state = useStore(value => value)
  const engine = props.useEngine(value => value)
  const input = useRef<HTMLInputElement>(null)
  const tabsId = useId()
  const [previewId, setPreviewId] = useState('')
  const preview = engine.workflowPackages.find(item => item.id === previewId)
  const fork = async (id: string): Promise<void> => {
    const item = engine.workflowPackages.find(item => item.id === id)
    if (!item) return
    const copy = await props.forkWorkflowPackage(id, t('packageForkTitle', { title: item.title.slice(0, 230) }))
    if (!copy) return
    setPreviewId('')
    actions.openSaved(copy)
  }
  if (preview) return <WorkflowPackagePreview key={preview.draftJson} item={preview} t={t} engine={engine}
    close={() => { setPreviewId('') }} fork={() => { void fork(preview.id) }} />
  const draft = state.drafts.find(item => item.id === state.selectedId)
  if (!draft) throw new Error('workflow-draft-missing')
  if (state.view === 'editor') return <WorkflowEditor key={draft.id} {...props} draft={draft} state={state} engine={engine} />

  const pending = engine.runs.filter(item => item.pendingReview || (item.id === engine.detail?.id
    && engine.detail.items.some(task => task.kind === 'human' && task.status === 'waiting'))).length
  const importFile = async (file: File): Promise<void> => {
    try {
      if (file.size > 131072) throw new Error('draft-size')
      actions.importDraft(parseDraft(await file.text()))
    } catch { actions.notice('invalidImport') }
  }
  const templates = engine.templates.filter(item => !item.managedPackage)
  const savedIds = new Set(engine.templates.map(item => item.id))
  const localDrafts = state.drafts.filter(item => !savedIds.has(item.id) && !Object.hasOwn(state.saved, item.id))
  const deleteSaved = async (id: string, revision: number): Promise<void> => {
    if (await props.deleteTemplate(id, revision)) actions.forgetDeleted(id)
  }
  const tab = (value: WorkbenchTab) => ({
    value, id: tabsId + '-' + value, panelId: tabsId + '-' + value + '-panel',
    label: <>
      <span className={css.tabText}>{t(value)}</span>
      {value === 'inbox' && pending > 0 && <span className={css.reviewBadge}
        aria-label={t('reviewRunCount', { count: pending })}>{pending}</span>}
    </>,
  })
  const activeTab = tab(state.view)
  return <div className={css.root} data-business-workflow-view={state.view}>
    <div className={css.page}>
      <header className={css.header}>
        <h1>{t('panel')}</h1>
        {state.view === 'flows' && <div className={css.actions}>
          <Button variant="outline" size="sm" onClick={() => { input.current?.click() }}>{t('import')}</Button>
          <Button variant="primary" size="sm" onClick={actions.newDraft}>{t('newFlow')}</Button>
        </div>}
        <input ref={input} className={css.fileInput} type="file" accept="application/json,.json" aria-label={t('importLabel')}
          onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file) }} />
      </header>
      <SegmentedTabs className={css.tabs} size="sm" label={t('panel')} value={activeTab.value}
        items={[tab('flows'), tab('instances'), tab('inbox'), tab('triggers')]} onChange={actions.view} />
      <div role="tabpanel" id={activeTab.panelId} aria-labelledby={activeTab.id} tabIndex={0} className={css.tabPanel}>
        {state.notice && <p role="status" className={css.feedback}>{t(state.notice)}</p>}
        {engine.error && (state.view === 'flows' || state.view === 'triggers') &&
          <p role="alert" className={css.feedback} data-error>{operationErrorText(t, engine.error)}</p>}
        {state.view === 'flows' && <>
          {engine.workflowPackages.length > 0 && <WorkflowPackageCards {...props} engine={engine}
            preview={setPreviewId} fork={(id) => { void fork(id) }} />}
          {templates.length > 0 && <section className={css.flowSection}>
            {localDrafts.length > 0 && <h2 className={css.listHeading}>{t('serverFlows')}</h2>}
            <div className={css.flowGrid}>
              {templates.map((item) => {
                const value = parseDraft(item.draftJson)
                const subPlugin = engine.subPlugins.find(entry => entry.workflowId === item.id)
                return <article key={item.id} className={css.flowCard} data-saved-workflow={item.id}>
                  <header className={css.flowCardHead}>
                    <h2 title={value.name}>{value.name}</h2>
                    <Tag tone={item.published ? 'success' : 'neutral'} className={css.cardTag}>
                      {item.published ? t('published', { version: item.published.version }) : t('savedDraft')}
                    </Tag>
                  </header>
                  {value.description && <p className={css.flowCardDesc} title={value.description}>{value.description}</p>}
                  {subPlugin && <div className={css.publicationOptions}>
                    <WorkflowSubPluginControls view={subPlugin} t={t} disabled={engine.busy} configure={props.configureSubPlugin} />
                  </div>}
                  <div className={css.flowCardActions}>
                    <Button variant="outline" size="sm" disabled={engine.busy} onClick={() => { actions.openSaved(item) }}>{t('edit')}</Button>
                    {item.published && <Button variant="ghost" size="sm" disabled={engine.busy}
                      onClick={() => { void props.unpublishTemplate(item.id, item.revision) }}>{t('unpublish')}</Button>}
                    <FlowDeleteActions key={item.revision} t={t} busy={engine.busy} published={item.published !== null}
                      remove={() => { void deleteSaved(item.id, item.revision) }} />
                  </div>
                </article>
              })}
            </div>
          </section>}
          {localDrafts.length > 0 && <section className={css.flowSection}>
            <h2 className={css.listHeading}>{t('sampleFlows')}</h2>
            <div className={css.flowGrid}>{localDrafts.map(item => <article key={item.id} className={css.flowCard}>
              <header className={css.flowCardHead}>
                <h2 title={item.name}>{item.name}</h2><Tag tone="neutral" className={css.cardTag}>{t('draft')}</Tag>
              </header>
              {item.description && <p className={css.flowCardDesc} title={item.description}>{item.description}</p>}
              <div className={css.flowCardActions}>
                <Button variant="outline" size="sm" onClick={() => { actions.open(item.id) }}>{t('edit')}</Button>
                {!isBuiltinWorkflowDraft(item.id) && <FlowDeleteActions t={t} busy={engine.busy}
                  remove={() => { actions.deleteDraft(item.id) }} />}
              </div>
            </article>)}</div>
          </section>}
        </>}
        {state.view === 'triggers' && (engine.health?.engine === 'typescript' ? <TriggerPanel
          workflows={engine.templates.flatMap((item) => {
            const definition = item.published
            if (!definition || !isNativeDefinitionId(definition.definitionId)
              || !engine.subPlugins.some(view => view.workflowId === item.id && view.enabled)) return []
            return [{ id: item.id, name: parseDraft(definition.draftJson).name }]
          })}
          webhooksEnabled={engine.health.webhooksEnabled === true} revision={engine.triggerRevision} t={t}
          listTriggers={props.listTriggers} saveTrigger={props.saveTrigger} deleteTrigger={props.deleteTrigger}
          runTriggerNow={props.runTriggerNow}
          openRun={(id) => { props.openProcess(brandString<ProcessId>(id)); actions.view('instances') }} />
          : <p className={css.empty}>{t(engine.health ? 'automationUnavailable' : 'workflowLoading')}</p>)}
        {(state.view === 'instances' || state.view === 'inbox') &&
          <EnginePanel key={state.view} {...props} state={engine} inbox={state.view === 'inbox'} />}
      </div>
    </div>
  </div>
}
