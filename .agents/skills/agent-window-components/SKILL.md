---
name: agent-window-components
description: Build or review Ash Agent Window components and shared Workbench controls used there. Covers component selection, composition, layout, styling and interaction. Excludes icon-only work, including glyph checks in existing controls.
---

# Agent Window 组件构建

## 先确定页面约定

1. 从真实入口追到组件、所在宿主、现用变体和已有测试。找到 Agent Window 中一个职责相近的生产控件作为参照，核对它的调用参数和最终呈现。组件同名或共用基座时，仍按各自的页面角色判断。
2. 结合用户反馈、视觉参考和同类生产控件，写出本次需要验证的结果。新组件先确定区域、槽位及主要状态。修改已有组件时，区分外观、内容布局、锚点关系和交互，列出应保留的行为。页面有专属要求时按该页面判断通用默认值是否适用。
3. 先把意见转成可观察的关系，再选 token。例如「子菜单偏下」要比较首行与触发行的位置。「菜单项没对齐」要逐种菜单项核对动作图标、标签、快捷键、勾选和展开箭头所在的槽位。

## 选基座与变体

- 查找已有组件、变体和生产调用方。对照其输入、状态、焦点及释放行为，确认哪些可直接复用，哪些由页面组合。Agent Window 专属需求通过窗口上下文或调用方显式启用，保留独立 IDE 的默认样式、文案和交互。
- 标题栏、窗格标题和成组操作优先复用操作栏基座。按动作来源选择 `WorkbenchToolBar` 或 `MenuWorkbenchToolBar`，低层组件使用已有的 `ActionBar`。用同类生产控件核对纯图标按钮的方形点击区域、焦点和悬停样式。检查[行内操作](../design-system/patterns/inline-actions.design.md)时，分别验证行主体、按钮、键盘焦点和窄宽度下的文字与快捷键。
- 用组件的实际职责选择实现。例如命令列表检查共享 `Menu`，带查询输入的选择器检查 `ActionWidget`，锚定与浮层生命周期检查 `ContextView`。优先通过现有变体表达页面需求；共享能力确实缺失时，在负责该行为的基座补齐并验证现有调用方。
- 按[页面菜单](../../../src/ash/sessions/STYLE.md#页面菜单)选择图标布局。左侧动作图标配右侧勾选或展开箭头用 `leading-with-trailing-check`，命令图标也放右侧时用 `trailing`。改外观时先定位实际绘制边界的容器，分别核对 `Menu`、`ActionWidget` 和 `SelectBox`，避免内外两层重复描边。
- 按任务使用 [设计](../agent-window-design/SKILL.md)、[无障碍](../accessibility/SKILL.md)、[布局](../ux-css-layout/SKILL.md) 和 [主题](../ux-theming/SKILL.md) 技能。涉及的业务状态继续由现有模型或服务持有。

## 搜索框

Agent Window 的搜索框统一使用 [`SessionsSearchBox`](../../../src/ash/sessions/browser/ui/sessionsSearchBox.ts)。按输入框在宿主中的角色选择 `variant`，省略时默认使用 `standalone`。

| 变体 | 使用场景 | 外观与交互 | 参照 |
| --- | --- | --- | --- |
| `standalone` | 页面、侧栏或面板中常驻的独立搜索框 | 沿用设置侧栏的底色、圆角、悬停和聚焦样式。默认带放大镜，筛选任务时可用 `leadingIcon` 指定筛选图标。 | 设置侧栏、模型、钩子、空白文件页、频道、执行轨迹、定时任务、交响曲任务筛选 |
| `embedded` | 搜索行嵌在菜单、弹窗、选择器或列表内，与结果共用容器 | 背景透明，默认无前置图标，普通主题下不叠加独立边框，高对比度下保留边界。宿主负责结果导航和关闭行为。 | 全局搜索、快捷键、项目图标、下载列表、文件树查找、最近文件夹、添加机器人、仓库标签 |
| `expandable` | 工具栏只显示搜索图标，激活后在原位置展开输入框 | 配合 [`ToolbarSearchActionViewItem`](../../../src/ash/sessions/browser/ui/toolbarSearchActionViewItem.ts) 使用。展开即聚焦，显示放大镜和关闭按钮。 | 项目、Artifacts、自定义 |

- **图标打开弹窗**时，入口沿用按钮，弹窗内使用 `SessionsSearchDialog` 的 `embedded` 搜索行。
- **工具栏原位展开**后，空查询失焦自动收起，不抢回焦点。有查询时保持展开。点击关闭或按 Esc 清空查询、收起并将焦点还给搜索按钮。输入法组字期间不响应 Esc，工具栏不拦截输入框的光标移动键。

共享 Workbench 控件已有 `InputBox` 时，通过 [`searchBoxOptions(variant)`](../../../src/ash/base/browser/ui/inputbox/inputbox.ts) 或宿主提供的 `searchVariant` 接入，保留原有的可访问名称、组合框语义和键盘行为。页面只负责宽度、位置和相邻操作的布局，不复制基座样式。Quick Pick、ActionWidget 自带的过滤器和编辑器、终端、聊天正文内的查找继续使用各自的专用控件。

验收时逐处截图，核对空闲、聚焦和输入后的呈现。验证筛选、清空、Esc 和焦点去向。检查窄窗口下相邻按钮是否被挤出、标题栏隐藏后查找框能否显示并获得焦点，以及高对比度下边界是否清晰。

## 设置页控件与验收

普通文字操作使用共享 `Button` 的 `secondary` 变体。独立开关复用 `Switch`，已有选中语义的菜单项使用 `Switch.createIndicator`。共享控件维护交互和动效，窗口提供统一外观，设置页只调整本页布局和行反馈。

1. 从账户菜单进入本次构建的设置页。在相同主题、缩放和控件状态下，选一个同类设置项对照字号、行距、内边距和边框。功能测试通过后仍须核对截图。
2. 改标题时对照外观、通用和语音，再搜索布局并清空搜索。核对首个可见标题的位置、侧栏当前项和页面的可访问名称。视觉隐藏的标题仍可能被角色查询命中，需测量首组位置。
3. 改行反馈时分别检查悬停、点击、移开鼠标、Esc 关闭菜单后焦点留在控件、Tab 切换。分别读取行和控件的计算样式，并与侧栏当前项对照。
4. 改开关时检查两个方向的按住、松开和减少动态效果。基座行为在 `src/ash/base/test/browser/toggle.test.ts` 验证，窗口外观、标题和导航在 `src/ash/sessions/test/browser/sessionsLayout.test.ts` 验证。

## 复制反馈

复制图标按钮使用 `CopyActionViewItem`。写入剪贴板后，原按钮短暂显示主题成功色的勾并播报成功，尺寸、焦点和可访问名称保持不变。失败时沿用所属功能的错误反馈。悬停提示统一为「Copy／复制」。需要区分对象时，用「复制消息」等可访问名称。

## 表单弹窗

简单确认、动作选择和文本输入分别使用 [`IDialogService`](../../../src/ash/platform/dialogs/common/dialogs.ts) 的 `confirm`、`prompt` 和 `input`。需要联动字段或保留草稿时，沿用功能已有的入口，把 `HTMLFormElement` 交给 [`createWorkbenchFormDialog`](../../../src/ash/workbench/browser/parts/dialogs/dialog.ts)。单独设置 `layout: 'form'` 只启用表单外观。

以[新建任务](../../../src/ash/sessions/contrib/automations/browser/automationDialog.ts)为例，功能提供字段、草稿和提交逻辑。共享 [`Dialog`](../../../src/ash/base/browser/ui/dialog/dialog.ts) 管理标题、正文滚动、底部按钮和焦点。[弹窗外观](../../../src/ash/sessions/STYLE.md#表单弹窗)由窗口统一设置，功能样式只管宽度与字段布局。

- 主按钮触发原生校验。表单的 `submit` 处理函数调用 `preventDefault()`，保存期间设置 `dialog.formBusy = true`。成功后关闭，失败时解除忙碌状态，保留输入并显示错误。
- 选取文件等操作可通过 `canClose` 暂停关闭。允许关闭后，`shouldConfirmDiscard` 按草稿是否改变决定是否需要确认。
- 浮层的状态类由控制它开关的组件维护。例如，共享 `Dialog` 只在自己的放弃确认框打开期间给父弹窗添加 `ash-dialog-confirming-close`。

改布局时，检查小窗口能否滚动到最后一个字段。改提交时，模拟保存失败后重试。改关闭行为时，分别验证继续编辑和放弃更改，并检查打开无关模态窗口时原遮罩是否保持不变。

## 听写模型下载

- **从输入框启动听写。** 下载反馈和取消动作都放在原麦克风按钮上。下载时用转圈和「正在下载听写模型…」替换麦克风图标，模型就绪后才打开麦克风。再次激活按钮或在输入框按 Esc 可取消，取消后恢复麦克风按钮并保留草稿。

  ![输入框右侧的麦克风按钮原位显示转圈和下载状态](assets/dictation-composer-download.png)

- **从设置 → 语音安装模型。** 每行的「安装」按钮原位显示实际百分比，准备期间按当前语言的状态文案预留宽度，确保百分比位数和「取消」文案切换时按钮保持同宽；空间不足时，由共享 `Button` 的短标签只显示百分比。填充沿用麦克风按钮的悬停灰色，从左向右推进，高对比度主题用按钮底部的细线显示进度。鼠标移开后再悬停，或用键盘聚焦，按钮显示「取消」，激活后停止下载。安装完成后，同一位置显示「卸载」，使用共享 `Button` 的 `danger` 变体。激活「卸载」后打开确认弹窗。

  ![设置中的模型按钮以悬停灰色显示下载进度](assets/dictation-settings-download.png)

## 在真实呈现中验收

- 从正常入口打开控件，在本次构建的 Agent Window 中观察反馈所指的状态。用截图核对呈现，用浏览器几何、计算样式或交互断言验证具体要求。核对时直接测量目标元素，例如可见行、图标和焦点所在控件。
- 菜单项布局应覆盖普通动作、已选与未选、展开项和子菜单。改描边时，在侧栏灰底和页面底色上核对轮廓，测量父子菜单相接处和首行与触发行的位置。外阴影不计入布局尺寸。异步浮层在占位和内容替换后分别测量，区分视口避让导致的位移。
- 按改动覆盖窄窗口、深色或高对比度主题、不同语言和键盘操作。
- 把可稳定复现的回归放在组件所属测试中。几何和焦点关系用浏览器断言；需要组件截图覆盖时用 [组件 fixtures](../component-fixtures/SKILL.md)；需要确认实际窗口中的入口、组合或交互时用 [UI 场景验证](../validate-ui-scenario/SKILL.md)。结论写明实测范围和缺失的验证。
