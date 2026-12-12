import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

export function symphonyTemplates() {
	return [
		{ value: 'maintenance', label: localize('symphony.maintenance', 'Project maintenance') },
		{ value: 'development', label: localize('symphony.development', 'Feature development') },
	] as const;
}

export const defaultWorkflowSetting = Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: 'sessions.symphony.defaultWorkflow',
	scope: ConfigurationScope.APPLICATION,
	defaultValue: 'maintenance',
	schema: { type: 'string', enum: symphonyTemplates().map(template => template.value) },
	parse(value) {
		if (value === 'maintenance' || value === 'development') return value;
		throw new TypeError(localize('symphony.invalidDefault', 'Choose Project maintenance or Feature development.'));
	},
	setting: {
		included: false,
		valueType: 'select',
		get title() { return localize('symphony.defaultWorkflow', 'Default workflow for new issues'); },
		get description() { return localize('symphony.defaultHint', 'Project maintenance starts work on dispatch. Feature development waits for plan approval. Each new issue can use a different workflow.'); },
		get options() { return symphonyTemplates(); },
	},
});
