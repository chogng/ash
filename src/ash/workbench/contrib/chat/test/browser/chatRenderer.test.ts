import { languagePackCatalog as chineseCatalog } from '../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { BrowserLayoutService, ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { Event } from '../../../../../base/common/event.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import { ILoggerService, LogLevel, type LogEntry } from '../../../../../platform/log/common/log.js';
import { LogService } from '../../../../../platform/log/common/logServiceImpl.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IChatLayoutService } from '../../common/widget/chatLayoutService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import assert from 'node:assert/strict';
import { resetNlsResolver, setNlsMessages } from '../../../../../nls.js';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { createCodeEditorServices, registerCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { createTestEditorServices } from '../../../../test/common/testEditorServices.js';
import { ChatListWidget } from '../../browser/widget/chatListWidget.js';
import { chatTranscriptListItem, chatTranscriptListItems } from '../../common/model/chatViewModel.js';
import type { ThreadTranscriptEntry, TurnError } from '../../../../services/chat/common/chatService.js';
import type { ChatTurnErrorAction, IChatListItem } from '../../common/model/chatViewModel.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { CodeBlockPart } from '../../browser/widget/chatContentParts/codeBlockPart.js';
import type { URI } from '../../../../../base/common/uri.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { emptyEditorServiceState } from '../../../../test/common/testEditorService.js';
import { ChatResponseResourceFileSystemProvider, IChatResponseResourceFileSystemProvider, type IChatResourceAssociateOptions } from '../../common/widget/chatResponseResourceFileSystemProvider.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { IAgentThreadService } from '../../../../../platform/agentHost/common/agentService.js';
import { createDisconnectedRendererApi } from '../../../../browser/rendererApi.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { getChatRequestAccessibilityHelp } from '../../browser/actions/chatAccessibilityHelp.js';
import '../../browser/chat.shared.contribution.js';

const document = browserEnvironment.window.document;
const response: IChatListItem = { id: 'reply', type: 'agentMessage', text: 'Stable.\n\n```typescript\nconst value = 1;\n```', transient: true };
class RecordingResponseFiles extends ChatResponseResourceFileSystemProvider {
	public readonly associated: URI[] = [];
	public override associate(data: Uint8Array, options?: IChatResourceAssociateOptions) {
		const association = super.associate(data, options);
		this.associated.push(association.resource);
		return association;
	}
}

const source = { sessionId: 'session', threadId: 'thread', itemId: 'image', kind: 'item' as const };
const image = { type: 'imageAttachment' as const, detail: 'auto' as const, attachment: { contentDigest: `sha256:${'a'.repeat(64)}`, width: 2, height: 1, mediaType: 'png' as const, encodedBytes: 70 } };

function mount(resources: DisposableStore, services: ReturnType<typeof createTestEditorServices>, classPrefix?: string): ChatListWidget {
	if (!services.has(ILayoutService)) services.registerSingleton(ILayoutService, () => new BrowserLayoutService({ root: document.body }));
	if (!services.has(IAgentThreadService)) services.registerInstance(IAgentThreadService, createDisconnectedRendererApi().thread);
	if (!services.has(IChatResponseResourceFileSystemProvider)) services.registerInstance(IChatResponseResourceFileSystemProvider, resources.add(services.createInstance(ChatResponseResourceFileSystemProvider)));
	if (!services.has(IEditorService)) services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { throw new Error('Unexpected media preview'); }, focusActiveEditor() { } });
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	return resources.add(services.createInstance(ChatListWidget, container, { classPrefix }));
}

suite('Chat message renderer lifecycle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('the list requires its logger service at the production construction boundary', () => {
		using resources = new DisposableStore();
		const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
		using incomplete = new InstantiationService(new ServiceCollection(
			[IConfigurationService, services.get(IConfigurationService)],
			[IChatLayoutService, services.get(IChatLayoutService)],
		));
		assert.throws(() => incomplete.createInstance(ChatListWidget, document.createElement('main'), {}), /loggerService/);
	});

	for (const classPrefix of ['ash-chat', 'ash-native-chat']) {
		test(`${classPrefix} shares bounded diagnostics across streaming, replacement, removal and disposal`, () => {
			using resources = new DisposableStore();
			const entries: LogEntry[] = [];
			const logger = resources.add(new LogService({ level: LogLevel.Trace, sinks: [{ log: entry => entries.push(entry) }] }));
			const parent = createCodeEditorServices(resources);
			parent.registerInstance(ILoggerService, logger);
			const services = resources.add(createTestEditorServices(undefined, parent));
			const widget = mount(resources, services, classPrefix);
			widget.render([response]);
			const original = widget.element.querySelector('article');
			widget.render([response]);
			widget.render([{ ...response, text: response.text + '\nMore private text.' }]);
			assert.equal(widget.element.querySelector('article'), original);
			widget.render([{ ...response, label: 'Changed identity' }]);
			assert.notEqual(widget.element.querySelector('article'), original);
			widget.render([]);
			widget.render([response]);
			widget.dispose();
			const emitted = entries.filter(entry => entry.category === 'chat.layout');
			const records = emitted.map(entry => JSON.parse(entry.message) as { traceId: number; events: { method: string; count: number; }[]; });
			const totals = new Map<string, number>();
			for (const event of records.flatMap(record => record.events)) totals.set(event.method, (totals.get(event.method) ?? 0) + event.count);
			assert.deepEqual(Object.fromEntries(totals), { renderElement: 6, disposeElement: 3 });
			assert.equal(new Set(records.map(record => record.traceId)).size, 1);
			assert.ok(emitted.every(entry => !entry.message.includes('private text') && !entry.message.includes('const value')));
			widget.dispose();
			assert.equal(entries.filter(entry => entry.category === 'chat.layout').length, emitted.length);
		});

		test(`${classPrefix} leaves disabled logging idle and borrows the channel across list lifetimes`, () => {
			using resources = new DisposableStore();
			const entries: LogEntry[] = [];
			const logger = resources.add(new LogService({ sinks: [{ log: entry => entries.push(entry) }] }));
			const parent = createCodeEditorServices(resources);
			parent.registerInstance(ILoggerService, logger);
			const services = resources.add(createTestEditorServices(undefined, parent));
			const widget = mount(resources, services, classPrefix);
			widget.render([response]);
			const channel = logger.getLogger('chat.layout')!;
			channel.setLevel(LogLevel.Trace);
			widget.render([{ ...response, text: 'Pending trace' }]);
			channel.setLevel(LogLevel.Info);
			widget.dispose();
			assert.equal(entries.length, 0);
			channel.setLevel(LogLevel.Trace);
			const replacement = mount(resources, services, classPrefix);
			replacement.render([response]);
			replacement.dispose();
			assert.equal(entries.length, 1);
			assert.deepEqual(JSON.parse(entries[0].message).events.map((event: { method: string; count: number; }) => [event.method, event.count]), [['renderElement', 1], ['disposeElement', 1]]);
		});

		test(`${classPrefix} replaces, removes and disposes message resources through the list lifecycle`, async () => {
			using resources = new DisposableStore();
			const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
			const pending = new DeferredPromise<{ bytes: Uint8Array; mimeType: string; }>();
			let signal: AbortSignal | undefined;
			services.registerInstance(IAgentThreadService, { ...createDisconnectedRendererApi().thread, readAttachment: async (_source, cancellation) => { signal = cancellation; return pending.p; } });
			const widget = mount(resources, services, classPrefix);
			const editors = services.get(ICodeEditorService);
			widget.render([{ ...response, content: [image], attachmentSource: source }]);
			const original = widget.element.querySelector('article')!;
			const originalModel = editors.listCodeEditors()[0].getModel()!;
			original.querySelector<HTMLButtonElement>('.ash-chat-media button')!.click();
			const retiredImage = original.querySelector('img')!;
			assert.equal(signal?.aborted, false);

			widget.render([{ ...response, label: 'Corrected identity', text: '```typescript\nconst value = 2;\n```' }]);
			const replacement = widget.element.querySelector('article')!;
			assert.notEqual(replacement, original);
			assert.equal(original.isConnected, false);
			assert.equal(originalModel.isDisposed(), true);
			assert.equal(signal?.aborted, true);
			assert.equal(editors.listCodeEditors().length, 1);
			const replacementModel = editors.listCodeEditors()[0].getModel()!;
			assert.equal(replacementModel.getValue(), 'const value = 2;');
			await pending.complete({ bytes: new Uint8Array(), mimeType: 'image/png' });
			assert.equal(retiredImage.hasAttribute('src'), false);

			widget.render([]);
			assert.equal(replacement.isConnected, false);
			assert.equal(replacementModel.isDisposed(), true);
			assert.equal(editors.listCodeEditors().length, 0);
			widget.render([response]);
			const finalRow = widget.element.querySelector('article')!;
			const finalModel = editors.listCodeEditors()[0].getModel()!;
			widget.dispose();
			assert.equal(finalRow.isConnected, false);
			assert.equal(finalModel.isDisposed(), true);
			assert.equal(editors.listCodeEditors().length, 0);
		});
	}
});

test('response media updates independently of streamed Markdown and releases removed media', () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const widget = mount(resources, services);
	widget.render([response]);
	const editor = widget.element.querySelector('.stanza-editor');
	widget.render([{ ...response, content: [image], attachmentSource: source }]);
	assert.equal(widget.element.querySelectorAll('.ash-chat-media').length, 1);
	assert.equal(widget.element.querySelector('.stanza-editor'), editor);
	widget.render([{ ...response, text: response.text + '\n\nDone.', transient: false, content: [] }]);
	assert.equal(widget.element.querySelectorAll('.ash-chat-media').length, 0);
	assert.equal(widget.element.querySelector('.stanza-editor'), editor);
});

test('a response rewrite retains its existing code editor and focused action', () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const widget = mount(resources, services);
	widget.render([response]);
	const editor = services.get(ICodeEditorService).listCodeEditors()[0];
	const copy = widget.element.querySelector<HTMLButtonElement>('.ash-chat-code-block button')!;
	copy.focus();
	widget.render([{ ...response, text: 'Corrected.\n\n```typescript\nconst value = 2;\n```', transient: false }]);
	assert.equal(services.get(ICodeEditorService).listCodeEditors()[0], editor);
	assert.equal(document.activeElement, copy);
	assert.equal(editor.getModel()!.getValue(), 'const value = 2;');
});

test('a changed media source cancels the original read while retaining the response editor', async () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const pending = new DeferredPromise<{ bytes: Uint8Array; mimeType: string; }>();
	let signal: AbortSignal | undefined;
	services.registerInstance(IAgentThreadService, { ...createDisconnectedRendererApi().thread, readAttachment: async (_source, cancellation) => { signal = cancellation; return pending.p; } });
	const widget = mount(resources, services);
	widget.render([{ ...response, content: [image], attachmentSource: source }]);
	widget.element.querySelector<HTMLButtonElement>('.ash-chat-media button')!.click();
	assert.equal(signal?.aborted, false);
	const editor = widget.element.querySelector('.stanza-editor');
	widget.render([{ ...response, text: response.text + '\nMore.', content: [image], attachmentSource: { ...source, threadId: 'other-thread' } }]);
	assert.equal(signal?.aborted, true);
	assert.equal(widget.element.querySelector('.stanza-editor'), editor);
	await pending.complete({ bytes: new Uint8Array(), mimeType: 'image/png' });
	assert.equal(widget.element.querySelector('img')!.hasAttribute('src'), false);
});

test('a sent image retries a failed attachment read in place and restores its preview', async () => {
	using resources = new DisposableStore();
	setNlsMessages('zh-CN', chineseCatalog.bundles);
	resources.add(toDisposable(resetNlsResolver));
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	resources.add(setARIAContainer(document.body));
	ChatContextKeys.imagePreviewPresentation.bindTo(services.get(IContextKeyService)).set('popup');
	const { window } = browserEnvironment;
	const urls = window.URL;
	const revoked: string[] = [];
	for (const [key, value] of [['createObjectURL', () => 'blob:sent-image'], ['revokeObjectURL', (url: string) => revoked.push(url)]] as const) {
		const descriptor = Object.getOwnPropertyDescriptor(urls, key);
		Object.defineProperty(urls, key, { configurable: true, value });
		resources.add(toDisposable(() => {
			if (descriptor) Object.defineProperty(urls, key, descriptor);
			else Reflect.deleteProperty(urls, key);
		}));
	}
	const retry = new DeferredPromise<{ bytes: Uint8Array; mimeType: string; }>();
	const reads: unknown[] = [];
	let signal: AbortSignal | undefined;
	services.registerInstance(IAgentThreadService, {
		...createDisconnectedRendererApi().thread,
		readAttachment: async (request, cancellation) => {
			reads.push(request);
			signal = cancellation;
			if (reads.length === 1) throw new Error('Connection unavailable');
			return retry.p;
		},
	});
	const widget = mount(resources, services);
	widget.render([{ id: source.itemId, type: 'userImageAttachment', text: '', transient: false, content: [image], attachmentSource: source }]);
	const tile = widget.element.querySelector('.ash-chat-sent-image-thumbnails > div')!;
	const message = tile.querySelector<HTMLElement>('.ash-chat-image-attachment-name')!;
	const button = tile.querySelector('button')!;
	const thumbnail = tile.querySelector('img')!;
	const nextAttributeChange = (element: Element, attribute: string): Promise<void> => new Promise(resolve => {
		const observer = new window.MutationObserver(() => {
			observer.disconnect();
			resolve();
		});
		observer.observe(element, { attributeFilter: [attribute] });
		resources.add(toDisposable(() => observer.disconnect()));
	});
	await nextAttributeChange(button, 'hidden');
	assert.equal(message.textContent, '无法预览：图片.png');
	assert.equal(button.textContent, '重试');
	assert.equal(button.getAttribute('aria-label'), '重试预览 图片.png');
	assert.equal(button.hidden, false);
	assert.match(getChatRequestAccessibilityHelp(true), /按 Tab 到达“重试”/u);

	button.focus();
	button.click();
	button.click();
	const { sessionId, threadId, itemId } = source;
	assert.deepEqual(reads, Array.from({ length: 2 }, () => ({ sessionId, threadId, itemId, contentIndex: undefined })));
	assert.equal(button.getAttribute('aria-disabled'), 'true');
	assert.equal(button.textContent, '正在重试…');
	assert.equal(message.hidden, false);
	const resolved = nextAttributeChange(thumbnail, 'src');
	await retry.complete({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' });
	await resolved;
	assert.equal(thumbnail.getAttribute('src'), 'blob:sent-image');
	assert.equal(thumbnail.hidden, true);
	button.click();
	assert.equal(reads.length, 2);
	Object.defineProperty(thumbnail, 'naturalWidth', { value: 2 });
	thumbnail.dispatchEvent(new window.Event('load'));
	assert.equal(thumbnail.hidden, false);
	assert.equal(message.hidden, true);
	assert.equal(button.getAttribute('aria-disabled'), null);
	assert.equal(button.getAttribute('aria-label'), '预览 图片.png');
	assert.equal(document.activeElement, button);
	assert.equal(widget.element.querySelector('.ash-chat-sent-image-thumbnails > div'), tile);

	widget.render([]);
	assert.equal(signal?.aborted, true);
	assert.deepEqual(revoked, ['blob:sent-image']);
});

test('response view state restores focus inside its code editor', () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const widget = mount(resources, services);
	widget.render([response]);
	services.get(ICodeEditorService).listCodeEditors()[0].focus();
	const state = widget.getViewState();
	assert.ok(state.focus);
	const restored = mount(resources, services);
	restored.restoreViewState(state, [response]);
	assert.equal(restored.element.contains(document.activeElement), true);
	assert.equal(document.activeElement!.closest('.stanza-editor') !== null, true);
});


test('clearing response media origin cancels an outstanding read and cannot fall back to the original Thread', async () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const pending = new DeferredPromise<{ bytes: Uint8Array; mimeType: string; }>();
	let signal: AbortSignal | undefined;
	let reads = 0;
	services.registerInstance(IAgentThreadService, { ...createDisconnectedRendererApi().thread, readAttachment: async (_source, cancellation) => { signal = cancellation; reads++; return pending.p; } });
	const widget = mount(resources, services);
	widget.render([{ ...response, content: [image], attachmentSource: source }]);
	widget.element.querySelector<HTMLButtonElement>('.ash-chat-media button')!.click();
	widget.render([{ ...response, content: [image] }]);
	assert.equal(signal?.aborted, true);
	widget.element.querySelector<HTMLButtonElement>('.ash-chat-media button')!.click();
	assert.equal(reads, 1);
	assert.match(widget.element.querySelector('figcaption')!.textContent!, /original chat/);
	await pending.complete({ bytes: new Uint8Array(), mimeType: 'image/png' });
	assert.equal(widget.element.querySelector('img')!.hasAttribute('src'), false);
});

test('unchanged response media keeps its DOM and corrected metadata updates its caption', () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const widget = mount(resources, services);
	const item = { ...response, content: [image], attachmentSource: source };
	widget.render([item]);
	const media = widget.element.querySelector('.ash-chat-media')!;
	const observer = new browserEnvironment.window.MutationObserver(() => { });
	observer.observe(media.parentNode!, { childList: true });
	try {
		widget.render([{ ...item, text: response.text + '\nDone.' }]);
		assert.equal(widget.element.querySelector('.ash-chat-media'), media);
		assert.deepEqual(observer.takeRecords(), []);
		widget.render([{ ...item, content: [{ ...image, attachment: { ...image.attachment, width: 30 } }] }]);
		assert.equal(widget.element.querySelector('figcaption')!.textContent, 'Image (30 × 1)');
	} finally { observer.disconnect(); }
});

test('a code card changes its fence URI and resolves a late language alias in place', () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	using part = services.createInstance(CodeBlockPart, document, 'card');
	const data = { text: 'const value = 1;', languageId: 'plaintext', codeBlockIndex: 0, element: response, chatSessionResource: undefined };
	part.render(data, 300);
	const previous = part.model!;
	part.render({ ...data, languageId: 'ts' }, 300);
	const model = part.model!;
	assert.equal(previous.isDisposed(), true);
	assert.match(model.uri.path, /\.ts$/u);
	assert.equal(model.getValue(), data.text);
	assert.equal(model.getLanguageId(), 'plaintext');
	resources.add(services.get(ILanguageService).registerLanguage({ id: 'typescript', aliases: ['TypeScript', 'ts'] }));
	assert.equal(part.model, model);
	assert.equal(model.getLanguageId(), 'typescript');
	assert.equal(part.element.querySelector('.ash-chat-code-block-language')?.textContent, 'TypeScript');
	assert.equal(model.isDisposed(), false);
});

function createResourceRendererServices(resources: DisposableStore): ReturnType<typeof createTestEditorServices> {
	// Resource labels resolve Workbench and editor services from the same host scope.
	const services = resources.add(createTestEditorServices());
	registerCodeEditorServices(services);
	return resources.add(services.createChild());
}

test('progress retains its published file and citations without a response toolbar', async () => {
	using resources = new DisposableStore();
	const services = createResourceRendererServices(resources);
	const opened = new DeferredPromise<string>();
	resources.add(services.get(IOpenerService).registerOpener({
		open: async resource => { await opened.complete(resource.toString()); return true; },
	}));
	const widget = mount(resources, services);
	const file = { resource: 'file:///workspace/outline.md', label: 'outline.md' };
	const progress: IChatListItem = {
		...response, text: 'Prepared the outline', transient: false, isResponseProgress: true, files: [file],
		citations: [{ type: 'web', url: 'https://example.test/outline', title: 'Outline' }],
	};
	widget.render([progress]);
	assert.equal(widget.element.querySelector('.ash-chat-message-actions'), null);
	const sources = widget.element.querySelector('.ash-chat-response-sources button');
	assert.ok(sources);
	const open = widget.element.querySelector<HTMLButtonElement>('.ash-chat-file-buttons button')!;
	open.click();
	assert.equal(await opened.p, file.resource);
	widget.render([{ ...progress, isResponseProgress: false }]);
	const footer = widget.element.querySelector('.ash-chat-message-actions')!;
	assert.ok(footer.contains(sources));
	assert.ok(footer.contains(open));
});

test('published files move between a reply footer pill and a menu without losing focus', async () => {
	using resources = new DisposableStore();
	const services = createResourceRendererServices(resources);
	const opened: string[] = [];
	const openedSingle = new DeferredPromise<void>();
	resources.add(services.get(IOpenerService).registerOpener({
		open: async (resource, options) => {
			assert.equal(options?.fromUserGesture, true);
			opened.push(resource.toString());
			if (opened.length === 1) await openedSingle.complete();
			return true;
		},
	}));
	let menu: Parameters<IContextMenuService['showContextMenu']>[0] | undefined;
	services.registerInstance(IContextMenuService, {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
		hideContextMenu() { },
		showContextMenu: delegate => { menu = delegate; },
	});
	const widget = mount(resources, services);
	const first = { resource: 'file:///workspace/report.md', label: 'report.md' };
	const second = { resource: 'file:///workspace/chart.html', label: 'chart.html' };
	const footerButton = () => widget.element.querySelector<HTMLButtonElement>('.ash-chat-message-actions > .ash-chat-file-buttons button');

	setNlsMessages('zh-CN', chineseCatalog.bundles);
	try {
		const reply = { ...response, transient: false };
		widget.render([{ ...reply, files: [first] }]);
		const single = footerButton()!;
		assert.equal(single.textContent, first.label);
		assert.equal(single.getAttribute('aria-label'), '打开 report.md');
		assert.equal(widget.element.querySelectorAll('.ash-chat-file-buttons').length, 1);
		single.focus();
		single.click();
		await openedSingle.p;
		assert.deepEqual(opened, [first.resource]);

		widget.render([{ ...reply, files: [first, second] }]);
		const multiple = footerButton()!;
		assert.equal(document.activeElement, multiple);
		assert.equal(multiple.textContent, '2 个文件');
		multiple.click();
		assert.equal(multiple.getAttribute('aria-expanded'), 'true');
		assert.equal(menu?.autoSelectFirstItem, true);
		const actions = menu?.getActions?.() ?? [];
		assert.deepEqual(actions.map(action => action.label), [first.label, second.label]);
		await actions[1]!.run();
		assert.deepEqual(opened, [first.resource, second.resource]);
		menu!.onHide?.(false);
		assert.equal(multiple.getAttribute('aria-expanded'), 'false');

		multiple.click();
		assert.equal(menu!.cancellationToken?.isCancellationRequested, false);
		widget.render([reply]);
		assert.equal(footerButton(), null);
		assert.equal(menu!.cancellationToken?.isCancellationRequested, true);
		await actions[0]!.run();
		assert.deepEqual(opened, [first.resource, second.resource]);
	} finally {
		resetNlsResolver();
	}
});

test('Tool attachments preserve MIME and open the read-only response resource', async () => {
	using resources = new DisposableStore();
	const services = createResourceRendererServices(resources);
	const files = resources.add(new ChatResponseResourceFileSystemProvider());
	services.registerInstance(IChatResponseResourceFileSystemProvider, files);
	const opened = new DeferredPromise<IResourceEditorInput>();
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async input => { await opened.complete(input); }, focusActiveEditor() { } });
	const widget = mount(resources, services);
	const bytes = new TextEncoder().encode('%PDF-1.7');
	widget.render([{
		...response, content: [{
			type: 'artifact', artifact: {
				source: { type: 'embeddedResource', uri: 'mcp://resource/report.bin' }, mimeType: 'application/pdf',
				data: { type: 'bytes', bytes }, contentDigest: 'pdf', truncated: false,
			}
		}]
	}]);
	const row = widget.element.querySelector<HTMLDetailsElement>('.ash-chat-resources details')!;
	row.open = true;
	row.querySelector<HTMLButtonElement>('.ash-chat-resource-pill')!.click();
	const input = await opened.p;
	assert.equal(input.contentType, 'application/pdf');
	assert.equal(input.readOnly, true);
	assert.equal(input.initialBytes, undefined);
	assert.deepEqual((await files.readFile(input.resource)).bytes, bytes);
});

test('corrected response resources retain disclosure identity, expansion and summary focus and retire previous bytes', async () => {
	using resources = new DisposableStore();
	const services = createResourceRendererServices(resources);
	const files = resources.add(new RecordingResponseFiles());
	services.registerInstance(IChatResponseResourceFileSystemProvider, files);
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { throw new Error('Unexpected resource open'); }, focusActiveEditor() { } });
	const widget = mount(resources, services);
	const artifact = { type: 'artifact' as const, artifact: { source: { type: 'embeddedResource' as const, uri: 'mcp://resource/readme.md' }, mimeType: 'text/markdown', data: { type: 'text' as const, text: 'First version' }, contentDigest: 'first', truncated: false } };
	widget.render([{ ...response, content: [artifact] }]);
	const disclosure = widget.element.querySelector<HTMLDetailsElement>('.ash-chat-resources details')!;
	const summary = disclosure.querySelector<HTMLElement>('summary')!;
	disclosure.open = true;
	summary.focus();
	widget.render([{ ...response, content: [{ ...artifact, artifact: { ...artifact.artifact, data: { type: 'text', text: 'Corrected version' }, contentDigest: 'second' } }] }]);
	assert.equal(widget.element.querySelector('.ash-chat-resources details'), disclosure);
	assert.equal(disclosure.open, true);
	assert.equal(document.activeElement, summary);
	assert.equal(disclosure.querySelector('pre')!.textContent, 'Corrected version');
	await assert.rejects(files.readFile(files.associated[0]), /no longer available/);
	assert.equal(new TextDecoder().decode((await files.readFile(files.associated[1])).bytes), 'Corrected version');
	widget.render([response]);
	await assert.rejects(files.readFile(files.associated[1]), /no longer available/);
	assert.equal(widget.element.querySelector('.ash-chat-resources'), null);
});


for (const replacement of ['changed', 'removed'] as const) test(`a ${replacement} linked-resource Item source retires its unchanged content and pending read`, async () => {
	using resources = new DisposableStore();
	const services = createResourceRendererServices(resources);
	services.registerInstance(INotificationService, resources.add(new TestNotificationService()));
	let pending = new DeferredPromise<{ bytes: Uint8Array; mimeType: string; }>();
	let signal: AbortSignal | undefined;
	const requests: Parameters<IAgentThreadService['readToolResource']>[0][] = [];
	services.registerInstance(IAgentThreadService, { ...createDisconnectedRendererApi().thread, readToolResource: async (coordinate, cancellation) => { requests.push(coordinate); signal = cancellation; return pending.p; } });
	const files = resources.add(new RecordingResponseFiles());
	services.registerInstance(IChatResponseResourceFileSystemProvider, files);
	let opens = 0;
	const opened = new DeferredPromise<void>();
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { opens++; await opened.complete(); }, focusActiveEditor() { } });
	const widget = mount(resources, services);
	const artifact = { type: 'artifact' as const, artifact: { source: { type: 'resourceLink' as const, uri: 'mcp://resource/readme.md?revision=2' }, mimeType: 'text/markdown', data: { type: 'text' as const, text: 'Unchanged description' }, contentDigest: 'unchanged', truncated: false } };
	widget.render([{ ...response, content: [artifact], attachmentSource: source }]);
	const disclosure = widget.element.querySelector<HTMLDetailsElement>('.ash-chat-resources details')!;
	disclosure.open = true;
	const open = disclosure.querySelector<HTMLButtonElement>('.ash-chat-resource-pill')!;
	assert.equal(open.textContent, 'readme.md');
	open.click();
	open.click();
	assert.equal(open.getAttribute('aria-busy'), 'true');
	assert.equal(requests.length, 1);
	assert.equal(signal?.aborted, false);
	const nextSource = replacement === 'changed' ? { ...source, itemId: 'corrected-item' } : undefined;
	widget.render([{ ...response, content: [artifact], attachmentSource: nextSource }]);
	assert.equal(widget.element.querySelector('.ash-chat-resources details'), disclosure);
	assert.equal(disclosure.open, true);
	assert.equal(signal?.aborted, true);
	await pending.complete({ bytes: new TextEncoder().encode('Retired bytes'), mimeType: 'text/markdown' });
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(opens, 0);
	assert.equal(files.associated.length, 0);
	pending = new DeferredPromise<{ bytes: Uint8Array; mimeType: string; }>();
	widget.element.querySelector<HTMLButtonElement>('.ash-chat-resources button')!.click();
	if (nextSource) {
		assert.deepEqual(requests.at(-1), { sessionId: nextSource.sessionId, threadId: nextSource.threadId, itemId: nextSource.itemId, contentIndex: 0 });
		await pending.complete({ bytes: new TextEncoder().encode('Current bytes'), mimeType: 'text/markdown' });
		await opened.p;
		assert.equal(opens, 1);
		assert.equal(files.associated.length, 1);
		assert.equal(new TextDecoder().decode((await files.readFile(files.associated[0])).bytes), 'Current bytes');
	} else {
		await Promise.resolve();
		assert.equal(requests.length, 1);
		assert.equal(opens, 0);
	}
});

test('correcting a linked resource cancels its original read and suppresses a retired origin failure', async () => {
	using resources = new DisposableStore();
	const services = createResourceRendererServices(resources);
	services.registerInstance(INotificationService, resources.add(new TestNotificationService()));
	const pending = new DeferredPromise<{ bytes: Uint8Array; mimeType: string; }>();
	let signal: AbortSignal | undefined;
	services.registerInstance(IAgentThreadService, { ...createDisconnectedRendererApi().thread, readToolResource: async (_source, cancellation) => { signal = cancellation; return pending.p; } });
	const files = resources.add(new RecordingResponseFiles());
	services.registerInstance(IChatResponseResourceFileSystemProvider, files);
	let opens = 0;
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { opens++; }, focusActiveEditor() { } });
	const widget = mount(resources, services);
	const artifact = { type: 'artifact' as const, artifact: { source: { type: 'resourceLink' as const, uri: 'mcp://resource/readme.md' }, mimeType: 'text/markdown', data: { type: 'text' as const, text: 'Original description' }, contentDigest: 'first', truncated: false } };
	widget.render([{ ...response, content: [artifact], attachmentSource: source }]);
	widget.element.querySelector<HTMLButtonElement>('.ash-chat-resources button')!.click();
	assert.equal(signal?.aborted, false);
	widget.render([{ ...response, content: [{ ...artifact, artifact: { ...artifact.artifact, data: { type: 'text', text: 'New description' }, contentDigest: 'second' } }], attachmentSource: source }]);
	assert.equal(signal?.aborted, true);
	await pending.error(new Error('Retired origin'));
	// Flush the async action's catch handler before inspecting its visible side effects.
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(opens, 0);
	assert.equal(files.associated.length, 0);
	assert.deepEqual((services.get(INotificationService) as TestNotificationService).model.getNotifications(), []);
});


test('Chinese model configuration errors offer settings and model selection without exposing CLI directions', () => {
	using resources = new DisposableStore();
	setNlsMessages('zh-CN', chineseCatalog.bundles);
	resources.add(toDisposable(resetNlsResolver));
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	const calls: string[] = [];
	const widget = resources.add(services.createInstance(ChatListWidget, container, {
		onDidRequestErrorAction: (action: ChatTurnErrorAction) => { calls.push(action.type); },
	}));
	const entry = {
		type: 'turnError' as const, entryId: 'config', turnId: 'turn', error: {
			code: 'modelConfiguration' as const, message: 'Configure the model context window in /config before sending a message.', retryable: false,
		}
	};
	widget.render([chatTranscriptListItem(entry)]);
	assert.equal(widget.element.querySelector('pre')?.textContent, '无法确定此模型的上下文窗口大小。');
	const buttons = Array.from(widget.element.querySelectorAll<HTMLButtonElement>('.ash-chat-turn-error-action'));
	assert.deepEqual(buttons.map(button => button.textContent), ['选择其他模型', '打开模型设置']);
	buttons[1].click();
	assert.deepEqual(calls, ['openModelSettings']);
	widget.render([chatTranscriptListItem(entry, { actionsEnabled: false })]);
	assert.equal(widget.element.querySelector('.ash-chat-turn-error-action'), null);
});

test('provider limit rows dispatch the permitted action once and retire actions with the failed turn', async () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const pending = new DeferredPromise<void>();
	const calls: string[] = [];
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	const widget = resources.add(services.createInstance(ChatListWidget, container, {
		onDidRequestErrorAction: async (action: ChatTurnErrorAction) => { calls.push(action.type); await pending.p; },
	}));
	const error = { type: 'turnError' as const, entryId: 'limit', turnId: 'turn', error: { code: 'rateLimited' as const, message: '<provider response>', retryable: true } };
	widget.render([chatTranscriptListItem(error)]);
	const actions = () => Array.from(widget.element.querySelectorAll<HTMLButtonElement>('.ash-chat-quota-error-actions button'));
	const [retry, model] = actions();
	assert.deepEqual(actions().map(button => button.textContent), ['Try again', 'Choose another model']);
	retry.click();
	model.click();
	assert.deepEqual(calls, ['retry']);
	assert.equal(model.getAttribute('aria-disabled'), 'true');
	await pending.complete();
	await Promise.resolve();
	assert.equal(model.hasAttribute('aria-disabled'), false);
	model.click();
	assert.deepEqual(calls, ['retry', 'chooseModel']);
	widget.render([chatTranscriptListItem(error, { actionsEnabled: false })]);
	assert.equal(actions().length, 0);
	retry.click();
	assert.deepEqual(calls, ['retry', 'chooseModel']);
	widget.render([chatTranscriptListItem({ ...error, error: { ...error.error, code: 'usageLimited' as const, retryable: false } })]);
	assert.deepEqual(actions().map(button => button.textContent), ['Choose another model']);
	assert.equal(widget.element.querySelector('pre')?.textContent, '<provider response>');
	assert.equal(chatTranscriptListItem({ ...error, error: { ...error.error, code: 'providerHttp' as const, retryable: false } }).action, undefined);
	assert.equal(chatTranscriptListItems([error], error.turnId, [], undefined, { archived: true })[0].action, undefined);
});

for (const locale of ['en', 'zh-CN']) {
	test(`renderer feedback presents plan, Advisor, failures and recovery actions in ${locale} without changing provider text`, () => {
		if (locale === 'zh-CN') setNlsMessages(locale, chineseCatalog.bundles);
		try {
			const plan = chatTranscriptListItem({ type: 'turnPlan', entryId: 'plan', turnId: 'turn', plan: { explanation: '说明 original', steps: [{ step: '用户步骤 original', status: 'inProgress' }] } });
			assert.equal(plan.text, locale === 'en' ? '说明 original\n\n- [ ] **In progress:** 用户步骤 original' : '说明 original\n\n- [ ] **进行中：** 用户步骤 original');
			const raw = 'Provider error <safe> 用户原文';
			const errors: readonly [TurnError['code'], string, string, string | undefined, string | undefined][] = [
				['connectionFailed', 'Could not connect to the model provider', '无法连接模型提供商', 'Try again', '重试'],
				['contextOverflow', 'Context limit', '上下文限制', 'Start new chat', '开始新聊天'],
				['modelConfiguration', 'Model configuration', '模型配置', 'Choose another model', '选择其他模型'],
				['modelRetired', 'Model retired', '模型已退役', 'Choose another model', '选择其他模型'],
				['modelUnavailable', 'Model unavailable', '模型不可用', 'Choose another model', '选择其他模型'],
				['providerCredentials', 'Authentication', '身份验证', 'Choose another model', '选择其他模型'],
				['providerAuth', 'Authentication', '身份验证', 'Choose another model', '选择其他模型'],
				['invalidRequest', 'Invalid request', '请求无效', 'Change approach', '改变方式'],
				['invalidResponse', 'Invalid response', '响应无效', 'Try again', '重试'],
				['completionPersistenceFailed', 'Save failed', '保存失败', 'Try again', '重试'],
				['interactionDeadlineElapsed', 'Interaction expired', '交互已过期', 'Try again', '重试'],
				['toolRepetition', 'Repeated tool failure', '工具反复失败', 'Change approach', '改变方式'],
				['rateLimited', 'Rate limit', '请求频率限制', 'Try again', '重试'],
				['usageLimited', 'Usage limit', '用量限制', 'Choose another model', '选择其他模型'],
				['worktreeCaptureFailed', 'Worktree capture failed', '工作树快照失败', 'Try again', '重试'],
			];
			for (const [code, english, chinese, actionEn, actionZh] of errors) {
				const item = chatTranscriptListItem({ type: 'turnError', entryId: code, turnId: 'turn', error: { code, message: raw, retryable: true } });
				assert.equal(item.text, raw);
				assert.equal(item.label, locale === 'en' ? english : chinese);
				assert.equal(item.action?.label, locale === 'en' ? actionEn : actionZh);
				assert.equal(item.isError, true);
			}
			const limited = chatTranscriptListItem({ type: 'turnError', entryId: 'limited', turnId: 'turn', error: { code: 'rateLimited', message: raw, retryable: true } });
			assert.equal(limited.secondaryAction?.label, locale === 'en' ? 'Choose another model' : '选择其他模型');
			const call: ThreadTranscriptEntry = { type: 'item', entryId: 'call', turnId: 'turn', transient: true, item: { type: 'toolCall', itemId: 'call', turnId: 'turn', toolCallId: 'advisor', name: 'advisor', argumentsJson: '{}' } };
			const pending = chatTranscriptListItems([call])[0];
			assert.equal(pending.text, locale === 'en' ? 'Consulting the selected model…' : '正在咨询所选模型…');
			assert.equal(pending.label, locale === 'en' ? 'Advisor' : '顾问');
			const result: ThreadTranscriptEntry = { type: 'item', entryId: 'result', turnId: 'turn', transient: false, item: { type: 'toolResult', itemId: 'result', turnId: 'turn', toolCallId: 'advisor', isError: false, text: JSON.stringify({ advice: raw, question: '问题原文', model: { provider: 'provider-I', model: 'model-Ω' }, sourceSequence: 3, usage: { inputTokens: 12 } }) } };
			const completed = chatTranscriptListItems([call, result])[0];
			assert.equal(completed.text, raw);
			assert.equal(completed.label, locale === 'en' ? 'Advisor · provider-I/model-Ω' : '顾问 · provider-I/model-Ω');
			assert.equal(completed.detail, locale === 'en' ? '问题原文 · Session sequence 3 · Tokens: 12 input · unknown output' : '问题原文 · 会话序号 3 · 令牌：输入 12 · 输出 未知');
			const output = chatTranscriptListItem({ type: 'toolOutput', entryId: 'orphan', turnId: 'turn', toolCallId: 'missing', stream: 'stderr', text: raw });
			assert.equal(output.label, locale === 'en' ? 'Tool stderr' : '工具标准错误');
			assert.equal(output.text, raw);
		} finally { resetNlsResolver(); }
	});
}


test('Opening a stored media row uses immutable read-only response bytes and retires the association with its source', async () => {
	using resources = new DisposableStore();
	const urls = browserEnvironment.window.URL;
	for (const key of ['createObjectURL', 'revokeObjectURL'] as const) {
		const descriptor = Object.getOwnPropertyDescriptor(urls, key);
		Object.defineProperty(urls, key, { configurable: true, value: key === 'createObjectURL' ? () => 'blob:fixture' : () => { } });
		resources.add(toDisposable(() => { if (descriptor) Object.defineProperty(urls, key, descriptor); else Reflect.deleteProperty(urls, key); }));
	}
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	const files = resources.add(new ChatResponseResourceFileSystemProvider());
	services.registerInstance(IChatResponseResourceFileSystemProvider, files);
	const data = new Uint8Array([1, 2, 3]);
	services.registerInstance(IAgentThreadService, { ...createDisconnectedRendererApi().thread, readAttachment: async () => ({ bytes: data, mimeType: 'image/png' }) });
	const opened: { resource: URI; readonly: boolean | undefined; }[] = [];
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async input => { opened.push({ resource: input.resource, readonly: input.readOnly }); }, focusActiveEditor() { } });
	const widget = mount(resources, services);
	widget.render([{ ...response, content: [image], attachmentSource: source }]);
	widget.element.querySelector<HTMLButtonElement>('.ash-chat-media > button')!.click();
	await new Promise(resolve => setTimeout(resolve, 0));
	const open = [...widget.element.querySelectorAll<HTMLButtonElement>('.ash-chat-media > button')].find(button => button.textContent === 'Open image')!;
	assert.equal(open.hidden, false);
	open.click();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(opened.length, 1);
	assert.equal(opened[0]!.readonly, true);
	assert.deepEqual((await files.readFile(opened[0]!.resource)).bytes, data);
	data.fill(0);
	assert.deepEqual((await files.readFile(opened[0]!.resource)).bytes, new Uint8Array([1, 2, 3]));
	widget.render([]);
	await assert.rejects(files.readFile(opened[0]!.resource), /no longer available/);
});
