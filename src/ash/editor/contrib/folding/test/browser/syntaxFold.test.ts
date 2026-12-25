import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import type { FoldingRange, FoldingRangeProvider, FoldingRangeUpdate } from '../../../../common/languages.js';
import { LanguageFeaturesService } from '../../../../common/services/languageFeaturesService.js';
import { FoldingRangeService } from '../../common/languageFoldingRanges.js';
import { createTextModelFeatures } from '../../../../common/model/modelFeatures.js';
import { registerTextModelFeatures } from '../../../../common/model/textModelFeatures.js';
import { after as afterModelFeatures } from 'mocha';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Range } from '../../../../common/core/range.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { TestLanguageConfigurationService } from '../../../../test/common/modes/testLanguageConfigurationService.js';
import { registerTestTokens } from '../../../../test/common/testTokenization.js';
import { computeEditorLanguageFoldingRanges, mergeEditorFoldingRanges } from '../../browser/syntaxRangeProvider.js';

test('syntax folding merge keeps deterministic nested and disjoint ranges', () => {
	const merged = mergeEditorFoldingRanges(
		[{ startLineIndex: 0, endLineIndex: 5 }, { startLineIndex: 8, endLineIndex: 9 }],
		[{ startLineIndex: 1, endLineIndex: 3 }, { startLineIndex: 2, endLineIndex: 6 }],
	);
	assert.deepEqual(merged.map(range => [range.startLineIndex, range.endLineIndex]), [[0, 5], [1, 3], [8, 9]]);
});

test('structural folding uses model brackets and grammar comments alongside region markers', async () => {
	using configurations = new TestLanguageConfigurationService();
	using configuration = configurations.register('typescript', {
		brackets: [['{', '}'], ['[', ']'], ['(', ')']],
		comments: { blockComment: ['/*', '*/'] },
		folding: { markers: { start: /^\/\/ region/u, end: /^\/\/ endregion/u } },
	});
	using tokens = registerTestTokens(new Map([
		['"}"', [{ offset: 0, type: 'string' }]],
		['/* {', [{ offset: 0, type: 'comment' }]],
		[' */', [{ offset: 0, type: 'comment' }]],
	]));
	using model = new TextModel('{\n"}"\n}\n/* {\n */\n// region\nvalue\n// endregion\n(\nvalue\n)', {
		languageId: 'typescript', languageConfigurationService: configurations,
	});
	model.tokenization.forceTokenization(model.getLineCount());

	const ranges = computeEditorLanguageFoldingRanges(model, 'typescript', configurations);
	assert.deepEqual(ranges.map(range => [range.startLineIndex, range.endLineIndex]), [[0, 2], [3, 4], [5, 7]]);
});

test('structural folding follows newly registered tokens instead of retaining a second bracket index', async () => {
	using configurations = new TestLanguageConfigurationService();
	using configuration = configurations.register('typescript', { brackets: [['{', '}']] });
	using model = new TextModel('{\n"}"\n}', { languageId: 'typescript', languageConfigurationService: configurations });
	const ranges = () => computeEditorLanguageFoldingRanges(model, 'typescript', configurations).map(range => [range.startLineIndex, range.endLineIndex]);
	assert.deepEqual(ranges(), [[0, 1]]);

	using tokens = registerTestTokens(new Map([['"}"', [{ offset: 0, type: 'string' }]]]));
	model.tokenization.forceTokenization(model.getLineCount());
	assert.deepEqual(ranges(), [[0, 2]]);
});

test('token change listeners see bracket ranges for the edited text immediately', async () => {
	using configurations = new TestLanguageConfigurationService();
	using configuration = configurations.register('typescript', { brackets: [['{', '}']] });
	using tokens = registerTestTokens(new Map());
	using model = new TextModel('prefix {\n}', { languageId: 'typescript', languageConfigurationService: configurations });
	model.tokenization.forceTokenization(model.getLineCount());
	model.bracketPairs.getBracketPairsInRange(model.getFullModelRange()).toArray();
	const observations: number[][] = [];
	using listener = model.onDidChangeTokens(() => {
		observations.push(computeEditorLanguageFoldingRanges(model, 'typescript', configurations).map(range => range.endLineIndex));
	});

	model.applyEdits([{ range: new Range(1, 1, 1, 8), text: '' }]);
	model.tokenization.forceTokenization(model.getLineCount());
	assert.ok(observations.length > 0);
	assert.ok(observations.every(ranges => ranges.length === 1 && ranges[0] === 1));
});

const modelFeatures = registerTextModelFeatures(createTextModelFeatures);
afterModelFeatures(() => modelFeatures.dispose());

test('provider order wins same-line conflicts independently of end line', () => {
	const first = { startLineIndex: 0, endLineIndex: 2 };
	const second = { startLineIndex: 0, endLineIndex: 5 };
	assert.equal(mergeEditorFoldingRanges([first], [second])[0].endLineIndex, 2);
});

test('provider requests run concurrently, isolate errors and distinguish absence from empty results', async () => {
	using model = new TextModel('a\nb\nc\nd');
	using features = new LanguageFeaturesService();
	using service = new FoldingRangeService(model, features.foldingRangeProvider);
	const first = new DeferredPromise<readonly FoldingRange[]>();
	const errors: unknown[] = [];
	let started = false;
	const result = service.provideFoldingRanges(model.getLanguageId(), CancellationToken.None, [
		{ provideFoldingRanges: () => first.p },
		{ provideFoldingRanges: () => { throw new Error('unavailable'); } },
		{ provideFoldingRanges: () => { started = true; return [{ start: 1, end: 4 }, { start: 2, end: 5 }]; } },
	], error => errors.push(error));
	assert.ok(started);
	await first.complete([{ start: 1, end: 2 }]);
	assert.deepEqual(await result, [{ start: 1, end: 2 }, { start: 1, end: 4 }]);
	assert.equal(errors.length, 1);
	assert.equal(await service.provideFoldingRanges(model.getLanguageId(), CancellationToken.None, [{ provideFoldingRanges: () => null }]), undefined);
	assert.deepEqual(await service.provideFoldingRanges(model.getLanguageId(), CancellationToken.None, [{ provideFoldingRanges: () => [] }]), []);
});

test('folding edits reuse unchanged snapshots and reject damaged or superseded updates', async () => {
	using model = new TextModel('a\nb\nc\nd\ne\nf');
	using features = new LanguageFeaturesService();
	using service = new FoldingRangeService(model, features.foldingRangeProvider);
	const late = new DeferredPromise<FoldingRangeUpdate>();
	const ids: (string | undefined)[] = [];
	let full = 0;
	const provider: FoldingRangeProvider = {
		provideFoldingRanges: () => { full++; return [{ start: 1, end: 6 }]; },
		provideFoldingRangeEdits: (_, base) => {
			ids.push(base?.resultId);
			switch (ids.length) {
				case 1: return { resultId: 'a', ranges: [{ start: 1, end: 2 }, { start: 3, end: 4 }] };
				case 2: return late.p;
				case 3: return { resultId: 'b', splice: { start: 1, deleteCount: 0, suffixShift: 2 }, ranges: [{ start: 3, end: 4 }] };
				case 4: return { resultId: 'c', splice: { start: 3, deleteCount: 0, suffixShift: 0 }, ranges: [] };
				default: return { resultId: 'broken', splice: { start: 8, deleteCount: 1, suffixShift: 0 }, ranges: [] };
			}
		},
	};
	const query = () => service.provideFoldingRanges(model.getLanguageId(), CancellationToken.None, [provider]);
	await query();
	const old = query();
	const applied = await query();
	assert.deepEqual(applied, [{ start: 1, end: 2 }, { start: 3, end: 4 }, { start: 5, end: 6 }]);
	await late.complete({ resultId: 'obsolete', ranges: [] });
	assert.equal(await old, undefined);
	assert.strictEqual(await query(), applied);
	assert.deepEqual(await query(), [{ start: 1, end: 6 }]);
	assert.equal(full, 1);
	assert.deepEqual(ids, [undefined, 'a', 'a', 'b', 'c']);
});
