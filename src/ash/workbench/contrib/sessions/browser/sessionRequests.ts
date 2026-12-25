import { localize } from '../../../../nls.js';
import { ChatThreadNotFoundError, type IChatService } from '../../../services/chat/common/chatService.js';
import type { IActiveSessionThread } from '../../../services/sessions/common/session.js';
import { commitChatSession, type IChatSessionCommitDelegate } from '../../chat/browser/chatSessions/chatSessionCommit.js';
import type { ISessionsManagementService } from '../common/sessionsManagement.js';

/** Preserve the creation command across uncertain sends. Only a missing thread permits re-creation. */
export async function prepareSessionRequest(
	management: ISessionsManagementService, chat: IChatService, draftId: string, text: string,
	signal: AbortSignal | undefined, checkCurrent: () => void, recover?: (target: IActiveSessionThread) => Promise<unknown>,
) {
	const active = await management.materializeUntitledSession(draftId, signal, { deferCatalog: true, folderTitle: text });
	checkCurrent();
	const { thread } = await chat.readThread(active.session.sessionId, active.threadId, { type: 'latest', turnLimit: 1 }).catch(error => {
		if (error instanceof ChatThreadNotFoundError) management.invalidatePreparedThread(draftId, active);
		throw error;
	});
	if (thread.turns.length) {
		await recover?.(active);
		throw new Error(localize('sessions.chat.backgroundSend.alreadyStarted', 'This session already has a request. Open it from the session list to continue.'));
	}
	return { active, thread };
}

export function commitSessionRequest(
	management: ISessionsManagementService, draftId: string,
	hooks: Omit<IChatSessionCommitDelegate<IActiveSessionThread>, 'promote'>,
): Promise<IActiveSessionThread> {
	return commitChatSession({ ...hooks, promote: active => management.promoteUntitledSession(draftId, active) });
}
