import { registerTestCodeEditorFeatures } from '../../../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import '../../../../test/browser/testEditorDom.js';
import { browserEnvironment } from '../../../../test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { SuggestModel } from '../../browser/suggestModel.js';
import { LanguageCompletionService } from '../../browser/suggest.js';
import { LanguageCompletionProviderRegistry } from '../../../../common/languageFeatureRegistry.js';
import { createCompletionRequest, CompletionTriggerKind, type CompletionProviderRegistrationOptions, type LanguageCompletionProviderRequest, type CompletionCandidateList, CompletionItemKind } from '../../../../common/languages.js';

import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { LanguageService } from '../../../../common/services/languageService.js';
import { SuggestController } from '../../browser/suggestController.js';

const { createTestCodeEditor } = await import('../../../../test/browser/testCodeEditor.js');
const { ViewController } = await import('../../../../browser/view/viewController.js');
test('Explicit invocation requests providers through the completion service', async () => {
	const requests: LanguageCompletionProviderRequest[] = [];
	using fixture = createFixture({
		id: 'typescript',
		languageIds: ['typescript'],
		provideCompletionItems: (document, position, context, token) => {
			const request = createCompletionRequest(document, position, context);
			requests.push(request);
			return completionResult(request, 'const');
		},
	});
	fixture.suggest.triggerSuggest();
	await waitFor(() => fixture.session.state !== undefined);

	assert.equal(requests.length, 1);
	assert.equal(requests[0]!.context.triggerKind, CompletionTriggerKind.Invoke);
	assert.equal(requests[0]!.snapshot.getText(), 'con');
	assert.equal(fixture.session.state!.selectedItem!.providerId, 'typescript');
	assert.equal(fixture.suggest.widget.visible, true);
});

test('Ordinary typing skips a catalog request until a registered trigger is typed', async () => {
	using fixture = createFixture({
		id: 'member',
		languageIds: ['typescript'],
		triggerCharacters: ['.'],
		provideCompletionItems: () => ({ suggestions: [] }),
	}, 'ob');
	const requested: string[] = [];
	const request = fixture.service.requestTriggerCharacter.bind(fixture.service);
	fixture.service.requestTriggerCharacter = (...args) => {
		requested.push(args[2]);
		return request(...args);
	};
	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, 'j'));
	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, '.'));
	assert.equal(fixture.model.getText(), 'obj.');
	assert.deepEqual(requested, ['.']);
});

test('A registered trigger character requests after the text transaction', async () => {
	const requests: LanguageCompletionProviderRequest[] = [];
	using fixture = createFixture({
		id: 'member',
		languageIds: ['typescript'],
		triggerCharacters: ['.'],
		provideCompletionItems: (document, position, context, token) => {
			const request = createCompletionRequest(document, position, context);
			requests.push(request);
			return completionResult(request, 'method', true);
		},
	}, 'obj');
	const event = beforeInputEvent(fixture.dom.window, '.');
	fixture.input.element.dispatchEvent(event);
	await waitFor(() => fixture.session.state !== undefined);

	assert.equal(event.defaultPrevented, true);
	assert.equal(fixture.model.getText(), 'obj.');
	assert.equal(requests.length, 1);
	assert.equal(requests[0]!.context.triggerKind, CompletionTriggerKind.TriggerCharacter);
	assert.equal(
		requests[0]!.context.triggerKind === CompletionTriggerKind.TriggerCharacter
			? requests[0]!.context.triggerCharacter
			: undefined,
		'.',
	);
	assert.equal(Position.compare(requests[0]!.position, new Position((0) + 1, (4) + 1)), 0);
	assert.equal(requests[0]!.snapshot.getText(), 'obj.');
});

test('only a single Unicode code point fires its registered completion trigger', async () => {
	const requests: LanguageCompletionProviderRequest[] = [];
	using fixture = createFixture({
		id: 'unicode-trigger',
		languageIds: ['typescript'],
		triggerCharacters: ['😀'],
		provideCompletionItems: (document, position, context, token) => {
			const request = createCompletionRequest(document, position, context);
			requests.push(request);
			return completionResult(request, 'emoji', false);
		},
	}, '');
	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, 'a'.repeat(8192) + '😀'));
	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, '😀'));
	await waitFor(() => fixture.session.state !== undefined);
	assert.deepEqual(requests.map(request => ({ triggerKind: request.context.triggerKind, triggerCharacter: request.context.triggerKind === CompletionTriggerKind.TriggerCharacter ? request.context.triggerCharacter : undefined })), [
		{ triggerKind: CompletionTriggerKind.TriggerCharacter, triggerCharacter: '😀' },
	]);
});

test('An auto-closed trigger character requests from the caret inside its pair', async () => {
	const requests: LanguageCompletionProviderRequest[] = [];
	using fixture = createFixture({
		id: 'call',
		languageIds: ['typescript'],
		triggerCharacters: ['('],
		provideCompletionItems: (document, position, context, token) => {
			const request = createCompletionRequest(document, position, context);
			requests.push(request);
			return completionResult(request, 'argument');
		},
	}, 'call');

	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, '('));
	await waitFor(() => fixture.session.state !== undefined);

	assert.equal(fixture.model.getText(), 'call()');
	assert.equal(requests.length, 1);
	assert.equal(Position.compare(requests[0]!.position, new Position((0) + 1, (5) + 1)), 0);
	assert.equal(requests[0]!.snapshot.getText(), 'call()');
});

test('Typing while a trigger request is pending requests the current token', async () => {
	const requests: LanguageCompletionProviderRequest[] = [];
	const pending = new DeferredPromise<CompletionCandidateList>();
	using fixture = createFixture({
		id: 'delayed',
		languageIds: ['typescript'],
		triggerCharacters: ['.'],
		provideCompletionItems: (document, position, context, token) => {
			const request = createCompletionRequest(document, position, context);
			requests.push(request);
			return requests.length === 1 ? pending.p : completionResult(request, 'method', true);
		},
	}, 'obj');
	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, '.'));
	await waitFor(() => requests.length === 1);
	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, 'm'));
	try {
		await waitFor(() => requests.length === 2 && fixture.session.state !== undefined);
		assert.deepEqual(requests.map(request => request.snapshot.getText()), ['obj.', 'obj.m']);
		assert.equal(requests[1]!.context.triggerKind, CompletionTriggerKind.TriggerForIncompleteCompletions);
		assert.equal(fixture.session.state!.modelVersion, fixture.model.getVersionId());
	} finally {
		await pending.complete(completionResult(requests[0]!, 'stale', true));
	}
	assert.equal(fixture.session.state!.selectedItem!.label, 'method');
});

test('Typing after an incomplete result retriggers all providers at the new version', async () => {
	const requests: LanguageCompletionProviderRequest[] = [];
	using fixture = createFixture({
		id: 'incomplete',
		languageIds: ['typescript'],
		provideCompletionItems: (document, position, context, token) => {
			const request = createCompletionRequest(document, position, context);
			requests.push(request);
			return completionResult(request, requests.length === 1 ? 'const' : 'continue', true);
		},
	});
	fixture.suggest.triggerSuggest();
	await waitFor(() => fixture.session.state?.requestId === 1);

	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, 't'));
	await waitFor(() => fixture.session.state?.requestId === 2);

	assert.equal(fixture.model.getText(), 'cont');
	assert.deepEqual(requests.map(request => request.context.triggerKind), [
		CompletionTriggerKind.Invoke,
		CompletionTriggerKind.TriggerForIncompleteCompletions,
	]);
	assert.equal(Position.compare(requests[1]!.position, new Position((0) + 1, (4) + 1)), 0);
	assert.equal(requests[1]!.snapshot.getText(), 'cont');
	assert.equal(fixture.session.state!.selectedItem!.label, 'continue');
});

test('Deleting after an incomplete result retriggers providers at the new version', async () => {
	const requests: LanguageCompletionProviderRequest[] = [];
	using fixture = createFixture({
		id: 'incomplete-delete',
		languageIds: ['typescript'],
		provideCompletionItems: (document, position, context, token) => {
			const request = createCompletionRequest(document, position, context);
			requests.push(request);
			return completionResult(request, request.snapshot.getText(), true);
		},
	});
	fixture.suggest.triggerSuggest();
	await waitFor(() => fixture.session.state?.requestId === 1);

	fixture.input.element.dispatchEvent(beforeInputEvent(fixture.dom.window, null, 'deleteContentBackward'));
	await waitFor(() => fixture.session.state?.requestId === 2);

	assert.equal(fixture.model.getText(), 'co');
	assert.equal(requests[1]!.context.triggerKind, CompletionTriggerKind.TriggerForIncompleteCompletions);
	assert.equal(requests[1]!.snapshot.getText(), 'co');
});

test('Completion request wiring rejects a same-model session from another service', () => {
	using registry = new LanguageCompletionProviderRegistry();
	using registration = registry.register({
		id: 'one',
		languageIds: ['typescript'],
		provideCompletionItems: () => undefined,
	});
	using model = new TextModel('con');
	using firstService = new LanguageCompletionService(model, registry);
	using secondService = new LanguageCompletionService(model, registry);
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editor = createTestCodeEditor({
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		model,
		lineHeight: 20,
		contributions: [],
	});
	const viewport = editor.view;
	editor.setPosition(new Position((0) + 1, (3) + 1));
	using session = new SuggestModel(firstService.results, editor);
	using languages = new LanguageService();

	const input = viewport.controller;
	assert.throws(() => new SuggestController(editor, input, secondService, session, {}, languages), /must share one text model and completion result store/);
	dom.window.close();
});

interface TriggerFixture extends Disposable {
	readonly dom: JSDOM;
	readonly model: TextModel;
	readonly service: LanguageCompletionService;
	readonly session: SuggestModel;
	readonly input: InstanceType<typeof ViewController>;
	readonly suggest: SuggestController;
}

function createFixture(provider: CompletionProviderRegistrationOptions, text = 'con'): TriggerFixture {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const registry = new LanguageCompletionProviderRegistry();
	const registration = registry.register(provider);
	const model = new TextModel(text, { languageId: 'typescript' });
	const service = new LanguageCompletionService(model, registry);
	const editor = createTestCodeEditor({
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		model,
		lineHeight: 20,
		contributions: [],
	});
	const viewport = editor.view;
	editor.setPosition(new Position((0) + 1, (text.length) + 1));
	const session = new SuggestModel(service.results, editor);
	const languages = new LanguageService();
	viewport.layout({ width: 300, height: 40 });
	const input = viewport.controller;
	const suggest = new SuggestController(editor, input, service, session, {}, languages);
	viewport.focus();
	return {
		dom,
		model,
		service,
		session,
		input,
		suggest,
		[Symbol.dispose](): void {
			suggest.dispose();
			editor.dispose();
			session.dispose();
			languages.dispose();
			service.dispose();
			model.dispose();
			registration.dispose();
			registry.dispose();
			dom.window.close();
		},
	};
}

function completionResult(request: LanguageCompletionProviderRequest, label: string, isIncomplete = false): CompletionCandidateList {
	return {
		suggestions: [{
			id: label,
			label,
			kind: CompletionItemKind.Keyword,
			range: Range.fromPositions(
				new Position(request.position.lineNumber, 1),
				request.position,
			),
			insertText: label,
		}],
		incomplete: isIncomplete,
	};
}

interface KeyOptions {
	readonly ctrlKey?: boolean;
}

function keyboardEvent(targetWindow: typeof browserEnvironment.window, key: string, options: KeyOptions = {}): KeyboardEvent {
	return new targetWindow.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key,
		ctrlKey: options.ctrlKey,
	}) as unknown as KeyboardEvent;
}

function beforeInputEvent(targetWindow: typeof browserEnvironment.window, data: string | null, inputType = 'insertText'): InputEvent {
	return new targetWindow.InputEvent('beforeinput', {
		bubbles: true,
		cancelable: true,
		inputType,
		data,
	}) as unknown as InputEvent;
}

async function waitFor(predicate: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		if (predicate()) return;
		await new Promise<void>(resolve => setTimeout(resolve, 0));
	}
	assert.fail('Timed out waiting for completion request');
}

function requiredElement<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
	const element = root.querySelector<T>(selector);
	assert.ok(element);
	return element;
}

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());
