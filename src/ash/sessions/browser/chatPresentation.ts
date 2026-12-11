import { localize } from '../../nls.js';

export const SESSIONS_CHAT_INPUT_HEIGHT = Object.freeze({ minimum: 0, maximum: 240 });
export const SESSIONS_CHAT_INPUT_EXPANDED_LINES = 2;

export function getSessionsChatInputLayoutHelp(): string {
	return localize('sessions.chat.inputLayout.help', 'Chat and Code start with two lines for text and controls below. In Settings under Appearance, choose Single line to put the controls beside short drafts. Use Conversation width to resize messages and the input box together.');
}

export const CHAT_HISTORY_PAGE_TURNS = 20;
// A full page of plain prompt/reply pairs should mount only the rows near the viewport.
export const CHAT_HISTORY_VIRTUALIZE_FROM = 2 * CHAT_HISTORY_PAGE_TURNS;
