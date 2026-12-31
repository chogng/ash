import { artifactKinds } from '../../../../platform/agentHost/common/agent.js';
import type { SessionExecutionTarget, SessionWorkspaceSelection } from './workspaceSelection.js';
import type { AgentSessionActivity as SessionManagementInfo } from '../../../../platform/agentHost/common/agent.js';
export type { AgentSessionActivity as SessionManagementInfo } from '../../../../platform/agentHost/common/agent.js';
import type { ApprovalMode, ChatAgent, ModelRef, SessionId, TaskSlashCommandName, ThreadId } from '../../chat/common/chatService.js';
import type { TurnChangeFile, TurnChangeSetSummary } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import type { IObservable, IReader } from '../../../../base/common/observable.js';
import { extUri, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import type { ThemeIcon } from '../../../../base/common/themables.js';
import type { ModelReasoningEffort } from '../../../../platform/models/common/agentModels.js';
import type { ISessionArtifact } from '../../../../platform/agentHost/common/sessionArtifacts.js';
import { ASH_REMOTE_SCHEME, withRemoteWorkspacePath } from '../../../../platform/remote/common/remote.js';

export const enum SessionChangesetOperationScope {
	Changeset = 'changeset',
	Resource = 'resource',
	Range = 'range',
}

export const enum SessionChangesetOperationStatus {
	Idle = 'idle',
	Running = 'running',
	Error = 'error',
	Disabled = 'disabled',
}

export interface ISessionChangesetOperation {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly icon?: ThemeIcon;
	readonly group?: string;
	readonly scopes: SessionChangesetOperationScope[];
	readonly status: SessionChangesetOperationStatus;
}

export type ISessionChangesetOperationTarget = { readonly kind: 'resource'; readonly resource: URI; };

/** A captured file keeps its review identity separate from its two content resources. */
export interface ISessionFileChange {
	readonly uri: URI;
	readonly originalUri: URI;
	readonly modifiedUri: URI;
	readonly insertions: number;
	readonly deletions: number;
	readonly summary: TurnChangeSetSummary;
	readonly file: TurnChangeFile;
}

/** A read-only snapshot of a Turn capture; backend state remains owned by ChatService. */
export interface ISessionChangeset {
	readonly id: string;
	readonly resource?: URI;
	readonly label: string;
	readonly isEnabled: IObservable<boolean>;
	readonly isDefault: IObservable<boolean>;
	readonly isLoadingChanges: IObservable<boolean>;
	readonly changes: IObservable<readonly ISessionFileChange[]>;
	readonly operations: IObservable<readonly ISessionChangesetOperation[]>;
	readonly originalCheckpointRef: IObservable<string | undefined>;
	readonly modifiedCheckpointRef: IObservable<string | undefined>;
	readonly capabilities?: { readonly review?: boolean; };
	invokeOperation(operationId: string, target?: ISessionChangesetOperationTarget, meta?: Record<string, unknown>): Promise<void>;
}

export function createSessionFileChange(summary: TurnChangeSetSummary, file: TurnChangeFile): ISessionFileChange {
	const uri = URI.from({
		scheme: 'ash-turn-diff', path: `/${summary.changeSetId}/${file.path}`,
		query: `session=${encodeURIComponent(summary.sessionId)}&thread=${encodeURIComponent(summary.threadId)}&revision=${summary.revision}`,
	});
	return {
		uri, originalUri: uri.with({ query: `${uri.query}&side=before` }), modifiedUri: uri.with({ query: `${uri.query}&side=after` }),
		insertions: file.additions, deletions: file.deletions, summary, file,
	};
}

/** A captured file and both of its comparison sides share one revision identity. */
export function matchesSessionFileChange(change: Pick<ISessionFileChange, 'uri' | 'originalUri' | 'modifiedUri'>, resource: URI): boolean {
	return extUri.isEqual(change.uri, resource) || extUri.isEqual(change.originalUri, resource) || extUri.isEqual(change.modifiedUri, resource);
}

// Shared Chat identities live below Sessions so both window modes use one contract.
export type { ApprovalMode, ModelRef, SessionId, ThreadId } from '../../chat/common/chatService.js';

export type ThreadOrigin =
	| { readonly type: 'root'; }
	| { readonly type: 'sideChat'; readonly parentThreadId: ThreadId; readonly parentSequence: number; readonly sourceTurnId: string; readonly contextThreadId: ThreadId; readonly contextSequence: number; readonly presentation?: 'sideBySide' | 'inline' | null; readonly selection?: string | null; }
	| { readonly type: 'fork'; readonly parentThreadId: ThreadId; readonly parentSequence: number; }
	| { readonly type: 'rewind'; readonly parentThreadId: ThreadId; readonly parentSequence: number; readonly beforeTurnId: string; }
	| { readonly type: 'agentSpawn'; readonly parentThreadId: ThreadId; readonly parentSequence: number; readonly delegationId: string; };
export type SessionMembershipStatus = 'active' | 'archived';

export const enum SessionStatus {
	Untitled,
	InProgress,
	NeedsInput,
	Completed,
	Error,
}

export const enum ChatInteractivity {
	Full = 'full',
	DraftOnly = 'draft-only',
	ReadOnly = 'read-only',
	Hidden = 'hidden',
}

export interface ISessionCapabilities {
	/** The provider already handles setup tasks when it creates a worktree. */
	readonly runsWorktreeCreatedTasks?: boolean;
	readonly supportsMultipleChats: boolean;
	readonly supportsIndependentChatReadState: boolean;
	readonly supportsFork: boolean;
	readonly supportsRename: boolean;
	readonly supportsDelete: boolean;
	readonly supportsMoveChat: boolean;
	readonly supportsChangeDirectory: boolean;
}

export const enum ChatModelSource {
	Chosen = 'chosen',
	CarriedOver = 'carriedOver',
}

export interface IChatCapabilities {
	readonly supportsFork: boolean;
	readonly supportsMove: boolean;
}

export interface IChatCheckpoints {
	readonly firstCheckpointRef: string;
	readonly lastCheckpointRef: string;
}

export function isInlineFollowUp(origin: ThreadOrigin): origin is Extract<ThreadOrigin, { type: 'sideChat'; }> {
	return origin.type === 'sideChat' && origin.presentation === 'inline';
}
export type AgentThreadExecutionStatus = 'idle' | 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
export type AgentWaitingReason = 'approval' | 'userInput' | 'capability';

export interface AgentTreeNode {
	readonly threadId: ThreadId;
	readonly threadSequence: number;
	readonly title: string;
	readonly origin: ThreadOrigin;
	readonly membershipStatus: SessionMembershipStatus;
	readonly executionStatus: AgentThreadExecutionStatus;
	readonly currentTurnId?: string;
	readonly waitingReason?: AgentWaitingReason;
	readonly goal?: {
		readonly goalId: string;
		readonly objective: string;
		readonly status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
		readonly tokenBudget?: number | null;
		readonly tokensUsed: number;
	};
	readonly usage: {
		readonly inputTokens: number;
		readonly outputTokens: number;
	};
	readonly role?: {
		readonly name: string;
		readonly selectionReason: 'explicit' | 'automatic';
	};
	readonly result?: {
		readonly status: string;
		readonly summary: string;
	};
	readonly joins: readonly { readonly status: 'waiting' | 'satisfied'; }[];
	readonly children: readonly AgentTreeNode[];
}

export function findAgentNode(nodes: readonly AgentTreeNode[], threadId: ThreadId): AgentTreeNode | undefined {
	for (const node of nodes) {
		if (node.threadId === threadId) return node;
		const child = findAgentNode(node.children, threadId);
		if (child) return child;
	}
	return undefined;
}

/** Opaque catalog identity; opening always returns to the host's captured Session/Thread target. */
export function sessionResource(kind: 'draft' | 'session' | 'thread', id: string, threadId?: string): URI {
	return URI.from({ scheme: 'ash-agent-session', path: `/${kind}/${encodeURIComponent(id)}`, query: threadId === undefined ? '' : new URLSearchParams({ threadId }).toString() });
}

export function sessionResourceId(resource: URI, expectedKind: 'session' | 'draft' = 'session'): string | undefined {
	if (resource.scheme !== 'ash-agent-session' || resource.authority || resource.query || resource.fragment) return undefined;
	const [, kind, encoded, extra] = resource.path.split('/');
	if (kind !== expectedKind || !encoded || extra !== undefined) return undefined;
	try {
		const id = decodeURIComponent(encoded);
		return sessionResource(expectedKind, id).path === resource.path ? id : undefined;
	} catch { return undefined; }
}

/** Stable for the lifetime of a thread in its provider's catalog. */
export interface IChat {
	readonly sessionId: SessionId;
	readonly resource: URI;
	readonly threadId: ThreadId;
	readonly createdAt?: Date;
	readonly privateWorkspace: IObservable<ISessionWorkspace | undefined>;
	readonly ownWorkspace: IObservable<ISessionWorkspace | null | undefined>;
	readonly gitBranch: IObservable<ISessionGitBranch | undefined>;
	readonly recap: IObservable<string | undefined>;
	readonly title: IObservable<string | undefined>;
	readonly management: IObservable<SessionManagementInfo | undefined>;
	readonly status: IObservable<SessionStatus>;
	readonly isArchived: IObservable<boolean>;
	readonly isRead: IObservable<boolean>;
	readonly modelSource: IObservable<ChatModelSource | undefined>;
	readonly interactivity: IObservable<ChatInteractivity>;
	readonly capabilities: IObservable<IChatCapabilities>;
	readonly modelId: IObservable<string | undefined>;
	readonly mode: IObservable<{ readonly id: string; readonly kind: string; } | undefined>;
	readonly permissionLevel: IObservable<ApprovalMode>;
	readonly changes: IObservable<readonly ISessionFileChange[]>;
	readonly changesets: IObservable<readonly ISessionChangeset[] | undefined>;
	readonly checkpoints: IObservable<IChatCheckpoints | undefined>;
	readonly workspace: IObservable<ISessionWorkspace | null | undefined>;
	readonly updatedAt: IObservable<Date | undefined>;
	readonly executionStatus: IObservable<AgentThreadExecutionStatus | undefined>;
	readonly origin: IObservable<ThreadOrigin>;
}

/** The creating surface owns the entire session, including its child threads. */
export function getSessionWindowMode(session: ISession): 'chat' | 'code' {
	return session.windowMode ?? session.composer?.mode ?? session.memoryNamespace ?? 'code';
}

export type ISessionChangesSummary = TurnChangeSetSummary['statistics'];

export interface ISession {
	/** Net file changes at the latest known checkpoint of the main chat. */
	readonly changesSummary?: IObservable<ISessionChangesSummary | undefined>;
	/** Presentation ownership is independent of workspace access and memory permissions. */
	readonly windowMode?: 'chat' | 'code';
	readonly composer?: ISessionComposerState;
	/** Changes after an accepted update even when the model retains its identity. */
	readonly revision: number;
	readonly memoryNamespace?: 'chat' | 'code';
	readonly backendSessionId?: string;
	readonly application?: ISessionApplication;
	/** Set when the provider created this session in a managed worktree. */
	readonly isWorktree?: boolean;
	readonly source?: 'automation';
	readonly privateWorkspace: IObservable<ISessionWorkspace | undefined>;
	readonly fileFolders: IObservable<readonly ISessionWorkspace[] | undefined>;
	readonly nextApprovalMode: IObservable<ApprovalMode>;
	readonly artifacts?: IObservable<readonly ISessionArtifact[]>;
	readonly agentTree: IObservable<readonly AgentTreeNode[] | undefined>;
	readonly sessionId: SessionId;
	readonly providerId: string;
	readonly resource: URI;
	readonly title: IObservable<string>;
	readonly providerLabel: IObservable<string | undefined>;
	readonly management: IObservable<SessionManagementInfo | undefined>;
	readonly status: IObservable<SessionStatus>;
	readonly workspace: IObservable<ISessionWorkspace | null | undefined>;
	readonly isArchived: IObservable<boolean>;
	readonly isRead: IObservable<boolean>;
	readonly updatedAt: IObservable<Date | undefined>;
	readonly capabilities: IObservable<ISessionCapabilities>;
	readonly modelId: IObservable<string | undefined>;
	readonly mode: IObservable<{ readonly id: string; readonly kind: string; } | undefined>;
	readonly permissionLevel: IObservable<ApprovalMode>;
	readonly model: IObservable<ModelRef | null | undefined>;
	readonly chats: IObservable<readonly IChat[]>;
	readonly mainChat: IObservable<IChat | undefined>;
	getChat(threadId: ThreadId): IChat | undefined;
}

export type SessionGitBranch = { readonly kind: 'current' | 'target'; readonly name: string; };

export interface ISessionGitBranch {
	readonly value: IObservable<SessionGitBranch | undefined>;
	/** Loads branch metadata from a known directory. An opened preview may also resolve the directory from Thread history. */
	resolve(options?: { readonly allowHistoryRead?: true; }): void;
}

/** Unhydrated chats inherit the session directory. An explicit null means the chat has no directory. */
export function chatExecutionWorkspace(session: ISession, chat: IChat | undefined): ISessionWorkspace | null | undefined {
	return chat ? chat.workspace.get() : session.privateWorkspace.get() ?? session.workspace.get();
}

/** Session-wide repository views follow the root Thread's checkout. */
export function sessionExecutionWorkspace(session: ISession): ISessionWorkspace | null | undefined {
	return chatExecutionWorkspace(session, session.mainChat.get());
}

/** Execution directory supplied by the Session or hydrated Thread domain snapshot. */
export interface ISessionWorkspace {
	/** Local sentinel or canonical remote URI authority, never a bare SSH alias. */
	readonly authorityId: string;
	readonly root: string;
	readonly runtime?: { readonly providerId: string; readonly workspace: string; readonly hostAuthority?: string; };
}

/** Provider authorities are opaque resource identities. SessionDirectory supplies routing/permissions. */
export function sessionWorkspaceUri(workspace: ISessionWorkspace): URI {
	if (workspace.authorityId === 'local') { return URI.file(workspace.root); }
	return withRemoteWorkspacePath(URI.from({ scheme: ASH_REMOTE_SCHEME, authority: workspace.authorityId }), workspace.root);
}

/** Includes private chat folders and checkouts owned by individual threads. */
export function hasUnsavedSessionFiles(session: ISession, dirty: readonly { readonly resource: URI; }[]): boolean {
	if (!dirty.length) return false;
	const roots = [session.privateWorkspace.get() ?? session.workspace.get(), ...session.chats.get().map(chat => chat.privateWorkspace.get() ?? chat.workspace.get())]
		.flatMap(folder => folder ? [sessionWorkspaceUri(folder)] : []);
	return dirty.some(copy => roots.some(root => extUriBiasedIgnorePathCase.isEqualOrParent(copy.resource, root)));
}

/** Keeps the execution folder first when presenting the Session's file access. */
export function sessionFileWorkspaces(session: ISession, workspace: ISessionWorkspace | null | undefined): readonly ISessionWorkspace[] {
	if (!workspace) return [];
	const uri = sessionWorkspaceUri(workspace);
	return [workspace, ...(session.fileFolders.get() ?? []).filter(folder =>
		!extUriBiasedIgnorePathCase.isEqual(uri, sessionWorkspaceUri(folder)))];
}

const qualifiedSessionPrefix = 'ash-session:';

/** Window identities isolate identical backend identifiers without changing protocol identities. */
export function sessionIdentity(providerId: string, backendSessionId: string, defaultProviderId: string): string {
	return providerId === defaultProviderId ? backendSessionId : `${qualifiedSessionPrefix}${encodeURIComponent(providerId)}/${encodeURIComponent(backendSessionId)}`;
}

export function parseSessionIdentity(sessionId: string, defaultProviderId: string): { readonly providerId: string; readonly backendSessionId: string; } {
	if (!sessionId.startsWith(qualifiedSessionPrefix)) return { providerId: defaultProviderId, backendSessionId: sessionId };
	const separator = sessionId.indexOf('/', qualifiedSessionPrefix.length);
	if (separator < 0) throw new Error('Invalid qualified Session identity');
	const providerId = decodeURIComponent(sessionId.slice(qualifiedSessionPrefix.length, separator));
	const backendSessionId = decodeURIComponent(sessionId.slice(separator + 1));
	if (!providerId || !backendSessionId || sessionIdentity(providerId, backendSessionId, defaultProviderId) !== sessionId) throw new Error('Invalid qualified Session identity');
	return { providerId, backendSessionId };
}

export function threadIdentity(providerId: string, threadId: string, defaultProviderId: string): string {
	return sessionIdentity(providerId, threadId, defaultProviderId);
}

/** Application reported for the Session, independent of its execution authority. */
export interface ISessionApplication {
	readonly id: string;
	readonly label: string;
}

/** Independent root conversations can share a Session. Native providers use its ID for the main Thread. */
export function getMainChat(session: ISession, chats: readonly IChat[], reader?: IReader): IChat | undefined {
	return chats.find(chat => chat.threadId === session.sessionId) ?? chats.find(chat => chat.origin.read(reader).type === 'root');
}

/** Both Chat and Code attribute unscoped outputs to the main thread. */
export function getChatSessionArtifacts(session: ISession, threadId: ThreadId, scope: 'thread' | 'reply' = 'thread'): readonly ISessionArtifact[] {
	const main = session.mainChat.get()?.threadId;
	const entries = new Map<string, ISessionArtifact>();
	for (const artifact of session.artifacts?.get() ?? []) {
		if ((artifact.chat ?? main) !== threadId) continue;
		// The picker lists a resource once. The transcript keeps every reply that published it.
		const key = JSON.stringify([scope === 'reply' ? artifact.itemId : undefined, artifact.type, artifact.uri ?? artifact.link ?? artifact.commitHash ?? artifact.id]);
		const previous = entries.get(key);
		if (!previous || (!previous.isArtifact && artifact.isArtifact)) entries.set(key, artifact);
	}
	return [...entries.values()];
}

/** Selected Session and Thread shared by session navigation and features. */
export interface IActiveSessionThread {
	readonly session: ISession;
	readonly threadId: ThreadId;
}

export interface SessionEnvironmentSelection {
	readonly id: string;
	readonly name: string;
	readonly folders: readonly SessionExecutionTarget[];
	readonly hasVariables: boolean;
}

export const chatCreationKinds = artifactKinds;

export type ChatCreationKind = typeof chatCreationKinds[number];

export function isChatCreationKind(value: unknown): value is ChatCreationKind {
	return chatCreationKinds.some(kind => kind === value);
}

/** Serializable input settings for the draft Session. The provider owns its live Session and Chat. */
export interface ISessionComposerState {
	readonly providerId?: string;
	readonly untitledSessionId: string;
	readonly creationKind?: ChatCreationKind;
	/** The local document edited by this draft before it has a durable thread. */
	readonly creationDocumentId?: string;
	/** Composer placement for this draft only. Never sent to session/create. */
	readonly mode?: 'chat' | 'code';
	/** A reusable composer rotates this backend creation identity after a background send. */
	readonly creationId?: string;
	/** The draft label is provisional until the backend receives the first message. */
	readonly automaticTitle?: true;
	readonly forkSource?: { readonly sessionId: SessionId; readonly threadId: ThreadId; };
	readonly environment?: SessionEnvironmentSelection;
	readonly title: string;
	readonly model: ModelRef | undefined;
	/** Distinguishes an explicit Auto choice from a draft awaiting its default. */
	readonly modelSelectionKind?: 'manual';
	/** Defaults captured when the draft began in this workspace. */
	readonly modelDefaults?: { readonly workspace: string | null; readonly effort?: ModelReasoningEffort; };
	/** A manual choice for this draft; null clears the captured effort. */
	readonly reasoningEffortSelection?: ModelReasoningEffort | null;
	readonly agent: ChatAgent | undefined;
	/** Applies the selected built-in task to the first message of this draft. */
	readonly taskCommand?: TaskSlashCommandName;
	readonly workspace: SessionWorkspaceSelection;
	/** Selected Project to link when this draft acquires a durable Session. */
	readonly projectId?: string;
	/** Prepare the source workspace's container before creating the first durable Session. */
	readonly devContainer?: boolean;
	/** Created with the conversation on first send, never while selecting its workspace. */
	readonly branchName?: string;
}

/** Repository-backed resources remain independent of Session execution directories. */
export const GITHUB_REMOTE_FILE_SCHEME = 'github-remote-file';
