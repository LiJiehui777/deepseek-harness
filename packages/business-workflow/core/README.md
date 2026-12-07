---
description: "The versioned graph and data bindings for durable business workflows."
kind: "package-library"
---

# @deepseek-ai/dsh-business-workflow-core

English | [中文](README.zh.md)

## Summary

Validate the wire shape of the versioned business workflow graph and resolve data bindings consistently. The workbench validates editor drafts before converting them to this graph, and the native runtime pins it when it accepts a run.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The workbench uses `workflowGraphSchema` to check the execution graph's structure. The runtime calls `resolveBinding` to read startup inputs or upstream outputs. See the [source entry](src/index.ts).

<a id="model-experience"></a>
## Model Experience

None, as this package only defines graph data and resolves saved values.

#### KV Cache effect

Independent of model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Version 2 currently represents the existing acyclic editor subset. Each bound input refers to startup data or one completed predecessor. The shape reserves separate edges from nodes so the workflow editor can evolve independently of the execution contract.

<a id="dev-note"></a>
### Dev Note

The workbench accepts v1 drafts. The engine reads the converted, pinned v2 execution graph.
