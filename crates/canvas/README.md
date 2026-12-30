# Ash Canvas

`ash-canvas` supplies the shared native and WASM transactions for
[Ash CanvasEditor](../../docs/canvas-engine.md#stage-3-write-path).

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

## First scenario comparison fixture

[`Document`](src/lib.rs) opens a v2 manifest with one composition, empty assets,
and free-layout rectangles, ellipses and nested frames. The codec accepts the
shared workspace modes and optional title, creation time and background.
The geometry subset excludes locks, constraints, libraries, text, media,
connectors, slides metadata and animation tracks. Unknown fields and unsupported
operations return errors. Do not save a partial projection over a rich document.

- [The model](src/model.rs) checks ownership, positive dimensions, colors,
  identities and frame children. Free layout applies the editor's minimum size
  after validation. [The writer](src/codec.rs) emits objects in tree order.
  `ryu-js` keeps float formatting compatible with `JSON.stringify`.
- [Transactions](src/edit.rs) apply typed edits in order on a private draft.
  `Translate` converts a world-space gesture to parent-local fields. Tool
  `add`, `update` and `remove` inputs enter via `apply_json`. Only the host can
  authorize a bound tool operation. No raw document patches are accepted.
- `apply`, `undo` and `redo` require the current runtime-local version. A
  changed batch advances the version once. A rejected or unchanged batch
  retains history, version and bytes. History shares unchanged shapes and
  parent indexes. Copying the object map and writing a manifest still cost
  linear space per snapshot. No operation belongs on the pointer-move path.
- [The WASM binding](src/wasm.rs) exposes an owned document handle. The
  [browser adapter](../../src/ash/sessions/contrib/canvasEditor/browser/engine/wasmCanvasDocument.ts)
  shares the initialized module and frees each handle on disposal.
  Generated declarations and WebAssembly live under `.build/canvas/web`.

## Read-only scene

[`Scene`](src/scene/mod.rs) accepts a scoped tree in preorder, with a parent
slot for each child. Each pane owns an R-tree, subtree ranges and a separate
[drag snapshot](src/scene/drag.rs). A hit first queries conservative world
bounds, then applies local clips, locks, component selection and
[contour tests](src/scene/path.rs) in reverse paint order. Scene projections
can include rich objects outside the first scenario subset.

`geometry` and `patch` return records of seven doubles in preorder. Each record
holds the slot, world x, y, width, height, rotation in degrees and inherited
scale. A patch contains pairs of slots and replacement nodes. A change to a
parent transform invalidates its descendants. A rejected patch preserves the
old index. Rebuild on insertion, deletion, reordering, reparenting or a kind
change. Scene slots expire on rebuild and never appear in a saved document.

## Verification

Run from the workspace root.

```sh
just verify ash-canvas
just dependencies
pnpm test:unit src/ash/sessions/contrib/canvasEditor/test/browser/{canvasDocumentEngine,canvasScene}.test.ts src/ash/sessions/test/browser/canvasEditorWidget.test.ts
node test/benchmarks/canvas/run.mjs
```

The [shared fixture](tests/fixtures/rotated-frame.json) captures the original
TypeScript v2 reader and writer. Native tests check the exact saved bytes.
The [comparison tests](../../src/ash/sessions/contrib/canvasEditor/test/browser/canvasDocumentEngine.test.ts)
replay the same edit through editor commands and the tool interpreter as
well as both WASM entry points. The widget suite also checks the live host
digest and an edit followed by undo while archival is pending. The
[scene tests](../../src/ash/sessions/contrib/canvasEditor/test/browser/canvasScene.test.ts)
compare world placement, hit grids and drag results against the editor.
Widget tests cover shared history, cancellation, stale releases, sibling
node identity and active-slide scope.

### Browser baseline

[The benchmark](../../test/benchmarks/canvas/run.mjs) serves the real WASM
module to headless Chromium. It uses the same rotated frame in four workspace
contexts, with synthetic rectangles and no feature-specific data. Each run
warms each engine once and records nine alternating samples. The current
benchmark compares `workingCopy` (the full host and Rust store) with `subset`
(the isolated first scenario). The historical figures below predate stage 3
and are ranges of per-kind medians in milliseconds on an Apple M5,
Chromium 149.0.7827.55, release WASM (413,962 bytes). Open excludes initial
module load. Gesture and tool times include committing and reading the
serialized result. Each pair is checked for exact equality after undo and
replay. Rendering, IPC, asset I/O and disk writes are excluded.

| Rectangles | Engine     |      Open |   Gesture |      Tool |
| ---------: | ---------- | --------: | --------: | --------: |
|      1,000 | TypeScript |   1.5–2.3 |   1.1–1.5 |   2.3–3.1 |
|      1,000 | WASM       |   1.0–1.2 |   0.7–0.8 |   0.7–0.8 |
|     10,000 | TypeScript | 16.7–18.0 | 13.5–14.1 | 27.5–28.6 |
|     10,000 | WASM       | 19.2–19.5 |   7.9–8.0 |   7.9–8.0 |

Large-document open was slower in the original WASM comparison. Use `--smoke` for a quick
loader and equality check with 100 rectangles.

The stage 2 probe runs separately after each size. It compares an incremental
drag frame with a fresh SVG tree in Chromium, checks the preview hit against
the editor and rejects unrelated DOM mutations. The reported patch time
includes the WASM preview, projection and SVG work. The rebuild time covers
only SVG creation. Both operate on detached trees and exclude browser paint.
