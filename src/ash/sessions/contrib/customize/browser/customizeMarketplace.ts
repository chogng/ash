import { localize } from '../../../../nls.js';
import {
	getCustomizationMarketplaceResourceKey,
	CustomizationMarketplaceMediaType,
	type ICustomizationMarketplaceService,
} from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { findPackageInstallation, type IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ashPackageVerification } from '../../../../workbench/contrib/extensions/browser/extensionReleaseFacts.js';
import { ExtensionsInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import { getInstallTarget, installedPackageInput } from './customizeItems.js';
import type { CustomizeCatalog, CustomizeDiscoveryQuery } from './customizeSectionRegistry.js';

/** Map marketplace pages to installable resources while preserving source identity. */
export async function readMarketplace(
	marketplace: ICustomizationMarketplaceService,
	extensions: IExtensionManagementService,
	mediaType: CustomizationMarketplaceMediaType,
	{ query, sourceId, cursor, forceRefresh, token }: CustomizeDiscoveryQuery,
): Promise<CustomizeCatalog> {
	const [page, installed] = await Promise.all([
		marketplace.query({
			query, mediaType, sourceIds: sourceId ? [sourceId] : undefined, pageSize: 30, cursor, forceRefresh,
			standaloneOnly: mediaType === CustomizationMarketplaceMediaType.McpServer,
		}, token),
		extensions.listInstalled(),
	]);
	return {
		items: page.items.map(resource => {
			const selectionId = resource.installation.selectionId;
			return {
				id: getCustomizationMarketplaceResourceKey(resource), packageId: selectionId,
				updatedAt: resource.updatedAt, recommendationRank: resource.recommendationRank,
				name: resource.displayName,
				verified: ashPackageVerification(extensions, { id: selectionId, version: resource.version }),
				loadIcon: resource.hasIcon ? () => extensions.getPackageIcon(selectionId, resource.version) : undefined,
				description: resource.description,
				installTarget: getInstallTarget(installed, selectionId, resource.version),
				getInput: async () => {
					const installation = findPackageInstallation(await extensions.listInstalled(), selectionId);
					if (installation) return installedPackageInput(installation, resource.displayName);
					const details = await extensions.get(selectionId, resource.version);
					return new ExtensionsInput({
						id: details.package.id,
						version: details.package.version,
						displayName: details.displayName,
						description: details.description,
						packageType: details.packageType,
					});
				},
			};
		}),
		cursor: page.nextCursor,
		sourceFailed: !!page.sourceErrors?.length,
		note: !marketplace.sources.length
			? localize('customize.discoveryUnavailable', 'Discovery is disabled or no catalog sources are available.')
			: page.sourceErrors?.map(error => error.message).join(' · '),
	};
}
