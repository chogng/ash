---
title: "Tab list"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/tablist/tabList.ts"
  api:
    - "TabListOptions.onActivate"
    - "TabList.setTabs"
    - "TabListItem.tabId"
    - "TabListItem.panelId"
    - "TabListItem.state"
---

# Tab list

## Overview

A [tab list](tabList.ts) switches between related content panels while keeping each panel's identity visible.

## Usage

Let the host open or restore content and supply the selected tab ID. Keep that ID stable through reordering and title changes. A preview, dirty indicator or close action can change without changing which panel is active.

The tab list owns selected styling and semantics even though it shares navigation with the [action bar](../actionbar/action-bar.design.md). Use a [segmented control](../segmentedControl/segmented-control.design.md) for a mode choice with no corresponding tab panels.

Use `TabListOptions.renderTab` to compose each tab with an existing control. Mount the original button once, register the control with the tab's store and update it in place as the action changes. The control paints its own surface. The tab list keeps selection, activation and arrow navigation.

## Accessibility

Arrow keys move focus independently of activation. Keep the focused tab and the selected tab distinguishable. Associate tabs with their panels using stable IDs and give close actions names that identify the affected content.
