import { Disposable } from '../../../../base/common/lifecycle.js';
import { isRecord } from '../../../../base/common/types.js';
import type { URI } from '../../../../base/common/uri.js';
import { SessionArtifactType } from '../../../../platform/agentHost/common/sessionArtifacts.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { AgentsWindowUsage } from '../../../../workbench/contrib/chat/common/agentsWindowUsage.js';
import type { ChatPullRequestState } from '../../../../workbench/common/chatPullRequest.js';
import type { IResolvedSessionPullRequest } from '../../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import { chatTurnChanges } from '../../../../workbench/contrib/sessions/common/sessionModel.js';
import { linkKey } from '../../../../workbench/contrib/sessions/common/sessionLinks.js';
import { classifySessionWorkspaceTopology, getSessionProviderType, getSessionWorkspaceHash, getSessionWorkspaceTelemetry, getSessionsTelemetryProviderId, hashSessionIdForTelemetry, type SessionsTelemetryProviderId } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import type { ISession } from '../../../../workbench/services/sessions/common/session.js';

export { AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY as TOTAL_SESSIONS_KEY } from '../../../../platform/chat/common/agentsWindowInvitation.js';
export const SESSIONS_KEY = 'agentSessions.telemetry.summary.sessions.';
const PROVIDER_SESSIONS_KEY = 'agentSessions.telemetry.providerSessions';
const WORKSPACE_SESSIONS_KEY = 'agentSessions.telemetry.workspaceSessions';
export const MAX_TRACKED_SESSIONS = 2000;
export const MAX_TYPED_FILES_PER_SESSION = 250;

export type SessionDoneReason = 'archived' | 'deleted' | 'archivedRemotely' | 'deletedRemotely';

export interface IUserRequestCounters {
	readonly userSessionsTotal: number;
	readonly userSessionsInWorkspace: number;
	readonly userSessionsForProvider: number;
}

const actionCounters = {
	sessionRestored: 0, sessionRenamed: 0, chatArchived: 0, chatRenamed: 0, commit: 0, stickinessToggled: 0, maximizeToggled: 0,
	feedbackAdded: 0, feedbackSubmitted: 0, taskRun: 0, fixCIChecks: 0,
	createPullRequest: 0, createDraftPullRequest: 0, mergePullRequest: 0, checkoutPullRequest: 0, initializeRepository: 0, syncChanges: 0,
};
export type SessionLifecycleCounterKey = keyof typeof actionCounters;

const measurements = {
	...actionCounters, requestsSent: 0, chatCount: 0, typedCharacters: 0,
	folderCount: 0, gitFolderCount: 0, filesChanged: 0, linesAdded: 0, linesDeleted: 0,
	pullRequestCount: 0, pullRequestArtifactMergedCount: 0, pullRequestArtifactOpenCount: 0,
	pullRequestArtifactClosedCount: 0, pullRequestArtifactDraftCount: 0,
	issueArtifactCount: 0, otherArtifactCount: 0, artifactCount: 0, referenceCount: 0,
};

interface IStoredSessionStats {
	readonly backendSessionId: string;
	readonly providerHash: string;
	readonly providerId: SessionsTelemetryProviderId;
	readonly firstObservedAt: number;
	readonly appLaunchCountAtFirstObserved: number;
	providerType: ReturnType<typeof getSessionProviderType>;
	isExternal: boolean;
	isolationKind: 'worktree' | 'folder';
	workspaceHash: string;
	isVirtualWorkspace: boolean;
	firstRequestSentAt?: number;
	configuredTasksCount?: number;
	hasWorktreeCreatedTask?: boolean;
	pullRequestStatus?: ChatPullRequestState;
	readonly counts: typeof measurements;
	readonly typedFileHashes: string[];
}

export interface ISessionLifecycleSummary extends IUserRequestCounters, Readonly<typeof measurements> {
	readonly agentSessionId: string;
	readonly providerId: SessionsTelemetryProviderId;
	readonly providerType: ReturnType<typeof getSessionProviderType>;
	readonly isExternal: boolean;
	readonly isolationKind: 'worktree' | 'folder';
	readonly workspaceHash: string;
	readonly isVirtualWorkspace: boolean;
	readonly isMultiRoot: boolean;
	readonly hasGitRepository: boolean;
	readonly nonGitFolderCount: number;
	readonly workspaceKind: 'none' | 'folder' | 'folders';
	readonly doneReason: SessionDoneReason;
	readonly firstRequestSentInThisClient: boolean;
	readonly timeSinceFirstObservedMs: number;
	readonly timeSinceFirstRequestMs: number;
	readonly appLaunchesSinceFirstObserved: number;
	readonly configuredTasksCount: number | undefined;
	readonly hasWorktreeCreatedTask: boolean | undefined;
	readonly pullRequestStatus: ChatPullRequestState | undefined;
	readonly typedFileCount: number;
}

interface IFirstRequestTaskInfo {
	readonly configuredTasksCount: number;
	readonly hasWorktreeCreatedTask: boolean;
}

interface IObservedState {
	readonly isGitFolder?: (folder: URI) => boolean;
	readonly getPullRequests?: (id: string) => readonly Pick<IResolvedSessionPullRequest, 'uri' | 'state'>[] | undefined;
	readonly getFirstRequestTaskInfo?: (session: ISession) => Promise<IFirstRequestTaskInfo | undefined>;
}

function readObject(raw: string | undefined): Record<string, unknown> | undefined {
	if (!raw) return undefined;
	try {
		const value: unknown = JSON.parse(raw);
		return isRecord(value) ? value : undefined;
	} catch { return undefined; }
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isDigest(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
}

/** Only accept known fields. Storage must never supply arbitrary properties to publicLog2. */
function readEntry(record: Record<string, unknown>): IStoredSessionStats | undefined {
	const { backendSessionId, providerHash, providerId, firstObservedAt, appLaunchCountAtFirstObserved, pullRequestStatus } = record;
	if (typeof backendSessionId !== 'string' || !backendSessionId || !isDigest(providerHash) || typeof providerId !== 'string'
		|| !isCount(firstObservedAt) || !isCount(appLaunchCountAtFirstObserved) || !isRecord(record.counts)) return undefined;
	const counts = { ...measurements };
	for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
		const value = record.counts[key];
		if (isCount(value)) counts[key] = value;
	}
	return {
		backendSessionId, providerHash, providerId: getSessionsTelemetryProviderId(providerId), firstObservedAt, appLaunchCountAtFirstObserved, counts,
		providerType: getSessionProviderType(record.providerType), isExternal: record.isExternal === true,
		isolationKind: record.isolationKind === 'worktree' ? 'worktree' : 'folder',
		workspaceHash: isDigest(record.workspaceHash) ? record.workspaceHash : '',
		isVirtualWorkspace: record.isVirtualWorkspace === true,
		firstRequestSentAt: isCount(record.firstRequestSentAt) ? record.firstRequestSentAt : undefined,
		configuredTasksCount: isCount(record.configuredTasksCount) ? record.configuredTasksCount : undefined,
		hasWorktreeCreatedTask: typeof record.hasWorktreeCreatedTask === 'boolean' ? record.hasWorktreeCreatedTask : undefined,
		pullRequestStatus: pullRequestStatus === 'open' || pullRequestStatus === 'closed' || pullRequestStatus === 'merged' || pullRequestStatus === 'draft' ? pullRequestStatus : undefined,
		typedFileHashes: Array.isArray(record.typedFileHashes) ? record.typedFileHashes.filter(value => typeof value === 'string' && /^[a-f0-9]{12}$/u.test(value)).slice(0, MAX_TYPED_FILES_PER_SESSION) : [],
	};
}

export function getSessionChangesSummary(session: ISession) {
	const summary = session.changesSummary?.get();
	if (summary) return { filesChanged: summary.files, linesAdded: summary.additions, linesDeleted: summary.deletions };
	let filesChanged = 0, linesAdded = 0, linesDeleted = 0;
	const chat = session.mainChat.get();
	// A catalog-only model does not carry change details. Keep the last hydrated snapshot.
	const summaries = chatTurnChanges(chat)?.summaries;
	if (summaries?.length) {
		for (const { captureState, statistics } of summaries) {
			if (captureState === 'discarded') continue;
			filesChanged += statistics.files;
			linesAdded += statistics.additions;
			linesDeleted += statistics.deletions;
		}
	} else if (chat && (chat.changesets.get()?.every(set => !set.isLoadingChanges.get()) ?? chat.changes.get().length > 0)) {
		const changes = chat.changes.get();
		filesChanged = changes.length;
		for (const change of changes) {
			linesAdded += change.insertions;
			linesDeleted += change.deletions;
		}
	} else {
		return undefined;
	}
	return { filesChanged, linesAdded, linesDeleted };
}

/** Each active lifetime has one machine-local row. A profile only reconciles its own backend IDs. */
export class SessionsLifecycleTracker extends Disposable {
	private readonly stats = new Map<string, IStoredSessionStats>();

	constructor(
		private readonly storage: IStorageService,
		private readonly appLaunchCount: number,
		private readonly observed: IObservedState = {},
		private readonly usage = new AgentsWindowUsage(storage),
	) {
		super();
		for (const key of storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE)) {
			if (!key.startsWith(SESSIONS_KEY)) continue;
			this.loadEntry(key);
		}
		while (this.stats.size > MAX_TRACKED_SESSIONS) this.evictOldest();
		this._register(storage.onDidChangeValue(e => {
			if (e.external && e.scope === StorageScope.PROFILE && e.key.startsWith(SESSIONS_KEY)) {
				this.loadEntry(e.key);
				if (this.stats.size > MAX_TRACKED_SESSIONS) this.evictOldest();
			}
		}));
	}

	private loadEntry(key: string): void {
		const id = key.slice(SESSIONS_KEY.length);
		const raw = this.storage.get(key, StorageScope.PROFILE);
		const record = readObject(raw);
		const entry = record && readEntry(record);
		if (entry && isDigest(id)) this.stats.set(id, entry);
		else {
			this.stats.delete(id);
			if (raw !== undefined) this.storage.remove(key, StorageScope.PROFILE);
		}
	}

	isTracked(sessionId: string): boolean { return this.stats.size > 0 && this.stats.has(hashSessionIdForTelemetry(sessionId)); }

	/** Only the exact originating provider may look up these opaque backend IDs. */
	getTrackedIds(providerId: string): string[] {
		const providerHash = hashSessionIdForTelemetry(providerId);
		return [...this.stats.values()].filter(entry => entry.providerHash === providerHash).map(entry => entry.backendSessionId);
	}

	recordNewChatRequestSent(session: ISession): void { this.recordRequestSent(session, true); }

	recordRequestSent(session: ISession, isNewChat = false): void {
		const entry = this.ensure(session);
		entry.counts.requestsSent++;
		if (isNewChat) entry.counts.chatCount++;
		if (entry.firstRequestSentAt === undefined) {
			entry.firstRequestSentAt = Date.now();
			void this.observed.getFirstRequestTaskInfo?.(session).then(info => {
				if (!this.isDisposed && info) this.recordFirstRequestTaskInfo(session, info, entry);
			}, () => { /* An unavailable task configuration leaves both measurements unknown. */ });
		}
		this.updateSessionState(session);
	}

	private recordFirstRequestTaskInfo(session: ISession, info: IFirstRequestTaskInfo, owner: IStoredSessionStats): void {
		const id = hashSessionIdForTelemetry(session.sessionId);
		// An old read must never populate a new lifetime after archive and restore.
		if (this.stats.get(id) !== owner || owner.configuredTasksCount !== undefined) return;
		owner.configuredTasksCount = info.configuredTasksCount;
		owner.hasWorktreeCreatedTask = info.hasWorktreeCreatedTask;
		this.save(id, owner);
	}

	bumpCounter(session: ISession, key: SessionLifecycleCounterKey): void {
		if (session.composer || session.isArchived.get()) return;
		this.ensure(session).counts[key]++;
		this.updateSessionState(session);
	}

	addTypedCharacters(sessionId: string, resource: URI, characters: number): void {
		const id = hashSessionIdForTelemetry(sessionId);
		const entry = this.stats.get(id);
		if (!entry || !isCount(characters) || !characters) return;
		entry.counts.typedCharacters += characters;
		if (entry.typedFileHashes.length < MAX_TYPED_FILES_PER_SESSION) {
			const file = hashSessionIdForTelemetry(resource.toString()).slice(0, 12);
			if (!entry.typedFileHashes.includes(file)) entry.typedFileHashes.push(file);
		}
		this.save(id, entry);
	}

	updateSessionState(session: ISession): void {
		const id = hashSessionIdForTelemetry(session.sessionId);
		const entry = this.stats.get(id);
		if (!entry) return;
		this.observe(entry, session);
		this.save(id, entry);
	}

	incrementAndGetUserRequestCounters(session: ISession): IUserRequestCounters {
		return this.requestCounters(getSessionsTelemetryProviderId(session.providerId), getSessionWorkspaceHash(session), true);
	}

	getUserRequestCounters(session: ISession): IUserRequestCounters {
		return this.requestCounters(getSessionsTelemetryProviderId(session.providerId), getSessionWorkspaceHash(session), false);
	}

	finalize(sessionId: string, doneReason: SessionDoneReason, session?: ISession): ISessionLifecycleSummary | undefined {
		const agentSessionId = hashSessionIdForTelemetry(sessionId);
		const entry = this.stats.get(agentSessionId);
		if (!entry) return undefined;
		if (session) this.observe(entry, session);
		this.remove(agentSessionId);
		const now = Date.now();
		const { counts, firstRequestSentAt, providerId, workspaceHash, isVirtualWorkspace, configuredTasksCount, pullRequestStatus } = entry;
		return {
			...counts, ...this.requestCounters(providerId, workspaceHash, false),
			agentSessionId, doneReason, providerId, workspaceHash, isVirtualWorkspace, configuredTasksCount, pullRequestStatus,
			providerType: entry.providerType, isExternal: entry.isExternal, isolationKind: entry.isolationKind,
			hasWorktreeCreatedTask: entry.hasWorktreeCreatedTask,
			hasGitRepository: counts.gitFolderCount > 0,
			...classifySessionWorkspaceTopology(counts.folderCount, counts.gitFolderCount),
			firstRequestSentInThisClient: firstRequestSentAt !== undefined,
			timeSinceFirstObservedMs: Math.max(0, now - entry.firstObservedAt),
			timeSinceFirstRequestMs: firstRequestSentAt === undefined ? -1 : Math.max(0, now - firstRequestSentAt),
			appLaunchesSinceFirstObserved: Math.max(0, this.appLaunchCount - entry.appLaunchCountAtFirstObserved),
			typedFileCount: entry.typedFileHashes.length,
		};
	}

	private ensure(session: ISession): IStoredSessionStats {
		const id = hashSessionIdForTelemetry(session.sessionId);
		const previous = this.stats.get(id);
		if (previous) return previous;
		if (this.stats.size >= MAX_TRACKED_SESSIONS) this.evictOldest();
		const entry: IStoredSessionStats = {
			backendSessionId: session.backendSessionId ?? session.sessionId,
			providerHash: hashSessionIdForTelemetry(session.providerId), providerId: getSessionsTelemetryProviderId(session.providerId),
			firstObservedAt: Date.now(), appLaunchCountAtFirstObserved: this.appLaunchCount,
			providerType: getSessionProviderType(session.application?.id), isExternal: false, isolationKind: 'folder',
			workspaceHash: '', isVirtualWorkspace: false, counts: { ...measurements }, typedFileHashes: [],
		};
		this.stats.set(id, entry);
		return entry;
	}

	private observe(entry: IStoredSessionStats, session: ISession): void {
		const { counts } = entry;
		if (session.application) {
			entry.providerType = getSessionProviderType(session.application.id);
			entry.isExternal = session.application.id !== 'ash';
		}
		const snapshot = getSessionWorkspaceTelemetry(session, this.observed.isGitFolder);
		if (snapshot.isolationKind === 'worktree') entry.isolationKind = 'worktree';
		if (snapshot.folderCount) {
			if (!entry.workspaceHash) {
				entry.workspaceHash = snapshot.workspaceHash;
				entry.isVirtualWorkspace = snapshot.isVirtualWorkspace;
			}
			// Reconciliation can run before SCM mounts a previously observed checkout.
			if (snapshot.gitFolderCount || counts.folderCount !== snapshot.folderCount || entry.workspaceHash !== snapshot.workspaceHash) {
				counts.gitFolderCount = snapshot.gitFolderCount;
			}
			counts.folderCount = snapshot.folderCount;
		}
		const changes = getSessionChangesSummary(session);
		if (changes) Object.assign(counts, changes);
		const requests = this.observed.getPullRequests?.(session.sessionId);
		if (requests) {
			counts.pullRequestCount = requests.length;
			const state = requests[0]?.state;
			entry.pullRequestStatus = state === 'unavailable' ? undefined : state;
		}
		const artifacts = session.artifacts?.get();
		if (!artifacts) return;
		const statuses = new Map(requests?.map(request => [linkKey(request.uri.toString()), request.state]));
		counts.artifactCount = counts.referenceCount = counts.issueArtifactCount = counts.otherArtifactCount = 0;
		if (requests) {
			counts.pullRequestArtifactMergedCount = counts.pullRequestArtifactOpenCount = 0;
			counts.pullRequestArtifactDraftCount = counts.pullRequestArtifactClosedCount = 0;
		}
		for (const artifact of artifacts) {
			if (!artifact.isArtifact) { counts.referenceCount++; continue; }
			counts.artifactCount++;
			if (artifact.type === SessionArtifactType.Issue) counts.issueArtifactCount++;
			else if (artifact.type !== SessionArtifactType.PullRequest) counts.otherArtifactCount++;
			else if (artifact.link) {
				switch (statuses.get(linkKey(artifact.link))) {
					case 'merged': counts.pullRequestArtifactMergedCount++; break;
					case 'open': counts.pullRequestArtifactOpenCount++; break;
					case 'draft': counts.pullRequestArtifactDraftCount++; break;
					case 'closed': counts.pullRequestArtifactClosedCount++; break;
				}
			}
		}
	}

	private requestCounters(providerId: SessionsTelemetryProviderId, workspace: string, increment: boolean): IUserRequestCounters {
		const providers = this.readCounters(PROVIDER_SESSIONS_KEY, getSessionsTelemetryProviderId);
		const workspaces = this.readCounters(WORKSPACE_SESSIONS_KEY, key => isDigest(key) ? key : hashSessionIdForTelemetry(key));
		// Older Ash windows only persisted the provider breakdown.
		const recorded = Object.values(providers).reduce((sum, value) => sum + value, 0);
		const userSessionsTotal = increment ? this.usage.recordSessionCreated(Date.now(), recorded) : Math.max(this.usage.createdSessionCount, recorded);
		if (increment) {
			providers[providerId] = (providers[providerId] ?? 0) + 1;
			this.storage.store(PROVIDER_SESSIONS_KEY, JSON.stringify(providers), StorageScope.APPLICATION, StorageTarget.MACHINE);
			if (workspace) {
				workspaces[workspace] = (workspaces[workspace] ?? 0) + 1;
				this.storage.store(WORKSPACE_SESSIONS_KEY, JSON.stringify(workspaces), StorageScope.APPLICATION, StorageTarget.MACHINE);
			}
		}
		return {
			userSessionsTotal,
			userSessionsForProvider: providers[providerId] ?? 0,
			userSessionsInWorkspace: workspaces[workspace] ?? 0,
		};
	}

	private readCounters(key: string, normalize: (key: string) => string): Record<string, number> {
		const result: Record<string, number> = {};
		for (const [id, count] of Object.entries(readObject(this.storage.get(key, StorageScope.APPLICATION)) ?? {})) {
			if (!isCount(count)) continue;
			const name = normalize(id);
			result[name] = (result[name] ?? 0) + count;
		}
		return result;
	}

	private evictOldest(): void {
		let oldest: string | undefined;
		for (const [id, entry] of this.stats) {
			if (!oldest || entry.firstObservedAt < this.stats.get(oldest)!.firstObservedAt) oldest = id;
		}
		if (oldest) this.remove(oldest);
	}

	private save(id: string, entry: IStoredSessionStats): void {
		this.storage.store(SESSIONS_KEY + id, JSON.stringify(entry), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private remove(id: string): void {
		this.stats.delete(id);
		this.storage.remove(SESSIONS_KEY + id, StorageScope.PROFILE);
	}
}
