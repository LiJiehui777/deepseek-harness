---
description: "Checkpointed business workflow execution over a SQLite-routed domain."
kind: "package-library"
---

# @deepseek-ai/dsh-business-workflow-runtime-sqlite

English | [中文](README.zh.md)

## Summary

Run pinned business workflow graphs with bounded cross-instance concurrency. Configure the storage domain router to send `business_workflow_runtime` to SQLite. A run keeps its current node, input, approved gates and outputs in one durable record. Approval and manual arrivals update that record before the scheduler resumes. Each run can have one active step, and a waiting instance releases its execution slot.

The workbench owns authorization and injects the step implementation. On reopen, the runtime can replay condition checks and actions that the workbench allows to repeat safely. An interrupted analysis or action without replay permission stops with an operator-visible error. A bad step pointer stops its own run. A checkpoint-store failure disables native execution.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The workbench opens `workflowRuntimeDomain` and constructs `SqliteWorkflowRuntime`. The runtime owns checkpoints. The caller supplies replayable step implementations. See the [source entry](src/index.ts).

A parent records a child id before starting it and frees its slot while waiting. After a restart, the scheduler reconciles both checkpoints and advances the parent from the child outcome. Cancellation cascades from a parent to an unfinished child.

<a id="model-experience"></a>
## Model Experience

Indirectly, through workbench-owned analysis nodes and the saved results reported to the initiating conversation.

#### KV Cache effect

The scheduler operates outside model requests. The workbench controls which workflow evidence it sends to the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The runtime targets one Host per database and runs one cursor per instance. Branching advances the same scheduler cursor within each instance.

<a id="dev-note"></a>
### Dev Note

The runtime relies on atomic single-record updates in the storage domain. The workbench routes each legacy instance to its owning engine.
