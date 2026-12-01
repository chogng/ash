import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { ChatResponseActionContext, IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ChatGPTWidgetModel, ChatGPTResponseCanOpenOriginalContext, ChatGPTResponseCanShareContext, ChatGPTResponseOnlineContext } from './chatGPTWidgetModel.js';
import { chatGPTConversationUrl, shareChatGPTConversation } from './chatGPTShare.js';

function responseTarget(accessor: ServicesAccessor, context: unknown) {
	if (!(context instanceof ChatResponseActionContext) || !context.visible) return undefined;
	const row = context.item;
	for (const widget of accessor.get(IChatWidgetService).getAllWidgets()) {
		const model = widget.model;
		if (!widget.visible || !(model instanceof ChatGPTWidgetModel)) continue;
		// The footer forwards the actual row. Resolve it in its visible widget so a
		// stale row or another backend cannot route an operation by matching IDs.
		const item = model.items.find(item => item === row);
		const target = item && model.getResponseActionTarget(item);
		if (target) return { ...target, model };
	}
	return undefined;
}

export function registerChatGPTResponseActions(): void {
	const enabled = ChatContextKeys.enabled.isEqualTo(true);
	const canOpenOriginal = ContextKeyExpr.and(enabled, ContextKeyExpr.has(ChatGPTResponseCanOpenOriginalContext));
	const online = ContextKeyExpr.and(enabled, ContextKeyExpr.has(ChatGPTResponseOnlineContext));

	registerAction2(class ReadChatGPTResponseAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.chatgpt.response.readAloud',
				title: localize2('chat.message.readAloud', 'Read aloud'),
				icon: Lxicon.unmute,
				menu: {
					id: MenuId.ChatMessageFooter, group: 'navigation', order: 2,
					when: ContextKeyExpr.and(online, ChatContextKeys.responseIsReadingAloud.isEqualTo(false)),
				},
			});
		}

		override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
			if (!(context instanceof ChatResponseActionContext)) return;
			const target = responseTarget(accessor, context);
			if (target?.online) {
				await context.read(signal => target.model.readResponseAloud(target.conversationId, target.messageId, context.window, signal));
			}
		}
	});

	registerAction2(class StopReadingChatGPTResponseAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.chatgpt.response.stopReadAloud',
				title: localize2('chat.message.stopReadAloud', 'Stop reading aloud'),
				icon: Lxicon.mute,
				menu: {
					id: MenuId.ChatMessageFooter, group: 'navigation', order: 2,
					when: ContextKeyExpr.and(online, ChatContextKeys.responseIsReadingAloud.isEqualTo(true)),
				},
			});
		}

		override run(_accessor: ServicesAccessor, context: unknown): void {
			if (context instanceof ChatResponseActionContext) context.stop();
		}
	});

	registerAction2(class ShareChatGPTResponseAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.chatgpt.response.share',
				title: localize2('sessions.chatgpt.shareResponse', 'Share Response'),
				icon: Lxicon.share,
				menu: { id: MenuId.ChatMessageFooter, group: 'navigation', order: 11, when: ContextKeyExpr.and(online, ContextKeyExpr.has(ChatGPTResponseCanShareContext)) },
			});
		}

		override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
			const target = responseTarget(accessor, context);
			if (!target?.online || !target.shareScope) return;
			await shareChatGPTConversation(target.backend, accessor.get(ILayoutService).activeContainer, accessor.get(IClipboardService), {
				conversationId: target.conversationId, title: target.title, accountScope: target.shareScope, messageId: target.messageId,
			});
		}
	});

	registerAction2(class OpenChatGPTResponseConversationAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.chatgpt.response.openOriginal',
				title: localize2('sessions.chatgpt.openConversationOnWeb', 'Open conversation in ChatGPT'),
				icon: Lxicon.openai,
				menu: { id: MenuId.ChatMessageFooter, group: '1_conversation', order: 1, when: canOpenOriginal },
			});
		}

		override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
			const target = responseTarget(accessor, context);
			if (!target?.canOpenOriginal) return;
			const url = chatGPTConversationUrl(target.conversationId);
			if (!await accessor.get(IOpenerService).open(url, { openExternal: true, fromUserGesture: true })) {
				throw new Error(localize('sessions.chatgpt.openConversationOnWebFailed', 'Could not open the conversation in ChatGPT.'));
			}
		}
	});
}
