# Canvas open, path data and visible drawing

## Browser module packaging

Run `node build/python.ts -B test/benchmarks/canvas/packaging.py` from the repository root.
[The build](../../test/benchmarks/canvas/packaging.py) checks the uncompressed
control against the deployed render binary. It also builds a combined entry
that exports both the document store and the renderer using the document
profile. The browser loads identical views, including both live and fallback
checks. Geometry remains a separate, on-demand module in all three cases.

[The harness](../../test/benchmarks/canvas/packaging.mjs) rotates all three
configurations across 15 fresh pages per configuration on Chromium 149.0.7827.55
and 12th Gen Intel(R) Core(TM) i5-12600KF. It uses an uncached loopback origin, 1024 × 768 viewport and
device scale 1. Core time includes importing the browser bundle. First paint
includes initialization of a 1,000-object view. Times are medians in ms.
Pages count 64 KiB of linear WASM memory after first paint and after the
interaction suite. The table describes linear allocations only.

| Configuration           | Core bytes | Total WASM bytes | Core ms | First paint ms | First pages | Retained pages | 10k drag p50 / p95 / p99 ms |
| ----------------------- | ---------: | ---------------: | ------: | -------------: | ----------: | -------------: | --------------------------: |
| Separate, raw renderer  |     465969 |          5007561 |   20.62 |          105.9 |         168 |            530 |           2.91 / 3.6 / 4.62 |
| Separate, gzip renderer |     465969 |          2486134 |   20.38 |          98.46 |         168 |            530 |          2.94 / 3.68 / 4.05 |
| Combined, gzip          |    2122082 |          2122082 |   37.01 |          104.1 |         146 |            475 |           2.91 / 3.41 / 4.2 |

The deployed build keeps two modules and compresses the renderer. A combined
entry saves memory after a full session but would require every document
consumer to initialize the paint and font code. The separate renderer can
also fail independently. The raw and compressed controls execute the same
WASM bytes. The interaction percentiles come from 100 frames per action
on the last page and include sampling noise. Each configuration had to pass
the same pixel checks and issue a single position update with no JSON patch
for the isolated move.

## Restarting with a legacy file

Run `node test/benchmarks/canvas/run.mjs --restart` with commit
`3004945359` available locally. The [control](../../test/benchmarks/canvas/restart.mjs)
loads the old cache with the current parser. A seeded profile is shared by
nine new Chromium processes per case, alternating the run order at 1280 × 720
and device scale 1. The legacy v2 document contains 1,878,702 characters.
Each open checks serialized bytes, history isolation and lazy path retention.
The measurements exclude browser startup and the idle cache write.
The OS file cache stays warm.

| Source and cache                                        | Median time to board in ms |
| ------------------------------------------------------- | -------------------------: |
| In-memory source, current reader                        |                      20.82 |
| In-memory source, wait for the old IndexedDB connection |                      30.34 |
| Origin private file system, current reader              |                      30.78 |
| Same file, start IndexedDB in parallel with the read    |                      31.63 |

With an already connected database, the median board work changed from
20.50 to 19.54 ms. Connecting first cost 10.71
ms at the median. Starting the connection alongside the file read produced
1 hit out of 9 cold starts. The product now keeps only the bounded
[in-memory cache](../../src/ash/sessions/contrib/canvas/browser/storage/canvasDocumentCache.ts).
The older IndexedDB runs below used different startup conditions. Opening
an old document leaves its original format and any previous database alone.

## Bitmap export and native handoff

The [desktop smoke test](../../test/smoke/areas/sessions/canvas-media.spec.ts)
and [browser harness](../../test/benchmarks/canvas/live.mjs) render the same
[fixture](../../test/fixtures/canvasStill.ts). Run the smoke test with
`ASH_TEST_CANVAS_STILL_BENCH=1` and the browser harness with
`node test/benchmarks/canvas/run.mjs --still`. The table reports medians in
milliseconds across seven renders per size, excluding activation. Desktop
time includes handing off the snapshot and reading the encoded result.
All 28 pairs of decoded RGBA buffers have matching SHA-256 digests.

| Output      | Browser paint | Browser paint and PNG | Desktop job |
| ----------- | ------------: | --------------------: | ----------: |
| 320 × 200   |          1.29 |                  2.13 |       18.31 |
| 640 × 400   |          1.94 |                  3.14 |       22.35 |
| 1280 × 800  |          4.92 |                  7.67 |       38.08 |
| 2560 × 1600 |         14.62 |                 22.49 |       97.32 |

Local rendering minimized elapsed time for this scene. The largest surface
also occupied most of a 60 Hz frame in synchronous paint alone. Activation
adds a separate cold cost (231.0 ms for the extension and
46.9 ms for the renderer in this run). The editor keeps
small crops local and offers the extension surfaces of at least 1,048,576
pixels or drawings with 256 visible layers, including nested content.
These are scheduling thresholds. The density cutoff is a heuristic and
the table describes a fixed scene. Web export stays local.

## Text converted to paths

Run `node test/benchmarks/canvas/outlines.mjs` after building the browser renderer.
[The comparison](../../test/benchmarks/canvas/outlines.mjs) loads the same
font bytes into the production Rust outline API and the former JavaScript
and HarfBuzz implementation. The reference dependencies are used by the
benchmark only. The Windows run covered ten cases including ligatures on
and off, combining marks, alternates, a variable face, CJK, Japanese and
Korean faces, Arabic and Hebrew. System font cases depend on local availability.

Glyph IDs, UTF-16 clusters, advances and offsets agreed in all ten cases.
At 96 px per em the largest bounds difference was 0.101 px for the variable
face. Accumulated absolute alpha differences divided by reference alpha
ranged from 0.24% to 1.53%. The rasterizer samples equivalent quadratic
and cubic curves differently. The guard allows 0.5 px and 3% respectively.
Separate browser tests check placement against the displayed SVG, truncation,
rich colors, undo, font access failures and save/reopen.

## Single-layer placement in a retained view

The [live benchmark](../../test/benchmarks/canvas/live.mjs) renders 1,000 and
10,000 visible rectangles in an 800 × 480 CSS pixel viewport. Run
`node test/benchmarks/canvas/run.mjs --live` for 100 samples per action.
The smoke run also counts calls for a one-pixel move next to a distant
blur. It must issue one placement and zero JSON updates, repaint a 15 × 14
tile and match the displayed pixels of a full still.

A local Windows comparison used Chromium 149.0.7827.55 on a Core i5-12600KF
with the same renderer binary for both paths. For each run, the harness
started a fresh browser, warmed each drag twice and measured 250 drag
samples, skipping pan and zoom. The control build disabled only the
`scene.placement` branch in [the browser surface](../../src/ash/sessions/contrib/canvas/browser/rendering/live/canvasLiveView.ts).
Run order was direct, JSON, JSON, direct, direct, JSON. The ranges below
are the minimum and maximum of three run-level percentiles in milliseconds.

| Visible rectangles | Update           | p50       | p95       | p99       |
| ------------------ | ---------------- | --------- | --------- | --------- |
| 1,000              | JSON patch       | 0.25–0.33 | 0.43–0.53 | 0.63–0.81 |
| 1,000              | Direct placement | 0.27–0.28 | 0.39–0.40 | 0.53–0.58 |
| 10,000             | JSON patch       | 2.43–2.47 | 2.97–3.07 | 3.52–4.25 |
| 10,000             | Direct placement | 2.08–2.10 | 2.63–2.73 | 3.32–4.15 |

The dense case improved at p50 and p95. The p99 ranges overlap. Both
paths still traverse visible siblings in TypeScript. These measurements
cover synchronous updates through layout and exclude input queueing and
compositor presentation. They provide no evidence about the startup cost
of combining the document and renderer WASM modules.

## Viewport reads and incremental saves

### File contract

The [v4 package](../../src/ash/sessions/contrib/canvas/common/storage/canvasPackage.ts)
keeps the catalog projection and atomic commit point in `manifest.json`.
The directory lists lengths and digests for immutable `blocks/<sha256>`.
Original media stays in `assets/<sha256>`. This layout supports incremental
autosave in an ID directory. [Ash source export](../design/export.md#file-layout-and-validation)
writes a full v4 snapshot and its media into one ZIP file. Tool payloads
and recovery backups keep their JSON contract.

The [Rust codec](../../crates/canvas/src/store/file/binary.rs) writes the
pinned writer root directly. Each ASH4 record group has a 16-byte prefix
with the magic, total length, control offset and row count (little-endian u32).
It contains a document header or null, ordered typed rows with a local field
dictionary, zero padding and aligned little-endian f64 path controls. The
first group owns the ordered IDs. On read, Rust reconstructs the ownership
index and immutable layers. The reader emits 32-bit field descriptors and
a UTF-8 string pool during validation. The high four bits identify the
field type and the low 28 bits carry a small integer, length, string index
or byte offset. Strings containing a NUL and the three common leaf
kind names reference the original bytes.
Tag 11 represents an ordinary packed path. Its payload is zero for an
absent subpath list or one plus the list length. Ten field words follow in
the order ID, x, y, width, height, rotation, fill, optional fill rule, closed
and stroke width. The last words are the primary and additional anchor counts.
Tags 12 and 13 carry the first seven scalar fields for plain rectangles
and ellipses. Rust only emits these forms for known scalar keys and
compatible contours. The browser consumes rows in preorder, validates remaining schema rules and takes
packed controls from the verified input. Each group owns its control buffer
so a retained path cannot pin every other group's coordinates. These field
descriptors are private to the WASM boundary. The on-disk format is unchanged.

For canonical rows the reader indexes rectangles, ellipses and
[packed paths](../../crates/canvas/src/store/path.rs) directly, including
the first record that defines keys in a block. It retains the exact number
encodings and contour counts. Scene construction and hit testing read
typed frames and six-double controls. A property edit or serialization
can expand the ordered record once. Only JSON output needs anchor objects.
When a row uses a different field order or additional properties, the reader
restores the dictionary, string pool, byte cursor and field stream before
parsing that row with the general codec. Both paths check IDs, ownership,
finite controls and contour limits before publishing a checkpoint.

The editor reopens the constructed checkpoint. The native save path does
not serialize the object tree to JSON. Independent slide bodies and nonspatial documents
use physical chunks up to 512 KiB.

- For 128–32,768 layers on a flat board or inside a single plain frame, the
  directory indexes runs of up to 64 consecutive leaves in paint order. Each
  entry holds the first slot, exclusive end and conservative world bounds.
  Rectangles, ellipses, images and independent paths qualify. The path hull
  includes off-frame control points, rotation and stroke padding.
- A [nested directory](../../crates/canvas/src/store/file/binary/ranges.rs)
  indexes preorder runs by exclusive end. Required runs have no rectangle.
  Optional runs contain up to 64 independent leaves of a single parent.
  Their rectangles include ancestor rotation and scaling. Interleaved paint
  order can limit selectivity. Fit, structural saves, export, sharing and
  whole-document commands explicitly load remaining ranges.
- [Viewport and point queries](../../src/ash/sessions/contrib/canvas/browser/storage/canvasPackageFiles.ts)
  fetch the header and intersecting ranges, verify lengths and digests, then
  use the existing Rust scene for exact picking. The renderer overscans by
  48 CSS pixels. Panning decodes only missing groups against the pinned
  header. The working copy merges them into the saved tree, current tree
  and undo/redo roots in paint order. It releases the old cached projection.
  Recovery uses the saved revision and original range selection even if
  the new camera starts elsewhere.
- The working copy evicts least recently viewed ranges until at most four
  flat or eight nested leaf runs remain with at most 2 MiB of encoded
  geometry. Container and dependency boundaries split runs more often on
  nested boards. Both limits are soft. Visible
  and selected objects and leaves changed in any history state stay resident.
  A topology mismatch conservatively keeps the resident set. Rust checks each
  skipped leaf against the saved checkpoint before publishing any history
  changes. Explicit whole-document operations may still read every range.
- Stable leaf edits reuse untouched block references, even outside the loaded
  ranges. A save writes new immutable blocks before the conditional manifest
  commit. The directory retains hashes retired by that commit for one generation.
  After a later successful commit the writer can remove those hashes if absent
  from both live sets. Managed desktop deletion checks the write generation,
  exact revision and current manifest inside the file channel. Collection
  failures do not invalidate an accepted save. This is bounded retirement,
  not a scan of orphan files left by interrupted writes. Media is excluded.
  Active undo uses in-memory roots, independent of retired files.

### Sharing the native scene

Previously, the browser walked the tree after decoding to send seven
numbers per layer and a JSON array of kinds back to Rust. Each pane then
scanned the layers for hit properties, passed them back separately and
rebuilt the spatial index. Compound paths also acquired scaled cubic arrays
even when no pointer ever hit them.

[Checkpoint scene construction](../../crates/canvas/src/store/file.rs)
uses the validated parent slots, local frames, kinds and flags directly.
The [spatial index](../../crates/canvas/src/scene/mod.rs) shares placements,
block bounds and hit regions between the bounded file cache and panes with
the same resolved roots. Each block covers 16 consecutive placements in
paint order. Rebuilding a sparse window needs no spatial sort. A patch
refreshes the affected blocks and merges their bounds to update the
scene extent. Queries scan the block bounds and visit individual entries
only in intersecting blocks. Scattered siblings can make this scan linear
in the number of resident objects. A camera query or drag start uses
private state.

The path reader computes a normalized control radius during validation.
When the padded hull fits inside the rotated frame, scene construction skips
the second control scan. Only an exact hit candidate needs sampled contours,
shared by fill and stroke.

### Visible draw data and editing

Rust returns eleven f64 values per visible slot for both independent ASH4
boards and nested scenes in paint order. Each row contains the slot, world center, local width and
height, scaled cosine and sine, and four world ink bounds. The query includes
the parent of an overflowing child. The SVG frame still owns clipping. The
[canvas painter](../../src/ash/sessions/contrib/canvas/browser/rendering/svg/canvasPathLayers.ts)
uses the slot to find the verified paint and control offsets. It builds
Path2D objects only for visible paths and replays overlapping neighbors when
a region changes. Native geometry is weakly keyed by browser document and
immutable leaf. Reopening the same cached revision reuses the compiled path.
A pose change still invalidates its draw and changing the geometry creates
a different leaf. Live panes own independent canvases. A weak reference
allows a new pane to take a single detached path surface after the previous
pane is disposed. It requires the identical native board, browser document,
camera and pixel scale, with a healthy 2D context. Eviction, garbage
collection or an incompatible view falls back to building a new surface.

The [board](../../src/ash/sessions/contrib/canvas/common/model/canvasNativeBoard.ts)
keeps compact descriptors and control buffers for resident ranges. The host
validates the document header, optional frame and media records on load.
Picking or selecting a leaf materializes its immutable shape. The entry
computes world geometry for that slot and anchor access remains lazy.
A save reads the control hull of a changed range directly. A full export,
accessibility description or structural operation can request the tree.

A pane stores a single translation over its shared index. A new pointer
sample replaces that translation in local coordinates. Viewport and hit
queries exclude the original bounds and consider the translated bounds.
Releasing, cancelling and traversing adjacent undo states reuse the same
slot. Moving another leaf folds the previous change into a private index.
The writer keeps the original history boundary and commits a single layer.
Other panes continue to see the committed version.

### Layout and dependencies

A flat list or one plain frame can use the independent translation and
range-loading path. Nested boards load the ownership graph and validate
layout, resource, component and interaction records. They retain compact
leaves alongside those records in a single pass. The layout pass uses local frames.
The immutable view stores scalar paint fields directly and keeps the nodes
and subpaths behind shared accessors. The [editing index](../../src/ash/sessions/contrib/canvas/common/model/canvasShapes.ts)
resolves only a requested slot and its ancestors. A connector looks up its
two ports and its parent. Unchanged routes preserve child identity.
When a connector needs editor stroke or arrow outlines, the host sends
its slot and local curves. Rust combines those curves with the checkpoint
placements and packed paths. Unsupported groups and custom strokes can
still use the pane builder.

Rust pins containers, the first child of each container, direct inputs
to automatic layout, connector endpoints, rich records and the contents
of components, instances and boolean groups. Free descendants of a group
inside a stack can still be read independently. Motion and interaction
records retain the complete read path. Existing unindexed packages gain
the directory on their next full save.

For each camera Rust selects the required and intersecting blocks.
The host fetches and hashes missing bytes. The first sparse read retains
the original preorder IDs and parent slots before pruning absent edges.
Subsequent reads borrow all resident records from the saved checkpoint,
including the header, layout inputs and routed connectors. Rust checks
incoming IDs against the original slots and replaces changed sibling
lists. Only new rows consume controls. A checkpoint without the original
directory falls back to replaying cached dependencies. A bad digest,
invalid row count or inconsistent parent leaves the published revision
unchanged. A container selection or a change to a layout input requests
the remaining data. Independent leaf edits preserve unloaded references.
Hydration merges new siblings into each surviving parent in the live and
history roots, including when a user edit arrives during the read.

On a jump or a prediction miss, the [sparse reader](../../crates/canvas/src/store/path.rs)
checks every incoming coordinate and contour length before publishing
the window. Each packed path owns a single checked control span. Its
rotated envelope includes stroke padding and handles outside the frame.
Rust resolves the individual contours for camera candidates that need
tighter ink bounds. Picking and serialization can also request them.
The resulting contours share the original controls and survive a return
pan while the leaf remains resident. A whole-surface camera change clears
the previous ink once. Local edits still clip and replay overlapping paths.

Two successive camera positions give Rust a velocity in world units per
millisecond. It intersects the times of entry and exit on both axes for
each missing rectangle. The lookahead ends after 120 ms or three viewport
lengths on either axis, whichever comes first. A change of scale, a
stationary camera or samples more than 200 ms apart produce no prediction.
The nearest eligible blocks share a limit of three reads and 512 KiB.

The host prepares one speculative window outside the editor. Current
geometry stays visible while the new blocks are verified and decoded.
A matching request can adopt the prepared checkpoint after checking the
saved document and current pins. A partial hit can share the underlying
reads without waiting for unrelated blocks. Changed predictions, edits,
replacement and disposal retire unused results. A failed prediction
leaves demand free to retry. Dirty documents and undo or redo histories
continue to use demand reads.

When layout or bindings change records without changing ownership, the
writer can apply a layer delta to the checkpoint. Changes to resources and
the layers they affect share an undo boundary.

The [layout solver](../../crates/canvas/src/layout/mod.rs) consumes a numeric
frame header, measured child rows and optional grid tracks. Rust resolves
wrap lines, bounded fill shares, hugging, spacing, free constraints and grid
positions. The inspector and HTML exporter use the same grid placement.
Only nested frames and text need a synchronous measurement callback at a
new allocation. The host supplies browser font metrics and applies final
local positions to the immutable shapes and their animation offsets.

The [variable resolver](../../crates/canvas/src/bindings.rs) validates all
mode edges with an explicit stack. Each mode scope resolves to a table of
literal indices. Alias targets select their own collection's mode. Missing
library entries preserve the last appearance. The host owns the literal
strings and style objects and applies the returned values to bound fields.
[Connector routing](../../crates/canvas/src/scene/connector.rs) selects
facing sides in world space, intersects compact cubic outlines and transforms
the vertices back to the owner's coordinate space. Detailed outlines above
64 anchors continue to use the frame edge.

A [mode edit](../../src/ash/sessions/contrib/canvas/common/model/canvasModes.ts)
uses the subscriber slots collected in preorder. The immutable resource
snapshot owns a reusable variable resolver. Comparing values in the old
and new scopes accounts for cross-collection aliases, local choices and
instance overrides. A paint edit can skip layout. Size changes propagate
through content-sized frames and stop at a fixed boundary. A new parent
allocation can still resize a previously clean child. The route pass compares
both endpoints and their ancestors, the symbol outline and the arrow's
owner. Only a changed route input requires a new Rust intersection query.

The painter groups visible row offsets by parent. Each canvas layer uses the
parent draw row directly for its inverse screen transform. SVG ancestors preserve
clipping, order and opacity while the canvas batches use world transforms
and ink bounds from Rust. An ancestor move invalidates a cached draw even
when the child is unchanged. Boolean paths keep all their operands. Custom
outlines can supply host hit regions alongside shared Rust controls.
Effects, backdrop blending and animated opacity still use full SVG.
A detached scope can bind cubic controls without creating anchor objects.
Plain adjacent groups of native paths can share one surface at their original
sibling position. A closed nested pane can lend a detached backing store of
the same pixel dimensions to another board in the same browser document.
The renderer clears it and paints the new paths. A live pane never lends
its canvas.

### Saving a checkpoint

The writer emits compound contour fields in order and writes each control
directly as little-endian bytes. Rust computes conservative tile bounds
from the pinned layers, including the unused end handles of open curves.
The directory can reuse the header block when the document ID, header,
order and owning frame still match. New blocks use exclusive creation.
A collision requires a length-limited read and a matching digest before
publishing the manifest. An invalid existing block is never overwritten.

The ASH4 writer remembers the last ordered row keys per block. A matching
key at the same position can reuse its dictionary index. The writer also
packs controls into contiguous eight-byte slots. Folder creation can run
alongside initial encoding.

For tiles of 32–512 KiB the writer can store a fixed-length change of up
to 128 bytes in the manifest. It verifies that encoding the previous root
reproduces the exact prior digest. One span names the immutable base, the
byte offset, replacement bytes and resulting digest. A second local change
can replace the span against the same base. The reader verifies both hashes
and applies the span to a private copy before decoding. Distant or larger
changes write a fresh immutable block. The directory never needs to replay
a sequence of changes.

### Paired file-to-board and save results

Run `node test/benchmarks/canvas/run.mjs --package` with the same
[benchmark modules](../../test/benchmarks/canvas/board.mjs) in a clean
`abfdf23670` tree and the v4 tree. Each builds its own WASM. On Apple M5
and Chromium 149.0.7827.55, each revision ran a smoke warmup followed by
five alternating pairs (AB, BA, AB, BA, AB). Each run discarded one warmup
and measured nine iterations per view. Tables show the median of the five
run medians in milliseconds, v3 → v4. Negative changes mean less time.

Center shows 32 of 500 paths before overscan. Fit shows all 500. Media adds
a PNG and the poster for a three-second 1280×720 WebM. First clears the
document cache, memory reuses it, and restart creates a new cache and
reconnects to IndexedDB in the same browser. OS caches stay warm. Read covers
OPFS, revision hashing, verification, decoding and media reads. In v4 this
includes construction of the native root. Replace attaches it to the model.
Ready includes both stages, scene indexing, drawing, forced SVG layout and
image decoding. Startup, desktop IPC, compositor presentation, idle writes
and playback are excluded. Outside timing, each sample checks exact snapshot
bytes for the loaded IDs, coverage against the full scene, empty undo and
one verified movie read only on demand.

| Fixture | View   | Cache   | Read          | Replace       | Ready         | Ready change |
| ------- | ------ | ------- | ------------- | ------------- | ------------- | ------------ |
| paths   | center | first   | 2.380 → 1.475 | 1.570 → 0.090 | 4.765 → 2.200 | -53.8%       |
| paths   | center | memory  | 0.360 → 0.375 | 0.305 → 0.095 | 1.360 → 1.115 | -18.0%       |
| paths   | center | restart | 2.310 → 1.460 | 1.580 → 0.090 | 4.660 → 2.130 | -54.3%       |
| paths   | fit    | first   | 2.230 → 3.295 | 1.505 → 0.265 | 4.920 → 4.705 | -4.4%        |
| paths   | fit    | memory  | 0.330 → 0.340 | 0.270 → 0.275 | 1.725 → 1.735 | 0.6%         |
| paths   | fit    | restart | 2.190 → 3.205 | 1.515 → 0.255 | 4.875 → 4.640 | -4.8%        |
| media   | center | first   | 2.615 → 2.030 | 1.590 → 0.130 | 7.655 → 5.385 | -29.7%       |
| media   | center | memory  | 0.730 → 0.710 | 0.355 → 0.150 | 4.465 → 4.045 | -9.4%        |
| media   | center | restart | 2.520 → 2.090 | 1.585 → 0.130 | 7.495 → 5.395 | -28.0%       |
| media   | fit    | first   | 2.510 → 3.585 | 1.575 → 0.315 | 9.215 → 8.900 | -3.4%        |
| media   | fit    | memory  | 0.690 → 0.690 | 0.360 → 0.360 | 6.040 → 6.035 | -0.1%        |
| media   | fit    | restart | 2.575 → 3.595 | 1.570 → 0.320 | 9.300 → 8.965 | -3.6%        |

Center first reads fell from 532,797 to 149,327 bytes for paths and from
546,434 to 214,707 with media. Fit still reads all ranges. More file accesses
and native decoding shift time into read, offset by cheaper model replacement.
The 0.010 ms increase for a warm full board and 0.005 ms decrease with media
are too small to establish a meaningful difference. WASM grew from 606,843
to 635,141 bytes (+4.7%), or 235,500 to 246,598 bytes with gzip -9 (+4.7%).

Save starts with a fresh model and empty block directory, then moves path
275 by one pixel for each subsequent save. The third save includes retirement
in v4. Timings cover checkpoint or serialization, encoding, hashing, block
I/O, conditional OPFS manifest write and applicable collection. They exclude
fixture setup, edits, the desktop lease, media persistence and verification
of the complete reopened document after each save. Bytes include the manifest.
The block count excludes it.

| Save        | Time          | Change | Written bytes   | Read bytes    | Blocks written |
| ----------- | ------------- | ------ | --------------- | ------------- | -------------- |
| save        | 8.845 → 3.805 | -57.0% | 532797 → 518839 | 0 → 0         | 2 → 9          |
| incremental | 6.000 → 1.395 | -76.8% | 148797 → 64718  | 384000 → 0    | 1 → 1          |
| collection  | 5.890 → 1.705 | -71.1% | 148797 → 64718  | 384000 → 1150 | 1 → 1          |

The initial v4 save trades more parallel writes for smaller independent
ranges. A stable move writes one range without rereading unchanged controls.
Collection adds a directory reread and removes the first superseded range.

### Native projection and viewport residency

The [package benchmark](../../test/benchmarks/canvas/board.mjs) ran in both
the `a7dd67bf88` tree and the new tree with separate WASM builds. The machine, browser, cache states
and measurement boundaries are described in the preceding benchmark. These
are new measurements of both revisions. Each had a smoke run, then five
alternating pairs. Each run discarded a warmup and measured nine iterations.
The tables give medians of run medians, in milliseconds. Small differences
around zero should be treated as noise.

| Fixture | View   | Cache   | Read          | Ready         | Ready change |
| ------- | ------ | ------- | ------------- | ------------- | ------------ |
| paths   | center | first   | 1.340 → 1.330 | 1.960 → 1.965 | 0.3%         |
| paths   | center | memory  | 0.330 → 0.325 | 0.980 → 0.935 | -4.6%        |
| paths   | center | restart | 1.335 → 1.325 | 1.960 → 1.950 | -0.5%        |
| paths   | fit    | first   | 3.120 → 2.980 | 4.520 → 4.380 | -3.1%        |
| paths   | fit    | memory  | 0.310 → 0.315 | 1.690 → 1.690 | 0.0%         |
| paths   | fit    | restart | 3.050 → 2.890 | 4.380 → 4.245 | -3.1%        |
| media   | center | first   | 1.920 → 1.860 | 5.160 → 5.115 | -0.9%        |
| media   | center | memory  | 0.650 → 0.650 | 3.900 → 3.970 | 1.8%         |
| media   | center | restart | 1.930 → 1.875 | 5.165 → 5.105 | -1.2%        |
| media   | fit    | first   | 3.430 → 3.210 | 8.710 → 8.600 | -1.3%        |
| media   | fit    | memory  | 0.630 → 0.625 | 5.755 → 5.775 | 0.3%         |
| media   | fit    | restart | 3.420 → 3.220 | 8.730 → 8.695 | -0.4%        |

| Save        | Time          | Change |
| ----------- | ------------- | ------ |
| save        | 3.740 → 3.720 | -0.5%  |
| incremental | 1.305 → 1.285 | -1.5%  |
| collection  | 1.600 → 1.620 | 1.3%   |

The additional pan workload uses 1,536 compound paths in a rotated frame.
After the first view, 23 consecutive moves advance one paint range each.
One last jump returns to the initial view. Each move includes missing OPFS
reads, validation, projection, model replacement, scene update, drawing
and forced layout. Checks outside the timer compare the ordered visible
IDs against a full reference scene and verify that navigation creates no
undo step.

| Pan metric                    |  Before |   After |
| ----------------------------- | ------: | ------: |
| Sweep (ms)                    | 155.610 |  64.235 |
| Return to start (ms)          |   0.060 |   2.985 |
| Peak resident leaves          |    1536 |     256 |
| Peak control bytes            | 1179648 |  196608 |
| Bytes read after initial view | 1398496 | 1525632 |

The sweep took 58.7% less time. The return jump now pays for reloading
the two evicted ranges. Peak control bytes count distinct backing buffers
reachable from the active path projection. The counts exclude process memory,
allocator capacity, undo history and other JS heap allocations.

For the full 500-path fixture, the original WASM result contained 136,622
UTF-8 JSON bytes and 384,000 bytes of path controls. The new field words and
string pool total 114,804 bytes (−77.9%). This counts the archive projection
returned to JS, excluding the original file upload and runtime overhead.
WASM grew from 635,141 to 639,083 bytes (+0.6%), or 246,598 to 247,753 bytes
with gzip -9 (+0.5%).

### Shared scene measurements

Both trees ran the same [package benchmark](../../test/benchmarks/canvas/board.mjs)
with independent WASM builds. The baseline is `1da4fd1c3a`. The Apple M5,
Chromium 149.0.7827.55, OPFS fixtures, cache definitions and timing boundaries
match the preceding comparison. Each tree ran a smoke warmup before five
alternating pairs (AB, BA, AB, BA, AB). Each run discarded one iteration
and measured nine. Values are medians of the five run medians in milliseconds,
baseline → shared scene.

| Fixture | View   | Cache   | Read          | Ready         | Ready change |
| ------- | ------ | ------- | ------------- | ------------- | ------------ |
| paths   | center | first   | 1.320 → 1.205 | 1.985 → 1.830 | -7.8%        |
| paths   | center | memory  | 0.325 → 0.315 | 0.955 → 0.820 | -14.1%       |
| paths   | center | restart | 1.325 → 1.195 | 1.955 → 1.775 | -9.2%        |
| paths   | fit    | first   | 2.990 → 2.465 | 4.390 → 3.820 | -13.0%       |
| paths   | fit    | memory  | 0.320 → 0.305 | 1.715 → 1.230 | -28.3%       |
| paths   | fit    | restart | 2.905 → 2.445 | 4.280 → 3.800 | -11.2%       |
| media   | center | first   | 1.875 → 1.720 | 5.170 → 4.965 | -4.0%        |
| media   | center | memory  | 0.635 → 0.640 | 3.925 → 3.770 | -3.9%        |
| media   | center | restart | 1.890 → 1.735 | 5.155 → 4.990 | -3.2%        |
| media   | fit    | first   | 3.245 → 2.850 | 8.705 → 8.030 | -7.8%        |
| media   | fit    | memory  | 0.630 → 0.635 | 5.830 → 5.325 | -8.7%        |
| media   | fit    | restart | 3.250 → 2.825 | 8.715 → 8.060 | -7.5%        |

Index creation moved into model replacement. For the first full path
view, replacement took 0.260 → 0.380 ms while total time from the start
of the read through scene setup fell from 3.485 to 2.925 ms. A warm full
view reused the index and fixed layout, bringing that total to 0.340 ms
from 0.765 ms. The first full media view still spent 3.395 ms decoding
the PNG and poster. Video playback remains outside the timer.

The additional edit case opens a fresh package, checks that path 275 is
visible and times the first exact hit. The first drag sample includes
press and the first local index patch. The next column averages eleven
further samples, including release on the last one. Each sample, commit
and undo includes scene update, board draw and forced layout. Verification
checks the committed position and exact restored bytes outside these
intervals. The earlier JSON board benchmark also times serialization,
so its edit numbers are not directly comparable.

| View   | Exact hit     | First sample  | Further samples | Commit        | Undo          |
| ------ | ------------- | ------------- | --------------- | ------------- | ------------- |
| center | 0.125 → 0.125 | 0.065 → 0.065 | 0.029 → 0.033   | 0.100 → 0.075 | 0.030 → 0.035 |
| fit    | 0.115 → 0.115 | 0.100 → 0.105 | 0.059 → 0.060   | 0.155 → 0.110 | 0.050 → 0.050 |

| Operation            | Time            | Change |
| -------------------- | --------------- | ------ |
| 23 moves             | 64.185 → 61.575 | -4.1%  |
| Return to start      | 3.015 → 2.845   | -5.6%  |
| First save           | 3.715 → 3.750   | 0.9%   |
| Incremental save     | 1.320 → 1.305   | -1.1%  |
| Save with retirement | 1.620 → 1.615   | -0.3%  |

Commit time fell 25.0% at center and 29.0% at fit. The first patch must
detach shared index data. First samples, further samples and undo changed
by at most 0.005 ms in absolute terms. More samples would be needed to
separate small differences from timer granularity and run variation.
The 1,536-path sweep still peaked at 256 resident leaves and 196,608
control bytes. Both versions read 1,525,632 bytes after the initial view.
Save byte counts were unchanged at 518,839 for a full save and 64,718 for
a one-range edit. The save timings differ by at most 1.1%.

For 500 paths, WASM returned 76,804 bytes of fields and strings, down from
114,804 (−33.1%). The original file upload and the placed-frame output
are outside this count. WASM grew from 639,083 to 648,681 bytes (+1.5%),
or 247,753 to 252,299 bytes with gzip -9 (+1.8%).

### Stage 8 measurements

The baseline was `75cc41448a`. Both trees ran identical copies of
[the package benchmark](../../test/benchmarks/canvas/board.mjs) with their
own WASM builds on Apple M5 and Chromium 149.0.7827.55. Run
`node test/benchmarks/canvas/run.mjs --package` in each tree. After a smoke
warmup the run order was AB, BA, AB, BA, AB. Each run dropped one warmup
and kept nine samples. Cells show the median of five run medians in
milliseconds, baseline → stage 8.

The OPFS fixtures, 1280 × 720 viewport, cache states and timing boundaries
match the shared scene comparison. Both versions locate the edit target
by ID. The driver calls the pane's native preview when available and the
original sibling replacement otherwise. Ready includes layout and decoding
the visible media. The measurements exclude Electron window startup.

| Fixture | View   | Cache   | Read          | Through scene setup | Ready         | Ready change |
| ------- | ------ | ------- | ------------- | ------------------- | ------------- | ------------ |
| paths   | center | first   | 1.410 → 1.280 | 1.540 → 1.405       | 2.130 → 2.030 | -4.7%        |
| paths   | center | memory  | 0.405 → 0.400 | 0.430 → 0.415       | 1.005 → 0.975 | -3.0%        |
| paths   | center | restart | 1.450 → 1.285 | 1.600 → 1.415       | 2.130 → 1.960 | -8.0%        |
| paths   | fit    | first   | 2.705 → 2.490 | 3.165 → 2.895       | 4.135 → 3.895 | -5.8%        |
| paths   | fit    | memory  | 0.355 → 0.350 | 0.400 → 0.355       | 1.355 → 1.255 | -7.4%        |
| paths   | fit    | restart | 2.660 → 2.460 | 3.115 → 2.845       | 4.095 → 3.875 | -5.4%        |
| media   | center | first   | 1.985 → 1.725 | 2.215 → 1.880       | 5.275 → 5.085 | -3.6%        |
| media   | center | memory  | 0.780 → 0.670 | 0.825 → 0.695       | 4.055 → 3.870 | -4.6%        |
| media   | center | restart | 1.950 → 1.710 | 2.165 → 1.865       | 5.370 → 5.045 | -6.1%        |
| media   | fit    | first   | 3.290 → 2.745 | 3.780 → 3.120       | 8.855 → 7.895 | -10.8%       |
| media   | fit    | memory  | 0.755 → 0.700 | 0.815 → 0.720       | 5.780 → 5.425 | -6.1%        |
| media   | fit    | restart | 3.230 → 2.795 | 3.735 → 3.185       | 8.870 → 7.880 | -11.2%       |

The first sample includes the press. Further samples average the following
eleven updates through release. Commit and undo include forced layout.
The driver checks the exact pick, changed position and restored bytes.

| View   | Exact hit     | First sample  | First change | Further samples | Further change | Commit        | Undo          |
| ------ | ------------- | ------------- | ------------ | --------------- | -------------- | ------------- | ------------- |
| center | 0.130 → 0.105 | 0.095 → 0.050 | -47.4%       | 0.034 → 0.023   | -32.4%         | 0.090 → 0.050 | 0.030 → 0.025 |
| fit    | 0.115 → 0.095 | 0.115 → 0.070 | -39.1%       | 0.059 → 0.040   | -32.2%         | 0.115 → 0.070 | 0.050 → 0.040 |

| Operation            | Time            | Change |
| -------------------- | --------------- | ------ |
| 23 moves             | 64.855 → 61.170 | -5.7%  |
| Return to start      | 2.960 → 2.835   | -4.2%  |
| First save           | 3.885 → 4.050   | +4.2%  |
| Incremental save     | 1.440 → 1.475   | +2.4%  |
| Save with retirement | 1.840 → 1.780   | -3.3%  |

First samples took 39–47% less time and continued drag samples took
about 32% less. The first save took 0.165 ms longer and the incremental
save took 0.035 ms longer. These are local medians. Small changes,
especially near the timer resolution, can vary between runs.

Both 1,536-path sweeps peaked at 256 leaves and 196,608 control bytes and
read 1,525,632 bytes after opening. Both versions wrote 518,839 bytes on
the first save and 64,718 bytes on a single-range save. The save workload
starts with the same imported document in both trees.

For the 500-path fixture the archive field and string payload fell from
76,804 to 74,304 bytes. The draw query separately returns 88 bytes
per visible slot including ancestors. The release WASM module fell from
648,681 to 602,117 bytes (−7.2%), or 252,299 to 221,321 bytes with
`gzip -9n` (−12.3%). The module uses size optimization across the
canvas profile with the same link-time optimization.

The untimed `--board --smoke` comparison checks the native package and JSON
against the same SVG reference at center and fit. Opening, panning, preview,
commit and undo produced the same mean absolute pixel errors for the two
renderers, with no RGB channel difference above 128.

### Stage 9 measurements

The comparison uses `dd54bfc065` as the parent. It includes the interaction
tools added after stage 8. Both trees used the same [benchmark modules](../../test/benchmarks/canvas/board.mjs)
and built their own WASM on Apple M5 with Chromium 149.0.7827.55.
Run `node test/benchmarks/canvas/run.mjs --package` and
`node test/benchmarks/canvas/run.mjs --complex` in each tree.
After smoke warmups, the run order was AB, BA, AB, BA, AB.
The tables report the median of five run medians in milliseconds,
parent → stage 9. Each run kept nine samples after warmup.

The new complex workload places 500 compound paths in five rotated,
scaled groups inside a vertical auto-layout stack and a rotated clip.
The linked variant connects two different groups with an arrow.
The timer starts with the ASH4 blocks in memory, includes digest checks
and ends after the first forced SVG layout. Model includes scene setup.
Selection includes the ID lookup and hit test. Pan measures twelve
160-pixel moves. Each iteration checks that the saved content is unchanged.

| Layout | Decode        | Model         | Draw          | Open          | Open change | Select        | Pan           |
| ------ | ------------- | ------------- | ------------- | ------------- | ----------- | ------------- | ------------- |
| Nested | 1.890 → 1.870 | 0.735 → 0.720 | 0.565 → 0.630 | 3.315 → 3.270 | -1.4%       | 0.140 → 0.150 | 2.045 → 2.125 |
| Linked | 1.920 → 1.850 | 2.725 → 0.835 | 0.600 → 0.590 | 5.245 → 3.265 | -37.8%      | 0.120 → 0.125 | 2.015 → 1.930 |

The original package workload uses the same OPFS fixtures and camera
positions as stage 8. Ready includes decoding visible media. The save
workload imports the original document, saves it, moves one path twice
and verifies each committed package against the writer.

| Operation            | Time            | Change |
| -------------------- | --------------- | ------ |
| First save           | 4.060 → 3.390   | -16.5% |
| Incremental save     | 1.540 → 1.280   | -16.9% |
| Save with retirement | 1.860 → 1.600   | -14.0% |
| 23 moves             | 65.145 → 63.165 | -3.0%  |
| Return to start      | 2.995 → 2.885   | -3.7%  |

| Fixture | View   | First ready   | Memory ready  | Restart ready |
| ------- | ------ | ------------- | ------------- | ------------- |
| Paths   | Center | 2.090 → 2.160 | 1.020 → 1.070 | 2.145 → 2.155 |
| Paths   | Fit    | 4.045 → 4.060 | 1.305 → 1.375 | 4.100 → 4.125 |
| Media   | Center | 5.510 → 5.175 | 4.075 → 4.120 | 5.530 → 5.195 |
| Media   | Fit    | 8.725 → 8.350 | 5.825 → 5.775 | 8.805 → 8.845 |

| View   | Exact hit     | First drag    | Further samples | Commit        | Undo          |
| ------ | ------------- | ------------- | --------------- | ------------- | ------------- |
| Center | 0.115 → 0.110 | 0.060 → 0.050 | 0.023 → 0.023   | 0.060 → 0.055 | 0.025 → 0.025 |
| Fit    | 0.100 → 0.095 | 0.085 → 0.080 | 0.043 → 0.043   | 0.080 → 0.075 | 0.040 → 0.040 |

The linked board spent 1.890 ms less in model and scene setup. The
unlinked board opened 0.045 ms faster overall, while its first draw took
0.065 ms longer. On independent path boards, memory reopen increased
by 0.050 ms at center and 0.070 ms at fit. Continued drag costs were
unchanged. First and incremental saves improved by 16.5% and 16.9%.

Both builds wrote 518,839 bytes across nine blocks and the manifest on
first save, then 64,718 bytes with one replacement block per edit. The
1,536-path sweep still read 1,525,632 bytes, with at most 256 resident
leaves and 196,608 control bytes. The 500-path field and string payload
remained 74,304 bytes. The WASM module grew from 650,489 to 654,069 bytes
(+0.55%) and from 235,219 to 236,559 bytes with `gzip -9n` (+0.57%).
The untimed `--board --smoke` SVG comparison found no RGB channel
difference above 128 across the mixed fixture and 20 board states.
Small changes close to the timer resolution can vary between runs.

### Stage 10 measurements

The parent was `b9437ead11`. Both worktrees used identical
[benchmark code](../../test/benchmarks/canvas/board.mjs) and separate
WASM builds on Apple M5, macOS and Chromium 149.0.7827.55. Run
`node test/benchmarks/canvas/run.mjs` once each with `--package`,
`--complex` and `--bindings`. After a smoke warmup, the run order was
AB, BA, AB, BA, AB. The tables show the median of the five run medians
in milliseconds, stage 9 → stage 10. Each run kept nine samples after
warmup. These local timings include normal background activity. Changes
of a few hundredths of a millisecond can vary between runs.

The original package and complex workloads retain their cameras and timing
boundaries. Draw includes the first forced SVG layout. Open also includes
digest checks, decoding, model replacement and scene setup. Selection
includes looking up one nested ID and an exact hit. The additional bound
grid uses the same 500 paths, five groups and arrow, with an implicit row
per group. A chain of 64 variables controls the row gap. The edit timer
includes switching the outer frame's mode, resolving the grid, updating
the connector and committing the edit. Checks outside the timer require
the new gap, a changed route and byte-identical content after undo.

| Layout     | Decode        | Model         | Draw          | Draw change | Open          | Open change | Select        | Pan           |
| ---------- | ------------- | ------------- | ------------- | ----------- | ------------- | ----------- | ------------- | ------------- |
| Nested     | 1.775 → 1.885 | 0.680 → 0.675 | 0.485 → 0.475 | -2.1%       | 2.925 → 3.035 | +3.8%       | 0.140 → 0.170 | 1.920 → 1.950 |
| Linked     | 1.800 → 1.835 | 0.805 → 0.790 | 0.505 → 0.485 | -4.0%       | 3.130 → 3.100 | -1.0%       | 0.120 → 0.140 | 1.880 → 1.930 |
| Bound grid | 2.210 → 2.405 | 1.010 → 0.945 | 0.560 → 0.540 | -3.6%       | 3.825 → 3.875 | +1.3%       | 0.135 → 0.155 | 1.305 → 1.315 |

The bound grid mode change took 0.340 → 0.355 ms (+4.4%).

| Fixture | View   | First ready   | Memory ready  | Memory change | Restart ready |
| ------- | ------ | ------------- | ------------- | ------------- | ------------- |
| Paths   | Center | 1.905 → 1.925 | 0.880 → 0.505 | -42.6%        | 1.870 → 1.880 |
| Paths   | Fit    | 3.770 → 3.860 | 1.210 → 0.480 | -60.3%        | 3.690 → 3.800 |
| Media   | Center | 4.990 → 4.910 | 3.790 → 1.815 | -52.1%        | 4.980 → 4.960 |
| Media   | Fit    | 7.730 → 7.885 | 5.335 → 1.800 | -66.3%        | 7.830 → 7.885 |

| View   | Exact hit     | First drag    | Further samples | Commit        | Undo          |
| ------ | ------------- | ------------- | --------------- | ------------- | ------------- |
| Center | 0.100 → 0.100 | 0.050 → 0.050 | 0.022 → 0.024   | 0.045 → 0.055 | 0.025 → 0.025 |
| Fit    | 0.095 → 0.100 | 0.070 → 0.065 | 0.040 → 0.040   | 0.065 → 0.065 | 0.040 → 0.040 |

| Operation            | Time            | Change |
| -------------------- | --------------- | ------ |
| First save           | 3.240 → 3.255   | +0.5%  |
| Incremental save     | 1.195 → 1.190   | -0.4%  |
| Save with retirement | 1.520 → 1.535   | +1.0%  |
| 23 moves             | 60.365 → 59.910 | -0.8%  |
| Return to start      | 2.760 → 2.750   | -0.4%  |

First draw decreased by 0.010 ms on the nested scene and by 0.020 ms on
both linked scenes. Nested decode took 0.110 ms longer and the complete
nested open increased 3.8%. The linked scene opened 1.0% faster. The bound
grid spent 0.065 ms less in model setup but needed another 0.195 ms to
decode. Selection includes the first on-demand ancestor lookup, which the
painter previously triggered. It took an extra 0.020–0.030 ms.

Memory reopen for paths fell 42.6% at center and 60.3% at fit. This
measures an immediate reopen on a warm cache. The weak surface can be
collected between opens. A new cache and a different camera do not get
that reuse. Independent path first opens still took another 0.020 ms at
center and 0.090 ms at fit. The extra browser check kept one pane live,
closed a second and reopened it. The old and new canvases matched pixel
for pixel, and a drag in the new pane left the live pane unchanged.

The path workload still wrote 518,839 bytes on the first save and 64,718
on a one-range edit. The pan sweep read 1,525,632 bytes, peaking at 256
resident leaves and 196,608 control bytes. The untimed `--board --smoke`
comparison checked the mixed scene and 20 board states against SVG. No
RGB channel error exceeded 128. The drag rebuilt zero paths and repainted
one fill.

The canvas build retains the size-optimized release profile and limits
inlining in the final link-time optimization pass. This keeps the codec
on its original optimization level. The browser module shrank from
654,069 to 635,776 bytes (−2.8%), or from 236,559 to 235,167 bytes with
`gzip -9n` (−0.6%). Both counts include all three solvers.

### Stage 11 measurements

The comparison uses stage 10 (`837854d570`) and the same unmodified
[board harness](../../test/benchmarks/canvas/board.mjs) on Apple M5, macOS
and Chromium 149.0.7827.55. Each worktree loaded its own release WASM.
Run `node test/benchmarks/canvas/run.mjs` with each of `--package`,
`--complex` and `--bindings`. Both trees ran a smoke warmup, followed by
five pairs in AB, BA, AB, BA, AB order. Each value is the median of five
run medians, in milliseconds, with nine measured samples per run.

The workload and timing boundaries match stage 10. Open runs from the
first block request through the forced SVG layout. The mode edit includes
the command, resolving a grid gap through 64 variables, updating the
arrow and committing the history entry. The harness checks the new gap,
a changed arrow and byte-identical undo outside the timed region.

| Layout     | Decode        | Model         | Draw          | Open          | Open change | Select        | Pan           |
| ---------- | ------------- | ------------- | ------------- | ------------- | ----------- | ------------- | ------------- |
| Nested     | 1.875 → 1.280 | 0.695 → 0.565 | 0.510 → 0.570 | 3.100 → 2.400 | -22.6%      | 0.170 → 0.170 | 2.030 → 2.055 |
| Linked     | 1.900 → 1.305 | 0.820 → 0.615 | 0.510 → 0.560 | 3.180 → 2.480 | -22.0%      | 0.145 → 0.145 | 1.935 → 1.970 |
| Bound grid | 2.385 → 1.795 | 0.955 → 0.740 | 0.575 → 0.570 | 3.915 → 3.145 | -19.7%      | 0.155 → 0.155 | 1.355 → 1.335 |

The bound grid mode change took 0.360 → 0.205 ms (-43.1%).

| Fixture | View   | First ready   | Memory ready  | Memory change | Restart ready |
| ------- | ------ | ------------- | ------------- | ------------- | ------------- |
| Paths   | Center | 2.010 → 1.885 | 0.600 → 0.565 | -5.8%         | 1.995 → 1.825 |
| Paths   | Fit    | 3.965 → 3.265 | 0.520 → 0.525 | +1.0%         | 3.950 → 3.225 |
| Media   | Center | 5.110 → 4.895 | 1.925 → 1.935 | +0.5%         | 5.105 → 4.755 |
| Media   | Fit    | 8.065 → 7.300 | 1.885 → 1.895 | +0.5%         | 8.140 → 7.375 |

| View   | Exact hit     | First drag    | Further samples | Commit        | Undo          |
| ------ | ------------- | ------------- | --------------- | ------------- | ------------- |
| Center | 0.105 → 0.110 | 0.055 → 0.055 | 0.025 → 0.025   | 0.055 → 0.060 | 0.030 → 0.030 |
| Fit    | 0.105 → 0.100 | 0.080 → 0.085 | 0.041 → 0.041   | 0.070 → 0.075 | 0.040 → 0.040 |

| Operation            | Time            | Change |
| -------------------- | --------------- | ------ |
| First save           | 3.260 → 3.350   | +2.8%  |
| Incremental save     | 1.215 → 1.230   | +1.2%  |
| Save with retirement | 1.550 → 1.600   | +3.2%  |
| 23 moves             | 60.920 → 57.115 | -6.2%  |
| Return to start      | 2.780 → 2.520   | -9.4%  |

Both requested operations improved in every pair. The five nested open
medians ranged from 3.005 to 3.135 ms on stage 10 and 2.250 to 2.605 ms
on stage 11. The mode switch ranged from 0.350 to 0.400 ms and 0.200 to
0.285 ms respectively. The nested scene saved 0.595 ms in decode and
0.130 ms in model setup. Each column is a separate median.

First draw alone took another 0.060 ms on nested boards and 0.050 ms
on linked boards. Selection was unchanged for all three cases. First save
took an extra 0.090 ms and the incremental save an extra 0.015 ms. Both
versions wrote 518,839 bytes for the full package and 64,718 bytes for
one changed range. The pan sweep read 1,525,632 bytes with a maximum
of 256 resident leaves. Differences of a few hundredths of a millisecond
may vary with background activity.

The new reader and a lower canvas inlining threshold yielded 637,902
WASM bytes, up from 635,776 (+0.33%). The corresponding `gzip -9n`
sizes were 235,167 and 236,689 bytes (+0.65%). The untimed
`--board --smoke` run checked 21 board states against SVG, including
the mixed scene. No RGB channel difference exceeded 128. The drag built
zero paths and repainted one fill. Reopening a detached surface preserved
the pixels and kept the other pane independent.

### Stage 12 measurements

Stage 11 (`0c7a9f2378`) and stage 12 used identical benchmark files
and separate release builds on Apple M5, macOS and Chromium 149.0.7827.55.
Run `node test/benchmarks/canvas/run.mjs` once per flag with `--package`,
`--complex`, `--bindings` and `--ranges`. Both worktrees ran a smoke warmup
before five pairs in AB, BA, AB, BA, AB order. Each timing below is in
milliseconds and reports the median of five run medians with nine measured
samples per run unless noted. Each column has its own median.

The original complex tests still decode the entire package, render the
center camera, force SVG layout, hit a nested target and move the camera
12 times. The linked and bound cases include an arrow between groups.
The binding command changes a grid gap through 64 variables, checks the
rerouted arrow and verifies byte-identical undo.

| Layout     | Decode        | Model         | Draw          | Draw change | Open          | Select        | 12 pans       |
| ---------- | ------------- | ------------- | ------------- | ----------- | ------------- | ------------- | ------------- |
| Nested     | 1.275 → 1.370 | 0.570 → 0.580 | 0.525 → 0.180 | -65.7%      | 2.330 → 2.105 | 0.170 → 0.165 | 2.030 → 0.625 |
| Linked     | 1.285 → 1.365 | 0.600 → 0.615 | 0.510 → 0.205 | -59.8%      | 2.445 → 2.170 | 0.145 → 0.145 | 1.945 → 0.565 |
| Bound grid | 1.795 → 1.885 | 0.755 → 0.780 | 0.585 → 0.240 | -59.0%      | 3.140 → 2.930 | 0.155 → 0.165 | 1.325 → 0.575 |

The bound mode edit took 0.220 → 0.200 ms.

The additional `--ranges` run uses the same scenes and center camera
through the package file reader. A memory-backed file service counts
actual block bytes. The timing includes hashing and rendering, excludes
manifest I/O and has no simulated disk latency. The camera moves 3,450
world units along the rotated stack, then returns. The harness rejects
repeat reads and checks the complete serialized file after hydration.

| Layout     | Initial blocks | Initial bytes     | Open          | Change | Pan and load  | Extra bytes | Total bytes       |
| ---------- | -------------- | ----------------- | ------------- | ------ | ------------- | ----------- | ----------------- |
| Nested     | 1 → 7          | 518,272 → 126,856 | 2.330 → 0.840 | -63.9% | 0.445 → 0.855 | 0 → 98,392  | 518,272 → 520,424 |
| Linked     | 1 → 8          | 519,088 → 127,800 | 2.435 → 1.010 | -58.5% | 0.435 → 0.905 | 0 → 98,392  | 519,088 → 521,368 |
| Bound grid | 2 → 8          | 535,264 → 143,976 | 2.655 → 1.210 | -54.4% | 0.700 → 1.395 | 0 → 161,960 | 535,264 → 537,544 |

The first nested draw on a fresh page, before any compatible surface
existed, took 4.315 → 4.375 ms. The corresponding first open
took 8.925 → 7.660 ms. These are medians of just the first
sample in each of five processes. The warm draw timings above can reuse
a detached backing store. A pan into unread geometry pays for fetching,
validating and merging the new runs. A full read pays for additional
block headers and dictionaries.

| Operation             | Time          | Change | Bytes written     | Block writes |
| --------------------- | ------------- | ------ | ----------------- | ------------ |
| First save            | 3.290 → 3.105 | -5.6%  | 518,839 → 518,839 | 9 → 9        |
| Incremental save      | 1.260 → 0.840 | -33.3% | 64,718 → 1,231    | 1 → 0        |
| Next incremental save | 1.565 → 0.820 | -47.6% | 64,718 → 1,231    | 1 → 0        |

The OPFS save timer includes the native snapshot and conditional manifest
commit. The harness reopens and checks every saved file. The third save
previously collected a retired block. In stage 12 it updates the same
span again, so no block is eligible for collection.

| Fixture | View   | First ready   | Memory ready  | Restart ready |
| ------- | ------ | ------------- | ------------- | ------------- |
| Paths   | Center | 1.840 → 1.940 | 0.560 → 0.550 | 1.835 → 1.895 |
| Paths   | Fit    | 3.210 → 3.220 | 0.490 → 0.535 | 3.230 → 3.285 |
| Media   | Center | 5.010 → 4.785 | 1.970 → 1.855 | 4.875 → 4.760 |
| Media   | Fit    | 7.290 → 7.315 | 1.960 → 1.815 | 7.440 → 7.260 |

| View   | Exact hit     | First drag    | Further samples | Commit        | Undo          |
| ------ | ------------- | ------------- | --------------- | ------------- | ------------- |
| Center | 0.105 → 0.110 | 0.050 → 0.065 | 0.025 → 0.025   | 0.055 → 0.060 | 0.030 → 0.030 |
| Fit    | 0.105 → 0.105 | 0.070 → 0.075 | 0.040 → 0.042   | 0.070 → 0.075 | 0.040 → 0.040 |

The 23-move sweep took 57.590 → 58.420 ms. Returning to the
start took 2.500 → 2.515 ms. Both versions read
1,525,632 bytes and peaked at 256
resident leaves and 196,608 control bytes.

The canvas release profile uses size optimization across dependencies
and retains the explicit LTO inlining budget. The WASM module fell from
637,902 to 629,031 bytes (-1.4%). With `gzip -9n` it fell from 236,689
to 233,533 bytes (-1.3%). The full decode cost increased by 0.080–0.095 ms.
The center path board took 0.100 ms longer on first ready and the fit
view took 0.045 ms longer on an in-memory reopen. These timings include
browser scheduling and can vary across runs.

The untimed `--board --smoke` check retained all 21 comparisons against
SVG and added two rotated nested comparisons against separate canvas
layers. No channel difference above 128 occurred in any comparison.
The two nested mean channel differences were 0.0086 and 0.0075. The drag
built zero paths and repainted one fill. Reopening a detached board
preserved its pixels without sharing a live surface.

### Stage 13 measurements

Stage 12 on `f0b0d0f20e` and stage 13 ran the same harness in two
worktrees on Apple M5, macOS and Chromium 149.0.7827.55. Each used its
own release WASM. Run `node test/benchmarks/canvas/run.mjs` once per flag
with `--package`, `--complex`, `--bindings`, `--ranges` and `--prefetch`.
After a smoke warmup, the five pairs ran in AB, BA, AB, BA, AB order.
Times are milliseconds, before → after. Each column uses the median of
five run medians with nine timed samples per run, except the fresh page
measurements which use only the first nested sample in each process.

The first draw on a fresh page in `--ranges` took 4.295 → 2.380 ms
(-44.6%). Open through that draw took 7.625 → 5.750 ms
(-24.6%). Both include forced SVG layout. The block-level board
avoids resolving inline font metrics on the otherwise empty page. The
editor also positions the board absolutely, so the fresh page saving
does not estimate the startup time of an entire editor window.

The original `--ranges` test jumps 3,450 world units with no prior motion
sample. It measures fetching, checking and merging missing blocks, updating
the model and scene, painting and forcing layout. The file service counts
actual block bytes in memory and excludes manifest I/O and disk latency.
The first read, jump and complete file byte counts stayed identical.

| Layout     | First bytes | Warm open     | Jump          | Change | Jump bytes | Total bytes |
| ---------- | ----------- | ------------- | ------------- | ------ | ---------- | ----------- |
| Nested     | 126,856     | 0.870 → 0.860 | 0.865 → 0.590 | -31.8% | 98,392     | 520,424     |
| Linked     | 127,800     | 0.965 → 1.075 | 0.905 → 0.630 | -30.4% | 98,392     | 521,368     |
| Bound grid | 143,976     | 1.255 → 1.345 | 1.405 → 0.770 | -45.2% | 161,960    | 537,544     |

Warm sparse opens took an extra 0.110 ms for the linked board and
0.090 ms for the bound grid. All three jumps improved over stage 12.
They still cost more than the earlier stage 11 jumps with all geometry
already resident.

The additional `--prefetch` case supplies a 170-unit movement over 12 ms
and then advances 1,700 units along the same axis. It explicitly waits for
advance work to finish before measuring demand. This isolates a completed
prediction. Advance time includes the snapshot and all speculative work.
Combined time sums the two intervals per sample before taking medians.
Both revisions read 98,392 additional bytes for each scene. Stage 13 read
all of them ahead of demand. Both range tests reject repeated reads on
return and check byte-identical serialization after full hydration.
A change of direction can waste a speculative transfer. These figures
measure the selected trajectory and do not predict a hit rate.

| Layout     | Advance       | Demand        | Demand change | Combined      | Combined change |
| ---------- | ------------- | ------------- | ------------- | ------------- | --------------- |
| Nested     | 0.000 → 0.310 | 0.880 → 0.335 | -61.9%        | 0.880 → 0.665 | -24.4%          |
| Linked     | 0.000 → 0.270 | 0.905 → 0.370 | -59.1%        | 0.905 → 0.645 | -28.7%          |
| Bound grid | 0.000 → 0.270 | 1.215 → 0.320 | -73.7%        | 1.220 → 0.590 | -51.6%          |

The complete package cases retain the original selection, twelve pans and
bound mode change with connector and undo checks.

| Layout     | Decode        | Model         | Draw          | Open          | Select        | 12 pans       |
| ---------- | ------------- | ------------- | ------------- | ------------- | ------------- | ------------- |
| Nested     | 1.405 → 1.415 | 0.585 → 0.575 | 0.205 → 0.175 | 2.240 → 2.160 | 0.170 → 0.165 | 0.630 → 0.620 |
| Linked     | 1.410 → 1.385 | 0.625 → 0.620 | 0.215 → 0.200 | 2.275 → 2.250 | 0.140 → 0.145 | 0.580 → 0.575 |
| Bound grid | 1.900 → 1.935 | 0.740 → 0.755 | 0.250 → 0.245 | 2.965 → 3.005 | 0.165 → 0.165 | 0.555 → 0.565 |

The bound mode change took 0.185 → 0.205 ms. The OPFS package tests
include media decoding and check the contents of saved files.

| Fixture | View   | First ready   | Memory ready  | Restart ready |
| ------- | ------ | ------------- | ------------- | ------------- |
| Paths   | Center | 1.855 → 1.890 | 0.545 → 0.545 | 1.830 → 1.795 |
| Paths   | Fit    | 3.210 → 3.230 | 0.520 → 0.540 | 3.185 → 3.335 |
| Media   | Center | 4.775 → 4.860 | 1.915 → 1.915 | 4.670 → 4.675 |
| Media   | Fit    | 7.225 → 7.310 | 1.845 → 1.835 | 7.320 → 7.380 |

| View   | Exact hit     | First drag    | Further samples | Commit        | Undo          |
| ------ | ------------- | ------------- | --------------- | ------------- | ------------- |
| Center | 0.110 → 0.115 | 0.060 → 0.065 | 0.025 → 0.025   | 0.060 → 0.060 | 0.030 → 0.030 |
| Fit    | 0.105 → 0.105 | 0.085 → 0.075 | 0.042 → 0.042   | 0.080 → 0.080 | 0.040 → 0.040 |

| Save             | Time          | Bytes written | Block writes |
| ---------------- | ------------- | ------------- | ------------ |
| First            | 3.120 → 3.095 | 518,839       | 9            |
| Incremental      | 0.850 → 0.835 | 1,231         | 0            |
| Next incremental | 0.830 → 0.815 | 1,231         | 0            |

The 23-move sweep took 59.290 → 59.910 ms and the return took
2.555 → 2.605 ms. Both versions read 1,525,632 bytes and peaked at
256 resident leaves and 196,608 control bytes. The release WASM
grew from 629,031 to 635,201 bytes (+1.0%) and from 233,533 to 235,774
bytes with `gzip -9n` (+1.0%). The separate `--board --smoke` check
found no channel difference above 128 in any of 23 comparisons and
confirmed detached surface reuse.

### Stage 14 measurements

Stage 13 (`5809d747ca`) and stage 14 used the same board fixtures,
browser driver and unmodified timing boundaries on Apple M5, macOS and
Chromium 149.0.7827.55. Both used their own release WASM. The command
was `node test/benchmarks/canvas/run.mjs` with one of `--package`,
`--complex`, `--bindings`, `--ranges` or `--prefetch`. After a smoke
warmup the pairs alternated AB, BA, AB, BA, AB. Stage 11 (`fda7ecf4c7`)
also ran the same `--ranges` driver after each pair with its own WASM.
Times in milliseconds are medians of five run medians, nine samples per
run. Arrows show stage 13 → stage 14.

The unpredicted jump moves 3,450 world units. It includes reads from
the in-memory file service, digest checks, model and scene replacement,
drawing and forced SVG layout. Manifest I/O and disk latency are outside
the measurement. Stage 11 had the entire file resident and read zero
bytes during the jump. The byte counts below are identical for stages
13 and 14.

| Layout     | Warm open              | Jump                   | Stage 11 jump | First bytes | Jump bytes | Total bytes |
| ---------- | ---------------------- | ---------------------- | ------------- | ----------- | ---------- | ----------- |
| Nested     | 0.990 → 0.790 (-20.2%) | 0.625 → 0.435 (-30.4%) | 0.440         | 126,856     | 98,392     | 520,424     |
| Linked     | 1.080 → 0.850 (-21.3%) | 0.615 → 0.430 (-30.1%) | 0.435         | 127,800     | 98,392     | 521,368     |
| Bound grid | 1.280 → 1.070 (-16.4%) | 0.745 → 0.500 (-32.9%) | 0.710         | 143,976     | 161,960    | 537,544     |

The nested and linked jumps were within 0.005 ms of the resident
control. Their five run medians ranged from 0.415 to 0.490 ms and
0.425 to 0.455 ms, respectively. Both ranges overlap stage 11, so
these results support parity. The grid fell from 0.710 ms resident
to 0.500 ms with demand reads. Stage 11 read 518,272, 519,088 and
535,264 bytes on open, respectively. Stage 14 read about a quarter
of those bytes up front. A slower file service can increase the cost
of a miss.

On a fresh page the first nested draw took 2.450 → 2.215 ms and
open through that draw took 5.865 → 5.385 ms. These figures use only
the first nested sample in each of the five processes per revision.

With a 170-unit move over 12 ms followed by a 1,700-unit pan,
`--prefetch` waits for the prediction to complete. Both revisions
fetched all 98,392 additional bytes in advance for each layout and
read zero on demand. The combined interval includes speculative work.
Both range cases check for duplicate reads on return and compare full
serialization after hydration.

| Layout     | Advance       | Demand        | Combined      |
| ---------- | ------------- | ------------- | ------------- |
| Nested     | 0.300 → 0.240 | 0.325 → 0.215 | 0.635 → 0.455 |
| Linked     | 0.275 → 0.220 | 0.355 → 0.205 | 0.625 → 0.430 |
| Bound grid | 0.270 → 0.215 | 0.325 → 0.210 | 0.595 → 0.435 |

Complete opens exercise the same selection, twelve pans and bound mode
switch. The mode switch took 0.195 → 0.210 ms, with
connector routing and undo checked outside the timing interval.

| Layout     | Decode        | Model         | Draw          | Open          | Select        | 12 pans       |
| ---------- | ------------- | ------------- | ------------- | ------------- | ------------- | ------------- |
| Nested     | 1.420 → 1.215 | 0.600 → 0.300 | 0.240 → 0.160 | 2.290 → 1.740 | 0.170 → 0.170 | 0.610 → 0.570 |
| Linked     | 1.415 → 1.220 | 0.655 → 0.295 | 0.235 → 0.200 | 2.320 → 1.700 | 0.145 → 0.145 | 0.590 → 0.555 |
| Bound grid | 1.845 → 1.685 | 0.745 → 0.380 | 0.245 → 0.265 | 2.880 → 2.320 | 0.160 → 0.165 | 0.555 → 0.530 |

The OPFS package cases include media decoding and read back every save.

| Fixture | View   | First ready   | Memory ready  | Restart ready |
| ------- | ------ | ------------- | ------------- | ------------- |
| Paths   | Center | 1.920 → 1.755 | 0.580 → 0.525 | 1.915 → 1.700 |
| Paths   | Fit    | 3.445 → 2.970 | 0.590 → 0.520 | 3.375 → 2.915 |
| Media   | Center | 4.770 → 4.965 | 1.955 → 2.065 | 4.800 → 4.850 |
| Media   | Fit    | 7.435 → 7.315 | 1.850 → 1.955 | 7.420 → 7.255 |

| View   | Exact hit     | First drag    | Further samples | Commit        | Undo          |
| ------ | ------------- | ------------- | --------------- | ------------- | ------------- |
| Center | 0.110 → 0.110 | 0.055 → 0.055 | 0.025 → 0.023   | 0.060 → 0.055 | 0.030 → 0.025 |
| Fit    | 0.105 → 0.105 | 0.070 → 0.075 | 0.041 → 0.040   | 0.075 → 0.075 | 0.040 → 0.040 |

| Save             | Time          | Bytes written | Block writes |
| ---------------- | ------------- | ------------- | ------------ |
| First            | 3.135 → 3.065 | 518,839       | 9            |
| Incremental      | 0.830 → 0.825 | 1,231         | 0            |
| Next incremental | 0.790 → 0.795 | 1,231         | 0            |

The 23-move sweep took 59.250 → 56.410 ms and the return took
2.600 → 2.465 ms. Both builds read 1,525,632 bytes and
peaked at 256 resident leaves and 196,608 control bytes.

Media reopens from memory took 0.105–0.110 ms longer. The center
media first open added 0.195 ms. The mode edit added 0.015 ms,
with overlapping run ranges of 0.185–0.250 and 0.170–0.210 ms.
The bound grid full draw added 0.020 ms even as full open fell by
0.560 ms. These substeps include browser scheduling.

The size-optimized build uses a 28-unit LTO inlining threshold for
canvas. Release WASM shrank from 635,201 to 624,434 bytes (-1.7%) and
from 235,774 to 233,171 bytes with `gzip -9n` (-1.1%). The separate
`--board --smoke` run found no channel difference above 128 across
23 comparisons and confirmed reuse of a detached surface.

## Earlier v3 package reads

The previous cache sped up repeat parsing but the file service still read and
hashed the full JSON source and every movie on every open. That cost dominated
the first screen even with all 500 paths visible. The new
[package codec](../../src/ash/sessions/contrib/canvas/common/storage/canvasPackage.ts)
stores the geometry the reader needs. The catalog reads only a small v3
directory. A model open verifies its blocks, reconstructs the object table,
and passes the aligned numeric controls to the existing Rust writer. Contiguous
controls use one typed view up to the WASM boundary. The transfer into WASM
and construction of the picking index still take place.

### Earlier v3 file contract

- `manifest.json` names immutable `blocks/<sha256>` by digest and length.
  The [file adapter](../../src/ash/sessions/contrib/canvas/browser/storage/canvasPackageFiles.ts)
  writes the blocks and media before conditionally replacing the directory
  against its exact disk revision. A failed save leaves the previous revision
  readable. Superseded blocks remain on disk. The writer still encodes from
  a pinned v2 snapshot, so these measurements do not cover save performance.
- A body starts with `ASH3`, then three little-endian 32-bit lengths for
  UTF-8 metadata bytes, object count and number of control doubles. The v2
  object table omits frame coordinates and packed anchors. Eight-byte aligned
  little-endian doubles store x, y, width, height and rotation in table order.
  Ordinary path controls occupy separate blocks of up to 512 KiB in tree order.
  The reader checks hashes, sizes, schema and geometry before model construction.
  The directory is limited to 128 Ki characters and its blocks to 256 MiB total.
- Independent decks of at least 64 Ki characters and 2–129 frames retain
  the first slide, cover and editable frame metadata in the root. Selecting
  another slide requests just its body. Resolving children across undo roots
  preserves edits to the frame. Linked decks, shared resources and a single
  continuous board load their full graph for validation and synchronous
  picking. Viewport culling limits drawing on a board, not its initial reads.
- Images and video posters load for the first screen. Original movies load
  with digest verification on demand for playback, copying, saving or export.
  File import is independent of reopening a saved package. Existing v1 JSON
  imports and v2 packages open without migration writes. New saves use v3.
  Portable snapshots and tool input retain the JSON contract.

### Matched file-to-board runs

Run `node test/benchmarks/canvas/run.mjs --package` with FFmpeg and libvpx.
Copy the same [harness](../../test/benchmarks/canvas/board.mjs) and other
benchmark modules into a clean tree at `36e1aca97d`. Each tree builds its own
WASM. The runs used an Apple M5 and Chromium 149.0.7827.55. After a smoke run
in each tree, five pairs alternated which revision ran first. Each run used
a fresh browser with one warmup and nine timed iterations per view. The table
shows the median of the five run medians, in milliseconds, before → after.

The center view contains 32 paths before overscan. Fit shows all 500. Media
adds a PNG and a three-second 1280×720 WebM with a PNG poster in both views.
Each iteration creates a model, scene and board. First clears the document
cache, memory reuses it, and restart recreates the cache and reconnects to
IndexedDB in the same browser. This allows the old persistent cache to hit.
The test does not restart Chromium or flush OS disk caches.

Read includes real origin-private filesystem reads, content revisions,
validation and media transfers. Replace measures model replacement. Ready
includes both, scene indexing, board draw, forced SVG layout and decoding
both displayed image URLs. Timings exclude fixture preparation, startup,
desktop IPC, compositor presentation, idle writes and video playback. After
timing, each sample checks the exact Rust snapshot, empty undo history,
initial video read count and the digest of the requested movie.

| Fixture | View   | Cache   | Read          | Replace       | Ready          | Ready reduction |
| ------- | ------ | ------- | ------------- | ------------- | -------------- | --------------- |
| paths   | center | first   | 5.495 → 2.480 | 1.665 → 1.615 | 8.105 → 5.015  | 38.1%           |
| paths   | center | memory  | 2.010 → 0.405 | 0.375 → 0.315 | 3.230 → 1.485  | 54.0%           |
| paths   | center | restart | 3.930 → 2.355 | 1.645 → 1.590 | 6.405 → 4.870  | 24.0%           |
| paths   | fit    | first   | 5.100 → 2.220 | 1.585 → 1.525 | 7.945 → 5.020  | 36.8%           |
| paths   | fit    | memory  | 2.025 → 0.390 | 0.365 → 0.275 | 3.695 → 1.890  | 48.8%           |
| paths   | fit    | restart | 3.560 → 2.235 | 1.580 → 1.525 | 6.315 → 5.030  | 20.3%           |
| media   | center | first   | 8.140 → 2.765 | 1.770 → 1.600 | 13.700 → 8.145 | 40.5%           |
| media   | center | memory  | 3.465 → 0.795 | 0.390 → 0.315 | 7.595 → 4.580  | 39.7%           |
| media   | center | restart | 5.345 → 2.745 | 1.655 → 1.610 | 10.815 → 8.045 | 25.6%           |
| media   | fit    | first   | 8.005 → 2.625 | 1.695 → 1.595 | 15.230 → 9.720 | 36.2%           |
| media   | fit    | memory  | 3.390 → 0.780 | 0.385 → 0.340 | 9.230 → 6.465  | 30.0%           |
| media   | fit    | restart | 5.360 → 2.710 | 1.615 → 1.590 | 12.410 → 9.770 | 21.3%           |

First and restart read 1,878,702 → 532,797 bytes for paths and
3,020,205 → 546,434 for media. Memory reopens read 301 and 12,322 bytes
respectively, down from the same baseline totals. In the full media view,
first read saved 5.380 ms and model replacement saved 0.100 ms. The remaining
cost includes about 4 ms to decode the image and poster. WASM size was
unchanged at 606,843 bytes, or 235,500 bytes with gzip -9.

## Earlier JSON first open and reopen

The [catalog](../../src/ash/sessions/contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.ts)
and [working copy](../../src/ash/sessions/contrib/canvasEditor/browser/workingCopy/canvasWorkingCopy.ts)
used to parse the same revision independently. On each open the model then
copied the anchors back into numbers for Rust. Placing a nested path copied
the entire shape even when drawing only needed its frame. An instrumented
first open of the 500-path fixture put about 2.0 ms in JSON parsing, 1.4 ms
in validation and collecting controls, 1.1 ms in the Rust writer and 0.2 ms
in resolving resources and layout. These diagnostic timings preceded the
final placement change. The paired measurements below use uninstrumented
production code.

The [file reader](../../src/ash/sessions/contrib/canvas/common/model/canvasPathBuffer.ts)
validates ordinary anchors into six doubles each. Rust and Path2D consume
the numeric controls directly. Accessing a contour creates its immutable
editing objects once. Drawing a nested path can use its world frame without
expanding that contour. Paths with special vertices or individual contour
fills still go through the general parser. A first open still parses the
entire JSON string, validates the document and builds the full picking index.

The [cache](../../src/ash/sessions/contrib/canvas/browser/storage/canvasDocumentCache.ts)
uses the manifest URI and the exact content revision returned by the file
service. Each open still reads the source. The service keeps up to four v2
documents in memory. When layout resolves to the same shape tree, a new
[writer](../../crates/canvas/src/store/mod.rs) shares the immutable Rust
root with independent history, version and pending edits. Eviction releases
the cached checkpoint. A changed revision requires a fresh read, including
after a save.

In the historical implementation, managed manifests with packed paths
and 64 Ki to 8 Mi characters were eligible for an idle task that stored a versioned header and aligned Float64 controls in
IndexedDB. There are 16 slots with an 8 MiB payload limit each. The fixture
uses 540,224 bytes of binary payload for 1,878,702 bytes of source (28.8%).
The reader checks the key, revision, digest, schema, lengths and finite
coordinates. A collision, invalid record or unavailable store falls back
to the v2 manifest. The package and export formats stay unchanged.

Importing a new asset is a separate action. Opening a package still reads
and verifies its media, including video sources and posters. The working
copy now verifies each distinct digest once per open in batches of four.
The path fixture has no media, so the timings below say nothing about
image or video latency.

### Matched board runs

Run the [board benchmark](../../test/benchmarks/canvas/board.mjs) with
the same harness in both trees. For the baseline, copy the current
`test/benchmarks/canvas/*.mjs` into a checkout of `1005a5406e`. Each
checkout builds its own release WASM.

```sh
node test/benchmarks/canvas/run.mjs --board
node test/benchmarks/canvas/run.mjs --board --timing-only
```

On Apple M5, macOS, Chromium 149.0.7827.55, five pairs of fresh browsers
alternated which version ran first. Each browser ran one warmup and nine
measured iterations per view. Values are medians of five run medians in ms.
The same rotated frame at 1280 × 720 shows 32 of 500 paths at center before
overscan and all 500 at fit.

Each iteration opens the source with an empty cache, reopens in memory,
then reopens with a fresh cache instance and a ready IndexedDB connection.
All three create a new model, scene and board. The baseline reparses in
each position. Timers start with the manifest string already available and
end at synchronous SVG bounds after drawing commands and DOM attachment.
They exclude source I/O, media, module startup, the surrounding editor,
asynchronous rasterization and presentation.

| View   | Open      | Before | After | Time saved | Read after | Replace after | Model ready after | Draw after |
| ------ | --------- | -----: | ----: | ---------: | ---------: | ------------: | ----------------: | ---------: |
| Center | First     |  6.525 | 6.105 |       6.4% |      3.455 |         1.650 |             5.360 |      0.465 |
| Center | Memory    |  6.550 | 1.095 |      83.3% |      0.040 |         0.325 |             0.575 |      0.445 |
| Center | IndexedDB |  6.080 | 4.390 |      27.8% |      1.875 |         1.625 |             3.885 |      0.425 |
| Fit    | First     |  7.390 | 5.940 |      19.6% |      3.255 |         1.555 |             5.045 |      0.865 |
| Fit    | Memory    |  7.855 | 1.515 |      80.7% |      0.040 |         0.305 |             0.555 |      0.895 |
| Fit    | IndexedDB |  7.510 | 4.375 |      41.7% |      1.680 |         1.550 |             3.455 |      0.840 |

Read includes model construction and parsing or cache lookup. Model ready
includes read, replacement, entries and scene indexing. Each total is
measured directly. At center, first-open run medians overlap (6.095–6.700
before and 6.025–6.480 after). At fit, drawing fell from 1.890 to 0.865 ms
even with no culling. Memory reuse cuts both parsing and Rust replacement.
IndexedDB avoids parsing the full source but rebuilds the writer.

Connection and slot discovery took 1.955 ms at center and 3.170 ms at fit.
Waiting for these in series would consume the measured IndexedDB savings.
The service starts the connection alongside discovery or file access and
uses the source if the connection is still pending. A new process therefore
has no guaranteed cache hit. Forcing the idle write to finish after undo
cost 3.720 and 4.860 ms respectively, outside the open timer.

| First-open interaction | Center before | Center after | Fit before | Fit after |
| ---------------------- | ------------: | -----------: | ---------: | --------: |
| Drag preview           |         0.075 |        0.090 |      0.090 |     0.110 |
| Commit                 |         3.440 |        3.460 |      3.460 |     3.440 |
| Undo                   |         0.505 |        0.490 |      0.505 |     0.510 |

The first drag now pays for materializing the edited path. Preview rose
by 0.015–0.020 ms. Release WASM grew from 605,263 to 606,843 bytes (+0.26%)
and from 234,965 to 235,500 bytes with gzip level 9 (+0.23%). The benchmark
checks byte-exact undo, independent history and lazy paths. Untimed checks
verify a persistent hit without parsing the source, changed revisions,
corruption recovery, incremental drawing and screenshots against SVG.

## Earlier editor results

At this stage the editor queried the [pane's spatial index](../../crates/canvas/src/scene/mod.rs)
for paint slots. The full tree stays available to commands, picking, history
and export. A query returns visible slots and their ancestors in document
order. The scene reuses its visit marks and clears only the slots it visited.
The root envelope lets a fully visible document skip the traversal and the
slot transfer. Same-order edits replace changed bounds in the existing tree.
Moving a path shares its local Rust hit regions across the patch.

[CanvasBoard](../../src/ash/sessions/contrib/canvas/browser/rendering/live/canvasBoard.ts)
keeps a 48 CSS pixel border around the viewport. A small pan or a pan across
a fully cached document uses the CSS camera. Other pans refresh the visible
projection. The [path layers](../../src/ash/sessions/contrib/canvas/browser/rendering/svg/canvasPathLayers.ts)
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
passed every root to the [SVG renderer](../../src/ash/sessions/contrib/canvas/browser/rendering/svg/canvasSvgRenderer.ts).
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
  read or revision check. The experiment used an in-memory prototype.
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
- The earlier paired editor benchmark included the [rstar](https://docs.rs/rstar/latest/rstar/struct.RTree.html#method.locate_in_envelope_intersecting)
  query and ancestor reconstruction. The [Rust scene](../../crates/canvas/src/scene/mod.rs)
  now groups bounds in paint order and uses rstar envelopes for intersection.
- [kurbo](https://docs.rs/kurbo/latest/kurbo/struct.BezPath.html) and
  [Vello](https://docs.rs/vello/latest/vello/struct.Scene.html) are useful
  for a Rust drawing backend. The editor keeps its current overlay and
  uses browser Path2D. A Rust GPU backend remains unmeasured.
- [Grida's file design](https://github.com/gridaco/grida/issues/378) uses
  a FlatBuffers document in a package. Consider [FlatBuffers](https://docs.rs/flatbuffers/latest/flatbuffers/fn.root.html)
  for a versioned cross-language schema. The internal cache above uses a
  typed buffer with existing JS and WASM readers. The binary payload size
  excludes live JS objects, browser storage overhead and Rust allocations.

A separate Electron trace would be needed to measure open-to-present time,
main-thread CPU and p50/p95 pan and drag frame times at different visible
fractions.
