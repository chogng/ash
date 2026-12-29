---
title: "List view"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/list/listView.ts"
  fixtures:
    - "shared/SelectAndList/ash-high-contrast-dark"
  api:
    - "ListViewOptions.sizing"
    - "ListViewOptions.getId"
    - "ListViewOptions.getHeight"
    - "ListViewOptions.onDidRemoveRow"
    - "DynamicListOptions.supportDynamicHeights"
    - "ListView.layout"
    - "ListView.measureRows"
    - "ListView.remeasureRows"
    - "ListView.geometry"
    - "ListView.withScrollAnchorAtBottom"
    - "ListView.reveal"
---

# List view

## Overview

A [list view](listView.ts) lays out rows and manages the lifetime of rendered items. Use a [list widget](listWidget.ts) for selection and keyboard interaction, a [tree](../tree/abstractTree.ts) for hierarchy or a [table](../table/table.design.md) for comparable columns.

## Usage

By default, a list creates a [scrollable element](../scrollbar/scrollable-element.design.md). A bounded viewport with a row height delegate virtualizes rows. For a group that scrolls with its parent, set `sizing: 'fit-content'` and allow the full content height. Wheel input then reaches the parent and keyboard navigation should reveal the focused row in the page.

ListView keeps measured sizes and offsets in its own [RangeMap](rangeMap.ts). Other components can read the positions through `List.geometry`. [getVisibleRange](../../../common/virtualizer.ts) expands the viewport by a pixel buffer before adding any requested neighboring items. ListView uses a 200 px buffer by default. Set `overscanRows` to buffer a fixed number of rows instead.

## Dynamic rows

Use `supportDynamicHeights: true` with a stable `getId` and a height estimate from `getHeight`. By default [List](listWidget.ts) creates its own scrollable element. Pass an existing `viewport` when native controls share their parent’s scroll container. The host keeps its accessibility role and List tracks logical focus as controls receive focus.

Call `layout(height)` to mount the visible rows. After the renderer updates their content, `layoutViewport()` measures the rows and updates the scroll range. Pass a saved `getViewportAnchor()` result to retain a row’s position or `'bottom'` to follow appended content. Calling `layout(0)` releases mounted controls through `disposeItem` and keeps measured heights for reopening.

For hierarchical data, [ObjectTree](../tree/objectTree.ts) takes identity from `modelOptions.identityProvider`. Set the hierarchy with `setChildren` or replace one branch with `setNodeChildren`. [AbstractTree](../tree/abstractTree.ts) passes the visible nodes to List in display order. This lets a log group replies under their requests while its rows stay in document flow.

Register `renderRow` and `disposeItem` when constructing the list. Call `layout(height)` during the host's layout pass. Use `Infinity` to show all rows for screen readers. The list observes mounted rows and the viewport while virtualizing. Use `onDidResize` to collect heights for a single `measureRows` call per frame. Supply the wrapping width to invalidate stale measurements when text reflows. Wrap the update in `withScrollAnchorAtBottom` when following new content.

Enable `userSelection` to preserve native text selections and `focusNeighbors` to keep adjacent keyboard targets mounted. Use `keepMounted` for live editors and media. The renderer can save state in `beforeRemove`, release resources in `disposeItem` and restore scroll positions in `onDidMount`.

## Drag and drop

Use `dnd` for native transfers between lists or applications. For pointer reordering inside one list, pass `getDragHandle`, `createDragPreview` and `onReorder` to `ListViewOptions.reorder`. The preview stays mounted outside the scrolling rows. DnD waits for the drag threshold, captures the pointer, moves the preview and restores the cursor on release or cancellation. ListView handles edge scrolling.

Both options can coexist. Supply a handle through `reorder` for a movable range and return no native drag URI for that row. ListView supplies the mounted rows, tracks the source ID across updates and excludes the source range from hit testing. ObjectTree maps nodes to row ranges and handles hover expansion.

The default preview is a thumbnail of the pressed row with the pointer at the grab point. The browser carries the thumbnail across windows. Set `liveDragPreview` for in-window drags that need dynamic destination hints. This lifts the same thumbnail and keeps the source space empty. A pointer reorder can lift a whole row range. Only tabs use a caption capsule. Sources that transfer plain text write it in `onDragStart` independently of the preview.

The receiver supplies the position, an optional action label and the operation for release. DnD shows the action label inside the live thumbnail until the pointer leaves the receiver. DropFeedback paints the resolved elements and insertion edge. DnD sets the cursor on the capture surface for pointer gestures and uses the browser drop effect for native transfers.

Both paths use `ListDragOverEffectPosition` for feedback. An insertion after a row uses the next row's leading edge when available. In a wrapping grid, `GridList` resolves the column and keeps the marker on the chosen cell edge, including at line breaks. Reorder callbacks receive flat item indexes.

The list widget accepts `listDropBetweenBackground`, `listDropBetweenThickness` and `listDropBetweenRadius` in its styles. The default marker is a one-pixel line in the focus border color.

## Grids

Use [GridList](gridList.ts) for a flat sequence of cards that reflows as the container width changes. [GridColumnLayout](../../../common/virtualizer.ts) fits all columns into the available width. ListView virtualizes whole rows. GridList tracks the focused card and scroll anchor by item ID so they survive a change in column count.

For a [table](../table/table.design.md), List manages row selection and focus. [GridVirtualizer](../../../common/virtualizer.ts) reads live column measurements from the header to calculate `visibleColumns` and `revealColumn`.

A spreadsheet shares its two-axis scroll container with List. Omit `getId` for rows addressed by position. Use `remeasureRows` to apply manual heights and calculate the remaining height of merged cells from earlier rows in the same pass. Pass `List.geometry` to `GridVirtualizer.visible` and `reveal` alongside the viewport. Return the computed range and offscreen owners of visible cells from `getRenderRange`. List inserts spacers between these rows and keeps the focused editor mounted. The spreadsheet manages cell editing and rectangular selection.

## Row layout

Let the row background extend under an overlay track when the presentation calls for it. Keep labels and actions clear of the track using the [shared row geometry](list.css). Renderers arrange their content within that space. Reserving track width again would shift every trailing action.

## Accessibility

Keep a stable identity as results move. When reusing a row, update its accessible name, action targets and state together. Distinguish moving offscreen from permanent removal so retained rows stay usable and discarded rows release their resources.
