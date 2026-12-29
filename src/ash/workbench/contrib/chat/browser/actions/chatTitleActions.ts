import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { localize, localize2 } from '../../../../../nls.js';
import { ILearningService } from '../../../../../platform/learning/common/learningService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { isChatResponseFeedbackTarget, setResponseVote, type ChatResponseFeedbackTarget } from '../../common/chatResponseFeedback.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ISessionProviderScopeService } from '../../../sessions/browser/sessionProviderScope.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { getCompletedChatResponseSource } from '../../common/model/chatViewModel.js';
import { ChatResponseActionContext, IChatWidgetService } from '../chat.js';
import { ChatLoadedSkillsActionViewItem } from '../widget/chatTurnPills.js';

export const ShowLoadedSkillsActionId = 'workbench.action.chat.showLoadedSkills';
export const MarkHelpfulActionId = 'workbench.action.chat.markHelpful';
const canVote = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), ChatContextKeys.responseHasConversationLink.isEqualTo(true));

function saveVote(accessor: ServicesAccessor, target: ChatResponseFeedbackTarget, vote: 'up' | 'down'): boolean {
	const saved = setResponseVote(accessor.get(IStorageService), target, vote);
	// The personal annotation remains available when the learning service is offline.
	if (!saved) return false;
	void deliverVote(accessor, target, vote).catch(() => undefined);
	return true;
}

async function deliverVote(accessor: ServicesAccessor, target: ChatResponseFeedbackTarget, vote: 'up' | 'down'): Promise<void> {
	const providers = accessor.getOptional(ISessionProviderScopeService);
	if (!providers) return accessor.getOptional(ILearningService)?.feedback(target, vote);
	const scope = providers.getScope(target.sessionId);
	scope.assertCurrent();
	await scope.services.host.learning?.feedback({
		...target, sessionId: scope.backendIdentity(target.sessionId), threadId: scope.backendIdentity(target.threadId),
	}, vote);
}

export function registerChatTitleActions(): DisposableStore {
	const registrations = new DisposableStore();
	registrations.add(registerAction2(class ShowLoadedSkillsAction extends Action2 {
		constructor() {
			super({
				id: ShowLoadedSkillsActionId,
				title: localize2('chat.skills.viewLoaded', 'View Loaded Skills'),
				menu: {
					id: MenuId.ChatMessageFooter, group: 'navigation', order: 12,
					when: ContextKeyExpr.and(ChatContextKeys.enabled.isEqualTo(true), ChatContextKeys.responseHasLoadedSkills.isEqualTo(true)),
				},
			});
		}
		override run(accessor: ServicesAccessor, target?: unknown): void {
			if (target instanceof ChatLoadedSkillsActionViewItem) target.show(accessor.get(IContextViewService));
		}
	}));
	registrations.add(registerAction2(class MarkHelpfulAction extends Action2 {
		constructor() {
			super({
				id: MarkHelpfulActionId, title: localize2('chat.response.good', 'Good response'), icon: Lxicon.thumbsup,
				toggled: ChatContextKeys.responseVote.isEqualTo('up'),
				menu: { id: MenuId.ChatMessageFooter, group: '2_feedback', order: 1, when: canVote },
			});
		}
		override run(accessor: ServicesAccessor, target?: unknown): boolean {
			if (target instanceof ChatResponseActionContext) {
				const source = target.visible && getCompletedChatResponseSource(target.item);
				if (!source) return false;
				const saved = saveVote(accessor, source, 'up');
				if (saved) status(localize('chat.response.helpfulSaved', 'Marked helpful in Ash.'));
				return saved;
			}
			if (!isChatResponseFeedbackTarget(target)) throw new TypeError(localize('chat.response.feedbackInvalid', 'A completed Chat response is required.'));
			return saveVote(accessor, target, 'up');
		}
	}));
	registrations.add(registerAction2(class MarkUnhelpfulAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.markUnhelpful', title: localize2('chat.response.bad', 'Bad response'), icon: Lxicon.thumbsdown,
				toggled: ChatContextKeys.responseVote.isEqualTo('down'),
				menu: { id: MenuId.ChatMessageFooter, group: '2_feedback', order: 2, when: canVote },
			});
		}
		override run(accessor: ServicesAccessor, target?: unknown): void {
			const source = target instanceof ChatResponseActionContext && target.visible && getCompletedChatResponseSource(target.item);
			if (source && saveVote(accessor, source, 'down')) {
				status(localize('chat.response.unhelpfulSaved', 'Marked unhelpful in Ash.'));
			}
		}
	}));
	registrations.add(registerAction2(class RetryChatAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.retry', title: localize2('chat.retry.command', 'Chat: Retry Failed Request'),
				f1: true, precondition: ChatContextKeys.enabled.isEqualTo(true)
			});
		}
		public override async run(accessor: ServicesAccessor): Promise<void> {
			const widget = accessor.get(IChatWidgetService).lastFocusedWidget;
			if (widget?.visible) { await widget.retryFailedTurn(); }
		}
	}));
	return registrations;
}
