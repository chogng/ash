import assert from 'node:assert/strict';
import { test } from 'mocha';
import { AnimationBudgetController } from '../../../worker/modAnimation/animationBudgetController.js';
import { createAnimationScene, useWebGL } from '../../../worker/modAnimation/animationScene.js';

test('an animation switches renderers at separate entry and exit thresholds', () => {
	assert.equal(useWebGL(511, false), false);
	assert.equal(useWebGL(512, false), true);
	assert.equal(useWebGL(385, true), true);
	assert.equal(useWebGL(384, true), false);
});

test('a virtual animation visits only the visible tiles, retains nearby edits and evicts distant state', () => {
	const created = new Set<object>();
	let visits = 0, x = 0, y = 0;
	const scene = createAnimationScene({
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
		layout: { width: 920, height: 754, visible: true, reducedMotion: false, dark: false, pixelRatio: 2 },
		budget: new AnimationBudgetController().budget, delta: .01, pointers: [], scale: 2,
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

test('a scene only skips covered layers when the host reserves a mask', () => {
	const layer = { kind: 'dots' as const, color: '#abcdef', points: [12, 12, 2, 1], bounds: { x: 10, y: 10, width: 4, height: 4 } };
	const scene = createAnimationScene({ update: () => ({ layers: [layer] }) });
	const frame = {
		layout: { width: 64, height: 64, visible: true, reducedMotion: false, dark: false, pixelRatio: 1 },
		budget: new AnimationBudgetController().budget, delta: 0, pointers: [], scale: 1,
	};
	assert.deepEqual(scene.update({ ...frame, mask: layer.bounds }).state, []);
	assert.deepEqual(scene.update({ ...frame, mask: { ...layer.bounds, x: 12 } }).state, [layer]);
	assert.deepEqual(scene.update(frame).state, [layer]);
});

test('animation culls offscreen and fully covered layers and bounds submitted work', () => {
	const layer = { kind: 'dots' as const, color: '#abcdef', points: [1, 1, 2, 1] };
	const scene = createAnimationScene({
		update: () => ({
			layers: [
				{ ...layer, bounds: { x: -80, y: 0, width: 50, height: 40 } },
				{ ...layer, bounds: { x: 120, y: 45, width: 5, height: 5 } },
				...Array(150).fill(layer),
			]
		}),
	});
	const result = scene.update({
		mask: { x: 100, y: 40, width: 120, height: 70 },
		layout: { width: 320, height: 180, visible: true, reducedMotion: false, dark: false, pixelRatio: 2 },
		budget: new AnimationBudgetController().budget, delta: .01, pointers: [], scale: 2,
	});
	assert.equal(result.state.length, 128);
	assert.ok(result.state.every(item => item === layer));
});

test('an animation can opt into acceleration on fast displays independently of particle density', () => {
	const frame = {
		layout: { width: 920, height: 754, visible: true, reducedMotion: false, dark: false, pixelRatio: 2 },
		budget: new AnimationBudgetController().budget, delta: 1 / 160, pointers: [], scale: 2, highRefresh: true,
	};
	let count = 139;
	const update = () => ({ layers: [], particleCount: count });
	assert.equal(createAnimationScene({ update }).update(frame).preferWebGL2, false);
	const scene = createAnimationScene({ accelerateOnHighRefresh: true, update });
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
