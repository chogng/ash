# Shared canvas rendering

Motion uses `ash-canvas-render` for the player, thumbnails and exported frames.
The browser loads the WebAssembly binding on demand. The native
[Media Processing extension](../../extensions/media-processing/README.md)
links the same crate. Neither target needs the editor, a timeline UI or a codec
inside the renderer.

## Rendering a shot

1. The [snapshot adapter](../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasScene.ts)
   resolves vector networks, arrowheads and stroke contours in local coordinates.
   It projects visible artwork without editor metadata or asset URLs.
2. [Scene](src/scene.rs) compiles the layer tree, motion tracks and optional
   caption once. [Artwork](src/artwork.rs), [paint](src/paint.rs) and
   [effects](src/effects.rs) prepare paths, fills, drop shadows and uniform
   layer blur. The SVG parser cannot open files or external images.
3. Create one [Renderer](src/renderer.rs) per scene and output size. Supply
   source time in milliseconds and premultiplied RGBA pixmaps in each `Frame`.
   A video frame keyed by layer ID takes precedence over a still keyed by
   asset version. The host selects the shot and decodes the media.
4. The renderer samples tracks with `ash_canvas::motion`, fits the root to the
   output and composites the layers. Native callers read the retained target.
   The [WASM binding](src/wasm.rs) accepts straight RGBA and returns a packed
   view of changed pixels. The [browser surface](../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasRenderer.ts)
   presents that view before the next WASM call and frees the surface on disposal.

The renderer caches the layers below the first animated or media layer. For a
seek it restores the previous foreground from that backdrop and reports the
union of old and new bounds. An unchanged sample without media needs no upload.
Clipping and opacity apply to the combined children of a group. Temporary
surfaces cover their transformed ink, including overflow, and reuse
[scratch storage](src/cache.rs) across frames.

## Fidelity

[Text](src/text.rs) resolves UTF-16 style runs and wraps at word or grapheme
boundaries. Both targets use the same [bundled fonts](src/fonts.rs), including
Ash Sans, Ash Sans SC, Ash Serif and Ash Mono. System fonts are excluded.
Glyphs outside the bundled coverage may be missing. Angular and diamond
gradients use a radial approximation. Inner shadows, background blur and
effects on groups or images are unsupported. Media decoders and lossy codecs
can introduce pixel differences even with identical drawing commands.

## Verification

Run `just verify ash-canvas-render` for [pixel tests](src/tests.rs). To measure
the WebAssembly renderer, run these commands at the repository root.

```sh
pnpm test:unit src/ash/sessions/contrib/motion/test/browser/motion.test.ts
node test/benchmarks/canvas/motion.mjs
```

The benchmark samples 12 frames per shot of the 15-second Explainer at three
sizes. It includes first paint and RGBA packing. It excludes module loading,
scene compilation, browser presentation, media decoding and encoding.
