import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { isRecord } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize2 } from '../../../../../nls.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ChatPartVisibleContext } from '../../../../common/contextkeys.js';
import { GroupDirection } from '../../../../services/editor/common/editorGroupsService.js';
import type { IChat, ISession } from '../../../../services/sessions/common/session.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { Menus } from '../menus.js';
import { IAgentsChatPartService } from './agentsChatPart.js';
import { InAgentsChatPartContext } from './agentsChatPartContext.js';

export const AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID = 'workbench.action.agentsView.closeChat';
export const AGENTS_CHAT_PART_CLOSE_ALL_CHATS_COMMAND_ID = 'workbench.action.agentsView.closeAllChats';
export const SPLIT_CHAT_RIGHT = 'workbench.action.agentsView.splitChatRight';
export const SPLIT_CHAT_DOWN = 'workbench.action.agentsView.splitChatDown';

export function registerAgentsChatPartActions(): void {
	const enabled = ChatContextKeys.enabled.isEqualTo(true);
	const visible = ContextKeyExpr.and(enabled, ChatPartVisibleContext.isEqualTo(true));
	const right = { id: SPLIT_CHAT_RIGHT, title: localize2('agentsView.splitChatRight', 'Split Chat Right'), icon: Lxicon.splitHorizontal };
	const down = { id: SPLIT_CHAT_DOWN, title: localize2('agentsView.splitChatDown', 'Split Chat Down'), icon: Lxicon.splitVertical };
	MenusRegistry.appendMenuItem(Menus.AgentsChatGroup, { command: right, alt: down, group: 'navigation' });
	for (const [{ id, title }, direction] of [[right, GroupDirection.RIGHT], [down, GroupDirection.DOWN]] as const) {
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id, title, precondition: visible, f1: true,
					menu: { id: MenuId.ChatTitle, group: '2_layout', order: direction === GroupDirection.RIGHT ? 1 : 2, when: visible },
				});
			}

			override async run(accessor: ServicesAccessor, target?: unknown): Promise<void> {
				const service = accessor.get(IAgentsChatPartService);
				if (isRecord(target) && typeof target.groupId === 'number') {
					const part = service.editorPart;
					if (!part?.getGroup(target.groupId)) return;
					part.activateGroup(target.groupId);
				}
				await service.splitChat(direction, URI.isUri(target) ? target : undefined);
			}
		});
	}
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.agentsView.newSession',
				title: localize2('chat.sessions.new', 'New Session'),
				precondition: enabled, f1: true,
			});
		}

		override run(accessor: ServicesAccessor): Promise<boolean> {
			return accessor.get(IAgentsChatPartService).openComposer();
		}
	});
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.agentsView.focusChatPart',
				title: localize2('agentsView.focusChatPart', 'Focus Chat Area'),
				precondition: visible, f1: true,
			});
		}

		override run(accessor: ServicesAccessor): void {
			accessor.get(IAgentsChatPartService).focus();
		}
	});
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID,
				title: localize2({ bundle: 'ash', key: 'workbench.closeEditor' }, 'Close'),
				precondition: visible,
				keybinding: {
					weight: KeybindingWeight.WorkbenchContrib + 1,
					when: InAgentsChatPartContext.isEqualTo(true),
					primary: KeyMod.CtrlCmd | KeyCode.KeyW,
					win: { primary: KeyMod.CtrlCmd | KeyCode.F4, secondary: [KeyMod.CtrlCmd | KeyCode.KeyW] },
				},
			});
		}

		override async run(accessor: ServicesAccessor, target?: URI | ISession, chat?: IChat): Promise<void> {
			const resource = URI.isUri(target) ? target : chat?.resource ?? target?.mainChat.get()?.resource;
			if (target && !resource) return;
			return accessor.get(IAgentsChatPartService).closeChat(resource);
		}
	});
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: AGENTS_CHAT_PART_CLOSE_ALL_CHATS_COMMAND_ID,
				title: localize2({ bundle: 'ash', key: 'workbench.closeAllEditors' }, 'Close All'),
				precondition: visible,
			});
		}

		override run(accessor: ServicesAccessor): Promise<void> {
			return accessor.get(IAgentsChatPartService).closeAllChats();
		}
	});

	// The title bar already contributes these actions to the command palette.
	CommandsRegistry.register('workbench.action.agentsView.closeChatPart', accessor => accessor.get(IAgentsChatPartService).hide());
	CommandsRegistry.register('workbench.action.agentsView.toggleChatPart', accessor => accessor.get(ICommandService).executeCommand('workbench.action.toggleChat'));
}
