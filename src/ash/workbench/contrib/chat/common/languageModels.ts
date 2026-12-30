import type { AgentModelCatalog, AgentModelProviders, AgentModelDefaults, ModelReasoningEffort, ModelCatalogStatus, ModelSelectionAvailability } from '../../../../platform/models/common/agentModels.js';
import { TaskQueue } from '../../../../base/common/async.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IAgentModelsService, type CustomModelProvider, type ModelProviderConnectionTest, type ModelProviderConnectionTestResult, type ModelProviderTestResult } from '../../../../platform/models/common/agentModels.js';
import type { ModelPreferencesUpdate } from '../../../../platform/models/common/agentModels.js';
import type { ApprovalReviewModelSelection } from '../../../../platform/models/common/agentModels.js';
import { IAppServerApi } from '../../../../platform/agentHost/common/appServerApi.js';
import { IAccountService, type AccountState, type ProviderSubscriptionQuota, type ProviderSubscriptionRenewal } from '../../../../platform/accounts/common/accountService.js';
import { ILanguageModelsConfigurationService } from './languageModelsConfiguration.js';
import type { ModelRef, ModelProviderCredentialStatus } from '../../../services/chat/common/chatService.js';
import { isTaskModel, modelRefIdentity, type ModelCatalogEntry } from '../../../services/chat/common/modelCatalog.js';

export interface ModelDiagnosticSummary {
	readonly failed: readonly ModelRef[];
	readonly total: number;
}

/** Model catalog, provider credentials and picker preferences shared by both windows. */
export interface ILanguageModelsService {
	readonly _serviceBrand: undefined;
	readModelAvailability(model: ModelRef | undefined): Promise<ModelSelectionAvailability>;
	readApprovalReviewModel(): Promise<ApprovalReviewModelSelection>;
	setApprovalReviewModel(selection: ApprovalReviewModelSelection): Promise<void>;
	setModelPreferences(model: ModelRef, update: ModelPreferencesUpdate): Promise<void>;
	readonly onDidChangeModels: Event<void>;
	listModels(): Promise<readonly ModelCatalogEntry[]>;
	getDefaultNewChatModel(models: readonly ModelCatalogEntry[]): ModelRef | undefined;
	readModelDefaults(): Promise<AgentModelDefaults>;
	rememberSelectedModel(model: ModelRef | undefined): Promise<void>;
	saveReasoningEffort(effort: ModelReasoningEffort | undefined): Promise<void>;
	/** All selectable models, including ones hidden from pickers. */
	listModelCatalog(): Promise<readonly ModelCatalogEntry[]>;
	runModelDiagnostics(confirm: (count: number) => Promise<boolean>, signal: AbortSignal): Promise<ModelDiagnosticSummary | undefined>;
	listCustomModelProviders(): Promise<readonly CustomModelProvider[]>;
	saveCustomModelProvider(provider: CustomModelProvider): Promise<void>;
	testProviderConnection(target: ModelProviderConnectionTest): Promise<ModelProviderConnectionTestResult>;
	testProviderModel(provider: CustomModelProvider, model: string): Promise<ModelProviderTestResult>;
	listModelProviders(): Promise<readonly ModelProviderCredentialStatus[]>;
	readProviderSubscriptionQuota(connection: string, signal?: AbortSignal): Promise<ProviderSubscriptionQuota>;
	setProviderSubscriptionReuse(connection: string, enabled: boolean, renewal?: ProviderSubscriptionRenewal): Promise<void>;
	setModelProviderApiKey(connection: string, apiKey: string): Promise<void>;
	removeModelProviderApiKey(connection: string): Promise<void>;
	listAdvisorModels(): Promise<readonly ModelCatalogEntry[]>;
	refreshModels(forceDiscovery?: boolean): Promise<readonly ModelCatalogEntry[]>;
	isModelVisible(model: ModelRef): boolean;
	setModelVisible(model: ModelRef, visible: boolean): Promise<void>;
	removeCustomModelProvider(connection: string): Promise<void>;
	discoverProviderModels(connection: string, mode?: 'cached' | 'refresh'): Promise<readonly ModelCatalogEntry[]>;
}

export const ILanguageModelsService = createServiceIdentifier<ILanguageModelsService>('languageModelsService');

export class LanguageModelsService extends Disposable implements ILanguageModelsService {
	declare readonly _serviceBrand: undefined;
	public readApprovalReviewModel(): Promise<ApprovalReviewModelSelection> { return this.modelApi.readApprovalReviewModel(); }
	public async setApprovalReviewModel(selection: ApprovalReviewModelSelection): Promise<void> {
		await this.modelApi.setApprovalReviewModel(selection);
		this.changed.fire();
	}
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChangeModels = this.changed.event;
	private readonly selectionUpdates = new TaskQueue();
	private modelDefaults: AgentModelDefaults | undefined;
	private defaultsGeneration = 0;
	// A close/crash invalidates work even when no replacement transport generation has started.
	private connectionEpoch = 0;
	private diagnosticEpoch = 0;
	private modelCatalog: readonly ModelCatalogEntry[] = [];
	private catalogStatuses: readonly ModelCatalogStatus[] = [];
	private modelCatalogLoad: Promise<void> | undefined;
	private hasLoadedModelCatalog = false;
	private catalogRevision = 0;
	private catalogGeneration = 0;
	private catalogAttemptRevision = 0;
	private accountScope: string | undefined;
	private accountState: AccountState | undefined;
	private modelAccountConnections: ReadonlySet<string> | undefined;
	private providerState = '[]';
	private readonly externalScopes = new Map<string, string | null>();
	constructor(@IAgentModelsService private readonly modelApi: IAgentModelsService,
		@IAppServerApi private readonly appServer: IAppServerApi,
		@ILanguageModelsConfigurationService private readonly preferences: ILanguageModelsConfigurationService,
		@IAccountService private readonly accounts: IAccountService) {
		super();
		this._register(toDisposable(() => this.selectionUpdates.clearPending()));
		this._register(preferences.onDidChangeModels(() => this.changed.fire()));
		this._register(modelApi.onDidChangeModels(event => {
			if (event.reason === 'configuration') {
				this.diagnosticEpoch++;
				this.defaultsGeneration++;
				this.modelDefaults = undefined;
				this.changed.fire();
				// Connection removal may have no credential event, including when it originates in another window.
				this.invalidateModelCatalog();
			} else if (event.reason === 'catalog') {
				const scope = event.scope;
				if (scope && this.externalScopes.get(scope.connection) !== scope.identity) {
					this.externalScopes.set(scope.connection, scope.identity);
					this.retireModelCatalog();
				}
				this.invalidateModelCatalog();
			} else if (event.reason === 'credentials') {
				this.retireModelCatalog(true);
				this.invalidateModelCatalog();
			}
		}));
		this._register(accounts.onDidChangeAccounts(state => {
			this.accountState = state;
			const scope = accountCatalogScope(state, this.modelAccountConnections);
			if (scope !== this.accountScope) {
				this.accountScope = scope;
				this.retireModelCatalog();
			}
			this.invalidateModelCatalog();
		}));
		const connection = appServer.onConnectionState(state => {
			this.connectionEpoch++;
			this.defaultsGeneration++;
			this.modelDefaults = undefined;
			this.externalScopes.clear();
			this.accountScope = undefined;
			this.accountState = undefined;
			this.modelAccountConnections = undefined;
			this.retireModelCatalog();
			if (state === 'ready') { this.invalidateModelCatalog(); }
		});
		this._register(toDisposable(() => connection.dispose()));
		this._register(toDisposable(() => this.retireModelCatalog()));
	}
	public getDefaultNewChatModel(models: readonly ModelCatalogEntry[]): ModelRef | undefined {
		return this.preferences.getDefaultNewChatModel(models, this.modelDefaults?.model);
	}
	public async readModelAvailability(model: ModelRef | undefined): Promise<ModelSelectionAvailability> {
		const epoch = this.connectionEpoch;
		const generation = this.appServer.connectionGeneration;
		const availability = await this.modelApi.readModelAvailability(model);
		if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
		return availability;
	}
	public async readModelDefaults(): Promise<AgentModelDefaults> {
		const epoch = this.connectionEpoch;
		const connectionGeneration = this.appServer.connectionGeneration;
		for (; ;) {
			const generation = this.defaultsGeneration;
			const defaults = await this.modelApi.readDefaults();
			if (this.isDisposed || epoch !== this.connectionEpoch || connectionGeneration !== this.appServer.connectionGeneration) throw canceled();
			// Config notifications can trail a successful write. Reread that profile instead of reporting a failed choice.
			if (generation !== this.defaultsGeneration) continue;
			if (this.modelDefaults && defaults.revision < this.modelDefaults.revision) throw canceled();
			this.modelDefaults = defaults;
			return defaults;
		}
	}
	public rememberSelectedModel(model: ModelRef | undefined): Promise<void> {
		const epoch = this.connectionEpoch;
		const generation = this.appServer.connectionGeneration;
		return this.selectionUpdates.schedule(async () => {
			if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
			if (model === undefined) {
				// Auto inherits the backend model and effort. Clearing model would make that runtime unavailable.
				// Persist only this existing composer intent until the backend has a separate selection contract.
				this.preferences.rememberSelectedModel(undefined);
				return;
			}
			const defaults = await this.modelApi.readDefaults();
			if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
			await this.modelApi.configureDefaults({ model }, defaults.revision);
			if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
			await this.readModelDefaults();
			if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
			this.preferences.rememberSelectedModel(null);
		});
	}
	public saveReasoningEffort(effort: ModelReasoningEffort | undefined): Promise<void> {
		const epoch = this.connectionEpoch;
		const generation = this.appServer.connectionGeneration;
		return this.selectionUpdates.schedule(async () => {
			if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
			const defaults = await this.modelApi.readDefaults();
			if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
			await this.modelApi.configureDefaults({ reasoningEffort: effort ?? null }, defaults.revision);
			if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
			await this.readModelDefaults();
			if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServer.connectionGeneration) throw canceled();
		});
	}
	public isModelVisible(model: ModelRef): boolean { return this.preferences.isModelVisible(model); }
	public setModelVisible(model: ModelRef, visible: boolean): Promise<void> { return this.preferences.setModelVisible(model, visible); }
	public async removeCustomModelProvider(connection: string): Promise<void> {
		await this.modelApi.removeCustomProvider(connection);
		try { await this.preferences.removeProviderPreferences(connection); }
		finally { this.invalidateModelCatalog(); await this.refreshModels(); }
	}
	public async discoverProviderModels(connection: string, mode?: 'cached' | 'refresh'): Promise<readonly ModelCatalogEntry[]> {
		if (mode === 'cached') {
			return (await this.listModelCatalog()).filter(entry => entry.source?.connectionId === connection && entry.discovered);
		}
		// An older catalog request may predate the completed endpoint observation.
		try { return await this.modelApi.listProviderModels(connection); }
		finally {
			if (this.modelCatalogLoad) { await this.modelCatalogLoad.catch(() => { }); }
			await this.refreshModels();
		}
	}
	public async listModels(): Promise<readonly ModelCatalogEntry[]> {
		const [catalog] = await Promise.all([this.listModelCatalog(), this.modelDefaults ? undefined : this.readModelDefaults().catch(() => undefined)]);
		return catalog.filter(entry => this.isModelVisible(entry.model));
	}

	public async listModelCatalog(): Promise<readonly ModelCatalogEntry[]> {
		if (this.hasLoadedModelCatalog) { return this.modelCatalog; }
		return this.refreshModels();
	}

	public async listCustomModelProviders(): Promise<readonly CustomModelProvider[]> {
		return this.modelApi.listCustomProviders();
	}

	public async saveCustomModelProvider(provider: CustomModelProvider): Promise<void> {
		await this.modelApi.saveCustomProvider(provider);
	}

	public async setModelPreferences(model: ModelRef, update: ModelPreferencesUpdate): Promise<void> {
		await this.modelApi.setModelPreferences(model, update);
		// A catalog request started before the save cannot report the new preferences.
		if (this.modelCatalogLoad) { await this.modelCatalogLoad; }
		await this.refreshModels();
	}

	public testProviderConnection(target: ModelProviderConnectionTest): Promise<ModelProviderConnectionTestResult> {
		return this.modelApi.testProviderConnection(target);
	}

	public async testProviderModel(provider: CustomModelProvider, model: string): Promise<ModelProviderTestResult> {
		return this.modelApi.testProviderModel(provider, model);
	}

	public async runModelDiagnostics(confirm: (count: number) => Promise<boolean>, signal: AbortSignal): Promise<ModelDiagnosticSummary | undefined> {
		const epoch = this.diagnosticEpoch;
		const generation = this.appServer.connectionGeneration;
		const current = () => !this.isDisposed && !signal.aborted && epoch === this.diagnosticEpoch && generation === this.appServer.connectionGeneration;
		const catalog = await this.listModelCatalog();
		const targets = new Map<string, { connection: string; provider: string; model: string; }>();
		for (const { source, model, retirement } of catalog) {
			if (retirement || !source) continue;
			const target = { connection: source.connectionId, provider: source.providerId, model: model.model };
			targets.set(JSON.stringify([target.connection, target.model]), target);
		}
		if (!current() || (targets.size && !await confirm(targets.size))) return;
		const failed: ModelRef[] = [];
		for (const { model, ...provider } of targets.values()) {
			if (!current()) return;
			try {
				const result = await this.modelApi.testProviderModel(provider, model);
				if (result.type === 'passed') continue;
			} catch (error) {
				if (isCancellationError(error)) return;
				// A transport failure counts against this target only.
			}
			failed.push({ provider: provider.provider, model });
		}
		return current() ? { failed, total: targets.size } : undefined;
	}

	public async listModelProviders(): Promise<readonly ModelProviderCredentialStatus[]> {
		const result = await this.modelApi.listProviders();
		return modelProviderStatuses(result, this.catalogStatuses);
	}
	public readProviderSubscriptionQuota(connection: string, signal?: AbortSignal): Promise<ProviderSubscriptionQuota> {
		return this.modelApi.readProviderSubscriptionQuota(connection, signal);
	}
	public setProviderSubscriptionReuse(connection: string, enabled: boolean, renewal?: ProviderSubscriptionRenewal): Promise<void> {
		return this.modelApi.setProviderSubscriptionReuse(connection, enabled, renewal);
	}

	public async setModelProviderApiKey(connection: string, apiKey: string): Promise<void> {
		await this.modelApi.setProviderApiKey({ connection, apiKey });
	}
	public async removeModelProviderApiKey(connection: string): Promise<void> {
		await this.modelApi.removeProviderApiKey(connection);
	}

	public async listAdvisorModels(): Promise<readonly ModelCatalogEntry[]> {
		return (await this.listModels()).filter(isTaskModel);
	}

	public async refreshModels(forceDiscovery = false): Promise<readonly ModelCatalogEntry[]> {
		this.assertNotDisposed();
		if (forceDiscovery && this.modelCatalogLoad) { await this.modelCatalogLoad.catch(() => { }); }
		const load = this.modelCatalogLoad ?? this.loadModelCatalog(++this.catalogGeneration, this.appServer.connectionGeneration, forceDiscovery);
		this.modelCatalogLoad = load;
		const generation = this.catalogGeneration;
		const connectionGeneration = this.appServer.connectionGeneration;
		try {
			try { await load; } catch (error) {
				if (this.isDisposed) { throw canceled(error); }
				if (generation === this.catalogGeneration && connectionGeneration === this.appServer.connectionGeneration && this.catalogAttemptRevision === this.catalogRevision) { throw error; }
			}
			if (connectionGeneration !== this.appServer.connectionGeneration && this.modelCatalogLoad === load) { this.retireModelCatalog(); }
			// Retired callers must not publish an empty view after a pending successor publishes its rows.
			while (generation !== this.catalogGeneration && this.modelCatalogLoad && this.modelCatalogLoad !== load) {
				const successor: Promise<void> = this.modelCatalogLoad;
				try { await successor; } catch { /* The retired caller returns the current scope, including a failed empty scope. */ }
				if (successor === this.modelCatalogLoad) { break; }
			}
			if (this.isDisposed) { throw canceled(); }
			return this.modelCatalog;
		} finally {
			if (this.modelCatalogLoad === load) {
				this.modelCatalogLoad = undefined;
				// A notification can arrive after success or failure settles but before this cleanup.
				if (this.catalogAttemptRevision !== this.catalogRevision) { void this.refreshModels().catch(() => { }); }
			}
		}
	}

	private invalidateModelCatalog(): void {
		this.catalogRevision++;
		void this.refreshModels().catch(() => { });
	}

	private retireModelCatalog(forceNotification = false): void {
		this.diagnosticEpoch++;
		this.catalogGeneration++;
		this.modelCatalogLoad = undefined;
		const hadModels = this.modelCatalog.length > 0 || this.providerState !== '[]';
		this.modelCatalog = Object.freeze([]);
		this.catalogStatuses = Object.freeze([]);
		this.providerState = '[]';
		// Consumers retain their old array on read failure, so publish an empty current view now.
		this.hasLoadedModelCatalog = true;
		if ((hadModels || forceNotification) && !this.isDisposed) { this.changed.fire(); }
	}

	private isCurrentCatalogLoad(generation: number, connectionGeneration: number): boolean {
		if (this.isDisposed) { throw canceled(); }
		return generation === this.catalogGeneration && connectionGeneration === this.appServer.connectionGeneration;
	}

	private async loadModelCatalog(generation: number, connectionGeneration: number, forceDiscovery: boolean): Promise<void> {
		while (this.isCurrentCatalogLoad(generation, connectionGeneration)) {
			const revision = this.catalogRevision;
			this.catalogAttemptRevision = revision;
			try {
				const [catalog, providers, account] = await Promise.all([this.modelApi.listModels(forceDiscovery), this.modelApi.listProviders(), this.accountState ?? this.accounts.read()]);
				if (!this.isCurrentCatalogLoad(generation, connectionGeneration)) { break; }
				if (revision !== this.catalogRevision) { continue; }
				// A hot daemon may have published its account event before this window subscribed.
				// Accept the snapshot only for the catalog attempt that requested it.
				this.accountState = account;
				this.acceptModelCatalog(catalog, providers);
				return;
			} catch (error) {
				if (!this.isCurrentCatalogLoad(generation, connectionGeneration)) { break; }
				if (revision !== this.catalogRevision) { continue; }
				throw error;
			}
		}
	}

	private acceptModelCatalog(snapshot: AgentModelCatalog, providers: AgentModelProviders): void {
		const identities = new Set<string>();
		const catalog = snapshot.models.map(entry => {
			const identity = modelRefIdentity(entry.model);
			if (identities.has(identity)) { throw new Error(`Model catalog contains duplicate entry '${entry.model.provider}/${entry.model.model}'`); }
			identities.add(identity);
			return entry;
		});
		const scopes = snapshot.scopes ?? [];
		const scopeChanged = scopes.some(scope => this.externalScopes.get(scope.connection) !== scope.identity);
		this.externalScopes.clear();
		for (const scope of scopes) { this.externalScopes.set(scope.connection, scope.identity); }
		const providerState = JSON.stringify(modelProviderStatuses(providers));
		const changed = scopeChanged || !sameModelCatalog(this.modelCatalog, catalog) || this.providerState !== providerState || JSON.stringify(this.catalogStatuses) !== JSON.stringify(snapshot.statuses ?? []);
		this.modelCatalog = Object.freeze(catalog);
		this.catalogStatuses = snapshot.statuses ?? [];
		this.providerState = providerState;
		this.modelAccountConnections = new Set(providers.providers.map(provider => provider.connection));
		if (this.accountState) { this.accountScope = accountCatalogScope(this.accountState, this.modelAccountConnections); }
		this.hasLoadedModelCatalog = true;
		if (changed) { this.changed.fire(); }
	}
}

function accountCatalogScope(account: AccountState, modelConnections: ReadonlySet<string> | undefined): string {
	// Internal token rotation and unrelated login integrations do not change model membership.
	return JSON.stringify(account.accounts.filter(entry => !modelConnections || modelConnections.has(entry.provider)).map(entry => JSON.stringify([entry.provider, entry.accountId, entry.organization, entry.plan, entry.status])).sort());
}

function modelProviderStatuses(result: AgentModelProviders, statuses: readonly ModelCatalogStatus[] = []): ModelProviderCredentialStatus[] {
	return result.providers.map(provider => ({
		provider: provider.provider,
		connection: provider.connection,
		access: provider.access,
		active: provider.active,
		configured: provider.configured,
		ready: provider.ready,
		displayName: provider.displayName,
		apiKeyPolicy: provider.apiKeyPolicy,
		apiKeyConfigured: provider.apiKeyConfigured,
		...(provider.selection ? { selection: provider.selection } : {}),
		catalog: statuses.find(status => status.connection === provider.connection),
	}));
}

function sameModelCatalog(left: readonly ModelCatalogEntry[], right: readonly ModelCatalogEntry[]): boolean {
	return left.length === right.length && left.every((entry, index) => {
		const candidate = right[index];
		return candidate !== undefined
			&& entry.displayName === candidate.displayName
			&& entry.description === candidate.description
			&& entry.ultraDescription === candidate.ultraDescription
			&& entry.capabilities?.toolCalling === candidate.capabilities?.toolCalling
			&& entry.capabilities?.agentMode === candidate.capabilities?.agentMode
			&& entry.source?.providerId === candidate.source?.providerId
			&& entry.source?.connectionId === candidate.source?.connectionId
			&& entry.source?.metadata === candidate.source?.metadata
			&& JSON.stringify(entry.pricing ?? []) === JSON.stringify(candidate.pricing ?? [])
			&& entry.inputModalities?.join(',') === candidate.inputModalities?.join(',')
			&& entry.discovered === candidate.discovered
			// Announcement withdrawal and date changes must notify open pickers, even with identical models.
			&& (entry.retirement !== undefined) === (candidate.retirement !== undefined)
			&& entry.retirement?.shutdownDate === candidate.retirement?.shutdownDate
			&& modelRefIdentity(entry.model) === modelRefIdentity(candidate.model)
			&& entry.contextWindow === candidate.contextWindow
			&& entry.usableContextWindow === candidate.usableContextWindow
			&& entry.defaultContextWindow === candidate.defaultContextWindow
			&& entry.maximumContextWindow === candidate.maximumContextWindow
			&& entry.selectedAcceleration === candidate.selectedAcceleration
			&& entry.ultra === candidate.ultra
			&& entry.accelerationOptions?.length === candidate.accelerationOptions?.length
			&& (entry.accelerationOptions?.every((option, index) => option.id === candidate.accelerationOptions?.[index]?.id && option.name === candidate.accelerationOptions?.[index]?.name && option.description === candidate.accelerationOptions?.[index]?.description) ?? true)
			&& entry.longContext === candidate.longContext
			&& entry.defaultReasoningEffort === candidate.defaultReasoningEffort
			&& entry.effectiveReasoningEffort === candidate.effectiveReasoningEffort
			&& entry.reasoningEffortOverride === candidate.reasoningEffortOverride
			&& entry.supportedReasoningEfforts?.length === candidate.supportedReasoningEfforts?.length
			&& (entry.supportedReasoningEfforts?.every((option, index) => option.effort === candidate.supportedReasoningEfforts?.[index]?.effort && option.description === candidate.supportedReasoningEfforts?.[index]?.description) ?? true);
	});
}
