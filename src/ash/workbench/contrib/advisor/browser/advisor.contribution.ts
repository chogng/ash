import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { registerManagementSection } from '../../../services/management/browser/managementSections.js';
import { AdvisorConfigurationPicker, CONFIGURE_ADVISOR_COMMAND_ID } from './advisor.js';
import { AdvisorSettingsModel } from './advisorSettingsModel.js';

registerManagementSection({
	id: 'chat.advisor', categoryId: 'agents', model: new SyncDescriptor(AdvisorSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.ChatModelConfiguration,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatModelConfiguration,
});

registerAction2(class ConfigureAdvisorAction extends Action2 {
	constructor() {
		super({
			id: CONFIGURE_ADVISOR_COMMAND_ID,
			title: localize2('advisor.configure', 'Configure Advisor'),
			precondition: ChatContextKeys.enabled.isEqualTo(true),
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IInstantiationService).createInstance(AdvisorConfigurationPicker).show([]);
	}
});
