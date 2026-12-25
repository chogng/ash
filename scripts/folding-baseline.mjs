// Run after pnpm test:editor:unit. Read the adjacent VS Code checkout without
// modifying it, installing its dependencies or copying its fixtures into Ash.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import * as wasm from '../.build/folding/web/ash_folding.js';
import { DisposableStore } from '../.build/desktop/test/src/ash/base/common/lifecycle.js';
import { CancellationToken } from '../.build/desktop/test/src/ash/base/common/cancellation.js';
import { EditorFoldingModel } from '../.build/desktop/test/src/ash/editor/contrib/folding/browser/foldingModel.js';
import { IndentIndex } from '../.build/desktop/test/src/ash/editor/contrib/folding/browser/foldingIndex.js';
import { computeEditorIndentFoldingRanges } from '../.build/desktop/test/src/ash/editor/contrib/folding/browser/indentRangeProvider.js';
import { TextModel } from '../.build/desktop/test/src/ash/editor/common/model/textModel.js';
import { Range } from '../.build/desktop/test/src/ash/editor/common/core/range.js';

const upstream = new URL('../../vscode/src/vs/editor/contrib/folding/', import.meta.url);
const { memory } = wasm.initSync({ module: readFileSync(new URL('../.build/folding/web/ash_folding_bg.wasm', import.meta.url)) });
let cases = 0;
const pending = [];
function load(file, dependencies = {}) {
	const source = readFileSync(new URL(file + '.ts', upstream), 'utf8');
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
	});
	const exports = {};
	const resolve = name => {
		const key = name.split('/').at(-1);
		assert.ok(Object.hasOwn(dependencies, key), 'Unhandled dependency ' + name);
		return dependencies[key];
	};
	const invoke = compileFunction(outputText, ['exports', 'require', 'suite', 'test'], { filename: file });
	invoke(exports, resolve, (_, run) => run(), (_, run) => pending.push(run()));
	return exports;
}
const utils = load('../../common/model/utils', { 'charCode.js': load('../../../base/common/charCode') });
const { computeRanges } = load('browser/indentRangeProvider', {
	'utils.js': utils, 'foldingRanges.js': load('browser/foldingRanges'),
});

function reference(regions) {
	return Array.from({ length: regions.length }, (_, i) => [regions.getStartLineNumber(i) - 1, regions.getEndLineNumber(i) - 1]);
}

function coordinates(ranges) {
	return ranges.map(r => [r.startLineIndex, r.endLineIndex]).sort((a, b) => a[0] - b[0]);
}

function compare(model, offSide, markers, reporter) {
	const actual = computeRanges(model, offSide, markers, reporter);
	const options = { offSide, markers, limit: reporter?.limit ?? 5000 };
	const index = new IndentIndex(wasm, options, options.limit);
	try {
		assert.deepEqual(coordinates(index.compute(model)), reference(actual));
		assert.deepEqual(coordinates(computeEditorIndentFoldingRanges(model, options)), reference(actual));
		cases++;
		return actual;
	} finally {
		index.dispose();
	}
}

for (const file of ['indentRangeProvider', 'indentFold']) {
	load('test/browser/' + file + '.test', {
		assert, 'utils.js': { ensureNoDisposablesAreLeakedInTestSuite() {} },
		'indentRangeProvider.js': { computeRanges: compare },
		'testTextModel.js': { createTextModel: value => new TextModel(value, { tabSize: 4 }) },
	});
}
console.log('Matched VS Code indentation inputs including limits:', cases);

const folding = load('browser/foldingRanges');
const syntax = load('browser/syntaxRangeProvider', {
	'lifecycle.js': { DisposableStore }, 'foldingRanges.js': folding,
	'errors.js': { onUnexpectedExternalError: error => { throw error; } },
});
let syntaxCases = 0;
class ComparedProvider extends syntax.SyntaxRangeProvider {
	constructor(model, providers, change, reporter, fallback) {
		super(model, providers, change, reporter, fallback);
		this.inputs = { model, providers, reporter };
	}
	async compute(token) {
		const result = await super.compute(token);
		const { model, providers, reporter } = this.inputs;
		const ranges = await Promise.all(providers.map(provider => provider.provideFoldingRanges(model, {}, token)));
		const pairs = ranges.flat().flatMap(r => [r.start - 1, r.end - 1]);
		const output = wasm.merge_ranges(Uint32Array.from(pairs), model.lineCount, reporter.limit);
		assert.deepEqual([...output.slice(1)], reference(result).flat());
		syntaxCases++;
		return result;
	}
}
load('test/browser/syntaxFold.test', {
	assert, 'utils.js': { ensureNoDisposablesAreLeakedInTestSuite() {} },
	'cancellation.js': { CancellationToken }, 'syntaxRangeProvider.js': { SyntaxRangeProvider: ComparedProvider },
	'testTextModel.js': { createTextModel: value => new TextModel(value) },
});
await Promise.all(pending);
console.log('Matched VS Code syntax limits:', syntaxCases);

// Compare observable state after a manual conflict, a missing provider and restoration.
const document = new TextModel(Array.from({ length: 12 }, (_, i) => String(i)).join('\n'));
const state = new EditorFoldingModel(document);
try {
	const previous = [{ startLineNumber: 2, endLineNumber: 5, isCollapsed: true, source: folding.FoldSource.userDefined },
		{ startLineNumber: 7, endLineNumber: 9, isCollapsed: true, source: folding.FoldSource.provider }];
	const incoming = [{ startLineNumber: 1, endLineNumber: 4 }, { startLineNumber: 10, endLineNumber: 12 }];
	const expected = folding.FoldingRegions.sanitizeAndMerge(incoming.map(r => ({ ...r, isCollapsed: false, source: folding.FoldSource.provider })), previous, 12);
	state.setRanges([{ startLineIndex: 6, endLineIndex: 8, collapsed: true }]);
	state.addManualRange(1, 4);
	const next = incoming.map(r => ({ startLineIndex: r.startLineNumber - 1, endLineIndex: r.endLineNumber - 1 }));
	state.setProviderRanges(next);
	const check = () => assert.deepEqual(state.regions.map(r => [r.startLineIndex + 1, r.endLineIndex + 1, r.collapsed, r.source]),
		expected.map(r => [r.startLineNumber, r.endLineNumber, r.isCollapsed, ['provider', 'manual', 'recovered'][r.source]]));
	check();
	const saved = state.getMemento();
	state.setRanges([]);
	state.applyMemento(saved);
	state.setProviderRanges(next);
	check();
	console.log('Matched manual conflict and restored folded state');
} finally {
	state.dispose();
	document.dispose();
}

function median(action) {
	const samples = [];
	for (let i = 0; i < 41; i++) {
		const start = performance.now();
		action(i);
		if (i >= 10) samples.push(performance.now() - start);
	}
	return Number(samples.sort((a, b) => a - b)[15].toFixed(4));
}

for (const [name, lines] of [
	['10k', Array.from({ length: 10000 }, (_, i) => i % 25 ? '  body' : 'head')],
	['100k', Array.from({ length: 100000 }, (_, i) => i % 25 ? '  body' : 'head')],
	['regions', Array.from({ length: 100000 }, (_, i) => i % 50 === 0 ? '#region' : i % 50 === 49 ? '#endregion' : i % 50 === 1 ? 'head' : '  body')],
	['nested', Array.from({ length: 1000 }, (_, i) => ' '.repeat(i) + 'body')],
]) {
	const model = new TextModel(lines.join('\n'));
	const markers = name === 'regions' ? { start: /^#region/, end: /^#endregion/ } : undefined;
	const fresh = () => new IndentIndex(wasm, { markers }, 5000);
	const index = fresh();
	const listener = model.onDidChangeContent(event => index.change(event, model.lineCount));
	try {
		assert.deepEqual(coordinates(index.compute(model)), reference(computeRanges(model, false, markers)));
		const vs = median(() => computeRanges(model, false, markers));
		const fallback = median(() => computeEditorIndentFoldingRanges(model, { markers }));
		const build = median(() => {
			const other = fresh();
			try { other.compute(model); } finally { other.dispose(); }
		});
		const row = Math.floor(model.lineCount / 2) + (markers ? 3 : 2);
		const samples = [];
		for (let i = 0; i < 41; i++) {
			model.applyEdits([{ range: new Range(row, 1, row, i % 2 ? 2 : 1), text: i % 2 ? '' : ' ' }]);
			const start = performance.now();
			const ranges = index.compute(model);
			if (i >= 10) samples.push(performance.now() - start);
			assert.deepEqual(coordinates(ranges), reference(computeRanges(model, false, markers)));
		}
		const update = Number(samples.sort((a, b) => a - b)[15].toFixed(4));
		console.log(name, { vs, fallback, build, update, wasmHeapBytes: memory.buffer.byteLength });
	} finally {
		listener.dispose();
		index.dispose();
		model.dispose();
	}
}

// Observe linear-memory capacity separately from JS heap use. Free every
// instance, then verify repeated edits and reopen cycles reuse warmed pages.
const facts = new Uint32Array(100000);
for (let i = 0; i < facts.length; i++) facts[i] = i % 25 ? 2 : 0;
function cycle() {
	const index = new wasm.FoldingIndex(5000, false);
	try {
		assert.equal(index.replace(0, 0, facts).length, 8003);
		for (let i = 0; i < 100; i++) {
			const patch = index.replace(50001, 1, Uint32Array.of(i % 2 ? 2 : 1));
			assert.ok(patch.length >= 3 && patch.length <= 7);
		}
		assert.equal(index.count(), 4000);
	} finally {
		index.free();
	}
}
for (let i = 0; i < 5; i++) cycle();
const warmed = memory.buffer.byteLength;
for (let i = 0; i < 50; i++) cycle();
console.log('Wasm capacity after warmup and after 50 reopen cycles:', warmed, memory.buffer.byteLength);
assert.equal(memory.buffer.byteLength, warmed);
