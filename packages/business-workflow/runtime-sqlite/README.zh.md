---
description: "通过路由到 SQLite 的领域存储执行并保存业务工作流检查点。"
kind: "package-library"
---

# @deepseek-ai/dsh-business-workflow-runtime-sqlite

[English](README.md) | 中文

## 概述

运行已固定版本的业务工作流，限制跨实例的并发数。将领域存储中的 `business_workflow_runtime` 路由至 SQLite。一个实例以一条记录保存当前节点、输入、审批结果和节点输出。审批和手动回执先更新记录，再让调度器推进。每个实例同一时间执行一个步骤，等待中的实例释放执行名额。

工作台负责权限并提供节点执行函数。重启时可恢复条件判断和工作台允许安全重放的动作。中断的分析或无法重放的动作会停在当前节点并显示原因。节点引用错误只影响自身实例。检查点存储故障会停止原生执行。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

工作台打开 `workflowRuntimeDomain` 后构造 `SqliteWorkflowRuntime`。运行时管理检查点，每个调用方提供可重放的节点实现。 入口见[源码](src/index.ts)。

父流程在启动子实例前保存固定编号和调用关系，等待期间释放并发名额。Host 重启后沿用这两个实例，并由子流程的结果驱动父流程推进。终止父流程会级联终止尚未完成的子实例。

<a id="model-experience"></a>
## 模型体验

模型通过工作台的分析节点以及发起会话收到的已保存结果间接使用本包。

#### KV 缓存影响

调度器在模型请求之外运行，工作台决定将哪些工作流证据传给会话。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 每个数据库由单个 Host 持有，一个实例沿一个当前节点推进。一个实例的分支仍由单个调度指针推进。

<a id="dev-note"></a>
### 开发备注

运行时依赖存储域的原子单记录更新。旧引擎的业务实例仍由工作台按其引擎路由。
