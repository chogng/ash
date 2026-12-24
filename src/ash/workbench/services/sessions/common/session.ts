import { artifactKinds } from '../../../../platform/agentHost/common/agent.js';
import type { SessionExecutionTarget, SessionWorkspaceSelection } from './workspaceSelection.js';
import type { AgentSessionActivity as SessionManagementInfo } from '../../../../platform/agentHost/common/agent.js';
export type { AgentSessionActivity as SessionManagementInfo } from '../../../../platform/agentHost/common/agent.js';
import type { ApprovalMode, ChatAgent, ModelRef, SessionId, TaskSlashCommandName, ThreadId } from '../../chat/common/chatService.js';
import type { TurnChangeFile, TurnChangeSetSummary } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import type { IObservable } from '../../../../base/common/observable.js';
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
export type ChatStatus = 'active' | 'archived';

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
	readonly membershipStatus: ChatStatus;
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

/** Coarse durable activity; this does not identify an exact Turn state or waiting reason. */
export interface IChat {
	readonly threadId: ThreadId;
	readonly createdAt?: Date;
	/** Per-chat activity from the provider; unknown timestamps stay absent. */
	readonly updatedAt?: Date;
	readonly workspace?: ISession['workspace'];
	readonly privateWorkspace?: ISessionWorkspace;
	/** Git metadata supplied by the provider for this chat's execution directory. */
	readonly gitBranch?: ISessionGitBranch;
	readonly origin: ThreadOrigin;
	readonly status: ChatStatus;
	readonly title?: string;
	readonly recap?: string;
	readonly executionStatus?: AgentThreadExecutionStatus;
	readonly management?: SessionManagementInfo;
}

export type SessionGitBranch = { readonly kind: 'current' | 'target'; readonly name: string; };

export interface ISessionGitBranch {
	readonly value: IObservable<SessionGitBranch | undefined>;
	/** Loads branch metadata from a known directory. An opened preview may also resolve the directory from Thread history. */
	resolve(options?: { readonly allowHistoryRead?: true; }): void;
}

/** Unhydrated chats inherit the session directory. An explicit null means the chat has no directory. */
export function chatExecutionWorkspace(session: ISession, chat: IChat | undefined): ISessionWorkspace | null | undefined {
	return chat?.privateWorkspace ?? (chat?.workspace === undefined ? session.privateWorkspace ?? session.workspace : chat.workspace);
}

/** Session-wide repository views follow the root Thread's checkout. */
export function sessionExecutionWorkspace(session: ISession): ISessionWorkspace | null | undefined {
	return chatExecutionWorkspace(session, getMainChat(session));
}

export type SessionStatus = 'active' | 'archived';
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

/** Keeps the execution folder first when presenting the Session's file access. */
export function sessionFileWorkspaces(session: ISession, workspace: ISessionWorkspace | null | undefined): readonly ISessionWorkspace[] {
	if (!workspace) return [];
	const uri = sessionWorkspaceUri(workspace);
	return [workspace, ...(session.fileFolders ?? []).filter(folder =>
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

/** Frontend product model for one App Server Session tree. */
export interface ISession {
	/** Memory storage is determined by server access and stays fixed across work modes. */
	readonly memoryNamespace?: 'chat' | 'code';
	/** Provenance belongs to the provider registry; sessionId is the window identity. */
	readonly providerId?: string;
	readonly providerLabel?: string;
	readonly backendSessionId?: string;
	readonly application?: ISessionApplication;
	readonly sessionId: SessionId;
	readonly source?: 'automation';
	readonly title: string;
	readonly status: SessionStatus;
	readonly model?: ModelRef | null;
	readonly management?: SessionManagementInfo;
	readonly workspace?: ISessionWorkspace | null;
	/** App-allocated execution directory, excluded from the user's workspace and project catalog. */
	readonly privateWorkspace?: ISessionWorkspace;
	/** File roots granted to this Session independently of its execution directory. */
	readonly fileFolders?: readonly ISessionWorkspace[];
	readonly nextApprovalMode: ApprovalMode;
	readonly chats: readonly IChat[];
	/** Provider-owned artifacts and references. Absence means the provider has no projection. */
	readonly artifacts?: IObservable<readonly ISessionArtifact[]>;
	/** Server-owned projection; absent only before an active Session has been subscribed. */
	readonly agentTree?: readonly AgentTreeNode[];
}

/** Independent root conversations can share a Session. Native providers use its ID for the main Thread. */
export function getMainChat(session: ISession, chats: readonly IChat[] = session.chats): IChat | undefined {
	return chats.find(chat => chat.threadId === session.sessionId) ?? chats.find(chat => chat.origin.type === 'root');
}

/** Both Chat and Code attribute unscoped outputs to the main thread. */
export function getChatSessionArtifacts(session: ISession, threadId: ThreadId, scope: 'thread' | 'reply' = 'thread'): readonly ISessionArtifact[] {
	const main = getMainChat(session)?.threadId;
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

/** An untitled Chat session that has not yet acquired a durable Session identity. */
export interface IUntitledChatSession {
	readonly providerId?: string;
	readonly untitledSessionId: string;
	readonly creationKind?: ChatCreationKind;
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
