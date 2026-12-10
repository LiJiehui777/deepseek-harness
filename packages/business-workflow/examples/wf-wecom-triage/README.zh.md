# 企业微信待办巡检与跟进

读取未完成待办，分析是否需要跟进，经人工审批后创建个人待办。

请在 DH 中启用工作流平台 @ztt/dsh-business-workflow 或增强版内置工作台，再安装并启用 @ztt/wf-wecom-triage v1.0.0。在「工作流 → 我的流程 → 插件市场工作流」查看流程图和依赖，然后启用或复制。

## 动作依赖

- wecom.todos.create · 企业微信连接器
- wecom.todos.list · 企业微信连接器

## 上架内网插件广场

将此目录提交到插件仓库。在 index-entry.json 的 versions[0].source.commit 填入包含本目录的实际提交号，再复制到索引的 plugins 数组。版本发布时间可填写发布时的 Unix 秒数。
