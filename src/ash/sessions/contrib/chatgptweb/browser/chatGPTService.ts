import { IDocsService } from '../../docs/common/docsService.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { expandChatRichContentForCopy } from '../../../../workbench/contrib/chat/browser/widget/chatMarkdownRichContent.js';
import { ChatTimelineStorage, type ChatTimeline, type ChatTimelineTask } from './chatTimelineStorage.js';
import { equals as arrayEquals } from '../../../../base/common/arrays.js';
import { ResourceQueue } from '../../../../base/common/async.js';
import { ChatLinkedTasks } from '../../chat/browser/chatLinkedTasks.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { Thread } from '../../../../workbench/services/chat/common/chatService.js';
import { formatChatMessageTime } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { ChatReplyError, type ChatReplyRequest } from '../common/chatGPTReplyTypes.js';
import { canceled, onUnexpectedError } from '../../../../base/common/errors.js';
import { ChatGPTReplyBackend } from './chatGPTReplyBackend.js';
import { ChatGPTOutbox, type PendingChatGPTCreation } from './chatGPTOutbox.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { StringSHA1 } from '../../../../base/common/hash.js';
import { observableValue, transaction, type IObservable } from '../../../../base/common/observable.js';
import { equals } from '../../../../base/common/objects.js';
import { isMacintosh, isNative } from '../../../../base/common/platform.js';
import { isRecord } from '../../../../base/common/types.js';
import { isChatCreationKind, type ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { generateUuid, isUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity, type INotificationActions, type INotificationHandle } from '../../../../platform/notification/common/notification.js';
import { IProjectService } from '../../../../platform/projects/common/projectService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { CatalogProjectMemoryEditor } from '../../chat/browser/chatListModel.js';
import { ChatGPTAuthenticationError, IChatGPTNativeTransport, IChatGPTTransport } from '../common/chatGPTTransport.js';
import { ChatGPTClient, ChatGPTRequestError, chatGPTRequestText, hasChatGPTAsyncImages, isChatGPTRateLimit, isChatGPTProjectFileId, type ChatGPTBranchSource, type ChatGPTConversation, type ChatGPTMessage, type ChatGPTMessageVersion, type ChatGPTModel, type ChatGPTProject, type ChatGPTProjectCursor, type ChatGPTProjectDetails, type ChatGPTHistory } from './chatGPTClient.js';
import { ChatGPTDraftAttachmentStorage, type ChatGPTAttachment } from './chatGPTDraftAttachmentStorage.js';
import { createChatGPTFetch } from './chatGPTFetch.js';
import { chatGPTWritingSource, decodeChatGPTReply } from './chatGPTRichContent.js';
import { renderChatRichContentText } from '../../../../workbench/contrib/chat/browser/widget/chatMarkdownRichContent.js';
import type { ChatGPTVoiceSession } from './chatGPTVoiceSession.js';

const catalogKey = 'sessions.chatgpt.catalog.v2';
const historyFreshnessMs = 60_000;
const recentFreshnessMs = 5 * 60_000;
const sidebarFreshnessMs = 15 * 60_000;
const projectFreshnessMs = 60_000;
const projectMembershipCheckLimit = 12;
const projectMemoryFile = /^Ash project memory (\d{13})-[a-f0-9-]{36}\.md$/u;
const projectMemoryBodyLimit = 16384;
type ProjectMemorySource = NonNullable<ChatGPTProjectDetails['files']>[number] & { readonly body: string; };

function projectInstructionsKey(scope: string, id: string): string {
	return `sessions.chatgpt.projectInstructions.v1:${scope}:${id}`;
}

function projectFilesKey(scope: string, id: string): string {
	return `sessions.chatgpt.projectFiles.v1:${scope}:${id}`;
}

interface CachedProjectFiles {
	readonly files: NonNullable<ChatGPTProjectDetails['files']>;
	readonly updatedAt?: number;
	readonly title?: string;
}

function restoreProjectFiles(raw: string | undefined): CachedProjectFiles | undefined {
	if (raw === undefined) return undefined;
	let value: unknown;
	try { value = JSON.parse(raw); }
	catch { return undefined; }
	const cache = isRecord(value) ? value : undefined;
	const files = cache ? cache.files : value;
	if (!Array.isArray(files)) return undefined;
	const byId = new Map<string, NonNullable<ChatGPTProjectDetails['files']>[number]>();
	for (const file of files) {
		if (!isRecord(file) || !isChatGPTProjectFileId(file.id) || typeof file.name !== 'string'
			|| !file.name.trim() || file.name.length > 1024) return undefined;
		const { id, name, sizeBytes } = file;
		byId.set(id, { id, name, ...(typeof sizeBytes === 'number' && Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 && { sizeBytes }) });
	}
	return {
		files: [...byId.values()],
		updatedAt: isCachedTimestamp(cache?.updatedAt) ? cache.updatedAt : undefined,
		title: typeof cache?.title === 'string' ? cache.title : undefined,
	};
}

function isCachedTimestamp(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(new Date(value).getTime());
}

function sameCatalogConversation(a: ChatGPTConversation, b: ChatGPTConversation): boolean {
	return a === b || (a.id === b.id && a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt
		&& a.projectId === b.projectId && !!a.pinned === !!b.pinned && !!a.local === !!b.local
		&& !!a.archived === !!b.archived && !!a.projectOnly === !!b.projectOnly);
}

type HistoryValidation = Pick<ChatGPTHistory, 'parentId' | 'model' | 'thinkingEffort'> & { readonly validatedAt: number; };
interface ChatGPTReplyStream {
	readonly controller: AbortController;
	readonly kind: 'draft' | 'edit';
	submitted: boolean;
	replyId?: string;
}
type ProjectHistoryLoad = 'next' | 'refresh';
interface ProjectHistory {
	readonly status: 'loading' | 'ready' | 'error';
	readonly cursor?: ChatGPTProjectCursor;
	readonly checkedAt?: number;
	readonly verificationOffset?: number;
	readonly refreshing?: boolean;
	readonly interrupted?: ProjectHistoryLoad;
}

type ProjectDetailsSnapshot = Pick<ChatGPTProjectDetails, 'description' | 'files' | 'memoryMode'> & {
	/** Only a live details read can establish write access. */
	readonly canWrite?: boolean;
};

type HistoryRead = 'catalog' | 'recentPage' | 'conversation' | `project:${string}`;
type HistoryFailure = { readonly error: unknown; readonly retry: () => Promise<void>; };
type HistoryNotice = 'offline' | 'limited' | 'failed';

interface ChatGPTProjectEdit {
	readonly details: Pick<ChatGPTProjectDetails, 'name' | 'description' | 'memoryMode'>;
	save(details: ChatGPTProjectEdit['details']): Promise<void>;
}

interface ChatGPTProjectCreation {
	readonly id: string;
	readonly moveFailed?: boolean;
	readonly warning?: string;
}

function isMissingConversation(error: unknown): boolean {
	return error instanceof ChatGPTRequestError && (error.status === 404 || error.status === 410);
}

export function isFreshProjectSnapshot(checkedAt: number | undefined): boolean {
	const now = Date.now();
	return checkedAt !== undefined && now >= checkedAt && now - checkedAt < projectFreshnessMs;
}

function restoreProjectCursor(value: unknown): ChatGPTProjectCursor | undefined {
	if (!isRecord(value)) return undefined;
	if (value.kind === 'project' && typeof value.value === 'string' && value.value.length > 0) {
		return { kind: 'project', value: value.value };
	}
	if (value.kind === 'recent' && typeof value.offset === 'number' && Number.isSafeInteger(value.offset) && value.offset > 0) {
		return { kind: 'recent', offset: value.offset };
	}
	return undefined;
}

interface ChatGPTDraft {
	readonly text: string;
	readonly attachments: readonly ChatGPTAttachment[];
	readonly selection?: Pick<ChatGPTState, 'model' | 'modelPreset'>;
	readonly target?: ChatGPTDraftTarget;
}

interface ChatGPTDraftTarget {
	readonly projectId?: string;
	readonly ashProjectId?: string;
	readonly folder?: URI;
}

export function chatGPTProjectPreferenceKey(scope: string | undefined, id: string): string | undefined {
	return scope && `${scope}:${id}`;
}

/** The account scope keeps external conversation IDs distinct in the shared Ash catalog. */
export function chatGPTProjectConversationId(scope: string | undefined, id: string): string | undefined {
	if (!scope) return undefined;
	const hash = new StringSHA1();
	hash.update(JSON.stringify(['chatgpt', scope, id]));
	return hash.digest();
}

export const chatGPTAttachmentLimits = { count: 10, fileBytes: 20 * 1024 * 1024, totalBytes: 50 * 1024 * 1024 };

export function chatGPTAttachmentLimitMessage(): string {
	return localize('sessions.chatgpt.attachmentLimit', 'Attach up to 10 files, with at most 20 MB per file and 50 MB in total.');
}

export function canAttachChatGPTFiles(files: readonly Pick<File, 'name' | 'size'>[]): boolean {
	return files.length <= chatGPTAttachmentLimits.count
		&& files.every(file => file.name.trim() && file.name.length <= 1024 && file.size <= chatGPTAttachmentLimits.fileBytes)
		&& files.reduce((size, file) => size + file.size, 0) <= chatGPTAttachmentLimits.totalBytes;
}

export interface ChatGPTProjectSubmission {
	readonly draftId: string;
	readonly projectId: string;
	readonly scope: string;
	readonly text: string;
	readonly files: readonly File[];
	readonly model: string;
	readonly preset?: string;
}

export interface ChatLinkedTaskView extends ChatTimelineTask {
	readonly thread?: Thread;
	readonly readError?: string;
}

export function linkedTaskStatus(task: ChatLinkedTaskView): string {
	switch (task.thread?.turns.at(-1)?.status) {
		case 'created':
		case 'running':
		case 'cancelling': return localize('sessions.chat.linkedTaskRunning', 'Task in progress…');
		case 'waitingForApproval':
		case 'waitingForUserInput':
		case 'waitingForCapability': return localize('sessions.chat.linkedTaskWaiting', 'Task is waiting for input');
		case 'completed': return localize('sessions.chat.linkedTaskComplete', 'Task completed');
		case 'failed': return localize('sessions.chat.linkedTaskFailed', 'Task failed');
		case 'interrupted': return localize('sessions.chat.linkedTaskInterrupted', 'Task interrupted');
		default: return task.error ? localize('sessions.chat.linkedTaskFailed', 'Task failed')
			: task.readError ? localize('sessions.chat.linkedTaskUnavailable', 'This task could not be opened.')
				: localize('sessions.chat.linkedTaskPreparing', 'Preparing task…');
	}
}

export interface ChatGPTState {
	readonly catalogScope?: string;
	readonly linkedTasks: readonly ChatLinkedTaskView[];
	readonly localConversationId: string;
	readonly draft: string;
	readonly draftCreationKind?: ChatCreationKind;
	readonly draftTarget?: ChatGPTDraftTarget;
	readonly attachments: readonly ChatGPTAttachment[];
	readonly voice: 'idle' | 'connecting' | 'connected' | 'stopping';
	readonly voiceTranscript: readonly { readonly id: string; readonly text: string; readonly role: 'user' | 'assistant'; }[];
	readonly connected: boolean;
	readonly networkAvailable: boolean;
	readonly canQueue: boolean;
	readonly pendingSync: boolean;
	readonly pendingCreation?: 'queued' | 'submitted';
	readonly busy: boolean;
	/** Distinguishes content reads from sending, uploads and voice operations. */
	readonly loading?: { readonly kind: 'history'; readonly silent?: true; } | { readonly kind: 'conversation'; readonly id: string; };
	readonly sending: boolean;
	readonly sendingDraft?: boolean;
	readonly conversations: readonly ChatGPTConversation[];
	readonly projects: readonly ChatGPTProject[];
	readonly projectHistory: ReadonlyMap<string, ProjectHistory>;
	readonly hasMore: boolean;
	readonly historyListFailed?: boolean;
	readonly models: readonly ChatGPTModel[];
	readonly model: string;
	readonly modelPreset?: string;
	/** An explicit draft choice must still resolve before a new message can be queued. */
	readonly explicitDraftModel?: boolean;
	readonly conversationId?: string;
	/** ChatGPT's branch preview has no remote conversation ID until the first send. */
	readonly branch?: ChatGPTBranchSource;
	readonly title: string;
	readonly parentId: string;
	readonly olderCursor?: string;
	readonly readingOlderHistory?: boolean;
	readonly messages: readonly ChatGPTMessage[];
	readonly error: string;
	readonly uncertain: boolean;
	readonly stopped: boolean;
	readonly managing: boolean;
}

/** One window-local model shared by the sidebar View and the chat EditorPane. */
export function selectedChatConversationId(state: ChatGPTState): string | undefined {
	const localId = `local:${state.localConversationId}`;
	return state.conversationId ?? state.conversations.find(item => item.local && (item.id === localId || item.id === `pending:${state.localConversationId}`))?.id;
}

export function canShareChatGPTConversation(state: ChatGPTState): boolean {
	return !!state.catalogScope && state.connected && state.networkAvailable && !state.busy && !state.sending
		&& !state.managing && !state.uncertain && state.voice === 'idle';
}

export function canQueueChatGPTCreation(state: ChatGPTState): boolean {
	return state.canQueue && !state.branch && !selectedChatConversationId(state) && !state.uncertain && !!state.draft.trim() && !state.attachments.length
		&& (!state.explicitDraftModel || state.models.some(model => model.id === state.model));
}

export function isChatGPTNewDraft(state: ChatGPTState): boolean {
	return !selectedChatConversationId(state) && !state.pendingCreation && !state.messages.length
		&& !state.linkedTasks.length && state.loading?.kind !== 'conversation';
}

export function pendingCreationStatus(state: ChatGPTState): string {
	if (state.pendingCreation === 'queued') {
		return localize('sessions.chatgpt.creationQueued', 'Saved on this device. Ash will send it when the connection is available.');
	}
	if (state.pendingCreation === 'submitted') {
		return localize('sessions.chatgpt.creationChecking', 'Waiting for ChatGPT to confirm this conversation.');
	}
	return '';
}

export interface IChatGPTService {
	readonly native?: true;
	readonly state: IObservable<ChatGPTState>;
	readonly projectDetails: IObservable<ReadonlyMap<string, ProjectDetailsSnapshot>>;
	readonly newDraftRevision: number;
	/** Reports permanent removal or replacement of an identity within the current catalog. */
	readonly onDidRetireConversationIdentity: Event<{ readonly id: string; readonly replacementId?: string; }>;
	readonly onDidCreateFork?: Event<{ readonly id: string; readonly parentId: string; }>;
	readForkEvidence?(id: string, signal: AbortSignal): ReturnType<ChatGPTClient['readForkEvidence']>;
	readConversationMessages?(id: string, accountScope: string): Promise<readonly ChatGPTMessage[]>;
	loadPinnedConversationTimestamp(id: string, signal: AbortSignal): Promise<void>;
	createShareLink(id: string, accountScope: string, messageId?: string): Promise<string>;
	initialize(): void;
	refresh(): Promise<void>;
	setNetworkAvailable(available: boolean): void;
	setHistoryNotificationsVisible?(visible: boolean): void;
	reload(): Promise<void>;
	newChat(options?: { readonly clearDraft: boolean; }): void;
	select(id: string, accountScope?: string): Promise<void>;
	/** Restores an independent unsent draft without replacing the ordinary New draft. */
	selectDraft(id: string, signal?: AbortSignal): Promise<void>;
	loadOlderHistory?(): Promise<void>;
	loadMore(): Promise<void>;
	loadProjectConversations(projectId: string, mode?: ProjectHistoryLoad): Promise<void>;
	rename(id: string, title: string): Promise<void>;
	setPinned(id: string, pinned: boolean): Promise<void>;
	archive(id: string): Promise<boolean>;
	listArchived?(offset: number, scope: string | undefined, signal: AbortSignal): ReturnType<ChatGPTClient['conversations']>;
	updateArchived?(id: string, scope: string | undefined, action: 'restore' | 'delete'): Promise<void>;
	deleteConversation(id: string): Promise<void>;
	moveToProject(id: string, projectId: string | null): Promise<void>;
	createProject(details: ChatGPTProjectEdit['details'], conversationId?: string): Promise<ChatGPTProjectCreation>;
	fork(id: string, messageId: string): Promise<void>;
	readResponseAudio(id: string, messageId: string, signal: AbortSignal): Promise<Blob>;
	editProjectDetails(id: string, signal: AbortSignal): Promise<ChatGPTProjectEdit>;
	loadProjectDetails(id: string, scope: string, signal: AbortSignal): Promise<void>;
	addProjectFiles(id: string, scope: string, files: readonly File[], onFileAdded: (file: { readonly id: string; readonly name: string; }) => void | Promise<void>): Promise<void>;
	editProjectMemory(id: string, scope: string, signal: AbortSignal): Promise<CatalogProjectMemoryEditor>;
	removeProjectFile(id: string, scope: string, fileId: string): Promise<void>;
	readProjectFile(id: string, scope: string, fileId: string, signal: AbortSignal): Promise<Blob>;
	archiveProjectConversations(id: string): Promise<boolean>;
	archiveProjectMembers(references: ReadonlySet<string>): Promise<ReadonlySet<string>>;
	deleteProject(id: string): Promise<void>;
	setDraft(value: string): void;
	setDraftCreationKind(kind: ChatCreationKind | undefined): boolean;
	setDraftTarget(change: Partial<ChatGPTDraftTarget>): void;
	setModel(value: string, preset?: string): void;
	attachFiles(files: readonly File[]): Promise<void>;
	readDraftImage(id: string): Promise<Blob | undefined>;
	removeAttachment(id: string): void;
	retryAttachment(id: string): Promise<void>;
	startVoice(window: Window & typeof globalThis): Promise<void>;
	stopVoice(): Promise<void>;
	send(): Promise<void>;
	sendProjectMessage(submission: ChatGPTProjectSubmission, signal?: AbortSignal): Promise<string>;
	editMessage(conversationId: string, messageId: string, text: string, replacementId: string): Promise<void>;
	messageVersions(conversationId: string, messageId: string): Promise<readonly ChatGPTMessageVersion[]>;
	selectMessageVersion(conversationId: string, messageId: string, expectedHead: string, head: string): Promise<void>;
	stop(): Promise<void>;
	readResource(resource: string, conversationId: string | undefined, messageId: string, signal: AbortSignal): Promise<Blob>;
	inspectEntity(...args: Parameters<ChatGPTClient['inspectEntity']>): ReturnType<ChatGPTClient['inspectEntity']>;
	getAccessibleContent(showAgentReplyTimestamps?: boolean): string;
}
export const IChatGPTService = createServiceIdentifier<IChatGPTService>('chatGPTService');
export const IChatGPTNativeService = createServiceIdentifier<IChatGPTService>('chatGPTNativeService');

export class ChatGPTService extends Disposable implements IChatGPTService {
	private readonly storagePrefix: string;
	private readonly selectedConversationKey: string;
	private readonly newDraftIdKey: string;
	public get native(): true | undefined { return this.transport.native; }
	private newConversationId: string = crypto.randomUUID();
	private newDraftCreationKind: ChatCreationKind | undefined;
	private readonly localIdsByRemoteId = new Map<string, string>();
	private readonly model = observableValue<ChatGPTState>('chatgpt', {
		linkedTasks: [], localConversationId: this.newConversationId, draft: '', attachments: [], voice: 'idle', voiceTranscript: [], connected: false, busy: false, loading: undefined, sending: false, conversations: [], projects: [], hasMore: false,
		projectHistory: new Map(), models: [], model: '', title: 'ChatGPT', parentId: crypto.randomUUID(), messages: [], error: '', uncertain: false, stopped: false, managing: false,
		networkAvailable: true, canQueue: false, pendingSync: false,
	});
	private readonly timeline: ChatTimelineStorage;
	private remoteTimeline: ChatTimelineStorage | undefined;
	private cacheScope: string | undefined;
	private readonly taskWatchers = this._register(new DisposableStore());
	private readonly drafts = new Map<string, ChatGPTDraft>();
	private readonly draftAttachments: ChatGPTDraftAttachmentStorage;
	private readonly pendingAttachmentWrites = new Set<Promise<void>>();
	private readonly savingAttachments = new Set<string>();
	private readonly attachmentFiles = new Map<string, File>();
	private readonly uploads = new Map<string, AbortController>();
	private voiceController: AbortController | undefined;
	private voiceMedia: ChatGPTVoiceSession | undefined;
	private voiceMessageId: string | undefined;
	private pendingVoiceConversationId: string | undefined;
	// Keep an unconfirmed room with its draft across navigation until it is saved or discarded.
	private readonly pendingVoiceHistory = new Map<string, { readonly id: string; readonly messageId: string | undefined; }>();
	private voiceCreatedConversation = false;
	private voiceStopping: Promise<void> | undefined;
	private operation: AbortController | undefined;
	private olderRead: AbortController | undefined;
	private conversationRead: { readonly id: string; readonly generation: number; readonly promise: Promise<void>; } | undefined;
	// Disk snapshots can paint on startup. Only this window's successful reads
	// establish which continuation nodes are still fresh enough to reuse.
	private readonly historyValidations = new Map<string, HistoryValidation>();
	private historyConnection = new AbortController();
	private readonly historyFailures = new Map<HistoryRead, HistoryFailure>();
	private readonly historyNoticeClose = this._register(new MutableDisposable());
	private historyNotification: INotificationHandle | undefined;
	private historyNotice: HistoryNotice | undefined;
	private historyNotificationsVisible = true;
	private retryingHistory = false;
	private refreshOperation: AbortController | undefined;
	private outbox: ChatGPTOutbox | undefined;
	private syncingOutbox: Promise<void> | undefined;
	private activeOutboxCreation: { readonly outbox: ChatGPTOutbox; readonly localId: string; readonly controller: AbortController; } | undefined;
	private stream: ChatGPTReplyStream | undefined;
	private projectSubmission: { readonly previousDraft: string; } | undefined;
	private stopping: Promise<void> | undefined;
	private generation = 0;
	private management = new AbortController();
	// Auxiliary pin results do not advance the recent-history pagination offset.
	private recentOffset = 0;
	private recentFetchedAt: number | undefined;
	// Cached summaries are shown immediately. Their first online read is scoped to this renderer.
	private projectsFetchedAt: number | undefined;
	private pinsFetchedAt: number | undefined;
	private readonly recentIds = new Set<string>();

	public readonly state: IObservable<ChatGPTState> = this.model;
	public readonly projectDetails = observableValue<ReadonlyMap<string, ProjectDetailsSnapshot>>(this, new Map());
	// A fresh renderer restores the file list and confirms permissions on its first live read.
	private readonly projectDetailsCheckedAt = new Map<string, number>();
	private readonly projectRequests = this._register(new ResourceQueue());
	private readonly retiredConversationIdentity = this._register(new Emitter<{ readonly id: string; readonly replacementId?: string; }>());
	public readonly onDidRetireConversationIdentity = this.retiredConversationIdentity.event;
	private readonly createdFork = this._register(new Emitter<{ readonly id: string; readonly parentId: string; }>());
	public readonly onDidCreateFork = this.createdFork.event;
	private draftRevision = 0;
	public get newDraftRevision(): number { return this.draftRevision; }
	private readonly client: ChatGPTClient;
	private readonly replyBackend: ChatGPTReplyBackend;
	private readonly documentPublications = new Set<Promise<unknown>>();
	// Credential scope is available to Artifacts before a conversation catalogue is loaded.
	private readonly documentAccount = observableValue<string | undefined>(this, undefined);
	constructor(
		@IChatGPTTransport private readonly transport: IChatGPTTransport,
		@IStorageService private readonly storage: IStorageService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
		@INotificationService private readonly notifications: INotificationService,
		@IArtifactCatalogService private readonly artifactCatalog: IArtifactCatalogService,
		@IDocsService private readonly docs: IDocsService,
		@IInstantiationService private readonly instantiation?: IInstantiationService,
	) {
		super();
		this.storagePrefix = transport.native ? 'sessions.chatgptExperimental' : 'sessions.chatgpt';
		this.selectedConversationKey = this.storagePrefix + '.conversation';
		this.newDraftIdKey = this.storagePrefix + '.newDraftId';
		this.timeline = new ChatTimelineStorage(storage, transport.native ? 'chatgpt-native' : 'chatgpt-web');
		this.draftAttachments = this._register(new ChatGPTDraftAttachmentStorage(storage, this.storagePrefix));
		this._register(artifactCatalog.trackAccount(this.documentAccount));
		this._register(lifecycle.onWillShutdown(event => {
			if (this.documentPublications.size) event.join(async () => {
				await Promise.allSettled(this.documentPublications);
			}, 'Publish ChatGPT documents');
			if (this.pendingAttachmentWrites.size) {
				event.join(async () => {
					while (this.pendingAttachmentWrites.size) { await Promise.allSettled(this.pendingAttachmentWrites); }
					// Saving the bytes may have published new manifest entries after the window's first flush.
					await this.storage.flush();
				}, 'ChatGPT draft attachments');
			}
		}));
		this.restoreNewDraftReference();
		this.client = new ChatGPTClient(createChatGPTFetch(transport), transport.native);
		this.replyBackend = new ChatGPTReplyBackend(this.client);
		this.update({ conversations: this.localConversations(), localConversationId: this.newConversationId, draft: this.readDraft(this.newConversationId)?.text ?? '' });
		this._register(toDisposable(() => {
			this.client.clearConversationPreparation();
			this.management.abort();
			this.olderRead?.abort();
			this.historyConnection.abort();
			this.closeHistoryNotice();
			void this.endVoice(false);
			this.generation++; this.operation?.abort(); this.refreshOperation?.abort(); this.stream?.controller.abort(); this.drafts.clear();
			for (const upload of this.uploads.values()) { upload.abort(); }
			this.uploads.clear(); this.attachmentFiles.clear();
		}));
		if (transport.onDidChangeAuthentication) { this._register(transport.onDidChangeAuthentication(() => this.authenticationChanged())); }
		this.refreshDocumentAccount();
	}

	private refreshDocumentAccount(): void {
		const lifetime = this.management.signal;
		void this.transport.getCacheScope().then(scope => {
			if (!lifetime.aborted) this.documentAccount.set(scope, undefined);
		}).catch(() => { /* Chat can retry the local credential read when it connects. */ });
	}

	private authenticationChanged(): void {
		if (this.isDisposed) { return; }
		const draft = this.projectSubmission?.previousDraft ?? this.model.get().draft;
		this.projectSubmission = undefined;
		this.generation++;
		this.operation?.abort(); this.stream?.controller.abort(); this.stream = undefined;
		this.refreshOperation?.abort();
		this.management.abort();
		this.olderRead?.abort();
		this.management = new AbortController();
		this.documentAccount.set(undefined, undefined);
		this.refreshDocumentAccount();
		this.pendingVoiceConversationId = undefined;
		this.pendingVoiceHistory.clear();
		void this.endVoice(false);
		for (const upload of this.uploads.values()) { upload.abort(); }
		this.uploads.clear(); this.attachmentFiles.clear(); this.drafts.clear();
		this.localIdsByRemoteId.clear();
		this.historyValidations.clear();
		this.client.clearHistoryLimits();
		this.client.clearConversationPreparation();
		this.historyFailures.clear();
		if (this.historyNotice !== 'offline') { this.closeHistoryNotice(); }
		this.taskWatchers.clear();
		this.forgetDraft(this.newConversationId);
		this.rotateNewDraft();
		this.drafts.set(this.newConversationId, { text: draft, attachments: [] });
		this.persistDraftText(this.newConversationId, draft);
		this.recentIds.clear(); this.recentOffset = 0; this.recentFetchedAt = undefined;
		this.projectsFetchedAt = this.pinsFetchedAt = undefined;
		this.cacheScope = undefined;
		this.projectDetailsCheckedAt.clear();
		this.projectDetails.set(new Map());
		this.remoteTimeline = undefined;
		this.outbox = undefined;
		this.syncingOutbox = undefined;
		this.storage.remove(this.selectedConversationKey, StorageScope.PROFILE);
		// User-authored draft text stays local. Conversation IDs, files and history
		// belong to the retired account and cannot be reused with its successor.
		this.update({
			linkedTasks: [], localConversationId: this.newConversationId, draft, attachments: [], connected: false, busy: false, sending: false, managing: false,
			loading: undefined, conversations: this.localConversations(), projects: [], projectHistory: new Map(), models: [], model: '', modelPreset: undefined,
			historyListFailed: false,
			conversationId: undefined, messages: [], parentId: crypto.randomUUID(), title: 'ChatGPT',
			voice: 'idle', voiceTranscript: [], uncertain: false, stopped: false, hasMore: false, error: '',
		});
		this.initialize();
	}
	public initialize(): void {
		const state = this.model.get();
		if (this.isDisposed || state.connected || state.busy) { return; }
		// A rejected login must not latch initialization: re-entry reads the current
		// credentials again while pending and successful loads remain shared.
		void this.loadCatalog().then(() => this.syncOutbox());
	}

	public setNetworkAvailable(available: boolean): void {
		const state = this.model.get();
		if (state.networkAvailable === available) { return; }
		if (!available) {
			this.historyConnection.abort();
			this.refreshOperation?.abort();
			if (this.outbox && state.loading) {
				this.operation?.abort();
				this.generation++;
			}
		} else {
			if (!this.native) { this.recentFetchedAt = undefined; }
			this.historyConnection = new AbortController();
			this.closeHistoryNotice();
		}
		this.update({
			networkAvailable: available,
			...(!available && this.outbox && state.loading ? { busy: false, loading: undefined } : {}),
		});
		if (!available) { this.updateHistoryNotice(); }
	}

	public async refresh(): Promise<void> {
		const state = this.model.get();
		if (this.isDisposed || !state.networkAvailable || this.refreshOperation || this.syncingOutbox || state.busy || state.sending || state.managing || state.voice !== 'idle') { return; }
		if (!state.connected) {
			if (this.cacheScope) { await this.loadCatalog(); await this.syncOutbox(); }
			return;
		}
		const controller = this.refreshOperation = new AbortController();
		try {
			await this.loadCatalog(controller);
			if (!controller.signal.aborted) {
				for (const [projectId, page] of this.model.get().projectHistory) {
					if (page.interrupted) { await this.loadProjectConversations(projectId, page.interrupted); }
				}
			}
		}
		finally { this.refreshOperation = undefined; }
		await this.syncOutbox();
	}
	public async editProjectDetails(id: string, signal: AbortSignal): Promise<ChatGPTProjectEdit> {
		const account = this.management.signal;
		const scope = this.cacheScope;
		const read = AbortSignal.any([account, signal, AbortSignal.timeout(30_000)]);
		const details = await this.queueProjectRequest(id, async () => {
			read.throwIfAborted();
			if (scope !== this.cacheScope) throw canceled();
			const details = await this.client.projectDetails(id, read);
			read.throwIfAborted();
			if (scope !== this.cacheScope) throw canceled();
			this.publishProjectDetails(id, scope, details);
			return details;
		});
		if (!details.canWrite) throw new Error(localize('sessions.chatgpt.projectReadOnly', 'You only have view access to this ChatGPT project.'));
		const memoryMode = details.canEditMemoryMode ? details.memoryMode : undefined;
		return {
			details: { name: details.name, description: details.description, memoryMode },
			save: edited => this.queueProjectRequest(id, async () => {
				const editedMemoryMode = edited.memoryMode !== memoryMode ? edited.memoryMode : undefined;
				if (edited.name === details.name && edited.description === details.description && !editedMemoryMode) return;
				const request = AbortSignal.any([account, AbortSignal.timeout(30_000)]);
				request.throwIfAborted();
				if (scope !== this.cacheScope) throw canceled();
				const latest = await this.client.projectDetails(id, request);
				request.throwIfAborted();
				if (scope !== this.cacheScope) throw canceled();
				if (!latest.canWrite) throw new Error(localize('sessions.chatgpt.projectReadOnly', 'You only have view access to this ChatGPT project.'));
				if (editedMemoryMode && !latest.canEditMemoryMode) throw new Error(localize('sessions.chatgpt.projectMemoryReadOnly', 'This ChatGPT project no longer allows changes to its memory mode.'));
				const updated = {
					...latest,
					name: edited.name === details.name ? latest.name : edited.name,
					description: edited.description === details.description ? latest.description : edited.description,
				};
				await this.client.updateProjectDetails(id, { ...updated, memoryMode: editedMemoryMode }, request);
				const confirmed = editedMemoryMode ? await this.client.projectDetails(id, request) : updated;
				request.throwIfAborted();
				this.publishProjectDetails(id, scope, confirmed);
				if (editedMemoryMode && confirmed.memoryMode !== editedMemoryMode) throw new Error(localize('sessions.chatgpt.projectMemoryUpdateUnconfirmed', 'Could not confirm the new ChatGPT project memory mode. Reopen the project settings to check it.'));
			}),
		};
	}

	private queueProjectRequest<T>(id: string, run: () => Promise<T>): Promise<T> {
		return this.projectRequests.queueFor(URI.from({ scheme: 'chatgpt-project', path: `/${id}` }), run);
	}

	private projectRequest(id: string, scope: string, timeout: number, write = false): AbortSignal {
		const state = this.model.get();
		if (this.isDisposed || state.catalogScope !== scope || !state.projects.some(project => project.id === id)) throw canceled();
		if (write && this.projectDetails.get().get(id)?.canWrite === false) {
			throw new Error(localize('sessions.chatgpt.projectReadOnly', 'You only have view access to this ChatGPT project.'));
		}
		return AbortSignal.any([this.management.signal, AbortSignal.timeout(timeout)]);
	}

	private publishProjectDetails(id: string, scope: string | undefined, details: ChatGPTProjectDetails): void {
		const { projects } = this.model.get();
		const project = projects.find(project => project.id === id);
		if (scope !== this.cacheScope || !project) return;
		const values = this.projectDetails.get();
		const previous = values.get(id);
		const files = details.files && !equals(details.files, previous?.files) ? details.files : previous?.files;
		const next: ProjectDetailsSnapshot = { description: details.description, canWrite: details.canWrite, files, memoryMode: details.memoryMode };
		if (details.files) this.projectDetailsCheckedAt.set(id, Date.now());
		if (scope) {
			const instructionsKey = projectInstructionsKey(scope, id);
			if (this.storage.get(instructionsKey, StorageScope.PROFILE) !== details.description) {
				this.storage.store(instructionsKey, details.description, StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			if (details.files) {
				const key = projectFilesKey(scope, id);
				const cache: CachedProjectFiles = { files: details.files, updatedAt: project.updatedAt, title: details.name };
				const serialized = JSON.stringify(cache);
				if (this.storage.get(key, StorageScope.PROFILE) !== serialized) {
					this.storage.store(key, serialized, StorageScope.PROFILE, StorageTarget.MACHINE);
				}
			}
		}
		if (!equals(previous, next)) this.projectDetails.set(new Map(values).set(id, next));
		if (project.title !== details.name) {
			this.refreshOperation?.abort();
			this.updateCatalog({ projects: projects.map(project => project.id === id ? { ...project, title: details.name } : project) });
		}
	}

	public loadProjectDetails(id: string, scope: string, signal: AbortSignal): Promise<void> {
		return this.queueProjectRequest(id, async () => {
			const request = AbortSignal.any([signal, this.projectRequest(id, scope, 30_000)]);
			request.throwIfAborted();
			if (isFreshProjectSnapshot(this.projectDetailsCheckedAt.get(id))) return;
			const project = this.model.get().projects.find(project => project.id === id)!;
			const details = await this.client.projectDetails(id, request, true);
			request.throwIfAborted();
			const current = this.model.get().projects.find(project => project.id === id);
			if (!current || current.updatedAt !== project.updatedAt || current.title !== project.title) throw canceled();
			this.publishProjectDetails(id, scope, details);
			if (!details.files) throw new Error('Project details response omitted the file list');
		});
	}

	public addProjectFiles(id: string, scope: string, files: readonly File[], onFileAdded: (file: { readonly id: string; readonly name: string; }) => void | Promise<void>): Promise<void> {
		return this.queueProjectRequest(id, async () => {
			if (!canAttachChatGPTFiles(files) || files.some(file => file.size === 0)) throw new Error(chatGPTAttachmentLimitMessage());
			for (const file of files) {
				const request = this.projectRequest(id, scope, 90_000, true);
				const fileId = await this.client.addProjectFile(id, file, request);
				const details = await this.client.projectDetails(id, request, true);
				request.throwIfAborted();
				const added = details.files?.find(file => file.id === fileId);
				try {
					if (!added) throw new Error(localize('sessions.chatgpt.projectFileNotAdded', 'ChatGPT did not confirm that the file was added to the project.'));
					await onFileAdded(added);
				} finally {
					request.throwIfAborted();
					this.publishProjectDetails(id, scope, details);
				}
			}
		});
	}

	private async readProjectMemorySources(id: string, details: ChatGPTProjectDetails, signal: AbortSignal): Promise<ProjectMemorySource[]> {
		if (!details.files) throw new Error(localize('sessions.chatgpt.projectMemoryReadFailed', 'Could not read the project memory sources.'));
		const header = `<!-- ash-project-memory:${id} -->\n`;
		const sizeLimit = projectMemoryBodyLimit + header.length;
		const candidates = details.files.filter(file => projectMemoryFile.test(file.name) && (file.sizeBytes ?? 0) <= sizeLimit);
		const sources = await Promise.all(candidates.map(async file => {
			const blob = await this.client.readProjectFile(id, file.id, signal);
			if (blob.size > sizeLimit) return undefined;
			const text = await blob.text();
			// The marker distinguishes managed sources from similarly named user uploads.
			return text.startsWith(header) ? { ...file, body: text.slice(header.length) } : undefined;
		}));
		signal.throwIfAborted();
		return sources.filter(file => file !== undefined).sort((a, b) => b.name.localeCompare(a.name) || b.id.localeCompare(a.id));
	}

	public async editProjectMemory(id: string, scope: string, signal: AbortSignal): Promise<CatalogProjectMemoryEditor> {
		return this.queueProjectRequest(id, async () => {
			const request = AbortSignal.any([signal, this.projectRequest(id, scope, 30_000)]);
			const details = await this.client.projectDetails(id, request, true);
			const sources = await this.readProjectMemorySources(id, details, request);
			this.publishProjectDetails(id, scope, details);
			return this.createProjectMemoryEditor(id, scope, details, sources);
		});
	}

	private createProjectMemoryEditor(id: string, scope: string, details: ChatGPTProjectDetails, sources: readonly ProjectMemorySource[]): CatalogProjectMemoryEditor {
		const expectedIds = new Set(sources.map(source => source.id));
		return {
			versions: sources.map(source => source.body),
			storageDescription: details.canWrite
				? localize('sessions.chatgpt.projectMemoryStorage', 'Saved as a Markdown file in this project’s sources.')
				: localize('sessions.chatgpt.projectReadOnly', 'You only have view access to this ChatGPT project.'),
			save: details.canWrite ? body => this.queueProjectRequest(id, async () => {
				if (new TextEncoder().encode(body).length > projectMemoryBodyLimit) {
					throw new Error(localize('sessions.chatgpt.projectMemoryTooLong', 'Keep the project memory to 16 KiB or less.'));
				}
				const request = this.projectRequest(id, scope, 90_000, true);
				const locks = globalThis.navigator?.locks;
				if (!locks) throw new Error(localize('sessions.chatgpt.projectMemorySaveUnavailable', 'Project memory cannot be saved in this window.'));
				// Agents windows share this lock even though each has its own service and project queue.
				return locks.request(`ash:chatgpt:project-memory:${id}`, { signal: request },
					() => this.saveProjectMemory(id, scope, expectedIds, body, request));
			}) : undefined,
		};
	}

	private async saveProjectMemory(id: string, scope: string, expectedIds: Set<string>, body: string, request: AbortSignal): Promise<CatalogProjectMemoryEditor | undefined> {
		request.throwIfAborted();
		let latest = await this.client.projectDetails(id, request, true);
		if (!latest.canWrite) throw new Error(localize('sessions.chatgpt.projectReadOnly', 'You only have view access to this ChatGPT project.'));
		const sources = await this.readProjectMemorySources(id, latest, request);
		const previous = sources[0];
		if (sources.length !== expectedIds.size || sources.some(source => !expectedIds.has(source.id))) {
			this.publishProjectDetails(id, scope, latest);
			// A retry with the same content is already complete if there is a single saved version.
			return sources.length === 1 && previous?.body === body ? undefined : this.createProjectMemoryEditor(id, scope, latest, sources);
		}
		let keep = previous?.id;
		if (previous?.body !== body) {
			const timestamp = Math.max(Date.now(), Number(projectMemoryFile.exec(previous?.name ?? '')?.[1] ?? 0) + 1);
			const name = `Ash project memory ${String(timestamp).padStart(13, '0')}-${generateUuid()}.md`;
			const file = new File([`<!-- ash-project-memory:${id} -->\n`, body], name, { type: 'text/markdown' });
			keep = await this.client.addProjectFile(id, file, request);
			latest = await this.client.projectDetails(id, request, true);
			if (!latest.files?.some(source => source.id === keep && source.name === name)) {
				throw new Error(localize('sessions.chatgpt.projectFileNotAdded', 'ChatGPT did not confirm that the file was added to the project.'));
			}
			expectedIds.add(keep);
		}
		const retired = sources.filter(source => source.id !== keep);
		// Retain the reviewed versions until ChatGPT confirms the replacement is attached.
		for (const source of retired) {
			try {
				await this.client.removeProjectFile(id, source.id, request);
			} catch (error) {
				latest = await this.client.projectDetails(id, request, true);
				if (!latest.files || latest.files.some(file => file.id === source.id)) {
					this.publishProjectDetails(id, scope, latest);
					throw error;
				}
			}
			expectedIds.delete(source.id);
		}
		if (retired.length) latest = await this.client.projectDetails(id, request, true);
		request.throwIfAborted();
		this.publishProjectDetails(id, scope, latest);
		if (!latest.files?.some(file => file.id === keep) || latest.files.some(file => retired.some(source => source.id === file.id))) {
			throw new Error(localize('sessions.chatgpt.projectMemorySaveUnconfirmed', 'Could not confirm that ChatGPT saved the project memory.'));
		}
		// A client outside this lock can still attach a source. Leave it available for review.
		if (latest.files.some(file => file.id !== keep && projectMemoryFile.test(file.name))) {
			const confirmed = await this.readProjectMemorySources(id, latest, request);
			if (confirmed.length > 1) return this.createProjectMemoryEditor(id, scope, latest, confirmed);
		}
		return undefined;
	}

	public removeProjectFile(id: string, scope: string, fileId: string): Promise<void> {
		return this.queueProjectRequest(id, async () => {
			const request = this.projectRequest(id, scope, 30_000, true);
			await this.client.removeProjectFile(id, fileId, request);
			const details = await this.client.projectDetails(id, request, true);
			request.throwIfAborted();
			this.publishProjectDetails(id, scope, details);
			if (!details.files || details.files.some(file => file.id === fileId)) throw new Error(localize('sessions.chatgpt.projectFileNotRemoved', 'ChatGPT did not confirm that the file was removed from the project.'));
		});
	}

	public readProjectFile(id: string, scope: string, fileId: string, signal: AbortSignal): Promise<Blob> {
		return this.client.readProjectFile(id, fileId, AbortSignal.any([signal, this.projectRequest(id, scope, 60_000)]));
	}

	public async archiveProjectConversations(id: string): Promise<boolean> {
		const state = this.model.get();
		if (this.isDisposed || state.busy || state.sending || state.managing || state.voice !== 'idle'
			|| !state.connected || !state.networkAvailable || !state.projects.some(project => project.id === id)) return false;
		const account = this.management.signal;
		const projectHistory = new Map(state.projectHistory);
		// Retire in-flight pages so an old response cannot repopulate archived rows.
		projectHistory.delete(id);
		this.refreshOperation?.abort();
		this.update({ managing: true, projectHistory });
		const archived = new Set<string>();
		try {
			const ids = await this.client.listProjectConversationIds(id, AbortSignal.any([account, AbortSignal.timeout(30_000)]));
			for (const conversationId of ids) {
				account.throwIfAborted();
				await this.removeRemoteConversation(conversationId, false, AbortSignal.any([account, AbortSignal.timeout(30_000)]));
				archived.add(conversationId);
			}
			account.throwIfAborted();
			return true;
		} finally {
			if (!account.aborted) {
				this.update({ managing: false });
				const selected = this.model.get().conversationId;
				if (selected && archived.has(selected)) this.newChat();
			}
		}
	}

	public async archiveProjectMembers(references: ReadonlySet<string>): Promise<ReadonlySet<string>> {
		const state = this.model.get();
		const confirmed = new Set<string>();
		if (this.isDisposed || !state.networkAvailable
			|| state.busy || state.sending || state.managing || state.voice !== 'idle') return confirmed;

		const account = this.management.signal;
		const signal = AbortSignal.any([account, AbortSignal.timeout(30_000)]);
		const archived = new Set<string>();
		this.refreshOperation?.abort();
		this.update({ managing: true });
		try {
			// Projects can be opened before the ChatGPT editor or its history has loaded.
			const scope = state.catalogScope ?? await this.transport.getCacheScope();
			signal.throwIfAborted();
			if (!scope) return confirmed;
			if (!state.catalogScope) this.restoreCatalog(scope);

			const unresolved = new Set(references);
			const active = new Map<string, string>();
			const findMembers = (items: readonly ChatGPTConversation[]) => {
				for (const { id, archived } of items) {
					const reference = chatGPTProjectConversationId(scope, id);
					if (!reference || !unresolved.delete(reference)) continue;
					if (archived) confirmed.add(reference);
					else active.set(reference, id);
				}
			};
			findMembers(this.model.get().conversations.filter(item => !item.local && !item.id.startsWith('pending:')));
			// Project references outlive the loaded history and must also resolve after a partial archive.
			for (const visibility of ['active', 'archived'] as const) {
				let offset = 0;
				while (unresolved.size) {
					const page = await this.client.conversations(offset, signal, visibility);
					signal.throwIfAborted();
					findMembers(page.items);
					if (!page.hasMore) break;
					offset = page.nextOffset;
				}
			}
			// Resolve members before writing so removals cannot shift the history pages being searched.
			for (const [reference, id] of active) {
				signal.throwIfAborted();
				await this.removeRemoteConversation(id, false, signal);
				archived.add(id);
				confirmed.add(reference);
			}
			return confirmed;
		} finally {
			if (!account.aborted) {
				this.update({ managing: false });
				const selected = this.model.get().conversationId;
				if (selected && archived.has(selected)) this.newChat();
			}
		}
	}

	public async deleteProject(id: string): Promise<void> {
		const state = this.model.get();
		if (state.managing || !state.connected || !state.networkAvailable || !state.projects.some(project => project.id === id)) return;
		const account = this.management.signal;
		const signal = AbortSignal.any([account, AbortSignal.timeout(30_000)]);
		this.update({ managing: true });
		try {
			await this.client.deleteProject(id, signal);
			signal.throwIfAborted();
			this.refreshOperation?.abort();
			const current = this.model.get();
			const removed = current.conversations.filter(item => item.projectId === id && !item.local);
			const removedIds = new Set(removed.map(item => item.id));
			for (const item of removed) {
				if (this.recentIds.delete(item.id)) this.recentOffset = Math.max(0, this.recentOffset - 1);
				this.forgetRemoteConversation(item.id);
			}
			this.updateCatalog({
				projects: current.projects.filter(project => project.id !== id),
				conversations: current.conversations.filter(item => !removedIds.has(item.id)),
			});
			if (current.conversationId && removedIds.has(current.conversationId)) this.newChat();
		} finally {
			if (!account.aborted) this.update({ managing: false });
		}
	}

	public async loadProjectConversations(projectId: string, mode: ProjectHistoryLoad = 'refresh'): Promise<void> {
		const state = this.model.get();
		const previous = state.projectHistory.get(projectId);
		const next = mode === 'next';
		if (this.isDisposed || state.managing || !state.connected || !state.networkAvailable || !state.projects.some(project => project.id === projectId)
			|| previous?.status === 'loading' || (next ? !previous?.cursor : isFreshProjectSnapshot(previous?.checkedAt))) { return; }

		const management = this.management;
		const connection = this.historyConnection;
		const signal = AbortSignal.any([management.signal, connection.signal, AbortSignal.timeout(30_000)]);
		const updatePage = (page: ProjectHistory, conversations?: readonly ChatGPTConversation[]): void => {
			const projectHistory = new Map(this.model.get().projectHistory);
			projectHistory.set(projectId, page);
			if (conversations) this.updateCatalog({ projectHistory, conversations });
			else this.update({ projectHistory });
		};
		const loading: ProjectHistory = { ...previous, status: 'loading', interrupted: undefined, refreshing: !next && previous?.checkedAt !== undefined };
		updatePage(loading);
		const isCurrent = () => !management.signal.aborted && this.model.get().projectHistory.get(projectId) === loading;
		try {
			const page = await this.client.projectConversations(projectId, next ? previous?.cursor : undefined, signal);
			signal.throwIfAborted();
			if (!isCurrent()) return;
			const items = new Map(this.model.get().conversations.map(item => [item.id, item]));
			const previousItems = new Map(state.conversations.map(item => [item.id, item]));
			const pageIds = new Set(page.items.map(item => item.id));
			for (const item of page.items) {
				const existing = items.get(item.id);
				if (existing) {
					if (existing === previousItems.get(item.id)) {
						items.set(item.id, {
							...existing, projectId, title: item.title,
							createdAt: existing.createdAt ?? item.createdAt,
							updatedAt: item.updatedAt ?? existing.updatedAt,
						});
					}
				} else if (!previousItems.has(item.id) && !this.outbox?.isDeleted(item.id)) {
					// A project page augments the catalog without advancing recent history.
					items.set(item.id, { ...item, projectOnly: true });
				}
			}
			// A missing row may have moved to an older page. Verify membership before removing it.
			const omitted = next ? [] : [...items.values()].filter(item => item.projectId === projectId && !pageIds.has(item.id));
			const offset = (previous?.verificationOffset ?? 0) % Math.max(omitted.length, 1);
			const candidates = [...omitted.slice(offset), ...omitted.slice(0, offset)].slice(0, projectMembershipCheckLimit);
			let conversations = [...items.values()];
			if (!next) {
				const head = [...pageIds].flatMap(id => {
					const item = items.get(id);
					return item?.projectId === projectId ? [item] : [];
				});
				// Preserve the catalog positions of other projects and unassigned conversations.
				const rows = [...head, ...omitted].values();
				conversations = conversations.map(item => item.projectId === projectId ? rows.next().value! : item);
			}
			updatePage({
				status: 'ready', cursor: page.cursor, checkedAt: next ? previous?.checkedAt : Date.now(),
				verificationOffset: next ? previous?.verificationOffset : offset + candidates.length,
			}, conversations);
			this.setHistoryFailure(`project:${projectId}`, undefined);
			if (candidates.length) await this.verifyProjectMembership(projectId, candidates, signal);
		} catch (error) {
			if (!isCurrent()) { return; }
			updatePage({ ...previous, status: 'error', interrupted: connection.signal.aborted ? mode : undefined });
			if (!connection.signal.aborted) {
				this.setHistoryFailure(`project:${projectId}`, { error, retry: () => this.loadProjectConversations(projectId, mode) });
			}
		}
	}

	private async verifyProjectMembership(projectId: string, candidates: readonly ChatGPTConversation[], signal: AbortSignal): Promise<void> {
		for (let offset = 0; offset < candidates.length && !signal.aborted; offset += 4) {
			const batch = candidates.slice(offset, offset + 4);
			const results = await Promise.allSettled(batch.map(item => this.client.history(item.id, signal)));
			if (signal.aborted || this.isDisposed) return;
			const current = this.model.get();
			const items = new Map(current.conversations.map(item => [item.id, item]));
			let changed = false;
			for (const [index, item] of batch.entries()) {
				if (items.get(item.id) !== item) continue;
				const result = results[index]!;
				const deleted = result.status === 'rejected' && isMissingConversation(result.reason);
				if (deleted || result.status === 'fulfilled' && result.value.archived) {
					items.delete(item.id);
					if (this.recentIds.delete(item.id)) this.recentOffset = Math.max(0, this.recentOffset - 1);
					if (deleted) this.forgetRemoteConversation(item.id);
					changed = true;
				} else if (result.status === 'fulfilled' && result.value.projectId !== undefined && result.value.projectId !== projectId) {
					items.set(item.id, { ...item, projectId: result.value.projectId ?? undefined });
					changed = true;
				}
			}
			if (changed) this.updateCatalog({ conversations: [...items.values()] });
			if (results.some(result => result.status === 'rejected' && isChatGPTRateLimit(result.reason))) return;
		}
	}

	public async rename(id: string, title: string): Promise<void> {
		const normalized = title.trim();
		if (!normalized || normalized.length > 256) { return; }
		if (id.startsWith('local:')) { this.updateLocalConversation(id, { title: normalized }); return; }
		await this.manage(id, async signal => {
			await this.client.rename(id, normalized, signal);
			signal.throwIfAborted();
			this.updateCatalog({
				conversations: this.model.get().conversations.map(item => item.id === id ? { ...item, title: normalized } : item),
				...(this.model.get().conversationId === id ? { title: normalized } : {})
			});
		});
	}

	public async setPinned(id: string, pinned: boolean): Promise<void> {
		if (id.startsWith('local:')) { this.updateLocalConversation(id, { pinned }); return; }
		await this.manage(id, async signal => {
			await this.client.updateConversation(id, { is_starred: pinned }, signal);
			signal.throwIfAborted();
			this.updateCatalog({ conversations: this.model.get().conversations.map(item => item.id === id ? { ...item, pinned } : item) });
		});
	}

	public async listArchived(offset: number, scope: string | undefined, signal: AbortSignal): ReturnType<ChatGPTClient['conversations']> {
		signal.throwIfAborted();
		const local = offset === 0 ? this.timeline.listLocal(true).map(({ id, timeline }) => ({
			id, title: timeline.title ?? timeline.tasks[0]?.prompt ?? 'ChatGPT', local: true, archived: true,
		})) : [];
		if (!scope) return { items: local, nextOffset: offset, hasMore: false };
		const request = AbortSignal.any([signal, this.management.signal, this.historyConnection.signal, AbortSignal.timeout(30_000)]);
		await this.assertConversationAccount(scope, request);
		const page = await this.client.conversations(offset, request, 'archived');
		await this.assertConversationAccount(scope, request);
		return { ...page, items: [...local, ...page.items.filter(item => item.archived)] };
	}

	public async updateArchived(id: string, scope: string | undefined, action: 'restore' | 'delete'): Promise<void> {
		if (id.startsWith('local:')) {
			if (!this.timeline.read(id)?.archived) throw canceled();
			if (action === 'delete') {
				if (!await this.removeConversation(id, true)) throw canceled();
			} else {
				this.updateLocalConversation(id, { archived: false });
			}
			return;
		}
		if (!scope) throw canceled();
		const done = await this.manage(undefined, async signal => {
			await this.assertConversationAccount(scope, signal);
			if (action === 'delete') {
				await this.removeRemoteConversation(id, true, signal);
			} else {
				await this.client.updateConversation(id, { is_archived: false }, signal);
				await this.assertConversationAccount(scope, signal);
			}
			return true;
		}, { throwOnError: true });
		if (!done) throw canceled();
		if (action === 'restore') await this.loadCatalog(undefined, true);
	}

	public archive(id: string): Promise<boolean> { return this.removeConversation(id, false); }
	public async deleteConversation(id: string): Promise<void> {
		const outbox = this.outbox;
		const state = this.model.get();
		if (!outbox || id.startsWith('local:')) { await this.removeConversation(id, true); return; }
		if (this.isDisposed || state.busy || state.sending || state.managing || state.voice !== 'idle' || !state.conversations.some(item => item.id === id)) { return; }
		this.refreshOperation?.abort();
		if (id.startsWith('pending:')) {
			const creation = outbox.creation(id.slice('pending:'.length));
			if (!creation) { return; }
			if (creation.remoteId) {
				outbox.deleteConversation(creation.remoteId, creation.localId);
				this.forgetRemoteConversation(creation.remoteId);
			} else if (creation.submittedAgainst) {
				outbox.saveCreation({ ...creation, cancelled: true });
			} else { outbox.removeCreation(creation.localId); }
			const active = this.activeOutboxCreation;
			if (active?.outbox === outbox && active.localId === creation.localId) {
				active.controller.abort();
			}
		} else {
			outbox.deleteConversation(id);
			if (this.recentIds.delete(id)) { this.recentOffset = Math.max(0, this.recentOffset - 1); }
			this.forgetRemoteConversation(id);
		}
		this.updateCatalog({ conversations: state.conversations });
		if (selectedChatConversationId(state) === id) { this.newChat(); }
		try {
			await this.storage.flush();
			await this.syncOutbox();
		} catch (error) {
			if (this.outbox === outbox) { this.update({ error: this.errorText(error) }); }
		}
	}

	private async removeConversation(id: string, deleted: boolean): Promise<boolean> {
		if (id.startsWith('local:')) {
			const state = this.model.get();
			if (state.sending || state.managing || !deleted && !state.conversations.some(item => item.id === id)) return false;
			const wasSelected = selectedChatConversationId(state) === id;
			if (deleted) {
				const localId = this.timeline.read(id)?.localId;
				if (localId) { this.forgetDraft(localId); }
				this.timeline.remove(id);
				this.retiredConversationIdentity.fire({ id });
			} else this.updateLocalConversation(id, { archived: true });
			this.update({ conversations: this.model.get().conversations.filter(item => item.id !== id) });
			if (wasSelected) this.newChat();
			return true;
		}
		const completed = await this.manage(id, async signal => {
			await this.removeRemoteConversation(id, deleted, signal);
			return true;
		});
		if (completed && this.model.get().conversationId === id) { this.newChat(); }
		return completed === true;
	}

	private async removeRemoteConversation(id: string, deleted: boolean, signal: AbortSignal): Promise<void> {
		try {
			if (deleted) await this.client.deleteConversation(id, signal);
			else await this.client.updateConversation(id, { is_archived: true }, signal);
		} catch (error) {
			if (!deleted || !isMissingConversation(error)) throw error;
		}
		signal.throwIfAborted();
		if (this.recentIds.delete(id)) this.recentOffset = Math.max(0, this.recentOffset - 1);
		const state = this.model.get();
		const projectId = state.conversations.find(item => item.id === id)?.projectId;
		const projectHistory = new Map(state.projectHistory);
		if (projectId) projectHistory.delete(projectId);
		this.updateCatalog({ projectHistory, conversations: state.conversations.filter(item => item.id !== id) });
		if (deleted) this.forgetRemoteConversation(id);
	}

	private forgetRemoteConversation(id: string): void {
		const localId = this.localIdsByRemoteId.get(id) ?? this.timelineFor(id).read(id)?.localId;
		if (localId) { this.forgetDraft(localId); }
		this.localIdsByRemoteId.delete(id);
		this.historyValidations.delete(id);
		this.retiredConversationIdentity.fire({ id });
		this.remoteTimeline?.remove(id);
		this.timeline.remove(id);
	}

	public async moveToProject(id: string, projectId: string | null): Promise<void> {
		const moved = await this.manage(id, async signal => {
			await this.assignConversationToProject(id, projectId, signal);
			return true;
		});
		if (!moved) throw new Error(this.model.get().error || localize('sessions.chatgpt.projectMoveFailed', 'Could not move this conversation. Try again.'));
	}

	public async createProject(details: ChatGPTProjectEdit['details'], conversationId?: string): Promise<ChatGPTProjectCreation> {
		const account = this.management.signal;
		const created = this.model.get().networkAvailable && await this.manage(conversationId, async signal => {
			const { memoryMode, ...project } = await this.client.createProject(details.name, details.description, signal, details.memoryMode);
			signal.throwIfAborted();
			const state = this.model.get();
			const projectHistory = new Map(state.projectHistory);
			if (!state.projects.some(item => item.id === project.id)) {
				// Creation starts with no files or chats. Details still need a live read for write access.
				this.projectDetails.set(new Map(this.projectDetails.get()).set(project.id, { description: details.description, files: [], memoryMode }));
				projectHistory.set(project.id, { status: 'ready', checkedAt: Date.now() });
			}
			this.updateCatalog({
				projects: [project, ...state.projects.filter(item => item.id !== project.id)],
				projectHistory,
			});
			if (details.memoryMode && details.memoryMode !== memoryMode) {
				return {
					id: project.id, warning: conversationId
						? localize('sessions.chatgpt.projectMemoryCreateMoveUnconfirmed', 'Created {0}, but its memory mode could not be confirmed. The conversation was not moved.', details.name)
						: localize('sessions.chatgpt.projectMemoryCreateUnconfirmed', 'Created {0}, but its memory mode could not be confirmed. Check the project settings.', details.name)
				};
			}
			if (conversationId) {
				try {
					await this.assignConversationToProject(conversationId, project.id, signal);
				} catch {
					account.throwIfAborted();
					return { id: project.id, moveFailed: true };
				}
			}
			return { id: project.id };
		});
		if (account.aborted) throw canceled();
		if (!created) throw new Error(localize('sessions.chatgpt.projectCreateFailed', 'Could not create the ChatGPT project. Try again.'));
		return created;
	}

	private async assignConversationToProject(id: string, projectId: string | null, signal: AbortSignal): Promise<void> {
		await this.client.updateConversation(id, { gizmo_id: projectId }, signal);
		signal.throwIfAborted();
		const state = this.model.get();
		const projectHistory = new Map(state.projectHistory);
		const previous = state.conversations.find(item => item.id === id)?.projectId;
		if (previous) projectHistory.delete(previous);
		if (projectId) projectHistory.delete(projectId);
		this.updateCatalog({
			projectHistory,
			conversations: state.conversations.map(item => item.id !== id ? item : {
				...item,
				projectId: projectId ?? undefined,
				projectOnly: projectId ? item.projectOnly : undefined,
			}),
		});
	}

	public readForkEvidence(id: string, signal: AbortSignal): ReturnType<ChatGPTClient['readForkEvidence']> {
		return this.client.readForkEvidence(id, AbortSignal.any([signal, this.management.signal, this.historyConnection.signal]));
	}

	public async createShareLink(id: string, accountScope: string, messageId?: string): Promise<string> {
		const account = this.management.signal;
		const state = this.model.get();
		if (state.catalogScope !== accountScope || account.aborted) throw canceled();
		if (canShareChatGPTConversation(state) && state.conversations.some(entry => entry.id === id && !entry.local)) {
			const url = await this.manage(id, async signal => {
				await this.assertConversationAccount(accountScope, signal);
				const result = await this.client.createShareLink(id, signal, messageId);
				await this.assertConversationAccount(accountScope, signal);
				return result;
			}, { throwOnError: true });
			if (account.aborted) throw canceled();
			if (url) return url;
		}
		throw new Error(localize('sessions.chatgpt.shareFailed', 'Could not create the ChatGPT share link. Try again.'));
	}

	private async assertConversationAccount(expected: string, signal: AbortSignal): Promise<void> {
		const scope = await this.transport.getCacheScope();
		signal.throwIfAborted();
		if (scope !== expected || this.model.get().catalogScope !== expected) throw canceled();
	}

	/** Read a saved conversation without changing selection or draft state. */
	public async readConversationMessages(id: string, accountScope: string): Promise<readonly ChatGPTMessage[]> {
		const signal = AbortSignal.any([this.management.signal, this.historyConnection.signal, AbortSignal.timeout(30_000)]);
		await this.assertConversationAccount(accountScope, signal);
		const history = await this.client.history(id, signal);
		const pages = [history.messages];
		const seen = new Set<string>();
		let cursor = history.olderCursor;
		while (cursor) {
			if (seen.has(cursor)) throw new Error(localize('sessions.chatgpt.copyHistoryUnavailable', 'Could not read the complete conversation.'));
			seen.add(cursor);
			const page = await this.client.olderHistory(id, cursor, signal);
			pages.push(page.messages);
			cursor = page.olderCursor;
		}
		await this.assertConversationAccount(accountScope, signal);
		return [...new Map(pages.reverse().flatMap(page => page.map(message => [message.id, message] as const))).values()];
	}

	public async loadPinnedConversationTimestamp(id: string, signal: AbortSignal): Promise<void> {
		const request = AbortSignal.any([signal, this.management.signal, this.historyConnection.signal, AbortSignal.timeout(15_000)]);
		request.throwIfAborted();
		const history = await this.client.history(id, request);
		request.throwIfAborted();
		const { createdAt, updatedAt } = history;
		if (history.archived || (createdAt === undefined && updatedAt === undefined)) return;

		const { conversations } = this.model.get();
		const row = conversations.find(item => item.id === id);
		if (!row?.pinned || row.updatedAt !== undefined || row.createdAt !== undefined) return;
		this.updateCatalog({ conversations: conversations.map(item => item === row ? { ...row, createdAt, updatedAt } : item) });
	}

	public async fork(id: string, messageId: string): Promise<void> {
		const state = this.model.get();
		if (state.conversationId !== id || state.uncertain || !state.networkAvailable
			|| !state.messages.some(message => message.id === messageId && message.role === 'assistant' && !message.activity)) {
			return;
		}
		await this.manage(id, async signal => {
			const history = await this.client.fork(id, messageId, signal);
			signal.throwIfAborted();
			const projectId = history.projectId ?? state.conversations.find(conversation => conversation.id === id)?.projectId;
			this.cancelReads();
			this.taskWatchers.clear();
			this.update({
				conversationId: undefined, branch: { conversationId: id, messageId, projectId },
				localConversationId: crypto.randomUUID(), title: history.title, parentId: history.parentId,
				messages: history.messages, linkedTasks: [], draft: '', attachments: [],
				uncertain: false, stopped: false, ...this.historyModel(history),
			});
			this.rememberConversation(undefined);
			this.setHistoryFailure('conversation', undefined);
		});
	}

	public readResponseAudio(id: string, messageId: string, signal: AbortSignal): Promise<Blob> {
		return this.client.readResponseAudio(id, messageId, AbortSignal.any([signal, this.management.signal, AbortSignal.timeout(30_000)]));
	}

	/** Serialize writes independently of history reads; navigation must not abort a possibly accepted mutation. */
	private async manage<T>(id: string | undefined, operation: (signal: AbortSignal) => Promise<T>, options?: { readonly throwOnError: boolean; }): Promise<T | undefined> {
		const state = this.model.get();
		if (this.isDisposed || !state.connected || state.busy || state.sending || state.managing || state.voice !== 'idle'
			|| (id !== undefined && !state.conversations.some(item => item.id === id))) { return undefined; }
		this.refreshOperation?.abort();
		this.update({ managing: true, error: '' });
		const management = this.management;
		try { return await operation(AbortSignal.any([management.signal, AbortSignal.timeout(30_000)])); }
		catch (error) {
			if (management === this.management) {
				if (options?.throwOnError) throw error;
				this.update({ error: this.errorText(error) });
			}
			return undefined;
		}
		finally { if (management === this.management) { this.update({ managing: false }); } }
	}

	public async reload(): Promise<void> {
		const state = this.model.get();
		if (this.isDisposed || state.busy || state.sending || state.managing) { return; }
		if (this.voiceController) { await this.endVoice(true); return; }
		const pending = this.pendingVoiceHistory.get(state.localConversationId);
		if (pending) {
			if (state.networkAvailable) { await this.saveVoiceHistory(pending.id, pending.messageId, state.localConversationId, true); }
			return;
		}
		const id = selectedChatConversationId(state);
		if (id?.startsWith('local:')) { this.watchLinkedTasks(); }
		await this.loadCatalog(undefined, true);
		await this.syncOutbox();
	}
	public setDraft(draft: string): void {
		const key = this.draftKey();
		const stored = this.drafts.get(key);
		if (stored) { this.drafts.set(key, { ...stored, text: draft }); }
		this.persistDraftText(key, draft);
		this.update({ draft });
	}
	public setDraftTarget(change: Partial<ChatGPTDraftTarget>): void {
		const state = this.model.get();
		if (!isChatGPTNewDraft(state) || state.busy || state.sending || state.managing || state.uncertain || state.voice !== 'idle') return;
		if (change.projectId && !state.projects.some(project => project.id === change.projectId)) return;
		if (change.folder && (change.folder.scheme !== 'file' || change.folder.authority)) return;
		const key = this.draftKey();
		this.drafts.set(key, {
			...this.drafts.get(key), text: state.draft, attachments: state.attachments,
			target: {
				...state.draftTarget, ...change,
				...(change.projectId && { ashProjectId: undefined }),
				...(change.ashProjectId && { projectId: undefined }),
			},
		});
		this.update({});
	}
	public setModel(model: string, preset?: string): void {
		const state = this.model.get();
		const selected = state.models.find(entry => entry.id === model);
		if (!selected || state.busy || state.sending || state.voice !== 'idle') { return; }
		if (preset !== undefined && !selected.presets.some(option => option.id === preset)) { return; }
		this.selectModel({ model, modelPreset: this.resolveModelPreset(selected, preset ?? state.modelPreset) }, state);
	}

	private selectModel(selection: NonNullable<ChatGPTDraft['selection']>, state: ChatGPTState): void {
		if (state.localConversationId === this.newConversationId) {
			this.drafts.set(this.newConversationId, { ...this.drafts.get(this.newConversationId), text: state.draft, attachments: state.attachments, selection });
		}
		this.update(selection);
	}

	private resolveModelPreset(model: ChatGPTModel | undefined, preferred: string | undefined): string | undefined {
		return model?.presets.find(preset => preset.id === preferred)?.id ?? model?.defaultPreset;
	}

	public async startVoice(window: Window & typeof globalThis): Promise<void> {
		const state = this.model.get();
		if (this.isDisposed || !state.connected || !state.networkAvailable || state.branch || state.pendingCreation || state.busy || state.sending || state.uncertain || state.voice !== 'idle' || state.draft.trim() || state.attachments.length) { return; }
		if (!window.navigator.userActivation?.isActive) { return; }
		this.refreshOperation?.abort();
		if (state.conversationId) this.historyValidations.delete(state.conversationId);
		const controller = new AbortController();
		this.voiceController = controller;
		this.voiceMessageId = undefined;
		this.voiceCreatedConversation = !state.conversationId;
		this.update({ voice: 'connecting', voiceTranscript: [], error: '' });
		try {
			const { ChatGPTVoiceSession } = await import('./chatGPTVoiceSession.js');
			if (controller.signal.aborted || this.voiceController !== controller) { return; }
			const media = this.voiceMedia = new ChatGPTVoiceSession(window, update => {
				if (this.voiceController !== controller || controller.signal.aborted) { return; }
				if (update.parentId) { this.voiceMessageId = update.parentId; }
				const current = this.model.get();
				let transcript = current.voiceTranscript;
				const message = update.message;
				if (message?.text.trim() && !message.activity) {
					this.voiceMessageId = message.id;
					const item = { id: message.id, text: message.text.slice(0, 65536), role: message.role };
					transcript = (transcript.some(previous => previous.id === item.id) ? transcript.map(previous => previous.id === item.id ? item : previous) : [...transcript, item]).slice(-64);
				}
				// A new voice room can report its ID before the user submits an utterance.
				const voiceId = update.conversationId ?? this.pendingVoiceConversationId;
				const awaitingFirstMessage = this.voiceCreatedConversation && !transcript.length;
				this.pendingVoiceConversationId = awaitingFirstMessage ? voiceId : undefined;
				const conversationId = (awaitingFirstMessage ? undefined : voiceId) ?? current.conversationId;
				if (conversationId !== current.conversationId || transcript !== current.voiceTranscript) {
					this.update({ conversationId, voiceTranscript: transcript });
					if (conversationId !== current.conversationId) this.rememberConversation(conversationId);
				}
			}, error => {
				if (this.voiceController !== controller) { return; }
				// Even a failed room may have committed turns; reload its continuation node.
				void this.endVoice(true);
				if (error !== undefined) { this.notifications.error(this.errorText(error)); }
			});
			media.unlockAudio();
			await media.connect((sdp, signal) => this.client.voice({ sdp, conversationId: state.conversationId, parentId: state.parentId, language: getNLSLanguage() }, signal), controller.signal);
			if (this.voiceController === controller && !controller.signal.aborted) { this.update({ voice: 'connected' }); }
		} catch (error) {
			if (this.voiceController === controller && !controller.signal.aborted) {
				await this.endVoice(!!(this.voiceMessageId || this.pendingVoiceConversationId));
				if (error instanceof DOMException && error.name === 'NotAllowedError') {
					this.notifications.warn(isNative && isMacintosh
						? localize('sessions.chatgpt.voicePermissionDeniedMac', 'Microphone access was denied. In System Settings, open Privacy & Security, select Microphone, and enable access for Ash. Then try again.')
						: localize('sessions.chatgpt.voicePermissionDenied', 'Microphone access was denied. Allow microphone access in your system or browser settings, then try again.'));
				} else {
					this.notifications.error(this.errorText(error));
				}
			}
		}
	}

	public stopVoice(): Promise<void> { return this.endVoice(true); }

	private async endVoice(refresh: boolean): Promise<void> {
		if (this.voiceStopping) { return this.voiceStopping; }
		const controller = this.voiceController;
		if (!controller) { return; }
		this.voiceController = undefined;
		controller.abort();
		this.voiceMedia?.dispose(); this.voiceMedia = undefined;
		const pendingId = this.pendingVoiceConversationId;
		this.pendingVoiceConversationId = undefined;
		const id = pendingId ?? this.model.get().conversationId;
		if (!refresh || this.isDisposed || !id) {
			this.update({ voice: 'idle', voiceTranscript: [] });
			return;
		}
		const localId = this.draftKey();
		if (pendingId) { this.pendingVoiceHistory.set(localId, { id: pendingId, messageId: this.voiceMessageId }); }
		await this.saveVoiceHistory(id, this.voiceMessageId, localId, this.voiceCreatedConversation);
	}

	private async saveVoiceHistory(id: string, messageId: string | undefined, localId: string, createdConversation: boolean): Promise<void> {
		const target = createdConversation ? this.drafts.get(localId)?.target : undefined;
		const { signal, generation } = this.beginOperation();
		this.update({ voice: 'stopping', busy: true });
		this.voiceStopping = (async () => {
			try {
				const history = await this.client.voiceHistory(id, messageId, signal);
				if (generation !== this.generation) { return; }
				const move = await this.assignNewConversationToProject(id, target, signal);
				if (generation !== this.generation) { return; }
				this.pendingVoiceHistory.delete(localId);
				this.bindConversation(history.id, localId);
				this.bindLocalTimeline(localId, history.id);
				this.restoreHistory(history, false, true);
				this.rememberConversation(history.id);
				this.rememberHistory(history, { projectId: move?.projectId });
				if (move?.error) this.notifications.error(move.error);
			} catch (error) {
				if (generation === this.generation) {
					if (this.draftKey() === localId) { this.update({ uncertain: !!messageId }); }
					this.notifications.error(this.errorText(error));
				}
			} finally {
				if (generation === this.generation) { this.update({ voice: 'idle', busy: false, loading: undefined, voiceTranscript: [] }); }
			}
		})();
		try { await this.voiceStopping; } finally { this.voiceStopping = undefined; }
	}

	public async attachFiles(files: readonly File[]): Promise<void> {
		const state = this.model.get();
		if (!files.length || this.isDisposed || this.lifecycle.willShutdown || !state.connected || state.busy || state.sending || state.managing || state.voice !== 'idle') { return; }
		if (!canAttachChatGPTFiles([...state.attachments, ...files])) {
			this.update({ error: chatGPTAttachmentLimitMessage() });
			return;
		}
		const key = this.draftKey();
		const sources = files.map(file => ({ id: crypto.randomUUID(), file }));
		const attachments = sources.map(({ id, file }) => ({ id, name: file.name, size: file.size, status: 'uploading' as const }));
		const scope = this.cacheScope;
		for (const { id, file } of sources) {
			this.attachmentFiles.set(id, file);
			if (scope) { this.savingAttachments.add(id); }
		}
		this.drafts.set(key, { ...this.drafts.get(key), text: state.draft, attachments: [...state.attachments, ...attachments] });
		this.update({ attachments: this.drafts.get(key)!.attachments, error: '' });
		if (scope) { await this.trackAttachmentWrite(this.saveAttachmentFiles(key, scope, sources)); }
		if (this.isDisposed || this.lifecycle.willShutdown) { return; }
		for (const attachment of attachments) {
			void this.uploadAttachment(key, attachment.id).catch(onUnexpectedError);
		}
	}

	private async saveAttachmentFiles(key: string, scope: string, sources: readonly { id: string; file: File; }[]): Promise<void> {
		const account = this.management.signal;
		try {
			await this.draftAttachments.saveFiles(scope, sources);
		} catch (error) {
			if (!account.aborted && !this.isDisposed) {
				const ids = new Set(sources.map(source => source.id));
				for (const id of ids) { this.attachmentFiles.delete(id); }
				const draft = this.drafts.get(key);
				if (draft) {
					const attachments = draft.attachments.filter(attachment => !ids.has(attachment.id));
					this.drafts.set(key, { ...draft, attachments });
					if (key === this.draftKey()) {
						this.update({ attachments, error: localize('sessions.chatgpt.saveDraftAttachmentsFailed', 'Could not save draft attachments: {0}', this.errorText(error)) });
					}
				}
			}
			return;
		} finally {
			for (const { id } of sources) { this.savingAttachments.delete(id); }
		}
		if (this.isDisposed) { return; }
		const draft = !account.aborted ? this.drafts.get(key) : undefined;
		if (draft) { this.persistDraftAttachments(key, draft); }
		await this.deleteAttachmentFiles(scope, sources.filter(source => !draft?.attachments.some(attachment => attachment.id === source.id)).map(source => source.id));
	}

	public async readDraftImage(id: string): Promise<Blob | undefined> {
		const attachment = this.model.get().attachments.find(item => item.id === id);
		if (!attachment || this.isDisposed) { return undefined; }
		const account = this.management.signal;
		const scope = this.cacheScope;
		const source = this.attachmentFiles.get(id) ?? (scope ? await this.draftAttachments.readFile(scope, attachment) : undefined);
		if (!source?.type.startsWith('image/') || account.aborted || this.isDisposed
			|| !this.model.get().attachments.some(item => item.id === id)) { return undefined; }
		return source;
	}

	public removeAttachment(id: string): void {
		const state = this.model.get();
		if (state.sending || !state.attachments.some(attachment => attachment.id === id)) { return; }
		this.releaseAttachment(id);
		const attachments = state.attachments.filter(attachment => attachment.id !== id);
		const draft = { ...this.drafts.get(state.localConversationId), text: state.draft, attachments };
		this.drafts.set(state.localConversationId, draft);
		this.persistDraftAttachments(state.localConversationId, draft);
		if (this.cacheScope && !this.savingAttachments.has(id)) { this.trackAttachmentWrite(this.deleteAttachmentFiles(this.cacheScope, [id])); }
		this.update({ attachments });
	}

	public async retryAttachment(id: string): Promise<void> {
		if (this.model.get().sending || !this.model.get().attachments.some(attachment => attachment.id === id && attachment.status === 'failed')) { return; }
		await this.uploadAttachment(this.draftKey(), id);
	}

	private async uploadAttachment(key: string, id: string): Promise<void> {
		const draft = this.readDraft(key);
		const attachment = draft?.attachments.find(item => item.id === id);
		const scope = this.cacheScope;
		if (!draft || !attachment || attachment.status === 'ready' || this.uploads.has(id) || this.lifecycle.willShutdown) { return; }
		this.drafts.set(key, draft);
		const controller = new AbortController();
		this.uploads.set(id, controller);
		const update = (value: Partial<ChatGPTAttachment>): void => {
			const draft = this.drafts.get(key);
			if (this.isDisposed || this.lifecycle.willShutdown || controller.signal.aborted || !draft || !draft.attachments.some(attachment => attachment.id === id)) { return; }
			const attachments = draft.attachments.map(attachment => attachment.id === id ? { ...attachment, ...value } : attachment);
			const updated = { ...draft, attachments };
			this.drafts.set(key, updated);
			this.persistDraftAttachments(key, updated);
			if (key === this.draftKey()) { this.update({ attachments }); }
		};
		update({ status: 'uploading', error: undefined });
		try {
			const source = this.attachmentFiles.get(id) ?? (scope ? await this.draftAttachments.readFile(scope, attachment) : undefined);
			controller.signal.throwIfAborted();
			if (!source) { throw new Error(localize('sessions.chatgpt.draftAttachmentUnavailable', 'The original file is unavailable. Remove the attachment and add the file again.')); }
			const file = await this.client.upload(source, AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]));
			update({ status: 'ready', file });
			if (scope) { this.attachmentFiles.delete(id); }
		} catch (error) { update({ status: 'failed', error: this.errorText(error) }); }
		finally { if (this.uploads.get(id) === controller) { this.uploads.delete(id); } }
	}
	public readResource(resource: string, conversationId: string | undefined, messageId: string, signal: AbortSignal): Promise<Blob> {
		return this.client.readResource(resource, conversationId, messageId, signal);
	}
	public inspectEntity(source: Parameters<ChatGPTClient['inspectEntity']>[0], entity: Parameters<ChatGPTClient['inspectEntity']>[1], locale: string, signal: AbortSignal): ReturnType<ChatGPTClient['inspectEntity']> {
		return this.client.inspectEntity(source, entity, locale, AbortSignal.any([signal, this.management.signal, AbortSignal.timeout(120_000)]));
	}
	public getAccessibleContent(showAgentReplyTimestamps = true): string {
		const state = this.model.get();
		const messages = state.messages.filter(message => !message.activity).map(message => {
			const reply = message.role === 'assistant' ? decodeChatGPTReply(message.text, message.references, undefined, message.imageGroups) : undefined;
			return [message.role === 'user' ? localize('sessions.chatgpt.you', 'You') : 'ChatGPT',
			message.timestamp !== undefined && message.role === 'assistant' && showAgentReplyTimestamps ? formatChatMessageTime(message.timestamp) : undefined,
			reply ? renderChatRichContentText(reply.text, reply.richContent) : message.text,
			message.resources?.map(resource => resource.name).join('\n')].filter(Boolean).join('\n');
		});
		const tasks = state.linkedTasks.map(task => [task.prompt, linkedTaskStatus(task), task.error ?? task.readError,
		...task.thread?.turns.flatMap(turn => turn.items.flatMap(item => item.type === 'agentMessage' || item.type === 'plan' ? [item.text]
			: item.type === 'toolResult' ? item.content?.flatMap(part => part.type === 'artifact' && 'uri' in part.artifact.source ? [part.artifact.source.uri] : []) ?? [] : [])) ?? [],
		].filter(Boolean).join('\n'));
		return [state.title, pendingCreationStatus(state), ...messages, ...tasks, ...state.voiceTranscript.map(item => `${item.role === 'user' ? localize('sessions.chatgpt.you', 'You') : 'ChatGPT'}: ${item.text}`), state.error].filter(Boolean).join('\n\n');
	}
	private restoreCachedTimeline(remoteId: string, saved: ChatTimeline | undefined, validation?: HistoryValidation): void {
		if (!saved?.history) return;
		const { title, parentId, messages, olderCursor } = saved.history;
		this.bindConversation(remoteId, saved.localId);
		const draft = this.readDraft(saved.localId);
		this.update({
			conversationId: remoteId, localConversationId: saved.localId,
			title: this.model.get().conversations.find(item => item.id === remoteId)?.title ?? title,
			parentId, messages, olderCursor, linkedTasks: saved.tasks,
			draft: draft?.text ?? '', attachments: draft?.attachments ?? [], uncertain: !validation, stopped: false,
			...(validation ? this.historyModel(validation) : {}),
		});
		this.rememberConversation(remoteId);
		this.watchLinkedTasks();
	}

	private persistHistory(history: ChatGPTHistory, tasks?: readonly ChatTimelineTask[]): void {
		const localId = this.localIdsByRemoteId.get(history.id);
		if (!localId) return;
		const { title, parentId, messages, olderCursor } = history;
		const timeline = this.timelineFor(history.id);
		timeline.write(history.id, { localId, tasks: tasks ?? timeline.read(history.id)?.tasks ?? [], history: { title, parentId, messages, olderCursor } });
		this.publishWriting(history);
	}

	/** The provider history is the accepted output. Publication runs even when its
	 * conversation has no widget, including an offline submission acknowledged later. */
	private publishWriting(history: ChatGPTHistory): void {
		const account = this.cacheScope;
		if (!account) return;
		for (const message of history.messages) {
			if (message.role !== 'assistant' || message.activity || message.completion !== 'complete') continue;
			const content = decodeChatGPTReply(message.text, message.references, history.id, message.imageGroups).richContent;
			if (!content) continue;
			let index = 0;
			for (const part of content.parts) {
				if (part.kind !== 'writing') continue;
				const source = chatGPTWritingSource(account, history.id, message.id, index++);
				if (this.artifactCatalog.findBySource(source)) continue;
				const publication = this.docs.importMarkdown(source, expandChatRichContentForCopy(part.markdown, content), part.title);
				if (this.documentPublications.has(publication)) continue;
				this.documentPublications.add(publication);
				void publication.catch(error => {
					if (!this.isDisposed && this.cacheScope === account) this.notifications.error(localize(
						{ bundle: 'ash.artifacts', key: 'documentImportFailed' }, 'Could not save the generated Markdown file: {0}', this.errorText(error)));
				}).finally(() => this.documentPublications.delete(publication));
			}
		}
	}

	private recordValidatedHistory({ id, parentId, model, thinkingEffort, archived, createdAt, updatedAt }: ChatGPTHistory): void {
		this.historyValidations.set(id, { parentId, model, thinkingEffort, validatedAt: Date.now() });
		if (archived || (createdAt === undefined && updatedAt === undefined)) return;
		const { conversations } = this.model.get();
		const index = conversations.findIndex(item => item.id === id && !item.local);
		const conversation = conversations[index];
		if (!conversation) return;
		// Backfill in place so a detail read does not advance catalog pagination.
		const recoveredCreatedAt = conversation.createdAt ?? createdAt;
		const recoveredUpdatedAt = conversation.updatedAt ?? updatedAt;
		if (recoveredCreatedAt === conversation.createdAt && recoveredUpdatedAt === conversation.updatedAt) return;
		const updated = conversations.slice();
		updated[index] = { ...conversation, createdAt: recoveredCreatedAt, updatedAt: recoveredUpdatedAt };
		this.updateCatalog({ conversations: updated });
	}

	private freshHistory(id: string, parentId: string): HistoryValidation | undefined {
		const validation = this.historyValidations.get(id);
		if (!validation || validation.parentId !== parentId) return undefined;
		const age = Date.now() - validation.validatedAt;
		return age >= 0 && age < historyFreshnessMs ? validation : undefined;
	}

	private watchLinkedTasks(): void {
		this.taskWatchers.clear();
		const state = this.model.get();
		for (const task of state.linkedTasks) this.watchLinkedTask(state.localConversationId, task);
	}

	private watchLinkedTask(localId: string, task: ChatTimelineTask): void {
		if (!this.instantiation) return;
		const controller = new AbortController();
		const owner = this.taskWatchers.add(new DisposableStore());
		owner.add(toDisposable(() => controller.abort()));
		const tasks = this.instantiation.createInstance(ChatLinkedTasks);
		void tasks.resolve(task.sessionId, task.threadId, controller.signal).then(active => {
			if (controller.signal.aborted) return;
			const model = tasks.createModel(active, owner);
			const update = () => this.updateLinkedTask(localId, task, { thread: model.thread, readError: model.error });
			owner.add(model.onDidChange(update));
			update();
		}).catch(error => {
			if (!controller.signal.aborted) this.updateLinkedTask(localId, task, { readError: this.errorText(error) });
		});
	}

	private updateLinkedTask(localId: string, task: ChatTimelineTask, change: Partial<ChatLinkedTaskView>): void {
		const state = this.model.get();
		if (state.localConversationId !== localId) return;
		this.update({ linkedTasks: state.linkedTasks.map(entry => entry.threadId === task.threadId && entry.sessionId === task.sessionId ? { ...entry, ...change } : entry) });
	}

	private localConversations(): ChatGPTConversation[] {
		const pending = this.outbox?.creations().filter(entry => !entry.cancelled).map(entry => ({
			id: `pending:${entry.localId}`, title: entry.text.slice(0, 80), projectId: entry.projectId, local: true,
		})) ?? [];
		return [...pending, ...this.timeline.listLocal().map(({ id, timeline }) => ({
			id, title: timeline.title ?? timeline.tasks[0]?.prompt ?? 'ChatGPT', local: true, pinned: timeline.pinned,
		})).reverse()];
	}

	private withLocalConversations(conversations: readonly ChatGPTConversation[]): ChatGPTConversation[] {
		const pendingIds = new Set(this.outbox?.creations().map(entry => entry.remoteId));
		return [...this.localConversations(), ...conversations.filter(item => !item.local && !pendingIds.has(item.id) && !this.outbox?.isDeleted(item.id))];
	}

	private updateLocalConversation(id: string, change: { title?: string; pinned?: boolean; archived?: boolean; }): void {
		const timeline = this.timeline.read(id);
		if (!timeline) return;
		this.timeline.write(id, { ...timeline, ...change });
		const state = this.model.get();
		this.update({
			conversations: this.withLocalConversations(state.conversations),
			...(selectedChatConversationId(state) === id && change.title ? { title: change.title } : {}),
		});
	}

	private restoreLocalConversation(id: string): void {
		const timeline = this.timeline.read(id);
		if (!timeline || timeline.archived) return;
		const draft = this.readDraft(timeline.localId);
		this.update({
			conversationId: undefined, localConversationId: timeline.localId, title: timeline.title ?? timeline.tasks[0]?.prompt ?? 'ChatGPT',
			parentId: crypto.randomUUID(), messages: [], linkedTasks: timeline.tasks, draft: draft?.text ?? '', attachments: draft?.attachments ?? [],
			busy: false, loading: undefined, error: '', uncertain: false, stopped: false,
		});
		this.rememberConversation(id);
		this.watchLinkedTasks();
	}

	private timelineFor(id: string): ChatTimelineStorage {
		return id.startsWith('local:') ? this.timeline : this.remoteTimeline ?? this.timeline;
	}

	private retainedConversation(): string | undefined {
		const legacy = this.storage.get(this.selectedConversationKey, StorageScope.PROFILE);
		// A fresh New entry can be opened before the account's cache scope is known.
		if (legacy === '') { return undefined; }
		if (legacy?.startsWith('local:') || !this.cacheScope) { return legacy; }
		return (this.storage.get(`${this.selectedConversationKey}:${this.cacheScope}`, StorageScope.PROFILE) ?? legacy) || undefined;
	}

	private rememberConversation(id: string | undefined): void {
		if (this.cacheScope && !id?.startsWith('local:')) {
			this.storage.store(`${this.selectedConversationKey}:${this.cacheScope}`, id ?? '', StorageScope.PROFILE, StorageTarget.MACHINE);
			this.storage.remove(this.selectedConversationKey, StorageScope.PROFILE);
		} else {
			this.storage.store(this.selectedConversationKey, id ?? '', StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	private restorePendingCreation(entry: PendingChatGPTCreation): void {
		this.taskWatchers.clear();
		this.update({
			conversationId: undefined, localConversationId: entry.localId, title: entry.text.slice(0, 80),
			parentId: entry.parentId, messages: [{ id: entry.messageId, role: 'user', text: entry.text }],
			draft: '', attachments: [], linkedTasks: [], error: '', uncertain: false, stopped: false,
		});
		this.rememberConversation(`pending:${entry.localId}`);
	}

	private async queueCreation(entry: PendingChatGPTCreation): Promise<void> {
		const outbox = this.outbox;
		if (!outbox) { return; }
		outbox.saveCreation(entry);
		this.forgetDraft(entry.localId);
		if (entry.localId === this.newConversationId) { this.rotateNewDraft(); }
		this.updateCatalog({ conversations: this.model.get().conversations });
		this.restorePendingCreation(entry);
		try { await this.storage.flush(); }
		catch (error) { if (this.outbox === outbox) { this.update({ error: this.errorText(error) }); } }
	}

	private async syncOutbox(): Promise<void> {
		const outbox = this.outbox;
		const state = this.model.get();
		if (!outbox || this.isDisposed || !state.connected || !state.networkAvailable || state.sending || state.managing || state.voice !== 'idle') { return; }
		if (this.syncingOutbox) { await this.syncingOutbox; return; }
		if (!outbox.pendingDeletes().length && !outbox.creations().some(entry => !entry.submittedAgainst && !entry.cancelled)) { return; }
		const signal = this.management.signal;
		const sync = this.drainOutbox(outbox, signal).catch(error => {
			if (!signal.aborted) { this.update({ error: this.errorText(error) }); }
		});
		this.syncingOutbox = sync;
		try { await sync; }
		finally { if (this.syncingOutbox === sync) { this.syncingOutbox = undefined; } }
	}

	private async drainOutbox(outbox: ChatGPTOutbox, account: AbortSignal): Promise<void> {
		await this.storage.flush();
		for (const id of outbox.pendingDeletes()) {
			if (account.aborted || !this.model.get().networkAvailable) { return; }
			const signal = AbortSignal.any([account, AbortSignal.timeout(15_000)]);
			try { await this.client.deleteConversation(id, signal); }
			catch (error) {
				if (!isMissingConversation(error)) { break; }
			}
			if (account.aborted) { return; }
			outbox.confirmDeletion(id);
			this.update({});
			await this.storage.flush();
		}
		for (const entry of outbox.creations()) {
			if (account.aborted || this.outbox !== outbox || !this.model.get().networkAvailable) { return; }
			// An earlier send can yield to deletion. Preparation already carries the prompt.
			if (entry.submittedAgainst || entry.cancelled || outbox.creation(entry.localId) !== entry) { continue; }
			const state = this.model.get();
			const model = state.models.find(model => model.modelIds.includes(entry.model ?? ''));
			const preset = model?.presets.find(preset => preset.model === entry.model && preset.thinkingEffort === entry.thinkingEffort)
				?? state.models.find(model => model.id === state.model)?.presets.find(preset => preset.id === state.modelPreset);
			if (!preset) { return; }
			const controller = new AbortController();
			const active = this.activeOutboxCreation = { outbox, localId: entry.localId, controller };
			const signal = AbortSignal.any([account, controller.signal, AbortSignal.timeout(120_000)]);
			let submitted = false;
			try {
				for await (const event of this.client.send({ ...entry, text: chatGPTRequestText(entry.text, entry.creationKind), model: preset.model, thinkingEffort: preset.thinkingEffort }, signal, async () => {
					signal.throwIfAborted();
					if (this.outbox !== outbox || outbox.creation(entry.localId) !== entry || !this.model.get().networkAvailable) { throw new DOMException('Cancelled', 'AbortError'); }
					outbox.saveCreation({ ...entry, submittedAgainst: state.conversations.filter(item => !item.local).map(item => item.id) });
					submitted = true;
					this.update({});
					await this.storage.flush();
					if (outbox.creation(entry.localId)?.cancelled) {
						outbox.removeCreation(entry.localId);
						await this.storage.flush();
						throw new DOMException('Cancelled', 'AbortError');
					}
				})) {
					if (account.aborted) { return; }
					const current = outbox.creation(entry.localId);
					if (!current || !event.conversationId || current.remoteId) { continue; }
					if (current.cancelled) {
						outbox.deleteConversation(event.conversationId, entry.localId);
					} else { outbox.saveCreation({ ...current, remoteId: event.conversationId }); }
					await this.storage.flush();
				}
				const current = outbox.creation(entry.localId);
				if (current?.remoteId) {
					const history = await this.client.history(current.remoteId, signal);
					if (!account.aborted && outbox.creation(entry.localId) === current) { await this.completePendingCreation(current, history, signal); }
				}
			} catch (error) {
				if (account.aborted) { return; }
				// A definite rate limit rejected the POST. A timeout or broken
				// stream after dispatch must be reconciled by message ID instead.
				const current = outbox.creation(entry.localId);
				if (submitted && current && !current.remoteId && error instanceof ChatGPTRequestError && [401, 403, 429].includes(error.status)) {
					if (current.cancelled) { outbox.removeCreation(entry.localId); }
					else { outbox.saveCreation(entry); }
					this.update({});
					await this.storage.flush();
				}
				if (!controller.signal.aborted) { break; }
			} finally {
				if (this.activeOutboxCreation === active) { this.activeOutboxCreation = undefined; }
			}
		}
	}

	private async completePendingCreation(entry: PendingChatGPTCreation, history: ChatGPTHistory, signal: AbortSignal): Promise<void> {
		const outbox = this.outbox!;
		if (entry.cancelled) {
			outbox.deleteConversation(history.id, entry.localId);
			this.forgetRemoteConversation(history.id);
			return;
		}
		const projectMove = await this.assignNewConversationToProject(history.id, entry, signal);
		if (signal.aborted || this.outbox !== outbox || outbox.creation(entry.localId) !== entry) return;
		const selected = this.model.get().localConversationId === entry.localId;
		this.bindConversation(history.id, entry.localId);
		outbox.removeCreation(entry.localId);
		if (selected) {
			this.restoreHistory(history, true, this.model.get().busy);
			this.rememberConversation(history.id);
		} else {
			this.persistHistory(history);
			this.recordValidatedHistory(history);
		}
		this.rememberHistory(history, { projectId: projectMove ? projectMove.projectId : undefined });
		if (selected && projectMove && projectMove.error) this.update({ error: projectMove.error });
	}

	private async reconcilePendingCreations(items: Map<string, ChatGPTConversation>, signal: AbortSignal): Promise<ReadonlySet<string>> {
		const outbox = this.outbox;
		const hidden = new Set<string>();
		if (!outbox) { return hidden; }
		const reads = new Map<string, Promise<ChatGPTHistory>>();
		for (const entry of outbox.creations()) {
			if (!entry.submittedAgainst) { continue; }
			const known = new Set(entry.submittedAgainst);
			const candidates = entry.remoteId ? [entry.remoteId] : [...items.keys()].filter(id => !known.has(id));
			const unverified = entry.cancelled ? new Set(candidates) : undefined;
			for (let offset = 0; offset < candidates.length && !signal.aborted; offset += 4) {
				const batch = candidates.slice(offset, offset + 4);
				const results = await Promise.allSettled(batch.map(id => {
					const read = reads.get(id) ?? this.client.history(id, signal);
					reads.set(id, read);
					return read;
				}));
				if (signal.aborted || this.outbox !== outbox || outbox.creation(entry.localId) !== entry) { break; }
				let matched = false;
				for (const [index, id] of batch.entries()) {
					const result = results[index]!;
					if (result.status === 'fulfilled' && (entry.remoteId === id || result.value.messages.some(message => message.role === 'user' && message.id === entry.messageId))) {
						await this.completePendingCreation(entry, result.value, signal);
						const conversation = this.model.get().conversations.find(item => item.id === id);
						if (conversation?.projectId) items.set(id, { ...items.get(id) ?? conversation, projectId: conversation.projectId });
						if (entry.cancelled) { hidden.add(id); }
						unverified?.clear();
						matched = true;
						break;
					}
					if (result.status === 'fulfilled') { unverified?.delete(id); }
				}
				if (matched || results.some(result => result.status === 'rejected' && isChatGPTRateLimit(result.reason))) { break; }
			}
			for (const id of unverified ?? []) { hidden.add(id); }
		}
		return hidden;
	}

	private restoreCatalog(scope: string, startup = false): void {
		this.historyValidations.clear();
		this.cacheScope = scope;
		this.documentAccount.set(scope, undefined);
		this.recentFetchedAt = undefined;
		this.projectsFetchedAt = this.pinsFetchedAt = undefined;
		this.recentOffset = 0;
		this.recentIds.clear();
		this.remoteTimeline = new ChatTimelineStorage(this.storage, `chatgpt-web:${scope}`);
		this.outbox = new ChatGPTOutbox(this.storage, scope);
		this.projectDetailsCheckedAt.clear();
		const raw = this.storage.get(`${catalogKey}:${scope}`, StorageScope.PROFILE);
		let cached: unknown;
		try { if (raw) cached = JSON.parse(raw); }
		catch { /* An unreadable snapshot leaves the live listing as the first load. */ }
		const value = isRecord(cached) ? cached : {};
		const conversations = Array.isArray(value.conversations) ? value.conversations.flatMap(item => {
			if (!isRecord(item) || typeof item.id !== 'string' || item.id.startsWith('local:') || typeof item.title !== 'string') { return []; }
			return [{
				id: item.id, title: item.title, pinned: item.pinned === true, projectId: typeof item.projectId === 'string' ? item.projectId : undefined,
				...(isCachedTimestamp(item.createdAt) ? { createdAt: item.createdAt } : {}),
				...(isCachedTimestamp(item.updatedAt) ? { updatedAt: item.updatedAt } : {}),
				...(item.projectOnly === true ? { projectOnly: true } : {}),
			}];
		}) : [];
		const details = new Map<string, ProjectDetailsSnapshot>();
		const projects = Array.isArray(value.projects) ? value.projects.flatMap(item => {
			if (!isRecord(item) || typeof item.id !== 'string' || typeof item.title !== 'string') { return []; }
			const description = this.storage.get(projectInstructionsKey(scope, item.id), StorageScope.PROFILE);
			const files = restoreProjectFiles(this.storage.get(projectFilesKey(scope, item.id), StorageScope.PROFILE))?.files;
			if (description !== undefined || files !== undefined) details.set(item.id, { description: description ?? '', files });
			return [{
				id: item.id, title: item.title,
				...(isCachedTimestamp(item.createdAt) ? { createdAt: item.createdAt } : {}),
				...(isCachedTimestamp(item.updatedAt) ? { updatedAt: item.updatedAt } : {}),
			}];
		}) : [];
		const recent = value.recent;
		const now = Date.now();
		const freshAt = (timestamp: unknown) =>
			typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= now ? timestamp : undefined;
		const projectHistory = new Map<string, ProjectHistory>();
		if (isRecord(value.projectHistory)) {
			for (const { id } of projects) {
				const page = value.projectHistory[id];
				if (!isRecord(page)) continue;
				const checkedAt = freshAt(page.checkedAt);
				const cursor = restoreProjectCursor(page.cursor);
				if (checkedAt === undefined || (page.cursor !== undefined && cursor === undefined)) continue;
				projectHistory.set(id, { status: 'ready', checkedAt, cursor });
			}
		}
		const restoredRecent = isRecord(recent)
			&& typeof recent.offset === 'number' && Number.isSafeInteger(recent.offset) && recent.offset >= 0
			&& typeof recent.hasMore === 'boolean'
			? { fetchedAt: freshAt(recent.fetchedAt), offset: recent.offset, hasMore: recent.hasMore, ids: recent.ids } : undefined;
		if (restoredRecent) {
			this.recentFetchedAt = restoredRecent.fetchedAt;
			this.recentOffset = restoredRecent.offset;
			if (this.native) {
				for (const item of conversations) {
					if (!item.pinned && !item.projectOnly) this.recentIds.add(item.id);
				}
			} else if (Array.isArray(restoredRecent.ids)) {
				for (const id of restoredRecent.ids) {
					if (typeof id === 'string') { this.recentIds.add(id); }
				}
			}
		}
		this.pinsFetchedAt = freshAt(value.pinsFetchedAt);
		const cachedCatalog = Array.isArray(value.conversations) && Array.isArray(value.projects);
		transaction(tx => {
			// Consumers should see file details and rows for the new account together.
			this.update({
				conversations: this.withLocalConversations(conversations), projects, projectHistory,
				hasMore: restoredRecent?.hasMore ?? false, historyListFailed: false,
				attachments: this.readDraft(this.draftKey())?.attachments ?? [],
				...(startup ? { loading: cachedCatalog ? { kind: 'history', silent: true } : { kind: 'history' } } : {}),
			});
			this.projectDetails.set(details, tx);
		});
	}

	private updateCatalog(change: Partial<ChatGPTState>): void {
		const state = this.model.get();
		const candidate = change.conversations && this.withLocalConversations(change.conversations);
		const conversations = candidate && !arrayEquals(state.conversations, candidate, sameCatalogConversation) ? candidate : state.conversations;
		const projects = change.projects && !equals(state.projects, change.projects) ? change.projects : state.projects;
		let projectHistory = change.projectHistory ?? state.projectHistory;
		if (projects !== state.projects) {
			const projectById = new Map(projects.map(project => [project.id, project]));
			if ([...projectHistory.keys()].some(id => !projectById.has(id))) {
				projectHistory = new Map([...projectHistory].filter(([id]) => projectById.has(id)));
			}
			const details = this.projectDetails.get();
			const retained = new Map([...details].filter(([id]) => projectById.has(id)));
			if (retained.size !== details.size) this.projectDetails.set(retained);
			for (const project of state.projects) {
				const current = projectById.get(project.id);
				if (!current || current.updatedAt !== project.updatedAt || current.title !== project.title) this.projectDetailsCheckedAt.delete(project.id);
				if (!current && this.cacheScope) {
					this.storage.remove(projectInstructionsKey(this.cacheScope, project.id), StorageScope.PROFILE);
					this.storage.remove(projectFilesKey(this.cacheScope, project.id), StorageScope.PROFILE);
				}
			}
		}
		this.update({ ...change, conversations, projects, projectHistory }, true);
		const scope = this.cacheScope;
		if (!scope) return;
		const key = `${catalogKey}:${scope}`;
		const snapshot = this.model.get();
		const savedProjectHistory = Object.fromEntries([...snapshot.projectHistory]
			.filter(([, page]) => page.checkedAt !== undefined)
			.map(([id, { checkedAt, cursor }]) => [id, { checkedAt, cursor }]));
		const serialized = JSON.stringify({
			conversations: snapshot.conversations.filter(item => !item.local),
			projects: snapshot.projects,
			recent: { fetchedAt: this.recentFetchedAt, offset: this.recentOffset, hasMore: snapshot.hasMore, ids: this.native ? undefined : [...this.recentIds] },
			pinsFetchedAt: this.pinsFetchedAt,
			projectHistory: savedProjectHistory,
		});
		if (this.storage.get(key, StorageScope.PROFILE) !== serialized) {
			this.storage.store(key, serialized, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}
	private update(change: Partial<ChatGPTState>, checkForChanges = false): void {
		if (this.isDisposed) { return; }
		const previous = this.model.get();
		const next = { ...previous, ...change };
		if (previous.branch && next.localConversationId !== previous.localConversationId && !this.projectSubmission) {
			this.forgetDraft(previous.localConversationId);
		}
		if (next.conversationId || next.localConversationId !== previous.localConversationId) {
			next.branch = change.branch;
		}
		if (next.conversationId !== previous.conversationId) {
			this.olderRead?.abort();
			next.olderCursor = change.olderCursor;
			next.readingOlderHistory = false;
		}
		const creation = !next.conversationId ? this.outbox?.creation(next.localConversationId) : undefined;
		next.pendingCreation = creation && !creation.cancelled ? creation.submittedAgainst ? 'submitted' : 'queued' : undefined;
		const draft = this.drafts.get(next.localConversationId);
		const state: ChatGPTState = {
			...next, catalogScope: this.cacheScope, canQueue: !!this.outbox, pendingSync: this.outbox?.hasPending() === true,
			sendingDraft: this.stream?.kind === 'draft',
			uncertain: next.uncertain || this.pendingVoiceHistory.has(next.localConversationId),
			draftCreationKind: next.localConversationId === this.newConversationId && isChatGPTNewDraft(next) ? this.newDraftCreationKind : undefined,
			explicitDraftModel: !next.conversationId && !!draft?.selection,
			draftTarget: !next.conversationId && !creation ? draft?.target : undefined,
		};
		if (!checkForChanges || (Object.keys(state) as (keyof ChatGPTState)[]).some(key => state[key] !== previous[key])) {
			this.model.set(state);
		}
		this.primeConversation(this.model.get());
	}

	private primeConversation(state: ChatGPTState): void {
		// Send consumes the current preparation immediately after publishing its state.
		if (state.sending || state.busy || state.managing) return;
		const preset = state.models.find(model => model.id === state.model)?.presets.find(preset => preset.id === state.modelPreset);
		if (!state.draft.trim() || !preset || !state.connected || !state.networkAvailable
			|| state.uncertain || state.pendingCreation || state.voice !== 'idle' || state.branch || state.attachments.length) {
			this.client.clearConversationPreparation();
			return;
		}
		const target = isChatGPTNewDraft(state) ? state.draftTarget : undefined;
		this.client.primeConversation({
			model: preset.model, thinkingEffort: preset.thinkingEffort, parentId: state.parentId, conversationId: state.conversationId,
			projectId: target?.projectId ?? this.conversationProjectId(state, state.conversationId),
		}, this.management.signal);
	}
	private draftKey(): string { return this.model.get().localConversationId; }

	public setDraftCreationKind(kind: ChatCreationKind | undefined): boolean {
		const state = this.model.get();
		if (state.localConversationId !== this.newConversationId || !isChatGPTNewDraft(state)) return false;
		this.newDraftCreationKind = kind;
		this.rememberNewDraft(state.localConversationId, state.draft);
		this.update({});
		return true;
	}

	private restoreNewDraftReference(): void {
		const stored = this.storage.get(this.newDraftIdKey, StorageScope.WORKSPACE);
		if (isUuid(stored)) {
			this.newConversationId = stored;
			return;
		}
		if (!stored) return;
		let reference: unknown;
		try { reference = JSON.parse(stored); }
		catch { return; }
		if (!isRecord(reference) || !isUuid(reference.id)) return;
		this.newConversationId = reference.id;
		const creationKind = reference.creationKind === undefined ? reference.artifactKind : reference.creationKind;
		if (isChatCreationKind(creationKind)) this.newDraftCreationKind = creationKind;
	}

	private readDraft(localId: string): ChatGPTDraft | undefined {
		const draft = this.drafts.get(localId);
		if (draft) { return draft; }
		const text = this.storage.get(`${this.storagePrefix}.draft:${localId}`, StorageScope.WORKSPACE);
		const saved = this.cacheScope ? this.draftAttachments.read(localId) : undefined;
		const attachments = saved?.scope === this.cacheScope ? saved?.attachments : undefined;
		return text === undefined && !attachments?.length ? undefined : { text: text ?? '', attachments: attachments ?? [] };
	}

	private persistDraftText(localId: string, text: string): void {
		this.storage.store(`${this.storagePrefix}.draft:${localId}`, text || undefined, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.rememberNewDraft(localId, text);
	}

	private rememberNewDraft(localId: string, text: string): void {
		if (localId !== this.newConversationId) { return; }
		const creationKind = this.newDraftCreationKind;
		const reference = creationKind ? JSON.stringify({ id: localId, creationKind })
			: text || this.draftAttachments.has(localId) ? localId : undefined;
		this.storage.store(this.newDraftIdKey, reference, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private persistDraftAttachments(localId: string, draft: ChatGPTDraft): void {
		const scope = this.cacheScope;
		if (!scope) { return; }
		const previous = this.draftAttachments.read(localId);
		if (previous && previous.scope !== scope) {
			this.trackAttachmentWrite(this.deleteAttachmentFiles(previous.scope, previous.attachments.map(attachment => attachment.id)));
		}
		// An upload is only restorable once its original bytes have committed.
		this.draftAttachments.write(localId, scope, draft.attachments.filter(attachment => !this.savingAttachments.has(attachment.id)));
		this.rememberNewDraft(localId, draft.text);
	}

	private trackAttachmentWrite(operation: Promise<void>): Promise<void> {
		const tracked = operation.finally(() => this.pendingAttachmentWrites.delete(tracked));
		this.pendingAttachmentWrites.add(tracked);
		return tracked;
	}

	private async deleteAttachmentFiles(scope: string, ids: readonly string[]): Promise<void> {
		try { await this.draftAttachments.deleteFiles(scope, ids); }
		catch (error) { this.update({ error: localize('sessions.chatgpt.removeDraftAttachmentsFailed', 'Could not remove draft attachment files: {0}', this.errorText(error)) }); }
	}

	private releaseAttachment(id: string): void {
		this.uploads.get(id)?.abort();
		this.uploads.delete(id);
		this.attachmentFiles.delete(id);
	}

	private forgetDraft(localId: string): void {
		const saved = this.draftAttachments.read(localId);
		for (const attachment of this.drafts.get(localId)?.attachments ?? []) { this.releaseAttachment(attachment.id); }
		this.draftAttachments.remove(localId);
		if (saved) {
			this.trackAttachmentWrite(this.deleteAttachmentFiles(saved.scope, saved.attachments.map(attachment => attachment.id)));
		}
		this.drafts.delete(localId);
		if (localId === this.newConversationId) this.newDraftCreationKind = undefined;
		this.persistDraftText(localId, '');
	}

	private rotateNewDraft(): void {
		this.newConversationId = crypto.randomUUID();
		this.newDraftCreationKind = undefined;
		this.storage.remove(this.newDraftIdKey, StorageScope.WORKSPACE);
	}

	/** The first accepted reply binds a remote conversation to the existing local draft. */
	private bindConversation(remoteId: string, localId: string): void {
		this.localIdsByRemoteId.set(remoteId, localId);
		if (localId === this.newConversationId) { this.rotateNewDraft(); }
	}
	private bindLocalTimeline(localId: string, remoteId: string): void {
		const localKey = `local:${localId}`;
		const local = this.timeline.read(localKey);
		if (!local) return;
		const timeline = this.timelineFor(remoteId);
		const remote = timeline.read(remoteId);
		const tasks = [...local.tasks, ...(remote?.tasks ?? []).filter(task => !local.tasks.some(other => other.sessionId === task.sessionId && other.threadId === task.threadId))];
		const { title, parentId, messages } = this.model.get();
		timeline.write(remoteId, { ...remote, localId, tasks, history: remote?.history ?? { title, parentId, messages } });
		this.retiredConversationIdentity.fire({ id: localKey, replacementId: remoteId });
		this.timeline.remove(localKey);
		this.update({ conversations: this.model.get().conversations.filter(item => item.id !== localKey) });
		this.rememberHistory({ id: remoteId, title: local.title ?? this.model.get().title });
	}

	private cancelReads(): void {
		this.olderRead?.abort();
		this.refreshOperation?.abort();
		this.operation?.abort();
		this.generation++;
	}

	private beginOperation(): { signal: AbortSignal; generation: number; } {
		this.cancelReads();
		this.operation = new AbortController();
		return { signal: AbortSignal.any([this.operation.signal, AbortSignal.timeout(30_000)]), generation: this.generation };
	}

	private async loadCatalog(background?: AbortController, forceReload = false): Promise<void> {
		const initial = this.model.get();
		if (this.isDisposed || initial.sending || initial.managing) { return; }
		const startup = !background && !forceReload;
		const retainedLocal = this.retainedConversation();
		if (!background && retainedLocal?.startsWith('local:') && selectedChatConversationId(this.model.get()) !== retainedLocal) this.restoreLocalConversation(retainedLocal);
		const { signal, generation } = background
			? { signal: AbortSignal.any([background.signal, AbortSignal.timeout(30_000)]), generation: this.generation }
			: this.beginOperation();
		if (!background) {
			// Check the account's cache before showing a first-load indicator.
			const silent = startup && (!this.cacheScope || initial.conversations.length > 0 || initial.projects.length > 0);
			this.update({ busy: true, loading: silent ? { kind: 'history', silent: true } : { kind: 'history' }, error: '' });
		}
		try {
			const scope = await this.transport.getCacheScope().catch(() => undefined);
			if (generation !== this.generation || background?.signal.aborted) { return; }
			if (scope && this.cacheScope !== scope) {
				this.restoreCatalog(scope, startup);
				const retained = this.retainedConversation();
				if (retained?.startsWith('pending:')) {
					const entry = this.outbox?.creation(retained.slice('pending:'.length));
					if (entry && !entry.cancelled) { this.restorePendingCreation(entry); }
				} else if (retained && !retained.startsWith('local:') && this.model.get().conversations.some(item => item.id === retained)) {
					this.restoreCachedTimeline(retained, this.remoteTimeline?.read(retained));
				}
			}
			if (!this.model.get().networkAvailable || this.native && !scope) {
				if (!background) { this.update({ busy: false, loading: undefined }); }
				return;
			}
			if (startup && !scope && !this.cacheScope) this.update({ loading: { kind: 'history' } });
			const now = Date.now();
			const isFresh = (fetchedAt: number | undefined, maxAge: number) =>
				!forceReload && fetchedAt !== undefined && now >= fetchedAt && now - fetchedAt < maxAge;
			const recoveringSend = !this.native && this.outbox?.creations().some(entry => entry.submittedAgainst);
			const readRecent = !isFresh(this.recentFetchedAt, recoveringSend ? 60_000 : recentFreshnessMs);
			const readRecentHeadOnly = !background && !forceReload && !recoveringSend;
			const readProjects = !isFresh(this.projectsFetchedAt, sidebarFreshnessMs);
			const readPins = !isFresh(this.pinsFetchedAt, sidebarFreshnessMs);
			const stateBeforeReads = this.model.get();
			const refreshRetainedHistory = this.native && !!(this.retainedConversation() ?? stateBeforeReads.conversationId);
			if (background && !readRecent && !readProjects && !readPins && !refreshRetainedHistory) { return; }
			const [catalog, [projects, pins, conversations]] = await Promise.all([
				!background && (!stateBeforeReads.connected || !stateBeforeReads.conversationId) ? this.client.models(signal) : undefined,
				Promise.allSettled([
					readProjects ? this.client.projects(signal) : undefined,
					readPins ? this.client.pinnedConversations(signal) : undefined,
					readRecent ? this.readRecentPages(signal, readRecentHeadOnly) : undefined,
				]),
			]);
			if (generation !== this.generation || background?.signal.aborted) { return; }
			const recent = conversations.status === 'fulfilled' ? conversations.value : undefined;
			const recentFailed = conversations.status === 'rejected' || recent?.failure !== undefined;
			const retainingCachedTail = readRecentHeadOnly && recent?.hasMore === true;
			// Recent history is auxiliary to restoring a known conversation and its
			// continuation. Its rate limit must not disable an otherwise usable chat.
			const cachedItems = new Map(this.model.get().conversations.filter(item => !item.local).map(item => [item.id, item]));
			const items = recent ? new Map(recent.items.map(item => [item.id, item])) : new Map(cachedItems);
			const pinned = pins.status === 'fulfilled' ? pins.value : undefined;
			if (pinned) {
				if (!recent) {
					for (const item of items.values()) {
						if (item.pinned) { items.set(item.id, { ...item, pinned: false }); }
					}
				}
				for (const item of pinned) {
					const listed = recent ? items.get(item.id) : undefined;
					const previous = listed ?? cachedItems.get(item.id);
					items.set(item.id, {
						...item, projectId: item.projectId ?? previous?.projectId,
						createdAt: item.createdAt ?? listed?.createdAt,
						updatedAt: listed?.updatedAt ?? item.updatedAt,
						...(previous?.projectOnly ? { projectOnly: true } : {}),
					});
				}
			} else if (recent && !this.native) {
				for (const previous of cachedItems.values()) {
					const item = items.get(previous.id);
					if (item && previous.pinned && !item.pinned) { items.set(item.id, { ...item, pinned: true }); }
				}
			}
			// A partial listing can omit dates even for a conversation we already know.
			for (const [id, item] of items) {
				const cached = cachedItems.get(id);
				const createdAt = item.createdAt ?? cached?.createdAt;
				const updatedAt = item.updatedAt ?? cached?.updatedAt;
				if (createdAt !== item.createdAt || updatedAt !== item.updatedAt) {
					items.set(id, { ...item, createdAt, updatedAt });
				}
			}
			const hidden = await this.reconcilePendingCreations(items, signal);
			if (generation !== this.generation || background?.signal.aborted) { return; }
			for (const id of items.keys()) {
				if (hidden.has(id) || this.outbox?.isDeleted(id)) { items.delete(id); }
			}
			const before = this.model.get();
			const retained = this.retainedConversation() ?? before.conversationId;
			const missing = recent ? before.conversations.filter(item => !item.local && !item.projectOnly && !items.has(item.id) && !hidden.has(item.id)) : [];
			const histories = new Map<string, PromiseSettledResult<ChatGPTHistory>>();
			// A startup head read doesn't establish that a cached tail row is missing.
			const ids = !recentFailed && !retainingCachedTail ? missing.filter(item => item.id !== retained && (pinned || !item.pinned)).map(item => item.id) : [];
			if (retained && !retained.startsWith('local:') && !retained.startsWith('pending:') && !this.outbox?.isDeleted(retained) && retained.length < 1024) {
				const needsHistory = before.uncertain || !this.freshHistory(retained, before.parentId);
				if (!background || this.native || readRecent && needsHistory) { ids.unshift(retained); }
			}
			// Offset pagination can shift as other devices write. Verify omitted
			// rows directly, in bounded batches, before treating them as deleted.
			for (let offset = 0; offset < ids.length && !signal.aborted; offset += 4) {
				const batch = ids.slice(offset, offset + 4);
				const results = await Promise.allSettled(batch.map(id => this.client.history(id, signal)));
				for (const [index, id] of batch.entries()) { histories.set(id, results[index]!); }
				if (results.some(result => result.status === 'rejected' && isChatGPTRateLimit(result.reason))) { break; }
			}
			if (generation !== this.generation || background?.signal.aborted) { return; }
			const deleted = new Set<string>();
			for (const item of missing) {
				const history = histories.get(item.id);
				if (history?.status === 'rejected' && isMissingConversation(history.reason)) {
					this.forgetRemoteConversation(item.id);
					deleted.add(item.id);
				} else if (history?.status !== 'fulfilled' || !history.value.archived) {
					const title = history?.status === 'fulfilled' ? history.value.title : item.title;
					items.set(item.id, { ...item, title, pinned: !pinned && item.pinned === true });
				}
			}
			const history = retained ? histories.get(retained) : undefined;
			if (retained && !deleted.has(retained) && !items.has(retained) && recent && (!this.native || pinned)
				&& history?.status === 'rejected' && isMissingConversation(history.reason)) {
				this.forgetRemoteConversation(retained);
				deleted.add(retained);
			}
			// Changes beyond the refreshed pages can shift the old offset even
			// when the head is unchanged. Keep cached rows visible while the
			// next scroll continues from the last page actually read.
			if (recent) { this.resetRecentPage(recent); }
			const fetchedAt = Date.now();
			if (readRecent) { this.recentFetchedAt = recent && !recentFailed ? fetchedAt : undefined; }
			if (readProjects) { this.projectsFetchedAt = projects.status === 'fulfilled' ? fetchedAt : undefined; }
			if (readPins) { this.pinsFetchedAt = pins.status === 'fulfilled' ? fetchedAt : undefined; }
			const state = this.model.get();
			const currentProjects = (projects.status === 'fulfilled' ? projects.value : undefined) ?? state.projects;
			if (recent || pinned) {
				const projectIds = recent && new Set(currentProjects.map(project => project.id));
				for (const item of state.conversations) {
					const listed = items.get(item.id);
					if (listed?.pinned) {
						// A sparse list refresh can finish after a hover has loaded this metadata.
						const createdAt = listed.createdAt ?? item.createdAt;
						const updatedAt = listed.updatedAt ?? item.updatedAt;
						if (createdAt !== listed.createdAt || updatedAt !== listed.updatedAt) {
							items.set(item.id, { ...listed, createdAt, updatedAt });
						}
					} else if (!listed && projectIds && item.projectOnly && item.projectId && projectIds.has(item.projectId) && !hidden.has(item.id) && !this.outbox?.isDeleted(item.id)) {
						items.set(item.id, item.pinned && pinned ? { ...item, pinned: false } : item);
					}
				}
			}
			const explicitDraft = state.explicitDraftModel;
			const selected = catalog?.models.find(model => model.id === state.model)
				?? (explicitDraft ? undefined : catalog?.models.find(model => model.id === catalog.defaultModel));
			const modelError = catalog && explicitDraft && !selected ? localize('sessions.newChatModel.unavailable', 'The selected model is no longer available.') : '';
			this.updateCatalog({
				connected: true, busy: false, loading: undefined,
				...(catalog ? { models: catalog.models } : {}),
				...(selected ? { model: selected.id, modelPreset: this.resolveModelPreset(selected, state.modelPreset) } : {}),
				conversations: [...items.values()], hasMore: recent?.hasMore ?? state.hasMore,
				historyListFailed: readRecent ? recentFailed : state.historyListFailed,
				projects: currentProjects,
				...(!background ? { error: modelError } : {}),
			});
			const failures = [recent?.failure?.error, ...[conversations, projects, pins].filter(result => result.status === 'rejected').map(result => result.reason)];
			const failure = failures.find(isChatGPTRateLimit) ?? failures.find(error => error !== undefined);
			this.setHistoryFailure('catalog', failure && { error: failure, retry: this.reloadHistory });
			const requested = this.retainedConversation();
			if (!background && requested && requested !== retained && !requested.startsWith('local:')) {
				await this.select(requested);
				return;
			}
			if (retained && deleted.has(retained)) {
				this.setHistoryFailure('conversation', undefined);
				if (state.conversationId === retained) {
					this.newChat();
					if (state.draft && !this.model.get().draft) { this.setDraft(state.draft); }
				} else { this.rememberConversation(undefined); }
				return;
			}
			if (history?.status === 'fulfilled') {
				this.setHistoryFailure('conversation', undefined);
				const value = this.retainNativeHistory(history.value, state.conversationId === history.value.id ? state : undefined);
				if (!background || state.uncertain || state.parentId !== value.parentId || state.title !== value.title
					|| state.olderCursor !== value.olderCursor || !equals(state.messages, value.messages)) {
					this.restoreHistory(value, !!background);
					this.rememberConversation(value.id);
				} else {
					this.recordValidatedHistory(value);
				}
				if (conversations.status === 'rejected' && !items.has(value.id) && !value.archived) { this.rememberHistory(value); }
				await this.refreshCachedNativeImages(history.value, signal);
			} else if (history?.status === 'rejected') {
				this.setHistoryFailure('conversation', { error: history.reason, retry: this.reloadHistory });
			}
		} catch (error) {
			if (generation === this.generation && !background) {
				const authenticationFailed = error instanceof ChatGPTAuthenticationError || (error instanceof ChatGPTRequestError && error.status === 401);
				this.update({ busy: false, loading: undefined, ...(authenticationFailed ? { error: this.errorText(error), connected: false } : {}) });
				if (!authenticationFailed) { this.setHistoryFailure('catalog', { error, retry: this.reloadHistory }); }
			}
		}
	}

	private async readRecentPages(signal: AbortSignal, headOnly: boolean): Promise<Awaited<ReturnType<ChatGPTClient['conversations']>> & { failure?: { error: unknown; }; }> {
		let page = await this.client.conversations(0, signal);
		if (headOnly) return page;
		const depth = Math.max(this.recentOffset, this.model.get().conversations.filter(item => !item.local && !item.pinned && !item.projectOnly).length);
		const items = [...page.items];
		while (page.hasMore && page.nextOffset < depth) {
			try { page = await this.client.conversations(page.nextOffset, signal); }
			catch (error) {
				// Keep the pages read so far and let the next refresh check the unread tail.
				return { ...page, items, failure: { error } };
			}
			items.push(...page.items);
		}
		return { ...page, items };
	}

	private resetRecentPage(page: { items: readonly ChatGPTConversation[]; nextOffset: number; }): void {
		this.recentOffset = page.nextOffset;
		this.recentIds.clear();
		for (const item of page.items) { this.recentIds.add(item.id); }
	}

	public newChat(options?: { readonly clearDraft: boolean; }): void {
		if (this.isDisposed || this.model.get().sending || this.model.get().managing || this.voiceStopping) { return; }
		if (this.voiceController) { void this.endVoice(true).then(() => this.newChat(options)); return; }
		this.pendingVoiceHistory.delete(this.draftKey());
		if (options?.clearDraft) {
			this.pendingVoiceHistory.delete(this.newConversationId);
			this.forgetDraft(this.newConversationId);
		} else if (this.newDraftCreationKind) {
			this.newDraftCreationKind = undefined;
			this.rememberNewDraft(this.newConversationId, this.readDraft(this.newConversationId)?.text ?? '');
		}
		this.openNewChat();
	}

	public async selectDraft(id: string, signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted();
		if (this.isDisposed || this.model.get().sending || this.model.get().managing) return;
		await this.endVoice(true);
		signal?.throwIfAborted();
		if (this.isDisposed || this.model.get().sending || this.model.get().managing) return;
		this.openNewChat(id);
	}

	private openNewChat(draftId = this.newConversationId): void {
		const models = this.model.get().models;
		this.operation?.abort();
		this.refreshOperation?.abort();
		this.generation++;
		this.draftRevision++;
		this.taskWatchers.clear();
		const draft = this.readDraft(draftId);
		const selected = models.find(model => model.id === draft?.selection?.model);
		const selection = selected ? { model: selected.id, modelPreset: this.resolveModelPreset(selected, draft?.selection?.modelPreset) } : draft?.selection;
		this.update({ linkedTasks: [], localConversationId: draftId, draft: draft?.text ?? '', attachments: draft?.attachments ?? [], conversationId: undefined, title: 'ChatGPT', messages: [], parentId: crypto.randomUUID(), error: '', busy: false, loading: undefined, uncertain: false, stopped: false, models, ...selection });
		this.setHistoryFailure('conversation', undefined);
		this.rememberConversation(undefined);
		// New may interrupt the first catalog while its native auth owner is still
		// becoming ready. The new entry must retain a live initialization attempt.
		this.initialize();
	}

	public async select(id: string, accountScope?: string): Promise<void> {
		if (this.isDisposed || this.model.get().sending || this.model.get().managing || this.outbox?.isDeleted(id)) { return; }
		const account = this.management;
		const previousGeneration = this.generation;
		if (accountScope !== undefined) {
			const scope = await this.transport.getCacheScope();
			if (account !== this.management || scope !== accountScope || this.isDisposed || previousGeneration !== this.generation) throw canceled();
		}
		await this.endVoice(true);
		if (this.isDisposed || account !== this.management || this.model.get().sending || this.model.get().managing) { return; }
		if (accountScope !== undefined) {
			// Direct links can arrive before the sidebar has restored this account's catalog.
			if (this.cacheScope !== accountScope) this.restoreCatalog(accountScope);
		}
		if (this.outbox?.isDeleted(id)) return;
		const current = this.model.get();
		for (const [localId, pending] of this.pendingVoiceHistory) {
			if (pending.id === id) {
				if (current.networkAvailable && !current.busy) { await this.saveVoiceHistory(id, pending.messageId, localId, true); }
				return;
			}
		}
		if (id.startsWith('pending:')) {
			const entry = this.outbox?.creation(id.slice('pending:'.length));
			if (entry && !entry.cancelled) {
				if (current.connected || current.loading?.kind !== 'history') {
					this.cancelReads();
					this.update({ busy: false, loading: undefined });
				}
				this.restorePendingCreation(entry);
			}
			return;
		}
		if (id.startsWith('local:')) {
			this.cancelReads();
			this.restoreLocalConversation(id);
			return;
		}
		const pending = this.conversationRead;
		if (pending?.id === id && pending.generation === this.generation) { return pending.promise; }

		const listed = current.conversations.some(item => item.id === id);
		const alreadySelected = current.conversationId === id;
		if (alreadySelected && current.connected && !current.uncertain && current.loading?.kind !== 'conversation' && this.freshHistory(id, current.parentId)) return;

		const timeline = this.remoteTimeline ?? (current.connected ? this.timeline : undefined);
		const saved = listed || alreadySelected || accountScope !== undefined ? timeline?.read(id) : undefined;
		if (accountScope === undefined && !current.connected && current.loading?.kind === 'history' && listed) {
			// Keep the initial refresh running when opening an already listed chat.
			if (!alreadySelected) this.restoreCachedTimeline(id, saved);
			this.rememberConversation(id);
			return;
		}

		const validation = saved?.history && current.connected && (!alreadySelected || !current.uncertain)
			? this.freshHistory(id, saved.history.parentId) : undefined;
		if (saved?.history && (validation || !current.networkAvailable)) {
			this.cancelReads();
			if (!alreadySelected) this.restoreCachedTimeline(id, saved, validation);
			this.update({ busy: false, loading: undefined, error: '', uncertain: !validation });
			return;
		}
		if (!current.networkAvailable) { return; }

		if (!alreadySelected) this.restoreCachedTimeline(id, saved);
		const { signal, generation } = this.beginOperation();
		const promise = this.validateConversation(id, signal, generation);
		const read = this.conversationRead = { id, generation, promise };
		try { await promise; }
		finally { if (this.conversationRead === read) this.conversationRead = undefined; }
	}

	private async validateConversation(id: string, signal: AbortSignal, generation: number): Promise<void> {
		const state = this.model.get();
		this.update({
			busy: true, loading: { kind: 'conversation', id }, error: '',
			uncertain: state.conversationId === id || state.uncertain,
		});
		try {
			const history = await this.client.history(id, signal);
			if (generation !== this.generation) { return; }
			this.restoreHistory(history);
			this.rememberConversation(id);
			this.setHistoryFailure('conversation', undefined);
			await this.refreshCachedNativeImages(history, signal);
		} catch (error) {
			if (generation === this.generation) {
				this.update({
					busy: false,
					loading: undefined,
				});
				this.setHistoryFailure('conversation', { error, retry: () => this.select(id) });
			}
		}
	}

	public async loadOlderHistory(): Promise<void> {
		const state = this.model.get();
		const { conversationId, olderCursor } = state;
		if (!this.native || !conversationId || !olderCursor || state.busy || state.sending || !state.networkAvailable
			|| this.olderRead && !this.olderRead.signal.aborted) return;
		const read = this.olderRead = new AbortController();
		this.update({ readingOlderHistory: true });
		const connection = this.historyConnection.signal;
		const signal = AbortSignal.any([read.signal, connection, AbortSignal.timeout(30_000)]);
		try {
			const page = await this.client.olderHistory(conversationId, olderCursor, signal);
			signal.throwIfAborted();
			const current = this.model.get();
			if (current.conversationId !== conversationId || current.olderCursor !== olderCursor) return;
			const ids = new Set(current.messages.map(message => message.id));
			const messages = [...page.messages.filter(message => !ids.has(message.id)), ...current.messages];
			this.persistHistory({ id: conversationId, title: current.title, parentId: current.parentId, messages, olderCursor: page.olderCursor });
			this.update({ messages, olderCursor: page.olderCursor });
			this.setHistoryFailure('conversation', undefined);
		} catch (error) {
			if (!read.signal.aborted && !connection.aborted) {
				this.setHistoryFailure('conversation', { error, retry: () => this.loadOlderHistory() });
			}
		} finally {
			if (this.olderRead === read) {
				this.olderRead = undefined;
				this.update({ readingOlderHistory: false });
			}
		}
	}

	/** Retain the loaded prefix only when the new tail belongs to the same branch. */
	private retainNativeHistory(history: ChatGPTHistory, saved: Pick<ChatGPTHistory, 'messages' | 'olderCursor'> | undefined): ChatGPTHistory {
		if (!this.native || !history.olderCursor || !saved) return history;
		const prefixLength = saved.messages.findIndex(message => message.id === history.messages[0]?.id);
		if (prefixLength <= 0) return history;
		return { ...history, messages: [...saved.messages.slice(0, prefixLength), ...history.messages], olderCursor: saved.olderCursor };
	}

	/** Recover image metadata for cached messages that predate the current native decoder. */
	private async refreshCachedNativeImages(history: ChatGPTHistory, signal: AbortSignal): Promise<void> {
		if (!this.native || !history.olderCursor || signal.aborted) return;
		const { id, parentId } = history;
		const state = this.model.get();
		if (state.conversationId !== id || state.parentId !== parentId) return;
		const prefixLength = state.messages.findIndex(message => message.id === history.messages[0]?.id);
		if (prefixLength <= 0) return;

		const stale = new Map<string, ChatGPTMessage>();
		for (const message of state.messages.slice(0, prefixLength)) {
			if (message.role === 'assistant' && !message.activity && message.asyncImagesDecoded !== true && hasChatGPTAsyncImages(message.text)) {
				stale.set(message.id, message);
			}
		}
		if (!stale.size) return;

		const refreshed = new Map<ChatGPTMessage, ChatGPTMessage>();
		const seenCursors = new Set<string>();
		const pageSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
		try {
			let cursor: string | undefined = history.olderCursor;
			while (cursor && stale.size && !seenCursors.has(cursor)) {
				seenCursors.add(cursor);
				const page = await this.client.olderHistory(id, cursor, pageSignal);
				for (const message of page.messages) {
					const cached = stale.get(message.id);
					if (!cached || cached.text !== message.text || !message.asyncImagesDecoded) continue;
					refreshed.set(cached, { ...cached, imageGroups: message.imageGroups, asyncImagesDecoded: true });
					stale.delete(message.id);
				}
				cursor = page.olderCursor;
			}
		} catch {
			// A failed older-page read leaves the remaining cached messages available for a later retry.
		}

		const current = this.model.get();
		if (signal.aborted || !refreshed.size || current.conversationId !== id || current.parentId !== parentId
			|| current.sending || current.voice !== 'idle') return;
		const messages = current.messages.map(message => refreshed.get(message) ?? message);
		if (messages.every((message, index) => message === current.messages[index])) return;
		this.persistHistory({ id, parentId, title: current.title, messages, olderCursor: current.olderCursor });
		this.update({ messages });
	}

	private restoreHistory(history: ChatGPTHistory, preserveModel = false, preserveLoading = false): void {
		const state = this.model.get();
		const timeline = this.timelineFor(history.id);
		const scoped = timeline.read(history.id);
		// The successful history read authorizes migration of legacy task references.
		const legacy = !scoped && timeline !== this.timeline ? this.timeline.read(history.id) : undefined;
		const saved = scoped ?? legacy;
		history = this.retainNativeHistory(history, saved?.history);
		const localId = this.localIdsByRemoteId.get(history.id) ?? saved?.localId ?? crypto.randomUUID();
		const sameConversation = state.localConversationId === localId && (state.conversationId === history.id || !state.conversationId);
		// Revalidating a cached conversation can return fresh objects for the same
		// messages. Keep their identity so the adapter can reuse its decoded transcript.
		const messages = sameConversation && equals(state.messages, history.messages) ? state.messages : history.messages;
		this.bindConversation(history.id, localId);
		const cached = scoped?.history;
		if (scoped?.localId !== localId || cached?.title !== history.title || cached.parentId !== history.parentId
			|| cached.olderCursor !== history.olderCursor || !equals(cached.messages, messages)) {
			this.persistHistory(history, saved?.tasks ?? []);
		} else {
			this.publishWriting(history);
		}
		this.recordValidatedHistory(history);
		if (legacy) { this.timeline.remove(history.id); }
		const draft = this.readDraft(localId);
		this.update({
			linkedTasks: sameConversation ? state.linkedTasks : saved?.tasks ?? [], localConversationId: localId, draft: draft?.text ?? '', attachments: draft?.attachments ?? [], conversationId: history.id, title: history.title, messages, parentId: history.parentId, olderCursor: history.olderCursor,
			...(!preserveModel ? this.historyModel(history) : {}),
			...(!preserveLoading ? { busy: false, loading: undefined } : {}),
			uncertain: false, stopped: false,
		});
		if (!sameConversation) { this.watchLinkedTasks(); }
	}

	private historyModel(history: Pick<ChatGPTHistory, 'model' | 'thinkingEffort'>): Pick<ChatGPTState, 'model' | 'modelPreset'> {
		const state = this.model.get();
		const selected = state.models.find(model => history.model !== undefined && model.modelIds.includes(history.model)) ?? state.models.find(model => model.id === state.model);
		const preset = selected?.presets.find(preset => preset.model === history.model && preset.thinkingEffort === history.thinkingEffort)
			?? selected?.presets.find(preset => preset.model === history.model && preset.thinkingEffort === undefined)
			?? selected?.presets.find(preset => preset.model === history.model);
		return { model: selected?.id ?? state.model, modelPreset: preset?.id ?? this.resolveModelPreset(selected, state.modelPreset) };
	}

	/** An accepted turn already supplies its canonical title and ID; do not refetch every recent chat. */
	private rememberHistory(history: Pick<ChatGPTHistory, 'id' | 'title'>, { acceptedAt, projectId }: { acceptedAt?: number; projectId?: string; } = {}): void {
		if (this.outbox?.isDeleted(history.id)) { return; }
		const state = this.model.get();
		const previous = state.conversations.find(item => item.id === history.id);
		if (!previous?.projectOnly && !this.recentIds.has(history.id)) { this.recentIds.add(history.id); this.recentOffset++; }
		const entry = {
			...previous, id: history.id, title: history.title,
			createdAt: previous ? previous.createdAt : acceptedAt,
			updatedAt: acceptedAt ?? previous?.updatedAt,
			projectId: projectId ?? previous?.projectId,
		};
		const projectHistory = projectId ? new Map(state.projectHistory) : undefined;
		if (projectId) projectHistory?.delete(projectId);
		this.updateCatalog({
			...(projectHistory ? { projectHistory } : {}),
			conversations: [entry, ...state.conversations.filter(item => item.id !== history.id)],
		});
	}

	private async assignNewConversationToProject(id: string, target: Pick<ChatGPTDraftTarget, 'projectId' | 'ashProjectId'> | undefined, signal: AbortSignal): Promise<{ projectId?: string; error?: string; } | undefined> {
		try {
			if (target?.ashProjectId) {
				const reference = chatGPTProjectConversationId(this.cacheScope, id);
				const projects = this.instantiation?.getOptional(IProjectService);
				if (!reference || !projects) throw new Error(localize({ bundle: 'ash', key: 'projects.requestFailed' }, 'Could not access projects. Check the connection and try again.'));
				signal.throwIfAborted();
				await projects.moveExternalConversation(reference, undefined, target.ashProjectId);
			} else if (target?.projectId) {
				await this.client.updateConversation(id, { gizmo_id: target.projectId }, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
				return { projectId: target.projectId };
			}
			return undefined;
		} catch (error) {
			return { error: localize('sessions.chatgpt.newProjectMoveFailed', 'The message was sent, but the conversation could not be added to the project: {0}', this.errorText(error)) };
		}
	}

	public async loadMore(): Promise<void> {
		const state = this.model.get();
		if (!state.connected || !state.networkAvailable || state.busy || state.sending || state.managing || !state.hasMore) { return; }
		const { signal, generation } = this.beginOperation();
		this.update({ busy: true, loading: { kind: 'history' } });
		try {
			const result = await this.client.conversations(this.recentOffset, signal);
			if (generation !== this.generation) { return; }
			const items = new Map(this.model.get().conversations.filter(item => !item.local).map(item => [item.id, item]));
			for (const item of result.items) {
				const previous = items.get(item.id);
				items.set(item.id, {
					...item, pinned: item.pinned || previous?.pinned === true,
					createdAt: item.createdAt ?? previous?.createdAt,
					updatedAt: item.updatedAt ?? previous?.updatedAt,
				});
			}
			const hidden = await this.reconcilePendingCreations(items, signal);
			if (generation !== this.generation) { return; }
			for (const item of this.model.get().conversations) {
				if (item.projectOnly && !items.has(item.id) && !this.outbox?.isDeleted(item.id)) items.set(item.id, item);
			}
			for (const id of hidden) { items.delete(id); }
			this.recentOffset = result.nextOffset;
			for (const item of result.items) { this.recentIds.add(item.id); }
			const ordered = [...this.recentIds].flatMap(id => {
				const item = items.get(id);
				items.delete(id);
				return item ? [item] : [];
			});
			this.updateCatalog({
				conversations: [...ordered, ...items.values()],
				hasMore: result.hasMore, busy: false, loading: undefined, historyListFailed: false,
			});
			this.setHistoryFailure('recentPage', undefined);
		} catch (error) {
			if (generation === this.generation) {
				this.update({
					busy: false,
					loading: undefined,
					historyListFailed: true,
				});
				this.setHistoryFailure('recentPage', { error, retry: () => this.loadMore() });
			}
		}
	}

	public async messageVersions(conversationId: string, messageId: string): Promise<readonly ChatGPTMessageVersion[]> {
		const state = this.model.get();
		if (this.isDisposed || !state.connected || !state.networkAvailable || state.conversationId !== conversationId || state.uncertain) return [];
		return this.client.messageVersions(conversationId, messageId, state.parentId, AbortSignal.any([this.management.signal, AbortSignal.timeout(15_000)]));
	}

	public async selectMessageVersion(conversationId: string, messageId: string, expectedHead: string, head: string): Promise<void> {
		const state = this.model.get();
		if (state.conversationId !== conversationId || state.parentId !== expectedHead || state.uncertain || !state.networkAvailable) return;
		await this.manage(conversationId, async signal => {
			const versions = await this.client.messageVersions(conversationId, messageId, expectedHead, signal);
			if (!versions.some(version => !version.selected && version.head === head)) return;
			this.olderRead?.abort();
			this.historyValidations.delete(conversationId);
			this.update({ uncertain: true });
			await this.client.selectMessageVersion(conversationId, head, signal);
			const history = await this.client.history(conversationId, signal);
			signal.throwIfAborted();
			this.restoreHistory(history, true);
		});
	}

	public async editMessage(conversationId: string, messageId: string, text: string, replacementId: string): Promise<void> {
		const state = this.model.get();
		const preset = state.models.find(model => model.id === state.model)?.presets.find(preset => preset.id === state.modelPreset);
		if (this.isDisposed || this.stream || state.conversationId !== conversationId || !preset
			|| !state.connected || !state.networkAvailable || state.busy || state.managing || state.uncertain || state.voice !== 'idle'
			|| !state.messages.some(message => message.id === messageId && message.role === 'user' && typeof message.editableText === 'string')
			|| !text.trim() || !isUuid(replacementId)) {
			throw new Error(localize('sessions.chatgpt.editUnavailable', 'This ChatGPT message is unavailable for editing.'));
		}
		this.refreshOperation?.abort();
		this.olderRead?.abort();
		const stream: ChatGPTReplyStream = { controller: new AbortController(), kind: 'edit', submitted: false };
		this.stream = stream;
		const { signal } = stream.controller;
		this.update({ sending: true, stopped: false, error: '' });
		try {
			const { parentId, files, creationKind } = await this.client.prepareMessageEdit(conversationId, messageId, state.parentId, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
			signal.throwIfAborted();
			const projectId = this.conversationProjectId(state, conversationId);
			const request = { text: chatGPTRequestText(text, creationKind), model: preset.model, thinkingEffort: preset.thinkingEffort, conversationId, projectId, parentId, messageId: replacementId, files };
			for await (const event of this.replyBackend.streamReply(request, signal, async () => { stream.submitted = true; })) {
				if (event.conversationId && event.conversationId !== conversationId) {
					throw new Error(localize('sessions.chatgpt.editUnconfirmed', 'Reload the conversation to check whether ChatGPT accepted the edit.'));
				}
				if (event.message?.role === 'assistant' && !event.message.activity) stream.replyId = event.message.id;
			}
			signal.throwIfAborted();
			const history = await this.client.confirmMessageEdit(conversationId, replacementId, state.parentId, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
			signal.throwIfAborted();
			// Leave the old transcript in place until the server identifies the new branch.
			// The independent composer draft belongs to the conversation, not to either branch.
			this.restoreHistory(history, true);
			this.rememberHistory(history, { acceptedAt: Date.now() });
			this.setHistoryFailure('conversation', undefined);
		} catch (error) {
			if (this.stream !== stream) throw canceled();
			if (stream.submitted && !(error instanceof ChatReplyError && error.outcome === 'rejected')) {
				this.historyValidations.delete(conversationId);
				this.update({ uncertain: true });
			}
			if (signal.aborted) throw canceled();
			if (error instanceof ChatReplyError && error.disconnected || error instanceof ChatGPTAuthenticationError) {
				this.update({ connected: false });
			}
			throw error;
		} finally {
			await this.stopping;
			if (this.stream === stream) {
				this.stream = undefined;
				this.update({ sending: false });
			}
		}
	}

	public send(): Promise<void> { return this.sendMessage(); }

	public async sendProjectMessage(submission: ChatGPTProjectSubmission, signal?: AbortSignal): Promise<string> {
		const { draftId, projectId, scope, text, files, model, preset } = submission;
		const account = this.management.signal;
		const validate = () => {
			account.throwIfAborted();
			signal?.throwIfAborted();
			const current = this.model.get();
			if (this.isDisposed || current.catalogScope !== scope || !current.projects.some(project => project.id === projectId)
				|| !current.connected || !current.networkAvailable || current.busy || current.sending || current.managing || current.voice !== 'idle') {
				throw new Error(localize('sessions.chatgpt.projectSendUnavailable', 'Could not start a chat in this project. Check your connection and try again.'));
			}
			const family = current.models.find(entry => entry.id === model);
			const modelPreset = preset === undefined ? family?.defaultPreset : family?.presets.find(entry => entry.id === preset)?.id;
			if (!modelPreset) throw new Error(localize('sessions.newChatModel.unavailable', 'The selected model is no longer available.'));
			return { current, modelPreset };
		};
		validate();
		if (!text.trim() && !files.length) throw canceled();
		if (!canAttachChatGPTFiles(files)) throw new Error(chatGPTAttachmentLimitMessage());
		const uploads = new AbortController();
		const uploadSignal = AbortSignal.any([account, uploads.signal, AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
		const uploaded = await Promise.all(files.map(file => this.client.upload(file, uploadSignal))).finally(() => uploads.abort());
		const { current: previous, modelPreset } = validate();

		// Only a submission takes over the reply service. The ordinary New draft retains its own identity.
		this.cancelReads();
		this.taskWatchers.clear();
		const submissionState = this.projectSubmission = { previousDraft: previous.draft };
		this.drafts.set(draftId, { text, attachments: [], target: { projectId } });
		this.update({
			localConversationId: draftId, conversationId: undefined, branch: undefined, parentId: crypto.randomUUID(),
			title: 'ChatGPT', messages: [], linkedTasks: [], draft: text, attachments: [], model, modelPreset,
			uncertain: false, stopped: false, loading: undefined, error: ''
		});
		try {
			await this.sendMessage(uploaded);
		} finally {
			if (this.projectSubmission === submissionState) this.projectSubmission = undefined;
		}
		account.throwIfAborted();
		const result = this.model.get();
		if (result.localConversationId !== draftId) throw canceled();
		if (result.conversationId) {
			if (previous.branch) { this.forgetDraft(previous.localConversationId); }
			return result.conversationId;
		}

		// A rejected first send keeps the project draft in its composer and restores the prior chat.
		this.forgetDraft(draftId);
		const { conversationId, branch, localConversationId, parentId, title, messages, linkedTasks, draft, attachments,
			olderCursor, uncertain, stopped, error } = previous;
		this.update({
			conversationId, branch, localConversationId, parentId, title, messages, linkedTasks, draft, attachments,
			olderCursor, uncertain, stopped, error, model: previous.model, modelPreset: previous.modelPreset
		});
		this.watchLinkedTasks();
		if (result.stopped && !result.uncertain) throw canceled();
		throw new ChatReplyError(result.error || localize('sessions.chatgpt.projectSendUnconfirmed', 'ChatGPT did not confirm a new conversation. Check your recent chats before starting another conversation.'),
			result.error && !result.uncertain ? 'rejected' : 'uncertain', false, {});
	}

	private async sendMessage(projectFiles?: ChatReplyRequest['files']): Promise<void> {
		const state = this.model.get();
		const text = state.draft.trim();
		if (this.isDisposed || state.pendingCreation || state.busy || state.sending || state.managing || state.voice !== 'idle') return;
		this.refreshOperation?.abort();
		const preset = state.models.find(model => model.id === state.model)?.presets.find(preset => preset.id === state.modelPreset);
		const target = isChatGPTNewDraft(state) ? state.draftTarget : undefined;
		const projectId = target?.projectId ?? this.conversationProjectId(state, state.conversationId);
		const creationKind = isChatGPTNewDraft(state) ? state.draftCreationKind : undefined;
		const creation = !projectFiles && canQueueChatGPTCreation(state) ? {
			localId: state.localConversationId, text, messageId: crypto.randomUUID(), parentId: state.parentId,
			model: preset?.model, thinkingEffort: preset?.thinkingEffort, projectId: target?.projectId, ashProjectId: target?.ashProjectId, creationKind,
		} : undefined;
		if (creation && (!state.connected || !state.networkAvailable)) { await this.queueCreation(creation); return; }
		const files = projectFiles ?? state.attachments.flatMap(attachment => attachment.file ? [attachment.file] : []);
		if (!preset || !state.connected || !state.networkAvailable || state.uncertain || (!text && !files.length) || state.attachments.some(attachment => attachment.status !== 'ready') || !state.model) { return; }
		if (state.conversationId) this.historyValidations.delete(state.conversationId);
		const stream: ChatGPTReplyStream = { controller: new AbortController(), kind: 'draft', submitted: false };
		this.stream = stream;
		const { controller } = stream;
		const messageId = creation?.messageId ?? crypto.randomUUID();
		const draftKey = this.draftKey();
		let acknowledged = false;
		let projectMove: { readonly id: string; readonly result: ReturnType<ChatGPTService['assignNewConversationToProject']>; } | undefined;
		this.update({ sending: true, stopped: false, error: '', messages: [...state.messages, { id: messageId, role: 'user', text, resources: files.map(file => ({ uri: `file-service://${file.id}`, name: file.name, kind: file.mimeType.startsWith('image/') ? 'image' : 'document', mimeType: file.mimeType })) }] });
		try {
			for await (const event of this.replyBackend.streamReply({
				text: chatGPTRequestText(text, creationKind), model: preset.model, thinkingEffort: preset.thinkingEffort, parentId: state.parentId,
				conversationId: state.conversationId, branch: state.branch, projectId, messageId, files,
			}, controller.signal, async () => { stream.submitted = true; })) {
				if (this.isDisposed || this.stream !== stream) { return; }
				if (state.branch && !acknowledged) {
					// The preview stays a draft until the server identifies the separate conversation.
					if (!event.conversationId) { continue; }
					if (event.conversationId === state.branch.conversationId) { break; }
					this.createdFork.fire({ id: event.conversationId, parentId: state.branch.conversationId });
				}
				if (!acknowledged) {
					acknowledged = true;
					this.forgetDraft(draftKey);
					this.update({ draft: '', attachments: [] });
				}
				if (event.conversationId) {
					this.bindConversation(event.conversationId, draftKey);
					if (!state.conversationId) this.bindLocalTimeline(draftKey, event.conversationId);
				}
				const current = this.model.get();
				let messages = current.messages;
				if (event.message) {
					const message = event.message;
					stream.replyId = message.role === 'assistant' ? message.id : undefined;
					const index = messages.findIndex(item => item.id === message.id);
					// A later stream snapshot may omit the time already sent for this message.
					messages = index < 0 ? [...messages, message] : messages.map((item, i) => i === index
						? { ...message, timestamp: message.timestamp ?? item.timestamp }
						: item);
				}
				this.update({ messages, conversationId: event.conversationId ?? current.conversationId, parentId: event.message?.id ?? current.parentId });
				if (event.conversationId) { this.rememberConversation(event.conversationId); }
				if (event.conversationId && (target?.projectId || target?.ashProjectId) && !projectMove) {
					// The conversation can be organized as soon as the server assigns its ID.
					// Keep consuming reply frames while the independent catalog write runs.
					projectMove = {
						id: event.conversationId,
						result: this.assignNewConversationToProject(event.conversationId, target, this.management.signal),
					};
				}
			}
			if (state.branch && !acknowledged) {
				throw new ChatReplyError(localize('sessions.chatgpt.forkUnconfirmed', 'ChatGPT did not confirm the new branch. Check recent chats before sending again.'), 'uncertain', false, {});
			}
			this.forgetDraft(draftKey);
			this.update({ draft: '', attachments: [] });
			const current = this.model.get();
			const currentId = current.conversationId;
			if (currentId && !controller.signal.aborted && this.stream === stream) {
				this.persistHistory({ id: currentId, title: current.title, parentId: current.parentId, messages: current.messages, olderCursor: current.olderCursor });
				this.rememberHistory({ id: currentId, title: current.title }, { acceptedAt: Date.now(), projectId: state.branch?.projectId });
				try {
					const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
					const history = this.retainNativeHistory(await this.client.history(currentId, signal), this.timelineFor(currentId).read(currentId)?.history);
					if (this.stream !== stream || controller.signal.aborted) { return; }
					this.persistHistory(history);
					this.recordValidatedHistory(history);
					this.update({ title: history.title, parentId: history.parentId, messages: history.messages, olderCursor: history.olderCursor });
					this.rememberHistory(history);
					this.setHistoryFailure('conversation', undefined);
				} catch (error) {
					// The reply is already accepted and saved. Retry validation on the next explicit read.
					if (!controller.signal.aborted && !isChatGPTRateLimit(error)) {
						this.setHistoryFailure('conversation', { error, retry: this.reloadHistory });
					}
				}
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				if (creation && !stream.submitted && error instanceof ChatReplyError && error.outcome === 'uncertain') {
					await this.queueCreation(creation);
					return;
				}
				const rejected = error instanceof ChatReplyError && error.outcome === 'rejected' || projectFiles !== undefined && !stream.submitted;
				this.update({
					error: this.errorText(error), uncertain: !rejected,
					...(rejected || state.branch && !acknowledged ? { messages: state.messages, parentId: state.parentId } : {}),
					...(error instanceof ChatReplyError && error.disconnected ? { connected: false } : {}),
				});
			}
		} finally {
			// Keep this turn's controls locked until its remote stop settles; a delayed stop
			// must not overlap a new send in the same conversation.
			await this.stopping;
			const move = await projectMove?.result;
			if (this.stream === stream) {
				const current = this.model.get();
				if (projectMove && move?.projectId) this.rememberHistory({ id: projectMove.id, title: current.title }, { projectId: move.projectId });
				this.stream = undefined;
				this.update({
					sending: false,
					// A cancelled preparation did not create a user message. Remove its optimistic
					// copy so an empty draft can still send its creation intent on retry.
					...(!acknowledged && controller.signal.aborted && (state.branch || !stream.submitted) ? { messages: state.messages, parentId: state.parentId } : {}),
					...(move?.error && !current.error ? { error: move.error } : {}),
				});
			}
		}
	}

	private conversationProjectId(state: ChatGPTState, conversationId: string | undefined): string | undefined {
		const projectId = state.conversations.find(conversation => conversation.id === conversationId)?.projectId;
		return state.projects.some(project => project.id === projectId) ? projectId : undefined;
	}

	public async stop(): Promise<void> {
		const stream = this.stream;
		if (!stream || this.stopping) { return; }
		const state = this.model.get();
		this.stopping = Promise.resolve().then(async () => {
			try {
				if (state.conversationId && stream.replyId) {
					await this.replyBackend.stopReply(state.conversationId, stream.replyId, AbortSignal.timeout(10_000));
					if (this.stream === stream) this.update({ stopped: true });
				} else if (this.stream === stream && stream.submitted) {
					this.update({ uncertain: true, error: localize('sessions.chatgpt.stopUnconfirmed', 'The request was interrupted before ChatGPT confirmed this reply. Reload the conversation or check recent conversations before sending it again.') });
				} else if (this.stream === stream) {
					this.update({ stopped: true });
				}
			} catch (error) {
				if (this.stream === stream) this.update({ uncertain: true, error: this.errorText(error) });
			}
		});
		// Cancellation must reach preparation and verification before any remote stop I/O.
		// Otherwise finishing verification while stop is pending could still send the draft.
		stream.controller.abort();
		try { await this.stopping; }
		finally { this.stopping = undefined; }
	}

	private readonly reloadHistory = () => this.reload();

	private setHistoryFailure(read: HistoryRead, failure: HistoryFailure | undefined): void {
		if (failure) {
			if (!this.model.get().networkAvailable) { return; }
			this.historyFailures.set(read, failure);
		} else {
			this.historyFailures.delete(read);
		}
		this.updateHistoryNotice();
	}

	public setHistoryNotificationsVisible(visible: boolean): void {
		if (this.historyNotificationsVisible === visible) return;
		this.historyNotificationsVisible = visible;
		this.updateHistoryNotice();
	}

	private updateHistoryNotice(): void {
		if (!this.historyNotificationsVisible) { this.closeHistoryNotice(); return; }
		const failures = [...this.historyFailures.values()];
		const notice = !this.model.get().networkAvailable ? 'offline'
			: failures.some(({ error }) => isChatGPTRateLimit(error)) ? 'limited'
				: failures.length ? 'failed' : undefined;
		if (this.historyNotice === notice) { return; }
		if (!notice) { this.closeHistoryNotice(); return; }
		this.historyNotice = notice;
		const message = notice === 'offline'
			? localize('sessions.chatgpt.historyOffline', 'ChatGPT is offline. Previously loaded chats are still available.')
			: notice === 'limited'
				? localize('sessions.chatgpt.historyRateLimited', 'ChatGPT is temporarily limiting history requests. Try again later.')
				: localize('sessions.chatgpt.historySyncFailed', 'Could not sync ChatGPT history. Previously loaded chats are still available.');
		const severity = notice === 'offline' ? Severity.Info : Severity.Warning;
		const actions: INotificationActions | undefined = notice === 'offline' ? undefined : {
			primary: [{
				id: 'sessions.chatgpt.retryHistory', label: localize('sessions.chatgpt.retryHistory', 'Retry'), tooltip: '', enabled: true, keepOpen: true,
				run: () => this.retryHistory(),
			}],
		};
		if (this.historyNotification) {
			this.historyNotification.updateMessage(message);
			this.historyNotification.updateSeverity(severity);
			this.historyNotification.updateActions(actions);
			return;
		}
		const handle = this.historyNotification = this.notifications.notify({ message, severity, actions });
		this.historyNoticeClose.value = handle.onDidClose(() => { this.historyNotification = undefined; });
	}

	private closeHistoryNotice(): void {
		this.historyNotice = undefined;
		this.historyNoticeClose.clear();
		this.historyNotification?.close();
		this.historyNotification = undefined;
	}

	private async retryHistory(): Promise<void> {
		if (this.isDisposed || this.retryingHistory || !this.model.get().networkAvailable) { return; }
		const account = this.management.signal;
		this.retryingHistory = true;
		try {
			for (const retry of new Set([...this.historyFailures.values()].map(failure => failure.retry))) {
				if (account.aborted || !this.model.get().networkAvailable) { break; }
				await retry();
			}
		} finally { this.retryingHistory = false; }
	}

	private errorText(error: unknown): string {
		return error instanceof Error ? error.message : localize('sessions.chatgpt.connectionFailed', 'Could not connect to ChatGPT.');
	}

}

export class ChatGPTNativeService extends ChatGPTService {
	constructor(
		@IChatGPTNativeTransport transport: IChatGPTTransport,
		@IStorageService storage: IStorageService,
		@ILifecycleService lifecycle: ILifecycleService,
		@INotificationService notifications: INotificationService,
		@IArtifactCatalogService artifactCatalog: IArtifactCatalogService,
		@IDocsService docs: IDocsService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super(transport, storage, lifecycle, notifications, artifactCatalog, docs, instantiation);
	}
}
