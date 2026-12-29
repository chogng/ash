import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ChatRequestActionContext, ChatResponseActionContext } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { isChatResponseFeedbackTarget, type ChatResponseFeedbackTarget } from '../../../../workbench/contrib/chat/common/chatResponseFeedback.js';
import { getCompletedChatResponseSource } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { completedTurnChangeSets } from '../../../../workbench/contrib/sessions/browser/turnMultiDiffSource.js';

const code = ChatContextKeys.messageActionSurface.isEqualTo('code');

abstract class ReplayChatRequestAction extends Action2 {
	private readonly pending = new Set<string>();

	protected async replay(accessor: ServicesAccessor, target: ChatResponseFeedbackTarget, retry?: ChatResponseActionContext): Promise<void> {
		const navigation = accessor.get(IChatSessionNavigationService);
		// Compact Chat owns a separate selection. The Code pane can remain mounted underneath it.
		const sessions = retry?.surface === 'chat' ? accessor.get(ISessionsService) : undefined;
		const compact = sessions?.compactPane;
		const retryResponseId = retry?.item.feedbackSource?.itemId;
		const revision = navigation.revision;
		const { sessionId, threadId, turnId, itemId } = target;
		const isCurrent = () => {
			if (revision !== navigation.revision || (retry && !retry.visible)) return false;
			if (compact) {
				const selection = compact.reference.get();
				return selection?.kind === 'thread' && selection.sessionId === sessionId && selection.threadId === threadId;
			}
			const current = navigation.getActiveConversation();
			return current?.sessionId === sessionId && current.threadId === threadId;
		};
		const key = JSON.stringify([sessionId, threadId, turnId]);
		if (!isCurrent() || this.pending.has(key)) return;
		const chat = accessor.get(IChatService);
		this.pending.add(key);
		try {
			// Only the historical Code action requires a checkpoint for comparing versions.
			if (!retry) {
				const changes = await chat.listTurnChanges(sessionId, threadId);
				if (!isCurrent()) return;
				if (!completedTurnChangeSets(changes, target).length) {
					throw new Error(localize('sessions.requestVersions.unavailable', 'The completed Git checkpoint for this request is unavailable.'));
				}
			}
			const result = await chat.rewriteRequest({ sessionId, threadId, turnId, itemId, commandId: generateUuid(), retryResponseId });
			if (!isCurrent()) return;
			if (compact && sessions && result.sessionId === sessionId) {
				await sessions.openChatVersion(compact, result.threadId, false);
			} else {
				await navigation.openConversation(result.sessionId, result.threadId);
			}
		} finally {
			this.pending.delete(key);
		}
	}
}

registerAction2(class RunAnotherChatVersionAction extends ReplayChatRequestAction {
	constructor() {
		super({
			id: 'sessions.chat.runAnotherVersion',
			title: localize2('sessions.requestVersions.run', 'Run another version'),
			precondition: ContextKeyExpr.and(code, ChatContextKeys.enabled.isEqualTo(true)),
			menu: { id: MenuId.ChatMessageCheckpoint, group: '1_execution', order: 1, when: ContextKeyExpr.and(code, ChatContextKeys.requestCanRunAnotherVersion.isEqualTo(true)) },
		});
	}

	override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
		if (!(context instanceof ChatRequestActionContext) || context.surface !== 'code' || !context.visible || !context.item.canRunAnotherVersion) return;
		const target = context.item.requestSource;
		if (isChatResponseFeedbackTarget(target)) await this.replay(accessor, target);
	}
});

registerAction2(class RetryChatResponseAction extends ReplayChatRequestAction {
	constructor() {
		super({
			id: 'sessions.chat.retryResponse',
			title: localize2('sessions.requestVersions.retry', 'Retry'),
			icon: Lxicon.retry,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled.isEqualTo(true), ContextKeyExpr.not(ChatContextKeys.transcriptProgressActive.key)),
			menu: {
				id: MenuId.ChatMessageFooter, group: 'navigation', order: 3,
				when: ContextKeyExpr.and(ContextKeyExpr.has(ChatContextKeys.messageActionSurface.key), ChatContextKeys.responseCanRetry.isEqualTo(true), ContextKeyExpr.not(ChatContextKeys.hasActiveRequest.key)),
			},
		});
	}

	override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
		if (!(context instanceof ChatResponseActionContext) || !context.surface || !context.visible) return;
		const reply = getCompletedChatResponseSource(context.item);
		const itemId = context.item.retryRequestId;
		if (!reply || !itemId) return;
		await this.replay(accessor, { ...reply, itemId }, context);
	}
});
