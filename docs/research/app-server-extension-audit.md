# App Server 扩展职责审计

2026-12-26，Ash `5545a86496`。本次按日常业务编辑的重编范围、现有扩展的承接能力和迁移风险排序。下文记录审计时的基线与建议。P0 已接入七个扩展，使用方式和实测见[独立更新内置 Rust 编辑器扩展](../build.md#独立更新内置-rust-编辑器扩展)。P1.1 已迁移[GitHub 工具目录](../build.md#独立更新-github-工具目录)。P1.2 已接入[Rust 初始化配置和 TypeScript 入口](../build.md#独立更新语言服务配置)。P1.3 已迁移[Symphony 的 GitHub 同步和 PR 写操作](#p13-symphony-同步与-pr-写操作)。P2 已迁移[比较判决校验](../build.md#独立更新比较判决规则)、[连接器操作规则](../build.md#独立更新连接器操作规则)、[听写与语音会话规则](../build.md#独立更新听写和语音会话规则)、[账号用量规则](../build.md#独立更新账号用量规则)和[扩展推荐与离线插件清单](../build.md#独立更新扩展推荐和离线插件清单)。

**首个编译试点选 Git，首个业务迁移选 GitHub 工具目录。** 审计时 Git 已有独立程序，仍有源码被编进 App Server。GitHub 已有 API 和认证两个 Provider，工具定义和部分服务规则分散在宿主。两项均复用现有扩展，无需新建 `ash-app-server-github`。

| 顺序 | 可独立交付的改动                            | 完成标志                                                      |
| ---- | ------------------------------------------- | ------------------------------------------------------------- |
| P0.1 | 用实际交付物标识 Git 扩展，解除源码依赖     | 改 Git 命令只重建扩展，App Server 的编译和链接都命中缓存      |
| P0.2 | 开发环境单独发布 Git，按版本刷新运行实例    | 两个窗口都看到新行为，主进程、会话和无关扩展保持不变          |
| P0.3 | 推广到 Markdown、Remote SSH 和调试扩展      | 7 个扩展实现都从 runtime 的部署摘要输入移除，按需启动行为不变 |
| P1.1 | GitHub 工具描述、分组和参数规则归还现有扩展 | 修改描述无需编译宿主，工具可见性、权限和离线导出一致          |
| P1.2 | Rust 初始化选项和 TypeScript 入口归还语言包 | runtime 无需按这两个服务名选择初始化或安装路径                |
| P1.3 | GitHub 扩展处理同步游标和经审核的 PR 写操作 | 中断不推进同步进度，目标已变的 PR 不写，结果未知的写入不重试  |
| P2   | 整理进程内扩展与共享领域库                  | 同一规则只维护一份，独立记录编译影响                          |

## 分工依据

- **核心与宿主**负责身份、最终授权和跨调用状态。Agent、Thread、Turn 的权威状态和执行契约归核心。App Server 负责连接、目录与账号绑定、请求路由、审批、取消、资源租约、通知及断连回收。留在可信边界内的功能也可以由已有领域库实现，无需全部放在 `AppServer` 上。
- **独立扩展**负责可选能力的业务规则、远端协议和命令贡献。App 和 TUI 各自负责交互。先看谁能独立停用、升级和释放资源。窗口关闭不能中止其他窗口的账号刷新或后台任务。缺少授权或版本不兼容时，只让相关能力不可用。
- **进程内扩展**可以接回领域规则。按默认功能集，[runtime](../../crates/app-server/Cargo.toml) 的普通依赖树包含 `crates/ext/` 下 19 个包，[薄宿主](../../crates/app-server-host/src/lib.rs) 包含 20 个，多出 `ash-sleep`。改动 runtime 的上游依赖仍可能使其重编。若确需独立编译，可参照宿主装配 diff 和 sleep 的方式，但仍有主程序链接成本。

### 限制装配入口的改动范围

对照期内，138 次触及 runtime 生产路径的非合并提交中，66 次改过 [server.rs](../../crates/app-server/src/server.rs)，42 次改过 [local.rs](../../crates/app-server/src/local.rs)，去重后为 83 次。其中包含模块声明和测试接线，不能都算作业务耦合。

每批迁移都要检查下一次同类需求会改哪些文件。`LocalProfileRuntime` 维护共享实例与退出清理，目录和连接只借用相应授权。[请求上下文](../../crates/app-server/src/server/request_contexts.rs) 已能按处理器提供受限服务。沿用这一模式，避免新增规则时继续向 `AppServer` 加字段或把整个服务对象传给扩展。改 GitHub 工具描述、Rust 初始化映射或 Git 命令实现时，两处装配文件都应保持不变。新增授权类型、公共 RPC 或跨连接状态仍需要显式审查宿主和契约。

## P0 解除已独立扩展对宿主编译的影响

### 改造前的发现

默认功能集下，`extensions/` 的 11 个顶层 Rust 包均未进入主程序普通依赖树。[内置部署构造](../../crates/app-server/src/server/extension_host_runtime/source.rs) 仍用 `include_str!` 读取 52 个不同文件来计算部署摘要或解析清单。已有 macOS `dev-small` 的 runtime 和主程序依赖记录均包含这 52 个文件。

| 来源                                                                                                                                      |    文件数 | 迁移注意事项                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------: | --------------------------------------------------------------------- |
| [Git](../../extensions/git)                                                                                                               |        11 | 保留 `*` 启动事件、窗口级 SCM、命令表、工作区信任、凭据和消息大小上限 |
| [Markdown](../../extensions/markdown-language-features) 和 [数学渲染](../../extensions/markdown-math)                                     |     8 + 2 | 保持编辑器贡献可发现，区分资源变化与进程启动                          |
| [Remote SSH](../../extensions/remote-ssh)                                                                                                 |         2 | 解析远端时可能尚无工作目录                                            |
| [JavaScript](../../extensions/debug-javascript)、[LLDB](../../extensions/debug-lldb)、[Server Ready](../../extensions/debug-server-ready) | 9 + 6 + 4 | 保留各自的启动条件，尤其是 Windows 可选调试包的按需安装和租约         |
| Rust SDK、Markdown 数学工具库                                                                                                             |     8 + 2 | 删除手列的摘要输入。真正共享的库依赖仍按 Cargo 规则重编               |

其中 7 个扩展共 42 个文件，含 22 个 Rust 文件。以 `product_git_deployment` 为例，[commands.rs](../../extensions/git/src/commands.rs) 同时进入两个程序的编译输入。[timeline.rs](../../extensions/git/src/timeline.rs)、`main.rs` 和两个本地化文件仅出现在 Git 程序的记录中。手列源码会扩大重编范围，也无法完整描述实际程序。依赖记录只能说明摘要覆盖不全，无法证明发生过旧实例误用。Git 的输入数量最多，且可用这两个文件作对照，适合验证完整链路。

主程序依赖记录还含两组独立输入。GitHub 的 [清单](../../extensions/github/package.json) 和 [工具描述](../../extensions/github/agent/tools.yaml) 见 P1.1。另有 38 个语言目录下的 139 个 Tree-sitter 查询，经 [语法注册表](../../crates/syntax/src/languages.generated.rs) 编入。对照期内这些查询没有变动，暂保留静态加载。三组共 183 个文件，涉及 46 个扩展目录。

### 原定落地路径

1. **先确定 Git 扩展的版本标识。** [打包端](../../build/builtin/__init__.py) 的 `write_builtin_extension_index` 主要覆盖声明式资源和 TypeScript 特例。[资源索引读取](../../crates/external-ext/src/packages/bundled_index.rs) 可以复用，仍需补上可执行文件身份。按扩展记录受信包 ID、版本、平台、实际程序摘要、随包资源摘要、入口、激活声明和 SDK 兼容版本。发行版取最终交付的程序，开发版取实际选中的构建产物。按发布代次验证并缓存，避免每个请求读程序或用全局索引摘要使所有扩展失效。
2. **切换宿主读取。** 让 `built_in_deployments` 和 `product_git_deployment` 读取同一份已校验的 Git 包记录，替换两处清单嵌入。保留 [宿主准入](../../crates/app-server/src/server/extension_host_runtime/authority.rs) 和能力上限，扩展声明只能收窄权限。沿用 [已安装包](../../crates/app-server/src/extension_packages_editor_extensions.rs) 的身份校验思路，禁止普通安装包自称产品扩展。缺包、重复 ID、摘要错误和版本不兼容要可诊断。保留嵌入模式的 `BuiltInEditorExtensions::Omitted`。移除对应 `include_str!` 及 [Bazel](../../crates/app-server/BUILD.bazel) 生产输入，测试夹具单列。将同一清单编入生成的 Rust 文件仍会触发重编。
3. **再做开发发布。** [Desktop 监听器](../../build/desktop/appServer.ts) 的 Rust 监听根未覆盖 `extensions/`，目前只为 PDF worker 提供专用分支。先增加 Git 源码监听，与 [Vite 资源监听](../../build/desktop/vite/extensionsPlugin.ts) 协调发布顺序。复用 [开发产物存储](../../build/lib/development_store.py) 的 `publish_binary_generation`，将单个程序绑定到 `base_runtime`。纯实现变更只构建和发布 Git。清单、本地化、共享 SDK、锁文件或混合变更走完整匹配的资源和程序发布。基础版本变化时拒绝过期覆盖。
4. **让运行中的实例看见更新。** [实例协调](../../crates/app-server/src/server/extension_host_runtime/fleet.rs) 的 `reconcile_authority_locked` 会在来源版本相同时提前返回，强制刷新又会跳过复用。将内置发布版本纳入 `EditorExtensionSourceRevision`，通知每个受影响的宿主，按 `can_reuse` 比较单包身份和新旧授权。切换时隔离旧实例回调，撤权立即取消旧任务，租约释放后清理旧版本。发布失败只可继续使用仍获授权的完整旧版本，不能重放结果未知的写入。
5. **通过 Git 验收后推广。** 依次覆盖 Markdown 两包、SSH、三个调试包。可选调试器保留 [DebugLauncher](../../crates/app-server/src/server/desktop_capabilities.rs) 的延迟获取，禁止为扫描清单提前下载。每批单独核对激活事件、停用、重连及未安装场景。

## P1 归还已有扩展的业务规则

### P1.1 GitHub 工具目录和操作规则

**现状。** 查看 PR 的 CI 结果时，[请求处理器](../../crates/app-server/src/server/request_processors/github.rs) 选择账号并解码参数，[共享契约](../../crates/github/src/provider.rs) 经 `github.api.v2` 调用 [GitHub 扩展](../../extensions/github/src/dispatch.rs)。检查列表、PR 检查、检查详情和日志都已有实现。[登录扩展](../../extensions/github-authentication) 管 OAuth。[宿主代理](../../crates/app-server/src/github_extension/runtime.rs) 已按实际程序计算摘要，可供 P0 参考。同名市场包提供 Skill 和 MCP 连接，无法接替这个受授权的原生通道。

**已落地的目录迁移。** [GitHub 扩展](../../extensions/github/agent/tools.yaml) 维护 16 个工具的描述、参数模板、Issue 分组及 6 个远端名称。宿主仍检查已实现的操作、可接收的字段、分页上限和账号要求，按类型判断 4 个写操作。创建 Issue 不属于 7 个 Issue 角色工具。[MCP 曝光规则](../../crates/app-server/src/tool_composition/mcp_exposure.rs) 继续核验连接来源和代次。

1. **目录。** [App 注册](../../crates/app-server/src/ash_apps.rs)、工具发现、权限页和[离线导出](../../crates/app-server/src/server/tool_catalog_export.rs) 共用同一解析器。开发监听、发布和切换方式见[独立更新 GitHub 工具目录](../build.md#独立更新-github-工具目录)。已移除宿主构建脚本和生产代码对 GitHub 清单与工具文件的编译依赖。
2. **再迁纯业务逻辑。** 扩展处理分页参数、字段选择、文本裁剪和结果投影。先迁只读操作，写操作最后迁。继续用类型化请求限定操作、账号和目标，必要时协商新能力版本。宿主用已冻结的声明和操作类型验证请求，以 `GitHubRequest::is_write` 校验写权限，不能允许扩展用任意 JSON 自报“只读”。保留写操作和 CI 工具显式选账号的要求。
3. **保留可信判断。** 同名 MCP 服务不能获得 GitHub 工具组资格。宿主核验真实传输来源、当前连接与目录版本、账号授权和允许访问的 HTTP 目标。附带账号的 [MCP 辅助程序](../../crates/app-server/src/github_extension/account_mcp.rs) 只用受信安装目录中的程序，工具集合受产品上限约束。[认证代理](../../crates/app-server/src/github_authentication.rs) 维持 profile 级共享实例、密钥隔离、登录交互归属与登出失效。关闭一个窗口只取消该窗口的交互。
4. **保留消费者状态。** [Issue 面板](../../crates/app-server/src/server/request_processors/issues.rs) 检查授权工作区的 origin、拉取与推送身份一致性，按账号和仓库隔离缓存。问题报告的产品目标、会话引用、产物操作记录和 [Sandbox 转发连接](../../crates/app-server/src/server/request_processors/sandbox.rs) 仍由产品侧持有。禁用 GitHub 后，本地 Git 和默认未启用 GitHub 的 TUI 仍须可用。

### P1.2 Rust 和 TypeScript 语言包

**已落地。** [Rust 扩展](../../extensions/rust/package.json) 用 `initializeFromSettings` 选择将本服务设置合入初始化参数。[TypeScript 扩展](../../extensions/typescript-basics/package.json) 声明 Node 入口、运行依赖和产品能力名。两者共用[独立发布链路](../build.md#独立更新语言服务配置)。

- [包注册](../../crates/app-server/src/server/extension_packages_language_runtime.rs) 限制贡献来源、检查重复服务 ID 和产品能力归属。[宿主](../../crates/app-server/src/server/desktop_capabilities.rs) 保留能力与内置包的绑定、网络策略和安装授权。用户指定的可执行路径优先。发行包按产品索引校验下载内容并持有租约。
- [开发更新](../../crates/app-server/src/server/language_development.rs) 只覆盖允许独立变化的字段，复用原有服务回收、配置重载和文档同步。启停、目录授权、进程监督、坐标转换、诊断与取消仍由通用 LSP 链路处理。JSON、Bash 和旧版 TypeScript PATH 回退逻辑未改动。

### P1.3 Symphony 同步与 PR 写操作

- [同步实现](../../extensions/github/src/issue_sync.rs) 处理标签过滤、分页、限流和游标。[Symphony 跟踪器](../../crates/app-server/src/server/request_processors/symphony_tracker.rs) 决定哪些 Issue 可调度、是否复查已跟踪项和何时做 24 小时全量同步。宿主逐页授权，按账号隔离进度，每批最多保留 2,000 条，整批成功后才提交。匿名重读从头开始。
- [PR 实现](../../extensions/github/src/pull_requests.rs) 读回目标，校验 head、适用的 base 和操作状态后写入。[手动操作](../../crates/app-server/src/server/request_processors/github.rs) 和 [Agent Merge](../../crates/app-server/src/server/automation_execution.rs) 共用[审核请求](../../crates/github/src/reviewed_actions.rs)。自动合并另行绑定源仓库、源分支和目标分支。是否允许合并、租约、产物归属和操作日志仍由宿主负责。
- [宿主代理](../../crates/app-server/src/github_extension/runtime.rs) 在发送 HTTP 前重新检查授权，并记录是否已提交写请求。提交前读取失败可以结束失败记录。写入后丢失响应时保留未确认记录，禁止自动重试。版本协商与游标约定见 [GitHub 扩展](../../extensions/github/README.md)，[验证记录](../archive/build-measurements.md#2026-12-26-github-同步与-pr-写操作独立更新)包含发布与进程检查。

## P2 归还进程内扩展和共享库

这些改动适合随业务修改合并。先让原调用点委托给已有实现，移动规则测试，再删除重复分支。共享库只接收领域参数，无须依赖完整 App Server 协议。

| 入口                                                                                                                                                             | 建议归属                                                                                                                                                                                     | 宿主仍须验证                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [app_tools.rs](../../crates/app-server/src/server/request_processors/app_tools.rs) 的 `complete_attempt_comparison`                                              | [app-tools 校验器](../../crates/ext/app-tools/verdict/src/main.rs) 已接管评判角色、已完成候选、推荐项、去重及 UTF-16 上限                                                                    | 从当前 Thread 和 Turn 读取冻结证据，验证已成功读取且只提交一次。禁止调用者传入替代证据     |
| [connectors.rs](../../crates/app-server/src/server/request_processors/connectors.rs) 的 `connector/list`                                                         | [connectors 扩展](../../crates/ext/connectors/catalog/src/main.rs) 已接管 `connector_dto`、`oauth_connected_actions` 和登录方式选择                                                          | 负责协议映射、调用方身份、版本检查和密钥服务接入。保留断连后凭据清理重试                   |
| [dictation.rs](../../crates/app-server/src/server/request_processors/dictation.rs) 与 [voice.rs](../../crates/app-server/src/server/request_processors/voice.rs) | [realtime-voice](../../crates/realtime-voice/policy/src/main.rs) 已接管模型、协议、语言表和清理规则，[voice-agent](../../crates/voice-agent/policy/src/main.rs) 已接管会话策略和任务播报规则 | 本机媒体准入、通话与听写互斥、输入租约、设备权限、取消和用量归属。`media-preview` 负责预览 |
| [account.rs](../../crates/app-server/src/server/request_processors/account.rs) 的用量转换                                                                        | [四个供应商程序](../build.md#独立更新账号用量规则)已接管额度窗口、重置时间、用量和余额转换                                                                                                   | 保留登录选择、凭据、网络请求、权限、取消和协议投影。用量展示不能授予模型访问权             |
| [扩展推荐](../../crates/app-server/src/server/extension_recommendations.rs) 和 [本地装配](../../crates/app-server/src/local.rs) 的离线插件配置                   | [两份产品资源](../build.md#独立更新扩展推荐和离线插件清单)已独立发布。现有管理器按操作读取通过校验的快照                                                                                     | 仅探测产品批准的程序名，不接受第三方包要求的任意路径探测，不启动被探测程序                 |

## P2 完成后的拆分判断

**建议按实测热点逐项推广，暂缓整块拆分 Git、Language 和 Agent。** 两次试点都复用了包含 [`dispatch_request`](../../crates/app-server/src/server.rs) 的大目标文件。优先选择频繁变化、修改时使分发文件失效、能用窄接口表达的规则。同步逻辑可先隔离到普通函数中，跨越异步等待的实现再评估装箱成本。每次用相同编辑复核对象复用和完整宿主耗时，高频路径同时检查分配和延迟。

- [Git 图查询](../../crates/app-server/src/server/request_processors/git.rs) 在原请求中等待装箱的 Future。修改分页上限时，[完整宿主增量构建中位数](../archive/build-measurements.md#2026-12-26-git-图查询分发隔离)从 69.54 秒降至 9.17 秒。宿主继续管理仓库调度、操作锁、读授权、连接游标和取消。
- [Language 文本规则](../../crates/app-server/src/server/request_processors/language_text.rs) 通过同步函数隔离编辑同步、保存及目标文本读取共享的 `MAX_LANGUAGE_TARGET_BYTES`。修改上限时，[完整宿主增量构建中位数](../archive/build-measurements.md#2026-12-26-language-文本大小限制隔离)从 70.380 秒降至 8.435 秒，四条高频路径的请求线程分配中位数不变，未观察到稳定的延迟回退。宿主继续管理文档版本、连接、权限、语言服务进程和取消。
- Agent 工具结果预览已命中独立的小目标文件，暂不扩拆。Turn、审批和取消仍由宿主管理。

同时复核[真实编辑耗时](../archive/build-measurements.md#2026-12-26-产品资源独立更新与-runtime-复测)和改动范围。沿用下文的提交区间，将当前 macOS 主程序 `.d` 中的 `crates/app-server/src/` 文件按文件名前缀分组，前缀后须接下划线或点。这个口径只用于估计编译影响，和下文按业务职责归组的口径不同。

| 文件名前缀                                                        | 文件数 | 触及该组的提交 | 未改其他 runtime 源文件 | 也未改其他 `crates/` 编译输入 |
| ----------------------------------------------------------------- | -----: | -------------: | ----------------------: | ----------------------------: |
| `git`                                                             |      9 |             15 |                       1 |                             0 |
| `language`、`syntax`                                              |      7 |              9 |                       0 |                             0 |
| `agent`、`thread`、`turn`、`message_history`、`sessions`、`queue` |     16 |             45 |                       4 |                             0 |

例如 Git 的那一次提交同时修改了协议和历史解析，Agent 的四次也涉及核心、工作树或协议。仅把这些代码移到 runtime 的上游依赖，仍可能触发 runtime 重编。提交可能合并多次本地保存，当前依赖记录也无法还原旧版本的编译，表中数字不能直接换算成节省的构建次数。

## 必须保留的宿主职责

| 领域                     | 已有业务归属                                                                                                                                                                       | 继续留在可信边界内的原因                                                                                                                                                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本地 Git                 | [Git 扩展](../../extensions/git/src) 负责 SCM 命令、blame、时间线与交互。[ash-git](../../crates/git) 负责命令和解析                                                                | [GitRuntime](../../crates/app-server/src/server/git_runtime.rs) 与 [GitService](../../crates/app-server/src/git_service.rs) 管仓库锁、读写授权、监听、自动 fetch、预览失效、游标与通知。关闭窗口后 Agent 和 TUI 仍需操作仓库。同步策略可下沉到共享 Git 库，不能由多个窗口分别运行定时器                           |
| Turn 变更与工作树        | [git-turn-changes](../../crates/git-turn-changes)、[worktree](../../crates/worktree) 和 [git-attribution](../../crates/ext/git-attribution) 各管自己的状态和规则                   | [写入观察](../../crates/app-server/src/server/git_turn_changes_observer.rs) 必须贯穿审批、执行、变更归属及恢复。工作树删除要检查会话绑定。详见 [Git 分工](../git.md)                                                                                                                                              |
| PDF、媒体与文件工具      | [pdf-preview](../../extensions/pdf-preview/package.json) 提供编辑器，[PDF worker](../../crates/pdf-worker) 执行 PDFium，[市场插件](../plugins.md) 提供 PDF、文档、表格和幻灯片操作 | [PDF 请求](../../crates/app-server/src/server/request_processors/pdf.rs) 与 [PdfService](../../crates/pdf/src/service.rs) 绑定连接、资源、文档版本、批注和回收。[文件工具](../../crates/app-server/src/tool_composition/file_tools.rs) 冻结读快照、审批写入、校验目标版本并提交。卸载 Agent 插件后预览仍应工作    |
| 调试与测试               | JS、LLDB、Server Ready 扩展负责各调试器策略，共享测试服务负责发现和执行具体用例                                                                                                    | [调试控制](../../crates/app-server/src/server/request_processors/debug.rs) 管会话所有者、DAP 通道、工作区状态和断连清理。保留测试请求归属和取消                                                                                                                                                                   |
| SSH、容器和执行环境      | Remote SSH 管连接解析，[Dev Containers](../../extensions/dev-containers) 实现 `sessionRuntime.v1`                                                                                  | [SSH 传输](../../crates/app-server/src/managed/ssh.rs)、[运行时准入](../../crates/app-server/src/session_runtime_provider.rs)、目录授权、环境变量过滤、网络和秘密访问必须在调用者一侧受控                                                                                                                         |
| 浏览器与桌面操作         | [Computer Use](../../extensions/computer-use) 是产品程序。市场里的 Playwright 和 Chrome 工具控制自己的浏览器目标                                                                   | [Browser Host](../../crates/app-server/src/browser_host.rs) 保留内置标签页、Canvas、窗口归属和[文件授权](../../crates/app-server/src/server/browser_file_access.rs)。[桌面代理](../../crates/app-server/src/server/computer_use/mod.rs) 保留 Windows x64 限制、目标与操作审批。不能把当前窗口控制权隐式给同名工具 |
| Agent、记忆、队列与技能  | [进程内扩展](../../crates/ext) 负责各业务行为，包括记忆、队列、技能、搜索和图像生成                                                                                                | [Agent 请求](../../crates/app-server/src/server/request_processors/agent.rs) 绑定会话与操作人，校验项目、目录、Turn 和历史恢复。[工具组合](../../crates/app-server/src/tool_composition.rs) 冻结来源和权限。[本地执行](../../crates/app-server/src/local_tools/suite.rs) 管文件、Shell、沙箱与用户批准            |
| 连接、包管理和跨窗口状态 | [包管理器](../../crates/external-ext/src/packages) 管安装来源，扩展提供功能                                                                                                        | [宿主](../../crates/app-server/src/server.rs) 管请求调度、订阅、通话与协作身份、备份、资源所有权和断连回收。[扩展管理](../../crates/app-server/src/server/request_processors/extension_packages.rs) 管授权变化与旧实例退役。清单发现不能自动获得执行权                                                            |

**PDF 的待核项。** [编辑器](../editor-extensions.md) 持有草稿和撤销历史，原生会话只保存可释放的派生快照。 仓内检索到的 `PdfService::process` 调用在 [worker 测试](../../crates/pdf-worker/tests/pdf_process.rs) 和 [跨仓测试](../../crates/app-server/src/tool_composition/pdf_integration_tests.rs)。跨仓测试用精确版本 `0.2.0` 开启扩展用例，而本地 `chogng/extensions` 快照 `2249fc0` 的 `src/plugins/pdf/0.2.1/plugin.json` 仍声明 `pdf-files`。建议按已验证能力选用例，补测两个版本，再判断测试辅助入口能否收窄。这一发现不支持删除 PDF RPC 或 worker。

## 审计范围和复核方法

对 [runtime 源码](../../crates/app-server/src) 做文件级归类，重点调用链追到扩展实现、消费者、打包和生命周期。374 个 Rust 文件中，排除 `*_tests.rs`、`tests.rs`、`test_shell.rs` 和仅测试启用的 `agent_benchmarks.rs`，得到 218 个生产候选文件、123,285 行。包含生成代码、注释和文件内条件编译块。已有本机依赖记录命中 216 个，另外两个是 Windows x64 的桌面操作模块。共覆盖 65 个请求处理文件、38,555 行。未对每个分支做运行验证。

按文件的主要职责归组，混合装配文件只计一次。处理器均位于 [server/request_processors](../../crates/app-server/src/server/request_processors)，省略 `.rs`。提交数统计 `bf1384e43a..5545a86496`（12 月 8 日至 26 日）的非合并提交，按当前路径匹配，不追溯改名。同一提交在每组只计一次，跨组去重共 138 次。行数和提交数仅表示规模和变动范围，不能直接推算可迁出代码量或编译耗时。

| 主要职责                 | 文件 |   行数 | 提交数 | 请求处理器                                                                                                                                       |
| ------------------------ | ---: | -----: | -----: | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 装配、入口与托管连接     |   17 | 18,786 |     88 | —                                                                                                                                                |
| 调度、连接、通知与订阅   |   13 |  8,164 |     50 | —                                                                                                                                                |
| 环境、目录与访问控制     |   18 | 12,120 |     35 | `approval_environment`、`environment`、`network`、`secrets`、`session_runtime`                                                                   |
| 扩展、插件与包管理       |   27 | 10,716 |     26 | `extension_configuration`、`extension_hosts`、`extension_packages`、`extensions`、`plugins`                                                      |
| Git 与变更跟踪           |    9 | 12,144 |     15 | `git`、`git_turn_changes`                                                                                                                        |
| GitHub 与 Issue          |    9 |  4,954 |     17 | `github`、`issue_reporter`、`issues`、`sandbox`                                                                                                  |
| 语言与语法               |    6 |  6,253 |      9 | `language`、`language_documents`、`syntax`                                                                                                       |
| 文件、资源、搜索与编辑器 |   14 |  6,117 |     13 | `backup`、`debug`、`diff`、`filesystem`、`ide`、`resources`、`search`、`terminals`、`testing`                                                    |
| 工具执行、组合与连接器   |   29 | 13,816 |     38 | `connectors`、`input_completions`、`instruction_import`、`instructions`、`mcp`、`skills`                                                         |
| 应用工具与文档           |    7 |  1,754 |     18 | `app_tools`、`artifact_catalog`、`documents`、`pdf`                                                                                              |
| 浏览器和桌面操作         |   10 |  4,055 |      6 | `browser`                                                                                                                                        |
| 通话、语音和协作         |   10 |  3,553 |      6 | `calls`、`channels`、`collaboration`、`dictation`、`voice`                                                                                       |
| 自动化与 Symphony        |    6 |  3,992 |     25 | `automation`、`symphony`、`symphony_projects`、`symphony_tracker`                                                                                |
| Agent、会话与项目        |   30 | 12,172 |     42 | `agent`、`assets`、`attachments`、`memories`、`memory_diagnostics`、`message_history`、`projects`、`queue`、`sessions`、`task_delivery`、`teams` |
| 配置、模型、账号与诊断   |   13 |  4,689 |     26 | `account`、`configuration`、`diagnostics`、`models`、`providers`、`settings_search`                                                              |

**编译核查。** 对两个包分别执行 `cargo tree --locked --offline -p <包名> -e normal --prefix none --format '{p}'`，再查本机已有 `.build/cargo/dev-small/` 下的 `deps/ash_app_server_runtime-*.d`、`ash-app-server.d` 和 `ash-git-extension.d`。`cargo tree` 反映普通包依赖，`.d` 列出编译器记录的文件输入。还需单独核对构建脚本和 Bazel 数据依赖。

**历史交叉检查。** 对照期内有 10 次非合并提交触及上述 42 个扩展文件。将这些提交的全部变更路径与当前主程序依赖记录取交集，5 次仅命中上述 52 个部署输入中的文件，分别为 `39efaf4f43`、`4bd2f8caf9`、`acc62953a4`、`d9296050f8`、`e869eebd29`。这说明 P0 覆盖了实际发生过的修改类型。当前依赖记录不能还原历史构建，也不能据此断言能省下 5 次构建。

[构建记录](../build.md) 中 12 月 8 日的 M2 Max 样本给出冷构建中位数 143.38 秒，runtime 尾段 39.36 秒。修改请求队列和 diff 的中位数为 7.05 和 3.65 秒。协议变更的 43.52 秒是单次观察，含生成与准备，不能作为中位数。P0 的目标是缩小扩展编辑的影响面。它对冷构建、直接修改 runtime、协议级联和单测链接的收益仍需分开测量。

## 实施后的验收

| 验收对象       | 通过条件                                                                                                                            | 建议扩充的已有测试                                                                                                                                                                                                                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 构建边界       | 逐次实际修改 Git 命令和时间线，确认扩展产物改变、主程序保持不变。纯资源改动只更新相关包。增加文件级检查，防止包依赖检查漏掉内嵌源码 | [依赖边界](../../crates/app-server-protocol/tests/dependency_boundary.rs) 的检查思路、[打包](../../build/lib/test_package.py)、[内置索引](../../crates/external-ext/src/packages/bundled_index_tests.rs)                                                                                                |
| 发布与回退     | 两窗口执行新命令，确认无重复注册，记录 App Server PID 和无关实例身份。覆盖发布中断、版本错配、禁用、撤权、重连和旧回调              | [开发监听](../../build/desktop/appServer.test.ts)、[发布](../../build/desktop/test_develop.py)、[部署](../../crates/app-server/src/server/extension_host_runtime/source_tests.rs)、[窗口](../../crates/app-server/src/server/extension_host_window_tests.rs)、[Git](../../extensions/git/tests/host.rs) |
| GitHub         | 对比 16 个工具的名称、参数、读写标记、权限 UI 和离线导出。验证伪同名 MCP、切账号、登出、匿名读取、PR 变更、限流、中断和写入结果未知 | [工具](../../crates/app-server/src/github_extension/agent_tools_tests.rs)、[Issue](../../crates/app-server/src/github_issue_tests.rs)、[Provider](../../extensions/github/tests/runtime.rs)                                                                                                             |
| 语言与其他能力 | 未保存文档、显式路径、同名服务、损坏包、租约释放和服务重启。禁用编辑器扩展后 Agent 与 TUI 基础功能仍可用                            | [语言运行时](../../crates/app-server/src/server/language_runtime_tests.rs)、[语言包](../../crates/app-server/src/server/extension_packages_language_runtime_tests.rs)、[Git 运行时](../../crates/app-server/src/server/git_runtime_tests.rs)                                                            |

实施前后在同机、同 profile 和相同 jobs 下运行 `just bench-build ash-app-server --profile dev-small --jobs 12`，记录至少三轮冷构建、无改动重跑和触碰源码。另对每类真实编辑至少测三轮。另计扩展编译、打包发布、保存至首次新命令生效的时间，以及重编单元、峰值内存、产物大小和进程是否重启。开发和发行包都要验证，Windows 可选调试器和桌面代理需在对应平台复核。
