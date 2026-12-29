# Agent 扩展

Core 提交 Thread 和 Turn 的状态变化并执行工具，App Server 负责组合扩展和转换产品协议。
`crates/ext/` 中的扩展通过进程内 Rust 接口提供能力，不能自行签发执行授权。

本文介绍进程内接口。面向 TS/JS 和独立 Rust 程序的[扩展架构](../../docs/editor-extensions.md#共享接入与语言适配的-crate-边界)
另行定义 SDK、进程隔离和跨进程协议。迁移可选能力时，仍须保留 Core 的状态提交和最终授权职责。

## 职责

| 目录                          | 当前职责                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ext/extension-api`           | 按身份注册贡献、提示与上下文、续跑、工具与 MCP 生命周期、审核接口、Session/Thread/Turn 临时状态                     |
| `ext/agent`                   | 根 Agent 与子 Agent 的角色选择、能力范围、工具定义、启动和等待编排                                                  |
| `ext/agent-message-board`     | 同一 Agent 树共享的领域接口、工具、本地存储和未读确认                                                               |
| `agent-message-board-client`  | 远端读写、树范围凭据和当前 Turn 的 SSE 接收                                                                         |
| `agent-message-board-host`    | 选择并注册消息板后端，绑定 Thread 树、Turn 与时钟，清理已删除 Session 的讨论数据                                    |
| `ext/workflows`               | 执行 [`/team` assignments](../../docs/workflows.md#team-workflow)，保存进度、报告与回执，协调委托的启动、恢复与取消 |
| `ext/goal`                    | Goal 工具、目标提示、续跑条件与重启恢复；通过 Core 的原子入口创建 Turn                                              |
| `ext/queue`                   | 消息持久化、FIFO、领取租约、交付结果、空闲唤醒与队列展示                                                            |
| `ext/guardian-reviewer`       | 严格审核协议、结果绑定、并发上限、异步任务、超时、取消和暂时性失败重试                                              |
| `ext/guardian-v2`             | 配置解析、隔离的模型适配、审核扩展安装；模型没有工具调用能力                                                        |
| `ext/history-notes`           | 当前 Thread 的历史检索与读取，以及可跨重启保存的任务笔记                                                            |
| `ext/image-generation`        | 图片生成与编辑、服务调用、Thread 内图片引用和原子文件发布                                                           |
| `ext/git-attribution`         | 按宿主策略贡献 Git 提交署名和 PR 说明；不授权提交、推送或创建 PR                                                    |
| `ext/sleep`                   | 模型侧计时等待，复用运行时的截止与取消机制                                                                          |
| `ext/items`                   | 文本、搜索来源、图片路径和等待结果的结构化数据与边界校验                                                            |
| [`connectors`](../connectors) | 应用注册、账号路由、原生与 MCP 工具归属、工具集和应用权限判断                                                       |
| `ext/connectors`              | [账号连接与认证](../../docs/connectors.md)，通过所属执行环境的文件接口读取声明                                      |
| `ext/mcp`                     | [MCP 宿主接入](../../docs/mcp.md#宿主接入与调用校验)、会话、工具绑定与调用租约                                      |
| `ext/skills`                  | [Skill 的选择、加载和目录刷新](../../docs/skills.md#5-运行时分工)                                                   |
| `ext/memories`                | [记忆检索、引用读取和授权保存](../../docs/app-server/api.md#memory)                                                 |
| `ext/web-search`              | 网络搜索与结构化来源                                                                                                |
| `ext/advisor`                 | [顾问咨询](../../docs/app-server/api.md#advisor)的问题校验、调用次数限制和结果返回                                  |

## 注册与生命周期

宿主通过 [`ExtensionRegistryBuilder`](../ext/extension-api/src/registry.rs) 注册实现，调用 `build()` 生成注册表。
同类同名的贡献在原位置替换。Skill 激活贡献按注册顺序追加，审核器单独设置。
`from_registry()` 重新组合时共享原来的 [`ExtensionState`](../ext/extension-api/src/state.rs)。
临时状态按 Session、Thread、Turn 隔离。Turn 结束、Thread 归档或 Session 删除时清理对应范围及其子范围。

| 何时调用     | 接口和约束                                                                                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 接受 Turn 前 | [`SkillActivationContributor`](../ext/extension-api/src/contributors.rs) 将选择绑定到确切内容。                                                                                                   |
| 首次模型调用 | [`ContextContributor`](../ext/extension-api/src/context.rs) 提供带版本的临时证据，Core 按低信任数据处理。                                                                                         |
| 每次模型调用 | `TurnInputContributor` 提供标明来源、层级和保留策略的[提示片段](../ext/extension-api/src/fragment.rs)，由 [Core](../../docs/core-context.md) 分配预算。                                           |
| 组装工具     | `ReadOnlyToolContributor` 提供只读工具，`CapabilityToolContributor` 声明所需权限，宿主统一检查并路由。                                                                                            |
| 执行动作前   | `ApprovalReviewContributor` 只返回[审核建议](../../docs/guardian.md#审核模型与并发限制)，最终授权由 `ActionPolicyEngine` 决定。                                                                   |
| 状态变化后   | [`LifecycleObserver`、`ToolLifecycleContributor` 和 `McpLifecycleContributor`](../ext/extension-api/src/lifecycle.rs) 接收已提交的事实或 MCP 生命周期通知。回调不能重入提交锁或否决已提交的事实。 |
| 空闲或续跑   | `IdleContributor` 唤醒调度器，`ContinuationContributor` 在提交锁外通过 Core 的原子入口申请后续 Turn。只有已接纳的 Turn 才交回 Core 执行。                                                         |
| 展示结果     | `ItemContributor` 为获准访问的 Thread 提供结果。[`ExtensionItemStore`](../ext/extension-api/src/items.rs) 每个 Thread 最多保留 64 项，持久历史由 Core 保存。                                      |

`extension/items/list` 保留标题、正文和状态。[`content.type`](../ext/items/src/lib.rs) 区分 `text`、`webSearch`、`image` 和 `sleep`。

## Agent 与目标续跑

宿主只提供已授权目录的快照。`ext/agent` 按会话、委托或工作流入口校验[角色来源、调用方与能力范围](../../docs/agents.md)，
通过 Core 启动子任务、发送消息并等待。等待只跟踪本次选定的子任务，条件未满足时不唤醒模型。
计时等待和子任务等待的参数、取消及成本边界见 [Agent 时间与等待](agent-wait.md)。

`ext/goal` 在每次模型调用前提供目标提示。续跑和恢复使用稳定的命令标识，重复通知不会创建重复 Turn。
审核 Turn 不自动续跑。Agent 通过工具创建或更新目标不构成用户授权，客户端修改由单独的持久事件记录。
任务模式的约束见[分析模式、产品命令与 Goal](../../docs/slash-commands.md#分析模式产品命令与-goal)。

## 消息队列

协议与客户端共用 [`ash-queue-contract`](../queue-contract/src/lib.rs) 的输入、编辑和状态类型。
App Server 校验会话、规范化附件并选择执行目录。[`ext/queue`](../ext/queue/src/extension.rs) 注册空闲唤醒与队列展示，
替换同名贡献时两者都改用新存储。队列通过正常的 Turn 入口交付，不直接调用模型或工具。

- [SQLite 存储](../ext/queue/src/store.rs)按 Thread 保存发送顺序、领取租约、交付结果和去重回执。每个 Thread 最多保留 128 条待交付消息，每条编码后最多 1 MiB。关闭窗口不删除消息。删除 Session 时，待 Thread 停止后清理消息和回执。
- [交付循环](../ext/queue/src/runtime.rs)在本地入队或关闭时立即唤醒。无待处理消息时每秒检查一次其他进程的写入，有待交付消息或租约时每 100 毫秒检查一次。事务、版本和租约防止重复领取。崩溃后先核对原命令回执，已接收的消息不会另建 Turn。
- `queue/edit` 校验版本后可暂停、替换、移动或立即发送。编辑时原文保持暂停。普通发送按先进先出交付。立即发送可移到队首或指定当前 Turn 作为追加输入的目标。目标已结束时不会改为新 Turn。
- 未领取消息可以取消，交付中或已开始的消息走 Turn 中断流程。客户端收到 `queue/changed` 后重新查询 `queue/list`，TUI 不自行出队。

## 工具活动展示

工具所属服务通过 `ToolService::activity` 或 `ToolExecutor::activity` 为每次调用声明 `Read`、`Search`、`List`、`Edit` 或 `Run`，并为前四种声明展示对象。同一个工具可以根据本次参数声明不同动作。App Server 在绑定调用时将声明写入 `ToolCallBinding.activity`，供会话记录和界面使用；工具名不决定展示类别。

TUI 将连续的读取、搜索、列出合并展示为 Explore，单次调用仍显示具体动作；编辑与运行分别展示。活动声明只描述界面文案，不授予权限，也不代替 action 审核。旧记录缺少声明时仍按原工具名显示，恢复调用时的来源校验不依赖此展示字段。

## 已收回的实现

| 旧路径                                                         | 当前归属                                                                   |
| -------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `ext/clock`                                                    | `ext/sleep` 的 `sleep` 工具；后台命令和子任务使用各自的完成条件            |
| `crates/queue`                                                 | `ext/queue`，包括原 App Server `QueueExtension`                            |
| `crates/auto-review`                                           | `ext/guardian-reviewer`                                                    |
| `app-server/src/review.rs`                                     | 模型适配归 `ext/guardian-v2`；授权模式判断归 `core/src/turn_policy.rs`     |
| `app-server/src/server/goal_tool.rs`、Core Goal 提示与续跑策略 | `ext/goal`                                                                 |
| `app-server/src/server/multi_agent_tools.rs`、角色选择逻辑     | `ext/agent`；App Server 仅获取已授权目录快照                               |
| `app-server/src/extensions_connector_runtime.rs`               | `ext/mcp/extensions`；Connector 声明解析归 `ext/connectors/declaration.rs` |

## Agent 共享讨论板

[`MessageBoardHost`](../agent-message-board-host/src/lib.rs) 提供成员、活动 Turn 和时钟。
`BoardBackend` 在本地 SQLite 与远端服务之间切换，工具参数和未读确认规则相同。
本地读取先按游标和首帖索引确定本页话题，再批量查询正文和回复数。单个话题通过主键与回复索引读取。

App Server 默认注册 `board_read` 与 `board_write`。同一 Session 内的根 Agent 和它逐层委托的成员共享讨论板；独立根 Thread、新分叉和其他 Session 各自隔离。默认本地存储已支持同一个 App Server 内的多 Agent 协作，不需要额外消息板进程。调用方 Session、Thread、Turn 来自宿主，模型不能指定。成员参数使用 `spawn_agent` 返回的 Thread ID；`topic` 为消息板根帖的整数 ID。

| 工具与 action                 | 参数与行为                                                                                                |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `board_read: channels`        | 列出频道；可用 `query` 搜索频道名                                                                         |
| `board_read: topics`          | `channel` 必填；列出根帖预览和回复数                                                                      |
| `board_read: posts`           | 可组合 `channel`、`topic`、`author`、`query`；按话题读取时包含根帖和回复                                  |
| `board_read: unread`          | 分页列出当前 Agent 在各频道尚未确认的帖子预览；可用 `post` 读取全文                                       |
| `board_read: post`            | `id` 必填；`offset` 默认 0，`chars` 默认 1000、最多 4000，按 Unicode 字符读取                             |
| `board_write: create_channel` | `channel` 必填；创建频道并订阅该频道的新话题                                                              |
| `board_write: post`           | `channel`、`text` 必填；省略 `topic` 创建话题，指定根帖 ID 则回复；`notify` 可额外通知成员                |
| `board_write: subscription`   | `channel`、`state` 必填，状态为 `on` 或 `off`；指定 `topic` 则修改话题订阅；每个 Agent 只能修改自己的订阅 |
| `board_write: acknowledge`    | `through` 必填；确认自己已读完该帖子 ID 及以前收到的通知，不影响其他 Agent                                |

- 列表按创建序号倒序，接受 `limit` 和 `cursor`；默认 20 项、最多 50 项，返回 `items` 和 `next_cursor`。游标绑定讨论板、操作和筛选条件；未读列表还绑定当前 Agent。游标按最后返回项的序号推进；新增消息不改变后续页的位置。刷新时省略游标。
- 列表中的正文预览最多 200 字符，包含 `total_chars`；完整读取返回 `text`、`total_chars` 和 `next_offset`，读完时偏移为 null。每份成功结果最多 8000 字节，包含 JSON 转义和元数据；缩短页面时同步返回实际继续位置。
- 搜索使用 Unicode 大小写折叠后的子串，查询最多 2048 字节。频道名为 1–128 字节且不含首尾空白或控制字符；正文非空白、最多 65536 字节；显式收件人最多 256 个。
- 读取与写入分别声明 `ManagedStateRead` 和 `ManagedStateWrite` 权限，只能访问消息板领域内的记录。宿主选择本地或远端存储并管理传输和凭据，不向模型授予任意网络或凭据使用权。频道创建、发帖和订阅修改都在同一事务中保存操作凭据；同一 Thread、Turn 与 operation 重试返回原结果，参数变化则报错。Code Mode 同一外层调用内的不同 operation 分别记录。
- 频道订阅通知新话题，话题订阅通知回复。发帖默认订阅该话题；显式退订后再次发帖不会恢复订阅，只有成员自己设置 `state: on` 才会恢复。其他 Agent 不能开启、关闭或恢复成员的订阅。`notify` 不改变订阅，也不能绕过对应频道或话题的显式退订。收件人去重并排除作者，跨树成员在写入前被拒绝。
- 发帖与收件人的未读记录在同一事务中保存。提交后提醒对应收件人刷新，活动 Agent 在下一次准备模型输入时看到更新，空闲 Agent 下次运行时补读。未读总数、最新帖子 ID 和最多 8 条预览跨回合和重启恢复。用 `board_read` 查看完整记录，读取后调用 `acknowledge` 确认。退订会清除对应频道或话题尚未确认的通知；重新订阅只接收之后的新帖。通知以带来源的 Agent 消息提供。
- `created_at` 为宿主时钟的 Unix 毫秒数；未配置时钟时使用系统 UTC，配置时钟失败则写入失败。排序使用持久化序号，因此不受时钟回拨影响。
- 本地后端的持久会话使用 profile 的 `state.sqlite3`，临时会话使用内存。归档保留讨论。永久删除 Session 会关闭本地讨论板并清理帖子、未读、订阅和操作凭据，当前配置选择远端时也会清理本地旧帖。远端地址和凭据环境变量名在首次注册前记录。删除请求将这些地址标记为待清理，后台重试至确认成功；持久 profile 重启时继续重试。
- 不存在的频道或消息、无效话题、重复频道、游标不匹配、越界参数和操作冲突均报告错误。数据库故障不重建或清空已有数据。

### 远端客户端

`agent-message-board-client` 可连接实现以下协议的外部消息板服务；Ash 不提供独立服务，也不编排多个 App Server 共同执行同一任务。在 profile 的 `config.toml` 中选择后端；此选择在 App Server 打开时读取，修改后重启所属 App Server。目录配置不能更改消息板部署或注册成员。未配置时使用本地后端。

```toml
[messageBoard]
type = "remote"
endpoint = "https://boards.example.com"
credentialEnv = "ASH_BOARD_HOST_TOKEN"
```

由可信宿主设置服务的 `ASH_BOARD_HOST_TOKEN`；凭据值不保存到配置或模型输入。运行时依据现有 Thread 事实注册 Session、根 Thread 和成员，取得该树专属凭据后执行读写。外部服务须检查调用方和显式收件人，保证同一 Session 的一个 Thread 不能注册到两棵树。

清理升级前未记录的旧远端消息板时，在同一 profile 的 `config.toml` 中填写旧地址和已永久删除的 Session ID。App Server 启动后核对 Session 目录并跳过仍存在的会话，包括归档会话。清理任务入库后即可移除该段配置。App Server 保留重试任务和成功回执。

```toml
[[messageBoardCleanup]]
endpoint = "https://old-boards.example.com"
credentialEnv = "ASH_OLD_BOARD_HOST_TOKEN"
deletedSessions = ["deleted-session-id"]
```

端点可带路径前缀；客户端在其后附加 `/v1/agent-message-board`。`POST /members` 注册成员，`POST /call` 执行带类型的读写或未读查询，`POST /notifications` 接收 SSE，`POST /delete-session` 删除并关闭 Session。重复删除已关闭的 Session 返回成功。注册和删除使用宿主凭据；读写和通知使用树范围凭据。客户端请求最多 128 KiB，普通响应最多 1 MiB，通知帧最多 16 KiB，单条预览最多 150 个 Unicode 字符。协议类型由 `ext/agent-message-board/src/remote.rs` 定义。

每个活动 Turn 在后台取得未读快照，并在通知或重连时刷新。模型请求只读取已经取得的快照，断线时继续运行。显式调用消息板工具返回真实远端结果。完成、失败、中断、归档和 Session 删除会取消接收。确认已读或退订后会丢弃旧快照并重新订阅。完整正文仍用 `board_read` 获取。接收器限制通知帧和预览大小，复用应用 HTTP 的代理、证书、网络权限与取消策略。

一次多 Agent 任务可用频道组织工作，用话题共享发现、阻塞、接口决定和验证证据。此讨论板按 Session 隔离，不保存跨任务 Team 消息；后者见 [Agent Team](../../docs/teams.md)。讨论板不负责分工、权限授予或验收。任务执行见 [Agent 树](../../docs/core-multi-agent.md) 与 [Team 工作流](../../docs/workflows.md#team-workflow)。

## 历史与任务笔记

- `history_list` 返回条目身份和分页位置，`history_read` 按条目身份读取，`history_search` 返回匹配条目和摘要。
- `notes_list`、`notes_read`、`notes_search` 读取当前 Thread 的任务笔记；`notes_write` 使用 `expected_revision`，`0` 表示创建。
- 读取正文使用字符偏移 `offset`，每页最多 16000 字符，并返回 `next_offset`；写入只返回路径和新 revision。
- 笔记路径是虚拟相对路径，不访问工作目录；单条最多 1 MB，每个 Thread 最多 128 条、合计 8 MB。
- 持久会话的笔记存入 profile 的 `state.sqlite3`，临时会话仅保存于内存；均与 Session 删除同步清理；它们不替代需要用户授权的长期 Memory。
- Session、Thread、Turn 身份来自宿主调用上下文，工具参数不能选择其他任务。

## Web search

The [frozen model connection](../model-provider-info/docs/model-template.md#26-hosted-web-search) selects hosted search or a [standalone provider service](../model-provider-info/docs/model-template.md#27-standalone-provider-web-search). The [web search extension](../ext/web-search/src/tool.rs) exposes at most one function and resolves its network and credential permissions from the turn. The runtime verifies the same authority at approval and execution. An embedding host can supply a fallback with `AppServerOptions::with_web_search_backend`. [JsonWebSearchBackend](../ext/web-search/src/backend.rs) sends `WebSearchRequest` to a host-configured endpoint and expects `WebSearchResponse`.

## 图片服务与署名策略

`ext/git-attribution` 在每次模型调用时重新读取宿主策略，校验提交署名和 PR 说明后提供提示。
扩展不执行 Git，也不授权提交、推送或创建 PR。

宿主可使用 `AppServerOptions::with_image_generation_backend` 和 `with_git_attribution` 注入实现，也可通过现有 `--product-services` 文件配置：

```json
{
  "schemaVersion": 2,
  "imageGeneration": {
    "serviceName": "company-images",
    "endpoint": "https://images.example.com/generate",
    "credentialReference": "company-image-token"
  },
  "gitAttribution": {
    "coAuthor": "Agent <agent@example.com>",
    "pullRequestNotice": "Assisted by Agent"
  }
}
```

- 图片 endpoint 必须是无用户名和密码的 HTTPS URL。`credentialReference` 可省略；提供时从 profile SecretStore 读取 Bearer 凭据，产品配置不保存明文凭据。
- JSON 图片服务接收 `{ "prompt": "...", "reference_images": ["data:image/png;base64,..."] }`，返回 `{ "mime_type": "image/png", "base64": "...", "revised_prompt": "..." }`。
- `imagegen` 接受提示和最多五张参考图片；参考值是当前 Thread 的 `attachment:<item-id>` 或工具已返回的 `saved_path`。
- 当前 Thread 的已上传图片身份会进入模型输入；读取经原有附件服务校验。工具不能使用其他 Thread 的附件，也不能读取任意磁盘路径。
- 生成图片通过解码和大小限制后原子写入 profile 的 `generated-images/`；文件名由 Thread 范围与内容摘要生成。
- 图片调用需要原有审批链批准确切服务、网络、凭据及产物目录；远端生成不自动重试。观察到取消后不发布新文件。
- 未配置图片服务时不注册 `imagegen`；未配置署名策略时不添加署名指令。此处提供可配置的服务适配，不绑定其他产品的内部服务。

## 审核与验证

- 审核协议、重试与取消见 [Guardian](../../docs/guardian.md#审核模型与并发限制)。Core 的 `decide_turn_action` 与 `ActionPolicyEngine` 保留最终授权，`TurnActionPolicy` 组合宿主策略、隔离控制策略与审核能力。
- 运行 `just test ash-queue` 检查队列，再用 App Server 队列集成测试检查交付与恢复。讨论板存储和宿主接入分别运行 `just verify ash-agent-message-board` 和 `just verify ash-agent-message-board-host`。
- 验证覆盖 Goal 续跑与恢复、Agent 角色选择、队列恢复、审核取消和重试、笔记重启与冲突、图片隔离和解码、真实 Turn 中的工具调用与审批，以及协议生成与客户端类型检查。
