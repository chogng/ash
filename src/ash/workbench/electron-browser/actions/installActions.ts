import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../base/common/errors.js';
import { localize, localize2 } from '../../../nls.js';
import { Action2 } from '../../../platform/actions/common/actions.js';
import { IDialogService, type IConfirmationDialogOptions, type IConfirmationDialogResult } from '../../../platform/dialogs/common/dialogs.js';
import type { ServicesAccessor } from '../../../platform/instantiation/common/instantiation.js';
import type { IShellCommandService } from '../../../platform/native/common/nativeHost.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../platform/progress/common/progress.js';
import { INativeHostService } from '../../common/services.js';

const shellCommandCategory = localize2('workbench.cli.category', 'Shell Command');

async function runShellCommand(
	accessor: ServicesAccessor,
	title: string,
	operation: (host: IShellCommandService, decision?: IConfirmationDialogResult) => Promise<string>,
	confirmation?: IConfirmationDialogOptions,
): Promise<string | undefined> {
	const dialogs = accessor.get(IDialogService);
	const host = accessor.get(INativeHostService);
	const progress = accessor.get(IProgressService);
	try {
		const decision = confirmation && await dialogs.confirm(confirmation);
		if (decision && !decision.confirmed) return undefined;
		return await progress.withProgress({ location: ProgressLocation.Notification, title }, () => operation(host, decision));
	} catch (error) {
		if (!isCancellationError(error)) await dialogs.error(toErrorMessage(error));
		return undefined;
	}
}

export class InstallShellScriptAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.installCommandLine',
			title: localize2('workbench.cli.install', 'Install Ash CLI'),
			category: shellCommandCategory,
			f1: true,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<string | undefined> {
		const notifications = accessor.get(INotificationService);
		const launcher = await runShellCommand(accessor, localize('workbench.cli.installing', 'Installing Ash CLI…'), host => host.installShellCommand(), {
			message: localize('workbench.cli.confirmInstall', 'Install Ash CLI on this computer?'),
			detail: localize('workbench.cli.installDetail', 'The installer downloads Ash CLI from GitHub and verifies the package. Ash CLI is required to continue a conversation in the terminal.'),
			primaryButton: localize('workbench.cli.installButton', 'Install'),
		});
		if (launcher) notifications.info(localize('workbench.cli.ready', 'Ash CLI is available at {0}.', launcher));
		return launcher;
	}
}

export class UpdateShellScriptAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.updateCommandLine',
			title: localize2('workbench.cli.update', 'Update Ash CLI'),
			category: shellCommandCategory,
			f1: true,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const notifications = accessor.get(INotificationService);
		const result = await runShellCommand(accessor, localize('workbench.cli.updating', 'Checking for Ash CLI updates…'), host => host.updateShellCommand());
		if (result) notifications.info(result);
	}
}

export class UninstallShellScriptAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.uninstallCommandLine',
			title: localize2('workbench.cli.uninstall', 'Uninstall Ash CLI'),
			category: shellCommandCategory,
			f1: true,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const dialogs = accessor.get(IDialogService);
		const report = await runShellCommand(accessor, localize('workbench.cli.uninstalling', 'Scheduling Ash CLI removal…'), (host, decision) => host.uninstallShellCommand(decision?.checkboxChecked === true), {
			message: localize('workbench.cli.confirmUninstall', 'Uninstall Ash CLI from this computer?'),
			detail: localize('workbench.cli.uninstallDetail', 'Close terminals running Ash CLI first. The desktop app, shared data, worktrees and profiles of unknown ownership will be kept.'),
			checkbox: { label: localize('workbench.cli.removeData', 'Permanently delete CLI-only data, including settings, credentials, history, attachments and extensions'), checked: false },
			primaryButton: localize('workbench.cli.uninstallButton', 'Uninstall'),
			destructive: true,
		});
		if (report) await dialogs.info(localize('workbench.cli.scheduled', 'Ash CLI removal scheduled'), report);
	}
}
