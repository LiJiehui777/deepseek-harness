---
kind: upgrade-guide
description: "The enhanced profile now requires the installed workflow platform to expose Workflow by default."
---

# Workflow activation in the enhanced profile

English | [中文](guide.zh.md)

## Change

The enhanced launcher previously enabled the built-in workbench. The current ZTT overlay disables it by default. The installed workflow platform supplies the sidebar, runtime, and automation triggers once enabled. The TypeScript runtime and trigger routes still use `business-workflows.sqlite` in the active DH data directory.

## Migration

1. Start DH with `pnpm run start:enhanced` using the original data directory. In **Plugins → Plugin catalog**, install and enable `@ztt/dsh-business-workflow` from an index that lists it.
2. Open **Workflow → Run history** and check that previous TypeScript runs are visible. Use the same tenant ID, which defaults to `dh-business`. See the [workbench reference](../../../../packages/business-workflow/workbench/README.md#use-this-package) for the development and legacy Flowable overlays.
