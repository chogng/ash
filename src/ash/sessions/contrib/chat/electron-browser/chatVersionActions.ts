import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ChatResponseActionContext } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { getCompletedChatResponseSource } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { ChatHasVersions, chatVersionLabel } from '../../../../workbench/contrib/sessions/browser/chat/chatVersionPicker.js';
import { chatVersionGroups } from '../../../../workbench/contrib/sessions/browser/chat/chatVersions.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';

const actionId = 'sessions.chat.showVersions';

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: actionId,
			title: localize2('sessions.versions.current', 'Chat versions'),
			icon: Lxicon.chatVersions,
			menu: {
				id: MenuId.ChatMessageFooter, group: 'navigation', order: 3.5,
				when: ContextKeyExpr.and(ChatHasVersions.isEqualTo(true), ChatContextKeys.messageActionSurface.isEqualTo('chat'), ChatContextKeys.responseHasConversationLink.isEqualTo(true)),
			},
		});
	}

	override run(accessor: ServicesAccessor, context: unknown): void {
		if (!(context instanceof ChatResponseActionContext) || context.surface !== 'chat' || !context.visible) return;
		const source = getCompletedChatResponseSource(context.item);
		const view = accessor.get(ISessionsService);
		const pane = view.compactPane;
		const selection = pane.selection.get();
		if (!source || selection?.kind !== 'session' || selection.active.session.sessionId !== source.sessionId || selection.active.threadId !== source.threadId) return;
		const versions = chatVersionGroups(selection.active.session).find(group => group.versions.some(chat => chat.threadId === source.threadId))?.versions;
		if (!versions || versions.length < 2) return;
		const choices = (side: boolean): IAction[] => versions.flatMap(({ threadId }, index) => {
			const current = threadId === source.threadId;
			if (side && current) return [];
			return [{
				id: actionId + (side ? '.side.' : '.switch.') + index,
				label: chatVersionLabel(index), tooltip: '', enabled: true, checked: side ? undefined : current,
				run: () => view.openChatVersion(pane, threadId, side),
			}];
		});
		const actions = choices(false);
		const side = choices(true);
		actions.push(new Separator(), new SubmenuAction(actionId + '.side', localize('sessions.versions.side', 'Open to the Side'), side, Lxicon.splitHorizontal));
		const anchor = context.actions.querySelector<HTMLElement>(`[data-action-id="${actionId}"] > button`) ?? context.actions;
		accessor.get(IContextMenuService).showContextMenu({
			getAnchor: () => anchor, getActions: () => actions,
			iconPlacement: 'trailing', getCheckedActionsRepresentation: () => 'radio',
		});
	}
});
