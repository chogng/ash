import { isRecord } from '../../../../base/common/types.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { isModelReasoningEffort, type ModelRef, type ModelReasoningEffort } from '../../../../platform/models/common/agentModels.js';
import { type IUntitledChatSession, type SessionEnvironmentSelection, isChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import { visibilityKey, type SessionsViewReference } from './visibleSessions.js';
import { agentWindowStateKey, type AgentWindowMode } from '../../agentWindow/common/agentWindowService.js';

const storageKey = 'sessions.viewState';
const chatSelectionKey = 'sessions.chat.ashSelection';

export interface SessionsChatModelPreference {
	readonly model?: ModelRef;
	readonly effort?: ModelReasoningEffort;
}

export type StoredChatSelection = (
	| { readonly kind: 'draft'; readonly id: string; }
	| { readonly kind: 'thread'; readonly sessionId: string; readonly threadId: string; }
) & SessionsChatModelPreference;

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

export function loadSessionGridState(storage: IStorageService, mode?: AgentWindowMode): ISessionGridState | undefined {
	const saved = storage.get(agentWindowStateKey(storageKey, mode), StorageScope.WORKSPACE);
	const raw = saved ?? storage.get(storageKey, StorageScope.WORKSPACE);
	if (raw === undefined) {
		return undefined;
	}
	const preferCode = mode === 'code' || storage.get('sessions.activityBar.activePage', StorageScope.WORKSPACE) === 'code';
	const restored = parseStoredSessionsViewState(JSON.parse(raw), preferCode);
	if (saved !== undefined || !mode) return restored;
	const selection = loadChatSelection(storage);
	const compactDraftId = selection?.kind === 'draft' ? selection.id : undefined;
	if (mode === 'chat') return { ...restored, drafts: restored.drafts.filter(draft => draft.untitledSessionId === compactDraftId), visible: [], active: -1 };
	const visible = restored.visible.filter(reference => reference.kind === 'session' || reference.session.untitledSessionId !== compactDraftId);
	const active = visible.indexOf(restored.visible[restored.active]!);
	return { ...restored, drafts: restored.drafts.filter(draft => draft.untitledSessionId !== compactDraftId), visible, active: active < 0 && visible.length ? 0 : active };
}

export function saveSessionGridState(storage: IStorageService, snapshot: { readonly references: readonly SessionsViewReference[]; readonly active: number; }, drafts: readonly IUntitledChatSession[], mode?: AgentWindowMode): void {
	const visible = snapshot.references.map(reference => reference.kind === 'session' ? reference : {
		kind: 'untitled' as const,
		session: drafts.find(draft => draft.untitledSessionId === reference.untitledSessionId)!,
	});
	const state: ISessionGridState = { version: 2, drafts, visible, active: snapshot.active };
	storage.store(agentWindowStateKey(storageKey, mode), JSON.stringify(state), StorageScope.WORKSPACE, StorageTarget.MACHINE);
}

type StoredSessionsViewReference = Extract<SessionsViewReference, { kind: 'session'; }> | { readonly kind: 'untitled'; readonly session: IUntitledChatSession; };

interface StoredSessionsSelection {
	readonly visible: readonly StoredSessionsViewReference[];
	readonly active: number;
}

export interface ISessionGridState extends StoredSessionsSelection {
	readonly version: 2;
	readonly drafts: readonly IUntitledChatSession[];
}

export function storedReference(reference: StoredSessionsViewReference): SessionsViewReference {
	return reference.kind === 'session' ? reference : { kind: 'untitled', untitledSessionId: reference.session.untitledSessionId };
}

function parseStoredSessionsViewState(value: unknown, preferCode: boolean): ISessionGridState {
	if (!isRecord(value) || (value.version !== 1 && value.version !== 2)) { throw new TypeError('Invalid stored Sessions view state'); }
	let states: unknown[];
	if (value.version === 1) {
		if (!isRecord(value.pages)) { throw new TypeError('Invalid stored Sessions view state'); }
		states = preferCode ? [value.pages.code, value.pages.chat] : [value.pages.chat, value.pages.code];
	} else {
		states = [value];
	}
	for (const state of states) {
		if (!isRecord(state) || !Array.isArray(state.visible) || !Number.isInteger(state.active)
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
				reference.session = session;
			} else {
				throw new TypeError('Invalid stored Sessions reference kind');
			}
			const key = visibilityKey(storedReference(reference as unknown as StoredSessionsViewReference))!;
			if (keys.has(key)) {
				throw new TypeError('Duplicate stored Sessions slot');
			}
			keys.add(key);
		}
	}
	const selections = states as StoredSessionsSelection[];
	const drafts = [...new Map(selections.flatMap(state => state.visible.flatMap(reference => reference.kind === 'untitled' ? [[reference.session.untitledSessionId, reference.session] as const] : []))).values()];
	if (value.version === 2) {
		if (!Array.isArray(value.drafts)) throw new TypeError('Invalid stored Sessions drafts');
		const restored = value.drafts.map(value => {
			const draft = readUntitledSession(value);
			if (!draft) throw new TypeError('Invalid stored Sessions drafts');
			return draft;
		});
		if (new Set(restored.map(draft => draft.untitledSessionId)).size !== restored.length) throw new TypeError('Invalid stored Sessions drafts');
		for (const reference of selections[0]!.visible) {
			if (reference.kind === 'untitled' && !restored.some(draft => draft.untitledSessionId === reference.session.untitledSessionId)) {
				throw new TypeError('Stored visible draft is missing from the draft catalog');
			}
		}
		drafts.splice(0, drafts.length, ...restored);
	}
	const visible: StoredSessionsViewReference[] = [];
	const keys = new Set<string>();
	for (const state of selections) {
		for (const reference of state.visible) {
			const key = visibilityKey(storedReference(reference))!;
			if (!keys.has(key)) { visible.push(reference); keys.add(key); }
		}
	}
	const preferred = selections.find(state => state.active >= 0);
	const activeKey = preferred && visibilityKey(storedReference(preferred.visible[preferred.active]!));
	return { version: 2, drafts, visible, active: activeKey ? visible.findIndex(reference => visibilityKey(storedReference(reference)) === activeKey) : -1 };
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

/** Normalize the retired draft field only when reading persisted session state. */
export function readUntitledSession(value: unknown): IUntitledChatSession | undefined {
	if (!isRecord(value)) return undefined;
	const { artifactKind, ...session } = value;
	const normalized = { ...session, ...(session.creationKind === undefined && artifactKind !== undefined ? { creationKind: artifactKind } : {}) };
	return isUntitledSession(normalized) ? normalized : undefined;
}

export function isUntitledSession(value: unknown): value is IUntitledChatSession {
	return isRecord(value) && nonEmptyString(value.untitledSessionId) && typeof value.title === 'string'
		&& (value.kind === undefined || value.kind === 'chat' || value.kind === 'code')
		&& (value.creationKind === undefined || isChatCreationKind(value.creationKind))
		&& (value.creationId === undefined || nonEmptyString(value.creationId))
		&& (value.model === undefined || isRecord(value.model) && nonEmptyString(value.model.provider) && nonEmptyString(value.model.model))
		&& (value.forkSource === undefined || isRecord(value.forkSource) && nonEmptyString(value.forkSource.sessionId) && nonEmptyString(value.forkSource.threadId))
		&& (value.providerId === undefined || nonEmptyString(value.providerId))
		&& (value.projectId === undefined || nonEmptyString(value.projectId))
		&& (value.modelSelectionKind === undefined || value.modelSelectionKind === 'manual')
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
