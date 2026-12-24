import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionGroupsService } from '../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import {
	getAgentSessionId,
	type IAgentSessionActionsService,
	type IAgentSessionActionItem,
	type IAgentSessionActionTarget,
	type IAgentSessionReviewEnvironmentTarget,
} from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession } from '../../../../workbench/services/sessions/common/session.js';
import { readNewChatDraftState, writeNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import type { IWorkspace } from '../../../../platform/workspace/common/workspace.js';
import { selectionFromWorkspace } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import { sessionDraftInputId } from '../../../common/chatWorkspace.js';
import type { IChatListCatalog } from '../../chat/browser/chatListModel.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';

/** Resolve the exact saved conversation named by a sidebar command. */
export function resolveSessionThreadSelection(sessions: ISessionsManagementService, argument: unknown): Extract<SessionsViewSelection, { kind: 'session'; }> | undefined {
	if (!isRecord(argument) || typeof argument.sessionId !== 'string' || typeof argument.threadId !== 'string') return;
	const session = sessions.sessions.find(session => session.sessionId === argument.sessionId && session.status === 'active');
	return session?.chats.some(chat => chat.threadId === argument.threadId && chat.status === 'active')
		? { kind: 'session', active: { session, threadId: argument.threadId } }
		: undefined;
}

/** Resolve the captured item only after its picker/confirmation is accepted. */
export function captureSessionActionTarget(sessions: ISessionsManagementService, storage: IStorageService, navigation: IChatSessionNavigationService, argument: unknown, useActive = false): { readonly sessionId?: string; readonly title: string; resolve(): Promise<ISession>; } {
	const draftId = isRecord(argument) && typeof argument.untitledSessionId === 'string' && Object.keys(argument).length === 1
		? argument.untitledSessionId
		: argument === undefined && useActive ? sessions.activeUntitledSession?.untitledSessionId : undefined;
	if (draftId !== undefined) {
		const draft = sessions.untitledSessions.find(session => session.untitledSessionId === draftId);
		const promoted = sessions.materializedSessions.get().get(draftId);
		if (!draft && promoted) return captureSessionActionTarget(sessions, storage, navigation, promoted.sessionId);
		if (!draft) throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
		return {
			title: draft.title,
			resolve: async () => {
				const active = await sessions.materializeUntitledSession(draftId);
				if (sessions.untitledSessions.some(session => session.untitledSessionId === draftId)) {
					// Park an unmounted composer's draft before the catalog removes its
					// local identity. Mounted composers retain and migrate their live input.
					const key = sessionDraftInputId(draft);
					const input = readNewChatDraftState(storage, key);
					if (input) writeNewChatDraftState(storage, input, sessionDraftInputId(draft, active.threadId));
					sessions.promoteUntitledSession(draftId, active);
					writeNewChatDraftState(storage, undefined, key);
				}
				return sessions.sessions.find(session => session.sessionId === active.session.sessionId) ?? active.session;
			},
		};
	}
	const id = getAgentSessionId(argument) ?? (useActive ? navigation.getActiveConversation()?.sessionId : undefined);
	const session = sessions.sessions.find(candidate => candidate.sessionId === id);
	if (!session) throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
	return { sessionId: session.sessionId, title: session.title, resolve: async () => session };
}


function actionItem(session: ISession): IAgentSessionActionItem {
	return {
		sessionId: session.sessionId, title: session.title, status: session.status,
		description: session.workspace?.root,
		threadIds: session.chats.map(chat => chat.threadId),
		rootThreadId: session.chats.find(chat => chat.status === 'active' && chat.origin.type === 'root')?.threadId,
	};
}

/** Implements Session semantics for Workbench actions without owning their prompts or menus. */
export class SessionActionsService implements IAgentSessionActionsService {
	constructor(
		private readonly catalog: IChatListCatalog | undefined,
		@ISessionsManagementService private readonly sessionsOwner: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
		@IChatSessionNavigationService private readonly navigation: IChatSessionNavigationService,
		@ISessionsListModelService private readonly listModel: ISessionsListModelService,
		@ISessionGroupsService private readonly groups: ISessionGroupsService,
	) { }

	get sessions(): readonly IAgentSessionActionItem[] { return this.sessionsOwner.sessions.map(actionItem); }
	initialize(): Promise<void> { return this.sessionsOwner.initialize(); }
	async archiveSession(id: string): Promise<() => Promise<void>> {
		const group = this.groups.getGroups().find(candidate => candidate.sessionIds.includes(id));
		await this.sessionsOwner.archiveSession(id);
		let restored = false;
		return async () => {
			if (!restored) {
				if (!this.sessionsOwner.sessions.some(session => session.sessionId === id && session.status === 'archived')) return;
				await this.sessionsOwner.unarchiveSession(id);
				restored = true;
			}
			if (group && this.groups.getGroups().some(candidate => candidate.sectionId === group.sectionId)
				&& !this.groups.getGroups().some(candidate => candidate.sessionIds.includes(id))) {
				await this.groups.move(id, group.sectionId);
			}
		};
	}
	restoreSession(id: string): Promise<void> { return this.sessionsOwner.unarchiveSession(id); }
	renameSession(id: string, title: string): Promise<void> { return this.sessionsOwner.renameSession(id, title); }
	deleteSession(id: string): Promise<void> { return this.sessionsOwner.deleteSession(id); }

	resolveCatalogArchiveTarget(catalogId: string): { readonly title: string; archive(): Promise<boolean>; } {
		const entry = this.getCatalogEntry(catalogId);
		if (!entry.archive) {
			throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
		}
		return { title: entry.title, archive: entry.archive };
	}

	resolveCatalogDeleteTarget(catalogId: string, preferenceKey: string | undefined): { readonly title: string; remove(): Promise<void>; } {
		const entry = this.getCatalogEntry(catalogId);
		// A menu opened under a previous account must not resolve to the new account's row.
		if (!entry.remove || entry.preferenceKey !== preferenceKey) {
			throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
		}
		return { title: entry.title, remove: entry.remove };
	}

	private getCatalogEntry(catalogId: string) {
		const entry = this.catalog?.sources.flatMap(source => source.snapshot.get().entries).find(row => row.id === catalogId);
		if (!entry || entry.disabled || entry.actionsDisabled) {
			throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
		}
		return entry;
	}

	resolveTarget(argument: unknown, useActive = false): IAgentSessionActionTarget {
		const captured = captureSessionActionTarget(this.sessionsOwner, this.storage, this.navigation, argument, useActive);
		return { sessionId: captured.sessionId, title: captured.title, resolve: async () => actionItem(await captured.resolve()) };
	}

	getReviewEnvironmentTargets(target: { readonly sessionId?: string; readonly threadId?: string; readonly untitledSessionId?: string; }, currentWorkspace: IWorkspace): readonly IAgentSessionReviewEnvironmentTarget[] {
		if (target.threadId) {
			const session = this.sessionsOwner.sessions.find(session => session.sessionId === target.sessionId);
			const chat = session?.chats.find(chat => chat.threadId === target.threadId);
			if (!chat || chat.workspace === null) return [];
			const workspace = chat.workspace ?? session?.workspace;
			// An unknown directory cannot establish which backend owns the Thread.
			if (!workspace) return [];
			return [{ label: workspace.root, scope: workspace.authorityId === 'local' ? { type: 'thread', threadId: target.threadId } : { type: 'remote' } }];
		}
		const draft = this.sessionsOwner.untitledSessions.find(session => session.untitledSessionId === target.untitledSessionId);
		if (!draft) return [];
		const workspace = draft.workspace.type === 'current' ? selectionFromWorkspace(currentWorkspace) : draft.workspace;
		const folders = workspace.type === 'multiple' ? workspace.folders : workspace.type === 'current' ? [] : [{ label: workspace.root, target: workspace }];
		return folders.map(({ label, target }) => ({
			label, description: target.type === 'ssh' ? `${target.host}:${target.root}` : target.root,
			scope: target.type === 'local' ? { type: 'directory', root: target.root } : { type: 'remote' },
		}));
	}

	discardDraft(argument: unknown): boolean {
		if (!isRecord(argument)) return false;
		const canonical = Object.keys(argument).length === 1 && 'untitledSessionId' in argument;
		if (!canonical && argument.kind !== 'untitled') return false;
		const draftId = canonical ? argument.untitledSessionId : Reflect.get(argument.session ?? {}, 'untitledSessionId');
		if (typeof draftId !== 'string') throw new TypeError(localize('chatSession.target.invalid', 'Choose a valid session.'));
		const draft = this.sessionsOwner.untitledSessions.find(session => session.untitledSessionId === draftId);
		if (draft) {
			this.sessionsOwner.discardUntitledSession(draftId);
			writeNewChatDraftState(this.storage, undefined, sessionDraftInputId(draft));
		}
		return true;
	}

	async togglePin(argument: unknown): Promise<string> {
		const target = await captureSessionActionTarget(this.sessionsOwner, this.storage, this.navigation, argument, true).resolve();
		if (this.listModel.isSessionPinned(target)) {
			this.listModel.unpinSession(target);
		} else {
			this.listModel.pinSession(target);
		}
		return target.sessionId;
	}

	captureSelection() {
		const owner = this.sessionsOwner;
		const active = owner.active;
		const untitled = owner.activeUntitledSession;
		let switched = false;
		const listener = owner.onDidChange(() => {
			switched ||= owner.active?.session.sessionId !== active?.session.sessionId
				|| owner.active?.threadId !== active?.threadId || owner.activeUntitledSession !== untitled;
		});
		return { isCurrent: () => !switched, dispose: () => listener.dispose(), [Symbol.dispose]: () => listener.dispose() };
	}
}
