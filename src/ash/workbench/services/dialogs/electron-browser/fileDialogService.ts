import { SimpleFileDialog } from '../browser/simpleFileDialog.js';
import { IWorkspaceContextService, getWorkspaceRemoteAuthority } from '../../../../platform/workspace/common/workspace.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { URI } from '../../../../base/common/uri.js';
import type { OpenDialogOptions } from '../../../../base/parts/sandbox/common/electronTypes.js';
import { localize } from '../../../../nls.js';
import {
	IDialogService,
	type IFileDialogService,
	type IOpenDialogOptions,
	type ISaveDialogOptions,
} from '../../../../platform/dialogs/common/dialogs.js';
import type { INativeHostApi } from '../../../../platform/native/common/nativeHost.js';
import { INativeHostService } from '../../../common/services.js';
import { AbstractFileDialogService } from '../browser/abstractFileDialogService.js';
import { IHostService } from '../../host/browser/host.js';

/** Selects a filesystem path in the desktop window that owns the editor. */
export class FileDialogService extends AbstractFileDialogService implements IFileDialogService {
	declare readonly _serviceBrand: undefined;
	constructor(@INativeHostService private readonly host: INativeHostApi, @IDialogService dialogs: IDialogService, @IHostService hostService: IHostService, @IWorkspaceContextService private readonly workspace: IWorkspaceContextService, @IInstantiationService private readonly instantiation: IInstantiationService) {
		super(() => dialogs, hostService);
	}

	async pickFileToSave(defaultUri: URI): Promise<URI | undefined> {
		return this.showSaveDialog({ defaultUri });
	}

	async showSaveDialog(options: ISaveDialogOptions): Promise<URI | undefined> {
		if (options.defaultUri?.scheme === 'ash-remote' && options.filters?.some(filter => filter.extensions.includes('ash-workspace'))) {
			return this.instantiation.createInstance(SimpleFileDialog).showSaveDialog(options);
		}
		validateFileSystem(options.availableFileSystems, options.defaultUri);
		// Untitled editors carry only a suggested name in a root-level URI.
		// Pass that name to the system dialog without opening the filesystem root.
		const result = await this.host.showSaveDialog({
			...(options.defaultUri ? {
				...(options.defaultUri.path !== '/' && options.defaultUri.path.lastIndexOf('/') === 0
					? { defaultPath: options.defaultUri.fsPath.split(/[\\/]/).at(-1) }
					: { defaultPath: options.defaultUri.fsPath }),
			} : {}),
			title: options.title ?? localize('dialog.saveFileTitle', 'Save File'),
			...(options.saveLabel ? { buttonLabel: options.saveLabel } : {}),
			...(options.filters ? { filters: options.filters.map(filter => ({ name: filter.name, extensions: [...filter.extensions] })) } : {}),
		});
		return !result.canceled && result.filePath ? URI.file(result.filePath) : undefined;
	}

	async showOpenDialog(options: IOpenDialogOptions): Promise<readonly URI[] | undefined> {
		const ssh = getWorkspaceRemoteAuthority(this.workspace.getWorkspace())?.startsWith('ssh+');
		if (ssh && options.defaultUri?.scheme !== 'file' && (options.canSelectFolders && options.canSelectFiles === false || options.filters?.some(filter => filter.extensions.includes('ash-workspace')))) {
			return this.instantiation.createInstance(SimpleFileDialog).showOpenDialog(options);
		}
		return showLocalOpenDialog(this.host, options);
	}
}

/** The native chooser can run before the workspace's file providers are ready. */
export async function showLocalOpenDialog(host: INativeHostApi, options: IOpenDialogOptions): Promise<readonly URI[] | undefined> {
	validateFileSystem(options.availableFileSystems, options.defaultUri);
	if (options.canSelectFiles === false && options.canSelectFolders !== true) {
		throw new TypeError('Open dialog must allow files or folders');
	}
	const properties: NonNullable<OpenDialogOptions['properties']> = [];
	if (options.canSelectFiles !== false) { properties.push('openFile'); }
	if (options.canSelectFolders === true) { properties.push('openDirectory'); }
	if (options.canSelectMany) { properties.push('multiSelections'); }
	const result = await host.showOpenDialog({
		properties,
		...(options.defaultUri ? { defaultPath: options.defaultUri.fsPath } : {}),
		title: options.title ?? localize('dialog.openFileTitle', 'Open File'),
		...(options.openLabel ? { buttonLabel: options.openLabel } : {}),
		...(options.filters ? { filters: options.filters.map(filter => ({ name: filter.name, extensions: [...filter.extensions] })) } : {}),
	});
	return !result.canceled && result.filePaths.length > 0 ? result.filePaths.map(path => URI.file(path)) : undefined;
}

function validateFileSystem(availableFileSystems: readonly string[] | undefined, defaultUri: URI | undefined): void {
	if (availableFileSystems && !availableFileSystems.includes('file')) throw new Error('This file dialog supports the file scheme only');
	if (defaultUri && defaultUri.scheme !== 'file') throw new Error('This file dialog supports the file scheme only');
}
