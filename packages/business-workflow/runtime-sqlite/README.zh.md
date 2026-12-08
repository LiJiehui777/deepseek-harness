---
description: "通过路由到 SQLite 的领域存储执行并保存业务工作流检查点。"
kind: "package-library"
---

# @deepseek-ai/dsh-business-workflow-runtime-sqlite

[English](README.md) | 中文

## 概述

运行已固定版本的业务工作流，限制跨实例的并发数。将领域存储中的 `business_workflow_runtime` 路由至 SQLite。每个实例保存执行位置、输入、闸口状态和输出引用。审批和手动回执先更新检查点，再让调度器推进。等待中的步骤释放执行名额。配对并行区域的分支各自推进，并共享全局并发上限。

工作台负责权限并提供节点执行函数。重启时可恢复条件判断和工作台允许安全重放的动作。中断的分析或无法重放的动作会停在当前节点并显示原因。节点引用错误只影响自身实例。检查点存储故障会停止原生执行。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

工作台打开 `workflowRuntimeDomain` 后构造 `SqliteWorkflowRuntime`。运行时管理检查点，每个调用方提供可重放的节点实现。 入口见[源码](src/index.ts)。

存储域第 2 版把新结果保存到 `step_outputs`。运行时先按确定的键写入结果，再推进实例版本和输出引用。打开第 1 版数据仍可读取原输出和使用原审批收据。每条结果上限为 256 KiB，每个实例累计上限为 8 MiB，最多保留 512 条新增输出。

父流程在启动子实例前保存固定编号和调用关系，等待期间释放并发名额。Host 重启后沿用这两个实例，并由子流程的结果驱动父流程推进。终止父流程会级联终止尚未完成的子实例。

<a id="model-experience"></a>
## 模型体验

模型通过工作台的分析节点以及发起会话收到的已保存结果间接使用本包。

#### KV 缓存影响

调度器在模型请求之外运行，工作台决定将哪些工作流证据传给会话。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 每个数据库由单个 Host 持有。循环按顺序逐项执行。每个并行区域只支持一层，循环和汇聚的组合结果受单条输出上限约束。

<a id="dev-note"></a>
### 开发备注

运行时依赖存储域的原子单记录更新。旧引擎的业务实例仍由工作台按其引擎路由。
