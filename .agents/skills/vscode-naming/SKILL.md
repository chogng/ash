---
name: vscode-naming
description: 按本地 VS Code 源码的职责和调用链为 Ash 的 TypeScript 文件、目录、类和配套 CSS 命名。用于新建、重命名或审查注册入口、Service、编辑器、工作台 Part、内容控件、布局和动作的命名。
---

# VS Code 职责命名

## 判定职责

1. 从 Ash 的真实入口追到创建者和释放者。核对谁注册功能、谁拥有 DOM 和状态、谁决定容器位置、谁渲染内容。把当前文件的主要职责写成一句话。
2. 在仓库根目录旁的 `../vscode/src/vs` 查找相同职责。先找同层、同运行环境的模块，再读它的生产调用方。核对实际路径、文件名、公开类名和配套 CSS。多个候选都能解释名称时，用创建和调用关系决定。
3. 同一职责沿用对应的命名和文件层次。Ash 专属功能借鉴最接近的分工，用本功能的术语命名。目录已提供上下文时，按相邻实现判断文件是否还需要功能前缀。对照不到同职责的上游模块时，明确这是本地命名决定。

## 用名称表达边界

- `Part` 表达真实的 Part 宿主。用户要求复用现有 Part 时，沿调用链确认创建的是原类。左右位置由宿主传入，业务内容挂进各自的内容区。
- `Pane`、`Control`、`Viewer`、`Widget` 从相邻实现和实际契约选用。单独的内容文件应当有独立的输入、行为或生命周期。局部辅助类留在拥有它的模块里。
- 借鉴 Chat 的宿主与内容分工时，各内容模块分别按自己的职责命名。专门承载虚拟行、选中和滚动的组件可参照 `TerminalTabList` 或 `MultiDiffEditorFileList`。
- `layout.ts`、`actions.ts` 等职责文件从实际内容判断。布局模块负责尺寸、位置或布局状态。动作模块负责命令、菜单或动作定义。工具栏文件负责组装和渲染操作控件。
- 同时检查目录、文件、公开符号和 CSS owner。移动文件时更新静态和动态 import、注册入口、fixture 和相关测试引用。用 `rg` 查旧路径和旧符号，再运行类型检查与从真实入口触发的定向测试。

## Editor 与 ViewPane

从注册入口确认谁创建并承载实例，再给具体类和文件命名。

- **`Editor`**。通过 `registerEditorPane` 或 `EditorPaneDescriptor` 注册、由 `EditorPart` 根据编辑器输入打开的具体编辑器，用 `<feature>Editor`。`EditorPane` 是基类。`projectsEditor.ts` 的 `ProjectsEditor` 接收 `ash-projects:` 输入，展示项目详情或「未选择项目」空态。隐藏编辑器标签页时也沿用 `Editor`。上游同类命名可参照 `SessionChangesEditor`、`TextFileEditor`。
- **`ViewPane`**。通过视图注册表挂进 `ViewContainer` 的具体窗格，可用 `<feature>ViewPane`。`views/projectsViewPane.ts` 的 `ProjectsViewPane` 由 `SessionsViewRegistry.registerViews` 注册到 Projects 侧栏容器，负责项目列表、搜索和侧栏空态。对照到已有上游实现时沿用其具体命名，例如 `SCMViewPane` 或 `ExplorerView`。

## Action 文件

按动作直接作用的对象命名。按钮在标题栏、工具栏还是行菜单，不决定文件归属。两类文件按需建立。

- `<feature>ViewActions.ts` 放控制视图本身的动作，例如显示或聚焦视图、切换布局、筛选列表。Changes 的列表／树形切换放在 `changesViewActions.ts`。Projects 的显示／隐藏已归档项目只改变列表筛选，放在 `projectsViewActions.ts`。
- `<feature>Actions.ts` 放功能操作，例如创建、编辑或归档项目，以及打开变更文件、展开单文件 diff 或预览提交。归档项目改变项目状态，即使从侧栏触发也归 `projectsActions.ts`。创建命令若需要先打开视图以定位表单或恢复焦点，视图入口只转发，共享的创建流程留在功能动作模块。

## 注册入口

从生产启动文件追到实际的导入和注册调用，按注册范围命名。

- `<feature>.contribution.ts` 是整个功能的入口，负责注册视图容器、编辑器、服务、配置等，并接入动作模块和子入口。例如 `pdf.contribution.ts` 注册编辑器、配置和工作副本恢复，配置定义由 `pdfConfiguration.ts` 承载。
- 一组视图专属注册有独立的加载场景时，拆为 `<feature>View.contribution.ts`。例如不同宿主复用同一组标题栏控件和菜单，或视图 fixture 只需加载这组注册。跟随功能一同启动的简单视图注册留在功能入口。

本地 VS Code 的 Changes 入口位于 `../vscode/src/vs/sessions/contrib/changes/browser/`。

- `changes.contribution.ts` 注册 Changes 容器、View Pane、编辑器、服务和配置，并导入子入口 `changesView.contribution.ts`。
- `changesView.contribution.ts` 注册会话标题栏操作栏、变更集下拉框、列表／树形命令和空态菜单。`changesView.fixture.ts` 直接导入它来加载这些界面注册。
- Ash 的 `changes.contribution.ts` 集中注册容器、View Pane、编辑器和服务，并导入 `changesViewActions.ts` 注册列表／树形命令。这些注册随功能一起加载，保留一个功能入口即可。

## Service 与组件

从接口标识追到 DI 注册和生产调用方，核对哪一层创建、持有和释放资源。按实际管理的资源或能力命名，例如 `PdfWorkingCopyService` 管理 PDF 工作副本及备份。

- 状态或资源有独立于单个组件的生命周期，或多个入口必须共享同一份状态、操作顺序或开关规则时，由对应作用域的 Service 统一管理。随一次组件打开而创建、关闭后释放的渲染、表单草稿、校验和提交交互，留在该组件。
- `ProjectMaterialFileService` 保留窗口级协调入口。材料页和文件菜单通过它按同一 URI 协调下载、移动和删除。删除取消尚未写入的下载，并等已经交给文件系统的写入结束后再删除。材料卡片和菜单由组件负责。
- `ProjectDialogService` 只管理窗口内当前打开的弹窗、关闭释放和焦点恢复。`ChatProjectDialog` 和 `CodeProjectDialog` 各自管理表单及提交，`ProjectMaterialTextDialog` 管理材料文本编辑和预览。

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
