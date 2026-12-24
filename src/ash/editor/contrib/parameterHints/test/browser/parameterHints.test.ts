import { noneDisposable } from '../../../../../base/common/lifecycle.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { registerTestCodeEditorFeatures } from '../../../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import '../../../../test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Position } from '../../../../common/core/position.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { LanguageFeaturesService } from '../../../../common/services/languageFeaturesService.js';
import { SignatureHelpTriggerKind, createLanguageFeatureRequest, type SignatureHelp, LanguageParameterHintsRequest } from '../../../../common/languages.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';

await import('../../browser/parameterHints.js');
const { createTestCodeEditor } = await import('../../../../test/browser/testCodeEditor.js');

const hints: SignatureHelp = {
	activeSignature: 0, activeParameter: 0, signatures: [{ label: 'call(value)', parameters: [{ label: 'value' }], activeParameter: 0 }],
};

test('signature actions follow provider availability, language and model attachment', async () => {
	using fixture = createEditor();
	const action = fixture.editor.getAction('editor.action.triggerParameterHints');
	assert.ok(action);
	const context = fixture.editor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
	const read = () => [action.isSupported(), context.getValue('editorHasSignatureHelpProvider')];
	assert.deepEqual(read(), [false, false]);
	using provider = fixture.features.signatureHelpProvider.register('typescript', { provideSignatureHelp: () => ({ value: hints, ...noneDisposable }) });
	assert.deepEqual(read(), [true, true]);
	fixture.model.setLanguage('plaintext');
	assert.deepEqual(read(), [false, false]);
	fixture.model.setLanguage('typescript');
	fixture.editor.updateOptions({ readOnly: true });
	await action.run();
	assert.equal(fixture.dialog.hidden, false);
	fixture.editor.setModel(null);
	assert.deepEqual(read(), [false, false]);
	fixture.editor.setModel(fixture.model);
	assert.deepEqual(read(), [true, true]);
	provider.dispose();
	assert.deepEqual(read(), [false, false]);
});

test('signature commands switch the returned result without querying or moving the cursor', async () => {
	using fixture = createEditor();
	let calls = 0;
	using provider = fixture.features.signatureHelpProvider.register('typescript', {
		provideSignatureHelp: () => {
			calls++;
			return { value: { activeSignature: 0, activeParameter: 0, signatures: [...hints.signatures, { label: 'call(other)', parameters: [{ label: 'other' }], activeParameter: 0 }] }, ...noneDisposable };
		},
	});
	await fixture.invoke();
	const nodes = [...fixture.dialog.children];
	const before = fixture.editor.getSelections();
	fixture.editor.trigger('test', 'showNextParameterHint', {});
	assert.equal(fixture.dialog.querySelector('.stanza-editor-parameter-hints-signature.active')?.textContent, 'call(other)');
	assert.deepEqual([...fixture.dialog.children], nodes);
	fixture.editor.trigger('test', 'showNextParameterHint', {});
	assert.equal(fixture.dialog.querySelector('.stanza-editor-parameter-hints-signature.active')?.textContent, 'call(value)');
	fixture.editor.trigger('test', 'showPrevParameterHint', {});
	assert.equal(fixture.dialog.querySelector('.stanza-editor-parameter-hints-signature.active')?.textContent, 'call(other)');
	assert.deepEqual(fixture.editor.getSelections(), before);
	assert.equal(calls, 1);
	fixture.editor.trigger('test', 'closeParameterHints', {});
	assert.equal(fixture.dialog.hidden, true);
	const context = fixture.editor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
	assert.deepEqual([context.getValue('parameterHintsVisible'), context.getValue('parameterHintsMultipleSignatures')], [false, false]);
});

test('signature help uses the editor snapshot and stops after the first usable provider', async () => {
	using fixture = createEditor();
	const requests: LanguageParameterHintsRequest[] = [];
	using unused = fixture.features.signatureHelpProvider.register('typescript', {
		provideSignatureHelp: () => { throw new Error('Lower priority provider was called'); },
	});
	using owner = fixture.features.signatureHelpProvider.register('typescript', {
		provideSignatureHelp: (document, position, token, context) => {
			const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri, position, context };
			assert.equal(token, request.token);
			requests.push(request);
			return { value: hints, ...noneDisposable };
		},
	});
	await fixture.invoke();
	assert.equal(requests.length, 1);
	const request = requests[0]!;
	assert.equal(request.model, fixture.model);
	assert.equal(request.resource, fixture.model.uri);
	assert.deepEqual({
		text: request.snapshot.getText(), version: request.snapshot.version,
		position: request.position.toString(), language: request.languageId, context: request.context,
	}, {
		text: 'call(', version: fixture.model.version,
		position: '(1,6)', language: 'typescript', context: { triggerKind: SignatureHelpTriggerKind.Invoke, isRetrigger: false },
	});
	assert.equal(fixture.dialog.hidden, false);
	assert.equal(fixture.dialog.querySelector('.active')?.textContent, 'call(value)');
	assert.equal(fixture.dialog.querySelector('strong')?.textContent, 'value');
	assert.deepEqual(fixture.errors, []);
});

for (const result of ['empty', 'throw', 'invalid label', 'invalid signature index', 'invalid parameter index'] as const) {
	test(`a provider returning ${result} does not block another signature provider`, async () => {
		using fixture = createEditor();
		using healthy = fixture.features.signatureHelpProvider.register('typescript', { provideSignatureHelp: () => ({ value: hints, ...noneDisposable }) });
		using first = fixture.features.signatureHelpProvider.register('typescript', {
			provideSignatureHelp: () => {
				if (result === 'throw') {
					throw new Error('Signature provider failed');
				}
				if (result === 'empty') {
					return { value: { activeSignature: 0, activeParameter: 0, signatures: [] }, ...noneDisposable };
				}
				if (result === 'invalid label') {
					return { value: { activeSignature: 0, activeParameter: 0, signatures: [{ label: 42, parameters: [] }] } as unknown as SignatureHelp, ...noneDisposable };
				}
				if (result === 'invalid signature index') {
					return { value: { ...hints, activeSignature: 2 }, ...noneDisposable };
				}
				return { value: { activeSignature: 0, activeParameter: 0, signatures: [{ ...hints.signatures[0]!, activeParameter: -1 }] }, ...noneDisposable };
			},
		});
		await fixture.invoke();
		assert.equal(fixture.dialog.textContent, 'call(value)');
		assert.equal(fixture.errors.length, result === 'empty' ? 0 : 1);
	});
}

test('signature help can be enabled after an initially disabled editor is created', async () => {
	using fixture = createEditor(false);
	let calls = 0;
	using provider = fixture.features.signatureHelpProvider.register('typescript', {
		provideSignatureHelp: () => {
			calls++;
			return { value: hints, ...noneDisposable };
		},
	});
	await fixture.invoke();
	assert.equal(calls, 0);
	fixture.editor.updateOptions({ parameterHints: { enabled: true }, readOnly: true });
	await fixture.invoke();
	assert.equal(calls, 1);
	assert.equal(fixture.dialog.hidden, false);
	fixture.editor.updateOptions({ parameterHints: { enabled: false } });
	assert.equal(fixture.dialog.hidden, true);
});

test('disposing a model cancels signature help before trying another provider', async () => {
	using fixture = createEditor();
	let release!: () => void;
	const pending = new Promise<void>(resolve => { release = resolve; });
	let token: CancellationToken | undefined;
	let laterCalls = 0;
	using later = fixture.features.signatureHelpProvider.register('typescript', {
		provideSignatureHelp: () => {
			laterCalls++;
			return { value: hints, ...noneDisposable };
		},
	});
	using first = fixture.features.signatureHelpProvider.register('typescript', {
		provideSignatureHelp: async (document, position, cancellation, context) => {
			token = cancellation;
			await pending;
			return undefined;
		},
	});
	try {
		await fixture.invoke();
		fixture.model.dispose();
		assert.equal(token?.isCancellationRequested, true);
		release();
		await flushPromises();
		assert.equal(laterCalls, 0);
		assert.equal(fixture.dialog.isConnected, false);
		assert.deepEqual(fixture.errors, []);
	} finally {
		release();
	}
});

function createEditor(enabled = true) {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const model = new TextModel('call(', { languageId: 'typescript' });
	const features = new LanguageFeaturesService();
	const errors: unknown[] = [];
	const container = dom.window.document.querySelector<HTMLElement>('main')!;
	const editor = createTestCodeEditor({
		container, model, ariaLabel: 'test.ts',
		languageFeaturesService: features, dimension: { width: 400, height: 120 },
		parameterHints: { enabled }, onLanguageError: error => errors.push(error),
	});
	editor.setPosition(new Position(1, 6));
	const input = container.querySelector<HTMLElement>('.stanza-editor-input')!;
	const dialog = container.querySelector<HTMLElement>('.stanza-editor-parameter-hints')!;
	return {
		model, features, editor, dialog, errors,
		invoke: async () => {
			editor.focus();
			input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ', ctrlKey: true, shiftKey: true }));
			await flushPromises();
		},
		[Symbol.dispose]: () => {
			editor.dispose();
			features.dispose();
			model.dispose();
			dom.window.close();
		},
	};
}

async function flushPromises(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());
