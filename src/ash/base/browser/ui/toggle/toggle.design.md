---
title: "Toggle"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/toggle/toggle.ts"
  fixtures:
    - "forms/Checkbox/ash-light"
    - "forms/Switch/ash-light"
  api:
    - "Toggle.checked"
    - "Toggle.enabled"
    - "Toggle.busy"
    - "Toggle.onDidChange"
---

# Toggle

## Overview

A [toggle](toggle.ts) represents one boolean value. Choose the [checkbox](checkbox.design.md) or [switch](switch.design.md) presentation according to when a change takes effect.

## Usage

Treat user changes and model updates separately. Setting the checked value reflects the owner's state without dispatching another user change. Use busy while a request is pending and enabled for lasting availability. When a save fails, restore the confirmed value and explain the failure.

## Accessibility

Keep a single focusable input with a stable name. Let the control communicate its checked and unavailable states. Place independent links and actions outside its label.
