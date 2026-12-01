import { status } from '../../../../base/browser/ui/aria/aria.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import type { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { showChatShareLink } from '../../chat/browser/chatShareLinkDialog.js';
import type { IChatGPTService } from '../browser/chatGPTService.js';

export function chatGPTConversationUrl(id: string): string {
	return `https://chatgpt.com/c/${encodeURIComponent(id)}`;
}

export async function copyChatGPTConversationLink(clipboard: IClipboardService, id: string): Promise<void> {
	await clipboard.writeText(chatGPTConversationUrl(id));
	status(localize('chat.sessionLink.copied', 'Conversation link copied to clipboard'));
}

export async function shareChatGPTConversation(
	chat: IChatGPTService, container: HTMLElement, clipboard: IClipboardService,
	{ conversationId, title, accountScope, messageId }: { conversationId: string; title: string; accountScope: string; messageId?: string; },
): Promise<void> {
	await showChatShareLink(container, clipboard, localize('sessions.chatgpt.shareTitle', 'Share conversation'), {
		message: messageId
			? localize('sessions.chatgpt.shareResponseConfirm', 'Share through this response in “{0}”?', title)
			: localize('sessions.chatgpt.shareConfirm', 'Share “{0}”?', title),
		detail: localize('sessions.chatgpt.shareDetail', 'ChatGPT will create a share link. Anyone with the link may be able to read the shared content.'),
		async publish() {
			try { return { url: await chat.createShareLink(conversationId, accountScope, messageId) }; }
			catch (error) {
				if (isCancellationError(error)) return undefined;
				throw error;
			}
		},
	}, () => chat.state.get().catalogScope === accountScope);
}
