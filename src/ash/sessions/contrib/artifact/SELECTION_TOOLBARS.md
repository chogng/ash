# Selection toolbars

Slides, Design, Whiteboard and Motion share the canvas selection UI. A selection toolbar follows editable content. Right-click and Shift+F10 open the [canvas context menu](CONTEXT_MENUS.md#canvas-context-menus). Insertion tools stay in the bottom toolbar.

## Choose a host

| Selection                                        | Menu and owner                                                                                                                                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One text box or a text range                     | `Menus.CanvasTextToolbar` in [CanvasTextToolbar](../canvasEditor/browser/widget/canvasTextToolbar.ts)                                                                                                                           |
| Shape, picture, group, frame or multiple objects | `Menus.CanvasObjectToolbar` in [CanvasObjectToolbar](../canvasEditor/browser/widget/canvasObjectToolbar.ts)                                                                                                                     |
| Resize corners, including a selected text box    | [CanvasObjectToolbar](../canvasEditor/browser/widget/canvasObjectToolbar.ts) in the pointer surface                                                                                                                             |
| Docs picture                                     | [DocsSelectionToolbar](../docs/browser/docsSelectionToolbar.ts) combines native Arkdown image actions with the registered [object link group](CONTEXT_MENUS.md#object-links). The image uses a document range and side handles. |
| Sheets cells and Data cards                      | Use the [link commands and location group](LINKS.md#location-navigation) in `Menus.ArtifactFloatingToolbar`. Link edits follow one writable cell or selected card. More Actions also offers navigation.                         |
| Docs ranges and Sheets cells                     | See [Text formatting](TEXT_FORMATTING.md) for their editor menus and selection models.                                                                                                                                          |

[CanvasEditorWidget](../canvasEditor/browser/widget/canvasEditorWidget.ts) owns the editor scope and supplies the current selection and geometry. [CanvasSelectionToolbar](../canvasEditor/browser/widget/canvasSelectionToolbar.ts) extends the platform's floating toolbar for both objects and text. It anchors controls to the visible selection, handles resize and returns focus on Escape. The text toolbar preserves the edited range during pointer interaction. Slides supplies the available area around rulers, notes and page navigation.

Object controls require an editable selection with the Select tool. They close on text editing, presentation, hidden editors, busy working copies and specialized editing modes. Locked and hidden layers, descendants of instances, page roots and simultaneous ancestor and child selections are excluded. A single text box can retain its resize handles as the text toolbar takes over.

## Registered groups

[Canvas contributions](../canvasEditor/browser/canvasEditor.contribution.ts) register common groups once. Each workspace opts into Ask Ash by document kind. Menus, toolbars and shortcuts share the same editor-scoped [selection capabilities](../canvasEditor/browser/widget/canvasObjectContext.ts). Command capabilities come from the selection and document model.

| Owner                                                                             | Behavior                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Object actions](../canvasEditor/browser/controller/canvasObjectActions.ts)       | Fill, stroke, opacity, image replacement and crop, grouping, ordering, alignment, locking, scaling and saving an asset. Layers uses the same commands as the keyboard. Distribution requires three eligible objects. |
| [Selection actions](../canvasEditor/browser/controller/canvasSelectionActions.ts) | Text formatting, clipboard, comments and [links](LINKS.md#canvas-destinations). The same command handles the toolbar, context menu and keyboard shortcut.                                                            |
| [Ask Ash](../canvasEditor/browser/controller/canvasAskActions.ts)                 | Both selection toolbars and Ctrl/Cmd+J invoke the [workspace command](CONTEXT_MENUS.md#ask-ash).                                                                                                                     |
| [Core actions](../canvasEditor/browser/controller/canvasActions.ts)               | History, Select all and file commands. A command with an explicit source stays with its owning pane.                                                                                                                 |

## Workspace contributions

| Workspace                                                | Additional actions                                                                                                                                                                                                   |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Slides](../slides/browser/slidesActions.ts)             | Fill the selected image placeholder.                                                                                                                                                                                 |
| [Design](../design/browser/designWorkspace.ts)           | Create size variants, create a component, detach an instance or add auto layout when the corresponding document command supports the selection.                                                                      |
| [Whiteboard](../whiteboard/browser/whiteboardActions.ts) | Edit a label and return to the parent object. Connect eligible pairs. The workspace identifies labeled shapes through [document options](../canvasEditor/browser/canvasDocumentOptions.ts) so fill targets the body. |
| [Motion](../motion/browser/motion.contribution.ts)       | Enter the keyframe timeline for the selected artwork while editing on the canvas.                                                                                                                                    |

## Add an action

1. Place an existing command with `MenusRegistry.appendMenuItem` or an additional `menu` entry on its `Action2`. Include `canvasObjectSelection` in the visibility condition. Resolve the originating editor and check the command precondition at execution time.
2. For a new command, use [registerCanvasObjectAction](../canvasEditor/browser/controller/canvasObjectActions.ts). It checks the forwarded editor. Supply a `contextMenu` placement to expose the same command on right-click. Scope workspace additions with `canvasObjectWorkspace` and the relevant selection type or capability.
3. Use `navigation_1` for object-specific controls, `navigation_2` for arrangement and `navigation_3` for comments, Ask Ash and properties. Other groups appear in More Actions. Give custom controls an executable fallback for narrow windows.
4. Use the supplied editor's document commands. After an asynchronous prompt, check `bar.current === shapes` before writing. Media import hides the toolbar while busy and uses a separate destination guard in [CanvasWorkingCopy](../canvasEditor/browser/canvasWorkingCopy.ts).

## Resize and verify

The [input controller](../canvasEditor/browser/controller/canvasEditorInputController.ts) owns pointer capture, preview, cancellation and undo. Single objects use the existing corner geometry. Shift preserves proportions. Text boxes keep their font size. Groups and multi-selections scale uniformly about the opposite corner. Multi-selection requires siblings with independently positioned bounds. Connectors follow their endpoints.

[Browser tests](../canvasEditor/test/browser/canvasObjectToolbar.test.ts) cover changing groups, workspace isolation, undo and label editing. [Slides tests](../slides/test/browser/slidesView.test.ts) cover zoom, rotation, comments and focus. [Editor tests](../../test/browser/canvasEditorWidget.test.ts) cover stale commands, media identity and video posters. Integration tests exercise [image properties and Design frame presets](../../../../../test/integration/browser/sessionsArtifacts.integration.spec.ts) and [Motion](../../../../../test/integration/browser/sessionsMotion.integration.spec.ts).
