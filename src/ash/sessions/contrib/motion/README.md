# Motion

Open **Your library → Ash Motion**, choose **Explainer**, then choose **Video settings → Length → 15s** and **Use template**. The local example is a five-scene bicycle report with fictional data. Edit the second scene’s **18%** in **Tweaks**. The bar, its label and the dot chart in the next scene change in one undo step.

## Creation and editing

- The [editor](browser/motionEditor.ts) opens a finite player. Its [playback toolbar](browser/motionPlaybackToolbar.ts) uses the shared [floating toolbar](../../../base/browser/ui/toolbar/toolbar.design.md#floating-toolbars) above the scene strip. Artwork and keyframe editing fit one scene to the available space. The player owns a pane-local [EditorFooterControl](../../../workbench/browser/parts/editor/editorFooterControl.ts). The [storyboard](browser/motionStrip.ts) uses a horizontal [IndexRail](../../../workbench/contrib/indexRail/browser/indexRail.ts) for scene identity, focus and keyboard navigation. Motion owns duration-based widths, seeking, retiming and drag gestures. The preview fits the remaining space. Playback stays visible while editing actions move into the workbench overflow menu.
- The [starter](browser/motionStarter.ts) offers five editable templates. Selecting one sets the prompt opening and suggested length and sound. A typed suffix and explicit preferences survive template changes. **Use template** builds native canvas layers locally.
- A submitted brief can also create a film through the canvas tool. Music and voiceover choices describe the brief. The starter does not synthesize sound.
- The [draft](browser/motionDraft.ts) and player share a working copy. After the first edit, the draft remembers the film’s document ID. A window reload restores that exact film before the first chat request binds it to a thread. Starting a new Motion project leaves the previous film in the library.
- **Chat** on a scene selects the film’s conversation or unsent draft and inserts the scene name and time at the playhead. With two films open, each keeps its own draft. Selecting a tab alone leaves the conversation in place.
- Drag in the strip to seek, drag the selected right edge to retime, or Shift-drag to move a scene. The scene menu provides keyboard-accessible actions including split, duplicate, reorder, caption, comment, export and **Edit scene**.
- With a scene focused, Left and Right select adjacent scenes. Home and End select the first or last scene. The strip scrolls to reveal the selection.
- During export, the shared [ProgressBar](../../../base/browser/ui/progressbar/progressbar.ts) appears above playback. **Cancel export** stops rendering before the file is written.
- **Present** opens [ArtifactPresentation](../artifact/browser/artifactPresentation.ts) on the mounted player and requests full screen. If the window declines, the presentation continues in the pane. Leaving full screen, pressing Escape or choosing **Exit presentation** pauses at the current position and restores the storyboard. The same playback toolbar retains loop and volume settings.
- With the stage focused, Space toggles playback. Left and Right step one frame. Shift with either arrow changes scenes. Home and End seek to the first and last frames. Escape closes settings or leaves presentation.
- **Style** changes the film palette or aspect ratio. The typeface and custom colors apply to the current scene. Templates use editable layer anchors for the four presets. Other artwork fits inside the selected output. Locked content can prevent a layout change.
- **Edit scene** opens only the selected frame. **Edit keyframes** samples the layers in that frame. **Back to film** restores the player at the same playhead. Design can use the keyframe controls independently.

## Document and tool contract

A film uses the `motion` workspace mode in the version 2 [document format](../canvasEditor/common/model/canvasDocument.ts). Each visible top-level frame with `scene` metadata is one shot in root order. Loose artwork, hidden shots and zero-opacity frames stay off the film strip. [MotionTimeline](common/motion.ts) derives a finite sequence. The cursor, hover preview, loop, presentation and monitor volume belong to each editor view.

A `scene` tool edit targets a root frame in a Motion document. The first edit supplies `duration` in whole milliseconds from 100 through 600000. Later edits can change the name, duration, caption or one-based position. Add child artwork in the frame’s local coordinates. Apply `motion` keyframes to layers with offsets from 0 to 1. The canvas model and its undo history own local edits and tool edits.

For a timed film, `read_bound_artifact` with `object_id` set to null returns a compact [outline](common/motionToolView.ts) in `ash-motion-json` format. It includes scene IDs, timing, captions and editable text IDs. Passing a scene or group ID returns its immediate children. A layer ID returns the layer’s geometry and keyframes. Every read uses a revision of the full canvas, so a change to artwork outside the outline still invalidates previous reads.

`sourceStart` defaults to zero and `sourceDuration` defaults to the shot length. Retiming preserves the source interval. Splitting partitions that interval at the playhead, preserving fractional offsets. The right side resumes the same animation and media. Cloned layers receive new IDs, including references in layout anchors and linked charts. The underlying media versions are shared.

## Preview

The [player](browser/motionRenderer.ts) owns the playhead sample, video elements, monitor volume and drop coordinates. The editor keeps controls and review overlays in the DOM. Changing shots disposes the previous surface and its decoders. A seek during loading updates the time used for the first paint.

The [canvas adapter](../canvasEditor/browser/rendering/canvasScene.ts) resolves each shot once for preview and export. The [browser surface](../canvasEditor/browser/rendering/canvasRenderer.ts) passes decoded pixels to [ash-canvas-render](../../../../../crates/canvas-render/README.md) and presents only the changed rectangle. The stage caps its long edge at 1920 pixels. The strip, template previews and library covers use caps of 160, 480 and 640 pixels respectively. Thumbnails use persisted video posters.

## Output

[Export](browser/motionExport.ts) selects the shots, playhead and media versions for Artifacts actions in Properties and on cards. The [service contract](common/motionRender.ts) separates editing and preview from offline rendering.

- [Desktop](electron-browser/nativeMotionExportService.ts) delegates MP4, GIF and Motion PNG to [Media Processing](../../../../../extensions/media-processing/README.md). The plugin samples the timeline, draws through [ash-canvas-render](../../../../../crates/canvas-render/README.md) and runs the packaged FFmpeg executable. The editor sends the selected snapshot and media and streams back the finished file.
- [Web](browser/webMotionExportService.ts) reuses the preview surface implementation with an independent clock and output size. Each shot keeps its compiled scene across frames.

The working copy checks the source and cancellation through the final streamed write. See [Motion exports](../../../../../docs/design/export.md#motion-exports) for the available formats and resource constraints.

| Format | Behavior                                                                                                                                                                                                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MP4    | 30 fps H.264 through desktop FFmpeg or WebCodecs on the web, up to 1920 × 1080 pixels or the equivalent portrait size. Visible imported videos offer separate exports with original audio or without audio. Sound export requires AAC encoding and a readable audio stream. It follows cuts and speed changes, independent of preview mute. |
| GIF    | Animated at 12 fps with a maximum edge of 512 pixels.                                                                                                                                                                                                                                                                                       |
| PNG    | Current frame or cover, maximum edge of 4096 pixels.                                                                                                                                                                                                                                                                                        |

[Sharing](../artifact/browser/artifactCatalog.ts) publishes a finite, script-free [SVG sequence](browser/motionSvgRenderer.ts) with CSS animation through the existing Share flow. A still from the opening shot is used for reduced motion. Embedded videos appear as posters. The public preview excludes source video, audio, editor controls, comments and loose artwork.

## Verification

- The [render benchmark](../../../../../crates/canvas-render/README.md#verification) measures 60 Explainer frames per resolution. Browser and desktop export scenarios compare the decoded PNG to the preview pixel by pixel.
- [Timing and model tests](test/browser/motion.test.ts) exercise all templates, saving and reopening, cuts, layout changes, charts, history, workspace identity and tool validation.
- [Desktop adapter tests](test/electron-browser/nativeMotionExportService.test.ts) cover media selection, bounded transfer and cancellation. The [desktop scenario](../../../../../test/smoke/areas/sessions/sessions-motion-export.spec.ts) exports files with browser encoders disabled.
- [Browser scenarios](../../../../../test/integration/browser/sessionsMotion.integration.spec.ts) cover creation, editing, keyboard and pointer input, Chinese, narrow layouts, contrast, media, cancellation and decoding exports. The audio test uses an in-memory test pulse.
