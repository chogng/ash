# Native canvas rendering

`ash-canvas-render` compiles a canvas snapshot into a reusable scene. It
accepts local geometry, style, resolved cubic paths, keyframes and decoded
pixel buffers. The caller owns the clock, video decoder and output format.

- [Scene](src/lib.rs) samples transforms with `ash_canvas::motion`, fits the
  root to the target, applies nested coordinate systems, clip masks and
  opacity, and composites cropped images with tiny-skia. Each image uses a
  supplied video frame keyed by layer ID or a still keyed by asset version.
- [Artwork](src/artwork.rs) prepares vector paths, solid and gradient fills,
  drop shadows and uniform layer blur with resvg. The SVG parser cannot open
  files or external images.
- [Text](src/text.rs) resolves UTF-16 style runs with the shared canvas model,
  measures local fonts and wraps text at word or grapheme boundaries. System
  font fallback and line breaks can differ from browser layout. Angular and
  diamond gradients currently use a radial approximation. Inner shadows,
  background blur and effects on groups or images are not reproduced.
- [Tests](src/tests.rs) verify pixels at different source times. Run
  `just verify ash-canvas-render` to check the crate.

The [Media Processing extension](../../extensions/media-processing/README.md)
is the first consumer. Other canvas contributions can supply their own
snapshots and targets without importing Motion, the extension SDK or FFmpeg.
