import type { NativeSnapshot } from '../storage/canvasPackage.js';
import { NativeBoard, NativeLeaf } from '../model/canvasNativeBoard.js';
import { canvasRuntime, dragCoordinate, type CanvasScene } from './canvasRuntime.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { CanvasBounds, CanvasPoint } from '../canvasGeometry.js';
import type { CanvasShape } from '../model/canvasDocument.js';
import { bufferedPath, traceContour } from '../model/canvasPathBuffer.js';
import { CanvasFrameSet, CanvasShapeIndex, canvasSlots, type ShapeEntry } from '../model/canvasShapes.js';
import { canvasPathFillContours, sameCanvasPathGeometry, type CanvasPathContour } from '../model/canvasVector.js';
import { canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours } from '../model/canvasVectorStroke.js';


type Path = Extract<CanvasShape, { kind: 'path'; }>;
type Contours = (shape: CanvasShape) => readonly CanvasPathContour[] | undefined;

// Fill and stroke often share a contour. Transfer its cubic controls once in
// design pixels. Rust indexes their hull and samples only actual hit candidates.
function region(path: Path, curves: number[]) {
	const ranges = new Map<CanvasPathContour, { start: number; end: number; }>();
	const points = (contour: CanvasPathContour) => {
		if (!contour.nodes.length) return [];
		const known = ranges.get(contour);
		if (known) return known;
		const start = curves.length;
		const { nodes, closed } = contour;
		curves.push(nodes[0].x * path.width, nodes[0].y * path.height);
		for (let i = 0; i < nodes.length - (closed ? 0 : 1); i++) {
			const { outgoing } = nodes[i];
			const next = nodes[(i + 1) % nodes.length];
			curves.push(outgoing.x * path.width, outgoing.y * path.height,
				next.incoming.x * path.width, next.incoming.y * path.height, next.x * path.width, next.y * path.height);
		}
		const range = { start, end: curves.length };
		ranges.set(contour, range);
		return range;
	};
	return {
		evenOdd: path.fillRule === 'evenodd',
		fill: canvasPathFillContours(path).map(points),
		strokes: canvasStrokeLayers(path).map(layer => ({
			alignment: layer.alignment, tolerance: (path.widthPoints?.length ? 0 : layer.width / 2) + 3,
			contours: layer.contours.map(contour => ({ closed: contour.closed, points: points(contour) })),
		})),
	};
}

// Detached slide scopes and previews may have no matching checkpoint.
// Build their hit curves directly from the compact stream in local pixels.
function nativeRegion(path: Path, leaf: NativeLeaf, curves: number[]) {
	const { width, height, closed } = path;
	const values = leaf.range.controls;
	let base = leaf.control;
	const fill = [], contours = [];
	const sink = {
		moveTo(x: number, y: number) { curves.push(x, y); },
		bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) { curves.push(x1, y1, x2, y2, x, y); },
		closePath() { /* The final cubic already returns to the first anchor. */ },
	};
	for (let index = 0; index < Math.max(leaf.contours, 1); index++) {
		const count = leaf.count(index), start = curves.length;
		traceContour(sink, values, base, count, width, height, closed);
		const points = { start, end: curves.length };
		if (closed) fill.push(points);
		contours.push({ closed, points });
		base += count * 6;
	}
	return { evenOdd: path.fillRule === 'evenodd', fill, strokes: [{ alignment: 'center', tolerance: path.strokeWidth / 2 + 3, contours }] };
}

function regions(shape: CanvasShape, curves: number[], resolve?: Contours) {
	if (shape.kind === 'path') {
		const leaf = NativeLeaf.get(shape);
		if (leaf) return [nativeRegion(shape, leaf, curves)];
		const result = [region(shape, curves)];
		for (const contours of [canvasVariableStrokeContours(shape), canvasEndpointContours(shape)]) {
			if (contours.length) result.push(region({
				...shape, network: undefined, nodes: contours[0].nodes, closed: true, subpaths: contours.slice(1),
				strokeWidth: 0, widthPoints: undefined, strokeAlignment: 'center', fillRule: 'nonzero',
			}, curves));
		}
		return result;
	}
	if (shape.kind === 'group' && shape.booleanOperation && resolve) {
		const contours = resolve(shape);
		if (!contours) return undefined;
		return contours.length ? [region({ ...shape, kind: 'path', nodes: contours[0].nodes, closed: contours[0].closed, subpaths: contours.slice(1), strokeWidth: 0 }, curves)] : [];
	}
	return undefined;
}

/** Reuse the checkpoint's placements for mixed boards. Only connector
 * outlines require the host stroke and endpoint contour builders. */
export function checkpointScene(root: NativeSnapshot['root'], frames: CanvasFrameSet) {
	if (NativeBoard.get(frames.shapes)) return root.scene();
	const { flat, dependencies } = frames.slots;
	const extras = [];
	const curves: number[] = [];
	for (const slot of dependencies) {
		const shape = flat[slot];
		if (shape.kind === 'path' && shape.connector) extras.push([slot, { regions: regions(shape, curves) }]);
	}
	return extras.length ? root.mixedScene(JSON.stringify(extras), Float64Array.from(curves)) : root.scene();
}

function properties(shape: CanvasShape, curves: number[], resolve?: Contours, sharedPath = false) {
	const clip = shape.kind === 'frame' && shape.clip;
	const atomic = shape.kind === 'frame' && (!!shape.instance || shape.component?.kind === 'main');
	const contours = sharedPath ? undefined : regions(shape, curves, resolve);
	if (!shape.locked && shape.visible !== false && !clip && !atomic && !contours) return undefined;
	return { locked: shape.locked, hidden: shape.visible === false, clip, atomic, regions: contours };
}

function project(shape: CanvasShape, previous: CanvasShape, parent: number | undefined, curves: number[], resolve?: Contours) {
	const { kind, x, y, width, height, rotation } = shape;
	const reuseRegions = kind === 'path' && previous.kind === 'path' && sameCanvasPathGeometry(shape, previous)
		&& shape.fillRule === previous.fillRule && shape.strokeWidth === previous.strokeWidth && shape.widthPoints === previous.widthPoints
		&& shape.strokeCap === previous.strokeCap && shape.strokeAlignment === previous.strokeAlignment && shape.strokeJoin === previous.strokeJoin;
	return {
		kind, parent, frame: [x, y, width, height, rotation],
		contentWidth: shape.kind === 'group' ? shape.contentWidth : undefined,
		reuseRegions: reuseRegions || undefined,
		...properties(shape, curves, resolve, reuseRegions),
	};
}

/** A translation leaves the slot table and paint order intact. Cache the
 * sibling offsets on the first move and replace only arrays along the active ancestry. */
interface LeafProjection {
	readonly roots: readonly CanvasShape[];
	readonly slot: number;
	readonly shape: CanvasShape;
	readonly index: CanvasShapeIndex;
}

function leafProjection(roots: readonly CanvasShape[], index: CanvasShapeIndex, source: CanvasShape) {
	const { flat, parents, dependencies } = index.slots;
	const slot = index.byId.get(source.id);
	if (slot === undefined || flat[slot] !== source || 'children' in source) return;
	if (dependencies.some(i => { const layer = flat[i]; return layer.kind === 'path' && layer.connector; })) return;
	const path: { slot: number; siblings: readonly CanvasShape[]; offset: number; }[] = [];
	for (let i: number | undefined = slot; i !== undefined; i = parents[i]) {
		const parent: number | undefined = parents[i];
		const owner = parent === undefined ? undefined : flat[parent];
		if (owner && (!('children' in owner) || owner.kind === 'group' && owner.booleanOperation)) return;
		const siblings = owner?.children ?? roots;
		const offset = siblings.indexOf(flat[i]);
		if (offset < 0) return;
		path.push({ slot: i, siblings, offset });
	}
	return (shape: CanvasShape) => {
		const changed = flat.slice();
		let items: CanvasShape[] | undefined;
		for (const step of path) {
			const layer = items ? { ...flat[step.slot], children: items } as CanvasShape : shape;
			changed[step.slot] = layer;
			items = step.siblings.slice();
			items[step.offset] = layer;
		}
		return { roots: items!, slot, shape, index: new CanvasShapeIndex({ ...index.slots, flat: changed }, index.byId) };
	};
}

/** A pane shares immutable placement and hit data until its first local patch. */
export class WasmCanvasScene extends Disposable {
	private scene: CanvasScene | undefined;
	private roots: readonly CanvasShape[] | undefined;
	private local?: CanvasShapeIndex;
	private board?: NativeBoard;
	private get index() { return this.board ?? this.local; }
	private get entries(): readonly ShapeEntry[] { return this.index?.entries ?? []; }
	private readonly comments = new Set<string>();
	private selected?: {
		readonly ids: ReadonlySet<string>;
		readonly entries: readonly ShapeEntry[];
		readonly worlds: readonly CanvasShape[];
		readonly locked: boolean;
		readonly blockedByAncestor: boolean;
	};
	private version?: string;
	private contours?: Contours;
	private drag?: readonly number[];
	private sample?: CanvasShape;
	private leaf?: {
		roots: readonly CanvasShape[];
		source: CanvasShape;
		project: ReturnType<typeof leafProjection>;
		last?: LeafProjection;
	};
	private path?: ReturnType<typeof bufferedPath>;
	private source?: CanvasShape;
	private template?: CanvasShape;
	private dx = NaN;
	private dy = NaN;
	private readonly external = new Set<number>();
	private readonly composited = new Set<number>();

	// Effects and backdrop snapshots can depend on offscreen siblings.
	private trackComposite(i: number, shape: CanvasShape): void {
		if (shape.comments?.length || shape.visible === false && (shape.kind === 'frame' || shape.kind === 'group')) this.comments.add(shape.id);
		else this.comments.delete(shape.id);
		if (shape.kind === 'text' || shape.kind === 'image') this.external.add(i);
		else this.external.delete(i);
		if (shape.effects || shape.blendMode) this.composited.add(i);
		else this.composited.delete(i);
	}

	get hasExternalContent(): boolean { return !!this.board?.images.length || this.external.size !== 0; }

	get requiresFullSvg(): boolean { return this.composited.size !== 0; }

	/** The pane replaces its ID set on edit. A preview can change world geometry
	 * without changing that set or the committed version. */
	selection(ids: ReadonlySet<string>) {
		if (this.selected?.ids === ids) return this.selected;
		const index = this.index!;
		const entries = ids.size ? index.selection(ids) : [];
		const ancestors = new Set<string>();
		const worlds: CanvasShape[] = [];
		let locked = false;
		for (const entry of entries) {
			worlds.push(entry.world);
			locked ||= !!entry.shape.locked;
			for (const id of entry.ancestors) ancestors.add(id);
		}
		const blockedByAncestor = ancestors.size > 0 && index.selection(ancestors).some(({ shape }) =>
			ids.has(shape.id) || shape.locked || shape.visible === false || shape.kind === 'frame' && !!shape.instance);
		return this.selected = { ids, entries, worlds, locked, blockedByAncestor };
	}

	commentEntries(active?: string): ShapeEntry[] {
		const ids = active && !this.comments.has(active) ? new Set([...this.comments, active]) : this.comments;
		return ids.size ? this.index!.selection(ids) : [];
	}

	draw({ x, y, width, height }: CanvasBounds) {
		if (!this.scene || this.requiresFullSvg) return;
		const rows = this.scene.draw(x, y, x + width, y + height);
		if (this.board) return { board: this.board, rows };
		// Rust returns preorder with the complete ancestor chain of each
		// visible slot. Group only those row offsets needed by the SVG host.
		const { flat, parents } = this.local!.slots;
		const siblings = new Map<CanvasShape | undefined, number[]>();
		const containers = new Map<CanvasShape, number>();
		for (let i = 0; i < rows.length; i += 11) {
			const shape = flat[rows[i]];
			if (shape.kind === 'frame' || shape.kind === 'group') containers.set(shape, i);
			const parent = parents[rows[i]];
			const key = parent === undefined ? undefined : flat[parent];
			const offsets = siblings.get(key);
			if (offsets) offsets.push(i);
			else siblings.set(key, [i]);
		}
		return { flat, rows, siblings, containers };
	}

	coveredBy({ x, y, width, height }: CanvasBounds): boolean {
		return !!this.scene?.coveredBy(x, y, x + width, y + height);
	}

	override dispose(): void {
		this.reset();
		super.dispose();
	}

	private clearDrag(): void {
		this.drag = this.leaf = undefined;
		this.template = this.source = this.sample = this.path = undefined;
	}

	private reset(): void {
		this.clearDrag();
		this.scene?.free();
		this.scene = undefined;
		this.composited.clear();
		this.external.clear();
		this.board = undefined;
		this.local = undefined;
		this.comments.clear();
		this.selected = undefined;
		this.roots = undefined;
	}

	/** A new topology gets a fresh index. Same-order edits transfer only the modified nodes. */
	update(shapes: readonly CanvasShape[], version: string, resolve?: Contours): readonly ShapeEntry[] {
		if (this.roots === shapes && this.version === version && this.contours === resolve) return this.entries;
		this.selected = undefined;
		const last = this.leaf?.last;
		if (last && last.roots === shapes && version === this.version && resolve === this.contours) {
			this.scene!.translate(last.slot, last.shape.x, last.shape.y);
			this.local = last.index;
			this.roots = shapes;
			return this.entries;
		}
		this.leaf = undefined;
		const shared = CanvasFrameSet.get(shapes);
		const board = NativeBoard.get(shapes);
		const delta = this.board && board?.delta(this.board);
		if (board && (delta !== undefined || shared?.scene)) {
			if (delta !== undefined) {
				if (version !== this.version) this.cancelDrag();
				const shape = board.shape(delta);
				this.scene!.translate(delta, shape.x, shape.y);
			} else {
				this.reset();
				this.scene = shared!.scene!.fork();
			}
			this.board = board;
			this.roots = shapes;
			this.version = version;
			this.contours = resolve;
			return board.entries;
		}
		// An ordinary same-topology edit can follow a native view (for
		// example a resize). Keep the active drag and its press transform.
		if (this.board && !shared?.scene) {
			const prior = this.board;
			const parents = new Array(prior.length).fill(prior.frame ? 0 : undefined);
			parents[0] = undefined;
			this.local = new CanvasShapeIndex({ flat: Array.from({ length: prior.length }, (_, i) => prior.shape(i)), parents, dependencies: [] }, prior.byId);
			for (const image of this.board.images) this.external.add(this.board.byId.get(image.id)!);
			this.board = undefined;
		}
		const slots = shared?.slots ?? canvasSlots(shapes);
		const { flat, parents } = slots;
		const previous = this.local?.slots;
		const changed: number[] = [];
		const curves: number[] = [];
		const rebuild = !!this.board || !!shared?.scene || !this.scene || resolve !== this.contours || flat.length !== previous?.flat.length || flat.some((shape, i) => {
			const before = previous.flat[i];
			if (previous.parents[i] !== parents[i]) return true;
			if (shape === before) return false;
			if (shape.id !== before.id || shape.kind !== before.kind) return true;
			changed.push(i);
			return false;
		});
		if (shared?.scene) {
			this.reset();
			this.scene = shared.scene.fork();
			for (let i = 0; i < flat.length; i++) this.trackComposite(i, flat[i]);
		} else if (rebuild) {
			this.reset();
			using local = shared ? undefined : new CanvasFrameSet(shapes, slots);
			const { frames } = shared ?? local!;
			const extras = [];
			for (let i = 0; i < flat.length; i++) {
				const shape = flat[i];
				this.trackComposite(i, shape);
				const extra = properties(shape, curves, resolve, shape.kind === 'path' && shared?.hasPath(i));
				if (extra) extras.push([i, extra]);
			}
			this.scene = new (canvasRuntime().CanvasScene)(frames, JSON.stringify(extras), Float64Array.from(curves));
		} else {
			if (version !== this.version) this.cancelDrag();
			const patches = changed.map(i => [i, project(flat[i], previous!.flat[i], parents[i], curves, resolve)]);
			if (patches.length) this.scene!.patch(JSON.stringify(patches), Float64Array.from(curves));
			for (const i of changed) this.trackComposite(i, flat[i]);
		}
		this.roots = shapes;
		this.version = version;
		this.contours = resolve;
		this.local = shared?.index ?? new CanvasShapeIndex(slots, this.local?.byId);
		return this.entries;
	}

	hit(point: CanvasPoint, deep: boolean, contours: boolean): CanvasShape | undefined {
		const slot = this.scene?.hit(point.x, point.y, deep, contours);
		return slot === undefined ? undefined : this.board?.shape(slot) ?? this.local!.slots.flat[slot];
	}

	/** Connector endpoints use the same scene and world coordinates as the drawing preview. */
	hitWorld(point: CanvasPoint): CanvasShape | undefined {
		const slot = this.scene?.hit(point.x, point.y, false, false);
		return slot === undefined ? undefined : this.index?.entry(slot).world;
	}

	beginDrag(version: string, shapes: readonly CanvasShape[]): boolean {
		this.cancelDrag();
		const slots = this.index?.byId;
		if (!this.scene || !slots || this.version !== version || shapes.some(shape => !slots.has(shape.id))) return false;
		const transforms = this.scene.beginDrag(version, Uint32Array.from(shapes, shape => slots.get(shape.id)!));
		if (!transforms.length) return false;
		// Copy the seven coefficients once. Samples then read ordinary numbers
		// without retaining a typed-array view across the whole gesture.
		this.drag = Array.from(transforms);
		return true;
	}

	previewRoots(roots: readonly CanvasShape[], shape: CanvasShape): readonly CanvasShape[] | undefined {
		const board = NativeBoard.get(roots);
		if (board) return board.translated(shape)?.roots;
		if (!this.source || this.sample !== shape || !this.local) return;
		if (!this.leaf && roots === this.roots) {
			this.leaf = { roots, source: this.source, project: leafProjection(roots, this.local, this.source) };
		}
		const leaf = this.leaf;
		if (leaf?.roots !== roots || leaf.source !== this.source || !leaf.project) return;
		if (shape !== leaf.last?.shape) leaf.last = leaf.project(shape);
		return leaf.last.roots;
	}

	preview(version: string, shapes: readonly CanvasShape[], delta: CanvasPoint): CanvasShape[] | undefined {
		const drag = this.drag;
		if (!drag || this.version !== version) return undefined;
		if (drag.length === 1) return this.previewSelection(version, shapes, delta, drag[0]);
		if (shapes.length !== 1) return undefined;
		const shape = shapes[0];
		if (this.source !== shape) {
			this.source = shape;
			this.path = shape.kind === 'path' ? bufferedPath(shape) : undefined;
			// Keep high-frequency samples on a plain data object. A buffered
			// path must keep its lazy accessors and never unpack during drag.
			this.template = this.path ? undefined : { ...shape };
		} else if (delta.x === this.dx && delta.y === this.dy) return [this.sample!];
		const x = dragCoordinate(drag[0], delta.x, delta.y, drag[2], drag[3], drag[4]);
		const y = dragCoordinate(drag[1], delta.x, delta.y, drag[2], drag[5], drag[6]);
		if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('invalidScene');
		const next = this.path?.placed(shape, x, y) ?? { ...this.template!, x, y };
		this.sample = next;
		this.dx = delta.x;
		this.dy = delta.y;
		return [next];
	}

	private previewSelection(version: string, shapes: readonly CanvasShape[], delta: CanvasPoint, count: number): CanvasShape[] | undefined {
		if (count !== shapes.length) return undefined;
		const positions = this.scene!.preview(version, delta.x, delta.y);
		return shapes.map((shape, i) => {
			const x = positions[2 * i], y = positions[2 * i + 1];
			const path = shape.kind === 'path' ? bufferedPath(shape) : undefined;
			return path?.placed(shape, x, y) ?? { ...shape, x, y };
		});
	}

	resize(version: string, delta: CanvasPoint, corner: CanvasPoint, proportional: boolean) {
		if (!this.drag || !this.scene || this.version !== version) return undefined;
		const values = this.scene.resize(version, delta.x, delta.y, corner.x, corner.y, proportional);
		if (!values.length) return undefined;
		const [x, y, width, height, scale, pivotX, pivotY] = values;
		return { bounds: { x, y, width, height }, siblings: values.length === 7 ? { scale, pivot: { x: pivotX, y: pivotY } } : undefined };
	}

	endDrag(version: string): boolean {
		this.clearDrag();
		return this.scene?.endDrag(version) ?? false;
	}

	cancelDrag(): void {
		this.clearDrag();
		this.scene?.cancelDrag();
	}
}

/** Pick within a detached scope, such as the original clipped page for asset insertion. */
export function hitTestCanvasShapes(shapes: readonly CanvasShape[], point: CanvasPoint, deep = false): CanvasShape | undefined {
	using scene = new WasmCanvasScene();
	scene.update(shapes, '');
	return scene.hit(point, deep, false);
}
