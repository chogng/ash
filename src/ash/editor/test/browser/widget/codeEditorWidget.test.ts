import { CancellationToken } from '../../../../base/common/cancellation.js';
import { registerTestCodeEditorFeatures } from '../../../../../../test/fixtures/codeEditorFeatures.js';
import { after } from 'mocha';
import '../testEditorDom.js';

import { h, text } from '../../../../base/browser/dom.js';
import { IAccessibilitySignalService } from '../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { ILanguageFeaturesService } from '../../../common/services/languageFeatures.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Event as EditorEvent } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ContentWidgetPositionPreference, type ICodeEditor, type IContentWidget, type IGlyphMarginWidget } from '../../../browser/editorBrowser.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { Selection } from '../../../common/core/selection.js';
import { TextModel } from '../../../common/model/textModel.js';
import { SyntaxProviderRegistry } from '../../../common/languageFeatureRegistry.js';
import { GlyphMarginLane } from '../../../common/model.js';
import { EditorLineWrapping, EditorOption, RenderLineNumbersType } from '../../../common/config/editorOptions.js';
import { EditorType, ScrollType, type IEditor } from '../../../common/editorCommon.js';
import { VerticalRevealType } from '../../../common/viewEvents.js';
import { IContextKeyService, ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { AccessibilitySupport, IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../base/common/errors.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { TestLanguageFeaturesService } from '../../common/testLanguageFeaturesService.js';

const { CodeEditorWidget } = await import('../../../browser/widget/codeEditor/codeEditorWidget.js');
const { createTestCodeEditor } = await import('../testCodeEditor.js');
const { TextAreaEditContextRegistry } = await import('../../../browser/controller/editContext/textArea/textAreaEditContextRegistry.js');
const { ViewPart } = await import('../../../browser/view/viewPart.js');
const { observableCodeEditor } = await import('../../../browser/observableCodeEditor.js');
const { InstantiationService } = await import('../../../../platform/instantiation/common/instantiationService.js');
const { ILogService, NullLoggerService } = await import('../../../../platform/log/common/log.js');
const { PlaceholderTextContribution } = await import('../../../contrib/placeholderText/browser/placeholderTextContribution.js');
const { VersionedEditorWorkerClient } = await import('../../../browser/services/editorWorkerService.js');
const { EditorWorker } = await import('../../../common/services/editorWebWorker.js');
await import('../../../contrib/inPlaceReplace/browser/inPlaceReplace.js');

const enabledAccessibilityService: IAccessibilityService = {
	_serviceBrand: undefined,
	onDidChangeScreenReaderOptimized: EditorEvent.None,
	onDidChangeReducedMotion: EditorEvent.None,
	onDidChangeReducedTransparency: EditorEvent.None,
	onDidChangeLinkUnderlines: EditorEvent.None,
	alwaysUnderlineAccessKeys: async () => false,
	isScreenReaderOptimized: () => true,
	isMotionReduced: () => false,
	isTransparencyReduced: () => false,
	getAccessibilitySupport: () => AccessibilitySupport.Enabled,
	setAccessibilitySupport: () => { },
	alert: () => { },
	status: () => { },
};

function delay(targetWindow: Pick<Window, 'setTimeout'>, duration: number): Promise<void> {
	return new Promise(resolve => targetWindow.setTimeout(resolve, duration));
}

test('format on type uses the live input position and keeps its trigger in one undo step', async () => {
	const dom = new JSDOM('<main></main>');
	using cleanup = toDisposable(() => dom.window.close());
	using model = new TextModel('alpha');
	using features = new TestLanguageFeaturesService();
	using registration = features.onTypeFormattingEditProvider.register('*', {
		autoFormatTriggerCharacters: [';'],
		provideOnTypeFormattingEdits(receivedModel, position, ch, options) {
			assert.equal(receivedModel, model);
			assert.deepEqual(position, new Position(1, 7));
			assert.equal(ch, ';');
			assert.equal(options.tabSize, model.getOptions().tabSize);
			return [{ range: model.getFullModelRange(), text: 'ALPHA;' }];
		},
	});
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, formatOnType: true, languageFeaturesService: features });
	editor.setPosition(new Position(1, 6));
	editor.trigger('keyboard', 'type', { text: ';' });
	await new Promise<void>(resolve => {
		const listener = model.onDidChangeContent(() => { listener.dispose(); resolve(); });
	});
	assert.equal(model.getValue(), 'ALPHA;');
	model.undo();
	assert.equal(model.getValue(), 'alpha');
});

test('format on type cancels late edits when disabled and when its provider is retired', async () => {
	for (const reason of ['disabled', 'provider', 'model', 'readonly', 'language'] as const) {
		const dom = new JSDOM('<main></main>');
		using cleanup = toDisposable(() => dom.window.close());
		using model = new TextModel('alpha');
		using features = new TestLanguageFeaturesService();
		const requested = new DeferredPromise<void>();
		const response = new DeferredPromise<import('../../../common/languages.js').TextEdit[]>();
		let cancelled = false;
		using registration = features.onTypeFormattingEditProvider.register('*', {
			autoFormatTriggerCharacters: [';'],
			provideOnTypeFormattingEdits(_model, _position, _ch, _options, token) {
				token.onCancellationRequested(() => { cancelled = true; });
				void requested.complete();
				return response.p;
			},
		});
		using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, formatOnType: true, languageFeaturesService: features });
		editor.setPosition(new Position(1, 6));
		editor.trigger('keyboard', 'type', { text: ';' });
		await requested.p;
		if (reason === 'disabled') editor.updateOptions({ formatOnType: false });
		if (reason === 'provider') registration.dispose();
		if (reason === 'model') editor.setModel(null);
		if (reason === 'readonly') editor.updateOptions({ readOnly: true });
		if (reason === 'language') model.setLanguage('typescript');
		assert.equal(cancelled, true, reason);
		await response.complete([{ range: model.getFullModelRange(), text: 'obsolete' }]);
		await Promise.resolve();
		assert.equal(model.getValue(), 'alpha;', reason);
	}
});

test('Tab edits text normally and leaves focus navigation to the browser in tab focus mode', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using cleanup = toDisposable(() => dom.window.close());
	using model = new TextModel('');
	model.updateOptions({ insertSpaces: false });
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model });
	editor.layout({ width: 200, height: 100 });
	editor.focus();
	const outcomes = [];
	for (const tabFocusMode of [false, true]) {
		editor.updateOptions({ tabFocusMode });
		model.setValue('');
		const event = new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
		editor.controller.element.dispatchEvent(event);
		outcomes.push({ tabFocusMode, text: model.getText(), prevented: event.defaultPrevented });
	}
	assert.deepEqual(outcomes, [
		{ tabFocusMode: false, text: '\t', prevented: true },
		{ tabFocusMode: true, text: '', prevented: false },
	]);
});

test('editor line-number width follows edits, undo, and model replacement before content events', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using cleanup = toDisposable(() => dom.window.close());
	using model = new TextModel(Array.from({ length: 9 }, () => 'line').join('\n'));
	using replacement = new TextModel('short');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineNumbersMinChars: 1,
		minimap: { enabled: false },
	});
	editor.layout({ width: 320, height: 80 });
	const digitWidth = editor.getOption(EditorOption.fontInfo).maxDigitWidth;
	const widths: number[] = [];
	using listener = editor.onDidChangeModelContent(() => widths.push(editor.getLayoutInfo().lineNumbersWidth));

	editor.executeEdits('test', [{ range: new Range(9, 5, 9, 5), text: '\nline' }]);
	editor.pushUndoStop();
	model.undo();
	model.setValue(Array.from({ length: 100 }, () => 'line').join('\n'));
	editor.setModel(replacement);
	widths.push(editor.getLayoutInfo().lineNumbersWidth);

	assert.deepEqual(widths, [2, 1, 3, 1].map(digits => Math.round(digits * digitWidth)));
});

test('model attachment preserves resized geometry without submitting the construction dimensions again', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using cleanup = toDisposable(() => dom.window.close());
	using first = new TextModel('first');
	using second = new TextModel('second '.repeat(80));
	for (const dimension of [{ width: 320, height: 120 }, { width: 0, height: 0 }]) {
		using editor = createTestCodeEditor({
			container: requiredElement(dom.window.document, 'main'), model: first, dimension,
			wordWrap: 'on', minimap: { enabled: false }, contributions: [],
		});
		editor.layout({ width: 800, height: 300 });
		const layouts: { width: number; height: number; }[] = [];
		using listener = editor.onDidLayoutChange(info => layouts.push({ width: info.width, height: info.height }));
		editor.setModel(second);
		assert.equal(editor.getLayoutInfo().width, 800);
		assert.equal(editor.getLayoutInfo().height, 300);
		assert.ok(layouts.every(size => size.width === 800 && size.height === 300));
		editor.setModel(null);
		editor.layout({ width: 640, height: 240 });
		layouts.length = 0;
		editor.setModel(first);
		assert.equal(editor.getLayoutInfo().width, 640);
		assert.equal(editor.getLayoutInfo().height, 240);
		assert.ok(layouts.every(size => size.width === 640 && size.height === 240));
	}
});

test('editor reads long-line wrapping from each attached model and honors accessibility overrides', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using cleanup = toDisposable(() => dom.window.close());
	using longModel = new TextModel('x'.repeat(20000));
	using shortModel = new TextModel('short');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model: longModel,
		accessibilityService: enabledAccessibilityService,
		accessibilitySupport: 'auto',
		wordWrap: 'off',
		minimap: { enabled: false },
	});
	editor.layout({ width: 320, height: 80 });
	const states: boolean[] = [];
	const read = (): void => { states.push(editor.getLayoutInfo().isWordWrapMinified); };
	read();
	editor.updateOptions({ accessibilitySupport: 'off' });
	read();
	editor.updateOptions({ accessibilitySupport: 'auto', wordWrapOverride1: 'off' });
	read();
	editor.updateOptions({ wordWrapOverride1: 'inherit' });
	read();
	editor.setModel(null);
	read();
	editor.setModel(shortModel);
	read();
	editor.setModel(longModel);
	read();
	assert.deepEqual(states, [true, false, false, true, false, false, true]);
});

test('CodeEditorWidget owns one canonical browser editing surface', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('alpha');
	const editor = createTestCodeEditor({ container, model, lineHeight: 20, ariaLabel: 'Code' });
	const ownerId = editor.getId();

	editor.layout({ width: 320, height: 80 });
	const fontTarget = h(dom.window.document, 'span');
	editor.applyFontInfo(fontTarget);

	assert.equal(editor.getDomNode().parentElement, container);
	assert.equal(editor.getDomNode().getAttribute('aria-label'), 'Code');
	assert.equal(editor.controller.element.getAttribute('aria-label'), 'Code');
	const margin = requiredElement<HTMLElement>(editor.getDomNode(), '.margin');
	assert.equal(margin.getAttribute('role'), 'presentation');
	assert.equal(margin.hasAttribute('aria-hidden'), false);
	assert.equal(margin.querySelector('.glyph-margin')?.getAttribute('aria-hidden'), 'true');
	assert.equal(margin.querySelector('.margin-view-overlays')?.getAttribute('aria-hidden'), 'true');
	assert.equal(margin.firstElementChild?.className, 'glyph-margin');
	assert.ok(editor.controller.editContext instanceof ViewPart);
	assert.strictEqual(TextAreaEditContextRegistry.get(editor.getId()), editor.controller.editContext);
	assert.deepEqual(editor.view.viewportLayout.viewportSize, { width: 320, height: 80 });
	assert.equal(fontTarget.style.fontFamily, editor.getDomNode().style.fontFamily);
	assert.equal(fontTarget.style.fontFeatureSettings, editor.getDomNode().style.fontFeatureSettings);

	editor.dispose();
	assert.equal(TextAreaEditContextRegistry.get(ownerId), undefined);
	assert.equal(editor.getDomNode().isConnected, false);
	assert.equal(model.getText(), 'alpha');
	assert.equal(editor.getModel(), null);
	assert.equal(editor.getSelections(), null);
	dom.window.close();
});

test('CodeEditorWidget scopes and updates the standard editor context keys', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('alpha');
	using services = new InstantiationService();
	using rootContextKeys = new ContextKeyService();
	services.registerInstance(IContextKeyService, rootContextKeys);
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
		instantiationService: services,
	});
	const scoped = editor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
	assert.notStrictEqual(scoped, rootContextKeys);
	assert.equal(scoped.getValue('editorSimpleInput'), false);
	assert.equal(scoped.getValue('editorReadonly'), false);
	assert.equal(scoped.getValue('editorHasSelection'), false);
	assert.equal(scoped.getValue('editorLangId'), model.getLanguageId());

	editor.setSelection(new Selection(1, 1, 1, 3));
	assert.equal(scoped.getValue('editorHasSelection'), true);
	editor.updateOptions({ readOnly: true });
	assert.equal(scoped.getValue('editorReadonly'), true);
	dom.window.close();
});

test('force retokenize action refreshes the active model through its syntax provider', async () => {
	await import('../../../contrib/tokenization/browser/tokenization.contribution.js');
	using providers = new SyntaxProviderRegistry();
	let requests = 0;
	using registration = providers.register({
		id: 'test.retokenize',
		languageIds: ['retokenize'],
		provideTokens: () => ({
			tokens: [{
				range: new Range(1, 1, 1, 6),
				tokenType: ++requests === 1 ? 'string' : 'comment',
				modifiers: [],
			}]
		}),
	});
	using model = new TextModel('value', { languageId: 'retokenize', tokenization: { syntaxProviderRegistry: providers } });
	for (let attempt = 0; attempt < 20 && !model.tokenization.hasAccurateTokensForLine(1); attempt++) {
		await new Promise(resolve => setTimeout(resolve, 0));
	}
	assert.equal(model.tokenization.getLanguageTokens(0)[0]?.tokenType, 'string');
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		contributions: []
	});
	try {
		const action = editor.getAction('editor.action.forceRetokenize');
		assert.ok(action);
		await action.run();
		assert.equal(model.tokenization.hasAccurateTokensForLine(1), false);
		for (let attempt = 0; attempt < 20 && !model.tokenization.hasAccurateTokensForLine(1); attempt++) {
			await new Promise(resolve => setTimeout(resolve, 0));
		}
		assert.deepEqual([requests, model.tokenization.getLanguageTokens(0)[0]?.tokenType], [2, 'comment']);
		editor.setModel(null);
		await action.run();
		assert.equal(requests, 2);
	} finally {
		dom.window.close();
	}
});

test('an editor without contributions renders model tokens across model replacement and isolates view decorations', async () => {
	using providers = new SyntaxProviderRegistry();
	let tokenType = 'keyword';
	using registration = providers.register({ id: 'test.core-tokens', languageIds: ['core-tokens'], provideTokens: () => ({ tokens: [{ range: new Range(1, 1, 1, 6), tokenType, modifiers: [] }] }) });
	using model = new TextModel('value', { languageId: 'core-tokens', tokenization: { syntaxProviderRegistry: providers } });
	using replacement = new TextModel('other', { languageId: 'core-tokens', tokenization: { syntaxProviderRegistry: providers } });
	await Promise.all([model.tokenization.whenReady(CancellationToken.None), replacement.tokenization.whenReady(CancellationToken.None)]);
	const dom = new JSDOM('<!doctype html><body><main></main><aside></aside></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using cleanup = toDisposable(() => dom.window.close());
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, contributions: [], minimap: { enabled: false } });
	using other = createTestCodeEditor({ container: requiredElement(dom.window.document, 'aside'), model, contributions: [], minimap: { enabled: false } });
	editor.layout({ width: 400, height: 80 });
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelector('.token-keyword')?.textContent, 'value');
	editor.createDecorationsCollection([{ range: new Range(1, 1, 1, 2), options: { description: 'own', inlineClassName: 'own-highlight' } }]);
	other.createDecorationsCollection([{ range: new Range(1, 2, 1, 3), options: { description: 'other', inlineClassName: 'other-highlight' } }]);
	assert.deepEqual(editor.getLineDecorations(1)?.map(decoration => decoration.options.description), ['own']);

	editor.setModel(replacement);
	tokenType = 'string';
	model.tokenization.resetTokenization();
	await model.tokenization.whenReady(CancellationToken.None);
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelector('.token-keyword')?.textContent, 'other');
	assert.equal(editor.getDomNode().querySelector('.token-string'), null);
	replacement.tokenization.resetTokenization();
	await replacement.tokenization.whenReady(CancellationToken.None);
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelector('.token-string')?.textContent, 'other');
});

for (const wordWrap of ['off', 'wordWrapColumn'] as const) {
	test(`injected text preserves source highlighting with wrapping ${wordWrap}`, async () => {
		using providers = new SyntaxProviderRegistry();
		using registration = providers.register({
			id: 'test.injected-tokens', languageIds: ['injected-tokens'],
			provideTokens: () => ({
				tokens: [
					{ range: new Range(1, 1, 1, 4), tokenType: 'keyword', modifiers: [] },
					{ range: new Range(1, 13, 1, 20), tokenType: 'string', modifiers: [] },
				]
			}),
		});
		using model = new TextModel('let value = "hello";', { languageId: 'injected-tokens', tokenization: { syntaxProviderRegistry: providers } });
		await model.tokenization.whenReady(CancellationToken.None);
		const dom = new JSDOM('<!doctype html><body><main></main></body>');
		dom.window.HTMLCanvasElement.prototype.getContext = () => null;
		using cleanup = toDisposable(() => dom.window.close());
		using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, contributions: [], minimap: { enabled: false }, wordWrap, wordWrapColumn: 12 });
		editor.createDecorationsCollection([4, 15].map(offset => ({
			range: new Range(1, offset + 1, 1, offset + 1),
			options: { description: 'test hint', after: { content: 'HINT', inlineClassName: 'test-hint' } },
		})));
		editor.layout({ width: 400, height: 160 });
		editor.view.render(true, false);
		const lines = editor.getDomNode().querySelector('.view-lines')!;
		assert.equal([...lines.querySelectorAll('.token-keyword')].map(node => node.textContent).join(''), 'let');
		assert.equal([...lines.querySelectorAll('.token-string')].map(node => node.textContent).join(''), '"hello"');
		assert.equal([...lines.querySelectorAll('.test-hint')].map(node => node.textContent).join(''), 'HINTHINT');
	});
}

test('move selected text actions update text, selection and undo through the editor', async () => {
	await import('../../../contrib/caretOperations/browser/caretOperations.js');
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('012345');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		contributions: []
	});
	try {
		const left = editor.getAction('editor.action.moveCarretLeftAction');
		const right = editor.getAction('editor.action.moveCarretRightAction');
		assert.ok(left && right);
		editor.setSelection(new Selection(1, 3, 1, 5));
		await left.run();
		assert.deepEqual([model.getValue(), editor.getSelection()?.toString()], ['023145', '[1,2 -> 1,4]']);
		model.undo();
		assert.equal(model.getValue(), '012345');

		editor.setSelection(new Selection(1, 3, 1, 5));
		await right.run();
		assert.deepEqual([model.getValue(), editor.getSelection()?.toString()], ['014235', '[1,4 -> 1,6]']);
		model.undo();
		assert.equal(model.getValue(), '012345');

		editor.setSelection(new Selection(1, 5, 1, 3));
		await left.run();
		assert.deepEqual([model.getValue(), editor.getSelection()?.toString()], ['023145', '[1,4 -> 1,2]']);
		model.undo();
		editor.setSelection(new Selection(1, 1, 1, 3));
		await left.run();
		assert.deepEqual([model.getValue(), editor.getSelection()?.toString()], ['012345', '[1,1 -> 1,3]']);
		editor.setSelection(new Selection(1, 5, 1, 7));
		await right.run();
		assert.deepEqual([model.getValue(), editor.getSelection()?.toString()], ['012345', '[1,5 -> 1,7]']);
		editor.updateOptions({ readOnly: true });
		assert.deepEqual([left.isSupported(), right.isSupported()], [false, false]);
		editor.updateOptions({ readOnly: false });
		model.setValue('012345\nabcdef');
		editor.setSelections([new Selection(1, 3, 1, 5), new Selection(2, 3, 2, 5)]);
		await left.run();
		assert.deepEqual([
			model.getValue(),
			(editor.getSelections() ?? []).map(selection => selection.toString()),
		], ['023145\nacdbef', ['[1,2 -> 1,4]', '[2,2 -> 2,4]']]);
		model.setValue('012345\nabcdef');
		editor.setSelection(new Selection(1, 2, 2, 3));
		await left.run();
		await right.run();
		assert.deepEqual([model.getValue(), editor.getSelection()?.toString()], ['012345\nabcdef', '[1,2 -> 2,3]']);
		editor.setSelection(new Selection(2, 1, 2, 1));
		await left.run();
		await right.run();
		assert.deepEqual([
			model.getValue(),
			(editor.getSelections() ?? []).map(selection => selection.toString()),
		], ['012345\nabcdef', ['[2,1 -> 2,1]']]);
	} finally {
		dom.window.close();
	}
});

test('insert final new line action appends the model EOL and keeps the selection', async () => {
	await import('../../../contrib/insertFinalNewLine/browser/insertFinalNewLine.js');
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('alpha');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		contributions: []
	});
	try {
		const action = editor.getAction('editor.action.insertFinalNewLine');
		assert.ok(action);
		editor.setSelection(new Selection(1, 4, 1, 2));
		await action.run();
		assert.deepEqual([model.getValue(), editor.getSelection()?.toString()], ['alpha\n', '[1,4 -> 1,2]']);
		model.undo();
		assert.equal(model.getValue(), 'alpha');
		editor.setModel(null);
		await action.run();
	} finally {
		dom.window.close();
	}
});

test('CodeEditorWidget actions keep their editor context across read-only changes and model switches', async () => {
	await import('../../../contrib/linesOperations/browser/linesOperations.js');
	const dom = new JSDOM('<!doctype html><body><main></main><aside></aside></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using first = new TextModel('first\nkeep');
	using second = new TextModel('second\nkeep');
	using replacement = new TextModel('replacement\nkeep');
	using services = new InstantiationService();
	using rootContext = new ContextKeyService();
	services.registerInstance(IContextKeyService, rootContext);
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'), model: first,
		readOnly: true, instantiationService: services,
	});
	using other = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'aside'), model: second,
		instantiationService: services,
	});
	try {
		const action = editor.getAction('editor.action.deleteLines')!;
		const context = editor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
		other.focus();
		assert.equal(editor.getAction('missing.action'), null);
		assert.equal(action.isSupported(), false);
		assert.equal(editor.getSupportedActions().some(candidate => candidate.id === action.id), false);
		assert.equal(other.getAction(action.id)!.isSupported(), true);
		await action.run();
		assert.deepEqual([first.getValue(), second.getValue()], ['first\nkeep', 'second\nkeep']);
		editor.updateOptions({ readOnly: false });
		assert.equal(action.isSupported(), true);
		await editor.getSupportedActions().find(candidate => candidate.id === action.id)!.run();
		assert.deepEqual([first.getValue(), second.getValue()], ['keep', 'second\nkeep']);
		editor.setModel(null);
		await action.run();
		assert.equal(context.getValue('editorLangId'), '');
		editor.setModel(replacement);
		assert.strictEqual(editor.invokeWithinContext(accessor => accessor.get(IContextKeyService)), context);
		await action.run();
		assert.deepEqual([first.getValue(), replacement.getValue(), second.getValue()], ['keep', 'keep', 'second\nkeep']);
		editor.dispose();
		await assert.rejects(action.run(), ReferenceError);
	} finally {
		dom.window.close();
	}
});

test('editor configuration updates rerender line-number, selection, whitespace, and indent overlays', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('one\n    two\n\tthree');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
		lineNumbers: 'relative',
		renderWhitespace: 'selection',
		guides: { indentation: true },
		minimap: { enabled: false },
	});
	editor.layout({ width: 280, height: 60 });
	editor.view.render(true, false);

	const lineNumber = (lineIndex: number): string => requiredElement<HTMLElement>(
		editor.getDomNode(),
		`.margin-view-overlays .view-overlay-line[data-line-index="${lineIndex}"] .line-numbers`,
	).textContent ?? '';
	assert.equal(lineNumber(0), '1');
	editor.setPosition(new Position(3, 1));
	editor.view.render(true, false);
	assert.equal(lineNumber(0), '2');
	assert.equal(lineNumber(2), '3');

	editor.setSelection(new Selection(2, 1, 2, 5));
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-selection').length, 1);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-whitespace').length, 4);
	assert.equal(editor.getDomNode().querySelectorAll('.view-overlay-line[data-line-index="1"] .stanza-editor-indent-guide').length, 1);
	assert.equal(editor.getDomNode().querySelectorAll('.view-overlay-line[data-line-index="2"] .stanza-editor-indent-guide').length, 1);

	let configurationChanges = 0;
	using configurationListener = editor.onDidChangeConfiguration(() => configurationChanges += 1);
	editor.updateOptions({
		lineNumbers: 'off',
		renderWhitespace: 'all',
		guides: { indentation: false },
	});
	editor.view.render(true, false);
	assert.equal(configurationChanges, 1);
	assert.equal(editor.getOption(EditorOption.lineNumbers).renderType, RenderLineNumbersType.Off);
	assert.equal(editor.getOptions().get(EditorOption.renderWhitespace), 'all');
	assert.equal(editor.getRawOptions().lineNumbers, 'off');
	assert.equal(editor.getDomNode().classList.contains('hide-line-numbers'), true);
	assert.equal(requiredElement<HTMLElement>(editor.getDomNode(), '.margin').style.getPropertyValue('--stanza-editor-line-numbers-width'), '0px');
	assert.equal(editor.getDomNode().querySelectorAll('.margin-view-overlays .line-numbers').length, 0);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-whitespace').length, 5);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-indent-guide').length, 0);
	dom.window.close();
});

test('simple line numbers and empty overlays do not create or serialize temporary rows', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel('one\ntwo\nthree');
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, renderWhitespace: 'none', minimap: { enabled: false } });
	editor.layout({ width: 280, height: 100 });
	editor.view.render(true, false);
	const prototype = dom.window.Element.prototype;
	const innerHTML = Object.getOwnPropertyDescriptor(prototype, 'innerHTML')!;
	const createElement = dom.window.document.createElement;
	let elementsCreated = 0;
	let temporaryRowsSerialized = 0;
	try {
		dom.window.document.createElement = function (...args: Parameters<Document['createElement']>) {
			elementsCreated++;
			return createElement.apply(this, args);
		};
		Object.defineProperty(prototype, 'innerHTML', {
			...innerHTML,
			get() {
				if (this.tagName === 'DIV' && !this.isConnected && !this.className) temporaryRowsSerialized++;
				return innerHTML.get!.call(this);
			},
		});
		editor.setPosition(new Position(2, 1));
		editor.view.render(true, false);
		assert.equal(temporaryRowsSerialized, 0);
		assert.equal(elementsCreated, 0);
		assert.deepEqual([...editor.getDomNode().querySelectorAll('.margin-view-overlays .line-numbers')].map(node => node.textContent), ['1', '2', '3']);
	} finally {
		dom.window.document.createElement = createElement;
		Object.defineProperty(prototype, 'innerHTML', innerHTML);
	}
});

test('line-number strings escape custom text and retain active and wrapped row behavior', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel('wrapped text '.repeat(12) + '\nlast');
	const label = (lineNumber: number) => `<img src=x onerror="throw 1"> & '${lineNumber}'`;
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, lineNumbers: label, wordWrap: 'on', minimap: { enabled: false } });
	editor.layout({ width: 180, height: 300 });
	editor.view.render(true, false);
	const numbers = [...editor.getDomNode().querySelectorAll<HTMLElement>('.margin-view-overlays .line-numbers')];
	assert.equal(numbers[0]!.textContent, label(1));
	assert.equal(numbers[1]!.textContent, '');
	assert.ok(numbers.length > 2);
	assert.equal(editor.getDomNode().querySelectorAll('.margin-view-overlays img').length, 0);
	assert.equal(numbers[0]!.classList.contains('active-line-number'), true);
	assert.equal(numbers[1]!.classList.contains('active-line-number'), true);
	editor.updateOptions({ lineNumbers: 'relative', wordWrap: 'off' });
	editor.setPosition(new Position(2, 1));
	editor.view.render(true, false);
	assert.deepEqual([...editor.getDomNode().querySelectorAll('.margin-view-overlays .line-numbers')].map(node => node.textContent), ['1', '2']);
});

test('empty overlay results clear earlier selection, whitespace and indentation content', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel('root\n    one\n    two');
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, renderWhitespace: 'selection', guides: { indentation: true, bracketPairs: false }, minimap: { enabled: false } });
	editor.layout({ width: 280, height: 100 });
	editor.setSelection(new Selection(2, 1, 2, 5));
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-selection').length, 1);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-whitespace').length, 4);
	assert.ok(editor.getDomNode().querySelectorAll('.stanza-editor-indent-guide').length > 0);
	editor.setPosition(new Position(2, 1));
	model.setValue('root\none\ntwo');
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-selection, .stanza-editor-whitespace, .stanza-editor-indent-guide').length, 0);
	editor.updateOptions({ renderWhitespace: 'all' });
	model.setValue('root\n    one\n    two');
	editor.setSelection(new Selection(3, 1, 3, 5));
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-selection').length, 1);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-whitespace').length, 8);
	assert.ok(editor.getDomNode().querySelectorAll('.stanza-editor-indent-guide').length > 0);
});

test('indent guides use model indentation units and include blank lines in the active block', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel('root\n\tchild\n\n    sibling\nroot');
	model.updateOptions({ tabSize: 4, indentSize: 2 });
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
		guides: { indentation: true, bracketPairs: false, highlightActiveIndentation: true },
		minimap: { enabled: false },
	});
	editor.layout({ width: 300, height: 140 });
	editor.view.render(true, false);
	editor.setPosition(new Position(3, 1));
	editor.view.render(true, false);
	const guides = (line: number) => [...editor.getDomNode().querySelectorAll<HTMLElement>(`.view-overlay-line[data-line-index="${line}"] .stanza-editor-indent-guide`)];
	assert.deepEqual([0, 1, 2, 3, 4].map(line => guides(line).length), [0, 2, 2, 2, 0]);
	assert.deepEqual(guides(2).map(guide => guide.classList.contains('active')), [false, true]);
	assert.deepEqual(guides(1).map(guide => guide.style.left), guides(2).map(guide => guide.style.left));
	assert.deepEqual(guides(3).map(guide => guide.style.left), guides(2).map(guide => guide.style.left));
	model.updateOptions({ indentSize: 4 });
	editor.view.render(true, false);
	assert.deepEqual([1, 2, 3].map(line => guides(line).length), [1, 1, 1]);
	assert.equal(guides(2)[0]?.classList.contains('active'), true);
	editor.updateOptions({ guides: { highlightActiveIndentation: false } });
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-indent-guide.active').length, 0);
	model.setValue('root\nplain\n\nplain\nroot');
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().querySelectorAll('.stanza-editor-indent-guide').length, 0);
});

test('CodeEditorWidget exposes editor-owned scroll geometry', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('one\ntwo\nthree\nfour\nfive');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
	});
	editor.layout({ width: 240, height: 40 });
	editor.setScrollTop(40);

	assert.equal(editor.getScrollTop(), 40);
	assert.equal(editor.getDomNode().scrollTop, 0);
	assert.equal(requiredElement<HTMLElement>(editor.getDomNode(), ':scope > .ash-smooth-scrollable').scrollTop, 0);
	assert.equal(requiredElement<HTMLElement>(editor.getDomNode(), '.margin').parentElement, editor.getDomNode());
	assert.equal(editor.getContentHeight(), 100);
	assert.equal(editor.hasPendingScrollAnimation(), false);
	assert.equal(editor.getTopForLineNumber(3), 40);
	assert.equal(editor.getTopForPosition(3, 2), 40);
	assert.equal(editor.getBottomForLineNumber(3), 60);
	assert.deepEqual(editor.getVisibleRanges(), [new Range(3, 1, 4, 5)]);
	dom.window.close();
});

test('embedded editor content height shrinks below the viewport when lines are hidden', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('one\ntwo\nthree\nfour\nfive');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20
	});
	editor.layout({ width: 240, height: 300 });
	const heights: number[] = [];
	using listener = editor.onDidContentSizeChange(event => {
		if (event.contentHeightChanged) heights.push(event.contentHeight);
	});
	assert.equal(editor.getContentHeight(), 100);
	assert.equal(editor.view.currentLayout.contentSize.height, 300);
	editor.setHiddenAreas([new Range(2, 1, 5, 1)]);
	assert.equal(editor.getContentHeight(), 20);
	assert.equal(editor.view.currentLayout.contentSize.height, 300);
	editor.setHiddenAreas([]);
	assert.equal(editor.getContentHeight(), 100);
	assert.deepEqual(heights, [20, 100]);
	dom.window.close();
});

test('common editor reveal modes scroll without changing selection or borrowing model ownership', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel(Array.from({ length: 60 }, () => 'line').join('\n'));
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20
	});
	const control: IEditor = editor;
	control.layout({ width: 300, height: 100 });
	control.setPosition(new Position(2, 2));
	const selection = control.getSelection();
	const range = { startLineNumber: 20, startColumn: 2, endLineNumber: 20, endColumn: 3 };
	const position = { lineNumber: 20, column: 2 };
	const cases: readonly [() => void, number][] = [
		[() => control.revealLine(20, ScrollType.Immediate), 300],
		[() => control.revealLineInCenter(20, ScrollType.Immediate), 340],
		[() => control.revealLineInCenterIfOutsideViewport(20, ScrollType.Immediate), 340],
		[() => control.revealLineNearTop(20, ScrollType.Immediate), 280],
		[() => control.revealPosition(position, ScrollType.Immediate), 300],
		[() => control.revealPositionInCenter(position, ScrollType.Immediate), 340],
		[() => control.revealPositionInCenterIfOutsideViewport(position, ScrollType.Immediate), 340],
		[() => control.revealPositionNearTop(position, ScrollType.Immediate), 280],
		[() => control.revealLines(20, 21, ScrollType.Immediate), 320],
		[() => control.revealLinesInCenter(20, 21, ScrollType.Immediate), 350],
		[() => control.revealLinesInCenterIfOutsideViewport(20, 21, ScrollType.Immediate), 350],
		[() => control.revealLinesNearTop(20, 21, ScrollType.Immediate), 280],
		[() => control.revealRange(range, ScrollType.Immediate), 300],
		[() => control.revealRangeInCenter(range, ScrollType.Immediate), 340],
		[() => control.revealRangeAtTop(range, ScrollType.Immediate), 380],
		[() => control.revealRangeInCenterIfOutsideViewport(range, ScrollType.Immediate), 340],
		[() => control.revealRangeNearTop(range, ScrollType.Immediate), 280],
		[() => control.revealRangeNearTopIfOutsideViewport(range, ScrollType.Immediate), 280],
	];
	for (const [reveal, expectedTop] of cases) {
		editor.setScrollTop(0);
		reveal();
		assert.equal(editor.getScrollTop(), expectedTop);
		assert.deepEqual(control.getSelection(), selection);
	}
	editor.setScrollTop(330);
	control.revealRangeInCenterIfOutsideViewport(range, ScrollType.Immediate);
	assert.equal(editor.getScrollTop(), 330);
	control.revealRangeNearTopIfOutsideViewport(range, ScrollType.Immediate);
	assert.equal(editor.getScrollTop(), 330);
	control.setModel(null);
	for (const [reveal] of cases) reveal();
	assert.deepEqual([control.getModel(), control.getSelection(), model.isDisposed()], [null, null, false]);
});

test('simple inputs expose shortcuts only for installed hover and suggestion controllers', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel('text');
	for (const contributionIds of [[], ['editor.contrib.hover'], ['editor.contrib.suggestController']]) {
		using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, isSimpleWidget: true, contributionIds });
		const context = editor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
		const bindings = editor.invokeWithinContext(accessor => accessor.get(IKeybindingService).getKeybindings());
		const enabled = (id: string) => bindings.some(binding => binding.command === id && context.contextMatchesRules(binding.when));
		editor.focus();
		assert.equal(enabled('editor.action.showHover'), contributionIds.includes('editor.contrib.hover'));
		assert.equal(enabled('editor.action.triggerSuggest'), contributionIds.includes('editor.contrib.suggestController'));
		editor.controller.element.blur();
		assert.equal(enabled('editor.action.showHover'), false);
		assert.equal(enabled('editor.action.triggerSuggest'), false);
	}
});

test('widget focus queries follow DOM focus before deferred blur events', () => {
	const dom = new JSDOM('<!doctype html><body><main></main><aside></aside><button id="outside">outside</button></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel('text');
	using first = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model });
	using second = createTestCodeEditor({ container: requiredElement(dom.window.document, 'aside'), model });
	const header = dom.window.document.createElement('button');
	first.getDomNode().append(header);
	const observed = observableCodeEditor(first);
	first.focus();
	header.focus();
	const context = first.invokeWithinContext(accessor => accessor.get(IContextKeyService));
	assert.deepEqual([observed.isTextFocused.get(), observed.isFocused.get(), context.getValue('editorTextFocus'), context.getValue('editorFocus')], [false, true, false, true]);

	second.focus();
	assert.deepEqual([first.hasWidgetFocus(), second.hasWidgetFocus()], [false, true]);
	header.focus();
	assert.deepEqual([first.hasWidgetFocus(), second.hasWidgetFocus(), second.hasTextFocus()], [true, false, false]);
	requiredElement<HTMLButtonElement>(dom.window.document, '#outside').focus();
	assert.deepEqual([first.hasWidgetFocus(), second.hasWidgetFocus()], [false, false]);
});

test('common editor visibility notifications settle focus before the next input', () => {
	const dom = new JSDOM('<!doctype html><body><main></main><button id="outside">outside</button></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel('text');
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model });
	const control: IEditor = editor;
	control.focus();
	assert.deepEqual([control.hasTextFocus(), editor.hasWidgetFocus()], [true, true]);
	requiredElement<HTMLButtonElement>(dom.window.document, '#outside').focus();
	control.onHide();
	assert.deepEqual([control.hasTextFocus(), editor.hasWidgetFocus()], [false, false]);
	control.onVisible();
	assert.equal(dom.window.document.activeElement?.id, 'outside');
	control.focus();
	control.onVisible();
	assert.deepEqual([control.hasTextFocus(), editor.hasWidgetFocus()], [true, true]);
	control.setModel(null);
	control.onHide();
	control.onVisible();
	assert.deepEqual([control.hasTextFocus(), model.isDisposed()], [false, false]);
});

test('common editor columns follow tabs and Unicode after replacing and detaching its model', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	using model = new TextModel('\t中😀é');
	model.updateOptions({ tabSize: 4 });
	using replacement = new TextModel('\tab');
	replacement.updateOptions({ tabSize: 8 });
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model });
	const control: IEditor = editor;
	assert.equal(control.getEditorType(), EditorType.ICodeEditor);
	assert.deepEqual([2, 3, 5, 7].map(column => [control.getVisibleColumnFromPosition({ lineNumber: 1, column }), control.getStatusbarColumn({ lineNumber: 1, column })]), [[5, 5], [7, 6], [9, 7], [10, 9]]);
	control.setPosition(new Position(1, 3));
	const state = control.saveViewState();
	control.setPosition(new Position(1, 1));
	control.restoreViewState(state);
	assert.deepEqual(control.getPosition(), new Position(1, 3));
	control.restoreViewState({ original: null, modified: null });
	assert.deepEqual(control.getPosition(), new Position(1, 3));
	control.setModel(replacement);
	assert.deepEqual([control.getVisibleColumnFromPosition({ lineNumber: 1, column: 2 }), control.getStatusbarColumn({ lineNumber: 1, column: 2 })], [9, 9]);
	control.setModel(null);
	assert.deepEqual([control.getVisibleColumnFromPosition({ lineNumber: 1, column: 2 }), control.getStatusbarColumn({ lineNumber: 1, column: 2 })], [2, 2]);
});

test('CodeEditorWidget isolates model decorations by editor lifetime', () => {
	const dom = new JSDOM('<!doctype html><body><main></main><aside></aside></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('alpha');
	const first = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
	});
	const second = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'aside'),
		model,
		lineHeight: 20,
	});
	let firstId = '';
	let secondId = '';
	first.changeDecorations(accessor => {
		firstId = accessor.addDecoration(new Range(1, 1, 1, 3), { description: 'first editor' });
	});
	second.changeDecorations(accessor => {
		secondId = accessor.addDecoration(new Range(1, 3, 1, 5), { description: 'second editor' });
	});

	assert.deepEqual(model.getAllDecorations().map(decoration => decoration.id), [firstId, secondId]);
	first.dispose();
	assert.equal(model.getDecorationRange(firstId), null);
	assert.deepEqual(model.getDecorationRange(secondId), new Range(1, 3, 1, 5));
	second.removeDecorations([secondId]);
	assert.equal(model.getAllDecorations().length, 0);
	second.dispose();
	dom.window.close();
});

test('CodeEditorWidget owns decoration collections and reveals without moving selection', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('one\ntwo\nthree\nfour');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
	});
	editor.layout({ width: 240, height: 40 });
	const selection = Selection.fromPositions(new Position(1, 2));
	editor.setSelection(selection);
	const decorations = editor.createDecorationsCollection([{ range: new Range(2, 1, 2, 4), options: { description: 'owned collection' } }]);

	editor.revealRange(new Range(4, 1, 4, 5));

	assert.deepEqual(editor.getSelection(), selection);
	assert.deepEqual(decorations.getRange(0), new Range(2, 1, 2, 4));
	decorations.clear();
	assert.equal(model.getAllDecorations().length, 0);
	dom.window.close();
});

test('CodeEditorWidget owns content and glyph margin widget layout through the standard APIs', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('one\ntwo\nthree');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
		glyphMargin: true,
	});
	editor.layout({ width: 240, height: 60 });
	editor.view.render(true, false);

	const contentNode = h(dom.window.document, 'div');
	const contentWidget: IContentWidget = {
		suppressMouseDown: true,
		getId: () => 'test.content.widget',
		getDomNode: () => contentNode,
		getPosition: () => ({ position: new Position(2, 2), preference: [ContentWidgetPositionPreference.EXACT] }),
	};
	editor.addContentWidget(contentWidget);
	editor.view.render(true, false);
	assert.equal(contentNode.getAttribute('widgetId'), 'test.content.widget');
	assert.equal(contentNode.style.display, 'block');
	const pointerDown = new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
	contentNode.dispatchEvent(pointerDown);
	assert.equal(pointerDown.defaultPrevented, true);

	const glyphNode = h(dom.window.document, 'button');
	let glyphPosition = { lane: GlyphMarginLane.Center, zIndex: 1, range: new Range(1, 1, 1, 1) };
	const glyphWidget: IGlyphMarginWidget = {
		getId: () => 'test.glyph.widget',
		getDomNode: () => glyphNode,
		getPosition: () => glyphPosition,
	};
	editor.addGlyphMarginWidget(glyphWidget);
	editor.view.render(true, false);
	assert.equal(glyphNode.getAttribute('widgetId'), 'test.glyph.widget');
	assert.equal(glyphNode.style.display, 'block');
	assert.equal(glyphNode.style.top, '0px');

	glyphPosition = { lane: GlyphMarginLane.Center, zIndex: 2, range: new Range(2, 1, 2, 1) };
	editor.layoutGlyphMarginWidget(glyphWidget);
	editor.view.render(true, false);
	assert.equal(glyphNode.style.top, '20px');
	editor.removeGlyphMarginWidget(glyphWidget);
	assert.equal(glyphNode.isConnected, false);
	editor.removeContentWidget(contentWidget);
	assert.equal(contentNode.isConnected, false);
	dom.window.close();
});

test('CodeEditorWidget reveals ranges through the ViewModel event contract', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel(Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n'));
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
	});
	editor.layout({ width: 240, height: 40 });
	const target = new Range(10, 1, 10, 1);

	editor.revealRange(target, ScrollType.Immediate);
	assert.ok(editor.getScrollTop() > 0);
	assert.ok(editor.getTopForLineNumber(10) >= editor.getScrollTop());
	assert.ok(editor.getBottomForLineNumber(10) <= editor.getScrollTop() + 40);

	editor.setScrollTop(0, ScrollType.Immediate);
	editor._getViewModel()!.revealRange('test', false, target, VerticalRevealType.Center, ScrollType.Immediate);
	assert.equal(editor.getScrollTop(), 170);
	dom.window.close();
});

test('CodeEditorWidget runs in-place replacement through the registered contribution', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('value 1');
	using editor = createTestCodeEditor({ container, model, lineHeight: 20 });
	editor.setSelection(Selection.fromPositions(new Position(1, 7), new Position(1, 8)));

	const next = new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '.', ctrlKey: true, shiftKey: true }) as unknown as KeyboardEvent;
	editor.controller.element.dispatchEvent(next);
	assert.equal(next.defaultPrevented, true);
	await waitForText(model, 'value 2');

	const previous = new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ',', ctrlKey: true, shiftKey: true }) as unknown as KeyboardEvent;
	editor.controller.element.dispatchEvent(previous);
	assert.equal(previous.defaultPrevented, true);
	await waitForText(model, 'value 1');
	dom.window.close();
});

test('CodeEditorWidget selects the full replacement and keeps an empty caret column', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('flag true');
	using editor = createTestCodeEditor({ container, model, lineHeight: 20 });
	editor.setSelection(new Selection(1, 6, 1, 10));

	const replace = (key: string) => editor.controller.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true, cancelable: true, key, ctrlKey: true, shiftKey: true,
	}));
	replace('.');
	await waitForText(model, 'flag false');
	assert.equal(editor.getSelection()?.toString(), '[1,6 -> 1,11]');
	replace(',');
	await waitForText(model, 'flag true');
	assert.equal(editor.getSelection()?.toString(), '[1,6 -> 1,10]');

	model.setValue('value 9');
	editor.setPosition(new Position(1, 8));
	replace('.');
	await waitForText(model, 'value 10');
	assert.equal(editor.getSelection()?.toString(), '[1,8 -> 1,8]');
	dom.window.close();
});

test('CodeEditorWidget owns padding, placeholder, and current-line presentation for embedded editors', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel();
	using editor = createTestCodeEditor({
		container,
		model,
		lineHeight: 20,
		placeholder: 'Ask Ash',
		presentation: 'embedded',
		padding: { top: 20, bottom: 20 },
	});

	editor.layout({ width: 320, height: 40 });
	editor.view.render(true, false);

	assert.equal(editor.getDomNode().querySelector('.view-line.active'), null);
	assert.ok(editor.getDomNode().querySelector('.stanza-editor-caret'));
	assert.equal(requiredElement<HTMLElement>(editor.getDomNode(), '.view-lines').style.top, '0px');
	assert.equal(requiredElement<HTMLElement>(editor.getDomNode(), '.view-lines').style.transform, '');
	assert.equal(requiredElement<HTMLElement>(editor.getDomNode(), '.view-line').style.top, '20px');
	assert.equal(editor.getDomNode().style.getPropertyValue('--stanza-editor-padding-left'), '12px');
	assert.equal(editor.getDomNode().style.getPropertyValue('--stanza-editor-padding-right'), '12px');
	assert.equal(requiredElement<HTMLElement>(editor.getDomNode(), '.stanza-editor-placeholder-text').style.top, '20px');
	assert.equal(editor.view.viewportLayout.contentSize.height, 60);
	dom.window.close();
});

test('ViewCursors follows view positions, configuration, focus, composition, and multicursor state', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const model = new TextModel('alpha beta gamma delta epsilon');
	const editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		lineHeight: 20,
		lineWrapping: EditorLineWrapping.On,
		cursorBlinking: 'blink',
		cursorStyle: 'line',
		overtypeCursorStyle: 'block',
	});
	editor.layout({ width: 90, height: 100 });
	editor.view.render(true, false);
	const targetPosition = editor._getViewModel()!.coordinatesConverter.convertViewPositionToModelPosition(new Position(3, 1));
	editor.setPosition(targetPosition);
	editor.view.render(true, false);

	const layer = requiredElement<HTMLElement>(editor.getDomNode(), '.cursors-layer');
	const primary = requiredElement<HTMLElement>(layer, '.cursor');
	assert.equal(layer.getAttribute('role'), 'presentation');
	assert.equal(layer.getAttribute('aria-hidden'), 'true');
	const viewPosition = editor._getViewModel()!.coordinatesConverter.convertModelPositionToViewPosition(targetPosition);
	assert.equal(viewPosition.lineNumber, 3);
	assert.equal(primary.style.top, `${(viewPosition.lineNumber - 1) * 20}px`);
	assert.equal(primary.style.visibility, 'hidden');

	editor.focus();
	editor.view.render(true, false);
	assert.equal(primary.style.visibility, 'inherit');
	editor.setSelections([new Selection(1, 1, 1, 2), new Selection(1, 3, 1, 3)]);
	editor.view.render(true, false);
	assert.equal(layer.classList.contains('has-selection'), true);
	assert.equal(layer.querySelectorAll('.cursor').length, 2);
	assert.ok(layer.querySelector('.cursor-primary'));
	assert.ok(layer.querySelector('.cursor-secondary'));

	editor.controller.textArea!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Insert' }));
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().classList.contains('overtype'), true);
	assert.equal(layer.classList.contains('cursor-block-style'), true);

	editor._getViewModel()!.onCompositionStart();
	editor.view.render(true, false);
	assert.equal(primary.style.visibility, 'hidden');
	editor._getViewModel()!.onCompositionEnd();
	editor.view.render(true, false);
	assert.equal(primary.style.visibility, 'inherit');
	editor.controller.textArea!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Insert' }));
	editor.view.render(true, false);
	assert.equal(editor.getDomNode().classList.contains('overtype'), false);
	assert.equal(layer.classList.contains('cursor-line-style'), true);

	editor.dispose();
	assert.equal(layer.isConnected, false);
	model.dispose();
	dom.window.close();
});

test('PlaceholderTextContribution follows model emptiness and editor layout', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel();
	using editor = createTestCodeEditor({
		container,
		model,
		lineHeight: 20,
		placeholder: 'Ask Ash',
		padding: { top: 8, bottom: 8 },
	});

	editor.layout({ width: 320, height: 80 });
	editor.view.render(true, false);
	const placeholder = requiredElement<HTMLElement>(editor.getDomNode(), '.stanza-editor-placeholder-text');
	const layout = editor.getLayoutInfo();
	assert.strictEqual(PlaceholderTextContribution.get(editor), editor.getContribution(PlaceholderTextContribution.ID));
	assert.deepEqual({
		display: dom.window.getComputedStyle(placeholder).display,
		left: placeholder.style.left,
		top: placeholder.style.top,
		width: placeholder.style.width,
		lineHeight: placeholder.style.lineHeight,
	}, {
		display: 'block',
		left: `${layout.contentLeft}px`,
		top: '8px',
		width: `${layout.contentWidth - layout.verticalScrollbarWidth}px`,
		lineHeight: '20px',
	});

	const text = placeholder.firstChild;
	assert.equal(text?.textContent, 'Ask Ash');
	editor.layout({ width: 405, height: 80 });
	editor.view.render(true, false);
	assert.equal(placeholder.firstChild, text, 'A resize must keep the placeholder text node');
	assert.equal(placeholder.style.width, `${editor.getLayoutInfo().contentWidth - editor.getLayoutInfo().verticalScrollbarWidth}px`);
	model.reset('alpha');
	editor.view.render(true, false);
	assert.equal(dom.window.getComputedStyle(placeholder).display, 'none');
	editor.updateOptions({ placeholder: 'Ask again' });
	model.reset('');
	editor.view.render(true, false);
	assert.equal(dom.window.getComputedStyle(placeholder).display, 'block');
	assert.equal(placeholder.textContent, 'Ask again');
	dom.window.close();
});

async function waitForText(model: TextModel, expected: string): Promise<void> {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		if (model.getText() === expected) return;
		await new Promise(resolve => setTimeout(resolve, 0));
	}
	assert.equal(model.getText(), expected);
}

function requiredElement<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
	const element = root.querySelector<T>(selector);
	assert.ok(element);
	return element;
}

test('trigger dispatches actions and commands in the receiving editor with its context', async () => {
	const { EditorAction, EditorCommand, registerEditorAction, registerEditorCommand } = await import('../../../browser/editorExtensions.js');
	const calls: { editor: ICodeEditor; args: unknown; }[] = [];
	const condition = ContextKeyExpr.has('test.trigger.enabled');
	registerEditorAction(class extends EditorAction {
		constructor() { super({ id: 'test.trigger.action', label: 'Test trigger', alias: 'Test trigger', precondition: condition }); }
		public run(_accessor: unknown, editor: ICodeEditor, args: unknown): void { calls.push({ editor, args }); }
	});
	registerEditorCommand(new class extends EditorCommand {
		constructor() { super({ id: 'test.trigger.command', precondition: condition }); }
		public runEditorCommand(_accessor: unknown, editor: ICodeEditor, args: unknown): void { calls.push({ editor, args }); }
	}());
	const dom = new JSDOM('<!doctype html><body><main></main><aside></aside></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('alpha');
	using otherModel = new TextModel('beta');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		contributions: []
	});
	using other = createTestCodeEditor({ container: requiredElement(dom.window.document, 'aside'), model: otherModel, contributions: [] });
	const context = editor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
	context.setContext('test.trigger.enabled', false);
	other.invokeWithinContext(accessor => accessor.get(IContextKeyService)).setContext('test.trigger.enabled', true);
	other.focus();
	const payload = Object.freeze({ value: 42 });
	for (const id of ['test.trigger.action', 'test.trigger.command']) editor.trigger('test', id, payload);
	assert.deepEqual(calls, []);
	context.setContext('test.trigger.enabled', true);
	for (const id of ['test.trigger.action', 'test.trigger.command']) editor.trigger('test', id, payload);
	assert.deepEqual(calls, [{ editor, args: payload }, { editor, args: { value: 42, source: 'test' } }]);
	assert.equal(dom.window.document.activeElement, other.controller.element);
	assert.deepEqual(payload, { value: 42 });
	editor.setModel(null);
	editor.trigger('test', 'test.trigger.command', payload);
	assert.equal(calls.length, 2);
	dom.window.close();
});

test('trigger reports synchronous command errors and rejected action promises', async () => {
	const { EditorAction, EditorCommand, registerEditorAction, registerEditorCommand } = await import('../../../browser/editorExtensions.js');
	const commandError = new Error('Command failed');
	const actionError = new Error('Action failed');
	registerEditorCommand(new class extends EditorCommand {
		constructor() { super({ id: 'test.trigger.failure.command', precondition: undefined }); }
		public runEditorCommand(): void { throw commandError; }
	}());
	registerEditorAction(class extends EditorAction {
		constructor() { super({ id: 'test.trigger.failure.action', label: 'Test failure', alias: 'Test failure', precondition: undefined }); }
		public async run(): Promise<void> { throw actionError; }
	});
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('alpha');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		contributions: []
	});
	const previous = errorHandler.getUnexpectedErrorHandler();
	const errors: unknown[] = [];
	setUnexpectedErrorHandler(error => errors.push(error));
	try {
		editor.trigger('test', 'test.trigger.failure.command', {});
		editor.trigger('test', 'test.trigger.failure.action', {});
		await delay(dom.window, 0);
		assert.deepEqual(errors, [commandError, actionError]);
	} finally {
		setUnexpectedErrorHandler(previous);
		dom.window.close();
	}
});

test('formatting context keys follow registration, language changes, and model replacement', async () => {
	await import('../../../contrib/format/browser/formatActions.js');
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('alpha', { languageId: 'plaintext' });
	using next = new TextModel('beta', { languageId: 'typescript' });
	using services = new InstantiationService();
	using rootContextKeys = new ContextKeyService();
	services.registerInstance(IContextKeyService, rootContextKeys);
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		instantiationService: services,
	});
	const action = editor.getAction('editor.action.formatDocument')!;
	const features = editor.invokeWithinContext(accessor => accessor.get(ILanguageFeaturesService));
	const read = () => editor.invokeWithinContext(accessor => {
		const context = accessor.get(IContextKeyService);
		return [context.getValue('editorHasDocumentFormattingProvider'), context.getValue('editorHasDocumentSelectionFormattingProvider'), action.isSupported()];
	});
	assert.deepEqual(read(), [false, false, false]);
	using registration = features.documentRangeFormattingEditProvider.register('typescript', { provideDocumentRangeFormattingEdits: () => [] });
	assert.deepEqual(read(), [false, false, false]);
	model.setLanguage('typescript');
	assert.deepEqual(read(), [true, true, true]);
	model.setLanguage('plaintext');
	assert.deepEqual(read(), [false, false, false]);
	editor.setModel(next);
	assert.deepEqual(read(), [true, true, true]);
	editor.updateOptions({ readOnly: true });
	assert.deepEqual(read(), [true, true, false]);
	editor.updateOptions({ readOnly: false });
	registration.dispose();
	assert.deepEqual(read(), [false, false, false]);
	dom.window.close();
});

test('selection formatting merges expanded edits repeatedly before one undoable commit', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('alpha\nbeta\ngamma');
	using editor = createTestCodeEditor({
		container: requiredElement(dom.window.document, 'main'),
		model,
		contributions: [],
	});
	const { formatEditor, FormattingKind, FormattingConflicts } = await import('../../../contrib/format/browser/format.js');
	using selector = FormattingConflicts.setFormatterSelector(async providers => providers[0]);
	const features = editor.invokeWithinContext(accessor => accessor.get(ILanguageFeaturesService));
	const queried: string[] = [];
	using provider = features.documentRangeFormattingEditProvider.register('*', {
		provideDocumentRangeFormattingEdits(receivedModel, range) {
			assert.equal(receivedModel.getValue(), 'alpha\nbeta\ngamma');
			queried.push(range.toString());
			return [{ range: receivedModel.getFullModelRange(), text: range.endLineNumber === 3 ? 'ALPHA\nBETA\nGAMMA' : 'discard me' }];
		},
	});
	using worker = new VersionedEditorWorkerClient(model, () => new EditorWorker());
	editor.setSelections([new Selection(1, 1, 1, 6), new Selection(2, 1, 2, 5), new Selection(3, 1, 3, 6)]);
	assert.equal(await formatEditor(editor, features, worker, FormattingKind.Selection), true);
	assert.equal(model.getValue(), 'ALPHA\nBETA\nGAMMA');
	assert.deepEqual(queried, ['[1,1 -> 1,6]', '[2,1 -> 2,5]', '[1,1 -> 2,5]', '[3,1 -> 3,6]', '[1,1 -> 3,6]']);
	model.undo();
	assert.equal(model.getValue(), 'alpha\nbeta\ngamma');
	dom.window.close();
});

test('format actions share the model worker and release the save hook on detach', async () => {
	await import('../../../contrib/format/browser/formatActions.js');
	const { FormattingConflicts, FormattingMode } = await import('../../../contrib/format/browser/format.js');
	const { IVersionedEditorWorkerClient } = await import('../../../browser/services/editorWorkerService.js');
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('alpha');
	model.updateOptions({ tabSize: 2, indentSize: 2, insertSpaces: false });
	let saveHook: (() => void | Promise<void>) | undefined;
	let worker: InstanceType<typeof VersionedEditorWorkerClient> | undefined;
	let mode: number | undefined;
	using selector = FormattingConflicts.setFormatterSelector(async (providers, _model, selectedMode) => {
		mode = selectedMode;
		return providers[0];
	});
	using services = new InstantiationService();
	const cues: string[] = [];
	services.registerInstance(IAccessibilitySignalService, { _serviceBrand: undefined, playSignal: async signal => { cues.push(signal.settingsKey); }, playSignalLoop: () => { throw new Error('Unexpected loop'); } });
	using editor = createTestCodeEditor({
		instantiationService: services,
		container: requiredElement(dom.window.document, 'main'), model,
		formatOnSave: true,
		onLanguageError: error => { throw error; },
		editorWorkerFactory: model => worker = new VersionedEditorWorkerClient(model, () => new EditorWorker()),
		registerBeforeSave: hook => {
			saveHook = hook;
			return toDisposable(() => { saveHook = undefined; });
		},
	});
	const features = editor.invokeWithinContext(accessor => accessor.get(ILanguageFeaturesService));
	using registration = features.documentFormattingEditProvider.register('*', {
		provideDocumentFormattingEdits(model, options) {
			assert.deepEqual(options, { tabSize: 2, insertSpaces: false });
			return [{ range: model.getFullModelRange(), text: 'ALPHA' }];
		},
	});
	assert.equal(editor.invokeWithinContext(accessor => accessor.get(IVersionedEditorWorkerClient)), worker);
	assert.equal(editor.getContribution('editor.contrib.format'), null);
	assert.ok(saveHook);
	await saveHook();
	assert.equal(model.getValue(), 'ALPHA');
	assert.equal(mode, FormattingMode.Silent);
	assert.deepEqual(cues, []);
	model.undo();
	await editor.getAction('editor.action.formatDocument')!.run();
	assert.equal(model.getValue(), 'ALPHA');
	assert.deepEqual(cues, ['accessibility.signals.format']);
	editor.setModel(null);
	assert.equal(saveHook, undefined);
	assert.equal(worker?.isDisposed, true);
	const { EditorExtensionsRegistry } = await import('../../../browser/editorExtensions.js');
	for (const id of ['editor.action.formatDocument', 'editor.action.formatSelection']) {
		const action = [...EditorExtensionsRegistry.getEditorActions()].find(action => action.id === id)!;
		await action.run({
			get: () => { throw new Error('Detached model service was requested'); },
			getOptional: () => { throw new Error('Detached model service was requested'); },
		}, editor, {});
	}
	dom.window.close();
});

const codeFeatures = registerTestCodeEditorFeatures();
after(() => codeFeatures.dispose());


test('format on type uses trigger characters, supports multiple cursors and undoes with typing', async () => {
	await import('../../../contrib/format/browser/formatActions.js');
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using cleanup = toDisposable(() => dom.window.close());
	using model = new TextModel('alpha\nbeta');
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, formatOnType: true });
	const features = editor.invokeWithinContext(accessor => accessor.get(ILanguageFeaturesService));
	let calls = 0;
	using provider = features.onTypeFormattingEditProvider.register('*', {
		autoFormatTriggerCharacters: [';'],
		provideOnTypeFormattingEdits(model, position) {
			calls++;
			return [{ range: new Range(position.lineNumber, 1, position.lineNumber, model.getLineMaxColumn(position.lineNumber)), text: model.getLineContent(position.lineNumber).toUpperCase() }];
		},
	});
	editor.setSelections([new Selection(1, 6, 1, 6), new Selection(2, 5, 2, 5)]);
	editor.trigger('keyboard', 'type', { text: ';' });
	await new Promise<void>(resolve => {
		const listener = model.onDidChangeContent(() => { if (model.getValue() === 'ALPHA;\nBETA;') { listener.dispose(); resolve(); } });
		if (model.getValue() === 'ALPHA;\nBETA;') { listener.dispose(); resolve(); }
	});
	assert.equal(calls, 2);
	model.undo();
	assert.equal(model.getValue(), 'alpha\nbeta');
	editor.updateOptions({ formatOnType: false });
	editor.trigger('keyboard', 'type', { text: ';' });
	await Promise.resolve();
	assert.equal(calls, 2);
});

test('format on type cancels stale edits after language change and readonly changes', async () => {
	await import('../../../contrib/format/browser/formatActions.js');
	const { formatEditorOnType } = await import('../../../contrib/format/browser/format.js');
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using cleanup = toDisposable(() => dom.window.close());
	using model = new TextModel('alpha;');
	using editor = createTestCodeEditor({ container: requiredElement(dom.window.document, 'main'), model, formatOnType: true });
	const features = editor.invokeWithinContext(accessor => accessor.get(ILanguageFeaturesService));
	using worker = new VersionedEditorWorkerClient(model, () => new EditorWorker());
	for (const change of [() => model.setLanguage('changed'), () => editor.updateOptions({ readOnly: true })]) {
		let finish!: (edits: { range: Range; text: string; }[]) => void;
		using provider = features.onTypeFormattingEditProvider.register('*', { autoFormatTriggerCharacters: [';'], provideOnTypeFormattingEdits: () => new Promise(resolve => { finish = resolve; }) });
		const pending = formatEditorOnType(editor, features, worker, ';');
		change();
		finish([{ range: model.getFullModelRange(), text: 'late' }]);
		assert.equal(await pending, false);
		assert.equal(model.getValue(), 'alpha;');
	}
});
