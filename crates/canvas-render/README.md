# Shared canvas rendering

Design, Slides and Whiteboard use `ash-canvas-render` for editing and still images.
Motion uses the same renderer for the player, thumbnails and exported frames.
The browser loads the WebAssembly binding on demand. The native
[Media Processing extension](../../extensions/media-processing/README.md)
links the same crate. Neither target needs the editor, a timeline UI or a codec
inside the renderer.

## Editing a board

Each [editor pane](../../src/ash/sessions/contrib/canvas/browser/rendering/live/canvasLiveView.ts)
owns a bitmap and a retained [editor tree](src/renderer/editor.rs).
Ordinary artwork stays transparent above the editor grid. For blend modes
and background blur the renderer composites against the page color. The
opaque page supplies that color under layer bounds and effect halos, leaving
the grid visible elsewhere. For translucent pages the viewport omits its
own color so the bitmap applies the page alpha once.

The geometry engine supplies visible siblings in paint order for both the
interaction targets and the renderer. Effects that depend on offscreen
artwork use the complete scene. A patch addresses siblings by their previous
index. Moving a layer sends its new position and angle, preserving its paths,
shaped text and decoded images. Deletion and movement invalidate the old ink
as well as the new ink. The renderer repaints overlapping layers into that
rectangle. Unchanged siblings at consecutive slots share a range in the
patch. Background blur expands the rectangle to include intersecting
filters and their inputs. Camera or page color changes and long chains of
dependent filters can require a full redraw.

For one position or rotation change in a stable view, `Editor::place`
accepts a path of visible sibling slots and three coordinates. Each slot
is relative to the retained parent. The browser checks that order, sibling
counts, artwork and the backdrop are unchanged at every level. Rust updates
the pose in place and repaints the old and new ink with the same filter
rules as `Editor::update`. Structural edits, camera changes and multiple
placements use the general patch. The document and renderer still run in
separate WASM instances.

The viewport includes a 48 CSS pixel border for small pans. Device scale and
zoom determine the resolution, capped at 8192 pixels on either axis and
approximately 16 megapixels. Selection handles, layout guides, unfinished
strokes and the active text input stay in the DOM. The active input replaces
the matching glyphs until editing ends. SVG also provides the initial view
while WASM or images load, a fallback on errors, and individual targets for
Slides animation previews. On dense boards the scene handles hit testing
for plain vectors without a per-shape SVG copy. Each pane runs up to four
image decodes at a time. A failed media decode gets two retries. Changing
sources or disposing the pane cancels pending work. Completions request
the current view so a late decode cannot restore the previous page.

Export starts from a document snapshot. Each workspace chooses its formats
and scope. Camera position, transient edits and selection overlays never
become part of the output.

## Rendering a still

The [snapshot adapter](../../src/ash/sessions/contrib/canvas/browser/rendering/canvasScene.ts)
wraps visible roots in a pass-through group the size of the requested window.
It translates those roots by the window origin and preserves child coordinates.
This keeps negative positions, rotation, overflow and export margins in the
same coordinate system as SVG. A still omits motion tracks and uses each
layer's authored pose and pinned poster.

The [raster host](../../src/ash/sessions/contrib/canvas/browser/rendering/still/canvasRaster.ts)
draws one sample in WASM and frees the renderer before encoding. Library and
share covers fit within 640 × 360. PNG snapshots and PDF page images use two
pixels per design unit up to 8192 pixels on either axis and 32 megapixels.
PowerPoint keeps editable layers and uses transparent snapshots for artwork
that needs flattening.

[Read-only views](../../src/ash/sessions/contrib/canvas/browser/rendering/still/canvasStillView.ts)
retain the bitmap in the presentation viewport. Closing a view or reusing a
thumbnail cancels its pending render. Interactive links, animation cues,
scroll regions and playable media still need individual DOM targets.
Editing, SVG export and public HTML keep their vector and text structure.

## Rendering a shot

1. The [snapshot adapter](../../src/ash/sessions/contrib/canvas/browser/rendering/canvasScene.ts)
   resolves vector networks, arrowheads and stroke contours in local coordinates.
   It projects visible artwork without editor metadata or asset URLs.
2. [Scene](src/scene.rs) compiles the layer tree, motion tracks and optional
   caption once. [Artwork](src/artwork.rs) prepares paths, text and coverage
   masks. The SVG parser cannot open files or external images.
3. Create one [Renderer](src/renderer.rs) per scene and output size. Supply
   source time in milliseconds and premultiplied RGBA pixmaps in each `Frame`.
   A video frame keyed by layer ID takes precedence over a still keyed by
   asset version. The host selects the shot and decodes the media.
4. The renderer samples tracks with `ash_canvas::motion`, fits the root to the
   output and composites the layers. Native callers read the retained target.
   The [WASM binding](src/wasm.rs) accepts straight RGBA and returns a packed
   view of changed pixels. The [browser surface](../../src/ash/sessions/contrib/canvas/browser/rendering/canvasRenderer.ts)
   presents that view before the next WASM call and frees the surface on disposal.

The renderer caches the static layers below moving artwork and media. A
background blur that needs the original artwork can shorten that prefix.
On seek the renderer restores the previous foreground and reports the
union of old and new bounds. An unchanged sample without media needs no upload.
Clipping and opacity apply to the combined children of a group. Temporary
surfaces cover their transformed ink, including overflow, and reuse
[scratch storage](src/cache.rs) across frames.

## Fidelity

[Vector preparation](src/vector/mod.rs) accepts authored control points for
complex live paths and native document export. It resolves network faces,
holes, rounded corners, variable widths, stroke alignment and endpoint tips.
Position changes reuse the compiled layer. The still and Motion adapters
can also supply the earlier array of prepared paths. The live benchmark
compares these independent inputs pixel for pixel.

[Paint](src/paint.rs) samples linear, radial, angular and diamond gradients
in layer coordinates. The three handles define the origin and both axes.
Stops interpolate in premultiplied sRGB. Coincident stops form hard edges.
Fills composite back to front with individual opacity and blend modes.
An empty fill stack leaves the path stroke intact.

[Effects](src/effects.rs) operate on the clipped artwork of a shape, frame,
group or decoded image. Background blur samples the artwork behind the layer
without earlier background blurs. Drop shadows precede the fill. Inner
shadows follow it, with path strokes last. [Layer blur](src/blur.rs) applies
to the result before layer opacity and blending. Progressive blur interpolates
adjacent samples along the local axis. Output bounds include the effect halo
so a seek also clears pixels outside the previous shape.

[Text](src/text.rs) resolves UTF-16 runs, measures line metrics using the
shaped fonts and wraps at word or grapheme boundaries. Paragraph styles
control list markers, indentation, alignment and spacing. Clamped lines
reserve space for an ellipsis. Link text retains its decoration without
exposing the URL to native jobs.

Both targets use the same [bundled fonts](src/fonts.rs). The WebAssembly
measurement API returns dimensions and the original UTF-16 start and
height of each line. Auto-layout and bitmap bounds use those dimensions.
Editable text and fixed SVG text use soft breaks to preserve selections and
input composition. Responsive HTML and the initial fallback use browser
wrapping. The browser can still draw different glyphs during editing.
Glyphs outside the bundled coverage may be missing. The renderer synthesizes
italics and missing small capitals. It supports kerning and weight overrides
but does not implement arbitrary OpenType features or variation axes.
Browser text rasterization, blur kernels, antialiasing, media decoding and
lossy codecs can all introduce pixel differences.

Converting text to editable paths uses a separate [outline API](src/outline.rs).
The browser obtains permission for local fonts and measures the same line
breaks as the displayed SVG. Each font handle owns the bytes for one
conversion. Rust shapes the selected face with the requested features and
variation axes, maps clusters to UTF-16 offsets and converts glyph contours
to cubic segments. An unavailable face or missing glyph aborts the edit.
This operation does not install fonts in the shared rasterizer.

## Verification

Run `just verify ash-canvas-render` for [pixel tests](src/tests.rs). To measure
the WebAssembly renderer, run these commands at the repository root.

```sh
pnpm test:unit src/ash/sessions/contrib/motion/test/browser/motion.test.ts
node test/benchmarks/canvas/motion.mjs
node test/benchmarks/canvas/run.mjs --live
node test/benchmarks/canvas/outlines.mjs
```

The live benchmark compares incremental pixels with a still and checks
background blending against decoded PNGs. It also verifies text offsets,
media recovery, picking and animation targets. It reports median and p95
times through DOM layout for dragging, panning and zooming on vector,
path, rich text and nested layout fixtures. Memory is the high-water size of
the renderer's WASM linear memory. It excludes the JavaScript heap, browser
image buffers and compositor memory. Add `--smoke` for a short correctness run.

The motion benchmark samples 12 frames per shot of the 15-second Explainer at three
sizes. It includes first paint and RGBA packing. It excludes module loading,
scene compilation, browser presentation, media decoding and encoding.
