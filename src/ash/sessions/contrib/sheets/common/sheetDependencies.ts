import type { CellAddress } from './sheetCells.js';
import type { SheetRange } from './sheetRanges.js';

// Keep keys stable when the sheet grows. Even ZZZZ fits in this stride.
const stride = 2 ** 20;

export function cellKey(row: number, column: number): number {
	return row * stride + column;
}

export function cellAddress(key: number): CellAddress {
	return { row: Math.floor(key / stride), column: key % stride };
}

interface Dependency {
	readonly formula: number;
	readonly range: SheetRange;
}

/** A range fits in at most four tiles at its size. A point query visits one tile per size. */
class RangeIndex {
	readonly tiles = new Map<number, Set<Dependency>>();

	constructor(private readonly height: number, private readonly width: number) { }

	update(edge: Dependency, add: boolean): void {
		const { top, bottom, left, right } = edge.range;
		for (let y = Math.floor(top / this.height); y <= Math.floor(bottom / this.height); y++) {
			for (let x = Math.floor(left / this.width); x <= Math.floor(right / this.width); x++) {
				const key = cellKey(y, x);
				const tile = this.tiles.get(key);
				if (add) {
					if (tile) tile.add(edge);
					else this.tiles.set(key, new Set([edge]));
				} else {
					tile?.delete(edge);
					if (!tile?.size) this.tiles.delete(key);
				}
			}
		}
	}

	collect({ row, column }: CellAddress, isCached: (formula: number) => boolean, result: Set<number>): void {
		const tile = this.tiles.get(cellKey(Math.floor(row / this.height), Math.floor(column / this.width)));
		if (!tile) return;
		for (const { range, formula } of tile) {
			if (range.top <= row && row <= range.bottom && range.left <= column && column <= range.right && isCached(formula)) result.add(formula);
		}
	}
}

/** Reverse lookups for edits, with forward links to detach a formula's previous reads. */
export class SheetDependencies {
	private readonly reads = new Map<number, Dependency[]>();
	// The usual case is a single reader of a single cell. Larger ranges use the
	// tiled index and fan-out only allocates a set when a second reader arrives.
	private readonly points = new Map<number, number | Set<number>>();
	private readonly indexes = new Map<number, RangeIndex>();

	constructor(private readonly isCached: (formula: number) => boolean) { }

	// Parsed expressions reuse their range objects. Most recalculations can keep
	// every edge. A different IF branch or spill footprint replaces the old reads.
	replace(formula: number, ranges: readonly SheetRange[]): void {
		const old = this.reads.get(formula);
		if (old?.length === ranges.length && old.every((edge, i) => edge.range === ranges[i])) return;
		if (old) this.forget(formula);
		if (!ranges.length) return;
		const edges = ranges.map(range => ({ formula, range }));
		this.reads.set(formula, edges);
		for (const edge of edges) this.update(edge, true);
	}

	forget(formula: number): void {
		const reads = this.reads.get(formula);
		if (!reads) return;
		for (const edge of reads) this.update(edge, false);
		this.reads.delete(formula);
	}

	private update(edge: Dependency, add: boolean): void {
		const { top, bottom, left, right } = edge.range;
		if (top === bottom && left === right) {
			const key = cellKey(top, left);
			const readers = this.points.get(key);
			if (add) {
				if (readers === undefined) this.points.set(key, edge.formula);
				else if (typeof readers !== 'number') readers.add(edge.formula);
				else if (readers !== edge.formula) this.points.set(key, new Set([readers, edge.formula]));
			} else if (typeof readers === 'number') this.points.delete(key);
			else if (readers?.delete(edge.formula) && !readers.size) this.points.delete(key);
			return;
		}
		const height = 2 ** Math.ceil(Math.log2(bottom - top + 1));
		const width = 2 ** Math.ceil(Math.log2(right - left + 1));
		const key = cellKey(height, width);
		let index = this.indexes.get(key);
		if (!index) this.indexes.set(key, index = new RangeIndex(height, width));
		index.update(edge, add);
		if (!index.tiles.size) this.indexes.delete(key);
	}

	collect(key: number, result: Set<number>): void {
		const readers = this.points.get(key);
		if (typeof readers === 'number') {
			if (this.isCached(readers)) result.add(readers);
		} else if (readers) {
			for (const reader of readers) if (this.isCached(reader)) result.add(reader);
		}
		if (!this.indexes.size) return;
		const at = cellAddress(key);
		for (const index of this.indexes.values()) index.collect(at, this.isCached, result);
	}

	// Prefer point queries for sparse edits. For dense edits a linear pass over
	// the grid and the graph avoids querying the same overlapping ranges per cell.
	shouldBatch(count: number, area: number): boolean {
		return this.indexes.size > 0 && count >= 64 && count * 16 >= area + this.reads.size;
	}

	/** A summed-area table gives an exact intersection test even for a sparse
	 * paste with unchanged holes. Only the initial keys contribute to the table. */
	collectBatch(affected: Set<number>, height: number, width: number): void {
		const pitch = width + 1;
		const counts = new Uint32Array((height + 1) * pitch);
		for (const key of affected) {
			const { row, column } = cellAddress(key);
			if (row < height && column < width) counts[(row + 1) * pitch + column + 1] = 1;
		}
		for (let row = 1; row <= height; row++) {
			let total = 0;
			for (let i = row * pitch + 1; i < (row + 1) * pitch; i++) {
				total += counts[i];
				counts[i] = counts[i - pitch] + total;
			}
		}
		for (const [formula, edges] of this.reads) {
			if (!this.isCached(formula) || affected.has(formula)) continue;
			for (const { range } of edges) {
				if (range.top >= height || range.left >= width) continue;
				const top = range.top * pitch, bottom = Math.min(height, range.bottom + 1) * pitch;
				const left = range.left, right = Math.min(width, range.right + 1);
				if (counts[bottom + right] - counts[bottom + left] > counts[top + right] - counts[top + left]) {
					affected.add(formula);
					break;
				}
			}
		}
	}
}
