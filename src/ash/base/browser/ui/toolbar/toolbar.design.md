---
title: "Toolbar"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/toolbar/toolbar.ts"
  api:
    - "ToolBarOptions.presentation"
    - "ToolBarOptions.responsiveBehavior"
    - "IToolBarResponsiveBehaviorOptions.getOverflowAction"
    - "ToolBar.relayout"
---

# Toolbar

## Overview

A [toolbar](toolbar.ts) keeps frequent actions within reach and gives less frequent actions a home in the More Actions menu.

## Usage

The host chooses primary, secondary and pinned trailing actions and supplies the available space. With responsive behavior enabled, let the toolbar decide which primary actions fit. Give a split or custom control an equivalent menu action so its purpose survives overflow.

By default each item keeps its measured width. Set `kind` to `last` or `all` to let captions shrink to their configured minimum before moving actions into More Actions. Use `allowOverflow` when a host first switches pickers to a compact presentation. Call `relayout()` after changing that presentation.

`overflowFrom` selects the end that yields space. A positive `minItems` preserves the opposite end and takes precedence over `overflowsLast`. Set `reserveMinWidth: false` to let those items overflow if the parent becomes narrower still. The menu preserves source order and groups. Fixed trailing actions stay inline.

Use `getActionAnchor(id)` for a picker launched from a toolbar. The overflow action factory also receives a callback that resolves the current More Actions button when invoked. A plain `SubmenuAction` opens a dropdown without a custom view.

A toolbar can mix [menu buttons and split buttons](../button/button.design.md#menu-buttons-and-split-buttons). Each occupies one action bar item, even when it has two focus targets.

Use [`DropdownMenuActionViewItem`](../dropdown/dropdownMenuActionViewItem.ts) for a menu button. Set `indicator: 'visible'` to show the chevron beside an icon.

Use [`DropdownWithPrimaryActionViewItem`](../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.ts) for a split button with an explicit default, or register a submenu with `isSplitButton` to run its first command. Quiet split buttons in the Agent Window use two rounded hover surfaces by default. Filled buttons keep their shared edge. In horizontal toolbars, `openMenuOnVerticalArrows` also lets Up and Down open the menu from the primary button.

Use the [inline actions pattern](../../../../../../.agents/skills/design-system/patterns/inline-actions.design.md) for controls attached to a row. The row reserves space for the group and the toolbar owns the buttons' treatment.

## Sizing

Standard toolbars and action bars inherit `--ash-toolbar-actionSize` from the window. The [Agent Window](../../../../sessions/browser/media/style.css) sets it to 28px for Chat and Code, including floating, canvas and selection tools. Apply the same token to custom controls and any space reserved for them. Labels and visible chevrons can widen a target. A registered icon action can occupy an icon slot without an `.icon-only` class on its button.

Scope compact sizing to the row or rail that needs it. Fixed rows use `--ash-sessions-compact-action-size` (24px). Flexible inline actions use `--ash-sessions-inline-action-size`, which grows to 44px for coarse pointers. Keep unrelated toolbars outside that scope. Verify inheritance by changing the window size token and checking the rendered targets in both directions.

## Floating toolbars

[`FloatingToolbar`](../../../../platform/actions/browser/floatingToolbar.ts) composes a [`MenuWorkbenchToolBar`](../../../../platform/actions/browser/toolbar.ts) for the supplied `MenuId`. It owns the surface, spacing and available width.

Pass the viewport or a footer row with `position: 'bottom-center'`. The widget mounts its own row, centers the controls and reserves the bottom and side insets. A grid host overlays the first cell. A column host keeps the row in flow. Insert adjacent content such as speaker notes before `root`. Use `prependControl` for persistent controls such as playback or navigation that must stay visible while commands move into overflow.

For selection tools, omit `position` and mount `element` at the selection anchor. Give these tools a separate menu location so insertion commands stay in the document toolbar. For a color preview, use `ColorPicker` with `swatchOnly: true`. Check the rendered toolbar in its host with [`expectFloatingToolbarLayout`](../../../../../../test/automation/floatingToolbar.ts).

Use `FloatingToolbar.setActions` for actions tied to the current selection or editor instance. It calls `setAdditionalActions` so registered commands and local actions share keyboard navigation and one overflow menu. A local refresh preserves registered commands.

## Accessibility

Name the group for the object or region it affects. Keep action names and availability consistent between visible controls and overflow. Follow the [action bar](../actionbar/action-bar.design.md) navigation model across the group.
