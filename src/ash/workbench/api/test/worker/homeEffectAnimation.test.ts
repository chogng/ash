import assert from 'node:assert/strict';
import { test } from 'mocha';
import { createHomeEffectAnimation } from '../../worker/homeEffectAnimation.js';
import { HomeEffectScheduler } from '../../worker/homeEffectBudget.js';
import { HomeEffectClock } from '../../worker/homeEffectClock.js';
import { HomeEffectTileCache } from '../../worker/homeEffectGrid.js';
import { createHomeEffectScene, useWebGL } from '../../worker/homeEffectScene.js';

/** Drive the same timer and frame callbacks as the Worker, without sleeping. */
function withClock(run: (clock: ReturnType<typeof makeClock>) => void): void {
	const clock = makeClock();
	const originals = new Map<string, PropertyDescriptor | undefined>();
	try {
		for (const [key, value] of Object.entries(clock.api)) {
			originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { value, configurable: true });
		}
		run(clock);
	} finally {
		for (const [key, descriptor] of originals) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

function makeClock() {
	let now = 0;
	let frame: FrameRequestCallback | undefined;
	let timer: { callback(): void; delay: number; } | undefined;
	return {
		api: {
			performance: { now: () => now },
			requestAnimationFrame(callback: FrameRequestCallback) { assert.ok(!frame && !timer); frame = callback; return 1; },
			cancelAnimationFrame() { frame = undefined; },
			setTimeout(callback: () => void, delay: number) { assert.ok(!timer && !frame); timer = { callback, delay }; return 2; },
			clearTimeout() { timer = undefined; },
		},
		get delay() { return timer?.delay; },
		get pending() { return !!frame || !!timer; },
		elapse(ms: number) { now += ms; },
		refresh(ms: number) {
			now += ms;
			const cb = frame;
			frame = undefined;
			assert.ok(cb);
			cb(now);
		},
		wake() {
			const task = timer;
			timer = undefined;
			assert.ok(task);
			now += task.delay;
			task.callback();
		},
	};
}

test('home effect follows every refresh during interaction and sleeps only after motion settles', () => {
	withClock(clock => {
		const deltas: number[] = [];
		let moving = false;
		const animation = new HomeEffectClock(dt => { deltas.push(dt); return moving; });
		animation.layout(true, false);
		clock.refresh(8);
		clock.refresh(8);
		assert.deepEqual(deltas, [0, .008, .008]);
		clock.refresh(5100);
		assert.ok(clock.delay! > 25 && clock.delay! < 1000 / 30);
		animation.interact();
		assert.equal(clock.delay, undefined);
		clock.refresh(8);
		moving = true;
		clock.refresh(5100);
		assert.equal(clock.delay, undefined);
		moving = false;
		clock.refresh(8);
		assert.ok(clock.delay! > 25 && clock.delay! < 1000 / 30);
		animation.dispose();
		assert.equal(clock.pending, false);
	});
});

test('home effect follows display refresh throughout continuous typing, then sleeps again', () => {
	for (const hz of [60, 120, 160]) {
		withClock(clock => {
			const deltas: number[] = [];
			const animation = new HomeEffectClock(dt => { deltas.push(dt); return false; });
			animation.layout(true, false);
			clock.refresh(5100);
			assert.ok(clock.delay);
			for (let i = 0; i < hz * 10; i++) {
				// One coalesced editing hint every 250 ms, including during sleep.
				if (i % (hz / 4) === 0) animation.interact();
				assert.equal(clock.delay, undefined);
				clock.refresh(1000 / hz);
				assert.ok(Math.abs(deltas.at(-1)! - 1 / hz) < .0001);
			}
			assert.equal(deltas.length, 2 + hz * 10);
			clock.refresh(5100);
			assert.ok(clock.delay);
			clock.wake();
			clock.refresh(4);
			assert.ok(Math.abs(deltas.at(-1)! - 1 / 30) < .0001);
			assert.ok(clock.delay);
			animation.dispose();
			assert.equal(clock.pending, false);
		});
	}
});

test('home effect batches composer resizes into the next display frame', () => {
	withClock(clock => {
		let draws = 0;
		const animation = new HomeEffectClock(() => { draws++; return false; });
		animation.layout(true, false);
		animation.interact();
		animation.layout(true, false);
		animation.layout(true, false);
		assert.equal(draws, 1);
		clock.refresh(8);
		assert.equal(draws, 2);
		animation.dispose();
	});
});

test('pointer interaction wakes a throttled frame and hidden time never advances the animation', () => {
	withClock(clock => {
		let delta = 0;
		const animation = new HomeEffectClock(dt => { delta = dt; return false; });
		animation.layout(true, false);
		clock.refresh(5100);
		assert.ok(clock.delay! > 25 && clock.delay! < 1000 / 30);
		animation.interact();
		assert.equal(clock.delay, undefined);
		clock.refresh(8);
		assert.equal(clock.delay, undefined);
		animation.layout(false, false);
		assert.equal(clock.pending, false);
		clock.elapse(60_000);
		animation.layout(true, false);
		assert.equal(delta, 0);
		assert.equal(clock.delay, undefined);
		animation.layout(true, true);
		animation.interact();
		assert.equal(clock.pending, false);
		animation.dispose();
	});
});

test('a managed home effect wakes on edits, coalesces handles and cleans up once', () => {
	withClock(clock => {
		const layout = {
			width: 320, height: 180, composer: { x: 32, y: 70, width: 256, height: 40 },
			dark: false, visible: true, pixelRatio: 3, reducedMotion: false,
		};
		const ctx = { clearRect() { }, beginPath() { }, save() { }, restore() { }, scale() { } };
		const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as OffscreenCanvas;
		let updates = 0, draws = 0, sent = 0, disposals = 0;
		const events: number[] = [];
		const effect = createHomeEffectAnimation({
			canvas,
			getAlternateCanvas() { throw new Error('A 2D animation does not need a second canvas'); },
			setHandles() { sent++; },
		}, {
			update({ layout, pointers }) {
				events.push(pointers.length);
				return { state: ++updates, handles: layout.reducedMotion ? [] : [{ x: 0, y: 0, width: 5, height: 5 }] };
			},
			draw2D(_, state) { assert.equal(state, ++draws); },
			dispose() { disposals++; },
		});
		effect.layout(layout);
		assert.deepEqual([canvas.width, canvas.height], [640, 360]);
		assert.equal(effect.stats.frames, 1);
		assert.equal(effect.stats.scale, 2);
		assert.equal(effect.stats.backend, '2d');
		clock.refresh(5100);
		assert.ok(clock.delay);
		effect.inputActivity!();
		assert.equal(clock.delay, undefined);
		clock.refresh(6);
		assert.equal(clock.delay, undefined);
		for (let x = 0; x < 80; x++) effect.pointer({ kind: 'move', x, y: 10 });
		clock.refresh(6);
		clock.refresh(6);
		assert.deepEqual(events, [0, 0, 0, 64, 0]);
		assert.equal(sent, 1);
		effect.layout({ ...layout, reducedMotion: true });
		assert.equal(sent, 2);
		assert.equal(clock.pending, false);
		effect.layout({ ...layout, visible: false });
		assert.deepEqual([canvas.width, canvas.height], [1, 1]);
		const frames = effect.stats.frames;
		effect.inputActivity!();
		assert.equal(clock.pending, false);
		effect.layout(layout);
		assert.deepEqual([canvas.width, canvas.height], [640, 360]);
		assert.equal(effect.stats.frames, frames + 1);
		effect.dispose();
		effect.dispose();
		assert.equal(clock.pending, false);
		assert.equal(disposals, 1);
		assert.equal(updates, draws);
	});
});

test('a home effect switches renderers at separate entry and exit thresholds', () => {
	assert.equal(useWebGL(511, false), false);
	assert.equal(useWebGL(512, false), true);
	assert.equal(useWebGL(385, true), true);
	assert.equal(useWebGL(384, true), false);
});

test('home effect budgets ignore brief spikes, reduce pixels first and recover gradually', () => {
	const scheduler = new HomeEffectScheduler();
	const normal = scheduler.budget;
	scheduler.record(.00625, 60);
	for (let n = 0; n < 60; n++) scheduler.record(.00625, .5);
	assert.equal(scheduler.budget, normal);
	for (let n = 0; n < 12; n++) scheduler.record(.00625, 7);
	assert.ok(scheduler.budget.maxPixels < normal.maxPixels);
	assert.equal(scheduler.budget.maxParticles, normal.maxParticles);
	for (let n = 0; n < 36; n++) scheduler.record(.00625, 7);
	assert.equal(scheduler.budget.maxParticles, 1024);
	for (let n = 0; n < 300; n++) scheduler.record(.01, 1);
	assert.notEqual(scheduler.budget, normal);
	for (let n = 0; n < 700; n++) scheduler.record(.01, 1);
	assert.equal(scheduler.budget, normal);
});

test('a virtual home effect visits only the visible tiles, retains nearby edits and evicts distant state', () => {
	const created = new Set<object>();
	let visits = 0, x = 0, y = 0;
	const scene = createHomeEffectScene({
		grid: {
			columns: 1000, rows: 1000, size: 64,
			create() { const state = { selected: false }; created.add(state); return state; },
			dispose(state) { assert.ok(created.delete(state)); },
		},
		origin() { return { x, y }; },
		update({ tiles, viewport }) {
			visits++;
			assert.equal(tiles.length, x === 0 || x > 64000 ? 208 : 238);
			assert.equal(tiles[0].x, tiles[0].column * 64 - viewport.x);
			if (visits === 1) tiles[0].state.selected = true;
			if (visits === 3) assert.ok(tiles[0].state.selected);
			if (visits === 5) assert.deepEqual([viewport.x, viewport.y], [63080, 63246]);
			return { layers: [] };
		},
	});
	const frame = {
		layout: { width: 920, height: 754, composer: { x: 60, y: 300, width: 800, height: 90 }, visible: true, reducedMotion: false, dark: false, pixelRatio: 2 },
		budget: new HomeEffectScheduler().budget, delta: .01, pointers: [], scale: 2,
	};
	for (const origin of [0, 32000, 0, 16000, 99999]) {
		x = y = origin;
		scene.update(frame);
		assert.ok(created.size <= 476);
	}
	assert.equal(visits, 5);
	scene.dispose?.();
	assert.equal(created.size, 0);
});

test('home effect culls offscreen and fully covered layers and bounds submitted work', () => {
	const layer = { kind: 'dots' as const, color: '#abcdef', points: [1, 1, 2, 1] };
	const scene = createHomeEffectScene({
		update: () => ({
			layers: [
				{ ...layer, bounds: { x: -80, y: 0, width: 50, height: 40 } },
				{ ...layer, bounds: { x: 120, y: 45, width: 5, height: 5 } },
				...Array(150).fill(layer),
			]
		}),
	});
	const result = scene.update({
		layout: { width: 320, height: 180, composer: { x: 100, y: 40, width: 120, height: 70 }, visible: true, reducedMotion: false, dark: false, pixelRatio: 2 },
		budget: new HomeEffectScheduler().budget, delta: .01, pointers: [], scale: 2,
	});
	assert.equal(result.state.length, 128);
	assert.ok(result.state.every(item => item === layer));
});

test('home effect sub-tile scrolling reuses cells and a full-world view bounds allocations before creation', () => {
	let allocations = 0;
	const grid = new HomeEffectTileCache({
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

test('a large home effect trims overscan first and restores it on resize', () => {
	const grid = new HomeEffectTileCache({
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

test('oversized home effects keep samples anchored while panning and retire stale state once', () => {
	const live = new Set<object>();
	const grid = new HomeEffectTileCache({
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

test('home effect sampling covers both ends of very wide or tall worlds without scanning them', () => {
	for (const [columns, rows] of [[1_000_000_000, 1], [1, 1_000_000_000]]) {
		let created = 0;
		const grid = new HomeEffectTileCache({ columns, rows, size: 1, create: () => ++created });
		const tiles = grid.visible(grid.view(columns, rows, 0, 0));
		assert.equal(created, 2048);
		assert.ok(tiles[0].column + tiles[0].row < 1_000_000);
		assert.ok(tiles.at(-1)!.column + tiles.at(-1)!.row > 999_000_000);
		grid.dispose();
	}
});

test('invalid home effect grid dimensions and overscan are still rejected', () => {
	const options = { columns: 10, rows: 10, size: 64, create: () => 0 };
	for (const invalid of [{ size: 0 }, { rows: 0.5 }, { columns: Number.MAX_SAFE_INTEGER }, { overscan: 3 }]) {
		assert.throws(() => new HomeEffectTileCache({ ...options, ...invalid }), RangeError);
	}
});

test('home effect refresh detection ignores isolated fast frames and sleeping timers', () => {
	for (const hz of [120, 144, 160]) {
		const scheduler = new HomeEffectScheduler();
		scheduler.record(1 / hz, .2);
		assert.equal(scheduler.highRefresh, false);
		for (let i = 0; i < 30; i++) scheduler.record(1 / hz, .2);
		assert.equal(scheduler.highRefresh, true);
		// Missing a refresh and then sleeping must not switch canvases at the next edit.
		scheduler.record(2 / hz, .2);
		for (let i = 0; i < 180; i++) scheduler.record(1 / 30, .2);
		assert.equal(scheduler.highRefresh, true);
		for (let i = 0; i < 30; i++) scheduler.record(1 / 60, .2);
		assert.equal(scheduler.highRefresh, false);
	}
});

test('a home effect can opt into acceleration on fast displays independently of storm density', () => {
	const frame = {
		layout: { width: 920, height: 754, composer: { x: 76, y: 314, width: 768, height: 96 }, visible: true, reducedMotion: false, dark: false, pixelRatio: 2 },
		budget: new HomeEffectScheduler().budget, delta: 1 / 160, pointers: [], scale: 2, highRefresh: true,
	};
	let count = 139;
	const update = () => ({ layers: [], particleCount: count });
	assert.equal(createHomeEffectScene({ update }).update(frame).preferWebGL2, false);
	const scene = createHomeEffectScene({ accelerateOnHighRefresh: true, update });
	assert.equal(scene.update(frame).preferWebGL2, true);
	frame.highRefresh = false;
	count = 416;
	assert.equal(scene.update(frame).preferWebGL2, false);
	count = 512;
	assert.equal(scene.update(frame).preferWebGL2, true);
	count = 416;
	assert.equal(scene.update(frame).preferWebGL2, true);
	count = 384;
	assert.equal(scene.update(frame).preferWebGL2, false);
});
