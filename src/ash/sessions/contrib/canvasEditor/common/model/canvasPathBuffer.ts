import { isFiniteNumber } from '../../../../../base/common/numbers.js';
import { isRecord } from '../../../../../base/common/types.js';
import type { CanvasFrame } from '../canvasGeometry.js';
import type { CanvasPathNode, CanvasShapeGeometry } from './canvasDocument.js';
import type { CanvasPathContour, CanvasPath } from './canvasVector.js';

type Fields = CanvasShapeGeometry & Pick<CanvasPath, 'closed' | 'strokeWidth'>;
/** Only ASH4 can supply this row. Rust has checked the scalar fields,
 * contour counts and controls before returning the projection. */
export class NativePath {
	readonly kind = 'path';
	get id(): string { return this.style.id; }
	constructor(
		readonly style: CanvasShapeGeometry & Pick<CanvasPath, 'fillRule'>,
		readonly closed: boolean, readonly strokeWidth: number,
		readonly counts: readonly number[], readonly hasSubpaths: boolean,
	) { }
}

const paths = new WeakMap<CanvasPath, BufferedPath>();
const anchors = new WeakMap<readonly CanvasPathNode[] | readonly CanvasPathContour[], BufferedPath>();

/** File paths and their immutable pose changes share a single buffer. */
export function bufferedPath(shape: CanvasPath): BufferedPath | undefined {
	return paths.get(shape);
}

export function samePathContours(a: CanvasPath, b: CanvasPath): boolean {
	const first = paths.get(a), second = paths.get(b);
	if (first && second) return first === second;
	return a.nodes === b.nodes && a.subpaths === b.subpaths;
}

export function pathGeometryKey(shape: CanvasPath): object {
	return paths.get(shape) ?? anchors.get(shape.nodes) ?? shape.nodes;
}

export function isBufferedContour(nodes: readonly CanvasPathNode[] | readonly CanvasPathContour[]): boolean { return anchors.has(nodes); }

function unpack(values: Float64Array, start: number, count: number): readonly CanvasPathNode[] {
	const nodes: CanvasPathNode[] = [];
	for (let i = start; i < start + count * 6; i += 6) {
		nodes.push(Object.freeze({
			x: values[i], y: values[i + 1],
			incoming: Object.freeze({ x: values[i + 2], y: values[i + 3] }),
			outgoing: Object.freeze({ x: values[i + 4], y: values[i + 5] }),
		}));
	}
	return Object.freeze(nodes);
}

/** The writer, hit index and painter can all consume the validated six-double
 * records. Editing a contour materializes just that contour, once. */
class BufferedPath {
	private nodes?: readonly CanvasPathNode[];
	// Keep key order when referencing existing contours in a pose edit.
	packed(shape: CanvasPath, reference = false): object {
		const packed: Record<string, unknown> = {};
		for (const key of Object.keys(shape) as (keyof CanvasPath)[]) {
			if (key === 'nodes') packed.nodes = reference ? null : this.counts[0];
			else if (key === 'subpaths') packed.subpaths = reference ? null : this.counts.slice(1).map(nodes => ({ nodes, closed: shape.closed }));
			else packed[key] = shape[key];
		}
		return packed;
	}
	readonly shape: CanvasPath;
	private template?: object;

	/** A translated view has its own pose and the same immutable contours.
	 * Object spread on the source here would expand every anchor. */
	placed(frame: CanvasFrame, x = frame.x, y = frame.y): CanvasPath {
		const { width, height, rotation } = frame;
		this.template ??= this.packed(this.shape, true);
		const copy = { ...this.template, x, y, width, height, rotation };
		if ('subpaths' in copy) Object.defineProperty(copy, 'subpaths', BufferedPath.contours);
		Object.defineProperty(copy, 'nodes', BufferedPath.descriptor);
		const placed = Object.freeze(copy) as CanvasPath;
		paths.set(placed, this);
		return placed;
	}

	// A common accessor keeps path objects on the same hidden class in V8.
	private static readonly descriptor = {
		enumerable: true,
		get(this: CanvasPath) { return paths.get(this)!.unpackPrimary(); },
	};

	private subpaths?: readonly CanvasPathContour[];
	private static readonly contours = {
		enumerable: true,
		get(this: CanvasPath) { return paths.get(this)!.unpackSubpaths(); },
	};

	constructor(private readonly values: Float64Array, readonly counts: readonly number[], style: CanvasShapeGeometry, hasSubpaths: boolean, closed: boolean, strokeWidth: number) {
		if (hasSubpaths) Object.defineProperty(style, 'subpaths', BufferedPath.contours);
		Object.assign(style, { kind: 'path' });
		Object.defineProperty(style, 'nodes', BufferedPath.descriptor);
		this.shape = Object.freeze(Object.assign(style, { closed, strokeWidth })) as CanvasPath;
		paths.set(this.shape, this);
	}

	private unpackSubpaths(): readonly CanvasPathContour[] {
		if (this.subpaths) return this.subpaths;
		const { values } = this;
		let offset = this.counts[0] * 6;
		this.subpaths = Object.freeze(this.counts.slice(1).map(count => {
			const start = offset;
			offset += count * 6;
			let nodes: readonly CanvasPathNode[] | undefined;
			return Object.freeze({ get nodes() { return nodes ??= unpack(values, start, count); }, closed: this.shape.closed });
		}));
		anchors.set(this.subpaths, this);
		return this.subpaths;
	}

	private unpackPrimary(): readonly CanvasPathNode[] {
		if (!this.nodes) {
			this.nodes = unpack(this.values, 0, this.counts[0]);
			anchors.set(this.nodes, this);
		}
		return this.nodes;
	}

	get materialized(): boolean { return !!this.nodes; }
	get length(): number { return this.values.length; }
	adjacentTo(start: BufferedPath, offset: number): boolean {
		return start.values.buffer === this.values.buffer && this.values.byteOffset === start.values.byteOffset + offset * 8;
	}
	span(length: number): Float64Array { return new Float64Array(this.values.buffer, this.values.byteOffset, length); }
	copyTo(target: Float64Array, offset: number): void { target.set(this.values, offset); }
	at(index: number): number { return this.values[index]; }
}

function writeNodes(items: unknown[], target: Float64Array, offset: number): boolean {
	for (const node of items) {
		if (!isRecord(node)) return false;
		const keys = Object.keys(node);
		const { x, y, incoming, outgoing } = node;
		if (keys.length !== 4 || keys[0] !== 'x' || keys[1] !== 'y' || !isFiniteNumber(x) || !isFiniteNumber(y)
			|| !isRecord(incoming) || !isFiniteNumber(incoming.x) || !isFiniteNumber(incoming.y) || Object.keys(incoming).length !== 2
			|| !isRecord(outgoing) || !isFiniteNumber(outgoing.x) || !isFiniteNumber(outgoing.y) || Object.keys(outgoing).length !== 2) return false;
		target[offset++] = x;
		target[offset++] = y;
		target[offset++] = incoming.x;
		target[offset++] = incoming.y;
		target[offset++] = outgoing.x;
		target[offset++] = outgoing.y;
	}
	return true;
}

/** File-only reader. Numeric node counts are legal exclusively in a derived
 * cache record. Noncanonical paths use the full schema reader unchanged. */
export class CanvasPathReader {
	private offset = 0;
	private readonly blocks: BufferedPath[] = [];

	private segment = 0;
	private segmentOffset = 0;

	constructor(private readonly cached?: Float64Array | readonly Float64Array[]) { }

	read(value: Record<string, unknown>, fields: Fields): CanvasPath | undefined {
		if (value.subpaths !== undefined && (!Array.isArray(value.subpaths) || value.subpaths.length > 1000
			|| value.subpaths.some(c => !isRecord(c) || c.closed !== fields.closed || Object.keys(c).length !== 2))) return undefined;
		const contours = [value, ...(Array.isArray(value.subpaths) ? value.subpaths : [])];
		const counts: number[] = [];
		let size = 0;
		for (const contour of contours) {
			const count = this.cached ? contour.nodes : Array.isArray(contour.nodes) ? contour.nodes.length : undefined;
			if (!Number.isInteger(count) || count < 2 || (size += count) > 10000) return undefined;
			counts.push(count);
		}
		const { closed, strokeWidth, ...style } = fields;
		let values: Float64Array;
		if (this.cached) {
			values = this.take(size * 6);
		} else {
			values = new Float64Array(size * 6);
			let start = 0;
			for (const { nodes } of contours) {
				if (!writeNodes(nodes, values, start)) return undefined;
				start += nodes.length * 6;
			}
			// Only the private JSON.parse result is consumed here. The header
			// can now be persisted without another traversal of anchor objects.
			for (let i = 0; i < contours.length; i++) contours[i].nodes = counts[i];
		}
		return this.register(new BufferedPath(values, counts, style, value.subpaths !== undefined, closed, strokeWidth));
	}

	readNative({ counts, style, closed, strokeWidth, hasSubpaths }: NativePath): CanvasPath {
		let size = 0;
		for (const count of counts) size += count;
		return this.register(new BufferedPath(this.take(size * 6), counts, style, hasSubpaths, closed, strokeWidth));
	}

	private take(length: number): Float64Array {
		const group = this.cached instanceof Float64Array ? this.cached : this.cached?.[this.segment];
		if (!group || group.length < this.segmentOffset + length) throw new Error('Truncated canvas controls');
		const values = group.subarray(this.segmentOffset, this.segmentOffset + length);
		this.segmentOffset += length;
		if (this.segmentOffset === group.length && !(this.cached instanceof Float64Array)) {
			this.segment++;
			this.segmentOffset = 0;
		}
		return values;
	}

	private register(path: BufferedPath): CanvasPath {
		this.blocks.push(path);
		this.offset += path.length;
		return path.shape;
	}

	get length(): number { return this.offset; }

	write(result: Float64Array): void {
		let offset = 0;
		for (const block of this.blocks) {
			block.copyTo(result, offset);
			offset += block.length;
		}
	}
}
