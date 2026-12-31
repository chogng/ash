import type { NativeSnapshot } from '../model/canvasPackage.js';
import { NativeBoard, NativeLeaf } from '../model/canvasNativeBoard.js';
import { canvasRuntime, type CanvasScene } from './canvasRuntime.js';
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

/** A pane shares immutable placement and hit data until its first local patch. */
export class WasmCanvasScene extends Disposable {
	private scene: CanvasScene | undefined;
	private roots: readonly CanvasShape[] | undefined;
	private local?: CanvasShapeIndex;
	private board?: NativeBoard;
	private get index() { return this.board ?? this.local; }
	private get entries(): readonly ShapeEntry[] { return this.index?.entries ?? []; }
	private readonly comments = new Set<string>();
	private version?: string;
	private contours?: Contours;
	private transforms?: Float64Array;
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

	entry(id: string): ShapeEntry {
		const index = this.index!;
		return index.entry(index.byId.get(id)!);
	}

	selection(ids: ReadonlySet<string>): ShapeEntry[] {
		return ids.size ? this.index!.selection(ids) : [];
	}

	commentEntries(active?: string): ShapeEntry[] {
		return this.selection(active && !this.comments.has(active) ? new Set([...this.comments, active]) : this.comments);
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

	/** Project only the paint tree. Editing and picking always see the original slots. */
	paintShapes({ x, y, width, height }: CanvasBounds): readonly CanvasShape[] {
		const slots = this.requiresFullSvg ? undefined : this.scene?.viewport(x, y, x + width, y + height);
		if (!slots) return this.roots ?? [];
		const roots: CanvasShape[] = [];
		const groups = new Map<number, CanvasShape[]>();
		for (const slot of slots) {
			const parent = this.board ? slot && this.board.frame ? 0 : undefined : this.local!.slots.parents[slot];
			const siblings = parent === undefined ? roots : groups.get(parent)!;
			const shape = this.board?.shape(slot) ?? this.local!.slots.flat[slot];
			if (shape.kind === 'frame' || shape.kind === 'group') {
				const children: CanvasShape[] = [];
				groups.set(slot, children);
				// A boolean path consumes all operands, even those outside the view.
				siblings.push(shape.kind === 'group' && shape.booleanOperation ? shape : { ...shape, children });
			} else {
				siblings.push(shape);
			}
		}
		return roots;
	}

	override dispose(): void {
		this.reset();
		super.dispose();
	}

	private reset(): void {
		this.transforms = undefined;
		this.scene?.free();
		this.scene = undefined;
		this.composited.clear();
		this.external.clear();
		this.board = undefined;
		this.local = undefined;
		this.comments.clear();
		this.roots = undefined;
	}

	/** A new topology gets a fresh index. Same-order edits transfer only the modified nodes. */
	update(shapes: readonly CanvasShape[], version: string, resolve?: Contours): readonly ShapeEntry[] {
		if (this.roots === shapes && this.version === version && this.contours === resolve) return this.entries;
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

	beginDrag(version: string, shapes: readonly CanvasShape[]): boolean {
		this.cancelDrag();
		const slots = this.index?.byId;
		if (!this.scene || !slots || this.version !== version || shapes.some(shape => !slots.has(shape.id))) return false;
		const transforms = this.scene.beginDrag(version, Uint32Array.from(shapes, shape => slots.get(shape.id)!));
		if (!transforms.length) return false;
		this.transforms = transforms;
		return true;
	}

	previewRoots(roots: readonly CanvasShape[], shape: CanvasShape): readonly CanvasShape[] | undefined {
		return NativeBoard.get(roots)?.translated(shape)?.roots;
	}

	preview(version: string, shapes: readonly CanvasShape[], delta: CanvasPoint): CanvasShape[] | undefined {
		const transforms = this.transforms;
		if (!transforms || this.version !== version || shapes.length * 5 !== transforms.length) return undefined;
		// Rust fixes the inverse parent transforms at press. Samples need no
		// string conversion, trigonometry or allocation on the WASM heap.
		const preview = new Array<CanvasShape>(shapes.length);
		for (let i = 0; i < shapes.length; i++) {
			const offset = i * 5;
			const scale = transforms[offset + 2], cos = transforms[offset + 3], sin = transforms[offset + 4];
			const dx = delta.x / scale, dy = delta.y / scale;
			const x = transforms[offset] + (dx * cos - dy * sin);
			const y = transforms[offset + 1] + (dx * sin + dy * cos);
			if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('invalidScene');
			const shape = shapes[i];
			const path = shape.kind === 'path' ? bufferedPath(shape)?.placed(shape, x, y) : undefined;
			preview[i] = path ?? { ...shape, x, y };
		}
		return preview;
	}

	resize(version: string, delta: CanvasPoint, corner: CanvasPoint, proportional: boolean) {
		if (!this.transforms || !this.scene || this.version !== version) return undefined;
		const values = this.scene.resize(version, delta.x, delta.y, corner.x, corner.y, proportional);
		if (!values.length) return undefined;
		const [x, y, width, height, scale, pivotX, pivotY] = values;
		return { bounds: { x, y, width, height }, siblings: values.length === 7 ? { scale, pivot: { x: pivotX, y: pivotY } } : undefined };
	}

	endDrag(version: string): boolean {
		this.transforms = undefined;
		return this.scene?.endDrag(version) ?? false;
	}

	cancelDrag(): void {
		this.transforms = undefined;
		this.scene?.cancelDrag();
	}
}

/** Pick within a detached scope, such as the original clipped page for asset insertion. */
export function hitTestCanvasShapes(shapes: readonly CanvasShape[], point: CanvasPoint, deep = false): CanvasShape | undefined {
	using scene = new WasmCanvasScene();
	scene.update(shapes, '');
	return scene.hit(point, deep, false);
}
