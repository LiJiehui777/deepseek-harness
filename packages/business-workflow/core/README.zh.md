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

- 版本 2 当前表达已有的无环编辑器子集。每份输入引用启动数据或一个已完成的上游步骤。节点与连接线单独表示，编辑器可独立于执行契约演进。

<a id="dev-note"></a>
### 开发备注

工作台仍接收 v1 草稿。引擎读取转换后固定的 v2 执行图。
