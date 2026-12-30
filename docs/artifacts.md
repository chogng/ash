# Artifact storage and recovery

[Using the library](https://chogng.github.io/ash-docs/docs/creator/artifacts.html) covers moving files, restoring
versions and the consequences of deleting a chat. The [artifact contribution](../src/ash/sessions/contrib/artifact/README.md)
owns the editors and tool bindings. A workspace determines where a task runs.
The profile determines which library and catalog it can access.
The [Ash Canvas engine](canvas-engine.md) compares Rust transactions with
the current editor while working copies retain storage and recovery.

## Publication and discovery

- [Thread state](../crates/state) commits a completion and its pending delivery.
  [Documents](../crates/documents/src/completed_document.rs) selects the final
  Markdown for `ash.creation.docs`. The App Server delivers it with a stable
  source identity, registers the file and acknowledges the pending record.
  Creation is exclusive. A retry preserves subsequent edits. Failure of one
  document must leave other deliveries recoverable.
- [DocsService](../src/ash/sessions/contrib/docs/browser/docsService.ts) imports
  Markdown from other sources. A receipt survives until registration succeeds.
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

| Path                                                      | Owner or contents                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------------ |
| `documents/<source digest>.docx` and `documents/imports/` | Published replies and pending registration receipts                |
| `docs/<id>/`                                              | New and imported documents                                         |
| `projects/<id>/project.json`                              | Project metadata and, for a linked project, its original directory |
| `projects/<id>/files/`                                    | Files of an independent project copy                               |
| `tables/<id>.json`                                        | Sheets and data artifacts                                          |
| `history/<resource digest>/`                              | Revisions keyed by logical resource                                |
| `<kind>/<id>.ash-design/` or `<id>.ash-design/`           | Managed or standalone canvas package, including versioned media    |

[Project handoff](../src/ash/sessions/contrib/artifactProjects/electron-browser/artifactProjectService.ts)
retains the original path for linked projects. An explicit copy filters files
before transfer, rejects unsupported links and special files, and cleans up on
failure. Code must finish binding the requested folder before selecting a
[task](../src/ash/workbench/contrib/tasks/README.md). A stale selection must
not run after a workspace change. A preview owns only the task it started.

## Retention and recovery

[Session cleanup](../src/ash/sessions/contrib/sessions/browser/sessionArtifactLifecycle.ts)
uses the recorded owner even after a mode switch. See the [lifecycle rules](../src/ash/sessions/contrib/artifact/README.md#会话与作品的生命周期)
for default retention and explicit deletion. Catalog removal verifies exclusive
ownership by session and document ID. A partial page, an offline provider or a
failed read cannot prove that a session was deleted.

Bound tool edits record before and after versions. Restoring a version checks
the current revision, saves the current state and appends a new entry. Canvas
recovery verifies media digests. [Published replies](../src/ash/sessions/contrib/docs/browser/docsVersions.ts)
keep distinct identities even when titles match. Source files referenced by
a linked project are outside the version store.

## Regression coverage

[Catalog tests](../crates/app-server/src/server/request_processors/artifact_catalog_tests.rs)
exercise access and registration. Check [import replay](../src/ash/sessions/contrib/docs/test/browser/docsImport.test.ts),
[storage changes](../src/ash/sessions/test/browser/artifactStorageSettings.test.ts),
[project cards](../src/ash/sessions/test/browser/artifactProjectCatalog.test.ts)
and [desktop document recovery](../test/smoke/areas/sessions/document-artifacts.spec.ts)
at their respective boundaries.
