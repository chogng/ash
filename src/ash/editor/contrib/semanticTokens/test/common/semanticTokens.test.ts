import { Range } from '../../../../common/core/range.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { createTextModelFeatures } from '../../../../common/model/modelFeatures.js';
import { registerTextModelFeatures } from '../../../../common/model/textModelFeatures.js';
import { after as afterModelFeatures } from 'mocha';
import { setImmediate } from 'node:timers/promises';
import { DeferredPromise } from '../../../../../base/common/async.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../../../base/common/event.js';
import { LanguageFeatureRegistry } from '../../../../common/languageFeatureRegistry.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { SemanticTokenModifier, SemanticTokenPresentation } from '../../../../common/tokens/languageTokens.js';
import { type DocumentSemanticTokensProvider, type SemanticTokens } from '../../../../common/languages.js';

test('TextModel semantic-token owner publishes only current model results', async () => {
	const providers = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
	const pending: Array<(value: SemanticTokens | undefined) => void> = [];
	using registration = providers.register('typescript', {
		...providerDefaults, provideDocumentSemanticTokens: () => new Promise<SemanticTokens | undefined>(resolve => pending.push(resolve)),
	});
	using model = new TextModel('value', { languageId: 'typescript', tokenization: { documentSemanticTokensProvider: providers } });
	const semanticTokens = model.tokenization.semanticTokens!;
	await waitFor(() => pending.length === 1);
	model.setValue('value!');
	await waitFor(() => pending.length === 2);
	pending[0]!({ data: new Uint32Array([0, 0, 5, 0, 0]) });
	await new Promise<void>(resolve => setTimeout(resolve, 0));
	assert.deepEqual(semanticTokens.lines, []);

	pending[1]!({ data: new Uint32Array([0, 0, 6, 0, 0]) });
	await waitFor(() => semanticTokens.lines.length === 1);
	assert.equal(semanticTokens.getLineTokens(0)[0]!.range.endColumn, 7);
});

test('Typing faster than a semantic provider cancels the old request and refreshes only the final revision', async () => {
	using providers = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
	const started = new DeferredPromise<void>();
	const cancelled = new DeferredPromise<void>();
	const applied = new DeferredPromise<void>();
	const requests: number[] = [];
	using registration = providers.register('burst', {
		...providerDefaults,
		async provideDocumentSemanticTokens(document, _previous, token) {
			requests.push(document.getVersionId());
			if (requests.length === 1) {
				using listener = token.onCancellationRequested(() => void cancelled.complete());
				await started.complete();
				await cancelled.p;
				return null;
			}
			return { data: new Uint32Array([0, 0, document.getLineLength(1), 0, 0]) };
		},
	});
	using model = new TextModel('a', { languageId: 'burst', tokenization: { documentSemanticTokensProvider: providers } });
	const semantic = model.tokenization.semanticTokens!;
	using listener = semantic.onDidChange(() => {
		if (semantic.getLineTokens(0).length) void applied.complete();
	});
	await started.p;
	for (const text of ['b', 'c', 'd']) {
		model.applyOperations([{ range: new Range(1, 1, 1, 1), text }]);
		assert.ok(cancelled.isResolved);
		await Promise.resolve();
		assert.deepEqual(requests, [1]);
	}
	await applied.p;
	assert.deepEqual(requests, [1, model.version]);
	assert.equal(semantic.getLineTokens(0)[0]!.range.endColumn, 5);
});

test('TextModel renders semantic token names and modifiers', async () => {
	const providers = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
	using registration = providers.register('typescript', {
		...providerDefaults, provideDocumentSemanticTokens: document => ({ data: new Uint32Array([0, 0, document.getValue().length, 0, 1]) }),
	});
	using model = new TextModel('value', { languageId: 'typescript', tokenization: { documentSemanticTokensProvider: providers } });
	const semanticTokens = model.tokenization.semanticTokens!;
	await waitFor(() => semanticTokens.lines.length === 1);
	const token = semanticTokens.getLineTokens(0)[0]!;

	assert.equal(token.tokenType, 'variable');
	assert.deepEqual(token.modifiers, ['readonly']);
	assert.deepEqual(model.tokenization.renderedTokens.getLineTokens(0), [{
		startColumn: 0,
		endColumn: 5,
		presentation: SemanticTokenPresentation.Variable,
		semanticType: 'variable',
		semanticModifiers: ['readonly'],
		semanticLanguage: 'typescript',
		modifiers: [SemanticTokenModifier.Readonly],
	}]);
});

test('TextModel owns styled token caching, invalidation and disposal', async () => {
	const providers = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
	using registration = providers.register('typescript', {
		...providerDefaults, provideDocumentSemanticTokens: document => ({ data: new Uint32Array([0, 0, document.getValue().length, 0, 0]) }),
	});
	using model = new TextModel('value', { languageId: 'typescript', tokenization: { documentSemanticTokensProvider: providers } });
	const source = model.tokenization.renderedTokens;
	await waitFor(() => source.getLineTokens(0).length === 1);
	assert.deepEqual(source.getLineTokens(0), [{
		startColumn: 0,
		endColumn: 5,
		presentation: SemanticTokenPresentation.Variable,
		semanticType: 'variable',
		semanticModifiers: [],
		semanticLanguage: 'typescript',
	}]);
	let changes = 0;
	using listener = source.onDidChange(() => { changes += 1; });
	model.setValue('next');
	assert.deepEqual(source.getLineTokens(0), []);
	await waitFor(() => source.getLineTokens(0).length === 1);
	assert.equal(source.getLineTokens(0)[0]!.endColumn, 4);
	assert.ok(changes > 0);
	model.dispose();
	assert.throws(() => source.getLineTokens(0), /already disposed/);
});

async function waitFor(predicate: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 30; attempt += 1) {
		if (predicate()) return;
		await new Promise<void>(resolve => setTimeout(resolve, 0));
	}
	assert.fail('Timed out waiting for semantic tokens');
}

test('model renders semantic tokens after provider replacement and clears them on removal', async () => {
	const providers = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
	using model = new TextModel('name', { tokenization: { documentSemanticTokensProvider: providers } });
	using first = providers.register('*', { ...providerDefaults, provideDocumentSemanticTokens: () => tokens('variable', ['readonly']) });
	await setImmediate();
	assert.deepEqual(model.tokenization.renderedTokens.getLineTokens(0), [{
		startColumn: 0,
		endColumn: 4,
		presentation: SemanticTokenPresentation.Variable,
		semanticType: 'variable',
		semanticModifiers: ['readonly'],
		semanticLanguage: 'plaintext',
		modifiers: [SemanticTokenModifier.Readonly],
	}]);

	using second = providers.register('*', { ...providerDefaults, provideDocumentSemanticTokens: () => tokens('function') });
	await setImmediate();
	assert.deepEqual(model.tokenization.renderedTokens.getLineTokens(0), [{
		startColumn: 0,
		endColumn: 4,
		presentation: SemanticTokenPresentation.Function,
		semanticType: 'function',
		semanticModifiers: [],
		semanticLanguage: 'plaintext',
	}]);

	second.dispose();
	first.dispose();
	await setImmediate();
	assert.deepEqual(model.tokenization.renderedTokens.getLineTokens(0), []);
});

test('removed semantic provider cannot publish its delayed result', async () => {
	const providers = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
	using model = new TextModel('name', { tokenization: { documentSemanticTokensProvider: providers } });
	const pending = new DeferredPromise<SemanticTokens>();
	let requestSignal: CancellationToken | undefined;
	using first = providers.register('*', {
		...providerDefaults, provideDocumentSemanticTokens: (_model, _lastResultId, token) => {
			requestSignal = token;
			return pending.p;
		}
	});
	await setImmediate();
	assert.ok(requestSignal);
	first.dispose();
	assert.equal(requestSignal.isCancellationRequested, true);
	using second = providers.register('*', { ...providerDefaults, provideDocumentSemanticTokens: () => tokens('function') });
	await setImmediate();
	await pending.complete(tokens('variable', ['deprecated']));
	await setImmediate();
	assert.deepEqual(model.tokenization.renderedTokens.getLineTokens(0), [{
		startColumn: 0,
		endColumn: 4,
		presentation: SemanticTokenPresentation.Function,
		semanticType: 'function',
		semanticModifiers: [],
		semanticLanguage: 'plaintext',
	}]);
});

test('Semantic token refresh applies edits and releases each result once', async () => {
	using changed = new Emitter<void>();
	const released: (string | undefined)[] = [];
	const seen: (string | null)[] = [];
	const providers = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
	using registration = providers.register('*', {
		...providerDefaults,
		onDidChange: changed.event,
		provideDocumentSemanticTokens(_model, last) {
			seen.push(last);
			return last === null
				? { resultId: 'a', data: new Uint32Array([0, 0, 4, 0, 0]) }
				: { resultId: 'b', edits: [{ start: 3, deleteCount: 2, data: new Uint32Array([1, 1]) }] };
		},
		releaseDocumentSemanticTokens(id) { released.push(id); },
	});
	{
		using model = new TextModel('name', { tokenization: { documentSemanticTokensProvider: providers } });
		const source = model.tokenization.semanticTokens!;
		await waitFor(() => source.getLineTokens(0)[0]?.tokenType === 'variable');
		changed.fire();
		await waitFor(() => source.getLineTokens(0)[0]?.tokenType === 'function');
		assert.deepEqual(seen, [null, 'a']);
		assert.deepEqual(released, ['a']);
	}
	assert.deepEqual(released, ['a', 'b']);
});

const providerDefaults = {
	getLegend: () => ({ tokenTypes: ['variable', 'function'], tokenModifiers: ['readonly', 'deprecated'] }),
	releaseDocumentSemanticTokens() { },
};

function tokens(tokenType: string, modifiers: readonly string[] = []): SemanticTokens {
	return { data: new Uint32Array([0, 0, 4, tokenType === 'function' ? 1 : 0, modifiers.includes('readonly') ? 1 : modifiers.includes('deprecated') ? 2 : 0]) };
}

const modelFeatures = registerTextModelFeatures(createTextModelFeatures);
afterModelFeatures(() => modelFeatures.dispose());
