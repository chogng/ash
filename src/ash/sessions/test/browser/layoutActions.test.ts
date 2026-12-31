import { GroupDirection } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { testSessionPanes } from './testSessionPanes.js';
import { registerSessionSelectionActions } from '../../../workbench/contrib/sessions/browser/sessionsActions.js';
import { registerSideChatAction } from '../../contrib/chat/browser/sideChatActions.js';
import { BaseLayoutController } from '../../contrib/layout/browser/baseSessionLayoutController.js';
import { START_ARTIFACT_CHAT_COMMAND_ID } from '../../common/sessionCommands.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { Direction } from '../../../base/browser/ui/grid/grid.js';
import { constObservable, observableValue } from '../../../base/common/observable.js';
import { EditorParts } from '../../browser/parts/editorParts.js';
import { createDesktopEditorTestServices } from './desktopEditorTestServices.js';
import { createTestEditorServices, createTestComponentServices, registerTestComponentServices } from '../../../workbench/test/common/testEditorServices.js';
import { ChatContextKeys } from '../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { TerminalLocation } from '../../../platform/terminal/common/terminal.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import '../../../editor/test/browser/testEditorDom.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { sessionsPartIds, type SessionsPartId } from '../../browser/layoutPolicy.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { Dimension } from '../../../base/browser/dom.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { installEditorTestDom } from '../../../editor/test/browser/editorTestGlobals.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { MenuId } from '../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../platform/chat/common/chatSettings.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import type { INativeHostApi } from '../../../platform/native/common/nativeHost.js';
import { INativeHostService } from '../../../workbench/common/services.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { Part } from '../../../workbench/browser/part.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import '../../browser/layoutActions.js';
import { bindSessionsLayoutContextKeys, IAgentWorkbenchLayoutService } from '../../browser/workbench.js';
import { IEditorPartsService } from '../../../workbench/browser/parts/editor/editorParts.js';
import { registerSessionsTerminalContribution } from '../../contrib/terminal/browser/sessionsTerminalContribution.js';
import { DesktopWorkbenchLayout } from '../../browser/desktopWorkbench.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { IAgentWindowService } from '../../../workbench/services/sessions/common/agentWindowService.js';
import { CanGoBackContext, CanGoForwardContext, IsNewChatSessionContext } from '../../../workbench/contrib/sessions/common/contextkeys.js';
import { SessionsEditorPageCanStartChatContext, SessionsEditorPageHasConversationContext, SessionsPartHiddenContext, AgentWindowModeContext, CodeConversationPageContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { AppServerAvailableContext, EditorAreaVisibleContext, EditorPartModalVisibleContext, IsSessionsWindowContext, PanelMaximizedContext, PanelPositionContext, SessionsCodeEditorContext } from '../../../workbench/common/contextkeys.js';
import { Position } from '../../../workbench/services/layout/browser/layoutService.js';
import type { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import { EditorPaneRegistry } from '../../../workbench/browser/editor.js';
import { EditorPane } from '../../../workbench/browser/parts/editor/editorPane.js';
import { ITerminalService, ITerminalEditorService, type ITerminalInstance, type ICreateTerminalOptions, type TerminalEditorLocation } from '../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalEditorInput } from '../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { ILifecycleService } from '../../../workbench/services/lifecycle/common/lifecycle.js';

test('The title bar and command start Chat only for an eligible standalone editor', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	using context = new ContextKeyService();
	services.registerInstance(IContextKeyService, context);
	const reveals: boolean[] = [];
	services.registerInstance(IAgentWindowService, {
		async setConversationVisible(visible: boolean) { reveals.push(visible); },
	} as IAgentWindowService);
	using menu = new MenuService(commands, context).createMenu(Menus.TitleBarSidePane);
	const chat = () => menu.getActions().flatMap(([, actions]) => actions).find(action => action.id === START_ARTIFACT_CHAT_COMMAND_ID);
	const mode = AgentWindowModeContext.bindTo(context);
	mode.set('chat');
	SessionsEditorPageCanStartChatContext.bindTo(context).set(true);
	SessionsPartHiddenContext.bindTo(context).set(true);
	assert.equal(chat()?.label, 'Chat');
	await chat()!.run();
	for (const [key, value] of [
		[AgentWindowModeContext.key, 'code'], [SessionsEditorPageCanStartChatContext.key, false],
		[SessionsPartHiddenContext.key, false], ['config.' + ChatAIDisabledSettingId, true],
	] as const) {
		const previous = context.getValue(key);
		context.setContext(key, value);
		assert.equal(chat(), undefined);
		await commands.executeCommand(START_ARTIFACT_CHAT_COMMAND_ID);
		context.setContext(key, previous);
	}
	assert.deepEqual(reveals, [true]);
});

test('Continue in Terminal launches the exact local conversation from Code', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	using contextKeys = new ContextKeyService();
	const layout = { isPartVisible: () => false, onDidChangePartVisibility: Event.None, onDidLayoutMainContainer: Event.None } as unknown as IAgentWorkbenchLayoutService;
	const editor = { onDidChangeEditors: Event.None } as unknown as EditorParts;
	using terminal = registerSessionsTerminalContribution(layout, contextKeys, editor);
	const path = '/checkout/side worktree';
	const opened: ICreateTerminalOptions[] = [];
	const closed: ITerminalInstance[] = [];
	using exit = new Emitter<number | undefined>();
	const instance = { onDidExit: exit.event } as ITerminalInstance;
	let prepared: Promise<{ readonly link: { readonly connectionAuthority: string; readonly sessionId: string; readonly threadId: string; }; readonly directory: { readonly type: 'local'; readonly root: string; }; }> = Promise.resolve({
		link: { connectionAuthority: 'local', sessionId: 'session', threadId: 'side:thread' },
		directory: { type: 'local', root: path },
	});
	const navigation = {
		revision: 0,
		getActiveConversation: () => ({ sessionId: 'session', threadId: 'side:thread' }),
		prepareConversation: (sessionId: string, threadId: string) => {
			assert.deepEqual({ sessionId, threadId }, { sessionId: 'session', threadId: 'side:thread' });
			return prepared;
		},
	};
	services.registerInstance(IChatSessionNavigationService, navigation as unknown as IChatSessionNavigationService);
	let launcher: string | undefined = '/user tools/ash';
	services.registerInstance(INativeHostService, { resolveShellCommand: async () => launcher } as INativeHostApi);
	const installCommands: string[] = [];
	let install: () => string | undefined = () => undefined;
	services.registerInstance(ICommandService, {
		executeCommand: async (id: string) => { installCommands.push(id); return install(); },
	} as ICommandService);
	services.registerInstance(ITerminalService, {
		onDidDisposeInstance: Event.None,
		createTerminal: async (options: ICreateTerminalOptions) => { opened.push(options); return instance; },
		closeTerminal: async (terminal: ITerminalInstance) => { closed.push(terminal); },
	} as ITerminalService);
	const run = () => commands.executeCommand('sessions.continueInTerminal');
	for (const key of [SessionsCodeEditorContext, CodeConversationPageContext, AppServerAvailableContext, ChatContextKeys.enabled]) contextKeys.setContext(key.key, true);
	await run();
	assert.deepEqual(opened, [{
		location: TerminalLocation.Editor, cwd: path, env: { ASH_WORKSPACE_ROOT: path },
		execution: { type: 'process', program: launcher, args: ['resume', 'session', 'side:thread'] },
		skipContributedProfileCheck: true,
	}]);
	assert.equal(installCommands.length, 0);
	launcher = undefined;
	await run();
	assert.deepEqual(installCommands, ['workbench.action.installCommandLine']);
	assert.equal(opened.length, 1);
	install = () => { navigation.revision++; return '/new/ash'; };
	await run();
	assert.equal(opened.length, 1);
	install = () => '/new/ash';
	await run();
	assert.deepEqual(opened[1]?.execution, { type: 'process', program: '/new/ash', args: ['resume', 'session', 'side:thread'] });
	const pending = new DeferredPromise<Awaited<typeof prepared>>();
	prepared = pending.p;
	const stale = run();
	navigation.revision++;
	pending.complete({ link: { connectionAuthority: 'local', sessionId: 'session', threadId: 'side:thread' }, directory: { type: 'local', root: path } });
	await stale;
	contextKeys.setContext(CodeConversationPageContext.key, false);
	await run();
	assert.equal(opened.length, 2);
	assert.equal(installCommands.length, 3);
	exit.fire(0);
	assert.deepEqual(closed, [instance, instance]);
});

class TestPart extends Part {
	public getTabsHeight(): number { return 35; }
	public setContentRightInset(_inset: number): void { }
	public setEditorContentVisible(_visible: boolean): void { }
	constructor(container: HTMLElement, id: SessionsPartId) {
		const services = createTestComponentServices(undefined, undefined, container.ownerDocument);
		super(container, id, services.get(IThemeService), services.get(IStorageService));
		this._register(services);
	}
}

test('Sessions layout commands resolve the current window and release its context bindings', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent']);
	using resources = new DisposableStore();
	using changed = new Emitter<void>();
	using contextKeys = new ContextKeyService();
	contextKeys.setContext('sessions.desktopCode', true);
	using services = new InstantiationService();
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	const parts = new Map<SessionsPartId, Part>(sessionsPartIds.map(id => [id, resources.add(new TestPart(browser.window.document.body, id))]));
	const editorServices = resources.add(registerTestComponentServices(createTestEditorServices(undefined, undefined, browser.window.document), browser.window.document));
	const registry = resources.add(new EditorPaneRegistry());
	registry.registerEditorPane({
		id: 'test.retainedLayout', name: 'Retained layout fixture', canOpen: () => 1,
		create: () => new class extends EditorPane {
			readonly id = 'test.retainedLayout';
			async setInput(): Promise<void> { }
			clearInput(): void { }
			layout(): void { }
			focus(): void { }
		}('test.retainedLayout', editorServices.get(IThemeService), editorServices.get(IStorageService)),
	});
	const hosts = resources.add(createDesktopEditorTestServices(editorServices, { registry }, browser.window.document));
	parts.set('editor', hosts.mainPart);
	using layout = createLayout(browser.window.document.body, parts, { initialDimension: new Dimension(1_200, 800) });
	IsSessionsWindowContext.bindTo(contextKeys).set(true);
	services.registerInstance(IContextKeyService, contextKeys);
	services.registerInstance(IAgentWorkbenchLayoutService, layout);
	services.registerInstance(IEditorPartsService, hosts.editor);
	services.registerInstance(IAgentWindowService, {
		async setConversationVisible(visible: boolean, options?: { hideEditor?: boolean; }) {
			layout.setPartAvailable('sessions', visible);
			if (options?.hideEditor) layout.hidePart('editor');
		},
	} as IAgentWindowService);
	let historyIndex = 1;
	let activeSelection: ReturnType<ISessionsService['codeHost']['selection']['get']>;
	const editingDraftId = observableValue<string | undefined>('Visible draft', undefined);
	const sessions: ISessionsService = {
		setChatSource() { },
		async openNewChatInSession() { },
		async clearChat() { throw new Error('Unexpected clear'); },
		gridHost: { _serviceBrand: undefined, kind: 'mainWindow', content: constObservable({ kind: 'empty' } as const), id: 'test', selection: constObservable(undefined), session: constObservable(undefined), chat: constObservable(undefined), chatResource: constObservable(undefined) },
		activePane: constObservable(undefined), panes: constObservable([]),
		chatSelection: constObservable(undefined), ...testSessionPanes({ compact: () => undefined, grid: () => { return { visibleSelections: [], activeSelection }; }, visible: () => ([]), code: () => { return activeSelection; } }), async restoreChatSelection() { },
		openChatDraft() { }, recoverMissingThread: () => false, selectChatThread() { }, setChatModelPreference() { },
		navigationRevision: 0,
		getLastViewedAt: () => undefined,
		markVisibleThreadViewed() { },

		async openThread() { },
		onDidChange: changed.event,


		get canNavigateBack() { return historyIndex === 1; },
		get canNavigateForward() { return historyIndex === 0; },
		recentSessions: [], editingDraftId,
		async initialize() { },
		async openSession() { },
		async openUntitledSession() { },
		openNewSession() { throw new Error('This scenario does not create sessions'); },
		activateSelection() { },
		closeVisibleSelection() { },
		discardUnusedDraft() { },
		async reopenLastClosedItem() { },
		recordEntryNavigation() { },
		async openPreviousSession() { historyIndex = 0; changed.fire(); },
		async openNextSession() { historyIndex = 1; changed.fire(); },
	};
	const hasDesktopChatSource = observableValue('Chat view is active', false);
	using sideChat = registerSideChatAction(hosts.editor, contextKeys);
	using actions = new DisposableStore();
	actions.add(bindSessionsLayoutContextKeys(layout, contextKeys));
	actions.add(registerSessionSelectionActions(sessions, contextKeys, layout, hasDesktopChatSource));
	using terminal = registerSessionsTerminalContribution(layout, contextKeys, hosts.editor);
	using menu = new MenuService(commands, contextKeys).createMenu(Menus.TitleBarLeftLayout);
	using layoutMenu = new MenuService(commands, contextKeys).createMenu(Menus.TitleBarRightLayout);
	using addTabMenu = new MenuService(commands, contextKeys).createMenu(Menus.EditorAddTab);
	const fileTools = () => addTabMenu.getActions().flatMap(([, actions]) => actions)
		.filter(action => action.id === 'ash.sessions.openSideChat' || action.id === 'ash.sessions.openIOSSimulator');
	const state = (): unknown => menu.getActions().flatMap(([, actions]) => actions).map(action => [action.label, action.tooltip, action.enabled, action.checked]);
	using palette = new MenuService(commands, contextKeys).createMenu(MenuId.CommandPalette);
	const terminalAction = () => palette.getActions().flatMap(([, actions]) => actions).find(action => action.id === 'ash.sessions.togglePanel');
	const navigationState = (): unknown => [contextKeys.getValue(CanGoBackContext.key), contextKeys.getValue(CanGoForwardContext.key)];
	try {
		assert.deepEqual(layoutMenu.getActions(), []);
		assert.deepEqual(fileTools().map(action => [action.id, action.icon, action.enabled]), [
			['ash.sessions.openSideChat', Lxicon.chat, true],
			['ash.sessions.openIOSSimulator', Lxicon.deviceMobile, false],
		]);
		assert.equal(terminalAction()?.enabled, true);
		activeSelection = {
			kind: 'untitled',
			session: { untitledSessionId: 'new', title: 'New', model: undefined, agent: undefined, workspace: { type: 'current' } },
		};
		changed.fire();
		assert.deepEqual(layoutMenu.getActions(), []);
		assert.equal(contextKeys.getValue(IsNewChatSessionContext.key), true);
		assert.equal(fileTools().length, 2);
		assert.equal(terminalAction()?.enabled, true);
		hasDesktopChatSource.set(true, undefined);
		assert.equal(contextKeys.getValue(IsNewChatSessionContext.key), false);
		editingDraftId.set('chat-draft', undefined);
		assert.equal(contextKeys.getValue(IsNewChatSessionContext.key), true);
		editingDraftId.set(undefined, undefined);
		assert.equal(contextKeys.getValue(IsNewChatSessionContext.key), false);
		hasDesktopChatSource.set(false, undefined);
		assert.equal(contextKeys.getValue(IsNewChatSessionContext.key), true);
		activeSelection = undefined;
		changed.fire();
		assert.equal(contextKeys.getValue(IsNewChatSessionContext.key), false);
		assert.deepEqual(navigationState(), [true, false]);
		assert.equal(terminalAction()?.enabled, true);
		assert.deepEqual(state(), [['Hide sidebar', 'Hide sidebar', true, true], ['Back', 'Back', true, undefined], ['Forward', 'Forward', false, undefined]]);
		const modalVisible = EditorPartModalVisibleContext.bindTo(contextKeys);
		const beforeModal = state();
		modalVisible.set(true);
		assert.deepEqual(state(), beforeModal);
		modalVisible.reset();
		assert.deepEqual(state(), beforeModal);
		using goMenu = new MenuService(commands, contextKeys).createMenu(MenuId.MenubarGoMenu);
		assert.deepEqual(goMenu.getActions().flatMap(([, actions]) => actions).filter(action => action.id.startsWith('ash.sessions.')).map(action => [action.id, action.enabled]), [
			['ash.sessions.back', true], ['ash.sessions.forward', false],
		]);
		await commands.executeCommand('ash.sessions.toggleSidebar');
		assert.equal(layout.isPartVisible('sidebar'), false);
		assert.deepEqual(state(), [['Show sidebar', 'Show sidebar', true, false], ['Back', 'Back', true, undefined], ['Forward', 'Forward', false, undefined]]);
		layout.showPart('sidebar');
		const opened: string[] = [];
		using openChat = CommandsRegistry.register('sessions.open.chat', () => { opened.push('chat'); });
		using openCode = CommandsRegistry.register('sessions.open.code', () => { opened.push('code'); });
		contextKeys.setContext('sessions.activity.projectsSelected', true);
		for (const mode of ['chat', 'code']) {
			contextKeys.setContext(AgentWindowModeContext.key, mode);
			layout.hidePart('sidebar');
			await commands.executeCommand('ash.sessions.toggleSidebar');
			assert.equal(layout.isPartVisible('sidebar'), true);
			assert.equal(contextKeys.getValue('sessions.activity.projectsSelected'), true);
		}
		assert.deepEqual(opened, [], 'Expanding navigation never opens a different page');
		using otherWindow = new InstantiationService();
		using otherContext = new ContextKeyService();
		const otherSessions = IsSessionsWindowContext.bindTo(otherContext);
		otherWindow.registerInstance(IContextKeyService, otherContext);
		let otherSidebarVisible = false;
		otherWindow.registerInstance(IAgentWorkbenchLayoutService, {
			toggleSidebar: () => { otherSidebarVisible = !otherSidebarVisible; },
		} as unknown as IAgentWorkbenchLayoutService);
		using otherCommands = new CommandService(otherWindow);
		await otherCommands.executeCommand('ash.sessions.toggleSidebar');
		assert.equal(otherSidebarVisible, false);
		otherSessions.set(true);
		await otherCommands.executeCommand('ash.sessions.toggleSidebar');
		assert.equal(otherSidebarVisible, true);
		assert.equal(layout.isPartVisible('sidebar'), true);
		await commands.executeCommand('ash.sessions.back');
		assert.deepEqual(navigationState(), [false, true]);
		assert.deepEqual(state(), [['Hide sidebar', 'Hide sidebar', true, true], ['Back', 'Back', false, undefined], ['Forward', 'Forward', true, undefined]]);
		await commands.executeCommand('ash.sessions.forward');
		assert.deepEqual(navigationState(), [true, false]);
		assert.deepEqual(state(), [['Hide sidebar', 'Hide sidebar', true, true], ['Back', 'Back', true, undefined], ['Forward', 'Forward', false, undefined]]);
		assert.equal(terminalAction()?.enabled, true);
		const input = { resource: URI.file('/fixture/retained.md'), editorId: 'test.retainedLayout' };
		hosts.editor.mainPart.retainPage(input);
		hosts.editor.setDocumentGroupsVisible(false);
		await hosts.editor.openEditor(input, { pinned: true });
		const group = hosts.editor.activeGroup;
		layout.showPart('editor');
		layout.setPartAvailable('sessions', false);
		using sidePane = BaseLayoutController.registerSidePaneToggleAction();
		using partMenu = new MenuService(commands, contextKeys).createMenu(Menus.TitleBarSidePane);
		const partActions = () => partMenu.getActions().flatMap(([, actions]) => actions);
		SessionsCodeEditorContext.bindTo(contextKeys).set(false);
		const editorVisible = EditorAreaVisibleContext.bindTo(contextKeys);
		editorVisible.set(true);
		assert.deepEqual(partActions(), []);
		await commands.executeCommand('sessions.toggleSessionPart');
		assert.equal(layout.isPartAvailable('sessions'), false);
		SessionsEditorPageHasConversationContext.bindTo(contextKeys).set(true);
		assert.deepEqual(partActions().map(action => [action.id, action.label, action.tooltip, action.icon]), [
			['sessions.toggleSessionPart', 'Restore split view', 'Collapse', Lxicon.minimize],
			[TOGGLE_SIDE_PANEL_COMMAND_ID, 'Toggle Side Panel', 'Toggle Side Panel', Lxicon.layoutSidebarRight],
		]);
		await commands.executeCommand('sessions.closeEditorPart');
		assert.equal(layout.isPartVisible('editor'), false);
		assert.equal(layout.isPartVisible('sessions'), true);
		assert.equal(group.activeInput, input);
		assert.deepEqual(group.inputs, [input], 'Hiding the Part retains its product page');
		editorVisible.set(false);
		assert.deepEqual(partActions().map(action => [action.id, action.icon, action.checked]), [
			[TOGGLE_SIDE_PANEL_COMMAND_ID, Lxicon.layoutSidebarRightOff, false],
		]);
		layout.showPart('editor');
		editorVisible.set(true);
		assert.equal(partActions()[0]!.label, 'Maximize editor');
		assert.equal(partActions()[0]!.tooltip, 'Expand');
		assert.equal(group.activeInput, input);

		hosts.editor.setDocumentGroupsVisible(true);
		const browserInput = { resource: URI.parse('ash-browser:/retained-reference'), editorId: 'test.retainedLayout' };
		const browserGroup = hosts.editor.activeGroup;
		await hosts.editor.openEditor(browserInput, { pinned: true }, { groupId: browserGroup.id });
		SessionsEditorPageHasConversationContext.bindTo(contextKeys).set(false);
		assert.deepEqual(fileTools(), []);
		await commands.executeCommand('ash.sessions.openSideChat');
		using toolMenu = new MenuService(commands, contextKeys).createMenu(Menus.SessionsEditorHeaderLayout);
		assert.deepEqual(toolMenu.getActions(), []);
		await commands.executeCommand('sessions.closeEditorPart', { groupId: browserGroup.id });
		assert.equal(hosts.editor.isGroupVisible(browserGroup.id), true);
		assert.equal(layout.isPartVisible('editor'), true);
		assert.equal(browserGroup, group);
		assert.deepEqual(hosts.editor.documentInputs, [browserInput]);

		await browserGroup.closeEditor(browserInput);
		await new Promise<void>(resolve => queueMicrotask(resolve));
		actions.dispose();
		assert.deepEqual(navigationState(), [false, false]);
		assert.deepEqual(menu.getActions().flatMap(([, items]) => items.map(item => item.id)), ['ash.sessions.toggleSidebar']);
		assert.ok(CommandsRegistry.getCommand('ash.sessions.toggleSidebar'));
		sideChat.dispose();
		assert.equal(CommandsRegistry.getCommand('ash.sessions.openSideChat'), undefined);
		assert.deepEqual(fileTools(), []);
		assert.equal(changed.hasListeners(), false);
	} finally {
		actions.dispose();
		terminal.dispose();
		layout.dispose();
		resources.dispose();
		browser.window.close();
	}
});

for (const hidden of [false, true]) {
	test(`Sessions terminal toggle restarts a ${hidden ? 'hidden' : 'visible'} unavailable tab in its retained group`, async () => {
		using owner = new DisposableStore();
		const fixture = terminalLayoutFixture(owner);
		const { editor, commands, instances, attempts } = fixture;
		const stale = new TerminalEditorInput(URI.parse('vscode-terminal:/missing/1'));
		await editor.openEditor(stale, { pinned: true });
		const destination = editor.activeGroup;
		const document = { resource: URI.file('/fixture/notes.txt'), editorId: 'test.document' };
		const documentGroup = editor.addGroup(destination, GroupDirection.DOWN);
		await editor.openEditor(document, { pinned: true }, { groupId: documentGroup.id });
		editor.setGroupVisible(documentGroup.id, true);
		const otherInstance = fixture.addInstance(URI.parse('vscode-terminal:/other-session/1'));
		const otherSession = new TerminalEditorInput(otherInstance.resource!, otherInstance);
		const otherGroup = editor.addGroup(destination, GroupDirection.RIGHT);
		await editor.openEditor(otherSession, { pinned: true }, { groupId: otherGroup.id });
		owner.add(editor.setGroupScope(id => id !== otherGroup.id));
		editor.setGroupVisible(otherGroup.id, false);
		editor.activateGroup(destination.id);
		editor.setGroupVisible(destination.id, !hidden);
		const groupIds = editor.groups.map(group => group.id);

		await commands.executeCommand('ash.sessions.togglePanel');

		assert.equal(attempts.length, 1);
		assert.deepEqual(attempts[0]?.location, { viewColumn: destination.id });
		assert.deepEqual(editor.groups.map(group => group.id), groupIds);
		assert.equal(editor.activeGroup, destination);
		assert.equal(editor.isGroupVisible(destination.id), true);
		assert.deepEqual(destination.inputs, [stale]);
		assert.equal(documentGroup.inputs.includes(document), true);
		assert.notEqual(documentGroup, destination);
		assert.deepEqual(otherGroup.inputs, [otherSession]);
		assert.equal(editor.isGroupVisible(otherGroup.id), false);
		assert.equal(destination.activeInput, stale);
		assert.equal(stale.activeResource, instances[1]!.resource);

		await commands.executeCommand('ash.sessions.togglePanel');
		assert.equal(editor.isGroupVisible(destination.id), false);
		assert.equal(editor.isGroupVisible(documentGroup.id), true);
		await commands.executeCommand('ash.sessions.togglePanel');
		assert.equal(destination.activeInput, stale);
		assert.equal(attempts.length, 1, 'Toggling a live terminal retains its original shell');
	});
}

test('Sessions terminal toggle waits for process restoration before classifying a saved tab', async () => {
	using owner = new DisposableStore();
	const recovery = new DeferredPromise<void>();
	const fixture = terminalLayoutFixture(owner, { recovery: recovery.p });
	const stale = new TerminalEditorInput(URI.parse('vscode-terminal:/restoring/1'));
	await fixture.editor.openEditor(stale, { pinned: true });
	const group = fixture.editor.activeGroup;
	const toggling = fixture.commands.executeCommand('ash.sessions.togglePanel');
	assert.equal(fixture.attempts.length, 0);
	fixture.addInstance(stale.resource);
	recovery.complete();
	await toggling;
	assert.deepEqual(group.inputs, [stale]);
	assert.equal(fixture.editor.isGroupVisible(group.id), false);
	await fixture.commands.executeCommand('ash.sessions.togglePanel');
	assert.equal(fixture.editor.isGroupVisible(group.id), true);
	assert.equal(fixture.attempts.length, 0);
});

test('Sessions terminal toggle reuses a retained instance when the saved tab has a different resource', async () => {
	using owner = new DisposableStore();
	const fixture = terminalLayoutFixture(owner);
	const retained = fixture.addInstance(URI.parse('vscode-terminal:/retained/1'));
	const stale = new TerminalEditorInput(URI.parse('vscode-terminal:/missing/1'));
	await fixture.editor.openEditor(stale, { pinned: true });
	const group = fixture.editor.activeGroup;
	fixture.editor.setGroupVisible(group.id, false);
	await fixture.commands.executeCommand('ash.sessions.togglePanel');
	assert.equal(fixture.editor.activeGroup, group);
	assert.equal(fixture.editor.isGroupVisible(group.id), true);
	assert.deepEqual(group.inputs, [stale]);
	assert.equal(stale.terminalInstance, retained);
	assert.equal(fixture.attempts.length, 0);
});

test('Sessions terminal toggle retains the unavailable tab after launch failure and retries in the same group', async () => {
	using owner = new DisposableStore();
	const options = { creationError: new Error('Synthetic terminal launch failure') as Error | undefined };
	const fixture = terminalLayoutFixture(owner, options);
	const stale = new TerminalEditorInput(URI.parse('vscode-terminal:/missing/1'));
	await fixture.editor.openEditor(stale, { pinned: true });
	const group = fixture.editor.activeGroup;
	await assert.rejects(fixture.commands.executeCommand('ash.sessions.togglePanel'), options.creationError);
	assert.deepEqual(group.inputs, [stale]);
	assert.equal(fixture.instances.length, 0);
	options.creationError = undefined;
	await fixture.commands.executeCommand('ash.sessions.togglePanel');
	assert.equal(fixture.editor.activeGroup, group);
	assert.deepEqual(group.inputs, [stale]);
	assert.equal(stale.terminalInstance, fixture.instances[0]);
	assert.equal(fixture.instances.length, 1);
});

test('Sessions restarts the visible saved terminal in place and keeps a recovered shell', async () => {
	using owner = new DisposableStore();
	const fixture = terminalLayoutFixture(owner);
	const recovered = new TerminalEditorInput(fixture.addInstance(URI.parse('vscode-terminal:/recovered/1')).resource!);
	const saved = new TerminalEditorInput(URI.parse('vscode-terminal:/missing/1#Old%20Shell'));
	await fixture.editor.openEditor(recovered, { pinned: true });
	const group = fixture.editor.activeGroup;
	await fixture.editor.openEditor(saved, { pinned: true }, { groupId: group.id });
	await fixture.startRestoringTabs();

	assert.deepEqual(group.inputs, [recovered, saved]);
	assert.equal(group.activeInput, saved);
	assert.equal(saved.activeResource, fixture.instances[1]!.resource);
	assert.equal(saved.label, 'Shell');
	assert.equal(fixture.attempts.length, 1);
	assert.equal(typeof fixture.attempts[0]?.placeInEditor, 'function');
	assert.equal(fixture.attempts[0]?.preserveFocus, true);
});

test('Sessions terminal toggle coalesces repeated requests while a shell is opening', async () => {
	using owner = new DisposableStore();
	const creating = new DeferredPromise<void>();
	const created = new DeferredPromise<void>();
	const fixture = terminalLayoutFixture(owner, { creationGate: created.p, onCreate: () => creating.complete() });
	const first = fixture.commands.executeCommand('ash.sessions.togglePanel');
	await creating.p;
	const second = fixture.commands.executeCommand('ash.sessions.togglePanel');
	created.complete();
	await Promise.all([first, second]);
	assert.equal(fixture.attempts.length, 1);
	assert.equal(fixture.instances.length, 1);
	assert.equal(fixture.editor.getToolGroups(input => input instanceof TerminalEditorInput).length, 1);
});

test('Sessions terminal toggle keeps an inactive saved tab beside a live terminal', async () => {
	using owner = new DisposableStore();
	const fixture = terminalLayoutFixture(owner);
	const instance = fixture.addInstance(URI.parse('vscode-terminal:/live/1'));
	const first = URI.parse('vscode-terminal:/original/1');
	const live = new TerminalEditorInput(first);
	live.addPane(instance.resource!, Direction.Right);
	live.removePane(first);
	await fixture.editor.openEditor(live, { pinned: true });
	const group = fixture.editor.activeGroup;
	const stale = new TerminalEditorInput(URI.parse('vscode-terminal:/missing/1'));
	await fixture.editor.openEditor(stale, { pinned: true, inactive: true }, { groupId: group.id });
	await fixture.commands.executeCommand('ash.sessions.togglePanel');
	assert.deepEqual(group.inputs, [live, stale]);
	assert.equal(fixture.editor.isGroupVisible(group.id), false);
	await fixture.commands.executeCommand('ash.sessions.togglePanel');
	assert.equal(fixture.editor.isGroupVisible(group.id), true);
	assert.equal(group.activeInput, live);
	assert.equal(fixture.attempts.length, 0);
});

test('Sessions terminal toggle opens a fresh shell when the previous session owns the same-directory instance', async () => {
	using owner = new DisposableStore();
	const fixture = terminalLayoutFixture(owner);
	const previous = fixture.addInstance(URI.parse('vscode-terminal:/previous/1'));
	const input = new TerminalEditorInput(previous.resource!, previous);
	await fixture.editor.openEditor(input, { pinned: true });
	const group = fixture.editor.activeGroup;
	const current = fixture.editor.addGroup(group, GroupDirection.RIGHT);
	fixture.editor.activateGroup(current.id);
	owner.add(fixture.editor.setGroupScope(id => id === current.id));
	fixture.editor.setGroupVisible(group.id, false);

	await fixture.commands.executeCommand('ash.sessions.togglePanel');
	assert.equal(fixture.attempts.length, 1);
	assert.deepEqual(group.inputs, [input]);
	assert.equal(fixture.editor.isGroupVisible(group.id), false);
	assert.notEqual(fixture.editor.activeGroup, group);
	assert.equal((fixture.editor.activeGroup.activeInput as TerminalEditorInput).terminalInstance, fixture.instances[1]);
});

test('Sessions cancels a pending shell when its group leaves the active session in the same workspace', async () => {
	using owner = new DisposableStore();
	const creating = new DeferredPromise<void>();
	const gate = new DeferredPromise<void>();
	const fixture = terminalLayoutFixture(owner, { creationGate: gate.p, onCreate: () => creating.complete() });
	const saved = new TerminalEditorInput(URI.parse('vscode-terminal:/previous/1'));
	await fixture.editor.openEditor(saved, { pinned: true });
	const previous = fixture.editor.activeGroup;
	const restoring = fixture.startRestoringTabs();
	await creating.p;
	owner.add(fixture.editor.setGroupScope(id => id !== previous.id));
	gate.complete();
	await restoring;
	assert.deepEqual(previous.inputs, [saved]);
	assert.equal(saved.terminalInstance, undefined);
	assert.deepEqual(fixture.instances, []);
});

test('Sessions closes a replacement shell if the saved tab closes during launch', async () => {
	using owner = new DisposableStore();
	const creating = new DeferredPromise<void>();
	const gate = new DeferredPromise<void>();
	const fixture = terminalLayoutFixture(owner, { creationGate: gate.p, onCreate: () => creating.complete() });
	const saved = new TerminalEditorInput(URI.parse('vscode-terminal:/missing/1'));
	await fixture.editor.openEditor(saved, { pinned: true });
	const group = fixture.editor.activeGroup;
	const restoring = fixture.startRestoringTabs();
	await creating.p;
	await group.closeEditor(saved);
	gate.complete();
	await restoring;
	assert.deepEqual(group.inputs, []);
	assert.deepEqual(fixture.instances, []);
});

function terminalLayoutFixture(owner: DisposableStore, options: {
	readonly recovery?: Promise<void>;
	readonly creationGate?: Promise<void>;
	readonly onCreate?: () => void;
	creationError?: Error;
} = {}): {
	editor: EditorParts;
	commands: CommandService;
	instances: ITerminalInstance[];
	attempts: ICreateTerminalOptions[];
	addInstance: (resource: URI) => ITerminalInstance;
	startRestoringTabs: () => Promise<void>;
} {
	const browser = new JSDOM('<!doctype html><body></body>');
	owner.add(toDisposable(() => browser.window.close()));
	owner.add(installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent']));
	const services = owner.add(registerTestComponentServices(createTestEditorServices(undefined, undefined, browser.window.document), browser.window.document));
	const registry = owner.add(new EditorPaneRegistry());
	for (const id of [TerminalEditorInput.ID, 'test.document']) {
		registry.registerEditorPane({
			id, name: 'Terminal layout fixture', canOpen: () => 1,
			create: () => new class extends EditorPane {
				readonly id = id;
				async setInput(): Promise<void> { }
				clearInput(): void { }
				layout(): void { }
				focus(): void { }
			}(id, services.get(IThemeService), services.get(IStorageService)),
		});
	}
	const hosts = owner.add(createDesktopEditorTestServices(services, { registry }, browser.window.document));
	const editor = hosts.editor;
	const parts = new Map<SessionsPartId, Part>(sessionsPartIds.map(id => [id, id === 'editor' ? hosts.mainPart : owner.add(new TestPart(browser.window.document.body, id))]));
	const layout = owner.add(createLayout(browser.window.document.body, parts, { initialDimension: new Dimension(1200, 800) }));
	const contextKeys = owner.add(new ContextKeyService());
	contextKeys.setContext('sessions.desktopCode', true);
	const commands = owner.add(new CommandService(services));
	services.registerInstance(ICommandService, commands);
	services.registerInstance(ILifecycleService, { willShutdown: false } as ILifecycleService);
	const instances: ITerminalInstance[] = [];
	const attempts: ICreateTerminalOptions[] = [];
	const addInstance = (resource: URI): ITerminalInstance => {
		// Process creation is the boundary; editor membership and toggling use the real owners.
		const instance = { resource, title: 'Shell', profile: { profileId: 'shell', title: 'Shell', isDefault: true } } as ITerminalInstance;
		instances.push(instance);
		return instance;
	};
	const openEditor = async (instance: ITerminalInstance, location?: TerminalEditorLocation): Promise<void> => {
		await editor.openEditor(new TerminalEditorInput(instance.resource!, instance), { pinned: true }, location?.viewColumn === undefined ? undefined : { groupId: location.viewColumn });
	};
	services.registerInstance(ITerminalService, {
		whenConnected: options.recovery ?? Promise.resolve(), instances,
		onDidChangeInstances: Event.None,
		get activeInstance() { return instances.at(-1); },
		setActiveInstance() { },
		async closeTerminal(instance: ITerminalInstance) {
			const index = instances.indexOf(instance);
			if (index >= 0) instances.splice(index, 1);
		},
		async createTerminal(launch: ICreateTerminalOptions = {}): Promise<ITerminalInstance> {
			attempts.push(launch);
			options.onCreate?.();
			await options.creationGate;
			if (options.creationError) {
				throw options.creationError;
			}
			const instance = addInstance(URI.parse(`vscode-terminal:/created/${attempts.length}`));
			if (launch.placeInEditor) {
				try { launch.placeInEditor(instance); }
				catch (error) {
					instances.splice(instances.indexOf(instance), 1);
					throw error;
				}
			} else if (!launch.deferEditorOpen) {
				await openEditor(instance, typeof launch.location === 'object' && 'viewColumn' in launch.location ? launch.location : undefined);
			}
			return instance;
		},
	} as unknown as ITerminalService);
	services.registerInstance(ITerminalEditorService, {
		openEditor,
		getInstanceFromInput: input => instances.find(instance => instance.resource && input.contains(instance.resource)),
	} as ITerminalEditorService);
	const contribution = owner.add(registerSessionsTerminalContribution(layout, contextKeys, editor));
	return {
		editor, commands, instances, attempts, addInstance,
		startRestoringTabs: () => {
			layout.showPart('editor');
			return services.invokeFunction(contribution.startRestoringTabs);
		},
	};
}

const layoutTestResources = new DisposableStore();
suiteTeardown(() => layoutTestResources.dispose());

function createLayout(container: HTMLElement, parts: ReadonlyMap<SessionsPartId, Part>, options: import('../../browser/desktopWorkbench.js').SessionsWorkbenchLayoutOptions & { storageService?: import('../../../platform/storage/common/storage.js').IStorageService; } = {}): import('../../browser/desktopWorkbench.js').DesktopWorkbenchLayout {
	const ownedStorage = options.storageService ? undefined : layoutTestResources.add(new BrowserStorageService({ ownerWindow: container.ownerDocument.defaultView!, workspaceId: 'sessions', flushInterval: 0, onError: () => { } }));
	const storage = options.storageService ?? ownedStorage!;
	const services = layoutTestResources.add(new InstantiationService());
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IContextKeyService, layoutTestResources.add(new ContextKeyService()));
	const layout = services.createInstance(DesktopWorkbenchLayout, container, options);
	try {
		layout.createWorkbenchLayout(parts);
	} catch (error) {
		layout.dispose();
		throw error;
	}
	return layout;
}
