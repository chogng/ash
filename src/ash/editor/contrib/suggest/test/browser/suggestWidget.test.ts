import { registerTestCodeEditorFeatures } from '../../../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import '../../../../test/browser/testEditorDom.js';
import { browserEnvironment } from '../../../../test/browser/testEditorDom.js';
import { h } from '../../../../../base/browser/dom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { LanguageCompletionDetailsStatus, SuggestModel, type LanguageCompletionSessionOptions } from '../../browser/suggestModel.js';
import { LanguageResultAcceptance } from '../../../../common/model/languageResultStore.js';
import { CompletionItemInsertTextRule, CompletionItemKind, type LanguageCompletionItem } from '../../../../common/languages.js';
import { createLanguageCompletionStore, LanguageCompletionService } from '../../browser/suggest.js';
import { LanguageCompletionProviderRegistry } from '../../../../common/languageFeatureRegistry.js';
import { Selection } from '../../../../common/core/selection.js';
import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { LanguageService } from '../../../../common/services/languageService.js';
import { EditorContributionInstantiation } from '../../../../browser/editorExtensions.js';
import { SnippetController2 } from '../../../snippet/browser/snippetController2.js';
import { SuggestController } from '../../browser/suggestController.js';

const { EditorTextDirection, View } = await import('../../../../browser/view.js');
const { createTestCodeEditor } = await import('../../../../test/browser/testCodeEditor.js');
const { ViewController } = await import('../../../../browser/view/viewController.js');

test('Completion widget projects named options, focus and ARIA into the content widget layer', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement<HTMLElement>(dom.window.document, 'main');
	using model = new TextModel('con');
	using registry = new LanguageCompletionProviderRegistry();
	using service = new LanguageCompletionService(model, registry);
	using editor = createTestCodeEditor({
		container,
		model,
		glyphMargin: false,
		textDirection: EditorTextDirection.LeftToRight,
		lineHeight: 20,
		contributions: [],
	});
	const viewport = editor.view;
	editor.setPosition(new Position((0) + 1, (3) + 1));
	using session = new SuggestModel(service.results, editor);
	using languages = new LanguageService();
	viewport.layout({ width: 300, height: 40 });
	const input = viewport.controller;
	using suggest = new SuggestController(editor, input, service, session, {}, languages);
	viewport.focus();
	accept(service.results, model, 1, [
		completion('constant', 'const', CompletionItemKind.Keyword, 'declaration'),
		completion('console', 'console', CompletionItemKind.Variable, 'global', true),
	]);
	const widget = suggest.widget;
	const options = [...widget.element.querySelectorAll<HTMLElement>('.stanza-editor-completion-option')];

	assert.equal(widget.visible, true);
	assert.equal(widget.element.hidden, false);
	assert.equal(widget.element.parentElement?.className, 'stanza-editor-overflowing-content-widgets');
	assert.equal(input.element.getAttribute('aria-autocomplete'), 'list');
	assert.equal(input.element.getAttribute('aria-haspopup'), 'true');
	assert.equal(input.element.getAttribute('aria-controls'), widget.element.querySelector('[role="listbox"]')?.id);
	assert.equal(input.element.getAttribute('aria-activedescendant'), options[1]!.id);
	assert.deepEqual(options.map(option => ({
		selected: option.getAttribute('aria-selected'),
		focused: option.classList.contains('focused'),
		text: option.textContent,
	})), [{
		selected: 'false',
		focused: false,
		text: 'Keywordconstdeclaration',
	}, {
		selected: 'true',
		focused: true,
		text: 'Variableconsoleglobal',
	}]);
	dom.window.close();
});

test('Completion highlights translate code points into contiguous UTF-16 ranges', () => {
	using fixture = createFixture('con');
	accept(fixture.store, fixture.model, 1, [{
		...completion('file', '😀console', CompletionItemKind.File, 'a😀bc'),
		labelMatchIndices: [1, 2, 3, 7], detailMatchIndices: [1, 2],
	}]);
	const matches = fixture.suggest.widget.element.querySelectorAll('.ash-icon-label-highlight');
	assert.deepEqual([...matches].map(node => node.textContent), ['con', 'e', '😀b']);
});

test('A registered completion icon replaces the kind label and an unknown icon keeps it', () => {
	using fixture = createFixture('con');
	accept(fixture.store, fixture.model, 1, [
		{ ...completion('config', 'config', CompletionItemKind.Function), iconId: 'gear' },
		{ ...completion('connect', 'connect', CompletionItemKind.Function), iconId: 'missing-test-icon' },
	]);
	const options = fixture.suggest.widget.element.querySelectorAll('.stanza-editor-completion-option');
	assert.equal(options[0]!.querySelector('.ash-icon-gear')?.getAttribute('aria-hidden'), 'true');
	assert.equal(options[0]!.textContent, 'config');
	assert.equal(options[1]!.querySelector('.stanza-editor-completion-kind')?.textContent, 'Function');
});

test('File and folder completions use resource icon classes in the Editor widget', () => {
	using fixture = createFixture('con');
	accept(fixture.store, fixture.model, 1, [
		completion('file', 'README.ts', CompletionItemKind.File),
		completion('folder', 'src', CompletionItemKind.Folder),
	]);
	const options = [...fixture.suggest.widget.element.querySelectorAll<HTMLElement>('.stanza-editor-completion-option')];
	const fileKind = options[0]?.querySelector('.stanza-editor-completion-kind');
	const folderKind = options[1]?.querySelector('.stanza-editor-completion-kind');

	assert.equal(fileKind?.classList.contains('readme.ts-name-file-icon'), true);
	assert.equal(fileKind?.classList.contains('ts-ext-file-icon'), true);
	assert.equal(fileKind?.classList.contains('typescript-lang-file-icon'), true);
	assert.equal(folderKind?.classList.contains('folder-icon'), true);
	assert.equal(folderKind?.classList.contains('src-name-folder-icon'), true);
	assert.equal(options[0]?.getAttribute('role'), 'option');
	assert.equal(options[1]?.getAttribute('role'), 'option');
});

test('Completion keyboard navigation accepts one item before ordinary input routing', () => {
	const fixture = createFixture('con');
	using resources = fixture;
	accept(fixture.store, fixture.model, 1, [
		completion('constant', 'const', CompletionItemKind.Keyword),
		completion('console', 'console', CompletionItemKind.Variable),
	]);
	const down = keyboardEvent(fixture.dom.window, 'ArrowDown');
	fixture.input.element.dispatchEvent(down);
	assert.equal(down.defaultPrevented, true);
	assert.equal(fixture.session.state!.selectedItem!.id, 'console');

	const enter = keyboardEvent(fixture.dom.window, 'Enter');
	fixture.input.element.dispatchEvent(enter);
	assert.equal(enter.defaultPrevented, true);
	assert.equal(fixture.model.getText(), 'console');
	assert.equal(Position.compare(fixture.editor.getPosition()!, new Position((0) + 1, (7) + 1)), 0);
	assert.equal(fixture.suggest.widget.visible, false);
	assert.equal(fixture.input.element.getAttribute('aria-autocomplete'), 'both');
	assert.equal(fixture.dom.window.document.activeElement, fixture.input.element);

	fixture.model.undo();
	assert.equal(fixture.model.getText(), 'con');
});

test('Typing a declared completion commit character accepts it atomically before normal input', () => {
	const fixture = createFixture('con');
	using resources = fixture;
	accept(fixture.store, fixture.model, 1, [{
		...completion('console', 'console', CompletionItemKind.Variable),
		commitCharacters: ['.'],
	}]);

	const commit = beforeInput(fixture.dom.window, '.');
	fixture.input.element.dispatchEvent(commit);

	assert.equal(commit.defaultPrevented, true);
	assert.equal(fixture.model.getText(), 'console.');
	assert.equal(Position.compare(fixture.editor.getPosition()!, new Position((0) + 1, (8) + 1)), 0);
	assert.equal(fixture.suggest.widget.visible, false);
	fixture.model.undo();
	assert.equal(fixture.model.getText(), 'con');
});

test('Completion only accepts Tab when the editor uses it for editing', () => {
	using fixture = createFixture('con');
	accept(fixture.store, fixture.model, 1, [completion('console', 'console', CompletionItemKind.Variable)]);

	fixture.editor.updateOptions({ tabFocusMode: true });
	const navigate = keyboardEvent(fixture.dom.window, 'Tab');
	fixture.input.element.dispatchEvent(navigate);
	assert.equal(navigate.defaultPrevented, false);
	assert.equal(fixture.model.getText(), 'con');
	assert.equal(fixture.suggest.widget.visible, true);

	fixture.editor.updateOptions({ tabFocusMode: false });
	const complete = keyboardEvent(fixture.dom.window, 'Tab');
	fixture.input.element.dispatchEvent(complete);
	assert.equal(complete.defaultPrevented, true);
	assert.equal(fixture.model.getText(), 'console');
});

test('Explicit Tab completion accepts a focused item and leaves the next Tab for focus traversal', () => {
	using fixture = createFixture('con');
	fixture.editor.updateOptions({ tabFocusMode: true, tabCompletion: 'on' });
	accept(fixture.store, fixture.model, 1, [completion('console', 'console', CompletionItemKind.Variable)]);
	const complete = keyboardEvent(fixture.dom.window, 'Tab');
	fixture.input.element.dispatchEvent(complete);
	assert.equal(complete.defaultPrevented, true);
	assert.equal(fixture.model.getText(), 'console');

	const navigate = keyboardEvent(fixture.dom.window, 'Tab');
	fixture.input.element.dispatchEvent(navigate);
	assert.equal(navigate.defaultPrevented, false);
});

test('Completion snippets route Tab, Shift+Tab, and Escape through Stanza placeholder navigation', () => {
	const fixture = createFixture('fn');
	using resources = fixture;
	fixture.editor.setSelections([Selection.fromPositions(new Position((0) + 1, (2) + 1))]);
	assert.equal(fixture.store.accept({
		requestId: 1,
		textModel: fixture.model,
		modelVersion: fixture.model.version,
		value: {
			position: new Position((0) + 1, (2) + 1),
			suggestions: [{
				...completion('function', 'function', CompletionItemKind.Function),
				range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (2) + 1)),
				insertText: 'function ${1:name}(${2:value}) { $0 }',
				insertTextRules: CompletionItemInsertTextRule.InsertAsSnippet,
			}],
			incomplete: false,
		},
	}), LanguageResultAcceptance.Applied);
	fixture.input.element.dispatchEvent(keyboardEvent(fixture.dom.window, 'Enter'));
	assert.equal(fixture.model.getText(), 'function name(value) {  }');

	const next = keyboardEvent(fixture.dom.window, 'Tab');
	fixture.input.element.dispatchEvent(next);
	assert.equal(next.defaultPrevented, true);
	const secondPlaceholder = Selection.fromPositions(new Position((0) + 1, (14) + 1), new Position((0) + 1, (19) + 1));
	assert.deepEqual(fixture.editor.getSelection(), secondPlaceholder);

	fixture.editor.updateOptions({ tabFocusMode: true });
	for (const shiftKey of [false, true]) {
		const navigate = keyboardEvent(fixture.dom.window, 'Tab', shiftKey);
		fixture.input.element.dispatchEvent(navigate);
		assert.equal(navigate.defaultPrevented, false);
		assert.deepEqual(fixture.editor.getSelection(), secondPlaceholder);
	}
	fixture.editor.updateOptions({ tabFocusMode: false });

	const previous = keyboardEvent(fixture.dom.window, 'Tab', true);
	fixture.input.element.dispatchEvent(previous);
	assert.equal(previous.defaultPrevented, true);
	assert.deepEqual(fixture.editor.getSelection()!, Selection.fromPositions(new Position((0) + 1, (9) + 1), new Position((0) + 1, (13) + 1)));
	const escape = keyboardEvent(fixture.dom.window, 'Escape');
	fixture.input.element.dispatchEvent(escape);
	assert.equal(escape.defaultPrevented, true);
	const ordinaryTab = keyboardEvent(fixture.dom.window, 'Tab');
	fixture.input.element.dispatchEvent(ordinaryTab);
	assert.equal(ordinaryTab.defaultPrevented, false);
	assert.equal(fixture.model.getText(), 'function name(value) {  }');
});

test('Completion snippets cycle choice tabstops through Alt+Arrow', () => {
	const fixture = createFixture('con');
	using resources = fixture;
	accept(fixture.store, fixture.model, 1, [{
		...completion('choice', 'choice', CompletionItemKind.Value),
		insertText: '${1|one,two|}=$1',
		insertTextRules: CompletionItemInsertTextRule.InsertAsSnippet,
	}]);

	fixture.input.element.dispatchEvent(keyboardEvent(fixture.dom.window, 'Enter'));
	assert.equal(fixture.model.getText(), 'one=one');
	const next = keyboardEvent(fixture.dom.window, 'ArrowDown', false, { altKey: true });
	fixture.input.element.dispatchEvent(next);
	assert.equal(next.defaultPrevented, true);
	assert.equal(fixture.model.getText(), 'two=two');
	const previous = keyboardEvent(fixture.dom.window, 'ArrowUp', false, { altKey: true });
	fixture.input.element.dispatchEvent(previous);
	assert.equal(previous.defaultPrevented, true);
	assert.equal(fixture.model.getText(), 'one=one');
});

test('Escape cancels locally while clicking accepts the selected option', () => {
	const fixture = createFixture('con');
	using resources = fixture;
	accept(fixture.store, fixture.model, 1, [
		completion('constant', 'const', CompletionItemKind.Keyword),
	]);
	const escape = keyboardEvent(fixture.dom.window, 'Escape');
	fixture.input.element.dispatchEvent(escape);
	assert.equal(escape.defaultPrevented, true);
	assert.equal(fixture.suggest.widget.visible, false);
	assert.equal(fixture.store.result, undefined);

	accept(fixture.store, fixture.model, 2, [
		completion('constant', 'const', CompletionItemKind.Keyword),
		completion('continue', 'continue', CompletionItemKind.Keyword),
	]);
	const option = requiredElement<HTMLElement>(
		fixture.suggest.widget.element,
		'[data-completion-index="1"]',
	);
	const label = requiredElement(option, '.stanza-editor-completion-label');
	label.dispatchEvent(mouseEvent(fixture.dom.window, 'mousedown'));
	label.dispatchEvent(mouseEvent(fixture.dom.window, 'click'));
	assert.equal(fixture.model.getText(), 'continue');
	assert.equal(fixture.suggest.widget.visible, false);
});

test('Completion widget validates ownership and clears its active descendant on disposal', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement<HTMLElement>(dom.window.document, 'main');
	using model = new TextModel('con');
	using otherModel = new TextModel('other');
	using otherEditor = editorAt(otherModel, new Position((0) + 1, (5) + 1));
	using registry = new LanguageCompletionProviderRegistry();
	using otherRegistry = new LanguageCompletionProviderRegistry();
	using service = new LanguageCompletionService(model, registry);
	using otherService = new LanguageCompletionService(otherModel, otherRegistry);
	using otherSession = new SuggestModel(otherService.results, otherEditor);
	using editor = createTestCodeEditor({
		container,
		model,
		lineHeight: 20,
		contributions: [],
	});
	const viewport = editor.view;
	editor.setPosition(new Position((0) + 1, (3) + 1));
	using session = new SuggestModel(service.results, editor);
	using languages = new LanguageService();
	const input = viewport.controller;
	assert.throws(() => new SuggestController(editor, input, service, otherSession, {}, languages), /must share one text model/);
	using suggest = new SuggestController(editor, input, service, session, {}, languages);
	assert.equal(input.element.getAttribute('aria-autocomplete'), 'both');
	suggest.dispose();
	assert.equal(input.element.getAttribute('aria-autocomplete'), 'both');
	assert.equal(input.element.getAttribute('aria-controls'), null);

	accept(service.results, model, 1, [
		completion('constant', 'const', CompletionItemKind.Keyword),
	]);
	assert.notEqual(session.state, undefined);
	dom.window.close();
});

test('Disposing the common session immediately hides a surviving widget', () => {
	const fixture = createFixture('con');
	using resources = fixture;
	accept(fixture.store, fixture.model, 1, [
		completion('constant', 'const', CompletionItemKind.Keyword),
	]);
	assert.equal(fixture.suggest.widget.visible, true);

	fixture.session.dispose();

	assert.equal(fixture.suggest.widget.visible, false);
	assert.equal(fixture.input.element.getAttribute('aria-autocomplete'), 'both');
	fixture.model.setValue('con\nnext');
	fixture.editor.setPosition(new Position(1, 2));
	const down = keyboardEvent(fixture.dom.window, 'ArrowDown');
	fixture.input.element.dispatchEvent(down);
	assert.equal(down.defaultPrevented, true);
	assert.deepEqual(fixture.editor.getPosition(), new Position(2, 2));
});

test('Completion widget projects resolved details only for the focused option', async () => {
	const requests: string[] = [];
	const fixture = createFixture('con', {
		resolver: {
			resolveCompletionItem: async request => {
				requests.push(request.itemId);
				return {
					detail: 'resolved detail',
					documentation: 'Resolved documentation',
				};
			},
		},
	});
	using resources = fixture;
	accept(fixture.store, fixture.model, 1, [
		{ ...completion('console', 'console', CompletionItemKind.Variable), hasDeferredDetails: true },
		{ ...completion('constant', 'const', CompletionItemKind.Keyword), hasDeferredDetails: true },
	]);
	await new Promise<void>(resolve => setImmediate(resolve));
	await new Promise<void>(resolve => setImmediate(resolve));
	const selected = requiredElement<HTMLElement>(
		fixture.suggest.widget.element,
		'[data-completion-index="0"]',
	);

	assert.deepEqual(requests, ['console']);
	assert.equal(fixture.session.state!.detailsStatus, LanguageCompletionDetailsStatus.Complete);
	assert.equal(selected.querySelector('.stanza-editor-completion-detail')!.textContent, 'resolved detail');
	assert.equal(selected.querySelector('.stanza-editor-completion-documentation')!.textContent, 'Resolved documentation');
	assert.equal(selected.classList.contains('resolving'), false);
	assert.equal(selected.getAttribute('aria-busy'), null);
});

interface CompletionFixture extends Disposable {
	readonly dom: JSDOM;
	readonly model: TextModel;
	readonly editor: ReturnType<typeof createTestCodeEditor>;
	readonly store: ReturnType<typeof createLanguageCompletionStore>;
	readonly session: SuggestModel;
	readonly viewport: InstanceType<typeof View>;
	readonly input: InstanceType<typeof ViewController>;
	readonly suggest: SuggestController;
}

function createFixture(text: string, sessionOptions: LanguageCompletionSessionOptions = {}): CompletionFixture {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const model = new TextModel(text);
	const registry = new LanguageCompletionProviderRegistry();
	const service = new LanguageCompletionService(model, registry);
	const editor = createTestCodeEditor({
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		model,
		lineHeight: 20,
		contributions: [{ id: SnippetController2.ID, ctor: SnippetController2, instantiation: EditorContributionInstantiation.Eager }],
	});
	const viewport = editor.view;
	editor.setPosition(new Position((0) + 1, (text.length) + 1));
	const session = new SuggestModel(service.results, editor, sessionOptions);
	const languages = new LanguageService();
	const languageRegistration = languages.registerLanguage({ id: 'typescript', extensions: ['.ts'] });
	viewport.layout({ width: 300, height: 40 });
	const input = viewport.controller;
	const suggest = new SuggestController(editor, input, service, session, {}, languages);
	viewport.focus();
	return {
		dom,
		model,
		editor,
		store: service.results,
		session,
		viewport,
		input,
		suggest,
		[Symbol.dispose](): void {
			suggest.dispose();
			editor.dispose();
			session.dispose();
			languageRegistration.dispose();
			languages.dispose();
			service.dispose();
			model.dispose();
			registry.dispose();
			dom.window.close();
		},
	};
}

function accept(
	store: ReturnType<typeof createLanguageCompletionStore>,
	model: TextModel,
	requestId: number,
	items: readonly LanguageCompletionItem[],
): void {
	assert.equal(store.accept({
		requestId,
		textModel: model,
		modelVersion: model.version,
		value: {
			position: new Position((0) + 1, (3) + 1),
			suggestions: items,
			incomplete: false,
		},
	}), LanguageResultAcceptance.Applied);
}

function completion(id: string, label: string, kind: CompletionItemKind, detail?: string, preselect = false): LanguageCompletionItem {
	return {
		providerId: 'test',
		id,
		label,
		kind,
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (3) + 1)),
		insertText: label,
		...(detail === undefined ? {} : { detail }),
		...(preselect ? { preselect } : {}),
	};
}

function editorAt(model: TextModel, position: Position): ReturnType<typeof createTestCodeEditor> {
	const editor = createTestCodeEditor({ container: h(document, 'div'), model, contributions: [] });
	editor.setPosition(position);
	return editor;
}

function keyboardEvent(targetWindow: typeof browserEnvironment.window, key: string, shiftKey = false, options: KeyboardEventInit = {}): KeyboardEvent {
	return new targetWindow.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		...options,
		key,
		shiftKey,
	}) as unknown as KeyboardEvent;
}

function mouseEvent(targetWindow: typeof browserEnvironment.window, type: string): MouseEvent {
	return new targetWindow.MouseEvent(type, {
		bubbles: true,
		cancelable: true,
		button: 0,
	}) as unknown as MouseEvent;
}

function beforeInput(targetWindow: typeof browserEnvironment.window, data: string): InputEvent {
	return new targetWindow.InputEvent('beforeinput', {
		bubbles: true,
		cancelable: true,
		data,
		inputType: 'insertText',
	}) as unknown as InputEvent;
}

function requiredElement<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
	const element = root.querySelector<T>(selector);
	assert.ok(element);
	return element;
}

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());
