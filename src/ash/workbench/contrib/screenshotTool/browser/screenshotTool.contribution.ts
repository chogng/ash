import { isNative } from '../../../../base/common/platform.js';
import { localize, localize2 } from '../../../../nls.js';
import { ScreenshotCommandId } from '../common/constants.js';
import { KeyMod, KeyCode } from '../../../../base/common/keyCodes.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import './screenshotToolConfiguration.js';
import { IScreenshotToolService } from './screenshotTool.js';
import { readCodeImageSelection } from '../../../services/imageEditor/browser/imageEditorSelection.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { EditorSemanticHighlightingConfiguration } from '../../../../editor/common/config/editorConfigurationSchema.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Action2, registerAction2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { getKeybindingLabel } from '../../../../base/common/keybindingLabels.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { registerSettingsSection } from '../../preferences/browser/settingsTreeModels.js';
import type { ManagementFormField, ManagementFormModel } from '../../../services/management/common/managementForms.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';

class ScreenshotShortcutSettings extends Disposable implements ManagementFormModel {
	readonly itemId = 'screenshot.shortcuts';
	readonly categoryId = 'screenshot';
	readonly groupId = null;
	get onDidChange(): IKeybindingService['onDidUpdateKeybindings'] { return this.keybindings.onDidUpdateKeybindings; }
	get title(): string { return localize({ bundle: 'ash.settings', key: 'snapshot.shortcut' }, 'Keyboard shortcut'); }
	readonly description = '';
	get help(): string {
		return localize({ bundle: 'ash.settings', key: 'snapshot.shortcutHelp' }, 'Screenshot shortcut\nPress the shortcut and drag to select a region. Press Enter or double-click the selection to copy it to the clipboard. Escape cancels the capture. Use Change Shortcut to set the same shortcut for Ash and other apps.');
	}

	constructor(
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@IPreferencesService private readonly preferences: IPreferencesService,
	) { super(); }

	get fields(): readonly ManagementFormField[] {
		const binding = this.keybindings.lookupKeybinding(ScreenshotCommandId);
		const id = 'snapshot.screen.shortcut';
		return [{
			id, settingId: id, kind: 'action', presentation: 'setting', enabled: true,
			label: localize({ bundle: 'ash.settings', key: 'snapshot.screen' }, 'Screen capture'),
			description: binding ? getKeybindingLabel(binding) : localize({ bundle: 'ash.settings', key: 'snapshot.unassigned' }, 'Not set'),
			actionLabel: localize({ bundle: 'ash.settings', key: 'snapshot.changeShortcut' }, 'Change Shortcut'),
			run: () => this.preferences.openGlobalKeybindingSettings(false, { query: `@command:${ScreenshotCommandId}` }),
		}];
	}
}

registerSettingsSection({
	id: 'screenshot.shortcuts', categoryId: 'screenshot', host: isNative ? undefined : 'workbench',
	model: new SyncDescriptor(ScreenshotShortcutSettings),
	accessibleViewProviderId: AccessibleViewProviderId.ChatScreenshot, accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatScreenshot,
});

registerAction2(class CaptureScreenshotAction extends Action2 {
	constructor() {
		super({
			id: ScreenshotCommandId,
			title: localize2('screenshot.captureScreen', 'Screenshot: Capture Screen'),
			f1: true,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyS,
				mac: { primary: KeyMod.WinCtrl | KeyMod.CtrlCmd | KeyCode.KeyA },
				weight: KeybindingWeight.WorkbenchContrib,
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IScreenshotToolService).show({}, new AbortController().signal);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'snapshot.code', title: localize2('screenshot.builtin.code.command', 'Screenshot: Create Code Image'), f1: true,
			precondition: ContextKeyExpr.has('editorHasSelection'),
			menu: { id: MenuId.EditorContext, when: ContextKeyExpr.has('editorHasSelection'), group: 'z_chat', order: 2 },
		});
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		const codeEditors = accessor.get(ICodeEditorService);
		const theme = accessor.get(IThemeService);
		const configuration = accessor.get(IConfigurationService);
		const editors = accessor.get(IScreenshotToolService);
		const signal = new AbortController().signal;
		const code = await readCodeImageSelection(codeEditors.getActiveCodeEditor(), theme.getColorTheme(), configuration.getValue<boolean | 'configuredByTheme'>(EditorSemanticHighlightingConfiguration), signal);
		await editors.show({ code }, signal);
	}
});
