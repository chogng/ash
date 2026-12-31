import { placeCanvasFrame } from '../canvasGeometry.js';
import { snapshotCanvasValue } from './canvasSnapshot.js';
import type { CanvasDocument, CanvasShape } from './canvasDocument.js';
import { bufferedPath, nativeLeaves, CanvasPathReader } from './canvasPathBuffer.js';
import type { ShapeEntry } from './canvasShapes.js';
import type { CanvasPath } from './canvasVector.js';

type Frame = Extract<CanvasShape, { kind: 'frame'; }>;
type Image = Extract<CanvasShape, { kind: 'image'; }>;

/** A range owns only its own verified metadata and controls. No view into
 * WASM memory or caller-owned file bytes escapes the decoder. */
export class NativeRange {
	constructor(
		readonly fields: Uint32Array, readonly strings: readonly string[],
		readonly metadata: DataView, readonly base: number, readonly controls: Float64Array,
	) { }

	number(index: number): number {
		const word = this.fields[index], n = word & 0x0fffffff;
		switch (word >>> 28) {
			case 3: return n;
			case 4: return Number(this.metadata.getBigInt64(n - this.base, true));
			case 5: return this.metadata.getFloat64(n - this.base, true);
			case 9: return Number(this.metadata.getBigUint64(n - this.base, true));
			default: throw new TypeError('Invalid native coordinate');
		}
	}

	text(index: number): string { return this.strings[this.fields[index] & 0x0fffffff]; }
}

/** A slot is a reference into the ASH4 field stream. Only explicit object
 * reads allocate the frozen editor shape and install contour accessors. */
export class NativeLeaf {
	static get(shape: CanvasShape): NativeLeaf | undefined { return nativeLeaves.get(shape); }
	private resolved?: CanvasShape;
	constructor(readonly range: NativeRange, readonly offset: number, readonly control: number) { }

	get id(): string { return this.range.text(this.offset + 1); }
	private get tag(): number { return this.range.fields[this.offset] >>> 28; }
	get kind(): 'path' | 'rectangle' | 'ellipse' { return this.tag === 11 ? 'path' : this.tag === 12 ? 'rectangle' : 'ellipse'; }
	get contours(): number { return this.range.fields[this.offset] & 0x0fffffff; }
	count(index: number): number { return this.range.fields[this.offset + 11 + index]; }
	get length(): number {
		let count = this.count(0);
		for (let i = 1; i < this.contours; i++) count += this.count(i);
		return count * 6;
	}
	get fill(): string { return this.range.text(this.offset + 7); }
	get fillRule(): CanvasPath['fillRule'] { return this.range.text(this.offset + 8) as CanvasPath['fillRule'] || undefined; }
	get closed(): boolean { return this.range.fields[this.offset + 9] === 2 << 28; }
	get strokeWidth(): number { return this.range.number(this.offset + 10); }

	get frame() {
		const { range, offset } = this;
		return { x: range.number(offset + 2), y: range.number(offset + 3), width: range.number(offset + 4), height: range.number(offset + 5), rotation: range.number(offset + 6) };
	}

	/** Rich containers need stable child identities, but layout reads only
	 * local scalars. Share descriptors across all slots of the same kind. */
	view(): CanvasShape {
		const { id, kind } = this;
		const { x, y, width, height, rotation } = this.frame;
		const view = { id, x, y, width, height, rotation };
		Object.defineProperty(view, 'fill', fillField);
		if (kind === 'path') {
			if (this.fillRule) Object.defineProperty(view, 'fillRule', fillRuleField);
			if (this.contours) Object.defineProperty(view, 'subpaths', subpathsField);
		}
		Object.assign(view, { kind });
		if (kind === 'path') {
			Object.defineProperty(view, 'nodes', nodesField);
			Object.defineProperty(view, 'closed', closedField);
			Object.defineProperty(view, 'strokeWidth', strokeWidthField);
		}
		const shape = Object.freeze(view) as CanvasShape;
		nativeLeaves.set(shape, this);
		return shape;
	}

	read(): CanvasShape {
		if (this.resolved) return this.resolved;
		const style = { id: this.id, ...this.frame, fill: this.fill };
		if (this.kind !== 'path') return this.resolved = snapshotCanvasValue({ ...style, kind: this.kind });
		const counts = [this.count(0)];
		for (let i = 1; i < this.contours; i++) counts.push(this.count(i));
		const fillRule = this.fillRule;
		const reader = new CanvasPathReader(this.range.controls.subarray(this.control));
		return this.resolved = reader.readNative({ ...style, ...(fillRule && { fillRule }) }, this.closed, this.strokeWidth, counts, !!this.contours);
	}
}

function field(read: (leaf: NativeLeaf) => unknown): PropertyDescriptor {
	return { enumerable: true, get(this: CanvasShape) { return read(NativeLeaf.get(this)!); } };
}

const fillField = field(l => l.fill);
const fillRuleField = field(l => l.fillRule);
const subpathsField = field(l => (l.read() as CanvasPath).subpaths);
const nodesField = field(l => (l.read() as CanvasPath).nodes);
const closedField = field(l => l.closed);
const strokeWidthField = field(l => l.strokeWidth);

// Keep normal array semantics for export, tools and explicit tree operations.
// A frozen accessor array also works with structured clone and Object.keys.
function indexed<T>(length: number, read: (slot: number) => T): readonly T[] {
	const items = new Array<T>(length);
	for (let i = 0; i < length; i++) Object.defineProperty(items, i, { enumerable: true, get: () => read(i) });
	return Object.freeze(items);
}

export function lazyEntries(length: number, read: (slot: number) => ShapeEntry): readonly ShapeEntry[] {
	return new Proxy(new Array<ShapeEntry>(length), {
		get: (target, key, receiver) => {
			if (typeof key === 'string' && +key < target.length && +key >= 0 && String(+key) === key && Number.isInteger(+key)) return read(+key);
			return Reflect.get(target, key, receiver);
		},
		has: (target, key) => typeof key === 'string' && +key >= 0 && +key < target.length && String(+key) === key && Number.isInteger(+key) || Reflect.has(target, key),
	});
}

export function selectedEntries(index: { readonly byId: ReadonlyMap<string, number>; entry(slot: number): ShapeEntry; }, ids: ReadonlySet<string>): ShapeEntry[] {
	const slots: number[] = [];
	for (const id of ids) {
		const slot = index.byId.get(id);
		if (slot !== undefined) slots.push(slot);
	}
	return slots.sort((a, b) => a - b).map(i => index.entry(i));
}

type Leaf = NativeLeaf | Image;
const boards = new WeakMap<readonly CanvasShape[], NativeBoard>();

/** Independent leaves live in paint order. The optional root frame owns
 * clipping and the DOM media renderer keeps its validated image records. */
export class NativeBoard {
	static get(shapes: readonly CanvasShape[]): NativeBoard | undefined { return boards.get(shapes); }

	readonly roots: readonly CanvasShape[];
	// Comparing tokens instead of retaining a chain of prior revisions keeps
	// the lifetime of a board independent of the writer's history limit.
	readonly token = {};
	readonly frame?: Frame;
	private readonly cache: ShapeEntry[] = [];
	private index?: Map<string, number>;
	private all?: readonly ShapeEntry[];
	get start(): number { return this.frame ? 1 : 0; }
	get length(): number { return this.leaves.length + this.start; }
	get entries(): readonly ShapeEntry[] {
		// A pane can update without reading a single entry. Defer even the
		// array accessors until a caller asks for the editing projection.
		return this.all ??= lazyEntries(this.length, i => this.entry(i));
	}
	get byId(): ReadonlyMap<string, number> {
		if (!this.index) {
			const index = new Map<string, number>();
			if (this.frame) index.set(this.frame.id, 0);
			for (let i = 0; i < this.leaves.length; i++) index.set(this.leaves[i].id, i + this.start);
			this.index = index;
		}
		return this.index;
	}

	constructor(readonly leaves: readonly Leaf[], readonly template?: Frame, readonly images: readonly Image[] = [],
		readonly positions: ReadonlyMap<number, CanvasShape> = new Map(),
		readonly move?: { readonly base: object; readonly slot: number; }) {
		let children: readonly CanvasShape[] | undefined;
		const list = () => children ??= indexed(leaves.length, i => this.shape(i + this.start));
		if (template) {
			this.frame = Object.freeze({ ...template, get children() { return list(); } });
			this.roots = Object.freeze([this.frame]);
		} else this.roots = list();
		boards.set(this.roots, this);
	}

	shape(slot: number): CanvasShape {
		if (this.frame && !slot) return this.frame;
		const position = this.positions.get(slot);
		if (position) return position;
		const leaf = this.leaves[slot - this.start];
		return leaf instanceof NativeLeaf ? leaf.read() : leaf;
	}

	entry(slot: number): ShapeEntry {
		if (this.cache[slot]) return this.cache[slot];
		const shape = this.shape(slot);
		const parent = slot ? this.frame : undefined;
		const worldFrame = parent && placeCanvasFrame(parent, shape, 1);
		let world: CanvasShape | undefined;
		return this.cache[slot] = {
			shape, parent, parentScale: 1, ancestors: parent ? [parent.id] : [], worldFrame,
			get world() {
				if (!worldFrame) return shape;
				return world ??= shape.kind === 'path' ? bufferedPath(shape)!.placed(worldFrame) : { ...shape, ...worldFrame };
			},
		};
	}

	selection(ids: ReadonlySet<string>): ShapeEntry[] {
		return selectedEntries(this, ids);
	}

	// A drag sample, commit and undo can all address the same changed slot.
	delta(previous: NativeBoard): number | undefined {
		if (previous.move?.base === this.token) return previous.move.slot;
		if (this.move && (this.move.base === previous.token ||
			this.move.base === previous.move?.base && this.move.slot === previous.move.slot)) return this.move.slot;
		return undefined;
	}

	/** Transfer only local edits to the new paint order. A missing slot is
	 * allowed for a saved edit once it has left the resident window. */
	rebase(target: NativeBoard, saved?: NativeBoard): NativeBoard {
		if (!this.positions.size && !target.positions.size && !saved?.positions.size) return target;
		const positions = new Map<number, CanvasShape>();
		for (const shape of this.positions.values()) {
			const slot = target.byId.get(shape.id);
			if (slot !== undefined) positions.set(slot, shape);
		}
		// A full reload reads the saved pose into the underlying leaf. Undo
		// roots without that edit still need the previous local coordinates.
		if (saved) for (const [old, shape] of saved.positions) {
			const slot = target.byId.get(shape.id);
			if (slot !== undefined && !this.positions.has(old) && this.leaves[old - this.start] !== target.leaves[slot - target.start]) {
				positions.set(slot, this.shape(old));
			}
		}
		const next = new NativeBoard(target.leaves, target.template, target.images, positions);
		next.index = target.index;
		return next;
	}

	translated(shape: CanvasShape): NativeBoard | undefined {
		if (shape.kind !== 'path' && shape.kind !== 'rectangle' && shape.kind !== 'ellipse') return;
		const slot = this.byId.get(shape.id);
		if (slot === undefined) return;
		const before = this.shape(slot);
		if (before.kind !== shape.kind || before.width !== shape.width || before.height !== shape.height || before.rotation !== shape.rotation) return;
		if (shape.kind === 'path') {
			if (before.kind !== 'path' || !bufferedPath(shape) || bufferedPath(before) !== bufferedPath(shape)) return;
		} else if (Object.keys(shape).length !== 8 || before.fill !== shape.fill) return;
		const positions = new Map(this.positions);
		positions.set(slot, shape.kind === 'path' ? shape : snapshotCanvasValue(shape));
		const next = new NativeBoard(this.leaves, this.template, this.images, positions, { base: this.token, slot });
		next.index = this.index;
		return next;
	}

	document(header: CanvasDocument): CanvasDocument {
		return Object.freeze({ ...header, shapes: this.roots });
	}
}
