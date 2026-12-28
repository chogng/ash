# Rust 共享后端与统一对外层

> 当前基线：[领域模型](domain-model.md)、[Core](core.md)、[协议](protocol.md)与 [App Server API](app-server/api.md)。
> Agent 自定义对象与外部生态反腐化层见
> [`agent-customizations.md`](agent-customizations.md)。
> 各 crate 的当前 public/private interface、调用图与修改路径以对应 README 为准。

## 快速理解

`crates/` 集中 Rust crate，其中后端领域由多个客户端共享；Core 只是其中的执行控制面。协议、存储、配置、模型、工具和
产品接口各有独立边界，不能都塞回 Core，产品宿主也不应反向放回这里。

| 想知道什么                                        | 直接答案                                                | 从哪里继续                                                        |
| ------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------- |
| Where does Core run?                              | The host assembles Core behind `AgentRuntime`.          | [Core integration](#4-core-integration)                           |
| Desktop、`ash-code` 和其他 Agent 客户端如何调用？ | 统一经过 App Server API，不链接 Core、Store 或 Provider | [对外接口](#6-app-server)                                         |
| protocol、history、Core 和 storage 有什么区别？   | 分别拥有共享事实、持久化记录形状、状态协调和物理读写    | [Protocol 边界](#3-protocol-边界)、[存储](#5-存储端口与物理存储)  |
| 为什么有这么多 crate？                            | 按可独立验证的责任拆分，不按功能名称堆成通用 service    | [crate 边界](#2-crate-边界)                                       |
| 具体函数和修改路径在哪里？                        | 进入对应 crate README，系统文档不复制私有实现           | [文档规范](../.github/instructions/documentation.instructions.md) |

## 1. 共享后端职责

The Rust backend in `crates/` provides the domain model, execution, storage,
configuration, credentials, sandboxing and App Server transport. Clients own
their UI, navigation and platform integration. Rust, TypeScript and JSON Schema
contract tests check the shared interface.

共享后端需要区分核心机制与可选 Rust 能力。核心拥有 Agent 状态、执行契约、最终授权和通用存储/秘密/资源机制；GitHub OAuth 与 Enterprise 认证已由根目录独立 Rust 扩展提供；托管平台 API 的拆分仍是后续工作。Rust 扩展通过公开的版本化能力契约注册 Provider，不链接进共享核心，不依赖 Node/V8；App Server 负责发现、授权和路由，App 与 TUI 按需消费。App 预装登录扩展不使 TUI 默认加载它；模型认证等实际共享需求仍保留其独立契约。

当前若干具体业务仍以 crate 直接组合进 App Server，`ext/` 中的 Agent 贡献也仍有进程内接口；目录名称不证明已实现独立 Rust 扩展运行时。拆分时先固定能力契约、唯一状态 owner、凭据与数据迁移，再移除核心对具体实现的构建和运行依赖。共享后端以 Rust + V8 为目标，JS 扩展与 Code Mode 在独立宿主执行，App Server 不因提供运行能力而链接其引擎或业务实现。两类扩展、当前 Node/V8/Worker 路径与迁移缺口及 GitHub 例子由 [扩展架构](editor-extensions.md#0-确定的产品方向) 维护。

## 2. crate 边界

外部扩展使用 `external-ext`、`external-js-ext` 和独立 `external-ext-protocol`；Rust 作者 SDK 位于根 `sdk/rust`，包名为 `ash-external-ext-sdk`，属于 Cargo workspace。产品监管不进入作者 SDK，扩展协议不并入根 `ash-protocol`。来源 adapter、运行层与 App Server 组合的职责及尚未完成的提取见[扩展接入边界](editor-extensions.md#共享接入与语言适配的-crate-边界)，运行时支持范围由该文档维护。以下树形图记录当前布局。

```text
crates/
├── protocol/             # canonical shared domain contract
├── external-agent-migration/         # external Agent ecosystem discovery, bounded parsing, and import plan
├── tools/                # target host-side tool types, interfaces and pure adapters
├── shell-command/        # concrete approved-process executor
├── file-system/          # concrete read-only filesystem executor
├── file-search/          # directory path fuzzy search + CLI
├── slash-commands/       # headless catalog, input grammar and interaction state
├── slash-launcher/       # product-selected list composition, slash query and selection state
├── file-watcher/         # shared filesystem invalidation hints
├── state/                # Profile DB、SQLite Thread authority、迁移、目录索引与跨进程锁
├── git/                  # bounded Git repository operations and structured parsing
├── diff/                 # shared bounded line/inline diff mapping for Desktop and TUI
├── syntax/               # bounded incremental tree-sitter analysis；不拥有文件、索引或 presentation
├── terminal-detection/   # host terminal identity/color capability 与 background fallback interpretation
├── theme/                # shared manifest/user-theme resolver 与 device-local bounded loader
├── markdown/             # shared bounded CommonMark/GFM parsing；presentation 位于 app/
├── lsp/                  # LSP stdio lifecycle、request pairing、document sync 与 server events
├── lsp-server-provider/  # 内置 server、可信 executable resolution 与 availability；不启动进程
├── lsp-manager/          # 产品级 LSP 启停、文档路由、请求 facade 与 stale-result gate
├── install-context/      # runtime install method, package layout and resource candidates
├── apply-patch/          # concrete validated write executor
├── history/              # model-history + persisted Thread record domain types
├── thread-store/         # Thread persistence port + append/page validation
├── usage-store/          # Profile model usage persistence port
├── context-engine/       # provider-neutral context budget、token measurement 与边界判定
├── memories/             # 用户控制的长期 Memory、作用域、读写、引用和存储 port
├── core/                 # reducers, coordinators, execution policy and recovery
├── core-api/             # Agent operations, read views and host contracts without Core execution
├── rollout/              # local state repository + recovery composition（crate 名待清理）
├── rollout-trace/        # read-only export, diagnostics and evaluation artifact
├── app-server-protocol/  # external RPC wire contract + generators
├── app-server-transport/
├── app-server-client/
├── app-server/
├── external-ext/         # 共用进程监管；产品组合仍在 App Server
├── external-js-ext/      # 可选的受限 Rust/V8 宿主；共享 JS 在 resources/extension-host
├── external-ext-protocol/ # 独立、版本化的扩展进程通信
├── queue/                # 持久用户消息队列、租约和交付恢复
├── features/             # 功能身份、阶段、默认值和用户覆盖
├── diagnostics/          # 有界无内容诊断快照
├── analytics/            # 默认关闭的固定使用计数
├── feedback/             # 用户审阅并确认后的诊断上传
├── build-info/           # 版本、commit、target 和 build identity
├── process-hardening/    # 产品入口的 dump、debug attach 和 loader 环境保护
├── config/
├── secrets/              # provider-neutral secret persistence primitives
├── login/                # target interactive account-login control plane
├── backend-models/       # 各供应商后台 HTTP 请求与响应合约，保留各自字段和单位
├── backend-client/       # 各供应商后台 HTTP 路由、校验与解释
├── chatgpt/              # native ChatGPT subscription OAuth and authenticated target
├── model-provider-info/
├── model-provider/
├── ash-api/
├── http-client/           # shared outbound network policy + unary/streaming HTTP substrate
├── websocket-client/      # provider-neutral WebSocket handshake/message transport
├── ash-client/           # API operation retry 与 SSE framing layer
├── arg0/                  # shared internal helper dispatch
├── exec/                  # headless Agent runner
├── tool-executor/         # local process execution boundary
```

根 `sdk/rust/` 提供 Rust 作者接口，`sdk/typescript/` 提供 `@ash/sdk` / `ash.*` TS 作者接口；两者共用 Host RPC 和能力授权，Rust SDK 仍是同一 Cargo workspace 的成员。VS Code 扩展 API 兼容已退出目标，旧来源与作者接口只保留[退休识别和清理](editor-extensions.md#05-ash-自有生态与旧来源退休)。

`cli/` 是命令入口，`crates/tui` 与终端辅助 crate 拥有终端呈现。它们和后端共享根 Cargo workspace，但后端不能反向依赖终端呈现或命令入口。

`crates/terminal` 保留 CLI 测试使用的 ANSI/VT 模型；终端进程与字节传输仍由 `crates/utils/pty` 负责。编辑器模型、文件编辑生命周期与 HTML/CSS 界面由 `src/` 的对应前端模块负责。

`tool-executor/` 拥有 process `ToolExecutor`；`exec/` 是 [`exec.md`](exec.md) 定义的 headless
Agent runner，二者使用各自的包身份和入口。

不建立职责含糊的 `common`、`service` 或总括式执行 crate。Agent loop 先在 Core 内按模块
分层；只有具备第二个真实消费者、独立 typed port 与测试 vertical slice 时才提取 crate。

`ash-git` 当前拥有系统 Git 进程身份、仓库发现、porcelain-v2 快照、分支/远端/ bounded graph 查询、
类型化暂存/取消暂存/丢弃/提交/获取/拉取/推送以及补丁检查与应用；不拥有实时仓库注册表、
监听状态、App Server 线协议或 Desktop SCM。
Git 状态/修改适配器、工作区范围运行时、监听失效/版本通知与 SCM View 已在各自层实现；
它们不改变 `ash-git` 的 crate 所有权。当前 API 和失败语义见
[`git/README.md`](../crates/git/README.md)，跨层状态见 [`git.md`](git.md)。

`ash-diff` 当前拥有 客户端 共享的 bounded text diff：精确 line ending、Myers 行映射、
Unicode 字素级内联范围、Git-style hunk、比较策略、取消和资源上限；不读取文件、不调用 Git，
也不拥有 Editor/TUI presentation。当前 API、失败和修改影响见
[`diff/README.md`](../crates/diff/README.md)。

`ash-slash-commands` 当前拥有 App Server、TUI 共享的无渲染命令 catalog 校验、
local/server origin、输入 grammar、匹配、选择、dismiss、滚动、补全与 submission parsing；它不执行
命令、不读取 config，也不依赖任何 renderer。Desktop 通过 generated protocol types 与共享
conformance fixture 保持语义一致。跨产品边界见 [`slash-commands.md`](slash-commands.md)，当前 API
和失败语义见 [`slash-commands/README.md`](../crates/slash-commands/README.md)。

`ash-slash-launcher` 当前拥有产品选择列表的无渲染组合、首个 `/query` token、跨列表匹配、选择和
dismiss 状态。它不认识 Slash Command、Skill、业务 target、handler、protocol 或 renderer；产品把
各领域对象投影成列表，并用返回的 `(list_id, item_id)` 解析自己的 typed binding。当前客户端尚未
迁移到该 crate。跨产品分层见 [`slash-commands.md`](slash-commands.md)，实现契约见
[`slash-launcher/README.md`](../crates/slash-launcher/README.md)。

`ash-syntax` 当前拥有 Rust、JSON、JSONC 与 Shell 文档的有界增量 tree-sitter parse、revision binding，以及
syntax token、folding range、document symbol 和 parse diagnostic snapshot。它不读取文件、
不监听目录、不保存符号索引，也不依赖 legacy editor runtime、`ash-editor` 或 `ash-lsp`。具体消费方通过各自的领域契约使用分析结果。跨编辑器
所有权与演进阶段见 [`syntax-analysis.md`](syntax-analysis.md)，当前 API 和修改路径见
[`syntax/README.md`](../crates/syntax/README.md)。

Desktop 与 TUI 分别拥有自己的主题与界面状态。它们通过共享协议消费文件、语言和工作区能力，不共享编辑器状态或界面控件。

`ash-lsp` 当前拥有单语言服务器的 stdio/async transport、initialize gate、typed request
pairing、deadline cancellation、文档同步版本、push diagnostics 与规范关闭；宿主路由层另外
把一个 language ID 绑定到一个 initialized client，保存 editor revision / server incarnation /
document version，并在显式 replacement 时重放当前全文。它不依赖 `ash-editor` 或 app host，也不拥有
server discovery、安装、directory 配置、restart policy 或 UI projection。
它会上报规范关闭之外的 transport-close 事实；`ash-lsp-manager` 用 generation/server epoch
隔离旧实例，拥有断连 route retirement、有限指数退避、crash-loop gate 和 authoritative snapshot
重放。跨层所有权与当前阶段见 [`lsp.md`](lsp.md)，当前 API 和修改路径见
[`lsp/README.md`](../crates/lsp/README.md)。

`ash-lsp-manager` 把 fresh diagnostics 转换为 product-neutral UTF-8 document ranges；app
adapter 只负责转换到 `CodeEditorDiagnostic` 并按精确 editor revision 选择缓存，CodeEditor 自己
完成跨行、soft-wrap 波浪线与命中，Desktop 在命中后绘制 hover detail。任何 LSP 类型进入 editor
crate，或 app 重新计算波浪线 geometry，都表示该边界发生漂移。

`ash-lsp-server-provider` 当前拥有内置 Rust、JSON/JSONC、Shell server identity、
Automatic/Enabled/Disabled preference、execution policy gate、冻结 PATH candidate 校验、canonical
executable 和 availability；App Server Config authority 分别持久化 mode/path，Desktop Settings UI 为三个
server 保留独立 draft，并只提交 revision-safe typed command，
再把权威 snapshot 映射进 resolver，并将 definition 交给 `ash-lsp-manager`。它不启动进程、不决定目录 capability，也不
读取编辑器文档。crate contract 见
[`lsp-server-provider/README.md`](../crates/lsp-server-provider/README.md)。

`ash-plugin` 定义清单、路径和包身份。`ash-plugin-archive-verification` 在来源完成 TUF 校验后验证可选的压缩包独立签名。
`ash-plugin-materialization` 读取本地包、解压远端包、复核摘要并存储不可变文件。
`ash-core-plugins` 统一管理来源、安装、更新、卸载、授权、租约与资源引用。Language 不再拥有第二套 distribution
storage；App Server 的本地 Language adapter 只把 Manager-verified capability handle 组合进 Extension
catalog 和 `LspServerProviders` provider collection，下载、安装与激活所有权仍然分离。

`ash-lsp-manager` 当前位于产品宿主与 `ash-lsp` 之间，拥有显式 enablement、resolved
definition 消费、非阻塞文档/request API、editor revision / LSP version freshness、位置编码转换、
server generation 和 supervisor thread 生命周期。`app` 已把文件 open/change/save/close、directory
change、hover/completion/definition 和事件循环接到该层；PATH 中存在有效内置 server 时启用
对应 route；config generation 变化时 app 重建服务并重放全部打开文档。它不读取文件、不依赖
`ash-editor`、不发现 executable，也不绘制 UI。crate contract 见
[`lsp-manager/README.md`](../crates/lsp-manager/README.md)。

Direct-provider credential ownership 由 [`model-provider.md`](models/model-provider.md) 维护；通用 secret
persistence 由 [`secrets.md`](secrets.md) 维护；interactive login control plane 由
[`login.md`](login.md) 维护。目录模型不创建统一 credential/OAuth crate，也不让 Core、API 或
network client 读取 secret store。

The [subscription guide](models/subscriptions.md) lists supported quota queries.
[ChatGPT](models/chatgpt.md), Kimi, Super Grok and GLM adapters manage
provider-specific authentication. `ash-model-provider` issues model requests
and Ash Core's `TurnExecutor` owns the agent loop.

## 3. Protocol 边界

Canonical 产品模型、command/event/update/request 的分类、ID/cursor 语义、当前缺口和后续迁移
统一由 [`protocol.md`](protocol.md) 维护。本文件只规定 crate 依赖关系：
`ash-protocol` 是纯共享值层，Core、store、provider adapter 与 App Server wire 可以依赖它，
它不能反向依赖这些执行或 I/O crate。

工具 host contract、registry/binding、executor interface、MCP/dynamic conversion、tool search、
Plugin discovery、code mode 与图片精度由 [工具系统](tools/tools.md) 维护。`ash-tools` 复用 protocol
identity/content，不拥有 Core 调度、MCP session、Plugin authority 或 provider wire。

## 4. Core integration

App Server selects the execution environment and assembles the concrete
services. Request handlers use [`ash-core-api`](../crates/core-api/src/lib.rs)
for Agent operations, read views, interaction expiry and errors. Host adapters
implement its model, policy, Hook, worktree, checkpoint and update interfaces.

```text
App Server request handlers ──► ash-core-api
App Server composition      ──► ash-core, ash-hooks, host adapters
ash-core, ash-hooks          ──► ash-core-api
ash-core, ash-core-api       ──► ash-protocol, ash-thread-store
ash-core                     ──► ash-usage-store
ash-state                    ──► ash-thread-store, ash-usage-store
```

Arrows show direct dependencies. [Core](core.md#host-contracts) stays independent
of the App Server transport, concrete providers, SQLite and product clients.
App Server injects services into the existing process and shares the same
controller across runtime handles. `just dependencies` checks indirect crate
dependencies and use of Core implementation types in request-handling code.

## 5. 存储端口与物理存储

### 事件、追加与恢复

[`ash-history`](../crates/history/src/lib.rs) 定义带事件 ID、时间、版本和命令回执的持久记录。
嵌套历史保存带摘要的不可变前缀，沿用原 Thread、序号和事件 ID。
Schema 39 引入 `instructions.taskCommand` 与冻结的任务指令。自 schema 42 起，轮次、启动命令与接受事件的
`kind` 必须匹配，缺失或不一致时拒绝重放。手动标题优先于迟到的自动命名。
输入时间和调用时间分别冻结，恢复规则见[时间参照](../crates/docs/agent-wait.md)。

[`ThreadStore`](../crates/thread-store/src/lib.rs) 校验追加批次、顺序和预期序号。
[`SqliteThreadStore`](../crates/state/README.md) 用独立写连接在一个 `BEGIN IMMEDIATE` 事务里校验权限与序号，
写入事件、历史索引、会话目录、目录绑定、Agent 关系、用量和完成通知。事件和批次身份唯一，整批提交或回滚。
多批目录绑定也须一起提交。管理信息取自外层 `ThreadCatalogRecord.manager`。
迁移通过 `resumable_model_providers` 筛选仍可执行的模型，旧目录缺失时由 Core 从原事件补齐。

工具事件回放按 `load_range` 分页，每页在同一个读事务中取序号和最多 500 条事件，以第一页的尾序号为界。
`ThreadHistoryReader` 只提供目录、事件页和不可变前缀。近期工具输入查询按授权目录、时间和会话轮流取样，
保留来源坐标，总计不超过 20,000 条和 8 MiB，供 [Guardian](guardian.md#准备项目审核环境) 提取事实。
可见 Turn 的分页索引仅在序号与事件尾一致时可读，缺失或损坏时由 Core 用原事件重建。

[`LocalStateRepository`](../crates/rollout/src/repository.rs) opens Thread
history and [Profile usage](../crates/docs/model-accounting.md#用量写入与清除)
in the same `state.sqlite3` file. It supplies per-Thread writer leases and a
separate attachment store. Startup backfills missing catalog entries and selects
Threads that need [recovery](agent-runtime.md#failure-and-recovery). Other
Threads load on demand through [Core](core.md#atomic-commits-and-replay).

### SQLite 与诊断导出

[`ash-sqlite`](../crates/sqlite/src/lib.rs) 为每个存储维护一条连接，事务独占连接。
文件数据库启用外键、WAL 和有界锁等待，持久数据用 `FULL`，可重建数据用 `NORMAL`，Unix 文件权限为 `0600`。
组件各自维护迁移版本，SQL、Rust 回填和 `ash_schema_migrations` 更新在同一个写事务中完成。

[Trace 导出](../crates/rollout-trace/docs/trace.md#6-证据关联与格式)保留各 Thread 的原始顺序，
不构造全局事件顺序。调用方负责脱敏、访问控制、写入和保留期限。恢复只读取持久事件。

当前开发期只读当前 Thread SQLite schema。旧 JSONL、独立 Session event、kind/payload
upcast 和 sidecar ledger 不进入执行路径。旧 Config DB 正文只在 component v1→v2 时一次性迁出
为 TOML，迁移后不再读取。

Config transaction metadata 也在同一 profile 数据库中，通过独立 component migration 与表维护
revision/generation/receipt contract；desired document 的唯一 authority 是 profile
`config.toml`，SQLite 只保存 digest 与事务元数据。目录中的 `.ash/config.toml` 是严格、
只读的 scoped intent，不是用户级数据库的替代 writer。

[Configuration](config.md) defines how the host combines Config, Plugin,
MCP and Skill snapshots. Configuration receipts belong to that authority.

## 6. App Server

`ash-app-server-protocol` 直接引用语义完全一致的 canonical Session/Thread/Turn/ThreadItem、
events 和 updates，只为真正 wire-specific 的 params/result/error 定义 DTO。
Registry/generator 实现见
[`app-server-protocol/README.md`](../crates/app-server-protocol/README.md)。

`ash-app-server` 负责：

- initialize、protocol version 与版本化 capability advertisement；
- method dispatch；registry 解析 global/Session/connection-resource serialization scope，App Server
  通过跨 connection FIFO/shared-read scheduler 执行；
- connection subscription cursor；
- `session/changed` / `session/thread/update`；前者只提示重新读取派生树，不携带 durable sequence；
- Resource ownership；
- 通过 `core-api::AgentRuntime` 调用 Agent 操作，并把 Core error 映射为稳定 RPC error。

它不重建旧事件、不运行 reducer、不推断领域状态，也不拥有持久化模型。
当前 dispatch、broker、resource 与 local composition 见
[`app-server/README.md`](../crates/app-server/README.md)。

[运行诊断与反馈](../crates/docs/diagnostics.md)说明本机快照、模型响应证据和 Turn 关键路径的统计口径。

### 执行期间防止休眠

App Server 为活动任务持有[防休眠租约](../crates/utils/sleep-inhibitor/src/lib.rs)。
同一控制器的副本共用系统资源，最后一份租约释放时解除保护。macOS 用 IOKit，Windows 用 SystemRequired，
Linux 保留 logind 的 `idle` 抑制文件描述符。系统拒绝时返回错误，不启动辅助进程或修改电源设置。
`just test ash-utils-sleep-inhibitor` 在 macOS 用 `pmset -g assertions` 检查资源。
Linux 集成测试需要 `dbus-daemon`，通过私有总线检查描述符传递、共享和释放，不触发真实休眠。

## 7. 客户端与传输

```text
ash-exec / TUI
  → app-server-client::AppServerSession
  → request handle + event stream
  → App Server dispatcher

Desktop
  → generated TypeScript contract
  → JSONL / stdio
  → App Server dispatcher
```

Rust `app-server-client` 是本地 App Server 的共享宿主层：负责启动、initialize、请求/事件
channel wiring 和显式 shutdown，详细边界见
[`app-server/client.md`](app-server/client.md)。进程内 typed channel 是性能优化，不是语义
捷径；Rust 本地路径与 Desktop JSONL 路径都必须经过 typed request/response、initialize、
dispatcher 和 notification contract。对于 `Session`、`Thread`、`Turn`、`ThreadItem` 产品能力，
App Server 是唯一外部进入/输出边界；外部程序与远程 Ash 使用同一份 App Server 契约，
不再提供 MCP Agent-as-tool 接口。

产品 Session、App Server connection session 与 terminal session 是三种不同生命周期，命名
时必须带领域限定。

## 8. 无界面 exec 与远程执行

`ash-exec` 是无交互 Agent runner，负责 run-once、机器输出、terminal outcome 和未来 scheduler
worker adapter。它只通过 App Server Client 工作，不依赖 Core、store、provider、sandbox 或
process executor。完整架构见 [`exec.md`](exec.md)。

底层 process execution 已从原同名 crate 迁移为 `ash-tool-executor`。未来
`ash-exec-server` 只负责远程 process/PTY/filesystem execution，不能接收 Agent
`session/request`。Remote Agent scheduling 与 remote process execution 使用不同 protocol、
identity、lease 和 disconnect 语义。

## 9. 验证

```bash
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
pnpm test:main
pnpm typecheck:renderer
```

协议变更还必须重新生成并提交 JSON Schema、TypeScript 与 Desktop 同步产物。
