# Agent Window Mods

The [background guide](https://chogng.github.io/ash-docs/docs/customize/themes.html) covers `/theme` and the
[Mod tutorial](https://chogng.github.io/ash-docs/docs/extensions/first-mod.html) walks through a working extension.
The [SDK](../../sdk/typescript/README.md) and [built-in scenes](../../extensions/theme-examples/package.json)
describe the current interface. The proposal below describes additional capabilities.

## Current implementation

[Theme creation](../../crates/skills/assets/ash-theme-creator/SKILL.md) returns
a preview card. The [recipe parser](../../src/ash/sessions/contrib/mods/browser/themes/themeRecipe.ts)
accepts bounded declarative values. Invalid or incomplete blocks render as code.
Only an explicit action persists a validated recipe. A `mods.theme` question
preview has no action buttons. [Scene packs](../../crates/skills/assets/ash-mod-creator/SKILL.md)
may preview inline art in chat without installing a package or registering commands.
Applying a draft saves the chosen scene. **Add all to themes** saves the pack
without applying it. The picker can select themes named `off` or `inherit`.
The slash command reserves those words for disabling or resetting a background.

Ash Light, Ash Dark and scenes share [one palette function](../../src/ash/workbench/contrib/sessions/common/theme.ts).
Each built-in scene supplies a fixed foreground and background. The
[scene renderer](../../src/ash/sessions/contrib/mods/browser/themes/sceneBackdrop.ts)
applies derived colors to the covered pane or window layout and restores
the previous values when the preview ends.

For packaged images, the host decodes the still before previewing or saving.
If decoding fails, the previous preference remains in effect and the picker
allows another attempt. A broken optional layer leaves the other layers visible.

The saved project and mode pair takes priority over a project, then a mode,
then the global choice. A named project belongs to one mode. An explicit
`--mode` selects the project list used for completion and lookup. The picker
offers the current project's own mode. Ambiguous project identity falls back to the mode.
An explicit off value suppresses inheritance. The focused project controls a
window-wide background. Content-only backgrounds stay inside their panes.

### 扩展作者

在 `package.json` 声明 `contributes.mods`。每包最多 16 个 Mod，每个 Mod 声明唯一的 `id` 和 `apiVersion: 1`。纯场景包提供 1 到 32 个 `scenes`，可选 `gallery`，无需脚本。交互式 Mod 声明 `commands`，可以省略场景。两种命令声明互斥。

#### 加载与授权

- 内置扩展在 `extensions/<name>/package.json` 声明 `ashUiTargets: ["agents"]` 和 `browser` 入口。修改后运行 `node build/builtin/extensions.ts`，用新构建的 Agent Window 验证。
- 第三方包参考 [mod-slots](../../examples/extensions/mod-slots)。同一目录放置 `plugin.json`、`package.json` 和 `extension.js`。在插件清单声明 `javascript`、Ash API、启动激活和 `dataChannel`。使用「从工作区安装扩展」选择工作区相对路径，在本地扩展管理中审核并授权执行，再启用插件。Node 插件能在本地执行代码，只应授权可信来源。运行 `/slot-demo`，点击加一，确认只有一个计数器在原位更新。
- [后端目录](../../crates/app-server/src/server/plugin_extension_sources.rs)提供运行时 ID 和包摘要。主线程要求这两项都与已就绪的扩展匹配。只有声明数据的包无法获得可执行回调。禁用、撤权或替换包后释放旧命令和面板。下载脚本、向聊天粘贴代码或仅声明 `browser` 都不会启动第三方 Mod。

#### 在输入框上方放置面板

在扩展的 `activate` 中调用 `mods.register(id, on => …)` 同步绑定处理函数。默认使用输入框上方的 `abovePrompt`。每次只显示一个前台面板，后续回调可以原位更新或替换它。主题选择器始终使用该位置，范围菜单只决定背景应用到哪里。示例见 [ash-mod-creator](../../crates/skills/assets/ash-mod-creator/SKILL.md)。

和 [Claude 的官方示例](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/theme-examples/hooks/register.tsx#L966-L972)相比，Ash 固定了桌面端主题卡片的位置。Claude 的 `$.ui.place({ id })` 先尝试插入对话记录，无法放置时在 `AbovePrompt` 绘制卡片。[Claude 的渲染位置表](https://code.claude.com/docs/en/plugins/mods/reference#render-sites)还区分各客户端支持的其他控件。

| 事件          | 能力                                                                                                                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activate`    | 调用 `$.command.register({ name, description, parameters, runOnAccept })` 注册清单 `commands` 中的名字。每个 Mod 最多 16 个命令。开启 `runOnAccept` 且没有必填项时，确认无参数命令可直接运行。                               |
| `command.run` | 按 `{ command }` 过滤，`e.args` 是去掉首尾空白的参数。调用 `$.ui.place({ id, kind: 'band', title, text, actions })` 显示纯文本和至多八个按钮。用 `kind: 'scenes'` 和 `source: 'mod' 或 'all'` 打开宿主选择器，`query` 可选。 |
| `ui.action`   | 按 `{ id }` 过滤，`e.action` 是被点击的按钮 ID。再次调用 `$.ui.place` 可更新或替换当前面板。`$.ui.close({ id })` 关闭当前面板。                                                                                              |
| `ui.dismiss`  | 用户关闭面板时收到 `{ id }`，可清理临时状态。此回调不能重新打开面板。                                                                                                                                                        |

**参数补全**使用原生命令和 Mod 共用的[解析器](../../src/ash/workbench/contrib/chat/common/slashCommandParameters.ts)。例如[计数器](../../examples/extensions/mod-slots/extension.js)声明了位置参数 `start` 和命名选项 `step`，执行 `/slot-demo 5 --step 2` 后，`command.run` 收到 `e.params.start === "5"`、`e.params.step === "2"` 和原始参数串 `e.args`。未声明参数的旧命令沿用原始参数串。

每条 Mod 命令最多声明 16 个参数。名称以小写字母开头，其余可用小写字母、数字和短横线。位置参数按声明顺序匹配，必填项在前，最后一个可用 `rest: true` 收集剩余文字。命名参数用 `kind: 'option'`，每项接收一个值。用 `required: true` 标记必填项。每项 `choices` 最多返回 128 个互不重复的纯文本值，每个值最多 128 个字符。候选仅用于提示，业务校验由命令处理函数完成。

固定候选用数组。只依赖前置参数时，用同步或异步函数 `choices(params, token)`，由输入框在本地筛选候选。需要关键词搜索时，用 `choices: { search(query, params, token) { … } }`。例如输入 `/slot-demo 5 --step tw`，搜索回调收到 `query === 'tw'` 和 `params.start === '5'`。Mod 可按别名、拼音或外部索引返回匹配的值。输入框保留返回顺序，允许显示不含原关键词的候选，例如 `2`。

两种回调都可能在提交之前执行。函数留在扩展宿主中。主线程只向注册该命令的 Mod 提供前置参数，只有声明了 `search` 的参数会额外传入当前值开头到光标的内容。该内容保留大小写，解析外围引号和转义。光标后的文字、聊天记录和附件不会随请求发送。

空关键词会立即查询初始候选。非空关键词在停止输入 200 毫秒后查询。异步回调应在等待后检查 `token.isCancellationRequested`。没有匹配项时返回空数组。取消、超时（最多两秒）、卸载或返回值不合法时，宿主丢弃结果。补全请求不能放置面板或触发命令执行。

[扩展宿主](../../resources/extension-host/ash.js) 收集回调结果，[主线程](../../src/ash/workbench/api/browser/mainThreadMods.ts) 复核包身份、命令白名单和控件字段。每次交互最多一次界面变更。此通道只传递已注册的位置名、命令参数和控件事件，省略对话正文、会话标识和附件。切换目标或卸载时，宿主撤下旧面板，丢弃过期结果。聊天中的 JSON 草稿不能运行回调。

#### 给其他工具指定位置

作者可用 `$.ui.slots` 查询已注册的名称，在 `kind: 'band'` 的声明中指定一个固定 `slot`。位置由工具用途决定。用户无需挑选位置。使用 F1「关闭所有 Mod 面板」可撤下当前视图。

| 插槽                                        | 行为                                                                                                                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `abovePrompt`                               | 默认位置。支持交互卡片和场景选择器。                                                                                                                                                         |
| `besidePrompt`、`belowPrompt`、`statusLine` | 输入框旁、输入框下方、底部状态行。                                                                                                                                                           |
| `pane`、`sidebar`、`titlebar`               | 当前分屏右侧、主侧栏、标题栏。窄分屏中的右侧面板和输入框旁控件会移到输入框上方。                                                                                                             |
| `transcript`                                | 对话区末尾的临时行，位于虚拟消息列表之外，不写入历史。                                                                                                                                       |
| `toast`、`underlay`                         | 短暂通知、仅装饰的底层文字。底层不支持按钮。                                                                                                                                                 |
| `host.*`                                    | 工作台通过 [IModSurfaceService.registerSlot](../../src/ash/workbench/services/extensions/browser/modSurface.ts) 注册挂载和释放逻辑。插件只提交名称与结构化数据，不能传入 DOM、选择器或脚本。 |

#### 场景字段

| 字段          | 当前支持的内容                                                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`、`label` | Mod 和场景 ID 以小写字母或数字开头，允许短横线，最长 64 字符。场景名称最长 100 字符，可使用 `package.nls.json` 和 `package.nls.zh-CN.json`。                                                                       |
| `gallery`     | 可选的 `{command, title}`。命令不带斜杠，使用小写英文、数字和中间短横线。命令已被占用时保留原命令，场景仍可从 `/theme` 访问。卸载或重新加载扩展时同步释放注册。                                                    |
| `coverage`    | 必填，和 `label` 同级。指定场景的默认覆盖范围，只接受 `content` 或 `window`。内联绘制和 PNG 均支持。宿主决定挂载位置。                                                                                             |
| `colors`      | Optional [scene colors](../../sdk/typescript/README.md#scene-colors). Supply both `foreground` and `background` as opaque `#RRGGBB` values. Omit the pair to follow the active window theme.                       |
| `art`         | 内联绘制参数。直接复用[绘制校验](../../src/ash/workbench/services/extensions/common/modArtwork.ts)，可在 1200 × 720 坐标系中叠加最多六条独立移动的矢量路径，含填色、透明度、移动距离和周期。与 PNG 字段互斥。      |
| `still`       | 选择 PNG 模式时必填的包内静态 PNG 相对路径。单文件最多 4 MiB，每边最多 4096 像素，场景各不同图片合计最多 8,388,608 像素。                                                                                          |
| `motion`      | 可选。指定 `kind: "drift"` 和横向无缝重复的 `layer` 图片。                                                                                                                                                         |
| `sprites`     | 可选，最多两层。每层的 `layer` 横向排列 1 到 8 帧方形图案，`frames` 指定帧数。`x`、`y` 指定中心位置百分比，`width` 为视图宽度的 1% 到 20%，`travel` 为沿纵向移动的距离，以视图宽度的百分比表示，范围为 −30 到 30。 |
| `periodMs`    | 漂移和每个精灵各自指定，取 10000 到 300000 的整数。精灵在该时长内完成单程移动，随后反向移动。                                                                                                                      |

### Window integration

[Mod registration](../../src/ash/sessions/contrib/mods/browser/mods.contribution.ts)
connects three window-scoped components.

- [ModSurfaceService](../../src/ash/sessions/contrib/mods/browser/modSurfaceService.ts)
  resolves pane targets, mounts bands and orders foreground requests. A later
  picker or panel supersedes an earlier pending foreground request.
- [ConversationScenes](../../src/ash/sessions/contrib/mods/browser/themes/conversationScenes.ts)
  reads validated scenes from the extension catalog and manages the picker,
  chat previews and saved preferences. Scene IDs include the source, extension,
  Mod and scene. [SceneBackdrop](../../src/ash/sessions/contrib/mods/browser/themes/sceneBackdrop.ts)
  releases animations and image URLs when a scene is replaced or removed.
- [HomeEffectController](../../src/ash/sessions/contrib/mods/browser/effects/homeEffectController.ts)
  selects one built-in effect and mounts it on the active new chat. Closing a
  Mod panel leaves the effect running.

### Shared animation runtime

Each animated surface owns a [ModAnimationHost](../../src/ash/sessions/contrib/mods/browser/animation/modAnimationHost.ts)
for its slot. The host observes size and visibility, translates pointer coordinates
and releases capture on suspension. The feature chooses the slot, supplies its
layout and decides when to mount. [HomeEffect](../../src/ash/sessions/contrib/mods/browser/effects/homeEffect.ts)
adds the composer bounds, title bar toggle and editing hints.

The [canvas mount](../../sdk/builtin-mod/animationCanvas.ts) transfers a canvas and a
private port to a [Worker surface](../../src/ash/workbench/api/worker/modAnimation/animationSurface.ts).
Each managed renderer owns its clock, drawing budget and optional alternate canvas.
The host can reserve a rectangle to mask. An animation with the base
`ModAnimationLayout` can draw across its entire canvas. Each new feature still
needs its own contribution and admission rules.

### Registration and tests

The [manifest validator](../../src/ash/workbench/services/extensions/common/extensionManifest.ts)
registers the `mods` extension point. The [SDK](../../sdk/typescript/index.d.ts)
defines `ModContribution`, `ModScene`, `ModArtwork` and `ModPathLayer`.
Declarative scene packs require no extension process.

Run `pnpm test:unit --runGlob 'src/ash/sessions/contrib/mods/test/browser/*.test.js'`
to refresh the built-in catalog and check the window integration.

## 产品决策（后续提案）

Mod 是 Plugin 为对话提供的一组能力。安装、来源、升级和禁用沿用 [Extensions](../editor-extensions.md#extensions-的产品层级)。用户在 Plugins 里找到它，在具体对话里使用它。一个包可以同时提供 Skill、连接器和 Mod，只有一份安装记录。

先用三个实际需求划定边界。

| 用户想做什么                                   | 扩展提供什么                       | Ash 负责什么                                   |
| ---------------------------------------------- | ---------------------------------- | ---------------------------------------------- |
| 给一个项目换上海面动画，另一侧分屏保留默认外观 | 场景文件、配色与静态画面           | 预览、选择范围、绘制、暂停和恢复               |
| 在输入框上方显示本轮工具完成数，点开查看详情   | 状态条和侧栏的布局、按钮行为       | 筛选事件、核对会话身份、绘制控件、管理焦点     |
| 运行写操作前提示检查影响范围                   | 对具体操作的风险说明或更严格的建议 | 确定执行对象、计算最终策略、展示审批和执行操作 |

**第一项可以独立发布。** 第二项要求受授权的扩展进程。第三项要求在执行端做决定，即使窗口关闭也不能丢掉策略。用户只想换背景时，不应被要求允许扩展读取文件、联网或读取对话。

## 用户如何使用

1. 从 Extensions 安装场景包。详情列出发布者、作用窗口、包含的场景、是否运行代码、可见数据及来源。安装不会改变当前会话。
2. 在 Agent Window 输入 `/theme` 或从外观设置打开「浏览动态主题」，选择全局、Chat、Code 或项目范围。
3. 键盘移动时临时预览当前窗口，确认才保存。Esc、关闭、切换目标或失去授权都取消预览。预览只加载已验证的场景资源，不启动扩展。保留草稿、滚动位置和原焦点。保存失败时回到已生效值。
4. 「沿用上级」删除当前范围的选择，「关闭背景」在当前范围明确禁用。打开「管理扩展」可以独立隐藏某个状态条、撤销数据授权、停用整个包或查看诊断。

场景选择器在 Chat 和 Code 都可用。仅 Code 支持的操作在 Chat 隐藏，命令 ID、快捷键、Slash 和按钮触发时都重新核对当前入口、目标和权限。不为只读导入或仅支持回复的输入框增加提交命令的能力。

## 复用的基础设施和新增职责

```text
Extensions 安装与授权 → 已启用的包快照
  ├─ 声明式场景 → 校验资源 → 会话视图 → 静态画面或背景 Worker
  └─ 可执行入口 → 扩展宿主 ⇄ 窗口注册桥 ⇄ 会话视图中的原生控件

工具请求 → 执行端检查与审批 → 实际执行 → Core 提交事实
Core 已提交事实 → App Server 筛选并汇总 → 获准的扩展订阅
```

| 层         | 已有入口                                                                                                                                                                                                                                          | 提议增加的职责                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 包与资源   | [Plugin 清单](../../crates/plugin/src/manifest/model.rs)、[激活快照](../../crates/app-server/src/server/plugin_extension_sources.rs)、[资源快照](../../crates/external-ext/src/packages/README.md)                                                | 解析 Mod 声明，校验类型、文件与授权范围，发布只读目录                          |
| 执行与授权 | [扩展运行时](../../crates/app-server/src/server/extension_host_runtime/)、[授权租约](../../crates/app-server/src/server/extension_host_runtime/authority.rs)、[宿主协议](../../crates/external-ext-protocol/src/lib.rs)                           | 将注册绑定到准确的包、宿主实例、连接和授权代次，限制每次调用                   |
| 会话事实   | [Thread 提交](../../crates/core/src/thread_controller.rs)、[生命周期接口](../../crates/ext/extension-api/src/lifecycle.rs)                                                                                                                        | 通过内部观察者投递已提交事实，由 App Server 形成可取消、可重建的有限投影       |
| 作者接口   | [SDK 类型](../../sdk/typescript/index.d.ts)、[宿主实现](../../resources/extension-host/ash.js)                                                                                                                                                    | 提供 `ash.mods` 的注册、渲染、事件、动作与释放。作者不接触 IPC、原始服务或 DOM |
| 窗口桥接   | [Chat 注册桥](../../src/ash/workbench/api/browser/mainThreadChatSessions.ts)、[扩展服务](../../src/ash/workbench/services/extensions/)                                                                                                            | 新增 `MainThreadMods`，核对运行实例与声明，向窗口公开已验证的贡献              |
| 窗口与布局 | [Agent Window 入口](../../src/ash/sessions/sessions.desktop.main.ts)、[网格](../../src/ash/workbench/contrib/sessions/browser/parts/sessionsGridContent.ts)、[SessionView](../../src/ash/workbench/contrib/sessions/browser/parts/sessionView.ts) | 由窗口装配选择器和策略。共享视图只提供可选挂载点、目标变更、可见性和释放通知   |

窗口策略放在 `src/ash/sessions/contrib/mods/`。从 Agent Window 入口注入可选适配器，保持 [Workbench 依赖方向](../../src/ash/sessions/LAYERS.md)。`ISessionsManagementService` 继续负责模型和路由，`ISessionsService` 负责可见及活动会话。Mod 以 observable 派生显示状态，不另存会话列表。独立 IDE 默认不挂载，CLI、TUI 和无界面运行不启动背景或 UI 扩展。

## 包格式与 SDK

沿用 [Agent Plugins 包](../plugins.md)和现有两条装载路径。`plugin.json` 中 `extensions["io.github.chogng.ash"]` 选择入口和目标窗口。入口目录的 `package.json` 新增 `contributes.mods[]`，每项一个包内唯一的 `id`。静态入口只接受场景。Rust 提供冻结的包快照，工作台解析场景声明。后续可执行入口可以声明事件、槽位与命令。

### 一个无需执行代码的场景

包根目录的 `plugin.json` 使用现有声明式入口。

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "tides",
  "version": "1.0.0",
  "displayName": "Tides",
  "extensions": {
    "io.github.chogng.ash": {
      "id": "studio/tides",
      "uiTargets": ["agents"],
      "compatibility": { "ash": ">=0.1.0" },
      "contributions": {
        "declarativeExtensions": [{ "id": "art", "path": "art" }]
      }
    }
  }
}
```

`art/package.json` 声明场景。资源路径相对该文件，`still` 为完整静态画面。`motion` 使用宿主提供的动画，其中 `drift` 表示图层按给定周期水平循环平移。示例省略两张 PNG。发布时应把兼容版本下限设为首个支持该协议的 Ash 版本。

```json
{
  "name": "tides",
  "publisher": "studio",
  "version": "1.0.0",
  "engines": { "ash": ">=0.1.0" },
  "contributes": {
    "mods": [
      {
        "id": "ocean",
        "apiVersion": 1,
        "scenes": [
          {
            "id": "lagoon",
            "label": "Lagoon",
            "coverage": "content",
            "still": "media/lagoon.png",
            "motion": {
              "kind": "drift",
              "layer": "media/ripples.png",
              "periodMs": 24000
            }
          }
        ]
      }
    ]
  }
}
```

静态包走现有 [declarativeExtensions 的装载路径](../../crates/app-server/src/server/plugin_extension_sources_tests.rs)。只允许清单列出的本地资源。拒绝绝对路径、目录逃逸、符号链接跳转、网络引用、嵌入脚本与未知渲染器。校验压缩大小、解码像素、图层总量、动画周期和数值范围。首版只接受单帧 PNG 和宿主动画参数，避免动图绕过「减少动态效果」。

后续可以为同一场景增加 `light` 和 `dark` 两套外观。每套只指定资源和有限的语义值，例如对话底色、消息气泡、强调色和面板不透明度。未指定的值继承 [Workbench 颜色主题](../../src/ash/workbench/services/extensions/common/extensionTheme.ts)。宿主为动态区设置稳定的阅读底色，校验正文、链接、选中态和焦点边框的对比度，失败时恢复原生颜色。场景不能更换全局主题、重写选择器或在输入区叠加控件。

### 一个显示工具进度的 Mod

可执行包参考 [Inspect 的入口声明](../../examples/extensions/inspect/plugin.json)。使用 `editorExtensions[]`、`api: "ash"`、`runtime: "javascript"` 和 `dataChannel`，按需激活。以下是它的 `package.json` 贡献片段。`facts` 逐项列出要读取的投影，`sites` 限制注册位置。

```json
{
  "contributes": {
    "mods": [
      {
        "id": "turn-meter",
        "apiVersion": 1,
        "sites": ["abovePrompt", "pane"],
        "facts": ["turn.toolCounts"],
        "commands": [{ "id": "show", "slash": "turn-meter" }]
      }
    ]
  }
}
```

以下 TypeScript 展示拟议的作者体验。宿主在订阅开始和计数变化时传入完整计数。渲染函数无需保存事件历史，按钮和命令走同一个动作。

```ts
import * as ash from '@ash/sdk';

export function activate(context: ash.ExtensionContext) {
  context.subscriptions.push(ash.mods.register('turn-meter', {
    render(view) {
      const counts = view.facts.turn?.toolCounts;
      if (!counts) return null;
      const summary = ash.mods.ui.text(`${counts.finished} / ${counts.started}`);
      if (view.site === 'pane') {
        return ash.mods.ui.column([summary, ash.mods.ui.text(`失败 ${counts.failed}`)]);
      }
      return ash.mods.ui.row([
        summary,
        ash.mods.ui.button({ key: 'details', label: '查看详情', action: 'show' })
      ]);
    },
    actions: {
      show(invocation) {
        return invocation.openPane();
      }
    }
  }));
}
```

`register` 返回可释放的注册。每次调用只取得本次目标的只读数据和取消信号。`openPane()` 由宿主绑定到触发它的视图和本扩展的面板，不能指定其他窗口。异步回调支持取消和超时。树里只有结构化数据与动作名，函数保留在扩展进程。公开 SDK 由宿主提供类型与实现，传输类型从协议源生成。示例不代表已有类型声明。

作者按需要实现以下回调。渲染只依赖快照，简单计数器不需要监听事件。

| 回调                      | 触发和输出                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| `onAttach(view)`          | 每个可见绑定建立时调用一次，返回随该绑定释放的资源。重新连接可能再次调用                             |
| `onEvent(change)`         | 只观察声明且授权的变化，如 `turn.phase` 从进行中变为结束。初次载入和重新同步只给快照，不伪造结束事件 |
| `render(view)`            | 读取当前位置、授权快照和本地状态，返回树或 `null`。禁止在绘制过程中提交动作或递归刷新                |
| `actions[id](invocation)` | 响应按钮或同名命令。可更改本地状态并调用 `invocation.invalidate()`，也可请求打开自己的面板           |

所有绑定都有独立的取消信号。先取消再释放 `onAttach` 返回的资源，整个注册销毁时清除剩余绑定。没有活动窗口的后台任务使用原有任务机制。可见性事件不表示 Thread 已开始或结束。

## 从加载到退出

### 发现、激活和版本

1. 安装后从同一代有效包快照构建目录。验证 `uiTargets`、包内唯一 ID、`apiVersion`、资源和请求能力。区分来源、包 ID、入口 ID 和 Mod ID，显示名不作为键。内置包、市场包和开发包经过同一套声明检查。
2. 静态场景只在预览或应用时读取。动态 Mod 在用户启用且首次需要已声明的位置、命令或事件时激活。依据 [现有按需激活逻辑](../../crates/app-server/src/server/extension_host_runtime/source.rs)增加精确到包和入口的调度，不能为了一个面板唤醒所有 `dataChannel` 扩展。
3. 可执行贡献注册到专用的 `agent.mods.v1` 通道。模仿现有 `chat.sessions.v1` 绑定声明、`runtimeId`、包摘要、`incarnation`、`activationGeneration` 和注册 ID。`dataChannel` 仅负责传输，不能凭通道名取得事件或 UI 权限。
4. 客户端报告支持的位置、元素、配色、动效和资源上限。双方取支持集合与授权的交集。必需能力缺失时停用该贡献并解释原因。可选动画缺失时显示静态画面。未知主版本不激活，新增可选能力先协商再发送。
5. 新版本先校验再切换。资源与代码不能跨代混用。升级遵循现有包摘要和重新授权规则。撤权先使租约、输入句柄和待处理请求失效，再移除画面、撤销订阅、停止 Worker、释放进程资源。回滚也要重新验证当前权限。关闭单个面板只释放该面板的订阅。

**开发体验。** 沿用扩展开发窗口，增加「验证 Mod」和「检查当前对话的 Mod」。前者静态列出入口、资源、数据、命令冲突和不支持的能力，后者显示当前视图的来源与失效原因。开发热重载也要分配新代次，保留主题选择和草稿。禁止从项目内任意脚本目录自动加载代码。

### 事件与交互

下表是逻辑消息。窗口与 App Server 复用 [扩展宿主接口](../../src/ash/platform/extensions/common/extensionHostApi.ts)，App Server 与扩展进程复用 [RequestContext](../../crates/external-ext-protocol/src/lib.rs)。新增的会话数据请求须经过 App Server 校验。核心提交回调不能等待窗口、插件或网络。

| 消息                | 方向                | 约束                                                                             |
| ------------------- | ------------------- | -------------------------------------------------------------------------------- |
| `attach` / `ready`  | 窗口 ⇄ 运行时       | 认证连接绑定视图实例、目标版本和能力集合，返回可用的注册与初始快照               |
| `facts`             | 事实所有者 → 订阅者 | 已获授权的会话、轮次、工具或用量摘要。按 Thread 保序，携带投影版本               |
| `render` / `tree`   | 窗口 ⇄ 扩展         | 只传目标位置所需的数据。响应回显请求序号，返回有限树、无变化或清空               |
| `action` / `result` | 窗口 ⇄ 扩展         | 只转发已显示控件的受限输入和动作句柄。结果可请求重新绘制、打开本包面板或报告失败 |
| `invalidate`        | 扩展 → 窗口         | 标记自己的某个实例过期。由宿主按可见性、负载和预算安排下一次渲染                 |
| `cancel` / `detach` | 宿主 → 扩展         | 取消一次操作或释放整个绑定。重复释放安全，旧响应不能恢复已关闭的 UI              |

**一次工具执行如何变成状态条。** [现有内部观察者](../../crates/ext/extension-api/src/lifecycle.rs)收到 `Started` 或 `Completed` 后，内部适配器投递有界通知。App Server 从已提交的工具记录按 Thread、Turn 和调用 ID 去重，计算已开始、已结束和失败数。失败计入已结束，挂起和中断按已有终态区分。扩展只能收到汇总值。用户打开详情不会触发新的模型请求。没有可信计数来源时隐藏该行，在诊断中说明原因，不用零代替。

先建立带水位的快照再消费之后的变化。可重连的投影单独编号，避免把无权读取的事件误判为缺口。重复版本丢弃，漏掉版本、积压溢出或断线时重取快照。已提交事件用于观察，不能重放点击、开面板或执行副作用。没有已提交事实的外部 Chat 来源只提供它明确支持的投影。

**完整身份。** 连接归属、包摘要、激活代次、进程实例和注册共同确定扩展。视图另有 `viewId` 和每次目标变化递增的 `bindingRevision`。一次绘制还带 `site`、`instanceId` 和单调序号。窗口在提交结果前同时核对这三层。发送给扩展的视图引用由宿主签发且不可换绑，作者不能传入任意 Session ID 读取数据。

**重绘与输入。** 每个可见实例最多有一个在途绘制。高频更新只保留最新快照，当前请求结束后最多补绘一次。换目标时直接取消。相同目标的普通更新超时可保留上次有效画面，权限或目标变化时必须立即清空。动作绑定已提交的树版本、控件键和当前租约。提交型动作按调用 ID 去重，超时后不自动重试。输入只来自本 Mod 的表单，不能旁听主输入框和全局键盘。

### 可用位置与冲突规则

| 位置                         | 多个 Mod 同时启用时                                       | 失败时                         |
| ---------------------------- | --------------------------------------------------------- | ------------------------------ |
| `backdrop`                   | 每个视图只应用用户选中的一个场景，预览只覆盖本视图        | 静态图或原生底色               |
| `abovePrompt`                | 每个 Mod 一行，按用户顺序再按完整 ID 排序，超过高度可折叠 | 移除故障行，保留输入框         |
| `pane`                       | 每个 Mod 独立标签，窄窗口用可关闭的临时面板               | 焦点回到触发控件或输入框       |
| `messageFooter`、`toolBadge` | 按消息或工具稳定 ID 追加说明，虚拟列表复用前释放旧绑定    | 原消息、工具状态和操作原样保留 |
| `turnStatus`                 | 宿主状态始终可见，扩展只添加摘要                          | 沿用原生进度和停止操作         |

首批元素为行、列、纯文本、指标、进度、按钮、选择框与短文本输入。宿主负责本地化、键盘顺序、无障碍名称、焦点恢复、字体和主题变量。拒绝未知节点、重复键、原始 HTML、任意 CSS、命令链接和全局快捷键监听。不得覆盖原文、来源、审批、凭据输入、错误或停止按钮。面板只在用户操作后取得焦点。

命令的内部身份用完整来源和局部 ID。Slash 只是可选入口，沿用 [SlashCommandCatalog](../../src/ash/workbench/contrib/chat/common/slashCommands.ts) 和[客户端绑定](../../src/ash/workbench/contrib/chat/common/participants/chatSlashCommands.ts)。先检查内置、服务端及别名占用，再一次性更新目录。与保留项冲突时保留原命令，两个扩展争同名时隐藏双方短名，仍可从带发布者名称的命令面板执行。禁用后重算。无法执行的已选命令保留草稿并解释原因，禁止把参数作为普通消息发给模型。

## 场景、作用域与状态

**选择规则。** 有效值依次来自当前视图预览、项目、Chat 或 Code 模式、全局、原生外观。每层可为继承、明确关闭或指定场景。显式场景不可用时用原生底色并提示恢复或重选，不静默替换为别的包。持久化来源、包、入口、Mod 和场景 ID，应用时重新核对当前代次与授权。扩展可以推荐自己的场景，只有用户确认能修改偏好。

- 使用 [领域身份](../domain-model.md)中的 Project 和 Session。工具状态按当前 Thread 和 Turn 隔离。目录、窗口标题和 Git 分支不作为项目 ID。项目归属不明确时禁用项目选项。
- 草稿和已保存会话都按项目归属解析主题。没有项目归属时沿用当前模式或全局设置。
- 在同一用户配置下，偏好由宿主按环境和作用域保存。窗口通过带修订号的比较写入更新同一记录，冲突后重读并提示。预览期间的外部修改不被 Esc 回滚。当前选择生效时，所有继承它的可见窗口更新，独立覆盖不变。
- 视图内存保存展开、焦点与动画时钟。普通扩展偏好走现有 [ExtensionStorage](../../crates/app-server/src/server/extension_host_runtime/storage.rs)，按扩展隔离并遵守配额。密钥走既有凭据服务。禁用释放执行资源，卸载遵循包数据清理选项。主题历史、控件状态和渲染树都不写入对话记录。

**实际挂载点。** [SessionsGridContent](../../src/ash/workbench/contrib/sessions/browser/parts/sessionsGridContent.ts) 既为 Chat 来源缓存视图，也为 Code 分屏创建或复用视图。`sourceId` 只能标识来源。必须再监听实际选中的对话。同一个 `SessionView` 调用 `openSession`、`setConversationKind`、隐藏、重新绑定或销毁时，更新对应的绑定。相同 Thread 从 Chat 转入 Code 时重新解析模式设置，重新判断当前入口能用的控件。

在 [会话容器](../../src/ash/workbench/contrib/sessions/browser/parts/media/sessionView.css) 内给滚动区域增加一个独立的背景兄弟层。背景不随消息滚动，不参与布局、焦点或命中测试。只在该分屏设置受限的配色、文本遮罩和面板透明度。代码、Diff、菜单与审批保留原生可读背景。沿用 [工作台主题](../design-tokens.md) 处理高对比度和颜色变化，不改全局主题注册表。

**后续绘制路径。** 需要粒子特效时，可由产品自带 Worker 在 OffscreenCanvas 上绘制。每个窗口共享调度预算，每个视图保留独立画布。动画时钟、归一化指针位置和粒子状态留在客户端。只处理空白区域上的非交互指针反馈，不上报坐标。UI 与后端均不接收逐帧事件。

隐藏、最小化或被遮挡时暂停。启用[减少动态效果](../../src/ash/platform/accessibility/common/accessibility.ts)、GPU 丢失、持续超时或检测到频闪时停止动态绘制，高对比度下直接用原生底色。高级需求先增加宿主效果和受限参数。若开放自定义着色器，要求单独版本的受限表达式、静态成本检查、渲染看门狗及静态回退。声音单独选择，默认关闭。首版不接受包内任意 Worker、JS 绘制脚本或 GPU 源码。

## 数据权限和工作流

权限由安装与激活许可、当前数据授权、客户端能力和当前目标共同限定。每次订阅、操作、发送结果与写入存储前重验。新增 Mod 授权记录按来源、包摘要、入口和 Mod 绑定，经 [App Server](../../crates/app-server/src/server/extension_host_runtime/) 签发和撤回。现有 `process`、`directory`、`network` 不能表达会话数据范围，不能据此推导可读权限。

| 场景                   | 可获得的数据与操作                                     | 额外条件                                             |
| ---------------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| 声明式场景             | 宿主读取已选资源。扩展没有回调                         | 有效静态包及用户选择                                 |
| UI 与命令              | 本位置的尺寸等级、配色、控件状态、主动提交的命令参数   | 允许执行该包、允许具体位置和命令                     |
| 会话与工具摘要         | 允许的 `turn.toolCounts`、轮次阶段、用量聚合等独立字段 | 每个投影显式授权，默认仅当前绑定的可见对话           |
| 消息正文或工具输入输出 | 后续按场景单独申请，首版不给                           | 明确数据类别、目标和保留范围。与外部传输风险一并审查 |
| 执行前检查             | 有限的操作描述，返回提示、要求确认或拒绝建议           | 仅受策略明确允许的执行端贡献，窗口 UI 无决策权       |

**当前边界。** [普通 JS 扩展宿主](../../crates/external-js-ext/README.md) 使用具有用户级 I/O 的 Node，受限 V8 可执行文件不随默认构建交付。字段过滤只能限制 Ash 主动提供的数据。不能承诺普通 Node 代码无法自行读取文件或联网。同一进程中的多个 Mod 也不是独立安全主体。授权页展示整个可执行包的合并风险。要求隔离的第三方脚本在缺少合适宿主时不激活，不能自动降级到 Node。远端包仅在获准的执行主机运行，禁止把远端脚本带到客户端执行。

**执行前后的分工。** 已提交事件不能否决已发生的操作。需要拦截时复用 [Hooks](../../crates/hooks/docs/events.md) 和[动作审批](../plugins.md#101-两层授权)的执行路径。每个检查绑定同一份已准备动作的摘要、策略版本和取消信号。扩展按宿主规定的顺序提供建议，拒绝优先于确认，确认优先于无意见。原有拒绝或审批要求始终有效。若将来允许修改参数，必须重新准备动作并重新走全部检查。禁止沿用旧批准。

执行检查单独声明。拟在 `plugin.json` 的 Ash 命名空间下增加 `contributions.actionChecks[]`，每项声明局部 ID、操作类型、包内检查程序和超时。校验同路径的进程权限，用户或管理员单独启用。由[现有 Hook 运行时](../../crates/hooks/docs/runtime.md)执行受限进程，新增专用的最小输入与建议输出，不把完整会话传给检查程序。只有宿主策略可将检查标为强制，最终裁决归 [ActionPolicy](../../crates/action-policy/src/lib.rs)。现有严格清单尚不支持此字段，开放前必须同步包校验、发布目录、权限展示与卸载逻辑。

只读观察者失败不阻塞执行。用户选装的提示超时显示诊断，继续执行原策略。组织强制检查失败按该策略的拒绝或人工确认规则处理。每次实际执行仍由执行端作最终判断，窗口关闭、断线或没有 UI 都不能绕过检查。新增模型工具优先使用已有 [MCP](../mcp.md) 或工具提供者，命令或普通按钮不能直接开始 Turn、替用户审批或访问任意 App Server 方法。

## 预算、故障和验收

以下是首轮压测的**建议上限**，需要以目标设备验证。已有宿主的更严限制始终优先。

| 资源   | 起始预算                                                                    | 超限处理                                    |
| ------ | --------------------------------------------------------------------------- | ------------------------------------------- |
| 交互树 | 每次 64 KiB、256 个节点、深度 12                                            | 拒绝整次更新，诊断定位到节点                |
| 重绘   | 每个实例每秒最多 10 次，单次 250 ms，不含冷启动                             | 合并更新，连续 3 次超时暂停该实例并提供重试 |
| 订阅   | 每个绑定最多排队 64 个变化                                                  | 取消积压，获取最新快照                      |
| 背景   | 每视图最多 4 层，单场景解码后 32 MiB，每窗口动态画布合计 200 万像素、30 fps | 先缩小渲染尺寸再降帧，仍超预算则静态显示    |

默认启动不等待 Mod。按来源记录激活耗时、队列深度、丢弃旧响应数、超时和静态回退原因，诊断不含正文、路径、工具参数、指针轨迹或密钥。提供从 Extensions 暂停所有会话 Mod 的恢复入口。故障包之外的扩展和对话继续运行。

### 分阶段验收

| 可单独交付的范围  | 验证方式与通过条件                                                                                                                                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. 声明式场景     | 扩展[包快照测试](../../crates/app-server/src/server/plugin_extension_sources_tests.rs)。合法静态包可用，路径越界、过大图片和未声明资源被拒。开关场景前后无新增扩展进程、模型调用或对话文本传输                                                                                                  |
| 2. 会话视图与命令 | 扩展[窗口测试](../../src/ash/sessions/test/browser/chatViewPane.test.ts)和[命令目录测试](../../src/ash/workbench/contrib/chat/test/common/slashCommands.test.ts)。分屏各自预览、Esc 还原、跨窗口同步、草稿转正式、切换 Chat 与 Code。对照原生模式验证滚动、输入法、读屏、高对比度和减少动态效果 |
| 3. 可交互 Mod     | 参考[注册桥测试](../../src/ash/workbench/api/test/browser/mainThreadChatSessions.test.ts)和[宿主协议测试](../../src/ash/platform/extensions/test/browser/extensionHostProtocol.test.ts)。贯通工具计数与面板，覆盖重复事件、断线补快照、命令冲突、错误树、取消、撤权和热重载                     |
| 4. 执行端检查     | 扩展 [Hook 策略测试](../../crates/hooks/src/policy_tests.rs)和[执行测试](../../crates/core/src/turn/executor_tests.rs)。覆盖拒绝优先、动作改变后旧审批失效、强制检查超时、窗口关闭与无界面执行                                                                                                  |

**分开验证两种过期结果。** 先在同一激活代次内切换分屏 A 的 Thread，延迟送达旧计数和按钮点击。A 保持新对话，旧按钮不开面板，分屏 B 不受影响。再固定同一 Thread，单独停用并重新启用该包。所有受影响的视图清空旧贡献，拒绝旧实例的响应，新实例从快照恢复。两组都加入同一目标、同一代次的正常响应作为对照。

## Claude Desktop 的本机参考

本机 Windows 安装版本为 `20.3155.1.0`。核对的是 `app/resources/ion-dist.asar` 中已打包的 JavaScript，未发现随包的源映射。以下路径归属这一版，不作为 Ash 的稳定依赖。静态分析没有运行 Claude，也不能证明本机账户已启用每项功能。

| 包内文件（除特别标明外均在 `assets/v1/`）                   | 能直接观察到的设计                                                                                                                       |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `c9c435469-nks0ZLxf.js`                                     | `ui_attach` 报告客户端、视口和可绘制能力。`ui_render` 指明组件和实例。`ui_press`、`ui_input`、`ui_select` 传回交互，`ui_detach` 解除绑定 |
| `c348295a3-C5m7VpX3.js`、`cae790be4-BEyO7FvE.js`            | 组件列表包含 `Pane`、`AbovePrompt`、消息、工具和 `Theme`。桌面内部对 `Theme` 区分 `theme` 和 `backdrop` 请求                             |
| `c4143eb19-CxBIsQ5X.js`                                     | 按会话、组件、实例跟踪请求序号、在途状态和刷新标记。连续更新按位置合并或替换                                                             |
| `c2719cf1b-C9o9ophW.js`                                     | 渲染树包含原生元素引用，对不合约的消息行属性拒绝绘制                                                                                     |
| `cc163ab8f-BJCxzGc9.js`、`assets/shader-worker-Cy4ywOLX.js` | 动态画布转交独立 Worker，使用 WebGL2，会根据页面可见性调整绘制，存在频闪、慢帧和 GPU 丢失处理                                            |

官方[界面 API](https://code.claude.com/docs/en/plugins/mods/interface#put-a-backdrop-behind-the-conversation)把背景暴露为 `Backdrop`，桌面内部使用另一组消息。这个差别说明作者接口可以独立于客户端实现演进。Claude 的[事件 API](https://code.claude.com/docs/en/plugins/mods/events)允许多个处理器通过 `next` 串联。Ash 采用按位置组合、按权限投影和执行端裁决，避免一个主题插件影响其他插件、原生消息或审批链。
