# Canvas documents

Design, Whiteboard, Slides and Motion share canvas documents. This contribution owns the browser model, commands, geometry adapters, rendering and package codecs. [Canvas Editor](../canvasEditor/README.md) owns the pane and working copy lifecycle. The [engine guide](../../../../../docs/canvas-engine.md) describes the native and WASM paths.

## One edit and one history

[DocumentCommands](common/commands/documentCommands.ts) translates an editor operation into an edit. [CanvasModel](common/model/canvasModel.ts) exposes an immutable document projection and coordinates the [write path](../../../../../docs/canvas-engine.md#write-path). [Rust Store](../../../../../crates/canvas/README.md#working-copy) owns the live ordered root, version, undo groups and redo stack. A prepared write applies only to its original base. A rejected or unchanged write preserves history.

A [pane scene](../../../../../crates/canvas/README.md#scenes) provides paint order, world transforms, picking and a versioned drag. The [WASM adapter](common/engine/wasmCanvasScene.ts) maps results to document IDs. Selection, camera and uncommitted previews belong to the pane. A gesture previews locally and commits once. Another pane sees the committed result and can undo it.

The [document codec](common/model/canvasDocument.ts) projects the ordered v2 object table. The v4 manifest describes the stored blocks. The format version, live edit version and saved file revision answer [different questions](../../../../../docs/canvas-engine.md#three-independent-version-checks). The [source codec](browser/storage/canvasSource.ts) packages content and media for [portable Ash files](../../../../../docs/design/export.md#editable-ash-files).

[Live editing](../../../../../crates/canvas-render/README.md#editing-a-board) and [still rendering](../../../../../crates/canvas-render/README.md#rendering-a-still) share Rust artwork, typography and compositing. Library covers, snapshots, slide thumbnails and static presentation pages have independent render targets.

## Geometry and layout

Documents use design pixels. At 100% zoom each unit corresponds to one CSS pixel regardless of device pixel density. Sibling order runs back to front. Picking searches the front first. Positive rotation is clockwise about the object center.

- **Frames** have local child coordinates, a background and optional clipping. Resizing a free frame preserves child geometry by default. Per-axis constraints can pin an edge or center, preserve both margins or scale with the parent.
- **Groups** transform their children together. Uniform scaling keeps the result representable when ungrouping folds the group transform into child positions, sizes and rotations. Ungrouping requires removing the group’s own animation first because a parent animation cannot always be folded into child keyframes.
- **Layers** acquire fresh object IDs when copied, including descendants. [Layer commands](common/commands/layerCommands.ts) use rotated bounds to align and distribute siblings. A single object can align to its parent frame.
- **Images** identify an asset and an exact version. Each placement keeps independent geometry and a normalized source crop. Duplicates can share the same original bytes. [Media previews](browser/rendering/canvasMedia.ts) are disposable. [Assets](../assets/README.md) owns the reusable source.

[Layout](common/model/layout.ts) measures content from the inside out and distributes available space to fill children. On a given axis, choosing fill fixes the parent's size. Choosing hug fixes children that would depend on that size. This prevents a sizing cycle. Setting an explicit dimension fixes that axis. Removing auto layout preserves the computed geometry and IDs.

Grid tracks support fixed, content and proportional sizes. A manual cell can leave gaps. Automatic placement scans in layer order, skips occupied cells and adds rows as needed. Reducing the track count keeps every child. Minima and maxima apply to fixed, hug and fill sizing. Extra space is redistributed when a child reaches a limit. If minima exceed the available space, the frame's clipping policy determines visibility.

## Components and resources

[Component commands](common/commands/componentCommands.ts) operate on main components, sets and instances. An instance refers to a main component by ID. Inherited layers retain their source identity. Explicit overrides name the fields owned by the instance so unrelated fields continue to inherit. Resolving a change updates the instance tree and its layout in the same transaction.

A set contains main components with unique property combinations. The matrix can be sparse. Variant switching matches overrides by layer name and hierarchy. Detaching an outer instance keeps nested associations. Parsing, swapping and pushing changes reject cycles.

[Resource commands](common/commands/resourceCommands.ts) edit variables, styles and accepted library versions. A layer inherits its parent's collection mode unless it selects another. Same-type aliases can cross collections and resolve in the target collection's effective mode. Cycles are invalid. Editing a shared style affects its references. Local changes can detach an individual binding while preserving the rest.

[Library updates](../canvasEditor/browser/workingCopy/canvasLibraries.ts) stage a candidate for review. Acceptance commits the selected version in one edit. Disabling a library hides picker entries while existing references keep resolving. See [Design systems](../design/README.md#design-systems) for publication and reuse.

## Text and animation

[Text layout](browser/rendering/text/canvasTextRendering.ts) supplies browser measurements to rendering and editing. Loaded fonts can change derived geometry without adding an undo step. Automatic width preserves explicit paragraphs. Automatic height wraps at the fixed width. Fixed boxes can overflow. Truncation and line limits affect display only. SVG uses XHTML `foreignObject` for browser layout, so text depends on font and viewer support.

Object motion stores duration in milliseconds, a loop flag and strictly increasing normalized keyframe times. Each keyframe carries a parent-relative position, rotation and opacity. Grouping and moving objects also transform their keyframes. Scrubbing changes the preview clock. Editing a keyframe changes the document. [Motion](../motion/README.md) describes film timing and output.

## Vector paths

[Vector commands](common/commands/vectorCommands.ts) edit topology and convert shapes. Path anchors and handles use fractions of the object's dimensions. The inspector displays local pixels. [Rounded corners](common/model/canvasVector.ts) derive from straight segments and leave the anchors intact. Short edges constrain smoothing before radius.

| Operation                      | Behavior to preserve                                                                                                                                                                                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Boolean operations and offsets | [Geometry](browser/rendering/canvasVectorGeometry.ts) keeps boolean operands editable. Subtraction starts with the bottom layer. Removing the last operand removes the group. Confirming an offset that erases a path deletes it in an undoable edit.           |
| Strokes                        | [Stroke geometry](common/model/canvasVectorStroke.ts) derives inner and outer strokes from closed contours and their fill rule. Open paths stay centered. Width points use multiples of stroke width. Dashed strokes and branching networks use constant width. |
| Branches and regions           | [Networks](common/model/canvasVectorNetwork.ts) store shared vertices and cubic edges. Boundary IDs identify filled regions. Traversal derives faces and holes. Only vertices with one incident edge get end caps or arrows.                                    |
| Text conversion                | [Text outlines](browser/rendering/text/canvasTextOutlines.ts) use the selected font, layout and glyph shaping. Flatten produces a compound path. Outline creates glyph layers. Missing fonts or glyphs must leave the editable text intact.                     |

## Paint and effects

[Paint](common/model/canvasPaint.ts) stores fills from top to bottom, each with visibility, opacity and blend mode. An absent `fills` list falls back to the legacy `fill`. An empty list explicitly removes all fills. Solid sRGB values use `#RRGGBB` or `#RRGGBBAA`. Changing the picker's display format leaves the document unchanged. Layers can pass blending through to the backdrop. Individual fills default to normal blending.

[SVG paint rendering](browser/rendering/svg/canvasPaintRendering.ts) uses SVG gradients for linear and radial fills. Angular and diamond fills embed PNG textures up to 2048 pixels on the long edge. Plus darker depends on the viewer's support for CSS backdrop filters.

[Effects](common/model/canvasEffects.ts) allow eight drop shadows, eight inner shadows, one layer blur and one background blur per layer. Hidden entries count toward the limits. The first edit converts a legacy shadow into the ordered list. Shadow spread applies to rectangles and ellipses and to clipped frames with a visible fill of at least 1% opacity.

[SVG effect rendering](browser/rendering/svg/canvasEffectRendering.ts) places drop shadows behind the content and inner shadows between fill and path stroke. Layer blur uses the composite. Background blur samples the preceding scene without accumulating prior background blurs. Progressive blur interpolates samples along a layer-relative axis. Equal radii give uniform blur. Coincident endpoints use the end radius. Export bounds account for effects and unclipped descendants.

## Verification

[Transaction tests](test/browser/canvasTransactions.test.ts) and [scene tests](test/browser/canvasScene.test.ts) exercise the engine boundary. [Geometry](test/common/canvasGeometry.test.ts), [vector networks](test/common/canvasVectorNetwork.test.ts), [resources](test/common/canvasResources.test.ts), [paint](test/common/canvasPaint.test.ts) and [effects](test/common/canvasEffects.test.ts) have focused cases. Check [packages](test/browser/canvasPackage.test.ts) and [exports](test/browser/canvasExport.test.ts) when a change affects stored data or rendering.
