/** Shared editor drafts and explicitly simulated interaction state, retained across panel remounts. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { advancePreview, copyDraft, draftNode, createNode, createTemplate, insertNode, removeNode, startPreview, validateDraft } from '../shared/draft.ts'
import { canConnectWorkflow, setWorkflowPositions, type WorkflowOutlet } from '../shared/layout.ts'
import { createEngineCheckDraft } from '../shared/engine-check.ts'
import { parseDraft } from '../shared/draft.ts'
import type { WorkflowTemplate } from '../shared/runtime.ts'
import { emptyDebugState, readDebugSample } from '../shared/debug-samples.ts'
import type { DraftDebugState, NodeTestRecord } from '../shared/debug-samples.ts'
import type { WorkbenchKey } from './locales.ts'
import { patchOutlet } from '../shared/draft-controls.ts'
import type { DraftIssue, DraftNode, NodeKind, PreviewDecision, PreviewRun, View, WorkflowDraft, WorkflowInputField, WorkflowPosition } from '../shared/types.ts'

interface State {
  view: View
  drafts: WorkflowDraft[]
  revision: number
  debug: Record<string, DraftDebugState>
  selectedId: string
  selectedNode: string
  runs: PreviewRun[]
  selectedRun: string
  issues: DraftIssue[] | null
  notice: 'imported' | 'exported' | 'invalidImport' | null
}
type Actions = {
  openSaved(draft: State, record: WorkflowTemplate): void
  editInputs(draft: State, fields: WorkflowInputField[]): void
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
  preview(draft: State, conditionPasses: boolean): void
  selectRun(draft: State, id: string): void
  advance(draft: State, id: string, decision: PreviewDecision): void
  stop(draft: State, id: string): void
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
  const open = (state: State, value: WorkflowDraft): void => {
    state.revision = 0
    state.selectedId = value.id
    state.selectedNode = draftNode(value).id
    state.view = 'editor'
    state.issues = null
    state.notice = null
  }
  const updateDebug = (state: State, draftId: string, edit: (debug: DraftDebugState) => DraftDebugState): void => {
    const current = Object.hasOwn(state.debug, draftId) ? state.debug[draftId] : undefined
    state.debug = { ...state.debug, [draftId]: edit(current ?? emptyDebugState) }
  }
  return defineStore({
    init: (): State => ({ view: 'flows', revision: 0, drafts: [eip, report, engineSample, wecom, demo], selectedId: eip.id,
      selectedNode: draftNode(eip).id, debug: {}, runs: [], selectedRun: '', issues: null, notice: null }),
    actions: {
      openSaved: (d, record) => {
        const value = parseDraft(record.draftJson)
        const index = d.drafts.findIndex(item => item.id === value.id)
        if (index < 0) d.drafts.push(value)
        else d.drafts[index] = value
        open(d, value)
        d.revision = record.revision
      },
      editInputs: (d, fields) => { replace(d, { ...selected(d), inputs: fields }) },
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
      editDraft: (d, patch: Pick<WorkflowDraft, 'name' | 'description'>) => { replace(d, { ...selected(d), ...patch }) },
      editNode: (d, patch: Partial<Omit<DraftNode, 'id' | 'kind'>>) => {
        const draft = selected(d)
        const selectedNode = draft.nodes.find(node => node.id === d.selectedNode)
        const peer = selectedNode?.kind === 'parallel' ? patch.joinNodeId : selectedNode?.kind === 'join' ? patch.parallelNodeId : undefined
        if (!selectedNode || peer === undefined) {
          replace(d, { ...draft, nodes: draft.nodes.map(node => node.id === d.selectedNode ? { ...node, ...patch } : node) })
          return
        }
        const reciprocal = selectedNode.kind === 'parallel' ? 'parallelNodeId' : 'joinNodeId'
        const owned = selectedNode.kind === 'parallel' ? 'joinNodeId' : 'parallelNodeId'
        const previous = selectedNode[owned]
        const displaced = draft.nodes.find(node => node.id === peer)?.[reciprocal]
        replace(d, { ...draft, nodes: draft.nodes.map((node) => {
          if (node.id === selectedNode.id) return { ...node, ...patch }
          if (node.id === peer) return { ...node, [reciprocal]: selectedNode.id }
          if (node.id === previous) return { ...node, [reciprocal]: '' }
          if (node.id === displaced) return { ...node, [owned]: '' }
          return node
        }) })
      },
      moveNodes: (d, points) => { replace(d, setWorkflowPositions(selected(d), points)) },
      connectNodes: (d, source, outlet, target) => {
        const value = selected(d)
        if (!canConnectWorkflow(value, source, outlet, target)) return
        const nodes = value.nodes.map(node => node.id === source ? { ...node, ...patchOutlet(node, outlet, target) } : node)
        replace(d, { ...value, nodes })
      },
      add: (d, kind: NodeKind, point?: WorkflowPosition) => {
        const value = selected(d)
        if (value.nodes.length >= 64 || kind === 'start' || kind === 'end') return
        const node = createNode(randomUUID(), kind, t('newNode', { kind: t(kind === 'action' ? 'kind.action' : kind) }))
        if (kind === 'agent') node.instruction = t('defaultAgent')
        if (kind === 'condition') node.instruction = t('defaultCondition')
        if (kind === 'human') node.role = t('reviewer')
        if (kind === 'foreach') node.bodyKind = 'action'
        if (kind === 'parallel') node.branches = [1, 2].map(index => ({
          id: randomUUID().slice(0, 8), label: t('parallelBranchName', { count: index }), next: '',
        }))
        const changed = point ? setWorkflowPositions({ ...value, nodes: [...value.nodes, node] }, { [node.id]: point })
          : insertNode(value, node, d.selectedNode)
        if (changed !== value) { replace(d, changed); d.selectedNode = node.id }
      },
      remove: (d) => {
        const id = d.selectedNode
        const before = selected(d)
        const value = removeNode(before, id)
        if (value === before) return
        updateDebug(d, before.id, (debug) => {
          const pinnedOutputs = Object.fromEntries(Object.entries(debug.pinnedOutputs).filter(([key]) => key !== id))
          const lastTests = Object.fromEntries(Object.entries(debug.lastTests).filter(([key]) => key !== id))
          return { ...debug, pinnedOutputs, lastTests }
        })
        replace(d, value)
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
      preview: (d, conditionPasses: boolean) => {
        const value = startPreview(selected(d), randomUUID(), conditionPasses)
        d.issues = validateDraft(selected(d))
        if (!value) return
        d.runs = [value, ...d.runs].slice(0,20)
        d.selectedRun = value.id
        d.view = 'runs'
      },
      selectRun: (d, id: string) => { d.selectedRun = id; d.view = 'runs' },
      advance: (d, id: string, decision: PreviewDecision) => {
        d.runs = d.runs.map(run => run.id === id ? advancePreview(run, decision) : run)
      },
      stop: (d, id: string) => {
        d.runs = d.runs.map(run => run.id === id && !['completed', 'rejected', 'stopped'].includes(run.status)
          ? { ...run, status: 'stopped' } : run)
      },
    },
  })
}
