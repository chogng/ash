import { status } from '../../../../base/browser/ui/aria/aria.js';
import { localize } from '../../../../nls.js';
import type { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';

export function chatGPTConversationUrl(id: string): string {
	return `https://chatgpt.com/c/${encodeURIComponent(id)}`;
}

export async function copyChatGPTConversationLink(clipboard: IClipboardService, id: string): Promise<void> {
	await clipboard.writeText(chatGPTConversationUrl(id));
	status(localize('chat.sessionLink.copied', 'Conversation link copied to clipboard'));
}
