# Sessions：布局、工作集与 Changes

Sessions 复用 Workbench 的 Part、编辑器和 ViewContainer 基座。[Library](../src/ash/sessions/contrib/library/README.md) 提供资源库入口和页面挂载位置。Assets、Artifacts、Chat 分别注册素材、作品和聊天页。各功能向 Sessions 布局服务提供容器 ID 和中央内容，窗口布局负责共享宿主的尺寸与显隐。BaseLayoutController 协调 Chat 和 Code 的工作集恢复，EditorParts 提供可用组，EditorService 通过 findGroup 选择打开目标，DesktopMainEditorPart 持有共享的 DesktopAuxiliaryBarPart。窗口始终保留 SessionsPart，用于 Agent 对话和会话分屏。

共享模块的归属和依赖方向见 [LAYERS.md](../src/ash/sessions/LAYERS.md)，会话服务契约见 [SESSIONS.md](../src/ash/sessions/SESSIONS.md)，布局见 [LAYOUT.md](../src/ash/sessions/LAYOUT.md)，会话工作集和入口存储见 [EDITOR_WORKING_SETS.md](../src/ash/sessions/EDITOR_WORKING_SETS.md)。

## 职责与目录

| 负责方         | 文件                                                                                                                                                                             | 契约                                                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 窗口装配       | [workbench.ts](../src/ash/sessions/browser/workbench.ts)                                                                                                                         | 创建服务、保留 Parts，管理窗口生命周期                                                                                                                                               |
| 桌面布局       | [desktopWorkbench.ts](../src/ash/sessions/browser/desktopWorkbench.ts)                                                                                                           | 拥有窗口 Grid、Part 位置、显隐映射、尺寸和存储                                                                                                                                       |
| 窗口内容       | [agentWindowService.ts](../src/ash/sessions/contrib/agentWindow/browser/agentWindowService.ts)                                                                                   | 在当前窗口打开 Chat 或 Code，应用并恢复功能页面                                                                                                                                      |
| 工作集恢复     | [BaseLayoutController](../src/ash/sessions/contrib/layout/browser/baseSessionLayoutController.ts)                                                                                | Code 按会话和线程、Chat 按对话保存和恢复文档与面板显隐                                                                                                                               |
| 编辑器组与详情 | [EditorParts](../src/ash/sessions/browser/parts/editorParts.ts) 和 [DesktopMainEditorPart](../src/ash/sessions/browser/parts/desktopEditorPart.ts)                               | 保留编辑器组及几何，显示 Code 内容与 Files Details                                                                                                                                   |
| 对话区域       | [SessionsPart](../src/ash/workbench/browser/parts/sessions/sessionsPart.ts) 和 [SessionsGridContent](../src/ash/workbench/contrib/sessions/browser/parts/sessionsGridContent.ts) | Part 管理内容生命周期。SessionsGridContent 管理保留的会话视图，使用 Workbench SessionGridLayout 管理分屏几何。                                                                       |
| Editor layout  | [MainEditorPart](../src/ash/sessions/browser/parts/editorPart.ts)                                                                                                                | The editor starts with one group for pages, artifacts and documents. Code supports user-created splits. The desktop editor docks one shared auxiliary bar inside its content bounds. |
| 底部工具       | [Workbench PanelPart](../src/ash/workbench/browser/parts/panel/panelPart.ts)                                                                                                     | 使用共享 PanelPart 和工具 ViewContainer                                                                                                                                              |
| 左侧区域       | [Sessions SidebarPart](../src/ash/sessions/browser/parts/sidebarPart.ts)                                                                                                         | 使用共享 SidebarPart，挂载会话、团队、Artifacts 的 ViewContainer                                                                                                                     |
| 会话身份       | [sessionsService.ts](../src/ash/workbench/contrib/sessions/browser/sessionsService.ts)                                                                                           | 窗口唯一的活动会话、可见排列和导航历史                                                                                                                                               |

组件和样式跟随各自的所属模块。模式页面放在 contrib，由 EditorInput / EditorPane 或 ViewPane 注册内容并挂入已有的窗口 Part。Workbench 和更低层不依赖 Sessions。

## 中间区域与模式

| 模式           | 左侧                  | 中间                              | 右侧                            |
| -------------- | --------------------- | --------------------------------- | ------------------------------- |
| Chat           | 会话 ViewContainer    | SessionsPart                      | 按该模式的显隐偏好              |
| Code           | 会话 ViewContainer    | SessionsPart 与文档 EditorPart    | Files / Changes，按活动文档选择 |
| Collaboration  | 团队 ViewContainer    | SessionsPart                      | 按该模式的显隐偏好              |
| Library        | Chat 侧栏             | LibraryView (Custom View Grid)    | 默认收起                        |
| Artifacts 作品 | 会话，按需打开 Layers | 当前活动作品标签对应的 EditorPane | 按类型切换属性 ViewContainer    |
| Projects       | Chat 侧栏             | ProjectsView / ProjectsEditor     | 默认收起                        |

Sidebar 在每种桌面模式中都可用。用户显隐偏好按入口保存。Code 的 Panel 在其他模式不可用，回到 Code 恢复原显隐及工具视图。聚焦 Code 内的对话不改变模式；激活已打开的产品标签时恢复其对应的入口布局。

## 状态与生命周期

窗口布局负责 Part 宽度、Grid 和实际尺寸。`SessionGridLayout` 管理会话分屏。文档编辑组使用 Workbench 编辑组能力。模式切换保留这些实例。

会话工作集只保存和恢复文档编辑组，产品页面编辑组排除在外且保持存活。隐藏编辑内容、收起整个 Code 侧面区域和切换模式都保留普通标签与未保存文档。实际关闭、文件替换和窗口退出继续检查保存、放弃或取消。

`LibraryView` 在首次选中标签时挂载对应页面，切换标签后保留页面实例。页面各自管理搜索、筛选、预览和焦点。`ArtifactEditor` 为单个作品创建 `ArtifactWorkspaceHost`。宿主持有工作区实例，各编辑器服务管理文档和工作副本。

窗口布局按顺序完成 Grid、Parts 和内部内容，再通知容器布局完成。隐藏区域保留 Grid 缓存尺寸。窗口关闭等待布局切换、会话工作集和草稿保存结束，再释放 Parts 和存储。

## 共享契约与调用链

| common 文件                       | 底层契约与生产调用链                                                                                                                          | 状态 owner                                                           |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `sessionCommands.ts`              | Files 命令和 Add Tab 菜单共用公开命令标识                                                                                                     | 命令注册表                                                           |
| `sessionLinks.ts`                 | GitHubService 合并发现和保存的 PR；比较键与原始打开 URL 分开                                                                                  | GitHubService                                                        |
| `categories.ts`                   | ICommandAction.category → 命令注册 → Command Palette 的中文标题与英文搜索别名                                                                 | 命令注册表                                                           |
| `dockedEditorInput.ts`            | Files/Changes 输入 → ExcludeFromEditorLimit → EditorGroupModel 与 GroupView 共用替换选择                                                      | EditorGroupModel；内容资源由 pane 释放                               |
| `sessionApplication.ts`           | Session 领域描述 → App Server 目录 adapter → Chat History 应用标签                                                                            | Session 目录来源；当前表示服务目录的 Ash 应用                        |
| `workspaceSelection.ts`           | 选择来源/历史状态快照 → 可取消的 WorkspaceSelection Quick Pick → 草稿执行目标                                                                 | 单个 picker 生命周期；历史仍由 IWorkspacesService 拥有               |
| `agentHostSessionsProvider.ts`    | 连接状态领域契约 → AppServerSessionsProvider → SessionsManagementService 的 loading/error/reload                                              | App Server 连接与 Provider                                           |
| `agentHostSessionWorkspace.ts`    | 本地/SSH/Provider 目标与 hydrated Thread directory → workspace 领域快照和无歧义缓存键                                                         | Session/Thread 后端目录事实                                          |
| `devContainerAgentHostService.ts` | Sessions 命令 → 可取消领域 service → 生成 RPC adapter → profile Provider → Docker/Dev Container CLI → managed gateway → 容器内共享 App Server | Docker 拥有容器；Provider 拥有启动策略；核心拥有授权、路由及连接释放 |
| `sizes.ts`                        | 浮动面板间距 → 现有 layoutPolicy                                                                                                              | 单个实际尺寸常量                                                     |
| `welcome.ts`                      | durable 目录 → profile welcome-complete 标记 → empty view；草稿不标记完成                                                                     | 既有 profile storage                                                 |
| `sessionsTelemetry.ts`            | 返回 Workbench 的实际操作 → host telemetry policy → 分类事件                                                                                  | 原有 ITelemetryService；不启用新的采集目的地                         |
| `contextkeys.ts`                  | 导航历史菜单条件                                                                                                                              | Sessions 服务；保留原实现                                            |
| `layoutConstants.ts`              | Part 标识与侧栏尺寸                                                                                                                           | 既有布局；保留原实现                                                 |
| `theme.ts`                        | Sessions 专属颜色注册                                                                                                                         | 主题服务；保留原实现                                                 |

### Session status in the sidebar

In Chat and Code, each conversation's status dot sits to the left of its title. The dot follows the title's indentation and stays visible when More appears. A collapsed parent conversation shows its branch summary in the same position. Project Recents uses the same status icons.

The parent title opens the conversation. The adjacent chevron toggles its children without changing the active conversation. The [sidebar guide](https://github.com/chogng/ash-docs/blob/main/docs/agents/sessions.md#展开或收起子会话) shows both actions in Chat and Code.

Collapsed projects, sections and custom groups show their summary at the right edge. On hover or keyboard focus, the toolbar covers that dot without moving the heading. The accessible status remains available. See the [Chat and Code screenshots](../.components/sessions-list-status.md#conversation-rows).

A hollow dot means idle. A gray dot pulses during work unless motion is reduced. An accent dot marks a reply or review to check. Warning and error colors distinguish requests for input from failures. Files, pull requests and scheduled messages keep their own indicators.

**Group and sort → Group by → Status** arranges conversations under Needs Attention, Working, Ready and Idle. Each mode remembers its [grouping choice](../src/ash/sessions/SESSIONS_LIST.md#sidebar-grouping).

Collapsed sections, groups, projects and conversation branches use a separate [status priority](../src/ash/sessions/SESSIONS_LIST.md#collapsed-status-priority). For example, a project with one running task and one unread reply shows the unread dot. Reading the reply reveals the working dot if the task is still running. An idle project has no summary dot. Expanding a project shows individual conversation states and stops computing the project summary.

Selecting a project row toggles its conversations. The project icon becomes an arrow on hover. Open project details from **Projects** or a project result in **Global Search**.

[SessionsGridContent](../src/ash/workbench/contrib/sessions/browser/parts/sessionsGridContent.ts) records which thread the focused window displays. Reading a reply updates the sidebar even when system notifications are off. [SessionsWindowNotifier](../src/ash/sessions/contrib/sessions/browser/sessionsWindowNotifier.ts) opens the corresponding conversation when a notification is clicked. Scheduled tasks follow their [own notification preference](../crates/docs/automation.md).

### 项目、工作目录与 Artifact

Chat 和 Code 分开管理项目和会话。会话按创建时的模式归类，分支跟随原会话。侧栏、搜索、历史和归档只显示当前模式的内容。项目可以没有文件夹，也可以引用多个文件夹。取消置顶只隐藏侧栏里的项目行，成员会话按当前模式的分组规则显示，项目归属不变。

模式随会话 ID 保存在本机个人配置中，独立于目录和访问权限。旧版桌面会话优先沿用已有项目的模式。没有唯一项目归属和创建模式记录时，沿用会话的记忆命名空间，个人会话归 Chat，工作区会话归 Code。

在「项目」页置顶项目后，侧栏会显示该项目。取消置顶后，项目仍保留在「项目」页，其中的会话按当前分组方式显示。单独置顶的会话继续显示在「置顶」中。

未加入项目的本地会话可从侧栏或标题栏选择「添加到项目」，再选择当前模式的已有项目或「新建项目」。新建时可在 Chat 中选择「使用文件夹」，在 Code 中选择「添加文件夹」。更改项目时会切换到新项目的主文件夹，从项目中移除后会恢复会话自己的文件夹。

项目中的会话可以单独设置、更改或移除工作目录。移除目录保留项目归属、分组和聊天历史。远程宿主按 Provider 声明的能力提供操作。

桌面端在没有指定工作目录时，为本地会话新建独立文件夹并自动信任该文件夹。父目录和已有文件夹仍按原有权限处理。

工作目录绑定属于整个 Session，切换会影响其下所有聊天和版本。从根聊天发起操作，任一成员运行、排队或等待审批时不可切换。目录选择和确认结束后重新检查目标及活动状态。手动选择的目录沿用现有信任和授权流程，App Server 在写入时检查队列、文件历史和执行状态。

Chat 输入栏显示当前执行目录。时间线依据相邻 Turn 保存的目录和当前绑定显示变化，同一轮结束后多次切换只显示最终选择。历史回复中的相对文件链接按原 Turn 的目录解析。切换不会把历史消息写回模型，也不会将旧目录的授权转给新目录。

切换工作目录保留作品和原始文件链接。独立作品或已保存的关联文件无需额外确认。若原目录有未保存的更改、后台命令仍在运行，或命令状态无法确认，切换前会提示。桌面端 Code 可将工作目录关联到 Artifacts，或按需另存独立副本。Chat 的项目卡片打开实际目录，再交给 Code 的环境和 Tasks 运行。目录引用、预览和历史版本的区别见 [Artifact 的存储与工作区](artifacts.md)。

### 环境选择器

2026-11-05 在 Windows 11 23H2 x64 上，以 `308f54241b` 启动新的 Ash Desktop 进程和隔离 profile。首次打开 Code 草稿的 Run on 菜单时，从自动化发起点击到检测到菜单项为 283 ms，两条 WSL 条目分别在 289 ms 和 294 ms 可见，合成的已保存 SSH 条目在 550 ms 可见。Ash 显示的 `AshBuild` 和 `AshPsecX64` 与 `wsl.exe --list --verbose` 的 WSL2 清单一致。日志位于 `.build/todo-local-acceptance-20261105/environment-picker-second.log`。

同一主机使用当前 checkout 构建的 Linux Remote runtime 和仓库固定的搜索工具，在独立 profile 通过首次连接。Code 草稿从 Run on 选择 `AshBuild`，为合成目录确认 Trust and Open，随后草稿切换到 `AshBuild` provider。日志位于 `.build/todo-local-acceptance-20261105/wsl-remote-first-connect-approved.log`。

2026-11-06 在 Windows 11 23H2 x64、`bd00f5e926` 和 `AshBuild` WSL2（Ubuntu 24.04.5、Bubblewrap 0.9.0）上验证了变量注入。使用预先授权的合成目录、独立后端 profile 和 WSL 回环模拟模型，从 Code 的 New Environment 保存单行与多行变量。真实 Linux `shell-command` 进程在网络拒绝的沙箱内返回两项原值，同一发行版的另一条会话返回两项均未设置。三步通过，测试后停止独立 daemon 并移除远端临时目录。

允许入站的尝试在进程启动前被 Bubblewrap 拒绝。Windows 本地对照 smoke 在选择项目时超时。通过日志和两组命令输出位于 `.build/todo-local-acceptance-20261106/` 的 `wsl-environment-acceptance.log`、`configured-wsl.json` 和 `plain-wsl.json`，首败日志同目录保留。

## Docker Provider

新增 `extensions/dev-containers` 独立 Rust executable，使用现有 Rust SDK、
Host RPC v1 与 `sessionRuntime.v1` typed DataChannel。App Server 不链接其实现。
`session/runtime/invoke` 和 `/cancel` 由 Rust 定义并生成；`sessionRuntimes:1`
用于协商。Renderer 的领域 service 不导入生成传输类型，Main 不运行 Docker。

领域模型在 `src/ash/platform/agentHost/common/agent.ts`，服务契约在
`src/ash/platform/agentHost/common/agentService.ts`，转换在
`browser/appServerAgentService.ts`，线上连接仍由 `browser/appServerProtocolClient.ts`
唯一拥有。Rust 源契约在 `crates/protocol/src/session/runtime.rs` 和
`crates/app-server-protocol/src/protocol/session.rs`；生成类型、method map 和运行时
decoder 位于 `.build/protocol/typescript/`，由既有生成器产生。
`crates/app-server/src/session_runtime_provider.rs` 管理 profile 授权、activation 和准入记录，
Docker 操作在 `extensions/dev-containers/src/`。没有旧 Docker Host 需要迁移或保留。
Main 使用原有共享后端 starter/relay，未增加每窗口后台进程或 Docker 调用。
App 按命令激活 Provider；TUI 可读取 Provider 执行目标，但未增加独立容器选择 UI。
Provider 缺失时 probe 返回不可用，操作失败，不创建本地执行替代目标。
配置、布局和 dirty editor 仍由前端原 owner 处理；SessionDirectory 保留原始文件 authority，
切换 Session 不重定向已打开文档的写入。取消以 operation ID 发往同一 connection generation；
窗口关闭、取消和停用均释放属于该连接或 activation 的进程树。

创建先由 Provider 运行官方 CLI 的 `up`，确认容器内 `ash-remote-server` 可用，
完成真实 initialize 握手和 Session 目录读取后再发布规范化目标。网关只启动已准入的 Provider executable，沿既有 App Server
协议转发。Session/Thread 目录、终端、文件、资源 handle 和 Git 保留该执行 authority。
窗口断开释放 stdio 进程树；容器保留以供其他客户端使用。显式 Stop/Remove
结束旧连接；Stop 保留同一记录中的来源授权，重开 profile 后仍能从后端清单选择 Remove。Remove 撤销记录，删除带当前 workspace label 的容器，保留 volumes。
启停策略变更退休旧 activation/route generation，不重放旧调用。

实际使用要求主机安装 Docker 与官方 Dev Container CLI，发行包带有授权的 Remote runtime catalog，或镜像已经提供兼容的 Ash Remote runtime。Provider 不把宿主 Windows executable 复制到 Linux 容器。
若镜像未提供 Ash runtime，Provider 从产品授权的 Remote catalog 自动选择、校验并安装匹配架构与 libc 的包；复用共享下载 helper、安装脚本与 receipt 校验。真实容器启动、执行及重连的待验收项见[Sessions TODO](../TODO.md#sessions--todo)。
详细使用及验证说明见 [Docker Provider](../extensions/dev-containers/README.md)。

## 职责与调用链

| 用户入口                           | 当前调用链与唯一 owner                                                                                          | 对齐问题                                                                 |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 点击 Add Tab 中的 Files 或 Changes | Files 和 Changes 注册命令与菜单，使用当前入口队列打开标签                                                       | Files 和 Changes 共用编辑组，详情视图随活动标签切换                      |
| 切换文件或比较标签                 | `IEditorService` 和 `EditorGroup` 管理活动输入，`DesktopDetailPanelCoordinator` 选择对应的视图容器              | Files、Changes 和作品属性复用同一个 `DesktopAuxiliaryBarPart`            |
| 在 Files 树中打开文件              | Sessions Files contribution → `SessionsExplorerView` → Workbench `ExplorerView` → `IEditorService`              | Files 目录路径集合一致；此结论不代表整个 Explorer API 已审计             |
| 切换会话                           | SessionsService 更新选择，WorkspaceFolderManagementContribution 投影目录，BaseLayoutController 恢复编辑器工作集 | EditorParts 恢复活动组及工具几何，保留页面组和未保存文件                 |
| 拖动 Details 分隔线、隐藏编辑器    | `DockedAuxiliaryBarController` 管理停靠尺寸和编辑器边距，`FloatingAuxiliaryBarController` 管理浮动位置和尺寸    | 浮动面板覆盖编辑器内容，停靠面板为编辑器预留空间                         |
| Changes 展示和提交                 | `SessionChangesEditor` → 共享 Chat 服务的 Turn ledger                                                           | 保留 Ash 后端账本语义；PR checks、同步和创建 PR 已接入，边界见下方功能表 |

`registerAddTabActions` 的回调契约保留 Ash 既有命令 ID 和窗口生命周期，不伪造上游 `Action2` 类或宣称公开 API 已完全一致；后续 API 对齐须独立核对使用方和生命周期。

## Files 与 Changes

路径相对 `contrib/`。目录保持按组件分组。

| 文件                                                                           | 唯一职责与本地调用方                                                                                | 处理结果                                                             |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `files/browser/files.contribution.ts`                                          | 装配 Sessions 视图目录，注册聚焦、折叠及远程下载动作；main entry 加载，文件下载使用共享 FileService | 保留；容器标识沿用已有公开入口，与上游归属一致                       |
| `files/browser/filesView.ts`                                                   | 适配共享 Explorer 视图的标题动作、空文件夹提示；Files contribution 创建视图                         | 保留；文件树和资源打开继续由 Workbench Explorer / EditorService 负责 |
| `files/browser/media/filesView.css`                                            | Files 本地 DOM 和空视图布局、token 样式                                                             | 保留；不增加全局布局或复制上游样式                                   |
| `workbench/contrib/sessions/common/changes.ts`                                 | Changes 命令标识和回合统计                                                                          | 供编辑器和会话命令共用                                               |
| `changes/browser/changes.contribution.ts`                                      | 加载 Changes 共享实现和窗口命令                                                                     | 由 Sessions 入口加载                                                 |
| `workbench/contrib/sessionChanges/browser/sessionChanges.contribution.ts`      | 注册服务、编辑器、编辑器命令和无障碍提供者                                                          | 由 Sessions 的 Changes 入口加载                                      |
| `workbench/contrib/sessionChanges/browser/sessionChangesEditor.ts`             | 输入所指会话的比较编辑器、子 pane、AbortController、视图状态与显隐生命周期                          | 保留；已具备隐藏失效及重新显示刷新行为，测试继续覆盖                 |
| `workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.ts`        | 编辑器资源身份、展示元数据、能力及序列化；标签协调器创建，EditorService 持有                        | 保留；不缓存账本或持有第二套会话选择状态                             |
| `workbench/contrib/sessionChanges/browser/sessionsChangesAccessibilityHelp.ts` | 提供编辑器的 Help 和 Accessible View                                                                | 从活动编辑器读取内容并恢复焦点                                       |
| `workbench/contrib/sessionChanges/browser/media/sessionChangesEditor.css`      | Changes 比较宿主的尺寸及溢出边界                                                                    | 保留                                                                 |

账本和提交操作通过 `workbench/services/chat/common/chatService.ts` 的领域契约执行。Agent Window 和 IDE 共用 `workbench/contrib/sessions/browser/turnMultiDiffSource.ts` 读取和校验回合变更，通过同一个 `changesMultiDiffSource.contribution.ts` 注册比较源。

### 已接通的 Changes 能力

Turn 内容、修订和提交状态继续由 ChatService 与后端账本拥有。以下入口已走生产调用链，UI 状态不改写账本证据：

| 用户入口                      | 唯一 owner 与当前行为                                                                                                                                                                                                                          |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turn 筛选、List / Tree        | Changes 编辑器选择比较范围，复用 Multi Diff 文件列表。工具栏控制列表显隐，配置文件保存位置和分组偏好。                                                                                                                                         |
| 逐文件审阅                    | 标记绑定 Session、Thread、ChangeSet、文件和具体 revision；保存在当前工作区，修订变化不会继承标记，也不改变提交条件。                                                                                                                           |
| Sync / Publish / working tree | Git 命令绑定会话目录下的确切仓库；pull 后重新核对 branch / remote，失败或切换会话阻止后续 push。Git 提供方返回真实 upstream 和未提交计数，命令边界验证非负安全整数；旧提供方缺失的计数不显示为 0。                                             |
| CI checks                     | 可取消地读取关联开放 PR 当前 head 的全部分页 checks 和 commit statuses，以及纯文本输出和分页注释；GitHub Actions 作业可下载日志、显式重新运行，失败检查可请求当前对话的 Agent 修复。账号／会话改变或隐藏后退休旧请求；不确定提交禁止直接重试。 |
| 直接创建 PR                   | 准备与写入分离；提交前重核 local head、remote、账号和工作目录。创建后附加到发起会话，附加 / 自动合并失败仅作为已创建结果的警告；不同 published head 不启用自动合并。                                                                           |
| Agent 创建 PR                 | createPullRequestChatRequest 在准备上下文复核后向发起 Thread 提交用户显示的字段。空闲 Thread 使用 startTurn，活动 Turn 使用 queueTurn，沿用正常权限。档案状态检查和准备失败不会提交；无法确认写入结果时禁用同表单重试。                        |
| PR 表单偏好                   | profile UI state 仅保存 Draft、合并方式和主操作，不保存标题、正文、路径或账号。恢复时受当前仓库能力限制，未支持的合并方式及 Agent 入口不会恢复为有效操作。                                                                                     |
| Help / Accessible View        | 使用实际表单、树和状态内容，中英文覆盖新增控制。键盘支持树折叠、文件选择、表单焦点循环和取消后的焦点恢复。                                                                                                                                     |

ChangesViewService 在工作区内保存与文件修订绑定的审阅标记。Agent 请求成功只表示任务已提交，不表示 PR 已创建，也不提供后台合并策略。

共享 multi-diff 的来源替换会取消旧模型的就绪等待；等待捕获所属代次的取消信号，防止已经释放的模型让编辑器一直停在 pending。SessionChangesEditor 在加载子比较前提供视口，并传递宿主输入取消信号。Turn / commit 源、来源操作和内容标签仍在已确认的共享 Sessions core 中，服务 Code 和 Cowork。

CI 操作沿 `ChecksViewModel → IGitHubService → AppServerGitHubService → GitHubRequestProcessor → github.api.v2 Provider` 执行，GitHub HTTP 仅由独立扩展拥有。每次操作捕获账号、仓库、PR、head SHA 与 check ID；扩展重新读取 PR 和 check 身份。重新运行还确认 Actions job 的 `check_run_url`、仓库及 SHA，GitHub 决定该账号的 Actions 写权限。普通 commit statuses 和外部检查没有伪造的 Actions 操作。

Read annotations 展示纯文本输出及文件行号，沿现有 Changes Accessible View 读取。Download logs 仅在用户点击时取得 GitHub Actions 的一分钟下载能力链接；不保存到会话、Agent 上下文或持久存储，也不携带 Bearer 跟随跨域跳转。Ask agent to fix CI 显式把捕获的失败检查、head 和有界注释交给发起 Thread；先核对可写状态及 sequence，空闲时 startTurn、已有 Turn 时 queueTurn，沿用普通权限。读取检查不会提交消息；会话／账号变化或迟到读取不能转投其他对话。

## 契约边界与验证

2026-10-30 在 Windows x64、`a174f34dfd` 上按源码与定向测试收口已接通的提交／会话切换、Changes 审阅与 PR 表单行为。生产链捕获 Session／Thread、仓库和修订，拒绝退休作用域及 A-B-A 切换后的旧请求；表单晚到默认值不覆盖编辑，关闭表单后已派发提交只完成一次，回复丢失保留不确定状态而不重发。相关模型、提交、Changes、PR 和命令回归共 309 项通过，日志为 `.build/todo-code-audit-contracts.log`、`.build/todo-code-audit-workflows.log` 和 `.build/todo-code-audit-final-regressions.log`。验收修正了旧 Chat 标题测试未绑定窗口 Chat enablement、仍将新建入口视为单按钮的问题，并覆盖实际 split button 的新建草稿效果；没有修改产品行为。本轮没有新增上游实窗配对，持续合并及 request metadata 的后端缺口继续保留。

Ash 的 Session／Thread、稳定 EditorInput 与上游 session URI／provider changeset 模型不同；共享 multi-diff 来源和标签保留在 Sessions core，服务 Code 与 Cowork。没有对应 DOM 的 label 样式、没有消费者的 facade 和独立 Part 不创建外壳。持续合并策略仍需后端工作流契约，见 [Sessions TODO](../TODO.md#sessions--todo)。跨客户端审阅、provider changeset、隔离与反馈评论保留在[发展候选（未排期）](../TODO.md#发展候选未排期)，尚未实现，不要求按上游身份模型批量补 API。

扩展宿主注册在 `workbench/api/browser/extensionHost.contribution.ts`，按依赖就绪顺序装配。Sessions 使用窗口唯一 Plugin 实例及 disconnected API；AppTools 复用 Task／Terminal，入口装配 Task、Output 和 Marker registry，各窗口自行选择视图注册表。Sessions 加载标准 editor.all，避免 Diff breadcrumbs 缺少注册；窗口错误与 rejected promise 终止于日志服务，释放时恢复原处理器，防止错误重新抛出形成消息递归。

已有验证记录：Changes 定向单测 75 项（含 37 项架构检查），Changes／Sessions／viewpaneLayout 浏览器 31 项，错误处理与架构回归 54 项通过。真实 Electron 的部分提交、完整提交和返回原会话继续提交连续 3 次通过，核对独立 Turn 账本、文件内容与 Git 提交。Common 浏览器 4 项、Provider 单测 2 项／真实 SDK 进程 5 项、网关 11 项及 profile 准入 2 项通过；Docker／CLI 使用受控脚本，不能据此宣称真实容器验收通过。

2026-10-19 在 Windows 11 23H2 x64（22631.6199）、Node 24.21.0／pnpm 12.8.0，以 `01325b8c1ea3c2fb11c6e889dc72d79620a70fbb` 加本次测试 fixture 修正验证标准 unit runner。编译入口 `pnpm test:unit --run src/ash/sessions/test/browser/sessionsCommon.test.ts` 通过 6 项；修正菜单注册基线、Trace 命令装配和配置元数据断言后，复用新编译产物执行 `pnpm test:unit:no-compile --runGlob 'src/ash/sessions/**/test/**/*.test.js'`，76 个文件共 939 项通过，退出码 0。`node --test build/processes.test.ts` 的两个 Windows 清理回归通过、四个 Unix 专用用例跳过，未复现历史 CIM 超时；没有增加超时或绕过标准进程清理。日志与环境记录在 `.build/todo-windows-20261019/` 的 `sessions-common.log`、`editor-contribution-fixed.log`、`common-fixtures-fixed.log`、`sessions-all-fixed.log`、`processes.log` 和 `environment.json`。原直接 Mocha 203 项仅保留为历史范围，不再作为标准命令通过的依据。

布局回归入口为 [sessions-layout.spec.ts](../test/smoke/areas/sessions/sessions-layout.spec.ts)、[sessions-navigation.spec.ts](../test/smoke/areas/sessions/sessions-navigation.spec.ts) 和 Artifacts／Library／Code 场景，覆盖真实切换、DOM 实例、未保存文档、键盘帮助、resize 和 reload。历史结果不代表整个上游 API、两端配对场景或当前 HEAD 均已验收。
