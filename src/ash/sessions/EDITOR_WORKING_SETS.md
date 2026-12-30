# Agent Window editor working sets

`AgentWindowService` supplies the active entry and its working-set identity. `BaseLayoutController` coordinates Chat, Code and project restoration through one queue. Document owners call `createState` and `applyState` on their editor part. Named working sets expose only an identifier and a name to SCM. Saving captures the active groups without changing ownership.

When two compatible working sets share a single editor group, Workbench `EditorPart` keeps the current pane visible until the incoming selection is ready. Matching clean tabs reuse their panes and restore the destination's saved view state. For other transitions, `EditorPart` closes clean tabs and restores the saved layout. Dirty working copies and inputs that require close confirmation keep their live panes across switches.

| Owner                                                                                                       | Responsibility                                                                        |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [SessionsService](../workbench/contrib/sessions/browser/sessionsService.ts)                                 | Active Session, Thread and draft, including disposal of unused close-generated drafts |
| [ProjectsViewService](contrib/projects/browser/projectsViewService.ts)                                      | Project identity shared by the retained page, its dock and the Threads view           |
| [WorkspaceFolderManagementContribution](../workbench/contrib/sessions/browser/workspaceFolderManagement.ts) | Explorer workspace for the selected Thread directory or draft folder                  |
| [ConfigurationService](services/configuration/browser/configurationService.ts)                              | Completion of the current workspace projection                                        |
| [BaseLayoutController](contrib/layout/browser/baseSessionLayoutController.ts)                               | Document snapshots, project views, shared restore queue and retained-editor leases    |
| [EditorParts](browser/parts/editorParts.ts)                                                                 | Input routing and eligible groups in the current working set                          |
| [DesktopMainEditorPart](browser/parts/desktopEditorPart.ts)                                                 | One Workbench Grid and the shared docked auxiliary bar                                |
| [DesktopWorkbenchLayout](browser/desktopWorkbench.ts)                                                       | Window Grid, Part sizes and visibility                                                |

[DesktopLayoutController](contrib/layout/browser/desktopLayoutController.ts) restores desktop visibility after the working set is ready. Chat supplies a conversation key. Code supplies a session and thread selection and waits for workspace directories.

[EditorService](../workbench/services/editor/browser/editorService.ts) uses [findGroup](../workbench/services/editor/common/editorGroupFinder.ts) to choose a destination within the scope supplied by Sessions. Direct opens use the same finder. Explicit group targets take precedence. The main editor starts with one group. Code supports explicit splits and restores their saved Grid. Chat combines old split layouts into one tab strip.

## Restore

The controller observes the focused selection. File editors deserialize after the workspace matches the selected Thread. Switching Threads within the same Session cancels the outgoing directory wait even when both Threads share a working set. A saved local draft waits for its workspace binding to complete. A covering entry retires the current restore request before it can publish Part visibility. With multiple Code panes visible, the editor follows focus and the window keeps its current panel visibility. Returning to a single pane restores its saved visibility.

The `sessions.layoutScope` setting takes effect on window reload. The desktop window reuses one main editor and one docked auxiliary bar in all three modes. The left navigation and pane sizes belong to the window.

| Scope            | Open tabs, groups and selection | Side panel and Files visibility  |
| ---------------- | ------------------------------- | -------------------------------- |
| `chat` (default) | Per Thread                      | Per Thread                       |
| `chat-shared`    | Per Thread                      | Shared across workspace chats    |
| `session-shared` | Per Session                     | Shared across workspace sessions |

Shared visibility applies to existing Code sessions with a workspace. Drafts and sessions without a workspace keep their own visibility. Collapsing the side panel remembers whether Files, its editor or both were visible. Expanding an empty working set shows the tab picker. A new draft can carry ordinary files forward while session terminals stay with their owner.

Working sets restore with focus preserved. BrowserView and Canvas services keep live models across editor resets. A browser page that finishes opening after its group disappears remains available through the owning session’s contextual browser views. Restoring a tab reconnects it to the existing page. Covering entries temporarily hide Code groups and keep their split sizes. Workbench keeps dirty files and editors that require close confirmation. Terminal editors follow `terminal.integrated.confirmOnKill` and child process status. Changes rebinds open Changes tabs to the selected Thread through its editor input; opening an empty working set creates no Changes tab.

## Project views

Opening a project covers the live document groups. The shared restore queue applies the project's view selections and requested dock visibility while the covered session keeps its tabs, split sizes and unsaved edits. Returning to the same session can reuse the live groups. Selecting another session restores that session's documents.

The working-set key includes the project scope and ID. `project:code:<projectId>` records the selected Threads or Context tab, the dock visibility and the Threads List or Kanban preference. `project:chat:<projectId>` and `project:catalog:<projectKey>` record the Overview or Sources selection for local and provider projects. These keys remain independent of `sessions.layoutScope`. After a successful catalog refresh, the controller removes working sets for deleted local projects in that scope. Archived projects stay in the catalog and keep their preferences.

## Persistence

Chat and Code save complete editor working sets in `sessions.singlePane.layoutState`. The default owner keys are `chat:<conversationKey>`, `session:[sessionId,threadId]` and `untitled:<id>`. The shared modes use separate keys so returning to a previous mode restores its tabs and visibility. Draft promotion transfers the snapshot and keeps the current tabs. The Code catalog prunes only the owners it manages.

Project records use the same storage entry with optional `views` and `partVisibility` fields. View changes save immediately. Opening a project with its default settings leaves no empty record. Startup imports the former project visibility, active container and Threads preferences, giving existing working-set choices priority.

Startup merges legacy `sessions.layout.conversationEditors` entries by conversation. It restores the selected owner on demand and removes the old storage key after writing the unified state.

The Custom View Grid hosts Library. The active editor group hosts artifact and asset tabs. Their working sets share the layout store and remain separate from the document grid. Library opens files in `artifacts:standalone`. Each conversation or draft restores its own tab order, selection and view state under `artifacts:<owner>`. Opening a document’s conversation brings the selected document into that working set. Other standalone tabs stay in place. Pristine tabs remain in memory until the first save. Startup imports the former window-wide tab strip into the standalone working set.

Legacy page editors are removed from Code snapshots. Browser imports its former standalone snapshot and Terminal reconnects visible tabs after startup resolves the workspace. The working-set service saves the restored editors before removing the legacy Browser snapshot.

Browser tabs and files share the current owner's working set. Chat keeps panel visibility per conversation. A new chat inherits the working set and visibility of its draft.

## Tests

- [Working-set restoration](contrib/layout/test/browser/desktopLayoutController.test.ts) covers project isolation and migration, capture, directory readiness, draft promotion, retained Canvas state and shutdown.
- [Desktop editor groups](test/browser/desktopEditorParts.test.ts) covers in-place switches, tab order, pane reuse and cancellation.
- [Editor Parts](test/browser/desktopWorkbench.test.ts) covers group replacement, hidden geometry and docked Details.
- [Changes tabs](contrib/changes/test/browser/sessionChangesEditorTabs.test.ts) covers rebinding and stale updates.
