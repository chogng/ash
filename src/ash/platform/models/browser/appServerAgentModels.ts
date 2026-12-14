import type { ModelListResult } from '../../../../../.build/protocol/typescript/index.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import type { ModelCatalogEntry } from '../common/agentModels.js';
import { DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW, ModelPurpose } from '../common/agentModels.js';
import type { ModelInvalidation } from '../common/agentModels.js';
import { Event } from '../../../base/common/event.js';
import { localize } from '../../../nls.js';
import { createUuid } from '../../../base/common/uuid.js';
import type {
	ProviderConfigDto,
	ProviderModelsListFailureCodeDto
} from '../../../../../.build/protocol/typescript/index.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import type { AgentModelProviders, CustomModelProvider, IAgentModelsService } from '../common/agentModels.js';
import { withSecretStorageErrors } from '../../secrets/browser/appServerSecretStorageStatusService.js';

export function createDisconnectedAgentModelsService(unavailable: UnavailableOperation): IAgentModelsService {
	return {
		onDidChangeModels: Event.None,
		readModelAvailability: () => unavailable('model.readModelAvailability'),
		readDefaults: () => unavailable('model.readDefaults'),
		configureDefaults: () => unavailable('model.configureDefaults'),
		readApprovalReviewModel: () => unavailable('model.readApprovalReviewModel'),
		setApprovalReviewModel: () => unavailable('model.setApprovalReviewModel'),
		setModelPreferences: () => unavailable('model.setModelPreferences'),
		listCustomProviders: () => unavailable('model.listCustomProviders'),
		saveCustomProvider: () => unavailable('model.saveCustomProvider'),
		removeCustomProvider: () => unavailable('model.removeCustomProvider'),
		testProviderConnection: () => unavailable('model.testProviderConnection'),
		testProviderModel: () => unavailable('model.testProviderModel'),
		listModels: () => unavailable('model.listModels'),
		listProviders: () => unavailable('model.listProviders'),
		readProviderSubscriptionQuota: () => unavailable('model.readProviderSubscriptionQuota'),
		setProviderSubscriptionReuse: () => unavailable('model.setProviderSubscriptionReuse'),
		listProviderModels: () => unavailable('model.listProviderModels'),
		setProviderApiKey: () => unavailable('model.setProviderApiKey'),
		removeProviderApiKey: () => unavailable('model.removeProviderApiKey'),
		readModel: () => unavailable('model.readModel'),
		readAdvisorDefault: () => unavailable('model.readAdvisorDefault'),
		setAdvisorDefault: () => unavailable('model.setAdvisorDefault'),
		setModel: () => unavailable('model.setModel')
	};
}

export function createAppServerAgentModelsService(connection: AppServerProtocolClient): IAgentModelsService {
	let deferredProviders: Promise<AgentModelProviders> | undefined;
	async function readProviders(): Promise<AgentModelProviders> {
		const result = await withSecretStorageErrors(appServerRequest(connection, 'provider/list', {}));
		return {
			providers: result.providers.map(provider => {
				const selection = result.connectionSelection?.[provider.connection];
				return selection ? { ...provider, selection: { ...selection } } : { ...provider };
			})
		};
	}

	return {
		onDidChangeModels: Event.any<ModelInvalidation>((listener, thisArgs) => connection.onNotification(notification => {
			switch (notification.method) {
				case 'config/changed': listener.call(thisArgs, { reason: 'configuration' }); break;
				case 'provider/apiKey/changed': listener.call(thisArgs, { reason: 'credentials' }); break;
				case 'provider/subscriptionReuse/changed': listener.call(thisArgs, { reason: 'credentials' }); break;
				case 'provider/models/updated': {
					const scope = 'catalogScope' in notification.params ? notification.params.catalogScope : undefined;
					// The provider outcome is not a replacement for the complete model catalog.
					listener.call(thisArgs, { reason: 'catalog', ...(scope ? { scope: { connection: scope.connection, identity: scope.identity } } : {}) });
					break;
				}
			}
		})),
		readModelAvailability: async model => {
			const result = await withSecretStorageErrors(appServerRequest(connection, 'model/availability', { model }));
			return {
				selected: result.selected,
				configuredDefault: result.configured_default,
				defaultAvailability: result.default_availability,
			};
		},
		readDefaults: async () => {
			const config = await appServerRequest(connection, 'config/read', {});
			return {
				commitMessageModel: config.commitMessageModel ? { ...config.commitMessageModel } : null,
				commitMessageEnabled: config.commitMessageEnabled,
				...(config.commitMessageInstructions !== undefined && config.commitMessageInstructions !== null ? { commitMessageInstructions: config.commitMessageInstructions } : {}),
				codeReviewModel: config.codeReviewModel ? { ...config.codeReviewModel } : null,
				...(config.threadTitleModel ? { threadTitleModel: { ...config.threadTitleModel } } : {}),
				...(config.threadRecapEnabled !== undefined ? { threadRecapEnabled: config.threadRecapEnabled } : {}),
				...(config.threadRecapModel ? { threadRecapModel: { ...config.threadRecapModel } } : {}),
				revision: config.revision,
				model: config.model ? { ...config.model } : null,
				reasoningEffort: config.modelReasoningEffort ?? null,
			};
		},
		configureDefaults: async (update, expectedRevision) => {
			await appServerRequest(connection, 'config/update', {
				commandId: createUuid(), expectedRevision,
				...(update.commitMessageEnabled !== undefined ? { commitMessageEnabled: update.commitMessageEnabled } : {}),
				...(update.commitMessageInstructions !== undefined ? { commitMessageInstructions: update.commitMessageInstructions } : {}),
				...(update.commitMessageModel !== undefined ? { commitMessageModel: update.commitMessageModel } : {}),
				...(update.codeReviewModel !== undefined ? { codeReviewModel: update.codeReviewModel } : {}),
				...(update.threadTitleModel !== undefined ? { threadTitleModel: update.threadTitleModel } : {}),
				...(update.threadRecapEnabled !== undefined ? { threadRecapEnabled: update.threadRecapEnabled } : {}),
				...(update.threadRecapModel !== undefined ? { threadRecapModel: update.threadRecapModel } : {}),
				...(update.model !== undefined ? { model: update.model } : {}),
				...(update.reasoningEffort !== undefined ? { modelReasoningEffort: update.reasoningEffort } : {}),
			});
		},
		readApprovalReviewModel: async () => {
			const selection = (await appServerRequest(connection, 'config/read', {})).approvalReviewModel;
			return selection.type === 'automatic'
				? { type: 'automatic' }
				: {
					type: 'explicit',
					model: { ...selection.model },
					...(selection.connection != null ? { connection: selection.connection } : {}),
					...(selection.reasoningEffort != null ? { reasoningEffort: selection.reasoningEffort } : {})
				};
		},
		setApprovalReviewModel: async (selection) => {
			const config = await appServerRequest(connection, 'config/read', {});
			await appServerRequest(connection, 'config/update', {
				commandId: createUuid(),
				expectedRevision: config.revision,
				approvalReviewModel: selection
			});
		},
		setModelPreferences: async (model, update) => {
			const snapshot = await appServerRequest(connection, 'config/read', {});
			await appServerRequest(connection, 'model/preferences/update', {
				command_id: createUuid(),
				expected_revision: snapshot.revision,
				model,
				...(update.acceleration !== undefined ? { acceleration: update.acceleration } : {}),
				...(update.ultra !== undefined ? { ultra: update.ultra } : {}),
				...(update.longContext !== undefined ? { long_context: update.longContext } : {})
			});
		},
		listCustomProviders: async () => {
			const snapshot = await appServerRequest(connection, 'config/read', {});
			return Object.values(snapshot.connections)
				.filter((config) => config.custom && config.connection.startsWith('custom-'))
				.map((config) => ({
					id: config.connection,
					name: config.custom!.name,
					baseUrl: config.baseUrl ?? '',
					apiFormat: config.custom!.protocol,
					order: config.custom!.order,
					models: Object.entries(config.modelContext ?? {})
						.filter(
							(entry): entry is [string, (typeof entry)[1] & { contextWindow: number; }] =>
								entry[1].contextWindow != null
						)
						.map(([id, context]) => ({
							id,
							contextWindow: context.contextWindow,
							...(config.custom?.modelAliases?.[id]
								? { upstreamModel: config.custom.modelAliases[id] }
								: {})
						}))
				}));
		},
		saveCustomProvider: async (provider) => {
			const snapshot = await appServerRequest(connection, 'config/read', {});
			const config = customProviderConfig(provider);
			await appServerRequest(connection, 'provider/configure', {
				commandId: createUuid(),
				expectedRevision: snapshot.revision,
				config: {
					...snapshot.connections[provider.id],
					...config,
					modelContext: Object.fromEntries(
						Object.entries(config.modelContext ?? {})
							.filter(
								(entry): entry is [string, (typeof entry)[1] & { contextWindow: number; }] =>
									entry[1].contextWindow != null
							)
							.map(([id, context]) => [
								id,
								{
									...snapshot.connections[provider.id]?.modelContext?.[id],
									...context
								}
							])
					),
					custom: {
						...config.custom!,
						...snapshot.connections[provider.id]?.custom,
						name: provider.name,
						protocol: provider.apiFormat,
						order: provider.order,
						modelAliases: config.custom!.modelAliases
					}
				}
			});
		},
		removeCustomProvider: async (provider) => {
			const snapshot = await appServerRequest(connection, 'config/read', {});
			if (!provider.startsWith('custom-') || !snapshot.connections[provider]?.custom) { throw new TypeError(localize('models.provider.removeCustomOnly', 'Only a configured custom provider can be removed.')); }
			await withSecretStorageErrors(appServerRequest(connection, 'provider/remove', { commandId: createUuid(), expectedRevision: snapshot.revision, connection: provider }));
		},
		testProviderConnection: async target => {
			let config: ProviderConfigDto;
			let apiKey: string | null = null;
			if ('connection' in target) {
				// Only the server resolves stored keys. Use the configured endpoint or the built-in default.
				const snapshot = await appServerRequest(connection, 'config/read', {});
				config = snapshot.connections[target.connection] ?? { connection: target.connection, provider: target.provider };
			} else {
				// A fresh connection ID keeps a blank draft key independent of saved credentials.
				const id = `custom-${createUuid()}`;
				config = customProviderConfig({ id, name: id, baseUrl: target.baseUrl, apiFormat: target.apiFormat, order: 0, models: [] });
				apiKey = target.apiKey || null;
			}
			const result = await connection.request(APP_SERVER_METHODS['provider/probe'], {
				config, apiKey,
				model: null
			}, { timeoutBehavior: 'rejectRequest' });
			return result.type === 'failed' ? result : { type: 'passed', modelIds: result.type === 'models' ? result.models : [] };
		},
		testProviderModel: async (provider, model) => {
			const config = 'connection' in provider
				? (await appServerRequest(connection, 'config/read', {})).connections[provider.connection] ?? provider
				: customProviderConfig(provider);
			const result = await appServerRequest(connection, 'provider/probe', {
				config,
				apiKey: null,
				model
			});
			if (result.type === 'models') throw new Error('Expected an inference result');
			return result;
		},
		listModels: async (refresh = false) => {
			const result = await withSecretStorageErrors(appServerRequest(connection, 'model/list', { picker: refresh ? 'refresh' : 'auto' }));
			return {
				models: result.models.map(modelCatalogEntry),
				statuses: Object.freeze((result.catalog_statuses ?? []).map(status => Object.freeze({
					...status, issues: Object.freeze([...status.issues]),
				}))),
				scopes: result.catalog_scopes?.map((scope) => ({ ...scope }))
			};
		},
		listProviders: () => {
			if (connection.isReady) { return readProviders(); }
			// Retiring the catalog wakes several observers before the replacement is ready.
			// Share only the deferred read, never a snapshot from before a credential edit.
			return deferredProviders ??= connection.whenReady().finally(() => { deferredProviders = undefined; }).then(readProviders);
		},
		listProviderModels: async (provider) => {
			const result = await appServerRequest(connection, 'provider/models/list', { connection: provider });
			if (result.type === 'failed') {
				throw new Error(modelDiscoveryMessage(result.failure.code));
			}
			return result.type === 'models' ? result.models.map(modelCatalogEntry) : [];
		},
		readProviderSubscriptionQuota: async (provider, signal) => {
			const result = await connection.request(APP_SERVER_METHODS['provider/subscriptionQuota/read'], { connection: provider }, { signal });
			return result.limits;
		},
		setProviderSubscriptionReuse: async (provider, enabled) => {
			await withSecretStorageErrors(appServerRequest(connection, 'provider/subscriptionReuse/set', { connection: provider, enabled }));
		},
		setProviderApiKey: (params) => withSecretStorageErrors(appServerRequest(connection, 'provider/apiKey/set', params)),
		removeProviderApiKey: async (provider) => {
			await withSecretStorageErrors(appServerRequest(connection, 'provider/apiKey/remove', { connection: provider }));
		},
		readModel: async () => (await appServerRequest(connection, 'config/read', {})).model,
		readAdvisorDefault: async () => (await appServerRequest(connection, 'config/read', {})).advisor ?? null,
		setAdvisorDefault: async ({ commandId, advisor }) => {
			const config = await appServerRequest(connection, 'config/read', {});
			await appServerRequest(connection, 'config/update', {
				commandId,
				expectedRevision: config.revision,
				advisor
			});
		},
		setModel: async ({ commandId, model }) => {
			const config = await appServerRequest(connection, 'config/read', {});
			await appServerRequest(connection, 'config/update', {
				commandId,
				expectedRevision: config.revision,
				model
			});
		}
	};
}

function customProviderConfig(provider: CustomModelProvider): ProviderConfigDto {
	return {
		connection: provider.id,
		provider: provider.id,
		baseUrl: provider.baseUrl,
		custom: {
			name: provider.name,
			protocol: provider.apiFormat,
			order: provider.order,
			contextWindow: DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW,
			model: null,
			modelAliases: Object.fromEntries(
				provider.models.filter((model) => model.upstreamModel).map((model) => [model.id, model.upstreamModel!])
			)
		},
		modelContext: Object.fromEntries(
			provider.models.map((model) => [model.id, { contextWindow: model.contextWindow }])
		)
	};
}

function modelDiscoveryMessage(code: ProviderModelsListFailureCodeDto): string {
	switch (code) {
		case 'authentication':
			return localize('models.discovery.authentication', 'The endpoint rejected the API key.');
		case 'permission':
			return localize('models.discovery.permission', 'The API key does not have permission to list models.');
		case 'unsupported':
			return localize(
				'models.discovery.unsupported',
				'This endpoint does not provide a model list. Add model IDs manually.'
			);
		case 'rateLimited':
			return localize('models.discovery.rateLimited', 'The endpoint rate limit was reached. Try again later.');
		case 'unreachable':
			return localize(
				'models.discovery.unreachable',
				'Could not reach the endpoint. Check the Base URL and connection.'
			);
		case 'providerUnavailable':
			return localize('models.discovery.providerUnavailable', 'The endpoint is temporarily unavailable.');
		case 'invalidRequest':
			return localize(
				'models.discovery.invalidRequest',
				'The endpoint rejected the model list request. Check the API format and Base URL.'
			);
		case 'invalidResponse':
			return localize('models.discovery.invalidResponse', 'The endpoint returned an invalid model list.');
		case 'invalidConfiguration':
			return localize(
				'models.discovery.invalidConfiguration',
				'The provider configuration is invalid. Check its fields.'
			);
		case 'cancelled':
			return localize('models.discovery.cancelled', 'Model discovery was cancelled.');
		case 'unknown':
			return localize('models.discovery.unknown', 'Could not fetch the model list.');
	}
}

function modelCatalogEntry(entry: ModelListResult['models'][number]): ModelCatalogEntry {
	const purposes = { advisor: ModelPurpose.Advisor, review: ModelPurpose.Review, commit: ModelPurpose.Commit, threadTitle: ModelPurpose.ThreadTitle, threadRecap: ModelPurpose.ThreadRecap };
	return Object.freeze({
		model: Object.freeze({ ...entry.model }),
		displayName: entry.display_name,
		recommendedFor: Object.freeze((entry.recommended_for ?? []).map(purpose => purposes[purpose])),
		capabilities: Object.freeze({ toolCalling: entry.capabilities.tools, agentMode: entry.capabilities.agent_mode ?? 'unknown' }),
		source: entry.source ? Object.freeze({ providerId: entry.source.provider_id, connectionId: entry.source.connection_id, metadata: entry.source.metadata }) : undefined,
		pricing: Object.freeze((entry.pricing ?? []).map(price => Object.freeze({
			currency: price.currency, serviceTier: price.service_tier, region: price.region,
			minInputTokens: price.min_input_tokens, maxInputTokens: price.max_input_tokens,
			input: price.input, output: price.output, cacheRead: price.cache_read, cacheWrite: price.cache_write,
			revision: price.revision, reviewedAt: price.reviewed_at, sourceUrls: Object.freeze([...price.source_urls]),
		}))),
		inputModalities: entry.settings.input_modalities ? Object.freeze([...entry.settings.input_modalities]) : null,
		retirement: entry.retirement ? Object.freeze({ shutdownDate: entry.retirement.shutdown_date }) : undefined,
		description: entry.description,
		defaultContextWindow: entry.default_context_window,
		maximumContextWindow: entry.maximum_context_window,
		accelerationOptions: Object.freeze(entry.acceleration_options.map((option) => Object.freeze({ ...option }))),
		selectedAcceleration: entry.selected_acceleration,
		...(entry.ultra != null ? { ultra: entry.ultra } : {}),
		longContext: entry.long_context,
		...(entry.discovered === true ? { discovered: true } : {}),
		contextWindow: entry.context_window,
		usableContextWindow: entry.usable_context_window,
		supportedReasoningEfforts: Object.freeze(
			entry.supported_reasoning_efforts.map(({ effort, description }) => Object.freeze({ effort, description }))
		),
		...(entry.default_reasoning_effort != null ? { defaultReasoningEffort: entry.default_reasoning_effort } : {}),
		...(entry.effective_reasoning_effort != null ? { effectiveReasoningEffort: entry.effective_reasoning_effort } : {}),
		...(entry.reasoning_effort_override != null ? { reasoningEffortOverride: entry.reasoning_effort_override } : {}),
	});
}
