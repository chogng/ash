import { localize, localize2 } from '../../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { Extensions, type IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../browser/editor.js';
import { EditorPaneMatch } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { registerHookConfigurationEditorActions } from '../promptSyntax/hookActions.js';
import { AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID } from './aiCustomizationManagement.js';
import { AICustomizationManagementEditor } from './aiCustomizationManagementEditor.js';
import { AICustomizationManagementEditorInput } from './aiCustomizationManagementEditorInput.js';

registerHookConfigurationEditorActions();

registerEditorPane({
	id: AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID,
	name: localize('hooks.managementTitle', 'Agent Customizations: Hooks'),
	canOpen: input => input.resource.scheme === 'ash-customizations' && input.resource.path === '/hooks' ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => {
		if (!options.instantiationService) { throw new Error('Hooks management requires Workbench services'); }
		return options.instantiationService.createInstance(AICustomizationManagementEditor);
	},
});

registerAction2(class OpenCustomizationManagementEditor extends Action2 {
	constructor() { super({ id: 'aiCustomization.openManagementEditor', title: localize2('hooks.managementTitle', 'Agent Customizations: Hooks'), f1: true }); }
	public override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new AICustomizationManagementEditorInput(), { pinned: true });
	}
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.HooksSettings,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError('Hooks accessibility verbosity must be boolean'); }
		return value;
	},
});
