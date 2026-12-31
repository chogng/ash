import { testSessionPanes } from '../../../../test/browser/testSessionPanes.js';
import { createSession, SessionModel } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { BaseLayoutController } from '../../../layout/browser/baseSessionLayoutController.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { ISessionEditorWorkingSetService } from '../../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { DesktopLayoutController } from '../../../layout/browser/desktopLayoutController.js';
import { IOutputService } from '../../../../../workbench/services/output/common/output.js';
import { IViewDescriptorService, ViewContainerLocation, WorkbenchViewContainerId } from '../../../../../workbench/common/views.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { CustomViewService } from '../../../../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import assert from 'node:assert/strict';
import { suite, suiteSetup, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { getWindows } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { AbstractCustomView } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { MenuId } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ILogService, NullLoggerService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { TestWorkspaceService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import { IEditorService, type EditorOpenOptions } from '../../../../../workbench/services/editor/common/editorService.js';
import type { IEditorPartChangeEvent } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import type { IResourceEditorInput } from '../../../../../workbench/common/editor.js';
import { ILifecycleService, StartupKind } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { AbstractLifecycleService } from '../../../../../workbench/services/lifecycle/common/lifecycleService.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IPaneCompositePartService } from '../../../../../workbench/services/panecomposite/browser/panecomposite.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SESSIONS_NAVIGATION_CONTAINER_ID } from '../../../sessions/browser/views/sessionsView.js';
import { ISessionsConversationService } from '../../../../../workbench/services/sessions/common/sessionsConversation.js';
import { prepareArtifactSessionBinding, saveArtifactSessionBinding } from '../../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { SessionsEditorPageCanStartChatContext, SessionsEditorPageHasConversationContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { registerUntitledArtifact, resolveUntitledArtifact } from '../../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { ISessionChangesService } from '../../../../../workbench/services/sessions/common/sessionChangesService.js';
import { AgentWindowService, documentEntry } from '../../browser/agentWindowService.js';
import { SessionChangesEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../../workbench/services/sessions/common/agentWindowService.js';
import { ASH_CHAT_SOURCE, CHAT_WORKSPACE_ENTRY_REQUEST, SHOW_ASH_CHAT_COMMAND, SHOW_CHAT_WORKSPACE_COMMAND } from '../../../../../workbench/services/sessions/common/chatWorkspace.js';

suite('AgentWindowService lifecycle and focus', () => {
	suiteSetup(() => { getWindows(); });

	test('opens Code and uses the registered Chat entry for the current host', async () => {
		using fixture = new EntryFixture();
		const calls: string[] = [];
		using browserChat = CommandsRegistry.register('sessions.open.chat', () => {
			calls.push('browser');
			return fixture.service.openEntry(chatEntry);
		});
		await fixture.service.open('code');
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'code');
		await fixture.service.open('chat');
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'chat');

		using desktopChat = CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, () => {
			calls.push('desktop');
			return fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat' });
		});
		await fixture.service.open('code');
		await fixture.service.open('chat');
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'chat');
		assert.equal(fixture.chatSource.at(-1), 'desktop-chat');
		assert.deepEqual(calls, ['browser', 'desktop']);
	});

	test('switching modes preserves each host selection without opening the other thread', async () => {
		const opened: string[] = [];
		const session = createSession({
			sessionId: 'same', title: 'Task', status: 'active', nextApprovalMode: 'manual',
			workspace: { authorityId: 'local', root: '/work' },
			chats: ['root', 'peer'].map(threadId => ({ threadId, status: 'active' as const, origin: { type: 'root' as const } })),
		});
		using fixture = new EntryFixture(undefined, undefined, {
			...testSessionPanes({ compact: () => ({ kind: 'session', active: { session, threadId: 'peer' } }), code: () => ({ kind: 'session', active: { session, threadId: 'root' } }) }),
			openThread: async (id, thread, options) => { opened.push([options?.reveal, id, thread].join('/')); },

			selectChatThread: (id, thread) => opened.push(['chat', id, thread].join('/')),
		});
		using desktop = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => undefined);
		using chat = CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, () => fixture.service.openEntry({ ...chatEntry, chatSource: ASH_CHAT_SOURCE }));
		await fixture.service.open('chat');
		await fixture.service.open('code');
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'code');
		await fixture.service.open('chat');
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'chat');
		assert.deepEqual(opened, []);
	});

	test('a delayed Chat entry cannot finish after a later Code switch', async () => {
		using fixture = new EntryFixture();
		const preparingChat = new DeferredPromise<void>();
		const prepared = new DeferredPromise<void>();
		using command = CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, async () => {
			await preparingChat.complete();
			await prepared.p;
			await fixture.service.openEntry(chatEntry);
		});
		const chat = fixture.service.open('chat');
		await preparingChat.p;
		const code = fixture.service.open('code');
		await prepared.complete();
		await Promise.all([chat, code]);
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'code');
	});

	test('the shared side panel command is scoped to pages that support a conversation and editor', async () => {
		using fixture = new EntryFixture();
		const commands = fixture.commands;
		const id = TOGGLE_SIDE_PANEL_COMMAND_ID;
		using palette = new MenuService(commands, fixture.contextKeys).createMenu(MenuId.CommandPalette);
		const paletteAction = () => palette.getActions().flatMap(([, actions]) => actions).find(action => action.id === id);
		await fixture.service.openEntry(documentEntry);
		assert.equal(fixture.visible.get('editor'), false);
		await paletteAction()!.run();
		assert.equal(fixture.visible.get('editor'), true);
		await commands.executeCommand(id);
		assert.equal(fixture.visible.get('editor'), false);

		const sheet = { resource: URI.file('/draft.xlsx') };
		await fixture.service.openEntry({
			...chatEntry, id: 'sheet', content: 'editor', editorTool: 'artifacts', editorInput: sheet,
			sessionsVisibility: 'visible', chatSource: 'desktop-chat',
		});
		await fixture.service.setConversationVisible(false);
		await paletteAction()!.run();
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.visible.get('sessions'), true);
		await paletteAction()!.run();
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.activeInput, sheet);

		await fixture.service.openEntry({ ...chatEntry, id: 'projects', content: 'editor' });
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(paletteAction(), undefined);
		await commands.executeCommand(id);
		assert.equal(fixture.visible.get('editor'), true);
		fixture.service.dispose();
		assert.ok(CommandsRegistry.getCommand(id));
		fixture.dispose();
		assert.equal(CommandsRegistry.getCommand(id), undefined);
	});

	test('a side panel toggle queued in Code does not open the next Chat entry’s panel', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(documentEntry);
		const navigation = fixture.service.openEntry(chatEntry);
		const toggle = fixture.commands.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
		await Promise.all([navigation, toggle]);
		assert.equal(fixture.visible.get('editor'), false);
	});

	test('Chat toggles its container independently of Code and retains browser and file tabs', async () => {
		using fixture = new EntryFixture();
		const command = TOGGLE_SIDE_PANEL_COMMAND_ID;
		const entry = { ...chatEntry, chatSource: 'desktop-chat' };
		using palette = new MenuService(fixture.commands, fixture.contextKeys).createMenu(MenuId.CommandPalette);
		const paletteShowsToggle = () => palette.getActions().some(([, actions]) => actions.some(action => action.id === command));
		await fixture.service.openEntry(entry);
		assert.equal(paletteShowsToggle(), true);
		await fixture.commands.executeCommand(command);
		assert.equal(fixture.visible.get('editor'), true);
		assert.deepEqual(fixture.service.conversationEditors, []);

		const browser = { resource: URI.parse('ash-browser:/retained') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(browser, target));
		const pdf = { resource: URI.file('/report.pdf') };
		await fixture.service.openSidebarFile(pdf, { rowId: 'report', restoreFocus: () => { }, signal: new AbortController().signal });
		const fileGroup = fixture.activeGroupId;
		await fixture.service.setConversationVisible(false);
		await fixture.commands.executeCommand(command);
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.visible.get('sessions'), true);
		assert.equal(fixture.focused, 'conversation');
		fixture.editorChanged.fire({ kind: 'activeGroupChanged', groupId: fileGroup });
		assert.equal(fixture.visible.get('editor'), false);

		await fixture.service.openEntry(documentEntry);
		assert.equal(paletteShowsToggle(), true);
		assert.equal(fixture.visible.get('editor'), false);
		await fixture.commands.executeCommand(command);
		assert.equal(fixture.visible.get('editor'), true);
		await fixture.service.openEntry(entry);
		assert.equal(fixture.visible.get('editor'), false);
		assert.deepEqual(fixture.service.conversationEditors, [browser]);
		assert.equal(fixture.service.isConversationEditor(pdf.resource, true), true);
		await fixture.commands.executeCommand(command);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.focused, 'editor');

		await fixture.service.openEntry(documentEntry);
		await fixture.commands.executeCommand(command);
		await fixture.service.openEntry(entry);
		assert.equal(fixture.visible.get('editor'), true);
		await fixture.service.openEntry(documentEntry);
		assert.equal(fixture.visible.get('editor'), false);
	});

	test('Chat browser pages keep their owner across Code switches and group replacement', async () => {
		using fixture = new EntryFixture();
		const entry = { ...chatEntry, chatSource: 'desktop-chat' };
		await fixture.service.openEntry(entry);
		const input = { resource: URI.parse('ash-browser:/chat-page') };
		await fixture.service.openConversationBrowser(async target => {
			await fixture.openEditor(input, target);
		});
		assert.deepEqual(fixture.service.conversationEditors, [input]);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.visible.get('sessions'), true);
		fixture.revealActiveEditor.fire();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), entry.restoreCommand);
		assert.equal(fixture.service.sessionEditorRestorationEnabled.get(), true);
		assert.deepEqual(fixture.conversationKinds, []);
		await fixture.service.openEntry(documentEntry);
		assert.deepEqual(fixture.service.conversationEditors, []);
		assert.equal(fixture.service.isConversationEditor(input.resource, true), false);
		await fixture.service.openEntry(entry);
		assert.deepEqual(fixture.service.conversationEditors, [input]);
		assert.equal(fixture.visible.get('editor'), true);
	});

	test('conversation details follow the selected thread and honor a collapsed overview', async () => {
		using fixture = new EntryFixture();
		const main = { id: 'main', detailsContainerId: 'workflow-tasks' };
		const selection = observableValue<{ id: string; detailsContainerId?: string; }>('selection', { id: 'main' });
		await fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat', browserContext: selection });
		assert.equal(fixture.visible.get('auxiliarybar'), false);
		selection.set(main, undefined);
		await fixture.service.runOperation(async () => { });
		assert.ok(fixture.opened.some(item => item.id === 'workflow-tasks' && !item.focus));
		assert.equal(fixture.visible.get('auxiliarybar'), true);
		selection.set({ id: 'other' }, undefined);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.visible.get('auxiliarybar'), false);
		selection.set(main, undefined);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.visible.get('auxiliarybar'), true);
		fixture.visible.set('auxiliarybar', false);
		fixture.partVisibilityChanged.fire({ partId: 'auxiliarybar', visible: false });
		selection.set({ id: 'other' }, undefined);
		await fixture.service.runOperation(async () => { });
		selection.set(main, undefined);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.visible.get('auxiliarybar'), false);
	});

	test('browser tabs restore with their conversation working set', async () => {
		using fixture = new EntryFixture();
		const browserContext = observableValue('conversation', 'one');
		const entry = { ...chatEntry, chatSource: 'desktop-chat', browserContext: browserContext.map(id => ({ id })) };
		await fixture.service.openEntry(entry);
		const first = { resource: URI.parse('ash-browser:/one') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(first, target));
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(fixture.service.conversationEditors, [first]);
		browserContext.set('two', undefined);
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(fixture.service.conversationEditors, []);
		assert.equal(fixture.visible.get('editor'), false);
		const second = { resource: URI.parse('ash-browser:/two') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(second, target));
		browserContext.set('one', undefined);
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(fixture.service.conversationEditors, [first]);
		assert.equal(fixture.visible.get('editor'), true);
		await fixture.commands.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
		await fixture.service.openEntry(documentEntry);
		await fixture.service.openEntry(entry);
		assert.equal(fixture.visible.get('editor'), false);
		assert.deepEqual(fixture.service.conversationEditors, [first]);
		browserContext.set('two', undefined);
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(fixture.service.conversationEditors, [second]);
		assert.equal(fixture.visible.get('editor'), true);
		assert.deepEqual(fixture.errors, []);
	});

	test('Chat browser can hide and restore the conversation without closing its tabs', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat' });
		const input = { resource: URI.parse('ash-browser:/retained-page') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(input, target));
		await fixture.service.setConversationVisible(false, { preserveFocus: true });
		assert.equal(fixture.visible.get('sessions'), false);
		assert.deepEqual(fixture.service.conversationEditors, [input]);
		await fixture.service.setConversationVisible(true);
		assert.equal(fixture.visible.get('sessions'), true);
		assert.deepEqual(fixture.service.conversationEditors, [input]);
	});

	test('browser tab operations stay in the committed Chat working set', async () => {
		using fixture = new EntryFixture();
		const context = observableValue('browser context', 'one');
		await fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat', browserContext: context.map(id => ({ id })) });
		const firstContext = fixture.service.conversationBrowserContext.get()?.id;
		const first = { resource: URI.parse('ash-browser:/first') };
		const second = { resource: URI.parse('ash-browser:/second') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(first, target));
		await fixture.service.openConversationBrowser(target => fixture.openEditor(second, target));
		await fixture.service.closeConversationEditor(first);
		assert.deepEqual(fixture.service.conversationEditors, [second]);
		context.set('two', undefined);
		await fixture.service.runOperation(async () => { });
		assert.notEqual(fixture.service.conversationBrowserContext.get()?.id, firstContext);
		await fixture.service.closeConversationEditor(second);
		context.set('one', undefined);
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(fixture.service.conversationEditors, [second], 'A stale close cannot remove a tab from an inactive conversation');
		await fixture.service.openEntry(documentEntry);
		assert.equal(fixture.service.conversationBrowserContext.get(), undefined);
	});

	test('Chat files and panel visibility follow the conversation working set', async () => {
		using fixture = new EntryFixture();
		const browserContext = observableValue<{ id: string; draftId?: string; }>('selection', { id: 'draft' });
		await fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat', browserContext });
		const file = URI.file('/draft.txt');
		await fixture.service.openSessionWorkspaceFile(file, undefined, () => true);
		browserContext.set({ id: 'first', draftId: 'draft' }, undefined);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.service.isConversationEditor(file, true), true);
		await fixture.commands.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
		browserContext.set({ id: 'second' }, undefined);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.service.isConversationEditor(file, true), false);
		const other = URI.file('/second.txt');
		await fixture.service.openSessionWorkspaceFile(other, undefined, () => true);
		browserContext.set({ id: 'first' }, undefined);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.service.isConversationEditor(file, true), true);
		assert.equal(fixture.service.isConversationEditor(other, true), false);
		assert.equal(fixture.visible.get('editor'), false);
		browserContext.set({ id: 'second' }, undefined);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.service.isConversationEditor(other, true), true);
		assert.equal(fixture.visible.get('editor'), true);
		assert.deepEqual(fixture.errors, []);
	});

	test('a materialized Chat conversation adopts the browser tabs from its draft', async () => {
		using fixture = new EntryFixture();
		const browserContext = observableValue<{ id: string; draftId?: string; }>('browser context', { id: 'draft-one' });
		await fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat', browserContext });
		const tab = { resource: URI.parse('ash-browser:/reference') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(tab, target));
		browserContext.set({ id: 'thread-one', draftId: 'draft-one' }, undefined);
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(fixture.service.conversationEditors, [tab]);
		assert.equal(fixture.visible.get('editor'), true);
		browserContext.set({ id: 'draft-two' }, undefined);
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(fixture.service.conversationEditors, []);
		browserContext.set({ id: 'thread-one' }, undefined);
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(fixture.service.conversationEditors, [tab]);
	});

	test('removing an empty browser group retires its working-set identity', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat' });
		const input = { resource: URI.parse('ash-browser:/last') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(input, target));
		const groupId = fixture.activeGroupId;
		await fixture.service.closeConversationEditor(input);
		fixture.editorChanged.fire({ kind: 'groupRemoved', groupId });
		assert.equal(fixture.service.isEntryToolGroup(groupId), false);
		await fixture.service.openEntry(documentEntry);
	});

	test('a product sidebar keeps its navigation while switching between a conversation and an editor', async () => {
		using fixture = new EntryFixture();
		const chat = { ...chatEntry, chatSource: 'desktop-chat' };
		await fixture.service.openEntry(chat);
		assert.equal(fixture.contextKeys.getValue('sessions.activity.chatNavigationSelected'), true);
		await fixture.service.openEntry(projectsEntry);
		const signal = new AbortController().signal;
		assert.equal(await fixture.service.openSidebarConversation(chat, projectsEntry.sidebarContainerId, signal), true);
		assert.equal(fixture.contextKeys.getValue(projectsEntry.activityContext), true);
		assert.equal(fixture.contextKeys.getValue('sessions.activity.chatNavigationSelected'), false);
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.visible.get('sessions'), true);
		assert.equal(fixture.opened.at(-1)?.id, projectsEntry.sidebarContainerId);
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), projectsEntry.restoreCommand);
		const pdf = { resource: URI.file('/report.pdf') };
		await fixture.service.openSidebarFile(pdf, { rowId: 'report', sidebarContainerId: projectsEntry.sidebarContainerId, restoreFocus: () => { }, signal });
		assert.equal(fixture.activeInput, pdf);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.visible.get('sessions'), false);
		assert.deepEqual(fixture.service.activeSidebarFile.get(), { rowId: 'report', sidebarContainerId: projectsEntry.sidebarContainerId });
		assert.equal(await fixture.service.openSidebarConversation(chat, projectsEntry.sidebarContainerId, signal), true);
		assert.equal(fixture.service.activeSidebarFile.get(), undefined);
		await fixture.service.openEntry({ ...projectsEntry, id: 'other', sidebarContainerId: undefined });
		assert.equal(fixture.opened.at(-1)?.id, chat.sidebarContainerId);
	});

	test('queued sidebar opens cannot navigate after leaving their product page', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(projectsEntry);
		const switching = fixture.service.openEntry(documentEntry);
		const signal = new AbortController().signal;
		const file = fixture.service.openSidebarFile({ resource: URI.file('/report.pdf') }, {
			rowId: 'report', sidebarContainerId: projectsEntry.sidebarContainerId, restoreFocus: () => { }, signal,
		});
		const conversation = fixture.service.openSidebarConversation(chatEntry, projectsEntry.sidebarContainerId, signal);
		await switching;
		await file;
		assert.equal(await conversation, false);
		assert.equal(fixture.contextKeys.getValue(projectsEntry.activityContext), false);
		assert.equal(fixture.activeGroupId, 'documents');
		assert.deepEqual(fixture.pageInputs, [projectsEntry.editorInput]);
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.service.activeSidebarFile.get(), undefined);
	});

	test('sidebar selection follows the visible editor tab and clears when the tab closes', async () => {
		using fixture = new EntryFixture();
		const entry = { ...chatEntry, chatSource: 'desktop-chat' };
		await fixture.service.openEntry(entry);
		const first = { resource: URI.file('/first/report.pdf') };
		const second = { resource: URI.file('/second/report.pdf') };
		const signal = new AbortController().signal;
		let selected: string | undefined;
		using selection = autorun(reader => { selected = fixture.service.activeSidebarFile.read(reader)?.rowId; });

		await fixture.service.openSidebarFile(first, { rowId: 'first', restoreFocus: () => { }, signal });
		assert.equal(selected, 'first');
		await fixture.service.openSidebarFile(second, { rowId: 'second', restoreFocus: () => { }, signal });
		assert.equal(selected, 'second');
		fixture.changeActiveDocument(first);
		assert.equal(selected, 'first');

		await fixture.service.openEntry(entry);
		assert.equal(selected, undefined);
		fixture.changeActiveDocument(second);
		assert.equal(selected, 'second');
		await fixture.closeRetainedEditor(second);
		assert.equal(selected, undefined);
	});

	for (const mode of ['chat', 'code'] as const) {
		test(mode + ' closes the editor only after its last tab and keeps it closed across mode switches', async () => {
			using fixture = new EntryFixture();
			const chat = { ...chatEntry, chatSource: ASH_CHAT_SOURCE };
			const entry = mode === 'chat' ? chat : documentEntry;
			await fixture.service.openEntry(entry);
			const first = { resource: URI.file('/first.txt') };
			const second = { resource: URI.file('/second.txt') };
			for (const input of [first, second]) {
				if (mode === 'chat') await fixture.service.openConversationBrowser(target => fixture.openEditor(input, target));
				else await fixture.openEditor(input, { groupId: fixture.activeGroupId });
			}
			await fixture.service.runOperation(async () => { });
			assert.equal(fixture.visible.get('editor'), true);
			await fixture.service.setConversationVisible(false);
			await fixture.closeRetainedEditor(second);
			assert.equal(fixture.visible.get('editor'), true);
			assert.equal(fixture.visible.get('sessions'), false);
			await fixture.closeRetainedEditor(first);
			assert.equal(fixture.visible.get('editor'), false);
			assert.equal(fixture.visible.get('sessions'), true);
			assert.equal(fixture.focused, 'conversation');
			assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), mode);
			await fixture.service.openEntry(mode === 'chat' ? documentEntry : chat);
			await fixture.service.openEntry(entry);
			assert.equal(fixture.visible.get('editor'), false);
		});
	}

	test('closing the last Chat browser tab preserves the open project PDF', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat' });
		const pdf = { resource: URI.file('/report.pdf'), readOnly: true };
		await fixture.service.openSidebarFile(pdf, { rowId: 'report', restoreFocus: () => { }, signal: new AbortController().signal });
		const fileGroup = fixture.activeGroupId;
		assert.equal(fixture.service.isConversationBrowserGroup(fileGroup, true), true);
		const browser = { resource: URI.parse('ash-browser:/reference') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(browser, target));
		await fixture.closeRetainedEditor(browser);
		fixture.visibleEditorsChanged.fire();
		assert.equal(fixture.service.isConversationEditor(pdf.resource, true), true);
		assert.equal(fixture.groupVisibility.get(String(fileGroup)), undefined);
		assert.equal(fixture.visible.get('editor'), true);
	});

	test('a sidebar file opens alone and restores its conversation only when Chat is shown beside it', async () => {
		using fixture = new EntryFixture();
		const browserContext = observableValue('browser context', 'first');
		const openedDocuments: URI[] = [];
		const entry = {
			...chatEntry, chatSource: 'desktop-chat', browserContext: browserContext.map(id => ({ id })),
			openDocumentConversation: async (resource: URI) => {
				openedDocuments.push(resource);
				browserContext.set('first', undefined);
			},
		};
		await fixture.service.openEntry(entry);
		const pdf = { resource: URI.file('/report.pdf') };
		const signal = new AbortController().signal;
		await fixture.service.openSidebarFile(pdf, { rowId: 'report', restoreFocus: () => { }, signal });
		assert.equal(fixture.visible.get('sessions'), false);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.focused, 'editor');
		assert.deepEqual(openedDocuments, []);

		browserContext.set('second', undefined);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.visible.get('sessions'), false);
		assert.equal(fixture.visible.get('editor'), true);

		await fixture.service.setConversationVisible(true, { preserveFocus: true });
		await fixture.service.runOperation(async () => { });
		assert.deepEqual(openedDocuments, [pdf.resource]);
		assert.equal(fixture.visible.get('sessions'), true);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.focused, 'editor');

		await fixture.service.openEntry(entry);
		assert.equal(fixture.visible.get('sessions'), true);
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.focused, 'conversation');
		assert.equal(fixture.service.isConversationEditor(pdf.resource, true), true);
	});

	test('Closing a project file restores sidebar focus while Chat browser tabs stay open', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry({ ...chatEntry, chatSource: 'desktop-chat' });
		const browser = { resource: URI.parse('ash-browser:/reference') };
		await fixture.service.openConversationBrowser(target => fixture.openEditor(browser, target));
		const browserGroup = fixture.activeGroupId;
		const pdf = { resource: URI.file('/report.pdf'), readOnly: true };
		let focusRestored = false;
		await fixture.service.openSidebarFile(pdf, {
			rowId: 'report', restoreFocus: () => { focusRestored = true; }, signal: new AbortController().signal,
		});
		const fileGroup = fixture.activeGroupId;
		assert.equal(fileGroup, browserGroup);
		assert.equal(fixture.service.isConversationEditor(pdf.resource, true), true);
		await fixture.closeRetainedEditor(pdf);
		assert.equal(focusRestored, true);
		assert.ok(!fixture.groupChanges.includes(fileGroup + ':false'));
		assert.deepEqual(fixture.service.conversationEditors, [browser]);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.visible.get('sessions'), true);
	});

	test('Chat uses the Sessions Part without restoring Code editors, and Code returns to the grid', async () => {
		using fixture = new EntryFixture();
		const chatSource = 'desktop-chat';
		await fixture.service.openEntry({ ...chatEntry, chatSource });
		assert.deepEqual(fixture.chatSource, [chatSource]);
		assert.deepEqual(fixture.conversationKinds, []);
		assert.equal(fixture.service.sessionEditorRestorationEnabled.get(), true);
		assert.equal(fixture.focused, 'conversation');
		await fixture.service.openEntry(documentEntry);
		assert.deepEqual(fixture.chatSource, [chatSource, undefined]);
		assert.deepEqual(fixture.conversationKinds, ['code']);
		assert.equal(fixture.service.sessionEditorRestorationEnabled.get(), true);
	});

	test('entry visits replay feature selection, layout and focus without losing their initializer', async () => {
		using fixture = new EntryFixture();
		let workspace = 'home';
		const artifact: IAgentWindowEntry = {
			id: 'artifacts.home', content: 'editor', activityContext: 'sessions.activity.artifactsSelected',
			restoreCommand: 'sessions.restore.artifacts', focus: 'editor',
		};
		await fixture.service.openEntry(chatEntry);
		await fixture.service.openEntry(artifact, () => { workspace = 'docs'; return { ...artifact, id: 'artifacts.docs' }; });
		const docs = fixture.visits.at(-1)!;
		await fixture.service.openEntry(artifact, () => { workspace = 'sheet'; return { ...artifact, id: 'artifacts.sheet' }; });
		await docs.open();
		assert.equal(workspace, 'docs');
		assert.equal(fixture.visits.at(-1)?.id, 'artifacts.docs');
		assert.equal(fixture.focused, 'editor');
		await fixture.visits[0]!.open();
		assert.equal(fixture.contextKeys.getValue('sessions.activity.artifactsSelected'), false);
		assert.equal(fixture.focused, 'conversation');
	});

	test('history restores the workspace mode captured by a shared page', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(documentEntry);
		await fixture.service.openEntry({ ...chatEntry, id: 'customize', content: 'editor', agentWindowMode: 'current' });
		const customize = fixture.visits.at(-1)!;
		await fixture.service.openEntry({ ...chatEntry, agentWindowMode: 'chat' });
		await customize.open();
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'code');
	});

	test('Artifacts selects only the restored chat and clears it when the binding becomes unavailable', async () => {
		using fixture = new EntryFixture();
		const activityContext = 'sessions.activity.artifactsSelected';
		const home: IAgentWindowEntry = { id: 'artifacts.home', agentWindowMode: 'chat', content: 'editor', activityContext, restoreCommand: 'sessions.show.artifacts' };
		const doc: IAgentWindowEntry = {
			...home, id: 'docs', editorTool: 'artifacts', editorInput: { resource: URI.file('/draft.docx') },
			chatSource: 'ashChat', sessionsVisibility: 'visible', prepareSession: async () => 'sessions.activity.ashChatSelected',
		};
		await fixture.service.openEntry(home);
		await fixture.service.openEntry(doc);
		assert.equal(fixture.contextKeys.getValue(activityContext), false);
		assert.equal(fixture.contextKeys.getValue('sessions.activity.ashChatSelected'), true);
		assert.equal(fixture.contextKeys.getValue('sessions.activity.chatNavigationSelected'), true);
		assert.equal(fixture.contextKeys.getValue('sessions.chatConversationPage'), false);
		await fixture.service.openEntry({ ...doc, prepareSession: async () => false });
		assert.equal(fixture.contextKeys.getValue(activityContext), true);
		assert.equal(fixture.contextKeys.getValue('sessions.activity.ashChatSelected'), false);
		assert.equal(fixture.contextKeys.getValue('sessions.activity.chatNavigationSelected'), false);
	});

	test('closing the last bound artifact returns to its conversation while an unavailable binding returns home', async () => {
		for (const { bound, emptyPane } of [{ bound: true, emptyPane: false }, { bound: true, emptyPane: true }, { bound: false, emptyPane: false }]) {
			using fixture = new EntryFixture();
			const chat = { ...chatEntry, chatSource: ASH_CHAT_SOURCE };
			const destinations: string[] = [];
			using workspace = CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, () => {
				destinations.push('chat');
				return fixture.service.openEntry(chat);
			});
			using home = CommandsRegistry.register('sessions.show.artifacts', () => { destinations.push('home'); });
			if (bound) {
				await fixture.service.openEntry({ ...chatEntry, content: 'editor', id: 'library', editorInput: { resource: URI.parse('ash-artifacts:/page') }, showEditorTabs: false });
			}
			await fixture.service.openEntry(chat);
			if (emptyPane) {
				await fixture.commands.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
				assert.equal(fixture.visible.get('editor'), true);
			}
			const sheet: IAgentWindowEntry = {
				...chat, id: 'sheet', content: 'editor', editorTool: 'artifacts', sessionsVisibility: 'visible',
				prepareSession: async () => bound ? chat.activityContext : false,
			};
			const first = { resource: URI.file('/first.xlsx') };
			const second = { resource: URI.file('/second.xlsx') };
			await fixture.service.openEntry({ ...sheet, editorInput: first });
			await fixture.service.openEntry({ ...sheet, editorInput: second });
			await fixture.closeRetainedEditor(second);
			assert.deepEqual(destinations, []);
			await fixture.closeRetainedEditor(first);
			await fixture.service.runOperation(async () => { });
			assert.deepEqual(destinations, [bound ? 'chat' : 'home']);
			if (bound) {
				assert.equal(fixture.visible.get('editor'), false);
				assert.equal(fixture.visible.get('sessions'), true);
				assert.equal(fixture.focused, 'conversation');
			}
		}
	});

	test('a bound standalone editor offers layout actions and restores its own thread when the panel is hidden', async () => {
		const chatSelection = observableValue('chatSelection', { kind: 'thread' as const, sessionId: 'session', threadId: 'previous' });
		using fixture = new EntryFixture(undefined, undefined, { chatSelection });
		const requests: unknown[] = [];
		using desktop = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => undefined);
		using command = CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, (_accessor, request) => {
			requests.push(request);
			return { ...chatEntry, chatSource: ASH_CHAT_SOURCE };
		});
		const resource = URI.file('/local.docx');
		await saveArtifactSessionBinding(fixture.storage, { resource, kind: 'docs', sessionId: 'session', threadId: 'bound' });
		await fixture.service.openEntry({
			...chatEntry, id: 'docs', content: 'editor', editorTool: 'artifacts', sessionsVisibility: 'optional', editorInput: { resource },
			openDocumentConversation: async () => { chatSelection.set({ ...chatSelection.get(), threadId: 'bound' }, undefined); },
		});
		assert.equal(fixture.service.activeArtifactOwner, undefined);
		assert.equal(fixture.contextKeys.getValue(SessionsEditorPageCanStartChatContext.key), false);
		assert.equal(fixture.contextKeys.getValue(SessionsEditorPageHasConversationContext.key), true);
		assert.deepEqual(requests, []);
		assert.equal(fixture.visible.get('sessions'), false);
		await fixture.commands.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
		assert.deepEqual(requests, [CHAT_WORKSPACE_ENTRY_REQUEST]);
		assert.deepEqual(fixture.service.activeArtifactOwner, { kind: 'session', sessionId: 'session', threadId: 'bound' });
		assert.equal(fixture.visible.get('sessions'), true);
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.chatSource.at(-1), ASH_CHAT_SOURCE);
		await fixture.commands.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.activeInput?.resource, resource);
		assert.equal(requests.length, 1);
	});

	test('standalone title actions follow archive, restore and removal of the last available thread', async () => {
		const model = (status: 'active' | 'archived', threads: string[]) => ({
			sessionId: 'session', title: 'Session', status, nextApprovalMode: 'manual' as const,
			chats: threads.map(threadId => ({ threadId, status: threadId === 'archived' ? 'archived' as const : 'active' as const, origin: { type: 'root' as const } })),
		});
		const session = new SessionModel(model('active', ['archived', 'live']));
		using fixture = new EntryFixture(undefined, undefined, undefined, { getSession: () => session });
		const resource = URI.file('/restored.docx');
		for (const threadId of ['archived', 'live']) {
			await saveArtifactSessionBinding(fixture.storage, { resource, kind: 'docs', sessionId: 'session', threadId });
		}
		await fixture.service.openEntry({
			...chatEntry, id: 'docs', content: 'editor', editorTool: 'artifacts', sessionsVisibility: 'optional',
			editorInput: { resource }, openDocumentConversation: async () => assert.fail('Observing a document must not navigate'),
		});
		const check = (bound: boolean) => {
			assert.equal(fixture.contextKeys.getValue(SessionsEditorPageCanStartChatContext.key), !bound);
			assert.equal(fixture.contextKeys.getValue(SessionsEditorPageHasConversationContext.key), bound);
			assert.equal(fixture.visible.get('sessions'), false);
		};
		check(true);
		session.update(createSession(model('archived', ['live'])));
		check(false);
		session.update(createSession(model('active', ['live'])));
		check(true);
		session.update(createSession(model('active', ['archived', 'unrelated'])));
		check(false);
		session.update(createSession(model('active', ['live'])));
		check(true);
	});

	test('Chat and layout actions track a provisional binding and rollback before the first save', async () => {
		using fixture = new EntryFixture();
		const resource = URI.file('/new.docx');
		registerUntitledArtifact(fixture.storage, resource, () => true);
		await fixture.service.openEntry({
			...chatEntry, id: 'docs', content: 'editor', editorTool: 'artifacts', sessionsVisibility: 'optional',
			editorInput: { resource }, openDocumentConversation: async () => { },
		});
		const actions = () => ({
			chat: fixture.contextKeys.getValue(SessionsEditorPageCanStartChatContext.key),
			layout: fixture.contextKeys.getValue(SessionsEditorPageHasConversationContext.key),
		});
		assert.deepEqual(actions(), { chat: true, layout: false });
		const binding = prepareArtifactSessionBinding(fixture.storage, { resource, kind: 'docs', sessionId: 'session', threadId: 'thread' })!;
		await binding.ready;
		assert.deepEqual(actions(), { chat: false, layout: true });
		const toggle = fixture.commands.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
		binding.rollback();
		await toggle;
		assert.deepEqual(actions(), { chat: true, layout: false });
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.visible.get('sessions'), false);
		resolveUntitledArtifact(fixture.storage, resource, false);
	});

	test('a standalone artifact starts Chat on demand while links from Chat keep the originating conversation', async () => {
		using fixture = new EntryFixture();
		using command = CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, () => chatEntry);
		const opened: URI[] = [];
		const resource = URI.parse('ash-artifacts:/slides/79130868-0c5b-4932-bb56-08c70ed99437');
		const entry: IAgentWindowEntry = {
			...chatEntry, id: 'slides', content: 'editor', editorTool: 'artifacts', sessionsVisibility: 'optional',
			focus: 'editor', editorInput: { resource }, conversationKind: 'chat',
			openDocumentConversation: async input => { opened.push(input); },
		};
		await fixture.service.openEntry(chatEntry);
		await fixture.service.openEntry(entry, undefined, { source: 'link' });
		assert.equal(fixture.visible.get('sessions'), true);
		await fixture.service.openEntry(entry);
		assert.equal(fixture.visible.get('sessions'), false);
		assert.deepEqual(opened, []);
		await fixture.service.setConversationVisible(true);
		assert.equal(fixture.visible.get('sessions'), true);
		await fixture.service.setConversationVisible(false);
		await fixture.service.setConversationVisible(true);
		assert.deepEqual(opened, [resource]);
	});

	test('selecting a retained tab preserves the current chat source, binding and visibility', async () => {
		using fixture = new EntryFixture();
		const first = { resource: URI.file('/first.docx') };
		const second = { resource: URI.file('/second.docx') };
		const activated: string[] = [];
		const prepared: string[] = [];
		const entry: IAgentWindowEntry = {
			...chatEntry, id: 'docs', content: 'editor', editorTool: 'artifacts', sessionsVisibility: 'visible',
			onDidActivateEditor: input => activated.push(input.resource.path),
		};
		await fixture.service.openEntry({
			...entry, editorInput: first, chatSource: 'first-chat',
			prepareSession: async () => { prepared.push('first'); return 'first.selected'; },
		});
		await fixture.service.openEntry({
			...entry, editorInput: second, chatSource: 'second-chat',
			prepareSession: async () => { prepared.push('second'); return 'second.selected'; },
		});
		assert.equal(fixture.activeGroupId, 'pages');
		assert.equal(fixture.visible.get('sessions'), true);
		fixture.partChanges.length = 0;
		fixture.changeActiveDocument(first);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.contextKeys.getValue('second.selected'), true);
		assert.equal(fixture.visible.get('sessions'), true);
		assert.ok(!fixture.partChanges.includes('available:sessions'));
		await fixture.service.setConversationVisible(false);
		fixture.changeActiveDocument(second);
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.visible.get('sessions'), false);
		assert.deepEqual(prepared, ['first', 'second']);
		assert.deepEqual(fixture.chatSource, ['first-chat', 'second-chat']);
		assert.deepEqual(activated, ['/first.docx', '/second.docx', '/first.docx', '/second.docx']);
		assert.deepEqual(fixture.pageInputs, [first, second]);
		assert.deepEqual(fixture.errors, []);
	});

	test('a tab selected during an explicit Docs conversation open wins without rebinding chat', async () => {
		using fixture = new EntryFixture();
		const first = { resource: URI.file('/first.docx') };
		const second = { resource: URI.file('/second.docx') };
		const preparing = new DeferredPromise<void>();
		const ready = new DeferredPromise<void>();
		const selected = new DeferredPromise<void>();
		const activated: string[] = [];
		const entry: IAgentWindowEntry = {
			...chatEntry, id: 'docs', content: 'editor', editorTool: 'artifacts', sessionsVisibility: 'visible', chatSource: 'desktop-chat',
			onDidActivateEditor: input => {
				activated.push(input.resource.path);
				if (input === first && ready.isSettled) void selected.complete();
			},
		};
		await fixture.service.openEntry({ ...entry, editorInput: first, prepareSession: async () => 'first.selected' });
		const opening = fixture.service.openEntry({
			...entry, editorInput: second, prepareSession: async () => {
				await preparing.complete();
				await ready.p;
				return 'second.selected';
			},
		});
		await preparing.p;
		fixture.changeActiveDocument(first);
		await ready.complete();
		await opening;
		await selected.p;
		assert.deepEqual(activated, ['/first.docx', '/second.docx', '/first.docx']);
		assert.equal(fixture.activeInput, first);
		assert.equal(fixture.contextKeys.getValue('second.selected'), true);
		assert.deepEqual(fixture.errors, []);
	});


	test('different resources in one entry have distinct history destinations', async () => {
		using fixture = new EntryFixture();
		const entry: IAgentWindowEntry = { ...chatEntry, id: 'docs', content: 'editor', focus: 'editor' };
		await fixture.service.openEntry({ ...entry, editorInput: { resource: URI.parse('file:///first.md') } });
		await fixture.service.openEntry({ ...entry, editorInput: { resource: URI.parse('file:///second.md') } });
		assert.notEqual(fixture.visits[0]!.id, fixture.visits[1]!.id);
		await fixture.visits[0]!.open();
		assert.equal(fixture.activeInput?.resource.toString(), 'file:///first.md');
	});

	test('Artifacts borrows the ordinary Chat entry from Code and on restore', async () => {
		const chat: IAgentWindowEntry = { ...chatEntry, chatSource: 'desktop-chat' };
		const artifact: IAgentWindowEntry = {
			id: 'creator.slides', activityContext: 'sessions.activity.artifactsSelected', agentWindowMode: 'chat', content: 'editor',
			sessionsVisibility: 'visible', restoreCommand: 'sessions.restore.artifacts', focus: 'editor',
		};
		for (const source of ['navigation', 'restore'] as const) {
			using fixture = new EntryFixture();
			let resolves = 0;
			using command = CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, (_accessor, request) => {
				assert.equal(request, CHAT_WORKSPACE_ENTRY_REQUEST);
				resolves++;
				return chat;
			});
			if (source === 'navigation') await fixture.service.openEntry(documentEntry);
			await fixture.service.openEntry(artifact, undefined, source === 'restore' ? { source } : undefined);
			assert.equal(resolves, 1);
			assert.deepEqual(fixture.chatSource, source === 'restore' ? ['desktop-chat'] : [undefined, 'desktop-chat']);
			assert.deepEqual(fixture.conversationKinds, source === 'restore' ? [] : ['code']);
			assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'chat');
			assert.equal(fixture.contextKeys.getValue(artifact.activityContext), true);
			assert.equal(fixture.contextKeys.getValue(SessionsEditorPageHasConversationContext.key), true);
			assert.equal(fixture.contextKeys.getValue(chat.activityContext), true);
			assert.equal(fixture.opened.at(-1)?.id, chat.sidebarContainerId);
			assert.equal(fixture.focused, 'editor');
			assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), artifact.restoreCommand);
			await fixture.service.openEntry(chat);
			await fixture.service.openEntry(artifact);
			assert.equal(resolves, 1, 'Opening from Chat keeps its source');
			assert.equal(fixture.chatSource.at(-1), chat.chatSource);
			await fixture.service.openEntry({ ...artifact, id: 'artifacts.home', sessionsVisibility: undefined });
			assert.equal(fixture.contextKeys.getValue(SessionsEditorPageHasConversationContext.key), false);
			await fixture.service.openEntry(documentEntry);
			assert.equal(fixture.contextKeys.getValue(chat.activityContext), false);
		}
	});

	test('New follows the active entry and does not retain an override under a Custom View', async () => {
		using fixture = new EntryFixture();
		const entry = { ...chatEntry, newSessionCommand: 'test.entry.newChat' };
		await fixture.service.openEntry(entry);
		assert.equal(fixture.service.newSessionCommand, entry.newSessionCommand);
		using registration = fixture.customViews.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
		fixture.customViews.showCustomView('automations');
		assert.equal(fixture.service.newSessionCommand, undefined);
		fixture.customViews.hideCustomView();
		assert.equal(fixture.service.newSessionCommand, entry.newSessionCommand);
		await fixture.service.openEntry(documentEntry);
		assert.equal(fixture.service.newSessionCommand, undefined);
	});

	test('a shared entry selects its explicit conversation presentation while retaining Code mode', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(documentEntry);
		await fixture.service.openEntry({
			...chatEntry, id: 'collaboration', agentWindowMode: 'current', conversationKind: 'chat',
		});
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'code');
		assert.deepEqual(fixture.conversationKinds, ['code', 'chat']);
	});

	for (const saved of [undefined, 'sessions.open.code']) {
		test(`opens a fresh Desktop New when the saved entry is ${saved ?? 'absent'}`, async () => {
			using fixture = new EntryFixture();
			if (saved) { fixture.storage.store('sessions.layout.activeEntry', saved, StorageScope.WORKSPACE, StorageTarget.MACHINE); }
			const calls: (readonly unknown[])[] = [];
			const freshEntry: IAgentWindowEntry = { ...chatEntry, id: 'reply', content: 'editor', restoreCommand: 'sessions.open.new' };
			using entry = CommandsRegistry.register('sessions.open.new', (_accessor, source) => {
				calls.push([source]);
				assert.equal(source, 'startup');
				return fixture.service.openEntry(freshEntry, undefined, { source });
			});
			using code = CommandsRegistry.register('sessions.open.code', () => assert.fail('Ordinary launch restored Code'));
			await fixture.service.restore();
			assert.deepEqual(calls, [['startup']]);
			assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), freshEntry.restoreCommand);
		});
	}

	for (const kind of [StartupKind.ReloadedWindow, StartupKind.ReopenedWindow]) {
		test(`restores the saved Desktop entry on ${StartupKind[kind]}`, async () => {
			using fixture = new EntryFixture(undefined, kind);
			fixture.storage.store('sessions.layout.activeEntry', 'sessions.show.ashChat', StorageScope.WORKSPACE, StorageTarget.MACHINE);
			const calls: (readonly unknown[])[] = [];
			using entry = CommandsRegistry.register('sessions.show.ashChat', (_accessor, ...args) => { calls.push(args); });
			using fresh = CommandsRegistry.register('sessions.open.new', () => assert.fail('Restoration started a fresh chat'));
			await fixture.service.restore();
			assert.deepEqual(calls, [['restore']]);
		});
	}

	for (const command of ['sessions.show.library', 'sessions.show.removedFeature']) {
		test(`discards the unavailable saved entry ${command} and restores Chat`, async () => {
			using fixture = new EntryFixture();
			fixture.storage.store('sessions.layout.activeEntry', command, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			const calls: (readonly unknown[])[] = [];
			using chat = CommandsRegistry.register('sessions.open.chat', async (_accessor, ...args) => {
				calls.push(args);
				assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), undefined);
				await fixture.service.openEntry(chatEntry);
			});
			await fixture.service.restore();
			assert.deepEqual(calls, [['restore']]);
			assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), 'sessions.open.chat');
			assert.equal(fixture.contextKeys.getValue('sessions.activity.chatSelected'), true);
			assert.deepEqual(fixture.errors, []);
		});
	}

	for (const previous of ['sessions.open.trace', 'ash.chatDebug.resume']) {
		test(`restores ${previous} via the Agent Debug Logs home command without an alias`, async () => {
			using fixture = new EntryFixture();
			const command = 'workbench.action.chat.openAgentDebugPanel';
			fixture.storage.store('sessions.layout.activeEntry', previous, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			using entry = CommandsRegistry.register(command, (_accessor, source) => {
				assert.equal(source, 'restore');
				return fixture.service.openEntry({ ...chatEntry, id: 'trace', content: 'editor', restoreCommand: command }, undefined, { source });
			});
			await fixture.service.restore();
			assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), command);
			assert.equal(CommandsRegistry.hasCommand(previous), false);
		});
	}

	for (const covered of [false, true]) {
		test(covered ? 'a saved page command cannot replace the restored Custom View' : 'a former editor page restores Chat under its Custom View', async () => {
			using fixture = new EntryFixture();
			const command = 'test.sessions.legacyCatalog';
			fixture.storage.store('sessions.layout.activeEntry', command, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			using catalog = fixture.customViews.registerCustomView({ id: 'catalog', ctor: new SyncDescriptor(TestCustomView), activityContext: 'test.catalog' });
			using other = fixture.customViews.registerCustomView({ id: 'other', ctor: new SyncDescriptor(TestCustomView), activityContext: 'test.other' });
			if (covered) fixture.customViews.showCustomView('other', { source: 'restore' });
			using page = CommandsRegistry.register(command, (_accessor, source) => {
				assert.equal(source, 'restore');
				fixture.customViews.showCustomView('catalog', { source });
			});
			using chat = CommandsRegistry.register('sessions.open.chat', (_accessor, source) => {
				assert.equal(source, 'restore');
				return fixture.service.openEntry(chatEntry, undefined, { source });
			});
			await fixture.service.restore();
			const id = covered ? 'other' : 'catalog';
			assert.equal(fixture.customViews.activeCustomView.get()?.id, id);
			assert.equal(fixture.contextKeys.getValue('test.' + id), true);
			assert.equal(fixture.contextKeys.getValue(chatEntry.activityContext), false);
			assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), chatEntry.restoreCommand);
			fixture.customViews.hideCustomView();
			assert.equal(fixture.contextKeys.getValue('test.' + id), false);
			assert.equal(fixture.contextKeys.getValue(chatEntry.activityContext), true);
		});
	}

	test('restores an available saved entry without replacing it with Chat', async () => {
		using fixture = new EntryFixture();
		const command = 'test.sessions.restoreEntry';
		fixture.storage.store('sessions.layout.activeEntry', command, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const calls: (readonly unknown[])[] = [];
		const savedEntry: IAgentWindowEntry = { ...chatEntry, content: 'editor', restoreCommand: command };
		using entry = CommandsRegistry.register(command, (_accessor, source) => {
			calls.push([source]);
			assert.equal(source, 'restore');
			assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), command);
			return fixture.service.openEntry(savedEntry, undefined, { source });
		});
		await fixture.service.restore();
		assert.deepEqual(calls, [['restore']]);
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), command);
	});

	test('does not hide a failure from an available restore command', async () => {
		using fixture = new EntryFixture();
		const command = 'test.sessions.failingRestore';
		fixture.storage.store('sessions.layout.activeEntry', command, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const failure = new Error('Restore handler failed');
		using entry = CommandsRegistry.register(command, () => { throw failure; });
		await assert.rejects(fixture.service.restore(), error => error === failure);
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), command);
	});

	test('Output requests cannot reveal a Panel in Agent Window', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry({ id: 'chat', activityContext: 'sessions.activity.chatSelected', content: 'conversation', focus: 'conversation', restoreCommand: 'sessions.open.chat' });
		fixture.partChanges.length = 0;
		fixture.viewVisibility.fire({ id: WorkbenchViewContainerId.Output, location: ViewContainerLocation.Panel, visible: true });
		assert.equal(fixture.visible.get('panel'), false);
		assert.equal(fixture.service.isDocumentContent, false);
		assert.deepEqual(fixture.partChanges, []);
		fixture.visible.set('panel', false);
		fixture.outputReveal.fire();
		assert.equal(fixture.visible.get('panel'), false);
	});

	test('legacy Code panel visibility is discarded and entry switches keep the Panel unavailable', async () => {
		using fixture = new EntryFixture({ code: { details: true, panel: true, documents: true } });
		for (const entry of [documentEntry, chatEntry, documentEntry]) {
			await fixture.service.openEntry(entry);
			assert.equal(fixture.visible.get('panel'), false);
		}
		await fixture.storage.flush();
		const saved = JSON.parse(fixture.storage.get('sessions.layout.entryVisibility', StorageScope.PROFILE)!);
		assert.equal('panel' in saved.code, false);
	});

	test('saves entry details toggles immediately and ignores temporary layout changes', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry({
			...chatEntry, id: 'slides', content: 'editor', detailsContainerId: 'slidesProperties', showDetailsByDefault: false,
		});
		const saved = () => JSON.parse(fixture.storage.get('sessions.layout.entryVisibility', StorageScope.PROFILE)!).slides.details;
		assert.equal(saved(), false);
		fixture.visible.set('auxiliarybar', true);
		fixture.partVisibilityChanged.fire({ partId: 'auxiliarybar', visible: true });
		assert.equal(saved(), true);
		// A narrow window hides the pane while the requested visibility remains true.
		fixture.partVisibilityChanged.fire({ partId: 'auxiliarybar', visible: false });
		assert.equal(saved(), true);
		fixture.visible.set('auxiliarybar', false);
		fixture.partVisibilityChanged.fire({ partId: 'auxiliarybar', visible: false });
		assert.equal(saved(), false);
	});

	test('a saved details preference cannot reopen an empty side bar in Chat', async () => {
		using fixture = new EntryFixture({ ashChat: { details: true, documents: false } });
		await fixture.service.openEntry({
			...chatEntry, id: 'ashChat', content: 'editor', focus: 'editor',
		}, undefined, { source: 'restore' });

		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.visible.get('auxiliarybar'), false);
		assert.equal(fixture.partChanges.includes('show:auxiliarybar'), false);
		const saved = JSON.parse(fixture.storage.get('sessions.layout.entryVisibility', StorageScope.PROFILE)!);
		assert.equal(saved.ashChat.details, false);
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('opening an ordinary document from Cowork reveals its body after switching to Code', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(chatEntry);
		fixture.changeActiveDocument({ resource: URI.parse('ash-chat-transcript:/saved.md'), readOnly: true, initialText: 'Saved transcript' });
		fixture.revealActiveEditor.fire();
		await fixture.service.runOperation(async () => { });
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.service.isDocumentContent, true);
		assert.equal(fixture.visible.get('editor'), true);
	});

	test('reopening an already active document leaves the conversation entry even without an editor change', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(chatEntry);
		fixture.activeInput = { resource: URI.parse('ash-channel-notes:/restored') };
		fixture.revealActiveEditor.fire();
		await fixture.service.runOperation(async () => { });
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.service.isDocumentContent, true);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), documentEntry.restoreCommand);
	});

	test('passive changes in a retained Code group preserve the Chat entry', async () => {
		using fixture = new EntryFixture();
		const nativeChat = { ...chatEntry, id: 'ashChat', conversationKind: 'code' } as const;
		await fixture.service.openEntry(documentEntry);
		fixture.changeActiveDocument({ resource: URI.parse('untitled:/retained-code-file') });
		await fixture.service.openEntry(nativeChat);
		assert.equal(fixture.visible.get('editor'), false);

		const groupId = fixture.activeGroupId;
		fixture.editorChanged.fire({ kind: 'activeGroupChanged', groupId });
		fixture.changeActiveDocument({ resource: URI.parse('untitled:/another-retained-code-file') });
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.service.isDocumentContent, false);
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), nativeChat.restoreCommand);
	});

	test('disposal during conversation preparation stops queued entries and Part mutations', async () => {
		using fixture = new EntryFixture();
		const gate = new DeferredPromise<void>();
		fixture.conversationGate = gate.p;
		const pending = fixture.service.openEntry(chatEntry);
		await fixture.conversationStarted.p;
		const queued = fixture.service.openEntry(documentEntry);
		fixture.service.dispose();
		await gate.complete();
		await Promise.all([pending, queued]);
		assert.deepEqual({ groups: fixture.groupChanges, parts: fixture.partChanges, entries: fixture.opened, errors: fixture.errors }, { groups: [], parts: [], entries: [], errors: [] });
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), undefined);
	});

	test('disposal while opening navigation prevents later visibility, focus and persistence', async () => {
		using fixture = new EntryFixture();
		const gate = new DeferredPromise<void>();
		fixture.navigationGate = gate.p;
		const pending = fixture.service.openEntry(chatEntry);
		await fixture.navigationStarted.p;
		const beforeDispose = fixture.partChanges.length;
		fixture.service.dispose();
		await gate.complete();
		await pending;
		assert.equal(fixture.partChanges.length, beforeDispose);
		assert.equal(fixture.focused, undefined);
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), undefined);
	});

	test('shared Settings modal opening and closing preserves the current conversation entry', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(chatEntry);
		const before = fixture.partChanges.length;
		fixture.activeInput = { resource: URI.parse('ash-settings:/user') };
		fixture.modalVisible = true;
		fixture.activeEditorChanged.fire();
		fixture.editorChanged.fire({ kind: 'modalEditorChanged', visible: true });
		await fixture.service.runOperation(async () => { });
		fixture.modalVisible = false;
		fixture.activeEditorChanged.fire();
		fixture.editorChanged.fire({ kind: 'modalEditorChanged', visible: false });
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), chatEntry.restoreCommand);
		assert.equal(fixture.partChanges.length, before);
		fixture.revealActiveEditor.fire();
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), documentEntry.restoreCommand);
	});

	test('entering Code leaves tools closed until explicitly opened', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(documentEntry);
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.visible.get('auxiliarybar'), false);
		assert.equal(fixture.filesDetailsOpen, false);
		assert.equal(fixture.focused, 'conversation');
		assert.deepEqual(fixture.documentInputs, []);
		await fixture.service.openEntry(chatEntry);
		await fixture.service.openEntry(documentEntry);
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.filesDetailsOpen, false);
	});

	test('an explicit Canvas reveal shows a document group hidden by entry restoration', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(documentEntry);
		fixture.groupVisibility.set('documents', false);
		fixture.activeInput = { resource: URI.parse('session-canvas:/live') };
		fixture.documentInputs.push(fixture.activeInput);
		fixture.revealActiveEditor.fire();
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.groupVisibility.get('documents'), true);
		assert.equal(fixture.focused, 'editor');
	});

	test('Code restores explicitly opened Files inside the shared EditorPart', async () => {
		using fixture = new EntryFixture({ code: { details: true, documents: true } });
		fixture.storage.store('sessions.code.filesVisible', true, StorageScope.PROFILE, StorageTarget.MACHINE);
		await fixture.service.openEntry(documentEntry);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.filesDetailsOpen, true);
		assert.equal(fixture.focused, 'files');
	});

	for (const retained of [false, true]) {
		test(`Code keeps the closed side pane hidden with ${retained ? 'retained' : 'persisted'} Files`, async () => {
			using fixture = new EntryFixture({ code: { details: true, documents: false } });
			fixture.storage.store('sessions.code.filesVisible', true, StorageScope.PROFILE, StorageTarget.MACHINE);
			fixture.filesDetailsOpen = retained;
			const input = new SessionChangesEditorInput(URI.parse('ash-session-changes:/draft/retained'));
			fixture.documentInputs.push(input);
			await fixture.service.openEntry(documentEntry, undefined, { source: 'restore' });
			assert.equal(fixture.visible.get('editor'), false);
			assert.equal(fixture.filesDetailsOpen, retained);
			assert.equal(fixture.focused, 'conversation');
			assert.deepEqual(fixture.documentInputs, [input]);
		});
	}

	test('Code entry honors a side pane closed while the entry is restoring', async () => {
		using fixture = new EntryFixture({ code: { details: true, documents: true } });
		fixture.storage.store('sessions.code.filesVisible', true, StorageScope.PROFILE, StorageTarget.MACHINE);
		fixture.documentInputs.push({ resource: URI.file('/workspace/retained.ts') });
		const sidebar = new DeferredPromise<void>();
		fixture.navigationGate = sidebar.p;
		const opening = fixture.service.openEntry(documentEntry, undefined, { source: 'restore' });
		await fixture.navigationStarted.p;
		const initiallyVisible = fixture.visible.get('editor');
		fixture.visible.set('editor', false);
		await sidebar.complete();
		await opening;
		assert.equal(initiallyVisible, true);
		assert.equal(fixture.visible.get('editor'), false);
		assert.equal(fixture.filesDetailsOpen, false);
	});

	test('Code restores documents without opening Files when navigation was not selected', async () => {
		using fixture = new EntryFixture({ code: { details: false, documents: true } });
		fixture.storage.store('sessions.code.filesVisible', true, StorageScope.PROFILE, StorageTarget.MACHINE);
		const input = { resource: URI.file('/workspace/sample.ts') };
		fixture.documentInputs.push(input);
		await fixture.service.openEntry(documentEntry);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.filesDetailsOpen, false);
		assert.equal(fixture.focused, 'editor');
		assert.deepEqual(fixture.documentInputs, [input]);
	});

	test('Code retains restored tool inputs without an active session', async () => {
		using fixture = new EntryFixture({ code: { details: true, panel: false, documents: true } });
		fixture.storage.store('sessions.code.filesVisible', true, StorageScope.PROFILE, StorageTarget.MACHINE);
		const inputs = [new SessionChangesEditorInput(URI.parse('ash-session-changes:/draft/old'))];
		fixture.documentInputs.push(...inputs);
		await fixture.service.openEntry(documentEntry);
		assert.deepEqual(fixture.documentInputs, inputs);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.visible.get('auxiliarybar'), false);
		assert.equal(fixture.focused, 'files');
		await fixture.service.openEntry(chatEntry);
		await fixture.service.openEntry(documentEntry);
		assert.deepEqual(fixture.documentInputs, inputs);
		assert.equal(fixture.visible.get('editor'), true);
	});

	test('Code retains Changes and its neighboring document', async () => {
		using fixture = new EntryFixture({ code: { details: true, panel: false, documents: true } });
		const file = { resource: URI.file('/workspace/sample.ts'), label: 'sample.ts' };
		const changes = new SessionChangesEditorInput(URI.parse('ash-session-changes:/draft/old'));
		fixture.documentInputs.push(changes, file);
		await fixture.service.openEntry(documentEntry);
		assert.deepEqual(fixture.documentInputs, [changes, file]);
		assert.equal(fixture.visible.get('editor'), true);
		assert.equal(fixture.visible.get('auxiliarybar'), false);
	});

	test('background entry restoration preserves the Custom View, focus and activity selection', async () => {
		using fixture = new EntryFixture();
		using registration = fixture.customViews.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
		fixture.customViews.showCustomView('automations');
		await fixture.service.openEntry(documentEntry, undefined, { source: 'restore' });
		assert.equal(fixture.customViews.activeCustomView.get()?.id, 'automations');
		assert.equal(fixture.focused, undefined);
		assert.equal(fixture.contextKeys.getContext().getValue('sessions.activity.codeSelected'), false);
		fixture.activeInput = { resource: URI.file('/background.ts') };
		fixture.editorChanged.fire({ kind: 'activeGroupChanged', groupId: 1 });
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.customViews.activeCustomView.get()?.id, 'automations');
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), documentEntry.restoreCommand);
		await fixture.service.openEntry(chatEntry);
		assert.equal(fixture.customViews.activeCustomView.get(), undefined);
		assert.equal(fixture.focused, 'conversation');
		assert.equal(fixture.contextKeys.getContext().getValue('sessions.activity.chatSelected'), true);
	});

	test('Code child entries retain the Code workspace and a declared Custom View restores its underlying entry', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(chatEntry);
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'chat');
		await fixture.service.openEntry({ ...chatEntry, id: 'collaboration', agentWindowMode: 'code', activityContext: 'sessions.activity.collaborationSelected' });
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'code');
		using command = CommandsRegistry.register('sessions.open.code', async () => fixture.service.openEntry(documentEntry, undefined, { source: 'restore' }));
		using registration = fixture.customViews.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView), entryCommand: 'sessions.open.code' });
		fixture.customViews.showCustomView('automations');
		await fixture.service.restore();
		assert.equal(fixture.customViews.activeCustomView.get()?.id, 'automations');
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'code');
		assert.equal(fixture.contextKeys.getValue('sessions.activity.codeSelected'), false);
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), 'sessions.open.code');
		await fixture.service.openEntry(chatEntry);
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'chat');
		assert.equal(fixture.customViews.activeCustomView.get(), undefined);
	});

	test('a Custom View opened while navigation awaits keeps its focus after navigation completes', async () => {
		using fixture = new EntryFixture();
		using registration = fixture.customViews.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
		const gate = new DeferredPromise<void>();
		fixture.navigationGate = gate.p;
		const restoring = fixture.service.openEntry(chatEntry, undefined, { source: 'restore' });
		await fixture.navigationStarted.p;
		fixture.customViews.showCustomView('automations');
		await gate.complete();
		await restoring;
		assert.equal(fixture.customViews.activeCustomView.get()?.id, 'automations');
		assert.equal(fixture.focused, undefined);
	});

	test('a remembered hidden sidebar does not take focus during entry restoration', async () => {
		using fixture = new EntryFixture({ teams: { sidebar: true, details: false, panel: false, documents: false } });
		fixture.visible.set('sidebar', false);
		await fixture.service.openEntry({ ...chatEntry, id: 'teams', focus: 'sidebar' });
		assert.deepEqual(fixture.opened, [{ id: chatEntry.sidebarContainerId, focus: false }]);
		assert.equal(fixture.visible.get('sidebar'), false);
		assert.equal(fixture.focused, 'conversation');
	});

	test('pointer navigation keeps the Activity Bar focused while an editor opens', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(projectsEntry, undefined, { preserveFocus: true });
		assert.equal(fixture.activeInput, projectsEntry.editorInput);
		assert.equal(fixture.contextKeys.getValue(projectsEntry.activityContext), true);
		assert.deepEqual(fixture.editorFocuses, []);

		await fixture.service.openEntry(projectsEntry);
		assert.equal(fixture.focused, 'editor');
	});

	test('pointer navigation only focuses the conversation for a draft, not an editor with a composer', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry({ ...projectsEntry, conversationKind: 'chat', sessionsVisibility: 'visible', focus: 'conversation' }, undefined, { preserveFocus: true });
		assert.equal(fixture.focused, undefined);
		await fixture.service.openEntry(chatEntry);
		assert.equal(fixture.focused, 'conversation');
	});

	test('initializes the active product editor before focusing it with its sidebar attached', async () => {
		using fixture = new EntryFixture();
		const sidebarReady = new DeferredPromise<void>();
		fixture.navigationGate = sidebarReady.p;
		const opening = fixture.service.openEntry(projectsEntry, () => {
			assert.equal(fixture.activeGroupId, 'pages');
			assert.equal(fixture.activeInput, projectsEntry.editorInput);
			return projectsEntry;
		});
		await Promise.race([opening, fixture.navigationStarted.p]);
		try {
			assert.deepEqual(fixture.editorFocuses, []);
		} finally {
			await sidebarReady.complete();
			await opening;
		}
		assert.deepEqual(fixture.editorFocuses, [{ group: 'pages', visible: true, sidebar: projectsEntry.sidebarContainerId }]);
	});

	test('a product page without a navigation container keeps global navigation and its own selected entry', async () => {
		using fixture = new EntryFixture({ website: { sidebar: false, details: false, panel: false, documents: false } });
		await fixture.service.openEntry({ ...chatEntry, id: 'website', activityContext: 'sessions.activity.websiteSelected', restoreCommand: 'sessions.show.website', content: 'editor', sidebarContainerId: undefined, showEditorTabs: false, focus: 'editor' });
		assert.equal(fixture.visible.get('sidebar'), true);
		assert.equal(fixture.pageTitleVisible, false);
		assert.deepEqual(fixture.opened, [{ id: SESSIONS_NAVIGATION_CONTAINER_ID, focus: false }]);
		assert.equal(fixture.focused, 'editor');
		assert.equal(fixture.contextKeys.getValue('sessions.activity.websiteSelected'), true);
		assert.equal(fixture.contextKeys.getValue(chatEntry.activityContext), undefined);
		assert.equal(fixture.storage.get('sessions.layout.activeEntry', StorageScope.WORKSPACE), 'sessions.show.website');
		await fixture.service.openEntry(chatEntry);
		assert.equal(fixture.visible.get('sidebar'), true);
		assert.equal(fixture.pageTitleVisible, true);
		assert.deepEqual(fixture.opened, [{ id: SESSIONS_NAVIGATION_CONTAINER_ID, focus: false }, { id: chatEntry.sidebarContainerId, focus: false }]);
	});

	test('sidebar visibility follows the window across pages and is removed from legacy entry preferences', async () => {
		using fixture = new EntryFixture({
			chat: { sidebar: false, details: false, panel: false, documents: false },
			website: { sidebar: true, details: false, panel: false, documents: false },
		});
		const page = { ...chatEntry, id: 'website', content: 'editor', sidebarContainerId: undefined, focus: 'editor' } as const;
		await fixture.service.openEntry(chatEntry);
		assert.equal(fixture.visible.get('sidebar'), true, 'A legacy per-entry value cannot collapse global navigation');
		fixture.visible.set('sidebar', false);
		await fixture.service.openEntry(page);
		assert.equal(fixture.visible.get('sidebar'), false);
		await fixture.service.openEntry(chatEntry);
		assert.equal(fixture.visible.get('sidebar'), false);
		fixture.visible.set('sidebar', true);
		await fixture.service.openEntry(page);
		assert.equal(fixture.visible.get('sidebar'), true);
		assert.deepEqual(JSON.parse(fixture.storage.get('sessions.layout.entryVisibility', StorageScope.PROFILE)!), {
			chat: { details: false, documents: false },
			website: { details: false, documents: false },
		});
	});

	test('product pages retain the current workspace conversation sidebar', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(chatEntry);
		for (const id of ['website', 'other-page']) {
			await fixture.service.openEntry({ id, content: 'editor', activityContext: `sessions.activity.${id}Selected`, restoreCommand: `sessions.show.${id}`, focus: 'editor' });
			assert.equal(fixture.opened.at(-1)?.id, chatEntry.sidebarContainerId);
		}
		assert.deepEqual(fixture.opened, [{ id: chatEntry.sidebarContainerId, focus: false }]);
	});

	test('Code conversation sources retain the workspace navigation and yield to a native session open', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(documentEntry);
		const source = { ...documentEntry, id: 'group', chatSource: 'group', activityContext: 'group.selected' };
		await fixture.service.openEntry(source);
		assert.equal(fixture.opened.at(-1)?.id, documentEntry.sidebarContainerId);
		assert.equal(fixture.chatSource.at(-1), 'group');
		assert.equal(fixture.contextKeys.getValue('group.selected'), true);
		await fixture.service.openEntry(documentEntry, undefined, { focus: 'conversation' });
		assert.equal(fixture.chatSource.at(-1), undefined);
		assert.equal(fixture.contextKeys.getValue('group.selected'), false);
	});

	test('Artifacts keeps the Chat sidebar', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(chatEntry);
		await fixture.service.openEntry({
			id: 'artifacts.home', agentWindowMode: 'chat', content: 'editor',
			activityContext: 'sessions.activity.artifactsSelected', restoreCommand: 'sessions.show.artifacts', focus: 'editor',
		});
		assert.equal(fixture.opened.at(-1)?.id, chatEntry.sidebarContainerId);
		assert.equal(fixture.contextKeys.getValue('sessions.activity.artifactsSelected'), true);
		await fixture.service.openEntry({ id: 'website', content: 'editor', activityContext: 'website', restoreCommand: 'sessions.show.website', focus: 'editor' });
		assert.equal(fixture.opened.at(-1)?.id, chatEntry.sidebarContainerId);
	});

	test('a Custom View sidebar gives way to the underlying entry when dismissed', async () => {
		using fixture = new EntryFixture();
		const sidebarId = 'scheduled.navigation';
		using view = fixture.customViews.registerCustomView({ id: 'scheduled', ctor: new SyncDescriptor(TestCustomView), sidebarContainerId: sidebarId });
		await fixture.service.openEntry(chatEntry);
		fixture.customViews.showCustomView('scheduled');
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.opened.at(-1)?.id, sidebarId);
		fixture.visible.set('sidebar', false);
		fixture.customViews.hideCustomView();
		await fixture.service.runOperation(async () => { });
		assert.equal(fixture.opened.at(-1)?.id, chatEntry.sidebarContainerId);
		assert.equal(fixture.visible.get('sidebar'), false);
		fixture.customViews.showCustomView('scheduled');
		await fixture.service.openEntry(projectsEntry);
		assert.equal(fixture.opened.at(-1)?.id, projectsEntry.sidebarContainerId);
		assert.equal(fixture.customViews.activeCustomView.get(), undefined);
	});

	test('an editor sidebar override retains the workspace mode and gives way to workspace navigation', async () => {
		const entry: IAgentWindowEntry = {
			id: 'customize', agentWindowMode: 'current', content: 'editor',
			sidebarContainerId: 'customize.navigation',
			activityContext: 'sessions.activity.customizeSelected', restoreCommand: 'sessions.open.customize', focus: 'editor',
		};
		using fixture = new EntryFixture();
		await fixture.service.openEntry(documentEntry);
		await fixture.service.openEntry(entry);
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'code');
		assert.deepEqual(fixture.opened, [{ id: documentEntry.sidebarContainerId, focus: false }, { id: entry.sidebarContainerId, focus: false }]);
		assert.equal(fixture.contextKeys.getValue(entry.activityContext), true);

		const savedMode = fixture.storage.get('sessions.layout.windowMode', StorageScope.WORKSPACE);
		await fixture.service.openEntry(chatEntry);
		assert.equal(fixture.opened.at(-1)?.id, chatEntry.sidebarContainerId);
		await fixture.service.openEntry(entry);
		assert.equal(fixture.contextKeys.getValue('sessions.agentWindowMode'), 'chat');
		assert.equal(fixture.opened.at(-1)?.id, entry.sidebarContainerId);
		await fixture.service.openEntry({
			id: 'website', content: 'editor', activityContext: 'website', restoreCommand: 'sessions.show.website', focus: 'editor',
		});
		assert.equal(fixture.opened.at(-1)?.id, chatEntry.sidebarContainerId);
		fixture.dispose();

		using restored = new EntryFixture();
		restored.storage.store('sessions.layout.windowMode', savedMode, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		await restored.service.openEntry(entry, undefined, { source: 'restore' });
		assert.equal(restored.contextKeys.getValue('sessions.agentWindowMode'), 'code');
		assert.deepEqual(restored.opened, [{ id: entry.sidebarContainerId, focus: false }]);
	});

	for (const fromCode of [false, true]) {
		test(`product pages use the registered sidebar default ${fromCode ? 'when leaving Code' : 'on cold restoration'}`, async () => {
			using fixture = new EntryFixture();
			fixture.defaultSidebarId = 'test.conversations';
			if (fromCode) { await fixture.service.openEntry(documentEntry); }
			await fixture.service.openEntry({ id: 'projects', content: 'editor', activityContext: 'sessions.activity.projectsSelected', restoreCommand: 'sessions.show.projects', focus: 'editor' }, undefined, { source: 'restore' });
			assert.equal(fixture.opened.at(-1)?.id, 'test.conversations');
		});
	}

	test('shutdown joins entry navigation then stops periodic storage callbacks', async () => {
		using fixture = new EntryFixture();
		await fixture.service.openEntry(chatEntry);
		await fixture.lifecycle.shutdown('reload');
		const saved = fixture.storage.get('sessions.layout.entryVisibility', StorageScope.PROFILE);
		fixture.visible.set('sidebar', false);
		await fixture.storage.flush();
		assert.equal(fixture.service.isDisposed, true);
		assert.equal(fixture.storage.get('sessions.layout.entryVisibility', StorageScope.PROFILE), saved);
	});
});

const chatEntry: IAgentWindowEntry = { id: 'chat', content: 'conversation', activityContext: 'sessions.activity.chatSelected', sidebarContainerId: 'navigation', restoreCommand: 'sessions.open.chat', focus: 'conversation' };
const projectsEntry = {
	id: 'projects', agentWindowMode: 'chat', content: 'editor', sidebarContainerId: 'projects-sidebar',
	activityContext: 'sessions.activity.projectsSelected', restoreCommand: 'sessions.show.projects', focus: 'editor',
	showEditorTabs: false, editorInput: { resource: URI.parse('ash-projects:/page') },
} satisfies IAgentWindowEntry;
class TestLifecycle extends AbstractLifecycleService { }
class TestCustomView extends AbstractCustomView {
	readonly title = constObservable('Automations');
	render(): void { }
	layout(): void { }
}

class EntryFixture extends Disposable {
	private readonly configuration = this._register(new InMemoryConfigurationService());
	public readonly conversationKinds: Parameters<ISessionsConversationService['setConversationKind']>[0][] = [];
	public readonly chatSource: Parameters<ISessionsService['setChatSource']>[0][] = [];
	private readonly dom = new JSDOM('', { url: 'https://entry-layout.test' });
	public readonly container = this.dom.window.document.body;
	private readonly services = this._register(new InstantiationService());
	public readonly commands = this._register(new CommandService(this.services));
	public readonly storage = this._register(new BrowserStorageService({ ownerWindow: browserEnvironment.window as unknown as Window, workspaceId: 'sessions', backend: this.dom.window.localStorage, flushInterval: 0 }));
	public readonly lifecycle: TestLifecycle;
	public readonly contextKeys = this._register(new ContextKeyService());
	public readonly customViews = this._register(new CustomViewService(undefined, new NullLoggerService(), this.storage));
	private readonly workspace = this._register(new TestWorkspaceService({ id: 'sessions', folders: [] }));
	public readonly editorChanged = this._register(new Emitter<IEditorPartChangeEvent>());
	public readonly visibleEditorsChanged = this._register(new Emitter<void>());
	public readonly activeEditorChanged = this._register(new Emitter<void>());
	public readonly partVisibilityChanged = this._register(new Emitter<{ partId: string; visible: boolean; }>());
	public readonly revealActiveEditor = this._register(new Emitter<void>());
	public readonly visible = new Map<string, boolean>([['sessions', true], ['editor', false], ['auxiliarybar', false], ['sidebar', true], ['panel', false]]);
	public readonly partChanges: string[] = [];
	public readonly groupChanges: string[] = [];
	public readonly documentInputs: IResourceEditorInput[] = [];
	public readonly pageInputs: IResourceEditorInput[] = [];
	public pageTitleVisible = true;
	public filesDetailsOpen = false;
	public readonly opened: { id: string; focus: boolean | undefined; }[] = [];
	private sidebarId: string | undefined;
	public defaultSidebarId = SESSIONS_NAVIGATION_CONTAINER_ID;
	public readonly errors: string[] = [];
	public focused: string | undefined;
	public readonly editorFocuses: { group: string; visible: boolean | undefined; sidebar: string | undefined; }[] = [];
	public conversationGate: Promise<void> | undefined;
	public readonly visits: { id: string; open: () => Promise<void>; }[] = [];
	public navigationGate: Promise<void> | undefined;
	public readonly conversationStarted = new DeferredPromise<void>();
	public readonly navigationStarted = new DeferredPromise<void>();
	public activeInput: IResourceEditorInput | undefined;
	public readonly groupVisibility = new Map<string, boolean>();
	public modalVisible = false;
	public readonly service: AgentWindowService;
	public readonly outputReveal = this._register(new Emitter<void>());
	public readonly viewVisibility = this._register(new Emitter<{ id: string; location: ViewContainerLocation; visible: boolean; }>());
	public async openEditor(input: IResourceEditorInput, target: import('../../../../../workbench/services/editor/common/editorService.js').EditorOpenTarget): Promise<void> {
		await this.services.get(IEditorService).openEditor(input, { pinned: true }, target);
	}
	public get activeGroupId() { return this.services.get(IEditorPart).activeGroup.id; }
	public async closeRetainedEditor(input: IResourceEditorInput): Promise<void> {
		const group = this.services.get(IEditorPart).activeGroup;
		assert.equal(await group.closeEditor(input), true);
		this.editorChanged.fire({
			kind: 'groupChanged', groupId: group.id, event: {
				kind: 'editorClosed', reason: 'close',
				groupId: group.id, instanceId: 'fixture-editor', paneId: 'fixture-pane', editor: input, index: 0,
				isActive: true, isPreview: false, isSticky: false, isDirty: false, canRevert: false, hasExternalChange: false,
			},
		});
	}
	public changeActiveDocument(input: IResourceEditorInput): void {
		this.activeInput = input;
		this.editorChanged.fire({ kind: 'groupChanged', groupId: this.activeGroupId, event: { kind: 'activeEditorChanged', editor: undefined } });
	}

	constructor(savedVisibility?: unknown, startupKind?: StartupKind, sessions?: Partial<ISessionsService>, management?: Partial<ISessionsManagementService>) {
		super();
		this.lifecycle = this._register(new TestLifecycle(startupKind, new NullLoggerService(), this.storage));
		this._register(toDisposable(() => this.dom.window.close()));
		this._register(setARIAContainer(this.container));
		if (savedVisibility) { this.storage.store('sessions.layout.entryVisibility', JSON.stringify(savedVisibility), StorageScope.PROFILE, StorageTarget.MACHINE); }
		const fixture = this;
		const documentGroup = {
			id: 'documents', inputs: this.documentInputs, domNode: this.container,
			closeEditor: async (input: IResourceEditorInput) => {
				this.documentInputs.splice(this.documentInputs.indexOf(input), 1);
				return true;
			},
		};
		const pageGroup = {
			id: 'pages', inputs: this.pageInputs, setTitleVisible: (visible: boolean) => { this.pageTitleVisible = visible; },
			async closeEditor(input: IResourceEditorInput) {
				const index = this.inputs.indexOf(input);
				if (index < 0) return false;
				this.inputs.splice(index, 1);
				return true;
			},
		};
		const groups = [documentGroup, pageGroup];
		let activeGroup: typeof groups[number] = documentGroup;
		const activeInputs = new Map<string, IResourceEditorInput>();
		const focusEditor = () => {
			this.focused = 'editor';
			this.editorFocuses.push({ group: activeGroup.id, visible: this.visible.get('editor'), sidebar: this.sidebarId });
		};
		const actions = getSingletonServiceDescriptors().find(([id]) => id === IActionViewItemService)![1];
		this.services.registerSingleton(IActionViewItemService, () => this.services.createInstance(actions));
		this.services.registerInstance(IStorageService, this.storage);
		this.services.registerInstance(IConfigurationService, this.configuration);
		this.services.registerInstance(ICustomViewService, this.customViews);
		this.services.registerInstance(ILifecycleService, this.lifecycle);
		this.services.registerInstance(IContextKeyService, this.contextKeys);
		this.services.registerInstance(IWorkspaceContextService, this.workspace);
		let nextGroup = 0;
		const tools = new Map<string, string>();
		const openGroup = (tool: string) => {
			const existing = groups.find(group => tools.has(group.id));
			if (existing) return existing;
			const inputs: IResourceEditorInput[] = [];
			const group = {
				...documentGroup, id: 'group-' + nextGroup++, inputs, closeEditor: async (input: IResourceEditorInput) => {
					inputs.splice(inputs.indexOf(input), 1);
					return true;
				}
			};
			groups.push(group);
			tools.set(group.id, tool);
			return group;
		};
		this._register(this.editorChanged.event(event => { if (event.kind === 'groupRemoved') tools.delete(String(event.groupId)); }));
		type SavedTool = { tool: string; inputs: IResourceEditorInput[]; };
		this.services.registerInstance(IEditorPart, {
			bindWindowEditorReturn: () => Disposable.None,
			get documentInputs() { return groups.filter(group => group !== pageGroup).flatMap(group => group.inputs); },
			get documentGroups() {
				return fixture.services.get(ISessionEditorWorkingSetService).activeWorkingSetId?.startsWith('chat:')
					? groups.filter(group => tools.has(group.id)) : [documentGroup];
			},
			get activeDocumentGroup() { return openGroup('chat'); },
			createState: (id: string) => ({ id, groups: [], activeGroupIndex: 0, tabs: groups.filter(group => tools.has(group.id)).map(group => ({ tool: tools.get(group.id), inputs: [...group.inputs] })) }),
			applyState: async (saved: 'empty' | { id: string; tabs?: SavedTool[]; }) => {
				groups.splice(2);
				tools.clear();
				activeGroup = documentGroup;
				if (saved === 'empty' || saved.id.startsWith('chat:')) fixture.groupVisibility.set(documentGroup.id, false);
				if (saved !== 'empty') for (const tab of saved.tabs ?? []) {
					const group = openGroup(tab.tool);
					group.inputs.push(...tab.inputs);
					fixture.groupVisibility.set(group.id, true);
					activeGroup = group;
				}
			},
			get hasDocumentEditors() { return documentGroup.inputs.length > 0; },
			setDocumentGroupsVisible: (visible: boolean) => { if (!visible) fixture.groupVisibility.set(documentGroup.id, false); },
			activateDocumentGroup: () => { if (activeGroup.id === pageGroup.id) activeGroup = documentGroup; },
			showDocumentEditors: () => {
				fixture.groupVisibility.set(documentGroup.id, true);
				return documentGroup.inputs.length > 0;
			},
			focusDocuments: () => { fixture.focused = fixture.filesDetailsOpen ? 'files' : 'editor'; },

			setGroupScope: () => Disposable.None,
			restoreLayout() { },
			restoreWorkingSetLayout() { },
			get filesDetailsOpen() { return fixture.filesDetailsOpen; },
			get filesDetailsVisible() { return fixture.filesDetailsOpen && fixture.visible.get('editor') === true; },
			get fileEditorsVisible() { return true; },
			mainPart: {
				activeGroup: pageGroup,
				retainPage: () => { },
				setArtifactTabs: () => { },
				isPage: (input: IResourceEditorInput) => pageGroup.inputs.includes(input),
				isDocument: (input: IResourceEditorInput) => !pageGroup.inputs.includes(input),
				get hasContent() { return groups.some(group => group.id !== pageGroup.id && (fixture.groupVisibility.get(group.id) ?? true) && group.inputs.length > 0); },
				isEditorVisible: false, onDidChangeDetailsVisibility: Event.None, setEditorVisible() { }, hideDetails() { fixture.filesDetailsOpen = false; }, toggleDetails() { fixture.filesDetailsOpen = !fixture.filesDetailsOpen; }, showDetails() { fixture.filesDetailsOpen = true; }, auxiliaryBar: { focus() { fixture.focused = 'files'; } }, fileGroups: [documentGroup],
				createState: (id: string) => ({ id, groups: [], activeGroupIndex: 0 }),
			},
			showEmptyGroup: (id = documentGroup.id) => {
				activeGroup = groups.filter((group): group is typeof documentGroup => 'closeEditor' in group).find(group => group.id === id)!;
				fixture.groupVisibility.set(id, true);
			},
			openFiles: async () => { fixture.filesDetailsOpen = true; fixture.focused = 'files'; },
			isGroupVisible: (id: string) => this.groupVisibility.get(id) ?? true,
			groups, mainWindowGroups: groups, get activeGroup() { return activeGroup; },
			onDidChangeEditors: this.editorChanged.event,
			onDidRevealActiveEditor: this.revealActiveEditor.event,
			get isModalEditorVisible() { return fixture.modalVisible; },
			setGroupVisible: (id: string, visible: boolean) => {
				this.groupVisibility.set(id, visible);
				this.groupChanges.push(id + ':' + visible);
			},
			activateGroup: (id: string) => {
				activeGroup = groups.find(group => group.id === id)!;
				this.activeInput = activeInputs.get(id);
				this.groupChanges.push('activate:' + id);
			},
			focus: () => { this.focused = 'editor'; },
		} as unknown as IEditorPart);
		this.services.registerInstance(IEditorService, {
			openEditor: async (input: IResourceEditorInput, options: EditorOpenOptions, target: { groupId: string; }) => {
				const group = groups.find(group => group.id === target.groupId)!;
				if (!group.inputs.includes(input)) group.inputs.push(input);
				activeInputs.set(group.id, input);
				if (!options.preserveFocus) activeGroup = group;
				if (activeGroup === group) fixture.activeInput = input;
				fixture.revealActiveEditor.fire();
				if (!options.preserveFocus) focusEditor();
			},
			onDidActiveEditorChange: this.activeEditorChanged.event, onDidVisibleEditorsChange: this.visibleEditorsChanged.event,
			get activeEditor() { return fixture.activeInput; }, visibleEditors: [],
			focusActiveEditor: focusEditor,
		} as unknown as IEditorService);
		this.services.registerInstance(ISessionsService, { chatSelection: constObservable(undefined), setChatSource: (content: string | undefined) => { this.chatSource.push(content); }, onDidChange: Event.None, recordEntryNavigation: (id: string, open: () => Promise<void>) => { this.visits.push({ id, open }); }, ...testSessionPanes({ code: () => (undefined), grid: () => ({ activeSelection: undefined, visibleSelections: [] }) }), ...sessions } as unknown as ISessionsService);
		this.services.registerInstance(ISessionsManagementService, {
			onDidChange: Event.None, onDidChangeSessions: Event.None, onDidReplaceSession: Event.None,
			getSessionReplacement: () => undefined, getReplacedDraft: () => undefined, getSession: () => undefined,
			state: 'loading', ...management,
		} as unknown as ISessionsManagementService);
		this.services.registerInstance(ISessionChangesService, {} as ISessionChangesService);
		this.services.registerInstance(INotificationService, { error: (message: string) => { this.errors.push(message); } } as unknown as INotificationService);
		this.services.registerInstance(ILogService, new NullLoggerService());
		this.services.registerInstance(ICommandService, this.commands);
		this.services.registerInstance(ISessionsConversationService, {
			_serviceBrand: undefined,
			hasDesktopChatSource: constObservable(false),
			isDraftMounted: () => false,
			focus: () => { this.focused = 'conversation'; },
			openInNewWindow: async () => { throw new Error('Unexpected popup'); },
			focusDraftPicker: () => { throw new Error('Unexpected picker'); },
			setConversationKind: async kind => {
				this.conversationKinds.push(kind);
				if (!this.conversationStarted.isSettled) { await this.conversationStarted.complete(); }
				await this.conversationGate;
			}
		});
		this.services.registerInstance(IOutputService, { onDidRequestShowChannel: this.outputReveal.event } as unknown as IOutputService);
		this.services.registerInstance(IViewsService, {
			onDidChangeViewContainerVisibility: this.viewVisibility.event,
			isViewContainerActive: (id: string) => this.sidebarId === id,
			getVisibleViewContainer: () => this.sidebarId ? { id: this.sidebarId, title: 'Conversations', location: ViewContainerLocation.Sidebar } : null,
			openViewContainer: async (id: string, focus?: boolean) => {
				this.opened.push({ id, focus });
				this.sidebarId = id;
				if (!this.navigationStarted.isSettled) { await this.navigationStarted.complete(); }
				await this.navigationGate;
				return null;
			}
		} as unknown as IViewsService);
		this.services.registerInstance(IViewDescriptorService, {
			getDefaultViewContainer: () => ({ id: this.defaultSidebarId, title: 'Conversations', location: ViewContainerLocation.Sidebar }),
		} as unknown as IViewDescriptorService);
		this.services.registerInstance(IPaneCompositePartService, {
			onDidPaneCompositeOpen: Event.None, openPaneComposite: async () => null, getActivePaneComposite: () => ({ focus: () => { this.focused = 'details'; } }),
		} as unknown as IPaneCompositePartService);
		this.services.registerInstance(ILayoutService, {
			mainContainer: this.container,
			isEditorPartAutoVisibilitySuppressed: () => false,
			onDidChangePartVisibility: this.partVisibilityChanged.event, onDidLayoutMainContainer: Event.None,
			isPartVisible: (id: string) => this.visible.get(id) ?? false,
			toggleSidePane: () => {
				const visible = !this.visible.get('editor');
				this.visible.set('editor', visible);
				if (!visible) this.visible.set('sessions', true);
				this.focused = visible ? 'editor' : 'conversation';
				return visible;
			},
			isPartRequested: (id: string) => this.visible.get(id) ?? false,
			isPartAvailable: (id: string) => this.visible.get(id) ?? false,
			showPart: (id: string) => {
				this.visible.set(id, true);
				this.partChanges.push('show:' + id);
				this.partVisibilityChanged.fire({ partId: id, visible: true });
			},
			hidePart: (id: string) => {
				if (id === 'editor') this.visible.set('sessions', true);
				this.visible.set(id, false);
				this.partChanges.push('hide:' + id);
				this.partVisibilityChanged.fire({ partId: id, visible: false });
			},
			setPrimaryPart: (id: string) => this.partChanges.push('primary:' + id),
			setAuxiliaryBarDocked: () => { },
			setPartAvailable: (id: string, available: boolean) => { this.visible.set(id, available); this.partChanges.push('available:' + id); },
			updateParts: (update: () => void) => update(), focus: () => { this.focused = 'conversation'; },
		} as unknown as ILayoutService);
		this.services.registerInstance(ISessionEditorWorkingSetService, this._register(this.services.createInstance(DesktopLayoutController)));
		this.service = this._register(this.services.createInstance(AgentWindowService, undefined));
		this.services.registerInstance(IAgentWindowService, this.service);
		this._register(BaseLayoutController.registerSidePaneToggleAction());
	}
}
