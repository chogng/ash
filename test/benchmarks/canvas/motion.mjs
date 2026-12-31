// Run after compiling the Motion unit tests. See crates/canvas-render/README.md.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import * as hooks from '../../unit/ignore-css-loader.ts';

registerHooks(hooks);
const build = new URL('../../../.build/', import.meta.url);
const contributions = new URL('desktop/test/src/ash/sessions/contrib/', build);
const { createMotionTemplate, motionTemplates } = await import(new URL('motion/common/motionTemplates.js', contributions));
const { resolveCanvasScene } = await import(new URL('canvasEditor/browser/rendering/canvasScene.js', contributions));
const { CanvasRenderer, initSync } = await import(new URL('canvas-render/web/ash_canvas_render.js', build));
initSync({ module: readFileSync(new URL('canvas-render/web/ash_canvas_render_bg.wasm', build)) });

const template = motionTemplates().find(item => item.id === 'explainer');
const frames = createMotionTemplate({ template, seconds: 15, ratio: '16:9' });
const snapshots = await Promise.all(frames.map(async frame => JSON.stringify(await resolveCanvasScene(frame))));

function measure(width) {
	const costs = [];
	const peaks = {};
	for (const [i, frame] of frames.entries()) {
		const surface = new CanvasRenderer(snapshots[i], 1280, 720, width, width * 9 / 16);
		try {
			// Include first paint and packed RGBA preparation. Exclude compilation and presentation.
			const samples = [];
			for (let j = 0; j < 12; j++) {
				const time = j * frame.scene.duration / 12;
				const start = performance.now();
				surface.render(time);
				samples.push(performance.now() - start);
			}
			peaks[frame.name] = Math.max(...samples).toFixed(2);
			costs.push(...samples);
		} finally {
			surface.free();
		}
	}
	costs.sort((a, b) => a - b);
	const percentile = p => costs[Math.ceil(costs.length * p) - 1].toFixed(2);
	return { width, frames: costs.length, median: percentile(0.5), p95: percentile(0.95), max: percentile(1), ...peaks };
}

console.log('Motion WASM render time in ms, with peak time by shot');
console.table([640, 1280, 1920].map(measure));
