---
description: "增强版 DH 内的业务流程编排、持久执行、本机审核与受限 DH 分析。"
kind: "package-reference"
---

# @deepseek-ai/dsh-business-workflow-workbench

[English](README.md) | 中文

## 概述

在 DH 内设计业务流程，并通过原生 TS 引擎执行固定版本。可以配置节点与输入引用、查看持久实例、办理人工任务及确认等待回执。DH 分析节点不开放工具。MES、SDCC、EIP 动作需要单独接入。草稿可保存到服务端并发布，DH 能在对话中发现和启动已发布流程。发布版本及引擎实例跨刷新保留。

## 目录

- [使用本包](#use-this-package)
- [独立平台插件](#stand-alone-platform-plugin)
- [执行语义](#execution-semantics)
- [数据配置与单节点试跑](#data-configuration)
- [自动化触发](#automation-triggers)
- [复杂控制流](#advanced-control-flow)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

[中天覆盖配置](../../../apps/cli/config/examples/ztt/cordis.yml)默认停用内置工作台。初始化增强版配置后，运行启动命令。

```bash
pnpm run start:enhanced
```

在「插件 → 插件广场」使用收录该包的索引安装并启用 `@ztt/dsh-business-workflow`。插件生效后，侧栏会显示「工作流」入口。

DH 将 `business_workflow_runtime` 和 `business_workflow_triggers` 路由到当前数据目录的 `business-workflows.sqlite`。沿用原数据目录和租户 ID（默认 `dh-business`）即可访问既有 TS 运行与触发器。开发内置工作台时，可在中天覆盖配置之后应用 [TypeScript 覆盖配置](../../../apps/cli/config/examples/ztt-typescript/cordis.yml)。浏览器通过已认证的 `businessWorkflows` Remote 命名空间操作。

<details>
<summary>兼容旧 Flowable 实例</summary>

通过[兼容覆盖配置](../../../apps/cli/config/examples/ztt-flowable-legacy/cordis.yml)显式选择 Flowable。[Compose 文件](engine/compose.yml)固定 Flowable 8.0.0，将 8082 端口绑定到本机，并将 H2 数据保存在命名卷。继续使用原 DH 数据目录、`tenantId`、引擎密码和数据卷。参见[启动命令](../../../README.zh.md#start-flowable)。

Flowable 使用 `baseUrl`、`username`、`passwordEnv`、`tenantId`、`requestTimeoutMs`、`pollIntervalMs`、`analysisTimeoutMs`、`lockDurationMs` 和 `maxTemplates`。租约须长于分析超时加三次 REST 请求超时。远程引擎须使用 HTTPS。[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-business-workflow-workbench)定义字段校验。切换到 TS 时请重新发布并在会话里选择新版本。

</details>

在「我的流程」打开草稿或示例。「引擎接入验证」包含数据传递、人工审核、等待回执和条件判断。在编排顶栏点击「运行」，选择当前草稿或已发布版本，按表单填写该版本声明的字段。运行接入验证时，将 `approved` 选为「是」或「否」。`core.echo` 只传递输入数据。

「企业微信待办整理」模板读取未完成待办，交给 DH 生成建议，再停在人工确认处。先在当前配置中启用企业微信官方插件，授权可访问待办的机器人。模板通过该插件的 CLI 和账号读取第一页，默认 10 项未完成待办。节点校验和筛选 CLI 返回字段，再交给流程，执行此节点无需调用模型。结果保留分页及截断标记；示例不创建待办或消息，也不完成待办。连接或权限缺失时节点停止并提示检查设置。

TS 工作流可以在「连接器动作」选择 `wecom.todos.list`、`wecom.todos.get` 或 `wecom.todos.create`。节点支持固定 JSON 参数，例如列表的 `{"limit":20,"cursor":"上一页返回的游标"}`、详情的 `{"todo_id":"td_example"}` 和创建个人待办的 `{"title":"复核检验报告"}`。详情和创建也可接收上游绑定提供的参数对象。创建动作校验官方账号当前授权，每次创建一条个人待办。[企业微信 CLI 的待办接口](https://github.com/WecomTeam/wecom-cli/tree/main/skills/wecomcli-todo/references)

授权官方飞书插件后，TS 工作流可使用 `feishu.tasks.list`、`feishu.doc.read` 和 `feishu.tasks.create`。任务列表每页最多 20 条并返回 `next_cursor`。文档动作返回限长的脱敏 Markdown。创建个人任务前会验证当前用户账号，并遵循流程的本机审批门禁。

在连接器设置中启用 MCP Server 后，其可直接调用的工具会出现在节点下拉框中。连接断开或停用后，动作从目录撤下，草稿保留原先选择的动作编号。MCP 工具默认按外部写入处理。部署者可在 `mcpReadOnlyActions` 配置中列出允许只读的确切动作编号，并且 Server 必须声明 `readOnlyHint`。MCP 调用中断后由操作人处理。凭证通过连接器设置提供。

在动作选择器的「插件工具」中使用当前配置已安装并启用的插件包。DH 核对插件包和实际全局注册项。停用插件包后，对应动作撤回，依赖它的发布流程标为不可用。安装位置无法证明下载仓库。部署者可通过 `pluginToolTrustedBundles` 将发现范围限制在批准的确切包名。

`pluginToolsMode` 默认为 `installed-bundles`。设为 `explicit` 时由 `pluginToolInclude` 准入，设为 `off` 时关闭发现。未启用插件管理的部署使用允许名单。允许和排除项支持确切工具名、工作流动作编号或 `module:<specifier>`。通过 `pluginToolExclude` 隐藏工具。会话工具、核心系统工具、MCP 与工作流转发入口都在此目录之外。

插件工具沿用 DH 的独立工具权限检查，默认按外部写入处理，执行需经过工作流审核。管理员可在节点设置的「连接与高级设置」中复制核实过的只读动作 ID，再填入 `pluginToolReadOnlyActions`。中断的调用需由操作人核对。数组和对象可填写 JSON 或整体绑定上游值。Host 校验原始参数约束，无法校验其定义的动作标为不可用。动作成功时，工具的规范返回值放在 `result` 下。

独立的「企业微信待办风控演示（模拟）」模板包含 8 个节点，必须提供 `scenario`：`risk` 返回 4 条模拟待办，包含逾期及缺资料事实；`routine` 返回 2 条普通模拟待办。固定基准日为 2026-11-03。`demo.wecom.todos` 只生成带标记的样本，不需要凭证，不访问连接器或模型。由日期及资料标记计算的布尔值控制风险复核分支，模型文字不决定走向。风险复核通过后才生成 DH 简报，两条路线都需要最终人工确认。演示不修改企业微信数据。

选择节点后可在标题栏直接改名。动作说明与必填参数优先展示，其他字段收在「可选参数」，重新打开节点时会展开已配置的选填项。示例和默认值作为填写提示，字段旁的变量菜单支持搜索，并优先显示类型相符的字段。「连接与高级设置」提供单出口路由、备用输入来源和 JSON 源码。AI 任务说明旁的变量入口会为分析添加具名参考数据。面板独立滚动，删除入口固定在底部；开始和结束节点不能删除。删除或断开上游节点后，变量胶囊会标出失效引用。修正后可检查并发布草稿。已受理的实例沿用原图。

在文本字段或空白 JSON 字段中输入 /，即可在光标处选择变量。按 Escape 或离开 JSON 字段会取消查询，并恢复原来的参数值。整值绑定可通过胶囊更换或清空，文本字段也可切回文字编辑。混合模板沿用原生输入框，下方的胶囊可移除单个引用。在 AI 任务说明中通过斜杠选变量时，说明里填入的是绑定键名，数据值由现有分析输入映射单独解析。

通过「入参设置」填写流程说明，并声明最多 16 个文本、数字或是非字段。「保存草稿」保存编辑。「保存并发布」先保存修改，再检查流程图并生成发布版本。发布时会固定引擎定义、所需动作和读写属性。TS 流程默认要求通往写入节点的所有路径都经过人工审核。下线后，已受理的运行可继续执行。

在「我的流程」点击「删除流程」并确认，即可移除已保存流程。删除前请先下线，并移除关联的所有自动化触发器，包括已停用的触发器。删除会清理对应的工作流子插件设置和会话绑定。已受理实例及其历史仍可在「运行记录」查看。自建、导入或复制的未保存草稿也可移除。内置示例始终可用，删除同编号的已保存流程后会恢复默认示例。

在输入框权限控件旁点击「工作流」，将当前本地会话绑定到一个已发布版本。菜单底部可刷新流程列表；将鼠标放到按钮上可查看绑定说明。选择本身不启动实例，发送执行需求后才启动。绑定跨刷新和 Host 重启保留；选择器在打开或重连时刷新，过期的修改版本会被拒绝。发布流程默认要求手动绑定。配置为「工作流目录」或「独立工具」后，普通会话可在收到执行需求时调用它。切回「普通聊天」解除绑定，不会取消已有实例。选择流程要求会话可直接调用工作流工具；仅使用 PTC 的会话保持原模式并拒绝绑定。

在「插件 → 工作流子插件」或工作台的流程列表管理启停与调用方式。关闭开关会阻止后续启动并撤下独立工具和子流程动作。已受理实例沿用固定版本。卡片显示当前的依赖状态，可检查缺失或未授权的连接器。

- 「手动绑定」使用指定版本独占运行，会话只开放四个工作流工具。
- 「工作流目录」允许普通会话按需查找和启动，同时保留文件、搜索等其他工具。
- 「独立工具」增加一个 `wf_<slug>`，输入沿用发布时的参数声明。部署可通过 `maxDirectTools` 限制工具数量，默认 8。

启用「允许嵌入其他流程」后，可在 TS 画布的子流程动作分组选择对应工作流。父实例受理时固定子流程版本和图。父节点可用固定参数、动态参数或上游对象传入子流程声明的字段。配置了结束节点映射时，父节点使用映射后的子流程结果。结束节点没有映射时，沿用最后一个系统动作或 DH 分析的输出。没有该类节点时使用最后保存的结果。父流程和子流程分别遵守写入前的审批要求，审批任务在同一个发起会话中可见。

会话输入框上方的卡片优先展示当前执行状态和具体审核事项。执行中显示最近完成的业务步骤及当前步骤，结果反馈属于后续阶段，不预判条件分支。流程名称放在底部作为辅助信息，模拟数据标识来自固定版本的流程图。「查看进度」展示已完成及当前步骤、已保存输出和可展开的实例信息。失败的 TS 节点也可在这里重试，查询和操作会校验实例属于发起会话。「更多操作」提供刷新和显式恢复跟进。可从卡片或进度弹窗选择「仅收起提醒」，在运行记录继续管理实例，待人工审核时会保留提醒。「停止并关闭」终止该实例并移除提醒，无需再生成一轮取消回复。

待人工审核任务包括会话先前所选工作流产生的实例。每个任务名称只出现一次，旁边提供「查看并审核」。审核详情显示固定版本的节点输入和可展开的上游依据。通过后继续同一实例。退回会按发布版本的配置终止实例或回到指定上游步骤。工作流页面入口仍保留。两个入口都会刷新引擎状态；已结束任务的详情不会自动切换到下一项审批。卡片显示最早的 30 项待审核及完整数量，处理后补充后续任务；会话历史加载完成且服务端激活会话后，卡片从引擎恢复任务。读取失败时可以刷新；审核提交结果未确认时，先刷新这条任务的状态再尝试提交。

通过 agent 工具启动时，流程会关联到发起会话。启动成功的结果携带原生结束标记，停止后续模型步骤；现有 `agent/turn-stopping` 扩展会让同一轮次保持待处理，期间由对应引擎执行或等待人工输入，不产生模型请求。人工通过后，引擎运行后续节点；完成、终止或步骤受阻时，将有限大小的已保存依据写入原 Session，并恢复其 agent 自动反馈。卡片展示等待及后续执行状态。TS 节点失败后可在执行实例或原会话的进度详情中选择「重试此步骤」。写入结果未知时，先在外部系统核对，然后确认未生效，才可重新提交。DH 继续跟进同一实例，复用此前已完成的步骤与审批。旧实例可点击「让 DH 继续跟进」显式关联。停止会话只取消跟进，不会终止引擎实例。

<a id="automation-triggers"></a>

<a id="stand-alone-platform-plugin"></a>
## 独立平台插件

使用 Node.js 24.22.3 或更高版本打包。命令默认在 `.local/dist/dsh-business-workflow` 生成 Web 工厂、Host 入口、Typert 描述与公开类型。可用 `--out`、`--version` 和 `--repo-url` 指定输出目录和发布信息。

```bash
pnpm run pack:workflow-plugin
```

独立插件可在增强版和官方 DH Web 配置中运行。已在官方 DH `0.2.3-alpha.3` 上验证。官方配置使用原有的原子 JSON 存储保存工作流检查点。增强版沿用已配置的 SQLite 路由和租户。每个配置只启用一个工作流平台。

官方宿主通过公开的全局原生工具注册表发现可用工具，来源显示为 `host-tools`，默认按写入动作处理。操作员可用精确动作 ID 配置只读。在显式模式中可通过 `pluginToolInclude` 按工具名或动作 ID 放行。配置包信任名单后，官方注册表中无法确认来源包的工具会被拦截。增强版继续按精确包来源识别。CLI 账号和 MCP 的工作流适配需要宿主提供相应能力，缺少时相关动作显示不可用。

复查时，将 `DSH_OFFICIAL_WORKSPACE` 指向已独立构建的官方 DH `0.2.3-alpha.3` 目录，再在 Web 测试中运行独立插件用例。测试会打包导出产物，使用官方 Web 测试宿主，并用本地夹具提供连接器与模型响应。

## 插件市场工作流

内容插件声明注入 `workflowPackages`，并通过 `ctx.workflowPackages.register` 注册带版本的草稿。注册随 Cordis 作用域卸载。工作台通过动作注册表检查所需动作，并在卡片上显示缺失依赖和安装提示。

在「我的流程」中打开插件工作流可只读查看画布，也可复制为独立的可编辑草稿。启用时通过 TypeScript 引擎发布，更新由操作员应用。托管模板编号保持稳定，运行实例使用受理时固定的版本，等待审批的实例也可继续。停用会下线发布版本。卸载内容插件会撤回入口并阻止新的启动，保留已保存的发布设置、运行、审批和自定义草稿。

在编辑器的「更多流程操作」中选择「导出为插件包」，填写元数据并下载 ZIP。也可执行 `pnpm run workflow:pack-plugin draft.json --out /tmp/workflow-plugins` 生成同样的六个文件。索引条目使用 `workflow` 分类。添加到 Git 索引前，请在 `versions[0].source.commit` 填写包含插件目录的实际提交号。[企业微信待办巡检样板](../examples/wf-wecom-triage/workflow.json)包含流程数据、ESM 入口和 Cordis 配置补丁。

## 自动化触发

在「工作流 → 自动化触发」选择已启用的 TS 流程。可以按至少 60 秒的固定间隔、指定 IANA 时区的每日或每周时间，或五字段 Cron 运行。触发器保存固定入参、冷却间隔和并发上限。Host 停机或休眠期间错过的时间点会跳过。新运行使用当前发布版本，审批在「待我审批」办理。

启用签名回调时，在工作台的 Host 配置中设置 `enableHttpWebhooks: true` 并重启 DH。Host 根据配置的引用解析凭证。外部启动地址从触发器卡片复制。要由外部系统确认等待节点，先在节点设置里填写回调凭证引用，再从正在等待的实例里复制回调路径。没有回调凭证的等待节点可由本机操作人确认。

```http
POST /api/business-workflows/hooks/trigger/<pathToken>
POST /api/business-workflows/hooks/wait/<runId>/<receipt>
```

发送 JSON 对象，并携带 `X-DH-Timestamp`（Unix 秒）、`X-DH-Delivery`（1–128 个字母、数字、点号、下划线或短横线）和 `X-DH-Signature`（`sha256=<hex>`）。对以下 UTF-8 前缀及原始请求体字节计算 HMAC-SHA256。签名使用原样路径，路径不附查询参数。

```text
timestamp + "." + delivery + "." + pathname + "." + rawBody
```

默认允许 300 秒时钟偏差，请求体默认上限为 64 KiB。签名错误或时间戳过期返回 `401`。等待节点未配置回调凭证时返回 `403`。重复提交同一交付编号及请求体时返回原实例编号。编号相同且请求体变化返回 `409`。请求体超限返回 `413`，超过冷却或并发上限返回 `429`。Webhook 入参映射可从 `inputs` 引用请求体，已验签的等待事件可通过 `{{nodes.wait-id.event.field}}` 传给下游。

<a id="execution-semantics"></a>
## 执行语义

使用 Flowable 时，Host 将无环草稿编译为受限 BPMN 子集，部署后按确切定义编号启动实例。提交的草稿与启动数据保存在引擎变量中；编辑器修改不改变已有实例。同一 Host 上相同请求编号的并发启动共享创建过程，之后的相同请求编号会查询引擎历史；这不提供分布式严格一次执行保证。变更型 REST 请求不会自动重试。

Flowable 为分析、已支持动作与条件计算生成外部任务，由单个串行 DH worker 处理支持的主题。分析使用当前默认 DH 模型创建私有单回合 Session；作用域内工具集合为空，使用 native 展示方式，并由单调执行检查拒绝所有工具调用。只有正常完成且输出非空的回合才能完成引擎任务。分析或访问企微前将 Session 编号存入引擎；Host 重启后遇到结果不确定的已有尝试会失败，不自动重复运行。步骤错误会保存并设置零次重试，需要人工处理或重新启动修正后的流程。

TS 引擎将现有 v1 草稿转为固定执行图，同时调度多个实例的步骤，默认并发上限为 8。人工审核和手动等回执期间会释放执行位置，决定落盘后继续执行。Host 重启后可重放已允许的只读步骤。中断的分析和无法重放的动作停在当前节点，等待操作人核对。完成步骤和待办闸口从原检查点恢复。待审列表按进入待审的时间合并两种引擎的任务。早期没有保存这一时间的 TS 检查点使用实例启动时间。会话等待由检查点变更事件唤醒，浏览器卡片按配置间隔刷新。

Flowable 人工审核使用分配给 `dh-local-operator` 的用户任务。已认证的本机 DH 操作人可通过，或退回并终止实例。等待节点是接收任务：确认时记录本机操作人回执，并继续传递原输入。审核和等待接口先检查租户、DH 业务编号及当前任务类型，不提供通用的完成任意节点接口。草稿中的企业角色名称仅为说明，不构成身份授权。

节点输入可以读取上游的输出字段。来源为空时使用启动参数。开始、内置传递、审核、等待和分析节点用 `result` 字段包装输出。必要输入缺失时流程停止。条件节点可以比较字段的值，也可以判断字段是否存在。

正在跟进的归属独立保存在 `business_workflow_follows` 版本 1 中。重新打开所属本机会话时，恢复跟进已有实例，不重新启动。插件消息通过已记录的 notice 上下文进入会话；引擎结果仅为参考数据，不授权审核或工具访问。如果在保存结果通知后、删除跟进记录前崩溃，重启后可能重复一次通知。

保存的草稿、发布指针和会话绑定属于 DH 存储域 `business_workflows`。未保存的修改保留在浏览器。版本 1 的草稿 JSON 可导入，支持 2 至 64 个 ID 唯一的节点。未声明的条件默认与 `true` 比较。草稿校验会报告错误目标、闭环、不可达节点、缺失配置和非上游引用。导出草稿时排除凭证和运行历史。

父实例写入子实例编号后释放执行名额，子实例使用这个编号接受任务。Host 重启后重用原有父子检查点。子实例完成、失败或被终止时，调度器唤醒父实例。重试父节点可继续子流程中失败的步骤，并保留此前成功的步骤。写入结果未确认时仍需人工核对。终止父实例会终止尚未完成的子实例。发布和启动都会检查循环引用与 `maxSubworkflowDepth`，默认允许三层子流程。

<a id="data-configuration"></a>

## 数据配置与单节点试跑

在画布上拖动节点，拉线连接上一个节点的输出和下一个节点的输入。选中连线后按删除键移除。添加「并行分支」时会同时创建配对的汇聚节点。使用「撤销」和「重做」恢复编辑，也可在画布中按 Ctrl/Cmd+Z 或 Ctrl/Cmd+Shift+Z。「自动整理布局」按流程层级排布节点。

在 TS 工作流中，右侧节点设置可配置动作参数、DH 分析输入与结束输出。标量参数按动作 Schema 展开为表单。通过「插入变量」选择启动参数，或选择来自固定样本、最近试跑和节点 Schema 的上游字段。复杂结构可在「JSON 源码」中编辑。动作与 DH 分析节点都可组合固定值、启动参数和多个上游结果。字符串内容仅含一个引用时，保留原数据类型。把引用放在一段文字中时，结果会拼成文本。下面的参数分别取自 DH 生成的标题、读取节点返回的首条记录，以及启动备注。

```json
{
  "title": "{{nodes.analyze.result.title}}",
  "description": "Order {{nodes.read-order.result.rows.0.id}}: {{inputs.note}}"
}
```

节点编号可在编辑器里查看。动态参数覆盖同名的固定参数。只能引用上游节点。分支没有经过所引用的节点，或该次执行缺少字段时，当前步骤会报错。固定参数里的双大括号按普通文字保存。

在 DH 分析节点或循环的分析设置里，通过「结构化输出」配置字段、类型和必填状态。嵌套对象和高级约束可以在「JSON 源码」设置。DH 接受 JSON 值或一段完整的 JSON 代码块，并按配置的格式校验结果。下游可以引用 `result.requiresReview` 等字段。结束节点的输出映射使用相同引用语法，父流程可读取映射结果。

展开「单步试跑与样本」，填写启动参数样本后点击「试跑此节点」。试跑会校验所选节点的配置，并沿连线确定可用的上游样本。其他节点可继续编辑。试跑成功后可固定输出，也可以手动填写脱敏模拟输出。下游试跑直接读取固定样本，样本只在当前浏览器编辑会话内使用，保存和导出草稿时排除。

本机操作人也可调用 `businessWorkflows.testNode({ draftJson, nodeId, sampleJson })`。在 `sampleJson` 里通过 `inputs` 提供启动参数，通过 `nodes` 提供上游节点已保存的输出结构。

```json
{
  "inputs": {"note": "Attach a picture"},
  "nodes": {
    "analyze": {"result": {"title": "Check the report"}},
    "read-order": {"result": {"rows": [{"id": "QA-17"}]}}
  }
}
```

接口返回 `inputJson` 和 `outputJson`。只读动作与分析节点使用当前连接器和模型的配置。条件和配置了输出映射的结束节点可直接用样本计算。试跑不会创建流程实例。验证写入时，请通过配置了审批的流程执行。

<a id="advanced-control-flow"></a>

## 复杂控制流

TypeScript 引擎把使用原有能力的草稿发布为 `ts-v2:`，把使用复杂控制流的草稿发布为 `ts-v3:`。引擎可以读取两种发布格式，并从已有 SQLite 检查点继续运行。

- **条件判断。** 可添加最多 8 个按顺序判断的分支。每组可配置全部满足或任一满足，首个命中的分支生效，其余走「否则」。输出含 `matchedCaseId` 和 `matchedLabel`。规则支持相等、数字大小、包含、列表成员、空值和字段是否存在。
- **人工审批。** 可配置审批字段和意见，以及退回本轮已经过的上游步骤。退回路线可位于同一个分支内，或覆盖整个已配对的并行区域。编译器会拦截跨写入动作的退回路线。通过后的输出包含 `comment` 和 `fields`。后续节点可引用 `{{feedback.comment}}` 和 `{{feedback.count}}`，DH 分析重跑时会收到最近一次退回意见。
- **逐项处理。** 选择数组字段，再选择动作、DH 分析或已发布的子工作流。每项独立保存检查点。循环体可引用 `{{item}}`、`{{item.field}}` 和从 0 开始的 `{{index}}`。默认最多迭代 20 次，硬上限为 50 次。超限可选择停止或截断。重试从失败项继续。只读试跑最多执行前 3 项。切换循环动作会清空固定参数。单项的固定参数和动态参数合并后上限为 256 KiB。
- **并行分支与汇聚。** 可把 2 至 6 条互不串线的分支汇入配对节点。每条分支独立审批、等待和重试，并共享全局并发名额。分支失败时可选择暂停其他分支，或让其他分支跑完。后续节点通过 `nodes.<joinId>.result.<branchId>` 读取分支末尾的输出。

在「运行记录」或「待我审批」打开运行详情，使用随运行保存的布局查看只读画布。点击节点可核对执行状态、已保存输出和可获取的输入依据，也可办理该步骤的审批或重试。「历史输出」提供过往审批轮次和循环项。点击短编号可复制完整编号。审批角标统计当前列表中待审批的运行，旧版进行中的流程可展开查看。

<a id="model-experience"></a>
## 模型体验

### 工作流工具

#### 模型看到的内容

四个固定工具分别发现当前发布版本、启动允许的版本、查询当前对话持有的实例及终止实例。发现结果按有界页面返回用途及声明字段；启动拒绝未声明或类型不符的参数。工具结果通过正常 Agent 循环记入日志。人工审核、事件确认、编辑及发布没有对应工作流工具。调用检查拒绝企业远程会话及其后代，包括已持久化的祖先；执行器从可信调用元数据派生发起方及投递编号。绑定会话会收到已记录的动态上下文，其中包含所选流程编号及版本。提示词组装仅开放四个工作流工具；单调的注册表检查还会拒绝其他调用，包括后注册的作用域工具。启动接受时再次检查绑定编号及版本，查询和终止还检查流程归属。选择变更通过 Agent 空闲维护执行，队列中的消息必须等绑定写入完成后才能启动。普通会话保留常规工具，并根据发布设置开放目录启动或独立工具。执行时重新检查启用状态、当前版本和依赖状态。只读发现可用于推荐流程，已有实例可查询或显式终止。工作流选择及工作台启动入口拒绝带 agent 发起身份的调用，避免绕过手动选择。

##### 会话工作流指令

```markdown
This conversation is bound to the selected published business workflow. Use business_workflow_list to inspect its declared inputs, then business_workflow_start when the user requests execution. Ask for missing required inputs. Selecting a workflow alone does not request execution. For progress questions, query the runId already returned; do not start again. Starting suspends further model steps. The conversation remains pending without model polling while the workflow runs or waits for human review. Approval resumes engine execution automatically; saved completion or failure evidence resumes this conversation for a final response. Human review is available from this conversation's review card or the workflow page and requires the user's explicit UI action. Event confirmation stays in the workflow page. If the selected version is unavailable, ask the user to reselect it. Only the user can change this binding or return to ordinary chat through the workflow selector.
```

##### 普通聊天指令

```markdown
This conversation is in ordinary chat mode. You may discuss or recommend published business workflows, but cannot start one. Ask the user to manually select a workflow in the conversation workflow selector before requesting execution. Do not change the selection or use another tool or service to bypass it. Existing runs remain active; use their returned runId for progress questions.
```

##### 普通协作模式指令

```markdown
This conversation is in ordinary chat mode. You can use available workflows from the catalog or a dedicated workflow tool only when the user asks you to execute one. For suggestions or discussion, do not start a workflow. Use the returned runId to check progress. Workflows with manual binding require the user to select them first. Human review always requires the user to act in DH.
```

#### Token 影响

普通会话的稳定提示取决于是否开放工作流协作。发现及状态结果进入发起对话。每次结果限制为 64 KiB；超限的状态输出会省略并标记。启动工具立即返回，但发起轮次保持待处理。等待期间不调用模型；重新打开会话恢复跟进，以及反馈已结束流程时，各增加一条模型可见的通知。结果通知先省略过大的输出，必要时再省略步骤详情，使完整消息小于 64 KiB。

#### KV 缓存影响

固定工具说明及参数结构保持稳定。启停或更换独立工具会改变模型可见的工具声明。目录项目和运行数据通过记录在会话中的工具结果提供。

### 工作流分析

#### 模型看到的内容

记录在日志中的用户消息包含节点任务及选中的 JSON 输入；`agent` 节点不获得可执行工具。本包拥有的前缀固定。

##### 分析任务前缀

```markdown
Analyze the supplied business data and return findings, evidence, and uncertainty. You cannot execute system operations.
```

#### Token 影响

每个分析节点创建一个私有 DH 回合，用量取决于说明、输入和所选模型输出。内置传递、模拟待办生成、固定企微读取、审核、等待及路由不创建模型请求。

#### KV 缓存影响

分析消息共享固定前缀。各私有 Session 使用自身输入；跨节点缓存复用取决于提供方。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- 本包尚未实现 MES、SDCC、EIP、台账与报告连接器动作，这些任务保持等待；分析 worker 无法代替它们执行操作。
- 人工角色与等待回执使用 DH 本机认证；企业身份、角色成员关系及已认证的上游回调需单独接入。
- 失败或结果不确定的任务不自动重试。工作流工具仅允许本地对话调用，且只能查询或终止由该对话启动的实例。分布式启动去重与任意 BPMN 导入需另行实现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

[Flowable 决策](../../../.agents/notes/implemented/feature/2026-11-02-flowable-business-execution.zh.md)负责执行及工具限制；[工作台决策](../../../.agents/notes/implemented/feature/2026-11-02-business-workflow-workbench.zh.md)负责模块位置与手动预览。工具每次调用都读取权威目录，不注册每个发布版本的缓存。引擎使用已保存的确切定义编号；没有需要不变量伴随插件核对的独立运行时缓存投影。

包内测试覆盖草稿和生命周期释放。构建后的浏览器用例验证表单启动、审批和运行历史。Flowable 测试使用隔离租户，通过 `DSH_FLOWABLE_TEST_URL` 和 `DSH_FLOWABLE_TEST_PASSWORD` 启用。

</details>
