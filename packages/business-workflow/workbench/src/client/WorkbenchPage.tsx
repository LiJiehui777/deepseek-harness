/** Author workflow drafts and inspect engine activity. */
import { isNativeDefinitionId } from '@deepseek-ai/dsh-business-workflow-core/control-wire'
import { stepErrorText } from './locales.ts'
import { useRef, useState } from 'react'
import clsx from 'clsx'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ProcessId } from '../shared/runtime.ts'
import { TriggerPanel } from './TriggerPanel.tsx'
import { Button, Input, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EngineFace } from './engine-controller.ts'
import { EnginePanel } from './EnginePanel.tsx'
import { WorkflowSubPluginControls } from './SubPluginPanel.tsx'
import { NodeInspector } from './NodeInspector.tsx'
import { emptyDebugState, makeTrialRequest } from '../shared/debug-samples.ts'
import { WorkflowCanvas, workflowNodeDragType } from './WorkflowCanvas.tsx'
import { NODE_KINDS, draftNode, parseDraft, serializeDraft, validActionParams, validNodeDataConfig } from '../shared/draft.ts'
import type { createWorkbenchStore } from './store.ts'
import { usesExtendedWorkflow } from '../shared/draft-controls.ts'
import type { NodeKind, PreviewRun } from '../shared/types.ts'
import css from './Workbench.module.css'

type Props = PropsStore<ReturnType<typeof createWorkbenchStore>> & PropsLocale<'business-workflow'> & InjectFace<EngineFace> & {
  download: (text: string) => void
}
type Translator = Props['t']
type Actions = Props['actions']
const kindKey = (kind: NodeKind) => kind === 'action' ? 'kind.action' as const : kind

/** Node glyph shared by the palette, graph, and existing DH sidebar. */
export function WorkflowIcon({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    <rect x="3" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="16" width="7" height="5" rx="1.5" />
    <path d="M6.5 8v8a2.5 2.5 0 0 0 2.5 2.5h5M10 5.5h5A2.5 2.5 0 0 1 17.5 8v8" />
  </svg>
}

function Select({ label, value, onChange, children }: {
  label: string
  value: string
  onChange: (value: string) => void
  children: React.ReactNode
}) {
  return <label className={css.field}><span>{label}</span>
    <select value={value} onChange={(event) => { onChange(event.target.value) }}>{children}</select>
  </label>
}

function PreviewDetails({ run, actions, t }: { run: PreviewRun; actions: Actions; t: Translator }) {
  const current = draftNode(run.draft, run.current)
  const finished = ['completed', 'rejected', 'stopped'].includes(run.status)
  return <section className={css.runDetail}>
    <header className={css.sectionHeader}><h3>{run.draft.name}</h3><Tag tone={run.status === 'completed' ? 'success' : 'warning'}>{t(`status.${run.status}`)}</Tag></header>
    <p>{t('snapshot')}</p>
    <h4>{t('current')}</h4><strong>{current.name}</strong>
    <div className={css.actions}>
      {run.status === 'ready' && <Button variant="primary" onClick={() => { actions.advance(run.id, 'next') }}>{t('advance')}</Button>}
      {run.status === 'human' && <>
        <Button variant="primary" onClick={() => { actions.advance(run.id, 'approve') }}>{t('approve')}</Button>
        <Button variant="outline" onClick={() => { actions.advance(run.id, 'reject') }}>{t('reject')}</Button>
      </>}
      {run.status === 'event' && <Button variant="primary" onClick={() => { actions.advance(run.id, 'arrived') }}>{t('arrive')}</Button>}
      {!finished && <Button variant="outline" onClick={() => { actions.stop(run.id) }}>{t('stop')}</Button>}
    </div>
    <h4>{t('completed')}</h4>
    <ol>{run.completed.map(id => <li key={id}>{draftNode(run.draft, id).name}</li>)}</ol>
  </section>
}

/** Render the single workbench panel through the DH slot store and locale shares. */
export function WorkbenchPage(props: Props) {
  const { useStore, actions, t, download } = props
  const state = useStore(value => value)
  const engine = props.useEngine(value => value)
  const native = engine.health?.engine === 'typescript'
  const views = (['flows', 'editor', 'instances', 'inbox', 'triggers', 'runs', 'tasks'] as const)
    .filter(view => native || view !== 'triggers')
  const [conditionPasses, setConditionPasses] = useState(true)
  const [inputJson, setInputJson] = useState('{}')
  const input = useRef<HTMLInputElement>(null)
  const draft = state.drafts.find(item => item.id === state.selectedId)
  if (!draft) throw new Error('workflow-draft-missing')
  const saved = engine.templates.find(item => item.id === draft.id)
  const validData = draft.nodes.every(node => validActionParams(node.paramsJson) && validNodeDataConfig(node))
  const draftJson = validData ? serializeDraft(draft) : null
  const savedCurrent = saved?.revision === state.revision && saved.draftJson === draftJson
  const node = draftNode(draft, state.selectedNode)
  const debug = (Object.hasOwn(state.debug, draft.id) ? state.debug[draft.id] : undefined) ?? emptyDebugState
  const current = engine.detail
  const activeNodeIds = new Set(current && (!current.workflowId || current.workflowId === draft.id)
    ? current.items.map(item => item.nodeId) : [])
  const trial = async (): Promise<void> => {
    const testedAt = new Date().toISOString()
    try {
      const result = await props.testNode(makeTrialRequest(draft, node, debug))
      actions.recordNodeTest(draft.id, node.id, { inputJson: result.inputJson, outputJson: result.outputJson, error: '', testedAt })
    } catch (error) {
      actions.recordNodeTest(draft.id, node.id, { inputJson: '', outputJson: '',
        error: error instanceof Error ? error.message : 'WORKFLOW_NODE_TEST_FAILED', testedAt })
    }
  }
  const run = state.runs.find(item => item.id === state.selectedRun)
  const tasks = state.runs.filter(item => item.status === 'human')
  const importFile = async (file: File): Promise<void> => {
    try {
      if (file.size > 131072) throw new Error('draft-size')
      actions.importDraft(parseDraft(await file.text()))
    } catch { actions.notice('invalidImport') }
  }
  return <div className={css.root} data-business-workflow-view={state.view}>
    <header className={css.header}><div><div className={css.eyebrow}><WorkflowIcon />{t('panel')}</div><h1>{t('panel')}</h1><p>{t('subtitle')}</p></div>
      <div className={css.actions}><Button variant="outline" onClick={() => { input.current?.click() }}>{t('import')}</Button>
        <Button variant="primary" onClick={() => { actions.newDraft() }}>{t('newFlow')}</Button></div>
      <input ref={input} className={css.fileInput} type="file" accept="application/json,.json" aria-label={t('importLabel')}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file) }} />
    </header>
    <div className={css.notice}>
      <Tag tone={engine.health?.connected ? 'success' : 'warning'}>
        {native ? t(engine.health?.connected ? 'nativeConnected' : 'nativeOffline')
          : engine.health?.connected ? t('engineConnected', { version: engine.health.version }) : t('engineOffline')}
      </Tag>
      <span>{t(native ? 'nativeScope' : 'scope')}</span>
    </div>
    <nav className={css.tabs} aria-label={t('panel')}>
      {views.map(view => <Button key={view} variant={state.view === view ? 'primary' : 'ghost'}
        aria-current={state.view === view ? 'page' : undefined} onClick={() => { actions.view(view) }}>{t(view)}{view === 'tasks' && tasks.length ? ` (${tasks.length})` : ''}</Button>)}
    </nav>
    {state.notice && <p role="status" className={css.feedback}>{t(state.notice)}</p>}
    {engine.error && state.view !== 'instances' && state.view !== 'inbox' && <p role="alert" className={css.feedback}>{t('engineError')} · {stepErrorText(t, engine.error) ?? engine.error}</p>}
    {state.view === 'flows' && <><h2>{t('serverFlows')}</h2><p>{t(engine.subPlugins.some(item => item.enabled
      && item.exposure !== 'exclusive-session') ? 'agentCollaborationUsage' : 'agentUsage')}</p><div className={css.flowGrid}>
      {engine.templates.length === 0 && <p>{t('noSavedFlows')}</p>}
      {engine.templates.map((item) => {
        const value = parseDraft(item.draftJson)
        const subPlugin = engine.subPlugins.find(entry => entry.workflowId === item.id)
        return <article key={item.id} className={css.flowCard} data-saved-workflow={item.id}>
          <Tag tone={item.published ? 'success' : 'warning'}>{item.published ? t('published', { version: item.published.version }) : t('savedDraft')}</Tag>
          <h2>{value.name}</h2><p>{value.description}</p><div className={css.actions}>
            <Button variant="outline" disabled={engine.busy} onClick={() => { actions.openSaved(item) }}>{t('edit')}</Button>
            {item.published && <Button variant="outline" disabled={engine.busy} onClick={() => { void props.unpublishTemplate(item.id, item.revision) }}>{t('unpublish')}</Button>}
          </div>
          {subPlugin && <WorkflowSubPluginControls view={subPlugin} t={t} disabled={engine.busy} configure={props.configureSubPlugin} />}
        </article>
      })}
    </div><h2>{t('sampleFlows')}</h2></>}
    {state.view === 'flows' && <div className={css.flowGrid}>{state.drafts.filter(item => !engine.templates.some(saved => saved.id === item.id)).map(item => <article key={item.id} className={css.flowCard}>
      <div className={css.sectionHeader}><WorkflowIcon size={24} /><Tag>{t('draft')}</Tag></div><h2>{item.name}</h2><p>{item.description}</p>
      <div className={css.sectionHeader}><span>{t('nodes', { count: item.nodes.length })}</span><Button variant="outline" onClick={() => { actions.open(item.id) }}>{t('edit')}</Button></div>
    </article>)}</div>}
    {state.view === 'triggers' && native && <TriggerPanel
      workflows={engine.templates.flatMap((item) => {
        const definition = item.published
        if (!definition || !isNativeDefinitionId(definition.definitionId)
          || !engine.subPlugins.some(view => view.workflowId === item.id && view.enabled)) return []
        return [{ id: item.id, name: parseDraft(definition.draftJson).name }]
      })}
      webhooksEnabled={engine.health?.webhooksEnabled === true} revision={engine.triggerRevision} t={t}
      listTriggers={props.listTriggers} saveTrigger={props.saveTrigger}
      deleteTrigger={props.deleteTrigger} runTriggerNow={props.runTriggerNow}
      openRun={(id) => { props.openProcess(brandString<ProcessId>(id)); actions.view('instances') }} />}
    {state.view === 'editor' && <>
      <div className={css.editorHeader}>
        <label className={css.field}><span>{t('flowName')}</span><Input value={draft.name} onChange={(event) => { actions.editDraft({ name: event.target.value, description: draft.description }) }} /></label>
        <label className={css.field}><span>{t('description')}</span><Input value={draft.description} onChange={(event) => { actions.editDraft({ name: draft.name, description: event.target.value }) }} /></label>
        <div className={css.actions}>
          <Button variant="primary" disabled={engine.busy || draftJson === null} onClick={() => { void (async () => {
            if (draftJson === null) return
            const value = await props.saveTemplate({ id: draft.id, expectedRevision: state.revision, draftJson })
            if (value) actions.openSaved(value)
          })() }}>{t('saveServer')}</Button>
          <Button variant="outline" disabled={engine.busy || !savedCurrent || !engine.health?.connected} onClick={() => { void (async () => {
            const value = await props.publishTemplate(draft.id, state.revision)
            if (value) actions.openSaved(value)
          })() }}>{t('publish')}</Button>
          <Button variant="outline" onClick={() => { actions.duplicate() }}>{t('duplicate')}</Button>
          <Button variant="outline" disabled={draftJson === null} onClick={() => {
            if (draftJson !== null) { download(draftJson); actions.notice('exported') }
          }}>{t('export')}</Button>
          <Button variant="outline" onClick={() => { actions.validate() }}>{t('validate')}</Button>
        </div>
      </div>
      <p className={css.caption}>{t('draftLifetime')} {saved?.published && <Tag tone="success">{t('published', { version: saved.published.version })}</Tag>}</p>
      <details className={clsx(css.feedback, css.configuration)}><summary>{t('advancedSettings')}</summary>
        <h3>{t('inputFields')}</h3><p className={css.caption}>{t('inputFieldsHint')}</p>
        {draft.inputs.map((field, index) => <div className={css.actions} key={index}>
          <label className={css.field}><span>{t('inputName')}</span><Input value={field.name} onChange={(event) => { actions.editInputs(draft.inputs.map((item, i) => i === index ? { ...item, name: event.target.value } : item)) }} /></label>
          <label className={css.field}><span>{t('description')}</span><Input value={field.description} onChange={(event) => { actions.editInputs(draft.inputs.map((item, i) => i === index ? { ...item, description: event.target.value } : item)) }} /></label>
          <Select label={t('inputType')} value={field.type} onChange={(value) => { actions.editInputs(draft.inputs.map((item, i) => i === index ? { ...item, type: value as typeof field.type } : item)) }}>
            {(['string', 'number', 'boolean'] as const).map(type => <option key={type} value={type}>{t(`input.${type}`)}</option>)}
          </Select>
          <label><input type="checkbox" checked={field.required} onChange={(event) => { actions.editInputs(draft.inputs.map((item, i) => i === index ? { ...item, required: event.target.checked } : item)) }} />{t('inputRequired')}</label>
          <Button variant="outline" onClick={() => { actions.editInputs(draft.inputs.filter((_item, i) => i !== index)) }}>{t('removeInput')}</Button>
        </div>)}
        <Button variant="outline" disabled={draft.inputs.length >= 16} onClick={() => { actions.editInputs([...draft.inputs, { name: `field${draft.inputs.length + 1}`, description: '', type: 'string', required: true }]) }}>{t('addInput')}</Button>
      </details>
      {state.issues !== null && <div role="status" className={css.feedback}>{state.issues.length === 0 ? t('valid') : <ul>{state.issues.map((issue, index) => <li key={index}>
        {draft.nodes.find(item => item.id === issue.nodeId)?.name}{issue.nodeId ? ': ' : ''}{t(`issue.${issue.code}`)}
      </li>)}</ul>}</div>}
      <div className={css.editor}>
        <aside className={css.palette}><h3>{t('library')}</h3><p>{t('addHint')}</p>
          {NODE_KINDS.filter(kind => kind !== 'start' && kind !== 'end'
            && (native || !['foreach', 'parallel', 'join'].includes(kind))).map(kind => <Button key={kind} variant="outline"
            disabled={draft.nodes.length >= 64} draggable={draft.nodes.length < 64}
            onDragStart={(event) => {
              event.dataTransfer.setData(workflowNodeDragType, kind)
              event.dataTransfer.effectAllowed = 'copy'
            }} aria-label={t('addNode', { kind: t(kindKey(kind)) })} onClick={() => { if (node.kind === 'end') actions.add(kind, { x: 0, y: 140 }); else actions.add(kind) }}>
            <WorkflowIcon size={15} />{t(kindKey(kind))}
          </Button>)}
        </aside>
        <WorkflowCanvas key={draft.id} draft={draft} selected={node.id} choose={actions.selectNode} t={t} actions={engine.actions}
          pins={debug.pinnedOutputs} activeNodeIds={activeNodeIds}
          move={actions.moveNodes} connect={actions.connectNodes} add={actions.add} />
        <NodeInspector key={draft.id + ':' + node.id} className={css.properties} node={node} draft={draft} actionCatalog={engine.actions}
          debugControls={{ debug, testingNodeId: engine.testingNodeId, test: trial,
            editInputs: (json) => { actions.editTestInputs(draft.id, json) },
            pin: (json) => { actions.pinOutput(draft.id, node.id, json) }, unpin: () => { actions.unpinOutput(draft.id, node.id) } }}
          nativeDataConfig={engine.health?.engine === 'typescript'}
          step={draft.nodes.findIndex(item => item.id === node.id) + 1} t={t} onChange={actions.editNode} onDelete={actions.remove} />
      </div>
      <details className={clsx(css.feedback, css.configuration)}><summary>{t('developerDebug')}</summary>
        <p className={css.caption}>{t('developerDebugHint')}</p>
        <div className={css.previewBar}>
          <label className={css.field}><span>{t('engineInputs')}</span><textarea rows={3} value={inputJson}
            onChange={(event) => { setInputJson(event.target.value) }} /></label>
          {saved?.published && <Button variant="outline" disabled={engine.busy || !engine.health?.connected} onClick={() => {
            const publication = saved.published
            if (!publication) return
            props.startPublishedProcess({ id: saved.id, version: publication.version, requestId: randomUUID(),
              inputJson: parseDraft(publication.draftJson).inputs.length ? inputJson : '{}' })
            actions.view('instances')
          }}>{t('startPublished')}</Button>}
          <Button variant="primary" disabled={engine.busy || !engine.health?.connected || draftJson === null} onClick={() => {
            if (draftJson === null) return
            props.startProcess({ requestId: randomUUID(), draftJson, inputJson })
            actions.view('instances')
          }}>{t(native ? 'nativeStart' : 'engineStart')}</Button>
        </div>
        {draft.nodes.some(usesExtendedWorkflow) ? <p className={css.hint}>{t('advancedEnginePreview')}</p> : <div className={css.previewBar}>
          <select aria-label={t('condition')} value={String(conditionPasses)} onChange={(event) => { setConditionPasses(event.target.value === 'true') }}>
            <option value="true">{t('passes')}</option><option value="false">{t('fails')}</option>
          </select>
          <Button variant="primary" onClick={() => { actions.preview(conditionPasses) }}>{t('preview')}</Button>
        </div>}
      </details>
    </>}
    {(state.view === 'instances' || state.view === 'inbox') && <EnginePanel {...props} state={engine} inbox={state.view === 'inbox'} />}
    {state.view === 'runs' && (state.runs.length === 0 ? <p className={css.empty}>{t('emptyRuns')}</p> : <div className={css.runs}>
      <aside className={css.runList}>{state.runs.map(item => <button type="button" key={item.id} className={clsx(css.runRow, item.id === state.selectedRun && css.runSelected)} onClick={() => { actions.selectRun(item.id) }}>
        <strong>{item.draft.name}</strong><span>{t(`status.${item.status}`)}</span><small>{item.completed.length} / {item.draft.nodes.length}</small>
      </button>)}</aside>{run && <PreviewDetails run={run} actions={actions} t={t} />}
    </div>)}
    {state.view === 'tasks' && (tasks.length === 0 ? <p className={css.empty}>{t('emptyTasks')}</p> : <div className={css.flowGrid}>{tasks.map(item => <article key={item.id} className={css.flowCard}>
      <Tag tone="warning">{t('status.human')}</Tag><h2>{item.draft.name}</h2><p>{draftNode(item.draft, item.current).role}</p>
      <Button variant="outline" onClick={() => { actions.selectRun(item.id) }}>{t('inspect')}</Button>
    </article>)}</div>)}
  </div>
}
