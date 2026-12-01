import { h } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId, type IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import type { NewChatView } from '../../chat/browser/chatView.js';

export const botsFocusContext = 'sessionsBotsFocused';

export const botsTitle = localize('sessions.bots.title', 'Bots');

export function bindBotAccessibility(
	root: HTMLElement, owner: DisposableStore, contexts: IContextKeyService,
	accessibleViews: IAccessibleViewService, configuration: IConfigurationService,
): void {
	owner.add(contexts.createScoped(root)).createKey(botsFocusContext, true);
	const update = () => {
		const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.Bots);
		if (hint) root.setAttribute('aria-description', hint);
		else root.removeAttribute('aria-description');
	};
	owner.add(configuration.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(AccessibilityVerbositySettingId.Bots)) update();
	}));
	update();
}

export function activeCodeThread(sessions: ISessionsManagementService): IActiveSessionThread | undefined {
	if (sessions.activeUntitledSession) return undefined;
	const active = sessions.active;
	if (active?.session.kind === 'code' && active.session.status === 'active'
		&& active.session.chats.some(chat => chat.threadId === active.threadId && chat.status === 'active')) return active;
	return undefined;
}

export function createBotHeader(document: Document) {
	const title = h(document, 'h1');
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
