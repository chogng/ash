import type { URI } from '../../../../base/common/uri.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from './agentHostSessionsProvider.js';
import type { Event } from '../../../../base/common/event.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { SessionArchiveReason } from '../../../../platform/agentHost/common/agent.js';
import { isWeb } from '../../../../base/common/platform.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ChatCreationKind, IActiveSessionThread, IUntitledChatSession, ISession, SessionEnvironmentSelection, ModelRef, SessionId, ThreadId } from '../../../services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../../services/sessions/common/workspaceSelection.js';
import type { ChatAgent, StartTurnOptions, TaskSlashCommandName, Thread } from '../../../services/chat/common/chatService.js';
import type { ISessionCreateOptions, ISessionsProvider } from './sessionsProvider.js';
import type { AgentBot } from './agentBot.js';

/** A feature may own replies to its durable workflow threads. */
export interface IThreadRequestHandler {
	validate?(request: Pick<StartTurnOptions, 'contexts' | 'skills'>, thread: Thread): void;
	/** True for a durable conversation whose replies require this role's capability. */
	ownsThread(thread: Thread): boolean;
	submit(thread: Thread, request: {
		readonly text: string;
		readonly commandId: string;
	}): Promise<void>;
}

export type SessionsManagementState = 'loading' | 'ready' | 'creating' | 'stopping' | 'archiving' | 'error';

export type UntitledSessionWorkspace = Pick<IUntitledChatSession, 'workspace' | 'projectId' | 'devContainer' | 'branchName'>;

/** Owns canonical Session management, active selection, and window-local untitled Chats. */
export interface ISessionsManagementService {
	/** Changes on explicit selection, including leaving and returning to the same Thread. */
	readonly navigationRevision: number;
	readonly onDidChange: Event<void>;
	readonly onDidReplaceSession: Event<{ readonly from: ISession; readonly to: ISession; }>;
	getDraftSession(id: string): ISession | undefined;
	getSessionForChatResource(resource: URI, reader?: import('../../../../base/common/observable.js').IReader): { session: ISession; chat: import('../../../services/sessions/common/session.js').IChat } | undefined;
	createNewSession(...args: Parameters<ISessionsManagementService['createUntitledSession']>): ISession;
	createNewChat(...args: Parameters<ISessionsManagementService['createUntitledSession']>): import('../../../services/sessions/common/session.js').IChat;
	sendRequest(request: StartTurnOptions, chat: import('../../../services/chat/common/chatService.js').IChatService): Promise<void>;
	readonly onDidChangeSessions: Event<import('./sessionsProvider.js').ISessionChangeEvent>;
	/** A provider confirmed deletion. Missing rows in a partial catalog do not fire this event. */
	readonly onDidDeleteSession: Event<SessionId>;
	readonly sessions: readonly ISession[];
	getSessions(): ISession[];
	getSession(resource: URI | SessionId): ISession | undefined;

	/** Resolve stored identities before treating a partial catalog as evidence of deletion. */
	resolveSessions?(ids: readonly SessionId[]): Promise<void>;
	hasMoreSessions?(archived: boolean): boolean;
	loadMoreSessions?(archived: boolean): Promise<void>;
	searchSessions?(text: string, signal: AbortSignal): Promise<readonly ISession[]>;
	/** The primary host returned its initial page. Older records may still be unloaded. */
	readonly primaryCatalogReady: boolean;
	readonly active: IActiveSessionThread | undefined;
	readonly untitledSessions: readonly IUntitledChatSession[];
	/** Keeps draft identity resolvable after materialization, independently of foreground selection. */
	readonly materializedSessions: IObservable<ReadonlyMap<string, { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly sideThread?: true; }>>;
	readonly activeUntitledSession: IUntitledChatSession | undefined;
	readonly state: SessionsManagementState;
	readonly error: string | undefined;
	initialize(): Promise<void>;
	refresh(): Promise<void>;
	/** Reads the current provider record without changing the catalog or foreground selection. */
	readCatalog(sessionId: SessionId): Promise<ISession | undefined>;
	/** Hydrates the requested catalog directories, or all if omitted, without navigating. */
	whenDirectoriesReady(signal?: AbortSignal, sessionIds?: readonly SessionId[]): Promise<void>;
	listAgents(providerId?: string): Promise<readonly ChatAgent[]>;
	listAgentBots?(target: { readonly projectId?: string; readonly sessionId?: string; readonly providerId?: string; }): Promise<readonly AgentBot[]>;
	registerThreadRequestHandler(handler: IThreadRequestHandler): IDisposable;
	getThreadRequestHandler?(thread: Thread): IThreadRequestHandler | undefined;
	/** Hydrates a thread. The Agents window commits its own foreground choice after hydration. */
	prepareThread(sessionId: SessionId, threadId: ThreadId): Promise<void>;
	openThread(sessionId: SessionId, threadId: ThreadId): Promise<void>;
	selectThread(sessionId: SessionId, threadId: ThreadId): void;
	interruptThread(sessionId: SessionId, threadId: ThreadId): Promise<void>;
	/** Background presentations can retain a draft without changing foreground selection. */
	createUntitledSession(title?: string, workspace?: SessionWorkspaceSelection, providerId?: string, activate?: boolean, forkSource?: IUntitledChatSession['forkSource'], options?: { readonly mode?: IUntitledChatSession['mode']; readonly devContainer?: boolean; readonly projectId?: string; }): IUntitledChatSession;
	resolveNewSessionTarget(): Promise<{ readonly providerId: string; readonly workspace: SessionWorkspaceSelection; readonly devContainer?: boolean; readonly projectId?: string; }>;
	restoreUntitledSession(session: IUntitledChatSession): void;
	selectUntitledSession(untitledSessionId: string): void;
	/** Automatic release leaves a foreground draft or pending first materialization alone. */
	discardUntitledSession(untitledSessionId: string, options?: { readonly onlyIfParked: true; }): void;
	/** A prepared conversation already has its project, but a retry can change the artifact request. */
	canEditUntitledSessionContext(untitledSessionId: string, field: 'projectId' | 'creationKind'): boolean;
	setUntitledSessionCreationKind(untitledSessionId: string, kind: ChatCreationKind | undefined): boolean;
	setUntitledSessionModel(untitledSessionId: string, model: ModelRef | undefined, effort?: IUntitledChatSession['reasoningEffortSelection']): void;
	setUntitledSessionDefaultModel(untitledSessionId: string, model: ModelRef | undefined, defaults: NonNullable<IUntitledChatSession['modelDefaults']>, unavailableModel?: ModelRef): void;
	setUntitledSessionReasoningEffort(untitledSessionId: string, effort: NonNullable<IUntitledChatSession['reasoningEffortSelection']> | null): void;
	setUntitledSessionAgent(untitledSessionId: string, agent: ChatAgent | undefined, taskCommand?: TaskSlashCommandName): void;
	/** Updates an unsent Ash Chat's project membership independently of its execution workspace. */
	setUntitledSessionProject(untitledSessionId: string, projectId: string | undefined): boolean;
	/** Resolves the draft's previous selection for an environment against its current provider. */
	resolveUntitledSessionWorkspace(untitledSessionId: string, provider: ISessionsProvider, environmentId?: string): Promise<UntitledSessionWorkspace | undefined>;
	setUntitledSessionWorkspace(untitledSessionId: string, workspace: SessionWorkspaceSelection | undefined, options?: { readonly devContainer?: boolean; readonly branchName?: string; readonly providerId?: string; readonly environment?: SessionEnvironmentSelection; readonly clearEnvironment?: boolean; readonly projectId?: string; }): void;
	/** Organization and first send share one creation; creating a durable identity does not submit a request. */
	materializeUntitledSession(untitledSessionId: string, signal?: AbortSignal, options?: { readonly deferCatalog: true; readonly folderTitle?: string; }): Promise<IActiveSessionThread>;
	cancelUntitledSessionPreparation(untitledSessionId: string): void;
	invalidatePreparedThread(untitledSessionId: string, missing: IActiveSessionThread): void;
	promoteUntitledSession(untitledSessionId: string, active: IActiveSessionThread): void;
	/** Publishes the sent Session and re-arms the same composer for a different Session. */
	completeBackgroundSend(untitledSessionId: string, active: IActiveSessionThread): void;
	ensureActiveThread(): Promise<IActiveSessionThread>;
	startNewSession(title?: string, background?: { readonly workspace: SessionWorkspaceSelection; readonly providerId: string; readonly creation: ISessionCreateOptions; readonly creationId?: string; readonly agent?: ChatAgent; }): Promise<IActiveSessionThread>;
	stopSession(sessionId: SessionId): Promise<void>;
	/** A pending archive can hide the list row while the durable Session stays active. */
	readonly pendingArchives: IObservable<ReadonlySet<SessionId>>;
	archiveSession(sessionId: SessionId, reason?: SessionArchiveReason): Promise<void>;
	/** Restores the canonical catalog entry without changing foreground selection or drafts. */
	unarchiveSession(sessionId: SessionId): Promise<void>;
	deleteSession(sessionId: SessionId): Promise<void>;
	renameSession(sessionId: SessionId, title: string): Promise<void>;
	getChatMoveDestinations?(sessionId: SessionId, threadId: ThreadId): readonly ISession[];
	/** Ignore temporary activity when deciding whether to offer a disabled menu action. */
	/** A host-owned directory picker, when the Session uses a provider filesystem. */
	getDirectoryPicker?(sessionId: SessionId): (() => Promise<string | undefined>) | undefined;
	readonly hasDefaultSessionFolder?: boolean;
	getPrivateSessionFolder?(sessionId: SessionId): Promise<string | undefined>;
	canChangeDirectory?(sessionId: SessionId, options?: { readonly ignoreActivity?: true; }): boolean;
	canClearDirectory?(sessionId: SessionId): boolean;
	changeDirectory?(sessionId: SessionId, root: string | null, signal?: AbortSignal): Promise<void>;
	moveChat?(sessionId: SessionId, threadId: ThreadId, destination: SessionId): Promise<void>;
	setModel(model: ModelRef): Promise<void>;
}

export const ISessionsManagementService = createServiceIdentifier<ISessionsManagementService>('sessionsManagementService');

/** An indexed miss is authoritative for the current catalog, even while more pages are loading. */
export function getSessionById(management: ISessionsManagementService, id: SessionId | undefined): ISession | undefined {
	if (id === undefined) { return undefined; }
	return management.getSession ? management.getSession(id) : management.sessions.find(session => session.sessionId === id);
}

/** A folder allocated at first send is unavailable to pre-send file tools. */
export function hasSelectedCodeWorkspace({ providerId, projectId, workspace }: IUntitledChatSession): boolean {
	return (isWeb || !!projectId || (!!providerId && providerId !== LOCAL_AGENT_HOST_PROVIDER_ID))
		&& workspace.type !== 'current'
		&& (workspace.type !== 'multiple' || workspace.folders.length > 0);
}
