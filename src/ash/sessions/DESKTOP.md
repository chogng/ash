# Desktop Layout Scenarios

> **Specification change gate:** A bug fix that restores an existing scenario belongs in a regression test, not this document. Update it only when the intended state or transition matrix changes.

The Agents window uses retained Workbench Parts. Session state and working-set restoration remain governed by [EDITOR_WORKING_SETS.md](EDITOR_WORKING_SETS.md).

## Code composition

The window composes Sidebar, Conversation and one DesktopMainEditorPart. The Workbench Grid starts with a single editor group. Code creates additional groups on split and restores saved groups on return. DesktopMainEditorPart owns one DesktopAuxiliaryBarPart shared by Files, Changes, Collab and artifact properties. Code hosts the shared terminal view in a docked bottom Panel.

| Surface                   | Owner                                           | Visibility behavior                                                                                                                 |
| ------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Document tabs and content | EditorPart / Editor Group                       | Opening a document reveals its group. Closing a tab uses the existing working-copy lifecycle.                                       |
| Terminal                  | TerminalEditor / Terminal panel                 | Hiding its group retains the process. Closing the terminal tab keeps the terminal service's process semantics.                      |
| Files Details             | DesktopMainEditorPart / DesktopAuxiliaryBarPart | One retained Explorer serves all Files groups. Hiding Details retains documents and tree state. |
| Changes and Browser       | Existing EditorInput / EditorPane               | Tool toggles retain their panes and browser pages. They open in the active group.             |
| Environment / Context     | SessionInfoRail                                 | Reads the active Code chat and workspace services. Its conversation owns the retained rail.                                         |

## Controls and transitions

Toolbar selected states derive from the owning editor group, navigation or information rail. Terminal uses the registered terminal-session icon. Files can be shown before a document is open. The existing combined side-pane command remains available through menus and the command palette for compatibility.

| Action                               | Result                                                                                                                                  |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Toggle Terminal / Browser            | Switch tabs within a mixed group or toggle a group containing only that tool.                                    |
| Toggle Files                         | Toggle file tabs and Details while retaining other tabs. |
| Toggle File Tree                     | Show or hide the Files tree.                                                                                                 |
| Open a file                          | Reveal its editor through IEditorService in the current session's groups.                                                               |
| Hide editor / Show editor            | Hide or restore document content beside Files while retaining its navigation.                                                           |
| Drag an inline group title           | Move or merge groups in the editor.                                |
| Drag a tab                           | Move one editor or split at a group edge through the shared editor transfer lifecycle.                                                  |
| Alt+Shift+Arrow on a header action   | Move the group beside its neighbor.                                 |
| Resize group separators              | Update the editor Grid through pointer or keyboard input.                                                                               |
| Maximize / restore a group           | Expand within EditorPart and restore the original geometry and hidden groups.                                                           |
| Switch Chat / Code or a product page | Retain group panes, unsaved documents, terminal processes and browser pages; restore Code geometry on return.                           |
| Open a new terminal                  | General sets the initial location for new terminals. The default is the bottom Panel.                                                   |
| Toggle session information           | Show or hide the conversation's retained information rail.                                                                              |
| Collapse Environment / Context       | Retain section preference; Context's available percentage remains in its summary.                                                       |

Environment shows the selected execution directory and available repository reference. Context uses the existing input-budget estimate; unavailable usage is an explicit empty state. Neither surface invents backend data or creates another business-state owner.

## Session lifecycle

BaseLayoutController captures the outgoing editor working set. Workbench restores clean tabs from the snapshot and keeps editors that require confirmation open. EditorParts routes file opens to the active set. Draft materialization transfers the binding to the created identity. Removing a Session clears its snapshot. BrowserView handles the lifetime of background pages.

Workspace selection changes Files content without replacing its Explorer View or group. No workspace displays an accessible empty message. A new draft follows the existing policy of adopting the current composition until it owns a saved working set. Multiple visible conversations continue to use SessionsPart's independent conversation grid.

Legacy Card trees are migration input only. Migration writes the owning editor working set before removing a consumed legacy entry. Unvisited session layouts remain pending migration. Browser models initialize before their old working set is restored in the editor Grid. Terminal instances restore in their previous locations.

## Validation and implementation

Layout and editor tests cover group transfer, maximization, cached session restoration, visibility and focus. Desktop scenarios exercise real shell retention, browser page identity, unsaved documents, native browser drop targets, keyboard resizing and mode restoration through Ash itself.

DesktopWorkbenchLayout owns the window Grid. EditorParts routes editor inputs and hides Code groups when an entry covers them. DesktopMainEditorPart delegates group placement to the Workbench Grid. DesktopDetailPanelCoordinator selects the active editor’s detail view. TerminalEditor and BrowserView own their live models.
