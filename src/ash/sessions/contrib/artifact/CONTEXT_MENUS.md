# Artifact context menus

The editor chooses a target and updates its scoped context keys before opening [ArtifactContextMenu](browser/artifactContextMenu.ts). A [menu ID](../../../workbench/contrib/sessions/browser/menus.ts) identifies the target. The menu forwards the originating editor to commands, including commands in submenus. Use `Menus.ArtifactContext` only for the default surface. Register target-specific contributions on the IDs below.

## Docs, Sheets and Data

| Target                                                     | Menu                         | Editor responsibilities                                                                                                                                                                                                    |
| ---------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Docs body](../docs/browser/docsEditorPane.ts)             | `Menus.DocsContext`          | Place the caret outside a selection. Offer insertion, typography, document comments, source mode and discussion.                                                                                                           |
| [Docs text](../docs/browser/docsToolbar.ts)                | `Menus.DocsTextContext`      | Keep a selection when clicked inside it. Reuse marks, styles, colors, lists, links and comments from the selection toolbar.                                                                                                |
| [Docs image](../docs/browser/docsToolbar.ts)               | `sessions.docs.imageContext` | Add the [object link group](#object-links) to the Arkdown image menu. Keep image alignment, sizing, description and deletion in Arkdown.                                                                                   |
| [Sheets grid](../sheets/browser/sheetActions.ts)       | `Menus.SheetGridContext`     | Set `sessions.sheet.menuTarget` to `cell`, `row` or `column`. Keep the selected range when appropriate. Headers expose commands for their own axis. Cells also offer links, filters, named ranges, protection and history. |
| [Data dashboard card](../data/browser/dataEditorWidget.ts) | `Menus.DataCardContext`      | Select the card before resolving commands. The card menu button and keyboard menu use the same target. Card type, query, position and data sources determine the available edits.                                          |

Shift+F10 and the Menu key use the focused target. Supply a keyboard anchor and `autoSelectFirstItem`. Restore focus on dismissal and cancel the menu with `hide()` when changing or hiding editors. Arkdown image, table and source menus, worksheet tabs, Data source previews and filter controls retain their own interactions.

## Shared menu groups

[Shared groups](browser/artifactContextActions.ts) contribute placements to the platform menu registry. Each editor opts in during action registration and owns its command IDs, preconditions and implementation. Give each placement a menu ID and optional `when` and `order` values. Canvas workspaces share registrations through `canvasEditor`.

| Registration                                                    | Group        | Usage                                                                                                                     |
| --------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `registerArtifactCommentActions`                                | `navigation` | Show document comments or comment on text, a cell, a card, a canvas object, a slide or a canvas point.                    |
| `registerArtifactAskActions`                                    | `navigation` | Append context from Docs, Sheets or a canvas workspace to a chat draft.                                                   |
| `registerArtifactLinkActions`                                   | `1_state`    | Place the link action and optional Link submenu for the target. The command group supplies the implementation.            |
| [registerArtifactLinkCommands](browser/artifactLinkCommands.ts) | `1_state`    | Place Insert link or the Link submenu, and register the same commands for the selection toolbar, properties and shortcut. |
| [registerDraftLinkActions](browser/artifactLinkCommands.ts)     | `2_organize` | Place Go to and Copy link to selection in the Sheets and Data context menus, toolbar overflow and properties.             |
| `registerArtifactClipboardActions`                              | `3_copy`     | Supply labels, icons and shortcuts for supported cut, copy and paste operations in Docs, Sheets and all canvas editors.   |

[Location navigation](LINKS.md#location-navigation) works independently of a stored link. [Sheets](../sheets/browser/sheetActions.ts) restricts Add link to one editable cell. A worksheet tab passes its own target to `sheet.copyLocationLink`. [Data](../data/browser/dataLinkActions.ts) offers link edits only for the pointed card. Dashboard and source navigation remain available without a selected card.

The clipboard group calls the editor's registration function once per operation. Use `additionalMenu` to place the same paste command on the background. Set `menuPrecondition` when the menu needs a stricter check than the command. Canvas objects use `canvasShortcut` as the `keybinding` factory. Docs, Sheets and inline canvas text keep native clipboard events and display shortcut hints.

1. Register each command once. Reuse the descriptor with `Action2.menu` or `MenusRegistry.appendMenuItem` for other surfaces. Use `when` to select a target and `precondition` to control availability. Keep checked state in the editor scope. [Text formatting](TEXT_FORMATTING.md) uses the same pattern.
2. Give fixed actions and submenus a group and order. Use `2_organize` for structural operations and `4_manage` for management actions. For choices that depend on live editor data, register the submenu and supply `resolveSubmenu` to `show()`. It resolves the top-level submenu in place before groups are joined. Returning `undefined` retains registered children and drops an empty submenu. Examples include the Docs color palette, Sheets named ranges and Data field choices.
3. Route shortcuts to the same editor commands. Docs maps Arkdown shortcuts to the registered mark, comment, heading, list and indentation commands in the originating pane. Arkdown keeps shortcuts outside the host's supported selection and heading levels. Native clipboard events retain their event data and use the editor's clipboard operations. Opening a menu never reads the clipboard. Check the originating editor, selection and document version again before applying asynchronous edits.

[Docs toolbar tests](../docs/test/browser/docsToolbar.test.ts) check command ownership and state. [Browser scenarios](../../../../../test/integration/browser/sessionsArtifacts.integration.spec.ts) cover menu targeting, keyboard access, clipboard operations and card edits.

## Canvas context menus

Slides, Design, Whiteboard and Motion use three [menu IDs](../../../workbench/contrib/sessions/browser/menus.ts) on their editable canvas. [Selection toolbars](SELECTION_TOOLBARS.md) and keyboard shortcuts invoke the same commands wherever they offer the same operation.

| Target                                              | Menu                        | Selection rule                                                                                                     |
| --------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Empty canvas or slide background                    | `Menus.CanvasContext`       | Clear the object selection and keep the current page.                                                              |
| Text box, shape, frame, picture, group or selection | `Menus.CanvasObjectContext` | Select the pointed object. A click on a member of the selection or its resize handle keeps the selection together. |
| Inline text editor                                  | `Menus.CanvasTextContext`   | Keep the text editor open and retain the character range or caret. Escape restores text focus.                     |
| Shift+F10 or the Menu key                           | Focused target              | Use the inline editor, canvas or Layers selection without a pointer hit test.                                      |

[CanvasContextMenu](../canvasEditor/browser/widget/canvasContextMenu.ts) owns hit testing, focus and the choice of menu. [ArtifactContextMenu](browser/artifactContextMenu.ts) combines registered actions with the live vector editor's path and node actions. Canvas commands receive the originating editor followed by a `CanvasMenuTarget` in `commandArg`. The target captures the document version, page, selected IDs, text range and optional canvas point. Commands reject a stale target. Hiding the editor cancels the menu. When restoration fails, the editor exposes only Retry saving through the artifact menu until the document is available. Slide thumbnails, table cells and the Motion timeline have separate menus.

### Shared actions

[Canvas contributions](../canvasEditor/browser/canvasEditor.contribution.ts) register common groups once. Each workspace registers its own Ask Ash command. The group and order on each menu placement control separators and ordering.

| Group        | Background                                                                                                       | Object                                                                                                                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `navigation` | [Import image](../canvasEditor/browser/canvasEditorActions.ts) and workspace insertions, Add comment, Ask Ash    | [Image replacement and crop](../canvasEditor/browser/controller/canvasObjectActions.ts), [Save to library](../canvasEditor/browser/controller/canvasObjectActions.ts) for images and nonempty text, workspace edits, Add comment for one object, Ask Ash |
| `1_state`    | [Undo and redo](../canvasEditor/browser/controller/canvasActions.ts)                                             | [Text links](../canvasEditor/browser/controller/canvasSelectionActions.ts) on one editable text box, [object links](#object-links) on supported objects, [lock or unlock](../canvasEditor/browser/controller/canvasObjectActions.ts)                     |
| `2_organize` | Select all on the current page or board, page order                                                              | [Layers, alignment, distribution, grouping and scale](../canvasEditor/browser/controller/canvasObjectActions.ts)                                                                                                                                         |
| `3_copy`     | Paste                                                                                                            | [Cut, copy, paste, paste to replace and transfer properties](../canvasEditor/browser/controller/canvasSelectionActions.ts), duplicate                                                                                                                    |
| `4_manage`   | [Open, save a copy, export and retry saving](../canvasEditor/browser/controller/canvasActions.ts) when supported | Delete                                                                                                                                                                                                                                                   |

[CanvasObjectContext](../canvasEditor/browser/widget/canvasObjectContext.ts) derives capabilities from committed shapes, ancestors, page and working copy state. Entering or leaving handle editing changes the keyboard target even when the selected IDs stay the same. During handle editing the object delete command yields Delete and Backspace to the canvas. Toolbar visibility is independent. A locked object can be copied, commented on or unlocked with the toolbar closed. A text box keeps its object menu while the text toolbar owns formatting. A hidden editor, presentation or grid cannot execute a canvas edit.

[Canvas comments](../canvasEditor/browser/controller/canvasSelectionActions.ts) use `sessions.canvas.object.comment` from all three context menus, the text and object toolbars and Ctrl/Cmd+Alt+M. The legacy `sessions.design.text.comment` forwards to this command. A single object owns its thread, including a text box with a selected range. Multiple selections omit Add comment. On the background, Slides targets the current page. The other editors pin the comment to the clicked point or the viewport center for keyboard invocation. The point lasts for one menu invocation.

[Canvas text links](../canvasEditor/browser/controller/canvasSelectionActions.ts) reuse [the shared link commands](LINKS.md) on text boxes and inline text. The [text toolbar](TEXT_FORMATTING.md#canvas-editors), Insert link, Edit link and Ctrl/Cmd+K share `sessions.design.text.link`. A linked selection offers Edit and Remove. Open and Copy require a single destination across the target. These commands edit text runs. A selected text box keeps this behavior even when object links are enabled.

[Canvas clipboard actions](../canvasEditor/browser/controller/canvasSelectionActions.ts) register cut, copy and paste through the shared group. Paste occupies order 3 so the Slides link can use order 2. Paste to replace, property transfer and duplicate stay in the canvas layer. [CanvasClipboard](../canvasEditor/browser/widget/canvasClipboard.ts) keeps object snapshots and properties with their editor. Pasting a matching snapshot creates new identities on the destination page or root canvas. The system clipboard carries text. Opening a menu never reads it. Paste is enabled in the menu for a local copy, and the keyboard command also accepts external text. Replacing the document clears both snapshots. Clipboard operations and scale prompts check the document version, page, selection and editability again after awaiting a result.

The inline text menu includes comments, Ask Ash, text links and text clipboard operations. Cut and Copy require selected characters. [CanvasTextEditor](../canvasEditor/browser/widget/canvasTextEditor.ts) handles native clipboard events and rich text. The plain text paste fallback checks the captured range before insertion.

### Object links

The [link command group](LINKS.md) supplies the Link submenu, selection toolbar, properties and Ctrl/Cmd+K. The host owns eligibility and edits.

- [CanvasObjectContext](../canvasEditor/browser/widget/canvasObjectContext.ts) requires one editable non-text object. Locked or hidden targets, instance children, page roots, video posters and placeholders are excluded. [Document options](../canvasEditor/browser/canvasDocumentOptions.ts) enable `objects` for Design and Slides or `images` for Whiteboard.
- [Docs](../docs/browser/docsToolbar.ts) registers separate image and text commands. An image owns its Markdown wrapper only when it occupies the whole link. Read-only links allow Open and Copy.

### Ask Ash

Each workspace calls [registerCanvasAskActions](../canvasEditor/browser/controller/canvasAskActions.ts) with its document kind. The helper places `sessions.artifacts.<kind>.ask` on the applicable menus through `registerArtifactAskActions` and shares the command with both selection toolbars and Ctrl/Cmd+J. Comments and Ask Ash use orders 20 and 21 in `navigation`. The editor scopes the command to the working copy kind and the AI setting. Motion runs in a Design workspace, so the workspace ID alone cannot select the command.

The [conversation action](browser/artifactConversationActions.ts) appends to the document’s chat or its unsent draft. A standalone canvas uses the current chat. It checks the originating selection and destination again after revealing chat. The action preserves the draft and leaves sending to the user. A selection attachment records the document ID, layer IDs, kinds, labels and any selected character range. Standalone selections include a snapshot of visible artwork with geometry, fill, text and image asset references. A text range contributes only the selected characters.

| Registration                                                   | Context                                                                                                                                                                                                        |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Design](../design/browser/design.contribution.ts)             | Use the shared document and selection handling.                                                                                                                                                                |
| [Whiteboard](../whiteboard/browser/whiteboard.contribution.ts) | Use the note label for the attachment.                                                                                                                                                                         |
| [Motion](../motion/browser/motion.contribution.ts)             | Include the selected scene and playback time.                                                                                                                                                                  |
| [Slides](../slides/browser/slidesActions.ts)                   | Include the page number and preserve the `slideSelection` attachment and `slideId`. The background uses the current slide. Keep the bottom toolbar button and put the selection toolbar entry in More Actions. |

### Workspace registrations

| Workspace                                                | Background                                                        | Object                                                                          |
| -------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [Slides](../slides/browser/slidesActions.ts)             | Add or reorder slides, copy a slide link, export an editable copy | Fill a placeholder or copy the current slide link                               |
| [Design](../design/browser/designWorkspace.ts)           | Add a frame or choose a preset on a populated canvas              | Create size variants, create a component, detach an instance or add auto layout |
| [Whiteboard](../whiteboard/browser/whiteboardActions.ts) | Add a note, fit the board, import video or export PNG             | Edit a label or connect an eligible pair                                        |
| [Motion](../motion/browser/motion.contribution.ts)       | Return to the film from the canvas                                | Edit keyframes for the selected artwork                                         |

### Add a command

1. Reuse an existing command ID with another `menu` placement or `MenusRegistry.appendMenuItem`. Reuse the Layers and Align submenus when the set of actions is identical.
2. For a new command use [registerCanvasAction](../canvasEditor/browser/controller/canvasActions.ts). For a selection toolbar action also needed on right-click, add a `contextMenu` placement to [registerCanvasObjectAction](../canvasEditor/browser/controller/canvasObjectActions.ts). Use [registerCanvasWorkspaceAction](../canvasEditor/browser/canvasWorkspace.ts) for actions that need a specific workspace.
3. Use `when` to choose the workspace and target. Use `precondition` for availability. Keep toolbar-only visibility keys off context menu placements. Only a shortcut without an explicit target may use the [focused editor](../canvasEditor/browser/canvasEditorService.ts).
4. Declare a rebindable shortcut on the command. [canvasShortcut](../canvasEditor/browser/canvasEditorActions.ts) scopes it to the focused canvas. Use `canvasBoardShortcut` when page editors have their own behavior. The shortcut settings read command metadata. Keep local gesture handling such as Tab traversal and Escape cancellation in the widget.
5. Apply changes through the editor's document commands so history, selection and persistence stay consistent. For asynchronous edits, capture the selection before awaiting and recheck before committing.

The [editor tests](../../test/browser/canvasEditorWidget.test.ts) cover command ownership, selection snapshots, clipboard lifetime and localization. [Text toolbar tests](../canvasEditor/test/browser/canvasTextToolbar.test.ts) cover character ranges, link actions and keyboard invocation. [Object toolbar tests](../canvasEditor/test/browser/canvasObjectToolbar.test.ts) and [Slides tests](../slides/test/browser/slidesView.test.ts) cover workspace actions and shortcuts. Browser scenarios exercise [pointer targeting and focus](../../../../../test/integration/browser/sessionsArtifacts.integration.spec.ts) and [Motion artwork](../../../../../test/integration/browser/sessionsMotion.integration.spec.ts).
