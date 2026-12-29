# Desktop Layout Scenarios

> **Specification change gate:** A bug fix that restores an existing scenario belongs in a regression test, not this document. Update it only when the intended state or transition matrix changes.

The Agents window uses retained Workbench Parts. Session state and working-set restoration remain governed by [EDITOR_WORKING_SETS.md](EDITOR_WORKING_SETS.md).

## Code composition

The window composes Sidebar, Conversation and one DesktopMainEditorPart. The Workbench Grid starts with a single editor group. Code creates additional groups on split and restores saved groups on return. DesktopMainEditorPart owns one DesktopAuxiliaryBarPart shared by Files, Changes, Collab and artifact properties. Code hosts the shared terminal view in a docked bottom Panel.

| Surface                   | Owner                                           | Visibility behavior                                                                                            |
| ------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Document tabs and content | EditorPart / Editor Group                       | Opening a document reveals its group. Closing a tab uses the existing working-copy lifecycle.                  |
| Terminal                  | TerminalEditor / Terminal panel                 | Hiding its group retains the process. Closing the terminal tab keeps the terminal service's process semantics. |
| Files Details             | DesktopMainEditorPart / DesktopAuxiliaryBarPart | One retained Explorer serves all Files groups. Hiding Details retains documents and tree state.                |
| Changes and Browser       | Existing EditorInput / EditorPane               | Tool toggles retain their panes and browser pages. They open in the active group.                              |
| Environment / Context     | SessionInfoRail                                 | Reads the active Code chat and workspace services. Its conversation owns the retained rail.                    |

## Controls and transitions

Toolbar selected states derive from the owning editor group, navigation or information rail. Terminal uses the registered terminal-session icon. Files can be shown before a document is open. The existing combined side-pane command remains available through menus and the command palette for compatibility.

| Action                               | Result                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Toggle Terminal / Browser            | Switch tabs within a mixed group or toggle a group containing only that tool.                                 |
| Toggle Files                         | Toggle file tabs and Details while retaining other tabs.                                                      |
| Toggle File Tree                     | Show or hide the Files tree.                                                                                  |
| Open a file                          | Reveal its editor through IEditorService in the current session's groups.                                     |
| Hide editor / Show editor            | Hide or restore document content beside Files while retaining its navigation.                                 |
| Drag an inline group title           | Move or merge groups in the editor.                                                                           |
| Drag an editor tab                   | Reorder, move, copy or split the [dragged selection](#editor-tab-drops).                                      |
| Alt+Shift+Arrow on a header action   | Move the group beside its neighbor.                                                                           |
| Resize group separators              | Update the editor Grid through pointer or keyboard input.                                                     |
| Maximize / restore a group           | Expand within EditorPart and restore the original geometry and hidden groups.                                 |
| Switch Chat / Code or a product page | Retain group panes, unsaved documents, terminal processes and browser pages; restore Code geometry on return. |
| Open a new terminal                  | General sets the initial location for new terminals. The default is the bottom Panel.                         |
| Toggle session information           | Show or hide the conversation's retained information rail.                                                    |
| Collapse Environment / Context       | Retain section preference; Context's available percentage remains in its summary.                             |

Environment shows the selected execution directory and available repository reference. Context uses the existing input-budget estimate; unavailable usage is an explicit empty state. Neither surface invents backend data or creates another business-state owner.

## Editor tab drops

Agent Window tabs use the [shared pointer controller](../../../docs/browser-foundation.md#drag-and-drop-boundaries).
File and resource drags keep their native transfer, including when dropped on
the same tab strip. The IDE keeps its native tab drag behavior.

Dragging a selected tab carries the selection in tab order. Dragging an
unselected tab carries only that editor. A pill follows the pointer with the
tab title and the number of additional editors. A second pill on the
highlighted group shows the proposed operation.

| Destination                        | Result                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| Tab strip                          | Insert at the marker. Dropping on Add Tab appends the selection.                |
| Group edge                         | Split on the highlighted side if the group supports splitting.                  |
| Group center                       | Move or copy into another group. The source group's center keeps its order.     |
| Detached Chat window               | The outer edge can open a new editor area. Tabs can return to the main window.  |
| Chat composer that accepts editors | Attach the current contents, including unsaved changes, and keep the tabs open. |
| Writable terminal                  | Insert the first editor's path with shell quoting, without sending Enter.       |

Hovering over a tab for 1.5 seconds previews it without changing the dragged
selection. Each split zone covers the outer quarter of the group's content
on that side. At corners, the nearest edge wins after scaling distances by
the group's width and content height. Moving all tabs to a new split in their
own group would empty the source, so that split is unavailable.

The [Agent Window editor layout](browser/agentWindowEditorLayout.ts) owns
group sizing, titlebar placement and temporary stacking. A tool declares
its [header and file tree needs](browser/parts/editorTool.ts). The window's
[tab styles](browser/media/agentWindowEditorLayout.css) apply in both hosts.
Standalone IDE groups keep their own minimum width and scrolling tabs.

The [editor region](browser/agentWindowEditorRegion.ts) previews a drop by
applying the same Grid insertion or move to a snapshot of the current
groups. The snapshot includes nested splits and saved sash proportions.
It holds no editor inputs or live panes. Preview and committed layout use
the same titlebar measurements and placement rules. The preview accounts
for the tabs left in each group, which editor will receive focus, and
whether pinned and ordinary tabs will still need separate rows. The
titlebar reserves space for the actions of that editor and the group.

For a horizontal split the editor can borrow space from the conversation.
Each column needs 280 CSS pixels and a visible conversation keeps at least
320 pixels when a new column is proposed. If the window itself
can no longer fit the columns, the panes stack temporarily. Widening the
window restores their original arrangement and sash proportions.

Only groups touching the top edge of the editor can put tabs in the
titlebar. In a vertical stack only the first group qualifies. In a row
of columns all qualify. In a nested grid the same rule applies to each
group, including columns above a full-width lower group. All qualifying
strips move together. Each must fit on one line above its own column after
reserving native controls, window actions and the group's buttons. Lower
groups always keep local tabs. When the panel is docked above or below a
visible conversation, the conversation keeps the titlebar.

Each tab row owns one maximize or restore button. The button follows the
row into and out of the titlebar. With one group it expands the whole
panel. In a split it expands only its group and restores the split even
when maximizing hid all the other groups. Toggle Side Panel stays in the
window titlebar. To open the layout menu, hover over the maximize or restore
button in a single group, or over Toggle Side Panel in a split. Focusing
the same button and pressing Down Arrow also opens the menu.

Files and Changes keep their toolbars below the tabs in both positions.
Each session has one Changes tab across groups. Opening Changes again
reveals its existing tab. Dragging moves it even with the copy modifier.
The Files tree stays in its own group. When a side list would crowd the diff,
Changes offers the list as an overlay and restores its saved position once
the group is wide enough.

Ctrl on Windows and Linux or Option on macOS requests a copy where the
editor supports it. The Workbench checks that the receiving editor part can
open the selection and that the inputs allow the transfer. A rejected drop
leaves the source intact.

Cross-window tab transfers require windows registered in the same renderer.
Releasing over the desktop, another application or an independent IDE process
keeps the original tabs. A tab drag cannot turn into a native file drag in
mid-gesture.

## Session lifecycle

BaseLayoutController captures the outgoing editor working set. Workbench restores clean tabs from the snapshot and keeps editors that require confirmation open. EditorParts routes file opens to the active set. Draft materialization transfers the binding to the created identity. Removing a Session clears its snapshot. BrowserView handles the lifetime of background pages.

Workspace selection changes Files content without replacing its Explorer View or group. No workspace displays an accessible empty message. A new draft follows the existing policy of adopting the current composition until it owns a saved working set. Multiple visible conversations continue to use SessionsPart's independent conversation grid.

Legacy Card trees are migration input only. Migration writes the owning editor working set before removing a consumed legacy entry. Unvisited session layouts remain pending migration. Browser models initialize before their old working set is restored in the editor Grid. Terminal instances restore in their previous locations.

## Validation and implementation

Layout and editor tests cover group transfer, maximization, cached session restoration, visibility and focus. Desktop scenarios exercise real shell retention, browser page identity, unsaved documents, native browser drop targets, keyboard resizing and mode restoration through Ash itself.

DesktopWorkbenchLayout owns the window Grid. EditorParts routes editor inputs and hides Code groups when an entry covers them. DesktopMainEditorPart delegates group placement to the Workbench Grid. DesktopDetailPanelCoordinator selects the active editor’s detail view. TerminalEditor and BrowserView own their live models.
