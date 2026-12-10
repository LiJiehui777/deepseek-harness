/** Registration-owned observable over the generated Host API; components own no subscriptions. */
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteWatch, WatchFactory } from './remote-watch.ts'
import type { SaveWorkflowTriggerRequest, WorkflowTriggerView } from '../shared/triggers.ts'
import type { ConfigureWorkflowSubPluginRequest, TestWorkflowNodeRequest, TestWorkflowNodeResult, WorkflowPackageView, WorkflowSubPluginView } from '../shared/runtime.ts'
import type { HumanReviewDecision, WorkbenchChangeFrame, WorkbenchChangeScope, EngineHealth, ProcessDetail, ProcessId, ProcessSummary, RetryWorkflowStepOptions, StartProcessRequest, WorkItemId, WorkflowTemplate, SaveTemplateRequest, StartPublishedRequest } from '../shared/runtime.ts'

/** Browser projection of engine reads and one pending operator operation. */
export interface EngineState {
  health: EngineHealth | null
  templates: WorkflowTemplate[]
  actions: WorkflowActionDescriptor[]
  subPlugins: WorkflowSubPluginView[]
  workflowPackages: WorkflowPackageView[]
  runs: ProcessSummary[]
  detail: ProcessDetail | null
  busy: boolean
  testingNodeId: string | null
  error: string
  triggerRevision?: number
}
/** Plain callbacks and an observable bound by the renderer as useEngine. */
export interface EngineFace {
  hooks: { engine: SnapshotStore<EngineState> }
  saveTemplate: (request: SaveTemplateRequest) => Promise<WorkflowTemplate | undefined>
  publishTemplate: (id: string, revision: number) => Promise<WorkflowTemplate | undefined>
  unpublishTemplate: (id: string, revision: number) => Promise<WorkflowTemplate | undefined>
  deleteTemplate: (id: string, revision: number) => Promise<boolean>
  refreshEngine: () => void
  testNode: (request: TestWorkflowNodeRequest) => Promise<TestWorkflowNodeResult>
  activateWorkflowPackage: (id: string) => Promise<WorkflowPackageView | undefined>
  deactivateWorkflowPackage: (id: string) => Promise<WorkflowPackageView | undefined>
  forkWorkflowPackage: (id: string, title: string) => Promise<WorkflowTemplate | undefined>
  configureSubPlugin: (request: ConfigureWorkflowSubPluginRequest) => void
  listTriggers: () => Promise<WorkflowTriggerView[]>
  saveTrigger: (request: SaveWorkflowTriggerRequest) => Promise<WorkflowTriggerView>
  deleteTrigger: (id: string, revision: number) => Promise<void>
  runTriggerNow: (id: string) => Promise<ProcessDetail>
  startPublishedProcess: (request: StartPublishedRequest) => Promise<ProcessDetail | undefined>
  startProcess: (request: StartProcessRequest) => Promise<ProcessDetail | undefined>
  openProcess: (id: ProcessId) => void
  retryProcess: (id: ProcessId, receipt: WorkItemId, options: RetryWorkflowStepOptions) => void
  reviewProcess: (id: ProcessId, task: WorkItemId, approve: boolean, decision?: HumanReviewDecision) => void
  arriveProcess: (id: ProcessId, execution: WorkItemId) => void
  cancelProcess: (id: ProcessId) => void
}

const unwrap = <T>(result: RemoteResult<T>): T => {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

type Slice = WorkbenchChangeScope | 'health' | 'detail'
const fullRefresh: readonly Slice[] = ['catalog', 'actions', 'subPlugins', 'workflowPackages', 'health', 'runs', 'detail']

/** Keeps accepted engine data in one store and drains reads before disposal. */
export class EngineController {
  private readonly store = createSnapshotStore<EngineState>({ health: null, templates: [], actions: [], subPlugins: [], workflowPackages: [], runs: [], detail: null, busy: false, testingNodeId: null, error: '' })
  private closed = false
  private pending: Promise<void> | undefined
  private mutation: Promise<void> | undefined
  private test: Promise<RemoteResult<TestWorkflowNodeResult>> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private selected: ProcessId | undefined
  private readonly queued = new Set<Slice>()
  private readonly observation: RemoteWatch | undefined
  private streaming = false
  private writeFailed = false

  constructor(private readonly api: Context['remote']['businessWorkflows'], watch?: WatchFactory<WorkbenchChangeFrame>) {
    this.observation = watch?.(frame => this.changed(frame), () => {
      this.streaming = false
      this.armFallback()
    })
  }
  private isClosed(): boolean { return this.closed }

  /** Create the private injection face. @returns callbacks and the renderer-owned hook source. */
  face(): EngineFace {
    return { hooks: { engine: this.store },
      saveTemplate: request => this.editCatalog(() => this.api.saveTemplate(request)),
      publishTemplate: (id, revision) => this.editCatalog(() => this.api.publishTemplate(id, revision)),
      unpublishTemplate: (id, revision) => this.editCatalog(() => this.api.unpublishTemplate(id, revision)),
      deleteTemplate: async (id, revision) => (await this.editCatalog(async () => {
        const result = await this.api.deleteTemplate(id, revision)
        if (!result.ok) return result
        if (!this.isClosed()) this.store.update((state) => {
          state.templates = state.templates.filter(item => item.id !== id)
          state.subPlugins = state.subPlugins.filter(item => item.workflowId !== id)
        })
        return { ok: true, value: true }
      })) === true,
      activateWorkflowPackage: id => this.editCatalog(() => this.api.activateWorkflowPackage(id)),
      deactivateWorkflowPackage: id => this.editCatalog(() => this.api.deactivateWorkflowPackage(id)),
      forkWorkflowPackage: (id, title) => this.editCatalog(() => this.api.forkWorkflowPackage(id, title)),
      configureSubPlugin: (request) => { void this.editCatalog(() => this.api.configureSubPlugin(request)) },
      refreshEngine: () => { this.writeFailed = false; void this.load() },
      testNode: request => this.runTest(request),
      listTriggers: async () => unwrap(await this.api.triggers()),
      saveTrigger: async request => unwrap(await this.api.saveTrigger(request)),
      deleteTrigger: async (id, revision) => { unwrap(await this.api.deleteTrigger(id, revision)) },
      runTriggerNow: async id => unwrap(await this.api.runTriggerNow(id)),
      startPublishedProcess: request => this.perform(() => this.api.startPublished(request)),
      startProcess: request => this.perform(() => this.api.start(request)),
      openProcess: (id) => { this.selected = id; void this.refresh(['detail']) },
      retryProcess: (id, receipt, options) => { void this.perform(() => this.api.retryStep(id, receipt, options)) },
      reviewProcess: (id, task, approve, decision) => { void this.perform(() => this.api.review(id, task, approve, decision)) },
      arriveProcess: (id, execution) => { void this.perform(() => this.api.arrive(id, execution)) },
      cancelProcess: (id) => { void this.perform(() => this.api.cancel(id)) },
    }
  }

  /** Refresh accepted state on an explicit request or during disconnection. */
  load(): Promise<void> { return this.refresh(fullRefresh) }

  private changed(frame: WorkbenchChangeFrame): Promise<void> {
    this.streaming = true
    clearTimeout(this.timer)
    if (frame.scopes.includes('triggers')) this.store.update((state) => { state.triggerRevision = (state.triggerRevision ?? 0) + 1 })
    const slices: Slice[] = [...frame.scopes]
    if (frame.seq === 1) slices.push('health')
    if (frame.scopes.includes('runs') && (frame.runIds === '*' || !this.selected || frame.runIds.includes(this.selected))) slices.push('detail')
    return this.refresh(slices)
  }

  private armFallback(): void {
    clearTimeout(this.timer)
    const { health, runs } = this.store.getSnapshot()
    if (this.isClosed()) return
    const streamingNative = this.streaming && health?.engine === 'typescript'
    const legacyActive = runs.some(run => run.status === 'running' && !run.id.startsWith('ts-'))
    if (streamingNative && !legacyActive) return
    this.timer = setTimeout(() => { void (streamingNative ? this.refresh(['runs', 'detail']) : this.load()) },
      health?.refreshIntervalMs ?? 1000)
  }

  private refresh(slices: readonly Slice[]): Promise<void> {
    if (this.isClosed()) return Promise.resolve()
    for (const slice of slices) this.queued.add(slice)
    if (this.pending) return this.pending
    clearTimeout(this.timer)
    this.pending = this.drain().finally(() => {
      this.pending = undefined
      if (this.queued.size) void this.refresh([])
      else this.armFallback()
    })
    return this.pending
  }

  private async drain(): Promise<void> {
    while (!this.isClosed() && this.queued.size) {
      const scopes = new Set(this.queued)
      this.queued.clear()
      try {
        await this.read(scopes)
      } catch (error) {
        if (!this.isClosed() && !this.writeFailed) this.store.update((state) => {
          state.error = error instanceof Error ? error.message : 'ENGINE_REQUEST_FAILED'
        })
      }
    }
  }

  private async read(scopes: ReadonlySet<Slice>): Promise<void> {
    const [templates, actions, subPlugins, workflowPackages, health] = await Promise.all([
      scopes.has('catalog') ? this.api.templates().then(unwrap) : undefined,
      scopes.has('actions') ? this.api.actions().then(unwrap) : undefined,
      scopes.has('subPlugins') ? this.api.subPlugins().then(unwrap) : undefined,
      scopes.has('workflowPackages') ? this.api.workflowPackages().then(unwrap) : undefined,
      scopes.has('health') ? this.api.health().then(unwrap) : undefined,
    ])
    if (this.isClosed()) return
    if (templates || actions || subPlugins || workflowPackages || health) this.store.update((state) => {
      if (templates) state.templates = templates
      if (subPlugins) state.subPlugins = subPlugins
      if (workflowPackages) state.workflowPackages = workflowPackages
      if (actions) state.actions = actions.map(({ inputSchemaJson, outputSchemaJson, ...action }) => ({
        ...action, inputSchema: JSON.parse(inputSchemaJson) as Record<string, unknown>,
        outputSchema: JSON.parse(outputSchemaJson) as Record<string, unknown>,
      }))
      if (health) state.health = health
    })
    if (!this.store.getSnapshot().health?.connected) return
    if (scopes.has('runs')) {
      const runs = unwrap(await this.api.list())
      if (this.isClosed()) return
      this.selected ??= runs[0]?.id
      this.store.update((state) => { state.runs = runs; if (!this.writeFailed) state.error = '' })
    }
    if (!scopes.has('detail')) return
    const selected = this.selected
    const detail = selected === undefined ? null : unwrap(await this.api.detail(selected))
    if (!this.isClosed() && this.selected === selected) this.store.update((state) => { state.detail = detail; if (!this.writeFailed) state.error = '' })
  }

  private async runTest(request: TestWorkflowNodeRequest): Promise<TestWorkflowNodeResult> {
    if (this.isClosed() || this.test) throw new Error('WORKFLOW_NODE_TEST_UNAVAILABLE')
    this.store.update((state) => { state.testingNodeId = request.nodeId })
    try {
      this.test = this.api.testNode(request)
      return unwrap(await this.test)
    } finally {
      this.test = undefined
      if (!this.isClosed()) this.store.update((state) => { state.testingNodeId = null })
    }
  }

  private async editCatalog<T>(operation: () => Promise<RemoteResult<T>>): Promise<T | undefined> {
    if (this.isClosed() || this.mutation) return undefined
    let record: T | undefined
    this.writeFailed = false
    this.store.update((state) => { state.busy = true; state.error = '' })
    this.mutation = (async () => {
      await this.pending
      try {
        if (this.isClosed()) return
        record = unwrap(await operation())
        await this.load()
      } catch (error) {
        this.writeFailed = true
        if (!this.isClosed()) this.store.update((state) => { state.error = error instanceof Error ? error.message : 'ENGINE_REQUEST_FAILED' })
      } finally {
        if (!this.isClosed()) this.store.update((state) => { state.busy = false })
      }
    })()
    try { await this.mutation; return record } finally { this.mutation = undefined }
  }

  private async perform(operation: () => Promise<RemoteResult<ProcessDetail>>): Promise<ProcessDetail | undefined> {
    if (this.isClosed() || this.mutation) return undefined
    let result: ProcessDetail | undefined
    this.writeFailed = false
    this.store.update((state) => { state.busy = true; state.error = '' })
    this.mutation = (async () => {
      await this.pending
      try {
        if (this.isClosed()) return
        const detail = unwrap(await operation())
        result = detail
        this.selected = detail.id
        if (!this.isClosed()) this.store.update((state) => { state.detail = detail })
        await this.load()
      } catch (error) {
        this.writeFailed = true
        if (!this.isClosed()) this.store.update((state) => { state.error = error instanceof Error ? error.message : 'ENGINE_REQUEST_FAILED' })
      } finally {
        if (!this.isClosed()) this.store.update((state) => { state.busy = false })
      }
    })()
    try { await this.mutation; return result } finally { this.mutation = undefined }
  }

  /** Stop polling and await submitted reads and writes. */
  async dispose(): Promise<void> {
    this.closed = true
    clearTimeout(this.timer)
    this.queued.clear()
    await this.observation?.dispose()
    await this.pending
    await Promise.allSettled([this.mutation, this.test])
  }
}
