import assert from 'node:assert/strict';
import { test } from 'mocha';
import { createSnow } from '../browser/snow.js';

test('a background pointer resets storm density without clearing accumulated snow', () => {
	const step = createSnow();
	const layout = {
		width: 1160, height: 856, composer: { x: 196, y: 365, width: 768, height: 96 },
		dark: false, visible: true, pixelRatio: 2, reducedMotion: false,
	};
	assert.equal(step(layout, 300, []).particleCount, 199);
	assert.equal(step(layout, 866, []).particleCount, 511);
	assert.equal(step(layout, 1, []).particleCount, 512);
	const calm = step(layout, .016, [{ kind: 'move', x: 20, y: 20 }]);
	assert.equal(calm.particleCount, 199);
	assert.ok(calm.handles.length);
	assert.equal(step(layout, 3600, [], 256).particleCount, 256);
	assert.ok(calm.layers.some(layer => layer.kind === 'area'));
});
