// Measure uncached binding import and initialization separately from opening a document.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';

execFileSync(process.execPath, ['build/python.ts', '-B', '-c',
	'from build.browser_wasm import CANVAS, prepare; prepare(CANVAS)'], { stdio: 'inherit' });

const directory = '.build/canvas/web/';
const assets = new Map([
	['/', ['text/html', Buffer.from('<!doctype html><title>Canvas startup</title>')]],
	['/ash_canvas.js', ['text/javascript', readFileSync(directory + 'ash_canvas.js')]],
	['/ash_canvas_bg.wasm.gz.bin', ['application/octet-stream', readFileSync(directory + 'ash_canvas_bg.wasm.gz.bin')]],
	['/ash_canvas_bg.wasm', ['application/wasm', readFileSync(directory + 'ash_canvas_bg.wasm')]],
]);
const server = createServer((request, response) => {
	const asset = assets.get(request.url);
	if (!asset) {
		response.writeHead(404).end();
		return;
	}
	const [type, body] = asset;
	response.writeHead(200, {
		'Cache-Control': 'no-store', 'Content-Type': type, 'Content-Length': body.length,
		'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
	});
	response.end(body);
});

const browser = await chromium.launch();
try {
	await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
	const samples = { packaged: [], raw: [] };
	const rounds = process.argv.includes('--smoke') ? 1 : 15;
	for (let i = 0; i < rounds; i++) {
		for (const mode of i % 2 ? ['raw', 'packaged'] : ['packaged', 'raw']) {
			const page = await browser.newPage();
			try {
				await page.goto('http://127.0.0.1:' + server.address().port + '/');
				const elapsed = await page.evaluate(async raw => {
					const start = performance.now();
					const module = await import('/ash_canvas.js');
					const exports = await module.default(raw ? { module_or_path: '/ash_canvas_bg.wasm' } : undefined);
					if (!(exports.memory instanceof WebAssembly.Memory)) throw new Error('Canvas module did not initialize');
					return performance.now() - start;
				}, mode === 'raw');
				samples[mode].push(elapsed);
			} finally {
				await page.close();
			}
		}
	}
	console.log({ chromium: browser.version(), rounds, glueBytes: assets.get('/ash_canvas.js')[1].length });
	console.table(Object.entries(samples).map(([mode, times]) => {
		times.sort((a, b) => a - b);
		const percentile = p => times[Math.ceil(times.length * p) - 1].toFixed(3);
		const bytes = assets.get('/ash_canvas_bg.wasm' + (mode === 'raw' ? '' : '.gz.bin'))[1].length;
		return { mode, bytes, p50Ms: percentile(.5), p90Ms: percentile(.9) };
	}));
} finally {
	server.close();
	await browser.close();
}
