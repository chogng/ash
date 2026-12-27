import type { SkillDescriptor } from '../../../../platform/agentHost/common/appServerApi.js';
import type { ExtensionsInstalledPackage } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { PluginPackageView } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { ashReleaseSkillSource } from '../../chat/common/skillVisibility.js';
import { ExtensionsInputSource } from './extensionsInput.js';

export type PluginSkillOwner =
	| { source: ExtensionsInputSource.BuiltIn; names: readonly string[]; }
	| { source: ExtensionsInputSource.Local; id: string; }
	| { source: ExtensionsInputSource.Registry; id: string; names: readonly string[]; };

export function builtInSkillOwner(names: readonly string[] | undefined): PluginSkillOwner | undefined {
	return names?.length ? { source: ExtensionsInputSource.BuiltIn, names } : undefined;
}

export function localSkillOwner(plugin: PluginPackageView): PluginSkillOwner | undefined {
	return plugin.effective ? { source: ExtensionsInputSource.Local, id: plugin.id } : undefined;
}

export function registrySkillOwner(installation: ExtensionsInstalledPackage | undefined): PluginSkillOwner | undefined {
	if (installation?.state !== 'installed') { return undefined; }
	const names = installation.capabilities.filter(capability => capability.kind === 'skill').map(capability => capability.id);
	return names.length ? { source: ExtensionsInputSource.Registry, id: installation.package.id, names } : undefined;
}

export function belongsToPlugin(owner: PluginSkillOwner, skill: SkillDescriptor): boolean {
	if (owner.source !== ExtensionsInputSource.Local && !owner.names.includes(skill.id.name)) { return false; }
	switch (owner.source) {
		case ExtensionsInputSource.BuiltIn: return skill.sourceKind === 'builtIn' && skill.id.source === ashReleaseSkillSource;
		case ExtensionsInputSource.Local: return skill.sourceKind === 'plugin' && skill.package?.id === owner.id;
		case ExtensionsInputSource.Registry: return skill.sourceKind === 'extensions' && skill.package?.id === owner.id;
	}
}

export function getStandaloneSkillResources(skills: readonly SkillDescriptor[], owners: readonly PluginSkillOwner[]) {
	const resources: { skill: SkillDescriptor; registryId?: string; }[] = [];
	for (const skill of skills) {
		if (owners.some(owner => belongsToPlugin(owner, skill))) continue;
		resources.push({ skill, registryId: skill.sourceKind === 'extensions' ? skill.package?.id : undefined });
	}
	return resources;
}
