---
description: "Checkpointed business workflow execution over a SQLite-routed domain."
kind: "package-library"
---

# @deepseek-ai/dsh-business-workflow-runtime-sqlite

English | [中文](README.zh.md)

## Summary

Run pinned business workflow graphs with bounded cross-instance concurrency. Configure the storage domain router to send `business_workflow_runtime` to SQLite. A run keeps its cursors, input, gate state, and output references in one durable checkpoint. Approval and manual arrivals update it before the scheduler resumes. Each waiting step releases its execution slot. Paired parallel blocks run separate cursors against the same global step limit.

The workbench owns authorization and injects the step implementation. On reopen, the runtime can replay condition checks and actions that the workbench allows to repeat safely. An interrupted analysis or action without replay permission stops with an operator-visible error. A bad step pointer stops its own run. A checkpoint-store failure disables native execution.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The workbench opens `workflowRuntimeDomain` and constructs `SqliteWorkflowRuntime`. The runtime owns checkpoints. The caller supplies replayable step implementations. See the [source entry](src/index.ts).

Storage-domain version 2 keeps new outputs in `step_outputs`. The runtime writes a deterministic output key before updating the run revision and references. Reopening version 1 preserves its inline results and approval receipts. Each output is limited to 256 KiB, and each retained run can contain up to 8 MiB and 512 new output rows.

A parent records a child id before starting it and frees its slot while waiting. After a restart, the scheduler reconciles both checkpoints and advances the parent from the child outcome. Cancellation cascades from a parent to an unfinished child.

<a id="model-experience"></a>
## Model Experience

Indirectly, through workbench-owned analysis nodes and the saved results reported to the initiating conversation.

#### KV Cache effect

The scheduler operates outside model requests. The workbench controls which workflow evidence it sends to the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The runtime targets one Host per database. A single loop visits its items in order and each parallel block has one level. The combined loop and join result is subject to the per-output limit.

<a id="dev-note"></a>
### Dev Note

The runtime relies on atomic single-record updates in the storage domain. The workbench routes each legacy instance to its owning engine.
