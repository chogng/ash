# Artifact links

A link belongs to a selection in one editor. A destination belongs to the current document or to an external address. These have separate registration points so a new destination becomes available on every supported surface.

**Copy link** on a selection copies its stored destination. **Copy link to selection** creates a location in the current workspace. To publish a snapshot for someone else, use [Share](../../../../../docs/design/sharing.md#link-or-share). See the [artifact guide](README.md#export-and-sharing) for the editor and card entry points.

## Registration

| Responsibility                                                                                                      | Owner                                                           |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Register ordered target groups and evaluate their `when` predicates for the originating editor                      | [ArtifactLinkTargetRegistry](common/artifactLinkTargets.ts)     |
| Search labels, descriptions and fragment aliases, accept addresses, mark the current target and handle cancellation | [Quick Pick](browser/artifactLinkCommands.ts)                   |
| Place and execute Insert or Edit, Open, Copy and Remove                                                             | [registerArtifactLinkCommands](browser/artifactLinkCommands.ts) |
| Register Sheets and Data link actions, Go to and Copy link to selection                                             | [registerDraftLinkActions](browser/artifactLinkCommands.ts)     |
| Render the destination label and registered actions in properties                                                   | [ArtifactLinkProperties](browser/artifactProperties.ts)         |
| Translate the selection to a document edit, check its lifetime and recover focus                                    | The editor that supplied the selection                          |

Each family has a typed registry. Only provider descriptors live across invocations. Target enumeration is lazy. Never cache an editor, a list of headings or a slide order in a contribution.

| Selection                                                             | Command prefix           | Storage                                      |
| --------------------------------------------------------------------- | ------------------------ | -------------------------------------------- |
| [Canvas text](../canvasEditor/browser/controller/canvasActions.ts)    | `sessions.design.text`   | Character runs                               |
| [Canvas objects](../canvasEditor/browser/controller/canvasActions.ts) | `sessions.canvas.object` | A click interaction                          |
| [Docs text](../docs/browser/docsToolbar.ts)                           | `sessions.docs`          | A Markdown link around the label             |
| [Docs image](../docs/browser/docsToolbar.ts)                          | `sessions.docs.image`    | A Markdown link around the original image    |
| [Sheets cell](../sheets/browser/sheetActions.ts)                      | `sheet`                  | Worksheet `links` keyed by the cell address  |
| [Data card](../data/browser/dataLinkActions.ts)                       | `data`                   | Data document `links` keyed by the widget ID |

The context menu, selection toolbar, properties and Ctrl/Cmd+K dispatch the same `.link` command for each row. The Link submenu and properties also expose `.openLink`, `.copyLink` and `.removeLink`. A selection containing several different links can be edited or cleared. Opening and copying require a single destination. The host checks the editor, document revision and selection again after asynchronous work.

The [web provider](common/artifactWebLink.ts) accepts HTTP and HTTPS without credentials. [Docs](../docs/browser/docsToolbar.ts) adds email addresses for text. Sheets enables them for cells. External opening disables command execution. Local references resolve only through the current editor's providers. Copying a local target copies a fragment that can be pasted into the same document's picker. [Copy link to slide](../slides/browser/slidesWorkspace.ts) separately creates a workspace link that opens a slide in Ash.

## Canvas destinations

[Canvas page links](../canvasEditor/browser/canvasFrameNavigator.ts) enumerate visible top-level frames, excluding component definitions. A page editor reveals the target page. A free canvas selects and fits the target artboard. [Design](../design/browser/design.contribution.ts) supplies artboard labels. [Slides](../slides/browser/slides.contribution.ts) supplies numbered slide labels and a separate navigation group. Whiteboard pictures keep their existing web links.

[Page references](../canvas/common/model/canvasInteractions.ts) convert between text fragments and native click actions.

| Destination    | Text run                                                        | Object action                 |
| -------------- | --------------------------------------------------------------- | ----------------------------- |
| Web            | HTTP or HTTPS address                                           | `url` with `url`              |
| Fixed frame    | `#frame-<uuid>`                                                 | `navigate` with `destination` |
| Relative slide | `#slide-next`, `#slide-previous`, `#slide-first`, `#slide-last` | `navigate` with `relative`    |

Fixed links follow frame identity through renames and reordering. Duplicating a set remaps links between its members. Deleting a destination removes affected wires and text references in the same undo entry. The [simple object editor](../canvas/common/commands/documentCommands.ts) preserves other triggers and leaves animated transitions, scroll settings, branches and action chains to the prototype editor.

[Presentation](../slides/browser/slidesWorkspace.ts) resolves a jump against visible frames and selects the target directly. An explicit jump bypasses the remaining animation steps on the source slide. A missing target or an out-of-range step cannot advance the presentation. [Design preview](../design/browser/interactionPreview.ts) routes text and object navigation through the same playback history.

[Canvas HTML rendering](../canvas/browser/export/canvasHtmlRenderer.ts) maps all published targets before limiting the slide navigation bar to neighboring pages. Public pages use relative paths. Standalone websites use section fragments. [SVG serialization](../canvas/browser/export/canvasSvgExport.ts) omits unmapped destinations and prevents nested anchors.

## Docs destinations

[ArkdownHeadings](../../../workbench/contrib/markdown/browser/arkdown/arkdownHeadings.ts) indexes the parsed document and disambiguates duplicate heading slugs. On the first link to a heading, [Arkdown](../../../workbench/contrib/markdown/browser/arkdown/arkdownEditor.ts) inserts an empty HTML anchor with an `ash-heading-<uuid>` ID and the Markdown link in one validated edit. The anchor travels with the heading through a rename or move. Rich editing hides its markup. Removing a link leaves the shared anchor available to other references.

[Text edits](../../../workbench/contrib/markdown/browser/arkdown/arkdownLinks.ts) preserve formatted labels and reject selections that would nest links. An image must own its whole wrapper. Existing Markdown slug references remain readable. A deleted heading leaves its link editable. [Shared documents](../docs/browser/docsImportExport.ts) rewrite resolved references to public heading slugs and omit unresolved fragments, email addresses and private IDs.

## Location navigation

The [location command group](browser/artifactLinkCommands.ts) uses the same target providers and picker as stored links. Sheets and Data register it separately so navigating works without a writable link source.

| Action                 | Command suffix      | Shortcut                   | Example on a cell containing a link                       |
| ---------------------- | ------------------- | -------------------------- | --------------------------------------------------------- |
| Add or edit a link     | `.link`             | Ctrl/Cmd+K                 | Change the destination stored on C2                       |
| Copy link              | `.copyLink`         | Link submenu or properties | Copy the destination of C2, such as `#sheet-<uuid>~B3-D5` |
| Go to                  | `.goToLocation`     | Ctrl/Cmd+G                 | Choose another place without editing C2                   |
| Copy link to selection | `.copyLocationLink` | Ctrl/Cmd+Alt+L             | Copy an Ash workspace URL that opens C2 itself            |

The [draft action registrar](browser/artifactDraftEditor.ts) dispatches a menu to its originating editor and resolves a shortcut from focus. Editors capture the selection, document revision and surface before opening the picker. Cancellation returns focus to the selection. A changed selection, replaced document or closed pane invalidates the result.

[Workspace links](../../../platform/artifactIntegrations/common/artifactLink.ts) carry the artifact identity, workspace ID and `location` query parameter. [Opening a link](browser/artifactDraftCatalog.ts) resolves the saved draft before asking its editor to reveal the destination. Pasting a workspace URL in either picker accepts only a location in the same workspace, artifact kind and document. The stored value is a local fragment. Public HTML contains only mapped public anchors and approved external addresses.

## Sheets destinations

[Sheets providers](../sheets/browser/sheetActions.ts) register worksheets, cells, ranges and named ranges independently. The [address resolver](../sheets/common/sheetLinks.ts) accepts `B3`, `B3:D5`, `Sheet2!B3:D5`, `'Sales West'!B3` and worksheet-scoped names. Only visible worksheets participate. Address targets are resolved on demand within workbook limits. The name box shares the same parser.

| Place         | Stored fragment                             |
| ------------- | ------------------------------------------- |
| Worksheet     | `#sheet-<uuid>`                             |
| Cell or range | `#sheet-<uuid>~B3` or `#sheet-<uuid>~B3-D5` |
| Named range   | `#sheet-<uuid>~name-<uuid>`                 |

Opening or cancelling the picker leaves legacy workbooks untouched. [WorkbookModel](../sheets/common/workbookModel.ts) persists an identity when it first becomes a stored or explicitly copied target. A tab's Copy link to sheet command uses the pointed worksheet. Copying an exact named selection prefers its name identity. A workspace URL points to the coordinates captured at copy time. Stored coordinate links follow insertions and deletions across worksheets. Deleting the entire referenced range removes the link. Duplicating a sheet remaps its self-references. A hidden or deleted target cannot be opened. An unresolved link can still be edited or removed.

A worksheet can retain legacy HTTP, HTTPS and email links that no longer meet the address policy. They are shown as unavailable and can be replaced or removed. They cannot be opened, copied or exported as links.

One writable cell can own a link. Existing values and formulas stay intact. A blank cell receives a label. Ctrl/Cmd+click follows a link. Protected cells retain navigation and copying. Temporary filter views keep their own read-only navigation. [Shared workbooks](../sheets/browser/sheetDraft.ts) map visible sheets and rendered cells to public anchors. Ranges and names land on the first cell of the resolved area, accounting for merges. Targets outside the rendered grid and hidden sheets receive no anchor.

## Data destinations

[Data providers](../data/browser/dataLinkActions.ts) register the dashboard (`#data-dashboard`), cards (`#data-widget-<encoded-id>`) and sources (`#data-source-<encoded-id>`). [Local references](../data/common/dataDocument.ts) encode stable IDs as unpadded base64url. Titles, chart types, positions, file paths and row numbers do not identify a destination. Opening a source selects it in the read-only preview. Opening a card returns to the dashboard and focuses the card. Records and saved views have no registered target.

Only a selected card can own a link. Its heading button and Ctrl/Cmd+click use `data.openLink`. [DataModel](../data/common/dataModel.ts) stores links separately from queries and widgets, prunes references to deleted targets and records link changes for undo and redo. A layout or source replacement clears stale history. Changing a link preserves filters and query definitions. [Shared dashboards](../data/browser/dataShare.ts) link card headings and text to the dashboard, published cards or web addresses. Source previews, raw rows and local identifiers stay private.

## Adding a group

1. Register a provider from the owning `*.contribution.ts` with a stable ID, order, label and optional availability predicate. Supply bounded lists through `provide`. For coordinates or a large index, supply `resolve` for stored fragments and `search` for matches. Respect the cancellation token. Results retain provider order even when searches finish out of order.
2. Reuse a host command prefix. Add a new command group only when the selection has different edit or permission rules.
3. Define storage validation, undo, copy and deletion behavior. Map the destination to a published target explicitly.
4. Cover [model edits](../canvasEditor/test/common/canvasModel.test.ts), [preview and sharing](../../test/browser/canvasEditorWidget.test.ts), [picker interaction](../canvasEditor/test/browser/canvasObjectToolbar.test.ts), [heading identity](../docs/test/browser/arkdownLinks.test.ts), [worksheet references](../sheets/test/common/workbookModel.test.ts), [card edits](../data/test/common/dataModel.test.ts), [published HTML](../../test/browser/artifactShare.test.ts) and [workbench focus](../../../../../test/integration/browser/sessionsArtifacts.integration.spec.ts) as applicable.
