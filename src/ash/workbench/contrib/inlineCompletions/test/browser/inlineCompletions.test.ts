import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { after, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { registerTestCodeEditorFeatures } from '../../../../../../../test/fixtures/codeEditorFeatures.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IRenameSymbolTrackerService } from '../../../../../editor/browser/services/renameSymbolTrackerService.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { ProviderId } from '../../../../../editor/common/languages.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { Extensions, type IJSONContributionRegistry } from '../../../../../platform/jsonschemas/common/jsonContributionRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import type { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ILanguageStatusService } from '../../../../services/languageStatus/common/languageStatusService.js';
import { InlineCompletionLanguageStatusBarContribution } from '../../browser/inlineCompletionLanguageStatusBarContribution.js';
import { InlineCompletionSchemaContribution } from '../../browser/inlineCompletions.contribution.js';
import '../../browser/renameSymbolTrackerService.js';
import { createTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { providerIdSchemaUri, TriggerInlineSuggestionAction } from '../../../../../editor/contrib/inlineCompletions/browser/controller/commands.js';
import { InlineCompletionsController } from '../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';

const features = registerTestCodeEditorFeatures();
after(() => features.dispose());

test('inline provider schema follows registrations and removes duplicate extension selectors', () => {
	using languages = new LanguageFeaturesService();
	const registry = Registry.as<IJSONContributionRegistry>(Extensions.JSONContribution);
	const ids = () => registry.getSchemaContributions().schemas[providerIdSchemaUri]?.enum;
	using schema = new InlineCompletionSchemaContribution(languages);
	assert.deepEqual(ids(), []);
	const register = (id: string) => languages.inlineCompletionsProvider.register('*', {
		providerId: new ProviderId('test.ext', '1', id),
		provideInlineCompletions: () => ({ items: [] }),
	});
	using first = register('a');
	using second = register('b');
	assert.deepEqual(new Set(ids()), new Set(['test.ext:a', 'test.ext:b', 'test.ext:*']));
	assert.equal(ids()?.length, 3);
	first.dispose();
	assert.deepEqual(ids(), ['test.ext:b', 'test.ext:*']);
	schema.dispose();
	assert.equal(ids(), undefined);
});

test('inline suggestions target a provider and follow active editor and AI visibility', async () => {
	const dom = new JSDOM('<main></main>');
	using cleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('abc');
	using languages = new LanguageFeaturesService();
	using editor = createTestCodeEditor({ container: dom.window.document.querySelector('main')!, model, languageFeaturesService: languages });
	editor.layout({ width: 320, height: 100 });
	const statuses = editor.invokeWithinContext(accessor => accessor.get(ILanguageStatusService));
	using changed = new Emitter<void>();
	const sentiment = { hidden: false };
	using activeChanged = new Emitter<void>();
	let active = true;
	const editors = { activeEditorPane: { getControl: () => active ? editor : undefined }, onDidActiveEditorChange: activeChanged.event } as unknown as IEditorService;
	using contribution = new InlineCompletionLanguageStatusBarContribution(statuses, editors, {
		_serviceBrand: undefined, sentiment, onDidChangeSentiment: changed.event,
	});
	const status = () => statuses.getLanguageStatus(model).find(item => item.id === 'inlineSuggestions');
	assert.ok(status());
	const calls: string[] = [];
	const register = (id: string) => languages.inlineCompletionsProvider.register('*', {
		providerId: new ProviderId(id, '1', 'test'),
		provideInlineCompletions: () => { calls.push(id); return { items: [{ insertText: 'value' }] }; },
	});
	using first = register('first');
	using second = register('second');
	const action = new TriggerInlineSuggestionAction();
	const pending = editor.invokeWithinContext(accessor => action.run(accessor, editor, { providerId: 'first:*' }));
	const controller = InlineCompletionsController.get(editor)!;
	assert.equal(controller.status.get(), 'loading');
	await pending;
	assert.deepEqual(calls, ['first']);
	assert.equal(controller.status.get(), 'ghostText');
	await new Promise(resolve => setTimeout(resolve, 350));
	assert.equal(status()?.busy, false);
	const label = status()?.label;
	assert.equal(typeof label === 'object' && label.shortValue, '$(lightbulb)');
	active = false;
	activeChanged.fire();
	assert.equal(status(), undefined);
	active = true;
	activeChanged.fire();
	assert.ok(status());
	sentiment.hidden = true;
	changed.fire();
	assert.equal(status(), undefined);
	controller.hide();
	assert.equal(controller.status.get(), 'noSuggestion');
});

test('rename tracker follows typing and resets on programmatic edits', () => {
	const dom = new JSDOM('<main></main>');
	using cleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using model = new TextModel('abc');
	using editor = createTestCodeEditor({ container: dom.window.document.querySelector('main')!, model });
	editor.layout({ width: 320, height: 100 });
	const trackedWord = editor.invokeWithinContext(accessor => accessor.get(IRenameSymbolTrackerService).trackedWord);
	assert.equal(trackedWord.get(), undefined);
	editor.focus();
	editor.setPosition(new Position(1, 4));
	assert.equal(editor.hasWidgetFocus(), true);
	editor.trigger('keyboard', 'type', { text: 'd' });
	assert.equal(model.getText(), 'abcd');
	assert.equal(trackedWord.get()?.originalWord, 'abc');
	assert.equal(trackedWord.get()?.currentWord, 'abcd');
	model.reset('other');
	assert.equal(trackedWord.get(), undefined);
});
