import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { EditSources } from '../../../../../editor/common/textModelEditSource.js';
import { IAgentThreadService } from '../../../../../platform/agentHost/common/agentService.js';
import type { TurnChangeSetSummary } from '../../../../../platform/agentHost/common/agentTurnChanges.js';
import { SessionArtifactType } from '../../../../../platform/agentHost/common/sessionArtifacts.js';
import { AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY } from '../../../../../platform/chat/common/agentsWindowInvitation.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileSearchService } from '../../../../../platform/search/common/fileSearch.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService, TelemetryLevel } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService, sessionWorkspaceFolderId } from '../../../../../platform/workspace/common/workspace.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { EditorChatUsage } from '../../../../../workbench/contrib/chat/common/editorChatUsage.js';
import { AgentsWindowUsage } from '../../../../../workbench/contrib/chat/common/agentsWindowUsage.js';
import { ISCMService } from '../../../../../workbench/contrib/scm/common/scm.js';
import { getChatRequestOrigin, sendNewSessionRequest } from '../../../../../workbench/contrib/sessions/browser/chat/sessionRequests.js';
import { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { ISessionGitActionsService } from '../../../../../workbench/contrib/sessions/browser/sessionGitActionsService.js';
import { SessionsManagementService } from '../../../../../workbench/contrib/sessions/browser/sessionsManagementService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsPartService } from '../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { SessionsProvider } from '../../../../../workbench/contrib/sessions/common/providerSessionCatalog.js';
import { chatTurnChanges, copyChat, copySession, createSession, SessionModel } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { hashSessionIdForTelemetry } from '../../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { parseWorkspaceTasks } from '../../../../../workbench/contrib/tasks/common/taskConfiguration.js';
import type { IWorkspaceTask } from '../../../../../workbench/contrib/tasks/common/tasks.js';
import { ITaskService } from '../../../../../workbench/contrib/tasks/common/taskService.js';
import { IChatService, type IChatRequestSubmittedEvent, type IChatThreadActionEvent } from '../../../../../workbench/services/chat/common/chatService.js';
import { ISessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { sessionIdentity, type ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { ISessionsTasksService } from '../../../chat/browser/sessionsTasksService.js';
import { ISessionsExtensionBackend, SessionsExtensionBackend } from '../../../../services/sessions/browser/sessionsExtensionBackend.js';
import { ISessionsWindowUsageService, SessionsWindowUsageService } from '../../../../services/sessions/browser/sessionsWindowUsageService.js';
import { testSessionsGitHubService } from '../../../../test/browser/testSessionsGitHubService.js';
import { CodeReviewService, ICodeReviewService } from '../../../codeReview/browser/codeReviewService.js';
import { getSessionChangesSummary, MAX_TYPED_FILES_PER_SESSION, SESSIONS_KEY, SessionsLifecycleTracker } from '../../browser/sessionsLifecycleTracker.js';
import { MAX_WORKSPACE_FILE_COUNT, SessionsTelemetryContribution } from '../../browser/sessionsTelemetry.contribution.js';
import '../../browser/sessions.contribution.js';

ensureNoDisposablesAreLeakedInTestSuite();

function session(id: string, root = '/private/project'): ISession {
	return createSession({
		sessionId: id, status: 'active', title: 'Private title', nextApprovalMode: 'manual',
		workspace: { authorityId: 'local', root },
		chats: [{ threadId: id, origin: { type: 'root' }, status: 'active' }],
	});
}

class StorageFixture extends Disposable {
	readonly storage: BrowserStorageService;
	constructor() {
		super();
		const dom = new JSDOM('', { url: 'https://ash.test' });
		this._register(toDisposable(() => dom.window.close()));
		this.storage = this._register(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'code', flushInterval: 0 }));
	}
}

test('a lifetime spans restarts, preserves owner privacy and closes only once', async () => {
	using fixture = new StorageFixture();
	const { storage } = fixture;
	const providerId = 'ssh-agent-host:private-host';
	const id = sessionIdentity(providerId, 'opaque', LOCAL_AGENT_HOST_PROVIDER_ID);
	const value = copySession(session(id), { providerId, backendSessionId: 'opaque' });
	storage.store(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, 7, StorageScope.APPLICATION, StorageTarget.MACHINE);
	{
		using first = new SessionsLifecycleTracker(storage, 1, { getFirstRequestTaskInfo: async () => ({ configuredTasksCount: 4, hasWorktreeCreatedTask: true }) });
		first.updateSessionState(value);
		first.addTypedCharacters(id, URI.file('/private/project/untracked'), 9);
		assert.equal(first.isTracked(id), false);
		first.bumpCounter(value, 'sessionRenamed');
		first.recordNewChatRequestSent(value);
		await setImmediate();
		first.addTypedCharacters(id, URI.file('/private/project/file.ts'), 4);
		assert.deepEqual(first.incrementAndGetUserRequestCounters(value), { userSessionsTotal: 8, userSessionsForProvider: 1, userSessionsInWorkspace: 1 });
		assert.equal(storage.getNumber(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, StorageScope.APPLICATION), 7);
		for (const scope of [StorageScope.PROFILE, StorageScope.APPLICATION]) {
			for (const key of storage.keys(scope, StorageTarget.MACHINE)) assert.doesNotMatch(key + storage.get(key, scope), /private|file\.ts/i);
		}
	}
	// Main acknowledges the creation without a second renderer write.
	storage.store(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, 8, StorageScope.APPLICATION, StorageTarget.MACHINE);
	using next = new SessionsLifecycleTracker(storage, 3, { getFirstRequestTaskInfo: async () => ({ configuredTasksCount: 8, hasWorktreeCreatedTask: false }) });
	assert.deepEqual(next.getTrackedIds(providerId), ['opaque']);
	assert.deepEqual(next.getTrackedIds('ssh-agent-host:another'), []);
	next.recordRequestSent(value);
	next.recordNewChatRequestSent(value);
	next.incrementAndGetUserRequestCounters(session('another'));
	assert.deepEqual(next.getUserRequestCounters(value), { userSessionsTotal: 9, userSessionsForProvider: 1, userSessionsInWorkspace: 2 });
	const result = next.finalize(id, 'archived', value)!;
	assert.equal(result.agentSessionId, hashSessionIdForTelemetry(id));
	assert.equal(result.providerId, 'remote-agent-host');
	assert.equal(result.appLaunchesSinceFirstObserved, 2);
	assert.equal(result.requestsSent, 3);
	assert.equal(result.chatCount, 2);
	assert.equal(result.configuredTasksCount, 4);
	assert.equal(result.hasWorktreeCreatedTask, true);
	assert.equal(result.sessionRenamed, 1);
	assert.equal(result.userSessionsTotal, 9);
	assert.equal(result.typedCharacters, 4);
	assert.equal(result.typedFileCount, 1);
	assert.doesNotMatch(JSON.stringify(result), /private|opaque|file\.ts|typedFileHashes/i);
	assert.equal(next.finalize(id, 'archivedRemotely'), undefined);
	assert.deepEqual(storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE), []);
});

test('web owns creation history, follow-ups and new chats leave the creation date unchanged', () => {
	using fixture = new StorageFixture();
	const usage = new AgentsWindowUsage(fixture.storage, true);
	using tracker = new SessionsLifecycleTracker(fixture.storage, 1, {}, usage);
	const owner = session('web');
	assert.equal(usage.lastSessionCreated, undefined);
	tracker.incrementAndGetUserRequestCounters(owner);
	const created = usage.lastSessionCreated;
	assert.ok(created);
	tracker.recordNewChatRequestSent(owner);
	tracker.recordRequestSent(owner);
	assert.equal(tracker.getUserRequestCounters(owner).userSessionsTotal, 1);
	const restored = new AgentsWindowUsage(fixture.storage, true);
	assert.equal(restored.createdSessionCount, 1);
	assert.equal(restored.lastSessionCreated, created);
});

test('malformed storage cannot inject telemetry fields or erase valid lifetimes', () => {
	using fixture = new StorageFixture();
	const { storage } = fixture;
	const value = session('example');
	const key = SESSIONS_KEY + hashSessionIdForTelemetry(value.sessionId);
	{
		using tracker = new SessionsLifecycleTracker(storage, 1);
		tracker.bumpCounter(value, 'sessionRenamed');
	}
	const state = JSON.parse(storage.get(key, StorageScope.PROFILE)!);
	state.counts.title = 'private';
	state.counts.syncChanges = 'private';
	state.pullRequestStatus = 'private';
	state.hasWorktreeCreatedTask = 'private';
	state.typedFileHashes = [1, 2, 'private'];
	storage.store(key, JSON.stringify(state), StorageScope.PROFILE, StorageTarget.MACHINE);
	storage.store(SESSIONS_KEY + 'broken', '{', StorageScope.PROFILE, StorageTarget.MACHINE);
	using tracker = new SessionsLifecycleTracker(storage, 1);
	const result = tracker.finalize(value.sessionId, 'deletedRemotely')!;
	assert.equal(result.timeSinceFirstRequestMs, -1);
	assert.equal(result.sessionRenamed, 1);
	assert.equal(result.typedFileCount, 0);
	assert.equal(result.syncChanges, 0);
	assert.equal(result.hasWorktreeCreatedTask, undefined);
	assert.doesNotMatch(JSON.stringify(result), /private/);
	assert.deepEqual(storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE), []);
});

test('typing counts distinct files up to the cap and keeps counting characters', () => {
	using fixture = new StorageFixture();
	using tracker = new SessionsLifecycleTracker(fixture.storage, 1);
	const value = session('example');
	tracker.recordRequestSent(value);
	for (const name of ['Aa', 'BB', 'Aa']) tracker.addTypedCharacters(value.sessionId, URI.file('/private/project/' + name), 1);
	for (let i = 0; i < MAX_TYPED_FILES_PER_SESSION - 2; i++) tracker.addTypedCharacters(value.sessionId, URI.file('/private/project/' + i), 1);
	tracker.addTypedCharacters(value.sessionId, URI.file('/private/project/extra'), 0);
	const key = SESSIONS_KEY + hashSessionIdForTelemetry(value.sessionId);
	assert.equal(JSON.parse(fixture.storage.get(key, StorageScope.PROFILE)!).typedFileHashes.length, MAX_TYPED_FILES_PER_SESSION);
	tracker.addTypedCharacters(value.sessionId, URI.file('/private/project/extra'), 4);
	const summary = tracker.finalize(value.sessionId, 'deleted')!;
	assert.equal(summary.typedFileCount, MAX_TYPED_FILES_PER_SESSION);
	assert.equal(summary.typedCharacters, MAX_TYPED_FILES_PER_SESSION + 5);
});

test('change statistics survive restart without loading file details or counting discarded captures', () => {
	using fixture = new StorageFixture();
	const value = session('one');
	const change: TurnChangeSetSummary = {
		changeSetId: 'kept', sessionId: 'one', threadId: 'one', turnId: 'turn', repositoryId: 'repo',
		statistics: { files: 2, additions: 5, deletions: 4 }, captureState: 'sealed', messageState: 'unconfigured',
		commitState: 'idle', committedPaths: [], dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [], revision: 1,
	};
	chatTurnChanges(value.mainChat.get())!.accept([change, { ...change, changeSetId: 'ignored', captureState: 'discarded' }]);
	{
		using tracker = new SessionsLifecycleTracker(fixture.storage, 1);
		tracker.recordNewChatRequestSent(value);
	}
	using restored = new SessionsLifecycleTracker(fixture.storage, 2);
	const summary = restored.finalize('one', 'archivedRemotely', session('one'))!;
	assert.deepEqual([summary.filesChanged, summary.linesAdded, summary.linesDeleted], [2, 5, 4]);

	const changes = chatTurnChanges(value.mainChat.get())!;
	changes.acceptThreadSummary({ sequence: 3, statistics: { files: 1, additions: 2, deletions: 0 } });
	changes.acceptThreadSummary({ sequence: 2, statistics: change.statistics });
	assert.deepEqual(getSessionChangesSummary(value), { filesChanged: 1, linesAdded: 2, linesDeleted: 0 });
	changes.acceptThreadSummary({ sequence: 4, statistics: { files: 0, additions: 0, deletions: 0 } });
	assert.deepEqual(getSessionChangesSummary(value), { filesChanged: 0, linesAdded: 0, linesDeleted: 0 });
});

test('latest workspace, pull request states, artifacts and references are measured separately', () => {
	using fixture = new StorageFixture();
	const uri = URI.parse('https://github.com/example/repo/pull/1');
	let state: 'draft' | 'merged' = 'draft';
	using tracker = new SessionsLifecycleTracker(fixture.storage, 1, {
		isGitFolder: folder => folder.path.endsWith('project'),
		getPullRequests: () => [{ uri, state }],
	});
	const value = copySession(session('one'), {
		artifacts: constObservable([
			{ id: 'pr', type: SessionArtifactType.PullRequest, label: 'private', link: uri.toString() + '/', isArtifact: true },
			{ id: 'issue', type: SessionArtifactType.Issue, label: 'private', isArtifact: true },
			{ id: 'file', type: SessionArtifactType.File, label: 'private', isArtifact: true },
			{ id: 'ref', type: SessionArtifactType.Issue, label: 'private', isArtifact: false },
		]),
	});
	tracker.recordNewChatRequestSent(value);
	state = 'merged';
	const summary = tracker.finalize('one', 'archived', copySession(value, { fileFolders: [{ authorityId: 'local', root: '/another' }] }))!;
	assert.deepEqual([summary.folderCount, summary.gitFolderCount, summary.nonGitFolderCount], [2, 1, 1]);
	assert.equal(summary.workspaceKind, 'folders');
	assert.equal(summary.pullRequestStatus, 'merged');
	assert.equal(summary.pullRequestArtifactMergedCount, 1);
	assert.equal(summary.pullRequestArtifactDraftCount, 0);
	assert.deepEqual([summary.artifactCount, summary.issueArtifactCount, summary.otherArtifactCount, summary.referenceCount], [3, 1, 1, 1]);
});

class Provider extends SessionsProvider {
	readonly id = LOCAL_AGENT_HOST_PROVIDER_ID;
	readonly label = 'Local';
	readonly order = 0;
	readonly onDidChangeCatalog = Event.None;
	readonly onDidChangeSession = Event.None;
	readonly deleted = this._register(new Emitter<string>());
	readonly onDidDeleteSession = this.deleted.event;
	page: ISession[] = [];
	records: ISession[] = [];
	failLookup = false;
	currentWorkspace() { return { type: 'current' as const }; }
	async create() { return { session: session('new'), threadId: 'new' }; }
	async forkChat(id: string) {
		const owner = session(id);
		const fork = createSession({
			sessionId: id, title: 'Fork', status: 'active', nextApprovalMode: 'manual',
			chats: [{ threadId: 'child', origin: { type: 'root' }, status: 'active' }],
		});
		return { session: copySession(owner, { chats: [...owner.chats.get(), ...fork.chats.get()] }), threadId: 'child' };
	}
	async listPage() { return { sessions: this.page }; }
	async listByIds(ids: string[]) {
		if (this.failLookup) throw new Error('Disconnected');
		return this.records.filter(value => ids.includes(value.sessionId));
	}
	async readCatalog(id: string) { return (await this.listByIds([id]))[0]; }
	async subscribe(value: ISession) { return copySession(value, { agentTree: [] }); }
	async unsubscribe() { }
	async archiveSession(value: ISession) { return copySession(value, { status: 'archived' }); }
	async unarchiveSession(value: ISession) { return copySession(value, { status: 'active' }); }
	async deleteSession(value: ISession) { this.deleted.fire(value.sessionId); }
}

class WindowFixture extends StorageFixture {
	readonly provider = this._register(new Provider());
	readonly providers = this._register(new SessionsProvidersService());
	readonly services = this._register(new InstantiationService());
	readonly submitted = this._register(new Emitter<IChatRequestSubmittedEvent>());
	readonly actions = this._register(new Emitter<IChatThreadActionEvent>());
	readonly events: { name: string; data: Readonly<Record<string, unknown>>; }[] = [];
	readonly sticky = this._register(new Emitter<{ session: ISession; sticky: boolean; }>());
	readonly maximized = this._register(new Emitter<{ session: ISession; maximized: boolean; }>());
	readonly scans: string[] = [];
	readonly taskStarted = this._register(new Emitter<{ task: { dirId: string; }; }>());
	readonly backgroundStarted = this._register(new Emitter<ISession>());
	readTasks: ITaskService['getConfiguredTasks'] = async () => [];
	readonly backend = this._register(new SessionsExtensionBackend({
		_serviceBrand: undefined,
		request: async (_method, _params, signal) => {
			signal.throwIfAborted();
			if (this.failGit) throw new Error('Git failed');
			return null;
		},
	}));
	failGit = false;
	workspaceId = 'first';
	readonly visible: ISession[] = [];
	readonly sessions: SessionsManagementService;
	countFiles: (path: string) => Promise<number> = async () => 42;
	focused: ISession | undefined;
	readonly modelAdded = this._register(new Emitter<TextModel>());
	readonly modelRemoved = this._register(new Emitter<TextModel>());
	readonly model = new TextModel('', { resource: URI.file('/private/project/readme') });
	get requests() { return this.events.filter(e => e.name === 'agents/requestSent').map(e => e.data); }
	get summaries() { return this.events.filter(e => e.name === 'agents/sessionSummary').map(e => e.data); }

	constructor() {
		super();
		this._register(toDisposable(() => this.model.dispose()));
		this._register(this.providers.registerProvider(this.provider as unknown as ISessionsProvider));
		this.sessions = this._register(new SessionsManagementService(this.provider.id, this.providers));
		const services = this.services;
		services.registerInstance(ISessionsManagementService, this.sessions);
		services.registerInstance(ISessionsProvidersService, this.providers);
		services.registerInstance(ITelemetryService, {
			telemetryLevel: TelemetryLevel.USAGE, publicLog2: (name: string, data: Readonly<Record<string, unknown>>) => this.events.push({ name, data }),
		} as unknown as ITelemetryService);
		services.registerInstance(IStorageService, this.storage);
		services.registerInstance(ISessionsWindowUsageService, new SessionsWindowUsageService(this.storage));
		services.registerInstance(IChatService, {
			onDidSubmitRequest: this.submitted.event, onDidRunThreadAction: this.actions.event,
			readThread: async () => ({ thread: { status: 'active', sequence: 1, turns: [] } }),
		} as unknown as IChatService);
		services.registerInstance(IAgentThreadService, { fork: async () => ({ threadId: 'child' }) } as unknown as IAgentThreadService);
		services.registerSingleton(ICodeReviewService, () => services.createInstance(CodeReviewService));
		services.registerInstance(IModelService, { getModels: () => [this.model], onModelAdded: this.modelAdded.event, onModelRemoved: this.modelRemoved.event } as unknown as IModelService);
		services.registerInstance(ISessionHostService, { getFocusedHost: () => ({ session: constObservable(this.focused), chat: constObservable(this.focused?.mainChat.get()) }) } as unknown as ISessionHostService);
		services.registerInstance(ISessionsService, {
			codeHost: { selection: { get: () => this.focused && { kind: 'session', active: { session: this.focused, threadId: this.focused.sessionId } } } },
			panes: { get: () => this.visible.map(session => ({ session: constObservable(session) })) },
			onDidToggleSessionStickiness: this.sticky.event,
		} as unknown as ISessionsService);
		services.registerInstance(ISessionsPartService, { onDidToggleMaximizeSession: this.maximized.event } as ISessionsPartService);
		services.registerInstance(IConfigurationService, { getValue: () => 'dist, **/cache/**' } as unknown as IConfigurationService);
		services.registerInstance(IFileSearchService, {
			_serviceBrand: undefined,
			glob: async (directory, query) => {
				assert.equal(directory.target.type, 'session');
				assert.deepEqual(query, { maxResults: 1, includePatterns: [], excludePatterns: ['dist', '**/cache/**'] });
				this.scans.push(directory.resource.path);
				return { totalMatches: await this.countFiles(directory.resource.path), matches: [] };
			},
			fuzzy: async () => { throw new Error('Unexpected fuzzy search'); },
		});
		services.registerInstance(IGitHubService, testSessionsGitHubService);
		services.registerInstance(ISessionGitActionsService, { onDidInvokeSyncChanges: Event.None } as ISessionGitActionsService);
		services.registerInstance(ISessionsExtensionBackend, this.backend);
		const repositories = ['project', 'unrelated'].map(id => ({ provider: { id, providerId: 'git', rootUri: URI.file('/private/' + id) } }));
		services.registerInstance(ISCMService, { repositories, getRepository: (id: string) => repositories.find(repo => repo.provider.id === id) } as unknown as ISCMService);
		services.registerInstance(ISessionsTasksService, { _serviceBrand: undefined, onDidRunBackgroundTask: this.backgroundStarted.event, createTaskContext: () => assert.fail() });
		services.registerInstance(ITaskService, { onDidStartTask: this.taskStarted.event, getConfiguredTasks: (uri: URI, includeUser: boolean) => this.readTasks(uri, includeUser) } as unknown as ITaskService);
		services.registerInstance(IWorkspaceContextService, {
			getWorkspace: () => ({
				id: this.workspaceId, folders: [{ id: sessionWorkspaceFolderId(this.workspaceId, '/private/project'), uri: URI.file('/private/project') }],
			})
		} as unknown as IWorkspaceContextService);
	}
	async start() {
		const host = this._register(WorkbenchContributionsRegistry.createHost(this.services, error => { throw error; }, [SessionsTelemetryContribution.ID]));
		await host.advance(WorkbenchPhase.AfterRestored);
		return host;
	}
}

test('disabled usage reporting does not resolve any tracking services', async () => {
	for (const telemetryLevel of [TelemetryLevel.NONE, TelemetryLevel.ERROR, TelemetryLevel.CRASH]) {
		using services = new InstantiationService();
		services.registerInstance(ITelemetryService, { telemetryLevel } as ITelemetryService);
		using host = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, [SessionsTelemetryContribution.ID]);
		await host.advance(WorkbenchPhase.AfterRestored);
		return host;
	}
});

test('first request reads configured tasks from its own folders once and keeps the result across navigation', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [copySession(session('owner'), { fileFolders: [{ authorityId: 'local', root: '/second' }] }), session('first')];
	await fixture.sessions.initialize();
	await fixture.start();
	fixture.focused = fixture.sessions.getSession('first');
	const paths: string[] = [];
	fixture.readTasks = async (uri, includeUser) => {
		assert.equal(includeUser, paths.length === 0);
		paths.push(uri.path);
		return parseWorkspaceTasks(JSON.stringify({
			version: '2.0.0', tasks: [
				{ label: 'private', command: 'private', runOptions: { runOn: uri.path === '/second' ? 'worktreeCreated' : 'folderOpen' } },
			]
		}));
	};
	const event = { sessionId: 'owner', threadId: 'owner', isNewSession: false, isNewChat: true, requestSequence: 1 };
	fixture.submitted.fire(event);
	fixture.submitted.fire({ ...event, isNewChat: false });
	await setImmediate();
	await fixture.sessions.archiveSession('owner');
	assert.deepEqual(paths, ['/private/project', '/second']);
	assert.deepEqual([fixture.summaries[0]?.configuredTasksCount, fixture.summaries[0]?.hasWorktreeCreatedTask], [2, true]);
	assert.doesNotMatch(JSON.stringify(fixture.events), /private/);
});

test('folder-open tasks count as declarations without marking worktree setup', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [session('first')];
	await fixture.sessions.initialize();
	await fixture.start();
	fixture.readTasks = async () => parseWorkspaceTasks(JSON.stringify({
		version: '2.0.0', tasks: [
			{ label: 'Open', command: 'private', runOptions: { runOn: 'folderOpen' } },
		]
	}));
	fixture.submitted.fire({ sessionId: 'first', threadId: 'first', isNewSession: false, isNewChat: true, requestSequence: 1 });
	await setImmediate();
	await fixture.sessions.archiveSession('first');
	assert.deepEqual([fixture.summaries[0]?.configuredTasksCount, fixture.summaries[0]?.hasWorktreeCreatedTask], [1, false]);
});

test('a late task read cannot populate a restored lifetime and a failed read does not mean no tasks', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [session('first')];
	await fixture.sessions.initialize();
	await fixture.start();
	const pending = new DeferredPromise<readonly IWorkspaceTask[]>();
	fixture.readTasks = () => pending.p;
	const event = { sessionId: 'first', threadId: 'first', isNewSession: false, isNewChat: false, requestSequence: 1 };
	fixture.submitted.fire(event);
	await fixture.sessions.archiveSession('first');
	await fixture.sessions.unarchiveSession('first', 'restore');
	fixture.readTasks = async () => { throw new Error('Unavailable'); };
	fixture.submitted.fire(event);
	await pending.complete([]);
	await setImmediate();
	await fixture.sessions.archiveSession('first');
	assert.equal(fixture.summaries.length, 2);
	for (const summary of fixture.summaries) assert.deepEqual([summary.configuredTasksCount, summary.hasWorktreeCreatedTask], [undefined, undefined]);
});

test('Git extension dispatch uses the projected session and excludes unrelated commands and repositories', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [session('first'), session('second')];
	await fixture.sessions.initialize();
	await fixture.start();
	fixture.focused = fixture.sessions.getSession('first');
	const dirId = sessionWorkspaceFolderId('first', '/private/project');
	const signal = new AbortController().signal;
	const checkout = { kind: 'fetchAndCheckout', reference: 'refs/pull/12/head', name: 'private' };
	await fixture.backend.request('git/init', { dirId, initialBranch: 'private' }, signal);
	await fixture.backend.request('git/init', { dirId: 'elsewhere', initialBranch: 'private' }, signal);
	await fixture.backend.request('git/init', { dirId }, signal);
	await fixture.backend.request('git/command', { repositoryId: 'project', command: checkout }, signal);
	await fixture.backend.request('git/command', { repositoryId: 'unrelated', command: checkout }, signal);
	await fixture.backend.request('git/command', { repositoryId: 'project', command: { ...checkout, reference: 'refs/heads/main' } }, signal);
	await fixture.backend.request('git/command', { repositoryId: 'project', command: { kind: 'merge' } }, signal);
	await assert.rejects(fixture.backend.request('git/commit', { repositoryId: 'project', message: 'private' }, AbortSignal.abort()));
	fixture.failGit = true;
	await assert.rejects(fixture.backend.request('git/commit', { repositoryId: 'project', message: 'private' }, signal), /Git failed/);
	fixture.failGit = false;
	fixture.taskStarted.fire({ task: { dirId } });
	fixture.focused = fixture.sessions.getSession('second');
	await fixture.backend.request('git/init', { dirId, initialBranch: 'private' }, signal);
	fixture.taskStarted.fire({ task: { dirId } });
	fixture.backgroundStarted.fire(fixture.sessions.getSession('first')!);
	await fixture.sessions.archiveSession('first');
	await fixture.sessions.archiveSession('second');
	await setImmediate();
	assert.equal(fixture.summaries.length, 1);
	const summary = fixture.summaries[0]!;
	assert.deepEqual([summary.initializeRepository, summary.checkoutPullRequest, summary.commit, summary.taskRun], [1, 1, 1, 2]);
	for (const action of ['initializeRepository', 'checkoutPullRequest', 'commit']) {
		assert.equal(fixture.events.filter(row => row.name === 'agents/' + action).length, 1);
	}
	assert.doesNotMatch(JSON.stringify(fixture.events), /private|unrelated|refs\/pull/);
});

test('a private chat directory is excluded from task discovery and projected Git operations', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [createSession({
		sessionId: 'first', status: 'active', title: 'Private', nextApprovalMode: 'manual',
		chats: [{ threadId: 'first', origin: { type: 'root' }, status: 'active', privateWorkspace: { authorityId: 'local', root: '/private/project' } }],
	})];
	await fixture.sessions.initialize();
	await fixture.start();
	fixture.focused = fixture.sessions.getSession('first');
	let reads = 0;
	fixture.readTasks = async () => { reads++; return []; };
	fixture.submitted.fire({ sessionId: 'first', threadId: 'first', isNewSession: false, isNewChat: true, requestSequence: 1 });
	await fixture.backend.request('git/commit', { repositoryId: 'project', message: 'private' }, new AbortController().signal);
	fixture.taskStarted.fire({ task: { dirId: sessionWorkspaceFolderId('first', '/private/project') } });
	await setImmediate();
	await fixture.sessions.archiveSession('first');
	assert.equal(reads, 0);
	const summary = fixture.summaries[0]!;
	assert.deepEqual([summary.commit, summary.taskRun, summary.configuredTasksCount, summary.hasWorktreeCreatedTask], [0, 0, undefined, undefined]);
});

test('a pull request worktree checkout is attributed to the newly published session before its first message', async () => {
	using fixture = new WindowFixture();
	await fixture.sessions.initialize();
	await fixture.start();
	const { session: owner } = await fixture.sessions.startNewSession('Review', {
		source: 'pullRequest', providerId: fixture.provider.id, workspace: { type: 'local', root: '/private/project' },
		creation: { token: CancellationToken.None, worktreeStart: { remote: 'origin', reference: 'refs/pull/12/head', commit: 'private', remoteIdentity: 'private' } },
	});
	await fixture.sessions.archiveSession(owner.sessionId);
	await setImmediate();
	const summary = fixture.summaries[0]!;
	assert.deepEqual([summary.checkoutPullRequest, summary.requestsSent, summary.isolationKind], [1, 0, 'worktree']);
	assert.equal(fixture.events.filter(e => e.name === 'agents/checkoutPullRequest').length, 1);
});

test('prepared requests count both the root and a parallel chat, but only one new session', async () => {
	using fixture = new WindowFixture();
	await fixture.sessions.initialize();
	await fixture.start();
	for (const forkSource of [undefined, { sessionId: 'new', threadId: 'new' }]) {
		const draft = fixture.sessions.createNewSession(undefined, undefined, fixture.provider.id, true, forkSource);
		const active = await fixture.sessions.materializeUntitledSession(draft.sessionId, undefined, { deferCatalog: true });
		fixture.provider.sendRequest = async (sessionId, _resource, request) => {
			if (!forkSource) assert.equal(fixture.sessions.getSession(sessionId), undefined);
			fixture.submitted.fire({
				sessionId, threadId: active.threadId, requestSequence: request.expectedSequence,
				isNewSession: !!request.isNewSession, isNewChat: !!request.isNewChat,
			});
		};
		await sendNewSessionRequest(fixture.sessions, draft.sessionId, active, {
			...getChatRequestOrigin(active, { turns: [] }), expectedSequence: 0, text: 'private',
		}, { accepted() { }, clearPending() { } });
	}
	await setImmediate();
	assert.deepEqual(fixture.events.map(e => [e.name, e.data.userSessionsTotal]), [['agents/requestSent', 1], ['agents/requestSent', 1]]);
	await fixture.sessions.archiveSession('new');
	const summary = fixture.summaries[0]!;
	assert.deepEqual([summary.requestsSent, summary.chatCount, summary.userSessionsTotal], [2, 2, 1]);
});

test('registered contribution attributes manual edits before archive and prioritizes local confirmations', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [session('first'), session('second', '/elsewhere')];
	await fixture.sessions.initialize();
	await fixture.start();
	const first = fixture.focused = fixture.sessions.getSession('first')!;
	const request = { sessionId: 'first', threadId: 'first', requestSequence: 1 };
	fixture.submitted.fire({ ...request, isNewSession: true, isNewChat: true });
	fixture.submitted.fire({ ...request, isNewSession: false, isNewChat: false });
	fixture.submitted.fire({ ...request, threadId: 'child', isNewSession: false, isNewChat: true });
	fixture.actions.fire({ ...request, action: 'renamed' });
	fixture.actions.fire({ ...request, action: 'commitInvoked' });
	fixture.sticky.fire({ session: first, sticky: true });
	fixture.maximized.fire({ session: first, maximized: false });
	const insert = (kind: 'type' | 'paste', text: string) => fixture.model.applyEdits([{ range: new Range(1, 1, 1, 1), text }], EditSources.cursor({ kind }));
	insert('type', 'abc');
	insert('paste', 'private text');
	fixture.focused = fixture.sessions.getSession('second');
	insert('type', 'outside');
	await fixture.sessions.archiveSession(first.sessionId);
	assert.equal(fixture.summaries.length, 1);
	const summary = fixture.summaries[0]!;
	assert.equal(summary.doneReason, 'archived');
	assert.deepEqual([summary.requestsSent, summary.chatCount, summary.userSessionsTotal], [3, 2, 1]);
	assert.deepEqual([summary.chatRenamed, summary.commit], [1, 1]);
	assert.deepEqual([summary.typedCharacters, summary.typedFileCount], [3, 1]);
	await fixture.sessions.unarchiveSession('first', 'restore');
	await fixture.sessions.deleteSession('first');
	fixture.provider.deleted.fire('first');
	assert.deepEqual(fixture.summaries.map(row => row.doneReason), ['archived', 'deleted']);
	assert.equal(fixture.summaries[1]!.sessionRestored, 1);
	await setImmediate();
	assert.deepEqual([summary.stickinessToggled, summary.maximizeToggled], [1, 1]);
	assert.equal(fixture.events.find(e => e.name === 'agents/sessionStickinessToggled')!.data.sticky, true);
	assert.equal(fixture.events.find(e => e.name === 'agents/sessionMaximizeToggled')!.data.maximized, false);
	for (const action of ['sessionArchived', 'sessionUnarchived', 'sessionRestored', 'sessionDeleted', 'chatRenamed', 'commit']) {
		assert.equal(fixture.events.filter(e => e.name === 'agents/' + action).length, 1, action);
	}
	assert.equal(fixture.events.find(e => e.name === 'agents/commit')!.data.scope, 'oneRepository');
	assert.deepEqual(fixture.scans, ['/private/project']);
	assert.doesNotMatch(JSON.stringify(fixture.events), /private|"first"|"child"|outside|readme/);
});

test('only added comments and confirmed review batches count toward the source session', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [(await fixture.provider.forkChat('review')).session];
	await fixture.sessions.initialize();
	await fixture.start();
	const reviews = fixture.services.get(ICodeReviewService);
	const target = { sessionId: 'review', threadId: 'review' };
	const file = { key: 'private', path: 'private.ts', repositoryId: 'repo', before: '', after: 'content' };
	reviews.save(target, file, { side: 'modified', line: 1 }, 'private comment');
	reviews.save(target, file, { side: 'modified', line: 1 }, 'private edit');
	reviews.save(target, file, { side: 'modified', line: 2 }, 'private second');
	fixture.provider.sendRequest = async () => { throw new Error('Not accepted'); };
	await assert.rejects(reviews.send(target, () => true), /Not accepted/);
	await setImmediate();
	assert.deepEqual(fixture.events.map(row => [row.name, row.data.hasExistingFeedbackForFile]), [
		['agents/feedbackAdded', false], ['agents/feedbackAdded', true],
	]);
	fixture.provider.sendRequest = async (_id, _resource, options) => {
		assert.equal(options.isNewSession, false);
		assert.equal(options.isNewChat, true);
	};
	await reviews.send(target, () => true);
	await reviews.send(target, () => true);
	await fixture.sessions.archiveSession('review');
	await setImmediate();
	const submitted = fixture.events.filter(row => row.name === 'agents/feedbackSubmitted');
	assert.equal(submitted.length, 1);
	assert.equal(submitted[0]?.data.userCount, 2);
	assert.equal(submitted[0]?.data.totalCount, 2);
	assert.deepEqual([fixture.summaries[0]?.feedbackAdded, fixture.summaries[0]?.feedbackSubmitted], [2, 1]);
	assert.doesNotMatch(JSON.stringify(fixture.events), /private|content/);
});

test('undoing an archive does not count as running the Restore command', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [copySession(session('undo'), { status: 'archived' })];
	await fixture.sessions.initialize();
	await fixture.start();
	await fixture.sessions.unarchiveSession('undo');
	await setImmediate();
	assert.deepEqual(fixture.events.map(event => event.name), ['agents/sessionUnarchived']);
});

test('typing waits for the root worktree checkout and survives editor removal and shutdown', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [copySession(session('tree'), { isWorktree: true })];
	await fixture.sessions.initialize();
	const host = await fixture.start();
	const owner = fixture.focused = fixture.sessions.getSession('tree')!;
	assert.ok(owner instanceof SessionModel);
	fixture.submitted.fire({ sessionId: 'tree', threadId: 'tree', requestSequence: 1, isNewSession: true, isNewChat: true });
	const model = new TextModel('', { resource: URI.file('/checkout/file.ts') });
	using cleanup = toDisposable(() => model.dispose());
	fixture.modelAdded.fire(model);
	const type = (target: TextModel, text: string) => target.applyEdits([{ range: new Range(1, 1, 1, 1), text }], EditSources.cursor({ kind: 'type' }));
	type(fixture.model, 'shared');
	type(model, 'tree');
	fixture.modelRemoved.fire(model);
	type(model, 'removed');
	await fixture.storage.flush();
	owner.update(copySession(owner, { chats: [copyChat(owner.mainChat.get()!, { workspace: { authorityId: 'local', root: '/checkout' } })] }));
	await fixture.storage.flush(WillSaveStateReason.SHUTDOWN);
	fixture.modelAdded.fire(model);
	type(model, '!');
	host.dispose();
	using restored = new SessionsLifecycleTracker(fixture.storage, 2);
	const result = restored.finalize('tree', 'deletedRemotely')!;
	assert.deepEqual([result.typedCharacters, result.typedFileCount, result.isolationKind], [5, 1, 'worktree']);
});

test('shutdown retains artifacts produced after the last catalog update', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [session('active')];
	await fixture.sessions.initialize();
	const host = await fixture.start();
	const owner = fixture.sessions.getSession('active')!;
	assert.ok(owner instanceof SessionModel);
	fixture.submitted.fire({ sessionId: 'active', threadId: 'active', requestSequence: 1, isNewSession: true, isNewChat: true });
	owner.update(copySession(owner, {
		artifacts: constObservable([
			{ id: 'issue', type: SessionArtifactType.Issue, label: 'private', isArtifact: true },
		])
	}));
	await fixture.storage.flush(WillSaveStateReason.SHUTDOWN);
	host.dispose();
	using restored = new SessionsLifecycleTracker(fixture.storage, 2);
	const result = restored.finalize('active', 'deletedRemotely')!;
	assert.equal(result.issueArtifactCount, 1);
});

test('a partial catalog, a failed lookup and a reconnect cannot prematurely finalize a session', async () => {
	using fixture = new WindowFixture();
	{
		using tracker = new SessionsLifecycleTracker(fixture.storage, 1);
		for (const id of ['old', 'archived', 'deleted']) tracker.recordNewChatRequestSent(session(id));
	}
	fixture.provider.records = [session('old'), copySession(session('archived'), { status: 'archived' })];
	fixture.provider.failLookup = true;
	await fixture.start();
	await fixture.sessions.initialize();
	await setImmediate();
	assert.equal(fixture.summaries.length, 0);
	fixture.provider.failLookup = false;
	await fixture.sessions.refresh();
	await setImmediate();
	assert.deepEqual(fixture.summaries.map(row => row.doneReason).sort(), ['archivedRemotely', 'deletedRemotely']);
	assert.equal(fixture.sessions.getSession('old'), undefined);
	fixture.provider.deleted.fire('old');
	assert.equal(fixture.summaries.length, 3);
	assert.equal(fixture.summaries.at(-1)?.doneReason, 'deletedRemotely');
});

test('request metrics snapshot the initiating workspace, pane count and other sessions before file search resolves', async () => {
	using fixture = new WindowFixture();
	const anchor = copySession(session('anchor'), {
		application: { id: 'private-application', label: 'private' }, isWorktree: true,
		fileFolders: [{ authorityId: 'local', root: '/second' }, { authorityId: 'local', root: '/third' }],
	});
	fixture.provider.page = [
		anchor,
		copySession(session('busy'), { management: { status: 'working', statusChangedAtUnixMs: 1 } }),
		copySession(session('waiting'), { isWorktree: true, management: { status: 'needsInput', statusChangedAtUnixMs: 1 } }),
		copySession(session('archived'), { status: 'archived' }),
		copySession(session('automatic', '/elsewhere'), { source: 'automation' }),
	];
	await fixture.sessions.initialize();
	await fixture.start();
	const editor = new EditorChatUsage(fixture.storage);
	editor.recordSubmission('local', true, false, true, Date.now() - 6000);
	fixture.visible.push(anchor);
	fixture.countFiles = async () => MAX_WORKSPACE_FILE_COUNT - 1;
	const event = {
		sessionId: 'anchor', threadId: 'anchor', isNewChat: true, isNewSession: true, requestSequence: 1,
		queryLength: 17, attachmentCounts: { file: 2, image: 1, 'private-key': 2 }
	};
	fixture.submitted.fire(event);
	fixture.visible.length = 0;
	editor.recordSubmission('local', false, true, false);
	fixture.submitted.fire({ ...event, isNewChat: false, isNewSession: false });
	await setImmediate();
	assert.deepEqual(fixture.scans, ['/private/project', '/second']);
	const [first, second] = fixture.requests;
	assert.equal(first!.editorSessionsByProvider, '{"local":1}');
	assert.deepEqual([first!.editorMessages, first!.editorMessagesWithOtherSessionInProgress, first!.editorMessagesWithOtherSessionInProgressAcrossWindows], [1, 0, 1]);
	assert.ok(Number(first!.editorLastMessageSecondsAgo) >= 6);
	assert.deepEqual([second!.editorMessages, second!.editorMessagesWithOtherSessionInProgress, second!.editorMessagesWithOtherSessionInProgressAcrossWindows], [2, 1, 2]);
	assert.equal(first!.visibleSessionsCount, 1);
	assert.equal(second!.visibleSessionsCount, 0);
	assert.equal(first!.nonArchivedSessionListCount, 3);
	assert.deepEqual([first!.currentWorkspaceFolderNotDone, first!.currentWorkspaceNotDone, first!.allWorkspacesNotDone], [1, 2, 3]);
	assert.deepEqual([first!.currentWorkspaceInProgress, first!.currentWorkspaceWaitingForInput, first!.currentWorkspaceFolderWaitingForInput], [1, 1, 0]);
	assert.deepEqual([first!.folderCount, first!.workspaceKind, first!.workspaceFileCount], [3, 'folders', MAX_WORKSPACE_FILE_COUNT]);
	assert.deepEqual([first!.isolationKind, first!.isExternal, first!.providerType], ['worktree', true, 'other']);
	assert.deepEqual([first!.queryLength, first!.totalAttachementCount, first!.fileAttachmentCount, first!.imageAttachmentCount], [17, 3, 2, 1]);
	assert.equal(first!.attachmentKinds, '{"file":2,"image":1}');
	await fixture.sessions.archiveSession('anchor');
	const summary = fixture.summaries[0]!;
	assert.equal(summary.isolationKind, 'worktree');
	assert.equal(summary.workspaceHash, first!.workspaceHash);
	assert.equal(summary.isExternal, true);
	assert.doesNotMatch(JSON.stringify(fixture.events), /private|anchor|elsewhere/);
});

test('request preparation warms the file count and only accepted chat actions contribute to a lifetime', async () => {
	using fixture = new WindowFixture();
	fixture.provider.page = [session('ready')];
	await fixture.sessions.initialize();
	await fixture.start();
	const owner = fixture.sessions.getSession('ready')!;
	fixture.countFiles = async () => { throw new Error('Search unavailable'); };
	const submit = (requestAction: 'fixCIChecks' | 'createDraftPullRequest' | 'createPullRequest') =>
		fixture.sessions.sendRequest(owner, owner.mainChat.get()!, { expectedSequence: 1, text: 'private', requestAction });
	fixture.provider.sendRequest = async () => { throw new Error('Not accepted'); };
	await assert.rejects(submit('fixCIChecks'), /Not accepted/);
	assert.deepEqual(fixture.scans, ['/private/project']);
	assert.equal(fixture.events.length, 0);
	fixture.provider.sendRequest = async (id, _resource, options) => {
		assert.equal('requestAction' in options, false);
		fixture.submitted.fire({ sessionId: id, threadId: id, requestSequence: 1, isNewSession: false, isNewChat: false });
	};
	await submit('fixCIChecks');
	await submit('createDraftPullRequest');
	await submit('createPullRequest');
	await fixture.sessions.archiveSession('ready');
	await setImmediate();
	assert.equal(fixture.requests[0]!.workspaceFileCount, -1);
	assert.equal(fixture.scans.length, 1);
	const summary = fixture.summaries[0]!;
	assert.deepEqual([summary.requestsSent, summary.fixCIChecks, summary.createDraftPullRequest, summary.createPullRequest], [3, 1, 1, 1]);
	assert.deepEqual(fixture.events.filter(event => event.name.includes('PullRequest')).map(event => event.data.scope), ['unknown', 'unknown']);
});
