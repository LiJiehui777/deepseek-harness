/** Authenticated business workflow API with native and Flowable execution. */
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import semver from 'semver'
import { brandString } from '@deepseek-ai/dsh-brand'
import { gateId, isNativeRun, nativeWorkflowRunId, nodeInput, SqliteWorkflowRuntime, workflowCursors, workflowRuntimeDomain } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import { isNativeDefinitionId, subworkflowActionPrefix, type ExecutableWorkflowNode, type WorkflowGraph } from '@deepseek-ai/dsh-business-workflow-core'
import { assertWorkflowDataFields } from './shared/action-params.ts'
import { pinSubworkflows, publishedGraph } from './host/subworkflow-plan.ts'
import { compileTypescript } from './host/typescript-graph.ts'
import { nativeDetail, nativeSummary } from './host/typescript-process.ts'
import type { WorkflowCheckpoint } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import { credentialRef, credentialRefConfigured } from '@deepseek-ai/dsh-credentials'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { requireLocalConversation } from './host/access.ts'
import { installSelectionPolicy } from './host/selection.ts'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { catalogSpec, validateInputs } from './host/catalog.ts'
import { type PublishedWorkflow, subPluginSpec, WorkflowSubPluginHost } from './host/subplugin-host.ts'
import type { ConfigureWorkflowSubPluginRequest, HumanReviewDecision, WorkflowSubPluginView } from './shared/runtime.ts'
import { registerDirectWorkflowTool, registerWorkflowTools, workflowInputsSchema } from './host/tools.ts'
import { parseDraft, serializeDraft, workflowActionIds } from './shared/draft.ts'
import type { WorkflowDraft } from './shared/types.ts'
import type { EngineHealth, EngineWorkItem, ProcessDetail, ProcessId, ProcessSummary, StartProcessRequest, WorkItemId, WorkflowTemplate, WorkflowPublication, SaveTemplateRequest, StartPublishedRequest, WorkflowChoice, ConversationWorkflowState, SelectConversationWorkflowRequest } from './shared/runtime.ts'
import { activityId, compileBpmn, processKey, resultKey } from './host/compiler.ts'
import { FlowableClient, FlowableError, object, string } from './host/flowable.ts'
import { runAnalysis } from './host/agent.ts'
import { WorkflowActionRegistry, type WorkflowActionExecution } from './host/action-registry.ts'
import { bridgeMcpActions } from './host/mcp-actions.ts'
import { bridgePluginTools, pluginToolStartIssue, type PluginToolConfig } from './host/plugin-tools.ts'
import { registerWecomActions } from './host/wecom.ts'
import { registerFeishuActions } from './host/feishu.ts'
import { triggerDomain } from './host/trigger-fields.ts'
import { WorkflowTriggers } from './host/trigger-scheduler.ts'
import { registerWorkflowHooks } from './host/webhook-routes.ts'
import type { SaveWorkflowTriggerRequest, WorkflowTriggerView } from './shared/triggers.ts'
import { testWorkflowNode } from './host/test-node.ts'
import { registerBuiltinActions } from './host/builtin-actions.ts'
import type { RetryWorkflowStepOptions, TestWorkflowNodeRequest, TestWorkflowNodeResult, WorkflowActionView } from './shared/runtime.ts'
import type { ConversationReviews, ConversationReviewDetail, WorkbenchChangeFrame, WorkbenchChangeScope } from './shared/runtime.ts'
import { workflowChanges } from './host/workflow-stream.ts'
import { ConversationRuns, conversationRunSpec } from './host/conversation-run.ts'
import { WorkflowPackageError, WorkflowPackageRegistry } from './host/workflow-package-registry.ts'
import { workflowPackageExposure, type WorkflowPackageContent, type WorkflowPackageView } from './shared/workflow-packages.ts'

export type * from './shared/runtime.ts'
export { WorkflowPackageRegistry } from './host/workflow-package-registry.ts'
export type { WorkflowActionDefinition, WorkflowActionExecution, WorkflowActionRegistry } from './host/action-registry.ts'
declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Engine-owned business execution and local-operator tasks. */
    businessWorkflows: BusinessWorkflows
  }
}

/** Execution profile, tenant isolation, and worker deadlines. */
export interface Config extends PluginToolConfig {
  /** Engine used for new ad hoc runs and newly published versions. */
  engine?: 'flowable' | 'typescript'
  /** Mount signature-verified workflow HTTP hooks on the running Web Server. */
  enableHttpWebhooks?: boolean
  /** Concurrent step limit when engine is typescript. Defaults to eight. */
  maxConcurrentSteps?: number
  /** Maximum number of workflow publications exposed as individually named Agent tools. */
  maxDirectTools?: number
  /** Maximum nesting depth below a top-level TypeScript run. */
  maxSubworkflowDepth?: number
  /** Require a human node on every path before native write actions. Defaults to true. */
  requireHumanBeforeWrite?: boolean
  /** MCP action IDs explicitly trusted as read-only when the server also supplies readOnlyHint. */
  mcpReadOnlyActions?: string[]
  /** Flowable REST root, including servlet context. */
  baseUrl?: string
  /** Host-only REST account. */
  username?: string
  /** Credential reference resolved per call. */
  passwordEnv?: string
  /** Tenant dedicated to this DH deployment. */
  tenantId: string
  /** Deadline of one REST call. */
  requestTimeoutMs: number
  /** Idle worker interval. */
  pollIntervalMs: number
  /** Maximum analysis duration. */
  analysisTimeoutMs: number
  /** Job lease, exceeding analysis and completion deadlines. */
  lockDurationMs: number
  /** Maximum server-owned templates in this deployment. */
  maxTemplates: number
}
const variable = (name: string, value: string | boolean) => ({ name, type: typeof value === 'boolean' ? 'boolean' : 'string', value })
const encode = encodeURIComponent
const optionalString = (value: unknown): string => value === null || value === undefined ? '' : string(value)

/** Route each authorized request to the engine that owns its publication or instance. */
export class BusinessWorkflows extends TypertRemoteService {
  static inject = ['credentials', 'typert', 'agents', 'agentDefaultModel', 'sessions', 'tools', 'storageDomain', 'systemPrompt']
  static Config: z<Config> = z.object({
    engine: z.union(['flowable', 'typescript'] as const).default('flowable'),
    enableHttpWebhooks: z.boolean().default(false),
    maxConcurrentSteps: z.natural().min(1).max(32),
    maxDirectTools: z.natural().min(0).max(32).default(8),
    maxSubworkflowDepth: z.natural().min(1).max(12).default(3),
    requireHumanBeforeWrite: z.boolean().default(true),
    mcpReadOnlyActions: z.array(z.string()).default([]),
    pluginToolsMode: z.union(['installed-bundles', 'explicit', 'off'] as const).default('installed-bundles'),
    pluginToolTrustedBundles: z.array(z.string().min(1).max(214)).default([]),
    pluginToolInclude: z.array(z.string().min(1).max(256)).default([]),
    pluginToolExclude: z.array(z.string().min(1).max(256)).default([]),
    pluginToolReadOnlyActions: z.array(z.string().pattern(/^tool\.[a-z0-9._-]{1,123}$/u)).default([]),
    baseUrl: z.string().default(''), username: z.string().default(''), passwordEnv: z.string().default(''), tenantId: z.string().required(),
    requestTimeoutMs: z.natural().min(100).max(60000).required(), pollIntervalMs: z.natural().min(100).max(60000).required(),
    analysisTimeoutMs: z.natural().min(1000).max(3600000).required(), lockDurationMs: z.natural().min(1000).max(7200000).required(),
    maxTemplates: z.natural().min(1).max(1000).required(),
  })
  private readonly lifetime = new AbortController()
  private readonly actionRegistry: WorkflowActionRegistry
  private readonly packageRegistry: WorkflowPackageRegistry
  private readonly flowable?: FlowableClient
  private native?: SqliteWorkflowRuntime
  private triggerStore?: WorkflowTriggers
  private subPluginHost?: WorkflowSubPluginHost
  private readonly workerId = `dh-${randomUUID()}`
  private domain: Domain<typeof catalogSpec> | undefined
  private catalogTail: Promise<unknown> = Promise.resolve()
  private worker: Promise<void> | undefined
  private readonly nodeTests = new Set<Promise<TestWorkflowNodeResult>>()
  private readonly starts = new Map<string, Promise<ProcessDetail>>()
  private readonly reviews = new Set<ProcessId>()
  private conversationRuns: ConversationRuns | undefined
  private refreshSelection?: (agent: Agent) => void
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'businessWorkflows', { namespace: 'businessWorkflows' })
    this.actionRegistry = new WorkflowActionRegistry(ctx)
    this.packageRegistry = new WorkflowPackageRegistry(ctx)
    registerBuiltinActions(ctx)
    registerWecomActions(ctx)
    registerFeishuActions(ctx)
    bridgeMcpActions(ctx, this.config.mcpReadOnlyActions ?? [])
    bridgePluginTools(ctx, config)
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(config.tenantId)) throw new Error('Workflow tenantId requires a lowercase deployment identifier')
    const { baseUrl, username, passwordEnv } = config
    if (baseUrl || username || passwordEnv || config.engine !== 'typescript') {
      if (!baseUrl || !username || !passwordEnv) throw new Error('FLOWABLE_CONFIG_REQUIRED')
      if (config.lockDurationMs <= config.analysisTimeoutMs + config.requestTimeoutMs * 3) {
        throw new Error('Flowable lease must exceed analysisTimeoutMs plus three request deadlines')
      }
      const ref = credentialRef(passwordEnv)
      this.flowable = new FlowableClient({ baseUrl, username, requestTimeoutMs: config.requestTimeoutMs }, async () => {
        const secret = await ctx.credentials.resolve(ref)
        if (!secret) throw new FlowableError('FLOWABLE_CREDENTIAL_MISSING')
        return secret.value
      }, this.lifetime.signal)
    }
    ctx.effect(() => async () => {
      this.lifetime.abort()
      for (const run of this.active.values()) run.controller.abort()
      try {
        await this.worker
        await Promise.allSettled(this.nodeTests)
        await this.conversationRuns?.dispose()
        await this.triggerStore?.close()
        await this.catalogTail
      } finally {
        await Promise.all([this.native?.close(), this.subPluginHost?.close(), this.domain?.close()])
      }
    }, 'business-workflow: worker lifetime')
  }

  async [Service.init](): Promise<void> {
    this.domain = await this.ctx.storageDomain.open(catalogSpec)
    this.subPluginHost = new WorkflowSubPluginHost(this.ctx, await this.ctx.storageDomain.open(subPluginSpec), {
      tenantId: this.config.tenantId, maxDirectTools: this.config.maxDirectTools ?? 8,
      templates: () => this.visibleTemplates(),
      nativeAvailable: () => this.native?.healthy === true,
      mount: (scope, definition, direct) => {
        if (direct) {
          registerDirectWorkflowTool(scope, definition, (request, owner, signal) => this.startInConversation(request, owner, signal, true))
        }
        if (definition.settings.allowSubworkflow) this.mountSubworkflow(scope, definition)
      },
      onReconcile: () => { for (const agent of this.ctx.agents.list()) this.refreshSelection?.(agent) },
    })
    if (this.config.engine === 'typescript') {
      // Storage Domain keeps configured SQLite routes and uses the official Host's
      // atomic JSON store by default. The runtime commits output before its checkpoint.
      this.native = new SqliteWorkflowRuntime(await this.ctx.storageDomain.open(workflowRuntimeDomain), {
        tenantId: this.config.tenantId, maxConcurrentSteps: this.config.maxConcurrentSteps ?? 8,
        stepTimeoutMs: this.config.analysisTimeoutMs,
        canReplayAction: action => this.actionRegistry.policy(action)?.replayOnRestart === true,
        actionSideEffect: action => this.actionRegistry.policy(action)?.sideEffect,
        requireHumanBeforeWrite: this.config.requireHumanBeforeWrite !== false,
        maxSubworkflowDepth: this.config.maxSubworkflowDepth ?? 3,
        childInput: (definition, value) => JSON.stringify(validateInputs(parseDraft(definition.draftJson).inputs, value ?? {})),
        execute: (node, input, signal, attempt) => this.executeNativeNode(node, input, { ...attempt, signal }),
        onStorageFailure: () => { this.ctx.logger.error('Business workflow storage unavailable; reload after checking the checkpoint store.') },
      })
    }
    const follows = await this.ctx.storageDomain.open(conversationRunSpec)
    this.conversationRuns = new ConversationRuns(this.ctx, follows, this.config.tenantId, this.config.pollIntervalMs,
      this.lifetime.signal, id => this.detail(id))
    registerWorkflowTools(this.ctx, {
      publications: owner => this.workflowToolCatalog(owner),
      selection: owner => this.selection(owner),
      start: (request, owner, signal) => this.startInConversation(request, owner, signal),
      detail: id => this.detail(id), cancel: id => this.cancel(id),
    })
    this.refreshSelection = installSelectionPolicy(this.ctx, owner => this.selection(owner),
      () => this.subPluginsHost.hasCollaborativePublications())
    this.ctx.on('cli-account/phase-changed', () => { this.ctx.emit('workflow-actions/changed') })
    this.ctx.on('workflow-packages/changed', () => {
      void this.serialCatalog(() => this.subPluginsHost.reconcile()).catch((error: unknown) => {
        if (!this.lifetime.signal.aborted) this.ctx.logger.error('Unable to reconcile workflow package publications.', error)
      })
    })
    await this.serialCatalog(() => this.subPluginsHost.reconcile())
    if (this.native) await this.initTriggers()
    this.following.resumeExisting()
    if (this.flowable) this.worker = this.work()
  }

  private async initTriggers(): Promise<void> {
    const triggers = this.triggerStore = new WorkflowTriggers(await this.ctx.storageDomain.open(triggerDomain), {
      tenantId: this.config.tenantId,
      now: () => Date.now(),
      prepare: (id, inputs, launching) => this.prepareTrigger(id, inputs, launching),
      runIdentity: requestId => nativeWorkflowRunId(this.config.tenantId, requestId),
      runExists: id => this.nativeRuntime.hasRun(id),
      runStartedAt: id => this.nativeRuntime.hasRun(id) ? Date.parse(this.nativeRuntime.checkpoint(id).startedAt) : 0,
      activeRuns: () => new Set(this.nativeRuntime.list()
        .filter(run => run.state !== 'completed' && run.state !== 'canceled').map(run => run.id)),
      launch: request => this.serialCatalog(() => {
        this.prepareTrigger(request.id, request.inputJson, true)
        return this.startPublication(request, '', this.lifetime.signal)
      }),
      secretReady: async (ref) => {
        try { return await credentialRefConfigured(this.ctx, credentialRef(ref)) }
        catch { return false }
      },
      onError: () => { this.ctx.logger.error('Unable to advance the workflow trigger journal.') },
    })
    await triggers.start()
    if (this.config.enableHttpWebhooks) registerWorkflowHooks(this.ctx, {
      triggers, now: () => Date.now(), wait: (id, receipt) => this.waitHook(id, receipt),
      secret: async ref => (await this.ctx.credentials.resolve(credentialRef(ref)))?.value,
    })
  }

  private prepareTrigger(id: string, inputsJson?: string, launching = false): { version: number; inputsJson: string } {
    const definition = this.requireEnabledPublication(id)
    if (!definition.native) throw new Error('WORKFLOW_ACTION_REQUIRES_TYPESCRIPT')
    if (launching && !this.nativeRuntime.healthy) throw new Error('WORKFLOW_RUNTIME_UNAVAILABLE')
    if (launching && !this.subPluginsHost.view(definition).ready) throw new Error('WORKFLOW_SUBPLUGIN_DEPENDENCIES_UNAVAILABLE')
    if (inputsJson === undefined) return { version: definition.publication.version, inputsJson: '{}' }
    if (Buffer.byteLength(inputsJson, 'utf-8') > 131_072) throw new Error('WORKFLOW_TRIGGER_INPUT_INVALID')
    let value: unknown
    try {
      value = JSON.parse(inputsJson)
      assertWorkflowDataFields(value)
      value = validateInputs(definition.draft.inputs, value)
    } catch { throw new Error('WORKFLOW_TRIGGER_INPUT_INVALID') }
    return { version: definition.publication.version, inputsJson: JSON.stringify(value) }
  }

  private waitHook(id: string, receipt: string) {
    const runtime = this.nativeRuntime
    if (!runtime.hasRun(id)) return undefined
    const target = runtime.waitReceipt(id, receipt)
    if (!target?.node.callbackCredentialRef) return undefined
    return {
      credentialRef: target.node.callbackCredentialRef,
      isCurrent: () => runtime.waitReceipt(id, receipt)?.active === true,
      completed: (deliveryId: string) => {
        const saved = runtime.waitReceipt(id, receipt)?.json
        if (saved === undefined) return false
        const output: unknown = JSON.parse(saved)
        return output !== null && typeof output === 'object' && 'deliveryId' in output && output.deliveryId === deliveryId
      },
      arrive: async (deliveryId: string, payload: Record<string, unknown>) => {
        await runtime.completeGate(id, receipt, 'wait', true, { deliveryId, payload })
      },
    }
  }

  private operatorTriggers(): WorkflowTriggers {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    if (!this.triggerStore) throw new Error('WORKFLOW_ACTION_REQUIRES_TYPESCRIPT')
    return this.triggerStore
  }

  /**
   * List the automation rules owned by this local operator.
   * @returns saved rules and their most recent delivery status.
   */
  @Remote
  triggers(): Promise<WorkflowTriggerView[]> {
    if (this.ctx.agents.currentInitiator()) return Promise.reject(new Error('WORKFLOW_UI_ACTION_REQUIRED'))
    return this.triggerStore?.list() ?? Promise.resolve([])
  }

  /**
   * Apply trigger settings at the operator's current revision.
   * @param request - owner-supplied workflow configuration.
   * @returns the saved rule and its status.
   */
  @Remote
  async saveTrigger(request: SaveWorkflowTriggerRequest): Promise<WorkflowTriggerView> {
    return this.operatorTriggers().save(request)
  }

  /**
   * Remove a trigger while retaining accepted instances.
   * @param id - selected trigger.
   * @param expectedRevision - revision the operator reviewed.
   */
  @Remote
  async deleteTrigger(id: string, expectedRevision: number): Promise<void> {
    await this.operatorTriggers().remove(id, expectedRevision)
  }

  /**
   * Launch a trigger with its fixed operator-supplied inputs.
   * @param id - enabled trigger.
   * @returns the newly accepted workbench instance.
   */
  @Remote
  async runTriggerNow(id: string): Promise<ProcessDetail> {
    const result = await this.operatorTriggers().runNow(id)
    return this.detail(brandString<ProcessId>(result.runId))
  }

  private nativeProcess(run: WorkflowCheckpoint): ProcessDetail {
    return nativeDetail(run, this.triggerStore?.source(run.id))
  }

  private get api(): FlowableClient {
    if (!this.flowable) throw new FlowableError('FLOWABLE_NOT_CONFIGURED')
    return this.flowable
  }

  private get nativeRuntime(): SqliteWorkflowRuntime {
    if (!this.native) throw new Error('WORKFLOW_RUNTIME_UNAVAILABLE')
    return this.native
  }

  private serialCatalog<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.catalogTail.then(() => { this.lifetime.signal.throwIfAborted(); return operation() })
    this.catalogTail = pending.catch(() => {})
    return pending
  }

  private get catalog() {
    if (!this.domain) throw new Error('WORKFLOW_CATALOG_UNAVAILABLE')
    return this.domain.table('templates')
  }

  private get subPluginsHost(): WorkflowSubPluginHost {
    if (!this.subPluginHost) throw new Error('WORKFLOW_SUBPLUGIN_STORE_UNAVAILABLE')
    return this.subPluginHost
  }

  private listTemplates(): WorkflowTemplate[] {
    return [...this.catalog.entries()].map(([, value]) => value).filter(value => value.tenantId === this.config.tenantId)
  }

  private visibleTemplates(): WorkflowTemplate[] {
    return this.listTemplates().filter(({ managedPackage: owner }) => !owner || this.packageRegistry.has(owner.id, owner.packageName))
  }

  private selection(owner: string): WorkflowChoice | null {
    const record = this.domain?.table('bindings').get(owner)
    return record?.tenantId === this.config.tenantId ? record.selection : null
  }

  private get following(): ConversationRuns {
    if (!this.conversationRuns) throw new Error('WORKFLOW_FOLLOW_UNAVAILABLE')
    return this.conversationRuns
  }

  /** Read a local conversation's workflow binding and current published choices.
   * @param sessionId - trusted authenticated UI's target Session.
   * @returns committed binding, available versions, and current Agent activity.
   */
  @Remote
  async conversationWorkflow(sessionId: SessionId): Promise<ConversationWorkflowState> {
    const agent = this.ctx.agents.get(sessionId)
    await requireLocalConversation(this.ctx, agent, this.lifetime.signal)
    const record = this.domain?.table('bindings').get(sessionId)
    const selection = this.selection(sessionId)
    const choices = this.subPluginsHost.published().flatMap(({ draft, publication, settings }) => settings.enabled
      ? [{ id: draft.id, version: publication.version, name: draft.name }] : [])
    return { sessionId, revision: record?.revision ?? 0, selection, choices,
      selectedAvailable: !selection || choices.some(choice => choice.id === selection.id && choice.version === selection.version),
      busy: agent?.status !== 'idle' }
  }

  /** Bind one exact published workflow, or return to ordinary chat without canceling accepted runs.
   * @param sessionId - local conversation to configure.
   * @param request - expected binding revision and explicit user selection.
   * @returns state after durable commit; active turns reject changes.
   * @throws when called from an Agent initiator rather than the authenticated UI.
   */
  @Remote
  async selectConversationWorkflow(sessionId: SessionId, request: SelectConversationWorkflowRequest): Promise<ConversationWorkflowState> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    const agent = this.ctx.agents.get(sessionId)
    await requireLocalConversation(this.ctx, agent, this.lifetime.signal)
    if (!agent) throw new Error('WORKFLOW_LOCAL_CONVERSATION_REQUIRED')
    await agent.runMaintenance(signal => this.serialCatalog(async () => {
      const table = this.domain?.table('bindings')
      if (!table) throw new Error('WORKFLOW_CATALOG_UNAVAILABLE')
      const current = table.get(sessionId)
      if (current && current.tenantId !== this.config.tenantId) throw new Error('WORKFLOW_BINDING_NOT_OWNED')
      if (request.expectedRevision !== (current?.revision ?? 0)) throw new Error('WORKFLOW_BINDING_REVISION_CONFLICT')
      let selection: WorkflowChoice | null = null
      if (request.selection) {
        const template = this.template(request.selection.id), published = template.published
        if (!published || published.version !== request.selection.version) throw new Error('WORKFLOW_PUBLICATION_NOT_CURRENT')
        this.requireEnabledPublication(template.id)
        // PTC-only agents cannot call the native-only bound tool set; keep their current mode intact.
        const visible = (await this.ctx.systemPrompt.assemble({ scope: agent })).tools
        if (!visible.some(tool => tool.name === 'business_workflow_list')) throw new Error('WORKFLOW_NATIVE_TOOLS_REQUIRED')
        selection = { id: template.id, version: published.version, name: parseDraft(published.draftJson).name }
      }
      signal.throwIfAborted()
      await table.put(sessionId, { sessionId, tenantId: this.config.tenantId, revision: request.expectedRevision + 1, selection })
      this.refreshSelection?.(agent)
    }))
    return this.conversationWorkflow(sessionId)
  }

  /**
   * Watch changes to the local operator's catalog and native runs.
   * @param signal - remote observation lifetime.
   * @returns an initial invalidation and coalesced changes for the affected workbench slices.
   */
  @Remote({ mode: 'stream' })
  async *watchWorkbench(signal: AbortSignal): AsyncIterable<WorkbenchChangeFrame> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    const scopes = new Set<WorkbenchChangeScope>(['catalog', 'actions', 'subPlugins', 'workflowPackages', 'runs', 'triggers'])
    const changes = new Set<string>()
    let all = true
    let seq = 0
    for await (const _ of workflowChanges(AbortSignal.any([signal, this.lifetime.signal]), (notify) => {
      const offStorage = this.ctx.on('domain/changed', (change) => {
        if (change.domain === workflowRuntimeDomain.name && change.table === 'runs') {
          if (!this.native?.hasRun(change.key)) return
          scopes.add('runs')
          if (!all) {
            changes.add(change.key)
            if (changes.size > 32) { all = true; changes.clear() }
          }
        } else if (change.domain === catalogSpec.name && change.table === 'templates') {
          scopes.add('catalog')
          scopes.add('subPlugins')
          scopes.add('workflowPackages')
        } else if (change.domain === subPluginSpec.name) {
          scopes.add('subPlugins')
          scopes.add('workflowPackages')
        }
        else if (change.domain === triggerDomain.name && change.table === 'entries') scopes.add('triggers')
        else return
        notify()
      })
      const offActions = this.ctx.on('workflow-actions/changed', () => {
        scopes.add('actions')
        scopes.add('subPlugins')
        scopes.add('workflowPackages')
        notify()
      })
      const offPackages = this.ctx.on('workflow-packages/changed', () => {
        scopes.add('catalog')
        scopes.add('subPlugins')
        scopes.add('workflowPackages')
        notify()
      })
      return () => { offStorage(); offActions(); offPackages() }
    })) {
      const frame = { seq: ++seq, scopes: [...scopes], runIds: all ? '*' as const : [...changes] }
      scopes.clear()
      changes.clear()
      all = false
      yield frame
    }
  }

  /**
   * Follow pending reviews and owned runs of one local conversation.
   * @param sessionId - initiating local Session.
   * @param signal - remote observation lifetime.
   * @returns the initial inbox and refreshed snapshots when its owned evidence changes.
   */
  @Remote({ mode: 'stream' })
  async *watchConversationReviews(sessionId: SessionId, signal: AbortSignal): AsyncIterable<ConversationReviews> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    await requireLocalConversation(this.ctx, this.ctx.agents.get(sessionId), lifetime)
    const followKeys = new Set<string>()
    let hasFlowable = !this.native
    for await (const _ of workflowChanges(lifetime, (notify) => {
      const off = this.ctx.on('domain/changed', (change) => {
        if (change.domain === workflowRuntimeDomain.name && change.table === 'runs') {
          if (this.native?.hasRun(change.key) && this.native.checkpoint(change.key).ownerSessionId === sessionId) notify()
        } else if (change.domain === conversationRunSpec.name) {
          if (change.operation === 'put' && typeof change.value === 'object' && change.value !== null
            && 'sessionId' in change.value && change.value.sessionId === sessionId) {
            followKeys.add(change.key)
            notify()
          } else if (change.operation === 'deleted' && followKeys.delete(change.key)) notify()
        }
      })
      const legacy = this.flowable && setInterval(() => { if (hasFlowable) notify() }, this.config.pollIntervalMs)
      return () => { off(); clearInterval(legacy) }
    })) {
      const inbox = await this.conversationReviews(sessionId)
      for (const follow of inbox.following) followKeys.add(follow.processId)
      const known = inbox.following.some(item => !isNativeRun(item.processId)) || inbox.items.some(item => !isNativeRun(item.processId))
      hasFlowable = !this.native || known || (this.flowable !== undefined && await this.hasLegacyConversationRun(sessionId))
      yield inbox
    }
  }

  private async hasLegacyConversationRun(sessionId: SessionId): Promise<boolean> {
    try {
      const response = object(await this.api.request('service/query/process-instances?size=1', 'POST', {
        tenantId: this.config.tenantId,
        variables: [{ name: 'dh_owner_session', value: sessionId, operation: 'equals', type: 'string' }],
      }))
      return Array.isArray(response.data) && response.data.length > 0
    } catch (error) {
      if (!(error instanceof FlowableError)) throw error
      return false
    }
  }

  /** Read current local-operator reviews started by this conversation, including earlier bindings.
   * @param sessionId - authenticated UI's local initiating Session.
   * @returns oldest 30 tasks, total count, and deployment polling interval; engine outages retain retry facts.
   */
  @Remote
  async conversationReviews(sessionId: SessionId): Promise<ConversationReviews> {
    await requireLocalConversation(this.ctx, this.ctx.agents.get(sessionId), this.lifetime.signal)
    const refreshIntervalMs = this.config.pollIntervalMs
    const local = (this.native?.list() ?? []).filter(run => run.ownerSessionId === sessionId)
      .flatMap(run => workflowCursors(run).flatMap((cursor) => {
        if (cursor.state !== 'waiting') return []
        const node = cursor.graph.nodes.find(candidate => candidate.id === cursor.nodeId)
        if (node?.kind !== 'human') return []
        const createdAt = Date.parse(cursor.waitingSince ?? cursor.startedAt)
        return [{ createdAt: Number.isFinite(createdAt) ? createdAt : Number.POSITIVE_INFINITY,
          task: { processId: brandString<ProcessId>(cursor.id), taskId: brandString<WorkItemId>(gateId(cursor)), name: node.name } }]
      }))
    const oldest = (tasks: typeof local) => tasks.sort((a, b) => a.createdAt - b.createdAt || a.task.taskId.localeCompare(b.task.taskId))
      .slice(0, 30).map(row => row.task)
    const nativeInbox = async (): Promise<ConversationReviews> => ({
      refreshIntervalMs, following: await this.following.state(sessionId, false), total: local.length, error: '', items: oldest(local),
    })
    if (!this.flowable) return nativeInbox()
    try {
      const response = object(await this.api.request('service/query/tasks?size=30&sort=createTime&order=asc', 'POST', {
        tenantId: this.config.tenantId, assignee: 'dh-local-operator',
        processInstanceVariables: [{ name: 'dh_owner_session', value: sessionId, operation: 'equals', type: 'string' }],
      }))
      if (!Array.isArray(response.data) || !Number.isSafeInteger(response.total) || Number(response.total) < 0) {
        throw new FlowableError('FLOWABLE_INVALID_RESPONSE')
      }
      const following = await this.following.state(sessionId)
      const flowable = response.data.map((value) => {
        const task = object(value)
        const createdAt = Date.parse(string(task.createTime))
        if (!Number.isFinite(createdAt)) throw new FlowableError('FLOWABLE_INVALID_RESPONSE')
        return { createdAt, task: { processId: brandString<ProcessId>(string(task.processInstanceId)),
          taskId: brandString<WorkItemId>(string(task.id)), name: string(task.name) } }
      })
      return { refreshIntervalMs, following, total: Number(response.total) + local.length,
        error: '', items: oldest([...local, ...flowable]) }
    } catch (error) {
      if (!(error instanceof FlowableError)) throw error
      if (this.native) {
        const inbox = await nativeInbox()
        if (local.length || inbox.following.length) return inbox
      }
      return { refreshIntervalMs, following: [], total: 0, items: [], error: error.message }
    }
  }

  private async conversationProcess(sessionId: SessionId, id: ProcessId): Promise<ProcessDetail> {
    await requireLocalConversation(this.ctx, this.ctx.agents.get(sessionId), this.lifetime.signal)
    const process = await this.detail(id)
    if (process.ownerSessionId !== sessionId) throw new Error('WORKFLOW_PROCESS_NOT_OWNED_BY_CONVERSATION')
    return process
  }

  /** Inspect progress only for a run owned by the initiating local conversation.
   * @param sessionId - authenticated UI's local initiating Session.
   * @param id - process opened from that Session's progress card.
   * @returns pinned draft, completed steps, current work, and saved outputs.
   */
  @Remote
  conversationProcessDetail(sessionId: SessionId, id: ProcessId): Promise<ProcessDetail> {
    return this.conversationProcess(sessionId, id)
  }

  /** Keep following an existing conversation-owned run without starting another workflow.
   * @param sessionId - authenticated local initiating Session.
   * @param id - owned process to follow, including a run started before automatic waiting was available.
   * @returns after follow ownership is durable and an idle Agent has been awakened.
   */
  @Remote
  async followFromConversation(sessionId: SessionId, id: ProcessId): Promise<void> {
    const process = await this.conversationProcess(sessionId, id)
    const agent = this.ctx.agents.get(sessionId)
    if (!agent) throw new Error('WORKFLOW_LOCAL_CONVERSATION_REQUIRED')
    await this.following.attach(sessionId, process, this.lifetime.signal)
    this.following.resume(agent)
  }

  /** Dismiss one conversation's reminder while the engine keeps running.
   * @param sessionId - current local initiating Session.
   * @param id - owned process to stop following.
   * @returns after the follow is absent.
   */
  @Remote({ resources: { session: sessionId => sessionId } })
  async unfollowFromConversation(sessionId: SessionId, id: ProcessId): Promise<void> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    await this.conversationProcess(sessionId, id)
    await this.following.detachOne(sessionId, id)
  }

  /** Stop the conversation's run and close its reminder without delivering a cancellation notice.
   * @param sessionId - current local initiating Session.
   * @param id - owned process to stop.
   * @returns the final engine state.
   */
  @Remote({ resources: { session: sessionId => sessionId } })
  async cancelFromConversation(sessionId: SessionId, id: ProcessId): Promise<ProcessDetail> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    await this.conversationProcess(sessionId, id)
    const checkpoint = await this.following.cancelAndDetach(sessionId, id, () => this.stopRun(id))
    return checkpoint ? this.nativeProcess(checkpoint) : this.detail(id)
  }

  /** Open a conversation-owned review using its pinned draft and exact node input.
   * @param sessionId - local initiating Session.
   * @param id - process opened from that Session's review card.
   * @param taskId - exact task selected; completed tasks never select their successor implicitly.
   * @returns process evidence and current input, or null input after the selected task ends.
   */
  @Remote
  async conversationReviewDetail(sessionId: SessionId, id: ProcessId, taskId: WorkItemId): Promise<ConversationReviewDetail> {
    const process = await this.conversationProcess(sessionId, id)
    const item = process.items.find(value => value.id === taskId && value.kind === 'human')
    if (!item) return { process, inputJson: null }
    const draft = parseDraft(process.draftJson), node = draft.nodes.find(value => value.id === item.nodeId)
    if (!node) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
    let input: unknown
    if (isNativeRun(id)) {
      const run = this.nativeRuntime.detail(id)
      const cursor = workflowCursors(run).find(value => value.state === 'waiting' && gateId(value) === taskId)
      const pinned = cursor?.graph.nodes.find(candidate => candidate.id === item.nodeId && candidate.kind === 'human')
      if (!cursor || pinned?.kind !== 'human') return { process, inputJson: null }
      input = nodeInput(cursor, pinned)
    } else {
      input = this.input(draft, node.source, node.field, await this.variables(id))
    }
    return { process, inputJson: JSON.stringify(input ?? null) }
  }

  /** Submit an explicit human decision from the initiating conversation; Agent tools cannot call it.
   * @param sessionId - authenticated UI's local initiating Session.
   * @param id - owned process.
   * @param taskId - exact current task; stale submissions reject.
   * @param approved - true continues, false applies the pinned rejection behavior.
   * @param decision - optional opinion and typed review fields.
   * @returns refreshed process state after the existing operator review operation.
   */
  @Remote
  async reviewFromConversation(sessionId: SessionId, id: ProcessId, taskId: WorkItemId, approved: boolean,
    decision?: HumanReviewDecision): Promise<ProcessDetail> {
    await this.conversationProcess(sessionId, id)
    return this.review(id, taskId, approved, decision)
  }

  /** List this deployment's saved drafts and active publications.
   * @returns durable templates.
   */
  @Remote
  templates(): Promise<WorkflowTemplate[]> {
    return Promise.resolve(this.visibleTemplates())
  }

  /** Save an editable draft without changing its active publication.
   * @param request - draft and expected server revision; zero creates.
   * @returns committed template.
   */
  @Remote
  async saveTemplate(request: SaveTemplateRequest): Promise<WorkflowTemplate> {
    return this.serialCatalog(async () => {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(request.id)) throw new Error('INVALID_WORKFLOW_ID')
      const previous = this.catalog.get(request.id)
      if (previous && previous.tenantId !== this.config.tenantId) throw new Error('WORKFLOW_TEMPLATE_NOT_OWNED')
      this.requireEditableTemplate(previous)
      const draft = parseDraft(request.draftJson)
      if (draft.id !== request.id) throw new Error('WORKFLOW_ID_MISMATCH')
      if (request.expectedRevision !== (previous?.revision ?? 0)) throw new Error('WORKFLOW_REVISION_CONFLICT')
      return this.writeDraft(draft, previous)
    })
  }

  private requireEditableTemplate(template: WorkflowTemplate | undefined): void {
    if (template?.managedPackage) throw new WorkflowPackageError('WORKFLOW_PACKAGE_MANAGED_READONLY')
  }

  private requireTemplateCapacity(): void {
    if (this.listTemplates().length >= this.config.maxTemplates) throw new Error('WORKFLOW_TEMPLATE_LIMIT')
  }

  private async writeDraft(draft: WorkflowDraft, previous?: WorkflowTemplate): Promise<WorkflowTemplate> {
    if (!previous) this.requireTemplateCapacity()
    const record: WorkflowTemplate = { id: draft.id, tenantId: this.config.tenantId, revision: (previous?.revision ?? 0) + 1,
      lastVersion: previous?.lastVersion ?? 0, draftJson: serializeDraft(draft), updatedAt: new Date().toISOString(),
      published: previous?.published ?? null }
    await this.catalog.put(record.id, record)
    return record
  }

  private async preparePublication(draftJson: string, version: number): Promise<WorkflowPublication> {
    const draft = parseDraft(draftJson)
    if (!draft.description.trim()) throw new Error('WORKFLOW_DESCRIPTION_REQUIRED')
    const graph = this.config.engine === 'typescript' ? this.compileNative(draft) : undefined
    if (graph) pinSubworkflows(this.subPluginsHost, draft.id, graph, this.config.maxSubworkflowDepth ?? 3)
    const executionGraphJson = graph && JSON.stringify(graph)
    if (graph && !this.nativeRuntime.healthy) throw new Error('WORKFLOW_RUNTIME_UNAVAILABLE')
    const definitionId = graph && executionGraphJson
      ? 'ts-v' + String(graph.schemaVersion) + ':' + createHash('sha256').update(executionGraphJson).digest('hex') : await this.deploy(draftJson)
    const requiredActions = workflowActionIds(draft)
    const maxSideEffect = requiredActions.some(id => this.actionRegistry.policy(id)?.sideEffect !== 'read') ? 'write' : 'read'
    return { version, definitionId, draftJson,
      publishedAt: new Date().toISOString(), requiredActions, maxSideEffect,
      ...(executionGraphJson === undefined ? {} : { executionGraphJson }) }
  }

  /** Publish a saved revision after graph validation and engine deployment.
   * @param id - saved template identity.
   * @param expectedRevision - revision the operator reviewed.
   * @returns committed publication and pinned engine definition.
   */
  @Remote
  async publishTemplate(id: string, expectedRevision: number): Promise<WorkflowTemplate> {
    return this.serialCatalog(async () => {
      const previous = this.template(id)
      this.requireEditableTemplate(previous)
      if (previous.revision !== expectedRevision) throw new Error('WORKFLOW_REVISION_CONFLICT')
      const published = await this.preparePublication(previous.draftJson, previous.lastVersion + 1)
      const record = { ...previous, revision: previous.revision + 1, lastVersion: published.version, published }
      await this.catalog.put(id, record)
      await this.subPluginsHost.reconcile()
      return record
    })
  }

  /** Withdraw future starts; accepted runs retain their pinned publication.
   * @param id - saved template identity.
   * @param expectedRevision - revision the operator reviewed.
   * @returns committed unpublished template.
   */
  @Remote
  async unpublishTemplate(id: string, expectedRevision: number): Promise<WorkflowTemplate> {
    return this.serialCatalog(async () => {
      const previous = this.template(id)
      this.requireEditableTemplate(previous)
      if (previous.revision !== expectedRevision) throw new Error('WORKFLOW_REVISION_CONFLICT')
      const record = { ...previous, revision: previous.revision + 1, published: null }
      await this.catalog.put(id, record)
      await this.subPluginsHost.reconcile()
      return record
    })
  }

  /** Delete a saved, unpublished workflow after its automation rules have been removed.
   * @param id - saved template identity.
   * @param expectedRevision - revision the operator reviewed.
   * @throws for Agent callers, stale revisions, an active publication, or any associated automation rule.
   */
  @Remote
  async deleteTemplate(id: string, expectedRevision: number): Promise<void> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    const triggers = this.triggerStore
    const remove = () => this.serialCatalog(async () => {
      const previous = this.template(id)
      this.requireEditableTemplate(previous)
      if (previous.revision !== expectedRevision) throw new Error('WORKFLOW_REVISION_CONFLICT')
      if (previous.published) throw new Error('WORKFLOW_DELETE_PUBLISHED_FORBIDDEN')
      if (triggers?.hasWorkflow(id)) throw new Error('WORKFLOW_DELETE_HAS_TRIGGERS')
      const bindings = this.domain?.table('bindings')
      if (!bindings) throw new Error('WORKFLOW_CATALOG_UNAVAILABLE')
      await this.subPluginsHost.remove(id)
      for (const [owner, binding] of bindings.entries()) {
        if (binding.tenantId === previous.tenantId && binding.selection?.id === id) {
          await bindings.put(owner, { ...binding, selection: null, revision: binding.revision + 1 })
        }
      }
      await this.subPluginsHost.reconcile()
      // Keep the template available for retry until cleanup succeeds.
      await this.catalog.delete(id)
    })
    await (triggers ? triggers.serial(remove) : remove())
  }

  private template(id: string): WorkflowTemplate {
    const value = this.catalog.get(id)
    if (!value || value.tenantId !== this.config.tenantId) throw new Error('WORKFLOW_TEMPLATE_NOT_OWNED')
    return value
  }

  /** Start the current published version from the authenticated workbench.
   * @param request - exact version, validated inputs, and delivery key.
   * @returns accepted engine run.
   * @throws when an Agent calls this operator entry instead of the selected-workflow tool.
   */
  @Remote
  async startPublished(request: StartPublishedRequest): Promise<ProcessDetail> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_USE_SELECTED_START_TOOL')
    return this.serialCatalog(() => this.startPublication(request, '', this.lifetime.signal))
  }

  private mountSubworkflow(scope: Context, definition: PublishedWorkflow): void {
    const title = definition.draft.name
    const description = definition.draft.description
    scope.workflowActions.register({
      id: subworkflowActionPrefix + definition.settings.slug,
      category: 'subworkflow', provider: definition.draft.id, title: { zh: title, en: title },
      description: { zh: description, en: description }, sideEffect: this.subPluginsHost.effect(definition),
      replayOnRestart: false, inputSchema: workflowInputsSchema(definition.draft.inputs),
      outputSchema: { type: 'object', properties: { result: {} } },
      availability: () => {
        const available = this.subPluginsHost.view(definition).ready
        return available ? { available } : { available, unavailableReason: 'WORKFLOW_SUBPLUGIN_DEPENDENCIES_UNAVAILABLE' }
      },
      execute() { throw new Error('WORKFLOW_ACTION_REQUIRES_TYPESCRIPT') },
    })
  }

  private workflowToolCatalog(owner: string) {
    const selected = this.selection(owner)
    return this.subPluginsHost.published().flatMap((definition) => {
      const { draft, publication } = definition
      if (selected && (draft.id !== selected.id || publication.version !== selected.version)) return []
      const view = this.subPluginsHost.view(definition)
      return [{ view: { ...view, ready: view.ready && (selected !== null || this.subPluginsHost.canCollaborate(definition)) },
        description: draft.description, inputs: draft.inputs }]
    })
  }

  private async startInConversation(request: StartPublishedRequest, owner: string, signal: AbortSignal,
    direct = false): Promise<ProcessDetail> {
    const run = await this.serialCatalog(() => this.startPublication(request, owner, signal, direct))
    await this.following.attach(owner, run, signal)
    return run
  }

  private async startPublication(request: StartPublishedRequest, owner: string, signal: AbortSignal,
    direct = false): Promise<ProcessDetail> {
    const selected = owner ? this.selection(owner) : null
    if (selected && (selected.id !== request.id || selected.version !== request.version)) throw new Error('WORKFLOW_SELECTION_MISMATCH')
    if (selected && direct) throw new Error('WORKFLOW_CONVERSATION_REQUIRES_SELECTED_WORKFLOW')
    const definition = this.requireEnabledPublication(request.id)
    if (owner && !selected) {
      if (!this.subPluginsHost.canCollaborate(definition)) throw new Error('WORKFLOW_SELECTION_REQUIRED')
      if (direct && definition.settings.exposure !== 'direct-tool') throw new Error('WORKFLOW_SUBPLUGIN_EXPOSURE_CHANGED')
      if (!this.subPluginsHost.view(definition).ready) throw new Error('WORKFLOW_SUBPLUGIN_DEPENDENCIES_UNAVAILABLE')
    }
    const publication = definition.publication
    if (publication.version !== request.version) throw new Error('WORKFLOW_PUBLICATION_NOT_CURRENT')
    if (request.inputJson.length > 131072) throw new Error('WORKFLOW_INPUT_TOO_LARGE')
    const draft = parseDraft(publication.draftJson)
    const inputJson = JSON.stringify(validateInputs(draft.inputs, JSON.parse(request.inputJson) as unknown))
    // The executor derives the delivery key and owner; model arguments cannot supply either.
    const delivery = owner ? createHash('sha256').update(owner + ':' + request.requestId).digest('hex') : request.requestId
    const launch = { requestId: delivery, draftJson: publication.draftJson, inputJson }
    const source = { owner, workflowId: request.id, version: publication.version }
    if (!isNativeDefinitionId(publication.definitionId)) return this.launch(launch, publication.definitionId, source, signal)
    return this.launchNative(launch, source, signal, draft, publishedGraph(draft, publication))
  }

  private requireEnabledPublication(id: string) {
    const definition = this.subPluginsHost.published().find(value => value.settings.workflowId === id)
    if (!definition) throw new Error('WORKFLOW_PUBLICATION_NOT_CURRENT')
    if (!definition.settings.enabled) throw new Error('WORKFLOW_SUBPLUGIN_DISABLED')
    if (this.template(id).managedPackage && !this.subPluginsHost.view(definition).ready) {
      throw new WorkflowPackageError('WORKFLOW_PACKAGE_DEPENDENCIES_MISSING')
    }
    return definition
  }

  private requirePackageOperator(): void {
    if (this.ctx.agents.currentInitiator()) throw new WorkflowPackageError('WORKFLOW_UI_ACTION_REQUIRED')
  }

  private installedPackage(id: string): WorkflowPackageContent {
    const content = this.packageRegistry.get(id)
    if (!content) throw new WorkflowPackageError('WORKFLOW_PACKAGE_NOT_INSTALLED')
    return content
  }

  private packageTemplateId(id: string): string {
    return 'pkg-' + createHash('sha256').update(this.config.tenantId + ':' + id).digest('hex')
  }

  private matchesPackage(template: WorkflowTemplate | undefined, content: WorkflowPackageContent): boolean {
    return template?.tenantId === this.config.tenantId && template.managedPackage?.id === content.id
      && template.managedPackage.packageName === content.packageName
  }

  private packageView(content: WorkflowPackageContent): WorkflowPackageView {
    const managedTemplateId = this.packageTemplateId(content.id)
    const stored = this.catalog.get(managedTemplateId)
    const template = this.matchesPackage(stored, content) ? stored : undefined
    const workflowVersion = template?.published?.version ?? null
    const publishedPackageVersion = workflowVersion === null ? null : template?.managedPackage?.version ?? null
    const policy = template && this.subPluginsHost.packageSettings(template)
    const defaults = template?.managedPackage?.defaults ?? content.defaults
    return { ...content, managedTemplateId, workflowVersion, publishedPackageVersion,
      updateAvailable: publishedPackageVersion !== null && semver.gt(content.version, publishedPackageVersion),
      enabled: workflowVersion !== null && (policy?.enabled ?? false),
      exposureMode: policy ? workflowPackageExposure(policy.exposure) : defaults.exposureMode ?? 'manual',
      allowSubworkflow: policy?.allowSubworkflow ?? defaults.allowSubworkflow ?? false }
  }

  /**
   * List content from installed workflow plugins and their local publication status.
   * @returns the authenticated operator's package catalog.
   */
  @Remote
  workflowPackages(): WorkflowPackageView[] {
    this.requirePackageOperator()
    return this.packageRegistry.list().map(content => this.packageView(content))
  }

  /**
   * Publish the installed version after checking its dependencies and effective policy.
   * @param id - installed workflow package id.
   * @returns the committed local publication status.
   */
  @Remote
  async activateWorkflowPackage(id: string): Promise<WorkflowPackageView> {
    this.requirePackageOperator()
    return this.serialCatalog(async () => {
      const content = this.installedPackage(id)
      if (!content.ready) throw new WorkflowPackageError('WORKFLOW_PACKAGE_DEPENDENCIES_MISSING')
      if (!this.native) throw new WorkflowPackageError('WORKFLOW_PACKAGE_TYPESCRIPT_REQUIRED')
      const key = this.packageTemplateId(content.id)
      const previous = this.catalog.get(key)
      if (previous && !this.matchesPackage(previous, content)) throw new WorkflowPackageError('WORKFLOW_PACKAGE_TEMPLATE_CONFLICT')
      const current = this.packageView(content)
      if (current.enabled && current.publishedPackageVersion === content.version) return current
      if (!previous) this.requireTemplateCapacity()
      const draft = parseDraft(content.draftJson)
      const draftJson = serializeDraft({ ...draft, id: key })
      const published = await this.preparePublication(draftJson, (previous?.lastVersion ?? 0) + 1)
      published.requiredActions = content.dependencies.map(dependency => dependency.actionId)
      const record: WorkflowTemplate = { id: key, tenantId: this.config.tenantId,
        draftJson, published, revision: (previous?.revision ?? 0) + 1, lastVersion: published.version, updatedAt: published.publishedAt,
        managedPackage: { id: content.id, packageName: content.packageName, version: content.version,
          defaults: previous?.managedPackage?.defaults ?? content.defaults } }
      const latest = this.installedPackage(id)
      if (latest.packageName !== content.packageName || latest.version !== content.version || latest.draftJson !== content.draftJson) {
        throw new WorkflowPackageError('WORKFLOW_PACKAGE_CHANGED')
      }
      if (!latest.ready) throw new WorkflowPackageError('WORKFLOW_PACKAGE_DEPENDENCIES_MISSING')
      this.subPluginsHost.assertPackagePolicy(record)
      await this.catalog.put(key, record)
      const policy = this.subPluginsHost.published().find(definition => definition.settings.workflowId === key)?.settings
      if (policy?.enabled === false) {
        await this.subPluginsHost.configure({ workflowId: key, expectedRevision: policy.revision, enabled: true,
          exposure: policy.exposure, allowSubworkflow: policy.allowSubworkflow })
      } else await this.subPluginsHost.reconcile()
      return this.packageView(this.installedPackage(id))
    })
  }

  /**
   * Withdraw the managed publication while retaining its settings and run history.
   * @param id - installed workflow package id.
   * @returns the committed local publication status.
   */
  @Remote
  async deactivateWorkflowPackage(id: string): Promise<WorkflowPackageView> {
    this.requirePackageOperator()
    return this.serialCatalog(async () => {
      const content = this.installedPackage(id)
      const key = this.packageTemplateId(content.id)
      const template = this.catalog.get(key)
      if (template && !this.matchesPackage(template, content)) throw new WorkflowPackageError('WORKFLOW_PACKAGE_TEMPLATE_CONFLICT')
      if (template?.published) {
        await this.catalog.put(key, { ...template, revision: template.revision + 1, updatedAt: new Date().toISOString(), published: null })
        await this.subPluginsHost.reconcile()
      }
      return this.packageView(content)
    })
  }

  /**
   * Persist an independently editable copy of the installed draft.
   * @param id - installed workflow package id.
   * @param title - optional user title. Pass undefined from the generated Client to use the default.
   * @returns an ordinary unpublished template with a new identity.
   */
  @Remote
  async forkWorkflowPackage(id: string, title?: string): Promise<WorkflowTemplate> {
    this.requirePackageOperator()
    return this.serialCatalog(() => {
      const content = this.installedPackage(id)
      const draft = parseDraft(content.draftJson)
      const name = title?.trim() || content.title.slice(0, 247) + '（自定义副本）'
      if (name.length > 256) throw new WorkflowPackageError('WORKFLOW_PACKAGE_INVALID')
      return this.writeDraft({ ...draft, id: randomUUID(), name })
    })
  }

  /**
   * Read the published workflow plugins in the current deployment.
   * @returns settings and current action dependency status.
   */
  @Remote
  subPlugins(): Promise<WorkflowSubPluginView[]> {
    return Promise.resolve(this.subPluginsHost.list())
  }

  /**
   * Set independent policy for one published workflow as the authenticated DH operator.
   * @param request - exact publication identity, policy settings, and observed revision.
   * @returns saved settings with current dependencies.
   */
  @Remote
  configureSubPlugin(request: ConfigureWorkflowSubPluginRequest): Promise<WorkflowSubPluginView> {
    if (this.ctx.agents.currentInitiator()) return Promise.reject(new Error('WORKFLOW_UI_ACTION_REQUIRED'))
    return this.serialCatalog(() => this.subPluginsHost.configure(request))
  }

  /**
   * List the registered action descriptions and their current availability.
   * @returns browser-safe action metadata.
   */
  @Remote
  actions(): Promise<WorkflowActionView[]> {
    return Promise.resolve(this.actionRegistry.list().map(({ inputSchema, outputSchema, ...action }) => ({
      ...action, inputSchemaJson: JSON.stringify(inputSchema), outputSchemaJson: JSON.stringify(outputSchema),
    })))
  }

  private executeNativeNode(node: ExecutableWorkflowNode, input: unknown, execution: WorkflowActionExecution): Promise<unknown> {
    if (node.kind === 'agent') {
      return runAnalysis(this.ctx, randomUUID(), node.instruction, input, execution.signal, node.outputSchemaJson, execution.feedback)
    }
    return this.actionRegistry.execute(node.action, input, { ...execution,
      sideEffect: node.sideEffect ?? 'read', fixedParams: node.paramsJson !== undefined || node.bindingsJson !== undefined })
  }

  /**
   * Test a single native draft node as the authenticated local operator.
   * @param request - selected node and explicitly provided workflow samples.
   * @returns the resolved input and output without creating a workflow run.
   */
  @Remote
  testNode(request: TestWorkflowNodeRequest): Promise<TestWorkflowNodeResult> {
    if (this.ctx.agents.currentInitiator()) return Promise.reject(new Error('WORKFLOW_UI_ACTION_REQUIRED'))
    if (this.config.engine !== 'typescript') return Promise.reject(new Error('WORKFLOW_ACTION_REQUIRES_TYPESCRIPT'))
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.config.analysisTimeoutMs)])
    const task = testWorkflowNode(request, {
      signal,
      actionEffect: id => this.actionRegistry.policy(id)?.sideEffect,
      execute: (node, input, bounded) => this.executeNativeNode(node, input, { signal: bounded }),
    }).finally(() => { this.nodeTests.delete(task) })
    this.nodeTests.add(task)
    return task
  }

  /**
   * Read the configured launch engine; legacy credentials stay on the Host.
   * @returns connection facts.
   */
  @Remote
  async health(): Promise<EngineHealth> {
    if (this.config.engine === 'typescript') {
      const connected = this.native?.healthy === true
      return { engine: 'typescript', connected, webhooksEnabled: !!this.config.enableHttpWebhooks && !!this.ctx.get('webServer'), version: '2', error: connected ? '' : 'WORKFLOW_RUNTIME_UNAVAILABLE',
        refreshIntervalMs: this.config.pollIntervalMs }
    }
    try {
      const engine = await this.api.read('service/management/engine')
      return { connected: true, version: string(engine.version), error: '', refreshIntervalMs: this.config.pollIntervalMs }
    } catch (error) {
      if (!(error instanceof FlowableError)) throw error
      return { connected: false, version: '', error: error.message, refreshIntervalMs: this.config.pollIntervalMs }
    }
  }

  /**
   * List this deployment's newest durable runs.
   * @returns process summaries.
   */
  @Remote
  async list(): Promise<ProcessSummary[]> {
    const local = (this.native?.list() ?? []).map(run => nativeSummary(run, this.triggerStore?.source(run.id)))
    let flowable: ProcessSummary[] = []
    if (this.flowable) {
      try {
        flowable = (await this.api.list(`service/history/historic-process-instances?tenantId=${encode(this.config.tenantId)}&size=30&sort=startTime&order=desc`))
          .filter(row => typeof row.businessKey === 'string' && row.businessKey.startsWith('dh-business:')).map(row => this.summary(row))
      } catch (error) {
        if (!(error instanceof FlowableError) || !this.native) throw error
      }
    }
    return [...local, ...flowable].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).slice(0, 30)
  }

  /**
   * Start a pinned draft in the configured engine; same-key requests share creation.
   * @param request - draft JSON, JSON inputs, and delivery identity.
   * @returns engine-owned run.
   * @throws when an Agent calls this operator entry instead of the selected-workflow tool.
   */
  @Remote
  async start(request: StartProcessRequest): Promise<ProcessDetail> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_USE_SELECTED_START_TOOL')
    if (!/^[A-Za-z0-9-]{1,80}$/.test(request.requestId)) throw new Error('INVALID_START_REQUEST')
    if (this.config.engine === 'typescript') {
      const draft = parseDraft(request.draftJson)
      return this.launchNative({ ...request, draftJson: serializeDraft(draft) },
        { owner: '', workflowId: '', version: 0 }, this.lifetime.signal, draft, this.compileNative(draft))
    }
    const pending = this.starts.get(request.requestId)
    if (pending) return pending
    const operation = this.startProcess(request)
    this.starts.set(request.requestId, operation)
    try { return await operation } finally { this.starts.delete(request.requestId) }
  }

  private async startProcess(request: StartProcessRequest): Promise<ProcessDetail> {
    if (request.inputJson.length > 131072) throw new Error('WORKFLOW_INPUT_TOO_LARGE')
    object(JSON.parse(request.inputJson) as unknown)
    const draftJson = serializeDraft(parseDraft(request.draftJson))
    const existing = await this.api.list(`service/history/historic-process-instances?businessKey=${encode(`dh-business:${request.requestId}`)}&tenantId=${encode(this.config.tenantId)}`)
    if (existing[0]) {
      const detail = await this.detail(brandString<ProcessId>(string(existing[0].id)))
      if (detail.draftJson !== draftJson || detail.inputJson !== request.inputJson || detail.ownerSessionId) throw new Error('WORKFLOW_DELIVERY_CONFLICT')
      return detail
    }
    const definitionId = await this.deploy(draftJson)
    return this.launch({ ...request, draftJson }, definitionId, { owner: '', workflowId: '', version: 0 }, this.lifetime.signal)
  }

  private compileNative(draft: WorkflowDraft) {
    return compileTypescript(draft, { actionSideEffect: id => this.actionRegistry.policy(id)?.sideEffect,
      requireHumanBeforeWrite: this.config.requireHumanBeforeWrite !== false })
  }

  private async launchNative(request: StartProcessRequest, source: { owner: string; workflowId: string; version: number },
    signal: AbortSignal, draft: WorkflowDraft, graph: WorkflowGraph): Promise<ProcessDetail> {
    if (!/^[A-Za-z0-9-]{1,80}$/.test(request.requestId)) throw new Error('INVALID_START_REQUEST')
    if (request.inputJson.length > 131072) throw new Error('WORKFLOW_INPUT_TOO_LARGE')
    const input = object(JSON.parse(request.inputJson) as unknown)
    assertWorkflowDataFields(input)
    const inputJson = JSON.stringify(source.workflowId ? validateInputs(draft.inputs, input) : input)
    const subworkflows = pinSubworkflows(this.subPluginsHost, draft.id, graph, this.config.maxSubworkflowDepth ?? 3)
    const pluginIssue = pluginToolStartIssue(this.actionRegistry, [graph, ...Object.values(subworkflows ?? {}).map(item => item.graph)])
    if (pluginIssue && !this.nativeRuntime.hasRun(nativeWorkflowRunId(this.config.tenantId, request.requestId))) {
      throw new Error(pluginIssue)
    }
    return this.nativeProcess(await this.nativeRuntime.start({ ...request, inputJson, name: draft.name,
      workflowId: source.workflowId, workflowVersion: source.version, ownerSessionId: source.owner,
      graph, subworkflows }, signal))
  }

  private async deploy(draftJson: string): Promise<string> {
    const draft = parseDraft(draftJson)
    const key = processKey(serializeDraft({ ...draft, layout: undefined }))
    const legacy = new Set(this.actionRegistry.legacyIds())
    if (draft.nodes.some(node => node.kind === 'action' && (node.action.startsWith(subworkflowActionPrefix) || node.paramsJson?.trim() || (!legacy.has(node.action)
      && this.actionRegistry.policy(node.action) !== undefined)))) throw new Error('WORKFLOW_ACTION_REQUIRES_TYPESCRIPT')
    const xml = compileBpmn(draft, key, this.config.tenantId)
    const form = new FormData()
    form.set('file', new Blob([xml], { type: 'application/xml' }), `${key}.bpmn20.xml`)
    form.set('tenantId', this.config.tenantId)
    const deployment = object(await this.api.request('service/repository/deployments', 'POST', form))
    const definitions = await this.api.list(`service/repository/process-definitions?deploymentId=${encode(string(deployment.id))}`)
    const definition = definitions[0]
    if (!definition) throw new FlowableError('FLOWABLE_DEFINITION_MISSING')
    return string(definition.id)
  }

  private async launch(
    request: StartProcessRequest, definitionId: string,
    source: { owner: string; workflowId: string; version: number }, signal: AbortSignal,
  ): Promise<ProcessDetail> {
    if (!/^[A-Za-z0-9-]{1,80}$/.test(request.requestId)) throw new Error('INVALID_START_REQUEST')
    const businessKey = `dh-business:${request.requestId}`, draftJson = request.draftJson, draft = parseDraft(draftJson)
    const existing = await this.api.list(`service/history/historic-process-instances?businessKey=${encode(businessKey)}&tenantId=${encode(this.config.tenantId)}`)
    if (existing[0]) {
      const detail = await this.detail(brandString<ProcessId>(string(existing[0].id)))
      if (detail.ownerSessionId !== source.owner || detail.workflowId !== source.workflowId || detail.workflowVersion !== source.version
        || detail.inputJson !== request.inputJson || detail.draftJson !== draftJson) throw new Error('WORKFLOW_DELIVERY_CONFLICT')
      return detail
    }
    signal.throwIfAborted()
    const process = object(await this.api.request('service/runtime/process-instances', 'POST', {
      processDefinitionId: definitionId, businessKey, name: draft.name,
      variables: [variable('dh_draft', draftJson), variable('dh_inputs', request.inputJson),
        variable('dh_owner_session', source.owner), variable('dh_workflow_id', source.workflowId), variable('dh_workflow_version', String(source.version)),
        ...draft.nodes.flatMap((node, index) => node.kind === 'start' ? [variable(resultKey(index), JSON.stringify({ result: JSON.parse(request.inputJson) as unknown }))] : [])],
    }))
    return this.detail(brandString<ProcessId>(string(process.id)))
  }

  /**
   * Read current work and history from the engine.
   * @param id - process belonging to this deployment.
   * @returns pinned draft, current work, and persisted outputs.
   */
  @Remote
  async detail(id: ProcessId): Promise<ProcessDetail> {
    if (isNativeRun(id)) {
      const detail = this.nativeProcess(this.nativeRuntime.detail(id))
      const outputHistory = this.nativeRuntime.outputAudit(id)
      return outputHistory.length ? { ...detail, outputHistory } : detail
    }
    const row = await this.owned(id), vars = await this.variables(id)
    const draftJson = string(vars.get('dh_draft')), inputJson = string(vars.get('dh_inputs')), draft = parseDraft(draftJson)
    const activities = await this.api.list(`service/history/historic-activity-instances?processInstanceId=${encode(id)}&size=512&sort=startTime&order=asc`)
    const items: EngineWorkItem[] = []
    const nodeIndex = (key: unknown): number => draft.nodes.findIndex((_node, index) => activityId(index) === key)
    if (!row.endTime) {
      const [tasks, executions, jobs, failedJobs] = await Promise.all([
        this.api.list(`service/runtime/tasks?processInstanceId=${encode(id)}&size=64`),
        this.api.list(`service/runtime/executions?processInstanceId=${encode(id)}&size=128`),
        this.api.list(`external-job-api/jobs?processInstanceId=${encode(id)}&size=64`),
        this.api.list(`service/management/deadletter-jobs?processInstanceId=${encode(id)}&size=64`),
      ])
      for (const task of tasks) {
        const node = draft.nodes[nodeIndex(task.taskDefinitionKey)]
        if (node?.kind === 'human') items.push({ id: brandString<WorkItemId>(string(task.id)), nodeId: node.id,
          name: node.name, kind: 'human', status: 'waiting', error: '' })
      }
      for (const execution of executions) {
        const node = draft.nodes[nodeIndex(execution.activityId)]
        if (node?.kind === 'wait') items.push({ id: brandString<WorkItemId>(string(execution.id)), nodeId: node.id,
          name: node.name, kind: 'wait', status: 'waiting', error: '' })
      }
      for (const job of [...jobs, ...failedJobs]) {
        const execution = executions.find(item => item.id === job.executionId)
        const index = nodeIndex(job.elementId ?? execution?.activityId), node = draft.nodes[index]
        if (!node || !['action', 'agent', 'condition'].includes(node.kind)) continue
        const unavailable = node.kind === 'action' && !this.actionRegistry.legacyIds().includes(node.action)
        const error = optionalString(vars.get(`dh_error_${index}`)) || optionalString(job.exceptionMessage)
        items.push({ id: brandString<WorkItemId>(string(job.id)), nodeId: node.id, name: node.name,
          kind: node.kind as 'action' | 'agent' | 'condition',
          status: error ? 'failed' : unavailable ? 'unavailable' : job.lockOwner ? 'executing' : 'waiting',
          error: error || (unavailable ? 'CONNECTOR_NOT_CONFIGURED' : '') })
      }
    }
    return { ...this.summary(row), draftJson, inputJson, items,
      source: optionalString(vars.get('dh_owner_session')) ? 'conversation' : 'workbench',
      ownerSessionId: optionalString(vars.get('dh_owner_session')), workflowId: optionalString(vars.get('dh_workflow_id')), workflowVersion: Number(vars.get('dh_workflow_version') ?? 0),
      completed: [...new Set(activities.filter(item => item.endTime && nodeIndex(item.activityId) >= 0)
        .flatMap((item) => { const node = draft.nodes[nodeIndex(item.activityId)]; return node ? [node.id] : [] }))],
      results: draft.nodes.flatMap((node, index) => {
        const value = vars.get(resultKey(index))
        return typeof value === 'string' ? [{ nodeId: node.id, json: value }] : []
      }),
    }
  }

  /**
   * Apply a decision to one current human task.
   * @param id - owning process.
   * @param taskId - open task identity.
   * @param approved - explicit local-operator decision.
   * @param decision - optional opinion and typed review fields.
   * @returns refreshed state.
   */
  @Remote
  async review(id: ProcessId, taskId: WorkItemId, approved: boolean, decision?: HumanReviewDecision): Promise<ProcessDetail> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    if (typeof approved !== 'boolean') throw new Error('WORKFLOW_REVIEW_DECISION_REQUIRED')
    if (decision !== undefined) assertWorkflowDataFields(decision.fields)
    if (isNativeRun(id)) return this.nativeProcess(await this.nativeRuntime.completeGate(id, taskId, 'human', approved, undefined, decision))
    if (this.reviews.has(id)) throw new Error('WORKFLOW_REVIEW_BUSY')
    this.reviews.add(id)
    try { return await this.reviewCurrent(id, taskId, approved) } finally { this.reviews.delete(id) }
  }

  private async reviewCurrent(id: ProcessId, taskId: WorkItemId, approved: boolean): Promise<ProcessDetail> {
    const run = await this.detail(id)
    if (!run.items.some(item => item.id === taskId && item.kind === 'human')) throw new Error('CURRENT_HUMAN_TASK_REQUIRED')
    if (!approved) return this.cancel(id)
    const draft = parseDraft(run.draftJson), item = run.items.find(value => value.id === taskId)
    const index = draft.nodes.findIndex(node => node.id === item?.nodeId), node = draft.nodes[index]
    if (!node) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
    const input = this.input(draft, node.source, node.field, await this.variables(id))
    await this.api.request(`service/runtime/tasks/${encode(taskId)}`, 'POST', { action: 'complete',
      variables: [variable(`dh_review_${taskId}`, 'approved by authenticated DH local operator'),
        variable(resultKey(index), JSON.stringify({ result: input ?? null, approved: true }))] })
    return this.detail(id)
  }

  /**
   * Deliver an operator-confirmed event to a current receive task.
   * @param id - owning process.
   * @param executionId - current receive execution.
   * @returns refreshed state.
   */
  @Remote
  async arrive(id: ProcessId, executionId: WorkItemId): Promise<ProcessDetail> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    if (isNativeRun(id)) return this.nativeProcess(await this.nativeRuntime.completeGate(id, executionId, 'wait', true))
    const run = await this.detail(id)
    if (!run.items.some(item => item.id === executionId && item.kind === 'wait')) throw new Error('CURRENT_WAIT_REQUIRED')
    const draft = parseDraft(run.draftJson), item = run.items.find(value => value.id === executionId)
    const index = draft.nodes.findIndex(node => node.id === item?.nodeId), node = draft.nodes[index]
    if (!node) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
    const input = this.input(draft, node.source, node.field, await this.variables(id))
    await this.api.request(`service/runtime/executions/${encode(executionId)}`, 'PUT', { action: 'trigger',
      variables: [variable(`dh_arrival_${executionId}`, 'confirmed by authenticated DH local operator'),
        variable(resultKey(index), JSON.stringify({ result: input ?? null, arrived: true }))] })
    return this.detail(id)
  }

  /**
   * Retry the exact failed native step as the authenticated DH operator.
   * @param id - owned process.
   * @param receipt - failed-step receipt shown in the UI.
   * @param options - explicit confirmation for an uncertain external write.
   * @returns the requeued process.
   */
  @Remote
  async retryStep(id: ProcessId, receipt: WorkItemId, options: RetryWorkflowStepOptions): Promise<ProcessDetail> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    if (!isNativeRun(id)) throw new Error('WORKFLOW_NATIVE_RETRY_REQUIRED')
    const run = this.nativeProcess(await this.nativeRuntime.retryStep(id, receipt, options.confirmUncertain === true))
    if (run.ownerSessionId) {
      const root = this.rootForFollow(run)
      await this.following.attach(root.ownerSessionId, root, this.lifetime.signal, true)
      const owner = this.ctx.agents.get(brandString<SessionId>(run.ownerSessionId))
      if (owner) this.following.resume(owner, true)
    }
    return run
  }

  /**
   * Retry a failed step owned by this local conversation.
   * @param sessionId - current local conversation.
   * @param id - exact process owned by that conversation.
   * @param receipt - failed-step receipt shown in the UI.
   * @param options - explicit confirmation for an uncertain external write.
   * @returns the requeued process.
   */
  @Remote
  async retryFromConversation(sessionId: SessionId, id: ProcessId, receipt: WorkItemId,
    options: RetryWorkflowStepOptions): Promise<ProcessDetail> {
    if (this.ctx.agents.currentInitiator()) throw new Error('WORKFLOW_UI_ACTION_REQUIRED')
    await this.conversationProcess(sessionId, id)
    return this.retryStep(id, receipt, options)
  }

  private rootForFollow(run: ProcessDetail): ProcessDetail {
    let current = run
    const seen = new Set([run.id])
    while (current.parentRunId) {
      if (seen.has(current.parentRunId)) throw new Error('WORKFLOW_SUBWORKFLOW_LINK_INVALID')
      const parent = this.nativeProcess(this.nativeRuntime.detail(current.parentRunId))
      if (parent.ownerSessionId !== run.ownerSessionId) throw new Error('WORKFLOW_PROCESS_NOT_OWNED_BY_CONVERSATION')
      seen.add(parent.id)
      current = parent
    }
    return current
  }

  /**
   * Cancel an owned run and drain its current analysis.
   * @param id - process identity.
   * @returns final engine history.
   */
  @Remote
  async cancel(id: ProcessId): Promise<ProcessDetail> {
    const checkpoint = await this.stopRun(id)
    if (!checkpoint) return this.detail(id)
    const run = this.nativeProcess(checkpoint)
    const owner = run.ownerSessionId ? this.ctx.agents.get(brandString<SessionId>(run.ownerSessionId)) : undefined
    if (owner) this.following.resume(owner)
    return run
  }

  private async stopRun(id: ProcessId): Promise<WorkflowCheckpoint | undefined> {
    if (isNativeRun(id)) return this.nativeRuntime.cancel(id)
    const row = await this.owned(id)
    if (!row.endTime) {
      const active = this.active.get(id)
      active?.controller.abort()
      await active?.done
      await this.api.request(`service/runtime/process-instances/${encode(id)}?deleteReason=DH_LOCAL_OPERATOR_CANCELED`, 'DELETE')
    }
    return undefined
  }

  private async owned(id: string): Promise<Record<string, unknown>> {
    const row = await this.api.read(`service/history/historic-process-instances/${encode(id)}`)
    if (row.tenantId !== this.config.tenantId || typeof row.businessKey !== 'string' || !row.businessKey.startsWith('dh-business:')) {
      throw new Error('WORKFLOW_PROCESS_NOT_OWNED')
    }
    return row
  }
  private summary(row: Record<string, unknown>): ProcessSummary {
    return { id: brandString<ProcessId>(string(row.id)), name: optionalString(row.name),
      status: row.endTime ? row.deleteReason ? 'canceled' : 'completed' : 'running',
      startedAt: string(row.startTime), endedAt: optionalString(row.endTime) }
  }
  private async variables(id: string): Promise<Map<string, unknown>> {
    const rows = await this.api.list(`service/history/historic-variable-instances?processInstanceId=${encode(id)}&size=1024`)
    return new Map(rows.map((row) => { const v = object(row.variable); return [string(v.name), v.value] }))
  }

  private async work(): Promise<void> {
    while (!this.stopping()) {
      try {
        for (const topic of [...this.actionRegistry.legacyIds(), 'condition', 'agent']) {
          const acquired: unknown = await this.api.request('external-job-api/acquire/jobs', 'POST', {
            topic: `dh.business.${this.config.tenantId}.${topic}`, workerId: this.workerId, numberOfTasks: 1, scopeType: 'bpmn',
            lockDuration: `PT${this.config.lockDurationMs / 1000}S`,
          })
          if (!Array.isArray(acquired)) throw new FlowableError('FLOWABLE_INVALID_RESPONSE')
          for (const value of acquired) {
            const job = object(value), id = string(job.processInstanceId), controller = new AbortController()
            const done = this.executeJob(job, controller.signal)
            this.active.set(id, { controller, done })
            try { await done } finally { this.active.delete(id) }
          }
        }
      } catch (error) {
        if (this.stopping()) return
        if (!(error instanceof FlowableError)) this.ctx.logger.warn('Business workflow worker: %s', error instanceof Error ? error.message : 'job failed')
      }
      try { await delay(this.config.pollIntervalMs, undefined, { signal: this.lifetime.signal }) } catch { return }
    }
  }

  private stopping(): boolean { return this.lifetime.signal.aborted }

  private async executeJob(job: Record<string, unknown>, cancel: AbortSignal): Promise<void> {
    const processId = string(job.processInstanceId), jobId = string(job.id)
    let index = -1
    try {
      await this.owned(processId)
      const vars = await this.variables(processId), draft = parseDraft(string(vars.get('dh_draft')))
      const execution = await this.api.read(`service/runtime/executions/${encode(string(job.executionId))}`)
      index = draft.nodes.findIndex((_node, i) => activityId(i) === execution.activityId)
      const node = draft.nodes[index]
      if (!node) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
      if (vars.has(`dh_attempt_${index}`)) throw new Error('PREVIOUS_ATTEMPT_UNCERTAIN_REQUIRES_OPERATOR')
      const input = this.input(draft, node.source, node.field, vars)
      if (input === undefined && (node.kind !== 'condition' || node.operator !== 'exists')) throw new Error('WORKFLOW_INPUT_NOT_AVAILABLE')
      const signal = AbortSignal.any([cancel, this.lifetime.signal, AbortSignal.timeout(this.config.analysisTimeoutMs)])
      const variables: ReturnType<typeof variable>[] = []
      let output: unknown
      if (node.kind === 'agent' || (node.kind === 'action' && node.action === 'wecom.todos.list')) {
        const sessionId = randomUUID()
        await this.api.request(`service/runtime/process-instances/${encode(processId)}/variables`, 'PUT', [variable(`dh_attempt_${index}`, sessionId)])
        output = node.kind === 'agent' ? await runAnalysis(this.ctx, sessionId, node.instruction, input, signal)
          : await this.actionRegistry.execute(node.action, input, { signal }, true)
      } else if (node.kind === 'condition') {
        const matches = node.operator === 'exists' ? input !== undefined
          : node.operator === 'eq' ? input === JSON.parse(node.expected) : input !== JSON.parse(node.expected)
        variables.push(variable(`dh_gate_${index}`, matches))
        output = { result: matches }
      } else if (node.kind === 'action') output = await this.actionRegistry.execute(node.action, input, { signal }, true)
      else throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
      signal.throwIfAborted()
      variables.push(variable(resultKey(index), JSON.stringify(output)))
      await this.api.request(`external-job-api/acquire/jobs/${encode(jobId)}/complete`, 'POST', { workerId: this.workerId, variables })
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      const message = error instanceof FlowableError ? error.message
        : error instanceof Error && error.name === 'TimeoutError' ? 'WORKFLOW_STEP_TIMED_OUT'
          : error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'WORKFLOW_STEP_FAILED'
      if (index >= 0) await this.api.request(`service/runtime/process-instances/${encode(processId)}/variables`, 'PUT', [variable(`dh_error_${index}`, message)])
      await this.api.request(`external-job-api/acquire/jobs/${encode(jobId)}/fail`, 'POST', { workerId: this.workerId, retries: 0, errorMessage: message })
    }
  }

  private input(draft: WorkflowDraft, source: string, field: string, vars: Map<string, unknown>): unknown {
    const index = draft.nodes.findIndex(node => node.id === source)
    const raw = source ? vars.get(resultKey(index)) : vars.get('dh_inputs')
    if (typeof raw !== 'string') throw new Error('WORKFLOW_INPUT_NOT_AVAILABLE')
    let value: unknown = JSON.parse(raw)
    if (!field) return value
    for (const segment of field.split('.')) {
      if (['__proto__', 'prototype', 'constructor'].includes(segment)) throw new Error('WORKFLOW_INPUT_FIELD_INVALID')
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, segment)) return undefined
      value = (value as Record<string, unknown>)[segment]
    }
    return value
  }
}
export default BusinessWorkflows
