import { createSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { LocalChatSessionUri } from '../../../workbench/contrib/chat/common/model/chatUri.js';
import type { SessionRequestOptions } from '../../../workbench/contrib/sessions/common/sessionsProvider.js';
import type { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { IChatService } from '../../../workbench/services/chat/common/chatService.js';

export function submitTestTurn(chat: IChatService, onAction?: (action: NonNullable<SessionRequestOptions['requestAction']>) => void): ISessionsManagementService['sendRequest'] {
	return (session, target, { delivery, requestAction, ...options }) => {
		if (requestAction) onAction?.(requestAction);
		const request = { ...options, sessionId: session.sessionId, threadId: target.threadId };
		return delivery === 'queue' ? chat.queueTurn(request) : delivery ? chat.steerTurn({ ...request, turnId: delivery.turnId }) : chat.startTurn(request);
	};
}

export const testRequestTarget: ISessionsManagementService['getSessionForChatResource'] = resource => {
	const { sessionId, threadId } = LocalChatSessionUri.parse(resource)!;
	const session = createSession({
		sessionId, title: sessionId, status: 'active', nextApprovalMode: 'manual',
		chats: [{ threadId, status: 'active', origin: { type: 'root' } }]
	});
	return { session, chat: session.getChat(threadId)! };
};
