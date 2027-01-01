// Run via node build/python.ts -B test/benchmarks/canvas/packaging.py [--smoke].
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const combined = process.argv[2];
const smoke = process.argv.includes('--smoke');
const startupRounds = smoke ? 2 : 15;
const frames = smoke ? 3 : 100;
const assets = new Map([['/', ['text/html', Buffer.from('<!doctype html><title>Canvas modules</title>')]]]);
const modes = ['split', 'compressed', 'combined'];
const bytes = {};
for (const mode of modes) {
	const bundle = await build({
		entryPoints: ['test/benchmarks/canvas/live.mjs'], format: 'esm', bundle: true, write: false, platform: 'browser', minify: true,
		plugins: mode !== 'compressed' ? [{
			name: 'shared-canvas-instance',
			setup(build) {
				const filter = mode === 'combined' ? /\/ash_canvas_(?:runtime|render)\.js$/ : /\/ash_canvas_render\.js$/;
				build.onResolve({ filter }, () => ({ path: join(combined, mode === 'combined' ? '' : 'raw', 'ash_canvas_render.js') }));
			},
		}] : [],
	});
	const code = bundle.outputFiles[0].contents;
	assets.set('/' + mode + '/live.js', ['text/javascript', code]);
	const inputs = mode === 'combined'
		? [[combined, 'ash_canvas_render_bg.wasm.gz.bin']]
		: [['.build/canvas/web', 'ash_canvas_bg.wasm.gz.bin'], mode === 'compressed'
			? ['.build/canvas-render/web', 'ash_canvas_render_bg.wasm.gz.bin']
			: [join(combined, 'raw'), 'ash_canvas_render_bg.wasm']];
	let payload = 0;
	for (const [directory, name] of inputs) {
		const data = readFileSync(join(directory, name));
		payload += data.length;
		assets.set('/' + mode + '/' + name, [name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', data]);
	}
	bytes[mode] = { bundledJs: code.byteLength, wasmPayload: payload, coreOnly: mode === 'combined' ? payload : assets.get('/split/ash_canvas_bg.wasm.gz.bin')[1].length };
}

const server = createServer((request, response) => {
	const asset = assets.get(request.url);
	if (!asset) { response.writeHead(404).end(); return; }
	const [type, data] = asset;
	response.writeHead(200, {
		'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-store',
		'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
	});
	response.end(data);
});
const browser = await chromium.launch({ args: ['--enable-precise-memory-info'] });
const startup = Object.fromEntries(modes.map(name => [name, []]));
const interactions = {};
try {
	await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
	const url = 'http://127.0.0.1:' + server.address().port + '/';
	for (let round = 0; round < startupRounds; round++) {
		for (const mode of modes.map((_, index) => modes[(round + index) % modes.length])) {
			const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 });
			try {
				await page.goto(url);
				const sample = await page.evaluate(async mode => {
					const memories = new Set();
					for (const method of ['instantiateStreaming', 'instantiate']) {
						const original = WebAssembly[method];
						WebAssembly[method] = async (...args) => {
							const result = await original(...args);
							const mem = (result.instance ?? result).exports.memory;
							if (mem) memories.add(mem);
							return result;
						};
					}
					window.wasmPages = () => [...memories].reduce((n, m) => n + m.buffer.byteLength / 65536, 0);
					const start = performance.now();
					const live = await import('/' + mode + '/live.js');
					const core = performance.now() - start;
					const corePages = window.wasmPages();
					await live.measureFirstLive();
					return { coreMs: core, firstMs: performance.now() - start, corePages, firstPages: window.wasmPages(), modules: memories.size };
				}, mode);
				if (sample.modules !== (mode === 'combined' ? 1 : 2)) throw new Error(JSON.stringify(sample));
				startup[mode].push(sample);
				if (round === startupRounds - 1) {
					const result = await page.evaluate(async ({ mode, frames }) => {
						const live = await import('/' + mode + '/live.js');
						const checked = await live.verifyLive();
						const rows = await live.measureLive(frames, ['vectors', 'vectors 10k']);
						return { checked, rows, retainedPages: window.wasmPages() };
					}, { mode, frames });
					interactions[mode] = result;
				}
			} finally { await page.close(); }
		}
	}
	const medians = modes.map(mode => ({
		mode, ...bytes[mode],
		...Object.fromEntries(Object.keys(startup[mode][0]).map(key => {
			const values = startup[mode].map(item => item[key]).sort((a, b) => a - b);
			return [key, +values[Math.floor(values.length / 2)].toFixed(2)];
		})),
		retainedPages: interactions[mode].retainedPages,
	}));
	console.table(medians);
	for (const mode of modes) { console.log(mode); console.table(interactions[mode].rows); }
	console.log('PACKAGING', JSON.stringify({ chromium: browser.version(), cpu: cpus()[0].model, frames, medians, startup, interactions }));
} finally {
	await browser.close();
	server.closeAllConnections();
	server.close();
}
