# Renderer UI styling ownership

Use this guide to decide where a visual change belongs across the standalone IDE and the Agent Window. Start with the decision that changes what the user sees. A feature can decide which object is selected, a control can show that selection, and a theme can supply its color.

Read the `*.design.md` beside a control for its intended use and interaction model. The [design system](../.agents/skills/design-system/SKILL.md) connects these specifications with shared foundations and patterns. Source and tests define the available APIs and current behavior.

## Choose the owner

| Decision                                                  | Owner                                                                                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which objects, commands and values are available?         | The feature or service supplies data, actions and domain state. [Menus and context keys](menu-system.md) determine which registered actions apply. |
| How does a control respond to input and expose its state? | The control owns its internal DOM, keyboard behavior, accessibility and state styling.                                                             |
| How do several controls work together?                    | The composed control owns the relationships among its children, including focus handoffs, overflow and shared presentation.                        |
| Where does the group fit in the window?                   | The hosting view or Workbench Part allocates space, arranges its direct children and paints its own surface and boundaries.                        |
| Which value represents a visual role?                     | The [theme and token system](design-tokens.md) supplies values. The component decides when a role applies.                                         |

Follow the component that creates and maintains the relevant state. A stylesheet's location, a shared ancestor or the first screen to request a change can all point to the wrong owner.

## State and presentation

Selection identifies the current object. Focus identifies the keyboard target. An open menu identifies the object being acted on. These states can coexist. Keep each visible cue tied to the state it describes, including when focus moves into a popup.

A host supplies semantic state through the control's public API. The control keeps visual state and accessibility information in sync. Use component-owned state classes for styling. Command IDs, context keys and ARIA attributes have separate consumers and must remain free to change independently of the skin.

Choose an existing presentation when the same interaction needs a different appearance. Add a named variant at the owning control when the distinction is reusable. A separate action view is justified by a different interaction, DOM structure, accessibility model or lifetime. Keep one-off placement on the host.

| Public API              | Meaning                                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `presentation`          | Selects a visual treatment. A search `variant` bundles the presentation and icon for its host. Use `size` for a button size and `sizing` for a layout strategy.                                          |
| `enabled`               | Defaults to true. Set it on construction or on the live control. Individual options keep their own `disabled` flags when the control is re-enabled.                                                      |
| `readOnly`              | Keeps an enabled text field focusable and selectable while preventing edits.                                                                                                                             |
| `busy`                  | Blocks repeat activation during an operation without overwriting `enabled`. Buttons and segments retain focus. Checkboxes and switches temporarily disable their native input to prevent a value change. |
| `checked` and `current` | A boolean field or pressed command uses `checked`. A session row uses `current` to mark the open destination independently of hover and keyboard focus.                                                  |

The feature owns validation rules, timing and the lifetime of async operations. The field presents the current error and associates it with the input. When an operation ends, clear `busy` and respect the latest `enabled` value, including changes made while the request was running.

When several states depend on the same model event, read one snapshot and update them together. Text appended to an existing chat response leaves the composer state unchanged. The [chat widget](../src/ash/workbench/contrib/chat/browser/widget/chatWidget.ts) sends that update directly to the list.

## Composition boundaries

### Commands and navigation

The [platform toolbar adapters](../src/ash/platform/actions/browser/toolbar.ts) bridge command sources and a shared [toolbar](../src/ash/base/browser/ui/toolbar/toolbar.design.md). Use `WorkbenchToolBar` for caller-supplied actions and `MenuWorkbenchToolBar` for actions synchronized with a registered menu. The source of a command does not change the control's interaction model.

In a [Panel title](pane-composites.md), the [composite bar](../src/ash/workbench/browser/parts/composite-bar.design.md) switches destinations and the toolbar runs commands for the current view. Keep overflow destinations in the switcher and overflow commands in the toolbar. The Part allocates their space.

The [title bar](../src/ash/workbench/browser/parts/titlebar/titlebarPart.ts) arranges drag regions, menus and window controls. Embedded controls retain their own focus, hover and disabled states. In the Agent Window, the [mode control](../src/ash/sessions/browser/parts/titlebar/windowModeControl.ts) connects window commands and state to the shared [segmented control](../src/ash/base/browser/ui/segmentedControl/segmented-control.design.md).

### Rows and scrolling

The view supplies content and chooses a row presentation. [List view](../src/ash/base/browser/ui/list/list-view.design.md) and the [scrollable element](../src/ash/base/browser/ui/scrollbar/scrollable-element.design.md) share the geometry that keeps text and actions clear of the track. A tree supplies hierarchy, a [table](../src/ash/base/browser/ui/table/table.design.md) aligns columns, and [Quick Input](../src/ash/platform/quickinput/browser/quick-input-list.design.md) arranges picker results.

The row reserves places for [counts](../src/ash/base/browser/ui/countBadge/count-badge.design.md) and [inline actions](../.agents/skills/design-system/patterns/inline-actions.design.md). Keep the row's operation target distinct from each button's own interaction state.

### Feature content

[Preferences](../src/ash/workbench/contrib/preferences/README.md) owns the settings page and its renderers. Features supply configuration or domain data and operations. Reusing a settings control leaves storage and validation with the feature that owns the value. See [Preferences and Settings](preferences-and-settings.md).

[View welcome content](../src/ash/workbench/browser/parts/views/viewPane.ts) follows the same split. Contributions supply conditions, text and commands. The welcome controller arranges the content and owns its lifetime.

The chat composer places the [model picker](../src/ash/workbench/contrib/chat/browser/widget/input/modelPicker/model-picker.design.md). The picker expresses the current choice and available configuration. The catalog supplies model availability and notices.

## DOM and layout

Give the host a container or an explicitly exposed root for placement, visibility and cross-component associations. Keep descendant structure private. A host that needs a new behavior should request it through the component's public contract. Follow the [browser UI guidelines](../.github/instructions/browser-ui.instructions.md#dom-vocabulary-and-ownership) for DOM access and lifecycle.

For retained nodes using [FastDomNode](../src/ash/base/browser/fastDomNode.ts), keep one wrapper for the node's lifetime. Route all writes to a cached property through that wrapper, including class changes. Direct writes can leave the cache out of sync and suppress a later update. The component still owns children, accessibility and disposal.

The [grid](../src/ash/base/browser/ui/grid/grid.ts) divides available space. A [sash](../src/ash/base/browser/ui/sash/sash.ts) supplies the resizing target and its interaction feedback. Keep persistent pane boundaries visible independently of whether the edge can be dragged.

## Window and theme scope

Use [Agent Window design](../.agents/skills/agent-window-design/SKILL.md) for Chat and Code and [IDE design philosophy](../.agents/skills/design-philosophy/SKILL.md) for the standalone IDE. Put shared mechanics in the control and choose window-specific defaults at the window boundary. For example, [context views](../src/ash/base/browser/ui/contextview/context-view.design.md) resolve popup placement, while the [Agent Window menu guidance](../.agents/skills/agent-window-design/SKILL.md#menus) explains which content should remain visible.

A coordinated appearance such as [Modern UI](../src/ash/workbench/contrib/modernUI/browser/modernUI.contribution.ts) can adapt several surfaces together. Scope that choice to its appearance layer and preserve the baseline for other hosts. Keep feature-specific overrides out of shared defaults.

Choose typography, spacing and colors by their semantic role in the host. Check the [token rules](../.github/instructions/design-tokens.instructions.md) and the host's effective theme before changing a shared value. A compact label, a menu item and a dialog title can have different roles even when they display the same text.
