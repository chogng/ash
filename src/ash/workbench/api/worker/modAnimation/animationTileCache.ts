import type { ModAnimationBounds, ModAnimationGrid, ModAnimationTile } from '@ash/sdk';

const tileLimit = 2048;

/** Repeat the same samples in world space so panning only changes the edges. */
function sampleAxis(start: number, end: number, period: number, count: number): number[] {
	const offset = start % period;
	const indices: number[] = [];
	// Work relative to the current period even near the end of a very large world.
	for (let i = Math.floor(offset * count / period); indices.length < count; i++) {
		const delta = Math.floor((i + .5) * period / count) - offset;
		if (delta >= end - start) break;
		if (delta >= 0) indices.push(start + delta);
	}
	// A very thin viewport can intersect just one cell between samples.
	if (!indices.length) indices.push(start);
	return indices;
}

/** Index the visible rectangle directly. No allocation or iteration over the world. */
export class AnimationTileCache<T> {
	private readonly states = new Map<number, T>();
	private readonly tiles: (ModAnimationTile<T> & { x: number; y: number; })[] = [];
	private range = '';
	private x = 0;
	private y = 0;

	constructor(private readonly grid: ModAnimationGrid<T>) {
		const { columns, rows, size, overscan = 1 } = grid;
		if (![columns, rows, size, columns * rows, columns * size, rows * size].every(v => Number.isSafeInteger(v) && v > 0)
			|| !Number.isInteger(overscan) || overscan < 0 || overscan > 2) {
			throw new RangeError('Invalid animation grid');
		}
	}

	view(width: number, height: number, x: number, y: number): ModAnimationBounds {
		const { columns, rows, size } = this.grid;
		return {
			width, height,
			x: Math.max(0, Math.min(columns * size - width, x)),
			y: Math.max(0, Math.min(rows * size - height, y)),
		};
	}

	visible({ x, y, width, height }: ModAnimationBounds): readonly ModAnimationTile<T>[] {
		const { columns, rows, size, overscan = 1 } = this.grid;
		const firstColumn = Math.floor(x / size), firstRow = Math.floor(y / size);
		const lastColumn = Math.ceil((x + width) / size), lastRow = Math.ceil((y + height) / size);
		// Reduce overscan before dropping any visible cells.
		let left: number, top: number, right: number, bottom: number;
		for (let margin = overscan; ; margin--) {
			left = Math.max(0, firstColumn - margin);
			top = Math.max(0, firstRow - margin);
			right = Math.min(columns, lastColumn + margin);
			bottom = Math.min(rows, lastRow + margin);
			if (!margin || (right - left) * (bottom - top) <= tileLimit) break;
		}

		// Include a possible partial tile so the sampling period stays fixed while scrolling.
		const sample = (right - left) * (bottom - top) > tileLimit;
		const spanX = sample ? Math.min(columns, Math.ceil(width / size) + 1) : 0;
		const spanY = sample ? Math.min(rows, Math.ceil(height / size) + 1) : 0;
		const range = [left, top, right, bottom, spanX, spanY].join(',');
		if (range === this.range) {
			// Sub-tile scrolling changes local coordinates, not ownership or recency.
			if (x !== this.x || y !== this.y) {
				for (const tile of this.tiles) {
					tile.x = tile.column * size - x;
					tile.y = tile.row * size - y;
				}
				this.x = x;
				this.y = y;
			}
			return this.tiles;
		}
		let sampledColumns: number[] | undefined, sampledRows: number[] | undefined;
		if (sample) {
			// Split the budget in proportion to the viewport, including single-row worlds.
			const across = Math.max(1, Math.min(tileLimit, Math.floor(Math.sqrt(tileLimit * spanX / spanY))));
			const down = Math.min(spanY, Math.floor(tileLimit / across));
			sampledColumns = sampleAxis(left, right, spanX, across);
			sampledRows = sampleAxis(top, bottom, spanY, down);
		}
		const widthInTiles = sampledColumns?.length ?? right - left;
		const heightInTiles = sampledRows?.length ?? bottom - top;
		this.tiles.length = 0;
		for (let j = 0; j < heightInTiles; j++) {
			const row = sampledRows ? sampledRows[j] : top + j;
			for (let i = 0; i < widthInTiles; i++) {
				const column = sampledColumns ? sampledColumns[i] : left + i;
				const key = row * columns + column;
				const state = this.states.has(key) ? this.states.get(key)! : this.grid.create(column, row);
				// Touch current tiles last so a jump cannot evict a visible tile.
				this.states.delete(key);
				this.states.set(key, state);
				this.tiles.push({ column, row, x: column * size - x, y: row * size - y, state });
			}
		}
		this.range = range;
		this.x = x;
		this.y = y;
		// Walk the oldest entries once. Restarting for each eviction rescans deleted keys.
		const keys = this.states.keys();
		while (this.states.size > this.tiles.length * 2) {
			const key = keys.next().value!;
			const state = this.states.get(key)!;
			this.states.delete(key);
			this.grid.dispose?.(state);
		}
		return this.tiles;
	}

	dispose(): void {
		this.tiles.length = 0;
		if (this.grid.dispose) for (const state of this.states.values()) this.grid.dispose(state);
		this.states.clear();
	}
}
