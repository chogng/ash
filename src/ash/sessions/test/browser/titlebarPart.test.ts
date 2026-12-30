import { testSessionLookup } from '../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { testSessionPanes } from './testSessionPanes.js';
import { submitTestTurn, testRequestTarget } from './testSessionRequests.js';
import { createSession as buildSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { registerSessionSelectionActions } from '../../../workbench/contrib/sessions/browser/sessionsActions.js';
import { autorun, constObservable, observableValue } from '../../../base/common/observable.js';
import { DesktopMainEditorPart } from '../../browser/parts/desktopEditorPart.js';
import { registerTestTitlebarServices } from '../../../workbench/test/common/testTitlebarServices.js';
import { createDesktopEditorTestServices } from './desktopEditorTestServices.js';
import { createTestEditorServices, createTestComponentServices, registerTestComponentServices } from '../../../workbench/test/common/testEditorServices.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import '../../../editor/test/browser/testEditorDom.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { sessionsPartIds, type SessionsPartId } from '../../browser/layoutPolicy.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { Dimension } from '../../../base/browser/dom.js';
import { ButtonActionViewItem } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { installEditorTestDom } from '../../../editor/test/browser/editorTestGlobals.js';
import { IMenuService, MenusRegistry } from '../../../platform/actions/common/actions.js';
import { IActionViewItemService } from '../../../platform/actions/browser/actionViewItemService.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { BrowserContextViewService } from '../../../platform/contextview/browser/contextViewService.js';
import { HoverService, IHoverService } from '../../../platform/hover/browser/hoverService.js';
import { TestConfigurationService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { formatNlsMessage, resetNlsResolver, setNlsResolver } from '../../../nls.js';
import { Part } from '../../../workbench/browser/part.js';
import { bindSessionsLayoutContextKeys, IAgentWorkbenchLayoutService } from '../../browser/workbench.js';
import { EditorPartModalVisibleContext, IsSessionsWindowContext } from '../../../workbench/common/contextkeys.js';
import { DesktopWorkbenchLayout } from '../../browser/desktopWorkbench.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { TitlebarPart } from '../../browser/parts/titlebarPart.js';
import type { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession } from '../../../workbench/services/sessions/common/session.js';
import type { IGitHubService } from '../../../workbench/contrib/sessions/browser/github/githubService.js';
import type { IResolvedSessionPullRequest } from '../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import { BlockedSessionsIndicatorModel } from '../../contrib/sessions/browser/blockedSessionsIndicatorModel.js';
import { showBlockedSessionsList } from '../../contrib/sessions/browser/blockedSessionsList.js';
import { BlockedSessionsCIFixModel } from '../../contrib/sessions/browser/blockedSessionsCIFixModel.js';
import { BlockedSessionReason, type IBlockedSession } from '../../../workbench/contrib/sessions/browser/blockedSessions.js';
import { ChecksOperationService } from '../../../workbench/contrib/sessions/common/github/checksOperationService.js';
import { ISessionSummaryHoverService, SessionSummaryHoverService } from '../../../workbench/contrib/chat/browser/agentSessions/sessionSummaryHoverService.js';
import { IChatService } from '../../../workbench/services/chat/common/chatService.js';
import type { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { URI } from '../../../base/common/uri.js';
import { BrowserLayoutService } from '../../../platform/layout/browser/layoutService.js';
import { SessionsTitleBarContribution } from '../../contrib/sessions/browser/sessionsTitleBarWidget.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { TestNotificationService } from '../../../workbench/services/notification/test/common/testNotificationService.js';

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

test('Batch CI repair submits once per current conversation using its own connection and sequence', async () => {
	using operations = new ChecksOperationService();
	const captured: string[] = [];
	const submitted: { sessionId: string; expectedSequence: number; text: string; }[] = [];
	const backend = {
		readThread: async () => ({ thread: { status: 'active', sequence: 42, turns: [] } }),
		startTurn: async (request: typeof submitted[number]) => { submitted.push(request); },
	} as unknown as IChatService;
	const model = new BlockedSessionsCIFixModel({ getSessionForChatResource: testRequestTarget, sendRequest: submitTestTurn(backend) } as import('../../../workbench/contrib/sessions/common/sessionsManagement.js').ISessionsManagementService, backend, {
		captureConnection: (id: string) => {
			captured.push(id);
			return Object.assign(toDisposable(() => { }), { generation: 1, assertCurrent: async () => { } });
		},
	} as unknown as IChatSessionNavigationService, operations);
	const item = (sessionId: string): IBlockedSession => ({
		session: buildSession({ sessionId, title: sessionId, status: 'active', nextApprovalMode: 'manual', chats: [] }),
		threadId: 'root', occurrenceId: 'ci-head', reason: BlockedSessionReason.FailingCI,
		checks: [{ uri: URI.parse('https://github.com/owner/repo/pull/1'), headCommit: 'abcd' } as IResolvedSessionPullRequest],
	});
	await model.fixAll([item('host-a'), item('host-a'), item('host-b'), item('stale')], value => value.session.sessionId !== 'stale');
	assert.deepEqual(captured, ['host-a', 'host-b']);
	assert.deepEqual(submitted.map(value => [value.sessionId, value.expectedSequence]), [['host-a', 42], ['host-b', 42]]);
	assert.ok(submitted.every(value => value.text.includes('https://github.com/owner/repo/pull/1 @ abcd')));
});

test('the window tracks the conversation separator even while no title action is mounted', () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	using windowLifetime = toDisposable(() => browser.window.close());
	const root = browser.window.document.body;
	using services = createTestComponentServices(undefined, undefined, root.ownerDocument);
	using layout = new BrowserLayoutService({ root });
	using contextKeys = new ContextKeyService();
	contextKeys.setContext('sessions.agentWindowMode', 'code');
	const title = observableValue('title', '   ');
	const sessions = testSessionPanes({ code: () => ({ kind: 'session', active: { session: { title } } }) });
	const covered = observableValue('desktopChat', false);
	{
		using contribution = new SessionsTitleBarContribution(
			services.get(IActionViewItemService), layout, contextKeys, sessions,
			{ _serviceBrand: undefined, activeCustomView: constObservable(undefined) },
			{ _serviceBrand: undefined, sources: [], attach: () => toDisposable(() => { }) },
			{ _serviceBrand: undefined, hasDesktopChatSource: covered },
			{ _serviceBrand: undefined, blockedSessions: constObservable([]) },
		);
		assert.equal(root.classList.contains('has-session-title'), false);
		title.set('Release notes');
		assert.equal(root.classList.contains('has-session-title'), true);
		covered.set(true);
		assert.equal(root.classList.contains('has-session-title'), false);
		covered.set(false);
		assert.equal(root.classList.contains('has-session-title'), true);
	}
	assert.equal(root.classList.contains('has-session-title'), false);
	title.set('Another session');
	assert.equal(root.classList.contains('has-session-title'), false);
});

test('Sessions titlebar tracks CI status only for open PRs on the active host', () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using windowLifetime = toDisposable(() => browser.window.close());
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'blocked', flushInterval: 0 });
	using checksChanged = new Emitter<void>();
	const createSession = (sessionId: string, providerId: string): ISession => (buildSession({
		sessionId, providerId, title: sessionId, status: 'active', nextApprovalMode: 'manual',
		chats: [{ threadId: sessionId, origin: { type: 'root' }, status: 'active' }],
	}));
	const active = createSession('active', 'host');
	const background = createSession('background', 'host');
	const remote = createSession('remote', 'other-host');
	const activeSelection = { kind: 'session', active: { session: active, threadId: 'active' } } as const;
	let checkState: IResolvedSessionPullRequest['state'] = 'closed';
	let headCommit = 'first';
	const model = new BlockedSessionsIndicatorModel(
		{ ...testSessionLookup, sessions: [active, background, remote], onDidChange: Event.None } as unknown as ISessionsManagementService,
		{ ...testSessionPanes({ grid: () => ({ activeSelection, visibleSelections: [activeSelection] }) }) } as unknown as ISessionsService,
		{
			onDidChange: checksChanged.event,
			getSessionPullRequests: () => [{
				uri: URI.parse('https://github.com/owner/repo/pull/1'), headCommit,
				state: checkState, status: { hasFailingChecks: true },
			}] as IResolvedSessionPullRequest[],
		} as unknown as IGitHubService,
		storage,
	);
	const snapshots: string[][] = [];
	using observation = autorun(reader => {
		snapshots.push(model.blockedSessions.read(reader).map(item => `${item.threadId}:${item.reason}`));
	});
	checkState = 'open';
	checksChanged.fire();
	const undoFirst = model.ignore(model.blockedSessions.get());
	assert.ok(undoFirst);
	assert.deepEqual(model.blockedSessions.get(), []);
	headCommit = 'second';
	checksChanged.fire();
	checkState = 'merged';
	checksChanged.fire();
	assert.deepEqual(snapshots, [[], ['background:failingCI'], [], ['background:failingCI'], []]);

	checkState = 'open';
	checksChanged.fire();
	const undoSecond = model.ignore(model.blockedSessions.get());
	assert.ok(undoSecond);
	undoFirst();
	assert.deepEqual(model.blockedSessions.get(), []);
	undoSecond();
	assert.deepEqual(model.blockedSessions.get().map(item => item.checks?.[0]?.headCommit), ['second']);
});

test('Sessions titlebar restores only the alerts ignored by each notification action in Chinese', async () => {
	const browser = new JSDOM('<!doctype html><body><button></button></body>', { url: 'https://ash.test' });
	using windowLifetime = toDisposable(() => browser.window.close());
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'blocked-undo', flushInterval: 0 });
	using notifications = new TestNotificationService();
	using catalogChanged = new Emitter<void>();
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent']);
	const document = browser.window.document;
	using contextViews = new BrowserContextViewService(document.body);
	const anchor = document.querySelector('button')!;
	const press = (element: Element, key: string, altKey = false) => element.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key, altKey, bubbles: true, cancelable: true }));
	const opened: string[] = [];
	const navigation = {
		openConversation: async (id: string) => { opened.push(id); },
		openSideConversation: async (id: string) => { opened.push('side-' + id); },
	} as unknown as IChatSessionNavigationService;
	const createSession = (sessionId: string, waitingSince?: number): ISession => (buildSession({
		sessionId, title: sessionId, status: 'active', nextApprovalMode: 'manual',
		chats: [{
			threadId: sessionId, origin: { type: 'root' }, status: 'active',
			management: waitingSince === undefined ? undefined : { status: 'needsInput', statusChangedAtUnixMs: waitingSince },
		}],
	}));
	let sessions = [createSession('first', 1)];
	const pullRequest = URI.parse('https://github.com/owner/repo/pull/1');
	let headCommit = 'first-head';
	const legacyIgnore = JSON.stringify(['ci', [JSON.stringify([pullRequest.toString(), headCommit])]]);
	storage.store('sessions.blockedIndicator.ignoredOccurrences', JSON.stringify([['first', legacyIgnore]]), StorageScope.PROFILE, StorageTarget.MACHINE);
	const createIndicator = (): BlockedSessionsIndicatorModel => new BlockedSessionsIndicatorModel(
		{ ...testSessionLookup, get sessions() { return sessions; }, onDidChange: catalogChanged.event } as unknown as ISessionsManagementService,
		{ ...testSessionPanes({ grid: () => ({ visibleSelections: [] }) }) } as unknown as ISessionsService,
		{
			onDidChange: Event.None,
			getSessionPullRequests: (id: string) => id === 'first' ? [{
				uri: pullRequest, headCommit, state: 'open', status: { hasFailingChecks: true },
			}] as IResolvedSessionPullRequest[] : [],
		} as unknown as IGitHubService,
		storage,
	);
	const indicator = createIndicator();
	using services = new InstantiationService();
	using configuration = new TestConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IHoverService, { setupHover: () => toDisposable(() => { }) } as unknown as IHoverService);
	services.registerInstance(ISessionSummaryHoverService, services.createInstance(SessionSummaryHoverService));
	services.registerInstance(IChatService, {
		onDidChangeInteractionOffer: Event.None, getInteractionOffer: () => undefined,
		subscribeThread: async () => { }, unsubscribeThread: async () => { },
	} as unknown as IChatService);
	const openList = (fixes?: BlockedSessionsCIFixModel) => showBlockedSessionsList(contextViews, navigation, indicator,
		fixes, notifications, anchor, () => opened.push('all'), services);
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using single = openList();
		document.querySelector<HTMLButtonElement>('.ash-blocked-row button')!.click();
		assert.deepEqual(opened, []);
		assert.equal(document.querySelector('.ash-blocked-sessions'), null);
		const singleNotice = notifications.model.getNotifications().at(-1);
		assert.equal(singleNotice?.message, '已忽略 1 条会话提醒。');
		assert.deepEqual(indicator.blockedSessions.get(), []);
		sessions = [createSession('first')];
		catalogChanged.fire();
		// Resolving the input leaves the legacy CI dismissal in effect, including in a fresh model.
		assert.deepEqual(createIndicator().blockedSessions.get(), []);

		sessions = [createSession('first', 1)];
		catalogChanged.fire();
		const undoSingle = singleNotice?.actions?.primary?.[0];
		assert.equal(undoSingle?.label, '撤销');
		await undoSingle?.run();
		assert.deepEqual(indicator.blockedSessions.get().map(alert => alert.reason), [BlockedSessionReason.NeedsInput]);

		sessions = [createSession('first'), createSession('second', 2)];
		headCommit = 'second-head';
		catalogChanged.fire();
		{
			using chatList = openList();
			assert.equal(document.querySelectorAll('.ash-blocked-header button').length, 2);
			const search = document.querySelector<HTMLInputElement>('.ash-blocked-sessions input')!;
			assert.equal(document.activeElement, search);
			const list = document.querySelector<HTMLElement>('.ash-blocked-sessions [role="listbox"]')!;
			press(search, 'ArrowDown');
			press(list, 'ArrowDown');
			const focused = list.querySelector('.focused');
			catalogChanged.fire();
			assert.equal(list.querySelector('.focused'), focused);
			assert.equal(focused?.getAttribute('data-list-id'), 'second');
			press(list, 'Enter', true);
			assert.deepEqual(opened, ['side-second']);
		}
		{
			anchor.focus();
			using filtered = openList();
			const search = document.querySelector<HTMLInputElement>('.ash-blocked-sessions input')!;
			search.value = 'second';
			search.dispatchEvent(new browser.window.Event('input'));
			assert.equal(document.querySelectorAll('.ash-blocked-row').length, 1);
			press(search, 'Escape');
			assert.equal(document.querySelectorAll('.ash-blocked-row').length, 2);
			press(search, 'Escape');
			assert.equal(document.querySelector('.ash-blocked-sessions'), null);
		}
		assert.deepEqual(indicator.blockedSessions.get().map(alert => alert.reason), [BlockedSessionReason.FailingCI, BlockedSessionReason.NeedsInput]);
		const repaired: string[] = [];
		const fixes = {
			fixAll: async (items: readonly IBlockedSession[]) => { repaired.push(...items.map(item => item.session.sessionId)); },
		} as unknown as BlockedSessionsCIFixModel;
		{
			using repair = openList(fixes);
			const actions = document.querySelectorAll<HTMLButtonElement>('.ash-blocked-fix:not([hidden])');
			assert.equal(actions.length, 1);
			actions[0]!.click();
			assert.deepEqual(repaired, ['first']);
			assert.deepEqual(opened, ['side-second']);
		}
		{
			using showAll = openList();
			document.querySelector<HTMLButtonElement>('.ash-blocked-header button')!.click();
			assert.deepEqual(opened, ['side-second', 'all']);
		}
		using codeList = openList(fixes);
		assert.equal(document.querySelectorAll('.ash-blocked-header button').length, 3);
		document.querySelector<HTMLButtonElement>('.ash-blocked-header button:last-child')!.click();
		assert.deepEqual(indicator.blockedSessions.get(), []);
		const batchNotice = notifications.model.getNotifications().at(-1);
		assert.equal(batchNotice?.message, '已忽略 2 条会话提醒。');
		await batchNotice?.actions?.primary?.[0]?.run();
		assert.deepEqual(indicator.blockedSessions.get().map(alert => alert.reason), [BlockedSessionReason.FailingCI, BlockedSessionReason.NeedsInput]);

		headCommit = 'first-head';
		catalogChanged.fire();
		assert.deepEqual(indicator.blockedSessions.get().map(alert => alert.reason), [BlockedSessionReason.NeedsInput]);
	} finally {
		resetNlsResolver();
	}
});

test('Sessions titlebar initializes localized actions and closes the application menu before refreshing or disposal', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent']);
	using changed = new Emitter<void>();
	using contextKeys = new ContextKeyService();
	contextKeys.setContext('sessions.desktopCode', true);
	using services = new InstantiationService();
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	const menus = new MenuService(commands, contextKeys);
	using resources = new DisposableStore();
	using fileCommand = MenusRegistry.appendMenuItem(Menus.MenubarFileMenu, { command: { id: 'test.sessions.titlebar', title: 'Test command' } });
	using fileMenu = MenusRegistry.appendMenuItem(Menus.MenubarMainMenu, { title: 'File', submenu: Menus.MenubarFileMenu });
	const contextMenus: IContextMenuService = {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom' as const,
		onDidShowContextMenu: Event.None,
		onDidHideContextMenu: Event.None,
		showContextMenu() { assert.fail('The application menu is owned by MenuBar'); },
		hideContextMenu() { },
	};
	const sessions: ISessionsService = {
		setChatSource() { },
		async openNewChatInSession() { },
		async clearChat() { throw new Error('Unexpected clear'); },
		gridHost: { _serviceBrand: undefined, kind: 'mainWindow', content: constObservable({ kind: 'empty' } as const), id: 'test', selection: constObservable(undefined), session: constObservable(undefined), chat: constObservable(undefined), chatResource: constObservable(undefined) },
		activePane: constObservable(undefined), panes: constObservable([]),
		chatSelection: constObservable(undefined), ...testSessionPanes({ compact: () => undefined, grid: () => { return { visibleSelections: [], activeSelection: undefined }; }, visible: () => ([]), code: () => (undefined) }), async restoreChatSelection() { },
		openChatDraft() { }, recoverMissingThread: () => false, selectChatThread() { }, setChatModelPreference() { },
		navigationRevision: 0,
		getLastViewedAt: () => undefined,
		markVisibleThreadViewed() { },

		async openThread() { },
		onDidChange: changed.event,


		canNavigateBack: false,
		canNavigateForward: false, recentSessions: [], editingDraftId: constObservable(undefined),
		async initialize() { },
		async openSession() { },
		async openUntitledSession() { },
		openNewSession() { throw new Error('This scenario does not create sessions'); },
		activateSelection() { },
		closeVisibleSelection() { },
		discardUnusedDraft() { },
		async reopenLastClosedItem() { },
		recordEntryNavigation() { },
		async openPreviousSession() { },
		async openNextSession() { },
	};
	using configuration = new TestConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	using contextViews = new BrowserContextViewService(browser.window.document.body);
	using hovers = new HoverService(configuration, contextViews, contextMenus);
	services.registerInstance(IHoverService, hovers);
	setNlsResolver((bundle, key, fallback) => {
		if (bundle === 'ash.regions' && key === 'applicationMenu') { return '应用程序菜单'; }
		if (bundle === 'ash.regions' && key === 'titleBarLeftActions') { return '标题栏左侧操作'; }
		if (key === 'sessions.navigation.hideSidebar') { return '隐藏侧栏'; }
		return fallback;
	});
	await import('../../browser/layoutActions.js');
	services.registerInstance(IMenuService, menus);
	services.registerInstance(IContextMenuService, contextMenus);
	services.registerInstance(IContextKeyService, contextKeys);
	const titlebar = registerTestTitlebarServices(registerTestComponentServices(services)).createInstance(TitlebarPart, browser.window.document.body, 'application-menu');
	const parts = new Map<SessionsPartId, Part>(sessionsPartIds.map(id => [id, id === 'titlebar' ? titlebar : resources.add(new TestPart(browser.window.document.body, id))]));
	const editorServices = resources.add(registerTestComponentServices(createTestEditorServices(undefined, undefined, browser.window.document), browser.window.document));
	const hosts = resources.add(createDesktopEditorTestServices(editorServices, {}, browser.window.document));
	parts.set('editor', hosts.mainPart);
	using layout = createLayout(browser.window.document.body, parts, { initialDimension: new Dimension(1_200, 800) }, services.createChild());
	IsSessionsWindowContext.bindTo(contextKeys).set(true);
	services.registerInstance(IAgentWorkbenchLayoutService, layout);
	using actions = new DisposableStore();
	actions.add(bindSessionsLayoutContextKeys(layout, contextKeys));
	actions.add(registerSessionSelectionActions(sessions, contextKeys, layout, constObservable(false)));
	const menuButton = (): HTMLButtonElement => titlebar.domNode.querySelector<HTMLButtonElement>('[data-action-id="ash.applicationMenu"] button')!;
	const openMenus = (): number => browser.window.document.querySelectorAll('.ash-context-view [role="menu"]').length;
	const modeHost = titlebar.domNode.querySelector<HTMLElement>('.ash-sessions-window-mode')!;
	const chatMode = modeHost.querySelector<HTMLButtonElement>('button')!;
	try {
		const centerLeft = titlebar.domNode.querySelector<HTMLElement>('.ash-sessions-titlebar-center-left')!;
		assert.equal(centerLeft.hidden, true);
		{
			const command = { id: 'test.sessions.titlebarPage', title: 'Test page' };
			class PageViewItem extends ButtonActionViewItem {
				override render(container: HTMLElement): void {
					super.render(container);
					this.button.element.dataset.pageTitle = 'true';
				}
			}
			using presentation = services.get(IActionViewItemService).register(Menus.TitleBarCenterLeft, command.id,
				(action, options) => new PageViewItem(action, options));
			using entry = MenusRegistry.appendMenuItem(Menus.TitleBarCenterLeft, { command, when: ContextKeyExpr.has('test.pageVisible') });
			contextKeys.setContext('test.pageVisible', true);
			assert.equal(centerLeft.hidden, false);
			assert.equal(centerLeft.querySelector('button[data-page-title]')?.textContent, 'Test page');
			contextKeys.removeContext('test.pageVisible');
			assert.equal(centerLeft.hidden, true);
			assert.equal(centerLeft.querySelector('button'), null);
		}
		assert.equal(modeHost.hidden, false);
		menuButton().click();
		assert.equal(menuButton().getAttribute('aria-expanded'), 'true');
		changed.fire();
		assert.equal(openMenus(), 1, 'Unchanged session state must keep the application menu open');
		assert.equal(menuButton().getAttribute('aria-expanded'), 'true');
		layout.hidePart('sidebar');
		assert.equal(openMenus(), 0);
		assert.equal(menuButton().getAttribute('aria-expanded'), 'false');
		assert.equal(modeHost.hidden, true);
		layout.showPart('sidebar');
		assert.equal(modeHost.hidden, false);
		assert.equal(modeHost.querySelector('button'), chatMode, 'Expanding retains the workspace controls');
		chatMode.focus();
		layout.hidePart('sidebar');
		assert.equal(modeHost.hidden, true);
		assert.equal(browser.window.document.activeElement, titlebar.domNode.querySelector('[data-action-id="ash.sessions.toggleSidebar"] button'));
		layout.showPart('sidebar');
		menuButton().click();

		assert.equal(openMenus(), 1);
		assert.deepEqual([...titlebar.domNode.querySelectorAll('button')].map(button => button.getAttribute('aria-label')), ['应用程序菜单', '隐藏侧栏', 'Back', 'Forward', 'Ash', 'Code']);
		assert.equal(titlebar.domNode.querySelector('[role="toolbar"]')?.getAttribute('aria-label'), '标题栏左侧操作');
		const modalVisible = EditorPartModalVisibleContext.bindTo(contextKeys);
		modalVisible.set(true);
		assert.ok(titlebar.domNode.querySelector('[data-action-id="ash.applicationMenu"] button'));
		modalVisible.reset();
		assert.equal(openMenus(), 1);
		titlebar.dispose();
		assert.equal(openMenus(), 0);
		using systemMenuTitlebar = registerTestComponentServices(services).createInstance(TitlebarPart, browser.window.document.body, 'actions-only');
		assert.deepEqual([...systemMenuTitlebar.domNode.querySelectorAll('button')].map(button => button.getAttribute('aria-label')), ['隐藏侧栏', 'Back', 'Forward', 'Ash', 'Code']);
		const sidebarToggle = systemMenuTitlebar.domNode.querySelector<HTMLButtonElement>('[data-action-id="ash.sessions.toggleSidebar"] button')!;
		sidebarToggle.click();
		assert.equal(systemMenuTitlebar.domNode.querySelector('[data-action-id="ash.sessions.toggleSidebar"] button')!.getAttribute('aria-pressed'), 'false');
		systemMenuTitlebar.dispose();
		using collapsedTitlebar = registerTestComponentServices(services).createInstance(TitlebarPart, browser.window.document.body, 'actions-only');
		assert.equal(collapsedTitlebar.domNode.querySelector<HTMLElement>('.ash-sessions-window-mode')!.hidden, true, 'A titlebar created with a collapsed sidebar starts without workspace controls');
		collapsedTitlebar.dispose();
		actions.dispose();
		assert.equal(changed.hasListeners(), false);
		layout.dispose();
		resources.dispose();
		hovers.dispose();
		contextViews.dispose();
		assert.equal(browser.window.document.body.childElementCount, 0);
	} finally {
		actions.dispose();
		titlebar.dispose();
		layout.dispose();
		resources.dispose();
		resetNlsResolver();
		browser.window.close();
	}
});

const layoutTestResources = new DisposableStore();
suiteTeardown(() => layoutTestResources.dispose());

test('Sessions layout follows titlebar constraints for content and overlay offsets', () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	using browserLifetime = toDisposable(() => browser.window.close());
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement']);
	using resources = new DisposableStore();
	class ResizableTitlebar extends TestPart {
		private height = 35;
		override get minimumHeight(): number { return this.height; }
		override get maximumHeight(): number { return this.height; }
		setHeight(height: number): void {
			this.height = height;
			this.notifyConstraintsChanged();
		}
	}
	const titlebar = resources.add(new ResizableTitlebar(browser.window.document.body, 'titlebar'));
	const parts = new Map<SessionsPartId, Part>(sessionsPartIds.map(id => [id, id === 'titlebar' ? titlebar : resources.add(new TestPart(browser.window.document.body, id))]));
	const editorServices = resources.add(registerTestComponentServices(createTestEditorServices(undefined, undefined, browser.window.document), browser.window.document));
	parts.set('editor', resources.add(editorServices.createInstance(DesktopMainEditorPart, browser.window.document.body, {})));
	using layout = createLayout(browser.window.document.body, parts, { initialDimension: new Dimension(1_200, 800) });
	layout.layout(new Dimension(1_200, 800));
	for (const height of [48, 40, 35, 48]) {
		titlebar.setHeight(height);
		assert.equal(layout.getPartSize('titlebar').height, height);
		assert.equal(layout.mainContainerOffset.top, height);
		assert.equal(layout.getPartSize('sessions').height, 800);
		assert.equal(layout.domNode.style.getPropertyValue('--ash-sessions-titlebar-height'), `${height}px`);
		assert.equal(parts.get('sidebar')!.domNode.parentElement!.style.paddingTop, `${height}px`);
	}
});

function createLayout(container: HTMLElement, parts: ReadonlyMap<SessionsPartId, Part>, options: import('../../browser/desktopWorkbench.js').SessionsWorkbenchLayoutOptions & { storageService?: import('../../../platform/storage/common/storage.js').IStorageService; } = {}, services = layoutTestResources.add(new InstantiationService())): import('../../browser/desktopWorkbench.js').DesktopWorkbenchLayout {
	const ownedStorage = options.storageService ? undefined : layoutTestResources.add(new BrowserStorageService({ ownerWindow: container.ownerDocument.defaultView!, workspaceId: 'sessions', flushInterval: 0, onError: () => { } }));
	const storage = options.storageService ?? ownedStorage!;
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
