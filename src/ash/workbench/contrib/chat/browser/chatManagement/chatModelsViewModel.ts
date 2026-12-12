import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import Severity from '../../../../../base/common/severity.js';
import { matchesWords, matchesCamelCase, matchesContiguousSubString, type IMatch } from '../../../../../base/common/filters.js';
import { localize } from '../../../../../nls.js';
import { modelRefIdentity, type ModelCatalogEntry, type ModelCatalogStatus } from '../../../../services/chat/common/modelCatalog.js';
import { ILanguageModelsService } from '../../common/languageModels.js';

export const MODEL_ENTRY_TEMPLATE_ID = 'model.entry.template';
export const VENDOR_ENTRY_TEMPLATE_ID = 'vendor.entry.template';

/** Only advertise capabilities backed by the current catalog contract. */
export const SEARCH_SUGGESTIONS = { CAPABILITIES: ['@capability:vision', '@capability:tools', '@capability:agent'] };

export interface ILanguageModelProvider {
	readonly vendor: { readonly vendor: string; readonly displayName: string; readonly connection?: string; readonly catalog?: ModelCatalogStatus; readonly configured?: boolean; };
	readonly group: { readonly vendor: string; readonly name: string; };
}

/** Keeps the domain catalog entry intact; presentation does not invent transport metadata. */
export interface ILanguageModel extends ModelCatalogEntry {
	readonly identifier: string;
	readonly provider: ILanguageModelProvider;
	readonly hidden: boolean;
}

export interface ILanguageModelEntry {
	readonly type: 'model';
	readonly id: string;
	/** Stable across filtering and visibility edits until the next visit to Models settings. */
	readonly order: number;
	readonly templateId: string;
	readonly model: ILanguageModel;
	readonly modelNameMatches?: readonly IMatch[];
}

export interface ILanguageModelProviderEntry {
	readonly type: 'vendor';
	readonly id: string;
	readonly label: string;
	readonly templateId: string;
	readonly vendorEntry: ILanguageModelProvider;
}

export interface IStatusEntry {
	readonly type: 'status';
	readonly id: string;
	readonly message: string;
	readonly severity: Severity;
	readonly provider?: string;
}

export type IViewModelEntry = ILanguageModelEntry | ILanguageModelProviderEntry | IStatusEntry;

export interface IViewModelChangeEvent {
	readonly at: number;
	readonly removed: number;
	readonly added: IViewModelEntry[];
}

export function isLanguageModelProviderEntry(entry: IViewModelEntry): entry is ILanguageModelProviderEntry { return entry.type === 'vendor'; }
export function isStatusEntry(entry: IViewModelEntry): entry is IStatusEntry { return entry.type === 'status'; }
export function getManageModelsProviderLabel(model: ILanguageModel): string { return model.provider.group.name; }

/** Settings groups Kimi Desktop with Kimi while keeping the connection's model identities. */
export function getModelSettingsProviderId(provider: string): string { return provider === 'kimi-desktop' ? 'kimi' : provider; }

/** Owns the catalog projection. Durable visibility and provider declarations remain in their services. */
export class ChatModelsViewModel extends Disposable {
	private readonly changed = this._register(new Emitter<IViewModelChangeEvent>());
	public readonly onDidChange = this.changed.event;
	private catalog: readonly ModelCatalogEntry[] = [];
	private readonly modelOrder = new Map<string, number>();
	private vendors: ILanguageModelProvider['vendor'][] = [];
	private catalogProviderNames = new Map<string, string>();
	private entries: IViewModelEntry[] = [];
	private query = '';
	private dirty = true;
	private generation = 0;
	private failure: IStatusEntry | undefined;
	public selectedEntry: IViewModelEntry | undefined;

	constructor(@ILanguageModelsService private readonly models: ILanguageModelsService) {
		super();
		this._register(models.onDidChangeModels(() => {
			this.dirty = true;
			this.rebuild();
			void this.refresh().catch(() => { /* The current failure is published as a status entry. */ });
		}));
	}

	public get viewModelEntries(): readonly IViewModelEntry[] { return this.entries; }
	public resetModelOrder(): void {
		this.modelOrder.clear();
		this.rebuild();
	}
	public shouldRefilter(): boolean { return this.dirty; }
	public getVendors(): ILanguageModelProvider['vendor'][] {
		return [...new Map([...this.getConfiguredVendors().map(provider => provider.vendor), ...this.vendors].map(vendor => [vendor.vendor, vendor])).values()];
	}

	public getCatalogProviders(previous: readonly { readonly id: string; }[] = []): readonly { readonly id: string; readonly label: string; }[] {
		// A retired catalog clears the rows before its replacement arrives. Keep tabs for
		// known connections so an empty list cannot blur and submit a credential draft.
		const ids = this.catalog.length
			? this.catalog.map(entry => getModelSettingsProviderId(entry.model.provider))
			: previous.map(option => option.id).filter(id => this.catalogProviderNames.has(id));
		return [...new Set(ids)].map(id => ({
			id,
			label: this.catalogProviderNames.get(id) ?? (id === 'kimi' ? 'Kimi' : this.provider(id).group.name),
		}));
	}

	public filter(searchValue: string): readonly IViewModelEntry[] {
		if (this.query !== searchValue || this.dirty) {
			this.query = searchValue;
			this.rebuild();
		}
		return this.entries;
	}

	public async refresh(reloadCatalog = false): Promise<void> {
		const generation = ++this.generation;
		// Credential observations must not hold the catalog hostage to an unrelated pending key read.
		void this.models.listModelProviders().then(providers => {
			if (this.isDisposed || generation !== this.generation) { return; }
			const vendors = new Map<string, ILanguageModelProvider['vendor']>();
			const providerNames = new Map<string, string>();
			for (const provider of providers) {
				// A subscription label describes a connection. Prefer the vendor's canonical entry for the catalog tab.
				if (!providerNames.has(provider.provider) || provider.connection === provider.provider) {
					providerNames.set(provider.provider, provider.displayName);
				}
				const id = provider.catalog?.provider ?? provider.connection;
				if (!vendors.has(id) || provider.catalog || provider.active) {
					vendors.set(id, { vendor: id, connection: provider.connection, displayName: provider.displayName, catalog: provider.catalog, configured: provider.configured });
				}
			}
			this.vendors = [...vendors.values()];
			this.catalogProviderNames = providerNames;
			this.rebuild();
		}).catch(() => { /* Connection IDs remain usable labels when provider metadata is unavailable. */ });
		try {
			const catalog = await (reloadCatalog ? this.models.refreshModels() : this.models.listModelCatalog());
			if (this.isDisposed || generation !== this.generation) { return; }
			this.catalog = catalog;
			this.failure = undefined;
			this.rebuild();
		} catch (error) {
			if (this.isDisposed || generation !== this.generation) { return; }
			this.failure = { type: 'status', id: 'models.catalog.error', severity: Severity.Error, message: localize('sessions.settings.modelsLoadFailed', 'Could not load models.') };
			this.rebuild();
			throw error;
		}
	}

	public getConfiguredVendors(): ILanguageModelProvider[] {
		return [...new Set([...this.catalog.map(entry => entry.model.provider), ...this.vendors.filter(vendor => vendor.catalog || vendor.configured).map(vendor => vendor.vendor)])].map(id => this.provider(id));
	}

	/** Persistence is asynchronous in Ash; errors reach the invoking control instead of disappearing. */
	public async toggleModelHidden(entry: ILanguageModelEntry): Promise<void> {
		try {
			await this.models.setModelVisible(entry.model.model, entry.model.hidden);
		} finally {
			if (!this.isDisposed) { this.rebuild(); }
		}
	}

	private provider(id: string): ILanguageModelProvider {
		const vendor = this.vendors.find(vendor => vendor.vendor === id) ?? { vendor: id, displayName: id };
		return { vendor, group: { vendor: id, name: vendor.displayName } };
	}

	private model(entry: ModelCatalogEntry): ILanguageModel {
		return { ...entry, identifier: modelRefIdentity(entry.model), provider: this.provider(entry.model.provider), hidden: !this.models.isModelVisible(entry.model) };
	}

	private entry(model: ILanguageModel): ILanguageModelEntry {
		return { type: 'model', id: model.identifier, order: this.modelOrder.get(model.identifier)!, templateId: MODEL_ENTRY_TEMPLATE_ID, model };
	}

	private groupId(provider: ILanguageModelProvider): string { return `provider:${provider.group.vendor}`; }

	private rebuild(): void {
		// Rank the full catalog so searches cannot determine the visit's order. Later discoveries
		// append to that order without moving models the user is already configuring.
		const newModels = this.catalog.filter(entry => !this.modelOrder.has(modelRefIdentity(entry.model)))
			.sort((a, b) => Number(this.models.isModelVisible(b.model)) - Number(this.models.isModelVisible(a.model)));
		for (const entry of newModels) {
			this.modelOrder.set(modelRefIdentity(entry.model), this.modelOrder.size);
		}
		const providers: string[] = [];
		const capabilities: string[] = [];
		const text = this.query.replace(/@provider:\s*(?:"([^"]*)"|(\S+))/giu, (_match, quoted: string | undefined, plain: string | undefined) => {
			providers.push((quoted ?? plain ?? '').trim().toLocaleLowerCase());
			return '';
		}).replace(/@capability:\s*(\S+)/giu, (_match, value: string) => { capabilities.push(value.toLocaleLowerCase()); return ''; });
		const terms = (text.match(/"[^"]*"|\S+/gu) ?? []).map(term => term.replace(/^"|"$/gu, '').toLocaleLowerCase());
		const search = terms.join(' ');
		const matches = (value: string): IMatch[] | null => matchesContiguousSubString(search, value) ?? matchesWords(search, value, true) ?? matchesCamelCase(search, value);
		const groups = this.getConfiguredVendors();
		const next: IViewModelEntry[] = [];
		if (this.failure) { next.push(this.failure); }
		for (const provider of groups) {
			const providerText = `${provider.vendor.vendor} ${provider.vendor.displayName}`.toLocaleLowerCase();
			const providerNames = [provider.vendor.vendor, provider.vendor.displayName, provider.group.vendor, provider.group.name].map(value => value.toLocaleLowerCase());
			if (providers.length && !providers.some(value => providerNames.includes(value))) { continue; }
			const groupModels = this.catalog.filter(entry => entry.model.provider === provider.group.vendor).map(entry => this.model(entry));
			const models = groupModels.filter(model => {
				if (!capabilities.every(capability => {
					switch (capability) {
						case 'vision': return model.inputModalities?.includes('image') === true;
						case 'tools': case 'toolcalling': return model.capabilities?.toolCalling === 'supported';
						case 'agent': return model.capabilities?.agentMode === 'supported';
						default: return false;
					}
				})) { return false; }
				const searchable = `${model.displayName} ${model.model.provider}/${model.model.model} ${providerText} ${model.source?.providerId ?? ''} ${model.source?.metadata ?? ''} ${model.capabilities?.toolCalling === 'supported' ? 'tools toolCalling' : ''} ${model.capabilities?.agentMode === 'supported' ? 'agent' : ''} ${model.inputModalities?.includes('image') ? 'vision' : ''}`.toLocaleLowerCase();
				return terms.every(term => searchable.includes(term)) || !!matches(model.displayName) || !!matches(model.model.model);
			});
			const status = this.catalogStatus(provider, groupModels.length);
			if (!models.length && (!status || capabilities.length || !terms.every(term => providerText.includes(term)))) { continue; }
			const id = this.groupId(provider);
			next.push({ type: 'vendor', id, label: provider.group.name, templateId: VENDOR_ENTRY_TEMPLATE_ID, vendorEntry: provider });
			if (status) { next.push(status); }
			next.push(...models.map(model => ({ ...this.entry(model), modelNameMatches: search ? matches(model.displayName) ?? undefined : undefined })));
		}
		const removed = this.entries.length;
		const selection = this.selectedEntry?.id;
		this.entries = next;
		this.selectedEntry = selection ? next.find(entry => entry.id === selection) : undefined;
		this.dirty = false;
		this.changed.fire({ at: 0, removed, added: next });
	}

	private catalogStatus(provider: ILanguageModelProvider, count: number): IStatusEntry | undefined {
		const catalog = provider.vendor.catalog;
		if (!catalog) { return undefined; }
		let message: string | undefined;
		let severity = Severity.Info;
		if (catalog.issues.includes('authenticationRequired')) { message = localize('models.catalog.authenticationRequired', 'Model discovery requires authentication. Configure this connection.'); severity = Severity.Warning; }
		else if (catalog.issues.includes('refreshFailed')) { message = localize('models.catalog.refreshFailed', 'Could not refresh this connection. Previously known models are retained.'); severity = Severity.Warning; }
		else if (catalog.issues.includes('discoveryUnsupported')) { message = localize('models.catalog.discoveryUnsupported', 'This connection does not support model discovery.'); }
		else if (catalog.freshness === 'expired' || catalog.freshness === 'staleUsable' || catalog.issues.includes('staleCatalog')) { message = localize('models.catalog.stale', 'Showing a saved model catalog. Refresh to check for changes.'); }
		else if (catalog.freshness === 'staticOnly') { message = localize('models.catalog.staticOnly', 'Using model declarations; no provider observation is available.'); }
		else if (!count) { message = localize('models.catalog.emptyConnection', 'This connection returned no models.'); }
		return message ? { type: 'status', id: `status:${provider.group.vendor}`, provider: provider.group.vendor, severity, message } : undefined;
	}
}
