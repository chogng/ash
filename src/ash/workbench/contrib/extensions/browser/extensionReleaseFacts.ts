import { createSingleCallFunction } from '../../../../base/common/functional.js';
import { localize } from '../../../../nls.js';
import type { SkillDescriptor, SkillPackageRelease } from '../../../../platform/agentHost/common/appServerApi.js';
import type { ExtensionReleaseMetadata, ExtensionsPackageRef, ExtensionUiTarget, IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ExtensionsInputSource, getPackageDisplayIdentity } from '../common/extensionsInput.js';
import type { ExtensionDetailFacts } from './extensionDetails.js';

type ReleaseSource = ExtensionsInputSource | 'user' | 'directory' | 'offline';

function sourceLabel(source: ReleaseSource, registry: string | undefined): string | undefined {
	switch (source) {
		case ExtensionsInputSource.BuiltIn:
			return localize({ bundle: 'ash.extensions', key: 'builtInFilter' }, 'Built-in');
		case ExtensionsInputSource.Local:
			return localize({ bundle: 'ash.extensions', key: 'localPlugin' }, 'Local plugin');
		case 'offline':
			return localize({ bundle: 'ash.extensions', key: 'detailOfflineSource' }, 'Offline package');
		case ExtensionsInputSource.Registry:
			return registry && registry !== 'ash'
				? localize({ bundle: 'ash.extensions', key: 'detailRegistrySource' }, 'Marketplace ({0})', registry)
				: undefined;
		case 'user':
			return localize({ bundle: 'ash.extensions', key: 'detailUserSource' }, 'User');
		case 'directory':
			return localize({ bundle: 'ash.extensions', key: 'detailWorkspaceSource' }, 'Workspace');
	}
}

interface Release extends ExtensionReleaseMetadata {
	readonly id: string;
	readonly version?: string;
	readonly author?: string;
}

/** Only the host's bundled catalog authenticates an author without a signed registry listing. */
function releaseFacts(source: ReleaseSource, release: Release): ExtensionDetailFacts {
	const { identifier, registry } = getPackageDisplayIdentity(release.id);
	const author = release.author?.trim();
	const developer = source === 'offline' && release.developer ? { name: release.developer.name } :
		release.developer ?? (author ? { name: author, verified: source === ExtensionsInputSource.BuiltIn } : undefined);
	return {
		developer, identifier, version: release.version, updated: release.updatedAt, source: sourceLabel(source, registry),
		size: release.installedSizeBytes !== undefined ? { kind: 'installed', bytes: release.installedSizeBytes }
			: release.downloadSizeBytes !== undefined ? { kind: 'download', bytes: release.downloadSizeBytes }
				: release.archiveSizeBytes !== undefined ? { kind: 'archive', bytes: release.archiveSizeBytes }
					: undefined,
	};
}

export function packageFacts(source: ExtensionsInputSource | 'offline', release: Release & {
	readonly version: string;
	readonly uiTargets?: readonly ExtensionUiTarget[];
	readonly license?: string;
}): ExtensionDetailFacts {
	return {
		...releaseFacts(source, release),
		label: localize({ bundle: 'ash.extensions', key: 'detailInstallation' }, 'Installation'),
		windows: release.uiTargets, license: release.license,
	};
}

export function skillFacts(skill: SkillDescriptor, owner?: SkillPackageRelease): ExtensionDetailFacts {
	const author = skill.metadata?.author?.trim();
	// A package's verified developer cannot authenticate a different SKILL.md author.
	const release = {
		author, developer: !author || owner?.developer?.name === author ? owner?.developer : undefined,
		version: skill.metadata?.version || owner?.version, updatedAt: skill.metadata?.['updated-at'] || owner?.updatedAt,
		installedSizeBytes: owner?.installedSizeBytes,
	};
	const { name } = skill.id;
	switch (skill.sourceKind) {
		case 'builtIn':
			return releaseFacts(ExtensionsInputSource.BuiltIn, { ...release, id: `ash.${name}` });
		case 'plugin':
		case 'extensions': {
			const source = skill.sourceKind === 'plugin' ? ExtensionsInputSource.Local : ExtensionsInputSource.Registry;
			const facts = releaseFacts(owner?.offline ? 'offline' : source, { ...release, id: skill.package?.id ?? name });
			// A delayed registry response must not briefly label a verified author as Community.
			if (skill.package && !owner && author && source === ExtensionsInputSource.Registry) {
				return { ...facts, developer: { name: author } };
			}
			return facts;
		}
		case 'directory':
		case 'user':
			return releaseFacts(skill.sourceKind, { ...release, id: name });
	}
}

export type AshVerification = boolean | (() => Promise<boolean>);

function verifiedAsh(developer: ExtensionDetailFacts['developer']): boolean {
	return developer?.verified === true && developer.name === 'Ash';
}

// Summaries omit signed developer data. Resolve it only for displayed candidates and
// share the read across re-renders of the same catalog entry.
export function ashPackageVerification(
	extensions: Pick<IExtensionManagementService, 'get'>,
	pkg: Pick<ExtensionsPackageRef, 'id' | 'version'> & Partial<Pick<ExtensionsPackageRef, 'digest'>>,
): AshVerification {
	const { id, version, digest } = pkg;
	if (!id.endsWith('@ash')) { return false; }
	return createSingleCallFunction(async () => {
		const details = await extensions.get(id, version);
		return details.source !== 'offline' && details.package.id === id && details.package.version === version
			&& (digest === undefined || details.package.digest === digest) && verifiedAsh(details.developer);
	});
}

export function ashSkillVerification(skill: SkillDescriptor): AshVerification {
	if (skill.sourceKind === 'builtIn') {
		return skill.id.source === 'builtin:skill-source:ash-release' && (!skill.metadata?.author || verifiedAsh(skillFacts(skill).developer));
	}
	const owner = skill.package;
	if (skill.sourceKind !== 'extensions' || !owner?.id.endsWith('@ash')) { return false; }
	return createSingleCallFunction(async () => verifiedAsh(skillFacts(skill, await owner.loadRelease()).developer));
}

export function releaseMetadata(facts: ExtensionDetailFacts): string {
	return [facts.identifier, facts.version, facts.license].filter(Boolean).join(' · ');
}
