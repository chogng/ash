import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { Menus } from '../../../browser/menus.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import { CustomizeEditorPane } from './customizeEditor.js';
import { CUSTOMIZE_NAVIGATION_CONTAINER, CUSTOMIZE_NAVIGATION_VIEW } from './customizeWidget.js';
import { connectorsSection } from './customizeConnectorsSection.js';
import { ACADEMY_PACKAGE_ID, isAcademyExtension } from '../../../../workbench/contrib/extensions/common/academyExtension.js';
import { pluginsSection, registerEditorPlugin } from './customizePluginsSection.js';
import { customizeSectionRegistry } from './customizeSectionRegistry.js';
import { skillsSection } from './customizeSkillsSection.js';
import { CustomizeView } from './views/customizeView.js';

registerEditorPlugin({ id: ACADEMY_PACKAGE_ID, source: 'ash', matches: isAcademyExtension });
customizeSectionRegistry.register(pluginsSection);
customizeSectionRegistry.register(skillsSection);
customizeSectionRegistry.register(connectorsSection);

SessionsViewRegistry.registerViewContainer({
	id: CUSTOMIZE_NAVIGATION_CONTAINER, title: localize('customize.title', 'Customize'), location: ViewContainerLocation.Sidebar, order: 8,
});
SessionsViewRegistry.registerViews(CUSTOMIZE_NAVIGATION_CONTAINER, [{
	id: CUSTOMIZE_NAVIGATION_VIEW, title: localize('customize.title', 'Customize'),
	ctorDescriptor: new SyncDescriptor(CustomizeView), canToggleVisibility: false,
}]);

registerEditorPane({
	id: 'sessions.editor.customize', name: localize('customize.title', 'Customize'),
	canOpen: input => input.resource.scheme === 'ash-customize' ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(CustomizeEditorPane, pluginsSection.id),
});

registerAction2(class OpenCustomize extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.customize', title: localize2('customize.title', 'Customize'), icon: Lxicon.briefcase, f1: true,
			toggled: { condition: ContextKeyExpr.has('sessions.activity.customizeSelected'), icon: Lxicon.briefcaseFilled },
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 50 },
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		const entries = accessor.get(IAgentWindowService);
		const editors = accessor.get(IEditorPart);
		await entries.openEntry({
			id: 'customize', agentWindowMode: 'current', activityContext: 'sessions.activity.customizeSelected', content: 'editor', showEditorTabs: false,
			sidebarContainerId: CUSTOMIZE_NAVIGATION_CONTAINER,
			restoreCommand: 'sessions.open.customize', focus: 'editor',
			editorInput: {
				resource: URI.from({ scheme: 'ash-customize', path: '/page' }), label: localize('customize.title', 'Customize'),
				showBreadcrumbs: false, readOnly: true, capabilities: EditorInputCapabilities.CannotClose,
			},
		}, undefined, source === 'restore' ? { source } : undefined);
		if (!isRecord(source) || !(editors.activePane instanceof CustomizeEditorPane)) return;
		const { category, collection, query } = source;
		if (typeof category === 'string' && (collection === 'yours' || collection === 'discover')
			&& (query === undefined || typeof query === 'string')) {
			editors.activePane.widget?.openCatalog(category, collection, query);
		}
	}
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Customize, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Customize accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean', title: localize('customize.verbosityTitle', 'Customize accessibility help'),
		description: localize('customize.verbosityDescription', 'Announce how to open keyboard help when Customize receives focus.'),
	},
});
