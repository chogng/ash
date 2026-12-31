import { throwIfCancelled, CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { createTextModelFeatures } from '../../common/model/modelFeatures.js';
import { registerTextModelFeatures } from '../../common/model/textModelFeatures.js';
import { after as afterModelFeatures } from 'mocha';
import { Emitter, Event } from '../../../base/common/event.js';
import { DeferredPromise } from '../../../base/common/async.js';
import type { TreeSitterTokenizationMeasure } from '../../common/services/treeSitter/treeSitterLibraryService.js';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { before, after, test } from 'mocha';
import * as treeSitterNamespace from '@vscode/tree-sitter-wasm';
import { TextModel } from '../../common/model/textModel.js';
import { StyledTokenSource } from '../../common/tokens/languageTokenLineIndex.js';
import { Range } from '../../common/core/range.js';
import { TreeSitterTree, type TreeSitterTokenizationRuntime } from '../../common/services/treeSitter/treeSitterTree.js';

const runtime = (treeSitterNamespace as unknown as { default?: typeof treeSitterNamespace; }).default ?? treeSitterNamespace;
const grammars = new Map<string, TreeSitterTokenizationRuntime>();

before(async () => {
	await runtime.Parser.init({ locateFile: () => resolve('node_modules/@vscode/tree-sitter-wasm/wasm/tree-sitter.wasm') });
	for (const language of ['javascript', 'javascriptreact', 'typescript', 'typescriptreact', 'rust', 'python']) {
		const grammarName = language === 'javascriptreact' ? 'javascript' : language === 'typescriptreact' ? 'tsx' : language;
		const grammar = await runtime.Language.load(resolve(`node_modules/@vscode/tree-sitter-wasm/wasm/tree-sitter-${grammarName}.wasm`));
		const query = (name: string) => readFileSync(resolve(`extensions/${name === 'python' ? 'python' : name === 'rust' ? 'rust' : name === 'typescript' ? 'typescript-basics' : 'javascript'}/queries/${name}.scm`), 'utf8');
		const queries = language === 'python' ? ['python'] : language === 'rust' ? ['rust'] : ['javascript', ...(language.endsWith('react') ? ['jsx'] : []), ...(language.startsWith('typescript') ? ['typescript'] : [])];
		grammars.set(language, { Parser: runtime.Parser, language: grammar, query: new runtime.Query(grammar, queries.map(query).join('\n')) });
	}
});

after(() => { for (const grammar of grammars.values()) grammar.query.delete(); });

function backend(model: TextModel, language = 'javascript', samples?: TreeSitterTokenizationMeasure[]): TreeSitterTree {
	return new TreeSitterTree(model, Promise.resolve(grammars.get(language)!), capture => ({ tokenType: capture, foreground: '#123456' }), sample => samples?.push(sample));
}

function tokens(value: TreeSitterTree, model: TextModel) {
	value.refreshRange(1, model.getLineCount());
	return value.lines.map(line => ({ row: line.lineIndex, tokens: line.tokens.map(token => ({ range: token.range, type: token.tokenType, text: model.getTextInRange(token.range) })) }));
}

async function assertFresh(incremental: TreeSitterTree, model: TextModel, language = 'javascript'): Promise<void> {
	await incremental.whenReady(CancellationToken.None);
	using freshModel = new TextModel(model.getValue());
	using fresh = backend(freshModel, language);
	await fresh.whenReady(CancellationToken.None);
	assert.deepEqual(tokens(incremental, model), tokens(fresh, freshModel));
}

test('Tree-sitter reuses the tree and queries only the edited scope while retaining other cached rows', async () => {
	using model = new TextModel('// comment\n' + Array.from({ length: 1000 }, (_, index) => `function item${index}() { return "value"; }`).join('\n'));
	const samples: TreeSitterTokenizationMeasure[] = [];
	using value = backend(model, 'javascript', samples);
	await value.whenReady(CancellationToken.None);
	tokens(value, model);
	samples.length = 0;
	const changed: { fromLineNumber: number; toLineNumber: number; }[] = [];
	using listener = value.onDidChangeTokens(ranges => changed.push(...ranges));
	model.applyEdits([{ range: new Range(1, 1, 1, 1), text: ' ' }]);
	await value.whenReady(CancellationToken.None);
	assert.ok(samples.filter(sample => sample.operation === 'parse').every(sample => sample.incremental));
	assert.deepEqual(changed, [{ fromLineNumber: 1, toLineNumber: 1 }]);
	assert.ok(samples.filter(sample => sample.operation === 'query').reduce((sum, sample) => sum + sample.lines, 0) <= 2);
	await assertFresh(value, model);
});

test('Tree-sitter invalidates multiline syntax and shifted rows, including error recovery and undo', async () => {
	using model = new TextModel('const first = "😀";\nfunction value() {\n  return first;\n}\nconst tail = 42;\n');
	using value = backend(model);
	await value.whenReady(CancellationToken.None);
	tokens(value, model);
	for (const edit of [
		{ range: new Range(2, 1, 2, 1), text: '/*\n' },
		{ range: new Range(5, 2, 5, 2), text: '*/' },
		{ range: new Range(3, 1, 5, 4), text: 'function changed() {}\n' },
		{ range: new Range(1, 16, 1, 16), text: '中文' },
	]) {
		model.applyEdits([edit]);
		await assertFresh(value, model);
	}
	model.undo();
	await assertFresh(value, model);
});

test('Tree-sitter composes TypeScript and JavaScript queries and preserves Unicode columns', async () => {
	using model = new TextModel('const label: string = "😀中文";\nfunction answer(value: number): number { return value + 42; }');
	using value = backend(model, 'typescript');
	await value.whenReady(CancellationToken.None);
	const all = tokens(value, model).flatMap(row => row.tokens);
	assert.ok(all.some(token => token.type === 'keyword' && token.text === 'return'));
	assert.ok(all.some(token => token.type.startsWith('function') && token.text === 'answer'));
	assert.ok(all.some(token => token.type === 'number' && token.text === '42'));
	assert.ok(all.some(token => token.type === 'string' && token.text === '"😀中文"'));
	model.applyEdits([{ range: new Range(1, 26, 1, 26), text: 'x' }]);
	await assertFresh(value, model, 'typescript');
});

test('Tree-sitter hypothetical input and theme changes preserve the document and parse tree', async () => {
	using model = new TextModel('pub fn answer() -> i32 { 42 }\n');
	const samples: TreeSitterTokenizationMeasure[] = [];
	using value = backend(model, 'rust', samples);
	await value.whenReady(CancellationToken.None);
	const original = tokens(value, model);
	samples.length = 0;
	const preview = value.tokenizeLinesAt(1, ['pub fn preview() { "preview"; }']);
	assert.ok(preview[0]!.some(token => token.tokenType === 'string'));
	value.resetStyles();
	assert.deepEqual(tokens(value, model), original);
	assert.equal(model.version, 1);
	assert.equal(samples.filter(sample => sample.operation === 'parse').length, 0);
});

test('Tree-sitter cancels pending preparation and releases a parser loaded after document disposal', async () => {
	using model = new TextModel('const value = 1;');
	let release!: (value: TreeSitterTokenizationRuntime) => void;
	using value = new TreeSitterTree(model, new Promise(resolve => release = resolve), capture => ({ tokenType: capture }));
	const controller = new CancellationTokenSource();
	const pending = value.whenReady(controller.token);
	controller.dispose(true);
	await assert.rejects(pending);
	value.dispose();
	release(grammars.get('javascript')!);
	await Promise.resolve();
});


test('Tree-sitter handles CRLF, disjoint edit batches and deletion through EOF', async () => {
	using model = new TextModel('const first = "😀";\r\nconst middle = 2;\r\nconst last = 3;\r\n');
	using value = backend(model);
	await value.whenReady(CancellationToken.None);
	tokens(value, model);
	model.applyEdits([{ range: new Range(1, 1, 1, 1), text: '// prefix\r\n' }, { range: new Range(3, 14, 3, 15), text: '4' }]);
	await assertFresh(value, model);
	model.applyEdits([{ range: new Range(2, 1, model.getLineCount(), model.getLineMaxColumn(model.getLineCount())), text: 'const remaining = "中文";\r\n' }]);
	await assertFresh(value, model);
	assert.equal(value.tokenCount, value.lines.reduce((sum, line) => sum + line.tokens.length, 0));
});


test('Tree-sitter batches pending edits before parsing and recolors a closed multiline comment', async () => {
	using model = new TextModel('// prefix\nconst value = "value";\n// */');
	const samples: TreeSitterTokenizationMeasure[] = [];
	using value = backend(model, 'javascript', samples);
	await value.whenReady(CancellationToken.None);
	tokens(value, model);
	samples.length = 0;
	model.applyEdits([{ range: new Range(1, 1, 1, 1), text: ' ' }]);
	assert.notEqual(value.modelVersion, model.version);
	await value.whenReady(CancellationToken.None);
	assert.ok(samples.some(sample => sample.operation === 'parse' && sample.completed && sample.incremental));
	model.applyEdits([{ range: new Range(1, 1, 1, 2), text: '/*' }]);
	await value.whenReady(CancellationToken.None);
	value.refreshRange(2, 2);
	assert.ok(value.getLanguageTokens(2).every(token => token.tokenType === 'comment'));
	assert.ok(value.getLanguageTokens(2).length > 0);
	await assertFresh(value, model);
});

test('Tree-sitter composes JSX/TSX queries and retains code inside JSX expressions', async () => {
	for (const language of ['javascriptreact', 'typescriptreact']) {
		using model = new TextModel('const view = <panel title="hello">{answer(42)}</panel>;');
		using value = backend(model, language);
		await value.whenReady(CancellationToken.None);
		const all = tokens(value, model).flatMap(row => row.tokens);
		assert.ok(all.some(token => token.text === 'panel' && token.type.startsWith('tag')));
		assert.ok(all.some(token => token.text === 'answer' && token.type.startsWith('function')));
		assert.ok(all.some(token => token.text === '42' && token.type === 'number'));
		model.applyEdits([{ range: new Range(1, 27, 1, 32), text: 'changed' }]);
		await assertFresh(value, model, language);
	}
});

test('Tree-sitter reads long strings across UTF-16 chunk boundaries without losing astral characters', async () => {
	const text = 'const value = "' + 'a'.repeat(4095 - 'const value = "'.length) + '😀中文' + 'b'.repeat(4200) + '";';
	using model = new TextModel(text);
	using value = backend(model);
	await value.whenReady(CancellationToken.None);
	const string = tokens(value, model).flatMap(row => row.tokens).find(token => token.type === 'string');
	assert.equal(string?.text, text.slice(text.indexOf('"'), -1));
	model.applyEdits([{ range: new Range(1, 4096, 1, 4096), text: 'x' }]);
	await assertFresh(value, model);
});


test('Tree-sitter parses and edits through buffer chunks without materializing a full-document string', async () => {
	using model = new TextModel(Array.from({ length: 10000 }, (_, index) => `const item${index} = "value";`).join('\n'));
	const originalGetValue = model.getValue;
	const originalGetValueLength = model.getValueLength;
	model.getValue = () => { throw new Error('Full-document materialization in parser input'); };
	model.getValueLength = () => { throw new Error('Full-document materialization in parser length check'); };
	using value = backend(model);
	try {
		await value.whenReady(CancellationToken.None);
		model.applyEdits([{ range: new Range(1, 1, 1, 1), text: '// ' }]);
		await value.whenReady(CancellationToken.None);
		assert.equal(value.modelVersion, model.version);
	} finally {
		model.getValue = originalGetValue;
		model.getValueLength = originalGetValueLength;
	}
	await assertFresh(value, model);
});


test('Tree-sitter publishes newly visible rows once so view token caches refresh on scroll', async () => {
	using model = new TextModel('const first = 1;\nconst second = 2;\nconst third = 3;');
	using value = backend(model);
	await value.whenReady(CancellationToken.None);
	assert.deepEqual(value.getLanguageTokens(3), []);
	const changed: { fromLineNumber: number; toLineNumber: number; }[] = [];
	using listener = value.onDidChangeTokens(ranges => changed.push(...ranges));
	value.setVisibleLines([{ startLineNumber: 3, endLineNumber: 3 }]);
	assert.deepEqual(changed, [{ fromLineNumber: 3, toLineNumber: 3 }]);
	assert.ok(value.getLanguageTokens(3).length > 0);
	value.setVisibleLines([{ startLineNumber: 3, endLineNumber: 3 }]);
	assert.equal(changed.length, 1);
});

// Exercise the Worker boundary against real grammars, not a second fake parser.
import { TreeSitterWorker } from '../../common/services/treeSitter/treeSitterWorker.js';
import { getLanguageFoldingRules } from '../../../platform/language/common/languageFolding.generated.js';
import { TreeSitterSyntaxTokenBackend } from '../../common/model/tokens/treeSitter/treeSitterSyntaxTokenBackend.js';

test('only a matching native patch can certify untouched viewport rows', async () => {
	for (const variant of ['valid', 'wrong base', 'wrong row', 'empty', 'full']) {
		using model = new TextModel('first\nsecond\nthird');
		const bases: (number | undefined)[] = [];
		using backend = new TreeSitterSyntaxTokenBackend(model, {
			execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
			async request(_operation, data) {
				const { highlightBaseRevision } = data as { highlightBaseRevision?: number; };
				bases.push(highlightBaseRevision);
				const revision = model.version;
				const rows = [0, 1, 2].map(row => ({
					row, tokens: [{ start: 0, end: model.getLineLength(row + 1), name: 'variable' }],
				}));
				if (highlightBaseRevision === undefined || variant === 'full') return { revision, measures: [], rows };
				return {
					revision, measures: [], highlightBaseRevision: variant === 'wrong base' ? 0 : highlightBaseRevision,
					rows: variant === 'empty' ? [] : [rows[variant === 'wrong row' ? 2 : 1]!],
				};
			},
		}, () => undefined);
		backend.setVisibleLines([{ startLineNumber: 1, endLineNumber: 3 }]);
		await backend.whenReady(CancellationToken.None);
		const first = backend.getTokenCaptures(1);
		model.applyOperations([{ range: new Range(2, 7, 2, 7), text: 'x' }]);
		assert.equal(backend.hasAccurateTokensForLine(1), false);
		await backend.whenReady(CancellationToken.None);
		assert.deepEqual(bases, variant === 'valid' || variant === 'full' ? [undefined, 1] : [undefined, 1, undefined], variant);
		assert.equal(backend.getTokenCaptures(1), first);
		assert.equal(backend.getTokenCaptures(2)[0]?.end, 7);
		assert.ok(backend.hasAccurateTokensForLine(3));
		model.applyOperations([{ range: new Range(2, 2, 2, 2), text: '\n' }]);
		await backend.whenReady(CancellationToken.None);
		assert.equal(bases.at(-1), undefined);
	}
});

test('late highlight completion does not measure a closed model', async () => {
	using model = new TextModel('text');
	let requests = 0;
	let measurements = 0;
	using backend = new TreeSitterSyntaxTokenBackend(model, {
		update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request() {
			requests++;
			return { revision: model.version, measures: [], rows: [] };
		},
	}, () => undefined, () => measurements++);
	backend.setVisibleLines([{ startLineNumber: 1, endLineNumber: 1 }]);
	await Promise.resolve();
	assert.equal(requests, 1);
	model.dispose();
	await Promise.resolve();
	assert.equal(measurements, 0);
});

test('whole-document bracket reads do not expand the syntax viewport', async () => {
	using model = new TextModel('x\n'.repeat(100_000));
	const requests: unknown[] = [];
	using backend = new TreeSitterSyntaxTokenBackend(model, {
		update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request(operation, data) {
			assert.equal(operation, 'highlight');
			requests.push(data);
			return { revision: model.version, measures: [], rows: [] };
		},
	}, () => undefined);
	const visible = { startLineNumber: 10, endLineNumber: 30 };
	backend.setVisibleLines([visible]);
	backend.getBracketPairs(model.getFullModelRange());
	await backend.whenReady(CancellationToken.None);
	assert.deepEqual(requests, [{ ranges: [visible] }]);

	backend.getBracketPairs(model.getFullModelRange());
	backend.refreshRange(50, 50);
	await backend.whenReady(CancellationToken.None);
	assert.deepEqual(requests[1], { ranges: [{ startLineNumber: 50, endLineNumber: 50 }] });
});

test('native viewport refresh retains styled neighbors and replaces changed captures of the same length', async () => {
	using model = new TextModel('abc\ndef');
	using backend = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request() {
			return {
				revision: model.version, measures: [], rows: [
					{ row: 0, tokens: [{ start: 0, end: 3, name: model.version === 1 ? 'variable' : 'keyword' }] },
					{ row: 1, tokens: [{ start: 0, end: 3, name: 'variable' }] },
				]
			};
		},
	}, tokenType => ({ tokenType, foreground: '#ff0000' }));
	backend.setVisibleLines([{ startLineNumber: 1, endLineNumber: 2 }]);
	await backend.whenReady(CancellationToken.None);
	using source = new StyledTokenSource({
		textModel: model,
		onDidChange: listener => backend.onDidChangeTokens(listener),
		get lines() { return backend.lines; },
		getLineTokens: line => backend.getLanguageTokens(line + 1),
	});
	const edited = source.getLineTokens(0);
	const retained = source.getLineTokens(1);
	assert.equal(retained.length, 1);
	const neighbor = backend.getLanguageTokens(2);
	assert.equal(backend.getLanguageTokens(1)[0]?.tokenType, 'variable');
	model.applyOperations([{ range: new Range(1, 1, 1, 4), text: 'let' }]);
	assert.equal(backend.hasAccurateTokensForLine(2), false);
	assert.equal(source.getLineTokens(1), retained);
	await backend.whenReady(CancellationToken.None);
	assert.equal(source.getLineTokens(1), retained);
	assert.notEqual(source.getLineTokens(0), edited);
	assert.equal(backend.getLanguageTokens(1)[0]?.tokenType, 'keyword');
	assert.equal(backend.getLanguageTokens(2), neighbor);
	assert.equal(backend.hasAccurateTokensForLine(2), true);
	backend.resetStyles();
	assert.notEqual(source.getLineTokens(1), retained);
});

test('native snapshots keep a bounded syntax window ahead of scrolling and discard obsolete jumps', async () => {
	using model = new TextModel('abc\n'.repeat(5_000));
	const requests: { startLineNumber: number; endLineNumber: number; }[][] = [];
	const jumped = new DeferredPromise<CancellationToken>();
	const resume = new DeferredPromise<void>();
	using backend = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request(operation, data, token) {
			assert.equal(operation, 'highlight');
			const { ranges } = data as { ranges: { startLineNumber: number; endLineNumber: number; }[]; };
			requests.push(ranges);
			if (requests.length === 3) {
				await jumped.complete(token);
				await resume.p;
			}
			const rows = ranges.flatMap(range => Array.from({ length: range.endLineNumber - range.startLineNumber + 1 }, (_, index) => ({
				row: range.startLineNumber - 1 + index, tokens: [{ start: 0, end: 3, name: 'keyword' }],
			})));
			return { revision: model.version, measures: [], rows };
		},
	}, tokenType => ({ tokenType, foreground: '#ff0000' }), undefined, undefined, true);
	const show = async (start: number) => {
		backend.setVisibleLines([{ startLineNumber: start, endLineNumber: start + 39 }]);
		await backend.whenReady(CancellationToken.None);
	};
	await show(1);
	await show(18);
	assert.equal(requests.length, 1);
	assert.ok(backend.hasAccurateTokensForLine(57));
	await show(49);
	assert.equal(requests.length, 2);
	assert.equal(requests[1]![0]!.startLineNumber, requests[0]![0]!.endLineNumber + 1);
	assert.ok(requests[1]![0]!.endLineNumber < 200);
	assert.equal(backend.getLanguageTokens(88)[0]!.range.startLineNumber, 88);
	backend.setVisibleLines([{ startLineNumber: 1100, endLineNumber: 1140 }]);
	const cancelled = await jumped.p;
	await show(4_961);
	assert.ok(cancelled.isCancellationRequested);
	await resume.complete();
	await Promise.resolve();
	assert.ok(backend.hasAccurateTokensForLine(5_000));
	assert.equal(backend.hasAccurateTokensForLine(1100), false);
	assert.equal(requests.at(-1)![0]!.endLineNumber, model.getLineCount());
});

test('visible syntax is ready before nearby work and a new viewport preempts prefetch', async () => {
	using model = new TextModel('x\n'.repeat(400));
	const calls: number[][] = [];
	const started = new DeferredPromise<CancellationToken>();
	const release = new DeferredPromise<void>();
	using backend = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request(_operation, data, token) {
			const { ranges } = data as { ranges: { startLineNumber: number; }[]; };
			calls.push(ranges.map(range => range.startLineNumber));
			if (calls.length === 2) {
				await started.complete(token);
				await release.p;
			}
			return { revision: model.version, measures: [], rows: ranges.map(range => ({ row: range.startLineNumber - 1, tokens: [] })) };
		},
	}, () => undefined);
	backend.setVisibleLines([{ startLineNumber: 100, endLineNumber: 100 }]);
	await backend.whenReady(CancellationToken.None);
	assert.ok(backend.hasAccurateTokensForLine(100));
	const token = await started.p;
	assert.deepEqual(calls, [[100], [68, 101]]);
	backend.setVisibleLines([{ startLineNumber: 300, endLineNumber: 300 }]);
	await backend.whenReady(CancellationToken.None);
	assert.ok(token.isCancellationRequested);
	await release.complete();
	await Promise.resolve();
	assert.ok(backend.hasAccurateTokensForLine(300));
	assert.ok(!backend.hasAccurateTokensForLine(68));
});

test('a changed viewport preempts structure work without rejecting its shared consumers', async () => {
	using model = new TextModel('function first() {}\nfunction second() {}');
	const calls: string[] = [];
	const signals: CancellationToken[] = [];
	let release!: () => void;
	const blocked = new Promise<void>(resolve => release = resolve);
	const facts = { folds: [], symbols: [], diagnostics: [] };
	using value = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust',
		update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request(operation, _data, token) {
			calls.push(operation);
			if (operation === 'facts') {
				signals.push(token);
				if (signals.length === 1) await blocked;
				return { revision: model.version, facts, measures: [] };
			}
			return { revision: model.version, rows: [], measures: [] };
		},
	}, () => undefined);
	const first = value.getFacts(CancellationToken.None), second = value.getFacts(CancellationToken.None);
	assert.deepEqual(calls, ['highlight', 'facts']);
	value.setVisibleLines([{ startLineNumber: 1, endLineNumber: 2 }]);
	await Promise.resolve();
	assert.equal(signals[0]!.isCancellationRequested, true);
	assert.deepEqual(calls, ['highlight', 'facts', 'highlight']);
	// Even a transport that resolves an already-cancelled response must cause a
	// retry. Both providers keep joining the original current-revision request.
	release();
	assert.equal(await first, facts);
	assert.equal(await second, facts);
	assert.deepEqual(calls, ['highlight', 'facts', 'highlight', 'facts']);
});

test('disposing preempted structure work cancels consumers and prevents its retry', async () => {
	using model = new TextModel('const first = 1;\nconst second = 2;');
	const calls: string[] = [];
	const value = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust',
		update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request(operation, _data, token) {
			calls.push(operation);
			if (operation === 'facts') await new Promise((_, reject) => token.onCancellationRequested(() => reject(new Error('cancelled'))));
			return { revision: model.version, rows: [], measures: [] };
		},
	}, () => undefined);
	const facts = value.getFacts(CancellationToken.None);
	value.setVisibleLines([{ startLineNumber: 1, endLineNumber: 2 }]);
	await Promise.resolve();
	value.dispose();
	await assert.rejects(facts, /aborted|cancelled/i);
	assert.equal(calls.filter(operation => operation === 'facts').length, 1);
});

function workerFor(language: string): TreeSitterWorker {
	return new TreeSitterWorker(async () => {
		const grammar = grammars.get(language)!;
		const query = (name: string) => readFileSync(resolve(`extensions/${name === 'python' ? 'python' : name === 'rust' ? 'rust' : name === 'typescript' ? 'typescript-basics' : 'javascript'}/queries/${name}.tags.scm`), 'utf8');
		const tags = language === 'python' ? query('python') : language === 'rust' ? query('rust') : query('javascript') + (language.startsWith('typescript') ? '\n' + query('typescript') : '');
		const symbols = new runtime.Query(grammar.language, tags);
		const foldName = language === 'python' ? 'python' : language === 'rust' ? 'rust' : language === 'typescriptreact' ? 'tsx' : language;
		const folder = language === 'python' ? 'python' : language === 'rust' ? 'rust' : language.startsWith('typescript') ? 'typescript-basics' : 'javascript';
		const folds = new runtime.Query(grammar.language, readFileSync(resolve(`extensions/${folder}/queries/${foldName}.folds.scm`), 'utf8'));
		ownedQueries.push(symbols, folds);
		return { ...grammar, symbols, folds, foldingRules: getLanguageFoldingRules(language) };
	});
}
const ownedQueries: import('@vscode/tree-sitter-wasm').Query[] = [];
after(() => { for (const query of ownedQueries) query.delete(); });

test('renderer queries only uncovered viewport lines and retains crossing brackets for the current tab size', async () => {
	using model = new TextModel('function outer() {\n\tif (ready) {\n\t\treturn "😀";\n\t}\n}\n\nfunction next() {\n\treturn 0;\n}');
	using worker = workerFor('javascript');
	worker.handleNotification({ kind: 'open', document: 1, revision: model.version, language: 'javascript', text: model.getValue(), eol: model.getEOL() });
	const requests: unknown[] = [];
	const invalidations: unknown[] = [];
	using value = new TreeSitterSyntaxTokenBackend(model, {
		update(change) { worker.handleNotification({ kind: 'update', document: 1, change }); },
		setTabSize(tabSize) { worker.handleNotification({ kind: 'options', document: 1, tabSize }); },
		request(operation, data, requestSignal) {
			if (operation === 'highlight' && 'ranges' in data) requests.push(data.ranges);
			return worker.handleRequest({ ...data, document: 1, revision: model.version, operation }, requestSignal);
		},
		dispose() { }, [Symbol.dispose]() { },
	}, name => ({ tokenType: name }));
	using listener = value.onDidChangeTokens(ranges => invalidations.push(...ranges));
	const visit = async (startLineNumber: number, endLineNumber: number): Promise<void> => {
		value.setVisibleLines([{ startLineNumber, endLineNumber }]);
		await value.whenReady(CancellationToken.None);
	};
	const range = new Range(3, 1, 5, 2);
	await visit(2, 4);
	await visit(3, 5);
	assert.deepEqual(requests.splice(0), [
		[{ startLineNumber: 2, endLineNumber: 4 }],
		[{ startLineNumber: 5, endLineNumber: 5 }],
	]);
	assert.deepEqual(invalidations.splice(0), [{ fromLineNumber: 2, toLineNumber: 4 }, { fromLineNumber: 5, toLineNumber: 5 }]);
	const pairs = value.getBracketPairs(range);
	assert.equal(pairs.filter(pair => pair.text === '{' && pair.opening.startLineNumber === 1).length, 1);
	assert.equal(pairs.find(pair => pair.text === '{' && pair.opening.startLineNumber === 2)?.minIndent, 4);
	assert.ok(value.getTokenCaptures(3).some(token => token.name === 'string'));

	await visit(7, 9);
	assert.deepEqual(value.getBracketPairs(range), []);
	await visit(3, 5);
	assert.deepEqual(value.getBracketPairs(range), pairs);
	assert.deepEqual(requests.splice(0), [
		[{ startLineNumber: 7, endLineNumber: 9 }],
		[{ startLineNumber: 3, endLineNumber: 5 }],
	]);

	model.updateOptions({ tabSize: 2 });
	await value.whenReady(CancellationToken.None);
	assert.equal(value.getBracketPairs(range).find(pair => pair.text === '{' && pair.opening.startLineNumber === 2)?.minIndent, 2);
	model.applyOperations([{ range: new Range(3, 10, 3, 10), text: '(' }]);
	await value.whenReady(CancellationToken.None);
	assert.equal(value.modelVersion, model.version);
	await model.undo();
	await value.whenReady(CancellationToken.None);
	assert.equal(value.modelVersion, model.version);
	assert.equal(value.getBracketPairs(range).find(pair => pair.text === '{' && pair.opening.startLineNumber === 2)?.minIndent, 2);
	assert.deepEqual(requests, Array.from({ length: 3 }, () => [{ startLineNumber: 3, endLineNumber: 5 }]));
});

test('returning to a covered viewport cancels a disjoint in-flight query', async () => {
	using model = new TextModel('first\nsecond\nthird');
	const requested: CancellationToken[] = [];
	const delayed = new DeferredPromise<void>();
	using value = new TreeSitterSyntaxTokenBackend(model, {
		update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request(_operation, _data, requestSignal) {
			requested.push(requestSignal);
			if (requested.length > 1) await delayed.p;
			return { revision: model.version, rows: [{ row: requested.length > 1 ? 2 : 0, tokens: [] }], measures: [] };
		},
	}, () => undefined);
	await value.whenReady(CancellationToken.None);
	value.setVisibleLines([{ startLineNumber: 3, endLineNumber: 3 }]);
	await Promise.resolve();
	assert.equal(requested.length, 2);
	value.setVisibleLines([{ startLineNumber: 1, endLineNumber: 1 }]);
	await Promise.resolve();
	assert.equal(requested[1]!.isCancellationRequested, true);
	await delayed.complete();
	await value.whenReady(CancellationToken.None);
	assert.equal(requested.length, 2);
	assert.equal(value.hasAccurateTokensForLine(1), true);
	assert.equal(value.hasAccurateTokensForLine(3), false);
});

for (const language of ['javascript', 'typescript', 'rust']) test(`shared Worker ${language}: highlighting, folding, outline, diagnostics and selection reuse one incremental tree`, async () => {
	using model = new TextModel(language === 'rust' ? 'fn hello() {\n  let label = "😀中文";\n}\n' : 'function hello() {\n  const label = "😀中文";\n}\n');
	using worker = workerFor(language);
	worker.handleNotification({ kind: 'open', document: 1, revision: model.version, language, text: model.getValue(), eol: model.getEOL() });
	const request = (operation: string, data = {}) => worker.handleRequest({ document: 1, revision: model.version, operation, ...data }, CancellationToken.None);
	const [highlight, facts, selection] = await Promise.all([request('highlight', { ranges: [{ startLineNumber: 1, endLineNumber: 4 }] }), request('facts'), request('selection', { ranges: [new Range(2, 17, 2, 17)] })]);
	assert.ok(highlight.rows?.some(row => row.tokens.some(token => token.name === 'string')));
	assert.ok(highlight.brackets?.some(pair => pair.text === '{' && pair.closing?.startLineNumber === 3));
	assert.ok(facts.facts?.symbols.some(symbol => symbol.name === 'hello'));
	assert.ok(facts.facts?.folds.some(fold => fold.startLineIndex === 0 && fold.endLineIndex >= 2));
	assert.deepEqual(facts.facts?.diagnostics, []);
	assert.ok(selection.selections?.some(range => range.startLineNumber === 1 && range.endLineNumber === 3));
	assert.equal([...highlight.measures, ...facts.measures, ...selection.measures].filter(measure => measure.operation === 'parse' && measure.completed).length, 1);
	const again = await request('facts');
	assert.equal(again.measures.length, 0, 'facts are cached for all feature consumers');
	using listener = model.onDidChangeContent(change => worker.handleNotification({ kind: 'update', document: 1, change }));
	model.applyEdits([{ range: new Range(1, language === 'rust' ? 4 : 10, 1, language === 'rust' ? 9 : 15), text: '世界' }]);
	const changed = await request('facts');
	assert.equal(changed.revision, model.version);
	assert.ok(changed.facts?.symbols.some(symbol => symbol.name === '世界'));
	assert.ok(changed.measures.some(measure => measure.operation === 'parse' && measure.incremental));
	await assert.rejects(worker.handleRequest({ document: 1, revision: model.version - 1, operation: 'facts' }, CancellationToken.None), /Obsolete/);
	worker.handleNotification({ kind: 'close', document: 1 });
	await assert.rejects(request('facts'), /Unknown/);
});

test('Worker validates mirror deltas before mutation and handles EOL changes', async () => {
	using model = new TextModel('function hello() {\n  return "中文";\n}\n');
	using worker = workerFor('javascript');
	worker.handleNotification({ kind: 'open', document: 1, revision: model.version, language: 'javascript', text: model.getValue(), eol: model.getEOL() });
	await worker.handleRequest({ document: 1, revision: model.version, operation: 'facts' }, CancellationToken.None);
	using listener = model.onDidChangeContent(change => worker.handleNotification({ kind: 'update', document: 1, change }));
	model.setEOL(1);
	const value = await worker.handleRequest({ document: 1, revision: model.version, operation: 'facts' }, CancellationToken.None);
	assert.ok(value.facts?.symbols.some(symbol => symbol.name === 'hello'));
	assert.throws(() => worker.handleNotification({ kind: 'update', document: 1, change: { version: model.version + 1, eol: '\r\n', isEolChange: false, changes: [{ range: new Range(1, 1, 1, 1), rangeOffset: 99, rangeLength: 0, text: 'x' }] } }), /does not match/);
});

test('renderer proxy ignores stale work, supports cancellation and does not run a parser during input', async () => {
	using model = new TextModel('function hello() {\n  return 1;\n}');
	using worker = workerFor('javascript');
	worker.handleNotification({ kind: 'open', document: 1, revision: model.version, language: 'javascript', text: model.getValue(), eol: model.getEOL() });
	let updates = 0;
	using value = new TreeSitterSyntaxTokenBackend(model, {
		update(change) { updates++; worker.handleNotification({ kind: 'update', document: 1, change }); },
		setTabSize(tabSize) { worker.handleNotification({ kind: 'options', document: 1, tabSize }); },
		async request(operation, data, token) { await new Promise(resolve => setTimeout(resolve, 1)); throwIfCancelled(token); return worker.handleRequest({ ...data, document: 1, revision: model.version, operation }, token); },
		dispose() { }, [Symbol.dispose]() { },
	}, name => ({ tokenType: name }));
	value.setVisibleLines([{ startLineNumber: 1, endLineNumber: 3 }]);
	await value.whenReady(CancellationToken.None);
	assert.ok(value.hasAccurateTokensForLine(2));
	model.applyOperations([{ range: new Range(2, 10, 2, 10), text: '0' }]);
	assert.equal(value.modelVersion, model.version - 1, 'input only schedules asynchronous syntax');
	await model.undo();
	await value.whenReady(CancellationToken.None);
	assert.equal(updates, 2);
	assert.equal(value.modelVersion, model.version);
	assert.ok(value.hasAccurateTokensForLine(2));
	assert.ok((await value.getFacts(CancellationToken.None)).symbols.some(symbol => symbol.name === 'hello'));
	const controller = new CancellationTokenSource(); controller.dispose(true);
	await assert.rejects(value.getFacts(controller.token));
});

import { createTestLanguageConfigurationService } from './modes/testLanguageConfigurationService.js';
import { Position } from '../../common/core/position.js';

for (const replacement of ['provider', 'language'] as const) {
	test(`model readiness follows a ${replacement} replacement while first-open syntax is pending`, async () => {
		using changed = new Emitter<void>();
		const sessions: { started: DeferredPromise<void>; release: DeferredPromise<void>; disposed: boolean; }[] = [];
		using model = new TextModel('const value = 1;', {
			languageId: 'javascript', tokenization: {
				onDidChangeSyntaxBackend: changed.event,
				createSyntaxTokenBackend: document => {
					const state = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>(), disposed: false };
					sessions.push(state);
					return new TreeSitterSyntaxTokenBackend(document, {
						update() { }, setTabSize() { },
						async request(_operation, _data, token) {
							state.started.complete();
							await state.release.p;
							throwIfCancelled(token);
							return { revision: document.version, rows: [{ row: 0, tokens: [] }], measures: [] };
						},
						dispose() { state.disposed = true; state.release.complete(); }, [Symbol.dispose]() { this.dispose(); },
					}, () => undefined);
				},
			},
		});
		let settled = false;
		const ready = model.tokenization.whenReady(CancellationToken.None);
		const outcome = ready.then(() => { settled = true; }, error => { settled = true; throw error; });
		void outcome.catch(() => undefined);
		try {
			await sessions[0].started.p;
			if (replacement === 'provider') changed.fire();
			else model.setLanguage('rust');
			await sessions[1].started.p;
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(sessions[0].disposed, true);
			assert.equal(settled, false, 'Opening must wait for the replacement backend');
			sessions[1].release.complete();
			await outcome;
			assert.equal(model.tokenization.modelVersion, model.version);
			assert.equal(model.tokenization.hasAccurateTokensForLine(1), true);
		} finally { for (const session of sessions) session.release.complete(); }
	});
}

for (const interruption of ['failure', 'cancellation', 'disposal'] as const) {
	test(`model readiness preserves active syntax ${interruption}`, async () => {
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const failure = new Error('Fixture syntax failure');
		using model = new TextModel('const value = 1;', {
			languageId: 'javascript', tokenization: {
				createSyntaxTokenBackend: document => new TreeSitterSyntaxTokenBackend(document, {
					update() { }, setTabSize() { },
					async request() { started.complete(); await release.p; throw failure; },
					dispose() { release.complete(); }, [Symbol.dispose]() { this.dispose(); },
				}, () => undefined),
			},
		});
		const controller = new CancellationTokenSource();
		const ready = model.tokenization.whenReady(controller.token);
		const rejected = assert.rejects(ready, interruption === 'failure' ? error => error === failure : /cancel|disposed/i);
		await started.p;
		if (interruption === 'failure') release.complete();
		else if (interruption === 'cancellation') controller.dispose(true);
		else model.dispose();
		try { await rejected; } finally { release.complete(); }
	});
}

test('model bracket matching, coloring and guides consume the shared Worker tree and ignore string contents', async () => {
	using configurations = createTestLanguageConfigurationService();
	using worker = workerFor('javascript');
	using model = new TextModel('function f() {\n  const value = "[ignored]";\n  return (1);\n}\n', {
		languageId: 'javascript', languageConfigurationService: configurations,
		tokenization: {
			createSyntaxTokenBackend: document => {
				worker.handleNotification({ kind: 'open', document: 1, revision: document.version, language: 'javascript', text: document.getValue(), eol: document.getEOL() });
				return new TreeSitterSyntaxTokenBackend(document, {
					update(change) { worker.handleNotification({ kind: 'update', document: 1, change }); },
					setTabSize(tabSize) { worker.handleNotification({ kind: 'options', document: 1, tabSize }); },
					request(operation, data, token) { return worker.handleRequest({ ...data, document: 1, revision: document.version, operation }, token); },
					dispose() { worker.handleNotification({ kind: 'close', document: 1 }); }, [Symbol.dispose]() { this.dispose(); },
				}, name => ({ tokenType: name }));
			}
		},
	});
	model.tokenization.setVisibleLines([{ startLineNumber: 1, endLineNumber: 5 }]);
	await model.tokenization.whenReady(CancellationToken.None);
	assert.equal(model.bracketPairs.getBracketsInRange(model.getFullModelRange()).toArray().length, 6);
	assert.deepEqual(model.bracketPairs.matchBracket(new Position(1, 14)), [new Range(1, 14, 1, 15), new Range(4, 1, 4, 2)]);
	assert.deepEqual(model.bracketPairs.findEnclosingBrackets(new Position(2, 3)), [new Range(1, 14, 1, 15), new Range(4, 1, 4, 2)]);
	assert.equal(model.bracketPairs.getBracketPairsInRangeWithMinIndentation(model.getFullModelRange()).toArray().length, 3);
	assert.equal(model.getLineDecorations(2).filter(value => value.options.description === 'BracketPairColorization').length, 0);
	const encoded = model.tokenization.getLineTokens(1);
	assert.strictEqual(model.tokenization.getLineTokens(1), encoded);
	model.tokenization.syntaxTree!.resetStyles();
	assert.notStrictEqual(model.tokenization.getLineTokens(1), encoded);
	model.applyOperations([{ range: new Range(1, 10, 1, 11), text: 'renamed' }]);
	await model.tokenization.whenReady(CancellationToken.None);
	assert.equal(model.tokenization.getLineTokens(1).getLineContent(), 'function renamed() {');
	assert.equal((await model.tokenization.syntaxTree!.getFacts(CancellationToken.None)).symbols[0]?.name, 'renamed');
});

test('shared folds retain closing rows for multiline imports, exports and destructuring', async () => {
	using worker = workerFor('javascript');
	const text = 'import {\n  value\n} from "module";\nexport {\n  value\n};\nconst {\n  field\n} = value;\nconst [\n  first\n] = value;';
	worker.handleNotification({ kind: 'open', document: 1, revision: 1, language: 'javascript', text, eol: '\n' });
	const result = await worker.handleRequest({ document: 1, revision: 1, operation: 'facts' }, CancellationToken.None);
	assert.deepEqual(result.facts?.folds.map(range => [range.startLineIndex, range.endLineIndex]), [[0, 2], [3, 5], [6, 8], [9, 11]]);
});

import { createAppServerTreeSitterSession } from '../../../workbench/services/treeSitter/browser/appServerTreeSitterSession.js';
import type { ISyntaxApi, SyntaxQueryResult } from '../../../platform/syntax/common/syntaxApi.js';
import { LanguageFeaturesService } from '../../common/services/languageFeaturesService.js';
import { registerTestTreeSitterProviders } from '../../../../../test/fixtures/codeSyntaxBackend.js';

test('large shared symbols yield to input while keeping concurrent consumers cancellation independent', async () => {
	const facts = { folds: [], diagnostics: [], symbols: Array.from({ length: 8192 }, (_, index) => ({ name: `item${index}`, kind: 'function', range: new Range(index + 1, 1, index + 1, 2), selectionRange: new Range(index + 1, 1, index + 1, 2) })) };
	using model = new TextModel('x\n'.repeat(8192), {
		languageId: 'javascript', tokenization: {
			createSyntaxTokenBackend: document => new TreeSitterSyntaxTokenBackend(document, {
				execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
				async request() { return { revision: document.version, facts, rows: [], measures: [] }; },
			}, () => undefined),
		},
	});
	using features = new LanguageFeaturesService();
	using providers = registerTestTreeSitterProviders(features, 'javascript');
	const provider = features.documentSymbolProvider.ordered(model)[0];
	const cancelled = new CancellationTokenSource(), live = new CancellationTokenSource();
	const timer = setTimeout(() => cancelled.cancel(), 0);
	try {
		const first = provider.provideDocumentSymbols(model, cancelled.token);
		const second = provider.provideDocumentSymbols(model, live.token);
		await assert.rejects(Promise.resolve(first));
		const symbols = await second;
		assert.ok(symbols); assert.equal(symbols.length, 8192);
		assert.equal(symbols.at(-1)?.name, 'item8191');
		assert.strictEqual(await provider.provideDocumentSymbols(model, live.token), symbols);
	} finally { clearTimeout(timer); }
});

test('Rust session sends one snapshot followed by ordered UTF-16 deltas, including EOL changes', async () => {
	using model = new TextModel('function café() {\n  return "😀";\n}');
	model.setLanguage('javascript');
	const calls: { kind: string; params?: unknown; }[] = [];
	let release!: () => void;
	const opened = new Promise<void>(resolve => release = resolve);
	const result = (revision: number): SyntaxQueryResult => ({ revision, rows: [], facts: null, brackets: [], parseMs: 1, queryMs: 1, incremental: true });
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None,
		generation: 1,
		async open(params, analysis) { calls.push({ kind: 'open', params: { ...params, analysis } }); await opened; },
		async update(params) { calls.push({ kind: 'update', params }); },
		async query(params, signal) { signal.throwIfAborted(); calls.push({ kind: 'query', params }); return result(params.revision); },
		async analyze() { throw new Error('shared sessions never request complete analysis'); },
		async selectionRanges(params) { return { revision: params.revision, ranges: [] }; },
		async close(params) { calls.push({ kind: 'close', params }); },
	};
	const session = createAppServerTreeSitterSession(api, model, 'one-tree');
	using listener = model.onDidChangeContent(change => session.update(change));
	model.applyOperations([{ range: new Range(1, 14, 1, 14), text: '新' }]);
	model.applyOperations([{ range: new Range(2, 11, 2, 11), text: 'x' }]);
	const highlighted = session.request('highlight', { ranges: [{ startLineNumber: 1, endLineNumber: 3 }] }, CancellationToken.None);
	assert.equal(calls.length, 1, 'deltas wait for the initial document to exist');
	release();
	assert.equal((await highlighted).revision, model.version);
	assert.deepEqual(calls.map(call => call.kind), ['open', 'update', 'query']);
	assert.deepEqual(calls[1]!.params, {
		documentId: 'one-tree', previousRevision: 1, revision: model.version,
		edits: [{ startOffset: 13, endOffset: 13, text: '新' }, { startOffset: 28, endOffset: 28, text: 'x' }],
	});
	assert.equal(session.execution, 'rust');
	const oldLength = model.getValueLength();
	model.setEOL(1);
	await session.request('facts', {}, CancellationToken.None);
	const eol = calls.filter(call => call.kind === 'update').at(-1)!.params as { edits: { startOffset: number; endOffset: number; text: string; }[]; };
	assert.deepEqual(eol.edits, [{ startOffset: 0, endOffset: oldLength, text: model.getValue() }]);
	session.dispose();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(calls.at(-1)!.kind, 'close');
});

test('Rust session fails a replaced connection without replaying the old document', async () => {
	using model = new TextModel('const value = 1;');
	let generation = 1;
	let closed = 0;
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None,
		get generation() { return generation; },
		async open() { }, async update() { },
		async query() { throw new Error('must not query a replaced connection'); },
		async analyze() { throw new Error('unused'); },
		async selectionRanges() { throw new Error('unused'); },
		async close() { closed++; },
	};
	const session = createAppServerTreeSitterSession(api, model, 'old-generation');
	generation++;
	await assert.rejects(session.request('facts', {}, CancellationToken.None), /unavailable/);
	session.dispose();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(closed, 0, 'an old session cannot close a new connection document');
});

test('a native viewport miss sends the UTF-16 update and query together and retains the acknowledgement barrier', async () => {
	using model = new TextModel('a🦀b');
	const calls: string[] = [];
	const ack = new DeferredPromise<void>();
	const rows = [{ row: 0, tokens: [{ start: 0, end: 1, name: 'variable' }] }];
	const api: ISyntaxApi = {
		_serviceBrand: undefined, isAvailable: true, onDidChangeConnection: Event.None, generation: 1,
		async open() { },
		async update(params) {
			calls.push(`update-${params.revision}`);
			if (params.revision === 2) {
				assert.deepEqual(params.edits, [{ startOffset: 1, endOffset: 3, text: 'x' }]);
				await ack.p;
			}
		},
		async query(params) {
			calls.push(`query-${params.revision}`);
			return { revision: params.revision, rows, facts: null, brackets: [], parseMs: 0, queryMs: 0, incremental: true };
		},
		async analyze() { throw new Error('unused'); }, async selectionRanges() { throw new Error('unused'); }, async close() { },
	};
	using session = createAppServerTreeSitterSession(api, model, 'visible');
	using listener = model.onDidChangeContent(change => session.update(change, 'viewport'));
	await session.request('highlight', {}, CancellationToken.None);
	model.applyOperations([{ range: new Range(1, 2, 1, 4), text: 'x' }]);
	assert.deepEqual(calls, ['query-1', 'update-2']);
	const current = session.request('highlight', {}, CancellationToken.None);
	assert.deepEqual(calls, ['query-1', 'update-2', 'query-2']);
	assert.equal((await current).rows, rows);
	assert.equal(session.getSharedDocumentId?.(2), undefined);
	model.applyOperations([{ range: new Range(1, 3, 1, 3), text: 'y' }]);
	const next = session.request('highlight', {}, CancellationToken.None);
	await Promise.resolve();
	assert.equal(calls.length, 3);
	await ack.complete();
	assert.equal((await next).revision, 3);
	assert.deepEqual(calls.slice(3), ['update-3', 'query-3']);
});

test('a viewport miss can follow one unacknowledged background sync without exposing uncommitted facts', async () => {
	using model = new TextModel('abc');
	const sent = new DeferredPromise<void>();
	const ack = new DeferredPromise<void>();
	const calls: string[] = [];
	const api: ISyntaxApi = {
		_serviceBrand: undefined, isAvailable: true, onDidChangeConnection: Event.None, generation: 1,
		async open() { },
		async update(params) {
			calls.push(`update-${params.previousRevision}-${params.revision}`);
			if (params.revision === 2) {
				await sent.complete();
				await ack.p;
			}
		},
		async query(params) {
			calls.push(`${params.kind}-${params.revision}`);
			return { revision: params.revision, rows: [], facts: null, brackets: [], parseMs: 0, queryMs: 0, incremental: true };
		},
		async analyze() { throw new Error('unused'); }, async selectionRanges() { throw new Error('unused'); }, async close() { },
	};
	using session = createAppServerTreeSitterSession(api, model, 'foreground');
	using listener = model.onDidChangeContent(change => session.update(change, change.version === 2 ? undefined : 'viewport'));
	await session.request('highlight', {}, CancellationToken.None);
	model.applyOperations([{ range: new Range(1, 2, 1, 2), text: 'x' }]);
	await sent.p;
	model.applyOperations([{ range: new Range(1, 3, 1, 3), text: '+' }]);
	const highlight = session.request('highlight', {}, CancellationToken.None);
	assert.deepEqual(calls, ['highlight-1', 'update-1-2', 'update-2-3', 'highlight-3']);
	assert.equal((await highlight).revision, 3);
	const facts = session.request('facts', {}, CancellationToken.None);
	await Promise.resolve();
	assert.equal(session.getSharedDocumentId?.(3), undefined);
	assert.equal(calls.length, 4);
	await ack.complete();
	assert.equal((await facts).revision, 3);
	assert.equal(calls.at(-1), 'facts-3');
	assert.equal(session.getSharedDocumentId?.(3), 'foreground');
});

test('Rust session composes an input burst and pipelines highlighting without waiting for an acknowledgement', async () => {
	using model = new TextModel('function item() {}');
	const calls: string[] = [];
	const releases: (() => void)[] = [];
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None,
		generation: 1,
		async open() { },
		update(params) { calls.push(`update-${params.revision}`); return new Promise<void>(resolve => releases.push(resolve)); },
		async query(params) { calls.push(`query-${params.revision}`); return { revision: params.revision, rows: [], facts: null, brackets: [], parseMs: 0, queryMs: 0, incremental: true }; },
		async analyze() { throw new Error('unused'); },
		async selectionRanges() { throw new Error('unused'); },
		async close() { calls.push('close'); },
	};
	const session = createAppServerTreeSitterSession(api, model, 'burst');
	using listener = model.onDidChangeContent(change => session.update(change));
	await session.request('highlight', {}, CancellationToken.None);
	calls.length = 0;
	for (let index = 0; index < 10; index++) model.applyOperations([{ range: new Range(1, 14, 1, 14), text: 'x' }]);
	await Promise.resolve();
	assert.deepEqual(calls, [], 'typing alone leaves transport outside the input task');
	await session.request('highlight', {}, CancellationToken.None);
	assert.deepEqual(calls, ['update-11', 'query-11']);
	for (let index = 0; index < 80; index++) {
		model.applyOperations([{ range: new Range(1, 14, 1, 14), text: 'x' }]);
		await Promise.resolve();
	}
	const latest = session.request('highlight', {}, CancellationToken.None);
	await Promise.resolve();
	assert.deepEqual(calls, ['update-11', 'query-11']);
	releases.shift()!();
	await latest;
	assert.deepEqual(calls, ['update-11', 'query-11', 'update-91', 'query-91']);
	session.dispose();
	for (const release of releases) release();
});

test('Rust input batches preserve Unicode, overlapping edits, multiple cursors, EOL and undo', async () => {
	using model = new TextModel('# 😀é\n\n正文\n');
	let text = '', revision = 0;
	const updates: number[] = [];
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None, generation: 1,
		async open(params) { text = params.text; revision = params.revision; },
		async update(params) {
			assert.equal(params.previousRevision, revision);
			assert.ok(params.edits.length <= 1024);
			for (const edit of [...params.edits].reverse()) text = text.slice(0, edit.startOffset) + edit.text + text.slice(edit.endOffset);
			revision = params.revision;
			updates.push(revision);
		},
		async query(params) {
			assert.equal(revision, params.revision);
			assert.equal(text, model.getValue());
			return { revision, rows: [], facts: null, brackets: [], parseMs: 0, queryMs: 0, incremental: true };
		},
		async analyze() { throw new Error('unused'); }, async selectionRanges() { throw new Error('unused'); }, async close() { },
	};
	using session = createAppServerTreeSitterSession(api, model, 'composed');
	using listener = model.onDidChangeContent(change => session.update(change));
	await session.request('highlight', {}, CancellationToken.None);
	for (const piece of [' ', 'PERF', '_', 'MARK']) {
		const column = model.getLineLength(1) + 1;
		model.applyOperations([{ range: new Range(1, column, 1, column), text: piece }]);
	}
	model.applyOperations([{ range: new Range(1, 8, 1, 12), text: '新🦀\n行' }]);
	model.applyOperations([{ range: new Range(1, 1, 1, 1), text: '前' }, { range: new Range(4, 1, 4, 1), text: '后' }]);
	model.setEOL(1);
	model.applyOperations([{ range: new Range(2, 1, 2, 1), text: '尾' }]);
	await session.request('facts', {}, CancellationToken.None);
	assert.deepEqual(updates, [model.version], 'one update covers the entire synchronous burst');
	model.pushStackElement();
	model.undo();
	assert.equal(updates.length, 2, 'history reaches the backend before synchronous editor listeners finish');
	await session.request('facts', {}, CancellationToken.None);
	assert.equal(updates.length, 2);
	model.setValue('x\n'.repeat(1025));
	await session.request('facts', {}, CancellationToken.None);
	const cursors = Array.from({ length: 1025 }, (_, index) => ({ range: new Range(index + 1, 1, index + 1, 1), text: '前' }));
	model.applyOperations(cursors.filter((_, index) => index % 2 === 0));
	model.applyOperations(cursors.filter((_, index) => index % 2 !== 0));
	await session.request('facts', {}, CancellationToken.None);
	assert.deepEqual(updates.slice(-2), [model.version - 2, model.version], 'oversized batches preserve their base without sending intermediate versions');
});

test('Rust session drops cancelled intermediate queries and unsent edits on disposal', async () => {
	using model = new TextModel('abc');
	const calls: string[] = [];
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None, generation: 1,
		async open() { }, async update() { calls.push('update'); },
		async query(params) { calls.push(`query-${params.revision}`); return { revision: params.revision, rows: [], facts: null, brackets: [], parseMs: 0, queryMs: 0, incremental: true }; },
		async analyze() { throw new Error('unused'); }, async selectionRanges() { throw new Error('unused'); }, async close() { calls.push('close'); },
	};
	using session = createAppServerTreeSitterSession(api, model, 'cancelled');
	using listener = model.onDidChangeContent(change => session.update(change));
	await session.request('highlight', {}, CancellationToken.None);
	const controller = new CancellationTokenSource();
	model.applyOperations([{ range: new Range(1, 4, 1, 4), text: 'x' }]);
	const obsolete = session.request('facts', {}, controller.token);
	const superseded = session.request('selection', { ranges: [new Range(1, 1, 1, 2)] }, CancellationToken.None);
	controller.dispose(true);
	model.applyOperations([{ range: new Range(1, 5, 1, 5), text: 'y' }]);
	await assert.rejects(obsolete);
	await assert.rejects(superseded, /Obsolete syntax query/);
	await session.request('facts', {}, CancellationToken.None);
	assert.deepEqual(calls, ['query-1', 'update', 'query-3']);
	model.applyOperations([{ range: new Range(1, 6, 1, 6), text: 'z' }]);
	session.dispose();
	await Promise.resolve();
	assert.deepEqual(calls, ['query-1', 'update', 'query-3', 'close']);
});

test('Rust facts apply text shifts and splices, and recover from a cancelled unobserved revision', async () => {
	using model = new TextModel('function a() {}\nfunction b() {}');
	const replies: SyntaxQueryResult[] = [];
	const requested: (number | undefined)[] = [];
	const r = (row: number, start: number, end: number) => ({ start: { lineIndex: row, columnIndex: start }, end: { lineIndex: row, columnIndex: end } });
	const sym = (name: string, row: number) => ({ name, kind: 'function' as const, range: r(row, 0, 15), selectionRange: r(row, 9, 10) });
	const delta = (revision: number, facts: NonNullable<SyntaxQueryResult['facts']>): SyntaxQueryResult => ({ revision, facts, rows: [], brackets: [], parseMs: 0, queryMs: 0, incremental: true });
	const empty = { start: 0, deleteCount: 0, items: [] };
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None,
		generation: 1, async open() { }, async update() { }, async close() { },
		async query(params, signal) { requested.push(params.factsRevision); await Promise.resolve(); signal.throwIfAborted(); return replies.shift()!; },
		async analyze() { throw new Error('unused'); }, async selectionRanges() { throw new Error('unused'); },
	};
	const session = createAppServerTreeSitterSession(api, model, 'deltas');
	using listener = model.onDidChangeContent(change => session.update(change));
	replies.push(delta(1, { baseRevision: null, edits: [], symbols: { ...empty, items: [sym('a', 0), sym('b', 1)] }, folds: { ...empty, items: [{ startLineIndex: 0, endLineIndex: 1 }] }, diagnostics: empty }));
	const initial = (await session.request('facts', {}, CancellationToken.None)).facts!;
	model.applyOperations([{ range: new Range(1, 1, 1, 1), text: '\n' }]);
	replies.push(delta(2, { baseRevision: 1, edits: [{ range: r(0, 0, 0), end: { lineIndex: 1, columnIndex: 0 } }], symbols: { ...empty, start: 0, deleteCount: 1, items: [sym('aNew', 1)] }, folds: empty, diagnostics: empty }));
	replies.unshift(delta(1, { baseRevision: null, edits: [], symbols: empty, folds: empty, diagnostics: empty }));
	await assert.rejects(session.request('facts', {}, CancellationToken.None), /Obsolete syntax result/);
	const next = (await session.request('facts', {}, CancellationToken.None)).facts!;
	assert.deepEqual(next.symbols.map(symbol => [symbol.name, symbol.range.startLineNumber]), [['aNew', 2], ['b', 3]]);
	assert.deepEqual(next.folds, [{ startLineIndex: 1, endLineIndex: 2 }]);
	assert.equal(initial.symbols[1]!.range.startLineNumber, 2, 'a captured base is immutable');

	model.applyOperations([{ range: new Range(1, 1, 3, 1), text: '\nfunction aNew() {}\n' }]);
	replies.push(delta(3, { baseRevision: 2, edits: [{ range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 2, columnIndex: 0 } }, end: { lineIndex: 2, columnIndex: 0 } }], symbols: empty, folds: empty, diagnostics: empty }));
	const replaced = (await session.request('facts', {}, CancellationToken.None)).facts!;
	assert.deepEqual(replaced.folds, [{ startLineIndex: 0, endLineIndex: 2 }], 'a multiline replacement can move interior starts even with zero net line delta');

	const controller = new CancellationTokenSource();
	const cancelled = session.request('facts', {}, controller.token);
	controller.dispose(true);
	await assert.rejects(cancelled);
	// The backend may have advanced without the consumer observing its result.
	// Its full response resets the baseline to the current revision.
	model.setValue('function fresh() {}');
	replies.push(delta(4, { baseRevision: null, edits: [], symbols: { ...empty, items: [sym('fresh', 0)] }, folds: empty, diagnostics: empty }));
	const recovered = (await session.request('facts', {}, CancellationToken.None)).facts!;
	assert.deepEqual(recovered.symbols.map(symbol => symbol.name), ['fresh']);
	model.applyOperations([{ range: new Range(1, 20, 1, 20), text: ' ' }]);
	replies.push(delta(5, { baseRevision: 4, edits: [], symbols: empty, folds: empty, diagnostics: empty }));
	const unchanged = (await session.request('facts', {}, CancellationToken.None)).facts!;
	assert.equal(unchanged.symbols, recovered.symbols, 'unchanged revisions preserve symbol identities');
	assert.equal(unchanged.folds, recovered.folds);
	assert.equal(unchanged.diagnostics, recovered.diagnostics);
	assert.deepEqual(requested, [undefined, 1, 1, 2, 3, 4]);
	session.dispose();
});

test('Python default queries highlight decorators, functions and Unicode strings after an edit', async () => {
	using model = new TextModel('@decorator\ndef greet(name):\n    return "你好🙂"\n');
	using value = backend(model, 'python');
	await value.whenReady(CancellationToken.None);
	const captures = tokens(value, model).flatMap(row => row.tokens);
	assert.ok(captures.some(token => token.text === 'def' && token.type === 'keyword'));
	assert.ok(captures.some(token => token.text === 'greet' && token.type === 'function'));
	assert.ok(captures.some(token => token.text.includes('你好🙂') && token.type === 'string'));
	model.applyEdits([{ range: new Range(3, 13, 3, 13), text: 'updated ' }]);
	await value.whenReady(CancellationToken.None);
	await assertFresh(value, model, 'python');
});

test('a large Rust document paints a bounded prefix without certifying it as accurate', async () => {
	using model = new TextModel('// comment\n'.repeat(100_000), { languageId: 'javascript' });
	const opened: [string, number][] = [];
	const closed: string[] = [];
	const full = new DeferredPromise<void>();
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None, generation: 1,
		async open(params) { opened.push([params.documentId, params.text.length]); },
		async close(params) { closed.push(params.documentId); },
		async query(params) {
			const prefix = params.documentId.endsWith('-prefix');
			if (!prefix) await full.p;
			return {
				revision: params.revision, incremental: false, parseMs: 1, queryMs: 1, facts: null, brackets: [],
				rows: [{ row: 0, tokens: [{ start: 0, end: 10, name: prefix ? 'comment' : 'source' }] }],
			};
		},
		async update() { }, async analyze() { throw new Error(); }, async selectionRanges() { throw new Error(); },
	};
	const session = createAppServerTreeSitterSession(api, model, 'large');
	using value = new TreeSitterSyntaxTokenBackend(model, session, tokenType => ({ tokenType }));
	await session.initialPaint;
	assert.deepEqual(closed, ['large-prefix']);
	assert.equal(value.getLanguageTokens(1)[0]?.tokenType, 'comment');
	assert.equal(value.hasAccurateTokensForLine(1), false);
	assert.deepEqual(value.getTokenCaptures(1), []);
	await full.complete();
	await value.whenReady(CancellationToken.None);
	assert.deepEqual(opened, [['large-prefix', 96 * 11], ['large', model.getValueLength()]]);
	assert.equal(value.getTokenCaptures(1)[0]?.name, 'source');
});

test('a slow prefix can paint while the full Rust document is opening', async () => {
	using model = new TextModel('// comment\n'.repeat(100_000), { languageId: 'javascript' });
	const opening = new DeferredPromise<void>();
	const full = new DeferredPromise<void>();
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None, generation: 1,
		async open(params) {
			if (params.documentId === 'slow') {
				await opening.complete();
				await full.p;
			}
		},
		async query(params) {
			await opening.p;
			return {
				revision: params.revision, incremental: false, parseMs: 1, queryMs: 1, facts: null, brackets: [],
				rows: [{ row: 0, tokens: [{ start: 0, end: 10, name: 'comment' }] }],
			};
		},
		async close() { }, async update() { }, async analyze() { throw new Error(); }, async selectionRanges() { throw new Error(); },
	};
	using session = createAppServerTreeSitterSession(api, model, 'slow');
	try {
		assert.equal((await session.initialPaint)?.rows?.[0]?.tokens[0]?.name, 'comment');
	} finally {
		await full.complete();
	}
});

test('first paint arriving after an edit is ignored', async () => {
	using model = new TextModel('abc');
	const full = new DeferredPromise<void>();
	const revision = model.version;
	using value = new TreeSitterSyntaxTokenBackend(model, {
		initialPaint: Promise.resolve({ revision, rows: [{ row: 0, tokens: [{ start: 0, end: 2, name: 'stale' }] }] }),
		update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request() { await full.p; return { revision: model.version, rows: [], measures: [] }; },
	}, tokenType => ({ tokenType }));
	model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'x' }]);
	await Promise.resolve();
	assert.deepEqual(value.getLanguageTokens(1), []);
	await full.complete();
	await value.whenReady(CancellationToken.None);
});

test('certified member edits update UTF-16 tokens and bracket endpoints synchronously and still send the text', async () => {
	using model = new TextModel('/*😀*/ obj.value + (2);\nobj.other;');
	const updates: number[] = [], requests: number[] = [];
	const measures: TreeSitterTokenizationMeasure[] = [];
	using value = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust', update(change) { updates.push(change.version); }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request() {
			requests.push(model.version);
			const line = model.getLineContent(1), left = line.indexOf('(') + 1;
			return {
				revision: model.version, measures: [],
				rows: [
					{
						row: 0, tokens: [{ start: line.indexOf('.') + 1, end: line.indexOf(' +'), name: 'property', stableIdentifier: true },
						{ start: left, end: left + 1, name: 'number' }]
					},
					{ row: 1, tokens: [{ start: 4, end: 9, name: 'property' }] },
				],
				brackets: [{
					text: '(', closeText: ')', opening: new Range(1, left, 1, left + 1),
					closing: new Range(1, left + 2, 1, left + 3), range: new Range(1, left, 1, left + 3), level: 0, equalLevel: 0, minIndent: 0
				}]
			};
		},
	}, () => undefined, sample => measures.push(sample));
	value.setVisibleLines([{ startLineNumber: 1, endLineNumber: 2 }]);
	await value.whenReady(CancellationToken.None);
	const second = value.getTokenCaptures(2);
	const at = model.getLineContent(1).indexOf('value') + 3;
	for (const [removed, text] of [[0, 'x_$0'], [4, ''], [1, 't']] as const) {
		model.applyOperations([{ range: new Range(1, at, 1, at + removed), text }]);
		assert.equal(value.modelVersion, model.version);
		assert.equal(value.getTokenCaptures(2), second);
		const line = model.getLineContent(1);
		assert.deepEqual(value.getTokenCaptures(1).map(t => line.slice(t.start, t.end)), [line.split('.')[1]!.split(' ')[0], '2']);
		const [pair] = value.getBracketPairs(new Range(1, 1, 1, line.length + 1));
		assert.equal(model.getValueInRange(pair!.range), '(2)');
		assert.equal(model.getValueInRange(pair!.closing!), ')');
	}
	assert.deepEqual(updates, [2, 3, 4]);
	assert.deepEqual(requests, [1]);
	assert.deepEqual(measures.map(m => m.operation), ['reuse', 'reuse', 'reuse']);
	for (const [line, column, text] of [[2, 7, 'x'], [1, at - 2, 'x'], [1, at, '/*'], [1, at, '😀']] as const) {
		model.applyOperations([{ range: new Range(line, column, line, column), text }]);
		assert.equal(value.hasAccurateTokensForLine(line), false);
		await value.whenReady(CancellationToken.None);
	}
	assert.deepEqual(requests, [1, 5, 6, 7, 8]);
});

test('certified member suffix edits preserve cold JS captures and the closing bracket at the insertion point', async () => {
	using model = new TextModel('const value0 = (input.d);');
	using worker = workerFor('javascript');
	const ranges = [{ startLineNumber: 1, endLineNumber: 1 }];
	const cold = async () => {
		const document = model.version;
		worker.handleNotification({ kind: 'open', document, revision: document, language: 'javascript', text: model.getValue(), eol: model.getEOL() });
		return worker.handleRequest({ document, revision: document, operation: 'highlight', ranges }, CancellationToken.None);
	};
	const requests: number[] = [];
	using value = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request() {
			requests.push(model.version);
			const result = await cold();
			return {
				...result, rows: result.rows!.map(row => ({
					row: row.row, tokens: row.tokens.map(t =>
						t.name === 'property' || t.name === 'variable' && t.start === 6 ? { ...t, stableIdentifier: true } : t)
				}))
			};
		},
	}, () => undefined);
	await value.whenReady(CancellationToken.None);
	for (const [remove, text] of [[0, 'efault'], [6, 'elete'], [0, '_$0'], [8, '']] as const) {
		const end = model.getLineContent(1).indexOf(')') + 1;
		model.applyOperations([{ range: new Range(1, end - remove, 1, end), text }]);
		assert.equal(value.modelVersion, model.version);
		const expected = await cold();
		const captures = value.getTokenCaptures(1).map(({ stableIdentifier: _, ...token }) => token);
		assert.deepEqual(captures, expected.rows![0]!.tokens);
		assert.deepEqual(value.getBracketPairs(new Range(1, 1, 1, model.getLineMaxColumn(1))), expected.brackets);
	}
	assert.deepEqual(requests, [1]);
	// A variable binding may acquire a keyword or builtin predicate at its edge.
	model.applyOperations([{ range: new Range(1, 13, 1, 13), text: 'x' }]);
	await value.whenReady(CancellationToken.None);
	assert.deepEqual(requests, [1, 6]);
});

test('exact inverse edits restore all visible captures and bracket pairs but always update the document and its facts', async () => {
	using model = new TextModel('function f() {\r\n  return "😀";\r\n}\r\n// */');
	using worker = workerFor('javascript');
	const open = (document: number) => worker.handleNotification({
		kind: 'open', document, revision: model.version,
		language: 'javascript', text: model.getValue(), eol: model.getEOL()
	});
	open(1);
	const highlights: number[] = [], updates: number[] = [], facts: number[] = [];
	const ranges = [{ startLineNumber: 1, endLineNumber: 4 }];
	const samples: TreeSitterTokenizationMeasure[] = [];
	using value = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust', independentFacts: true,
		update(change) {
			updates.push(change.version);
			worker.handleNotification({ kind: 'update', document: 1, change });
		},
		setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		request(operation, data, token) {
			if (operation === 'highlight') highlights.push(model.version);
			if (operation === 'facts') facts.push(model.version);
			return worker.handleRequest({ ...data, document: 1, revision: model.version, operation }, token);
		}
	}, () => undefined, sample => samples.push(sample));
	value.setVisibleLines(ranges);
	await value.whenReady(CancellationToken.None);
	for (const version of [2, 3, 4, 5]) {
		const insert = version % 2 === 0;
		model.applyOperations([{ range: new Range(1, 1, 1, insert ? 1 : 3), text: insert ? '/*' : '' }]);
		if (version > 2) {
			assert.equal(value.modelVersion, version);
			assert.ok(value.hasAccurateTokensForLine(3));
		}
		await value.whenReady(CancellationToken.None);
		open(version);
		const cold = await worker.handleRequest({ document: version, revision: version, operation: 'highlight', ranges }, CancellationToken.None);
		for (const row of cold.rows!) assert.deepEqual(value.getTokenCaptures(row.row + 1), row.tokens);
		assert.deepEqual(value.getBracketPairs(new Range(1, 1, 4, 6)), cold.brackets);
		const expected = await worker.handleRequest({ document: version, revision: version, operation: 'facts' }, CancellationToken.None);
		assert.deepEqual(await value.getFacts(CancellationToken.None), expected.facts);
	}
	assert.deepEqual(highlights, [1, 2]);
	assert.deepEqual(updates, [2, 3, 4, 5]);
	assert.deepEqual(facts, updates);
	assert.deepEqual(samples.filter(m => m.operation === 'reuse').map(m => m.reuseKind), ['inverse', 'inverse', 'inverse']);
});

test('viewport restoration rejects a new spelling, a different offset, a changed tab size and uncovered lines', async () => {
	for (const variant of ['spelling', 'offset', 'tab', 'viewport', 'eol', 'oversize']) {
		using model = new TextModel('abc\ndef');
		const calls: number[] = [];
		using value = new TreeSitterSyntaxTokenBackend(model, {
			execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
			async request(_operation, data) {
				calls.push(model.version);
				const { ranges } = data as { ranges: { startLineNumber: number; }[]; };
				return { revision: model.version, measures: [], rows: ranges.map(r => ({ row: r.startLineNumber - 1, tokens: [] })) };
			},
		}, () => undefined);
		await value.whenReady(CancellationToken.None);
		const text = variant === 'oversize' ? 'x'.repeat(8193) : 'x';
		model.applyOperations([{ range: new Range(1, 1, 1, 1), text }]);
		await value.whenReady(CancellationToken.None);
		if (variant === 'tab') model.updateOptions({ tabSize: 7 });
		if (variant === 'viewport') value.setVisibleLines([{ startLineNumber: 2, endLineNumber: 2 }]);
		if (variant === 'eol') model.setEOL(1);
		await value.whenReady(CancellationToken.None);
		const at = variant === 'offset' ? 2 : 1;
		model.applyOperations([{ range: new Range(1, at, 1, at + text.length), text: '' }]);
		await value.whenReady(CancellationToken.None);
		if (variant === 'spelling') {
			assert.equal(calls.at(-1), model.version - 1);
			model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'y' }]);
			await value.whenReady(CancellationToken.None);
		}
		assert.equal(calls.at(-1), model.version, variant);
	}
});

test('a rejected structure request is evicted without evicting a newer revision or retrying a cancelled consumer', async () => {
	using model = new TextModel('class Item {}');
	const replies: DeferredPromise<void>[] = [];
	const facts = { folds: [], symbols: [], diagnostics: [] };
	using value = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request(operation) {
			const revision = model.version;
			if (operation === 'facts') {
				const reply = new DeferredPromise<void>();
				replies.push(reply);
				await reply.p;
				return { revision, facts, measures: [] };
			}
			return { revision, rows: [{ row: 0, tokens: [] }], measures: [] };
		}
	}, () => undefined);
	await value.whenReady(CancellationToken.None);
	await assert.rejects(value.getFacts(CancellationToken.Cancelled));
	assert.equal(replies.length, 0);
	const failed = assert.rejects(value.getFacts(CancellationToken.None), /offline/);
	await replies[0]!.error(new Error('offline'));
	await failed;
	const obsolete = assert.rejects(value.getFacts(CancellationToken.None));
	model.applyOperations([{ range: new Range(1, 9, 1, 9), text: 'x' }]);
	const live = value.getFacts(CancellationToken.None);
	await replies[1]!.complete();
	await obsolete;
	using cancelled = new CancellationTokenSource();
	const other = assert.rejects(value.getFacts(cancelled.token));
	cancelled.cancel();
	await other;
	const joined = value.getFacts(CancellationToken.None);
	assert.equal(replies.length, 3);
	await replies[2]!.complete();
	assert.equal(await joined, facts);
	assert.equal(await live, facts);
	assert.equal(await value.getFacts(CancellationToken.None), facts);
	assert.equal(replies.length, 3);
});

test('rapid viewport changes await the last highlight before retrying shared structure once', async () => {
	using model = new TextModel('one\ntwo\nthree');
	const paints: DeferredPromise<void>[] = [];
	const facts = { folds: [], symbols: [], diagnostics: [] };
	const samples: TreeSitterTokenizationMeasure[] = [];
	let attempts = 0;
	using value = new TreeSitterSyntaxTokenBackend(model, {
		execution: 'rust', update() { }, setTabSize() { }, dispose() { }, [Symbol.dispose]() { },
		async request(operation, _data, token) {
			if (operation === 'facts') {
				if (++attempts === 1) await new Promise((_, reject) => token.onCancellationRequested(() => reject(new Error('preempted'))));
				return { revision: model.version, facts, measures: [] };
			}
			const paint = new DeferredPromise<void>();
			paints.push(paint);
			if (paints.length > 1) await paint.p;
			return { revision: model.version, rows: [], measures: [] };
		},
	}, () => undefined, sample => samples.push(sample));
	await value.whenReady(CancellationToken.None);
	const first = value.getFacts(CancellationToken.None), second = value.getFacts(CancellationToken.None);
	for (const line of [2, 3]) {
		value.setVisibleLines([{ startLineNumber: line, endLineNumber: line }]);
		await Promise.resolve();
	}
	await paints[1]!.complete();
	assert.equal(attempts, 1);
	await paints[2]!.complete();
	assert.equal(await first, facts);
	assert.equal(await second, facts);
	assert.equal(attempts, 2);
	assert.deepEqual(samples.filter(s => s.operation === 'facts').map(s => s.cancellation), ['viewport']);
});

test('an independent structure query waits for acknowledged text without blocking a viewport or restarting on scroll', async () => {
	using model = new TextModel('one\ntwo');
	const acknowledged = new DeferredPromise<void>(), structure = new DeferredPromise<void>();
	const entered = new DeferredPromise<void>();
	const calls: string[] = [];
	const api: ISyntaxApi = {
		_serviceBrand: undefined,
		isAvailable: true, generation: 1, onDidChangeConnection: Event.None,
		async open() { }, async update() { await acknowledged.p; },
		async query(params, signal) {
			calls.push(params.kind + '-' + params.revision);
			const empty = { start: 0, deleteCount: 0, items: [] };
			if (params.kind === 'facts') {
				await entered.complete();
				await structure.p;
				signal.throwIfAborted();
			}
			return {
				revision: params.revision, brackets: [], parseMs: 0, queryMs: 0, incremental: true,
				rows: params.ranges.map(r => ({ row: r.startLineIndex, tokens: [] })),
				facts: params.kind === 'facts' ? { baseRevision: null, edits: [], symbols: empty, folds: empty, diagnostics: empty } : null
			};
		},
		async analyze() { throw new Error('unused'); }, async selectionRanges() { throw new Error('unused'); }, async close() { },
	};
	using value = new TreeSitterSyntaxTokenBackend(model, createAppServerTreeSitterSession(api, model, 'independent'), () => undefined);
	await value.whenReady(CancellationToken.None);
	assert.equal(value.getSharedDocumentId(1), 'independent');
	model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'x' }]);
	assert.deepEqual(calls, ['highlight-1', 'highlight-2'], 'dispatch visible syntax before returning from the edit');
	assert.equal(value.getSharedDocumentId(2), undefined);
	const facts = value.getFacts(CancellationToken.None);
	await value.whenReady(CancellationToken.None);
	assert.deepEqual(calls, ['highlight-1', 'highlight-2']);
	await acknowledged.complete();
	await entered.p;
	assert.equal(value.getSharedDocumentId(1), undefined);
	assert.equal(value.getSharedDocumentId(2), 'independent');
	value.setVisibleLines([{ startLineNumber: 2, endLineNumber: 2 }]);
	await value.whenReady(CancellationToken.None);
	assert.ok(value.hasAccurateTokensForLine(2));
	await structure.complete();
	assert.equal(await facts, await value.getFacts(CancellationToken.None));
	assert.deepEqual(calls, ['highlight-1', 'highlight-2', 'facts-2', 'highlight-2']);
	Object.assign(api, { generation: 2 });
	assert.equal(value.getSharedDocumentId(2), undefined);
});

const modelFeatures = registerTextModelFeatures(createTextModelFeatures);
afterModelFeatures(() => modelFeatures.dispose());
