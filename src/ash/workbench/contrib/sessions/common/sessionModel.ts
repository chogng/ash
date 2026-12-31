import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { IChatService } from '../../../services/chat/common/chatService.js';
import { buildAgentHostSessionWorkspace } from './agentHostSessionWorkspace.js';
import { localize } from '../../../../nls.js';
import type { ThreadChangesSummary, TurnChangeDetails, TurnChangeSetSummary } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import { constObservable, derived, observableValue, transaction, type IObservable } from '../../../../base/common/observable.js';
import type { ISessionArtifact } from '../../../../platform/agentHost/common/sessionArtifacts.js';
import { LocalChatSessionUri } from '../../chat/common/model/chatUri.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from './agentHostSessionsProvider.js';
import {
	getMainChat, sessionResource,
	type AgentThreadExecutionStatus, type AgentTreeNode, type ApprovalMode, type SessionMembershipStatus,
	type IChat, type ISession, type ISessionApplication, type ISessionGitBranch, type ISessionWorkspace,
	type ModelRef, type SessionId, type SessionManagementInfo, SessionStatus, ChatInteractivity, ChatModelSource, createSessionFileChange, type ISessionCapabilities, type ISessionChangeset, type IChatCheckpoints, type ThreadId, type ThreadOrigin,
} from '../../../services/sessions/common/session.js';

interface ChatInit {
	readonly threadId: ThreadId;
	readonly modelRef?: ModelRef;
	readonly agentId?: string;
	readonly permissionLevel?: ApprovalMode;
	readonly createdAt?: Date;
	/** Per-chat activity from the provider; unknown timestamps stay absent. */
	readonly updatedAt?: Date;
	readonly workspace?: ISessionWorkspace | null;
	readonly privateWorkspace?: ISessionWorkspace;
	/** Git metadata supplied by the provider for this chat's execution directory. */
	readonly gitBranch?: ISessionGitBranch;
	readonly origin: ThreadOrigin;
	readonly status: SessionMembershipStatus;
	readonly title?: string;
	readonly recap?: string;
	readonly executionStatus?: AgentThreadExecutionStatus;
	readonly management?: SessionManagementInfo;
}

interface SessionInit {
	readonly composer?: import('../../../services/sessions/common/session.js').ISessionComposerState;
	/** Memory storage is determined by server access and stays fixed across work modes. */
	readonly windowMode?: ISession['windowMode'];
	readonly memoryNamespace?: 'chat' | 'code';
	/** Provenance belongs to the provider registry; sessionId is the window identity. */
	readonly providerId?: string;
	readonly providerLabel?: string;
	readonly backendSessionId?: string;
	readonly application?: ISessionApplication;
	readonly isWorktree?: boolean;
	readonly sessionId: SessionId;
	readonly source?: 'automation';
	readonly title: string;
	readonly status: SessionMembershipStatus;
	readonly untitled?: boolean;
	readonly capabilities?: ISessionCapabilities;
	readonly model?: ModelRef | null;
	readonly management?: SessionManagementInfo;
	readonly workspace?: ISessionWorkspace | null;
	/** App-allocated execution directory, excluded from the user's workspace and project catalog. */
	readonly privateWorkspace?: ISessionWorkspace;
	/** File roots granted to this Session independently of its execution directory. */
	readonly fileFolders?: readonly ISessionWorkspace[];
	readonly nextApprovalMode: ApprovalMode;
	readonly chats: readonly (ChatInit | IChat)[];
	/** Provider-owned artifacts and references. Absence means the provider has no projection. */
	readonly artifacts?: IObservable<readonly ISessionArtifact[]>;
	/** Server-owned projection; absent only before an active Session has been subscribed. */
	readonly agentTree?: readonly AgentTreeNode[];
}

function activityStatus(info?: SessionManagementInfo, execution?: AgentThreadExecutionStatus): SessionStatus {
	if (info?.status === 'needsInput' || execution === 'waiting') return SessionStatus.NeedsInput;
	if (info?.status === 'working' || execution === 'running' || execution === 'queued') return SessionStatus.InProgress;
	if (info?.status === 'failed' || execution === 'failed') return SessionStatus.Error;
	return SessionStatus.Completed;
}

const defaultCapabilities: ISessionCapabilities = {
	supportsMultipleChats: true, supportsIndependentChatReadState: true,
	supportsRename: true, supportsDelete: true, supportsFork: false, supportsMoveChat: false, supportsChangeDirectory: false,
};

class ChatModel implements IChat {
	private readonly data;
	readonly sessionId;
	readonly threadId;
	readonly resource;
	readonly title;
	readonly management;
	readonly status;
	readonly workspace;
	readonly updatedAt;
	readonly executionStatus;
	readonly origin;

	readonly isArchived;
	readonly isRead: IObservable<boolean>;
	readonly interactivity;
	readonly capabilities;
	readonly modelId;
	readonly permissionLevel;
	readonly mode;
	readonly modelSource;
	readonly effortChoice = observableValue<{ effort: import('../../../services/chat/common/modelCatalog.js').ModelReasoningEffort | undefined; } | undefined>(this, undefined);
	readonly modelChoice = observableValue<{ model: ModelRef | undefined; } | undefined>(this, undefined);
	readonly approvalChoice = observableValue<ApprovalMode | undefined>(this, undefined);
	readonly turnChanges = new ChatTurnChanges(this);
	readonly captures = new Map<string, { revision: number; set?: ISessionChangeset; }>();
	readonly changesets = observableValue<readonly ISessionChangeset[] | undefined>(this, undefined);
	readonly changes = derived(reader => this.changesets.read(reader)?.flatMap(set => set.changes.read(reader)) ?? []);
	readonly checkpoints = derived<IChatCheckpoints | undefined>(reader => {
		const sets = this.changesets.read(reader);
		const firstCheckpointRef = sets?.[0]?.originalCheckpointRef.read(reader);
		const lastCheckpointRef = sets?.at(-1)?.modifiedCheckpointRef.read(reader);
		return firstCheckpointRef && lastCheckpointRef ? { firstCheckpointRef, lastCheckpointRef } : undefined;
	});

	get ownModelRef() { return this.data.get().modelRef; }
	get ownPermission() { return this.data.get().permissionLevel; }
	get createdAt() { return this.data.get().createdAt; }
	readonly privateWorkspace;
	readonly ownWorkspace;
	readonly gitBranch;
	readonly recap;

	constructor(session: Pick<SessionInit, 'sessionId' | 'workspace' | 'privateWorkspace'>, chat: ChatInit, parent?: SessionModel) {
		this.sessionId = session.sessionId;
		this.threadId = chat.threadId;
		this.resource = LocalChatSessionUri.forSession(session.sessionId, chat.threadId);
		this.data = observableValue(this, chat);
		this.privateWorkspace = this.data.map(value => value.privateWorkspace);
		this.ownWorkspace = this.data.map(value => value.workspace);
		this.recap = this.data.map(value => value.recap);
		this.gitBranch = this.data.map(value => value.gitBranch);
		this.title = this.data.map(value => value.title);
		this.management = this.data.map(value => value.management);
		this.isArchived = this.data.map(value => value.status === 'archived');
		this.status = derived(reader => {
			const value = this.data.read(reader);
			return parent?.untitled.read(reader) ? SessionStatus.Untitled : activityStatus(value.management, value.executionStatus);
		});
		this.interactivity = derived(reader => this.isArchived.read(reader) || parent?.isArchived.read(reader) ? ChatInteractivity.ReadOnly : ChatInteractivity.Full);
		this.capabilities = derived(reader => {
			const capabilities = parent?.capabilities.read(reader);
			const writable = this.interactivity.read(reader) === ChatInteractivity.Full;
			return {
				supportsFork: writable && !!capabilities?.supportsFork,
				supportsMove: writable && !!capabilities?.supportsMoveChat && this.threadId !== this.sessionId && this.origin.read(reader).type === 'root',
			};
		});
		this.mode = this.data.map(({ agentId }) => agentId ? { id: agentId, kind: 'agent' } : undefined);
		this.modelSource = derived(reader => {
			const choice = this.modelChoice.read(reader);
			if (choice) return choice.model ? ChatModelSource.Chosen : undefined;
			return this.data.read(reader).modelRef?.model ? ChatModelSource.Chosen : parent?.modelId.read(reader) ? ChatModelSource.CarriedOver : undefined;
		});
		this.modelId = derived(reader => {
			const choice = this.modelChoice.read(reader);
			return choice ? choice.model?.model : this.data.read(reader).modelRef?.model ?? parent?.modelId.read(reader);
		});
		this.permissionLevel = derived(reader => this.approvalChoice.read(reader) ?? this.data.read(reader).permissionLevel ?? parent?.permissionLevel.read(reader) ?? 'manual');
		this.isRead = derived(reader => {
			const seen = parent?.lastViewed.read(reader)?.(this, reader) ?? 0;
			const activity = this.management.read(reader) ?? (parent?.mainChat.read(reader) === this ? parent.management.read(reader) : undefined);
			return Math.max(this.updatedAt.read(reader)?.getTime() ?? 0, activity?.statusChangedAtUnixMs ?? 0) <= seen;
		});
		this.updatedAt = this.data.map(value => value.updatedAt);
		this.executionStatus = this.data.map(value => value.executionStatus);
		this.origin = this.data.map(value => value.origin);
		this.workspace = observableValue(this, effectiveWorkspace(session, chat));
	}

	update(session: SessionInit, chat: ChatInit): void {
		this.data.set(chat);
		this.workspace.set(effectiveWorkspace(session, chat));
	}
}

export function chatComposer(chat: IChat | undefined): Pick<ChatModel, 'ownModelRef' | 'effortChoice' | 'modelChoice' | 'approvalChoice' | 'ownPermission'> | undefined {
	return chat instanceof ChatModel ? chat : undefined;
}

/** Project only captures already loaded by the conversation. Do not trigger file reads for the catalog. */
export function chatTurnChanges(chat: IChat | undefined): ChatTurnChanges | undefined {
	return chat instanceof ChatModel ? chat.turnChanges : undefined;
}

class ChatTurnChanges {
	private readonly observers = new Set<() => void>();
	private listener?: IDisposable;

	private generation = 0;
	private loading?: TurnChangeSetSummary[];
	private readonly changeDetails = new Map<string, TurnChangeDetails>();
	private readonly pendingChangeDetails = new Map<string, { revision: number; result: Promise<void>; }>();
	summaries: readonly TurnChangeSetSummary[] = [];
	private summarySequence = -1;
	readonly changesSummary = observableValue<ThreadChangesSummary['statistics'] | undefined>(this, undefined);

	constructor(private readonly chat: ChatModel) { }

	/** Share only aggregate counts with the session. File details stay with the visible chat. */
	acceptThreadSummary({ sequence, statistics }: Pick<ThreadChangesSummary, 'sequence' | 'statistics'>): void {
		if (sequence < this.summarySequence) return;
		this.summarySequence = sequence;
		this.changesSummary.set(statistics);
	}

	observe(service: IChatService, notify: () => void): IDisposable {
		this.observers.add(notify);
		if (!this.listener) {
			this.listener = service.onDidUpdateTurnChanges(update => {
				if (update.sessionId === this.chat.sessionId && update.threadId === this.chat.threadId) this.accept(update.changeSets);
			});
		}
		return toDisposable(() => {
			this.observers.delete(notify);
			if (this.observers.size) return;
			this.listener?.dispose();
			this.listener = undefined;
			this.invalidate();
		});
	}

	private invalidate(): void {
		this.generation++;
		this.loading = undefined;
		this.pendingChangeDetails.clear();
	}

	async refresh(service: IChatService, resetAtSequence?: number): Promise<void> {
		if (resetAtSequence !== undefined) {
			this.invalidate();
			if (resetAtSequence > this.summarySequence) {
				this.summarySequence = resetAtSequence;
				this.changesSummary.set(undefined);
			}
			this.summaries = [];
			this.publish();
		}
		if (this.loading) return;
		const updates: TurnChangeSetSummary[] = [];
		this.loading = updates;
		try {
			const list = await service.listTurnChanges(this.chat.sessionId, this.chat.threadId);
			if (this.loading !== updates) return;
			// A full list removes absent captures. Replay only deltas received during this read.
			const retained = new Set(list.map(entry => entry.changeSetId));
			this.summaries = this.summaries.filter(entry => retained.has(entry.changeSetId));
			this.loading = undefined;
			this.accept([...list, ...updates]);
		} catch {
			if (this.loading === updates) this.loading = undefined;
		}
	}

	accept(updates: readonly TurnChangeSetSummary[]): void {
		this.loading?.push(...updates);
		const byId = new Map(this.summaries.map(entry => [entry.changeSetId, entry]));
		for (const entry of updates) {
			if (entry.sessionId !== this.chat.sessionId || entry.threadId !== this.chat.threadId) continue;
			const previous = byId.get(entry.changeSetId);
			if (!previous || entry.revision >= previous.revision) byId.set(entry.changeSetId, entry);
		}
		this.summaries = [...byId.values()];
		this.publish();
	}

	private publish(): void {
		const live = new Map(this.summaries.map(entry => [entry.changeSetId, entry]));
		for (const id of this.chat.captures.keys()) {
			const entry = live.get(id);
			if (!entry) this.chat.captures.delete(id);
			if (!entry || entry.captureState === 'discarded' || entry.revision !== this.changeDetails.get(id)?.summary.revision) this.changeDetails.delete(id);
			if (!entry || entry.captureState === 'discarded' || entry.revision !== this.pendingChangeDetails.get(id)?.revision) this.pendingChangeDetails.delete(id);
		}
		updateChatChanges(this.chat, this.summaries, this.changeDetails);
		for (const notify of [...this.observers]) notify();
	}

	details(id: string): TurnChangeDetails | undefined { return this.changeDetails.get(id); }

	loadDetails(service: IChatService, changeSet: TurnChangeSetSummary): Promise<void> | undefined {
		const owner = this.chat;
		const { changeSetId, revision } = changeSet;
		if (owner.sessionId !== changeSet.sessionId || owner.threadId !== changeSet.threadId
			|| changeSet.captureState === 'discarded' || this.changeDetails.get(changeSetId)?.summary.revision === revision) return;
		const pending = this.pendingChangeDetails.get(changeSetId);
		if (pending && pending.revision >= revision) return pending.result;
		const generation = this.generation;
		const result = service.readTurnChange(owner.sessionId, owner.threadId, changeSetId).then(details => {
			if (generation !== this.generation || this.pendingChangeDetails.get(changeSetId)?.result !== result) return;
			const current = this.summaries.find(candidate => candidate.changeSetId === changeSetId);
			if (details.summary.changeSetId !== changeSetId || current?.captureState === 'discarded' || current?.revision !== details.summary.revision
				|| details.summary.threadId !== owner.threadId || details.summary.sessionId !== owner.sessionId) return;
			this.changeDetails.set(changeSetId, details);
			this.publish();
		}, () => {
			// A failed file-list read leaves the summary available for the next request.
		}).finally(() => {
			if (this.pendingChangeDetails.get(changeSetId)?.result === result) this.pendingChangeDetails.delete(changeSetId);
		});
		this.pendingChangeDetails.set(changeSetId, { revision, result });
		return result;
	}
}

function updateChatChanges(chat: ChatModel, summaries: readonly TurnChangeSetSummary[], details: ReadonlyMap<string, TurnChangeDetails>): void {
	// Two panes can load the same chat at different speeds. Preserve newer revisions and loaded files.
	for (const summary of summaries) {
		if (summary.sessionId !== chat.sessionId || summary.threadId !== chat.threadId) continue;
		const { changeSetId, revision } = summary;
		const previous = chat.captures.get(changeSetId);
		if (previous && previous.revision > revision) continue;
		if (summary.captureState === 'discarded') {
			chat.captures.set(changeSetId, { revision });
			continue;
		}
		const capture = details.get(changeSetId);
		const files = capture?.summary.revision === revision ? capture.files : undefined;
		if (previous?.revision === revision && (!files || !previous.set?.isLoadingChanges.get())) continue;
		const set: ISessionChangeset = {
			id: summary.changeSetId,
			label: localize('sessions.changes.turn', 'Turn {0}', summary.turnId),
			isEnabled: constObservable(true), isDefault: constObservable(false),
			isLoadingChanges: constObservable(!files),
			changes: constObservable(files?.map(file => createSessionFileChange(summary, file)) ?? []),
			// Ash stores before/after contents, without Git checkpoint references.
			originalCheckpointRef: constObservable(undefined), modifiedCheckpointRef: constObservable(undefined),
			operations: constObservable([]),
			async invokeOperation() { throw new Error('Resolve the change set before invoking an operation.'); },
		};
		chat.captures.set(changeSetId, { revision, set });
	}
	const next = Array.from(chat.captures.values()).flatMap(entry => entry.set ?? []);
	const current = chat.changesets.get();
	if (current?.length !== next.length || next.some((set, index) => set !== current[index])) chat.changesets.set(next);
}

function effectiveWorkspace(session: Pick<SessionInit, 'workspace' | 'privateWorkspace'>, chat: ChatInit): ISessionWorkspace | null | undefined {
	return chat.privateWorkspace ?? (chat.workspace === undefined ? session.privateWorkspace ?? session.workspace : chat.workspace);
}

function chatValues(chat: IChat): ChatInit {
	return {
		threadId: chat.threadId, origin: chat.origin.get(), title: chat.title.get(), status: chat.isArchived.get() ? 'archived' : 'active',
		createdAt: chat.createdAt, updatedAt: chat.updatedAt.get(), management: chat.management.get(),
		workspace: chat.ownWorkspace.get(), privateWorkspace: chat.privateWorkspace.get(), gitBranch: chat.gitBranch.get(),
		agentId: chat.mode.get()?.id, modelRef: chat instanceof ChatModel ? chat.ownModelRef : undefined, permissionLevel: chat instanceof ChatModel ? chat.ownPermission : chat.permissionLevel.get(),
		recap: chat.recap.get(), executionStatus: chat.executionStatus.get(),
	};
}

/** Never feed a model's derived observable back into its own source. */
export function artifactSource(session: ISession) {
	return session instanceof SessionModel ? session.artifactSource : session.artifacts;
}

function sessionValues(session: ISession): SessionInit {
	return {
		composer: session.composer, sessionId: session.sessionId, providerId: session.providerId, providerLabel: session.providerLabel.get(),
		backendSessionId: session.backendSessionId, windowMode: session.windowMode, memoryNamespace: session.memoryNamespace,
		application: session.application, isWorktree: session.isWorktree, source: session.source, title: session.title.get(), status: session.isArchived.get() ? 'archived' : 'active',
		workspace: session.workspace.get(), privateWorkspace: session.privateWorkspace.get(), fileFolders: session.fileFolders.get(),
		model: session.model.get(), management: session.management.get(), nextApprovalMode: session.nextApprovalMode.get(),
		agentTree: session.agentTree.get(), artifacts: artifactSource(session), capabilities: session.capabilities.get(), untitled: session.status.get() === SessionStatus.Untitled, chats: session.chats.get(),
	};
}

export function createDraftSession(draft: import('../../../services/sessions/common/session.js').ISessionComposerState, providerId = draft.providerId) {
	const id = draft.untitledSessionId;
	const target = draft.workspace.type === 'multiple' ? draft.workspace.folders[0]?.target : draft.workspace;
	return new SessionModel({
		composer: draft, sessionId: id, providerId, title: draft.title, model: draft.model,
		status: 'active', untitled: true, nextApprovalMode: 'manual',
		workspace: target?.type === 'current' ? undefined : buildAgentHostSessionWorkspace(target),
		chats: [{ threadId: id, origin: { type: 'root' }, agentId: draft.agent?.sourceId ?? draft.agent?.name, title: draft.title, status: 'active' }],
	});
}

export function createSession(input: SessionInit): ISession {
	return new SessionModel(input);
}

export function copySession(session: ISession, changes: Partial<SessionInit>): ISession {
	return createSession({ ...sessionValues(session), ...changes });
}

export function copyChat(chat: IChat, changes: Partial<ChatInit>): IChat {
	return new ChatModel({ sessionId: chat.sessionId, workspace: chat.workspace.get() }, { ...chatValues(chat), ...changes });
}

/** Mutable adapter used only inside the owning provider catalog. */
export class SessionModel implements ISession {
	static from(session: ISession, providerId: string): SessionModel {
		return new SessionModel({ ...sessionValues(session), providerId });
	}

	private readonly data;
	private byThread = new Map<ThreadId, ChatModel>();
	revision = 0;
	readonly sessionId;
	readonly providerId;
	readonly resource;
	readonly title;
	readonly management;
	readonly providerLabel;
	readonly status;
	readonly workspace;
	readonly model;
	readonly chats = observableValue<readonly IChat[]>(this, []);
	readonly mode = derived(reader => this.mainChat.read(reader)?.mode.read(reader));
	readonly changesSummary = derived(reader => chatTurnChanges(this.mainChat.read(reader))?.changesSummary.read(reader));
	readonly mainChat: IObservable<IChat | undefined> = derived(reader => getMainChat(this, this.chats.read(reader), reader));

	get composer() { return this.data.get().composer; }
	get windowMode() { return this.data.get().windowMode; }
	get memoryNamespace() { return this.data.get().memoryNamespace; }
	get application() { return this.data.get().application; }
	get isWorktree() { return this.data.get().isWorktree; }
	get source() { return this.data.get().source; }
	get backendSessionId() { return this.data.get().backendSessionId; }
	readonly privateWorkspace;
	readonly fileFolders;
	readonly nextApprovalMode;
	readonly agentTree;
	private projection?: IObservable<readonly ISessionArtifact[]>;
	get artifacts() { return this.projection ?? this.artifactSource; }
	bindCatalog(lastViewed: ViewedAt): void {
		this.lastViewed.set(lastViewed);
		this.projection ??= derived(reader => this.data.read(reader).artifacts?.read(reader) ?? []);
	}
	get artifactSource() { return this.data.get().artifacts; }
	readonly untitled;
	readonly isArchived;
	readonly modelId;
	readonly permissionLevel;
	readonly capabilities;
	readonly lastViewed = observableValue<ViewedAt | undefined>(this, undefined);
	readonly isRead = derived(reader => this.chats.read(reader).every(chat => chat.isArchived.read(reader) || chat.isRead.read(reader)));
	readonly updatedAt = derived(reader => {
		let timestamp = this.management.read(reader)?.statusChangedAtUnixMs ?? 0;
		for (const chat of this.chats.read(reader)) timestamp = Math.max(timestamp, chat.updatedAt.read(reader)?.getTime() ?? 0);
		return timestamp ? new Date(timestamp) : undefined;
	});

	constructor(input: SessionInit) {
		this.sessionId = input.sessionId;
		this.providerId = input.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID;
		this.resource = sessionResource(input.untitled ? 'draft' : 'session', this.sessionId);
		this.data = observableValue(this, input);
		this.privateWorkspace = this.data.map(value => value.privateWorkspace);
		this.fileFolders = this.data.map(value => value.fileFolders);
		this.agentTree = this.data.map(value => value.agentTree);
		this.nextApprovalMode = this.data.map(value => value.nextApprovalMode);
		this.providerLabel = this.data.map(value => value.providerLabel);
		this.title = this.data.map(value => value.title);
		this.management = this.data.map(value => value.management);
		this.untitled = this.data.map(value => !!value.untitled);
		this.isArchived = this.data.map(value => value.status === 'archived');
		this.modelId = this.data.map(value => value.model?.model);
		this.permissionLevel = this.nextApprovalMode;
		this.capabilities = this.data.map(value => value.capabilities ?? defaultCapabilities);
		this.status = derived(reader => {
			if (this.untitled.read(reader)) return SessionStatus.Untitled;
			const activity = this.management.read(reader);
			if (activity) return activityStatus(activity);
			const states = this.chats.read(reader).filter(chat => !chat.isArchived.read(reader)).map(chat => chat.status.read(reader));
			return [SessionStatus.NeedsInput, SessionStatus.InProgress, SessionStatus.Error].find(status => states.includes(status)) ?? SessionStatus.Completed;
		});
		this.workspace = this.data.map(value => value.workspace);
		this.model = this.data.map(value => value.model);
		this.reconcile(input);
	}

	getChat(threadId: ThreadId): IChat | undefined {
		return this.byThread.get(threadId);
	}

	update(session: ISession): void {
		if (session === this) return;
		const input = { ...sessionValues(session) };
		if (this.isWorktree && input.isWorktree === undefined && this.workspace.get()?.root === input.workspace?.root
			&& this.workspace.get()?.authorityId === input.workspace?.authorityId) input.isWorktree = true;
		transaction(() => {
			this.revision++;
			this.data.set(input);
			this.reconcile(input);
		});
	}

	private reconcile(input: SessionInit): void {
		const next = new Map<ThreadId, ChatModel>();
		for (const item of input.chats) {
			const chat = 'resource' in item ? chatValues(item) : item;
			const model = this.byThread.get(chat.threadId);
			model?.update(input, chat);
			next.set(chat.threadId, model ?? new ChatModel(input, chat, this));
		}
		this.byThread = next;
		const previous = this.chats.get();
		const chats = Array.from(next.values());
		if (previous.length !== chats.length || chats.some((chat, index) => previous[index] !== chat)) this.chats.set(chats);
	}
}

export type ViewedAt = (chat: IChat, reader: import('../../../../base/common/observable.js').IReader) => number | undefined;
