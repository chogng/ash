import { Keybinding, physicalKey } from '../../../../base/common/keybindings.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { resolveChatWindow } from '../../../../workbench/contrib/chatWindow/browser/chatWindowLayoutActions.js';
import { NEW_SESSION_ACTION_ID, NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/chatConstants.js';
import { localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISessionComposerState } from '../../../../workbench/services/sessions/common/session.js';

// Shared Chat actions reach this window's creation policy through its navigation service.
export class NewChatInSessionsWindowAction extends Action2 {
	constructor() {
		super({ id: NEW_SESSION_ACTION_ID, title: localize2({ bundle: 'ash', key: 'chat.sessions.new' }, 'New Session') });
	}

	override async run(accessor: ServicesAccessor, providerId?: string): Promise<ISessionComposerState> {
		if (providerId !== undefined && (typeof providerId !== 'string' || !providerId.trim())) {
			throw new TypeError('Expected a Sessions provider ID');
		}
		return accessor.get(ISessionsService).openNewSession(undefined, { providerId });
	}
}

export class NewSessionFromNavigationAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.newSession',
			title: localize2('sessions.activity.new', 'New'),
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				when: IsSessionsWindowContext.isEqualTo(true),
				primary: Keybinding.single(physicalKey('KeyN', { primaryKey: true, altKey: true })),
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const commands = accessor.get(ICommandService);
		const popup = resolveChatWindow(accessor, []);
		if (popup) {
			await commands.executeCommand(NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID, { windowId: popup.windowId });
			return;
		}
		const contextKeys = accessor.get(IContextKeyService);
		const mode = contextKeys.getValue(AgentWindowModeContext.key);
		const entryCommand = accessor.get(IAgentWindowService).newSessionCommand;
		if (entryCommand) {
			await commands.executeCommand(entryCommand);
			return;
		}
		if (mode !== 'code' && CommandsRegistry.hasCommand('sessions.open.new')) {
			await commands.executeCommand('sessions.open.new');
			return;
		}
		const layout = accessor.get(ILayoutService);
		let created: ISessionComposerState | undefined;
		if (mode === 'code') {
			const sessions = accessor.get(ISessionsService);
			const revision = sessions.navigationRevision;
			let pageChanged = false;
			using pageListener = contextKeys.onDidChangeContext(event => {
				for (const key of event.keys) {
					if (key.startsWith('sessions.activity.') && key.endsWith('Selected')) pageChanged = true;
				}
			});
			const target = await accessor.get(ISessionsManagementService).resolveNewSessionTarget();
			if (pageChanged || revision !== sessions.navigationRevision || contextKeys.getValue(AgentWindowModeContext.key) !== mode) return;
			created = sessions.openNewSession(undefined, target);
		} else {
			created = await commands.executeCommand<ISessionComposerState | undefined>(NEW_SESSION_ACTION_ID);
		}
		if (created) {
			await commands.executeCommand(mode === 'code' ? 'sessions.open.code' : 'sessions.open.chat');
			layout.focus();
		}
	}
}
