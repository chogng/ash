import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import '../../browser/chat.shared.contribution.js';
import { Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry, type ICommandService } from '../../../../../platform/commands/common/commands.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import { registerTestVoiceInputServices } from '../../../../test/common/testDictationServices.js';
import type { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { initializeTestLocalization } from '../../../../services/localization/test/common/localizationTestUtils.js';
import { getDictationContextMenuActions } from '../../browser/speechToText/micButtonMenuActions.js';

suite('Dictation microphone menu', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('A manual introduction without a visible chat explains where to open it', async () => {
		using services = new InstantiationService();
		using notifications = new TestNotificationService();
		services.registerInstance(INotificationService, notifications);
		registerTestVoiceInputServices(services);
		await services.invokeFunction(CommandsRegistry.getCommand('workbench.action.chat.showSpeechToTextIntroduction')!);
		assert.deepEqual(notifications.model.getNotifications().map(item => item.message), ['Open a chat to see the dictation introduction.']);
	});

	for (const locale of ['en', 'zh-CN']) test(`Dictation actions target the matching commands and preserve their groups (${locale})`, async () => {
		initializeTestLocalization(locale);
		try {
			using configuration = new InMemoryConfigurationService();
			const calls: unknown[][] = [];
			const commands: ICommandService = {
				onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None,
				async executeCommand<T>(id: string, ...args: unknown[]) {
					calls.push([id, ...args]);
					return undefined as T;
				},
			};
			const bindings = { lookupKeybinding: () => undefined } as unknown as IKeybindingService;
			const menu = () => getDictationContextMenuActions(commands, configuration, bindings, 'workbench.action.chat.toggleSpeechToText');
			const actions = menu();
			assert.deepEqual(actions.map(item => item.label), locale === 'en'
				? ['Configure Keybinding', 'Microphone Button', 'Disable', '', 'Open Settings', 'Configure Instructions', 'Show Introduction', 'Select Microphone']
				: ['配置快捷键', '麦克风按钮', '禁用', '', '打开设置', '配置听写指令', '显示介绍', '选择麦克风']);
			assert.equal(actions[1].checked, true);
			await actions[1].run();
			assert.equal(configuration.getValue('dictation.showButton'), false);
			assert.equal(configuration.getValue('dictation.enabled'), true);
			assert.equal(menu()[1].checked, false);
			await menu()[1].run();
			assert.equal(configuration.getValue('dictation.showButton'), true);
			for (const item of [actions[0], ...actions.slice(4)]) await item.run();
			assert.deepEqual(calls, [
				['workbench.action.openKeyboardShortcuts', '@command:workbench.action.chat.toggleSpeechToText'],
				['workbench.action.openManagement', 'dictation'],
				['workbench.action.chat.configureDictationInstructions'],
				['workbench.action.chat.showSpeechToTextIntroduction'],
				['workbench.action.chat.selectSpeechToTextMicrophone'],
			]);
			for (const item of actions.slice(5)) assert.ok(CommandsRegistry.getCommand(item.id));
			const disabling = actions[2].run();
			assert.deepEqual(calls.at(-1), ['workbench.action.chat.cancelSpeechToText']);
			assert.equal(configuration.getValue('dictation.enabled'), true);
			await disabling;
			assert.equal(configuration.getValue('dictation.enabled'), false);
		} finally { initializeTestLocalization('en'); }
	});
});
