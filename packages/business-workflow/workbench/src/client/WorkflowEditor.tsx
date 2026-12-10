/** Edit and launch a workflow from a single canvas workspace. */
import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { Button, Input, Menu, Modal, IconChevronLeftOutlineRegular, IconEllipsisOutlineRegular,
  IconPlayOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import { draftNode, NODE_KINDS, serializeDraft, validActionParams, validNodeDataConfig } from '../shared/draft.ts'
import { emptyDebugState, makeTrialRequest } from '../shared/debug-samples.ts'
import { NodeInspector } from './NodeInspector.tsx'
import { WorkflowCanvas, workflowNodeDragType } from './WorkflowCanvas.tsx'
import { WorkflowInputSettings, WorkflowRunDialog } from './WorkflowDialogs.tsx'
import { WorkflowPluginExportDialog } from './WorkflowPluginExportDialog.tsx'
import { nodeIcons, nodeKindKey } from './node-appearance.ts'
import type { EngineFace, EngineState } from './engine-controller.ts'
import { operationErrorText } from './locales.ts'
import type { WorkbenchState, createWorkbenchStore } from './store.ts'
import type { WorkflowDraft } from '../shared/types.ts'
import canvasCss from './WorkflowCanvas.module.css'
import css from './Workbench.module.css'

type Props = Pick<PropsStore<ReturnType<typeof createWorkbenchStore>>, 'actions'> & PropsLocale<'business-workflow'> &
  Pick<InjectFace<EngineFace>, 'saveTemplate' | 'publishTemplate' | 'startProcess' | 'startPublishedProcess' | 'testNode'> & {
    state: WorkbenchState
    draft: WorkflowDraft
    engine: EngineState
    download: (text: string) => void
    downloadPackage: (data: Blob, filename: string) => void
  }

function textEditing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || !!target.closest('input, textarea, select, [role="textbox"]'))
}

/** Render the canvas, node inspector, and draft commands. */
export function WorkflowEditor(props: Props) {
  const { actions, t, state, engine, draft, download } = props
  const [dialog, setDialog] = useState<'run' | 'inputs' | 'publishSettings' | 'issues' | 'packageExport' | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [nodeSettings, setNodeSettings] = useState(false)
  const [operation, setOperation] = useState<'save' | 'publish' | 'run' | null>(null)
  const request = useRef<{ key: string; id: string } | null>(null)
  const native = engine.health?.engine === 'typescript'
  const record = engine.templates.find(item => item.id === draft.id)
  const publication = record?.published ?? null
  const base = Object.hasOwn(state.saved, draft.id) ? state.saved[draft.id] : undefined
  const history = Object.hasOwn(state.history, draft.id) ? state.history[draft.id] : undefined
  const dirty = JSON.stringify(draft) !== base?.draftJson
  const busy = engine.busy || submitting
  const validData = draft.nodes.every(node => validActionParams(node.paramsJson) && validNodeDataConfig(node))
  const node = draftNode(draft, state.selectedNode)
  const debug = (Object.hasOwn(state.debug, draft.id) ? state.debug[draft.id] : undefined) ?? emptyDebugState
  const close = () => { if (!submitting) setDialog(null) }

  useEffect(() => {
    if (dialog || menuOpen) return
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)
        || textEditing(event.target) || !(event.target instanceof HTMLElement)
        || (event.target !== document.body && !event.target.closest('[data-workflow-editor]'))) return
      if (event.key.toLowerCase() !== 'z') return
      event.preventDefault()
      if (event.shiftKey) actions.redo()
      else actions.undo()
    }
    document.addEventListener('keydown', shortcut)
    return () => { document.removeEventListener('keydown', shortcut) }
  }, [actions, dialog, menuOpen])

  const trial = async (): Promise<void> => {
    const testedAt = new Date().toISOString()
    try {
      const { inputJson, outputJson } = await props.testNode(makeTrialRequest(draft, node, debug))
      actions.recordNodeTest(draft.id, node.id, { inputJson, outputJson, error: '', testedAt })
    } catch (error) {
      actions.recordNodeTest(draft.id, node.id, { inputJson: '', outputJson: '',
        error: error instanceof Error ? error.message : 'WORKFLOW_NODE_TEST_FAILED', testedAt })
    }
  }

  const check = (): void => { actions.validate(); setDialog('issues') }
  const save = async (publish: boolean, snapshot = draft): Promise<void> => {
    if (!validData || (publish && !engine.health?.connected)) return
    if (publish && !snapshot.description.trim()) { setDialog('publishSettings'); return }
    const draftJson = serializeDraft(snapshot)
    let revision = base?.revision ?? 0
    setOperation('save')
    setSubmitting(true)
    try {
      if (!base || JSON.stringify(snapshot) !== base.draftJson) {
        const saved = await props.saveTemplate({ id: draft.id, expectedRevision: revision, draftJson })
        if (!saved) return
        revision = saved.revision
        actions.recordSaved(saved, draftJson)
      }
      if (publish) {
        setOperation('publish')
        const publication = await props.publishTemplate(draft.id, revision)
        if (publication) { actions.recordSaved(publication, draftJson); setOperation(null) }
      }
    } finally {
      setSubmitting(false)
    }
  }

  const run = async (version: number, inputJson: string): Promise<void> => {
    const draftJson = version ? '' : serializeDraft(draft)
    const key = JSON.stringify([version, draftJson, inputJson])
    if (request.current?.key !== key) request.current = { key, id: randomUUID() }
    const requestId = request.current.id
    setOperation('run')
    setSubmitting(true)
    try {
      const result = version
        ? await props.startPublishedProcess({ id: draft.id, version, requestId, inputJson })
        : await props.startProcess({ requestId, draftJson, inputJson })
      if (result) actions.view('instances')
    } finally {
      setSubmitting(false)
    }
  }

  return <div className={css.editorShell} data-business-workflow-view="editor" data-workflow-editor>
    <header className={css.editorHeader}>
      <Button variant="ghost" size="sm" icon={<IconChevronLeftOutlineRegular />} disabled={submitting}
        onClick={() => { actions.view('flows') }}>{t('back')}</Button>
      <div className={css.editorIdentity}>
        <Input className={clsx(css.editorName)} aria-label={t('flowName')} value={draft.name} maxLength={256}
          onChange={(event) => { actions.editDraft({ name: event.target.value, description: draft.description }) }} />
        <span className={css.saveState} data-dirty={dirty} role="status">
          {!dirty && publication?.draftJson === record?.draftJson && publication
            ? t('published', { version: publication.version }) : t(dirty ? 'unsaved' : 'savedDraft')}
        </span>
      </div>
      <div className={css.editorCommands}>
        <Button size="sm" variant="ghost" onClick={() => { setDialog('inputs') }}>{t('inputFields')}</Button>
        <Button size="sm" variant="outline" icon={<IconPlayOutlineRegular />}
          disabled={busy} onClick={() => { setDialog('run') }}>{t('runWorkflow')}</Button>
        <Button size="sm" variant="outline" disabled={busy || !validData || !dirty}
          onClick={() => { void save(false) }}>{t('saveServer')}</Button>
        <Button size="sm" variant="primary" disabled={busy || !validData || !engine.health?.connected}
          onClick={() => { void save(true) }}>{t('publish')}</Button>
        <Menu open={menuOpen} portal side="bottom" align="end" anchor={
          <Button size="sm" variant="ghost" aria-label={t('editorMore')} title={t('editorMore')} aria-haspopup="menu"
            aria-expanded={menuOpen} onClick={() => { setMenuOpen(!menuOpen) }}><IconEllipsisOutlineRegular /></Button>
        } items={[
          { id: 'duplicate', label: t('duplicate'), disabled: submitting },
          { id: 'export', label: t('export'), disabled: !validData },
          { id: 'package-export', label: t('packageExport'), disabled: !validData },
          { id: 'validate', label: t('validate') },
        ]} onClose={() => { setMenuOpen(false) }} onSelect={(key) => {
          setMenuOpen(false)
          if (key === 'duplicate') actions.duplicate()
          if (key === 'export' && validData) { download(serializeDraft(draft)); actions.notice('exported') }
          if (key === 'package-export' && validData) setDialog('packageExport')
          if (key === 'validate') check()
        }} />
      </div>
    </header>
    {(state.notice || (!dialog && engine.error) || !validData || (engine.health && !engine.health.connected)) &&
      <div role={engine.error ? 'alert' : 'status'} className={css.editorFeedback}>
        {(!dialog && engine.error) ? (operation === 'publish' ? t('publishSavedDraft') + ' ' : '') + operationErrorText(t, engine.error)
          : !validData ? t('issue.dataConfig') : state.notice ? t(state.notice)
            : engine.health && !engine.health.connected ? t('engineOffline') : null}
      </div>}
    <div className={css.editor}>
      <aside className={css.palette} aria-label={t('library')}><h3>{t('library')}</h3>
        {NODE_KINDS.filter(kind => kind !== 'start' && kind !== 'end'
          && (native ? kind !== 'join' || draft.nodes.some(item => item.kind === 'parallel' && !item.joinNodeId)
            : !['foreach', 'parallel', 'join'].includes(kind))).map((kind) => {
          const Glyph = nodeIcons[kind]
          const label = t(nodeKindKey(kind))
          const blocked = draft.nodes.length + (kind === 'parallel' ? 2 : 1) > 64
          return <Button key={kind} variant="ghost" size="sm" className={canvasCss.kind} disabled={blocked} draggable={!blocked}
            data-node-kind={kind} onDragStart={(event) => {
              event.dataTransfer.setData(workflowNodeDragType, kind)
              event.dataTransfer.effectAllowed = 'copy'
            }} aria-label={t('addNode', { kind: label })} onClick={() => {
              if (node.kind === 'end') actions.add(kind, { x: 0, y: 140 })
              else actions.add(kind)
            }}>
            <span className={css.paletteIcon}><Glyph size={16} /></span><span>{label}</span>
          </Button>
        })}
      </aside>
      <WorkflowCanvas draft={draft} selected={node.id} choose={actions.selectNode} t={t} actions={engine.actions}
        pins={debug.pinnedOutputs} edit={{ move: actions.moveNodes, connect: actions.connectNodes, add: actions.add }}
        toolbar={<div className={css.historyTools}>
          <Button size="sm" variant="ghost" disabled={!history?.undo.length} onClick={actions.undo}
            title={t('undoHint')} aria-keyshortcuts="Meta+Z Control+Z">{t('undo')}</Button>
          <Button size="sm" variant="ghost" disabled={!history?.redo.length} onClick={actions.redo}
            title={t('redoHint')} aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z">{t('redo')}</Button>
        </div>} />
      <div className={css.inspectorToggle}>
        <strong>{node.name}</strong>
        <Button variant="outline" size="sm" aria-expanded={nodeSettings} onClick={() => { setNodeSettings(!nodeSettings) }}>
          {t(nodeSettings ? 'hideNodeSettings' : 'properties')}
        </Button>
      </div>
      <NodeInspector key={node.id} className={clsx(css.properties, nodeSettings && css.propertiesOpen)} node={node}
        draft={draft} actionCatalog={engine.actions} debugControls={{ debug, testingNodeId: engine.testingNodeId, test: trial,
          editInputs: (json) => { actions.editTestInputs(draft.id, json) },
          pin: (json) => { actions.pinOutput(draft.id, node.id, json) }, unpin: () => { actions.unpinOutput(draft.id, node.id) } }}
        nativeDataConfig={native} t={t}
        onChange={actions.editNode} onDelete={actions.remove} />
    </div>
    {(dialog === 'inputs' || dialog === 'publishSettings') && <WorkflowInputSettings draft={draft}
      publishing={dialog === 'publishSettings'} t={t} close={close} apply={(inputs, description) => {
        const publish = dialog === 'publishSettings'
        actions.editSettings(inputs, description)
        close()
        if (publish) void save(true, { ...draft, inputs, description })
      }} />}
    {dialog === 'run' && <WorkflowRunDialog draft={draft} publication={publication} dirty={dirty}
      canRunDraft={validData} connected={engine.health?.connected === true} busy={busy} error={engine.error}
      t={t} close={close} run={run} />}
    {dialog === 'packageExport' && <WorkflowPluginExportDialog t={t} draft={draft} download={props.downloadPackage} close={close} />}
    {dialog === 'issues' && <Modal open onClose={close} title={t('validate')} closeLabel={t('dismiss')}>
      {state.issues?.length ? <ul className={css.issues}>{state.issues.map((issue, index) => {
        const target = draft.nodes.find(row => row.id === issue.nodeId)
        return <li key={index}>
          {target && <Button variant="ghost" size="sm" onClick={() => {
            actions.selectNode(target.id); setNodeSettings(true); close()
          }}>{target.name}</Button>} {t(`issue.${issue.code}`)}
        </li>
      })}</ul> : <p>{t('valid')}</p>}
    </Modal>}
  </div>
}
