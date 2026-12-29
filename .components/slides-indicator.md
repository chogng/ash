# Slides Indicator Overview

- **Location** `src/ash/sessions/contrib/slides/browser/slidesView.ts`
- **Type** Page navigation and thumbnail insertion indicators
- **Layer** Sessions, using the Workbench index rail and base list controls

## Purpose

The Slides editor highlights the current page with a short stroke between two arrows or an outline around its thumbnail. During a drag, a separate line shows where the slide will land. Previewing a destination leaves the selection unchanged.

## Scope

- **Compact navigation** appears in single-slide view when the editor is narrower than 752 CSS pixels or **View → Slide thumbnails** is off. The arrows step one page and disable at the ends. The marks open a thumbnail preview over the canvas.
- **Inline navigation** uses a sidebar at 752 px and above when thumbnails are enabled. Grid view wraps thumbnails into rows. Both layouts support reordering. The compact popup only supports navigation.
- The header Pages picker and presentation counter have separate controls. The [thumbnail backdrop overview](slides-thumbnail-backdrop.md) covers the sidebar surface, cover badge and page actions.

## Screenshots

These Chromium captures show the same four-slide deck with **Launch schedule** selected.

| Compact · Slide 2 of 4                                                                                                                  | Hover · Thumbnail preview                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| ![The second of four strokes is dark between the previous and next arrows beside Launch schedule.](assets/slides-indicator-compact.png) | ![Four thumbnails cover the left edge of the stationary slide. A blue outline marks slide 2.](assets/slides-indicator-preview.png) |

### Drag preview

Pressing a thumbnail keeps its hover outline and More button visible. Once the pointer moves more than 3 px along either axis, both the original thumbnail and its floating copy keep that styling. The insertion line follows the pointer. Passing over another slide leaves its controls hidden.

| Sidebar · Hover over slide 3                                                                                              | Sidebar · Drag slide 3 before slide 2                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Slide 3 has a gray hover outline and a More button. Slide 2 stays selected in blue.](assets/slides-indicator-hover.png) | ![Both the dimmed third thumbnail and the floating copy retain the gray outline and More button. A blue line marks the gap above slide 2.](assets/slides-indicator-drag.png) |

The current slide keeps its selection outline during a drag. Both layouts preserve the original page number until the drop.

| Sidebar · Slide 2 after slide 3                                                                                                                                                                      | Grid · Slide 4 before slide 2                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![The dimmed second row and its floating copy both show the number 2, selection outline, cover badge and More button. A horizontal line appears below slide 3.](assets/slides-indicator-sidebar.png) | ![The floating fourth thumbnail has its number and More button. Slide 2 retains the outline and a vertical line marks the gap before it.](assets/slides-indicator-grid.png) |

## Architecture

### High-Level Design

```text
SlideThumbnailList ⇄ CanvasFrameNavigator (frames, selectedId, select)
└── IndexRail
    ├── IndexRailStrip → arrows and marks
    │   └── IndexRailOverlay → preview position and motion
    └── IndexRailList
        ├── ListView → popup or sidebar
        ├── GridList → wrapped rows
        └── ListViewDragAndDrop
            ├── Preview → SlideThumbnailList.createDragPreview
            └── Drop → SlidesWorkspace → DocumentCommands.placeFrame
```

### Key Classes & Interfaces

- **`SlidesView`** chooses the layout. **`SlideThumbnailList`** binds frame IDs to the rail and renders numbered SVG previews. Selection changes update the active ID independently of document edits.
- **`IndexRailStrip`** sizes the marks to the available height. **`IndexRailOverlay.setRange`** shows up to 40 consecutive pages and keeps the current mark visible. Faded strokes at either end signal more pages in that direction.
- **`IndexRailList`** shares one navigation panel across layouts. It mounts rows on demand, sets `aria-current="page"` on the current thumbnail and maps flat reorder indexes back to frame IDs.
- **`ListReorder.createDragPreview`** lets Slides clone the entry at its original size and position outside the virtual list. The copy includes the number, artwork, outline, cover badge and More button. It excludes the last row’s Add button. The copy is inert and hidden from assistive technology.
- **`ListViewDragAndDrop`** marks the source for both moves and copies, including when scrolling remounts a row. It owns pointer capture, preview movement, edge scrolling and cleanup.
- **`ListView`** splits sidebar rows at their vertical midpoint. A drop after a row paints the line at the top of the next row when one exists. **`GridList`** splits cells at their horizontal midpoint and keeps the line on that cell even at a row break.

### Key Files

- `src/ash/sessions/contrib/canvasEditor/browser/canvasFrameNavigator.ts` owns frame order lookup and selection per editor.
- `src/ash/sessions/contrib/slides/browser/slidesView.ts` connects navigation, layout and drag previews.
- `src/ash/sessions/contrib/slides/browser/media/slidesView.css` shares hover styling between the thumbnail and its copy and spaces the 4 px insertion line around the selection outline.
- `src/ash/workbench/contrib/indexRail/browser/indexRail.ts` handles steps, hover intent, dismissal and focus transfer between layouts.
- `src/ash/workbench/contrib/indexRail/browser/indexRailOverlay.ts` positions the popup around the pointer or current page and animates the transition.
- `src/ash/workbench/contrib/indexRail/browser/indexRailList.ts` manages thumbnail identity, virtualization and keyboard navigation.
- `src/ash/workbench/contrib/indexRail/browser/media/indexRail.css` styles the marks, arrows and preview card.
- `src/ash/base/browser/ui/list/list.ts` defines the preview and drop callbacks for pointer reordering.
- `src/ash/base/browser/ui/list/listView.ts`, `src/ash/base/browser/ui/list/gridList.ts` and `src/ash/base/browser/ui/list/list.css` resolve and paint the insertion edge.
- `src/ash/sessions/contrib/slides/browser/slidesWorkspace.ts` passes a completed drop to `src/ash/sessions/contrib/canvasEditor/common/commands/documentCommands.ts` as one undoable move or copy.

## Development Guidelines

- Hovering or clicking the marks opens the preview near the pointer without selecting the row underneath. Enter opens it on the current thumbnail. Arrow keys, Home and End move selection. Escape restores focus to the trigger. Activating a thumbnail returns focus to the editor.
- The same entry rule covers pointer hover, the list’s `.ash-dnd-dragging` source and the inert `.ash-slide-drag-preview`. It keeps the selection outline on the current page. The preview adds a shadow and renders at 90% opacity. The list keeps the grab point fixed even if the source scrolls out of view.
- A move dims the source to 40% and preserves the selected frame ID. Alt or Option at pointer-down keeps the source at full opacity and selects the new copy on drop. Escape and release outside the list clear the preview and marker without editing the deck.
- Verify long decks and clipped ends in `src/ash/workbench/contrib/indexRail/test/browser/indexRail.test.ts`. The Slides cases in `src/ash/sessions/contrib/slides/test/browser/slidesView.test.ts` compare hover and drag outlines, check page number contrast over a zoomed slide and cover the 751–752 px transition, focus, reduced motion, insertion edges and cancellation.
