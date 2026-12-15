import { getPluginToolPreviews } from './agentPluginEditor/pluginToolPreview.js';
import { localize } from '../../../../nls.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ExtensionUiTarget, type IExtensionManagementService, type ExtensionsInstalledPackage, type ExtensionsPackageDetails, isNewerStableVersion } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { type INotificationService, Severity } from '../../../../platform/notification/common/notification.js';

/** Rows and details update directly after checking the target package and version. */
export async function changeExtensionPackage(service: IExtensionManagementService, dialogs: IDialogService, notifications: INotificationService, operation: 'install' | 'update' | 'uninstall', details: ExtensionsPackageDetails | undefined, installation?: ExtensionsInstalledPackage, target = ExtensionUiTarget.IDE): Promise<ExtensionsInstalledPackage | null | undefined> {
	if (operation === 'uninstall' && installation) {
		const review = await dialogs.confirm({
			title: localize({ bundle: 'ash.extensions', key: 'uninstallTitle' }, 'Uninstall extension'),
			message: localize({ bundle: 'ash.extensions', key: 'uninstallMessage' }, 'Uninstall {0} {1}?', installation.package.id, installation.package.version),
			detail: localize({ bundle: 'ash.extensions', key: 'uninstallReview' }, 'This removes all capabilities in this package:\n{0}\nActive consumers may delay removal.', describeExtensionCapabilities(installation)),
			primaryButton: localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'),
		});
		if (!review.confirmed) { return undefined; }
		await service.uninstall(installation.installationId);
		return null;
	}
	if (operation === 'update' && installation) {
		const id = installation.successorId ?? installation.package.id;
		if (!details || details.package.id !== id || details.package.version === installation.package.version) {
			details = await service.get(id, undefined, { forceRefresh: true });
		}
		if (details.package.id !== id || !isNewerStableVersion(details.package.version, installation.package.version)) {
			notifications.info(localize({ bundle: 'ash.extensions', key: 'noNewerRelease' }, 'No newer stable version is available for {0}.', details.displayName));
			return undefined;
		}
		return service.update(installation.installationId, details.package.version);
	}
	if (operation !== 'install' || !details) { return undefined; }
	if (target !== ExtensionUiTarget.Agents) {
		const label = localize({ bundle: 'ash.extensions', key: 'install' }, 'Install');
		const review = await dialogs.confirm({
			title: label,
			message: localize({ bundle: 'ash.extensions', key: 'installMessage' }, '{0} {1} {2}?', label, details.displayName, details.package.version),
			detail: localize({ bundle: 'ash.extensions', key: 'installReview' }, '{0}\nSource: {1}\n{2}\nAll capabilities in this package are installed together.', details.package.id, details.source === 'official' ? localize({ bundle: 'ash.extensions', key: 'official' }, 'Official package') : localize({ bundle: 'ash.extensions', key: 'thirdParty' }, 'Third-party package'), describeExtensionCapabilities(details)),
			primaryButton: label,
		});
		if (!review.confirmed) { return undefined; }
	}
	const result = await service.install(details.package.id, details.package.version);
	if (result.state === 'installed' && result.capabilities.some(capability => capability.kind === 'skill')) {
		notifications.notify({
			severity: Severity.Info,
			success: true,
			message: localize({ bundle: 'ash.extensions', key: 'skillInstalled' }, '{0} is installed and ready to use.', details.displayName),
		});
	}
	return result;
}

export function describeExtensionCapabilities(details: ExtensionsPackageDetails | ExtensionsInstalledPackage): string {
	const previews = getPluginToolPreviews(details.package);
	const notice = 'packageType' in details && details.packageType === 'editorExtension' ? localize({ bundle: 'ash.extensions', key: 'declarativeOnly' }, 'Installation loads supported themes, syntax and snippets without running scripts. Enable or disable the whole extension in its details. JavaScript execution requires separate authorization.') : '';
	const rows = details.capabilities.map(({ kind, id, permissions }) => {
		const server = kind === 'mcp' ? previews.find(entry => entry.servers.has(id))?.servers.get(id) : undefined;
		const label = kind === 'connector' ? localize({ bundle: 'ash.extensions', key: 'connectorCapability' }, 'Connector: {0}', id)
			: kind === 'skill' ? localize({ bundle: 'ash.extensions', key: 'skillCapability' }, 'Skill: {0}', id)
				: server?.label ? localize({ bundle: 'ash.extensions', key: 'mcpCapabilityDescription' }, 'MCP: {0} — {1}', id, server.label)
					: `${kind}: ${id}`;
		const line = server?.description ? label + '\n' + server.description : label;
		return permissions.length ? line + '\n' + localize({ bundle: 'ash.extensions', key: 'localExtensionPermissions' }, 'Requested permissions: {0}', permissions.join(', ')) : line;
	});
	return [notice, ...rows].filter(Boolean).join('\n');
}
