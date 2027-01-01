// Run from the workspace root. Package fixtures use temporary Chromium profile storage.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const still = process.argv.includes('--still');
const live = still || process.argv.includes('--live');
execFileSync(process.execPath, ['build/python.ts', '-B', '-c',
	'from build.browser_wasm import CANVAS, CANVAS_GEOMETRY, CANVAS_RENDER, prepare; prepare(CANVAS); prepare(CANVAS_GEOMETRY)' + (live ? '; prepare(CANVAS_RENDER)' : '')], { stdio: 'inherit' });
const wasm = readFileSync('.build/canvas/web/ash_canvas_bg.wasm');
const coreAsset = readFileSync('.build/canvas/web/ash_canvas_bg.wasm.gz.bin');
const geometryAsset = readFileSync('.build/canvas-geometry/web/ash_canvas_geometry_bg.wasm.gz.bin');
const packages = process.argv.includes('--package');
const bindings = process.argv.includes('--bindings');
const prefetch = process.argv.includes('--prefetch');
const ranges = prefetch || process.argv.includes('--ranges');
const complex = ranges || bindings || process.argv.includes('--complex');
const restart = process.argv.includes('--restart');
const board = restart || complex || packages || process.argv.includes('--board');
const hasBoard = existsSync('src/ash/sessions/contrib/canvas/browser/rendering/live/canvasBoard.ts');
const pipeline = process.argv.includes('--pipeline');
const bundle = await build({
	plugins: restart ? [(await import('./restart.mjs')).cacheControl()] : [],
	define: {
		RESTART_CONTROL: String(restart),
		HAS_BOARD: String(hasBoard),
		HAS_PACKAGE: String(existsSync('src/ash/sessions/contrib/canvas/common/storage/canvasPackage.ts')),
		HAS_CACHE: String(existsSync('src/ash/sessions/contrib/canvas/browser/storage/canvasDocumentCache.ts')),
	},
	entryPoints: [live ? 'test/benchmarks/canvas/live.mjs' : board ? 'test/benchmarks/canvas/board.mjs' : pipeline ? 'test/benchmarks/canvas/open.mjs' : 'test/benchmarks/canvas/page.mjs'],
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
		['/ash_canvas_bg.wasm.gz.bin', ['application/octet-stream', coreAsset]],
		['/ash_canvas_geometry_bg.wasm.gz.bin', ['application/octet-stream', geometryAsset]],
	]);
	if (live) assets.set('/ash_canvas_render_bg.wasm.gz.bin', ['application/octet-stream', readFileSync('.build/canvas-render/web/ash_canvas_render_bg.wasm.gz.bin')]);
	if (packages) {
		const video = execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=3',
			'-an', '-c:v', 'libvpx', '-threads', '1', '-deadline', 'realtime', '-b:v', '3M', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-f', 'webm', 'pipe:1'], { maxBuffer: 8 * 1024 * 1024 });
		assets.set('/fixture.webm', ['video/webm', video]);
	}
	if (baseline) assets.set('/baseline.js', ['text/javascript', baseline]);
	const serve = async page => {
		await page.route('**/*', route => {
			const asset = assets.get(new URL(route.request().url()).pathname);
			return asset ? route.fulfill({ contentType: asset[0], body: asset[1], headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } }) : route.abort();
		});
		await page.goto('http://localhost/');
	};
	if (!restart) await serve(page);
	const smoke = process.argv.includes('--smoke');
	const saved = process.argv.includes('--saved');
	console.log({ cpu: cpus()[0].model, chromium: browser.version(), wasmBytes: wasm.length, packagedCore: coreAsset.length, onDemand: geometryAsset.length, baseline: historical?.baseline });
	if (restart) {
		const { measureRestarts } = await import('./restart.mjs');
		await measureRestarts(serve, smoke ? 1 : 9);
	} else if (still) {
		const result = await page.evaluate(async rounds => (await import('/page.js')).measureStill(rounds), smoke ? 1 : 7);
		console.log('WEBSTILL', JSON.stringify(result));
	} else if (live) {
		console.log(await page.evaluate(async () => (await import('/page.js')).verifyLive()));
		console.table(await page.evaluate(async rounds => (await import('/page.js')).measureLive(rounds), smoke ? 3 : 100));
	} else if (process.argv.includes('--gesture')) {
		console.table(await page.evaluate(async rounds => (await import('/page.js')).compareGesture(rounds), smoke ? 1 : 9));
	} else if (ranges) {
		const rows = await page.evaluate(async ([rounds, forecast]) => {
			const { compareComplex } = await import('/page.js');
			return [...await compareComplex(rounds, false, true, forecast), ...await compareComplex(rounds, true, true, forecast)];
		}, [smoke ? 1 : 9, prefetch]);
		console.table(rows);
		console.log(prefetch ? 'PREFETCH' : 'RANGES', JSON.stringify(rows));
	} else if (complex) {
		const rows = await page.evaluate(async ([rounds, bound]) => (await import('/page.js')).compareComplex(rounds, bound), [smoke ? 1 : 9, bindings]);
		console.table(rows);
		console.log('COMPLEX', JSON.stringify(rows));
	} else if (packages) {
		const rows = await page.evaluate(async rounds => (await import('/page.js')).comparePackages(rounds), smoke ? 1 : 9);
		console.table(rows);
		console.log('PACKAGES', JSON.stringify(rows));
	} else if (board) {
		if (hasBoard && !process.argv.includes('--timing-only')) {
			console.log(await page.evaluate(async () => (await import('/page.js')).verifyDocumentCache()));
			console.log(await page.evaluate(async () => (await import('/page.js')).verifyIncremental()));
			if (existsSync('src/ash/sessions/contrib/canvas/common/model/canvasNativeBoard.ts')) {
				console.log(await page.evaluate(async () => (await import('/page.js')).verifyBoardReuse()));
			}
			const mixed = [];
			for (const legacy of [true, false]) {
				await page.evaluate(async legacy => (await import('/page.js')).showMixed(legacy), legacy);
				mixed.push((await page.screenshot()).toString('base64'));
			}
			console.log('Mixed', await page.evaluate(async images => (await import('/page.js')).difference(images), mixed));
			if (existsSync('src/ash/sessions/contrib/canvas/common/model/canvasNativeBoard.ts')) {
				for (const shift of [0, 115]) {
					const nested = [];
					for (const legacy of [true, false]) {
						await page.evaluate(async args => (await import('/page.js')).showNested(...args), [legacy, shift]);
						nested.push((await page.screenshot()).toString('base64'));
					}
					console.log('Nested', await page.evaluate(async images => (await import('/page.js')).difference(images), nested));
				}
			}
			for (const fit of [false, true]) {
				const reference = new Map();
				for (const mode of ['svg', 'json', ...(existsSync('src/ash/sessions/contrib/canvas/common/model/canvasNativeBoard.ts') ? ['native'] : [])]) {
					const legacy = mode === 'svg';
					for (const action of ['open', 'pan', 'preview', 'commit', 'undo', 'close']) {
						const count = await page.evaluate(async args => (await import('/page.js')).showBoard(...args), [fit, legacy, action, mode === 'native']);
						if (action === 'close') continue;
						const image = (await page.screenshot()).toString('base64');
						if (legacy) reference.set(action, image);
						else {
							const stats = await page.evaluate(async images => (await import('/page.js')).difference(images), [reference.get(action), image]);
							console.log({ mode, fit, action, count, ...stats });
						}
					}
				}
			}
		}
		console.table(await page.evaluate(async rounds => (await import('/page.js')).compareBoard(rounds), smoke ? 1 : 9));
	} else if (pipeline) {
		const result = await page.evaluate(async ({ rounds, historical, fit }) => {
			const { compareOpen } = await import('/page.js');
			return compareOpen(500, rounds, historical ? await import('/baseline.js') : undefined, fit);
		}, { rounds: smoke ? 1 : 9, historical: !!baseline, fit: process.argv.includes('--fit') });
		console.log(result.cache, result.commands);
		console.table(result.rows);
	} else {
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
	}
} finally {
	await browser.close();
}
