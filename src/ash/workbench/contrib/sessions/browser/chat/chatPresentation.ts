import { localize } from '../../../../../nls.js';

export function chatContentWidthTitle(): string {
	return localize('sessions.chatContentWidth.title', 'Chat content width');
}

export function chatContentWidthHelp(): string {
	return localize('sessions.chatContentWidth.help', 'Use the arrow keys to adjust the chat content width. Move focus away to save, press Escape to cancel, or double-click the slider to reset.');
}

export const SESSIONS_CHAT_INPUT_HEIGHT = Object.freeze({ minimum: 0, maximum: 240 });
export const SESSIONS_CHAT_INPUT_EXPANDED_LINES = 2;

export function getSessionsChatInputLayoutHelp(): string {
	return localize('sessions.chat.inputLayout.help', 'By default, Chat and Code start with two lines. After the first message, the controls move below the text if the placeholder or reply cannot fit beside them. The model picker moves below the input on the right. In Settings under Appearance, choose the input layout and chat content width.');
}

export function getChatAttachmentHelp(): string {
	return localize('sessions.chat.attachmentPreparationHelp', 'On desktop, dropping or pasting local files and folders attaches their paths. Sending grants this chat read access to each file and the contents of each folder. Images include their data. Pasting a path as text grants no access. Sending and draft handoff wait for attachments. Leaving this chat cancels unfinished transfers and keeps completed attachments in the draft. A failed transfer keeps the draft unsent.');
}

export const CHAT_HISTORY_PAGE_TURNS = 20;
// A full page of plain prompt/reply pairs should mount only the rows near the viewport.
export const CHAT_HISTORY_VIRTUALIZE_FROM = 2 * CHAT_HISTORY_PAGE_TURNS;
