import type { IObservable } from '../../../../base/common/observable.js';
import type { Icon } from '../../../../base/common/icon.js';
import { type ExtensionsInstalledPackage, type ExtensionsPackageSummary, canUpdatePackage, findPackageInstallation } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { PluginSkillOwner } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginSkills.js';
import type { AshVerification } from '../../../../workbench/contrib/extensions/browser/extensionReleaseFacts.js';
import type { EditorInput } from '../../../../workbench/common/editor/editorInput.js';

export type CustomizeInstallTarget = Pick<ExtensionsPackageSummary, 'id' | 'version'> & { readonly update?: ExtensionsInstalledPackage; };

export interface CustomizeItem {
	readonly icon?: Icon;
	readonly loadIcon?: () => Promise<string | undefined>;
	readonly skillOwners?: readonly PluginSkillOwner[];
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly metadata?: string;
	readonly verified?: AshVerification;
	readonly installTarget?: CustomizeInstallTarget;
	readonly updateVersion?: IObservable<string | undefined>;
	/** Resolve only when opened. The editor owns and disposes the resulting input. */
	getInput(): EditorInput | Promise<EditorInput>;
}

export function getInstallTarget(installed: readonly ExtensionsInstalledPackage[], id: string, version: string): CustomizeInstallTarget | undefined {
	const current = findPackageInstallation(installed, id);
	if (!current) return { id, version };
	return canUpdatePackage(current, id, version)
		? { id, version, update: current } : undefined;
}
