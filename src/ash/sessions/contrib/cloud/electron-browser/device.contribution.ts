import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { CloudSettingsSectionId } from '../../../../platform/cloud/common/cloud.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { registerDeviceActions } from './deviceActions.js';
import { DeviceSettings } from './deviceSettings.js';

registerDeviceActions();
registerSettingsSection({
	id: 'ash-cloud-devices', categoryId: CloudSettingsSectionId, host: 'sessions', loadOnMount: true,
	model: new SyncDescriptor(DeviceSettings),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
