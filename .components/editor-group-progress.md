# Editor Group Progress Overview

- **Location** `src/ash/workbench/browser/parts/editor/editorGroupView.ts`
- **Type** Editor group service and loading indicator
- **Layer** Workbench, with Agent Window presentation in Sessions

## Purpose

Each editor group has one progress bar. In the Agent Window it overlays the Editor Group Header separator, so a slow editor can signal activity without moving the content or taking focus.

## Scope

The indicator covers pending editor opens and work reported by panes in the same group. It supports both measured progress and an indeterminate sweep. The producer owns cancellation and error handling. Window progress, notifications and loading indicators inside documents have separate lifecycles.

## Architecture

### High-Level Design

```text
EditorGroupView
├── EditorPanes.setPending ─┐
├── Pane-initiated work ────┴─→ IEditorProgressService
│                               └── EditorProgressIndicator
└── ProgressBar ◄───────────────────────────┘
    ├── Local header     → bottom of the tabs and actions row
    ├── Tabs in titlebar → editor column at the titlebar separator
    └── Hidden header    → top of the group
```

The automatic delay starts when the pane becomes pending, before input preparation and `setInput`. It is 800 ms for ordinary opens and 3,200 ms for restoration. An inactive open uses a no-op runner when a pane is already active. Completion, failure or supersession clears the matching runner. A late result cannot clear a newer pane's progress.

`EditorGroupView.setTabStripHost` delegates bar placement to `setProgressBarHost`, which moves the existing element. With hosted tabs, the editor column spans the entire separator, including the area under the side panel buttons. With local tabs, the bar follows the bottom of the last row above the breadcrumbs.

### Key Classes & Interfaces

- **`EditorGroupView`** owns the bar, registers the service in its child instantiation service and selects the host. Its `isOpening` flag allows progress before the first input becomes active.
- **`EditorPanes`** pairs a pending pane with its `IProgressRunner` and ends the runner when that pane clears or is disposed.
- **`IEditorProgressService`** exposes `show` and `showWhile` to panes. A runner accepts a total, increments and completion.
- **`EditorProgressIndicator`** extends `ScopedProgressIndicator` with one current reporter per group. A new report replaces the previous one. Switching editors or closing the last editor retires the current report.
- **`ProgressBar`** renders a native progress element. The group supplies its localized accessible name. An absent value means indeterminate work. Zero is a measured value.

### Key Files

- `src/ash/platform/progress/common/progress.ts` defines the service, runner contracts and no-op runner.
- `src/ash/workbench/services/progress/browser/progressIndicator.ts` manages delay timers, reporter replacement and updates to the bar.
- `src/ash/workbench/browser/parts/editor/editorGroupView.ts` connects opening, service registration, placement and disposal.
- `src/ash/workbench/browser/parts/editor/editorPanes.ts` starts and clears automatic progress.
- `src/ash/workbench/browser/parts/editor/editorTitleControl.ts` exposes the local header row and its visibility.
- `src/ash/sessions/browser/desktopWorkbench.ts` supplies separate hosts for the titlebar tab strip and the full-width separator.
- `src/ash/base/browser/ui/progressbar/progressbar.ts` and `src/ash/base/browser/ui/progressbar/progressbar.css` implement the shared control and default thin style.
- `src/ash/workbench/browser/parts/editor/media/editorTitleControl.css` draws the separator and preserves progress in toolbar-only layouts.
- `src/ash/workbench/browser/parts/editor/media/editorgroupview.css` positions the overlay and lets pointer events pass through.
- `src/ash/sessions/browser/parts/media/editorPart.css` aligns the bar to the one-pixel stroke and defines the Agent Window sweep, fades and accessibility variants.

## Development Guidelines

Resolve the service from the pane's group. Keep opening delays and reporter ownership in the workbench. Keep the sweep scoped to indeterminate editor progress in Sessions so measured values and other progress bars retain their behavior.

The sweep spans 53% of the separator and crosses it in two seconds. Its center uses the theme foreground at 38% opacity. The first pass starts 400 ms into the cycle. The bar fades in over 150 ms and out over 250 ms. Reduced motion keeps a centered, stationary gradient. High-contrast themes use the accent foreground, and forced colors use the system highlight.

Check timing, superseded opens, failures, disposal and group isolation in `src/ash/workbench/browser/parts/editor/test/browser/editorPart.test.ts`. The slow editor fixture in `test/fixtures/browser/multiHostSessionsFixture.ts` holds an open pending while `src/ash/sessions/test/browser/titlebarLayout.test.ts` checks both header hosts, resizing, focus, content bounds and the painted gradient across themes.
