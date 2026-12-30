import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { ModAnimationAlternateCanvas, ModAnimationBounds, ModAnimationLayout } from '@ash/sdk';
import { connectAnimationSurface } from '../../../worker/modAnimation/animationSurface.js';

function drawingBuffer() {
	const clears: number[][] = [];
	const ctx = { clearRect(...args: number[]) { clears.push(args); }, beginPath() { }, save() { }, restore() { }, scale() { } };
	const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as OffscreenCanvas;
	return { canvas, clears };
}

test('animation surfaces keep host masks, ports and disposal independent', async () => {
	const first = new MessageChannel(), second = new MessageChannel();
	const masked = drawingBuffer(), plain = drawingBuffer();
	const layout = { width: 96, height: 64, dark: false, visible: true, pixelRatio: 2, reducedMotion: true };
	const reserved = { x: 10, y: 12, width: 40, height: 30 };
	let pending: Promise<ModAnimationAlternateCanvas | undefined> | undefined;
	let disposed = 0;
	const detachFirst = connectAnimationSurface<ModAnimationLayout & { reserved: ModAnimationBounds; }>(masked.canvas, first.port2, surface => {
		pending = surface.getAlternateCanvas!();
		return surface.animate({
			update: ({ mask }) => ({ state: mask }),
			draw2D(_, state) { assert.deepEqual(state, reserved); },
			dispose() { disposed++; },
		});
	}, { getMask: layout => layout.reserved });
	const detachSecond = connectAnimationSurface(plain.canvas, second.port2, surface => surface.scene({
		update({ layout, mask }) {
			assert.ok(!('composer' in layout));
			assert.equal(mask, undefined);
			return { layers: [] };
		},
		dispose() { disposed++; },
	}));
	try {
		first.port2.dispatchEvent(new MessageEvent('message', { data: { type: 'layout', layout: { ...layout, reserved } } }));
		assert.deepEqual(masked.clears, [[0, 0, 192, 128], [20, 24, 80, 60]]);
		first.port2.dispatchEvent(new MessageEvent('message', { data: { type: 'dispose' } }));
		detachFirst();
		assert.ok(pending);
		assert.equal(await pending, undefined);
		assert.equal(disposed, 1);
		second.port2.dispatchEvent(new MessageEvent('message', { data: { type: 'layout', layout } }));
		assert.deepEqual(plain.clears, [[0, 0, 192, 128]]);
	} finally {
		detachFirst();
		detachSecond();
		first.port1.close();
		second.port1.close();
	}
	assert.equal(disposed, 2);
});
