import { LRUCache } from '../../../../base/common/map.js';
import type { URI } from '../../../../base/common/uri.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileSearchService } from '../../../../platform/search/common/fileSearch.js';
import { IStorageService, WillSaveStateReason } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService, TelemetryLevel } from '../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorChatUsage } from '../../../../workbench/contrib/chat/common/editorChatUsage.js';
import { ISCMService } from '../../../../workbench/contrib/scm/common/scm.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { ISessionGitActionsService } from '../../../../workbench/contrib/sessions/browser/sessionGitActionsService.js';
import { hasSessionWorkspaceProjection } from '../../../../workbench/contrib/sessions/browser/workspaceFolderManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsPartService } from '../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsProvidersService } from '../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISessionsProvider } from '../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { getNonArchivedSessionListCount, getOtherSessionCounts, getSessionProviderType, getSessionWorkspaceTelemetry, getSessionsTelemetryProviderId, hashSessionIdForTelemetry } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { ISessionsTasksService } from '../../chat/browser/sessionsTasksService.js';
import { ITaskService } from '../../../../workbench/contrib/tasks/common/taskService.js';
import { IChatService, type IChatRequestSubmittedEvent } from '../../../../workbench/services/chat/common/chatService.js';
import { ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { sessionExecutionWorkspace, sessionFileWorkspaces, sessionResource, sessionWorkspaceUri, type ISession } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsExtensionBackend, type SessionsExtensionBackend } from '../../../services/sessions/browser/sessionsExtensionBackend.js';
import { ISessionsWindowUsageService } from '../../../services/sessions/browser/sessionsWindowUsageService.js';
import { getSessionChangesSummary, SessionsLifecycleTracker, type ISessionLifecycleSummary, type IUserRequestCounters, type SessionDoneReason } from './sessionsLifecycleTracker.js';
import { ICodeReviewService, type CodeReviewService } from '../../codeReview/browser/codeReviewService.js';
import { SessionsTypedCharactersTracker } from './sessionsTypedCharactersTracker.js';

export const MAX_WORKSPACE_FILE_COUNT = 20_000;

/** Owns the Agents window's listeners only while the host permits usage reporting. */
export class SessionsTelemetryContribution extends Disposable {
	static readonly ID = 'workbench.contrib.sessionsTelemetry';
	private readonly tracker: SessionsLifecycleTracker;
	private readonly editorUsage: EditorChatUsage;
	private readonly typing: SessionsTypedCharactersTracker;
	private readonly fileCounts = new LRUCache<string, Promise<number>>(100);
	private readonly cancellation = new AbortController();
	private readonly providerListeners = this._register(new DisposableMap<string>());

	constructor(
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@ITelemetryService private readonly telemetry: ITelemetryService,
		@IStorageService storage: IStorageService,
		@ISessionsWindowUsageService usage: ISessionsWindowUsageService,
		@IChatService chat: IChatService,
		@IModelService models: IModelService,
		@ISessionHostService hosts: ISessionHostService,
		@ISessionsService private readonly view: ISessionsService,
		@ISessionsPartService parts: ISessionsPartService,
		@IFileSearchService private readonly search: IFileSearchService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IGitHubService github: IGitHubService,
		@ISessionGitActionsService git: ISessionGitActionsService,
		@ISessionsExtensionBackend extensionBackend: SessionsExtensionBackend,
		@ISCMService private readonly scm: ISCMService,
		@ICodeReviewService reviews: CodeReviewService,
		@ITaskService tasks: ITaskService,
		@ISessionsTasksService sessionTasks: ISessionsTasksService,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
	) {
		super();
		this._register(toDisposable(() => this.cancellation.abort()));
		const projectedSession = () => {
			const selected = view.codeHost.selection.get();
			const current = workspace.getWorkspace();
			if (selected?.kind !== 'session' || !hasSessionWorkspaceProjection(current, selected.active)) return undefined;
			const { session, threadId } = selected.active;
			if (session.composer || session.isArchived.get() || session.privateWorkspace.get() || session.getChat(threadId)?.privateWorkspace.get()) return undefined;
			return { session, folders: current.folders };
		};
		this.editorUsage = new EditorChatUsage(storage);
		this.tracker = this._register(new SessionsLifecycleTracker(storage, usage.windowOpenCount, {
			isGitFolder: folder => this.isGitFolder(folder),
			getPullRequests: id => github.getCachedSessionPullRequests(id),
			getFirstRequestTaskInfo: async session => {
				// The first request can precede draft promotion or run in the background.
				// Resolve the owner's folders now, before another chat changes the projection.
				if (session.privateWorkspace.get() || session.mainChat.get()?.privateWorkspace.get()) return undefined;
				const folders = sessionFileWorkspaces(session, sessionExecutionWorkspace(session));
				if (!folders.length) return undefined;
				const configured = (await Promise.all(folders.map((folder, index) => tasks.getConfiguredTasks(sessionWorkspaceUri(folder), index === 0)))).flat();
				return {
					configuredTasksCount: configured.length,
					hasWorktreeCreatedTask: configured.some(task => task.runOptions?.runOn === 'worktreeCreated'),
				};
			},
		}));
		this.typing = this._register(new SessionsTypedCharactersTracker(models, hosts, this.tracker));
		this._register(storage.onWillSaveState(({ reason }) => {
			this.typing.flush();
			// Change summaries, artifacts and PR status can update without a catalog event.
			if (reason !== WillSaveStateReason.PERIODIC) this.snapshotSessions(sessions.getSessions());
		}));

		this._register(sessions.onWillSendRequest(session => { void this.workspaceFileCount(session); }));
		this._register(chat.onDidSubmitRequest(event => this.requestSent(event)));
		this._register(chat.onDidRunThreadAction(({ sessionId, action }) => {
			const session = sessions.getSession(sessionId);
			if (!session) return;
			if (action === 'renamed') this.action(session, 'chatRenamed');
			else this.changesAction(session, 'commit', 'oneRepository');
		}));
		this._register(sessions.onDidRunSessionAction(({ action, session }) => {
			switch (action) {
				case 'archived':
				case 'deleted':
					this.action(session, action);
					this.finish(session.sessionId, action, session);
					break;
				case 'unarchived': this.action(session, 'unarchived'); break;
				case 'restored': this.action(session, 'sessionRestored'); break;
				case 'renamed': this.action(session, 'sessionRenamed'); break;
				case 'checkoutPullRequest':
				case 'chatArchived':
				case 'fixCIChecks': this.action(session, action); break;
				case 'createPullRequest':
				case 'createDraftPullRequest': this.changesAction(session, action, 'unknown'); break;
			}
		}));
		// A confirmed local deletion was consumed by the action above. Unlisting and
		// provider disconnection also remove rows, but never fire this notification.
		this._register(sessions.onDidDeleteSession(id => this.finish(id, 'deletedRemotely')));
		this._register(sessions.onDidChangeSessions(({ added, changed, removed }) => {
			this.snapshotSessions(removed);
			for (const session of added) this.observeSession(session);
			for (const session of changed) this.observeSession(session);
		}));
		this._register(view.onDidToggleSessionStickiness(({ session, sticky }) => {
			if (session.composer) return;
			this.tracker.bumpCounter(session, 'stickinessToggled');
			this.withActionFields(session, data => this.telemetry.publicLog2<SessionActionEvent & { sticky: boolean; }, StickinessClassification>('agents/sessionStickinessToggled', { ...data, sticky }));
		}));
		this._register(parts.onDidToggleMaximizeSession(({ session, maximized }) => {
			if (session.composer) return;
			this.tracker.bumpCounter(session, 'maximizeToggled');
			this.withActionFields(session, data => this.telemetry.publicLog2<SessionActionEvent & { maximized: boolean; }, MaximizeClassification>('agents/sessionMaximizeToggled', { ...data, maximized }));
		}));
		this._register(reviews.onDidAddFeedback(({ sessionId, hasExistingFeedbackForFile }) => {
			const session = sessions.getSession(sessionId);
			if (!session) return;
			this.tracker.bumpCounter(session, 'feedbackAdded');
			this.withActionFields(session, fields => this.telemetry.publicLog2<FeedbackAddedEvent, FeedbackAddedClassification>('agents/feedbackAdded', {
				...fields, hasSuggestion: false, hasExistingFeedbackForFile,
			}));
		}));
		this._register(reviews.onDidSubmitFeedback(({ sessionId, userCount }) => {
			const session = sessions.getSession(sessionId);
			if (!session) return;
			this.tracker.bumpCounter(session, 'feedbackSubmitted');
			// Ash review batches contain user-authored comments only.
			this.withActionFields(session, fields => this.telemetry.publicLog2<FeedbackSubmittedEvent, FeedbackSubmittedClassification>('agents/feedbackSubmitted', {
				...fields, totalCount: userCount, userCount, codeReviewCount: 0, prReviewCount: 0, replyCount: 0,
			}));
		}));
		this._register(sessionTasks.onDidRunBackgroundTask(session => {
			if (!session.isArchived.get() && !session.privateWorkspace.get() && !session.mainChat.get()?.privateWorkspace.get()) {
				this.tracker.bumpCounter(session, 'taskRun');
			}
		}));
		this._register(tasks.onDidStartTask(({ task }) => {
			const current = projectedSession();
			if (current?.folders.some(folder => folder.id === task.dirId)) this.tracker.bumpCounter(current.session, 'taskRun');
		}));
		this._register(extensionBackend.onDidInvokeGitOperation(operation => {
			const current = projectedSession();
			if (!current) return;
			if (operation.action === 'initializeRepository') {
				if (current.folders.some(folder => folder.id === operation.dirId)) this.action(current.session, operation.action);
				return;
			}
			const provider = scm.getRepository(operation.repositoryId)?.provider;
			const root = provider?.rootUri;
			if (provider?.providerId !== 'git' || !root || !current.folders.some(folder =>
				extUriBiasedIgnorePathCase.isEqualOrParent(root, folder.uri) || extUriBiasedIgnorePathCase.isEqualOrParent(folder.uri, root))) return;
			if (operation.action === 'checkoutPullRequest') this.action(current.session, operation.action);
			else this.changesAction(current.session, 'commit', 'oneRepository');
		}));
		this._register(git.onDidInvokeSyncChanges(id => {
			const session = sessions.getSession(id);
			if (session) this.changesAction(session, 'syncChanges', 'oneRepository');
		}));
		this._register(github.onDidInvokePullRequestAction(({ sessionId, action }) => {
			const session = sessions.getSession(sessionId);
			if (session) this.changesAction(session, action, 'oneRepository');
		}));
		for (const provider of providers.getProviders()) this.trackProvider(provider);
		this._register(providers.onDidChangeProviders(({ removed, added }) => {
			for (const provider of removed) this.providerListeners.deleteAndDispose(provider.id);
			for (const provider of added) this.trackProvider(provider);
		}));
	}

	private isGitFolder(folder: URI): boolean {
		for (const { provider } of this.scm.repositories) {
			if (provider.providerId === 'git' && provider.rootUri && extUriBiasedIgnorePathCase.isEqualOrParent(folder, provider.rootUri)) return true;
		}
		return false;
	}

	private sessionFields(session: ISession) {
		return {
			agentSessionId: hashSessionIdForTelemetry(session.sessionId),
			providerId: getSessionsTelemetryProviderId(session.providerId),
			providerType: getSessionProviderType(session.application?.id),
			isExternal: !!session.application && session.application.id !== 'ash',
			chatCount: session.chats.get().length,
			...getSessionWorkspaceTelemetry(session, folder => this.isGitFolder(folder)),
		};
	}

	private requestSent(event: IChatRequestSubmittedEvent): void {
		if (this.telemetry.telemetryLevel !== TelemetryLevel.USAGE) return;
		const { sessionId, threadId, isNewSession, isNewChat } = event;
		// The first accepted turn precedes draft promotion. URI lookup includes prepared sessions.
		const session = this.sessions.getSession(sessionResource('session', sessionId));
		if (!session || session.composer || session.isArchived.get()) return;
		if (isNewChat) this.tracker.recordNewChatRequestSent(session);
		else this.tracker.recordRequestSent(session);
		const sessions = this.sessions.getSessions();
		const counts = isNewSession ? this.tracker.incrementAndGetUserRequestCounters(session) : this.tracker.getUserRequestCounters(session);
		// Capture all mutable state before the workspace search finishes.
		const fields = {
			...this.editorUsage.getTelemetry(), ...this.sessionFields(session), ...counts, ...getOtherSessionCounts(session, sessions),
			isNewSession, isNewChat,
			visibleSessionsCount: this.view.panes.get().filter(pane => pane.session.get() !== undefined).length,
			nonArchivedSessionListCount: getNonArchivedSessionListCount(sessions),
			chatModeKind: session.getChat(threadId)?.mode.get()?.kind === 'agent' ? 'agent' : '',
			...requestFields(event),
		};
		void this.workspaceFileCount(session).then(workspaceFileCount => {
			if (!this.isDisposed && this.telemetry.telemetryLevel === TelemetryLevel.USAGE) {
				this.telemetry.publicLog2<SessionRequestSentEvent, SessionRequestSentClassification>('agents/requestSent', { ...fields, workspaceFileCount });
			}
		});
	}

	private workspaceFileCount(session: ISession): Promise<number> {
		const folders = sessionFileWorkspaces(session, session.workspace.get());
		if (!folders.length || this.telemetry.telemetryLevel !== TelemetryLevel.USAGE) return Promise.resolve(-1);
		const excludePatterns = (this.configuration.getValue<string>('search.excludePatterns') ?? '').split(',').map(pattern => pattern.trim()).filter(Boolean);
		const key = JSON.stringify([session.providerId, folders.map(folder => extUriBiasedIgnorePathCase.getComparisonKey(sessionWorkspaceUri(folder))), excludePatterns]);
		const cached = this.fileCounts.get(key);
		if (cached) return cached;
		const count = this.countFiles(session.sessionId, folders, excludePatterns).catch(() => -1);
		this.fileCounts.set(key, count);
		return count;
	}

	private async countFiles(sessionId: string, folders: ReturnType<typeof sessionFileWorkspaces>, excludePatterns: string[]): Promise<number> {
		let count = 0;
		for (const folder of folders) {
			if (this.isDisposed) return -1;
			// Ash supplies the total separately. Request only the minimum permitted result page.
			const result = await this.search.glob({
				resource: sessionWorkspaceUri(folder), target: { type: 'session', sessionId, path: folder.root },
			}, { includePatterns: [], excludePatterns, maxResults: 1 }, this.cancellation.signal);
			count += result.totalMatches;
			if (count >= MAX_WORKSPACE_FILE_COUNT) return MAX_WORKSPACE_FILE_COUNT;
		}
		return count;
	}

	private withActionFields(session: ISession, log: (data: SessionActionEvent) => void): void {
		if (this.telemetry.telemetryLevel !== TelemetryLevel.USAGE) return;
		const changes = getSessionChangesSummary(session);
		const fields = {
			...this.sessionFields(session),
			sessionFilesChanged: changes?.filesChanged ?? 0,
			sessionLinesAdded: changes?.linesAdded ?? 0,
			sessionLinesDeleted: changes?.linesDeleted ?? 0,
		};
		void this.workspaceFileCount(session).then(workspaceFileCount => {
			if (!this.isDisposed && this.telemetry.telemetryLevel === TelemetryLevel.USAGE) log({ ...fields, workspaceFileCount });
		});
	}

	private action(session: ISession, action: 'archived' | 'deleted' | 'unarchived' | 'sessionRestored' | 'sessionRenamed' | 'chatRenamed' | 'chatArchived' | 'fixCIChecks' | 'checkoutPullRequest' | 'initializeRepository'): void {
		if (action !== 'archived' && action !== 'deleted' && action !== 'unarchived') this.tracker.bumpCounter(session, action);
		this.withActionFields(session, data => {
			switch (action) {
				case 'archived': this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/sessionArchived', data); break;
				case 'deleted': this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/sessionDeleted', data); break;
				case 'unarchived':
				case 'sessionRestored':
					this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/sessionUnarchived', data);
					if (action === 'sessionRestored') this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/sessionRestored', data);
					break;
				case 'sessionRenamed': this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/sessionRenamed', data); break;
				case 'chatRenamed': this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/chatRenamed', data); break;
				case 'chatArchived': this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/chatArchived', data); break;
				case 'checkoutPullRequest': this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/checkoutPullRequest', data); break;
				case 'initializeRepository': this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/initializeRepository', data); break;
				case 'fixCIChecks': this.telemetry.publicLog2<SessionActionEvent, SessionActionClassification>('agents/fixCIChecks', data); break;
			}
		});
	}

	private changesAction(session: ISession, action: 'commit' | 'syncChanges' | 'createPullRequest' | 'createDraftPullRequest' | 'mergePullRequest', scope: ChangesActionEvent['scope']): void {
		this.tracker.bumpCounter(session, action);
		const roots = sessionFileWorkspaces(session, sessionExecutionWorkspace(session)).map(sessionWorkspaceUri);
		const repositories = new Set<string>();
		for (const { provider } of this.scm.repositories) {
			const root = provider.rootUri;
			if (root && provider.providerId === 'git' && roots.some(folder =>
				extUriBiasedIgnorePathCase.isEqualOrParent(root, folder) || extUriBiasedIgnorePathCase.isEqualOrParent(folder, root))) {
				repositories.add(extUriBiasedIgnorePathCase.getComparisonKey(root));
			}
		}
		this.withActionFields(session, fields => {
			const data = { ...fields, scope, repositoryCount: repositories.size || fields.gitFolderCount };
			switch (action) {
				case 'commit': this.telemetry.publicLog2<ChangesActionEvent, ChangesActionClassification>('agents/commit', data); break;
				case 'syncChanges': this.telemetry.publicLog2<ChangesActionEvent, ChangesActionClassification>('agents/syncChanges', data); break;
				case 'createPullRequest': this.telemetry.publicLog2<ChangesActionEvent, ChangesActionClassification>('agents/createPullRequest', data); break;
				case 'createDraftPullRequest': this.telemetry.publicLog2<ChangesActionEvent, ChangesActionClassification>('agents/createDraftPullRequest', data); break;
				case 'mergePullRequest': this.telemetry.publicLog2<ChangesActionEvent, ChangesActionClassification>('agents/mergePullRequest', data); break;
			}
		});
	}

	private snapshotSessions(sessions: readonly ISession[]): void {
		for (const session of sessions) {
			if (this.tracker.isTracked(session.sessionId) && !session.isArchived.get()) this.tracker.updateSessionState(session);
		}
	}

	private observeSession(session: ISession): void {
		if (!this.tracker.isTracked(session.sessionId)) return;
		if (!session.isArchived.get()) this.tracker.updateSessionState(session);
		else if (!this.sessions.pendingArchives.get().has(session.sessionId)) this.finish(session.sessionId, 'archivedRemotely', session);
	}

	private trackProvider(provider: ISessionsProvider): void {
		const reconcile = () => { void this.reconcile(provider); };
		this.providerListeners.set(provider.id, provider.catalog.onDidReload(reconcile));
		if (provider.catalog.hasLoaded) reconcile();
	}

	private async reconcile(provider: ISessionsProvider): Promise<void> {
		const missing: string[] = [];
		for (const id of this.tracker.getTrackedIds(provider.id)) {
			const sessionId = provider.catalog.toSessionId(id);
			const session = provider.getSession(sessionId);
			if (!session) missing.push(sessionId);
			else if (session.isArchived.get()) this.observeSession(session);
		}
		if (!missing.length) return;
		// The first page omits archived and older sessions. A successful, targeted
		// lookup is required before an absent ID can be considered deleted.
		let records: readonly ISession[];
		try { records = await provider.catalog.readCatalogByIds(missing); }
		catch { return; } // A reconnect or the next catalog reload will retry.
		if (this.isDisposed || this.providers.getProvider(provider.id) !== provider) return;
		const byId = new Map(records.map(session => [session.sessionId, session]));
		for (const id of missing) {
			const session = provider.getSession(id) ?? byId.get(id);
			if (!session) this.finish(id, 'deletedRemotely');
			else if (session.isArchived.get()) this.observeSession(session);
		}
	}

	private finish(id: string, reason: SessionDoneReason, session?: ISession): void {
		if (!this.tracker.isTracked(id)) return;
		this.typing.flush(id);
		const summary = this.tracker.finalize(id, reason, session);
		if (summary && this.telemetry.telemetryLevel === TelemetryLevel.USAGE) {
			this.telemetry.publicLog2<ISessionLifecycleSummary, SessionSummaryClassification>('agents/sessionSummary', summary);
		}
	}
}

type Field<T extends string> = { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: T; };
type Metric<T extends string> = Field<T> & { isMeasurement: true; };
function requestFields({ queryLength = 0, attachmentCounts }: IChatRequestSubmittedEvent) {
	const counts: Record<string, number> = {};
	let totalAttachementCount = 0;
	// Only product-defined categories may cross the telemetry boundary.
	for (const key of ['file', 'directory', 'image', 'audio', 'instruction', 'chat', 'context'] as const) {
		const count = attachmentCounts?.[key];
		if (count && Number.isSafeInteger(count) && count > 0) {
			counts[key] = count;
			totalAttachementCount += count;
		}
	}
	return {
		queryLength: Number.isSafeInteger(queryLength) && queryLength > 0 ? queryLength : 0,
		totalAttachementCount, fileAttachmentCount: counts.file ?? 0,
		imageAttachmentCount: counts.image ?? 0, attachmentKinds: JSON.stringify(counts),
	};
}

type SessionFields = {
	owner: 'ash';
	agentSessionId: Field<'Hashed session identity for correlating requests with their summary.'>;
	providerId: Field<'Provider category for comparing usage across host types.'>;
	providerType: Field<'Bounded application type for comparing session sources.'>;
	isExternal: Metric<'Whether another application created the session for measuring imported usage.'>;
	isolationKind: Field<'Managed worktree or folder for comparing isolation choices.'>;
	chatCount: Metric<'Chats in the session at the time of the action for measuring multi-chat use.'>;
	workspaceHash: Field<'Hashed workspace identity for grouping sessions by workspace.'>;
	isVirtualWorkspace: Metric<'Whether execution uses a nonlocal directory for comparing environments.'>;
	isMultiRoot: Metric<'Whether the session used multiple folders for measuring workspace complexity.'>;
	hasGitRepository: Metric<'Whether a Git checkout was observed for measuring repository workflows.'>;
	workspaceKind: Field<'Workspace category for comparing single and multi-folder usage.'>;
	folderCount: Metric<'Number of workspace folders for measuring workspace size.'>;
	gitFolderCount: Metric<'Number of Git folders for measuring repository usage.'>;
	nonGitFolderCount: Metric<'Number of other folders for measuring mixed workspaces.'>;
};
type CounterFields = {
	userSessionsTotal: Metric<'New sessions observed on the installation for measuring adoption.'>;
	userSessionsForProvider: Metric<'New sessions for this provider category for measuring repeat usage.'>;
	userSessionsInWorkspace: Metric<'New sessions in this workspace for measuring repeat usage.'>;
};
type SessionEvent = Pick<ISessionLifecycleSummary, 'agentSessionId' | 'providerId' | 'providerType' | 'isExternal' | 'chatCount'>
	& ReturnType<typeof getSessionWorkspaceTelemetry> & { workspaceFileCount: number; };
type SessionEventFields = SessionFields & {
	workspaceFileCount: Metric<'Files in the workspace, capped at 20000, or -1 when unavailable, for measuring workspace size.'>;
};
type SessionActionEvent = SessionEvent & {
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
};
type SessionActionClassification = SessionEventFields & {
	comment: 'Measures when users perform a session or chat action and the size of the changes at that time.';
	sessionFilesChanged: Metric<'Changed files at this action for measuring change scope.'>;
	sessionLinesAdded: Metric<'Lines added at this action for measuring change size.'>;
	sessionLinesDeleted: Metric<'Lines deleted at this action for measuring change size.'>;
};
type FeedbackAddedEvent = SessionActionEvent & { hasSuggestion: boolean; hasExistingFeedbackForFile: boolean; };
type FeedbackAddedClassification = SessionActionClassification & {
	hasSuggestion: Metric<'Whether a proposed edit accompanied the comment for measuring suggestions.'>;
	hasExistingFeedbackForFile: Metric<'Whether a previous comment exists on this file for measuring feedback density.'>;
};
type FeedbackSubmittedEvent = SessionActionEvent & { totalCount: number; userCount: number; codeReviewCount: number; prReviewCount: number; replyCount: number; };
type FeedbackSubmittedClassification = SessionActionClassification & {
	totalCount: Metric<'Number of comments submitted together for measuring feedback volume.'>;
	userCount: Metric<'User-authored comments for measuring feedback sources.'>;
	codeReviewCount: Metric<'Converted agent comments for measuring feedback sources.'>;
	prReviewCount: Metric<'Converted pull request comments for measuring feedback sources.'>;
	replyCount: Metric<'Replies included for measuring feedback discussion.'>;
};
type ChangesActionEvent = SessionActionEvent & { scope: 'oneRepository' | 'unknown'; repositoryCount: number; };
type ChangesActionClassification = SessionActionClassification & {
	scope: Field<'Repository scope for comparing changes operations.'>;
	repositoryCount: Metric<'Known session repositories for measuring multi-repository use.'>;
};
type StickinessClassification = SessionActionClassification & { sticky: Metric<'Pin state after toggling for comparing pin and unpin actions.'>; };
type MaximizeClassification = SessionActionClassification & { maximized: Metric<'Maximized state after toggling for comparing expand and restore actions.'>; };

type SessionRequestSentEvent = SessionEvent & IUserRequestCounters & ReturnType<EditorChatUsage['getTelemetry']>
	& ReturnType<typeof getOtherSessionCounts> & ReturnType<typeof requestFields> & {
		isNewSession: boolean;
		isNewChat: boolean;
		visibleSessionsCount: number;
		nonArchivedSessionListCount: number;
		chatModeKind: string;
	};
type SessionRequestSentClassification = SessionEventFields & CounterFields & {
	comment: 'Counts accepted requests in the Agents window.';
	editorSessionsByProvider: Field<'Editor session starts by provider category for comparing window usage.'>;
	editorMessages: Metric<'Accepted editor messages for measuring repeat editor usage.'>;
	editorMessagesWithOtherSessionInProgress: Metric<'Editor messages during another active conversation in the same window for measuring parallel usage.'>;
	editorMessagesWithOtherSessionInProgressAcrossWindows: Metric<'Editor messages during another active conversation in any editor window for measuring parallel usage.'>;
	editorLastMessageSecondsAgo: Metric<'Elapsed seconds since the last editor message for measuring switching between windows.'>;
	isNewSession: Metric<'Whether this request started a session for measuring creation frequency.'>;
	isNewChat: Metric<'Whether this request started a chat for measuring thread creation.'>;
	visibleSessionsCount: Metric<'Occupied session panes for measuring parallel workflows.'>;
	nonArchivedSessionListCount: Metric<'Listed sessions excluding archived sessions and automation for measuring list size.'>;
	chatModeKind: Field<'Chat mode category for comparing session usage.'>;
	queryLength: Metric<'Message length for measuring query size.'>;
	totalAttachementCount: Metric<'Total attachments for measuring context usage.'>;
	fileAttachmentCount: Metric<'File attachments for measuring file context usage.'>;
	imageAttachmentCount: Metric<'Image attachments for measuring visual context usage.'>;
	attachmentKinds: Field<'Counts per known attachment kind for measuring context mix.'>;
	currentWorkspaceFolderInProgress: Metric<'Other running folder sessions for measuring parallel work in this workspace.'>;
	currentWorkspaceFolderUnread: Metric<'Other unread folder sessions for measuring outstanding work in this workspace.'>;
	currentWorkspaceFolderWaitingForInput: Metric<'Other folder sessions waiting for input for measuring attention demand.'>;
	currentWorkspaceFolderNotDone: Metric<'Other active folder sessions for measuring workload in this workspace.'>;
	currentWorkspaceInProgress: Metric<'Other running sessions in this workspace for measuring parallel work.'>;
	currentWorkspaceUnread: Metric<'Other unread sessions in this workspace for measuring outstanding work.'>;
	currentWorkspaceWaitingForInput: Metric<'Other sessions waiting for input in this workspace for measuring attention demand.'>;
	currentWorkspaceNotDone: Metric<'Other active sessions in this workspace for measuring workload.'>;
	allWorkspacesInProgress: Metric<'Other running sessions across workspaces for measuring parallel work.'>;
	allWorkspacesUnread: Metric<'Other unread sessions across workspaces for measuring outstanding work.'>;
	allWorkspacesWaitingForInput: Metric<'Other sessions waiting for input across workspaces for measuring attention demand.'>;
	allWorkspacesNotDone: Metric<'Other active sessions across workspaces for measuring workload.'>;
};
type SessionSummaryClassification = Omit<SessionFields, 'chatCount'> & CounterFields & {
	comment: 'Summarizes one observed session lifetime when it is archived or deleted.';
	doneReason: Field<'Completion action and client origin for comparing session outcomes.'>;
	feedbackAdded: Metric<'New user comments for measuring review activity.'>;
	feedbackSubmitted: Metric<'Confirmed comment batches for measuring review activity.'>;
	fixCIChecks: Metric<'Accepted CI repair requests for measuring checks workflows.'>;
	firstRequestSentInThisClient: Metric<'Whether this client sent a request for identifying action-only sessions.'>;
	timeSinceFirstObservedMs: Metric<'Time from first interaction to completion for measuring lifetime.'>;
	timeSinceFirstRequestMs: Metric<'Time since the first local request for measuring request lifetime.'>;
	appLaunchesSinceFirstObserved: Metric<'Window starts since the first interaction for measuring resumed work.'>;
	requestsSent: Metric<'Accepted requests for measuring session depth.'>;
	chatCount: Metric<'Chats started for measuring multi-thread use.'>;
	sessionRenamed: Metric<'Renames for measuring session organization.'>;
	sessionRestored: Metric<'Explicit restore actions for measuring session reuse.'>;
	chatArchived: Metric<'Archived child chats for measuring thread management.'>;
	chatRenamed: Metric<'Renamed chats for measuring thread organization.'>;
	commit: Metric<'Commit invocations for measuring repository workflows.'>;
	stickinessToggled: Metric<'Pin toggles for measuring pane organization.'>;
	maximizeToggled: Metric<'Maximize toggles for measuring pane layout usage.'>;
	taskRun: Metric<'Tasks started in session folders for measuring automation.'>;
	configuredTasksCount: Metric<'Configured tasks at first request for measuring workspace setup.'>;
	hasWorktreeCreatedTask: Metric<'Whether tasks declared worktree creation at first request for measuring setup automation.'>;
	checkoutPullRequest: Metric<'Pull request checkouts for measuring review workflows.'>;
	initializeRepository: Metric<'Repository initialization requests for measuring project setup.'>;
	createPullRequest: Metric<'Pull request creation requests for measuring publication.'>;
	createDraftPullRequest: Metric<'Draft creation requests for measuring early publication.'>;
	mergePullRequest: Metric<'Pull request merge invocations for measuring delivery.'>;
	syncChanges: Metric<'Synchronization invocations for measuring repository workflows.'>;
	typedCharacters: Metric<'Characters manually typed for measuring direct editing.'>;
	typedFileCount: Metric<'Distinct files typed in for measuring editing breadth.'>;
	filesChanged: Metric<'Files changed in the main chat for measuring change scope.'>;
	linesAdded: Metric<'Lines inserted for measuring change size.'>;
	linesDeleted: Metric<'Lines removed for measuring change size.'>;
	pullRequestCount: Metric<'Associated pull requests for measuring publication.'>;
	pullRequestStatus: Field<'Last observed pull request state for comparing outcomes.'>;
	pullRequestArtifactMergedCount: Metric<'Merged pull request artifacts for measuring delivery.'>;
	pullRequestArtifactOpenCount: Metric<'Open pull request artifacts for measuring pending work.'>;
	pullRequestArtifactClosedCount: Metric<'Closed pull request artifacts for measuring outcomes.'>;
	pullRequestArtifactDraftCount: Metric<'Draft pull request artifacts for measuring pending work.'>;
	issueArtifactCount: Metric<'Issue outputs for measuring issue workflows.'>;
	otherArtifactCount: Metric<'Other outputs for measuring artifact mix.'>;
	artifactCount: Metric<'Produced artifacts for measuring session output.'>;
	referenceCount: Metric<'Referenced resources for measuring session context.'>;
};
