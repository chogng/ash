import { SessionsListUndoService } from '../../../workbench/contrib/sessions/browser/sessionsListUndoService.js';
import { scheduledMessages, manageScheduledMessage, SessionScheduledRequestsCard } from '../../../workbench/contrib/sessions/browser/views/sessionScheduledRequestsCard.js';
import type { IAutomationDescriptor } from '../../../workbench/services/automation/common/automation.js';
import type { IAutomationService } from '../../../workbench/services/automation/common/automationService.js';
import { IAutomationRunner } from '../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { mock } from 'node:test';
import { SessionsListNotification } from '../../../workbench/contrib/sessions/browser/views/sessionsListNotification.js';
import type { SessionListElementKind } from '../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { SessionNotificationRenderer, SessionsTreeDelegate } from '../../../workbench/contrib/sessions/browser/views/sessionsListRenderers.js';
import { SessionsListStateStorage } from '../../../workbench/contrib/sessions/browser/views/sessionsListStateStorage.js';
import { testSessionLookup } from '../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { testSessionPanes } from './testSessionPanes.js';
import { copyChat, createSession, copySession, SessionModel } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { registerUntitledArtifact, resolveUntitledArtifact } from '../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { removeArtifactSessionBindings, saveArtifactSessionBinding } from '../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import '../../contrib/projects/browser/projects.contribution.js';
import { registerListNotificationServices, TestSessionsList } from './testSessionsList.js';
import { type IProjectsViewService, validateProjectName } from '../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { NEW_CODE_SESSION_IN_PROJECT_COMMAND, ProjectCatalogCanCreateContext, renameProject } from '../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import { sessionIdentity, type ISession, type SessionGitBranch } from '../../../workbench/services/sessions/common/session.js';
import { SessionSectionOrderService } from '../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { KeyCode, KeyMod } from '../../../base/common/keyCodes.js';
import { decodeKeybinding } from '../../../base/common/keybindings.js';
import { isMacintosh, operatingSystem } from '../../../base/common/platform.js';
import { KeybindingsRegistry, KeybindingRuleKind } from '../../../platform/keybinding/common/keybindingsRegistry.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { contextMenuTargetClass, showContextMenuTarget, type IContextMenuDelegate } from '../../../base/browser/contextmenu.js';
import { NotificationService } from '../../../workbench/services/notification/common/notificationService.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { SessionGroupTree, type ISessionGroupsService } from '../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import type { ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IProjectService, type Project, type ProjectSummary } from '../../../platform/projects/common/projectService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import type { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { IFileDialogService, IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { ITerminalProcessService } from '../../../platform/terminal/common/terminal.js';
import { IWorkingCopyService } from '../../../workbench/services/workingCopy/common/workingCopyService.js';
import { SessionArtifactType } from '../../../platform/agentHost/common/sessionArtifacts.js';
import { conversationMenuActions, createSessionWorkspaceActions } from '../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import { NullLoggerService, type LogEntry } from '../../../platform/log/common/log.js';
import { LogService } from '../../../platform/log/common/logServiceImpl.js';
import { INotificationService, Severity } from '../../../platform/notification/common/notification.js';
import { constObservable, observableValue } from '../../../base/common/observable.js';
import type { ICustomViewService } from '../../../workbench/contrib/sessions/browser/customView.js';
import type { MenuId } from '../../../platform/actions/common/actions.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { formatNlsMessage, setNlsMessages, setNlsResolver, resetNlsResolver } from '../../../nls.js';
import { getSessionListStatus, getSessionsAggregateStatus, sessionManagementLabel } from '../../../workbench/contrib/sessions/browser/views/sessionsListHelpers.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { setARIAContainer } from '../../../base/browser/ui/aria/aria.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { computePullRequestIcon } from '../../../workbench/common/chatPullRequest.js';
import type { IResolvedSessionPullRequest } from '../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import assert from 'node:assert/strict';
import { suiteTeardown, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { SubmenuAction, type IAction } from '../../../base/common/actions.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../workbench/services/sessions/browser/visibleSessions.js';
import { projectFileMenuActions } from '../../contrib/projects/browser/projectFileActions.js';
import { getSessionsListGroupingHelp, sessionListProjectActions, sessionProjectOrganization } from '../../../workbench/contrib/sessions/browser/views/sessionProjectActions.js';
import { InMemoryConfigurationService } from '../../../platform/configuration/common/inMemoryConfigurationService.js';
import { menuDeleteKey, Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext, ChatNavigationSelectedContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { SessionsList } from '../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { BlockedSessionsIndicatorModel } from '../../contrib/sessions/browser/blockedSessionsIndicatorModel.js';
import type { SessionsCatalogAccessibility, SessionsCatalogRow, SessionsCatalogSnapshot } from '../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import type { IGitHubService } from '../../../workbench/contrib/sessions/browser/github/githubService.js';
import { AccessibilityVerbositySettingId } from '../../../platform/accessibility/browser/accessibleView.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import type { IHoverService, HoverSetupOptions } from '../../../platform/hover/browser/hoverService.js';
import type { HoverContent } from '../../../base/browser/ui/hover/hover.js';
import { AnchorAlignment, AnchorAxisAlignment, AnchorPosition } from '../../../base/browser/ui/contextview/contextview.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { createSessionPreviewHover, getSessionSummaryHoverData, loadSessionSummaryHoverDetails } from '../../../workbench/contrib/sessions/browser/sessionHoverContent.js';
import { NativeChatCatalogSource } from '../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import type { IAgentWindowService } from '../../../workbench/services/sessions/common/agentWindowService.js';
import { ASH_CHAT_SELECTED_CONTEXT } from '../../../workbench/services/sessions/common/chatWorkspace.js';
import { readNewChatDraftState, writeNewChatDraftState } from '../../../workbench/contrib/sessions/common/newChatDraftState.js';
import '../../../workbench/contrib/sessions/browser/sessionsActions.contribution.js';
import '../../contrib/chatWindow/browser/chatWindow.contribution.js';


const rowStatus = (button: Element) => button.closest('.ash-sessions-list-row, .ash-sessions-list-section')!
	.querySelector<HTMLElement>('.ash-sessions-list-status')?.dataset.sessionState;

const headerStatus = (button: HTMLButtonElement) => {
	const id = button.getAttribute('aria-describedby');
	return id ? button.ownerDocument.getElementById(id)?.textContent : '';
};

const noPendingArchives = constObservable<ReadonlySet<string>>(new Set());
const listCustomViews = { activeCustomView: observableValue('testCustomView', undefined) } as unknown as ICustomViewService;
const projectPreferences = { state: constObservable(undefined), getProjectAppearance: (project: ProjectSummary) => project, isPinned: () => false } as unknown as IProjectsViewService;
const listLog = new NullLoggerService();
const listNotifications = { error: (error: unknown) => { throw error; } } as unknown as INotificationService;
const emptyGroups = {
	getGroups: () => [], onDidChange: Event.None,
	getTree(this: ISessionGroupsService) { return new SessionGroupTree(this.getGroups()); },
} as unknown as ISessionGroupsService;
const emptyProjects = { onDidChange: Event.None, list: async () => [] } as unknown as IProjectService;
const listCommands = { executeCommand: async () => undefined } as unknown as ICommandService;
const menuContexts = new ContextKeyService();
const listMenus = new MenuService(listCommands, menuContexts);
suiteTeardown(() => menuContexts.dispose());
const listContextMenus = { showContextMenu() { } } as unknown as IContextMenuService;
const listDialogs = { confirm: () => { throw new Error('Unexpected confirmation'); } } as unknown as IDialogService;
const noAttention = { _serviceBrand: undefined, blockedSessions: constObservable([]), ignore: () => undefined };
const chatCatalogAccessibility: SessionsCatalogAccessibility = {
	verbositySetting: AccessibilityVerbositySettingId.Chat,
	hint: () => '',
};

test('the tree shares conversation layouts and isolates headers, branches, drafts and paging controls', () => {
	const delegate = new SessionsTreeDelegate();
	const template = (kind: SessionListElementKind) => delegate.getTemplateId({ id: kind, kind, data: { title: kind } });
	const templates = ['section', 'group', 'project', 'session', 'thread', 'draft', 'showMore', 'status'] as const;
	assert.equal(new Set(templates.map(template)).size, templates.length);
	assert.equal(template('catalog'), template('session'));
	assert.equal(template('reference'), template('thread'));
});

test('project menus and toolbar follow language changes without registering actions again', () => {
	using context = new ContextKeyService();
	const menus = new MenuService(listCommands, context);
	for (const key of ['pin', 'rename', 'edit', 'manageBots', 'archive', 'remove']) {
		context.setContext('sidebarProject.' + key, true);
	}
	context.setContext('projectFile.rename', true);
	context.setContext('projectFile.remove', true);
	using toolbar = menus.createMenu(Menus.ProjectItemToolbar);
	const labels = (id: MenuId) => menus.getMenuActions(id).flatMap(([, actions]) => actions.map(action => action.label));
	try {
		setNlsMessages('zh-CN', productLanguagePackCatalogs.find(pack => pack.locale === 'zh-CN')!.bundles);
		assert.deepEqual(labels(Menus.SidebarChatProjectContext), ['置顶', '重命名', '编辑', '归档', '删除']);
		assert.deepEqual(labels(Menus.SidebarCodeProjectContext), ['置顶', '重命名', '编辑', '机器人管理', '归档', '删除']);
		assert.deepEqual(labels(Menus.ProjectFileContext), ['重命名', '删除']);
		assert.deepEqual(labels(Menus.ProjectCatalogToolbar), ['搜索项目', '项目排序', '新建项目']);
		assert.equal(toolbar.getActions()[0][1][0].label, '置顶项目');
		context.setContext('sidebarProject.pin', false);
		context.setContext('sidebarProject.unpin', true);
		assert.equal(toolbar.getActions()[0][1][0].label, '取消置顶项目');
		setNlsMessages('en', {});
		assert.deepEqual(labels(Menus.SidebarChatProjectContext), ['Unpin', 'Rename', 'Edit', 'Archive', 'Delete']);
		assert.deepEqual(labels(Menus.SidebarCodeProjectContext), ['Unpin', 'Rename', 'Edit', 'Manage Bots', 'Archive', 'Delete']);
		assert.deepEqual(labels(Menus.ProjectFileContext), ['Rename', 'Delete']);
		assert.deepEqual(labels(Menus.ProjectCatalogToolbar), ['Search projects', 'Sort projects', 'New project']);
		assert.equal(toolbar.getActions()[0][1][0].label, 'Unpin project');
		context.setContext('sidebarProject.copy', true);
		const card = ['Unpin', 'Duplicate', 'Edit', 'Archive', 'Delete'];
		assert.deepEqual(labels(Menus.ProjectCardContext), card);
		assert.deepEqual(labels(Menus.ProjectItemToolbar), ['Unpin project', ...card]);
		assert.deepEqual(labels(Menus.ProjectTitleContext), ['Rename', 'Edit', 'Archive', 'Delete']);
	} finally {
		resetNlsResolver();
	}
});

test('project catalog keeps New project visible and disables only that action while busy', () => {
	using context = new ContextKeyService();
	const canCreate = ProjectCatalogCanCreateContext.bindTo(context);
	using toolbar = new MenuService(listCommands, context).createMenu(Menus.ProjectCatalogToolbar);
	const enabled = () => toolbar.getActions().flatMap(([, actions]) => actions.filter(action => action.enabled).map(action => action.id));
	canCreate.set(false);
	assert.deepEqual(enabled(), ['projects.search', 'submenu.ProjectSort']);
	assert.equal(toolbar.getActions()[0][1].length, 3);
	canCreate.set(true);
	assert.deepEqual(enabled(), ['projects.search', 'submenu.ProjectSort', 'projects.catalog.create']);
});

test('catalog menus expose only supported shortcuts and retain the clicked profile for deletion', async () => {
	using context = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	const executed: unknown[][] = [];
	const commands = { executeCommand: async (...args: unknown[]) => { executed.push(args); } } as ICommandService;
	const menus = new MenuService(commands, context);
	const target = { catalogId: 'remote' };
	const actions = conversationMenuActions('chat', menus, commands, context, {} as ISessionsManagementService, emptyGroups, configuration, {
		target, pinned: true,
		catalog: {
			setPinned: pinned => { executed.push(['pin', pinned]); },
			copy: { link: async () => { } }, remove: async () => { throw new Error('Must use confirmation command'); },
			preferenceKey: 'profile',
		},
	});
	assert.deepEqual(actions.filter(action => action.label).map(action => [action.id, action.menuShortcut]), [
		['sessions.list.togglePin', 'P'], ['sessions.copyConversation', undefined], ['agentSession.delete', menuDeleteKey],
	]);
	await actions[0]!.run();
	await actions.at(-1)!.run();
	assert.deepEqual(executed, [['pin', false], ['agentSession.delete', { catalogId: 'remote', preferenceKey: 'profile' }]]);
	assert.deepEqual(conversationMenuActions('chat', menus, commands, context, {} as ISessionsManagementService, emptyGroups, configuration, {
		target, catalog: {},
	}), []);
});

test('Chat groups the menu and opens or forks the displayed version', async () => {
	using context = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	const calls: unknown[][] = [];
	const commands = { executeCommand: async (...args: unknown[]) => { calls.push(args); } } as ICommandService;
	const original = createSession({
		sessionId: 'chat', title: 'Original', status: 'active', nextApprovalMode: 'manual',
		workspace: { authorityId: 'local', root: '/repo' },
		chats: [
			{ threadId: 'chat', origin: { type: 'root' }, status: 'active' },
			{ threadId: 'version', origin: { type: 'fork', parentThreadId: 'chat', parentSequence: 1 }, status: 'active' },
		],
	});
	const session = copySession(original, { capabilities: { ...original.capabilities.get(), supportsFork: true } });
	const sessions = { ...testSessionLookup, sessions: [session] } as unknown as ISessionsManagementService;
	const actionsFor = (threadId: string) => conversationMenuActions('chat', new MenuService(commands, context), commands, context, sessions, emptyGroups, configuration, {
		target: { sessionId: 'chat' },
		displayedSelection: { kind: 'session', active: { session, threadId } },
		catalog: {
			rootThreadId: 'chat', forkTarget: { session, threadId: 'version' }, copy: { link: async () => { } },
			setPinned: () => { }, rename: async () => { },
		},
	});
	const background = actionsFor('chat')[0]!;
	assert.equal(background.label, 'Open in new window');
	await background.run();
	const actions = actionsFor('version');
	assert.equal(actions[0]!.label, 'Move to new window');
	assert.equal(actions[0]!.tooltip, actions[0]!.label);
	assert.deepEqual(actions.map(action => action.id), [
		'sessions.openInNewWindow', 'ash.actions.separator',
		'sessions.list.togglePin', 'agentSession.rename', 'sessions.copyConversation', 'ash.actions.separator',
		'agentSession.moveToGroup', 'agentSession.addToProject', 'ash.actions.separator',
		'sessions.forkConversation', 'ash.actions.separator',
		'agentSession.archive', 'agentSession.delete',
	]);
	await actions[0]!.run();
	const fork = actions.find(action => action.id === 'sessions.forkConversation')!;
	assert.equal(fork.label, 'Fork');
	assert.equal(fork.menuShortcut, 'F');
	assert.equal(fork instanceof SubmenuAction, false);
	assert.equal(fork.enabled, true);
	await fork.run();
	assert.deepEqual(calls, [
		['sessions.openInNewWindow', { sessionId: 'chat', threadId: 'version' }],
		['sessions.openInNewWindow', { sessionId: 'chat', threadId: 'version' }],
		['workbench.action.chat.forkConversation', { sessionId: 'chat', threadId: 'version', destination: 'chat' }],
	]);
});

test('Code moves the displayed draft and opens a different draft without changing the command target', async () => {
	using context = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	const calls: unknown[][] = [];
	const commands = { executeCommand: async (...args: unknown[]) => { calls.push(args); } } as ICommandService;
	const menus = new MenuService(commands, context);
	const displayedSelection: SessionsViewSelection = {
		kind: 'untitled', session: { untitledSessionId: 'current', title: '', model: undefined, agent: undefined, workspace: { type: 'current' } },
	};
	for (const [untitledSessionId, label] of [['current', 'Move to new window'], ['other', 'Open in new window']] as const) {
		const target = { untitledSessionId };
		const [action] = conversationMenuActions('code', menus, commands, context, {} as ISessionsManagementService, emptyGroups, configuration, { target, displayedSelection });
		assert.equal(action!.label, label);
		assert.equal(action!.menuShortcut, 'O');
		await action!.run();
		assert.deepEqual(calls.pop(), ['sessions.openInNewWindow', target]);
	}
});

test('Code keeps Fork in its own group and branches the captured chat with its own workspace', async () => {
	using context = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	const calls: unknown[][] = [];
	const commands = { executeCommand: async (...args: unknown[]) => { calls.push(args); } } as ICommandService;
	const menus = new MenuService(commands, context);
	const original = createSession({
		sessionId: 'source', title: 'Source', status: 'active', nextApprovalMode: 'manual',
		workspace: { authorityId: 'local', root: '/repo' },
		chats: [
			{ threadId: 'source', origin: { type: 'root' }, status: 'active', workspace: null },
			{ threadId: 'child', origin: { type: 'fork', parentThreadId: 'source', parentSequence: 1 }, status: 'active' },
		],
	});
	let session = original;
	const sessions = { ...testSessionLookup, get sessions() { return [session]; } } as unknown as ISessionsManagementService;
	const actions = (threadId: string) => conversationMenuActions('code', menus, commands, context, sessions, emptyGroups, configuration, {
		target: { sessionId: 'source', threadId }, copy: { link: async () => { } },
	});
	assert.equal(actions('child').some(item => item.id === 'sessions.forkConversation'), false);
	session = copySession(original, { capabilities: { ...original.capabilities.get(), supportsFork: true } });
	const items = actions('child');
	const copy = items.findIndex(item => item.label === 'Copy');
	assert.ok(copy >= 0);
	assert.deepEqual(items.slice(copy - 1, copy + 8).map(item => item.id), [
		'agentSession.rename', 'sessions.copyConversation', 'ash.actions.separator',
		'agentSession.moveToGroup', 'agentSession.addToProject', 'ash.actions.separator',
		'sessions.forkConversation', 'ash.actions.separator', 'agentSession.archive',
	]);
	const fork = items.find(item => item.id === 'sessions.forkConversation');
	assert.equal(fork?.menuShortcut, 'F');
	assert.ok(fork instanceof SubmenuAction);
	assert.equal(fork.label, 'Fork');
	assert.deepEqual(fork.actions.map(item => [item.label, item.enabled]), [['Branch chat', true], ['Branch chat in a new worktree', true]]);
	for (const action of fork.actions) await action.run();
	assert.deepEqual(calls, ['chat', 'worktree'].map(destination => [
		'workbench.action.chat.forkConversation', { sessionId: 'source', threadId: 'child', destination },
	]));
	const folderless = actions('source').find(item => item.id === fork.id);
	assert.ok(folderless instanceof SubmenuAction);
	assert.deepEqual(folderless.actions.map(item => item.enabled), [true, false]);
	session = copySession(session, { status: 'archived' });
	assert.equal(actions('child').some(item => item.id === fork.id), false);
});

test('Chat and Code group destinations reflect the clicked session and exclude comparison groups', async () => {
	using context = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	const calls: unknown[][] = [];
	const commands = { executeCommand: async (...args: unknown[]) => { calls.push(args); } } as ICommandService;
	const menus = new MenuService(commands, context);
	const target = { sessionId: 'source', threadId: 'branch' };
	const sessions = { ...testSessionLookup, sessions: [createSession({ sessionId: 'source', title: 'Source', status: 'active', nextApprovalMode: 'manual', chats: [] })] } as unknown as ISessionsManagementService;
	const groups: ISessionGroupsService = {
		...emptyGroups, getGroups: () => [
			{ sectionId: 'review', name: 'Review', sessionIds: ['other'] },
			{ sectionId: 'comparison', name: 'Compare', kind: 'comparison', sessionIds: [] },
			{ sectionId: 'design', name: 'Design', sessionIds: ['source'] },
		]
	};
	for (const mode of ['chat', 'code'] as const) {
		const actions = conversationMenuActions(mode, menus, commands, context, sessions, groups, configuration, { target });
		const move = actions.find(action => action.id === 'agentSession.moveToGroup');
		assert.ok(move instanceof SubmenuAction);
		assert.deepEqual(move.actions.map(item => [item.label, item.checked]), [
			['Review', false], ['Design', true], ['', undefined], ['Ungrouped', false], ['New group…', undefined],
		]);
		for (const item of move.actions) if (item.enabled) await item.run();
		assert.deepEqual(calls.splice(0), [
			['agentSession.moveToGroup', target, 'review'],
			['agentSession.moveToGroup', target, null],
			['agentSession.moveToGroup', target, { choice: 'new' }],
		]);
	}
});

test('Chat and Code use the same project actions for an unbound local conversation', async () => {
	using context = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	const calls: unknown[][] = [];
	const commands = { executeCommand: async (...args: unknown[]) => { calls.push(args); } } as ICommandService;
	const menus = new MenuService(listCommands, context);
	const sessions = { ...testSessionLookup, sessions: [createSession({ sessionId: 'root', title: 'Root', status: 'active', nextApprovalMode: 'manual', chats: [] })], canChangeDirectory: () => true } as unknown as ISessionsManagementService;
	for (const mode of ['chat', 'code'] as const) {
		const target = { sessionId: 'root', threadId: 'root' };
		const organization = sessionProjectOrganization(commands, 'root', undefined, [{ id: 'shared', name: 'Shared' }]);
		const projectMenu = sessionListProjectActions(listCommands, organization, run => run());
		const actions = conversationMenuActions(mode, menus, listCommands, context, sessions, emptyGroups, configuration, { target, projectMenu });
		const project = actions.filter(action => action.id === 'agentSession.addToProject');
		assert.equal(project.length, 1);
		assert.equal(actions.some(action => action.id === 'agentSession.changeDirectory' || action.id === 'sessions.list.moveToProject'), false);
		assert.ok(project[0] instanceof SubmenuAction);
		assert.deepEqual(project[0].actions.filter(item => item.label).map(item => item.label), ['Shared', 'New project']);
		await project[0].actions[0]!.run();
	}
	assert.deepEqual(calls, [['agentSession.changeProject', 'root', undefined, 'shared'], ['agentSession.changeProject', 'root', undefined, 'shared']]);
});

test('Chat and Code keep working directory actions for remote hosts', async () => {
	using context = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	const calls: unknown[][] = [];
	const commands = { executeCommand: async (...args: unknown[]) => { calls.push(args); } } as ICommandService;
	const menus = new MenuService(commands, context);
	const sessions = { ...testSessionLookup, sessions: [createSession({ sessionId: 'root', title: 'Root', status: 'active', nextApprovalMode: 'manual', chats: [], backendSessionId: 'remote', workspace: { authorityId: 'remote', root: '/repo' } })], canChangeDirectory: () => true, canClearDirectory: () => true } as unknown as ISessionsManagementService;
	for (const mode of ['chat', 'code'] as const) {
		const options = mode === 'chat'
			? { target: { sessionId: 'root' }, catalog: { rootThreadId: 'root', rename: async () => { } } }
			: { target: { sessionId: 'root', threadId: 'root' } };
		const actions = conversationMenuActions(mode, menus, commands, context, sessions, emptyGroups, configuration, options);
		const workspace = actions.findIndex(action => action.id === 'agentSession.changeDirectory');
		assert.ok(workspace > actions.findIndex(action => action.id === 'agentSession.rename'));
		assert.equal(actions.at(-1)?.id, 'agentSession.delete');
		assert.equal(actions[workspace + 1]?.id, 'agentSession.clearDirectory');
		await actions[workspace + 1]!.run();
		assert.deepEqual(calls.at(-1), ['agentSession.clearDirectory', { sessionId: 'root', threadId: 'root' }]);
		await actions[workspace]!.run();
		assert.deepEqual(calls.at(-1), ['agentSession.changeDirectory', { sessionId: 'root', threadId: 'root' }]);
	}
});

test('project file movement joins rename before deletion even without a reveal provider', () => {
	using context = new ContextKeyService();
	const menus = new MenuService(listCommands, context);
	for (const reveal of [undefined, () => { }]) {
		const actions = projectFileMenuActions(menus, context, { reveal, rename() { }, remove() { } },
			[{ id: 'second', title: 'Other project', move: async () => { } }], operation => operation());
		assert.deepEqual(actions.map(action => action.id), [
			...(reveal ? ['sessions.projectFile.reveal', 'ash.actions.separator'] : []),
			'sessions.projectFile.rename', 'sessions.projectFile.move', 'ash.actions.separator', 'sessions.projectFile.remove',
		]);
		assert.deepEqual(actions.map(action => action.menuShortcut).filter(Boolean), ['R', menuDeleteKey]);
	}
});

test('project rename changes only the name and respects cancellation while reading a provider', async () => {
	const folder = URI.file('/repo');
	const project: Project = {
		id: 'project', name: 'Original', revision: 3, archived: false, sessionCount: 0, sessionIds: [],
		description: '  Updated instructions  ', materials: [{ kind: 'folder', name: 'repo', resource: folder }], primaryFolder: folder,
	};
	const writes: Parameters<IProjectService['update']>[] = [];
	const projects = {
		read: async id => {
			assert.equal(id, project.id);
			return project;
		},
		update: async (...args) => { writes.push(args); return project; },
	} as IProjectService;
	const controller = new AbortController();
	await renameProject(projects, { ...project, revision: 2 }, 'New', controller.signal);
	assert.deepEqual(writes, [[project, 'New', project.description, project.materials, folder]]);
	const details = { name: 'Original', description: 'Keep instructions', memoryMode: 'projectOnly' as const };
	const providerWrites: unknown[] = [];
	const read = async () => ({ details, save: async (value: unknown) => { providerWrites.push(value); } });
	await renameProject(projects, read, 'New', controller.signal);
	assert.deepEqual(providerWrites[0], { ...details, name: 'New' });
	const pending = renameProject(projects, read, 'Canceled', controller.signal);
	controller.abort();
	await pending;
	assert.equal(providerWrites.length, 1);
	assert.ok(validateProjectName(''));
	assert.equal(validateProjectName('a'.repeat(200)), undefined);
	assert.ok(validateProjectName('a'.repeat(201)));
});

test('Code project actions use the saved workspace and yield to later navigation', async () => {
	using context = new ContextKeyService();
	AgentWindowModeContext.bindTo(context).set('code');
	const folder = URI.file('/project/source');
	const project: Project = {
		id: 'project', name: 'Project', revision: 1, archived: false, sessionCount: 0,
		description: '', materials: [{ kind: 'folder', name: 'source', resource: folder }], sessionIds: [],
	};
	let projectRead = Promise.resolve(project);
	let revision = 0;
	const opened: Parameters<ISessionsService['openNewSession']>[1][] = [];
	const revealed: unknown[][] = [];
	using services = new InstantiationService();
	const commands = {
		executeCommand: async (id: string, ...args: unknown[]) => {
			if (id === 'sessions.open.code') revealed.push(args);
			else await services.invokeFunction(CommandsRegistry.getCommand(id)!, ...args);
		},
	} as ICommandService;
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IContextKeyService, context);
	services.registerInstance(INotificationService, listNotifications);
	services.registerInstance(IProjectService, {
		read: async id => {
			assert.equal(id, project.id);
			return projectRead;
		},
	} as IProjectService);
	services.registerInstance(ISessionsService, {
		...testSessionPanes({}),
		get navigationRevision() { return revision; },
		openNewSession: (_title, options) => { opened.push(options); },
	} as ISessionsService);
	const target = { projectId: project.id };
	await commands.executeCommand(NEW_CODE_SESSION_IN_PROJECT_COMMAND, target);
	assert.equal(opened[0]?.projectId, project.id);
	assert.deepEqual(opened[0]?.workspace, { type: 'local', root: folder.fsPath });
	assert.deepEqual(revealed, [['conversation']]);

	const pending = new DeferredPromise<Project>();
	projectRead = pending.p;
	const menus = new MenuService(commands, context);
	const action = menus.getMenuActions(Menus.SidebarCodeProjectContext, { arg: target })
		.flatMap(([, items]) => items).find(item => item.id === NEW_CODE_SESSION_IN_PROJECT_COMMAND);
	assert.equal(action, undefined);
	const opening = commands.executeCommand(NEW_CODE_SESSION_IN_PROJECT_COMMAND, target);
	revision++;
	await pending.complete(project);
	await opening;
	assert.equal(opened.length, 1);
	assert.equal(revealed.length, 1);
});

test('Code folder migration waits for the primary catalog and retries when it recovers', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'folder-migration', flushInterval: 0 });
	using catalogChanged = new Emitter<void>();
	const folder = URI.file('/workspace');
	const session: ISession = createSession({
		sessionId: 'local', title: 'Local', status: 'active', nextApprovalMode: 'manual',
		workspace: { authorityId: 'local', root: folder.fsPath },
		chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' } }],
	});
	const remote = copySession(session, { sessionId: 'remote', backendSessionId: 'local' });
	const chatMember = copySession(session, { sessionId: 'already-in-chat' });
	let primaryReady = false;
	let more = true;
	const management = {
		...testSessionLookup,
		hasMoreSessions: () => more,
		loadMoreSessions: async (archived: boolean) => {
			assert.equal(archived, false);
			more = false;
			catalogChanged.fire();
		},
		pendingArchives: noPendingArchives,
		get sessions() { return primaryReady ? [session, chatMember, remote] : [remote]; },
		get primaryCatalogReady() { return primaryReady; },
		untitledSessions: [], state: 'ready', onDidChange: catalogChanged.event,
	} as unknown as ISessionsManagementService;
	let project: Project = {
		id: 'folder', name: 'Workspace', revision: 1, archived: false, createdAtMs: 1, updatedAtMs: 1, sessionCount: 0, description: '',
		materials: [{ kind: 'folder', resource: folder, name: 'Workspace' }], sessionIds: [],
	};
	const firstMigrationRead = new DeferredPromise<void>();
	const displayReadStarted = new DeferredPromise<void>();
	const displayRead = new DeferredPromise<void>();
	let listCalls = 0;
	const projects = {
		onDidChange: Event.None,
		list: async (scope: 'chat' | 'code') => {
			if (scope === 'chat') return [{ ...project, id: 'chat-project', sessionCount: 1, sessionIds: [chatMember.sessionId] }];
			listCalls++;
			if (listCalls === 2) await firstMigrationRead.p;
			if (listCalls === 3) {
				void displayReadStarted.complete(undefined);
				await displayRead.p;
			}
			return [project];
		},
		read: async () => project,
		addSession: async (value: Project, id: string) => {
			assert.equal(value, project);
			return project = { ...value, revision: value.revision + 1, sessionIds: [...value.sessionIds, id], sessionCount: value.sessionCount + 1 };
		},
	} as unknown as IProjectService;
	const view = { onDidChange: Event.None, ...testSessionPanes({ code: () => (undefined) }) } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as IGitHubService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', 'code', management, view, github, emptyGroups, storage, projects,
		listCommands, listContextMenus, listCustomViews, listMenus, listNotifications, new SessionsListModelService(storage),
		new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences);
	const migrated = () => storage.getBoolean('sessions.code.folderProjectsMigrated', StorageScope.PROFILE, false);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(project.sessionIds, []);
	assert.equal(migrated(), false);

	primaryReady = true;
	catalogChanged.fire();
	assert.equal(migrated(), false);
	const load = list.domNode.querySelector<HTMLButtonElement>('[data-item="history:next"] button');
	assert.ok(load);
	load.click();
	assert.equal(more, false);
	assert.equal(list.domNode.querySelector('[data-item="history:next"]'), null);
	primaryReady = false;
	await firstMigrationRead.complete(undefined);
	await displayReadStarted.p;
	// Recovery arrives before the interrupted migration finishes loading the sidebar.
	primaryReady = true;
	catalogChanged.fire();
	await displayRead.complete(undefined);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(project.sessionIds, ['local']);
	assert.equal(migrated(), true);
	assert.equal(list.domNode.querySelector('[data-row-order-id="local"]')?.getAttribute('data-parent-section'), 'recent');
	assert.equal(list.domNode.querySelector('[data-project-id]'), null);
});

test('Sidebar project load failures offer retry only in notifications', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'project-load', flushInterval: 0 });
	using notifications = new NotificationService(storage);
	using changes = new Emitter<void>();
	const entries: LogEntry[] = [];
	using log = new LogService({ sinks: [{ log: entry => entries.push(entry) }] });
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using locale = toDisposable(resetNlsResolver);
	const project: Project = {
		id: 'release', name: 'Release', revision: 1, archived: false, createdAtMs: 1, updatedAtMs: 1, sessionCount: 0, description: '', materials: [], sessionIds: [],
	};
	let fail = false;
	const cause = new Error('App Server disconnected');
	const projects = {
		onDidChange: changes.event,
		list: async () => [project],
		read: async () => {
			if (fail) throw new Error('Could not access projects', { cause });
			return project;
		},
	} as unknown as IProjectService;
	const management = { ...testSessionLookup, pendingArchives: noPendingArchives, sessions: [], untitledSessions: [], state: 'loading', onDidChange: Event.None } as unknown as ISessionsManagementService;
	const view = { onDidChange: Event.None, ...testSessionPanes({ code: () => (undefined) }) } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as IGitHubService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', 'code', management, view, github, emptyGroups, storage, projects,
		listCommands, listContextMenus, listCustomViews, listMenus, notifications, new SessionsListModelService(storage),
		new SessionSectionOrderService(storage), noAttention, listDialogs, log, { ...projectPreferences, isPinned: id => id === project.id });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(list.domNode.querySelector('[data-project-id="release"]'));

	fail = true;
	changes.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	const [notice] = notifications.model.getNotifications();
	assert.equal(notice?.severity, Severity.Error);
	assert.equal(notice.message, '无法加载项目。');
	assert.equal(entries[0]?.error, cause);
	assert.ok(list.domNode.querySelector('[data-project-id="release"]'));
	assert.doesNotMatch(list.domNode.textContent ?? '', /无法加载项目|重试/);

	const retry = notice.actions?.primary?.[0];
	assert.equal(retry?.label, '重试');
	assert.equal(retry.keepOpen, true);
	await retry.run();
	assert.deepEqual(notifications.model.getNotifications().map(item => item.id), [notice.id]);

	fail = false;
	await retry.run();
	assert.deepEqual(notifications.model.getNotifications(), []);
	assert.ok(list.domNode.querySelector('[data-project-id="release"]'));
});

test('Code sidebar groups and counts project conversations without reading project details', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'project-summary', flushInterval: 0 });
	storage.store('sessions.code.folderProjectsMigrated', true, StorageScope.PROFILE, StorageTarget.MACHINE);
	const session: ISession = createSession({
		sessionId: 'member', title: 'Member', status: 'active', nextApprovalMode: 'manual',
		chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' } }],
	});
	using sessionsChanged = new Emitter<void>();
	let currentSession = session;
	const pendingArchives = observableValue<ReadonlySet<string>>('pending archives', new Set());
	const management = { ...testSessionLookup, pendingArchives, get sessions() { return [currentSession]; }, untitledSessions: [], state: 'ready', onDidChange: sessionsChanged.event } as unknown as ISessionsManagementService;
	const view = { onDidChange: Event.None, ...testSessionPanes({ code: () => (undefined) }) } as unknown as ISessionsService;
	let watched: readonly string[] = [];
	let pullRequestReads = 0;
	let requests: IResolvedSessionPullRequest[] = [];
	using checksChanged = new Emitter<void>();
	const github = {
		onDidChange: checksChanged.event, getSessionPullRequests: () => { pullRequestReads++; return requests; },
		watchSessionPullRequests(ids: readonly string[]) {
			watched = ids;
			return toDisposable(() => { if (watched === ids) watched = []; });
		},
	} as unknown as IGitHubService;
	const listRequests: unknown[][] = [];
	let detailReads = 0;
	const projects = {
		...emptyProjects,
		list: async (...args) => {
			listRequests.push(args);
			return [{ id: 'release', name: 'Release', revision: 1, archived: false, sessionCount: 1, sessionIds: ['member'], folders: [] }];
		},
		read: async () => { detailReads++; throw new Error('Unexpected project details request'); },
	} satisfies IProjectService;
	let projectHover: HoverContent | undefined;
	const hoverService = {
		setupHover({ anchor, content }: HoverSetupOptions) {
			const update = (next: HoverContent) => {
				if (anchor?.dataset.section === 'project:release') projectHover = next;
			};
			update(content);
			return Object.assign(toDisposable(() => { }), { update, hide() { } });
		},
	} as unknown as IHoverService;
	const pinned = observableValue('release pinned', true);
	const model = new SessionsListModelService(storage);
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', 'code', management, view, github, emptyGroups, storage, projects,
		listCommands, listContextMenus, listCustomViews, listMenus, listNotifications, model,
		new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, {
			state: pinned, getProjectAppearance: (project: ProjectSummary) => project, isPinned: (id: string) => id === 'release' && pinned.get(),
		} as unknown as IProjectsViewService, undefined, hoverService);
	await new Promise<void>(resolve => setImmediate(resolve));
	const projectButton = list.domNode.querySelector<HTMLButtonElement>('[data-project-id="release"] .ash-sessions-list-section-toggle')!;
	const assertProjectConversations = (count: number, label: string) => {
		assert.equal(list.domNode.querySelectorAll('[data-parent-project-id="release"]').length, count);
		assert.ok(typeof projectHover === 'function');
		const hover = projectHover(CancellationToken.None);
		assert.ok(hover && typeof hover !== 'string');
		assert.equal(hover.querySelector('.ash-sessions-list-preview-count')?.textContent, label);
	};
	assertProjectConversations(1, '1 session');
	const member = (section: string) => list.domNode.querySelector(`[data-parent-section="${section}"][data-row-order-id="member"]`);
	const circle = `[data-ash-icon-id="${Lxicon.circle.id}"]`;
	assert.equal(member('recent'), null);
	const projectRow = () => list.domNode.querySelector('[data-parent-project-id="release"][data-row-order-id="member"]')!;
	assert.equal(projectRow().querySelector(circle), null);
	currentSession = copySession(session, { management: { status: 'needsInput', statusChangedAtUnixMs: 10 } });
	sessionsChanged.fire();
	assert.ok(projectRow().querySelector('[data-session-state="needsInput"]'));
	projectButton.click();
	assert.equal(member('recent'), null);
	assert.equal(headerStatus(projectButton), 'Needs input');
	assert.equal(rowStatus(projectButton), 'needsInput');
	const read = observableValue('reply read', false);
	const completed = copySession(session, { management: { status: 'completed', statusChangedAtUnixMs: 11 } });
	currentSession = { ...completed, isRead: read };
	sessionsChanged.fire();
	assert.equal(member('recent'), null);
	assert.equal(headerStatus(projectButton), 'Completed, unread');
	assert.equal(rowStatus(projectButton), 'ready');
	const beforeRead = pullRequestReads;
	read.set(true);
	assert.equal(headerStatus(projectButton), '');
	assert.equal(rowStatus(projectButton), undefined);
	assert.equal(pullRequestReads, beforeRead);
	projectButton.click();
	const reply = projectRow().querySelector('.ash-sessions-list-item')!;
	const beforeUnread = pullRequestReads;
	read.set(false);
	assert.equal(reply.getAttribute('aria-label'), 'Member. Completed, unread');
	assert.equal(reply.closest('[role="treeitem"]')?.getAttribute('aria-label'), reply.getAttribute('aria-label'));
	assert.equal(headerStatus(projectButton), '');
	assert.equal(pullRequestReads, beforeUnread);
	projectButton.click();
	const workingSession = currentSession = copySession(session, { management: { status: 'working', statusChangedAtUnixMs: 12 } });
	sessionsChanged.fire();
	assert.equal(headerStatus(projectButton), 'Working');
	requests = [{
		uri: URI.parse('https://github.com/owner/repo/pull/1'), owner: 'owner', repo: 'repo', number: 1, title: 'Check PR',
		state: 'open', status: { hasFailingChecks: true }, icon: computePullRequestIcon('open', { hasFailingChecks: true }),
	}];
	checksChanged.fire();
	assert.equal(headerStatus(projectButton), 'Checks failed');
	currentSession = copySession(session, { management: { status: 'failed', statusChangedAtUnixMs: 13 } });
	sessionsChanged.fire();
	assert.equal(headerStatus(projectButton), 'Failed');
	requests = [];
	currentSession = workingSession;
	sessionsChanged.fire();
	assert.equal(rowStatus(projectButton), 'working');
	projectButton.click();
	assert.equal(headerStatus(projectButton), '');
	assert.equal(rowStatus(projectButton), undefined);
	assert.equal(projectButton.getAttribute('aria-expanded'), 'true');
	assert.ok(projectRow().querySelector('[data-session-state="working"]'));
	currentSession = copySession(session, { management: { status: 'readyForReview', statusChangedAtUnixMs: 13 } });
	sessionsChanged.fire();
	assert.match(projectRow().querySelector('.ash-sessions-list-item')!.getAttribute('aria-label')!, /Ready for review/);
	assert.ok(projectRow().querySelector('[data-session-state="ready"]'));
	projectButton.click();
	assert.equal(headerStatus(projectButton), 'Ready for review, unread');
	projectButton.click();
	pendingArchives.set(new Set(['member']), undefined);
	assert.equal(member('recent'), null);
	assertProjectConversations(0, '0 sessions');
	currentSession = copySession(session, { status: 'archived' });
	sessionsChanged.fire();
	pendingArchives.set(new Set(), undefined);
	assertProjectConversations(0, '0 sessions');
	assert.equal(projectButton.hasAttribute('aria-expanded'), false);
	assert.equal(projectButton.closest('[role="treeitem"]')?.hasAttribute('aria-expanded'), false);
	projectButton.click();
	assert.equal(projectButton.hasAttribute('aria-expanded'), false);
	currentSession = session;
	sessionsChanged.fire();
	assertProjectConversations(1, '1 session');
	assert.equal(projectButton.getAttribute('aria-expanded'), 'true');
	model.setGrouping('code', 'status');
	assert.deepEqual(watched, ['member']);
	assertProjectConversations(1, '1 session');
	pinned.set(false, undefined);
	assert.equal(list.domNode.querySelector('[data-project-id]'), null);
	assert.ok(member('grouping:status:idle')?.querySelector('[data-session-state="idle"]'));
	currentSession = { ...completed, isRead: read };
	sessionsChanged.fire();
	assert.ok(member('grouping:status:ready'));
	read.set(true);
	assert.ok(member('grouping:status:idle'));
	assert.equal(member('grouping:status:ready'), null);
	currentSession = copySession(session, { management: { status: 'needsInput', statusChangedAtUnixMs: 14 } });
	sessionsChanged.fire();
	const actionable = member('grouping:status:needsInput')!.querySelector<HTMLButtonElement>('.ash-sessions-list-item')!;
	assert.equal(rowStatus(actionable), 'needsInput');
	currentSession = copySession(session, { management: { status: 'failed', statusChangedAtUnixMs: 15 } });
	sessionsChanged.fire();
	assert.equal(rowStatus(actionable), 'failed');
	currentSession = session;
	sessionsChanged.fire();
	model.setGrouping('code', 'projects');
	assert.deepEqual(watched, []);
	assert.ok(member('recent'));
	pinned.set(true, undefined);
	assert.equal(member('recent'), null);
	assertProjectConversations(1, '1 session');
	assert.deepEqual(listRequests, [['code']]);
	assert.equal(detailReads, 0);

	currentSession = copySession(session, {
		chats: [
			{ threadId: 'root', status: 'active', origin: { type: 'root' }, management: { status: 'completed', statusChangedAtUnixMs: 0 } },
			{
				threadId: 'child', status: 'active', origin: { type: 'fork', parentThreadId: 'root', parentSequence: 1 },
				management: { status: 'completed', statusChangedAtUnixMs: 16 }
			},
		],
	});
	sessionsChanged.fire();
	const root = projectRow().querySelector<HTMLButtonElement>('.ash-sessions-list-item')!;
	assert.equal(rowStatus(root), 'idle', 'The expanded root has already been read');
	const toggle = projectRow().querySelector<HTMLButtonElement>('[aria-label="Collapse branches"]')!;
	toggle.click();
	assert.equal(rowStatus(root), 'ready');
	assert.match(root.getAttribute('aria-label')!, /unread/);
	toggle.click();
	assert.equal(rowStatus(root), 'idle');
});

test('session shortcuts leave modal editors and terminal navigation alone in the Agent Window', () => {
	using context = new ContextKeyService();
	const window = context.createKey<boolean>('isSessionsWindow', false);
	const modal = context.createKey<boolean>('editorPartModalVisible', false);
	const terminal = context.createKey<boolean>('terminalFocus', false);
	const rules = KeybindingsRegistry.getKeybindings();
	for (const command of ['sessionsViewPane.navigatePreviousSession', 'sessionsViewPane.navigateNextSession']) {
		assert.ok(CommandsRegistry.getCommand(command));
		assert.ok(!rules.some(rule => rule.kind === KeybindingRuleKind.Command && rule.command === command));
	}
	const modifier = isMacintosh ? KeyMod.WinCtrl : KeyMod.Alt;
	for (let digit = 0; digit <= 9; digit++) {
		const command = digit === 0 ? 'sessions.showSessionsPicker' : 'sessionsViewPane.openSessionAtIndex' + digit;
		const rule = rules.find(candidate => candidate.kind === KeybindingRuleKind.Command && candidate.command === command);
		assert.ok(rule?.when, command);
		if (digit) assert.deepEqual(rule.keybinding, decodeKeybinding(modifier | (KeyCode.Digit0 + digit), operatingSystem));
		assert.equal(context.contextMatchesRules(rule.when), false, command);
		window.set(true);
		assert.equal(context.contextMatchesRules(rule.when), true, command);
		modal.set(true);
		assert.equal(context.contextMatchesRules(rule.when), false, command);
		modal.reset();
		terminal.set(true);
		assert.equal(context.contextMatchesRules(rule.when), false, command);
		window.reset();
		terminal.reset();
	}
});

test('Collapsed rows show only the highest priority status, independent of traversal order', () => {
	const ranked = [
		{ state: 'needsInput' },
		{ state: 'failed' },
		{ state: 'failed', failingCI: true },
		{ state: 'ready' },
		{ state: 'working' },
	] as const;
	for (const [index, expected] of ranked.entries()) {
		const candidates = ranked.slice(index);
		assert.equal(getSessionsAggregateStatus(candidates), expected);
		assert.equal(getSessionsAggregateStatus(candidates.reverse()), expected);
	}
	assert.equal(getSessionsAggregateStatus([undefined, { state: 'idle' }]), undefined);
});

test('Status groups use reply read state, execution and pending reviews', () => {
	const session = createSession({
		sessionId: 'session', title: 'Session', status: 'active', nextApprovalMode: 'manual',
		chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' } }],
	});
	assert.equal(getSessionListStatus(session).state, 'idle');
	assert.equal(getSessionListStatus(session, { pendingReview: true }).state, 'ready');
	for (const status of ['completed', 'readyForReview'] as const) {
		const reply = copySession(session, { management: { status, statusChangedAtUnixMs: 10 } });
		assert.equal(getSessionListStatus(reply).state, 'ready');
		assert.equal(getSessionListStatus({ ...reply, isRead: constObservable(true) }).state, 'idle');
	}
	for (const status of ['stopped', 'idle'] as const) {
		assert.equal(getSessionListStatus(copySession(session, { management: { status, statusChangedAtUnixMs: 10 } })).state, 'idle');
	}
	for (const status of ['needsInput', 'failed', 'working'] as const) {
		const active = copySession(session, { management: { status, statusChangedAtUnixMs: 10 } });
		assert.equal(getSessionListStatus(active, { pendingReview: true }).state, status);
	}
});

test('Needs Attention and pinned sessions share a single scrollable tree', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using aria = setARIAContainer(dom.window.document.body);
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'attention', flushInterval: 0 });
	using catalogChanged = new Emitter<void>();
	using checksChanged = new Emitter<void>();
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using locale = toDisposable(resetNlsResolver);

	const makeSession = (sessionId: string, needsInput = false): ISession => createSession({
		sessionId, title: sessionId, status: 'active', nextApprovalMode: 'manual',
		chats: [
			{ threadId: 'root', status: 'active', origin: { type: 'root' } },
			{
				threadId: 'question', title: 'Question thread', status: 'active', origin: { type: 'fork', parentThreadId: 'root', parentSequence: 1 },
				management: needsInput ? { status: 'needsInput', statusChangedAtUnixMs: 1 } : undefined
			},
		],
	});
	const waiting = makeSession('waiting', true);
	const ci = makeSession('ci');
	const pinned = makeSession('pinned', true);
	const chat = makeSession('chat', true);
	let sessions = [waiting, ci, pinned, chat];
	const management = { ...testSessionLookup, pendingArchives: noPendingArchives, get sessions() { return sessions; }, untitledSessions: [], state: 'ready', onDidChange: catalogChanged.event } as unknown as ISessionsManagementService;
	const opened: [string, string | undefined][] = [];
	const view = {
		onDidChange: Event.None, ...testSessionPanes({ grid: () => ({ visibleSelections: [] }) }),
		openSession: async (sessionId: string, threadId: string) => { opened.push([sessionId, threadId]); },
	} as unknown as ISessionsService;
	let failing = true;
	const request: IResolvedSessionPullRequest = {
		uri: URI.parse('https://github.com/owner/repo/pull/1'), owner: 'owner', repo: 'repo', number: 1, title: 'Check PR',
		headCommit: 'first', state: 'open', status: { hasFailingChecks: true }, icon: computePullRequestIcon('open', { hasFailingChecks: true }),
	};
	const github = { onDidChange: checksChanged.event, getSessionPullRequests: (id: string) => failing && id === ci.sessionId ? [request] : [] } as unknown as IGitHubService;
	const indicator = new BlockedSessionsIndicatorModel(management, view, github, storage);
	const model = new SessionsListModelService(storage);
	model.pinSession(pinned);
	const groups = { ...emptyGroups, getGroups: () => [{ sectionId: 'work', name: 'Work', sessionIds: ['waiting'] }] } as unknown as ISessionGroupsService;
	const catalogRow = (session: ISession, title: string): SessionsCatalogRow => ({
		id: `session:${session.sessionId}`, sessionId: session.sessionId, title, selected: false,
		organization: () => undefined, getActions: () => [],
		open: threadId => { opened.push([session.sessionId, threadId]); },
	});
	const chatRow = catalogRow(chat, 'Chat conversation');
	const projects = ['one', 'two'].map(key => ({ key, title: key, rows: [chatRow], loading: false, historyComplete: true }));
	let menu: IContextMenuDelegate | undefined;
	const contextMenu = { showContextMenu: (delegate: IContextMenuDelegate) => { menu = delegate; } } as IContextMenuService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', {
		catalog: {
			snapshot: constObservable({
				sections: [
					{ key: 'pinned', rows: [catalogRow(pinned, 'Pinned conversation')], projects },
					{ key: 'group:work', rows: [catalogRow(waiting, 'Question thread')], projects: [] },
					{ key: 'recent', rows: [catalogRow(ci, 'Question about CI'), chatRow, catalogRow(waiting, 'Question thread')], projects: [] },
				], loading: false
			}), loadMore() { }
		},
		accessibility: chatCatalogAccessibility,
	}, management, view, github, groups, storage, emptyProjects, listCommands, contextMenu, listCustomViews, listMenus, listNotifications, model, new SessionSectionOrderService(storage), indicator, listDialogs, listLog, projectPreferences);
	const tree = () => model.readTree('chat')!;
	const attention = () => tree().find(section => section.id === 'attention');
	const alertSessions = () => attention()?.children?.map(row => row.sessionId).sort();
	const attentionAction = (): IAction => {
		list.domNode.querySelector<HTMLButtonElement>('.ash-sessions-list-more button[aria-haspopup="menu"]')!.click();
		const show = menu?.getActions().find(action => action.id === 'sessions.list.show');
		assert.ok(show instanceof SubmenuAction);
		menu?.onHide?.(true);
		const action = show.actions.find(action => action.id === 'sessions.list.showAttentionGroup');
		assert.ok(action);
		return action;
	};

	using navigation = new InstantiationService();
	using context = new ContextKeyService();
	AgentWindowModeContext.bindTo(context).set('chat');
	navigation.registerInstance(IContextKeyService, context);
	navigation.registerInstance(ISessionsListModelService, model);
	for (const action of ['navigateNextSession', 'navigatePreviousSession', 'openSessionAtIndex9', 'openSessionAtIndex5']) {
		navigation.invokeFunction(CommandsRegistry.getCommand('sessionsViewPane.' + action)!);
	}
	// Navigation skips the collapsed project's member and starts at the nearest visible edge.
	assert.deepEqual(opened.map(([id]) => id), ['pinned', 'ci', 'ci']);
	opened.length = 0;
	assert.equal(attention(), undefined);
	assert.equal(attentionAction().checked, false);
	assert.equal(attentionAction().label, '需要处理');
	const waitingButton = (section: string) => list.domNode.querySelector<HTMLButtonElement>(
		`[data-parent-section="${section}"][data-item="session:waiting"] .ash-sessions-list-item`)!;
	assert.equal(rowStatus(waitingButton('group:work')), 'needsInput');
	assert.ok(list.domNode.querySelector('[data-row-order-id="ci"] [data-session-state="failed"]'));
	const enable = attentionAction();
	waitingButton('group:work').focus();
	await enable.run();
	assert.equal(new SessionsListModelService(storage).showAttentionGroup, true);
	assert.equal(attention()?.label, '需要处理');
	assert.equal(tree().find(section => section.id === 'recent')?.children?.length, 0);
	assert.deepEqual(alertSessions(), ['chat', 'ci', 'waiting']);
	assert.equal(tree()[0].id, 'pinned');
	model.setGrouping('chat', 'status');
	assert.equal(attention(), undefined);
	const actionable = tree().filter(section => section.label === '需要处理');
	assert.equal(actionable.length, 1);
	assert.deepEqual(actionable[0].children?.map(row => row.sessionId).sort(), ['chat', 'ci', 'waiting']);
	assert.equal(rowStatus(waitingButton('grouping:status:needsInput')), 'needsInput');
	assert.ok(list.domNode.querySelector('[data-row-order-id="ci"] [data-session-state="failed"]'));
	model.setGrouping('chat', 'projects');
	assert.equal(rowStatus(waitingButton('attention')), 'needsInput');
	const trees = list.domNode.querySelectorAll('[role="tree"]');
	assert.equal(trees.length, 1);
	assert.equal(list.domNode.querySelectorAll('[role="listbox"]').length, 0);
	assert.ok(trees[0].closest('.ash-scrollbar-viewport'));
	const button = waitingButton('attention');
	assert.equal(button.closest('[role="tree"]'), trees[0]);
	assert.ok(trees[0].querySelector('[data-section="pinned"]'));
	assert.equal(button.textContent, 'Question thread');
	assert.equal(dom.window.document.activeElement, button);
	button.click();
	const chatButton = [...list.domNode.querySelectorAll<HTMLButtonElement>('[data-parent-section="attention"] .ash-chat-navigation-item')]
		.find(candidate => candidate.textContent?.includes('Chat conversation'));
	assert.ok(chatButton);
	chatButton.click();
	assert.deepEqual(opened, [['waiting', 'question'], ['chat', 'question']]);

	button.focus();
	button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
	assert.equal(dom.window.document.activeElement, button);
	assert.equal(list.domNode.querySelector('.ash-tree-find-widget'), null);

	const ignored = indicator.ignore(indicator.blockedSessions.get().filter(alert => alert.session.sessionId === 'waiting'));
	assert.ok(ignored);
	assert.deepEqual(alertSessions(), ['chat', 'ci']);
	assert.equal(waitingButton('group:work').textContent, 'Question thread');
	ignored();
	assert.deepEqual(alertSessions(), ['chat', 'ci', 'waiting']);
	failing = false;
	checksChanged.fire();
	assert.deepEqual(alertSessions(), ['chat', 'waiting']);

	sessions = [makeSession('waiting'), ci, pinned, chat];
	catalogChanged.fire();
	assert.deepEqual(alertSessions(), ['chat']);
	await attentionAction().run();
	assert.equal(attention(), undefined);
	assert.equal(new SessionsListModelService(storage).showAttentionGroup, false);
});

test('Chat sidebar keeps the artifact icon separate from the conversation status', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'chat-icons', flushInterval: 0 });
	const owner = { sessionId: 'chat', threadId: 'root' };
	const row: SessionsCatalogRow = {
		id: 'chat', sessionId: owner.sessionId, rootThreadId: owner.threadId,
		title: 'Sales', selected: false, organization: () => undefined, getActions: () => [], open() { },
	};
	const catalog = (entry: SessionsCatalogRow): SessionsCatalogSnapshot => ({
		sections: [{ key: 'recent', rows: [entry], projects: [] }],
		loading: false,
	});
	const withStatus = (status: 'readyForReview' | 'needsInput' | 'failed' | 'working' | 'completed') => {
		const source = createSession({
			sessionId: owner.sessionId, status: 'active', title: row.title, nextApprovalMode: 'manual',
			management: { status, statusChangedAtUnixMs: 1 }, chats: [],
		});
		return { ...row, status: getSessionListStatus(source) };
	};
	const review = withStatus('readyForReview');
	const snapshot = observableValue('artifactIcons', catalog(review));
	await saveArtifactSessionBinding(storage, { ...owner, kind: 'sheet', resource: URI.file('/first.csv') });
	const management = { ...testSessionLookup, pendingArchives: noPendingArchives, sessions: [], untitledSessions: [], state: 'ready', onDidChange: Event.None } as unknown as ISessionsManagementService;
	const view = { ...testSessionPanes({}), onDidChange: Event.None } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as IGitHubService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', {
		catalog: { snapshot, loadMore() { } },
		accessibility: chatCatalogAccessibility,
	}, management, view, github, emptyGroups, storage, emptyProjects, listCommands, listContextMenus, listCustomViews, listMenus, listNotifications,
		new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences);
	const icon = () => list.domNode.querySelector('.ash-sessions-list-detail [data-ash-icon-id]')?.getAttribute('data-ash-icon-id');
	const button = list.domNode.querySelector('.ash-sessions-list-item')!;
	assert.equal(button.querySelector('[data-ash-icon-id]'), null);
	assert.equal(icon(), Lxicon.sheetLarge.id);
	assert.equal(list.domNode.querySelector('[data-ash-icon-id="code-review"]'), null);
	assert.match(button.getAttribute('aria-label')!, /Ready for review/);
	await saveArtifactSessionBinding(storage, { ...owner, kind: 'sheet', resource: URI.file('/second.csv') });
	assert.equal(icon(), Lxicon.sheetLarge.id);
	snapshot.set(catalog(row), undefined);
	assert.equal(icon(), Lxicon.sheetLarge.id);
	const doc = URI.file('/report.docx');
	await saveArtifactSessionBinding(storage, { ...owner, kind: 'docs', resource: doc });
	assert.equal(icon(), Lxicon.artifacts.id);
	assert.equal(button.getAttribute('aria-description'), 'Sheets × 2 · Docs × 1');
	snapshot.set(catalog(withStatus('needsInput')), undefined);
	assert.equal(icon(), Lxicon.artifacts.id);
	removeArtifactSessionBindings(storage, owner.sessionId, new Set([doc.toString()]));
	assert.equal(rowStatus(button), 'needsInput');
	assert.equal(icon(), Lxicon.sheetLarge.id);
	snapshot.set(catalog(row), undefined);
	assert.equal(icon(), Lxicon.sheetLarge.id);
	removeArtifactSessionBindings(storage, owner.sessionId);
	assert.equal(icon(), undefined);
	assert.equal(button.hasAttribute('aria-description'), false);
	snapshot.set(catalog(review), undefined);
	assert.equal(icon(), undefined);
	assert.match(button.getAttribute('aria-label')!, /Ready for review/);
	snapshot.set(catalog(row), undefined);
	await saveArtifactSessionBinding(storage, { ...owner, kind: 'slides', resource: URI.parse('ash-artifacts:/slides/deck') });
	assert.equal(icon(), Lxicon.slidesLarge.id);
	snapshot.set(catalog(withStatus('failed')), undefined);
	assert.equal(rowStatus(button), 'failed');
	snapshot.set(catalog(withStatus('working')), undefined);
	assert.equal(rowStatus(button), 'working');
	assert.equal(icon(), Lxicon.slidesLarge.id);
	snapshot.set(catalog(withStatus('completed')), undefined);
	assert.equal(rowStatus(button), 'idle');
	assert.equal(icon(), Lxicon.slidesLarge.id);
	snapshot.set(catalog(row), undefined);
	assert.equal(icon(), Lxicon.slidesLarge.id);
	removeArtifactSessionBindings(storage, owner.sessionId);
	assert.equal(icon(), undefined);
	registerUntitledArtifact(storage, doc, () => true);
	await saveArtifactSessionBinding(storage, { ...owner, kind: 'docs', resource: doc });
	assert.equal(icon(), Lxicon.docsLarge.id);
	resolveUntitledArtifact(storage, doc, false);
	assert.equal(icon(), undefined);
});

test('a catalog rename only rebinds the changed conversation and keeps live sources current', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using lifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'chat-rename', flushInterval: 0 });
	const reads: string[] = [];
	const actions: string[] = [];
	const live = observableValue<SessionsCatalogRow['status']>('conversation status', undefined);
	const row = (id: string): SessionsCatalogRow => ({
		id, title: id, selected: false, open() { }, organization: () => undefined,
		getActions: () => { actions.push(id); return []; },
		readStatus: reader => { reads.push(id); return id === 'Second' ? live.read(reader) : undefined; },
	});
	const catalog = (...rows: SessionsCatalogRow[]): SessionsCatalogSnapshot => ({ loading: false, sections: [{ key: 'recent', projects: [], rows }] });
	const first = row('First');
	const second = row('Second');
	const snapshot = observableValue('rename', catalog(first, second));
	const management = { ...testSessionLookup, pendingArchives: noPendingArchives, sessions: [], untitledSessions: [], state: 'ready', onDidChange: Event.None } as unknown as ISessionsManagementService;
	const view = { ...testSessionPanes({}), onDidChange: Event.None } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as IGitHubService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', {
		catalog: { snapshot, loadMore() { } }, accessibility: chatCatalogAccessibility,
	}, management, view, github, emptyGroups, storage, emptyProjects, listCommands, listContextMenus, listCustomViews, listMenus, listNotifications,
		new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences, menuContexts);
	const button = list.domNode.querySelector<HTMLButtonElement>('[data-item="Second"] .ash-sessions-list-item')!;
	assert.ok(button.closest('.ash-tree-row[data-tree-depth="2"]'));
	reads.length = 0;
	const renamed = { ...first, title: 'Renamed' };
	snapshot.set(catalog(renamed, { ...second, getActions: () => { actions.push('updated'); return []; } }), undefined);
	assert.deepEqual(reads, ['First']);
	assert.match(list.domNode.textContent!, /Renamed/);
	button.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
	assert.deepEqual(actions, ['updated']);
	live.set({ state: 'working', label: 'Working' }, undefined);
	assert.equal(rowStatus(button), 'working');
	assert.deepEqual(reads, ['First', 'Second']);
	snapshot.set(catalog(renamed, { ...second, readStatus: () => ({ state: 'ready', label: 'Unread' }) }), undefined);
	live.set(undefined, undefined);
	assert.equal(rowStatus(button), 'ready');
	assert.deepEqual(reads, ['First', 'Second']);
});

test('recycling a conversation cancels pending menu actions and binds the button to its new target', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using lifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'chat-recycling', flushInterval: 0 });
	const pending = new DeferredPromise<readonly IAction[]>();
	let request: AbortSignal | undefined;
	const opened: string[] = [];
	const menus: IContextMenuDelegate[] = [];
	const contextMenus = { showContextMenu: (menu: IContextMenuDelegate) => { menus.push(menu); } } as IContextMenuService;
	const catalog = (id: string): SessionsCatalogSnapshot => ({
		loading: false,
		sections: [{
			key: 'recent', projects: [], rows: [{
				id, title: id, selected: false, open() { opened.push(id); }, organization: () => undefined,
				getActions: signal => { request = signal; return pending.p; },
			}]
		}],
	});
	const snapshot = observableValue('menu-recycling', catalog('First'));
	const management = { ...testSessionLookup, pendingArchives: noPendingArchives, sessions: [], untitledSessions: [], state: 'ready', onDidChange: Event.None } as unknown as ISessionsManagementService;
	const view = { ...testSessionPanes({}), onDidChange: Event.None } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as IGitHubService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', {
		catalog: { snapshot, loadMore() { } }, accessibility: chatCatalogAccessibility,
	}, management, view, github, emptyGroups, storage, emptyProjects, listCommands, contextMenus, listCustomViews, listMenus, listNotifications,
		new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences, menuContexts);
	const button = list.domNode.querySelector<HTMLButtonElement>('[data-item="First"] .ash-sessions-list-item')!;
	button.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
	assert.equal(request?.aborted, false);
	snapshot.set(catalog('Second'), undefined);
	assert.equal(request?.aborted, true);
	assert.equal(list.domNode.querySelector('[data-item="Second"] .ash-sessions-list-item'), button);
	await pending.complete([{ id: 'stale', label: 'First', tooltip: '', enabled: true, run() { } }]);
	await Promise.resolve();
	assert.equal(menus.length, 0);
	button.click();
	assert.deepEqual(opened, ['Second']);
});

test('Chat sidebar updates the session preview and keeps only More in the toolbar across pin changes', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'chat-preview', flushInterval: 0 });
	const updatedAt = new Date('2026-01-05T14:00:00Z');
	const createdAt = new Date('2026-01-04T13:00:00Z');
	const row: SessionsCatalogRow = {
		id: 'chat-preview', title: 'Chat conversation', selected: false,
		createdAt: createdAt.getTime(), updatedAt: updatedAt.getTime(), pinned: true, setPinned() { },
		organization: () => undefined, getActions: () => [], open() { },
	};
	const catalog = (conversation: SessionsCatalogRow, projectTitle: string, projectUpdatedAt?: number, projectRows = [conversation]): SessionsCatalogSnapshot => ({
		sections: [
			{ key: 'recent', rows: [conversation], projects: [] },
			{
				key: 'pinned', rows: conversation.pinned ? [conversation] : [], projects: [{
					key: 'research', title: projectTitle, rows: projectRows, loading: false, historyComplete: true,
					preview: { description: 'Project notes', conversationCount: 8, updatedAt: projectUpdatedAt },
				}]
			},
		],
		loading: false,
	});
	const snapshot = observableValue('chatPreviewCatalog', catalog(row, 'Research'));
	const groups = { ...emptyGroups, getGroups: () => [{ sectionId: 'writing', name: 'Writing', sessionIds: ['draft'] }] };
	const listModel = new SessionsListModelService(storage);
	const hovers = new Map<HTMLElement, HoverContent>();
	const hoverService = {
		setupHover({ target, content, anchor, delay, groupId }: HoverSetupOptions) {
			assert.equal(anchor, target.closest('.ash-sessions-list-row, .ash-sessions-list-project-row'));
			assert.equal(delay, undefined, 'Use the configured window delay');
			assert.equal(groupId, undefined, 'Each preview should wait for a pause');
			assert.equal(hovers.has(target), false);
			hovers.set(target, content);
			return Object.assign(toDisposable(() => { hovers.delete(target); }), {
				update(nextContent: HoverContent) { hovers.set(target, nextContent); },
			});
		},
	} as IHoverService;
	const management = { ...testSessionLookup, pendingArchives: noPendingArchives, sessions: [], untitledSessions: [], state: 'ready', onDidChange: Event.None } as unknown as ISessionsManagementService;
	const view = { ...testSessionPanes({}), onDidChange: Event.None } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as IGitHubService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', {
		catalog: { snapshot, loadMore() { } },
		accessibility: chatCatalogAccessibility,
	}, management, view, github, groups, storage, emptyProjects, listCommands, listContextMenus, listCustomViews, listMenus, listNotifications,
		listModel, new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences, undefined, hoverService);
	const button = list.domNode.querySelector<HTMLButtonElement>('[data-item="chat-preview"] .ash-sessions-list-item')!;
	const rowActions = (section: string) => [...list.domNode.querySelectorAll<HTMLElement>(`.ash-sessions-list-row[data-parent-section="${section}"] .ash-sessions-list-actions [data-action-id]`)].map(action => action.dataset.actionId);
	assert.deepEqual(rowActions('pinned'), ['sessions.list.more']);
	const preview = (target = button) => {
		const render = hovers.get(target);
		assert.ok(typeof render === 'function');
		const card = render(CancellationToken.None);
		assert.ok(card && typeof card !== 'string');
		assert.equal(card.className, 'ash-sessions-list-preview');
		return card;
	};
	assert.equal(button.hasAttribute('title'), false);
	const initial = preview();
	const initialHeading = initial.querySelector('.ash-sessions-list-preview-heading');
	assert.equal(initialHeading?.querySelector('strong')?.textContent, row.title);
	assert.equal(initialHeading?.querySelector('time')?.dateTime, updatedAt.toISOString());
	assert.equal(initial.querySelector('.ash-sessions-list-preview-project')?.textContent, 'Research');
	assert.deepEqual([...initial.children].map(child => child.localName), ['div', 'div']);
	const project = () => list.domNode.querySelector<HTMLButtonElement>('[data-project-id="research"] .ash-sessions-list-section-toggle')!;
	assert.equal(project().hasAttribute('title'), false);
	assert.deepEqual([...preview(project()).children].map(child => child.textContent), ['Research', 'Project notes', '1 chat']);

	snapshot.set(catalog({ ...row, title: 'Updated conversation', updatedAt: undefined }, 'New project name', updatedAt.getTime()), undefined);
	assert.equal(list.domNode.querySelector('[data-item="chat-preview"] .ash-sessions-list-item'), button);
	const updated = preview();
	assert.equal(updated.querySelector('strong')?.textContent, 'Updated conversation');
	assert.equal(updated.querySelector<HTMLTimeElement>('.ash-sessions-list-preview-heading > time')?.dateTime, createdAt.toISOString());
	assert.equal(updated.querySelector('.ash-sessions-list-preview-project')?.textContent, 'New project name');
	const updatedProject = preview(project());
	assert.equal(updatedProject.querySelector('.ash-sessions-list-preview-heading > strong')?.textContent, 'New project name');
	assert.equal(updatedProject.querySelector<HTMLTimeElement>('.ash-sessions-list-preview-heading > time')?.dateTime, updatedAt.toISOString());
	assert.deepEqual([...updatedProject.children].slice(1).map(child => child.textContent), ['Project notes', '1 chat']);
	assert.equal(list.domNode.querySelector('[data-parent-project="project:research"]'), null);
	assert.ok(list.domNode.querySelector('[data-item="chat-preview"] [data-session-state="idle"]'));
	const unpinned = { ...row, pinned: false };
	snapshot.set(catalog(unpinned, 'Research'), undefined);
	if (project().getAttribute('aria-expanded') === 'false') project().click();
	const child = () => list.domNode.querySelector('[data-parent-project="project:research"]')!;
	assert.equal(list.domNode.querySelector('[data-parent-section="recent"]'), null);
	assert.deepEqual(rowActions('catalog-project:research'), ['sessions.list.more']);
	assert.ok(child().querySelector('[data-session-state="idle"]'));
	const active: SessionsCatalogRow = { ...unpinned, selected: true, status: { state: 'needsInput', label: 'Question' } };
	const projectChat = () => child().querySelector<HTMLButtonElement>('.ash-sessions-list-item')!;
	const recentChat = () => list.domNode.querySelector<HTMLButtonElement>('[data-parent-section="recent"] .ash-sessions-list-item')!;
	const assertCurrent = (expected: HTMLButtonElement) => {
		const current = list.domNode.querySelectorAll('.ash-sessions-list-item[aria-current="page"]');
		assert.equal(current.length, 1);
		assert.ok(current[0] === expected);
	};
	projectChat().click();
	snapshot.set(catalog(active, 'Research'), undefined);
	assertCurrent(projectChat());
	assert.equal(rowStatus(projectChat()), 'needsInput');
	snapshot.set(catalog({ ...active, pinned: true }, 'Research'), undefined);
	const pinned = list.domNode.querySelector<HTMLButtonElement>('[data-parent-section="pinned"] .ash-sessions-list-item')!;
	assert.equal(pinned.textContent, row.title);
	assert.equal(recentChat(), null);
	assert.equal(list.domNode.querySelector('[data-parent-project="project:research"]'), null);
	assertCurrent(pinned);
	snapshot.set(catalog(active, 'Research'), undefined);
	if (project().getAttribute('aria-expanded') === 'false') project().click();
	assert.equal(recentChat(), null);
	projectChat().click();
	assertCurrent(projectChat());
	project().focus();
	project().click();
	assert.equal(list.domNode.querySelector('.ash-sessions-list-item[aria-current="page"]'), null);
	assert.equal(headerStatus(project()), 'Question');
	const live = observableValue<SessionsCatalogRow['status']>('live chat status', undefined);
	let statusReads = 0;
	snapshot.set(catalog({ ...active, status: undefined, readStatus: reader => { statusReads++; return live.read(reader); } }, 'Research'), undefined);
	assert.equal(headerStatus(project()), '');
	live.set({ state: 'ready', label: 'Unread' });
	assert.equal(headerStatus(project()), 'Unread');
	assert.equal(dom.window.document.activeElement, project());
	project().click();
	assertCurrent(projectChat());
	assert.equal(project().getAttribute('aria-expanded'), 'true');
	statusReads = 0;
	live.set({ state: 'working', label: 'Working' });
	assert.equal(statusReads, 1, 'Only the expanded child reads the live status');
	assert.equal(headerStatus(project()), '');
	assert.equal(rowStatus(projectChat()), 'working');
	const pinnedHeader = list.domNode.querySelector<HTMLButtonElement>('[data-section="pinned"] button')!;
	pinnedHeader.click();
	assert.equal(project(), null);
	assert.equal(headerStatus(pinnedHeader), 'Working');
	statusReads = 0;
	live.set({ state: 'ready', label: 'Unread' });
	assert.equal(statusReads, 1);
	assert.equal(headerStatus(pinnedHeader), 'Unread');
	pinnedHeader.click();
	assert.equal(headerStatus(pinnedHeader), '');
	assert.equal(project().getAttribute('aria-expanded'), 'true');
	assert.equal(rowStatus(projectChat()), 'ready');
	const filed = { ...active, sessionId: 'draft' };
	const grouped = catalog(filed, 'Research');
	snapshot.set({ ...grouped, sections: [...grouped.sections, { key: 'group:writing', rows: [filed], projects: [] }] }, undefined);
	const headings = () => Array.from(list.domNode.querySelectorAll('[data-section] > h3'), heading => heading.textContent);
	assert.deepEqual(headings(), ['Pinned', 'Research', 'Writing', 'Ungrouped']);
	statusReads = 0;
	live.set(undefined);
	assert.equal(statusReads, 0, 'The previous conversation is no longer observed');
	assert.equal(child(), null);
	const inGroup = () => list.domNode.querySelector<HTMLButtonElement>('[data-parent-section="group:writing"] .ash-sessions-list-item')!;
	assertCurrent(inGroup());
	assert.equal(preview(inGroup()).querySelector('.ash-sessions-list-preview-project')?.textContent, 'Research');
	listModel.setGrouping('chat', 'none');
	assert.deepEqual(headings(), ['Pinned', 'Research', 'Recents']);
	assertCurrent(projectChat());
	listModel.setGrouping('chat', 'projects');
	assertCurrent(inGroup());
	snapshot.set(catalog(row, 'New project name', updatedAt.getTime(), []), undefined);
	assert.equal(project().hasAttribute('aria-expanded'), false);
	assert.equal(project().closest('[role="treeitem"]')?.hasAttribute('aria-expanded'), false);
	assert.equal(list.domNode.querySelector('[data-parent-project-id="research"]'), null);
	assert.deepEqual([...preview(project()).children].slice(1).map(child => child.textContent), ['Project notes', '0 chats']);
});

test('Session preview requests Code branch metadata on open and preserves project detail order', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	const { document } = dom.window;
	const branch = observableValue<SessionGitBranch | undefined>('branch', undefined);
	const branchHistoryReads: (true | undefined)[] = [];
	const description = new DeferredPromise<string>();
	const timestamp = Date.UTC(2026, 0, 5);
	const renderCode = createSessionPreviewHover(document, {
		kind: 'codeConversation', title: 'Fix tests', projectName: 'Research', timestamp,
		branch: { value: branch, resolve: options => { branchHistoryReads.push(options?.allowHistoryRead); } },
	});
	renderCode(CancellationToken.Cancelled);
	assert.deepEqual(branchHistoryReads, []);
	const code = renderCode(CancellationToken.None);
	assert.deepEqual(branchHistoryReads, [true]);
	const chatProject = createSessionPreviewHover(document, {
		kind: 'project', mode: 'chat', title: 'Research', details: {
			conversationCount: 2,
			descriptionSource: { key: 'description', load: () => description.p },
		},
	})(CancellationToken.None);
	const codeProject = createSessionPreviewHover(document, {
		kind: 'project', mode: 'code', title: 'Research', details: { conversationCount: 15, updatedAt: timestamp },
		paths: {
			folders: [URI.file('/home/test/work/research')],
			formatPath: () => ({ label: '~/work/research', basename: 'research' }),
		},
	})(CancellationToken.None);
	document.body.append(code, chatProject, codeProject);

	const codeHeading = code.querySelector('.ash-sessions-list-preview-heading')!;
	assert.equal(codeHeading.querySelector('strong')?.textContent, 'Fix tests');
	assert.equal(codeHeading.querySelector('time')?.dateTime, new Date(timestamp).toISOString());
	assert.deepEqual([...code.children].slice(1).map(child => child.textContent), ['Research']);
	branch.set({ kind: 'current', name: 'work' });
	await description.complete('Project notes');
	const fields = (card: HTMLElement) => [...card.children].map(child => child.textContent);
	for (let opening = 0; opening < 2; opening++) {
		const reopened = renderCode(CancellationToken.None);
		assert.deepEqual(fields(reopened).slice(1), ['Research', 'Branch: work']);
		assert.ok(reopened.textContent?.endsWith('\nResearch\nBranch: work'));
	}
	assert.deepEqual(fields(chatProject), ['Research', 'Project notes', '2 chats']);
	assert.equal(codeProject.querySelector('.ash-sessions-list-preview-heading > strong')?.textContent, 'Research');
	assert.equal(codeProject.querySelector<HTMLTimeElement>('.ash-sessions-list-preview-heading > time')?.dateTime, new Date(timestamp).toISOString());
	assert.deepEqual(fields(codeProject).slice(1), ['~/work/research', '15 sessions']);
	const path = codeProject.querySelector('.ash-sessions-list-preview-path-text');
	assert.equal(path?.querySelector('.ash-sessions-list-preview-path-home')?.textContent, '~/');
	assert.deepEqual([...path!.querySelector('.ash-sessions-list-preview-path-components')!.children].map(part => part.textContent), ['work', '/research']);
	for (const card of [chatProject, codeProject]) {
		const icon = card.querySelector('.ash-sessions-list-preview-count > :first-child');
		assert.equal(icon?.getAttribute('data-ash-icon-id'), Lxicon.chatSession.id);
		assert.equal(icon?.getAttribute('aria-hidden'), 'true');
	}
});

test('Chat groups revisions into their original conversation and only shows explicit forks as branches', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'chat-versions', flushInterval: 0 });
	using context = new ContextKeyService();
	context.setContext(ASH_CHAT_SELECTED_CONTEXT, true);
	const session = new SessionModel({
		sessionId: 'chat', windowMode: 'chat', title: 'Original', status: 'active', nextApprovalMode: 'manual',
		chats: [
			{ threadId: 'chat', origin: { type: 'root' }, status: 'active' },
			{ threadId: 'edit', origin: { type: 'rewind', parentThreadId: 'chat', parentSequence: 1, beforeTurnId: 'turn' }, status: 'active' },
			{ threadId: 'retry', origin: { type: 'rewind', parentThreadId: 'edit', parentSequence: 2, beforeTurnId: 'edited' }, status: 'active' },
			{ threadId: 'fork', origin: { type: 'fork', parentThreadId: 'edit', parentSequence: 2 }, status: 'active' },
			{
				threadId: 'fork-edit', origin: { type: 'rewind', parentThreadId: 'fork', parentSequence: 2, beforeTurnId: 'fork-turn' }, status: 'active',
				management: { status: 'working', statusChangedAtUnixMs: 10 }
			},
			{ threadId: 'archived', origin: { type: 'fork', parentThreadId: 'chat', parentSequence: 1 }, status: 'archived' },
			{ threadId: 'saved', origin: { type: 'rewind', parentThreadId: 'archived', parentSequence: 3, beforeTurnId: 'other' }, status: 'active' },
		],
	});
	const management = {
		...testSessionLookup, sessions: [session], pendingArchives: noPendingArchives, onDidChange: Event.None, initialize: async () => { },
	} as unknown as ISessionsManagementService;
	const opened: string[] = [];
	const view = {
		chatSelection: constObservable({ kind: 'thread', sessionId: 'chat', threadId: 'retry' }),
		selectChatThread: (_sessionId: string, threadId: string) => opened.push(threadId),
	} as unknown as ISessionsService;
	const list = { onDidChange: Event.None, isSessionListed: () => true, isSessionPinned: () => false } as unknown as ISessionsListModelService;
	using catalog = new NativeChatCatalogSource(list, emptyGroups, listCommands, {} as IAgentWindowService, context, management, view, storage);
	const { entries, forkEntries } = catalog.snapshot.get();
	const [root] = entries;
	assert.ok(forkEntries);
	assert.equal(entries.length, 1);
	assert.equal(root.rootThreadId, 'chat');
	assert.equal(root.forkTarget?.threadId, 'retry');
	assert.equal(root.readStatus?.(undefined)?.state, 'idle');
	assert.equal(forkEntries[0].readStatus?.(undefined)?.state, 'working');
	session.update(copySession(session, {
		chats: session.chats.get().map(chat => chat.threadId === 'fork-edit'
			? copyChat(chat, { management: { status: 'failed', statusChangedAtUnixMs: 11 } }) : chat),
	}));
	assert.equal(root.readStatus?.(undefined)?.state, 'idle');
	assert.equal(forkEntries[0].readStatus?.(undefined)?.state, 'failed');
	assert.equal(root.selected, true);
	assert.deepEqual(forkEntries.map(row => row.forkTarget?.threadId), ['fork-edit', 'saved']);
	const [fork, saved] = forkEntries;
	assert.equal(fork.forkSource?.id, root.id);
	assert.equal(fork.selected, false);
	assert.equal(saved.forkSource?.id, root.id);
	const signal = new AbortController().signal;
	await root.open(signal);
	await fork.open(signal);
	await fork.forkSource!.open!(signal);
	await saved.open(signal);
	assert.deepEqual(opened, ['retry', 'fork-edit', 'edit', 'saved']);
});

test('Collapsed sections follow hidden subgroups and forks, releasing their aggregate when expanded', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'section-status', flushInterval: 0 });
	const groups = {
		...emptyGroups, getGroups: () => [
			{ sectionId: 'parent', name: 'Parent', sessionIds: ['running'] },
			{ sectionId: 'child', name: 'Child', parentId: 'parent', sessionIds: ['root'] },
		]
	} as unknown as ISessionGroupsService;
	const row = (id: string): SessionsCatalogRow => ({ id, title: id, selected: false, organization: () => undefined, open() { } });
	let forkReads = 0;
	const status = observableValue<SessionsCatalogRow['status']>('fork', { state: 'ready', label: 'Unread' });
	const fork: SessionsCatalogRow = {
		...row('branch'), forkSource: { id: 'root', title: 'root' },
		readStatus: reader => { forkReads++; return status.read(reader); },
	};
	const snapshot = constObservable<SessionsCatalogSnapshot>({
		sections: [
			{ key: 'group:parent', rows: [{ ...row('running'), status: { state: 'working', label: 'Working' } }], projects: [] },
			{ key: 'group:child', rows: [row('root')], projects: [] },
			{ key: 'recent', rows: [{ ...row('other'), status: { state: 'failed', label: 'Failed' } }], projects: [] },
		],
		forkEntries: [fork], loading: false,
	});
	const management = { ...testSessionLookup, pendingArchives: noPendingArchives, sessions: [], untitledSessions: [], state: 'ready', onDidChange: Event.None } as unknown as ISessionsManagementService;
	const view = { ...testSessionPanes({}), onDidChange: Event.None } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as IGitHubService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', {
		catalog: { snapshot, loadMore() { } }, accessibility: chatCatalogAccessibility,
	}, management, view, github, groups, storage, emptyProjects, listCommands, listContextMenus, listCustomViews, listMenus, listNotifications,
		new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences);
	const header = (key: string) => list.domNode.querySelector<HTMLButtonElement>(`[data-section="${key}"] .ash-sessions-list-section-toggle`)!;
	const parent = header('group:parent');
	const child = () => header('group:child');
	const recent = () => header('recent');
	recent().click();
	assert.equal(headerStatus(recent()), 'Failed');
	child().click();
	assert.equal(headerStatus(child()), 'Unread');
	assert.equal(headerStatus(parent), '');
	parent.click();
	assert.equal(child(), null);
	assert.equal(headerStatus(parent), 'Unread');
	forkReads = 0;
	status.set({ state: 'needsInput', label: 'Needs input' });
	assert.equal(forkReads, 1);
	assert.equal(headerStatus(parent), 'Needs input');
	status.set(undefined);
	assert.equal(headerStatus(parent), 'Working');
	assert.equal(rowStatus(parent), 'working');
	assert.equal(parent.closest('.ash-sessions-list-section')!.querySelectorAll('[data-session-state]').length, 1);
	parent.click();
	assert.equal(headerStatus(parent), '');
	assert.equal(child().getAttribute('aria-expanded'), 'false');
	assert.equal(rowStatus(child()), undefined);
	child().click();
	forkReads = 0;
	status.set({ state: 'ready', label: 'Unread' });
	assert.equal(forkReads, 1, 'Only the visible fork reads its own status');
	assert.equal(headerStatus(parent), '');
	assert.equal(headerStatus(child()), '');
	assert.equal(headerStatus(recent()), 'Failed');
});

test('Conversation branches expand independently and keep their state through refresh', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'catalog-forks', flushInterval: 0 });
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using locale = toDisposable(resetNlsResolver);
	let openedSource: string | undefined;
	const row = (id: string, title: string, source?: SessionsCatalogRow): SessionsCatalogRow => ({
		id, title, selected: false,
		forkSource: source && { id: source.id, title: source.title, open() { openedSource = source.id; } },
		organization: () => undefined, getActions: () => [], open() { },
	});
	const first = row('first', 'First root');
	const firstChild: SessionsCatalogRow = { ...row('first-child', 'First branch', first), status: { label: '进行中', state: 'working' } };
	const nestedStatus = observableValue<SessionsCatalogRow['status']>('nested status', { label: '需要回应', state: 'needsInput' });
	const nested: SessionsCatalogRow = { ...row('nested', 'Nested branch', firstChild), readStatus: reader => nestedStatus.read(reader) };
	const second = row('second', 'Second root');
	const secondChild = row('second-child', 'Second branch', second);
	const snapshot = observableValue<SessionsCatalogSnapshot>('testCatalogForks', {
		sections: [{ key: 'recent', rows: [first, second], projects: [] }], forkEntries: [firstChild, nested, secondChild], loading: false,
	});
	const management = { ...testSessionLookup, pendingArchives: noPendingArchives, sessions: [], untitledSessions: [], state: 'ready', onDidChange: Event.None } as unknown as ISessionsManagementService;
	const view = { ...testSessionPanes({}), onDidChange: Event.None } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as IGitHubService;
	let menu: IContextMenuDelegate | undefined;
	const contextMenus = { showContextMenu: (delegate: IContextMenuDelegate) => { menu = delegate; } } as IContextMenuService;
	const makeList = () => new TestSessionsList(dom.window.document.body, 'Sessions', {
		catalog: { snapshot, loadMore() { } },
		accessibility: chatCatalogAccessibility,
	}, management, view, github, emptyGroups, storage, emptyProjects, listCommands, contextMenus, listCustomViews, listMenus, listNotifications,
		new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences);
	using list = makeList();
	const item = (list: TestSessionsList, id: string) => [...list.domNode.querySelectorAll<HTMLElement>('[data-item]')].find(row => row.dataset.item === id);
	const branch = (list: TestSessionsList, id: string) => item(list, id)?.querySelector<HTMLButtonElement>('.ash-sessions-list-item');
	const shortcut = (root: SessionsCatalogRow, child: SessionsCatalogRow) => JSON.stringify(['fork', root.id, child.id]);
	const press = (button: HTMLElement, key: string) => {
		button.focus();
		button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	};
	const title = () => item(list, first.id)!.querySelector<HTMLButtonElement>('.ash-sessions-list-item')!;
	assert.equal(branch(list, first.id)?.getAttribute('aria-expanded'), 'true');
	assert.ok(item(list, shortcut(first, nested)));
	assert.equal(item(list, first.id)?.querySelector('[data-ash-icon-id="git-branch"]'), null);
	press(title(), 'ArrowLeft');
	assert.equal(branch(list, first.id)?.getAttribute('aria-expanded'), 'false');
	assert.equal(item(list, shortcut(first, firstChild)), undefined);
	assert.equal(title().getAttribute('aria-label'), 'First root. 需要回应');
	assert.equal(rowStatus(title()), 'needsInput');
	nestedStatus.set({ state: 'ready', label: 'Unread' });
	assert.equal(rowStatus(title()), 'ready');
	assert.equal(title().getAttribute('aria-label'), 'First root. Unread');
	nestedStatus.set(undefined);
	assert.equal(rowStatus(title()), 'working');
	nestedStatus.set({ label: '需要回应', state: 'needsInput' });
	assert.equal(rowStatus(title()), 'needsInput');
	press(title(), 'ArrowRight');
	assert.equal(branch(list, first.id)?.getAttribute('aria-expanded'), 'true');
	assert.equal(title().getAttribute('aria-label'), 'First root');
	assert.equal(branch(list, second.id)?.getAttribute('aria-expanded'), 'true');
	assert.ok(item(list, shortcut(second, secondChild)));
	assert.ok(item(list, shortcut(first, nested)));
	const nestedRow = item(list, shortcut(first, nested))!;
	assert.equal(nestedRow.dataset.threadDepth, '2');
	assert.ok(nestedRow.querySelector('[data-session-state="needsInput"]'));
	assert.equal(item(list, shortcut(second, secondChild))!.querySelector('.ash-sessions-list-detail [data-ash-icon-id="fork"]'), null);
	press(branch(list, shortcut(first, nested))!, 'ContextMenu');
	const source = menu!.getActions().find(action => action.id === 'sessions.openForkSource')!;
	assert.equal(source.label, '转到来源会话');
	source.run();
	assert.equal(openedSource, firstChild.id);
	menu!.onHide?.(false);
	const childTitle = () => item(list, shortcut(first, firstChild))!.querySelector<HTMLButtonElement>('.ash-sessions-list-item')!;
	press(title(), 'ArrowRight');
	assert.equal(dom.window.document.activeElement, childTitle());
	press(childTitle(), 'ArrowLeft');
	assert.equal(branch(list, shortcut(first, firstChild))?.getAttribute('aria-expanded'), 'false');
	assert.equal(item(list, shortcut(first, nested)), undefined);
	assert.equal(childTitle().getAttribute('aria-label'), 'First branch. 需要回应');
	press(childTitle(), 'ArrowLeft');
	assert.equal(dom.window.document.activeElement, title());

	snapshot.set({ ...snapshot.get(), sections: [{ key: 'recent', rows: [{ ...first, setPinned() { } }, second], projects: [] }] }, undefined);
	assert.equal(branch(list, first.id)?.getAttribute('aria-expanded'), 'true');
	using restored = makeList();
	assert.equal(branch(restored, first.id)?.getAttribute('aria-expanded'), 'true');
	assert.equal(branch(restored, second.id)?.getAttribute('aria-expanded'), 'true');
	assert.equal(branch(restored, shortcut(first, firstChild))?.getAttribute('aria-expanded'), 'false');
	press(title(), 'ArrowLeft');
	snapshot.set({
		...snapshot.get(),
		sections: [{ key: 'recent', rows: [{ ...first, sessionId: 'session', selected: true }, second], projects: [] }],
		forkEntries: [firstChild, { ...nested, sessionId: 'session', selected: true }, secondChild],
	}, undefined);
	assert.notEqual(title().getAttribute('aria-current'), 'page');
	assert.equal(branch(list, shortcut(first, nested))?.getAttribute('aria-current'), 'page');
	press(title(), 'ArrowLeft');
	snapshot.set({ ...snapshot.get() }, undefined);
	assert.equal(branch(list, first.id)?.getAttribute('aria-expanded'), 'false');
});

test('Chat restores focus to a fork draft across refreshes and opens it from another page', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	const changes = new Emitter<void>();
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'list', flushInterval: 0 });
	const opened: string[] = [];
	const forkSource = { sessionId: 'source', threadId: 'root' };
	const source = createSession({ sessionId: 'source', windowMode: 'chat', title: 'Source', status: 'active', chats: [{ threadId: 'root', origin: { type: 'root' }, status: 'active' }], nextApprovalMode: 'manual' });
	let untitledSessions = [
		{ untitledSessionId: 'first', title: 'First', forkSource },
		{ untitledSessionId: 'second', title: 'Second', forkSource },
	];
	const sessionService = {
		...testSessionLookup,
		pendingArchives: noPendingArchives,
		get untitledSessions() { return untitledSessions; },
		get sessions() { return untitledSessions.length ? [source] : []; },
		state: 'ready', onDidChange: changes.event,
		error: undefined,
	} as unknown as ISessionsManagementService;
	const viewService = {
		onDidChange: changes.event,
		...testSessionPanes({ code: () => (undefined), visible: () => { return untitledSessions.map(session => ({ kind: 'untitled', session })); } }),

		openNewSession() { },
		openUntitledSession(id: string) { opened.push(id); },
	} as unknown as ISessionsService;
	let menu: IContextMenuDelegate | undefined;
	const executed: unknown[][] = [];
	const contextMenus = { showContextMenu: (delegate: IContextMenuDelegate) => { menu = delegate; } } as IContextMenuService;
	const commands = { executeCommand: async (...args: unknown[]) => { executed.push(args); } } as ICommandService;
	using context = new ContextKeyService();
	const chatSelected = ChatNavigationSelectedContext.bindTo(context);
	chatSelected.set(false);
	const list = new TestSessionsList(dom.window.document.body, 'Sessions', 'chat', sessionService, viewService,
		{ _serviceBrand: undefined, onDidChange: Event.None, getSessionPullRequests: () => [], watchSessionPullRequests: () => toDisposable(() => { }), getSessionIssues: () => [], attachIssue: async () => { }, detachIssue: async () => { }, initialize: () => { }, attachPullRequest: async () => { }, detachPullRequest: async () => { }, invokePullRequestArtifact: async () => { } },
		emptyGroups, storage, emptyProjects, commands, contextMenus, listCustomViews, new MenuService(commands, context), listNotifications,
		new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences, context);
	const forkButtons = () => [...list.domNode.querySelectorAll<HTMLButtonElement>('[data-item^="untitled:"] .ash-sessions-list-item')];
	const buttons = forkButtons();
	list.domNode.querySelector<HTMLButtonElement>('[data-item="untitled:first"] .ash-sessions-list-actions button')!.click();
	const actions = menu!.getActions().filter(action => action.id !== 'ash.actions.separator');
	assert.deepEqual(actions.map(action => action.id), [
		'sessions.list.togglePin', 'agentSession.rename', 'agentSession.moveToGroup', 'agentSession.addToProject',
		'agentSession.archive', 'agentSession.delete',
	]);
	assert.deepEqual(actions.filter(action => action.destructive).map(action => action.id), ['agentSession.delete']);
	assert.ok(actions.every(action => action.enabled));
	assert.equal(menu!.iconPlacement, 'none');
	assert.deepEqual(actions.map(action => action.menuShortcut).filter(Boolean), ['P', 'R', 'A']);
	assert.equal(actions.at(-1)?.menuShortcut, undefined, 'discarding an unconfirmed draft has no shortcut');
	const group = actions[2];
	assert.ok(group instanceof SubmenuAction);
	assert.deepEqual(group.actions.map(action => action.label), ['New group…']);
	for (const action of [actions[0]!, actions[1]!, group.actions[0]!, actions[3]!]) await action.run();
	const target = { untitledSessionId: 'first' };
	assert.deepEqual(executed, [
		['sessions.list.togglePin', target],
		['agentSession.rename', target],
		['agentSession.moveToGroup', target, { choice: 'new' }],
		['agentSession.addToProject', target],
	]);
	menu!.onHide?.(false);

	buttons[0].focus();
	const renderedRows = buttons.map(button => button.closest('.ash-tree-row-inner'));
	untitledSessions = [
		{ ...untitledSessions[0], title: 'Renamed' },
		untitledSessions[1],
	];
	changes.fire();

	const refreshed = forkButtons();
	assert.equal(refreshed[0], buttons[0]);
	assert.equal(refreshed[1], buttons[1]);
	assert.equal(refreshed[0].closest('.ash-tree-row-inner'), renderedRows[0]);
	assert.equal(refreshed[1].closest('.ash-tree-row-inner'), renderedRows[1]);
	assert.equal(refreshed[0].closest('.ash-tree-row')?.getAttribute('aria-label'), 'Renamed (draft)');
	assert.equal(dom.window.document.activeElement, buttons[0]);
	assert.equal(refreshed[0].textContent, 'Renamed (draft)');
	assert.equal(rowStatus(refreshed[0]), undefined);
	const state = list.getViewState();
	assert.equal(state.focus, 'untitled:first');
	refreshed[1].focus();
	assert.equal(dom.window.document.activeElement, refreshed[1]);
	list.restoreViewState(state);
	assert.equal(dom.window.document.activeElement, refreshed[0]);
	refreshed[0].click();
	await Promise.resolve();
	assert.deepEqual(executed.at(-1), ['sessions.open.chat']);
	assert.deepEqual(opened, ['first']);
	assert.equal(list.domNode.querySelector('input[type=search]'), null);

	untitledSessions = [untitledSessions[1]];
	changes.fire();
	assert.equal(forkButtons().length, 1);
	assert.equal(forkButtons()[0].closest<HTMLElement>('[data-item]')?.dataset.item, 'untitled:second');
	assert.notEqual(forkButtons()[0].closest('.ash-tree-row-inner'), renderedRows[1]);
	assert.equal(list.domNode.querySelector('[data-item="untitled:first"]'), null);
	chatSelected.set(true);
	executed.length = 0;
	forkButtons()[0].click();
	await Promise.resolve();
	assert.deepEqual(executed, []);
	assert.deepEqual(opened, ['first', 'second']);
	untitledSessions = [];
	changes.fire();
	list.focus();
	const recents = list.domNode.querySelector('[data-section="recent"] > h3 button');
	assert.equal(recents?.textContent, 'Recents');
	assert.equal(dom.window.document.activeElement, recents);

	list.dispose();
	changes.dispose();
	dom.window.close();
});

for (const mode of ['chat', 'code'] as const) {
	for (const locale of ['en', 'zh-CN']) {
		test(`SessionsList keeps ordinary drafts separate from ${mode} history in ${locale}`, () => {
			const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
			setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(locale === 'zh-CN' ? chinese.bundles[bundle]?.[key] ?? fallback : fallback, parameters));
			try {
				const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
				using domLifetime = toDisposable(() => dom.window.close());
				using changes = new Emitter<void>();
				using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'draft-list', flushInterval: 0 });
				const blank = { untitledSessionId: 'blank', title: '' };
				const attachment = { untitledSessionId: 'attachment', title: 'Attachment' };
				const corrupt = { untitledSessionId: 'corrupt', title: 'Unreadable' };
				let drafts = [blank, attachment, corrupt];
				const saved = createSession({ sessionId: 'saved', windowMode: mode, title: 'Saved conversation', status: 'active', workspace: { authorityId: 'local', root: '/workspace' }, chats: [{ threadId: 'root', origin: { type: 'root' }, status: 'active' }], nextApprovalMode: 'manual' });
				const standalone = copySession(saved, { sessionId: 'standalone', title: 'Standalone conversation', workspace: undefined });
				const sessions = mode === 'code' ? [saved, standalone] : [saved];
				const other = copySession(saved, { sessionId: 'other', windowMode: mode === 'chat' ? 'code' : 'chat' });
				const management = { ...testSessionLookup, pendingArchives: noPendingArchives, get untitledSessions() { return drafts; }, get sessions() { return [...sessions, other]; }, state: 'ready', onDidChange: changes.event } as unknown as ISessionsManagementService;
				const view = {
					onDidChange: changes.event,
					...testSessionPanes({ code: () => ({ kind: 'untitled', session: blank }), visible: () => ([{ kind: 'untitled', session: blank }]) }),

				} as unknown as ISessionsService;
				const listModel = new SessionsListModelService(storage);
				using list = new TestSessionsList(dom.window.document.body, 'Sessions', mode, management, view, { _serviceBrand: undefined, onDidChange: Event.None, getSessionPullRequests: () => [], watchSessionPullRequests: () => toDisposable(() => { }), getSessionIssues: () => [], attachIssue: async () => { }, detachIssue: async () => { }, initialize: () => { }, attachPullRequest: async () => { }, detachPullRequest: async () => { }, invokePullRequestArtifact: async () => { } }, emptyGroups, storage, emptyProjects, listCommands, listContextMenus, listCustomViews, listMenus, listNotifications, listModel, new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences);
				const assertRows = (): void => {
					const rows = [...list.domNode.querySelectorAll<HTMLElement>('[data-item]')].map(row => row.dataset.item);
					assert.deepEqual(rows, sessions.map(session => `session:${session.sessionId}`));
				};
				assertRows();
				for (const session of sessions) {
					assert.equal(list.domNode.querySelector(`[data-item="session:${session.sessionId}"]`)?.getAttribute('data-parent-section'), 'recent');
				}
				writeNewChatDraftState(storage, { text: ' \n\t', contexts: [] }, 'untitled:blank');
				assertRows();

				writeNewChatDraftState(storage, { text: 'Keep this draft', contexts: [] }, 'untitled:blank');
				assertRows();
				const attached = { text: '', contexts: [{ id: 'source', kind: 'file' as const, name: 'source.txt', content: 'Synthetic attachment' }] };
				writeNewChatDraftState(storage, attached, 'untitled:attachment');
				storage.store('sessions.inputDraft:untitled:corrupt', 'invalid JSON', StorageScope.WORKSPACE, StorageTarget.MACHINE);
				assertRows();
				assert.equal(readNewChatDraftState(storage, 'untitled:blank')?.text, 'Keep this draft');
				assert.deepEqual(readNewChatDraftState(storage, 'untitled:attachment'), attached);

				drafts = [attachment, corrupt];
				sessions.push(copySession(saved, { sessionId: 'sent', title: 'First message' }));
				changes.fire();
				assertRows();
			} finally { resetNlsResolver(); }
		});
	}
}


test('SessionsList updates passive status without changing row identity or selection', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using changes = new Emitter<void>();
	using selectionChanges = new Emitter<void>();
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'list', flushInterval: 0 });
	const opened: string[] = [];
	const listModel = new SessionsListModelService(storage);
	const executed: unknown[][] = [];
	let menu: IContextMenuDelegate | undefined;
	const contextMenus = {
		showContextMenu: (delegate: IContextMenuDelegate) => {
			const target = delegate.menuTarget && showContextMenuTarget(delegate.menuTarget);
			menu = {
				...delegate, onHide: (cancelled, reason) => {
					target?.dispose();
					delegate.onHide?.(cancelled, reason);
				}
			};
		}
	} as IContextMenuService;
	const commands = {
		executeCommand: async (...args: unknown[]) => {
			executed.push(args);
			if (args[0] === 'sessions.list.togglePin') {
				if (listModel.isSessionPinned(session)) listModel.unpinSession(session);
				else listModel.pinSession(session);
				return session.sessionId;
			}
		}
	} as ICommandService;
	const updatedAt = new Date(Date.now() - 3 * 60_000);
	let session = createSession({
		sessionId: 'background', windowMode: 'chat', title: 'Background session', status: 'active' as const, nextApprovalMode: 'manual' as const,
		workspace: { authorityId: 'local', root: '/work/fixture' },
		chats: [
			{ threadId: 'root', title: 'Background session', origin: { type: 'root' as const }, status: 'active' as const, updatedAt },
			{ threadId: 'nested', title: 'Nested thread', origin: { type: 'root' as const }, status: 'active' as const, updatedAt },
			{ threadId: 'sibling', title: 'Sibling', origin: { type: 'root' as const }, status: 'active' as const, updatedAt },
		],
		management: { status: 'working', statusChangedAtUnixMs: 10 },
	});
	const sessionService = { ...testSessionLookup, pendingArchives: noPendingArchives, get sessions() { return [session]; }, untitledSessions: [], state: 'ready', onDidChange: changes.event } as unknown as ISessionsManagementService;
	let activeSelection: SessionsViewSelection | undefined;
	const viewService = { onDidChange: selectionChanges.event, ...testSessionPanes({ code: () => { return activeSelection; }, visible: () => ([]) }), openSession(id: string) { opened.push(id); } } as unknown as ISessionsService;
	const request: IResolvedSessionPullRequest = { uri: URI.parse('https://github.com/fixture/repo/pull/7'), owner: 'fixture', repo: 'repo', number: 7, title: 'Synthetic PR', state: 'open', status: { hasFailingChecks: true }, icon: computePullRequestIcon('open', { hasFailingChecks: true }) };
	let pullRequestReads = 0;
	const summaries = new Map<HTMLElement, HoverContent>();
	const summaryPlacements = new Map<HTMLElement, Pick<HoverSetupOptions, 'anchor' | 'anchorAlignment' | 'anchorAxisAlignment' | 'anchorPosition'>>();
	const hoverService = {
		setupHover({ target, content, anchor, anchorAlignment, anchorAxisAlignment, anchorPosition }: HoverSetupOptions) {
			summaries.set(target, content);
			summaryPlacements.set(target, { anchor, anchorAlignment, anchorAxisAlignment, anchorPosition });
			return Object.assign(toDisposable(() => {
				summaries.delete(target);
				summaryPlacements.delete(target);
			}), {
				update(content: HoverContent) { summaries.set(target, content); },
			});
		},
	} as IHoverService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', 'chat', sessionService, viewService, { _serviceBrand: undefined, onDidChange: Event.None, getSessionPullRequests: () => { pullRequestReads++; return [request]; }, watchSessionPullRequests: () => toDisposable(() => { }), getSessionIssues: () => [], attachIssue: async () => { }, detachIssue: async () => { }, initialize: () => { }, attachPullRequest: async () => { }, detachPullRequest: async () => { }, invokePullRequestArtifact: async () => { } }, emptyGroups, storage, emptyProjects, commands, contextMenus, listCustomViews, new MenuService(commands, menuContexts), listNotifications, listModel, new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences, menuContexts, hoverService);
	const button = list.domNode.querySelector<HTMLButtonElement>('.ash-sessions-list-item')!;
	button.focus();
	const viewport = list.domNode.querySelector<HTMLDivElement>('.ash-sessions-list-items > .ash-scrollbar-viewport')!;
	Object.defineProperties(viewport, { clientHeight: { value: 80 }, scrollHeight: { value: 160 } });
	viewport.scrollTop = 37;
	viewport.dispatchEvent(new dom.window.Event('scroll'));
	assert.equal(button.textContent, 'Background session');
	assert.equal(button.parentElement?.querySelector('[aria-live="polite"]')?.textContent, 'Working');
	assert.equal(button.hasAttribute('title'), false);
	assert.deepEqual(summaryPlacements.get(button), {
		anchor: button.closest('.ash-sessions-list-row'),
		anchorAlignment: AnchorAlignment.Left,
		anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
		anchorPosition: AnchorPosition.Below,
	});
	const renderPreview = summaries.get(button);
	assert.ok(typeof renderPreview === 'function');
	const preview = renderPreview(CancellationToken.None);
	assert.ok(preview && typeof preview !== 'string');
	assert.equal(preview.className, 'ash-sessions-list-preview');
	assert.equal(preview.querySelector('strong')?.textContent, 'Background session');
	assert.equal(preview.querySelector('time')?.dateTime, updatedAt.toISOString());
	assert.equal(preview.querySelector('time')?.textContent, '3 minutes ago');
	assert.equal(preview.querySelector('.ash-sessions-list-preview-project')?.textContent, 'fixture');

	session = copySession(session, { management: { status: 'needsInput', statusChangedAtUnixMs: 20 } });
	changes.fire();
	assert.equal(list.domNode.querySelector('.ash-sessions-list-item'), button);
	assert.equal(button.textContent, 'Background session');
	assert.equal(button.parentElement?.querySelector('[aria-live="polite"]')?.textContent, 'Needs input');
	assert.equal(summaries.get(button), renderPreview);
	assert.equal(button.getAttribute('aria-label'), 'Background session. Needs input. fixture/repo #7 · Synthetic PR · Open · Checks failed');
	assert.equal(button.querySelector('[data-ash-icon-id]'), null);
	assert.ok(button.parentElement?.querySelector('[data-session-state="needsInput"]'));
	assert.ok(button.parentElement?.querySelector('.ash-sessions-list-detail [data-ash-icon-id="git-pull-request-error"]'));
	assert.equal(button.parentElement?.querySelectorAll('.ash-sessions-list-detail').length, 1);
	assert.equal(button.getAttribute('aria-current'), 'false');
	assert.equal(dom.window.document.activeElement, button);
	assert.equal(list.getViewState().top, 37);
	assert.deepEqual(opened, []);
	assert.equal(button.getAttribute('aria-expanded'), 'true');
	const toggle = button.parentElement!.querySelector<HTMLButtonElement>('button[aria-label="Collapse branches"]')!;
	toggle.click();
	assert.equal(button.getAttribute('aria-expanded'), 'false');
	assert.equal(toggle.getAttribute('aria-label'), 'Expand branches');
	assert.equal(list.domNode.querySelector('[data-item^="chat:"]'), null);
	assert.equal(new SessionsListStateStorage('chat', storage).getSavedCollapseState('session:background'), true);
	button.focus();
	button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
	assert.equal(button.getAttribute('aria-expanded'), 'true');
	assert.ok(list.domNode.querySelector('[data-item^="chat:"]'));
	assert.deepEqual(opened, []);
	const more = list.domNode.querySelector<HTMLButtonElement>('[data-action-id="sessions.list.more"] button')!;
	assert.equal(more.getAttribute('aria-haspopup'), 'menu');
	more.click();
	assert.deepEqual(opened, [], 'opening More must not select the chat');
	const actions = menu!.getActions().filter(action => action.id !== 'ash.actions.separator');
	assert.equal(more.getAttribute('aria-expanded'), 'true');
	assert.equal(menu!.iconPlacement, 'none');
	assert.deepEqual(actions.map(action => action.menuShortcut).filter(Boolean), ['O', 'P', 'R', 'A', menuDeleteKey]);
	assert.deepEqual(actions.map(action => action.id), [
		'sessions.openInNewWindow', 'sessions.list.togglePin', 'agentSession.rename', 'sessions.copyConversation',
		'agentSession.moveToGroup', 'agentSession.addToProject', 'agentSession.archive', 'agentSession.delete',
	]);
	assert.deepEqual(actions.filter(action => action.destructive).map(action => action.id), ['agentSession.delete']);
	const projectMenu = actions.find(action => action.id === 'agentSession.addToProject');
	assert.ok(projectMenu instanceof SubmenuAction);
	assert.deepEqual(projectMenu.actions.map(action => action.label), ['New project']);
	await projectMenu.actions[0]!.run();
	await actions.find(action => action.id === 'agentSession.rename')!.run();
	assert.deepEqual(executed, [
		['agentSession.addToProject', 'background', { choice: 'new', from: undefined }],
		['agentSession.rename', { sessionId: 'background', threadId: 'root' }],
	]);
	menu!.onHide?.(true);
	assert.equal(more.getAttribute('aria-expanded'), 'false');
	button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	const pin = menu!.getActions().find(action => action.id === 'sessions.list.togglePin')!;
	assert.ok(button.closest(`.${contextMenuTargetClass}`));
	await pin.run();
	const pinnedButton = list.domNode.querySelector<HTMLButtonElement>('[data-parent-section="pinned"][data-item="session:background"] .ash-sessions-list-item')!;
	assert.equal(pinnedButton.textContent, 'Background session');
	assert.equal(dom.window.document.activeElement, pinnedButton);
	assert.equal(list.getViewState().top, 37);
	menu!.onHide?.(false);

	activeSelection = { kind: 'session', active: { session: session as unknown as ISession, threadId: 'nested' } };
	const previousPullRequestReads = pullRequestReads;
	selectionChanges.fire();
	assert.equal(pullRequestReads, previousPullRequestReads);
	assert.equal(list.domNode.querySelector('[data-item^="chat:"] .ash-sessions-list-item')?.getAttribute('aria-current'), 'page');
	assert.equal(dom.window.document.activeElement, pinnedButton);
	pinnedButton.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	await menu!.getActions().find(action => action.id === 'sessions.list.togglePin')!.run();
	menu!.onHide?.(false);

	// The next Pin moves the open Thread into a section the user last left collapsed.
	new SessionsListStateStorage('chat', storage).saveSectionCollapseState('pinned', true);
	const recentButton = list.domNode.querySelector<HTMLButtonElement>('[data-parent-section="recent"][data-item="session:background"] .ash-sessions-list-item')!;
	recentButton.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	await menu!.getActions().find(action => action.id === 'sessions.list.togglePin')!.run();
	const nested = list.domNode.querySelector('[data-item^="chat:"] .ash-sessions-list-item');
	assert.equal(list.domNode.querySelector('[data-section="pinned"] button')?.getAttribute('aria-expanded'), 'true');
	assert.equal(nested?.getAttribute('aria-current'), 'page');
	assert.equal(dom.window.document.activeElement, nested);
	menu!.onHide?.(false);

	assert.deepEqual(opened, []);
	list.dispose();
	assert.equal(summaries.size, 0);
	dom.window.close();
});

test('resetting Code list preferences preserves Chat grouping and intervening edits on undo', () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	using lifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'reset', flushInterval: 0 });
	const model = new SessionsListModelService(storage);
	model.setSortMode('chat', 'name');
	model.setSortMode('code', 'created');
	model.setShowComparisonGroups(false);
	const undo = model.resetFilters('code')!;
	assert.equal(model.getSort('chat').field, 'name');
	assert.equal(model.getSort('code').field, 'updated');
	assert.equal(model.showComparisonGroups, true);
	model.setSortMode('code', 'name');
	undo();
	assert.equal(model.getSort('code').field, 'name');
	assert.equal(model.showComparisonGroups, false);
});

test('The keyboard menu uses project actions locally and targets the original nested Thread', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using aria = setARIAContainer(dom.window.document.body);
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'move-chat', flushInterval: 0 });
	const chat = (threadId: string, title: string) => ({ threadId, title, status: 'active' as const, origin: { type: 'root' as const } });
	const session = (sessionId: string, chats: ReturnType<typeof chat>[]): ISession => createSession({
		sessionId, title: sessionId, status: 'active', chats, nextApprovalMode: 'manual',
		workspace: { authorityId: 'local', root: '/workspace' },
	});
	const source = session('source', [chat('source', 'Source root'), chat('original', 'Move me')]);
	let destination = session('target', [chat('target', 'Target root')]);
	let busy = false;
	const workspaceChanges: [string, string | null][] = [];
	const management = {
		...testSessionLookup,
		pendingArchives: noPendingArchives,
		get sessions() { return [source, destination]; },
		untitledSessions: [], state: 'ready', onDidChange: Event.None,
		canChangeDirectory: (id: string, options?: { ignoreActivity?: true; }) => id === 'target' && (!busy || options?.ignoreActivity === true),
		canClearDirectory: () => true,
		changeDirectory: async (id: string, path: string | null) => { workspaceChanges.push([id, path]); },
		getChatMoveDestinations: (id: string, threadId: string) => id === 'source' && threadId === 'original' ? [destination] : [],
	} as unknown as ISessionsManagementService;
	const view = { onDidChange: Event.None, ...testSessionPanes({ code: () => (undefined), visible: () => ([]) }), } as unknown as ISessionsService;
	let menu: IContextMenuDelegate | undefined;
	const invoked: unknown[][] = [];
	let confirmChange = false;
	let preview = false;
	const dirtyWorkingCopies: { resource: URI; }[] = [];
	const warnings: string[] = [];
	using services = new InstantiationService(new ServiceCollection(
		[ISessionsManagementService, management],
		[IWorkingCopyService, { dirtyWorkingCopies }],
		[ITerminalProcessService, { backgroundShells: async () => ({ commands: preview ? [{ command: 'preview' }] : [] }) }],
		[IDialogService, {
			confirm: async ({ detail }: { detail: string; }) => {
				warnings.push(detail);
				return { confirmed: confirmChange };
			}
		}],
		[IFileDialogService, { showOpenDialog: async () => [URI.file('/new-workspace')] }],
	));
	const commands = {
		executeCommand: async (id: string, ...args: unknown[]) => {
			invoked.push([id, ...args]);
			if (id === 'agentSession.changeDirectory') {
				await services.invokeFunction(CommandsRegistry.getCommand(id)!, ...args);
			}
		},
	} as ICommandService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', 'code', management, view,
		{ _serviceBrand: undefined, onDidChange: Event.None, getSessionPullRequests: () => [], watchSessionPullRequests: () => toDisposable(() => { }), getSessionIssues: () => [], attachIssue: async () => { }, detachIssue: async () => { }, initialize: () => { }, attachPullRequest: async () => { }, detachPullRequest: async () => { }, invokePullRequestArtifact: async () => { } },
		emptyGroups, storage, {
		...emptyProjects, list: async () => [
			{ id: 'shared', name: 'Shared', revision: 1, archived: false, sessionCount: 1, sessionIds: ['target'], folders: [] },
		]
	}, commands,
		{ showContextMenu: (delegate: IContextMenuDelegate) => { menu = delegate; } } as IContextMenuService, listCustomViews, new MenuService(commands, menuContexts), listNotifications, new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences, menuContexts);
	await new Promise<void>(resolve => setImmediate(resolve));
	const row = [...list.domNode.querySelectorAll<HTMLButtonElement>('.ash-sessions-list-item')].find(button => button.textContent === 'Move me')!;
	row.focus();
	row.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	const items = menu!.getActions();
	assert.equal(menu!.iconPlacement, 'none');
	assert.equal(menu!.autoSelectFirstItem, true);
	assert.equal(items[0]?.id, 'sessions.openInNewWindow');
	assert.deepEqual(items.slice(-2).map(action => action.id), ['agentSession.archive', 'agentSession.delete']);
	assert.deepEqual(items.map(action => action.menuShortcut).filter(Boolean), ['O', 'P', 'R', 'A', menuDeleteKey]);
	const action = items.find(action => action.id === 'sessions.list.moveChatToSession');
	assert.equal(action?.label, 'Move to Another Session…');
	await action?.run();
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using locale = toDisposable(resetNlsResolver);
	const target = [...list.domNode.querySelectorAll<HTMLButtonElement>('.ash-sessions-list-item')].find(button => button.textContent === 'target')!;
	target.focus();
	target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	assert.equal(menu?.getActions().some(action => action.id === 'agentSession.changeDirectory'), false);
	assert.equal(menu?.getActions().some(action => action.id === 'agentSession.clearDirectory'), false);
	const artifact = { id: 'file', type: SessionArtifactType.File, label: 'Plan', isArtifact: true, uri: URI.file('/workspace-other/plan.md').toString() };
	menu?.onHide?.(true);
	destination = copySession(destination, { artifacts: constObservable([artifact]) });
	assert.deepEqual(createSessionWorkspaceActions('target', 'target', management, commands).map(action => action.label), ['更改工作目录…', '移除工作目录']);
	await services.invokeFunction(CommandsRegistry.getCommand('agentSession.changeDirectory')!, 'target');
	assert.deepEqual(workspaceChanges.splice(0), [['target', URI.file('/new-workspace').fsPath]]);
	assert.deepEqual(warnings, []);
	destination = copySession(destination, { artifacts: constObservable([{ ...artifact, uri: URI.file('/workspace/plan.md').toString() }]) });
	await services.invokeFunction(CommandsRegistry.getCommand('agentSession.changeDirectory')!, 'target');
	assert.deepEqual(workspaceChanges.splice(0), [['target', URI.file('/new-workspace').fsPath]], 'Saved links do not interrupt a switch');
	dirtyWorkingCopies.push({ resource: URI.file('/workspace/plan.md') });
	await services.invokeFunction(CommandsRegistry.getCommand('agentSession.changeDirectory')!, 'target');
	assert.match(warnings[0], /文件会保留在 \/workspace/);
	assert.deepEqual(workspaceChanges, []);
	dirtyWorkingCopies.length = 0;
	preview = true;
	confirmChange = true;
	await services.invokeFunction(CommandsRegistry.getCommand('agentSession.changeDirectory')!, 'target');
	assert.deepEqual(workspaceChanges.splice(0), [['target', URI.file('/new-workspace').fsPath]]);
	await services.invokeFunction(CommandsRegistry.getCommand('agentSession.clearDirectory')!, 'target');
	assert.equal(warnings.length, 3);
	assert.deepEqual(workspaceChanges.splice(0), [['target', null]]);
	busy = true;
	assert.ok(createSessionWorkspaceActions('target', 'target', management, commands).every(action => !action.enabled));
	await services.invokeFunction(CommandsRegistry.getCommand('agentSession.clearDirectory')!, 'target');
	assert.equal(warnings.length, 3);
	destination = copySession(destination, { workspace: null });
	assert.deepEqual(createSessionWorkspaceActions('target', 'target', management, commands).map(action => action.label), ['设置工作目录…']);
	target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	assert.equal(menu?.getActions().some(action => action.id === 'agentSession.addToProject'), false);
	assert.equal(menu?.getActions().find(action => action.id === 'sessions.list.moveToProject')?.label, '更改项目');
	assert.equal(menu?.getActions().find(action => action.id === 'sessions.list.removeFromProject')?.label, '从项目中移除');
	assert.equal(menu?.getActions().some(action => action.id === 'agentSession.changeDirectory'), false);
	menu?.onHide?.(true);
	busy = false;
	target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	assert.equal(menu?.getActions().some(action => action.id === 'agentSession.changeDirectory'), false);
	assert.deepEqual(invoked, [['sessions.list.moveChatToSession', { sessionId: 'source', threadId: 'original' }]]);
});

test('Session hover localizes the project folder independently of the thread directory', () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		const session: ISession = createSession({
			sessionId: 'session', title: 'Session', status: 'active', nextApprovalMode: 'manual', chats: [],
			providerLabel: 'Provider name', workspace: { authorityId: 'local', root: '/workspace' },
		});
		assert.deepEqual(getSessionSummaryHoverData(session), ['项目文件夹：/workspace', '提供方：Provider name']);
		const chat = copySession(session, {
			chats: [{
				threadId: 'child', status: 'active', origin: { type: 'root' },
				workspace: { authorityId: 'remote', root: '/child-workspace' },
			}]
		}).getChat('child')!;
		assert.deepEqual(getSessionSummaryHoverData(session, chat), ['项目文件夹：/workspace', '提供方：Provider name']);
		assert.deepEqual(getSessionSummaryHoverData(session, copyChat(chat, { workspace: null })), ['项目文件夹：/workspace', '提供方：Provider name']);
		assert.deepEqual(getSessionSummaryHoverData(copySession(session, { workspace: null }), chat), ['提供方：Provider name']);
	} finally {
		resetNlsResolver();
	}
});

test('Session hover discards Git results after the session moves or disappears', async () => {
	const session: ISession = createSession({
		sessionId: 'session', title: 'Session', status: 'active', nextApprovalMode: 'manual',
		workspace: { authorityId: 'local', root: '/original' },
		chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' } }],
	});
	for (const nextSessions of [[copySession(session, { workspace: { authorityId: 'local', root: '/moved' } })], []]) {
		let sessions: readonly ISession[] = [session];
		const management = { ...testSessionLookup, pendingArchives: noPendingArchives, get sessions() { return sessions; } } as ISessionsManagementService;
		const git = new DeferredPromise<readonly { head: { type: string; name: string; }; }[]>();
		const scopes = {
			getScope: () => ({
				assertCurrent() { },
				backendIdentity: (id: string) => id,
				services: {
					chat: { readThreadChanges: async () => undefined },
					host: { localGit: { readRepositoryContexts: () => git.p } },
				},
			}),
		} as unknown as ISessionProviderScopeService;
		const details = loadSessionSummaryHoverDetails(management, scopes, session.sessionId, 'root', CancellationToken.None);
		sessions = nextSessions;
		await git.complete([{ head: { type: 'branch', name: 'original' } }]);
		assert.deepEqual(await details, []);
	}
});


for (const outcome of ['confirmed', 'cancelled', 'failed', 'disposed'] as const) test(`archive click feedback follows the completed operation (${outcome})`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using changes = new Emitter<void>();
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'feedback', flushInterval: 0 });
	const pending = new DeferredPromise<unknown>();
	const animations: Array<{ cancelled: boolean; }> = [];
	Object.defineProperty(dom.window.HTMLElement.prototype, 'animate', {
		value: () => {
			const animation = { cancelled: false, finished: new Promise(() => { }), cancel() { this.cancelled = true; } };
			animations.push(animation);
			return animation;
		}
	});
	let drafts = [{ untitledSessionId: 'feedback', title: 'Synthetic feedback', forkSource: { sessionId: 'source', threadId: 'root' } }];
	const source = createSession({ sessionId: 'source', windowMode: 'chat', title: 'Source', status: 'active', chats: [{ threadId: 'root', origin: { type: 'root' }, status: 'active' }], nextApprovalMode: 'manual' });
	const sessions = { ...testSessionLookup, pendingArchives: noPendingArchives, sessions: [source], get untitledSessions() { return drafts; }, state: 'ready', onDidChange: changes.event } as unknown as ISessionsManagementService;
	const views = { onDidChange: changes.event, ...testSessionPanes({ code: () => (undefined), visible: () => ([]) }), } as unknown as ISessionsService;
	let menu: IContextMenuDelegate | undefined;
	const commands = { executeCommand: () => pending.p } as unknown as ICommandService;
	using list = new TestSessionsList(dom.window.document.body, 'Sessions', 'chat', sessions, views,
		{ _serviceBrand: undefined, onDidChange: Event.None, getSessionPullRequests: () => [], watchSessionPullRequests: () => toDisposable(() => { }), getSessionIssues: () => [], attachIssue: async () => { }, detachIssue: async () => { }, initialize: () => { }, attachPullRequest: async () => { }, detachPullRequest: async () => { }, invokePullRequestArtifact: async () => { } },
		emptyGroups, storage, emptyProjects, commands,
		{ showContextMenu: (delegate: IContextMenuDelegate) => { menu = delegate; } } as IContextMenuService, listCustomViews, new MenuService(commands, menuContexts), listNotifications, new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences, menuContexts);
	const row = list.domNode.querySelector<HTMLElement>('[data-item="untitled:feedback"]')!;
	Object.defineProperty(row, 'getBoundingClientRect', { value: () => new dom.window.DOMRect(10, 48, 240, 28) });
	row.querySelector<HTMLButtonElement>('.ash-sessions-list-actions button')!.click();
	const run = Promise.resolve(menu!.getActions().find(action => action.id === 'agentSession.archive')!.run());
	assert.equal(dom.window.document.querySelector('.ash-click-confetti'), null, 'Pending confirmation produces no celebration');
	if (outcome === 'confirmed') {
		drafts = [];
		changes.fire();
		assert.equal(row.isConnected, false);
	}
	if (outcome === 'disposed') list.dispose();
	if (outcome === 'failed') {
		await pending.error(new Error('Synthetic archive failure'));
		await assert.rejects(run, /Synthetic archive failure/);
	} else {
		await pending.complete(outcome !== 'cancelled');
		await run;
	}
	const overlay = dom.window.document.querySelector<HTMLElement>('.ash-click-confetti');
	assert.equal(!!overlay, outcome === 'confirmed');
	if (overlay) assert.deepEqual([overlay.style.left, overlay.style.top], ['10px', '48px']);
	list.dispose();
	assert.equal(dom.window.document.querySelector('.ash-click-confetti'), null);
	assert.ok(animations.every(animation => animation.cancelled));
});

test('passive management labels use the installed Chinese catalog and retain unknown states', () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		assert.match(getSessionsListGroupingHelp(), /按 R 重命名/);
		const statuses = ['idle', 'needsInput', 'working', 'readyForReview', 'completed', 'failed', 'stopped'] as const;
		assert.deepEqual(statuses.map(status => sessionManagementLabel({ status, statusChangedAtUnixMs: 10 })), ['空闲', '需要回应', '进行中', '待审阅', '已完成', '失败', '已停止']);
		assert.equal(sessionManagementLabel(undefined), undefined);
	} finally { resetNlsResolver(); }
});

test('Sidebar keyboard menus move sections and durable rows independently across refresh and recreation', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using locale = toDisposable(resetNlsResolver);
	using changed = new Emitter<void>();
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'list', flushInterval: 0 });
	const catalog = ['one', 'two', 'three'].map(sessionId => createSession({
		sessionId, title: sessionId, status: 'active' as const, nextApprovalMode: 'manual' as const,
		workspace: { authorityId: 'local', root: '/workspace' },
		chats: [{ threadId: 'root', status: 'active' as const, origin: { type: 'root' as const } }],
	}));
	let sessions = catalog;
	const pendingArchives = observableValue<ReadonlySet<string>>('pending archives', new Set());
	const management = { ...testSessionLookup, pendingArchives, get sessions() { return sessions; }, untitledSessions: [], state: 'ready', onDidChange: changed.event } as unknown as ISessionsManagementService;
	const view = { ...testSessionPanes({}), onDidChange: Event.None } as unknown as ISessionsService;
	using groupsChanged = new Emitter<void>();
	let groupEntries = [
		{ sectionId: 'quality', name: 'Quality', sessionIds: ['one', 'two'], icon: 'chat', color: 'charts.blue' },
		{ sectionId: 'release', name: 'Release', sessionIds: ['three'] },
	];
	const groups = {
		getGroups() { return groupEntries; },
		getTree(mode: string) { return new SessionGroupTree(groupEntries, new SessionSectionOrderService(storage), mode); },
		onDidChange: groupsChanged.event,
		async move(id: string, sectionId: string) {
			groupEntries = groupEntries.map(group => ({
				...group,
				sessionIds: [...group.sessionIds.filter(value => value !== id), ...(group.sectionId === sectionId ? [id] : [])],
			}));
			groupsChanged.fire();
		},
	} as unknown as ISessionGroupsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as import('../../../workbench/contrib/sessions/browser/github/githubService.js').IGitHubService;
	let menu: IContextMenuDelegate | undefined;
	const context = { showContextMenu: (delegate: IContextMenuDelegate) => { menu = delegate; } } as IContextMenuService;
	const commands = listCommands;
	const makeList = (mode: 'chat' | 'code', projects = emptyProjects) => new TestSessionsList(dom.window.document.body, 'Sessions', mode, {
		...management, get sessions() { return sessions.map(session => copySession(session, { windowMode: mode })); },
	}, view,
		github, groups, storage, projects, commands, context, listCustomViews, new MenuService(commands, menuContexts), listNotifications,
		new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, { ...projectPreferences, isPinned: id => id === 'work' }, menuContexts);
	const sectionNames = (list: SessionsList) => Array.from(list.domNode.querySelectorAll('[data-section^="group:"] > h3'), heading => heading.textContent);
	const rows = (list: SessionsList) => Array.from(list.domNode.querySelectorAll('[data-parent-section="group:quality"][data-row-order-id]'), row => row.getAttribute('data-row-order-id'));
	const drag = (source: HTMLElement, target: HTMLElement, y = 52) => {
		const button = source.querySelector<HTMLButtonElement>('.ash-sessions-list-item')!;
		const row = target.closest<HTMLElement>('.ash-tree-row')!;
		row.getBoundingClientRect = () => new dom.window.DOMRect(0, 40, 240, 32);
		dom.window.document.elementFromPoint = () => target;
		const pointer = (type: string, clientY: number) => button.dispatchEvent(new dom.window.PointerEvent(type, {
			pointerId: 1, isPrimary: true, pointerType: 'mouse', buttons: type === 'pointerup' ? 0 : 1,
			bubbles: true, cancelable: true, clientX: 20, clientY,
		}));
		pointer('pointerdown', 10);
		pointer('pointermove', y);
		return () => pointer('pointerup', y);
	};
	const moveUp = async (button: HTMLButtonElement) => {
		const tree = button.closest('[role="tree"]')!;
		const id = button.closest<HTMLElement>('.ash-tree-row')!.dataset.treeId;
		const actionId = button.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		button.focus();
		button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
		const action = menu?.getActions().find(candidate => candidate.id === 'sessions.list.moveUp');
		assert.ok(action?.enabled);
		assert.equal(action.label, '上移');
		assert.equal(menu?.getActions().find(candidate => candidate.id === 'sessions.list.moveDown')?.label, '下移');
		await action.run();
		const focused = dom.window.document.activeElement!;
		assert.ok(tree.contains(focused));
		assert.equal(focused.closest<HTMLElement>('.ash-tree-row')?.dataset.treeId, id);
		assert.equal(focused.closest<HTMLElement>('[data-action-id]')?.dataset.actionId, actionId);
		menu = undefined;
	};
	{
		using list = makeList('code');
		assert.deepEqual(sectionNames(list), ['Quality', 'Release']);
		const archivingRow = list.domNode.querySelector<HTMLButtonElement>('[data-item="session:one"] button.ash-sessions-list-item')!;
		archivingRow.focus();
		pendingArchives.set(new Set(['one']), undefined);
		assert.equal(list.domNode.querySelector('[data-item="session:one"]'), null);
		assert.ok(list.domNode.contains(dom.window.document.activeElement));
		assert.deepEqual(groupEntries[0]!.sessionIds, ['one', 'two']);
		pendingArchives.set(new Set(), undefined);
		assert.ok(list.domNode.querySelector('[data-item="session:one"]'));
		const groupTitle = list.domNode.querySelector<HTMLButtonElement>('[data-section="group:quality"] > h3 button')!;
		assert.equal(groupTitle.querySelector('.ash-sessions-list-appearance-icon'), null);
		groupTitle.focus();
		groupTitle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
		assert.deepEqual(menu?.getActions().filter(action => action.label).map(action => action.label),
			['上移', '下移', '新建子分组…', '移动到分组', '重命名', '删除分组']);
		await menu?.getActions().find(action => action.id === 'sessions.list.renameGroup')!.run();
		const editor = list.domNode.querySelector<HTMLInputElement>('[data-section="group:quality"] input[aria-label="分组名称"]')!;
		assert.equal(dom.window.document.activeElement, editor);
		assert.equal(editor.value, 'Quality');
		editor.value = 'Cancelled';
		editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		assert.equal(dom.window.document.activeElement, groupTitle);
		assert.deepEqual(sectionNames(list), ['Quality', 'Release']);
		await moveUp(list.domNode.querySelector<HTMLButtonElement>('[data-section="group:release"] > h3 button')!);
		await moveUp(list.domNode.querySelector<HTMLButtonElement>('[data-item="session:two"] button')!);
		assert.deepEqual(sectionNames(list), ['Release', 'Quality']);
		assert.deepEqual(rows(list), ['two', 'one']);
		const firstRow = list.domNode.querySelector<HTMLElement>('[data-item="session:two"]')!;
		const secondRow = list.domNode.querySelector<HTMLElement>('[data-item="session:one"]')!;
		const targetRow = secondRow.closest<HTMLElement>('.ash-tree-row')!;
		const before = drag(firstRow, secondRow);
		assert.ok(targetRow.classList.contains('ash-dnd-drop-before'));
		before();
		assert.deepEqual(rows(list), ['two', 'one']);
		const after = drag(firstRow, secondRow, 60);
		assert.ok(targetRow.nextElementSibling?.classList.contains('ash-dnd-drop-before'));
		after();
		assert.equal(list.domNode.querySelector('.ash-dnd-dragging, .ash-dnd-drop-before'), null);
		assert.deepEqual(rows(list), ['one', 'two']);
		await moveUp(list.domNode.querySelector<HTMLButtonElement>('[data-item="session:two"] button')!);
		sessions = catalog.filter(session => session.sessionId !== 'two');
		changed.fire();
		assert.deepEqual(rows(list), ['one']);
		sessions = catalog;
		changed.fire();
		assert.deepEqual(rows(list), ['two', 'one']);
	}
	using restored = makeList('code');
	assert.deepEqual(sectionNames(restored), ['Release', 'Quality']);
	assert.deepEqual(rows(restored), ['two', 'one']);
	using chat = makeList('chat');
	assert.deepEqual(sectionNames(chat), ['Quality', 'Release']);
	assert.deepEqual(rows(chat), ['one', 'two']);
	chat.domNode.querySelector<HTMLButtonElement>('[data-item="session:two"] .ash-sessions-list-item')!.focus();
	assert.equal(chat.getViewState().focus, 'session:two');
	assert.equal(restored.getViewState().focus, undefined);

	const listModel = new SessionsListModelService(storage);
	listModel.setSortMode('code', 'created');
	assert.deepEqual(rows(restored), ['one', 'two']);
	await moveUp(restored.domNode.querySelector<HTMLButtonElement>('[data-item="session:two"] button')!);
	assert.deepEqual(rows(restored), ['two', 'one']);
	listModel.moveSession('code', 'group:quality', ['two', 'one'], 'one', 'two');
	assert.deepEqual(rows(restored), ['one', 'two']);
	listModel.setSortMode('code', 'updated');
	assert.deepEqual(rows(restored), ['two', 'one']);
	const source = restored.domNode.querySelector<HTMLElement>('[data-item="session:two"]')!;
	assert.equal(source.dataset.parentSection, 'group:quality');
	const destination = restored.domNode.querySelector<HTMLElement>('[data-section="group:release"] > h3 button')!;
	drag(source, destination)();
	await Promise.resolve();
	assert.deepEqual(rows(restored), ['one']);
	const moved = restored.domNode.querySelectorAll<HTMLElement>('[data-item="session:two"]');
	assert.equal(moved.length, 1);
	assert.equal(moved[0].dataset.parentSection, 'group:release');
	assert.equal(moved[0].dataset.rowOrderId, 'two');
	assert.equal(restored.domNode.querySelector('[data-parent-section="recent"][data-row-order-id="two"]'), null);

	// A custom group and a project can share a member, but there is only one draggable row.
	using mixed = makeList('chat', {
		...emptyProjects,
		list: async () => [{ id: 'work', name: 'Work', revision: 1, archived: false, sessionCount: 1, sessionIds: ['one'], folders: [] }],
	});
	await new Promise<void>(resolve => setImmediate(resolve));
	const headings = () => Array.from(mixed.domNode.querySelectorAll<HTMLElement>('[data-section]'), row => row.dataset.section);
	const member = () => mixed.domNode.querySelector<HTMLElement>('[data-item="session:one"]')!;
	const project = () => mixed.domNode.querySelector<HTMLElement>('[data-project-id="work"]')!;
	assert.deepEqual(headings(), ['pinned', 'project:work', 'group:quality', 'group:release', 'recent']);
	assert.equal(mixed.domNode.querySelectorAll('[data-item="session:one"]').length, 1);
	assert.equal(member().dataset.parentSection, 'group:quality');
	await moveUp(mixed.domNode.querySelector<HTMLButtonElement>('[data-section="group:release"] > h3 button')!);
	assert.deepEqual(headings(), ['pinned', 'project:work', 'group:release', 'group:quality', 'recent']);
	assert.ok(mixed.domNode.querySelector('[data-section="group:release"] .ash-sessions-list-more'));
	listModel.setGrouping('chat', 'status');
	assert.deepEqual(headings().slice(0, 2), ['pinned', 'project:work']);
	assert.ok(headings().slice(2).every(key => key?.startsWith('grouping:status:')));
	assert.equal(mixed.domNode.querySelectorAll('[data-row-order-id]').length, 3);
	listModel.setGrouping('chat', 'none');
	assert.deepEqual(headings(), ['pinned', 'project:work', 'recent']);
	assert.equal(member().dataset.parentProjectId, 'work');
	listModel.setGrouping('chat', 'projects');
	assert.deepEqual(headings(), ['pinned', 'project:work', 'group:release', 'group:quality', 'recent']);
	assert.equal(member().dataset.parentSection, 'group:quality');
	drag(member(), project())();
	await Promise.resolve();
	assert.equal(member().dataset.parentProjectId, 'work');
	assert.equal(mixed.domNode.querySelectorAll('[data-item="session:one"]').length, 1);
});

test('Discussion runs stay with the group unless pinned or awaiting attention', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'list', flushInterval: 0 });
	const run = { sessionId: 'reply' };
	new SessionsListModelService(storage).recordDiscussionRun(run);
	const model = new SessionsListModelService(storage);
	assert.equal(model.isSessionListed(run), false);
	assert.equal(model.isSessionListed({ sessionId: 'task' }), true);
	assert.equal(model.isSessionListed(run, true), true);
	model.pinSession(run);
	assert.equal(model.isSessionListed(run), true);
	model.unpinSession(run);
	assert.equal(model.isSessionListed(run), false);
});

test('The sidebar filters durable automation metadata and preserves the active session and same-ID sessions on other hosts', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'list', flushInterval: 0 });
	using selectionChanged = new Emitter<void>();
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using locale = toDisposable(resetNlsResolver);

	const local = 'local-agent-host';
	const remote = 'remote-agent-host';
	const remoteId = sessionIdentity(remote, 'run', local);
	using aria = setARIAContainer(dom.window.document.body);
	const makeSession = (sessionId: string): ISession => createSession({
		sessionId, title: sessionId, status: 'active', nextApprovalMode: 'manual',
		chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' }, workspace: { authorityId: 'local', root: '/workspace' } }],
	});
	const manual: ISession = copySession(makeSession('manual'), {
		workspace: { authorityId: 'local', root: '/workspace/repo/folder' },
		chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' } }],
		management: { status: 'working', statusChangedAtUnixMs: 1 },
	});
	const automated: ISession = copySession(makeSession(remoteId), { source: 'automation' });
	const catalog = [manual, makeSession('run'), automated];
	const management = {
		...testSessionLookup,
		pendingArchives: noPendingArchives,
		sessions: catalog, untitledSessions: [], state: 'ready', onDidChange: Event.None,
		whenDirectoriesReady: async () => {
			catalog[0] = copySession(manual, { chats: [copyChat(manual.chats.get()[0]!, { workspace: { authorityId: 'local', root: '/worktrees/repo/folder' } })] });
		},
	} as unknown as ISessionsManagementService;
	let activeSelection: ReturnType<ISessionsService['codeHost']['selection']['get']>;
	const view = { onDidChange: selectionChanged.event, ...testSessionPanes({ code: () => { return activeSelection; } }) } as unknown as ISessionsService;
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [], watchSessionPullRequests: () => toDisposable(() => { }) } as unknown as IGitHubService;
	let menu: IContextMenuDelegate | undefined;
	const context = { showContextMenu: (delegate: IContextMenuDelegate) => { menu = delegate; } } as IContextMenuService;
	const project: Project = {
		id: 'release', name: 'Release', revision: 1, archived: false, createdAtMs: 1, updatedAtMs: 1, sessionCount: 2,
		description: '', materials: [], sessionIds: ['manual', 'run'],
	};
	const projects = { onDidChange: Event.None, list: async () => [project], read: async () => project } as unknown as IProjectService;
	const repositoryReads: { sessionId: string; path: string; }[] = [];
	const scopes = {
		onDidChangeScopes: Event.None,
		getScope: () => ({
			backendIdentity: (id: string) => id,
			assertCurrent() { },
			services: {
				host: {
					localGit: {
						readRepositoryContexts: async (directory: { sessionId: string; path: string; }) => {
							repositoryReads.push(directory);
							return [{
								label: 'repo', path: '', rootPath: '/worktrees/repo',
								remotes: [{ name: 'origin', identity: { host: 'git.example', owner: 'team', repository: 'repo' } }],
							}];
						},
					}
				}
			},
		}),
	} as unknown as ISessionProviderScopeService;
	const makeList = (mode: ConstructorParameters<typeof SessionsList>[2]) => new TestSessionsList(dom.window.document.body, 'Sessions', mode, {
		...management, get sessions() { return catalog.map(session => copySession(session, { windowMode: mode === 'chat' ? 'chat' : 'code' })); },
	}, view,
		github, emptyGroups, storage, projects, listCommands, context, listCustomViews, listMenus, listNotifications,
		new SessionsListModelService(storage), new SessionSectionOrderService(storage), noAttention, listDialogs, listLog, projectPreferences, menuContexts, undefined, scopes);
	const rows = (list: SessionsList) => Array.from(list.domNode.querySelectorAll<HTMLElement>('[data-row-order-id]'), row => row.dataset.rowOrderId);
	const submenuAction = (list: SessionsList, submenu: string, id: string): IAction => {
		list.domNode.querySelector<HTMLButtonElement>('.ash-sessions-list-more button[aria-haspopup="menu"]')!.click();
		const show = menu?.getActions().find(candidate => candidate.id === submenu);
		assert.ok(show instanceof SubmenuAction);
		menu?.onHide?.(true);
		const action = show.actions.find(candidate => candidate.id === id);
		assert.ok(action);
		return action;
	};
	const filter = (list: SessionsList): IAction => {
		const action = submenuAction(list, 'sessions.list.show', 'sessions.list.toggleAutomationSessions');
		assert.equal(action.label, list.domNode.dataset.mode === 'chat' ? '始终显示任务生成的聊天' : '始终显示任务生成的会话');
		return action;
	};
	const includeRuns = (list: SessionsList): IAction => {
		const action = submenuAction(list, 'sessions.list.show', 'sessions.list.showAutomationRuns');
		assert.equal(action.label, list.domNode.dataset.mode === 'chat' ? '包含任务生成的聊天' : '包含任务生成的会话');
		return action;
	};

	using code = makeList('code');
	assert.deepEqual(rows(code), ['manual', 'run']);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(code.domNode.querySelector('[data-row-order-id="manual"]')?.getAttribute('data-parent-section'), 'recent');
	assert.equal(filter(code).checked, false);
	await filter(code).run();
	assert.deepEqual(rows(code), ['manual', 'run', remoteId]);

	using chat = makeList('chat');
	assert.deepEqual(rows(chat), ['manual', 'run', remoteId]);
	assert.equal(filter(chat).checked, true);
	activeSelection = { kind: 'session', active: { session: automated, threadId: 'root' } };
	selectionChanged.fire();
	await filter(chat).run();
	assert.deepEqual(rows(chat), ['manual', 'run', remoteId]);
	activeSelection = undefined;
	selectionChanged.fire();
	assert.deepEqual(rows(code), ['manual', 'run']);
	assert.deepEqual(rows(chat), ['manual', 'run']);

	await submenuAction(chat, 'sessions.list.show', 'sessions.list.showAutomationSessionsAfterReply').run();
	assert.deepEqual(rows(chat), ['manual', 'run']);
	const listModel = new SessionsListModelService(storage);
	await includeRuns(chat).run();
	assert.deepEqual(rows(chat), ['manual', 'run', remoteId]);
	assert.equal(includeRuns(code).checked, true);
	assert.equal(listModel.automationSessionsMode, 'afterReply');
	listModel.setAutomationSessionOverride(automated, 'hide');
	assert.deepEqual(rows(chat), ['manual', 'run']);
	await includeRuns(code).run();
	assert.equal(listModel.getAutomationSessionOverride(automated), 'hide');
	listModel.setAutomationSessionOverride(automated, undefined);
	assert.deepEqual(rows(chat), ['manual', 'run']);
	listModel.recordAutomationSessionReply(automated);
	assert.deepEqual(rows(chat), ['manual', 'run', remoteId]);

	const automationRow = chat.domNode.querySelector<HTMLElement>(`[data-row-order-id="${remoteId}"]`)!;
	automationRow.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
	await menu!.getActions().find(action => action.id === 'sessions.list.overrideAutomationVisibility')!.run();
	assert.deepEqual(rows(chat), ['manual', 'run']);
	listModel.recordAutomationSessionReply(automated);
	assert.deepEqual(rows(chat), ['manual', 'run']);
	listModel.setAutomationSessionsMode('always');
	assert.deepEqual(rows(chat), ['manual', 'run']);
	listModel.setAutomationSessionOverride(automated, undefined);
	assert.deepEqual(rows(chat), ['manual', 'run', remoteId]);

	await submenuAction(code, 'sessions.list.environment', 'sessions.list.environment.item.local').run();
	assert.deepEqual(rows(code), ['manual']);
	code.domNode.querySelector<HTMLButtonElement>('.ash-sessions-list-more button[aria-haspopup="menu"]')!.click();
	await menu!.getActions().find(action => action.id === 'sessionsViewPane.resetFilters')!.run();
	menu!.onHide?.(true);
	assert.deepEqual(rows(code), ['manual', 'run']);
	const undo = code.domNode.querySelector<HTMLButtonElement>('.ash-sessions-list-notification button')!;
	undo.focus();
	undo.click();
	await Promise.resolve();
	assert.equal(code.domNode.querySelector('.ash-sessions-list-notification'), null);
	assert.deepEqual(rows(code), ['manual']);
	await submenuAction(code, 'sessions.list.environment', 'sessions.list.environment.all').run();
	assert.deepEqual(rows(code), ['manual', 'run', remoteId]);

	await submenuAction(code, 'sessions.list.sortBy', 'sessions.list.sortBy.name').run();
	await submenuAction(code, 'sessions.list.sortBy', 'sessions.list.sortDirection.descending').run();
	assert.deepEqual(rows(code), [...catalog].sort((left, right) => right.title.get().localeCompare(left.title.get())).map(session => session.sessionId));
	assert.deepEqual(rows(chat), ['manual', 'run', remoteId]);
	assert.equal(submenuAction(chat, 'sessions.list.sortBy', 'sessions.list.sortBy.updated').checked, true);
	await submenuAction(chat, 'sessions.list.sortBy', 'sessions.list.sortBy.name').run();
	await submenuAction(chat, 'sessions.list.sortBy', 'sessions.list.sortDirection.descending').run();
	assert.deepEqual(rows(chat), [...catalog].sort((left, right) => right.title.get().localeCompare(left.title.get())).map(session => session.sessionId));

	await submenuAction(code, 'sessions.list.groupBy', 'sessions.list.groupBy.status').run();
	assert.equal(submenuAction(chat, 'sessions.list.groupBy', 'sessions.list.groupBy.projects').checked, true);
	await submenuAction(chat, 'sessions.list.groupBy', 'sessions.list.groupBy.status').run();
	const working = chat.domNode.querySelector('[data-section="grouping:status:working"]')!;
	assert.equal(working.querySelector('h3 button')?.textContent, '进行中');
	assert.equal(chat.domNode.querySelector('[data-parent-section="grouping:status:working"][data-row-order-id]')?.getAttribute('data-row-order-id'), 'manual');
	assert.equal(submenuAction(chat, 'sessions.list.groupBy', 'sessions.list.groupBy.status').checked, true);
	assert.equal(repositoryReads.length, 0);
	await submenuAction(chat, 'sessions.list.groupBy', 'sessions.list.groupBy.projects').run();
	assert.equal(chat.domNode.querySelector('[data-row-order-id="manual"]')?.getAttribute('data-parent-section'), 'recent');
	await submenuAction(chat, 'sessions.list.groupBy', 'sessions.list.groupBy.environment').run();
	assert.equal(chat.domNode.querySelector('[data-section="grouping:environment:local"] h3 button')?.textContent, '本地');
	await submenuAction(chat, 'sessions.list.groupBy', 'sessions.list.groupBy.repository').run();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(repositoryReads.filter(read => read.sessionId === 'manual'), [{ sessionId: 'manual', path: '/worktrees/repo/folder' }]);
	assert.ok([...chat.domNode.querySelectorAll('[data-section^="grouping:repository:"] > h3 button')].some(button => button.textContent === 'team/repo'));
	await submenuAction(chat, 'sessions.list.groupBy', 'sessions.list.groupBy.none').run();
	assert.equal(chat.domNode.querySelector('[data-section^="grouping:"]'), null);

	const contributedRow: SessionsCatalogRow = {
		id: 'catalog-manual', title: manual.title.get(), groupingContext: manual, selected: false,
		open() { }, organization: () => undefined, getActions: () => [],
	};
	using contributed = makeList({
		accessibility: chatCatalogAccessibility,
		catalog: {
			snapshot: observableValue<SessionsCatalogSnapshot>('testCatalog', {
				loading: false, sections: [{ key: 'recent', rows: [contributedRow], projects: [] }],
			}),
			loadMore() { },
		},
	});
	const parent = () => contributed.domNode.querySelector('[data-item="catalog-manual"]')?.getAttribute('data-parent-section');
	assert.equal(parent(), 'recent');
	assert.equal(submenuAction(code, 'sessions.list.groupBy', 'sessions.list.groupBy.status').checked, true);
	await submenuAction(contributed, 'sessions.list.groupBy', 'sessions.list.groupBy.status').run();
	assert.equal(parent(), 'grouping:status:working');
	await submenuAction(contributed, 'sessions.list.groupBy', 'sessions.list.groupBy.environment').run();
	assert.equal(parent(), 'grouping:environment:local');
	await submenuAction(contributed, 'sessions.list.groupBy', 'sessions.list.groupBy.repository').run();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(parent(), 'grouping:repository:["git.example","team","repo"]');
	await submenuAction(contributed, 'sessions.list.groupBy', 'sessions.list.groupBy.projects').run();
	assert.equal(parent(), 'recent');
	await submenuAction(contributed, 'sessions.list.groupBy', 'sessions.list.groupBy.none').run();
	assert.equal(parent(), 'recent');
});

test('list Undo counts only visible time outside hover and keyboard focus', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
	using lifetime = toDisposable(() => dom.window.close());
	mock.timers.enable({ apis: ['Date', 'setTimeout'] });
	using timers = toDisposable(() => mock.timers.reset());
	const { body } = dom.window.document;
	using aria = setARIAContainer(body);
	using services = new InstantiationService();
	registerListNotificationServices(services, listNotifications);
	using notice = new SessionsListNotification(body, 'Filters reset', () => { }, services, () => { });
	const region = body.querySelector<HTMLElement>('.ash-sessions-list-notification')!;
	mock.timers.tick(4000);
	region.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
	mock.timers.tick(12000);
	const button = region.querySelector('button')!;
	button.focus();
	region.dispatchEvent(new dom.window.MouseEvent('mouseleave'));
	mock.timers.tick(12000);
	assert.ok(region.isConnected);
	button.blur();
	mock.timers.tick(5999);
	assert.ok(region.isConnected);
	mock.timers.tick(1);
	assert.ok(!region.isConnected);
});

test('list Undo prevents duplicate requests and remains available after failure', async () => {
	const dom = new JSDOM('<!doctype html><body><button>Sessions</button></body>', { pretendToBeVisual: true, url: 'https://ash.test' });
	using lifetime = toDisposable(() => dom.window.close());
	const { body } = dom.window.document;
	using aria = setARIAContainer(body);
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'undo', flushInterval: 0 });
	using notifications = new NotificationService(storage);
	using services = new InstantiationService();
	registerListNotificationServices(services, notifications);
	const row = body.querySelector('button')!;
	const pending = new DeferredPromise<void>();
	let attempts = 0;
	using notice = new SessionsListNotification(body, 'Filters reset', () => {
		if (++attempts === 1) return pending.p;
	}, services, () => row.focus());
	const undo = body.querySelector<HTMLButtonElement>('.view-notification .message-action-button')!;
	undo.focus();
	undo.click();
	assert.equal(undo.getAttribute('aria-disabled'), 'true');
	undo.click();
	assert.equal(attempts, 1);
	await pending.error(new Error('Could not undo'));
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(notifications.model.getNotifications()[0]?.message, 'Could not undo');
	assert.equal(undo.hasAttribute('aria-disabled'), false);
	assert.equal(dom.window.document.activeElement, undo);
	undo.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(attempts, 2);
	assert.equal(undo.isConnected, false);
	assert.equal(dom.window.document.activeElement, row);
});

test('A notice keeps keyboard focus across other modes and returns it to the list on Escape', () => {
	const dom = new JSDOM('<!doctype html><body><button>Sessions</button></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	const { body } = dom.window.document;
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'list', flushInterval: 0 });
	const model = new SessionsListModelService(storage);
	const row = body.querySelector('button')!;
	using services = new InstantiationService();
	registerListNotificationServices(services, listNotifications);
	using view = new SessionNotificationRenderer(body, 'chat', model.notices, services, () => row.focus());
	using chat = model.showNotice({ message: 'Retry', mode: 'chat', severity: Severity.Warning, action: { label: 'Retry', run() { } }, dismiss: () => chat.dispose() });
	const retry = body.querySelector<HTMLButtonElement>('section button')!;
	retry.focus();
	using code = model.showNotice({ message: 'Code', mode: 'code', severity: Severity.Info, dismiss() { } });
	assert.equal(dom.window.document.activeElement, retry);
	retry.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(body.querySelector('section'), null);
	assert.equal(dom.window.document.activeElement, row);
});

test('Project folding uses one profile update, merges other windows and keeps modes independent', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'list', flushInterval: 0 });
	const chat = new SessionsListStateStorage('chat', storage);
	const other = new SessionsListStateStorage('chat', storage);
	const code = new SessionsListStateStorage('code', storage);
	let changes = 0;
	using listener = storage.onDidChangeValue(({ scope, key }) => { if (chat.affects(scope, key)) changes++; });
	assert.equal(other.getSavedCollapseState('drafts', true), true);
	chat.saveBulkCollapseState(['first', 'second'], true);
	chat.saveBulkCollapseState(['first', 'second'], true);
	assert.equal(changes, 1);
	other.saveSectionCollapseState('drafts', false);
	assert.equal(chat.getSavedCollapseState('drafts', true), false);
	assert.equal(other.getSavedCollapseState('second'), true);
	assert.equal(code.getSavedCollapseState('second'), false);
	assert.equal(changes, 2);
});

test('Obsolete shared preferences are removed without changing per-mode settings', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using domLifetime = toDisposable(() => dom.window.close());
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'list', flushInterval: 0 });
	storage.store('sessions.list.chat.collapsed.pinned', true, StorageScope.PROFILE, StorageTarget.MACHINE);
	storage.store('sessions.list.grouping.code', 'status', StorageScope.PROFILE, StorageTarget.USER);
	storage.store('sessions.list.sortMode', 'created', StorageScope.PROFILE, StorageTarget.USER);
	storage.store('sessions.list.sortDirection', 'ascending', StorageScope.PROFILE, StorageTarget.USER);
	storage.store('sessions.list.grouping', 'repository', StorageScope.PROFILE, StorageTarget.USER);
	const model = new SessionsListModelService(storage);
	assert.deepEqual(model.getSort('chat'), { field: 'updated', direction: 'descending' });
	assert.deepEqual(model.getSort('code'), { field: 'updated', direction: 'descending' });
	assert.equal(model.getGrouping('chat'), 'projects');
	assert.equal(model.getGrouping('code'), 'status');
	assert.equal(storage.get('sessions.list.chat.collapsed.pinned', StorageScope.PROFILE), undefined);
	assert.equal(storage.get('sessions.list.grouping', StorageScope.PROFILE), undefined);
	assert.equal(storage.get('sessions.list.sortMode', StorageScope.PROFILE), undefined);
	assert.equal(storage.get('sessions.list.sortDirection', StorageScope.PROFILE), undefined);

	model.setSortMode('chat', 'name');
	model.setSortDirection('code', 'descending');
	model.setGrouping('chat', 'none');
	const reopened = new SessionsListModelService(storage);
	assert.equal(reopened.getGrouping('chat'), 'none');
	assert.equal(reopened.getGrouping('code'), 'status');
	assert.deepEqual(reopened.getSort('chat'), { field: 'name', direction: 'ascending' });
	assert.deepEqual(reopened.getSort('code'), { field: 'updated', direction: 'descending' });
});

test('list Undo merges batches, retries only remaining changes and forgets dismissed operations', async () => {
	const undo = new SessionsListUndoService();
	let invoke!: () => void | Promise<void>;
	let dismiss!: () => void;
	let visible = true;
	const labels: string[] = [];
	using presenter = undo.registerPresenter({
		visible: () => visible,
		show: (message, run, closed) => {
			labels.push(message);
			invoke = run;
			dismiss = closed;
			return toDisposable(closed);
		},
	});
	const calls: number[] = [];
	let fail = true;
	const change = (id: number) => async () => {
		calls.push(id);
		if (fail && id === 2) throw new Error('retry');
	};
	undo.show('archive', [change(1)], String);
	undo.show('archive', [change(2), change(3)], String);
	await assert.rejects(async () => invoke(), /retry/);
	fail = false;
	await invoke();
	assert.deepEqual(calls, [3, 2, 2, 1]);
	dismiss();
	undo.show('archive', [change(4)], String);
	undo.show('delete', [change(5)], String);
	dismiss();
	undo.show('delete', [change(6)], String);
	await invoke();
	assert.deepEqual(calls, [3, 2, 2, 1, 6]);
	assert.deepEqual(labels, ['1', '3', '1', '1', '1']);
	visible = false;
	assert.equal(undo.show('archive', [change(7)], String), false);
});

test('scheduled cards isolate provider threads, retire one-time delivery before sending and reject stale actions', async () => {
	const at = Date.now() + 60000;
	const plan: IAutomationDescriptor = {
		id: 'once', name: 'Reply', prompt: 'Check results', createdAt: 0, updatedAt: 0, revision: 1, enabled: true,
		target: { directory: '/', providerId: 'remote', session: { type: 'continue', sessionId: 's', threadId: 't' } },
		schedule: { type: 'once', at }, nextRunAt: at,
	};
	const messages = scheduledMessages([plan, { ...plan, id: 'first', nextRunAt: at - 1 }, { ...plan, enabled: false },
		{ ...plan, nextRunAt: null }, { ...plan, kind: 'pullRequestFollowUp' }, { ...plan, target: { ...plan.target, session: { type: 'new' } } }]);
	const key = JSON.stringify(['s', 't'].map(id => sessionIdentity('remote', id, 'local-agent-host')));
	assert.deepEqual(messages.get(key)?.map(item => item.id), ['first', 'once']);
	assert.equal(messages.size, 1);
	let current = plan;
	const calls: string[] = [];
	const service = {
		getAutomation: () => current, canRunAutomation: () => true, canUpdateAutomation: () => true,
		updateAutomationIfUnchanged: async (id: string, patch: { enabled: boolean; }, expected: IAutomationDescriptor) => {
			assert.equal(id, plan.id);
			assert.equal(expected, current);
			calls.push(patch.enabled ? 'resume' : 'pause');
			current = { ...current, ...patch, revision: current.revision + 1, nextRunAt: patch.enabled ? at : null };
			return { kind: 'updated', automation: current };
		},
	} as unknown as IAutomationService;
	using services = new InstantiationService();
	services.registerInstance(IAutomationRunner, {
		_serviceBrand: undefined,
		runOnce(automation) {
			assert.equal(automation.enabled, false);
			calls.push('send');
			return { whenDispatched: Promise.resolve({ kind: 'accepted' }), whenCompleted: Promise.resolve() };
		},
	});
	const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
	using lifetime = toDisposable(() => dom.window.close());
	const row = dom.window.document.body;
	let card!: HTMLElement;
	const hover = {
		setupHover({ content }: HoverSetupOptions) {
			if (typeof content === 'function') card = content(CancellationToken.None) as HTMLElement;
			return toDisposable(() => { });
		},
	} as unknown as IHoverService;
	using indicator = new SessionScheduledRequestsCard([plan], row, hover, service, services, listNotifications);
	assert.ok(row.querySelector('.ash-session-scheduled-indicator'));
	assert.ok(card.textContent.includes(plan.prompt));
	assert.equal(card.querySelectorAll('button').length, 3);
	await manageScheduledMessage(plan, 'send', service, services);
	await assert.rejects(manageScheduledMessage(plan, 'send', service, services));
	current = plan;
	await manageScheduledMessage(plan, 'cancel', service, services);
	assert.deepEqual(calls, ['pause', 'send', 'pause']);
});
