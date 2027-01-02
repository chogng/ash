# Docs

Docs is the document editor in Agent Window Chat. Its [contribution](browser/docs.contribution.ts)
registers `sessions.editor.docs` for DOCX and Markdown. [DocsEditorPane](browser/docsEditorPane.ts)
hosts the [Workbench Arkdown editor](../../../workbench/contrib/markdown/README.md#arkdown)
and adds the [document toolbar](browser/docsToolbar.ts), comments, document
chat and Word preview. Opening a Markdown file in Code leaves it out of
the [artifact catalog](browser/docsArtifactCatalog.ts).

## Which file changes?

[Document actions](browser/documentActions.ts) choose the target for both
manual saves and autosaves before the editor opens.

| Entry point                                                | Save target                                                                                                                        |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| New Document, a writing block or conversion of active text | A new DOCX draft in the profile. A blank draft gets an identity immediately and a file on its first save with content.             |
| A published reply                                          | The DOCX registered for that source in the current account's catalog. Publication retries preserve existing edits.                 |
| Import Document File                                       | An independent copy in the profile. UTF-8 Markdown stays Markdown. DOCX imports normally copy the validated package byte for byte. |
| Connect Local Word Document (`sessions.docs.connectLocal`) | The selected local DOCX. Reconnecting reuses its conversation and saves back to the same path.                                     |

If a DOCX contains Ash's private source part, the [importer](browser/docsImportExport.ts)
rebuilds the draft from the standard Word body so the imported file cannot
supply hidden editing state. The [Office package reader](../../../../../extensions/office/browser/officePackage.ts)
rejects Word files with macros or embedded objects. The
[Word reader](../../../../../extensions/office/browser/word/docxPackage.ts)
also rejects signed packages.

The [publication and storage guide](../../../../../docs/artifacts.md#publication-and-discovery)
covers generated documents, [DocsService](browser/docsService.ts) receipts and
account checks.

## Editing and saving

The formatted view and Markdown source view edit the same `TextModel`.
Markdown files use the Workbench text working copy. For DOCX,
[DocsWorkingCopy](browser/docsWorkingCopy.ts) supplies the model to Arkdown
and calls the [Office extension](../../../../../extensions/office/README.md)
when opening and saving the file.

[DocsComments](browser/docsComments.ts) connects the [shared comment UI](../artifact/browser/artifactComments.ts)
to Arkdown. The view holds unsent replies. Posting a comment commits its text
and anchor together, so one undo removes both.

- **Profile-managed DOCX.** Docs restores the [private Arkdown source](browser/docsDocument.ts)
  only when it matches the Word body. Otherwise Docs converts the body to
  Markdown. Saving writes Word content and the source needed to reopen comments,
  dropdowns and formatting.
- **Connected DOCX.** Docs edits paragraph text and patches the original package.
  This preserves untouched runs and parts that Markdown cannot represent.
  The same path handles managed files whose body cannot be converted. The
  [Word adapter](../../../../../extensions/office/browser/word/api.ts) checks
  editable ranges and document protection. [Version history](browser/docsVersions.ts)
  is unavailable for files that require package patching.

[Artifact autosave](../../../workbench/services/sessions/browser/artifactAutoSaveService.ts)
runs after 300 ms of inactivity and waits for pending writes at shutdown. DOCX
saves check the disk revision. Typing during a write leaves the newer edits
dirty. A clean copy reloads external changes. A dirty copy keeps its edits and
blocks writes to the changed file. Saving a separate copy preserves the edits.
Reloading from disk discards them after confirmation.

The [backup contribution](browser/docsBackupContribution.ts) stores the DOCX
source and disk revision together. If the revision has changed, recovery
restores the text and flags the conflict. Markdown views share a text backup. The
[window](../../browser/workbench.ts) scopes backups to `sessions-docs` across
conversation workspaces. Recovery checks published documents against the
current catalog before reopening them in the background.

## Chat edits and Word access

The [Docs draft provider](browser/docsDrafts.ts) serves `read_bound_artifact`
and `edit_bound_document` from the working copy, including unsaved edits. A
stored conversation binding alone cannot reopen a local file for a tool.
Only the turn that created a managed draft can open it in the background
without an editor.

Docs resolves [all edits in a batch](browser/docsDocument.ts) against one snapshot.
Each replacement must match exactly once. Edits cannot overlap or share a
start position. Docs checks the model version and any Word restrictions before
applying the batch as one undo step. It immediately saves the whole working
copy, including prior manual edits.

The built-in editor works independently of the Word plugin. For a live Word
window, [Document Control](../documentControl/browser/documentControlService.ts)
binds the [desktop provider](../../../../../sdk/typescript/README.md#local-document-providers)
to a thread. The provider checks the named document and its revision. Word
owns saving and undo for those edits.

## Preview and export

The [Word preview](../../../../../extensions/office/browser/word/layout.ts)
paginates a read-only snapshot of the current DOCX, up to 512 pages. Editing
closes the preview. [File export](browser/docsExport.ts) includes unsaved
changes and requires a separate destination.

- DOCX export from an open editor patches a copy of the original package or
  writes a new one without the private source part. A card can copy the saved
  package directly when there are no unsaved edits.
- Markdown preserves the exact source, including comment history. The separate
  plain text command reads the rendered body.
- PDF contains A4 page images without searchable text.

[Shared pages](browser/docsShare.ts) use the same content conversion with
embedded images only.

## Verification

[Editor tests](test/browser/docsEditor.test.ts) cover import, connection and
restore. [Document tests](test/browser/docsDocument.test.ts) cover package
patches, undo, conflicts and layout. [Service tests](test/browser/docsService.test.ts)
exercise publication recovery. [Export tests](test/browser/docsExport.test.ts)
check file contents.

The [Word plugin smoke test](../../../../../test/smoke/areas/sessions/sessions-docs-plugin.spec.ts)
uses `ASH_DOCS_DISTRIBUTION` and `ASH_DOCS_TRUSTED_ROOT` for the signed
distribution and its public trust root. It checks that installing and removing
the plugin leaves the local editor available.
