import { isRecord } from '../../../../base/common/types.js';
import { LRUCache } from '../../../../base/common/map.js';
import { Emitter } from '../../../../base/common/event.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { readExtensionTips } from '../../../../platform/extensionManagement/common/extensionTipsService.js';
import { ExtensionUiTarget } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { ExtensionUpdatePolicy, ExtensionUpdatesSnapshot } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { ExtensionsInstalledPackageDto, ExtensionsPackageSummaryDto } from '../../../../../../.build/protocol/typescript/index.js';
import type { PluginTool, PluginToolDetails, PluginToolPermission, ExtensionsBuiltInProviders, ExtensionsEditorExtensionPolicy, ExtensionsEditorExtensionPolicyAction, ExtensionsEditorExtensions, ExtensionsRecommendationEnvironment } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IServerEventApi } from '../../../../platform/agentHost/common/appServerApi.js';
import type { IExtensionManagementApi } from '../../../../platform/extensionManagement/common/extensionManagementApi.js';
import type { IExtensionManagementService, ExtensionsAcquiredCapability, ExtensionsBrowseSnapshot, ExtensionsInstalledPackage, ExtensionsPackageDetails, ExtensionsPackageSummary, ExtensionsSearchOptions, ExtensionsSearchPage, ExtensionRegistrySources, AshExtensionSource } from '../../../../platform/extensionManagement/common/extensionManagementService.js';

// Short-lived view projections only. The verified catalog and its refresh
// interval belong to the App Server. Keep typed searches out of the LRU.
class BrowseCache<T> {
	private readonly snapshots = new LRUCache<string, { value: T; expires: number; }>(32);
	private readonly pending = new Map<string, { result: Promise<T>; refresh: boolean; }>();

	get(key: string): T | undefined {
		const entry = this.snapshots.get(key);
		if (entry && entry.expires > Date.now()) { return entry.value; }
		this.snapshots.delete(key);
		return undefined;
	}

	read(key: string, refresh: boolean, load: () => Promise<T>, retain: (value: T) => boolean): Promise<T> {
		const existing = this.pending.get(key);
		if (existing && (!refresh || existing.refresh)) { return existing.result; }
		if (!refresh) {
			const cached = this.get(key);
			if (cached) { return Promise.resolve(cached); }
		}
		this.snapshots.delete(key);
		const result = load().then(value => {
			if (this.pending.get(key)?.result === result && retain(value)) {
				this.snapshots.set(key, { value, expires: Date.now() + 60_000 });
			}
			return value;
		}).finally(() => {
			if (this.pending.get(key)?.result === result) { this.pending.delete(key); }
		});
		this.pending.set(key, { result, refresh });
		return result;
	}

	clear(): void {
		this.snapshots.clear();
		this.pending.clear();
	}
}

/** App Server adapter and owner of path-free Renderer browse snapshots. */
export class AppServerExtensionManagementService extends Disposable implements IExtensionManagementService {
	declare readonly _serviceBrand: undefined;
	private readonly browseSnapshots = new BrowseCache<ExtensionsBrowseSnapshot>();
	private readonly icons = new BrowseCache<string | undefined>();
	private readonly firstPages = new BrowseCache<ExtensionsSearchPage>();
	private installedInstanceId: string | undefined;
	private installedGeneration = 0;
	private readonly _onDidChangeInstalled = this._register(new Emitter<void>());

	readonly onDidChangeInstalled = this._onDidChangeInstalled.event;

	async updates(): Promise<ExtensionUpdatesSnapshot> {
		return updateSnapshot(await this.api.updates());
	}

	async setUpdatePolicy(policy: ExtensionUpdatePolicy, expectedRevision: number): Promise<ExtensionUpdatesSnapshot> {
		return updateSnapshot(await this.api.setUpdatePolicy({ policy, expectedRevision }));
	}

	async checkForUpdates(): Promise<ExtensionUpdatesSnapshot> {
		return updateSnapshot(await this.api.checkForUpdates());
	}

	async recommendationEnvironment(): Promise<ExtensionsRecommendationEnvironment> {
		const environment = await this.api.recommendationEnvironment();
		return {
			platform: environment.platform, executables: environment.executables,
			...(environment.catalog === undefined ? {} : { catalog: readExtensionTips(environment.catalog) }),
		};
	}

	sources(): Promise<ExtensionRegistrySources> { return this.api.sources(); }

	searchPage(query: string, options: ExtensionsSearchOptions & { readonly sourceId: string; readonly pageSize: number; readonly cursor?: string; readonly forceRefresh?: boolean; }): Promise<ExtensionsSearchPage> {
		const { sourceId, pageSize, cursor } = options;
		const refresh = !!options.forceRefresh && cursor === undefined;
		const load = async () => {
			const page = await this.api.searchPage({
				query, sourceId, pageSize, cursor: cursor ?? null, packageType: options.packageType ?? null,
				capabilityKind: options.capabilityKind ?? null, languageId: options.languageId ?? null,
				...(refresh && { forceRefresh: true }),
			});
			const total = Number(page.total);
			if (!Number.isSafeInteger(total) || total < 0 || total < page.packages.length || page.packages.length > pageSize) {
				throw new TypeError(localize({ bundle: 'ash.extensions', key: 'marketplaceInvalidCount' }, 'The registry returned an invalid result count.'));
			}
			return { packages: page.packages.map(packageSummary), total, nextCursor: page.nextCursor ?? undefined };
		};
		if (query || cursor !== undefined) { return load(); }
		const key = JSON.stringify([sourceId, pageSize, browseKey(query, options)]);
		return this.firstPages.read(key, refresh, load, page => page.nextCursor === undefined);
	}

	async addSource(source: AshExtensionSource, expectedRevision: number): Promise<ExtensionRegistrySources> {
		const result = await this.api.addSource({ ...source, expectedRevision });
		this.invalidateBrowse();
		return result;
	}

	async setSourceEnabled(sourceId: string, enabled: boolean, expectedRevision: number): Promise<ExtensionRegistrySources> {
		const result = await this.api.setSourceEnabled({ sourceId, enabled, expectedRevision });
		this.invalidateBrowse();
		return result;
	}

	public listBuiltInProviders(): Promise<ExtensionsBuiltInProviders> { return this.api.builtInProviders(); }
	public async getToolDetails(id: string, tool: string): Promise<PluginToolDetails> {
		const { description, inputSchema } = await this.api.toolDetails({ id, tool });
		if (!isRecord(inputSchema) || inputSchema.type !== 'object'
			|| (inputSchema.properties !== undefined && !isRecord(inputSchema.properties))
			|| (inputSchema.required !== undefined && (!Array.isArray(inputSchema.required) || !inputSchema.required.every(key => typeof key === 'string')))) {
			throw new TypeError('Invalid plugin tool input schema');
		}
		const required = new Set(inputSchema.required ?? []);
		const inputs = Object.entries(inputSchema.properties ?? {}).map(([name, property]) => {
			const { type, description } = isRecord(property) ? property : {};
			const types = typeof type === 'string' ? [type] : Array.isArray(type) ? type.filter(value => typeof value === 'string') : [];
			return { name, types, required: required.has(name), description: typeof description === 'string' ? description : undefined };
		});
		return { description, inputs, inputSchema };
	}

	public setToolPermission(id: string, tools: readonly PluginTool[], permission: PluginToolPermission, expectedRevision: number): Promise<ExtensionsBuiltInProviders> {
		const definitions = Object.fromEntries(tools.map(tool => [tool.name, tool.definitionDigest]));
		return this.api.setToolPermission({ id, tools: definitions, permission, expectedRevision });
	}
	public setBuiltInProviderEnabled(id: string, enabled: boolean, expectedRevision: number): Promise<ExtensionsBuiltInProviders> { return this.api.setBuiltInProviderEnablement({ id, enabled, expectedRevision }); }

	listEditorExtensions(): Promise<ExtensionsEditorExtensions> {
		return this.api.editorExtensions();
	}

	setEditorExtensionPolicy(extension: ExtensionsEditorExtensionPolicy, action: ExtensionsEditorExtensionPolicyAction, expectedRevision: number): Promise<ExtensionsEditorExtensions> {
		return this.api.setEditorExtensionPolicy({ installationId: extension.installationId, packageDigest: extension.package.digest, expectedRevision, action });
	}

	constructor(private readonly api: IExtensionManagementApi, events: IServerEventApi) {
		super();
		const subscription = events.subscribe(event => {
			if (event.method !== 'extensions/changed') return;
			this.acceptInstalledGeneration(event.params.instanceId, event.params.generation, true);
		});
		this._register(toDisposable(() => subscription.dispose()));
	}

	cachedLookup(packageIds: readonly string[]): ExtensionsBrowseSnapshot | undefined {
		return this.browseSnapshots.get(browseKey(packageIds));
	}

	lookup(packageIds: readonly string[]): Promise<ExtensionsBrowseSnapshot> {
		return this.loadBrowse(packageIds, {}, false);
	}

	cachedBrowse(query: string, options: ExtensionsSearchOptions = {}): ExtensionsBrowseSnapshot | undefined {
		return this.browseSnapshots.get(browseKey(query, options));
	}

	browse(query: string, options: ExtensionsSearchOptions = {}): Promise<ExtensionsBrowseSnapshot> {
		return this.loadBrowse(query, options, false);
	}

	refreshBrowse(query: string, options: ExtensionsSearchOptions = {}): Promise<ExtensionsBrowseSnapshot> {
		return this.loadBrowse(query, options, true);
	}

	async search(query: string, options: ExtensionsSearchOptions = {}): Promise<readonly ExtensionsPackageSummary[]> {
		return (await this.api.search({ query, packageType: options.packageType ?? null, limit: options.limit ?? null, capabilityKind: options.capabilityKind ?? null, languageId: options.languageId ?? null })).packages.map(packageSummary);
	}

	async getPackageIcon(packageId: string, version: string): Promise<string | undefined> {
		return this.icons.read(JSON.stringify([packageId, version]), false, async () => {
			const image = await this.api.icon({ packageId, version });
			if (image?.mediaType !== 'image/svg+xml' || image.dataBase64.length > 87384
				|| !/^[A-Za-z0-9+/]+={0,2}$/u.test(image.dataBase64)) {
				return undefined;
			}
			return `data:image/svg+xml;base64,${image.dataBase64}`;
		}, value => !!value).catch(() => undefined);
	}

	async get(packageId: string, version?: string, options?: { readonly forceRefresh?: boolean; }): Promise<ExtensionsPackageDetails> {
		const details = await this.api.get({ packageId, version: version ?? null, ...(options?.forceRefresh && { forceRefresh: true }) });
		return {
			package: details.package, packageType: details.packageType, displayName: details.displayName,
			get description() { return localizedText(details.localizedDescriptions) ?? details.description; },
			...(details.localizedOverviews && { overview: localizedText(details.localizedOverviews) }),
			...(details.developer && { developer: details.developer }),
			...(details.updatedAt && { updatedAt: details.updatedAt }),
			...(details.archiveSizeBytes !== undefined && { archiveSizeBytes: details.archiveSizeBytes }),
			...(details.downloadSizeBytes !== undefined && { downloadSizeBytes: details.downloadSizeBytes }),
			license: details.license, source: details.source, upstream: details.upstream,
			capabilities: details.capabilities.map(({ mcpPreview, ...capability }) => mcpPreview ? {
				...capability,
				mcpPreview: {
					apiUrl: mcpPreview.apiUrl, mcpUrl: mcpPreview.mcpUrl, hosting: mcpPreview.hosting,
					label: localizedText(mcpPreview.label), description: localizedText(mcpPreview.description),
					tools: mcpPreview.tools, connectors: mcpPreview.connectors,
				},
			} : capability),
			...(details.uiTargets ? { uiTargets: uiTargets(details.uiTargets) } : {}),
		};
	}

	download(packageId: string, version?: string) {
		return this.api.download({ packageId, version: version ?? null });
	}

	async install(packageId: string, version?: string): Promise<ExtensionsInstalledPackage> {
		return installedPackage(await this.api.install({ packageId, version: version ?? null }));
	}

	async update(installationId: string, version?: string): Promise<ExtensionsInstalledPackage> {
		return installedPackage(await this.api.update({ installationId, version: version ?? null }));
	}

	async uninstall(installationId: string, mode: 'ifUnused' | 'whenUnused' = 'whenUnused'): Promise<void> {
		await this.api.uninstall({ installationId, mode });
	}

	async listInstalled(): Promise<readonly ExtensionsInstalledPackage[]> {
		const result = await this.api.listInstalled();
		// A sidebar read can observe an installation before the change event arrives.
		this.acceptInstalledGeneration(result.instanceId, result.generation, false);
		return result.packages.map(installedPackage);
	}

	private acceptInstalledGeneration(instanceId: string, generation: number, notification: boolean): void {
		if (instanceId === this.installedInstanceId && generation <= this.installedGeneration) { return; }
		const initialRead = !notification && this.installedInstanceId === undefined;
		this.installedInstanceId = instanceId;
		this.installedGeneration = generation;
		if (!initialRead) {
			this.invalidateBrowse();
			this._onDidChangeInstalled.fire();
		}
	}

	acquireCapability(capabilityId: string): Promise<ExtensionsAcquiredCapability> {
		return this.api.acquireCapability({ capability: { id: capabilityId } });
	}

	releaseCapability(leaseId: string): Promise<void> {
		return this.api.releaseCapability({ leaseId });
	}

	openResource(leaseId: string, resourceId: string) {
		return this.api.openResource({ leaseId, resource: { id: resourceId } });
	}

	private loadBrowse(request: string | readonly string[], options: ExtensionsSearchOptions, refresh: boolean): Promise<ExtensionsBrowseSnapshot> {
		const query = typeof request === 'string' ? request : '';
		return this.browseSnapshots.read(browseKey(request, options), refresh, async () => {
			const [searchResult, installed] = await Promise.all([
				typeof request !== 'string' ? this.api.lookup({ packageIds: [...request] }) : this.api.search({
					query, packageType: options.packageType ?? null, limit: options.limit ?? null,
					capabilityKind: options.capabilityKind ?? null, languageId: options.languageId ?? null,
					...(refresh && { forceRefresh: true }),
				}),
				this.listInstalled(),
			]);
			return Object.freeze({
				query, options, unavailableSources: Object.freeze(searchResult.unavailableSources ?? []),
				packages: Object.freeze(searchResult.packages.map(packageSummary)), installed: Object.freeze([...installed]),
			});
		}, snapshot => !query && !snapshot.unavailableSources.length);
	}

	private invalidateBrowse(): void {
		this.browseSnapshots.clear();
		this.firstPages.clear();
		this.icons.clear();
	}
}

function browseKey(query: string | readonly string[], options: ExtensionsSearchOptions = {}): string {
	return JSON.stringify([query, options.packageType ?? null, options.limit ?? null, options.capabilityKind ?? null, options.languageId ?? null]);
}

function updateSnapshot(value: import('../../../../../../.build/protocol/typescript/index.js').ExtensionsUpdatesResult): ExtensionUpdatesSnapshot {
	return { revision: value.revision, policy: value.policy, canManage: value.canManage, checking: value.checking, lastCheckedAt: value.lastCheckedAt ?? undefined, available: value.available, updated: value.updated, failures: value.failures };
}

function uiTargets(value: readonly ('ide' | 'agents')[]): readonly ExtensionUiTarget[] {
	return value.map(target => target === 'ide' ? ExtensionUiTarget.IDE : ExtensionUiTarget.Agents);
}

function localizedText(translations: Readonly<Record<string, string>> | undefined): string | undefined {
	if (!translations) { return undefined; }
	const locale = getNLSLanguage();
	return translations[locale] ?? translations[locale.split('-')[0]!] ?? translations.en;
}

function packageSummary(value: ExtensionsPackageSummaryDto): ExtensionsPackageSummary {
	return {
		id: value.id, version: value.version, packageType: value.packageType, displayName: value.displayName,
		// Cached pages and installed summaries outlive the display language.
		get description() { return localizedText(value.localizedDescriptions) ?? value.description; },
		...(value.hasIcon && { hasIcon: true }),
		...(value.updatedAt && { updatedAt: value.updatedAt }),
		...(value.recommendationRank && { recommendationRank: value.recommendationRank }),
		...(value.uiTargets ? { uiTargets: uiTargets(value.uiTargets) } : {}),
	};
}

export function installedPackage({ summary, ...entry }: ExtensionsInstalledPackageDto): ExtensionsInstalledPackage {
	if (!summary) return entry;
	if (summary.id !== entry.package.id || summary.version !== entry.package.version) {
		throw new Error('Extension summary does not match the installed package');
	}
	return { ...entry, summary: packageSummary(summary) };
}
