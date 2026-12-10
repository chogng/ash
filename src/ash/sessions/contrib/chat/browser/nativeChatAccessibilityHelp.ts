import { localize } from '../../../../nls.js';

/** Product-specific help appended by the shared input's accessibility provider. */
export function getNativeChatAccessibilityHelp(): string {
	return [
		localize({ bundle: 'ash', key: 'sessions.closeSplitHelp' }, 'When conversations are side by side, use Tab to reach Close Session in the pane you want to close. Press Enter or Space to close it and move focus to the remaining conversation.'),
		localize('sessions.chat.nativeInputHelp', 'Chat input\nPress Enter to send and Shift+Enter for a new line. The + button attaches UTF-8 text files or images; you can also paste or drop images into the input. Attachments can be sent without text. Attachments are on the left of the input card. The model picker is on the right, before dictation and Send. Use Tab and Shift+Tab to reach each control. Use Left and Right Arrow to move within the toolbar. Press Enter or Space to open a picker and Escape to return. Type /side followed by a question to start a side conversation. While a reply is running, choose Ask in Side Chat in More Send Options. The original reply keeps running. Choose Back to Source Conversation to return. Use $ to choose Skills and @ or # to attach context. Approval requests list the requested actions and exact targets. Use Tab to reach Decline or Approve once, then press Enter or Space.'),
		localize('sessions.chat.inputLayout.help', 'In Settings under Appearance, use Chat input layout to choose Single line or Stacked. Single line expands as text grows.'),
		localize('sessions.chat.linkHelp', 'Use Tab to reach links in Chat responses and Enter to open them. Extension providers can show a link title, status, reference and change counts. Link updates keep the opening target and keyboard focus.'),
	].join('\n');
}
