import { localize } from '../../../../nls.js';
import type { SkillDescriptor, SkillPackageRelease } from '../../../../platform/agentHost/common/appServerApi.js';
import type { ExtensionReleaseMetadata, ExtensionUiTarget } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ExtensionsInputSource, getPackageDisplayIdentity } from '../common/extensionsInput.js';
import type { ExtensionDetailFacts } from './extensionDetails.js';

type ReleaseSource = ExtensionsInputSource | 'user' | 'directory' | 'offline';

function sourceLabel(source: ReleaseSource, registry: string | undefined): string {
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
				: localize({ bundle: 'ash.extensions', key: 'marketplacePane' }, 'Marketplace');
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
	return { developer, identifier, version: release.version, updated: release.updatedAt, source: sourceLabel(source, registry) };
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
	};
	const { name } = skill.id;
	switch (skill.sourceKind) {
		case 'builtIn':
			return releaseFacts(ExtensionsInputSource.BuiltIn, { ...release, id: `ash.${name}` });
		case 'plugin':
		case 'extensions': {
			const source = skill.sourceKind === 'plugin' ? ExtensionsInputSource.Local : ExtensionsInputSource.Registry;
			const facts = releaseFacts(source, { ...release, id: skill.package?.id ?? name });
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

export function releaseMetadata(facts: ExtensionDetailFacts): string {
	return [facts.identifier, facts.version, facts.license].filter(Boolean).join(' · ');
}
