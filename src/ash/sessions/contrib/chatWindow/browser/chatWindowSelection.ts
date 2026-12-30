import { isRecord } from '../../../../base/common/types.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IChatWindow } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { resolveSessionThreadSelection } from '../../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import { readSessionChatResource } from '../../../../workbench/contrib/sessions/browser/sessionsChatWindowProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';

/** Resolve captured identities against the current catalog, including after a menu stays open across a refresh. */
export function resolveChatWindowSelection(sessions: ISessionsManagementService, target: unknown): SessionsViewSelection | undefined {
	if (!isRecord(target)) return;
	const draftId = target.draftId ?? target.untitledSessionId;
	if (typeof draftId === 'string') {
		const session = sessions.untitledSessions.find(candidate => candidate.untitledSessionId === draftId && candidate.mode !== 'chat');
		return session && { kind: 'untitled', session };
	}
	const selection = resolveSessionThreadSelection(sessions, target);
	return selection && target.sideThread === true ? { ...selection, sideThread: true } : selection;
}

export function getChatWindowSelection(accessor: ServicesAccessor, window: IChatWindow) {
	const chat = window.chat.get();
	const target = chat && readSessionChatResource(chat);
	return target && resolveChatWindowSelection(accessor.get(ISessionsManagementService), target);
}
