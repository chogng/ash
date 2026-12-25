import type { StartTurnOptions } from '../../../../services/chat/common/chatService.js';
import { type ISessionsManagementService, sendThreadRequest } from '../../common/sessionsManagement.js';

/** The thread creation reply may arrive before the provider lists the new branch. */
export async function sendSideChatRequest(
	sessions: ISessionsManagementService, { sessionId, threadId, ...request }: StartTurnOptions, checkCurrent: () => void,
): Promise<void> {
	await sessions.prepareThread(sessionId, threadId);
	checkCurrent();
	await sendThreadRequest(sessions, sessionId, threadId, { ...request, isNewSession: false });
}
