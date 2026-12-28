# Workbench 装配与文档贡献

See [products and hosts](architecture.md#products-and-hosts) for entry points.

Code IDE 提供代码工作台，Agent Window 通过[原生 Docs](../src/ash/sessions/contrib/docs/README.md) 编辑 DOCX。

## 装配与所有权

| 入口或服务                                  | 负责什么                                                       |
| ------------------------------------------- | -------------------------------------------------------------- |
| `code/common/application.ts` 与两端产品入口 | 固定产品标题与 Sessions 页面；入口向 Workbench 传入标题        |
| `workbench/workbench.common.main.ts`        | 装配代码、共享文档窗格及工作台工具                             |
| `editor.all.ts`                             | 装配客户端内置 Code 编辑贡献                                   |
| `workbench/contrib/documentEditor`          | 承载扩展提供的文档视图，接入工作副本、保存、协作与视图生命周期 |
| `DocumentEditorTextModelService`            | 按规范化资源地址共享一个模型及工作副本，最后一个视图关闭时释放 |

`DocumentEditorPane` 是 Workbench 的通用承载适配器，负责资源引用、保存、备份、取消和扩展停用。

Browser 与 Electron 各保留一个 Workbench 启动入口，只加载 Code。标题由产品入口提供，构建与启动没有模式注册表。两端产品入口在本地化完成后加载各自 Workbench 入口并直接调用启动函数；共同贡献由 `workbench.common.main.ts` 装配，不再经单项模式 loader。工作台不提供运行时模式切换服务、宿主切换回调或切换 IPC。通用代码编辑器排除已注册的结构化文档，文档编辑器按相同配置完成匹配与实例化。

共享文档编辑器按资源复用模型与工作副本。文档格式和转换由注册的编辑器提供。

## 旧窗口与存储迁移

| 旧数据                                                           | 当前处理                                                                            |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| profile 的 `settings.json` 中旧 `workbench.mode`                 | 不再注册或读取该配置，不改写用户 JSONC；其他配置继续生效                            |
| 旧 `ash-workbench-mode` URL 参数或 `ASH_WORKBENCH_MODE` 环境变量 | 不参与构建或启动；新生成的页面链接不携带模式参数                                    |
| `windowSession` 的旧 `modeId`                                    | 窗口状态 owner 读取原工作区，之后只保存窗口种类与工作区                             |
| Main v1 存储与浏览器的 `code` 命名空间                           | 存储服务按 scope 与 id 合并；冲突沿用当前值，旧值只补齐缺失键；原始数据留在迁移备份 |

存储身份只有 application、profile、workspace 作用域及各自 id，不再传递 `applicationId`。桌面端使用[分作用域 SQLite 存储](desktop-architecture.md)。浏览器将原始文档存为 `ash.storage.v1.<旧身份>.<作用域及 id>`，写入 `ash.storage.<作用域及 id>` 后清除旧键。备份只供检查，不参与后续恢复；中断的迁移可以重试。已有偏好与状态不被覆盖。旧 `configuration.json` 到 `settings.json` 的 profile 迁移仍由现有配置迁移负责，不再执行模式值转换。

Agent Window 使用原生 Docs 打开 DOCX。旧 Code 存储只在迁移时读取并归档。

## 窗口与状态

Workbench、独立编辑器窗口和 Code Sessions 使用共享应用身份及用户数据根。主窗口注册 `workbench/services/title/browser/titleService.ts` 的 `ITitleService`；`BrowserTitleService` 拥有共享 `WindowTitle` 和标题栏，通过 `getPart(container)` 返回同一窗口的标题栏。Electron 的标题栏创建入口位于 `services/title/electron-browser/titleService.ts`，继续使用现有窗口控件和系统菜单实现。

主窗口与辅助窗口的标题分别读取自己的 EditorPart 活动组，根据文件标签、未保存状态、工作区、配置和 ContextKey 更新。`window.title` 定义模板，`window.titleSeparator` 定义条件分隔符，配置由既有 profile/workspace `settings.json` 保存。`registerWindowTitleVariable` 注册变量名与 ContextKey 的映射；值变化即时更新所有窗口标题。

标题服务通过 `createAuxiliaryTitlebarPart` 创建并登记辅助标题栏，窗口关闭时释放标题监听并移除登记。辅助窗口布局预留标题栏和状态栏高度。环境属性通过 `updateProperties` 传播；调试会话暂停且应用失焦时，调试贡献设置红点前缀。Electron Main 读取桌面进程权限，并校验打包清单中的安装文件；构建流程在打包目录写入 `package.json.checksums`，覆盖 `dist/` 与 `resources/`。完整性结果由 `IIntegrityService` 返回，实际不一致时进入现有通知中心。开发运行没有发布校验清单，`isPure` 保持未定义。此检查用于发现安装文件变化，不代替操作系统签名；Rust App Server 的权限和安装状态独立于桌面应用。

2026-10-30 在 Windows x64、`a174f34dfd` 上完成窗口缩放布局的代码验收：平台 LayoutService 同步发布 resize，主窗口与 Sessions Grid 保留小数尺寸，辅助窗口先完成 hosted Part 布局再发布容器通知；紧凑模式、菜单焦点恢复和关闭释放均有生产调用与回归。布局、EditorPart、标题栏及 Sessions Preferences 的 6 个测试文件共 268 项通过，窗口控件策略另通过 6 项；日志在 `.build/todo-code-audit-layout-preferences.log` 与 `.build/todo-code-audit-workflows.log`。原 macOS 的 268 项单测、2 项原生回归和 3 个真实窗口场景记录仍保留于 `.build/ash-playwright-mcp/titlebar-resize/foundation-fix/validation.json`，含 Agents 106 帧和 IDE 113 帧采样。本轮按源码与定向测试收口，未新增 Windows 100%／125%／150%／200% 的实机拖动矩阵证据。

Windows 标题栏按所属容器计算系统按钮保留区，显示或应用缩放变化后重新取样，普通拖拽期间保持边距稳定。主窗与辅助窗由 Electron Main 按 HWND 读取 `GetClientRect` 初值和 `WM_SIZE` 更新，渲染器按各窗口的缩放倍率换算并修正视口的 1 像素取整误差。150% 下最小 Electron 的视口曾比 Win32 客户区多 1 个物理像素，复现数据见 `.build/ash-playwright-mcp/windows-resize/attribution/`。

2026-11-06 在 Windows 11 23H2 x64（22631.6199）、Electron 44.4.5 上，用自托管 Ash 完成 100%、125%、150%、200% 显示缩放验收。IDE、Agents 及各自的辅助窗均完成四边四角拖拽、最大化还原和应用缩放 0、+1、−1。23,135 帧拖拽采样的标题栏和布局断言全部通过。辅助编辑器的紧凑模式、应用菜单与键盘焦点，以及会话弹窗的键盘置顶、返回主窗与输入焦点恢复均通过。场景、日志、截图、录像及 Playwright trace 见 `.build/ash-playwright-mcp/windows-resize/fix-20261106/validation.json`。

Agent Window 使用独立的 Sessions 页面。Electron Main 创建、复用和关闭一个 Agent Window。标题栏在同一个 Workbench 内切换 Chat 和 Code，页面贡献挂载到共享 Parts。Sessions 管理会话与页面状态。`sessions` 可以复用 `workbench` 能力，`workbench` 不反向导入 `sessions`。详情见 [Sessions 说明](../src/ash/sessions/README.md)。

## Document lifecycle

[Stanza](editor-architecture.md) owns synchronous text, transactions, history
and selection. Each view owns its cursor, composition, focus and layout.
[Workbench](../src/ash/workbench/contrib/documentEditor) provides resource
references, working copies, save, backup and conflict handling across hosts.
[Docs](../src/ash/sessions/contrib/docs/README.md) handles DOCX in Chat.
Code edits project Markdown in place. [Artifacts](artifacts.md) tracks
managed resources and their conversation bindings.

Switching Chat and Code changes visible parts and focus. It must preserve
unsaved drafts, running turns and editor references. Closing a dirty editor
still goes through save, discard or cancellation. A bound document edit checks
the resource, permission and revision. Replacements and appends share one
snapshot. An ambiguous anchor or stale revision requires a fresh read.

For extension-provided editors, [package admission](editor-extensions.md)
controls routing. Losing authorization freezes existing views and preserves
dirty content. Explicitly reopening with an eligible provider avoids changing
the schema of a live document. Validate that disabling, reopening and releasing
a provider leave other views intact. [Editor acceptance](design/editor-roadmap.md)
covers input, save, restart recovery and accessibility.

## 构建与验证

统一 Renderer 输出在 `.build/desktop/renderer/ash`，包含 Workbench 与 Code Sessions 入口。

验证覆盖文档类型匹配、共享模型与释放、保存冲突、旧配置忽略与存储迁移、浏览器富文档输入以及 Electron 实际文件打开和保存。
