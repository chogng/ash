import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISessionsRecentWorkspacesService } from './sessionsRecentWorkspacesService.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { findAgentRoleDefinition, type AgentRoleDefinition, type SessionCatalogCursor, type SessionArchiveReason } from '../../../../platform/agentHost/common/agent.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IProjectService, projectFolders, type Project } from '../../../../platform/projects/common/projectService.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ITeamsManagementService } from '../../../services/teams/common/teamsManagement.js';
import { agentBotRole, agentRoleKey, chatAgentForRole, type AgentBot, type ProjectMemberBot, type RoleBot } from '../common/agentBot.js';
import type { TeamMember } from '../../../services/teams/common/team.js';
import { parseEnvFile } from '../../../../base/common/envfile.js';
import { raceCancellationError, runWhenGlobalIdle } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource, throwIfCancelled } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { createUuid } from '../../../../base/common/uuid.js';
import { observableValue } from '../../../../base/common/observable.js';
import {
	parseSessionIdentity,
	sessionIdentity,
	sessionWorkspaceUri,
	threadIdentity,
	type IActiveSessionThread,
	type ISession,
	type IUntitledChatSession,
	type ModelRef,
	type SessionId,
	type SessionManagementInfo,
	type ThreadId,
} from '../../../services/sessions/common/session.js';
import { type SessionExecutionTarget, type SessionWorkspaceSelection, selectionFromResource } from '../../../services/sessions/common/workspaceSelection.js';
import type { ISessionsManagementService, IThreadRequestHandler, SessionsManagementState } from '../common/sessionsManagement.js';
import type { ISessionCreateOptions, ISessionsProvider } from '../common/sessionsProvider.js';
import type { ChatAgent, TaskSlashCommandName, Thread } from '../../../services/chat/common/chatService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../common/agentHostSessionsProvider.js';
import type { UntitledSessionWorkspace } from '../common/sessionsManagement.js';
import { localize } from '../../../../nls.js';
import { writePendingCreationKind } from '../common/newChatDraftState.js';
import { ISessionsProvidersService } from './sessionsProvidersService.js';
import { backendSession, projectSession } from '../common/sessionIdentity.js';

/** Keeps the rendered Session list and drafts; App Server owns durable Session data. */
export class SessionsManagementService extends Disposable implements ISessionsManagementService {
	private readonly _onDidChange = this._register(new Emitter<void>());
	// A late page may still contain an identity removed after that read began.
	private readonly removedFromGeneration = new Map<SessionId, 'unlisted' | 'deleted'>();
	private readonly byId = new Map<SessionId, ISession>();
	private snapshot: readonly ISession[] | undefined;
	private get _sessions(): readonly ISession[] { return this.snapshot ??= Array.from(this.byId.values()); }
	private set _sessions(sessions: readonly ISession[]) {
		this.byId.clear();
		for (const session of sessions) this.byId.set(session.sessionId, session);
		this.snapshot = undefined;
	}
	private readonly pages = new Map<ISessionsProvider, { active?: SessionCatalogCursor; archived?: SessionCatalogCursor | null; }>();
	private readonly idleHydrations = this._register(new DisposableMap<SessionId, DisposableStore>());
	private readonly pendingPages = new Map<boolean, Promise<void>>();
	private notificationPending = false;
	private _primaryCatalogReady = false;
	private _active: IActiveSessionThread | undefined;
	private _untitledSessions: readonly IUntitledChatSession[] = [];
	// The live choice stays on the draft. Remember only the environments it left.
	private readonly inactiveDraftWorkspaces = new Map<string, Map<string, UntitledSessionWorkspace>>();
	private _activeUntitledSessionId: string | undefined;
	private _state: SessionsManagementState = 'loading';
	private _error: string | undefined;
	private initializePromise: Promise<void> | undefined;
	private catalogGeneration = 0;
	private selectionRevision = 0;
	private pendingCreations = 0;
	// A draft keeps its creation result until graduation, including retries after first-send failure.
	private readonly materializations = new Map<string, {
		readonly promise: Promise<IActiveSessionThread>;
		readonly cancellation: CancellationTokenSource;
		readonly deferCatalog: boolean;
		prepared?: IActiveSessionThread;
		waiters: number;
		settled: boolean;
	}>();
	private readonly pendingRefreshes = new Set<SessionId>();
	private readonly pendingDetailRefreshes = new Set<SessionId>();
	private readonly refreshes = new Map<SessionId, Promise<void>>();
	private readonly archives = observableValue<ReadonlyMap<SessionId, Promise<void>>>(this, new Map());
	readonly pendingArchives = this.archives.map<ReadonlySet<SessionId>>(archives => new Set(archives.keys()));
	private readonly hydrating = new Map<SessionId, Promise<void>>();
	private readonly threadRequestHandlers = new Set<IThreadRequestHandler>();

	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidDeleteSession = this._register(new Emitter<SessionId>());
	readonly onDidDeleteSession = this._onDidDeleteSession.event;
	readonly materializedSessions = observableValue<ReadonlyMap<string, { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly sideThread?: true; }>>(this, new Map());

	private readonly providerListeners = new Map<ISessionsProvider, DisposableStore>();

	constructor(
		private readonly defaultProviderId: string,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@IStorageService private readonly storage?: IStorageService,
		@IAgentConnection private readonly localHost?: IAgentConnection,
		@ISecretStorageService private readonly windowSecrets?: ISecretStorageService,
		@IProjectService private readonly projects?: IProjectService,
		@ITeamsManagementService private readonly teams?: ITeamsManagementService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspaces?: ISessionsRecentWorkspacesService,
	) {
		super();
		this._register(toDisposable(() => {
			for (const entry of this.materializations.values()) entry.cancellation.dispose(true);
			this.materializations.clear();
			this.inactiveDraftWorkspaces.clear();
			this.threadRequestHandlers.clear();
		}));
		for (const entry of this.availableProviders()) this.observeProvider(entry);
		this._register(providers.onDidChangeProviders(({ added, removed }) => {
			if (this.isDisposed) return;
			const pendingArchives = new Map(this.archives.get());
			for (const entry of removed) {
				this.providerListeners.get(entry)?.dispose();
				this.providerListeners.delete(entry);
				for (const pending of [this.pendingRefreshes, this.pendingDetailRefreshes]) {
					for (const sessionId of pending) {
						if (parseSessionIdentity(sessionId, this.defaultProviderId).providerId === entry.id) {
							pending.delete(sessionId);
						}
					}
				}
				for (const sessionId of pendingArchives.keys()) {
					if (parseSessionIdentity(sessionId, this.defaultProviderId).providerId === entry.id) pendingArchives.delete(sessionId);
				}
				this._sessions = this._sessions.filter(session => (session.providerId ?? this.defaultProviderId) !== entry.id);
				if (this._active && (this._active.session.providerId ?? this.defaultProviderId) === entry.id) this._active = undefined;
			}
			if (pendingArchives.size !== this.archives.get().size) this.archives.set(pendingArchives, undefined);
			for (const entry of added) this.observeProvider(entry);
			if (this.initializePromise) this.initializePromise = this.loadSessions();
			else this._onDidChange.fire();
		}));
		this._register(toDisposable(() => { for (const listeners of this.providerListeners.values()) listeners.dispose(); this.providerListeners.clear(); }));
	}

	private availableProviders(): readonly ISessionsProvider[] {
		const providers = this.providers.getProviders();
		const primary = providers.findIndex(provider => provider.id === this.defaultProviderId);
		if (primary > 0) {
			providers.unshift(...providers.splice(primary, 1));
		}
		return providers;
	}

	private observeProvider(provider: ISessionsProvider): void {
		if (this.providerListeners.has(provider)) return;
		const listeners = new DisposableStore();
		this.providerListeners.set(provider, listeners);
		listeners.add(provider.onDidChangeCatalog(() => {
			if (this.initializePromise) this.initializePromise = this.loadSessions();
		}));
		listeners.add(provider.onDidChangeSession(({ sessionId, detailChanged }) => {
			const identity = sessionIdentity(provider.id, sessionId, this.defaultProviderId);
			this.pendingRefreshes.add(identity);
			if (detailChanged) this.pendingDetailRefreshes.add(identity);
			if (this._state !== 'loading') this.scheduleRefresh(identity);
		}));
		if (provider.onDidDeleteSession) listeners.add(provider.onDidDeleteSession(id => {
			const sessionId = sessionIdentity(provider.id, id, this.defaultProviderId);
			if (this.byId.get(sessionId)?.agentTree) void this.unsubscribe(sessionId).catch(error => this.setError(error));
			this.acceptSessionDeletion(sessionId);
		}));
		if (provider.connectionStatus) listeners.add(provider.connectionStatus.onDidChange(status => {
			if (!this.initializePromise) return;
			if (provider.id === this.defaultProviderId && status !== 'connected') this._primaryCatalogReady = false;
			if (status !== 'connected' && this.availableProviders().every(provider => provider.connectionStatus?.get() !== 'connected')) {
				this._state = status === 'connecting' ? 'loading' : 'error';
				this._error = status === 'disconnected' ? localize('sessions.connection.disconnected', 'The session host is disconnected. Reconnect to load your sessions.') : undefined;
			}
			this._onDidChange.fire();
		}));
	}

	private owner(sessionId: SessionId): ISessionsProvider {
		const { providerId } = parseSessionIdentity(sessionId, this.defaultProviderId);
		return this.requireProvider(providerId);
	}

	private requireProvider(providerId: string): ISessionsProvider {
		const provider = this.providers.getProvider(providerId);
		if (!provider) throw new Error(localize('sessions.provider.unavailable', 'The session host is unavailable: {0}', providerId));
		return provider;
	}

	private assertCurrentProvider(provider: ISessionsProvider): void {
		if (this.isDisposed || this.providers.getProvider(provider.id) !== provider) {
			throw canceled();
		}
	}

	private project(session: ISession, provider: ISessionsProvider): ISession {
		const projected = projectSession(session, provider.id, provider.label, this.defaultProviderId);
		const workspace = projected.workspace;
		if (provider.id !== LOCAL_AGENT_HOST_PROVIDER_ID || workspace?.authorityId !== 'local' || workspace.runtime
			|| this.storage?.get(this.sessionFolderKey(projected.sessionId), StorageScope.PROFILE) !== workspace.root) return projected;
		return {
			...projected, workspace: null, privateWorkspace: workspace,
			chats: projected.chats.map(chat => chat.workspace?.authorityId === 'local' && !chat.workspace.runtime
				? { ...chat, privateWorkspace: chat.workspace, workspace: null } : chat),
		};
	}

	async readCatalog(sessionId: SessionId, previous?: ISession): Promise<ISession | undefined> {
		const provider = this.owner(sessionId);
		const result = await provider.readCatalog(parseSessionIdentity(sessionId, this.defaultProviderId).backendSessionId, previous && backendSession(previous, this.defaultProviderId));
		this.assertCurrentProvider(provider);
		return result && this.project(result, provider);
	}

	private async subscribe(session: ISession): Promise<ISession> {
		const provider = this.owner(session.sessionId);
		const result = await provider.subscribe(backendSession(session, this.defaultProviderId));
		this.assertCurrentProvider(provider);
		return this.project(result, provider);
	}

	private unsubscribe(sessionId: SessionId): Promise<void> {
		return this.owner(sessionId).unsubscribe(parseSessionIdentity(sessionId, this.defaultProviderId).backendSessionId);
	}

	private creationProvider(workspace?: SessionWorkspaceSelection, providerId?: string): ISessionsProvider {
		if (providerId) {
			return this.requireProvider(providerId);
		}
		if (workspace?.type === 'ssh') {
			const provider = this.availableProviders().find(provider => { const selected = provider.currentWorkspace(); return selected.type === 'ssh' && selected.host === workspace.host && selected.root === workspace.root; });
			if (!provider) throw new Error(localize('sessions.provider.unavailable', 'The session host is unavailable: {0}', workspace.host));
			return provider;
		}
		return this.activeUntitledSession?.providerId ? this.creationProvider(undefined, this.activeUntitledSession.providerId)
			: this._active ? this.owner(this._active.session.sessionId) : this.requireProvider(this.defaultProviderId);
	}

	get sessions(): readonly ISession[] { return this._sessions; }
	get primaryCatalogReady(): boolean { return this._primaryCatalogReady; }
	get navigationRevision(): number { return this.selectionRevision; }
	get active(): IActiveSessionThread | undefined { return this._active; }
	get untitledSessions(): readonly IUntitledChatSession[] { return this._untitledSessions; }
	get activeUntitledSession(): IUntitledChatSession | undefined { return this._untitledSessions.find(session => session.untitledSessionId === this._activeUntitledSessionId); }
	get state(): SessionsManagementState { return this._state; }
	get error(): string | undefined { return this._error; }

	initialize(): Promise<void> {
		if (!this.initializePromise || this._state === 'error') this.initializePromise = this.loadSessions();
		return this.initializePromise;
	}

	refresh(): Promise<void> {
		this.initializePromise = this.loadSessions();
		return this.initializePromise;
	}


	public whenDirectoriesReady(signal?: AbortSignal, sessionIds?: readonly SessionId[]): Promise<void> {
		if (this.isDisposed || signal?.aborted) { return Promise.reject(canceled()); }
		const ready = (async () => {
			await this.initialize();
			if (this.isDisposed || signal?.aborted) { throw canceled(); }
			if (this._state === 'error') { throw new Error(this._error); }
			const generation = this.catalogGeneration;
			if (sessionIds) await this.resolveSessions(sessionIds);
			const requested = sessionIds ? new Set(sessionIds) : undefined;
			await Promise.all(this._sessions.filter(session => session.status === 'active' && (!requested || requested.has(session.sessionId)))
				.map(session => this.hydrateSession(session.sessionId)));
			if (this.isDisposed || generation !== this.catalogGeneration) { throw canceled(); }
		})();
		return signal ? raceCancellationError(ready, signal) : ready;
	}

	listAgents(providerId?: string): Promise<readonly ChatAgent[]> {
		return this.creationProvider(undefined, providerId).listAgents();
	}

	async listAgentBots(target: { readonly projectId?: string; readonly sessionId?: string; readonly providerId?: string; }): Promise<readonly AgentBot[]> {
		const provider = target.sessionId ? this.owner(target.sessionId) : this.creationProvider(undefined, target.providerId);
		const [catalog, members] = await Promise.all([
			provider.readRoleCatalog?.().catch(error => {
				if (error instanceof AppServerRemoteError && error.errorName === 'PermissionRequired') return undefined;
				throw error;
			}),
			provider.id === this.defaultProviderId ? this.listProjectMembers(target) : [],
		]);
		if (!catalog) {
			const agents = await provider.listAgents();
			this.assertCurrentProvider(provider);
			return [...members.filter(({ member }) => member.role.type === 'default'), ...agents.map(({ name, sourceId, description }): RoleBot => ({
				kind: 'role', role: { type: 'exact', name, source: { type: 'directory', id: sourceId } }, description,
			}))];
		}
		this.assertCurrentProvider(provider);
		const definitions = catalog.agents;
		const availableMembers = members.flatMap(bot => {
			if (bot.member.role.type === 'default') return [bot];
			const role = findAgentRoleDefinition(bot.member.role, definitions);
			return role?.launch === 'any' ? [{ ...bot, requiredSkills: role.requiredSkills }] : [];
		});
		const memberRoles = new Set(availableMembers.map(bot => agentRoleKey(agentBotRole(bot))));
		return [...availableMembers, ...definitions.flatMap(definition => this.listedRoleBot(definition, memberRoles))];
	}

	private listedRoleBot({ name, source, description, launch, requiredSkills }: AgentRoleDefinition, memberRoles: ReadonlySet<string>): readonly RoleBot[] {
		const role = { type: 'exact', name, source } as const;
		return launch === 'any' && !memberRoles.has(agentRoleKey(role))
			? [{ kind: 'role', role, description, requiredSkills }] : [];
	}

	private async listProjectMembers(target: { readonly projectId?: string; readonly sessionId?: string; }): Promise<readonly ProjectMemberBot[]> {
		if (!this.projects || (!target.projectId && !target.sessionId)) return [];
		const candidates = await (target.projectId ? this.projects.read(target.projectId).then(project => [project])
			: this.projects.list().then(projects => Promise.all(projects.filter(project => !project.archived && project.sessionCount)
				.map(project => this.projects!.read(project.id))))).catch(error => {
					// Some renderer connections can run Code tasks without access to the Project catalog.
					if (error instanceof Error && error.cause instanceof AppServerRemoteError && error.cause.errorName === 'PermissionRequired') return [];
					throw error;
				});
		const eligible = candidates.filter(project => !project.archived && (!target.sessionId || project.sessionIds.includes(target.sessionId)));
		const rosters = await Promise.all(eligible.map(async (project): Promise<readonly ProjectMemberBot[]> => {
			const team = project.defaultTeamId && await this.teams?.read(project.defaultTeamId);
			return team && team.status === 'active'
				? team.members.map(member => ({ kind: 'member', projectId: project.id, projectName: project.name, member })) : [];
		}));
		return rosters.flat();
	}

	registerThreadRequestHandler(handler: IThreadRequestHandler): IDisposable {
		this.assertNotDisposed();
		this.threadRequestHandlers.add(handler);
		return toDisposable(() => this.threadRequestHandlers.delete(handler));
	}

	getThreadRequestHandler(thread: Thread): IThreadRequestHandler | undefined {
		return Array.from(this.threadRequestHandlers).find(handler => handler.ownsThread(thread));
	}

	async openThread(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		const revision = ++this.selectionRevision;
		await this.prepareThread(sessionId, threadId);
		// Loading a conversation may finish after another explicit navigation choice.
		if (revision === this.selectionRevision) this.selectThread(sessionId, threadId);
	}

	async prepareThread(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		await this.initialize();
		this.assertNotDisposed();
		const generation = this.catalogGeneration;
		let listed = this.byId.get(sessionId);
		if (!listed?.chats.some(chat => chat.threadId === threadId && chat.status === 'active')) {
			listed = await this.readCatalog(sessionId);
		}
		if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
		if (this.removedFromGeneration.has(sessionId) || !listed || listed.sessionId !== sessionId || listed.status !== 'active') throw new Error(`Session is not available: ${sessionId}`);
		if (!listed.chats.some(chat => chat.threadId === threadId && chat.status === 'active')) throw new Error(`Active Session Thread is not available: ${threadId}`);
		this.replaceSession(listed);
		await this.hydrateSession(sessionId);
		if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
	}

	selectThread(sessionId: SessionId, threadId: ThreadId): void {
		this.selectionRevision++;
		const session = this.byId.get(sessionId);
		const thread = session?.chats.find(candidate => candidate.threadId === threadId && candidate.status === 'active');
		if (!session || !thread || session.status !== 'active') throw new Error(`Active Session Thread is not available: ${threadId}`);
		if (this._active?.session.sessionId === sessionId && this._active.threadId === threadId && this._activeUntitledSessionId === undefined) return;
		this._active = { session, threadId };
		this._activeUntitledSessionId = undefined;
		this._error = undefined;
		this._onDidChange.fire();
		if (!session.agentTree) void this.hydrateSession(sessionId, 'afterNavigation').catch(error => this.setError(error));
	}

	async interruptThread(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		const session = this.activeSession(sessionId);
		if (!session) throw new Error(`Active Session is not available: ${sessionId}`);
		await this.owner(sessionId).interrupt(backendSession(session, this.defaultProviderId), parseSessionIdentity(threadId, this.defaultProviderId).backendSessionId);
	}

	createUntitledSession(title?: string, workspace?: SessionWorkspaceSelection, providerId?: string, activate = true, forkSource?: IUntitledChatSession['forkSource'], options?: Parameters<ISessionsManagementService['createUntitledSession']>[5]): IUntitledChatSession {
		const provider = this.creationProvider(workspace, providerId);
		if (!workspace) {
			const current = provider.currentWorkspace();
			workspace = this.ensureSessionFolder && provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && !forkSource
				&& (current.type === 'current' || current.type === 'local')
				? { type: 'current' } : (activate && !forkSource ? this.recentWorkspaces?.getSelected(provider.id, current) : undefined) ?? current;
		}
		const session: IUntitledChatSession = {
			untitledSessionId: createUuid(),
			providerId: provider.id,
			title: title ?? localize('chat.title.new', 'New Chat'),
			model: undefined,
			agent: undefined,
			workspace,
			...(options?.mode ? { mode: options.mode } : {}),
			...(options?.projectId ? { projectId: options.projectId } : {}),
			...(title === undefined ? { automaticTitle: true } : {}),
			...(forkSource ? { forkSource } : {}),
			...(options?.devContainer ? { devContainer: true } : {}),
		};
		this._untitledSessions = [session, ...this._untitledSessions];
		if (activate) {
			this.selectionRevision++;
			this._activeUntitledSessionId = session.untitledSessionId;
			this._error = undefined;
		}
		this._onDidChange.fire();
		return session;
	}

	async resolveNewSessionTarget(): ReturnType<ISessionsManagementService['resolveNewSessionTarget']> {
		const draft = this.activeUntitledSession;
		const session = draft ? undefined : this.active?.session;
		const providerId = draft?.providerId ?? session?.providerId ?? this.defaultProviderId;
		const provider = this.providers.getProvider(providerId);
		if (provider && this.isAvailableForNewSession(provider)) {
			// Use the Session's creation workspace, which can differ from its chat's managed worktree.
			const workspace = session?.workspace;
			const runtime = workspace?.runtime;
			const source = runtime?.providerId === 'ash.dev-containers'
				? { authorityId: runtime.hostAuthority ?? 'local', root: runtime.workspace }
				: workspace && !runtime ? workspace : undefined;
			let target = draft?.workspace ?? (source ? selectionFromResource(sessionWorkspaceUri(source)) : undefined);
			const devContainer = draft?.devContainer === true || runtime?.providerId === 'ash.dev-containers';
			let project: Project | undefined;
			if (providerId === LOCAL_AGENT_HOST_PROVIDER_ID) {
				if (draft?.projectId) {
					project = await this.projects?.read(draft.projectId).catch(() => undefined);
				} else if (session) {
					project = await this.findSessionProject(session.sessionId);
				}
			}
			const projectId = project?.id ?? draft?.projectId;
			if ((!projectId || project && !projectFolders(project).length && !project.primaryFolder) && this.ensureSessionFolder && providerId === LOCAL_AGENT_HOST_PROVIDER_ID && !devContainer
				&& (!target || target.type === 'local' || target.type === 'current')) {
				return { providerId, workspace: { type: 'current' }, projectId };
			}
			const primaryFolder = project && !project.archived ? project.primaryFolder ?? projectFolders(project)[0] : undefined;
			if (primaryFolder && (!target || target.type === 'current' || target.type === 'local')) {
				target = selectionFromResource(primaryFolder);
			}
			// An incomplete Project draft must wait for its own folder instead of using a host default.
			if (draft?.projectId && target?.type === 'current') {
				return { providerId, workspace: target, projectId: draft.projectId };
			}
			if (target && target.type !== 'current' && await this.canReuseWorkspace(provider, target, devContainer)
				&& this.isAvailableForNewSession(provider)) {
				return { providerId, workspace: target, ...(devContainer ? { devContainer: true } : {}), ...(projectId ? { projectId } : {}) };
			}
			if (primaryFolder && target?.type === 'local' && this.isAvailableForNewSession(provider)) {
				// A project default can require a fresh trust grant at creation.
				return { providerId, workspace: target, projectId };
			}
		}
		const fallback = provider && this.isAvailableForNewSession(provider) ? provider : this.requireProvider(this.defaultProviderId);
		if (!this.isAvailableForNewSession(fallback)) return { providerId: this.defaultProviderId, workspace: { type: 'current' } };
		const current = fallback.currentWorkspace();
		const recent = this.recentWorkspaces?.getSelected(fallback.id, current);
		for (const target of [recent, current]) {
			if (target && target.type !== 'current' && await this.canReuseWorkspace(fallback, target)
				&& this.isAvailableForNewSession(fallback)) {
				return { providerId: fallback.id, workspace: target };
			}
		}
		return { providerId: this.isAvailableForNewSession(fallback) ? fallback.id : this.defaultProviderId, workspace: { type: 'current' } };
	}

	/** Only desktop Agent windows can allocate a local directory outside a project. */
	ensureSessionFolder?: (id: string, title?: string) => Promise<string>;

	get hasDefaultSessionFolder(): boolean { return !!this.ensureSessionFolder; }

	private sessionFolderKey(id: SessionId): string {
		return 'sessions.chatFolder.' + id;
	}

	private async findSessionProject(sessionId: SessionId): Promise<Project | undefined> {
		if (!this.projects) return undefined;
		try {
			const projects = await this.projects.list();
			const members = await Promise.all(projects.filter(project => !project.archived && project.sessionCount > 0
				&& (project.sessionIds?.includes(sessionId) ?? true))
				.map(project => this.projects!.read(project.id)));
			return members.find(project => !project.archived && project.sessionIds.includes(sessionId));
		} catch {
			// The execution target can still seed the picker while Projects reconnects.
			return undefined;
		}
	}

	private isAvailableForNewSession(provider: ISessionsProvider): boolean {
		return this.providers.getProvider(provider.id) === provider
			&& (!provider.connectionStatus || provider.connectionStatus.get() === 'connected');
	}

	private async canReuseWorkspace(provider: ISessionsProvider, workspace: Exclude<SessionWorkspaceSelection, { type: 'current'; }>, devContainer = false): Promise<boolean> {
		const targets = workspace.type === 'multiple' ? workspace.folders.map(folder => folder.target) : [workspace];
		const check = async (target: SessionExecutionTarget): Promise<boolean> =>
			target.type !== 'provider' && (await provider.canReuseWorkspace?.(target, devContainer).catch(() => false) ?? !devContainer);
		return (await Promise.all(targets.map(check))).every(Boolean);
	}

	selectUntitledSession(untitledSessionId: string): void {
		this.selectionRevision++;
		if (!this._untitledSessions.some(session => session.untitledSessionId === untitledSessionId)) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		if (this._activeUntitledSessionId === untitledSessionId) return;
		this._activeUntitledSessionId = untitledSessionId;
		this._error = undefined;
		this._onDidChange.fire();
	}

	restoreUntitledSession(session: IUntitledChatSession): void {
		// Older nested drafts can contain an Agent choice the fork never used.
		if (session.forkSource && session.agent) {
			session = { ...session, agent: undefined };
		}
		this._untitledSessions = [session, ...this._untitledSessions.filter(candidate => candidate.untitledSessionId !== session.untitledSessionId)];
		this._onDidChange.fire();
		if (session.forkSource) {
			void this.hydrateSession(session.forkSource.sessionId).catch(() => {
				// Keep the draft usable if its Agent metadata cannot be loaded. Sending validates the source.
			});
		}
	}

	discardUntitledSession(untitledSessionId: string, options?: { readonly onlyIfParked: true; }): void {
		if (options?.onlyIfParked && (this._activeUntitledSessionId === untitledSessionId || this.materializations.has(untitledSessionId))) {
			return;
		}
		const sessions = this._untitledSessions.filter(session => session.untitledSessionId !== untitledSessionId);
		if (sessions.length === this._untitledSessions.length) return;
		this.materializations.get(untitledSessionId)?.cancellation.cancel();
		this.materializations.delete(untitledSessionId);
		this.inactiveDraftWorkspaces.delete(untitledSessionId);
		this._untitledSessions = sessions;
		if (this._activeUntitledSessionId === untitledSessionId) {
			this.selectionRevision++;
			this._activeUntitledSessionId = sessions[0]?.untitledSessionId;
		}
		// Removing a parked composer must not activate a different background draft.
		if (!options?.onlyIfParked) this.restoreSelection();
		this._onDidChange.fire();
	}

	setUntitledSessionModel(untitledSessionId: string, model: ModelRef | undefined, effort?: IUntitledChatSession['reasoningEffortSelection']): void {
		const current = this._untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		if (current.modelSelectionKind === 'manual' && sameModel(current.model, model) && current.reasoningEffortSelection === effort) return;
		this._untitledSessions = this._untitledSessions.map(session => session.untitledSessionId === untitledSessionId ? { ...session, model, modelSelectionKind: 'manual' as const, reasoningEffortSelection: effort } : session);
		this._onDidChange.fire();
	}

	setUntitledSessionDefaultModel(untitledSessionId: string, model: ModelRef | undefined, defaults: NonNullable<IUntitledChatSession['modelDefaults']>, unavailableModel?: ModelRef): void {
		const current = this._untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) return;
		if (unavailableModel) {
			if (current.modelSelectionKind === 'manual' || !sameModel(current.model, unavailableModel) || current.modelDefaults?.workspace !== defaults.workspace) return;
		} else if (current.modelDefaults?.workspace === defaults.workspace) return;
		const selected = current.modelSelectionKind === 'manual' ? current.model : model;
		const reasoningEffortSelection = sameModel(current.model, selected) ? current.reasoningEffortSelection : undefined;
		this._untitledSessions = this._untitledSessions.map(session => session === current
			? { ...session, model: selected, modelDefaults: defaults, reasoningEffortSelection }
			: session);
		this._onDidChange.fire();
	}

	setUntitledSessionReasoningEffort(untitledSessionId: string, effort: NonNullable<IUntitledChatSession['reasoningEffortSelection']> | null): void {
		const current = this._untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		if (current.reasoningEffortSelection === effort) return;
		this._untitledSessions = this._untitledSessions.map(session => session === current ? { ...session, reasoningEffortSelection: effort } : session);
		this._onDidChange.fire();
	}

	setUntitledSessionAgent(untitledSessionId: string, agent: ChatAgent | undefined, taskCommand?: TaskSlashCommandName): void {
		const current = this._untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		// The fork always inherits the source conversation's Agent.
		if (current.forkSource) return;
		if (current.taskCommand === taskCommand && current.agent?.name === agent?.name && current.agent?.sourceId === agent?.sourceId
			&& current.agent?.builtIn === agent?.builtIn && current.agent?.userDefined === agent?.userDefined) return;
		this._untitledSessions = this._untitledSessions.map(session => session === current ? { ...session, agent, taskCommand } : session);
		this._onDidChange.fire();
	}

	canEditUntitledSessionContext(untitledSessionId: string, field: 'projectId' | 'creationKind'): boolean {
		return !!this.editableChatDraft(untitledSessionId, field);
	}

	setUntitledSessionCreationKind(untitledSessionId: string, kind: IUntitledChatSession['creationKind']): boolean {
		return this.updateChatDraft(untitledSessionId, 'creationKind', kind);
	}

	setUntitledSessionProject(untitledSessionId: string, projectId: string | undefined): boolean {
		return this.updateChatDraft(untitledSessionId, 'projectId', projectId);
	}

	private editableChatDraft(untitledSessionId: string, field: 'projectId' | 'creationKind'): IUntitledChatSession | undefined {
		const current = this._untitledSessions.find(draft => draft.untitledSessionId === untitledSessionId);
		if (!current || current.forkSource || this.materializedSessions.get().has(untitledSessionId)) return undefined;
		const creation = this.materializations.get(untitledSessionId);
		if (creation && (field === 'projectId' || !creation.settled)) return undefined;
		return current;
	}

	private updateChatDraft<K extends 'projectId' | 'creationKind'>(untitledSessionId: string, key: K, value: IUntitledChatSession[K]): boolean {
		const current = this.editableChatDraft(untitledSessionId, key);
		if (!current) return false;
		if (current[key] !== value) {
			this._untitledSessions = this._untitledSessions.map(draft => draft === current ? { ...draft, [key]: value } : draft);
			this._onDidChange.fire();
		}
		return true;
	}

	async resolveUntitledSessionWorkspace(untitledSessionId: string, provider: ISessionsProvider, environmentId?: string): Promise<UntitledSessionWorkspace | undefined> {
		const draft = this._untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!draft) return undefined;
		const key = draftEnvironmentKey(provider.id, environmentId);
		const selection = draftEnvironmentKey(draft.providerId ?? this.defaultProviderId, draft.environment?.id) === key
			? draft : this.inactiveDraftWorkspaces.get(untitledSessionId)?.get(key);
		if (!selection || !this.isAvailableForNewSession(provider)) return undefined;
		if (selection.workspace.type !== 'current' && !await this.canReuseWorkspace(provider, selection.workspace, selection.devContainer)) return undefined;
		if (this.isDisposed || !this._untitledSessions.some(session => session.untitledSessionId === untitledSessionId) || !this.isAvailableForNewSession(provider)) return undefined;
		const { workspace, projectId, devContainer, branchName } = selection;
		return { workspace, projectId, devContainer, branchName };
	}

	setUntitledSessionWorkspace(untitledSessionId: string, workspace: SessionWorkspaceSelection | undefined, options?: Parameters<ISessionsManagementService['setUntitledSessionWorkspace']>[2]): void {
		const current = this._untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		// Once creation starts, its command identity and execution directory are immutable.
		if (this.materializations.has(untitledSessionId)) throw new Error(localize('sessions.workspace.preparing', 'Wait for the session to finish preparing before changing its project, working directory or environment.'));
		const providerId = options?.providerId ?? current.providerId;
		const changedHost = providerId !== current.providerId;
		const selection = workspace ?? this.creationProvider(undefined, providerId).currentWorkspace();
		const environment = options?.environment ?? (changedHost || options?.clearEnvironment ? undefined : current.environment);
		const previousKey = draftEnvironmentKey(current.providerId ?? this.defaultProviderId, current.environment?.id);
		const nextKey = draftEnvironmentKey(providerId ?? this.defaultProviderId, environment?.id);
		if (previousKey !== nextKey) {
			let inactive = this.inactiveDraftWorkspaces.get(untitledSessionId);
			if (!inactive) this.inactiveDraftWorkspaces.set(untitledSessionId, inactive = new Map());
			inactive.delete(nextKey);
			const { workspace, projectId, devContainer, branchName } = current;
			inactive.set(previousKey, { workspace, projectId, devContainer, branchName });
		}
		this._untitledSessions = this._untitledSessions.map(session => session === current
			? {
				...session, providerId, workspace: selection,
				projectId: options?.projectId ?? (!changedHost && selection === current.workspace ? current.projectId : undefined),
				environment,
				devContainer: options?.devContainer === true, branchName: options?.branchName,
				...(changedHost ? {
					model: undefined, modelSelectionKind: undefined, modelDefaults: undefined, reasoningEffortSelection: undefined,
					agent: current.agent?.builtIn ? current.agent : undefined,
				} : {}),
			} : session);
		this._onDidChange.fire();
	}

	async materializeUntitledSession(untitledSessionId: string, signal?: AbortSignal, options?: { readonly deferCatalog: true; readonly folderTitle?: string; }): Promise<IActiveSessionThread> {
		if (this.isDisposed || signal?.aborted) throw canceled();
		const materialized = this.materializedSessions.get().get(untitledSessionId);
		if (materialized) {
			const session = this.activeSession(materialized.sessionId);
			const active = session && activeThread(session, materialized.threadId);
			return active ? Promise.resolve(active) : Promise.reject(new Error(`Active Session Thread is not available: ${materialized.threadId}`));
		}
		let entry = this.materializations.get(untitledSessionId);
		if (entry?.deferCatalog && !options?.deferCatalog) {
			// An explicit organization action can publish the same prepared root.
			await (signal ? raceCancellationError(entry.promise, signal) : entry.promise);
			if (this.materializations.get(untitledSessionId) === entry) this.materializations.delete(untitledSessionId);
			return this.materializeUntitledSession(untitledSessionId, signal);
		}
		if (!entry) {
			const session = this._untitledSessions.find(candidate => candidate.untitledSessionId === untitledSessionId);
			if (!session) return Promise.reject(new Error(`Untitled Chat Session is not available: ${untitledSessionId}`));
			const cancellation = new CancellationTokenSource();
			const creating = Promise.resolve().then(async () => {
				const project = session.projectId && await this.projects?.read(session.projectId);
				if (session.projectId && (!project || project.archived)) {
					throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.project.unavailable' }, 'This project is unavailable. Choose another project.'));
				}
				let coordinator: TeamMember | undefined;
				if (project && project.defaultTeamId && !session.agent && !session.forkSource) {
					const team = await this.teams?.read(project.defaultTeamId);
					coordinator = team?.status === 'active' ? team.members.find(member => member.agentId === team.coordinatorId) : undefined;
					const role = coordinator?.role;
					const roles = role?.type === 'exact' ? await this.localHost?.session.readRoleCatalog() : undefined;
					if (!role || role.type === 'exact' && (!roles || findAgentRoleDefinition(role, roles.agents)?.launch !== 'any')) {
						throw new Error(localize('sessions.projectBots.defaultUnavailable', 'Choose an available default Bot in this project.'));
					}
				}
				let environmentVariables: Readonly<Record<string, string>> | undefined;
				if (session.environment?.hasVariables) {
					const id = session.environment.id;
					const profiles = this.localHost?.session;
					environmentVariables = await profiles?.readEnvironmentProfile?.(id);
					if (!environmentVariables) {
						const legacy = await this.windowSecrets?.get(id);
						if (legacy === undefined || !profiles?.saveEnvironmentProfile) {
							throw new Error(localize('sessions.environment.variablesMissing', 'The saved environment variables are unavailable.'));
						}
						const parsed = parseEnvFile(legacy);
						if ('invalidLine' in parsed) {
							throw new Error(localize('sessions.environment.invalidVariable', 'Invalid .env entry on line {0}.', parsed.invalidLine));
						}
						await profiles.saveEnvironmentProfile(id, parsed.variables);
						environmentVariables = parsed.variables;
					}
				}
				if (cancellation.token.isCancellationRequested) throw canceled();
				const localProject = project && session.providerId === LOCAL_AGENT_HOST_PROVIDER_ID ? project : undefined;
				const folders = localProject ? projectFolders(localProject) : [];
				const primaryFolder = localProject?.primaryFolder ?? folders[0];
				const workspace = primaryFolder && session.workspace.type === 'current'
					? selectionFromResource(primaryFolder) : session.workspace;
				const additionalFolders = session.environment?.folders.filter(folder =>
					!('root' in workspace) || workspace.type !== folder.type || workspace.root !== folder.root);
				let projectFiles: SessionExecutionTarget[] | undefined;
				if (folders.length && workspace.type === 'local' && !session.devContainer) {
					const selected = URI.file(workspace.root);
					// A selected checkout outside the folder list stands in for its primary repository.
					const main = folders.find(folder => extUriBiasedIgnorePathCase.isEqual(folder, selected)) ?? primaryFolder;
					projectFiles = folders.filter(folder => !extUriBiasedIgnorePathCase.isEqual(folder, main)
						&& !additionalFolders?.some(target => target.type === 'local' && extUriBiasedIgnorePathCase.isEqual(folder, URI.file(target.root))))
						.map(selectionFromResource);
				}
				const role = coordinator?.role;
				const agent = session.agent ?? (role?.type === 'exact' ? chatAgentForRole(role, coordinator!.responsibility) : undefined);
				const active = await this.createSession(session.title, workspace, agent, session.creationId ?? untitledSessionId, session.providerId, {
					token: cancellation.token, devContainer: session.devContainer, branchName: session.branchName,
					agentId: coordinator?.agentId,
					additionalFolders, projectFiles, environmentVariables, automaticTitle: session.automaticTitle,
					catalogOnly: session.mode === 'chat' ? true : undefined,
					deferCatalog: options?.deferCatalog,
				}, session.forkSource, options?.folderTitle);
				if (project && !project.sessionIds.includes(active.session.sessionId)) {
					if (cancellation.token.isCancellationRequested) throw canceled();
					// The same draft creation ID recovers this Session if linking needs a retry.
					try {
						await this.projects!.addSession(project, active.session.sessionId);
					} catch (error) {
						const latest = await this.projects!.read(project.id);
						if (!latest.sessionIds.includes(active.session.sessionId)) {
							if (cancellation.token.isCancellationRequested) throw canceled();
							if (latest.archived || latest.revision === project.revision) throw error;
							await this.projects!.addSession(latest, active.session.sessionId);
						}
					}
				}
				return active;
			});
			entry = { promise: creating, cancellation, deferCatalog: options?.deferCatalog === true, waiters: 0, settled: false };
			this.materializations.set(untitledSessionId, entry);
			const owned = entry;
			void creating.then(active => { owned.prepared = active; owned.settled = true; cancellation.dispose(); }, () => {
				owned.settled = true;
				cancellation.dispose();
				if (this.materializations.get(untitledSessionId) === owned) this.materializations.delete(untitledSessionId);
			});
		}
		entry.waiters++;
		try {
			return await (signal ? raceCancellationError(entry.promise, signal) : entry.promise);
		} finally {
			entry.waiters--;
			if (!entry.settled && entry.waiters === 0) {
				entry.cancellation.cancel();
				if (this.materializations.get(untitledSessionId) === entry) this.materializations.delete(untitledSessionId);
			}
		}
	}

	promoteUntitledSession(untitledSessionId: string, active: IActiveSessionThread): void {
		this.materializations.delete(untitledSessionId);
		this.inactiveDraftWorkspaces.delete(untitledSessionId);
		const wasActive = this._activeUntitledSessionId === untitledSessionId;
		const draft = this._untitledSessions.find(draft => draft.untitledSessionId === untitledSessionId);
		const nested = !!draft?.forkSource;
		const current = this.byId.get(active.session.sessionId);
		if (!nested && current && activeThread(current, active.threadId)) active = { session: current, threadId: active.threadId };
		if (this.storage && draft?.creationKind) writePendingCreationKind(this.storage, active, draft.creationKind);
		this._untitledSessions = this._untitledSessions.filter(session => session.untitledSessionId !== untitledSessionId);
		if (wasActive) this._activeUntitledSessionId = undefined;
		this._sessions = [active.session, ...this._sessions.filter(session => session.sessionId !== active.session.sessionId)];
		this.materializedSessions.set(new Map([...this.materializedSessions.get(), [untitledSessionId, { sessionId: active.session.sessionId, threadId: active.threadId, ...(nested ? { sideThread: true as const } : {}) }]]));
		if (wasActive || !this._active && !this.activeUntitledSession) this._active = active;
		if (this.pendingCreations === 0) this.setState('ready');
		else this._onDidChange.fire();
	}

	invalidatePreparedThread(untitledSessionId: string, missing: IActiveSessionThread): void {
		const entry = this.materializations.get(untitledSessionId);
		if (!entry?.deferCatalog || entry.prepared !== missing) return;
		// A retry needs a new creation command, but the composer and its draft keep their identity.
		this.materializations.delete(untitledSessionId);
		this._untitledSessions = this._untitledSessions.map(draft => draft.untitledSessionId === untitledSessionId
			? { ...draft, creationId: createUuid() } : draft);
		this._onDidChange.fire();
	}

	public cancelUntitledSessionPreparation(untitledSessionId: string): void {
		this.materializations.get(untitledSessionId)?.cancellation.cancel();
	}

	completeBackgroundSend(untitledSessionId: string, active: IActiveSessionThread): void {
		if (this.isDisposed) return;
		this.materializations.delete(untitledSessionId);
		this._untitledSessions = this._untitledSessions.map(draft => draft.untitledSessionId === untitledSessionId
			? { ...draft, creationId: createUuid(), creationKind: undefined } : draft);
		// Catalog refresh may already contain a newer projection of the accepted request.
		if (!this._sessions.some(session => session.sessionId === active.session.sessionId)) {
			this._sessions = [active.session, ...this._sessions];
		}
		this._onDidChange.fire();
	}

	async ensureActiveThread(): Promise<IActiveSessionThread> {
		await this.initialize();
		const draft = this.activeUntitledSession;
		if (draft) {
			const active = await this.materializeUntitledSession(draft.untitledSessionId);
			this.promoteUntitledSession(draft.untitledSessionId, active);
			return active;
		}
		return this._active ?? this.startNewSession();
	}

	async startNewSession(title = 'New Chat', background?: Parameters<ISessionsManagementService['startNewSession']>[1]): Promise<IActiveSessionThread> {
		const revision = background ? undefined : ++this.selectionRevision;
		const provider = this.creationProvider(background?.workspace, background?.providerId);
		const current = provider.currentWorkspace();
		const workspace = background?.workspace ?? (this.ensureSessionFolder && provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && current.type === 'local' ? { type: 'current' } : current);
		const active = await this.createSession(title, workspace, background?.agent, background?.creationId ?? createUuid(), background?.providerId, background?.creation);
		this._sessions = [active.session, ...this._sessions.filter(session => session.sessionId !== active.session.sessionId)];
		if (revision === this.selectionRevision) {
			this._active = active;
			this._activeUntitledSessionId = undefined;
		}
		if (this.pendingCreations === 0) this.setState('ready');
		else this._onDidChange.fire();
		return active;
	}

	getDirectoryPicker(sessionId: SessionId): (() => Promise<string | undefined>) | undefined {
		const provider = this.owner(sessionId);
		const session = this.byId.get(sessionId);
		if (!session || !provider.pickDirectory) return undefined;
		return async () => {
			const path = await provider.pickDirectory!(backendSession(session, this.defaultProviderId));
			this.assertCurrentProvider(provider);
			return path;
		};
	}

	async getPrivateSessionFolder(sessionId: SessionId): Promise<string | undefined> {
		const key = this.sessionFolderKey(sessionId);
		const saved = this.storage?.get(key, StorageScope.PROFILE);
		if (saved) return saved;
		const folder = await this.ensureSessionFolder?.(sessionId, this.byId.get(sessionId)?.title);
		if (folder) this.storage?.store(key, folder, StorageScope.PROFILE, StorageTarget.MACHINE);
		return folder;
	}

	canChangeDirectory(sessionId: SessionId, options?: { readonly ignoreActivity?: true; }): boolean {
		const session = this.byId.get(sessionId);
		const root = session?.chats.find(chat => chat.threadId === sessionId);
		const provider = this.providers.getProvider(parseSessionIdentity(sessionId, this.defaultProviderId).providerId);
		if (!session || session.source || session.status !== 'active' || !root || root.origin.type !== 'root'
			|| session.chats.some(chat => chat.status !== 'active')
			|| session.workspace && (session.workspace.authorityId !== 'local' || session.workspace.runtime) && !provider?.pickDirectory) return false;
		if (!options?.ignoreActivity && session.chats.some(chat => chat.executionStatus === 'queued' || chat.executionStatus === 'running' || chat.executionStatus === 'waiting'
			|| chat.management?.status === 'working' || chat.management?.status === 'needsInput')) return false;
		return !!provider?.changeDirectory && provider.canChangeDirectory?.({ replace: !!(session.workspace ?? session.privateWorkspace), multiple: session.chats.length > 1 }) === true;
	}

	canClearDirectory(sessionId: SessionId): boolean {
		const { providerId } = parseSessionIdentity(sessionId, this.defaultProviderId);
		return this.providers.getProvider(providerId)?.canClearDirectory?.() === true;
	}

	async changeDirectory(sessionId: SessionId, root: string | null, signal?: AbortSignal): Promise<void> {
		if (!this.canChangeDirectory(sessionId) || root === null && !this.canClearDirectory(sessionId)) {
			throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.directory.changeUnavailable' }, 'This session cannot change directories right now.'));
		}
		const provider = this.owner(sessionId);
		const current = this.byId.get(sessionId);
		const expectedRoot = (current?.privateWorkspace ?? current?.workspace)?.root;
		if (root === null && provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && this.ensureSessionFolder) {
			root = await this.getPrivateSessionFolder(sessionId) ?? null;
			if (root === expectedRoot) return;
		}
		await provider.changeDirectory!(parseSessionIdentity(sessionId, this.defaultProviderId).backendSessionId, root, createUuid(), signal, expectedRoot);
		this.assertCurrentProvider(provider);
		await this.refresh();
	}

	getChatMoveDestinations(sessionId: SessionId, threadId: ThreadId): readonly ISession[] {
		const source = this.byId.get(sessionId);
		const thread = source?.chats.find(chat => chat.threadId === threadId);
		if (!source || source.source || source.status !== 'active' || !thread || threadId === sessionId
			|| !source.chats.some(chat => chat.threadId === sessionId && chat.status === 'active')
			|| thread.status !== 'active' || thread.origin.type !== 'root'
			|| thread.executionStatus === 'queued' || thread.executionStatus === 'running' || thread.executionStatus === 'waiting'
			|| thread.management?.status === 'working' || thread.management?.status === 'needsInput'
			|| source.chats.some(chat => chat.origin.type !== 'root' && chat.origin.parentThreadId === threadId)) return [];
		const provider = this.providers.getProvider(parseSessionIdentity(sessionId, this.defaultProviderId).providerId);
		if (!provider?.moveChat || !provider.canMoveChat?.()) return [];
		// A conversation's managed worktree can differ from the Session's execution target.
		const workspace = source.privateWorkspace ?? source.workspace;
		if (workspace === undefined) return [];
		return this._sessions.filter(session => session.sessionId !== sessionId && !session.source
			&& session.status === 'active' && session.providerId === source.providerId
			&& session.chats.some(chat => chat.threadId === session.sessionId && chat.status === 'active')
			&& (workspace === null ? !session.privateWorkspace && session.workspace === null : session.workspace?.root === workspace.root
				&& session.workspace.authorityId === workspace.authorityId
				&& session.workspace.runtime?.providerId === workspace.runtime?.providerId
				&& session.workspace.runtime?.workspace === workspace.runtime?.workspace));
	}

	async moveChat(sessionId: SessionId, threadId: ThreadId, destination: SessionId): Promise<void> {
		if (!this.getChatMoveDestinations(sessionId, threadId).some(session => session.sessionId === destination)) {
			throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.list.moveChatUnavailable' }, 'This task cannot be moved to that session.'));
		}
		const provider = this.owner(sessionId);
		const identity = (id: string) => parseSessionIdentity(id, this.defaultProviderId).backendSessionId;
		await provider.moveChat!(identity(sessionId), identity(threadId), identity(destination), createUuid());
		for (; ;) {
			// A catalog already being replaced may hold a snapshot from before the move.
			if (this._state === 'loading' && this.initializePromise) await this.initializePromise;
			this.assertCurrentProvider(provider);
			const generation = this.catalogGeneration;
			this.pendingRefreshes.add(sessionId);
			this.pendingRefreshes.add(destination);
			await Promise.all([this.scheduleRefresh(sessionId), this.scheduleRefresh(destination)]);
			if (this.catalogGeneration === generation) return;
		}
	}

	archiveSession(sessionId: SessionId, reason?: SessionArchiveReason): Promise<void> {
		const pending = this.archives.get().get(sessionId);
		if (pending) return pending;
		const archive = this.finishSession(sessionId, 'archiving', reason).finally(() => {
			const remaining = new Map(this.archives.get());
			if (remaining.get(sessionId) !== archive) return;
			remaining.delete(sessionId);
			this.archives.set(remaining, undefined);
		});
		this.archives.set(new Map(this.archives.get()).set(sessionId, archive), undefined);
		return archive;
	}
	async stopSession(sessionId: SessionId): Promise<void> { await this.finishSession(sessionId, 'stopping'); }

	async unarchiveSession(sessionId: SessionId): Promise<void> {
		await this.initialize();
		await this.resolveSessions([sessionId]);
		const session = this.byId.get(sessionId);
		if (session?.status !== 'archived') throw new Error(localize('chatSession.archived.missing', 'Archived session is unavailable: {0}', sessionId));
		try {
			const provider = this.owner(sessionId);
			const result = await provider.unarchiveSession(backendSession(session, this.defaultProviderId));
			// A catalog request that started before restore may still return the archived row.
			while (this._state === 'loading' && this.initializePromise) {
				const pending = this.initializePromise;
				await pending;
				if (this.initializePromise === pending) break;
			}
			this.assertCurrentProvider(provider);
			const current = this.byId.get(sessionId);
			if (this.isDisposed || !current) throw canceled();
			if (current.status === 'archived') this.replaceSession(this.project(result, provider));
			this._error = undefined;
			this._onDidChange.fire();
		} catch (error) {
			if (!this.isDisposed && !isCancellationError(error)) this.setError(error);
			throw error;
		}
	}

	async renameSession(sessionId: SessionId, title: string): Promise<void> {
		await this.initialize();
		const session = this.byId.get(sessionId);
		if (!session) throw new Error(localize('chatSession.rename.missing', 'Open a session before renaming it.'));
		const generation = this.catalogGeneration;
		const provider = this.owner(sessionId);
		const result = await provider.renameSession(backendSession(session, this.defaultProviderId), title);
		this.assertCurrentProvider(provider);
		const renamed = this.project(result, provider);
		if (this.isDisposed || generation !== this.catalogGeneration) return;
		this.replaceSession(renamed);
		if (this._active?.session.sessionId === sessionId) this._active = { session: renamed, threadId: this._active.threadId };
		this._onDidChange.fire();
	}

	async deleteSession(sessionId: SessionId): Promise<void> {
		await this.initialize();
		const session = this.byId.get(sessionId);
		if (!session) throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
		const provider = this.owner(sessionId);
		await provider.deleteSession(backendSession(session, this.defaultProviderId));
		this.assertCurrentProvider(provider);
		this.acceptSessionDeletion(sessionId);
	}

	private acceptSessionDeletion(sessionId: SessionId): void {
		// The deleting window can receive the broadcast before the command completes.
		if (this.removedFromGeneration.get(sessionId) === 'deleted') return;
		this.pendingRefreshes.delete(sessionId);
		this.pendingDetailRefreshes.delete(sessionId);
		this.removeSession(sessionId, 'deleted');
		const promoted = this.materializedSessions.get();
		const remaining = new Map([...promoted].filter(([, thread]) => thread.sessionId !== sessionId));
		if (remaining.size !== promoted.size) this.materializedSessions.set(remaining, undefined);
		const activeRemoved = this._active?.session.sessionId === sessionId;
		if (activeRemoved) {
			this._active = this.firstActiveThread();
			this.restoreSelection();
		}
		this._onDidDeleteSession.fire(sessionId);
		this._onDidChange.fire();
		if (activeRemoved && !this.activeUntitledSession && this._active && !this._active.session.agentTree) void this.hydrateSession(this._active.session.sessionId).catch(error => this.setError(error));
	}

	async setModel(model: ModelRef): Promise<void> {
		await this.initialize();
		await this.creationProvider().setModel(model);
		this._error = undefined;
		this._onDidChange.fire();
	}

	private async createSession(title: string, workspace: SessionWorkspaceSelection, agent?: ChatAgent, creationId: string = createUuid(), providerId?: string, options?: ISessionCreateOptions, forkSource?: IUntitledChatSession['forkSource'], folderTitle?: string): Promise<IActiveSessionThread> {
		this.pendingCreations++;
		this.setState('creating');
		try {
			const provider = this.creationProvider(workspace, providerId);
			let created: IActiveSessionThread;
			if (forkSource) {
				if (options?.token.isCancellationRequested) throw canceled();
				const source = this.activeSession(forkSource.sessionId);
				if (!source?.chats.some(chat => chat.threadId === forkSource.threadId && chat.status === 'active') || this.owner(source.sessionId) !== provider || !provider.forkChat) {
					throw new Error(localize('sessions.nestedChat.sourceUnavailable', 'The source session is unavailable.'));
				}
				created = await provider.forkChat(backendSession(source, this.defaultProviderId).sessionId,
					parseSessionIdentity(forkSource.threadId, this.defaultProviderId).backendSessionId, title, creationId);
			} else {
				const folder = this.ensureSessionFolder && provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && workspace.type === 'current'
					? await this.ensureSessionFolder(creationId, folderTitle || title) : undefined;
				if (options?.token.isCancellationRequested) throw canceled();
				created = await provider.create(title, folder ? { type: 'local', root: folder } : workspace, agent, creationId, {
					token: CancellationToken.None, ...options,
					access: this.ensureSessionFolder && provider.id === LOCAL_AGENT_HOST_PROVIDER_ID ? 'profile' : 'workspace',
				});
				if (folder) this.storage?.store(this.sessionFolderKey(sessionIdentity(provider.id, created.session.sessionId, this.defaultProviderId)), folder, StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			this.assertCurrentProvider(provider);
			const active = { session: this.project(created.session, provider), threadId: threadIdentity(provider.id, created.threadId, this.defaultProviderId) };
			return active;
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			this.setError(error);
			throw error;
		} finally {
			this.pendingCreations--;
			if (!this.isDisposed && this.pendingCreations === 0 && this._state === 'creating') this.setState('ready');
		}
	}

	private async finishSession(sessionId: SessionId, state: 'archiving' | 'stopping', reason?: SessionArchiveReason): Promise<void> {
		const archiveOwner = state === 'archiving' ? this.owner(sessionId) : undefined;
		await this.initialize();
		if (archiveOwner) this.assertCurrentProvider(archiveOwner);
		const session = this.activeSession(sessionId);
		if (!session) throw new Error(`Active Session is not available: ${sessionId}`);
		this.setState(state);
		try {
			const provider = archiveOwner ?? this.owner(sessionId);
			const target = backendSession(session, this.defaultProviderId);
			const result = state === 'archiving' ? await provider.archiveSession(target, reason) : await provider.stop(target);
			this.assertCurrentProvider(provider);
			this.replaceSession(this.project(result, provider));
			if (this._active?.session.sessionId === sessionId) this._active = this.firstActiveThread();
			this.restoreSelection();
			this.setState('ready');
			if (this._active && !this._active.session.agentTree) void this.hydrateSession(this._active.session.sessionId).catch(error => this.setError(error));
		} catch (error) {
			this.setError(error);
			throw error;
		}
	}

	private async loadSessions(): Promise<void> {
		const generation = ++this.catalogGeneration;
		this._primaryCatalogReady = false;
		// Superseded jobs can finish later, but must not own the new catalog's refresh slots.
		this.removedFromGeneration.clear();
		this.idleHydrations.clearAndDisposeAll();
		this.hydrating.clear();
		this.refreshes.clear();
		this.setState('loading');
		try {
			const providers = this.availableProviders();
			const primary = providers[0];
			this.pendingPages.clear();
			for (const provider of this.pages.keys()) if (!providers.includes(provider)) this.pages.delete(provider);
			const result = await this.loadProviderCatalogs(providers, generation);
			const { primaryReady } = result;
			const sessions = result.sessions.filter(session => !this.removedFromGeneration.has(session.sessionId));
			if (this.isDisposed || generation !== this.catalogGeneration) return;
			this._primaryCatalogReady = primaryReady && (!primary?.connectionStatus || primary.connectionStatus.get() === 'connected');
			const hydrated = this._sessions.filter(session => session.agentTree !== undefined).map(session => session.sessionId);
			const active = this._active;
			this._sessions = sessions;
			const selected = sessions.find(session => session.sessionId === active?.session.sessionId && session.status === 'active');
			this._active = selected && active ? activeThread(selected, active.threadId) ?? this.firstActiveThread() : this.firstActiveThread();
			this.restoreSelection();
			this.setState('ready');
			for (const sessionId of this.pendingRefreshes) this.scheduleRefresh(sessionId);
			for (const sessionId of hydrated) void this.hydrateSession(sessionId).catch(error => this.setError(error));
			if (this._active) void this.hydrateSession(this._active.session.sessionId).catch(error => this.setError(error));
		} catch (error) {
			if (generation === this.catalogGeneration) this.setError(error);
		}
	}

	private async loadProviderCatalogs(providers: readonly ISessionsProvider[], generation: number): Promise<{ sessions: readonly ISession[]; primaryReady: boolean; }> {
		const results = await Promise.allSettled(providers.map(async provider => {
			if (!provider.listPage) {
				const listed = await provider.list();
				this.assertCurrentProvider(provider);
				return listed.map(session => this.project(session, provider));
			}
			const first = await provider.listPage({ limit: 50, archived: false });
			this.assertCurrentProvider(provider);
			if (generation !== this.catalogGeneration) throw canceled();
			const sessions = first.sessions.map(session => this.project(session, provider));
			const seen = new Set(sessions.map(session => session.sessionId));
			// Refresh only records already in the window. Re-read their identities because a
			// cursor cannot distinguish moved, archived and deleted rows on reconnect.
			const missing = this._sessions.filter(old => (old.providerId ?? this.defaultProviderId) === provider.id
				&& !seen.has(old.sessionId) && (old.status === 'archived' || first.nextCursor || old.agentTree || this._active?.session === old));
			if (missing.length) sessions.push(...await this.lookup(provider, missing.map(session => session.sessionId)));
			this.assertCurrentProvider(provider);
			if (generation !== this.catalogGeneration) throw canceled();
			this.pages.set(provider, { active: first.nextCursor, archived: null });
			return sessions;
		}));
		if (results.length && results.every(result => result.status === 'rejected')) throw results[0].reason;
		return {
			sessions: results.flatMap((result, index) => result.status === 'fulfilled' ? result.value : this._sessions.filter(session => (session.providerId ?? this.defaultProviderId) === providers[index].id)),
			primaryReady: providers[0]?.id === this.defaultProviderId && results[0]?.status === 'fulfilled',
		};
	}

	hasMoreSessions(archived: boolean): boolean {
		const key = archived ? 'archived' : 'active';
		return Array.from(this.pages.values()).some(page => page[key] !== undefined);
	}

	loadMoreSessions(archived: boolean): Promise<void> {
		const pending = this.pendingPages.get(archived);
		if (pending) return pending;
		const request = this.appendPage(archived).finally(() => {
			if (this.pendingPages.get(archived) === request) this.pendingPages.delete(archived);
		});
		this.pendingPages.set(archived, request);
		return request;
	}

	private async appendPage(archived: boolean): Promise<void> {
		const generation = this.catalogGeneration;
		const key = archived ? 'archived' : 'active';
		const results = await Promise.all(Array.from(this.pages, async ([provider, state]) => {
			const cursor = state[key];
			if (cursor === undefined || !provider.listPage) return;
			const page = await provider.listPage({ limit: 50, archived, ...(cursor && { after: cursor }) });
			this.assertCurrentProvider(provider);
			if (cursor && page.nextCursor?.sessionId === cursor.sessionId && page.nextCursor.statusChangedAtUnixMs === cursor.statusChangedAtUnixMs) {
				throw new Error('Session catalog cursor did not advance');
			}
			return { provider, state, page };
		}));
		if (generation !== this.catalogGeneration || this.isDisposed) throw canceled();
		for (const result of results) {
			if (!result) continue;
			const { provider, state, page } = result;
			state[key] = page.nextCursor;
			for (const record of page.sessions) {
				const session = this.project(record, provider);
				if (!this.removedFromGeneration.has(session.sessionId) && !this.byId.has(session.sessionId)) this.byId.set(session.sessionId, session);
			}
		}
		this.snapshot = undefined;
		this._onDidChange.fire();
	}

	private async lookup(provider: ISessionsProvider, ids: readonly SessionId[]): Promise<ISession[]> {
		if (provider.listByIds && ids.length > 1) {
			const result = await provider.listByIds(ids.map(id => parseSessionIdentity(id, this.defaultProviderId).backendSessionId));
			this.assertCurrentProvider(provider);
			return result.map(session => this.project(session, provider));
		}
		const found: ISession[] = [];
		for (const id of ids) {
			const session = await this.readCatalog(id);
			if (session?.sessionId === id) found.push(session);
		}
		return found;
	}

	async resolveSessions(ids: readonly SessionId[]): Promise<void> {
		const generation = this.catalogGeneration;
		const missing = new Map<ISessionsProvider, SessionId[]>();
		for (const id of new Set(ids)) {
			if (this.byId.has(id)) continue;
			const provider = this.providers.getProvider(parseSessionIdentity(id, this.defaultProviderId).providerId);
			if (!provider?.listPage) continue;
			const group = missing.get(provider) ?? [];
			group.push(id);
			missing.set(provider, group);
		}
		if (!missing.size) return;
		const found = (await Promise.all(Array.from(missing, ([provider, ids]) => this.lookup(provider, ids)))).flat();
		if (!found.length || generation !== this.catalogGeneration || this.isDisposed) return;
		for (const session of found) if (!this.removedFromGeneration.has(session.sessionId) && !this.byId.has(session.sessionId)) this.byId.set(session.sessionId, session);
		this.snapshot = undefined;
		this._onDidChange.fire();
	}

	async searchSessions(text: string, signal: AbortSignal): Promise<readonly ISession[]> {
		const search = text.trim();
		if (!search || [...search].length > 256) return [];
		throwIfCancelled(signal);
		const generation = this.catalogGeneration;
		const results = await raceCancellationError(Promise.allSettled(this.availableProviders().filter(provider => provider.listPage).map(async provider => {
			const page = await provider.listPage!({ limit: 50, search });
			this.assertCurrentProvider(provider);
			return page.sessions.map(session => this.project(session, provider));
		})), signal);
		if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
		if (results.length && results.every(result => result.status === 'rejected')) throw results[0].reason;
		return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
	}

	private scheduleRefresh(sessionId: SessionId): Promise<void> {
		const pending = this.refreshes.get(sessionId);
		if (pending) return pending;
		const refresh = this.refreshSession(sessionId).finally(() => {
			if (this.refreshes.get(sessionId) !== refresh) return;
			this.refreshes.delete(sessionId);
			if (this.pendingRefreshes.has(sessionId)) return this.scheduleRefresh(sessionId);
		});
		this.refreshes.set(sessionId, refresh);
		return refresh;
	}

	private async refreshSession(sessionId: SessionId): Promise<void> {
		const generation = this.catalogGeneration;
		try {
			while (this.pendingRefreshes.delete(sessionId)) {
				await this.hydrating.get(sessionId);
				if (this.isDisposed || generation !== this.catalogGeneration) return;
				const current = this.byId.get(sessionId);
				const hasCurrentBase = () => this.byId.get(sessionId) === current;
				const listed = await this.readCatalog(sessionId, current);
				if (this.isDisposed || generation !== this.catalogGeneration) return;
				if (!hasCurrentBase()) {
					this.pendingRefreshes.add(sessionId);
					continue;
				}
				const detailChanged = this.pendingDetailRefreshes.delete(sessionId);
				if (current?.agentTree && listed?.status !== 'active') await this.unsubscribe(sessionId);
				const membershipChanged = listed && current && (listed.chats.length !== current.chats.length
					|| listed.chats.some(chat => !current.chats.some(previous => previous.threadId === chat.threadId)));
				const refreshed = listed && (detailChanged || membershipChanged) && current?.agentTree && listed.status === 'active'
					? await this.subscribe(listed)
					: listed;
				if (this.isDisposed || generation !== this.catalogGeneration) return;
				if (!hasCurrentBase()) {
					this.pendingRefreshes.add(sessionId);
					continue;
				}
				if (this.removedFromGeneration.has(sessionId) || sameSession(current, refreshed)) continue;
				if (refreshed) this.replaceSession(refreshed);
				else this.removeSession(sessionId, 'unlisted');
				const refreshedActive = this._active?.session.sessionId === sessionId;
				if (refreshedActive && this._active) {
					this._active = refreshed?.status === 'active' ? activeThread(refreshed, this._active.threadId) ?? this.firstActiveThread() : this.firstActiveThread();
				}
				this.restoreSelection();
				this._error = undefined;
				this.notifyRefresh(refreshedActive);
				if (refreshedActive && this._active && !this._active.session.agentTree) void this.hydrateSession(this._active.session.sessionId).catch(error => this.setError(error));
			}
		} catch (error) {
			if (generation === this.catalogGeneration) this.setError(error);
		}
	}

	private hydrateSession(sessionId: SessionId, timing: 'immediate' | 'afterNavigation' = 'immediate'): Promise<void> {
		const pending = this.hydrating.get(sessionId);
		if (pending) return pending;
		const generation = this.catalogGeneration;
		const hydrate = (async () => {
			if (timing === 'afterNavigation') {
				// A fast sidebar reply can synchronously refresh the list while the visible Chat is
				// binding history. Start the detail read in idle time, with a deadline for busy windows.
				await new Promise<void>(resolve => {
					const idle = this.idleHydrations.set(sessionId, new DisposableStore());
					idle.add(toDisposable(resolve));
					idle.add(runWhenGlobalIdle(() => this.idleHydrations.deleteAndDispose(sessionId), 100));
				});
				if (this.isDisposed || generation !== this.catalogGeneration) return;
			}
			const current = this.activeSession(sessionId);
			if (!current || current.agentTree && current.chats.every(chat => chat.status !== 'active' || chat.workspace !== undefined)) return;
			const session = await this.subscribe(current);
			if (this.isDisposed || generation !== this.catalogGeneration) return;
			const latest = this.activeSession(sessionId);
			if (!latest) {
				await this.unsubscribe(sessionId);
				return;
			}
			// A newer catalog update owns membership even if an older detail read finishes later.
			if (latest !== current) return;
			this.replaceSession(session);
			if (!this.activeUntitledSession && this._active?.session.sessionId === sessionId) {
				this._active = activeThread(session, this._active.threadId) ?? this.firstActiveThread();
			}
			this._onDidChange.fire();
		})().catch(error => {
			if (!this.isDisposed && generation === this.catalogGeneration) throw error;
		});
		this.hydrating.set(sessionId, hydrate);
		const finish = (): void => { if (this.hydrating.get(sessionId) === hydrate) this.hydrating.delete(sessionId); };
		void hydrate.then(finish, finish);
		return hydrate;
	}

	private restoreSelection(): void {
		if (this.activeUntitledSession || this._active) return;
		this._activeUntitledSessionId = this._untitledSessions[0]?.untitledSessionId;
	}

	getSession(id: SessionId): ISession | undefined { return this.byId.get(id); }

	private activeSession(id: SessionId): ISession | undefined {
		const session = this.byId.get(id);
		return session?.status === 'active' ? session : undefined;
	}

	private removeSession(id: SessionId, reason: 'unlisted' | 'deleted'): void {
		if (reason === 'deleted') this.storage?.remove(this.sessionFolderKey(id), StorageScope.PROFILE);
		this.removedFromGeneration.set(id, reason);
		this.byId.delete(id);
		this.snapshot = undefined;
	}

	private replaceSession(session: ISession): void {
		if (this.removedFromGeneration.has(session.sessionId)) return;
		if (!this.byId.has(session.sessionId)) {
			this._sessions = [session, ...this._sessions];
		} else if (this.byId.get(session.sessionId) !== session) {
			this.byId.set(session.sessionId, session);
			this.snapshot = undefined;
		}
	}

	private notifyRefresh(foreground: boolean): void {
		if (foreground) {
			this.notificationPending = false;
			this._onDidChange.fire();
		} else if (!this.notificationPending) {
			this.notificationPending = true;
			queueMicrotask(() => {
				if (!this.notificationPending || this.isDisposed) return;
				this.notificationPending = false;
				this._onDidChange.fire();
			});
		}
	}

	private firstActiveThread(): IActiveSessionThread | undefined { return firstActiveThread(this._sessions); }

	private setState(state: SessionsManagementState): void {
		this._state = state;
		this._error = undefined;
		this._onDidChange.fire();
	}

	private setError(error: unknown): void {
		if (this.isDisposed || isCancellationError(error)) return;
		this.restoreSelection();
		this._state = 'error';
		this._error = error instanceof Error ? error.message : 'Unable to load sessions.';
		this._onDidChange.fire();
	}
}

function draftEnvironmentKey(providerId: string, environmentId: string | undefined): string {
	return JSON.stringify([providerId, environmentId]);
}

function firstActiveThread(sessions: readonly ISession[]): IActiveSessionThread | undefined {
	for (const session of sessions) {
		if (session.status !== 'active') continue;
		const thread = session.chats.find(candidate => candidate.status === 'active' && candidate.origin.type === 'root') ?? session.chats.find(candidate => candidate.status === 'active');
		if (thread) return { session, threadId: thread.threadId };
	}
	return undefined;
}

function activeThread(session: ISession, threadId: ThreadId): IActiveSessionThread | undefined {
	return session.chats.some(thread => thread.threadId === threadId && thread.status === 'active') ? { session, threadId } : undefined;
}

function sameModel(left: ModelRef | null | undefined, right: ModelRef | null | undefined): boolean {
	return left?.provider === right?.provider && left?.model === right?.model;
}

function sameManagement(left: SessionManagementInfo | undefined, right: SessionManagementInfo | undefined): boolean {
	return left?.status === right?.status && left?.statusChangedAtUnixMs === right?.statusChangedAtUnixMs
		&& left?.activity?.type === right?.activity?.type && left?.activity?.text === right?.activity?.text && left?.summary === right?.summary;
}

function sameSession(left: ISession | undefined, right: ISession | undefined): boolean {
	if (!left || !right) return left === right;
	if (left.privateWorkspace?.root !== right.privateWorkspace?.root || left.title !== right.title || left.status !== right.status || left.agentTree !== right.agentTree || left.chats.length !== right.chats.length) return false;
	if (left.nextApprovalMode !== right.nextApprovalMode || !sameManagement(left.management, right.management) || !sameModel(left.model, right.model) || left.workspace?.authorityId !== right.workspace?.authorityId || left.workspace?.root !== right.workspace?.root) return false;
	return left.chats.every((chat, index) => {
		const next = right.chats[index];
		return next?.threadId === chat.threadId && next.status === chat.status && next.title === chat.title && next.recap === chat.recap
			&& next.gitBranch === chat.gitBranch
			&& next.createdAt?.getTime() === chat.createdAt?.getTime() && next.updatedAt?.getTime() === chat.updatedAt?.getTime()
			&& next.executionStatus === chat.executionStatus && sameManagement(next.management, chat.management);
	});
}
