import { URI } from '../../../base/common/uri.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { registerTestCodeEditorFeatures } from '../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import { h } from '../../../base/browser/dom.js';
import { strict as assert } from 'node:assert';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { SuggestModel } from '../../contrib/suggest/browser/suggestModel.js';
import { LanguageCompletionService } from '../../contrib/suggest/browser/suggest.js';
import { LanguageCompletionProviderRegistry } from '../../common/languageFeatureRegistry.js';
import { CompletionTriggerKind, createLanguageCompletionIncompleteRefreshContext, createLanguageCompletionInvokeContext, createLanguageCompletionTriggerCharacterContext, type CompletionContext, type CompletionProviderRegistrationOptions, type CompletionCandidate, type CompletionCandidateList, CompletionItemKind, CompletionItemInsertTextRule } from '../../common/languages.js';
import { LanguageRequestCancellationReason, LanguageRequestStatus } from '../../common/model/languageRequestCoordinator.js';
import { Position } from '../../common/core/position.js';
import { Range } from '../../common/core/range.js';
import { TextModel } from '../../common/model/textModel.js';
import { installEditorTestDom } from './editorTestGlobals.js';
const browserEnvironment = new JSDOM('<!doctype html><body></body>');
browserEnvironment.window.HTMLCanvasElement.prototype.getContext = () => null;
const installedGlobals = installEditorTestDom(browserEnvironment, ['Node', 'Element', 'HTMLElement', 'Event']);
const { createTestCodeEditor } = await import('./testCodeEditor.js');
suiteTeardown(() => {
	installedGlobals.dispose();
	browserEnvironment.window.close();
});

test('Completion triggers and requests respect URI schemes and access to simple editors', async () => {
	using registry = new LanguageCompletionProviderRegistry();
	const calls: string[] = [];
	const provider = {
		triggerCharacters: ['#'],
		provideCompletionItems() { calls.push('answer'); return { suggestions: [] }; },
	};
	using answer = registry.register({ scheme: 'answer', hasAccessToAllModels: true }, provider);
	using normal = registry.register('plaintext', {
		triggerCharacters: ['@'],
		provideCompletionItems() { calls.push('normal'); return { suggestions: [] }; },
	});
	using model = new TextModel('#', { resource: URI.parse('answer:/one'), languageId: 'plaintext', isForSimpleWidget: true });
	using other = new TextModel('#', { resource: URI.parse('file:///other.txt'), languageId: 'plaintext' });
	using service = new LanguageCompletionService(model, registry);
	using otherService = new LanguageCompletionService(other, registry);
	assert.equal(service.supportsTriggerCharacter('plaintext', '#'), true);
	assert.equal(service.supportsTriggerCharacter('plaintext', '@'), false);
	assert.equal(otherService.supportsTriggerCharacter('plaintext', '#'), false);
	assert.equal(otherService.supportsTriggerCharacter('plaintext', '@'), true);
	await service.request('plaintext', new Position(1, 2), createLanguageCompletionInvokeContext());
	await otherService.request('plaintext', new Position(1, 2), createLanguageCompletionInvokeContext());
	assert.deepEqual(calls, ['answer', 'normal']);
});

test('Completion service runs providers concurrently and merges deterministically', async () => {
	using registry = new LanguageCompletionProviderRegistry();
	const first = deferred<CompletionCandidateList>();
	const second = deferred<CompletionCandidateList>();
	const started: string[] = [];
	using firstRegistration = registry.register(provider('first', async () => {
		started.push('first');
		return first.promise;
	}));
	using secondRegistration = registry.register(provider('second', async () => {
		started.push('second');
		return second.promise;
	}));
	using model = new TextModel('con');
	using service = new LanguageCompletionService(model, registry);
	const request = service.request(
		'typescript',
		new Position((0) + 1, (3) + 1),
		createLanguageCompletionInvokeContext(),
	);
	assert.deepEqual(started, ['first', 'second']);
	second.resolve({
		suggestions: [item('same', 'console', true)],
		incomplete: true,
	});
	first.resolve({
		suggestions: [item('same', 'const', true)],
		incomplete: false,
	});

	assert.deepEqual(await request, {
		status: LanguageRequestStatus.Applied,
		requestId: 1,
		modelVersion: 1,
	});
	assert.deepEqual(service.results.result!.value.suggestions.map(entry => ({
		providerId: entry.providerId,
		id: entry.id,
		label: entry.label,
		preselect: entry.preselect,
	})), [{
		providerId: 'first',
		id: 'same',
		label: 'const',
		preselect: true,
	}, {
		providerId: 'second',
		id: 'same',
		label: 'console',
		preselect: undefined,
	}]);
	assert.equal(service.results.result!.value.incomplete, true);
});

test('Trigger characters filter providers while invoke and refresh call all', async () => {
	using registry = new LanguageCompletionProviderRegistry();
	const calls: Array<{ id: string; context: CompletionContext; }> = [];
	using dotRegistration = registry.register(provider('dot', (_model, _position, context) => {
		calls.push({ id: 'dot', context });
		return result('dot');
	}, ['.']));
	using colonRegistration = registry.register(provider('colon', (_model, _position, context) => {
		calls.push({ id: 'colon', context });
		return result('colon');
	}, [':']));
	using plainRegistration = registry.register(provider('plain', (_model, _position, context) => {
		calls.push({ id: 'plain', context });
		return result('plain');
	}));
	using model = new TextModel('con');
	using service = new LanguageCompletionService(model, registry);

	await service.request('typescript', new Position((0) + 1, (3) + 1), createLanguageCompletionTriggerCharacterContext('.'));
	assert.deepEqual(calls.map(call => call.id), ['dot']);
	assert.equal(calls[0]!.context.triggerKind, CompletionTriggerKind.TriggerCharacter);

	calls.length = 0;
	await service.request('typescript', new Position((0) + 1, (3) + 1), createLanguageCompletionInvokeContext());
	assert.deepEqual(calls.map(call => call.id), ['dot', 'colon', 'plain']);

	calls.length = 0;
	await service.request('typescript', new Position((0) + 1, (3) + 1), createLanguageCompletionIncompleteRefreshContext());
	assert.deepEqual(calls.map(call => call.id), ['dot', 'colon', 'plain']);
	assert.equal(calls[0]!.context.triggerKind, CompletionTriggerKind.TriggerForIncompleteCompletions);
});

test('Provider failures and invalid snapshots are isolated from healthy results', async () => {
	using registry = new LanguageCompletionProviderRegistry();
	using rejectedRegistration = registry.register(provider('rejected', async () => {
		throw new Error('provider crash');
	}));
	using invalidRegistration = registry.register(provider('invalid', () => ({
		suggestions: [item('invalid', 'invalid', false, Range.fromPositions(
			new Position((0) + 1, (0) + 1),
			new Position((0) + 1, (4) + 1),
		))],
		incomplete: false,
	})));
	using healthyRegistration = registry.register(provider('healthy', () => result('healthy')));
	using model = new TextModel('con');
	const errors: Array<{ providerId: string; error: unknown; }> = [];
	using service = new LanguageCompletionService(model, registry, {
		onProviderError: (providerId, error) => errors.push({ providerId, error }),
	});

	const outcome = await service.request(
		'typescript',
		new Position((0) + 1, (3) + 1),
		createLanguageCompletionInvokeContext(),
	);

	assert.equal(outcome.status, LanguageRequestStatus.Applied);
	assert.deepEqual(errors.map(entry => entry.providerId), ['rejected', 'invalid']);
	assert.deepEqual(
		service.results.result!.value.suggestions.map(entry => entry.providerId),
		['healthy'],
	);
});

test('Model changes cancel provider work without reporting an external failure', async () => {
	using registry = new LanguageCompletionProviderRegistry();
	let observedSignal: CancellationToken | undefined;
	using registration = registry.register(provider('slow', (_model, _position, _context, token) => {
		observedSignal = token;
		return new Promise((_resolve, reject) => {
			token.onCancellationRequested(() => reject(new Error('cancelled')));
		});
	}));
	using model = new TextModel('con');
	const errors: unknown[] = [];
	using service = new LanguageCompletionService(model, registry, {
		onProviderError: (_providerId, error) => errors.push(error),
	});
	const request = service.request(
		'typescript',
		new Position((0) + 1, (3) + 1),
		createLanguageCompletionInvokeContext(),
	);

	model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (3) + 1)),
		text: 's',
	}]);

	assert.equal(observedSignal!.isCancellationRequested, true);
	assert.deepEqual(await request, {
		status: LanguageRequestStatus.Cancelled,
		requestId: 1,
		modelVersion: 1,
		reason: LanguageRequestCancellationReason.ModelChanged,
	});
	assert.equal(service.results.result, undefined);
	assert.deepEqual(errors, []);
});

test('Provider request flows through store, session, acceptance, and undo', async () => {
	using registry = new LanguageCompletionProviderRegistry();
	using registration = registry.register(provider('typescript', (document, position) => {
		assert.equal(document.getValue(), 'con');
		assert.equal(Position.compare(position, new Position((0) + 1, (3) + 1)), 0);
		return {
			suggestions: [item('console', 'console', true)],
			incomplete: false,
		};
	}));
	using model = new TextModel('con');
	using service = new LanguageCompletionService(model, registry);
	using editor = createTestCodeEditor({ container: h(document, 'div'), model, contributions: [] });
	editor.setPosition(new Position(1, 4));
	using session = new SuggestModel(service.results, editor);

	await service.request('typescript', new Position((0) + 1, (3) + 1), createLanguageCompletionInvokeContext());
	assert.equal(session.state!.selectedItem!.providerId, 'typescript');
	assert.equal(session.acceptSelected(), true);
	assert.equal(model.getText(), 'console');
	assert.equal(session.state, undefined);

	model.undo();
	assert.equal(model.getText(), 'con');
	assert.equal(Position.compare(editor.getSelections()![0]!.getPosition(), new Position((0) + 1, (3) + 1)), 0);
});

test('Completion service disposal owns neither registry nor model', () => {
	using registry = new LanguageCompletionProviderRegistry();
	using registration = registry.register(provider('one', () => result('one')));
	using model = new TextModel('con');
	const service = new LanguageCompletionService(model, registry);
	service.dispose();

	assert.deepEqual(
		registry.getProviders('typescript', createLanguageCompletionInvokeContext()).map(entry => entry.id),
		['one'],
	);
	model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (3) + 1)),
		text: '!',
	}]);
	assert.equal(model.getText(), 'con!');
});

test('Suggest rejects malformed snippet providers while keeping valid completions', async () => {
	using registry = new LanguageCompletionProviderRegistry();
	using invalid = registry.register(provider('invalid', () => ({
		suggestions: [{ ...item('broken', 'broken'), insertText: '${1', insertTextRules: CompletionItemInsertTextRule.InsertAsSnippet }],
		incomplete: false,
	})));
	using valid = registry.register(provider('valid', () => result('console')));
	using model = new TextModel('con');
	const failures: string[] = [];
	using service = new LanguageCompletionService(model, registry, { onProviderError: id => failures.push(id) });

	await service.request('typescript', new Position(1, 4), createLanguageCompletionInvokeContext());

	assert.deepEqual({
		failures,
		items: service.results.result?.value.suggestions.map(item => item.label),
	}, { failures: ['invalid'], items: ['console'] });
});

function provider(
	id: string,
	provideCompletionItems: CompletionProviderRegistrationOptions['provideCompletionItems'],
	triggerCharacters: readonly string[] = [],
): CompletionProviderRegistrationOptions {
	return {
		id,
		languageIds: ['typescript'],
		triggerCharacters,
		provideCompletionItems,
	};
}

function result(label: string): CompletionCandidateList {
	return {
		suggestions: [item(label, label)],
		incomplete: false,
	};
}

function item(
	id: string,
	label: string,
	preselect = false,
	range = Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (3) + 1)),
): CompletionCandidate {
	return {
		id,
		label,
		kind: CompletionItemKind.Keyword,
		range,
		insertText: label,
		...(preselect ? { preselect } : {}),
	};
}

interface Deferred<T> {
	readonly promise: Promise<T>;
	resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(accept => {
		resolve = accept;
	});
	return { promise, resolve };
}

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());
