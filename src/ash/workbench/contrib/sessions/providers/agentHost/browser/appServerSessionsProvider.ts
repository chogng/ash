import { findLast } from '../../../../../../base/common/arraysFind.js';
import { SessionsProvider } from '../../../common/providerSessionCatalog.js';
import { artifactSource, chatComposer, copySession, createSession } from '../../../common/sessionModel.js';
import { IAgentConnection, IAgentSessionService, IAgentTurnService } from '../../../../../../platform/agentHost/common/agentService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { AgentHostAutomationStore } from './agentHostAutomationStore.js';
import type { AgentExecutionNode, AgentRoleCatalog, AgentSession, SessionCatalogPage, SessionArchiveReason, ThreadSubscription, TurnStatus } from '../../../../../../platform/agentHost/common/agent.js';
import { localize } from '../../../../../../nls.js';
import { Emitter, type Event } from '../../../../../../base/common/event.js';
import { canceled } from '../../../../../../base/common/errors.js';
import { Disposable, DisposableMap, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import type { GitRepositoryContext, GitWorktreeWatchEvent } from '../../../../../../platform/git/common/localGitService.js';
import { raceCancellationError, TaskQueue } from '../../../../../../base/common/async.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { IAppServerApi } from '../../../../../../platform/agentHost/common/appServerApi.js';
import { IAgentModelsService } from '../../../../../../platform/models/common/agentModels.js';
import { findAgentNode, type AgentThreadExecutionStatus, type AgentTreeNode, type IActiveSessionThread, type ISession, type ISessionGitBranch, type ISessionWorkspace, type ModelRef, type SessionGitBranch, type SessionId, type ThreadId, sessionWorkspaceUri } from '../../../../../services/sessions/common/session.js';
import type { SessionExecutionTarget, SessionWorkspaceSelection } from '../../../../../services/sessions/common/workspaceSelection.js';
import { observableValue, type IObservable } from '../../../../../../base/common/observable.js';
import type { ISessionArtifact } from '../../../../../../platform/agentHost/common/sessionArtifacts.js';
import { IArtifactCatalogService } from '../../../../../services/artifactCatalog/common/artifactCatalogService.js';
import { agentHostSessionArtifacts } from './agentHostSessionArtifacts.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID, type IAgentHostSessionsProvider } from '../../../common/agentHostSessionsProvider.js';
import type { AppServerConnectionState } from '../../../../../../platform/agentHost/common/appServerApi.js';
import type { ChatAgent, DirectoryChatAgent } from '../../../../../services/chat/common/chatService.js';
import { agentHostSessionWorkspaceKey, buildAgentHostChatWorkspace, buildAgentHostSessionWorkspace } from '../../../common/agentHostSessionWorkspace.js';
import { getSessionApplication } from '../../../../../services/sessions/common/sessionApplication.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import type { URI } from '../../../../../../base/common/uri.js';
import type { ISessionCreateOptions, ISessionsPage, ISessionsProvider, ISessionWorktree, ISessionWorktreeQueryOptions } from '../../../common/sessionsProvider.js';
import { IDevContainerAgentHostService } from '../../../common/devContainerAgentHostService.js';
import { devContainerSourcePath } from '../../remoteAgentHost/browser/devContainerSource.js';
import { extUri } from '../../../../../../base/common/resources.js';

export interface AppServerSessionsProviderHost {
	readonly cloudSandbox?: ISessionsProvider['cloudSandbox'];
	readonly id?: string;
	readonly label?: string;
	readonly workspace: () => SessionWorkspaceSelection;
	readonly isWorkspaceTrusted?: (target: SessionExecutionTarget) => Promise<boolean>;
	readonly authorizeWorkspace?: (target: SessionExecutionTarget, signal: AbortSignal, onTrustDeclined?: () => void) => Promise<boolean>;
	readonly selectWorkspace: (folders: readonly { readonly label: string; readonly target: SessionExecutionTarget; }[]) => Promise<SessionExecutionTarget | undefined>;
}

/** Adapts shared Agent execution records into Sessions product models. */
export class AppServerSessionsProvider extends SessionsProvider implements IAgentHostSessionsProvider {
	public get cloudSandbox(): ISessionsProvider['cloudSandbox'] { return this.host.cloudSandbox; }
	public readonly id: string;
	public readonly label: string;
	public readonly order = 0;
	public get instantiationService(): IInstantiationService { return this.instantiation; }
	private automationStore: AgentHostAutomationStore | undefined;
	public get automations(): AgentHostAutomationStore | undefined {
		if (!this.agentConnection.automation) return undefined;
		return this.automationStore ??= this._register(this.instantiation.createInstance(AgentHostAutomationStore, this.id, this.connectionStatus));
	}
	public readonly connectionStatus = observableValue<'connecting' | 'connected' | 'disconnected'>(this, 'connecting');
	private readonly subscribed = new Set<SessionId>();
	private catalogSubscribed = false;
	private initialPage = true;
	private connectionEpoch = 0;
	private get connectionReady(): boolean { return this.connectionStatus.get() === 'connected'; }
	private readonly initialConnectionState: Promise<void>;
	private catalogSubscription: { page?: SessionCatalogPage; promise: Promise<ISessionsPage>; } | undefined;
	private fullCatalog: Promise<readonly ISession[]> | undefined;
	private readonly subscriptions = new Map<SessionId, { readonly revision: number; readonly promise: Promise<ISession>; }>();
	private readonly releases = new Map<SessionId, Promise<void>>();
	private readonly subscriptionRevisions = new Map<SessionId, number>();
	private readonly gitBranches = this._register(new DisposableMap<ThreadId, AgentHostSessionGitBranch>());
	// Many rows can enter the viewport together. Serialize their Git discovery on this host.
	private readonly gitBranchReads = new TaskQueue();
	private readonly _onDidChangeCatalog = this._register(new Emitter<void>());
	readonly onDidChangeCatalog = this._onDidChangeCatalog.event;
	private readonly _onDidChangeSession = this._register(new Emitter<{ sessionId: SessionId; detailChanged: boolean; }>());
	readonly onDidChangeSession = this._onDidChangeSession.event;
	private readonly _onDidDeleteSession = this._register(new Emitter<SessionId>());
	readonly onDidDeleteSession = this._onDidDeleteSession.event;
	readonly onDidChangeDevContainerAvailability: Event<void> = (listener, thisArgs, disposables) => {
		const stream = this.agentConnection.events?.subscribe(event => {
			if (event.method === 'extensions/changed') listener.call(thisArgs);
		});
		const subscription = toDisposable(() => stream?.dispose());
		if (Array.isArray(disposables)) disposables.push(subscription);
		else disposables?.add(subscription);
		return subscription;
	};

	constructor(
		private readonly host: AppServerSessionsProviderHost,
		@IAppServerApi private readonly appServer: IAppServerApi,
		@IAgentSessionService private readonly sessionApi: IAgentSessionService,
		@IAgentModelsService private readonly modelApi: IAgentModelsService,
		@IAgentTurnService private readonly turnApi: IAgentTurnService,
		@IAgentConnection private readonly agentConnection: IAgentConnection,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IDevContainerAgentHostService private readonly containers: IDevContainerAgentHostService,
		@IArtifactCatalogService private readonly artifactCatalog: IArtifactCatalogService,
	) {
		super();
		this.id = host.id ?? LOCAL_AGENT_HOST_PROVIDER_ID;
		this.label = host.label ?? localize('automations.localHost', 'Local Agent Host');
		let observedState = false;
		this.initialConnectionState = appServer.getConnectionState().then(state => {
			if (!observedState && !this.isDisposed) this.connectionStatus.set(connectionStatus(state));
		});
		const connection = appServer.onConnectionState(state => {
			observedState = true;
			this.connectionStatus.set(connectionStatus(state));
			// Transport generation changes on connect, but a resolved response can outlive close.
			if (state !== 'ready') {
				this.connectionEpoch++;
				this.gitBranches.clearAndDisposeAll();
				this.gitBranchReads.clearPending();
			}
			// The server starts each connection with an empty subscription set.
			this.catalogSubscribed = false;
			this.subscribed.clear();
			this.catalogSubscription = undefined;
			this.fullCatalog = undefined;
			this.subscriptions.clear();
			this.releases.clear();
			this.subscriptionRevisions.clear();
			if (state === 'ready') this._onDidChangeCatalog.fire();
		});
		this._register(toDisposable(() => connection.dispose()));
		this._register(sessionApi.onDidChangeSession(event => {
			this._onDidChangeSession.fire({ sessionId: event.sessionId, detailChanged: event.agentTreeChanged });
		}));
		this._register(sessionApi.onDidDeleteSession(sessionId => {
			this.pruneGitBranches(new Set(), sessionId);
			this._onDidDeleteSession.fire(sessionId);
		}));
		const gitEvents = agentConnection.events?.subscribe(({ method, params }) => {
			if (method === 'git/statusChanged') {
				const { repositoryId, head } = params.status;
				for (const [, branch] of this.gitBranches) branch.updateHead(repositoryId, head.type, 'name' in head ? head.name : undefined);
			}
		});
		this._register(toDisposable(() => { gitEvents?.dispose(); this.gitBranchReads.clearPending(); }));
		this._register(toDisposable(() => {
			if (this.catalogSubscribed) { void this.releaseOnDispose(() => this.sessionApi.unsubscribeCatalog(this), 'Failed to unsubscribe Session catalog'); }
			for (const sessionId of this.subscribed) {
				void this.releaseOnDispose(() => this.sessionApi.unsubscribe({ sessionId }), `Failed to unsubscribe Session '${sessionId}'`);
			}
			this.subscribed.clear();
		}));
	}

	private async releaseOnDispose(release: () => Promise<void>, message: string): Promise<void> {
		const generation = this.appServer.connectionGeneration;
		try {
			await release();
		} catch (error) {
			// Our listener has already been removed when the parent closes the client.
			// A closed carrier releases its own leases; an unknown state still needs reporting.
			const state = await this.appServer.getConnectionState().catch(() => undefined);
			if (generation !== this.appServer.connectionGeneration || state !== undefined && state !== 'ready') return;
			console.error(message, error);
		}
	}

	list(): Promise<readonly ISession[]> {
		if (this.fullCatalog) return this.fullCatalog;
		const request = this.fullCatalog = this.loadCatalog().then(result => result.sessions);
		const finish = (): void => { if (this.fullCatalog === request) this.fullCatalog = undefined; };
		void request.then(finish, finish);
		return request;
	}

	async listByIds(ids: readonly SessionId[]): Promise<readonly ISession[]> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const sessions: ISession[] = [];
		for (let offset = 0; offset < ids.length; offset += 100) {
			const includedSessionIds = ids.slice(offset, offset + 100);
			const result = await this.sessionApi.list({ includedSessionIds });
			this.assertCurrentConnection(generation, epoch);
			const requested = new Set(includedSessionIds);
			for (const record of result.sessions) {
				if (requested.has(record.sessionId)) sessions.push(this.toSession(record, this.sessionArtifacts(record.sessionId)));
			}
		}
		return sessions;
	}

	listPage(page: SessionCatalogPage): Promise<ISessionsPage> {
		return this.loadCatalog(page);
	}

	private loadCatalog(page?: SessionCatalogPage): Promise<ISessionsPage> {
		this.assertNotDisposed();
		if (page?.search || page?.archived || page?.after || this.catalogSubscribed) return this.readList(false, page);
		const pending = this.catalogSubscription;
		if (pending) {
			return pending.page?.limit === page?.limit && pending.page?.archived === page?.archived
				? pending.promise : pending.promise.then(() => this.readList(false, page));
		}
		const result = this.readList(true, page);
		this.catalogSubscription = { page, promise: result };
		const finish = (): void => { if (this.catalogSubscription?.promise === result) this.catalogSubscription = undefined; };
		void result.then(finish, finish);
		return result;
	}

	private async readList(subscribing: boolean, page?: SessionCatalogPage): Promise<ISessionsPage> {
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await (subscribing ? this.sessionApi.subscribeCatalog(this, page) : this.sessionApi.list(page));
		await this.initialConnectionState;
		if (this.isDisposed && generation === this.appServer.connectionGeneration && epoch === this.connectionEpoch && subscribing) {
			await this.sessionApi.unsubscribeCatalog(this);
		}
		this.assertCurrentConnection(generation, epoch);
		if (subscribing) this.catalogSubscribed = true;
		// Searching must not create Git subscriptions or retain artifacts for unopened hits.
		const sessions = result.sessions.map(session => page?.search
			? createSession({ ...toSession(session, undefined), providerId: this.id })
			: this.toSession(session, this.sessionArtifacts(session.sessionId)));
		if (page && this.initialPage && subscribing && !page.after && !page.search && !result.nextCursor && !result.sessions.some(session => session.executionTarget?.type === 'ssh')) {
			sessions.sort((left, right) => left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0);
		}
		if (subscribing) this.initialPage = false;
		if (!page) this.pruneGitBranches(new Set(sessions.flatMap(session => session.chats.get().map(chat => chat.threadId))));
		return { sessions, nextCursor: result.nextCursor ?? undefined };
	}

	async listAgents(): Promise<readonly DirectoryChatAgent[]> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await this.sessionApi.listAgents();
		this.assertCurrentConnection(generation, epoch);
		return result.agents.flatMap(agent => agent.source.type === 'directory'
			? [{ name: agent.name, description: agent.description, sourceId: agent.source.id }]
			: []);
	}

	async readRoleCatalog(): Promise<AgentRoleCatalog> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await this.sessionApi.readRoleCatalog();
		this.assertCurrentConnection(generation, epoch);
		return result;
	}

	async readCatalog(sessionId: SessionId, previous?: ISession): Promise<ISession | undefined> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await this.sessionApi.readCatalog({ sessionId });
		this.assertCurrentConnection(generation, epoch);
		if (result.session) return this.toSession(result.session, previous ? artifactSource(previous) : this.sessionArtifacts(sessionId), [], previous);
		this.pruneGitBranches(new Set(), sessionId);
		return undefined;
	}

	subscribe(session: ISession): Promise<ISession> {
		this.assertNotDisposed();
		if (session.isArchived.get() !== false) return Promise.resolve(session);
		const revision = this.subscriptionRevisions.get(session.sessionId) ?? 0;
		const pending = this.subscriptions.get(session.sessionId);
		if (pending?.revision === revision) return pending.promise;
		const promise = this.subscribeSession(session, revision);
		this.subscriptions.set(session.sessionId, { revision, promise });
		const finish = (): void => { if (this.subscriptions.get(session.sessionId)?.promise === promise) this.subscriptions.delete(session.sessionId); };
		void promise.then(finish, finish);
		return promise;
	}

	private async subscribeSession(session: ISession, revision: number): Promise<ISession> {
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		// Release the previous lease before acquiring the next one on the same connection.
		const releasing = this.releases.get(session.sessionId);
		if (releasing) await releasing;
		if (!this.connectionReady) await this.initialConnectionState;
		this.assertCurrentConnection(generation, epoch);
		if ((this.subscriptionRevisions.get(session.sessionId) ?? 0) !== revision) throw canceled();
		const needsFolders = session.fileFolders.get() === undefined || !this.subscribed.has(session.sessionId);
		// The Session list uses the latest Turn status. Each open Chat loads its own history window.
		const result = await this.sessionApi.subscribe({ sessionId: session.sessionId, threadTurnLimit: 1 });
		if ((this.isDisposed || (this.subscriptionRevisions.get(session.sessionId) ?? 0) !== revision)
			&& generation === this.appServer.connectionGeneration && epoch === this.connectionEpoch) {
			await this.sessionApi.unsubscribe({ sessionId: session.sessionId });
		}
		this.assertCurrentConnection(generation, epoch);
		if ((this.subscriptionRevisions.get(session.sessionId) ?? 0) !== revision) throw canceled();
		this.subscribed.add(session.sessionId);
		const next = this.toSession(result.session, artifactSource(session), result.threadSnapshots, session, result.agentTree.roots);
		if (next.sessionId !== session.sessionId) {
			this.subscribed.delete(session.sessionId);
			await this.sessionApi.unsubscribe({ sessionId: session.sessionId });
			throw new Error(`Session subscription returned '${next.sessionId}' for '${session.sessionId}'`);
		}
		if (next.isArchived.get() !== false) {
			this.subscribed.delete(session.sessionId);
			await this.sessionApi.unsubscribe({ sessionId: session.sessionId });
			this.assertCurrentConnection(generation, epoch);
			if ((this.subscriptionRevisions.get(session.sessionId) ?? 0) !== revision) throw canceled();
		} else if ((needsFolders || next.fileFolders.get() === undefined) && this.sessionApi.listWorkspaceFolders
			&& next.workspace.get()?.authorityId === 'local') {
			const paths = await this.sessionApi.listWorkspaceFolders(session.sessionId).catch(() => undefined);
			this.assertCurrentConnection(generation, epoch);
			if ((this.subscriptionRevisions.get(session.sessionId) ?? 0) !== revision) throw canceled();
			return copySession(next, { fileFolders: paths?.map(root => ({ root, authorityId: 'local' })) });
		}
		return next;
	}

	unsubscribe(sessionId: SessionId): Promise<void> {
		const existing = this.releases.get(sessionId);
		const pending = this.subscriptions.get(sessionId)?.promise;
		const owned = this.subscribed.delete(sessionId);
		if (!owned && !pending) return existing ?? Promise.resolve();
		// A replacement may be queued behind the existing release; this call cancels it too.
		this.subscriptionRevisions.set(sessionId, (this.subscriptionRevisions.get(sessionId) ?? 0) + 1);
		if (existing) return existing;
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const release = (async () => {
			// An in-flight acquire observes the revision and releases itself before settling.
			await pending?.catch(() => { });
			if (owned && generation === this.appServer.connectionGeneration && epoch === this.connectionEpoch) await this.sessionApi.unsubscribe({ sessionId });
		})();
		this.releases.set(sessionId, release);
		const finish = (): void => { if (this.releases.get(sessionId) === release) this.releases.delete(sessionId); };
		void release.then(finish, finish);
		return release;
	}

	currentWorkspace(): SessionWorkspaceSelection { return this.host.workspace(); }

	public watchWorktrees(workspace: SessionExecutionTarget, listener: (event: GitWorktreeWatchEvent) => void): IDisposable | undefined {
		if (workspace.type !== 'local' || !this.ownsSourceAuthority('local')) { return undefined; }
		return this.agentConnection.localGit.watchWorktrees?.(workspace.root, listener);
	}

	public async getWorktrees(workspace: SessionExecutionTarget, token: CancellationToken, options?: ISessionWorktreeQueryOptions): Promise<readonly ISessionWorktree[]> {
		const source = buildAgentHostSessionWorkspace(workspace)!;
		if (!this.ownsSourceAuthority(source.authorityId)) { return []; }
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const git = this.agentConnection.localGit;
		const includeOtherRepositories = options?.includeOtherRepositories === true;
		const checkCurrent = (): void => {
			this.assertCurrentConnection(generation, epoch);
			if (token.isCancellationRequested) { throw canceled(); }
		};
		const matchesSource = (path: string): boolean => extUri.isEqual(sessionWorkspaceUri({ ...source, root: path }), sessionWorkspaceUri(source));
		const toCheckout = (worktree: { readonly label: string; readonly path: string; readonly sourcePath: string; }): ISessionWorktree => ({
			label: worktree.label,
			target: { ...workspace, root: worktree.path },
			...(includeOtherRepositories ? { repository: { ...workspace, root: worktree.sourcePath } } : {}),
		});
		const publishSource = options?.onSourceWorktrees;
		const sourceRead = workspace.type === 'local' && (!includeOtherRepositories || publishSource) ? git.listWorktrees(token, workspace.root) : undefined;
		if (publishSource) {
			void sourceRead?.then(worktrees => {
				checkCurrent();
				if (worktrees.length) publishSource(worktrees.map(toCheckout));
			}).catch(() => { /* The full query handles catalog and source lookup errors. */ });
		}
		if (sourceRead && !includeOtherRepositories) {
			const worktrees = await sourceRead.catch(() => undefined);
			checkCurrent();
			if (worktrees?.length) return worktrees.map(toCheckout);
			// A window repository can be readable without an explicit source-path grant.
		}
		let worktrees = await git.listWorktrees(token).catch(error => {
			if (workspace.type !== 'local') throw error;
			checkCurrent();
			return [];
		});
		// A draft can select a trusted folder outside the window's repository catalog.
		if (workspace.type === 'local' && !worktrees.some(worktree => matchesSource(worktree.sourcePath) || matchesSource(worktree.path))) {
			worktrees = [...worktrees, ...await (sourceRead ?? git.listWorktrees(token, workspace.root))];
		}
		checkCurrent();
		if (includeOtherRepositories) return worktrees.map(toCheckout);
		const projectSources = new Set(worktrees.filter(worktree => matchesSource(worktree.sourcePath) || matchesSource(worktree.path)).map(worktree => worktree.sourcePath));
		return worktrees.filter(worktree => projectSources.has(worktree.sourcePath)).map(toCheckout);
	}

	private ownsSourceAuthority(authority: string): boolean {
		const own = this.host.workspace();
		if (own.type === 'current') return authority === 'local';
		const sources = own.type === 'multiple' ? own.folders.map(folder => folder.target) : [own];
		return sources.some(source => buildAgentHostSessionWorkspace(source)?.authorityId === authority);
	}

	public async authorizeWorkspace(target: SessionExecutionTarget, signal: AbortSignal, onTrustDeclined?: () => void): Promise<boolean> {
		if (!this.host.authorizeWorkspace || target.type === 'provider') return true;
		const source = buildAgentHostSessionWorkspace(target);
		return !!source && this.ownsSourceAuthority(source.authorityId) && this.host.authorizeWorkspace(target, signal, onTrustDeclined);
	}

	public async canReuseWorkspace(target: SessionExecutionTarget, devContainer = false): Promise<boolean> {
		const workspace = buildAgentHostSessionWorkspace(target)!;
		if (!this.ownsSourceAuthority(workspace.authorityId)) return false;
		if (this.host.isWorkspaceTrusted && !await this.host.isWorkspaceTrusted(target)) return false;
		return !devContainer || this.isDevContainerWorkspaceAvailable(sessionWorkspaceUri(workspace));
	}

	public isDevContainerWorkspaceAvailable(workspaceUri: URI, token = CancellationToken.None): Promise<boolean> {
		if (!this.ownsSourceAuthority(workspaceUri.scheme === 'file' ? 'local' : workspaceUri.authority)) return Promise.resolve(false);
		return this.containers.isAvailable(devContainerSourcePath(workspaceUri), token);
	}

	public waitForDevContainerAvailability(workspaceUri: URI, available: boolean, token: CancellationToken): Promise<boolean | undefined> {
		if (!this.ownsSourceAuthority(workspaceUri.scheme === 'file' ? 'local' : workspaceUri.authority)) return Promise.resolve(undefined);
		return this.containers.waitForAvailability(devContainerSourcePath(workspaceUri), available, token);
	}

	public observeDevContainerEngineAvailability(workspaceUri: URI): IObservable<boolean | undefined> | undefined {
		if (!this.ownsSourceAuthority(workspaceUri.scheme === 'file' ? 'local' : workspaceUri.authority)) return undefined;
		return this.containers.observeEngineAvailability(this.connectionStatus, this.onDidChangeDevContainerAvailability);
	}

	public checkDevContainerWorkspaceConfiguration(workspaceUri: URI, token: CancellationToken): Promise<boolean | undefined> {
		if (!this.ownsSourceAuthority(workspaceUri.scheme === 'file' ? 'local' : workspaceUri.authority)) return Promise.resolve(false);
		return this.containers.checkWorkspaceConfiguration(devContainerSourcePath(workspaceUri), token);
	}

	canChangeDirectory(options?: { readonly replace: boolean; readonly multiple: boolean; }): boolean {
		return this.sessionApi.canChangeDirectory?.(options) === true;
	}

	canClearDirectory(): boolean {
		return this.sessionApi.canClearDirectory?.() === true;
	}

	async changeDirectory(sessionId: SessionId, root: string | null, commandId: string, signal?: AbortSignal, expectedRoot?: string): Promise<void> {
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		if (root !== null) {
			const current = this.host.workspace();
			const target: SessionExecutionTarget = current.type === 'ssh' || current.type === 'remote' ? { ...current, root } : { type: 'local', root };
			if (!await this.authorizeWorkspace(target, signal ?? new AbortController().signal)) throw canceled();
		}
		if (signal?.aborted) throw canceled();
		this.assertCurrentConnection(generation, epoch);
		await this.sessionApi.changeDirectory!({ sessionId, root, commandId, expectedRoot });
		this.assertCurrentConnection(generation, epoch);
	}

	canMoveChat(): boolean {
		return this.agentConnection.thread.canMoveThreadToSession?.() === true;
	}

	async moveChat(sessionId: SessionId, threadId: ThreadId, destinationSessionId: SessionId, commandId: string): Promise<void> {
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		await this.agentConnection.thread.moveThreadToSession!({ sessionId, threadId, destinationSessionId, commandId });
		this.assertCurrentConnection(generation, epoch);
	}

	async createNewChat(sessionId: SessionId, title = '') {
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const session = this.getSession(sessionId);
		if (!session || session.isArchived.get()) throw canceled();
		const backendId = session.backendSessionId ?? sessionId;
		const result = await this.sessionApi.createThread({ sessionId: backendId, title, commandId: commandId('create-thread') });
		this.assertCurrentConnection(generation, epoch);
		if (result.session.sessionId !== backendId || this.getSession(sessionId) !== session) throw canceled();
		return this.catalog.attachCreatedChat(session, result.threadId, this.toSession(result.session, this.sessionArtifacts(backendId)));
	}

	async forkChat(sessionId: SessionId, threadId: ThreadId, title: string, creationId: string): Promise<IActiveSessionThread> {
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const target = await this.agentConnection.thread.fork({ sessionId, threadId, title, commandId: creationId, target: 'thread' });
		this.assertCurrentConnection(generation, epoch);
		if (target.sessionId !== sessionId) throw new Error(localize('sessions.nestedChat.unavailable', 'The new parallel task is unavailable.'));
		const result = await this.sessionApi.read({ sessionId });
		this.assertCurrentConnection(generation, epoch);
		const session = this.toSession(result.session, this.sessionArtifacts(sessionId), [], undefined, result.agentTree.roots);
		if (session.sessionId !== sessionId || !session.chats.get().some(chat => chat.threadId === target.threadId)) {
			throw new Error(localize('sessions.nestedChat.unavailable', 'The new parallel task is unavailable.'));
		}
		return { session, threadId: target.threadId };
	}

	async create(title: string, workspace: SessionWorkspaceSelection, agent?: ChatAgent, creationId: string = generateUuid(), options?: ISessionCreateOptions): Promise<IActiveSessionThread> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		let executionTarget = workspace.type === 'multiple'
			? await this.host.selectWorkspace(workspace.folders)
			: workspace.type === 'current' ? null : workspace;
		if (executionTarget === undefined) throw canceled();
		const token = options?.token ?? CancellationToken.None;
		const additional = [
			...(options?.additionalFolders ?? []).map(folder => ({ folder, access: 'workspace' as const })),
			...(options?.projectFiles ?? []).map(folder => ({ folder, access: 'files' as const })),
		];
		if (this.host.authorizeWorkspace) {
			const authorization = new AbortController();
			using cancellation = token.onCancellationRequested(() => authorization.abort());
			if (token.isCancellationRequested) throw canceled();
			for (const target of [...(executionTarget ? [executionTarget] : []), ...additional.map(({ folder }) => folder)]) {
				if (!await this.authorizeWorkspace(target, authorization.signal)) throw canceled();
			}
		}
		if (options?.devContainer) {
			const source = executionTarget && buildAgentHostSessionWorkspace(executionTarget);
			if (!executionTarget || executionTarget.type === 'provider' || !source || !this.ownsSourceAuthority(source.authorityId)) {
				throw new Error(localize('sessions.devContainer.sourceRequired', 'Select a source workspace on this host before using a Dev Container.'));
			}
			executionTarget = await this.containers.connect(executionTarget.root, token);
		}
		if (token.isCancellationRequested) throw canceled();
		if (!this.connectionReady) await this.initialConnectionState;
		this.assertCurrentConnection(generation, epoch);
		if (token.isCancellationRequested) throw canceled();
		if (additional.length && (!this.sessionApi.addWorkspaceFolder || additional.some(({ folder }) => !this.ownsSourceAuthority(buildAgentHostSessionWorkspace(folder)!.authorityId)))) {
			throw new Error(localize('sessions.environment.foldersUnavailable', 'The selected host cannot access every environment folder.'));
		}
		const selection = agent ? {
			type: 'exact' as const, name: agent.name,
			source: agent.builtIn ? { type: 'builtIn' as const }
				: agent.userDefined ? { type: 'user' as const } : { type: 'directory' as const, id: agent.sourceId },
		} : { type: 'default' as const };
		const created = await this.sessionApi.create({ commandId: `desktop-session-${creationId}`, title: options?.automaticTitle ? '' : title, executionTarget, access: options?.access ?? 'workspace', branchName: options?.branchName, worktreeStart: options?.worktreeStart, environmentVariables: options?.environmentVariables, agentId: options?.agentId, agent: selection, deferCatalog: options?.deferCatalog });
		// Creation also subscribes this connection to the new Session on the server.
		if (this.isDisposed && generation === this.appServer.connectionGeneration && epoch === this.connectionEpoch) {
			await this.sessionApi.unsubscribe({ sessionId: created.session.sessionId });
		}
		this.assertCurrentConnection(generation, epoch);
		const hadDetails = this.subscribed.has(created.session.sessionId) || this.subscriptions.has(created.session.sessionId);
		this.subscribed.add(created.session.sessionId);
		// session/create already starts the root Thread atomically. A second createThread
		// would add an unrelated peer chat and leave the root empty on every first send.
		const root = created.session.threads.find(thread => thread.status === 'active' && !thread.parentThreadId && !thread.forkedFromId);
		if (!root) {
			await this.unsubscribe(created.session.sessionId);
			throw new Error(localize('sessions.create.noActiveChat', 'The new session has no active chat.'));
		}
		try {
			for (const { folder, access } of additional) {
				if (token.isCancellationRequested) throw canceled();
				this.assertCurrentConnection(generation, epoch);
				await this.sessionApi.addWorkspaceFolder!(created.session.sessionId, folder.root, access);
			}
			if (options?.catalogOnly && !hadDetails) {
				await this.unsubscribe(created.session.sessionId);
				this.assertCurrentConnection(generation, epoch);
				return { session: this.toSession(created.session, this.sessionArtifacts(created.session.sessionId)), threadId: root.threadId };
			}
			const session = await this.subscribe(this.toSession(created.session, this.sessionArtifacts(created.session.sessionId)));
			this.assertCurrentConnection(generation, epoch);
			if (!session.chats.get().some(candidate => candidate.threadId === root.threadId && candidate.isArchived.get() === false)) {
				throw new Error(localize('sessions.create.noActiveChat', 'The new session has no active chat.'));
			}
			// First-Turn defaults belong to ChatService; the catalog only reports durable facts.
			return { session, threadId: root.threadId };
		} catch (error) {
			// Hydration can race a root's removal or archival after atomic creation.
			// Every failed preparation releases its lease while retaining the durable Session for retry.
			if (generation === this.appServer.connectionGeneration && epoch === this.connectionEpoch) await this.unsubscribe(created.session.sessionId);
			throw error;
		}
	}

	async setModel(model: ModelRef): Promise<void> {
		await this.modelApi.setModel({ commandId: commandId('model'), model });
	}

	async archiveSession(session: ISession, reason?: SessionArchiveReason): Promise<ISession> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await this.sessionApi.archive({
			commandId: commandId('archive-session'),
			sessionId: session.sessionId,
			...(reason === undefined ? {} : { reason }),
		});
		this.assertCurrentConnection(generation, epoch);
		await this.unsubscribe(session.sessionId);
		this.assertCurrentConnection(generation, epoch);
		return this.toSession(result.session, artifactSource(session), [], session);
	}

	async archiveChat(session: ISession, threadId: ThreadId): Promise<ISession> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await this.sessionApi.archiveThread({
			commandId: commandId('archive-thread'), sessionId: session.sessionId, threadId,
		});
		this.assertCurrentConnection(generation, epoch);
		return this.toSession(result.session, artifactSource(session), [], session, result.agentTree.roots);
	}

	async stop(session: ISession): Promise<ISession> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await this.sessionApi.stop({ commandId: commandId('stop-session'), sessionId: session.sessionId });
		this.assertCurrentConnection(generation, epoch);
		await this.unsubscribe(session.sessionId);
		this.assertCurrentConnection(generation, epoch);
		return this.toSession(result.session, artifactSource(session), [], session);
	}

	async renameSession(session: ISession, title: string): Promise<ISession> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await this.sessionApi.rename({ commandId: commandId('rename-session'), sessionId: session.sessionId, title });
		this.assertCurrentConnection(generation, epoch);
		return this.toSession(result.session, artifactSource(session), [], session, result.agentTree.roots);
	}

	async deleteSession(session: ISession): Promise<void> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		await this.sessionApi.delete({ commandId: commandId('delete-session'), sessionId: session.sessionId });
		this.assertCurrentConnection(generation, epoch);
		await this.unsubscribe(session.sessionId);
	}

	async unarchiveSession(session: ISession): Promise<ISession> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const result = await this.sessionApi.restore({ commandId: commandId('restore-session'), sessionId: session.sessionId });
		this.assertCurrentConnection(generation, epoch);
		return this.toSession(result.session, artifactSource(session), [], session);
	}

	async interrupt(session: ISession, threadId: ThreadId): Promise<void> {
		this.assertNotDisposed();
		const generation = this.appServer.connectionGeneration;
		const epoch = this.connectionEpoch;
		const current = await this.sessionApi.read({ sessionId: session.sessionId });
		this.assertCurrentConnection(generation, epoch);
		const node = findAgentNode(toAgentTree(current.session, current.agentTree.roots), threadId);
		if (!node?.currentTurnId || !canInterrupt(node)) throw new Error(`Running Agent Thread is not available: ${threadId}`);
		await this.turnApi.interrupt({
			commandId: commandId('agent-interrupt'),
			sessionId: session.sessionId,
			threadId,
			turnId: node.currentTurnId,
			expectedSequence: node.threadSequence,
		});
	}

	private assertCurrentConnection(generation: number, epoch: number): void {
		if (this.isDisposed || !this.connectionReady || generation !== this.appServer.connectionGeneration || epoch !== this.connectionEpoch) throw canceled();
	}

	private sessionArtifacts(sessionId: SessionId): IObservable<readonly ISessionArtifact[]> | undefined {
		// This window's document library belongs to the local provider. A remote host
		// must publish its own artifacts instead of inheriting matching local IDs.
		if (this.id !== LOCAL_AGENT_HOST_PROVIDER_ID) return undefined;
		return this.artifactCatalog.observeSessionFiles({ providerId: this.id, accountId: null, sessionId })
			.map(files => this.isDisposed ? [] : agentHostSessionArtifacts(files));
	}

	private toSession(...args: Parameters<typeof toSession>): ISession {
		const session = toSession(...args);
		const previous = args[3];
		const { sessionId } = session;
		const sourceKey = agentHostSessionWorkspaceKey(session.workspace);
		const chats = session.chats.map(chat => {
			const { threadId, workspace } = chat;
			const existing = this.gitBranches.get(threadId);
			if (session.status !== 'active' || chat.status !== 'active' || workspace === null) {
				if (existing?.sessionId === sessionId) this.gitBranches.deleteAndDispose(threadId);
				return chat;
			}
			const gitBranch = existing?.sessionId === sessionId && existing.matches(sourceKey, workspace) ? existing
				: this.gitBranches.set(threadId, new AgentHostSessionGitBranch(sessionId, sourceKey, workspace, this.gitBranchReads, async token => {
					const directory = workspace ?? buildAgentHostChatWorkspace((await raceCancellationError(this.agentConnection.thread.read({
						sessionId, threadId, history: { type: 'latest', turnLimit: 1 },
					}), token)).directory);
					if (!directory || token.isCancellationRequested) return undefined;
					const repositories = await this.agentConnection.localGit.readRepositoryContexts({ sessionId, path: directory.root }, token);
					return { directory, repository: repositories.length === 1 ? repositories[0] : undefined };
				}));
			return { ...chat, gitBranch };
		});
		for (const chat of previous?.chats.get() ?? []) {
			if (this.gitBranches.get(chat.threadId)?.sessionId === sessionId && !chats.some(current => current.threadId === chat.threadId)) {
				this.gitBranches.deleteAndDispose(chat.threadId);
			}
		}
		return createSession({ ...session, providerId: this.id, chats });
	}

	private pruneGitBranches(threads: ReadonlySet<ThreadId>, sessionId?: SessionId): void {
		for (const [threadId, branch] of this.gitBranches) {
			if ((sessionId === undefined || branch.sessionId === sessionId) && !threads.has(threadId)) this.gitBranches.deleteAndDispose(threadId);
		}
	}
}

/** Retains one Git projection per chat while its provider and directory still own it. */
class AgentHostSessionGitBranch extends Disposable implements ISessionGitBranch {
	readonly value = observableValue<SessionGitBranch | undefined>(this, undefined);
	private readonly cancellation = new CancellationTokenSource();
	private directoryKey: string | undefined;
	private repository: GitRepositoryContext | undefined;
	private pending = false;
	private loaded = false;

	constructor(
		readonly sessionId: SessionId,
		private readonly sourceKey: string | undefined,
		workspace: ISessionWorkspace | undefined,
		private readonly queue: TaskQueue,
		private readonly read: (token: CancellationToken) => Promise<{ readonly directory: ISessionWorkspace; readonly repository: GitRepositoryContext | undefined; } | undefined>,
	) {
		super();
		this.directoryKey = agentHostSessionWorkspaceKey(workspace);
		this._register(toDisposable(() => this.cancellation.dispose(true)));
	}

	matches(sourceKey: string | undefined, workspace: ISessionWorkspace | undefined): boolean {
		return this.sourceKey === sourceKey && (workspace === undefined || agentHostSessionWorkspaceKey(workspace) === this.directoryKey);
	}

	resolve(options?: { readonly allowHistoryRead?: true; }): void {
		// A catalog-only row may not know its actual Thread worktree. Keep
		// viewport prefetch from reading history to discover that directory.
		if (this.isDisposed || this.loaded || this.pending || (this.directoryKey === undefined && !options?.allowHistoryRead)) return;
		this.pending = true;
		const token = this.cancellation.token;
		void this.queue.scheduleSkipIfCleared(async () => {
			if (token.isCancellationRequested) return;
			const result = await this.read(token);
			if (token.isCancellationRequested) return;
			this.loaded = true;
			this.directoryKey = agentHostSessionWorkspaceKey(result?.directory);
			this.repository = result?.repository;
			this.publishBranch();
		}).catch(() => { /* An unavailable host can retry when the row becomes visible again. */ })
			.finally(() => { this.pending = false; });
	}

	updateHead(repositoryId: string, type: string, name: string | undefined): void {
		const repository = this.repository;
		if (repository?.id !== repositoryId || (repository.head.type === type && repository.head.name === (name ?? ''))) return;
		this.repository = { ...repository, head: { type, name: name ?? '' } };
		if (type === 'detached' && repository.targetBranch === undefined) {
			this.loaded = false;
			this.resolve();
		}
		this.publishBranch();
	}

	private publishBranch(): void {
		const repository = this.repository;
		const head = repository?.head;
		this.value.set((head?.type === 'branch' || head?.type === 'unborn') && head.name ? { kind: 'current', name: head.name }
			: head?.type === 'detached' && repository?.targetBranch ? { kind: 'target', name: repository.targetBranch } : undefined);
	}

	override dispose(): void {
		super.dispose();
		this.value.set(undefined);
	}
}

function connectionStatus(state: AppServerConnectionState): 'connecting' | 'connected' | 'disconnected' {
	if (state === 'ready') { return 'connected'; }
	if (state === 'starting' || state === 'initializing' || state === 'restarting') { return 'connecting'; }
	return 'disconnected';
}

function toSession(session: AgentSession, artifacts: IObservable<readonly ISessionArtifact[]> | undefined, threads: readonly ThreadSubscription[] = [], previous?: ISession, agentTree?: readonly AgentExecutionNode[]) {
	const byId = new Map(threads.map(entry => [entry.thread.threadId, entry]));
	const workspace = buildAgentHostSessionWorkspace(session.executionTarget);
	const directoryChanged = previous?.workspace.get()?.authorityId !== workspace?.authorityId || previous?.workspace.get()?.root !== workspace?.root;
	return {
		application: getSessionApplication('ash'),
		memoryNamespace: session.access === 'profile' ? 'chat' : 'code',
		sessionId: session.sessionId,
		...(session.source ? { source: session.source } : {}),
		title: session.title || localize('chat.title.new', 'New Chat'),
		status: session.status,
		workspace,
		fileFolders: directoryChanged ? undefined : previous?.fileFolders.get(),
		model: session.model,
		management: { ...session.manager },
		artifacts,
		nextApprovalMode: previous?.nextApprovalMode.get() ?? 'manual',
		chats: session.threads.map(thread => {
			const snapshot = byId.get(thread.threadId);
			const detail = snapshot?.thread;
			const lastChoice = detail && findLast(detail.turns, turn => turn.kind === 'coding');
			const prior = previous?.getChat(thread.threadId);
			const stored = chatComposer(prior);
			return {
				threadId: thread.threadId,
				agentId: detail?.agentId ?? prior?.mode.get()?.id,
				modelRef: detail ? (lastChoice?.modelRouting ? undefined : lastChoice?.model ?? undefined) : stored?.ownModelRef,
				permissionLevel: detail ? lastChoice?.approvalMode : stored?.ownPermission,
				createdAt: thread.createdAtUnixMs === undefined ? undefined : new Date(thread.createdAtUnixMs),
				updatedAt: thread.lastActivityAtUnixMs === undefined ? undefined : new Date(thread.lastActivityAtUnixMs),
				workspace: snapshot ? buildAgentHostChatWorkspace(snapshot.directory ?? null) : directoryChanged ? undefined : prior?.ownWorkspace.get(),
				origin: thread.origin?.type === 'rewind' ? { ...thread.origin, parentSequence: detail?.sequence ?? 0 }
					: thread.origin?.type === 'sideChat' ? thread.origin : thread.parentThreadId || thread.forkedFromId
						? { type: 'fork' as const, parentThreadId: thread.parentThreadId ?? thread.forkedFromId!, parentSequence: detail?.sequence ?? 0 }
						: { type: 'root' as const },
				status: thread.status,
				recap: thread.recap ?? undefined,
				title: detail?.title || thread.title || localize('chat.title.new', 'New Chat'),
				management: thread.manager ? { ...thread.manager } : undefined,
				executionStatus: detail ? executionStatus(detail.turns.at(-1)?.status) : prior?.executionStatus.get() ?? 'idle',
			};
		}),
		agentTree: session.status === 'active' ? (agentTree ? toAgentTree(session, agentTree) : previous?.agentTree.get()) : undefined,
	} satisfies Parameters<typeof createSession>[0];
}

function toAgentTree(session: AgentSession, roots: readonly AgentExecutionNode[]): AgentTreeNode[] {
	// Execution can retain a completed or interrupted turn after the catalog archives its chat.
	const archived = new Set(session.threads.filter(thread => thread.status === 'archived').map(thread => thread.threadId));
	return roots.map(node => toAgentTreeNode(node, archived));
}

function toAgentTreeNode(node: AgentExecutionNode, archived: ReadonlySet<ThreadId>): AgentTreeNode {
	return {
		threadId: node.threadId,
		threadSequence: node.threadSequence,
		title: node.title,
		origin: node.origin?.type === 'agentSpawn' ? node.origin
			: node.parentThreadId || node.forkedFromId
				? { type: 'fork', parentThreadId: node.parentThreadId ?? node.forkedFromId!, parentSequence: node.threadSequence }
				: { type: 'root' },
		membershipStatus: archived.has(node.threadId) ? 'archived' : 'active',
		executionStatus: node.executionStatus,
		...(node.currentTurnId ? { currentTurnId: node.currentTurnId } : {}),
		...(node.waitingReason ? { waitingReason: node.waitingReason } : {}),
		...(node.goal ? { goal: { ...node.goal } } : {}),
		usage: { inputTokens: node.usage.inputTokens.reported, outputTokens: node.usage.outputTokens.reported },
		...(node.role ? { role: { name: node.role.name, selectionReason: node.role.selectionReason } } : {}),
		...(node.result ? { result: { status: node.result.status, summary: node.result.summary } } : {}),
		joins: (node.joins ?? []).map(join => ({ status: join.status })),
		children: (node.children ?? []).map(child => toAgentTreeNode(child, archived)),
	};
}

function executionStatus(status: TurnStatus | undefined): AgentThreadExecutionStatus {
	switch (status) {
		case 'created': return 'queued';
		case 'running':
		case 'cancelling': return 'running';
		case 'waitingForApproval':
		case 'waitingForUserInput':
		case 'waitingForCapability': return 'waiting';
		case 'completed': return 'completed';
		case 'failed': return 'failed';
		case 'interrupted': return 'cancelled';
		case undefined: return 'idle';
	}
}

function canInterrupt(node: AgentTreeNode): boolean {
	return node.membershipStatus === 'active' && (node.executionStatus === 'queued' || node.executionStatus === 'running' || node.executionStatus === 'waiting');
}

function commandId(kind: string): string { return `desktop-${kind}-${generateUuid()}`; }
