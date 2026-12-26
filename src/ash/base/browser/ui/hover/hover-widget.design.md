---
title: "Hover widget"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/hover/hover.ts"
  api:
    - "HoverOptions.target"
    - "HoverOptions.anchor"
    - "HoverOptions.dialogLabel"
    - "HoverOptions.menu"
    - "Hover.update"
---

# Hover widget

## Overview

A [hover](hover.ts) offers a brief explanation or preview without taking the user away from the current task.

## Usage

Use the control that needs explanation as the target, even when a larger surface supplies a more stable anchor. Let a nested button own its hint while it has focus. Resolve shortcuts and changing content at display time and respect cancellation when a request becomes stale.

## Accessibility

Make essential instructions available without a pointer. Use a tooltip for descriptive content. Give an interactive nonmodal hover a dialog name and a keyboard path in and out. When the content is a menu, let the [menu](../menu/menu.design.md) own its role and initial focus.
