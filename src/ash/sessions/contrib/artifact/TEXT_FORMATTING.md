# Text formatting toolbars

A selection toolbar follows the selected text or object. A [context menu](CONTEXT_MENUS.md) opens at a pointer or keyboard anchor. Docs uses `DocsTextContext` for an existing text selection and `DocsContext` at the caret. Opening a menu dismisses the selection toolbar. Sheets keeps formatting in its bottom toolbar and also offers the same commands in its cell context menu.

## Where a change belongs

| Change                                                                | Owner                                                                                                                                         |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Common command metadata, groups, ordering and checked state           | [Text actions](browser/artifactTextActions.ts)                                                                                                |
| Split buttons, alignment icon, picker placement and overflow          | [Toolbar options](browser/artifactToolbarActions.ts) and the platform [FloatingToolbar](../../../platform/actions/browser/floatingToolbar.ts) |
| Shared menu identifiers                                               | [Sessions menus](../../../workbench/contrib/sessions/browser/menus.ts)                                                                        |
| Placement, focus, edit permissions, selection, model changes and undo | The editor that owns the selection                                                                                                            |

Each editor registers actions once from its contribution. The shared functions supply action descriptors. The editor binds them to its own command IDs and handlers through `registerAction2`. Register extra commands on the existing menu with `Action2.menu`. Use `MenusRegistry.appendMenuItem` for a submenu or an additional placement of an existing command.

| Editor                                                                         | Host menu                 | Editor contributions                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------ | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Docs](../docs/browser/docsToolbar.ts)                                         | `DocsSelectionToolbar`    | Paragraphs and headings, inline code, highlights, checklists and indentation. [Selection tracking](../docs/browser/docsSelectionToolbar.ts) also handles image controls.                                                                                    |
| [Canvas editors](../canvasEditor/browser/controller/canvasSelectionActions.ts) | `CanvasTextToolbar`       | Size, marks, color, lists, alignment, [text links](../canvasEditor/browser/controller/canvasSelectionActions.ts), [Ask Ash](CONTEXT_MENUS.md#ask-ash), [object comments](../canvasEditor/browser/controller/canvasSelectionActions.ts) and text properties. |
| [Sheets](../sheets/browser/sheetActions.ts)                                    | `ArtifactFloatingToolbar` | Clear formatting, cell alignment, wrapping, borders and number formats. The [grid context menu](../sheets/browser/sheetActions.ts) combines `SheetTextFormatting` with live toolbar controls.                                                           |

[Sheets](../sheets/browser/sheetActions.ts) and [Data](../data/browser/dataLinkActions.ts) register links separately from formatting. Ctrl/Cmd+K edits one cell or card link. [Location navigation](LINKS.md#location-navigation) also works with a range or a read-only source. Neither command group applies character marks.

## Canvas editors

[CanvasTextToolbar](../canvasEditor/browser/widget/canvasTextToolbar.ts) is registered once as a canvas contribution. Each editor creates its controls on the first editable text selection. The toolbar follows the world bounds of one selected text layer. The [text editor](../canvasEditor/browser/widget/canvasTextEditor.ts) resolves the same formatting state and applies the same style changes for the toolbar and the properties panel. During inline editing, character actions target the range or the next typed characters. Paragraph actions use the affected paragraphs. With the inline editor closed, actions target the whole text layer.

[Canvas link actions](../canvasEditor/browser/controller/canvasSelectionActions.ts) register the same insert and edit command on the toolbar, `CanvasObjectContext`, `CanvasTextContext` and Ctrl/Cmd+K. The toolbar shows the link state. The menu offers a plain command or a Link submenu. At a caret inside a link, editing or removing it affects contiguous runs with the same destination, including differently styled runs. With a selection, only the selected characters change. Open and Copy require one shared destination. The [target registry](LINKS.md) supplies web addresses, artboards and slides according to the editor. A prompt result is discarded if the target or range changes.

Ctrl/Cmd+K follows the selection type. An editable canvas text box uses the text command even when the whole box is selected. Canvas objects, Docs text and Docs images have separate prefixes for the [shared commands](LINKS.md). Docs creates the Arkdown editor in the document scope so the focused prose inherits its selection keys.

| Workspace                                                | Registration                                                                                                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Slides](../slides/browser/slides.contribution.ts)       | Supplies Title, Heading, Body and Caption through `pageView.textPresets`. The page view supplies the usable area and ruler bounds. Canvas editors share [object actions and resize handles](SELECTION_TOOLBARS.md). |
| [Design](../design/browser/design.contribution.ts)       | Enable `textStyles` to offer linked text styles from the document and its enabled libraries.                                                                                                                        |
| [Whiteboard](../whiteboard/browser/whiteboardActions.ts) | Adds Finish editing text for a label with a parent object. The action restores the parent selection, as Escape does.                                                                                                |
| [Motion](../motion/browser/motion.contribution.ts)       | Adds a shortcut back to Motion mode while editing on the canvas. The timeline and playback hide the formatting toolbar.                                                                                             |

Legacy Sites documents open in Design. Data has no rich text selection. A new canvas workspace inherits the common groups. To add an action, call `registerCanvasTextTool` in that workspace's contribution with its kind, command descriptor, handler and optional condition. The helper checks the selection and document kind for both menu visibility and command execution. The toolbar passes its own instance to commands. Formatting shortcuts resolve the focused editor when invoked without an explicit target.

[Toolbar positioning](../canvasEditor/browser/widget/canvasSelectionToolbar.ts) keeps selection controls outside the pointer surface, avoids the bottom toolbar and clamps them to the editor. The toolbar closes for hidden or locked layers, multiple selections and non-editable modes.

## Adding a formatting action

1. Choose the editor's host menu and scope. Use `when` for visibility, `precondition` for availability and `toggled` for checked state. Apply the editor's visibility condition to each shared submenu entry so that another editor cannot pick it up.
2. Reuse the groups the editor supports. `registerTextMarks` adds bold, italic and the `ArtifactTextDecoration` split button. Underline stays primary. `registerTextStyle`, `registerTextColor`, [`registerArtifactLinkCommands`](browser/artifactLinkCommands.ts) and `registerTextComment` are independent. `registerTextLists` supplies the list menu with bullet and numbered lists. `registerTextAlignment` adds paragraph alignment.
3. Add editor-specific choices directly to the corresponding submenu. For example, Docs adds its existing checklist command to `ArtifactTextList` with a checked state. The insertion button stays stateless. The list split button uses the checked choice, falling back to bullets.
4. Update the editor's scoped context keys together with `bufferChangeEvents`. Use `updateTextMarks` and the relevant list, alignment and link keys. Resolve the originating instance from the command argument and recheck its editability at execution time. After an asynchronous prompt, verify the original target is still valid.
5. For a selection toolbar, pass `textToolbarOptions` to `FloatingToolbar`. A dynamic control such as a color picker supplies both a toolbar view and an executable action or submenu for overflow. Refresh the view when a displayed value outside the context keys changes. Keep selection movement separate from action registration.

The selection toolbar uses `navigation_1` for style and marks, `navigation_2` for paragraph tools and links, and `navigation_3` for comments, Ask Ash and properties. Use `order` within each group. The Sheets host supplies its own group to fit the grid tools.

Register Sheets shortcuts with the formatting command. The keybinding service checks grid or formula input focus and edit permissions before dispatch. This lets Bold take precedence over the window's sidebar shortcut while editing a cell.

## Verification

- [Docs toolbar tests](../docs/test/browser/docsToolbar.test.ts) check scoped state, stale commands, table selections and checked menu entries.
- [Canvas editor tests](../../test/browser/canvasEditorWidget.test.ts) exercise workspace-specific actions, selection changes and stale targets.
- [Canvas toolbar tests](../canvasEditor/test/browser/canvasTextToolbar.test.ts) check focus, range formatting and shortcuts in Design and Whiteboard.
- [Slides view tests](../slides/test/browser/slidesView.test.ts) exercise text ranges, caret formatting, links, undo and narrow editors.
- [Motion integration tests](../../../../../test/integration/browser/sessionsMotion.integration.spec.ts) verify the transition between canvas editing and film playback.
- [Browser integration tests](../../../../../test/integration/browser/sessionsArtifacts.integration.spec.ts) cover selection retention, Escape, translated shortcuts, protected cells and narrow toolbar overflow.
