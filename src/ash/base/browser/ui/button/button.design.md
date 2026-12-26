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

Choose a split button when one action is a useful default and the others are alternatives. If choosing an option is always required, use a single menu trigger.

Set `busy` while a request is pending and clear it in `finally`. Both halves of a split button stop accepting actions and any open menu closes. The caller supplies progress and success feedback appropriate to the operation.

## Accessibility

Keep the action name available when an icon or short label replaces the full text. For a split button, distinguish the default action from the control that opens the choices. Preserve the native button for focus and form associations.
