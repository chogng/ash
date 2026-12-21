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
import { DiscussionsPageContext, AgentWindowModeContext } from '../../../common/contextkeys.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntry } from '../../../services/agentWindow/common/agentWindowService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ISessionsSearchService } from '../../search/browser/searchService.js';
import type { SearchResult } from '../../search/browser/searchModel.js';
import { discussionsResource, discussionsTitle } from './bot.js';
import { PaneComposite } from '../../../../workbench/browser/panecomposite.js';
import { BotView } from './botView.js';
import { botsFocusContext } from './botsAccessibility.js';
import { BotsEditor } from './botsEditor.js';
import { BotsViewState, IBotsViewState } from './botsViewState.js';
import { COLLAB_CONTAINER_ID } from '../../../../workbench/contrib/collab/common/collab.js';
import { DiscussionTurns, IDiscussionTurns } from './discussionTurns.js';
import { Discussions, IDiscussions } from './discussions.js';
import './media/bots.css';

const discussionsNavigationId = 'sessions.navigation.discussions';
const viewId = discussionsNavigationId + '.view';
const discussionsEntry: IAgentWindowEntry = {
	id: 'discussions', agentWindowMode: 'code', activityContext: DiscussionsPageContext.key,
	content: 'editor', detailsContainerId: COLLAB_CONTAINER_ID, showDetailsByDefault: false, sidebarContainerId: discussionsNavigationId, showEditorTabs: false,
	restoreCommand: 'sessions.open.discussions', focus: 'sidebar',
	editorInput: { resource: discussionsResource, label: discussionsTitle.value, readOnly: true, showBreadcrumbs: false },
};

registerSingleton(IDiscussionTurns, DiscussionTurns, InstantiationType.Delayed);
registerSingleton(IDiscussions, Discussions, InstantiationType.Delayed);
registerSingleton(IBotsViewState, BotsViewState, InstantiationType.Delayed);

// The directory replaces the list in the same sidebar title slot.
class DiscussionsSidebar extends PaneComposite {
	override getTitle(): string { return this.panes[0]?.paneTitle ?? this.title; }
}

SessionsViewRegistry.registerViewContainer({
	ctorDescriptor: new SyncDescriptor(DiscussionsSidebar),
	id: discussionsNavigationId, title: discussionsTitle.value, location: ViewContainerLocation.Sidebar, order: 6,
});
SessionsViewRegistry.registerViews(discussionsNavigationId, [{
	id: viewId, title: discussionsTitle.value, ctorDescriptor: new SyncDescriptor(BotView), canToggleVisibility: false,
}]);
registerEditorPane({
	id: BotsEditor.ID, name: discussionsTitle.value,
	canOpen: input => input.resource.scheme === discussionsResource.scheme ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(BotsEditor),
});

registerAction2(class OpenDiscussions extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.discussions', title: discussionsTitle, icon: Lxicon.commentDiscussion, f1: true,
			precondition: AgentWindowModeContext.isEqualTo('code'),
			toggled: DiscussionsPageContext.isEqualTo(true),
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 25, when: AgentWindowModeContext.isEqualTo('code') },
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		if (source !== 'restore' && accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'code') return;
		await accessor.get(IAgentWindowService).openEntry(discussionsEntry, undefined, entryOpenOptions(source));
	}
});

CommandsRegistry.register('sessions.discussions.openBot', (accessor, id: unknown) => {
	if (typeof id !== 'string' || !id.trim()) throw new TypeError('Invalid bot identity');
	const agentWindow = accessor.get(IAgentWindowService);
	const bots = accessor.get(IBotsViewState);
	const discussions = accessor.get(IDiscussions);
	return agentWindow.openEntry(discussionsEntry, () => {
		if (bots.entries.get().some(entry => entry.id === id)) discussions.open(id);
		else bots.selectDefault();
		return discussionsEntry;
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
			open: () => commands.executeCommand('sessions.discussions.openBot', bot.id),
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
		title: localize('sessions.bots.verbosityTitle', 'Discussions Accessibility Help'),
		description: localize('sessions.bots.verbosityDescription', 'Announce how to open accessibility help when Discussions receives focus.'),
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
					return localize('sessions.bots.help', 'Open a conversation or choose Contacts to find people and Bots. In a group, mention a Bot with @ to request a reply. In a private Bot session, start a message with @ and choose a role to ask the current agent to delegate a task and report back here. Use Up and Down Arrow to move between roles and Enter to open one. Press Shift+F10 for role actions, or choose Create Bot in Contacts. Press Enter to send or Shift+Enter for a new line. <keybinding:editor.action.accessibleView> reads the current region.');
				}
				return sidebar?.getAccessibleContent() ?? (pane instanceof BotsEditor ? pane.getAccessibleContent(focused) : '');
			}, () => {
				if (isHTMLElement(focused) && focused.isConnected) focused.focus();
				else if (pane instanceof BotsEditor) pane.focus();
			}, AccessibilityVerbositySettingId.Bots);
		},
	});
}
