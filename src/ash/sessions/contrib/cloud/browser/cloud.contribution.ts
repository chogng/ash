import { Disposable } from '../../../../base/common/lifecycle.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { CloudPrivateChatSettingId, CloudServerSettingId, CloudSettingsSectionId, parseCloudServerOrigin } from '../../../../platform/cloud/common/cloud.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { bindCloudAccount, registerCloudAccountActions } from './cloudAccountMenu.js';
import { registerCloudActions } from './cloudActions.js';
import { ICloudService } from '../../../services/cloud/browser/cloud.js';
import { CloudService } from './cloudService.js';
import { CloudSettings } from './cloudSettings.js';

registerSingleton(ICloudService, CloudService, InstantiationType.Delayed);
registerCloudActions();
registerCloudAccountActions();
registerWorkbenchContribution('sessions.contrib.personalCloud', WorkbenchPhase.AfterRestored, accessor => {
	const cloud = accessor.get(ICloudService);
	if (!cloud.supportsPersonal) return Disposable.None;
	return bindCloudAccount(cloud, accessor.get(IContextKeyService), accessor.get(IHostService));
});

const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
registry.registerConfiguration({
	key: CloudServerSettingId,
	defaultValue: 'auto',
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse(value: unknown) {
		if (value === '' || value === 'auto') return value;
		const origin = parseCloudServerOrigin(value);
		if (!origin) throw new TypeError(localize('sessions.share.invalidOrigin', 'Enter an HTTPS service origin or an HTTP loopback origin for local testing.'));
		return origin;
	},
	setting: {
		valueType: 'text',
		placeholder: 'https://…',
		title: localize('sessions.cloud.server', 'Ash Cloud server'),
		description: localize('sessions.cloud.serverDetail', 'Use auto to resume a signed-in account, enter a self-hosted address, or leave empty to disable publishing.'),
	},
});
registry.registerConfiguration({
	key: CloudPrivateChatSettingId,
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
	id: 'ash-cloud-connection', categoryId: CloudSettingsSectionId, host: 'sessions', loadOnMount: true,
	model: new SyncDescriptor(CloudSettings),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
