import { previousFunctions } from './previous.mjs';
// Count catalog calls in an untimed replay. The timed workers stay uninstrumented.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { formula, migrationFamilies, patternFamilies, previousSheetImports, scalarFamilies } from './fixtures.mjs';

const baseline = process.argv.find(arg => arg.startsWith('--baseline='))?.slice('--baseline='.length);
const count = process.argv.includes('--smoke') ? 4097 : 100_000;
const common = resolve(import.meta.dirname, '../../../src/ash/sessions/contrib/sheets/common');
async function runtime(prior) {
	const bundle = await build({
		stdin: {
			contents: "export * from './sheetFunctionRuntime.ts'; export * from './sheetPacket.ts';",
			resolveDir: common,
		},
		nodePaths: prior ? [resolve(prior, 'node_modules')] : [],
		plugins: prior ? [{
			name: 'previous-codec',
			setup(build) {
				if (existsSync(resolve(prior, 'sheetFunctionRuntime.ts'))) previousFunctions(build, prior);
				build.onResolve({ filter: /\/sheetTemplates\.js$/ }, () => ({ path: resolve(prior, 'sheetTemplates.ts') }));
				build.onLoad({ filter: /sheetPacket\.ts$/ }, async () => ({
					contents: previousSheetImports(await readFile(resolve(prior, 'sheetPacket.ts'), 'utf8')), loader: 'ts',
				}));
			},
		}] : [],
		bundle: true, platform: 'node', format: 'esm', write: false,
		tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
	});
	return import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
}

const currentRuntime = await runtime();
const oldRuntime = baseline && await runtime(baseline);

async function load(folder) {
	const url = pathToFileURL(resolve(folder, 'ash_sheet_calc.js'));
	const bindings = await import(url.href);
	const module = await WebAssembly.compile(await readFile(new URL('ash_sheet_calc_bg.wasm', url)));
	if (folder !== baseline) assert.ok(!WebAssembly.Module.imports(module).some(entry => entry.name.startsWith('__wbg_invoke_')));
	bindings.initSync({ module });
	return bindings.Worksheet;
}

function replay(Core, rows, { calculateFunction, canCalculate, calculationSignatures, readSheetDelta, SheetPackets }) {
	const packets = new SheetPackets();
	let accepts = 0, invoke = 0;
	const sheet = !calculateFunction ? new Core(calculationSignatures()) : new Core({
		accepts(name, arity) {
			accepts++;
			return canCalculate(name, arity) ? 1 : canCalculate(name) ? 0 : -1;
		},
		invoke(name, args) {
			invoke++;
			return calculateFunction(name, args);
		},
	}, calculationSignatures());
	function apply(update) {
		accepts = invoke = 0;
		sheet.begin(new Uint8Array(packets.encode(update)));
		while (!sheet.step(256)) { /* Run to completion. */ }
		let outputs = 0;
		readSheetDelta(sheet.finish().buffer, (_, value) => {
			assert.ok(Number.isFinite(value));
			outputs++;
		});
		assert.equal(outputs, count);
		return { accepts, invoke, outputs };
	}
	try {
		const cold = apply({ kind: 'open', rows, text: [] });
		const inputs = apply({ kind: 'block', top: 0, left: 0, columns: 1, values: rows.map((_, i) => String(i + 1 + count)) });
		return { cold, inputs };
	} finally {
		sheet.free();
	}
}

const current = await load('.build/sheet-calc/web');
const previous = baseline && await load(baseline);
const results = [];
const families = process.argv.includes('--patterns') ? patternFamilies : process.argv.includes('--migration') ? migrationFamilies : process.argv.includes('--scalars') ? scalarFamilies : ['linear', 'mixed', 'logic', 'lookup', 'criteria'];
for (const family of families) {
	const rows = Array.from({ length: count }, (_, i) => [String(i + 1), formula(family, i, 2)]);
	const before = previous && replay(previous, rows, oldRuntime);
	const wasm = replay(current, rows, currentRuntime);
	for (const phase of [wasm.cold, wasm.inputs]) assert.equal(phase.accepts + phase.invoke, 0, family);
	results.push({ family, count, before, wasm });
}
console.log(JSON.stringify(results, null, 2));
