import assert from 'node:assert/strict';
import { test } from 'mocha';
import { createSnow } from '../browser/snow.js';

const layout = {
	width: 1160, height: 856, composer: { x: 196, y: 365, width: 768, height: 96 },
	dark: false, visible: true, pixelRatio: 2, reducedMotion: false,
};

test('a background pointer resets storm density without clearing accumulated snow', () => {
	const step = createSnow();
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
		const step = createSnow();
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
