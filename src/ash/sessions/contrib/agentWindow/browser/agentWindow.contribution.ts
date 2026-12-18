import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { OpenSettingsCommandId } from '../../../../workbench/contrib/preferences/common/preferences.js';
import { registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { AGENT_WINDOW_CONTRIBUTION_ID, entryOpenOptions, IAgentWindowService, OPEN_AGENT_WINDOW_MODE_COMMAND, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../services/agentWindow/common/agentWindowService.js';
import { SESSIONS_NAVIGATION_CONTAINER_ID } from '../../sessions/browser/views/sessionsView.js';
import { collabViews } from '../../../../workbench/contrib/collab/browser/collab.contribution.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { IEditorPartsService } from '../../../../workbench/browser/parts/editor/editorParts.js';
import { DesktopMainEditorPart } from '../../../browser/parts/desktopEditorPart.js';
import { AgentWindowService, documentEntry } from './agentWindowService.js';
import { CHAT_SELECTED_CONTEXT, CHAT_WORKSPACE_ENTRY_REQUEST, CHAT_WORKSPACE_NAVIGATION_ID } from '../../../common/chatWorkspace.js';
import { SessionsViewRegistry } from '../../../common/views.js';

const collab = collabViews(ViewContainerLocation.AuxiliaryBar);
SessionsViewRegistry.registerStaticViewContainer({ ...collab.container, registerActions: false });
SessionsViewRegistry.registerStaticViews(collab.container.id, collab.views);

class AgentWindowContribution extends Disposable {
	constructor(
		@IAgentWindowService agentWindow: IAgentWindowService,
		@IViewsService viewService: IViewsService,
		@IEditorPartsService parts: IEditorPartsService,
		@ICommandService commands: ICommandService,
		@IContextKeyService contexts: IContextKeyService,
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
		const editor = parts.mainPart;
		if (editor instanceof DesktopMainEditorPart) {
			const { container, views } = collab;
			const bar = editor.auxiliaryBar;
			const selected = contexts.createKey<boolean>('sessions.activity.collaborationSelected', false);
			const update = () => selected.set(bar.visible && bar.activeCompositeId === container.id);
			this._register(bar.onDidChangeVisibility(update));
			this._register(bar.onDidCompositeOpen(update));
			this._register(bar.onDidCompositeClose(update));
			for (const view of views) this._register(viewService.registerViewOpener(view.id, () => commands.executeCommand('sessions.open.collaboration')));
		}
	}
}

registerSingleton(IAgentWindowService, new SyncDescriptor(AgentWindowService, [undefined], true));
registerWorkbenchContribution2(AGENT_WINDOW_CONTRIBUTION_ID, AgentWindowContribution, WorkbenchPhase.BlockRestore);
