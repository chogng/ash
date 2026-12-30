# Design Token：各界面的主题边界

Desktop 与 Ash Code TUI 分别拥有主题实现。配色理念与视觉规范可以互相参考；注册表、默认值、用户主题文件和校验规则由使用它们的界面维护。

## 所有权

Desktop 的 [IThemeService](../src/ash/platform/theme/common/themeService.ts) 只提供当前颜色主题和变化通知。工作台的 [WorkbenchThemeService](../src/ash/workbench/services/themes/browser/workbenchThemeService.ts) 负责配置选择、系统配色、主题注册变化、CSS 绑定与文件图标资源的生命周期；同 ID 主题被替换时立即通知现有消费者。用户文件的读写与迁移由该模块内部资源对象负责，独立编辑器自行拥有主题选择状态。

平台颜色按基础、编辑器、输入、列表、菜单、小地图、滚动条、快速选择、搜索和图表分布在 [colors](../src/ash/platform/theme/common/colors) 目录；工作台外壳颜色由 [theme.ts](../src/ash/workbench/common/theme.ts) 注册。图表色板目前可供主题文件配置，界面尚无图表渲染调用方。

[colorUtils.ts](../src/ash/platform/theme/common/colorUtils.ts) 提供颜色注册、变换与 CSS 变量名；[colorRegistry.ts](../src/ash/platform/theme/common/colorRegistry.ts) 保存默认值和英文说明，读取颜色目录时按当前语言解析说明，供主题 JSON Schema 使用。颜色文件不在加载时固定翻译结果，切换界面语言后说明会随之更新。

Ash Code TUI 的调色板、用户主题和 `[tui].theme` 由 [TUI](../crates/tui/README.md#tui-主题文件) 独立拥有。

## 构建边界

- Desktop 直接使用运行时 TypeScript 注册表，不导出给 Rust，也不生成 token manifest。
- TUI 独立维护主题资源；修改 TUI 主题不需要 Node、pnpm 或 TypeScript。
- 没有跨端 token 编译器、生成命令或生成物新旧检查。Desktop 的 Schema 由主题服务维护，颜色字段从注册表生成；内置扩展位于根部 extensions。TUI 的主题格式由 TUI 自己定义。
- Desktop 用户主题和扩展主题共用 VS Code 主题文档校验，未知颜色标识保留在源文件中，当前未注册的标识不应用。TUI 校验自己的主题资源。
- 同名 token 不构成跨端兼容承诺。两端可以独立增删 token、调整默认值和演进文档格式。

## Agent Window color tokens

Ash Light, Ash Dark and Mod scenes share [`deriveSessionsPalette`](../src/ash/workbench/contrib/sessions/common/theme.ts).
The foreground supplies the ink for text and controls. The background supplies the
conversation surface. When the ink has higher relative luminance than the background,
the palette uses the dark column below. A dark scene can therefore sit inside Ash Light.

Use the token for the job. For example, a project row uses `--ash-list-hoverBackground`
and a selected tab uses `--ash-tabList-activeBackground`. Both let the underlying
artwork show through. Painting the old solid grays over a scene hides that artwork.
The input card needs an opaque surface so text stays readable as the artwork moves.

### Stock surfaces

| Preset          | Foreground | Conversation | Sidebar   | Raised surface |
| --------------- | ---------- | ------------ | --------- | -------------- |
| Ash Light, warm | `#1A1A1A`  | `#FDFCFB`    | `#F5F3F0` | `#FFFFFF`      |
| Ash Light, cool | `#1A1A1A`  | `#FFFFFF`    | `#FAFAFA` | `#FFFFFF`      |
| Ash Dark        | `#ECECEB`  | `#0F0F0E`    | `#171716` | `#1F1F1E`      |

`getSessionsWindowColorOverrides` keeps the light presets' sidebar and white
cards when the conversation and editor backgrounds are left at their defaults.
Supplying a custom background lets the palette derive both surfaces. Explicit
color customizations take priority. The standalone IDE keeps its own defaults.

### Derivation rules

`mix(base, ink, p)` blends `p` of the second color into the first using
[rounded RGB channels](../src/ash/platform/theme/common/colorRegistry.ts).
`ink at p` keeps the foreground RGB and sets its opacity so it composites over
the actual surface. Percentages below are the inputs before CSS serialization.

| Color ID                                                                           | Light                       | Dark                        |
| ---------------------------------------------------------------------------------- | --------------------------- | --------------------------- |
| `foreground`, `list.activeSelectionForeground`                                     | ink                         | ink                         |
| `sessions.conversation.background`, `editor.background`, `auxiliaryBar.background` | background                  | background                  |
| `sideBar.background`, `sessions.surface.background`                                | mix(background, ink, 4%)    | mix(background, ink, 3.6%)  |
| `input.background`, `sessions.raisedBackground`                                    | mix(background, white, 35%) | mix(background, ink, 7.2%)  |
| `description.foreground`                                                           | mix(raised, ink, 69%)       | mix(background, ink, 68%)   |
| `muted.foreground`                                                                 | mix(raised, ink, 60%)       | mix(background, ink, 54.5%) |
| `list.hoverBackground`, `toolbar.hoverBackground`, `titleBar.hoverBackground`      | ink at 5%                   | ink at 8.6%                 |
| `sessions.selectionBackground`                                                     | ink at 18%                  | ink at 13%                  |
| `sessions.divider`                                                                 | ink at 14%                  | ink at 14%                  |
| `sessions.page.separator`                                                          | ink at 8.5%                 | ink at 9%                   |
| `border`                                                                           | ink at 11.5%                | ink at 8.6%                 |
| `input.border`                                                                     | ink at 21%                  | ink at 11%                  |
| `widget.border`                                                                    | ink at 19%                  | ink at 13%                  |
| `sessions.raisedBorder`                                                            | ink at 20%                  | ink at 20%                  |
| `sessions.settings.searchBackground`                                               | mix(sidebar, ink, 2.8%)     | mix(sidebar, ink, 4.3%)     |
| `sessions.settings.searchHoverBackground`                                          | mix(sidebar, ink, 4.5%)     | mix(sidebar, ink, 6.5%)     |
| `sessions.inputShadow`                                                             | black at 16%                | black at 100%               |

`actionBar.toggledBackground`, `tabList.activeBackground`, `list.activeSelectionBackground`
and `list.inactiveSelectionBackground` follow `sessions.selectionBackground`.
The [scene sidebar](../src/ash/sessions/contrib/mods/browser/themes/media/themePalette.css)
uses a quieter selection at 10% of its own text color. Its
[hover](../src/ash/sessions/browser/media/style.css) uses half that opacity.
Status colors such as error and warning retain their own roles.

### Scene colors and coverage

The [seven built-in scenes](../extensions/theme-examples/package.json) each set
[`colors.foreground` and `colors.background`](../sdk/typescript/README.md#scene-colors).
For example, Coral Lagoon uses `#103443` on `#DEF6F9`. Its input surface is
`#EAF9FB` and its row hover is `rgba(16, 52, 67, 0.05)`.

- With no fixed pair, the [scene renderer](../src/ash/sessions/contrib/mods/browser/themes/sceneBackdrop.ts)
  tints the window background once from the still or gradient at 12% in light
  mode and 6% in dark mode. Animation frames never drive the palette.
- The renderer checks text against its own surface, targeting 4.5:1 for primary
  text and 3:1 for accents. Check the result over the brightest and darkest
  parts of the artwork. High contrast disables scenes.
- `content` scopes variables to the chat pane. `window` scopes them to the layout.
  The [backdrop](../src/ash/sessions/contrib/mods/browser/themes/media/sceneBackdrop.css)
  tints each column once. The conversation uses 66% background opacity in light
  scenes and 83% in dark scenes. Other covered columns use 58% and 71% of the
  sidebar color. Chat tips use the scene's raised surface while menus keep the
  base window's text and background together.

When changing a factor, update this table and check the
[stock palette tests](../src/ash/sessions/test/common/theme.test.ts) and
[scene browser tests](../src/ash/sessions/contrib/mods/test/browser/conversationScenes.test.ts).
The stock tests compare hover and selection over the conversation background
with the previous solid colors, allowing a difference of two per RGB channel.

## Theme files and migration

The [theme walkthrough](https://chogng.github.io/ash-docs/docs/customize/themes.html) covers the editor,
file examples and user overrides. [Theme parsing](../src/ash/workbench/services/themes/common/colorThemeData.ts)
uses the file name for user identity and the manifest for an extension.
User themes live under the profile's `themes/`. The loader limits input to
128 regular JSON files of at most 1 MiB each, skips symlinks and reports
failures per file. Relative includes and external TextMate rules must remain
inside the theme or extension directory. Cycles are rejected.

The schema takes color IDs from the runtime registry. Unregistered overrides
survive serialization. Theme defaults, global overrides and matching theme
blocks are applied in order. TextMate rules use scope specificity and declaration
order. Semantic token rules can override individual properties. Extensions
can contribute colors, semantic types, modifiers, scopes and icons. A failed
catalog update preserves the last valid registration.

Legacy version 1 files map `label` to `name` and `colorScheme` to `type`.
Migration resolves aliases and transforms to colors and preserves the selection
by writing `<id>.json`. An in-place conversion compares the original before
atomic replacement. For a renamed file, create or verify the destination before
removing an unchanged source. Keep both on conflict. Reopening a converted
file must be idempotent.

## Verification

Check preview cancellation, invalid JSON, file conflicts, automatic appearance
changes and extension removal in the [theme service tests](../src/ash/workbench/services/themes/test/browser/workbenchThemeService.test.ts).
TUI palette changes use the [TUI tests](../crates/tui/README.md).
