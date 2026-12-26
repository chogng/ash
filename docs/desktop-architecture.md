# Desktop 架构与宿主边界

> 负责人：Desktop 开发者
> Rust 对接负责人：crates 开发者
> 当前开发基线：[`app-server-api.md`](app-server-api.md)
> Workbench 装配与文档贡献：[`workbench.md`](workbench.md)
> Renderer 控件、Workbench Part 与 CSS 状态所有权：[`ui-styling-ownership.md`](ui-styling-ownership.md)
> Pane-like Part 的标题槽位、CompositeBar、命名与生命周期：[`pane-composites.md`](pane-composites.md)
> Renderer Command、MenuId 与 UI Action 组合系统：[`menu-system.md`](menu-system.md)
> Chat 内 Session Inspector 与 Turn 变更账本：[`chat-session-inspector.md`](chat-session-inspector.md)
> 外部 Agent Skill 来源与加载边界：[`skills.md`](skills.md)
> Agent 自定义对象、`.ash` 与外部导入边界：[`agent-customizations.md`](agent-customizations.md)
> 三条公开产品线与宿主边界：[`product-lines.md`](product-lines.md)
> 共享 Rust 进程入口实现：[`ash-app-server`](../crates/app-server/README.md)

## 快速理解

`ash` 是 Ash 的 Electron 产品界面和平台宿主：它负责窗口、交互和系统能力，只投影后端状态，
不复制 Agent、权限或持久化规则。

| 用户或开发者需求          | Desktop 负责                                   | 必须交给后端                       |
| ------------------------- | ---------------------------------------------- | ---------------------------------- |
| 显示对话、工具和批准状态  | Renderer 组件、交互状态和可访问性              | Session、Thread、Turn 的权威状态   |
| 启动桌面应用              | Electron Main、Preload、窗口和 App Server 监督 | Agent 生命周期与恢复               |
| 调用本地产品能力          | 通过类型化 Preload API 和 App Server 客户端    | 领域校验、授权和持久化             |
| 使用浏览器、终端或系统 UI | 平台桥接、用户可见控制和能力请求               | 是否允许执行的最终决定             |
| 增加新产品功能            | 界面拥有呈现，App Server 提供类型化能力        | 禁止在 Renderer 中补一套业务状态机 |
| 断线或后端重启            | 显示连接状态并重新取得快照                     | 不根据旧 UI 状态猜测服务端事实     |

## 1. 目标

下述 Electron 分工描述当前宿主。产品退出 Node、Rust 宿主和前端渲染演进的目标与未完成阶段见 [Rust 运行时 roadmap](../TODO.md#roadmap--rust-运行时与-node-退场)，不能把当前 Electron 依赖视为最终边界。

`ash` 是 Ash 的 Electron 富客户端，负责窗口、浏览器、系统能力和 UI，不拥有
Session、Thread、Turn、ThreadItem、审批策略或持久化状态机。

Desktop 的业务能力通过版本化 App Server API 使用 crates；启动级宿主日志使用下述独立 Rust 模块，不能成为绕过领域 API 的入口：

```text
Renderer
  → typed Preload API
  → Electron Main
  → JSON-RPC / JSONL / stdio
  → ash-app-server
```

Desktop 禁止执行 `ash ask ...` 后解析终端输出，也禁止直接链接 `ash-core`。

跨客户端的唯一外部门禁、进程内嵌规则和 Core 旁路禁止项以
[`app-server-api.md#唯一外部门禁`](app-server-api.md#唯一外部门禁) 为准；本文件只补充
Electron 的 Renderer、Preload、Main 和可信 IPC 适配细节。

## 2. Desktop 所有权

Desktop 负责：

- Electron Main、Preload、Renderer；
- App Server 进程启动、初始化、监督、重启和关闭；
- 窗口、菜单、快捷键、命令面板；
- Browser View、Tab、BrowserSession、CDP 和下载；
- Renderer 纯 UI 状态与服务端状态投影；
- 宿主权限、导航策略、origin 策略；
- Desktop 端集成测试。

Desktop 不负责：

- Session、Thread、Turn、ThreadItem、Tool Call 的权威状态；
- Agent 规划和工具循环；
- 是否需要审批的业务策略；
- rollout、SQLite 投影和 Thread writer lease；
- 模型供应商与长期凭据持久化；
- Rust 协议 DTO 的定义。

### 2.1 新功能归属判断

不能因为功能从 UI 进入，就把整项功能都归给 Renderer。设计新功能时，按下面的顺序判断并
拆分职责：

1. 没有 Desktop 时，CLI、TUI 或远程客户端是否仍需要相同语义？如果需要，权威行为和共享
   contract 属于 Rust，并通过 App Server 暴露。
2. 功能是否修改权威状态、访问磁盘或网络、执行进程，或者承担权限与安全校验？如果是，它
   不能只在 Renderer 实现。跨客户端的产品语义归 Rust；Desktop 独有的宿主能力归 Electron
   Main，并通过窄的 typed Preload API 暴露。
3. 功能是否只决定如何显示、如何交互，或维护可丢弃且可重建的视图状态？如果是，它属于
   Renderer。
4. 如果以上答案跨越多层，就把它实现为纵向功能，不把后端语义复制到前端，也不把 UI 状态
   塞进 Rust。

前端可以为了即时反馈重复一部分格式校验，但这不替代权威 owner 在可信边界内重新校验。
Renderer 不能因为已经校验过输入，就获得直接使用 `fs`、网络或任意 IPC/RPC 的权限。

`Files` 按下表拆分所有权；“当前状态”用于区分本阶段实现和后续能力：
Rust primitive 与 model adapter 的实现细节分别见
[`crates/file-system/README.md`](../crates/file-system/README.md) 和
[`crates/file-system-tool/README.md`](../crates/file-system-tool/README.md)。跨平台 Rust
`file:` URI 的 canonical implementation contract 见
[`crates/utils/path-uri/README.md`](../crates/utils/path-uri/README.md)；Project root 的 App Server
输出已接入该契约，Files 的共享 URI 状态仍为“部分具备”。

| 能力                                              | Owner                                        | 当前状态                                                          |
| ------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------- |
| 文件树渲染、展开、加载态                          | Renderer                                     | ✅ 单目录 Explorer 与 Seti 文件图标                               |
| 选中、快捷键、文件打开与编辑                      | Renderer                                     | 已接入文件编辑和保存；选择与快捷键由 Explorer 和 Editor 维护      |
| 系统目录选择器                                    | Electron Main / Preload                      | ✅ Empty Explorer 选择单目录并重启绑定 workspace                  |
| 在原生文件管理器中显示                            | Electron Main / Preload                      | 尚未完成                                                          |
| 目录枚举、metadata、文件读写与 workspace 边界校验 | Rust / App Server                            | ✅ metadata、目录枚举、原始字节读写和条件发布                     |
| 重命名、删除                                      | Rust / App Server                            | 尚未完成                                                          |
| workspace 内容搜索执行、取消与结果限额            | Rust / App Server                            | ✅ connection-owned pull job                                      |
| 搜索表单、增量结果分组与高亮                      | Renderer                                     | ✅ Search contrib                                                 |
| 搜索结果打开文件                                  | Files / Editor vertical                      | 尚未完成                                                          |
| Explorer watcher invalidation 与文件树自动刷新    | 文件 provider + Renderer                     | ✅ Workspace 持有 watch；Rust 事件或浏览器观察 / 前台回退驱动刷新 |
| 文件位置 identity                                 | 共享 URI contract；Renderer 只维护其视图投影 | 部分具备：单根 URI 映射                                           |
| 跨重启的领域 `FileId` 或 `DocumentId`             | 拥有该生命周期的 Rust 领域模型               | 尚未完成                                                          |
| Tab、Pane 等纯 UI 实例 ID                         | Renderer                                     | 已有 Workbench 基础设施                                           |

集成终端同样按 UI 与进程 authority 拆分：

| 能力                                                            | Owner                                          | 当前状态                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------- |
| 每实例 xterm、Tab、输入、焦点和 panel actions                   | Renderer                                       | ✅ `TerminalViewPane` / `XtermTerminal` / `TerminalTabbedView`              |
| 实例列表、active instance、输入 batching 与 resize coalescing   | Renderer `ITerminalService`                    | ✅                                                                          |
| 前端进程契约与 App Server DTO adapter                           | Renderer `platform/terminal`                   | 已接通生成 decoder，适配器统一转换原始字节与退出码；Main 透明转发协议 frame |
| SSH Terminal bearer lease 与 attach                             | Renderer `ReconnectableTerminalProcessService` | 同一后端内 30 秒有界恢复；Main 不保存 token                                 |
| Terminal ID、workspace binding、输出 ring 与 connection cleanup | Rust `exec-server`                             | 已实现 connection-owned 与 reconnectable 生命周期                           |
| PTY/ConPTY spawn、raw bytes、resize 与进程终止                  | `ash-utils-pty`                                | ✅                                                                          |
| 可信 Shell Profile discovery 与 ID 解析                         | Rust / App Server                              | ✅ 不暴露 executable                                                        |
| 宿主终端环境继承                                                | Electron Main + Rust / App Server              | ✅ 双层 allowlist，凭据变量不进入 App Server 或 PTY                         |
| 任意 executable/environment 选择                                | 无                                             | ❌ 当前客户端不能提交                                                       |

Seti 文件图标是 Renderer 主题能力：`platform/theme/browser` 直接拥有主题 JSON、WOFF、文件名解析和 DOM glyph 渲染。App Server 与 Rust 客户端不参与文件图标解析；`ash code` 的当前产品要求也不包含该呈现，因此不存在跨客户端数据契约。

因此，一项完整功能可以具有一条跨层执行路径：

```text
Renderer component
  → UI command
  → typed Preload API
  → Electron Main
  → typed App Server method
  → Rust authority
```

### 2.2 外部 Agent 配置导入（仅限 Desktop）

外部 Agent 配置导入是 Desktop 专属的用户工作流。当前
[`external-agent-migration`](../crates/external-agent-migration/README.md) 已实现 Codex/Claude 已知路径的
检查、canonical containment、symlink 拒绝、确定性 `AgentPathInspection` 和安全诊断，并能读取
有界源格式生成类型化 `MigrationPlan`（settings、MCP、hooks、plugins、memory、agents 等
fragment）；它不读取 skill/command/memory 正文，不应用配置。Desktop 的目录选择、内容预览、
冲突确认、导入进度和撤销入口，以及 App Server 的 apply orchestration 仍是计划设计。TUI 不提供
对应命令、目录选择器或配置界面。

底层解析、来源身份、安全校验和持久化仍由各 Rust 领域 authority 与 App Server typed
contract 拥有，Renderer 不能直接扫描用户主目录或自行解释外部配置。
Ash 原生 Instructions/Skills/Agents、`.ash` 命名空间以及 Import 与 source registration 的区别
由 [`agent-customizations.md`](agent-customizations.md) 统一定义。

| 外部内容                                                    | Desktop 导入行为                                                  | 权威 owner 与安全边界                                                                    |
| ----------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Codex 的 `~/.agents/skills` 与 Claude 的 `~/.claude/skills` | 用户明确选择后注册为窄的只读外部来源                              | Config authority 保存来源；Skill manager 校验 containment、格式、摘要和来源身份          |
| 规则或 instruction 文件                                     | 预览并按明确映射导入；没有 canonical contract 时不可导入          | 对应 instruction/config 领域定义优先级，外部内容不能覆盖系统、开发者或产品策略           |
| Agent 定义                                                  | 仅在 Agent definition authority 提供 typed import contract 后开放 | Agent/Multi-Agent authority 校验角色、工具请求和生命周期；Desktop 只呈现映射与诊断       |
| MCP 声明                                                    | 单独展示并要求用户确认，不因导入自动连接或获得凭据                | MCP/config authority 保存声明；连接、网络和凭据继续走各自授权                            |
| 认证文件、密钥、日志和历史记录                              | ❌ 不导入                                                         | Desktop 不读取 `~/.codex/auth.json`，也不把整个 `~/.codex` 或 `~/.claude` 注册为可浏览根 |

导入操作只授予已选择且经过规范化的内容根只读访问，并且必须可查询、禁用和移除。它不是
“以后同类工具都允许”的长期执行批准；导入 Skill 附带的脚本仍通过普通工具、权限与沙箱流程。
具体来源和激活语义由 [`skills.md`](skills.md) 定义，批准语义由
[`permissions.md`](permissions.md) 定义。

该功能即使首版很小，也不能整体放入 `crates/utils`。外部目录识别、格式映射、敏感内容排除和
配置 mutation 都属于产品领域语义；`external-agent-migration` 拥有只读发现与计划模型，Desktop 只
拥有交互，App Server 负责协调，各目标领域负责校验和落库。只有不理解 Codex、Claude、Skill、
MCP 或 Agent definition 的路径规范化、目录 containment 和文件 identity 原语可以复用
`crates/utils/path-utils`、`crates/utils/path-uri` 等基础 crate。

## 3. 目录边界

```text

├── src/
│   ├── main.ts
│   ├── bootstrap.ts
│   └── ash/
│       ├── base/
│       ├── code/
│       ├── editor/
│       ├── platform/
│       ├── sessions/
│       └── workbench/
├── generated/
│   └── app-server/
├── package.json
├── tsconfig.main.json
├── tsconfig.preload.json
└── tsconfig.renderer.json
```

`src/` 根目录属于宿主进程启动侧。`bootstrap.ts` 只配置必须在 Electron `ready`
之前生效的进程级策略，`main.ts` 在 bootstrap 完成后加载 Ash 应用入口。
`src/ash/` 是 Desktop 源码命名空间；其中 `code/electron-main/main.ts` 读取初始 Workbench Mode 并创建
`AshApplication`，`code/electron-main/app.ts` 持有服务、窗口、IPC 与退出生命周期。
Workbench 功能不得反向进入根 bootstrap。

Desktop 主进程创建应用后启动异步启动任务，不在 ESM 顶层等待 Electron `ready`。
`LifecycleMainService` 持有启动任务和取消信号，等待 `app.whenReady()` 后调用应用的初始化。
启动中退出时，先取消后续初始化，再等待正在执行的初始化结束，最后关闭服务；不能通过
抢先释放服务来结束启动。窗口打开前取消必须保留待恢复的窗口会话；窗口开始打开后，先完成
窗口设置，再进入可被窗口否决的正常退出。
`AshApplication.startupAfterReady()` 断言 Ready 前置条件，并在创建业务窗口前
完成 App Server gate。gate 成功后才创建 Workbench；主窗口在 `ready-to-show` 前保持隐藏，
启动过程不创建额外的 splash 窗口。主窗口和 Web 页面在启动入口应用主题快照，
首次有效布局后由 splash contribution 移除占位；快照按产品窗口和工作区隔离，
尺寸变化时只复用颜色。主题和布局服务保留实时状态的唯一所有权。
gate 失败时，Retry/Quit 对话框允许 supervisor
回到 stopped 后重新初始化，或按正常退出生命周期关闭应用。

Electron 自动化共用 `test/automation/playwrightElectron.ts` 的进程启动、诊断和退出管理。
恢复场景使用 `quit()` 完成窗口关闭参与者和状态保存，测试结束及启动失败使用 `close()` 销毁窗口。
窗口状态等待按页面对应的窗口 ID 检查实际焦点和全屏状态，独立于 Renderer 就绪；系统报告
桌面锁定时直接报告环境错误，不把它当作窗口切换成功。进程退出后才停止测试 daemon，
进程退出和 daemon 停止分别使用各自的期限。

前端 adapter 和构建工具直接引用 `.build/protocol/typescript/` 的生成快照，不手写 wire DTO，也不生成消费副本。构建入口自动准备这份 Git 忽略的产物，输入和输出未变化时复用缓存；源码匹配的后端包也可恢复完整产物，无匹配缓存或包时需要 Rust 工具链，协议修改可通过 `pnpm protocol:generate` 更新；职责和验证见 [App Server 协议来源](app-server-api.md#12-权威来源)。
生成的 `APP_SERVER_SCHEMA_HASH` 是 bundled Desktop 的 exact-schema 基线；Electron Main
必须比较 initialize response，hash 不一致时不得创建业务窗口或进入 Ready。

开发态与发布态共享 canonical Ash package contract。Python 开发组装器
`build/prepare.py` 按 target、JavaScript runtime 与 build profile 组装不可变 debug
package；Rust package store 在完整文件清单校验通过后发布编号 manifest，并用进程 lease 保护正在运行的 package。它读取 production builder
使用的同一份 runtime lock、校验 archive digest。`appServerDaemonExecutablePath()` 在开发态选择该
package root，在发布态选择 Electron `resourcesPath`，两者都只启动
`<package>/bin/ash-app-server-daemon[.exe]`，其 `connect` 命令负责取得共享服务连接。独立监听使用同包的
`<package>/bin/ash-app-server[.exe]`。两者都由开发与发布组装器
显式构建和校验。因此 ripgrep、sandbox helper 与 built-in Skills 不依赖开发机
`PATH`，缺失或 digest 不匹配会在 package preparation 阶段失败，而不是推迟到 App Server
initialize gate。

## 4. 主进程

Main 必须：

1. 从应用包内确定的绝对路径启动 `ash-app-server-daemon connect`；`ash-app-server-daemon` crate 串行化 start，启动独立 `ash-app-server --managed` 并连接 profile-scoped local authority，以
   connection prelude 用 `dir_root`、`dir_grant_source` 与产品服务身份选择隔离的 App Server 组合，并在交付 stdio 前完成真实 initialize
   readiness probe；显式诊断和恢复使用 `ash-app-server-daemon start|restart|stop|version` 的单行 JSON
   控制面；
2. 使用 `shell: false`，只传递环境变量 allowlist；
3. 在创建业务 UI 前完成 `initialize`；
4. 校验 protocol major、生成协议指纹和必需能力可用性，记录 server build 供诊断；
5. 将 stdout 仅交给 JSONL 协议解析器；
6. 对 stderr 做大小限制和 secret 脱敏；
7. 为启动、初始化、请求和关闭设置 deadline；
8. 采用有上限的指数退避处理崩溃重启；
9. 校验每个 Renderer IPC 的 sender、frame URL、origin 和参数；
10. 持有 Browser Target 与 Resource 的宿主侧所有权。

Main 不把 `ipcRenderer`、`fs`、`child_process`、`webContents` 或任意 JSON-RPC method
直接暴露给 Renderer。

Desktop 的系统与进程诊断由 `platform/process/electron-main/processMainService.ts` 拥有，
经可信窗口的 `process` IPC 通道提供 `IProcessService`；Desktop 与 Sessions 的 Renderer
入口装载 `workbench/services/process/electron-browser/processService.ts`。采集按请求执行，
不启动录制或后台轮询，也不复用 `memoryDiagnostics` 的录制状态。进程快照只包含 Desktop
Main 的子树，保留真实父子关系；独立 daemon 与远端进程不在此树中。OS 查询有五秒超时和
16 MiB 输出上限，不收集进程命令参数。Windows 使用 CIM 性能计数器，macOS/Linux 使用 `ps`。

问题报告的 Desktop 实现通过构造注入读取本机 OS、CPU、内存、GPU 与进程指标；Browser
实现只提供浏览器标识。两端分别标注 App Server 的版本、OS 和架构，不将服务器信息作为本机
信息。系统或进程诊断失败仍保留报告上下文和草稿，并在预览中标注失败。提交与认证继续由
现有 Rust Issue Reporter 拥有。远端进程聚合与 Workspace 性能扫描尚未实现。

Desktop 和 Agents 窗口通过 `workbench.action.openProcessExplorer` 打开只读进程查看器，
复用同一个 `IProcessService` 采集通道。界面显示本机进程树、CPU 使用率、驻留内存和 PID；
打开或手动刷新时采集快照，不轮询。树组件保留折叠与导航状态，可访问视图和复制操作包含
已折叠的子进程。刷新失败时保留旧快照并标注其来源；编辑器关闭后丢弃未完成的响应。
进程查看器不提供结束进程操作，Browser 不装载本机进程查看器入口。

本地 daemon 的 TypeScript 对接位于 `platform/app-server-daemon`：创建入口负责包路径、摘要、
环境变量与 `connect` / `connect-selected` 选择，开发重载器负责明确重启后台。
`code/electron-main/app.ts` 只装配启动器、窗口连接和重载器；SSH 启动与远程包定位仍由
`platform/remote` 拥有。`platform/app-server` 保留 renderer 协议客户端和 Main 连接转发。
窗口关闭只终止连接程序，实际共享后台的生命周期由 Rust daemon 管理。

当前 `ChildProcessJsonlTransport` 将子进程 stream lifecycle 与 JSON-RPC pairing 分开。它在积累无限 buffer 前按原始 byte 拒绝超过 1 MiB 的 frame，只接受严格 LF 和有效 UTF-8；outbound write 同时等待 callback 与 drain，并限制 pending write 数。child/stdio 任一错误都会关闭 transport；stderr 只保留 64 KiB ring，诊断读取时脱敏 credential。`close()` 异步、幂等，并在 graceful deadline 后强制终止。`pnpm run test:main` 覆盖分片 UTF-8、超限 frame、非法 framing、backpressure、stderr 和 close。

`JsonRpcPeer` 在 transport 之上负责双向 JSON-RPC envelope、request ID pairing、remote
error、timeout/abort、late/unknown/duplicate response、入站 handler cancellation、pending
上限和 listener 隔离。协议生成器输出 `APP_SERVER_METHODS` 与
`APP_SERVER_NOTIFICATIONS` typed definitions，Electron Main 通过 `AppServerClient` 使用；
产品代码不能传任意 method string 或手写 result 泛型。

正式包的 `ash-package.json` 绑定 first-party Server Host/daemon SHA-256、target、版本、protocol
metadata 和由这些字段确定性生成的 `buildId`。该清单随产品包进入签名边界；Desktop 在 spawn 本地
Server Host 前复验清单形状和二进制 digest，开发热重载不把可变产物伪装成签名发布物。

`AppServerSession` 独占一个 peer，只有 initialize response 同时通过 server identity、protocol major
和生成协议指纹、必需能力可用性检查后才进入 Ready，并保存 server info/capabilities。
前后端由同一次构建交付；schema hash 不同会拒绝连接，避免旧后端静默忽略新字段。

`AppServerSession` 是 connection lifecycle。它不是产品 `Session`，不得保存产品 Session
membership、lineage 或权威业务状态；Renderer 只维护可以丢弃并重新读取的 `ISession / IChat`
前端对象。
`AppServerSupervisor` 只接受绝对 executable、显式 child environment allowlist，并管理
Stopped/Starting/Initializing/Ready/Stopping/Crashed/Restarting 状态、initialize deadline、
有界指数退避和 crash budget。崩溃会拒绝旧 Session 的 pending request；新 Session 不自动
重放结果未知的副作用操作。

结构化 IPC router 集中注册有限 channel，并在调用 validator/handler 前同时验证目标
webContents、main frame identity 和确切入口 URL。各能力在自己的
`platform/<capability>/electron-main/*IpcRoutes.ts` 中拥有 channel、exact-shape validator 与
App Server method 映射；`platform/agentHost/electron-main` 只拥有连接状态、通用 Resource
route、Supervisor、Session 与 JSON-RPC transport。通用可信 router 和 exact-shape validation
primitive 位于 `platform/ipc/electron-main`，不反向依赖任何产品能力。`code/electron-main/app.ts`
是这些 route factory 的 composition root。unknown field、错误 enum、空 ID 或畸形 Turn input均
不会到达 App Server。协议生成 runtime validator 后，应替换这些同形显式 validator 的来源而
不改变 router 边界。

### 4.1 Workspace 身份与窗口策略

Electron 主进程由 `code/electron-main/main.ts` 编排启动，`app.ts` 装配产品服务并管理应用事件。
进程参数归 `platform/environment/node/argvHelper.ts`，系统默认数据目录归同目录的
`userDataPath.ts`，外部窗口启动请求归 `platform/launch/electron-main/launchMainService.ts`。
`WindowsMainService` 统一拥有窗口注册、活动窗口选择和工作区复用；`app.ts` 只保留窗口对应的
App Server、模式和产品资源。Windows 最近项目跳转列表由 `WorkspacesHistoryMainService` 更新。

`platform/windows/electron-main/windows.ts` 只定义多窗口服务契约。单窗口构造参数、标题栏与
边框策略由 `windowImpl.ts` 拥有，辅助窗口复用同一实现；持久化位置的屏幕校验与调整由
`windowsStateHandler.ts` 拥有，与位置恢复和保存保持在同一模块。

Agent Window 注册 Workbench 的 [`WindowMaterialContribution`](../src/ash/workbench/contrib/modernUI/electron-browser/windowMaterial.contribution.ts)，
提供侧栏设置和固定侧栏容器。贡献根据主题、透明度偏好和侧栏尺寸调用 `INativeHostService.setWindowMaterial`。
每个 `CodeWindow` 的 [`WindowMaterialController`](../src/ash/platform/windows/electron-main/windowMaterial.ts)
负责选择 Windows Mica、AppKit 原生侧栏或 Electron 侧栏材质。macOS 26 及以上使用单个 `NSSplitViewItem` 侧栏，由 AppKit 随窗口激活状态调整外观。Workbench 控制宽度和交互。材质关闭时，控制器恢复最近一次收到的主题底色。
[`platform/window/electron-main/window.ts`](../src/ash/platform/window/electron-main/window.ts) 统一读取原生窗口句柄。Windows 用它查询客户区尺寸，macOS 侧栏和菜单共用 Objective-C 绑定，各自按需加载 AppKit 方法。

辅助窗口创建后由 `app.ts` 接入 `LifecycleMainService.registerAuxWindow`。退出期间，生命周期
服务阻止 Electron 提前关闭辅助窗口，让所属主窗口先完成 Renderer 布局保存握手，再由主窗口的
资源作用域释放辅助窗口；普通关闭及退出被否决后的关闭仍走原有流程。

`platform/windows/electron-main/windowImpl.ts` 的 `CodeWindow` 拥有每个窗口的 Renderer 就绪、
加载、开发服务器断线重试、重载协调及标题栏主题／模态 dim 状态；`WindowsMainService` 通过
实例化服务创建它，构造注入日志、系统对话框、生命周期、主题和辅助窗口服务。文件打开请求
通过 `sendWhenReady` 等待 Renderer，并在请求取消时移除待发消息；URL 分发和工作区切换等待
同一窗口的 `ready()`，不再保留另一份页面就绪表。
重载仍先完成生命周期服务的关闭参与者握手，否决时保留当前页面。无响应窗口提供重新打开、
关闭和继续等待，恢复后取消提示并忽略迟到结果；Renderer 退出后可在原窗口重建页面，或关闭
并释放资源。系统提示使用客户端语言目录。App Server 连接、权限和产品 IPC 装配仍归应用入口。

2026-10-18，首批完整测试编译、75 项定向单测（另有 2 项 Windows 专属跳过）、Main／Renderer
构建及 macOS Electron 8 项窗口回归通过。真实窗口覆盖 Workbench／Sessions 冷启动与重载时
HTTP 断线、英中无响应恢复和真实 Renderer 崩溃后重开；OS 对话框的用户响应由测试控制，恢复后
通过 Electron 检查实际 DOM、键盘焦点和窗口身份。证据位于 `.build/codewindow-alignment/`。
该批验证覆盖上述初始职责，不表示整个 VS Code 窗口契约已齐备；Ash 尚无 CLI 扩展测试窗口入口，
上游 `f79427132b3` 的测试专用 60 秒宽限及失败退出没有生产消费者，当前不注册该策略。

后续审计沿现有生产调用链补齐以下端口，外围原有的重复实现已退出：

| 生产入口                         | `ICodeWindow` 端口与唯一职责                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 激活、窗口选择器、恢复窗口及托盘 | `id`、`lastFocusTime`、`focus()`；窗口记录实际焦点时间并恢复最小化窗口，多窗口服务只比较各 owner 的时间                              |
| 关闭、全屏和 Renderer 状态通知   | `close()`、`onDidClose`、`isFullScreen()`、进入／退出全屏事件；关闭通知完成后释放资源，缩放 wheel 监听随窗口释放                     |
| 新窗口尺寸与最后关闭位置         | `getBounds()`、`serializeWindowState()`；读取 OS 普通窗口矩形及当前模式，显示器归一化和持久化仍归 `WindowsStateHandler`              |
| 文件启动与窗口消息               | `send()`、`sendWhenReady(channel, token, ...)`；检查窗口及 WebContents 存活，取消后不投递，重复 ready 不重发                         |
| 邀请、handoff 与 CLI 等待        | `onWillLoad`／`ILoadEvent`／`LoadReason`、`whenClosedOrLoaded`；只处理主框架新文档，子框架及页内导航不终止当前文档，崩溃另走失败取消 |
| macOS 新建窗口标签               | `addTabbedWindow()`；父窗口在异步创建期间关闭时，由原 owner 关闭新窗口                                                               |

`CodeWindow` 的公开契约仍按实际消费者裁剪：represented filename、document edited、application badge、
Touch Bar、profile、backupPath、extension development/test host 和自定义 zoom override 没有当前
Ash 调用方，不注册空端口；工作区配置、Remote authority 与产品连接继续消费各领域 owner。
辅助窗口沿其同 Renderer 的 `AuxiliaryWindow` 生命周期管理；固定窗口、系统标签导航等仅有 OS
操作的路径继续由窗口操作服务调用 Electron，不新增同名中转层。Renderer 崩溃诊断保留
Electron 的 reason 与 exitCode。验证证据目录为 `.build/codewindow-remaining/`。

连续批次暴露了窗口选择器把瞬时 OS 焦点当作命令发起窗口的问题：两次异步调用间失焦时，
所有 `focused` 都可能为 false，导致 current 标记丢失。窗口列表现在由 Main 根据可信调用方
上下文返回独立的 `current`；辅助窗口名称沿现有 IPC 校验归属，命令在 await 前捕获目标，
选择器与快速切换均使用调用方身份。真实 Electron 回归主动让应用失去 OS 焦点，旧实现稳定
缺失标记，修复后仍保留一个 current；窗口焦点状态及真实焦点断言继续独立验证。

最终 232 项定向单测通过（另有 2 项 Windows 专属跳过），Main／Renderer 构建、Main／自动化
类型检查及格式检查通过。macOS 完整相关 UI 窗口批次 22 项、连接 App Server 批次 18 项，
以及连续 5 轮窗口批次 45 项全部通过；包含真实 CLI 可执行文件和 `.app` 启动、文件等待、
工作区切换、共享缩放持久化，以及 Workbench／Sessions 英中崩溃恢复和 HTTP 断线恢复。
验收同时修复了空终端检查点在无 PTY 宿主重载时仍要求 attach 能力的问题，非空检查点仍按
原契约校验和重连。连续回归还捕获测试清理逐个 destroy 后再 exit 时的 Cocoa 焦点切换崩溃；
清理改由 Electron 的 app.exit 统一销毁，仍拒绝异常退出，以上完整批次与连续批次均在修复后
通过。首次失败诊断与最终记录保留在 `.build/window-focus-fix/`。

当前实现明确区分两个所有权边界：

- `platform/workspace`（单数）定义一个窗口当前工作区的模型、结构化标识、
  `WorkbenchState` 和 `IWorkspaceContextService`；
- `platform/workspaces`（复数）负责解析、识别和管理工作区，包括本地多根文件、最近项目、
  临时工作区文件、逐目录授权、运行时目录集合更新，以及已解析 Remote Folder 的同 SSH host 重连。

Desktop 在创建窗口前由 `WindowsMainService.resolveWorkspaceOpenTarget()` 解析启动目标，
并产生不可变的 `IAnyWorkspaceIdentifier`：

- 无项目参数为 `Empty`；
- 目录参数或 `--folder <path>` 为 `Folder`；
- `.ash-workspace`、`.code-workspace` 文件或 `--workspace <path>` 为 `Workspace`。

`resolveWorkspaceOpenTarget()` 只在 Node/Electron Main 中规范化路径、判断文件类型并为
Folder/Workspace 产生稳定 ID。标识采用 `{ id }`、`{ id, uri }` 或
`{ id, configPath }` 的结构，不存储重复的 `WorkbenchState` 判别字段。窗口状态策略从标识
推导状态：按用户明确指定的 Ash 产品要求，`EMPTY`、`FOLDER`、`WORKSPACE` 与 Agents
新窗口统一使用 `1200 × 800` 默认尺寸，单位为逻辑像素。这是对本地 VS Code 默认值的明确
调整：VS Code 的空窗口为 `1200 × 800`，工作区和 Agents 窗口为 `1440 × 900`。
`WindowsMainService` 统一记录 Workbench 与 Agents 的活动顺序，
为两类新窗口提供最后活动窗口、最后关闭窗口、已有窗口位置和共享 profile 设置。
`WindowsStateHandler.getNewWindowState()` 先恢复具体 Workspace/Folder/空窗口备份的已存位置；
只有没有活动窗口时，才使用最后关闭窗口或共享 `windowsState.lastActiveWindow` 的位置。
其余新窗口遵循 `window.newWindowDimensions`：`default` 按屏幕边界居中，
`inherit` 继承最后活动窗口的普通尺寸和位置，`offset` 继承并按 30 个逻辑像素错开，
`maximized` 和 `fullscreen` 指定启动模式。默认窗口也避开与已有窗口相同的横坐标或纵坐标。
全屏继承只继承模式，普通尺寸仍取新窗口所属种类的默认值。多屏时 macOS 选择鼠标所在屏幕，
Windows/Linux 选择最后活动窗口当前所在屏幕；最终普通矩形限制在屏幕可用区域内。
大屏不会放大默认窗口；可用区域不足时，宽高分别缩小到可用区域上限，扣除任务栏等占用。
系统缩放通过屏幕的逻辑可用区域影响这个上限，不重复乘除默认尺寸。单屏下这与 VS Code
的尺寸限制规则一致。多屏边缘处理按用户要求保留 Ash 的规则：新窗口和带有 `workArea`
记录的窗口在恢复、调整屏幕位置时，把完整窗口限制在目标可用区域内，保证标题栏、窗口按钮
和内容可见。这是有意保留的产品差异；本地 VS Code 的多屏校验只要求普通窗口与目标屏幕
相交，允许部分窗口超出边缘。

具体窗口位置由 Workbench 的 `windowsState.openedWindows` 与 Agents 的
`sessionsWindowState.openedWindows` 分别保存；每个记录用 `workspaceIdentifier`、`folder`、
`backupPath` 或 `emptyWorkspaceId` 绑定 UI state。两类窗口共同更新
`windowsState.lastActiveWindow`；退出时按活动顺序保存，关闭事件不能覆盖这份退出记录。
`window.newWindowDimensions` 与 `window.restoreFullscreen` 均为应用级设置。
已保存的全屏模式仅在 `window.restoreFullscreen` 开启或应用更新重启时恢复。
旧的 `windowState` 与 `windowState.empty` 键不会迁移或读取。

窗口 UI state 同时保存普通窗口矩形、显示器 ID 和该显示器的逻辑可用区域 `workArea`。
分辨率、系统缩放或显示器位置变化时保留用户保存的逻辑宽高，并按可用区域原点的移动调整位置；
仅在目标可用区域放不下窗口时缩小窗口。屏幕本身小于最小尺寸时，以可用区域为限。
显示器移除时选择距原窗口中心最近的可用显示器。
`WindowsStateHandler` 统一处理重启恢复与运行中的显示器变化，并在窗口资源释放时移除监听。
跨显示器拖动结束后按目标可用区域调整尺寸，保留拖放位置的中心，拖动过程中不主动调整大小。
最大化和全屏期间只更新普通窗口矩形，退出对应模式后应用；界面字号仍由系统 DPI 和
`window.zoomLevel` 决定。没有保存过 `workArea` 的窗口在下次保存时记录当前显示器信息。

窗口种类和工作区另存于 `windowSession` 状态，不与窗口位置混用。`WindowSessionStateHandler`
在窗口打开、获得焦点、关闭和退出时保存清单；`WindowsMainService` 按设置筛选需要恢复的窗口；
`app.ts` 只负责创建对应的 Workbench 或 Agents 窗口。正常启动默认恢复上次仍打开的全部窗口，并把
最后使用的窗口带到前面。`window.restoreWindows` 是共享 profile 中的启动偏好，支持
`preserve`、`all`（默认）、`folders`、`one` 和 `none`。直接指定 Folder 或 Workspace 时，
除 `preserve` 外以本次目标为准。手动关闭的窗口从清单移除；关闭最后一个窗口导致应用退出时，
保留该窗口作为下次启动目标。Agents 窗口可以单独恢复，不要求同时打开 Workbench。
Workbench 与 Agents 使用固定产品入口，窗口恢复只依赖窗口种类与工作区；旧记录中的模式字段在读取时移除。
`LifecycleMainService` 在更新安装时记录目标版本；首次启动该版本时，无论 `window.restoreWindows` 当前选项如何，
均恢复上次打开的全部窗口，然后清除更新标记。普通启动继续遵循用户设置。
Workbench 的 `workbench.editor.restoreEditors` 默认开启。`WorkbenchLayout` 判断是否恢复编辑器，
`EditorParts` 将主编辑器与独立编辑器窗口的标签页、分组、激活项和视图状态保存在各自工作区的状态中，并在窗口重新打开时恢复。
关闭该选项只跳过常规编辑器状态；未保存内容仍从工作副本备份恢复。

连接共享 Rust 后端的 Electron 编辑器把未保存内容写入 profile SQLite，使用稳定的工作区 ID
和完整资源 URI。Renderer 负责序列化、恢复编辑器及旧 IndexedDB 内容迁移，Rust 负责原子保存、
版本冲突和备份目录。启动时 Renderer 查询待恢复的工作区，Main 只负责打开窗口，因此
`window.restoreWindows: none` 仍会恢复含未保存内容的工作区。保存或放弃修改按已观察的版本删除备份，
恢复失败不消费正文。浏览器和无后端 UI 模式仍使用 IndexedDB。
共享协议及其他客户端的接入状态见 [备份约定](../crates/app-server-protocol/README.md#未保存内容备份)。

Renderer 通过受信 IPC route 和 `workspace.getWorkspace()` 读取该身份，并在
`parseWorkspaceIdentifier()` 校验和恢复 URI。`services/configuration/browser/configurationService.ts` 的 `WorkspaceService` 根据该标识构造当前
`IWorkspace`，并从 `configuration` 或单根 `folders` 推导 `WorkbenchState`。Workbench
contribution 不得通过该服务直接访问文件系统。单根 Folder 启动时，Electron Main 将该根
配置给 App Server。Workbench 与 Agents 共用 `AgentHostFileSystemProvider`，将资源 URI
映射为已授权目录及根相对路径；未命中宿主环境目录的资源通过 `fs/resolvePath` 查询后端的
Environment / Session 目录归属。路由不依赖当前 Workspace 或选中对话，打开的文件不会因切换
对话而改写目标目录。解析结果不是授权凭据，每次读写仍由既有 filesystem endpoint 检查当前
目录权限、路径策略与 revision；连接重建丢弃旧路由和迟到响应。`getWorkspaceFolder()` 只描述
当前项目范围，不保存历史对话目录来支持文件访问。文件监听使路径大小写观察失效时，正在进行的
解析重新查询当前规则，不把普通文件变化当作取消操作；断线和 provider 释放仍取消旧请求。
只读 `initialText` 是内容提供方的快照，Diff 模型不会因磁盘通知或窗口重新聚焦而重读工作文件。

目录枚举、metadata、有界原子写入、filesystem invalidation 与最终边界授权由 Rust / App Server
完成。文件 provider 的 `readFile()` 返回原始字节和不透明 revision；公共 `FileService` 按 scheme
路由读写，并为文本调用执行保留 BOM 的严格 UTF-8 解码和编码。provider 的 `writeFile()` 接收
原始字节及 create、overwrite、expectedRevision；文本保存允许创建或覆盖，二进制导入要求目标
不存在。App Server 的字节写入使用显式 mode，并由 Rust 在发布锁内完成版本校验。
`FileService` 按 provider capability 阻止只读修改，能力变化使 metadata 失效。`TextFileService` 继续负责编辑器的
文本格式、BOM 与保存策略。App Server 通过连接所属的 resource 分块传输文件字节，Renderer
在读取成功或失败后释放该 resource。`readFileStream()` 按 provider capability 选择分块读取，
保留位置、长度和大小限制；其他 provider 使用现有字节读取路径。PDF 加载使用这一统一入口并传播本地取消。
Node 描述符、浏览器 stream reader 和 IPC 订阅各由创建者释放。文件读取保持既有的 50 MiB 上限；其他 resource 默认
16 MiB，所有 resource 仍共享每连接 64 MiB 和 128 个句柄的配额。

`FileService.watch()` 对相同 URI 和规范化选项共享 provider 句柄，最后一个调用方释放、provider
注销或服务销毁时关闭句柄；`WorkspaceWatcher` 随当前目录集合更新注册。Rust 继续拥有授权目录
的 OS 监听和 `fs/changed`，Renderer 的 watch 不重复建立系统监听。Electron profile 目录的
OS 监听由 Main 中唯一的 `DiskFileSystemProvider` 持有，随应用关闭释放。各窗口通过标准
`localFilesystem` channel 接收变化；窗口或读取订阅结束时只释放所属 IPC 资源。Node channel
拥有操作校验、URI / 字节序列化和稳定文件错误分类，Electron channel 提供宿主授予的 profile 入口。
同路径写入由 `ResourceQueue` 串行，文件发布与 rename 使用共享的 Windows 重试实现。
IndexedDB 连接和事务由 `base/browser/indexedDB.ts` 管理，关闭时中止未完成事务；revision 校验与写入仍在同一事务。
`BroadcastDataChannel` 提供跨窗口消息，在缺少 `BroadcastChannel` 时使用 storage event。
浏览器选取的文件夹由 `HTMLFileSystemProvider` 通过 `webFileSystemAccess.ts` 的浏览器契约检测并接入
`FileSystemObserver`，把变化和移动前后的路径转成 FileService 事件。观察失效或页面恢复焦点、重新可见时，
通过失效通知重读打开且未修改的文件和已加载、展开的 Explorer 目录；不支持观察 API 时同样使用这条前台回退路径，
后台不轮询，也不自动请求权限。最后一个 watch 释放时移除页面监听，取消或卸载 provider 时断开观察器；
未保存内容继续由文本模型保护，保存时校验内容 revision。

Files 的 import 对齐按当前调用职责核对。工作区系统监听、重扫和跨窗口存活的状态属于 Rust
`file-watcher` / Workspace；profile 监听直接使用 Node 文件系统，浏览器监听使用其授权句柄。
对应依赖的职责与落位如下：

| VS Code 依赖职责                   | Ash 的调用路径与 owner                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 浏览器句柄与观察 API               | `webFileSystemAccess.ts` 提供契约，浏览器 host 检测能力，HTML provider 管理授权句柄与观察器                           |
| IndexedDB 连接、事务与跨窗口通知   | `base/browser/indexedDB.ts` 负责提交与关闭；`BroadcastDataChannel` 负责通知和 storage event 回退                      |
| 流、缓冲区、取消与文件描述符 IO    | `base/common/stream.ts`、`buffer.ts` 与 `files/common/io.ts`；PDF 和支持流 capability 的 provider 使用同一读取契约    |
| IPC 操作分派与宿主入口             | `IChannel` 连接客户端与 Node channel；Electron channel 只补充 Main 授予的 profile 入口                                |
| 同资源写入队列与发布重试           | `ResourceQueue` 串行处理，`pfs.Promises.rename` 负责 Windows 重试，provider 保留 revision 校验                        |
| watcher 进程、重扫与持久工作区状态 | Rust `file-watcher` / Workspace；profile 和浏览器分别由各自 provider 管理，不另建 Parcel 或 TypeScript watcher 子进程 |
| 路径、URI 传输、资源索引与环境注入 | URI、Node path、channel URI 序列化、现有 Map 和 Main 的 root 授权注入分别满足当前调用                                 |

仅上游使用的内存文件系统、watcher 子进程入口、专用索引和统计接口没有 Ash 生产调用方，
不通过新增空端口补齐 import。通用 `FileService` 和 provider 契约依赖 base，不依赖 RPC。
`IFileApi` 是 App Server 文件适配边界的 typed RPC 端口，通用 provider 和 `FileService` 使用独立文件契约。
文件级静态 import 图用于检查循环依赖，目录间的引用方向不能代替这项检查。

Workbench 文本文件的共享服务标识与契约位于 `services/textfile/common/textfiles.ts`，
唯一解析、保存实现位于 `services/textfile/browser/textFileService.ts`。Workbench 与 Sessions
通过容器注入 `IFileService`、`IFilesConfigurationService` 和 `IElevatedFileService`，共享 BOM、取消、只读策略和
revision 冲突行为。已确认保留 Ash 专属的 `services/textfile/common/textFileService.ts`
请求、结果与错误类型，以及 `AgentHostFileSystemProvider` 和 `files/{common,browser}/fileApi.ts`
的 Rust 适配职责；旧 common 文件不再承载实现，也不转发新 owner 的导出。

VS Code 的 `workbench/services/files` 按生产调用职责对齐：

| 上游文件                                     | Ash 的落位与职责边界                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `common/elevatedFileService.ts`              | 同路径 `IElevatedFileService`，保留 `isSupported` / `writeFileElevated`；当前消费方传入 `VSBuffer`，结果沿用 Ash metadata / revision 契约。 |
| `browser/elevatedFileService.ts`             | Web 注册不支持提权的实现；系统权限保存失败保留 dirty 内容，不显示管理员重试入口。                                                           |
| `electron-browser/elevatedFileService.ts`    | Electron 本地 `file:` 资源通过具备提权能力的 provider 执行；服务本身不管理模型、OS 进程或临时文件。                                         |
| `electron-browser/diskFileSystemProvider.ts` | profile 读写由平台 IPC client 访问 Main provider；工作区读写由 Rust 授权。尚无 Renderer 独立磁盘 provider 的调用职责。                      |
| `electron-browser/watcherClient.ts`          | 工作区 OS 监听由 Rust 持有，profile 监听由 Main 持有；没有 utility worker watcher 的生产调用方。                                            |

显式保存遇到 OS 权限错误后，Workbench 使用现有可访问对话框取得管理员重试选择，再从同一
工作副本保存队列取得快照，跳过已执行的保存参与者。Ash 目录授权拒绝不能触发 OS 提权。
`fs/writeFileElevated` 由 Rust 保留 `WriteFiles` 授权，启动当前可执行文件的一次性内部角色，
通过 macOS 系统授权、Linux pkexec 或 Windows UAC 执行；Main 只转发通信。
随机 capability 认证的 loopback socket 传输原始字节；capability 存于私有临时文件，完成或取消后清理，凭据、文件内容和密码不进入命令参数。
helper 在固定目录内准备临时文件，保留权限，校验文件身份和原字节 revision，最终提交前再次检查；
取消在提交前清理临时文件，提交后等待真实回执，回执丢失则保留 dirty 并要求重读。
远程 URI 不提供这个编辑器入口，系统监听仍由原 owner 持有。

参考核对使用相邻仓库的公开行为：VS Code 提供 Workbench 提权服务契约和 Web 能力分支；
Codex 的 `app-server/src/request_processors/fs_processor.rs` 保留 typed 字节写入和授权边界，
其 Windows elevated sandbox 角色不能直接作为编辑器管理员保存；Zed 的
`project/src/buffer_store.rs` 在保存前捕获版本、编码和 BOM，`fs/src/fs.rs` 使用目标父目录的
临时文件原子写入。Ash 按这些可观察约束实现自己的模型快照、Rust 授权和原子发布。

Workspace 内容搜索通过独立的
`grep/search/start|read|cancel` contract 接入；其 ownership 与限制见
[`search.md`](search.md)。Desktop 已接入保存命令、dirty state 和 watcher 消费；
多根 Workspace 内容访问按目录身份路由。

首次进入未授权目录时，Electron Renderer 在窗口内显示目录权限选择，启动阶段也先完成选择再
建立 Workbench。Electron Main 提供按当前语言翻译的文案并等待选择；App Server 保存目录能力。
启动前的 `IDirectoryPermissionRequestService` 负责取得目录授权选择，`IWorkspaceTrustManagementService` 按当前
Workspace 各目录的实际权限提供界面状态和变化通知；它每次从 App Server 读取权限，不保存独立的
“已信任”配置。只有全部目录具备开发权限时，界面才视为已信任。只读授权显示“只读文件夹”；
允许部分开发操作的目录显示“受限工作区”。文件读写和命令执行仍由 App Server 按具体权限检查，
编辑器自身的只读状态只针对有文件工作副本的编辑器。

目录信任的前端 owner 对应 VS Code 的
`platform/workspace/common/workspaceTrust.ts` 与
`workbench/services/workspaces/common/workspaceTrust.ts`。
`IWorkspaceTrustManagementService.getUriTrustInfo` 返回 URI 的信任状态与精确权限集合，
Workspace 状态从各目录结果派生；部分授权、空授权集合与未授权保持区别。
Ash 的异步权限读取和只读状态是该契约的扩展，不能以信任布尔值替代 Rust 的逐项授权。

`platform/workspace/browser/workspaceTrustApi.ts` 负责 Rust 授权的读取、列表、创建、保存与撤销适配。
Renderer 的 `workspaceTrust` API 在 Workbench 和 Sessions 的服务容器中注册；打开目录时
也使用同一 API，通过 `config/directoryGrants/list|read|set|forget` 与后端 config owner 对接，
授权通过修订号和 command ID 提交，启动时仍由 `env/dirs/set` 原子应用所选授权。
当前工作区（包括远程工作区）的信任检查通过 `env/dir/read` 按已激活目录 ID 读取有效权限，
不把 profile 中保存的授权当作当前运行时授权。该只读请求可供 Browser 使用，
不提供路径发现、授权列表或修改能力；未知、已移除和已失效的目录被拒绝。
工作区、授权、远端解析或目录恢复完成通知会使在途读取失效；旧结果不再发布为当前信任状态。
设置中的目录授权列表、精确权限编辑和撤销使用 `IWorkspaceTrustApi`，设置模型只持有草稿、
可见页快照和修订冲突状态，不保存另一份授权配置。目录别名以 Rust 返回的目录身份匹配，
修改文件和命令能力时保留未编辑的发现与配置能力。
语言提供者和诊断服务注入 `IWorkspaceTrustManagementService`，通过 `getUriTrustInfo`
检查每个目录同时具备 `useLanguageServices` 和 `executeCommands`；部分授权无需满足完整开发信任。
桌面权限变化由信任服务通知，撤销后移除提供者并停止后续同步；Web 仍由后端检查已认证工作区，
不新增目录授权宿主能力。旧 `dirPermissions` 服务标识、Renderer 属性和注册已退出生产调用链。

工作台的 `IWorkspaceTrustRequestService` 合并同一工作区的在途信任请求，发出普通或启动请求事件，
由 Workspace Trust contribution 使用当前窗口的对话框呈现。取消、窗口释放和工作区切换会结束原请求；
旧请求的异步完成不能结束新请求。已信任的工作区直接返回成功，受限模式下拒绝或取消不会增加权限。
`workspaceResolved` 在目录环境与 canonical 身份首次读取完成后释放，`workspaceTrustInitialized`
还会等待首轮信任切换参与者；暂时启动或恢复中的连接不会提前释放这两个屏障，终止失败按受限状态结束等待。
终端创建会先等初始化，并在缺少命令权限时请求信任；自动任务等待切换结束后再检查信任。

`setWorkspaceTrust` 与 `setUrisTrust` 通过同一 Rust 授权 API 保存并恢复有效目录环境，随后依序等待
`addWorkspaceTrustTransitionParticipant` 注册的语言提供者与诊断同步。`onDidChangeTrust` 仅在参与者
完成后发布布尔状态，信任请求也在这之后完成。`onDidChangeTrustedFolders` 负责权限与来源失效通知，
因此不改变信任布尔值的部分授权变更仍会更新界面和语言能力。前端同步查询使用可失效的派生投影，
不保存另一份授权清单。多根目录的授权保存不是跨目录事务；部分保存失败仍恢复已保存的有效权限，
但不会将整个工作区报告为已信任，也不会自动重试修订冲突。

编辑器窗口的 Workspace 不归 Session catalog 所有。前端 `ISession.workspace` 只描述该 Session
使用的 Environment、`cwd` 和目录；它可以帮助界面显示位置或请求切换运行环境，但不能改变窗口
Workspace，也不能授予目录权限。选择另一个 Environment 中的 Session 时，由宿主建立对应
App Server 连接并重新读取 Session/Thread；Renderer 不直接读写 SQLite，也不能在旧连接上执行
目标 Session。

当前限制：

- 运行时支持单根 Folder authority 切换、关闭项目、本地多根 Workspace 文件解析和最近项目；
- 工作区文件采用 JSONC，`folders` 支持相对路径、绝对路径、本地 `file` URI、目录名称和稳定目录身份；
- “将文件夹添加到工作区”“从工作区移除文件夹”“将工作区另存为”由工作台 editing service 发起。
  从单目录增加根时创建 profile 下的临时工作区文件；另存时重算目录相对路径，保留注释及
  `settings`、`tasks`、`launch`、`extensions` 等其他配置。窗口和编辑器内容在操作中保留；
- 桌面监听工作区文件所在目录，支持其他编辑器的原子替换。`folders` 变化先解析、逐目录取得授权并
  通过 renderer 询问 working-copy owner：移除或新增嵌套根若改变脏文件的目录归属，会拒绝更新，要求先保存或还原。
  主动编辑先按修订号写入元数据，再调用 renderer 所有的 App Server `env/dirs/set`，
  成功后发布同一窗口的已解析 Workspace。磁盘冲突不会先撤销后端目录；后端拒绝时仅回滚本次写入的
  文件修订，不覆盖外部更新的版本。外部文件的无效编辑、脏文件拦截或后端拒绝保留上次接受的目录，
  修正问题后再次保存工作区文件会重试。工作区文件自身通过精确到文件的
  元数据通道读写和监听，不能借此浏览或修改其父目录内的其他文件；
- 普通单文件参数复用可包含文件的已有工作区，否则选择共同父目录并取得授权，再打开文件编辑器；
- Explorer 按需读取目录并消费 `fs/changed` 自动刷新；文件编辑器通过共享文本服务保存。
- 本地多根支持增删、保存和配置文件实时同步。SSH 多根的目录须属于同一个远端主机，配置文件保存在 Desktop 本地。
- LSP 文档按目录 ID 隔离；后端仅接受相对路径的 code-intelligence overlay 仍限单目录窗口，
  多根窗口不向它提交文档，避免调整根顺序后把同名文件同步进错误索引。根变化会清理保留执行根的旧 overlay，
  并为现有模型重新计算 LSP 目录 ID 和相对路径；移除的执行根由后端退休流程清理；
- 空窗口的未保存内容已由共享 Rust 备份服务保存和恢复；恢复身份使用工作区 ID，
  不依赖磁盘 `backupPath`。从目录进入工作区或另存工作区时暂停备份生产者，
  通过 `backup/move` 提交源记录的已观察修订号；Rust 的 SQLite Immediate 事务在同一事务中检查源／目标冲突、
  移动记录和清理旧 scope。冲突或存储故障整体回滚，不会留下部分移动；返回值仅包含已迁移记录的修订号，
  前端仅沿用此前已经观察的源修订，不确认尚未解释的格式、其他写入者的新版本或目标中其他尚未恢复的内容。后端需支持该事务方法；不支持时操作明确失败。
  普通打开另一工作区仍保留其独立备份，不执行迁移；
- 启动目标无效时记录错误并安全回退到空窗口。

### 4.2 多根工作区文件与职责核对（2026-10-17）

参照本地 VS Code `a2acc8c864a42fbf386e59d9335281fce3362c5f`，比较生产 TS/CSS（排除测试）。
本表区分文件位置与能力范围；不通过无调用方文件补齐数量。

| 相对 `src/ash/` 的范围          | 双方同路径 | 仅 Ash | 仅 VS Code |
| ------------------------------- | ---------: | -----: | ---------: |
| `platform/workspace`            |          2 |      3 |          3 |
| `platform/workspaces`           |          4 |      4 |          2 |
| `workbench/services/workspaces` |          7 |      1 |          6 |
| `workbench/contrib/workspace`   |          1 |      0 |          3 |

工作区的前端职责与实际调用链：

| owner                                                                                                                                        | 职责与消费端                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/configuration/browser/configurationService.ts` 的 `WorkspaceService`                                                               | 同一实例提供配置与 `IWorkspaceContextService`。持有窗口已接受状态的不可变快照；folder/state/name 分层事件供菜单上下文与窗口标题消费，原子的 `onDidChangeWorkspace` 供目录路由和授权生命周期消费。Main 仍拥有窗口已提交状态。 |
| `services/workspaces/common/workspaceEditing.ts`                                                                                             | 用户动作消费的编辑契约；不持有目录状态，也不承载 IPC DTO。                                                                                                                                                                   |
| `services/workspaces/browser/abstractWorkspaceEditingService.ts`                                                                             | 共享的增删根操作、工作区保存路径选择与脏文件归属保护。                                                                                                                                                                       |
| `services/workspaces/electron-browser/workspaceEditingService.ts`                                                                            | 将已检查的编辑意图提交给窗口宿主；等待宿主接受，不自行发布新目录。                                                                                                                                                           |
| `services/workspaces/browser/workspaceEditingService.ts`                                                                                     | Browser 目录句柄模式的串行元数据编辑：临时配置写入 profile，另存使用 FileService 保留 JSONC，接受失败按 revision 回滚；配置 watcher 经同一 host 入口重读。目录状态仍由 WorkspaceService 唯一发布。                           |
| `services/dialogs/{browser,electron-browser}/fileDialogService.ts` 与 `browser/abstractFileDialogService.ts`                                 | 文件／目录选择与 pick-and-open 流程，打开结果交给 `IHostService.openWindow`。                                                                                                                                                |
| `services/host/{browser/browserHostService,electron-browser/nativeHostService}.ts`                                                           | 各运行环境的打开操作；Browser 的目录句柄和已认证 Web 会话分别沿原授权边界处理，Desktop 沿 Main 窗口生命周期打开。Sessions 的执行上下文不由编辑器打开动作替换。                                                               |
| `services/workspaces/{browser,electron-browser}/workspacesService.ts` 与 `platform/workspaces/electron-main/workspacesHistoryMainService.ts` | `IWorkspacesService` 是最近项目的唯一领域入口。Browser 记录已接受的上下文并使用浏览器 profile；Desktop 由 Main 记录并持久化。Welcome 直接查询和订阅该入口，通过 host 打开记录，不再维护第二个 recent service。               |
| `platform/workspaces/electron-main/workspacesManagementMainService.ts`                                                                       | 解析工作区文件，并串行持久化、检查修订、取得授权和提交后端目录；成功后更新 Main 窗口上下文。                                                                                                                                 |

`IWorkspaceEditingService.enterWorkspace` 在共享编辑服务中检查脏配置，再通过当前 Host 进入已有工作区；
Browser 保存后的进入与外部配置重载使用这个公开入口。Host 接受前不发布新的目录状态。

用户已确认删除 `services/workspaces/browser/{workspaceContextService,workspaceOpenService,recentWorkspacesService}.ts`
与 `services/workspaces/common/recentWorkspacesService.ts`。上述职责及其生产、测试调用方已迁回对应 owner；
不保留兼容导出或转发壳。用户确认保留该目录唯一的 Ash 专属生产文件
`browser/appServerWebWorkspaceClient.ts`，承接 App Server Web 的认证请求与会话激活适配；
其消费者只使用目录列表／授权契约，不消费生成的 transport DTO。

命令与菜单的生产入口：

- `workbench/browser/actions/workspaceCommands.ts` 拥有 `addRootFolder`、`setRootFolder` 和
  `_workbench.pickWorkspaceFolder`；Terminal、Debug、扩展桥与 Sessions 工具宿主通过命令使用根选择器。
  选择取消、请求取消或工作区替换会释放选择器，不默认选择首根。
- `workbench/browser/actions/workspaceActions.ts` 拥有全局动作，并由
  `workbench/browser/workbench.contribution.ts` 注册。文件菜单和命令面板提供打开、增根、移根、另存；
  打开配置在命令面板中；关闭菜单按 Folder／Workspace 状态切换名称。
- `contrib/files/browser/fileActions.contribution.ts` 注册 Explorer 根节点的添加／移除菜单；
  `fileConstants.ts` 定义 `removeRootFolder`，`fileActions.ts` 按传入的根 URI 与选择快照移除根。
  子文件／子目录不能通过该命令移除所属根，移除只改变工作区元数据。
- Explorer 的根／文件夹上下文键归 `contrib/files/common/files.ts`，由真实树焦点与右键目标更新。
  已保存或临时工作区只剩一个根时仍显示该根节点，保留其键盘和右键操作入口。

本地编辑的持久化和授权语义保持一致：空编辑不创建身份或重写 JSONC，另存保留其他配置与注释，
配置文件只读访问绕过窗口替换队列；写入仍串行并检查修订。配置文件外部原子替换经同一提交链处理；
脏文件归属冲突、无效配置或后端拒绝保留上次接受的目录。
Main 已替换工作区而 Renderer 尚未收到事件时，旧配置读取返回取消结果；不授予旧文件访问，也不把取消报为新工作区配置错误。

打开工作区文件时，Main 只读取并解析一次目录定义。复用窗口时，Main 在窗口操作队列中用同一份结果检查 Remote authority 并发布目录。本地多根路径最多同时检查四个，空出的名额继续检查下一项，目录结果按配置顺序发布。编辑时用同一次源文件读取校验根列表并生成 JSONC，写入时沿用修订检查。

2026-11-18 的 Windows x64 对照在同一 Electron 进程中交替用基线 `a9fe6cd2a7` 的两次解析和当前的一次解析打开双根工作区。两组各取 11 个预热后的样本，使用相同的 Renderer 和 Rust App Server，测量配置关闭语言服务。Main 解析中位数由 2.109 ms 降至 1.004 ms，从打开请求到 Workbench 恢复的中位数由 1.898 s 降至 1.817 s。分别启动 Electron 的对照中，整窗中位数为 1.632 s 和 1.664 s。Windows 文件系统基准的 256 根解析中位数由 37.6 ms 降至 12.7 ms。原始样本见 `.build/workspace-perf/desktop-window-paired.json`、`desktop-window-ab.json` 和 `pipeline-final-2.json`。

其余差异按实际能力记录：`platform/workspace/common/{canonicalUri,editSessions,virtualWorkspace}.ts`、
`services/workspaces/common/{canonicalUriService,editSessionIdentityService,workspaceFolderLabelService,workspaceIdentityService,workspaceUtils}.ts`、
`services/workspaces/browser/workspaceTrustEditorInput.ts`、`contrib/workspace/browser/{workspaceTrustEditor.ts,media/workspaceTrustEditor.css}`、
`contrib/workspace/common/workspace.ts`、`platform/workspaces/common/workspaceIdentifier.ts` 与
`platform/workspaces/electron-main/workspacesMainService.ts` 仍没有对应实现。
它们涉及其他领域能力或尚未闭合的统一管理端口；当前本地命令链不以空壳实现这些文件。

桌面 Workbench 的 Edit Sessions 在同一 Ash 配置下交接未提交的工作树文件。「编辑会话：在本机保存工作改动」保存当前仓库的最新一份改动，替换现有记录前需要确认。「编辑会话：查看已保存的工作改动」打开只读差异；预览按保存修订读取文件，编辑器状态只记录资源引用。目标工作树通过「编辑会话：恢复工作改动」确认新增、修改和删除后写入。App Server 使用 Git 公共目录和 HEAD 验证同一仓库、同一基线。目标路径有磁盘或未保存改动时停在冲突列表。恢复使用文件服务的修订校验，写入失败时仅回滚本次已写入且仍匹配写入修订的文件。恢复成功或确认「编辑会话：丢弃已保存的工作改动」后，仅清理当前操作确认过的保存修订。

首批支持打开工作树根目录的本地单文件夹 Desktop 窗口，保存普通文件内容。跨机器恢复需要接入 Ash 的认证与存储。

连接 App Server 的 Web 多根由原 WorkspaceEditingService/BrowserHost 链提交到 listener 独立运行域，准确配置文件 proof 与目录授权分别释放。原生逐根确认仅授予该 Web 会话的文件读写与检查能力，不持久化目录权限，也不授予命令执行或目录配置加载；已有显式权限继续作为上限，权限收紧后旧句柄失效，删除限制不自动恢复本会话权限。撤销工作区配置文件的观察权限会退休其独立文件能力（包括读取），需用户再次明确绑定该工作区后恢复。Apply/Finish 事务只在窗口接受后发布会话元数据；窗口提交前失败恢复原授权，已提交后的网络错误按记录的操作身份恢复。回滚期间权限版本变化且记录已消失时按检查权限恢复，避免复活已撤回的写入权限。完整上游编辑 API 与复制工作区到新窗口仍未实现。

2026-10-19 在 Linux ARM64 Dev Container 的正常 Web／Desktop 产物（协议 major10）完成认证 Web 八步验收：真实 No／Yes 授权、多根读写、脏文件拒绝移除、移除配置根后保存、重载、只读草稿、显式撤权和关闭；取消保存恢复后不再重复报错。GTK 原生选择器另完成取消、打开双根工作区和中文／空格路径另存为四步，通过真实原生返回、窗口身份和独立磁盘读取共同验证。Web 证据及源码／媒体 SHA256 见 `.build/todo-finish/linux-web-workspace-save-cancel-final/results.json`，GTK 报告见 `.build/ash-playwright-mcp/evidence/linux-native-picker-2026-10-19T10-55-49-898Z/report.html`。该结果不覆盖 Windows 原生选择器、跨机器 SSH 多根或 macOS 完整 Web 流程；macOS 仅另行实测了原生目录批准与脏文件拒绝。

Windows 11 x64 已在本检出正常构建的 Desktop／App Server 上完成真实系统选择器的五步验收：取消打开、打开双根工作区、取消另存、保存中文及空格文件名、重新打开。通过工作区身份、两个根 URI 和独立磁盘读取核对结果；未替换 Electron dialog 返回值。构建与证据索引见 `.build/windows-native-picker-20261022/validation.json`，原始截图、WebM、trace 和报告见其中的实际场景目录；本机缺 ffmpeg／ffprobe，未生成字幕视频。早期夹具与驱动失败保留但不计入通过结果；此项不覆盖 Windows／Linux 远端多根。

Remote 与独立 Browser 的扩展沿上述 owner 实现，没有新增平行 workspace 状态：

- `platform/workspaces/common/workspaces.ts` 的 `toWorkspaceFolders` 与 `getStoredWorkspaceFolder` 负责 URI／相对路径转换；Browser Host 在取得每个句柄权限并检查目录后发布已解析状态。
- Browser 的临时配置位于 profile 的 `ash-userdata:/workspaces/`；保存的 `.ash-workspace`／`.code-workspace` 通过已授权目录句柄读写。URL 保存配置身份，启动从实际配置重建根集合，不用单个 `folder` 参数代替多根状态。跨句柄的虚拟路径依赖当前浏览器 profile 的授权记录。
- `IndexedDbWorkingCopyBackupService.moveBackups` 在一个 IndexedDB 事务内迁移已观察的草稿版本；目标冲突整体中止，切换后保留迁移记录的 revision。取消另存不会覆盖其他工作区草稿。
- SSH 窗口通过 `SimpleFileDialog` 输入远端根路径或工作区文件路径。「将工作区另存为」直接写入当前 SSH 主机，替换其他工作区文件前请求确认。同一主机的窗口可以打开该文件，也可通过 `--remote-ssh HOST --workspace PATH` 启动 Desktop。
- 远端工作区用 `ash-remote:` URI 标识配置文件，根路径以配置文件所在目录为基准。同一机器使用不同 SSH 别名打开时，由当前 URI 决定 authority。临时配置仍存于 Desktop profile，已有本地配置仍按其中的远端 URI 解析。
- Main 经 SSH 调用远端运行时的 `workspace-file` 读写与观察指定配置，按内容修订检查写入。此路径只授权选中的配置文件，目录授权由工作区根各自取得。根目录的授权与 `env/dirs/set` 仍由应用服务提交，Main 保留最后一次接受的根列表。

本轮定向回归通过 124 项单元／架构检查和 22 项 Chromium 集成测试。独立 Browser smoke 验证真实浏览器存储句柄的增根、JSONC 文件保存、草稿迁移／目标冲突、刷新恢复、键盘移根、关闭与重开；目录选择器使用受控句柄。
macOS 系统菜单动作失败通过现有通知服务展示；用户取消保持静默，菜单实例随窗口服务作用域创建。
真实 OpenSSH fixture 验证两根授权、第二根读写、脏文件移根拒绝及可见通知、跨根搜索、本地配置 URI 持久化、移除首根后的第二根终端存活及同一 SSH authority 下的关闭重开。此为同机隔离 SSH 服务，不代表 Windows／Linux 远端验证。
日志与截图／trace 位于 `.build/remote-browser-evidence/`；上述证据早于 Web 多根控制与准确配置文件 proof；这些旧记录不能替代新链路的真实 Web、跨机器和系统选择器验收。

2026-10-30 在 Windows x64、`a174f34dfd` 上按代码与测试验收远端多根契约：工作区识别／切换、Main 与 Browser 提交／回滚、Renderer 编辑、Remote window 生命周期及 authority resolver 共 7 个文件，首次运行发现 Main 管理测试将原始 Windows 盘符大小写与 URI 规范拼写直接比较。修正断言并让监听器随测试释放后，`workspacesManagementMainService.test.ts` 20 项通过；其中新增 Windows 盘符与 UNC 参数，与 POSIX 一起覆盖根顺序、提交给后端的路径、authority、配置保存／重开、清空保留身份、外来根拒绝和失败回滚。其余 6 文件 56 项及 `remote.test.ts` 的跨客户端路径往返 6 项通过，合计 82 项。日志为 `.build/todo-code-audit-remote-workspaces.log`、`.build/todo-code-audit-remote-workspaces-retest.log` 与 `.build/todo-code-audit-remote-workspaces-final.log`，前两份保留首次失败及修正过程。Windows／Linux 远端多根 TODO 按本轮代码口径消项；该次未覆盖跨机器、界面和远端配置文件写入。

2026-12-04，macOS Desktop 经同机 OpenSSH 验证了取消保存、在两个根之外保存带中文和空格的配置、移根时保留第二根的终端、关闭重开、应用 SSH 侧原子替换，以及全新中文 Desktop profile 通过启动参数直接打开远端配置。定向测试覆盖 POSIX、Windows 盘符和 UNC 路径，以及远端文件的修订冲突。烟测日志与 trace 位于 `.build/remote-workspace-acceptance/`。

执行目录、目录列表与权限的跨组件语义，以及本次 Codex 执行层核对与修复见
[环境与目录访问 §9](environment-access.md#9-执行层实现核对codex-对照)。

## 5. 沙箱桥接与 Renderer API

Electron sandbox 边界分为两层。`ISandboxGlobals` 是 preload 唯一暴露到主世界的底层桥接：
它包含只读进程元数据、受 `ash:` 频道前缀约束的 `send` / `invoke` / `on`，以及按 nonce 交付和取消等待的 MessagePort 桥接。preload 必须保持
自包含，运行时除 `electron` 外不得加载任何模块，也不得把 Electron event 对象传给 Renderer。
构建后的 preload 由 `build/desktop/host.ts` 检查这一约束。

`createElectronRendererApi()` 组装领域化、强类型、可枚举的 `AshElectronRendererApi`。Electron 系统能力经平台适配器读取；跨宿主领域能力由其父接口
`workbench/browser/rendererApi.ts` 中仅供启动装配使用的 `IWorkbenchHost` 定义，Electron 专属能力由
`workbench/electron-browser/rendererApi.ts` 声明：

```ts
interface AshElectronRendererApi extends IWorkbenchHost {
  readonly environment: IRuntimeEnvironment;
  readonly keyboardLayout: INativeKeyboardLayoutApi;
  readonly userKeyboardLayout: IUserKeyboardLayoutApi;
  readonly nativeContextMenu: INativeContextMenuApi;
  readonly nativeHost: INativeHostApi;
  readonly localFiles: IFileSystemProvider;
  readonly userDataHome: URI;
  readonly workspace: IWorkspaceContextApi;
}
```

Workbench composition root 是聚合 `IWorkbenchHost` 的唯一产品消费者：它把每个 transport
capability 注入对应的领域 Service，不注册全局宿主总服务。Contribution 只能依赖 `IChatService`、`IGitService`、
`IContentSearchService`、`ITerminalService` 等前端契约和前端自有领域类型，不能取得整个
Renderer Host，也不能导入生成 DTO。UI 与领域代码不能直接导入 sandbox globals；该桥接只由 IPC 等平台传输适配器消费。禁止提供绕过领域 capability 的通用 App Server 调用：

```ts
execute(method: string, params?: unknown): Promise<unknown>
```

### 5.1 平台服务与 Workbench 装配

平台目录按“契约、运行时适配、Workbench 装配”分层，不按 VS Code 的目录名称机械对齐。当前稳定边界如下：

| 能力              | 前端契约 owner                                | 运行时或传输 owner                                                                                                      | Workbench 装配责任                                                                                                                                                             |
| ----------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 配置              | `IConfigurationService`（`configuration.ts`） | `IFileService` 的 Disk／IndexedDB provider 与通用文件 IPC                                                               | Workbench 创建窗口级 service                                                                                                                                                   |
| 生命周期          | `ILifecycleService`                           | Web 使用 `BrowserLifecycleService`；Electron Renderer 使用 `ElectronLifecycleService`，Main 使用 `LifecycleMainService` | Workbench 注册 backup、storage 等 joiner；Desktop 与 Agents 的入口加入日志 flush                                                                                               |
| 日志              | `ILogService` / `ILogSink`                    | Console、System Output 与 Desktop 文件 sinks；Rust `host-logs` 拥有文件，Main `LoggerService` 适配管道                  | composition root 选择运行时 logger；窗口身份由已认证 IPC 提供                                                                                                                  |
| 外部 URL 与剪贴板 | `IOpenerService` / `IClipboardService`        | Browser、Electron Main adapters                                                                                         | Connector host 注入适配器                                                                                                                                                      |
| 编辑器打开        | `IEditorService`                              | `EditorService`                                                                                                         | Workbench 把具体 `EditorPart` 封装在 service 后面                                                                                                                              |
| 窗口宿主操作      | `IWorkbenchHostService`                       | `WorkbenchWindow`                                                                                                       | Workbench 注册当前窗口实现                                                                                                                                                     |
| Code Mode 能力    | 各领域 `I*Service`                            | 对应 browser service implementation                                                                                     | `workbench.common.main.ts` 加载共同贡献与 Extension Host、Codebase Symbols；Web、Desktop 入口选择 Tasks 实现；Debug、Testing contribution 加载各自服务注册，窗口容器按依赖安装 |

Hooks 的前端读取与变更通知由 Chat 的 `IPromptsService.getHooks` / `onDidChangeHooks` 提供，
管理页和配置命令共用该服务。`platform/agentHost/common/appServerApi.ts` 的 `IAppServerHookApi`
表达后端声明，browser adapter 通过现有 renderer protocol client 调用 `hook/list`；Rust 仍拥有
配置发现、权限和执行。前端保留 Ash 全部事件、停用声明、历史事件及来源 TOML 路径，不套用
上游 JSON 配置或缩减事件集合，也不持久化第二份 Hook catalog。

本机 Profile TOML 编辑是 `IWorkbenchHostService.editUserConfiguration` 的可选窗口宿主能力，由
`platform/configuration/electron-main/userConfigurationIpc.ts` 提供可信路由。Main 选择自己的
`config.toml`，只创建缺失文件，不改写已有内容，并拒绝远程连接；Renderer 不能传入路径。
工作区 TOML 继续由原文件服务和文本编辑器处理，保留远程 authority、dirty buffer 和保存边界。
`platform/hooks` 及其旧服务注册已退出。

`common/*Service.ts` 只能包含调用方使用的领域类型和 service identifier。IPC channel、生成 DTO、
context bridge API 与 host validation 留在 `*Ipc.ts` 或具体运行时实现中。功能 contribution 可以加载
所属 service 注册，窗口容器统一创建和释放实例。Sessions 的浏览器宿主可以在恢复工作区前通过
`beforeRestore` 准备窗口服务。测试夹具在 `workbench/test/browser` 内检查依赖顺序和循环依赖。

Electron 主进程连接由 `IMainProcessService` 提供 channel。Workbench 和 Sessions 在创建领域 API 前，先取得可信路由确认的窗口 ID，随后创建同步可用的 Electron IPC client。`base/parts/ipc` 使用 `ash:hello`、`ash:message` 和 `ash:disconnect` 建立每份 Renderer 文档的连接，不再为 Main 服务申请 MessagePort。Main 在加载窗口入口前注册允许的 webContents、入口 URL 和窗口上下文；每条消息都验证发送者、main frame identity 和确切入口 URL，连接上下文不接受 Renderer 输入。窗口重载或关闭会取消该连接的请求并释放订阅，其他窗口的连接继续使用。

`base/parts/ipc` 拥有 Electron 消息传输、JSON 消息帧、调用取消和事件订阅生命周期；`platform/ipc` 提供 Main 服务契约与薄适配。Main 在应用启动时为系统颜色、配置、系统与用户键盘布局、更新和最近项目历史各注册一次共享 channel；日志、存储、URI 分发等既有 channel 也复用该连接。领域适配器校验命令、事件和参数，服务事件直接成为 channel 订阅，应用不再逐窗口转发这些共享服务的变化。窗口启动与窗口专属操作仍通过有限可信路由提供，App Server 业务调用继续由 `AppServerProtocolClient` 和 Rust 协议负责，其 MessagePort transport 保留。

App Server 接入的装配链为：`base` 的端口交付 → `platform/agentHost` 的 transport 与 protocol client →
领域 API 的 service identifier → `ChatService` 与 Sessions provider → Sessions 管理和视图。
Workbench 与 Agents Window 都先注册同一窗口连接上的 `ISessionApi`、`IThreadApi`、`ITurnApi`、
`IModelApi`、`ITurnChangesApi` 和事件服务，再由实例化服务创建消费者。provider 的宿主参数只提供
工作区选择；缺少后端依赖时在创建阶段失败。连接代次由 protocol client 唯一维护，经
`IAppServerApi.connectionGeneration` 读取。断线后丢弃旧订阅并重新取快照；关闭消费者时释放其订阅，
迟到结果只能释放原连接的资源，不能覆盖或取消重连后的订阅。

Ash 当前没有 VS Code `externalServices` 中的 telemetry machine ID / Extensions header 组合语义，
也没有构建时替换的 Copilot license endpoint，因此不建立同名空目录。Extensions 请求继续由
`platform/extensions` 拥有；不可把任意网络调用、外部 URL 或产品常量汇总进一个模糊的
`externalServices` 或 `endpoint` 包。运行时事实保留在 `base/common/environment.ts`，固定 Desktop
应用标题和 Sessions 页面名保留在 `code/common/application.ts`，由产品入口提供。存储以用户数据根、作用域及 profile/workspace id 隔离，不再携带产品身份；
跨客户端本地资料根在 `platform/profile`；只有出现需要注入、替换或拥有生命周期的真实
调用方时，才把这些不可变策略升级成 service。

## 6. Renderer

Renderer 负责 Command Registry、路由、组件、输入框、虚拟列表和状态投影。

```text
button / menu / shortcut
  → UI Command
  → typed renderer API
  → sandbox IPC bridge
  → trusted IPC route
  → domain RPC
```

Renderer 不复制 Rust 状态机。Session 没有 sequence；`session/changed` 到达后重新读取 Session。
只有 Thread 拥有 durable `sequence` 与 `streamCursor`；出现空洞时停止合并该 Thread，并通过
`session/thread/subscribe` 取得权威 snapshot + gap。

### 6.1 Editor 宿主

`EditorParts` 是跨浏览器窗口的协调面，主窗口和每个辅助窗口各自拥有一个 `EditorPart`；每个 `EditorPart` 使用二维 `SerializableGrid` 管理稳定 ID 的 `EditorGroup`，每个 group 管理 tabs、preview/pinned、pane 生命周期、活动状态和 JSON-safe view state。`EditorInput` 表示待打开资源，`IEditorPane` 定义编辑器真正共享的创建、输入、取消、布局、可见性、聚焦与释放语义，`EditorPaneRegistry` 负责默认匹配、候选枚举和显式 `Reopen With` 选择。具体产品装配规则由 [`workbench.md`](workbench.md) 负责。

跨编辑器联动滚动由 `workbench/contrib/scrollLocking` 的 `SyncScroll` 管理。`EditorService.visibleEditorPanes` 从 Editor Part 获取可见分组的活动 pane 和模态 pane；pane 通过 `IEditorPaneWithScrolling` 提供滚动事件与坐标读写。开启联动或可见集合变化时记录各 pane 的基准位置，后续滚动按双轴位移保留位置差，坐标与边界约束仍由各编辑器控件拥有。并排 pane 展开为两个参与者，Diff pane 通过 modified 控件参与，其内部同步仍由 Diff 拥有。按住快捷键的释放、失焦与服务释放由 `WorkbenchKeybindingService.enableKeybindingHoldMode` 管理；`SyncScroll` 恢复临时切换前的状态，并保留期间发生的显式切换。

打开新输入时，旧 pane 保持可见，直到新 pane 的异步 `setInput()` 成功；首次打开失败时，group 提供可重试、可关闭的错误 pane，严格文本检测发现二进制或非 UTF-8 内容时还可切换到只读 Binary Editor。被后续打开或普通内容替代时，宿主中止 `AbortSignal` 并释放候选 pane。dirty close 由 Workbench 统一执行 Save / Don't Save / Cancel，工作区切换与跨窗口关闭先完成全局预检再变更状态。

Workbench editor 宿主当前拥有多组二维拆分、跨组与跨窗口移动、MRU、最近关闭、Quick Pick、working set/Grid 持久化、tabs 三种显示模式、资源路径 breadcrumbs、状态栏投影、自动保存、外改冲突标记和辅助窗口关闭 veto。文本 transaction、undo、selection、viewport、语言能力和模型引用仍由 `src/ash/editor` 与具体 editor contribution 拥有，不能反向并入 Workbench。

### 6.2 iframe Webview

统一容器位于 `workbench/contrib/webview/browser`。`IWebviewService` 通过 Workbench
公共入口注册，负责创建 `WebviewElement`、登记存活实例和发布当前 Webview 焦点变化。
创建者负责挂载和释放容器；服务只持有登记及事件订阅，不接管调用方的生命周期。
Markdown Preview、自定义编辑器和发布说明页都通过注入的服务创建容器。它不负责完整
网页浏览、导航历史、Cookie、CDP 或 Agent Browser Target；后者属于第 7 节的
`WebContentsView` 能力。

`WebviewElement` 为每个实例创建独立来源的 iframe。桌面端使用 `ash-webview://<uuid>`，
本机 Web 使用当前端口上的 `<uuid>.localhost`。宿主通过 `IWorkbenchEnvironmentService`
提供地址；部署到其他域名时，Web embedder 必须提供 `webviewEndpoint`，其 `{{uuid}}`
必须区分不同来源，且来源使用 HTTPS。该来源负责提供构建生成的 Webview HTML 和 worker 资源。
两个端共享以下边界：

```text
sandbox: allow-scripts allow-same-origin，仅共享该实例的独立来源
无 Workbench DOM 访问 / forms / popups / downloads / top-navigation
引导页注册资源 worker，文档由独立的内容 iframe 承载
内容 CSP 只允许映射资源及 data/blob 图片，脚本由 allowScripts 控制
无外部 network / nested frame / object / form action
无 Electron preload、Ash renderer API 或 Node capability
```

内容通过 `acquireAshWebviewApi().postMessage()` 发送 structured-clone 数据。宿主只接收
`event.source === iframe.contentWindow`、实例来源和当前文档 channel 都匹配的 envelope。
宿主向引导页发送消息时指定实例来源，引导页再向内容页发送原始消息；内容检查
`event.source === parent`。

宿主 `postMessage()` 返回 `Promise<boolean>`，在页面完成加载并注册消息处理程序前排队，
实际发送后返回 `true`；替换文档或释放时，未发送的消息返回 `false`。每次文档替换生成
独立 channel，旧文档的就绪、焦点和内容消息不会作用于新文档。相同 HTML 不重新加载，
保留输入等页面状态。容器只能挂载一次，因为移动 iframe 会重新加载内容。

`asWebviewUri()` 保留文件路径层级，将资源映射到仅由 worker 回应的资源来源。
图片、CSS、字体及模块相对导入都经过 `WebviewElement`、`localResourceRoots` 检查和已有
`IFileService`；Webview 的目录许可只收窄文件服务的授权，不增加磁盘访问权。
桌面协议和本机 Web HTTP 入口只向实例来源提供引导 HTML 和 worker，不负责读取工作区文件；
本机 Web 的认证、工作区与 App Server 接口仍只接受原 Workbench host。
引导页持有待处理请求，文档替换或关闭时结束这些请求；worker 不保留页面状态，空闲回收后
可以重新向存活引导页请求资源。文件服务已发起的读取完成后也不会发回旧文档。

当前实现拥有 DOM sandbox、HTML replacement、focus、双向 message、实例登记与释放、
独立来源和受限资源读取。跨位置保留内容的 overlay、端口映射、find widget 和 state persistence
尚未实现。当前也尚未接管 iframe 自身的页面跳转；调用方仍只应提供产品控制的 HTML。

### 6.3 Markdown

当前 Renderer 有两条 Markdown 渲染路径，但共享同一个最终安全边界：

```text
Workbench 短内容
  → marked
  → DOMPurify allowlist
  → MarkdownElement（普通 DOM）

完整文档预览
  → marked
  → DOMPurify allowlist
  → MarkdownPreview
  → WebviewElement（独立来源的 sandbox iframe）
```

`base/browser/domSanitize.ts` 是 DOMPurify 的唯一直接适配器，为目标 document 创建隔离的
sanitizer 实例，防止 hook 跨窗口或跨消费者泄漏。`base/browser/markdownRenderer.ts` 拥有
普通 Markdown 组件、Markdown 标签/属性 allowlist 和 URL policy。
`workbench/contrib/markdown/browser/markdownPreview.ts` 负责完整文档解析、预览样式及 iframe
链接消息桥接，通过 `IWebviewService` 创建并持有容器。
`workbench/contrib/markdown/browser/markdownDocumentView.ts` 将预览封装为
`MarkdownDocumentView`，通过调用方提供的回调打开链接。

`workbench/contrib/markdown/browser/markdown.contribution.ts` 是 Workbench 功能入口，由
`workbench.contribution.ts` 静态加载；该层只接入产品视图和样式，不重复解析器或 sanitizer。
解析器返回的 HTML 从不视为可信内容，也不得绕过 DOMPurify 直接写入 DOM 或
`WebviewElement.setHtml()`。

当前 allowlist 覆盖标题、段落、列表、表格、代码块、引用和任务复选框等标准 Markdown
结构，拒绝脚本、事件属性、内联样式、SVG/MathML 与未知元素。链接只保留 `http:`、
`https:`、页内 fragment 和源文档允许的本地链接，并由宿主接管点击；图片经过 URL policy，
本地图片进一步映射到 Webview 资源来源，由文件服务在允许的目录内读取。
预览消息仍需通过 `WebviewElement` 的 source/origin/channel
校验，并在 `MarkdownPreview` 中再次做 exact-shape validation。

当前没有语法高亮、Markdown 扩展插件、Mermaid、KaTeX、滚动同步
或预览状态持久化。这些属于后续能力，加入时必须继续保持“解析后统一 sanitize，再进入隔离
容器”的顺序。

### 6.4 Workbench 布局

`base/browser/ui/grid/GridView` 是不感知 Workbench 语义的索引路径布局引擎：它用
branch/leaf descriptor 创建嵌套 `SplitView`，拥有运行时拓扑、尺寸、显隐和隐藏 leaf
的 cached visible size，并通过 `GridLocation` 执行 add/remove/move。`Grid` 在其上提供
以 View identity 为参数的常用 API，Workbench 调用方不持有索引路径。`SerializableGrid`
通过底层 `GridView` 的 `toJSON()` 与显式 deserializer 生成和恢复完整拓扑快照；这些
base 能力不引用 Part、ViewContainer 或其他 Workbench domain。

`workbench/services/layout/browser/layoutService.ts` 拥有面向 contribution 的窗口级布局
契约、Part identity 和 service identifier。`workbench/browser/layout.ts` 是具体实现，
拥有合法的 Workbench 拓扑和初始化策略；Mode 入口通过
`workbench/browser/workbenchSession.ts` 提供初始 Sidebar、Auxiliary Bar 和
Panel profile，Workbench 不反向导入 Mode contribution。窗口变化由高优先级 Editor 区域吸收，
Part 即使隐藏也保持挂载，`getPartSize` 返回其可恢复尺寸，`setPartSize` 接收目标尺寸，由 Grid 应用当前布局约束。

`IWorkbenchLayoutService` 扩展平台 `ILayoutService`，两者共用一个注册标识和同一个
`WorkbenchLayout` 实例。它复用 `BrowserLayoutService` 的容器尺寸观察与事件机制，在 Parts
创建前注册，装配完成后通过 `createParts` 建立 Grid。浮层从该实例读取容器与偏移；每次尺寸变化
先完成 Grid 和 Part 布局，再发布容器、主容器和活动容器事件。
`WorkbenchLayout` 通过构造注入获取配置和存储服务，监听 Activity Bar 和 Sidebar 位置设置；
Modern UI contribution 直接通过 `IWorkbenchLayoutService.setLayoutStyle` 更新布局样式。
Panel 最大化经 `IWorkbenchLayoutService.toggleMaximizedPanel()` 执行。布局记录最大化前的 Panel
高度，换 Sidebar 或 Activity Bar 位置时保留最大化状态；恢复编辑区或关闭最大化 Panel 时恢复原高度。
最大化期间保存布局仍使用恢复后的高度，工作区布局恢复会重新显示编辑区。

当前可变尺寸和显隐快照是具体 `WorkbenchLayout` 的私有实现关注点，不是 Layout Service
契约，也不存在独立的 `layoutState` service。状态流为：

```text
Workbench Mode session profile defaults
  → initialization state
  → Profile/Workspace scoped stored values
  → SerializableGrid runtime
  → resize / visibility event
  → onWillSaveState
  → scoped Storage Service
```

视图声明的默认容器由静态 `ViewsRegistry` 拥有；每个窗口的 `ViewDescriptorService` 在其上
投影视图实际归属，不修改其他窗口的声明。标记 `canMoveView` 的 pane 可通过标题拖动或
“移动视图”命令进入其他容器，也可在 Primary Side Bar、Secondary Side Bar 或 Panel
生成独立入口。`browser/dnd.ts` 只路由本窗口的原生拖放，容器内入口排序仍由 `CompositeBar`
负责。迁移先移除源 model 的成员，再加入目标 model；宿主销毁旧 pane 并通过同一领域服务
重新创建，避免同一视图的可见性上下文存在多个写入者。

单视图归属和自动生成入口的位置保存在 Profile/User 的 `views.customizations`；整组容器位置、
入口顺序以及 pane 尺寸和折叠状态沿用各自的布局存储 owner。恢复时先校验完整记录，尚未注册的
视图保留其归属以等待 contribution 加载。空的自动入口会移除。“恢复视图位置”还原默认归属、
容器位置与入口顺序，并清除这份自定义记录；标题菜单还可单独恢复一个 pane 的位置。

`platform/storage/common/storage.ts` 定义 Renderer 通用存储契约，包括 Application、
Profile、Workspace scope，User/Machine target，值变更事件和 will-save lifecycle。
Web 的 `workbench/services/storage/browser/storageService.ts` 以产品、profile 和
workspace identity 隔离 versioned `localStorage` 文档。Desktop 与 Agents 的入口选择
`workbench/services/storage/electron-browser/storageService.ts`，并在创建工作台前完成初始化。
窗口保留同步读取缓存，通过 `storage` IPC channel 立即发送单键更新；
`platform/storage/electron-main/storageMainService.ts` 是唯一磁盘写入者，串行合并更新，
由独立工作线程在一笔 SQLite 事务中更新单个键和 revision，提交后再广播快照。
Electron 的 user-data 目录下，`User/globalStorage/storage.json` 保存主进程窗口状态。
`User/globalStorage/state.vscdb` 保存应用和默认 Profile 的状态，两者使用独立的键空间。
其他 Profile 使用 `User/profiles/<id>/globalStorage/state.vscdb`，工作区使用
`User/workspaceStorage/<id>/state.vscdb`。目录名无法安全直接使用的 ID 映射为稳定摘要。
桌面端不导入旧版根目录 JSON 或浏览器存储。用户设置和 Rust 数据继续由原有的 profile 目录管理。
Renderer 不提交整个 scope，因此不同窗口更新不同键不会互相覆盖。

浏览器历史由 `platform/browserView/electron-main/browserSessionHistory.ts` 拥有，并复用
应用存储的唯一磁盘写入器。Global/Workspace 会话按稳定的浏览器 session ID 分别保存
访问记录和 favicon，目标为 Application/Machine；Ephemeral/Agent 会话不写入这些键。
记录变化按两秒窗口合并，标题变化不提交 favicon 键；删除立即保存，应用存储退出前通知
历史 owner 提交待写数据并等待队列完成。页面创建先等待恢复与校验，避免新导航覆盖旧历史。

Desktop 第一次读取 scope 时校验并导入对应的旧 `localStorage` 文档。目标已存在且相等时
完成旧项清理；值冲突或格式错误会报告错误并保留旧项。旧项只在目标落盘后移除，之后只读写
主进程存储。Application 仍按产品隔离；普通 Workbench 使用默认 Profile，Agents 使用
自己的 Profile 与固定 `sessions` Workspace。工作台在显式关闭前等待工作副本备份和存储
flush，保存失败保持窗口开启。直接刷新页面时，每次状态更新已经发往 Main；Main 接收后的
写入不随窗口断开取消。周期 flush 仍负责收集需要在 will-save 时保存的缓存。

启动恢复结束 30 秒后，存储 owner 清理不再活跃、也不在恢复列表中的 `empty-window-*`
Workspace。IPC 订阅保护仍在使用的 scope；真实目录、Agents、Application 和 Profile
状态不参与这项清理。App Server 的业务数据继续由 Rust 拥有。

Desktop 结构化日志经 `platform/log/common/logIpc.ts` 与
`platform/log/electron-main/logIpc.ts` 到达 `platform/log/electron-main/loggerService.ts`。
Electron adapter 仅传递有界、顺序的私有管道帧；`crates/host-logs` 拥有文件写入、轮转、清理和读取，独立 `ash-host-logs` executable 随 Desktop host 构建和打包。不依赖 App Server 业务连接，不启动业务服务，也不链接 Node 原生绑定。
每次启动在 Electron logs 目录创建独立会话目录，保存 `main.log` 与 `window-<id>.log`；
记录时间、级别、类别、消息、错误栈、来源和写入进程 PID。Main 的连接阶段日志包含窗口 ID、
连接 generation、前后状态及阶段耗时；`ready` 仍由 Renderer 完成协议初始化后的原有确认产生。
窗口关闭等待日志 flush，进程退出等待文件队列结束。每个来源保留三份不超过 5 MiB 的日志，
超出单条限制的记录报告错误；后台维护保留当前会话和最新九个旧会话，只删除日志 owner
识别的会话目录，并在删除前确认目标位于 logs 目录内。

日志 helper 是 Electron 过渡期的宿主基础设施，初始化早于业务窗口。Rust 产品宿主接管后直接复用 Rust 模块，移除 helper 进程适配。helper 故障拒绝未完成请求并报告到宿主控制台，不重放未知结果的写入，也不切回 Node 文件实现。已有 JSONL 和历史会话文件继续可读，后端原始日志保持其 daemon owner。

安装完整性校验由独立 `ash-host-integrity` executable 负责清单验证、顺序文件扫描和 SHA-256；Electron 的 checksum channel 只绑定安装根目录、缓存当次结果并转换 URI。helper 与日志一样按内容摘要发布，打包仅携带选定版本，不依赖 App Server 或 CLI 产品。扫描通过目录 capability 限制在安装根目录内，仅接受普通文件，特殊文件不会阻塞等待；macOS 对签名后的最终文件重新生成清单，再封存应用签名。开发模式不扫描安装目录；缺失文件返回失败比较，非法清单或执行失败使检查失败，应用释放服务时终止未结束的扫描。

开发构建日志属于 `build/` 工具，不由产品 `src/` 提供 writer；开发工具链的运行时迁移与默认产品退出 Node 分开验收。

具体 Layout 内的私有 `WorkbenchLayoutStateModel` 负责把 domain state 映射为存储 key：
Sidebar、Auxiliary Bar 和 Panel 的尺寸使用 Profile/Machine，显隐使用
Workspace/Machine。Layout Service 契约和通用 Storage Service 都不包含这组 key 或状态
schema。Sidebar 支持左右换边；Panel 换边、任意 Part 移动和多窗口拓扑尚未实现，出现真实产品需求
时应扩展具体 Layout，而不是让 contribution 直接操作 Grid。

Renderer Part 的视觉所有权仍以
[`ui-styling-ownership.md`](ui-styling-ownership.md) 为准；Grid 只拥有几何和 sash，
不拥有 Part 内部样式。

### 6.5 Workbench View 与 Chat

Workbench 使用 `ViewContainerLocation` 区分 Sidebar、Auxiliary Bar、Chat 和 Panel。
这些 pane-like Part 均由 `PaneCompositePart` 持有统一的标题槽位、`CompositeBar`、可选标题
toolbar 与 retained `PaneComposite` 生命周期；Editor 保留其专用 editor-group 架构。容器贡献只
负责声明位置、顺序和默认项，不直接操作 Workbench 布局。`IViewsService` 根据 view ID 解析所属
container，再委托对应 Part 显示并激活该 composite。Sidebar、Panel 和 Auxiliary Bar 使用各自的视图选择器。
Chat 由 `ChatHostPart` 承载，内容区隐藏冗余的 `CompositeBar` 并投影视图自有标题。
该层级、命名和槽位契约以
[`pane-composites.md`](pane-composites.md) 为准。

Chat 是独立 contrib，而不是 Auxiliary Bar 的内建内容：

```text
Open Chat / New Chat
  → IViewsService
  → AuxiliaryBarPart
  → Chat ViewContainer
  → ChatViewPane

ISessionsService
  → 当前 session / root thread
  → IChatService
  → ChatService
  → thread.subscribe + thread/stream 事件
  → ChatWidgetModel
  → ChatViewPane
```

`ISessionsService` 负责当前项、可见项、导航和焦点；`ISessionsManagementService` 负责 Session
列表、草稿和操作；App Server provider 负责把生成 DTO 映射为前端 `ISession / IChat`。
`IChatService` 隔离 thread、turn 和 App Server lifecycle transport；`ChatWidgetModel` 负责单个活动
thread 的可释放订阅、已提交 transcript 与临时 stream projection。活动 Turn 处于 running、
waitingForApproval 或 waitingForUserInput 时，普通文本 Send 调用 `session/request::SteerTurn`，不会新建
第二个 Turn；输入工具栏同时保留 Send 和 Stop，显式 Skill 只允许在新 Turn 接受边界选择。重新连接或 stream 序号
不连续时，以 `thread.read` 返回的权威状态重建展示。`ChatViewPane` 当前支持文本发送、中断、
审批、用户输入请求和经过统一 sanitizer 的 Markdown 展示。

当前尚未实现 session/thread picker、附件和图片输入、fork/history 导航、动态工具执行器。
由于 session 列表当前没有最近活动时间，启动时只能按服务端顺序选择首个活动 thread；
Browser 入口没有 App Server 连接时会明确显示不可用状态。`dev:web` 是不构建 Rust 的独立
Workbench 开发入口，本地文件夹由浏览器授权的 `HTMLFileSystemProvider` 直接读写，内容搜索通过
`FileContentSearchService` 遍历同一文件服务；用户配置和备份写入 IndexedDB。内置声明式扩展及资源
由构建生成的 Browser catalog 提供，可信开发扩展的 `browser` 入口通过页面持有的 Worker 执行。
`IAppServerApi.isAvailable` 区分宿主能力与暂时断线：独立 Web 不创建 App Server 语言和语法 provider，
不读取后端账户，进程终端、任务和调试命令按能力禁用。Git 和 Agent 操作仍需连接后端。
`build:web` / `start:web` 提供同一独立 Web 模式。当前本地
`dev:web:full` 与 `build:web:full` / `start:web:full` 使用受管理 Rust App Server 的认证
HTTP/WebSocket 浏览器入口。每个浏览器页签独立交换 JSON-RPC，服务仍由 profile registry 管理。
`build/desktop/web.ts` 只持有启动租约、读取启动信息和收尾；不转发业务消息。
Vite 提供开发资源，发布资源由 Rust HTTP 入口读取可信配置中的目录。
Web 构建输出 `.build/desktop/web/ash`，仅包含浏览器入口；普通 `build:renderer` 保留 Desktop 入口与 disconnected 模式。`build:web:full` 显式启用后端连接。
可信启动入口绑定工作区和允许的 Origin；一次性票据兑换后，浏览器通过会话凭证连接，
不声明目录授权宿主，也不调用 `env/dirs/set` 扩大权限。具体契约和验证见
[前端连接与浏览器能力](design/app-server-connection.md)。
公网远程部署的认证、TLS 和访问策略不属于这个本地服务的能力。

Renderer 与 Stanza 共用 `build/desktop/vite/rendererOutput.ts` 的分包规则，保留模块执行顺序，避免贡献注册
顺序改变。构建对超过 500 kB 的 JavaScript chunk 直接报错；`build-metrics.json` 另外记录
每个入口的静态 JavaScript 总量。分包不等于减少总下载量，worker 资源不计入此 chunk 限额。

### 6.6 听写设置与模型准备

Workbench 的“常规 → 听写”和 Sessions 的“常规”页使用同一套听写内容，各自的设置
外壳拥有导航、搜索和布局。`workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.ts`
拥有窗口共享的 `IChatSpeechToTextService`、内置听写状态、目标类型和累计转写，
由 `chat.shared.contribution.ts` 注册服务与听写产品设置；同目录的输入会话负责目标编辑器的转写插入。
`workbench/contrib/speech` 的 `ISpeechService` 拥有扩展语音 provider 与取消令牌约束的识别、合成和关键词会话。
听写服务通过该公开契约使用扩展识别；录音无障碍提示合并两个服务的实际录音状态，避免重复播放。
Ash 的统一本地／云端／Codex 听写后端归属 `platform/dictation`。`platform/dictation/common/dictation.ts` 声明宿主听写能力及转写后端的领域契约，
`platform/dictation/browser/appServerVoiceCodeTranscriptionBackend.ts` 转换现有连接上的 App Server RPC 与通知；
`workbench/contrib/chat/browser/speechToText/voiceCodeTranscriptionClient.ts` 拥有云端／订阅听写会话、
资源隔离与断连清理，通过配置服务和 `contrib/chat/common/constants.ts` 解析后端与语言，不导入生成协议。
`IChatSpeechToTextService` 与 `IVoiceCodeTranscriptionClient` 的公开成员对应本地 VS Code 契约，
客户端由窗口 DI 容器创建；内置识别的麦克风、analyser 和 PCM worklet 属于窗口听写服务，
PCM16 音频通过 `dictation/audio` 按资源顺序送往 App Server。本地推理和模型准备
交给 `ILocalTranscriptionService`，模型库存与准备由 `ILocalTranscriptionModelService` 提供；
两个本地服务标识解析到同一个窗口实例，Rust 管理凭据和识别资源。TUI 仍使用既有后端设备采音。
旧 `workbench/services/dictation` 目录及 Cowork 的听写服务副本已删除。
Workbench 和 Sessions 各自在窗口服务容器中注册一个听写服务，输入区通过构造注入使用它，
不各自创建录音状态。`dictationSession.ts` 的标准函数绑定真实 `ICodeEditor`，负责编辑器归属、
选区插入、撤销及提交统计。Ash 的 `DictationInput` 负责按钮、准备检查、临时预览及终端/文本框目标，
音频仍交给共享服务。`DictationActionViewItem` 接受 `MenuItemAction`、菜单项选项和活动 observable，
通过标准命令 ID 与麦克风菜单呈现操作。输入区同时监听录音状态和编辑器归属变化。
只有发起录音的输入区接收文字，会话错误由窗口通知服务呈现一次；提交等待最终转写，隐藏或销毁该输入区丢弃后续转写并释放录音。
服务输出累计转写与已确认部分，停止后返回完整结果；旧录音的迟到事件不会进入下一次录音。
最终识别文字通过编辑器编辑操作插入当前选区，临时识别文字不进入编辑器模型。
`workbench/contrib/localTranscription` 拥有本地模型安装、导入、选择、卸载及进度控件。
模型表使用 `base/browser/ui/table` 的列布局、行渲染、焦点、选中及键盘交互；基础表格不识别模型业务。
表格保留未安装模型，安装完成后提供使用与卸载操作。云端听写页显示麦克风、转写语言、服务商、连接状态和
管理 API 连接入口，凭据表单仍由 Models 设置负责。当前听写接入 API，聊天订阅不授予听写权限。
云端识别使用 `dictation.cloudProvider` 指定的服务与固定语音模型，凭据与聊天共用后端密钥存储。
移除密钥时，界面说明对聊天和语音输入的共同影响。

模型准备任务属于共享 Rust 进程。`dictation/model/read` 和 `dictation/model/list` 返回已安装
状态、包大小和当前阶段；列表还提供 Rust 管理的缓存根目录与导入包格式版本。
`dictation/model/changed` 通知所有产品窗口重新读取快照。
关闭设置、隐藏 Chat 或关闭发起窗口只解除前端监听；`dictation/model/cancel` 才停止对应模型
的任务。Rust 拒绝同一模型的重复准备，并在停止工作线程、清理临时文件后确认取消。
删除只移除 Ash 管理的包文件，保留导入源目录；准备中或语音使用中拒绝删除。

本地模型的状态、下载和取消操作集中在听写设置页。Chat 输入区不订阅模型准备状态，也不展示
模型管理提示条；点击麦克风时检查模型是否就绪，未就绪时直接打开听写设置，不开始录音。
模型准备期间仍可输入和发送文字。设置页下载仅有已传输字节时显示文件名、MiB 和不定进度条，
不推算百分比。浏览器及未连接后端的宿主明确禁用本地模型操作。

消息输入框默认显示听写按钮。点击麦克风或执行听写命令即可开始听写。
本地模型使用标准 `dictation.model`，设置文件 owner 在恢复和重载时以文件 revision 原子迁移旧
`dictation.localModel`；等值项清理旧键，冲突或无效值保留原文并报告，运行时只读取新键。
标准本地转写参数中的 `cacheDir` 必须是后端返回的受管理目录；Foundry 的运行时、下载代理和
语言提示参数在当前 Sherpa 后端明确报告不支持，不静默忽略，也不下载另一套推理运行时。

Chat、普通编辑器与终端共用同一个窗口听写服务。编辑器通过“编辑器：开始听写”命令或
Ctrl/Cmd+Alt+V 启动，再按该快捷键结束，
已确认文字替换当前选区并形成独立撤销操作；换文档、隐藏或关闭编辑器取消其录音。
终端提供标题栏麦克风按钮与开始、停止命令，文字只写入发起录音时选中的运行实例，
换实例、退出或隐藏面板取消录音。终端插入前移除换行及控制字符，执行仍由用户按 Enter 触发。

“麦克风与语言”设置使用浏览器 enumerateDevices 查询设备，通过 `dictation/options` 查询所选服务支持的语言提示，
查询不会打开麦克风。`dictation.inputDevice` 保存浏览器设备身份，空值跟随系统默认；旧的后端设备 ID 显示为断开，需要重新选择。
`dictation.language` 的 `auto` 交由模型检测，显式值仅发送给支持提示的云端服务；本地 Paraformer
不接受强制语言选项。OpenAI 提示进入转写会话的 `languages` 字段，xAI 提示进入 STT 请求参数。
录音中切换麦克风保留 analyser 和当前会话，接入新设备后释放旧轨道；切换语言先停止当前听写再保存选择。设置归当前产品配置档，
不保存在项目或聊天草稿中。

首次使用且模型就绪时，在聚焦的输入区显示引导，提供设备、语言、模型设置与独立试录。
首次输入时引导与录音并行，关闭卡片不结束编辑器或终端的录音。
手动打开引导后的独立试录文字只显示在卡片中，关闭卡片取消其试录；使用记录按配置档保存，
“听写：显示入门引导”可再次打开。编辑器、终端和引导提供键盘操作、无障碍帮助与转写视图。

当前设置入口覆盖如下；Workbench 位于“常规 → 听写”，Sessions 位于“常规”：

| 能力                                    | 设置页当前状态     | 使用入口与限制                                                                                     |
| --------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------- |
| 麦克风选择                              | 已加入             | “麦克风与语言”提供设备列表和系统默认选项。                                                         |
| 转写语言                                | 已加入             | 云端可选择支持的语言提示；本地模型使用自身语言能力，语言选择禁用。                                 |
| 本地／云端、服务商、模型管理与 API 连接 | 已加入             | 本地显示模型管理；云端显示服务商、连接状态和 API 连接管理入口。                                    |
| 普通编辑器听写                          | 无独立设置开关     | 使用编辑器命令、上下文菜单或 Ctrl/Cmd+Alt+V。                                                      |
| 终端听写                                | 无独立设置开关     | 使用终端标题栏麦克风或开始、停止命令。                                                             |
| 首次引导与独立试录                      | 设置页入口尚未完成 | 首次使用显示引导，也可通过“听写：显示入门引导”命令打开；设置页尚无“测试麦克风／重新打开引导”按钮。 |

设置页待补：在上述两个设置宿主共用的听写内容中加入“测试麦克风／重新打开引导”直接入口，
复用现有引导及其试录会话，避免另建录音状态。此项尚未实现。

转写服务、编辑器会话、引导宿主与麦克风菜单使用标准公共契约；采音、推理模型、缓存管理及
云端连接使用 Ash 的实现。按钮沿用 Ash 的视觉与无障碍呈现，未引入上游专属发光、悬停组件。

### 6.7 集成终端

Terminal 的实例契约与实例管理位于 `workbench/contrib/terminal/browser/terminal.ts` 和
`terminalService.ts`。Tasks、Debug 的执行编排由各自 contribution 消费该契约。输入
batching、resize coalescing、增量读取、两个游标、命令事件排序和解析等待由每个 Shell 的
`terminalProcessManager.ts` 负责；进程身份、创建/关闭、连接状态与每实例唯一 xterm 的生命周期由 `terminalInstance.ts` 负责，
窗口实例集合和活动项由 `TerminalService` 负责。View 只附着/移除屏幕与管理呈现；
实例绑定原始键盘和鼠标输入，Tasks、Debug 和 voice 使用 `sendText`。管理器 write/resize
的 Promise 等待后端 RPC 确认，关闭或断线取消等待，恢复后不回放旧输入；确认不代替命令完成事件。
process contract 位于
platform layer 的 `ITerminalProcessService`。`IAgentConnection.terminal` 提供该领域契约；Electron、
Vite development 和 disconnected runtime 分别实现它，wire DTO 只出现在对应 runtime
implementation 内。Contribution 和 xterm view 都通过领域服务调用：

```text
TerminalViewPane / xterm
  → ITerminalService
  → TerminalService (Renderer)
  → TerminalInstance / TerminalProcessManager
  → ITerminalProcessService
  → AppServerTerminalProcessService / SSH ReconnectableTerminalProcessService
  → Renderer AppServerProtocolClient
  → MessagePort transport → Main transparent relay
  → terminal/* App Server methods
  → exec-server TerminalService (Rust)
  → ash-utils-pty
```

Web 宿主的 `window.createTerminal` 通过 `IEmbedderTerminalService` 接收自供输出 PTY，
由 `TerminalMainContribution` 在 BlockStartup 接入同一个 `ITerminalService` 和 Terminal View。
实例保留界面订阅前的同步输出与退出，标题跟随宿主改名；xterm 按只读终端运行。
这条链路不创建 Rust Shell，不要求 Workspace folder，也不依赖后端连接状态。
宿主的打开、关闭及监听释放沿窗口与实例生命周期处理；当前只补齐宿主输出所需的进程事件契约，
Shell 输出已通过 `IProcessDataEvent.writePromise` 等待 xterm 的真实解析回调，再续读、发布命令完成
和退出；完整标准 child process 的输入、属性及服务器 flow control 仍未完成。
实例附着 View 时加载其唯一解析器，即使已有实例隐藏也可完成后台 Tasks；不显示隐藏面板、不改变焦点。
进程管理器在关闭或断线时取消读取等待，恢复同一 Shell 时保留原屏幕写入和字节游标；
Relaunch 使用新管理器，旧回调不影响新进程。OS PTY drainer 与 bounded ring 仍由 Rust 拥有，
Renderer 的解析确认不等于服务器输出背压。

Git 的 TS 扩展通过 `GitService → IGitApi → backend.request/state` 访问共享 Rust Git，并把
status notification 和 reconnect lifecycle 转为扩展事件；Search 通过
`ISearchService.textSearch → IContentSearchService → BrowserContentSearchService → IContentSearchApi`
消费有界批次。Workbench SearchService 合并当前文件模型与磁盘结果并管理多根总预算，
platform 的内容搜索服务只执行显式选择的单目录。
通用 SCM contribution 不持有 Git 状态或调用 Git 协议；Search contribution 不接触 App Server
notification union 或生成 DTO。

SCM 的打开操作由 `scmViewPane.ts` 解释：预览保留列表焦点，双击固定文件，修饰键点击或 Enter
请求侧边分组。打开链中的 [`Git SCM provider`](../extensions/git/src/scm.rs) 属于
独立 Rust 扩展，解析 Git 版本并通过通用编辑器能力传递打开参数；`IEditorService` 和 Editor Part
负责目标分组、pane 生命周期与布局。禁用 Git 扩展后，其他 SCM provider 和这些编辑器能力
继续运行；Agent 和 TUI 使用的共享 Rust Git 也保持可用。

Terminal title actions 通过 `MenuId.TerminalTitle`、Context Key 与
`MenuWorkbenchToolBar` 接入 MenuService；profile selector 仍由 Terminal 自定义 action view
item 呈现。Command/Menu/Toolbar 的分层以 [`menu-system.md`](menu-system.md) 为准。

当前输出采用 `terminal/read` 有界分页读取；后端缓存满时报告输出缺口。前端字节事件表示已交给监听者，
尚未形成 xterm 解析完成后的 ACK 或有背压的主动输出协议，不能据此宣称完整标准数据流已对齐。
Renderer 对文本输入做 8 ms batch，对 resize 做微任务合并；xterm onBinary 的原始字节
与文本共用实例发送队列。Rust 重新校验输入字节上限、rows/cols、owner 和输出游标。
创建和 attach 返回实际 OS PID、启动目录；Relaunch 后实例更新该身份，DAP 成功回复带 shellProcessId。
Rust 的 processInfo 查询实际 cwd（macOS/Linux）和最后一次成功应用的尺寸；不支持查询的平台或退出后 cwd 为 null。
Unix 显式中断针对 PTY 当前前台进程组，Windows 返回结构化不支持错误；这两项 Rust 出口尚未等同完整前端属性与信号契约。

Terminal 服务要求已打开的 Workspace folder；多根窗口使用活动文件所属目录，无法确定时通过可取消的
文件夹选择器选择执行目录；拆分继承父终端目录。变量、文件夹级 `cwd`、扩展环境变量集合和进程创建
使用同一个目录。Tasks 的自动化 shell、环境变量读取及 Debug 的 adapter、前置任务和终端也传递同一目录 ID。
App Server 为兼容不带 `dirId` 的调用保留稳定的执行主目录，显示重排不会切换它；Workbench 的目录选择必须显式传递，不能把后端目录返回顺序当作显示顺序或用户选择。
profile 发现与解析结果按目录隔离，并发启动不同根的终端不会互相取消。首次显示面板由创建流程完成一次目录选择与 profile 发现，隐藏面板会取消尚未完成的自动创建。
设置 schema 的默认值通知更新 profile 列表，但不再次回写 profile 建议，避免不同服务作用域之间形成通知循环。
实例始终保留明确的 `dirId`，增删其他根和调整显示顺序不会改变保留目录中的运行进程。
`terminal.integrated.env.*` 与 VS Code 一样属于窗口／工作区配置，其变量仍按所选目录展开。
空窗口明确拒绝
进程操作。Remote 多根使用同一 authority 下的目录集合；同机 OpenSSH 验证覆盖移除首根后保留第二根终端。PTY 不跨后端进程重启恢复。每个实例拥有独立 xterm widget，Tab 切换或 Panel 隐藏不会丢失
窗口生命周期内的 scrollback 与 ANSI parser 状态。xterm、尺寸适配器和样式在创建终端实例时按需加载；
组件先订阅输出，再加载渲染器，加载期间的输出、命令状态和退出消息按顺序保留。加载完成前关闭
组件会清理订阅和待显示内容；焦点已移到其他控件时不再抢回。Profile picker 只提交 App Server 已列出的
稳定 ID。连接离开 ready 后，本地 `connectionOwned` 实例进入 `disconnected`；用户可显式
Relaunch，新 PTY 使用原 Profile，不重放未确认输入。SSH `reconnectable` 实例进入 `reconnecting`，
Renderer 在同一后端的 30 秒租约内 attach 原 PTY，首次续读成功后才回到 `running`。后端已有
命令状态检测：Unix zsh/Bash 由 exec-server 注入临时启动脚本，保留用户配置及提示符钩子，
通过 OSC 633 开始/结束标记和退出码发布实例命令事件；临时文件随 PTY 输出读取结束释放。
Bash 4.4 以上使用 PS0，旧版使用 DEBUG 钩子；旧版已有用户 DEBUG trap 时保留该 trap，
不推断命令结果。缺少退出码的完成事件不会触发成功信号。
PowerShell 使用 PSConsoleHostReadLine 在完整输入被接受后上报开始，原有 prompt 上报管道结果，
保留用户提示符；无该读取钩子或语言模式受限时不推断命令。cmd 使用标准启动，不注入伪命令标记。
所有 Profile 均已移除基于输入换行的命令推断。
尚未接入完整前端 shell integration capability、跨后端重启恢复或持久 scrollback。
窗口服务按实例 ID 持有可释放资源，关闭完成后撤销该持有关系；窗口或实例释放会立即停止输入与读取。
窗口释放后的创建结果、实例关闭后的重启结果仍拥有真实 PTY，必须关闭后才结束操作。
同一实例的并发重启共享一次创建，并发 close 共享释放结果；close 也等待进行中的重启清理，避免遗留第二个 PTY。
创建、释放和移动均在列表、标题与活动项更新后发出 `onDidChangeInstances`。创建与重启开始读取前查询窗口当前连接状态，
避免异步返回覆盖已发生的断线。Tasks 与 DAP 在发送命令前要求新实例处于 running；否则关闭自己创建的实例并报告启动失败，
不在连接恢复后自动发送这次命令。
终端 platform、共享服务与 Workbench 的装配和生命周期见 [Terminal 职责与运行契约](terminal.md)。

### 6.8 产品链接与 URL 回调

Workbench 在窗口服务容器中提供 `IURLService`。`platform/url/common` 定义 URL 创建、
处理器注册与 IPC 契约；处理器按注册顺序执行，首个接受链接的处理器结束分发，注册句柄负责注销。
URL 服务在编辑器服务完成注册后接入 `IOpenerService`，并在窗口报告就绪前完成初始化。

桌面 `RelayURLService` 创建带 `windowId` 的 `ash:` 回调链接。产品内 opener、系统 `open-url`
和 `--open-url` 启动参数进入 Main 的同一条分发链；Main 按窗口 ID 或最近活动窗口选择接收者，
`windowId=_blank` 请求新窗口。反向调用使用现有可信 IPC 连接的窗口身份，等待 Renderer 就绪后
进入该窗口的 `urlHandler`。处理器接受回调后才聚焦窗口；`ash://file` 仍交给 launch 服务打开文件。
未知窗口和无人接受的回调返回 `false`，不把回调路径当作工作区或文件。

浏览器 `BrowserURLService` 接收宿主提供的 `IURLCallbackProvider`。宿主通过
`IWebWorkbenchHost.urlCallbackProvider` 提供回调 URL 创建及回调事件；没有提供器时，`create`
明确报错。产品内 opener 传递 `trusted: true`，系统和宿主回调保留外部来源语义。IPC 保留 URL 的
编码形式、query、fragment 和 `originalUrl`。URL 服务不执行扩展 JavaScript，也不完成身份认证；
接收回调的功能仍须注册自己的处理器并校验回调状态。

### 6.9 静默与休眠

每个文档共享一个活动计时器。窗口隐藏或连续 30 秒无输入后，Git 摘要、变更视图的定时刷新、
GitHub 检查轮询和聊天工作动画暂停。无输入满 5 分钟后变更视图释放文件监听，满 30 分钟后
工作动画释放图集。输入、重新显示或聚焦会恢复界面，重新读取当前数据。

后台执行独立判断是否空闲。编辑器 Worker 在最后一次请求结束 5 分钟后释放，下一次请求重建。
[语言服务](../crates/lsp-manager/README.md)、[目录服务](../crates/app-server/README.md#受管后台进程)
和[文件监听](../crates/file-watcher/README.md)按各自的使用情况回收。切换窗口不会中断 Agent 或终端。

macOS 下可用以下命令测量三个相同订阅共享轮询时的资源占用和写入通知延迟。

```sh
just verify ash-file-watcher --lib
python3 scripts/idle_resources.py --probe . --seconds 3600 --interval 30
```

将 `--probe .` 换成 `--pid <PID>` 可采样运行中的进程树。每行 JSON 包含 CPU、RSS、物理内存占用
和唤醒次数。CPU 的 100% 对应一个核心。增量只统计相邻两次采样都存在的同一进程。
探针在独立临时目录写入，记录三个订阅全部收到通知所需的时间。

## 7. 浏览器能力

Electron Main 是 Browser Target 的唯一权威持有者。

### 7.1 当前实现

`platform/browserView` 以 `IBrowserViewService` 为共同入口。`BrowserViewMainService` 管理窗口内唯一的页面实例表，`BrowserView` 持有每个页面的 `WebContentsView`、Session 网络租约、状态、事件和关闭信号。新页面默认隐藏；Renderer 先通过 `layout(id, bounds)` 提交窗口内容坐标，再通过 `setVisible(id, true)` 显示。

| 场景                       | 入口                            | 执行路径                                                                                                  | 所有权                                                |
| -------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Workbench 创建、布局和导航 | `IBrowserViewService`           | 可信 IPC → `BrowserViewMainService` → `BrowserView`                                                       | Main 管理实例，页面管理资源                           |
| Agent 观察和输入           | Rust 内置浏览器工具             | `BrowserHost` → 反向 JSON-RPC → `AppServerBrowserHost` → 独立 Playwright 进程 → Group/CDP → `BrowserView` | Rust 决定批准，Playwright 执行元素操作，Main 持有页面 |
| 截图                       | `browser_screenshot` 或观察选项 | Playwright 截取同一页面 → Rust `ResourceStore`                                                            | 图片按连接隔离                                        |
| App Server 断开或重启      | Supervisor 状态迁移             | `AppServerBrowserHost.reset()`                                                                            | 关闭 Agent 页面、撤销用户页面分享并取消待处理权限请求 |

`AppServerBrowserHost` 属于 `platform/app-server`，只绑定协议请求、连接生命周期和取消信号。页面查询由 `BrowserViewMainService` 的唯一实例表决定；宿主只跟踪需释放的页面 ID 和 Thread，不持有第二套页面状态。页面按顺序执行编辑器导航和 agent 的观察、截图、输入；取消请求立即结束调用方等待，已发给 Chromium 的操作结束后才释放顺序。关闭页面统一中止等待、取消权限请求及下载，并释放监听器、Session 网络租约和 Chromium 页面。

`common/browserView.ts` 定义服务和可序列化参数，`browserViewIpcRoutes()` 校验 IPC 后调用服务。Electron 对象不跨越 IPC。Workbench 的 `BrowserEditorInput` 属于 `contrib/browserView/common`，编辑器 CSS 属于该功能的 `media/browser.css`。

当前已接通 Session、Thread 所有权、Group/CDP、独立进程 Playwright，以及编辑器 Model 和恢复。应用持有一个共享自动化进程，每个窗口持有独立 MessagePort 和 Group 管理器；Playwright 连接按 Thread 管理。Group 只引用该 Thread 的 Agent 页面和用户明确分享给该 Thread 的页面；撤销分享中止访问并移除调试引用，保留用户页面。Chromium target ID 保持原值，通过额外的 `browserViewId` 关联 Ash 页面。

Workbench 的 `services/browserView/electron-browser/playwrightWorkbenchService.ts` 注册 Renderer
`IPlaywrightService`。Desktop 在后端初始化前通过注入容器创建该服务，并把同一实例交给
Workbench，避免反向浏览器请求早于编辑器 Parts 就绪。观察和动作经过此服务；创建、关闭、
分享及网络授权回复通过同一窗口的 `browserHost` 通道。Main IPC 根据可信连接的窗口身份选取
`AppServerBrowserHost`，保留 Thread 校验、网络租约和页面排队，再调用共享进程。
Renderer 退场先取消该服务的操作，再释放使用过的 Thread 自动化连接；释放不关闭用户页面，
共享进程同时取消该 Thread 尚未完成的页面发现。

此处对齐了 VS Code 的 Workbench 服务落位、注册和生命周期。Ash 仍使用领域动作及结构化观察协议；
上游的任意函数执行、页面摘要和延迟结果接口尚无对应生产调用方，不属于已完成的对齐能力。

`BrowserViewModel` 镜像 Main 状态，`BrowserEditorInput` 懒加载模型，Workbench 服务拥有输入与编辑器组引用。Renderer 重载接回存活的用户页面，不重建网页；最后一个编辑器引用关闭时才销毁页面。后端连接退场时仍关闭 Agent 页面，包括重载导致连接退场的场景。应用重启恢复用户页签的 URL、标题及工作区 Session。Agent 页签只作为用户临时页面恢复，不恢复任务权限或 Agent 登录。`browserViewService.ts` 与 `browserViewIpc.ts` 保留 Ash 可信 IPC 的适配职责；共享进程使用通用 `ProxyChannel`。

`BrowserEditor` 只拥有地址栏、导航与页面操作。`WebContentsViewHost` 借用模型，拥有 Renderer
中的页面定位、显示和焦点交接；分栏共享同一页面的展示队列，当前宿主隐藏或释放后由剩余宿主接管。
切换输入先移除旧展示引用，队列重新检查当前归属；定位 IPC 期间发生关闭或归属变化时，不再显示旧页面。
`overlayManager.ts` 中的 `BrowserOverlayManager` 根据当前窗口中实际重叠的 DOM 浮层及模态对话框判断遮挡。
菜单的透明点击遮罩也属于遮挡范围，即使菜单本体位于网页旁侧。遮挡期间隐藏页面，消失后恢复定位和显示，不主动抢回键盘焦点。

Main 的页面关闭通知先送达模型监听者，Workbench 再关闭旧输入的全部页签并释放模型；同 ID 的替代输入等待旧页签关闭后才打开，清理只针对旧实例。输入退场保留最后的 URL、标题和可恢复存储范围。页面发现或状态快照失败允许重试并释放失败模型的监听器，已关闭页面的输入不会因迟到快照或重试重新创建页面。

桌面内置浏览器注册为 `ash.browser.open`，用户通过 `workbench.externalUriOpeners` 按网站选择打开方式。例如：

```json
{
  "workbench.externalUriOpeners": {
    "localhost:*": "ash.browser.open",
    "127.0.0.1:*": "ash.browser.open",
    "https://docs.example.com": "ash.browser.open",
    "*": "default"
  }
}
```

规则按配置顺序选择第一个匹配且已注册的打开方式；`default` 使用系统浏览器。未配置时内置浏览器不接管链接。编辑器、聊天、终端、Git、问题报告和发布说明中的用户链接均使用同一选择服务。编辑器 Markdown 提示、富文本文档链接，以及 Code 和 Agents 窗口的 `window.open` 请求也走这条链。富文本中按 Ctrl/Command 点击或按 Ctrl/Command+Enter 打开当前链接，普通点击保留编辑行为；聚焦链接后也可按 Enter 打开。终端的网址支持鼠标打开和命令面板的“终端：打开检测到的链接…”；取消选择返回终端。通过规则打开的页面属于用户，并复用当前工作区的浏览器 Session。Web 不注册桌面浏览器打开方式。

Ash 可执行扩展可以声明 `externalUriOpener` 能力，在激活结果中注册 HTTP/HTTPS 打开方式。设置补全显示扩展提供的名称，规则 ID 为 `extension:<encodeURIComponent(扩展 ID)>:<encodeURIComponent(注册 ID)>`。前端负责规则选择，既有扩展宿主负责带代次校验的调用和取消；扩展退出、重启或连接关闭时，旧注册与请求一同撤销。这条接口属于 Ash 扩展协议，尚未实现 VS Code JavaScript 扩展的 `registerExternalUriOpener` 和按 URL 惰性激活。完整协议字段与调用约定见 [Browser foundation](browser-foundation.md#external-uri-opening)。

当前 URL policy 允许 HTTPS、loopback HTTP 与精确的 `about:blank`，拒绝 URL credentials、
`file:`、`javascript:` 和其他特权 scheme。用户 Session 按工作区持久保存，Agent Session 按窗口和 Thread 使用内存 partition，同一 Thread 的多个页面共享登录。所有页面固定：

```text
nodeIntegration: false
contextIsolation: true
sandbox: true
webviewTag: false
无远程页面 preload
默认拒绝 permission / device permission / download / popup
```

popup 请求只以 `openRequested` 事件返回已验证 URL，不会由远程页面直接创建窗口。Renderer
可收到目标 state、加载失败、popup 请求、renderer 崩溃和关闭事件，但不能获得底层 Electron
对象。

Desktop 在 `initialize` 中声明浏览器宿主能力版本 3，并注册四个必须携带 `threadId` 的 Server → Client 请求：

- `browser/create` 创建隔离且默认隐藏的目标；
- `browser/observe` 返回 URL、标题、加载状态，以及可选的 accessibility tree、DOM snapshot 和
  PNG 截图；
- `browser/perform` 只接受导航、按后端 DOM node ID 点击/输入、滚动、后退和刷新；
- `browser/close` 只关闭请求中的精确目标。

Electron Main 通过 `webContents.debugger` 持有 CDP 连接。独立 Electron utility process 中的 Playwright
使用 MessagePort transport 连接 Thread Group，不开放 localhost remote-debugging port，也不另起浏览器。
Group 处理 browser/target 域和虚拟 session，将页面命令转给选中的 Chromium 页面；产品工具仍只暴露领域动作。
accessibility tree 与 DOM snapshot 各限制为 8 MiB，PNG 限制为 16 MiB。Main 按页面保持操作顺序，取消阻止后续步骤；
即使自动化进程退出，已发给 Chromium 的命令也结束后才释放页面顺序。进程退出释放 Group 和调试器引用，页面保留手动操作能力。

Rust `BrowserHost` 使用独立的字符串 request ID 复用现有 JSONL 连接；任务提交时绑定发起任务的
Desktop connection，新建目标、后续观察、动作和关闭同时核对 connection 与 Thread owner。Web 或未绑定宿主的任务
不能借用其他桌面连接。非 owner 响应、目标身份变化和
重复响应均失败。请求在 30 秒后超时，取消或超时会发送 `$/cancelRequest`，安全忽略已放弃请求的
晚到终态。截图经 Base64 长度、PNG MIME/signature 校验后进入 5 分钟 TTL 的 connection-owned
`ResourceStore`。

内置工具为 `browser_open`、`browser_observe`、`browser_navigate`、`browser_click`、
`browser_type`、`browser_scroll`、`browser_back`、`browser_reload`、`browser_screenshot` 和
`browser_close`。Rust 重新执行 URL、目标与 node ID 校验，并把每次动作建模为
`BrowserInteraction` + `UserInterface` capability；当前策略要求一次性用户批准，Electron Main
不能自行放宽。完整浏览器工具面只有在当前 Environment tool composition 已建立，并且至少一个 version 3 connection 同时声明
`observe + input` 时才进入当前 Tool generation；最后一个完整宿主断开时会原子移除，Environment runtime 切换则重建对应 Tool generation。
反向 RPC handler 可以继续注册，但 Agent 无法在没有 live browser host 与动作批准时发起操作。

每次浏览器工具调用还持有独立的网络授权，由 Rust `BrowserHost` 绑定发起连接并在工具结束、取消或断线时释放。
`browser/create`、`browser/observe`、`browser/perform` 携带可选的 `networkToken`；缺少授权时 Agent 页面拒绝 HTTP(S) 请求。
Chromium Session 的 `onBeforeRequest` 对 HTTP(S) 导航、重定向、子资源和 fetch 逐条请求
`browser/network/authorize`。WebSocket 在握手前拒绝，因为 Chromium 的连接清理不能撤销已建立的 WebSocket。
App Server 先检查当前 `network.allowedHosts`，再通过 Core 的网络审批端口评审精确的
协议、主机、端口和方法，并在回复前再次检查配置与授权是否仍有效。策略与审批凭据保留在后端。
宿主撤销页面授权时拒绝待处理请求并关闭 Session 的网络连接；Agent 弹窗不能创建不受此策略约束的用户页面。
共享用户页面只允许观察，Agent 的输入和导航必须使用隔离的 Agent Session。没有页面身份的后台请求默认拒绝。

这条链路还不能作为完整网络沙箱：Electron 44.4.5 的 WebTransport 不经过 `onBeforeRequest`，
即使 HTTP(S) 请求被拒绝，仍可发出 QUIC UDP 包。`disable_non_proxied_udp` 限制 WebRTC 的直接 UDP，
但不提供按工具撤销所有传输的能力。完整隔离还需要把 Agent Session 接入后端拥有、可撤销的代理，
并封闭绕过该代理的传输；在此之前只能保证上述 HTTP(S) 请求的策略检查。

`agent/capabilities/read` 的 `sandboxDiagnostics` 区分准备通过、策略不受支持和后端不可用，并报告原因。
检查复用实际执行的 sandbox backend，针对当前授权目录执行只读进程准备，不启动子进程；网络禁用、开放和受管模式分别检查。
它不保证具体命令或 PTY 可以启动，这些请求仍在启动前按实际策略校验。

#### 菜单与原生页面

浏览器工具栏通过 `IContextMenuService` 请求自绘菜单的非模态子窗口。网页继续由 Main 的 `BrowserView` 持有；菜单窗口只承载可信界面，不转移网页、Session、Group/CDP 或编辑器归属。

| Owner                                                                                                                                      | 职责                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| [`BrowserNavigationFeatures`](../src/ash/workbench/contrib/browserView/electron-browser/features/browserNavigationFeatures.ts)             | 为导航、刷新和页面操作菜单选择原生窗口呈现，沿用原 `IAction` 和上下文。                                                                  |
| [`ElectronContextMenuService`](../src/ash/workbench/services/contextmenu/electron-browser/contextMenuService.ts)                           | 协调呈现方式、请求取消、关闭原因与后继菜单。Agent Window 固定使用自绘样式；IDE 保留配置选择。                                            |
| [`ContextMenuWindow`（Renderer）](../src/ash/workbench/services/contextmenu/electron-browser/contextMenuWindow.ts)                         | 持有临时文档，镜像来源样式、语言和主题，按按钮位置、来源缩放和屏幕可用区域定位。菜单尺寸限制独立于弹窗视口，避免窗口缩小后再次裁切菜单。 |
| [`BrowserContextMenuService`](../src/ash/platform/contextview/browser/contextMenuService.ts)、`ContextMenuHandler`、`Menu` / `ContextView` | 保留唯一的动作执行、键盘导航、菜单 DOM、ARIA 和浮层生命周期。窗口宿主仅接收挂载 root 与几何信息。                                        |
| [`ContextMenuWindow`（Main）](../src/ash/base/parts/contextmenu/electron-main/contextMenuWindow.ts)                                        | 创建非模态、无边框的沙箱子窗口，阻止导航和派生窗口，管理父子窗口的释放。该窗口不注册为产品窗口或辅助 EditorPart。                        |

Shadow DOM 隔离同一 Renderer 内的菜单样式；Popover 将 DOM 浮层放进该 Renderer 的顶层。两者都不改变原生 `WebContentsView` 的合成层级。浏览器工具栏菜单由独立原生子窗口承载。

原生菜单窗口不会在来源文档中形成遮挡，不因菜单服务的可见性事件而隐藏网页。普通 DOM 菜单、Quick Input、Hover、通知及模态对话框仍经过原遮挡链；CSS `z-index` 不能覆盖原生网页。

Main 创建菜单窗口时设置 `show: false`，并独占原生窗口的显隐控制。初始窗口参数由 Main 统一设置，并保持在父窗口所在显示器。Renderer 通过 `cloneDocumentStyles` 镜像样式；首次按级联顺序批量附加，后续更新保留已加载的样式链接。等待样式加载、挂载菜单并测量最终尺寸后，再通过受校验的 `presentWindow` IPC 请求 Main 定位并显示。Main 仅接受所属窗口树内的菜单请求，先设置最终边界，再调用 `show()`；菜单随后获取焦点。该顺序避免窗口先在左上角闪现，也避免隐藏窗口首次缩放导致焦点丢失。取消后到达的呈现结果不再聚焦或重开菜单。

macOS 将主窗口身份与键盘输入归属分开。父窗口保持 AppKit `main window`，菜单接收 `key window` 输入。菜单获得键盘焦点后，主进程通过 `scheduleMacMainWindowRestore` 在下一轮事件循环调用 `NSWindow.makeMainWindow`，让父窗口的交通灯保持激活状态。方向键和 Escape 仍由菜单处理。菜单失焦时，主进程取消尚未执行的调用。

菜单动作、取消、失焦和窗口关闭均释放临时窗口、样式镜像与监听器。父窗口移动、缩放、隐藏、最小化、导航或关闭也会结束菜单。父窗口失焦时，Main 取消尚未显示的菜单，阻止等待中的样式或呈现请求随后抢回焦点；已显示菜单的正常焦点交接不受影响。Escape 先恢复来源控件的焦点，再通知调用方；调用方随后打开的菜单或指定的焦点不能被旧请求覆盖。失焦不主动回焦。关闭回调即使抛错，已显示菜单的隐藏事件仍须发出，避免残留可见性状态。

macOS 的 Electron [`show` 事件](https://github.com/electron/electron/blob/v44.4.5/shell/browser/ui/cocoa/electron_ns_window_delegate.mm#L39-L69)来自原生遮挡状态通知，不能单独作为首次显示或交互就绪的时间点。性能测量分别记录呈现调用后的可见状态、菜单焦点和 `show` 通知，保留通知延迟样本。

可见原生窗口测试使用 `active` 模式，沿用产品的 GPU 合成，不注入 `--disable-gpu` 或 `--in-process-gpu`；后台测试保留软件渲染。菜单截图固定选取对应的 Renderer 页面；不能将当前聚焦的菜单子窗口截图当成整个父窗口，也不能以 Renderer 截图代替原生合成画面。

macOS 菜单闪烁验收使用 ScreenCaptureKit 逐帧采集测试窗口。自动输入只将 Chromium DevTools Protocol（CDP）连接到工作台 Renderer，并在该连接发送指针事件。全局或父窗口会话的 `Target.setAutoAttach` 会把临时菜单也纳入调试，可能在菜单显示前短暂压暗工作台。同窗对照中，只连接工作台的前后两组各 12 次均未闪烁，启用菜单自动附加的 12 次中复现 2 次。所有试次均验证了菜单打开、Escape 关闭及父窗口恢复焦点。

页面与模型所有权、菜单动作和 `ContextView` 的职责沿用 VS Code 的边界；独立的非模态菜单窗口是 Ash 的补强，不表示所有浏览器 API 已与上游等同。当前入口是浏览器工具栏菜单，其余浮层保留各自宿主。

关闭重入、焦点交接、关闭原因和异常清理由[菜单服务测试](../src/ash/workbench/services/contextmenu/test/electron-browser/contextMenuService.test.ts)覆盖；首次显示位置、父窗口激活能力及父子窗口释放由 [Main 测试](../src/ash/base/parts/contextmenu/test/electron-main/contextMenuWindow.test.ts)覆盖；DOM 菜单及点击遮罩的网页可见性由[页面宿主测试](../src/ash/workbench/contrib/browserView/test/electron-browser/webContentsViewHost.test.ts)覆盖。macOS 实窗验证覆盖菜单隐藏创建、首帧即位于最终边界、父窗口与菜单的 AppKit main/key 状态、网页保持可见、Electron 滚轮输入、Escape 回焦、菜单动作、四种主题与 120% 缩放。实际系统滚轮命中及 Windows/Linux 原生输入尚未验证。

### 7.2 当前限制与计划演进

当前限制：

- Workbench 已提供浏览器编辑器、地址栏、标签页及容器布局；Agent 创建和关闭页面同步到页签。
  `F6` 或 `Ctrl+L` 返回地址栏，`Alt+F1` 打开帮助；分组引用与关闭已有验证，同一页面只在当前宿主编辑器显示；
- 用户工作区 BrowserSession 已持久保存；用户可分享页面给指定 Thread 并撤销访问；网站权限按来源弹窗并支持重置，下载可选择位置、查看进度和取消；证书信任与 PDF 导出尚未提供；
- 当前观察结果是有界的原始 CDP JSON，还没有面向 Agent 的 locator、ARIA snapshot、trace、console
  或 network inspection；
- Electron Debugger 的单条在途命令不能被 Chromium 抢占；取消会阻止后续步骤并使 Rust 调用
  终止，但底层命令仍可能在目标关闭前完成；
- 应用重启只恢复用户页签与工作区登录，不恢复在途任务或 Agent Session；
- 远程 BrowserSession 在创建页面前配置 SSH SOCKS5，包含域名解析、子资源、fetch、WebSocket 和 loopback；失败后保留代理规则，最后一个页面关闭时释放进程。

后续基座继续补齐设备权限选择、证书信任和网页交互。Rust 保留工具注册、
授权和 App Server 协议，用户页面默认私有，分享只授予指定 Thread 的当前连接。PDF、trace、network inspection、console 和高级 locator
属于后续独立契约。当前连接、释放与恢复的细节见[前端连接与浏览器能力](design/app-server-connection.md)。

### 7.3 BrowserView 双语导航与对齐范围

2026-10-18 在当前 checkout 继续完成原 `browser-view-todo.md` 的实现。原双语导航已随
`b67d57566` 提交；本轮对照本地 VS Code `a2acc8c864a` 的公开契约、生产调用及测试，
闭合以下三条现有行为链：

- Back／Forward 的 `Action2` 条件跟随活动页面的真实历史状态。既有 BrowserView 注册入口拥有窗口的导航 context keys，并随活动编辑器、模型切换和释放更新；隐藏页不能覆盖当前命令条件，直接执行命令也不会向无对应历史的页面发送操作。
- `BrowserEditorContribution` 统一模型 attach／detach 和模型级订阅清理。导航、加载／失败状态、页面展示、Find 与 Chat 选择内容均由现有注册入口创建贡献；编辑器只协调输入、widget 挂载、可见性、布局和焦点，不再逐项调用 feature 的 `setModel`。导航借用历史／收藏／权限／缩放／仿真 helper；Main 继续拥有页面状态，分栏继续借用同一页面和选择内容源。
- `BrowserUrlBarWidget` 继续使用 Ash 的 InputBox 和 Quick Input。导航提供主要动作及 placeholder：启用搜索后，地址优先提供转到，文本查询提供搜索，歧义输入同时提供两者；搜索设置变化会刷新已打开列表。Escape 恢复页面地址并回到网页，普通失焦保留用户的新焦点，迟到建议及异步接受不能操作替代页面或抢走后续焦点。禁用搜索时，直接 Enter 与列表的转到操作对无 scheme 的主机名使用同一 URL 规则。

中英文 ARIA、导航文案、Loading／Stop、失败提示、帮助和新增搜索文案均通过客户端 NLS。
页面脚本和 Electron `WebContentsView` 的焦点转交继续由原 Main／Renderer 边界负责。
真实 Electron 回归曾发现 document 捕获阶段的全局快捷键先消费 Escape；地址栏改在所属
window 的捕获阶段记录取消后，真实网页焦点往返通过，未修改共享快捷键或 Quick Input 的行为。

本轮正常入口验证：

- BrowserView 单测 153 项、21 个文件通过；最后地址解析／建议改动另有 7 项定向单测通过。
- Chromium 地址栏组件回归 12 项通过（现归入 [BrowserUrlBarWidget 源码测试](../src/ash/workbench/contrib/browserView/test/electron-browser/widgets/browserUrlBarWidget.test.ts)），包含双语历史、模型替换、导航命令条件、搜索设置即时更新、接受／取消／失焦，以及双语各 1000／500／240px 布局和菜单键盘操作。
- 真实 macOS Electron 10 项通过，覆盖双语导航／键盘、下载、网站权限、分享、选择与批注附件、分栏及关闭释放；补强的双语键盘场景另有 2 项通过，验证 F6 返回地址栏、建议列表 Escape 后真实网页获得焦点、Tab 输入及命令面板往返。
- 正常 Desktop 构建、Renderer／automation 类型检查、定向 TS 格式及 `git diff --check` 通过。日志保存在 `.build/browser-view-implementation-20261018/`；早期失败单独保留，未用后续通过结果覆盖。

本节关闭当前已选行为链，不宣称整个 BrowserView 的 API 或所有能力均与上游等同。
地址栏 DOM 使用 Ash 组件；证书 URL renderer 等尚无当前 producer 的可选端口没有新增空实现。
本轮未运行 VS Code 窗口配对或 Windows／Linux 实机验收；其他浏览器能力限制仍见上一节。

## 8. Desktop 提交 App Server 能力需求

Desktop 开发者在实现前提交一份符合
[`app-server-api-guidelines.md`](app-server-api-guidelines.md) 的产品接口需求。
Desktop 是需求提出方；crates 是已接受 App Server 契约的 owner。接口必须同时评估 CLI、
daemon 和远程客户端影响，不能定义为 Desktop 私有业务 API。

文档必须覆盖：

- Client → Server 方法；
- Server → Client 请求；
- Server → Client 通知；
- Resource RPC；
- Browser Target 生命周期；
- 错误码、超时、取消、幂等和顺序；
- 每个请求、成功响应和错误响应的 JSON fixture。

crates 开发者根据该文档实现 Rust DTO、dispatcher、typed client、handler、schema 和
TypeScript 生成。进程内 CLI client 与 Desktop stdio client 必须经过同一个 dispatcher。

当前已接受的方法、通知、错误码和前端可开发范围以
[`app-server-api.md`](app-server-api.md) 为准。

## 9. Rust 交付给 Desktop 的产物

每次协议交付至少包含：

- 可运行的 `ash` 二进制；
- `ash-app-server-daemon connect`（共享 local authority）与 `--listen stdio://`（direct compatibility）；
- 独立的 `ash-app-server --managed` 后台进程与 `ash-app-server-daemon` 控制程序（profile authority、process-generation record、真实
  initialize readiness、协作停止、socket 与 idle lifecycle）；
- `.build/protocol/typescript/index.ts` 与 `types/` 类型目录；
- `.build/protocol/json/schema.json`；
- schema hash；
- 当前 schema fixtures；
- Rust contract tests；
- API 变更说明。

## 10. Desktop 验收

Desktop 完成的最低证据：

- TypeScript strict build 通过；
- initialize 成功并校验 protocol major、生成协议指纹与必需能力可用性；
- Session 创建、Thread 创建/fork、订阅恢复和 Turn 中断端到端通过；
- 通知能从 App Server 到 Renderer；
- 未生成或参数错误的 IPC 被拒绝；
- 不可信网页无法访问应用 IPC；
- Browser Target 关闭后不会操作其他 Tab；
- App Server 崩溃、重启和 graceful shutdown 有测试。

多根工作区的验证边界：无窗口回归覆盖目录增删与外部原子替换、脏文件归属拦截、配置写入冲突／回滚、
备份事务、源／目标并发冲突和存储故障回滚、Tasks／Debug 目录路由、跨根 profile 并发、语言文档重新绑定与在途同步清理。
`backup/move` 还通过了实际开发包和 Desktop 后端包的独立进程验证：校验包内文件与协议哈希，经 daemon 连接迁移，停止并重启后端后检查恢复内容和旧目录清理。
完整打包链路已产出使用测试更新密钥及 Remote 发布绑定的未签名 macOS arm64 `.app`，并从其嵌入资源重新执行上述验证，核对包内全部后端资源及协议的哈希。
包内后端还验证了真实 PTY 的第二根 cwd／环境、重排与移除原主根后的存活、清空根后的进程结束及恢复根后的重新创建。
这些后端进程验证将包内 Electron 仅作为 Node 运行时使用，不启动窗口；本地测试产物不代表签名、公证、正式发布配置或桌面交互验收已通过。
2026-10-17 的 macOS arm64 开发构建通过 `workspace-multiroot.spec.ts` 三项 Desktop E2E：
添加／移除根、保留编辑器内容、另存配置、第二根文件读写、终端 cwd／环境、重排与移除原主根后的终端存活、
编辑配置清空根、恢复根后创建新终端、应用重启后显式重开保存文件，以及中文命令名称。
新增菜单用例操作 File 增根／移根／另存／关闭／重开、Explorer 右键增根与 `Shift+F10` 定向移根，
检查子文件没有根菜单、取消选择不改变目录，以及移根保留磁盘文件。测试还修复并覆盖只剩一个根的工作区文件仍显示根节点。
测试操作实际命令面板、目录授权弹窗和移除根选择器；系统打开／保存对话框使用受控返回路径。
Browser 的真实目录句柄打开与关闭流程通过，Getting Started／File menus／Web Workbench 共 22 项 Chromium 集成测试通过。
本轮定向回归为 19 个文件的 331 项单元测试、15 项层次／App Server 边界检查及 9 项可访问性生命周期测试，均通过；Renderer／Main／自动化类型检查与 Desktop build 通过。
最终 Desktop 另有 6 步录制验证，含每步截图、原始 WebM、带步骤字幕的 MP4 和 Playwright trace；
产物位于 `.build/ash-playwright-mcp/evidence/workspace-frontend-menus-*`，汇总日志为 `.build/multi-root-scenario.log`。

2026-11-18，Windows x64 的当前 Desktop 和 Rust App Server 通过同一组三项烟测。创建和另存保留已打开编辑器与未保存内容。配置文件访问兼容 Chromium 与 Node 的盘符大小写差异，目录和文件名仍按原拼写匹配。Explorer 的 `Shift+F10` 沿用树组件的焦点项和菜单位置。日志见 `.build/workspace-perf/desktop-smoke-final.log`，真实 Windows 和 Linux 系统选择器及 Remote SSH 证据见第 4.2 节。
