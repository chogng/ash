# 配置系统

> 本文拥有用户配置、目录配置、作用域合并和运行时生效点。实现见
> [`ash-config`](../crates/config/src/lib.rs)。目录能力的长期语义见
> [`environment-access.md`](environment-access.md)。

## 结论

配置表达“期望什么”，领域管理器维护“当前实际可用什么”，App Server 在安全点冻结“这次执行
能使用什么”。三者不能合并成一个状态。

```text
Desired configuration
    User Config + Dir Config + Session/launch inputs

Operational state
    Plugin / MCP / Skill / Hook / provider managers

Runtime snapshot
    App Server freezes one exact generation for a Turn or request
```

目录配置只是来源意图。读取它需要 `LoadConfig`，发现其中的 Skill、MCP、Hook 或 Plugin 还需要
各自的来源能力；目录文件不能给自身增加 capability、绑定凭据、安装包或放宽沙箱。

## 权威分布

| 所有者          | 拥有                                                                                                                                                       | 不拥有                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| User Config     | Agent 默认值、Provider、MCP、Skill source、Plugin request、Hook、Tool Search、execution policy、目录权限、Git 自动获取，以及前端自有的 `gui`、`tui` 键值表 | secret、live connection、已安装包、运行健康状态，以及 `gui`、`tui` 字段含义 |
| Dir Config      | 目录提供的 Agent/MCP/Skill/Plugin/Hook 意图和只收紧的执行规则                                                                                              | 授权、凭据、安装、激活和运行状态                                            |
| Device Settings | TUI/Electron 主题、可访问性、hover、sash 等设备界面偏好                                                                                                    | Agent、Provider、目录权限和运行状态                                         |
| Secret Store    | opaque secret bytes                                                                                                                                        | 配置类型、OAuth 流程和作用域决定                                            |
| 各领域管理器    | 实际安装、连接、激活、健康状态和生命周期                                                                                                                   | 用户配置正文                                                                |
| App Server      | 组合不可变快照并选择生效点                                                                                                                                 | 重新拥有各领域状态                                                          |

## 用户数据目录与迁移

[`find_ash_home`](../crates/utils/home-dir/src/lib.rs) 优先读取 `ASH_HOME`，否则使用当前机器的 `~/.ash`。
Rust 与 Electron 在进程启动时解析根目录，显式传给子进程。SSH 不转发本机值，远端独立解析。
`resolve_path` 要求绝对路径，解析已有目录链接，允许尚未创建的末级目录，由数据所有者创建。
空值、相对路径、普通文件、悬空链接、祖先不可访问或无法确定默认用户目录时都会报错。
`profile_root` 指已选中的目录，不追加 `profiles/default`。

原来使用 `~/.ash` 的用户无需迁移。将旧环境变量 `ASH_PROFILE_ROOT` 改名为 `ASH_HOME`，
保留原绝对路径，两者同时设置会报错。远端发现旧版 `remote-server` 数据目录而未设置 `ASH_HOME` 时，
启动错误会显示旧路径。要继续使用旧数据，在远端将该路径指定为 `ASH_HOME`。
要迁入默认目录，先停止两处服务并备份已有数据，按各组件规则处理冲突，不能直接合并数据库、凭据或插件状态。
验证新目录后再移除旧目录。运行 `just test ash-utils-home-dir` 检查路径与迁移规则。

## 用户配置

`ConfigStore` 使用 `<profile>/config.toml` 保存通用设置，并使用同目录的 `hooks.toml` 保存 Hook 声明。
两份文档形成共享快照，SQLite 保存 revision、generation 和命令回执。修改命令携带
`commandId + expectedRevision`：

- revision 不匹配时拒绝写入；
- 同一命令重放返回原结果；
- 每条命令仅替换它拥有的 TOML 文件，沿用与回执绑定的可恢复提交流程；
- 成功提交只影响后续安全点，不改写已经冻结的 Turn。

`ConfigStore` 在内存中保留已提交的不可变快照，快照与 revision 一起发布，较早的读取不能覆盖
较新的提交。严格读取和修改命令仍会拒绝损坏的 TOML；运行时协调读取已提交快照，不把尚未
通过校验的编辑当成新配置，因此不会阻塞 Plugin、Connector 或 MCP 的独立状态更新。

`config.toml` 顶层使用 `schemaVersion` 标记文件格式。读取旧版本或无版本的历史文件时，Config 只执行已登记且无歧义的迁移，完成严格校验后原子重写为当前版本；历史字段和当前字段同时出现、未登记字段、过新版本或低于最低支持版本都会拒绝启动。v2 的 `agent.preferredModel`、`agent.preferredReasoningEffort` 会分别迁到 v3 的 `agent.model`、`agent.modelReasoningEffort`。`workspaceTrust` 只转换路径仍存在、旧身份与路径一致的 `trusted` 项，并为它生成当前目录身份，其他项不落盘。v12 升级到 v13 时移除 TUI 已退役的任务模式快捷键和状态栏项。
v6 将旧 `xai-subscription` 模型引用和提供商配置迁到 `xai`。模型引用只包含供应商与型号；当前接入方式由可用凭据决定，订阅账户就绪时优先订阅，退出后使用已保存的 API key。旧的 OpenAI 与 Kimi 模型引用不改名；切换后型号不在有效目录中时，需重新选择。
v8 将 BigModel 与 Z.AI 的 GLM 模型引用统一为 `glm`，保留四条连接和各自凭据，并移除旧的 `activeConnections` 选择字段。

v14 将 BigModel 和 Z.AI 拆为独立供应商，连接 ID 和凭据不变。旧 `glm` 模型选择、收藏和缓存会清除。需要继续使用 GLM 时，重新选择 BigModel 或 Z.AI 下的型号。

用户文档的主要 section 是 `agent`、`gui`、`tui`、`connections`、`mcp`、`skills`、`plugins`、
`toolSearch`、`execPolicy`、`directoryGrants`、`permissions`、`network` 和 `git`。Config 保存非敏感引用，不保存
API key、OAuth token、authorization header 或 refresh 状态。

`[network]` 控制 App Server 内置的模型、远程 token 预检、鉴权、图片和通话请求。缺省允许所有主机；`allowedHosts` 只接受完整的小写主机名或 IP 地址，不支持通配符。空数组禁止这些出站请求。修改文件后，App Server 会热更新策略，撤销不再允许的在途 HTTP 请求并停止其响应体读取，同时结束对应的 WebSocket 与通话会话。命令执行的网络审批仍由 `execPolicy` 管理。

```toml
[network]
allowedHosts = ["api.openai.com", "github.com"]
```

Git 自动获取由 App Server 对已授权可修改的仓库逐个调度，Desktop 和 TUI 共用一份 `[git]` 配置。默认关闭；`autofetch` 可设为 `"off"`、`"default"` 或 `"all"`，`autofetchPeriod` 是 1–86400 秒，默认 180 秒：

```toml
[git]
autofetch = "default"
autofetchPeriod = 180
rebaseWhenSync = false
```

`rebaseWhenSync` 控制同步（先拉取再推送）的整合策略，默认 `false`。设为 `true` 时同步强制使用变基；关闭时遵循 Git 的 `branch.<分支名>.rebase`、`pull.rebase` 和 `pull.ff`，不补默认合并策略，分叉且未配置策略时由 Git 拒绝继续。普通拉取不读取这个同步偏好，直接遵循 Git 配置；显式“拉取（变基）”和“同步更改（变基）”强制变基。Git 的 `pull.ff` 在普通拉取中仍生效，显式变基优先于 `pull.ff=only`。设置 UI 的 Extensions → Git 页面也提供 `Git: Rebase When Sync` 开关，默认关闭，可恢复默认值。开关直接读写共享 profile 的 `[git]`，不写入 Desktop 的展示设置。

Desktop 旧的 `git.autofetch` 和 `git.autofetchPeriod` 设备设置只用于一次性迁移，后续通过 `config/read` 和 `config/update` 读写 `[git]`。

图形界面的主题选择和编辑器排版由图形界面解释根级 `[gui]`：

```toml
[gui]
theme = "system"
interfaceFontFamily = "sans-serif"
interfaceFontSize = 13
editorFontFamily = "monospace"
editorFontSize = 13
editorLineHeight = 20
```

`theme` 使用内置主题入口、用户主题 ID 或 `system`。`interfaceFontFamily` 和 `interfaceFontSize` 控制 Workbench 导航和设置页等界面文字；`editorFontFamily`、`editorFontSize` 和 `editorLineHeight` 只控制编辑器。字体族可用 `monospace`、`sans-serif`、`serif` 或具体字体名称，字号范围为 6–96 px，编辑器行高不能小于字号且不能超过 192 px。这些默认值、校验和生效方式都属于图形界面，不进入 Config 或 App Server 的领域类型。

TUI 独立解释根级 `[tui]`，其中保存主题、屏幕模式、输入模式等界面设置；字段含义见 [TUI 配置说明](../crates/tui/README.md#tui-主题文件)，fullscreen 与 inline 的交互见 [LAYOUT.md](../crates/tui/LAYOUT.md#屏幕模式配置)：

```toml
[tui]
theme = "ash-code-dark"
screenMode = "fullscreen"
inputMode = "standard"
```

Config 和 App Server 将 `[gui]`、`[tui]` 作为不透明键值表保存，不校验字段含义。更新任一表时，
前端必须先读取当前值、保留自己不认识的键，再携带 `expectedRevision` 替换完整表；两个表彼此独立。

### 配置校验与变更通知

[文件 Schema](../crates/config/schema.json) 从 `UserConfigDocument` 生成。只有启用 `schema` 特性才加载生成依赖。
字段或版本变化后运行 `just generate-config-schema` 和 `just test ash-config-schema`。
跨字段与外部身份仍由运行时检查。连接在保存、导入和严格读取时都须通过 `ProviderConfigRegistry` 校验。
损坏的外部编辑会使严格读取和命令失败，已提交快照、revision 与默认模型保持原值。

`ConfigStore` 在提交时同步更新内存快照并通知订阅者。外部编辑和跨进程提交每 100 ms 检查一次，
连续 5 秒没有变化后改为每 500 ms 检查一次。用户文件 v2 的 Issue 配置只保留 `issues.autoRefreshMinutes`。

[功能开关](../crates/features/src/lib.rs)只接受登记的键，显式 `false` 优先于默认值。
`codeMode`、`queue` 和 `chatMemories` 默认开启，`analytics` 和 Code 的 `memories` 默认关闭。
`config/read` 返回生效值与来源，`config/update.features` 整体替换覆盖，`null` 清空覆盖。
开关不授予操作权限，已提交命令重试时不重新解释开关。

`[agent.timeContext]` 仅在 Profile 设置，`mode` 可选 `off`、`date` 或 `time`，默认 `date`，
`timeZone` 省略时使用宿主时区，详见[时间参照](../crates/docs/agent-wait.md)。
`[messageBoard]` 默认使用本地存储，[远端配置](../crates/docs/extensions.md#远端客户端)在所属 App Server 重启时生效。

## Agent 调试日志的详细记录

IDE 的「设置 → 聊天 → Agent 调试日志」将详细记录偏好写入当前 App Server 配置文件
`config.toml` 的 `[agent.trace]`。远程连接修改远端配置。启用时须填写 App Server 所在机器上的
绝对目录路径，只有本地连接支持选择目录。关闭记录可保留原目录，执行历史仍正常保存。

```toml
[agent.trace]
enabled = true
directory = "/absolute/path/to/recordings"
```

设置页分别显示已保存的配置、当前记录状态和待重启提示。外部配置改变后，须刷新才能保存。
配置由 `config/read` 与带 revision 的 `config/update.trace` 管理，不写入前端 `settings.json`。
记录器由 profile runtime 创建，所有目录 host 共用该记录器。
修改只在重启拥有 Thread 的 App Server 后生效，不中断进行中的 Turn。重开窗口可能复用原后端。
没有 `[agent.trace]` 时沿用启动环境变量 `ASH_ROLLOUT_TRACE_ROOT`；一旦显式保存配置，即以该配置为准，
关闭记录也覆盖环境变量。`config/update.trace = null` 写入显式关闭，避免重置操作重新启用环境变量。
记录范围、大小上限和缺失证据的语义见 [Agent Debug Logs](chat-session-inspector.md#agent-debug-logs)。

## 模型接入配置

用户文件以 `connections` 保存接入，模型选择以厂商＋模型 ID 表达，两者独立。保存、导入和严格读取配置时，Config 使用 `model-provider-info` 的接入声明校验连接；未知供应商返回 `UnknownProvider`，不会等到模型调用时才报错。保存失败不提交新的快照、revision 或默认模型。

自定义兼容端点仍受支持，但必须使用具有完整 `custom` 声明的自定义接入，或已声明的 `openai-compatible` 接入；只为未知供应商填写 base URL 不能注册它。公共 registry 接口也允许宿主先注册插件定义，再合并其配置；这不意味着配置文件能凭一个陌生 ID 加载插件。声明和注册边界见 [`model-provider-info`](../crates/model-provider-info/README.md#公共模型)。Ollama 和自定义接入使用用户指定的模型 ID，不按型号名称排除供应商。

## 供应商默认模型

主 Agent 使用 `[agent.model]` 中的 `provider`、`model` 选择模型；可选的 `[agent] modelReasoningEffort` 指定当前型号的推理强度。切换默认模型时，配置服务将原型号的显式选择保存在 `[agent.otherModelReasoningEfforts.<provider>]` 下，以完整型号 ID 为键，并恢复目标型号的选择。没有保存记录或当前接入不支持该档位时，使用目标型号的目录默认值。目录也没有默认值时，省略该请求参数。清除某个型号的偏好不会清除其他型号的选择。

桌面端 Code 和 Chat 分别按主机、厂商和型号记住在输入框选择的档位。新建 Code 对话时，显式工作区和个人默认设置仍然优先。输入框的选择随本次请求发送，不修改后端的默认模型配置。

会话标题、[活动标题](#执行卡片的活动标题)和会话回顾在自动模式下使用当前会话供应商的[轻量模型候选](../crates/model-provider-info/docs/model-template.md#轻量模型)。Ash 按当前连接声明的顺序选择首个可用模型。切换供应商后，自动选模跟随新的供应商。

「个人资料」中的「Token 活动」把这三类后台调用计入总用量和按模型统计。「按用途统计」分别列出主对话和各项后台任务的调用次数、Token 总量和占比。占比只计算供应商已报告的 Token。后台调用不计入当前对话的上下文占用。

用量按服务器单独保存。归档或删除会话后，已记录的用量仍计入统计。用量记录只包含完成时间、访问范围、用途、供应商、模型和 Token 数量，不含会话标识或对话内容。升级时会迁移已有用量，无法恢复此前已删除或从未记录的消耗。

会话标题和回顾可在设置中分别指定模型，也可在用户配置中填写 `[agent.threadTitleModel]` 和 `[agent.threadRecapModel]`。两项都支持 `provider`、`model` 和可选的 `reasoningEffort`。省略推理强度时优先使用模型支持的低成本档位。以下示例只指定会话标题模型。

```toml
[agent.threadTitleModel]
provider = "openai"
model = "gpt-6-luna"
reasoningEffort = "low"
```

手动指定其他供应商时，相关任务内容会发送给该供应商。指定的模型调用失败后不会改用其他模型。自动模式没有可用候选时，会话保留首条消息预览，自动回顾跳过本次生成。手动执行 `/recap` 会提示需要可用模型。

升级到配置格式 15 时，Ash 移除旧的全局轻量模型选择，保留各任务已单独指定的模型。未指定模型的任务恢复自动选择。

代码审查使用可选的 `[agent.codeReviewModel]`，未指定时跟随当前会话模型。审批审查和提交说明分别使用独立的 `approvalReviewModel`、`commitMessageModel`。

在 Code 和原生 Chat 的会话视图选择「自动」时，可以在用户配置中按优先顺序填写候选模型。

```toml
[agent]
autoModelCandidates = [
  { provider = "openai", model = "gpt-6-luna" },
  { provider = "openai", model = "gpt-6.1-sol" },
]
```

首轮选择第一个接入已就绪、明确支持工具及所附媒体、输入预算足够的候选。没有合适的候选时，使用该 Thread 的 Agent 模型或配置默认模型。后续回合复用最近一次自动选中的模型。当前候选无法满足上下文、媒体或推理档位需求时，Ash 会尝试列表中排在它后面的候选。回合接受时保存所用模型和路由结果，排队消息在实际发送时选型。手动选模始终对当前发送生效。列表中的每个提供商都可能收到消息及附件。

`approvalReviewModel` 可独立指定 `connection`、`model` 和 `reasoningEffort`。自动选择时，ChatGPT 订阅
使用 `codex-auto-review`，OpenAI API 使用 `gpt-6-luna`，均使用 `low`；不继承主模型的推理强度。
其他提供方保留自己的审核默认值。配置和连接约束见 [审核模型选择](guardian.md#审核模型选择)。

保存供应商配置时，若 `agent.model` 尚未设置，Config 从内置模型目录中选取该供应商
首个 `ProviderApi` 模型，并与供应商配置一起持久化。已有选择保持不变，包括新增其他供应商时。
没有内置 API 模型的连接不生成模型 ID。保存过程不请求模型列表，也不验证远端调用权限。
重新保存旧连接可以补齐缺失选择；目录顺序后续变化不会改写已经保存的模型。
订阅登录使用 `EnsureProvider` 仅登记内置提供商，不按 API 模型生成默认选择；用户随后可在 `/model` 中选择订阅模型。

## 默认执行权限

Profile 的 `[agent.execution]` 管理普通对话和内置 Symphony 的默认权限。

```toml
[agent.execution]
approvalMode = "manual" # manual | auto | bypassPermissions
commandFileAccess = "directoryWrite" # readOnly | directoryWrite
commandNetworkAccess = "denied" # denied | allowed
```

显式的 Turn 或工作流批准模式优先。已开始的 Turn 保留冻结值，重载只更新新准备的命令，
默认值变化使旧策略版本失效。受管网络规则和目录授权仍独立生效，撤销授权不终止已运行的进程。
模型请求和工作流 Hook 沿用各自的网络与执行策略。

## 执行卡片的活动标题

Chat 和 Code 先显示本地执行摘要，例如「已运行 2 条命令」。生成成功后，卡片原位换成活动标题。没有可用模型、请求超时或生成失败时，卡片保留执行摘要。打开历史对话不会触发生成。

活动标题仅在用户 `config.toml` 中配置。省略整段时使用以下默认值。

```toml
[agent.activity_title]
mode = "auto"
reasoning_effort = "low"
```

| `mode`      | 行为                                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| `"auto"`    | 优先使用本轮供应商的活动标题专用模型。未指定时按当前连接声明的顺序选择首个可用的轻量模型。没有候选时保留摘要。 |
| `"off"`     | 只显示执行摘要，不调用模型生成活动标题。                                                                       |
| `"current"` | 单独调用本轮对话使用的模型，可能增加费用。                                                                     |

只有需要覆盖某个供应商的自动选择时，才需要添加对应分段。以下示例仅对供应商 ID 为 `openai` 的回合生效。

```toml
[agent.activity_title.providers.openai]
model = "gpt-6-luna"
```

活动标题独立使用 `reasoning_effort`，不继承会话标题模型或主对话的推理强度。模型不支持指定档位时，优先选择可用的低成本档位。指定模型调用失败时保留摘要，不会改用其他模型。

生成标题时，后台请求使用当前语言、一小段公开对话和最多三条工具操作提示。请求不携带工具，也不会在执行卡片中增加一行。

## 上下文压缩

`[agent.context]` 是共享后端的开发调试配置，所有客户端共用。正式界面不展示或提供压缩模式选择；
开发构建可通过 `/debug-context` 查看生效模式与内部预算。默认分层摘要：

```toml
[agent.context]
mode = "summary"
summaryTokens = 8192
recentTokens = 16384
```

长任务可以选择保存进度后换窗口：

```toml
[agent.context]
mode = "handoff"
bufferTokens = 16384
stateTokens = 8192
```

两种 mode 的字段不能混用；token 数必须在 1–1,000,000 之间，`stateTokens` 不得超过
`bufferTokens`。具体模型窗口仍会进一步限制摘要、交接输出和近期原文的容量。窗口太小，或用户输入
本身已超过预算时明确报错，不借缓冲继续普通任务。

`config/read.context` 返回当前配置，`config/update.context` 整体替换该策略；`null` 恢复默认。
配置只作用于新接受的 Turn。子任务和 Goal 自动续跑继承父执行的冻结策略。目录配置不能覆盖它。
模型输出预留用于一次输出，安全余量用于计数误差；交接缓冲用于保存进度，三者不会变成“到 90% 后
还能继续到 95%”的弹性开关。实际阈值以 `/usage` 的“上下文”页显示的 token 数及百分比为准。

策略取舍、边界和失败语义见[上下文系统](core-context.md#automatic-compaction)。

`[agent.context]` 可设置 `contextWindowAsToolOutput = true`，默认关闭。启用后，Core 在当前 Turn
输入前以 `agent_thread_hint` 工具调用与结果对提供 Agent、Thread 和上下文窗口身份。该提示只用于
模型输入，不执行工具，不写入任务历史，不改变模型窗口、摘要或输出预算的默认值。策略随 Turn
冻结，分支与恢复沿用已有策略；提示使用当前分支身份。

## 目录配置

`DirConfigStore` 读取目录中的 `.ash/config.toml`。Hook 声明通过 `DiscoverHooks` 读取 `.ash/hooks.toml`。
Host 在文档之外提供 `DirId` 与内容
revision；文件不能选择自己的身份或 generation。目录文件中的 Agent 字段同样使用 `model` 和 `modelReasoningEffort`；旧字段需要由目录文件所有者改名，读取过程不会修改受版本控制的目录文件。

由用户目录权限决定的配置来源在每次解析时检查当前 `LoadConfig`，不是在启动时固定是否加载。
首次授予后无需重启即可加载；撤销后停止读取该文件，并从后续模型选择和环境执行规则中移除
该目录的覆盖。Host 显式配置的来源仍由 Host 授权。

```rust
pub struct DirConfigDocument {
    pub agent: DirAgentConfig,
    pub mcp: DirMcpConfig,
    pub plugin_requests: DirPluginRequests,
    pub skills: DirSkillsConfig,
    pub exec_policy: DirExecPolicyConfig,
}
```

目录声明（包括独立文件中的 Hook）使用 `dir:<dir-id>:` namespace。它可以请求 Provider 已存在时的模型默认值、无凭据的 MCP
声明、Skill source、Plugin package、Hook 和执行约束，但不能：

- 写入 User Config；
- 给目录增加 capability；
- 选择 credential；
- 安装或启用 Plugin；
- 建立 MCP 连接；
- 执行 Hook；
- 使用 `AllowUnsandboxed` 放宽执行策略。

Hook 的配置示例、事件目录和浏览方式统一见 [Hooks crate](../crates/hooks/README.md)。

## 目录权限

`DirectoryGrantsConfig` 按 `DirId` 保存明确的 `Capability` 集合。缺失条目表示没有持久授权；系统不
保存 `Trusted / Restricted` 或目录级 Trust。

```text
config/directoryGrants/list
config/directoryGrants/read
config/directoryGrants/set
config/directoryGrants/forget
```

持久授权的协议 DTO 与 CRUD 由 config owner 管理；environment 只负责运行时 Grant 和撤权后的同步。
当前文件格式为 v11，目录配置使用 `[directoryGrants]`，回执命令使用 `setDirectoryGrant` / `forgetDirectoryGrant`。
升级旧版本时一次性转换历史配置键和 SQLite 回执标签，保留细粒度集合、显式空集合和回执身份；
当前格式不接受旧配置键，正常命令解码不接受旧标签。无版本的旧 `workspaceTrust` 继续走既有的一次性迁移，
不会把当前 capability 集合重新压成布尔信任状态。

产品宿主通过 `directoryGrantsHost: { version: 1 }` 声明目录授权管理能力；后端仍检查连接是否为可信产品宿主，
Web 业务连接不能据此获得授权。旧 `config/dirPermissions/*` 方法已移除，旧 `dirPermissionsHost` 字段不授予宿主能力。
客户端和后端必须匹配生成协议的 schema 指纹，旧产品连接在初始化兼容检查时失败，不回退到旧方法。

`set` 接受完整 capability 集合，而不是一个 `trusted` 布尔值。App Server 将配置解析为 `Grant`，
动作入口再为具体 Permission 取得 `Authorization`。Config 不签发 Authorization，也不执行动作。

## 合并与来源

```text
BuiltInDefaults
  + UserConfig
  + DirConfig
  + SessionSettings
  + LaunchOverrides
  constrained by SystemRequirements
  = ResolvedConfigSnapshot
```

这不是递归对象合并。每个字段必须明确来源、merge/replace/clear 语义、provenance 和生效点。

| 配置                           | 来源                          | 关键规则                                          |
| ------------------------------ | ----------------------------- | ------------------------------------------------- |
| Agent model                    | User、Dir、Session、launch    | 只影响下一次模型安全点                            |
| Tool Mode                      | User、StartTurn override      | Turn 接受时冻结                                   |
| Context compaction             | User                          | Turn command receipt 冻结，子任务和 Goal 续跑继承 |
| Provider endpoint              | User、Host                    | Dir 不能替换认证或网络边界                        |
| MCP / Skill / Plugin / Hook    | User、Dir                     | Dir 只提供待处理意图；领域管理器决定实际状态      |
| Execution policy               | Host、Organization、User、Dir | Dir 只能保持或收紧                                |
| Directory permissions          | User、Organization、Host      | Dir Config 无权自授                               |
| TUI/Electron device preference | Device Settings               | 不进入 Agent runtime snapshot                     |

目录来源未获得对应能力时，解析结果保留其待处理意图和诊断，但不会静默激活。运行时协调失败只
更新实际状态，不回滚用户期望。

## 生效点

| 变化                                | 生效时机                                                     |
| ----------------------------------- | ------------------------------------------------------------ |
| 模型与 Tool Mode                    | 下一次模型请求或 Turn 创建                                   |
| MCP / Skill / Plugin / Hook catalog | 各管理器完成协调后，由新 generation 发布                     |
| 目录权限                            | 新 Grant 发布后；撤销会使旧 Authorization 失效并停止依赖资源 |
| execution policy                    | 每次动作评估与 IO 前重查；策略改变后停止旧授权继续执行       |
| TUI/Electron device preference      | 对应 Renderer 服务自己的更新周期                             |

Turn 的模型与执行快照在创建时冻结。权限 owner 在动作评估及 IO 前检查当前硬约束；策略版本改变
会阻止旧授权继续执行。用户明确选择保存精确规则时，Core 记录策略版本更新，允许对应调用继续。

配置监听订阅后会应用一次当前状态，覆盖初始装配与监听启动之间的变化。各领域协调失败保留
自己的待处理更新，不跳过其他领域。`grep/index/disableAndDelete` 只修改 grep 后端和索引，不重建目录执行策略，重复
调用或命令重放也不改变已经加载的目录规则。

## 文件与接口

```text
<profile>/
├─ config.toml
├─ hooks.toml
└─ state.sqlite3

<dir>/.ash/
├─ config.toml
└─ hooks.toml
```

公共类型使用 `DirConfigDocument`、`DirectoryGrantsConfig` 等完整名称，因为它们跨模块表达具体配置
种类。进入 `dir_config.rs` 或目录权限模块后，私有变量使用 `dir`、`permissions`、`revision`，不再
重复 `directory_configuration` 一类上下文限定词。

## 不变量

- 一个 scope 内同一份期望状态只有一个 authority。
- 配置提交成功不等于 Plugin 已激活、MCP 已连接、Skill 已可用或 Hook 已执行。
- 目录配置不能扩大 capability、credential scope、policy 或 sandbox。
- Secret 不进入 TOML、日志、索引或协议快照。
- 已冻结的 Turn 不随可变配置漂移。
- Config 使用 `Dir` 与明确权限，不重新引入 Workspace 身份或目录级 Trust。
- 配置迁移必须先完成完整校验再替换原文件；失败时保留原文件并阻止运行时启动。

## Agent permission ownership and policy ceilings

Directory grants retain all 15 independent capabilities. Workspace trust owns their selection and
persistence; language, watcher, repository, configuration and discovery services consume their own
capabilities. Language execution requires both `useLanguageServices` and `executeCommands`.
Watching requires `watchFiles`; code indexing and retrieval require `searchFiles`. Removing those
capabilities retires the associated consumers instead of treating command execution as a directory
trust flag. Agent file and process policy does not replace the editor's document and save owner.

`permissions.defaultProfile` selects `:readOnly`, `:workspace`, `:fullAccess`, or a named entry in
`permissions.profiles`. Named profiles can extend another profile and supply `fileSystem`, `network`,
`hostRead` and relative `paths` rules. Inherited path ceilings accumulate; an allow rule cannot
reopen a denied path. A selected profile constrains Agent reads, edits, patches, searches and process
execution, including approved actions. Without a selected profile, the existing command defaults
remain defaults; exact action approval can still authorize the established escalation path.

For example:

```toml
[permissions]
defaultProfile = "restricted"
[permissions.profiles.restricted]
extends = ":workspace"
hostRead = "grantedRoots"
[[permissions.profiles.restricted.paths]]
pattern = "secrets"
access = "denied"
```

`permissions.approvalPrompts` controls `commands`, `fileMutations`, `sandboxRetries`, `network`,
`mcp`, and `permissionRequests`, all enabled by default. A disabled category rejects an action
that needs its prompt before Manual, Auto or Bypass can grant it. Effective profiles, path rules,
directory capabilities, temporary grants and managed source information are supplied to the model
and approval reviewer through the same owning policy.

Administrator ceilings are loaded separately from `/etc/ash/requirements.toml` on Unix and the
OS ProgramData `Ash/requirements.toml` path on Windows. This file is not part of user or directory
configuration and no user configuration command writes it. It can constrain `maximumFileSystem`,
`maximumNetwork`, `hostRead`, `paths`, execution `rules`, `allowedApprovalModes`, and
`approvalPrompts`. Managed rules cannot grant unsandboxed execution. Unix requires root ownership
and protected ancestors; Windows requires administrator/System ownership and a protected writable
namespace. Untrusted, malformed or oversized input fails closed. Source changes take effect when
the host is restarted.

`request_permissions` creates a real Core interaction for local directory capabilities and exact
network host names. Model arguments use `duration`, `directories`, `network_hosts`, and `reason`.
The Agent can request `readFiles`, `writeFiles`, `executeCommands`, `browseFiles`, and `searchFiles`;
service discovery remains with its host owner. The user may grant any subset or shorten Session to
Turn. The issuer retains opened directory identities across the approval wait, rejects changed
policy or identities, and issues revocable transient leases. Empty responses grant nothing. Turn
completion retires Turn leases; closing the Session retires Session leases. These decisions never
write persistent directory grants or widen an explicit profile or administrator ceiling.

Action approval can offer `approveForSession` or `approveAndSaveRule` in addition to one-time
approval. The UI displays exact materialized program arguments when present. Reuse is bound to the
semantic action digest, capabilities, source and permission revision. Saved approval writes an
exact-digest/source execution rule, followed by a durable, explicit policy continuation for that
Turn; it does not save a wildcard command prefix. Required sandbox and path/network ceilings remain
in force after every approval, and live policy is checked again before IO begins.

The execution protocol is version 6. Each remote operation carries environment-relative caller
ceilings, intersected with that host's immutable root and administrator requirements. Process
idempotency and file upload commit bind the whole effective snapshot. Paths are scoped to the
remote environment, not interpreted as local workspace paths. Managed networking forwards exact
proxy-observed destinations through the process operation back to Core and consumes only the
matching reply before opening the upstream connection. Host mode limits and effective constraints
are included in the same permission facts. SSH execution configuration can select `network` as
`denied`, `managed`, or `allowed`; omission retains `denied`. The standalone execution host accepts
an explicit `--network` ceiling. Reusing an environment identity with another root or network ceiling
is a conflict, not an ambient authority upgrade.

Old `config/dirPermissions/*`, `session/dirs/permissions/set`, host capability names and live
`dirPermissions` configuration/command aliases are removed. Schema 11 reads `directoryGrants`.
Historical artifacts at schema 10 or below are upgraded once, including stored command receipts,
without changing receipt identities or revisions. A current artifact using old names or competing
old/new grant authorities is rejected. Old protocol peers fail version or schema negotiation.
Configured continuous path restrictions require a supporting kernel backend; unsupported backends
reject them rather than replacing them with a preparation-time snapshot. macOS validation does
not establish Windows/Linux or PSEC runtime coverage.
