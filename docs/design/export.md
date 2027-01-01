# Export in Ash Desktop

**Export** creates a file that someone can use outside Ash. The feature that
understands the content chooses the scope, format and conversion rules.
Import is a separate decision for each format.

## When to offer Export

| User goal                                                                 | Command                           |
| ------------------------------------------------------------------------- | --------------------------------- |
| Save changes to the current resource                                      | Save                              |
| Create another editable work in the Library                               | Duplicate                         |
| Send an editable work as a single file                                    | Export → Ash source file          |
| Recover edits when the original canvas cannot be updated on close         | Save a copy                       |
| Retrieve existing bytes, such as an attachment, asset or cloud file       | Download                          |
| Paste a message, selection or code block elsewhere                        | Copy                              |
| Turn a document, data selection or application state into a portable file | Export                            |
| Give someone access to a managed snapshot                                 | [Share](sharing.md#link-or-share) |
| Release a site or application                                             | Publish                           |

A whole project or channel needs a defined archive scope and access policy
before it can offer Export. Individual files already support download.

## Artifact formats

These are the current local outputs. A format can require content, such as a
visible slide or a timed scene.

| Artifact                                                                             | Formats                        | Scope                                                                                                           |
| ------------------------------------------------------------------------------------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| [Docs](../../src/ash/sessions/contrib/docs/browser/docsImportExport.ts)              | DOCX, PDF, Markdown            | Current document, including unsaved edits. A DOCX copy preserves the package when available.                    |
| [Sheets](../../src/ash/sessions/contrib/sheets/common/workbookModel.ts)              | CSV                            | Raw cells of the current worksheet. A filter view does not change the export.                                   |
| [Data](../../src/ash/sessions/contrib/data/common/dataModel.ts)                      | CSV                            | All original rows of the current source. A shared dashboard shows filtered results.                             |
| [Slides](../../src/ash/sessions/contrib/slides/browser/slidesImportExport.ts)        | PPTX, PDF, PNG, Ash source     | PPTX and PDF use the deck. PNG uses the current slide in the editor or the cover from a card.                   |
| [Whiteboard](../../src/ash/sessions/contrib/whiteboard/browser/whiteboardActions.ts) | PNG, SVG, Ash source           | Board artwork. PNG uses a still image for video.                                                                |
| [Design](../../src/ash/sessions/contrib/design/browser/designExport.ts)              | SVG, PNG, HTML, Ash source     | Vector or raster artwork, runnable HTML source with editable JSON, or a site linking visible frames.            |
| [Motion](../../src/ash/sessions/contrib/motion/browser/motionExport.ts)              | MP4, GIF, PNG, SVG, Ash source | Film or scene, cover or current frame, and the canvas SVG. Source audio is available for supported MP4 exports. |

## Artifact commands

Open **Properties → Export** in the editor, choose a format and select **Export**.
The control stays in Properties when the editor switches to Code or Motion.
The artifact menu, canvas context menus and playback toolbar have no export
actions. The canvas context menu also omits **Save a copy**.

A Library card has **Export** in its context menu. A Chat creation card has
an **Export** toolbar action.
Cards with several formats open the workbench format picker. A single
declared format goes straight to its action, as CSV does for Sheets and Data.
Export works without opening Share or configuring Ash Cloud.

### Editable Ash files

For Motion, send **MP4** when the recipient wants to watch the film or a scene.
Choose the original audio option to include the soundtrack from video clips.
Send **Ash source file (.ash)** when the recipient needs to edit the timeline,
layers or media in Motion.

Design, Whiteboard, Slides and Motion support a round trip through one
`.ash` file. The sender and recipient can work in separate profiles.

1. In **Properties → Export** or the card's **Export** picker, select
   **Ash source file (.ash)**. Send the resulting file as an attachment.
2. In **Your library → New → Import Ash file…**, select the file. Opening
   an Ash file from Assets uses the same importer.
3. Ash opens a new, editable Library entry. Importing the same file again
   creates another work. Edits autosave under its new ID. Export again to
   send a revised file.

The source contains the entire editable document, including hidden layers,
interactions, slide notes, deferred pages, posters and original video.
Check that content before sending the file. For a rendered output, use the
corresponding image, document or video format in the table above.

| Operation               | Destination                                                                           | Identity and history                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Save or autosave        | `Artifacts/<kind>/<id>/` for Library entries, `Artifacts/<id>/` for standalone drafts | Updates the saved revision of the current document.                                                        |
| Duplicate               | A second Library entry                                                                | Creates a separate local document.                                                                         |
| Export Ash source       | One ZIP file named `<name>.ash`                                                       | Captures the current snapshot. The editor stays bound to its original save location.                       |
| Import Ash source       | A new Library entry                                                                   | Generates new document and artifact IDs. Preserves object IDs and references. Starts with a fresh history. |
| Save a copy on conflict | One `.ash` file                                                                       | Recovers edits when the current window cannot update the original during close.                            |

### File layout and validation

The ZIP root contains the following entries. No manual extraction is required.

| Entry             | Owner and contents                                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artifact.json`   | Artifacts writes `{"version":1,"kind":"motion"}` for Motion. The kind selects the registered importer even when several kinds use the same editor. |
| `manifest.json`   | The canvas codec records a complete v4 index for the exported snapshot.                                                                            |
| `blocks/<sha256>` | Verified native geometry and document data, including deferred slide content.                                                                      |
| `assets/<sha256>` | One copy of each referenced media payload, including video and poster bytes.                                                                       |

Ash writes stored ZIP entries and uses ZIP64 when a size, offset or entry
count exceeds the classic ZIP fields. A supported desktop host uses the
[archive service](../../src/ash/platform/artifactCatalog/browser/artifactArchiveService.ts)
for jobs of up to 1 GiB and 16,384 entries. The [Rust codec](../../crates/artifact-catalog/src/archive.rs)
checks path uniqueness, local headers, overlap, CRCs and expansion limits.
It receives entry names and bytes. File selection and artifact schema checks
stay with the application. Jobs belong to the initiating connection. Results
are read as bounded slices and released when the consumer finishes.

A provider without the contract, an oversized input or a pack request with
too many entries selects the streaming browser codec before upload. Once a
job starts, an error or connection change stops the transfer. The native
reader also rejects an oversized expanded directory. Available storage and
the selected provider's transfer capabilities still apply. For example, the
[App Server upload pool](../../crates/file-system/src/imports.rs) reserves up
to 2 GiB across active uploads. Local disk writes do not use that pool.
The native canvas block decoder checks document blocks separately.

The reader indexes a directory in windows. It retains metadata for each
entry and reads file contents on demand. The manifest and document blocks
have their own schema and size checks. Original videos stream to disk as
the importer verifies them. Opening the new work loads images and posters.
Video playback can load the original later.

Import rejects unsafe or duplicate paths, overlapping entries, unsupported
encryption, invalid sizes and bad CRCs. Ash stores data uncompressed. To
guard against decompression bombs in externally repacked files, the reader
rejects Deflate entries that expand to more than 100 times their stored
size. This check cannot reject an archive produced by Ash.

The importer checks the declared kind, workspace mode, references and
SHA-256 digests. Missing or unexpected files fail validation. It writes
media and blocks to a fresh work ID, commits the manifest last and publishes
the card only on success. A failed import removes the incomplete work.

The file excludes undo stacks, saved revisions and unrelated profile data.
Only the current archive format is accepted. Directories and loose JSON
files cannot be imported as Ash source.

### Static canvas exports

Design and Whiteboard PNG files include the board artwork, the page background
and a margin of 16 design units. Slides exports the current slide or cover
without a margin. PDF uses one image per visible slide at its original page
size. PowerPoint uses transparent images only for artwork it cannot represent
with editable layers.

Each workspace chooses the format and the pages to include. The
[image exporters](../../src/ash/sessions/contrib/canvasEditor/browser/export/canvasImageFormats.ts)
accept a document snapshot and its media. The
[bitmap exporter](../../src/ash/sessions/contrib/canvas/browser/export/canvasBitmapExport.ts)
uses the [Rust renderer](../../crates/canvas-render/README.md#rendering-a-still)
for both the browser and the desktop. The browser draws and encodes small
crops locally. For an output of at least 1,048,576 pixels or 256 visible
layers, including those inside frames and groups, desktop hosts can send a resolved draw tree and pinned image
versions to [Media Processing](../../extensions/media-processing/README.md#native-stills).
This includes PNGs, PDF page images, flattened PowerPoint artwork and dense
library previews. A browser or unavailable extension uses the WASM path.
If the selected native job fails, the exporter releases it and reports
the failure. Video layers use their saved posters. [SVG](../../src/ash/sessions/contrib/canvas/browser/export/canvasSvgExport.ts)
and website exports keep vector geometry, selectable text and supported links.

The [file exporter](../../src/ash/sessions/contrib/canvasEditor/browser/export/canvasExport.ts)
handles destination selection, progress and writes. A host supplies the snapshot,
a lifetime signal and a check for stale results. Rendering a snapshot in memory
requires neither a file dialog nor an open editor.

### Motion exports

Use **MP4** for a playable film or scene. Choose **with original audio** to
include sound from visible video clips. Use **GIF** for a silent loop and
**PNG** for a still. Choose **Ash source file** to keep timeline edits,
layers and original assets. Exporting a video does not change the project.

[Motion](../../src/ash/sessions/contrib/motion/browser/motionExport.ts) captures
the chosen shots, the playhead for a still, and the media versions they use.
Artifacts owns the actions, destination and progress. The
[export service](../../src/ash/sessions/contrib/motion/common/motionRender.ts)
selects the execution environment at startup.

The player, thumbnails and both exporters use [one canvas renderer](../../crates/canvas-render/README.md).
Each shot supplies resolved artwork, source time and decoded media. Keyframes,
text layout, bundled fonts, clipping and compositing are shared. To compare a
preview with a PNG, use the same source time and pixel dimensions. Video
decoding, scaling and lossy encoding can change pixels.

- [Desktop](../../src/ash/sessions/contrib/motion/electron-browser/nativeMotionExportService.ts)
  activates the built-in [Media Processing extension](../../extensions/media-processing/README.md)
  for MP4, GIF and Motion PNG. The Rust plugin samples the timeline, draws
  frames natively and uses packaged FFmpeg for video decoding, audio mixing
  and movie encoding.
  PNG comes directly from the native canvas. No browser encoder or hidden
  Chromium window is required. If the extension stops, the export fails
  without retrying in the editor.
- [Web](../../src/ash/sessions/contrib/motion/browser/webMotionExportService.ts)
  uses the player's WebAssembly renderer and browser media decoders. MP4
  requires WebCodecs. Original sound requires AAC support and can require
  decoding the entire source clip into memory.

Canvas SVG and editable `.ash` files use the existing canvas and source
exporters. They remain available when Media Processing is disabled.

The file service streams the result to the selected destination. Cancelling
or changing the source before publication discards the staged output. MP4 and
GIF have no fixed 256 MiB output limit. Desktop needs temporary disk space for
the selected media and result. Web uses private storage when available.

### Shared actions

[Artifacts](../../src/ash/sessions/contrib/artifact/browser/artifactExport.ts)
owns one export contract for all seven kinds. Each contribution decides what
the user can export and generates the file. The same format can mean different
things. For example, a Slides PNG shows a slide, a Whiteboard PNG shows the
board and a Motion PNG shows one frame.

```mermaid
flowchart TD
    Editor[Editor] --> Panel[Properties]
    Card[Library or Chat card] --> Pick[Format picker or single action]
    Panel --> Source[Bound artifact action]
    Pick --> Source
    Source --> Check{Still current and enabled?}
    Check -->|No| Stop[Cancel]
    Check -->|Yes| Run[Run the selected format]
    Run --> Save[Save or download]
```

### Responsibilities

- The [Properties section](../../src/ash/sessions/contrib/artifact/browser/artifactExportSection.ts),
  [Library](../../src/ash/sessions/contrib/artifact/browser/artifactCardActions.ts)
  and [Chat](../../src/ash/sessions/contrib/artifact/browser/newArtifactAction.ts)
  identify the originating document. The card keeps its working copy alive
  until the action finishes or the user cancels. Opening another tab leaves
  that binding intact.
- An `ArtifactExportSource` supplies a title, ordered formats and an
  `isCurrent` check. Artifacts builds the same guarded actions for Properties
  and cards. An optional `property` descriptor sets the selector value and label.
- [Design](../../src/ash/sessions/contrib/design/browser/designExport.ts)
  distinguishes **Export code** (`design.html`, including editable project
  data) from **Export website** (`site.html`, visible frames and navigation).
  Code mode displays a preview. Properties and cards can save the generated source.
- [Motion](../../src/ash/sessions/contrib/motion/browser/motionExport.ts)
  supports the full film and cover on cards. In the player, Properties also
  offers the current frame and the current scene. The player pauses and
  captures the playhead when the user starts the export. The current scene
  can export with original audio only if it contains video. Progress and
  cancellation stay next to playback.
- [Docs](../../src/ash/sessions/contrib/docs/browser/docsExport.ts) binds the
  same formats to the editor or to a saved resource with a live working copy.
  [Sheets](../../src/ash/sessions/contrib/sheets/browser/sheetDraft.ts) and
  [Data](../../src/ash/sessions/contrib/data/browser/dataDraft.ts) select CSV
  in their codecs. The [draft adapter](../../src/ash/sessions/contrib/artifact/browser/artifactDraftExport.ts)
  saves the text supplied by each model.
- The [canvas document registration](../../src/ash/sessions/contrib/canvasEditor/browser/canvasDocumentOptions.ts)
  binds `provideExports` to the document kind. [Slides](../../src/ash/sessions/contrib/slides/browser/slidesActions.ts),
  Whiteboard, Design and Motion choose their own formats, order and availability.
  Only the editor supplies a current page. Slides resolves the cover for card exports.
- [Artifact source actions](../../src/ash/sessions/contrib/artifact/browser/artifactSource.ts)
  own the picker, file I/O and dispatch by kind.
  [Artifact archives](../../src/ash/sessions/contrib/artifact/browser/artifactArchive.ts)
  own the ZIP envelope and version. Each contributor registers its importer
  and supplies its own output formats. Share has a separate public renderer.
- The [ZIP writer](../../src/ash/base/common/zip.ts) computes the wire
  length from part sizes and writes the checksum after each streamed part.
  The [ZIP reader](../../src/ash/base/browser/zip.ts) accepts a Blob, bytes
  or a seekable reader. Buffered document formats keep their existing budgets.
- The [file service](../../src/ash/platform/files/common/fileService.ts)
  exposes `openFileReader` for range reads and `writeFileStream` for
  backpressured writes. Providers own snapshots, staging, replacement and
  cancellation. Remote readers reuse one transfer snapshot. Providers that
  implement only ordinary byte writes retain a bounded fallback.
- Each canvas feature opts into the common codec with
  [registerCanvasSource](../../src/ash/sessions/contrib/canvasEditor/browser/canvasEditorCommands.ts).
  [Canvas source](../../src/ash/sessions/contrib/canvas/browser/storage/canvasSource.ts)
  encodes a complete snapshot and decodes validated parts.
  [CanvasWorkingCopyService](../../src/ash/sessions/contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.ts)
  gives an import a new identity, saves it, then publishes its card.
  [CanvasWorkingCopy](../../src/ash/sessions/contrib/canvasEditor/browser/workingCopy/canvasWorkingCopy.ts)
  keeps automatic saves incremental. Recovery uses the same source writer as
  the [card and Properties actions](../../src/ash/sessions/contrib/canvasEditor/browser/controller/canvasFileActions.ts).

### Adding a format

1. Define the action alongside the owning editor's other formats. Preserve
   existing command IDs. Supply the format through the document registration.
2. Bind the converter to the selected resource. Read pane state such as the
   current slide when the action runs. Specify a default for cards.
3. Recheck the target after asynchronous work. Use the existing working copy,
   [saveResourceAs](../../src/ash/workbench/browser/download.ts) or the
   file dialog and file services. Preserve the original and its dirty state.
4. Test both entry points and cancellation. Add import support only if the
   feature can read the resulting format.

## Other contributions

The table separates working commands from possible additions. Each row belongs
to the feature named in the first column.

| Feature                                                                                                                                                                                                                                                | Available today                                                                                                                      | Candidate for later                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| [Chat](../../src/ash/workbench/contrib/chat/browser/actions/chatImportExport.ts)                                                                                                                                                                       | JSON transcript that reopens read-only. It can contain tool inputs and errors.                                                       | Markdown or PDF for a conversation or selected messages                        |
| [Chat tables](../../src/ash/workbench/contrib/chat/browser/widget/chatContentParts/chatMarkdownContentPart.ts)                                                                                                                                         | CSV for one response table                                                                                                           |                                                                                |
| [Plugins](../../src/ash/workbench/contrib/extensions/browser/pluginArchive.ts)                                                                                                                                                                         | ZIP for offline installation                                                                                                         | Standalone skill packages if needed                                            |
| [Output](../../src/ash/workbench/contrib/output/browser/output.contribution.ts)                                                                                                                                                                        | Active output channel as a log file                                                                                                  |                                                                                |
| [Agent Debug](../../src/ash/workbench/contrib/chat/browser/chatDebug/chatDebugEditor.ts)                                                                                                                                                               | JSON trace and a separate [host log archive](../../src/ash/workbench/contrib/chat/browser/actions/exportAgentHostDebugLogsAction.ts) |                                                                                |
| [Performance](../../src/ash/workbench/contrib/performance/browser/performance.contribution.ts), [Trace](../../src/ash/workbench/contrib/trace/browser/traceEditor.ts), [Memory](../../src/ash/workbench/contrib/memory/browser/memory.contribution.ts) | Startup text report, filtered OTLP JSON, memory diagnostics JSON                                                                     |                                                                                |
| Automations and Workflows                                                                                                                                                                                                                              |                                                                                                                                      | Portable definitions without credentials, workspace permissions or run history |
| Changes                                                                                                                                                                                                                                                |                                                                                                                                      | Selected changes as a patch                                                    |
| Profiles                                                                                                                                                                                                                                               |                                                                                                                                      | User-selected settings, shortcuts and extension configuration                  |

## Verification

The [archive tests](../../src/ash/sessions/contrib/artifact/test/browser/artifactArchive.test.ts)
cover large media, many entries, damaged data and cancellation.
The [ZIP tests](../../src/ash/base/test/browser/zip.test.ts) also exercise
ZIP64 and the separate budgets for buffered formats.
The [unit tests](../../src/ash/sessions/test/browser/canvasEditorWidget.test.ts)
exercise resource selection, cancellation, working-copy lifetime and slide
selection. They also import each canvas kind twice, verify distinct identities
and reject invalid archives. The [browser scenarios](../../test/integration/browser/sessionsArtifacts.integration.spec.ts)
decode both source exports, import through the Library, compare the saved
HTML with the code preview and check that Properties and the Library card
download identical Markdown without opening Share. The
[Motion scenarios](../../test/integration/browser/sessionsMotion.integration.spec.ts)
check scene selection, audio, frame output and cancellation. The
[desktop smoke test](../../test/smoke/areas/sessions/sessions-motion-export.spec.ts)
checks native file output and cancellation with browser encoders disabled.
For a new format, verify the file contents, source preservation and cancellation
with a different artifact active.
