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
  [motion and text changes](src/store/properties.rs), host feature resolution
  and the same Rust prepare and commit methods. The host also handles imports,
  legacy reads, file access and media verification.
- [The v2 encoder](src/store/file.rs) stores layers in preorder and streams
  them into the manifest. A sparse write retains ownership and shares unchanged
  layer records. A structural edit rebuilds the table. Maintenance rewrites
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
