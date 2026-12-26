---
title: "Action bar"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/actionbar/actionbar.ts"
  api:
    - "ActionBarOptions.tabNavigation"
    - "ActionBarOptions.highlightToggledItems"
    - "ActionBar.setActions"
    - "ActionBar.updateActions"
---

# Action bar

## Overview

An [action bar](actionbar.ts) groups commands that share a navigation context. Use a [toolbar](../toolbar/toolbar.design.md) when space also determines which commands stay visible.

## Usage

Let the host choose the actions and their order. Refresh existing items when only their state changes so an open menu or a focused control can stay with its action.

Opt into toggle highlighting when a pressed command represents an ongoing mode. For a strip that selects a content panel, use a [tab list](../tablist/tab-list.design.md).

## Accessibility

Give the group a name that describes the scope of its actions. Use roving focus for a single keyboard stop. Choose individual Tab stops when each action belongs in the surrounding form's focus order. Custom items supply their own role and state.
