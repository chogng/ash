---
name: vscode-architecture
description: 参照本地 VS Code 源码设计或审查 Ash TypeScript 功能架构。用于判断 Workbench 模块归属和运行环境，设计 Service 注册、注入和生命周期，以及确定目录、文件和公开契约。
---

# VS Code 架构设计

## 设计流程

1. 从 Ash 的真实入口追到执行位置。确认谁注册并创建对象、谁持有状态或 DOM、谁在窗口、编辑器、会话或组件关闭时释放资源。
2. 按职责归属和运行环境确定模块落位。先找调用方和已有的职责模块。修正反向依赖时，先核对允许依赖的模块能否承接这段逻辑。
3. 在 `../vscode/src/vs` 找同层、同运行环境的对应职责，沿注册、创建和调用链核对分工。对应职责沿用其目录层级和公开名称。Ash 专属功能借鉴最接近的分工，用本功能的术语命名。
4. 从生产入口验证注册、创建和调用。移动文件时更新静态和动态 import、注册入口、fixture 和相关测试引用。用 `rg` 查旧路径和旧符号，再运行类型检查和定向测试。

## `workbench/contrib` 与 `workbench/services`

沿生产调用链确认能力由谁拥有，并判断移除该功能后，Workbench 核心是否仍需要这份能力。依赖方向按 [源码组织指引](../../../.github/instructions/source-code-organization.instructions.md#workbench-organization) 核对。

- `workbench/contrib/<feature>` 承接功能的视图、命令、配置和功能自己的 Service。其他贡献需要它时，通过功能的公开契约接入。Ash 和 VS Code 的 Timeline 都由 `contrib/timeline` 管理，Local History 通过 `ITimelineService` 注册历史提供者。
- `workbench/services/<capability>` 承接核心编辑器、窗口或共享服务需要的 Workbench 能力。`IWorkingCopyService` 管理工作副本，Ash 的核心编辑器文件操作依赖它。核心只需要扩展点时，由核心或共享服务定义契约，功能实现留在 `contrib`。

## Service 与组件

从接口标识追到 DI 注册和生产调用方，核对哪一层创建、持有和释放资源。按实际管理的资源或能力命名，例如 `PdfWorkingCopyService` 管理 PDF 工作副本及备份。

- 状态或资源有独立于单个组件的生命周期，或多个入口必须共享同一份状态、操作顺序或开关规则时，由对应作用域的 Service 统一管理。随一次组件打开而创建、关闭后释放的渲染、表单草稿、校验和提交交互，留在该组件。
- `ProjectMaterialFileService` 保留窗口级协调入口。材料页和文件菜单通过它按同一 URI 协调下载、移动和删除。删除取消尚未写入的下载，并等已经交给文件系统的写入结束后再删除。材料卡片和菜单由组件负责。
- `ProjectDialogService` 只管理窗口内当前打开的弹窗、关闭释放和焦点恢复。`ChatProjectDialog` 和 `CodeProjectDialog` 各自管理表单及提交，`ProjectMaterialTextDialog` 管理材料文本编辑和预览。

## Service 注册与注入

从接口和标识追到注册入口、创建方和第一个生产消费者。注册和作用域约束见 [TypeScript Service 与依赖注入](../../../.github/instructions/typescript-services.instructions.md#dependency-injection)。

1. **定义契约。** Ash 的 `contrib/timeline/common/timeline.ts` 导出 `ITimelineService` 接口及同名 DI 标识。消费方通过这个契约访问能力。
2. **在所属入口注册。** `timeline.service.contribution.ts` 使用 `registerSingleton(ITimelineService, TimelineService, InstantiationType.Delayed)`，由 Timeline 的贡献入口加载。核心 Service 由 Workbench 的运行环境入口或启动装配绑定。例如 `workbench/browser/workbench.ts` 创建并持有 `BrowserWorkingCopyService`，再用 `registerInstance` 把该实例提供给容器。
3. **通过构造函数注入。** `LocalHistoryTimeline` 声明 `@ITimelineService timeline: ITimelineService`，由 `localHistory.contribution.ts` 中的 `IInstantiationService.createInstance(LocalHistoryTimeline)` 解析依赖。若构造函数还需要实例参数，放在注入参数前，由创建方传入。`workbench.ts` 创建 `EditorWorkingCopyFileOperations` 时传入备份跟踪器，其余服务由容器注入。
4. **核对运行环境和作用域。** 从目标启动入口确认注册实际加载，并通过生产创建路径验证注入。需要窗口、编辑器或会话级实例时，确认哪个对象拥有对应容器，以及关闭时在哪里释放。

## Learnings

### `workbench/contrib/<feature>/common` 的落位

- 只有本功能的浏览器代码使用的状态和辅助逻辑可以留在 `browser`。VS Code 和 Ash 的 `outline/browser/outlineViewState.ts` 都由各自的 `OutlinePane` 持有。
- 功能拥有的逻辑需要在 Worker 等环境执行时，检查其依赖是否满足 `common` 的运行环境约束。VS Code 的 `output/browser/outputLinkProvider.ts` 将 `output/common/outputLinkComputerMain.ts` 配置为链接检测的 Worker 入口。
- 跨功能调用沿 import 核对公开契约。VS Code 的 `searchEditor/browser/searchEditor.contribution.ts` 从 `search/common/search.ts` 读取 `searchConfigurationNode`。若消费方是 Workbench 核心或共享服务，沿调用链查找负责该契约的下层模块。

## 用名称表达边界

按功能归属、宿主、状态和生命周期划分文件。局部渲染、交互和辅助函数优先留在所属模块，即使有多个调用方。用 `Card`、`Catalog`、`Page`、`Dialog` 等界面名词单独建文件前，先确认它有独立的输入、行为或生命周期。

- Library 的 [libraryEditor.ts](../../../src/ash/sessions/contrib/library/browser/libraryEditor.ts) 管理标签切换和页面生命周期，[libraryActions.ts](../../../src/ash/sessions/contrib/library/browser/libraryActions.ts) 注册命令和菜单，[libraryWidgets.ts](../../../src/ash/sessions/contrib/library/browser/libraryWidgets.ts) 渲染工具栏和网格、列表共用的条目。
- 简单确认、输入和选择直接在操作流程中调用 `IDialogService` 或 `IQuickInputService`。[ArtifactVersionDialog](../../../src/ash/sessions/contrib/artifact/browser/artifactVersionDialog.ts) 自己管理版本选择、异步差异预览和恢复操作，可以独立成文件。
- `Part` 表达真实的 Part 宿主。用户要求复用现有 Part 时，沿调用链确认创建的是原类。左右位置由宿主传入，业务内容挂进各自的内容区。
- `Pane`、`Control`、`Viewer`、`Widget` 从相邻实现和实际契约选用。
- 借鉴 Chat 的宿主与内容分工时，各内容模块分别按自己的职责命名。专门承载虚拟行、选中和滚动的组件可参照 `TerminalTabList` 或 `MultiDiffEditorFileList`。
- `layout.ts`、`actions.ts` 等职责文件从实际内容判断。布局模块负责尺寸、位置或布局状态。动作模块负责命令、菜单或动作定义。工具栏文件负责组装和渲染操作控件。
- 同时检查目录、文件、公开符号和 CSS 归属。目录已提供功能上下文时，参照相邻实现决定文件是否还需要功能前缀。

## Editor 与 ViewPane

从注册入口确认谁创建并承载实例，再给具体类和文件命名。

- **`Editor`**。通过 `registerEditorPane` 或 `EditorPaneDescriptor` 注册、由 `EditorPart` 根据编辑器输入打开的具体编辑器，用 `<feature>Editor`。`EditorPane` 是基类。`projectsEditor.ts` 的 `ProjectsEditor` 接收 `ash-projects:` 输入，在项目列表和详情之间切换。隐藏编辑器标签页时也沿用 `Editor`。上游同类命名可参照 `SessionChangesEditor`、`TextFileEditor`。
- **`ViewPane`**。通过视图注册表挂进 `ViewContainer` 的具体窗格，可用 `<feature>ViewPane`。`CanvasLayersViewPane` 通过 `SessionsViewRegistry.registerStaticViews` 注册到 Layers 侧栏容器。对照到已有上游实现时沿用其具体命名，例如 `SCMViewPane` 或 `ExplorerView`。

## Action 文件

按动作直接作用的对象命名。按钮在标题栏、工具栏还是行菜单，不决定文件归属。两类文件按需建立。

- `<feature>ViewActions.ts` 放控制视图本身的动作，例如显示或聚焦视图、切换布局、筛选列表。VS Code 的 Changes 列表／树形切换放在 `changesViewActions.ts`。Projects 的显示／隐藏已归档项目只改变列表筛选，放在 `projectsViewActions.ts`。
- `<feature>Actions.ts` 放功能操作，例如创建、编辑或归档项目，以及打开变更文件、展开单文件 diff 或预览提交。归档项目改变项目状态，即使从侧栏触发也归 `projectsActions.ts`。创建命令若需要先打开视图以定位表单或恢复焦点，视图入口只转发，共享的创建流程留在功能动作模块。

## 注册入口

从生产启动文件追到实际的导入和注册调用，按注册范围命名。

- `<feature>.contribution.ts` 是整个功能的入口，负责注册视图容器、编辑器、服务、配置等，并接入动作模块和子入口。例如 `pdf.contribution.ts` 注册编辑器、配置和工作副本恢复，配置定义由 `pdfConfiguration.ts` 承载。
- 一组视图专属注册有独立的加载场景时，拆为 `<feature>View.contribution.ts`。例如不同宿主复用同一组标题栏控件和菜单，或视图 fixture 只需加载这组注册。跟随功能一同启动的简单视图注册留在功能入口。

本地 VS Code 的 Changes 入口位于 `../vscode/src/vs/sessions/contrib/changes/browser/`。

- `changes.contribution.ts` 注册 Changes 容器、View Pane、编辑器、服务和配置，并导入子入口 `changesView.contribution.ts`。
- `changesView.contribution.ts` 注册会话标题栏操作栏、变更集下拉框、列表／树形命令和空态菜单。`changesView.fixture.ts` 直接导入它来加载这些界面注册。
- Ash 的 [Changes 窗口入口](../../../src/ash/sessions/contrib/changes/browser/changes.contribution.ts) 加载窗口命令和 [Workbench 注册入口](../../../src/ash/workbench/contrib/sessionChanges/browser/sessionChanges.contribution.ts)。后者注册编辑器和服务。共享逻辑的归属见 [Sessions 分层](../../../src/ash/sessions/LAYERS.md#shared-sessions-code)。

## 公开标识

源码命名迁移与公开标识迁移分别判断。文件名和类名调整时，继续使用原有命令 ID、编辑器注册 ID、配置键及持久化键，除非任务本身要求迁移这些契约。

## 本地源码示例

以下路径相对于 `../vscode/src/vs`。

| 路径 | 核对的职责 |
| --- | --- |
| `workbench/contrib/chat/browser/widgetHosts/viewPane/chatViewPane.ts` | Chat 宿主创建并布局 Sessions 控件，决定显隐和左右位置。 |
| `workbench/contrib/chat/browser/widgetHosts/editor/chatEditor.ts` | Chat 的编辑器入口，注册名为 `ChatEditor`。 |
| `workbench/contrib/chat/browser/agentSessions/agentSessionsControl.ts` | Sessions 内容控件管理列表、交互和生命周期。 |
| `workbench/contrib/chat/browser/agentSessions/agentSessionsViewer.ts` | Sessions 的树列表渲染器、数据源和列表契约。 |
| `workbench/browser/parts/auxiliarybar/auxiliaryBarPart.ts` | 工作台辅助栏容器。目录为 `auxiliarybar`，文件为 `auxiliaryBarPart.ts`。 |
| `sessions/browser/parts/desktopAuxiliaryBarPart.ts` | 桌面编辑器旁的辅助栏沿用现有 Part，文件名表达宿主和职责。 |
| `workbench/browser/layout.ts` | 工作台布局和布局状态。 |
| `workbench/contrib/mediaPreview/browser/mediaPreview.contribution.ts` | 媒体预览功能的注册入口，同时注册配置和编辑器。 |
| `workbench/contrib/notebook/browser/services/notebookEditorService.ts` | 借用 Notebook 编辑器组件并跟踪编辑器实例。 |
| `workbench/services/workingCopy/common/workingCopyService.ts` | 注册和按资源查找工作副本，跟踪其脏状态和保存。 |
| `workbench/contrib/multiDiffEditor/browser/actions.ts` | Multi Diff 的命令定义，与编辑器和列表渲染分属不同文件。 |
| `workbench/contrib/multiDiffEditor/browser/multiDiffEditorFileList.ts` | 编辑器内的文件列表，名称指向内容和列表职责。 |

例如，审查一个编辑器里的两栏时，先确认两边是否真的实例化同一个 Part，再用 Chat 的宿主与 Sessions 内容分工判断导航、批注和布局的归属。
