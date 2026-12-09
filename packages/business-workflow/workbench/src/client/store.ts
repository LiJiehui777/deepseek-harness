/** Shared editor drafts and explicitly simulated interaction state, retained across panel remounts. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { copyDraft, draftNode, createNode, createTemplate, insertNode, removeNode, serializeDraft, validateDraft } from '../shared/draft.ts'
import { canConnectWorkflow, canvasNodeWidth, setWorkflowPositions, type WorkflowOutlet } from '../shared/layout.ts'
import { createEngineCheckDraft } from '../shared/engine-check.ts'
import { parseDraft } from '../shared/draft.ts'
import type { WorkflowTemplate } from '../shared/runtime.ts'
import { emptyDebugState, readDebugSample } from '../shared/debug-samples.ts'
import type { DraftDebugState, NodeTestRecord } from '../shared/debug-samples.ts'
import type { WorkbenchKey } from './locales.ts'
import { patchOutlet } from '../shared/draft-controls.ts'
import type { DraftIssue, DraftNode, NodeKind, View, WorkflowDraft, WorkflowInputField, WorkflowPosition } from '../shared/types.ts'

interface EditSnapshot {
  draft: WorkflowDraft
  selectedNode: string
}

interface EditHistory {
  undo: EditSnapshot[]
  redo: EditSnapshot[]
}

interface SavedBase {
  revision: number
  draftJson: string
}

const historyLimit = 24
const builtinDraftIds = new Set(['eip', 'report', 'engine-check', 'wecom-todos', 'wecom-todos-demo'])

/** Identify the examples supplied by the workbench before any local edits. */
export function isBuiltinWorkflowDraft(id: string): boolean {
  return builtinDraftIds.has(id)
}

function serializeDraftMatches(draft: WorkflowDraft, submitted: string): boolean {
  try { return serializeDraft(draft) === submitted }
  catch { return false }
}

/** Local draft workspace state shared by the list and editor. */
export interface WorkbenchState {
  view: View
  drafts: WorkflowDraft[]
  saved: Record<string, SavedBase>
  history: Record<string, EditHistory>
  debug: Record<string, DraftDebugState>
  selectedId: string
  selectedNode: string
  issues: DraftIssue[] | null
  notice: 'imported' | 'exported' | 'invalidImport' | null
}
type State = WorkbenchState

type Actions = {
  openSaved(draft: State, record: WorkflowTemplate): void
  recordSaved(draft: State, record: WorkflowTemplate, submittedJson: string): void
  deleteDraft(draft: State, id: string): void
  forgetDeleted(draft: State, id: string): void
  undo(draft: State): void
  redo(draft: State): void
  editSettings(draft: State, fields: WorkflowInputField[], description: string): void
  view(draft: State, view: View): void
  open(draft: State, id: string): void
  selectNode(draft: State, id: string): void
  newDraft(draft: State): void
  duplicate(draft: State): void
  editDraft(draft: State, patch: Pick<WorkflowDraft, 'name' | 'description'>): void
  editNode(draft: State, patch: Partial<Omit<DraftNode, 'id' | 'kind'>>): void
  add(draft: State, kind: NodeKind, point?: WorkflowPosition): void
  moveNodes(draft: State, points: Record<string, WorkflowPosition>): void
  connectNodes(draft: State, source: string, outlet: WorkflowOutlet, target: string): void
  remove(draft: State): void
  editTestInputs(draft: State, draftId: string, inputsJson: string): void
  recordNodeTest(draft: State, draftId: string, nodeId: string, result: NodeTestRecord): void
  pinOutput(draft: State, draftId: string, nodeId: string, output: string): void
  unpinOutput(draft: State, draftId: string, nodeId: string): void
  validate(draft: State): void
  importDraft(draft: State, value: WorkflowDraft): void
  notice(draft: State, value: State['notice']): void
}

/** Create the registration-owned draft and preview store; it does not persist or execute business tasks. */
export function createWorkbenchStore(t: Translate<WorkbenchKey>): EngineStoreHandle<State, Actions> {
  const eip = createTemplate('eip', t('eipName'), t('eipDescription'), [
    { kind: 'start', name: t('start') },
    { kind: 'action', name: t('readMes'), action: 'mes.read' },
    { kind: 'action', name: t('action.sdcc.read'), action: 'sdcc.read' },
    { kind: 'agent', name: t('compare'), instruction: t('compareTask') },
    { kind: 'human', name: t('review'), role: t('reviewer') },
    { kind: 'action', name: t('sync'), action: 'sdcc.sync' },
    { kind: 'wait', name: t('waitEip') },
    { kind: 'action', name: t('verify'), action: 'eip.verify' },
    { kind: 'action', name: t('ledger'), action: 'ledger.write' },
    { kind: 'end', name: t('end') },
  ])
  const report = createTemplate('report', t('reportName'), t('reportDescription'), [
    { kind: 'start', name: t('start') },
    { kind: 'action', name: t('readReport'), action: 'report.read' },
    { kind: 'agent', name: t('summarize'), instruction: t('summarizeTask') },
    { kind: 'human', name: t('review'), role: t('qualityRole') },
    { kind: 'action', name: t('archive'), action: 'report.archive' },
    { kind: 'end', name: t('end') },
  ])
  const engineSample = createEngineCheckDraft(t)
  const wecom = createTemplate('wecom-todos', t('wecomName'), t('wecomDescription'), [
    { kind: 'start', name: t('start') },
    { kind: 'action', name: t('wecomRead'), action: 'wecom.todos.list' },
    { kind: 'agent', name: t('wecomAnalyze'), instruction: t('wecomTask') },
    { kind: 'human', name: t('wecomReview'), role: t('reviewer') },
    { kind: 'end', name: t('end') },
  ])
  const demo = createTemplate('wecom-todos-demo', t('demoName'), t('demoDescription'), [
    { kind: 'start', name: t('start') },
    { kind: 'action', name: t('demoRead'), action: 'demo.wecom.todos' },
    { kind: 'agent', name: t('demoClassify'), instruction: t('demoClassifyTask') },
    { kind: 'condition', name: t('demoRoute'), instruction: t('demoRule') },
    { kind: 'human', name: t('demoRiskReview'), role: t('demoReviewer') },
    { kind: 'agent', name: t('demoBrief'), instruction: t('demoBriefTask') },
    { kind: 'human', name: t('demoFinalReview'), role: t('demoReviewer') },
    { kind: 'end', name: t('end') },
  ])
  demo.inputs = [{ name: 'scenario', description: t('demoScenario'), type: 'string', required: true }]
  Object.assign(draftNode(demo, 'wecom-todos-demo-1'), { source: '', field: 'scenario' })
  Object.assign(draftNode(demo, 'wecom-todos-demo-3'), { source: 'wecom-todos-demo-1',
    field: 'result.requires_review', otherwise: 'wecom-todos-demo-5' })
  draftNode(demo, 'wecom-todos-demo-4').source = 'wecom-todos-demo-2'
  draftNode(demo, 'wecom-todos-demo-5').source = 'wecom-todos-demo-2'
  const samples = [eip, report, engineSample, wecom, demo]
  const selected = (state: State): WorkflowDraft => {
    const value = state.drafts.find(item => item.id === state.selectedId)
    if (!value) throw new Error('workflow-draft-missing')
    return value
  }
  const replace = (state: State, value: WorkflowDraft): void => {
    state.drafts = state.drafts.map(item => item.id === state.selectedId ? value : item)
    state.issues = null
    state.notice = null
  }
  const edit = (state: State, value: WorkflowDraft): void => {
    const current = selected(state)
    if (JSON.stringify(current) === JSON.stringify(value)) return
    const previous = Object.hasOwn(state.history, current.id) ? state.history[current.id]?.undo ?? [] : []
    const undo = [...previous.slice(1 - historyLimit), { draft: copyDraft(current), selectedNode: state.selectedNode }]
    state.history = { ...state.history, [current.id]: { undo, redo: [] } }
    replace(state, value)
  }
  const restore = (state: State, from: 'undo' | 'redo', to: 'undo' | 'redo'): void => {
    const history = Object.hasOwn(state.history, state.selectedId) ? state.history[state.selectedId] : undefined
    const snapshot = history?.[from].pop()
    if (!history || !snapshot) return
    history[to].push({ draft: copyDraft(selected(state)), selectedNode: state.selectedNode })
    replace(state, snapshot.draft)
    state.selectedNode = snapshot.selectedNode
  }
  const open = (state: State, value: WorkflowDraft): void => {
    state.selectedId = value.id
    state.selectedNode = draftNode(value).id
    state.view = 'editor'
    state.issues = null
    state.notice = null
  }
  const forgetDeleted = (state: State, id: string): void => {
    const sample = samples.find(item => item.id === id)
    const index = state.drafts.findIndex(item => item.id === id)
    if (index >= 0) {
      if (sample) state.drafts[index] = copyDraft(sample)
      else state.drafts.splice(index, 1)
    }
    const retain = ([key]: [string, unknown]) => key !== id
    state.saved = Object.fromEntries(Object.entries(state.saved).filter(retain))
    state.history = Object.fromEntries(Object.entries(state.history).filter(retain))
    state.debug = Object.fromEntries(Object.entries(state.debug).filter(retain))
    if (state.selectedId === id) {
      const first = state.drafts[0] ?? eip
      if (state.drafts.length === 0) state.drafts.push(copyDraft(first))
      open(state, first)
      state.view = 'flows'
    }
  }
  const updateDebug = (state: State, draftId: string, edit: (debug: DraftDebugState) => DraftDebugState): void => {
    const current = Object.hasOwn(state.debug, draftId) ? state.debug[draftId] : undefined
    state.debug = { ...state.debug, [draftId]: edit(current ?? emptyDebugState) }
  }
  return defineStore({
    init: (): State => ({ view: 'flows', saved: {}, history: {}, drafts: samples.map(copyDraft), selectedId: eip.id,
      selectedNode: draftNode(eip).id, debug: {}, issues: null, notice: null }),
    actions: {
      openSaved: (d, record) => {
        const value = parseDraft(record.draftJson)
        const index = d.drafts.findIndex(item => item.id === value.id)
        const current = d.drafts[index]
        const base = Object.hasOwn(d.saved, value.id) ? d.saved[value.id] : undefined
        if (current && base && JSON.stringify(current) !== base.draftJson) {
          open(d, current)
          return
        }
        if (!current) d.drafts.push(value)
        else if (JSON.stringify(value) !== JSON.stringify(current)) {
          d.drafts[index] = value
          d.history = Object.fromEntries(Object.entries(d.history).filter(([id]) => id !== value.id))
        }
        d.saved = { ...d.saved, [value.id]: { revision: record.revision, draftJson: JSON.stringify(value) } }
        open(d, value)
      },
      recordSaved: (d, record, submittedJson) => {
        const value = parseDraft(record.draftJson)
        const index = d.drafts.findIndex(item => item.id === value.id)
        const current = d.drafts[index]
        // A submitted snapshot can finish saving while the operator is still editing it.
        if (current && serializeDraftMatches(current, submittedJson)) d.drafts[index] = value
        d.saved = { ...d.saved, [value.id]: { revision: record.revision, draftJson: JSON.stringify(value) } }
      },
      deleteDraft: (d, id) => {
        if (!isBuiltinWorkflowDraft(id) && !Object.hasOwn(d.saved, id)) forgetDeleted(d, id)
      },
      forgetDeleted,
      undo: (d) => { restore(d, 'undo', 'redo') },
      redo: (d) => { restore(d, 'redo', 'undo') },
      editSettings: (d, inputs, description) => { edit(d, { ...selected(d), inputs, description }) },
      view: (d, view: View) => { d.view = view },
      open: (d, id: string) => { const value = d.drafts.find(item => item.id === id); if (value) open(d, value) },
      selectNode: (d, id: string) => { d.selectedNode = id },
      newDraft: (d) => {
        const value = createTemplate(randomUUID(), t('unnamed'), '', [
          { kind: 'start', name: t('start') }, { kind: 'end', name: t('end') },
        ])
        d.drafts.push(value)
        open(d, value)
      },
      duplicate: (d) => {
        const value = copyDraft(selected(d))
        value.id = randomUUID()
        value.name = t('copy', { name: value.name })
        d.drafts.push(value)
        open(d, value)
      },
      editDraft: (d, patch: Pick<WorkflowDraft, 'name' | 'description'>) => { edit(d, { ...selected(d), ...patch }) },
      editNode: (d, patch: Partial<Omit<DraftNode, 'id' | 'kind'>>) => {
        const draft = selected(d)
        const selectedNode = draft.nodes.find(node => node.id === d.selectedNode)
        const peer = selectedNode?.kind === 'parallel' ? patch.joinNodeId : selectedNode?.kind === 'join' ? patch.parallelNodeId : undefined
        if (!selectedNode || peer === undefined) {
          edit(d, { ...draft, nodes: draft.nodes.map(node => node.id === d.selectedNode ? { ...node, ...patch } : node) })
          return
        }
        const reciprocal = selectedNode.kind === 'parallel' ? 'parallelNodeId' : 'joinNodeId'
        const owned = selectedNode.kind === 'parallel' ? 'joinNodeId' : 'parallelNodeId'
        const previous = selectedNode[owned]
        const displaced = draft.nodes.find(node => node.id === peer)?.[reciprocal]
        edit(d, { ...draft, nodes: draft.nodes.map((node) => {
          if (node.id === selectedNode.id) return { ...node, ...patch }
          if (node.id === peer) return { ...node, [reciprocal]: selectedNode.id }
          if (node.id === previous) return { ...node, [reciprocal]: '' }
          if (node.id === displaced) return { ...node, [owned]: '' }
          return node
        }) })
      },
      moveNodes: (d, points) => { edit(d, setWorkflowPositions(selected(d), points)) },
      connectNodes: (d, source, outlet, target) => {
        const value = selected(d)
        if (!canConnectWorkflow(value, source, outlet, target)) return
        const nodes = value.nodes.map(node => node.id === source ? { ...node, ...patchOutlet(node, outlet, target) } : node)
        edit(d, { ...value, nodes })
      },
      add: (d, kind: NodeKind, point?: WorkflowPosition) => {
        const value = selected(d)
        const count = kind === 'parallel' ? 2 : 1
        if (value.nodes.length + count > 64 || kind === 'start' || kind === 'end') return
        const node = createNode(randomUUID(), kind, t('newNode', { kind: t(kind === 'action' ? 'kind.action' : kind) }))
        if (kind === 'agent') node.instruction = t('defaultAgent')
        if (kind === 'condition') node.instruction = t('defaultCondition')
        if (kind === 'human') node.role = t('reviewer')
        if (kind === 'foreach') node.bodyKind = 'action'
        const changed = point ? { ...value, nodes: [...value.nodes, node] } : insertNode(value, node, d.selectedNode)
        if (changed === value) return
        let graph = changed
        const positions: Record<string, WorkflowPosition> = point ? { [node.id]: point } : {}
        if (kind === 'parallel') {
          const fork = draftNode(changed, node.id)
          const join = { ...createNode(randomUUID(), 'join', t('join')), parallelNodeId: fork.id, next: fork.next }
          const branches = [1, 2].map(index => ({ id: randomUUID().slice(0, 8), label: t('parallelBranchName', { count: index }), next: join.id }))
          const nodes = changed.nodes.flatMap(item => item.id === fork.id
            ? [{ ...fork, next: '', source: '', field: '', joinNodeId: join.id, branches }, join] : [item])
          graph = { ...changed, nodes }
          if (point) positions[join.id] = { x: point.x + 2 * canvasNodeWidth, y: point.y }
        }
        edit(d, point ? setWorkflowPositions(graph, positions) : graph)
        d.selectedNode = node.id
      },
      remove: (d) => {
        const id = d.selectedNode
        const before = selected(d)
        const value = removeNode(before, id)
        if (value === before) return
        edit(d, value)
        d.selectedNode = draftNode(value).id
      },
      editTestInputs: (d, draftId, inputsJson) => { updateDebug(d, draftId, debug => ({ ...debug, inputsJson })) },
      recordNodeTest: (d, draftId, nodeId, result) => {
        if (!d.drafts.find(item => item.id === draftId)?.nodes.some(node => node.id === nodeId)) return
        updateDebug(d, draftId, debug => ({ ...debug, lastTests: { ...debug.lastTests, [nodeId]: result } }))
      },
      pinOutput: (d, draftId, nodeId, output) => {
        const json = JSON.stringify(readDebugSample(output))
        updateDebug(d, draftId, debug => ({ ...debug, pinnedOutputs: { ...debug.pinnedOutputs, [nodeId]: json } }))
      },
      unpinOutput: (d, draftId, nodeId) => {
        updateDebug(d, draftId, (debug) => {
          const pinnedOutputs = Object.fromEntries(Object.entries(debug.pinnedOutputs).filter(([key]) => key !== nodeId))
          return { ...debug, pinnedOutputs }
        })
      },
      validate: (d) => { d.issues = validateDraft(selected(d)); d.notice = null },
      importDraft: (d, input: WorkflowDraft) => {
        const value = copyDraft(input)
        value.id = randomUUID()
        d.drafts.push(value)
        open(d, value)
        d.notice = 'imported'
      },
      notice: (d, notice: State['notice']) => { d.notice = notice },
    },
  })
}
