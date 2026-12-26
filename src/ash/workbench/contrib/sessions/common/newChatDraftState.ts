import { isRecord } from '../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { validateOpenAgentsWindow } from '../../../../platform/native/common/nativeHost.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { isChatCreationKind, type ChatCreationKind, type IActiveSessionThread } from '../../../services/sessions/common/session.js';
import type { IChatComposerDraft } from '../../../services/chat/common/chatContextService.js';
import { isTaskSlashCommandName, type TaskSlashCommandName } from '../../../services/chat/common/chatService.js';
import { hasSessionDraftContent, type SessionDraftInput } from './savedSessionDrafts.js';

type InputAttachments = SessionDraftInput['contexts'];

/** Attachment snapshots have their own storage lifetime, independent of edits to text. */
export function serializeUntitledInputState(value: SessionDraftInput | undefined): string {
	return JSON.stringify(value ? { text: value.text, contexts: [] } : null);
}

/** The owning draft store validates the complete state after joining its attachment payload. */
export function deserializeUntitledInputState(value: string): SessionDraftInput | undefined {
	return JSON.parse(value) ?? undefined;
}

export function serializeUntitledInputAttachments(attachments: InputAttachments): string {
	return JSON.stringify(attachments);
}

export function deserializeUntitledInputAttachments(value: string): InputAttachments {
	return JSON.parse(value);
}

interface StoredInput {
	readonly state: string;
	readonly attachments?: string;
}

function storedInput(value: unknown): StoredInput | undefined {
	if (!isRecord(value) || typeof value.state !== 'string'
		|| Object.keys(value).some(key => key !== 'state' && key !== 'attachments')
		|| value.attachments !== undefined && (typeof value.attachments !== 'string' || !isUUID(value.attachments))) return undefined;
	return value as unknown as StoredInput;
}

function attachmentsKey(draftId: string, id: string): string {
	return `sessions.inputDraftAttachments:${draftId}:${id}`;
}

// A draft can outlive its pane while an attachment resolves. Match the persisted
// input scope so a newer edit, promotion or explicit discard supersedes the write.
const pendingInputs = new WeakMap<IStorageService, Map<string, IChatComposerDraft>>();

export function pendingChatDrafts(storage: IStorageService, key: (identity: string) => string) {
	let drafts = pendingInputs.get(storage);
	if (!drafts) pendingInputs.set(storage, drafts = new Map());
	return {
		get: (identity: string) => drafts.get(key(identity)),
		set: (identity: string, draft: IChatComposerDraft) => drafts.set(key(identity), draft),
		delete: (identity: string) => drafts.delete(key(identity)),
	};
}

export function hasPendingChatDraft(storage: IStorageService, draftId: string): boolean {
	return pendingInputs.get(storage)?.has(draftId) ?? false;
}

export function chatDraftStorageKey(draftId: string): string {
	return `sessions.inputDraft:${draftId}`;
}

/** Empty inputs have no record. Avoid loading attachments and preserve unreadable input for recovery. */
export function hasNewChatDraftState(storage: IStorageService, draftId: string): boolean {
	return storage.get(chatDraftStorageKey(draftId), StorageScope.WORKSPACE) !== undefined;
}

/** Read only the small input record. Damaged drafts remain available for recovery. */
export function readNewChatDraftPreview(storage: IStorageService, draftId: string): string | undefined {
	const raw = storage.get(chatDraftStorageKey(draftId), StorageScope.WORKSPACE);
	if (raw === undefined) return undefined;
	try {
		const record = storedInput(JSON.parse(raw));
		const text = record && deserializeUntitledInputState(record.state)?.text;
		return typeof text === 'string' ? text.trim().split(/\r?\n/, 1)[0] : undefined;
	} catch {
		return undefined;
	}
}

/** A draft belongs to a Thread or an `untitled:` session identity, regardless of layout. */
export function readNewChatDraftState(storage: IStorageService, draftId: string): SessionDraftInput | undefined {
	const raw = storage.get(chatDraftStorageKey(draftId), StorageScope.WORKSPACE);
	if (raw === undefined) return undefined;
	const stored = storedInput(JSON.parse(raw));
	if (!stored) throw new TypeError('Invalid stored Chat draft');
	const state = deserializeUntitledInputState(stored.state);
	if (!isRecord(state) || !Array.isArray(state.contexts) || state.contexts.length !== 0) throw new TypeError('Invalid stored Chat input state');
	let contexts: SessionDraftInput['contexts'] = [];
	if (stored.attachments) {
		const payload = storage.get(attachmentsKey(draftId, stored.attachments), StorageScope.WORKSPACE);
		if (payload === undefined) throw new TypeError('Missing stored Chat draft attachments');
		contexts = deserializeUntitledInputAttachments(payload);
	}
	const draft = { ...state, contexts };
	validateOpenAgentsWindow({ draft });
	return draft;
}

export function writeNewChatDraftState(storage: IStorageService, draft: SessionDraftInput | undefined, draftId: string): void {
	const key = chatDraftStorageKey(draftId);
	let previous: StoredInput | undefined;
	try { previous = storedInput(JSON.parse(storage.get(key, StorageScope.WORKSPACE) ?? 'null')); }
	catch { /* A user edit may replace an unreadable draft; never guess its attachment identity. */ }
	if (!draft || !hasSessionDraftContent(draft)) {
		pendingInputs.get(storage)?.delete(draftId);
		storage.remove(key, StorageScope.WORKSPACE);
		if (previous?.attachments) storage.remove(attachmentsKey(draftId, previous.attachments), StorageScope.WORKSPACE);
		return;
	}
	const state = serializeUntitledInputState(draft);
	const payload = draft.contexts.length ? serializeUntitledInputAttachments(draft.contexts) : undefined;
	let attachments = previous?.attachments;
	const reuse = attachments !== undefined && storage.get(attachmentsKey(draftId, attachments), StorageScope.WORKSPACE) === payload;
	if (!reuse) attachments = payload === undefined ? undefined : generateUuid();
	// Publish the small state only after its immutable payload exists. A failed write
	// leaves the previous record usable.
	if (attachments && !reuse) storage.store(attachmentsKey(draftId, attachments), payload!, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const pending = pendingInputs.get(storage);
	const capture = pending?.get(draftId);
	try {
		storage.store(key, JSON.stringify({ state, attachments }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		if (capture && pending?.get(draftId) === capture) pending.delete(draftId);
	} catch (error) {
		if (attachments && !reuse) storage.remove(attachmentsKey(draftId, attachments), StorageScope.WORKSPACE);
		throw error;
	}
	if (previous?.attachments && previous.attachments !== attachments) storage.remove(attachmentsKey(draftId, previous.attachments), StorageScope.WORKSPACE);
}

type CreationTarget = { readonly session: { readonly sessionId: string; }; readonly threadId: string; };

function pendingCreationKindKey(active: CreationTarget): string {
	return `sessions.chat.pendingArtifactKind.${JSON.stringify([active.session.sessionId, active.threadId])}`;
}

/** Keep the selected kind through clarification turns until the artifact is saved or the user removes it. */
export function readPendingCreationKind(storage: IStorageService, active: CreationTarget): ChatCreationKind | undefined {
	const kind = storage.get(pendingCreationKindKey(active), StorageScope.WORKSPACE);
	return isChatCreationKind(kind) ? kind : undefined;
}

export function writePendingCreationKind(storage: IStorageService, active: CreationTarget, kind: ChatCreationKind | undefined): void {
	storage.store(pendingCreationKindKey(active), kind, StorageScope.WORKSPACE, StorageTarget.MACHINE);
}

function pendingTaskCommandKey(active: IActiveSessionThread): string {
	return `sessions.chat.pendingTaskCommand.${JSON.stringify([active.session.sessionId, active.threadId])}`;
}

/** Keeps a selected first-message mode available if submission fails after materialization. */
export function readPendingTaskCommand(storage: IStorageService, active: IActiveSessionThread): TaskSlashCommandName | undefined {
	const command = storage.get(pendingTaskCommandKey(active), StorageScope.WORKSPACE);
	return isTaskSlashCommandName(command) ? command : undefined;
}

export function writePendingTaskCommand(storage: IStorageService, active: IActiveSessionThread, command: TaskSlashCommandName | undefined): void {
	storage.store(pendingTaskCommandKey(active), command, StorageScope.WORKSPACE, StorageTarget.MACHINE);
}
