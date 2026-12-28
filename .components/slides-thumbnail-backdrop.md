# Slides Thumbnail Backdrop Overview

- **Location** `src/ash/sessions/contrib/slides/browser/media/slidesView.css`
- **Type** Slide navigation overlay
- **Layer** Sessions, using Workbench navigation and base list controls

## Purpose

A zoomed slide can extend beneath the thumbnail sidebar. The backdrop softens the canvas behind the page numbers and previews while keeping the thumbnails, selection outline and keyboard focus ring sharp. The canvas below the list accepts gestures outside the add button.

## Scope

The effect applies in single-slide view when thumbnails are enabled and the editor is at least 752 CSS pixels wide. The 160 px sidebar reserves space for fitting the slide and centering the tools. The canvas viewport spans both columns. Grid view and the compact navigation popup share the thumbnail renderer and have their own backgrounds.

## Architecture

### High-Level Design

```text
SlidesView
├── CanvasEditorWidget.pageTransform + CanvasFrameNavigator.selectedFrame
│   └── updateOverlays → --ash-slide-backdrop → tint and page number color
└── SlideThumbnailList → IndexRail → inline thumbnail list
    ├── Sidebar ::before → stationary backdrop behind the rows
    ├── Sidebar → ListView → --slide-rows height anchor
    ├── Grid → GridList → ListView
    └── Shared actions
        ├── Thumbnail → page selection and cover badge
        ├── ListViewDragAndDrop → insertion gap → DocumentCommands.placeFrame
        ├── More actions → SlidesWorkspace.thumbnailActions(frameId)
        └── Last row → SlideLayoutPicker.addSlide()
```

As the slide’s left edge moves from 64 px to 0 px inside the viewport, the tint shifts from the themed canvas surface to the slide fill. Page numbers use the contrasting black or white ink for that blend. The calculation uses the frame fill, so individual images and text passing under a number do not change its color.

The backdrop height follows the scroll content plus the top inset, capped at the sidebar height. A 48 px backdrop blur and a translucent tint soften the canvas. Two intersecting masks fade the effect at the right edge and across the bottom 40 px. High contrast, forced colors and reduced transparency use a solid themed surface and standard label colors.

Each preview has a fine border and two shadows. Hover adds a soft outline around the preview. The current page has a white inner ring and a theme accent outline. These states keep the same bounds. A separate button in the lower right opens the page menu. Right-click and Shift+F10 open the same menu. Opening or dismissing it preserves the active page.

In the sidebar and grid, **Set as cover** assigns the target slide as the deck preview without changing the presentation order or current page. The sidebar, grid and compact popup mark that slide with a small image icon in the lower left. The command is disabled on the current cover. Assigning a different slide replaces the previous cover.

The composition stores the optional `coverFrameId` of a top-level slide. Reordering preserves this ID. Deleting that slide clears the ID in the same undo step. The library, share preview and inserted snapshots use the chosen slide or fall back to the first visible frame. The fallback has no badge.

The add button follows the last visible row when the end of the deck is mounted. It sits outside the measured row height so the backdrop ends at the last thumbnail. With a fine pointer, hovering or focusing the list reveals the button. Adding a slide uses the same layout picker as the header.

Dragging an inline thumbnail keeps the source in place at 40% opacity. The floating preview includes the cover badge. The blue insertion line follows the nearest thumbnail’s vertical midpoint in the sidebar and horizontal midpoint in the grid. At the viewport edges the list scrolls under the pointer. The list viewport owns pointer capture so the source can scroll out of the virtual list. Escape and releasing outside the rail cancel the drag.

Moving preserves the active slide. Holding Alt or Option when starting a drag inserts a copy and activates it. Only a completed drop changes the document. A move or copy takes one undo step.

### Key Classes & Interfaces

- **`SlidesView`** selects the layout and updates the backdrop on selection, zoom and pan.
- **`SlideThumbnailList`** renders numbered SVG previews and connects selection to the frame navigator.
- **`SlidesWorkspace`** resolves menu actions against the target frame ID and routes edits through the canvas document.
- **`IndexRail`** switches between inline and popup navigation. The sidebar uses one `ListView` row per item. Grid mode adds `GridList` for responsive columns and keyboard navigation.

### Key Files

- `src/ash/sessions/contrib/slides/browser/slidesView.ts` owns the layout threshold, overlay updates and thumbnail renderer.
- `src/ash/base/browser/ui/list/listView.ts` handles drag feedback, scrolling and cancellation.
- `src/ash/base/browser/ui/list/list.css` draws the shared insertion indicator with color, thickness and radius provided by the host.
- `src/ash/sessions/contrib/canvasEditor/common/commands/documentCommands.ts` moves or duplicates a root frame at the requested gap.
- `src/ash/sessions/contrib/slides/browser/slidesWorkspace.ts` handles page duplication, movement, link copying and deletion.
- `src/ash/sessions/contrib/canvasEditor/common/model/canvasModel.ts` commits cover changes and reconciles the cover with document edits.
- `src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.ts` validates and serializes the cover ID and selects the preview scene.
- `src/ash/sessions/contrib/slides/browser/media/slidesWorkspace.css` sets the sidebar width.
- `src/ash/sessions/contrib/slides/browser/media/slidesView.css` defines the backdrop, masks, contrast rules and pointer targets.
- `src/ash/sessions/contrib/canvasEditor/browser/widget/canvasEditorWidget.ts` exposes the page transform and view changes.
- `src/ash/sessions/contrib/canvasEditor/browser/canvasFrameNavigator.ts` supplies the active frame and selection events.
- `src/ash/workbench/contrib/indexRail/browser/indexRailList.ts` maps flat item positions to stable IDs. Only grid mode delegates column selection to `src/ash/base/browser/ui/list/gridList.ts`.
- `build/lib/stylelint/ash-known-variables.json` registers the backdrop color property.

## Development Guidelines

Keep the backdrop on the sidebar pseudo-element so it stays still as rows scroll. Scope the height anchor to each sidebar. Only the list and scrollbar should capture pointer input within the sidebar.

Run the thumbnail sidebar and hover cases in `src/ash/sessions/test/browser/sessionsLayout.test.ts`. Check the 751–752 px transition, keyboard focus, menu targeting, zoomed page contrast and panning below the last row. Compare a short deck with a scrolling deck in light and dark themes, then verify the solid fallback with reduced transparency.
