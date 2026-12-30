# Ash Canvas engine

**Implementation status.** Stage 4 enables the Rust scene and edit store by
default in Whiteboard, Design, Slides and Motion. Each working copy owns one
[Rust store](../crates/canvas/src/store/mod.rs) shared by panes and bound tools.
[CanvasModel](../src/ash/sessions/contrib/canvasEditor/common/model/canvasModel.ts)
exposes an immutable projection. Each pane has its own [scene](#pane-scene).
[Writer ownership](#multiple-windows) follows the saved package across
windows. The original Rust subset remains a comparison fixture.
See the [Canvist study](research/canvist.md) for the original experiments.

## Decision

Build `ash-canvas` as a Rust library with a native API and a browser WASM
binding. Rust defines Ash documents, valid edits, history, geometry and view
behavior. The editor and agent tools submit intents to the same transaction
implementation. An open working copy owns one writable Rust instance in its
renderer. The App Server continues to authorize and dispatch agent operations.
The first renderer consumes incremental drawing data through the existing SVG
view. This design preserves the file format and editor entry points.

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
    Server -->|app/request| Host["Artifact host"]
    Host -->|acquire and verify| WC["CanvasWorkingCopy"]
    Views -->|edit on release| WC
    WC -->|one local command queue| Doc["Rust Document in WASM"]
    Doc -->|change set| Views
    Views -->|frame delta| Surface["SVG and DOM per pane"]
    Doc -->|frozen snapshot| WC
    WC -->|conditional write| Files["File service and version history"]
    Doc -.->|immutable input| Native["Optional native jobs"]
```

The Rust contract defines the behavior on both targets. Locating the live
instance next to the working copy gives synchronous reads of dirty content
and removes IPC from pointer movement. Running the same library natively
does not confer write authority.

| Owner                          | State and decisions                                                                                                                                 | Boundary                                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Rust document                  | Objects, relationships, resources, normalized edits, revision, undo and redo, resolved geometry and indexes                                         | One serialized stream of mutations. No filesystem, network, DOM or wall clock.                                             |
| Rust view                      | Scope, camera, selection, tool, snap state, gesture, transient text and playback sample                                                             | References a document handle. Can produce edits and frames. Cannot persist a change directly.                              |
| Browser pane and contributions | Focus, pointer capture, shortcuts, menus, accessible DOM, localization, inspector, clipboard, IME, animation scheduling and platform media decoders | Translate input, display query results, execute effects. Derive enabled controls from Rust capabilities.                   |
| Working copy and artifact host | Resource identity, references, binding and grants, approved assets, dirty reporting, save queue, backup, recovery, share and export                 | Hold the document handle, serialize submissions, invoke file services and record versions. Delegate undo and redo to Rust. |
| App Server                     | Caller and turn authorization, typed tool interface, host dispatch and connection-bound artifact write claims                                       | Keep the existing renderer connection. No pointer messages or second editable copy.                                        |
| Native consumer                | Validation, import checks, batch computation or export on an immutable snapshot                                                                     | Return a result tagged with the input version. Any proposed edit must go through the live owner.                           |

[CanvasWorkingCopyService](../src/ash/sessions/contrib/canvasEditor/browser/canvasWorkingCopyService.ts)
already lets a pane or a bound tool acquire the document in one renderer.
A tool with no open pane uses a transient reference without mounting a widget.
Closing one pane disposes its view, capture and surface. The document survives
while another reference, dirty recovery or an outstanding save needs it.
The final pane or tool reference drains outstanding saves and releases its claim.
An edited copy can retain media and undo history until window disposal. A
later acquisition checks the saved revision before reusing that history.
A native client may freely edit a private, detached document. Writes back to
an Ash resource require the same ownership and persistence checks.

## Rust modules

The Cargo package in `crates/canvas` follows the native and WASM layout of
[`ash-text`](../crates/text/Cargo.toml). The tree shows target boundaries.
The [first scenario](#first-scenario) uses flat `model.rs`, `codec.rs`,
`edit.rs` and `wasm.rs` modules behind `lib.rs`.

```text
crates/canvas/src/
  lib.rs                Document and View handles, queries, outcomes
  model/                Typed IDs, objects, containment, assets, resources, metadata
  codec/                Ash manifest reader, validator and canonical writer
  geometry/             Affine transforms, paths, bounds, stroke and contour tests
  text/                 Runs, measurement inputs, clusters, wrapping and caret maps
  edit/                 Intents, validation, transaction builder, history and changes
  features/             Design, Whiteboard, Slides and Motion policies and operations
  resolve/              Charts, bindings, layout, components and interaction links
  scene/                World entries, dependency edges, stacking, scopes and index
  view/                 Camera, selection, picking, tools, snapping and previews
  paint/                Ordered primitives, clips, effects, overlays and frame diffs
  bindings/wasm/        Handle lifetime, checked conversion, batching and errors
```

**Dependency direction.** `model` and `geometry` are leaves. The codec reads
and writes the model. Feature logic transforms typed data into draft changes.
The transaction builder invokes feature logic and resolution before publishing
the new model. Scene construction reads resolved data. Views query the scene
and produce intents. Paint reads the scene and a view snapshot. Only the
facade composes these parts. Neither scene nor paint calls editor commands.
The core has no dependency on Sessions, tool DTOs, App Server, Tokio or a GPU.
A read-only embed can create a view and render without an edit controller.

**Platform dependencies.** Evaluate `kurbo` for paths and transforms and
`rstar` for broad-phase lookup behind internal interfaces. First give the
resolver versioned measurement inputs from the [browser text measurer](../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasTextRendering.ts).
Keep font identity, fallbacks and metric versions explicit. Evaluate a shared
Rust shaper such as Parley against real fixtures before switching metrics.
Native callers that lack required fonts or matching measurements must report
incomplete layout and block layout-dependent writes. Isolate any later Vello/wgpu dependencies
in an optional renderer so ordinary edits and headless validation stay small.

### Feature policies

The host supplies the artifact kind and the persisted workspace mode separately.
[Motion uses Design mode](../src/ash/sessions/contrib/canvasEditor/common/canvasKinds.ts).
The kind controls available operations. It cannot be inferred from the mode
alone. Shared edits preserve feature data even when the corresponding UI is absent.

| Area       | Rust behavior                                                                                                       | Host behavior                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Shared     | Hierarchy, local transforms, order, grouping, copy ID remapping, vector networks, text, crops, comments and history | Selection controls, clipboard formats, text input, file pickers and comments panel |
| Design     | Components, overrides, libraries, variables, styles, auto layout, interaction targets and prototype traversal       | Library approval, inspector and prototype presentation                             |
| Whiteboard | Infinite board, ports, connector binding, routing and endpoint repair                                               | Connection affordances, navigation and shortcuts                                   |
| Slides     | Frame scope, overflow, layout, notes, cover, cue order, transitions and lazy page reconciliation                    | PPTX I/O, page strip, presenter window, clock and navigation                       |
| Motion     | Scene order, timing, keyframes, interpolation and motion adjustment on geometry edits                               | Timeline controls, media playback, scrub input and export orchestration            |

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

Keep a small host interface in `canvasEditor/common/engine/` and put the
loader and WASM handle wrappers in `canvasEditor/browser/engine/`. The
interface groups read queries, submissions, change subscriptions and view
creation. It imports generated Rust command and result types. A legacy
adapter translates those commands into existing model calls during rollout.
New features start with a Rust operation and a fixture, followed by a
binding and an editor action. A tool receives that operation only when the
tool schema explicitly exposes it.

Load WASM once per renderer, check the binding version before opening and
reject stale handles after disposal. Read projections by ID for inspectors
and by parent and range for the layers tree. Keep IDs stable across projection
updates. A command requiring uncached text measurements can request a batch
of metrics before commit. Resume against the same base and metric version.
Never hold a mutable document borrow across an asynchronous host call.

### Applying a batch

1. Check writer, base version, scope and capabilities. Build a private draft
   with structural sharing. Apply edits in order so a later edit can refer to
   an earlier insertion. Check UUIDs, uniqueness, containment, cycles,
   finite coordinates, asset versions, locks and feature-specific constraints.
   Keep explicit unlock available. Treat any change to existing tool access
   for locked layers as a separate policy decision with a compatibility test.
   Fail the entire batch on an invalid edit. Return its index, target and
   stable error code for host localization.
2. Preserve the ordering of [`CanvasModel.applyEdit`](../src/ash/sessions/contrib/canvasEditor/common/model/canvasModel.ts).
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

Use shared immutable roots for history initially. Undo and redo advance the
live revision even when they restore earlier bytes. Replacing the document
clears both stacks and creates a fresh epoch. Loading a deferred slide updates
matching placeholders in current and historical roots, retaining their IDs
and current positions. A deleted slide stays deleted. Font changes recompute
affected layouts across history. Neither action adds an undo entry. Only a
change to current persisted content advances the live edit revision for these
maintenance operations. Purely visual changes advance the frame generation.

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

Compare against [parent-space conversion](../src/ash/sessions/contrib/canvasEditor/common/model/canvasShapes.ts)
with a documented floating-point tolerance for geometry. Compare saved output
exactly after canonical formatting. Repeat with scale, snapping and a bound
connector as separate cases.

### Baseline finding on field order

An in-memory probe at `484189ea18` ran the example through
[`DocumentCommands.updateShapes`](../src/ash/sessions/contrib/canvasEditor/common/commands/documentCommands.ts)
and [`canvasEdits`](../src/ash/sessions/contrib/canvasEditor/common/commands/canvasEdits.ts)
followed by `CanvasModel.applyEdit`. Both reached `(20, 18)`. Undo restored
the original UI bytes, redo restored the edit and a codec round trip preserved
the values. The probe exercised the TypeScript model and commands in Node.
It did not exercise DOM input, App Server, disk I/O or Rust.

| Starting state                                                                         | UI and tool output            | Tool sets the existing value `y = 30` |
| -------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------- |
| Fresh frame and child constructed with `id, kind, x, y, width, height, rotation, fill` | Equal values, different bytes | Adds an undo entry                    |
| Same document after one encode and parse                                               | Equal values and bytes        | No undo entry                         |

The original writer preserved object insertion order. The tool reparsed the
manifest and the [reader](../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.ts)
rebuilt geometry before adding `kind`. Comparing serialized strings turned a
field reorder into an edit and changed the tool digest.
Stage 0 captured both cases. The editor now prepares simple primitives in
reader order and retains the prior root on a field-order-only change.
The comparison suite checks the redo branch and bytes. The
[bound-tool regression](../src/ash/sessions/test/browser/canvasEditorWidget.test.ts)
checks equal persisted content and artifact digests for the two edit paths.

## Views and rendering

### Pane scene

[CanvasEditorWidget](../src/ash/sessions/contrib/canvasEditor/browser/widget/canvasEditorWidget.ts)
creates a WASM scene from the initialized canvas runtime. The viewport
reports `data-canvas-engine="rust"` without a developer setting. A projection
failure falls back to the existing SVG view for that pane. Either view uses
the same document, undo owner, file format and tool permissions.

[The pane adapter](../src/ash/sessions/contrib/canvasEditor/browser/engine/wasmCanvasScene.ts)
feeds the active slide, board or sampled motion scene into Rust. It retains
the editor's immutable shape objects and projects geometry and sampled path
regions only. Rust resolves world frames, indexes bounds, picks in paint
order and computes translation and resize previews from the press snapshot.
The browser still owns pointer capture, selection IDs, curve sampling, text,
specialized handles, connector routing and layout commands. A release uses
the existing command path once. A page switch, cancellation or intervening
edit discards the gesture.

Structural changes rebuild the pane index. A stable topology sends changed
nodes and receives affected world frames. The adapter still scans shape
references when the root array changes. The SVG renderer preserves unchanged
subtrees by ID and reference, and refreshes dependent paint, media, text,
boolean and animation layers conservatively. See the
[comparison checks](../crates/canvas/README.md#verification).

### Target behavior

- **Scope first.** Resolve the view's board, slide or motion scene, presentation
  mode and time. Use the same projection for paint, pick, marquee, guides,
  accessibility and selection handles. Include off-frame objects on the
  active slide in edit mode. Apply presentation clipping separately.
- **Geometry once.** Compose parent transformations into world entries with
  paint order, visible bounds, clips and inverse transforms. Keep snap
  tolerances in screen pixels. Query a scoped spatial index, then walk
  candidates front to back through [Ash selection rules](../src/ash/sessions/contrib/canvasEditor/common/model/hitTest.ts).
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
| File `expectedRevision`             | [Working copy](../src/ash/sessions/contrib/canvasEditor/browser/canvasWorkingCopy.ts) and file provider. Conditional manifest write against the last observed disk revision.                                              | Keep unsaved changes, report the external change and offer recovery or Save a Copy.     |

### Tool path

Keep [`ArtifactCanvasEdit`](../crates/app-server-protocol/src/protocol/app_tools/artifact_edits.rs)
as a narrow, versioned tool vocabulary. The [App Server processor](../crates/app-server/src/server/request_processors/app_tools.rs)
dispatches through [`app/request`](../src/ash/sessions/services/appTools/browser/appServerAppToolsHost.ts).
The host preserves caller, connection, abort signal and the bound artifact.
The [draft provider](../src/ash/sessions/contrib/canvasEditor/browser/canvasDrafts.ts)
continues to handle both creation and edits.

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

### File compatibility

[The reader](../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.ts)
accepts legacy `version: 1` inputs. The [Rust writer](../crates/canvas/src/store/file.rs)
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
the file. Preserve exact bytes for unchanged canonical input. Compare saved
content with the current root on save completion. An edit during an await
stays dirty unless it returns to the saved content.

Verify and write media before publishing the manifest. A first managed save
uses exclusive creation. Save a Copy generates a new document ID and leaves
the owner unchanged. A standalone Save As that moves an existing identity
updates the document ID across history and resets the epoch only after the
destination succeeds. Backup and restore retain the manifest and referenced
bytes. [Artifact storage](artifacts.md) continues to own discovery, location
and version recovery.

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
- A competing pane displays a read-only saved snapshot. Tool submissions
  require a live claim and recheck the generation after asynchronous work.
  A focus change, reopen or reconnect can retry the claim. A clean copy
  reloads changed content and media with a new history. Dirty content stays
  local if the disk revision changed. Closing a conflicted canvas offers to
  save a separate package. Cancellation or a failed save keeps the edits
  open. A backup includes the saved base
  revision so recovery cannot silently overwrite a newer manifest. Older
  backups without a revision remain readable.
- The manifest is published last, after media verification, using the saved
  revision or exclusive creation. Failed saves retain the dirty copy.
  The claim coordinates Ash windows. External editors and filesystem aliases
  still require provider-level revision checks.

## CanvasEditor migration

Keep the [pane registration](../src/ash/sessions/contrib/canvasEditor/browser/canvasEditor.contribution.ts),
managed `ash-artifacts:/<kind>/<uuid>` resources, standalone mode URIs,
legacy `sites` identity, commands and contribution lifetimes. References
acquired by tools and secondary panes share the same working copy and store.
A comparison instance has no persistence, notification or user history effects.

### Stage 3 write path

1. The editor prepares a typed candidate. Bound tool batches enter the
   [Rust interpreter](../crates/canvas/src/store/tools.rs) against a checked
   base and host-approved images and libraries. Creation runs the same
   interpreter on an empty composition. Both paths use Rust for whole-text
   replacements and motion track translation.
2. The host still performs rich file validation, chart resolution, instance
   overrides, layout, font measurement, resource resolution, interaction
   cleanup and connector routing. These operations construct an immutable
   candidate. Only the store can accept it. For stable topology the adapter
   sends changed records in preorder. A null children field tells Rust to
   retain the existing child order. Structural, asset and metadata edits
   submit the complete projection.
3. Rust stages a private root, checks identity, ownership and media references,
   then checks the version again on single-use commit. Undo, redo, Save As,
   deferred imports and font reflow all operate on the same history. The host
   receives the accepted projection before notifying listeners.
4. The [working copy](../src/ash/sessions/contrib/canvasEditor/browser/canvasWorkingCopy.ts)
   pins accepted tool bytes before observers can edit again. The existing save
   queue drains that snapshot before any later changes. Save, backup, export
   and restoration use the same v2 encoder. The host owns file revisions,
   media verification, grants and version archives. A captured restore checks
   the live revision even when undo has returned to identical content.

### Changes by owner

The table uses paths within [`canvasEditor/`](../src/ash/sessions/contrib/canvasEditor).
Sibling filenames in a row share the same directory.

| Current owner                                                                                                                                                                                                                                                             | During migration                                                                                                                                           | End state                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `browser/canvasEditor.ts`, `canvasWorkspace.ts`, `canvasWorkingCopyService.ts`                                                                                                                                                                                            | Preserve acquire, mount and disposal. Create one engine per working copy and one view per mount.                                                           | Pane and workspace manage layout, focus, actions and references.                                      |
| `browser/canvasWorkingCopy.ts`, `canvasComments.ts`                                                                                                                                                                                                                       | Add a document port for projections, submit, history, freeze, restore and change events. Move title, media, comments, imports and recovery through it.     | Host owns I/O and subscriptions. Rust owns document changes.                                          |
| `common/model/canvasModel.ts`, `canvasDocument.ts` and resolvers                                                                                                                                                                                                          | Wrap the current model behind the port. Replay fixtures in Rust. Expose read-only compatibility projections for remaining consumers.                       | Retire the TS codec, mutation pipeline and history after the last consumer moves.                     |
| `common/commands/{document,component,resource,vector}Commands.ts`                                                                                                                                                                                                         | Replace `applyEdit(shapes)`, `replaceShape` and `editSiblings(callback)` callers with semantic commands.                                                   | Keep action registration and UI adaptation. Remove duplicated edit math and validation.               |
| `browser/canvasDrafts.ts`, `common/commands/canvasEdits.ts`                                                                                                                                                                                                               | Compare all tool variants, including `BindDesign`, `SlideExit` and `Scene`, plus mixed batches with a failing last edit.                                   | Retain grant resolution and archival. Delete the TS JSON mutation path.                               |
| `browser/controller/canvasEditorInputController.ts` and `browser/widget/canvasTextEditor.ts`                                                                                                                                                                              | Forward samples and composition ranges. Compare preview, hit, selection and release outcomes.                                                              | Retain browser capture, focus and IME integration.                                                    |
| [Widget](../src/ash/sessions/contrib/canvasEditor/browser/widget/canvasEditorWidget.ts), [view](../src/ash/sessions/contrib/canvasEditor/browser/widget/canvasEditorView.ts) and [contributions](../src/ash/sessions/contrib/canvasEditor/browser/canvasEditorBrowser.ts) | Replace `renderShapes`, `hitTest` and `getScene` with scoped frame queries. Convert shape factories to intents and `afterRender` to read-only projections. | Retain SVG presentation, accessible content, toolbars, inspector, overlays and presentation controls. |

### Delivery order and exit criteria

| Stage                       | Deliverable                                                                                                                                                                         | Gate to advance                                                                                                                                                                                             |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Capture                  | Introduce the document port with the current model as the only writer. Capture canonical fixtures, action traces and performance baselines for all kinds.                           | Existing tests pass unchanged. Record every writer, including tools, import, clipboard, comments, text and mode-specific code.                                                                              |
| 1. Compare transactions     | Add `ash-canvas` to Cargo and [the WASM build](../build/browser_wasm.py). Implement the rotated-frame scenario, v2 subset, rejection, undo, redo and save/reopen in a test harness. | Native and WASM results match the normalized TS baseline and pass both [field-order cases](#baseline-finding-on-field-order). Unsupported inputs leave the original untouched. No production writer change. |
| 2. Compare views            | Build scene scope, precise picking, preview, selection and incremental SVG behind a development switch. Feed committed TS snapshots into the read-only engine.                      | Two panes, locked overlap, clipped groups, hidden pages, cancellation and stale view events pass. Incremental frames match full rebuilds.                                                                   |
| 3. Complete the write paths | Port shared commands, codec, history maintenance, tool batches and feature policies. Wire ownership and recovery. Exercise real writes on isolated copies.                          | No direct mutation remains outside the legacy adapter for the candidate kind. Every enabled command, supported input and file round trip passes.                                                            |
| 4. Enable by kind           | Start with Whiteboard after connector parity, then Design, Slides and Motion. Require shared capability checks for embedded features, including Motion in Design.                   | Test a clean reopen in both engines and recovery of dirty content. Enable shared resources only after storage enforces ownership.                                                                           |
| 5. Retire legacy code       | Remove the old writer, duplicated geometry, comparison mode and temporary projections after all supported hosts pass.                                                               | No legacy call sites, fixtures pass through the public Rust boundary and the rollback window has closed. SVG remains supported independently.                                                               |

Stages 3 and 4 repeat for each kind. Whiteboard exercises the shared spatial
and gesture code without depending on slide import or a timeline. Design
then establishes component and resource semantics used by richer documents.
The following checks cover direct callers outside the common editor.

- **Whiteboard** moves `whiteboard/browser/whiteboardConnections.ts` to bind,
  detach and reconnect intents. Verify deleting a target and undoing it.
- **Design** moves `design/common/interactionCommands.ts` to typed links.
  Verify instance inheritance, detached overrides, missing libraries and
  removal of a linked destination.
- **Slides** moves `slides/browser/slideLayouts.ts` and `slidesWorkspace.ts`
  through layout, notes and cover operations. Verify grouped undo, a moved
  or deleted placeholder during import, presentation and slide exits.
- **Motion** moves `motion/common/motionCommands.ts` and browser
  `motionEditor.ts`, `motionDraft.ts` and `designMotionWidget.ts` to timeline
  intents and sampled views. Verify playback never dirties a document and
  transform edits adjust keyframes exactly once.

### Rollback and validation

The renderer initializes the binding once. Initialization failure rejects
canvas opens and leaves other editors available. A failed operation before
commit retains the last good root. Keep the writer fixed for the session. On a
blocking defect, stop new submissions, cancel previews, drain saves and
capture a verified v2 backup with media. Reopen from a clean file or restore
the backup as dirty in the previous engine. A reopen loses in-memory undo
history. If recovery cannot be verified, preserve the original session and
disable cutover for new opens. After retirement, rollback uses a compatible
prior build and the same backup path.

The [stage 0 through 4 checks](../crates/canvas/README.md#verification) cover
the basic document and view boundaries. The full rollout still requires these gates.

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
- **Performance.** Replay identical pan, zoom, drag, text and playback traces
  in Electron on real files plus 1,000 and 10,000 objects, with one and two
  panes. Compare cold open, WASM bytes, memory after disposal, input-to-paint
  and frame p50/p95/p99, DOM mutations and bridge bytes. Set budgets from
  stage 0 on named hardware before rollout. A one-object drag with no
  dependents must avoid whole-scene transfer and unrelated DOM rewrites.
  Investigate regressions before enabling a kind.
