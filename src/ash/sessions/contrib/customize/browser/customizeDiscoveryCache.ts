import { raceCancellationError } from '../../../../base/common/async.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { isRecord } from '../../../../base/common/types.js';
import { getNLSLanguage } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { CustomizationMarketplaceConfiguration } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { CustomizePage, CustomizeSectionContribution } from './customizeSectionRegistry.js';

type DiscoveryKey = Pick<CustomizeSectionContribution, 'id' | 'cacheDiscovery' | 'supportsSourceFilter'>;

// Limit synchronous storage and rendering to the first few screens of a large catalog.
const maxPreviewItems = 40;
const maxPreviewSize = 128 * 1024;

function storageKey(section: DiscoveryKey): string {
	return `sessions.customize.discover.${section.id}`;
}

/** Live actions belong to this editor. Only inert, localized first-page labels survive a restart. */
export class CustomizeDiscoveryCache {
	private readonly pages = new Map<string, { page: CustomizePage; expires: number; sessionId?: string; }>();

	constructor(
		@IStorageService private readonly storage: IStorageService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) { }

	invalidate(section: DiscoveryKey): void {
		this.pages.delete(section.id);
	}

	clear(sections: readonly DiscoveryKey[]): void {
		this.pages.clear();
		for (const section of sections) {
			if (section.cacheDiscovery) this.storage.remove(storageKey(section), StorageScope.PROFILE);
		}
	}

	get(section: DiscoveryKey, sessionId?: string): { page: CustomizePage; fresh: boolean; } | undefined {
		const cached = this.pages.get(section.id);
		return cached && cached.sessionId === sessionId ? { page: cached.page, fresh: cached.expires > Date.now() } : undefined;
	}

	preview(section: DiscoveryKey, pending: Promise<CustomizePage>, token: CancellationToken): CustomizePage | undefined {
		if (section.supportsSourceFilter && !this.configuration.getValue<boolean>(CustomizationMarketplaceConfiguration.MarketplaceEnabled)) return;
		const raw = this.storage.get(storageKey(section), StorageScope.PROFILE);
		if (!raw || raw.length > maxPreviewSize) return;
		let value: unknown;
		try { value = JSON.parse(raw); } catch { return; }
		if (!isRecord(value) || value.language !== getNLSLanguage() || !Array.isArray(value.items) || value.items.length > maxPreviewItems) return;
		const items = [];
		const ids = new Set<string>();
		for (const entry of value.items) {
			if (!isRecord(entry)) return;
			const { id, name, description } = entry;
			if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' || typeof description !== 'string') return;
			ids.add(id);
			items.push({
				id, name, description,
				// A click during restoration must resolve through the live section, including native plugins.
				getInput: async () => {
					const page = await raceCancellationError(pending, token);
					const current = page.items.find(item => item.id === id);
					if (!current) throw new CancellationError();
					return current.getInput();
				},
			});
		}
		return { items };
	}

	remember(section: DiscoveryKey, page: CustomizePage, sessionId?: string): void {
		if (page.note) return;
		this.invalidate(section);
		// Match the renderer's browse lifetime. Continuations belong to the original query.
		if (!page.cursor && !page.continuations?.size) this.pages.set(section.id, { page, sessionId, expires: Date.now() + 60_000 });
		const items = page.items.slice(0, maxPreviewItems).map(({ id, name, description }) => ({ id, name, description }));
		const raw = JSON.stringify({ language: getNLSLanguage(), items });
		const key = storageKey(section);
		if (!items.length || raw.length > maxPreviewSize) {
			this.storage.remove(key, StorageScope.PROFILE);
		} else if (this.storage.get(key, StorageScope.PROFILE) !== raw) {
			this.storage.store(key, raw, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}
}
