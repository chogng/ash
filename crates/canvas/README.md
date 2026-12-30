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
  [sizing, motion and text changes](src/store/properties.rs), host feature resolution
  and the same Rust prepare and commit methods. The host also handles imports,
  legacy reads, file access and media verification.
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
and a versioned drag. A topology change rebuilds the index. Patches return
the affected frames, including descendants of transformed ancestors.
[The adapter](../../src/ash/sessions/contrib/canvasEditor/common/engine/wasmCanvasScene.ts)
maps these results back to editor IDs. Standalone geometry queries and
filtered picking use the same Rust implementation.

## Verification

Run from the repository root.

```sh
just verify ash-canvas
just rust-warnings ash-canvas --target wasm32-unknown-unknown --features wasm --profile canvas-wasm
pnpm test:unit src/ash/sessions/contrib/canvasEditor/test/browser/{canvasTransactions,canvasScene}.test.ts src/ash/sessions/test/browser/canvasEditorWidget.test.ts
pnpm build
pnpm smoketest-no-compile test/smoke/areas/sessions/canvas-windows.spec.ts --workers=1
node test/benchmarks/canvas/run.mjs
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
for a single pass with 100 rectangles.

## Engine comparison

Run `node test/benchmarks/canvas/run.mjs --baseline` with the P0 commit
`76055a54a0` in the local Git history. The [benchmark adapter](../../test/benchmarks/canvas/baseline.mjs)
bundles that revision's TypeScript model, editor commands, tool interpreter
and picker in memory. The normal benchmark and product build use the
current engine alone.

Each engine receives the same document, a grid of rectangles in a frame
rotated by 90 degrees. The harness alternates execution order and checks
picked IDs, preview positions and the exact saved bytes after a gesture,
undo and tool replay. Open includes parsing and materializing the model
and picking index with modules already loaded. Drag samples measure one
target's positions. Projection updates its scene once. Commit, undo and
tool timings include serialization. The tool operation sets one leaf's
position. It excludes host authorization, media, archival and disk writes.
The timings measure individual operations in headless Chromium. Desktop
input-to-paint latency and frame rates require separate measurements.

### Undo and browser module size

The following measurements compare `08bf19c5c8` with the updated encoder and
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

The Canvas-only Cargo profile uses one code generation unit and full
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
than P0. These results cover one rotated frame with plain leaves. Complex
paths, font layout, overlapping objects and playback need separate workloads.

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
