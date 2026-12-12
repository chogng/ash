import { localize } from '../../../../nls.js';
import {
	getCustomizationMarketplaceResourceKey,
	type CustomizationMarketplaceMediaType,
	type ICustomizationMarketplaceResource,
	type ICustomizationMarketplaceService,
} from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import type { IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ExtensionsInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import type { CustomizeCatalog, CustomizeDiscoveryQuery } from './customizeSectionRegistry.js';

/** Skills and connectors share the verified marketplace and its paging and source semantics. */
export async function readMarketplace(
	marketplace: ICustomizationMarketplaceService,
	extensions: IExtensionManagementService,
	mediaType: CustomizationMarketplaceMediaType,
	{ query, sourceId, cursor, token }: CustomizeDiscoveryQuery,
	install?: (resource: ICustomizationMarketplaceResource) => Promise<boolean>,
): Promise<CustomizeCatalog> {
	const [page, installed] = await Promise.all([
		marketplace.query({ query, mediaType, sourceIds: sourceId ? [sourceId] : undefined, pageSize: 30, cursor }, token),
		install ? extensions.listInstalled() : Promise.resolve([]),
	]);
	return {
		cards: page.items.map(resource => {
			const selectionId = resource.installation.selectionId;
			return {
				id: getCustomizationMarketplaceResourceKey(resource),
				name: resource.displayName,
				description: resource.description,
				metadata: `${marketplace.allSources.find(source => source.id === resource.sourceId)?.displayName ?? resource.sourceId} · ${resource.version}`,
				installed: installed.some(item => item.package.id === selectionId && item.package.version === resource.version && item.state === 'installed'),
				install: install && !installed.some(item => item.package.id === selectionId) ? () => install(resource) : undefined,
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
		note: !marketplace.sources.length
			? localize('customize.discoveryUnavailable', 'Discovery is disabled or no catalog sources are available.')
			: page.sourceErrors?.map(error => error.message).join(' · '),
	};
}
