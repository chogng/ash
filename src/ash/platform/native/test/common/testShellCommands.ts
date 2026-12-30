import type { IShellCommandService } from '../../common/nativeHost.js';

function unexpected(): never { throw new Error('Unexpected Ash CLI operation'); }

export const unusedShellCommands: IShellCommandService = {
	resolveShellCommand: unexpected,
	installShellCommand: unexpected,
	updateShellCommand: unexpected,
	uninstallShellCommand: unexpected,
};
