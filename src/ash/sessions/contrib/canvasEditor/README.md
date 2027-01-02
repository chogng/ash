# Canvas Editor

Canvas Editor connects the [canvas model](../canvas/README.md) to the [artifact shell](../artifact/README.md). The editor pane owns its input, focus and visibility. The workspace supplies the tools for one kind of content. A working copy can outlive both.

## Opening a workspace

[Canvas kinds](../canvas/common/canvasKinds.ts) identify persisted documents before any UI loads. The document's workspace mode selects a workspace. The [interaction mode](common/canvasEditorModes.ts) selects a tool within an editor.

1. Design, Whiteboard and Slides call [`registerCanvasWorkspace`](browser/canvasEditorCommands.ts) with [document options](browser/canvasDocumentOptions.ts) and a workspace constructor. This also registers the standalone source and open command. `registerCanvasSource` adds editable Ash imports.
2. [CanvasEditor](browser/canvasEditor.ts) acquires the input's working copy. [CanvasWorkspace](browser/canvasWorkspace.ts) creates scoped services and a [widget](browser/widget/canvasEditorWidget.ts). The widget instantiates applicable [contributions](browser/canvasEditorBrowser.ts). The workspace mounts its own toolbar and navigation.
3. [CanvasEditorService](browser/canvasEditorService.ts) tracks visible editors for [Layers](browser/canvasLayersView.ts) and [Properties](browser/canvasPropertiesView.ts). Actions with an explicit target must still resolve to that workspace or widget and pass its scoped precondition. Only a shortcut without a target may fall back to the focused widget.

[Motion](../motion/README.md) uses the same document infrastructure. Its [registration](../motion/browser/motion.contribution.ts) supplies options for `CanvasWorkspaceId.Motion` and a dedicated `MotionEditorPane`. The same contribution registers `DesignMotionWidget` only for Design documents. That tool edits object keyframes inside [Design](../design/README.md).

## Canvas document lifetime

[CanvasWorkingCopyService](browser/workingCopy/canvasWorkingCopyService.ts) discovers saved packages from manifests. Catalog discovery retains card metadata and defers loading media and registering working copies. A failed directory can be retried independently.

| Resource                     | Resolution                                                                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ash-artifacts:/<kind>/<id>` | A specific Library package at `Artifacts/<kind>/<id>/`. Older ID-only pins and commands consult known entries first and require a unique match when probing paths. |
| `ash-artifacts:/<mode>`      | A standalone workspace. Its autosave pointer can refer to `Artifacts/<id>/`. An empty workspace initializes on first use.                                          |
| `ash-artifacts:/sites`       | A retired standalone address that retains its storage identity and opens in Design.                                                                                |

Restoration can resolve a tab's label without mounting the pane. Editors, previews, snapshots, chat tools and Share hold a reference through the end of their asynchronous work. Hiding a pane keeps the reference. Clearing its input releases it. The [working copy manager](../../../workbench/services/workingCopy/common/fileWorkingCopyManager.ts) can release a clean, unedited saved package after the last reference closes. The window retains created or edited copies for undo, autosave and retry.

| Lifetime          | State                                                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| Saved document    | Ordered objects, geometry, text, styles, media references and document-specific content                               |
| Live working copy | Shared model and history, original media, file resource, saved baseline, revision and pending operations              |
| Pane              | Camera, selection, current page, focused tool, pointer capture, previews, text composition, playback and preview URLs |

Two panes on the same resource share changes and undo. Hiding a pane cancels gestures and pauses playback. Disposal releases contributions, subscriptions and preview resources. When the last user releases a working copy, the service can release its write claim while retaining undo history. [Writer ownership](../../../../../docs/canvas-engine.md#multiple-windows) allows one writer per package. Another window can display a read-only saved snapshot.

## Saving and recovery

[CanvasWorkingCopy](browser/workingCopy/canvasWorkingCopy.ts) pins the snapshot to save, writes immutable blocks and media, then publishes the manifest against the expected file revision. Only successful publication advances the saved baseline. Later edits stay dirty. Undoing to the saved content clears the dirty state. Export leaves the baseline and history intact.

File notifications for a manifest or its ancestors schedule a recheck. Unscoped notifications cover every saved copy. A newer notification or baseline invalidates an outstanding result. A clean reload replaces the document and resets history. A dirty conflict preserves local changes and allows saving a separate package. Failed saves leave the work open for retry.

Backups carry the document and media for recovery. An unloaded movie can refer to an exact saved revision. Portable attachments include the bytes. Even an image removed from the latest snapshot can still be needed by undo. See [package compatibility](../../../../../docs/canvas-engine.md#file-compatibility) and [editable exports](../../../../../docs/design/export.md#editable-ash-files).

## Interaction and commands

The [input controller](browser/controller/canvasEditorInputController.ts) converts pointer coordinates and tracks the active gesture. A matching release commits one edit for all affected objects. Escape, lost capture, disposal or a competing edit discards the preview. A normal edit preserves selection for surviving IDs. Replacing the document resets selection.

[CanvasTextEditor](browser/widget/canvasTextEditor.ts) keeps the caret, selection, pending styles and IME composition in the pane. Double-click, Enter or F2 edits existing text. Clicking with the Text tool creates an auto-width box. Dragging creates a fixed box. Committed text uses canvas history. [Toolbars](../artifact/TOOLBARS.md) and [context menus](../artifact/CONTEXT_MENUS.md#canvas-context-menus) share commands and resolve their targets in the originating pane.

[Design](../design/README.md) and [Slides](../slides/README.md) use the split shape picker. The arrow changes the primary shape. The primary button starts placement. A click uses the default size, a drag sizes the shape and Escape cancels. Page workspaces declare `pageView` before widget creation and scope editing to the active frame.

## Whiteboard

[WhiteboardWorkspace](../whiteboard/browser/whiteboardWorkspace.ts) mounts a continuous board. [Board actions](../whiteboard/browser/whiteboardActions.ts) select drawing tools and dispatch note and connection commands. [WhiteboardTools](../whiteboard/browser/whiteboardTools.ts) uses the [shared shape picker](browser/widget/canvasShapePicker.ts) to activate a shape directly. [Connections](../whiteboard/browser/whiteboardConnections.ts) keep endpoints attached as objects move.

[Free preview](../whiteboard/browser/whiteboardPresentation.ts) fits all visible content, including loose objects, in an independent camera. Drag or use arrow keys to pan, use + or − to zoom and 0 to fit. **Present frames** is available for visible top-level sections. The [frame navigator](browser/canvasFrameNavigator.ts) starts with the first section in document order. Left and Right move between sections. Both modes preserve the editing camera, selection and history.

## Verification

[Editor tests](test/browser/canvasEditor.test.ts) and [widget tests](../../test/browser/canvasEditorWidget.test.ts) cover pane and document behavior. Exercise concurrent opens, cancellation, last-reference release, editing during save, backup recovery and conflicts when changing lifetime rules. [Opening measurements](../../../../../docs/research/canvas-open.md) provide the performance context.
