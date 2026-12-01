import { h } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import type { NewChatView } from '../../chat/browser/chatView.js';

export function activeCodeThread(sessions: ISessionsManagementService): IActiveSessionThread | undefined {
	if (sessions.activeUntitledSession) return undefined;
	const active = sessions.active;
	if (active?.session.kind === 'code' && active.session.status === 'active'
		&& active.session.chats.some(chat => chat.threadId === active.threadId && chat.status === 'active')) return active;
	return undefined;
}

export function createBotHeader(document: Document, name = '') {
	const title = h(document, 'h1', name);
	const context = h(document, 'p');
	const icon = h(document, 'span', { className: 'ash-bots-header-icon', attributes: { 'aria-hidden': 'true' } });
	appendIcon(Lxicon.bot, icon);
	const header = h(document, 'header', { className: 'ash-bots-header' }, icon,
		h(document, 'div', { className: 'ash-bots-heading' }, title, context));
	return { header, title, context };
}

export const botUserName = localize('sessions.bots.you', 'You');

export function getBotTranscript(view: NewChatView | undefined, assistant: string): string | undefined {
	return view?.model.items.map(item => {
		const name = item.type === 'userMessage' ? botUserName : item.type === 'agentMessage' ? assistant : item.label;
		return name ? name + '\n' + item.text : item.text;
	}).join('\n\n');
}
