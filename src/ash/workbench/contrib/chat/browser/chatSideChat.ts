import type { IChatSideChatSelection } from '../common/chatSideChatService.js';
import type { IChatWidget } from './chat.js';
import { getTranscriptSelection } from './responseSelectionResolver.js';

/** Capture only a selection owned by this transcript, never text selected in another editor. */
export function captureSideChatSelection(widget: IChatWidget | undefined): IChatSideChatSelection | undefined {
	const transcript = widget?.domNode.querySelector('.ash-chat-transcript-content');
	const text = transcript ? getTranscriptSelection(transcript)?.toString() : undefined;
	return text?.trim() ? { text } : undefined;
}

/** Keep paragraph breaks inside the quote and leave a new paragraph for the question. */
export function formatChatSelectionQuote(text: string): string {
	return text.trim().split(/\r\n?|\n/u).map(line => line ? '> ' + line : '>').join('\n') + '\n\n';
}
