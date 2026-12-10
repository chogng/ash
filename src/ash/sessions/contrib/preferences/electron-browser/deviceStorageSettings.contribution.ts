import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerManagementSection } from '../../../../workbench/services/management/browser/managementSections.js';
import { DeviceStorageSettingsModel } from '../browser/deviceStorageSettingsModel.js';

registerManagementSection({
	id: 'device-storage',
	categoryId: 'storage',
	host: 'sessions',
	loadOnMount: true,
	model: new SyncDescriptor(DeviceStorageSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
