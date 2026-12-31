# MenuId 与 UI Action 组合系统

> 本文是 Ash Desktop Renderer 中 Command、MenuId、Context Key、MenuService 与菜单型
> Toolbar 组合关系的 canonical 文档。
> Renderer 组件和 CSS 状态所有权以 [`ui-styling-ownership.md`](ui-styling-ownership.md)
> 为准；Desktop 的进程与产品边界以
> [`desktop-architecture.md`](desktop-architecture.md) 为准。

## 快速理解

`MenuId` 是一个稳定的 **UI action 贡献位置标识**。功能模块注册 Command，并声明该
Command 要出现在哪些 `MenuId` 中；Titlebar、Editor、Chat 或 Menubar 等 host 只消费自己
拥有的 `MenuId`，不直接依赖提供 action 的功能模块。

```text
Action2 / registerAction2
  ├─→ CommandsRegistry：注册可执行行为
  ├─→ MenuRegistry(MenuId)：注册 UI 位置
  └─→ KeybindingsRegistry：注册可选快捷键

MenuRegistry + ContextKeyService
  → MenuService
  → 分组后的 MenuItemAction / SubmenuItemAction
  → MenuWorkbenchToolBar
  → WorkbenchToolBar
  → ToolBar / Menu
  → CommandService.executeCommand()
```

Menu 系统解决的是 **action 的跨模块发现、条件投影、排序和呈现组合**，不是任意模块之间
相互调用的总线。真正执行功能的是 Command；真正决定 CSS 视觉的是控件及其 presentation。

| 读者的问题         | 应该查看的概念           | 它负责什么         |
| ------------------ | ------------------------ | ------------------ |
| 点击后做什么       | Command                  | 执行业务行为       |
| 动作出现在哪里     | `MenuId`                 | 标识稳定贡献位置   |
| 什么时候显示或可用 | Context Key              | 投影当前上下文条件 |
| 如何分组和排序     | Menu contribution        | 声明组合关系       |
| 最终长什么样       | Toolbar、Menu 和组件样式 | 渲染与交互视觉     |

## 核心概念与所有权

| 层             | 当前实现                                                                              | 负责                                                                             | 不负责                                |
| -------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------- |
| Command        | `CommandsRegistry`、`ICommandService`                                                 | 命令 ID、执行入口、依赖服务访问                                                  | UI 出现位置、排序和样式               |
| Action 声明    | `Action2`、`registerAction2()`                                                        | 把一个内建 action 的 command、menu、keybinding、F1 声明集中注册                  | host 布局和 DOM                       |
| 位置标识       | `MenuId`                                                                              | 标识一个稳定的 action 贡献槽位                                                   | 菜单实例、DOM ID、业务服务定位        |
| 静态注册表     | `MenuRegistry`                                                                        | 保存 `MenuId → contribution[]`，提供注册和释放事件                               | 判断当前 context、执行命令            |
| 条件状态       | `IContextKeyService`                                                                  | 提供 visibility、enablement、checked 等规则的输入                                | 业务权限和最终执行校验                |
| 菜单契约       | `platform/actions/common/actions.ts` 中的 `IMenu`、`IMenuService`、`IMenuChangeEvent` | 定义菜单查询、变化事件和服务注入入口                                             | 具体解析流程                          |
| 解析层         | `platform/actions/common/menuService.ts` 中的 `MenuService`                           | 按 context 过滤、排序、分组、解析 submenu，并生成 runtime action                 | 控件布局和视觉样式                    |
| Runtime action | `MenuItemAction`、`SubmenuItemAction`                                                 | 暴露 label、icon、enabled、checked，并桥接到 `CommandService`                    | Command 的业务实现                    |
| Base 呈现      | `ToolBar`                                                                             | primary/secondary 排列、More Actions、键盘与 DOM                                 | platform action 类型、MenuId          |
| Workbench 适配 | `WorkbenchToolBar`                                                                    | 接受调用方提供的 actions，并把 platform menu action 适配为 base action view item | 自动查询 MenuId                       |
| Menu 驱动      | `MenuWorkbenchToolBar`                                                                | 消费一个 `MenuId`、监听 Menu/Context 变化并更新 `WorkbenchToolBar`               | Command 业务实现、host 布局           |
| 菜单呈现       | Menubar control、popup `Menu`                                                         | 把 action 呈现为 `menubar/menu/menuitem`                                         | Toolbar 语义                          |
| Host           | Titlebar、Editor、Chat 等                                                             | 选择要消费的 `MenuId`，拥有区域布局                                              | 直接 import 其他功能模块来收集 action |

一句话记忆：

| 问题                             | 去哪里找                        |
| -------------------------------- | ------------------------------- |
| 点击后做什么？                   | Command                         |
| 出现在哪里？                     | MenuId placement                |
| 何时出现、可用或选中？           | Context Key expression          |
| 如何排序和组成 submenu？         | Menu contribution + MenuService |
| 渲染成什么控件？                 | Toolbar / Menubar host          |
| hover、checked、focus 长什么样？ | 对应控件 CSS 与 presentation    |

## MenuId 到底是什么

`MenuId` 的值只表示一个逻辑位置。例如：

- `MenuId.TitleBarLeft`：Titlebar 左侧 action 槽位。
- `MenuId.TitleBar`：Titlebar 右侧 action 槽位。
- `MenuId.EditorTitle`：Editor title action 槽位。
- `MenuId.ChatTitle`：Chat title action 槽位。
- `MenuId.TerminalTitle`：Terminal View title action 槽位。
- `MenuId.MenubarViewMenu`：应用菜单 View 下的 contribution 槽位。
- `MenuId.CommandPalette`：Command Palette 的 action 集合。

同一个 Command 可以贡献到多个 `MenuId`。例如 Toggle Panel 同时贡献到
`MenuId.TitleBar` 与 `MenuId.MenubarViewMenu`，并通过 `f1: true` 进入 Command Palette。
这些 UI 入口最终执行同一个 Command，不复制业务实现。

`MenuId` 不是：

- ❌ 一个已经创建好的菜单或 Toolbar。
- ❌ DOM element ID 或 CSS selector。
- ❌ 服务定位器、模块 RPC 或通用 event bus。
- ❌ 权限边界；隐藏或禁用 action 不能替代 Command 执行时的业务校验。
- ❌ action 的选中态样式 owner。

内建的公共槽位应优先使用 `MenuId` 上已有的静态实例。需要新增共享槽位时，定义一次明确
导出的 canonical 实例；跨模块按字符串取得同一槽位时使用 `MenuId.for(identifier)`。
不要在多个模块里重复 `new MenuId("same.id")`：构造器会拒绝重复 ID。

## 注册操作（Action）

内建、静态加载的功能优先使用 `Action2`。一个声明可以统一注册 Command、一个或多个
Menu placement、快捷键和 Command Palette 入口：

```ts
import { Action2, MenuId, registerAction2 } from "../../../../platform/actions/common/actions.js";
import type { ServicesAccessor } from "../../../../platform/instantiation/common/instantiation.js";
import { PanelVisibleContext } from "../../../common/contextkeys.js";
import { IWorkbenchLayoutService } from "../../../services/layout/browser/layoutService.js";

registerAction2(class TogglePanelAction extends Action2 {
  constructor() {
    super({
      id: "workbench.action.togglePanel",
      title: "Show Panel",
      toggled: {
        condition: PanelVisibleContext.isEqualTo(true),
        title: "Hide Panel",
      },
      menu: [
        { id: MenuId.TitleBar, group: "navigation", order: 9 },
        { id: MenuId.MenubarViewMenu, group: "2_appearance", order: 11 },
      ],
      f1: true,
    });
  }

  override run(accessor: ServicesAccessor): void {
    const layout = accessor.get(IWorkbenchLayoutService);
    if (layout.isPartVisible("panel")) layout.hidePart("panel");
    else layout.showPart("panel");
  }
});
```

`keybinding` 可以声明一项，也可以声明多项各自拥有 `when`、参数、来源和优先级的独立规则；同一规则的等价备用按键继续使用 `secondary`。不要为了让不同上下文共享一个 Command 而复制 Action 类。

静态 contribution module 可以让该注册随当前 JavaScript realm 存活。动态功能必须保存并
释放 `registerAction2()` 返回的 `IDisposable`。如果任一步注册失败，
`registerAction2()` 会释放此前已完成的注册，不留下半注册状态。
同一个 action 的多个 Menu placement 与 F1 入口会一次写入 Registry；Menu 的监听者在
注册和释放时各收到一次完整的变化事件。

### 动态添加位置

Command 已经存在，只需要动态改变 UI 位置时，可以直接使用 `MenuRegistry`：

```ts
const registration = MenuRegistry.appendMenuItem(MenuId.EditorTitle, {
  command: {
    id: "editor.action.preview",
    title: "Open Preview",
  },
  when: EditorHasPreviewContext,
  group: "navigation",
  order: 20,
});

// contribution 生命周期结束时
registration.dispose();
```

这段代码只注册 placement；`editor.action.preview` 仍必须由 Command 系统注册执行入口。
同一 owner 要同时添加多个位置时使用 `appendMenuItems()`。每次注册都有独立的释放身份，
即使复用了同一个 contribution 对象，释放时也只移除对应位置。

### 声明子菜单（Submenu）

Submenu 自己也是一个 `MenuId`，父菜单只贡献一个指向它的入口：

```ts
const RefactorMenu = MenuId.for("EditorRefactor");

const submenuRegistration = MenuRegistry.appendMenuItem(MenuId.EditorTitle, {
  title: "Refactor",
  submenu: RefactorMenu,
  group: "1_modification",
  order: 10,
});

const itemRegistration = MenuRegistry.appendMenuItem(RefactorMenu, {
  command: {
    id: "editor.action.rename",
    title: "Rename Symbol",
  },
  order: 10,
});
```

默认情况下，解析后为空的 submenu 不会出现；调用方显式传入
`preserveEmptySubmenus: true` 时才保留。循环引用会在解析时抛出错误。

子菜单入口需要图标时，在 `ISubmenuItem.icon` 中声明。解析后的 `SubmenuItemAction`
携带该图标，工具栏使用与其他图标操作相同的布局。

## 条件语义

下面几个字段看起来相似，但 owner 和效果不同：

| 字段                   | 判断对象                  | 当前效果                                                                             |
| ---------------------- | ------------------------- | ------------------------------------------------------------------------------------ |
| placement `when`       | 这个位置                  | 条件不满足时，该 action 不出现在这个 `MenuId` 中                                     |
| command `precondition` | 这个 Command action       | action 仍可出现，但 `enabled` 为 `false`                                             |
| command `toggled`      | 这个 Command action       | 解析为 `checked`，并可替换 checked 时的 title、tooltip、icon                         |
| keybinding `when`      | 这个快捷键入口            | 与 `precondition` 合并后决定快捷键是否匹配                                           |
| `f1: true`             | Command Palette placement | 自动贡献到 `MenuId.CommandPalette`；当前以 `precondition` 作为该 placement 的 `when` |

`when` 和 `precondition` 都只是 UI/输入层规则。Command 不能假设所有调用都来自该 Menu，
仍需在执行路径中维护业务不变量和权限边界。

`toggled` 只生成语义状态。控件会并行投影 `.checked` 与 ARIA 状态；是否高亮以及具体皮肤由
Toolbar/Button 等呈现层负责，详见
[`ui-styling-ownership.md`](ui-styling-ownership.md)。

## 分组与排序

`MenuService` 当前按以下顺序解析 contribution：

1. 用 placement `when` 过滤。
2. 先按 `group` 排序：`navigation` 最前，无 group 最后，其余按名称排序。
3. 同一 group 内按 `order` 升序。
4. `order` 相同时按 title 排序。
5. 递归解析 submenu。

`MenuWorkbenchToolBar` 默认按以下规则呈现 group；host 可以通过 `toolbarOptions` 指定
primary group、内联 submenu 和 primary separator：

| Group                 | 当前 Toolbar 呈现                                      |
| --------------------- | ------------------------------------------------------ |
| `navigation`          | primary action，直接显示                               |
| 其他 group 或无 group | secondary action，以 separator 分组后进入 More Actions |

因此 `group` 既参与稳定排序，也会影响菜单型 Toolbar 的 primary/secondary 布局。不要仅为
得到某种 CSS 外观随意使用 `navigation`；它表达的是主要、直接可达的 action。

## 宿主如何消费 MenuId

Host 只选择槽位，不收集功能模块：

```ts
const toolbar = new MenuWorkbenchToolBar(
  container,
  menuService,
  contextMenuService,
  MenuId.TitleBar,
  { presentation: "inherit-foreground" },
);
```

`MenuWorkbenchToolBar` 会：

1. 通过 `menuService.createMenu(menuId, contextKeyService?)` 创建当前 context 下的可观察视图；Editor group 等拥有 DOM scope 的 host 传入自己的 scoped context service。
2. 调用 `menu.getActions()` 获得分组后的 runtime actions。
3. 将 `navigation` 投影到 primary，其余 group 投影到 secondary。
4. 在 Menu Registry 或 Context Key 变化时重新解析和渲染。
5. 点击 `MenuItemAction` 时通过 `CommandService.executeCommand()` 执行同 ID Command。

Titlebar 因而只依赖 `MenuId.TitleBar`，不需要知道 Toggle Panel 是哪个模块注册的；Panel
模块也不需要取得 Titlebar 实例。MenuId 是二者之间稳定、低耦合的组合边界。

## 什么时候使用哪一层

先判断谁提供 action，再判断是否需要把它们分成行内操作和 More Actions。

| 组件                   | 什么时候用                                                                                            | 谁提供 action                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `MenuWorkbenchToolBar` | 工具栏消费一个菜单贡献槽位。适合多个模块贡献操作，或使用 Context Key 声明操作的显隐、可用和选中状态。 | 宿主传入 `MenuId` 和适用的 context。组件拥有 `IMenu` 的生命周期，将菜单分组映射为 primary/secondary，并自动刷新。         |
| `WorkbenchToolBar`     | Workbench 或 Sessions 的宿主已经知道要显示哪些操作，并需要标准工具栏。                                | 宿主调用 `setActions(primary, secondary)`。组件为普通 `IAction`、`MenuItemAction` 和 `SubmenuItemAction` 选择对应的呈现。 |
| `ToolBar`              | 通用 UI 控件需要 primary/secondary 编排、More Actions 或按可用宽度处理溢出。                          | 宿主在构造时传入弹层 provider，通过 `setActions(primary, secondary)` 提供基础 `IAction`。Quick Input 标题区使用这一层。   |
| `ActionBar`            | 组合控件只需要直接排列一组 action，并复用方向键和焦点管理。                                           | 宿主提供一组 `IAction`。例如搜索框内的大小写、全词和正则选项。                                                            |

`ToolBar` 内部用 `ActionBar` 排列操作。`WorkbenchToolBar` 继承 `ToolBar` 并适配平台 action，
`MenuWorkbenchToolBar` 再接管菜单数据的解析和刷新。常驻工具栏使用 `role="toolbar"`，
它的按钮可以打开菜单。按钮能打开菜单这件事本身与 action 来源无关。

动作菜单通过共享下拉控件或上下文菜单委托指定 `menuWidth: 'content'`，使菜单和子菜单
按内容定宽。默认模式采用宿主的菜单最小宽度。

Workbench Part、View 或 Contribution 需要标准工具栏时，按 action 来源选择
`WorkbenchToolBar` 或 `MenuWorkbenchToolBar`。后者通过菜单贡献和 Context Key 更新内容，
由它自己管理 action 列表。

Agents Window 的 **Projects 标题行**使用 `MenuWorkbenchToolBar`。Code 消费
`Menus.SidebarSessionsHeader`，Chat 消费 `Menus.ChatSidebarHeader`。筛选或排序入口与
`Add folder…` 都在菜单中声明。侧栏负责整行悬停时显示工具栏，并在打开筛选或排序菜单时
读取当前列表状态。下方的 **Chat 会话行**使用 `WorkbenchToolBar`，行组件根据当前会话
直接提供「置顶 / 取消置顶」和「更多」操作。

Titlebar、Editor title、Chat title 与 Terminal title 当前都使用
`MenuWorkbenchToolBar`。Terminal 拥有 `MenuId.TerminalTitle`，其 profile、New、Relaunch
与 Kill action 注册为 Command + Menu contribution；profile 使用自定义 action view item
保留原生选择控件，显隐与 enablement 由 Terminal Context Key 投影。

## 弹层打开时的焦点

打开时聚焦哪里由弹层用途决定，不能给所有菜单统一预选首项。焦点、高亮和
`checked` 是不同状态：高亮表示当前导航位置，`checked` 表示已保存的选择。

| 用途                         | 初始焦点                                                 |
| ---------------------------- | -------------------------------------------------------- |
| 齿轮、更多操作、右键命令菜单 | 默认聚焦菜单容器；调用方明确请求首项时才聚焦首个可用动作 |
| 模型、模式等单选菜单         | 聚焦当前选项；当前选项不在菜单中时只聚焦容器             |
| 代码动作、粘贴方式等候选列表 | 有当前选项时优先聚焦它，否则可预选首个可用候选           |
| 命令面板                     | 焦点留在搜索输入，结果列表可以预选第一项                 |

Base `Menu` 负责导航和焦点呈现，`ContextMenuHandler`、`ActionList` 和各选择器
负责各自的打开策略。菜单出现在静止的鼠标下方时不改变导航位置，也不展开子菜单；
实际移动、点击和键盘操作才改变这些状态。

## 生命周期与失败语义

- `MenuRegistry` holds command metadata and menu placements for the current JavaScript realm. Dispose dynamic registrations with their owner. Explicit Command Palette placements take precedence over implicit entries for both the command and its alternate.
- `MenuService.getMenuActions(id, contextKeyService, options)` resolves one snapshot. Use `createMenu(id, contextKeyService, options)` when a host needs to observe changes. Both default to the window context when the caller omits the scope.
- `IMenu.onDidChange` reports structural, enablement and toggle changes. Language changes and visibility preferences trigger structural updates. Pass `emitEventsForSubmenuChanges: true` when the host renders nested actions. Notifications are synchronous unless the caller supplies a positive `eventDebounceDelay` in milliseconds.
- Menu lookups return copies. Empty submenus are omitted unless the caller requests them. Cycles raise an error.
- `CommandService.executeCommand()` propagates execution errors to its caller.

## 禁止的耦合方式

- ❌ Titlebar 为了显示 Panel action 而直接 import `TogglePanelAction` 并手工构造按钮。
- ❌ 功能模块直接查询 Titlebar DOM 后插入 action。
- ❌ 只注册 Menu placement，却没有注册相同 ID 的 Command 执行入口。
- ❌ 把 `when` 或 `precondition` 当成安全校验。
- ❌ 用 `MenuId.id` 拼 CSS selector 或作为视觉 variant。
- ❌ 在 host CSS 中根据某个 Command ID 重写通用 Toolbar/Button 的内部 checked 样式。
- ❌ 在多个模块中重复构造同名 `MenuId`。
- ❌ Workbench Part、View 或 Contribution 直接构造 base `ToolBar`，绕过 platform action
  适配。
- ❌ 调用方对 `MenuWorkbenchToolBar` 调用 `setActions()`；它的 actions 只能来自构造时
  指定的 `MenuId`。
- ❌ 因为类名包含 `Menu` 就把常驻 Toolbar 设置为 `role="menu"`；只有弹出的菜单容器和
  菜单项使用 `menu` / `menuitem`。

## 当前实现状态

The [menu audit](research/menu-vscode-alignment-audit.md) records the upstream
revision, intentional differences and coverage of keyboard and pointer behavior.

| 能力                                                     | 状态     |
| -------------------------------------------------------- | -------- |
| 一个 Action 统一注册 Command、Menu、Keybinding 和 F1     | ✅       |
| 一个 Command 贡献到多个 MenuId                           | ✅       |
| Context 驱动 visibility、enablement、checked             | ✅       |
| Group/order 排序与递归 Submenu                           | ✅       |
| Registry 与 Context 变化后刷新 Menu-backed Toolbar       | ✅       |
| Submenu 循环检测和空 Submenu 策略                        | ✅       |
| `ToolBar → WorkbenchToolBar → MenuWorkbenchToolBar` 分层 | ✅       |
| Terminal title actions 接入 `MenuId.TerminalTitle`       | ✅       |
| 只通知受影响 MenuId 和相关 Context Key                   | ✅       |
| 每个 MenuId 的显式 owner catalog                         | 尚未完成 |
| 每个 Toolbar 自定义 group 到 primary/secondary 的策略    | ✅       |

### 当前限制

`MenuId` 的 owner 目前主要依赖静态定义和命名，没有独立 catalog。新增槽位时必须由
实际消费它的 host/domain 拥有并导出。

### Menu rows in the Agent Window

Commands supply their checked state, shortcut and optional `IAction.menuHint`. A single-choice submenu can set `isSelection: true` on its contribution. `SubmenuItemAction` then reads the checked child's label from the resolved actions. File List Position and File Tree Position use this convention. A submenu that groups independent toggles has no single current value.

On a toolbar, a single-choice submenu uses a `SelectBox` and runs the selected command with the toolbar context. In a popup, the same submenu shows the current value beside its title.

Use `MenuRegistry.appendMenuGroup(menuId, { group, title })` to label a group. Browser menus associate the header with its items for screen readers. System menus display a disabled label. An explicit `new Separator(title)` overrides the contributed title for that group.

The shared [Menu](../src/ash/base/browser/ui/menu/menu.design.md#agent-window-menu-rows) positions these elements. Command rows own the checkmark and submenu triggers own the chevron. Features supply values through the action, including `menuDescription` for wrapping text below the label. They leave indicator slots, shortcut typography and spacing to the shared presentation.

Chat and Code opt in through the window's context view service and theme. Context menus and dropdowns inherit the host placement. A widget that constructs a `Menu` directly passes the host's `menuIconPlacement` through to `iconPlacement`. The standalone IDE retains its defaults.

[ActionList](../src/ash/platform/actionWidget/browser/actionList.ts) supplies filtering, selection, shortcuts, hover text and accessible descriptions. Ordinary Agent Window commands use the same menu renderer even when they have row tooltips. Detail pickers, multiselect lists, switches and headers keep their specialized behavior. A custom view item should own only the interaction that needs it, such as a search input or a toolbar embedded in one row.

### Menu dismissal and command telemetry

`DropdownMenu` uses `contextViewMenuCloseAnimation` when motion is enabled. Other browser menus can opt in with `closeAnimation`. Dismissal immediately releases input, restores focus where appropriate and calls `onHide`. The host keeps the inert rendering until the animation ends or another view replaces it. System menus own their visual transitions.

Browser and system menus report registered commands through `ITelemetryService` as `workbenchActionExecuted` with the command ID and source `contextMenu`. Set `skipTelemetry` when the action runner already reports the command. A toolbar or button bar with a `telemetrySource` and telemetry service does this for its dropdowns. Instance action IDs can contain resource names and are excluded.

### Toolbar customization

Set `isSplitButton: true` to pair the first command with a dropdown. Set `isSplitButton: { togglePrimaryAction: true }` on a menu-backed toolbar to remember the last dropdown command in the workspace. With `primaryActionIds`, only the listed commands can become primary, including when run from another surface. Use `excludePrimaryActionFromDropdown` to omit the current primary command from the popup.

Opt in with `hiddenItemStrategy` on a persistent toolbar. The default, `NoHide`, leaves transient controls alone. `RenderInSecondaryGroup` moves hidden commands to More Actions. `Ignore` removes them and protects the last route to customization. Use `alwaysShownItems` for mandatory controls. A submenu can also declare `isAlwaysShown`.

The menu service records exceptions to `isHiddenByDefault` per profile, source menu and command or submenu ID. Reset Menu restores the source menus of inlined actions too. Reset All Menus (`menu.resetHiddenStates`) clears menu visibility preferences for the profile. Temporary overflow never writes a preference.

Use `overflowBehavior.maxItems` to cap the primary group before measuring available width. Exempt commands count toward the cap and stay in the group. Pinned trailing controls have their own slots. For width-based overflow, see the [toolbar layout guide](../src/ash/base/browser/ui/toolbar/toolbar.design.md).

Set `configureKeybinding` to expose the keyboard shortcuts editor when available. Right-click, the Context Menu key and Shift+F10 use the same actions. Supply `contextMenu` for registered groups or `getContextMenuActions` for host-specific actions. Manual toolbars receive the corresponding services through options.

Menu-backed toolbars publish `onDidChangeMenuItems` after applying the latest pending update. An open dropdown or an active pointer gesture retains its original controls and menu until dismissal or activation. Hosts can call `refresh()` to flush an optional debounce delay.

## 扩展原则

后续扩展 Menu 系统时保持以下不变量：

1. Command 是可执行行为的唯一 canonical ID；Menu placement 不复制实现。
2. MenuId 由消费该位置的 host/domain 拥有，不由某个偶然的首个 contributor 拥有。
3. Base UI 不得反向依赖 Workbench Menu 系统；`platform/actions` 负责把 Workbench
   contribution 适配为 base `IAction`。
4. Context Key 负责 UI 策略投影，不替代业务校验。
5. Group 表达 action 组织语义，不表达 CSS 皮肤。
6. 视觉差异通过控件 presentation 和 token 解决，不污染 MenuId 或 Command。
7. 新增能力必须区分当前实现、已决定但未实现的 proposed work 与潜在方向。
8. `WorkbenchToolBar` 只接收调用方 actions；MenuId 监听与刷新只能由
   `MenuWorkbenchToolBar` 拥有。

## 审查清单

- 这是一个可执行行为，还是一个 UI 位置？
- Command 是否只注册一次，并由所有 UI 入口复用？
- MenuId 是否由消费该位置的 host/domain 拥有？
- Toolbar 的 action 来源是 `MenuId`，还是调用方拥有的 action 列表？
- Workbench 产品代码是否直接构造了 base `ToolBar`？
- 是否错误地对 `MenuWorkbenchToolBar` 调用了 `setActions()`？
- 常驻 action 区域是否保持 `role="toolbar"`，仅弹出菜单使用 `menu` / `menuitem`？
- `when`、`precondition` 与 `toggled` 是否使用了正确语义？
- group 是否表达真实组织关系，`order` 是否只在同组内比较？
- 动态注册是否随 owner 释放？
- Command 执行路径是否仍维护业务不变量和权限校验？
- 样式是否留在对应控件，而不是写进 Menu/Command 层？
- 文档与代码是否明确区分当前能力和后续方向？
