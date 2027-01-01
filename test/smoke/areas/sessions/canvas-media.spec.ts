import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { CanvasRenderer, initSync } from '../../../../.build/canvas-render/web/ash_canvas_render.js';
import { collectBytes } from '../../../../src/ash/base/common/byteStream.js';
import { createAppServerExtensionHostApi } from '../../../../src/ash/platform/extensions/browser/extensionHostApi.js';
import { openMediaProcessor, runMediaJob } from '../../../../src/ash/platform/media/browser/mediaProcessing.js';
import { expect, test } from '../../../automation/test.js';
import { stillShapes, stillView as view } from '../../../fixtures/canvasStill.js';
import { connectProfile } from './sessionProfileFixture.js';

test('The built-in still channel and browser renderer draw the same pinned scene', { tag: '@electron-app-server' }, async ({ application, workbench, testWorkspace }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	await import('../../../automation/canvas.js');
	const { resolveCanvasStill } = await import('../../../../src/ash/sessions/contrib/canvas/browser/rendering/canvasScene.js');
	const { memory } = initSync({ module: await readFile(new URL('../../../../.build/canvas-render/web/ash_canvas_render_bg.wasm', import.meta.url)) });
	const { root } = await resolveCanvasStill(stillShapes, view);
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const host = createAppServerExtensionHostApi(connection.client);
		const signal = AbortSignal.timeout(60_000);
		const start = performance.now();
		const processor = await openMediaProcessor(host, signal, 'media.still.v1');
		const activation = performance.now() - start;
		const source = { type: 'drawing', root, viewWidth: view.width, viewHeight: view.height, images: [], format: 'png', background: '#ffffff' };
		const read = async () => { throw new Error('A vector scene cannot request media'); };
		const scene = JSON.stringify(root);
		const timings = [];
		const benchmark = process.env.ASH_TEST_CANVAS_STILL_BENCH === '1';
		for (const scale of benchmark ? [1, 2, 4, 8] : [1, 4]) {
			const width = view.width * scale, height = view.height * scale;
			const manifest = JSON.stringify({ version: 1, width, height, source });
			for (let i = 0; i < (benchmark ? 7 : 1); i++) {
				const elapsed = performance.now();
				const output = await runMediaJob(processor, manifest, new Set(), read, signal, () => { });
				let png: Uint8Array;
				try { png = await collectBytes(output); }
				finally { await output.dispose(); }
				const native = performance.now() - elapsed;
				// Decode in Chromium to check the encoded result, including the entire background.
				const actual = await workbench.page.evaluate(async ({ data, width, height }) => {
					const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'image/png' }));
					try {
						if (image.width !== width || image.height !== height) throw new Error('Unexpected native output dimensions');
						const canvas = new OffscreenCanvas(width, height);
						const context = canvas.getContext('2d')!;
						context.drawImage(image, 0, 0);
						const pixels = context.getImageData(0, 0, width, height).data;
						return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', pixels)), n => n.toString(16).padStart(2, '0')).join('');
					} finally { image.close(); }
				}, { data: Buffer.from(png).toString('base64'), width, height });
				const localStart = performance.now();
				using surface = new CanvasRenderer(scene, view.width, view.height, width, height);
				const [address, left, top, w, h] = surface.render(0, source.background)!;
				const wasmPaint = performance.now() - localStart;
				expect([left, top, w, h]).toEqual([0, 0, width, height]);
				const bytes = new Uint8Array(memory.buffer, address, width * height * 4);
				expect(actual).toBe(createHash('sha256').update(bytes).digest('hex'));
				timings.push({ width, height, native, wasmPaint, pixels: actual });
			}
		}
		if (benchmark) console.log('STILL', JSON.stringify({ activation, timings }));
		expect(await processor.isCurrent()).toBe(true);
	} finally { await connection.close(); }
});
