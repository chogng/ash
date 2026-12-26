import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { OpenSettingsCommandId } from '../../../../workbench/contrib/preferences/common/preferences.js';
import { registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { TerminalContextKeys } from '../../../../workbench/contrib/terminal/common/terminalContextKey.js';
import { AGENT_WINDOW_CONTRIBUTION_ID, entryOpenOptions, IAgentWindowService, OPEN_AGENT_WINDOW_CHAT_MODE_COMMAND, OPEN_AGENT_WINDOW_CODE_MODE_COMMAND, OPEN_AGENT_WINDOW_MODE_COMMAND, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { SESSIONS_NAVIGATION_CONTAINER_ID } from '../../sessions/browser/views/sessionsView.js';
import { AgentWindowService, documentEntry } from './agentWindowService.js';
import { CHAT_SELECTED_CONTEXT, CHAT_WORKSPACE_ENTRY_REQUEST, CHAT_WORKSPACE_NAVIGATION_ID } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { SessionsViewRegistry } from '../../../common/views.js';

const mainSessionsWindow = ContextKeyExpr.and(
	IsSessionsWindowContext.isEqualTo(true),
	ContextKeyExpr.not(IsAuxiliaryWindowContext.key),
);

for (const [id, mode, title, key] of [
	[
		OPEN_AGENT_WINDOW_CHAT_MODE_COMMAND,
		'chat',
		localize2({ bundle: 'ash', key: 'windowMode.switchToAsh' }, 'Switch to Ash'),
		KeyCode.LeftArrow,
	],
	[
		OPEN_AGENT_WINDOW_CODE_MODE_COMMAND,
		'code',
		localize2({ bundle: 'ash', key: 'windowMode.switchToCode' }, 'Switch to Code'),
		KeyCode.RightArrow,
	],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id,
				title,
				f1: true,
				precondition: mainSessionsWindow,
				keybinding: {
					primary: KeyMod.CtrlCmd | KeyMod.Alt | key,
					weight: KeybindingWeight.WorkbenchContrib,
					when: ContextKeyExpr.and(mainSessionsWindow, ContextKeyExpr.not(TerminalContextKeys.focus.key)),
				},
			});
		}

		override run(accessor: ServicesAccessor): Promise<void> | undefined {
			const contextKeys = accessor.get(IContextKeyService);
			if (!contextKeys.getValue(IsSessionsWindowContext.key) || contextKeys.getValue(IsAuxiliaryWindowContext.key)) return;
			return accessor.get(ICommandService).executeCommand(OPEN_AGENT_WINDOW_MODE_COMMAND, mode);
		}
	});
}

class AgentWindowContribution extends Disposable {
	constructor(
		@IAgentWindowService agentWindow: IAgentWindowService,
	) {
		super();
		this._register(CommandsRegistry.register(OPEN_AGENT_WINDOW_MODE_COMMAND, (_accessor, mode: unknown) => {
			if (mode !== 'chat' && mode !== 'code') throw new TypeError('Invalid Agent Window mode');
			return agentWindow.open(mode);
		}));
		this._register(CommandsRegistry.register('sessions.open.code', (_accessor, source) => {
			const options: IAgentWindowEntryOpenOptions | undefined = source === 'conversation' ? { focus: 'conversation' } : source === 'restore' ? { source } : undefined;
			return agentWindow.openEntry(documentEntry, undefined, options);
		}));
		// Retire the saved sidebar entry; explicit legacy commands now open agent management.
		this._register(CommandsRegistry.register('sessions.open.teams', async (accessor, source) => {
			await agentWindow.openEntry(documentEntry, undefined, source === 'restore' ? { source } : undefined);
			if (source !== 'restore') await accessor.get(ICommandService).executeCommand(OpenSettingsCommandId, { section: 'agents' });
		}));
		const chatSidebar = SessionsViewRegistry.getViewContainer(CHAT_WORKSPACE_NAVIGATION_ID)?.id ?? SESSIONS_NAVIGATION_CONTAINER_ID;
		const entry: IAgentWindowEntry = {
			id: 'chat', agentWindowMode: 'chat', sidebarContainerId: chatSidebar, content: 'conversation',
			conversationKind: 'chat',
			activityContext: CHAT_SELECTED_CONTEXT, restoreCommand: 'sessions.open.chat',
		};
		this._register(CommandsRegistry.register('sessions.open.chat', (_accessor, source) => {
			if (source === CHAT_WORKSPACE_ENTRY_REQUEST) return entry;
			return agentWindow.openEntry(entry, undefined, entryOpenOptions(source));
		}));
	}
}

registerSingleton(IAgentWindowService, new SyncDescriptor(AgentWindowService, [undefined], true));
registerWorkbenchContribution2(AGENT_WINDOW_CONTRIBUTION_ID, AgentWindowContribution, WorkbenchPhase.BlockRestore);
