# Canvas workspace reference

## Open and mount

Use the [ownership guide](../../../../src/ash/sessions/contrib/artifact/README.md#ownership-and-maintenance) to locate the contribution for a change.

1. Register the document capabilities and the workspace constructor and help text together with [registerCanvasWorkspace](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasEditorCommands.ts). The registration also adds the standalone catalog source. Set `workspace.detail` to override the card description. [Motion](../../../../src/ash/sessions/contrib/motion/browser/motion.contribution.ts) calls `registerCanvasDocumentOptions` directly and registers its own `MotionEditorPane`. Steps 3 and 4 apply to Design, Whiteboard and Slides.
2. [Canvas commands](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasEditorCommands.ts) open an Agent Window entry or restore its label and URI. Keep the persisted kind separate from the workspace mode.
3. [CanvasEditor](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasEditor.ts) acquires a working copy for the input. Its host mounts the registered workspace for the resolved mode, binds the pane toolbar and owns pop-out behavior.
4. `CanvasWorkspace.create` creates a scoped service collection and one `CanvasEditorWidget`. The widget creates its view, camera, selection, inline overlays and applicable [registered contributions](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasEditorBrowser.ts), staying independent of bottom toolbar chrome. `createModeContent` assembles feature UI and mounts the workspace's bottom `FloatingToolbar` via `mountBottomToolbar` when needed. `bindToolbarContext` updates local menu state. `editorToolbarOptions` defaults to the workspace's scoped `IContextKeyService` and supplies scoped action renderers. `openDocumentMenu` selects the toolbar for the standalone Open document action. The widget disposes its contributions and the workspace disposes its view, toolbar and navigator.

Use `workingCopy.kind` to select document-specific contributions. `document.mode` selects a workspace. `CanvasEditorMode` determines the current interaction. The Motion tool within Design edits object keyframes. The [film editor](../../../../src/ash/sessions/contrib/motion/README.md) has a separate workspace ID and player. Retired `ash-artifacts:/sites` resources resolve in Design while keeping their original storage identity.

## Select capabilities

| Capability | Slides | Whiteboard | Design |
| --- | --- | --- | --- |
| Editor toolbar | View, Add slide and Present | Shared title actions | Shared title actions |
| View | Frame navigator, one-page editing, grid and presentation | Continuous board, fit content | Continuous design surface and HTML preview |
| Shape picker | Shared four-column grid with ten shapes | Five columns, select a drawing tool | Shared four-column grid with ten shapes |
| Properties | Slides pane with the canvas layer tree, page and selection controls, PPTX, PDF and PNG export and animation order, effects and timing | Page, selection and export controls | Custom pane |
| Feature edits | Layouts, notes and ordering | Notes and connected shapes | Frame presets, size variants, interactions and code |
| Public output | One page per visible slide in document order | One page including loose shapes and connectors | Pages with frame navigation and safe HTTP(S) links |

[registerCanvasProperties](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasPropertiesView.ts) takes a `CanvasPropertiesViewPane` constructor. The default pane shows page, selection and export controls. Override the layout for additional sections or provide a mode-specific dock.

## Trace a command

Follow the [canvas menu registrations](../../../../src/ash/sessions/contrib/artifact/CONTEXT_MENUS.md) from the pointer target to the editor-scoped selection and the command shared with the toolbar and keyboard.

- Register `pageView` in [canvas document options](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasDocumentOptions.ts) before creating a page editor. It supplies text presets, background labels and properties help. The editor omits Design modes, their export formats and layout and vector commands. `usePageView` supplies the current frame and delegates image import to the workspace.
- [Slides actions](../../../../src/ash/sessions/contrib/slides/browser/slidesActions.ts) register content and view commands with `registerCanvasWorkspaceAction`. `SlidesWorkspace` wires the navigator, page view, layouts and presentation events. `SlidesTools` implements insertion. `SlidesView` owns the rail, grid, rulers, zoom and notes UI. Its callback commits notes to the current frame.
- [Whiteboard actions](../../../../src/ash/sessions/contrib/whiteboard/browser/whiteboardActions.ts) select shared tool commands and dispatch board operations. `WhiteboardTools` owns the active shape and popup. [renderCanvasShapePicker](../../../../src/ash/sessions/contrib/canvasEditor/browser/widget/canvasShapePicker.ts) creates buttons and handles keyboard focus. Each caller supplies geometry, navigation policy, selection behavior and dismissal.
- `CanvasWorkspace.resolveActionTarget` accepts the originating workspace or widget and checks the scoped precondition. Only a shortcut with an omitted target may use the focused widget. A stale explicit target must fail. `appendArtifactToChatDraft` checks both source and conversation around the asynchronous reveal.
- Supply `provideExports` on the document kind. Call `registerCanvasSource(kind)` to support editable Ash files. Follow the [artifact export contract](../../../../docs/design/export.md#responsibilities) for Properties and cards. Keep export actions out of title menus, canvas context menus and mode toolbars.

## Public sharing

- Supply `publicHtmlLayout` in the document options and keep [preview and HTML rendering](../../../../src/ash/sessions/contrib/canvasEditor/browser/export/canvasPreview.ts) independent of Share. [Artifact card actions](../../../../src/ash/sessions/contrib/artifact/browser/artifactCatalog.ts) bind the output to a document identity stable across renames and unique to a copy.
- Use [Share](../../../../src/ash/sessions/contrib/share/browser/shareActions.ts) for every public artifact link. A new kind supplies a source and renders its public files on demand. Exclude hidden layers, speaker notes, comments and editable data. Keep **Copy link** inside **Share**. Use `ash://artifact/open/` only for local workspace navigation.
- Use [draftShareSource](../../../../src/ash/sessions/contrib/artifact/browser/artifactDraftCatalog.ts) for draft-backed editors and the same provider for both the card and widget. [Sheets](../../../../src/ash/sessions/contrib/sheets/browser/sheetDraft.ts) shares calculated values from visible worksheets. [Data](../../../../src/ash/sessions/contrib/data/browser/dataShare.ts) shares dashboard results. [Docs](../../../../src/ash/sessions/contrib/docs/browser/docsShare.ts) can read the working copy or load a closed file asynchronously. Recheck the source after rendering and before upload.
- [ShareLinkService](../../../../src/ash/sessions/contrib/share/browser/shareLinkService.ts) manages credentials and serializes operations per resource. Render only on initial creation or explicit update. Reuse links across entry points. On deletion confirm and revoke the public copy before deleting the original. The [server](../../../../services/share/README.md) owns expiry and cleanup.

For upstream naming comparisons, inspect `workbench/contrib/notebook/browser/controller/coreActions.ts` and `notebookEditorWidget.ts` under the local VS Code `src/vs` tree. Compare `comments/browser/commentsView.ts` and `commentThreadWidget.ts` for the feature and individual item distinction.

## Regression entry points

Use `src/ash/sessions/test/browser/canvasEditorWidget.test.ts` for lifecycle, commands, undo, packages and website export. Check `artifactProperties.test.ts` and `artifactEditorToolbar.test.ts` for shared behavior. Run `src/ash/sessions/contrib/slides/test/browser/slidesView.test.ts` for narrow or detached Slides editors, `sessionsLayout.test.ts` for shared Details across editor tabs and `test/integration/browser/sessionsArtifacts.integration.spec.ts` for real editor navigation. Check `test/architecture/layer-boundaries.test.ts` after moving dependencies.
