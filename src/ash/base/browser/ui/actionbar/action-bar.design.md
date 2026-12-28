---
title: "Action bar"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/actionbar/actionbar.ts"
  api:
    - "ActionBarOptions.tabNavigation"
    - "ActionBarOptions.preventLoopNavigation"
    - "ActionBarOptions.context"
    - "ActionBarOptions.triggerKeys"
    - "ActionBarOptions.highlightToggledItems"
    - "ActionBar.setActions"
    - "ActionBar.updateActions"
---

# Action bar

## Overview

An [action bar](actionbar.ts) groups commands that share a navigation context. Use a [toolbar](../toolbar/toolbar.design.md) when space also determines which commands stay visible.

## Usage

Let the host choose the actions and their order. Refresh existing items when only their state changes so an open menu or a focused control can stay with its action.

Pass the initial action context through `context`. Assigning `bar.context` updates mounted items and future items. Custom items should use `runActionWithContext` so the host's runner observes pointer and keyboard execution.

An item can expose `hideDropdown` to dismiss a popup. Expose `onDidChangeDropdownVisibility` when replacing the item must wait until its menu closes.

Opt into toggle highlighting when a pressed command represents an ongoing mode. For a strip that selects a content panel, use a [tab list](../tablist/tab-list.design.md).

## Accessibility

Give the group a name that describes the scope of its actions. Use roving focus for a single keyboard stop. Choose individual Tab stops when each action belongs in the surrounding form's focus order. Custom items supply their own role and state.

Arrow keys wrap within a group by default. Set `preventLoopNavigation` when the host moves focus between adjacent groups at their boundaries. Both navigation modes skip hidden, inert and disabled actions. An empty bar uses the presentation role until it has actions again.

When the action slot itself receives focus, Enter and Space run the action on key release. Use `triggerKeys` to change the keys or run on keydown. Native buttons and inputs keep their own keyboard behavior.

For split controls, `focus(fromRight)` should enter through the nearest enabled button. Keep the item available while either button is enabled and signal independent changes through `onDidChangeEnabled`.
