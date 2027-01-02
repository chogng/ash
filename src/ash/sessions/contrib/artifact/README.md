# Artifacts

The [Artifacts contribution](browser/artifact.contribution.ts) registers the default section in the [Library](../library/README.md), connects editors to conversations and provides shared editor controls. Each editor owns its content. [Storage and recovery](../../../../../docs/artifacts.md) describes where saved artifacts live and how they move between locations.

## Ownership and maintenance

| Change                                   | Start here                                                                                                                                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cards, folders, pins or previews         | [Library grid](browser/artifactsWidget.ts), [catalog sources](browser/artifactCatalog.ts), [card actions](browser/artifactCardActions.ts) and [pins](browser/artifactPinService.ts)                                         |
| Chat creation, navigation or restoration | [New artifact](browser/newArtifactAction.ts), [session entries](browser/artifactSessionEntry.ts) and [thread bindings](../../../workbench/contrib/sessions/common/artifactSessionBinding.ts)                                |
| Read or edit from a turn                 | [Tool scope](../../../../../crates/app-server/src/tool_composition/artifact_scope.rs), [artifact host](browser/artifactHost.ts) and [draft providers](common/artifactDraftService.ts)                                       |
| Editor controls                          | [Toolbars and text formatting](TOOLBARS.md), [context menus](CONTEXT_MENUS.md), [links](LINKS.md) and [properties](browser/artifactProperties.ts)                                                                           |
| Saving and restoring                     | [Stored drafts](browser/artifactDraftService.ts), [version history](browser/artifactVersionHistory.ts) and [comparison and restore](browser/artifactVersionDialog.ts)                                                       |
| Canvas documents                         | [Canvas Editor](../canvasEditor/README.md) for panes, commands and working copies, [Canvas](../canvas/README.md) for the document model and [engine](../../../../../docs/canvas-engine.md) for native and browser execution |

Each [artifact kind](../../../platform/agentHost/common/agent.ts) has its own entry point.

| Editor                                             | Content and editing surface                              |
| -------------------------------------------------- | -------------------------------------------------------- |
| [Docs](../docs/README.md)                          | Rich documents, Arkdown editing and DOCX import          |
| [Sheets](../sheets/README.md)                      | Workbooks, grid editing and paged worksheet reads        |
| [Data](../data/README.md)                          | Source snapshots, queries and dashboards                 |
| [Design](../design/README.md)                      | Frames, components, prototypes and website output        |
| [Whiteboard](../canvasEditor/README.md#whiteboard) | A continuous board with notes and connected objects      |
| [Slides](../slides/README.md)                      | Ordered frames, speaker notes and presentations          |
| [Motion](../motion/README.md)                      | A dedicated film editor with scenes, playback and export |

The [workspace proposal](../../../../../docs/design/artifact-workspaces.md) describes product goals and acceptance scenarios. The [editor research](../../../../../docs/research/artifact-editors.md) records the comparisons that informed them.

## Library and conversation entry points

The catalog builds cards from generated files and editor-owned resources. A source supplies an identity, a preview and the operations it supports. Pin lookup uses the source's identity type. Refreshing the grid reads from those sources without duplicating document content. The [Assets collection](../assets/README.md) owns reusable media. The [editor picker](browser/artifactAssets.ts) passes the selection to the destination editor for insertion.

The Library hides editor tabs. Search, filters and folder navigation temporarily hide creation shortcuts. The **New** menu also creates folders and remembers whether to show the shortcuts.

- **Create from the Library.** A shortcut selects a type in a new chat. Removing the type preserves the message and attachments. Clarifying questions leave the document uncreated. The `create_artifact` call supplies a title and initial content, which can be empty for an explicitly requested blank artifact. The active conversation opens the editor. A background conversation keeps a card.
- **Open a saved artifact.** A Library card opens the editor and leaves the current conversation in place. A generated DOCX card returns to its source conversation, where the file can open in Docs. [Chat navigation](browser/artifactChatResolver.ts) prefers the current linked thread, then the most recently viewed available one. It skips archived or missing threads and checks an unloaded session by ID. An asynchronous result must still match the navigation request and binding.
- **Add a tab.** Reopening the same resource selects its existing tab in the current working set. **Add Tab** creates a fresh document even when another of the same type is open. A document created in a conversation joins that thread's [editor working set](../../EDITOR_WORKING_SETS.md). Standalone tabs, independent copies and imports can start unbound. **Chat** and **Ask Ash** reuse the document's draft or open one on demand. A failed lookup alone cannot start a draft. The first accepted turn binds the managed document. Failed submission rolls back the provisional link.

[Sessions layout](../../LAYOUT.md#artifacts-conversation-and-editor-composition) owns the split between the editor and conversation. Expanding, collapsing or hiding a pane changes visibility and focus. The thread keeps its conversation state.

The [`SessionArtifacts` list](../../../workbench/contrib/sessions/browser/chat/sessionArtifacts.ts) above the Chat and Code inputs shows explicitly published outputs for that session and thread. A resource appears once in the list and remains accessible from each response that published it. Code tracks workspace edits separately in Changes. A generated file can also have a Library card.

## Bound tools

[Chat submission](../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.ts) sends a creation intent or a specific binding. The app server combines that choice with the registered tools, client capabilities and session permissions. A plain chat has no native artifact target. External documents use their authorized connection. Chat can also use workspace tools under the existing directory, sandbox and approval rules. The artifact scope in Code adds the bound read and edit operations.

The renderer host resolves the session and thread against the submitted binding ID and kind. A creation turn can continue editing only the artifact created by that turn. Queuing a turn, switching tabs or detaching and reattaching a document cannot retarget an earlier request.

| Target                                | Read                                                                                            | Edit                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------- |
| Docs                                  | `read_bound_artifact`                                                                           | `edit_bound_document` |
| Sheets                                | `read_bound_artifact` with a [worksheet page](../sheets/README.md#reading-the-active-worksheet) | `edit_bound_sheet`    |
| Data                                  | `read_bound_data`                                                                               | `edit_bound_data`     |
| Design, Whiteboard, Slides and Motion | `read_bound_artifact`                                                                           | `edit_bound_canvas`   |

Creation can return a revision for the next edit. Later turns read the current revision. The renderer derives it from the resource, the provider's version and any content supplied with the snapshot. A paged read uses the revision of its source. Sheets can supply a workbook version without serializing all rows. An edit must match that revision. A background Docs creation turn can edit its own managed draft directly. Other DOCX files need an open editor. See the [canvas tool path](../../../../../docs/canvas-engine.md#tool-path) for native editing, export and [desktop background turns](../../../../../docs/canvas-engine.md#desktop-background-turns).

## Drafts and history

Sheets and Data share the [draft pane](browser/artifactDraftEditor.ts) for titles, pins, history and pop-out behavior. Each kind supplies a codec and creation logic. The draft service queues writes and checks the stored revision. For a draft with separate rows, it writes a new immutable snapshot before publishing the header. Only a successful publication releases the old snapshot. If a write fails, the service rereads the header before discarding a new snapshot. A lost acknowledgement could otherwise leave a published header pointing at missing rows.

Version restore uses the same conflict checks as an edit. If a save succeeds and archiving the resulting version fails, the host warns that history is incomplete. The caller should keep the successful save and avoid retrying the edit. Docs and canvas editors own their working copies and recovery data.

## Session and artifact lifetimes

[Session cleanup](browser/artifactSessionBindings.ts) offers an unchecked choice for each archive or delete operation that has eligible artifacts. Managed Library items and locally published documents can qualify. External and project files, artifacts with active share links and items linked to other sessions are excluded.

- **Archive linked artifacts** hides cards and sidebar pins. Undoing the archive or restoring the session brings them back. Files, folders and history stay intact.
- **Permanently delete linked artifacts** runs the Library deletion actions after session deletion succeeds. Each candidate is checked again for other bindings, sharing, write access, changes and recovery data. Deleting the session without this option returns its archived cards to the Library.

Confirmed deletion clears the session's bindings and selections. A missing entry on a catalog page requires an exact lookup. A failed lookup or offline provider leaves the bindings intact.

Only a pristine untitled draft with no remaining bindings can be discarded automatically. The editor checks its draft state. Pins, version history, recovery backups and unsaved or external changes protect the draft.

## Export and sharing

| Operation           | Owner and result                                                                                                                                                                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigate within Ash | [Artifact links](LINKS.md) resolve a resource and an optional location in the local workspace.                                                                                                                                                                                                                          |
| Export a file       | [Export actions](browser/artifactExport.ts) use the formats contributed by the editor. [Source providers](browser/artifactSource.ts) supply editable content and [archive I/O](browser/artifactArchive.ts) handles the ZIP envelope. See [editable Ash files](../../../../../docs/design/export.md#editable-ash-files). |
| Publish a snapshot  | [Share](../../../../../docs/design/sharing.md#link-or-share) uses a source supplied by the editor or card. Rendering occurs on creation or explicit update. The [snapshot lifecycle](../../../../../docs/design/sharing.md#snapshot-lifecycle) covers reuse and revocation.                                             |

[Library cards](browser/artifactCatalog.ts) and [Chat creation cards](browser/newArtifactAction.ts) can export or share a closed artifact. Chat resolves the creation in its original thread without switching the active tab. Both entry points use the same document identity. **Copy link** inside **Share** reuses the published URL. The local `ash://artifact/open/` route opens a document in its workspace.

[Preview](browser/artifactPreview.ts) hosts read-only content, refreshes on input changes and clears its output on close. [Presentation](browser/artifactPresentation.ts) manages full screen, background interaction, Escape and focus restoration. The originating editor owns playback state and supplies its controls.

## Verification

[Catalog tests](../../test/browser/artifactCatalog.test.ts) cover source discovery. [Library tests](test/browser/artifactsWidget.test.ts) cover the grid and [chat resolver tests](test/browser/artifactChatResolver.test.ts) cover thread selection. For a change that crosses editors, exercise [real artifact navigation](../../../../../test/integration/browser/sessionsArtifacts.integration.spec.ts) and the affected editor's save, reopen and recovery paths.
