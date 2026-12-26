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

Use the [inline actions pattern](../../../../../../.agents/skills/design-system/patterns/inline-actions.design.md) for controls attached to a row. The row reserves space for the group and the toolbar owns the buttons' treatment.

## Accessibility

Name the group for the object or region it affects. Keep action names and availability consistent between visible controls and overflow. Follow the [action bar](../actionbar/action-bar.design.md) navigation model across the group.
