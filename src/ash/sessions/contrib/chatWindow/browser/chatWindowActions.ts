import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { BrowserViewUri } from '../../../../platform/browserView/common/browserViewUri.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { AppServerAvailableContext, EditorGroupEditorsCountContext } from '../../../../workbench/common/contextkeys.js';
import { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { InChatWindowContext } from '../../../../workbench/contrib/chatWindow/browser/chatWindowContextKeys.js';
import { getChatWindowActions, resolveChatWindow } from '../../../../workbench/contrib/chatWindow/browser/chatWindowLayoutActions.js';
import { SessionChangesEditorInput } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { EmptyFileEditorInput } from '../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/chatConstants.js';
import { CHAT_WINDOW_OPEN_BROWSER_COMMAND_ID, CHAT_WINDOW_OPEN_CHANGES_COMMAND_ID, CHAT_WINDOW_OPEN_FILES_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SessionBrowserTabsAvailableContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionChangesService } from '../../../../workbench/services/sessions/common/sessionChangesService.js';
import { ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { ChatWindowHasChatContext, ChatWindowHasUnsentComposerContext } from '../common/chatWindows.js';

export const CLOSE_CHAT_WINDOW_COMMAND_ID = 'workbench.action.chatWindow.close';
export const CLOSE_CHAT_WINDOW_EDITOR_AREA_COMMAND_ID = 'sessions.chatWindow.closeEditorArea';

const inWindow = InChatWindowContext.isEqualTo(true);
const savedChat = ContextKeyExpr.and(inWindow, ChatWindowHasChatContext.isEqualTo(true), ContextKeyExpr.not(ChatWindowHasUnsentComposerContext.key));

const tabs = [
	{ id: CHAT_WINDOW_OPEN_FILES_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'sessions.layout.openFiles' }, 'Files'), icon: Lxicon.folder, when: inWindow },
	{ id: CHAT_WINDOW_OPEN_CHANGES_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'sessions.layout.addTab.changes' }, 'Changes'), icon: Lxicon.diffChanges, when: savedChat },
	{ id: CHAT_WINDOW_OPEN_BROWSER_COMMAND_ID, title: localize2({ bundle: 'ash.workbench', key: 'browser.title' }, 'Browser'), icon: Lxicon.browserExplore, when: ContextKeyExpr.and(inWindow, SessionBrowserTabsAvailableContext.isEqualTo(true)) },
];

for (const [order, { id, title, icon, when }] of tabs.entries()) {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id, title, icon, f1: true, precondition: when, menu: { id: Menus.ChatWindowAddTab, group: 'navigation', order, when } });
		}

		override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
			const window = resolveChatWindow(accessor, args);
			if (!window) return;
			const target = args.find(arg => isRecord(arg) && typeof arg.groupId === 'number');
			const group = isRecord(target) && typeof target.groupId === 'number' ? window.getEditorGroup(target.groupId) : window.mainPart.activeGroup;
			if (!group) return;
			switch (id) {
				case CHAT_WINDOW_OPEN_FILES_COMMAND_ID:
					await group.openEditor(group.inputs.find(input => input instanceof EmptyFileEditorInput) ?? new EmptyFileEditorInput(), { pinned: true });
					break;
				case CHAT_WINDOW_OPEN_CHANGES_COMMAND_ID: {
					const host = accessor.get(ISessionHostService).getHostOfWindow(window.windowId);
					if (host?.kind !== 'chatWindow') return;
					const selection = host.selection.get();
					if (selection?.kind !== 'session') return;
					const resource = SessionChangesEditorInput.resourceForSelection(selection);
					const existing = group.inputs.find(input => input.resource.toString() === resource.toString());
					if (existing) await group.openEditor(existing);
					else await accessor.get(ISessionChangesService).openChangesEditor(resource.with({ scheme: 'ash-session' }), undefined, { groupId: group.id });
					break;
				}
				case CHAT_WINDOW_OPEN_BROWSER_COMMAND_ID: {
					const existing = group.inputs.find(input => input.resource.scheme === BrowserViewUri.scheme);
					if (existing) await group.openEditor(existing);
					else await accessor.getOptional(IBrowserViewWorkbenchService)?.createBrowserView({ initialUrl: 'about:blank', owner: { type: 'user' } }, undefined, { target: { groupId: group.id } });
					break;
				}
			}
		}
	});
}

const actions = getChatWindowActions();
for (const [order, command] of [actions.newChat, actions.pickChat].entries()) {
	MenusRegistry.appendMenuItem(Menus.ChatWindowAddChat, { command, when: inWindow, group: 'navigation', order });
}
for (const menu of [Menus.ChatWindowAddTab, Menus.ChatWindowAddTerminal]) {
	MenusRegistry.appendMenuItem(menu, {
		command: { ...actions.newTerminal, title: localize2({ bundle: 'ash', key: 'sessions.layout.addTab.terminal' }, 'Terminal') },
		when: ContextKeyExpr.and(inWindow, AppServerAvailableContext.isEqualTo(true)), group: 'navigation', order: 3,
	});
}

registerAction2(class CloseChatWindowEditorAreaAction extends Action2 {
	constructor() {
		const when = ContextKeyExpr.and(inWindow, ChatWindowHasChatContext.isEqualTo(true), ContextKeyExpr.not(EditorGroupEditorsCountContext.key));
		super({
			id: CLOSE_CHAT_WINDOW_EDITOR_AREA_COMMAND_ID, title: localize2('sessions.window.closeEditorArea', 'Close editor area'), icon: Lxicon.close,
			menu: { id: Menus.ChatWindowAddTab, group: 'navigation', order: 4, when },
		});
	}
	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		resolveChatWindow(accessor, args)?.hideEmptyEditor();
	}
});

registerAction2(class NewSessionInChatWindowAction extends Action2 {
	constructor() {
		super({ id: NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID, title: localize2('sessions.window.newSession', 'New session'), precondition: inWindow });
	}
	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const window = resolveChatWindow(accessor, args);
		if (window) await accessor.get(IChatWindowService).openNewChat(window);
	}
});

registerAction2(class CloseChatWindowAction extends Action2 {
	constructor() {
		super({ id: CLOSE_CHAT_WINDOW_COMMAND_ID, title: localize2('sessions.window.close', 'Close chat window'), f1: true, precondition: inWindow });
	}
	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const window = resolveChatWindow(accessor, args);
		if (window) await accessor.get(IChatWindowService).moveToMainWindow(window);
	}
});
