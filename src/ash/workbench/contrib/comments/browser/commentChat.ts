import { Button } from '../../../../base/browser/ui/button/button.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IChatSessionNavigationService } from '../../../services/chat/common/chatSessionNavigationService.js';
import { commentDraft, type CommentTarget } from '../common/resourceComments.js';

export type CommentChatAction = (text: string, targets: readonly CommentTarget[]) => void | Promise<void>;

/** Only an explicit action copies the selected discussion into the unsent draft. */
export function addCommentChatAction(
	container: HTMLElement, lifetime: DisposableStore, services: ServicesAccessor,
	title: () => string, targets: () => readonly CommentTarget[], batch: boolean,
	append?: CommentChatAction, options?: HTMLElement,
): void {
	const config = services.getOptional(IConfigurationService);
	if (!config) return;
	const disabled = () => config.getValue<boolean>(ChatAIDisabledSettingId);
	const button = lifetime.add(new Button(container, {
		label: batch ? localize('comments.askOpen', 'Ask Ash about open comments') : localize({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'),
		icon: Lxicon.chat, size: 'small', presentation: 'secondary', iconOnly: batch,
		onClick: async () => {
			if (disabled() || !button.enabled) return;
			const selected = targets().filter(target => !batch || !target.thread?.resolved);
			const text = commentDraft(title(), selected);
			if (!text) return;
			button.enabled = false;
			try {
				if (append) await append(text, selected);
				else await services.get(IChatSessionNavigationService).appendToActiveDraft(text);
			} catch (error) {
				const notifications = services.getOptional(INotificationService);
				if (!notifications) throw error;
				notifications.error(error instanceof Error ? error : String(error));
			} finally {
				if (!lifetime.isDisposed) button.enabled = true;
			}
		},
	}));
	const update = () => { button.hidden = !!disabled(); if (options) options.hidden = button.hidden; };
	update();
	lifetime.add(config.onDidChangeConfiguration(event => { if (event.affectsConfiguration(ChatAIDisabledSettingId)) update(); }));
}
