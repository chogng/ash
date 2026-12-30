import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { registerTestCodeEditorFeatures } from '../../../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import '../../../../test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { Selection } from '../../../../common/core/selection.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { LanguageFeaturesService } from '../../../../common/services/languageFeaturesService.js';
import { IBulkEditService } from '../../../../browser/services/bulkEditService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { BulkEditTestServices } from '../../../../../workbench/contrib/bulkEdit/test/browser/bulkEditTestServices.js';
import { URI } from '../../../../../base/common/uri.js';
import { noneDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';

await import('../../browser/codeActionContributions.js');
const { createTestCodeEditor } = await import('../../../../test/browser/testCodeEditor.js');

test('code actions leave the lightbulb unallocated for empty results and model replacement', async () => {
	const dom = new JSDOM('<body><main></main></body>');
	using close = toDisposable(() => dom.window.close());
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using first = new TextModel('first', { languageId: 'typescript' });
	using second = new TextModel('second', { languageId: 'typescript' });
	using features = new LanguageFeaturesService();
	using provider = features.codeActionProvider.register('typescript', { provideCodeActions: () => ({ actions: [], ...noneDisposable }) });
	using editor = createTestCodeEditor({
		container: dom.window.document.querySelector<HTMLElement>('main')!, model: first,
		languageFeaturesService: features, dimension: { width: 320, height: 80 },
	});
	const lightbulb = () => dom.window.document.querySelector('.ash-editor-lightbulb');
	assert.equal(lightbulb(), null);
	await editor.invokeWithinContext(accessor => accessor.get(ICommandService).executeCommand('editor.action.quickFix'));
	assert.equal(lightbulb(), null);
	editor.layout({ width: 500, height: 160 });
	editor.setModel(second);
	editor.updateOptions({ readOnly: true });
	assert.equal(lightbulb(), null);
	editor.dispose();
	assert.equal(lightbulb(), null);
});

for (const [command, kind] of [['editor.action.refactor', 'refactor.extract'], ['editor.action.sourceAction', 'source.organizeImports']] as const) {
	for (const matching of [true, false]) {
		test(`${command} honors kind, preferred and apply arguments${matching ? '' : ' without crossing action families'}`, async () => {
			const dom = new JSDOM('<body><main></main></body>');
			using close = toDisposable(() => dom.window.close());
			dom.window.HTMLCanvasElement.prototype.getContext = () => null;
			using model = new TextModel('before', { languageId: 'typescript' });
			using features = new LanguageFeaturesService();
			using provider = features.codeActionProvider.register('typescript', {
				providedCodeActionKinds: [kind],
				provideCodeActions: () => ({
					actions: [false, true].map(isPreferred => ({
						title: isPreferred ? 'Preferred' : 'Other', kind, isPreferred,
						edit: { edits: [{ resource: model.uri, textEdit: { range: new Range(1, 1, 1, 7), text: isPreferred ? 'preferred' : 'other' } }] },
					})), ...noneDisposable
				}),
			});
			using editor = createTestCodeEditor({
				container: dom.window.document.querySelector<HTMLElement>('main')!, model,
				languageFeaturesService: features, dimension: { width: 320, height: 80 },
			});
			await editor.invokeWithinContext(accessor => accessor.get(ICommandService).executeCommand(command, {
				kind: matching ? kind : 'quickfix', preferred: true, apply: 'first',
			}));
			assert.equal(model.getText(), matching ? 'preferred' : 'before');
			if (matching) {
				model.undo();
				assert.equal(model.getText(), 'before');
			}
		});
	}
}



test('CodeActionController resolves an action with its original provider before applying it', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('const value = 1;', { languageId: 'typescript' });
	const resource = model.uri;
	using features = new LanguageFeaturesService();
	const providers = features.codeActionProvider;
	const originalAction = { title: 'Rename value', data: { id: 1 } };
	using provider = providers.register('typescript', {
		provideCodeActions: () => ({ actions: [originalAction], ...noneDisposable }),
		resolveCodeAction: action => {
			assert.equal(action, originalAction);
			return { ...action, edit: { edits: [{ resource, textEdit: { range: new Range(1, 7, 1, 12), text: 'result' } }] } };
		},
	});
	using unrelated = providers.register('typescript', {
		provideCodeActions: () => ({ actions: [], ...noneDisposable }),
		resolveCodeAction: () => { throw new Error('Unrelated provider must not resolve this action'); },
	});
	const container = dom.window.document.querySelector<HTMLElement>('main')!;
	const errors: unknown[] = [];
	using editor = createTestCodeEditor({
		container, model, ariaLabel: 'test.ts',
		languageFeaturesService: features, dimension: { width: 320, height: 80 }, onLanguageError: error => errors.push(error),
	});
	editor.setSelection(Selection.fromPositions(new Position(1, 7), new Position(1, 12)));
	const input = container.querySelector<HTMLElement>('.stanza-editor-input')!;

	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '.', ctrlKey: true }));
	await flushPromises();
	const action = dom.window.document.querySelector<HTMLButtonElement>('.ash-action-widget button');
	assert.ok(action);
	action.click();
	await flushPromises();

	assert.equal(model.getText(), 'const result = 1;');
	model.undo();
	assert.equal(model.getText(), 'const value = 1;');
	assert.deepEqual(errors, []);
	dom.window.close();
});

test('Code actions without a resolver never use another provider resolver', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('value', { languageId: 'typescript' });
	using features = new LanguageFeaturesService();
	const providers = features.codeActionProvider;
	using owner = providers.register('typescript', { provideCodeActions: () => ({ actions: [{ title: 'Unresolved action' }], ...noneDisposable }) });
	using unrelated = providers.register('typescript', {
		provideCodeActions: () => ({ actions: [], ...noneDisposable }),
		resolveCodeAction: () => { throw new Error('Unrelated resolver called'); },
	});
	const container = dom.window.document.querySelector<HTMLElement>('main')!;
	const errors: unknown[] = [];
	using editor = createTestCodeEditor({
		container, model, ariaLabel: 'test.ts',
		languageFeaturesService: features, dimension: { width: 320, height: 80 }, onLanguageError: error => errors.push(error),
	});
	const input = container.querySelector<HTMLElement>('.stanza-editor-input')!;
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '.', ctrlKey: true }));
	await flushPromises();
	const action = dom.window.document.querySelector<HTMLButtonElement>('.ash-action-widget button');
	assert.ok(action);
	action.click();
	await flushPromises();
	assert.equal(model.getText(), 'value');
	assert.equal(dom.window.document.querySelector('.ash-action-widget'), null);
	assert.deepEqual(errors, []);
	dom.window.close();
});

for (const outcome of ['complete', 'canceled', 'error'] as const) {
	test(`a dispatched workspace edit can ${outcome} without closing a newer code action menu`, async () => {
		const dom = new JSDOM('<!doctype html><body><main></main></body>');
		dom.window.HTMLCanvasElement.prototype.getContext = () => null;
		using model = new TextModel('value', { languageId: 'typescript' });
		using features = new LanguageFeaturesService();
		using provider = features.codeActionProvider.register('typescript', {
			provideCodeActions: () => ({
				actions: [{
					title: 'Workspace edit',
					edit: { edits: [{ resource: model.uri, textEdit: { range: model.getFullModelRange(), text: 'result' } }] },
				}], ...noneDisposable
			}),
		});
		let release!: () => void;
		const pending = new Promise<void>(resolve => { release = resolve; });
		const errors: unknown[] = [];
		let calls = 0;
		const container = dom.window.document.querySelector<HTMLElement>('main')!;
		using services = new InstantiationService();
		const cues: string[] = [];
		services.registerInstance(IAccessibilitySignalService, { _serviceBrand: undefined, playSignal: async signal => { cues.push(signal.settingsKey); }, playSignalLoop: () => { throw new Error('Unexpected loop'); } });
		using editor = createTestCodeEditor({
			instantiationService: services,
			container, model, ariaLabel: 'test.ts',
			languageFeaturesService: features, dimension: { width: 320, height: 80 }, onLanguageError: error => errors.push(error),
			onApplyWorkspaceEdit: async (_edit, options) => {
				assert.deepEqual({ autoSave: options?.respectAutoSaveConfig, preview: options?.showPreview, label: options?.label, source: options?.reason?.metadata.source }, { autoSave: true, preview: false, label: 'Workspace edit', source: 'codeAction' });
				calls++;
				await pending;
				if (outcome === 'error') throw new Error('Workspace edit failed after dispatch');
				return outcome === 'complete';
			},
		});
		const input = container.querySelector<HTMLElement>('.stanza-editor-input')!;
		try {
			input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '.', ctrlKey: true }));
			await flushPromises();
			const menu = dom.window.document.querySelector<HTMLElement>('.ash-action-widget')!;
			const action = menu.querySelector<HTMLButtonElement>('button')!;
			action.click();
			action.click();
			assert.equal(calls, 1);
			menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
			input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '.', ctrlKey: true }));
			await flushPromises();
			const replacement = dom.window.document.querySelector('.ash-action-widget');
			assert.ok(replacement);
			assert.notEqual(replacement, menu);
			release();
			await flushPromises();
			assert.equal(dom.window.document.querySelector('.ash-action-widget'), replacement);
			assert.deepEqual(errors.map(error => (error as Error).message), outcome === 'error' ? ['Workspace edit failed after dispatch'] : []);
			assert.deepEqual(cues, ['accessibility.signals.codeActionTriggered', 'accessibility.signals.codeActionTriggered', ...(outcome === 'complete' ? ['accessibility.signals.codeActionApplied'] : [])]);
		} finally {
			release();
			dom.window.close();
		}
	});
}

test('a failing code action provider does not prevent another provider from returning actions', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('value', { languageId: 'typescript' });
	using features = new LanguageFeaturesService();
	using healthy = features.codeActionProvider.register('typescript', {
		provideCodeActions: () => ({ actions: [{ title: 'Healthy action' }], ...noneDisposable }),
	});
	using broken = features.codeActionProvider.register('typescript', {
		provideCodeActions: () => { throw new Error('Provider failed'); },
	});
	const errors: unknown[] = [];
	const container = dom.window.document.querySelector<HTMLElement>('main')!;
	using editor = createTestCodeEditor({
		container, model, ariaLabel: 'test.ts',
		languageFeaturesService: features, dimension: { width: 320, height: 80 }, onLanguageError: error => errors.push(error),
	});
	const input = container.querySelector<HTMLElement>('.stanza-editor-input')!;
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '.', ctrlKey: true }));
	await flushPromises();
	assert.equal(dom.window.document.querySelector('.ash-action-widget button')?.textContent, 'Healthy action');
	assert.deepEqual(errors.map(error => (error as Error).message), ['Provider failed']);
	dom.window.close();
});

async function flushPromises(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

for (const outcome of ['accept', 'cancel', 'change', 'dispose', 'commit error'] as const) {
	test(`code action preview ${outcome} keeps edits behind approval and honours request cancellation`, async () => {
		const dom = new JSDOM('<body><main></main></body>');
		dom.window.HTMLCanvasElement.prototype.getContext = () => null;
		try {
			using fixture = new BulkEditTestServices([[URI.file('/workspace/preview.ts'), 'value']]);
			using reference = await fixture.models.acquire({ resource: URI.file('/workspace/preview.ts'), languageId: 'typescript' }, new AbortController().signal);
			const model = reference.model;
			using features = new LanguageFeaturesService();
			let released = 0;
			using provider = features.codeActionProvider.register('typescript', {
				provideCodeActions: () => ({ actions: [{ title: 'Replace value', kind: 'refactor.rewrite', isAI: true, edit: { edits: [{ resource: model.uri, versionId: model.getVersionId(), textEdit: { range: model.getFullModelRange(), text: 'result' } }] } }], ...toDisposable(() => released++) }),
			});
			const bulkEdits = fixture.service;
			if (outcome === 'commit error') {
				fixture.store.failNextSave = new Error('Approved edit failed after retiring its request');
			}
			let finish!: (accepted: boolean) => void;
			let previewToken: CancellationToken | undefined;
			using handler = bulkEdits.setPreviewHandler((edits, options) => {
				previewToken = options!.token;
				return new Promise(resolve => { finish = accepted => resolve(accepted ? edits : []); });
			});
			using services = new InstantiationService();
			services.registerInstance(IBulkEditService, bulkEdits);
			const errors: unknown[] = [];
			using editor = createTestCodeEditor({ container: dom.window.document.querySelector<HTMLElement>('main')!, model, ariaLabel: 'test.ts', languageFeaturesService: features, instantiationService: services, dimension: { width: 320, height: 80 }, onLanguageError: error => errors.push(error) });
			const input = dom.window.document.querySelector<HTMLElement>('.stanza-editor-input')!;
			input.focus();
			input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '.', ctrlKey: true }));
			await flushPromises();
			const action = dom.window.document.querySelector<HTMLButtonElement>('[role=menuitem]')!;
			action.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', ctrlKey: true }));
			await flushPromises();
			assert.deepEqual(fixture.store.saved, []);
			assert.equal(previewToken?.isCancellationRequested, false);
			assert.equal(released, 0, 'preview retains provider resources while awaiting approval');
			assert.equal(dom.window.document.querySelector('.ash-action-widget'), null);
			if (outcome === 'change') model.setValue('changed');
			if (outcome === 'dispose') editor.dispose();
			finish(outcome !== 'cancel');
			await flushPromises();
			await flushPromises();
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(fixture.store.saved.length, outcome === 'accept' || outcome === 'commit error' ? 1 : 0);
			assert.equal(previewToken!.isCancellationRequested, true);
			assert.equal(released, 1);
			assert.deepEqual(errors.map(error => (error as Error).message), outcome === 'commit error' ? ['Approved edit failed after retiring its request'] : []);
		} finally {
			dom.window.close();
		}
	});
}

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());
