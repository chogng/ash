import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { entryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { CustomizeView, parseCustomizeTarget } from './customizeView.js';
import { connectorsSection } from './customizeConnectorsSection.js';
import { pluginsSection } from './customizePluginsSection.js';
import { customizeSectionRegistry } from './customizeSectionRegistry.js';
import { skillsSection } from './customizeSkillsSection.js';

customizeSectionRegistry.register(pluginsSection);
customizeSectionRegistry.register(skillsSection);
customizeSectionRegistry.register(connectorsSection);

registerWorkbenchContribution('sessions.customizeView', WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(ICustomViewService).registerCustomView({
		id: CustomizeView.ID, ctor: new SyncDescriptor(CustomizeView, [pluginsSection.id, {}]),
		layout: 'catalog', scrollHeader: true, activityContext: 'sessions.activity.customizeSelected',
	}));

registerAction2(class OpenCustomize extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.customize', title: localize2('customize.title', 'Customize'), icon: Lxicon.briefcase, f1: true,
			toggled: { condition: ContextKeyExpr.has('sessions.activity.customizeSelected'), icon: Lxicon.briefcaseFilled },
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 50 },
		});
	}
	public override run(accessor: ServicesAccessor, source?: unknown): void {
		const target = parseCustomizeTarget(source);
		accessor.get(ICustomViewService).showCustomView(CustomizeView.ID, {
			preserveFocus: entryOpenOptions(source)?.preserveFocus,
			source: source === 'restore' ? source : undefined,
			state: target && JSON.stringify(target),
		});
	}
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Customize, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Customize accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		valueType: 'boolean', get title() { return localize('customize.verbosityTitle', 'Customize accessibility help'); },
		get description() { return localize('customize.verbosityDescription', 'Announce how to open keyboard help when Customize receives focus.'); },
	},
});
