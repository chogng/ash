import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { snapshots } from './canvasSnapshot.js';
import { NativeBoard, lazyEntries, selectedEntries } from './canvasNativeBoard.js';
import { bufferedPath } from './canvasPathBuffer.js';
import { canvasRuntime, type CanvasFrames, type CanvasScene } from '../engine/canvasRuntime.js';
import { isFiniteNumber } from '../../../../../base/common/numbers.js';
import { isRecord } from '../../../../../base/common/types.js';
import { localize, localize2 } from '../../../../../nls.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { placeCanvasFrame, rotateCanvasDelta, type CanvasBounds, type CanvasFrame, type CanvasPoint } from '../canvasGeometry.js';
import type { CanvasAsset, CanvasDocument, CanvasPathNode, CanvasShape } from './canvasDocument.js';
import type { CanvasPathContour } from './canvasVector.js';

const canvasEndpointStyles = ['butt', 'round', 'square', 'line-arrow', 'triangle-arrow', 'reverse-triangle', 'diamond-arrow', 'circle-arrow'] as const;
export type CanvasEndpoint = typeof canvasEndpointStyles[number];

export interface CanvasVertex extends CanvasPoint {
	readonly mirroring?: 'none' | 'angle' | 'angle-length';
	readonly cornerRadius?: number;
	/** Applies only while this anchor is an open endpoint. */
	readonly endpoint?: CanvasEndpoint;
}

export function isCanvasOption<T extends string>(value: unknown, choices: readonly T[]): value is T {
	return choices.some(choice => choice === value);
}

export function canvasPathNodeCount(shape: Extract<CanvasShape, { kind: 'path'; }>): number {
	return bufferedPath(shape)?.counts[0] ?? shape.nodes.length;
}

/** Compact boards have no keyframes. Avoid materializing their leaf shapes. */
export function animatedCanvasLayers(shapes: readonly CanvasShape[]): readonly CanvasShape[] {
	return NativeBoard.get(shapes) ? [] : flattenCanvasShapes(shapes).filter(shape => shape.motion);
}

export function isVisible(shape: CanvasShape): boolean {
	return shape.visible !== false && shape.opacity !== 0;
}

export function isVisibleFrame(shape: CanvasShape): boolean {
	return shape.kind === 'frame' && isVisible(shape);
}

// The editing renderer keeps hidden descendants in the SVG. Exclude them before embedding any media.
export function visibleShape<T extends CanvasShape>(shape: T): T {
	if (shape.kind !== 'frame' && shape.kind !== 'group') return shape;
	const children = shape.children.filter(isVisible).map(visibleShape);
	return { ...shape, children };
}

export function isCanvasPoint(value: unknown): value is CanvasPoint {
	return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y) && Object.keys(value).length === 2;
}

export function isCanvasVertex(value: unknown): value is CanvasVertex {
	return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y)
		&& (value.mirroring === undefined || isCanvasOption(value.mirroring, ['none', 'angle', 'angle-length']))
		&& (value.cornerRadius === undefined || isFiniteNumber(value.cornerRadius) && value.cornerRadius >= 0)
		&& (value.endpoint === undefined || isCanvasOption(value.endpoint, canvasEndpointStyles))
		&& Object.keys(value).every(key => ['x', 'y', 'mirroring', 'cornerRadius', 'endpoint'].includes(key));
}

/** Frame children use local coordinates; selection outlines and input use their world geometry. */
type Container = Extract<CanvasShape, { kind: 'frame' | 'group'; }>;
export interface ShapeEntry {
	readonly ancestors: readonly string[];
	readonly shape: CanvasShape;
	readonly world: CanvasShape;
	/** Path painting needs only the placed frame, even inside large groups. */
	readonly worldFrame?: CanvasFrame;
	readonly parent: Container | undefined;
	readonly parentScale: number;
}

export function canvasParentDelta(entry: ShapeEntry, delta: CanvasPoint): CanvasPoint {
	return rotateCanvasDelta(delta, entry.shape.rotation - entry.world.rotation, entry.parentScale);
}

/** Keyframes use the shape's dimensions but have independent positions and angles. */
function transformCanvasShape(shape: CanvasShape, transform: (frame: CanvasFrame) => CanvasFrame, geometry = transform(shape)): CanvasShape {
	const placed = { ...shape, ...geometry };
	if (!shape.motion) return placed;
	const { width, height } = shape;
	const keyframes = shape.motion.keyframes.map(frame => {
		const { x, y, rotation } = transform({ ...frame, width, height });
		return { ...frame, x, y, rotation };
	});
	return { ...placed, motion: { ...shape.motion, keyframes } };
}

function placeCanvasShape(parent: CanvasFrame, shape: CanvasShape, scale: number, world?: CanvasFrame): CanvasShape {
	if (world && !shape.motion) return { ...shape, ...world };
	return transformCanvasShape(shape, child => placeCanvasFrame(parent, child, scale), world);
}

/** Model and pane queries use identical preorder slots, including sampled motion and slide scopes. */
export function canvasSlots(shapes: readonly CanvasShape[]) {
	const parents: (number | undefined)[] = [];
	const dependencies: number[] = [];
	return { flat: preorder(shapes, parents, dependencies), parents, dependencies };
}

function preorder(shapes: readonly CanvasShape[], parents?: (number | undefined)[], dependencies?: number[]) {
	const flat: CanvasShape[] = [];
	const visit = (siblings: readonly CanvasShape[], parent?: number) => {
		for (const shape of siblings) {
			const slot = flat.push(shape) - 1;
			parents?.push(parent);
			// Retain only the subscribers needed by a mode edit. Most slots
			// contain plain geometry with no resource or routing dependencies.
			if (dependencies && (shape.bindings || shape.styleBindings || shape.sourceId ||
				shape.kind === 'path' && shape.connector || shape.kind === 'frame' && shape.instance ||
				shape.kind === 'text' && shape.textRuns?.some(run => run.styleId))) dependencies.push(slot);
			if (shape.kind === 'frame' || shape.kind === 'group') visit(shape.children, slot);
		}
	};
	visit(shapes);
	return flat;
}

/** Entries can outlive the scene that painted them. Resolve just the
 * requested ancestry with the same Rust placement used by the scene. */
export class CanvasShapeIndex {
	private readonly cache: ShapeEntry[] = [];
	private ids?: ReadonlyMap<string, number>;
	private all?: readonly ShapeEntry[];

	constructor(readonly slots: ReturnType<typeof canvasSlots>, ids?: ReadonlyMap<string, number>) { this.ids = ids; }

	get byId(): ReadonlyMap<string, number> { return this.ids ??= canvasSlotIndex(this.slots.flat); }
	get entries(): readonly ShapeEntry[] { return this.all ??= lazyEntries(this.slots.flat.length, i => this.entry(i)); }

	get(id: string): ShapeEntry | undefined {
		const slot = this.byId.get(id);
		return slot === undefined ? undefined : this.entry(slot);
	}

	selection(ids: ReadonlySet<string>): ShapeEntry[] { return selectedEntries(this, ids); }

	entry(slot: number): ShapeEntry {
		if (this.cache[slot]) return this.cache[slot];
		const shape = this.slots.flat[slot], owner = this.slots.parents[slot];
		if (owner === undefined) return this.cache[slot] = { shape, world: shape, parentScale: 1, parent: undefined, ancestors: [] };
		const ancestor = this.entry(owner);
		const parent = ancestor.shape as Container;
		const parentScale = ancestor.parentScale * (parent.kind === 'group' ? parent.width / parent.contentWidth : 1);
		const frame = placeCanvasFrame(ancestor.world, shape, parentScale);
		let world: CanvasShape | undefined;
		return this.cache[slot] = {
			shape, parent, parentScale, ancestors: [...ancestor.ancestors, parent.id],
			worldFrame: shape.kind === 'path' ? frame : undefined,
			get world() {
				return world ??= (shape.kind === 'path' && !shape.motion ? bufferedPath(shape)?.placed(frame) : undefined)
					?? placeCanvasShape(ancestor.world, shape, parentScale, frame);
			},
		};
	}
}

/** Keep an absent ID in the selection count. Rust ignores its out-of-range slot. */
export function canvasSelectionSlots(index: { readonly byId: ReadonlyMap<string, number>; }, ids: ReadonlySet<string>): Uint32Array {
	const slots = new Uint32Array(ids.size);
	if (ids.size) {
		const { byId } = index;
		let i = 0;
		for (const id of ids) slots[i++] = byId.get(id) ?? -1;
	}
	return slots;
}

export function canvasSlotIndex(flat: readonly CanvasShape[]): ReadonlyMap<string, number> {
	const slots = new Map<string, number>();
	for (let i = 0; i < flat.length; i++) slots.set(flat[i].id, i);
	return slots;
}

// Only the current immutable projection can lend frames to a pane. A preview
// or different slide gets its own short-lived tree and an independent index.
const frameKinds = { rectangle: 0, ellipse: 1, frame: 2, group: 3, path: 4, image: 5, text: 6 } satisfies Record<CanvasShape['kind'], number>;

export class CanvasFrameSet {
	private static readonly active = new WeakMap<readonly CanvasShape[], CanvasFrameSet>();

	static get(shapes: readonly CanvasShape[]) { return this.active.get(shapes); }

	private projection?: CanvasShapeIndex;
	get index(): CanvasShapeIndex { return this.projection ??= new CanvasShapeIndex(this.slots); }

	constructor(readonly shapes: readonly CanvasShape[], private resolved?: ReturnType<typeof canvasSlots>) { }

	get slots(): ReturnType<typeof canvasSlots> { return this.resolved ??= canvasSlots(this.shapes); }

	private local?: CanvasFrames;
	private native?: CanvasScene;
	private createScene?: () => CanvasScene;
	get scene(): CanvasScene | undefined { return this.native ??= this.createScene?.(); }

	get frames(): CanvasFrames {
		if (this.local) return this.local;
		const { flat, parents } = this.slots;
		const rows = new Float64Array(flat.length * 7);
		const kinds = new Uint8Array(flat.length);
		for (let i = 0; i < flat.length; i++) {
			const shape = flat[i], offset = i * 7;
			kinds[i] = frameKinds[shape.kind] ?? 255;
			rows[offset] = parents[i] ?? -1;
			rows[offset + 1] = shape.x;
			rows[offset + 2] = shape.y;
			rows[offset + 3] = shape.width;
			rows[offset + 4] = shape.height;
			rows[offset + 5] = shape.rotation;
			rows[offset + 6] = shape.kind === 'group' ? shape.contentWidth : 0;
		}
		return this.local = new (canvasRuntime().CanvasFrames)(rows, kinds);
	}

	private pathSlots?: ReadonlySet<number>;
	private bind?: () => Uint32Array;

	// Existing panes patch in place. Only a new pane needs to bind the
	// checkpoint controls to a freshly constructed frame table.
	attachPaths(bind: () => Uint32Array): void {
		this.bind = bind;
		CanvasFrameSet.active.set(this.shapes, this);
	}

	hasPath(slot: number): boolean {
		if (this.bind) {
			this.pathSlots = new Set(this.bind());
			this.bind = undefined;
		}
		return this.pathSlots?.has(slot) ?? false;
	}

	attach(source: Uint32Array | CanvasScene | (() => CanvasScene)): void {
		if (typeof source === 'function') {
			this.createScene = source;
		} else if (source instanceof Uint32Array) {
			if (source.length) this.pathSlots = new Set(source);
		} else {
			this.native = source;
		}
		CanvasFrameSet.active.set(this.shapes, this);
	}

	dispose(): void {
		if (CanvasFrameSet.get(this.shapes) === this) CanvasFrameSet.active.delete(this.shapes);
		this.native?.free();
		this.local?.free();
	}

	[Symbol.dispose](): void { this.dispose(); }
}

export function getCanvasShapeEntries(shapes: readonly CanvasShape[]): readonly ShapeEntry[] {
	const board = NativeBoard.get(shapes);
	if (board) return board.entries;
	return (CanvasFrameSet.get(shapes)?.index ?? new CanvasShapeIndex(canvasSlots(shapes))).entries;
}

/** Containers retain the only copy of their children; consumers derive identity lookup from this tree. */
export function flattenCanvasShapes(shapes: readonly CanvasShape[]): readonly CanvasShape[] {
	return CanvasFrameSet.get(shapes)?.slots.flat ?? preorder(shapes);
}

/** Skip unchanged branches without allocating a flattened document. Only
 * owned snapshots can be reused across calls from mutable import code. */
export function canvasTreeSome(match: (shape: CanvasShape) => boolean) {
	const cache = new WeakMap<readonly CanvasShape[], boolean>();
	const visit = (shapes: readonly CanvasShape[]): boolean => {
		const cached = cache.get(shapes);
		if (cached !== undefined) return cached;
		const found = shapes.some(shape => match(shape) || 'children' in shape && visit(shape.children));
		if (snapshots.has(shapes)) cache.set(shapes, found);
		return found;
	};
	return visit;
}

/** Place a child and its motion in the parent coordinate space of a uniformly scaled group. */
export function canvasGroupChildGeometry(group: Extract<CanvasShape, { kind: 'group'; }>, child: CanvasShape): CanvasShape {
	return placeCanvasShape(group, child, group.width / group.contentWidth);
}

/** Preserve immutable sibling lists when a layout or resource pass leaves every child unchanged. */
export function mapCanvasSiblings(shapes: readonly CanvasShape[], resolve: (shape: CanvasShape, index: number) => CanvasShape): readonly CanvasShape[] {
	let changed: CanvasShape[] | undefined;
	for (let i = 0; i < shapes.length; i++) {
		const next = resolve(shapes[i], i);
		if (next !== shapes[i]) changed ??= shapes.slice(0, i);
		changed?.push(next);
	}
	return changed ?? shapes;
}

/** Apply an immutable edit in tree order. Undefined preserves a subtree and null removes it. */
export function mapCanvasShapes(shapes: readonly CanvasShape[], edit: (shape: CanvasShape) => CanvasShape | null | undefined): readonly CanvasShape[] {
	let result: CanvasShape[] | undefined;
	for (let i = 0; i < shapes.length; i++) {
		let next = edit(shapes[i]);
		if (next === null) {
			result ??= shapes.slice(0, i);
			continue;
		}
		if (next === undefined) {
			result?.push(shapes[i]);
			continue;
		}
		if (next.kind === 'frame' || next.kind === 'group') {
			const children = mapCanvasShapes(next.children, edit);
			if (children !== next.children) next = { ...next, children };
		}
		if (next !== shapes[i]) result ??= shapes.slice(0, i);
		result?.push(next);
	}
	return result ?? shapes;
}

/** Path from the outermost container through the requested shape, or empty if it is absent. */
export function getCanvasShapePath(shapes: readonly CanvasShape[], id: string): readonly CanvasShape[] {
	const index = CanvasFrameSet.get(shapes)?.index;
	if (index) {
		const path: CanvasShape[] = [];
		for (let slot = index.byId.get(id); slot !== undefined; slot = index.slots.parents[slot]) {
			path.push(index.slots.flat[slot]);
		}
		return path.reverse();
	}
	for (const shape of shapes) {
		if (shape.id === id) return [shape];
		if (shape.kind !== 'frame' && shape.kind !== 'group') continue;
		const path = getCanvasShapePath(shape.children, id);
		if (path.length) return [shape, ...path];
	}
	return [];
}

const assetsById = new WeakCachedFunction((assets: readonly CanvasAsset[]) => new Map(assets.map(asset => [asset.id, asset])));
const versionsById = new WeakCachedFunction((asset: CanvasAsset) => new Map(asset.versions.map(version => [version.id, version])));

/** Resolve the version pinned by the shape, including versions older than the library head. */
export function getCanvasImage(document: CanvasDocument, shape: CanvasShape) {
	if (shape.kind !== 'image') return undefined;
	const asset = assetsById.get(document.assets).get(shape.assetId);
	const version = asset && versionsById.get(asset).get(shape.assetVersionId);
	return asset && version ? { asset, version } : undefined;
}

/** Cubics are packed once per immutable contour and reused by editing and stroke queries. */
const segmentRows = new WeakCachedFunction(({ nodes, closed }: CanvasPathContour) => {
	const count = Math.max(0, nodes.length - (closed ? 0 : 1));
	const rows = new Float64Array(count * 8);
	for (let i = 0; i < count; i++) {
		const a = nodes[i], b = nodes[(i + 1) % nodes.length];
		rows.set([a.x, a.y, a.outgoing.x, a.outgoing.y, b.incoming.x, b.incoming.y, b.x, b.y], i * 8);
	}
	return rows;
});
export function canvasSegments(contour: CanvasPathContour): Float64Array { return segmentRows.get(contour); }

export function reverseCanvasNodes(nodes: readonly CanvasPathNode[]): CanvasPathNode[] {
	return nodes.slice().reverse().map(node => ({ ...node, incoming: node.outgoing, outgoing: node.incoming }));
}

export function pathNode(x: number, y: number, inX = x, inY = y, outX = x, outY = y): CanvasPathNode {
	return { x, y, incoming: { x: inX, y: inY }, outgoing: { x: outX, y: outY } };
}

export function diamondContour(): CanvasPathContour {
	return { closed: true, nodes: [pathNode(.5, 0), pathNode(1, .5), pathNode(.5, 1), pathNode(0, .5)] };
}

export function roundedRectangle(width: number, height: number, limit = Math.min(12, height * .14)): CanvasPathContour {
	const radius = Math.min(width / 2, height / 2, limit);
	const x = radius / width, y = radius / height, k = .448;
	return {
		closed: true, nodes: [
			pathNode(x, 0, k * x, 0), pathNode(1 - x, 0, 1 - x, 0, 1 - k * x, 0),
			pathNode(1, y, 1, k * y), pathNode(1, 1 - y, 1, 1 - y, 1, 1 - k * y),
			pathNode(1 - x, 1, 1 - k * x, 1), pathNode(x, 1, x, 1, k * x, 1),
			pathNode(0, 1 - y, 0, 1 - k * y), pathNode(0, y, 0, y, 0, k * y),
		]
	};
}

export function tableLines(): CanvasPathContour[] {
	return [1 / 3, 2 / 3].flatMap(t => [
		{ closed: false, nodes: [pathNode(t, 0), pathNode(t, 1)] },
		{ closed: false, nodes: [pathNode(0, t), pathNode(1, t)] },
	]);
}

/** Keep the grid and nine individually editable text cells in one undoable group. */
export function createCanvasTable({ x, y, width, height }: CanvasBounds): CanvasShape {
	const cells = Array.from({ length: 9 }, (_, i): CanvasShape => ({
		id: generateUuid(), kind: 'text', x: (i % 3) * width / 3, y: Math.floor(i / 3) * height / 3,
		width: width / 3, height: height / 3, rotation: 0, fill: '#202936', text: '',
		textAlign: 'center', textVerticalAlign: 'center', textAutoResize: 'none', fontSize: 16,
	}));
	return {
		id: generateUuid(), kind: 'group', x, y, width, height, contentWidth: width, contentHeight: height, rotation: 0, fill: '#e6ebf1',
		children: [
			{ id: generateUuid(), kind: 'path', x: 0, y: 0, width, height, rotation: 0, fill: '#ffffff', stroke: '#8794a4', strokeWidth: 1.5, strokeJoin: 'round', ...roundedRectangle(width, height), subpaths: tableLines() },
			...cells,
		],
	};
}

export const canvasShapeNames = {
	rectangle: localize2('sessions.design.rectangle', 'Rectangle'),
	ellipse: localize2('sessions.design.ellipse', 'Ellipse'),
	text: localize2('sessions.design.text', 'Text'),
	path: localize2('sessions.design.path', 'Bézier path'),
	group: localize2('sessions.design.group', 'Group'),
	frame: localize2('sessions.design.frame', 'Frame'),
	image: localize2('sessions.design.image', 'Image'),
} as const;

export function canvasShapeLabel(shape: CanvasShape): string {
	return shape.name || canvasShapeNames[shape.kind].value;
}

export function layerName(shape: CanvasShape): string {
	if (shape.kind === 'frame' && (shape.component || shape.instance)) {
		const role = shape.instance ? localize('sessions.design.instance', 'Instance') : shape.component?.kind === 'set' ? localize('sessions.design.componentSet', 'Component set') : localize('sessions.design.mainComponent', 'Main component');
		return shape.name ? localize('sessions.design.componentLayer', '{0}: {1}', role, shape.name) : role;
	}
	return shape.kind === 'text' && !shape.name && shape.text ? shape.text : canvasShapeLabel(shape);
}

export function describeCanvasShape(shape: CanvasShape, index: number): string {
	return localize('sessions.design.shapeDescription', '{0}. {1}: X {2}, Y {3}, width {4}, height {5}, rotation {6} degrees, fill {7}', index + 1, canvasShapeLabel(shape), shape.x, shape.y, shape.width, shape.height, shape.rotation, shape.fill);
}
