import type { Icon } from '../../../../base/common/icon.js';
import type { ExtensionsInstalledPackage, ExtensionsPackageSummary } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { PluginSkillOwner } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginSkills.js';
import type { ExtensionsCapabilityInput, ExtensionsInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';

export type CustomizeDetailInput = ExtensionsInput | ExtensionsCapabilityInput;

export type CustomizeInstallTarget = Pick<ExtensionsPackageSummary, 'id' | 'version'>;

export interface CustomizeItem {
	readonly icon?: Icon;
	readonly loadIcon?: () => Promise<string | undefined>;
	readonly skillOwners?: readonly PluginSkillOwner[];
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly metadata?: string;
	readonly installTarget?: CustomizeInstallTarget;
	/** Resolve only when opened. The editor owns and disposes the resulting input. */
	getInput(): CustomizeDetailInput | Promise<CustomizeDetailInput>;
}

// Other installed versions and pending removals are managed through package details.
export function getInstallTarget(installed: readonly ExtensionsInstalledPackage[], id: string, version: string): CustomizeInstallTarget | undefined {
	return installed.some(item => item.package.id === id) ? undefined : { id, version };
}
