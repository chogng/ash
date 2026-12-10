import '../../advisor/browser/advisorActions.js';
import './roleActions.js';
import './userRoleActions.js';
import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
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
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../browser/menus.js';
import { BotsPageContext, AgentWindowModeContext } from '../../../common/contextkeys.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../services/agentWindow/common/agentWindowService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ISessionsSearchService } from '../../search/browser/searchService.js';
import type { SearchResult } from '../../search/browser/searchModel.js';
import { botsResource, botsTitle } from './bot.js';
import { BotView } from './botView.js';
import { botsFocusContext } from './botsAccessibility.js';
import { BotsEditor } from './botsEditor.js';
import { BotsViewState, IBotsViewState } from './botsViewState.js';
import './media/bots.css';

const botsNavigationId = 'sessions.navigation.bots';
const viewId = botsNavigationId + '.view';
const botsEntry: IAgentWindowEntry = {
	id: 'bots', agentWindowMode: 'code', activityContext: BotsPageContext.key,
	content: 'editor', sidebarContainerId: botsNavigationId, showEditorTabs: false,
	restoreCommand: 'sessions.open.bots', focus: 'sidebar',
	editorInput: { resource: botsResource, label: botsTitle.value, readOnly: true, showBreadcrumbs: false },
};

registerSingleton(IBotsViewState, BotsViewState, InstantiationType.Delayed);

SessionsViewRegistry.registerViewContainer({
	id: botsNavigationId, title: botsTitle.value, location: ViewContainerLocation.Sidebar, order: 6,
});
SessionsViewRegistry.registerViews(botsNavigationId, [{
	id: viewId, title: botsTitle.value, ctorDescriptor: new SyncDescriptor(BotView), canToggleVisibility: false,
}]);
registerEditorPane({
	id: BotsEditor.ID, name: botsTitle.value,
	canOpen: input => input.resource.scheme === botsResource.scheme ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(BotsEditor),
});

registerAction2(class OpenBots extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.bots', title: botsTitle, icon: Lxicon.bot, f1: true,
			precondition: AgentWindowModeContext.isEqualTo('code'),
			toggled: BotsPageContext.isEqualTo(true),
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 25, when: AgentWindowModeContext.isEqualTo('code') },
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		if (source !== 'restore' && accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'code') return;
		await accessor.get(IAgentWindowService).openEntry(botsEntry, undefined, source === 'restore' ? { source } : undefined);
	}
});

CommandsRegistry.register('sessions.show.bot', (accessor, id: unknown) => {
	if (typeof id !== 'string' || !id.trim()) throw new TypeError('Invalid bot identity');
	const agentWindow = accessor.get(IAgentWindowService);
	if (agentWindow.hostMode === 'chat') return agentWindow.open('code', { entry: { kind: 'bot', id } });
	const bots = accessor.get(IBotsViewState);
	return agentWindow.openEntry(botsEntry, () => {
		bots.activeBot.set(bots.entries.get().some(entry => entry.id === id) ? id : 'user', undefined);
		return botsEntry;
	});
});

registerWorkbenchContribution('sessions.contrib.botsSearch', WorkbenchPhase.BlockRestore, accessor => {
	const bots = accessor.get(IBotsViewState);
	const commands = accessor.get(ICommandService);
	const log = accessor.get(ILogService);
	const results = bots.entries.map<readonly SearchResult[]>(entries => entries.map(bot => ({
		id: `bot:${bot.id}`, category: 'bots', title: bot.title, description: bot.id.startsWith('user:') ? bot.description : undefined, icon: bot.icon,
		target: {
			kind: 'contributed',
			open: () => commands.executeCommand('sessions.show.bot', bot.id),
		},
	})));
	return accessor.get(ISessionsSearchService).registerSource(results, () => bots.refreshRoles().catch(error => {
		if (!isCancellationError(error)) log.warn('Failed to load personal Bots for Search', error);
	}));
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
					return localize('sessions.bots.help', 'Select a role to open its conversation. Start a message with @ and choose a role to ask the current agent to delegate a task and report back here. Use Up and Down Arrow to move between roles, Enter to open one, and Left or Right Arrow to collapse or expand a folder. Press Shift+F10 for role actions, or choose Create Bot in the sidebar. Press Enter to send or Shift+Enter for a new line. <keybinding:editor.action.accessibleView> reads the current region.');
				}
				return sidebar?.getAccessibleContent() ?? (pane instanceof BotsEditor ? pane.getAccessibleContent(focused) : '');
			}, () => {
				if (isHTMLElement(focused) && focused.isConnected) focused.focus();
				else if (pane instanceof BotsEditor) pane.focus();
			}, AccessibilityVerbositySettingId.Bots);
		},
	});
}
