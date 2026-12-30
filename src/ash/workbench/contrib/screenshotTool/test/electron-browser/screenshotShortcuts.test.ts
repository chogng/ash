import assert from 'node:assert/strict';
import { suite, suiteSetup, suiteTeardown, test } from 'mocha';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Keybinding, logicalKey, resolveKeybinding, type ResolvedKeybinding } from '../../../../../base/common/keybindings.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { resetNlsResolver } from '../../../../../nls.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import type { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import type { ILogService } from '../../../../../platform/log/common/log.js';
import { GLOBAL_KEYBINDING_UPDATE_CHANNEL, GLOBAL_KEYBINDING_TRIGGER_CHANNEL, type GlobalKeybindingResult } from '../../../../../platform/globalKeybindings/common/globalKeybindings.js';
import { SCREENSHOT_ATTACH_CHANNEL } from '../../../../../platform/screenshot/common/screenshot.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import type { IScreenshotToolService } from '../../browser/screenshotTool.js';
import type { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { initializeTestLocalization } from '../../../../services/localization/test/common/localizationTestUtils.js';
import { ScreenshotCommandId, ScreenshotShortcutId, ScreenshotGlobalShortcutSetting } from '../../common/constants.js';
import type { IImageEditorService } from '../../../../services/imageEditor/common/imageEditorService.js';

class TestScreenshotToolService implements IScreenshotToolService {
	declare readonly _serviceBrand: undefined;
	isSupported = true;
	readonly accessibilityHelp = '';
	async edit(): Promise<never> { return assert.fail('Checking a shortcut must not open the editor'); }
	async capture(): Promise<never> { return assert.fail('Checking a shortcut must not capture the screen'); }
	async show(): Promise<never> { return assert.fail('Checking a shortcut must not open the editor'); }
}

suite('Desktop screenshot shortcut policy', () => {
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'ash');
	let Contribution: typeof import('../../electron-browser/screenshotShortcuts.js').ScreenshotShortcut;
	let response: GlobalKeybindingResult | Error;
	const requests: unknown[] = [];
	const listeners = new Set<(value: unknown) => void>();
	const triggers = new Set<(value: unknown) => void>();
	suiteSetup(async () => {
		Object.defineProperty(globalThis, 'ash', {
			configurable: true, value: {
				ipcRenderer: {
					invoke: async (channel: string, request: unknown) => {
						assert.equal(channel, GLOBAL_KEYBINDING_UPDATE_CHANNEL); requests.push(request);
						if (response instanceof Error) throw response;
						return response;
					},
					on: (channel: string, listener: (value: unknown) => void) => {
						assert.ok([SCREENSHOT_ATTACH_CHANNEL, GLOBAL_KEYBINDING_TRIGGER_CHANNEL].includes(channel));
						const group = channel === SCREENSHOT_ATTACH_CHANNEL ? listeners : triggers;
						group.add(listener);
						return { dispose: () => { group.delete(listener); } };
					},
				}
			}
		});
		Contribution = (await import('../../electron-browser/screenshotShortcuts.js')).ScreenshotShortcut;
	});
	suiteTeardown(() => { if (previous) Object.defineProperty(globalThis, 'ash', previous); else Reflect.deleteProperty(globalThis, 'ash'); });

	function fixture() {
		response = { available: false, activeLabel: '' }; requests.length = 0;
		const resources = new DisposableStore();
		const changes = resources.add(new Emitter<void>());
		const screenshots = new TestScreenshotToolService();
		const notifications = resources.add(new TestNotificationService());
		let global = false;
		let binding: ResolvedKeybinding | undefined = resolveKeybinding(Keybinding.single(logicalKey('a', { ctrlKey: true, metaKey: true })), OperatingSystem.Macintosh);
		const queries: unknown[] = [];
		const commands: string[] = [];
		const argumentsByCommand: unknown[][] = [];
		const contribution = resources.add(new Contribution(
			{ getValue: (key: string) => key === ScreenshotGlobalShortcutSetting && global, onDidChangeConfiguration: changes.event } as unknown as IConfigurationService,
			{ onDidUpdateKeybindings: changes.event, lookupKeybinding: () => binding } as unknown as IKeybindingService,
			{ executeCommand: async (id: string, ...args: unknown[]) => { commands.push(id); argumentsByCommand.push(args); } } as unknown as ICommandService,
			{ canAttach: true, attach: async () => { commands.push('attach'); } } as unknown as IImageEditorService,
			{ error: () => { } } as unknown as ILogService, screenshots, notifications,
			{ openGlobalKeybindingSettings: async (textual, options) => { queries.push([textual, options]); } } as IPreferencesService,
		));
		return { notifications, contribution, queries, commands, argumentsByCommand, disableScreenshotTool: () => { screenshots.isSupported = false; }, check: () => contribution.checkShortcut(), set global(value: boolean) { global = value; }, set binding(value: ResolvedKeybinding | undefined) { binding = value; }, [Symbol.dispose]: () => resources.dispose() };
	}

	test('conflicts retain the active shortcut and Chat receives only a completed screenshot', async () => {
		using value = fixture();
		await value.check();
		assert.deepEqual(value.notifications.model.getNotifications(), []);
		value.global = true; response = { available: false, activeLabel: 'Control+Command+A' };
		await value.check();
		const warning = value.notifications.model.getNotifications()[0]!;
		assert.match(warning.message, /previous shortcut still works: Control\+Command\+A/);
		await warning.actions!.primary![0].run();
		assert.deepEqual(value.queries, [[false, { query: `@command:${ScreenshotCommandId}` }]]);
		await value.check();
		assert.equal(value.notifications.model.getNotifications()[0], warning);
		value.notifications.model.remove(warning.id);
		await value.check();
		assert.deepEqual(value.notifications.model.getNotifications(), []);
		response = { available: false, activeLabel: 'Control+Command+B' };
		await value.check();
		assert.match(value.notifications.model.getNotifications()[0]!.message, /Control\+Command\+B/);
		const png = new Uint8Array(33);
		png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1]);
		for (const listener of listeners) { assert.throws(() => listener({ id: ScreenshotShortcutId }), /Invalid image PNG/); listener(png); }
		assert.deepEqual(value.commands, ['attach']);
		response = { available: true, activeLabel: 'Control+Command+B' };
		await value.check();
		assert.deepEqual(value.notifications.model.getNotifications(), []);
		value.disableScreenshotTool(); response = { available: false, activeLabel: '' };
		await value.check();
		assert.equal((requests.at(-1) as { global: boolean; }).global, false);
		assert.deepEqual(value.notifications.model.getNotifications(), []);
		value.contribution.dispose();
		assert.equal(listeners.size, 0);
		assert.deepEqual(requests.at(-1), { id: ScreenshotShortcutId, commandId: ScreenshotCommandId, accelerator: '', label: '', global: false });
	});

	test('an unsupported chord retains the active lease until the shortcut is removed', async () => {
		using value = fixture();
		value.global = true;
		value.binding = resolveKeybinding(new Keybinding([logicalKey('b', { ctrlKey: true }), logicalKey('c', { ctrlKey: true })]));
		response = { available: false, activeLabel: '⌃⌘A' };
		await value.check();
		assert.equal((requests.at(-1) as { global: boolean; }).global, true);
		assert.match(value.notifications.model.getNotifications()[0]!.message, /⌃⌘A/);
		value.binding = undefined;
		response = { available: false, activeLabel: '' };
		await value.check();
		assert.equal((requests.at(-1) as { global: boolean; }).global, false);
		for (const trigger of triggers) trigger({ id: ScreenshotShortcutId });
		assert.deepEqual(value.commands, []);
	});

	test('native permission fallback invokes the standalone entry and ignores unrelated leases', async () => {
		using value = fixture();
		value.global = true;
		for (const trigger of triggers) {
			trigger(undefined);
			trigger({ id: 'other' });
			trigger({ id: ScreenshotShortcutId, image: new Uint8Array() });
		}
		assert.deepEqual(value.commands, []);
		for (const trigger of triggers) trigger({ id: ScreenshotShortcutId });
		assert.deepEqual(value.commands, [ScreenshotCommandId]);
		assert.deepEqual(value.argumentsByCommand, [[]]);
		value.contribution.dispose();
		assert.equal(triggers.size, 0);
	});

	test('only the capture shortcut is registered and a late trigger is ignored after disabling it', async () => {
		using value = fixture();
		value.global = true;
		response = { available: true, activeLabel: '⌃⌘A' };
		await value.check();
		assert.equal(requests.length, 1);
		const binding = requests[0] as { id: string; commandId: string; global: boolean; };
		assert.equal(binding.id, ScreenshotShortcutId);
		assert.equal(binding.commandId, ScreenshotCommandId);
		assert.equal(binding.global, true);
		value.global = false;
		await value.check();
		assert.deepEqual(requests.at(-1), { ...binding, global: false });
		for (const trigger of triggers) trigger({ id: binding.id });
		assert.deepEqual(value.commands, []);
	});

	test('registration failures and their edit action use the Chinese catalog', async () => {
		initializeTestLocalization('zh-CN');
		try {
			using value = fixture(); value.global = true;
			response = { available: false, activeLabel: '⌃⌘A' };
			await value.check();
			assert.match(value.notifications.model.getNotifications()[0]!.message, /无法注册全局快照快捷键/);
			value.binding = undefined;
			await value.check();
			assert.deepEqual(value.notifications.model.getNotifications(), []);
			value.binding = resolveKeybinding(Keybinding.chord(logicalKey('k'), logicalKey('c')), OperatingSystem.Macintosh);
			await value.check();
			assert.match(value.notifications.model.getNotifications()[0]!.message, /此快照快捷键无法全局使用/);
			response = new Error('Host unavailable');
			await value.check();
			const warning = value.notifications.model.getNotifications()[0]!;
			assert.match(warning.message, /无法启用全局快照快捷键/);
			assert.equal(warning.actions!.primary![0].label, '修改快捷键');
		} finally { resetNlsResolver(); }
	});
});
