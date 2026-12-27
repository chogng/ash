import { localize } from '../../../../nls.js';
import {
	getCustomizationMarketplaceResourceKey,
	CustomizationMarketplaceMediaType,
	type ICustomizationMarketplaceService,
} from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { findPackageInstallation, type ExtensionsBrowseSnapshot, type ExtensionsInstalledPackage, type ExtensionsPackageSummary, type IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ashPackageVerification } from '../../../../workbench/contrib/extensions/browser/extensionReleaseFacts.js';
import { queryVisibleMarketplace } from '../../../../workbench/contrib/chat/common/skillVisibility.js';
import { ExtensionsInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import { getInstallTarget, installedPackageInput, type CustomizeItem } from './customizeItems.js';
import type { CustomizeCatalog, CustomizeDiscoveryQuery } from './customizeSectionRegistry.js';

type Listing = Omit<ExtensionsPackageSummary, 'packageType'> & { readonly packageType?: string; };

/** Use the same presentation for a listing and every local resource linked to it. */
function marketplacePresentation(extensions: IExtensionManagementService, listing: Listing, installed: ExtensionsInstalledPackage | undefined) {
	const local = installed?.package;
	const artwork = listing.hasIcon ? listing : local;
	return {
		packageId: listing.id, name: listing.displayName, description: () => listing.description,
		loadIcon: artwork && (async () => {
			const icon = await extensions.getPackageIcon(artwork.id, artwork.version);
			if (icon || !local || (local.id === artwork.id && local.version === artwork.version)) return icon;
			return extensions.getPackageIcon(local.id, local.version);
		}),
	};
}

export function installedItems(extensions: IExtensionManagementService, items: readonly CustomizeItem[], snapshot: ExtensionsBrowseSnapshot): CustomizeItem[] {
	const gallery = new Map(snapshot.packages.map(listing => [listing.id, listing]));
	return items.map(item => {
		for (const id of item.registryIds ?? []) {
			const listing = gallery.get(id);
			if (!listing) continue;
			const presentation = marketplacePresentation(extensions, listing, findPackageInstallation(snapshot.installed, id));
			return item.usePackageIconOnly
				? { ...item, loadIcon: presentation.loadIcon ?? item.loadIcon }
				: { ...item, ...presentation };
		}
		return item;
	});
}

export function marketplaceItem(
	extensions: IExtensionManagementService,
	listing: Listing,
	installed: readonly ExtensionsInstalledPackage[],
	local?: CustomizeItem,
	icon?: CustomizeItem['icon'],
): CustomizeItem {
	const { id, version } = listing;
	const current = findPackageInstallation(installed, id);
	const target = getInstallTarget(current, id, version);
	return {
		...marketplacePresentation(extensions, listing, current),
		id: `${id}/${version}`, icon: local?.icon ?? icon,
		updatedAt: listing.updatedAt, recommendationRank: listing.recommendationRank,
		verified: local?.verified ?? ashPackageVerification(extensions, listing),
		installTarget: local && !target?.update ? undefined : target,
		getInput: async () => {
			if (local) return local.getInput();
			const installation = findPackageInstallation(await extensions.listInstalled(), id);
			if (installation) return installedPackageInput(installation, listing.displayName);
			const packageType = listing.packageType ?? (await extensions.get(id, version)).packageType;
			return new ExtensionsInput({ ...listing, packageType });
		},
	};
}

/** Map marketplace pages to installable resources while preserving source identity. */
export async function readMarketplace(
	marketplace: ICustomizationMarketplaceService,
	extensions: IExtensionManagementService,
	mediaType: CustomizationMarketplaceMediaType,
	{ query, sourceId, cursor, forceRefresh, token }: CustomizeDiscoveryQuery,
	local?: Promise<CustomizeCatalog>,
): Promise<CustomizeCatalog> {
	const { page, installed, catalog } = await queryVisibleMarketplace(marketplace, extensions, {
		query, mediaType, sourceIds: sourceId ? [sourceId] : undefined, pageSize: 30, cursor, forceRefresh,
		standaloneOnly: mediaType === CustomizationMarketplaceMediaType.McpServer,
	}, token, local);
	return {
		items: page.items.map(resource => {
			const id = resource.installation.selectionId;
			const item = marketplaceItem(extensions, {
				id, version: resource.version, displayName: resource.displayName, get description() { return resource.description; },
				updatedAt: resource.updatedAt, recommendationRank: resource.recommendationRank, hasIcon: resource.hasIcon,
			}, installed, catalog?.items.find(entry => entry.registryIds?.includes(id)));
			return { ...item, id: getCustomizationMarketplaceResourceKey(resource) };
		}),
		cursor: page.nextCursor,
		sourceFailed: !!page.sourceErrors?.length,
		note: page.disabled || !marketplace.sources.length
			? localize('customize.discoveryUnavailable', 'Discovery is disabled or no catalog sources are available.')
			: page.sourceErrors?.map(error => error.message).join(' · '),
	};
}
