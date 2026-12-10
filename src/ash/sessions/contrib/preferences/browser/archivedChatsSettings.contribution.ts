import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerManagementSection } from '../../../../workbench/services/management/browser/managementSections.js';
import { ArchivedChatsSettingsModel } from './archivedChatsSettingsModel.js';

registerManagementSection({
	id: 'archived-chats',
	categoryId: 'archived-chats',
	host: 'sessions',
	loadOnMount: true,
	model: new SyncDescriptor(ArchivedChatsSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
