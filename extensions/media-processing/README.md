# Media Processing

[Artifacts](../../docs/design/export.md#motion-exports) owns the MP4, animated GIF and
PNG actions in Properties and on cards. The Motion contribution selects the film,
scene, playhead and referenced media. It retains the working copy, progress UI and
destination. Media Processing has no editor commands or file picker.

## Native stills

The desktop [still service](../../src/ash/platform/media/browser/stillProcessingService.ts)
activates `media.still.v1` for [static canvas exports](../../docs/design/export.md#static-canvas-exports).
The service shares the chunk protocol with Motion. Each capability has a
separate job table. A job belongs to an activation generation and process
incarnation. Its private temporary directory lives under the system temporary
root supplied by the product host. The host also supplies the packaged FFmpeg
executable. Arbitrary paths, document handles and editor state stay out of
the request.

[Still jobs](src/still.rs) accept a resolved drawing in view coordinates with
explicit output dimensions, background and image references. The extension
checks every uploaded digest, resolves the exact set of version IDs, handles
EXIF orientation and draws with the same [native pixel operations](../../crates/canvas-render/src/still.rs)
as a background canvas task. PNG preserves alpha. JPEG composites over white.
For a video poster the request carries a single video digest and target size.
The first frame comes from the bundled decoder. The browser reads duration,
retains the local path for large clips and can extract a poster without the
desktop extension.

The host polls for progress, reads the result in order and releases it even
after cancellation. A still poll waits up to 80 ms for completion without
locking other jobs. Requests after an extension restart cannot resume a
previous upload or consume its output.

## Native desktop export

The [desktop adapter](../../src/ash/sessions/contrib/motion/electron-browser/nativeMotionExportService.ts)
activates `ash.media-processing` through `media.motion.v1`. The App Server checks
product enablement and dispatches requests to the same activation and process
incarnation. A disabled or restarted provider stops the job. The editor never
starts a browser renderer as a fallback.

1. [Snapshot preparation](../../src/ash/sessions/contrib/motion/electron-browser/motionScene.ts)
   adds cut timing and media identities to the same [drawing snapshot](../../src/ash/sessions/contrib/canvas/browser/rendering/canvasScene.ts)
   used by the player. The document stays open for editing and preview.
2. [Job management](src/native.rs) allocates an opaque ID and private temporary
   directory. The client appends the scene and each distinct media payload in
   order. Each request carries at most 256 KiB of binary data before Base64 encoding,
   within the SDK's 512 KiB payload budget. The upload checks offsets, declared
   lengths and SHA-256 identities. The plugin accepts no source or destination paths.
3. [Film rendering](src/render.rs) computes dimensions and the sample clock,
   evaluates cuts with [ash-canvas](../../crates/canvas/src/motion.rs), opens
   sequential video decoders for the active shot, retains only its still images
   and supplies decoded frames to
   [ash-canvas-render](../../crates/canvas-render/README.md). Each shot retains one
   canvas surface. The plugin encodes PNG from its pixels. When a cut or the playhead
   falls beyond the end of a short clip, its last frame remains visible.
4. [FFmpeg](src/ffmpeg.rs) reads composited RGBA frames on a private pipe.
   MP4 uses H.264 with optional stereo AAC at 48 kHz. Trimming, source rate,
   track offsets and mixing follow the timeline independently of preview mute.
   Silent clips leave their place on the timeline. An audio export requires at
   least one readable audio track. GIF uses a per-frame palette. No raw frames
   cross the extension protocol.
5. The client polls progress, reads the encoded file in bounded chunks and
   checks the activation again before the file service publishes its staged
   result. Release aborts work, closes FFmpeg children and removes the temporary
   files. Idle jobs expire if a window disappears. This timeout measures time
   since the last request, independent of film length.

The [build resolver](../../build/lib/executable.py) verifies a
[target-specific archive](../../third_party/ffmpeg/runtime-lock.json) and
packages the executable alongside the native extension. The launcher selects
the serving package's codec even during development reloads. See the
[FFmpeg notices](../../third_party/ffmpeg/NOTICE) for provenance.

## Web export

The [web adapter](../../src/ash/sessions/contrib/motion/browser/webMotionExportService.ts)
loads the [browser renderer](browser/renderer.ts) on demand. It decodes active
stills and seeks the selected video clips, then supplies pixels to the same
[WASM surface](../../src/ash/sessions/contrib/canvas/browser/rendering/canvasRenderer.ts)
as the player. A cut releases the previous surface and decoders. Web Audio and
WebCodecs handle audio and MP4 encoding. The Rust [planner](src/motion.rs) and
[MP4 layout](src/mp4.rs) compile to WebAssembly. The [browser assembler](../../src/ash/platform/media/browser/mp4.ts)
interleaves the header, encoded tracks and sample tables without collecting the
entire movie. Codec support, browser storage and available memory vary by device.

## Verification

Run `just verify ash-canvas-render` and `just verify ash-media-processing`.
Set `ASH_TEST_FFMPEG` to the absolute path of the prepared FFmpeg executable and run
`just test ash-media-processing --test host -- --include-ignored` for native
video and audio decoding checks. The [desktop scenario](../../test/smoke/areas/sessions/sessions-motion-export.spec.ts)
exercises the packaged extension with browser encoders disabled. The
[browser scenarios](../../test/integration/browser/sessionsMotion.integration.spec.ts)
exercise the standalone web implementation.
