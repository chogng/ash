# Slides

[Slides](browser/slides.contribution.ts) registers a page workspace with [Canvas Editor](../canvasEditor/README.md). A slide is a frame. Its background, content, speaker notes, animations and position in the deck belong to the [document](../canvas/README.md). The selected page, zoom, rulers, grid and presentation controls belong to the pane.

## Editing a deck

[SlidesWorkspace](browser/slidesWorkspace.ts) wires the [page sequence](browser/slidesPages.ts), layout picker, [tools](browser/slidesTools.ts) and [view](browser/slidesView.ts). `CanvasEditorWidget.usePageView` scopes rendering, selection and insertion to the current frame. The workspace commits reordering and speaker notes through document history.

[Slide actions](browser/slidesActions.ts) dispatch content commands to the originating workspace and view commands to that pane. **View**, **Add slide** and **Present** appear in the [editor toolbar](../artifact/TOOLBARS.md). The bottom tools insert content. Image placeholders, media insertion, image import and the I shortcut share an insertion path. [Slide links](../artifact/LINKS.md#canvas-destinations) can target a stable frame ID or a position relative to the current slide.

## View and navigation

**View → Slide thumbnails** changes the sidebar preference for new editors on the current device and profile. Automatic resizing affects only the current pane. The [view](browser/slidesView.ts) and [styles](browser/media/slidesView.css) keep the page, notes, rulers and tools aligned.

- Without a preference, an editor opening at 1024 px or wider retains its sidebar down to 640 px. A compact editor expands at 1024 px and returns to compact at 1008 px. Below 640 px an editor starts compact even with a saved preference. Opening the sidebar explicitly at that width keeps it visible for that editor.
- **Fit the slide** centers the page in the space left by the sidebar, with 24 px on each side or 48 px in compact mode. Below fit, manual zoom retains its ratio to fit. Above fit, zoom and scroll persist on overflowing axes. Scrolling navigates slides at fit or during presentation and pans after manual zoom.
- [Rulers](browser/slideRulers.ts) follow the slide and indicate selection bounds. Compact navigation reserves extra space for rulers. Selection tools use the visible page area and can move above the selection to avoid notes. The bottom tools stay centered in the available width when the page pans or zooms.
- Notes follow the displayed slide's bottom edge. The field normally matches its width and wraps text at 780 px or sooner. The editor reserves 96 px for notes, reduced to 72 px in short editors. Long notes scroll within that area so reflow does not resize the slide.
- In compact mode the arrows change slides. Hovering over the marks opens a preview after 60 ms. Moving from an arrow requires a 200 ms pause, restarted by vertical movement over 3 px. Leaving starts a 100 ms grace period. Reentry reverses the closing animation. Click or Enter opens immediately. Escape suppresses reopening until the pointer leaves.

## Playback and output

[Presentation](browser/slidesPresentation.ts) supplies navigation and a read-only thumbnail grid to the [shared presentation host](../artifact/browser/artifactPresentation.ts). The [animation model](common/slideAnimation.ts) defines ordered steps for both [playback](browser/slideAnimationPlayback.ts) and [Office conversion](browser/slidesImportExport.ts).

The [animation inspector](browser/slideAnimationInspector.ts) edits one primary effect per object. If an entrance also has a later exit, changing the primary type to Exit keeps the later exit stored but inactive. Switching back to Entrance restores the later exit with its own timing. The `slideExit` tool edit can add, update or remove that separate exit. **Remove animation** and `clearMotion` clear both effects.

A click advances one animation group before the presentation changes pages. Parallel effects share a step. Automatic steps wait for the longest effect in the preceding group. Older keyframes without cues play when the slide opens.

The [cover rule](common/slideCover.ts) supplies previews and Library PNG export. The cover reference follows edits and undo. Reopening an imported [Office](../../../../../extensions/office/README.md) asset looks up its editable deck by asset ID first. This preserves changes made after import and leaves the original in Assets.

| Output                                                                | What it preserves                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PPTX                                                                  | Speaker notes, editable text, simple shapes and images. Presets and motion paths carry click groups, delays, durations and exits. Expanded groups animate together. Complex layers use pictures. Custom easing and clipped scrolling can differ in PowerPoint. |
| PDF                                                                   | One static image per visible slide, without notes                                                                                                                                                                                                              |
| PNG                                                                   | The editor exports the current slide. The Library exports the cover. Both omit notes.                                                                                                                                                                          |
| Shared presentation                                                   | Visible slides and supported links, without notes                                                                                                                                                                                                              |
| [Ash source](../../../../../docs/design/export.md#editable-ash-files) | The editable deck including speaker notes                                                                                                                                                                                                                      |

[View tests](test/browser/slidesView.test.ts) cover layout and navigation. [Animation tests](test/common/slideAnimation.test.ts) cover step ordering. Check narrow and detached panes, reordering, notes and the exported deck when changing page behavior.
