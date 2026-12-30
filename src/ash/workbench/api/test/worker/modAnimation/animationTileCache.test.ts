import assert from 'node:assert/strict';
import { test } from 'mocha';
import { AnimationTileCache } from '../../../worker/modAnimation/animationTileCache.js';

test('animation sub-tile scrolling reuses cells and a full-world view bounds allocations before creation', () => {
	let allocations = 0;
	const grid = new AnimationTileCache({
		columns: 1000, rows: 1000, size: 64, overscan: 0, create: () => ++allocations,
	});
	const first = grid.visible(grid.view(128, 96, 4, 4))[0];
	const scrolled = grid.visible(grid.view(128, 96, 6, 12));
	assert.equal(allocations, 6);
	assert.equal(scrolled[0], first);
	assert.deepEqual([first.x, first.y], [-6, -12]);
	const world = grid.visible(grid.view(64000, 64000, 0, 0));
	assert.ok(world.length > 1900 && world.length <= 2048);
	assert.equal(allocations, 6 + world.length);
	assert.ok(world[0].column < 20 && world[0].row < 20);
	assert.ok(world.at(-1)!.column > 980 && world.at(-1)!.row > 980);
	assert.equal(grid.visible(grid.view(128, 96, 4, 4))[0].state, first.state);
	grid.dispose();
});

test('a large animation trims overscan first and restores it on resize', () => {
	const grid = new AnimationTileCache({
		columns: 1000, rows: 1000, size: 64, overscan: 2, create: () => null,
	});
	const at = (width: number, height: number) => grid.visible(grid.view(width, height, 640, 640));
	assert.equal(at(3840, 1920).length, 62 * 32); // One ring fits.
	const uhd = at(3840, 2160);
	assert.equal(uhd.length, 60 * 34);
	assert.deepEqual([uhd[0].x, uhd[0].y], [0, 0]);
	assert.equal(at(4096, 2048).length, 2048);
	assert.equal(at(640, 640).length, 14 * 14);
	grid.dispose();
});

test('oversized animations keep samples anchored while panning and retire stale state once', () => {
	const live = new Set<object>();
	const grid = new AnimationTileCache({
		columns: 1000, rows: 1000, size: 64,
		create(column, row) {
			const state = { column, row };
			live.add(state);
			return state;
		},
		dispose(state) { assert.ok(live.delete(state)); },
	});
	const pan = (x: number) => {
		const view = grid.view(7680, 4320, x, 128.5);
		const tiles = grid.visible(view);
		assert.ok(tiles.length > 1800 && tiles.length <= 2048);
		assert.ok(live.size <= 2 * tiles.length);
		const samples = new Map<number, object>();
		for (const tile of tiles) {
			assert.ok(live.has(tile.state));
			assert.equal(tile.x, tile.state.column * 64 - view.x);
			assert.equal(tile.y, tile.state.row * 64 - view.y);
			samples.set(tile.row * 1000 + tile.column, tile.state);
		}
		assert.equal(samples.size, tiles.length);
		return samples;
	};
	const first = pan(640.5);
	const next = pan(704.5);
	for (const [key, state] of first) {
		if (key % 1000 > 10) assert.equal(next.get(key), state);
	}
	pan(16000);
	pan(32000);
	for (const state of first.values()) assert.ok(!live.has(state));
	assert.equal(grid.visible(grid.view(128, 128, 0, 0)).length, 9);
	assert.ok(live.size <= 18);
	grid.dispose();
	assert.equal(live.size, 0);
});

test('animation sampling covers both ends of very wide or tall worlds without scanning them', () => {
	for (const [columns, rows] of [[1_000_000_000, 1], [1, 1_000_000_000]]) {
		let created = 0;
		const grid = new AnimationTileCache({ columns, rows, size: 1, create: () => ++created });
		const tiles = grid.visible(grid.view(columns, rows, 0, 0));
		assert.equal(created, 2048);
		assert.ok(tiles[0].column + tiles[0].row < 1_000_000);
		assert.ok(tiles.at(-1)!.column + tiles.at(-1)!.row > 999_000_000);
		grid.dispose();
	}
});

test('invalid animation grid dimensions and overscan are still rejected', () => {
	const options = { columns: 10, rows: 10, size: 64, create: () => 0 };
	for (const invalid of [{ size: 0 }, { rows: 0.5 }, { columns: Number.MAX_SAFE_INTEGER }, { overscan: 3 }]) {
		assert.throws(() => new AnimationTileCache({ ...options, ...invalid }), RangeError);
	}
});
