import { previousFunctions } from './previous.mjs';
// Run from the repository root with node test/benchmarks/sheet-worker/run.mjs.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { migrationFamilies, patternFamilies, previousSheetImports, scalarFamilies } from './fixtures.mjs';

const smoke = process.argv.includes('--smoke');
const rounds = smoke ? 1 : 5;
const patterns = process.argv.includes('--patterns');
const sizes = smoke ? [4097] : patterns ? [10_000] : [10_000, 50_000, 100_000];
const baseline = process.argv.find(arg => arg.startsWith('--baseline='))?.slice('--baseline='.length);
const paired = process.argv.includes('--paired');
if (paired && !baseline) throw new Error('--paired requires --baseline');
const ranges = process.argv.includes('--ranges');
const migration = process.argv.includes('--migration');
const scalars = patterns || migration || process.argv.includes('--scalars');
const tsv = process.argv.includes('--tsv');
if (tsv && baseline) {
	for (const file of ['sheetFill', 'sheetCells', 'sheetFormula', 'workbookModel', 'delimitedText', 'sheetWorkerClient']) {
		if (!existsSync(join(baseline, file + '.ts'))) throw new Error('Missing TSV baseline module ' + file);
	}
}
const templates = tsv || process.argv.includes('--templates');
const packing = templates || process.argv.includes('--packing');
const evaluation = packing || process.argv.includes('--evaluation');
const rewrite = evaluation || process.argv.includes('--rewrite');
if (rewrite && ranges) throw new Error('Choose either --rewrite or --ranges');
const transport = rewrite || process.argv.includes('--transport');
if (scalars && (ranges || transport)) throw new Error('Run --scalars separately from range and transport benchmarks');
const families = ranges
	? ['XLOOKUP', 'XLOOKUP sorted', 'VLOOKUP', 'SUMIF', 'COUNTIFS', 'SUMIFS', 'COUNTIF', 'COUNTIF unsorted']
	: patterns ? patternFamilies : migration ? migrationFamilies : scalars ? scalarFamilies
		: tsv ? ['linear', 'mixed', 'trig', 'varied']
			: templates ? ['linear', 'mixed', 'trig']
				: evaluation ? ['linear', 'mixed', 'shifted', 'varied', 'trig', 'logic', 'mixedVaried']
					: rewrite ? ['linear', 'mixed', 'shifted', 'varied']
						: transport ? ['linear', 'fanout'] : baseline ? ['linear', 'mixed', 'logic', 'lookup', 'criteria'] : ['linear', 'trig', 'mixed', 'fanout'];
// Compare release modules for large ranges. The smoke run also checks structured-clone transport.
const engines = [];
if (!paired && !transport && (!ranges || (smoke && !baseline))) engines.push('js');
if (baseline) engines.push('before');
engines.push('wasm');
const dir = import.meta.dirname;

function compile() {
	execFileSync('node', ['build/python.ts', '-B', '-c',
		'from build.browser_wasm import SHEET_CALC, prepare; prepare(SHEET_CALC)'], { stdio: ['ignore', 2, 2] });
	return readFileSync('.build/sheet-calc/web/ash_sheet_calc_bg.wasm');
}

async function bundle(entry, footer = '', previous = false) {
	const oldMain = previous && join(baseline, 'sheetCalculationWorkerMain.ts');
	const rpc = !previous || oldMain && existsSync(oldMain) && readFileSync(oldMain, 'utf8').includes('WebWorkerServer');
	const output = await build({
		nodePaths: previous ? [resolve(baseline, 'node_modules')] : [],
		plugins: [{
			name: 'sheet-benchmark',
			setup(build) {
				if (previous) build.onResolve({ filter: /\/sheetTemplates\.js$/ }, () => ({ path: resolve(baseline, 'sheetTemplates.ts') }));
				if (previous && existsSync(join(baseline, 'sheetFunctionRuntime.ts'))) previousFunctions(build, baseline);
				build.onLoad({ filter: /[/\\](sheet(WasmWorker|WorkerClient|CalculationWorkerMain|Packet|Formula|Formats|Runtime|Templates|Cells|Fill)|workbookModel|delimitedText)\.ts$/ }, ({ path, suffix }) => {
					if (suffix) return;
					const old = previous && join(baseline, basename(path));
					const file = old && existsSync(old) ? old : path;
					let contents = readFileSync(file, 'utf8');
					if (file === old) {
						contents = previousSheetImports(contents);
						if (path.endsWith('sheetFill.ts') && contents.includes("from './sheetTemplates.js'")) {
							contents += "\nexport * from './sheetTemplates.js';\nexport { isVolatile } from './sheetFormula.js';";
						}
						if (path.endsWith('sheetCells.ts') && !contents.includes('function cellKey(')) {
							// Keep the snapshot's paste code. Supply only the missing coordinate exports.
							contents += "\nexport * from './sheetCells.ts?current';";
						}
					}
					if (previous && path.endsWith('sheetWorkerClient.ts')) {
						// The renderer precompiles the module before delivering it.
						// Its URL must refer to the old bytes too.
						contents = contents.replace('../../../../../../.build/sheet-calc/web/ash_sheet_calc_bg.wasm', '/before/ash_sheet_calc_bg.wasm');
					}
					if (packing && !tsv && (contents.includes('function detectTemplates(') || (path.endsWith('sheetPacket.ts') && contents.includes('function packedColumns(')))) {
						// Measure the same formula-only loop in both codecs. Older versions
						// also convert integers before returning from packedColumns.
						contents = contents.replace('let shared = false;', 'const verifyStart = performance.now(); let shared = false;')
							.replace(/shared = true;\s*}/, '$& globalThis.verifyMs = performance.now() - verifyStart;');
						if (!contents.includes('const verifyStart =') || !contents.includes('globalThis.verifyMs')) throw new Error('Missing template verification hook');
					}
					if (rewrite) {
						contents = contents.replace('const packet = this.packets.encode(update);',
							(packing ? 'globalThis.verifyMs = 0; ' : '') + 'const startEncoding = performance.now(); const packet = this.packets.encode(update); globalThis.encodingMs = performance.now() - startEncoding;')
							.replace('sheet.begin(new Uint8Array(packet));',
								'const startBatch = performance.now(); sheet.begin(new Uint8Array(packet)); const stepStart = performance.now(); globalThis.beginMs = stepStart - startBatch;')
							.replace('return sheet.finish()', 'globalThis.stepMs = performance.now() - stepStart; return sheet.finish()');
					}
					return { contents, loader: 'ts' };
				});
				if (previous) build.onLoad({ filter: /ash_sheet_calc\.js$/ }, () => ({
					contents: readFileSync(join(baseline, 'ash_sheet_calc.js'), 'utf8'), loader: 'js',
				}));
			},
		}],
		entryPoints: [entry], bundle: true, platform: 'browser', format: 'esm', target: 'es2023',
		minify: true, write: false, footer: { js: footer }, loader: { '.css': 'empty' },
		banner: transport && entry.endsWith('wasmWorker.mjs') ? { js: readFileSync(join(dir, 'timing.js'), 'utf8') } : {},
		define: {
			__ASH_WEB_APP_SERVER__: 'false', __PREVIOUS__: String(previous), __TSV__: String(tsv), __TEMPLATES__: String(templates), __RPC_WORKER__: String(!!rpc),
			__TRIAL__: JSON.stringify(previous ? 'runPreviousTrial' : 'runSheetTrial'),
		}, tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
	});
	return output.outputFiles[0].contents;
}

const assets = new Map([
	['/', ['text/html', Buffer.from('<script type="module" src="/page.js"></script>' + (baseline ? '<script type="module" src="/before/page.js"></script>' : ''))]],
	['/ash_sheet_calc_bg.wasm', ['application/wasm', compile()]],
	['/page.js', ['text/javascript', await bundle(join(dir, 'page.mjs'))]],
	['/js.js', ['text/javascript', await bundle(join(dir, 'jsWorker.mjs'),
		'self.postMessage({ ready: performance.timeOrigin + performance.now() });')]],
	['/wasm.js', ['text/javascript', await bundle(join(dir, 'wasmWorker.mjs'))]],
]);
if (baseline) {
	assets.set('/before/page.js', ['text/javascript', await bundle(join(dir, 'page.mjs'), '', true)]);
	assets.set('/before/worker.js', ['text/javascript', await bundle(join(dir, 'wasmWorker.mjs'), '', true)]);
	assets.set('/before/ash_sheet_calc_bg.wasm', ['application/wasm', readFileSync(join(baseline, 'ash_sheet_calc_bg.wasm'))]);
}
assets.set('/.build/sheet-calc/web/ash_sheet_calc_bg.wasm', assets.get('/ash_sheet_calc_bg.wasm'));
const wasmRequests = new Map();
const server = createServer((req, res) => {
	if (req.url.endsWith('.wasm')) wasmRequests.set(req.url, (wasmRequests.get(req.url) ?? 0) + 1);
	const asset = assets.get(req.url.split('?')[0]);
	if (!asset) return res.writeHead(404).end();
	res.writeHead(200, {
		'Content-Type': asset[0], 'Cache-Control': 'no-store',
		'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
	});
	res.end(asset[1]);
});

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function summarize(trials) {
	const groups = new Map();
	for (const { engine, count, family, samples } of trials) {
		for (const sample of samples) {
			const { action } = sample;
			const key = [count, family, action].join('/');
			if (!groups.has(key)) groups.set(key, { count, family, action, js: [], before: [], wasm: [] });
			groups.get(key)[engine].push(sample);
		}
	}
	return [...groups.values()].map(({ count, family, action, js, before, wasm }) => {
		const stats = samples => {
			const fields = action === 'cold' ? ['total', 'main', 'ready'] : ['total', 'main'];
			if (transport) fields.push('submit', 'worker', 'transit', 'publish');
			if (rewrite) fields.push('scan', 'encode', 'begin', 'step', 'evaluate');
			if (packing && !tsv) fields.push('verify', 'write');
			if (templates) fields.push('prepare', tsv ? 'ingest' : 'validate');
			if (fields.some(k => samples.some(s => !Number.isFinite(s[k])))) throw new Error('Missing timing field');
			return Object.fromEntries(fields.map(k => [k, +median(samples.map(s => s[k])).toFixed(4)]));
		};
		const sets = engines.map(engine => ({ js, before, wasm })[engine]);
		if (sets.some(group => group.length !== wasm.length || group.some(s => s.bytes !== group[0].bytes))) throw new Error('Mismatched trials');
		if (baseline && before.some((s, i) => s.bytes !== wasm[i].bytes)) throw new Error('Different reply sizes');
		if (packing && (!templates || tsv) && baseline && before.some((s, i) => s.requestBytes !== wasm[i].requestBytes)) throw new Error('Different input sizes');
		return {
			count, family, action, n: wasm.length,
			wasmRequestBytes: median(wasm.map(s => s.requestBytes)), wasmBytes: wasm[0].bytes,
			...(js.length > 0 && { jsBytes: js[0].bytes, js: stats(js) }),
			...(baseline && { before: stats(before), beforeRequestBytes: median(before.map(s => s.requestBytes)) }), wasm: stats(wasm),
		};
	});
}

let browser;
try {
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	browser = await chromium.launch({ headless: true });
	const page = await browser.newPage();
	page.on('pageerror', e => console.error(e));
	await page.goto('http://127.0.0.1:' + server.address().port);
	await page.waitForFunction(paired => window.crossOriginIsolated && !!window.runSheetTrial && (!paired || !!window.runPreviousTrial), !!baseline);
	const trials = [];
	for (let round = 0; round < rounds; round++) {
		for (const count of sizes) {
			for (const family of families) {
				const start = (round + sizes.indexOf(count) + families.indexOf(family)) % engines.length;
				for (const engine of [...engines.slice(start), ...engines.slice(0, start)]) {
					const trial = { count, family, engine, round, smoke, ranges, transport, rewrite, packing };
					const samples = await page.evaluate(params => (params.engine === 'before' ? window.runPreviousTrial : window.runSheetTrial)(params), trial);
					trials.push({ ...trial, samples });
				}
			}
		}
		console.error('Verified round ' + (round + 1) + '/' + rounds);
	}
	if ((patterns || migration) && paired && (wasmRequests.get('/ash_sheet_calc_bg.wasm') !== 1 || wasmRequests.has('/.build/sheet-calc/web/ash_sheet_calc_bg.wasm'))) {
		throw new Error('Expected a single shared Wasm fetch, observed ' + JSON.stringify([...wasmRequests]));
	}
	const summary = summarize(trials);
	const report = {
		options: { transport, ranges, scalars, patterns, migration, rewrite, evaluation, packing, templates, tsv, rounds, engines },
		startedWith: {
			cpu: cpus()[0].model, platform: process.platform, arch: process.arch, node: process.version,
			rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim(), chromium: browser.version(),
			wasmRequests: Object.fromEntries(wasmRequests),
			bytes: Object.fromEntries([...assets].map(([path, [, bytes]]) => [path, bytes.length])),
			gzipBytes: Object.fromEntries([...assets].map(([path, [, bytes]]) => [path, gzipSync(bytes, { level: 9 }).length]))
		},
		summary, trials,
	};
	if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
	else {
		console.log(report.startedWith);
		console.table(summary.map(({ count, family, action, n, js, before, wasm }) => ({
			count, family, action, n, ...(js && { Structured: js.total }), ...(before && { Before: before.total }), Wasm: wasm.total, ...(js && { 'Structured main': js.main }), 'Wasm main': wasm.main,
			...(js && { 'Structured ready': js.ready }), 'Wasm ready': wasm.ready,
		})));
	}
} finally {
	await browser?.close();
	server.close();
}
