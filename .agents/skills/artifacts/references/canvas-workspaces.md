# Canvas workspace reference

This is a source map for the [artifact contract](../../../../src/ash/sessions/contrib/artifact/README.md). Paths below start at `src/ash/sessions/contrib`. Only relevant files are shown.

```text
share/
  common/share.ts
  browser/share.contribution.ts  browser/shareActions.ts  browser/shareService.ts  browser/sharePage.ts  browser/shareStorage.ts
artifact/
  common/artifactWorkspace.ts
  browser/
    artifactWorkspaceRegistry.ts  artifactWorkspaceHost.ts  artifactEditor.ts
    artifactEditorToolbar.ts      artifactConversationActions.ts
canvasEditor/
  common/canvasKinds.ts
  browser/
    canvasShare.ts               canvasDocumentOptions.ts
    canvasWorkspace.ts           canvasOpener.ts          canvasProperties.ts
    canvasWorkingCopyService.ts  canvasWorkingCopy.ts     canvasFrameNavigator.ts
    canvasEditorExtensions.ts    canvasEditorBrowser.ts   canvasEditorActions.ts
    widget/canvasEditorWidget.ts widget/canvasShapePicker.ts
slides/browser/
  slides.contribution.ts  slidesWorkspace.ts  slidesActions.ts
  slidesView.ts           slidesViewActions.ts  slidesTools.ts
  slideLayouts.ts         slideShapes.ts        slideShapeSelectionOverlay.ts
  media/
whiteboard/browser/
  whiteboard.contribution.ts  whiteboardWorkspace.ts  whiteboardActions.ts
  whiteboardTools.ts          whiteboardShapes.ts     whiteboardConnections.ts
  media/
design/browser/
  design.contribution.ts  designWorkspace.ts  designPropertiesView.ts  code/
```

## Open and mount

The [registry](../../../../src/ash/sessions/contrib/artifact/browser/artifactWorkspaceRegistry.ts) stores a descriptor per workspace. The key contracts below omit unrelated members.

```ts
interface ArtifactWorkspaceContribution {
    readonly id: ArtifactWorkspaceId
    readonly resourceKinds?: readonly string[]
    open(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): Promise<void>
    resolve(services: IInstantiationService, resource: URI): Promise<IArtifactWorkspaceDocument | undefined>
    mount(services: IInstantiationService, container: HTMLElement, document: IArtifactWorkspaceDocument): IArtifactWorkspace
}
```

1. A feature calls [registerCanvasWorkspace](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasWorkspace.ts) with its metadata and workspace constructor. The adapter provides `open`, `resolve` and `mount`.
2. `openCanvasDocument` builds the Agent Window entry. Restoration uses the persisted resource. The resource selects the resolver before the pane exists. `CanvasWorkingCopyService` owns the document and history across panes.
3. `ArtifactEditor.setInput` resolves the resource. [ArtifactWorkspaceHost](../../../../src/ash/sessions/contrib/artifact/browser/artifactWorkspaceHost.ts) looks up the workspace by `document.mode`, mounts it and owns the header. `IArtifactWorkspace` supplies DOM, title, visibility, layout, focus, accessibility and optional title actions. The host disposes the instance when the pane clears its input.
4. `CanvasWorkspace.create` creates a scoped service collection and one `CanvasEditorWidget`. The widget initializes registered `ICanvasEditorContribution` instances. `createModeContent` assembles feature UI. `bindToolbarContext` updates local menu state. `editorToolbarOptions` supplies scoped action renderers. `openDocumentMenu` selects the toolbar for the standalone Open document action. The widget disposes its contributions and the workspace disposes its view and navigator.

Use `workingCopy.kind` to select document-specific contributions. `document.mode` selects a workspace. `CanvasEditorMode` determines the current interaction. Motion uses the Design workspace. Retired `ash-artifacts:/sites` resources resolve in Design while keeping their original storage identity.

## Select capabilities

| Capability | Slides | Whiteboard | Design |
| --- | --- | --- | --- |
| Editor toolbar | View, Add slide and Present | Shared title actions | Shared title actions |
| View | Frame navigator, one-page editing, grid and presentation | Continuous board, fit content | Continuous design surface and HTML preview |
| Shape picker | Four columns, direct insertion | Five columns, select a drawing tool | Standard canvas tools |
| Properties | `basic` with the current slide background and SVG export | `basic` | Custom pane |
| Feature edits | Layouts, notes and ordering | Notes and connected shapes | Frame presets, interactions and code |
| Public output | One page per visible slide in document order | One page including loose shapes and connectors | Pages with frame navigation and safe HTTP(S) links |

[registerCanvasProperties](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasProperties.ts) accepts metadata with `preset: 'basic'` or `preset: 'layout'`, or a custom pane constructor. Brand uses `layout` for components, resources and layout guides. Design and Motion have specialized controls. Property panes follow the active editor.

## Trace a command

- Register `pageView` in [canvas document options](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasDocumentOptions.ts) before creating a page editor. It supplies the background labels and properties help. The editor omits Design modes, their export formats and layout and vector commands. `usePageView` supplies the current frame and delegates image import to the workspace.
- [Slides actions](../../../../src/ash/sessions/contrib/slides/browser/slidesActions.ts) register content operations. `SlidesWorkspace` wires the navigator, page view, layouts and presentation events. `SlidesTools` implements insertion. `SlidesView` owns the rail, grid, rulers, zoom and notes UI. Its callback commits notes to the current frame. `slidesViewActions.ts` addresses the view directly.
- [Whiteboard actions](../../../../src/ash/sessions/contrib/whiteboard/browser/whiteboardActions.ts) select shared tool commands and dispatch board operations. `WhiteboardTools` owns the active shape and popup. [renderCanvasShapePicker](../../../../src/ash/sessions/contrib/canvasEditor/browser/widget/canvasShapePicker.ts) creates buttons and handles keyboard focus. Each caller supplies geometry, navigation policy, selection behavior and dismissal.
- `CanvasWorkspace.resolveActionTarget` accepts the originating workspace or widget and checks the scoped precondition. Only a shortcut with an omitted target may use the focused widget. A stale explicit target must fail. `appendArtifactToChatDraft` checks both source and conversation around the asynchronous reveal.
- [DesignWorkspace](../../../../src/ash/sessions/contrib/design/browser/designWorkspace.ts) supplies website export through `exportActions`. Export serializes visible top-level frames to navigable HTML.

## Public sharing

- Select a layout in `registerCanvasDocumentOptions`. [canvasShare](../../../../src/ash/sessions/contrib/canvasEditor/browser/canvasShare.ts) supplies the same `shareSource.resource` for the editor and card. Use a document identity stable across renames and unique to a copy. Check `isCurrent()` again after asynchronous work.
- Use [Share](../../../../src/ash/sessions/contrib/share/browser/shareActions.ts) for every public artifact link. A new kind supplies a source and renders its public files on demand. Exclude hidden layers, speaker notes, comments and editable data. Keep **Copy link** inside **Share**. Use `ash://artifact/open/` only for local workspace navigation.
- Use [draftShareSource](../../../../src/ash/sessions/contrib/artifact/browser/artifactDraftCatalog.ts) for draft-backed editors and the same provider for both the card and widget. [Sheets](../../../../src/ash/sessions/contrib/sheets/browser/sheetShare.ts) shares calculated values from visible worksheets. [Data](../../../../src/ash/sessions/contrib/data/browser/dataShare.ts) shares dashboard results. [Docs](../../../../src/ash/sessions/contrib/docs/browser/docsShare.ts) can read the working copy or load a closed file asynchronously. Recheck the source after rendering and before upload.
- [ShareService](../../../../src/ash/sessions/contrib/share/browser/shareService.ts) manages credentials and serializes operations per resource. Render only on initial creation or explicit update. Reuse links across entry points. On deletion confirm and revoke the public copy before deleting the original. The [server](../../../../services/share/README.md) owns expiry and cleanup.

For upstream naming comparisons, inspect `workbench/contrib/notebook/browser/controller/coreActions.ts` and `notebookEditorWidget.ts` under the local VS Code `src/vs` tree. Compare `comments/browser/commentsView.ts` and `commentThreadWidget.ts` for the feature and individual item distinction.

## Regression entry points

Use `src/ash/sessions/test/browser/canvasEditorWidget.test.ts` for lifecycle, commands, undo, packages and website export. Check `artifactProperties.test.ts` and `artifactEditorToolbar.test.ts` for shared behavior. Run `src/ash/sessions/contrib/slides/test/browser/slidesView.test.ts` for narrow or detached Slides editors, `sessionsLayout.test.ts` for shared Details across editor tabs and `test/integration/browser/sessionsArtifacts.integration.spec.ts` for real editor navigation. Check `test/architecture/layer-boundaries.test.ts` after moving dependencies.
