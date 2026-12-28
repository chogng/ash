# Frontend connections to App Server

The workbench uses a domain API on the window's protocol client. Electron Main
acquires a connection and relays messages. Web tabs use an authenticated
WebSocket. Domain services own UI state and subscriptions. A transport change
does not move domain state into the host.

Chat 的队列与目标事件由 `IAgentTurnService.onDidChangeQueue` 和 `IAgentThreadService.onDidUpdateGoal` 提供；`ITurnChangesApi` 拥有变更记录的前端类型和事件。原始通知与生成 DTO 在领域 adapter 转换，Chat、Sessions 和变更视图直接消费领域契约。Session scope 统一限定目标事件中的外层及嵌套 Thread 身份，随 Provider 释放订阅。

文件 adapter 使用 Remote 路径契约转换盘符、UNC 和 POSIX 路径，避免把 URI 的 `/C:/…` 直接传给 Windows 后端。连接就绪时产生 `rescanRequired` 领域失效，补偿断线期间无法重放的文件变化；文本模型按 URI 层级索引消费目录失效，仅刷新干净的后代模型。Rust 持有实际文件监听；前端 watcher 仅保留失效通知兴趣，不获取连接。宿主卸载后，保留编辑器可以释放或重新注册 watcher，文件读写仍由原路由准入并拒绝已退役的根。

## 一次业务调用经过哪里

```text
Workbench / 编辑器调用方
  → 前端领域 Service（需要时提供接口、状态、事件和生命周期）
  → 该领域的 API 适配层（把领域操作映射为协议请求）
  → Renderer 中共用的 AppServerProtocolClient（初始化、请求配对、通知、关闭）
  → Electron MessagePort → Main 透明转发 → Rust App Server
  → 对应 Rust 领域能力
```

前端 Service 是调用方的稳定契约。它决定 UI 看见什么状态和错误、如何订阅变化，以及何时释放资源；如果一个能力只是简单的领域 API，并无需要管理的前端状态，也不必为了目录整齐新建 Service。领域适配层负责类型与协议的转换，不保存另一份后端持久状态。多个领域 API 复用一个窗口的协议客户端，不能各自启动进程或建立连接。

例如 [Workbench 装配](../../src/ash/workbench/browser/workbench.ts)将 `api.localGit` 注册为 `ILocalGitService`；[Git adapter](../../src/ash/platform/git/browser/appServerLocalGitService.ts)将 `readRepositoryContexts()` 映射为 `git/repositoryContexts` 请求；[Renderer API 装配](../../src/ash/workbench/browser/webRendererApi.ts)让 Git、账户、会话等领域契约共用协议客户端。普通 UI 不需要知道请求 ID、JSON-RPC 消息或连接端口。

Workbench 拥有跨领域的 Renderer 服务装配：`browser/webRendererApi.ts` 组合连接后的领域 adapter 并管理 Web 接入，`browser/rendererApi.ts` 组合断连能力集合，`electron-browser/rendererApi.ts` 装配桌面宿主并持有窗口连接服务的生命周期。三处装配由 Workbench 和 Sessions 的启动入口使用；领域 adapter 与 Electron 平台能力仍留在各自的 `platform` owner，不能反向导入 Workbench。`platform/agentHost` 不再拥有整套 Renderer 服务的装配入口，已有 Agent 领域 adapter 与协议实现保持各自职责。

桌面连接职责落在 VS Code 已有的对应路径：`platform/agentHost/electron-browser/localAgentHostService.ts` 取得本地 MessagePort、注册单次 socket lease，并在协议不兼容时请求宿主修复运行包；`platform/agentHost/browser/remoteAgentHostServiceImpl.ts` 连接扩展解析的远端端点，并在本地连接恢复后重新初始化远端扩展。每个服务拥有自己的协议客户端，领域消费者在重连后继续使用同一对象。Workbench 只传入窗口能力、远端解析与扩展初始化回调，不持有重试定时器或连接错误处理。

`appServerProtocolClient.ts` 中的 `AppServerConnectionRecovery` 统一串行化连接操作、按 100/500/2000 ms 最多重试三次，并将关闭原因与恢复失败交给连接服务注入的 `ILogService` 记录。协议状态及代次仍由 `AppServerProtocolClient` 唯一拥有；恢复调度器只拥有当前任务、定时器和重试次数。初次启动失败返回调用方；成功连接后的失败才自动重试，释放服务会取消定时器和状态订阅。恢复状态通过 `IAppServerApi.recovery` 提供给 Workbench：耗尽后显示一次可键盘操作的“重新连接”通知，重试和恢复成功会关闭它；命令面板提供同一恢复操作。Main 的 powerMonitor channel 按窗口订阅转发 suspend/resume，连接调度器在休眠时暂停重试，唤醒后保留健康连接或恢复已断开的连接，关闭窗口释放 OS 事件订阅。Web 复用同一调度器并保留原五分钟指数退避；授权撤销和工作区范围变化进入不可自动恢复状态，提示重新打开授权链接。恢复只更换连接并由既有消费者重新订阅，不重放结果未知的业务请求。这些连接接口与原有 App Server 传输保留 Ash 协议语义，不实现 VS Code 的 AHP 服务契约。

会话命名经现有 Session/Thread 领域 API 进入 Core 的 Thread title 事件，Session 标题由后端根 Thread 派生。首次提交接受后，Chat 用首条文本的空白归一化结果（最多 80 个字符）请求初始名称；此操作失败不影响已接受的请求，也不重放消息。手动命名和自动命名都带命令收据，Core 在持久化边界阻止迟到的自动名称覆盖手动名称。命令面板中的“重命名会话”和“重命名对话”分别操作根 Thread 和捕获的当前 Thread，目录订阅负责跨窗口更新。归档会话的永久删除使用现有 Session Delete 清理流程；前端先选择归档会话并确认，再更新目录代次，避免迟到的读取重新插入已删除会话。

`platform/agentHost/common/agentService.ts` 的 `IAgentConnection` 聚合一条后端连接已有的领域端口；注册表、文件路由和 Sessions Provider scope 借用这个契约。`workbench/browser/rendererApi.ts` 的 `IWorkbenchHost` 只作为启动装配参数，不注册为全局服务。消费者分别注入 `IAppServerApi`、`IRemoteAgentHostService`、`IWorkbenchEnvironmentService` 等领域服务；本机目录和 profile 目录随窗口环境提供，临时断连不改变 `IAppServerApi.isAvailable` 表示的宿主支持能力。额外 SSH、WSL、Tunnel 连接的创建、复用和释放由 `platform/agentHost/electron-browser/remoteAgentHostService.ts` 唯一拥有，`AgentHostConnectionsService` 只提供包含当前窗口连接的查询投影。远端 Provider scope 只覆盖 `IAgentConnection` 及对应领域服务，窗口服务仍从父作用域取得，不创建另一份连接表或业务状态。

文件变更由文件 adapter 转成 `IFileApi.onDidChangeFiles` 领域事件，`AgentHostFileSystemProvider` 直接订阅所属连接并将相对路径投影到授权目录；Provider 释放时一并释放监听。Workbench 与 Sessions 的文件消费者不解析原始文件协议通知。窗口目录授权恢复产生的重新扫描仍由窗口 owner 提供，作为连接事件之外的附加失效信号。

模型目录、凭据和配置通知由 `platform/models/browser/appServerAgentModels.ts` 转成 `IAgentModelsService.onDidChangeModels`，只提供失效原因和外部目录身份。`LanguageModelsService` 重读所属连接的权威目录，保留账号隔离、失败缓存及手动选择；不识别原始模型协议通知，也不将单个 provider 的发现结果作为完整目录。

## 目录按职责选择

| 位置                                                                                                    | 放什么                                                               | 不放什么                                               |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| `platform/<领域>/common/`、`workbench/services/<领域>/common/` 或 `workbench/contrib/<功能>/common/`    | 前端领域接口和类型                                                   | 传输消息、生成协议类型                                 |
| `platform/<领域>/browser/`、`workbench/services/<领域>/browser/` 或 `workbench/contrib/<功能>/browser/` | 领域 API 适配层、Service 实现                                        | 进程启动、通用连接状态                                 |
| `platform/agentHost/browser/`                                                                           | 协议客户端、请求配对、初始化、通知、恢复调度及远端连接服务           | 具体领域的业务状态                                     |
| `platform/agentHost/electron-browser/`                                                                  | Renderer 的 MessagePort 传输及本地连接服务                           | Rust 进程管理                                          |
| `platform/agentHost/electron-main/`                                                                     | 窗口连接、端口取得和透明转发，以及本地与远程启动器共用的连接载体契约 | daemon 包选择、业务方法路由、领域 Service              |
| `platform/app-server-daemon/`                                                                           | 本地 daemon 连接程序、包路径与摘要校验、环境变量和开发构建重启       | JSON-RPC 请求配对、领域状态、Rust 进程管理的第二份实现 |
| `workbench/browser/`、`workbench/electron-browser/`                                                     | Web、断连与桌面 Renderer 的领域服务装配和宿主生命周期                | 领域协议转换、共享后端持久状态                         |
| `code/electron-main/`                                                                                   | Electron 应用、窗口与上述组件的装配                                  | 领域协议解析                                           |
| `crates/`                                                                                               | 协议入口及各 Rust 领域的执行与持久状态                               | 前端编辑器对象和窗口 UI                                |

领域属于 `platform` 还是 `workbench`，取决于它的真实调用方及 `base → platform → editor → workbench` 依赖方向。Workbench 中，非特定功能的核心 Service 放在 `services/`；Git 这样的功能专属 Service 放在 `contrib/git/`，即使它调用 App Server。`browser/` 表示可在浏览器环境使用的实现；只有需要 Electron IPC 的部分进入 `electron-browser/`。Main 若需提供系统窗口等宿主能力，应使用明确的宿主接口，不能因此成为业务协议的入口。

## 谁启动后端

桌面启动时，[Electron 应用入口](../../src/ash/code/electron-main/app.ts)调用 [daemon 创建入口](../../src/ash/platform/app-server-daemon/electron-main/appServerDaemonLauncher.ts)，再装配窗口的连接转发组件。daemon 模块选择包、校验摘要、构造明确的环境变量；发布版运行 `ash-app-server-daemon connect`，开发版运行 `connect-selected`。[开发重载器](../../src/ash/platform/app-server-daemon/electron-main/developmentAppServerReloader.ts)负责选择新的开发构建并明确重启后台。[连接转发组件](../../src/ash/platform/agentHost/electron-main/appServerConnectionRelay.ts)把连接程序的消息与 Renderer 的 MessagePort 对接。[Rust daemon 客户端](../../crates/app-server-daemon/src/client.rs)复用同一 profile 选中的受管理 App Server，首次没有后台包时从完整的随包后端安装，再转发当前连接的输入输出。

窗口有各自的连接程序和协议客户端，后端服务进程可由多个窗口共用。关闭窗口只释放其连接，不停止共享后台；明确重启后台会影响同一 profile 的所有连接。实际进程管理、启动互斥和版本选择由 Rust daemon 拥有，TypeScript 模块只调用它。SSH 连接与远程运行包继续属于 `platform/remote`。

工作区切换由 [Workspace 运行时适配器](../../src/ash/platform/workspaces/electron-main/appServerWorkspaceTransition.ts)执行：先持久化目录授权，再替换本窗口的连接与本地环境或 SSH 根目录，确认后更新目录；失败时恢复原连接和目录，两次失败都保留在错误中。`code/electron-main/app.ts` 只装配适配器及窗口上下文，不再拥有这套切换与回滚算法。此操作不停止 profile 共用的后台服务。

## 与 VS Code 的关系

`platform/agentHost` 是 Ash 前端的后端接入 owner，承接 Renderer 协议客户端、传输、Main 连接转发和 [App Server 文件 provider](../../src/ash/platform/agentHost/common/agentHostFileSystemProvider.ts)。它使用 Rust 生成的 app-server 协议，不运行 VS Code 的 Node agent runtime，也不引入 AHP 的 action/state 协议。`AppServer*` 名称标明这项实现使用的后端；没有相同协议与状态语义的接口，不通过改名伪装成上游契约。

Workbench 和 Agents 的文件操作继续经过同一个 `IFileService` 契约。文件 provider 将 URI 转为授权目录内的路径，保留 revision 条件写入、连接资源分块与释放，以及 `fs/changed` 失效通知；text model、dirty buffer、undo 和保存冲突仍由前端编辑器拥有。[Sessions 文件适配](../../src/ash/sessions/contrib/providers/agentHost/browser/sessionFileService.ts)只绑定原 Session 目录和搜索目标，切换选中 Session 不会重定向已经打开文件的保存位置。Sessions Provider 仍使用后端 Session/Thread 身份，不建立另一份持久状态。

新增能力时，先确定 Rust 领域与前端调用方的契约，再实现领域 API 映射；有真实调用方需要稳定的前端领域契约时才增加 Service，不按协议方法数量创建。进程、连接和协议客户端继续复用上述各自的归属组件。

## 连接与职责

```mermaid
flowchart LR
  W[Web 页签] <-->|认证后的 JSON-RPC WebSocket| B[受管理 Rust App Server]
  E[Electron Renderer] <--> M[Electron Main 中转]
  M <--> B
  E <-->|浏览器操作 IPC| V[Main WebContentsView]
  B -->|Thread 浏览器反向请求| E
  M <-->|窗口独立 MessagePort| P[独立 Playwright 进程]
  P <-->|Thread Group CDP| V
  V <--> S[目标网站]
```

| 所属位置                                                                                       | 职责                                                           |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| [Rust browser transport](../../crates/app-server-transport/src/browser.rs)                     | HTTP、认证、静态资源和 WebSocket 边界                          |
| [managed Web](../../crates/app-server/src/managed/web.rs)                                      | 在现有受管理进程内开监听、绑定已授权工作区、管理启动器租约     |
| [daemon client](../../crates/app-server-daemon/src/client.rs)                                  | 启动或复用后端，通过私有连接取得 Web 入口                      |
| [Web protocol](../../crates/app-server-protocol/src/web.rs)                                    | 启动和会话元数据契约及生成的 TypeScript 校验器                 |
| [Web transport](../../src/ash/platform/agentHost/browser/appServerWebSocketTransport.ts)       | 兑换凭证、连接、原始 JSON-RPC 帧和断线通知                     |
| [build/desktop/launch/web.ts](../../build/desktop/launch/web.ts)                               | 用编译产物启动本地 Web，显示链接并保持租约                     |
| [Vite plugin](../../build/desktop/vite/webAppServerPlugin.ts)                                  | 开发资源入口与开发 Origin 配置                                 |
| [BrowserEditor](../../src/ash/workbench/contrib/browserView/electron-browser/browserEditor.ts) | 地址栏、历史导航、页面容器、布局、焦点和无障碍帮助             |
| [Main 页面服务](../../src/ash/platform/browserView/electron-main/browserViewMainService.ts)    | 网页实例、会话隔离、导航和窗口内显示                           |
| [Group 服务](../../src/ash/platform/browserView/electron-main/browserViewGroupMainService.ts)  | 按窗口与 Thread 选择页面，提供逻辑 CDP 浏览器，管理调试器引用  |
| [Playwright 服务](../../src/ash/platform/browserView/node/playwrightService.ts)                | 在独立进程中观察页面、执行元素操作；不创建另一套 Chromium 页面 |

原 Node WebSocket 业务消息中转及对应编译目标已移除。启动脚本仍使用 Node，但不再代转业务帧；普通网页流量也不经过 App Server。

每个 Web 页签和桌面窗口拥有独立协议连接。同一 profile 使用同一个受管理后端进程；registry 仍根据目录、授权来源和产品服务配置选择服务，共享进程不代表所有工作区使用同一个 `AppServer` 对象。不同产品服务配置不能在同一个 profile 中混用。

## 浏览器认证与生命周期

1. 可信启动器以工作区、静态资源目录和允许的 Origin 请求 Web 入口。入口只监听 `127.0.0.1`；没有将独立 `--listen ws://` 进程当作产品后端。
2. 启动记录返回 endpoint、一次性票据及后端 PID。票据通过 URL fragment 交给页面，启动后移除；不放在查询参数中，不暴露 daemon 管理凭证。
3. 页面向 `/ash/session` 兑换会话。票据是 256 位随机值，五分钟内有效且只能兑换一次；服务端在 profile 的 `web-sessions` 中保存会话摘要和到期时间，不保存明文凭证。会话距最近一次认证八小时后过期；存储按工作区、开发 Origin、启动租约和监听端口隔离。每次 Web 启动创建独立随机租约，只有同一个启动器恢复后端连接时复用，后续新启动不能继承旧授权。
4. 页面将会话保存在当前页签的 `sessionStorage`，通过 WebSocket 子协议携带会话凭证。HTTP 与升级请求严格检查 Host 和 Origin，拒绝无效凭证和非法路径。
5. 浏览器业务连接不是产品授权宿主。工作区来自可信启动配置；页面声明 `directoryGrantsHost` 会被拒绝，目录访问仍由后端检查。
6. 刷新页面使用既有会话重新认证、重新初始化协议。关闭页签只释放该连接。关闭启动器释放它的 HTTP/WebSocket 监听及会话，不停止其他窗口使用的受管理后端。

静态资源仅从可信配置的根目录读取，规范化后检查路径归属；入口限制未认证请求的时间、大小和连接数。生产 Web 使用编译后的资源，开发时由 Vite 提供资源，Rust 只接受配置的开发 Origin。

**后端重启边界：**Web 启动器保持租约。后端停止时监听关闭，但已授权会话保留；后端重新启动后，启动器在原端口重新建立监听。浏览器在五分钟内按 0.5 秒至 10 秒的退避间隔重新认证、连接和初始化，无需刷新页面或打开新链接。启动器不会自行拉起被明确停止的后端。关闭 Web 启动器会释放监听并删除该入口的授权记录；凭证过期或被撤销时停止重试，需重新打开认证链接。本实现仅覆盖单用户本机接入，不覆盖公网部署、TLS 或多用户登录。

恢复复用原前端客户端及领域 API，重新发出 `ready`，让现有领域服务重新查询状态、恢复订阅；编辑器不因连接恢复而刷新页面。断线时未完成请求立即失败，重连不自动重发任何旧业务请求，包括写文件或提交任务。后端进程中已丢失的终端、浏览器宿主资源和正在执行的操作不能被当作仍然存在；本次不提供跨进程重启的消息重放或执行续跑保证。

## 桌面浏览器与任务归属

桌面命令 `Browser: Open Browser` 创建可见页签；用户可以输入地址、前进、后退、刷新和停止加载。Main 页面布局跟随编辑器容器及窗口缩放，切换页签、打开对话框和关闭编辑器会调整可见性或释放页面。内部页面 ID 不显示为文件路径面包屑。

- `Ctrl+L`（macOS 为 `Command+L`）或网页中的 `F6` 返回地址栏；`Alt+F1` 打开无障碍帮助。
- Main 的页面创建事件让 Agent 新建页面也进入 Workbench 页签；Agent 关闭页面会同步关闭编辑器。
- [BrowserHost](../../crates/app-server/src/browser_host.rs) 在提交任务时记录 `(thread, turn) → connection`。重放已有提交不能更换宿主；浏览器工具通过任务执行上下文取得该连接。
- 创建、观察、输入和关闭的协议请求必须携带 `threadId`，浏览器宿主声明 `browser.version = 2`。Rust 同时核对连接和 Thread，Main 再核对页面 owner 和 Agent Session 的 Thread；同一窗口的其他 Thread 也不能观察、操作或关闭该页面。断线清理等待请求与目标归属，取消和超时沿既有反向协议传递。
- Web 发起的任务没有桌面浏览器宿主，不能借用另一个桌面窗口。工具目录的整体可用状态仍由在线宿主决定，但实际执行还会检查任务宿主。
- 自动化、队列和未绑定桌面连接的任务不会隐式继承浏览器权限；子任务的宿主继承尚未提供。

Rust 负责批准和任务归属，Renderer 处理反向请求，Main 保持页面、导航、Session 和显示的所有权。观察及元素操作经过窗口独立 MessagePort 交给应用共享的 Playwright 进程，再由 Thread Group 的 CDP 操作同一可见页面。产品协议只暴露浏览器领域操作。

Group 检查 Agent 页面归属或用户页面的指定 Thread 分享记录，显式页面 ID 不能扩大授权范围。Group 保留 Chromium 的 target ID，并用 `browserViewId` 关联 Ash 页面；主 frame 与 target 的对应关系不能被页面 ID 替换。多个 Group 借用同一页面调试器，释放 Group 只解绑自动化，不关闭页面。固定页面集合的 Group 不接受新建目标。

取消会阻止后续步骤，但已经发送给 Chromium 的单条命令无法强制抢占。Main 保持页面操作顺序，等待执行中的 Chromium 命令结束后才允许下一次操作。Playwright 进程退出会拒绝在途 IPC 并释放 Group；Main 页面仍可手动导航和关闭。

用户页面使用工作区持久 Session；Agent 页面按窗口和 Thread 使用内存 Session，同一 Thread 共享登录，其他 Thread 不共享。Renderer 重载重新接入 Main 的现存用户页面，不重建网页；后端连接退场时关闭 Agent 页面，包括重载导致连接退场的场景。应用重启恢复用户页签及工作区登录；保存的 Agent 页签只作为用户临时页面恢复，不恢复任务权限或 Agent 登录。

用户页面分享由 `browser/sharing/set` 进入 Rust，再请求对应连接的 Main 确认页面归属。授权只允许指定 Thread 使用同一连接的页面，不授予其他页面、窗口或网站权限。撤销先取消 Main 操作并释放 CDP 连接，再更新 Rust 记录；关闭页面释放后端授权记录。分享不持久化，任务仍需通过已有动作批准。

网站权限由 BrowserSessionPermissions 管理，按请求来源、嵌入页面来源及权限类别记录允许或拒绝。支持位置、通知、摄像头/麦克风、剪贴板和全屏；页面导航、关闭或 Renderer 连接退场取消未回答的请求，不把取消记成用户拒绝。重置清除该 Session 的记录。USB、HID、串口和蓝牙设备选择、证书信任仍未提供。

远程工作区从当前 Workspace 获取 SSH 主机，BrowserSessionRemote 在创建网页前配置 SOCKS5。Main 不改写 URL；Chromium 把域名传给代理，也把 loopback、网页子资源和 WebSocket 交给它。远程页面禁止未经代理的 WebRTC UDP。最后一个页面关闭时释放代理进程；代理失败时关闭该 Session 的现有连接，后续请求按保留的代理规则失败。本地 Session 使用原有分区，不受远程代理或远端登录影响。

### 能力边界

| 使用方式                                       | 当前能力                                                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Chrome、Edge 正常访问其他网页                  | 不受本方案影响                                                                                                        |
| 浏览器中打开 Ash Web                           | 已通过 Rust 认证入口接入                                                                                              |
| Ash 桌面内显示和操作网页                       | 已有可见页签、导航和布局                                                                                              |
| 桌面 Agent 观察及输入网页                      | 按连接和 Thread 路由，独立 Playwright 进程操作同一可见页面                                                            |
| 纯 Web 控制任意网站                            | 未提供浏览器宿主，不能跨站控制其他网页                                                                                |
| 登录与存储隔离                                 | 用户工作区登录持久化；Agent 登录只在对应窗口和 Thread 的内存 Session 内共享                                           |
| 下载、页面权限提示                             | Electron 选择保存位置，页面显示下载进度并可取消；网站权限按请求来源弹窗，决定保存在该 Session 内，可重置              |
| 浏览器页签跨应用重启恢复                       | 用户页签、URL、标题和工作区 Session 可恢复；Agent 页签不会恢复任务权限                                                |
| 同一页面在多个编辑器组中引用                   | 分组引用和关闭行为已有验证；同一 WebContentsView 只在当前宿主编辑器显示                                               |
| 页面分享与授权受众                             | 用户页面默认私有，可分享给指定 Thread；撤销、关闭页面或连接退场后取消访问                                             |
| 远程 Session 网络策略                          | SSH SOCKS5 代理覆盖域名解析、子资源、fetch、WebSocket 和 loopback；本地与远端存储分区分开，断线保留代理规则并关闭连接 |
| 任意脚本工具、延迟执行、网页对话框和文件选择器 | 尚未接入 Agent 产品协议                                                                                               |

浏览器能力与业务连接方式相互独立。保留或移除 Node 消息中转，都不会自动给普通 Web 页面增加跨站控制能力。

## 前端与 Node 的边界

以下是长期要求，不表示剩余 Node 实现已经删除。WebSocket 握手只建立连接，不会自动转移业务、文件存储或进程的所有权。

| 层次           | 长期职责                                                         | Node 边界                                                    |
| -------------- | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| TS 前端        | 界面、编辑器模型、工作副本、交互、领域服务与协议客户端           | 在浏览器环境运行，不依赖 Node API                            |
| Rust 后端      | 业务状态、文件读写与监听、进程、终端执行、Git、搜索和远程执行    | 对应领域拥有能力与资源；App Server 提供协议入口              |
| 桌面宿主       | 启动和连接取得、窗口生命周期、菜单、系统对话框、剪贴板和嵌入网页 | Electron 所需代码可继续使用其运行环境，不承担产品业务执行    |
| 构建与测试工具 | 编译、打包、代码生成和测试运行                                   | 可以使用 Node，与前端运行时分开                              |
| 扩展执行环境   | 执行扩展代码并维持扩展 API 契约                                  | 独立审计；前端去除 Node 不等于扩展不再需要 JavaScript 运行时 |

- 启动入口属于宿主，不是前端的例外。宿主保留能力按职责判断，不按“是否写在入口文件里”判断。
- 前端生产依赖图中的 `common/`、`browser/`、`electron-browser/` 代码及 Worker 不导入 Node 内置模块、`node/` 实现或 Electron Main；也不依赖 `process`、Node `Buffer`、`require`、`NodeJS.*` 或补齐这些全局的运行时包。
- preload 虽位于 `electron-browser/`，仍属于隔离的宿主入口。前端只消费明确、可序列化的宿主契约，不能借 preload 暴露通用文件、进程或任意 IPC 调用。
- 第三方依赖同样检查实际打包入口及传递依赖。TypeScript 使用 `NodeNext` 模块解析、测试在 Node 中执行，都不能据此判断前端需要 Node。
- 文本模型、未保存内容、撤销、主题应用和快捷键解析继续由 TS 拥有；迁移文件存储与执行不把这些对象搬到 Rust。Rust crate 主要隔离能力和依赖，不按 TS 文件逐一建 crate。
- WebSocket 使用浏览器 API；每个页面或窗口拥有独立连接与协议客户端，领域服务复用该客户端。认证、初始化、请求配对、事件、取消、关闭与恢复仍需完整协议契约。
- Electron 是否改为 Renderer 直连 WebSocket，是独立的连接实现工作。当前 Main 中转不是前端依赖 Node API 的理由，也不能把移除中转写成已完成。

The [Node dependency audit and verification record](../research/frontend-host.md)
lists the original dependencies, outstanding validation and the desktop host
comparisons. Recheck the relevant entry points when changing a transport.
