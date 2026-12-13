import { pickFiles, triggerDownload } from '../../../../base/browser/fileAccess.js';
import { localize } from '../../../../nls.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import type { IPluginManagementService, PluginInstallation } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { AgentPluginEditorInput } from '../common/agentPluginEditorInput.js';
import { ExtensionsInput } from '../common/extensionsInput.js';

export function pickPluginArchive(ownerDocument: Document, signal: AbortSignal): Promise<readonly File[] | undefined> {
	return pickFiles({ ownerDocument, signal, accept: ['.zip', '.plugin'], ariaLabel: localize({ bundle: 'ash.extensions', key: 'pluginFile' }, 'Plugin file') });
}

export async function installPluginArchive(
	plugins: IPluginManagementService, files: readonly File[], signal: AbortSignal, previous?: PluginInstallation,
): Promise<ExtensionsInput | undefined> {
	const file = files[0];
	if (files.length !== 1 || !file || !/\.(zip|plugin)$/iu.test(file.name) || !file.size || file.size > 64 * 1024 * 1024) {
		throw new Error(localize({ bundle: 'ash.extensions', key: 'pluginFileInvalid' }, 'Choose one .zip or .plugin file up to 64 MB.'));
	}
	const [{ revision }, data] = await Promise.all([plugins.list(), file.arrayBuffer()]);
	if (signal.aborted) { return undefined; }
	let installed: Awaited<ReturnType<IPluginManagementService['installArchive']>>;
	try {
		installed = await plugins.installArchive(new Uint8Array(data), revision, previous?.digest);
	} catch (error) {
		if (error instanceof AppServerRemoteError) {
			switch (error.errorName) {
				case 'ExtensionsInstallationInUse':
					throw new Error(localize({ bundle: 'ash.extensions', key: 'pluginArchiveConflict' }, 'This version is already installed from another source. Uninstall it before importing the offline package.'));
				case 'ExtensionsIncompatible':
					throw new Error(localize({ bundle: 'ash.extensions', key: 'pluginArchiveRuntime' }, 'Ash could not prepare the runtime or dependencies for {0}. Check that the host supports this package.', file.name));
				case 'ExtensionsUnavailable':
				case 'PluginsUnavailable':
					throw new Error(localize({ bundle: 'ash.extensions', key: 'pluginArchiveUnavailable' }, 'The plugin service or its storage is unavailable. Try again when the host is ready.'));
			}
		}
		throw new Error(previous
			? localize({ bundle: 'ash.extensions', key: 'pluginUpdateFailed' }, 'Could not update {0}. Choose a newer package for the same plugin.', previous.id)
			: localize({ bundle: 'ash.extensions', key: 'pluginUploadFailed' }, 'Could not install {0}. Choose an intact offline release supported by Ash or a local plugin with a valid .ash-plugin/plugin.json.', file.name));
	}
	if (signal.aborted) { return undefined; }
	if ('installationId' in installed) {
		const { id, version } = installed.package;
		return new ExtensionsInput(installed.summary ?? { id, version, packageType: 'plugin', displayName: id, description: '' }, installed.installationId);
	}
	return new AgentPluginEditorInput({
		id: installed.id, version: installed.version, packageType: 'editorExtension', displayName: installed.id, description: '',
	}, installed.digest);
}

export async function exportPluginArchive(
	plugins: IPluginManagementService, target: PluginInstallation | { readonly installationId: string; },
	name: string, document: Document, signal: AbortSignal,
): Promise<void> {
	const data = await plugins.exportArchive(target);
	if (!signal.aborted) {
		triggerDownload(new Blob([data], { type: 'application/zip' }), `${name.replace(/[^a-z0-9._@-]/giu, '-')}.zip`, document);
	}
}
