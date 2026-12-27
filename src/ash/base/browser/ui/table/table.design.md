---
title: "Table"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/table/tableWidget.ts"
  api:
    - "ITableOptions.identityProvider"
    - "ITableOptions.accessibilityProvider"
    - "Table.resizeColumn"
    - "Table.setFocus"
    - "Table.setSelection"
---

# Table

## Overview

A [table](tableWidget.ts) aligns comparable information across rows. Choose a [list](../list/list-view.design.md) when a name and a short description carry the whole meaning.

## Usage

Pass the available height and width to table layout. [List](../list/listWidget.ts) virtualizes rows and owns row focus and selection. [SplitView](../splitview/splitview.ts) owns the widths and offsets of every logical column. [GridVirtualizer](../../../common/virtualizer.ts) reads those measurements to reveal keyboard targets and calculate one range for headers, resize handles and body cells. The range includes a small buffer on either side of the viewport.

Table opts into windowed rendering with `ISplitViewOptions.getRenderRange`. Scrolling calls `refreshRenderRange()` to mount and release panes and handles without recomputing column sizes. A handle belongs to the column on its leading side. Focused controls and active drags stay mounted until focus moves or the drag ends.

Scrolling vertically can reuse a cell template for a new record. Release record-specific resources in `disposeElement` and permanent controls in `disposeTemplate`. Supply stable row identities so selection and focus can follow a record and its embedded control through data updates.

## Accessibility

Name the grid and give columns meaningful headers. Arrow keys move focus without changing selection. Left and Right move between cells. Up and Down keep focus in the same column. Enter or Space selects the row. Embedded controls handle their own input and need accessible names.
