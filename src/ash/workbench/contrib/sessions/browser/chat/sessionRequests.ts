import { canceled, isCancellationError } from '../../../../../base/common/errors.js';
import type { SessionRequestOptions } from '../../common/sessionsProvider.js';
import { localize } from '../../../../../nls.js';
import { ChatThreadNotFoundError, type IChatService, type Thread } from '../../../../services/chat/common/chatService.js';
import type { IActiveSessionThread } from '../../../../services/sessions/common/session.js';
import { commitChatSession, type IChatSessionCommitDelegate } from '../../../chat/browser/chatSessions/chatSessionCommit.js';
import type { ISessionsManagementService } from '../../common/sessionsManagement.js';

/** A draft can start a parallel chat in an existing session. */
export function getChatRequestOrigin(active: IActiveSessionThread, thread: Pick<Thread, 'turns'>) {
	const isNewChat = thread.turns.length === 0;
	return { isNewChat, isNewSession: isNewChat && active.session.mainChat.get()?.threadId === active.threadId };
}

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

/** Once the provider accepts a first turn, publish it even if its composer has lost focus. */
export async function sendNewSessionRequest(
	management: ISessionsManagementService, draftId: string, active: IActiveSessionThread, request: SessionRequestOptions,
	hooks: {
		readonly accepted: () => void;
		readonly foreground?: Omit<IChatSessionCommitDelegate<IActiveSessionThread>, 'promote' | 'resolve'>;
		readonly clearPending: () => void;
	},
): Promise<void> {
	const chat = active.session.getChat(active.threadId);
	if (!chat) throw canceled();
	await management.sendRequest(active.session, chat, request);
	hooks.accepted();
	if (!hooks.foreground) {
		management.completeBackgroundSend(draftId, active);
		return;
	}
	try {
		await commitSessionRequest(management, draftId, { ...hooks.foreground, resolve: async () => active });
	} catch (error) {
		if (!isCancellationError(error)) throw error;
	} finally {
		hooks.clearPending();
	}
}
