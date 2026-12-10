import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerManagementSection } from '../../../../workbench/services/management/browser/managementSections.js';
import { WorktreeSettingsModel } from '../browser/worktreeSettingsModel.js';

registerManagementSection({
	id: 'worktree-preferences',
	categoryId: 'worktrees',
	host: 'sessions',
	model: new SyncDescriptor(WorktreeSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
