import { SymbolKind } from '../../../../../editor/common/languages.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import { Range } from '../../../../../editor/common/core/range.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { OutlineModel } from '../../../../../editor/contrib/documentSymbols/browser/outlineModel.js';
import { FoldingRangeService } from '../../../../../editor/contrib/folding/common/languageFoldingRanges.js';
import { TestLanguageFeaturesService as LanguageFeaturesService } from '../../../../../editor/test/common/testLanguageFeaturesService.js';
import { AppServerSyntaxProviders, projectAppServerSyntaxFoldingRanges, projectAppServerSyntaxSymbols, syntaxLanguageForEditorLanguage } from '../../browser/appServerSyntaxProviders.js';
import { createSyntaxWorker, SyntaxProviderWorker } from '../../../../../editor/common/services/editorWebWorker.js';

test('Frontend tokens remain independent of App Server diagnostics, symbols, folds, and selection ranges', async () => {
	using model = new TextModel('fn main() {\n  /* hi\n  */\n}\n', { languageId: 'rust' });
	using languages = new LanguageFeaturesService();
	let analyzeCalls = 0;
	let selectionCalls = 0;
	let workerCalls = 0;
	const closed: string[] = [];
	using providers = new AppServerSyntaxProviders(languages, {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None,
		query: async () => { throw new Error('TextMate providers must not query the shared tree'); },
		generation: 1,
		open: async () => { },
		update: async () => { },
		analyze: async params => {
			analyzeCalls += 1;
			return {
				revision: params.revision,
				hasErrors: true,
				tokens: [
					{ kind: 'variable', range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 0, columnIndex: 7 } } },
					{ kind: 'keyword', range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 0, columnIndex: 2 } } },
					{ kind: 'function', range: { start: { lineIndex: 0, columnIndex: 3 }, end: { lineIndex: 0, columnIndex: 7 } } },
					{ kind: 'comment', range: { start: { lineIndex: 1, columnIndex: 2 }, end: { lineIndex: 2, columnIndex: 4 } } },
				],
				foldingRanges: [{ range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 3, columnIndex: 1 } } }],
				symbols: [{ name: 'main', kind: 'function', range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 3, columnIndex: 1 } }, selectionRange: { start: { lineIndex: 0, columnIndex: 3 }, end: { lineIndex: 0, columnIndex: 7 } } }],
				diagnostics: [{ kind: 'missing', range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 0, columnIndex: 2 } } }],
			};
		},
		selectionRanges: async params => {
			selectionCalls += 1;
			return { revision: params.revision, ranges: [{ range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 3, columnIndex: 1 } } }] };
		},
		close: async params => { closed.push(params.documentId); },
	});
	for (const languageId of ['json', 'jsonc']) {
		using jsonModel = new TextModel('{}', { languageId });
		assert.deepEqual(languages.syntaxProvider.getDiagnosticProviders(languageId), []);
		assert.equal(languages.documentSymbolProvider.ordered(jsonModel).length, 1);
		assert.equal(languages.foldingRangeProvider.ordered(jsonModel).length, 1);
		assert.equal(languages.selectionRangeProvider.ordered(jsonModel).length, 1);
	}
	using syntax = createSyntaxWorker(languages.syntaxProvider, {
		workerFactory: () => ({
			run: async request => {
				workerCalls += 1;
				return request.lane === 'tokens' ? { lane: 'tokens' as const, value: { tokens: [{ range: new Range(1, 1, 1, 3), tokenType: 'keyword', modifiers: [] }] } } : { lane: 'diagnostics' as const, value: { diagnostics: [] } };
			},
			dispose() { },
			[Symbol.dispose]() { },
		}),
	});
	using folding = new FoldingRangeService(model, languages.foldingRangeProvider);
	using diagnosticsWorker = new SyntaxProviderWorker(languages.syntaxProvider, undefined, undefined, model);

	const tokens = await syntax.run({ requestId: 1, lane: 'tokens', payload: { languageId: 'rust' }, snapshot: model.createVersionedSnapshot() }, CancellationToken.None);
	assert.equal(analyzeCalls, 0, 'Lexical tokens must not request backend analysis');
	assert.equal(workerCalls, 1);
	const diagnostics = await diagnosticsWorker.run({ requestId: 2, lane: 'diagnostics', payload: { languageId: 'rust' }, snapshot: model.createVersionedSnapshot() }, CancellationToken.None);
	assert.equal(tokens.lane, 'tokens');
	assert.equal(diagnostics.lane, 'diagnostics');
	if (tokens.lane !== 'tokens' || diagnostics.lane !== 'diagnostics') throw new Error('Unexpected lane');
	const outline = await OutlineModel.create(languages.documentSymbolProvider, model, CancellationToken.None, error => { throw error; });
	const documentSymbols = outline?.getTopLevelSymbols() ?? [];
	const foldingRanges = await folding.provideFoldingRanges('rust');
	const token = CancellationToken.None;
	const structural = await languages.selectionRangeProvider.ordered(model)[0]!.provideSelectionRanges(model, [new Range(1, 4, 1, 8)].map(range => range.getStartPosition()), token);

	assert.equal(analyzeCalls, 1);
	assert.equal(workerCalls, 1);
	assert.deepEqual(tokens.value.tokens.map(token => [token.range.getStartPosition().lineNumber, token.range.getStartPosition().column, token.range.getEndPosition().lineNumber, token.range.getEndPosition().column, token.tokenType]), [
		[1, 1, 1, 3, 'keyword'],
	]);
	assert.ok(diagnostics.value.diagnostics.some(diagnostic => diagnostic.code === 'syntax-missing' && diagnostic.source === 'ash-syntax'));
	assert.deepEqual(documentSymbols.map(symbol => [symbol.name, symbol.kind]), [['main', SymbolKind.Function]]);
	assert.deepEqual(foldingRanges, [{ start: 1, end: 4 }]);
	assert.equal(await folding.provideFoldingRanges('rust'), foldingRanges);
	assert.ok(structural);
	assert.equal(model.getTextInRange(Range.lift(structural[0]![0]!.range)), 'fn main() {\n  /* hi\n  */\n}');
	assert.equal(selectionCalls, 1);
	model.dispose();
	await Promise.resolve();
	await Promise.resolve();
	assert.deepEqual(closed, [model.id]);
});

test('App Server syntax maps only supported editor languages', () => {
	assert.equal(syntaxLanguageForEditorLanguage('javascriptreact'), 'javascriptreact');
	assert.equal(syntaxLanguageForEditorLanguage('rust'), 'rust');
	assert.equal(syntaxLanguageForEditorLanguage('typescriptreact'), 'typescriptreact');
	assert.equal(syntaxLanguageForEditorLanguage('shellscript'), 'shell');
	assert.equal(syntaxLanguageForEditorLanguage('shell'), 'shell');
	assert.equal(syntaxLanguageForEditorLanguage('markdown'), 'markdown');
});

test('App Server parser sessions follow each model revision and release independently', async () => {
	using first = new TextModel('fn first() {}\n', { languageId: 'rust' });
	using second = new TextModel('fn second() {}\n', { languageId: 'rust' });
	using languages = new LanguageFeaturesService();
	const requests: { documentId: string; revision: number; }[] = [];
	const opened: { documentId: string; revision: number; text: string; }[] = [];
	const updated: { documentId: string; previousRevision: number; revision: number; text: string; }[] = [];
	const closed: string[] = [];
	using providers = new AppServerSyntaxProviders(languages, {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None,
		query: async () => { throw new Error('TextMate providers must not query the shared tree'); },
		generation: 1,
		open: async params => { opened.push({ documentId: params.documentId, revision: params.revision, text: params.text }); },
		update: async params => { updated.push({ documentId: params.documentId, previousRevision: params.previousRevision, revision: params.revision, text: params.edits[0]?.text ?? '' }); },
		analyze: async params => {
			requests.push({ documentId: params.documentId, revision: params.revision });
			return { revision: params.revision, hasErrors: false, tokens: [], foldingRanges: [], symbols: [], diagnostics: [] };
		},
		selectionRanges: async params => ({ revision: params.revision, ranges: [] }),
		close: async params => { closed.push(params.documentId); },
	});
	const token = CancellationToken.None;
	const symbols = async (model: TextModel): Promise<void> => {
		const provider = languages.documentSymbolProvider.ordered(model)[0]!;
		await provider.provideDocumentSymbols(model, token);
	};

	await symbols(first);
	await symbols(second);
	await symbols(first);
	first.setValue('fn renamed() {}\n');
	await symbols(first);
	assert.deepEqual(requests, [
		{ documentId: first.id, revision: 1 },
		{ documentId: second.id, revision: 1 },
		{ documentId: first.id, revision: first.version },
	]);
	assert.deepEqual(opened, [
		{ documentId: first.id, revision: 1, text: 'fn first() {}\n' },
		{ documentId: second.id, revision: 1, text: 'fn second() {}\n' },
	]);
	assert.deepEqual(updated, [{ documentId: first.id, previousRevision: 1, revision: first.version, text: 'fn renamed() {}\n' }]);
	first.dispose();
	await Promise.resolve();
	await Promise.resolve();
	assert.deepEqual(closed, [first.id]);
	await symbols(second);
	second.dispose();
	await Promise.resolve();
	await Promise.resolve();
	assert.deepEqual(closed, [first.id, second.id]);
});

test('Selection-only parser sessions close with their editor model', async () => {
	using model = new TextModel('fn selected() {}\n', { languageId: 'rust' });
	using languages = new LanguageFeaturesService();
	const selected: { documentId: string; revision: number; text: string; }[] = [];
	const closed: string[] = [];
	using providers = new AppServerSyntaxProviders(languages, {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None,
		query: async () => { throw new Error('TextMate providers must not query the shared tree'); },
		generation: 1,
		open: async () => { },
		update: async () => { },
		analyze: async () => { throw new Error('Selection must not request full analysis'); },
		selectionRanges: async params => {
			selected.push({ documentId: params.documentId, revision: params.revision, text: '' });
			return { revision: params.revision, ranges: [] };
		},
		close: async params => { closed.push(params.documentId); },
	});
	const token = CancellationToken.None;
	const provider = languages.selectionRangeProvider.ordered(model)[0]!;
	const stale = CancellationToken.Cancelled;
	model.setValue('fn renamed() {}\n');
	await provider.provideSelectionRanges(model, [new Range(1, 4, 1, 12)].map(range => range.getStartPosition()), token);
	await provider.provideSelectionRanges(model, [new Position(1, 4)], stale);
	await languages.documentSymbolProvider.ordered(model)[0]!.provideDocumentSymbols(model, stale);
	assert.deepEqual(selected, [{ documentId: model.id, revision: model.version, text: '' }]);
	model.dispose();
	await Promise.resolve();
	await Promise.resolve();
	assert.deepEqual(closed, [model.id]);
});

test('oversized intermediate revisions reopen from the current bounded snapshot', async () => {
	using model = new TextModel('fn initial() {}\n', { languageId: 'rust' });
	using languages = new LanguageFeaturesService();
	const opened: string[] = [];
	let updates = 0;
	using providers = new AppServerSyntaxProviders(languages, {
		_serviceBrand: undefined,
		isAvailable: true, onDidChangeConnection: Event.None,
		query: async () => { throw new Error('TextMate providers must not query the shared tree'); },
		generation: 1,
		open: async params => { opened.push(params.text); },
		update: async () => { updates += 1; },
		analyze: async params => ({ revision: params.revision, hasErrors: false, tokens: [], foldingRanges: [], symbols: [], diagnostics: [] }),
		selectionRanges: async params => ({ revision: params.revision, ranges: [] }),
		close: async () => { },
	});
	const token = CancellationToken.None;
	const provider = languages.documentSymbolProvider.ordered(model)[0]!;
	const request = () => provider.provideDocumentSymbols(model, token);
	await request();
	model.setValue('x'.repeat(4 * 1024 * 1024 + 1));
	model.setValue('fn compact() {}\n');
	await request();
	assert.deepEqual(opened, ['fn initial() {}\n', 'fn compact() {}\n']);
	assert.equal(updates, 0);
});


test('syntax document symbols reconstruct containing scopes from unsorted flat parser ranges', () => {
	using model = new TextModel('outer {\n inner {\n leaf\n }\n}\nother');
	const symbol = (name: string, start: number, end: number) => ({ name, kind: 'function' as const, range: { start: { lineIndex: start, columnIndex: 0 }, end: { lineIndex: end, columnIndex: model.getLineContent(end + 1).length } }, selectionRange: { start: { lineIndex: start, columnIndex: 0 }, end: { lineIndex: start, columnIndex: 1 } } });
	const symbols = projectAppServerSyntaxSymbols({ revision: model.getVersionId(), hasErrors: false, tokens: [], diagnostics: [], foldingRanges: [], symbols: [symbol('leaf', 2, 2), symbol('other', 5, 5), symbol('inner', 1, 3), symbol('outer', 0, 4)] }, model.createVersionedSnapshot());
	const names = (entries: readonly import('../../../../../editor/common/languages.js').DocumentSymbol[]): unknown => entries.map(entry => ({ name: entry.name, children: names(entry.children ?? []) }));
	assert.deepEqual(names(symbols), [{ name: 'outer', children: [{ name: 'inner', children: [{ name: 'leaf', children: [] }] }] }, { name: 'other', children: [] }]);
	assert.ok(Object.isFrozen(symbols[0].children));
});

test('syntax folds ending at a line start leave the following heading or property visible', () => {
	using model = new TextModel('# One\ntext\n# Two\n');
	const result = {
		revision: model.version, hasErrors: false, tokens: [], symbols: [], diagnostics: [], foldingRanges: [
			{ range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 2, columnIndex: 0 } } },
			{ range: { start: { lineIndex: 2, columnIndex: 0 }, end: { lineIndex: 3, columnIndex: 0 } } },
		]
	};
	assert.deepEqual(projectAppServerSyntaxFoldingRanges(result, model.createVersionedSnapshot()), [{ start: 1, end: 2 }]);
});

test('Markdown syntax modules become heading symbols while code modules keep their kind', () => {
	using model = new TextModel('# Heading\ntext', { languageId: 'markdown' });
	const result = {
		revision: model.version, hasErrors: false, tokens: [], foldingRanges: [], diagnostics: [],
		symbols: [{ name: 'Heading', kind: 'module' as const, range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 1, columnIndex: 4 } }, selectionRange: { start: { lineIndex: 0, columnIndex: 2 }, end: { lineIndex: 0, columnIndex: 9 } } }],
	};
	assert.equal(projectAppServerSyntaxSymbols(result, model.createVersionedSnapshot(), 'markdown')[0].kind, SymbolKind.String);
	assert.equal(projectAppServerSyntaxSymbols(result, model.createVersionedSnapshot(), 'rust')[0].kind, SymbolKind.Module);
});
