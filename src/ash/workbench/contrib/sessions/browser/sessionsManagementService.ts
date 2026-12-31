import { createDraftSession } from '../common/sessionModel.js';
import { type ISessionReplacement, type SessionRequestOptions, type ISessionChangeEvent, type ISessionCreateOptions, type ISessionsProvider } from '../common/sessionsProvider.js';
import { ChatInteractivity } from '../../../services/sessions/common/session.js';
import { LocalChatSessionUri } from '../../chat/common/model/chatUri.js';
import { createLastViewedReader } from '../../../services/sessions/browser/sessionsRecencyHistory.js';
import { sessionFolderKey, sessionWindowModeKey } from '../common/providerSessionCatalog.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISessionsRecentWorkspacesService } from './sessionsRecentWorkspacesService.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { findAgentRoleDefinition, type AgentRoleDefinition, type SessionArchiveReason } from '../../../../platform/agentHost/common/agent.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IProjectService, projectFolders, type Project } from '../../../../platform/projects/common/projectService.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ITeamsManagementService } from '../../../services/teams/common/teamsManagement.js';
import { agentBotRole, agentRoleKey, chatAgentForRole, type AgentBot, type ProjectMemberBot, type RoleBot } from '../common/agentBot.js';
import type { TeamMember } from '../../../services/teams/common/team.js';
import { parseEnvFile } from '../../../../base/common/envfile.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource, throwIfCancelled } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { observableSignalFromEvent, observableValue, type IReader } from '../../../../base/common/observable.js';
import {
	getMainChat,
	getSessionWindowMode,
	hasUnsavedSessionFiles,
	parseSessionIdentity,
	sessionIdentity,
	sessionResourceId,
	sessionWorkspaceUri,
	threadIdentity,
	type IActiveSessionThread,
	type IChat,
	type ISession,
	type ISessionComposerState,
	type ModelRef,
	type SessionId,
	type ThreadId,
} from '../../../services/sessions/common/session.js';
import { type SessionExecutionTarget, type SessionWorkspaceSelection, selectionFromResource } from '../../../services/sessions/common/workspaceSelection.js';
import { type ISessionActionEvent, type ISessionsManagementService, type IThreadRequestHandler, type SessionsManagementState, type UntitledSessionWorkspace } from '../common/sessionsManagement.js';
import type { ChatAgent, TaskSlashCommandName, Thread } from '../../../services/chat/common/chatService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../common/agentHostSessionsProvider.js';
import { localize } from '../../../../nls.js';
import { writePendingCreationKind } from '../common/newChatDraftState.js';
import { ISessionsProvidersService } from './sessionsProvidersService.js';
import { backendSession } from '../common/sessionIdentity.js';

/** Keeps the rendered Session list and drafts; App Server owns durable Session data. */
export class SessionsManagementService extends Disposable implements ISessionsManagementService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidChange = this._register(new Emitter<void>());
	private readonly changes = this._register(new Emitter<ISessionChangeEvent>());
	readonly onDidChangeSessions = this.changes.event;
	private sessionList: readonly ISession[] | undefined;
	private get _sessions(): readonly ISession[] { return this.sessionList ??= this.getSessions(); }
	private readonly pendingPages = new Map<boolean, Promise<void>>();
	private notificationPending = false;
	private _primaryCatalogReady = false;
	private selected: IActiveSessionThread | undefined;
	private get _active(): IActiveSessionThread | undefined { return this.selected; }
	private set _active(value: IActiveSessionThread | undefined) {
		if (!value) {
			this.selected = undefined;
			return;
		}
		const session = this.getSession(value.session.sessionId) ?? value.session;
		this.selected = session === value.session ? value : { ...value, session };
	}
	// The window orders references to provider models. Composer state lives on the draft itself.
	private draftModels = new Map<string, ISession>();
	get untitledSessions(): readonly ISessionComposerState[] {
		return Array.from(this.draftModels.values(), model => model.composer!);
	}
	private set untitledSessions(value: readonly ISessionComposerState[]) {
		const next = new Map<string, ISession>();
		for (const draft of value) {
			const id = draft.untitledSessionId;
			const current = this.draftModels.get(id);
			const providerId = draft.providerId ?? this.defaultProviderId;
			if (current?.composer === draft) {
				next.set(id, current);
				continue;
			}
			const catalog = this.providers.getProvider(providerId)?.catalog;
			next.set(id, catalog?.updateDraft(draft) ?? createDraftSession(draft, providerId));
		}
		for (const [id, model] of this.draftModels) {
			if (next.get(id)?.providerId !== model.providerId) this.providers.getProvider(model.providerId)?.catalog.discardDraft(id);
		}
		this.draftModels = next;
	}

	private readonly replacements = this._register(new Emitter<ISessionReplacement>());
	readonly onDidReplaceSession = this.replacements.event;
	private readonly pendingChanged = this._register(new Emitter<void>());
	private readonly pendingResources = observableSignalFromEvent(this, this.pendingChanged.event);
	private readonly resourcesChanged = observableSignalFromEvent(this, this._onDidChange.event);

	getDraftSession(id: string): ISession | undefined { return this.draftModels.get(id); }

	getSessionForChatResource(resource: URI, reader?: IReader): { session: ISession; chat: IChat; } | undefined {
		const target = LocalChatSessionUri.parse(resource);
		if (!target) return undefined;
		this.resourcesChanged.read(reader);
		const { sessionId, threadId } = target;
		const session = this.getSession(sessionId) ?? this.getDraftSession(sessionId);
		const chat = session?.chats.read(reader).find(candidate => candidate.threadId === threadId);
		if (session && chat && chat.resource.toString() === resource.toString()) return { session, chat };
		this.pendingResources.read(reader);
		for (const entry of this.materializations.values()) {
			const pending = entry.prepared?.session;
			if (pending?.sessionId !== sessionId) continue;
			const prepared = pending.getChat(threadId);
			if (prepared?.resource.toString() === resource.toString()) return { session: pending, chat: prepared };
		}
		return undefined;
	}

	private readonly creatingChats = new WeakMap<ISession, Promise<IChat>>();

	async createNewChatInSession(session: ISession, title?: string): Promise<IChat> {
		if (title) return this.createChat(session, title);
		const pending = this.creatingChats.get(session);
		if (pending) return pending;
		const creation = this.createChat(session);
		this.creatingChats.set(session, creation);
		try { return await creation; }
		finally { this.creatingChats.delete(session); }
	}

	private async createChat(session: ISession, title?: string) {
		const provider = this.owner(session.sessionId);
		if (provider.getSession(session.resource) !== session || session.isArchived.get() || !provider.createNewChat) throw canceled();
		const chat = await provider.createNewChat(session.sessionId, title);
		this.assertCurrentProvider(provider);
		const target = this.getSessionForChatResource(chat.resource);
		if (target?.session !== session || target.chat !== chat || session.isArchived.get()) throw canceled();
		this._onDidChange.fire();
		return chat;
	}

	async sendRequest(session: ISession, chat: IChat, options: SessionRequestOptions): Promise<void> {
		const target = this.getSessionForChatResource(chat.resource);
		if (target?.session !== session || target.chat !== chat || chat.interactivity.get() !== ChatInteractivity.Full || session.composer) throw canceled();
		const provider = this.owner(session.sessionId);
		const { requestAction, ...request } = options;
		this.willSendRequest.fire(session);
		await provider.sendRequest(session.sessionId, chat.resource, request);
		if (requestAction && !this.isDisposed && this.providers.getProvider(provider.id) === provider) {
			this.sessionAction.fire({ session, action: requestAction });
		}
	}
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
	private readonly archives = observableValue<ReadonlyMap<SessionId, Promise<void>>>(this, new Map());
	readonly pendingArchives = this.archives.map<ReadonlySet<SessionId>>(archives => new Set(archives.keys()));
	private readonly threadRequestHandlers = new Set<IThreadRequestHandler>();

	readonly onDidChange = this._onDidChange.event;
	private readonly started = this._register(new Emitter<ISession>());
	readonly onDidStartSession = this.started.event;
	private readonly _onDidDeleteSession = this._register(new Emitter<SessionId>());
	readonly onDidDeleteSession = this._onDidDeleteSession.event;
	private readonly willSendRequest = this._register(new Emitter<ISession>());
	readonly onWillSendRequest = this.willSendRequest.event;
	private readonly sessionAction = this._register(new Emitter<ISessionActionEvent>());
	readonly onDidRunSessionAction = this.sessionAction.event;
	private readonly deleting = new Map<SessionId, ISession>();
	private readonly replacedDrafts = new Map<string, { sessionId: SessionId; threadId: ThreadId; sideThread?: true; }>();
	getSessionReplacement(id: string) { return this.replacedDrafts.get(id); }
	getReplacedDraft(sessionId: SessionId, threadId: ThreadId, reader?: import('../../../../base/common/observable.js').IReader): string | undefined {
		this.resourcesChanged.read(reader);
		for (const [id, target] of this.replacedDrafts) if (target.sessionId === sessionId && target.threadId === threadId) return id;
		return undefined;
	}

	private readonly providerListeners = new Map<ISessionsProvider, DisposableStore>();

	constructor(
		defaultProviderId: string,
		providers: ISessionsProvidersService,
		storage?: IStorageService,
		localHost?: IAgentConnection,
		windowSecrets?: ISecretStorageService,
		projects?: IProjectService,
		teams?: ITeamsManagementService,
		recentWorkspaces?: ISessionsRecentWorkspacesService,
		services?: IInstantiationService,
	);
	constructor(
		defaultProviderId: string,
		providers: ISessionsProvidersService,
		storage: IStorageService,
		localHost: IAgentConnection,
		windowSecrets: ISecretStorageService,
		projects: IProjectService,
		teams: ITeamsManagementService,
		recentWorkspaces: ISessionsRecentWorkspacesService,
		services: IInstantiationService,
	);
	constructor(
		private readonly defaultProviderId: string,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@IStorageService private readonly storage?: IStorageService,
		@IAgentConnection private readonly localHost?: IAgentConnection,
		@ISecretStorageService private readonly windowSecrets?: ISecretStorageService,
		@IProjectService private readonly projects?: IProjectService,
		@ITeamsManagementService private readonly teams?: ITeamsManagementService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspaces?: ISessionsRecentWorkspacesService,
		@IInstantiationService private readonly services?: IInstantiationService,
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
				const retired = entry.getSessions();
				this.providerListeners.get(entry)?.dispose();
				this.sessionList = undefined;
				if (retired.length) this.changes.fire({ added: [], changed: [], removed: retired });
				this.providerListeners.delete(entry);
				for (const sessionId of pendingArchives.keys()) {
					if (parseSessionIdentity(sessionId, this.defaultProviderId).providerId === entry.id) pendingArchives.delete(sessionId);
				}
				for (const [id, session] of this.deleting) {
					if (session.providerId === entry.id) this.deleting.delete(id);
				}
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
		listeners.add(provider.catalog.attach({
			provider, defaultProviderId: this.defaultProviderId,
			lastViewed: this.storage ? createLastViewedReader(this.storage) : () => undefined,
			storage: this.storage, services: this.services,
		}));
		listeners.add(provider.catalog.onDidError(error => this.setError(error)));
		listeners.add(provider.catalog.onDidRefresh(({ id, session }) => {
			const foreground = this._active?.session.sessionId === id;
			if (foreground && this._active) {
				this._active = session?.isArchived.get() === false ? activeThread(session, this._active.threadId) ?? this.firstActiveThread() : this.firstActiveThread();
			}
			this.restoreSelection();
			this._error = undefined;
			this.notifyRefresh(foreground);
			if (foreground && this._active && !this._active.session.agentTree.get()) void this.hydrateSession(this._active.session.sessionId).catch(error => this.setError(error));
		}));
		listeners.add(provider.catalog.onDidHydrate(session => {
			if (!this.activeUntitledSession && this._active?.session.sessionId === session.sessionId) {
				this._active = activeThread(session, this._active.threadId) ?? this.firstActiveThread();
			}
			this._onDidChange.fire();
		}));
		for (const [id, draft] of this.draftModels) {
			if (draft.providerId === provider.id) this.draftModels.set(id, provider.catalog.updateDraft(draft.composer!));
		}
		listeners.add(provider.onDidReplaceSession(event => {
			this.replacedDrafts.set(event.from.sessionId, { sessionId: event.to.sessionId, threadId: event.chat.threadId, ...(event.sideThread && { sideThread: true }) });
			this.replacements.fire(event);
		}));
		listeners.add(provider.onDidChangeSessions(event => {
			this.sessionList = undefined;
			this.changes.fire(event);
		}));
		listeners.add(provider.onDidChangeCatalog(() => {
			if (this.initializePromise) this.initializePromise = this.loadSessions();
		}));
		if (provider.onDidDeleteSession) listeners.add(provider.onDidDeleteSession(id => {
			const sessionId = provider.catalog.toSessionId(id);
			if (this.getSession(sessionId)?.agentTree.get()) void provider.catalog.unsubscribe(sessionId).catch(error => this.setError(error));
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

	readCatalog(id: SessionId, previous?: ISession): Promise<ISession | undefined> {
		return this.owner(id).catalog.readCatalog(id, previous);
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
	get activeUntitledSession(): ISessionComposerState | undefined { return this.untitledSessions.find(session => session.untitledSessionId === this._activeUntitledSessionId); }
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
			await Promise.all(this._sessions.filter(session => session.isArchived.get() === false && (!requested || requested.has(session.sessionId)))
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
		const candidates = await (target.projectId ? this.projects.read(target.projectId, 'code').then(project => [project])
			: this.projects.list('code').then(projects => Promise.all(projects.filter(project => !project.archived && project.sessionCount)
				.map(project => this.projects!.read(project.id, 'code'))))).catch(error => {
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
		await this.owner(sessionId).catalog.prepareThread(sessionId, threadId);
		if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
	}

	selectThread(sessionId: SessionId, threadId: ThreadId): void {
		this.selectionRevision++;
		const session = this.getSession(sessionId);
		if (!session || session.getChat(threadId)?.isArchived.get() !== false || session.isArchived.get() !== false) throw new Error(`Active Session Thread is not available: ${threadId}`);
		if (this._active?.session.sessionId === sessionId && this._active.threadId === threadId && this._activeUntitledSessionId === undefined) return;
		this._active = { session, threadId };
		this._activeUntitledSessionId = undefined;
		this._error = undefined;
		this._onDidChange.fire();
		if (!session.agentTree.get()) void this.hydrateSession(sessionId, 'afterNavigation').catch(error => this.setError(error));
	}

	async interruptThread(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		const session = this.activeSession(sessionId);
		if (!session) throw new Error(`Active Session is not available: ${sessionId}`);
		await this.owner(sessionId).interrupt(backendSession(session, this.defaultProviderId), parseSessionIdentity(threadId, this.defaultProviderId).backendSessionId);
	}

	protected getComposerWorkspace(provider: ISessionsProvider): SessionWorkspaceSelection {
		return provider.currentWorkspace();
	}

	createNewSession(title?: string, workspace?: SessionWorkspaceSelection, providerId?: string, activate = true, forkSource?: ISessionComposerState['forkSource'], options?: Parameters<ISessionsManagementService['createNewSession']>[5]): ISession {
		const provider = this.creationProvider(workspace, providerId);
		if (!workspace) {
			const current = forkSource ? provider.currentWorkspace() : this.getComposerWorkspace(provider);
			workspace = this.ensureSessionFolder && provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && !forkSource
				&& (current.type === 'current' || current.type === 'local')
				? { type: 'current' } : (activate && !forkSource ? this.recentWorkspaces?.getSelected(provider.id, current) : undefined) ?? current;
		}
		const session: ISessionComposerState = {
			untitledSessionId: generateUuid(),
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
		this.untitledSessions = [session, ...this.untitledSessions];
		if (activate) {
			this.selectionRevision++;
			this._activeUntitledSessionId = session.untitledSessionId;
			this._error = undefined;
		}
		const model = this.draftModels.get(session.untitledSessionId)!;
		this._onDidChange.fire();
		return model;
	}

	async resolveNewSessionTarget(fromSession?: ISession): ReturnType<ISessionsManagementService['resolveNewSessionTarget']> {
		const draft = fromSession || this.activeUntitledSession?.mode === 'chat' ? undefined : this.activeUntitledSession;
		const currentSession = fromSession ?? this.active?.session;
		const session = !draft && currentSession && getSessionWindowMode(currentSession) === 'code' ? currentSession : undefined;
		const providerId = draft?.providerId ?? session?.providerId ?? this.defaultProviderId;
		const provider = this.providers.getProvider(providerId);
		if (provider && this.isAvailableForNewSession(provider)) {
			// Use the Session's creation workspace, which can differ from its chat's managed worktree.
			const workspace = session?.workspace.get();
			const runtime = workspace?.runtime;
			const source = runtime?.providerId === 'ash.dev-containers'
				? { authorityId: runtime.hostAuthority ?? 'local', root: runtime.workspace }
				: workspace && !runtime ? workspace : undefined;
			let target = draft?.workspace ?? (source ? selectionFromResource(sessionWorkspaceUri(source)) : undefined);
			const devContainer = draft?.devContainer === true || runtime?.providerId === 'ash.dev-containers';
			let project: Project | undefined;
			if (providerId === LOCAL_AGENT_HOST_PROVIDER_ID) {
				if (draft?.projectId) {
					project = await this.projects?.read(draft.projectId, 'code').catch(() => undefined);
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

	private async findSessionProject(sessionId: SessionId): Promise<Project | undefined> {
		if (!this.projects) return undefined;
		try {
			const projects = await this.projects.list('code');
			const members = await Promise.all(projects.filter(project => !project.archived && project.sessionCount > 0
				&& (project.sessionIds?.includes(sessionId) ?? true))
				.map(project => this.projects!.read(project.id, 'code')));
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
		if (!this.untitledSessions.some(session => session.untitledSessionId === untitledSessionId)) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		if (this._activeUntitledSessionId === untitledSessionId) return;
		this._activeUntitledSessionId = untitledSessionId;
		this._error = undefined;
		this._onDidChange.fire();
	}

	restoreUntitledSession(session: ISessionComposerState): void {
		// Older nested drafts can contain an Agent choice the fork never used.
		if (session.forkSource && session.agent) {
			session = { ...session, agent: undefined };
		}
		this.untitledSessions = [session, ...this.untitledSessions.filter(candidate => candidate.untitledSessionId !== session.untitledSessionId)];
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
		const sessions = this.untitledSessions.filter(session => session.untitledSessionId !== untitledSessionId);
		if (sessions.length === this.untitledSessions.length) return;
		this.materializations.get(untitledSessionId)?.cancellation.cancel();
		this.materializations.delete(untitledSessionId);
		this.inactiveDraftWorkspaces.delete(untitledSessionId);
		this.untitledSessions = sessions;
		if (this._activeUntitledSessionId === untitledSessionId) {
			this.selectionRevision++;
			this._activeUntitledSessionId = sessions[0]?.untitledSessionId;
		}
		// Removing a parked composer must not activate a different background draft.
		if (!options?.onlyIfParked) this.restoreSelection();
		this._onDidChange.fire();
	}

	setUntitledSessionModel(untitledSessionId: string, model: ModelRef | undefined, effort?: ISessionComposerState['reasoningEffortSelection']): void {
		const current = this.untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		if (current.modelSelectionKind === 'manual' && sameModel(current.model, model) && current.reasoningEffortSelection === effort) return;
		this.untitledSessions = this.untitledSessions.map(session => session.untitledSessionId === untitledSessionId ? { ...session, model, modelSelectionKind: 'manual' as const, reasoningEffortSelection: effort } : session);
		this._onDidChange.fire();
	}

	setUntitledSessionDefaultModel(untitledSessionId: string, model: ModelRef | undefined, defaults: NonNullable<ISessionComposerState['modelDefaults']>, unavailableModel?: ModelRef): void {
		const current = this.untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) return;
		if (unavailableModel) {
			if (current.modelSelectionKind === 'manual' || !sameModel(current.model, unavailableModel) || current.modelDefaults?.workspace !== defaults.workspace) return;
		} else if (current.modelDefaults?.workspace === defaults.workspace) return;
		const selected = current.modelSelectionKind === 'manual' ? current.model : model;
		const reasoningEffortSelection = sameModel(current.model, selected) ? current.reasoningEffortSelection : undefined;
		this.untitledSessions = this.untitledSessions.map(session => session === current
			? { ...session, model: selected, modelDefaults: defaults, reasoningEffortSelection }
			: session);
		this._onDidChange.fire();
	}

	setUntitledSessionReasoningEffort(untitledSessionId: string, effort: NonNullable<ISessionComposerState['reasoningEffortSelection']> | null): void {
		const current = this.untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		if (current.reasoningEffortSelection === effort) return;
		this.untitledSessions = this.untitledSessions.map(session => session === current ? { ...session, reasoningEffortSelection: effort } : session);
		this._onDidChange.fire();
	}

	setUntitledSessionAgent(untitledSessionId: string, agent: ChatAgent | undefined, taskCommand?: TaskSlashCommandName): void {
		const current = this.untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!current) throw new Error(`Untitled Chat Session is not available: ${untitledSessionId}`);
		// The fork always inherits the source conversation's Agent.
		if (current.forkSource) return;
		if (current.taskCommand === taskCommand && current.agent?.name === agent?.name && current.agent?.sourceId === agent?.sourceId
			&& current.agent?.builtIn === agent?.builtIn && current.agent?.userDefined === agent?.userDefined) return;
		this.untitledSessions = this.untitledSessions.map(session => session === current ? { ...session, agent, taskCommand } : session);
		this._onDidChange.fire();
	}

	canEditUntitledSessionContext(untitledSessionId: string, field: 'projectId' | 'creationKind'): boolean {
		return !!this.editableChatDraft(untitledSessionId, field);
	}

	setUntitledSessionCreationKind(untitledSessionId: string, kind: ISessionComposerState['creationKind']): boolean {
		return this.updateChatDraft(untitledSessionId, 'creationKind', kind);
	}

	setUntitledSessionCreationDocument(untitledSessionId: string, kind: NonNullable<ISessionComposerState['creationKind']>, documentId: string | undefined): boolean {
		const current = this.editableChatDraft(untitledSessionId, 'creationKind');
		if (!current || current.creationKind !== kind || (documentId !== undefined && !isUUID(documentId))) return false;
		if (current.creationDocumentId !== documentId) {
			this.untitledSessions = this.untitledSessions.map(draft => draft === current ? { ...draft, creationDocumentId: documentId } : draft);
			this._onDidChange.fire();
		}
		return true;
	}

	setUntitledSessionProject(untitledSessionId: string, projectId: string | undefined): boolean {
		return this.updateChatDraft(untitledSessionId, 'projectId', projectId);
	}

	private editableChatDraft(untitledSessionId: string, field: 'projectId' | 'creationKind'): ISessionComposerState | undefined {
		const current = this.untitledSessions.find(draft => draft.untitledSessionId === untitledSessionId);
		if (!current || current.forkSource || this.replacedDrafts.has(untitledSessionId)) return undefined;
		const creation = this.materializations.get(untitledSessionId);
		if (creation && (field === 'projectId' || !creation.settled)) return undefined;
		return current;
	}

	private updateChatDraft<K extends 'projectId' | 'creationKind'>(untitledSessionId: string, key: K, value: ISessionComposerState[K]): boolean {
		const current = this.editableChatDraft(untitledSessionId, key);
		if (!current) return false;
		if (current[key] !== value) {
			const next = { ...current, [key]: value };
			if (key === 'creationKind') next.creationDocumentId = undefined;
			this.untitledSessions = this.untitledSessions.map(draft => draft === current ? next : draft);
			this._onDidChange.fire();
		}
		return true;
	}

	async resolveUntitledSessionWorkspace(untitledSessionId: string, provider: ISessionsProvider, environmentId?: string): Promise<UntitledSessionWorkspace | undefined> {
		const draft = this.untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
		if (!draft) return undefined;
		const key = draftEnvironmentKey(provider.id, environmentId);
		const selection = draftEnvironmentKey(draft.providerId ?? this.defaultProviderId, draft.environment?.id) === key
			? draft : this.inactiveDraftWorkspaces.get(untitledSessionId)?.get(key);
		if (!selection || !this.isAvailableForNewSession(provider)) return undefined;
		if (selection.workspace.type !== 'current' && !await this.canReuseWorkspace(provider, selection.workspace, selection.devContainer)) return undefined;
		if (this.isDisposed || !this.untitledSessions.some(session => session.untitledSessionId === untitledSessionId) || !this.isAvailableForNewSession(provider)) return undefined;
		const { workspace, projectId, devContainer, branchName } = selection;
		return { workspace, projectId, devContainer, branchName };
	}

	setUntitledSessionWorkspace(untitledSessionId: string, workspace: SessionWorkspaceSelection | undefined, options?: Parameters<ISessionsManagementService['setUntitledSessionWorkspace']>[2]): void {
		const current = this.untitledSessions.find(session => session.untitledSessionId === untitledSessionId);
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
		this.untitledSessions = this.untitledSessions.map(session => session === current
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
		const materialized = this.getSessionReplacement(untitledSessionId);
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
			const session = this.untitledSessions.find(candidate => candidate.untitledSessionId === untitledSessionId);
			if (!session) return Promise.reject(new Error(`Untitled Chat Session is not available: ${untitledSessionId}`));
			const cancellation = new CancellationTokenSource();
			const creating = Promise.resolve().then(async () => {
				const project = session.projectId && await this.projects?.read(session.projectId, session.mode);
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
					windowMode: session.mode,
					catalogOnly: session.mode === 'chat' ? true : undefined,
					deferCatalog: options?.deferCatalog,
				}, session.forkSource, options?.folderTitle);
				if (project && !project.sessionIds.includes(active.session.sessionId)) {
					if (cancellation.token.isCancellationRequested) throw canceled();
					// The same draft creation ID recovers this Session if linking needs a retry.
					try {
						await this.projects!.addSession(project, active.session.sessionId);
					} catch (error) {
						const latest = await this.projects!.read(project.id, session.mode);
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
			void creating.then(active => {
				owned.prepared = active;
				owned.settled = true;
				cancellation.dispose();
				if (this.materializations.get(untitledSessionId) === owned) this.pendingChanged.fire();
			}, () => {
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
		const draft = this.untitledSessions.find(draft => draft.untitledSessionId === untitledSessionId);
		const nested = !!draft?.forkSource;
		const current = this.getSession(active.session.sessionId);
		if (!nested && current && activeThread(current, active.threadId)) active = { session: current, threadId: active.threadId };
		if (this.storage && draft?.creationKind) writePendingCreationKind(this.storage, active, draft.creationKind);
		this.owner(active.session.sessionId).catalog.promote(untitledSessionId, active.session, active.threadId, nested);
		this.untitledSessions = this.untitledSessions.filter(session => session.untitledSessionId !== untitledSessionId);
		if (wasActive) this._activeUntitledSessionId = undefined;
		if (wasActive || !this._active && !this.activeUntitledSession) this._active = active;
		if (draft && !nested) this.notifySessionStarted(active);
		if (this.pendingCreations === 0) this.setState('ready');
		else this._onDidChange.fire();
	}

	invalidatePreparedThread(untitledSessionId: string, missing: IActiveSessionThread): void {
		const entry = this.materializations.get(untitledSessionId);
		if (!entry?.deferCatalog || entry.prepared !== missing) return;
		// A retry needs a new creation command, but the composer and its draft keep their identity.
		this.materializations.delete(untitledSessionId);
		this.untitledSessions = this.untitledSessions.map(draft => draft.untitledSessionId === untitledSessionId
			? { ...draft, creationId: generateUuid() } : draft);
		this._onDidChange.fire();
	}

	public cancelUntitledSessionPreparation(untitledSessionId: string): void {
		this.materializations.get(untitledSessionId)?.cancellation.cancel();
	}

	private notifySessionStarted(active: IActiveSessionThread): void {
		// Observe the live catalog model, which can predate the create reply.
		const session = this.getSession(active.session.sessionId);
		if (session && session.mainChat.get()?.threadId === active.threadId) this.started.fire(session);
	}

	completeBackgroundSend(untitledSessionId: string, active: IActiveSessionThread): void {
		if (this.isDisposed) return;
		this.materializations.delete(untitledSessionId);
		this.untitledSessions = this.untitledSessions.map(draft => draft.untitledSessionId === untitledSessionId
			? { ...draft, creationId: generateUuid(), creationKind: undefined, creationDocumentId: undefined } : draft);
		// Catalog refresh may already contain a newer projection of the accepted request.
		if (!this._sessions.some(session => session.sessionId === active.session.sessionId)) {
			this.owner(active.session.sessionId).catalog.publishCreated(active.session);
		}
		this.notifySessionStarted(active);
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
		const active = await this.createSession(title, workspace, background?.agent, background?.creationId ?? generateUuid(), background?.providerId, background?.creation);
		this.owner(active.session.sessionId).catalog.publishCreated(active.session);
		this.notifySessionStarted(active);
		if (background?.source === 'pullRequest' && background.creation.worktreeStart) {
			this.sessionAction.fire({ session: active.session, action: 'checkoutPullRequest' });
		}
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
		const session = this.getSession(sessionId);
		if (!session || !provider.pickDirectory) return undefined;
		return async () => {
			const path = await provider.pickDirectory!(backendSession(session, this.defaultProviderId));
			this.assertCurrentProvider(provider);
			return path;
		};
	}

	async getPrivateSessionFolder(sessionId: SessionId): Promise<string | undefined> {
		const key = sessionFolderKey(sessionId);
		const saved = this.storage?.get(key, StorageScope.PROFILE);
		if (saved) return saved;
		const folder = await this.ensureSessionFolder?.(sessionId, this.getSession(sessionId)?.title.get());
		if (folder) this.storage?.store(key, folder, StorageScope.PROFILE, StorageTarget.MACHINE);
		return folder;
	}

	canChangeDirectory(sessionId: SessionId, options?: { readonly ignoreActivity?: true; }): boolean {
		const session = this.getSession(sessionId);
		const root = session?.getChat(sessionId);
		const workspace = session?.workspace.get();
		const provider = this.providers.getProvider(parseSessionIdentity(sessionId, this.defaultProviderId).providerId);
		if (!session?.capabilities.get().supportsChangeDirectory || session.source || session.isArchived.get() !== false || !root || root.origin.get().type !== 'root'
			|| session.chats.get().some(chat => chat.isArchived.get() !== false)
			|| workspace && (workspace.authorityId !== 'local' || workspace.runtime) && !provider?.pickDirectory) return false;
		if (!options?.ignoreActivity && session.chats.get().some(isChatBusy)) return false;
		return !!provider?.changeDirectory && provider.canChangeDirectory?.({ replace: !!(session.workspace.get() ?? session.privateWorkspace.get()), multiple: session.chats.get().length > 1 }) === true;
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
		const current = this.getSession(sessionId);
		const expectedRoot = (current?.privateWorkspace.get() ?? current?.workspace.get())?.root;
		if (root === null && provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && this.ensureSessionFolder) {
			root = await this.getPrivateSessionFolder(sessionId) ?? null;
			if (root === expectedRoot) return;
		}
		await provider.changeDirectory!(parseSessionIdentity(sessionId, this.defaultProviderId).backendSessionId, root, generateUuid(), signal, expectedRoot);
		this.assertCurrentProvider(provider);
		await this.refresh();
	}

	getChatMoveDestinations(sessionId: SessionId, threadId: ThreadId): readonly ISession[] {
		const source = this.getSession(sessionId);
		const thread = source?.getChat(threadId);
		if (!source || source.source || source.isArchived.get() !== false || !thread || threadId === sessionId
			|| source.getChat(sessionId)?.isArchived.get() !== false
			|| thread.isArchived.get() !== false || thread.origin.get().type !== 'root'
			|| isChatBusy(thread)
			|| source.chats.get().some(chat => {
				const origin = chat.origin.get();
				return origin.type !== 'root' && origin.parentThreadId === threadId;
			})) return [];
		const provider = this.providers.getProvider(parseSessionIdentity(sessionId, this.defaultProviderId).providerId);
		if (!thread.capabilities.get().supportsMove || !provider?.moveChat || !provider.canMoveChat?.()) return [];
		// A conversation's managed worktree can differ from the Session's execution target.
		const workspace = source.privateWorkspace.get() ?? source.workspace.get();
		if (workspace === undefined) return [];
		return this._sessions.filter(session => {
			const target = session.workspace.get();
			return session.sessionId !== sessionId && !session.source && getSessionWindowMode(session) === getSessionWindowMode(source)
				&& session.isArchived.get() === false && session.providerId === source.providerId
				&& session.getChat(session.sessionId)?.isArchived.get() === false
				&& (workspace === null ? !session.privateWorkspace.get() && target === null : target?.root === workspace.root
					&& target.authorityId === workspace.authorityId
					&& target.runtime?.providerId === workspace.runtime?.providerId
					&& target.runtime?.workspace === workspace.runtime?.workspace);
		});
	}

	async moveChat(sessionId: SessionId, threadId: ThreadId, destination: SessionId): Promise<void> {
		if (!this.getChatMoveDestinations(sessionId, threadId).some(session => session.sessionId === destination)) {
			throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.list.moveChatUnavailable' }, 'This task cannot be moved to that session.'));
		}
		const provider = this.owner(sessionId);
		const identity = (id: string) => parseSessionIdentity(id, this.defaultProviderId).backendSessionId;
		await provider.moveChat!(identity(sessionId), identity(threadId), identity(destination), generateUuid());
		for (; ;) {
			// A catalog already being replaced may hold a snapshot from before the move.
			if (this._state === 'loading' && this.initializePromise) await this.initializePromise;
			this.assertCurrentProvider(provider);
			const generation = this.catalogGeneration;
			await Promise.all([provider.catalog.invalidate(sessionId), provider.catalog.invalidate(destination)]);
			if (this.catalogGeneration === generation) return;
		}
	}

	async archiveChat(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		const session = this.activeSession(sessionId);
		if (!session || session.getChat(threadId)?.isArchived.get() !== false) throw canceled();
		if (session.mainChat.get()?.threadId === threadId) return this.archiveSession(sessionId);
		const provider = this.owner(sessionId);
		if (!provider.archiveChat) throw new Error(localize('sessions.archiveChat.unsupported', 'This provider cannot archive an individual chat.'));
		await provider.catalog.archiveChat(session, threadId);
		this.assertCurrentProvider(provider);
		this.sessionAction.fire({ session, action: 'chatArchived' });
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

	async unarchiveSession(sessionId: SessionId, source?: 'restore'): Promise<void> {
		await this.initialize();
		await this.resolveSessions([sessionId]);
		const session = this.getSession(sessionId);
		if (session?.isArchived.get() !== true) throw new Error(localize('chatSession.archived.missing', 'Archived session is unavailable: {0}', sessionId));
		try {
			const provider = this.owner(sessionId);
			await provider.catalog.restore(session, async () => {
				// A reconnect may still be reading the archived row.
				while (this._state === 'loading' && this.initializePromise) {
					const pending = this.initializePromise;
					await pending;
					if (this.initializePromise === pending) break;
				}
			});
			this.sessionAction.fire({ session, action: source === 'restore' ? 'restored' : 'unarchived' });
			this._error = undefined;
			this._onDidChange.fire();
		} catch (error) {
			if (!this.isDisposed && !isCancellationError(error)) this.setError(error);
			throw error;
		}
	}

	async renameSession(sessionId: SessionId, title: string): Promise<void> {
		await this.initialize();
		const session = this.getSession(sessionId);
		if (!session) throw new Error(localize('chatSession.rename.missing', 'Open a session before renaming it.'));
		const generation = this.catalogGeneration;
		const provider = this.owner(sessionId);
		await provider.catalog.rename(session, title);
		if (this.isDisposed || generation !== this.catalogGeneration) return;
		this.sessionAction.fire({ session, action: 'renamed' });
		this._onDidChange.fire();
	}

	async deleteSession(sessionId: SessionId): Promise<void> {
		await this.initialize();
		const session = this.getSession(sessionId);
		if (!session) throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
		const dirty = this.services?.invokeFunction(accessor => accessor.getOptional(IWorkingCopyService)?.dirtyWorkingCopies);
		if (dirty && hasUnsavedSessionFiles(session, dirty)) {
			throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.directory.unsaved' }, 'The current working directory has unsaved changes.'));
		}
		const provider = this.owner(sessionId);
		this.deleting.set(sessionId, session);
		try {
			await provider.deleteSession(backendSession(session, this.defaultProviderId));
			this.assertCurrentProvider(provider);
			this.acceptSessionDeletion(sessionId);
		} finally {
			if (this.deleting.get(sessionId) === session) this.deleting.delete(sessionId);
		}
	}

	private acceptSessionDeletion(sessionId: SessionId): void {
		// The deleting window can receive the broadcast before the command completes.
		if (!this.owner(sessionId).catalog.deleteSession(sessionId)) return;
		this.storage?.remove(sessionWindowModeKey(sessionId), StorageScope.PROFILE);
		this.storage?.remove(sessionFolderKey(sessionId), StorageScope.PROFILE);
		for (const [id, target] of this.replacedDrafts) if (target.sessionId === sessionId) this.replacedDrafts.delete(id);
		const activeRemoved = this._active?.session.sessionId === sessionId;
		if (activeRemoved) {
			this._active = this.firstActiveThread();
			this.restoreSelection();
		}
		const deleted = this.deleting.get(sessionId);
		if (deleted) this.sessionAction.fire({ session: deleted, action: 'deleted' });
		this._onDidDeleteSession.fire(sessionId);
		this._onDidChange.fire();
		if (activeRemoved && !this.activeUntitledSession && this._active && !this._active.session.agentTree.get()) void this.hydrateSession(this._active.session.sessionId).catch(error => this.setError(error));
	}

	async setModel(model: ModelRef): Promise<void> {
		await this.initialize();
		await this.creationProvider().setModel(model);
		this._error = undefined;
		this._onDidChange.fire();
	}

	private async createSession(title: string, workspace: SessionWorkspaceSelection, agent?: ChatAgent, creationId: string = generateUuid(), providerId?: string, options?: ISessionCreateOptions, forkSource?: ISessionComposerState['forkSource'], folderTitle?: string): Promise<IActiveSessionThread> {
		this.pendingCreations++;
		this.setState('creating');
		try {
			const provider = this.creationProvider(workspace, providerId);
			let created: IActiveSessionThread;
			let windowMode = options?.windowMode ?? 'code';
			if (forkSource) {
				if (options?.token.isCancellationRequested) throw canceled();
				const source = this.activeSession(forkSource.sessionId);
				if (!source?.chats.get().some(chat => chat.threadId === forkSource.threadId && chat.isArchived.get() === false) || !source.capabilities.get().supportsFork || this.owner(source.sessionId) !== provider || !provider.forkChat) {
					throw new Error(localize('sessions.nestedChat.sourceUnavailable', 'The source session is unavailable.'));
				}
				windowMode = getSessionWindowMode(source);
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
				if (folder) this.storage?.store(sessionFolderKey(sessionIdentity(provider.id, created.session.sessionId, this.defaultProviderId)), folder, StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			this.assertCurrentProvider(provider);
			provider.catalog.recordWindowMode(sessionIdentity(provider.id, created.session.sessionId, this.defaultProviderId), windowMode);
			const session = provider.catalog.projectCreated(created.session, !forkSource && !!(options?.branchName || options?.worktreeStart));
			const threadId = threadIdentity(provider.id, created.threadId, this.defaultProviderId);
			// A session/changed event can publish the root before the create reply arrives.
			const published = provider.getSession(session.sessionId);
			return { session: published?.getChat(threadId) ? published : session, threadId };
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
			await provider.catalog.finish(session, state, reason);
			if (archiveOwner) this.sessionAction.fire({ session, action: 'archived' });
			if (this._active?.session.sessionId === sessionId) this._active = this.firstActiveThread();
			this.restoreSelection();
			this.setState('ready');
			if (this._active && !this._active.session.agentTree.get()) void this.hydrateSession(this._active.session.sessionId).catch(error => this.setError(error));
		} catch (error) {
			this.setError(error);
			throw error;
		}
	}

	private async restoreLegacyWindowModes(): Promise<void> {
		const { storage, projects } = this;
		const migrated = 'sessions.projectWindowModesMigrated';
		if (!storage || !projects || storage.get(migrated, StorageScope.PROFILE)) return;
		// Earlier desktop builds used profile access for both surfaces. Only an unambiguous
		// membership identifies the original mode. Pinning and subsequent moves never change it.
		const members = async (mode: 'chat' | 'code') => {
			const summaries = await projects.list(mode);
			return new Set((await Promise.all(summaries.map(async project => project.sessionIds
				?? (project.sessionCount ? (await projects.read(project.id, mode)).sessionIds : [])))).flat());
		};
		try {
			const [chat, code] = await Promise.all([members('chat'), members('code')]);
			if (this.isDisposed) return;
			for (const id of new Set([...chat, ...code])) {
				const key = sessionWindowModeKey(id);
				if (chat.has(id) === code.has(id) || storage.get(key, StorageScope.PROFILE)) continue;
				storage.store(key, chat.has(id) ? 'chat' : 'code', StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			storage.store(migrated, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		} catch {
			// Project history can be unavailable while the session catalog is usable. Retry on refresh.
		}
	}

	private async loadSessions(): Promise<void> {
		const generation = ++this.catalogGeneration;
		this._primaryCatalogReady = false;
		this.setState('loading');
		try {
			if (this.ensureSessionFolder && this.storage && this.projects) {
				await this.restoreLegacyWindowModes();
				if (this.isDisposed || generation !== this.catalogGeneration) return;
			}
			const providers = this.availableProviders();
			const primary = providers[0];
			this.pendingPages.clear();
			const hydrated = this._sessions.filter(session => session.agentTree.get() !== undefined).map(session => session.sessionId);
			const results = await Promise.allSettled(providers.map(provider => provider.catalog.reload(this._active?.session)));
			if (this.isDisposed || generation !== this.catalogGeneration) return;
			if (results.length && results.every(result => result.status === 'rejected')) throw results[0].reason;
			this._primaryCatalogReady = primary?.id === this.defaultProviderId && results[0]?.status === 'fulfilled' && (!primary.connectionStatus || primary.connectionStatus.get() === 'connected');
			const active = this._active;
			const sessions = this._sessions;
			const selected = sessions.find(session => session.sessionId === active?.session.sessionId && session.isArchived.get() === false);
			this._active = selected && active ? activeThread(selected, active.threadId) ?? this.firstActiveThread() : this.firstActiveThread();
			this.restoreSelection();
			this.setState('ready');
			for (const provider of providers) provider.catalog.flush();
			for (const sessionId of hydrated) void this.hydrateSession(sessionId).catch(error => this.setError(error));
			if (this._active) void this.hydrateSession(this._active.session.sessionId).catch(error => this.setError(error));
		} catch (error) {
			if (generation === this.catalogGeneration) this.setError(error);
		}
	}

	hasMoreSessions(archived: boolean): boolean {
		return this.availableProviders().some(provider => provider.catalog.hasMore(archived));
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
		await Promise.all(this.availableProviders().map(provider => provider.catalog.loadMore(archived)));
		if (generation !== this.catalogGeneration || this.isDisposed) throw canceled();
		this._onDidChange.fire();
	}

	async resolveSessions(ids: readonly SessionId[]): Promise<void> {
		const generation = this.catalogGeneration;
		const missing = new Map<ISessionsProvider, SessionId[]>();
		for (const id of new Set(ids)) {
			if (this.getSession(id)) continue;
			const provider = this.providers.getProvider(parseSessionIdentity(id, this.defaultProviderId).providerId);
			if (!provider?.listPage) continue;
			const group = missing.get(provider) ?? [];
			group.push(id);
			missing.set(provider, group);
		}
		if (!missing.size) return;
		await Promise.all(Array.from(missing, ([provider, ids]) => provider.catalog.resolve(ids)));
		if (generation !== this.catalogGeneration || this.isDisposed) return;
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
			return page.sessions.map(session => provider.catalog.project(session));
		})), signal);
		if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
		if (results.length && results.every(result => result.status === 'rejected')) throw results[0].reason;
		return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
	}

	private hydrateSession(sessionId: SessionId, timing: 'immediate' | 'afterNavigation' = 'immediate'): Promise<void> {
		return this.owner(sessionId).catalog.hydrateSession(sessionId, timing);
	}

	private restoreSelection(): void {
		if (this.activeUntitledSession || this._active) return;
		this._activeUntitledSessionId = this.untitledSessions[0]?.untitledSessionId;
	}

	getSessions(): ISession[] { return this.availableProviders().flatMap(provider => provider.getSessions()); }

	getSession(resource: URI | SessionId): ISession | undefined {
		const draftId = typeof resource === 'string' ? undefined : sessionResourceId(resource, 'draft');
		if (draftId) return this.getDraftSession(draftId);
		const id = typeof resource === 'string' ? resource : sessionResourceId(resource);
		if (!id) return undefined;
		try {
			const session = this.providers.getProvider(parseSessionIdentity(id, this.defaultProviderId).providerId)?.getSession(id);
			if (session || typeof resource === 'string') return session;
			for (const entry of this.materializations.values()) {
				if (entry.prepared?.session.sessionId === id) return entry.prepared.session;
			}
			return undefined;
		} catch { return undefined; }
	}

	private activeSession(id: SessionId): ISession | undefined {
		const session = this.getSession(id);
		return session?.isArchived.get() === false ? session : undefined;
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

function isChatBusy(chat: IChat): boolean {
	const execution = chat.executionStatus.get();
	const activity = chat.management.get()?.status;
	return execution === 'queued' || execution === 'running' || execution === 'waiting'
		|| activity === 'working' || activity === 'needsInput';
}

function firstActiveThread(sessions: readonly ISession[]): IActiveSessionThread | undefined {
	for (const session of sessions) {
		if (session.isArchived.get() !== false) continue;
		const activeChats = session.chats.get().filter(chat => chat.isArchived.get() === false);
		const thread = getMainChat(session, activeChats) ?? activeChats[0];
		if (thread) return { session, threadId: thread.threadId };
	}
	return undefined;
}

function activeThread(session: ISession, threadId: ThreadId): IActiveSessionThread | undefined {
	return session.getChat(threadId)?.isArchived.get() === false ? { session, threadId } : undefined;
}

function sameModel(left: ModelRef | null | undefined, right: ModelRef | null | undefined): boolean {
	return left?.provider === right?.provider && left?.model === right?.model;
}
