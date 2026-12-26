---
title: "List view"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/list/listView.ts"
  fixtures:
    - "shared/SelectAndList/ash-high-contrast-dark"
  api:
    - "ListViewOptions.scrolling"
    - "ListViewOptions.sizing"
    - "ListViewOptions.getId"
    - "ListViewOptions.getHeight"
    - "ListViewOptions.onDidRemoveRow"
    - "ListView.reveal"
---

# List view

## Overview

A [list view](listView.ts) lays out rows and manages the lifetime of rendered items. Use a [list widget](listWidget.ts) for selection and keyboard interaction, a [tree](../tree/abstractTree.ts) for hierarchy or a [table](../table/table.design.md) for comparable columns.

## Usage

Use managed scrolling for the shared [scrollable element](../scrollbar/scrollable-element.design.md). A bounded viewport with a row height delegate virtualizes rows. For a group that scrolls with its parent, use managed scrolling with `sizing: 'fit-content'` and allow the full content height. Wheel input then reaches the parent and keyboard navigation should reveal the focused row in the page. Internal scrolling uses the list's native surface.

Let the row background extend under an overlay track when the presentation calls for it. Keep labels and actions clear of the track using the [shared row geometry](list.css). Renderers arrange their content within that space. Reserving track width again would shift every trailing action.

## Accessibility

Keep a stable identity as results move. When reusing a row, update its accessible name, action targets and state together. Distinguish moving offscreen from permanent removal so retained rows stay usable and discarded rows release their resources.
