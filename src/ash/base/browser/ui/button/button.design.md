---
title: "Button"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/button/button.ts"
  fixtures:
    - "actions/Button/ash-light"
    - "actions/ButtonWithDropdown/ash-light"
    - "feedback/ControlStates/ash-light"
    - "shared/ButtonsAndMenu/ash-light"
  api:
    - "IButtonOptions.ariaLabel"
    - "IButtonOptions.presentation"
    - "Button.enabled"
    - "Button.busy"
    - "Button.checked"
    - "ButtonWithDropdown.busy"
    - "ButtonWithDropdown.primaryButton"
    - "ButtonWithDropdown.dropdownButton"
---

# Button

## Overview

A [button](button.ts) performs one action. Give the most prominent treatment to the action that advances the user's current task.

## Usage

Use a pressed state for a command that can stay on. An ordinary command has no pressed state, even when it opens a menu. Use a [toggle](../toggle/toggle.design.md) for a boolean field.

Set `busy` while a request is pending and clear it in `finally`. Both halves of a split button stop accepting actions and any open menu closes. The caller supplies progress and success feedback appropriate to the operation.

## Button bars

Use `ButtonBar` to group buttons with a shared lifetime and horizontal or vertical arrow navigation. [`WorkbenchButtonBar`](../../../../platform/actions/browser/buttonbar.ts) renders primary actions as buttons and secondary actions in **More Actions**. A submenu uses its first command as the default and the remaining commands as alternatives. Use `MenuWorkbenchButtonBar` when the actions come from a scoped menu. It updates the buttons as contributions and context keys change.

## Menu buttons and split buttons

Choose the control by what a click on the main icon or label should do.

- **Menu button** — Use one button when the user needs to choose an option first. The icon, label and chevron share one hit area, hover background and focus target.
- **Split button** — Use two buttons when a useful default can run immediately. The main button runs it, and the chevron opens alternatives. Give each button a distinct accessible name and focus target.

The [Slides toolbar](../../../../sessions/contrib/slides/browser/slidesTools.ts) shows both controls side by side. Hover reveals which parts act together.

| Menu button · Insert media                                                            | Split button · Shape tools                                                                     |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| ![One highlight covers the image icon and its chevron.](assets/menu-button-hover.png) | ![Separate highlights outline the rectangle and its chevron.](assets/split-button-hover.png)   |
| Clicking either part opens the same media menu.                                       | Clicking the shape inserts the last choice again. Clicking the chevron opens the shape picker. |

When the default changes, update the main button's icon or label and accessible name to reflect the next click. A split button can have [joined edges](../../../../../../.agents/skills/design-system/foundations/shape.design.md#round-by-surface-role) and still have two independent targets.

## Accessibility

Keep the action name available when an icon or short label replaces the full text. Preserve the native button for focus and form associations.

Enter and Space activate the focused button. On a horizontal split button, Right Arrow moves from the main action to the menu button and Left Arrow moves back. Escape dismisses the menu and returns focus to its trigger.
