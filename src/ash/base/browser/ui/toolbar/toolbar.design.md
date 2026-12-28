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

Use the [inline actions pattern](../../../../../../.agents/skills/design-system/patterns/inline-actions.design.md) for controls attached to a row. The row reserves space for the group and the toolbar owns the buttons' treatment.

## Accessibility

Name the group for the object or region it affects. Keep action names and availability consistent between visible controls and overflow. Follow the [action bar](../actionbar/action-bar.design.md) navigation model across the group.
