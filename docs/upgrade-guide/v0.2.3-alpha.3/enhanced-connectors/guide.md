---
kind: upgrade-guide
description: "Enable the official Connectors tab in the enhanced profile and reuse its WeCom account for workflow todos."
---
# Upgrade the enhanced connectors to alpha.3

English | [中文](guide.zh.md)

## Change

The enhanced profile can enable the official Connectors tab for Feishu, WeCom and custom MCP servers. MES and RAGFlow configuration is still available under Plugins → Installed → Built-in plugin settings. Flowable continues to use the saved workflow action and existing tenant.

## Migration

1. Stop the older Host before starting the new Host against the same data directory and Flowable tenant. Rebuild the enhanced distribution for React 19.
2. Add `@deepseek-ai/dsh-client-ui-connectors` to `dsh.profile.bundles` in the existing enhanced profile. Keep the current MES and RAGFlow entries and their saved settings.
3. The workflow uses the account authorized in the official WeCom plugin. Install or enable WeCom under Connectors, then authorize the account. If your deployment mounted WeCom or Feishu through an overlay, remove those manual rows and manage the plugins in Connectors.
4. Open Plugins → Connectors and confirm that Feishu and WeCom are listed. Check the MES and RAGFlow forms under Installed. Run the workflow and verify that it stops at human review and resumes after approval.
