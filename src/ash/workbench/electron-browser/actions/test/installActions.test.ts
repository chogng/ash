import assert from 'node:assert/strict';
import { test } from 'mocha';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { IDialogService, type IConfirmationDialogOptions } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import type { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { NATIVE_HOST_SHELL_COMMAND_CHANNEL } from '../../../../platform/native/common/nativeHost.js';
import { nativeHostIpcRoutes, type INativeHostMainService } from '../../../../platform/native/electron-main/nativeHostIpc.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { INativeHostService } from '../../../common/services.js';
import { CommandService } from '../../../services/commands/common/commandService.js';
import '../../desktop.contribution.js';

test('desktop CLI commands use the native host and keep uninstall scheduling distinct from completion', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	const install = 'workbench.action.installCommandLine';
	const update = 'workbench.action.updateCommandLine';
	const uninstall = 'workbench.action.uninstallCommandLine';
	for (const id of [install, update, uninstall]) {
		const entries = MenusRegistry.getMenuItems(MenuId.CommandPalette).filter(item => 'command' in item && item.command.id === id);
		assert.equal(entries.length, 1);
	}

	let confirmed = false;
	let removeData = false;
	const confirmations: IConfirmationDialogOptions[] = [];
	const results: unknown[] = [];
	services.registerInstance(IDialogService, {
		confirm: async options => { confirmations.push(options); return { confirmed, checkboxChecked: removeData }; },
		info: async (message, detail) => { results.push([message, detail]); },
		error: async message => { results.push(message); },
	} as IDialogService);
	services.registerInstance(INotificationService, { info: message => { results.push(message); } } as INotificationService);
	services.registerInstance(IProgressService, {
		_serviceBrand: undefined,
		withProgress: async (options, task) => {
			assert.equal(options.location, ProgressLocation.Notification);
			return task({ report() { } });
		},
	});

	const calls: unknown[] = [];
	let available: string | undefined;
	const route = nativeHostIpcRoutes({
		resolveShellCommand: async () => available,
		installShellCommand: async () => available = '/tools/ash',
		updateShellCommand: async () => {
			if (!available) throw new Error('Missing launcher');
			return 'Already current';
		},
		uninstallShellCommand: async purge => {
			assert.equal(purge === true, removeData);
			return 'Report in /reports/uninstall.json';
		},
	} as INativeHostMainService).find(route => route.channel === NATIVE_HOST_SHELL_COMMAND_CHANNEL)!;
	for (const invalid of [undefined, 'constructor', 'isAdmin', 'uninstall', { args: ['--purge'] }, ['installShellCommand', '/tmp/script']]) {
		assert.throws(() => route.validate(invalid), /Invalid shell command operation/);
	}
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'ash');
	Object.defineProperty(globalThis, 'ash', {
		configurable: true, value: {
			ipcRenderer: {
				invoke: async (channel: string, value: unknown) => {
					assert.equal(channel, route.channel);
					calls.push(value);
					return route.invoke(route.validate(value));
				},
			}
		}
	});
	try {
		const { createNativeHostApi } = await import('../../../../platform/native/electron-browser/nativeHostApi.js');
		const host = createNativeHostApi({ getChannel: () => ({}) } as unknown as IMainProcessService);
		services.registerInstance(INativeHostService, host);
		assert.equal(await commands.executeCommand(install), undefined);
		await commands.executeCommand(uninstall);
		assert.equal(confirmations[1]?.destructive, true);
		assert.equal(confirmations[1]?.checkbox?.checked, false);
		assert.deepEqual(calls, []);
		assert.equal(await host.resolveShellCommand(), undefined);
		await commands.executeCommand(update);
		assert.deepEqual(results, ['Missing launcher']);
		confirmed = true;
		assert.equal(await commands.executeCommand(install), '/tools/ash');
		assert.equal(await host.resolveShellCommand(), '/tools/ash');
		await commands.executeCommand(update);
		await commands.executeCommand(uninstall, '--purge');
		assert.deepEqual(calls, ['resolveShellCommand', 'updateShellCommand', 'installShellCommand', 'resolveShellCommand', 'updateShellCommand', 'uninstallShellCommand']);
		assert.deepEqual(results.slice(1), ['Ash CLI is available at /tools/ash.', 'Already current', ['Ash CLI removal scheduled', 'Report in /reports/uninstall.json']]);
		removeData = true;
		await commands.executeCommand(uninstall);
		assert.equal(calls.at(-1), 'uninstallShellCommandAndData');
	} finally {
		if (previous) Object.defineProperty(globalThis, 'ash', previous);
		else Reflect.deleteProperty(globalThis, 'ash');
	}
});
