---
description: "持久化业务工作流的版本化执行图和数据引用。"
kind: "package-library"
---

# @deepseek-ai/dsh-business-workflow-core

[English](README.md) | 中文

## 概述

校验版本化业务执行图的数据形状，并统一解析数据引用。工作台先校验草稿再转换，原生引擎在接受运行时固定这份执行图。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

工作台通过 `workflowGraphSchema` 检查执行图的结构。运行时调用 `resolveBinding` 从启动参数或上游输出取值。 入口见[源码](src/index.ts)。

<a id="model-experience"></a>
## 模型体验

本包仅定义图数据并解析已保存的值，不直接影响模型输入。

#### KV 缓存影响

与模型请求无关。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 两个版本都要求前向连线无环。V3 支持有序条件组、有界循环、显式审批退回和配对并行区域。每个并行区域只支持一层，需要更深的组合时可发布并调用子工作流。

<a id="dev-note"></a>
### 开发备注

工作台仍接收 v1 草稿。原生引擎会固定并读取转换后的 V2 或 V3 执行图。浏览器仅打包本包内与编辑器共用的控制流数据契约。
