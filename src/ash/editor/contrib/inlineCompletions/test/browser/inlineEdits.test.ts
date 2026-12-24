import '../../../../test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { after, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { registerTestCodeEditorFeatures } from '../../../../../../../test/fixtures/codeEditorFeatures.js';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ICodeEditorService } from '../../../../browser/services/codeEditorService.js';
import { InlineCompletionEndOfLifeReasonKind as End, InlineCompletionTriggerKind, PartialAcceptTriggerKind, type LifetimeSummary } from '../../../../common/languages.js';
import { Position } from '../../../../common/core/position.js';
import { Selection } from '../../../../common/core/selection.js';
import { Range } from '../../../../common/core/range.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { LanguageFeaturesService } from '../../../../common/services/languageFeaturesService.js';
import { createTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { InlineCompletionsController } from '../../browser/controller/inlineCompletionsController.js';

const features = registerTestCodeEditorFeatures();
after(() => features.dispose());

function createEditor(store: DisposableStore, text: string) {
	const dom = new JSDOM('<main></main>');
	store.add(toDisposable(() => dom.window.close()));
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const model = store.add(new TextModel(text));
	const languages = store.add(new LanguageFeaturesService());
	const container = dom.window.document.querySelector('main')!;
	const editor = store.add(createTestCodeEditor({ container, model, languageFeaturesService: languages }));
	editor.layout({ width: 600, height: 140 });
	editor.focus();
	const controller = InlineCompletionsController.get(editor)!;
	const key = (key: string) => dom.window.document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	return { editor, controller, container, model, key, languages, providers: languages.inlineCompletionsProvider };
}

test('ghost text injects only the missing suffix and reserves multiline space without editing', async () => {
	using store = new DisposableStore();
	const { editor, controller, container, model, providers } = createEditor(store, 'foo()');
	editor.setPosition(new Position(1, 4));
	const version = model.getVersionId();
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({
			items: [
				{ range: new Range(1, 1, 1, 4), insertText: 'foobar' },
				{ insertText: 'first\nsecond' },
			]
		})
	}));
	await controller.trigger();
	editor.view.render(true, true);
	assert.equal(model.getLineInjectedText(1)[0]?.options.content, 'bar');
	assert.equal(container.querySelector('.stanza-editor-inline-completion')?.textContent, 'bar');
	controller.cycle(1);
	editor.view.render(true, true);
	assert.equal(container.querySelector('.inline-suggestion-lines')?.textContent, 'second()');
	assert.equal(model.getVersionId(), version);
	controller.hide();
	assert.equal(container.querySelector('.inline-suggestion-lines'), null);
	assert.deepEqual(model.getLineInjectedText(1), []);
});

test('partial word and line acceptance retain the remaining prediction', async () => {
	using store = new DisposableStore();
	const { controller, model, providers } = createEditor(store, '');
	store.add(providers.register('*', { provideInlineCompletions: () => ({ items: [{ insertText: 'alpha beta\ngamma' }] }) }));
	await controller.trigger();
	controller.acceptNext('word');
	assert.equal(model.getText(), 'alpha');
	assert.equal(controller.status.get(), 'ghostText');
	controller.acceptNext('line');
	assert.equal(model.getText(), 'alpha beta\n');
	controller.accept();
	assert.equal(model.getText(), 'alpha beta\ngamma');
});

test('Tab jumps before committing a distant edit and requests only follow-up edits', async () => {
	using store = new DisposableStore();
	const { editor, controller, container, model, providers, key } = createEditor(store, 'start' + '\n'.repeat(24) + 'old');
	const requests: boolean[] = [];
	store.add(providers.register('*', {
		provideInlineCompletions: (_model, _position, context) => {
			requests.push(context.includeInlineCompletions);
			return requests.length === 1
				? { items: [{ isInlineEdit: true, range: new Range(25, 1, 25, 4), insertText: 'new' }] }
				: { items: [{ isInlineEdit: true, range: new Range(1, 1, 1, 6), insertText: 'next' }] };
		}
	}));
	await controller.trigger();
	assert.equal(controller.status.get(), 'inlineEdit');
	assert.ok(container.querySelector('.inline-edit-hint:not([hidden])'));
	key('Tab');
	assert.equal(editor.getPosition()?.lineNumber, 25);
	assert.equal(model.getLineContent(25), 'old');
	key('Tab');
	assert.equal(model.getLineContent(25), 'new');
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(requests, [true, false]);
	assert.equal(controller.status.get(), 'inlineEdit');
	key('Escape');
	assert.equal(controller.status.get(), 'noSuggestion');
	model.undo();
	assert.equal(model.getLineContent(25), 'old');
});

test('inline edits obey showRange, collapsed preview and disabled edits', async () => {
	using store = new DisposableStore();
	const { editor, controller, model, providers, container } = createEditor(store, 'abc\nxyz');
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({
			items: [{
				isInlineEdit: true, range: new Range(1, 1, 2, 4), insertText: 'one\ntwo', showRange: new Range(1, 1, 1, 4),
			}]
		})
	}));
	editor.setPosition(new Position(2, 1));
	await controller.trigger();
	assert.equal(controller.status.get(), 'noSuggestion');
	editor.setPosition(new Position(1, 1));
	await controller.trigger();
	assert.ok(container.querySelector('.inline-edit-panel'));
	controller.toggleShowCollapsed();
	assert.equal(container.querySelector('.inline-edit-panel'), null);
	assert.ok(container.querySelector('.inline-edit-hint:not([hidden])'));
	controller.jump();
	controller.accept();
	assert.equal(model.getText(), 'one\ntwo');
	editor.updateOptions({ inlineSuggest: { edits: { enabled: false } } });
	editor.setPosition(new Position(1, 1));
	await controller.trigger();
	assert.equal(controller.status.get(), 'noSuggestion');
});

test('a cross-file inline edit opens its target and requires a separate acceptance', async () => {
	using store = new DisposableStore();
	const source = createEditor(store, 'source');
	const target = createEditor(store, 'old');
	const service = source.editor.invokeWithinContext(accessor => accessor.get(ICodeEditorService));
	store.add(service.registerCodeEditorOpenHandler(async input => input.resource.toString() === target.model.uri.toString() ? target.editor : null));
	store.add(source.providers.register('*', {
		provideInlineCompletions: () => ({
			items: [{
				uri: target.model.uri, range: new Range(1, 1, 1, 4), insertText: 'new', isInlineEdit: true,
			}]
		})
	}));
	await source.controller.trigger();
	assert.equal(source.controller.status.get(), 'inlineEdit');
	source.controller.jump();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(target.controller.status.get(), 'inlineEdit');
	assert.equal(target.model.getText(), 'old');
	target.controller.accept();
	assert.equal(target.model.getText(), 'new');
	assert.equal(source.model.getText(), 'source');
});

test('the always-visible inline toolbar cycles and accepts without leaving decorations', async () => {
	using store = new DisposableStore();
	const { editor, controller, container, model, providers } = createEditor(store, '');
	editor.updateOptions({ inlineSuggest: { showToolbar: 'always' } });
	store.add(providers.register('*', { provideInlineCompletions: () => ({ items: [{ insertText: 'first' }, { insertText: 'second' }] }) }));
	await controller.trigger();
	const buttons = () => container.querySelectorAll<HTMLButtonElement>('.inline-suggestion-toolbar button');
	assert.equal(buttons().length, 4);
	buttons()[1]!.click();
	assert.equal(model.getLineInjectedText(1)[0]?.options.content, 'second');
	buttons()[2]!.click();
	assert.equal(model.getText(), 'second');
	assert.equal(buttons().length, 0);
	assert.equal(model.getLineInjectedText(1).length, 0);
});

test('multi-cursor ghost text renders and commits at matching positions in one undo step', async () => {
	using store = new DisposableStore();
	const { editor, controller, model, providers } = createEditor(store, 'abc\nabc');
	editor.setSelections([new Selection(1, 4, 1, 4), new Selection(2, 4, 2, 4)]);
	store.add(providers.register('*', { provideInlineCompletions: () => ({ items: [{ insertText: 'def' }] }) }));
	await controller.trigger();
	for (const line of [1, 2]) assert.equal(model.getLineInjectedText(line)[0]?.options.content, 'def');
	controller.accept();
	assert.equal(model.getText(), 'abcdef\nabcdef');
	assert.equal(editor.getSelections()?.length, 2);
	model.undo();
	assert.equal(model.getText(), 'abc\nabc');
});

test('inline snippets show expanded text and select the first placeholder on acceptance', async () => {
	using store = new DisposableStore();
	const { editor, controller, model, providers } = createEditor(store, '');
	store.add(providers.register('*', { provideInlineCompletions: () => ({ items: [{ insertText: { snippet: 'call(${1:value})$0' } }] }) }));
	await controller.trigger();
	assert.equal(model.getLineInjectedText(1)[0]?.options.content, 'call(value)');
	controller.accept();
	assert.equal(model.getText(), 'call(value)');
	assert.equal(model.getValueInRange(editor.getSelection()!), 'value');
});

test('inline edit alternative delegates symbol changes to the language rename provider', async () => {
	using store = new DisposableStore();
	const { controller, model, languages, providers } = createEditor(store, 'old + old');
	const range = new Range(1, 1, 1, 4);
	const events: unknown[] = [];
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({ items: [{ range, insertText: 'next', isInlineEdit: true, supportsRename: true }] }),
		handleEndOfLifetime: (_, __, reason) => events.push(reason),
		disposeInlineCompletions: () => events.push('dispose'),
	}));
	store.add(languages.renameProvider.register('*', {
		provideRenameEdits: (document, position, newName, token) => ({ edits: [...([range, new Range(1, 7, 1, 10)].map(range => ({ range, text: newName! }))).map(textEdit => ({ resource: document.uri, textEdit }))] }),
	}));
	await controller.trigger();
	await controller.acceptAlternativeAction();
	assert.equal(model.getText(), 'next + next');
	assert.deepEqual(events, [{ kind: End.Accepted, alternativeAction: true }, 'dispose']);
	model.undo();
	assert.equal(model.getText(), 'old + old');
});

test('jump-only inline suggestions never replace the source text', async () => {
	using store = new DisposableStore();
	const { editor, controller, model, providers } = createEditor(store, 'one\ntwo');
	store.add(providers.register('*', {
		provideInlineCompletions: (_model, _position, context) => context.includeInlineCompletions
			? ({ items: [{ jumpToPosition: new Position(2, 2), insertText: undefined }] }) : ({ items: [] })
	}));
	await controller.trigger();
	controller.jump();
	assert.equal(model.getText(), 'one\ntwo');
	assert.equal(editor.getPosition()?.column, 2);
	assert.equal(editor.getPosition()?.lineNumber, 2);
});

test('partial inline acceptance tracks additional edits that follow the insertion', async () => {
	using store = new DisposableStore();
	const { controller, model, providers } = createEditor(store, '!');
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({
			items: [{
				insertText: 'hello world', additionalTextEdits: [{ range: new Range(1, 2, 1, 2), text: '?' }],
			}]
		})
	}));
	await controller.trigger();
	controller.acceptNext('word');
	assert.equal(model.getText(), 'hello!');
	controller.accept();
	assert.equal(model.getText(), 'hello world!?');
});

test('an inline edit follows unrelated typing and accepts only the remaining prefix', async () => {
	using store = new DisposableStore();
	const { editor, controller, model, providers } = createEditor(store, 'first\nold');
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({
			items: [
				{ isInlineEdit: true, range: new Range(2, 1, 2, 4), insertText: 'new' },
			]
		})
	}));
	await controller.trigger();
	editor.trigger('keyboard', 'type', { text: 'x' });
	assert.equal(controller.status.get(), 'inlineEdit');
	editor.setPosition(new Position(2, 1));
	editor.trigger('keyboard', 'type', { text: 'n' });
	assert.equal(controller.status.get(), 'inlineEdit');
	controller.accept();
	assert.equal(model.getText(), 'xfirst\nnew');
});

test('inline provider retains the original list through partial acceptance, then ends every item once', async () => {
	using store = new DisposableStore();
	const { controller, providers, model } = createEditor(store, '');
	const list = { items: [{ insertText: 'alpha beta', correlationId: 'a' }, { insertText: 'other' }] };
	const events: unknown[] = [];
	const summaries: LifetimeSummary[] = [];
	let id = '';
	store.add(providers.register('*', {
		provideInlineCompletions: (_model, _position, context) => { id = context.requestUuid; return list; },
		handleItemDidShow: (result, item, text) => events.push(['shown', result === list, item === list.items[0], text]),
		handlePartialAccept: (result, item, length, info) => events.push(['partial', result === list, item === list.items[0], length, info.kind]),
		handleEndOfLifetime: (result, item, reason, summary) => {
			events.push(['end', result === list, item === list.items[0], reason.kind]);
			summaries.push(summary);
		},
		disposeInlineCompletions: (result, reason) => events.push(['dispose', result === list, reason.kind]),
	}));
	await controller.trigger();
	controller.acceptNext('word');
	assert.equal(model.getText(), 'alpha');
	controller.accept();
	controller.hide();
	assert.deepEqual(events, [
		['shown', true, true, 'alpha beta'], ['partial', true, true, 5, PartialAcceptTriggerKind.Word],
		['end', true, true, End.Accepted], ['end', true, false, End.Ignored], ['dispose', true, 'other'],
	]);
	assert.ok(id);
	assert.equal(summaries[0]!.requestUuid, id);
	assert.equal(summaries[0]!.correlationId, 'a');
	assert.equal(summaries[0]!.partiallyAcceptedCharactersSinceOriginal, 5);
	assert.equal(summaries[1]!.shown, false);
});

test('inline cycling reports first display once per candidate and explicit rejection only for the active one', async () => {
	using store = new DisposableStore();
	const { controller, providers, key } = createEditor(store, '');
	const events: unknown[] = [];
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({ items: [{ insertText: 'a' }, { insertText: 'b' }] }),
		handleItemDidShow: (_, item) => events.push(item.insertText),
		handleRejection: (_, item) => events.push(['reject', item.insertText]),
		handleEndOfLifetime: (_, item, reason) => events.push([item.insertText, reason.kind]),
		disposeInlineCompletions: () => events.push('dispose'),
	}));
	await controller.trigger();
	controller.cycle(1);
	controller.cycle(-1);
	key('Escape');
	controller.dispose();
	assert.deepEqual(events, ['a', 'b', ['reject', 'a'], ['a', End.Rejected], ['b', End.Ignored], 'dispose']);
});

test('inline automatic race cancels slower providers and releases a late response without displaying it', async () => {
	using store = new DisposableStore();
	const { controller, providers, model } = createEditor(store, '');
	const late = promiseWithResolvers<{ items: { insertText: string; }[]; }>();
	let token!: CancellationToken;
	const events: unknown[] = [];
	store.add(providers.register('*', {
		provideInlineCompletions: (_model, _position, _context, cancellation) => { token = cancellation; return late.promise; },
		handleItemDidShow: () => events.push('unexpected'),
		handleEndOfLifetime: (_, __, reason) => events.push(reason.kind),
		disposeInlineCompletions: (_, reason) => events.push(reason.kind),
	}));
	store.add(providers.register('*', { provideInlineCompletions: () => ({ items: [{ insertText: 'fast' }] }) }));
	await controller.trigger('automatic');
	assert.equal(token.isCancellationRequested, true);
	late.resolve({ items: [{ insertText: 'late' }] });
	await late.promise;
	assert.deepEqual(events, [End.Ignored, 'lostRace']);
	assert.equal(model.getLineInjectedText(1)[0]?.options.content, 'fast');
});

test('inline request cancellation releases pending providers even if they ignore cancellation', async () => {
	using store = new DisposableStore();
	const { controller, providers } = createEditor(store, '');
	const late = promiseWithResolvers<{ items: { insertText: string; }[]; }>();
	const events: string[] = [];
	store.add(providers.register('*', {
		provideInlineCompletions: (_model, _position, _context, token) => {
			store.add(token.onCancellationRequested(() => events.push('cancel')));
			return late.promise;
		},
		disposeInlineCompletions: (_, reason) => events.push(reason.kind),
	}));
	const pending = controller.trigger();
	controller.hide();
	await pending;
	late.resolve({ items: [{ insertText: 'late' }] });
	await late.promise;
	assert.deepEqual(events, ['cancel', 'tokenCancellation']);
});

test('inline yield groups wait for visible results and excluded groups are skipped', async () => {
	using store = new DisposableStore();
	const { controller, providers } = createEditor(store, '');
	const events: string[] = [];
	let empty = true;
	store.add(providers.register('*', { groupId: 'blocked', provideInlineCompletions: () => { events.push('blocked'); return { items: [] }; } }));
	store.add(providers.register('*', {
		groupId: 'preferred', excludesGroupIds: ['blocked'],
		provideInlineCompletions: () => { events.push('preferred'); return empty ? { items: [] } : { items: [{ insertText: 'first' }] }; },
		disposeInlineCompletions: (_, reason) => events.push(reason.kind),
	}));
	store.add(providers.register('*', { yieldsToGroupIds: ['preferred'], provideInlineCompletions: () => { events.push('fallback'); return { items: [] }; } }));
	await controller.trigger();
	empty = false;
	await controller.trigger();
	controller.hide();
	assert.deepEqual(events, ['preferred', 'empty', 'fallback', 'preferred', 'other']);
});

test('inline edit recomputes side-by-side layout when the editor becomes too narrow', async () => {
	using store = new DisposableStore();
	const { controller, providers, editor, container } = createEditor(store, 'first\nsecond');
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({
			items: [{
				isInlineEdit: true, range: new Range(1, 1, 2, 7), insertText: 'replacement one\nreplacement two',
			}]
		})
	}));
	await controller.trigger();
	assert.ok(container.querySelector('.inline-edit-panel'));
	editor.layout({ width: 110, height: 160 });
	assert.ok(container.querySelector('.inline-suggestion-lines'));
	assert.equal(container.querySelector('.inline-edit-panel'), null);
	editor.layout({ width: 600, height: 160 });
	assert.equal(container.querySelector('.inline-suggestion-lines'), null);
	assert.ok(container.querySelector('.inline-edit-panel'));
});

test('inline forward stability keeps a matching prefix and reports divergent typing', async () => {
	using store = new DisposableStore();
	const { editor, controller, providers, model } = createEditor(store, 'fo');
	editor.setPosition(new Position(1, 3));
	const events: unknown[] = [];
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({ enableForwardStability: true, items: [{ insertText: 'foobar', range: new Range(1, 1, 1, 3) }] }),
		handleItemDidShow: () => events.push('shown'),
		handleEndOfLifetime: (_, __, reason) => events.push(reason),
	}));
	await controller.trigger();
	editor.trigger('keyboard', 'type', { text: 'o' });
	assert.equal(model.getLineInjectedText(1)[0]?.options.content, 'bar');
	editor.trigger('keyboard', 'type', { text: 'x' });
	assert.deepEqual(events, ['shown', { kind: End.Ignored, userTypingDisagreed: true }]);
});

test('inline keepOnSelectionChange compares selection ends', async () => {
	using store = new DisposableStore();
	const { editor, controller, providers } = createEditor(store, 'abc');
	editor.setPosition(new Position(1, 4));
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({ keepOnSelectionChange: true, items: [{ insertText: 'more' }] }),
	}));
	await controller.trigger();
	editor.setSelection(new Selection(1, 2, 1, 4));
	assert.equal(controller.status.get(), 'ghostText');
	editor.setPosition(new Position(1, 1));
	assert.equal(controller.status.get(), 'noSuggestion');
});

test('inline provider commands receive arguments and retain results until completion', async () => {
	using store = new DisposableStore();
	const { controller, providers } = createEditor(store, '');
	const ready = promiseWithResolvers<void>();
	const disposed = promiseWithResolvers<void>();
	const events: unknown[] = [];
	const id = 'test.inline.command';
	store.add(CommandsRegistry.register(id, async (_, value) => {
		events.push(value);
		if (value === 'accepted') await ready.promise;
	}));
	store.add(providers.register('*', {
		provideInlineCompletions: () => ({
			items: [{
				insertText: 'text', shownCommand: { id, title: '', arguments: ['shown'] },
				command: { id, title: '', arguments: ['accepted'] },
			}]
		}),
		disposeInlineCompletions: () => { events.push('disposed'); disposed.resolve(); },
	}));
	await controller.trigger();
	controller.accept();
	assert.deepEqual(events, ['shown', 'accepted']);
	ready.resolve();
	await disposed.promise;
	assert.deepEqual(events, ['shown', 'accepted', 'disposed']);
});

test('inline edit gutter actions respect provider preferences and release the menu on acceptance', async () => {
	using store = new DisposableStore();
	const { controller, container, model, providers } = createEditor(store, 'old');
	let enabled = false;
	store.add(providers.register('*', {
		provideInlineCompletions: () => model.getText() !== 'old' ? ({ items: [] }) : ({
			items: [{ insertText: 'new', range: new Range(1, 1, 1, 4), isInlineEdit: true, showInlineEditMenu: enabled }],
			commands: [{ command: { id: 'test.feedback', title: 'Feedback' } }],
		}),
	}));
	const indicator = () => container.querySelector<HTMLButtonElement>('.inline-edits-view-gutter-indicator');
	await controller.trigger();
	assert.equal(indicator(), null);
	enabled = true;
	await controller.trigger();
	indicator()!.click();
	const bar = container.querySelector<HTMLElement>('.inline-edit-actions')!;
	assert.equal(bar.hidden, false);
	assert.ok(bar.textContent?.includes('Feedback'));
	bar.querySelector('button')!.click();
	assert.equal(model.getText(), 'new');
	assert.equal(indicator(), null);
	assert.equal(bar.isConnected, false);
});

test('inline provider suppression overrides the editor setting for trigger characters', async () => {
	for (const suppressSuggestions of [true, false]) {
		using store = new DisposableStore();
		const { editor, controller, providers, languages, model } = createEditor(store, 'obj');
		editor.updateOptions({ inlineSuggest: { suppressSuggestions: !suppressSuggestions } });
		editor.setPosition(new Position(1, 4));
		let requests = 0;
		store.add(languages.completionProvider.register({
			id: 'member', languageIds: [model.getLanguageId()], triggerCharacters: ['.'],
			provideCompletionItems: () => { requests++; return undefined; },
		}));
		store.add(providers.register('*', {
			provideInlineCompletions: () => ({ enableForwardStability: true, suppressSuggestions, items: [{ insertText: '.value' }] }),
		}));
		await controller.trigger();
		editor.trigger('keyboard', 'type', { text: '.' });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(controller.status.get(), 'ghostText');
		assert.equal(requests, suppressSuggestions ? 0 : 1);
	}
});

test('inline provider receives the live model, position, context and cancellation token separately', async () => {
	using store = new DisposableStore();
	const { editor, controller, providers, model } = createEditor(store, 'abc');
	const cursor = new Position(1, 3);
	editor.setPosition(cursor);
	const hint = { data: 'refresh' };
	let called = false;
	store.add(providers.register('*', {
		provideInlineCompletions: (document, position, context, token) => {
			assert.equal(document, model);
			assert.ok(position.equals(cursor));
			assert.equal(context.triggerKind, InlineCompletionTriggerKind.Explicit);
			assert.equal(context.changeHint, hint);
			assert.ok(context.requestUuid);
			assert.equal(context.requestIssuedDateTime, context.earliestShownDateTime);
			assert.equal('signal' in context, false);
			assert.equal(token.isCancellationRequested, false);
			called = true;
			return null;
		},
	}));
	await controller.trigger('explicit', undefined, false, hint);
	assert.equal(called, true);
	assert.equal(controller.status.get(), 'noSuggestion');
});
