# Ash Canvas engine

**Implementation status.** Ash uses one Rust scene implementation and edit store
across Whiteboard, Design, Slides and Motion. Each working copy owns one
[Rust store](../crates/canvas/src/store/mod.rs) shared by panes and bound tools.
[CanvasModel](../src/ash/sessions/contrib/canvas/common/model/canvasModel.ts)
exposes an immutable projection. Each pane has its own [scene](#pane-scene).
[Writer ownership](#multiple-windows) follows the saved package across
windows. The [two-window suite](../test/smoke/areas/sessions/canvas-windows.spec.ts)
exercises each kind through the desktop App Server. [Background turns](#desktop-background-turns)
can read, edit and export saved canvases after the last window closes.
See the [Canvist study](research/canvist.md) for the original experiments.

## Decision

Build `ash-canvas` as a Rust library with a native API and a browser WASM
binding. Rust defines Ash documents, valid edits, history, geometry and view
behavior. The editor and agent tools submit intents to the same transaction
implementation. An open working copy owns one writable Rust instance in its
renderer. The App Server verifies the caller and routes each saved target to its writer.
A native task can acquire an unowned package through the same writer registry.
The [canvas renderer](../crates/canvas-render/README.md) paints live views and
stills. The [export modules](design/export.md#static-canvas-exports) consume
document snapshots independently of an editor pane. The editor owns input,
selection and working copy coordination.

Chat resolves an existing draft through the [artifact provider](../src/ash/sessions/contrib/artifact/common/artifactDraftService.ts).
The [canvas adapter](../src/ash/sessions/contrib/canvasEditor/browser/agent/canvasDrafts.ts)
returns the current URI or waits for the matching document kind to be restored.
Chat uses the [design system contracts](../src/ash/sessions/contrib/designSystem/common/designSystem.ts)
for catalog choices and turn grants. The [design system contribution](../src/ash/sessions/contrib/designSystem/browser/designSystem.contribution.ts)
registers the profile and selection services. The canvas resource model installs accepted snapshots.
These imports keep the Chat entry points independent of the canvas runtime. The Sessions entry
point still registers the canvas editor and the four workspaces at startup.

Three parts of Canvist inform the design.

| Reference                                                                                                                                                                                                         | Ash adaptation                                                                                           | Reason                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [Scene state and commits](https://github.com/canvist/canvist/blob/v0.3.1/crates/canvist_canvas/src/state.rs)                                                                                                      | Share a document, history and resolved scene. Allocate a view per pane.                                  | Two panes must see the same committed edits and independent selections, cameras and previews. |
| [Spatial index](https://github.com/canvist/canvist/blob/v0.3.1/crates/canvist_canvas/src/index.rs) and [selection tool](https://github.com/canvist/canvist/blob/v0.3.1/crates/canvist_canvas/src/tools/select.rs) | Use one scene scope for painting and picking. Evaluate gestures against an immutable base until release. | A hidden slide cannot receive a hit. Cancelling a drag cannot change shared history.          |
| [Painter interface](https://github.com/canvist/canvist/blob/v0.3.1/crates/canvist_paint/src/painter.rs)                                                                                                           | Emit ordered Ash drawing primitives, separate overlay data and versioned resource references.            | SVG, export and a possible GPU surface need the same transforms, clips and text positions.    |

No Canvist package, scene type, file conversion, peer history or tool runtime
enters the dependency graph. This proposal covers the artifact editor registered
as [`sessions.editor.artifacts`](../src/ash/sessions/contrib/canvasEditor/browser/canvasEditor.ts).
Keep the unrelated `canvases` web hosts outside the migration. A reusable canvas
consists of the Rust library and a thin surface adapter. A second editor
contribution would duplicate routing and working-copy ownership.

## Runtime ownership

```mermaid
flowchart TD
    UI["Pane A and pane B"] -->|local input| Views["Rust View per pane"]
    Agent["Agent tool"] --> Server["App Server"]
    Server -->|check binding and writer| Registry["Profile writer registry"]
    Registry -->|window owns the package| Host["Artifact host via app/request"]
    Registry -->|no active writer| Task["Native Rust task with generation"]
    Task -->|recheck mount and lease| Main["Electron Main storage queue"]
    Main --> Files
    Host -->|acquire and verify| WC["CanvasWorkingCopy"]
    Views -->|edit on release| WC
    WC -->|one local command queue| Doc["Rust Document in WASM"]
    Doc -->|change set| Views
    Views -->|frame delta| Surface["SVG and DOM per pane"]
    Doc -->|frozen snapshot| WC
    WC -->|conditional write| Files["File service and version history"]
    Doc -.->|immutable input| Native["Media extension"]
```

The Rust contract defines the behavior on both targets. Locating the live
instance next to the working copy gives synchronous reads of dirty content
and removes IPC from pointer movement. Running the same library natively
does not confer write authority.

The table describes the intended ownership boundaries. The [pane scene](#pane-scene)
and [write path](#write-path) sections describe the running implementation.
The renderer runs the Rust core through WASM. Each pane owns a camera,
selection and gesture state. The working copy owns the store shared by its
panes and tools. Pointer events and playback samples stay in the renderer.

| Owner                          | State and decisions                                                                                                                                 | Boundary                                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Rust document                  | Objects, relationships, resources, normalized edits, revision, undo and redo, resolved geometry and indexes                                         | One serialized stream of mutations. No filesystem, network, DOM or wall clock.                                             |
| Rust view                      | Scope, camera, selection, tool, snap state, gesture, transient text and playback sample                                                             | References a document handle. Can produce edits and frames. Cannot persist a change directly.                              |
| Browser pane and contributions | Focus, pointer capture, shortcuts, menus, accessible DOM, localization, inspector, clipboard, IME, animation scheduling and platform media decoders | Translate input, display query results, execute effects. Derive enabled controls from Rust capabilities.                   |
| Working copy and artifact host | Resource identity, references, binding and grants, approved assets, dirty reporting, save queue, backup, recovery and export                        | Hold the document handle, serialize submissions, invoke file services and record versions. Delegate undo and redo to Rust. |
| App Server                     | Turn authorization, tool scope, single-writer leases and native canvas operations                                                                   | Routes live edits to the window owner and admits native work on saved bindings.                                            |
| Electron Main                  | Profile connection, saved binding lookup, mount and publication queue                                                                               | Checks the active generation and disk revision before replacing a manifest.                                                |

[CanvasWorkingCopyService](../src/ash/sessions/contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.ts)
already lets a pane or a bound tool acquire the document in one renderer.
A window-only draft can use a transient reference without mounting a widget.
Closing one pane disposes its view, capture and surface. The document survives
while another reference, dirty recovery or an outstanding save needs it.
The final pane or tool reference drains outstanding saves and releases its claim.
An edited copy can retain media and undo history until window disposal. A
later acquisition checks the saved revision before reusing that history.
A native client may freely edit a private, detached document. Writes back to
an Ash resource require the same ownership and persistence checks.

## Rust modules

[`ash-canvas`](../crates/canvas/src/lib.rs) exports the same native operations used by the WASM bindings.
It has no dependency on Sessions, App Server, a DOM or a GPU.

| Module                                                                                                                                                    | Responsibility                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [store](../crates/canvas/src/store/mod.rs)                                                                                                                | Versioned roots, single-use writes, undo groups, redo and maintenance rewrites.                      |
| [store/file](../crates/canvas/src/store/file.rs) and [store/codec](../crates/canvas/src/store/codec.rs)                                                   | Validate ownership, share records and encode ordered v2 manifests with JavaScript number formatting. |
| [store/tools](../crates/canvas/src/store/tools.rs) and [store/file/edit](../crates/canvas/src/store/file/edit.rs)                                         | Apply tool batches and plan selection edits against a versioned ownership table.                     |
| [store/text](../crates/canvas/src/store/text.rs) and [store/properties](../crates/canvas/src/store/properties.rs)                                         | Reconcile rich text in UTF-16 units, apply manual sizing and translate animation tracks.             |
| [store/links](../crates/canvas/src/store/links.rs) and [store/charts](../crates/canvas/src/store/charts.rs)                                               | Remap copied references, prune invalid destinations and propagate linked chart values.               |
| [components](../crates/canvas/src/components.rs) and [bindings](../crates/canvas/src/bindings.rs)                                                         | Resolve instance inheritance, swaps, override pushes, orphan recovery and variable aliases.          |
| [layout](../crates/canvas/src/layout/mod.rs) and [motion](../crates/canvas/src/motion.rs)                                                                 | Solve container geometry and sample shots and keyframes.                                             |
| [scene/view](../crates/canvas/src/scene/view.rs)                                                                                                          | Maintain each pane's camera, object selection, contour, node and width handles.                      |
| [scene/vector](../crates/canvas/src/scene/vector.rs), [contour](../crates/canvas/src/scene/contour.rs) and [stroke](../crates/canvas/src/scene/stroke.rs) | Compute network faces, simplify curves, fit bounds, round corners and construct variable strokes.    |
| [scene](../crates/canvas/src/scene/mod.rs)                                                                                                                | Resolve transforms in paint order and maintain the spatial index.                                    |
| [scene/path](../crates/canvas/src/scene/path.rs) and [scene/drag](../crates/canvas/src/scene/drag.rs)                                                     | Pick contours and strokes and calculate versioned move and resize previews.                          |
| [wasm](../crates/canvas/src/wasm.rs)                                                                                                                      | Expose owned handles, checked arrays and the same geometry functions for detached queries.           |

The [browser host](../src/ash/sessions/contrib/canvas/browser/rendering/text/canvasTextRendering.ts)
uses the [shared renderer](../crates/canvas-render/README.md) for text
measurement and drawing. A renderer can resolve world frames without building
a second index for every model query.

### Feature policies

The [selection planner](../crates/canvas/src/store/file/selection.rs)
checks ancestry, locks, instance boundaries, layout, component sets and
vector eligibility against a committed version. It reads the pane's Rust
selection directly and returns capability flags. Toolbars and property
panels share those flags until the version or selection changes. Each pane
also caches the selected world frames, locks and ancestor state for its
current scene. A drag preview invalidates that cache even if the committed
version stays the same. Commands translate the requested IDs into a typed
slot array once. Alignment, distribution, duplication, ordering and wrapping
reuse the ordered slots returned by the planner. Missing IDs still contribute
to the requested count for commands that require an exact selection.
[Layer commands](../crates/canvas/src/store/command.rs)
build new layers and containers. Scaling and reparenting pass frames,
keyframes and stroke weights together in one numeric buffer.
The component picker checks nested swap candidates in one Rust traversal,
sharing the result of each dependency check across all candidates.
The [edit planner](../crates/canvas/src/store/file/edit.rs) reads the committed
component set to plan property renames, value changes and variant placement.
The browser supplies localized labels and allocates identities for copies.

[Contour edits](../crates/canvas/src/scene/contour.rs) choose join direction
in design pixels and plan slices for cuts. [Network edits](../crates/canvas/src/scene/vector/edit.rs)
preserve source identities when splitting junctions. Mirroring a selection
scans the incident edges once and returns only the changed controls.
The host reuses the original edge IDs and vertex attributes.

The [file schemas](../crates/canvas/src/store/schema) validate composition
metadata, media references, variable collections, styles, text ranges and
prototype actions. The browser projects only the fields a rule needs.
For example, it sends a library's accepted document ID and resource catalog
without copying the entire document. Text containing supplementary characters
uses a UTF-16 boundary scan. Other text can reuse a validation result keyed by
length and style records. The browser retains protocol checks for external
links and the shared application validators for comment threads and titles.

The [layout scheduler](../crates/canvas/src/layout/tree.rs) resolves the
constraint and flow tree in one call. The host supplies shaped text metrics
when an allocation changes text wrapping. [Binding projection](../crates/canvas/src/bindings/project.rs)
orders style and property writes and protects local text overrides. Each
pass batches its subscribers into one call. Variable deletion follows reverse
alias edges across all modes and detaches affected references while retaining
the appearance of each layer. Library updates and media imports compare
immutable versions by field values, including video metadata. Reordering
object keys preserves the existing version.
[Mode plans](../crates/canvas/src/store/file/modes.rs) walk the committed
parent index to propagate layout changes and identify affected connectors.
[Rich text](../crates/canvas/src/store/text.rs) uses UTF-16 offsets and
resolves unit changes, mixed selection toggles and scaled run overrides.
[Component validation](../crates/canvas/src/components/validate.rs) shares
the editor's component graph and checks ownership and reference cycles.
The [prototype engine](../crates/canvas/src/prototype.rs) parses the token
stream, checks types, evaluates expressions lazily and plans stack changes.
The [action cursor](../crates/canvas/src/prototype/actions.rs) advances one
effect at a time so the host can finish an animation before the next read.
[Scroll geometry](../crates/canvas/src/scene/scroll.rs) handles nested
viewports, sticky and fixed layers, clipping and propagation of wheel input.
A preview shares one layout per frame and runtime variable and mode snapshot.
Scroll updates replace the visible projection shared by the renderer, hotspot
queries and accessibility output. Delayed actions still use the full screen.
Rust classifies direct and nested scroll targets once per immutable frame.
The interaction editor shares those choices across actions and branches.
The Slides renderer sends sampled curves with each PowerPoint export so the
worker can install its RPC listener without loading a second WASM instance.
Slides supplies motion in pixels and normalized time. The Office extension
converts those samples to slide-relative paths and DrawingML time units.

The [on-demand geometry module](../crates/canvas-geometry/src/lib.rs)
uses Kurbo and linesweeper for cubic offsets, outlines, clipping and Boolean
operations. Intersections retain edge parameters. The [network editor](../crates/canvas/src/scene/vector/topology.rs)
splits cubics, coalesces overlaps and returns a boundary map. The host assigns
UUIDs, projects paint keys, caches contours and shares them between rendering
and export. A normal document can open without loading this second module.

The region index retains the polygons used to discover faces. Hit tests
reuse them and a paint operation classifies all faces against the source
contours in one call. Rust returns indices for inherited paints, transparent
faces and reversed hole boundaries. The adapter attaches the original
vertex objects, paint keys and UUIDs.

The [appearance schema](../crates/canvas/src/store/schema/appearance.rs)
validates paints, gradients, blend modes and effects for layers, styles
and their mode overrides. Gradient editing uses the same handle constraints.
The browser constructs the immutable layer tree, reads rich clipboard
and package records, compares host values and applies patches. Media imports
and library updates share the working copy's file operation guard and roll
back newly staged media if a synchronous edit fails.

Motion and Design retain one [keyframe table](../crates/canvas/src/motion.rs)
for each active immutable scene. A sample returns all animated layers in one
buffer. For Design previews, [Rust](../crates/canvas/src/motion/transition.rs)
matches siblings by kind and name in paint order once per scene pair. The
adapter caches those pairs by scene identity and projects sampled poses into
the destination tree. Changed content and unmatched layers dissolve.
Playback clocks and frame scheduling live in the browser.

The host supplies the artifact kind and the persisted [workspace mode](../src/ash/sessions/contrib/canvas/common/canvasKinds.ts)
separately. The kind controls available operations. Motion uses the `motion`
mode and limits editing to the active scene. Shared edits preserve feature
data even when the corresponding UI is absent.

| Area       | Rust behavior                                                                                                       | Host behavior                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Shared     | Hierarchy, local transforms, order, grouping, copy ID remapping, vector networks, text, crops, comments and history | Selection controls, clipboard formats, text input, file pickers and comments panel                                  |
| Design     | Components, overrides, libraries, variables, styles, auto layout, interaction targets and prototype traversal       | Library approval, inspector and prototype presentation                                                              |
| Whiteboard | Infinite board, ports, connector binding, routing and endpoint repair                                               | Connection affordances, navigation and shortcuts                                                                    |
| Slides     | Frame scope, overflow, layout, notes, cover, cue order, transitions and lazy page reconciliation                    | Canvas mapping for [PowerPoint](../extensions/office/README.md), page strip, presenter window, clock and navigation |
| Motion     | Scene order, timing, keyframes, interpolation and motion adjustment on geometry edits                               | Timeline controls, media playback, scrub input and export orchestration                                             |

Feature modules can add typed operations, constraints, scene projections and
overlay descriptions. A contribution can request a scope or a time sample.
It cannot replace the document's shape array or supply a competing hit-test tree.

## Editing contract

These illustrative signatures describe the Rust facade. Generate browser
types and tagged errors from Rust. Keep transport schemas and file versions
independent of the binding version.

```text
open(kind, manifest, inputs)                  -> Document
document.inspect(query)                      -> Projection
document.apply(base, origin, group?, edits)  -> Commit | Unchanged | Error
document.undo(base) / redo(base)             -> Commit | Unchanged | Error
document.freeze(version)                     -> Snapshot
document.attach(scope, viewport)             -> View
view.input(samples)                          -> Preview | Submit(base, edits) | Cancel
view.frame(previous_frame?, time)            -> FrameDelta | FullFrame
```

`origin` identifies a pane, tool call or import for grouping and diagnostics.
It grants no permissions. Examples of edits include `Insert`, `SetTransform`,
`SetText`, `Reparent`, `SetBinding`, `SetCover` and `SetKeyframes`. They name
targets by stable IDs. Use typed field changes, explicit clear operations
and checked parent/order references. The public API excludes arbitrary JSON
patches, mutable objects and callbacks over siblings. Allocate fresh IDs once
per intent so retries, previews and redo refer to the same objects.

### Browser adapter

[The runtime](../src/ash/sessions/contrib/canvas/common/engine/canvasRuntime.ts)
starts the document module on the first operation that needs it. Registering
the editor or opening an empty chat does not fetch any canvas WASM.
Open, import, draft creation, token compilation and legacy reads await
`loadCanvasRuntime()` before using synchronous model APIs. Concurrent callers
share one initialization per renderer. A failed fetch allows a later retry.
The model retains the immutable projection attached to each accepted root. Consumers submit changes through the store.
The scene adapter maps IDs to slots for picking and incremental updates.
The same bindings serve editor panes, tools and tests. The document and
renderer load separately, with the geometry module loaded on demand.
The [packaging comparison](research/canvas-open.md#browser-module-packaging)
covers startup, retained memory and incremental work. A missing document
runtime rejects the canvas open. Other editors remain available.

[The tool adapter](../src/ash/sessions/contrib/canvas/common/commands/canvasEdits.ts)
uses a private draft for creation and the current writer for a working copy.
[The shared transaction](../crates/canvas/src/store/transaction.rs) resolves
ordered edits, chart dependencies, overrides, resources, text, layout,
components and links before a host can publish. The WASM binding returns
the projection with its still-private write. Independent moves use the
checked layer delta path. Historical projections are retained for undo, font
changes and deferred page expansion.

Regular editor changes use the same pass. The editor records explicit
binding resets before submitting the literal proposal. Rust checks the base
version, resolves dependencies and sends back the affected rows. A stable
ownership graph keeps its existing index and unchanged controls. Reparenting
and component expansion can return a replacement table. An incomplete
Slides projection keeps its local layout until full pages are available.
A later font refresh measures the retained history roots again.

The [public manifest reader](../crates/canvas/src/store/file/document.rs)
checks the complete ownership table, paths, controls, network regions, media
crops, comments and resource subscriptions before a native edit. Indexed
binary controls keep their own bounds checks. The stored revision includes
canonical handle order and preserved rich property order.

### Applying a batch

1. Check writer, base version, scope and capabilities. Build a private draft
   with structural sharing. Apply edits in order so a later edit can refer to
   an earlier insertion. Check UUIDs, uniqueness, containment, cycles,
   finite coordinates, asset versions, locks and feature-specific constraints.
   A tool edit targeting a locked layer or a descendant fails with
   `lockedLayer`. Adding a child to the locked tree also fails. An explicit
   editor unlock remains available when the parent chain is unlocked.
   An instance accepts property overrides. Its source owns its children.
   Fail the entire batch on an invalid edit. Return its index, target and
   stable error code for host localization.
2. Preserve the ordering of [`CanvasModel.applyEdit`](../src/ash/sessions/contrib/canvas/common/model/canvasModel.ts).
   Resolve charts, capture explicit instance and binding overrides, resolve
   resources and layout, expand components using the library, resolve resources
   and layout again, reconcile interaction links and validate cover metadata.
   Derived cleanup must never create an explicit override. Keep a full
   resolution path as a reference for incremental results.
3. Compare the resulting persisted values. An unchanged batch preserves the
   version, redo stack and dirty state. Otherwise publish one immutable root,
   one new version and one change set. Record one history entry per batch.
   Adjacent commits may share an undo group only for the same origin and
   uninterrupted interaction. A different writer, undo or replacement closes it.
4. Invalidate derived data before notifying subscribers. A change set carries
   old and new versions, inserted, changed and removed IDs, affected parent
   order, changed resources and metadata, and damaged bounds. Each view
   reconciles selection and cancels previews with a stale base. Observers
   queue subsequent commands after publication.

The layout pass reuses unchanged roots and free children when editing a
resolved tree. Flow children still take part in allocation. An unchanged
fixed allocation can reuse the measurement pass, while hug axes and text
auto-sizing can require another pass. Open and font refresh traverse the
tree and batch intrinsic text measurements. Changed widths trigger a
separate measurement. The renderer shares line wrapping and bundled font
fallback with bitmap export. The browser measures text while WASM loads
and reflows affected documents when the renderer becomes available.

Shared immutable roots retain history. Undo and redo advance the
live revision even when they restore earlier bytes. Replacing the document
clears both stacks and creates a fresh epoch. Loading a deferred slide updates
matching placeholders in current and historical roots, retaining their IDs
and current positions. A deleted slide stays deleted. Font changes recompute
affected layouts across history. Neither action adds an undo entry. Only a
change to current persisted content advances the live edit revision for these
maintenance operations. Purely visual changes advance the frame generation.

The live writer retains the encoded values of rich layers from the last
serialized table. It reuses bytes only for the same immutable Rust layer
at the same position among rich records. Weak references allow removed
records to expire. Headers, table keys and primitive records are streamed
on every write. The cache belongs to the store and resets on replacement.
Standalone export bypasses it.

### First scenario

Place a rectangle at local `(20, 30)` inside a frame rotated clockwise by 90°.
Use unit zoom and parent scale, free layout and no snapping. Compare these
paths from identical starting bytes and IDs.

| Step                               | Pane A                                                                                             | Pane B and agent                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Press and drag 12 CSS pixels right | Capture base `v7`. Inverse parent rotation gives local delta `(0, -12)`. Preview `(20, 18)`.       | Read `(20, 30)` at `v7`. No save or history change.                                                                                           |
| Release                            | Submit one `SetTransform` at `v7`.                                                                 | Observe `v8` and `(20, 18)`. One undo restores `(20, 30)` at `v9`.                                                                            |
| Alternative from `v7`              | Cancel on lost capture, blur, hide or disposal.                                                    | Still `v7`. No compensating undo.                                                                                                             |
| Alternative from `v7`              | Keep dragging while an agent commits. Discard preview on notification and reject any late release. | `ArtifactCanvasEdit::Update` with local `y = 18` produces the same persisted result as release. A second edit based on the old content fails. |

Compare against [parent-space conversion](../src/ash/sessions/contrib/canvas/common/model/canvasShapes.ts)
with a documented floating-point tolerance for geometry. Compare saved output
exactly after canonical formatting. Repeat with scale, snapping and a bound
connector as separate cases.

### Baseline finding on field order

An in-memory probe at `484189ea18` ran the example through
[`DocumentCommands.updateShapes`](../src/ash/sessions/contrib/canvas/common/commands/documentCommands.ts)
and [`canvasEdits`](../src/ash/sessions/contrib/canvas/common/commands/canvasEdits.ts)
followed by `CanvasModel.applyEdit`. Both reached `(20, 18)`. Undo restored
the original UI bytes, redo restored the edit and a codec round trip preserved
the values. The probe exercised the TypeScript model and commands in Node.
It did not exercise DOM input, App Server, disk I/O or Rust.

| Starting state                                                                         | UI and tool output            | Tool sets the existing value `y = 30` |
| -------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------- |
| Fresh frame and child constructed with `id, kind, x, y, width, height, rotation, fill` | Equal values, different bytes | Adds an undo entry                    |
| Same document after one encode and parse                                               | Equal values and bytes        | No undo entry                         |

The original writer preserved object insertion order. The tool reparsed the
manifest and the [reader](../src/ash/sessions/contrib/canvas/common/model/canvasDocument.ts)
rebuilt geometry before adding `kind`. Comparing serialized strings turned a
field reorder into an edit and changed the tool digest.
Stage 0 captured both cases. The Rust store orders primitive fields in the
v2 encoder and retains the prior root on a field-order-only change.
The transaction suite checks the redo branch and bytes. The
[bound-tool regression](../src/ash/sessions/test/browser/canvasEditorWidget.test.ts)
checks equal persisted content and artifact digests for the two edit paths.

## Views and rendering

### Pane scene

The [layer query](../src/ash/sessions/contrib/canvas/common/model/canvasLayers.ts)
returns front-to-back rows with stable IDs. A compact board can reuse these
rows across translations without decoding its paths. The document model
also supplies comment targets with their original traversal indices.

[CanvasEditorWidget](../src/ash/sessions/contrib/canvasEditor/browser/widget/canvasEditorWidget.ts)
creates a WASM scene from the initialized canvas runtime. The viewport
reports `data-canvas-engine="rust"`. All four kinds use retained pixel layers
and incremental SVG for interaction targets and recovery.
Scoped tools use a temporary Rust scene when the candidate set differs
from the pane. Frame placement, inverse transforms, bounds, resizing,
winding and segment projection share the [Rust geometry functions](../crates/canvas/src/wasm/geometry.rs).

[The pane adapter](../src/ash/sessions/contrib/canvas/common/engine/wasmCanvasScene.ts)
feeds the active slide, board or sampled motion scene into Rust. It retains
the editor's immutable shape objects. Rust resolves world frames, indexes
bounds and picks in paint order. At press, Rust checks ancestor visibility
and locks. For a single layer it returns the original position, scale and
inverse transform axes. The adapter checks the scene version and calls the
Rust scalar transform with each new delta. Repeated snapped positions reuse
the immutable result within one gesture. For a single leaf the host can
replace the reference on its ancestor path and send one translation to the
Rust scene. A changed root, connector dependency or Boolean ancestor uses
the full edit projection. For multiple layers Rust retains all transforms
and returns one buffer of positions per sample. Rust handles resizing
from the same press snapshot. Siblings resize together about
the opposite world corner. Rust converts the pivot back to the parent's
coordinate system, including rotation and uniform group scale. A selection
spanning parents can translate but has no common resize pivot.
The browser owns pointer capture, tool modes, text input and handle presentation.
Selection snapshots are read-only. Each change invalidates its cached projection.
Reconciliation uses the store's ID index without materializing layer entries. A release uses
the existing command path once. A page switch, cancellation or intervening
edit discards the gesture.

On replacement the model transfers local frames in preorder as a numeric
buffer plus layer kinds. The Rust frame tree computes world coordinates once.
A pane opening that exact tree borrows those coordinates and the ID lookup.
For ordinary paths the writer builds the picking contours from the same
normalized anchors used to persist the file. The frame tree retains these
immutable regions by slot. Panes share the contours and their first-hit
samples while each owns its spatial index and drag state. A patch replaces
the affected pane's regions without mutating the shared data.

The adapter still supplies visibility and lock flags. It sends separate
control polygons in design pixels for detached trees, edited contours and
shapes requiring extra stroke or corner geometry. Fill and stroke can share
a contour. The pane indexes bounds that enclose the controls and stroke
tolerance. Rust samples
curves at the first precise hit test for a candidate, using the same
subdivision routine as the editor's geometry helpers. A changed contour
gets a new sample cache. A different slide or sampled tree uses a temporary
frame tree. Replacing the shape array or disposing the model releases its
frame handle. Weak references let shared world entries expire independently
of document history.

Structural changes rebuild the pane index. A stable topology sends changed
nodes and receives affected world frames. Rust binds control ranges in
wire order, sorts edits into preorder and resolves overlapping subtrees
once. The entire patch is checked before publication. The adapter scans shape
references when the root array changes. The SVG renderer preserves unchanged
subtrees by ID and reference, and refreshes dependent paint, media, text,
boolean and animation layers conservatively. See the
[verification checks](../crates/canvas/README.md#verification).

Complex live paths use [Rust vector preparation](../crates/canvas-render/src/vector/mod.rs)
for network walks, holes, stroke profiles, tips and rounded joins. A simple
placement reuses the existing geometry. Static SVG, Motion and reference
stills can continue to pass prepared contours. [Text conversion](../src/ash/sessions/contrib/canvas/browser/rendering/text/canvasTextOutlines.ts)
uses the visible SVG line metrics. The browser owns font access, selection
and visual run placement. [Rust](../crates/canvas-render/src/outline.rs)
shapes those runs and returns precise Bézier contours. No font data needs
to leave the process for that operation.

### Target behavior

- **Scope first.** Resolve the view's board, slide or motion scene, presentation
  mode and time. Use the same projection for paint, pick, marquee, guides,
  accessibility and selection handles. Include off-frame objects on the
  active slide in edit mode. Apply presentation clipping separately.
- **Geometry once.** Compose parent transformations into world entries with
  paint order, visible bounds, clips and inverse transforms. Keep snap
  tolerances in screen pixels. Query a scoped spatial index, then walk
  candidates front to back through [Ash selection rules](../crates/canvas/src/scene/mod.rs).
  Respect deep selection, masks, stroke profiles, endpoints and components.
  A locked top object blocks the object below it. Suppress drag on that target.
- **Transient input.** Keep the browser's [pointer monitor](../src/ash/sessions/contrib/canvasEditor/browser/controller/canvasEditorInputController.ts).
  Pass local coordinates, modifiers, pointer identity and ordered samples to
  Rust. Coalesce presentation to animation frames, retain pen samples and
  process the final release position. Render a preview overlay plus affected
  connectors from the base. Browser IME composition stays transient until
  accepted. Convert UTF-16 selection offsets with the same cluster map used
  for caret placement, including emoji, CJK and bidirectional text.
- **Bounded updates.** Track dependencies from ancestors to descendants,
  layout to siblings, main components to instances, tokens to users, shapes
  to connectors and lower layers to backdrop effects. Damage both old and
  new bounds. Rebuild a group or full scope when dependencies are uncertain.
  Use versioned image and font keys and release unused handles.
- **Presentation.** Frame deltas identify the document version, view
  generation and previous frame. Patch ordered SVG groups by ID. Keep pan
  as a transform when visibility permits. Drop late frames and request a
  full frame on a gap. Batch geometry across WASM and copy only changed
  buffers. Avoid full document serialization on pointer movement. Export
  consumes a frozen snapshot with explicit scope and time, excluding handles,
  pending gestures and editor chrome.

The [drawing probe](research/canvist.md#drawing) measured about 15 ms of
synchronous SVG work on one synthetic 10,000-object edit. The SVG and GPU
experiments used different workloads. Optimize invalidation first. Only
prototype a GPU surface if equivalent Electron traces still identify painting
as the bottleneck. Fall back to a full SVG frame on device loss, unsupported
effects or initialization failure. Switching surfaces leaves the document,
history and input owner intact.

## Agent and storage boundaries

### Three independent version checks

| Token                               | Issuer and purpose                                                                                                                                                                                                        | On mismatch                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `documentId + epoch + editRevision` | Rust document. Guards a gesture, inspector draft, async import, undo or submitted batch.                                                                                                                                  | Drop the stale result and refresh the view. Never silently rebase coordinates.          |
| Artifact `revision`                 | [Artifact host](../src/ash/sessions/contrib/artifact/browser/artifactHost.ts). Digest of `JSON.stringify([resource, target.version, target.content])` using the full canonical content, even when inspection is filtered. | Require a new tool read. A document revision counter cannot substitute for this digest. |
| File `expectedRevision`             | [Working copy](../src/ash/sessions/contrib/canvasEditor/browser/workingCopy/canvasWorkingCopy.ts) and file provider. Conditional manifest write against the last observed disk revision.                                  | Keep unsaved changes, report the external change and offer recovery or Save a Copy.     |

Undo can restore identical content and the same tool revision. For a saved
canvas the window also sends `artifactFileRevision` outside the tool JSON on
`app/request` replies. The App Server pins both observations to the turn and
resource. A native handoff requires both to match. Repacking the manifest
therefore expires the previous read even when the canonical content matches.
A writer without a file revision cannot authorize a native handoff.

### Tool path

Keep [`ArtifactCanvasEdit`](../crates/app-server-protocol/src/protocol/app_tools/artifact_edits.rs)
as a narrow, versioned tool vocabulary. The [App Server processor](../crates/app-server/src/server/request_processors/app_tools.rs)
checks the [canvas route](../crates/app-server/src/server/canvas.rs) before window dispatch.
A live writer receives [`app/request`](../src/ash/sessions/services/appTools/browser/appServerAppToolsHost.ts).
The host preserves caller, connection, abort signal and the bound artifact.
The [draft provider](../src/ash/sessions/contrib/canvasEditor/browser/agent/canvasDrafts.ts)
handles creation and window edits. Its transaction follows these steps.

1. Acquire the working copy, await readiness and load all required Slides
   pages. Freeze the current snapshot. Return filtered reads without private
   library paths. Verify the supplied artifact revision against that snapshot.
2. Resolve only granted images and approved design systems. Stage verified
   bytes by content digest. Map the generated tool variants to Rust inputs
   at the adapter boundary. Rust owns field semantics, target checks and
   normalization. For example, omitted or null update fields retain their
   values, changing an explicit fill clears conflicting bindings and moving
   a shape translates its keyframes. No tool operation rewrites manifest JSON.
3. Preflight the complete batch. Flush pending saves and archive the before
   image. After awaits, recheck cancellation, writer, binding, version and
   external-change state. Commit synchronously once with the staged media.
   Release unused staging on rejection. Creation uses a fresh document and
   exclusive first save before publishing its binding.
4. Pin the committed snapshot for the save queue. Save exactly that version
   before reporting tool success and returning its digest. Queue later
   changes separately. A failed save leaves a dirty, already applied edit.
   Retry persistence only. A failed archive after a successful write produces
   a warning. On cancellation or lost response after commit, reread before
   deciding what remains to do. Never replay a batch on an unknown outcome.

### Desktop background turns

Closing the last window leaves [Electron Main](../src/ash/code/electron-main/app.ts)
and its [profile connection](../src/ash/platform/agentHost/node/appServerProfileConnection.ts)
running. The connection advertises the storage contract, keeps the profile server
available through idle time and reconnects after a failure. Each connection gets
a new mount owner. An explicit Quit retires the owner, drains the storage queue
and stops the connection. There is no separate OS service. A disconnected
window cannot provide a draft or manufacture permission to use its disk copy.

A trusted local Product Host advertises `artifactTasks: 1` on its authenticated
profile connection. [AppServerCanvasTasks](../src/ash/platform/artifactCatalog/node/appServerCanvasTasks.ts)
opens a dedicated carrier with `connect(launcher, profileRoot, onFailure)`.
The launcher must already have access to the local profile. The carrier
has no window, IDE or storage capability. It uses the existing
`session/thread/read` and `session/request` methods. Each item
specifies a session, thread, saved binding, kind and prompt. The client starts
one turn at the observed sequence, follows its exact turn ID and preserves the
per-item outcome and tool results. A request for approval stays pending. An
abort interrupts the admitted turn and skips remaining items. After a transport
failure, an unconfirmed result requires inspecting turn history before taking
further action. A prompt is never retried automatically. The profile server
also rechecks a server-stamped canvas queue entry when its original window has
closed. Existing window-only entries keep their original owner.

Use the saved session binding to populate a task. The binding ID is distinct
from both the document UUID and the file revision. A trusted Node host can
submit a batch through its existing profile launcher.

```ts
const carrier = await AppServerCanvasTasks.connect(launcher, profileRoot, onFailure);
const [result] = await carrier.tasks.run([{
	sessionId, threadId, bindingId, kind: 'design', prompt,
}], signal).finally(() => carrier.close());
```

Keep the command ID and any acknowledged turn ID with each result. A
`completed` turn can finish without calling a tool. Confirm an edit from its
saved tool result or a fresh read. A `failed` or `cancelled` turn can still
contain an earlier successful save. Resume a `waiting` turn through the
existing approval or input flow. For `unconfirmed`, inspect the original
turn and current document before deciding whether further work is needed.
Closing the submitting connection leaves Main's storage connection intact.

1. [Admission](../crates/app-server/src/server.rs) verifies the turn profile,
   session, thread, execution directory and bound canvas scope. [Main](../src/ash/platform/artifactCatalog/electron-main/appServerArtifactStorage.ts)
   resolves exactly one matching machine-local saved binding. Only an
   `ash-artifacts:/<kind>/<uuid>` resource on the active profile mount qualifies.
   Neither tool arguments nor the model supply a filesystem root.
2. A [selection grant](../crates/app-server/src/server/canvas/grants.rs)
   carries explicit assets or an approved library snapshot. A pending asset
   reservation is released if admission fails and consumed by the admitted turn,
   even if no tool runs. Revocation, a relevant library change, expiration after
   15 minutes or loss of the storage host invalidates access. An oversized
   window selection stays in that window. A native request missing the required
   grant fails before generation.
3. With a window writer, tools read and edit through its working copy. With
   no writer, the [native task](../crates/app-server/src/server/canvas/transaction.rs)
   claims the same resource and a new generation, checks for an unresolved
   recovery backup and opens the mounted package in [ash-canvas-host](../crates/canvas-host/src/lib.rs).
   Native reads materialize the complete source, filter the tool view and enforce
   the 512 KiB limit. A write reopens the source and matches both the read digest
   and the observed file revision before applying the shared Rust batch.
4. Before publication the host archives the previous content and stages
   immutable blocks and media. Main checks the binding, generation, mount and
   expected revision on the same queue as window writes and relocation.
   A successful publication records the chat version. A missing acknowledgement
   triggers a queue barrier and receipt check against disk. Cancellation cannot
   turn a committed batch into a second application. Finalization holds the
   lease until reconciliation and then releases it for a new window.
5. [Native export](../crates/app-server/src/server/canvas/export.rs) pins a read
   revision and creates a new PNG or self-contained `.ash` in a separately
   authorized local project. With a live writer, both its snapshot and the disk
   revision must agree. A dirty or inaccessible source yields a conflict.
   [PNG bounds](../crates/canvas-host/src/render/bounds.rs) include unclipped
   child content, text, vector controls and filter padding. A clipping frame
   limits the contribution of its children. Existing destinations are preserved.

The [background desktop test](../test/smoke/areas/sessions/canvas-background.spec.ts)
uses an isolated local model fixture. Run
`pnpm smoketest test/smoke/areas/sessions/canvas-background.spec.ts` with
`ASH_TEST_CANVAS_QUICK` unset for the 310-second idle check. It destroys every
window, verifies that WebContents and renderer process lists are empty,
checks the server process identity, starts a new client and turn, and
checks native edits in all four modes. A turn-scoped
library supplies a color token. The test compares the saved bindings, PNG
pixels, embedded media and the recovered version history. Another turn reads
from the open editor, waits for every window to close, then publishes once
against the observed revision. Replacing only the manifest encoding between
the window read and native edit must reject the old revision. A new read
allows a clean handoff. The test interrupts a batch, restarts the
managed server with no windows, rejects an old grant and delivers a queued
edit after the sender disconnects. Explicit Quit invalidates a pending write
and stops admission. The quick variant skips the long idle interval.

A second case creates a Design from a chat turn in the desktop UI and closes
all windows. It pauses the native edit after staging and opens a new window.
The editor initially shows the old revision read-only. The test drops the
publication acknowledgement and verifies that the editor becomes writable
with the new position and exactly one new version. Both cases use the normal
permission policy. A stale revision and an occupied output path must leave
the export destination unchanged. A third case fails the storage host during
explicit Quit and verifies that the application still flushes the profile.

### File compatibility

[The reader](../src/ash/sessions/contrib/canvas/common/model/canvasDocument.ts)
registers each v2 owner as it follows the corresponding reference, rejecting
duplicate edges and cycles before descending. Documents without instances
resolve layout once after resource binding. Siblings in stable order reuse
their indices, with an ID lookup for reordered or inserted children.

On replacement plain rectangles and ellipses send their ID and fill alongside
the shared frame tree. Rust validates ownership and stores typed coordinates.
The path reader validates styles, anchors, handles and subpaths once.
It freezes records containing only scalar properties and owned contours
directly. Paths with bindings, comments or other nested data still use
the general snapshot pass. The reader recognizes immutable contours
with canonical anchor and handle fields during validation. These travel
in a single buffer of doubles, six per
anchor in point, incoming and outgoing order. The ordered record supplies
the counts for the primary contour and each subpath. The [path writer](../crates/canvas/src/store/path.rs)
checks lengths and finite values, retains both open ends and writes the
same v2 fields in place. Noncanonical vertex order, corner and endpoint
properties, vector networks and embedded libraries keep the full JSON route.
The store checks that rich layers agree with the corresponding local frames
before publishing the new root. The compact representation is internal.

A child edit replaces each ancestor in the read projection. Only send an
ancestor to the writer if its own fields changed. This preserves the
ordered child list and avoids comparing it again on commit.

When a sparse edit retains both immutable contour arrays, the adapter
sends null placeholders for the existing node and subpath fields. Rust
checks the base revision, ID, kind and presence of subpaths. A packed
layer then shares its geometry with the previous root while replacing its
ordered fields. An ordinary JSON layer takes the contours from its previous
record. Changed anchors or subpaths take the full layer route. None of
these placeholders are written to disk.

The reader accepts legacy `version: 1` inputs. The [Rust writer](../crates/canvas/src/store/file.rs)
emits `schemaVersion: 2`. Preserve document, artifact, node and version IDs, root
and child order, embedded libraries, overrides, media hashes, materialized
instances for orphan recovery and persisted layout fields. World entries,
indexes, views, caches and undo stacks stay out of the manifest. Reject
unsupported shapes or future versions before granting edit access.

Canonical fixtures cover object field order, omitted defaults, number
formatting, escaping, tabs and final newline. Use the existing reader followed
by the writer as the reference order with fixed ID and time inputs. Compare
typed persisted values before allocating history. Retain the current snapshot
and its bytes for a no-op. On open, establish the saved baseline from the same
normalized snapshot used for tool reads. Opening alone must never rewrite
the file. Preserve exact bytes for unchanged canonical input.

The working copy holds one disposable checkpoint with the immutable
projection and the corresponding Rust root. A dirty check first compares
identities. For different roots, compare only changed records using the
v2 formatter, including field order. Paths sharing the same geometry
need only compare their ordered metadata. Cache the result per revision.
Revert installs the saved projection and clears history. Neither opening
nor querying the dirty state requires exporting the entire manifest.

Save completion must describe the document that reached disk. If a
pinned write finishes after a later edit or Save As changes the identity,
retain the bytes actually written when the current projection differs.
An edit during an await stays dirty unless it returns to the saved content.

Verify and write media before publishing the manifest. A first managed save
uses exclusive creation. Save a Copy generates a new document ID and leaves
the owner unchanged. A standalone Save As that moves an existing identity
updates the document ID across history and resets the epoch only after the
destination succeeds. Backup and restore retain the manifest and referenced
bytes. [Artifact storage](artifacts.md) continues to own discovery, location
and version recovery.

### Desktop block reads

The [package reader](../src/ash/sessions/contrib/canvas/browser/storage/canvasPackageFiles.ts)
requests only blocks selected by the codec. On a mounted desktop package the
[block service](../src/ash/platform/artifactCatalog/browser/artifactBlockService.ts)
groups concurrent reads for the same package and abort signal. One request carries
up to 16 digests and 8 MiB of expected data. The [main process](../src/ash/platform/artifactCatalog/electron-main/artifactFilesChannel.ts)
validates the package and addresses, checks sizes and disk digests, and finishes
all reads before the storage mount can change. The codec verifies each slice
before applying deltas. A failed batch terminates that read. Web, other providers
and larger individual blocks use the original file service.

### Desktop package publication

A mounted working copy stages immutable blocks in bounded batches. Exclusive
creation verifies any colliding bytes. [The desktop queue](../src/ash/platform/artifactCatalog/electron-main/artifactFilesChannel.ts)
serializes lease checks, conditional manifest replacement, block collection
and mount changes. A native task uses the same queue for the final publication.
[Native staging](../crates/canvas-host/src/disk.rs) tracks files created by
this attempt and can discard them while the old manifest is still current.
After dispatch, a missing response first requires a queue barrier and a
receipt check. Cleanup preserves the active and previous block sets.

A portable [source archive](design/export.md#file-layout-and-validation)
materializes all pages and referenced versions from one frozen checkpoint.
The generic archive service exchanges names, sizes and streamed bytes.
It does not interpret canvas edits or grant write access to the package.

### Multiple windows

Each saved package admits a single writer. Opening the package directory or
its manifest uses the same key. Unsaved drafts have independent IDs. Open
and Save As reserve the destination before replacing the current binding.
A copy releases the destination after saving and keeps the original binding.

- On desktop, [the local client](../src/ash/platform/artifactCatalog/browser/appServerArtifactWrites.ts)
  normalizes the profile URI to the storage resource. The
  [Rust registry](../crates/artifact-catalog/src/writers.rs) grants a fresh
  generation through `artifactCatalog/claimWrite` to a local Product Host
  connection. `artifactCatalog/releaseWrite` checks both the connection and
  generation. Closing the connection retires all its claims.
- [The desktop profile mount](../src/ash/platform/artifactCatalog/electron-main/artifactFilesChannel.ts)
  binds the generation to the renderer IPC subscription in the same queue as
  file operations and library relocation. It rejects stale writes and
  overlapping replacement or removal. Managed deletion checks the manifest
  revision before removing the package. Other file providers rely on their
  own conditional writes alongside the connection claim.
- [The web host](../src/ash/platform/artifactCatalog/browser/webArtifactWrites.ts)
  holds an exclusive Web Lock per origin and normalized package until release
  or tab termination. A host without Web Locks cannot claim a writer.
- A competing pane displays a saved snapshot and marks its tab read-only. Tool submissions
  require a live claim and recheck the generation after asynchronous work.
  A focused, visible, clean reader retries with a delay that increases from
  250 ms to five seconds. Focus and reconnect can trigger an earlier retry.
  If an acquisition is cancelled while checking the saved revision, the
  service releases the recovered claim when no other references remain.
  A clean copy reloads changed content and media with a new history. Dirty content stays
  local if the disk revision changed. Closing a conflicted canvas offers to
  save a separate package. Cancellation or a failed save keeps the edits
  open. A backup includes the saved base
  revision so recovery cannot silently overwrite a newer manifest. Older
  backups without a revision remain readable.
- The manifest is published last, after media verification, using the saved
  revision or exclusive creation. Failed saves retain the dirty copy.
  The claim coordinates Ash windows. External editors and filesystem aliases
  still require provider-level revision checks.

On desktop, `--agents-window --new-window` opens an independent window when
the primary Agent window is open. Each renderer has its own connection and
file subscriptions. Explicit extra windows are transient. Only the primary
window participates in startup restoration. While both windows are open,
closing a writer destroys its renderer so a hidden window cannot hold the
claim. The next writer reloads the saved revision before enabling input.

## CanvasEditor migration

Keep the [pane registration](../src/ash/sessions/contrib/canvasEditor/browser/canvasEditor.contribution.ts),
managed `ash-artifacts:/<kind>/<uuid>` resources, standalone mode URIs,
legacy `sites` identity, commands and contribution lifetimes. References
acquired by tools and secondary panes share the same working copy and store.

### Write path

1. The editor prepares a typed candidate. Bound tool batches enter the
   [Rust interpreter](../crates/canvas/src/store/tools.rs) against a checked
   base and host-approved images and libraries. Creation runs the same
   interpreter on an empty composition. Both paths use Rust for whole-text
   replacements, manual sizing, motion track translation and removals.
   A single group dimension determines the other. Conflicting dimensions
   fail the batch. Explicit dimensions override the corresponding layout
   axes before the host resolves text and container layout. Removing the last
   child prunes empty groups up the tree and preserves empty frames.
   Independent leaf moves return one ordered record per touched ID. Other
   batches use the [complete resolver](../crates/canvas/src/store/transaction.rs)
   for charts, instance overrides, bindings, layout, components and links.
   The WASM adapter validates the resulting projection once and keeps its
   prepared Rust root private until commit. It never sends the tree back as
   a separate write. A draft uses the same resolver on a temporary store.
2. The store plans insertion targets, sibling order, size variants and
   alignment against the base version. A sibling index refers to the original
   array. A null slot inserts a prepared subtree. The host keeps the same
   object references for untouched layers and allocates IDs for new layers.
   The browser coordinates Rust chart, resource, component, layout, link
   and connector operations with font measurement. Component resolution
   uses transaction-local layer handles, so it can inherit fields without
   serializing image or vector payloads. A [mode plan](../crates/canvas/src/store/file/modes.rs)
   propagates explicit changes to unpinned copies and selects the ancestors
   of affected subscribers. Plain positioning can skip feature resolution
   when Rust confirms the base contains only independent primitives and
   plain frames and the patch changes only leaf coordinates. The candidate
   is still private.
   Edits that preserve link fields, target identities and ownership skip
   link reconciliation. For stable topology the adapter sends changed records in preorder.
   A null children field tells Rust to retain the existing child order.
   Structural, asset and metadata edits submit the complete projection.
3. Rust stages a private root, checks identity, ownership and media references,
   then checks the version again on single-use commit. Undo, redo, Save As,
   deferred imports and font reflow all operate on the same history. The host
   receives the accepted projection before notifying listeners.
4. The [working copy](../src/ash/sessions/contrib/canvasEditor/browser/workingCopy/canvasWorkingCopy.ts)
   pins accepted tool bytes before observers can edit again. The existing save
   queue drains that snapshot before any later changes. Save, backup, export
   and restoration use the same v2 encoder. The host owns file revisions,
   media verification, grants and version archives. A captured restore checks
   the live revision even when undo has returned to identical content.
   The [exporter](../src/ash/sessions/contrib/canvasEditor/browser/export/canvasExport.ts)
   owns progress and cancellation within the same file operation guard.
   It checks the selected output and document snapshot before writing.

### Verification and recovery

The [transaction and scene checks](../crates/canvas/README.md#verification)
run through the production bindings. The desktop test opens the same
package in two renderer processes, edits the first, tries to write from
the reader and closes the writer. It checks the visible edit after handoff,
renames the document and verifies both changes after a cold reopen.

A failed transaction keeps the last good root. On a blocking defect, cancel
previews, drain saves and verify a v2 backup including media. Recovery can
use a compatible prior build. Reopening starts a new in-memory history.
Keep the original session open if the backup cannot be verified.

- **Rust and binding tests.** Run `just verify ash-canvas`, `just dependencies`,
  native and browser fixture replay and generated type checks. Compare full
  and incremental resolution after randomized edit, undo and redo sequences.
  Require zero unexplained differences in canonical bytes, errors, IDs,
  selection and history. Test malformed files and stale handles.
- **Editor tests.** Extend [model](../src/ash/sessions/contrib/canvasEditor/test/common/canvasModel.test.ts),
  [pane](../src/ash/sessions/contrib/canvasEditor/test/browser/canvasEditor.test.ts),
  [widget](../src/ash/sessions/test/browser/canvasEditorWidget.test.ts),
  [Slides](../src/ash/sessions/contrib/slides/test/browser/slidesView.test.ts)
  and [Motion](../src/ash/sessions/contrib/motion/test/browser/motion.test.ts).
  Verify visual and export fidelity for clips, effects, media, vector paths,
  font fallback, IME and caret alignment.
- **Integration tests.** Extend [artifact integration](../test/integration/browser/sessionsArtifacts.integration.spec.ts)
  with dirty reads, denied grants, concurrent tools, two windows, interrupted
  saves, external changes, disconnect, failed archival, backup and recovery.
  Check [layer boundaries](../test/architecture/layer-boundaries.test.ts).
- **Performance.** The [Chromium comparison](../crates/canvas/README.md#engine-comparison)
  measures model and scene operations on identical inputs. For desktop
  latency, replay identical pan, zoom, drag, text and playback traces
  in Electron on real files plus 1,000 and 10,000 objects, with one and two
  panes. Compare cold open, WASM bytes, memory after disposal, input-to-paint
  and frame p50/p95/p99, DOM mutations and bridge bytes. Set budgets from
  the baseline on named hardware. A one-object drag with no
  dependents must avoid whole-scene transfer and unrelated DOM rewrites.
