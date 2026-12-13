# 内置快照

屏幕快照的默认快捷键在各窗口间共享，macOS 为 ⌃⌘A，Windows 和 Linux 为 Ctrl+Alt+S。按下快捷键后拖动框选，按 Enter、在选择模式下双击选区或点击复制，结果就会写入系统剪贴板。按 Esc 取消时保留原剪贴板内容。支持窗口识别的平台还可以在同一界面中单击窗口选取可见区域。

`workbench.action.screenshot.capture` 可独立于 Chat、AI 和代码编辑器使用。IDE 和 Agents 窗口共用这条命令及其快捷键。`screenshot.globalShortcut` 控制在其他应用中能否使用该快捷键，桌面端默认开启。Agents 窗口在「通用」中显示该开关，IDE 在「快照」中显示。在「快捷键」中搜索「屏幕快照」可修改、移除或重置绑定。移除后停止全局注册，后台开关保持原值。

`browser/screenshotTool.contribution.ts` 注册命令和配置。Web 与 Electron 分别注册窗口级 `ScreenshotToolService` 和 `NativeScreenshotToolService`。编辑器的 `snapshot.code` 命令可把选中代码渲染为图片，不注册截图快捷键。

`screenshotTool` 对齐 VS Code 的截图模块、`IScreenshotToolImage` 图片结构与应用窗口取图结果。Ash 的 `IScreenshotToolService` 使用 `AbortSignal`，由 `capture()` 进入取屏流程，`edit()` 编辑已获取的图片，`show()` 打开独立工具。只有明确选择「加入聊天」才返回附件图片。独立截图在此时才查找草稿，Chat 发起的截图继承原草稿的取消信号。关闭 AI 后隐藏附件操作。

`screenshotAnnotation.ts` 持有冻结图片、选区、绘制和撤销历史，`screenshotSelection.ts` 处理图片坐标。支持矩形、箭头、画笔、文字、马赛克、撤销、复制、保存、置顶与加入聊天。

新请求在权限预查前取消旧请求，迟到的权限结果不能替换当前截图或打开 Setup。屏幕截图提供“重拍”；冻结的应用窗口图片和代码图片提供“重置标注”，清除标注并保留原图和选区。

`codeImage.ts` 渲染代码图片。冻结的应用窗口图片和代码图片直接在发起 Workbench 中挂载标注组件，不创建原生编辑窗口；复制、保存沿用 Clipboard、File Dialog 与 File Service。主题、NLS 和本地字体由客户端提供。

`platform/screenshot` 仅持有全桌面截图覆盖窗口与独立 Pin 窗口。原生协议不接受 Provider HTML、代码快照或外部 Renderer。`code/electron-browser/screenshot` 是固定的产品入口，挂载同一标注组件或只读贴图组件。

`services/imageEditor` 仅管理扩展编辑器与附件目标，通过现有 Webview 承载扩展 HTML。截图服务只借用其附件目标，不借用扩展呈现协议。`platform/imageResize` 负责图片解码、缩放和编码；Chat 保留自己的 2048 像素附件预算与内容哈希。

## 取像范围与权限

VS Code 的普通截图通过 `webContents.capturePage()` 获取自身窗口，应用窗口截图另走原生取像与 Chat Setup。Ash 保留的全桌面框选属于增强入口，不等同于上游的自身窗口截图。

| 输入               | 取像与权限入口                                                                                                                                                 | 标注输入                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Ash 全桌面框选     | `NativeScreenshotToolService` 在 macOS 预查权限；不足时调用 `ScreenCaptureSetupService`。Main 在采集与重拍时再次检查，返回 `ScreenCapturePermissionRequired`。 | 获得的桌面图片。             |
| 其他应用窗口       | `AppWindowScreenshotService` 返回 `permissionRequired`，截图服务协调权限引导。                                                                                 | 聊天入口交给编辑器。         |
| 代码图片或已有图片 | 不查询屏幕录制权限，也不采集桌面。                                                                                                                             | 代码快照渲染结果或传入图片。 |

Setup 服务每个 Workbench 窗口只打开一份界面，操作取消或窗口释放时关闭。新请求可以接替仍在等待 Native 返回的已取消请求；旧请求结束时不能清除新请求。设置跳转、返回复查、受限提示和显式重启共用 Ash Dialog、Button 与无障碍入口；权限状态始终重新读取 OS。授权后关闭 Setup，截图由用户重新发起。

macOS 通过 Core Graphics 读取窗口顺序并采集选定的窗口。Windows 和 Linux 通过 Native Renderer 的桌面流取像。手动选窗时才加载应用图标。Wayland 使用系统选择器，关闭后结束本次操作。草稿取消、单帧完成或失败后停止所有轨道，并清除首帧回调和超时计时器；取消后迟到的流立即停止。

全局快捷键在已授权时由 Main 采集桌面并打开框选界面。只有用户确认后才写入剪贴板。权限不足时回到原 Workbench 命令，由该窗口显示 Setup。标注组件只接收图片；外部扩展 HTML 由 Workbench 的共享 Webview 承载，不能请求原生 Pin 或系统权限操作。

桌面端的 Pin 将带标注的选区导出为独立置顶窗口。贴图可通过标题栏拖动、窗口边缘缩放，并提供复制、保存和关闭。Main 在 Renderer 就绪后移交窗口生命周期；下一次截图、草稿取消或发起窗口关闭不会释放贴图。贴图关闭或渲染进程退出时释放 IPC 和图片资源。Web 不显示 Pin。

## 候选功能

以下功能未排期。

| 功能 | 候选范围                                                               | 待确定事项                                               |
| ---- | ---------------------------------------------------------------------- | -------------------------------------------------------- |
| OCR  | 识别当前选区或已编辑图片中的文字，展示可选择、可复制的结果，保留原图。 | 识别引擎、语言支持、本地或在线处理方式。                 |
| 翻译 | 按用户选择的目标语言翻译截图文字；可复用 OCR 结果，展示原文与译文。    | 翻译服务、语言支持、调用成本，以及图片或文字的发送范围。 |

OCR 与翻译由用户显式触发。结果和在途请求绑定具体图片及操作；重新截图或关闭操作后取消旧请求，迟到结果不得覆盖新图片。
