import './reviewerBot.js';
import './reviewComparison.contribution.js';
import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../browser/menus.js';
import { BotsPageContext, SessionsWorkspaceModeContext } from '../../../common/contextkeys.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { BotAgentRole } from '../../../services/bot/common/agentBot.js';
import { ISessionsEntryService, type ISessionsEntry } from '../../../services/layout/common/sessionsEntryService.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { ISessionsSearchService } from '../../search/browser/searchService.js';
import type { SearchResult } from '../../search/browser/searchModel.js';
import { BotRegistry, botsResource } from './botRegistry.js';
import { BotView } from './botView.js';
import { botsFocusContext } from './botWidgets.js';
import { BotsEditor } from './botsEditor.js';
import { BotsViewState, IBotsViewState } from './botsViewState.js';
import './media/bots.css';

const title = localize2('sessions.bots.title', 'Bots');
const botsNavigationId = 'sessions.navigation.bots';
const viewId = botsNavigationId + '.view';
const botsEntry: ISessionsEntry = {
	id: 'bots', workspaceMode: 'code', activityContext: BotsPageContext.key,
	content: 'editor', sidebarContainerId: botsNavigationId, showEditorTabs: false,
	restoreCommand: 'sessions.open.bots', focus: 'sidebar',
	editorInput: { resource: botsResource, label: title.value, readOnly: true, showBreadcrumbs: false },
};

registerSingleton(IBotsViewState, BotsViewState, InstantiationType.Delayed);

SessionsViewRegistry.registerViewContainer({
	id: botsNavigationId, title: title.value, location: ViewContainerLocation.Sidebar, order: 6,
});
SessionsViewRegistry.registerViews(botsNavigationId, [{
	id: viewId, title: title.value, ctorDescriptor: new SyncDescriptor(BotView), canToggleVisibility: false,
}]);
registerEditorPane({
	id: BotsEditor.ID, name: title.value,
	canOpen: input => input.resource.scheme === botsResource.scheme ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(BotsEditor),
});

registerAction2(class OpenBots extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.bots', title, icon: Lxicon.bot, f1: true,
			precondition: SessionsWorkspaceModeContext.isEqualTo('code'),
			toggled: BotsPageContext.isEqualTo(true),
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 25, when: SessionsWorkspaceModeContext.isEqualTo('code') },
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		if (source !== 'restore' && accessor.get(IContextKeyService).getValue(SessionsWorkspaceModeContext.key) !== 'code') return;
		await accessor.get(ISessionsEntryService).openEntry(botsEntry, undefined, source === 'restore' ? { source } : undefined);
	}
});

registerWorkbenchContribution('sessions.contrib.botsSearch', WorkbenchPhase.BlockRestore, accessor => {
	const bots = accessor.get(IBotsViewState);
	const layout = accessor.get(ISessionsEntryService);
	const log = accessor.get(ILogService);
	const results = bots.entries.map<readonly SearchResult[]>(entries => entries.map(bot => ({
		id: `bot:${bot.id}`, category: 'bots', title: bot.title, description: bot.description, icon: Lxicon.bot,
		target: {
			kind: 'contributed',
			// An accepted result is an explicit handoff from the current mode to the Bots entry.
			open: () => layout.openEntry(botsEntry, () => {
				bots.activeBot.set(bots.entries.get().some(entry => entry.id === bot.id) ? bot.id : 'user', undefined);
				return botsEntry;
			}),
		},
	})));
	return accessor.get(ISessionsSearchService).registerSource(results, () => bots.refreshUserBots().catch(error => {
		if (!isCancellationError(error)) log.warn('Failed to load personal Bots for Search', error);
	}));
});

registerWorkbenchContribution('sessions.contrib.bots.advisor', WorkbenchPhase.BlockRestore, accessor => {
	const chat = accessor.get(IChatService);
	return accessor.get(ISessionsManagementService).registerAgentBotRequestHandler(BotAgentRole.Advisor, {
		validate: ({ contexts, skills }) => {
			if (contexts?.length || skills?.length) {
				throw new Error(localize('sessions.projectBots.textOnly', 'Send this Bot a text message. It uses the context already in the task.'));
			}
		},
		submit: async (thread, { text }) => {
			if (thread.turns.some(turn => turn.status !== 'completed' && turn.status !== 'failed' && turn.status !== 'interrupted')) {
				throw new Error(localize('sessions.projectBots.advisorBusy', 'Wait for the current turn to finish before asking Advisor.'));
			}
			await chat.consultAdvisor({
				sessionId: thread.sessionId, threadId: thread.threadId, expectedSequence: thread.sequence, question: text.trim(),
			});
		},
	});
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Bots,
	defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize('sessions.bots.verbosityInvalid', 'Bots accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('sessions.bots.verbosityTitle', 'Bots Accessibility Help'),
		description: localize('sessions.bots.verbosityDescription', 'Announce how to open accessibility help when the Bots page receives focus.'),
	},
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 130, name: `sessionsBots.${type}`, when: ContextKeyExpr.has(botsFocusContext),
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument);
			const pane = accessor.get(IEditorPart).activePane;
			const view = accessor.get(IViewsService).getActiveViewWithId<BotView>(viewId);
			const sidebar = view?.hasFocus() ? view : undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.Bots, { type }, () => {
				if (type === AccessibleViewType.Help) {
					return localize('sessions.bots.help', 'Bots groups conversations by assistant. Each bot row includes its latest message when available. Select Chat or Code in the window title bar to return to that workspace. Use Back to return to the previous page. Use the Activity Bar to open another Code page. Use Up and Down Arrow to move through the tree, then Enter or Space to open a bot or thread. Use Left and Right Arrow to collapse or expand bot groups. In the sidebar title, choose Create Bot and enter a name, description and instructions. Select your Bot in the sidebar and choose New Conversation to chat on this page. Choose Edit Bot to update its description and instructions for future conversations and mentions. Choose Delete Bot to remove its definition and project memberships. Existing conversations remain available in Code. {0} In Advisor, choose Ask Advisor to get a second opinion on the active Code conversation. Start an Issue task or choose a workspace agent to open a Code draft. <keybinding:editor.action.accessibleView> reads the current region.', Array.from(BotRegistry.getBots(), bot => bot.help).join(' '));
				}
				return sidebar?.getAccessibleContent() ?? (pane instanceof BotsEditor ? pane.getAccessibleContent(focused) : '');
			}, () => {
				if (isHTMLElement(focused) && focused.isConnected) focused.focus();
				else if (pane instanceof BotsEditor) pane.focus();
			}, AccessibilityVerbositySettingId.Bots);
		},
	});
}
