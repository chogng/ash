# Ash Canvas

`ash-canvas` is the native and WebAssembly implementation of the
[first CanvasEditor transaction scenario](../../docs/canvas-engine.md#first-scenario).
The production writer remains `CanvasModel`. The transaction harness creates
independent documents. A live editor can also compare Rust views against
its working copy using the [stage 2 switch](../../docs/canvas-engine.md#stage-2-comparison).

## Supported boundary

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
  shares the module initialization promise and frees each handle on disposal.
  Generated declarations and WebAssembly live under `.build/canvas/web`.

## Read-only scene

[`Scene`](src/scene/mod.rs) accepts a scoped tree in preorder, with a parent
slot for each child. Each pane owns an R-tree, subtree ranges and a separate
[drag snapshot](src/scene/drag.rs). A hit first queries conservative world
bounds, then applies local clips, locks, component selection and
[contour tests](src/scene/path.rs) in reverse paint order. Scene projections
can include rich objects outside the writable document subset.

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

The [shared fixture](tests/fixtures/rotated-frame.json) comes from the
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
warms each engine once and records nine alternating samples. The numbers
below are ranges of per-kind medians in milliseconds on an Apple M5,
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

Large-document open was slower in WASM. Profile decoding and ownership
indexing before considering a production switch. Use `--smoke` for a quick
loader and equality check with 100 rectangles.

The stage 2 probe runs separately after each size. It compares an incremental
drag frame with a fresh SVG tree in Chromium, checks the preview hit against
the editor and rejects unrelated DOM mutations. The reported patch time
includes the WASM preview, projection and SVG work. The rebuild time covers
only SVG creation. Both operate on detached trees and exclude browser paint.
