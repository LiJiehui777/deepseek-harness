/** Registration-owned observable over the generated Host API; components own no subscriptions. */
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ConfigureWorkflowSubPluginRequest, TestWorkflowNodeRequest, TestWorkflowNodeResult, WorkflowSubPluginView } from '../shared/runtime.ts'
import type { EngineHealth, ProcessDetail, ProcessId, ProcessSummary, RetryWorkflowStepOptions, StartProcessRequest, WorkItemId, WorkflowTemplate, SaveTemplateRequest, StartPublishedRequest } from '../shared/runtime.ts'

/** Browser projection of engine reads and one pending operator operation. */
export interface EngineState {
  health: EngineHealth | null
  templates: WorkflowTemplate[]
  actions: WorkflowActionDescriptor[]
  subPlugins: WorkflowSubPluginView[]
  runs: ProcessSummary[]
  detail: ProcessDetail | null
  busy: boolean
  testingNodeId: string | null
  error: string
}
/** Plain callbacks and an observable bound by the renderer as useEngine. */
export interface EngineFace {
  hooks: { engine: SnapshotStore<EngineState> }
  saveTemplate: (request: SaveTemplateRequest) => Promise<WorkflowTemplate | undefined>
  publishTemplate: (id: string, revision: number) => Promise<WorkflowTemplate | undefined>
  unpublishTemplate: (id: string, revision: number) => Promise<WorkflowTemplate | undefined>
  refreshEngine: () => void
  testNode: (request: TestWorkflowNodeRequest) => Promise<TestWorkflowNodeResult>
  configureSubPlugin: (request: ConfigureWorkflowSubPluginRequest) => void
  startPublishedProcess: (request: StartPublishedRequest) => void
  startProcess: (request: StartProcessRequest) => void
  openProcess: (id: ProcessId) => void
  retryProcess: (id: ProcessId, receipt: WorkItemId, options: RetryWorkflowStepOptions) => void
  reviewProcess: (id: ProcessId, task: WorkItemId, approve: boolean) => void
  arriveProcess: (id: ProcessId, execution: WorkItemId) => void
  cancelProcess: (id: ProcessId) => void
}

const unwrap = <T>(result: RemoteResult<T>): T => {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/** Keeps accepted engine data in one store and drains reads before disposal. */
export class EngineController {
  private readonly store = createSnapshotStore<EngineState>({ health: null, templates: [], actions: [], subPlugins: [], runs: [], detail: null, busy: false, testingNodeId: null, error: '' })
  private closed = false
  private pending: Promise<void> | undefined
  private mutation: Promise<void> | undefined
  private test: Promise<RemoteResult<TestWorkflowNodeResult>> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private selected: ProcessId | undefined

  constructor(private readonly api: Context['remote']['businessWorkflows']) {}
  private isClosed(): boolean { return this.closed }

  /** Create the private injection face. @returns callbacks and the renderer-owned hook source. */
  face(): EngineFace {
    return { hooks: { engine: this.store },
      saveTemplate: request => this.editCatalog(() => this.api.saveTemplate(request)),
      publishTemplate: (id, revision) => this.editCatalog(() => this.api.publishTemplate(id, revision)),
      unpublishTemplate: (id, revision) => this.editCatalog(() => this.api.unpublishTemplate(id, revision)),
      configureSubPlugin: (request) => { void this.editCatalog(() => this.api.configureSubPlugin(request)) },
      refreshEngine: () => { void this.load() },
      testNode: request => this.runTest(request),
      startPublishedProcess: (request) => { this.perform(() => this.api.startPublished(request)) },
      startProcess: (request) => { this.perform(() => this.api.start(request)) },
      openProcess: (id) => { this.selected = id; void this.load() },
      retryProcess: (id, receipt, options) => { this.perform(() => this.api.retryStep(id, receipt, options)) },
      reviewProcess: (id, task, approve) => { this.perform(() => this.api.review(id, task, approve)) },
      arriveProcess: (id, execution) => { this.perform(() => this.api.arrive(id, execution)) },
      cancelProcess: (id) => { this.perform(() => this.api.cancel(id)) },
    }
  }

  /** Refresh accepted state; concurrent refreshes share one read. */
  load(): Promise<void> {
    if (this.isClosed()) return Promise.resolve()
    if (this.pending) return this.pending
    clearTimeout(this.timer)
    this.pending = this.read().catch((error: unknown) => {
      if (!this.isClosed()) this.store.update((state) => { state.error = error instanceof Error ? error.message : 'ENGINE_REQUEST_FAILED' })
    }).finally(() => {
      this.pending = undefined
      const interval = this.store.getSnapshot().health?.refreshIntervalMs
      if (!this.isClosed() && interval) this.timer = setTimeout(() => { void this.load() }, interval)
    })
    return this.pending
  }

  private async read(): Promise<void> {
    const [templates, actions, subPlugins] = await Promise.all([this.api.templates(), this.api.actions(), this.api.subPlugins()])
    if (!this.isClosed()) this.store.update((state) => {
      state.templates = unwrap(templates)
      state.subPlugins = unwrap(subPlugins)
      state.actions = unwrap(actions).map(({ inputSchemaJson, outputSchemaJson, ...action }) => ({
        ...action, inputSchema: JSON.parse(inputSchemaJson) as Record<string, unknown>,
        outputSchema: JSON.parse(outputSchemaJson) as Record<string, unknown>,
      }))
    })
    const health = unwrap(await this.api.health())
    if (this.isClosed()) return
    this.store.update((state) => { state.health = health })
    if (!health.connected) return
    const runs = unwrap(await this.api.list())
    if (this.isClosed()) return
    this.selected ??= runs[0]?.id
    const selected = this.selected
    const detail = selected === undefined ? null : unwrap(await this.api.detail(selected))
    if (!this.isClosed() && this.selected === selected) this.store.update((state) => {
      state.runs = runs; state.detail = detail; state.error = ''
    })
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
    this.store.update((state) => { state.busy = true; state.error = '' })
    this.mutation = (async () => {
      await this.pending
      try {
        if (this.isClosed()) return
        record = unwrap(await operation())
        await this.load()
      } catch (error) {
        if (!this.isClosed()) this.store.update((state) => { state.error = error instanceof Error ? error.message : 'ENGINE_REQUEST_FAILED' })
      } finally {
        if (!this.isClosed()) this.store.update((state) => { state.busy = false })
      }
    })()
    try { await this.mutation; return record } finally { this.mutation = undefined }
  }

  private perform(operation: () => Promise<RemoteResult<ProcessDetail>>): void {
    if (this.isClosed() || this.mutation) return
    this.store.update((state) => { state.busy = true; state.error = '' })
    this.mutation = (async () => {
      await this.pending
      try {
        if (this.isClosed()) return
        const detail = unwrap(await operation())
        this.selected = detail.id
        if (!this.isClosed()) this.store.update((state) => { state.detail = detail })
        await this.load()
      } catch (error) {
        if (!this.isClosed()) this.store.update((state) => { state.error = error instanceof Error ? error.message : 'ENGINE_REQUEST_FAILED' })
      } finally {
        if (!this.isClosed()) this.store.update((state) => { state.busy = false })
        this.mutation = undefined
      }
    })()
  }

  /** Stop polling and await submitted reads and writes. */
  async dispose(): Promise<void> {
    this.closed = true
    clearTimeout(this.timer)
    await this.pending
    await Promise.allSettled([this.mutation, this.test])
  }
}
