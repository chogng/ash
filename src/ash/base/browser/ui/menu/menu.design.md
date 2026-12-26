---
title: "Menu"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/menu/menu.ts"
  fixtures:
    - "shared/ButtonsAndMenu/ash-dark"
  api:
    - "IMenuOptions.ariaLabel"
    - "IMenuOptions.getCheckedActionsRepresentation"
    - "IMenuOptions.getInlineActions"
    - "Menu.focus"
    - "Menu.updateActions"
---

# Menu

## Overview

A [menu](menu.ts) presents actions that apply to the current context. Use a [select box](../selectbox/select-box.design.md) when the user needs a field that continues to show its value after dismissal.

## Usage

Group related commands and put a submenu behind a label that predicts its contents. Keep the path back to the parent clear. Reserve inline actions for independent operations on a row, so invoking one cannot accidentally run the primary command.

Keep the checked choice, the highlighted item and the external trigger distinct. The [context view](../contextview/context-view.design.md) hosts the surface. The calling window decides how to signal the scope of the action at its origin.

## Accessibility

Name the menu and any icon-only commands. Opening a menu can focus the menu itself before a row is highlighted. Preserve checked semantics even when the presentation omits a checkmark. Returning from a submenu should leave the parent command reachable.
