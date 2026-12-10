---
description: "Business workflow editing, durable execution, local review, and restricted DH analysis in the enhanced Web UI."
kind: "package-reference"
---

# @deepseek-ai/dsh-business-workflow-workbench

English | [中文](README.zh.md)

## Summary

Design business workflows inside DH and execute pinned revisions through the native TypeScript engine. Configure nodes and data references, inspect durable instances, handle human tasks, and deliver explicit wait confirmations. DH analysis runs with no tools. MES, SDCC, and EIP actions remain waiting until their connectors are implemented. Save drafts to the server and publish them for DH to discover and start from a conversation. Published versions and engine runs survive reload.

## Table of Contents

- [Use this package](#use-this-package)
- [Stand-alone platform plugin](#stand-alone-platform-plugin)
- [Execution semantics](#execution-semantics)
- [Data configuration and single-node tests](#data-configuration)
- [Automation triggers](#automation-triggers)
- [Advanced control flow](#advanced-control-flow)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

The [ZTT overlay](../../../apps/cli/config/examples/ztt/cordis.yml) starts the enhanced profile with the built-in workbench disabled. Run the enhanced launcher after initializing the profile.

```bash
pnpm run start:enhanced
```

In **Plugins → Plugin catalog**, install and enable `@ztt/dsh-business-workflow` from an index that lists the package. The Workflow entry appears in the sidebar once the plugin is active.

DH routes `business_workflow_runtime` and `business_workflow_triggers` to `business-workflows.sqlite` under the active DH data directory. Keep that directory and the original tenant ID (`dh-business` by default) to access existing TypeScript runs and triggers. For built-in workbench development, apply the [TypeScript overlay](../../../apps/cli/config/examples/ztt-typescript/cordis.yml) after the ZTT overlay. The browser uses the authenticated `businessWorkflows` Remote namespace.

<details>
<summary>Legacy Flowable compatibility</summary>

The [legacy overlay](../../../apps/cli/config/examples/ztt-flowable-legacy/cordis.yml) selects Flowable explicitly. The [Compose file](engine/compose.yml) pins Flowable 8.0.0, binds port 8082 to loopback, and keeps the H2 data in a named volume. Reuse the existing DH home, `tenantId`, Flowable volume, and engine password. See the [start commands](../../../README.md#start-flowable).

Flowable uses `baseUrl`, `username`, `passwordEnv`, `tenantId`, `requestTimeoutMs`, `pollIntervalMs`, `analysisTimeoutMs`, `lockDurationMs`, and `maxTemplates`. The lease must exceed the analysis deadline plus three REST deadlines. Remote engines require HTTPS. The [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-business-workflow-workbench) defines validation. New TypeScript work uses republished versions and updated conversation selections.

</details>

Open **My workflows** to edit a draft or choose a template. The integration check covers data passing, human review, receipt confirmation, and a condition. Select **Run** in the editor and choose a draft or a published version. The form uses the fields declared by that version. For the integration check, set `approved` to Yes or No. The `core.echo` action passes its input without calling an external system.

The WeCom todo review template reads pending todos, passes them to DH for recommendations, and stops at human review. Enable the official WeCom plugin in the active profile and authorize a bot with access to todos. The template reads the first page through the plugin’s CLI and account, with 10 pending items by default. The node validates and projects the CLI output before passing it to the workflow, and it makes no model request. The result retains pagination and truncation facts; this example creates no todos or messages and completes none. Missing connection or permission stops the node with a settings hint.

TS workflows offer `wecom.todos.list`, `wecom.todos.get`, and `wecom.todos.create` in the action selector. Fixed JSON parameters include `{"limit":20,"cursor":"cursor from the previous page"}` for listing, `{"todo_id":"td_example"}` for details, and `{"title":"Review the inspection report"}` for creating a personal todo. Detail and create actions can also receive a bound upstream object. Create verifies the official account's current authorization and creates one personal todo per call. [WeCom CLI todo commands](https://github.com/WecomTeam/wecom-cli/tree/main/skills/wecomcli-todo/references)

TS workflows also provide `feishu.tasks.list`, `feishu.doc.read`, and `feishu.tasks.create` after authorizing the official Feishu plugin. The task list accepts up to 20 items per page and returns `next_cursor`. The document action returns bounded, redacted Markdown. Task creation verifies the current user account and follows the workflow’s local approval gate.

After enabling a managed MCP server in Connectors, its inline callable tools enter the action selector. Disconnecting or disabling the server withdraws those actions. Drafts retain their selected action ids. MCP tools are treated as external writes by default. Deployments can allow exact action ids in `mcpReadOnlyActions` when the server also declares `readOnlyHint`. Interrupted MCP calls require operator intervention. Configure credentials through Connectors.

Installed and enabled profile bundles can supply **Plugin tools** in the action selector. DH checks the bundle and the live global tool registration. Disabling a bundle withdraws its actions and marks dependent publications unavailable. The installation location does not record the download registry. Use `pluginToolTrustedBundles` to limit discovery to exact package names approved for the deployment.

`pluginToolsMode` defaults to `installed-bundles`. Use `explicit` to require `pluginToolInclude`, or `off` to close discovery. Deployments without plugin management use the inclusion list. Include and exclude selectors accept exact tool names, workflow action IDs, and `module:<specifier>`. Use `pluginToolExclude` to hide a tool. Scoped tools, core system tools, and MCP and workflow forwarding entries stay outside this catalog.

Plugin tools use DH’s standalone tool permission checks and default to external writes that require workflow review. Administrators can copy a verified read-only action's exact ID under **Connections and advanced settings** in the node inspector and add it to `pluginToolReadOnlyActions`. Interrupted calls require operator handling. Arrays and objects accept JSON or a whole upstream value. The Host validates the original parameter constraints and marks actions unavailable when it cannot validate their schema. A successful action exposes the tool’s canonical value under `result`.

The separate **WeCom todo risk review (simulated)** template has eight nodes and requires a `scenario` input: `risk` supplies four samples, including overdue and missing-evidence facts; `routine` supplies two ordinary samples. The fixed reference date is 2026-11-03. Its `demo.wecom.todos` action creates labeled fixture data without credentials, connector access, or model calls. A Boolean derived from deadlines and evidence flags controls risk review; model prose does not control routing. Risk review precedes the DH brief, and both routes require final human confirmation. The demo performs no WeCom mutation.

Select a node to edit its name in the header. The action description and required parameters appear first. Expand **Optional parameters** to set additional values. Saved optional values expand when you reopen the node. Examples and defaults appear as hints, and the selector beside each field opens a searchable variable menu with matching types first. Use **Connections and advanced settings** for single-outlet routing, fallback inputs, and JSON source. The variable selector beside AI task instructions adds named reference data for the analysis. The inspector scrolls independently and keeps deletion in its footer. Start and end nodes cannot be deleted. Removed or disconnected sources are highlighted in their variable chips. Correct those references before validating and publishing the draft. Accepted engine instances retain their pinned graph.

Type / in a text field or an empty JSON field to select an available variable at the caret. Press Escape or leave the JSON field to discard a pending search and restore the parameter value. A whole-value chip lets you replace or clear a binding. Text fields can switch a whole binding to text editing. Mixed templates keep their native editor and show removable chips below it. In AI task instructions, a slash selection inserts only the reference field name. The value is resolved separately through the existing analysis input mapping.

Use **Input settings** to describe the workflow and declare up to 16 text, number, or Boolean fields. **Save draft** stores edits. **Save and publish** saves pending edits and validates the graph before creating a published version. Publishing pins the engine definition, required actions, and read or write effects. Every path to a TypeScript write passes a human review by default. Unpublishing prevents future starts while accepted runs continue.

In **My workflows**, select **Delete workflow** and confirm to remove a saved workflow. Unpublish it and remove all associated automation triggers, including disabled ones, before deleting it. Deletion clears its workflow plugin settings and conversation selections. Accepted runs and their history remain available in **Run history**. You can also remove an unsaved workflow you created, imported, or copied. Built-in examples remain available, and deleting a saved copy with an example’s ID restores the original example.

Select Workflow beside the composer permission control to bind the current local conversation to one published version. The menu includes a refresh action; hover over the button for binding guidance. Selection does not start a run; an execution request does. The binding survives refresh and Host restart. The selector reloads on opening and reconnection; stale revisions reject changes. Publications require manual binding by default. Catalog and Dedicated tool access let ordinary chats start an opted-in workflow when the user requests it. Switch to Ordinary chat to remove the binding without canceling accepted runs. Workflow selection requires native-facing workflow tools; PTC-only conversations keep their mode and reject selection.

Manage public access and independent activation from Plugins → Workflow plugins or the workbench list. Turning off a workflow withdraws its dedicated tool and nesting action and prevents new starts. Accepted runs use their pinned definitions. The card reports missing or unauthorized action dependencies.

- Manual binding runs a selected version exclusively with the four standard workflow tools.
- Workflow catalog lets ordinary chats discover and start the workflow alongside file and search tools.
- Dedicated tool also exposes a named `wf_<slug>` with the published input schema. `maxDirectTools` caps the number of dedicated declarations and defaults to eight.

Enable Allow embedding in other workflows to offer the publication as a TS workflow action. Parent admission pins the selected child definitions. A nested node passes fixed parameters, dynamic bindings, or an upstream object matching the child's declared inputs. A mapped End node supplies the child result. When the child has no mapped End output, the parent uses the last system action or DH analysis result, or the last saved result when there are no such steps. Both flows enforce their own required human review before writes. Child reviews belong to the original conversation.

Conversation cards above the composer emphasize the current execution state and exact review task. Running cards show the last completed business step and current checkpoint; result feedback is a later phase, not a prediction of a condition branch. Workflow names remain secondary in the footer, and a simulated-data tag derives from the pinned graph. View progress opens completed and current steps, saved outputs, and expandable instance information, and offers retry for failed TS steps. The initiating conversation must own the run. More actions provides refresh and explicit follow resumption. Use Dismiss reminder from the card or progress dialog to keep the run available in Run history. Pending approvals stay visible. Stop and close ends the selected run and removes its reminder without adding a cancellation reply.

Pending human tasks include runs from earlier workflow bindings. Each task name appears once beside its Open review button. Review details show the pinned node input and expandable upstream evidence. Approval continues the same run. The pinned rejection policy determines whether rejection terminates the run or returns it to an upstream step. The workflow-page entry remains available. Both entries refresh engine state, and a detail already open for a finished task never switches to the next approval. The card shows the oldest 30 pending tasks and their full count; later tasks appear as earlier ones finish. After the conversation history opens and the Host activates the session, the card restores tasks from the engine. Read errors offer a refresh. If a submission is unconfirmed, refresh the exact task before trying to submit again.

Starting from an Agent tool attaches the run to its initiating conversation. The successful start result uses the native conclusion marker to stop further model steps; the existing `agent/turn-stopping` extension keeps that turn pending while the selected engine executes or waits for human input. Waiting makes no model requests. Human approval lets the engine run subsequent nodes; completion, termination, or a blocked step delivers bounded saved evidence into the original Session and resumes its Agent for a final response. The card displays this wait and later execution. Failed TS steps can be retried from the run list or the original conversation’s progress dialog. When a write outcome is uncertain, check the external system and confirm the write had no effect before retrying. DH resumes following the same run and reuses completed steps and approvals. Use Continue with DH to attach an older run explicitly. Stop cancels conversation following; it does not cancel the engine process.

<a id="automation-triggers"></a>

<a id="stand-alone-platform-plugin"></a>
## Stand-alone platform plugin

Build the distribution with Node.js 24.22.3 or later. The command generates the Web factory, Host entry, Typert descriptors and public types under `.local/dist/dsh-business-workflow` by default. Use `--out`, `--version` or `--repo-url` to set release metadata and location.

```bash
pnpm run pack:workflow-plugin
```

The packaged platform runs in enhanced and official DH Web profiles. It is tested with official DH `0.2.3-alpha.3`. Official profiles use their existing atomic JSON storage for workflow checkpoints. Enhanced profiles use their configured SQLite routes and tenant. Enable one workflow platform per profile.

On the official Host, the action selector discovers eligible tools from the public, unscoped native tool registry. It identifies these tools under `host-tools` and treats them as writes until an operator approves an exact read-only ID. Use `pluginToolInclude` in explicit mode to allow exact tool names or action IDs. A nonempty bundle trust list blocks originless tools because that registry carries no package identity. The enhanced Host continues using precise bundle origins. Workflow-specific CLI account and MCP adapters require their corresponding Host capabilities and show unavailable actions when those capabilities are absent.

To repeat the acceptance test, set `DSH_OFFICIAL_WORKSPACE` to an independently built copy of official DH `0.2.3-alpha.3` and run the standalone scenario in the Web test lane. The test builds the exported package, uses the official Web scaffold, and substitutes local connector and model responses.

## Marketplace workflows

Content plugins declare an injection of `workflowPackages` and register a versioned draft with `ctx.workflowPackages.register`. Their Cordis scope owns the registration. The workbench checks all required action IDs against the live action registry and shows unavailable connectors with their installation hints.

In **My workflows**, open an installed workflow to preview its graph or copy it into an independently editable draft. Enable the package to publish it with the TypeScript engine. Apply updates explicitly. The platform keeps a stable managed template ID, and each execution retains the version accepted at start, including when it waits for review. Deactivation withdraws the publication. Unloading the content plugin removes its entry and future starts while preserving its saved publication settings, runs, approvals, and editable copies.

In the editor, select **Export as plugin package** under **More workflow actions**. Enter the package metadata and download the ZIP, or generate the same six files with `pnpm run workflow:pack-plugin draft.json --out /tmp/workflow-plugins`. The index entry uses category `workflow`. Set `versions[0].source.commit` to the actual commit containing the directory before adding the entry to a Git-backed index. The [WeCom triage example](../examples/wf-wecom-triage/workflow.json) includes workflow data, an ESM entry, and a Cordis bundle patch.

## Automation triggers

In **Workflow → Automation triggers**, select an enabled TypeScript publication. Set a fixed interval of at least 60 seconds, a daily or weekly time in an IANA time zone, or a five-field cron rule. The trigger stores fixed inputs, a cooldown, and a concurrency limit. The scheduler skips missed times after Host downtime or sleep. New runs use the current publication. Review automated runs under **My approvals**.

For signed HTTP callbacks, set `enableHttpWebhooks: true` in the workbench Host configuration and restart DH. The Host resolves the configured credential reference. For webhook starts, copy the trigger path from the workbench. For external wait completion, configure a callback credential reference on the wait node, then copy the path from the waiting instance. A wait without an external callback credential can be completed by the local operator.

```http
POST /api/business-workflows/hooks/trigger/<pathToken>
POST /api/business-workflows/hooks/wait/<runId>/<receipt>
```

Send a JSON object with `X-DH-Timestamp` (Unix seconds), `X-DH-Delivery` (1–128 letters, digits, dots, underscores, or hyphens), and `X-DH-Signature` (`sha256=<hex>`). Compute HMAC-SHA256 over the following UTF-8 prefix and the original body bytes. Sign the exact path and omit the query string.

```text
timestamp + "." + delivery + "." + pathname + "." + rawBody
```

The default clock tolerance is 300 seconds and the default body limit is 64 KiB. An invalid signature or expired timestamp returns `401`. A wait without a configured credential returns `403`. Repeat the same delivery id and body to retrieve the original run id. A reused id with a changed body returns `409`. An oversized body returns `413`; a cooldown or concurrency limit returns `429`. Webhook input mappings can reference the incoming body under `inputs`. A verified wait event is available to descendants as `{{nodes.wait-id.event.field}}` in addition to the usual wait result.

## Execution semantics

For Flowable, the Host compiles an acyclic draft into a restricted BPMN subset and deploys it before starting an instance by exact definition id. The submitted draft and startup data are stored as engine variables. Changing the editor leaves existing instances unchanged. Same-key concurrent starts on one Host share creation, and later same-key delivery looks up engine history; this is not a distributed exactly-once guarantee. Mutating REST calls are never automatically retried.

Flowable creates external jobs for analysis, supported actions, and condition evaluation. One serialized DH worker handles supported topics. Analysis uses the current default DH model in a private one-turn Session. Its scoped tool visibility is empty, presentation is native, and a monotonic execution guard rejects every tool call. Only a completed turn with non-empty output completes its engine job. The Session id is persisted before analysis or WeCom access; a previous uncertain attempt is failed rather than automatically rerun after a Host restart. Step errors are persisted with zero retries and require operator intervention or a new corrected run.

The TypeScript engine converts the same v1 draft to a pinned execution graph. It schedules ready steps across instances, eight at a time by default. Human and manual wait gates release the execution slot and resume from a committed decision. After a Host restart, admitted read-only actions can replay. Interrupted analysis and actions without replay permission stop for operator review. Completed steps and waiting gates retain their checkpoints. The review inbox sorts both engines by when each task started waiting. TypeScript checkpoints without a saved review time fall back to the run start time. Native conversation waits wake from storage events; the browser still refreshes the card at the configured interval.

Flowable human review is a user task assigned to `dh-local-operator`. The authenticated local DH operator may approve it or reject and terminate the instance. A wait is a receive task: its confirmation records a local-operator receipt and passes through its input. The API checks the process tenant, DH business key, and current task kind before any review or wait action. It exposes no generic complete-node endpoint. Enterprise role names in drafts are descriptive, not identity authorization.

Node inputs can read a prior output field or the startup data. The start, built-in pass, review, wait, and analysis nodes wrap outputs in `result`. Missing required inputs stop execution. Conditions can compare typed values or test whether a field exists.

A parent persists a derived child identity before releasing its slot. The scheduler recovers the same checkpoints on restart. A child finishing, failing, or being canceled wakes its parent. Retrying a failed child step through the parent preserves its earlier results. An uncertain write still requires operator confirmation. Canceling a parent cancels its active child. Publication and admission reject dependency cycles and enforce `maxSubworkflowDepth` (default three).

Active follow ownership is stored separately in `business_workflow_follows` version 1. Reopening its local owner resumes an attached run without restarting it. Plugin messages use logged notice contexts; engine results are reference data and never authorize approval or tool access. A late crash between persisting a completion notice and deleting its follow can repeat that notice after restart.

Saved drafts, publication pointers, and conversation bindings use the DH storage domain `business_workflows`. Unsaved edits stay in the browser. Version 1 JSON imports accept 2–64 unique node IDs and default absent condition settings to equality against `true`. Graph validation reports invalid targets, cycles, unreachable nodes, missing configuration, and non-upstream references. Draft export excludes credentials and run history.

<a id="data-configuration"></a>

## Data configuration and single-node tests

Drag nodes to position them, connect an output to another node’s input, or select a connection and press Delete. Add **Parallel branches** to create a paired join. Use **Undo** and **Redo** to recover an edit, or press Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z while the canvas has focus. **Auto-arrange** lays nodes out by graph depth.

In a TypeScript workflow, the right-hand inspector exposes action parameters, DH analysis data, and End output mappings. Scalar parameters are generated from the action schema. Use **Insert variable** to choose declared startup inputs or upstream fields from pinned samples, recent tests, or node schemas. Complex data remains editable under **JSON source**. Actions and DH analysis can combine literals with fields from multiple earlier steps. A reference that occupies the entire JSON string preserves its JSON type. A reference inside text inserts a string. For example, the following dynamic parameters use an analysis title, a prior step's first row, and a startup note.

```json
{
  "title": "{{nodes.analyze.result.title}}",
  "description": "Order {{nodes.read-order.result.rows.0.id}}: {{inputs.note}}"
}
```

Use the node id shown in the editor. Dynamic keys replace matching fixed keys. References must name upstream steps. A reference to data missing on the branch taken stops the step with a field error. Fixed parameters still treat braces as literal text.

Use **Structured output** on a DH analysis node or an analysis loop to declare fields, types, and required values. **JSON source** supports nested objects and advanced schema options. DH accepts a JSON value or a single complete JSON code block and validates it against the configured schema. Downstream nodes can reference fields such as `result.requiresReview`. End output mapping uses the same reference syntax and exposes the mapped result to the parent workflow.

In **Node test and samples**, enter an input sample and choose **Test this node**. The test validates the selected node and uses the draft connections to find its upstream samples, so you can keep editing the other nodes. Pin its output or enter redacted mock JSON manually. Downstream trials use pinned ancestors without executing them again. Samples stay in the active browser editor and are excluded from saved drafts and exports.

The authenticated local operator can call `businessWorkflows.testNode({ draftJson, nodeId, sampleJson })`. In `sampleJson`, supply startup data under `inputs` and use `nodes` to supply the saved output envelope of each referenced upstream step.

```json
{
  "inputs": {"note": "Attach a picture"},
  "nodes": {
    "analyze": {"result": {"title": "Check the report"}},
    "read-order": {"result": {"rows": [{"id": "QA-17"}]}}
  }
}
```

The reply contains `inputJson` and `outputJson`. Reads and analysis use the current connector and model configuration. Conditions and mapped End nodes can be evaluated with samples alone. Trials create no workflow instance. To verify a write action, run a workflow through its configured approval path.

<a id="advanced-control-flow"></a>

## Advanced control flow

The TypeScript engine publishes standard drafts as `ts-v2:` and drafts with the extended control flow as `ts-v3:`. The engine reads both publication formats and resumes existing SQLite checkpoints.

- **Condition.** Add up to eight ordered branches. A branch can require all rules or any rule. The first match wins and the Otherwise connection handles the remaining cases. The saved result includes `matchedCaseId` and `matchedLabel`. Use equality, numeric comparisons, containment, membership, and empty or missing values.
- **Human review.** Configure review fields, comments, and a return to a visited upstream step. A return route must stay within its parallel section or cover the whole paired block. The compiler rejects return routes that cross a write action. Approval results expose `comment` and `fields`. Later steps can use `{{feedback.comment}}` and `{{feedback.count}}`. An analysis step receives the latest feedback when it runs again.
- **For each.** Choose an array field and an action, DH analysis, or published child workflow. Each item gets its own checkpoint. Use `{{item}}`, `{{item.field}}`, and the zero-based `{{index}}` in body bindings. The default limit is 20 and the hard limit is 50. Set the overflow policy to stop or truncate. Retry resumes the failed item. A read-only trial runs up to three items. Switching the loop action clears its fixed parameters. The combined fixed and dynamic parameters for one item are limited to 256 KiB.
- **Parallel branches and Join.** Pair a fork with a join and connect two to six disjoint branches. Each branch has its own approval, wait, and retry receipt and shares the global step limit. Choose whether a branch failure pauses its siblings or lets them finish. The next node reads the last output from each branch under `nodes.<joinId>.result.<branchId>`.

Open a run in **Run history** or **My approvals**. The read-only canvas uses the layout saved with the run. Select a node to see its state, saved output, and available input evidence, or to approve or retry that step. Earlier review rounds and loop items appear under **Output history**. Tap the short run number to copy the full ID. The approval badge counts runs with pending reviews in the current history list. Older compatible runs can be inspected from the expanded list in **My approvals**.

## Model Experience

### Workflow tools

#### What the model sees

Four fixed tools discover current publications, start an admitted version, inspect a conversation-owned run, and cancel it. Discovery returns purposes and declared fields in bounded pages; starts reject undeclared or mistyped inputs. Tool results are logged through the normal Agent loop. Human approval, event confirmation, editing, and publication have no workflow tool. Admission rejects remote enterprise sessions and their descendants, including persisted ancestry; the executor derives owner and delivery identity from trusted call metadata. A bound conversation receives a logged dynamic context naming its selected id and version. Prompt assembly exposes only the four workflow tools. A monotonic registry guard also denies unrelated calls, including late scope-owned tools; start checks the selected id and version again at acceptance, and status/cancel check workflow identity. Selection changes run as Agent idle maintenance, so a queued message cannot begin before the binding write settles. Ordinary conversations keep their ordinary tools and can use catalog and dedicated workflow starts when a publication opts in. Acceptance checks the live policy, current version, and dependencies. Read-only discovery supports recommendations, and existing runs can be inspected or explicitly canceled. Selection and workbench-start entry points reject Agent-attributed calls to prevent bypassing manual selection.

##### Conversation workflow instruction

```markdown
This conversation is bound to the selected published business workflow. Use business_workflow_list to inspect its declared inputs, then business_workflow_start when the user requests execution. Ask for missing required inputs. Selecting a workflow alone does not request execution. For progress questions, query the runId already returned; do not start again. Starting suspends further model steps. The conversation remains pending without model polling while the workflow runs or waits for human review. Approval resumes engine execution automatically; saved completion or failure evidence resumes this conversation for a final response. Human review is available from this conversation's review card or the workflow page and requires the user's explicit UI action. Event confirmation stays in the workflow page. If the selected version is unavailable, ask the user to reselect it. Only the user can change this binding or return to ordinary chat through the workflow selector.
```

##### Ordinary chat instruction

```markdown
This conversation is in ordinary chat mode. You may discuss or recommend published business workflows, but cannot start one. Ask the user to manually select a workflow in the conversation workflow selector before requesting execution. Do not change the selection or use another tool or service to bypass it. Existing runs remain active; use their returned runId for progress questions.
```

##### Collaborative chat instruction

```markdown
This conversation is in ordinary chat mode. You can use available workflows from the catalog or a dedicated workflow tool only when the user asks you to execute one. For suggestions or discussion, do not start a workflow. Use the returned runId to check progress. Workflows with manual binding require the user to select them first. Human review always requires the user to act in DH.
```

#### Token effect

Ordinary chat gets a stable context for the current availability of collaborative workflows. Discovery and status results enter the initiating conversation. Each result is bounded to 64 KiB; oversized status outputs are omitted with an explicit flag. The start tool returns immediately, while the initiating turn remains pending. Waiting spends no model calls; resuming a reopened Session and reporting a settled workflow each add a model-facing notice. Settlement notices omit oversized outputs, then optional step details, to keep the full message below 64 KiB.

#### KV Cache effect

Fixed tool descriptions and schemas stay stable. Enabling, disabling, or updating a dedicated workflow can change the visible tool declarations. The tool log records catalog entries and run data in tool results.

### Workflow analysis

#### What the model sees

A logged user message contains the node task and its selected JSON input; `agent` nodes see no executable tools. The package-owned prefix is stable.

##### Analysis task prefix

```markdown
Analyze the supplied business data and return findings, evidence, and uncertainty. You cannot execute system operations.
```

#### Token effect

One analysis node creates one private DH turn; token use depends on its instruction, input, and selected model output. Built-in passing, simulated todo generation, the fixed WeCom read, human review, waits, and routing create no model requests.

#### KV Cache effect

The stable prefix is shared across analysis messages. Each private Session has its own input; cross-node cache reuse is provider-dependent.

## Known Limitations and Deferred Work

- MES, SDCC, EIP, ledger, and report connector actions require a separate workbench integration. The analysis worker cannot perform their operations.
- Human roles and wait confirmations use DH local authentication; enterprise identities, role membership, and authenticated upstream callbacks require separate integration.
- Failed or uncertain jobs do not automatically retry. Workflow tools admit only local conversations and query or cancel only runs started by that exact conversation. Distributed start deduplication and arbitrary BPMN import remain outside this workbench.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The [Flowable decision](../../../.agents/notes/implemented/feature/2026-11-02-flowable-business-execution.md) owns execution and tool restrictions. The older [workbench decision](../../../.agents/notes/implemented/feature/2026-11-02-business-workflow-workbench.md) owns module placement and manual previews. Tools read the authoritative catalog per call and register no per-publication cache. The engine accepts the stored exact definition id; no independently cached runtime projection requires an invariant companion.

Owner-local tests cover drafts and lifecycle disposal. Built browser tests exercise form-based launch, approvals, and run history. Flowable tests use an isolated tenant and require `DSH_FLOWABLE_TEST_URL` and `DSH_FLOWABLE_TEST_PASSWORD`.

</details>
