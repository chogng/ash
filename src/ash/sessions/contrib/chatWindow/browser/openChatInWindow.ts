import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { IChatWindowService, type IChatWindowOpenOptions } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { InChatWindowContext } from '../../../../workbench/contrib/chatWindow/browser/chatWindowContextKeys.js';
import { resolveChatWindow } from '../../../../workbench/contrib/chatWindow/browser/chatWindowLayoutActions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { resolveChatWindowSelection } from './chatWindowSelection.js';
import { getSessionChatResource } from '../../../../workbench/contrib/sessions/browser/sessionsChatWindowProvider.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { AgentWindowModeContext, CodeConversationPageContext, SessionsMenuActiveConversationContext, SessionsMenuDraftContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { getActiveSessionById, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import { getMainChat, type ISession } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsConversationService } from '../../../../workbench/services/sessions/common/sessionsConversation.js';

export const OPEN_SESSION_IN_WINDOW_COMMAND_ID = 'sessions.openInChatWindow';
export const OPEN_CHAT_IN_WINDOW_COMMAND_ID = 'sessions.chatWindow.openChat';
export const OPEN_ACTIVE_CHAT_IN_WINDOW_COMMAND_ID = 'sessions.openActiveChatInChatWindow';
export const MOVE_CHAT_TO_MAIN_WINDOW_COMMAND_ID = 'sessions.chatWindow.moveToMainWindow';

const canOpenActive = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), AgentWindowModeContext.isEqualTo('code'),
	CodeConversationPageContext.isEqualTo(true), ContextKeyExpr.not(IsAuxiliaryWindowContext.key));
const openTitle = localize2('sessions.list.openWindow', 'Open in new window');

function resolveTarget(accessor: ServicesAccessor, argument: unknown): SessionsViewSelection | undefined {
	const sessions = accessor.get(ISessionsManagementService);
	if (!isRecord(argument)) return;
	if (argument.kind === 'untitled') return resolveChatWindowSelection(sessions, argument.session);
	if (argument.kind === 'session' && isRecord(argument.active) && isRecord(argument.active.session)) {
		return resolveChatWindowSelection(sessions, { sessionId: argument.active.session.sessionId, threadId: argument.active.threadId, sideThread: argument.sideThread });
	}
	if (isRecord(argument.session) && isRecord(argument.chat)) {
		return resolveChatWindowSelection(sessions, { sessionId: argument.session.sessionId, threadId: argument.chat.threadId });
	}
	if (typeof argument.sessionId !== 'string' || 'threadId' in argument) return resolveChatWindowSelection(sessions, argument);
	const session = getActiveSessionById(sessions, argument.sessionId);
	if (!session) return;
	const shown = accessor.get(ISessionsService).codePanes.get().map(pane => pane.selection.get())
		.find(selection => selection?.kind === 'session' && !selection.sideThread && selection.active.session.sessionId === session.sessionId);
	const threadId = shown?.kind === 'session' ? shown.active.threadId : mainThread(session);
	return resolveChatWindowSelection(sessions, { sessionId: session.sessionId, threadId });
}

function mainThread(session: ISession): string | undefined {
	const active = session.chats.get().filter(chat => !chat.isArchived.get());
	return (getMainChat(session, active) ?? active[0])?.threadId;
}

export async function openChatInWindow(accessor: ServicesAccessor, selection: SessionsViewSelection, options?: IChatWindowOpenOptions): Promise<boolean> {
	if (options) return !!await accessor.get(IChatWindowService).open(getSessionChatResource(selection), options);
	await accessor.get(ISessionsConversationService).openInNewWindow(selection);
	return true;
}

for (const id of ['sessions.openInNewWindow', OPEN_ACTIVE_CHAT_IN_WINDOW_COMMAND_ID, OPEN_SESSION_IN_WINDOW_COMMAND_ID, OPEN_CHAT_IN_WINDOW_COMMAND_ID]) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id, title: openTitle, icon: Lxicon.openInWindow,
				menu: id === 'sessions.openInNewWindow' ? [
					{ id: MenuId.CommandPalette, when: canOpenActive },
					{ id: Menus.SidebarChatSessionContext, group: 'navigation', order: 1, menuShortcut: 'O', when: SessionsMenuActiveConversationContext.isEqualTo(true) },
					{ id: Menus.SidebarCodeSessionContext, group: 'navigation', order: 1, menuShortcut: 'O', when: ContextKeyExpr.or(SessionsMenuActiveConversationContext.isEqualTo(true), SessionsMenuDraftContext.isEqualTo(true)) },
				] : undefined,
			});
		}

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
			let selection: SessionsViewSelection | undefined;
			if (id === OPEN_ACTIVE_CHAT_IN_WINDOW_COMMAND_ID || (id === 'sessions.openInNewWindow' && argument === undefined)) {
				if (!accessor.get(IContextKeyService).contextMatchesRules(canOpenActive) || accessor.get(IChatWindowService).activeWindow) return;
				selection = accessor.get(ISessionsService).codeHost.selection.get();
			} else {
				if (Array.isArray(argument) && argument.length !== 1) return;
				selection = resolveTarget(accessor, Array.isArray(argument) ? argument[0] : argument);
			}
			if (!selection) throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
			await openChatInWindow(accessor, selection);
		}
	});
}

registerAction2(class MoveChatToMainWindowAction extends Action2 {
	constructor() {
		super({
			id: MOVE_CHAT_TO_MAIN_WINDOW_COMMAND_ID, title: localize2('sessions.window.return', 'Return to main window'),
			f1: true, precondition: InChatWindowContext.isEqualTo(true),
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const window = resolveChatWindow(accessor, args);
		if (window) await accessor.get(IChatWindowService).moveToMainWindow(window);
	}
});
