---
title: "Switch"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/toggle/toggle.ts"
  api:
    - "ToggleOptions.ariaLabel"
    - "Toggle.checked"
    - "Toggle.busy"
    - "Switch.createIndicator"
---

# Switch

## Overview

A [switch](toggle.ts) controls an on or off setting that takes effect as soon as it changes.

## Usage

Keep the setting name stable across both states. Use the [toggle](toggle.design.md) busy state during an asynchronous change. If a form collects changes for a later save, use a [checkbox](checkbox.design.md).

## Accessibility

The standalone input exposes switch semantics. In a menu row that already owns activation and checked state, use the decorative indicator alone. A second interactive switch would give the same choice two keyboard targets.
