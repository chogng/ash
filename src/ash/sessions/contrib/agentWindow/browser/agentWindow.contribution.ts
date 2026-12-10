import { Disposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { AGENT_WINDOW_CONTRIBUTION_ID, IAgentWindowService, OPEN_AGENT_WINDOW_MODE_COMMAND, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../services/agentWindow/common/agentWindowService.js';
import { SESSIONS_NAVIGATION_CONTAINER_ID } from '../../sessions/browser/views/sessionsView.js';
import { IPreferencesService } from '../../../../workbench/services/preferences/common/preferences.js';
import { COLLAB_CONTAINER_ID } from '../../../../workbench/contrib/collab/common/collab.js';
import { AgentWindowService, documentEntry } from './agentWindowService.js';
import { CHAT_WORKSPACE_ENTRY_REQUEST, CHAT_WORKSPACE_NAVIGATION_ID } from '../../../common/chatWorkspace.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { ISessionsService } from '../../../services/sessions/browser/sessionsService.js';

class AgentWindowContribution extends Disposable {
	constructor(@IAgentWindowService agentWindow: IAgentWindowService) {
		super();
		this._register(CommandsRegistry.register(OPEN_AGENT_WINDOW_MODE_COMMAND, (_accessor, mode: unknown) => {
			if (mode !== 'chat' && mode !== 'code') throw new TypeError('Invalid Agent Window mode');
			return agentWindow.open(mode);
		}));
		this._register(CommandsRegistry.register('sessions.open.code', (_accessor, source) => {
			const options: IAgentWindowEntryOpenOptions | undefined = source === 'conversation' ? { focus: 'conversation' } : source === 'restore' ? { source } : undefined;
			return options ? agentWindow.openEntry(documentEntry, undefined, options) : agentWindow.open('code');
		}));
		// Retire the saved sidebar entry; explicit legacy commands now open its Settings owner.
		this._register(CommandsRegistry.register('sessions.open.teams', async (accessor, source) => {
			await agentWindow.openEntry(documentEntry, undefined, source === 'restore' ? { source } : undefined);
			if (source !== 'restore') await accessor.get(IPreferencesService).openUserSettings({ section: 'agents' });
		}));
		const chatSidebar = SessionsViewRegistry.getViewContainer(CHAT_WORKSPACE_NAVIGATION_ID)?.id ?? SESSIONS_NAVIGATION_CONTAINER_ID;
		for (const [id, sidebar, focus] of [
			['chat', chatSidebar, 'conversation'],
			['collaboration', COLLAB_CONTAINER_ID, 'sidebar'],
		] as const) {
			const entry: IAgentWindowEntry = {
				id, agentWindowMode: id === 'chat' ? 'chat' : 'current', sidebarContainerId: sidebar, content: 'conversation', focus,
				conversationKind: 'chat',
				newDraft: id === 'chat' ? 'conversation' : undefined,
				activityContext: 'sessions.activity.' + id + 'Selected', restoreCommand: 'sessions.open.' + id,
			};
			this._register(CommandsRegistry.register('sessions.open.' + id, (accessor, source) => {
				if (id === 'chat' && source === CHAT_WORKSPACE_ENTRY_REQUEST) return entry;
				if (id === 'chat' && source !== 'restore' && agentWindow.hostMode === 'code') return agentWindow.open('chat');
				if (agentWindow.hostMode === 'chat') {
					const sessions = accessor.get(ISessionsService);
					if (!sessions.activeSelection) sessions.openNewSession(undefined, { source: 'restore' });
				}
				return agentWindow.openEntry(entry, undefined, source === 'restore' ? { source } : undefined);
			}));
		}
	}
}

registerSingleton(IAgentWindowService, new SyncDescriptor(AgentWindowService, [undefined], true));
registerWorkbenchContribution2(AGENT_WINDOW_CONTRIBUTION_ID, AgentWindowContribution, WorkbenchPhase.BlockRestore);
