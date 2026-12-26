import type { ISessionsListModelService, SessionSortMode } from '../sessionsListModelService.js';
import { type ISession } from '../../../../services/sessions/common/session.js';

/** The active session stays reachable when its listing policy changes. */
export function getSessionsListEntries(catalog: readonly ISession[], model: ISessionsListModelService, activeSessionId: string | undefined, alerts: ReadonlyMap<string, unknown>): readonly ISession[] {
	return catalog.filter(session => model.windowScope.includes(session) && session.isArchived.get() === false && (session.sessionId === activeSessionId || model.isSessionListed(session, alerts.has(session.sessionId))));
}

export function sessionSortTime(session: ISession, mode: Exclude<SessionSortMode, 'name'>): number {
	if (mode === 'created') {
		return (session.mainChat.get() ?? session.chats.get()[0])?.createdAt?.getTime() ?? 0;
	}
	return session.chats.get().reduce((latest, chat) => Math.max(latest, (chat.updatedAt.get() ?? chat.createdAt)?.getTime() ?? 0), 0);
}
