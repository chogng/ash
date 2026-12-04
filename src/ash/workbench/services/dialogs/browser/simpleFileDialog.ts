import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { getWorkspaceRemoteAuthority, hasWorkspaceFileExtension, IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { createSshRemoteWorkspaceUri, getRemoteWorkspacePath } from '../../../../platform/remote/common/remote.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { IOpenDialogOptions, ISaveDialogOptions } from '../../../../platform/dialogs/common/dialogs.js';

/** Selects an absolute path on the active SSH host. */
export class SimpleFileDialog {
	constructor(
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) { }

	async showOpenDialog(options: IOpenDialogOptions): Promise<readonly URI[] | undefined> {
		const workspaceFile = options.canSelectFolders !== true;
		const resource = await this.pickPath(options, workspaceFile ? 'open' : 'folder');
		return resource && [resource];
	}

	showSaveDialog(options: ISaveDialogOptions): Promise<URI | undefined> {
		return this.pickPath(options, 'save');
	}

	private async pickPath(options: { title?: string; defaultUri?: URI; }, type: 'folder' | 'open' | 'save'): Promise<URI | undefined> {
		const current = this.workspace.getWorkspace();
		const authority = getWorkspaceRemoteAuthority(current);
		if (!authority?.startsWith('ssh+')) throw new Error('Remote path selection requires an SSH window');
		const host = authority.slice(4);
		const parse = (path: string) => createSshRemoteWorkspaceUri(host, path);
		const prompt = type === 'folder' ? localize('dialog.remoteFolderPath', 'Enter an absolute folder path on the current remote host.')
			: localize('dialog.remoteWorkspacePath', 'Enter an absolute workspace file path on {0}.', host);
		const value = await this.quickInput.input({
			title: options.title ?? (type === 'folder' ? localize('dialog.openFolder', 'Open Folder') : localize('workspace.openFile', 'Open Workspace from File...')),
			placeHolder: prompt,
			value: options.defaultUri?.scheme === 'ash-remote' ? getRemoteWorkspacePath(options.defaultUri)
				: type === 'open' && current.configuration?.scheme === 'ash-remote' ? getRemoteWorkspacePath(current.configuration)
					: current.folders[0] ? getRemoteWorkspacePath(current.folders[0].uri) : '',
			validateInput: async path => {
				try {
					const resource = parse(path);
					if (type === 'open' && !hasWorkspaceFileExtension(resource)) return localize('workspace.invalidExtension', 'Expected an .ash-workspace or .code-workspace file');
					return undefined;
				} catch { return prompt; }
			},
		});
		return value === undefined || current !== this.workspace.getWorkspace() ? undefined : parse(value);
	}
}
