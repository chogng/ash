import { getKeybindingLabel } from '../../../../../base/common/keybindingLabels.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { Separator, type IAction } from '../../../../../base/common/actions.js';
import type { IDisposable } from '../../../../../base/common/lifecycle.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import type { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { OpenKeyboardShortcutsCommandId } from '../../../preferences/common/preferences.js';
import { localize } from '../../../../../nls.js';
import { DictationConfiguration } from '../../common/constants.js';
import { CONFIGURE_DICTATION_INSTRUCTIONS_ACTION_ID } from '../actions/configureVoiceInstructionsAction.js';
import { SHOW_DICTATION_ONBOARDING_COMMAND } from './dictationOnboarding.js';

export const SELECT_MICROPHONE_COMMAND = 'workbench.action.chat.selectSpeechToTextMicrophone';

// Keep visibility and disable actions in Settings until the toolbar can restore a hidden mic.
const micButtonContextMenuEnabled = false;

function action(id: string, label: string, run: () => unknown, checked?: boolean): IAction {
	return { id, label, tooltip: label, enabled: true, checked, run };
}

export function createDictationSettingsAction(commands: ICommandService, label: string): IAction {
	return action('chat.dictation.openSettings', label, () => commands.executeCommand('workbench.action.openManagement', 'dictation'));
}

export function createSelectMicrophoneAction(commands: ICommandService, label: string): IAction {
	return action(SELECT_MICROPHONE_COMMAND, label, () => commands.executeCommand(SELECT_MICROPHONE_COMMAND));
}

export function getDictationContextMenuActions(commandService: ICommandService, configurationService: IConfigurationService, keybindingService: IKeybindingService, keybindingCommandId: string): IAction[] {
	const shown = configurationService.getValue<boolean>(DictationConfiguration.showButton) !== false;
	const configure = localize('dictation.configureShortcut', 'Configure Keybinding');
	const command = (id: string, label: string) => action(id, label, () => commandService.executeCommand(id));
	return Separator.join([
		{
			id: `configureKeybinding/${keybindingCommandId}`, label: configure, enabled: true,
			get tooltip() {
				const binding = keybindingService.lookupKeybinding(keybindingCommandId);
				return binding ? getKeybindingLabel(binding) : configure;
			},
			run: () => commandService.executeCommand(OpenKeyboardShortcutsCommandId, `@command:${keybindingCommandId}`),
		},
		action('chat.dictation.toggleButton', localize('dictation.microphoneButton', 'Microphone Button'), () => configurationService.updateValue(DictationConfiguration.showButton, !shown), shown),
		action('chat.dictation.disable', localize('dictation.disable', 'Disable'), async () => {
			await commandService.executeCommand('workbench.action.chat.cancelSpeechToText');
			await configurationService.updateValue(DictationConfiguration.enabled, false);
		}),
	], [
		createDictationSettingsAction(commandService, localize('dictation.menu.settings', 'Open Settings')),
		command(CONFIGURE_DICTATION_INSTRUCTIONS_ACTION_ID, localize('dictation.configureInstructions', 'Configure Instructions')),
		command(SHOW_DICTATION_ONBOARDING_COMMAND, localize('dictation.showIntroduction', 'Show Introduction')),
		createSelectMicrophoneAction(commandService, localize('dictation.menu.selectMicrophone', 'Select Microphone')),
	]);
}

export function addMicButtonContextMenuListener(container: HTMLElement, getActions: () => IAction[], contextMenuService: IContextMenuService): IDisposable {
	return addDisposableListener(container, 'contextmenu', event => {
		event.preventDefault();
		event.stopPropagation();
		if (!micButtonContextMenuEnabled) return;
		contextMenuService.showContextMenu({ getAnchor: () => ({ x: event.clientX, y: event.clientY, targetWindow: container.ownerDocument.defaultView! }), getActions });
	});
}
