import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IAutomationService } from '../../../../workbench/services/automation/common/automationService.js';
import { IAutomationRunner } from '../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { IAutomationDialogService } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { ProviderAutomationService } from '../../../../workbench/contrib/sessions/browser/automations/providerAutomationService.js';
import { AutomationRunner } from '../../../../workbench/contrib/sessions/browser/automations/automationRunner.js';
import { AutomationDialogService } from './automationDialogService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { localize } from '../../../../nls.js';

for (const { key, defaultValue, title, description } of [{
	key: 'sessions.automations.notifyOnSuccess',
	defaultValue: false,
	title: localize('automations.notifySuccess', 'Notify when a run succeeds'),
	description: localize('automations.notifyDescription', 'Show a notification in this window when a scheduled task succeeds.'),
}, {
	key: 'sessions.automations.notifyOnFailure',
	defaultValue: true,
	title: localize('automations.notifyFailure', 'Notify when a run fails'),
	description: localize('automations.notifyFailureDescription', 'Show a notification in this window when a scheduled task fails. Requests for input always trigger a notification.'),
}]) {
	Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
		key,
		scope: ConfigurationScope.APPLICATION,
		defaultValue,
		parse: value => {
			if (typeof value !== 'boolean') throw new TypeError(localize('automations.notificationBoolean', 'Run completion notifications must be a boolean.'));
			return value;
		},
		setting: { valueType: 'boolean', title, description },
	});
}

registerSingleton(IAutomationService, ProviderAutomationService, InstantiationType.Delayed);

registerSingleton(IAutomationRunner, AutomationRunner, InstantiationType.Delayed);

registerSingleton(IAutomationDialogService, AutomationDialogService, InstantiationType.Delayed);
