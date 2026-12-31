# Ash Canvas

`ash-canvas` supplies the shared native and WASM transactions for
[Ash CanvasEditor](../../docs/canvas-engine.md#write-path).

## Working copy

- [Store](src/store/mod.rs) owns the live ordered root, version, undo groups
  and redo stack. A [WASM handle](src/wasm/store.rs) attaches the browser's
  immutable read projection to each root. Each prepared write is valid for
  one base in one session. Rejected and unchanged writes retain history.
- [The interpreter](src/store/tools.rs) stages typed tool operations in order
  using host-authorized assets and libraries. The editor and tools share
  [sizing and motion](src/store/properties.rs), [rich text edits](src/store/text.rs)
  and the same Rust prepare and commit methods. The host also handles imports,
  legacy reads, file access and media verification.
- [Edit plans](src/store/file/edit.rs) bind structural operations to the active
  version. The host projects sibling indices into immutable arrays. Rust
  resolves [component inheritance](src/components.rs), [links](src/store/links.rs)
  and [chart dependencies](src/store/charts.rs) before publication.
- [The v2 encoder](src/store/file.rs) stores layers in preorder and streams
  them into the manifest. A sparse write retains ownership and shares unchanged
  layer records and the ID and parent index. A structural edit rebuilds the table. Maintenance rewrites
  validate the affected current and historical roots before modifying any.
- [The Rust scene](../../docs/canvas-engine.md#pane-scene) runs by default in
  Whiteboard, Design, Slides and Motion. Panes share the working copy's
  history. [Package ownership](../../docs/canvas-engine.md#multiple-windows)
  prevents competing windows from publishing separate edit histories.

## Scenes

[Scene](src/scene/mod.rs) owns the pane index, paint order, world transforms
and a versioned drag. Each pane has a [camera and selection](src/scene/view.rs).
[Curves](src/scene/contour.rs), [network faces](src/scene/vector.rs),
[junction edits](src/scene/vector/topology.rs),
[variable strokes](src/scene/stroke.rs), [timeline sampling](src/motion.rs)
and [transitions](src/motion/transition.rs) are available to native and WASM
callers. A topology change rebuilds the index. Patches return
the affected frames, including descendants of transformed ancestors.
[The adapter](../../src/ash/sessions/contrib/canvasEditor/common/engine/wasmCanvasScene.ts)
maps these results back to editor IDs. Standalone geometry queries and
filtered picking use the same Rust implementation.

## Browser packaging

[The build](../../build/browser_wasm.py) runs Binaryen after link-time
optimization. It limits a second round of inlining, minifies the generated
ES modules with esbuild and uses Zopfli from the locked Python environment
to produce gzip assets. The browser starts the fetch while wasm-bindgen
sets up the imports. It streams decompressed bytes to WebAssembly with
the decoded content length.
The Node test loader uses the raw output without a fetch.
The [geometry crate](../canvas-geometry/src/lib.rs) loads
on demand for Boolean operations, outlines, offsets and intersections.
A document with Boolean groups loads it before rendering those groups.
The two modules share no mutable scene or document state.

## Verification

Run from the repository root.

```sh
just verify ash-canvas
just verify ash-canvas-geometry
just rust-warnings ash-canvas --target wasm32-unknown-unknown --features wasm --profile canvas-wasm
just rust-warnings ash-canvas-geometry --target wasm32-unknown-unknown --features wasm --profile canvas-wasm
pnpm test:unit src/ash/sessions/contrib/canvasEditor/test/browser/{canvasTransactions,canvasScene,canvasVectorGeometry}.test.ts src/ash/sessions/test/browser/canvasEditorWidget.test.ts
pnpm build
pnpm smoketest-no-compile test/smoke/areas/sessions/canvas-windows.spec.ts --workers=1
node test/benchmarks/canvas/run.mjs
node test/benchmarks/canvas/run.mjs --gesture
node test/benchmarks/canvas/run.mjs --package
node test/benchmarks/canvas/cold.mjs
```

[Transaction tests](../../src/ash/sessions/contrib/canvasEditor/test/browser/canvasTransactions.test.ts)
replay a rotated-frame gesture and a tool edit from identical bytes.
[Scene tests](../../src/ash/sessions/contrib/canvasEditor/test/browser/canvasScene.test.ts)
compare a patched index with a fresh one. The [desktop tests](../../test/smoke/areas/sessions/canvas-windows.spec.ts)
verify contention, handoff and persistence with distinct renderer processes.

[The Chromium benchmark](../../test/benchmarks/canvas/run.mjs) runs all four
kinds with 1,000 and 10,000 rectangles. It checks byte equality across undo
and tool replay and reports medians over nine runs after warmup. The SVG
probe checks the patched tree against a fresh render and rejects unrelated
mutations. Its timings exclude browser paint, IPC and file I/O. Use `--smoke`
for a single pass with 100 rectangles and ten leaves per Design workload.

## WASM editing and playback comparison

The following comparison uses a snapshot taken immediately before moving
selection planning, layer commands, text and resource validation, interaction
import, region paint selection and contour commands into Rust. The snapshot
includes the earlier layout, motion, history and geometry migration. Both versions ran
on an Apple M5 with Chromium 149.0.7827.55. Each cell shows before → after
in milliseconds. The `run.mjs` and `--gesture` results are medians of three
paired runs of nine measurements, with the middle pair in reverse order.
Open starts with the module loaded. Commit, undo and tool replay include
serialization. The renderer reported zero unrelated mutations.

| Workload                         |            Open | 1,000 drag samples |        Commit |          Undo |   Tool replay |
| -------------------------------- | --------------: | -----------------: | ------------: | ------------: | ------------: |
| Slides, 10,000 rectangles        | 11.035 → 10.885 |      0.035 → 0.030 | 4.735 → 3.000 | 3.990 → 2.315 | 5.000 → 3.255 |
| Design, 10,000 rectangles        | 10.570 → 10.215 |      0.030 → 0.030 | 4.600 → 2.930 | 4.055 → 2.315 | 4.820 → 3.140 |
| Whiteboard, 10,000 rectangles    | 10.220 → 10.155 |      0.025 → 0.025 | 4.685 → 2.970 | 4.035 → 2.345 | 5.030 → 3.300 |
| Motion, 10,000 rectangles        | 10.175 → 10.170 |      0.030 → 0.030 | 4.625 → 3.010 | 4.010 → 2.320 | 4.975 → 3.275 |
| Design, 500 paths                |   5.735 → 5.725 |      0.045 → 0.050 | 5.480 → 5.340 | 0.430 → 0.435 |             — |
| Design, 500 rich text layers     | 25.695 → 25.095 |      0.090 → 0.090 | 1.210 → 1.215 | 0.140 → 0.135 |             — |
| Design, 500 nested layout leaves |   5.415 → 5.590 |      0.055 → 0.055 | 0.840 → 0.825 | 0.110 → 0.110 |             — |

The primitive writer emits the same fixed fields without escaping every
key for each layer. Commits and undo include materializing the saved
document, which benefits from this change. Simple primitives reuse the
Rust layout validator without constructing resource or interaction records.
The nested layout fixture still took 0.175 ms longer to open.

### Continuous movement

The `--gesture` workload measures pressing an object, 120 different pointer
deltas, the immutable tree projection and the scene update for each delta.
It checks the selected slot and final world coordinate. It excludes DOM
rendering, paint and the commit on release.

| Design workload          | Total before (ms) | Total after (ms) |
| ------------------------ | ----------------: | ---------------: |
| 10,000 rectangles        |            19.830 |           19.460 |
| 500 paths                |             1.110 |            1.120 |
| 500 rich text layers     |             1.140 |            1.120 |
| 500 nested layout leaves |             0.605 |            0.610 |

The separate `--package` fixture opens a 500-layer file without media,
renders the board and queries its SVG bounds on each preview. The first
move includes pressing the target. Later previews average eleven moves
per run. Each run also checks commit and undo against the package. The
table shows medians of three paired runs. All editing probes start after
module initialization. The final two package pairs and the cold probe
include the loader change to overlap fetch with import setup.

| Camera         | First open (ms) | First move (ms) | Later preview (ms) |
| -------------- | --------------: | --------------: | -----------------: |
| Original scale |   1.780 → 1.875 |   0.060 → 0.065 |      0.022 → 0.021 |
| Fit to view    |   2.885 → 3.010 |   0.080 → 0.070 |      0.041 → 0.043 |

### Module loading

| Artifact                                  | Before (bytes) | After (bytes) |
| ----------------------------------------- | -------------: | ------------: |
| Core WASM, gzip                           |        412,719 |       409,334 |
| On-demand geometry WASM, gzip             |        116,344 |       109,707 |
| Both WASM assets, gzip                    |        529,063 |       519,041 |
| Core WASM, decoded                        |        975,069 |     1,048,188 |
| Geometry WASM, decoded                    |        278,050 |       279,010 |
| Generated core JavaScript before bundling |        120,521 |        49,302 |

The cold probe uses localhost, no HTTP cache and a fresh Chromium context
for each import. It measures importing the generated JavaScript and
awaiting the default initializer. It excludes document parsing, mounting
and paint. The paired probe rotated the previous build, the new build
and the new raw module through 30 contexts each. Times in milliseconds
were 5.435 → 5.470 at the median and 5.715 → 5.715 at the 90th
percentile. Raw initialization took 4.055 at the median. The small
differences are sensitive to machine load.
Use [cold.mjs](../../test/benchmarks/canvas/cold.mjs) to compare the current
packaged and raw loaders.

### Playback

Separate warmed playback probes compared the previous and current samplers
in Chromium. Eight keys per layer and 240 frame times gave identical
position, rotation and opacity values across 1, 100 and 1,000 layers.
For 1,000 animated layers, sampling fell from 0.061 to 0.032 ms per frame.
For one layer it rose from 0.00012 to 0.00025 ms. A 1,000-layer Smart
Animate pair with repeated names took 0.568 → 0.160 ms per frame after
matching. Transition samples matched across eight transition types, four
directions, five easings and 41 time points. These probes exclude scene
setup, DOM updates and paint. They do not measure cold start or desktop
input-to-paint latency.

## Engine comparison

Run `node test/benchmarks/canvas/run.mjs --baseline` with the P0 commit
`76055a54a0` in the local Git history. The [benchmark adapter](../../test/benchmarks/canvas/baseline.mjs)
bundles that revision's TypeScript model, editor commands, tool interpreter
and picker in memory. The normal benchmark and product build use the
current engine alone.

The original controls give each engine the same grid of rectangles in a frame
rotated by 90 degrees. The harness alternates execution order and checks
picked IDs, preview positions and the exact saved bytes after a gesture,
undo and tool replay. Open includes parsing and materializing the model
and picking index with modules already loaded. Drag samples measure one
target's positions. Projection updates its scene once. Commit, undo and
tool timings include serialization. The tool operation sets one leaf's
position. It excludes host authorization, media, archival and disk writes.
The timings measure individual operations in headless Chromium. Desktop
input-to-paint latency and frame rates require separate measurements.

### Saved roots and sparse path edits

The previous 500-path open (6.400 ms Rust, 6.355 ms TS) stopped at
a ready model and scene. Opening the same file in the working copy
also exported a full v2 manifest to establish a clean state. Every new
revision queried for changes paid for another export, including undo.
The path reader also copied validated records through a general snapshot
pass. Moving a path then sent every anchor back to the writer.

The reader now freezes paths with scalar styles and owned contours as it
validates them. Moves share immutable geometry across history. A disposable
checkpoint pins the saved projection and Rust root. Comparing a changed
layer checks its ordered v2 fields, skipping identical geometry.
[Persistence and save races](../../docs/canvas-engine.md) describe how
pinned saves, replacements and reverting to the original values work.

#### Unchanged engine comparison

Both builds used the same Chromium harness and P0 TS control. The before
build is `2cec392414`. The host was an Apple M5 running macOS with
Chromium 149.0.7827.55. Each value is the median of three run medians
in milliseconds, one warmup and nine measured iterations per run.
The builds alternated with the middle pair reversed. Arrows show Rust
before and after. TS comes from the updated runs. The input hashes at
both sizes matched for all three feature workloads and Whiteboard.
The harness checked the exact edited and restored bytes in every run.
All 12 SVG probes reported 24 mutations and zero unrelated changes.

`node test/benchmarks/canvas/run.mjs --baseline` retains the original
timing boundaries. Commit and undo include exporting the manifest.

| Workload      | Leaves | Engine |            Open |    Drag ×1000 |    Projection |        Commit |          Undo |
| ------------- | -----: | ------ | --------------: | ------------: | ------------: | ------------: | ------------: |
| paths         |    100 | P0 TS  |           1.345 |         0.050 |         0.020 |         1.040 |         0.425 |
| paths         |    100 | Rust   |   1.405 → 1.220 | 0.045 → 0.050 | 0.045 → 0.040 | 0.725 → 0.690 | 0.075 → 0.080 |
| rich text     |    100 | P0 TS  |           6.585 |         0.050 |         0.025 |         0.740 |         0.095 |
| rich text     |    100 | Rust   |   6.380 → 6.130 | 0.050 → 0.045 | 0.025 → 0.020 | 0.190 → 0.175 | 0.030 → 0.030 |
| nested layout |    100 | P0 TS  |           4.250 |         0.050 |         0.040 |         4.630 |         0.080 |
| nested layout |    100 | Rust   |   1.240 → 1.220 | 0.050 → 0.045 | 0.025 → 0.020 | 0.185 → 0.160 | 0.025 → 0.025 |
| paths         |    500 | P0 TS  |           5.885 |         0.045 |         0.110 |         5.045 |         2.235 |
| paths         |    500 | Rust   |   6.610 → 5.610 | 0.045 → 0.040 | 0.065 → 0.055 | 3.475 → 3.445 | 0.475 → 0.440 |
| rich text     |    500 | P0 TS  |          55.925 |         0.080 |         0.110 |        78.055 |         0.460 |
| rich text     |    500 | Rust   | 29.140 → 28.925 | 0.055 → 0.055 | 0.060 → 0.055 | 0.815 → 0.785 | 0.120 → 0.120 |
| nested layout |    500 | P0 TS  |          17.505 |         0.045 |         0.140 |        20.040 |         0.370 |
| nested layout |    500 | Rust   |   4.850 → 4.905 | 0.045 → 0.045 | 0.045 → 0.045 | 0.560 → 0.540 | 0.090 → 0.095 |

| Kind       | Rectangles | TS commit |   Rust commit |            Open |          Undo |          Tool |      Hit ×100 |    Drag ×1000 |    Projection |
| ---------- | ---------: | --------: | ------------: | --------------: | ------------: | ------------: | ------------: | ------------: | ------------: |
| slides     |       1000 |     1.405 | 0.515 → 0.450 |   2.135 → 2.195 | 0.220 → 0.225 | 0.605 → 0.580 | 0.050 → 0.050 | 0.045 → 0.050 | 0.055 → 0.055 |
| design     |       1000 |     1.255 | 0.410 → 0.370 |   1.570 → 1.685 | 0.210 → 0.210 | 0.515 → 0.460 | 0.035 → 0.035 | 0.045 → 0.040 | 0.045 → 0.050 |
| whiteboard |       1000 |     1.265 | 0.480 → 0.435 |   1.700 → 1.660 | 0.210 → 0.215 | 0.545 → 0.500 | 0.035 → 0.035 | 0.040 → 0.045 | 0.080 → 0.075 |
| motion     |       1000 |     1.105 | 0.405 → 0.370 |   1.445 → 1.440 | 0.205 → 0.215 | 0.480 → 0.460 | 0.035 → 0.035 | 0.035 → 0.040 | 0.045 → 0.045 |
| slides     |      10000 |    13.400 | 4.000 → 3.640 | 15.015 → 15.455 | 2.215 → 2.210 | 4.750 → 4.320 | 0.040 → 0.045 | 0.045 → 0.045 | 0.425 → 0.435 |
| design     |      10000 |    13.290 | 3.920 → 3.695 | 13.890 → 13.815 | 2.185 → 2.245 | 4.645 → 4.410 | 0.040 → 0.040 | 0.045 → 0.045 | 0.370 → 0.365 |
| whiteboard |      10000 |    13.265 | 3.950 → 3.655 | 13.945 → 14.000 | 2.145 → 2.255 | 4.615 → 4.370 | 0.040 → 0.040 | 0.040 → 0.040 | 0.340 → 0.325 |
| motion     |      10000 |    13.035 | 3.965 → 3.620 | 14.000 → 13.780 | 2.220 → 2.245 | 4.625 → 4.275 | 0.040 → 0.040 | 0.045 → 0.040 | 0.355 → 0.345 |

Separate probes on 500 paths measured JSON parsing at 2.000 →
2.000 ms and the rest of the reader at 1.975 → 1.345 ms.
Rust replacement took 1.000 → 1.110 ms. The writer received
117,015 bytes of metadata on both opens. The move payload fell from
1,780 to 210 bytes. Applying the move before export took 0.140 →
0.080 ms. The first full export still took 3.275 → 3.275 ms.
A child move also used to submit all ancestor records. Replacing the
container's child IDs in Rust duplicated the entire list. Skipping
unchanged parent fields reduced the Whiteboard edit from 292 to 133
bytes. The 10,000-rectangle edit before export fell from 1.410 to
1.060 ms. All eight rectangle commit times improved. Open times were
mixed. Design at 1,000 rectangles rose from 1.570 to 1.685 ms.

The probes collect independent medians and do not sum to the end-to-end
timings. Shared parsing and the full manifest export limit the speedup.

#### Saved-state comparison

`node test/benchmarks/canvas/run.mjs --baseline --saved` uses the same
feature inputs. It reproduces the working copy's clean check on open,
moves the same leaf, checks for changes, reads the first edited manifest,
then undoes and checks for a clean state. Both previous engines used a
saved string. The updated model uses its checkpoint. The total through
export is timed directly. Media, disk I/O, painting and desktop startup
are outside these measurements. A displayed zero is below the timer's
resolution.

| Workload      | Leaves | Engine |    Open + check |  Edit + check |  First export |  Through export |  Undo + check |
| ------------- | -----: | ------ | --------------: | ------------: | ------------: | --------------: | ------------: |
| paths         |    100 | P0 TS  |           1.930 |         0.580 |         0.000 |           2.585 |         0.450 |
| paths         |    100 | Rust   |   2.415 → 1.595 | 0.175 → 0.060 | 0.000 → 0.665 |   2.585 → 2.330 | 0.075 → 0.005 |
| rich text     |    100 | P0 TS  |           6.500 |         0.665 |         0.000 |           7.165 |         0.100 |
| rich text     |    100 | Rust   |   6.035 → 5.995 | 0.105 → 0.080 | 0.000 → 0.100 |   6.150 → 6.185 | 0.025 → 0.000 |
| nested layout |    100 | P0 TS  |           4.120 |         4.530 |         0.000 |           9.000 |         0.085 |
| nested layout |    100 | Rust   |   1.270 → 1.260 | 0.110 → 0.075 | 0.000 → 0.085 |   1.385 → 1.420 | 0.020 → 0.000 |
| paths         |    500 | P0 TS  |           8.710 |         2.780 |         0.000 |          12.115 |         2.350 |
| paths         |    500 | Rust   |   9.770 → 5.485 | 0.635 → 0.135 | 0.000 → 3.315 |  10.460 → 8.950 | 0.410 → 0.005 |
| rich text     |    500 | P0 TS  |          54.685 |        78.670 |         0.000 |         133.750 |         0.495 |
| rich text     |    500 | Rust   | 28.145 → 28.240 | 0.430 → 0.280 | 0.000 → 0.475 | 28.610 → 28.975 | 0.120 → 0.000 |
| nested layout |    500 | P0 TS  |          17.025 |        18.565 |         0.000 |          35.565 |         0.420 |
| nested layout |    500 | Rust   |   5.130 → 4.850 | 0.245 → 0.145 | 0.000 → 0.380 |   5.385 → 5.365 | 0.085 → 0.000 |

For 500 paths the original open fell by 15.1%.
Including saved-state tracking reduced open time by 43.9%.
Previously the dirty check populated the export cache. The first explicit
read now pays for the encoder. The total through the first edited export
fell by 14.4% and was 26.1% lower than P0 TS.

The two open columns come from independent runs. The smaller difference
between them after the change is within normal run-to-run variation.
For 500 rich text leaves, time through export increased from 28.610 to
28.975 ms. The checkpoint does not remove browser text measurement.

#### Browser size

Keeping the original level 2 across all crates grew the raw module from
606,382 to 609,151 bytes (gzip level 9 from 233,712 to 234,540).
Optimizing only `serde_json` for size in the Canvas WASM profile
brought it to 602,607 bytes (233,815 gzip). This saves 3,775 raw bytes
against the previous build. Compressed output grew by 103 bytes.
The scene and writer remain at level 2. All updated timings above use
the final profile.

### Shared path geometry and rectangle commits

These results compare `7885a2afcf` with the updated engine on macOS,
Apple M5, Chromium 149.0.7827.55. Both builds ran the unchanged
`node test/benchmarks/canvas/run.mjs --baseline` after a smoke pass.
Three pairs ran in alternating order, with the middle pair reversed.
Each cell is the median of three run medians in milliseconds, with one
warmup and nine samples per run. Arrows show Rust before and after.
P0 TS is the control from the updated runs. The [workload definitions](#paths-rich-text-and-nested-layout)
and timing boundaries are unchanged. Separate checks compared hashes of
the feature inputs at both sizes and the two Whiteboard controls. All
matched. The harness verified saved bytes and undo in every run. All
12 SVG probes reported 24 mutations and zero unrelated changes.

| Workload      | Leaves | Engine |            Open |    Drag ×1000 |    Projection |        Commit |          Undo |
| ------------- | -----: | ------ | --------------: | ------------: | ------------: | ------------: | ------------: |
| paths         |    100 | P0 TS  |           1.335 |         0.050 |         0.020 |         1.035 |         0.425 |
| paths         |    100 | Rust   |   3.395 → 1.335 | 0.045 → 0.045 | 0.030 → 0.045 | 0.750 → 0.730 | 0.080 → 0.075 |
| rich text     |    100 | P0 TS  |           6.220 |         0.050 |         0.025 |         0.730 |         0.095 |
| rich text     |    100 | Rust   |   6.050 → 5.900 | 0.045 → 0.045 | 0.025 → 0.020 | 0.185 → 0.170 | 0.030 → 0.025 |
| nested layout |    100 | P0 TS  |           4.195 |         0.050 |         0.035 |         4.735 |         0.080 |
| nested layout |    100 | Rust   |   1.235 → 1.195 | 0.050 → 0.050 | 0.025 → 0.025 | 0.200 → 0.180 | 0.025 → 0.025 |
| paths         |    500 | P0 TS  |           6.355 |         0.045 |         0.115 |         5.100 |         2.225 |
| paths         |    500 | Rust   |  15.905 → 6.400 | 0.045 → 0.045 | 0.060 → 0.060 | 3.650 → 3.460 | 0.430 → 0.445 |
| rich text     |    500 | P0 TS  |          56.260 |         0.080 |         0.110 |        80.005 |         0.450 |
| rich text     |    500 | Rust   | 28.570 → 28.365 | 0.055 → 0.055 | 0.060 → 0.060 | 0.825 → 0.800 | 0.120 → 0.120 |
| nested layout |    500 | P0 TS  |          17.445 |         0.045 |         0.155 |        20.155 |         0.380 |
| nested layout |    500 | Rust   |   4.835 → 4.825 | 0.045 → 0.040 | 0.040 → 0.045 | 0.645 → 0.560 | 0.100 → 0.090 |

At 500 paths, opening fell by 59.8%. The prior 2.62× gap was 2.50× in
this repeat using the same TS control. The updated ratio was 1.007×.
The three updated Rust medians ranged from 6.295 to 6.465 ms, and P0
ranged from 6.140 to 6.665 ms. The difference is smaller than the
run-to-run variation. The first precise hit stayed at 0.115 ms. Rust
undo rose by 0.015 ms at 500 paths, and projection rose by 0.015 ms at
100 paths.

#### Where opening time went

A separate instrumented probe of the 500-path input used seven warmups
and 23 samples. Each phase has its own median. These measurements exclude
model construction and should not be added to reproduce the full run.

| Phase                                          | Before | After |
| ---------------------------------------------- | -----: | ----: |
| Parse and validate the host document           |  4.365 | 4.050 |
| Resolve and pack on the host                   |  2.990 | 0.580 |
| Replace the Rust root, including the WASM call |  5.735 | 1.005 |
| Read world entries                             |  0.090 | 0.065 |
| Build the pane                                 |  2.470 | 0.175 |

P0 builds one host model. Rust also needs an ordered writer and an indexed
scene. The old adapter formatted every anchor and both handles as decimal
JSON for the writer. Rust parsed those numbers into nested maps. The
pane then transferred the controls again in pixels. For this ASCII input,
the writer and pane together received 862,899 and 155,557 bytes of JSON
plus 400,000 bytes of doubles. The new transfer uses 117,015 and 49 bytes
of JSON plus 384,000 bytes of normalized doubles, down 64.7% excluding
the unchanged frames and kinds. The writer uses typed anchors. Each pane
can borrow immutable picking regions while keeping its own spatial index.

The frame tree now retains those regions until its model releases the
frames, even when no pane has opened. Sampling is still lazy. Decorated
vertices, vector networks and noncanonical records keep ordered JSON.
Special stroke outlines and detached scenes still transfer pixel controls.
These timings describe the measured cubic paths with holes.

#### Rectangle controls

| Kind       | Rectangles | TS commit |   Rust commit |            Open |          Undo |          Tool |      Hit ×100 |    Drag ×1000 |    Projection |
| ---------- | ---------: | --------: | ------------: | --------------: | ------------: | ------------: | ------------: | ------------: | ------------: |
| slides     |       1000 |     1.390 | 0.620 → 0.490 |   2.020 → 1.965 | 0.220 → 0.220 | 0.690 → 0.600 | 0.050 → 0.050 | 0.045 → 0.045 | 0.060 → 0.055 |
| design     |       1000 |     1.160 | 0.500 → 0.400 |   1.520 → 1.520 | 0.220 → 0.215 | 0.580 → 0.500 | 0.040 → 0.035 | 0.040 → 0.040 | 0.050 → 0.045 |
| whiteboard |       1000 |     1.180 | 0.535 → 0.475 |   1.535 → 1.670 | 0.215 → 0.210 | 0.610 → 0.540 | 0.035 → 0.035 | 0.045 → 0.045 | 0.055 → 0.075 |
| motion     |       1000 |     1.075 | 0.480 → 0.395 |   1.375 → 1.420 | 0.210 → 0.210 | 0.565 → 0.475 | 0.035 → 0.030 | 0.040 → 0.040 | 0.045 → 0.040 |
| slides     |      10000 |    13.460 | 4.820 → 3.880 | 14.150 → 15.055 | 2.260 → 2.140 | 5.430 → 4.560 | 0.040 → 0.040 | 0.045 → 0.040 | 0.360 → 0.385 |
| design     |      10000 |    13.025 | 5.005 → 3.970 | 13.525 → 13.985 | 2.300 → 2.145 | 5.620 → 4.575 | 0.040 → 0.040 | 0.045 → 0.045 | 0.380 → 0.355 |
| whiteboard |      10000 |    12.945 | 4.910 → 3.960 | 13.700 → 13.905 | 2.255 → 2.170 | 5.705 → 4.615 | 0.040 → 0.040 | 0.040 → 0.040 | 0.365 → 0.365 |
| motion     |      10000 |    12.915 | 4.865 → 3.935 | 13.445 → 13.390 | 2.270 → 2.180 | 5.315 → 4.440 | 0.040 → 0.040 | 0.035 → 0.040 | 0.300 → 0.340 |

All eight commit medians fell by 11.2–21.0%. Open times varied. The
largest absolute increase was 0.905 ms for 10,000 Slides rectangles.
The Whiteboard commit at 10,000 was 4.910 ms before this change, below
the previous 5.420 ms observation. The earlier slowdown was not fully
reproducible.

A Whiteboard probe with six warmups and 25 samples separated the edit
from reading the file. At 10,000 rectangles the edit took 2.340 → 1.435 ms
and the full read took 2.450 → 2.400 ms. An isolated comparison against
`ba529dfeec` measured 2.340 → 2.430 ms for the read when the rich table
cache landed. The cache helps unchanged rich records on subsequent writes.
On the first write it also copies the frame's child list and the writer
still scans every table key. Live keys are validated UUIDs, so the writer
can now emit them directly. Standalone exports retain JSON escaping.
Most of the current improvement came from skipping interaction target
sets for drawings without links and reusing unchanged siblings during
edit resolution. The full file still crosses WASM on each measured write.

#### Browser module attribution

The first three rows rebuild the previous change in two stages, applying
the scene and geometry bindings first, then the store. The last two use
identical updated sources with different Canvas-only optimization levels.
All use one code generation unit, full LTO and the same web binding step.
Section sizes are payload bytes. gzip uses level 9.

| Build                                 |    Code |   Data | Total bytes |    gzip |
| ------------------------------------- | ------: | -----: | ----------: | ------: |
| `ba529dfeec`                          | 538,645 | 64,256 |     606,561 | 232,201 |
| Add curve scene and geometry bindings | 551,181 | 64,896 |     619,801 | 236,105 |
| Add rich table writer (`7885a2afcf`)  | 554,483 | 66,152 |     624,389 | 238,108 |
| Updated sources at level 3            | 554,034 | 65,528 |     623,345 | 238,085 |
| Updated sources at level 2            | 537,000 | 65,612 |     606,382 | 233,712 |

Of the previous 17,828-byte increase, 13,240 bytes came from the curve
scene and 4,588 from the writer in this build order. Isolated changes to
dispatch on the contour token, look up ordered ranges and reuse rotation
terms reduced the module to 621,112 bytes. Replacing tree collections
with sorted slots and contiguous subtree spans brought it to 608,734
bytes before adding the typed path writer and shared regions.

The final module is 18,007 bytes smaller than `7885a2afcf`. Level 2
accounts for 16,963 bytes of that reduction. The raw size is 179 bytes
below `ba529dfeec`, while gzip remains 1,511 bytes above it. A trial
with size-oriented optimization on an intermediate build reduced the
binary further but raised the 10,000-rectangle Whiteboard read from
2.305 to 3.810 ms. The production profile keeps level 2.

### Paths, rich text and nested layout

[The Design workloads](../../test/benchmarks/canvas/workloads.mjs) use a
rotated parent and count leaves, excluding container frames. Run
`node test/benchmarks/canvas/run.mjs --baseline --features` to select them.

- Each path has 12 outer cubic segments, a four-segment hole, even-odd fill
  and a stroke. The phase varies by layer.
- Each text frame wraps a unique two-paragraph label with four styled runs.
  Both models use their own browser text measurer. Both measurement caches
  start empty on each open.
- Each layout card contains three levels of horizontal and vertical
  allocation, nine fill children and one absolutely positioned child.
  The absolute child can move without the flow placing it back.

The benchmark moves one leaf by 12 world pixels. It checks 1,000 varying
preview positions and times one scene update separately. Commit and undo
include reading the full manifest. The harness checks the saved position,
compares the two engines' committed bytes and requires exact restoration
of the input. No initial serialized read primes either model.

The following measurements compare `ba529dfeec` and the updated engine on
macOS, Apple M5, Chromium 149.0.7827.55. Both revisions used the same
extended harness and byte-identical input files. Three pairs ran the
full `--baseline` command with order reversed for the middle pair. Values
in milliseconds are the median of three run medians, each with one warmup
and nine samples. P0 TS is the control from the updated runs.

| Workload      | Leaves | Engine |    Open | Drag ×1000 | Projection | Commit |  Undo |
| ------------- | -----: | ------ | ------: | ---------: | ---------: | -----: | ----: |
| paths         |    100 | P0 TS  |   1.405 |      0.045 |      0.015 |  1.030 | 0.420 |
| paths         |    100 | before |  22.840 |      0.050 |      0.230 |  0.795 | 0.665 |
| paths         |    100 | after  |   3.415 |      0.045 |      0.030 |  0.750 | 0.080 |
| rich text     |    100 | P0 TS  |   6.315 |      0.050 |      0.025 |  0.735 | 0.095 |
| rich text     |    100 | before |   6.500 |      0.050 |      0.020 |  0.315 | 0.095 |
| rich text     |    100 | after  |   5.930 |      0.045 |      0.020 |  0.180 | 0.030 |
| nested layout |    100 | P0 TS  |   4.025 |      0.050 |      0.035 |  4.870 | 0.080 |
| nested layout |    100 | before |   2.230 |      0.045 |      0.025 |  1.475 | 0.080 |
| nested layout |    100 | after  |   1.200 |      0.045 |      0.025 |  0.185 | 0.025 |
| paths         |    500 | P0 TS  |   5.970 |      0.045 |      0.115 |  5.010 | 2.230 |
| paths         |    500 | before | 112.410 |      0.060 |      0.290 |  3.770 | 3.375 |
| paths         |    500 | after  |  15.615 |      0.040 |      0.055 |  3.600 | 0.440 |
| rich text     |    500 | P0 TS  |  55.425 |      0.080 |      0.110 | 79.230 | 0.455 |
| rich text     |    500 | before |  31.535 |      0.060 |      0.045 | 26.860 | 0.470 |
| rich text     |    500 | after  |  29.005 |      0.055 |      0.060 |  0.835 | 0.115 |
| nested layout |    500 | P0 TS  |  17.475 |      0.050 |      0.135 | 20.050 | 0.380 |
| nested layout |    500 | before |  10.020 |      0.055 |      0.040 |  7.025 | 0.370 |
| nested layout |    500 | after  |   4.840 |      0.045 |      0.040 |  0.640 | 0.100 |

#### Bottlenecks and tradeoffs

A separate 500-leaf probe measured seven samples after three warmups.

- **Paths.** Building the pane took 98.945 ms before and 2.535 ms after.
  Passing control points once per contour replaced 9,792,495 bytes of
  sampled JSON with 155,557 bytes of metadata and 400,000 bytes of doubles.
  The index bounds enclose the control hull and stroke tolerance. Exact
  sampling now runs on the first candidate hit. In the main benchmark,
  the first pick on the front path rose from 0.005 to 0.120 ms (P0 TS
  0.070 ms). Repeated Rust picks were below the timer resolution. Opening
  still costs more than P0. The host reader took 5.280 ms and the Rust
  writer took another 5.740 ms to ingest the rich document. P0 builds
  neither a second writer representation nor a pane index.
- **Text.** The browser batches DOM writes before reading metrics.
  Opening still measures 500 distinct labels. Moving one now measures
  one label instead of 500. Repeated full scans previously evicted the
  working set from the 256-entry text cache. A font refresh still reflows
  all history roots.
- **Layout.** The allocation pass reuses unchanged fixed dimensions and
  skips redundant cross-axis resizing. The model retains unrelated resolved
  branches during edits. The single move's writer input fell from 95,239
  to 1,429 bytes.
- **Serialization.** A store can reuse the previous encoding of each
  unchanged rich record at the same table position. This costs up to one
  set of rich record bytes per working copy plus slot metadata. A layer
  identity change forces re-encoding. Undo still returns the full file.

The browser module grew from 606,561 to 624,389 bytes (2.9%). Results
for the original rectangle controls were mixed. Whiteboard commit went
from 0.480 to 0.540 ms at 1,000 rectangles and from 4.880 to 5.420 ms at
10,000. Undo improved across all eight controls. All SVG probes reported
24 mutations and zero unrelated changes. These scenarios measure the
model and pane in Chromium and exclude pointer dispatch, paint and file I/O.

### Undo and browser module size

These earlier measurements compare `08bf19c5c8` with the updated encoder and
browser build on macOS, Apple M5, Chromium 149.0.7827.55. Three pairs ran
the unchanged `--baseline` command, reversing order in the middle pair.
Each result is the median of three run medians in milliseconds, with one
warmup and nine samples per run. Arrows show Rust/WASM before and after.
TS undo uses the P0 control from the three updated runs.

| Kind       | Rectangles | TS undo |          Undo |        Commit |          Tool |            Open |      Hit ×100 |    Drag ×1000 |    Projection |
| ---------- | ---------: | ------: | ------------: | ------------: | ------------: | --------------: | ------------: | ------------: | ------------: |
| slides     |       1000 |   0.280 | 0.330 → 0.230 | 0.740 → 0.620 | 0.850 → 0.735 |   1.995 → 2.035 | 0.050 → 0.050 | 0.050 → 0.045 | 0.065 → 0.065 |
| design     |       1000 |   0.265 | 0.330 → 0.235 | 0.595 → 0.495 | 0.690 → 0.590 |   1.485 → 1.510 | 0.035 → 0.035 | 0.045 → 0.040 | 0.050 → 0.050 |
| whiteboard |       1000 |   0.270 | 0.330 → 0.230 | 0.630 → 0.520 | 0.700 → 0.610 |   1.490 → 1.515 | 0.040 → 0.040 | 0.045 → 0.045 | 0.055 → 0.055 |
| motion     |       1000 |   0.265 | 0.325 → 0.230 | 0.595 → 0.485 | 0.685 → 0.590 |   1.390 → 1.380 | 0.040 → 0.035 | 0.040 → 0.040 | 0.040 → 0.045 |
| slides     |      10000 |   3.575 | 3.470 → 2.330 | 6.050 → 4.915 | 6.840 → 5.670 | 14.550 → 14.370 | 0.045 → 0.040 | 0.045 → 0.045 | 0.445 → 0.420 |
| design     |      10000 |   3.560 | 3.440 → 2.410 | 6.160 → 4.830 | 6.835 → 5.745 | 14.105 → 13.875 | 0.045 → 0.040 | 0.040 → 0.045 | 0.415 → 0.335 |
| whiteboard |      10000 |   3.585 | 3.405 → 2.415 | 6.075 → 4.935 | 6.850 → 5.715 | 14.320 → 14.180 | 0.045 → 0.040 | 0.045 → 0.040 | 0.335 → 0.335 |
| motion     |      10000 |   3.520 | 3.425 → 2.425 | 6.005 → 4.955 | 6.755 → 5.595 | 13.470 → 13.760 | 0.045 → 0.040 | 0.035 → 0.045 | 0.355 → 0.325 |

Undo fell by 28.8–30.3% at 1,000 rectangles and 29.1–32.9% at 10,000.
Open changed by up to 2.2% in either direction. Motion at 10,000 rectangles
took 0.010 ms more for 1,000 drag samples. The SVG probe recorded 24
mutations and zero unrelated changes in every run. These timings cover
plain rectangles in one rotated frame.

#### Cost of reading a restored document

Both engines restore a snapshot. The timed operation then reads the entire
v2 file. P0 uses `JSON.stringify`. Rust writes UTF-8 and the browser decodes
it. A separate Design probe measured the first read after undo with six
warmups and 29 samples. At 1,000 rectangles (286,648 bytes), switching
history and notifying the model took at most 0.005 ms at the median.
Decoding took 0.025 ms in both builds. The rest of the read, including
encoding and binding overhead, fell from 0.300 to 0.205 ms.

The [formatter](src/store/codec.rs) writes the separator, newline and
indentation together. Previously each tab required a separate write.
Floating-point values now go directly from the JavaScript-compatible
number formatter to the output. This removes the extra JSON parse per
decimal and the recursive serialization adapter. The integer rectangle
fixture mainly exercises indentation. No serialized history cache is needed.

#### Browser build

The previous geometry change added 44,551 bytes (5.4%). The code section
grew by 33,038 bytes, including new frame handling, sparse property
deserialization and typed layer serialization. The name section grew by
10,743 bytes and data by 704 bytes. Section sizes below include payloads
only. The file totals include section headers and all other sections.
The gzip column uses Python 3.12 with compression level 9.

| Build                        |    Code |   Names | Total bytes | gzip -9 |
| ---------------------------- | ------: | ------: | ----------: | ------: |
| Before shared geometry       | 587,773 | 165,432 |     823,607 | 258,986 |
| Shared geometry              | 620,811 | 176,175 |     868,158 | 270,795 |
| Canvas build profile         | 555,503 | 128,561 |     752,335 | 252,782 |
| LTO and updated writer       | 538,645 | 123,805 |     730,370 | 246,596 |
| Browser module without names | 538,645 |       0 |     606,561 | 232,201 |

The earlier Canvas-only profile used one code generation unit and full
link-time optimization at release speed. A separate `opt-level = "z"`
trial reduced code to 435,192 bytes but raised Design undo to 0.780 ms
at 1,000 rectangles. The [binding step](../../build/browser_wasm.py)
omits debug names from the web module. For profiling, run `wasm-bindgen`
with `--target web` on the symbolized Cargo output at
`.build/cargo/wasm32-unknown-unknown/canvas-wasm/ash_canvas.wasm` in a
separate output directory.

### Earlier open and drag measurements

The table compares Rust/WASM before (`2f32722a99`) and after the change
on macOS, Apple M5, Chromium 149.0.7827.55. Both revisions ran the same
`--baseline` command in three pairs, reversing order for the middle pair.
Each cell is the median of the three run medians in milliseconds. Each run
had one warmup and nine measured iterations. P0 TS shows the control from
the three runs with the updated engine. Hit and drag are totals for 100
picks and 1,000 position samples. The release WASM module grew from
823,607 to 868,158 bytes.

| Kind       | Engine | Rectangles |   Open | Hit ×100 | Drag ×1000 | Projection | Commit |  Undo |   Tool |
| ---------- | ------ | ---------: | -----: | -------: | ---------: | ---------: | -----: | ----: | -----: |
| slides     | P0 TS  |       1000 |  2.960 |    0.460 |      0.045 |      0.100 |  1.315 | 0.280 |  3.520 |
| slides     | before |       1000 |  4.970 |    0.055 |      0.245 |      0.135 |  1.170 | 0.355 |  1.255 |
| slides     | after  |       1000 |  2.055 |    0.050 |      0.050 |      0.060 |  0.750 | 0.350 |  0.850 |
| design     | P0 TS  |       1000 |  1.805 |    0.475 |      0.045 |      0.080 |  1.190 | 0.265 |  2.785 |
| design     | before |       1000 |  4.185 |    0.040 |      0.215 |      0.100 |  1.020 | 0.335 |  1.080 |
| design     | after  |       1000 |  1.495 |    0.035 |      0.045 |      0.050 |  0.610 | 0.335 |  0.685 |
| whiteboard | P0 TS  |       1000 |  2.365 |    0.460 |      0.065 |      0.090 |  1.265 | 0.270 |  3.135 |
| whiteboard | before |       1000 |  4.125 |    0.040 |      0.190 |      0.115 |  1.070 | 0.350 |  1.140 |
| whiteboard | after  |       1000 |  1.490 |    0.040 |      0.040 |      0.055 |  0.630 | 0.335 |  0.715 |
| motion     | P0 TS  |       1000 |  2.210 |    0.460 |      0.045 |      0.085 |  1.110 | 0.260 |  2.535 |
| motion     | before |       1000 |  4.120 |    0.040 |      0.190 |      0.110 |  0.960 | 0.355 |  1.045 |
| motion     | after  |       1000 |  1.400 |    0.040 |      0.040 |      0.045 |  0.595 | 0.330 |  0.680 |
| slides     | P0 TS  |      10000 | 19.860 |    5.145 |      0.065 |      0.810 | 13.425 | 3.545 | 29.380 |
| slides     | before |      10000 | 41.975 |    0.045 |      0.195 |      0.655 | 10.035 | 3.525 | 10.915 |
| slides     | after  |      10000 | 14.535 |    0.045 |      0.045 |      0.380 |  6.045 | 3.410 |  6.620 |
| design     | P0 TS  |      10000 | 19.760 |    5.105 |      0.065 |      0.790 | 13.220 | 3.580 | 28.840 |
| design     | before |      10000 | 40.180 |    0.040 |      0.185 |      0.620 |  9.680 | 3.600 | 11.025 |
| design     | after  |      10000 | 14.205 |    0.045 |      0.045 |      0.340 |  6.010 | 3.380 |  6.890 |
| whiteboard | P0 TS  |      10000 | 19.890 |    5.280 |      0.045 |      0.775 | 13.380 | 3.555 | 29.595 |
| whiteboard | before |      10000 | 40.175 |    0.040 |      0.190 |      0.615 |  9.950 | 3.545 | 10.730 |
| whiteboard | after  |      10000 | 13.950 |    0.045 |      0.040 |      0.345 |  5.990 | 3.405 |  6.875 |
| motion     | P0 TS  |      10000 | 19.295 |    5.185 |      0.045 |      0.755 | 13.435 | 3.570 | 28.910 |
| motion     | before |      10000 | 40.670 |    0.040 |      0.195 |      0.585 |  9.685 | 3.550 | 10.715 |
| motion     | after  |      10000 | 13.605 |    0.045 |      0.040 |      0.350 |  5.890 | 3.410 |  6.715 |

At 10,000 rectangles open time fell by 64.6–66.5% and translation time fell
by 75.7–79.5%. The single scene update fell by 40.2–45.2%. A separate SVG probe
took a median of 8.485 ms before and 6.375 ms after, with 24 mutations
and zero unrelated changes in each run. A few microseconds separate some
drag results. Individual 10,000-rectangle runs reached 0.110 ms for
Slides and 0.105 ms for Whiteboard. The 1,000-rectangle Slides median
still exceeded P0 by 0.005 ms. Small-document undo also remained slower
than P0. These results cover one rotated frame with plain leaves. Overlapping
objects and playback need separate workloads.

#### Where open and drag time went

A separate instrumented Design run with 10,000 rectangles timed the
reader, model replacement, first lookup and first pane update. The
following medians use 15 samples after two warmups. Instrumented timings
are independent of the comparison above.

| Stage                                     | Before (ms) | After (ms) |
| ----------------------------------------- | ----------: | ---------: |
| Read, validate and freeze the manifest    |      13.955 |      6.355 |
| Resolve features and prepare store inputs |       6.635 |      3.775 |
| Replace the Rust root through the binding |      10.305 |      1.825 |
| Materialize world entries and ID lookup   |       1.970 |      0.885 |
| Initialize the pane and picking index     |       5.020 |      1.345 |

The reader previously expanded the object table before parsing the tree.
Component resolution also laid out free frames repeatedly. The reader now
checks each edge while parsing. Trees without instances skip component
expansion and resolve layout once. The model and pane share the loaded
tree's resolved frames and ID lookup.

For that input the old writer and scene JSON occupied 1,351,635 and
1,021,388 UTF-8 bytes. The new writer, layer kinds and sparse picking
properties occupy 510,334, 120,009 and 49 bytes. Including the 560,056-byte
local frame buffer in both cases, those host-to-WASM inputs fell from
2,933,079 to 1,190,448 bytes. This counts the payloads above and excludes
return buffers, handle arguments and the empty store constructor.

Translation used to send a version string and two numbers to Rust and
copy back a new positions array per sample. Rust now returns the press
transforms once. In a separate check with 10,000 varying deltas the
median fell from 1.820 ms to 0.380 ms. Picking, scene patches, resizing
and release still use the pane's Rust scene.
