import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { Menus } from '../../../browser/menus.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import { ISymphonyService, SymphonyService, SymphonyNavigationId, SymphonyMonitorResource } from './symphonyService.js';
import { SymphonyTasksView, SymphonyMonitorEditor, symphonyAccessibleContent } from './symphonyViews.js';

registerSingleton(ISymphonyService, SymphonyService, InstantiationType.Delayed);

const configuration = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
configuration.registerConfiguration({
	key: AccessibilityVerbositySettingId.Symphony, defaultValue: true,
	parse: value => { if (typeof value !== 'boolean') { throw new TypeError('Symphony accessibility verbosity must be boolean'); } return value; },
	setting: { valueType: 'boolean', title: localize('symphony.verbosityTitle', 'Symphony accessibility help'), description: localize('symphony.verbosityDescription', 'Announce keyboard help when Symphony controls receive focus.') },
});

SessionsViewRegistry.registerViewContainer({ id: SymphonyNavigationId, title: 'Symphony', location: ViewContainerLocation.Sidebar, order: 7 });
SessionsViewRegistry.registerViews(SymphonyNavigationId, [{ id: SymphonyNavigationId + '.view', title: 'Symphony', ctorDescriptor: new SyncDescriptor(SymphonyTasksView), canToggleVisibility: false }]);
registerEditorPane({ id: 'sessions.editor.symphony', name: 'Symphony', canOpen: input => input.resource.scheme === 'ash-symphony' ? EditorPaneMatch.Default : EditorPaneMatch.None, create: options => options.instantiationService!.createInstance(SymphonyMonitorEditor) });

async function openSymphony(accessor: ServicesAccessor, source?: 'restore'): Promise<void> {
	const symphony = accessor.get(ISymphonyService);
	await symphony.refresh();
	await accessor.get(IAgentWindowService).openEntry({
		id: 'symphony', agentWindowMode: 'current', activityContext: 'sessions.activity.symphonySelected', content: 'editor',
		showEditorTabs: false,
		sidebarContainerId: SymphonyNavigationId, restoreCommand: 'sessions.open.symphony', focus: 'editor',
		editorInput: { resource: SymphonyMonitorResource, label: 'Symphony', readOnly: true, showBreadcrumbs: false },
	}, undefined, source ? { source } : undefined);
}

registerAction2(class OpenSymphony extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.symphony', title: localize2('symphony.title', 'Symphony'), f1: true, icon: Lxicon.kanban,
			precondition: AgentWindowModeContext.isEqualTo('code'),
			toggled: { condition: ContextKeyExpr.has('sessions.activity.symphonySelected'), icon: Lxicon.kanbanFilled },
			menu: { id: Menus.ActivityBar, group: 'more', order: 40, when: AgentWindowModeContext.isEqualTo('code') }
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		if (source !== 'restore' && accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'code') return;
		await openSymphony(accessor, source === 'restore' ? source : undefined);
	}
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 100, name: `sessionsSymphony${type}`, when: ContextKeyExpr.has('sessionsSymphonyFocused'), getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			const symphony = accessor.get(ISymphonyService);
			const github = accessor.get(IGitHubService);
			return new AccessibleContentProvider(AccessibleViewProviderId.Symphony, { type },
				() => type === AccessibleViewType.Help ? localize('symphony.help', 'Symphony dispatches issues inside Ash. New issue uses the built-in local workflow by default. Choose an execution folder if no project is open. Press Enter in the issue title to add it to the backlog, or choose Create and dispatch. Select a GitHub workflow to pull issues. In manual dispatch mode, pulled issues stay in To do. Filter the sidebar list by source and press Enter to reveal an issue on the board. Use the arrow keys to move between cards and Enter to inspect issue details, the Agent conversation and linked pull requests. A finished local run moves to In review. Complete accepts the result. Pause stops the current Turn. Resume keeps the same conversation. Pausing dispatch prevents new executions. Closing the page leaves scheduling active. <keybinding:editor.action.accessibleView> reads the board and issue details as text.') : symphonyAccessibleContent(symphony, github),
				() => focused?.focus(), AccessibilityVerbositySettingId.Symphony);
		}
	});
}
