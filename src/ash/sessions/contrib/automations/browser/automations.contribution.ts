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
import { Extensions as WorkbenchExtensions, type ConfigurationKeyValuePairs, type IConfigurationMigrationRegistry } from '../../../../workbench/common/configuration.js';
import { SCHEDULED_TASK_NOTIFICATIONS_SETTING, type ScheduledTaskNotificationMode } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<ScheduledTaskNotificationMode>({
	key: SCHEDULED_TASK_NOTIFICATIONS_SETTING,
	scope: ConfigurationScope.APPLICATION,
	defaultValue: 'needsInput',
	schema: { type: 'string', enum: ['needsInput', 'always', 'off'] },
	parse(value) {
		if (value === 'needsInput' || value === 'always' || value === 'off') return value;
		throw new TypeError(localize('automations.invalidNotificationMode', 'Choose when to receive scheduled task notifications.'));
	},
	setting: {
		valueType: 'select',
		get title() { return localize('automations.notifications', 'Scheduled task notifications'); },
		get description() { return localize('automations.notificationsDescription', 'By default, alerts appear only when a task needs approval or input. Choose “Always” to include successful and failed runs.'); },
		get options() {
			return [
				{ value: 'needsInput', label: localize('automations.notifyNeedsInput', 'When input is needed') },
				{ value: 'always', label: localize('automations.notifyAlways', 'Always') },
				{ value: 'off', label: localize('automations.notifyNever', 'Never') },
			] as const;
		},
	},
});

const legacySuccess = 'sessions.automations.notifyOnSuccess';
const legacyFailure = 'sessions.automations.notifyOnFailure';
Registry.as<IConfigurationMigrationRegistry>(WorkbenchExtensions.ConfigurationMigration).registerConfigurationMigrations(
	[legacySuccess, legacyFailure].map(key => ({
		key,
		migrateFn(_value, read): ConfigurationKeyValuePairs {
			const success = read(legacySuccess);
			const failure = read(legacyFailure);
			if ([success, failure].some(value => value !== undefined && typeof value !== 'boolean')) return [];
			const changes: ConfigurationKeyValuePairs = [[legacySuccess, { value: undefined }], [legacyFailure, { value: undefined }]];
			if (read(SCHEDULED_TASK_NOTIFICATIONS_SETTING) === undefined) {
				// Requests for input were always enabled. Only carry over explicit opt-ins to result notifications.
				changes.push([SCHEDULED_TASK_NOTIFICATIONS_SETTING, { value: success === true || failure === true ? 'always' : 'needsInput' }]);
			}
			return changes;
		},
	})),
);

registerSingleton(IAutomationService, ProviderAutomationService, InstantiationType.Delayed);

registerSingleton(IAutomationRunner, AutomationRunner, InstantiationType.Delayed);

registerSingleton(IAutomationDialogService, AutomationDialogService, InstantiationType.Delayed);
