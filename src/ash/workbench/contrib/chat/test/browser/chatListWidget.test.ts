import { parseMemoryReference } from '../../../../../platform/memories/common/memoriesService.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { expect } from '@playwright/test';
import type { IChatListItem } from '../../common/model/chatViewModel.js';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { createTestLanguageModelToolsService } from '../common/tools/testLanguageModelToolsService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { BrowserClipboardService } from '../../../../../platform/clipboard/browser/clipboardService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IChatSideChatService } from '../../common/chatSideChatService.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { StandaloneCommandService } from '../../../../../editor/standalone/browser/standaloneServices.js';
import { IChatMarkdownAnchorService } from '../../browser/widget/chatContentParts/chatMarkdownAnchorService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../common/promptSyntax/service/promptsServiceImpl.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IChatTipService } from '../../browser/chatTipService.js';
import { ChatInputTipPresenter } from '../../browser/widget/input/chatInputTipPresenter.js';
import { ChatInputNoticeHost } from '../../browser/widget/input/chatInputNoticeHost.js';
import { ILanguageModelToolsService } from '../../common/tools/languageModelToolsService.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { PromptLanguageFeaturesProvider } from '../../browser/promptSyntax/promptFileContributions.js';
import { MARKERS_OWNER_ID } from '../../common/promptSyntax/languageProviders/promptValidator.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { AccessibilitySupport, IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { getWindows } from '../../../../../base/browser/window.js';
import { PixelRatio } from '../../../../../base/browser/pixelRatio.js';
import { FontMeasurements } from '../../../../../editor/browser/config/fontMeasurements.js';
import { BareFontInfo } from '../../../../../editor/common/config/fontInfo.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IMarkerService, MarkerSeverity } from '../../../../../platform/markers/common/markers.js';
import { URI } from '../../../../../base/common/uri.js';
import { IAgentThreadService } from '../../../../../platform/agentHost/common/agentService.js';
import { createDisconnectedAgentThreadService } from '../../../../../platform/agentHost/browser/appServerAgentService.js';
import { buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { BrowserFileSearchService } from '../../../../../platform/search/browser/browserFileSearchService.js';
import { IFileSearchService } from '../../../../../platform/search/common/fileSearch.js';
import { getChatInputAccessibilityHelp } from '../../browser/actions/chatAccessibilityHelp.js';
import { ChatCopyActionRendering } from '../../browser/actions/chatCopyActions.js';
import { agentHostTurnDirectory } from '../../../sessions/common/agentHostSessionWorkspace.js';
import type { Turn } from '../../../../services/chat/common/chatService.js';
import { resetNlsResolver, setNlsMessages } from '../../../../../nls.js';
import { suite, suiteSetup, test } from 'mocha';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { createCodeEditorServices, createTestCodeEditor, registerCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { createTestEditorServices } from '../../../../test/common/testEditorServices.js';
import { BrowserLayoutService, ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { groupChatTools } from '../../browser/widget/chatContentParts/chatToolGroupSummary.js';
import { chatListItem, chatTranscriptListItems } from '../../common/model/chatViewModel.js';
import type { ThreadTranscriptEntry } from '../../../../services/chat/common/chatService.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { openChatMarkdownLink } from '../../browser/widget/chatWidget.js';
import { ChatListWidget } from '../../browser/widget/chatListWidget.js';
import '../../browser/chat.shared.contribution.js';
import { ChatConfiguration, ChatEditorConfiguration, ChatInputConfiguration } from '../../common/constants.js';
import { CodeEditorConfiguration } from '../../../codeEditor/common/editorConfiguration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IPathService } from '../../../../../platform/path/common/pathService.js';
import { IInstructionService } from '../../../../../platform/instructions/common/instructionService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { createTestPathService } from '../../../../test/common/workbenchHostTestServices.js';

const document = browserEnvironment.window.document;

function createChatListTestServices(resources: DisposableStore, parent?: Parameters<typeof createCodeEditorServices>[1]) {
	const services = createTestEditorServices(undefined, createCodeEditorServices(resources, parent));
	services.registerSingleton(ILayoutService, () => new BrowserLayoutService({ root: document.body }));
	return services;
}

test('revealing an empty transcript defers measurement and still renders the first reply', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
	widget.render([]);
	widget.setVisible(false);
	const viewport = widget.element.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
	let reads = 0;
	Object.defineProperty(viewport, 'clientHeight', { get: () => { reads++; return 300; } });
	widget.setVisible(true);
	assert.equal(reads, 0);
	widget.render([{ id: 'reply', type: 'agentMessage', text: 'Ready', transient: false }]);
	assert.ok(widget.getRowElement('reply'));
	assert.ok(reads > 0);
});

test('restoring mounted disclosures before native toggle preserves independent advisor and reasoning state', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
	const items: IChatListItem[] = [
		{ id: 'advisor', type: 'advisor', text: 'Advice', transient: false },
		{ id: 'reasoning', type: 'reasoning', text: 'Reasoning', transient: false },
	];
	widget.render(items);
	const advisor = widget.getRowElement('advisor')!.querySelector('details')!;
	const thinking = widget.getRowElement('reasoning')!.querySelector('details')!;
	const initial = widget.getViewState();
	advisor.querySelector('summary')!.click();
	thinking.querySelector('summary')!.click();
	assert.deepEqual([advisor.open, thinking.open], [false, true]);
	const toggled = widget.getViewState();
	widget.restoreViewState(initial, items);
	assert.deepEqual([advisor.open, thinking.open], [true, false]);
	widget.restoreViewState(toggled, items);
	assert.deepEqual([advisor.open, thinking.open], [false, true]);
});

test('Chat updates a structured Turn plan in place and keeps step text literal', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
	const plan = { id: 'plan', type: 'plan' as const, text: 'Prepare files', transient: false };
	const step = 'Review [untrusted](https://example.test)';
	widget.render([{ ...plan, plan: { explanation: '**Review plan**', steps: [{ step, status: 'inProgress' }] } }]);
	const row = widget.element.querySelector('[data-item-id="plan"]')!;
	assert.equal(row.querySelector('[aria-current="step"]')?.textContent, `In progress ${step}`);
	assert.equal(row.querySelector('strong')?.textContent, 'Review plan');
	assert.equal(row.querySelector('a'), null);
	widget.render([{ ...plan, plan: { steps: [{ step, status: 'completed' }] } }]);
	assert.equal(widget.element.querySelector('[data-item-id="plan"]'), row);
	assert.equal(row.querySelector('[data-status="completed"]')?.textContent, `Completed ${step}`);
	assert.equal(row.querySelector('[aria-current]'), null);
});

test('Chat renders connection-qualified conversation links without permitting script links', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const opened: string[] = [];
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), { onDidRequestLink: (target: string) => opened.push(target) });
	const link = buildOpenSessionLinkUri('session-1', 'peer-1', 'local').toString();
	widget.render([{ id: 'links', type: 'agentMessage', text: `[Conversation](${link}) [Script](javascript:alert%281%29)`, transient: false }]);
	const anchor = widget.element.querySelector<HTMLAnchorElement>('a[href]')!;
	assert.equal(anchor.getAttribute('href'), link);
	anchor.click();
	assert.deepEqual(opened, [link]);
	assert.equal(widget.element.querySelector('a[href^="javascript:"]'), null);
});

test('Chat exposes explicit file references as streamed destinations complete', async () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const opened: string[] = [];
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), { onDidRequestLink: (target: string) => opened.push(target) });
	const href = 'file:///workspace/src/main.ts#L12';
	const item = { id: 'stream', type: 'agentMessage' as const, transient: true };
	widget.render([{ ...item, text: '[Source](file:///workspace/src/main' }]);
	assert.equal(widget.element.querySelector('a[href^="file:"]'), null);

	widget.render([{ ...item, text: `[Source](${href}) [Network](file://other-host/share) \`[Code](${href})\`` }]);
	const anchors = widget.element.querySelectorAll<HTMLAnchorElement>('a[href^="file:"]');
	assert.equal(anchors.length, 1);
	assert.equal(anchors[0]!.textContent, 'Source');
	anchors[0]!.click();
	assert.deepEqual(opened, [href]);
	const openEditor = mock.fn<IEditorService['openEditor']>(async () => { });
	await openChatMarkdownLink(opened[0]!, undefined, { openEditor });
	assert.deepEqual(openEditor.mock.calls[0]?.arguments, [
		{ resource: URI.parse('file:///workspace/src/main.ts') },
		{ selection: new Range(12, 1, 12, 1) },
	]);
});

test('Chat opens PDF citations with a clean file identity and rejects unrelated or malformed fragments', async () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const openEditor = mock.fn<IEditorService['openEditor']>(async () => { });
	let opening: Promise<void> | undefined;
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), {
		onDidRequestLink: (target: string) => { opening = openChatMarkdownLink(target, undefined, { openEditor }); },
	});
	const uri = 'file:///workspace/Quarterly%20Review.PDF';
	const fragment = 'page=9&sha256=' + 'a'.repeat(64) + '&rect=100,200,300,400;500,600,700,800';
	widget.render([{ id: 'pdf', type: 'agentMessage', transient: false, text: '[p. 9](' + uri + '#' + fragment + ')' }]);
	const link = widget.element.querySelector<HTMLAnchorElement>('a[href^="file:"]')!;
	assert.equal(link.textContent, 'p. 9');
	link.click();
	await opening;
	assert.deepEqual(openEditor.mock.calls[0]?.arguments, [{ resource: URI.parse(uri) }, { resourceFragment: fragment }]);
	await openChatMarkdownLink(uri + '#page=3', undefined, { openEditor });
	assert.deepEqual(openEditor.mock.calls[1]?.arguments, [{ resource: URI.parse(uri) }, { resourceFragment: 'page=3' }]);
	await openChatMarkdownLink('vscode-remote://ssh-remote+host/src/report.pdf#' + encodeURIComponent(fragment), undefined, { openEditor });
	assert.deepEqual(openEditor.mock.calls[2]?.arguments, [
		{ resource: URI.parse('ash-remote://ssh+host/src/report.pdf') }, { resourceFragment: fragment },
	]);
	for (const target of [
		'file:///workspace/note.txt#' + fragment, 'file://host/share/file.pdf#' + fragment, uri + '?open=1#' + fragment,
		'vscode-remote://ssh-remote+host/src/report.pdf#page=0', 'ash-remote://ssh+host/src/file.ts#' + fragment,
		uri + '#page=0', uri + '#page=1&rect=1,2,3,4', uri + '#' + fragment + '&action=other',
		uri + '#' + fragment + ';1,2,1,3', uri + '#' + fragment + ';0,0,1000001,1',
		uri + '#' + fragment + ';1,2,3,4'.repeat(15), uri + '#' + fragment + '%0A',
	]) {
		await openChatMarkdownLink(target, undefined, { openEditor });
	}
	assert.equal(openEditor.mock.callCount(), 3);
});

test('Chat file anchors copy the focused resource and use the most specific editor association in either group', async () => {
	using resources = new DisposableStore();
	const workbench = resources.add(createChatListTestServices(resources));
	const services = resources.add(workbench.createChild());
	const copy = mock.fn<IClipboardService['writeResources']>(async () => { });
	const openEditor = mock.fn<IEditorService['openEditor']>(async () => { });
	services.registerInstance(IClipboardService, { writeResources: copy } as unknown as IClipboardService);
	services.registerInstance(IEditorService, { openEditor } as unknown as IEditorService);
	services.registerSingleton(ICommandService, () => services.createInstance(StandaloneCommandService));
	const configuration = services.get(IConfigurationService);
	await configuration.updateValue(ChatConfiguration.EditorAssociations, { '**/src/main.ts': 'ash.test.specific', '*.ts': 'ash.test.generic' });
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	let opening: Promise<void> | undefined;
	using widget = services.createInstance(ChatListWidget, container, {
		onDidRequestLink: (target: string) => { opening = openChatMarkdownLink(target, undefined, { openEditor }, configuration); },
	});
	const href = 'file:///workspace/src/main.ts#L12,3';
	const item = { id: 'file-anchor', type: 'agentMessage' as const, transient: false };
	widget.render([{ ...item, text: `[Source](${href})` }]);
	const anchor = widget.element.querySelector<HTMLAnchorElement>('.ash-chat-inline-anchor')!;
	const focus = services.get(IChatMarkdownAnchorService);
	anchor.focus();
	assert.equal(focus.lastFocusedAnchor?.element, anchor);
	anchor.click();
	await opening;
	const options = { selection: new Range(12, 3, 12, 3), preferredEditorId: 'ash.test.specific' };
	assert.deepEqual(openEditor.mock.calls[0]?.arguments, [{ resource: URI.file('/workspace/src/main.ts') }, options]);
	const keydown = (key: string, modifiers: KeyboardEventInit) => anchor.dispatchEvent(
		new browserEnvironment.window.KeyboardEvent('keydown', { key, ...modifiers, bubbles: true, cancelable: true }));
	assert.equal(keydown('c', isMacintosh ? { metaKey: true } : { ctrlKey: true }), false);
	assert.deepEqual(copy.mock.calls[0]?.arguments, [[URI.file('/workspace/src/main.ts')], 'copy']);
	assert.equal(keydown('Enter', { ctrlKey: true }), false);
	assert.deepEqual(openEditor.mock.calls[1]?.arguments, [
		{ resource: URI.file('/workspace/src/main.ts') }, options, 'sideGroup',
	]);
	await configuration.updateValue(ChatConfiguration.EditorAssociations, { '*.pdf': 'ash.test.reader' });
	const fragment = 'page=3&sha256=' + 'b'.repeat(64) + '&rect=10,20,30,40';
	widget.render([{ ...item, text: '[Page](file:///workspace/a.pdf#' + fragment + ')' }]);
	const pdfAnchor = widget.element.querySelector<HTMLAnchorElement>('.ash-chat-inline-anchor')!;
	pdfAnchor.focus();
	pdfAnchor.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
	assert.deepEqual(openEditor.mock.calls[2]?.arguments, [
		{ resource: URI.file('/workspace/a.pdf') }, { resourceFragment: fragment, preferredEditorId: 'ash.test.reader' }, 'sideGroup',
	]);
	widget.render([{ ...item, text: 'Reference removed' }]);
	assert.equal(focus.lastFocusedAnchor, undefined);
});

test('File purpose gives verified outputs one delivery card while keeping source links in context', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ash-chat-deliveries-'));
	try {
		const file = URI.file(join(root, 'paper list.docx'));
		await writeFile(file.fsPath, 'report');
		await mkdir(join(root, 'other'));
		await writeFile(join(root, 'other', 'paper list.docx'), 'other report');
		await writeFile(join(root, 'source.md'), 'evidence');
		using resources = new DisposableStore();
		const services = resources.add(resources.add(createChatListTestServices(resources)).createChild());
		const files = resources.add(new FileService());
		resources.add(files.registerProvider('file', resources.add(new DiskFileSystemProvider([URI.file(root)]))));
		services.registerInstance(IFileService, files);
		services.registerSingleton(IFileSearchService, () => services.createInstance(BrowserFileSearchService));
		const opened: string[] = [];
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {
			onDidRequestLink: (target: string) => opened.push(target),
		});
		const item: IChatListItem = {
			id: 'digest', type: 'agentMessage', transient: false,
			fileReferenceDirectory: agentHostTurnDirectory('session', { type: 'local', root }),
			text: [
				'[Digest](paper%20list.docx "purpose=output")',
				'[Alias](./paper%20list.docx "purpose=output")',
				'[Download](' + file.toString() + ')',
				'[Related](other/paper%20list.docx "purpose=output")',
				'[Prior report](paper%20list.docx "purpose=source")',
				'See [the report](paper%20list.docx) and [notes](source.md).',
				'[Line](source.md#L1 "purpose=output")',
				'[Website](https://example.test/ "purpose=output")',
				'[Absent](unknown.docx "purpose=output")',
				'[Folder](other "purpose=output")',
				'> [Quote](source.md "purpose=output")',
				'| Source |\n| --- |\n| [Table](source.md "purpose=output") |',
				'~~~\n[Sample](source.md "purpose=output")\n~~~',
			].join('\n\n'),
		};
		const cards = () => [...widget.element.querySelectorAll<HTMLButtonElement>('.ash-chat-created-artifact')];
		const visibleLinks = () => [...widget.element.querySelectorAll('a[href]')].filter(a => !a.closest('[hidden]')).map(a => a.textContent);
		widget.render([{ ...item, transient: true }]);
		assert.equal(cards().length, 0);
		widget.render([item]);
		await expect.poll(() => cards().length).toBe(2);
		await expect.poll(visibleLinks).toEqual(['Prior report', 'the report', 'notes', 'Line', 'Website', 'Quote', 'Table']);
		assert.deepEqual(cards().map(e => e.querySelector(':scope > span:nth-child(2)')?.textContent), ['Digest', 'Related']);
		cards()[0]!.click();
		assert.deepEqual(opened, [file.toString()]);
		const first = cards()[0];
		widget.render([{ ...item, files: [{ resource: file.toString(), label: 'Published' }] }]);
		assert.equal(cards().length, 2);
		assert.equal(cards()[0], first);
		assert.match(first!.textContent!, /Published/);
		widget.render([{ ...item, createdArtifactResource: file.toString() }]);
		assert.equal(cards().length, 1);
		assert.match(cards()[0]!.textContent!, /Related/);
		assert.ok(!visibleLinks().includes('Alias'));
		widget.render([{ ...item, text: '[Just a reference](paper%20list.docx)' }]);
		await expect.poll(visibleLinks).toEqual(['Just a reference']);
		assert.equal(cards().length, 0);
		widget.render([{ ...item, id: 'next', text: '[Revised](paper%20list.docx "purpose=output")' }]);
		await expect.poll(() => cards().length).toBe(1);
		assert.match(cards()[0]!.textContent!, /Revised/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('Chat opens explicit and plain-text file references at the correct line in each Git worktree', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ash-chat-references-'));
	try {
		const repository = join(root, 'repository');
		const git = (...args: string[]) => execFileSync('git', ['-C', repository, ...args], { stdio: 'pipe' });
		await mkdir(join(repository, 'src'), { recursive: true });
		await writeFile(join(repository, 'src/suite.rs'), 'first line\nsecond line\nthird line\n');
		git('init');
		git('add', '.');
		git('-c', 'commit.gpgsign=false', '-c', 'user.name=Ash Test', '-c', 'user.email=ash@example.invalid', 'commit', '-m', 'Seed test repository');
		const first = join(root, 'first');
		const second = join(root, 'second');
		git('worktree', 'add', '--detach', first);
		git('worktree', 'add', '--detach', second);
		await mkdir(join(second, 'other'));
		await writeFile(join(second, 'other/suite.rs'), 'another match');
		await writeFile(join(second, 'src/last.rs'), 'last search match');
		await writeFile(join(first, 'src/suite.rs'), 'first checkout\nsecond line\nthird line\n');
		await writeFile(join(second, 'src/suite.rs'), 'second checkout\nsecond line\nthird line\n');

		using resources = new DisposableStore();
		const workbench = resources.add(createChatListTestServices(resources));
		const services = resources.add(workbench.createChild());
		const files = resources.add(new FileService());
		resources.add(files.registerProvider('file', resources.add(new DiskFileSystemProvider([URI.file(first), URI.file(second)]))));
		services.registerInstance(IFileService, files);
		services.registerSingleton(IFileSearchService, () => services.createInstance(BrowserFileSearchService));
		const openEditor = mock.fn<IEditorService['openEditor']>(async () => { });
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {
			onDidRequestLink: (target: string) => { void openChatMarkdownLink(target, undefined, { openEditor }); },
		});
		const entries: ThreadTranscriptEntry[] = [
			{
				type: 'item', entryId: 'first', turnId: 'one', transient: false, item: {
					type: 'agentMessage', itemId: 'first', turnId: 'one',
					text: '[first](src/suite.rs#L2) and `src/suite.rs:3` or suite.rs:2.',
				}
			},
			{
				type: 'item', entryId: 'second', turnId: 'two', transient: false, item: {
					type: 'agentMessage', itemId: 'second', turnId: 'two',
					text: '[second](src/suite.rs#L3), [missing](missing/suite.rs#L2), `suite.rs`, `Command::output()`, and last.rs.',
				}
			},
		];
		const turns = [
			{ turnId: 'one', directory: { type: 'local', root: first } },
			{ turnId: 'two', directory: { type: 'local', root: second } },
		] as const;
		const zero = { reported: 0, complete: true };
		const history: Turn[] = turns.map(turn => ({
			...turn, status: 'completed', execution: 'agent', kind: 'coding', approvalMode: 'manual', items: [],
			usage: { modelInvocations: 0, inputTokens: zero, outputTokens: zero, cachedInputTokens: zero, cacheWriteInputTokens: zero, cacheReadInputTokens: zero, reasoningTokens: zero },
		}));
		const replies = chatTranscriptListItems(entries, 'two', history, {
			sessionId: 'session', threadId: 'thread',
			directoryForTurn: turn => agentHostTurnDirectory('session', turn.directory),
		});
		widget.render(replies.map(reply => ({ ...reply, transient: true })));
		assert.equal(widget.element.querySelector('a[href^="file:"]'), null);
		widget.render(replies);

		const ready = new DeferredPromise<void>();
		const resolved = () => {
			if (widget.element.querySelectorAll('a[href^="file:"]').length === 5) void ready.complete();
		};
		const observer = new document.defaultView!.MutationObserver(resolved);
		observer.observe(widget.element, { subtree: true, childList: true, attributes: true });
		try { resolved(); await ready.p; }
		finally { observer.disconnect(); }

		const firstReply = widget.element.querySelector('[data-item-id="first"]')!;
		const secondReply = widget.element.querySelector('[data-item-id="second"]')!;
		assert.deepEqual([...firstReply.querySelectorAll('a[href]')].map(anchor => anchor.textContent), ['first', 'src/suite.rs:3', 'suite.rs:2']);
		assert.deepEqual([...secondReply.querySelectorAll('a[href]')].map(anchor => anchor.textContent), ['second', 'last.rs']);
		assert.deepEqual([...secondReply.querySelectorAll('code')].map(code => code.textContent), ['suite.rs', 'Command::output()']);
		assert.equal(secondReply.querySelector('a:not([href])')?.textContent, 'missing');
		secondReply.querySelector<HTMLAnchorElement>('a[href]')!.click();
		for (const anchor of firstReply.querySelectorAll<HTMLAnchorElement>('a[href]')) anchor.click();
		assert.deepEqual(openEditor.mock.calls.map(call => call.arguments), [
			[{ resource: URI.file(join(second, 'src/suite.rs')) }, { selection: new Range(3, 1, 3, 1) }],
			[{ resource: URI.file(join(first, 'src/suite.rs')) }, { selection: new Range(2, 1, 2, 1) }],
			[{ resource: URI.file(join(first, 'src/suite.rs')) }, { selection: new Range(3, 1, 3, 1) }],
			[{ resource: URI.file(join(first, 'src/suite.rs')) }, { selection: new Range(2, 1, 2, 1) }],
		]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('Chat tips use injected Markdown opening and share dismissal across composers', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const dismissed = resources.add(new Emitter<void>());
	let visible = true;
	const tips = {
		_serviceBrand: undefined,
		onDidChangeTips: dismissed.event,
		registerTipProvider: () => toDisposable(() => { }),
		getWelcomeTip: () => visible ? { id: 'documentation', content: new MarkdownString('[Docs](https://example.com/tip)') } : undefined,
		dismissTip: () => { visible = false; dismissed.fire(); },
		clearDismissedTips: () => { },
	};
	services.registerInstance(IChatTipService, tips);
	const opened: string[] = [];
	services.get(IOpenerService).setDefaultExternalOpener({ openExternal: async href => { opened.push(href); return true; } });
	const container = document.createElement('main');
	const focused: string[] = [];
	using noticeHost = new ChatInputNoticeHost(() => { focused.push('workbench'); });
	using workbench = services.createInstance(ChatInputTipPresenter, { container, isEligible: () => true, focusInput: () => { focused.push('workbench'); } }, noticeHost);
	using coworkNoticeHost = new ChatInputNoticeHost(() => { focused.push('cowork'); });
	const secondContainer = document.createElement('main');
	using cowork = services.createInstance(ChatInputTipPresenter, { container: secondContainer, isEligible: () => true, focusInput: () => { focused.push('cowork'); } }, coworkNoticeHost);
	workbench.current!.domNode.querySelector<HTMLAnchorElement>('a')!.click();
	cowork.current!.domNode.querySelector<HTMLAnchorElement>('a')!.click();
	assert.deepEqual(opened, ['https://example.com/tip', 'https://example.com/tip']);
	workbench.current!.domNode.querySelector<HTMLButtonElement>('button')!.click();
	assert.deepEqual({ children: container.childElementCount, secondChildren: secondContainer.childElementCount, focused }, { children: 0, secondChildren: 0, focused: ['workbench'] });
});

suite('Chat hidden response resources', () => {
	suiteSetup(() => {
		// These facilities belong to the shared test window, beyond a single widget's lifetime.
		getWindows();
		const window = browserEnvironment.window as unknown as Window;
		PixelRatio.getInstance(window);
		FontMeasurements.readFontInfo(window, BareFontInfo._create('monospace', 'normal', 14, 'normal', 'normal', 20, 0, 1, true));
	});
	ensureNoDisposablesAreLeakedInTestSuite();
	test('hidden response code blocks release editors and restore selection with current content', () => {
		using resources = new DisposableStore();
		const services = resources.add(createChatListTestServices(resources));
		services.registerInstance(IAccessibilityService, {
			_serviceBrand: undefined,
			onDidChangeScreenReaderOptimized: Event.None,
			onDidChangeReducedMotion: Event.None,
			onDidChangeReducedTransparency: Event.None,
			onDidChangeLinkUnderlines: Event.None,
			alwaysUnderlineAccessKeys: async () => false,
			isScreenReaderOptimized: () => false,
			isMotionReduced: () => false,
			isTransparencyReduced: () => false,
			getAccessibilitySupport: () => AccessibilitySupport.Disabled,
			setAccessibilitySupport: () => { },
			alert: () => { },
			status: () => { },
		});
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
		const items = (value: number) => [{ id: 'reply', type: 'agentMessage' as const, text: `\`\`\`ts\nconst value = ${value};\n\`\`\``, transient: false }];
		widget.render(items(1));
		const block = widget.element.querySelector('.ash-chat-code-block');
		assert.ok(block);
		const editors = services.get(ICodeEditorService);
		const [editor] = editors.listCodeEditors();
		const original = editor?.getModel();
		assert.equal(original?.getValue(), 'const value = 1;');
		assert.ok(editor && original);
		editor.setSelection({ startLineNumber: 1, startColumn: 7, endLineNumber: 1, endColumn: 12 });
		const selection = editor.getSelections();
		widget.setVisible(false);
		assert.deepEqual(editors.listCodeEditors(), []);
		assert.equal(original.isDisposed(), true);
		widget.render(items(2));
		assert.deepEqual(editors.listCodeEditors(), [], 'Hidden streaming updates must not recreate editors');
		assert.equal(widget.element.querySelector('.ash-chat-code-block'), block);
		widget.setVisible(true);
		const [restored] = editors.listCodeEditors();
		assert.ok(restored);
		assert.notEqual(restored, editor);
		assert.equal(restored.getModel()?.getValue(), 'const value = 2;');
		assert.deepEqual(restored.getSelections(), selection);
		assert.equal(widget.element.querySelector('.ash-chat-code-block'), block);
		widget.setVisible(false);
		assert.deepEqual(editors.listCodeEditors(), []);
		widget.setVisible(true);
		const [restoredAgain] = editors.listCodeEditors();
		assert.ok(restoredAgain);
		assert.equal(restoredAgain.getModel()?.getValue(), 'const value = 2;');
		assert.deepEqual(restoredAgain.getSelections(), selection);
	});
});

test('code blocks inherit editor typography, retain their nodes on updates, and reset independently of message input', async () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const configuration = services.get(IConfigurationService);
	await configuration.updateValue(CodeEditorConfiguration.fontFamily, 'Fira Code');
	await configuration.updateValue(CodeEditorConfiguration.fontSize, 16);
	await configuration.updateValue(CodeEditorConfiguration.lineHeight, 25);
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
	widget.render([{ id: 'reply', type: 'agentMessage', text: 'Text with `inline code`.\n\n```ts\nconst value = 1;\n```', transient: false }]);
	const transcript = widget.element.querySelector<HTMLElement>('[role="log"]')!;
	const code = transcript.querySelector<HTMLElement>('.ash-chat-code-block .stanza-editor')!;
	const inlineCode = transcript.querySelector('p code')!;
	assert.match(transcript.style.getPropertyValue('--ash-chat-code-font-family'), /^"Fira Code",/u);
	assert.equal(transcript.style.getPropertyValue('--ash-chat-code-font-size'), '16px');
	assert.equal(transcript.style.getPropertyValue('--ash-chat-code-line-height'), '25px');
	await configuration.updateValue(ChatEditorConfiguration.fontFamily, 'Courier New');
	await configuration.updateValue(ChatEditorConfiguration.fontSize, 20);
	await configuration.updateValue(ChatEditorConfiguration.lineHeight, 32);
	await configuration.updateValue(ChatEditorConfiguration.wordWrap, 'on');
	assert.equal(transcript.querySelector('.ash-chat-code-block .stanza-editor'), code);
	assert.equal(code.style.fontSize, '20px');
	assert.equal(code.style.lineHeight, '32px');
	assert.equal(transcript.querySelector('p code'), inlineCode);
	assert.match(transcript.style.getPropertyValue('--ash-chat-code-font-family'), /^"Courier New",/u);
	assert.equal(transcript.style.getPropertyValue('--ash-chat-code-font-size'), '20px');
	assert.equal(transcript.style.getPropertyValue('--ash-chat-code-line-height'), '32px');
	assert.equal(widget.element.classList.contains('code-word-wrap'), true);
	await configuration.updateValue(CodeEditorConfiguration.fontSize, 18);
	await configuration.updateValue(ChatInputConfiguration.fontSize, 22);
	assert.equal(transcript.style.getPropertyValue('--ash-chat-code-font-size'), '20px');
	assert.equal(configuration.getValue(CodeEditorConfiguration.fontSize), 18);
	assert.equal(configuration.getValue(ChatInputConfiguration.fontSize), 22);
	for (const key of Object.values(ChatEditorConfiguration)) await configuration.updateValue(key, undefined);
	assert.equal(transcript.style.getPropertyValue('--ash-chat-code-font-size'), '18px');
	assert.equal(transcript.style.getPropertyValue('--ash-chat-code-line-height'), '25px');
	assert.equal(widget.element.classList.contains('code-word-wrap'), false);
	widget.dispose();
	await configuration.updateValue(CodeEditorConfiguration.fontSize, 24);
	assert.equal(transcript.style.getPropertyValue('--ash-chat-code-font-size'), '18px');
});

test('code block settings reject invalid persisted values without changing the active preferences', async () => {
	using resources = new DisposableStore();
	const configuration = createCodeEditorServices(resources).get(IConfigurationService);
	for (const [key, value] of [
		[ChatEditorConfiguration.fontFamily, 'Menlo\nArial'],
		[ChatEditorConfiguration.fontSize, 7],
		[ChatEditorConfiguration.fontSize, 12.5],
		[ChatEditorConfiguration.lineHeight, -1],
		[ChatEditorConfiguration.lineHeight, 7],
		[ChatEditorConfiguration.wordWrap, true],
	] as const) await assert.rejects(configuration.updateValue(key, value));
	assert.deepEqual(Object.values(ChatEditorConfiguration).map(key => configuration.getValue(key)), ['', 0, 0, 'off']);
});


test('tool evidence is Turn-scoped and keeps result-before-call and orphan output', () => {
	const call = (turnId: string): ThreadTranscriptEntry => ({ type: 'item', entryId: `call:${turnId}`, turnId, transient: false, item: { type: 'toolCall', itemId: `call:${turnId}`, turnId, toolCallId: 'reused', name: 'read', argumentsJson: '{}' } });
	const result: ThreadTranscriptEntry = { type: 'item', entryId: 'result', turnId: 'first', transient: false, item: { type: 'toolResult', itemId: 'result', turnId: 'first', toolCallId: 'reused', text: 'first result', isError: false } };
	const output: ThreadTranscriptEntry = { type: 'toolOutput', entryId: 'output', turnId: 'second', toolCallId: 'reused', stream: 'stdout', text: 'second output' };
	const orphan: ThreadTranscriptEntry = { type: 'toolOutput', entryId: 'orphan', turnId: 'third', toolCallId: 'missing', stream: 'stderr', text: 'orphan output' };
	const items = chatTranscriptListItems([result, call('first'), output, call('second'), orphan]);
	assert.deepEqual(items.map(item => item.id), ['call:first', 'call:second', 'orphan']);
	assert.equal(items[0].toolInvocation?.result?.text, 'first result');
	assert.deepEqual(items[0].toolInvocation?.output, []);
	assert.equal(items[1].toolInvocation?.result, undefined);
	assert.deepEqual(items[1].toolInvocation?.output, [output]);
	assert.equal(items[2].text, 'orphan output');
	assert.equal(chatTranscriptListItems([result])[0].text, 'first result');
	const stopped = chatTranscriptListItems([call('second'), { type: 'turnError', entryId: 'error', turnId: 'second', error: { code: 'connectionFailed', message: 'lost', retryable: true } }]);
	assert.equal(stopped[0].toolInvocation?.stopped, true);
	assert.equal(stopped[0].transient, false);
});

test('virtual replies notify Find on append and defer stale or structural updates to a full render', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), { virtualizeHistoryFrom: constObservable(1) });
	const reply: IChatListItem = { id: 'reply', type: 'agentMessage', text: 'First', transient: true };
	const items = [reply, ...Array.from({ length: 100 }, (_, index) => ({ ...reply, id: String(index), transient: false }))];
	widget.render(items);
	assert.equal(widget.getRowElement(reply.id), undefined);
	const changes: string[] = [];
	using listener = widget.onDidChangeFindableContent(() => changes.push(widget.getItems()[0].text));
	const appended = { ...reply, text: 'First response' };
	assert.equal(widget.tryQueueStreamingResponse({ previousText: reply.text, item: appended }), true);
	assert.deepEqual(changes, [appended.text]);
	assert.equal(items[0], reply);
	assert.equal(widget.getRowElement(reply.id), undefined);
	const next = { ...appended, text: 'First response continued' };
	assert.equal(widget.tryQueueStreamingResponse({ previousText: reply.text, item: next }), false);
	assert.equal(widget.tryQueueStreamingResponse({ previousText: appended.text, item: { ...next, transient: false } }), false);
	assert.equal(widget.tryQueueStreamingResponse({ previousText: appended.text, item: { ...next, canForkAfterResponse: true } }), false);
	assert.equal(widget.getItems()[0], appended);
	assert.deepEqual(changes, [appended.text]);
});

test('Chat keeps logical focus on a reply through history insertion, a new snapshot and removal', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	using widget = services.createInstance(ChatListWidget, container, { virtualizeHistoryFrom: constObservable(1) });
	const request: IChatListItem = { id: 'request', type: 'userMessage', text: 'Question', transient: false };
	const reply: IChatListItem = { id: 'reply', type: 'agentMessage', text: 'Answer', transient: true };
	widget.render([request, reply]);
	assert.equal(widget.getFocus(), undefined);
	const log = widget.element.querySelector('[role="log"]')!;
	assert.equal(log.querySelector('[role="tree"], [role="treeitem"]'), null);
	widget.focus(reply);
	assert.equal(widget.getFocus(), reply);
	const earlier = { ...request, id: 'earlier' };
	const completed = { ...reply, text: 'Updated answer', transient: false };
	widget.render([earlier, request, completed]);
	assert.equal(widget.getFocus(), completed);
	assert.equal(widget.getSibling(completed, 'previous'), request);
	assert.equal(widget.getViewState().lastFocusedItemId, reply.id);
	widget.render([earlier, request]);
	assert.equal(widget.getFocus(), undefined);
	assert.equal(widget.getRowElement(reply.id), undefined);
});

test('accessible transcript reads current retained messages in display order after updates and removals', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const container = document.createElement('main'); document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	using widget = services.createInstance(ChatListWidget, container, {});
	const first: IChatListItem = { id: 'first', type: 'agentMessage', text: 'First response', transient: true };
	const second: IChatListItem = { id: 'second', type: 'agentMessage', text: 'Second response', transient: false };
	widget.render([first, second]);
	widget.element.querySelector<HTMLElement>('[data-item-id="first"]')!.focus();
	using provider = services.invokeFunction(accessor => AccessibleViewRegistry.getImplementations().filter(item => item.type === AccessibleViewType.View && item.name.startsWith('chatTranscript-')).map(item => item.getProvider(accessor)).find(item => item !== undefined)!);
	assert.match(provider.provideContent(), /First response[\s\S]*Second response/);
	widget.render([second, { ...first, text: 'Updated response', transient: false }]);
	assert.match(provider.provideContent(), /Second response[\s\S]*Updated response/);
	assert.doesNotMatch(provider.provideContent(), /First response/);
	widget.render([second]);
	assert.match(provider.provideContent(), /Second response/);
	assert.doesNotMatch(provider.provideContent(), /Updated response/);
});

test('Chat groups adjacent artifact calls, retains nested focus and leaves approvals visible', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	services.registerInstance(IAgentThreadService, createDisconnectedAgentThreadService(async operation => { throw new Error(operation); }));
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	using widget = services.createInstance(ChatListWidget, container, {});
	const call = (id: string, name: string, turnId = 'turn'): ThreadTranscriptEntry => ({
		type: 'item', entryId: id, turnId, transient: false, item: {
			type: 'toolCall', itemId: id, turnId, toolCallId: id, name, argumentsJson: '{}',
			binding: { sourceChain: [{ type: 'product', component: 'ash-app-tools' }], registryGeneration: 1, definitionDigest: 'digest', caller: { type: 'direct' } },
		},
	});
	const entries: ThreadTranscriptEntry[] = [
		call('read', 'read_bound_artifact'),
		{ type: 'item', entryId: 'response', turnId: 'turn', transient: false, item: { type: 'toolResult', itemId: 'response', turnId: 'turn', toolCallId: 'read', text: '{"title":"Budget"}', isError: false } },
	];
	const render = () => widget.render(groupChatTools(chatTranscriptListItems(entries)));
	render();
	const group = widget.element.querySelector<HTMLDetailsElement>('.ash-chat-tool-group > details')!;
	assert.equal(group.open, true);
	assert.equal(group.querySelector('summary')!.hidden, true);
	const row = group.querySelector<HTMLDetailsElement>('.ash-chat-tool-invocation')!;
	assert.match(row.querySelector('summary')!.textContent!, /Budget/);
	row.open = true;
	row.querySelector('summary')!.focus();
	assert.deepEqual([...row.querySelectorAll('.ash-chat-tool-io-section[open]:not([hidden]) > summary')].map(element => element.textContent), ['Request', 'Response']);
	entries.push(call('edit', 'edit_bound_sheet'));
	render();
	assert.equal(widget.element.querySelector('.ash-chat-tool-group > details'), group);
	assert.equal(document.activeElement, row.querySelector('summary'));
	assert.equal(group.querySelectorAll('.ash-chat-tool-invocation').length, 2);
	assert.equal(group.querySelector('summary')!.hidden, false);
	assert.equal(group.open, true);
	const state = widget.getViewState();
	using restored = services.createInstance(ChatListWidget, container, {});
	restored.restoreViewState(state, groupChatTools(chatTranscriptListItems(entries)));
	assert.equal(restored.element.querySelector<HTMLDetailsElement>('.ash-chat-tool-group > details')!.open, true);
	assert.equal(restored.element.querySelector<HTMLDetailsElement>('.ash-chat-tool-invocation')!.open, true);
	entries.push(call('next', 'create_artifact', 'next'));
	const items = chatTranscriptListItems(entries);
	assert.equal(groupChatTools(items).length, 2);
	assert.equal(groupChatTools(items.map(item => item.id === 'edit' ? { ...item, toolInvocation: { ...item.toolInvocation!, waitingFor: 'approval' } } : item)).length, 3);
});

test('Native creation cards suppress only the matching delivery in the same turn', () => {
	const resource = URI.file('/workspace/report.md').toString();
	const creation = (id: string, isError = false): IChatListItem => ({
		id, type: 'toolCall', transient: false, text: 'Create',
		toolInvocation: {
			call: {
				type: 'toolCall', itemId: id, turnId: 'turn', toolCallId: id, name: 'create_artifact', argumentsJson: '{}',
				binding: { sourceChain: [{ type: 'product', component: 'ash-app-tools' }], registryGeneration: 1, definitionDigest: 'digest', caller: { type: 'direct' } },
			},
			result: { type: 'toolResult', itemId: id + '-result', turnId: 'turn', toolCallId: id, text: '', isError },
			stopped: false, output: [],
		},
	});
	const reply = (id: string, turnId: string): IChatListItem => ({
		id, type: 'agentMessage', text: 'Report', transient: false,
		feedbackSource: { sessionId: 'session', threadId: 'thread', turnId, itemId: id },
		files: [{ resource, label: 'Report' }],
	});
	const activity = {
		cardForTurn: () => ({
			resource, title: 'Report', detail: 'Document', icon: { id: 'file' },
			command: 'test.open', args: [], toolbar: MenuId.ChatMessageFooter,
		})
	};
	const delivered = reply('one', 'turn');
	const rows = groupChatTools([
		creation('first'), reply('intermediate', 'turn'), creation('second'), delivered, reply('revision', 'next'),
	], activity);
	assert.equal(rows.filter(row => row.toolGroup?.card).length, 1);
	assert.equal(rows[3]!.createdArtifactResource, resource);
	assert.equal(rows[4]!.createdArtifactResource, undefined);
	assert.equal(delivered.createdArtifactResource, undefined);
	assert.equal(groupChatTools([creation('failed', true), delivered], activity)[1]!.createdArtifactResource, undefined);
	assert.equal(groupChatTools([creation('unbound'), delivered])[1]!.createdArtifactResource, undefined);
});

test('Chat counts distinct file targets and commands without hiding failures or mutating approval evidence', () => {
	const calls = ['a.md', 'b.md', 'a.md', ''].map((path, index): IChatListItem => {
		const id = String(index);
		return {
			id, type: 'toolCall', transient: false, text: 'evidence',
			toolInvocation: {
				call: {
					type: 'toolCall', itemId: id, turnId: 'turn', toolCallId: id, name: path ? 'read_file' : 'shell-command', argumentsJson: '{}',
					binding: {
						registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [], caller: { type: 'direct' },
						activity: path ? { type: 'fileRead', path, offset: 1, limit: 100 } : { type: 'command', program: 'pwd', arguments: [], workingDirectory: '/workspace' }
					},
				},
				result: { type: 'toolResult', itemId: 'r' + id, turnId: 'turn', toolCallId: id, text: 'ok', isError: false },
				output: [], stopped: false,
			},
		};
	});
	assert.equal(groupChatTools(calls)[0].text, 'Read 2 files and ran a command');
	assert.equal(calls.filter(row => row.toolInvocation).length, 4);
	const waiting = { ...calls[0].toolInvocation!, result: undefined, waitingFor: 'approval' as const };
	const waitingRows = groupChatTools([{ ...calls[0], toolInvocation: waiting }, ...calls.slice(1)]);
	assert.equal(waitingRows[0].toolInvocation, waiting);
	assert.equal(waitingRows[1].toolGroup?.calls.length, 3);
	const failed = { ...calls[0].toolInvocation!, result: { ...calls[0].toolInvocation!.result!, isError: true } };
	assert.match(groupChatTools([{ ...calls[0], toolInvocation: failed }, ...calls.slice(1)])[0].text, /failed/);
	const running = { ...calls[0].toolInvocation!, result: undefined, executionStarted: true };
	assert.equal(groupChatTools([{ ...calls[0], toolInvocation: running }, ...calls.slice(1)])[0].text, 'Reading a file');
});

test('Grouped file links require a successful file activity inside the original directory', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	services.registerInstance(IAgentThreadService, createDisconnectedAgentThreadService(async operation => { throw new Error(operation); }));
	const opened: string[] = [];
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), { onDidRequestLink: (target: string) => opened.push(target) });
	const render = (path: string, isError = false) => widget.render(groupChatTools([{
		id: 'read', type: 'toolCall', text: 'read', transient: false,
		fileReferenceDirectory: { resource: URI.file('/workspace'), target: { type: 'workspace', dirId: 'first' } },
		toolInvocation: {
			call: {
				type: 'toolCall', itemId: 'read', turnId: 'turn', toolCallId: 'read', name: 'read_file', argumentsJson: '{}',
				binding: {
					registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [], caller: { type: 'direct' },
					activity: { type: 'fileRead', path, offset: 1, limit: 100 }
				},
			},
			result: { type: 'toolResult', itemId: 'result', turnId: 'turn', toolCallId: 'read', text: 'evidence', isError },
			stopped: false, output: [],
		},
	}]));
	render('notes/report #1.md');
	const link = widget.element.querySelector<HTMLAnchorElement>('summary a')!;
	assert.equal(link.textContent, 'report #1.md');
	link.click();
	assert.deepEqual(opened, [URI.file('/workspace/notes/report #1.md').toString()]);
	assert.equal(widget.element.querySelector<HTMLDetailsElement>('.ash-chat-tool-invocation')!.open, false);
	render('../outside.txt');
	assert.equal(widget.element.querySelector('summary a'), null);
	render('/workspace/../outside.txt');
	assert.equal(widget.element.querySelector('summary a'), null);
	render('notes/report #1.md', true);
	assert.equal(widget.element.querySelector('summary a'), null);
});

test('streaming tool content preserves disclosure focus, failure state and restored expansion', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	services.registerInstance(IAgentThreadService, createDisconnectedAgentThreadService(async operation => { throw new Error(operation); }));
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	using widget = services.createInstance(ChatListWidget, container, {});
	const entries: ThreadTranscriptEntry[] = [{ type: 'item', entryId: 'call', turnId: 'turn', transient: false, item: { type: 'toolCall', itemId: 'call', turnId: 'turn', toolCallId: 'tool', name: 'shell', argumentsJson: '{}' } }];
	widget.render(chatTranscriptListItems(entries));
	const disclosure = widget.element.querySelector<HTMLDetailsElement>('details')!;
	const summary = disclosure.querySelector<HTMLElement>('summary')!;
	assert.equal(disclosure.open, false);
	disclosure.open = true;
	summary.focus();
	entries.push({ type: 'toolOutput', entryId: 'stdout', turnId: 'turn', toolCallId: 'tool', stream: 'stdout', text: '<img src=x onerror=alert(1)>' });
	widget.render(chatTranscriptListItems(entries));
	assert.equal(widget.element.querySelector('details'), disclosure);
	assert.equal(disclosure.open, true);
	assert.equal(document.activeElement, summary);
	assert.equal(disclosure.querySelector('img'), null);
	assert.match(disclosure.textContent!, /Standard output\n<img/);
	entries.push({ type: 'item', entryId: 'result', turnId: 'turn', transient: false, item: { type: 'toolResult', itemId: 'result', turnId: 'turn', toolCallId: 'tool', text: 'rejected', isError: true } });
	widget.render(chatTranscriptListItems(entries));
	assert.equal(summary.textContent, 'shell · Failed');
	assert.equal(disclosure.classList.contains('error'), true);
	assert.equal(document.activeElement, summary);
	const provider = services.invokeFunction(accessor => AccessibleViewRegistry.getImplementations().filter(implementation => implementation.type === AccessibleViewType.View && implementation.name.startsWith('chatTranscript-')).map(implementation => implementation.getProvider(accessor)).find(provider => provider !== undefined)!);
	assert.match(provider.provideContent(), /Standard output\n<img/);
	provider.dispose();
	assert.equal(document.activeElement, summary);
	const help = services.invokeFunction(accessor => AccessibleViewRegistry.getImplementations().filter(implementation => implementation.type === AccessibleViewType.Help && implementation.name.startsWith('chatTranscript-')).map(implementation => implementation.getProvider(accessor)).find(provider => provider !== undefined)!);
	assert.match(help.provideContent(), /tool summary/);
	help.dispose();
	const state = widget.getViewState();
	using restored = services.createInstance(ChatListWidget, document.createElement('main'), {});
	restored.restoreViewState(state, chatTranscriptListItems(entries));
	assert.equal(restored.element.querySelector<HTMLDetailsElement>('details')!.open, true);
	widget.render([]);
	assert.equal(disclosure.isConnected, false);
});

test('Skill activity uses the Chinese locale', () => {
	setNlsMessages('zh-CN', chineseCatalog.bundles);
	try {
		const items = chatTranscriptListItems([
			{ type: 'skillLoad', entryId: 'one', turnId: 'turn', skill: { name: 'review', source: 'project', reason: 'explicit' } },
			{ type: 'skillLoad', entryId: 'two', turnId: 'turn', skill: { name: 'design', source: 'built-in', reason: 'automatic' } },
		]);
		assert.deepEqual(items.map(item => [item.label, item.text]), [['已加载 Skill · review', '手动指定'], ['已加载 Skill · design', '自动选中']]);
		assert.match(getChatInputAccessibilityHelp('', false, false), /查看已加载的 Skill/u);
	} finally { resetNlsResolver(); }
});

test('tool invocation summaries and sections use the Chinese locale', () => {
	setNlsMessages('zh-CN', chineseCatalog.bundles);
	try {
		using resources = new DisposableStore();
		const services = resources.add(createChatListTestServices(resources));
		services.registerInstance(IAgentThreadService, createDisconnectedAgentThreadService(async operation => { throw new Error(operation); }));
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
		widget.render(chatTranscriptListItems([{ type: 'item', entryId: 'call', turnId: 'turn', transient: false, item: { type: 'toolCall', itemId: 'call', turnId: 'turn', toolCallId: 'read', name: 'read', argumentsJson: '{}' } }]));
		assert.equal(widget.element.querySelector('summary')!.textContent, 'read · 等待结果');
		assert.match(widget.element.textContent!, /输入\n\{\}/);
		assert.equal(widget.element.querySelector('[role="log"]')!.getAttribute('aria-label'), '聊天记录');
		assert.match(getChatInputAccessibilityHelp('', false, false), /按 Tab 聚焦回复中的文件链接，按 Enter 打开文件并跳到引用的行/u);
	} finally { resetNlsResolver(); }
});


test('streaming Markdown reuses static blocks and code editors, then releases rewritten code', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
	const text = 'Stable text.\n\n```ts\nconst a = 1;';
	widget.render([{ id: 'reply', type: 'agentMessage', text, transient: true }]);
	const paragraph = widget.element.querySelector('p');
	const code = widget.element.querySelector('.stanza-editor');
	widget.render([{ id: 'reply', type: 'agentMessage', text: `${text}\nconst b = 2;`, transient: true }]);
	assert.equal(widget.element.querySelector('p'), paragraph);
	assert.equal(widget.element.querySelector('.stanza-editor'), code);
	widget.render([{ id: 'reply', type: 'agentMessage', text: `${text}\nconst b = 2;\n\x60\x60\x60\n\nDone.`, transient: false }]);
	assert.equal(widget.element.querySelector('p'), paragraph);
	assert.equal(widget.element.querySelector('.stanza-editor'), code);
	widget.render([{ id: 'reply', type: 'agentMessage', text: 'Replacement', transient: false }]);
	assert.equal(widget.element.querySelector('.stanza-editor'), null);
});


test('Skill diagnostic contribution handles open, edits, language changes and disposal without removing other markers', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	services.registerInstance(IPathService, createTestPathService({}, services.get(IWorkspaceContextService)));
	services.registerInstance(IInstructionService, { _serviceBrand: undefined, isAvailable: false, list: async () => [] });
	const models = services.get(IModelService);
	const languages = services.get(ILanguageService);
	resources.add(languages.registerLanguage({ id: 'markdown' }));
	const markers = services.get(IMarkerService);
	const uri = URI.file('/skills/review/SKILL.md');
	const model = resources.add(models.createModel('---\nname: review\n---', languages.createById('markdown'), uri));
	assert.ok(model instanceof TextModel);
	markers.changeOne('other', uri, [{ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2, severity: MarkerSeverity.Warning, message: 'existing' }]);
	services.registerInstance(ILanguageModelsService, { listModelCatalog: async () => [] } as unknown as ILanguageModelsService);
	services.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService({ isAvailable: true, read: async () => ({ tools: [{ name: 'read_file', description: 'Read authorized files', source: 'local', sourceDetails: ['Ash'], exposure: 'direct', authority: 'directoryRead' }, { name: 'internal_tool', description: 'Internal', source: 'local', sourceDetails: [], exposure: 'hidden', authority: 'providerDefined' }], sourceGroups: [] }) }));
	services.registerInstance(IPromptsService, resources.add(new PromptsService({ _serviceBrand: undefined, onDidChangeSkills: Event.None, list: async () => ({ generation: 1, skills: [] }), read: async () => ({ revision: 0, catalog: { generation: 1, skills: [] }, diagnostics: [] }), registerSource: async () => { throw new Error('Unexpected skill source registration'); }, setEnabled: async () => { }, readTextResource: async () => { throw new Error('No discovered Skill'); } }, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } })));
	using contribution = services.createInstance(PromptLanguageFeaturesProvider);
	assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 0);
	using editor = createTestCodeEditor({ container: document.createElement('div'), instantiationService: services, model });
	assert.deepEqual(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).map(marker => marker.code), ['requiredField']);
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		model.setValue('---\nname: review\ndescription: Review changes\n---');
		mock.timers.tick(100);
		assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 0);
		model.setValue('---\nname: review\n---');
		model.setLanguage('plaintext');
		mock.timers.tick(100);
		assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 0);
		model.setLanguage('markdown');
		assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 1);
		contribution.dispose();
		assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 0);
	} finally {
		mock.timers.reset();
	}
	assert.equal(markers.read({ resource: uri, owner: 'other' }).length, 1);
});

test('Skill diagnostics follow shared editor bindings and cancel validation after the last editor detaches', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	services.registerInstance(IPathService, createTestPathService({}, services.get(IWorkspaceContextService)));
	services.registerInstance(IInstructionService, { _serviceBrand: undefined, isAvailable: false, list: async () => [] });
	const models = services.get(IModelService);
	const languages = services.get(ILanguageService);
	resources.add(languages.registerLanguage({ id: 'markdown' }));
	const uri = URI.file('/skills/review/SKILL.md');
	const model = resources.add(models.createModel('---\nname: review\n---', languages.createById('markdown'), uri));
	assert.ok(model instanceof TextModel);
	const markers = services.get(IMarkerService);
	services.registerInstance(ILanguageModelsService, { listModelCatalog: async () => [] } as unknown as ILanguageModelsService);
	services.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService({ isAvailable: false, read: async () => { throw new Error('Unexpected tool read'); } }));
	services.registerInstance(IPromptsService, { parseNew: async () => { throw new Error('Unexpected Skill read'); } } as unknown as IPromptsService);
	using first = createTestCodeEditor({ container: document.createElement('div'), instantiationService: services, model });
	using contribution = services.createInstance(PromptLanguageFeaturesProvider);
	using second = createTestCodeEditor({ container: document.createElement('div'), instantiationService: services, model });
	assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 1);
	first.setModel(null);
	assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 1);
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		model.setValue('---\nname: other\n---');
		second.dispose();
		assert.equal(model.isDisposed(), false);
		assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 0);
		mock.timers.tick(100);
		assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 0);
		first.setModel(model);
		assert.deepEqual(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).map(marker => marker.code), ['nameMismatch', 'requiredField']);
		first.setModel(null);
		assert.equal(markers.read({ resource: uri, owner: MARKERS_OWNER_ID }).length, 0);
	} finally {
		mock.timers.reset();
	}
});

test('renders finalized web sources with response actions and code matches in a separate disclosure', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
	document.body.append(widget.element);
	resources.add(toDisposable(() => widget.element.remove()));
	const reply = { type: 'agentMessage', itemId: 'reply', turnId: 'turn', text: 'Example reply' } as const;
	const url = 'https://github.com/example/repo/blob/main/lib.rs';
	const snippet = '<img src=x onerror=alert(1)>';
	setNlsMessages('zh-CN', chineseCatalog.bundles);
	try {
		widget.render([chatListItem(reply, true)]);
		const body = widget.element.querySelector('.ash-chat-markdown-part');
		widget.render([chatListItem({
			...reply, citations: [
				{ type: 'web', url: 'https://example.test/doc', title: 'Documentation' },
				{ type: 'web', url: 'https://example.test/doc', title: 'Duplicate' },
				{ type: 'code', url, license: 'MIT', snippet },
				{ type: 'code', url: 'javascript:alert(1)', license: 'MIT', snippet },
			]
		})]);
		const matches = widget.element.querySelector<HTMLDetailsElement>('.ash-chat-code-citations')!;
		assert.equal(widget.element.querySelector('.ash-chat-markdown-part'), body);
		const footer = widget.element.querySelector('.ash-chat-message-actions')!;
		const sources = footer.querySelector('.ash-chat-response-sources button[aria-haspopup="dialog"]');
		assert.equal(sources?.textContent, '来源（1）');
		assert.equal(sources?.closest('.ash-chat-response-sources')?.nextElementSibling, footer.querySelector('time'));
		assert.equal(matches.parentElement, footer.parentElement);
		assert.equal(matches.querySelector('summary')?.textContent, '匹配代码（1）');
		assert.equal(matches.querySelector('.ash-chat-code-citation-license')?.textContent, '许可证：MIT');
		assert.equal(matches.querySelector('a')?.href, url);
		assert.equal(matches.querySelector('pre code')?.textContent, snippet);
		assert.equal(matches.querySelector('img'), null);
		matches.open = true;
		const sourceLink = matches.querySelector('a')!;
		sourceLink.focus();
		widget.render([chatListItem({
			...reply, citations: [
				{ type: 'web', url: 'https://example.test/updated', title: 'Updated source' },
				{ type: 'code', url, license: 'MIT', snippet },
			]
		})]);
		assert.equal(matches.open, true);
		assert.equal(document.activeElement, sourceLink);
		assert.equal(widget.element.querySelector('.ash-chat-code-citations'), matches);
		const updatedSources = footer.querySelector<HTMLButtonElement>('.ash-chat-response-sources button')!;
		updatedSources.focus();
		widget.render([chatListItem(reply)]);
		assert.equal(footer.querySelector('.ash-chat-response-sources button'), null);
		assert.equal(document.activeElement, footer.closest('article'));
	} finally {
		resetNlsResolver();
	}
});

test('project references can cross modes while personal and directory memories stay in Code', () => {
	const citation = (namespace: string, type: string) => `memory:${Buffer.from(JSON.stringify({
		namespace, scope: { type, projectId: 'shared' }, memoryId: 'note', revision: 1, startByte: 0, endByte: 1,
	})).toString('base64url')}`;
	assert.ok(parseMemoryReference(citation('code', 'project'), 'chat'));
	assert.ok(parseMemoryReference(citation('chat', 'chatProject'), 'code'));
	for (const type of ['profile', 'dir', 'team', 'chatProject']) {
		assert.equal(parseMemoryReference(citation('code', type), 'chat'), undefined);
	}
});

test('streamed memory references retain their buttons, code editor and focus as new references arrive', () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const opened: string[] = [];
	using widget = services.createInstance(ChatListWidget, document.createElement('main'), { onDidRequestMemoryReference: (value: string) => opened.push(value) });
	document.body.append(widget.element);
	resources.add(toDisposable(() => widget.element.remove()));
	const reference = (memoryId: string, namespace?: 'code') => `memory:${Buffer.from(JSON.stringify({
		namespace, memoryId, scope: { type: 'profile' }, revision: 1, startByte: 0, endByte: 1,
	})).toString('base64url')}`;
	const firstReference = reference('first', 'code');
	const secondReference = reference('second', 'code');
	const text = [reference('old'), firstReference, '```ts\nconst a = 1;\n```'].join('\n\n');
	widget.render([{ id: 'reply', type: 'agentMessage', text, transient: true }]);
	const code = widget.element.querySelector('.ash-chat-code-block')!;
	const button = [...widget.element.querySelectorAll('button')].find(button => button.textContent === 'Open memory reference 1')!;
	button.focus();
	widget.render([{ id: 'reply', type: 'agentMessage', text: text + '\n\n' + secondReference, transient: false }]);
	assert.equal(widget.element.querySelector('.ash-chat-code-block'), code);
	assert.equal(document.activeElement, button);
	button.click();
	const second = [...widget.element.querySelectorAll('button')].find(button => button.textContent === 'Open memory reference 2')!;
	second.click();
	assert.deepEqual(opened, [firstReference, secondReference]);
	widget.render([]);
	button.click();
	assert.deepEqual(opened, [firstReference, secondReference]);
});


test('Skill resource content provider shares readonly models and cancels a late resource on removal', async () => {
	using resources = new DisposableStore();
	const services = resources.add(createTestEditorServices());
	services.registerInstance(ILanguageModelsService, { listModelCatalog: async () => [] } as unknown as ILanguageModelsService);
	services.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService({ isAvailable: false, read: async () => { throw new Error('Unexpected capabilities read'); } }));
	registerCodeEditorServices(services);
	resources.add(services.get(ILanguageService).registerLanguage({ id: 'markdown', extensions: ['.md'] }));
	const pending = new DeferredPromise<string>();
	let delayed: AbortSignal | undefined;
	const calls: unknown[] = [];
	const prompts = resources.add(new PromptsService({
		_serviceBrand: undefined,
		onDidChangeSkills: Event.None,
		list: async () => ({ generation: 1, skills: [{ id: { source: 'user:review', name: 'review' }, description: 'Review', contentDigest: `sha256:${'a'.repeat(64)}`, sourceKind: 'user', enabled: true, compatible: true }] }),
		read: async () => { throw new Error('Unexpected management read'); }, registerSource: async () => { throw new Error('Unexpected skill source registration'); }, setEnabled: async () => { },
		readTextResource: async (reference, path, signal, sessionId) => {
			calls.push([reference, path, sessionId]);
			if (path === 'references/late.md') { delayed = signal; return pending.p; }
			return path === 'SKILL.md' ? '---\nname: review\ndescription: Review changes\n---\n[Guide](references/guide.md)' : 'Read the guide.';
		},
	}, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } }));
	services.registerInstance(IPromptsService, prompts);
	services.registerInstance(IInstructionService, { _serviceBrand: undefined, isAvailable: false, list: async () => [] });
	using contribution = services.createInstance(PromptLanguageFeaturesProvider);
	const [skill] = await prompts.findAgentSkills(CancellationToken.None, 'session');
	const resolver = services.get(ITextModelService);
	const [first, second] = await Promise.all([resolver.createModelReference(skill.uri), resolver.createModelReference(skill.uri)]);
	assert.equal(first.object.isReadonly(), true);
	assert.equal(first.object.textEditorModel, second.object.textEditorModel);
	first.dispose();
	assert.equal(second.object.textEditorModel.isDisposed(), false);
	const child = skill.uri.with({ path: '/review/references/guide.md' });
	const childModel = await resolver.createModelReference(child);
	assert.equal(childModel.object.textEditorModel.getValue(), 'Read the guide.');
	assert.deepEqual((calls.at(-1) as unknown[]).slice(1), ['references/guide.md', 'session']);
	childModel.dispose();
	second.dispose();
	assert.equal(services.get(IModelService).getModels().length, 0);
	const reading = resolver.createModelReference(skill.uri.with({ path: '/review/references/late.md' }));
	contribution.dispose();
	assert.equal(delayed?.aborted, true);
	await pending.complete('late text');
	await assert.rejects(reading, /cancel/iu);
	assert.equal(services.get(IModelService).getModels().length, 0);
});

for (const classPrefix of ['ash-chat', 'ash-native-chat']) {
	test(`${classPrefix} shows exact accepted context as inert text and preserves its disclosure and focus`, () => {
		using resources = new DisposableStore();
		const services = resources.add(createChatListTestServices(resources));
		const container = document.createElement('main'); document.body.append(container); resources.add(toDisposable(() => container.remove()));
		using widget = services.createInstance(ChatListWidget, container, { classPrefix });
		const items = (content: string) => chatTranscriptListItems([{ type: 'item', entryId: 'context', turnId: 'turn', transient: false, item: { type: 'userContext', itemId: 'context', turnId: 'turn', name: 'Context name', content } }]);
		widget.render(items('<img src=x onerror=alert(1)>\nOriginal text'));
		const disclosure = widget.element.querySelector<HTMLDetailsElement>('.ash-chat-context')!;
		const summary = disclosure.querySelector<HTMLElement>('summary')!;
		const body = disclosure.querySelector<HTMLElement>('pre')!;
		assert.equal(disclosure.open, false); assert.equal(summary.textContent, 'Context name'); assert.equal(body.querySelector('img'), null);
		disclosure.open = true; body.focus();
		widget.render(items('Updated exact body'));
		assert.equal(widget.element.querySelector('.ash-chat-context'), disclosure); assert.equal(disclosure.open, true); assert.equal(document.activeElement, body); assert.equal(body.textContent, 'Updated exact body');
		const state = widget.getViewState(); disclosure.open = false; widget.restoreViewState(state, items('Updated exact body'));
		assert.equal(disclosure.open, true); assert.equal(document.activeElement, body);
		const provider = resources.add(services.invokeFunction(accessor => AccessibleViewRegistry.getImplementations().filter(implementation => implementation.type === AccessibleViewType.View && implementation.name.startsWith('chatTranscript-')).map(implementation => implementation.getProvider(accessor)).find(candidate => candidate !== undefined)!));
		assert.match(provider.provideContent(), /Context name\n\nUpdated exact body/);
		widget.render([]); assert.equal(body.isConnected, false);
	});
}


test('a saved pull request context opens the original PR above the first message', async () => {
	using resources = new DisposableStore();
	const services = resources.add(createChatListTestServices(resources));
	const url = 'https://github.com/team/repo/pull/7';
	const opened: string[] = [];
	services.get(IOpenerService).setDefaultExternalOpener({ openExternal: async href => { opened.push(href); return true; } });
	const container = document.createElement('main');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	using widget = services.createInstance(ChatListWidget, container, {});
	widget.render(chatTranscriptListItems([
		{ type: 'item', entryId: 'pr', turnId: 'first', transient: false, item: { type: 'userContext', itemId: 'pr', turnId: 'first', name: '#7 Review', content: '{"patch":"saved"}', sourceUrl: url } },
		{ type: 'item', entryId: 'message', turnId: 'first', transient: false, item: { type: 'userMessage', itemId: 'message', turnId: 'first', text: 'Review this PR' } },
	]));
	const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('#7 Review'));
	const message = Array.from(container.querySelectorAll('article')).find(row => row.textContent?.includes('Review this PR'));
	assert.ok(button && message);
	assert.ok(button.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING);
	assert.equal(container.querySelector('.ash-chat-context pre')?.textContent, '{"patch":"saved"}');
	button.focus();
	assert.equal(document.activeElement, button);
	button.click();
	await Promise.resolve();
	assert.deepEqual(opened, [url]);
});

suite('Chat message copy ownership', () => {
	suiteSetup(() => { getWindows(); });
	ensureNoDisposablesAreLeakedInTestSuite();
	test('transcript shortcuts and menu commands copy the same selection without taking over editor input', async () => {
		using resources = new DisposableStore();
		const services = resources.add(createChatListTestServices(resources));
		let menu: IContextMenuDelegate | undefined;
		const copies: { text: string; html: string; }[] = [];
		const draft: string[] = [];
		const sideQuestions: unknown[] = [];
		const resource = URI.parse('ash-chat-session:/session/thread');
		services.registerInstance(IQuickInputService, { input: async () => 'How does this work?' } as unknown as IQuickInputService);
		services.registerInstance(IChatSideChatService, {
			_serviceBrand: undefined,
			canAskInSideChat: target => target === resource,
			askInSideChat: async (target, query, selection, options) => { sideQuestions.push({ target, query, selection, options }); },
		} as IChatSideChatService);
		services.registerInstance(IContextMenuService, {
			_serviceBrand: undefined,
			contextMenuStyle: 'custom',
			onDidShowContextMenu: Event.None,
			onDidHideContextMenu: Event.None,
			hideContextMenu() { },
			showContextMenu: delegate => { menu = delegate as IContextMenuDelegate; },
		});
		services.registerInstance(IClipboardService, resources.add(new class extends BrowserClipboardService {
			constructor() { super(undefined); }
			override async writeTextWithHtml(text: string, html: Promise<string>): Promise<void> {
				copies.push({ text, html: await html });
			}
		}()));
		services.registerSingleton(ICommandService, () => services.createInstance(StandaloneCommandService));
		services.registerSingleton(IMenuService, () => services.createInstance(MenuService));
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {
			prepareAddSelectionToChat: (text: string) => () => { draft.push(text); },
			prepareSideChat: (turnId: string) => ({ resource, turnId, isCurrent: () => true }),
		});
		document.body.append(widget.element);
		resources.add(toDisposable(() => widget.element.remove()));
		widget.render([
			{ id: 'reasoning', type: 'reasoning', text: '**Reasoning text** to discuss.', transient: false, sideChatTurnId: 'original-turn' },
			{ id: 'reply', type: 'agentMessage', text: 'Before **selected words** after.', transient: false, sideChatTurnId: 'original-turn' },
		]);
		const row = widget.getRowElement('reply')!;
		const selection = document.getSelection()!;
		resources.add(toDisposable(() => selection.removeAllRanges()));
		const copy = (target: HTMLElement) => target.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', {
			key: 'c', metaKey: isMacintosh, ctrlKey: !isMacintosh, bubbles: true, cancelable: true,
		}));
		const openMenu = (target: HTMLElement = row) => target.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', {
			key: 'F10', shiftKey: true, bubbles: true, cancelable: true,
		}));
		assert.equal(openMenu(), true);
		assert.equal(copy(row), true);
		assert.equal(menu, undefined);
		selection.selectAllChildren(row.querySelector('strong')!);
		const input = document.createElement('textarea');
		row.append(input);
		assert.equal(copy(input), true);
		input.remove();
		assert.equal(copy(row), false);
		assert.equal(openMenu(), false);
		const openedMenu = menu as IContextMenuDelegate | undefined;
		assert.ok(openedMenu);
		const actions = openedMenu.getActions();
		assert.deepEqual(actions.map(action => action.label), ['Copy', 'Add to Chat', 'Ask in Side Chat']);
		assert.deepEqual(actions.slice(0, 2).map(action => action.icon?.id), ['copy', 'add']);
		assert.equal(openedMenu.iconPlacement, 'leading-with-trailing-check');
		selection.removeAllRanges();
		await actions[0].run(openedMenu.getActionsContext?.());
		await actions[1].run(openedMenu.getActionsContext?.());
		await actions[2].run(openedMenu.getActionsContext?.());
		assert.deepEqual(sideQuestions, [{
			target: resource, query: 'How does this work?', selection: { text: 'selected words' }, options: { sourceTurnId: 'original-turn' },
		}]);
		assert.equal(copies.length, 2);
		assert.equal(copies[0]?.text, 'selected words');
		assert.match(copies[0]?.html ?? '', /<strong>selected words<\/strong>/);
		assert.deepEqual(copies[1], copies[0]);
		assert.deepEqual(draft, ['selected words']);
		widget.setVisible(false);
		assert.equal(openedMenu.cancellationToken?.isCancellationRequested, true);
		widget.setVisible(true);

		const details = widget.getRowElement('reasoning')!.querySelector('details')!;
		details.open = true;
		details.dispatchEvent(new browserEnvironment.window.Event('toggle'));
		const summary = details.querySelector('summary')!;
		summary.focus();
		assert.equal(document.activeElement, summary);
		selection.selectAllChildren(details.querySelector('strong')!);
		assert.equal(openMenu(summary), false);
		const reasoningMenu = menu as IContextMenuDelegate | undefined;
		assert.ok(reasoningMenu);
		const askAboutReasoning = reasoningMenu.getActions().find(action => action.label === 'Ask in Side Chat');
		assert.ok(askAboutReasoning);
		await askAboutReasoning.run(reasoningMenu.getActionsContext?.());
		assert.deepEqual(sideQuestions.at(-1), {
			target: resource, query: 'How does this work?', selection: { text: 'Reasoning text' }, options: { sourceTurnId: 'original-turn' },
		});

		selection.selectAllChildren(summary);
		assert.equal(openMenu(summary), false);
		const titleMenu = menu as IContextMenuDelegate | undefined;
		assert.deepEqual(titleMenu?.getActions().map(action => action.label), ['Copy', 'Add to Chat']);
	});

	test('the actual row command copies current raw text and releases feedback after removal', async () => {
		using resources = new DisposableStore();
		const parent = resources.add(new InstantiationService());
		const entered = new DeferredPromise<string>(); const completed = new DeferredPromise<void>(); let writes = 0;
		const clipboard = resources.add(new class extends BrowserClipboardService {
			constructor() { super(undefined); }
			public override async writeText(text: string): Promise<void> { writes++; await entered.complete(text); await completed.p; }
		}());
		parent.registerInstance(IClipboardService, clipboard);
		const services = resources.add(createChatListTestServices(resources, parent));
		resources.add(services.createInstance(ChatCopyActionRendering));
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
		document.body.append(widget.element);
		resources.add(toDisposable(() => widget.element.remove()));
		widget.setVisible(true);
		widget.render([{ id: 'response', type: 'agentMessage', text: '**first**', transient: true }]);
		widget.render([{ id: 'response', type: 'agentMessage', text: '**first** and second\n\n[link](https://example.com)', transient: false }]);
		const actions = widget.element.querySelector('.ash-chat-message-actions')!;
		const button = actions.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]')!;
		const feedback = actions.querySelector('[role="status"]');
		assert.ok(feedback);
		try {
			button.click();
			assert.equal(await entered.p, '**first** and second\n\n[link](https://example.com)');
			assert.equal(button.getAttribute('aria-busy'), 'true');
			button.click();
			assert.equal(writes, 1);
		} finally {
			widget.render([]);
			await completed.complete();
		}
		assert.equal(feedback.isConnected, false);
		assert.equal(button.isConnected, false);
		button.click();
		assert.equal(writes, 1);
	});
});

test('message editing uses the accepted backend request identity and excludes steering and transient messages', () => {
	const initial = { type: 'userMessage' as const, itemId: 'backend-initial', turnId: 'turn', text: 'Initial request' };
	const steering = { ...initial, itemId: 'backend-steering', text: 'Later steering' };
	const entries: ThreadTranscriptEntry[] = [
		{ type: 'item', entryId: 'presentation-initial', turnId: 'turn', transient: false, item: initial },
		{ type: 'item', entryId: 'presentation-steering', turnId: 'turn', transient: false, item: steering },
		{ type: 'item', entryId: 'presentation-transient', turnId: 'turn', transient: true, item: initial },
	];
	const total = { reported: 0, complete: true };
	const turn: import('../../../../services/chat/common/chatService.js').Turn = {
		turnId: 'turn', kind: 'coding', status: 'completed', execution: 'agent', approvalMode: 'manual', items: [initial, steering],
		usage: { modelInvocations: 0, inputTokens: total, outputTokens: total, cachedInputTokens: total, cacheWriteInputTokens: total, reasoningTokens: total },
	};
	const items = chatTranscriptListItems(entries, 'turn', [turn], { sessionId: 'session', threadId: 'thread' });
	assert.deepEqual(items.map(item => ({ id: item.id, source: item.requestSource })), [
		{ id: 'presentation-initial', source: { sessionId: 'session', threadId: 'thread', turnId: 'turn', itemId: 'backend-initial' } },
		{ id: 'presentation-steering', source: undefined },
		{ id: 'presentation-transient', source: undefined },
	]);
	const source = { sessionId: 'session', threadId: 'thread' };
	assert.deepEqual(items.map(item => item.canForkBeforeRequest), [false, undefined, undefined]);
	assert.deepEqual(chatTranscriptListItems(entries, 'turn', [turn], source, { archived: false, hasOlderTurns: true })
		.map(item => item.canForkBeforeRequest), [true, undefined, undefined]);
	assert.deepEqual(chatTranscriptListItems(entries, 'turn', [turn], source, { archived: true, hasOlderTurns: true })
		.map(item => item.canForkBeforeRequest), [false, undefined, undefined]);
});

suite('chatRenderer browser component', () => {
	const browserTests = useBrowserTests();
	const code = '```typescript\nconst value = 1;\n```';
	const image = { type: 'imageAttachment' as const, detail: 'auto' as const, attachment: { contentDigest: `sha256:${'a'.repeat(64)}`, mediaType: 'png' as const, encodedBytes: 70, width: 2, height: 1 } };
	const source = { sessionId: 'session', threadId: 'thread', itemId: 'image', kind: 'item' as const };
	const rows: readonly IChatListItem[] = [
		{ id: 'media', type: 'agentMessage', text: 'Delayed media.', content: [image], attachmentSource: source, transient: false },
		...Array.from({ length: 12 }, (_, index): IChatListItem => ({ id: `reading-${index}`, type: 'agentMessage', text: `Section ${index}.\n\n` + Array.from({ length: 4 }, (_, line) => `Paragraph ${index}.${line}.`).join('\n\n'), transient: false })),
	];

	for (const mode of ['Chat', 'Code']) {
		test(`${mode} reply selection quotes the text in the unsent draft`, async () => {
			const { page } = browserTests;
			await page.goto('/chatTranscript.html?richInput&locale=zh-CN' + (mode === 'Code' ? '&sessions' : ''));
			await page.evaluate(cowork => window.ashChatTranscriptIntegration.showCopiedMessage('第一段引用。\n\n第二段引用。', cowork), mode === 'Chat');
			const input = page.locator('.ash-chat-input-editor .stanza-editor-input:visible');
			await input.focus();
			await page.keyboard.insertText('现有草稿');
			const reply = page.locator('[data-item-id="copy-response"] .ash-chat-markdown-part');
			const lines = await reply.locator('p').evaluateAll(paragraphs => paragraphs.map(paragraph => {
				const range = document.createRange();
				range.selectNodeContents(paragraph);
				const bounds = range.getBoundingClientRect();
				return { left: bounds.left, right: bounds.right, y: bounds.top + bounds.height / 2 };
			}));
			assert.equal(lines.length, 2);
			const [first, last] = lines;
			const toolbar = page.getByRole('toolbar', { name: '选区操作', exact: true });
			const drag = async () => {
				await page.mouse.move(first!.left, first!.y);
				await page.mouse.down();
				await page.mouse.move(last!.right + 1, last!.y, { steps: 8 });
				await expect(toolbar).toBeHidden();
				await page.mouse.up();
				await expect(toolbar).toBeVisible();
				await expect(toolbar.locator('.ash-icon')).toHaveCount(0);
			};
			await drag();
			await page.keyboard.press('Escape');
			await expect(toolbar).toBeHidden();
			assert.equal(await page.evaluate(() => document.getSelection()!.toString()), '第一段引用。\n\n第二段引用。');
			await reply.locator('p').last().click();
			await drag();
			const add = toolbar.getByRole('button', { name: '添加到聊天', exact: true });
			if (mode === 'Chat') {
				await add.click();
			} else {
				await add.focus();
				assert.equal(await page.evaluate(() => window.ashChatTranscriptIntegration.openAccessibleView(true)), true);
				const help = page.getByRole('dialog').getByRole('textbox');
				await expect(help).toHaveValue(/选区操作/u);
				await help.press('Escape');
				await expect(reply.locator('xpath=..')).toBeFocused();
				await reply.locator('p').last().click();
				await drag();
				await add.press('Enter');
			}
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.chatDraft())).toBe('现有草稿\n\n> 第一段引用。\n>\n> 第二段引用。\n\n');
			await expect(input).toBeFocused();
			await expect(toolbar).toBeHidden();
			assert.deepEqual(await page.evaluate(() => window.ashChatTranscriptIntegration.chatMessages()), []);
		});
	}

	test('Agent Window keeps progress in order and shows one toolbar per completed turn', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const zero = { reported: 0, complete: true };
		const turn = (turnId: string, status: Turn['status']): Turn => ({
			turnId, status, execution: 'agent', kind: 'coding', approvalMode: 'manual', items: [],
			usage: { modelInvocations: 0, inputTokens: zero, outputTokens: zero, cachedInputTokens: zero, cacheWriteInputTokens: zero, reasoningTokens: zero },
		});
		const timestamp = Date.UTC(2026, 0, 15, 12);
		const message = (turnId: string, id: string, phase?: 'commentary' | 'partial_answer' | 'final_answer'): ThreadTranscriptEntry => ({
			type: 'item', entryId: id, turnId, timestamp, transient: false,
			item: { type: 'agentMessage', itemId: 'item-' + id, turnId, text: id, phase },
		});
		const entries: ThreadTranscriptEntry[] = [
			message('first', 'Checking'), message('first', 'Earlier answer'),
			message('second', 'Working', 'commentary'),
			{ type: 'item', entryId: 'read', turnId: 'second', transient: false, item: { type: 'toolCall', itemId: 'read', turnId: 'second', toolCallId: 'read', name: 'read_file', argumentsJson: '{}' } },
			message('second', 'Draft', 'partial_answer'), message('second', 'Latest answer', 'final_answer'),
			message('second', 'Progress update', 'commentary'),
		];
		const render = async (status: Turn['status']) => {
			const items = chatTranscriptListItems(entries, 'second', [turn('first', 'completed'), turn('second', status)],
				{ sessionId: 'session', threadId: 'thread', groupResponsesByTurn: true });
			await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), items);
		};
		const owners = () => page.locator('article:has(.ash-chat-message-actions)').evaluateAll(rows => rows.map(row => row.dataset.itemId));
		await render('running');
		assert.deepEqual(await owners(), ['Earlier answer']);
		const answer = page.locator('[data-item-id="Latest answer"]');
		const markdown = await answer.locator('.ash-chat-markdown-part').elementHandle();
		await render('completed');
		assert.deepEqual(await owners(), ['Earlier answer', 'Latest answer']);
		assert.deepEqual(await page.locator('article').evaluateAll(rows => rows.map(row => row.dataset.itemId)), entries.map(entry => entry.entryId));
		assert.ok(await markdown!.evaluate(element => element.isConnected));
		await expect(page.locator('.ash-chat-message-time:visible')).toHaveCount(2);
		await answer.getByRole('button', { name: 'Copy message', exact: true }).press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('Latest answer');
		for (const status of ['interrupted', 'failed'] as const) {
			await render(status);
			assert.deepEqual(await owners(), ['Earlier answer']);
		}
	});

	test('Skill loads stay in the activity and appear once in the completed reply toolbar', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const skillEntries: ThreadTranscriptEntry[] = [
			{ type: 'skillLoad', entryId: 'review-load', turnId: 'skill-turn', skill: { name: 'review', source: 'project', reason: 'explicit' } },
			{ type: 'skillLoad', entryId: 'design-load', turnId: 'skill-turn', skill: { name: 'design', source: 'built-in', reason: 'automatic' } },
		];
		const replies: ThreadTranscriptEntry[] = ['partial', 'final'].map(id => ({
			type: 'item', entryId: id, turnId: 'skill-turn', transient: false,
			item: { type: 'agentMessage', itemId: id, turnId: 'skill-turn', text: id },
		}));
		const zero = { reported: 0, complete: true };
		const turn: Turn = {
			turnId: 'skill-turn', status: 'running', execution: 'agent', kind: 'coding', approvalMode: 'manual', items: [],
			usage: { modelInvocations: 0, inputTokens: zero, outputTokens: zero, cachedInputTokens: zero, cacheWriteInputTokens: zero, reasoningTokens: zero },
		};
		const source = { sessionId: 'session', threadId: 'thread' };
		const entries = [...skillEntries, ...replies];
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), chatTranscriptListItems(entries, turn.turnId, [turn], source));
		const activity = page.getByText('Loaded Skill · review · Manually selected', { exact: true });
		const trigger = page.getByRole('button', { name: 'View loaded Skills (2)', exact: true });
		await expect(activity).toBeVisible();
		await expect(trigger).toHaveCount(0);

		const completed = chatTranscriptListItems(entries, turn.turnId, [{ ...turn, status: 'completed' }], source);
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), completed);
		await expect(trigger).toHaveCount(1);
		await expect(trigger.getByText('2', { exact: true })).toBeVisible();
		const footer = page.locator('[data-item-id="final"] .ash-chat-message-actions');
		await expect(footer.getByRole('button', { name: 'View loaded Skills (2)', exact: true })).toBeVisible();
		const buttons = await footer.getByRole('button').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')));
		const index = buttons.indexOf('View loaded Skills (2)');
		assert.equal(buttons[index - 1], 'Copy Chat Link');
		assert.equal(buttons[index + 1], 'More Actions');
		await trigger.focus();
		await page.keyboard.press('Enter');
		const details = page.getByRole('dialog', { name: 'Skills loaded in this turn' });
		await expect(details.getByRole('listitem')).toHaveText(['review · Manually selected', 'design · Automatically selected']);
		await page.keyboard.press('Escape');
		await expect(details).toHaveCount(0);
		await expect(trigger).toBeFocused();

		await page.evaluate(items => {
			window.ashChatTranscriptIntegration.renderItems([]);
			window.ashChatTranscriptIntegration.renderItems(items);
		}, completed);
		await expect(activity).toBeVisible();
		await expect(trigger).toBeVisible();
	});

	for (const cowork of [false, true]) {
		for (const theme of ['light', 'dark', 'hc', 'hcLight'] as const) {
			test(`${cowork ? 'Cowork' : 'Chat'} message typography updates Markdown and links independently in ${theme}`, async () => {
				const { page } = browserTests;
				await page.goto('/chatTranscript.html?richInput');
				await page.evaluate(({ cowork, theme }) => {
					window.ashChatTranscriptIntegration.setTheme(theme);
					window.ashChatTranscriptIntegration.showCopiedMessage('# Heading\n\nParagraph with [a link](https://example.com) and `inline code`.\n\n- List item\n\n> Quoted text\n\n| Column |\n| --- |\n| Cell |\n\n```ts\nconst value = 1;\n```', cowork);
				}, { cowork, theme });
				const row = page.locator('[data-item-id="copy-response"]');
				const link = row.getByRole('link', { name: 'a link' });
				const editor = row.locator('.ash-chat-code-block .stanza-editor');
				await expect(editor).toBeVisible();
				const retainedEditor = await editor.elementHandle();
				const input = page.locator('.ash-chat-input-editor .stanza-editor-input:visible');
				await input.focus();
				await page.keyboard.insertText('Unsent draft');
				await link.focus();
				await page.evaluate(() => window.ashChatTranscriptIntegration.setTypography({
					'chat.fontFamily': 'serif', 'chat.fontSize': 20,
					'chat.input.fontFamily': 'sans-serif', 'chat.input.fontSize': 18,
					'chat.editor.fontFamily': 'monospace', 'chat.editor.fontSize': 16,
				}));
				for (const selector of ['p', 'li', 'blockquote', 'td', 'a']) {
					await expect(row.locator(`.ash-markdown ${selector}`).first()).toHaveCSS('font-size', '20px');
					await expect(row.locator(`.ash-markdown ${selector}`).first()).toHaveCSS('font-family', 'serif');
				}
				assert.ok(await row.locator('h1').evaluate(element => parseFloat(getComputedStyle(element).fontSize)) > 20);
				await expect(row.locator('p code')).not.toHaveCSS('font-family', 'serif');
				await expect(editor).toHaveCSS('font-size', '16px');
				await expect(editor).toHaveCSS('font-family', /monospace/);
				await expect(page.locator('.ash-chat-input-editor .stanza-editor')).toHaveCSS('font-size', '18px');
				await expect(page.locator('.ash-chat-input-editor .stanza-editor')).toHaveCSS('font-family', /sans-serif/);
				await expect(link).toHaveCSS('text-decoration-line', 'underline');
				await expect(link).toBeFocused();
				assert.equal(await page.evaluate(() => window.ashChatTranscriptIntegration.chatDraft()), 'Unsent draft');
				assert.equal(await editor.evaluate((element, retained) => element === retained, retainedEditor), true);
				await page.evaluate(() => window.ashChatTranscriptIntegration.setTypography({ 'chat.fontFamily': undefined, 'chat.fontSize': undefined }));
				await expect(link).toHaveCSS('font-size', '13px');
				await expect(link).toHaveCSS('font-family', 'system-ui');
				await expect(editor).toHaveCSS('font-size', '16px');
				await expect(link).toBeFocused();
				await retainedEditor?.dispose();
			});
		}
	}

	test('message font changes preserve the reading anchor through visible and hidden updates', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => window.ashChatTranscriptIntegration.renderItems(Array.from({ length: 24 }, (_, index) => ({
			id: `font-row-${index}`, type: 'agentMessage', text: `Section ${index}. ${'Reading content. '.repeat(30)}`, transient: false,
		}))));
		const anchor = page.locator('[data-item-id="font-row-10"]');
		await anchor.evaluate(element => element.scrollIntoView({ block: 'start' }));
		const top = await anchor.evaluate(element => element.getBoundingClientRect().top);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTypography({ 'chat.fontSize': 20 }));
		await expect.poll(async () => Math.abs(await anchor.evaluate(element => element.getBoundingClientRect().top) - top)).toBeLessThanOrEqual(1);
		await page.evaluate(async () => {
			window.ashChatTranscriptIntegration.setTranscriptVisible(false);
			await window.ashChatTranscriptIntegration.setTypography({ 'chat.fontSize': 16, 'chat.fontFamily': 'serif' });
			window.ashChatTranscriptIntegration.setTranscriptVisible(true);
		});
		await expect.poll(async () => Math.abs(await anchor.evaluate(element => element.getBoundingClientRect().top) - top)).toBeLessThanOrEqual(1);
	});


	test('Markdown table downloads protect formula text and preserve ordinary CSV on repeated exports', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?locale=zh-CN');
		await page.evaluate(text => window.ashChatTranscriptIntegration.stream(text, true), [
			'| Text | Code |', '| --- | --- |',
			'| =1+1 | `=1+1` |', '| +1+1 | `-1+1` |', '| @SUM(1) | `-42` |',
			'| &#160;=1+1 | &#65279;&#8203;=1+1 |', '| =1+1",=2+2 | `=SUM(1,2)` |',
			'', '| Name | Value |', '| --- | --- |', '| 中文 | 42 |', '| say "hi", please | `00123` |', '| line break | |',
		].join('\n'));
		const buttons = page.getByRole('button', { name: '将表格导出为 CSV', exact: true });
		await expect(buttons).toHaveCount(2);
		const cells = await page.getByRole('cell').allInnerTexts();
		assert.deepEqual(cells.slice(0, 10), ['=1+1', '=1+1', '+1+1', '-1+1', '@SUM(1)', '-42', '\u00a0=1+1', '\ufeff\u200b=1+1', '=1+1",=2+2', '=SUM(1,2)']);
		const expected = [
			'"Text","Code"\r\n"\'=1+1","\'=1+1"\r\n"\'+1+1","\'-1+1"\r\n"\'@SUM(1)","\'-42"\r\n"\'\u00a0=1+1","\'\ufeff\u200b=1+1"\r\n"\'=1+1"",=2+2","\'=SUM(1,2)"\r\n',
			'"Name","Value"\r\n"中文","42"\r\n"say ""hi"", please","00123"\r\n"line break",""\r\n',
		];
		for (const index of [0, 1, 0]) {
			const downloading = page.waitForEvent('download');
			await buttons.nth(index).click();
			const download = await downloading;
			assert.equal(download.suggestedFilename(), 'table.csv');
			assert.equal(await readFile((await download.path())!, 'utf8'), expected[index]);
		}
		assert.deepEqual(await page.getByRole('cell').allInnerTexts(), cells);
	});

	test('Markdown table copy uses the selected table and gives feedback after the clipboard write', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?locale=zh-CN');
		const text = '| A |\n| --- |\n| B |\n\n| Name | Value |\n| --- | --- |\n| **中文** | |\n| Formula | `=1+1` |';
		await page.evaluate(text => window.ashChatTranscriptIntegration.stream(text, true), text);
		const buttons = page.getByRole('button', { name: '复制表格', exact: true });
		await expect(buttons).toHaveCount(2);
		const compactTable = page.getByRole('region', { name: '可滚动表格' }).filter({ has: page.getByRole('columnheader', { name: 'A', exact: true }) });
		assert.ok((await buttons.first().boundingBox())!.x >= (await compactTable.boundingBox())!.x - 0.5);
		const copy = buttons.nth(1);
		const icon = copy.locator('[data-ash-icon-id="copy"]');
		const check = copy.locator('[data-ash-icon-id="check"]');
		await expect(copy).toHaveAttribute('tabindex', '0');
		await copy.focus();
		const bounds = await copy.boundingBox();
		await page.evaluate(() => window.ashChatTranscriptIntegration.holdClipboard(true));
		await copy.press('Space');
		await expect(copy).toHaveAttribute('aria-busy', 'true');
		await expect(icon).toBeVisible();
		await page.evaluate(() => window.ashChatTranscriptIntegration.releaseClipboard());
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().notifications))
			.toContain('无法复制表格：Error: clipboard rejected');
		await expect(check).toHaveCount(0);
		await page.evaluate(() => {
			window.ashChatTranscriptIntegration.holdClipboard();
			window.ashChatTranscriptIntegration.releaseClipboard();
		});
		await copy.press('Enter');
		await expect(check).toBeVisible();
		await expect(copy).toBeFocused();
		assert.deepEqual(await copy.boundingBox(), bounds);
		assert.equal(await page.evaluate(() => window.ashChatTranscriptIntegration.state().copied), "Name\tValue\n中文\t\nFormula\t'=1+1");
		await expect(page.locator('.ash-aria-status').filter({ hasText: '表格已复制。' })).toHaveCount(1);
		await expect(icon).toBeVisible();

		assert.equal(await page.evaluate(() => window.ashChatTranscriptIntegration.openAccessibleView(true)), true);
		const view = page.locator('.ash-accessible-view-content');
		await expect(view).toHaveValue(/聚焦“复制表格”后按 Enter 或空格可复制整张表格/);
		await view.press('Escape');
		await expect(copy).toBeFocused();
	});

	test('wide Markdown tables scroll with the keyboard and retain their viewport during streaming', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?locale=zh-CN');
		const columns = Array.from({ length: 24 }, (_, index) => `Wide column heading ${index + 1}`);
		const row = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
		const header = [row(columns), row(columns.map(() => '---'))];
		const rows = Array.from({ length: 20 }, () => row(columns));
		const text = [...header, ...rows].join('\n') + '\n';
		await page.evaluate(text => window.ashChatTranscriptIntegration.stream(text, false), text);
		const region = page.getByRole('region', { name: '可滚动表格' });
		const viewport = region.locator('.ash-chat-markdown-table-viewport');
		await expect(region.getByRole('table')).toHaveCount(1);
		assert.ok(await viewport.evaluate(node => node.scrollWidth > node.clientWidth));
		await expect(region.getByRole('scrollbar')).toHaveCSS('opacity', '1');
		const expand = page.getByRole('button', { name: '展开表格', exact: true });
		await expect(expand).toHaveAttribute('aria-haspopup', 'dialog');
		await expand.focus();
		const geometry = await viewport.evaluate(node => {
			const shell = node.closest('.ash-chat-content-actions-anchor')!;
			const actions = shell.querySelector<HTMLElement>(':scope > .ash-chat-content-actions')!;
			const size = () => ({ width: node.clientWidth, height: node.clientHeight, scrollWidth: node.scrollWidth, blockHeight: shell.clientHeight });
			const withActions = size();
			const actionBounds = actions.getBoundingClientRect();
			const viewportBounds = node.getBoundingClientRect();
			actions.hidden = true;
			const withoutActions = size();
			actions.hidden = false;
			return { withActions, withoutActions, shellWidth: shell.clientWidth, actionBottom: actionBounds.bottom, viewportTop: viewportBounds.top };
		});
		assert.deepEqual(geometry.withActions, geometry.withoutActions);
		assert.equal(geometry.withActions.width, geometry.shellWidth);
		assert.ok(geometry.actionBottom <= geometry.viewportTop);
		await expand.focus();
		await expand.press('Enter');
		const preview = page.getByRole('dialog', { name: '表格预览' });
		await expect(preview.getByRole('columnheader')).toHaveCount(columns.length);
		await expect(preview.getByRole('region', { name: '可滚动表格' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(preview).toHaveCount(0);
		await expect(expand).toBeFocused();
		await region.focus();
		await region.press('ArrowRight');
		await expect.poll(() => viewport.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
		const scrollLeft = await viewport.evaluate(node => node.scrollLeft);
		const appended = columns.map(() => 'Appended cell');
		await page.evaluate(text => window.ashChatTranscriptIntegration.stream(text, true), text + row(appended));
		await expect(viewport.getByRole('row')).toHaveCount(22);
		await expect(region).toBeFocused();
		assert.ok(await viewport.evaluate(node => node.scrollLeft) >= scrollLeft);
		const copy = page.getByRole('button', { name: '复制表格', exact: true });
		await page.getByRole('button', { name: '将表格导出为 CSV', exact: true }).focus();
		await page.keyboard.press('Shift+Tab');
		await expect(copy).toBeFocused();
		await page.keyboard.press('Enter');
		const expected = [columns, ...rows.map(() => columns), appended].map(cells => cells.join('\t')).join('\n');
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(expected);
		assert.ok(await viewport.evaluate(node => node.scrollLeft) >= scrollLeft);

		await viewport.evaluate(node => { node.scrollLeft = 0; });
		await page.evaluate(() => window.ashChatTranscriptIntegration.showFind('Wide column heading 24'));
		const cell = viewport.getByRole('columnheader', { name: 'Wide column heading 24' });
		await expect.poll(async () => cell.evaluate(node => {
			const cell = node.getBoundingClientRect();
			const bounds = node.closest('.ash-chat-markdown-table-viewport')!.getBoundingClientRect();
			return cell.left < bounds.right && cell.right > bounds.left;
		})).toBe(true);
		await page.evaluate(() => window.ashChatTranscriptIntegration.stream('| Fits |\n| --- |\n| A compact row |', true));
		await expect(region.getByRole('columnheader', { name: 'Fits' })).toBeVisible();
		await expect(region.getByRole('scrollbar')).toHaveCount(0);
		await expect(expand).toHaveCount(0);
		const shell = page.locator('.ash-chat-markdown-table-scroll').filter({ has: region });
		const width = await shell.evaluate(node => Math.ceil(node.getBoundingClientRect().width));
		await shell.evaluate((node, width) => { node.style.maxInlineSize = `${width - 12}px`; }, width);
		await expect(expand).toBeVisible();
		await expand.focus();
		await shell.evaluate((node, width) => { node.style.maxInlineSize = `${width}px`; }, width);
		await expect(expand).toHaveCount(0);
		await expect(shell.getByRole('button', { name: '将表格导出为 CSV' })).toBeFocused();
	});

	test('streaming Markdown tables preserve the focused cell through appends and corrections', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const header = '| Name | Details |\n| :--- | ---: |\n';
		const rows = '| Earlier | A stable row with **formatted content** |\n'.repeat(24);
		const lastRow = '| [Keep focus](https://example.com) | ';
		const render = async (source: string, complete = false) => {
			const result = await page.evaluate(({ source, complete }) => window.ashChatTranscriptIntegration.compareStreamingMarkdown(source, complete, true), { source, complete });
			assert.equal(result.actual, result.expected);
			assert.ok(result.layoutError <= 1);
		};
		const prefix = header + rows + lastRow;
		await render(prefix + 'Initial');
		const table = page.getByRole('table');
		const link = table.getByRole('link', { name: 'Keep focus' });
		await link.focus();
		const retained = (await link.elementHandle())!;
		const originalTable = (await table.elementHandle())!;
		try {
			const appended = prefix + 'Initial **extension** |\n| Appended | New row |';
			await render(appended);
			assert.ok(await retained.evaluate(element => element === document.activeElement));
			await expect(table.getByRole('row').last()).toContainText('Appended');

			const corrected = prefix + '[Blocked](javascript:alert(1)) |\n| Appended | New row |';
			await render(corrected);
			assert.ok(await retained.evaluate(element => element === document.activeElement));
			await expect(table.locator('a[href^="javascript:"]')).toHaveCount(0);

			await render(corrected.replace('| :--- | ---: |', '| ---: | :--- |'), true);
			assert.equal(await originalTable.evaluate(element => element.isConnected), false);
		} finally {
			await retained.dispose();
			await originalTable.dispose();
		}
	});

	test('accessible transcript follows streamed model text and restores the focused response', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const item: IChatListItem = { id: 'accessible-reply', type: 'agentMessage', text: '**Readable** [label](https://example.com).\n\n```ts\nconst exact = 1;\n```', transient: true };
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), item);
		const row = page.locator('[data-item-id="accessible-reply"]');
		await row.focus();
		assert.equal(await page.evaluate(() => window.ashChatTranscriptIntegration.openAccessibleView(false)), true);
		const view = page.locator('.ash-accessible-view-content');
		await expect(view).toBeFocused();
		await expect(view).toHaveValue('Ash\n\nReadable label.\nconst exact = 1;');
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([{ ...item, text: 'Completed **reply**', transient: false }]), item);
		await expect(view).toHaveValue('Ash\n\nCompleted reply');
		await view.press('Escape');
		await expect(row).toBeFocused();
	});

	test('streaming a new response leaves unchanged history DOM untouched', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const items: IChatListItem[] = [
			{ id: 'history', type: 'agentMessage', text: 'A completed **response**.', transient: false },
			{ id: 'stream', type: 'agentMessage', text: 'Starting', transient: true },
		];
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), items);
		// Finish the initial IntersectionObserver measurement before observing streaming updates.
		await expect(page.locator('[data-item-id="history"]')).toHaveClass(/\bash-chat-item-measured\b/);
		const changes = await page.evaluate(async items => {
			const history = document.querySelector('[data-item-id="history"]')!;
			const records: MutationRecord[] = [];
			const observer = new MutationObserver(value => records.push(...value));
			observer.observe(history, { attributes: true, childList: true, characterData: true, subtree: true });
			try {
				for (let index = 0; index < 20; index++) {
					window.ashChatTranscriptIntegration.renderItems([items[0], { ...items[1], text: `Increment ${index}` }]);
				}
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
				return records.length;
			} finally { observer.disconnect(); }
		}, items);
		expect(changes).toBe(0);
		await expect(page.locator('[data-item-id="stream"]')).toContainText('Increment 19');
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems([
			items[0], { ...items[1], text: 'Now with code.\n\n```typescript\nconst added = 19;\n```' },
		]), items);
		await expect(page.locator('[data-item-id="stream"] .ash-chat-code-block')).toContainText('const added = 19;');
	});

	test('hidden transcript coalesces short responses until it is shown', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => {
			window.ashChatTranscriptIntegration.renderItems([{ id: 'reply', type: 'agentMessage', text: 'Before hiding', transient: true }]);
			window.ashChatTranscriptIntegration.setTranscriptVisible(false);
		});
		const changes = await page.evaluate(async () => {
			const root = document.querySelector('.ash-chat-list-widget')!;
			const records: MutationRecord[] = [];
			const observer = new MutationObserver(value => records.push(...value));
			observer.observe(root, { childList: true, characterData: true, subtree: true });
			try {
				for (let index = 0; index < 20; index++) {
					window.ashChatTranscriptIntegration.renderItems([{ id: 'reply', type: 'agentMessage', text: `Hidden ${index}`, transient: index < 19 }]);
				}
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
				return records.length;
			} finally { observer.disconnect(); }
		});
		expect(changes).toBe(0);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(true));
		await expect(page.locator('[data-item-id="reply"]')).toContainText('Hidden 19');
		await expect(page.locator('[data-item-id="reply"]')).not.toHaveAttribute('data-transient');
	});

	test('offscreen Chat replies keep their measured scroll range on first reveal', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const viewport = page.locator('.ash-chat-list-widget > .ash-scrollbar-viewport');
		await viewport.evaluate(element => {
			element.parentElement!.classList.add('ash-chat-defer-completed');
			window.ashChatTranscriptIntegration.renderItems(Array.from({ length: 40 }, (_, index) => ({
				id: `history-${index}`, type: 'agentMessage', transient: false,
				text: `## Reply ${index}\n\n` + 'A historical reply with variable height.\n\n'.repeat(index % 9 + 1),
			})));
		});
		const oldest = viewport.locator('[data-item-id="history-0"]');
		await expect(oldest).toHaveCSS('content-visibility', 'auto');
		const heights = await viewport.evaluate(async element => {
			const heights = [element.scrollHeight];
			for (const fraction of [0.75, 0.5, 0.25, 0, 1]) {
				element.scrollTop = (element.scrollHeight - element.clientHeight) * fraction;
				await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
				heights.push(element.scrollHeight);
			}
			return heights;
		});
		expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
	});

	test('long transcripts release offscreen code models and preserve focused code and text', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const items = Array.from({ length: 60 }, (_, index): IChatListItem => ({
			id: `code-${index}`, type: 'agentMessage', transient: false,
			text: `Section ${index}.\n\n\`\`\`typescript\n${Array.from({ length: 30 }, (_, line) => `const value_${index}_${line} = ${line};`).join('\n')}\n\`\`\``,
		}));
		const firstFrame = await page.evaluate(async items => {
			window.ashChatTranscriptIntegration.renderItems(items);
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			const { codeModelCount, editorCount } = window.ashChatTranscriptIntegration.state();
			return { codeModelCount, editorCount };
		}, items);
		// Offscreen fences reserve their height before allocating an editor or document.
		expect(firstFrame.editorCount).toBeLessThan(12);
		expect(firstFrame.codeModelCount).toBeLessThan(12);
		await expect(page.locator('article[data-item-id]')).toHaveCount(60);
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().codeModelCount)).toBeLessThan(12);
		const viewport = page.locator('.ash-chat-list-widget .ash-scrollbar-viewport');
		await viewport.evaluate(element => { element.scrollTop = 0; });
		const first = page.locator('[data-item-id="code-0"] .stanza-editor-input');
		await first.focus();
		await first.press('ControlOrMeta+A');
		const selection = await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection);
		expect(selection).toMatchObject({ startLineNumber: 1, endLineNumber: 30 });
		await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
		await expect(first).toBeFocused();
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().codeModelCount)).toBeLessThan(12);
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection)).toEqual(selection);
		await viewport.evaluate(element => { element.scrollTop = 0; });
		await expect(page.locator('[data-item-id="code-0"]')).toContainText('Section 0.');
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection)).toEqual(selection);
		await page.evaluate(() => window.ashChatTranscriptIntegration.renderItems([]));
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().codeModelCount)).toBe(0);
	});

	test('queued Markdown keeps a scroll made before the next frame', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const text = 'An earlier paragraph with more reading content.\n\n'.repeat(80);
		await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value + 'Initial reply tail.', false), text);
		await expect(page.locator('[data-item-id="stream"]')).toContainText('Initial reply tail.');
		const viewport = page.locator('.ash-chat-list-widget .ash-scrollbar-viewport');
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
		const next = text + 'Additional streamed paragraph.\n\n'.repeat(20) + 'Committed reply tail.';
		const queued = await viewport.evaluate((element, value) => {
			const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
			let reads = 0;
			Object.defineProperty(element, 'scrollTop', { configurable: true, set, get() { reads++; return get!.call(this); } });
			try {
				window.ashChatTranscriptIntegration.stream(value.slice(0, -5), false);
				window.ashChatTranscriptIntegration.stream(value, false);
			} finally {
				Reflect.deleteProperty(element, 'scrollTop');
			}
			const stillQueued = !element.textContent?.includes('Committed reply tail.');
			element.scrollTop -= 150;
			return { stillQueued, reads, top: element.scrollTop };
		}, next);
		assert.equal(queued.stillQueued, true);
		assert.equal(queued.reads, 0);
		await expect(page.locator('[data-item-id="stream"]')).toContainText('Committed reply tail.');
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(queued.top);
		await expect(page.getByRole('button', { name: 'Scroll to Latest' })).toBeVisible();
	});

	test('provider corrections preserve the reading position while retaining a selected code editor and focused action', async function () {
		const { page } = browserTests;

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => {
			// The product mounts the transcript in a column with a retained composer below it.
			const host = document.querySelector('.ash-chat-list-widget')!.parentElement!;
			host.classList.add('ash-chat');
			host.style.cssText = 'display:flex;flex-direction:column;width:916px;height:650px';
			const composer = document.createElement('div');
			composer.style.cssText = 'flex:0 0 220px';
			host.append(composer);
		});
		const paragraphs = Array.from({ length: 32 }, (_, index) => `Response section ${index}. ${'Synthetic reading content. '.repeat(8)}`).join('\n\n');
		const response: IChatListItem = { id: 'reply', type: 'agentMessage', text: code, transient: true };
		const pendingMedia: IChatListItem = { id: 'media', type: 'agentMessage', text: 'Synthetic media is being prepared.', transient: true };
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), [pendingMedia, response]);
		const block = page.locator('[data-item-id="reply"] .ash-chat-code-block');
		const editor = block.locator('.stanza-editor');
		const original = await editor.elementHandle();
		await block.locator('.stanza-editor-input').focus();
		await page.keyboard.press('ControlOrMeta+A');
		const selection = () => block.locator('.stanza-editor-input').evaluate(element => {
			const context = (element as HTMLElement & { editContext?: { selectionStart: number; selectionEnd: number; }; }).editContext;
			const input = element as HTMLTextAreaElement;
			return context ? { start: context.selectionStart, end: context.selectionEnd } : { start: input.selectionStart, end: input.selectionEnd };
		});
		const selected = await selection();
		expect(selected).toEqual({ start: 0, end: 'const value = 1;'.length });
		const copy = block.getByRole('button', { name: 'Copy', exact: true });
		await copy.focus();
		const viewport = page.locator('.ash-chat-list-widget .ash-scrollbar-viewport');
		await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
		const streamed = { ...response, text: code + '\n\n' + paragraphs };
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), [pendingMedia, streamed]);
		await expect(page.locator('[data-item-id="reply"]')).toContainText('Response section 31.');
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBe(0);
		expect(await selection()).toEqual(selected);
		await expect(copy).toBeFocused();
		const paragraph = page.locator('[data-item-id="reply"] p').filter({ hasText: /^Response section 12\./u });
		await viewport.evaluate((element, target) => { element.scrollTop += target!.getBoundingClientRect().top - element.getBoundingClientRect().top + 20; }, await paragraph.elementHandle());
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeGreaterThan(100);
		const top = await paragraph.evaluate(element => element.getBoundingClientRect().top);
		const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8DwHwQBEPgD/U6VwW8AAAAASUVORK5CYII=';
		const media = { ...pendingMedia, text: `Synthetic media is ready.\n\n![Synthetic response media](data:image/png;base64,${png}|width=320,height=320)`, transient: false };
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), [media, streamed]);
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), [media, { ...streamed, text: streamed.text.replace('= 1', '= 2'), transient: false }]);
		await expect.poll(() => page.getByRole('img', { name: 'Synthetic response media', exact: true }).evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(2);
		await expect(block.locator('.view-lines')).toContainText('const value = 2;');
		await expect.poll(async () => Math.abs(await paragraph.evaluate(element => element.getBoundingClientRect().top) - top)).toBeLessThanOrEqual(1);
		expect(await viewport.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeGreaterThan(100);
		expect(await editor.evaluate((element, previous) => element === previous, original)).toBe(true);
		expect(await selection()).toEqual(selected);
		await expect(copy).toBeFocused();
		await original?.dispose();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`provider corrections retain code selections, keyboard focus and updated copy text in ${locale}`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(text => window.ashChatTranscriptIntegration.stream(text, false), `Original.\n\n${code}`);
			const block = page.locator('[data-item-id="stream"] .ash-chat-code-block');
			const editor = block.locator('.stanza-editor');
			const original = await editor.elementHandle();
			await editor.click();
			await page.keyboard.press('ControlOrMeta+A');
			const selection = await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection);
			const copy = block.getByRole('button', { name: locale === 'en' ? 'Copy' : '复制', exact: true });
			await copy.focus();
			await expect(copy).toBeFocused();
			await page.evaluate(text => window.ashChatTranscriptIntegration.stream(text, true), `Correction.\n\n${code.replace('= 1', '= 2')}`);
			expect(await editor.evaluate((element, previous) => element === previous, original)).toBe(true);
			await expect(copy).toBeFocused();
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection)).toEqual(selection);
			await copy.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('const value = 2;');
			await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(1);
			await original?.dispose();
			expect(errors).toEqual([]);
		});
	}

	test('provider corrections retain selected paragraphs when inserting an earlier block', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const originalText = 'Selected paragraph.\n\nTail.';
		await page.evaluate(text => window.ashChatTranscriptIntegration.stream(text, false), originalText);
		const paragraph = page.locator('[data-item-id="stream"] p').first();
		const original = await paragraph.elementHandle();
		await paragraph.evaluate(element => {
			const range = document.createRange();
			range.selectNodeContents(element);
			const selection = document.getSelection()!;
			selection.removeAllRanges();
			selection.addRange(range);
		});
		await page.evaluate(text => window.ashChatTranscriptIntegration.stream(text, true), `Inserted explanation.\n\n${originalText}`);
		const selected = page.locator('[data-item-id="stream"] p').nth(1);
		expect(await selected.evaluate((element, previous) => element === previous, original)).toBe(true);
		expect(await page.evaluate(() => document.getSelection()!.toString())).toBe('Selected paragraph.');
		await original?.dispose();
	});

	test('loaded chat images copy original PNG bytes and encode other formats for the clipboard', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?locale=zh-CN');
		const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
		const items: IChatListItem[] = [
			{ id: 'stored-image', type: 'agentMessage', text: '', transient: false, content: [image], attachmentSource: source },
			{ id: 'inline-image', type: 'agentMessage', text: '', transient: false, content: [{ type: 'imageUrl', detail: 'auto', url: gif }] },
		];
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), items);
		const stored = page.locator('[data-item-id="stored-image"]');
		const copy = stored.getByRole('button', { name: '复制图片', exact: true });
		await expect(copy).toHaveCount(0);
		await stored.locator('.ash-chat-media > button').first().click();
		await copy.press('Enter');
		const expectedPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8DwHwQBEPgD/U6VwW8AAAAASUVORK5CYII=', 'base64');
		const clipboardImage = () => page.evaluate(() => window.ashChatTranscriptIntegration.state().copiedImage);
		await expect.poll(clipboardImage).toEqual([...expectedPng]);
		const inline = page.locator('[data-item-id="inline-image"]').getByRole('button', { name: '复制图片', exact: true });
		await inline.click();
		await expect.poll(async () => (await clipboardImage()).slice(16, 24)).toEqual([0, 0, 0, 1, 0, 0, 0, 1]);
		assert.deepEqual((await clipboardImage()).slice(0, 8), [137, 80, 78, 71, 13, 10, 26, 10]);
	});

	test('streamed media appears and disappears without replacing the response code editor', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const item: IChatListItem = { id: 'reply', type: 'agentMessage', text: code, transient: true };
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), item);
		const editor = page.locator('.ash-chat-code-block .stanza-editor');
		const original = await editor.elementHandle();
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), { ...item, content: [image], attachmentSource: source });
		const media = page.locator('.ash-chat-media');
		await expect(media).toBeVisible();
		await media.getByRole('button', { name: 'Load image', exact: true }).click();
		await expect.poll(() => media.locator('img').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(2);
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([{ ...item, text: item.text + '\n\nDone.', transient: false }]), item);
		await expect(media).toHaveCount(0);
		expect(await editor.evaluate((element, previous) => element === previous, original)).toBe(true);
		await original?.dispose();
	});

	test('delayed media above the reader preserves the visible message position', async function () {
		const { page } = browserTests;

		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/chatTranscript.html');
		await page.evaluate(rows => { window.ashChatTranscriptIntegration.delayAttachments(true); window.ashChatTranscriptIntegration.renderItems(rows); }, rows);
		const viewport = page.locator('.ash-chat-list-widget .ash-scrollbar-viewport');
		await page.locator('.ash-chat-media img').evaluate(element => { element.style.width = '300px'; element.style.height = '400px'; });
		await viewport.evaluate(element => {
			const target = document.querySelector('[data-item-id="reading-4"]')!;
			element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top + 20;
		});
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readingState().shouldFollow)).toBe(false);
		const position = () => page.locator('[data-item-id="reading-4"]').evaluate(element => element.getBoundingClientRect().top);
		const top = await position();
		const before = await viewport.evaluate(element => element.scrollTop);
		await page.locator('.ash-chat-media').getByRole('button', { name: 'Load image', exact: true }).evaluate(element => (element as HTMLButtonElement).click());
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.mediaState().requests.length)).toBe(1);
		await page.evaluate(() => window.ashChatTranscriptIntegration.finishMedia());
		await expect.poll(() => page.locator('.ash-chat-media img').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(2);
		await expect.poll(position).toBe(top);
		expect(await viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(before);
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.readingState().shouldFollow)).toBe(false);
		expect(errors).toEqual([]);
	});

	test('delayed media keeps a following transcript at the bottom', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		await page.evaluate(rows => { window.ashChatTranscriptIntegration.delayAttachments(true); window.ashChatTranscriptIntegration.renderItems(rows); }, rows);
		const viewport = page.locator('.ash-chat-list-widget .ash-scrollbar-viewport');
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBe(0);
		await page.locator('.ash-chat-media img').evaluate(element => { element.style.width = '300px'; element.style.height = '400px'; });
		await page.locator('.ash-chat-media').getByRole('button', { name: 'Load image', exact: true }).evaluate(element => (element as HTMLButtonElement).click());
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.mediaState().requests.length)).toBe(1);
		await page.evaluate(() => window.ashChatTranscriptIntegration.finishMedia());
		await expect.poll(() => page.locator('.ash-chat-media img').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(2);
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBe(0);
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.readingState().shouldFollow)).toBe(true);
	});

	test('retained transcript restores editor focus after host recreation and hidden updates', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const item: IChatListItem = { id: 'reply', type: 'agentMessage', text: code, transient: true };
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), item);
		await page.locator('.ash-chat-code-block .stanza-editor').click();
		const before = await page.evaluate(() => ({ state: window.ashChatTranscriptIntegration.readingState().focus, active: document.activeElement ? { tag: document.activeElement.tagName, role: document.activeElement.getAttribute('role'), className: document.activeElement.className } : undefined }));
		await page.evaluate(() => window.ashChatTranscriptIntegration.recreateTranscript());
		const after = await page.evaluate(() => ({ state: window.ashChatTranscriptIntegration.readingState().focus, active: document.activeElement ? { tag: document.activeElement.tagName, role: document.activeElement.getAttribute('role'), className: document.activeElement.className } : undefined }));
		await browserTests.info.attach('restored-focus', { body: JSON.stringify({ before, after }, null, 2), contentType: 'application/json' });
		await expect(page.locator('.ash-chat-code-block .stanza-editor-input')).toBeFocused();
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(false));
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([{ ...item, text: item.text + '\n\nFinished.', transient: false }]), item);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(true));
		await expect(page.locator('.ash-chat-markdown-part')).toContainText('Finished.');
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.readingState().shouldFollow)).toBe(true);
	});


	test('transcript wrapping preserves the visible message position when the host narrows', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const wrapping = rows.map(item => item.id.startsWith('reading-') ? { ...item, text: item.text + '\n\n' + 'Long wrapping content in this response. '.repeat(10) } : item);
		await page.evaluate(rows => window.ashChatTranscriptIntegration.renderItems(rows), wrapping);
		const viewport = page.locator('.ash-chat-list-widget .ash-scrollbar-viewport');
		await viewport.evaluate(element => {
			const target = document.querySelector('[data-item-id="reading-4"]')!;
			element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top + 20;
		});
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readingState().shouldFollow)).toBe(false);
		const position = () => page.locator('[data-item-id="reading-4"]').evaluate(element => element.getBoundingClientRect().top);
		const top = await position();
		const before = await viewport.evaluate(element => element.scrollTop);
		await page.locator('main').evaluate(element => { element.style.width = '220px'; });
		// Native scroll offsets quantize to device pixels while wrapped text has fractional bounds.
		const pixel = await page.evaluate(() => 1 / devicePixelRatio);
		await expect.poll(async () => Math.abs(await position() - top)).toBeLessThanOrEqual(pixel);
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(before);
	});


	test('Hook status changes preserve the focused and expanded real browser summary', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const run = { runId: 'hook-run', hookId: 'user:hook:browser', event: 'beforeTool', status: { type: 'running' as const }, startedAtUnixMs: 1, durationMs: 0, turnId: 'turn', toolCallId: 'tool', toolName: 'shell-command' };
		const item: IChatListItem = { id: 'hook:run', type: 'hook', text: '', transient: true, isError: false, hookPart: { kind: 'hook', run } };
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), item);
		const disclosure = page.locator('.ash-chat-hook');
		const summary = disclosure.locator('summary');
		const original = await summary.elementHandle();
		await summary.press('Enter');
		await expect.poll(() => disclosure.evaluate(element => (element as HTMLDetailsElement).open)).toBe(true);
		await expect(summary).toBeFocused();
		for (const status of [{ type: 'continued' as const }, { type: 'denied' as const, reason: '<img src=x> literal denial' }, { type: 'failed' as const, message: 'literal failure' }, { type: 'cancelled' as const, reason: 'literal cancellation' }]) {
			const isError = status.type === 'denied' || status.type === 'failed';
			const text = status.type === 'denied' || status.type === 'cancelled' ? status.reason : status.type === 'failed' ? status.message : '';
			await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), { ...item, text, transient: false, isError, hookPart: { kind: 'hook' as const, run: { ...run, status, durationMs: 25 } } });
			await expect(disclosure).toHaveAttribute('data-status', status.type);
			expect(await summary.evaluate((element, previous) => element === previous, original)).toBe(true);
			await expect(summary).toBeFocused();
			expect(await disclosure.evaluate(element => (element as HTMLDetailsElement).open)).toBe(true);
			expect(await disclosure.evaluate(element => element.closest('article')!.classList.contains('error'))).toBe(isError);
			await expect(disclosure.locator('p')).toHaveText(text);
			await expect(disclosure.locator('img')).toHaveCount(0);
		}
		await original?.dispose();
	});
});
