# Frontend host audit and validation

Use the [frontend connection contract](../app-server/frontend.md) for the
current transport and service boundaries. The inventory below records the
migration and the limits of the verification runs.

## Node 退场盘点

2026-09-16 源码初查：已检查 `src` 的 Node 导入、全局使用、`node/` 目录以及主要装配和调用点；测试与生成物单独识别。以下是后续工作的入口，不是完整传递依赖审计，也没有删除代码。

| 处理范围               | 已定位入口                                                                                                                                                                                                                                                                                                        | 当前情况与下一步                                                                                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 公共环境探测           | [platform.ts](../../src/ash/base/common/platform.ts)                                                                                                                                                                                                                                                              | 仍探测 `globalThis.process`；核对宿主与测试调用方，把宿主环境读取留在宿主，前端消费浏览器信息或明确环境数据                                                                                                                                              |
| 远程连接与隧道         | [remoteCommand.ts](../../src/ash/platform/remote/electron-main/remoteCommand.ts)、[remoteAppServerProcessLauncher.ts](../../src/ash/platform/remote/electron-main/remoteAppServerProcessLauncher.ts)、[sshPortForwardingService.ts](../../src/ash/platform/remote/electron-main/sshPortForwardingService.ts)      | Desktop 数据连接通过本地共享 Rust 后端持有 SSH 子进程；Main 装配本地 daemon carrier，仍协调 runtime 探测、准备与 TCP 隧道。Rust [remote-connections](../../crates/remote-connections/README.md) 持有安装与连接管理能力；Agent 本地执行与历史迁移尚未完成 |
| 远程包校验与安装协调   | [packagedRemoteRuntimeCatalog.ts](../../src/ash/platform/remote/electron-main/packagedRemoteRuntimeCatalog.ts)、[remoteRuntimeInstaller.ts](../../src/ash/platform/remote/electron-main/remoteRuntimeInstaller.ts)                                                                                                | 仍有 Node 文件、哈希和环境依赖；区分已有 Rust 安装能力、构建产物选择与窗口进度展示，避免重复实现                                                                                                                                                         |
| OAuth 回调监听         | [oauthCallbackHost.ts](../../src/ash/platform/connectors/electron-main/oauthCallbackHost.ts)、[loopbackOAuthCallback.ts](../../src/ash/platform/connectors/electron-main/loopbackOAuthCallback.ts)                                                                                                                | Main 创建 HTTP 监听；核对本机与远端后端部署位置、回调地址、取消和超时后确定 Rust 接口，打开授权网页仍归宿主                                                                                                                                              |
| 配置、快捷键和主题文件 | [configurationService.ts](../../src/ash/workbench/services/configuration/browser/configurationService.ts)、[keybindingEditing.ts](../../src/ash/workbench/services/keybinding/common/keybindingEditing.ts)、[workbenchThemeService.ts](../../src/ash/workbench/services/themes/browser/workbenchThemeService.ts)  | TS 持有配置含义、主题应用和快捷键解析；读写、监听及版本冲突通过文件服务与文本模型契约处理，文件提供方拥有存储                                                                                                                                            |
| 工作区路径解析         | [workspaces.ts](../../src/ash/platform/workspaces/node/workspaces.ts)                                                                                                                                                                                                                                             | Node 执行 realpath、stat 和文件读取；区分启动目标解析与连接后的工作区能力，保持授权边界和工作区身份                                                                                                                                                      |
| profile 与宿主状态     | [localProfile.ts](../../src/ash/platform/profile/node/localProfile.ts)、[stateService.ts](../../src/ash/platform/state/node/stateService.ts)                                                                                                                                                                      | 包含文件复制与窗口状态落盘；按启动所需状态和产品数据分别核对，不整包迁入业务后端                                                                                                                                                                         |
| 连接启动与开发工具     | [childProcessJsonlTransport.ts](../../src/ash/platform/agentHost/node/childProcessJsonlTransport.ts)、[appServerDaemonLauncher.ts](../../src/ash/platform/app-server-daemon/electron-main/appServerDaemonLauncher.ts)、[developmentArtifacts.ts](../../src/ash/platform/environment/node/developmentArtifacts.ts) | 分别属于当前宿主连接、daemon 连接程序与开发产物定位；本地启动配置和开发重启由 `platform/app-server-daemon` 承接，Rust daemon 保持进程管理的唯一所有权                                                                                                    |
| Electron 平台能力      | [app.ts](../../src/ash/code/electron-main/app.ts)、[preload.cts](../../src/ash/base/parts/sandbox/electron-browser/preload.cts)、[browserViewMainService.ts](../../src/ash/platform/browserView/electron-main/browserViewMainService.ts)                                                                          | 保留明确宿主能力；继续压缩装配文件中的业务执行，不能把整个 Main 当作可删除的 Node 后端                                                                                                                                                                   |

当前主窗口配置为 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`；Renderer 编译配置没有主动加入 Node 全局类型。这些是已有隔离措施，不是传递依赖审计完成的证据。`VSBuffer` 当前基于 `Uint8Array`，不能因为名称包含 Buffer 就作为 Node 实现删除。

后续按以下顺序推进，每项完成后删除对应旧调用链，不保留双实现：

1. 核对前端生产依赖图与公共环境探测，补齐针对 Node 导入、全局及传递依赖的边界检查。
2. 优先核对远程命令、SSH 与隧道执行：列出 TS 调用方、Rust 能力、协议缺口、取消与资源释放，再做一次完整迁移。
3. 逐项处理 OAuth、文件存储及工作区 IO；配置数据先确认作用域、格式、冲突与通知契约。启动状态和 Electron 平台能力按宿主职责保留。
4. 每项同步生产装配、调用方、协议生成物、测试及打包依赖；实现和实际消费者都退出后才删除模块。

### 退场验收要求

- 检查前端入口及传递依赖，确认无 Node 模块、全局注入或 Node 补齐包；不能只靠文本搜索或 `tsconfig` 声明验收。
- 按实际改动运行受影响的前端检查、Rust 检查和正常构建；纯文档更新只检查文档。
- 用 Playwright 验证受影响的 Web、Electron UI 与真实 Electron 后端链路，以行为断言调试；覆盖多窗口隔离、关闭释放、取消、后端断线恢复，以及相关文件写入冲突。
- 扩展执行与打包的 JavaScript 运行时单独核对。不得把“前端无需 Node”报告为“整个产品已经移除 Node”。

Node 退场盘点尚未完成整体验收；下文按日期记录连接与浏览器基座的实施验证，不能据此宣称整个产品已移除 Node。

## 对照 VS Code

已核对本地 `../vscode`。采用其公开职责和命名，内部实现由 Ash 编写：

| VS Code 源码                                                                                               | Ash 对应边界                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `src/vs/server/node/remoteExtensionHostAgentServer.ts`                                                     | 运行时处理连接与认证，build 负责构建             |
| `src/vs/platform/browserView/electron-main/browserView.ts`                                                 | Main 管理真正的网页视图                          |
| `src/vs/platform/browserView/electron-main/browserViewGroup.ts`、`browserViewDebugger.ts`                  | Group 选择页面并借用页面调试器，不另建页面 owner |
| `src/vs/platform/browserView/node/playwrightService.ts`                                                    | 独立进程拥有 Playwright 连接和元素操作           |
| `src/vs/workbench/contrib/browserView/electron-browser/browserView.contribution.ts`                        | Workbench 注册可见浏览器功能                     |
| `src/vs/code/electron-utility/sharedProcess/sharedProcessMain.ts`                                          | 自动化执行与界面职责分开                         |
| `src/vs/base/parts/ipc/common/ipc.mp.ts`、`src/vs/platform/utilityProcess/electron-main/utilityProcess.ts` | MessagePort 双向 IPC 与应用拥有的独立进程        |

Ash 已接通 MessagePort、应用共享进程、Playwright、Group/CDP、Main 页面和 Workbench 模型这条链路。Rust App Server 仍拥有任务权限与反向协议，不能用 TypeScript 浏览器宿主替代它。

## 验证与尚未完成的验收

2026-10-05 浏览器基座验证：

| 检查                          | 结果与范围                                                                                                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rust                          | `ash-app-server` 的 12 项 browser 测试、`ash-app-server-protocol` 的 85 项库测试及 1 项编译 schema 一致性测试通过；协议重新生成成功，两个 owner 的 all-targets warnings 检查通过                    |
| TypeScript 与构建             | IPC、Main 页面及 Group、Session 权限与网络租约、编辑器模型和序列化共 51 项定向单测通过；随后新增 CDP 在途撤销回归，Group 文件的 25 项测试通过。生产 Main/Preload 与 Renderer 构建、严格协议检查通过 |
| Electron UI 与真实 App Server | UI 的 8 项、真实 App Server 的 7 项通过；覆盖页面操作、Thread 隔离、分享撤销、权限允许与拒绝、下载完成与取消、重载恢复及关闭释放。另单独验证分享对话框的撤销经 Renderer → Rust → Main 生效          |
| 远程网页网络                  | 真实 Chromium 经 SOCKS5 测试端点验证域名解析、子资源、fetch、WebSocket、loopback；代理断开后请求失败、无直连，关闭释放网络租约，本地页面与 Cookie 分区不受影响。SSH 进程参数和共享租约另由单测验证  |
| Web                           | 生产 Web 读文件与重载、授权边界及双桌面隔离通过，退出没有再报告 `App Server client disposed`。文件夹授权场景修正 Windows 盘符比较后单独重跑通过                                                     |
| 完整自动化类型检查            | `tsc -p test/automation/tsconfig.json` 通过；恢复结果通过 `.workbench.quickaccess` 与 `.workbench.editors` 访问，旧失败记录已失效                                                                   |

上述 Electron 场景使用真实页面、IPC、Group/CDP 和 Playwright 进程；Rust 任务路由另由测试验证。分享授予选定 Thread 的 Main 路径与 Rust 宿主确认分别验证，尚未运行外部模型选择会话并浏览网页的完整流程。下载测试模拟用户选择保存位置，文件写入、取消和关闭清理均实际执行。远程网络测试使用测试 SOCKS5 端点，没有连接外部 SSH 主机。浏览器功能的样式检查无错误。

对应场景：[桌面浏览器](../../test/smoke/areas/windows/browser-view.spec.ts)、[远程网页网络](../../test/smoke/areas/windows/browser-network.spec.ts)、[Web 连接](../../test/smoke/areas/windows/web-connection.spec.ts)。USB、HID、串口和蓝牙设备选择、证书信任仍不在已完成范围内。

2026-09-16 实施验证：

| 检查                     | 结果与范围                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Rust transport           | 10 项通过，覆盖认证、票据重放、Origin/Host、会话到期、连接关闭和背压                                        |
| Rust 浏览器归属          | 8 项通过；另有真实任务 RPC → runtime → 工具 → 宿主路由测试通过，覆盖两个桌面连接和无宿主 Web 连接           |
| Rust protocol            | 原有 49 项库测试、4 项生成器测试及新增 2 项 Web 契约测试通过                                                |
| Rust owner 检查          | transport、protocol、daemon、app-server 的 warnings 检查通过                                                |
| TypeScript               | Web API、协议校验器、Main 浏览器服务及编辑器状态测试通过；相关编译通过                                      |
| Playwright Web           | 编译产物读文件、刷新恢复、与 Electron 共用 PID/实例 ID，以及关闭 Electron 后继续读文件通过                  |
| Playwright 授权边界      | 已认证 Web 声明目录授权宿主能力被拒绝，读取未授权工作区失败                                                 |
| Playwright Web transport | 原始 JSON-RPC、关闭及非法二进制帧处理通过                                                                   |
| Playwright Electron      | 可见页签、导航历史、尺寸变化、切换、帮助对话框、释放通过；实际宿主 IPC 的创建、观察、输入和关闭通过         |
| managed 生命周期         | 编译后的集成测试直接运行通过；Cargo 运行时 Windows job 限制导致进程启动 Access denied，现有基线测试也受影响 |

任务路由测试使用测试模型和批准策略；真实 Electron 测试使用实际页面、IPC 与 CDP。两段分别验证，没有声称执行过外部模型驱动的整段 Agent 浏览过程。协议生成仍有已有 MSVC `.lib/.exp` 链接输出 warning。

### 补充验收

同日补充运行，以下结果均来自完成的命令：

| 场景               | 结果 | 证据                                                                                                          |
| ------------------ | ---- | ------------------------------------------------------------------------------------------------------------- |
| 生产 Web 重启恢复  | 通过 | 停止后端后监听关闭；旧 token 返回 401；同一页签打开新票据链接后重新读取工作区文件                             |
| Vite 开发入口      | 通过 | 真实 Chromium 经不同端口认证，读取文件、刷新、关闭开发服务后释放 Rust 监听                                    |
| 两个 Electron 窗口 | 通过 | 同 profile 下第二窗口创建页面，第一窗口访问该目标被拒绝；关闭第一窗口不影响第二窗口；重载第二窗口释放宿主页面 |
| 在途导航取消       | 通过 | 真实 HTTP 页面等待响应时取消，操作返回取消结果；随后关闭目标，页签和 Main 视图均释放                          |
| Rust 请求生命周期  | 通过 | app-server 的 9 项 browser 相关测试及 transport 的 10 项测试重新运行通过                                      |
| 编译与构建         | 通过 | automation TypeScript 检查、renderer 严格检查、Main/preload 和生产 Web 构建通过                               |

对应测试：[Web 生命周期](../../test/smoke/areas/windows/web-lifecycle.spec.ts)、[多客户端连接](../../test/smoke/areas/windows/web-connection.spec.ts)、[桌面浏览器](../../test/smoke/areas/windows/browser-view.spec.ts)。

验收发现并修复了同一页签打开新认证链接只改变 fragment、没有重新启动连接的问题。另修正 README 中遗留的 Vite HMR 消息中转说明。测试中补齐 Workbench 就绪等待及已经关闭的 Electron 实例清理。

随后补齐了无需页面操作的后端重启恢复：生产 Web 与 Vite 的真实 Chromium 测试停止再启动后端，确认原页面和同一个前端客户端重新读取工作区文件。底层测试覆盖授权跨后端重启恢复、工作区及 Origin 隔离、过期和撤销；前端测试覆盖重新初始化、不重放结果不明的写请求，以及释放和撤销后停止重试。

最终验证：两项 Playwright 场景通过，生产场景还验证关闭旧启动后，旧凭证在新启动的入口返回 401。transport 11 项、daemon 19 项、protocol 52 项库测试及 4 项生成器测试、Web API 10 项测试通过；上述 Rust owner 的 warning 检查及前端严格编译、生产构建通过。验收中发现新启动可能读取旧授权记录，已通过独立随机启动租约隔离修复。

外部模型驱动的多窗口 Agent 整段流程仍未执行，任务 RPC 路由与真实 Electron 页面操作分别验证。本次 Web 重连验收不等于该 Agent 场景也已完成。
