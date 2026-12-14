import { localize } from '../../../../nls.js';
import {
	getCustomizationMarketplaceResourceKey,
	type CustomizationMarketplaceMediaType,
	type ICustomizationMarketplaceService,
} from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import type { IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ashPackageVerification } from '../../../../workbench/contrib/extensions/browser/extensionReleaseFacts.js';
import { ExtensionsInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import { getInstallTarget } from './customizeItems.js';
import type { CustomizeCatalog, CustomizeDiscoveryQuery } from './customizeSectionRegistry.js';

/** Skills and connectors share the verified marketplace and its paging and source semantics. */
export async function readMarketplace(
	marketplace: ICustomizationMarketplaceService,
	extensions: IExtensionManagementService,
	mediaType: CustomizationMarketplaceMediaType,
	{ query, sourceId, cursor, forceRefresh, token }: CustomizeDiscoveryQuery,
): Promise<CustomizeCatalog> {
	const [page, installed] = await Promise.all([
		marketplace.query({ query, mediaType, sourceIds: sourceId ? [sourceId] : undefined, pageSize: 30, cursor, forceRefresh }, token),
		extensions.listInstalled(),
	]);
	return {
		items: page.items.map(resource => {
			const selectionId = resource.installation.selectionId;
			return {
				id: getCustomizationMarketplaceResourceKey(resource),
				name: resource.displayName,
				verified: ashPackageVerification(extensions, { id: selectionId, version: resource.version }),
				loadIcon: resource.hasIcon ? () => extensions.getPackageIcon(selectionId, resource.version) : undefined,
				description: resource.description,
				installTarget: getInstallTarget(installed, selectionId, resource.version),
				getInput: async () => {
					const [details, installations] = await Promise.all([
						extensions.get(selectionId, resource.version),
						extensions.listInstalled(),
					]);
					const installation = installations.find(item =>
						item.package.id === details.package.id && item.package.version === details.package.version,
					);
					return new ExtensionsInput({
						id: details.package.id,
						version: details.package.version,
						displayName: details.displayName,
						description: details.description,
						packageType: details.packageType,
					}, installation?.installationId);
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
