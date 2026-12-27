import type { HomeEffectLayout, HomeEffectPointer, HomeEffectRenderer, HomeEffectSurface } from '@ash/sdk';
import { SnowAnimation } from './animation.js';
import { createParticles } from './particles.js';
import { createSnow, type Layer } from './snow.js';

function paint(ctx: OffscreenCanvasRenderingContext2D, { kind, color, points }: Layer): void {
	ctx.fillStyle = color;
	if (kind === 'polygon') {
		ctx.beginPath();
		for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
		ctx.fill();
	} else {
		for (let i = 0; i < points.length; i += 4) {
			ctx.globalAlpha = points[i + 3];
			ctx.beginPath();
			ctx.arc(points[i], points[i + 1], points[i + 2], 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.globalAlpha = 1;
	}
}

export function createHomeEffect({ canvas, setHandles }: HomeEffectSurface): HomeEffectRenderer {
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('Canvas 2D unavailable');
	const step = createSnow();
	const pointers: HomeEffectPointer[] = [];
	let layout: HomeEffectLayout;
	let lastHandles = '[]';
	let particles: ReturnType<typeof createParticles>;
	let attempted = false;

	const animation = new SnowAnimation(delta => {
		const { width, height, composer, dark, reducedMotion, pixelRatio } = layout;
		const scale = Math.min(pixelRatio, 2, Math.sqrt(8_000_000 / (width * height)));
		const w = Math.round(width * scale), h = Math.round(height * scale);
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
		const { layers, flurry, handles, count, moving } = step(layout, delta, pointers);
		pointers.length = 0;
		ctx.setTransform(scale, 0, 0, scale, 0, 0);
		ctx.clearRect(0, 0, width, height);
		if (!attempted && !reducedMotion && count >= 512) {
			attempted = true;
			particles = createParticles();
		}
		if (!particles?.draw(ctx, flurry.points, scale, dark)) paint(ctx, flurry);
		for (const layer of layers) paint(ctx, layer);
		ctx.clearRect(composer.x, composer.y, composer.width, composer.height);
		const key = JSON.stringify(handles);
		if (key !== lastHandles) {
			setHandles(handles);
			lastHandles = key;
		}
		return moving;
	});

	return {
		layout(value) {
			layout = value;
			animation.layout(value.visible, value.reducedMotion);
		},
		inputActivity() {
			animation.inputActivity();
		},
		pointer(event) {
			if (pointers.length >= 64) pointers.shift();
			pointers.push(event);
			if (event.kind !== 'leave') animation.interact();
		},
		dispose() {
			animation.dispose();
			particles?.dispose();
		},
	};
}
