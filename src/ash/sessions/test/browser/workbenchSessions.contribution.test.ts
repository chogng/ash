import { IAgentsChatPartService } from '../../../workbench/contrib/sessions/browser/agentsView/agentsChatPart.js';
import { getEditorWindowSessionsSingletons } from '../../../workbench/contrib/sessions/browser/editorWindow/editorWindowSessionsServices.js';
import { registerTestEditorWindowNavigation } from '../../../workbench/contrib/sessions/test/browser/testEditorWindowNavigation.js';
import { ISessionHost, ISessionHostService } from '../../../workbench/services/sessions/browser/sessionHost.js';
import { testSessionLookup } from '../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { createSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { ISessionGroupsService } from '../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { SessionsChatService } from '../../../workbench/contrib/sessions/providers/agentHost/browser/sessionsChatService.js';
import { IAgentExecutionSettingsService } from '../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ITurnChangesApi } from '../../../platform/agentHost/common/agentTurnChanges.js';
import { ILanguageModelsService } from '../../../workbench/contrib/chat/common/languageModels.js';
import { IPromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { ILanguageModelToolsService } from '../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { ISessionPrimaryProviderServices, ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IAgentConnection, IAgentHostInputCompletionService } from '../../../platform/agentHost/common/agentService.js';
import type { AgentHostInputCompletionRequest, AgentSession } from '../../../platform/agentHost/common/agent.js';
import { NEW_FILE_TAB_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IAgentSessionActionsService } from '../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { SessionActionsService } from '../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import { ISessionsProvidersService } from '../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsRecentWorkspacesService } from '../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';

import { quickInputServiceTestControls } from '../../../platform/quickinput/test/browser/testQuickInputService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { OPEN_CHAT_CHANGES_COMMAND_ID } from '../../../workbench/contrib/chat/common/chat.js';
import { VIEW_PANE_ID } from '../../../workbench/contrib/scm/common/scm.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { getSingletonServiceDescriptors } from '../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import type { IWorkbenchHost } from '../../../workbench/browser/rendererApi.js';
import { IAgentSessionService, IAgentThreadService, IAgentTurnService } from '../../../platform/agentHost/common/agentService.js';
import { IAgentModelsService } from '../../../platform/models/common/agentModels.js';
import { IDevContainerAgentHostService } from '../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { createDisconnectedRendererApi } from '../../../workbench/browser/rendererApi.js';
import { IAppServerApi, IServerEventApi } from '../../../platform/agentHost/common/appServerApi.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { URI } from '../../../base/common/uri.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../workbench/common/contributions.js';
import type { MultiDiffEditorInput } from '../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorInput.js';
import { IMultiDiffSourceResolverService, MultiDiffSourceResolverService } from '../../../workbench/contrib/multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { IQuickInputService } from '../../../platform/quickinput/common/quickInput.js';
import { IChatService } from '../../../workbench/services/chat/common/chatService.js';
import type { TurnChangeSetSummary } from '../../../platform/agentHost/common/agentTurnChanges.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';
import { IEditorService } from '../../../workbench/services/editor/common/editorService.js';
import { EditorInputSerializers } from '../../../workbench/services/editor/common/editorInputSerializer.js';
import { TestWorkspaceService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { createTurnMultiDiffEditorInput, readTurnChangesComparison } from '../../../workbench/contrib/sessions/browser/turnMultiDiffSource.js';
import { createThreadMultiDiffEditorInput, registerChatChangesActions } from '../../../workbench/contrib/chat/browser/chatEditing/chatEditingActions.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IArtifactCatalogService } from '../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { createTestArtifactCatalogService } from '../common/testArtifactCatalogService.js';
import { AppServerSessionsProvider } from '../../../workbench/contrib/sessions/providers/agentHost/browser/appServerSessionsProvider.js';

const browserEnvironment = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}
await import('../../../workbench/contrib/sessions/browser/editorWindow/editorWindowSessions.contribution.js');
await import('../../../workbench/contrib/sessions/providers/agentHost/browser/editorWindowAgentHost.contribution.js');
registerChatChangesActions();
await import('../../../workbench/contrib/sessionChanges/browser/changesMultiDiffSource.contribution.js');
const { SESSIONS_FILES_CONTAINER_ID } = await import('../../contrib/files/browser/files.contribution.js');

function createReviewServices(profileId: string): InstantiationService {
	const services = new InstantiationService();
	services.registerSingleton(IStorageService, () => new BrowserStorageService({
		ownerWindow: browserEnvironment.window as unknown as Window, workspaceId: profileId, profileId, flushInterval: 0,
	}));
	services.registerInstance(IChatSessionNavigationService, {} as IChatSessionNavigationService);
	services.registerSingleton(ISessionsListModelService, () => services.createInstance(SessionsListModelService));
	services.registerInstance(ISessionGroupsService, { getGroups: () => [] } as unknown as ISessionGroupsService);
	services.registerSingleton(IAgentSessionActionsService, () => services.createInstance(SessionActionsService, undefined));
	return services;
}

test('Workspace changes focus SCM only after their opening command completes', async () => {
	using services = new InstantiationService();
	const opening = new DeferredPromise<void>();
	const calls: string[] = [];
	let unavailable = false;
	services.registerInstance(ICommandService, {
		executeCommand: async (id: string) => {
			if (unavailable) throw new Error('Git changes unavailable');
			calls.push(id);
			await opening.p;
		},
	} as unknown as ICommandService);
	services.registerInstance(IViewsService, {
		focusView: async (id: string) => { calls.push(id); return true; },
	} as unknown as IViewsService);
	const command = CommandsRegistry.getCommand(OPEN_CHAT_CHANGES_COMMAND_ID)!;
	const result = command(services);
	assert.deepEqual(calls, ['git.openWorkspaceChanges']);
	await opening.complete();
	await result;
	assert.deepEqual(calls, ['git.openWorkspaceChanges', VIEW_PANE_ID]);
	unavailable = true;
	await assert.rejects(async () => command(services), /Git changes unavailable/);
	assert.deepEqual(calls, ['git.openWorkspaceChanges', VIEW_PANE_ID]);
});

test('Sessions Files contribution opens its editor through the invoking window', async () => {
	using services = new InstantiationService();
	const opened: string[] = [];
	services.registerInstance(ICommandService, {
		executeCommand: async (id: string) => { opened.push(id); },
	} as unknown as ICommandService);
	using contexts = new ContextKeyService();
	contexts.setContext('sessions.desktopCode', true);
	services.registerInstance(IContextKeyService, contexts);
	const command = CommandsRegistry.getCommand(SESSIONS_FILES_CONTAINER_ID);
	assert.ok(command);
	await services.invokeFunction(command);
	assert.deepEqual(opened, [NEW_FILE_TAB_COMMAND_ID]);
});

test('Sessions registers its regular Workbench service and starts its catalog', async () => {
	let subscriptions = 0;
	let subscriptionsDisposed = 0;
	let catalogLoads = 0;
	let catalogStops = 0;
	const completionRequests: AgentHostInputCompletionRequest[] = [];
	const api = {
		...createDisconnectedRendererApi(),
		completions: {
			onDidChangeConnection: Event.None,
			getTriggerCharacters: () => ['$'],
			async complete(request: AgentHostInputCompletionRequest) { completionRequests.push(request); return []; },
		},
		session: {
			...createDisconnectedRendererApi().session,
			onDidChangeSession: () => { subscriptions++; return toDisposable(() => { subscriptionsDisposed++; }); },
			async subscribeCatalog() { catalogLoads++; return { sessions: [] }; },
			async unsubscribeCatalog() { catalogStops++; },
		},
		model: { async readModel() { return null; } },
	} as unknown as IWorkbenchHost;
	const registrations = getSingletonServiceDescriptors().filter(([id]) =>
		[ISessionsProvidersService, ISessionsRecentWorkspacesService,
			IDevContainerAgentHostService, ISessionProviderScopeService, ISessionPrimaryProviderServices, IChatService].some(service => service === id));
	using services = new InstantiationService(new ServiceCollection(...registrations, ...getEditorWindowSessionsSingletons()));
	using storage = new BrowserStorageService({
		ownerWindow: browserEnvironment.window as unknown as Window,
		workspaceId: 'workbench-sessions-registration',
	});
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	services.registerInstance(IAgentConnection, api);
	services.registerInstance(IAgentSessionService, api.session);
	services.registerInstance(IAgentModelsService, api.model);
	services.registerInstance(IAgentTurnService, api.turn);
	services.registerInstance(IAppServerApi, { _serviceBrand: undefined, isAvailable: true, connectionGeneration: 1, getConnectionState: async () => 'ready', getSlashCommands: async () => [], onConnectionState: Event.None });
	using workspace = new TestWorkspaceService({ id: 'empty-window' });
	services.registerInstance(IWorkspaceContextService, workspace);
	services.registerInstance(IQuickInputService, {} as IQuickInputService);
	services.registerInstance(IAgentThreadService, api.thread);
	services.registerInstance(IServerEventApi, api.events);
	services.registerInstance(ITurnChangesApi, api.turnChanges);
	services.registerInstance(IAgentExecutionSettingsService, api.executionSettings);
	using configuration = new InMemoryConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(ILanguageModelsService, {} as ILanguageModelsService);
	services.registerInstance(IPromptsService, {} as IPromptsService);
	services.registerInstance(ILanguageModelToolsService, {} as ILanguageModelToolsService);
	const editor = { resource: URI.file('/second/active.ts') };
	services.registerInstance(IEditorService, { activeEditor: editor } as unknown as IEditorService);
	services.registerInstance(IViewsService, { openView: async () => { throw new Error('Draft capture must not reveal Chat'); }, focusView: async () => false, getViewWithId: () => undefined } as unknown as IViewsService);
	services.registerInstance(IMultiDiffSourceResolverService, new MultiDiffSourceResolverService());
	const sessions = services.get(ISessionsManagementService);
	const navigation = services.get(IChatSessionNavigationService);
	assert.ok(services.get(IChatService) instanceof SessionsChatService);
	const chatPart = services.get(IAgentsChatPartService);
	assert.equal(chatPart.mainWindowHost, services.get(ISessionHost));
	assert.equal(chatPart.activeChat.get(), undefined);
	await chatPart.closeAllChats();
	assert.deepEqual(services.get(ISessionHostService).hosts.get(), []);
	assert.deepEqual(navigation.getConversations(), []);
	assert.equal(navigation.getActiveConversation(), undefined);
	assert.equal(await navigation.captureActiveDraft(), undefined);
	using contributions = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['sessions.contrib.workbenchStartup']);
	contributions.advance(WorkbenchPhase.BlockRestore);
	await sessions.initialize();
	const providers = services.get(ISessionsProvidersService);
	assert.deepEqual(providers.getProviders().map(provider => provider.id), [LOCAL_AGENT_HOST_PROVIDER_ID]);
	assert.equal(services.get(ISessionsRecentWorkspacesService).getSelected(LOCAL_AGENT_HOST_PROVIDER_ID, { type: 'current' }), undefined);
	assert.equal(subscriptions, 2); // The provider and the ambient Chat backend each consume Session changes.
	assert.equal(catalogLoads, 1);
	using scope = services.get(ISessionProviderScopeService).createScope();
	const completions = scope.get(IAgentHostInputCompletionService);
	assert.deepEqual(completions.getTriggerCharacters(), ['$']);
	const request = { text: '$', offset: 1, directories: [] };
	await completions.complete(request, new AbortController().signal);
	assert.deepEqual(completionRequests, [request]);
	const folders = ['first', 'second'].map((name, index) => ({ name, index, id: name, uri: URI.file('/' + name) }));
	workspace.updateWorkspace({ id: 'multi', folders });
	const draft = sessions.createNewSession();
	const first = { type: 'local', root: folders[0]!.uri.fsPath } as const;
	assert.deepEqual(sessions.createNewSession(undefined, first).composer?.workspace, first);
	editor.resource = URI.file('/first/active.ts');
	assert.deepEqual(sessions.createNewSession().composer?.workspace, first);
	assert.deepEqual(draft.composer?.workspace, { type: 'local', root: folders[1]!.uri.fsPath });
	assert.equal(providers.getProvider(LOCAL_AGENT_HOST_PROVIDER_ID)?.currentWorkspace().type, 'multiple');
	let subscriptionsDisposedAtRemoval: number | undefined;
	using removed = providers.onDidChangeProviders(event => {
		if (event.removed.length) subscriptionsDisposedAtRemoval = subscriptionsDisposed;
	});
	contributions.dispose();
	assert.deepEqual(providers.getProviders(), []);
	assert.equal(subscriptionsDisposedAtRemoval, 0);
	assert.equal(subscriptionsDisposed, 1);
	assert.equal(catalogStops, 1);
});

test('Open in Agents uses the visible untitled chat instead of an older active session', () => {
	const selection = {
		active: { session: { sessionId: 'older-session' }, threadId: 'older-thread' },
		activeUntitledSession: undefined as { readonly untitledSessionId: string; } | undefined,
	};
	using services = new InstantiationService();
	services.registerInstance(ISessionProviderScopeService, {} as ISessionProviderScopeService);
	services.registerInstance(IChatService, {} as IChatService);
	services.registerInstance(ISessionsManagementService, selection as unknown as ISessionsManagementService);
	services.registerInstance(IViewsService, { openView: async () => undefined, focusView: async () => false, getViewWithId: () => undefined } as unknown as IViewsService);
	registerTestEditorWindowNavigation(services);
	const navigation = services.get(IChatSessionNavigationService);
	assert.deepEqual(navigation.getActiveConversation(), { sessionId: 'older-session', threadId: 'older-thread' });
	selection.activeUntitledSession = { untitledSessionId: 'new-chat' };
	assert.equal(navigation.getActiveConversation(), undefined);
});

test('provider-qualified navigation never opens an equal host-local ID on the ambient host', async () => {
	using services = new InstantiationService();
	services.registerInstance(ISessionProviderScopeService, {} as ISessionProviderScopeService);
	services.registerInstance(IChatService, {} as IChatService);
	let opened = 0;
	services.registerInstance(ISessionsManagementService, { openThread: async () => { opened++; } } as unknown as ISessionsManagementService);
	services.registerInstance(IViewsService, {} as IViewsService);
	registerTestEditorWindowNavigation(services);
	const navigation = services.get(IChatSessionNavigationService);
	await assert.rejects(navigation.openConversation('same-session', 'same-thread', 'ssh-agent-host:other'), /another Agent host/);
	assert.equal(opened, 0);
});

test('Agent Host retains a chat Git branch across catalog reads and retires it on directory changes', async () => {
	using services = new InstantiationService();
	const disconnected = createDisconnectedRendererApi();
	let session: AgentSession = {
		access: 'workspace', sessionId: 'session', title: 'Review', status: 'active', executionTarget: { type: 'local', root: '/project' },
		manager: { status: 'idle', statusChangedAtUnixMs: 0 }, threads: [{ threadId: 'thread', title: 'Review', status: 'active' }],
	};
	let directory = '/worktree';
	const threadReads: string[] = [];
	const gitReads: string[] = [];
	using notifications = new Emitter<Parameters<Parameters<IServerEventApi['subscribe']>[0]>[0]>();
	const host: IWorkbenchHost = {
		...disconnected,
		appServer: { ...disconnected.appServer, getConnectionState: async () => 'ready', onConnectionState: Event.None },
		session: {
			...disconnected.session, subscribeCatalog: async () => ({ sessions: [session] }), unsubscribeCatalog: async () => { },
			readCatalog: async () => ({ session }),
		},
		thread: {
			...disconnected.thread, read: async ({ sessionId, threadId, history }) => {
				assert.deepEqual(history, { type: 'latest', turnLimit: 1 });
				threadReads.push(`${sessionId}/${threadId}`);
				const tokens = { reported: 0, complete: true };
				const usage = { modelInvocations: 0, inputTokens: tokens, outputTokens: tokens, cachedInputTokens: tokens, cacheWriteInputTokens: tokens, reasoningTokens: tokens };
				return {
					directory: { type: 'local', root: directory },
					thread: { sessionId, threadId, title: 'Review', advisor: { type: 'default' }, agentId: 'agent', origin: { type: 'root' }, sequence: 0, status: 'active', usage, turns: [] },
					transcript: { sessionId, threadId, durableSequence: 0, revision: 0, entries: [] },
				};
			}
		},
		localGit: {
			...disconnected.localGit, readRepositoryContexts: async ({ sessionId, path }) => {
				assert.equal(sessionId, 'session');
				gitReads.push(path);
				return [{ id: path, label: 'repo', path: '', rootPath: path, remotes: [], head: { type: 'detached', name: '' }, targetBranch: path === '/worktree' ? 'main' : 'feature' }];
			}
		},
		events: { _serviceBrand: undefined, subscribe: listener => notifications.event(listener) },
	};
	services.registerInstance(IAgentConnection, host);
	services.registerInstance(IAppServerApi, host.appServer);
	services.registerInstance(IAgentSessionService, host.session);
	services.registerInstance(IAgentModelsService, host.model);
	services.registerInstance(IAgentTurnService, host.turn);
	services.registerInstance(IDevContainerAgentHostService, {} as IDevContainerAgentHostService);
	services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	using provider = services.createInstance(AppServerSessionsProvider, { workspace: () => ({ type: 'current' }), selectWorkspace: async () => undefined });
	const [initial] = await provider.list();
	const branch = initial!.chats.get()[0]!.gitBranch.get()!;
	assert.equal(branch.value.get(), undefined);
	assert.deepEqual(threadReads, []);
	const loaded = new DeferredPromise<void>();
	using listener = branch.value.onDidChange(() => { void loaded.complete(undefined); });
	branch.resolve();
	assert.deepEqual(threadReads, [], 'catalog prefetch does not read thread history');
	branch.resolve({ allowHistoryRead: true });
	branch.resolve({ allowHistoryRead: true });
	await loaded.p;
	assert.deepEqual(branch.value.get(), { kind: 'target', name: 'main' });
	assert.equal((await provider.readCatalog(session.sessionId, initial))?.chats.get()[0]?.gitBranch.get(), branch);
	branch.resolve();
	assert.deepEqual(threadReads, ['session/thread']);
	assert.deepEqual(gitReads, ['/worktree']);

	notifications.fire({
		method: 'git/statusChanged', params: {
			status: {
				repositoryId: '/worktree', streamInstanceId: 'fixture', historyRevision: 1, historyChangeSilent: false, revision: 1, path: '', changes: [],
				head: { type: 'branch', name: 'local-topic', objectId: 'abc', upstream: null },
			}
		}
	});
	assert.deepEqual(branch.value.get(), { kind: 'current', name: 'local-topic' });
	assert.deepEqual(gitReads, ['/worktree']);

	session = { ...session, executionTarget: { type: 'local', root: '/another-project' } };
	directory = '/another-worktree';
	const moved = (await provider.readCatalog(session.sessionId, initial))!.chats.get()[0]!.gitBranch.get()!;
	assert.notEqual(moved, branch);
	assert.equal(branch.value.get(), undefined);
	assert.equal(moved.value.get(), undefined);
	const movedLoaded = new DeferredPromise<void>();
	using movedListener = moved.value.onDidChange(() => { void movedLoaded.complete(undefined); });
	moved.resolve({ allowHistoryRead: true });
	await movedLoaded.p;
	assert.deepEqual(moved.value.get(), { kind: 'target', name: 'feature' });
	assert.deepEqual(gitReads, ['/worktree', '/another-worktree']);
});

test('Sessions contributes Turn changes and commit actions to the shared multi-diff editor', async () => {
	const summaries: TurnChangeSetSummary[] = [
		{ changeSetId: 'one', sessionId: 'session', threadId: 'thread', turnId: 'turn-one', repositoryId: 'repo', targetBranch: 'main', statistics: { files: 1, additions: 1, deletions: 1 }, captureState: 'sealed', messageState: 'ready', commitState: 'idle', committedPaths: [], dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [], revision: 1 },
		{ changeSetId: 'two', sessionId: 'session', threadId: 'thread', turnId: 'turn-two', repositoryId: 'repo', targetBranch: 'main', statistics: { files: 1, additions: 1, deletions: 1 }, captureState: 'sealed', messageState: 'ready', commitState: 'idle', committedPaths: [], dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [], revision: 2 },
	];
	const commits: string[] = [];
	const opened: MultiDiffEditorInput[] = [];
	const chat = {
		listTurnChanges: async () => summaries,
		readThreadChanges: async () => ({ sequence: 2, revision: 'checkpoint', statistics: { files: 1, additions: 1, deletions: 1 }, repositories: [{ repositoryId: 'repo', files: [{ path: 'src/file.ts', kind: 'modified', binary: false, additions: 1, deletions: 1 }] }], warnings: [] }),
		readThreadChangeFile: async () => ({ path: 'src/file.ts', binary: false, truncated: false, before: 'before', after: 'after' }),
		readTurnChange: async (_sessionId: string, _threadId: string, changeSetId: string) => ({
			summary: summaries.find(summary => summary.changeSetId === changeSetId)!,
			files: [{ path: 'src/file.ts', kind: 'modified', binary: false, additions: 1, deletions: 1 }],
			draftMessage: 'feat: review changes',
		}),
		readTurnChangeFile: async (_sessionId: string, _threadId: string, changeSetId: string) => changeSetId === 'one'
			? { path: 'src/file.ts', binary: false, truncated: false, before: 'before', after: 'middle' }
			: { path: 'src/file.ts', binary: false, truncated: false, before: 'middle', after: 'after' },
		prepareTurnCommit: async (_session: string, _thread: string, selections: unknown, message: string) => {
			assert.deepEqual(selections, [{ changeSetId: 'one', expectedRevision: 1, paths: ['src/file.ts'] }, { changeSetId: 'two', expectedRevision: 2, paths: ['src/file.ts'] }]);
			assert.equal(message, 'feat: reviewed selection');
			return { commitId: 'prepared', targetBranch: 'main', message, files: [{ path: 'src/file.ts', kind: 'modified', binary: false, additions: 1, deletions: 1 }], warnings: [] };
		},
		readTurnCommitFile: async () => ({ path: 'src/file.ts', binary: false, truncated: false, before: 'target', after: 'selected' }),
		commitTurnChange: async (_sessionId: string, _threadId: string, changeSetId: string) => {
			commits.push(changeSetId);
			return summaries;
		},
	} as unknown as IChatService;
	using services = createReviewServices('turn-review');
	services.registerInstance(IQuickInputService, {
		...quickInputServiceTestControls,
		input: async () => 'feat: reviewed selection', createQuickPick() { throw new Error('This scenario uses a message input'); }
	});
	services.registerInstance(IChatService, chat);
	const session = createSession({ sessionId: 'session', title: 'Session', status: 'active', nextApprovalMode: 'manual', chats: [{ status: 'active', origin: { type: 'root' }, threadId: 'thread' }] });
	services.registerInstance(ISessionsManagementService, {
		...testSessionLookup,
		onDidChange: Event.None,
		active: { session, threadId: 'thread' },
		sessions: [session],
		initialize: async () => { },
	} as unknown as ISessionsManagementService);
	const resolvers = new MultiDiffSourceResolverService();
	services.registerInstance(IMultiDiffSourceResolverService, resolvers);
	using contributions = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['sessions.contrib.multiDiffSource']);
	contributions.advance(WorkbenchPhase.BlockStartup);
	assert.deepEqual(resolvers.sourceActions(), []);
	services.registerInstance(IEditorService, {
		openEditor: async (input: MultiDiffEditorInput) => { opened.push(input); },
	} as unknown as IEditorService);
	contributions.advance(WorkbenchPhase.BlockRestore);
	await resolvers.sourceActions()[1]?.run();
	const input = opened[0]!;
	assert.deepEqual({
		before: input.items[0]?.original.initialText,
		after: input.items[0]?.modified.initialText,
		source: input.source,
	}, {
		before: 'before', after: 'after',
		source: { kind: 'external', providerId: 'sessions.turn', label: 'Changes Through Current Turn', repositoryId: 'repo', branchName: 'main' },
	});
	const openChanges = CommandsRegistry.getCommand(OPEN_CHAT_CHANGES_COMMAND_ID)!;
	await openChanges(services, 'session', 'thread');
	const changesInput = opened.pop()!;
	assert.equal(changesInput.label, 'Session Changes');
	assert.equal(changesInput.items[0]?.original.initialText, 'before');
	await assert.rejects(() => createThreadMultiDiffEditorInput(chat, 'session', 'thread', 'stale'), /session changed/);
	assert.equal(changesInput.items[0]?.modified.initialText, 'after');
	await assert.rejects(async () => openChanges(services, 'session', 'unknown-thread'), /no longer available/);
	await assert.rejects(async () => openChanges(services, undefined, 'thread'), /require a session/);
	let managedChangesOpened = 0;
	using managedChanges = CommandsRegistry.register('workbench.agentSessions.action.viewChanges', () => { managedChangesOpened++; });
	services.registerInstance(ICommandService, { executeCommand: async (id: string) => CommandsRegistry.getCommand(id)!(services) } as unknown as ICommandService);
	await openChanges(services, 'session', 'thread');
	assert.equal(managedChangesOpened, 0);
	opened.pop();
	assert.equal(opened.length, 1);

	const restored = EditorInputSerializers.deserialize(EditorInputSerializers.serialize(input)) as MultiDiffEditorInput;
	assert.deepEqual(restored.source, input.source);
	summaries.push({ ...summaries[1]!, changeSetId: 'three', turnId: 'turn-three', revision: 3 });
	const resolved = await resolvers.resolve(restored.resource);
	assert.equal(resolved?.resource.toString(), restored.resource.toString());
	assert.deepEqual(resolved?.resources.map(item => item.label), restored.items.map(item => item.label));
	assert.equal(resolved?.source?.kind, 'external');
	assert.equal(resolvers.primaryRepositoryAction({ ...restored, source: { kind: 'external', providerId: 'test', label: 'Changes', repositoryId: 'repo', branchName: 'main' } }), undefined);
	await resolvers.primaryRepositoryAction(restored)?.run();
	assert.deepEqual(commits, []);
	assert.equal(opened[1]?.items[0]?.original.initialText, 'target');
	assert.equal(opened[1]?.items[0]?.modified.initialText, 'selected');
	await resolvers.primaryRepositoryAction(opened[1]!)?.run();
	assert.deepEqual(commits, ['prepared']);
	const direct = await createTurnMultiDiffEditorInput(chat, { session: { sessionId: 'session' }, threadId: 'thread' } as never, 'currentTurn');
	assert.equal(direct.items[0]?.original.initialText, 'middle');
});

test('Conversation review keeps identical paths in different repositories and rejects a moving checkpoint', async () => {
	let revision = 'before';
	let moveWhileReading = false;
	const chat = {
		readThreadChanges: async () => ({ sequence: 1, revision, statistics: { files: 2, additions: 2, deletions: 2 }, repositories: ['first', 'second'].map(repositoryId => ({ repositoryId, files: [{ path: 'same.txt', kind: 'modified', binary: false, additions: 1, deletions: 1 }] })), warnings: [] }),
		readThreadChangeFile: async (_session: string, _thread: string, _revision: string, repositoryId: string) => { if (moveWhileReading) revision = 'after'; return { path: 'same.txt', binary: false, truncated: false, before: 'base', after: repositoryId }; },
	} as unknown as IChatService;
	const input = await createThreadMultiDiffEditorInput(chat, 'session', 'thread');
	assert.deepEqual(input.items.map(item => item.label), ['first: same.txt', 'second: same.txt']);
	assert.notEqual(input.items[0]!.modified.resource.toString(), input.items[1]!.modified.resource.toString());
	const filtered = await createThreadMultiDiffEditorInput(chat, 'session', 'thread', undefined, undefined, 'second');
	assert.deepEqual(filtered.items.map(item => item.modified.initialText), ['second']);
	moveWhileReading = true;
	await assert.rejects(() => createThreadMultiDiffEditorInput(chat, 'session', 'thread'), /session changed/);
});

test('Composer file review opens one exact repository and checkpoint through the changes command', async () => {
	const file = { path: 'same.txt', kind: 'modified', binary: false, additions: 1, deletions: 1 };
	const reads: unknown[][] = [];
	const chat = {
		readThreadChanges: async () => ({
			sequence: 1, revision: 'current', statistics: { files: 2, additions: 2, deletions: 2 },
			repositories: ['first', 'second'].map(repositoryId => ({ repositoryId, files: [file] })), warnings: []
		}),
		readThreadChangeFile: async (...args: unknown[]) => {
			reads.push(args);
			return { path: file.path, binary: false, truncated: false, before: 'base', after: args[3] };
		},
	} as unknown as IChatService;
	const session = createSession({ sessionId: 'session', title: 'Session', status: 'active', nextApprovalMode: 'manual', chats: [{ status: 'active', origin: { type: 'root' }, threadId: 'thread' }] });
	using services = createReviewServices('working-set-review');
	services.registerInstance(ISessionsManagementService, { ...testSessionLookup, onDidChange: Event.None, active: { session, threadId: 'thread' }, sessions: [session] } as unknown as ISessionsManagementService);
	services.registerInstance(IChatService, chat);
	const opened: MultiDiffEditorInput[] = [];
	services.registerInstance(IEditorService, { openEditor: async (input: MultiDiffEditorInput) => { opened.push(input); } } as unknown as IEditorService);
	const open = CommandsRegistry.getCommand(OPEN_CHAT_CHANGES_COMMAND_ID)!;
	const target = { repositoryId: 'second', path: file.path };
	await assert.rejects(async () => open(services, 'session', 'thread', 'stale', target), /session changed/);
	assert.deepEqual(reads, []);
	await open(services, 'session', 'thread', 'current', target);
	assert.deepEqual(reads, [['session', 'thread', 'current', 'second', file.path]]);
	assert.deepEqual(opened.map(input => input.items.map(item => [item.label, item.modified.initialText, item.modified.readOnly])), [[['second: same.txt', 'second', true]]]);
});

test('Reply turn changes include every sealed repository of that turn and reject a changed capture', async () => {
	const summary = (changeSetId: string, turnId: string, captureState: TurnChangeSetSummary['captureState']): TurnChangeSetSummary => ({
		changeSetId, sessionId: 'session', threadId: 'thread', turnId, repositoryId: changeSetId, captureState,
		statistics: { files: 1, additions: 1, deletions: 1 }, revision: 1, messageState: 'unconfigured', commitState: 'idle',
		committedPaths: [], dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [],
	});
	const captures = [
		summary('one', 'reply', 'sealed'),
		{ ...summary('two', 'reply', 'sealed'), statistics: { files: 1, additions: 0, deletions: 0 } },
		{ ...summary('empty', 'reply', 'sealed'), statistics: { files: 0, additions: 0, deletions: 0 } },
		summary('open', 'reply', 'open'), summary('discarded', 'reply', 'discarded'), summary('later', 'later', 'sealed'),
	];
	const chat = {
		listTurnChanges: async () => captures,
		readTurnChange: async (_session: string, _thread: string, id: string) => ({
			summary: captures.find(capture => capture.changeSetId === id), files: [{ path: 'same.txt', kind: 'modified', binary: false, additions: 1, deletions: 1 }],
		}),
		readTurnChangeFile: async (_session: string, _thread: string, id: string) => ({ path: 'same.txt', binary: false, truncated: false, before: 'before', after: id }),
	} as unknown as IChatService;
	const source = { session: { sessionId: 'session' }, threadId: 'thread' };
	const target = { sessionId: 'session', threadId: 'thread', turnId: 'reply' };
	const review = await readTurnChangesComparison(chat, target);
	assert.deepEqual(review?.summary, { captures: captures.slice(0, 2), statistics: { files: 2, additions: 1, deletions: 1 } });
	assert.equal(await readTurnChangesComparison(chat, { ...target, turnId: 'missing' }), undefined);
	const input = await createTurnMultiDiffEditorInput(chat, source, { turnId: 'reply' });
	assert.deepEqual(input.items.map(item => [item.label, item.modified.initialText, item.modified.readOnly]), [
		['one: same.txt', 'one', true], ['two: same.txt', 'two', true],
	]);
	assert.equal(input.source?.kind, 'snapshot');
	const readFile = chat.readTurnChangeFile;
	chat.readTurnChangeFile = async (session, thread, id, path) => {
		if (id === 'two') captures[0] = { ...captures[0], captureState: 'discarded', revision: 2 };
		return readFile(session, thread, id, path);
	};
	await assert.rejects(createTurnMultiDiffEditorInput(chat, source, { turnId: 'reply' }), /capture changed/);
});

test('Chat opens the current checkpoint when composer counts arrive before its final revision', async () => {
	let revision = 'sealed';
	let summaryReads = 0;
	let moveWhileReading = false;
	const chat = {
		readThreadChanges: async () => {
			summaryReads++;
			return { sequence: 2, revision, statistics: { files: 1, additions: 7, deletions: 0 }, repositories: [{ repositoryId: 'repo', files: [{ path: 'b-only.txt', kind: 'added', binary: false, additions: 7, deletions: 0 }] }], warnings: [] };
		},
		readThreadChangeFile: async (_session: string, _thread: string, requestedRevision: string) => {
			assert.equal(requestedRevision, 'sealed');
			if (moveWhileReading) revision = 'undone';
			return { path: 'b-only.txt', binary: false, truncated: false, after: 'B only\n'.repeat(7) };
		},
	} as unknown as IChatService;
	const session = createSession({ sessionId: 'session', title: 'Session', status: 'active', nextApprovalMode: 'manual', chats: [{ status: 'active', origin: { type: 'root' }, threadId: 'B' }] });
	using services = createReviewServices('composer-review');
	services.registerInstance(ISessionsManagementService, { ...testSessionLookup, onDidChange: Event.None, active: { session, threadId: 'B' }, sessions: [session] } as unknown as ISessionsManagementService);
	services.registerInstance(IChatService, chat);
	const opened: MultiDiffEditorInput[] = [];
	services.registerInstance(IEditorService, {
		openEditor: async (input: MultiDiffEditorInput) => { opened.push(input); }
	} as unknown as IEditorService);
	const open = CommandsRegistry.getCommand(OPEN_CHAT_CHANGES_COMMAND_ID)!;
	await open(services, 'session', 'B', 'capturing');
	assert.equal(summaryReads, 3);
	assert.equal(opened.length, 1);
	assert.equal(opened[0].items[0].label, 'b-only.txt');
	assert.equal(opened[0].items[0].modified.initialText, 'B only\n'.repeat(7));
	moveWhileReading = true;
	await assert.rejects(async () => open(services, 'session', 'B', 'capturing'), /session changed/);
	assert.equal(opened.length, 1, 'a checkpoint that changes during file loading must not open');
});

test('Conversation review cannot open after an A-B-A selection change', async () => {
	using changed = new Emitter<void>();
	const pending = new DeferredPromise<{ path: string; binary: boolean; truncated: boolean; before: string; after: string; }>();
	const reading = new DeferredPromise<void>();
	const session = createSession({ sessionId: 'session', title: 'Session', status: 'active', nextApprovalMode: 'manual', chats: [{ status: 'active', origin: { type: 'root' }, threadId: 'A' }, { status: 'active', origin: { type: 'root' }, threadId: 'B' }] });
	const sessions = { onDidChange: changed.event, active: { session, threadId: 'A' }, sessions: [session] };
	const chat = {
		readThreadChanges: async () => ({ sequence: 1, revision: 'checkpoint', statistics: { files: 1, additions: 1, deletions: 1 }, repositories: [{ repositoryId: 'repo', files: [{ path: 'file', kind: 'modified', binary: false, additions: 1, deletions: 1 }] }], warnings: [] }),
		readThreadChangeFile: () => { void reading.complete(); return pending.p; },
	} as unknown as IChatService;
	using services = createReviewServices('review-selection');
	services.registerInstance(ISessionsManagementService, sessions as unknown as ISessionsManagementService);
	services.registerInstance(IChatService, chat);
	let opened = false;
	services.registerInstance(IEditorService, { openEditor: async () => { opened = true; } } as unknown as IEditorService);
	const opening = Promise.resolve(CommandsRegistry.getCommand(OPEN_CHAT_CHANGES_COMMAND_ID)!(services, 'session', 'A'));
	await Promise.race([
		reading.p,
		opening.then(() => assert.fail('The review command finished before reading checkpoint files.')),
	]);
	sessions.active = { session, threadId: 'B' }; changed.fire();
	sessions.active = { session, threadId: 'A' }; changed.fire();
	await pending.complete({ path: 'file', binary: false, truncated: false, before: 'before', after: 'after' });
	await opening;
	assert.equal(opened, false);
});

test('conversation navigation focuses the opened result without focusing a later selection', async () => {
	using services = new InstantiationService();
	services.registerInstance(ISessionProviderScopeService, {} as ISessionProviderScopeService);
	services.registerInstance(IChatService, {} as IChatService);
	let active = { session: { sessionId: 'source' }, threadId: 'source-thread' };
	let complete = Promise.resolve();
	let selectResult = true;
	let focused = 0;
	services.registerInstance(ISessionsManagementService, {
		get active() { return active; },
		activeUntitledSession: undefined,
		openThread: async (sessionId: string, threadId: string) => { await complete; if (selectResult) active = { session: { sessionId }, threadId }; },
	} as unknown as ISessionsManagementService);
	services.registerInstance(IViewsService, { focusView: async () => { focused++; return true; } } as unknown as IViewsService);
	registerTestEditorWindowNavigation(services);
	const navigation = services.get(IChatSessionNavigationService);
	await navigation.openConversation('result', 'result-thread');
	assert.equal(focused, 1);
	const pending = new DeferredPromise<void>();
	complete = pending.p;
	selectResult = false;
	const opening = navigation.openConversation('old-result', 'old-thread');
	active = { session: { sessionId: 'later' }, threadId: 'later-thread' };
	await pending.complete();
	await opening;
	assert.equal(focused, 1);
});


test('A reusable-workflow new Chat reveals the Code conversation through its navigation owner', async () => {
	using services = new InstantiationService();
	const providers: (string | undefined)[] = [];
	const selected: unknown[] = [];
	const focused: string[] = [];
	services.registerInstance(ISessionsManagementService, {
		createNewSession: (_title: unknown, _workspace: unknown, providerId?: string) => {
			providers.push(providerId);
			return { sessionId: `draft-${providers.length}` };
		},
		setUntitledSessionAgent: (id: string, agent: unknown) => { selected.push([id, agent]); },
	} as unknown as ISessionsManagementService);
	services.registerInstance(IViewsService, { focusView: async (id: string) => { focused.push(id); return true; } } as unknown as IViewsService);
	services.registerInstance(ISessionProviderScopeService, {} as ISessionProviderScopeService);
	services.registerInstance(IChatService, {} as IChatService);
	registerTestEditorWindowNavigation(services);
	const navigation = services.get(IChatSessionNavigationService);
	await navigation.createNewConversation();
	assert.deepEqual(focused, []);
	await navigation.createNewConversation({ focus: true });
	assert.deepEqual(focused, ['ash.chat.view']);
	const agent = { name: 'reviewer', description: 'Review changes.', sourceId: 'directory:project' };
	await navigation.createNewConversation({ focus: true, providerId: LOCAL_AGENT_HOST_PROVIDER_ID, agent });
	assert.deepEqual(providers, [undefined, undefined, LOCAL_AGENT_HOST_PROVIDER_ID]);
	assert.deepEqual(selected, [['draft-3', agent]]);
});
