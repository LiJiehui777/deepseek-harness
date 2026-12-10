# 业务工作流

[English](business-workflow.md) | 中文

[business-workflow 包组](../../packages/business-workflow/README.zh.md)定义浏览器编排的业务流程及其 Flowable 和 TS 执行，与[模型编写的工作流脚本](workflow.zh.md)独立。各引擎持久保存自己的实例状态，DH 分析 Session 持有模型对话记录。[包参考](../../packages/business-workflow/workbench/README.zh.md)定义部署、支持的节点及操作人权限。

## 草稿数据

[`WorkflowDraft` 与 `DraftNode`](../../packages/business-workflow/workbench/src/shared/types.ts)描述无环图。节点编号标识编辑数据，生成的 BPMN 活动编号标识引擎执行。节点包含类型、后续节点、可选的条件失败出口、输入来源、输出字段路径、说明与审核角色描述。条件额外指定相等、不等或存在性检查，以及用于比较的 JSON 标量。`WorkflowInputField` 声明启动字段名、说明、标量类型（`string`、`number` 或 `boolean`）及必填标记；每个草稿最多 16 个字段。交换文档包含 `version: 1` 和 `draft` 对象；缺少 `inputs` 表示没有字段。

草稿可用 `layout` 记录按节点编号索引的有限数值坐标。TS 定义编号取自执行图，Flowable 部署键也排除布局。

TS 节点还支持用 `bindingsJson` 配置动作参数与 DH 分析输入、用 `outputSchemaJson` 校验 DH 结构化输出，以及用 `outputMappingJson` 映射结束节点结果。这些设置随执行图固定。引用语法与试跑示例见[数据配置说明](../../packages/business-workflow/workbench/README.zh.md#data-configuration)。

V3 支持按序判断的条件组、带类型的审批决定、退回重跑、持久化循环和配对并行。已发布的 V2 定义可以按原格式编译和运行。旧 Flowable 编译器会明确报告当前流程使用了仅 V3 支持的控制流。[复杂控制流](../../packages/business-workflow/workbench/README.zh.md#advanced-control-flow)

## 运行时投影

浏览器安全的[运行时类型](../../packages/business-workflow/workbench/src/shared/runtime.ts)通过已认证的 `businessWorkflows` Remote 命名空间投影两种引擎的状态。

| 类型 | 字段与语义 |
|---|---|
| `ProcessId`、`WorkItemId` | 不透明的品牌化引擎编号；任务编号本身不授予权限。 |
| `StartProcessRequest` | `requestId` 标识启动请求，`draftJson` 固定版本，`inputJson` 提供 JSON 对象。 |
| `WorkflowTemplate` | 服务端持有的 `id`、`tenantId`、`revision`、`lastVersion`、可编辑 `draftJson`、`updatedAt`，以及可为空的当前 `published` 快照。 |
| `WorkflowPublication` | 单调递增的 `version`、确切引擎 `definitionId`、固定 `draftJson` 及 `publishedAt`。  新发布版本还固定动作依赖、读写属性及 TS 执行图。 |
| `SaveTemplateRequest` | `id`、`expectedRevision`（零表示新建）及可编辑 `draftJson`；冲突会拒绝。 |
| `TestWorkflowNodeRequest` | 完整或编排中的草稿、试跑节点编号，以及可选的启动参数与上游输出样本 JSON。 |
| `TestWorkflowNodeResult` | 试跑节点编号，以及有大小限制的实际输入和输出 JSON。仅供本机操作人使用。 |
| `StartPublishedRequest` | 模板 `id`、当前 `version`、投递 `requestId` 及 `inputJson`；只接受声明的标量输入。 |
| `WorkflowChoice` | 已发布的 `id`、固定 `version` 及显示名称 `name`；选择器不增加连接器权限。 |
| `ConversationWorkflowState` | 会话编号、绑定 `revision`、可为空的 `selection`、当前发布的 `choices`、`selectedAvailable` 及 Agent 的 `busy` 状态。 |
| `SelectConversationWorkflowRequest` | 预期的绑定版本及可为空的编号／版本选择；null 表示返回普通聊天。 |
| `ConversationReviewTask` | 准确的实例及任务编号与任务名称，限于发起会话。 |
| `ConversationReviews` | 最早的 30 项当前人工任务、完整待审数量、已关联的 `following` 实例、刷新间隔及引擎错误；不依赖当前绑定。 |
| `ConversationFollow` | 所属实例编号与名称、当前步骤及 running/human/wait/settling/blocked 阶段；从引擎投影，不通过模型轮询。 |
| `WorkbenchChangeFrame` | 本机操作人可订阅的合并通知，含顺序号、变更范围、具体实例 ID 或通配符。 |
| `HumanReviewDecision` | 提交给指定审批收据的可选意见和带类型的表单字段。 |
| `ConversationReviewDetail` | 实例保存的依据及人工节点准确的 `inputJson`；输入为 null 表示选定任务已结束。 |
| `WorkflowActionView` | 当前动作编号、来源、双语名称、可用性及读写属性。输入和输出 Schema 以 JSON 字符串传递。 |
| `RetryWorkflowStepOptions` | 本机操作人核对外部写入后的确认。失败步骤的回执单独传递。 |
| `WorkflowSubPluginView` | 已发布版本的启停状态、调用方式、嵌套开关、设置版本、最大副作用及当前动作依赖状态。 |
| `ConfigureWorkflowSubPluginRequest` | 本机操作人的设置更新，包含工作流编号和预期设置版本。 |
| `SaveWorkflowTriggerRequest` | 本机操作人的定时或签名 Webhook 配置，包含设置版本，按需填写凭证引用。 |
| `WorkflowTriggerView` | 触发规则、下次运行时间、最近触发与实例编号、错误码、回调路径和凭证状态。 |
| `EngineHealth` | `connected`、`version`、`error` 、可选的引擎类型及 Host 选定的浏览器刷新间隔。 |
| `ProcessSummary` | 实例编号、名称、`running`／`completed`／`canceled` 状态、开始及结束时间。列表返回本部署最新的 30 条实例。TS 实例同时返回启动来源与待审状态。 |
| `ProcessDetail` | 摘要加提交的草稿与输入 JSON、当前任务、已完成节点编号、各节点已保存的输出 JSON，以及 `ownerSessionId`、`workflowId` 和 `workflowVersion`。嵌套运行还可能包含父或子实例编号。 原生实例还可显示历史轮次和循环单项输出。 |
| `EngineWorkItem` | 引擎编号、编辑节点编号、名称、类型、等待／执行／不可用／失败状态及不含凭证的错误码。 失败的原生节点可带 `retryable`，写入结果未确认时带 `uncertainStep`。 并行工作项携带分支标识。V3 的当前审批可返回表单和退回规则。 |

审核和等待方法必须引用本部署实例中对应类型的当前任务，不存在完成任意节点的操作。持久实例与编辑器变更及浏览器预览相互独立。[执行决策](../../.agents/notes/implemented/feature/2026-11-02-flowable-business-execution.zh.md)解释引擎状态归属与分析限制。

原生模式的工作台订阅目录、动作、子插件、触发器和实例的变更。会话流限定于已认证的本机会话，首帧包含当前待办。原生变更在 50 毫秒窗口内合并。已打开的详情只更新受影响的实例。Flowable 继续按兼容刷新间隔查询。

## Host 动作注册表

工作台持有 `ctx.workflowActions`。Host 插件在自己的 Cordis 作用域内调用 `register(definition)`，也可调用返回的注销函数提前撤下动作。定义包含动作编号、双语文案、输入输出 Schema、可用性、读写属性和执行函数。`get(id)` 和 `list()` 提供动作描述。`execute(id, input, execution)` 校验参数与结果、检查固定的读写属性，并在动作注销时取消在途调用。接入飞书动作可沿用企微的方式，通过 `ctx.cliAccounts` 运行连接器注册的固定命令。

## Host 内容插件注册表

内容插件注入 `workflowPackages`，调用 `ctx.workflowPackages.register` 时提供包标识、语义化版本和草稿，可附带依赖提示与默认暴露方式。注册在调用方的 Cordis 作用域内有效。`get` 和 `list` 分别报告缺失动作和已注册但不可用的动作。仅所有者可用的 `businessWorkflows` 接口通过 `WorkflowPackageView` 展示启用状态、版本和嵌套策略。`WorkflowTemplate` 的可选 `managedPackage` 字段用于保护插件托管定义，普通模板沿用原有格式。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbusinessworkflows--businessworkflows"></a>

### `ctx.businessWorkflows` — `BusinessWorkflows`

Route each authorized request to the engine that owns its publication or instance.

```ts cordis-catalog
/**
 * List the automation rules owned by this local operator.
 * @returns saved rules and their most recent delivery status.
 */
@Remote triggers(): Promise<WorkflowTriggerView[]>

/**
 * Apply trigger settings at the operator's current revision.
 * @param request - owner-supplied workflow configuration.
 * @returns the saved rule and its status.
 */
@Remote async saveTrigger(request: SaveWorkflowTriggerRequest): Promise<WorkflowTriggerView>

/**
 * Remove a trigger while retaining accepted instances.
 * @param id - selected trigger.
 * @param expectedRevision - revision the operator reviewed.
 */
@Remote async deleteTrigger(id: string, expectedRevision: number): Promise<void>

/**
 * Launch a trigger with its fixed operator-supplied inputs.
 * @param id - enabled trigger.
 * @returns the newly accepted workbench instance.
 */
@Remote async runTriggerNow(id: string): Promise<ProcessDetail>

/** Read a local conversation's workflow binding and current published choices.
 * @param sessionId - trusted authenticated UI's target Session.
 * @returns committed binding, available versions, and current Agent activity.
 */
@Remote async conversationWorkflow(sessionId: SessionId): Promise<ConversationWorkflowState>

/** Bind one exact published workflow, or return to ordinary chat without canceling accepted runs.
 * @param sessionId - local conversation to configure.
 * @param request - expected binding revision and explicit user selection.
 * @returns state after durable commit; active turns reject changes.
 * @throws when called from an Agent initiator rather than the authenticated UI.
 */
@Remote async selectConversationWorkflow(sessionId: SessionId, request: SelectConversationWorkflowRequest): Promise<ConversationWorkflowState>

/**
 * Watch changes to the local operator's catalog and native runs.
 * @param signal - remote observation lifetime.
 * @returns an initial invalidation and coalesced changes for the affected workbench slices.
 */
@Remote({ mode: 'stream' }) async *watchWorkbench(signal: AbortSignal): AsyncIterable<WorkbenchChangeFrame>

/**
 * Follow pending reviews and owned runs of one local conversation.
 * @param sessionId - initiating local Session.
 * @param signal - remote observation lifetime.
 * @returns the initial inbox and refreshed snapshots when its owned evidence changes.
 */
@Remote({ mode: 'stream' }) async *watchConversationReviews(sessionId: SessionId, signal: AbortSignal): AsyncIterable<ConversationReviews>

/** Read current local-operator reviews started by this conversation, including earlier bindings.
 * @param sessionId - authenticated UI's local initiating Session.
 * @returns oldest 30 tasks, total count, and deployment polling interval; engine outages retain retry facts.
 */
@Remote async conversationReviews(sessionId: SessionId): Promise<ConversationReviews>

/** Inspect progress only for a run owned by the initiating local conversation.
 * @param sessionId - authenticated UI's local initiating Session.
 * @param id - process opened from that Session's progress card.
 * @returns pinned draft, completed steps, current work, and saved outputs.
 */
@Remote conversationProcessDetail(sessionId: SessionId, id: ProcessId): Promise<ProcessDetail>

/** Keep following an existing conversation-owned run without starting another workflow.
 * @param sessionId - authenticated local initiating Session.
 * @param id - owned process to follow, including a run started before automatic waiting was available.
 * @returns after follow ownership is durable and an idle Agent has been awakened.
 */
@Remote async followFromConversation(sessionId: SessionId, id: ProcessId): Promise<void>

/** Dismiss one conversation's reminder while the engine keeps running.
 * @param sessionId - current local initiating Session.
 * @param id - owned process to stop following.
 * @returns after the follow is absent.
 */
@Remote({ resources: { session: sessionId => sessionId } }) async unfollowFromConversation(sessionId: SessionId, id: ProcessId): Promise<void>

/** Stop the conversation's run and close its reminder without delivering a cancellation notice.
 * @param sessionId - current local initiating Session.
 * @param id - owned process to stop.
 * @returns the final engine state.
 */
@Remote({ resources: { session: sessionId => sessionId } }) async cancelFromConversation(sessionId: SessionId, id: ProcessId): Promise<ProcessDetail>

/** Open a conversation-owned review using its pinned draft and exact node input.
 * @param sessionId - local initiating Session.
 * @param id - process opened from that Session's review card.
 * @param taskId - exact task selected; completed tasks never select their successor implicitly.
 * @returns process evidence and current input, or null input after the selected task ends.
 */
@Remote async conversationReviewDetail(sessionId: SessionId, id: ProcessId, taskId: WorkItemId): Promise<ConversationReviewDetail>

/** Submit an explicit human decision from the initiating conversation; Agent tools cannot call it.
 * @param sessionId - authenticated UI's local initiating Session.
 * @param id - owned process.
 * @param taskId - exact current task; stale submissions reject.
 * @param approved - true continues, false applies the pinned rejection behavior.
 * @param decision - optional opinion and typed review fields.
 * @returns refreshed process state after the existing operator review operation.
 */
@Remote async reviewFromConversation(sessionId: SessionId, id: ProcessId, taskId: WorkItemId, approved: boolean, decision?: HumanReviewDecision): Promise<ProcessDetail>

/** List this deployment's saved drafts and active publications.
 * @returns durable templates.
 */
@Remote templates(): Promise<WorkflowTemplate[]>

/** Save an editable draft without changing its active publication.
 * @param request - draft and expected server revision; zero creates.
 * @returns committed template.
 */
@Remote async saveTemplate(request: SaveTemplateRequest): Promise<WorkflowTemplate>

/** Publish a saved revision after graph validation and engine deployment.
 * @param id - saved template identity.
 * @param expectedRevision - revision the operator reviewed.
 * @returns committed publication and pinned engine definition.
 */
@Remote async publishTemplate(id: string, expectedRevision: number): Promise<WorkflowTemplate>

/** Withdraw future starts; accepted runs retain their pinned publication.
 * @param id - saved template identity.
 * @param expectedRevision - revision the operator reviewed.
 * @returns committed unpublished template.
 */
@Remote async unpublishTemplate(id: string, expectedRevision: number): Promise<WorkflowTemplate>

/** Delete a saved, unpublished workflow after its automation rules have been removed.
 * @param id - saved template identity.
 * @param expectedRevision - revision the operator reviewed.
 * @throws for Agent callers, stale revisions, an active publication, or any associated automation rule.
 */
@Remote async deleteTemplate(id: string, expectedRevision: number): Promise<void>

/** Start the current published version from the authenticated workbench.
 * @param request - exact version, validated inputs, and delivery key.
 * @returns accepted engine run.
 * @throws when an Agent calls this operator entry instead of the selected-workflow tool.
 */
@Remote async startPublished(request: StartPublishedRequest): Promise<ProcessDetail>

/**
 * List content from installed workflow plugins and their local publication status.
 * @returns the authenticated operator's package catalog.
 */
@Remote workflowPackages(): WorkflowPackageView[]

/**
 * Publish the installed version after checking its dependencies and effective policy.
 * @param id - installed workflow package id.
 * @returns the committed local publication status.
 */
@Remote async activateWorkflowPackage(id: string): Promise<WorkflowPackageView>

/**
 * Withdraw the managed publication while retaining its settings and run history.
 * @param id - installed workflow package id.
 * @returns the committed local publication status.
 */
@Remote async deactivateWorkflowPackage(id: string): Promise<WorkflowPackageView>

/**
 * Persist an independently editable copy of the installed draft.
 * @param id - installed workflow package id.
 * @param title - optional user title. Pass undefined from the generated Client to use the default.
 * @returns an ordinary unpublished template with a new identity.
 */
@Remote async forkWorkflowPackage(id: string, title?: string): Promise<WorkflowTemplate>

/**
 * Read the published workflow plugins in the current deployment.
 * @returns settings and current action dependency status.
 */
@Remote subPlugins(): Promise<WorkflowSubPluginView[]>

/**
 * Set independent policy for one published workflow as the authenticated DH operator.
 * @param request - exact publication identity, policy settings, and observed revision.
 * @returns saved settings with current dependencies.
 */
@Remote configureSubPlugin(request: ConfigureWorkflowSubPluginRequest): Promise<WorkflowSubPluginView>

/**
 * List the registered action descriptions and their current availability.
 * @returns browser-safe action metadata.
 */
@Remote actions(): Promise<WorkflowActionView[]>

/**
 * Test a single native draft node as the authenticated local operator.
 * @param request - selected node and explicitly provided workflow samples.
 * @returns the resolved input and output without creating a workflow run.
 */
@Remote testNode(request: TestWorkflowNodeRequest): Promise<TestWorkflowNodeResult>

/**
 * Read the configured launch engine; legacy credentials stay on the Host.
 * @returns connection facts.
 */
@Remote async health(): Promise<EngineHealth>

/**
 * List this deployment's newest durable runs.
 * @returns process summaries.
 */
@Remote async list(): Promise<ProcessSummary[]>

/**
 * Start a pinned draft in the configured engine; same-key requests share creation.
 * @param request - draft JSON, JSON inputs, and delivery identity.
 * @returns engine-owned run.
 * @throws when an Agent calls this operator entry instead of the selected-workflow tool.
 */
@Remote async start(request: StartProcessRequest): Promise<ProcessDetail>

/**
 * Read current work and history from the engine.
 * @param id - process belonging to this deployment.
 * @returns pinned draft, current work, and persisted outputs.
 */
@Remote async detail(id: ProcessId): Promise<ProcessDetail>

/**
 * Apply a decision to one current human task.
 * @param id - owning process.
 * @param taskId - open task identity.
 * @param approved - explicit local-operator decision.
 * @param decision - optional opinion and typed review fields.
 * @returns refreshed state.
 */
@Remote async review(id: ProcessId, taskId: WorkItemId, approved: boolean, decision?: HumanReviewDecision): Promise<ProcessDetail>

/**
 * Deliver an operator-confirmed event to a current receive task.
 * @param id - owning process.
 * @param executionId - current receive execution.
 * @returns refreshed state.
 */
@Remote async arrive(id: ProcessId, executionId: WorkItemId): Promise<ProcessDetail>

/**
 * Retry the exact failed native step as the authenticated DH operator.
 * @param id - owned process.
 * @param receipt - failed-step receipt shown in the UI.
 * @param options - explicit confirmation for an uncertain external write.
 * @returns the requeued process.
 */
@Remote async retryStep(id: ProcessId, receipt: WorkItemId, options: RetryWorkflowStepOptions): Promise<ProcessDetail>

/**
 * Retry a failed step owned by this local conversation.
 * @param sessionId - current local conversation.
 * @param id - exact process owned by that conversation.
 * @param receipt - failed-step receipt shown in the UI.
 * @param options - explicit confirmation for an uncertain external write.
 * @returns the requeued process.
 */
@Remote async retryFromConversation(sessionId: SessionId, id: ProcessId, receipt: WorkItemId, options: RetryWorkflowStepOptions): Promise<ProcessDetail>

/**
 * Cancel an owned run and drain its current analysis.
 * @param id - process identity.
 * @returns final engine history.
 */
@Remote async cancel(id: ProcessId): Promise<ProcessDetail>
```

Types: [SessionId](core.zh.md)

Source: [`packages/business-workflow/workbench/src/index.ts`](../../packages/business-workflow/workbench/src/index.ts)

<a id="workflow-actions-events"></a>

### `workflow-actions/*` events

<a id="workflow-actionschanged--emit"></a>

#### `workflow-actions/changed` — emit

A workflow action entered or left the Host catalog.

```ts cordis-catalog
/**
 * A workflow action entered or left the Host catalog.
 * @mode emit
 */
'workflow-actions/changed'(): void
```

Source: [`packages/business-workflow/workbench/src/host/action-registry.ts`](../../packages/business-workflow/workbench/src/host/action-registry.ts)

<a id="workflow-packages-events"></a>

### `workflow-packages/*` events

<a id="workflow-packageschanged--emit"></a>

#### `workflow-packages/changed` — emit

A workflow package entered or left the catalog.

```ts cordis-catalog
/**
 * A workflow package entered or left the catalog.
 * @mode emit
 */
'workflow-packages/changed'(): void
```

Source: [`packages/business-workflow/workbench/src/host/workflow-package-registry.ts`](../../packages/business-workflow/workbench/src/host/workflow-package-registry.ts)
<!-- END GENERATED cordis-surface -->
