import assert from 'node:assert/strict';
import { test } from 'mocha';
import { createSnow } from '../browser/snow.js';
import { SnowPattern } from '../browser/snowPattern.js';

const layout = {
	width: 1160, height: 856, composer: { x: 196, y: 365, width: 768, height: 96 },
	dark: false, visible: true, pixelRatio: 2, reducedMotion: false,
};

const edge = { x: 192, y: 329, width: 776, height: 44, radius: 12 };

test('each snow mount chooses fresh profiles and grain, with no reseeding on layout changes', () => {
	const random = Math.random;
	let draws = 0;
	try {
		Math.random = () => ++draws / 10;
		const run = () => {
			const { step } = createSnow();
			const frame = step({ ...layout, bank: edge }, 2000, [], 0);
			const profiles = frame.layers.filter(layer => layer.kind === 'area').map(layer => layer.points);
			step({ ...layout, dark: true, bank: edge }, 0, [], 0);
			step({ ...layout, width: 940, bank: edge }, 0, [], 0);
			const restored = step({ ...layout, bank: edge }, 0, [], 0);
			assert.deepEqual(restored.layers.filter(layer => layer.kind === 'area').map(layer => layer.points), profiles);
			return profiles;
		};
		const first = run();
		assert.equal(draws, 2);
		const second = run();
		assert.equal(draws, 4);
		assert.equal(first.length, 2);
		assert.notDeepEqual(first[0], second[0]);
		assert.notDeepEqual(first[1], second[1]);
	} finally {
		Math.random = random;
	}
});

test('terrain and grain use independent seeds and share a stable tile within a mount', () => {
	const a = new SnowPattern(9650, 5803);
	const otherTerrain = new SnowPattern(3264, 5803);
	const otherGrain = new SnowPattern(9650, 1729);
	const profile = (pattern: SnowPattern) => {
		const { step } = createSnow(pattern);
		return step({ ...layout, bank: edge }, 2400, [], 0).layers.filter(layer => layer.kind === 'area');
	};
	const tile = a.grain;
	assert.deepEqual(tile, otherTerrain.grain);
	assert.notDeepEqual(tile, otherGrain.grain);
	const original = profile(a), changed = profile(otherTerrain);
	assert.notDeepEqual(original[0], changed[0]);
	assert.notDeepEqual(original[1], changed[1]);
	assert.deepEqual(original, profile(otherGrain));
	assert.strictEqual(a.grain, tile);
});

test('random ground crests stay ordered and inside the shadow sampling area', () => {
	for (let seed = 0; seed < 128; seed++) {
		const { ridges } = new SnowPattern(seed, 0);
		let previous = -1;
		for (const { center } of ridges) {
			assert.ok(center >= 0 && center <= 1 && center > previous, `Out of bounds or unordered crest for seed ${seed}`);
			previous = center;
		}
	}
});

test('deep snow keeps its ridges, fits a smaller gap and refills a cut locally', () => {
	const { step } = createSnow(new SnowPattern(9650, 5803));
	const { x, y, width } = layout.composer;
	// Without a canvas the area layer exposes the same physical surface used for hit testing.
	function profile(seconds: number, gap = 36, dig = false) {
		const bank = { ...edge, y: y - gap, height: gap + 8 };
		const frame = step({ ...layout, bank }, seconds, dig ? [{ kind: 'move', x: x + width / 2, y: y - 2 }] : [], 0);
		const points = frame.layers.find(layer => layer.kind === 'area')!.points;
		const result = new Map<number, number>();
		for (let i = 2; i < points.length - 2; i += 2) result.set(points[i] - x, y - points[i + 1]);
		return result;
	}
	const early = profile(38);
	const deep = profile(2400);
	const middle = [...deep].filter(([x]) => x > 36 && x < width - 36).map(([, d]) => d);
	assert.ok(Math.max(...middle) <= 36 && Math.max(...middle) - Math.min(...middle) > 6);
	assert.ok(deep.get(384)! > early.get(384)! + 12);
	const small = profile(0, 16);
	assert.ok(Math.max(...small.values()) <= 16);
	assert.ok(Math.abs(profile(0).get(384)! - deep.get(384)!) < .2);
	const dug = profile(0, 36, true);
	assert.equal(dug.get(384), 0);
	assert.equal(dug.get(260), deep.get(260));
	const filling = profile(38);
	assert.ok(filling.get(384)! > 2 && filling.get(384)! < deep.get(384)! / 2);
	assert.ok(profile(1200).get(384)! > deep.get(384)! * .9);
});

test('the composer texture persists across frames and repaints only a local cut', () => {
	const { cover, step } = createSnow(new SnowPattern(9650, 5803));
	const writes: number[] = [];
	const canvas = {
		getContext: () => ({
			canvas, createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
			putImageData: (...args: number[]) => writes.push(args[5]),
			save() { }, restore() { }, setTransform() { }, beginPath() { }, moveTo() { }, quadraticCurveTo() { }, rect() { }, clip() { }, fill() { },
		})
	};
	cover.attach(canvas as unknown as OffscreenCanvas);
	const scene = { ...layout, bank: edge };
	step(scene, 300, [], 0);
	for (let i = 0; i < 60; i++) step(scene, 1 / 60, [], 0);
	assert.deepEqual(writes, [edge.width * 2]);
	step(scene, 0, [{ kind: 'move', x: 550, y: 359 }], 0);
	assert.ok(writes[1] > 0 && writes[1] < edge.width / 2);
	step({ ...scene, dark: true }, 0, [], 0);
	step({ ...scene, dark: true }, 0, [], 0, 1);
	step({ ...scene, reducedMotion: true }, 0, [], 0);
	assert.deepEqual(writes.slice(2), [edge.width * 2, edge.width]);
});

test('a background pointer resets storm density without clearing accumulated snow', () => {
	const { step } = createSnow(new SnowPattern(9650, 5803));
	assert.equal(step(layout, 300, []).particleCount, 199);
	assert.equal(step(layout, 866, []).particleCount, 511);
	assert.equal(step(layout, 1, []).particleCount, 512);
	const calm = step(layout, .016, [{ kind: 'move', x: 20, y: 20 }]);
	assert.equal(calm.particleCount, 199);
	assert.ok(calm.handles.length);
	assert.equal(step(layout, 3600, [], 256).particleCount, 256);
	assert.ok(calm.layers.some(layer => layer.kind === 'area'));
});

test('a short pointer sweep nudges only nearby flakes and the wind settles within a second', () => {
	const x = layout.width / 4, y = layout.height / 4;
	function simulate(hz: number, pointerY?: number) {
		const { step } = createSnow(new SnowPattern(9650, 5803));
		// Start one flake at the same position and depth for each run.
		const random = Math.random;
		try {
			Math.random = () => .25;
			step(layout, 0, [], 1);
		} finally {
			Math.random = random;
		}
		// Sweep 100 CSS pixels in 200 ms, then hold still.
		let frame;
		for (let i = 0; i <= hz; i++) {
			frame = step(layout, i ? 1 / hz : 0, pointerY !== undefined && i <= hz / 5
				? [{ kind: 'move', x: Math.round(x - 50 + 500 * i / hz), y: pointerY }] : [], 1);
		}
		assert.ok(frame && !frame.moving);
		return frame.layers[0].points[0];
	}
	for (const hz of [60, 120]) {
		const calm = simulate(hz);
		const dx = simulate(hz, y) - calm;
		assert.ok(dx > 25 && dx < 45, `Unexpected displacement at ${hz} Hz: ${dx}px`);
		assert.equal(simulate(hz, y - 190), calm);
	}
});

test('ground accumulation starts after ten minutes of animation and keeps growing during pointer activity', () => {
	const { step } = createSnow(new SnowPattern(9650, 5803));
	const at = (seconds: number, reducedMotion = false) => step({ ...layout, reducedMotion }, seconds, [{ kind: 'move', x: 10, y: 50 }], 0)
		.layers.find(layer => layer.kind === 'area' && layer.points[1] === layout.height)?.points;
	assert.equal(at(599), undefined);
	assert.equal(at(600, true), undefined);
	assert.equal(at(1), undefined);
	const early = at(60)!;
	const deep = at(1020)!;
	const depth = (points: ArrayLike<number>, fraction: number) => layout.height - points[3 + 2 * Math.round(fraction * layout.width)];
	assert.ok(depth(early, .04) > 5 && depth(early, .04) < 12);
	const heights = Array.from({ length: 51 }, (_, i) => depth(deep, i / 50));
	assert.ok(Math.max(...heights) > 1.5 * Math.min(...heights));
	const ratio = (1 - Math.exp(-60 / 1080)) / (1 - Math.exp(-1));
	assert.ok(Math.abs(depth(early, .335) / depth(deep, .335) - ratio) < .001);
});

test('the ground settles locally, retains a cut across resize and leaves room for content', () => {
	const { step } = createSnow(new SnowPattern(9650, 5803));
	function depth(seconds: number, x: number, dig = false, width = layout.width, belowContent = 350) {
		const { height } = layout;
		const frame = step({ ...layout, width, belowContent }, seconds, dig ? [{ kind: 'move', x, y: height - 5 }] : [], 0);
		const layer = frame.layers.find(layer => layer.kind === 'area' && layer.points[1] === height);
		return layer ? height - layer.points[3 + 2 * x] : 0;
	}
	const start = depth(2400, 50);
	const far = depth(0, 950);
	const impact = depth(1 / 30, 50, true);
	assert.ok(impact > 0 && impact < start);
	for (let i = 0; i < 12; i++) depth(1 / 30, 50);
	assert.ok(depth(0, 50) < .1);
	assert.ok(Math.abs(depth(0, 950) - far) < .1);
	assert.ok(depth(0, 40, false, 928) < .1);
	assert.ok(depth(300, 40, false, 928) > 12);
	assert.ok(depth(0, 902, false, 928, 60) <= 48);
	assert.equal(depth(0, 902, false, 928, 20), 0);
});

test('ground texture waits for the threshold and only uploads a narrow patch while digging', () => {
	const writes: number[] = [];
	const canvas = {
		getContext: () => ({
			canvas, createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
			putImageData: (...args: number[]) => writes.push(args[5]),
		})
	};
	let requests = 0;
	const { ground, step } = createSnow(new SnowPattern(9650, 5803));
	const port = {
		onmessage: undefined as ((event: { data: typeof canvas; }) => void) | undefined,
		postMessage() { requests++; }, close() { },
	};
	ground.connect(port as unknown as MessagePort);
	step(layout, 600, [], 0);
	assert.equal(requests, 0);
	step(layout, 800, [], 0);
	assert.equal(requests, 1);
	port.onmessage!({ data: canvas });
	for (let i = 0; i < 90; i++) step(layout, 1 / 30, [], 0);
	assert.deepEqual(writes, [layout.width * 2]);
	step(layout, 1 / 60, [{ kind: 'move', x: 90, y: layout.height - 12 }], 0);
	assert.ok(writes[1] > 0 && writes[1] < layout.width / 2);
	step({ ...layout, dark: true }, 1 / 60, [], 0);
	assert.equal(writes[2], layout.width * 2);
	assert.equal(requests, 1);
});
