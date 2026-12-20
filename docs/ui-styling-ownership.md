# Renderer UI 样式所有权规范

> 本文是 Ash Desktop Renderer 中组件、组合控件与 Workbench Part 样式边界的 canonical 文档。
> 修改 browser UI 时同时遵守 scoped [`browser-ui.instructions.md`](../.github/instructions/browser-ui.instructions.md)；该 instruction 只保留任务期规则，详细 ownership 仍由本文唯一拥有。
> 主题值与 token 注册仍以 [`design-tokens.md`](design-tokens.md) 为准；Desktop 的跨进程和产品所有权仍以 [`desktop-architecture.md`](desktop-architecture.md) 为准。
> Pane-like Part 的标题层级、槽位、命名和 Composite 生命周期以 [`pane-composites.md`](pane-composites.md) 为准。
> Command、MenuId、Context Key 与菜单型 Toolbar 的组合语义以 [`menu-system.md`](menu-system.md) 为准；本文只拥有它们最终投影到控件后的视觉边界。

## 快速理解

每一种视觉规则只能有一个 owner。调用方选择组件、传入语义状态或选择公开的 presentation variant；调用方不得通过深层 selector 重写被调用组件的内部 item、hover、active、focus 或 disabled 样式。

判断 owner 时使用下面的顺序：

1. 状态由哪个控件定义，状态视觉就由哪个控件拥有。
2. DOM 由哪个控件创建，内部结构样式就由哪个控件拥有。
3. Part 只拥有区域布局、边界、背景和直接子组件的外部尺寸。
4. 颜色和尺寸值来自 design token；token 不拥有 selector、状态机或 DOM 结构。
5. 同一组件需要不同外观时，增加有名字的 presentation variant，不在 host CSS 中穿透覆盖。

| 想修改什么               | 样式所有者               | 正确做法                        |
| ------------------------ | ------------------------ | ------------------------------- |
| 组件内部间距和交互状态   | 创建该 DOM 和状态的组件  | 修改组件自己的样式              |
| Workbench 区域布局和边界 | 对应 Part                | 只修改直接托管区域的外部盒子    |
| 同一组件的另一种正式外观 | 组件公开的展示变体       | 增加有名字的变体                |
| 主题颜色或标准尺寸       | Design Token             | 修改语义 token，不修改 selector |
| 某个业务动作的显隐       | Command/Menu/Context Key | 不用 CSS 猜业务状态             |

## 分段切换

[`SegmentedControl`](../src/ash/base/browser/ui/segmentedControl/segmentedControl.ts) 是 Base UI 的通用分段切换控件，拥有选项 DOM、等宽布局、单个选中滑块、键盘导航、ARIA、Hover 与释放链。它不依赖平台服务、命令或业务模型。

- 调用方传入有稳定 ID 的选项、已本地化的名称、当前选中 ID 和 `onActivate`。激活当前选项也会回调；激活请求不自行改变选中值。业务 owner 完成操作后通过 `setSelection` 投影结果，失败时保留原选中值。
- `label` presentation 显示文字及可选图标，`icon` presentation 仅显示图标；两者均支持两个及以上等宽选项。文字不足时省略并通过所属 Hover 显示全名。禁用选项保留可读的选中状态，但不参与激活和键盘焦点循环。
- 方向键、Home、End 只移动焦点；Enter、Space 请求激活。焦点轮廓独立于选中滑块，RTL 沿视觉方向导航，减少动态效果时立即定位。
- 控件内部样式与状态由 `segmentedControl.css` 唯一拥有：单个滑块横向移动，悬停不叠加第二块按钮背景。宿主只设置直接托管根节点的布局、颜色及窗口拖动区域，不穿透修改内部按钮、滑块或焦点。

[`WindowModeControl`](../src/ash/sessions/browser/parts/titlebar/windowModeControl.ts) 是 Sessions 标题栏拥有的业务适配层，只提供 Chat／Code 选项、文案、图标、Hover delegate、已有命令与可观察选中值绑定。窗口模式与会话状态仍由原服务拥有；其他场景直接复用 `SegmentedControl` 并接入自己的状态 owner。

## Settings 内容

Preferences 拥有设置页面的搜索、分类、导航、控件和交互样式；功能模块只提供注册配置、
领域数据与操作。完整接入规则在 [Settings 接入与渲染边界](../src/ash/workbench/contrib/preferences/README.md)
维护；页面与配置源的当前状态见 [Preferences 与 Settings](preferences-and-settings.md)。

普通配置由 Configuration Registry 声明并交给 SettingsRenderer。模型目录、API 凭据和
Hook 声明保留各自领域 owner，不为复用界面而伪造配置键或改变存储位置。领域任务的
准备、导入、取消及凭据保存仍由所属服务负责，Preferences 只呈现数据和操作。

当前 SettingsEditor 使用 SettingsTree 的条目元数据过滤内容，TOC 从同一棵树读取搜索词。
GitHub、Trace、Sandbox、Search 和 Advisor 使用数据模型与共享 SettingsSectionRenderer；Advisor 的模型和命令归 `contrib/advisor`。
Hooks 使用同一 renderer 呈现管理入口，事件与声明的 DOM、搜索和样式归 Chat 的 Agent Customizations 编辑器。Models、Dictation、Language Server 与
Network 的设置控件和 CSS 归 Preferences，功能模块通过服务提供数据和操作。设置树只传递区段 ID，DOM 由当前
Preferences renderer 保留；Sessions 复用这些 renderer，并从注册表取得普通设置元数据。

设置页呈现与 CSS 由 Preferences renderer 拥有；可独立复用的基础控件继续拥有
自己的 DOM 和样式。例如 `base/browser/ui/table` 拥有列标题、列宽、行与单元格焦点和
选中样式，业务数据及操作仍由领域 owner 提供。宿主不穿透覆盖这些基础控件的内部状态。

## 分层所有权

| 层级              | 当前代表                                                   | 必须负责                                                           | 禁止负责                                                           |
| ----------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Primitive         | `Button`、`ActionBar`、`ToolBar`、`TabList`、`PaneView`    | 通用 DOM、键盘行为、ARIA、基础布局和 primitive 自身状态            | Workbench 区域语义、Panel/Sidebar 特例                             |
| Composed control  | `CompositeBar`、Editor/Chat tabs control、`MenubarControl` | 领域内 item 几何、presentation variant、hover/active/selected 视觉 | Part 的位置、区域背景和网格尺寸                                    |
| Part              | `TitlebarPart`、`PanelPart`、`SidebarPart`                 | Part 根节点、标题区/内容区布局、边框、背景、直接子组件占位         | 深入修改组件内部 `.ash-action-bar`、`.ash-tab`、`.ash-button` 状态 |
| Contribution/View | `TerminalViewPane`、Explorer、Search、Chat                 | 自有内容、命令、View 内部交互和私有子控件                          | Workbench Part 的全局布局或其他 View 的皮肤                        |
| Theme             | color/size registries 与 CSS custom properties             | 视觉值、别名、主题覆盖和快照投影                                   | selector、DOM、active/hover 判定                                   |

文件位置不是所有权的唯一证据，root class 和构造者才是。Part 私有子控件可以与 Part CSS 共置，但 selector 必须以该私有子控件的 root class 开始，不能借 Part root 任意穿透共享组件。

编辑器分组的常驻边界由 `EditorPart` 选择语义颜色，`Grid` 传递给各层 `SplitView`，再由相邻 pane 的边缘绘制。`Sash` 只负责拖动命中区及悬停、焦点反馈；即使边界不可拖动，也应保留分组的视觉边界。

### View 欢迎内容

视图欢迎内容由 `WorkbenchViewRegistry` 注册，`viewPane.ts` 中的 `ViewWelcomeController`
负责说明、按钮、滚动和条件更新，并随创建它的 View 释放。SCM 只判断是否没有仓库；Git
贡献提供打开文件夹、克隆和初始化的文案与命令链接。链接经现有命令和 `IGitService` 执行，
Git 状态和仓库操作仍归 Rust 后端。`views.css` 负责欢迎内容的排列；Button 与 ScrollableElement
保留自己的焦点、禁用和滚动样式，SCM 不再单独渲染欢迎文案。

### Workbench 外观贡献

`workbench/contrib/modernUI` 是 Workbench 外观方案的集中覆盖层。它只在 `.modern-ui` 存在时覆盖已有稳定 class，不创建 Part DOM，也不接管交互状态。

- Part 和组件 CSS 定义 Flat 基线；Modern UI 的圆角、边框和外观差异放在 `browser/media`。
- 网格间距、Sash 命中区域和 TabList 展示能力仍由各自组件实现，Modern UI 只选择这些公开能力。
- 其他 contribution 不得借这个例外修改 Workbench Part；新增全局外观方案必须拥有独立根 class 和独立 media 目录。

Workbench → Appearance 的“工作台样式”卡片提供现代界面、布局密度、大写视图标题和桌面毛玻璃设置。Editor → Tabs and groups 提供 Connected / Pill，默认 Connected。IDE 仅在现代界面开启时应用标签样式。Agent Window 独立布局，共享布局密度和标签样式。设置引用、导航与焦点由 Preferences 管理。

## 列表、树与滚动条

本节定义统一后的目标规范。公共实现及各展示变体完成接入、通过下述验收前，不能把
“复用了 List/Tree”视为已经符合规范。当前 managed List/Tree、Graph 和 Quick Input
已接入共享轨道尺寸与行几何；外置滚动容器和其他专用展示面仍须按所属 owner 核对，
不能据此宣称全部视图都已迁移。

### 工作台行的 Flat 与 Modern

以下规则适用于 Sidebar、Auxiliary Bar 和 Panel 中的普通工作台列表与树。
`workbench.experimental.modernUI` 默认开启，更改立即生效。关闭后使用 Flat 布局。下表为默认密度。紧凑模式下，Modern 的行背景两侧各缩进 2px，面板之间不留间距。

| 几何                 | Flat                                  | Modern                                  |
| -------------------- | ------------------------------------- | --------------------------------------- |
| 行背景               | 铺满容器，允许位于 overlay 滚动条下面 | 两侧外缩 4px，允许部分进入轨道下方      |
| 行圆角               | 0                                     | Control 圆角，使用 `cornerRadius.small` |
| 行起始侧外间距       | 0                                     | `spacing.size40`                        |
| 行背景与轨道间距     | 轨道覆盖背景                          | 默认 8px 轨道覆盖背景末端 4px           |
| 普通纵向轨道默认宽度 | 10px                                  | 8px                                     |
| 内容与操作           | 避开轨道                              | 保留至少 4px 尾部 padding，避开轨道     |

将容器可用宽度记为 `W`、滚动 owner 提供的有效轨道宽度记为 `S`、行起始侧外间距
记为 `L`、行末端外间距记为 `R`。在轨道位于行末端的纵向列表中：

- Flat 背景宽度为 `W`，内容的安全末端为 `W - S`。
- Modern 行宽为 `W - L - R`，普通工作台行的 `L = R = 4px`。末端 padding 至少为
  `max(4px, S - R)`；默认 `S = 8px` 时，背景进入轨道下方 4px，4px padding 将按钮
  保持在轨道左缘。更宽的轨道增大安全 padding，不能遮挡内容或操作命中区。
- 内容 padding 包含在行盒内，不能与外间距和轨道避让重复扣减。轨道的位置始终以
  完整 viewport 为基准，不能通过缩小 viewport 或整个滚动内容来腾出行背景空间。

背景边界与内容安全边界是两个概念。两种外观都允许背景进入轨道下方，不允许文字、
徽标、按钮或按钮命中区进入轨道；可操作轨道优先接收输入。Modern 的 hover、选中、行命中区与
焦点框共用行盒，焦点轮廓向内绘制。布局与对齐使用逻辑方向，实际轨道侧由滚动 owner
确定；有横向滚动时以可视区域计算安全边界，不能拿内容总宽替代 viewport 宽度。

### 滚动几何的唯一来源

`ScrollableElement` 拥有轨道、滑块、滚动状态、命中区域和有效尺寸。行布局消费同一份
有效尺寸，不能各自猜测 8px/10px，也不能只用 CSS 改轨道宽度而让 JS 继续按另一尺寸
计算拖动、滑块或可视范围。

普通工作台列表的安全避让使用配置的轨道尺寸；淡出、暂时没有溢出或过滤后结果变少，都不改变
行宽、文本截断点与操作组位置。显隐只改变滚动条的可见性和对应交互，不改变横向几何。
明确禁用某一轴时由滚动 owner 提供该轴的尺寸，不能通过测量透明滑块推断。

Workbench 外观层选择默认尺寸与行展示策略；显式指定尺寸的编辑器、终端、菜单、
输入区及其他专用滚动面保留其组件契约。Base 不读取 Workbench 配置、不依赖
`.modern-ui`，也不负责判断业务视图属于哪一种外观。

### 边缘渐隐

[edgeFade.css](../src/ash/base/browser/ui/edgeFade.css) 统一绘制遮罩，在高对比度主题和系统强制颜色下关闭渐隐。组件在创建目标元素时引入样式，决定显示时机、尺寸和底色。渐隐跟随实际内容区域，避免遮住相邻工具栏或整个 Part。

| 场景       | 接入方式                                                                                                                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 横向滚动   | 在 `ScrollableElement` 根节点设置 `--ash-scrollbar-fade-width`。滚动控件根据两侧剩余内容更新遮罩。                                                                                                                                                               |
| 单行翻页   | 使用 [ScrollPager](../src/ash/base/browser/ui/scrollbar/scrollPager.ts)，把卡片或图片放入 `contentElement`。箭头只在对应方向还有内容时显示，高对比度下保留箭头。组件可用 `--ash-scroll-pager-gap` 调整间距，用 `--ash-scroll-pager-control-top` 对齐箭头与内容。 |
| 文字或波形 | 在内容元素上使用 `.ash-fade-horizontal`，设置 `--ash-fade-start` 和 `--ash-fade-end`，需要渐隐时应用 `mask-image: var(--ash-horizontal-fade)`。                                                                                                                  |
| 行尾操作   | 在已定位的操作区使用 `.ash-fade-actions`。它的 `::before` 继承操作区背景，随文字方向翻转。                                                                                                                                                                       |
| 上下边缘   | 在已定位的容器上使用 `.ash-fade-vertical` 并设置 `--ash-fade-surface`。需要显示的边缘用 `::before` 或 `::after` 设置空内容和高度。                                                                                                                               |

### 状态与行内操作

行组件负责徽标、操作组位置和文字避让。选中、悬停和焦点的关系见[状态优先级](../.agents/skills/design-system/patterns/inline-actions.design.md#状态优先级)。
需要两层反馈时，宿主按[行内操作接入约定](../.agents/skills/design-system/patterns/inline-actions.design.md#组件接入)选择变体。共享工具栏绘制行与按钮的状态，业务 CSS 不按命令 ID 配色。
标准尺寸沿用[行与工具栏尺寸规范](../.github/instructions/design-tokens.instructions.md#rows-and-toolbar-actions)。
操作组按行内容边界对齐，保持图标按钮方形和图标居中；禁止
通过增加单侧 padding 或拉长按钮 hover 背景填补 gap，也不能为消除 gap 清零正常的
行内 padding。Graph 消费公共行几何：Modern 保留 4px 尾部 padding，默认轨道下
覆盖的 4px 背景使按钮自然贴靠轨道；Flat 保留基础内距和轨道避让，按钮与轨道之间
留 8px。其他 presentation 的行内留白由其 owner 明确选择。
行尾操作覆盖辅助文字时，按[渐隐叠层规范](../.agents/skills/design-philosophy/SKILL.md#hover-overlays)处理遮盖、命中和焦点。

### Quick Input 与其他展示面

Quick Access 是 Quick Input 的调用入口；文件搜索、命令面板等 provider 提供结果和
动作，不拥有行背景或滚动条布局。当前生产链路为：

```text
QuickAccessController → QuickInputService.createQuickPick
  → QuickInputController.createQuickPick → QuickPick
  → QuickInputList → List → ListView → ScrollableElement
```

Quick Input 需要作为一个组合控件接入公共几何，接入后其 Quick Access provider
共享结果，不逐个修补 provider。其普通 Quick Pick、菜单和 compact menu 仍是有名字
的不同 presentation；浮层外壳、行内缩、详情行、分组标题和菜单内容宽度由 Quick Input
拥有。Workbench 的 Flat/Modern 停靠行规则不能直接套在所有 `.ash-list-row` 上，
也不能把浮层的有意留白当作工作台行的多余 gap。

Workbench 在 Quick Input 的非菜单展示根节点上选择行参数：Flat 行背景铺满、无圆角，
内容在行内避让轨道；Modern 行背景到浮层两侧内边缘均为 6px，使用 Control 圆角，
轨道避让放在行内，不能把轨道宽度叠加到单侧背景外间距。
配置切换同时更新现有浮层的行展示与默认轨道宽度，菜单变体继续使用自己的几何。

虚拟行与普通流布局行必须消费同一套轨道尺寸及行 inset；不能让 padding 和绝对定位行
的 margin 各算一次，或切换渲染方式后改变背景边界。滚动结果不能裁切分组标题，详情行
的测量仍由所属 delegate 负责。输入框持有 DOM 焦点时，保留组合框的逻辑活动项和
`aria-activedescendant`；不能只依赖列表的 `:focus-visible` 表示键盘导航。

菜单、编辑器建议列表、表格、Agents Window 以及自行管理滚动的内容先按其 owner
核对展示语义，再决定是否接入；复用滚动机制不等于采用同一套圆角、inset 和背景策略。

### 接入边界与验收

| 层                        | 统一负责的内容                   | 接入工作                                     |
| ------------------------- | -------------------------------- | -------------------------------------------- |
| ScrollableElement         | 有效轨道尺寸、滚动与轨道输入     | 提供一致的布局依据，不直接缩小所有内容       |
| ListView / List / Tree    | 行几何、虚拟化、状态与焦点边界   | 以公共机制实现背景与内容的不同安全边界       |
| Workbench 外观层          | Flat/Modern 的策略选择           | 覆盖实际工作台列表，保持显式组件变体的优先级 |
| QuickInputList 等组合控件 | 所属 presentation 与复合内容布局 | 接入同一几何，移除重复避让和冲突的行覆盖     |
| 业务 View / provider      | 数据、命令、徽标及自有内容       | 仅迁移现有特例，不重复实现公共轨道计算       |

先验证一条完整的公共调用链，再迁移其他消费者。公共机制完成后，遵循默认契约的
消费者可以自动受益；拥有自定义宽度、负偏移、绝对定位行、外置滚动容器或专用
presentation 的消费者必须逐类核对、适配，不能承诺一次修改基座就全部完成。
Graph 现有局部补偿应在其公共接入验证通过时同批移除，不继续作为新视图的范例。

验收至少覆盖普通工作台 Tree、普通 List 与 Quick Input 三类代表：

- 通过真实配置切换 Flat/Modern，检查主窗口与辅助窗口；仅切换 fixture class 不算
  配置接入验证。覆盖窄宽容器、四种主题及中英文长标签。
- 覆盖空列表、单行、长列表、过滤跨越溢出阈值、滚动条显隐和虚拟行复用；检查背景、
  文字与操作组横向位置稳定，无额外原生滚动条或重复预留。
- 检查鼠标 hover、选中、失焦选中、键盘活动项、按钮焦点与菜单打开的组合；检查
  最右按钮的实际命中、轨道点击及滑块拖动，不只比较截图。
- 默认 8px 轨道下，工作台 Modern 行背景重叠 4px，Graph 保留 4px 行内距且按钮
  不进入轨道；自定义更宽轨道仍保证操作安全。Flat 背景延伸但操作不被覆盖。
  Quick Input 各 presentation 满足自己的 inset，普通行与虚拟行边界一致。
- 在 Ash 自托管场景中记录几何与输入结果，并留存截图；公共组件测试通过不能代替
  组合控件及代表业务面的实际验收。

## Chat 输入区的模型与 effort 按钮

Model 与 effort 都是输入区的选择控件，使用相同的字号、胶囊圆角、高度和左右内边距。
Effort 显示当前思考强度，不应以更小的字号或更方的轮廓表现成附属信息。
Mode–model 与 model–effort 的按钮边缘间距必须相同；两处都消费 `actionBar.gap`，
避免外层工具栏与内部组合控件各自定义间距，或由样式加载顺序决定最终结果。

| 范围                         | 所有者与实现位置                                     | 约定                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 输入区工具栏排列             | `ChatInputPart` 的 `chat.css`                        | 相邻 action 使用 `--ash-actionBar-gap`                                                                                               |
| Model 与 effort 内部布局     | `ModelPickerWidget` 的 `modelPicker.css`             | 两个入口共用 `fontSize.body1`、`cornerRadius.circle`、`toolbar.actionSize` 和左右 `spacing.size80`；内部间距同样使用 `actionBar.gap` |
| 两个入口的标签与交互         | `ModelPickerWidget` 与 `ModelPickerConfiguration`    | 各自保留按钮语义、Tab 停靠点和浮层焦点恢复                                                                                           |
| 入口悬停、键盘焦点与文本截断 | `chatInputPickerActionItem` 的 `chatInputPicker.css` | 各入口独立高亮；文本保留省略号，完整内容由 hover 提供                                                                                |

宽度不足时，模型名称可收缩并显示省略号，effort 保留自身宽度约束；
不通过缩小其中一个按钮的字号、内边距或间距来腾出空间。

展开后的 model 与 mode 菜单都由 `ActionWidget` 提供主选项字体，使用
`fontSize.body1`（13px）与 `fontWeight.regular`。`modelPicker.css` 只约束模型菜单尺寸，
不覆盖主选项字号；分组标题、说明和徽标仍按各自的文本角色使用次级字号。
输入栏按钮与展开菜单分别由各自组件维护字体，按钮样式不能代替菜单字体约定。

相关回归由 [Chat 输入区 Mocha 浏览器测试](../src/ash/workbench/contrib/chat/test/browser/chatInputPart.test.ts)
覆盖：中英文下的 800、400、280px 窗口检查计算样式与实际边缘间距，
并比较 model 与 mode 菜单主选项的字体、字号和字重；
另有悬停、Tab、方向键、菜单选择及焦点恢复验证。

## Retained DOM 写入所有权

`FastDomNode` 是 retained DOM 的局部样式写缓存，不是 `HTMLElement` 的替代接口。创建稳定节点的组件同时创建并保留唯一 wrapper；允许宿主投影根节点几何时，组件传递这个 wrapper，不得让宿主重新包装同一节点。wrapper 从构造时开始拥有其缓存属性，不读取 DOM 猜测初值；同一属性之后只能继续通过这个 wrapper 修改。文本、子树、`hidden`、tab order 和 ARIA 仍由具体组件直接拥有，不进入样式缓存。

`FastDomNode.domNode` 暴露被缓存节点，用于 DOM 集成；这不是所有 UI 控件都应公开根节点的要求。组件的公开边界遵循 [DOM 所有权规则](../.github/instructions/browser-ui.instructions.md#dom-vocabulary-and-ownership)。已经缓存的属性不得通过 `domNode.style`、对应 attribute 或其他别名绕过 wrapper；class 增删使用缓存感知的 `toggleClassName`。`setTextContent` 只用于子内容不再由其他代码分别维护的 retained leaf，容器节点继续由其 DOM owner 管理 children。

临时创建并立即替换的 DOM 不使用 `FastDomNode`。wrapper 不进入全局 registry，也不单独拥有 disposal；它与创建或接管该稳定节点的组件保持相同生命周期。

### CountBadge 的组合边界

`CountBadge` 在调用方提供的容器中呈现数量，拥有徽标节点、格式化、描述、Hover、展示变体和释放。它不提供节点访问接口；释放时只移除自己创建的节点，容器继续归宿主所有。

Search 和 SCM 的计数槽参与行布局；Extensions 的标题计数槽承载跨组件的描述关联；Customize 的结果计数槽承载加载期间的显隐。宿主保留这些槽，数量更新仍通过同一个 `CountBadge` 实例完成。Theme Editor 的分类计数槽表达冗余语义，徽标内部外观归 `countBadge.css`。CompositeBar 的导航角标由其 action view item 自己呈现；它的叠放、压缩数字和窗口区域配色不属于通用 `CountBadge`。

## 当前控件的准确职责

| 控件                                | 当前职责                                                                                    | 状态视觉 owner                                                                                                                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ActionBar`                         | action 排列、方向键导航、roving tabindex、item shell；可显式启用 toggled 高亮上下文         | 不自动决定业务 selected/checked 视觉；Workbench 全局皮肤统一提供横向 action hover                                                                                                                                                                                               |
| `Button`                            | button DOM、focus-visible、disabled，以及 `.checked` 与 `aria-pressed` 的并行状态投影       | 不默认提供 hover 背景；hover 与 checked 的具体皮肤由 presentation context 决定                                                                                                                                                                                                  |
| `Switch`                            | track/thumb 结构、on/off、hover、focus、pressed、disabled 的内部 presentation               | 宿主只提供状态与命名变体，不穿透覆盖内部 track/thumb                                                                                                                                                                                                                            |
| `ContextView`                       | 浮层挂载、锚点定位、视口内翻转和裁剪，以及通用浮层外壳                                      | 下拉框、提示、选择器和菜单各自的内容结构与交互状态                                                                                                                                                                                                                              |
| `ActionWidget`                      | 共享动作选择浮层、关闭、焦点恢复、过滤、预览与无障碍帮助                                    | `actionWidget.css` 拥有浮层根节点的背景、边框、圆角、阴影和字体，`ActionList` 提供图标与右侧单选标记，`Menu` 负责行导航；ContextView 使用 `plain` 外壳，只负责定位。ActionWidget 消费主题绑定的 `shadow-lg` token，普通主题为 `0 0 12px rgba(0, 0, 0, 0.14)`，高对比度为 `none` |
| `ToolBar`                           | 主次动作编排、图标按钮尺寸、更多操作和可选的切换状态高亮                                    | Button 负责状态投影；所在 presentation context 决定 hover 皮肤                                                                                                                                                                                                                  |
| `DropdownWithPrimaryActionViewItem` | primary 与 dropdown 的组合 DOM、连续几何、内部键盘导航                                      | Workbench 全局 ActionBar 皮肤为整个 split action 提供 hover；产品只提供 actions 和 menu 数据                                                                                                                                                                                    |
| `WorkbenchToolBar`                  | 把 platform action representation 适配到 base `ToolBar`；actions 仍由调用方提供             | 默认横向悬停由 Workbench 皮肤绘制，显式变体由基座 `ToolBar` 和 `Button` 绘制                                                                                                                                                                                                    |
| `MenuWorkbenchToolBar`              | 从 `MenuId` 解析并刷新 `WorkbenchToolBar` actions                                           | Menu 来源不改变 toolbar ARIA 与视觉 owner                                                                                                                                                                                                                                       |
| `TabList`                           | `tablist/tab` ARIA、`aria-selected`、激活回调、`.checked` 状态投影，以及标准 tab 的选中背景 | `tablist.css`                                                                                                                                                                                                                                                                   |
| `CompositeBar`                      | View Container 切换，以及 `icon`/`label` 两种 presentation                                  | presentation 专属的几何与前景色；不重定义标准 tab 选中背景                                                                                                                                                                                                                      |
| `PaneComposite`                     | `tabpanel`、pane 生命周期、pane header presentation                                         | `parts/views/media/paneviewlet.css`                                                                                                                                                                                                                                             |
| `PaneCompositePart`                 | 32px title control、CompositeBar/自有标题与 title actions 的左右槽位                        | `paneCompositePart.css` 只拥有外层布局                                                                                                                                                                                                                                          |
| `TitlebarPart`                      | 左区、应用菜单、标题和右区的窗口级布局                                                      | 通用 toolbar/button 状态不归 Titlebar                                                                                                                                                                                                                                           |

`PaneCompositePart` 的标题高度为 `32px`；`titleContentElement` 占据左侧弹性空间，`titleActionsSlotElement` 固定在右侧并提供 `4px` 的双侧 inset。当前 View 的 `partTitleProjection.actions` 与 Part 级 menu toolbar 使用独立子槽并列；Part CSS 只拥有这些直接槽位的外框与排列，不得穿透修改其中的 toolbar/button 内部状态。

`CompositeBar` 的 icon presentation item 状态盒为 `24px × 24px`，hover 与 `.checked` 使用同一外框。`CompositeBar` 拥有该 item 几何及 presentation 专属前景色；`TabList` 提供标准 tab 的稳定状态 class、选中背景，以及由 `tabList.itemContentInset` 定义的标准内容左右 inset；非选中 tab 保持透明；`ActionBar` 只在显式启用 toggled 高亮时提供 action 的背景。

## 状态归属矩阵

| 状态                           | 判定 owner                                 | 样式 owner                                                                   | Host 可以做什么                                                      |
| ------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `hover`                        | 原生 pointer 状态                          | presentation context；Workbench 横向 ActionBar 由全局 Workbench 皮肤统一处理 | 选择 presentation；不得在具体 Part 或 contribution 中重写内部 action |
| `focus-visible` / `disabled`   | 原生交互 primitive                         | primitive CSS                                                                | 选择 primitive；不得重写内部状态                                     |
| menu 当前项                    | `Menu` 统一投射鼠标与键盘焦点为 `.focused` | `menu.css`                                                                   | 提供 actions；不得用调用方 selector 重建菜单焦点态                   |
| tab `selected` / `active`      | `TabList` 投影状态                         | `TabList` 默认皮肤；有独立语义的组合控件通过自己的 token 覆盖                | 选择 presentation variant，不能复用 ActionBar token                  |
| toggle `checked` / `pressed`   | command/action model                       | 控件并行投影 `.checked` 与 ARIA；具体 composed control CSS 决定皮肤          | 提供 checked 值或显式启用 toggled 高亮；不得在 Part 中猜状态         |
| Part visible/hidden            | Workbench layout                           | Part/layout CSS                                                              | contribution 只能请求命令                                            |
| theme light/dark/high contrast | Theme service                              | token snapshot                                                               | 组件消费 token，不硬编码主题分支                                     |

`ActionBar` 是行为与排列基座，不因为它包裹了 item 就自动拥有业务 selected 皮肤。需要通用 toggled 背景时，由调用方显式启用 `highlightToggledItems`，ActionBar 再通过 `.highlight-toggled .checked` selector 应用自己的公开高亮 presentation。

### ActionBar 与 TabList 的选中态边界

`ActionBar` 的 `actionBar.toggledBackground` 只表达“一个 action 在显式 toggled 上下文中被选中”。`TabList` 的 `tabList.activeBackground` 只表达“一个 tab 被选中”；非选中 tab 不设置背景。两者即使当前主题值相同，也必须保持独立 token 和独立 CSS selector；这保证日后主题或交互语义变化时不会产生隐式耦合。

标准 tab 由 `tablist.css` 消费 `tabList.activeBackground` token，并保持非选中项透明。`CompositeBar` 只能追加 `icon`/`label` presentation 的几何、间距和前景色，不能覆盖标准 tab 的选中背景。Chat 这类会话 tab 可以通过 `chat.tabBackground` 定义非选中背景，但必须继承 `TabList` 的选中背景；不得借用 ActionBar token 或通过 Part 深层 selector 改写 TabList。

和 VS Code 一致，ARIA attribute 用于无障碍语义，稳定 class 用于视觉 selector。不要使用 `[aria-pressed="true"]` 或 `[aria-selected="true"]` 作为皮肤 selector。

Menu 的 pointer hover 与键盘导航必须汇入同一个 `focusedEntry`，并在直接 action item 上投射 `.focused`。`menu.css` 只能通过该 class 设置当前项背景；不得同时用 `:hover` 与 `:focus-visible` 驱动两套高亮。`:focus-visible` 只适合表达额外的键盘焦点轮廓。

原生 DOM attribute 同样不作为组件视觉状态 API。组件需要覆盖 author CSS 时，应并行保留原生语义并投影稳定 class，例如 `MenuWorkbenchToolBar` 同时设置 `hidden` 和 `.empty`，CSS 只选择 `.empty`。

需要让选中状态覆盖 hover 时，先写一般 `:hover` 规则，再写同等或更高 specificity 的 `.checked` 规则；不要使用 `:not(.checked):hover` 表达状态优先级。

## 行为身份与视觉身份

行为身份和视觉身份必须使用不同契约：

| 身份     | 表达方式                                           | 允许用途                              | 禁止用途                       |
| -------- | -------------------------------------------------- | ------------------------------------- | ------------------------------ |
| 行为身份 | `IAction.id`、`data-action-id`                     | TypeScript 路由、动作查找、诊断和测试 | CSS selector、颜色、显隐和布局 |
| 视觉身份 | 组件拥有的稳定 class，例如 `.ash-tab-close-action` | 组件 CSS、交互状态和 presentation     | 命令分派、持久化身份和业务查找 |

组合控件定义某个 item 的语义时，也负责把该语义投影为稳定的视觉 class。底层控件可以继续保留行为 ID，但 CSS 不得把 ID 当作公开样式 API：

```css
/* 禁止：行为身份泄漏为视觉契约 */
.ash-tab-actions [data-action-id="ash.tab.close"] {
  visibility: hidden;
}

/* 允许：TabList 投影并拥有视觉身份 */
.ash-tab-close-action {
  visibility: hidden;
}
```

添加视觉 class 不等于需要新的 representation。只有 DOM 结构、交互行为、ARIA 语义或生命周期确实不同，才新增 `ActionViewItem` 等专用表示。仅有颜色、显隐、间距或状态皮肤差异时，由语义 owner 在现有直接托管 shell 上投影 class。只有多个真实消费者需要同一项通用能力时，才扩展 `ActionBar`、`Button` 等基座接口；不要为了单个样式差异增加转发层、模糊选项或具体实现继承。

## Selector 规则

Workbench 的固定横向几何使用物理方向 CSS。仅需左右 inset 时，写作 `padding: 0 <value>`；不要使用 `padding-inline`、`margin-inline` 或其他 `*-inline` logical property。token 仍表达数值，例如 `padding: 0 var(--ash-tabList-itemContentInset)`。

允许组件修改自己的内部结构：

```css
.ash-composite-bar-label .ash-tab {
  padding: 0 5px;
}
```

允许 Part 修改直接托管组件 root 的外部尺寸或位置：

```css
.ash-panel-title-control > .ash-composite-bar {
  flex: 1 1 auto;
  min-width: 0;
}
```

允许 Part 修改自己的直接内容区：

```css
.ash-workbench-panel > .ash-composite-content {
  overflow: hidden;
}
```

禁止 Part 穿透共享组件内部结构：

```css
/* 禁止 */
.ash-panel-title-control
  .ash-tab-list-scroll-content
  > .ash-action-bar
  > .ash-tab.checked {
  background: var(--some-color);
}
```

如果 host 需要改变 item 的 padding、radius、最小尺寸、hover 或 active 视觉，应回到该组件实现，增加语义明确的 variant。variant 使用枚举或字符串联合表达，不使用含义模糊的布尔参数。

当前示例：

```ts
export type CompositeBarPresentation = "icon" | "label";
```

Sidebar 使用默认 `icon` presentation；Panel 显式选择 `label` presentation。两种 item 的几何及 presentation 专属前景色由 `CompositeBar` 拥有；标准 tab 的选中背景仍归 `TabList`，非选中项透明。`TabList` 同时拥有 tab 完整命中区域（包括 action gap）的光标：静止可点击态统一为 pointer，只有拖拽手势激活后才切换为 grabbing；presentation 和 Part 不得重写 label 光标。

## Panel 规范

Panel 顶部的 Problems、Output、Terminal、Ports 是同一 View Container location 中的互斥目的地，因此语义是 `tablist`，实现为 `CompositeBar`。右侧是当前选中 Panel View 的上下文命令，因此语义是 `toolbar`，实现为 `ToolBar`。

| 区域                                 | 语义/实现                                    | 样式 owner                                                                    |
| ------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------------- |
| Problems / Output / Terminal / Ports | `TabList` + `CompositeBar`                   | 标准 tab 的选中背景归 `tablist.css`；label presentation 归 `compositebar.css` |
| 当前 View 命令                       | `WorkbenchToolBar` 或 `MenuWorkbenchToolBar` | action 编排归 toolbar；button 状态归 button                                   |
| 未显示的 Panel 目的地                | `CompositeBar` 自有 overflow button 与菜单   | `CompositeBar`                                                                |
| title control 左右布局               | `PanelPart`                                  | `panelpart.css`                                                               |
| terminal 实例列表                    | Terminal View 内第二级 `TabList`             | Terminal contribution/view                                                    |
| pane header 是否显示                 | `PaneComposite` presentation                 | `parts/views/media/paneviewlet.css`                                           |

Panel 不拥有 tab 的 active 下划线，也不拥有 active/hover 背景。选中态应填满 `CompositeBar` item 的命中区域；标准背景由 `TabList` 的 token 与 CSS 决定。

当 Panel 目的地超出 `CompositeBar` 可用宽度时，`CompositeBar` 必须在自己的 action row 中、最后一个可见 tab 之后创建独立的 More button，并将未显示的目的地放入该 button 的菜单。不得把这些目的地注入当前 View 的 `WorkbenchToolBar` 或 `MenuWorkbenchToolBar`；View title toolbar 的 More 只承载该 View 自有 Menu 的 secondary actions。

## Titlebar 规范

Titlebar 是 Workbench Part，不是一个巨型 toolbar。它负责窗口拖拽区、左中右区域编排、应用菜单与窗口控件的占位；其中嵌入的 Button、ToolBar、ActionBar 仍保留各自状态所有权，横向 ActionBar 的 hover 由 Workbench 全局皮肤统一提供。

| Titlebar 内容                | Owner                                                | Titlebar 可以负责            | Titlebar 不负责                     |
| ---------------------------- | ---------------------------------------------------- | ---------------------------- | ----------------------------------- |
| 窗口级网格、拖拽区、左右区域 | `TitlebarPart`                                       | 高度、排列、间距、背景、边界 | 子控件 active/hover 状态            |
| 应用菜单                     | `MenubarControl`                                     | Titlebar 只放置其 root       | 菜单 item 内部状态                  |
| 通用图标命令                 | `ToolBar` + `Button` + Workbench 全局 ActionBar 皮肤 | toolbar root 的位置          | action hover、button focus/disabled |
| 窗口控制按钮                 | Electron/native integration                          | 预留布局与主题投影           | 模拟通用 Workbench action 状态      |

Titlebar 可以给直接托管的公共组件 root 设置适配当前背景所需的继承色，但不应改变组件内部状态规则。如果某种前景色必须在不同背景下变化，优先注册语义 token 或公开 presentation，而不是新增深层 selector。

## Token 与 CSS 的边界

Design token 回答“值是什么”，组件 CSS 回答“何时使用这个值”。

```text
Theme registry
  → --ash-tabList-activeBackground
  → tablist.css 的 .ash-tab.checked
```

Theme 不判断某个 tab 是否 active，Part 也不选择 active token。`TabList` 在自己的状态 selector 中消费相应 token；`CompositeBar` 只消费其 presentation 所需的 token。

## 字体层级

字号角色、字重与 CSS 用法统一由 [字体 token 规范](../.github/instructions/design-tokens.instructions.md#font-size--font-size) 维护；Sessions 的文字角色由 [Sessions 设计与样式](../src/ash/sessions/STYLE.md#字体与留白) 独立定义。本文只定义组件与宿主的字体样式所有权。

`TabList` 的 `flush` 与 `inset` presentation 保留文档标签的强调字重 `fontWeight.semiBold` 与标准高度 `tab.height`（24px）；`inset` 拥有 Editor 与 Chat 使用的内缩、圆角、截断和 focus 几何，两个组合控件只提供各自的非选中背景 token。

页面分类使用 `navigation` presentation：基座拥有随内容确定的宽度、受约束时的滚动、对称内容 inset、hover、选中和键盘焦点样式，标签继承根节点字体。调用方仅设置直接托管 root 的布局与字体，并通过 `tab.height`、`tabList.itemContentInset`、`tabList.hoverBackground`、`tabList.activeBackground` 和组件变量 `--ash-tab-border-radius` 选择视觉值。Sessions 的具体尺度仍由 Sessions 所属样式决定。

`CompositeBar`、Terminal tabs 等组合控件通过 presentation 决定字号、行高和内部间距，并只能调整直接托管的 TabList root 以完成对齐。宿主不得用深层 selector 改写 TabList 内部字体、滚动容器或交互状态。

新增视觉规则时：

1. 先确认已有语义 token 是否准确。
2. 没有准确 token 时，在实际消费语义的 domain 注册 token。
3. 在拥有状态的组件 CSS 中消费 token。
4. 不为一次 host 覆盖创建位置型 token，例如 `panel-tab-hover-background`；只有产品语义确实不同才拆分。

## 当前实现状态

| 项目                                                                         | 状态     |
| ---------------------------------------------------------------------------- | -------- |
| Panel 一级目的地使用 `CompositeBar`/`TabList`                                | ✅       |
| Panel 右侧上下文命令使用 `ToolBar`                                           | ✅       |
| `CompositeBar` 提供 `icon` / `label` presentation                            | ✅       |
| Panel tab 几何与状态已从 `panelpart.css` 移回 `compositebar.css`             | ✅       |
| Panel pane header 显示策略由 `PaneComposite` 拥有                            | ✅       |
| tab 与 tabpanel 使用 `aria-controls` / `aria-labelledby` 配对                | ✅       |
| Workbench Part CSS 共享交互控件 selector 门禁                                | ✅       |
| CSS 禁止使用 ARIA state attribute 作为视觉 selector 的门禁                   | ✅       |
| CSS 禁止使用 `data-action-id` 作为视觉 selector 的门禁                       | ✅       |
| CSS 禁止通过 `:not(.checked)` 等否定投影状态表达优先级                       | ✅       |
| 全仓所有组合控件的深层 selector 自动判定                                     | 尚未完成 |
| Button 并行投影 `.checked` 与 `aria-pressed`，CSS 不依赖 ARIA selector       | ✅       |
| ActionBar/ToolBar 通过 `highlightToggledItems` 选择通用 checked 背景         | ✅       |
| `WorkbenchToolBar` 与 `MenuWorkbenchToolBar` 不改变 base toolbar 样式所有权  | ✅       |
| `MenuWorkbenchToolBar` 以 `.empty` 投影空状态，CSS 不选择 `hidden` attribute | ✅       |

历史 CSS 中可能仍有不符合本规范的穿透 selector。它们是待迁移实现，不构成新的先例；修改相关区域时应就地迁移到 owner 或公开 variant。

## 审查清单

- 这个 selector 的 root class 是否由当前模块创建？
- 这个状态是否由当前模块定义？
- Part 是否只触及子组件 root 的外部尺寸和位置？
- 相同组件的差异是否通过有名字的 presentation 表达？
- 是否错误地把 `ActionBar` 当成所有 action 状态的 owner？
- 是否使用语义 token，而不是硬编码颜色或位置型 token？
- ARIA 状态、逻辑状态和视觉状态是否由同一个控件链路投影？
- selector 是否把 `data-action-id` 等行为身份误当成视觉身份？
- 新增专用 `ActionViewItem` 是否真的改变了 DOM、行为、ARIA 或生命周期，而不只是添加样式 class？
- 对基座的扩展是否已有多个真实消费者，而不是为单个 host 的皮肤差异预留？
- 文档描述的是当前行为，还是尚未实现的计划？

### 模型退役徽标

模型行只使用退役徽标，不用它表示 provider、推荐、套餐或折扣。`ModelPickerItems`
把目录给出的公告转换为文案：没有公告不显示；已公告但日期未知显示“即将退役”；
有确定日期显示“将于 YYYY-MM-DD 退役”。菜单主文字仍由 ActionWidget 负责，
徽标的圆角、字号和颜色由通用 Menu 的 `ash-menu-badge` 负责。

`ModelRetirement` 由 Rust 模型协议定义，models-manager 保存当前连接的来源信息，
App Server 传递到前端目录；UI 不根据模型名称、Legacy/Preview 状态或本地时间推断退役。
公开 API 的日期不适用于订阅连接。日期按原始日历值显示，不经过时区转换。
目录刷新中的省略字段保留已知信息，明确 null 撤回公告；前端必须通知日期变化及公告撤回，
已打开菜单随之更新。徽标参与搜索和无障碍说明，模型仍可用键盘选择；公告不自动禁用或换模。

验证覆盖后端日期校验、连接隔离、公告撤回、协议序列化、前端刷新事件，以及英文和中文菜单的
搜索、无障碍说明、键盘选择和关闭后的焦点恢复。
