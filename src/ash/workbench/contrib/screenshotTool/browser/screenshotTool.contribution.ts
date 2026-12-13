import { localize2 } from '../../../../nls.js';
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

registerAction2(class CaptureScreenshotAction extends Action2 {
	constructor() {
		super({
			id: ScreenshotCommandId,
			title: localize2('screenshot.captureScreen', 'Screen Snapshot'),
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
			id: 'snapshot.code', title: localize2('screenshot.builtin.code.command', 'Snapshot: Create Code Image'), f1: true,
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
