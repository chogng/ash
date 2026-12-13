import type { ExtensionsPackageRef } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';

interface ToolPreview {
	readonly version: string;
	readonly connector: string;
	readonly connectorName?: string;
	readonly servers: ReadonlyMap<string, { readonly label?: string; readonly description?: string; readonly tools: readonly string[]; }>;
}

const toolPreviews = new Map<string, ToolPreview[]>();

/** Static release metadata only. Previewing a package must never acquire or run it. */
export function registerPluginToolPreview(packageId: string, preview: ToolPreview): void {
	const releases = toolPreviews.get(packageId) ?? [];
	releases.push(preview);
	toolPreviews.set(packageId, releases);
}

export function getPluginToolPreviews(pkg: ExtensionsPackageRef): readonly ToolPreview[] {
	return toolPreviews.get(pkg.id)?.filter(entry => entry.version === pkg.version) ?? [];
}
