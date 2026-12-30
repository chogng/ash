# Canvas open, path data and visible drawing

## Editor results

The editor now queries the [pane's rstar index](../../crates/canvas/src/scene/mod.rs)
for paint slots. The full tree stays available to commands, picking, history
and export. A query returns visible slots and their ancestors in document
order. The scene reuses its visit marks and clears only the slots it visited.
The root envelope lets a fully visible document skip the traversal and the
slot transfer. Same-order edits replace changed bounds in the existing tree.
Moving a path shares its local Rust hit regions across the patch.

[CanvasBoard](../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasBoard.ts)
keeps a 48 CSS pixel border around the viewport. A small pan or a pan across
a fully cached document uses the CSS camera. Other pans refresh the visible
projection. The [path layers](../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasPathLayers.ts)
group adjacent ordinary paths in their original SVG stacking positions.
They compile numeric cubic controls into local Path2D objects. A pose change
updates the drawing transform. Each layer clears the union of old and new
ink bounds and replays intersecting draws in order under a clip. A view
change that needs a new backing area redraws the visible batches. A geometry
change replaces the affected browser path and Rust contours.

Text remains available outside its frame because font metrics can change.
Images, text, complex strokes, custom fills and partially opaque paths retain
SVG rendering. Effects, layer blend modes, boolean operands and animated
opacity keep the complete SVG tree to preserve dependencies between layers.
Each pane permits at most eight path surfaces, 8,192 pixels per side and
16,777,216 backing pixels in total. Additional runs use SVG. Standalone SVG
export and presentation never depend on editor canvases. No new dependency
or file format is required.

### Paired measurement

The [board benchmark](../../test/benchmarks/canvas/board.mjs) uses the same
500 compound paths, rotated frame, 1280 × 720 viewport and saved v2 bytes as
the exploratory probe below. Run the correctness checks and measurements
from the workspace root.

```sh
node test/benchmarks/canvas/run.mjs --board
node test/benchmarks/canvas/run.mjs --board --timing-only
```

For the **before** run use a clean checkout of `cced6b98b3` with the same
benchmark files copied into `test/benchmarks/canvas`. The runner builds
that checkout's own WASM. It selects the original retained SVG root when
CanvasBoard is absent. The **after** run invokes the production board.
The comparison used timing-only runs in before, after, after, before,
before, after order on Apple M5, macOS and Chromium 149.0.7827.55. Each
fresh browser ran one warmup and nine measured samples per view. Values
are medians of the three run medians in milliseconds.

| View   | Version | Model |  Draw | Layout |   Open | Pan 8 px | Pan 96 px | Drag preview | Commit |  Undo |
| ------ | ------- | ----: | ----: | -----: | -----: | -------: | --------: | -----------: | -----: | ----: |
| Center | Before  | 6.470 | 5.520 |  0.810 | 12.590 |    0.015 |     0.005 |        0.295 |  3.665 | 0.655 |
| Center | After   | 6.200 | 0.595 |  0.070 |  6.950 |    0.015 |     0.115 |        0.100 |  3.485 | 0.495 |
| Fit    | Before  | 5.645 | 5.030 |  0.795 | 11.800 |    0.015 |     0.005 |        0.260 |  3.610 | 0.680 |
| Fit    | After   | 5.520 | 2.175 |  0.070 |  7.810 |    0.010 |     0.005 |        0.105 |  3.470 | 0.510 |

Open includes parsing, model replacement, the pane index, drawing commands,
DOM attachment and a synchronous SVG bounds read. Each total is measured
directly. Timers exclude disk access, module startup, the rest of the editor,
asynchronous rasterization and presentation. Drag preview includes the
gesture and one moved child in a live frame. Commit and undo include scene
updates, rendering and serialized output. Undo must restore exact input bytes.

- Center intersects 32 paths before overscan. Open time fell 44.8%. At fit
  all 500 paths remain visible and open time fell 33.8%. Most of the savings
  came from drawing and layout. Model readiness still accounts for most of
  the remaining latency.
- Drag preview fell 66.1% at center and 59.6% at fit. Instrumentation outside
  the timed samples counted 500 builds and fills on the first fit draw, zero
  on both pans and one fill with zero new paths on the single-layer drag.
- The 96 px center pan crossed the cached border. Preparing the next visible
  area added 0.110 ms over moving the already mounted SVG. The fit pan kept
  the entire drawing cached. Differences around 0.005 ms approach timer
  resolution.
- Release WASM grew from 602,607 to 605,263 bytes (+0.44%). Gzip level 9
  grew from 233,815 to 234,965 bytes (+0.49%).

The untimed Playwright check compares actual Chromium screenshots after
open, pan, preview, commit and undo against full SVG. The largest mean
absolute channel difference per pixel was 0.0304 at center and 0.0710 at
fit on a 0–255 scale. A mixed scene with nested rotation, scaling, clipping,
translucent fill, dashed open strokes, overlapping siblings and an inside
stroke measured 0.2431. No pixel differed by more than 128 on any RGB
channel. Antialiasing differs slightly. The check also verifies offscreen
picking and all 500 paths in the exported SVG.

## Original investigation

The following experiments predate the editor changes. They isolate the old
renderer and model costs, including alternatives that remain experimental.

The previous [engine comparison](../../crates/canvas/README.md#saved-roots-and-sparse-path-edits)
ended at model and scene readiness. It missed how much work both engines
hand back to the host. The [widget](../../src/ash/sessions/contrib/canvasEditor/browser/widget/canvasEditorWidget.ts)
chooses the document or page. Its scene builds a spatial index for picking.
The original [view](../../src/ash/sessions/contrib/canvasEditor/browser/widget/canvasEditorView.ts)
passed every root to the [SVG renderer](../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasSvgRenderer.ts).
On first mount it descended through each frame and converted numeric Bézier
controls into SVG path text. The browser consumes that text again. Making
only the writer faster leaves this work untouched.

### A matched browser experiment

Run from the repo root with the [P0 revision](../../test/benchmarks/canvas/baseline.mjs)
available locally. The [probe](../../test/benchmarks/canvas/open.mjs)
uses the same 500-path [fixture](../../test/benchmarks/canvas/workloads.mjs)
as the engine benchmark. Both models use the current renderer to isolate
model and draw costs. The pinned P0 revision supplies only the old engine.

```sh
node test/benchmarks/canvas/run.mjs --pipeline --baseline
node test/benchmarks/canvas/run.mjs --pipeline --baseline --fit
```

Apple M5, macOS, Chromium 149.0.7827.55. One warmup plus nine samples per
scenario, reversing the order between samples. Three fresh browser runs
per view in center, fit, fit, center, center, fit order. Cells are medians
of run medians in ms. A separate correctness pass compares all RGBA bytes
of the rasterized SVG against the full render at three pan positions in
each view. Every timed iteration also checks the complete saved manifest.

The 1280 × 720 view is centered on a rotated frame. Center uses scale 1.
Fit deliberately puts all 500 paths on screen, even below a normal editor
zoom limit. Read includes model construction and parsing. Model includes
read, replacement, entry lookup and the Rust picking scene where applicable.
SVG includes selection of visible leaves and DOM creation. Layout includes
attachment and a synchronous SVG bounds read. Total is measured directly,
so individual medians need not sum. The test excludes file I/O, cold module
startup, the working copy's saved-state checks, the rest of the desktop,
rasterization and presentation. These timings end before first paint.

| View   | Input and draw policy | Paths |  Read | Model |   SVG | Layout |  Total |
| ------ | --------------------- | ----: | ----: | ----: | ----: | -----: | -----: |
| center | P0 TS                 |   500 | 5.805 | 6.270 | 5.320 |  0.970 | 12.925 |
| center | v2                    |   500 | 3.670 | 5.725 | 5.685 |  0.940 | 12.425 |
| center | P0 TS viewport        |    32 | 5.685 | 6.090 | 0.430 |  0.140 |  6.695 |
| center | v2 viewport           |    32 | 3.675 | 5.835 | 0.445 |  0.155 |  6.475 |
| center | compact               |   500 | 1.965 | 4.085 | 5.350 |  0.925 | 10.630 |
| center | compact viewport      |    32 | 1.910 | 3.960 | 0.430 |  0.130 |  4.565 |
| center | warm projection       |   500 | 0.050 | 2.010 | 4.275 |  0.960 |  7.290 |
| fit    | P0 TS                 |   500 | 6.820 | 7.295 | 5.165 |  0.880 | 13.735 |
| fit    | v2                    |   500 | 3.640 | 5.695 | 5.280 |  0.925 | 12.570 |
| fit    | P0 TS viewport        |   500 | 5.645 | 6.380 | 5.175 |  0.930 | 13.415 |
| fit    | v2 viewport           |   500 | 3.715 | 5.895 | 5.160 |  0.895 | 13.030 |
| fit    | compact               |   500 | 1.955 | 3.990 | 5.030 |  0.875 | 10.210 |
| fit    | compact viewport      |   500 | 1.925 | 4.085 | 4.975 |  0.895 | 10.290 |
| fit    | warm projection       |   500 | 0.055 | 2.060 | 4.100 |  0.880 |  7.210 |

- At scale 1 the current model saves 0.545 ms compared with P0. Total time
  improves by 0.500 ms (3.9%). Filtering only the draw list reduces the
  current total by 47.9%. P0 benefits as well. The fixture-specific scan
  retains 32 of 500 leaves. The scene and serialized document stay complete.
- At fit the filter retains all 500. The measured total increases from
  12.570 to 13.030 ms. Use a cheap bypass when most of the scene is visible.
  The experiment only covers inset, closed paths under a single quarter-turn
  frame. A general implementation needs conservative paint bounds.
- Compact keeps the v2 metadata as JSON and the controls in a resident
  Float64Array. It rebuilds ordinary nodes, validates the input and opens
  the real store. The 1,878,702-byte fixture becomes 156,169 bytes of header
  and 384,000 bytes of controls. The cached model opens in 4.085 ms at scale 1.
  Converting from v2 first costs 2.410 ms in that run group, more than the
  1.640 ms of model time saved. These numbers assume a cache hit with no disk
  read or revision check. No cache was added to the product.
- Warm projection starts with a previously validated immutable document. It
  still opens a new model and scene. It is an optimistic reuse case. A second
  pane in Ash already shares its working copy and should keep doing so.

### Fully visible curves

A separate command-construction probe uses the same 500 pre-resolved paths.
It builds SVG text with the production formatter, parses it with Path2D,
and independently calls moveTo, bezierCurveTo and closePath using numbers.
In the fit runs these steps took 2.025, 0.820 and 0.410 ms respectively.
At scale 1 they took 2.095, 0.865 and 0.410 ms. The two Path2D versions
produced identical alpha masks in both views. These are separate microbenchmarks.
Path2D parsing is a proxy for path text consumption. Do not subtract it
from SVG time or infer a complete Canvas2D frame rate. A backend trial must
also include paint, retained updates, clipping, zoom, text, effects and input.

## Crates.io probes

A separate, temporary Rust WASM crate measured only the fixture's 8,000
canonical anchors, in the same order including subpaths. Input was a compact
JSON array of anchors or a prebuilt binary payload. Output was a new JS
Float64Array. Every iteration compared all 48,000 values with Object.is.
Rust 1.99.1, wasm-bindgen 0.2.126, SIMD128, fat LTO, level 2, serde_json
at size optimization. Three batches of nine samples after three warmups
per batch. Each row includes transport into WASM and back where applicable.
The JS rows run entirely in JS. Encoding, validation of the Ash schema,
metadata, hit testing, drawing and persistence are excluded.

| Input and operation                                                                                      | Input bytes | Median ms |
| -------------------------------------------------------------------------------------------------------- | ----------: | --------: |
| JS string, JSON.parse and pack                                                                           |      746385 |     1.400 |
| JS UTF-8, TextDecoder, JSON.parse and pack                                                               |      746385 |     1.475 |
| Typed [serde_json](https://docs.rs/serde_json/1.0.157/serde_json/) 1.0.157 from bytes                    |      746385 |     1.600 |
| Typed [simd-json](https://docs.rs/simd-json/0.19.0/simd_json/) 0.19.0 from bytes                         |      746385 |     1.130 |
| JSON.parse plus [serde-wasm-bindgen](https://docs.rs/serde-wasm-bindgen/0.6.5/serde_wasm_bindgen/) 0.6.5 |      746385 |     4.185 |
| [postcard](https://docs.rs/postcard/1.1.3/postcard/fn.from_bytes.html) 1.1.3                             |      384002 |     0.040 |
| Checked [rkyv](https://docs.rs/rkyv/0.8.18/rkyv/fn.access.html) 0.8.18                                   |      384008 |     0.030 |
| Aligned [bytemuck](https://docs.rs/bytemuck/1.25.2/bytemuck/fn.try_cast_slice.html) 1.25.2 cast and copy |      384000 |     0.025 |

The SIMD result justifies a trial if the input already arrives as UTF-8
and a Rust reader can consume it directly. The [parser](https://docs.rs/simd-json/latest/simd_json/serde/fn.from_slice.html)
takes mutable bytes. Re-encoding a JS string and rebuilding a JS graph
would add more work. The binary results show how cheap resident coordinates
can be. None of these numbers represent a full document load. The cast
requires compatible alignment, size and byte order. It does not validate
ownership, offsets or finite coordinates.

## What other editors and libraries contribute

- [Canvist's walker](https://github.com/canvist/canvist/blob/v0.3.1/crates/canvist_paint/src/walk.rs)
  selects a spatial query for large, zoomed-in pages. Version 0.3.1 uses
  at least 256 direct children and less than half of the page extent
  visible. A single frame with 500 descendants shows why Ash needs to
  consider subtrees as well. [Canvist's scene reader](https://github.com/canvist/canvist/blob/v0.3.1/crates/canvist_scene/src/json.rs)
  expects its own schema. The [existing integration study](canvist.md)
  covers the differences in IDs, history and gesture cancellation.
- Ash already uses [rstar](https://docs.rs/rstar/latest/rstar/struct.RTree.html#method.locate_in_envelope_intersecting)
  in the [Rust scene](../../crates/canvas/src/scene/mod.rs). The original linear scan
  predicted the value of culling. The paired editor benchmark above includes
  the R-tree query and ancestor reconstruction.
- [kurbo](https://docs.rs/kurbo/latest/kurbo/struct.BezPath.html) and
  [Vello](https://docs.rs/vello/latest/vello/struct.Scene.html) are useful
  for a Rust drawing backend. The editor keeps its current overlay and
  uses browser Path2D. A Rust GPU backend remains unmeasured.
- [Grida's file design](https://github.com/gridaco/grida/issues/378) uses
  a FlatBuffers document in a package. Consider [FlatBuffers](https://docs.rs/flatbuffers/latest/flatbuffers/fn.root.html)
  for a versioned cross-language schema. For an internal geometry cache,
  compare a versioned typed buffer with checked rkyv or postcard. Key it
  by the exact manifest revision and codec version. Reject stale, truncated
  or inconsistent records and reopen the canonical v2 file on a miss.
  Measure rebuild time and resident memory before adopting it.

A separate Electron trace would be needed to measure open-to-present time,
main-thread CPU and p50/p95 pan and drag frame times at different visible
fractions.
