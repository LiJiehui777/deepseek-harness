# Business workflows

English | [中文](business-workflow.zh.md)

The [business-workflow package group](../../packages/business-workflow/README.md) defines browser-authored business processes and their execution in Flowable or TypeScript. This subsystem is separate from [model-authored workflow scripts](workflow.md). The owning engine persists each instance; the DH analysis Session owns its model transcript. The [package reference](../../packages/business-workflow/workbench/README.md) defines deployment, supported nodes, and operator permissions.

## Draft data

[`WorkflowDraft` and `DraftNode`](../../packages/business-workflow/workbench/src/shared/types.ts) describe an acyclic graph. Node ids identify editor data; generated BPMN activity ids identify engine execution. A node names its kind, successor, optional failed-condition successor, input source, output field path, instruction, and review-role description. A condition additionally selects equality, inequality, or existence and a scalar JSON comparison value. `WorkflowInputField` declares a startup field name, description, scalar type (`string`, `number`, or `boolean`), and required flag. A draft has at most 16 fields. The interchange document has `version: 1` and a `draft` object; absent `inputs` means no fields.

Optional draft `layout` holds finite canvas coordinates keyed by node id. Only the execution graph contributes to the TS definition id. Flowable deployment keys omit layout as well.

TS nodes also accept optional `bindingsJson` for action parameters and DH analysis inputs, `outputSchemaJson` for structured DH analysis, and `outputMappingJson` for explicit End results. The native graph pins these fields. See the [data configuration guide](../../packages/business-workflow/workbench/README.md#data-configuration) for reference syntax and trials.

V3 uses ordered condition cases, typed review decisions and return routes, durable loops, and paired parallel blocks. Published V2 definitions continue to compile and run with their original format. The legacy Flowable compiler reports an unsupported control-flow error for fields that require V3. [Advanced control flow](../../packages/business-workflow/workbench/README.md#advanced-control-flow)

## Runtime projections

The browser-safe [runtime types](../../packages/business-workflow/workbench/src/shared/runtime.ts) are projected from both engines through the authenticated `businessWorkflows` Remote namespace.

| Type | Fields and semantics |
|---|---|
| `ProcessId`, `WorkItemId` | Opaque branded engine identities; a work item alone grants no permission. |
| `StartProcessRequest` | `requestId` identifies start delivery; `draftJson` pins the revision and `inputJson` supplies a JSON object. |
| `WorkflowTemplate` | Server-owned `id`, `tenantId`, `revision`, `lastVersion`, editable `draftJson`, `updatedAt`, and nullable active `published` snapshot. |
| `WorkflowPublication` | Monotonic `version`, exact engine `definitionId`, pinned `draftJson`, and `publishedAt`.  New publications also pin action dependencies, read or write effects, and the TS execution graph. |
| `SaveTemplateRequest` | `id`, `expectedRevision` (zero creates), and editable `draftJson`; conflicts reject. |
| `TestWorkflowNodeRequest` | A complete or partial draft, selected node id, and optional sample JSON with startup inputs and ancestor outputs. |
| `TestWorkflowNodeResult` | Selected node id and bounded JSON for its resolved inputs and output. Trials use local operator permissions. |
| `StartPublishedRequest` | Template `id`, current `version`, delivery `requestId`, and `inputJson`; only declared scalar inputs are accepted. |
| `WorkflowChoice` | Published `id`, pinned `version`, and display `name`; selector display grants no extra connector permission. |
| `ConversationWorkflowState` | Session id, binding `revision`, nullable `selection`, current published `choices`, `selectedAvailable`, and Agent `busy` state. |
| `SelectConversationWorkflowRequest` | Expected binding revision and nullable id/version choice; null returns to ordinary chat. |
| `ConversationReviewTask` | Exact process and task ids plus task name, restricted to the initiating conversation. |
| `ConversationReviews` | Oldest 30 current human tasks, full pending count, attached `following` processes, refresh interval, and engine error; independent of the current binding. |
| `ConversationFollow` | Owned process id and name, current step, and running/human/wait/settling/blocked phase; projected from the engine without model polling. |
| `WorkbenchChangeFrame` | Coalesced owner-only invalidation with a sequence, affected resource scopes, and precise or wildcard run ids. |
| `HumanReviewDecision` | Optional comment and typed form values submitted for an exact review receipt. |
| `ConversationReviewDetail` | Pinned process evidence and exact human-node `inputJson`; null input means the selected task has ended. |
| `WorkflowActionView` | Live id, provider, localized labels, availability, read or write effect, and JSON strings for the input and output schemas. |
| `RetryWorkflowStepOptions` | Local operator confirmation of an unconfirmed external write. The failed attempt receipt is supplied separately. |
| `WorkflowSubPluginView` | Publication access policy, nesting permission, settings revision, maximum side effect, and current dependency health. |
| `ConfigureWorkflowSubPluginRequest` | Local operator update against an exact workflow id and expected settings revision. |
| `SaveWorkflowTriggerRequest` | Local operator settings for a schedule or signed webhook, with an expected settings revision and a credential reference when needed. |
| `WorkflowTriggerView` | Configured rule, timing, last delivery and run id, error code, webhook path, and credential readiness. |
| `EngineHealth` | `connected`, `version`, `error`, the optional engine kind, and the Host-selected browser refresh interval. |
| `ProcessSummary` | Instance id, name, `running`/`completed`/`canceled` status, start and end times. The list returns the newest 30 owned runs. Native runs include source and pending-review status. |
| `ProcessDetail` | Summary plus submitted draft and input JSON, current work items, completed node ids, persisted per-node output JSON, `ownerSessionId`, `workflowId`, and `workflowVersion`. Native details can include previous visits and loop-item outputs. Nested instances can show the parent or current child run id. |
| `EngineWorkItem` | Engine id, editor node id, name, kind, waiting/executing/unavailable/failed status, and a non-secret error code. Items inside a parallel block identify their branch. An active V3 approval can expose its form and rework policy. A failed native item can expose `retryable` and an `uncertainStep` flag for unconfirmed writes. |

Review and wait methods require the current item of the corresponding kind in an owned instance. There is no operation for completing an arbitrary node. Persisted instances remain independent of editor changes and browser previews. The [execution decision](../../.agents/notes/implemented/feature/2026-11-02-flowable-business-execution.md) explains engine ownership and analysis restrictions.

In native mode, the workbench subscribes to changes in catalog, actions, subplugins, triggers, and runs. Conversation streams are scoped to an authenticated local session and begin with its current inbox. Native changes are coalesced in a 50 ms window. An open detail reads only the affected run. Flowable instances use a compatibility refresh interval.

## Host action registry

The workbench owns `ctx.workflowActions`. A Host plugin calls `register(definition)` in its Cordis scope and can invoke the returned disposer to withdraw the action before the scope closes. The definition supplies an id, bilingual labels, input and output schemas, availability, a read or write effect, and an execution handler. `get(id)` and `list()` return descriptors. `execute(id, input, execution)` validates the parameters and output, enforces the pinned effect, and cancels the call when its registration is withdrawn. WeCom and Feishu register fixed CLI operations through the shared `ctx.cliAccounts` service.

## Host content registry

A content plugin injects `workflowPackages` and calls `ctx.workflowPackages.register` with its package identity, SemVer, draft, and optional dependency hints and exposure defaults. Registration lasts for the calling Cordis scope. `get` and `list` report missing actions separately from installed actions that are unavailable. The owner-only `businessWorkflows` methods project activation, version, and nesting policy in `WorkflowPackageView`. The optional `managedPackage` field on `WorkflowTemplate` protects plugin-owned definitions while ordinary templates retain their original format.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [SessionId](core.md)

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
