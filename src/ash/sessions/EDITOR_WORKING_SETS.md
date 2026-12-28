# Agent Window editor working sets

`AgentWindowService` supplies the active entry and its conversation keys. `BaseLayoutController` coordinates Chat and Code restoration through one queue. Both modes call `saveWorkingSet` and `applyWorkingSet`. Saving captures the active groups without changing ownership. Workbench `EditorPart` closes clean tabs, keeps dirty working copies and inputs whose close handlers request confirmation, and rebuilds the split layout. It places surviving panes in matching grid slots without reopening their inputs.

| Owner                                                                                                       | Responsibility                                                                        |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [SessionsService](../workbench/contrib/sessions/browser/sessionsService.ts)                                 | Active Session, Thread and draft, including disposal of unused close-generated drafts |
| [WorkspaceFolderManagementContribution](../workbench/contrib/sessions/browser/workspaceFolderManagement.ts) | Explorer workspace for the selected Thread directory or draft folder                  |
| [ConfigurationService](services/configuration/browser/configurationService.ts)                              | Completion of the current workspace projection                                        |
| [BaseLayoutController](contrib/layout/browser/baseSessionLayoutController.ts)                               | Chat and Code snapshots, shared restore queue and retained-editor leases              |
| [EditorParts](browser/parts/editorParts.ts)                                                                 | Input routing and eligible groups in the current working set                          |
| [DesktopMainEditorPart](browser/parts/desktopEditorPart.ts)                                                 | One Workbench Grid and the shared docked auxiliary bar                                               |
| [DesktopWorkbenchLayout](browser/desktopWorkbench.ts)                                                       | Window Grid, Part sizes and visibility                                                |

[DesktopLayoutController](contrib/layout/browser/desktopLayoutController.ts) restores desktop visibility after the working set is ready. Chat supplies a conversation key. Code supplies a session and thread selection and waits for workspace directories.

[EditorService](../workbench/services/editor/browser/editorService.ts) uses [findGroup](../workbench/services/editor/common/editorGroupFinder.ts) to choose a destination within the scope supplied by Sessions. Direct opens use the same finder. Explicit group targets take precedence. The main editor starts with one group. Code supports explicit splits and restores their saved Grid. Chat combines old split layouts into one tab strip.

## Restore

The controller observes the active selection. Restoration needs a single visible selection and an entry that permits it. File editors deserialize after the workspace matches the selected Thread. Switching Thread within the same Session cancels the outgoing directory wait even when both Threads share a working set. A saved local draft waits for its workspace binding to complete. A covering entry or a multi-session layout retires the current restore request before it can publish Part visibility.

Working sets restore with focus preserved. BrowserView and Canvas services keep live models across editor resets. A browser page that finishes opening after its group disappears remains available through the owning session’s contextual browser views. Restoring a tab reconnects it to the existing page. Covering entries temporarily hide Code groups and keep their split sizes. Workbench keeps dirty files and editors that require close confirmation. Terminal editors follow `terminal.integrated.confirmOnKill` and child process status. Changes rebinds open Changes tabs to the selected Thread through its editor input; opening an empty working set creates no Changes tab.

## Persistence

Chat and Code save complete editor working sets in `sessions.singlePane.layoutState`. The owner keys are `chat:<conversationKey>`, `session:[sessionId,threadId]` and `untitled:<id>`. Draft promotion transfers the snapshot and keeps the current tabs. The Code catalog prunes only the owners it manages.

Startup merges legacy `sessions.layout.conversationEditors` entries by conversation. It restores the selected owner on demand and removes the old storage key after writing the unified state.

The active group also hosts Library and artifact tabs. Sessions excludes those inputs from document snapshots and saves artifact and asset tabs in `sessions.artifacts.editors`. Opening the first artifact restores tab order. Only the selected tab prepares its associated Chat.

Legacy page editors are removed from Code snapshots. Browser imports its former standalone snapshot and Terminal reconnects visible tabs after startup resolves the workspace. The working-set service saves the restored editors before removing the legacy Browser snapshot.

Chat and Code restore browser tabs and files from the same editor working set. Each conversation keeps its panel visibility. A new chat inherits the working set and visibility of its draft.

## Tests

- [Working-set restoration](contrib/layout/test/browser/desktopLayoutController.test.ts) covers capture, directory readiness, draft promotion, retained Canvas state and shutdown.
- [Editor Parts](test/browser/sessions-layout.test.ts) covers group replacement, hidden geometry and docked Details.
- [Changes tabs](contrib/changes/test/browser/sessionChangesEditorTabs.test.ts) covers rebinding and stale updates.
