# 语言服务器系统

> 状态：server provider、托管 Node、低层 LSP runtime 与产品级 LSP manager 已实现；Desktop/App Server
> 已接入 revision-bound 语言请求与编辑器 provider，Desktop 负责服务器设置与
> diagnostics presentation。
> 本文拥有跨 crate 的语言能力语义、所有权和演进阶段；当前实现接口与修改路径由
> [`ash-lsp` README](../crates/lsp/README.md) 和
> [`ash-lsp-server-provider` README](../crates/lsp-server-provider/README.md)、
> [`ash-lsp-manager` README](../crates/lsp-manager/README.md) 分别拥有。本地符号索引与
> Language Server 结果如何组合、以及未来代码图的边界见
> [`code-intelligence.md`](code-intelligence.md)。跨 package family 的 Extensions source、共享验证、
> 领域投影与失败隔离见 [`core-plugins.md`](../crates/docs/core-plugins.md)。

## 快速理解

Ash 通过独立的 server provider、LSP manager 和 LSP 运行时连接现有语言服务器，而不是把语言分析逻辑
写进编辑器。Desktop 已接入文档生命周期和事件循环；App Server Config authority 持久化
内置服务器的 Disabled/Enabled 与可选绝对 executable path。Settings 中每个 server
都有独立的 Enable switch。Rust 由默认随产品提供的 [`extensions/rust`](../extensions/rust/package.json) 声明语言与服务器获取策略，核心只解释通用 `ashLanguageServers` 契约。Rust 扩展默认启用，在实际 Rust 请求时探测本地 rust-analyzer，缺失时按需下载固定、校验过的官方版本；停用扩展或服务器后不探测或安装，扩展缺失不回退到核心 Rust 实现。其他未配置的 PATH server 默认 Disabled；用户显式开启后才从进程
启动时冻结的 PATH 解析。Extensions package 的安装确认同时写入 activation receipt，因此其 packaged
route 默认启用；显式 Config `Disabled` 仍可关闭。显式路径失效会报告错误，不自动替换。语言列表查询不探测进程或下载；即使目录包含 Cargo.toml，后台 workspace diagnostics 也只使用 Ready 服务，不安装、启动或恢复进程。打开匹配语言的文档（包括恢复的编辑器）、请求语义功能或显式启动时才激活对应服务器；使用其他语言不会启动未使用的服务器。

Python 由内置 [`extensions/python`](../extensions/python/package.json) 提供默认的 ty。首次请求 Python 语言能力时，App Server 按平台下载扩展固定的发布包，校验后在同一 profile 内复用。缓存损坏后，App Server 会在没有进程使用该版本时从同一发布包恢复。已配置或安装启用的其他 Python 服务器优先。ty 默认诊断打开的文件，沿用项目的 Python 环境发现，关闭 ty 内部的 uv 命令执行。首次获取失败会短暂退避，手动重启可立即重试。

| 使用场景                                              | 当前结果                                                                                                                               | 谁负责下一步                                |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 启动一个已解析的语言服务器命令                        | ✅ 完成 initialize/initialized，冻结能力和位置编码                                                                                     | `ash-lsp`                                   |
| 打开、修改、保存和关闭文档                            | ✅ Desktop 发送 editor revision/full text；协调层绑定 LSP version                                                                      | `ash-lsp-manager` + `ash-lsp`               |
| hover、completion、definition 等请求                  | ✅ 产品 facade、capability/freshness gate、Desktop 编辑器 provider；completion resolve/command 和多目标 Peek 已接通                    | `ash-lsp-manager` + Desktop                 |
| 请求取消与冷暖延迟观测                                | ✅ in-flight task cancellation；按 request kind/server incarnation/config/service generation 记录 content-free outcome                 | `ash-lsp-manager` + App Server metrics sink |
| Semantic Tokens 与文档特性                            | ✅ Semantic Tokens、Document Symbols、CodeLens、Document Links、Document Colors、Folding 已适配现有 Editor contract                    | `ash-lsp-manager` + Desktop                 |
| push / document pull diagnostics                      | ✅ 共用 freshness 校验和 Problems 数据入口；pull full report 替换当前快照，unchanged report 保留已有结果                               | `ash-lsp-manager` + App Server + Desktop    |
| workspace diagnostics                                 | ✅ 调用标准 `workspace/diagnostic`，App Server 通过目录 Grant 读取未打开文件并转换范围，Desktop 将完整结果写入同一 Problems repository | `ash-lsp-manager` + App Server + Desktop    |
| 日志、show message 与 work-done progress              | ✅ Desktop 将日志投影到 Output/Language Servers，showMessage 使用 Workbench Dialog，活动进度显示在状态栏与 Output                      | App Server + Desktop Workbench              |
| 显式替换服务器并恢复文档                              | ✅ 新实例重放成功后切换 route/incarnation                                                                                              | 宿主需暂存 replacement 早期事件             |
| 配置与发现 Rust/JSON/Shell server                     | ✅ 独立 Settings draft、revision-safe mode/path、resolver 校验与热重配                                                                 | 扩展安装 provider/UI                        |
| 用共享 Node-compatible runtime 运行已验证 CSS package | ✅ Desktop 复用 Electron run-as-Node；Rust 同步 TUF catalog、校验兼容性，并从 activation receipt 自动重建 provider collection          | 通过 `/extensions` 或 `/lsp` 查找并安装包   |
| 意外退出、退避重启和 crash-loop                       | ✅ 断连 retirement、有限指数退避、状态展示和全文重放                                                                                   | `ash-lsp-manager` + Desktop                 |
| 安装、更新和移除 server                               | 按签名 catalog 的 languageServer/runtime 声明重建 provider；前端动态刷新语言列表和打开的文档                                           | Extensions / App Server / Workbench         |
| 动态注册与 work-done progress                         | ✅ 按 server incarnation 隔离，静态与动态 capability 共同参与请求 gate                                                                 | `ash-lsp` + `ash-lsp-manager`               |
| workspace edit                                        | ✅ ordered workspace edit、Desktop transaction 与 Workbench preview 已接通                                                             | `ash-lsp-manager` + Desktop Workbench       |
| LSP 3.18 新能力                                       | 尚未完成                                                                                                                               | 后续按真实消费者逐项加入                    |

继续阅读：[一次操作](#1-一次操作)、[所有权](#2-所有权边界)、
[失败语义](#3-可靠性与失败语义)、[当前状态](#4-当前实现与演进)。

```mermaid
flowchart LR
    Host["App Server host"] --> Providers["ash-lsp-server-provider"]
    Pack["Verified language pack"] --> Provider["LanguageServerProvider"]
    Node["Managed JS runtime<br/>Electron or packaged Node"] --> Provider
    Provider --> Providers
    Providers --> Resolver["LspServerResolver"]
    Resolver --> Manager["ash-lsp-manager"]
    Manager --> Runtime["ash-lsp runtime"]
    Runtime --> Server["Language server process"]
    Server --> Runtime
    Runtime --> Manager
    Manager --> Host
    Host --> Workbench["Desktop / Browser Workbench"]
    Workbench --> Editor["Editor presentation"]
```

## Extensions 与内置扩展

- `extensions/` 随产品提供语言识别、编辑配置、TextMate 语法和 snippets，离线可用。
- Extensions 的 language 包携带静态资源以及可选服务器；签名 catalog 的 `languageServer` 绑定 executable capability，`runtime` 声明启动方式。
- `extensions/search` 搜索包信息、capability ID，以及已验证 catalog 中的语言 ID、名称、别名和扩展名；
  `typescriptreact`、`.tsx`、`jsonc`、`pyright` 可据此找到对应包，不依赖包简介刚好包含这些词。
- 搜索结果是包候选，不是已安装服务器，也不自动下载安装。静态语言资源同样可被搜索到；schema 2 中
  只有声明 `languageServer` 的语言才加入该 executable 的路由。
- App Server 从验证后的安装记录取得语言映射，不再从编辑器资源清单推导服务器路由。
- `language/servers` 返回当前目录已启用且可解析的服务器及语言 ID，不启动进程；Workbench 据此注册 provider。
- 安装、卸载、配置变化后重新读取列表，并为仍打开的文档重建同步。已卸载服务器的晚到诊断被丢弃。
- 同 ID 的已安装 provider 负责该服务器；用户显式 executable 配置传给该 provider，避免再创建同名 PATH 实例。
- Node 服务器包的源码保留固定版本、lockfile 和构建配方；Extensions 在发布时组装依赖并签名。Ash 按需安装整个语言包，校验后缓存，不在用户机器上运行 npm。
- 2026-10-18 核对本地 Extensions 源仓库，带服务器的语言包为 CSS/Less/SCSS 和 YAML；JSON/JSONC、Python、TypeScript 等包仍只有静态语言资源。语言资源包存在不代表已附带或已发布服务器。
- Web/Electron 的 `/lsp` 打开设置的“编辑器 → 语言服务器”，显示当前编辑器语言、可用服务器及配置；“查找服务器”打开统一 Extensions 页面，
  使用 `languageId` 与 `capabilityKind=executable` 查找明确路由，排除只有语法资源的包。安装前展示整个包。
  `/lsp` 可按工作区目录检查可用性，启用/停用服务器、保存宿主 executable 路径或移除配置覆盖。
  不再提供独立侧栏；日志与启动故障归 Output，各服务器使用独立通道，状态栏显示进度及异常，点击打开对应日志。入口职责见
  [Slash Commands](slash-commands.md#extensions-与领域管理入口)。
- Ash Code 的 `/lsp [language-id]` 提供可用服务器、显式配置和会话目录页签；可编辑程序路径、启用状态和恢复默认值。
  查找入口将精确语言 ID 与 executable 能力筛选交给同一 Extensions。可用列表不启动服务器，也不代表进程正在运行。

## 通用配置与运行期资源

语言服务器配置仍由 App Server profile 的 `ConfigStore` 唯一持久化。Settings 的高级 JSON 字段和
`languageServer/configure` 使用同一 typed contract、revision 和冲突检查；目录选择只改变可用性检查，
不会另存一份 workspace 配置。自定义服务器需要绝对 executable 和非空 `languageIds`；已安装的
integration 可以沿用声明的语言映射。`args` 原样追加到 integration 的启动参数（托管 Node 的脚本入口
保留），不经过 shell 展开；`environment` 显式覆盖该命令的环境，原有清空环境策略保留。
`initializationOptions` 进入 initialize，`settings` 按 `workspace/configuration` 的 section 顺序和嵌套路径返回。
配置变更先退休旧会话；后续文档请求按新配置创建会话，失败不会继续使用旧命令。

Agent Window 的「设置 → Code Intelligence → LSP」控制当前 App Server profile 的
`[languageServers].enabled`，默认开启。关闭会退休该 profile 的语言服务器并保留各服务器的配置。
「Enable LSPs for Worktrees」控制 `[languageServers].worktreesEnabled`，默认关闭。总开关开启时，
此设置允许 Agent 的托管 worktree 按需启动独立的语言服务器。关闭会停止正在运行的 worktree 语言服务器。
界面从 `config/read` 读取两项，通过 `languageServer/setEnabled` 按配置 revision 和 `scope` 保存。

Settings 高级 JSON 示例：

```json
{
  "languageIds": ["python"],
  "args": ["--stdio"],
  "environment": {"LSP_LOG_LEVEL": "info"},
  "initializationOptions": {"feature": true},
  "settings": {"python": {"analysis": {"typeCheckingMode": "strict"}}}
}
```

用户 `config.toml` 中 `initializationOptions` 和 `settings` 保存为 JSON 字符串，确保嵌套 `null`
和混合数组能够无损持久化；领域值和 RPC 始终使用解析后的 JSON。旧配置缺少这些字段时使用空默认值。

每个客户端连接在各目录拥有独立的 LSP 会话和文档 revision；同目录的多个窗口不能共享未保存
文档状态。关闭文档只作用于发起连接，断连回收该连接的进程、请求和包租约。diagnostics、运行状态
和协商出的补全／签名帮助触发字符只发给所属连接。动态 capability 注册或注销后更新编辑器 provider，
不使用固定字符表推测服务器能力。`workspace/workspaceFolders` 返回 initialize 中的目录快照。

成功保存由前端 `ITextFileService.onDidSave` 触发：先在文档队列中同步当前 editor snapshot，再发送
实际写盘文本。保存期间的新编辑保持 dirty；`didSave` 的文本不会替换当前 LSP 文档或提升其 revision。
失败或取消的保存不产生成功保存事件。

包发现不启动服务器。每个解析后的 packaged definition 持有 Manager lease，manager 在启动、重启和
关闭期间保留该 definition；最后一个运行期 owner 释放后才能完成 deferred uninstall。构建 provider
目录时逐包隔离验证失败，损坏包不会隐藏其他健康服务器；停用和卸载必须替换旧目录，不能在刷新失败时
保留已撤销的 executable。全局存储不可用时退休旧 packaged provider。

## 1. 一次操作

1. Desktop 通过 `config/read` 获得持久化 server preference；Settings UI 通过 revision-safe typed
   command 更新，`config/changed` 只作为重新读取权威 snapshot 的失效提示。
2. 产品宿主把 preference、冻结的 executable candidates 和 execution policy 交给 resolver；resolver 只在候选
   可 canonicalize、为普通可执行文件时产生 resolved definition。对 package-backed CSS，宿主先把
   distribution activation authority 返回的 `InstalledLanguageServer` 和宿主选择的共享 Node-compatible runtime 注入
   `NodePackageLanguageServerProvider`；provider 产生同样的 definition，不直接启动 child。
3. 产品宿主把 definitions 交给 `ash-lsp-manager`；无 definition 时禁用，不启动进程。
4. 协调层把 resolved command 委托给 `ash-lsp`；后者启动或接入 transport、发送 initialize，
   并校验 server 选定的位置编码。
5. 运行时发送 initialized，只有此后才向调用方返回 ready client。
6. 宿主发送带 editor revision 的 full snapshot；协调层拒绝 stale revision，运行时从版本 1 开始，
   按协商策略发送后续 change/save/close。
7. hover、completion 或 definition 先经过 routed revision 与 capability gate，再转换协商位置编码并
   发送 typed request。结果必须再次通过 manager generation、server epoch 和 editor revision；Desktop
   用鼠标请求 hover、用 Ctrl/Cmd+Space 打开 completion popup，只接受可安全投影为精确 UTF-8
   `textEdit` 的候选，F12 definition 通过 App Server 文件 authority 打开目标。
   请求 task 绑定 service generation、server incarnation 与 editor revision；显式取消、disable、重配或
   shutdown 都会中止 task。完成后只记录 kind、代次、cold/warm、elapsed、result count 和 terminal
   outcome，不记录路径、文本、query 或 position。
8. Server push diagnostics 时，协调层按 URI、document version 和当前 position encoding 拒绝
   stale result、转换为 UTF-8 byte range，再交给产品 event loop；Desktop adapter 转换为
   `CodeEditorDiagnostic`，CodeEditor 按 source row/soft-wrap geometry 绘制并执行 hover hit-test。
9. 关闭时依次执行 shutdown request、exit notification、driver stop 和 child reap。

文档内容仍由 EditorHost 拥有。LSP version 只是 open document 的协议顺序，不是磁盘 revision、
Git object identity 或 durable product sequence。

## 2. 所有权边界

| 能力                                                  | `ash-lsp`          | LSP Server Provider  | LSP Manager       | Distribution       | Desktop / Editor              | App Server                  |
| ----------------------------------------------------- | ------------------ | -------------------- | ----------------- | ------------------ | ----------------------------- | --------------------------- |
| framing、initialize、request pairing、shutdown        | ✅                 | ❌                   | 委托              | ❌                 | ❌                            | ❌                          |
| PATH discovery、canonical executable、server identity | ❌                 | ✅                   | ❌                | ❌                 | 提供候选/policy               | ❌                          |
| managed Node 与 package 启动命令                      | 只执行冻结 command | ✅                   | ❌                | 只返回入口路径     | 注入 package/provider         | 组合 provider               |
| process enablement、language route、generation        | ❌                 | 提供 definition      | ✅                | ❌                 | 组合                          | 配置与组合                  |
| restart backoff、预算和 crash-loop                    | 只上报断连事实     | ❌                   | ✅                | ❌                 | 展示运行态                    | 事件转发                    |
| server 包 TUF/digest 校验与 side-by-side 安装         | ❌                 | 只消费已安装 receipt | ❌                | ✅ 安装/activation | 展示确认                      | ✅ 组合 Extensions consumer |
| 当前 document text / editor revision                  | ❌                 | ❌                   | 借用 snapshot     | ❌                 | ✅                            | 文件 I/O authority          |
| diagnostics freshness 与 position conversion          | 提供协议事实       | ❌                   | ✅                | ❌                 | ✅ Editor 绘制，Desktop hover | 协议投影                    |
| mode/path durable preference                          | ❌                 | 只消费 preference    | ❌                | ❌                 | Settings UI / adapter         | ✅ authority                |
| directory capabilities / executable policy            | ❌                 | 只消费结果           | 只消费 definition | ❌                 | 协调                          | authority                   |

`ash-editor` 保持纯 presentation，不依赖 provider、`ash-lsp` 或 manager。App Server 组合 provider 和 `ash-lsp-manager`；Desktop/Browser 的语言领域 adapter 通过 typed 协议同步
编辑器快照并消费结果，编辑器 presentation 不需要依赖这些 Rust crate。其他产品宿主可以复用相同系统语义。
App Server 拥有 Desktop 的 Environment-bound 目录访问与 LSP IPC boundary；Editor 仍拥有当前 document text 和 revision。App Server 只组合 provider、配置、
`ash-lsp-manager` 和协议 DTO，不复制 LSP framing、process supervisor 或 Editor presentation。

## 3. 可靠性与失败语义

- **有界 transport**：header 上限为 16 KiB，单消息上限为 64 MiB；非法 framing 或 envelope
  明确终止 connection。
- **初始化 gate**：initialize 失败、超时或选择不支持的位置编码时，不返回部分 ready client。
- **请求隔离**：每个 request 使用唯一整数 ID 和独立 completion；普通请求超时后发送协议取消。
- **文档顺序**：同一 URI 的 open/change/save/close 在 document lock 下排序；change 版本只在
  notification 成功写入 transport 后提交。
- **宿主回调**：事件 callback 必须快速返回；阻塞 callback 会阻塞该 server 的协议进展。
- **进程回收**：规范关闭失败仍继续 exit 和 cleanup；直接 drop 只作为 fail-safe kill。
- **替换恢复**：新服务器先按 URI 排序重放当前全文；任一 open 失败就清理 replacement 并保留
  原 route。成功后 server incarnation 递增、LSP document version 从 1 重新开始。
- **请求观测**：`Delivered`、`Empty`、`Failed`、`Cancelled`、`StaleDiscarded` 与 `Rejected` 显式
  区分；cold/warm 以 `(server, incarnation, request kind)` 计算，避免把重启后的首次请求算作 warm。

意外 EOF、framing failure 或 transport channel 关闭会产生 `TransportClosed`。Supervisor 只接受
当前 service generation 和 server epoch 的断连事件：Starting 阶段直接进入失败决策，Ready 阶段
先清空该 route 的 diagnostics、标记文档 unrouted、退休旧 route/bindings，再按有限指数退避启动
新进程。默认最多重启五次，延迟从 250 ms 增长到 4 s 上限；Ready 持续 60 s 后连续失败预算重置，
预算耗尽则进入可见 `CrashLoop`。禁用或热重配会使旧 launch、timer 和协议事件失效。新实例 Ready
后从协调层保留的 authoritative editor snapshots 重放，不从已退休 router 复用旧文本。

## 4. 当前实现与演进

### 当前状态

- 独立 `ash-lsp` crate、Cargo/Bazel target 和 typed `lsp-types` public surface；
- stdio child 与 caller-provided async transport；
- initialize/initialized、workspace configuration、动态 capability registration、work-done progress、push/document-pull diagnostics、日志和消息事件；
- full/incremental document synchronization、save policy 和单调 version；
- generic typed requests、deadline cancellation、shutdown/exit；
- 唯一 language route、EditorHost revision binding、显式 server replacement 和全文 replay；
- 独立 `ash-lsp-server-provider`、扩展声明的通用可用性探测与获取、frozen PATH resolution 和 policy gate；
- `LspServerProviders`、`ManagedNodeRuntime` 和 verified CSS package provider；
- Desktop 通过 allowlisted `ASH_ELECTRON_RUN_AS_NODE_PATH` 复用 exact Electron executable，且只在
  language-server child 的 clean environment 中设置 `ELECTRON_RUN_AS_NODE=1`；
- standalone/headless package 保留锁定 Node.js runtime 与 license 作为非 Electron 回退；
- App Server 将 activation-confirmed provider、启用的扩展声明与显式启用的 built-in resolver 合并后交给同一 manager；
- 独立 `ash-lsp-manager` supervisor、显式 enablement、resolved definition 校验、generation gate；
- Desktop 文档 open/change/save/close、workspace replacement 与 event-loop adapter；
- `ash-config` mode/path schema、App Server typed mutation/config notification，以及通用的
  Desktop Settings server 列表 与独立 draft；
- config generation gate、server replacement 与全部打开文档 replay；
- diagnostics freshness 校验、UTF-8/UTF-16 position conversion 和 product-neutral event；
- Desktop revision gate、CodeEditor severity squiggle/soft-wrap projection 与 hover detail；
- transport-close detection、断连 route retirement、server epoch gate、有限指数退避与 crash-loop state；
- Desktop Settings 的 Starting/Ready/BackingOff/CrashLoop/Failed/Stopped runtime projection；
- hover/completion/resolve/command/navigation/hierarchy/rename/code-action/formatting/signature-help/inlay-hints/linked-editing product facade、
  capability gate、三重 freshness gate、Renderer latest-request gate 与可见交互；
- 语言请求 in-flight task registry、显式 cancellation，以及 content-free cold/warm latency/result-count/
  terminal-outcome metrics sink；
- Semantic Tokens、Document Symbols、CodeLens、Document Links、Document Colors、Folding 的 revision-bound facade 与 Desktop Editor provider；
- document/workspace pull diagnostics 的 capability gate、report projection、App Server route 与 Desktop Problems 数据接入；
- 多 definition target 使用现有 Peek 列表选择，单目标直接导航；
- `extensions/rust` 内置扩展声明 Rust server、工作区标记与固定上游资源，复用包存储安装及 profile enablement；JSON/JSONC、Shell、JavaScript/TypeScript 保留内置 resolver definitions；
- 通用 Extensions Manager 的 TUF verified download、整包 digest 复核、immutable install/update/uninstall；
- Extensions Language asset 投影到共享 Extension catalog，Executable 按 signed language route 和
  `node`/`direct` runtime 组合 provider；
- App Server 通过通用 Extensions API 的 `packageType=language` 提供发现与安装，并在
  install/update/uninstall 后重读精确 provider collection；Workbench 的 Extensions 页面与 `/lsp` 查找安装入口已接通；
- in-memory protocol vertical tests。

### 计划

1. 在现有目录授权入口继续扩展组织策略或 per-server grant；当前 App Server 已同时检查 `UseLanguageServices` 和 `ExecuteCommands`，不是未授权地调用 resolver。
2. 增加 pull diagnostics 的 result-id cache、partial-result progress 与 `workspace/diagnostic/refresh`。
3. 为更多 language-server family 增加领域初始化参数 adapter，并为未引用 artifact 增加独立
   garbage collection policy。
4. 先评估已记录的重复请求、冷暖延迟和取消率；只有收益显著时才设计 session navigation cache。
   cache 必须绑定 server incarnation、configuration/service generation、request shape 和 document
   revision；当前没有安装或持久化 navigation cache。

### 潜在方向

server execution 已位于 App Server，客户端通过带目录授权的协议提交文档快照和语言请求。
不同连接保留独立文档 revision、会话与诊断目的地；关闭连接回收其资源。远程 Environment
沿相同目录授权消费，跨系统进程行为与网络恢复仍需真实环境验收。

长期不变量是：协议运行时不拥有编辑器文档，编辑器组件不解析 LSP，宿主不把旧文档版本的结果
应用到当前 revision，未实现的 server capability 不对外宣称。

## 并发与精确失效

App Server 的共享目录仅管理来源快照和连接句柄。每个连接独立串行化短暂的文档／会话操作；
`language/*` 不持有 RPC 调度器的全局读许可，配置写入与撤权能在慢查询期间继续执行。
进程启动或获取不持有共享目录 mutex。请求在排入 manager 前按 ID 注册结果通道，等待前释放连接锁，
不会消费另一个请求的结果。超时、取消或断连撤销结果通道和在途请求。

包与配置变更按服务器维护单调 source version。无关主题、Skill、设置或未改变的 provider 不退休现有实例；
同 ID 的版本／digest／路由变化、停用、卸载和撤权只退休受影响服务器，取消其请求和重启任务。
manager 保留其他实例、未保存文档和在途请求；新实例获得新的 epoch 并重放文档。
即使结果恰好在撤权前完成，App Server 交付前也再次比较 source version，拒绝旧来源的迟到结果。
