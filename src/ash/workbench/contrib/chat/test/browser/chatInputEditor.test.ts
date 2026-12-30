import { IModelService } from '../../../../../editor/common/services/model.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ChatAttachmentModel } from '../../browser/attachments/chatAttachmentModel.js';
import { SCMHistoryItemUri } from '../../../scm/common/history.js';
import { LocalChatSessionUri } from '../../common/model/chatUri.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import assert from 'node:assert/strict';
import { setup, teardown, test, suite, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import type { } from '../../../../../../../test/fixtures/browser/chatInput.page.js';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
	InputEvent: browserEnvironment.window.InputEvent,
	KeyboardEvent: browserEnvironment.window.KeyboardEvent,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}

const { createCodeEditorServices } = await import('../../../../../editor/test/browser/testCodeEditor.js');
const { ChatInputEditor } = await import('../../browser/widget/input/chatInputEditor.js');
const { ChatInputBoxContentProvider } = await import('../../browser/widget/input/editor/chatEditorInputContentProvider.js');
const { ITextModelService } = await import('../../../../../editor/common/services/resolverService.js');
await import('../../browser/chat.shared.contribution.js');
const { ChatInputConfiguration } = await import('../../common/constants.js');
const { IConfigurationService } = await import('../../../../../platform/configuration/common/configuration.js');
const { BuiltinDynamicCompletions, createChatCommandCompletionProvider, createChatSkillCompletionProvider } = await import('../../browser/widget/input/editor/chatInputCompletions.js');
const { DesktopSlashCommands, SlashCommandCatalog } = await import('../../common/slashCommands.js');
const { SkillSelectorCatalog } = await import('../../common/skillSelectors.js');
const { Position } = await import('../../../../../editor/common/core/position.js');
const { PositionAffinity } = await import('../../../../../editor/common/model.js');
const { EndOfLineSequence } = await import('../../../../../editor/common/model.js');
const { EditorOption } = await import('../../../../../editor/common/config/editorOptions.js');
const { FontMeasurements } = await import('../../../../../editor/browser/config/fontMeasurements.js');
const { Range } = await import('../../../../../editor/common/core/range.js');
const { CompletionItemKind, CompletionTriggerKind } = await import('../../../../../editor/common/languages.js');
const { TextModel } = await import('../../../../../editor/common/model/textModel.js');
const { ICodeEditorService } = await import('../../../../../editor/browser/services/codeEditorService.js');
const { ICommandService } = await import('../../../../../platform/commands/common/commands.js');
const { Selection } = await import('../../../../../editor/common/core/selection.js');
const { ChatDynamicVariableModel, dynamicVariableDecorationType } = await import('../../browser/attachments/chatDynamicVariables.js');
const { ChatWidgetPasteTarget } = await import('../../browser/attachments/chatWidgetPasteTarget.js');
const { ChatPasteProvidersFeature, CHAT_ATTACHMENT_MIME_TYPE, CopyTextProvider } = await import('../../browser/widget/input/editor/chatPasteProviders.js');
const { CodeEditorWidget } = await import('../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js');
const { ILanguageFeaturesService } = await import('../../../../../editor/common/services/languageFeatures.js');
const { CopyPasteController } = await import('../../../../../editor/contrib/dropOrPasteInto/browser/copyPasteController.js');
const { ChatInputSessionLinkProvider } = await import('../../browser/widget/input/editor/chatInputSessionLinkProvider.js');
const { buildOpenSessionLinkUri } = await import('../../../../../platform/agentHost/common/openSessionLink.js');
const { createLanguageFeatureRequest, createLanguageCompletionInvokeContext } = await import('../../../../../editor/common/languages.js');
const { SelectAllCommand } = await import('../../../../../editor/browser/editorExtensions.js');
const { URI } = await import('../../../../../base/common/uri.js');
const { IEditorService } = await import('../../../../services/editor/common/editorService.js');
const { emptyEditorServiceState } = await import('../../../../test/common/testEditorService.js');
const { IResourceIconRenderer } = await import('../../../../browser/labels.js');
const { IChatSessionNavigationService } = await import('../../../../services/chat/common/chatSessionNavigationService.js');
const { ChatReferenceAttachmentWidgetContribution } = await import('../../browser/attachments/chatReferenceAttachmentWidget.contribution.js');
const { noFileIconTheme } = await import('../../../../../platform/theme/common/themeService.js');
const { Emitter, Event: AshEvent } = await import('../../../../../base/common/event.js');
const { ModifierKeyEmitter } = await import('../../../../../base/browser/dom.js');
const { InstantiationService } = await import('../../../../../platform/instantiation/common/instantiationService.js');
const { MenuId, MenusRegistry } = await import('../../../../../platform/actions/common/actions.js');
const { ChatContextKeys } = await import('../../common/actions/chatContextKeys.js');
const { IContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
const { DocumentPasteTriggerKind } = await import('../../../../../editor/common/languages.js');
const { VSDataTransfer, createStringDataTransferItem } = await import('../../../../../base/common/dataTransfer.js');
const { CancellationToken } = await import('../../../../../base/common/cancellation.js');
const { DeferredPromise } = await import('../../../../../base/common/async.js');

suiteTeardown(() => browserEnvironment.window.close());

test('automatic HTML paste retains Markdown through undo, redo and switching to plain text', async () => {
	using resources = new DisposableStore();
	const target = createSnapshotComposer(resources);
	const clipboard = new SnapshotClipboard();
	clipboard.setData('text/plain', 'Title\nsource.ts');
	clipboard.setData('text/html', '<h2>Title</h2><p><code>source.ts</code></p>');
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	assert.equal(target.editor.value, '## Title\n\n`source.ts`');
	assert.equal(target.references.variables.length, 0);
	target.editor.getModel().undo();
	assert.equal(target.editor.value, '');
	target.editor.getModel().redo();
	assert.equal(target.editor.value, '## Title\n\n`source.ts`');
	// Re-paste after undo so the selector owns the transaction it replaces.
	target.editor.getModel().undo();
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	const document = target.editor.element.ownerDocument;
	document.querySelector<HTMLButtonElement>('.stanza-editor-post-edit-selector button')!.click();
	const plain = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(option => option.textContent === 'Insert Plain Text')!;
	assert.ok(plain);
	plain.click();
	await waitFor(() => target.editor.value === 'Title\nsource.ts');
	assert.equal(target.references.variables.length, 0);
});

test('highlighted editor copies keep literal whitespace in Chat after private formats are stripped', async () => {
	using resources = new DisposableStore();
	const target = createSnapshotComposer(resources);
	const text = '  x  =  a < b;\n\n\tlast';
	using model = new TextModel(text, { languageId: 'typescript' });
	const document = target.editor.element.ownerDocument;
	const container = document.createElement('section');
	document.body.append(container);
	using source = target.services.createInstance(CodeEditorWidget, { container, model });
	const selection = new Selection(1, 1, 3, 6);
	const emptyLine = source._getViewModel()!.getRichTextToCopy([new Range(2, 1, 2, 1)], true)!;
	assert.equal(JSDOM.fragment(emptyLine.html).querySelector('pre')?.textContent, '\n');
	for (const [range, expected] of [[selection, text], [new Selection(2, 1, 3, 1), '\n']] as const) {
		source.setSelection(range);
		const copied = new SnapshotClipboard();
		dispatchSnapshotClipboard({ codeEditor: source, focus: () => source.focus() }, 'copy', copied);
		const html = copied.getData('text/html');
		const pre = JSDOM.fragment(html).querySelector('pre');
		assert.equal(pre?.textContent, expected);
		assert.equal(copied.getData('text/plain').replaceAll('\r\n', '\n'), expected);
		const clipboard = new SnapshotClipboard();
		clipboard.setData('text/plain', copied.getData('text/plain'));
		clipboard.setData('text/html', html);
		target.editor.value = '';
		dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
		await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
		assert.equal(target.editor.value, expected);
	}
});

test('HTML paste only runs automatically for its owning live draft and defers to captured references', async () => {
	using resources = new DisposableStore();
	const target = createSnapshotComposer(resources);
	const model = target.editor.getModel();
	const provider = target.services.get(ILanguageFeaturesService).documentPasteEditProvider.ordered(model)
		.find(candidate => candidate.providedPasteEditKinds?.some(kind => kind.value === 'chat.paste.html'))!;
	assert.ok(provider);
	const transfer = new VSDataTransfer();
	transfer.append('text/html', createStringDataTransferItem('<strong>Rich</strong>'));
	const provide = (triggerKind = DocumentPasteTriggerKind.Automatic) => provider.provideDocumentPasteEdits!(model, [new Range(1, 1, 1, 1)], transfer, { triggerKind }, CancellationToken.None);
	assert.equal(await provide(DocumentPasteTriggerKind.PasteAs), undefined);
	transfer.append(CHAT_ATTACHMENT_MIME_TYPE, createStringDataTransferItem('captured reference'));
	assert.equal(await provide(), undefined);
	transfer.delete(CHAT_ATTACHMENT_MIME_TYPE);
	transfer.append('vscode-editor-data', createStringDataTransferItem('{"version":1}'));
	transfer.append('text/plain', createStringDataTransferItem('Rich'));
	const replacement = await provide();
	assert.equal(replacement?.edits[0]?.insertText, '**Rich**');
	replacement?.dispose();
	transfer.replace('text/html', createStringDataTransferItem('<pre other-data-ash-editor-copy="true">  Rich</pre>'));
	const unmarked = await provide();
	assert.equal(unmarked?.edits[0]?.insertText, '```\n  Rich\n```');
	unmarked?.dispose();
	transfer.replace('text/html', createStringDataTransferItem('<pre data-vscode-editor-copy="true">  Rich</pre>'));
	assert.equal(await provide(), undefined);
	transfer.delete('text/plain');
	const htmlOnly = await provide();
	assert.equal(htmlOnly?.edits[0]?.insertText, '```\n  Rich\n```');
	htmlOnly?.dispose();
	transfer.delete('vscode-editor-data');
	const waiting = new DeferredPromise<string>();
	transfer.replace('text/html', createStringDataTransferItem(waiting.p));
	const pending = provide();
	target.lifecycle.abort();
	await waiting.complete('<strong>Late</strong>');
	assert.equal(await pending, undefined);
	assert.equal(target.editor.value, '');
});

for (const method of ['copy', 'cut'] as const) {
	test(`Code ${method} offers a reference snapshot after the source changes, while default paste stays plain`, async () => {
		using resources = new DisposableStore();
		const target = createSnapshotComposer(resources);
		const features = target.services.get(ILanguageFeaturesService);
		resources.add(features.documentPasteEditProvider.register({ scheme: '*', hasAccessToAllModels: true }, new CopyTextProvider({ getChannel: () => undefined } as unknown as import('../../../../services/output/common/output.js').IOutputService)));
		using model = new TextModel('first\nconst unsaved = 42;\nlast', { resource: URI.file('/workspace/source.ts'), languageId: 'typescript' });
		const container = target.editor.element.ownerDocument.createElement('section');
		target.editor.element.ownerDocument.body.append(container);
		using source = target.services.createInstance(CodeEditorWidget, { container, model, contributionIds: ['editor.contrib.codeServices', CopyPasteController.ID] });
		source.setSelection(new Selection(2, 1, 3, 1));
		const clipboard = new SnapshotClipboard();
		dispatchSnapshotClipboard({ codeEditor: source, focus: () => source.focus() }, method, clipboard);
		if (method === 'cut') assert.equal(model.getValue(), 'first\nlast');
		model.setValue('Changed after copying');
		source.dispose();
		model.dispose();
		target.editor.value = 'Before  after';
		target.editor.setSelection({ anchor: 7, active: 7 });
		dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
		await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
		assert.equal(target.editor.value, 'Before const unsaved = 42;\n after');
		assert.equal(target.references.variables.length, 0);
		const document = target.editor.element.ownerDocument;
		document.querySelector<HTMLButtonElement>('.stanza-editor-post-edit-selector button')!.click();
		const option = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(option => option.textContent === 'Pasted Code Attachment');
		assert.ok(option);
		option.click();
		await waitFor(() => target.references.variables.length === 1);
		const reference = target.references.variables[0]!;
		assert.equal(target.editor.value, 'Before source.ts (2) after');
		assert.deepEqual(reference.reference, { start: 7, end: 20 });
		assert.equal(reference.kind, 'codeSelection');
		assert.equal((await reference.resolve()).content, `Source: ${reference.resource!.toString()}\n\nconst unsaved = 42;\n`);
		target.editor.getModel().undo();
		assert.equal(target.editor.value, 'Before  after');
		assert.deepEqual(target.references.variables, []);
		target.editor.getModel().redo();
		assert.equal(target.references.variables[0], reference);
		assert.equal((await reference.resolve()).content, `Source: ${reference.resource!.toString()}\n\nconst unsaved = 42;\n`);
	});
}

test('Malformed copied editor coordinates leave only the ordinary text paste', async () => {
	using resources = new DisposableStore();
	const target = createSnapshotComposer(resources);
	const clipboard = new SnapshotClipboard();
	clipboard.setData('text/plain', 'actual clipboard text');
	clipboard.setData('application/vnd.code.additional-editor-data', JSON.stringify({ uri: URI.file('/code.ts').toJSON(), range: { startLineNumber: 9, startColumn: 1, endLineNumber: 2, endColumn: 1 } }));
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	assert.equal(target.editor.value, 'actual clipboard text');
	assert.deepEqual(target.references.variables, []);
	assert.equal(target.editor.element.ownerDocument.querySelector('.stanza-editor-post-edit-selector'), null);
});

test('Chat reference copy keeps the captured content after the source is cleared, with one paste undo step', async () => {
	using resources = new DisposableStore();
	const source = createSnapshotComposer(resources);
	const target = createSnapshotComposer(resources);
	source.editor.value = 'Review  please';
	source.editor.setSelection({ anchor: 7, active: 7 });
	source.references.addReference({ id: 'file', kind: 'file', name: 'sample.ts', resource: URI.file('/sample.ts'), resolve: async () => ({ name: 'sample.ts', content: 'Original unsaved code' }) });
	source.editor.setSelection({ anchor: 0, active: source.editor.value.length });
	const clipboard = new SnapshotClipboard();
	dispatchSnapshotClipboard(source.editor, 'copy', clipboard);
	source.editor.value = '';
	target.editor.value = 'Before  after';
	target.editor.setSelection({ anchor: 7, active: 7 });
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	assert.equal(target.editor.value, 'Before Review sample.ts please after');
	assert.equal(target.references.variables.length, 1);
	const reference = target.references.variables[0]!;
	assert.deepEqual(reference.reference, { start: 14, end: 23 });
	assert.deepEqual(await reference.resolve(), { name: 'sample.ts', content: 'Original unsaved code' });
	assert.notEqual(reference.id, 'file');
	target.editor.getModel().undo();
	assert.equal(target.editor.value, 'Before  after');
	assert.deepEqual(target.references.variables, []);
	target.editor.getModel().redo();
	assert.equal(target.editor.value, 'Before Review sample.ts please after');
	assert.equal(target.references.variables[0], reference);
});

test('Chat reference cut captures before deletion and repeated paste has independent identities', async () => {
	using resources = new DisposableStore();
	const source = createSnapshotComposer(resources);
	const target = createSnapshotComposer(resources);
	const entry = source.references.addReference({ id: 'file', kind: 'file', name: 'same.ts', resolve: async () => ({ name: 'same.ts', content: 'Cut snapshot' }) });
	source.editor.setSelection({ anchor: entry.reference!.start, active: entry.reference!.end });
	const clipboard = new SnapshotClipboard();
	dispatchSnapshotClipboard(source.editor, 'cut', clipboard);
	assert.equal(source.editor.value.trim(), '');
	source.editor.getModel().undo();
	assert.equal(source.references.variables[0], entry);
	for (let count = 1; count <= 2; count++) {
		dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
		await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
		assert.equal(target.references.variables.length, count);
	}
	assert.notEqual(target.references.variables[0]!.id, target.references.variables[1]!.id);
	assert.deepEqual(await target.references.variables[1]!.resolve(), { name: 'same.ts', content: 'Cut snapshot' });
	target.editor.getModel().undo();
	assert.equal(target.references.variables.length, 1);
	target.editor.getModel().redo();
	assert.equal(target.references.variables.length, 2);
});

test('Pasting a chat reference restores its widget and frozen snapshot', async () => {
	using resources = new DisposableStore();
	const target = createSnapshotComposer(resources);
	const clipboard = new SnapshotClipboard();
	const name = 'Earlier design';
	const content = 'Frozen conversation';
	const resource = LocalChatSessionUri.forSession('previous', 'thread');
	clipboard.setData('text/plain', name);
	clipboard.setData(CHAT_ATTACHMENT_MIME_TYPE, JSON.stringify({
		version: 1,
		draft: {
			text: name,
			contexts: [{ id: 'previous', kind: 'chatReference', name, content, resource: resource.toString(), reference: { start: 0, end: name.length } }],
		},
	}));
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	const reference = target.references.variables[0]!;
	assert.equal(reference.kind, 'chatReference');
	assert.deepEqual(reference.resource, resource);
	assert.equal((await reference.resolve()).content, content);
	assert.equal(target.editor.element.querySelector<HTMLButtonElement>('.ash-chat-reference-attachment-source')?.disabled, false);
});

test('Chat ignores forged clipboard reference ranges and preserves the ordinary text paste', async () => {
	using resources = new DisposableStore();
	const target = createSnapshotComposer(resources);
	const clipboard = new SnapshotClipboard();
	clipboard.setData('text/plain', 'actual text');
	clipboard.setData(CHAT_ATTACHMENT_MIME_TYPE, JSON.stringify({ version: 1, draft: { text: 'actual text', contexts: [{ id: 'forged', kind: 'file', name: 'other', content: 'Hidden snapshot', reference: { start: 0, end: 5 } }] } }));
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	assert.equal(target.editor.value, 'actual text');
	assert.deepEqual(target.references.variables, []);
});

test('Copying a tool configuration label cannot replace or duplicate the destination configuration', async () => {
	using resources = new DisposableStore();
	const source = createSnapshotComposer(resources);
	const target = createSnapshotComposer(resources);
	source.references.addReference({ id: 'source-tools', kind: 'toolSelection', name: 'Source tools', resolve: async () => ({ name: 'Tools', kind: 'toolSelection', content: '["disabled"]' }) });
	const original = target.references.addReference({ id: 'target-tools', kind: 'toolSelection', name: 'Target tools', resolve: async () => ({ name: 'Tools', kind: 'toolSelection', content: '[]' }) });
	source.editor.setSelection({ anchor: 0, active: source.editor.value.length });
	const clipboard = new SnapshotClipboard();
	dispatchSnapshotClipboard(source.editor, 'copy', clipboard);
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	assert.equal(target.editor.value, 'Target tools Source tools ');
	assert.deepEqual(target.references.variables, [original]);
	target.editor.getModel().undo();
	assert.deepEqual(target.references.variables, [original]);
});

test('Chat copies only selected references and keeps same-name snapshots independent after source disposal', async () => {
	using sourceResources = new DisposableStore();
	using targetResources = new DisposableStore();
	const source = createSnapshotComposer(sourceResources);
	const target = createSnapshotComposer(targetResources);
	for (const content of ['First snapshot', 'Second snapshot']) {
		source.references.addReference({ id: 'file', kind: 'file', name: 'same.ts', resolve: async () => ({ name: 'same.ts', content }) });
	}
	const selected = source.references.variables[1]!.reference!;
	source.editor.setSelection({ anchor: selected.start, active: selected.end });
	const clipboard = new SnapshotClipboard();
	dispatchSnapshotClipboard(source.editor, 'copy', clipboard);
	sourceResources.dispose();
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	assert.equal(target.editor.value, 'same.ts');
	assert.equal(target.references.variables.length, 1);
	assert.deepEqual(await target.references.variables[0]!.resolve(), { name: 'same.ts', content: 'Second snapshot' });
});

test('Pasting an identical reference label replaces its snapshot and restores the previous snapshot on undo', async () => {
	using resources = new DisposableStore();
	const source = createSnapshotComposer(resources);
	const target = createSnapshotComposer(resources);
	const copied = source.references.addReference({ id: 'copied', kind: 'file', name: 'same.ts', resolve: async () => ({ name: 'same.ts', content: 'Copied contents' }) });
	const original = target.references.addReference({ id: 'original', kind: 'file', name: 'same.ts', resolve: async () => ({ name: 'same.ts', content: 'Original contents' }) });
	source.editor.setSelection({ anchor: copied.reference!.start, active: copied.reference!.end });
	target.editor.setSelection({ anchor: original.reference!.start, active: original.reference!.end });
	const before = target.editor.value;
	const clipboard = new SnapshotClipboard();
	dispatchSnapshotClipboard(source.editor, 'copy', clipboard);
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	assert.equal(target.editor.value, before);
	assert.equal(target.references.variables.length, 1);
	assert.deepEqual(await target.references.variables[0]!.resolve(), { name: 'same.ts', content: 'Copied contents' });
	target.editor.getModel().undo();
	assert.equal(target.references.variables[0], original);
	assert.equal(target.editor.value, before);
	target.editor.getModel().redo();
	assert.equal(target.editor.value, before);
	assert.deepEqual(await target.references.variables[0]!.resolve(), { name: 'same.ts', content: 'Copied contents' });
});

test('Reference paste maps LF copy offsets into every CRLF destination selection', async () => {
	using resources = new DisposableStore();
	const source = createSnapshotComposer(resources);
	const target = createSnapshotComposer(resources);
	source.editor.value = 'Before\n';
	source.editor.setSelection({ anchor: source.editor.value.length, active: source.editor.value.length });
	source.references.addReference({ id: 'file', kind: 'file', name: 'file.ts', resolve: async () => ({ name: 'file.ts', content: 'Multiline snapshot' }) });
	source.editor.setSelection({ anchor: 0, active: source.editor.value.length });
	target.editor.value = 'old\r\nold';
	target.editor.getModel().setEOL(EndOfLineSequence.CRLF);
	target.editor.codeEditor.setSelections([new Selection(1, 1, 1, 4), new Selection(2, 1, 2, 4)]);
	const clipboard = new SnapshotClipboard();
	dispatchSnapshotClipboard(source.editor, 'copy', clipboard);
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	assert.equal(target.editor.value, 'Before\r\nfile.ts \r\nBefore\r\nfile.ts ');
	assert.equal(target.references.variables.length, 2);
	for (const reference of target.references.variables) {
		assert.equal(target.editor.value.slice(reference.reference!.start, reference.reference!.end), 'file.ts');
		assert.deepEqual(await reference.resolve(), { name: 'file.ts', content: 'Multiline snapshot' });
	}
	assert.notEqual(target.references.variables[0]!.id, target.references.variables[1]!.id);
	target.editor.getModel().undo();
	assert.equal(target.editor.value, 'old\r\nold');
	assert.deepEqual(target.references.variables, []);
	target.editor.getModel().redo();
	assert.equal(target.references.variables.length, 2);
});

test('A delayed Chat snapshot cannot paste into text edited while copy preparation is still pending', async () => {
	using resources = new DisposableStore();
	const source = createSnapshotComposer(resources);
	const target = createSnapshotComposer(resources);
	let release!: () => void;
	const snapshot = new Promise<{ name: string; content: string; }>(resolve => { release = () => resolve({ name: 'held.ts', content: 'Held contents' }); });
	const entry = source.references.addReference({ id: 'file', kind: 'file', name: 'held.ts', resolve: () => snapshot });
	source.editor.setSelection({ anchor: entry.reference!.start, active: entry.reference!.end });
	const clipboard = new SnapshotClipboard();
	dispatchSnapshotClipboard(source.editor, 'copy', clipboard);
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	target.editor.value = 'A newer draft';
	await CopyPasteController.get(target.editor.codeEditor)!.finishedPaste();
	release();
	await snapshot;
	assert.equal(target.editor.value, 'A newer draft');
	assert.deepEqual(target.references.variables, []);
});

test('Chat paste options retain their snapshot session until switching and dismissal finish', async () => {
	using resources = new DisposableStore();
	const source = createSnapshotComposer(resources);
	const target = createSnapshotComposer(resources);
	const entry = source.references.addReference({ id: 'file', kind: 'file', name: 'file.ts', resolve: async () => ({ name: 'file.ts', content: 'Saved snapshot' }) });
	source.editor.setSelection({ anchor: entry.reference!.start, active: entry.reference!.end });
	const clipboard = new SnapshotClipboard();
	dispatchSnapshotClipboard(source.editor, 'copy', clipboard);
	dispatchSnapshotClipboard(target.editor, 'paste', clipboard);
	const controller = CopyPasteController.get(target.editor.codeEditor)!;
	await controller.finishedPaste();
	const document = target.editor.element.ownerDocument;
	const choose = async (label: string): Promise<void> => {
		document.querySelector<HTMLButtonElement>('.stanza-editor-post-edit-selector button')!.click();
		const option = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(option => option.textContent === label);
		assert.ok(option);
		option.click();
	};
	await choose('Insert Plain Text');
	await waitFor(() => target.references.variables.length === 0 && !!document.querySelector('.stanza-editor-post-edit-selector'));
	assert.equal(target.editor.value, 'file.ts');
	await choose('Insert Prompt & Attachments');
	await waitFor(() => target.references.variables.length === 1);
	assert.deepEqual(await target.references.variables[0]!.resolve(), { name: 'file.ts', content: 'Saved snapshot' });
	controller.clearWidgets();
	target.editor.getModel().undo();
	assert.equal(target.editor.value, '');
	target.editor.getModel().redo();
	assert.deepEqual(await target.references.variables[0]!.resolve(), { name: 'file.ts', content: 'Saved snapshot' });
});

function createSnapshotComposer(resources: DisposableStore) {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	resources.add(toDisposable(() => {
		dom.window.dispatchEvent(new dom.window.Event('pagehide'));
		ModifierKeyEmitter.disposeInstance(dom.window as unknown as Window);
		dom.window.close();
	}));
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const services = createChatInputServices(resources);
	const editor = resources.add(services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'), placeholder: 'Ask Ash', ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []), skills: new SkillSelectorCatalog(),
	}));
	const attachmentModel = resources.add(new ChatAttachmentModel());
	const references = resources.add(new ChatDynamicVariableModel(editor, attachmentModel));
	resources.add(services.createInstance(ChatWidgetPasteTarget, editor, references, attachmentModel));
	const lifecycle = new AbortController();
	resources.add(services.createInstance(ChatPasteProvidersFeature, editor, () => lifecycle.signal, () => true));
	return { editor, references, lifecycle, services, attachmentModel };
}

test('Chat accepts text input without activating document editor commands or its context menu', () => {
	using resources = new DisposableStore();
	const { editor } = createSnapshotComposer(resources);
	const context = editor.codeEditor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
	editor.focus();
	assert.equal(context.getValue('textInputFocus'), true);
	assert.equal(context.getValue('editorSimpleInput'), true);
	assert.equal(context.getValue('editorFocus'), false);
	assert.equal(context.getValue('editorTextFocus'), false);
	assert.equal(editor.codeEditor.contextMenuId, MenuId.SimpleEditorContext);
	editor.codeEditor.controller.element.blur();
	assert.equal(context.getValue('textInputFocus'), false);
});

test('Chat input URI resolves only its live editor and releasing an edit never disposes the draft', async () => {
	using resources = new DisposableStore();
	const { editor, services } = createSnapshotComposer(resources);
	resources.add(services.createInstance(ChatInputBoxContentProvider));
	const resolver = services.get(ITextModelService);
	const model = editor.getModel();
	editor.value = 'Keep this draft';
	assert.equal(model.uri.scheme, 'ash-chat-input');
	assert.equal(services.get(IModelService).getModel(model.uri), model);
	const ref = await resolver.createModelReference(model.uri);
	assert.equal(ref.object.textEditorModel, model);
	ref.dispose();
	assert.equal(model.isDisposed(), false);
	assert.equal(editor.value, 'Keep this draft');
	await assert.rejects(resolver.createModelReference(model.uri.with({ path: '/unknown' })), /not found/u);
	editor.dispose();
	assert.equal(services.get(IModelService).getModel(model.uri), null);
	await assert.rejects(resolver.createModelReference(model.uri), /not found/u);
});

class SnapshotClipboard {
	private readonly values = new Map<string, string>();
	readonly files: readonly File[] = [];
	get types(): string[] { return [...this.values.keys()]; }
	get items() {
		return [...this.values].map(([type, value]) => ({ kind: 'string', type, getAsString: (read: (text: string) => void) => read(value), getAsFile: () => null }));
	}
	setData(type: string, text: string): void { this.values.set(type, text); }
	getData(type: string): string { return this.values.get(type) ?? ''; }
}

function dispatchSnapshotClipboard(editor: Pick<InstanceType<typeof ChatInputEditor>, 'codeEditor' | 'focus'>, type: 'copy' | 'cut' | 'paste', clipboard: SnapshotClipboard): void {
	editor.focus();
	const node = editor.codeEditor.controller.editContext.domNode.domNode;
	const targetWindow = node.ownerDocument.defaultView!;
	const event = new targetWindow.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, 'clipboardData', { value: clipboard });
	node.dispatchEvent(event);
}

test('Registered session references keep their snapshot through source activation, deletion and undo', async () => {
	using resources = new DisposableStore();
	const opened: string[][] = [];
	const services = createChatInputServices(resources, undefined, async (session, thread) => { opened.push([session, thread]); });
	const container = browserEnvironment.window.document.createElement('main');
	browserEnvironment.window.document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	using editor = services.createInstance(ChatInputEditor, { container, placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: new SlashCommandCatalog([], []), skills: new SkillSelectorCatalog() });
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	editor.value = 'Explain  please';
	editor.setSelection({ anchor: 8, active: 8 });
	let reads = 0;
	const reference = references.addReference({ id: 'session', kind: 'chatReference', name: 'Earlier design', resource: LocalChatSessionUri.forSession('previous', 'thread'), resolve: async () => { reads++; return { name: 'Earlier design', content: 'Original conversation snapshot' }; } });
	const decoration = editor.getModel().getAllDecorations().find(entry => entry.options.description === 'chat-context-reference')!;
	assert.equal(decoration.options.before?.replaceLength, reference.name.length);
	let submits = 0;
	resources.add(editor.onDidSubmit(() => { submits++; }));
	editor.setSelection({ anchor: reference.reference!.start, active: reference.reference!.start });
	editor.element.querySelector('.stanza-editor-input')!.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
	await Promise.resolve();
	assert.deepEqual(opened, [['previous', 'thread']]);
	assert.equal(reads, 0);
	assert.equal(submits, 0);
	const source = editor.element.querySelector<HTMLButtonElement>('.ash-chat-reference-attachment-source')!;
	source.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
	assert.equal(references.variables.length, 0);
	assert.equal(editor.element.querySelector('.ash-chat-reference-attachment'), null);
	editor.getModel().undo();
	assert.equal(references.variables[0], reference);
	assert.ok(editor.element.querySelector('.ash-chat-reference-attachment'));
	assert.equal((await references.variables[0]!.resolve()).content, 'Original conversation snapshot');
	assert.equal(reads, 1);
	editor.getModel().redo();
	assert.equal(references.variables.length, 0);
});

test('A mixed attachment batch keeps the caret after each reference and retains every snapshot', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using resources = new DisposableStore();
	const services = createChatInputServices(resources);
	using editor = services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []),
		skills: new SkillSelectorCatalog()
	});
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	editor.value = 'Review  please';
	editor.setSelection({ anchor: 7, active: 7 });
	const file = references.addReference({ id: 'file', kind: 'file', name: 'sample.ts', resolve: async () => ({ name: 'sample.ts', content: 'Captured source' }) }, false);
	assert.equal(editor.value, 'Review sample.ts please');
	assert.deepEqual(editor.getSelection(), { anchor: file.reference!.end, active: file.reference!.end });
	const image = references.addReference({ id: 'image', kind: 'image', name: 'preview.png', resolve: async () => ({ name: 'preview.png', kind: 'image', content: 'data:image/png;base64,captured' }) }, false);
	assert.equal(editor.value, 'Review sample.ts preview.png please');
	assert.deepEqual(references.variables.map(entry => entry.id), [file.id, image.id]);
	assert.deepEqual(await references.variables[0]!.resolve(), { name: 'sample.ts', content: 'Captured source' });
});

suite('Native attachment controls', () => {
	// Window caches outlive an input. Refresh jsdom's expiring font readings before
	// each case so a window-owned remeasurement cannot become a case-owned resource.
	setup(() => {
		FontMeasurements.clearAllFontInfos();
		using resources = new DisposableStore();
		createControlComposer(resources);
	});
	suiteTeardown(() => FontMeasurements.clearAllFontInfos());
	ensureNoDisposablesAreLeakedInTestSuite();

	function createControlComposer(resources: DisposableStore, openEditor?: import('../../../../services/editor/common/editorService.js').IEditorService['openEditor']) {
		const container = browserEnvironment.window.document.createElement('main');
		browserEnvironment.window.document.body.append(container);
		resources.add(toDisposable(() => container.remove()));
		const services = createChatInputServices(resources, openEditor);
		const editor = resources.add(services.createInstance(ChatInputEditor, { container, placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: new SlashCommandCatalog([], []), skills: new SkillSelectorCatalog() }));
		const attachmentModel = resources.add(new ChatAttachmentModel());
		const references = resources.add(new ChatDynamicVariableModel(editor, attachmentModel));
		return { editor, references, services };
	}

	test('Tab skips a pending image preview and reaches removal with one snapshot-preserving undo', async () => {
		using resources = new DisposableStore();
		const { editor, references } = createControlComposer(resources);
		let complete!: (value: { name: string; content: string; }) => void;
		const pending = new Promise<{ name: string; content: string; }>(resolve => { complete = resolve; });
		const image = references.addReference({ id: 'image', kind: 'image', name: 'pending.png', resolve: () => pending });
		const input = editor.codeEditor.controller.element;
		const window = input.ownerDocument.defaultView!;
		const buttons = editor.element.querySelectorAll<HTMLButtonElement>('.ash-chat-image-reference-control button');
		assert.equal(buttons[0]!.disabled, true);
		input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
		assert.equal(input.ownerDocument.activeElement, buttons[1]);
		buttons[1]!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
		assert.equal(references.variables.length, 0);
		editor.getModel().undo();
		assert.equal(references.variables[0]!.resolve, image.resolve);
		complete({ name: 'pending.png', content: 'data:image/png;base64,Y2FwdHVyZWQ=' });
		const restored = editor.element.querySelector<HTMLImageElement>('.ash-chat-image-reference-control img')!;
		await waitFor(() => restored.hasAttribute('src'));
		Object.defineProperty(restored, 'naturalWidth', { value: 1 });
		restored.dispatchEvent(new window.Event('load'));
		assert.equal(editor.element.querySelector<HTMLButtonElement>('.ash-chat-image-reference-control button')!.disabled, false);
		assert.equal(buttons[0]!.isConnected, false);
		assert.equal(buttons[0]!.querySelector('img')!.getAttribute('src'), null);
		assert.equal((await references.variables[0]!.resolve()).content, 'data:image/png;base64,Y2FwdHVyZWQ=');
		editor.getModel().redo();
		assert.equal(references.variables.length, 0);
	});

	for (const kind of ['file', 'terminalCommand']) test(`${kind} removal owns its focused control while preserving another reference at the caret`, async () => {
		using resources = new DisposableStore();
		const { editor, references } = createControlComposer(resources);
		const first = references.addReference({ id: 'first', kind: 'file', name: 'first.ts', resolve: async () => ({ name: 'first.ts', content: 'First snapshot' }) });
		const target = references.addReference({ id: 'second', kind, name: 'Saved source', resource: kind === 'file' ? URI.file('/workspace/second.ts') : URI.parse('private://terminal?id=original'), resolve: async () => ({ name: 'Saved source', content: 'Second snapshot' }) });
		editor.setSelection({ anchor: first.reference!.start, active: first.reference!.start });
		const remove = editor.element.querySelectorAll<HTMLButtonElement>('.ash-chat-attachment-remove')[1]!;
		remove.focus();
		remove.click();
		assert.deepEqual(references.variables.map(entry => entry.id), ['first']);
		editor.getModel().undo();
		assert.equal(references.variables[1]!.resolve, target.resolve);
		assert.equal((await references.variables[1]!.resolve()).content, 'Second snapshot');
		editor.getModel().redo();
		assert.deepEqual(references.variables.map(entry => entry.id), ['first']);
	});

	for (const kind of ['debug', 'scmHistoryItem', 'scmHistoryItemChange', 'custom']) test(`${kind} captured context opens the original readonly snapshot through removal and undo`, async () => {
		using resources = new DisposableStore();
		const opened: { resource: string; text: string; }[] = [];
		const { editor, references } = createControlComposer(resources, async input => {
			assert.ok(input && 'initialText' in input);
			assert.equal(input.readOnly, true);
			opened.push({ resource: input.resource.toString(), text: input.initialText! });
		});
		const context = references.addReference({ id: 'context', kind, name: 'Captured source', resolve: async () => ({ name: 'Captured source', content: 'Captured before source disposal' }) });
		editor.element.querySelector<HTMLButtonElement>('.ash-chat-attachment-source')!.click();
		await waitFor(() => opened.length === 1);
		assert.equal(opened[0]!.text, 'Captured before source disposal');
		editor.element.querySelector<HTMLButtonElement>('.ash-chat-attachment-remove')!.click();
		assert.equal(references.variables.length, 0);
		editor.getModel().undo();
		assert.equal(references.variables[0]!.resolve, context.resolve);
		editor.element.querySelector<HTMLButtonElement>('.ash-chat-attachment-source')!.click();
		await waitFor(() => opened.length === 2);
		assert.deepEqual(opened[0], opened[1]);
		editor.getModel().redo();
		assert.equal(references.variables.length, 0);
	});

	for (const kind of ['browserElement', 'scmHistoryItem', 'scmHistoryItemChange']) test(`${kind} dedicated control opens the same captured content despite a separate source URI`, async () => {
		using resources = new DisposableStore();
		const opened: unknown[] = [];
		const { editor, references } = createControlComposer(resources, async input => {
			assert.equal(input.readOnly, true);
			assert.equal(input.initialText, '<button onclick="captured()">Saved HTML</button>');
			opened.push(input);
		});
		const resource = kind === 'browserElement' ? URI.parse('https://example.test/original') : SCMHistoryItemUri.toUri({ repositoryId: 'original', revision: 'captured', ...(kind === 'scmHistoryItemChange' ? { path: 'saved.ts' } : {}) });
		const context = references.addReference({ id: 'context', kind, name: 'Saved source', resource, resolve: async () => ({ name: 'Saved source', content: '<button onclick="captured()">Saved HTML</button>' }) });
		const chip = editor.element.querySelector<HTMLElement>('.ash-chat-attachment-chip')!;
		assert.equal(chip.dataset.attachmentKind, kind);
		assert.equal(chip.querySelectorAll('button').length, 3);
		chip.querySelector<HTMLButtonElement>('.ash-chat-attachment-source')!.click();
		await waitFor(() => opened.length === 1);
		assert.equal(editor.element.querySelector('[onclick]'), null);
		chip.querySelector<HTMLButtonElement>('.ash-chat-attachment-remove')!.click();
		editor.getModel().undo();
		assert.equal(references.variables[0]!.resolve, context.resolve);
		assert.equal(references.variables[0]!.resource!.toString(), resource.toString());
	});

	for (const kind of ['browserElement', 'scmHistoryItem', 'scmHistoryItemChange', 'debug', 'custom']) test(`${kind} native and keyboard hover share a bounded captured snapshot`, async () => {
		using resources = new DisposableStore();
		const { editor, references } = createControlComposer(resources);
		let reads = 0;
		const resource = kind === 'browserElement' ? URI.parse('https://example.test/original') : kind.startsWith('scm') ? SCMHistoryItemUri.toUri({ repositoryId: 'repo:opaque', revision: 'revision:opaque', ...(kind === 'scmHistoryItemChange' ? { path: 'source.ts' } : {}) }) : undefined;
		const content = Array.from({ length: 20 }, (_, index) => `Captured line ${index + 1}`).join('\n');
		const entry = references.addReference({ id: 'context', kind, name: 'Captured context', resource, resolve: async () => { reads++; return { name: 'Captured context', content }; } });
		const message = () => editor.getModel().getAllDecorations().find(decoration => decoration.options.description === 'chat-context-reference')?.options.hoverMessage as { value: string; } | undefined;
		await waitFor(() => message()?.value.includes('Captured line 12') === true);
		assert.doesNotMatch(message()!.value, /Captured line 13|repo:opaque|revision:opaque/u);
		const source = editor.element.querySelector<HTMLButtonElement>('.ash-chat-attachment-source')!;
		assert.match(source.title, /Captured line 12/u);
		editor.setSelection({ anchor: 0, active: 0 });
		editor.insertText('Explain ');
		await waitFor(() => message()?.value.includes('Captured line 12') === true);
		assert.equal((await entry.resolve()).content, content);
		assert.equal(reads, 1);
	});

	test('a replaced same-ID control cannot receive a retired preview', async () => {
		using resources = new DisposableStore();
		const { editor, references } = createControlComposer(resources);
		let finish!: (value: { name: string; content: string; }) => void;
		const pending = new Promise<{ name: string; content: string; }>(resolve => { finish = resolve; });
		references.addReference({ id: 'context', kind: 'debug', name: 'Captured context', resolve: () => pending });
		const retired = editor.element.querySelector<HTMLButtonElement>('.ash-chat-attachment-source')!;
		references.addReference({ id: 'context', kind: 'debug', name: 'Captured context', resolve: async () => ({ name: 'Captured context', content: 'Current captured preview' }) });
		const current = editor.element.querySelector<HTMLButtonElement>('.ash-chat-attachment-source')!;
		assert.notEqual(retired, current);
		await waitFor(() => current.title.includes('Current captured preview'));
		finish({ name: 'Captured context', content: 'Retired captured preview' });
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		assert.match(current.title, /Current captured preview/u);
		assert.doesNotMatch(current.title, /Retired captured preview/u);
		assert.equal(retired.isConnected, false);
		assert.doesNotMatch(JSON.stringify(editor.getModel().getAllDecorations().map(decoration => decoration.options.hoverMessage)), /Retired captured preview/u);
	});

	test('a removed generic context cannot open a late snapshot', async () => {
		using resources = new DisposableStore();
		let complete!: (value: { name: string; content: string; }) => void;
		const pending = new Promise<{ name: string; content: string; }>(resolve => { complete = resolve; });
		let reads = 0;
		const { editor, references } = createControlComposer(resources, async () => { assert.fail('Retired snapshot opened'); });
		references.addReference({ id: 'context', kind: 'debug', name: 'Captured source', resolve: () => { reads++; return pending; } });
		editor.element.querySelector<HTMLButtonElement>('.ash-chat-attachment-source')!.click();
		await waitFor(() => reads === 1);
		editor.element.querySelector<HTMLButtonElement>('.ash-chat-attachment-remove')!.click();
		complete({ name: 'Captured source', content: 'Late snapshot' });
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		assert.equal(references.variables.length, 0);
	});

	test('a directory source action cannot also open a saved-content editor', async () => {
		using resources = new DisposableStore();
		const { editor, references, services } = createControlComposer(resources, async () => { assert.fail('Directory source opened a snapshot editor'); });
		const commands = services.get(ICommandService);
		// The command is deliberately asynchronous so the adapter receives its completed open event.
		const requests: unknown[] = [];
		const execute = commands.executeCommand;
		commands.executeCommand = async (...args: unknown[]) => { requests.push(args); return undefined as never; };
		resources.add(toDisposable(() => { commands.executeCommand = execute; }));
		const resource = URI.file('/workspace/src');
		references.addReference({ id: 'folder', kind: 'directory', name: 'src', resource, resolve: async () => ({ name: 'src', content: 'Directory listing' }) });
		editor.element.querySelector<HTMLButtonElement>('.ash-chat-code-reference-source')!.click();
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		assert.deepEqual(requests, [['revealInExplorer', resource]]);
	});
});

test('Deleting a focused session control leaves the reference at the text caret untouched', () => {
	using resources = new DisposableStore();
	const services = createChatInputServices(resources);
	const container = browserEnvironment.window.document.createElement('main');
	browserEnvironment.window.document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	using editor = services.createInstance(ChatInputEditor, { container, placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: new SlashCommandCatalog([], []), skills: new SkillSelectorCatalog() });
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	const file = references.addReference({ id: 'first', kind: 'file', name: 'first.ts', resolve: async () => ({ name: 'first.ts', content: 'File snapshot' }) });
	references.addReference({ id: 'second', kind: 'chatReference', name: 'Earlier design', resource: LocalChatSessionUri.forSession('previous', 'thread'), resolve: async () => ({ name: 'Earlier design', content: 'Conversation snapshot' }) });
	editor.setSelection({ anchor: file.reference!.start, active: file.reference!.start });
	const source = editor.element.querySelector<HTMLButtonElement>('.ash-chat-reference-attachment-source')!;
	source.focus();
	source.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
	assert.deepEqual(references.variables.map(reference => reference.name), ['first.ts']);
	editor.getModel().undo();
	assert.deepEqual(references.variables.map(reference => reference.name), ['first.ts', 'Earlier design']);
});

test('References constrain mouse, keyboard and API selections to whole model and visual boundaries', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using resources = new DisposableStore();
	const services = createChatInputServices(resources);
	using editor = services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []),
		skills: new SkillSelectorCatalog()
	});
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	editor.value = 'Before  after';
	editor.setSelection({ anchor: 7, active: 7 });
	const context = references.addReference({ id: 'file', kind: 'file', name: 'settings.json (14-15)', resource: URI.file('/settings.json'), resolve: async () => ({ name: 'settings.json', content: 'Saved text' }) });
	const { start, end } = context.reference!;
	const model = editor.getModel();
	const native = editor.codeEditor;
	const move = (offset: number, source: string) => native.setPosition(model.getPositionAt(offset), source);
	move(start + 2, 'mouse');
	assert.deepEqual(editor.getSelection(), { anchor: start, active: start });
	move(end - 2, 'mouse');
	assert.deepEqual(editor.getSelection(), { anchor: end, active: end });
	const view = native._getViewModel()!;
	assert.ok(view.getPrimaryCursorState().viewState.selection.isEmpty());
	assert.equal(view.getPrimaryCursorState().viewState.position.column, view.coordinatesConverter.convertModelPositionToViewPosition(model.getPositionAt(end), PositionAffinity.Right).column);
	move(start, 'api');
	move(start + 1, 'keyboard');
	assert.deepEqual(editor.getSelection(), { anchor: end, active: end });
	move(end - 1, 'keyboard');
	assert.deepEqual(editor.getSelection(), { anchor: start, active: start });
	for (const [anchor, active, expected] of [
		[start, start + 1, { anchor: start, active: end }],
		[end, end - 1, { anchor: end, active: start }],
		[start + 2, end - 2, { anchor: start, active: end }],
	] as const) {
		native.setSelection(Selection.fromPositions(model.getPositionAt(anchor), model.getPositionAt(active)), 'mouse');
		assert.deepEqual(editor.getSelection(), expected);
	}
	editor.insertText('replacement');
	assert.equal(editor.value, 'Before replacement after');
	assert.deepEqual(references.variables, []);
});

test('Reference icons borrow the file theme, refresh with it and leave non-file sources empty', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using resources = new DisposableStore();
	const services = resources.add(createChatInputServices(resources).createChild());
	using changed = new Emitter<void>();
	let version = 'first';
	services.registerInstance(IResourceIconRenderer, {
		_serviceBrand: undefined,
		onDidChangeResourceIcons: changed.event,
		getFileIconTheme: () => ({ ...noFileIconTheme, hasFileIcons: true }),
		renderFileIcon: (resource, container) => { container.dataset.fileIcon = `${resource.path}:${version}`; },
	});
	using editor = services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []),
		skills: new SkillSelectorCatalog()
	});
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	for (const [id, uri] of [['file', 'file:///workspace/settings.json'], ['output', 'output:/rust-analyzer'], ['debug', 'inmemory:/debug-console'], ['anonymous', 'inmemory:/console']] as const) {
		references.addReference({ id, kind: 'codeSelection', name: id, resource: URI.parse(uri), resolve: async () => ({ name: id, content: id }) });
	}
	const icons = () => [...editor.element.querySelectorAll<HTMLElement>('.ash-chat-code-reference-icon')];
	assert.equal(icons().length, 4);
	assert.equal(icons().filter(icon => icon.classList.contains('placeholder')).length, 3);
	assert.ok(icons().every(icon => icon.getAttribute('aria-hidden') === 'true' && !icon.querySelector('button')));
	assert.equal(editor.element.querySelector<HTMLElement>('[data-file-icon]')?.dataset.fileIcon, '/workspace/settings.json:first');
	version = 'second';
	changed.fire();
	assert.equal(editor.element.querySelector<HTMLElement>('[data-file-icon]')?.dataset.fileIcon, '/workspace/settings.json:second');
	assert.equal(editor.value, 'file output debug anonymous ');
	references.removeReference('file');
	assert.equal(icons().length, 3);
	assert.equal(editor.element.querySelector('[data-file-icon]'), null);
	await editor.getModel().undo();
	assert.equal(icons().length, 4);
	editor.dispose();
	changed.fire();
	assert.equal(dom.window.document.querySelector('.ash-chat-code-reference-icon'), null);
});

test('Reference previews shorten the shared snapshot without exposing output identities or changing submission', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	const services = createChatInputServices(editorServices);
	using editor = services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []),
		skills: new SkillSelectorCatalog()
	});
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	const resource = URI.parse('output:/language-server.rust-analyzer.internal-id#3,1-33,1');
	const text = Array.from({ length: 30 }, (_, index) => `Captured line ${index + 1}`).join('\n');
	const content = `Source: ${resource.toString()}\n\n${text}`;
	let acquisitions = 0;
	const entry = references.addReference({ id: 'selection', kind: 'codeSelection', name: 'rust-analyzer (3-32)', resource, resolve: async () => { acquisitions++; return { name: 'rust-analyzer (3-32)', content }; } });
	const hover = () => editor.getModel().getAllDecorations().find(decoration => decoration.options.description === 'chat-context-reference')?.options.hoverMessage as { value: string; } | undefined;
	await waitFor(() => hover()?.value.includes('Captured line 12') === true);
	assert.doesNotMatch(hover()!.value, /internal-id|output:\/|Captured line 13/u);
	assert.match(hover()!.value.replaceAll('&nbsp;', ' '), /Preview shortened/u);
	editor.setSelection({ anchor: 0, active: 0 });
	editor.insertText('Explain ');
	await waitFor(() => hover()?.value.includes('Captured line 12') === true);
	assert.equal((await entry.resolve()).content, content);
	assert.equal(acquisitions, 1);
});

test('Late reference previews cannot restore removed references or decorate another draft', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	const opened: string[] = [];
	const services = createChatInputServices(editorServices, async input => { opened.push(input.resource.toString()); });
	using editor = services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []),
		skills: new SkillSelectorCatalog()
	});
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	let finish!: (value: { name: string; content: string; }) => void;
	const pending = new Promise<{ name: string; content: string; }>(resolve => { finish = resolve; });
	references.addReference({ id: 'old', kind: 'codeSelection', name: 'old.ts (1)', resolve: () => pending });
	editor.setSelection({ anchor: 0, active: 0 });
	editor.element.querySelector('.stanza-editor-input')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
	references.removeReference('old');
	references.addReference({ id: 'new', kind: 'codeSelection', name: 'new.ts (1)', resolve: async () => ({ name: 'new.ts (1)', content: 'Current snapshot' }) });
	finish({ name: 'old.ts (1)', content: 'Retired snapshot' });
	await waitFor(() => editor.getModel().getAllDecorations().some(decoration => JSON.stringify(decoration.options.hoverMessage).includes('Current snapshot')));
	assert.equal(editor.getModel().getAllDecorations().filter(decoration => decoration.options.description === 'chat-context-reference').length, 1);
	assert.doesNotMatch(JSON.stringify(editor.getModel().getAllDecorations().map(decoration => decoration.options.hoverMessage)), /Retired snapshot/u);
	assert.deepEqual(opened, []);
});

test('Opening saved references isolates same-name snapshots and reuses the same snapshot tab', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	const opened: import('../../../../common/editor.js').IResourceEditorInput[] = [];
	const services = createChatInputServices(editorServices, async input => { opened.push(input); });
	using editor = services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []),
		skills: new SkillSelectorCatalog()
	});
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	for (const content of ['First saved version', 'Second saved version']) {
		references.addReference({ id: 'same-file', kind: 'file', name: 'same.ts', resource: URI.file('/same.ts'), resolve: async () => ({ name: 'same.ts', content }) });
	}
	const open = async (index: number, count: number): Promise<void> => {
		const offset = references.variables[index]!.reference!.start;
		editor.setSelection({ anchor: offset, active: offset });
		editor.element.querySelector('.stanza-editor-input')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
		await waitFor(() => opened.length === count);
	};
	await open(0, 1);
	await open(1, 2);
	await open(0, 3);
	assert.deepEqual(opened.map(input => input.initialText), ['First saved version', 'Second saved version', 'First saved version']);
	assert.notEqual(opened[0]!.resource.toString(), opened[1]!.resource.toString());
	assert.equal(opened[0]!.resource.toString(), opened[2]!.resource.toString());
	assert.ok(opened.every(input => input.readOnly && input.resource.scheme === 'chat-context-snapshot' && input.contentType === 'text/plain' && !input.showBreadcrumbs));
	assert.equal(references.variables.length, 2);
});

test('Inline code references track edits, atomic deletion, undo and redo in the real Chat editor', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	const services = createChatInputServices(editorServices);
	using editor = services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []),
		skills: new SkillSelectorCatalog()
	});
	using attachmentModel = new ChatAttachmentModel();
	using references = new ChatDynamicVariableModel(editor, attachmentModel);
	editor.value = 'Explain  please';
	editor.setSelection({ anchor: 8, active: 8 });
	references.addReference({ id: 'selection', kind: 'codeSelection', name: 'file.ts (6-9)', resolve: async () => ({ name: 'file.ts (6-9)', content: 'Unsaved code' }) });
	assert.equal(editor.value, 'Explain file.ts (6-9) please');
	assert.deepEqual(references.variables[0]?.reference, { start: 8, end: 21 });
	assert.equal(editor.getModel().getAllDecorations().filter(decoration => decoration.options.before?.replaceLength).length, 1);
	editor.setSelection({ anchor: 0, active: 0 });
	editor.insertText('First: ');
	assert.deepEqual(references.variables[0]?.reference, { start: 15, end: 28 });
	editor.setSelection({ anchor: 28, active: 28 });
	editor.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
	assert.equal(editor.value, 'First: Explain  please');
	assert.equal(references.variables.length, 0);
	assert.equal(attachmentModel.size, 0);
	await editor.getModel().undo();
	assert.equal(editor.value, 'First: Explain file.ts (6-9) please');
	assert.deepEqual(references.variables[0]?.reference, { start: 15, end: 28 });
	assert.equal((await references.variables[0]!.resolve()).content, 'Unsaved code');
	assert.equal(attachmentModel.size, 1);
	assert.equal(attachmentModel.attachments[0]!.resolve, references.variables[0]!.resolve);
	assert.equal(attachmentModel.attachments[0]!.reference, undefined);
	await editor.getModel().redo();
	assert.deepEqual(references.variables, []);
	assert.deepEqual(attachmentModel.attachments, []);
	// Typing the old label after deletion must not silently resurrect its code snapshot.
	editor.setSelection({ anchor: 15, active: 15 });
	editor.insertText('file.ts (6-9)');
	assert.deepEqual(references.variables, []);
});

test('Source updates project the canonical capture and revoked sources stay detached through undo', async () => {
	using resources = new DisposableStore();
	const { editor, references, attachmentModel } = createSnapshotComposer(resources);
	const capture = (name: string, content: string) => ({ id: 'app', kind: 'mcpApp', lifetime: 'source' as const, name, resolve: async () => ({ name, content }) });
	const original = capture('App', 'Initial App content');
	attachmentModel.addContext(original);
	assert.equal(attachmentModel.attachments[0], original);
	assert.equal(references.variables[0]!.resolve, original.resolve);
	const latest = capture('Current App', 'Updated App content');
	attachmentModel.addContext(latest);
	assert.equal(editor.value, 'Current App ');
	assert.equal(attachmentModel.attachments[0], latest);
	assert.equal(references.variables[0]!.resolve, latest.resolve);
	assert.equal((await references.variables[0]!.resolve()).content, 'Updated App content');
	await editor.getModel().undo();
	assert.equal(editor.value, 'App ');
	assert.equal(references.variables[0]!.name, 'App');
	assert.equal(references.variables[0]!.resolve, latest.resolve);
	assert.equal(attachmentModel.attachments[0], latest);
	await editor.getModel().redo();
	assert.equal(editor.value, 'Current App ');
	attachmentModel.delete(latest.id);
	assert.deepEqual(references.variables, []);
	assert.deepEqual(attachmentModel.attachments, []);
	await editor.getModel().undo();
	assert.deepEqual(references.variables, []);
	assert.deepEqual(attachmentModel.attachments, []);
});

test('Chat registers its focused editor for global commands and removes it on disposal', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	const services = createChatInputServices(editorServices);
	const editors = services.get(ICodeEditorService);
	const decorationTypes = editors.listDecorationTypes();
	const lifecycle: string[] = [];
	using willCreate = editors.onWillCreateCodeEditor(() => lifecycle.push('will'));
	using added = editors.onCodeEditorAdd(() => lifecycle.push('add'));
	using removed = editors.onCodeEditorRemove(() => lifecycle.push('remove'));
	using editor = services.createInstance(ChatInputEditor, { container: requiredElement<HTMLElement>(dom.window.document, 'main'), placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: new SlashCommandCatalog(DesktopSlashCommands, []), skills: new SkillSelectorCatalog() });
	assert.ok(editors.listDecorationTypes().includes(dynamicVariableDecorationType));
	editor.value = 'message';
	editor.focus();
	assert.equal(editors.listCodeEditors().length, 1);
	assert.deepEqual(lifecycle, ['will', 'add']);
	assert.equal(editor.element.querySelectorAll('.stanza-editor-completion').length, 1);
	const inputFont = editor.element.querySelector<HTMLElement>('.stanza-editor')!.style;
	assert.equal(inputFont.fontSize, '13px');
	assert.equal(inputFont.lineHeight, '20px');
	assert.doesNotMatch(inputFont.fontFamily.split(', monospace')[0]!, /^Menlo/u);
	assert.strictEqual(editors.getFocusedCodeEditor(), editors.listCodeEditors()[0]);
	await services.invokeFunction(accessor => SelectAllCommand.runCommand(accessor, undefined));
	assert.deepEqual(editors.getFocusedCodeEditor()?.getSelection(), new Selection(1, 1, 1, 8));
	editor.dispose();
	assert.deepEqual(editors.listDecorationTypes(), decorationTypes);
	assert.equal(editors.listCodeEditors().length, 0);
	assert.deepEqual(lifecycle, ['will', 'add', 'remove']);
});

test('replaying an empty chat context does not force editor measurement', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	const services = createChatInputServices(editorServices);
	using editor = services.createInstance(ChatInputEditor, { container: requiredElement<HTMLElement>(dom.window.document, 'main'), placeholder: 'Ask Ash', ariaLabel: 'Chat message' });
	let reads = 0;
	Object.defineProperty(editor.element, 'clientWidth', { get() { reads++; return 480; } });
	editor.renderContextReferences([], () => { });
	editor.renderContextReferences([], () => { });
	assert.equal(reads, 0);
	editor.layout();
	assert.ok(reads > 0);
});

test('Chat typography updates preserve the draft and selection, resize the input, and reset independently of file fonts', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	const services = createChatInputServices(editorServices);
	const configuration = services.get(IConfigurationService);
	using editor = services.createInstance(ChatInputEditor, { container: requiredElement<HTMLElement>(dom.window.document, 'main'), placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: new SlashCommandCatalog(DesktopSlashCommands, []), skills: new SkillSelectorCatalog() });
	Object.defineProperty(editor.element, 'clientWidth', { value: 480 });
	editor.layout();
	editor.value = Array.from({ length: 6 }, (_, index) => `Line ${index + 1}`).join('\n');
	const codeEditor = services.get(ICodeEditorService).listCodeEditors()[0]!;
	codeEditor.setSelection(new Selection(2, 2, 3, 3));
	const selection = codeEditor.getSelection();
	const draft = editor.value;
	const font = editor.element.querySelector<HTMLElement>('.stanza-editor')!.style;
	const family = font.fontFamily;
	await waitFor(() => editor.element.style.height === '120px');
	await configuration.updateValue(ChatInputConfiguration.fontFamily, 'Arial');
	await configuration.updateValue(ChatInputConfiguration.fontSize, 18);
	await configuration.updateValue(ChatInputConfiguration.lineHeight, 30);
	await waitFor(() => editor.element.style.height === '180px');
	assert.match(font.fontFamily, /^Arial,/u);
	assert.equal(font.fontSize, '18px');
	assert.equal(font.lineHeight, '30px');
	assert.equal(editor.value, draft);
	assert.deepEqual(codeEditor.getSelection(), selection);
	await assert.rejects(configuration.updateValue(ChatInputConfiguration.fontFamily, 'Arial\nMenlo'));
	await assert.rejects(configuration.updateValue(ChatInputConfiguration.fontSize, 7));
	await assert.rejects(configuration.updateValue(ChatInputConfiguration.lineHeight, 7));
	await configuration.updateValue(ChatInputConfiguration.lineHeight, 0);
	assert.equal(font.lineHeight, '27px');
	for (const key of Object.values(ChatInputConfiguration)) await configuration.updateValue(key, undefined);
	await waitFor(() => editor.element.style.height === '120px');
	assert.equal(font.fontFamily, family);
	assert.equal(font.fontSize, '13px');
	assert.equal(font.lineHeight, '20px');
	editor.dispose();
	await configuration.updateValue(ChatInputConfiguration.fontSize, 16);
	assert.equal(services.get(ICodeEditorService).listCodeEditors().length, 0);
});

test('Chat completion providers use one-based editor positions and ranges', async () => {
	const slashCommands = new SlashCommandCatalog(DesktopSlashCommands, []);
	using slashModel = new TextModel('/ne');
	const slashPosition = new Position(1, 4);
	const slashResult = await createChatCommandCompletionProvider(slashCommands).provideCompletionItems(slashModel, slashPosition, { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(slashResult?.suggestions[0]?.range, new Range(1, 1, 1, 4));

	const skills = new SkillSelectorCatalog();
	skills.setSkills([{
		name: 'commit',
		description: 'Draft a commit message',
		source: 'user',
		skill: { id: { source: 'user:skill-source:test', name: 'commit' }, version: { type: 'pinnedDigest', digest: 'sha256:commit' } },
	}]);
	using skillModel = new TextModel('first line\nuse $com here');
	const skillPosition = new Position(2, 9);
	const skillResult = await createChatSkillCompletionProvider(skills).provideCompletionItems(skillModel, skillPosition, { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(skillResult?.suggestions[0]?.range, new Range(2, 5, 2, 10));
});

test('Chat slash provider finds description text without preselecting it', async () => {
	const catalog = new SlashCommandCatalog([], [
		{ name: 'doctor', description: 'Inspect workspace health', argumentMode: 'none' },
		{ name: 'config', description: 'Open workspace settings', argumentMode: 'none' },
	]);
	using model = new TextModel('/workspace');
	const result = await createChatCommandCompletionProvider(catalog).provideCompletionItems(model, new Position(1, 11), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(result?.suggestions.map(item => [item.label, item.preselect, item.detailMatchIndices]), [
		['config', false, [5, 6, 7, 8, 9, 10, 11, 12, 13]],
		['doctor', false, [8, 9, 10, 11, 12, 13, 14, 15, 16]],
	]);
});

test('Chat input leaves Enter to IME composition until the next send gesture', () => {
	using resources = new DisposableStore();
	const { editor } = createSnapshotComposer(resources);
	editor.value = 'Draft';
	editor.focus();
	const input = requiredElement<HTMLTextAreaElement>(editor.element, '.stanza-editor-input');
	const targetWindow = input.ownerDocument.defaultView!;
	const submissions: string[] = [];
	resources.add(editor.onDidSubmit(() => submissions.push(editor.value)));

	input.dispatchEvent(new targetWindow.CompositionEvent('compositionstart', { bubbles: true }));
	assert.equal(editor.codeEditor.inComposition, true);
	const confirm = new targetWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
	input.dispatchEvent(confirm);
	assert.equal(confirm.defaultPrevented, false);
	assert.deepEqual(submissions, []);

	input.setRangeText('你好', input.selectionStart, input.selectionEnd, 'end');
	input.dispatchEvent(new targetWindow.CompositionEvent('compositionend', { bubbles: true, data: '你好' }));
	assert.equal(editor.codeEditor.inComposition, false);
	assert.equal(editor.value, 'Draft你好');
	const imeConfirm = new targetWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true });
	input.dispatchEvent(imeConfirm);
	assert.equal(imeConfirm.defaultPrevented, false);
	assert.deepEqual(submissions, []);

	input.dispatchEvent(new targetWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, shiftKey: true }));
	assert.deepEqual(submissions, []);
	const send = new targetWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
	input.dispatchEvent(send);
	assert.equal(send.defaultPrevented, true);
	assert.deepEqual(submissions, ['Draft你好']);
});

test('Chat input completes slash commands before submitting', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement<HTMLElement>(dom.window.document, 'main');
	using editorServices = new DisposableStore();
	using editor = createChatInputServices(editorServices).createInstance(ChatInputEditor, { container, placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: new SlashCommandCatalog(DesktopSlashCommands, []), skills: new SkillSelectorCatalog() });
	let submissions = 0;
	using submitListener = editor.onDidSubmit(() => submissions += 1);
	const input = requiredElement<HTMLTextAreaElement>(editor.element, '.stanza-editor-input');
	editor.focus();

	input.dispatchEvent(beforeInputEvent(dom.window, '/'));
	assert.equal(editor.value, '/');
	await waitFor(() => completionLabels(editor.element).includes('config'));
	for (const command of ['new', 'config']) assert.ok(completionLabels(editor.element).includes(command));
	assert.ok(!completionLabels(editor.element).includes('history'));
	assert.equal(editor.element.querySelector('.stanza-editor-line-number'), null);

	input.dispatchEvent(beforeInputEvent(dom.window, 'n'));
	await waitFor(() => completionLabels(editor.element).length === 1);
	assert.deepEqual(completionLabels(editor.element), ['new']);

	const accept = keyboardEvent(dom.window, 'Enter');
	input.dispatchEvent(accept);
	assert.equal(accept.defaultPrevented, true);
	assert.equal(editor.value, '/new ');
	assert.equal(submissions, 0);

	const submit = keyboardEvent(dom.window, 'Enter');
	input.dispatchEvent(submit);
	assert.equal(submit.defaultPrevented, true);
	assert.equal(submissions, 1);
	dom.window.close();
});

test('Chat input shows a missing-character match without choosing it', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	using editor = createChatInputServices(editorServices).createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog(DesktopSlashCommands, []),
		skills: new SkillSelectorCatalog(),
	});
	let submissions = 0;
	using submitListener = editor.onDidSubmit(() => submissions += 1);
	const input = requiredElement<HTMLTextAreaElement>(editor.element, '.stanza-editor-input');
	editor.focus();
	input.dispatchEvent(beforeInputEvent(dom.window, '/'));
	await waitFor(() => completionLabels(editor.element).includes('config'));
	for (const character of 'cofig') {
		input.dispatchEvent(beforeInputEvent(dom.window, character));
	}

	assert.equal(editor.value, '/cofig');
	await waitFor(() => completionLabels(editor.element).length > 0);
	assert.deepEqual(completionLabels(editor.element), ['config']);
	assert.equal(editor.element.querySelector('.stanza-editor-completion-option.focused'), null);
	assert.deepEqual([...editor.element.querySelectorAll('.stanza-editor-completion-label .ash-icon-label-highlight')].map(element => element.textContent).join(''), 'cofig');
	assert.equal(submissions, 0);

	const navigate = keyboardEvent(dom.window, 'ArrowDown');
	input.dispatchEvent(navigate);
	assert.equal(navigate.defaultPrevented, true);
	assert.equal(editor.element.querySelector('.stanza-editor-completion-option.focused .stanza-editor-completion-label')?.textContent, 'config');
	const accept = keyboardEvent(dom.window, 'Enter');
	input.dispatchEvent(accept);
	assert.equal(accept.defaultPrevented, true);
	assert.equal(editor.value, '/config ');
	assert.equal(submissions, 0);
	dom.window.close();
});

test('Chat input emphasizes a description-only command match', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using editorServices = new DisposableStore();
	using editor = createChatInputServices(editorServices).createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash',
		ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog(DesktopSlashCommands, []),
		skills: new SkillSelectorCatalog(),
	});
	const input = requiredElement<HTMLTextAreaElement>(editor.element, '.stanza-editor-input');
	editor.focus();
	input.dispatchEvent(beforeInputEvent(dom.window, '/'));
	await waitFor(() => completionLabels(editor.element).includes('config'));
	for (const character of 'settings') input.dispatchEvent(beforeInputEvent(dom.window, character));
	await waitFor(() => completionLabels(editor.element).includes('config'));
	assert.deepEqual(completionLabels(editor.element), ['config']);
	assert.equal(editor.element.querySelector('.stanza-editor-completion-option.focused'), null);
	assert.deepEqual([...editor.element.querySelectorAll('.stanza-editor-completion-detail .ash-icon-label-highlight')].map(element => element.textContent).join(''), 'settings');
	dom.window.close();
});

test('Chat input lists Skills on `$` and waits for a choice before accepting with Enter', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement<HTMLElement>(dom.window.document, 'main');
	const catalog = new SlashCommandCatalog(DesktopSlashCommands, []);
	const skills = new SkillSelectorCatalog();
	using editorServices = new DisposableStore();
	const services = createChatInputServices(editorServices);
	const options = { container, placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: catalog, skills };
	using editor = services.createInstance(ChatInputEditor, options);
	let submissions = 0;
	using submitListener = editor.onDidSubmit(() => submissions++);
	skills.setSkills([{
		name: 'commit',
		description: 'Draft a commit message',
		source: 'user',
		skill: { id: { source: 'user:skill-source:test', name: 'commit' }, version: { type: 'pinnedDigest', digest: 'sha256:commit' } },
	}]);
	const input = requiredElement<HTMLTextAreaElement>(editor.element, '.stanza-editor-input');
	editor.focus();

	input.dispatchEvent(beforeInputEvent(dom.window, '$'));
	await waitFor(() => completionLabels(editor.element).length === 1);

	assert.deepEqual(completionLabels(editor.element), ['$commit']);
	input.dispatchEvent(keyboardEvent(dom.window, 'Enter'));
	assert.equal(editor.value, '$');
	assert.equal(submissions, 0);
	assert.deepEqual(completionLabels(editor.element), ['$commit']);
	input.dispatchEvent(keyboardEvent(dom.window, 'ArrowDown'));
	const accept = keyboardEvent(dom.window, 'Enter');
	input.dispatchEvent(accept);
	assert.equal(editor.value, '$commit ');
	assert.equal(submissions, 0);
});

test('Chat command completion replaces the whole command and preserves arguments', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	using domCleanup = { [Symbol.dispose]: () => dom.window.close() };
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement<HTMLElement>(dom.window.document, 'main');
	using editorServices = new DisposableStore();
	const services = createChatInputServices(editorServices);
	using editor = services.createInstance(ChatInputEditor, { container, placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: new SlashCommandCatalog(DesktopSlashCommands, []), skills: new SkillSelectorCatalog() });
	Object.defineProperty(editor.element, 'clientWidth', { value: 480 });
	editor.layout();
	editor.value = '/config argument';
	editor.focus();
	const input = requiredElement<HTMLElement>(editor.element, '.stanza-editor-input');
	input.dispatchEvent(keyboardEvent(dom.window, 'Home'));
	for (let index = 0; index < 3; index++) {
		input.dispatchEvent(keyboardEvent(dom.window, 'ArrowRight'));
	}
	await services.get(ICommandService).executeCommand('editor.action.triggerSuggest');
	await waitFor(() => completionLabels(editor.element)[0] === 'config');
	assert.equal(editor.element.querySelector('.stanza-editor-completion-option.focused .stanza-editor-completion-label')?.textContent, 'config');
	input.dispatchEvent(keyboardEvent(dom.window, 'Enter'));
	assert.equal(editor.value, '/config argument');
});

test('Command hints follow catalog updates without entering the draft or undo history', async () => {
	using resources = new DisposableStore();
	const dom = new JSDOM('<!doctype html><body><main></main></body>', { pretendToBeVisual: true });
	resources.add(toDisposable(() => dom.window.close()));
	resources.add(setARIAContainer(dom.window.document.body));
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const catalog = new SlashCommandCatalog([], [{ name: 'review', description: 'Review code', argumentMode: 'optional', argumentHint: '<path>' }]);
	const editor = resources.add(createChatInputServices(resources).createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'), placeholder: 'Ask Ash', ariaLabel: 'Chat message',
		slashCommands: catalog, skills: new SkillSelectorCatalog(),
	}));
	Object.defineProperty(editor.element, 'clientWidth', { value: 480 });
	editor.layout();
	const hints = () => editor.getModel().getAllDecorations()
		.filter(decoration => decoration.options.description === 'inputEditorCommandArgumentHint')
		.map(decoration => decoration.options.after?.content);
	const input = requiredElement<HTMLElement>(editor.element, '.stanza-editor-input');
	let submissions = 0;
	resources.add(editor.onDidSubmit(() => submissions++));
	editor.focus();
	input.dispatchEvent(beforeInputEvent(dom.window, '/'));
	await waitFor(() => completionLabels(editor.element).includes('review'));
	for (const character of 'rev') input.dispatchEvent(beforeInputEvent(dom.window, character));
	await waitFor(() => completionLabels(editor.element).includes('review'));
	input.dispatchEvent(keyboardEvent(dom.window, 'Enter'));
	assert.equal(editor.value, '/review ');
	assert.equal(submissions, 0);
	assert.deepEqual(hints(), ['<path>']);
	const selection = editor.getSelection();
	catalog.setServerCommands([{ name: 'review', description: 'Review code', argumentMode: 'optional', argumentHint: '<revision>' }]);
	assert.deepEqual(hints(), ['<revision>']);
	assert.deepEqual(editor.getSelection(), selection);
	input.dispatchEvent(beforeInputEvent(dom.window, 'x'));
	assert.equal(editor.value, '/review x');
	assert.deepEqual(hints(), []);
	editor.getModel().undo();
	assert.equal(editor.value, '/review ');
	assert.deepEqual(hints(), ['<revision>']);
	editor.setReadOnly(true);
	assert.deepEqual(hints(), []);
	editor.setReadOnly(false);
	assert.deepEqual(hints(), ['<revision>']);
	for (const value of ['/review  ', '/review\t', '/review \n', 'text /review ']) {
		editor.value = value;
		assert.deepEqual(hints(), [], value);
	}
	editor.value = '\n  /review ';
	assert.deepEqual(hints(), ['<revision>']);
	catalog.setServerCommands([]);
	assert.deepEqual(hints(), []);
	editor.dispose();
	catalog.setServerCommands([{ name: 'review', description: 'Review code', argumentMode: 'optional', argumentHint: 'Retired editor' }]);
});

test('Command completion searches after empty results, accepts an alias and cancels the previous query', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using resources = new DisposableStore();
	resources.add(toDisposable(() => dom.window.close()));
	const catalog = new SlashCommandCatalog([], []);
	const seen: string[] = [];
	const pending = new DeferredPromise<string[]>();
	let cancelled = false;
	catalog.setClientCommands([{
		command: 'pick', detail: 'Pick', parameters: [
			{ name: 'country', required: true },
			{
				name: 'city', choices: {
					search: async (query, params, token) => {
						seen.push(params.country + '/' + query);
						if (query === 'H') {
							using listener = token.onCancellationRequested(() => { cancelled = true; });
							return await pending.p;
						}
						return query === 'Hz' ? ['杭州'] : [];
					}
				}
			},
		]
	}]);
	using editor = createChatInputServices(resources).createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'),
		placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: catalog,
	});
	const input = requiredElement<HTMLTextAreaElement>(editor.element, '.stanza-editor-input');
	editor.focus();
	const type = (value: string) => input.dispatchEvent(beforeInputEvent(dom.window, value));
	for (const character of '/pick CN ') type(character);
	await waitFor(() => seen.includes('CN/'));
	assert.deepEqual(completionLabels(editor.element), []);
	type('H');
	await waitFor(() => seen.includes('CN/H'));
	type('z');
	await waitFor(() => completionLabels(editor.element).includes('杭州'));
	assert.equal(cancelled, true);
	await pending.complete(['Late']);
	assert.deepEqual(completionLabels(editor.element), ['杭州']);
	input.dispatchEvent(keyboardEvent(dom.window, 'Enter'));
	assert.equal(editor.value, '/pick CN 杭州');
});

test('Command completion filters dynamic choices locally and cancels stale requests', async () => {
	using resources = new DisposableStore();
	const composer = createSnapshotComposer(resources);
	const catalog = new SlashCommandCatalog([], []);
	const seen: string[] = [];
	const pending = new DeferredPromise<string[]>();
	using source = new CancellationTokenSource();
	catalog.setClientCommands([{
		command: 'pick', detail: 'Pick', parameters: [
			{ name: 'region', choices: () => { throw new Error('Unexpected earlier provider call'); } },
			{ name: 'kind' },
			{
				name: 'place', choices: async (params, token) => {
					seen.push(params.region);
					if (params.region === 'slow') {
						assert.equal(token, source.token);
						return pending.p;
					}
					return params.region === 'north' ? ['Park Lane', 'Hill'] : ['Bay'];
				}
			},
		]
	}]);
	const provider = createChatCommandCompletionProvider(catalog);
	const complete = async (value: string, refresh = false, token = CancellationToken.None) => {
		composer.editor.value = value;
		const model = composer.editor.getModel();
		const result = await provider.provideCompletionItems(model, model.getPositionAt(value.length),
			refresh ? { triggerKind: CompletionTriggerKind.TriggerForIncompleteCompletions } : { triggerKind: CompletionTriggerKind.Invoke }, token);
		return result?.suggestions.map(item => item.insertText);
	};
	assert.deepEqual(await complete('/pick north city '), ['"Park Lane"', 'Hill']);
	assert.deepEqual(await complete('/pick north city Pa', true), ['"Park Lane"']);
	assert.deepEqual(seen, ['north']);
	assert.deepEqual(await complete('/pick west city ', true), ['Bay']);
	const stale = complete('/pick slow city ', false, source.token);
	source.cancel();
	assert.deepEqual(await complete('/pick north city '), ['"Park Lane"', 'Hill']);
	await pending.complete(['Late']);
	assert.deepEqual(await stale, []);
	assert.deepEqual(seen, ['north', 'west', 'slow', 'north']);
});

test('Command completion respects whitespace trimmed by submission and rejects leading message text', async () => {
	using resources = new DisposableStore();
	const composer = createSnapshotComposer(resources);
	const catalog = new SlashCommandCatalog(DesktopSlashCommands, []);
	const provider = createChatCommandCompletionProvider(catalog);
	for (const [text, cursor, expected] of [
		['  /ne', 5, '  /new '], ['\n\t/ne', 5, '\n\t/new '], ['\n  /ne', 6, '\n  /new '],
		['  /neExisting draft', 5, '  /new Existing draft'], ['  /Existing draft', 3, '  /new Existing draft'],
	] as const) {
		composer.editor.value = text;
		const model = composer.editor.getModel();
		const position = model.getPositionAt(cursor);
		const result = await provider.provideCompletionItems(model, position, { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
		const command = result?.suggestions.find(item => item.insertText === '/new ');
		assert.ok(command);
		composer.editor.codeEditor.executeEdits('completion', [{ range: command.range, text: command.insertText }]);
		assert.equal(composer.editor.value, expected);
	}
	composer.editor.value = 'Message\n/ne';
	const result = await provider.provideCompletionItems(composer.editor.getModel(), new Position(2, 4), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(result?.suggestions, []);
});

test('Skill completion consumes its existing separator while preserving following text', async () => {
	using resources = new DisposableStore();
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	resources.add(toDisposable(() => dom.window.close()));
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const services = createChatInputServices(resources);
	const skills = new SkillSelectorCatalog();
	skills.setSkills([{
		name: 'commit', description: 'Commit changes', source: 'user',
		skill: { id: { source: 'user:skill-source:test', name: 'commit' }, version: { type: 'pinnedDigest', digest: 'sha256:commit' } },
	}]);
	const editor = resources.add(services.createInstance(ChatInputEditor, {
		container: requiredElement<HTMLElement>(dom.window.document, 'main'), placeholder: 'Ask Ash', ariaLabel: 'Chat message',
		slashCommands: new SlashCommandCatalog([], []), skills,
	}));
	editor.value = 'Use $com next';
	editor.focus();
	editor.setSelection({ anchor: 8, active: 8 });
	await services.get(ICommandService).executeCommand('editor.action.triggerSuggest');
	await waitFor(() => completionLabels(editor.element).includes('$commit'));
	requiredElement<HTMLElement>(editor.element, '.stanza-editor-input').dispatchEvent(keyboardEvent(dom.window, 'Enter'));
	assert.equal(editor.value, 'Use $commit next');
});

test('Session link detection uses its captured snapshot and leaves nested, malformed and non-Chat links alone', () => {
	using unregistered = new InstantiationService();
	assert.throws(() => unregistered.createInstance(ChatInputSessionLinkProvider), /Unknown service/);
	using resources = new DisposableStore();
	const composer = createSnapshotComposer(resources);
	const model = composer.editor.getModel();
	const features = composer.services.get(ILanguageFeaturesService);
	const provider = features.linkProvider.ordered(model).find(provider => provider instanceof ChatInputSessionLinkProvider)!;
	assert.ok(provider);
	const menu = MenusRegistry.getMenuItems(MenuId.CommandPalette).find(item => 'command' in item && item.command.id === 'editor.action.openLink')!;
	const context = composer.services.get(IContextKeyService);
	const enabled = ChatContextKeys.enabled.bindTo(context);
	enabled.set(false);
	assert.equal(context.contextMatchesRules(menu.when), false);
	enabled.set(true);
	// Opening the Command Palette moves focus out of the message; the action must remain discoverable.
	ChatContextKeys.inChatInput.bindTo(context).set(false);
	assert.equal(context.contextMatchesRules(menu.when), true);
	const target = buildOpenSessionLinkUri('session / &', 'thread? =', 'local').toString();
	composer.editor.value = `(${target})\nhttps://example.test/?next=${target}\nprefix${target}\n${target}&threadId=forged\n${target}#fragment\n${target}\n"${target}"`;
	const cancellation = new CancellationTokenSource();
	const request = createLanguageFeatureRequest(model, model.getLanguageId(), cancellation.token);
	const captured = provider.provideLinks(request.model, cancellation.token).links;
	composer.editor.value = 'Changed after the request';
	assert.deepEqual(captured, [
		{ range: new Range(1, 2, 1, target.length + 2), url: target, tooltip: 'Open session' },
		{ range: new Range(6, 1, 6, target.length + 1), url: target, tooltip: 'Open session' },
		{ range: new Range(7, 2, 7, target.length + 2), url: target, tooltip: 'Open session' },
	]);
	cancellation.cancel();
	assert.deepEqual(provider.provideLinks(request.model, cancellation.token).links, []);
	using file = new TextModel(target, { languageId: 'typescript' });
	assert.ok(!features.linkProvider.ordered(file).includes(provider));
	provider.dispose();
	assert.ok(!features.linkProvider.ordered(model).includes(provider));
	assert.ok(!MenusRegistry.getMenuItems(MenuId.CommandPalette).includes(menu));
});

test('Chat input starts with two lines and grows and shrinks with content', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const container = requiredElement<HTMLElement>(dom.window.document, 'main');
	using editorServices = new DisposableStore();
	using editor = createChatInputServices(editorServices).createInstance(ChatInputEditor, { container, placeholder: 'Ask Ash', ariaLabel: 'Chat message', slashCommands: new SlashCommandCatalog(DesktopSlashCommands, []), skills: new SkillSelectorCatalog() });
	Object.defineProperty(editor.element, 'clientWidth', { value: 480 });
	editor.layout();

	assert.equal(editor.element.style.height, '40px');
	editor.value = 'First line\nSecond line';
	await waitFor(() => editor.element.style.height === '40px');
	editor.value += '\nThird line';
	await waitFor(() => editor.element.style.height === '60px');
	editor.value = Array.from({ length: 12 }, (_, index) => `Line ${index + 1}`).join('\n');
	await waitFor(() => editor.element.style.height === '240px');
	editor.value = Array.from({ length: 50 }, (_, index) => `Line ${index + 1}`).join('\n');
	await waitFor(() => editor.element.style.height === '314px');
	editor.value = '';
	await waitFor(() => editor.element.style.height === '40px');
	dom.window.close();
});

function completionLabels(root: ParentNode): string[] {
	return [...root.querySelectorAll<HTMLElement>('.stanza-editor-completion-label')].map(element => element.textContent ?? '');
}

function beforeInputEvent(targetWindow: typeof browserEnvironment.window, data: string | null, inputType = 'insertText'): InputEvent {
	return new targetWindow.InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data }) as unknown as InputEvent;
}

function keyboardEvent(targetWindow: typeof browserEnvironment.window, key: string): KeyboardEvent {
	return new targetWindow.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }) as unknown as KeyboardEvent;
}

async function waitFor(predicate: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 30; attempt += 1) {
		if (predicate()) return;
		await new Promise<void>(resolve => setTimeout(resolve, 0));
	}
	assert.fail('Timed out waiting for Chat input state');
}

function requiredElement<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
	const element = root.querySelector<T>(selector);
	assert.ok(element);
	return element;
}

// Embedded editors exercise the same admitted feature batch as the product host.
const { getEditorFeatures } = await import('../../../../../editor/browser/editorFeatures.js');
const { EditorExtensionsRegistry } = await import('../../../../../editor/browser/editorExtensions.js');
let editorFeatures: import('../../../../../base/common/lifecycle.js').IDisposable;
setup(() => { editorFeatures = EditorExtensionsRegistry.registerEditorFeatures(getEditorFeatures()); });
teardown(() => editorFeatures.dispose());

function createChatInputServices(
	resources: DisposableStore,
	openEditor: import('../../../../services/editor/common/editorService.js').IEditorService['openEditor'] = async () => { },
	openConversation: import('../../../../services/chat/common/chatSessionNavigationService.js').IChatSessionNavigationService['openConversation'] = async () => { throw new Error('Unexpected conversation navigation'); },
): ReturnType<typeof createCodeEditorServices> {
	const services = createCodeEditorServices(resources);
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor, focusActiveEditor() { } });
	services.registerInstance(IResourceIconRenderer, { _serviceBrand: undefined, onDidChangeResourceIcons: AshEvent.None, getFileIconTheme: () => noFileIconTheme, renderFileIcon() { } });
	services.registerInstance(IChatSessionNavigationService, {
		_serviceBrand: undefined,
		createNewConversation: () => { throw new Error('Unexpected draft creation'); },
		revision: 0,
		getConversations: () => [],
		getActiveConversation: () => undefined,
		appendToActiveDraft() { throw new Error('Unexpected draft handoff'); },
		captureActiveDraft: async () => undefined,
		openConversation,
		startVoiceConversation: async () => { throw new Error('Unexpected voice start'); },
	});
	resources.add(services.createInstance(ChatReferenceAttachmentWidgetContribution));
	resources.add(services.createInstance(ChatInputSessionLinkProvider));
	return services;
}

suite('Chat command hint browser behavior', () => {
	const browser = useBrowserTests();
	test('Slash completion follows the composer with a gap and waits for a choice on a bare slash', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 360, height: 240 });
		await page.goto('/chatInput.html?inlineCode=1&locale=zh-CN&theme=light');
		await page.evaluate(() => window.ashChatInputIntegration.setSlashCommands(
			Array.from({ length: 30 }, (_, index) => ({ name: `review-${index}`, description: 'Review code', argumentMode: 'none' })),
		));
		const message = page.getByRole('textbox', { name: 'Chat message', exact: true });
		const composer = page.locator('.ash-chat-input-container').filter({ has: message });
		const popup = page.locator('.stanza-editor-completion.visible');
		await composer.evaluate(element => {
			Object.assign(element.style, { position: 'fixed', bottom: '12.5px', left: '4px', width: '340px' });
		});
		await message.pressSequentially('/');
		await expect(popup).toBeVisible();
		await expect(popup).toHaveCSS('border-bottom-left-radius', '12px');
		await expect(popup).toHaveCSS('border-top-right-radius', '12px');
		const listbox = popup.locator('.ash-list-scrollable .ash-scrollbar-viewport').getByRole('listbox');
		await expect(listbox).toBeVisible();
		await expect(message).toHaveAttribute('aria-controls', (await listbox.getAttribute('id'))!);
		await expect(listbox.getByRole('option', { selected: true })).toHaveCount(0);
		await expect(message).not.toHaveAttribute('aria-activedescendant', /.+/);
		await message.press('Enter');
		await expect(popup).toBeVisible();
		assert.equal(await page.evaluate(() => window.ashChatInputIntegration.dropState().text), '/');
		await expect(page.getByRole('status', { name: 'Submission' })).toBeEmpty();
		await message.press('ArrowDown');
		const highlightedItem = listbox.getByRole('option', { selected: true }).locator('.stanza-editor-completion-item');
		await expect(highlightedItem).toHaveCSS('height', '32px');
		const highlightInsets = () => highlightedItem.evaluate(item => {
			const list = item.closest('.ash-list')!;
			const viewport = list.getBoundingClientRect();
			const highlight = item.getBoundingClientRect();
			const scrollbar = parseFloat(getComputedStyle(list).getPropertyValue('--ash-list-scrollbar-inset'));
			return { left: highlight.left - viewport.left, right: viewport.right - highlight.right - scrollbar };
		});
		await expect(highlightedItem).toHaveCSS('border-radius', '8px');
		await expect.poll(highlightInsets).toEqual({ left: 4, right: 4 });
		const firstOption = listbox.getByRole('option').first();
		await expect(firstOption.locator('.ash-icon')).toBeVisible();
		await expect(firstOption.locator('.ash-icon')).toHaveAttribute('aria-hidden', 'true');
		const commandLayout = await firstOption.locator('.stanza-editor-completion-label').evaluate(label => {
			const row = label.parentElement!;
			const icon = row.querySelector('.ash-icon')!;
			const detail = row.querySelector('.stanza-editor-completion-detail')!;
			return {
				inset: icon.getBoundingClientRect().left - row.getBoundingClientRect().left - parseFloat(getComputedStyle(row).paddingLeft),
				iconGap: label.getBoundingClientRect().left - icon.getBoundingClientRect().right,
				gap: detail.getBoundingClientRect().left - label.getBoundingClientRect().right,
				padding: getComputedStyle(row.closest('.stanza-editor-completion')!).paddingBlock,
			};
		});
		expect(commandLayout).toEqual({ inset: 0, iconGap: 8, gap: 8, padding: '4px' });
		const secondOption = listbox.getByRole('option').nth(1);
		const secondOptionId = (await secondOption.getAttribute('id'))!;
		const secondItem = secondOption.locator('.stanza-editor-completion-item');
		const restingBackground = await secondItem.evaluate(item => getComputedStyle(item).backgroundColor);
		await secondOption.hover();
		await expect(listbox.getByRole('option', { selected: true })).toHaveAttribute('id', secondOptionId);
		await expect(message).toHaveAttribute('aria-activedescendant', secondOptionId);
		await expect(secondItem).not.toHaveCSS('background-color', restingBackground);
		await message.press('ArrowDown');
		const thirdOptionId = (await listbox.getByRole('option').nth(2).getAttribute('id'))!;
		await expect(listbox.getByRole('option', { selected: true })).toHaveAttribute('id', thirdOptionId);
		await expect(secondItem).toHaveCSS('background-color', restingBackground);
		await expect(secondOption).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await page.mouse.move(0, 0);

		const bounds = () => popup.evaluate(element => {
			const list = element.getBoundingClientRect();
			const form = element.closest('.ash-chat-input-container')!;
			const composer = form.getBoundingClientRect();
			const viewport = element.querySelector('.ash-scrollbar-viewport')!;
			return {
				fits: list.top >= 0 && list.bottom <= innerHeight && list.left >= 0 && list.right <= innerWidth,
				fillsComposer: Math.abs(list.left - composer.left) < 1 && Math.abs(list.right - composer.right) < 1,
				above: Math.abs(list.bottom + 8 - composer.top) < 0.05,
				below: Math.abs(list.top - 8 - composer.bottom) < 0.05,
				scrollable: viewport.scrollHeight > viewport.clientHeight,
			};
		});
		await expect.poll(bounds).toMatchObject({ fits: true, fillsComposer: true, above: true, scrollable: true });
		await composer.evaluate(element => Object.assign(element.style, { width: '245px', minHeight: '96px' }));
		await expect.poll(bounds).toMatchObject({ fits: true, fillsComposer: true, above: true, scrollable: true });
		await expect.poll(highlightInsets).toEqual({ left: 4, right: 4 });

		const viewport = popup.locator('.ash-scrollbar-viewport');
		const scrollbar = popup.locator('.ash-scrollbar-track-vertical');
		const thumb = scrollbar.locator('.ash-scrollbar-thumb');
		await expect(viewport).toHaveCSS('scrollbar-width', 'none');
		await expect(viewport).toHaveAttribute('tabindex', '-1');
		await expect(scrollbar).toHaveAttribute('aria-disabled', 'false');
		await expect(scrollbar).toHaveJSProperty('tabIndex', -1);
		await viewport.hover();
		await page.mouse.wheel(0, 90);
		const scrollTop = () => viewport.evaluate(element => element.scrollTop);
		await expect.poll(scrollTop).toBeGreaterThan(0);
		await thumb.hover();
		const positionBeforeDrag = await scrollTop();
		const thumbBounds = (await thumb.boundingBox())!;
		const thumbX = thumbBounds.x + thumbBounds.width / 2;
		const thumbY = thumbBounds.y + thumbBounds.height / 2;
		await page.mouse.move(thumbX, thumbY);
		await page.mouse.down();
		await page.mouse.move(thumbX, thumbY + 25, { steps: 6 });
		await page.mouse.up();
		await expect.poll(scrollTop).toBeGreaterThan(positionBeforeDrag);
		await expect(message).toBeFocused();

		for (let count = 0; count < 15; count++) await message.press('ArrowDown');
		const selected = popup.getByRole('option', { selected: true });
		await expect(selected).toBeInViewport();
		await expect(message).toHaveAttribute('aria-activedescendant', (await selected.getAttribute('id'))!);
		await message.press('Escape');
		await expect(popup).toHaveCount(0);
		await expect(message).toBeFocused();
		await expect(message).not.toHaveAttribute('aria-controls', /.+/);

		await message.press('Backspace');
		await composer.evaluate(element => Object.assign(element.style, { bottom: '', top: '12.5px' }));
		await message.pressSequentially('/');
		await expect(popup).toBeVisible();
		await expect.poll(bounds).toMatchObject({ fits: true, fillsComposer: true, below: true, scrollable: true });
		const hoveredCommand = await secondOption.locator('.stanza-editor-completion-label').textContent();
		await secondOption.hover();
		await message.press('Enter');
		await expect(popup).toBeVisible();
		await secondOption.click();
		await expect(popup).toHaveCount(0);
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.dropState().text)).toBe(`/${hoveredCommand} `);
		await expect(page.getByRole('status', { name: 'Submission' })).toBeEmpty();
	});

	test('Slash completion fits ten full rows on a tall screen and shrinks to one filtered command', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?inlineCode=1&locale=en');
		await page.waitForFunction(() => !!window.ashChatInputIntegration);
		await page.evaluate(() => window.ashChatInputIntegration.setSlashCommands(
			Array.from({ length: 12 }, (_, index) => ({ name: `review-${index}`, description: 'Review code', argumentMode: 'none' })),
		));
		const message = page.getByRole('textbox', { name: 'Chat message', exact: true });
		const composer = page.locator('.ash-chat-input-container').filter({ has: message });
		await composer.evaluate(element => {
			element.classList.add('ash-sessions-chat-input-card');
			Object.assign(element.style, { position: 'fixed', bottom: '12px', width: '480px' });
			element.style.setProperty('--stanza-suggest-top-inset', '44px');
		});
		await message.pressSequentially('/');
		const popup = page.locator('.stanza-editor-completion.visible');
		await expect(popup.locator('.ash-scrollbar-viewport')).toHaveCSS('height', '320px');
		await page.setViewportSize({ width: 660, height: 450 });
		await expect.poll(() => popup.evaluate(element => {
			const list = element.querySelector('.ash-scrollbar-viewport')!;
			return list.clientHeight > 0 && list.clientHeight < 320 && list.clientHeight % 32 === 0
				&& element.getBoundingClientRect().top >= 44 + 8;
		})).toBe(true);
		await message.pressSequentially('review-11');
		await expect(popup.getByRole('option')).toHaveCount(1);
		await expect(popup).toHaveCSS('height', '42px');
		const selected = popup.getByRole('option', { selected: true });
		await expect(selected.locator('.stanza-editor-completion-label')).toHaveText('review-11');
		await expect(selected.locator('.ash-icon-command')).toBeVisible();
		await expect.poll(() => popup.evaluate(element => {
			const frame = element.getBoundingClientRect();
			const row = element.querySelector('.stanza-editor-completion-item')!.getBoundingClientRect();
			return [row.left - frame.left, frame.right - row.right, row.top - frame.top, frame.bottom - row.bottom];
		})).toEqual([5, 5, 5, 5]);
		await message.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.dropState().text)).toBe('/review-11 ');
	});

	for (const locale of ['en', 'zh-CN']) for (const theme of ['dark', 'light', 'hcDark', 'hcLight']) {
		test(`command hints preserve text, focus, undo and theme in ${locale}, ${theme}`, async () => {
			const { page } = browser;
			const hint = locale === 'zh-CN' ? '<文件路径>' : '<file path>';
			await page.goto(`/chatInput.html?inlineCode=1&locale=${locale}&theme=${theme}`);
			await page.evaluate(hint => window.ashChatInputIntegration.setSlashCommands([
				{ name: 'review', description: 'Review code', argumentMode: 'optional', argumentHint: hint },
			]), hint);
			const message = page.getByRole('textbox', { name: 'Chat message', exact: true });
			await message.pressSequentially('/rev');
			await expect(page.locator('.stanza-editor-completion-label').filter({ hasText: /^review$/ })).toBeVisible();
			await message.press('Enter');
			const placeholder = page.locator('.ash-chat-command-argument-hint');
			await expect(placeholder).toHaveText(hint);
			await expect(message).toBeFocused();
			const help = await page.evaluate(() => window.ashChatInputIntegration.contextAccessibility());
			assert.ok(help.help?.includes(locale === 'zh-CN' ? '斜杠命令接受参数时' : 'After a slash command that accepts arguments'));
			assert.ok(help.help?.includes(locale === 'zh-CN' ? '会话或作品链接' : 'chat or artifact link'));
			assert.equal(await page.evaluate(() => window.ashChatInputIntegration.dropState().text), '/review ');
			const colors = await placeholder.evaluate(element => {
				const probe = element.ownerDocument.createElement('span');
				probe.style.color = 'var(--ash-input-placeholderForeground)';
				element.parentElement!.append(probe);
				const expected = getComputedStyle(probe).color;
				probe.remove();
				return { actual: getComputedStyle(element).color, expected, pointer: getComputedStyle(element).pointerEvents };
			});
			assert.deepEqual(colors, { actual: colors.expected, expected: colors.expected, pointer: 'none' });
			await expect(page.locator('.ash-aria-live')).toContainText(locale === 'zh-CN' ? `命令参数：${hint}` : `Command arguments: ${hint}`);
			await message.pressSequentially('main.ts');
			await expect(placeholder).toHaveCount(0);
			await message.press('ControlOrMeta+z');
			await expect(placeholder).toHaveText(hint);
			assert.equal(await page.evaluate(() => window.ashChatInputIntegration.dropState().text), '/review ');
			await page.evaluate(() => window.ashChatInputIntegration.setSlashCommands([
				{ name: 'review', description: 'Review code', argumentMode: 'optional', argumentHint: '<revision>' },
			]));
			await expect(placeholder).toHaveText('<revision>');
			await expect(message).toBeFocused();
			await expect(page.getByLabel('Submission', { exact: true })).toBeEmpty();
			await page.evaluate(() => window.ashChatInputIntegration.dispose());
			await expect(placeholder).toHaveCount(0);
		});
	}

	test('conversation links open through the editor command without sending or changing the draft', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?inlineCode=1');
		const target = buildOpenSessionLinkUri('session / &', 'thread? =', 'local').toString();
		const message = page.getByRole('textbox', { name: 'Chat message', exact: true });
		await message.pressSequentially(target);
		await message.press('Home');
		await message.press('ArrowRight');
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.inputLinkAtCursor())).toBe(target);
		await page.evaluate(() => window.ashChatInputIntegration.openInputLink());
		await expect(page.getByLabel('Opened sources')).toHaveText(JSON.stringify([{
			resource: target, options: { openToSide: false, sourceWindowId: 1, fromUserGesture: true, allowContributedOpeners: true },
		}]));
		assert.equal(await page.evaluate(() => window.ashChatInputIntegration.dropState().text), target);
		await expect(message).toBeFocused();
		await expect(page.getByLabel('Submission', { exact: true })).toBeEmpty();
	});
});


function createContextComposer(resources: DisposableStore, hostTriggers: readonly string[] = []) {
	const target = createSnapshotComposer(resources);
	let fail = false;
	let pending: Promise<void> | undefined;
	let reads = 0;
	const context = resources.add(new BuiltinDynamicCompletions(target.editor, {
		getAttachments: () => target.references.variables,
		getSessionId: () => undefined,
		acquire: (prepare, signal) => target.attachmentModel.acquireContext(prepare, AbortSignal.any([signal, target.lifecycle.signal]), attachments => attachments.map(attachment => target.references.addReference(attachment, false))),
	}, target.services.get(ILanguageFeaturesService), {
		fileSearch: async () => ({ results: [{ resource: URI.file('/workspace/中文 notes.ts') }], messages: [] }),
	} as unknown as ConstructorParameters<typeof BuiltinDynamicCompletions>[3], {
		getWorkspace: () => ({ folders: [{ uri: URI.file('/workspace'), name: 'workspace' }] }),
	} as unknown as ConstructorParameters<typeof BuiltinDynamicCompletions>[4], {
		groups: [{ inputs: [{ resource: URI.file('/workspace/open.ts'), initialText: 'Unsaved text' }] }],
	} as unknown as ConstructorParameters<typeof BuiltinDynamicCompletions>[5], {
		hasProvider: () => true,
	} as unknown as ConstructorParameters<typeof BuiltinDynamicCompletions>[6], {
		resolveResourceAttachContext: async (resource: import('../../../../../base/common/uri.js').URI) => {
			reads++;
			await pending;
			if (fail) throw new Error('Read failed');
			return { id: resource.toString(), name: 'source', kind: 'file', resource, resolve: async () => ({ name: 'source', content: 'Captured source' }) };
		},
		resolveEditorAttachContext: async () => ({ id: 'open', kind: 'file', name: 'open.ts', resolve: async () => ({ name: 'open.ts', content: 'Unsaved text' }) }),
	} as unknown as ConstructorParameters<typeof BuiltinDynamicCompletions>[7], { getTriggerCharacters: () => hostTriggers } as unknown as ConstructorParameters<typeof BuiltinDynamicCompletions>[8]));
	const registry = target.services.get(ILanguageFeaturesService).completionProvider;
	const metadata = registry.providerCatalog.providers.find(provider => provider.id.startsWith('ash.chat.context.'))!;
	const provider = registry.getProvider(metadata.id)!;
	const suggest = async (text: string, resource = target.editor.getModel().uri, offset = text.length) => {
		target.editor.value = text;
		using other = resource.toString() === target.editor.getModel().uri.toString() ? undefined : new TextModel(text, { resource, languageId: 'ash-chat-input' });
		const document = other ?? target.editor.getModel();
		return await provider.provideCompletionItems(document, document.getPositionAt(offset), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	};
	const accept = async (item: import('../../../../../editor/common/languages.js').CompletionCandidate) => {
		const model = target.editor.getModel();
		target.editor.codeEditor.executeEdits('test.completion', [{ range: item.range, text: item.insertText }]);
		await provider.executeCompletionCommand!({ languageId: 'ash-chat-input', resource: model.uri, snapshot: model.createVersionedSnapshot(), command: item.command! }, CancellationToken.None);
	};
	return { ...target, context, provider, suggest, accept, setFailure: () => { fail = true; }, defer: (value: Promise<void>) => { pending = value; }, get reads() { return reads; } };
}

test('host-backed @ and # still find attached snapshots by alias, type and fuzzy name without searching workspace files', async () => {
	using resources = new DisposableStore();
	const fixture = createContextComposer(resources, ['#', '@']);
	fixture.references.addReference({ id: 'notes', name: 'Screen-Recording.mov', kind: 'file', resolve: async () => ({ name: 'notes', content: 'Captured notes' }) });
	const start = fixture.editor.getModel().getPositionAt(fixture.editor.value.length);
	const queryAtEnd = async (query: string) => {
		const model = fixture.editor.getModel();
		fixture.editor.codeEditor.executeEdits('test.typeQuery', [{ range: Range.fromPositions(start, model.getFullModelRange().getEndPosition()), text: query }]);
		return fixture.suggest(fixture.editor.value);
	};
	for (const query of ['#attachment:screen-', '@att', '#file', '@scro']) {
		const result = await queryAtEnd(query);
		assert.deepEqual(result?.suggestions.map(item => item.label), ['Screen-Recording.mov'], query);
	}
	const item = (await queryAtEnd('#attachment:sc'))!.suggestions[0]!;
	await fixture.accept(item);
	assert.equal(fixture.references.variables.length, 2);
	assert.equal((await fixture.references.variables[1]!.resolve()).content, 'Captured notes');
	assert.equal(fixture.reads, 0);
});

test('Context completion keeps @ and # separate from commands and Skills and scoped to its own input', async () => {
	using resources = new DisposableStore();
	const fixture = createContextComposer(resources);
	for (const prefix of ['@', '#']) {
		const result = await fixture.suggest(`Read ${prefix}notes`);
		assert.equal(result?.suggestions[0]?.label, '中文 notes.ts');
		assert.deepEqual(result?.suggestions[0]?.range, new Range(1, 6, 1, 12));
	}
	for (const text of ['mail@example', '/notes', '$notes']) assert.deepEqual((await fixture.suggest(text))?.suggestions, []);
	assert.equal(await fixture.suggest('@notes', URI.file('/another-input')), undefined);
	assert.equal(fixture.reads, 0);
	fixture.context.dispose();
	assert.equal(await fixture.suggest('@notes'), undefined);
});

test('file and folder qualifiers filter local context suggestions before accepting a resource', async () => {
	using resources = new DisposableStore();
	const fixture = createContextComposer(resources);
	assert.deepEqual((await fixture.suggest('#file:'))?.suggestions.map(item => item.label), ['open.ts']);
	assert.deepEqual((await fixture.suggest('@folder:wo'))?.suggestions.map(item => item.label), ['workspace']);
	assert.deepEqual((await fixture.suggest('#session:notes'))?.suggestions, []);
	assert.equal(fixture.reads, 0);
});

test('Context completion captures a reference without sending and restores it through undo and redo', async () => {
	using resources = new DisposableStore();
	const fixture = createContextComposer(resources);
	const item = (await fixture.suggest('Read @notes'))!.suggestions[0]!;
	await fixture.accept(item);
	assert.equal(fixture.editor.value, 'Read 中文 notes.ts ');
	assert.deepEqual(fixture.references.variables[0]?.reference, { start: 5, end: 16 });
	assert.equal((await fixture.references.variables[0]!.resolve()).content, 'Captured source');
	fixture.editor.getModel().undo();
	assert.equal(fixture.editor.value, 'Read @notes');
	assert.equal(fixture.references.variables.length, 0);
	fixture.editor.getModel().redo();
	assert.equal((await fixture.references.variables[0]!.resolve()).content, 'Captured source');
});

test('Context completion resolves an open editor snapshot and a directory through their existing owners', async () => {
	using resources = new DisposableStore();
	const fixture = createContextComposer(resources);
	await fixture.accept((await fixture.suggest('@open'))!.suggestions[0]!);
	assert.equal((await fixture.references.variables[0]!.resolve()).content, 'Unsaved text');
	const result = await fixture.suggest('@workspace');
	assert.equal(result!.suggestions.find(item => item.label === 'workspace')!.kind, CompletionItemKind.Folder);
});

test('Context completion leaves read failures unbound and cancels late reads after a draft switch', async () => {
	using resources = new DisposableStore();
	const failure = createContextComposer(resources);
	failure.setFailure();
	await assert.rejects(failure.accept((await failure.suggest('@notes'))!.suggestions[0]!), /Read failed/);
	assert.equal(failure.references.variables.length, 0);
	failure.context.dispose();
	const fixture = createContextComposer(resources);
	const read = new DeferredPromise<void>();
	fixture.defer(read.p);
	const pending = fixture.accept((await fixture.suggest('@notes'))!.suggestions[0]!);
	await waitFor(() => fixture.reads === 1);
	fixture.lifecycle.abort();
	fixture.editor.value = 'Next draft';
	await assert.rejects(pending, /cancelled/);
	await read.complete();
	assert.equal(fixture.references.variables.length, 0);
	assert.equal(fixture.editor.value, 'Next draft');
});

suite('Chat context completion browser behavior', () => {
	const browser = useBrowserTests();
	for (const locale of ['en', 'zh-CN']) for (const surface of ['code', 'cowork', 'project']) for (const prefix of ['@', '#']) test(`context suggestions accept without sending in ${locale} ${surface} ${prefix}`, async () => {
		const { page } = browser;
		await page.goto(`/chatInput.html?inlineCode=1&locale=${locale}&surface=${surface}`);
		const message = page.getByRole('textbox', { name: 'Chat message', exact: true });
		await message.pressSequentially(`${prefix}edited`);
		const help = await page.evaluate(() => window.ashChatInputIntegration.contextAccessibility());
		assert.ok(help.help?.includes(locale === 'zh-CN' ? '输入 @ 查找当前主机上的会话' : 'Type @ to find sessions on the current host'));
		await expect(page.locator('.stanza-editor-completion-option').filter({ hasText: 'edited.ts' })).toBeVisible();
		await message.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.dropState().text)).toBe('edited.ts ');
		await expect(page.getByRole('status', { name: 'Submission' })).toBeEmpty();
		await message.press('ControlOrMeta+z');
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.dropState().text)).toBe(`${prefix}edited`);
		await message.press('Escape');
		await message.press('ControlOrMeta+Shift+z');
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.dropState().text)).toBe('edited.ts ');
		await message.press('Enter');
		await expect(page.getByRole('status', { name: 'Submission' })).toContainText('Unsaved editor text');
	});
});


test('Context completion ignores a retired snapshot instead of reading ranges from the replacement draft', async () => {
	using resources = new DisposableStore();
	const fixture = createContextComposer(resources);
	fixture.editor.value = 'Read @notes';
	const model = fixture.editor.getModel();
	const request = {
		requestId: 1, languageId: 'ash-chat-input', resource: model.uri,
		position: model.getPositionAt(model.getValueLength()),
		context: createLanguageCompletionInvokeContext(), snapshot: model.createVersionedSnapshot(),
	};
	using source = new CancellationTokenSource();
	using listener = model.onDidChangeContent(() => source.cancel());
	fixture.editor.value = 'Replacement draft';
	assert.equal(await fixture.provider.provideCompletionItems(model, request.position, request.context, source.token), undefined);
	assert.equal(fixture.editor.value, 'Replacement draft');
	assert.equal(fixture.reads, 0);
});

test('Context completion replaces its whole token and reuses the separator before following text', async () => {
	using resources = new DisposableStore();
	const fixture = createContextComposer(resources);
	const result = await fixture.suggest('Read @notes now', fixture.editor.getModel().uri, 'Read @not'.length);
	await fixture.accept(result!.suggestions[0]!);
	assert.equal(fixture.editor.value, 'Read 中文 notes.ts now');
	assert.equal((await fixture.references.variables[0]!.resolve()).content, 'Captured source');
});


test('Context completion follows edits outside a pending label and rejects a changed label', async () => {
	using resources = new DisposableStore();
	const fixture = createContextComposer(resources);
	const read = new DeferredPromise<void>();
	fixture.defer(read.p);
	const pending = fixture.accept((await fixture.suggest('@notes'))!.suggestions[0]!);
	await waitFor(() => fixture.reads === 1);
	fixture.editor.codeEditor.executeEdits('test.prefix', [{ range: new Range(1, 1, 1, 1), text: 'Read ' }]);
	await read.complete();
	await pending;
	assert.equal(fixture.editor.value, 'Read 中文 notes.ts ');
	assert.deepEqual(fixture.references.variables[0]?.reference, { start: 5, end: 16 });
	assert.equal((await fixture.references.variables[0]!.resolve()).content, 'Captured source');
	const changed = new DeferredPromise<void>();
	fixture.defer(changed.p);
	const rejected = fixture.accept((await fixture.suggest('@notes'))!.suggestions[0]!);
	await waitFor(() => fixture.reads === 2);
	fixture.editor.codeEditor.executeEdits('test.label', [{ range: new Range(1, 1, 1, 2), text: 'X' }]);
	await changed.complete();
	await assert.rejects(rejected, /cancelled/);
	assert.equal(fixture.references.variables.length, 0);
});


suite('Chat command scope browser behavior', () => {
	const browser = useBrowserTests();
	for (const surface of ['cowork', 'project']) for (const locale of ['en', 'zh-CN']) test(`${surface} has literal slash input while Skills and contexts remain enabled in ${locale}`, async () => {
		const { page } = browser;
		await page.goto(`/chatInput.html?inlineCode=1&surface=${surface}&locale=${locale}`);
		await page.evaluate(() => window.ashChatInputIntegration.setSlashCommands([{ name: 'advisor', description: 'Consult', argumentMode: 'optional', argumentHint: '<question>' }]));
		const message = page.getByRole('textbox', { name: 'Chat message', exact: true });
		for (const text of ['/advisor Question', '/advisor off', '/compact', '/config', '/unknown']) {
			await message.press('ControlOrMeta+a');
			await message.pressSequentially(text);
			await expect(page.locator('.stanza-editor-completion-option')).toHaveCount(0);
			await expect(page.locator('.ash-chat-command-argument-hint')).toHaveCount(0);
			const help = await page.evaluate(() => window.ashChatInputIntegration.contextAccessibility());
			assert.ok(!help.help?.includes(locale === 'zh-CN' ? '斜杠命令接受参数时' : 'After a slash command that accepts arguments'));
			const submissions = async () => (await page.evaluate(() => window.ashChatInputIntegration.historyState()) as { submissions: { text: string; }[]; }).submissions;
			const before = (await submissions()).length;
			await message.press('Enter');
			await expect.poll(async () => (await submissions()).length).toBe(before + 1);
			assert.equal((await submissions()).at(-1)?.text, text);
		}
		await page.evaluate(() => window.ashChatInputIntegration.setHistorySkill('sha256:retained-skill'));
		await message.pressSequentially('$com');
		await expect(page.locator('.stanza-editor-completion-option').filter({ hasText: '$commit' })).toBeVisible();
		await message.press('Enter');
		await message.press('Enter');
		await expect.poll(async () => {
			const state = await page.evaluate(() => window.ashChatInputIntegration.historyState()) as { submissions: { skills?: unknown; }[]; };
			return state.submissions.at(-1)?.skills;
		}).toEqual([{ id: { source: 'user:skill-source:test', name: 'commit' }, version: { type: 'pinnedDigest', digest: 'sha256:retained-skill' } }]);
	});
});
