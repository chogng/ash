// Run from the workspace root. Everything except the normal WASM build stays in memory.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

execFileSync(process.execPath, ['build/python.ts', '-B', '-c',
	'from build.browser_wasm import CANVAS, prepare; prepare(CANVAS)'], { stdio: 'inherit' });
const wasm = readFileSync('.build/canvas/web/ash_canvas_bg.wasm');
const bundle = await build({
	entryPoints: ['test/benchmarks/canvas/page.mjs'],
	bundle: true, format: 'esm', platform: 'browser', write: false,
});
const historical = process.argv.includes('--baseline') ? await import('./baseline.mjs') : undefined;
const baseline = await historical?.bundleBaseline();
const browser = await chromium.launch();
try {
	const page = await browser.newPage();
	const assets = new Map([
		['/', ['text/html', '<!doctype html><title>Canvas comparison</title>']],
		['/page.js', ['text/javascript', bundle.outputFiles[0].text]],
		['/ash_canvas_bg.wasm', ['application/wasm', wasm]],
	]);
	if (baseline) assets.set('/baseline.js', ['text/javascript', baseline]);
	await page.route('**/*', route => {
		const asset = assets.get(new URL(route.request().url()).pathname);
		return asset ? route.fulfill({ contentType: asset[0], body: asset[1], headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } }) : route.abort();
	});
	await page.goto('http://localhost/');
	const smoke = process.argv.includes('--smoke');
	const saved = process.argv.includes('--saved');
	console.log({ cpu: cpus()[0].model, chromium: browser.version(), wasmBytes: wasm.length, baseline: historical?.baseline });
	for (const features of saved || process.argv.includes('--features') ? [true] : [false, true]) {
		const sizes = features ? [100, 500] : [1000, 10000];
		for (const size of smoke ? [features ? 10 : 100] : sizes) {
			const rows = await page.evaluate(async ({ size, rounds, historical, features, saved }) => {
				const { compare } = await import('/page.js');
				return compare(size, rounds, historical ? await import('/baseline.js') : undefined, features, saved);
			}, { size, rounds: smoke ? 1 : 9, historical: !!baseline, features, saved });
			console.table(rows);
			if (!features) console.log(await page.evaluate(async size => (await import('/page.js')).compareScene(size), size));
		}
	}
} finally {
	await browser.close();
}
