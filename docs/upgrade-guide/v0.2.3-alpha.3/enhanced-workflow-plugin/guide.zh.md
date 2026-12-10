---
kind: upgrade-guide
description: "增强版默认通过安装工作流平台插件提供工作流入口。"
---

# 增强版工作流启用方式

[English](guide.md) | 中文

## 变更

增强版启动器此前会启用内置工作台。当前的中天覆盖配置默认停用内置工作台。安装并启用工作流平台插件后，侧栏入口、运行时和自动化触发器随之加载。TS 运行和触发器仍使用当前 DH 数据目录下的 `business-workflows.sqlite`。

## 迁移

1. 沿用原数据目录，执行 `pnpm run start:enhanced`。在「插件 → 插件广场」使用收录该包的索引安装并启用 `@ztt/dsh-business-workflow`。
2. 打开「工作流 → 运行记录」，确认既有 TS 运行仍可查看。沿用原租户 ID，默认为 `dh-business`。开发和旧版 Flowable 的覆盖配置见[工作台说明](../../../../packages/business-workflow/workbench/README.zh.md#use-this-package)。
