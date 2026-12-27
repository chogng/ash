import '../../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { Event } from '../../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IQuickInputService, type IQuickPick, type IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { IChatSpeechToTextService } from '../../../browser/speechToText/chatSpeechToTextService.js';
import { SELECT_MICROPHONE_COMMAND } from '../../../browser/speechToText/micButtonMenuActions.js';
import { DictationConfiguration } from '../../../common/constants.js';
import { IChatWidgetService } from '../../../browser/chat.js';
import { registerChatSpeechToTextActions, ToggleChatSpeechToTextAction } from '../../../browser/actions/chatSpeechToTextActions.js';

const commands = [
	'workbench.action.chat.cancelSpeechToText',
	'workbench.action.chat.toggleSpeechToText',
	'workbench.action.chat.holdToSpeechToText',
	SELECT_MICROPHONE_COMMAND,
	'workbench.action.chat.showSpeechToTextIntroduction',
];

suite('Chat speech action registration', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('imports are inert; explicit registration exposes commands and releases them together', async () => {
		for (const id of commands) assert.equal(CommandsRegistry.getCommand(id), undefined);
		using services = new InstantiationService();
		services.registerInstance(IChatWidgetService, {
			lastFocusedWidget: undefined, getAllWidgets: () => [],
		} as unknown as IChatWidgetService);
		const registration = registerChatSpeechToTextActions();
		try {
			for (const id of commands) assert.ok(CommandsRegistry.getCommand(id), id);
			await services.invokeFunction(CommandsRegistry.getCommand(ToggleChatSpeechToTextAction.ID)!);
		} finally {
			registration.dispose();
		}
		for (const id of commands) assert.equal(CommandsRegistry.getCommand(id), undefined);
		using restored = registerChatSpeechToTextActions();
		await services.invokeFunction(CommandsRegistry.getCommand(ToggleChatSpeechToTextAction.ID)!);
	});

	test('microphone selection ignores disconnected inputs and only switches live dictation after acceptance', async () => {
		using services = new InstantiationService();
		using registration = registerChatSpeechToTextActions();
		using aria = setARIAContainer(document.body);
		using input = new TestQuickInputService({ container: document.body });
		const changes: string[] = [];
		services.registerInstance(IQuickInputService, input);
		services.registerInstance(IChatWidgetService, { lastFocusedWidget: undefined } as unknown as IChatWidgetService);
		services.registerInstance(IConfigurationService, {
			getValue: () => 'unplugged',
			updateValue: async (key: string, value: string) => { changes.push(key, value); },
		} as unknown as IConfigurationService);
		services.registerInstance(IChatSpeechToTextService, {
			isBusy: true,
			switchMicrophone: async (_window: Window, device: string) => { changes.push('switch', device); },
		} as unknown as IChatSpeechToTextService);
		for (const accept of [false, true]) {
			const shown = new Promise<void>(resolve => Event.once(input.onShow)(resolve));
			const pending = services.invokeFunction(CommandsRegistry.getCommand(SELECT_MICROPHONE_COMMAND)!);
			await shown;
			const picker = input.currentQuickInput as IQuickPick<IQuickPickItem & { deviceId: string; }>;
			assert.equal(picker.items.length, 1);
			assert.equal(picker.activeItems[0].deviceId, '');
			if (accept) await input.accept();
			else await input.cancel();
			await pending;
			assert.deepEqual(changes, accept ? [DictationConfiguration.inputDevice, '', 'switch', ''] : []);
		}
	});

	test('a conflicting command rolls back only this registration attempt', () => {
		const held = 'workbench.action.chat.holdToSpeechToText';
		using existing = CommandsRegistry.register(held, () => undefined);
		const handler = CommandsRegistry.getCommand(held);
		assert.throws(() => registerChatSpeechToTextActions(), /already registered/);
		assert.equal(CommandsRegistry.getCommand(held), handler);
		for (const id of commands.filter(id => id !== held)) assert.equal(CommandsRegistry.getCommand(id), undefined);
	});
});
