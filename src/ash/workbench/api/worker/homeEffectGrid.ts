import type { HomeEffectBounds, HomeEffectGrid, HomeEffectTile } from '@ash/sdk';

const tileLimit = 2048;

/** Index the visible rectangle directly. No allocation or iteration over the world. */
export class HomeEffectTileCache<T> {
	private readonly states = new Map<number, T>();
	private readonly tiles: (HomeEffectTile<T> & { x: number; y: number; })[] = [];
	private range = '';
	private x = 0;
	private y = 0;

	constructor(private readonly grid: HomeEffectGrid<T>) {
		const { columns, rows, size, overscan = 1 } = grid;
		if (![columns, rows, size, columns * rows, columns * size, rows * size].every(v => Number.isSafeInteger(v) && v > 0)
			|| !Number.isInteger(overscan) || overscan < 0 || overscan > 2) {
			throw new RangeError('Invalid home effect grid');
		}
	}

	view(width: number, height: number, x: number, y: number): HomeEffectBounds {
		const { columns, rows, size } = this.grid;
		return {
			width, height,
			x: Math.max(0, Math.min(columns * size - width, x)),
			y: Math.max(0, Math.min(rows * size - height, y)),
		};
	}

	visible({ x, y, width, height }: HomeEffectBounds): readonly HomeEffectTile<T>[] {
		const { columns, rows, size, overscan = 1 } = this.grid;
		const left = Math.max(0, Math.floor(x / size) - overscan);
		const top = Math.max(0, Math.floor(y / size) - overscan);
		const right = Math.min(columns, Math.ceil((x + width) / size) + overscan);
		const bottom = Math.min(rows, Math.ceil((y + height) / size) + overscan);
		const count = (right - left) * (bottom - top);
		if (count > tileLimit) throw new RangeError('Home effect viewport exceeds 2048 tiles. Increase grid.size.');
		const range = [left, top, right, bottom].join(',');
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
		this.tiles.length = 0;
		for (let row = top; row < bottom; row++) {
			for (let column = left; column < right; column++) {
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
		// Retain at most one additional viewport of recent state.
		while (this.states.size > count * 2) {
			const key = this.states.keys().next().value!;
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
