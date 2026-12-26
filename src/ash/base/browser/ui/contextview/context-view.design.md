---
title: "Context view"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/contextview/contextview.ts"
  api:
    - "registerMenuRegions"
    - "ContextViewOptions.getAnchor"
    - "ContextViewOptions.dropdownTrigger"
    - "ContextViewOptions.focusRestore"
    - "ContextViewOptions.onHide"
---

# Context view

## Overview

A [context view](contextview.ts) keeps a temporary surface attached to the place that opened it. The content can be a [menu](../menu/menu.design.md), a picker or a [hover](../hover/hover-widget.design.md).

## Usage

Choose an anchor that keeps the relevant object visible. A window can register default menu regions. Supply an explicit axis when the interaction calls for a particular direction, and let the host resolve available space. Use a live anchor for content that moves or disappears.

The trigger and positioning rectangle can differ. Keep the originating control visibly engaged while its view is open. Release that state and view-specific resources on hide, including replacement by another view.

## Accessibility

Choose where focus should resume when the view closes. A composite trigger can return focus to its input. Keep child popups within the parent's interaction boundary so entering a submenu does not dismiss the whole interaction.
