import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { Event } from '../../../base/common/event.js';
import type { ProviderSubscriptionQuota, ProviderSubscriptionRenewal } from '../../accounts/common/accountService.js';

export interface ModelRef {
	readonly provider: string;
	readonly model: string;
}

/** A model override for a task, with an optional explicit reasoning effort. */
export interface TaskModelSelection extends ModelRef {
	readonly reasoningEffort?: ModelReasoningEffort | null;
}

/** Backend admission evidence for the next request on this host. */
export type ModelExecutionAvailability = 'ready' | 'unknown' | 'retired' | 'modelUnavailable' | 'connectionUnavailable' | 'contextUnavailable';

export interface ModelSelectionAvailability {
	readonly selected: ModelExecutionAvailability;
	readonly configuredDefault: ModelRef | null;
	readonly defaultAvailability: ModelExecutionAvailability;
}

export const modelReasoningEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'extraHigh', 'max', 'persistent'] as const;

// Ultra is controlled by a separate connection preference.
export type ModelReasoningEffort = typeof modelReasoningEfforts[number] | 'ultra';

export function isModelReasoningEffort(value: unknown): value is ModelReasoningEffort {
	return modelReasoningEfforts.some(effort => effort === value);
}

export interface ModelReasoningEffortOption {
	readonly effort: ModelReasoningEffort;
	readonly description?: string | null;
}

export interface ModelAccelerationOption {
	readonly id: string;
	readonly name: string;
	readonly description: string;
}

/** Confirmed announcement for the selected connection; an absent date still means retiring. */
export interface ModelRetirement {
	/** Exact date-only YYYY-MM-DD value, displayed without time-zone conversion. */
	readonly shutdownDate?: string | null;
}

/** Unknown evidence is preserved across adapters and is never treated as a negative declaration. */
export type ModelCapabilitySupport = 'supported' | 'unsupported' | 'unknown';

export interface ModelCatalogSource {
	readonly providerId: string;
	readonly connectionId: string;
	readonly metadata: 'providerLive' | 'userConfigured' | 'builtinCurated' | 'providerSeed' | 'persistedObservation' | 'unknown';
}

/** Exact decimal currency amounts per million tokens for one published API rate rule. */
export interface ModelTokenPricing {
	readonly currency: string;
	readonly serviceTier: string;
	readonly region: string;
	readonly minInputTokens: number;
	readonly maxInputTokens: number | null;
	readonly input: string | null;
	readonly output: string | null;
	readonly cacheRead: string | null;
	readonly cacheWrite: string | null;
	readonly revision: string;
	readonly reviewedAt: string;
	readonly sourceUrls: readonly string[];
}

export interface ModelCatalogEntry {
	readonly capabilities?: { readonly toolCalling: ModelCapabilitySupport; readonly agentMode: ModelCapabilitySupport; };
	readonly source?: ModelCatalogSource;
	readonly pricing?: readonly ModelTokenPricing[];
	/** Unknown modalities preserve existing attachment behavior. */
	readonly inputModalities?: readonly ('text' | 'image' | 'audio')[] | null;
	readonly longContext: boolean | null;
	readonly model: ModelRef;
	readonly displayName: string;
	readonly description?: string | null;
	readonly discovered?: boolean;
	readonly retirement?: ModelRetirement;
	readonly contextWindow?: number | null;
	/** Usable input capacity after output and safety reservations, independent of compaction. */
	readonly usableContextWindow?: number | null;
	readonly defaultContextWindow?: number | null;
	readonly maximumContextWindow?: number | null;
	readonly accelerationOptions?: readonly ModelAccelerationOption[];
	readonly selectedAcceleration?: string | null;
	/** Undefined when Ultra is unavailable for the model connection. */
	readonly ultra?: boolean;
	readonly ultraDescription?: string;
	readonly supportedReasoningEfforts?: readonly ModelReasoningEffortOption[];
	readonly defaultReasoningEffort?: ModelReasoningEffort;
	readonly effectiveReasoningEffort?: ModelReasoningEffort;
	/** Effective even when the conversation supplies an explicit effort. */
	readonly reasoningEffortOverride?: ModelReasoningEffort;
	readonly presets?: readonly { readonly id: string; readonly label: string; readonly isPro?: boolean; readonly thinkingEffort?: string; }[];
}

export interface AdvisorConfig {
	/** An absent model inherits the initiating chat's model and reasoning effort. */
	readonly model?: ModelRef | null;
	readonly enabled: boolean;
	readonly reasoningEffort?: ModelReasoningEffort | null;
	readonly maxCalls: number;
	readonly maxOutputTokens: number;
}

export type AdvisorSelection =
	| { readonly type: 'default'; }
	| { readonly type: 'off'; }
	| { readonly type: 'model'; readonly config: AdvisorConfig; };

export interface ModelProviderCredentialStatus {
	readonly catalog?: ModelCatalogStatus;
	readonly selection?: ModelProviderConnectionSelection;
	readonly connection: string;
	readonly access: 'apiKey' | 'subscription' | 'local' | 'enterprise' | 'unknown';
	readonly active: boolean;
	readonly configured: boolean;
	readonly ready: boolean;
	readonly provider: string;
	readonly displayName: string;
	readonly apiKeyPolicy: 'unsupported' | 'optional' | 'required';
	readonly apiKeyConfigured: boolean;
}

/** Explains this profile's automatic connection selection for one model vendor. */
export type ModelProviderConnectionSelection =
	| { readonly type: 'selected'; }
	| { readonly type: 'lowerPriority'; readonly selectedConnection: string; }
	| { readonly type: 'credentialsNotReady'; }
	| { readonly type: 'disconnected'; }
	| { readonly type: 'configurationRequired'; };

/** Discovery evidence for one connection; it does not certify model invocation readiness. */
export interface ModelCatalogStatus {
	readonly provider: string;
	readonly connection: string;
	readonly freshness: 'fresh' | 'staleUsable' | 'expired' | 'staticOnly';
	readonly issues: readonly ('refreshFailed' | 'discoveryUnsupported' | 'authenticationRequired' | 'staleCatalog' | 'unknownCapability' | 'unlistedModel')[];
}

export interface AgentModelCatalog {
	readonly models: readonly ModelCatalogEntry[];
	readonly statuses?: readonly ModelCatalogStatus[];
	readonly scopes?: readonly { readonly connection: string; readonly identity: string | null; }[];
}

export interface AgentModelProviders { readonly providers: readonly ModelProviderCredentialStatus[]; }

export type ModelProviderApiFormat = 'responses' | 'chatCompletions' | 'anthropicMessages';

export const DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW = 272_000;

/** User-owned connection declarations; credentials remain in the secret store. */
export interface CustomModelProvider {
	readonly id: string;
	readonly name: string;
	readonly baseUrl: string;
	readonly apiFormat: ModelProviderApiFormat;
	readonly order: number;
	readonly models: readonly {
		readonly id: string;
		readonly contextWindow: number;
		readonly upstreamModel?: string;
	}[];
}

export type ModelProviderTestResult =
	{ readonly type: 'passed'; } | { readonly type: 'failed'; readonly message: string; };

export type ModelProviderConnectionTestResult =
	{ readonly type: 'passed'; readonly modelIds: readonly string[]; } | Extract<ModelProviderTestResult, { type: 'failed'; }>;

export interface ModelProviderConnectionDraft {
	readonly baseUrl: string;
	readonly apiFormat: ModelProviderApiFormat;
	readonly apiKey: string;
}

export type ModelProviderConnectionTest = ModelProviderConnectionDraft | Pick<ModelProviderCredentialStatus, 'connection' | 'provider'>;

export interface ModelPreferencesUpdate {
	readonly acceleration?: string | null;
	readonly ultra?: boolean;
	readonly longContext?: boolean;
}

/** Review selection does not change the model or effort used by the Agent. */
export type ApprovalReviewModelSelection =
	| { readonly type: 'automatic'; }
	| {
		readonly type: 'explicit';
		readonly model: { readonly provider: string; readonly model: string; };
		readonly connection?: string;
		readonly reasoningEffort?: ModelReasoningEffort;
	};

/** Backend execution defaults. Null means no configured model, not an executable automatic selection. */
export interface AgentModelDefaults {
	/** Null inherits the model of the Turn that produced the changes. */
	readonly commitMessageModel: ModelRef | null;
	readonly commitMessageEnabled: boolean;
	readonly commitMessageInstructions?: string;
	/** Null follows the reviewing Thread's current model. */
	readonly codeReviewModel: TaskModelSelection | null;
	/** Null uses the active provider’s recommended lightweight models. */
	readonly lightweightModel?: TaskModelSelection | null;
	/** Session and activity titles share an override. Unset tasks inherit lightweightModel. */
	readonly threadTitleModel?: TaskModelSelection | null;
	readonly threadRecapModel?: TaskModelSelection | null;
	readonly threadRecapEnabled?: boolean;
	readonly revision: number;
	readonly model: ModelRef | null;
	readonly reasoningEffort: ModelReasoningEffort | null;
}

export interface AgentModelDefaultsUpdate {
	readonly commitMessageModel?: ModelRef | null;
	readonly commitMessageEnabled?: boolean;
	readonly commitMessageInstructions?: string;
	readonly codeReviewModel?: TaskModelSelection | null;
	readonly lightweightModel?: TaskModelSelection | null;
	/** Session and activity titles share an override. Unset tasks inherit lightweightModel. */
	readonly threadTitleModel?: TaskModelSelection | null;
	readonly threadRecapModel?: TaskModelSelection | null;
	readonly threadRecapEnabled?: boolean;
	readonly model?: ModelRef | null;
	readonly reasoningEffort?: ModelReasoningEffort | null;
}

/** Invalidates a connection's model view; consumers reread the authoritative catalog. */
export type ModelInvalidation =
	| { readonly reason: 'configuration'; }
	| { readonly reason: 'credentials'; }
	| { readonly reason: 'catalog'; readonly scope?: { readonly connection: string; readonly identity: string | null; }; };

export interface IAgentModelsService {
	readonly onDidChangeModels: Event<ModelInvalidation>;
	readModelAvailability(model: ModelRef | undefined): Promise<ModelSelectionAvailability>;
	readDefaults(): Promise<AgentModelDefaults>;
	configureDefaults(update: AgentModelDefaultsUpdate, expectedRevision: number): Promise<void>;
	readApprovalReviewModel(): Promise<ApprovalReviewModelSelection>;
	setApprovalReviewModel(selection: ApprovalReviewModelSelection): Promise<void>;
	setModelPreferences(model: ModelRef, update: ModelPreferencesUpdate): Promise<void>;
	readAdvisorDefault(): Promise<AdvisorConfig | null>;
	setAdvisorDefault(params: { readonly commandId: string; readonly advisor: AdvisorConfig | null; }): Promise<void>;
	listCustomProviders(): Promise<readonly CustomModelProvider[]>;
	saveCustomProvider(provider: CustomModelProvider): Promise<void>;
	removeCustomProvider(connection: string): Promise<void>;
	testProviderConnection(target: ModelProviderConnectionTest): Promise<ModelProviderConnectionTestResult>;
	testProviderModel(provider: CustomModelProvider | Pick<ModelProviderCredentialStatus, 'connection' | 'provider'>, model: string): Promise<ModelProviderTestResult>;
	listModels(refresh?: boolean): Promise<AgentModelCatalog>;
	listProviders(): Promise<AgentModelProviders>;
	readProviderSubscriptionQuota(connection: string, signal?: AbortSignal): Promise<ProviderSubscriptionQuota>;
	setProviderSubscriptionReuse(connection: string, enabled: boolean, renewal?: ProviderSubscriptionRenewal): Promise<void>;
	listProviderModels(connection: string): Promise<readonly ModelCatalogEntry[]>;
	setProviderApiKey(params: {
		readonly connection: string;
		readonly apiKey: string;
	}): Promise<{ readonly connection: string; readonly apiKeyConfigured: boolean; }>;
	removeProviderApiKey(connection: string): Promise<void>;
	readModel(): Promise<ModelRef | null>;
	setModel(params: { readonly commandId: string; readonly model: ModelRef; }): Promise<void>;
}

export const IAgentModelsService = createServiceIdentifier<IAgentModelsService>('agentModelsService');
