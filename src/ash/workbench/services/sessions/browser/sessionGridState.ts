import type { ModelReasoningEffort } from '../../../../platform/models/common/agentModels.js';
import { isRecord } from '../../../../base/common/types.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { isModelReasoningEffort } from '../../../../platform/models/common/agentModels.js';
import { type ISessionComposerState, type ModelRef, type SessionEnvironmentSelection, isChatCreationKind } from '../common/session.js';
import { isTaskSlashCommandName } from '../../chat/common/chatService.js';
import type { SessionWorkspaceSelection } from '../common/workspaceSelection.js';
import { visibilityKey, type SessionsViewReference } from './visibleSessions.js';

export interface SessionsChatModelPreference {
	readonly model?: ModelRef;
	readonly effort?: ModelReasoningEffort;
}

export type StoredChatSelection = (
	| { readonly kind: 'draft'; readonly id: string; }
	| { readonly kind: 'thread'; readonly sessionId: string; readonly threadId: string; }
) & SessionsChatModelPreference;

const storageKey = 'sessions.viewState';
const chatSelectionKey = 'sessions.chat.ashSelection';

/** Preserve the compact editor's existing draft and thread identities across upgrades. */
export function loadChatSelection(storage: IStorageService): StoredChatSelection | undefined {
	let value: unknown;
	try { value = JSON.parse(storage.get(chatSelectionKey, StorageScope.WORKSPACE) ?? 'null'); }
	catch { return undefined; }
	if (!isRecord(value)) return undefined;
	const model = isRecord(value.model) && nonEmptyString(value.model.provider) && nonEmptyString(value.model.model)
		? { provider: value.model.provider, model: value.model.model }
		: undefined;
	const effort = model && isModelReasoningEffort(value.effort) ? value.effort : undefined;
	const preferences = { ...(model && { model }), ...(effort && { effort }) };
	if (value.kind === 'draft' && nonEmptyString(value.id)) return { kind: 'draft', id: value.id, ...preferences };
	if (value.kind === 'thread' && nonEmptyString(value.sessionId) && nonEmptyString(value.threadId)) {
		return { kind: 'thread', sessionId: value.sessionId, threadId: value.threadId, ...preferences };
	}
	return undefined;
}

export function saveChatSelection(storage: IStorageService, selection: StoredChatSelection): void {
	storage.store(chatSelectionKey, JSON.stringify(selection), StorageScope.WORKSPACE, StorageTarget.MACHINE);
}

export function loadSessionGridState(storage: IStorageService): ISessionGridState | undefined {
	const raw = storage.get(storageKey, StorageScope.WORKSPACE);
	if (raw === undefined) return undefined;
	const state: unknown = JSON.parse(raw);
	if (!isRecord(state) || state.version !== 2) return undefined;
	return parseStoredSessionsViewState(state);
}

export function saveSessionGridState(storage: IStorageService, snapshot: { readonly references: readonly SessionsViewReference[]; readonly active: number; }, drafts: readonly ISessionComposerState[]): void {
	const visible = snapshot.references.map(reference => reference.kind === 'session' ? reference : {
		kind: 'untitled' as const,
		session: drafts.find(draft => draft.untitledSessionId === reference.untitledSessionId)!,
	});
	const state: ISessionGridState = { version: 2, drafts, visible, active: snapshot.active };
	storage.store(storageKey, JSON.stringify(state), StorageScope.WORKSPACE, StorageTarget.MACHINE);
}

type StoredSessionsViewReference = Extract<SessionsViewReference, { kind: 'session'; }> | { readonly kind: 'untitled'; readonly session: ISessionComposerState; };

interface StoredSessionsSelection {
	readonly visible: readonly StoredSessionsViewReference[];
	readonly active: number;
}

export interface ISessionGridState extends StoredSessionsSelection {
	readonly version: 2;
	readonly drafts: readonly ISessionComposerState[];
}

export function storedReference(reference: StoredSessionsViewReference): SessionsViewReference {
	return reference.kind === 'session' ? reference : { kind: 'untitled', untitledSessionId: reference.session.untitledSessionId };
}

function parseStoredSessionsViewState(state: Record<string, unknown>): ISessionGridState {
	if (!Array.isArray(state.visible) || !Number.isInteger(state.active)
		|| (state.visible.length === 0 ? state.active !== -1 : (state.active as number) < 0 || (state.active as number) >= state.visible.length)) {
		throw new TypeError('Invalid stored Sessions selection');
	}
	const keys = new Set<string>();
	for (const reference of state.visible) {
		if (!isRecord(reference)) {
			throw new TypeError('Invalid stored Sessions reference');
		}
		if (reference.kind === 'session') {
			if (!nonEmptyString(reference.sessionId) || !nonEmptyString(reference.threadId) || reference.sideThread !== undefined && reference.sideThread !== true) {
				throw new TypeError('Invalid stored Session identity');
			}
		} else if (reference.kind === 'untitled') {
			const session = readUntitledSession(reference.session);
			if (!session) {
				throw new TypeError('Invalid stored untitled Session');
			}
		} else {
			throw new TypeError('Invalid stored Sessions reference kind');
		}
		const key = visibilityKey(storedReference(reference as unknown as StoredSessionsViewReference))!;
		if (keys.has(key)) {
			throw new TypeError('Duplicate stored Sessions slot');
		}
		keys.add(key);
	}
	if (!Array.isArray(state.drafts)) throw new TypeError('Invalid stored Sessions drafts');
	const drafts = state.drafts.map(value => {
		const draft = readUntitledSession(value);
		if (!draft) throw new TypeError('Invalid stored Sessions drafts');
		return draft;
	});
	const byId = new Map(drafts.map(draft => [draft.untitledSessionId, draft]));
	if (byId.size !== drafts.length) throw new TypeError('Invalid stored Sessions drafts');
	const visible = (state.visible as StoredSessionsViewReference[]).map(reference => {
		if (reference.kind === 'session') return reference;
		const session = byId.get(reference.session.untitledSessionId);
		if (!session) throw new TypeError('Stored visible draft is missing from the draft catalog');
		return { kind: 'untitled' as const, session };
	});
	return { version: 2, drafts, visible, active: state.active as number };
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

export function readUntitledSession(value: unknown): ISessionComposerState | undefined {
	return isUntitledSession(value) ? value : undefined;
}

export function isUntitledSession(value: unknown): value is ISessionComposerState {
	return isRecord(value) && nonEmptyString(value.untitledSessionId) && typeof value.title === 'string'
		&& (value.mode === undefined || value.mode === 'chat' || value.mode === 'code')
		&& (value.creationKind === undefined || isChatCreationKind(value.creationKind))
		&& (value.creationDocumentId === undefined || value.creationKind !== undefined && nonEmptyString(value.creationDocumentId) && isUUID(value.creationDocumentId))
		&& (value.creationId === undefined || nonEmptyString(value.creationId))
		&& (value.model === undefined || isRecord(value.model) && nonEmptyString(value.model.provider) && nonEmptyString(value.model.model))
		&& (value.forkSource === undefined || isRecord(value.forkSource) && nonEmptyString(value.forkSource.sessionId) && nonEmptyString(value.forkSource.threadId))
		&& (value.providerId === undefined || nonEmptyString(value.providerId))
		&& (value.projectId === undefined || nonEmptyString(value.projectId))
		&& (value.modelSelectionKind === undefined || value.modelSelectionKind === 'manual')
		&& (value.taskCommand === undefined || value.agent === undefined && isTaskSlashCommandName(value.taskCommand))
		&& (value.reasoningEffortSelection === undefined || value.reasoningEffortSelection === null || isModelReasoningEffort(value.reasoningEffortSelection))
		&& (value.automaticTitle === undefined || value.automaticTitle === true)
		&& (value.modelDefaults === undefined || isRecord(value.modelDefaults)
			&& (value.modelDefaults.workspace === null || nonEmptyString(value.modelDefaults.workspace))
			&& (value.modelDefaults.effort === undefined || isModelReasoningEffort(value.modelDefaults.effort)))
		&& (value.devContainer === undefined || typeof value.devContainer === 'boolean')
		&& (value.branchName === undefined || typeof value.branchName === 'string' && value.branchName.trim().length > 0 && value.branchName.length <= 1024)
		&& (value.agent === undefined || isRecord(value.agent) && nonEmptyString(value.agent.name) && typeof value.agent.description === 'string'
			&& (value.agent.sourceId === undefined
				? value.agent.builtIn === true && value.agent.userDefined === undefined || value.agent.userDefined === true && value.agent.builtIn === undefined
				: nonEmptyString(value.agent.sourceId) && value.agent.builtIn === undefined && value.agent.userDefined === undefined))
		&& (value.environment === undefined || isSessionEnvironmentSelection(value.environment))
		&& isWorkspaceSelection(value.workspace);
}

export function isSessionEnvironmentSelection(value: unknown): value is SessionEnvironmentSelection {
	return isRecord(value) && nonEmptyString(value.id) && nonEmptyString(value.name) && typeof value.hasVariables === 'boolean'
		&& Array.isArray(value.folders) && value.folders.every(folder => isRecord(folder) && folder.type !== 'current' && folder.type !== 'multiple' && isWorkspaceSelection(folder));
}

function isWorkspaceSelection(value: unknown): value is SessionWorkspaceSelection {
	if (!isRecord(value)) {
		return false;
	}
	if (value.type === 'current') {
		return true;
	}
	if (value.type === 'local') {
		return nonEmptyString(value.root);
	}
	if (value.type === 'ssh') {
		return nonEmptyString(value.host) && nonEmptyString(value.root);
	}
	if (value.type === 'remote') {
		return nonEmptyString(value.authority) && /^(wsl|tunnel)\+(?:[0-9a-f]{2})+$/.test(value.authority) && nonEmptyString(value.root);
	}
	if (value.type === 'provider') {
		return nonEmptyString(value.providerId) && nonEmptyString(value.workspace) && nonEmptyString(value.root)
			&& (value.hostAuthority === undefined || nonEmptyString(value.hostAuthority));
	}
	return value.type === 'multiple' && Array.isArray(value.folders) && value.folders.length > 0
		&& value.folders.every(folder => isRecord(folder) && typeof folder.label === 'string' && isRecord(folder.target)
			&& (folder.target.type === 'local' || folder.target.type === 'ssh' || folder.target.type === 'provider') && isWorkspaceSelection(folder.target));
}
