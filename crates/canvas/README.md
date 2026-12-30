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
just rust-warnings ash-canvas --target wasm32-unknown-unknown --features wasm --profile release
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

### Local measurements

Median milliseconds after one warmup and nine measured runs on macOS,
Apple M5, Chromium 149.0.7827.55. The release WASM module was 823,607
bytes. Rust/WASM includes the TypeScript host and binding calls. The hit
and drag columns are totals for 100 picks and 1,000 position samples.

| Kind       | Engine    | Rectangles |   Open | Hit ×100 | Drag ×1000 | Projection | Commit |  Undo |   Tool |
| ---------- | --------- | ---------: | -----: | -------: | ---------: | ---------: | -----: | ----: | -----: |
| slides     | P0 TS     |       1000 |  2.680 |    0.730 |      0.045 |      0.095 |  1.540 | 0.270 |  3.620 |
| slides     | Rust/WASM |       1000 |  4.795 |    0.055 |      0.235 |      0.105 |  1.185 | 0.365 |  1.425 |
| design     | P0 TS     |       1000 |  2.080 |    0.470 |      0.055 |      0.085 |  1.190 | 0.270 |  2.910 |
| design     | Rust/WASM |       1000 |  4.145 |    0.040 |      0.225 |      0.090 |  1.005 | 0.360 |  1.090 |
| whiteboard | P0 TS     |       1000 |  2.305 |    0.460 |      0.060 |      0.095 |  1.255 | 0.275 |  2.985 |
| whiteboard | Rust/WASM |       1000 |  3.980 |    0.040 |      0.195 |      0.115 |  1.005 | 0.365 |  1.110 |
| motion     | P0 TS     |       1000 |  1.715 |    0.460 |      0.040 |      0.085 |  1.100 | 0.265 |  2.550 |
| motion     | Rust/WASM |       1000 |  3.855 |    0.040 |      0.185 |      0.095 |  0.955 | 0.360 |  1.055 |
| slides     | P0 TS     |      10000 | 20.485 |    5.190 |      0.065 |      0.815 | 13.565 | 3.660 | 29.290 |
| slides     | Rust/WASM |      10000 | 41.900 |    0.040 |      0.200 |      0.680 | 10.460 | 3.685 | 11.065 |
| design     | P0 TS     |      10000 | 19.060 |    5.035 |      0.060 |      0.835 | 13.695 | 3.615 | 28.135 |
| design     | Rust/WASM |      10000 | 40.330 |    0.040 |      0.190 |      0.510 |  9.800 | 3.685 | 11.230 |
| whiteboard | P0 TS     |      10000 | 19.085 |    5.175 |      0.060 |      0.820 | 13.005 | 3.600 | 28.860 |
| whiteboard | Rust/WASM |      10000 | 40.015 |    0.040 |      0.190 |      0.510 |  9.805 | 3.695 | 11.105 |
| motion     | P0 TS     |      10000 | 18.965 |    5.145 |      0.065 |      0.820 | 12.870 | 3.675 | 27.810 |
| motion     | Rust/WASM |      10000 | 40.085 |    0.040 |      0.195 |      0.485 |  9.820 | 3.715 | 10.630 |

On the same harness before the changes, the P5 build (`ae225f93eb`) took
33.955 ms for a Design tool edit at 10,000 rectangles. Returning the
edited leaf avoids a full manifest round trip. The host still runs feature
resolution and serializes the accepted document. Picking and commits were
faster across all four kinds at this size. Opening the document and computing
single-target positions were slower. This workload does not measure complex
paths, font layout, overlapping objects or animated playback.
