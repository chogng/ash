# Agent Window editor working sets

`SessionEditorWorkingSetService` captures and restores Code editor working sets in the desktop Code window and the embedded workbench. `AgentWindowService` opens each entry and supplies its Code editor policy. A dedicated desktop Chat window restores its conversation-owned Browser and Files groups through its entry.

| Owner                                                                                                 | Responsibility                                                                                 |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [SessionsService](services/sessions/browser/sessionsService.ts)                                       | Active Session, Thread and draft, including disposal of unused close-generated drafts          |
| [WorkspaceFolderManagementContribution](contrib/workspace/browser/workspaceFolderManagement.ts)       | Explorer workspace for the selected Thread directory or draft folder                           |
| [ConfigurationService](services/configuration/browser/configurationService.ts)                        | Completion of the current workspace projection                                                 |
| [SessionEditorWorkingSetService](services/editorWorkingSet/browser/sessionEditorWorkingSetService.ts) | Code working-set ownership, restore queue, editor visibility policy and retained-editor leases |
| [EditorParts](browser/parts/editorParts.ts)                                                           | Live editor group membership, tool geometry and the visible Code group projection              |
| [DesktopMainEditorPart](browser/parts/desktopEditorPart.ts)                                           | Editor content and docked Files Details                                                        |
| [DesktopWorkbenchLayout](browser/desktopWorkbench.ts)                                                 | Window Grid, Part sizes and visibility                                                         |

## Restore

The service observes the active selection. Restoration needs a single visible selection and an entry that permits it. File editors deserialize after the workspace matches the selected Thread. Switching Thread within the same Session cancels the outgoing directory wait even when both Threads share a working set. A saved local draft waits for its workspace binding to complete. A covering entry or a multi-session layout retires the current restore request before it can publish Part visibility.

Cold working sets restore with focus preserved. Returning to retained groups restores their tab visibility and geometry. Covering entries temporarily hide Code groups and keep their split sizes. Empty inactive groups can be released. Live editors, including dirty files and running tools, remain available. Changes rebinds open Changes tabs to the selected Thread through its editor input; opening an empty working set creates no Changes tab.

## Persistence

Working sets use `sessions.singlePane.layoutState` in machine-targeted workspace storage. The keys are `session:<id>`, `chat:[sessionId,threadId]` and `untitled:<id>`. When a draft materializes, its serialized state and live group binding transfer to the created identity. Archive and close remove the stored binding after the local catalog is ready.

| `sessions.experimental.layoutScope` | Saved editors          | Part visibility        |
| ----------------------------------- | ---------------------- | ---------------------- |
| `session-shared`                    | Per Session            | Window                 |
| `chat-shared`                       | Per Session and Thread | Window                 |
| `chat`                              | Per Session and Thread | Per Session and Thread |

A newly selected scope adopts the current composition when it has no snapshot. Legacy page editors are removed from Code snapshots. Browser imports its former standalone snapshot and Terminal reconnects visible tabs after startup resolves the workspace. The working-set service saves the restored editors before removing the legacy Browser snapshot.

Chat Browser tabs follow the active conversation by default, using the opaque identity supplied by its source. Code Browser tabs follow the editor working set. Both use the shared BrowserView implementation.

## Tests

- [Working-set restoration](services/editorWorkingSet/test/browser/sessionEditorWorkingSetService.test.ts) covers capture, directory readiness, draft promotion, retained Canvas state and shutdown.
- [Editor Parts](test/browser/sessions-layout.test.ts) covers live group reuse, hidden geometry and docked Details.
- [Changes tabs](contrib/changes/test/browser/sessionChangesEditorTabs.test.ts) covers rebinding and stale updates.
