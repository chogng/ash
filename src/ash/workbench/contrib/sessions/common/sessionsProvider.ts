import type { URI } from '../../../../base/common/uri.js';
import type { Event } from '../../../../base/common/event.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { IActiveSessionThread, ISession, ModelRef, SessionId, ThreadId } from '../../../services/sessions/common/session.js';
import type { SessionExecutionTarget, SessionWorkspaceSelection } from '../../../services/sessions/common/workspaceSelection.js';
import type { ChatAgent, DirectoryChatAgent } from '../../../services/chat/common/chatService.js';
import type { IAutomationStore } from '../../../services/automation/common/automationService.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { AgentRoleCatalog, SessionCatalogCursor, SessionCatalogPage, SessionArchiveReason, SessionAccess, SessionWorktreeStart } from '../../../../platform/agentHost/common/agent.js';
import type { GitWorktreeWatchEvent } from '../../../../platform/git/common/localGitService.js';

export interface ISessionWorktree {
	readonly label: string;
	readonly target: SessionExecutionTarget;
	readonly repository?: SessionExecutionTarget;
}

export interface ISessionWorktreeQueryOptions {
	readonly includeOtherRepositories?: boolean;
	readonly onSourceWorktrees?: (worktrees: readonly ISessionWorktree[]) => void;
}

export interface ISessionCreateOptions {
	readonly windowMode?: 'chat' | 'code';
	readonly access?: SessionAccess;
	readonly agentId?: string;
	/** The caller binds directly to the new thread and needs only its catalog record. */
	readonly catalogOnly?: true;
	/** The provider publishes the session on its first accepted request. */
	readonly deferCatalog?: true;
	readonly automaticTitle?: true;
	readonly devContainer?: boolean;
	readonly branchName?: string;
	readonly worktreeStart?: SessionWorktreeStart;
	readonly environmentVariables?: Readonly<Record<string, string>>;
	readonly additionalFolders?: readonly SessionExecutionTarget[];
	readonly projectFiles?: readonly SessionExecutionTarget[];
	readonly token: CancellationToken;
}

export interface ISessionsProviderAutomations extends IAutomationStore {
	/** Resolve a tool receipt on this provider without exposing the catalogue's composite ID format. */
	getAutomationByBackendId?(id: string): ReturnType<IAutomationStore['getAutomation']>;
}

export interface ISessionsPage {
	readonly sessions: readonly ISession[];
	readonly nextCursor?: SessionCatalogCursor;
}

export interface ISessionChangeEvent {
	readonly added: readonly ISession[];
	readonly changed: readonly ISession[];
	readonly removed: readonly ISession[];
}

/** Adapts one backend into frontend Session and Chat objects. */
export interface ISessionsProvider extends IDisposable {
	/** Optional authenticated sandbox backend. A provider resolves only its own sessions. */
	readonly cloudSandbox?: {
		readonly accountId: string;
		getEnvironmentId(session: ISession, reader: import('../../../../base/common/observable.js').IReader | undefined): string | undefined;
	};
	getSessions(): ISession[];
	getSession(resource: URI | SessionId): ISession | undefined;
	readonly catalog: import('./providerSessionCatalog.js').ProviderSessionCatalog;
	readonly onDidReplaceSession: Event<ISessionReplacement>;
	sendRequest(sessionId: SessionId, resource: URI, options: SessionRequestOptions): Promise<void>;
	readonly onDidChangeSessions: Event<ISessionChangeEvent>;
	/** Borrowed scope used by conversation owners to construct provider-scoped presentation. */
	readonly instantiationService?: import('../../../../platform/instantiation/common/instantiation.js').IInstantiationService;
	readonly id: string;
	readonly label: string;
	readonly order: number;
	/** This provider's connection scope mounts and retires its Session directories. */
	readonly ownsSessionFileSystem?: boolean;
	readonly automations?: ISessionsProviderAutomations;
	readonly connectionStatus?: IObservable<'connecting' | 'connected' | 'disconnected'>;
	/** The catalog and its detail subscriptions must be read again; selection remains frontend-owned. */
	readonly onDidChangeCatalog: Event<void>;
	readonly onDidChangeSession: Event<{ sessionId: SessionId; detailChanged: boolean; }>;
	/** Permanent deletion, independent of catalog paging or connection state. */
	readonly onDidDeleteSession?: Event<SessionId>;
	list(): Promise<readonly ISession[]>;
	listPage?(page: SessionCatalogPage): Promise<ISessionsPage>;
	listByIds?(ids: readonly SessionId[]): Promise<readonly ISession[]>;
	listAgents(): Promise<readonly DirectoryChatAgent[]>;
	readRoleCatalog?(): Promise<AgentRoleCatalog>;
	readCatalog(sessionId: SessionId, previous?: ISession): Promise<ISession | undefined>;
	/** Acquires one detail lease per Session; concurrent callers share the in-flight acquisition. */
	subscribe(session: ISession): Promise<ISession>;
	/** Cancels pending acquisition and releases it before the next lease can be acquired. */
	unsubscribe(sessionId: SessionId): Promise<void>;
	currentWorkspace(): SessionWorkspaceSelection;
	/** Probes an inherited directory without prompting or changing its grant. */
	canReuseWorkspace?(target: SessionExecutionTarget, devContainer?: boolean): Promise<boolean>;
	/** Available checkouts on this provider's host. The selected source can be published before the full catalog. */
	getWorktrees?(workspace: SessionExecutionTarget, token: CancellationToken, options?: ISessionWorktreeQueryOptions): Promise<readonly ISessionWorktree[]>;
	watchWorktrees?(workspace: SessionExecutionTarget, listener: (event: GitWorktreeWatchEvent) => void): IDisposable | undefined;
	/** Creation identity is stable across retries; model defaults are applied by the first Turn's owner. */
	create(title: string, workspace: SessionWorkspaceSelection, agent?: ChatAgent, creationId?: string, options?: ISessionCreateOptions): Promise<IActiveSessionThread>;
	/** Creates a new root conversation in an existing session. */
	createNewChat?(sessionId: SessionId, title?: string): Promise<import('../../../services/sessions/common/session.js').IChat>;
	forkChat?(sessionId: SessionId, threadId: ThreadId, title: string, creationId: string): Promise<IActiveSessionThread>;
	canMoveChat?(): boolean;
	pickDirectory?(session: ISession): Promise<string | undefined>;
	canChangeDirectory?(options?: { readonly replace: boolean; readonly multiple: boolean; }): boolean;
	canClearDirectory?(): boolean;
	changeDirectory?(sessionId: SessionId, root: string | null, commandId: string, signal?: AbortSignal, expectedRoot?: string): Promise<void>;
	moveChat?(sessionId: SessionId, threadId: ThreadId, destination: SessionId, commandId: string): Promise<void>;
	setModel(model: ModelRef): Promise<void>;
	archiveSession(session: ISession, reason?: SessionArchiveReason): Promise<ISession>;
	archiveChat?(session: ISession, threadId: ThreadId): Promise<ISession>;
	deleteSession(session: ISession): Promise<void>;
	renameSession(session: ISession, title: string): Promise<ISession>;
	unarchiveSession(session: ISession): Promise<ISession>;
	stop(session: ISession): Promise<ISession>;
	interrupt(session: ISession, threadId: ThreadId): Promise<void>;
}

export type SessionRequestOptions = Omit<import('../../../services/chat/common/chatService.js').StartTurnOptions, 'sessionId' | 'threadId'> & {
	/** Session-scoped intent, consumed before dispatch to the provider. */
	readonly requestAction?: 'createPullRequest' | 'createDraftPullRequest' | 'fixCIChecks';
	readonly delivery?: 'queue' | { readonly turnId: string; };
};

export interface ISessionReplacement {
	readonly from: ISession;
	readonly to: ISession;
	readonly chat: import('../../../services/sessions/common/session.js').IChat;
	readonly sideThread?: true;
}
