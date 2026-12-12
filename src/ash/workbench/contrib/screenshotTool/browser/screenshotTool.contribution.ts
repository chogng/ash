import { isNative } from '../../../../base/common/platform.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { localize } from '../../../../nls.js';
import { ATTACH_APP_WINDOW_SCREENSHOT_COMMAND_ID, ChatConfiguration, ScreenshotCommandId } from '../../chat/common/constants.js';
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
import { localize2 } from '../../../../nls.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { getKeybindingLabel } from '../../../../base/common/keybindingLabels.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { registerSettingsSection } from '../../preferences/browser/settingsTreeModels.js';
import type { ManagementFormField, ManagementFormModel } from '../../../services/management/common/managementForms.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';

class ScreenshotShortcutSettings extends Disposable implements ManagementFormModel {
	get itemId(): string { return this.categoryId + '.shortcuts'; }
	readonly groupId = null;
	get onDidChange(): IKeybindingService['onDidUpdateKeybindings'] { return this.keybindings.onDidUpdateKeybindings; }
	get title(): string { return localize({ bundle: 'ash.settings', key: 'snapshot.shortcut' }, 'Keyboard shortcut'); }
	readonly description = '';
	get help(): string {
		if (this.categoryId === 'app-snapshots') {
			return localize('chat.appWindowScreenshots.shortcutHelp', 'Change Shortcut opens the key binding for Attach Screenshot of App Window. Turning off app window screenshots also disables this shortcut.');
		}
		return localize({ bundle: 'ash.settings', key: 'snapshot.shortcutHelp' }, 'Screenshot shortcuts\nUse Tab to reach Change Shortcut and press Enter to open this command in Keyboard Shortcuts. Changes apply to the shortcut shown here. Screen captures can be copied, saved, or added to chat. The background shortcut uses the same screen capture binding. Code images render selected editor text without screen recording permission. Escape closes help and restores focus.');
	}

	constructor(
		readonly categoryId: 'screenshot' | 'app-snapshots',
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@IPreferencesService private readonly preferences: IPreferencesService,
	) { super(); }

	get fields(): readonly ManagementFormField[] {
		const shortcuts = this.categoryId === 'app-snapshots' ? [
			['snapshot.window.shortcut', ATTACH_APP_WINDOW_SCREENSHOT_COMMAND_ID, localize('chat.attachAppWindowScreenshot', 'Attach Screenshot of App Window')],
		] as const : [
			['snapshot.screen.shortcut', ScreenshotCommandId, localize({ bundle: 'ash.settings', key: 'snapshot.screen' }, 'Screen capture')],
			['snapshot.code.shortcut', 'snapshot.code', localize({ bundle: 'ash.settings', key: 'snapshot.code' }, 'Code images')],
		] as const;
		return shortcuts.map(([id, command, label]) => {
			const binding = this.keybindings.lookupKeybinding(command);
			return {
				id, settingId: id, kind: 'action', presentation: 'setting', enabled: true, label,
				description: binding ? getKeybindingLabel(binding) : localize({ bundle: 'ash.settings', key: 'snapshot.unassigned' }, 'Not set'),
				actionLabel: localize({ bundle: 'ash.settings', key: 'snapshot.changeShortcut' }, 'Change Shortcut'),
				run: () => this.preferences.openGlobalKeybindingSettings(false, { query: `@command:${command}` }),
			};
		});
	}
}

registerSettingsSection({
	id: 'screenshot.shortcuts', categoryId: 'screenshot', host: 'workbench',
	model: new SyncDescriptor(ScreenshotShortcutSettings, ['screenshot']),
	accessibleViewProviderId: AccessibleViewProviderId.ChatScreenshot, accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatScreenshot,
});

if (isNative) {
	registerSettingsSection({
		id: 'app-snapshots.shortcuts', categoryId: 'app-snapshots', host: 'sessions',
		model: new SyncDescriptor(ScreenshotShortcutSettings, ['app-snapshots']),
		accessibleViewProviderId: AccessibleViewProviderId.ChatScreenshot, accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatScreenshot,
	});
}

const configurationRegistry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
function parseWindowScreenshotToggle(value: unknown): boolean {
	if (typeof value !== 'boolean') { throw new TypeError(localize('chat.appWindowScreenshots.invalid', 'The app window screenshot setting must be a boolean.')); }
	return value;
}

configurationRegistry.registerConfiguration<boolean>({
	key: ChatConfiguration.AppWindowScreenshotsEnabled,
	defaultValue: true,
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'boolean' },
	parse: parseWindowScreenshotToggle,
	setting: {
		valueType: 'boolean',
		get title() { return localize('chat.appWindowScreenshots.title', 'App window screenshots'); },
		get description() { return localize('chat.appWindowScreenshots.description', 'Capture and annotate another app window before attaching it to a chat draft.'); },
	},
});

configurationRegistry.registerConfiguration<'frontmost' | 'pick'>({
	key: ChatConfiguration.AppWindowScreenshotTarget,
	defaultValue: 'frontmost',
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'string', enum: ['frontmost', 'pick'] },
	parse(value: unknown): 'frontmost' | 'pick' {
		if (value === 'frontmost' || value === 'pick') { return value; }
		throw new TypeError(localize('chat.appWindowScreenshots.invalidTarget', 'Choose a window capture method.'));
	},
	setting: {
		included: isNative,
		valueType: 'select',
		get title() { return localize('chat.appWindowScreenshots.target', 'Window to capture'); },
		get description() { return localize('chat.appWindowScreenshots.targetDescription', 'Applies to the screenshot shortcut and command. The attachment menu always opens the window list.'); },
		get options() {
			return [
				{ value: 'frontmost', label: localize('chat.appWindowScreenshots.frontmost', 'Frontmost window') },
				{ value: 'pick', label: localize('chat.appWindowScreenshots.pick', 'Choose each time') },
			] as const;
		},
	},
});

configurationRegistry.registerConfiguration<boolean>({
	key: ChatConfiguration.AppWindowScreenshotGlobalShortcut,
	defaultValue: true,
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'boolean' },
	parse: parseWindowScreenshotToggle,
	setting: {
		included: isNative,
		valueType: 'boolean',
		get title() { return localize('chat.appWindowScreenshots.globalShortcut', 'Use shortcut in other apps'); },
		get description() { return localize('chat.appWindowScreenshots.globalDescription', 'Allow the app window screenshot shortcut to work while Ash is in the background.'); },
	},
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
