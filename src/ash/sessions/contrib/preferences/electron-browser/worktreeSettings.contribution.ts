import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { WorktreeSettingsModel } from '../browser/worktreeSettingsModel.js';
import { RetainedDirectoriesModel } from '../browser/retainedDirectoriesModel.js';

registerSettingsSection({
	id: 'worktree-preferences',
	categoryId: 'worktrees',
	host: 'sessions',
	model: new SyncDescriptor(WorktreeSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});

registerSettingsSection({
	id: 'retained-directories',
	categoryId: 'worktrees',
	host: 'sessions',
	model: new SyncDescriptor(RetainedDirectoriesModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
