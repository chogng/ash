import type { SkillDescriptor } from '../../../../platform/agentHost/common/appServerApi.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { ICustomizationMarketplaceQuery, ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { findPackageInstallation, type IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';

export const ashReleaseSkillSource = 'builtin:skill-source:ash-release';

/** Visibility is independent of whether a skill can be invoked or is currently enabled. */
export function isSkillVisible(skill: SkillDescriptor): boolean {
	return skill.sourceKind !== 'builtIn';
}

export function getVisibleSkills(catalog: readonly SkillDescriptor[]) {
	const skills: SkillDescriptor[] = [];
	const hiddenRegistryIds = new Set<string>();
	for (const skill of catalog) {
		if (isSkillVisible(skill)) {
			skills.push(skill);
		} else if (skill.id.source === ashReleaseSkillSource) {
			// Only the exact Ash release listing represents this bundled copy.
			hiddenRegistryIds.add(`ash.${skill.id.name}@ash`);
		}
	}
	return { skills, hiddenRegistryIds };
}

/** Join each marketplace page to the same inventory used for management. Propagate inventory failures to avoid offering bundled copies. */
export async function queryVisibleMarketplace<T extends { readonly hiddenRegistryIds?: ReadonlySet<string>; }>(
	marketplace: ICustomizationMarketplaceService,
	extensions: IExtensionManagementService,
	query: ICustomizationMarketplaceQuery,
	token: CancellationToken,
	inventory?: Promise<T>,
) {
	const [page, installed, catalog] = await Promise.all([marketplace.query(query, token), extensions.listInstalled(), inventory]);
	const hiddenRegistryIds = catalog?.hiddenRegistryIds;
	if (!hiddenRegistryIds?.size) return { page, installed, catalog };
	const items = page.items.filter(resource => {
		const id = resource.installation.selectionId;
		return !hiddenRegistryIds.has(id) || !!findPackageInstallation(installed, id);
	});
	// A total from a partial result can include hidden copies on other pages.
	const total = page.total === page.items.length ? items.length : undefined;
	return { page: { ...page, items, total }, installed, catalog };
}
