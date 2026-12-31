import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CloudSettingsSectionId } from '../../../../platform/cloud/common/cloud.js';
import type { CloudPeer, DeviceClient } from '../../../../platform/cloud/common/cloudDevices.js';
import { ICloudHostService } from '../../../../platform/cloud/common/cloudHost.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { OpenSettingsCommandId } from '../../../../workbench/contrib/preferences/common/preferences.js';

// Literal argv on every OS. Preserve backslashes in Windows paths. Shell
// operators only have meaning if the user explicitly starts a shell.
export function commandArguments(line: string): string[] {
	const args: string[] = [];
	let quote = '', part = '', started = false;
	for (const ch of line) {
		if (quote) {
			if (ch === quote) quote = '';
			else part += ch;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
			started = true;
		} else if (/\s/u.test(ch)) {
			if (started) args.push(part);
			part = '';
			started = false;
		} else {
			started = true;
			part += ch;
		}
	}
	if (started) args.push(part);
	return !quote && args[0] ? args : [];
}

export function deviceLabel(peer: CloudPeer): string {
	return peer.name + ' · ' + (peer.os === 'macos' ? 'macOS' : peer.os === 'windows' ? 'Windows' : 'Linux');
}

export async function submitJob(client: DeviceClient, input: IQuickInputService, peer: CloudPeer, test: boolean): Promise<string | undefined> {
	const line = await input.input({
		title: test ? localize('cloudDevice.testTitle', 'Test a Git project on {0}', deviceLabel(peer)) : localize('cloudDevice.runTitle', 'Run on {0}', deviceLabel(peer)),
		placeHolder: test ? localize('cloudDevice.example', 'cargo test --locked · Choose a Git folder next')
			: localize('cloudDevice.argv', 'git --version · Quote arguments with spaces'),
		validateInput: async value => commandArguments(value).length ? undefined : localize('cloudDevice.invalid', 'Enter a program and close any open quotes.'),
	});
	if (!line) return;
	const command = commandArguments(line);
	if (!command.length) return;
	return (await client({ op: 'run', target: peer.id, test, command }))?.id;
}

export function registerDeviceActions(): void {
	for (const op of ['test', 'exec', 'jobs'] as const) {
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: 'ashCloud.device.' + op, f1: true,
					title: op === 'test' ? localize2('cloudDevice.testCommand', 'Ash Cloud: Test Project on Device…')
						: op === 'exec' ? localize2('cloudDevice.execCommand', 'Ash Cloud: Run Command on Device…')
							: localize2('cloudDevice.jobsCommand', 'Ash Cloud: Remote Devices and Jobs'),
				});
			}
			override async run(accessor: ServicesAccessor) {
				const client = accessor.get(ICloudHostService).device;
				const input = accessor.get(IQuickInputService);
				const commands = accessor.get(ICommandService);
				const notifications = accessor.get(INotificationService);
				const settings = () => commands.executeCommand(OpenSettingsCommandId, { section: CloudSettingsSectionId });
				if (!client || op === 'jobs') { await settings(); return; }
				const state = await client({ op: 'status' });
				const available = state?.directory?.peers.filter(peer => peer.os && !peer.busy);
				if (!available?.length) {
					notifications.info(localize('cloudDevice.noReady', 'No device is ready. Check remote access on the other computer.'));
					await settings();
					return;
				}
				const items = available.map(peer => ({ label: deviceLabel(peer), description: peer.id.slice(0, 8), peer }));
				const selected = await input.pick(items, { title: localize('cloudDevice.environment', 'Execution environment'), activeItem: items.find(item => item.peer.id === state?.target?.id) });
				if (!selected) return;
				await client({ op: 'select', id: selected.peer.id });
				const id = await submitJob(client, input, selected.peer, op === 'test');
				if (id) notifications.notify({
					severity: Severity.Info,
					message: localize('cloudDevice.submitted', 'Started {0} on {1}.', id.slice(4, 12), deviceLabel(selected.peer)),
					actions: { primary: [{ id: 'ashCloud.device.jobs', enabled: true, tooltip: '', label: localize('cloudDevice.showJobs', 'View jobs'), run: settings }] },
				});
			}
		});
	}
}
