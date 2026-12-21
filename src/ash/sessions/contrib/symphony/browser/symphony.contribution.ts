import { getActiveElement } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import './symphonyActions.js';
import { ISymphonyService, SymphonyService, SymphonyNavigationId, SymphonyProjectsViewId } from './symphonyService.js';
import { SymphonyMonitorEditor, SymphonyProjectsView, symphonyAccessibleContent } from './symphonyViews.js';

registerSingleton(ISymphonyService, SymphonyService, InstantiationType.Delayed);

const configuration = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
configuration.registerConfiguration({
	key: AccessibilityVerbositySettingId.Symphony, defaultValue: true,
	parse: value => { if (typeof value !== 'boolean') { throw new TypeError('Symphony accessibility verbosity must be boolean'); } return value; },
	setting: { valueType: 'boolean', title: localize('symphony.verbosityTitle', 'Symphony accessibility help'), description: localize('symphony.verbosityDescription', 'Announce keyboard help when Symphony controls receive focus.') },
});

const title = localize('symphony.title', 'Symphony');
SessionsViewRegistry.registerViewContainer({ id: SymphonyNavigationId, title, location: ViewContainerLocation.Sidebar, order: 7 });
SessionsViewRegistry.registerViews(SymphonyNavigationId, [{ id: SymphonyProjectsViewId, title, ctorDescriptor: new SyncDescriptor(SymphonyProjectsView), canToggleVisibility: false }]);
registerEditorPane({ id: 'sessions.editor.symphony', name: title, canOpen: input => input.resource.scheme === 'ash-symphony' ? EditorPaneMatch.Default : EditorPaneMatch.None, create: options => options.instantiationService!.createInstance(SymphonyMonitorEditor) });

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 100, name: `sessionsSymphony${type}`, when: ContextKeyExpr.has('sessionsSymphonyFocused'), getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			const symphony = accessor.get(ISymphonyService);
			const github = accessor.get(IGitHubService);
			const editor = accessor.get(IEditorService).activeEditorPane;
			return new AccessibleContentProvider(AccessibleViewProviderId.Symphony, { type },
				() => type === AccessibleViewType.Help ? localize('symphony.help', 'Symphony dispatches issues inside Ash. Choose New project or search and sort projects. Name the project, choose a team or Bots and use Space to change Pin to sidebar. Press Enter in the name field to create the project. Use the arrow keys and Enter to open a project card. Choose Projects in the title bar to return to the project list. Choose Switch project to search for another board. Pinned projects appear above Projects. Use Tab to reach Sort By and New project in the Projects header. Press Shift+F10 on the Projects header for the same actions. On a project row, use Tab to reach its actions and the Left and Right Arrow keys to move between them. Press Shift+F10 to open the menu. Project actions in the title bar also lets you pin, edit, archive or delete a project. Restore archived projects in Settings. Deleted projects cannot be restored. For a project without issues, choose New issue or Pull issues. For a GitHub repository, choose labels or All open issues before pulling. Fetch labels loads the list on demand. After the first issue appears, type in Filter issues to search by title, identifier, source, workflow, label, assignee, creator or milestone. Choose Active, Backlog or All issues to change the issue set. Use column actions to hide a status and Hidden columns to show it again. Agent opens the issue team settings. Tab to Display options to switch between list and board, group or sort issues, and choose visible properties. Escape returns focus to the button. Reset restores the project default. Set default for everyone shares the current view with this project. Choose an execution folder if the project has none. Press Enter in the issue title to add it to the backlog, or choose Create and dispatch. Synced issues follow the dispatch settings in Symphony. In Symphony settings, configure sync and dispatch for a connected repository. Feature development waits in Human review for plan approval before implementation. Use the arrow keys to move between cards and Enter to inspect issue details, the Agent session and linked pull requests. A finished local run moves to Human review. Complete accepts the result. Pause stops the current Turn. Resume keeps the same session. Closing the page leaves scheduling active. <keybinding:editor.action.accessibleView> reads the board and issue details as text.') : symphonyAccessibleContent(symphony, github, editor instanceof SymphonyMonitorEditor ? editor.viewFilters : undefined),
				() => focused?.focus(), AccessibilityVerbositySettingId.Symphony);
		}
	});
}
