import type { Icon } from '../../../../base/common/icon.js';
import { type ExtensionsInstalledPackage, type ExtensionsPackageSummary, canUpdatePackage } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { PluginSkillOwner } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginSkills.js';
import type { AshVerification } from '../../../../workbench/contrib/extensions/browser/extensionReleaseFacts.js';
import { ExtensionsInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import type { EditorInput } from '../../../../workbench/common/editor/editorInput.js';

export type CustomizeInstallTarget = Pick<ExtensionsPackageSummary, 'id' | 'version'> & { readonly update?: ExtensionsInstalledPackage; };

export interface CustomizeItem {
	/** Source-qualified identity shared by a bundle and its discoverable capabilities. */
	readonly packageId?: string;
	/** Full marketplace identities that can supply this local resource's presentation. */
	readonly registryIds?: readonly string[];
	/** A connection keeps its own label even when its parent supplies the artwork. */
	readonly usePackageIconOnly?: boolean;
	readonly recommendationRank?: number;
	readonly updatedAt?: string;
	/** Local installation time in Unix milliseconds. Never derived from a release date. */
	readonly firstInstalledAt?: number;
	readonly icon?: Icon;
	readonly loadIcon?: () => Promise<string | undefined>;
	readonly skillOwners?: readonly PluginSkillOwner[];
	readonly id: string;
	readonly name: string;
	/** A translated registry summary resolves against the active language, even on a cached page. */
	readonly description: string | (() => string);
	readonly metadata?: string;
	readonly verified?: AshVerification;
	readonly installTarget?: CustomizeInstallTarget;
	/** Resolve only when opened. The editor owns and disposes the resulting input. */
	getInput(): EditorInput | Promise<EditorInput>;
}

export function itemDescription(item: CustomizeItem): string {
	return typeof item.description === 'function' ? item.description() : item.description;
}

/** Discovery and Yours open the same reviewed artifact, even when an update is offered. */
export function installedPackageInput(installation: ExtensionsInstalledPackage, name: string): ExtensionsInput {
	return new ExtensionsInput(installation.summary ?? {
		id: installation.package.id, version: installation.package.version,
		displayName: name, description: '', packageType: 'installed',
	}, installation.installationId);
}

export function getInstallTarget(current: ExtensionsInstalledPackage | undefined, id: string, version: string): CustomizeInstallTarget | undefined {
	if (!current) return { id, version };
	return canUpdatePackage(current, id, version)
		? { id, version, update: current } : undefined;
}
