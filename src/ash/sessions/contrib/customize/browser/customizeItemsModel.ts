import { Disposable } from '../../../../base/common/lifecycle.js';
import type { CustomizeItem } from './customizeItems.js';
import type { CustomizeCatalog, CustomizeDiscoveryQuery, CustomizePage, CustomizeSection, CustomizeSectionContribution } from './customizeSectionRegistry.js';

/** Per-editor catalog for discovery and installed resources. Sections own the underlying domain data. */
export class CustomizeItemsModel extends Disposable {
	private readonly installedReads = new Map<string, { sessionId: string | undefined; result: Promise<CustomizeCatalog>; }>();
	private queryKey: string | undefined;
	private catalog: CustomizePage & { readonly preview?: boolean; } = { items: [] };

	constructor(
		private readonly getSection: (section: CustomizeSectionContribution) => CustomizeSection,
		private readonly getSessionId: () => string | undefined,
	) {
		super();
	}

	get note(): string { return this.catalog.note ?? ''; }
	get hasMore(): boolean { return !!this.catalog.cursor || !!this.catalog.continuations?.size; }
	get empty(): boolean { return this.catalog.items.length === 0; }

	invalidateInstalled(id: string): void {
		this.installedReads.delete(id);
	}

	/** Related sections can request the same installed catalog concurrently. */
	readInstalled(section: CustomizeSectionContribution): Promise<CustomizeCatalog> {
		const instance = this.getSection(section);
		const scope = section.sessionScoped ? this.getSessionId() : undefined;
		const pending = this.installedReads.get(section.id);
		if (pending && pending.sessionId === scope) {
			return pending.result;
		}
		const result = instance.readInstalled(scope).finally(() => {
			if (this.installedReads.get(section.id)?.result === result) {
				this.installedReads.delete(section.id);
			}
		});
		this.installedReads.set(section.id, { sessionId: scope, result });
		return result;
	}

	async readAllInstalled(sections: readonly CustomizeSectionContribution[]): Promise<CustomizeCatalog> {
		const catalogs = await Promise.all(sections.map(async section => {
			const catalog = await this.readInstalled(section);
			return {
				note: catalog.note,
				items: catalog.items.map(item => ({
					...item,
					// IDs are unique only within the contributing section.
					id: JSON.stringify([section.id, item.id]),
					icon: item.icon ?? section.icon,
					getInput: () => item.getInput(),
				})),
			};
		}));
		return { items: catalogs.flatMap(catalog => catalog.items), note: catalogs.map(catalog => catalog.note).filter(Boolean).join('\n') };
	}

	async readDiscovery(sections: readonly CustomizeSectionContribution[], query: CustomizeDiscoveryQuery, append: boolean): Promise<CustomizePage> {
		if (sections.length === 1) {
			return this.getSection(sections[0]!).readDiscover!({ ...query, cursor: append ? this.catalog.cursor : undefined });
		}
		const previous = this.catalog.continuations;
		const active = sections.filter(section => (!query.sourceId || section.supportsSourceFilter) && (!append || previous?.has(section.id)));
		const pages = await Promise.allSettled(active.map(section =>
			this.getSection(section).readDiscover!({ ...query, cursor: append ? previous?.get(section.id) : undefined })));
		const continuations = new Map<string, NonNullable<CustomizeCatalog['cursor']>>();
		const notes = new Set<string>();
		const items = new Map<string, CustomizeItem>();
		let sourceFailed = false;
		// Prefer the plugin's native actions over a second entry for its bundled skill.
		for (const [index, result] of pages.entries()) {
			const section = active[index]!;
			if (result.status === 'rejected') {
				sourceFailed = true;
				notes.add(String(result.reason));
				continue;
			}
			const page = result.value;
			if (page.note) notes.add(page.note);
			if (page.sourceFailed) sourceFailed = true;
			if (page.cursor) continuations.set(section.id, page.cursor);
			for (const item of page.items) {
				const id = item.packageId ? JSON.stringify([item.packageId]) : JSON.stringify([section.id, item.id]);
				if (!items.has(id)) items.set(id, { ...item, id, icon: item.icon ?? section.icon, getInput: () => item.getInput() });
			}
		}
		return { items: [...items.values()], continuations, sourceFailed, note: [...notes].join('\n') };
	}

	/** Preserve a visible page during refresh, but never reuse a cursor across queries or sessions. */
	resetIfChanged(section: string, discover: boolean, sourceId: string | undefined, query: string): boolean {
		const key = JSON.stringify([section, discover, sourceId, discover ? query : '', this.getSessionId()]);
		// A restored row resolves through the request it was created for. Rebind it after cancellation.
		if (key === this.queryKey && !this.catalog.preview) return false;
		this.queryKey = key;
		this.catalog = { items: [] };
		return true;
	}

	clearCursor(): void {
		this.catalog = { ...this.catalog, cursor: undefined, continuations: undefined };
	}

	setPreview(page: CustomizeCatalog): void {
		this.catalog = { items: page.items, preview: true };
	}

	setPage(page: CustomizePage, append: boolean): void {
		const items = append ? [...this.catalog.items, ...page.items] : page.items;
		const unique = new Map<string, CustomizeItem>();
		for (const item of items) {
			if (!page.continuations || !unique.has(item.id)) unique.set(item.id, item);
		}
		this.catalog = { ...page, items: [...unique.values()] };
	}

	/** Keep provider order for ties. Discovery search may also match text outside the visible summary. */
	getItems(filter: string, sort: 'recommended' | 'updated' | 'installed'): CustomizeItem[] {
		const query = filter.trim().toLocaleLowerCase();
		const matches = (item: CustomizeItem) => `${item.name} ${item.description} ${item.metadata ?? ''}`.toLocaleLowerCase().includes(query);
		const relevance = (item: CustomizeItem) => {
			const name = item.name.toLocaleLowerCase();
			return name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : 3;
		};
		return this.catalog.items.filter(item => sort !== 'installed' || !query || matches(item)).sort((left, right) => {
			if (sort === 'installed') {
				return (right.firstInstalledAt ?? -1) - (left.firstInstalledAt ?? -1);
			}
			if (query) {
				const score = relevance(left) - relevance(right);
				if (score) return score;
			}
			if (sort === 'recommended') {
				const rank = (left.recommendationRank ?? Infinity) - (right.recommendationRank ?? Infinity);
				if (rank) return rank;
			}
			return (right.updatedAt ?? '').localeCompare(left.updatedAt ?? '');
		});
	}
}
