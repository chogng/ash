import { registerTestEditorWindowNavigation } from '../../../../../workbench/contrib/sessions/test/browser/testEditorWindowNavigation.js';
import { copyChat, copySession, createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { SessionsProvider } from '../../../../../workbench/contrib/sessions/common/providerSessionCatalog.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionProviderScopeService } from '../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IProfileStorageService } from '../../../../../platform/storage/common/profileStorageService.js';
import type { IActionPromptOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILogService, NullLoggerService } from '../../../../../platform/log/common/log.js';
import { getActiveArtifactBinding, saveArtifactSessionBinding } from '../../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { BrowserCloudHostService } from '../../../../../platform/cloud/browser/browserCloudHostService.js';
import { ICloudService } from '../../../../services/cloud/browser/cloud.js';
import { CloudService } from '../../../cloud/browser/cloudService.js';
import { IShareLinkService } from '../../../share/browser/share.js';
import { ShareLinkService } from '../../../share/browser/shareLinkService.js';
import { ArtifactSessionBindings } from '../../../artifact/browser/artifactSessionBindings.js';
import { reviewSessionDeletion } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsActions.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { readNewChatDraftState, writeNewChatDraftState } from '../../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { IWorkingCopyService } from '../../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { IProjectService, type Project } from '../../../../../platform/projects/common/projectService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { ISessionGroupsService, SessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { resetNlsResolver } from '../../../../../nls.js';
import { ChatSessionArchiveActionWordingSettingId } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ISessionDraftsService, SessionDraftsService } from '../../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { NotificationService } from '../../../../../workbench/services/notification/common/notificationService.js';
import { URI } from '../../../../../base/common/uri.js';
import { createDisconnectedRendererApi } from '../../../../../workbench/browser/rendererApi.js';
import { IDialogService, type IConfirmationDialogResult, type IInputDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { IAgentSessionActionsService, IAgentSessionsService, ISessionArtifactActions } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { BrowserLayoutService, ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IQuickInputService, type IQuickPick, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { IChatService } from '../../../../../workbench/services/chat/common/chatService.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { NEW_CHAT_COMMAND_ID, SHOW_CHAT_HISTORY_COMMAND_ID } from '../../../../../workbench/contrib/chat/common/chat.js';
import { IChatSessionNavigationService } from '../../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { initializeTestLocalization } from '../../../../../workbench/services/localization/test/common/localizationTestUtils.js';
import '../../../../../workbench/contrib/chat/browser/chat.shared.contribution.js';
import '../../../../../workbench/contrib/sessions/browser/sessionsActions.contribution.js';
import '../../../../../workbench/contrib/sessions/browser/editorWindow/editorWindowSessions.contribution.js';
import '../../../../../workbench/contrib/chat/browser/chat.contribution.js';
import { TestSessionsManagementService as SessionsManagementService } from '../../../../services/sessions/test/browser/testSessionsManagementService.js';
import type { IActiveSessionThread, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { SessionActionsService } from '../../../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import type { ChatListSnapshot, IChatListCatalog } from '../../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';

class Provider extends SessionsProvider implements ISessionsProvider {
	readonly id = 'test-provider';
	readonly label = 'Test provider';
	readonly order = 0;
	readonly onDidChangeCatalog = Event.None;
	readonly onDidChangeSession = Event.None;
	items: ISession[] = [session('first'), session('second')];
	readonly created: string[] = [];
	readonly archived: string[] = [];
	readonly restored: string[] = [];
	async list() { return this.items; }
	async listAgents(): ReturnType<ISessionsProvider['listAgents']> { return []; }
	async readCatalog(id: string) { return this.items.find(session => session.sessionId === id); }
	async subscribe(value: ISession) { return copySession(value, { agentTree: [] }); }
	async unsubscribe() { }
	currentWorkspace() { return { type: 'current' as const }; }
	async create(title: string): Promise<IActiveSessionThread> {
		const value = copySession(session(`created-${this.created.length}`), { title });
		this.created.push(value.sessionId);
		this.items.push(value);
		return { session: value, threadId: value.chats.get()[0]!.threadId };
	}
	async setModel() { }
	async renameSession(value: ISession, title: string): Promise<ISession> { const renamed = copySession(value, { title }); this.items = this.items.map(item => item.sessionId === value.sessionId ? renamed : item); return renamed; }
	async deleteSession(value: ISession): Promise<void> { this.items = this.items.filter(item => item.sessionId !== value.sessionId); }

	async archiveSession(value: ISession): Promise<ISession> {
		this.archived.push(value.sessionId);
		return this.replace(copySession(value, { status: 'archived', chats: value.chats.get().map(chat => copyChat(chat, { status: 'archived' })) }));
	}
	async unarchiveSession(value: ISession): Promise<ISession> {
		this.restored.push(value.sessionId);
		return this.replace(copySession(value, { status: 'active', chats: value.chats.get().map(chat => copyChat(chat, { status: chat.origin.get().type === 'root' ? 'active' : 'archived' })) }));
	}
	async stop(value: ISession) { return this.archiveSession(value); }
	async interrupt() { }
	private replace(value: ISession) { this.items = this.items.map(item => item.sessionId === value.sessionId ? value : item); return value; }
}

function session(id: string): ISession {
	return createSession({ sessionId: id, title: id, status: 'active', nextApprovalMode: 'manual', chats: [{ threadId: `${id}-root`, origin: { type: 'root' }, status: 'active' }] });
}

async function fixture(wording: 'archive' | 'done', archived = false, catalog?: IChatListCatalog) {
	const resources = new DisposableStore();
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	dom.window.HTMLElement.prototype.scrollTo = () => { };
	resources.add(toDisposable(() => dom.window.close()));
	const services = resources.add(new InstantiationService());
	services.registerInstance(IContextKeyService, resources.add(new ContextKeyService()));
	const storage = resources.add(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'session-actions', flushInterval: 0 }));
	services.registerInstance(IStorageService, storage);
	const provider = new Provider();
	if (archived) provider.items[0] = copySession(provider.items[0]!, { status: 'archived', chats: provider.items[0]!.chats.get().map(chat => copyChat(chat, { status: 'archived' })) });
	const sessions = resources.add(new SessionsManagementService(provider));
	await sessions.initialize();
	const configuration = resources.add(new WorkbenchConfigurationService({ source: JSON.stringify({ [ChatSessionArchiveActionWordingSettingId]: wording }) }));
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_options, run) => run({ report() { } }) });
	services.registerInstance(ISessionsManagementService, sessions);
	const opened: string[] = [];
	services.registerInstance(IChatSessionNavigationService, {
		_serviceBrand: undefined,
		createNewConversation: () => { throw new Error('Unexpected draft creation'); },
		revision: 0,
		getConversations: () => [], appendToActiveDraft: () => { }, captureActiveDraft: async () => undefined,
		startVoiceConversation: async () => { throw new Error('Voice is outside this archive fixture'); },
		getActiveConversation: () => sessions.activeUntitledSession ? undefined : sessions.active && { sessionId: sessions.active.session.sessionId, threadId: sessions.active.threadId },
		openConversation: async (sessionId, threadId) => { opened.push(`${sessionId}/${threadId}`); await sessions.openThread(sessionId, threadId); },
	});
	const layout = resources.add(new BrowserLayoutService({ root: dom.window.document.body }));
	services.registerInstance(ILayoutService, layout);
	const quickInput = resources.add(new TestQuickInputService({ container: layout.mainContainer, layoutService: layout, instantiationService: services }));
	services.registerInstance(IQuickInputService, quickInput);
	const errors: string[] = [];
	const notifications = resources.add(new NotificationService(storage));
	services.registerInstance(INotificationService, notifications);
	resources.add(notifications.model.onDidAdd(item => {
		if (item.severity === Severity.Error) errors.push(item.message);
	}));
	services.registerSingleton(ISessionSectionOrderService, () => services.createInstance(SessionSectionOrderService));
	services.registerSingleton(ISessionGroupsService, () => services.createInstance(SessionGroupsService));
	const commands = resources.add(new CommandService(services));
	services.registerInstance(ICommandService, commands);
	const actionsDescriptor = getSingletonServiceDescriptors().find(([id]) => id === IAgentSessionActionsService)![1];
	services.registerSingleton(ISessionsListModelService, () => services.createInstance(SessionsListModelService));
	services.registerSingleton(IAgentSessionActionsService, () => catalog
		? services.createInstance(SessionActionsService, catalog) : services.createInstance(actionsDescriptor));
	return Object.assign(resources, { provider, sessions, services, commands, quickInput, opened, configuration, storage, notifications, errors, document: dom.window.document });
}

test('bulk deletion previews only local folders and forwards the artifact checkbox', async () => {
	const requests: string[][] = [];
	const storage = {
		readRetainedDirectories: async (ids: readonly string[]) => {
			requests.push([...ids]);
			return [{ reason: 'shared', path: '/private/shared' }];
		},
	} as unknown as IProfileStorageService;
	const dialogs = {
		confirm: async () => ({ confirmed: false }),
		prompt: async (options: IActionPromptOptions<boolean>) => {
			assert.equal(options.checkbox?.checked, false);
			assert.equal(options.buttons![1].label, 'Delete sessions');
			assert.match(options.detail ?? '', /shared/iu);
			return { result: await options.buttons![1].run({}), checkboxChecked: true };
		},
	} as unknown as IDialogService;
	const options = { message: 'Delete sessions?', checkbox: { label: 'Delete linked artifacts', checked: false } };
	const remote = 'ash-session:remote/first';
	assert.deepEqual(await reviewSessionDeletion(dialogs, options, storage, [remote]), { confirmed: false });
	assert.deepEqual(requests, []);
	const answer = await reviewSessionDeletion(dialogs, options, storage, ['first', remote, 'second']);
	assert.deepEqual(requests, [['first', 'second']]);
	assert.deepEqual(answer, { confirmed: true, checkboxChecked: true });
});

test('session deletion previews retained files and opening the folder leaves the session intact', async () => {
	using current = await fixture('archive', true);
	const opened: string[] = [];
	const requests: string[][] = [];
	current.services.registerInstance(IProfileStorageService, {
		readRetainedDirectories: async (ids: readonly string[]) => {
			requests.push([...ids]);
			return [{ reason: 'changes', path: '/private/dirty' }];
		},
		openWorktreeDirectory: async (path: string) => { opened.push(path); },
	} as unknown as IProfileStorageService);
	let button: number | undefined;
	let detail: string | undefined;
	current.services.registerInstance(IDialogService, {
		prompt: async (options: IActionPromptOptions<boolean>) => {
			detail = options.detail;
			assert.equal(options.buttons![1].label, 'Delete session');
			return { result: button === undefined ? undefined : await options.buttons![button].run({}) };
		},
	} as unknown as IDialogService);
	const remove = () => current.commands.executeCommand('agentSession.delete', 'first');
	await remove();
	assert.deepEqual(requests, [['first']]);
	assert.match(detail ?? '', /Settings → Worktrees/u);
	assert.match(detail ?? '', /\/private\/dirty/u);
	assert.equal(current.provider.items.length, 2);
	button = 0;
	await remove();
	assert.deepEqual(opened, ['/private/dirty']);
	assert.equal(current.provider.items.length, 2);
	button = 1;
	await remove();
	assert.deepEqual(current.provider.items.map(item => item.sessionId), ['second']);
});

async function historyFixture(wording: 'archive' | 'done', archived = true) {
	const current = await fixture(wording, archived);
	const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IAgentSessionsService)![1];
	current.services.registerSingleton(ISessionDraftsService, () => current.services.createInstance(SessionDraftsService, undefined, constObservable(false)));
	current.services.registerSingleton(IAgentSessionsService, () => current.services.createInstance(descriptor));

	current.services.registerInstance(IViewsService, { focusView: async () => true } as unknown as IViewsService);
	return current;
}

test('the existing New Chat action creates a draft without adding a peer to the selected Session', async () => {
	using current = await historyFixture('archive', false);
	using services = current.services.createChild();
	services.registerInstance(ISessionProviderScopeService, {} as ISessionProviderScopeService);
	services.registerInstance(IChatService, {} as IChatService);
	registerTestEditorWindowNavigation(services);
	using commands = new CommandService(services);
	const before = current.sessions.sessions.map(session => ({ id: session.sessionId, threads: session.chats.get().map(chat => chat.threadId) }));
	assert.equal(await commands.executeCommand(NEW_CHAT_COMMAND_ID), true);
	assert.equal(current.sessions.untitledSessions.length, 1);
	assert.equal(current.sessions.activeUntitledSession, current.sessions.untitledSessions[0]);
	assert.deepEqual(current.provider.created, []);
	assert.deepEqual(current.sessions.sessions.map(session => ({ id: session.sessionId, threads: session.chats.get().map(chat => chat.threadId) })), before);
});

test('Chat lifecycle actions belong to History and the Command Palette instead of the title menu', () => {
	const lifecycleIds = (menu: MenuId) => MenuRegistry.getMenuItems(menu)
		.flatMap(item => 'command' in item && ['agentSession.archive', 'agentSession.restore'].includes(item.command.id) ? [item.command.id] : []);
	assert.deepEqual(lifecycleIds(MenuId.ChatTitle), []);
	assert.deepEqual([...new Set(lifecycleIds(MenuId.CommandPalette))], ['agentSession.archive', 'agentSession.restore']);
});

test('Session actions use Archive wording by default', () => {
	using configuration = new WorkbenchConfigurationService();
	assert.equal(configuration.getValue(ChatSessionArchiveActionWordingSettingId), 'archive');
});

for (const locale of ['en', 'zh-CN']) {
	for (const wording of ['archive', 'done'] as const) {
		test(`Chat History restores the selected archived Session and preserves drafts (${locale} ${wording})`, async () => {
			initializeTestLocalization(locale);
			try {
				using current = await historyFixture(wording);
				const draft = current.sessions.createNewSession('Keep this draft').composer!;
				const history = current.commands.executeCommand(SHOW_CHAT_HISTORY_COMMAND_ID);
				const picker = await pickerFor(current.quickInput);
				const section = locale === 'en' ? wording === 'archive' ? 'Archived' : 'Done' : wording === 'archive' ? '已归档' : '已完成';
				const restore = locale === 'en' ? wording === 'archive' ? 'Unarchive' : 'Restore' : wording === 'archive' ? '取消归档' : '恢复';
				assert.equal(picker.items.at(-2)?.label, section);
				const item = picker.items.at(-1)! as IQuickPickItem;
				assert.equal(item.label, 'first');
				assert.deepEqual(item.buttons?.map(button => button.id), ['restore', 'more']);
				assert.equal(item.buttons?.[0]?.label, restore);
				assert.ok(item.detail?.includes(restore));
				picker.value = 'first';
				picker.activeItems = [item];
				picker.selectedItems = [item];
				picker.accept();
				await history;
				assert.deepEqual(current.provider.restored, ['first']);
				assert.deepEqual(current.opened, ['first/first-root']);
				assert.equal(current.sessions.sessions.find(session => session.sessionId === 'first')?.isArchived.get(), false);
				assert.ok(current.sessions.untitledSessions.includes(draft));
				assert.equal(current.quickInput.currentQuickInput, undefined);
				assert.deepEqual(current.errors, []);
			} finally { resetNlsResolver(); }
		});
	}
}

test('Chat History refreshes shared archive state without losing its search', async () => {
	using current = await historyFixture('archive', false);
	current.services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: true }) } as unknown as IDialogService);
	const history = current.commands.executeCommand(SHOW_CHAT_HISTORY_COMMAND_ID);
	const picker = await pickerFor(current.quickInput);
	picker.value = 'first';
	await current.commands.executeCommand('agentSession.archive', 'first');
	assert.equal(picker.value, 'first');
	assert.deepEqual(current.provider.archived, ['first']);
	const item = picker.items.at(-1)! as IQuickPickItem;
	assert.equal(item.label, 'first');
	assert.equal(item.buttons?.[0]?.id, 'restore');
	await current.commands.executeCommand('agentSession.restore', 'first');
	assert.equal(picker.value, 'first');
	assert.deepEqual(current.provider.restored, ['first']);
	assert.deepEqual(current.opened, ['first/first-root']);
	assert.equal(picker.items.some(item => item.label === 'Archived'), false);
	picker.hide();
	await history;
	assert.deepEqual(current.errors, []);
});

test('Chat History keeps a failed restoration searchable for retry', async () => {
	using current = await historyFixture('archive');
	const restore = current.provider.unarchiveSession.bind(current.provider);
	current.provider.unarchiveSession = async () => { throw new Error('Synthetic restore failure'); };
	const history = current.commands.executeCommand(SHOW_CHAT_HISTORY_COMMAND_ID);
	let picker = await pickerFor(current.quickInput);
	picker.value = 'first';
	picker.selectedItems = [picker.items.at(-1)! as IQuickPickItem];
	picker.accept();
	picker = await pickerFor(current.quickInput);
	assert.equal(picker.value, 'first');
	assert.deepEqual(current.errors, ['Error: Synthetic restore failure']);
	assert.deepEqual(current.opened, []);
	current.provider.unarchiveSession = restore;
	picker.selectedItems = [picker.items.at(-1)! as IQuickPickItem];
	picker.accept();
	await history;
	assert.deepEqual(current.opened, ['first/first-root']);
});

async function pickerFor(input: TestQuickInputService): Promise<IQuickPick<IQuickPickItem>> {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (input.currentQuickInput) return input.currentQuickInput as IQuickPick<IQuickPickItem>;
		await new Promise<void>(resolve => setTimeout(resolve, 0));
	}
	throw new Error('The archived-session picker did not open');
}

for (const locale of ['en', 'zh-CN']) {
	for (const wording of ['archive', 'done'] as const) {
		test(`Session lifecycle commands use ${locale} ${wording} wording and preserve drafts`, async () => {
			initializeTestLocalization(locale);
			try {
				using current = await fixture(wording);
				const { sessions, services, commands, provider, quickInput } = current;
				const labels: string[] = [];
				let confirmed = false;
				services.registerInstance(IDialogService, { confirm: async (options: { primaryButton: string; }) => { labels.push(options.primaryButton); return { confirmed }; } } as unknown as IDialogService);
				await commands.executeCommand('agentSession.archive');
				assert.deepEqual(provider.archived, []);
				confirmed = true;
				await commands.executeCommand('agentSession.archive');
				assert.deepEqual(provider.archived, ['first']);
				assert.equal(labels[0], locale === 'en' ? wording === 'archive' ? 'Archive' : 'Mark as Done' : wording === 'archive' ? '归档' : '标记为完成');
				const draft = sessions.createNewSession('Preserved draft').composer!;
				const restore = commands.executeCommand('agentSession.restore');
				const picker = await pickerFor(quickInput);
				assert.equal(picker.items[0]?.label, locale === 'en' ? wording === 'archive' ? 'Unarchive All' : 'Restore All' : wording === 'archive' ? '全部取消归档' : '全部恢复');
				picker.selectedItems = [picker.items[0] as IQuickPickItem];
				picker.accept();
				await restore;
				assert.deepEqual(provider.restored, ['first']);
				assert.equal(sessions.activeUntitledSession, draft);
				assert.deepEqual(current.opened, []);
				await commands.executeCommand('workbench.action.chat.archiveAllAgentSessions');
				assert.equal(sessions.untitledSessions[0], draft);
				assert.deepEqual(provider.archived, ['first', 'first', 'second']);
			} finally { resetNlsResolver(); }
		});
	}
}

test('Archive All continues after a provider failure and reports the localized result', async () => {
	initializeTestLocalization('zh-CN');
	try {
		using current = await fixture('archive');
		const { provider, sessions, commands, services } = current;
		services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: true }) } as unknown as IDialogService);
		const archive = provider.archiveSession.bind(provider);
		const groups = services.get(ISessionGroupsService);
		const group = await groups.createGroup('Review');
		await groups.move('second', group.sectionId);
		const failure = new Error('Provider refused to archive first');
		provider.archiveSession = async value => {
			if (value.sessionId === 'first') throw failure;
			return archive(value);
		};

		await assert.rejects(commands.executeCommand('workbench.action.chat.archiveAllAgentSessions'), {
			message: '已归档 1 个会话，共 2 个。',
			errors: [failure],
		});
		assert.deepEqual(provider.archived, ['second']);
		assert.deepEqual(sessions.sessions.map(({ sessionId, isArchived }) => ({ sessionId, status: isArchived.get() ? 'archived' : 'active' })), [
			{ sessionId: 'first', status: 'active' },
			{ sessionId: 'second', status: 'archived' },
		]);
		const notice = current.notifications.model.getNotifications().at(-1)!;
		assert.equal(notice.message, '已归档 1 个会话');
		assert.equal(notice.actions!.primary![0]!.label, '撤销');
		await notice.actions!.primary![0]!.run();
		assert.equal(current.notifications.model.get(notice.id), undefined);
		assert.deepEqual(provider.restored, ['second']);
		assert.deepEqual(groups.getGroups()[0]!.sessionIds, ['second']);
	} finally {
		resetNlsResolver();
	}
});

test('Archive All keeps at most three archives in flight and waits for every result', async () => {
	using current = await fixture('archive');
	const { provider, sessions, commands, services } = current;
	provider.items.push(session('third'), session('fourth'));
	await sessions.refresh();
	services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: true }) } as unknown as IDialogService);
	const release = new DeferredPromise<void>();
	const started = new DeferredPromise<void>();
	const archive = provider.archiveSession.bind(provider);
	let inFlight = 0;
	let maximum = 0;
	provider.archiveSession = async value => {
		inFlight++;
		maximum = Math.max(maximum, inFlight);
		if (inFlight === 3) void started.complete();
		try { await release.p; return await archive(value); }
		finally { inFlight--; }
	};
	const archiving = commands.executeCommand('workbench.action.chat.archiveAllAgentSessions');
	await started.p;
	assert.equal(inFlight, 3);
	assert.deepEqual(provider.archived, []);
	await release.complete();
	await archiving;
	assert.equal(maximum, 3);
	assert.equal(sessions.sessions.filter(item => item.isArchived.get() === true).length, 4);
});

test('restoring a selected archived Session opens its canonical root', async () => {
	using current = await fixture('done', true);
	const actions: string[] = [];
	using listener = current.sessions.onDidRunSessionAction(event => actions.push(event.action));
	const restore = current.commands.executeCommand('agentSession.restore');
	const picker = await pickerFor(current.quickInput);
	const item = picker.items.find(item => 'sessionId' in item)! as IQuickPickItem;
	picker.activeItems = [item];
	picker.selectedItems = [item];
	picker.accept();
	await restore;
	assert.deepEqual(actions, ['restored']);
	assert.deepEqual({ restored: current.provider.restored, opened: current.opened, status: current.sessions.sessions[0]?.isArchived.get() ? 'archived' : 'active' }, { restored: ['first'], opened: ['first/first-root'], status: 'active' });
});

test('an archive confirmation retains its original Session target across navigation', async () => {
	using current = await fixture('done');
	const pending = new DeferredPromise<IConfirmationDialogResult>();
	const presented = new DeferredPromise<void>();
	current.services.registerInstance(IDialogService, { confirm: async () => { await presented.complete(); return pending.p; } } as unknown as IDialogService);
	const archiving = current.commands.executeCommand('agentSession.archive', { sessionId: 'first', threadId: 'first-root' });
	await presented.p;
	current.sessions.selectThread('second', 'second-root');
	await pending.complete({ confirmed: true });
	await archiving;
	assert.deepEqual(current.provider.archived, ['first']);
	assert.equal(current.sessions.active?.session.sessionId, 'second');
});

test('closing a pending restore picker does not open a conversation after its response arrives', async () => {
	using current = await fixture('done', true);
	const pending = new DeferredPromise<void>();
	const presented = new DeferredPromise<void>();
	const restore = current.provider.unarchiveSession.bind(current.provider);
	current.provider.unarchiveSession = async value => { await presented.complete(); await pending.p; return restore(value); };
	const restoring = current.commands.executeCommand('agentSession.restore');
	const picker = await pickerFor(current.quickInput);
	const item = picker.items.find(item => 'sessionId' in item)! as IQuickPickItem;
	picker.activeItems = [item];
	picker.selectedItems = [item];
	picker.accept();
	await presented.p;
	picker.hide();
	await pending.complete();
	await restoring;
	assert.deepEqual({ restored: current.provider.restored, opened: current.opened }, { restored: ['first'], opened: [] });
});

test('Session action wording rejects unsupported persisted values', async () => {
	using current = await fixture('done');
	await assert.rejects(current.configuration.updateValue(ChatSessionArchiveActionWordingSettingId, 'invalid'), /Choose Archive or Mark as Done/u);
	assert.equal(current.configuration.getValue(ChatSessionArchiveActionWordingSettingId), 'done');
});


for (const locale of ['en', 'zh-CN']) {
	test(`deletion captures its target, requires confirmation and preserves other sessions and drafts (${locale})`, async () => {
		initializeTestLocalization(locale);
		try {
			using current = await fixture('archive', true);
			const draft = current.sessions.createNewSession('Unsent work').composer!;
			let confirmed = false;
			let calls = 0;
			current.services.registerInstance(IDialogService, {
				confirm: async (options: { primaryButton: string; }) => {
					calls++;
					assert.equal(options.primaryButton, locale === 'zh-CN' ? '永久删除' : 'Delete permanently');
					return { confirmed };
				}
			} as unknown as IDialogService);
			await current.commands.executeCommand('agentSession.delete', 'first');
			assert.deepEqual(current.provider.items.map(session => session.sessionId), ['first', 'second']);
			confirmed = true;
			await current.commands.executeCommand('agentSession.delete', 'first');
			assert.deepEqual(current.sessions.sessions.map(session => session.sessionId), ['second']);
			assert.deepEqual(current.sessions.untitledSessions.map(session => session.untitledSessionId), [draft.untitledSessionId]);
			assert.equal(current.sessions.activeUntitledSession?.untitledSessionId, draft.untitledSessionId);
			assert.equal(calls, 2);
			confirmed = false;
			await current.commands.executeCommand('agentSession.delete', 'second');
			assert.equal(calls, 3);
			assert.deepEqual(current.provider.archived, [], 'cancelling delete must not archive an active chat');
			confirmed = true;
			await current.commands.executeCommand('agentSession.delete', 'second');
			assert.deepEqual(current.provider.archived, [], 'the provider owns the lifecycle of a deleted session');
			assert.deepEqual(current.sessions.sessions, []);
			assert.equal(current.sessions.activeUntitledSession?.untitledSessionId, draft.untitledSessionId);
		} finally { resetNlsResolver(); }
	});
}

test('closing the archived-deletion picker keeps the catalog and never opens a confirmation', async () => {
	using current = await fixture('archive', true);
	current.services.registerInstance(IDialogService, { confirm: async () => { throw new Error('Unexpected confirmation'); } } as unknown as IDialogService);
	const deletion = current.commands.executeCommand('agentSession.delete');
	const picker = await pickerFor(current.quickInput);
	assert.deepEqual(picker.items.map(item => item.label), ['first']);
	picker.hide();
	await deletion;
	assert.deepEqual(current.sessions.sessions.map(session => session.sessionId), ['first', 'second']);
});

test('catalog deletion rejects a stale account identity and delegates a confirmed current target', async () => {
	const deleted: string[] = [];
	const entry = {
		id: 'conversation', preferenceKey: 'current-account:conversation', title: 'Current chat', selected: false,
		defaultIcon: Lxicon.chatSession, open: async () => { }, remove: async () => { deleted.push('current-account'); },
	};
	const snapshot = observableValue<ChatListSnapshot>('catalog', { entries: [entry] });
	using current = await fixture('archive', false, { _serviceBrand: undefined, sources: [{ snapshot }], attach: () => Disposable.None });
	let confirmations = 0;
	current.services.registerInstance(IDialogService, {
		confirm: async () => { confirmations++; return { confirmed: true }; },
	} as unknown as IDialogService);
	await assert.rejects(current.commands.executeCommand('agentSession.delete', { catalogId: entry.id, preferenceKey: 'previous-account:conversation' }));
	assert.equal(confirmations, 0);
	assert.deepEqual(deleted, []);
	await current.commands.executeCommand('agentSession.delete', { catalogId: entry.id, preferenceKey: entry.preferenceKey });
	assert.equal(confirmations, 1);
	assert.deepEqual(deleted, ['current-account']);
	assert.deepEqual(current.provider.items.map(session => session.sessionId), ['first', 'second']);
});


test('Session naming retains its captured Session across navigation and cancellation writes nothing', async () => {
	using current = await fixture('archive');
	const pending = new DeferredPromise<string | undefined>();
	let requested = false;
	current.quickInput.input = async options => { requested = true; assert.equal(options?.value, 'first'); return pending.p; };
	const naming = current.commands.executeCommand('agentSession.rename', 'first');
	for (let attempt = 0; !requested && attempt < 100; attempt++) await new Promise<void>(resolve => setTimeout(resolve, 0));
	assert.equal(requested, true);
	current.sessions.selectThread('second', 'second-root');
	pending.complete('A deliberate name');
	await naming;
	assert.deepEqual(current.sessions.sessions.map(session => [session.sessionId, session.title.get()]), [['first', 'A deliberate name'], ['second', 'second']]);
	assert.equal(current.sessions.active?.session.sessionId, 'second');
	current.quickInput.input = async () => undefined;
	await current.commands.executeCommand('agentSession.rename', 'first');
	assert.equal(current.sessions.sessions[0]?.title.get(), 'A deliberate name');
});


test('a folder project reuses an existing project and switches the working folder after confirmation', async () => {
	using current = await fixture('archive');
	const folder = URI.file('/selected');
	const project: Project = {
		id: 'existing', revision: 3, name: 'Existing', archived: false, sessionCount: 0, sessionIds: [],
		description: '', materials: [{ kind: 'folder', name: 'selected', resource: folder }],
	};
	const linked: string[] = [];
	const bound: [string, string | null][] = [];
	current.services.registerInstance(IProjectService, {
		...createDisconnectedRendererApi().projects,
		list: async () => [project], read: async () => project,
		addSession: async (destination, id) => { assert.equal(destination.id, project.id); linked.push(id); return destination; },
	});
	let confirmed = false;
	current.services.registerInstance(IDialogService, { confirm: async () => ({ confirmed }) } as unknown as IDialogService);
	current.services.registerInstance(IWorkingCopyService, { dirtyWorkingCopies: [{ resource: URI.file('/checkout/dirty') }] } as unknown as IWorkingCopyService);
	current.sessions.canChangeDirectory = () => true;
	current.sessions.changeDirectory = async (id, root) => { bound.push([id, root]); };
	const add = async (id: string, cancel = false) => {
		const action = current.commands.executeCommand('agentSession.addToProject', id);
		const picker = await pickerFor(current.quickInput);
		assert.deepEqual(picker.items.map(item => item.label), ['Existing', 'New project']);
		if (cancel) picker.hide();
		else {
			picker.activeItems = [picker.items[0] as IQuickPickItem];
			picker.accept();
		}
		await action;
	};
	await add('first', true);
	assert.deepEqual(linked, []);
	await add('first');
	current.provider.items[1] = copySession(current.provider.items[1]!, { workspace: { authorityId: 'local', root: '/checkout' } });
	await current.sessions.refresh();
	await add('second');
	assert.deepEqual(linked, ['first']);
	confirmed = true;
	await add('second');
	assert.deepEqual(linked, ['first', 'second']);
	assert.deepEqual(bound, [['first', folder.fsPath], ['second', folder.fsPath]]);
});

test('a conversation can create a folderless project with an empty catalog', async () => {
	using current = await fixture('archive');
	let created: Project | undefined;
	const added: string[] = [];
	current.services.registerInstance(IProjectService, {
		...createDisconnectedRendererApi().projects, list: async () => [],
		create: async (id, name, description, materials) => created = { id, name, description, materials, archived: false, revision: 1, sessionCount: 0, sessionIds: [] },
		read: async () => created!,
		addSession: async (value, id) => { added.push(id); return value; },
	});
	using create = CommandsRegistry.register('sessions.createProject', async accessor => {
		const project = await accessor.get(IProjectService).create('research', 'Research', '', []);
		return { projectId: project.id };
	});
	const action = current.commands.executeCommand('agentSession.addToProject', 'second');
	const picker = await pickerFor(current.quickInput);
	assert.equal((picker.items[0] as IQuickPickItem).label, 'New project');
	picker.activeItems = [picker.items[0] as IQuickPickItem];
	picker.accept();
	await action;
	assert.equal(created?.name, 'Research');
	assert.deepEqual(created?.materials, []);
	assert.deepEqual(added, ['second']);
});

test('sidebar destination commands act on the captured chat and reread the project revision', async () => {
	using current = await fixture('archive');
	AgentWindowModeContext.bindTo(current.services.get(IContextKeyService)).set('code');
	const added: unknown[] = [];

	const projectRequests: unknown[][] = [];
	const project: Project = { id: 'project', name: 'Test project', revision: 9, archived: false, description: '', materials: [], sessionIds: [], createdAtMs: 1, updatedAtMs: 1, sessionCount: 0 };
	current.services.registerInstance(IProjectService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		list: async (...args) => { projectRequests.push(args); return [{ ...project, revision: 1 }]; },
		read: async (...args) => { projectRequests.push(args); return project; },
		addSession: async (value, id) => { added.push([value.revision, id]); return { ...value, sessionIds: [id] }; },
		moveSession: async () => { throw new Error('Unexpected project membership transfer'); },
		moveExternalConversation: async () => { throw new Error('Unexpected conversation membership transfer'); },
		setAppearance: async () => { throw new Error('Unexpected project appearance update'); },
		create: async () => { throw new Error('Unexpected project creation'); }, update: async () => { throw new Error('Unexpected project edit'); },
		archive: async () => { throw new Error('Unexpected project archive'); }, restore: async () => { throw new Error('Unexpected project restore'); }, remove: async () => { throw new Error('Unexpected project deletion'); },
	});
	const groups = current.services.get(ISessionGroupsService);
	await groups.createGroup('Test group');
	const projectAction = current.commands.executeCommand('agentSession.addToProject', 'second', 'chat');
	const projectPicker = await pickerFor(current.quickInput);
	projectPicker.activeItems = [projectPicker.items[0] as IQuickPickItem];
	projectPicker.accept();
	await projectAction;
	assert.deepEqual(added, [[9, 'second']]);
	assert.deepEqual(projectRequests, [['code'], ['project', 'code']]);
	current.services.registerInstance(IDialogService, { input: async () => ({ confirmed: false }) } as unknown as IDialogService);
	const groupAction = current.commands.executeCommand('agentSession.moveToGroup', 'second');
	chooseGroup(current.document, 'Test group');
	await groupAction;
	assert.deepEqual(groups.getGroups()[0]!.sessionIds, ['second']);
	const create = current.commands.executeCommand('agentSession.moveToGroup', 'first');
	chooseGroup(current.document, 'New group…');
	await create;
	assert.deepEqual(groups.getGroups().map(group => group.name), ['Test group']);
	const cancelled = current.commands.executeCommand('agentSession.moveToGroup', 'first');
	current.document.querySelector<HTMLDialogElement>('dialog[open]')!.dispatchEvent(new current.document.defaultView!.Event('cancel'));
	await cancelled;
	assert.deepEqual(groups.getGroups()[0]!.sessionIds, ['second']);
	const ungroup = current.commands.executeCommand('agentSession.moveToGroup', 'second');
	chooseGroup(current.document, 'No group');
	await ungroup;
	assert.deepEqual(groups.getGroups()[0]!.sessionIds, []);
});

function chooseGroup(document: Document, label: string): void {
	const option = [...document.querySelectorAll<HTMLElement>('dialog[open] [role="option"]')].find(row => row.textContent === label);
	assert.ok(option, label);
	option.click();
}

test('moving to the first group requests a valid name through the dialog service', async () => {
	using current = await fixture('archive');
	const groups = current.services.get(ISessionGroupsService);
	const requests: IInputDialogOptions[] = [];
	const names = ['  ', 'x'.repeat(129), '  Review  '];
	current.services.registerInstance(IDialogService, {
		input: async (options: IInputDialogOptions) => {
			requests.push(options);
			const name = names.shift();
			return name === undefined ? { confirmed: false } : { confirmed: true, values: [name] };
		},
	} as unknown as IDialogService);
	await current.commands.executeCommand('agentSession.moveToGroup', 'second');
	assert.equal(current.quickInput.currentQuickInput, undefined);
	assert.equal(requests.length, 3);
	assert.equal(requests[0].message, 'New group');
	assert.equal(requests[0].primaryButton, 'Create group');
	assert.equal(requests[0].inputs[0].placeholder, 'Group name');
	assert.match(requests[1].detail!, /128/);
	assert.match(requests[2].detail!, /128/);
	assert.equal(requests[2].inputs[0].value, 'x'.repeat(129));
	assert.deepEqual(groups.getGroups().map(({ name, sessionIds }) => ({ name, sessionIds })), [{ name: 'Review', sessionIds: ['second'] }]);
});

test('moving a conversation into a subgroup unpins it and a later pin keeps the membership', async () => {
	using current = await fixture('archive');
	const groups = current.services.get(ISessionGroupsService);
	const list = current.services.get(ISessionsListModelService);
	const target = current.sessions.getSession('first')!;
	const root = await groups.createGroup('Root');
	const child = await groups.createGroup('Child', undefined, undefined, root.sectionId);
	current.services.registerInstance(IDialogService, { input: async () => assert.fail('Unexpected name prompt') } as unknown as IDialogService);
	list.pinSession(target);
	await current.commands.executeCommand('agentSession.moveToGroup', 'first', child.sectionId);
	assert.equal(list.isSessionPinned(target), false);
	assert.equal(groups.getTree('chat').getDestinations('first').current, child.sectionId);
	list.pinSession(target);
	assert.equal(groups.getTree('chat').getDestinations('first').current, child.sectionId);
});

test('a rejected group move keeps the name editable and retry creates only one group', async () => {
	using current = await fixture('archive');
	const groups = current.services.get(ISessionGroupsService);
	let requests = 0;
	current.services.registerInstance(IDialogService, {
		input: async (options: IInputDialogOptions) => {
			if (++requests === 1) {
				await current.sessions.archiveSession('first');
			} else if (requests === 2) {
				assert.deepEqual(groups.getGroups(), []);
				assert.equal(options.inputs[0].value, 'Release');
				assert.match(options.detail!, /archived/);
				await current.sessions.unarchiveSession('first');
			} else assert.fail('Unexpected retry');
			return { confirmed: true, values: ['Release'] };
		},
	} as unknown as IDialogService);
	await current.commands.executeCommand('agentSession.moveToGroup', 'first');
	assert.equal(requests, 2);
	assert.deepEqual(groups.getGroups().map(group => group.sessionIds), [['first']]);
});

for (const action of ['sessions.list.togglePin', 'agentSession.rename', 'agentSession.archive', 'agentSession.addToProject', 'agentSession.moveToGroup']) {
	test(`unsent item supports ${action} without submitting or changing another chat`, async () => {
		using current = await fixture('archive');
		const { sessions, commands, provider, storage, services, quickInput } = current;
		const draft = sessions.createNewSession('Unsent target').composer!;
		const other = sessions.createNewSession('Foreground draft').composer!;
		const text = { text: '/plan Do not send this', contexts: [{ id: 'attachment', kind: 'file', name: 'note.txt', content: 'Synthetic attachment' }] };
		writeNewChatDraftState(storage, text, `untitled:${draft.untitledSessionId}`);
		services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: true }) } as unknown as IDialogService);
		quickInput.input = async () => 'Named before sending';
		const project: Project = { id: 'project', name: 'Project', revision: 1, archived: false, description: '', materials: [], sessionIds: [], createdAtMs: 1, updatedAtMs: 1, sessionCount: 0 };
		const linked: string[] = [];
		services.registerInstance(IProjectService, {
			_serviceBrand: undefined,
			onDidChange: Event.None, list: async () => [project], read: async () => project,
			addSession: async (value, id) => { linked.push(id); return value; },
			moveSession: async () => { throw new Error('Unexpected project membership transfer'); },
			moveExternalConversation: async () => { throw new Error('Unexpected conversation membership transfer'); },
			setAppearance: async () => { throw new Error('Unexpected project appearance update'); },
			create: async () => { throw new Error('Unexpected project creation'); }, update: async () => { throw new Error('Unexpected project edit'); },
			archive: async () => { throw new Error('Unexpected project archive'); }, restore: async () => { throw new Error('Unexpected project restore'); }, remove: async () => { throw new Error('Unexpected project deletion'); },
		});
		const groups = services.get(ISessionGroupsService);
		const group = await groups.createGroup('Group');
		const target = { untitledSessionId: draft.untitledSessionId };
		const operation = action === 'agentSession.moveToGroup'
			? commands.executeCommand(action, target, group.sectionId)
			: commands.executeCommand(action, target);
		if (action === 'agentSession.addToProject') {
			const picker = await pickerFor(quickInput);
			picker.activeItems = [picker.items[0] as IQuickPickItem];
			picker.accept();
		}
		await operation;
		assert.deepEqual(provider.created, ['created-0']);
		assert.equal(sessions.activeUntitledSession?.untitledSessionId, other.untitledSessionId);
		assert.deepEqual(readNewChatDraftState(storage, 'created-0-root'), text);
		assert.equal(readNewChatDraftState(storage, `untitled:${draft.untitledSessionId}`), undefined);
		assert.equal(sessions.untitledSessions.some(value => value.untitledSessionId === draft.untitledSessionId), false);
		if (action === 'sessions.list.togglePin') {
			assert.equal(storage.getBoolean('sessions.list.pinned.created-0', StorageScope.PROFILE), true);
			await commands.executeCommand(action, target);
			assert.equal(storage.getBoolean('sessions.list.pinned.created-0', StorageScope.PROFILE), false);
			assert.equal(provider.created.length, 1, 'A captured draft identity keeps resolving to the same chat');
		} else if (action === 'agentSession.rename') assert.equal(sessions.sessions.find(value => value.sessionId === 'created-0')?.title.get(), 'Named before sending');
		else if (action === 'agentSession.archive') {
			assert.deepEqual(provider.archived, ['created-0']);
			await commands.executeCommand('agentSession.restore', 'created-0');
			assert.deepEqual(readNewChatDraftState(storage, 'created-0-root'), text);
		} else if (action === 'agentSession.addToProject') assert.deepEqual(linked, ['created-0']);
		else assert.deepEqual(groups.getGroups()[0]!.sessionIds, ['created-0']);
	});
}

test('cancelling unsent-item organization leaves its identity and draft untouched', async () => {
	using current = await fixture('archive');
	const draft = current.sessions.createNewSession('Unsent').composer!;
	const target = { untitledSessionId: draft.untitledSessionId };
	current.quickInput.input = async () => undefined;
	current.services.registerInstance(IDialogService, {
		confirm: async () => ({ confirmed: false }), input: async () => ({ confirmed: false }),
	} as unknown as IDialogService);
	await current.commands.executeCommand('agentSession.rename', target);
	await current.commands.executeCommand('agentSession.archive', target);
	await current.commands.executeCommand('agentSession.moveToGroup', target);
	assert.deepEqual(current.services.get(ISessionGroupsService).getGroups(), []);
	assert.deepEqual(current.provider.created, []);
	assert.equal(current.sessions.activeUntitledSession, draft);
});

test('Archiving and restoring keep artifact links and only successful deletion detaches them', async () => {
	using current = await fixture('archive');
	const { services, commands, storage, provider } = current;
	services.registerInstance(ILogService, new NullLoggerService());
	services.registerSingleton(ICloudService, () => new CloudService(services.get(IConfigurationService), new BrowserCloudHostService()));
	services.registerSingleton(IShareLinkService, () => services.createInstance(ShareLinkService));
	using bindings = services.createInstance(ArtifactSessionBindings);
	const target = { sessionId: 'first', threadId: 'first-root', kind: 'docs' as const, resource: URI.file('/project/report.docx') };
	await saveArtifactSessionBinding(storage, target);
	const active = () => getActiveArtifactBinding(storage, target.sessionId, target.threadId);
	const original = active();
	assert.ok(original);
	let confirmed = true;
	services.registerInstance(IDialogService, {
		confirm: async (options: { checkbox?: unknown; }) => {
			assert.equal(options.checkbox, undefined);
			return { confirmed };
		},
	} as unknown as IDialogService);
	await commands.executeCommand('agentSession.archive', 'first');
	assert.deepEqual(active(), original);
	await commands.executeCommand('agentSession.restore', 'first');
	assert.deepEqual(active(), original);
	await commands.executeCommand('workbench.action.chat.archiveAllAgentSessions');
	assert.deepEqual(active(), original);
	confirmed = false;
	await commands.executeCommand('agentSession.delete', 'first');
	assert.deepEqual(active(), original);
	confirmed = true;
	const remove = provider.deleteSession;
	provider.deleteSession = async () => { throw new Error('Deletion failed'); };
	await assert.rejects(commands.executeCommand('agentSession.delete', 'first'), /Deletion failed/u);
	assert.deepEqual(active(), original);
	provider.deleteSession = remove;
	await commands.executeCommand('agentSession.delete', 'first');
	assert.equal(active(), undefined);
});

test('Only the current confirmed checkbox applies to each successfully completed session', async () => {
	using current = await fixture('archive');
	const { services, commands, provider } = current;
	const applied: string[] = [];
	let checked = true;
	let confirmed = false;
	services.registerInstance(ISessionArtifactActions, {
		_serviceBrand: undefined,
		prepare: async (ids, operation) => ({
			checkbox: { checked: false, label: operation },
			apply: async id => {
				assert.ok(ids.includes(id));
				const session = provider.items.find(item => item.sessionId === id);
				assert.equal(operation === 'archive' ? session?.isArchived.get() : !session, true);
				applied.push(operation + ' ' + id);
			},
		}),
	});
	services.registerInstance(IDialogService, {
		confirm: async (options: { checkbox?: { checked: boolean; }; }) => {
			assert.equal(options.checkbox?.checked, false);
			return { confirmed, checkboxChecked: checked };
		},
	} as unknown as IDialogService);
	await commands.executeCommand('agentSession.archive', 'first');
	assert.deepEqual(applied, []);
	confirmed = true;
	await commands.executeCommand('agentSession.archive', 'first');
	assert.deepEqual(applied, ['archive first']);
	checked = false;
	await commands.executeCommand('agentSession.delete', 'first');
	assert.deepEqual(applied, ['archive first']);
	checked = true;
	await commands.executeCommand('workbench.action.chat.archiveAllAgentSessions');
	const remove = provider.deleteSession;
	provider.deleteSession = async () => { throw new Error('Deletion failed'); };
	await assert.rejects(commands.executeCommand('agentSession.delete', 'second'), /Deletion failed/u);
	assert.deepEqual(applied, ['archive first', 'archive second']);
	provider.deleteSession = remove;
	await commands.executeCommand('agentSession.delete', 'second');
	assert.deepEqual(applied, ['archive first', 'archive second', 'delete second']);
});
