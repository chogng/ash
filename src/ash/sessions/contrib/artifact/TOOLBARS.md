# Artifact toolbars

[Artifacts](README.md) supplies common actions and controls. The editor owns the selection, focus, permissions and edit history. A toolbar follows the active pane or its selection. A [context menu](CONTEXT_MENUS.md) captures a target when it opens. Both can invoke the same command.

## Choose a host

| Scope                          | Menu and host                                                                                                                                                                                                                      |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active document                | [ArtifactEditorToolbar](browser/artifactEditorToolbar.ts) renders `Menus.ArtifactEditorToolbar` below the tabs. **More Actions** resolves the current document's actions when opened and puts overflow commands above them.        |
| Insertion and persistent tools | [FloatingToolbar](../../../platform/actions/browser/floatingToolbar.ts) shows the `navigation` and `navigation_*` groups of `Menus.ArtifactFloatingToolbar`. Other groups go to **More Actions**.                                  |
| Docs text or image             | [DocsSelectionToolbar](../docs/browser/docsSelectionToolbar.ts) uses `Menus.DocsSelectionToolbar` and Arkdown ranges. Images retain native side handles and image actions alongside [object links](CONTEXT_MENUS.md#object-links). |
| Sheets cells                   | [Sheet actions](../sheets/browser/sheetActions.ts) place cell formatting, borders, wrapping and number formats in the bottom toolbar. The cell menu reuses formatting commands.                                                    |
| Sheets and Data locations      | [Link and navigation commands](LINKS.md#location-navigation) operate on cells and cards. A writable cell or card can own a link. Navigation also works from a range or read-only source.                                           |
| Canvas text                    | [CanvasTextToolbar](../canvasEditor/browser/widget/canvasTextToolbar.ts) renders `Menus.CanvasTextToolbar` for a single editable text layer or a range within it.                                                                  |
| Canvas objects                 | [CanvasObjectContext](../canvasEditor/browser/widget/canvasObjectContext.ts) owns `Menus.CanvasObjectToolbar` and the resize handles for eligible objects, including text boxes.                                                   |
| Motion playback                | [MotionPlaybackToolbar](../motion/browser/motionPlaybackToolbar.ts) uses a dedicated menu in the [film editor](../motion/README.md). The player keeps transport controls visible above the storyboard.                             |

## Document controls

The [title actions](browser/artifactTitleActions.ts) and [toolbar actions](browser/artifactToolbarActions.ts) resolve the originating pane. Rename belongs in the artifact menu. Share requires a source. [Export](browser/artifactExportSection.ts) lives in Properties and on supported cards.

[Properties registration](browser/artifactProperties.ts) identifies a view container by `detailsContainerId`. Tabs of the same kind share a pane bound to the active editor. The auxiliary bar hosts the title and **Close Properties** action. The focused view supplies keyboard help. [Canvas properties](../canvasEditor/browser/canvasPropertiesView.ts) accept a workspace-specific pane. Design opts into the layout guide. Slides places **Properties** and **Animate** in the same header.

The bottom **Ask Ash** button in Docs, Sheets and Slides toggles an [artifact composer](browser/artifactChatInput.ts). Each editor retains its draft and supplies selection context. Escape hides the composer. Send uses the [document conversation](browser/artifactSessionEntry.ts) and preserves an unfinished message in the main chat. A successful send closes the composer unless a new draft has started. A [context menu request](CONTEXT_MENUS.md#ask-ash) appends context after rechecking the owner and selection and leaves sending to the user.

## Canvas editors

Design, Whiteboard and Slides use [CanvasSelectionToolbar](../canvasEditor/browser/widget/canvasSelectionToolbar.ts) for text and objects. It follows the visible selection, avoids the bottom toolbar, clamps to the pane and restores focus on Escape. Slides also supplies bounds for rulers, notes and navigation. Pointer interaction with text controls preserves the edited range.

Object controls require the Select tool and an editable selection. They close during text editing, presentation, specialized modes, a busy working copy or a hidden pane. Locked or hidden objects, instance descendants, page roots and simultaneous ancestor and child selections are excluded. One text box keeps its resize handles while the text toolbar takes over.

- **Text.** With inline editing closed, formatting applies to the selected box. During editing, character changes apply to the selected range or subsequent typing. Lists and alignment affect paragraphs. The toolbar and Properties use the same formatting state. Ctrl/Cmd+K follows the [selection type](LINKS.md#canvas-destinations), including a whole selected text box.
- **Objects.** [Object actions](../canvasEditor/browser/controller/canvasObjectActions.ts) cover appearance, crop and replacement, grouping, ordering, alignment, locking, scaling and saving an asset. Distribution requires at least three eligible objects.
- **Resize.** The [input controller](../canvasEditor/browser/controller/canvasEditorInputController.ts) owns pointer capture and preview. Shift preserves proportions. Text boxes keep their font size. Groups and eligible sibling selections scale uniformly about the opposite corner. Connectors follow their endpoints. A completed drag commits once. Cancellation discards the preview.

[Design](../design/browser/design.contribution.ts) adds linked text styles, size variants, components and auto layout. [Slides](../slides/browser/slides.contribution.ts) supplies Title, Heading, Body and Caption presets and fills image placeholders. [Whiteboard](../whiteboard/browser/whiteboardActions.ts) adds label editing and connections. Finishing a label restores its parent selection.

## Register a formatting or selection action

1. Use the editor's existing command ID and add a menu placement where possible. Register a new action once with `registerAction2`. Scope `when`, `precondition` and `toggled` to the originating editor. Apply the same scope to submenu entries.
2. Compose the [text groups](browser/artifactTextActions.ts). `registerTextMarks` adds bold, italic and the decoration split button with underline as primary. Style, color, lists, alignment, [links](browser/artifactLinkCommands.ts) and comments register independently. Docs adds checklists to the list submenu. Its checked item drives the split button, with bullets as the fallback.
3. For a canvas workspace, use [`registerCanvasTextTool`](../canvasEditor/browser/controller/canvasActions.ts) for a kind-specific text tool or [`registerCanvasObjectAction`](../canvasEditor/browser/controller/canvasObjectActions.ts) for objects. Add a `contextMenu` placement for right-click. Keep `canvasObjectSelection` on toolbar placements.
4. Order style and object controls in `navigation_1`, paragraph tools, links and arrangement in `navigation_2`, and comments, Ask Ash and properties in `navigation_3`. Sheets supplies its own group. Pass [`textToolbarOptions`](browser/artifactToolbarActions.ts) to the floating text toolbar. A custom picker needs an executable overflow action or submenu.
5. Buffer scoped context updates with `bufferChangeEvents`. Use `updateTextMarks` and the applicable list, alignment and link keys. Refresh controls whose displayed values change outside those keys. Bind shortcuts to the same command. Sheets checks grid or formula input focus so Bold can override the sidebar shortcut during editing.
6. Forward the originating instance, recheck editability and apply through the editor's commands. After an asynchronous prompt, recheck the captured range or object selection. A stale explicit target must never redirect to the newly focused editor.

## Comments

The [Comment split button](browser/artifactComments.ts) toggles comment mode in the current pane. **Show all comments** starts the mode and opens [ResourceComments](../../../workbench/contrib/comments/browser/resourceComments.ts). Closing the list leaves the mode active. **Hide comment pins** controls marker visibility separately. Escape closes the popup first, then exits the mode. A selection toolbar can start a thread directly.

[Comment pins](browser/artifactCommentPin.ts) retain the original author's initial and identity across replies, renames and removal of the first message. A single connected account provides an ID across profiles. Otherwise the local profile supplies it. The viewer's pins are green, other authors get a stable color and legacy messages without an ID use a neutral bubble. Resolving a thread hides its pin.

Docs owns text anchors in Arkdown. Sheets anchors by worksheet and cell. Data uses the dashboard or stable widget and source IDs. Canvas comments follow objects, pages, scenes or points. **Ask Ash** adds a discussion or all open threads with their locations to a draft. Posting a comment leaves the draft unchanged.

## Verification

Check [Docs selection state](../docs/test/browser/docsToolbar.test.ts), [canvas text ranges](../canvasEditor/test/browser/canvasTextToolbar.test.ts), [object actions](../canvasEditor/test/browser/canvasObjectToolbar.test.ts) and [Slides layout](../slides/test/browser/slidesView.test.ts). [Header tests](../../test/browser/artifactEditorToolbar.test.ts) and [browser scenarios](../../../../../test/integration/browser/sessionsArtifacts.integration.spec.ts) cover shared controls, focus, stale targets and overflow.
