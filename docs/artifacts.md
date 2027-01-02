# Artifact storage and recovery

[Using the library](https://chogng.github.io/ash-docs/docs/creator/artifacts.html) covers moving files, restoring
versions and keeping artifacts when a session is archived or deleted.
The [artifact contribution](../src/ash/sessions/contrib/artifact/README.md)
connects the editors to the Library and binds tools to conversations.
A workspace determines where a task runs.
The profile determines which library and catalog it can access.
The [Ash Canvas engine](canvas-engine.md) supplies native and WASM transactions.
Working copies manage storage and recovery.

## Publication and discovery

- [Thread state](../crates/state) commits a completion and its pending delivery.
  [Documents](../crates/documents/src/completed_document.rs) selects the final
  Markdown for `ash.creation.docs`. The App Server delivers it with a stable
  source identity, registers the file and acknowledges the pending record.
  Creation is exclusive. A retry preserves subsequent edits. Failure of one
  document must leave other deliveries recoverable.
- [DocsService](../src/ash/sessions/contrib/docs/browser/docsService.ts) publishes
  Markdown from other sources as DOCX. [Explicit file imports](../src/ash/sessions/contrib/docs/README.md#which-file-changes)
  create independent drafts. A publication receipt survives until registration succeeds.
  Invalid receipts are reported independently. Listing a catalog must never
  create a document.
- The [catalog](../crates/artifact-catalog) stores identity, provenance and
  discovery metadata. File services and working copies own editable content.
  The [renderer adapter](../src/ash/workbench/services/artifactCatalog/browser/artifactCatalogService.ts)
  subscribes before listing, rereads after invalidation or reconnect, and
  filters stale entries on account changes. External sources use client and
  account scope. Local entries require a trusted namespace. A remote provider
  cannot acquire local documents from the session projection.
- [Protocol definitions](../crates/app-server-protocol/src/protocol/registry.rs)
  own the catalog methods and notifications. A browser file read still needs
  access to the specific Docs resource.

## Storage location

[Artifact paths](../src/ash/platform/artifactCatalog/common/artifactFiles.ts)
use `ash-userdata:/user/Artifacts/`. Main maps this root to the selected
desktop directory. The browser uses profile storage. Changing the location
through Settings serializes file operations during the copy, then switches
queued saves to the new root. On failure the original remains active and a
partial destination may remain. Editing `sessions.artifacts.storageLocation`
directly selects a root on restart without copying data.

Catalog identity and the client ID (`artifact-catalog/client-id`) stay with
the profile. The following paths are relative to the artifact root.

| Path                                                              | Owner or contents                                                 |
| ----------------------------------------------------------------- | ----------------------------------------------------------------- |
| `documents/<source digest>.docx` and `documents/imports/`         | Published replies and pending registration receipts               |
| `docs/<id>/`                                                      | New and imported documents                                        |
| `sheets/<id>.json` and optional `sheets/<id>.<snapshot>.snapshot` | Workbook header and immutable rows for journaled workbooks        |
| `data/<id>.json`                                                  | Dashboard, sources and queries                                    |
| `history/<resource digest>/`                                      | Revisions keyed by logical resource                               |
| `<kind>/<id>/` or `<id>/`                                         | Managed or standalone canvas directory, including versioned media |

[Draft paths](../src/ash/sessions/contrib/artifact/common/artifactStorage.ts) map each managed ID to its editor's directory.
The [draft service](../src/ash/sessions/contrib/artifact/browser/artifactDraftService.ts) publishes the workbook header after any new row snapshot.
For canvas packages, the final directory name is the work ID. [Editable Ash files](design/export.md#editable-ash-files)
are portable ZIP snapshots. Each import gets its own directory and saved revision.

## Retention and recovery

[Session bindings](../src/ash/sessions/contrib/artifact/browser/artifactSessionBindings.ts)
follow the same [retention rules](../src/ash/sessions/contrib/artifact/README.md#session-and-artifact-lifetimes)
in Chat and Code. Archive and delete confirmations keep saved artifacts by
default. The workspace records which resources were archived with each session.
Restoring the session or deleting it without selecting artifact deletion
makes those resources visible again.

[Session actions](../src/ash/workbench/contrib/chat/browser/agentSessions/agentSessionsActions.ts)
apply the choice only after the session operation succeeds. In a batch, each
session must succeed independently. Removing a published document checks the
source session and document ID to protect shared files.

Bound tool edits record before and after versions. Restoring a version checks
the current revision, saves the current state and appends a new entry. Canvas
recovery verifies media digests. [Published replies](../src/ash/sessions/contrib/docs/browser/docsVersions.ts)
keep distinct identities even when titles match.

## Regression coverage

[Catalog tests](../crates/app-server/src/server/request_processors/artifact_catalog_tests.rs)
exercise access and registration. [Session action tests](../src/ash/sessions/contrib/sessions/test/browser/sessionsArchiveActions.test.ts)
cover confirmation, cancellation and partial failures. [Artifact tests](../src/ash/sessions/test/browser/canvasEditorWidget.test.ts)
cover library visibility, restoration and deletion safeguards.
Check [import replay](../src/ash/sessions/contrib/docs/test/browser/docsImport.test.ts),
[storage changes](../src/ash/sessions/test/browser/artifactStorageSettings.test.ts),
[session outputs](../src/ash/sessions/test/browser/chatWidgetModel.test.ts)
and [desktop document recovery](../test/smoke/areas/sessions/document-artifacts.spec.ts)
at their respective boundaries.
