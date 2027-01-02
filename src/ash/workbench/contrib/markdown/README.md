# Markdown

Arkdown provides visual editing for Markdown files, Docs and channel notes.
File previews, release notes and streamed Chat messages have their own renderers.

| Surface                                                   | Entry point                                                                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| IDE and Agent Window Code                                 | The [Markdown contribution](browser/markdown.contribution.ts) registers Arkdown as an optional editor. CodeEditor opens source by default. |
| [Docs in Chat](../../../sessions/contrib/docs/README.md)  | Docs hosts Arkdown and chooses the working copy for DOCX or Markdown.                                                                      |
| [Channel notes](../collab/browser/collab.contribution.ts) | The channel supplies a shared working copy and a collaboration room.                                                                       |
| Chat replies                                              | [ChatMarkdownContentPart](../chat/browser/widget/chatContentParts/chatMarkdownContentPart.ts) displays streamed content.                   |
| Release notes                                             | [MarkdownDocumentView](browser/markdownDocumentView.ts) hosts a [read-only webview](browser/markdownPreview.ts) and routes link events.    |

The [Markdown extension](../../../../../extensions/markdown-language-features/README.md)
supplies file preview and language features. Workbench handles
[image paste and drop](browser/markdownImageDropOrPaste.ts) in the source editor.
The [chat renderer](../chat/browser/widget/chatContentMarkdownRenderer.ts)
uses [incremental rendering](../chat/browser/widget/chatContentParts/chatIncrementalRendering/chatIncrementalRendering.ts)
for partial responses.

Shared rendering and sanitization live in [platform](../../../platform/markdown/browser/markdownRenderer.ts)
and [base](../../../base/browser/markdownRenderer.ts). [Formula support](browser/markedKatexSupport.ts)
connects rendering to the [math extension](../../../../../extensions/markdown-math/README.md).

## Arkdown

[ArkdownEditorPane](browser/arkdown/arkdownEditorPane.ts) loads the
[WASM runtime](browser/arkdown/arkdownRuntime.ts) and attaches one
[ArkdownEditor](browser/arkdown/arkdownEditor.ts) to a `TextModel` for each input.
The working copy determines how edits reach storage.

- For a Markdown file, the pane acquires the shared text model and wraps it in
  [EditorWorkingCopy](../../browser/parts/editor/textResourceEditor.ts).
  Opening the visual editor skips language activation. Opening source in
  CodeEditor can activate language features for that same model.
- A format adapter can supply its own working copy and model. The pane
  registers the copy and disposes it when it releases the input. Docs uses
  this path for DOCX. Its embedded source view uses `CodeEditorWidget` on the
  same model as the formatted view.
- Channel notes use a shared copy that can outlive the last view while edits
  await server acknowledgement.

### From selection to text edit

The editor maps DOM selections, clipboard input and IME composition to UTF-16
source ranges. The [Rust core](../../../../../crates/arkdown/README.md)
parses the source and validates edits. Formatting, [keyboard commands](browser/arkdown/arkdown.contribution.ts)
and [table operations](browser/arkdown/arkdownTableController.ts) commit through
the model, so source and formatted views share undo history.

The syntax tree and DOM are read-only projections. On an edit, Arkdown reuses
unchanged leading and trailing blocks and updates their source ranges. If
formatting fails, the editor opens the intact source for editing. A later
switch to the formatted view retries the projection.

### What survives a Markdown round trip

- [Typography](common/arkdownTypography.ts) reads a single `ash-typography`
  fence at the start of the file. Headings and body text each use `serif` or
  `sans`. Page width belongs to the view.
- [Inline formatting](browser/arkdown/arkdownInlineFormatting.ts) uses paired
  `<u>`, `<mark>` and `<span data-text-color="…">` tags for underline,
  highlight and text color. The parser treats unsupported HTML as text.
- A [dropdown](common/arkdownDropdown.ts) stores its label, options and selected
  index in an `ash-dropdown` fence. Invalid dropdowns and misplaced or invalid
  typography records remain visible as code.
- [Images](browser/arkdown/arkdownImages.ts) use a reserved `ash-image:` title
  for width, alignment and the original title. Local PNG, JPEG, GIF and WebP
  inserts embed up to 8 MiB per image. The file editor also resolves
  [relative images](browser/arkdown/arkdownFileResources.ts) within the
  document directory or workspace roots.
- The [Rust table format](../../../../../crates/arkdown/README.md#表格结构与布局)
  keeps GFM cells and alignment in the table. A following `ash-table` comment
  stores widths, header visibility, spans and cell colors. Moving a table
  moves its metadata in the same transaction. The controller keeps the
  selection and drag preview local to the view.

### Comment history

[Comments](browser/arkdown/arkdownComments.ts) pair inline
`<span data-comment-id="…">` anchors with versioned [`ash-comments` events](common/arkdownComments.ts).
An anchored comment inserts its marks and first event in one transaction.
Replies append separate events so concurrent writers can merge them. The
projection orders events by logical clock and UUID, honors deletions and keeps
the original quote when an anchor disappears.

Markdown includes comment history. The formatted view and plain text omit
valid records. Each message can contain up to 8,000 UTF-16 units. Malformed
or conflicting events, more than 4,096 events or more than 1,048,576 UTF-16
units of metadata disable comment editing and leave the records visible as code.

## Collaboration

[BufferCollabService](../../services/collab/browser/bufferCollabService.ts)
shares a file session by model across views. Joining a room with different
content requires confirmation and an unchanged local version. Saving still
writes the local file. Leaving the room detaches the edit participant, clears
collaborative history and keeps the current text.

[ChannelNotesWorkingCopy](../collab/browser/channelNotesWorkingCopy.ts)
marks edits saved on server acknowledgement. It keeps pending changes
after the last view closes. A membership or role change invalidates the
session. The local text can be saved separately as Markdown.
[CollabService](../../services/collab/browser/collabService.ts) obtains
channel credentials automatically. Independent rooms use the current App
Server or a remote endpoint and document token.

[BufferCollabSession](../../services/collab/browser/bufferCollabSession.ts)
routes model edits and selective undo through Yrs. Undo preserves remote
edits. The [Markdown profile](browser/arkdown/arkdownCollabProfile.ts) checks
the encoded size before changing text or history. The
[room contract](../../../../../crates/collab/README.md#contract) defines
`arkdown-markdown-v1`, payload limits and replay. After an uncertain submission,
the session retries the same request and sequence. Offline edits stay local
until synchronization resumes.

The editor shows the last 20 remote changes with connection IDs and highlights
affected ranges in both views. These IDs cannot establish author identity.
Snapshot merges supply no attribution.

## Verification

The [editor tests](../../../sessions/contrib/docs/test/browser/arkdownEditor.test.ts)
exercise source switching, IME, incremental rendering and parser recovery.
Separate suites cover [tables](../../../sessions/contrib/docs/test/browser/arkdownTableController.test.ts),
[comments](../../../sessions/contrib/docs/test/browser/arkdownComments.test.ts),
[room synchronization](../../../sessions/contrib/docs/test/browser/arkdownCollaboration.test.ts)
and [payload validation](../../../sessions/contrib/docs/test/browser/arkdownCollabProfile.test.ts).
The [editor comparison](../../../../../docs/research/markdown-editors.md)
records the historical evidence behind the source-based editing model.
