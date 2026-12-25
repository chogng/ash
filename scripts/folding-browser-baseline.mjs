// Compare the public standalone editors in identical isolated Chromium pages.
// All assets are built in memory. Neither checkout needs a running server.
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import assert from 'node:assert/strict';

async function measure(browser, root, lineCount) {
	const result = await build({
		entryPoints: [root + '/editor/editor.main.ts', root + '/editor/common/services/editorWebWorkerMain.ts'], outdir: 'virtual', write: false,
		bundle: true, format: 'esm', external: ['*.ttf'],
		loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
		tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
		plugins: [{
			name: 'inline-styles',
			setup(build) {
				build.onLoad({ filter: /\.css$/ }, args => args.suffix === '?inline' ? { contents: readFileSync(args.path, 'utf8'), loader: 'text' } : undefined);
				if (root === 'src/ash') {
					build.onLoad({ filter: /editor\.main\.ts$/ }, args => ({
						contents: readFileSync(args.path, 'utf8') + "\nexport { foldingKernel } from './contrib/folding/browser/foldingIndex.js';",
						loader: 'ts',
					}));
				}
			},
		}],
	});
	const assets = new Map(result.outputFiles.map(file => [basename(file.path), file.contents]));
	const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	let loaded = false;
	await page.route('**/*', route => {
		const name = basename(new URL(route.request().url()).pathname);
		if (name === 'index.html') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="editor.main.css"><div style="width:1080px;height:720px"></div>' });
		if (name === 'ash_folding_bg.wasm') {
			loaded = true;
			return route.fulfill({ contentType: 'application/wasm', path: '.build/folding/web/' + name });
		}
		const data = assets.get(name.replace(/\.ts$/, '.js'));
		return data ? route.fulfill({ contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript', body: Buffer.from(data) }) : route.abort();
	});
	try {
		await page.goto('http://localhost/index.html');
		const metrics = await page.evaluate(async lineCount => {
			const api = await import('/editor.main.js');
			const host = document.querySelector('div');
			const value = Array.from({ length: lineCount }, (_, i) => i % 25 ? '  body' : 'head').join('\n');
			const editor = api.editor.create(host, {
				value, language: 'plaintext', foldingStrategy: 'indentation', folding: true,
				minimap: { enabled: false }, lineHeight: 20, showFoldingControls: 'always', smoothScrolling: false,
			});
			const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
			const until = async predicate => {
				const start = performance.now();
				while (!predicate()) {
					if (performance.now() - start > 5000) throw Error('Fold state did not settle: ' + JSON.stringify(editor.getVisibleRanges()));
					await frame();
				}
			};
			try {
				await until(() => host.querySelector('[class*="folding-expanded"]'));
				if (api.foldingKernel) await until(() => api.foldingKernel());
				// Rebuild after initial module loading so cold startup is excluded.
				editor.updateOptions({ foldingMaximumRegions: 5001 });
				const times = { fold: [], unfold: [], foldState: [], unfoldState: [] };
				for (let i = 0; i < 21; i++) {
					for (const key of ['fold', 'unfold']) {
						const start = performance.now();
						await editor.getAction('editor.' + key + 'All').run();
						await until(() => editor.getVisibleRanges().some(range => range.startLineNumber <= 2 && range.endLineNumber >= 2) === (key === 'unfold'));
						if (i >= 4) times[key + 'State'].push(performance.now() - start);
						await frame();
						if (i >= 4) times[key].push(performance.now() - start);
						const lastHeader = lineCount - 24;
						const expected = (key === 'fold' ? lineCount / 25 - 1 : lastHeader - 1) * 20;
						if (editor.getTopForLineNumber(lastHeader) !== expected) throw Error('Incorrect last header position');
					}
				}
				if (editor.getModel().getValue() !== value) throw Error('Folding changed the document');
				return Object.fromEntries(Object.entries(times).map(([key, samples]) => [key, Number(samples.sort((a, b) => a - b)[8].toFixed(2))]));
			} finally {
				editor.dispose();
			}
		}, lineCount);
		assert.deepEqual(errors, []);
		if (root === 'src/ash') assert.ok(loaded, 'Wasm was not requested');
		console.log(root, lineCount, metrics);
	} finally {
		await page.close();
	}
}
const browser = await chromium.launch();
try {
	for (const lineCount of [100, 1000, 10000, 100000]) {
		for (const root of ['../vscode/src/vs', 'src/ash']) await measure(browser, root, lineCount);
	}
} finally {
	await browser.close();
}
