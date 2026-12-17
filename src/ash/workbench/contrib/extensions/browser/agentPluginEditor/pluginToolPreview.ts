import type { ExtensionsInstalledPackage, ExtensionsMcpPreview, ExtensionsPackageDetails } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';

/** A catalog refresh must not attach another release's preview to an installed package. */
export function getPluginToolPreviews(source: ExtensionsInstalledPackage | ExtensionsPackageDetails, details?: ExtensionsPackageDetails): ReadonlyMap<string, ExtensionsMcpPreview> {
	const previews = new Map<string, ExtensionsMcpPreview>();
	const release = 'installationId' in source ? details : source;
	if (!release || release.package.id !== source.package.id || release.package.version !== source.package.version || release.package.digest !== source.package.digest) {
		return previews;
	}
	for (const item of release.capabilities) {
		if (item.kind === 'mcp' && item.mcpPreview) { previews.set(item.id, item.mcpPreview); }
	}
	return previews;
}
