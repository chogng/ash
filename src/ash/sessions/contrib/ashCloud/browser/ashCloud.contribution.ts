import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ashCloudPrivateChat, ashCloudSection, ashCloudServer, cloudOrigin } from '../../../../platform/ashCloud/common/ashCloud.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { registerAshCloudActions } from './ashCloudActions.js';
import { AshCloudService, IAshCloudService } from './ashCloudService.js';
import { AshCloudSettings } from './ashCloudSettings.js';

registerSingleton(IAshCloudService, AshCloudService, InstantiationType.Delayed);
registerAshCloudActions();

const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
registry.registerConfiguration({
	key: ashCloudServer,
	defaultValue: '',
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse(value: unknown) {
		if (value === '') return '';
		const origin = cloudOrigin(value);
		if (!origin) throw new TypeError(localize('sessions.share.invalidOrigin', 'Enter an HTTPS service origin or an HTTP loopback origin for local testing.'));
		return origin;
	},
	setting: {
		valueType: 'text',
		placeholder: 'https://…',
		title: localize('sessions.cloud.server', 'Ash Cloud server'),
		description: localize('sessions.cloud.serverDetail', 'Use one HTTPS address for Share, Sites and Files. Leave empty to disable publishing.'),
	},
});
registry.registerConfiguration({
	key: ashCloudPrivateChat,
	defaultValue: false,
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse(value: unknown) {
		if (typeof value !== 'boolean') throw new TypeError('Expected a boolean');
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('sessions.cloud.private', 'Open shared chats only in Ash'),
		description: localize('sessions.cloud.privateDetail', 'Use the private Ash Cloud listener for chat links. Recipients need Ash and network access.'),
	},
});

registerSettingsSection({
	id: 'ash-cloud-connection', categoryId: ashCloudSection, host: 'sessions', loadOnMount: true,
	model: new SyncDescriptor(AshCloudSettings),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
