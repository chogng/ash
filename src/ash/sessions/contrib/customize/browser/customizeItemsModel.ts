import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import type { CustomizeItem } from './customizeItems.js';
import type { CustomizeCatalog, CustomizeSection, CustomizeSectionContribution } from './customizeSectionRegistry.js';

/** Per-editor catalog shared with the sidebar. Sections own the underlying domain data. */
export class CustomizeItemsModel extends Disposable {
	private readonly installedReads = new Map<string, { sessionId: string | undefined; result: Promise<CustomizeCatalog>; }>();
	private readonly installed = observableValue<ReadonlyMap<string, CustomizeCatalog>>(this, new Map());
	readonly installedCatalogs: IObservable<ReadonlyMap<string, CustomizeCatalog>> = this.installed;
	private queryKey: string | undefined;
	private catalog: CustomizeCatalog & { readonly preview?: boolean; } = { items: [] };

	constructor(
		private readonly getSection: (section: CustomizeSectionContribution) => CustomizeSection,
		private readonly getSessionId: () => string | undefined,
	) {
		super();
	}

	get note(): string { return this.catalog.note ?? ''; }
	get cursor() { return this.catalog.cursor; }
	get empty(): boolean { return this.catalog.items.length === 0; }

	invalidateInstalled(id: string): void {
		this.installedReads.delete(id);
	}

	/** The sidebar and the installed results use the same pending read and catalog. */
	readInstalled(section: CustomizeSectionContribution): Promise<CustomizeCatalog> {
		const instance = this.getSection(section);
		const scope = section.sessionScoped ? this.getSessionId() : undefined;
		if (!section.showInstalledInSidebar) {
			return instance.readInstalled(scope);
		}
		const pending = this.installedReads.get(section.id);
		if (pending && pending.sessionId === scope) {
			return pending.result;
		}
		const result = instance.readInstalled(scope).then(catalog => {
			if (!this.isDisposed && this.installedReads.get(section.id)?.result === result
				&& (!section.sessionScoped || scope === this.getSessionId())) {
				this.installed.set(new Map(this.installed.get()).set(section.id, catalog), undefined);
			}
			return catalog;
		}).finally(() => {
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
		this.catalog = { ...this.catalog, cursor: undefined };
	}

	setPreview(page: CustomizeCatalog): void {
		this.catalog = { items: page.items, preview: true };
	}

	setPage(page: CustomizeCatalog, append: boolean): void {
		const items = append ? [...this.catalog.items, ...page.items] : page.items;
		const unique = new Map(items.map(item => [item.id, item]));
		this.catalog = { ...page, items: [...unique.values()] };
	}

	/** Discovery is filtered by the provider. Only filter installed items locally. */
	getItems(filter: string, descending: boolean): CustomizeItem[] {
		const query = filter.trim().toLocaleLowerCase();
		return this.catalog.items
			.filter(item => !query || `${item.name} ${item.description} ${item.metadata ?? ''}`.toLocaleLowerCase().includes(query))
			.sort((left, right) => left.name.localeCompare(right.name) * (descending ? -1 : 1));
	}
}
