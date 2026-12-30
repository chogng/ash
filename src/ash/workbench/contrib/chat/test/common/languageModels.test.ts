import { createAppServerAgentModelsService } from '../../../../../platform/models/browser/appServerAgentModels.js';
import type { AppServerProtocolClient } from '../../../../../platform/agentHost/browser/appServerProtocolClient.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event, Emitter } from '../../../../../base/common/event.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import type { AccountDto, AccountReadResult, ModelListResult, ProviderListResult, ProviderModelsListResult, ServerNotification } from '../../../../../../../.build/protocol/typescript/index.js';
import { IAppServerApi, type AppServerConnectionState } from '../../../../../platform/agentHost/common/appServerApi.js';
import { IAgentModelsService } from '../../../../../platform/models/common/agentModels.js';
import { isTaskModel } from '../../../../services/chat/common/modelCatalog.js';
import type { IAccountApi } from '../../../../../platform/accounts/common/accountApi.js';
import { IAccountService } from '../../../../../platform/accounts/common/accountService.js';
import { AppServerAccountService } from '../../../../services/accounts/browser/appServerAccountService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { LanguageModelsService } from '../../common/languageModels.js';
import { ILanguageModelsConfigurationService } from '../../common/languageModelsConfiguration.js';

test('retirement-only catalog changes notify consumers and keep date-only evidence intact', async () => {
	const resources = new DisposableStore();
	try {
		const entry = modelEntry();
		const models = resources.add(new LanguageModelsService(
			modelCatalogApi(async () => ({ models: [entry] })),
			{ onConnectionState: () => ({ dispose() { } }) } as unknown as IAppServerApi,
			{ onDidChangeModels: Event.None } as unknown as ILanguageModelsConfigurationService,
			{ onDidChangeAccounts: Event.None, read: async () => ({ revision: 1n, accounts: [] }) } as unknown as IAccountService,
		));
		let changes = 0;
		resources.add(models.onDidChangeModels(() => changes++));
		assert.equal((await models.refreshModels())[0].retirement, undefined);
		for (const [retirement, expected] of [
			[{ shutdown_date: null }, { shutdownDate: null }],
			[{ shutdown_date: '2027-01-31' }, { shutdownDate: '2027-01-31' }],
			[{ shutdown_date: '2027-02-28' }, { shutdownDate: '2027-02-28' }],
			[undefined, undefined],
		] as const) {
			entry.retirement = retirement;
			const previous = changes;
			assert.deepEqual((await models.refreshModels())[0].retirement, expected);
			assert.equal(changes, previous + 1);
			await models.refreshModels();
			assert.equal(changes, previous + 1);
		}
	} finally {
		resources.dispose();
	}
});

function modelEntry(model = 'example', provider = 'openai'): ModelListResult['models'][number] {
	return {
		model: { provider, model },
		source: { provider_id: provider, connection_id: provider, metadata: 'providerLive' },
		display_name: 'Example',
		description: null,
		context_window: null,
		default_context_window: null,
		maximum_context_window: null,
		auto_compact_token_limit: null,
		available_context_window: null,
		long_context: null,
		selected_acceleration: null,
		acceleration_options: [],
		supported_reasoning_efforts: [],
		default_reasoning_effort: null,
		default_personality: null,
		capabilities: {
			tools: 'unknown',
			reasoning: 'unknown',
			parallel_tool_calls: 'unknown',
			personality: 'unknown',
			image_detail_original: 'unknown',
			fast_mode: 'unknown',
		},
		settings: {
			input_modalities: null,
			verbosity: 'unknown',
			default_verbosity: null,
			reasoning_summary: 'unknown',
			default_reasoning_summary: null,
			service_tiers: [],
			default_service_tier: null,
			acceleration: null,
			tool_output_limit: null,
		},
	};
}

test('model listing requests the backend picker view and only forces discovery on refresh', async () => {
	const reads: unknown[] = [];
	const api = modelCatalogApi(async picker => {
		reads.push(picker);
		return { models: [modelEntry('untested')] };
	});
	assert.deepEqual((await api.listModels()).models.map(entry => entry.model.model), ['untested']);
	await api.listModels(true);
	assert.deepEqual(reads, ['auto', 'refresh']);
});

test('model picker and management use the catalog display name after a refresh', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	const gpt = modelEntry('gpt-6.1-sol', 'chatgpt-subscription');
	gpt.display_name = 'Sol 6.1';
	const custom = modelEntry('gpt-6.1-sol', 'custom-gateway');
	custom.display_name = 'Team coding model';
	source.catalog = [gpt, custom];

	const names = (catalog: Awaited<ReturnType<LanguageModelsService['listModels']>>) => catalog.map(entry => entry.displayName);
	const expected = ['Sol 6.1', 'Team coding model'];
	assert.deepEqual(names(await models.listModels()), expected);
	gpt.selected_acceleration = 'priority';
	assert.deepEqual(names(await models.refreshModels()), expected);
	assert.deepEqual(names(await models.listModelCatalog()), expected);
	assert.equal((await models.listModels())[0].selectedAcceleration, 'priority');
});

test('Usable capacity changes reach consumers independently of compaction budgets and old snapshots', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	const entry = modelEntry('gpt-6.1-sol');
	entry.context_window = 500000;
	entry.available_context_window = 425000;
	entry.usable_context_window = 475000;
	source.catalog = [entry];
	const first = await models.refreshModels();
	assert.equal(first[0].usableContextWindow, 475000);
	const before = source.changes;
	entry.usable_context_window = 450000;
	const second = await models.refreshModels();
	assert.equal(second[0].usableContextWindow, 450000);
	assert.equal(second[0].contextWindow, 500000);
	assert.equal(first[0].usableContextWindow, 475000);
	assert.equal(source.changes, before + 1);
	await models.refreshModels();
	assert.equal(source.changes, before + 1);
});

test('task choices include manual models and refresh presentation metadata without changing selections', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	const manual = modelEntry('manual');
	manual.discovered = false;
	manual.ultra = false;
	manual.ultra_description = 'Provider Ultra';
	manual.supported_reasoning_efforts = [{ effort: 'high', description: 'Initial copy' }];
	const retiring = modelEntry('retiring');
	retiring.retirement = { shutdown_date: null };
	source.catalog = [manual, retiring];
	const first = await models.refreshModels();
	assert.deepEqual(first.filter(isTaskModel).map(entry => entry.model.model), ['manual']);
	assert.equal(first[0].ultraDescription, 'Provider Ultra');
	const previousChanges = source.changes;
	manual.display_name = 'New display name';
	manual.supported_reasoning_efforts = [{ effort: 'high', description: 'New copy' }];
	const second = await models.refreshModels();
	assert.equal(source.changes, previousChanges + 1);
	assert.equal(first[0].supportedReasoningEfforts?.[0].description, 'Initial copy');
	assert.equal(second[0].supportedReasoningEfforts?.[0].description, 'New copy');
	assert.equal(second[0].displayName, 'New display name');
	assert.equal(source.selectionWrites, 0);
	assert.equal(source.configWrites, 0);
});

test('model input capabilities notify consumers and do not change previous catalog snapshots', async () => {
	using resources = new DisposableStore();
	const entry = modelEntry();
	const models = resources.add(new LanguageModelsService(
		modelCatalogApi(async () => ({ models: [entry] })),
		{ onConnectionState: () => ({ dispose() { } }) } as unknown as IAppServerApi,
		{ onDidChangeModels: Event.None } as unknown as ILanguageModelsConfigurationService,
		{ onDidChangeAccounts: Event.None, read: async () => ({ revision: 1n, accounts: [] }) } as unknown as IAccountService,
	));
	const snapshots = [];
	let changes = 0;
	resources.add(models.onDidChangeModels(() => changes++));
	for (const modalities of [null, ['text'], ['text', 'image'], null] as const) {
		entry.settings.input_modalities = modalities === null ? null : [...modalities];
		snapshots.push((await models.refreshModels())[0].inputModalities);
		await models.refreshModels();
	}
	assert.deepEqual({ snapshots, changes }, { snapshots: [null, ['text'], ['text', 'image'], null], changes: 4 });
});

function catalogFixture(resources: DisposableStore, omitAccounts = false) {
	const events = resources.add(new Emitter<ServerNotification>());
	const states = resources.add(new Emitter<AppServerConnectionState>());
	const services = resources.add(new InstantiationService());
	const source = {
		generation: 1,
		catalog: [modelEntry('initial')],
		catalogScopes: [] as NonNullable<ModelListResult['catalog_scopes']>,
		providers: [{ provider: 'openai', connection: 'chatgpt-subscription', access: 'subscription', active: true, configured: true, ready: true, displayName: 'ChatGPT', apiKeyPolicy: 'unsupported', apiKeyConfigured: false }] as ProviderListResult['providers'],
		catalogReads: 0,
		providerReads: 0,
		account: accountRead(),
		accountReads: 0,
		readAccount: undefined as (() => Promise<AccountReadResult>) | undefined,
		discoveries: [] as string[],
		probes: [] as string[],
		selectionWrites: 0,
		configWrites: 0,
		changes: 0,
		readCatalog: undefined as (() => Promise<ModelListResult>) | undefined,
		readDiscovery: undefined as ((connection: string) => Promise<ModelListResult['models']>) | undefined,
	};
	services.registerInstance(IAppServerApi, {
		_serviceBrand: undefined,
		isAvailable: true,
		get connectionGeneration() { return source.generation; },
		getConnectionState: async () => 'ready',
		getSlashCommands: async () => [],
		onConnectionState: states.event,
	});
	if (!omitAccounts) {
		services.registerInstance(IAccountService, resources.add(new AppServerAccountService({
			read: async () => { source.accountReads++; return source.readAccount ? source.readAccount() : source.account; },
		} as IAccountApi, { _serviceBrand: undefined, subscribe: events.event })));
	}
	services.registerInstance(IAgentModelsService, {
		...modelCatalogApi(
			async () => { source.catalogReads++; return source.readCatalog ? source.readCatalog() : { models: source.catalog, catalog_scopes: source.catalogScopes }; },
			async () => { source.providerReads++; return { providers: source.providers }; },
			async (connection: string) => { source.discoveries.push(connection); return source.readDiscovery ? source.readDiscovery(connection) : []; },
			events.event,
		),
		testProviderModel: async (provider, model) => {
			assert.ok('connection' in provider);
			source.probes.push(provider.connection + '/' + model);
			if (model === 'denied') return { type: 'failed', message: 'denied' };
			return { type: 'passed' };
		},
		setModel: async () => { source.configWrites++; },
	});
	services.registerInstance(ILanguageModelsConfigurationService, {
		_serviceBrand: undefined,
		onDidChangeModels: Event.None,
		removeProviderPreferences: async () => { },
		isModelVisible: () => true,
		setModelVisible: async () => { source.selectionWrites++; },
		getDefaultNewChatModel: () => undefined,
		rememberSelectedModel: () => { source.selectionWrites++; },
	});
	const models = resources.add(services.createInstance(LanguageModelsService));
	resources.add(models.onDidChangeModels(() => { source.changes++; }));
	return { source, models, events, states };
}

test('connection management and pickers share untested discovery rows', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	const entry = modelEntry('pending', 'custom-gateway');
	entry.discovered = true;
	source.catalog = [entry];
	assert.deepEqual((await models.listModelCatalog()).map(item => item.model), [entry.model]);
	assert.deepEqual((await models.listModels()).map(item => item.model), [entry.model]);
	assert.deepEqual((await models.discoverProviderModels('custom-gateway', 'cached')).map(item => item.model), [entry.model]);
	assert.deepEqual(source.discoveries, []);
});

test('optional diagnostics confirm once and never mutate or reload the catalog', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	const names = ['denied', 'working'];
	source.catalog = names.map(name => {
		const item = modelEntry(name);
		item.source!.connection_id = 'chatgpt-subscription';
		return item;
	});
	assert.deepEqual((await models.listModels()).map(item => item.model.model), names);
	const changes = source.changes;
	const controller = new AbortController();
	assert.equal(await models.runModelDiagnostics(async () => false, controller.signal), undefined);
	assert.deepEqual(source.probes, []);
	assert.deepEqual(await models.runModelDiagnostics(async count => count === 2, controller.signal), { failed: [{ provider: 'openai', model: 'denied' }], total: 2 });
	assert.deepEqual(source.probes, ['chatgpt-subscription/denied', 'chatgpt-subscription/working']);
	assert.deepEqual((await models.listModels()).map(item => item.model.model), names);
	assert.equal(source.catalogReads, 1);
	assert.equal(source.changes, changes);
});

test('changing credentials during confirmation cancels diagnostics for the previous catalog', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	source.catalog = [modelEntry('pending')];
	const result = await models.runModelDiagnostics(async () => {
		events.fire({ method: 'provider/apiKey/changed', params: { connection: 'openai', apiKeyConfigured: false } });
		return true;
	}, new AbortController().signal);
	assert.equal(result, undefined);
	assert.deepEqual(source.probes, []);
	await settleCatalogEvents();
});

function modelsUpdated(result: ProviderModelsListResult = { type: 'empty' }): ServerNotification {
	return {
		method: 'provider/models/updated',
		params: { connection: 'chatgpt-subscription', accountId: 'account-a', organization: null, plan: 'Plus', result },
	};
}

function accountRead(update: Partial<AccountDto> = {}): AccountReadResult {
	return {
		revision: '1',
		accounts: [{ provider: 'chatgpt-subscription', accountId: 'account-a', email: null, displayName: null, organization: null, plan: 'Plus', status: 'ready', credentialRevision: '1', ...update }],
	};
}

function accountUpdate(update: Partial<AccountDto> = {}): ServerNotification {
	return { method: 'account/updated', params: { account: accountRead(update) } };
}

async function settleCatalogEvents(): Promise<void> {
	await new Promise<void>(resolve => setImmediate(resolve));
}

test('provider model notifications reread the authoritative catalog and provider state', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	await models.listModelCatalog();
	source.catalog = [modelEntry('current'), modelEntry('unrelated', 'other')];
	events.fire(modelsUpdated({ type: 'models', models: [modelEntry('payload-only')] }));
	await settleCatalogEvents();
	assert.deepEqual({ models: (await models.listModelCatalog()).map(entry => entry.model), reads: [source.catalogReads, source.providerReads], writes: [source.configWrites, source.selectionWrites] }, {
		models: [{ provider: 'openai', model: 'current' }, { provider: 'other', model: 'unrelated' }], reads: [2, 2], writes: [0, 0],
	});
});

for (const result of [{ type: 'empty' }, { type: 'failed', failure: { code: 'rateLimited' } }] as const) {
	test(`${result.type} model notifications preserve backend catalog meaning instead of replacing the global array`, async () => {
		using resources = new DisposableStore();
		const { source, models, events } = catalogFixture(resources);
		await models.listModelCatalog();
		source.catalog = [modelEntry('bundled')];
		events.fire(modelsUpdated(result));
		await settleCatalogEvents();
		assert.deepEqual({ names: (await models.listModels()).map(entry => entry.model.model), reads: source.catalogReads }, { names: ['bundled'], reads: 2 });
	});
}

test('an authoritative empty catalog removes rows instead of retaining them as a failed refresh', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	await models.listModels();
	const changes = source.changes;
	source.catalog = [];
	events.fire(modelsUpdated());
	await settleCatalogEvents();
	assert.deepEqual(await models.listModels(), []);
	assert.equal(source.changes, changes + 1);
});

test('identical authoritative refreshes stay quiet', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	await models.listModelCatalog();
	const changes = source.changes;
	events.fire(modelsUpdated());
	await settleCatalogEvents();
	assert.deepEqual({ changes: source.changes, reads: source.catalogReads }, { changes, reads: 2 });
});

test('a notification at the load completion boundary schedules a fresh authoritative read', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	let queued = false;
	resources.add(models.onDidChangeModels(() => {
		if (queued) { return; }
		queued = true;
		source.catalog = [modelEntry('latest')];
		queueMicrotask(() => events.fire(modelsUpdated()));
	}));
	await models.refreshModels();
	await settleCatalogEvents();
	assert.deepEqual({ names: (await models.listModels()).map(entry => entry.model.model), reads: [source.catalogReads, source.providerReads] }, { names: ['latest'], reads: [2, 2] });
});

test('simultaneous retired and current completions leave the open picker on the current account', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	const old = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => old.p;
	let displayed: string[] = [];
	const retired = models.listModels().then(entries => { displayed = entries.map(entry => entry.model.model); });
	resources.add(models.onDidChangeModels(() => {
		void models.listModels().then(entries => { displayed = entries.map(entry => entry.model.model); });
	}));
	const current = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => current.p;
	events.fire(accountUpdate({ accountId: 'account-b' }));
	void old.complete({ models: [modelEntry('old-account')] });
	void current.complete({ models: [modelEntry('current-account')] });
	await retired;
	await settleCatalogEvents();
	assert.deepEqual(displayed, ['current-account']);
});

for (const rejects of [false, true]) {
	test(`notifications during a load retire its ${rejects ? 'failure' : 'snapshot'} and coalesce a fresh read`, async () => {
		using resources = new DisposableStore();
		const { source, models, events } = catalogFixture(resources);
		await models.listModelCatalog();
		const pending = new DeferredPromise<ModelListResult>();
		source.readCatalog = () => pending.p;
		const refresh = models.refreshModels();
		source.readCatalog = undefined;
		source.catalog = [modelEntry('latest')];
		events.fire(modelsUpdated());
		events.fire(modelsUpdated());
		if (rejects) await pending.error(new Error('Retired catalog read'));
		else await pending.complete({ models: [modelEntry('obsolete')] });
		const refreshed = await refresh;
		assert.deepEqual({ names: refreshed.map(entry => entry.model.model), reads: source.catalogReads, changes: source.changes }, { names: ['latest'], reads: 3, changes: 2 });
	});
}

test('a reconnect can load immediately and old completion cannot publish or clear its successor', async () => {
	using resources = new DisposableStore();
	const { source, models, states } = catalogFixture(resources);
	await models.listModelCatalog();
	const old = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => old.p;
	const retired = models.refreshModels();
	states.fire('crashed');
	source.generation++;
	const current = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => current.p;
	states.fire('ready');
	const fresh = models.refreshModels();
	await old.complete({ models: [modelEntry('retired')] });
	await settleCatalogEvents();
	const joined = models.refreshModels();
	await current.complete({ models: [modelEntry('restored')] });
	assert.deepEqual((await retired).map(entry => entry.model.model), ['restored']);
	assert.deepEqual({ fresh: (await fresh).map(entry => entry.model.model), joined: (await joined).map(entry => entry.model.model), reads: source.catalogReads }, { fresh: ['restored'], joined: ['restored'], reads: 3 });
});

test('connection generation changes cannot return a previous cached scope even without a state callback', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	await models.listModels();
	const pending = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => pending.p;
	const retired = models.refreshModels();
	source.generation++;
	await pending.complete({ models: [modelEntry('retired')] });
	assert.deepEqual(await retired, []);
	assert.deepEqual(await models.listModels(), []);
});

test('an account boundary queued by acceptance gives the original caller the successor scope', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	let queued = false;
	resources.add(models.onDidChangeModels(() => {
		if (queued) { return; }
		queued = true;
		source.catalog = [modelEntry('successor')];
		queueMicrotask(() => events.fire(accountUpdate({ accountId: 'account-b' })));
	}));
	assert.deepEqual((await models.refreshModels()).map(entry => entry.model.model), ['successor']);
});

test('a notification at the failure completion boundary is not lost', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	await models.listModels();
	const pending = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => pending.p;
	const refresh = models.refreshModels();
	await Promise.resolve();
	void pending.p.catch(() => queueMicrotask(() => queueMicrotask(() => events.fire(modelsUpdated()))));
	source.readCatalog = undefined;
	source.catalog = [modelEntry('latest')];
	await pending.error(new Error('Retired failed read'));
	await refresh;
	await settleCatalogEvents();
	assert.deepEqual({ names: (await models.listModels()).map(entry => entry.model.model), reads: source.catalogReads }, { names: ['latest'], reads: 3 });
});

test('disposing a pending catalog read rejects late data and does not start dynamic discovery', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	const pending = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => pending.p;
	source.providers = [{ provider: 'kimi', connection: 'kimi-desktop', access: 'local', active: true, configured: true, ready: true, displayName: 'Kimi', apiKeyPolicy: 'unsupported', apiKeyConfigured: false }];
	const result = models.refreshModels();
	const rejected = assert.rejects(result, error => isCancellationError(error));
	models.dispose();
	await pending.complete({ models: [modelEntry('late')] });
	await rejected;
	assert.deepEqual({ changes: source.changes, discoveries: source.discoveries }, { changes: 0, discoveries: [] });
});

for (const changed of [{ accountId: 'account-b' }, { organization: 'org-b' }, { plan: 'Pro' }, { status: 'reauthenticationRequired' }] as const) {
	test(`account scope changes clear prior selectable rows even when rereading fails (${Object.keys(changed)[0]})`, async () => {
		using resources = new DisposableStore();
		const { source, models, events } = catalogFixture(resources);
		events.fire(accountUpdate());
		await settleCatalogEvents();
		assert.deepEqual((await models.listModels()).map(entry => entry.model.model), ['initial']);
		let displayed = ['initial'];
		resources.add(models.onDidChangeModels(() => {
			void models.listModels().then(entries => { displayed = entries.map(entry => entry.model.model); }).catch(() => { });
		}));
		source.readCatalog = async () => { throw new Error('New account unavailable'); };
		events.fire(accountUpdate(changed));
		await settleCatalogEvents();
		assert.deepEqual(await models.listModels(), []);
		assert.deepEqual(displayed, []);
		assert.deepEqual([source.configWrites, source.selectionWrites], [0, 0]);
	});
}

test('same-account read failure keeps the last valid catalog without notifying a false empty result', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	events.fire(accountUpdate());
	await settleCatalogEvents();
	const snapshot = await models.listModelCatalog();
	const changes = source.changes;
	source.readCatalog = async () => { throw new Error('Temporary catalog failure'); };
	events.fire(modelsUpdated({ type: 'failed', failure: { code: 'unreachable' } }));
	await settleCatalogEvents();
	assert.equal(await models.listModelCatalog(), snapshot);
	assert.equal(source.changes, changes);
});

test('same-account credential rotation retains usable model metadata when rereading fails', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	events.fire(accountUpdate());
	await settleCatalogEvents();
	const snapshot = await models.listModelCatalog();
	const changes = source.changes;
	source.readCatalog = async () => { throw new Error('Temporary refresh failure'); };
	events.fire(accountUpdate({ credentialRevision: '2' }));
	await settleCatalogEvents();
	assert.equal(await models.listModelCatalog(), snapshot);
	assert.equal(source.changes, changes);
});

test('an unrelated GitHub account update cannot clear the model catalog after a failed reread', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	const initial = accountUpdate();
	assert.equal(initial.method, 'account/updated');
	if (initial.method !== 'account/updated') { throw new Error('Expected account snapshot'); }
	events.fire(initial);
	await settleCatalogEvents();
	const snapshot = await models.listModelCatalog();
	const changes = source.changes;
	source.readCatalog = async () => { throw new Error('Temporary refresh failure'); };
	events.fire({ method: 'account/updated', params: { account: { revision: '2', accounts: [...initial.params.account.accounts, { provider: 'github', accountId: 'github-user', email: null, displayName: null, organization: null, plan: null, status: 'ready', credentialRevision: '1' }] } } });
	await settleCatalogEvents();
	assert.equal(await models.listModelCatalog(), snapshot);
	events.fire(initial);
	await settleCatalogEvents();
	assert.equal(await models.listModelCatalog(), snapshot);
	assert.equal(source.changes, changes);
});

for (const rejects of [false, true]) {
	test(`account changes retire old ${rejects ? 'failures' : 'results'} without giving an older caller old-account models`, async () => {
		using resources = new DisposableStore();
		const { source, models, events } = catalogFixture(resources);
		events.fire(accountUpdate());
		await settleCatalogEvents();
		const old = new DeferredPromise<ModelListResult>();
		source.readCatalog = () => old.p;
		const retired = models.refreshModels();
		source.readCatalog = undefined;
		source.catalog = [modelEntry('new-account')];
		events.fire(accountUpdate({ accountId: 'account-b' }));
		await settleCatalogEvents();
		if (rejects) await old.error(new Error('Retired account unavailable'));
		else await old.complete({ models: [modelEntry('old-account')] });
		assert.deepEqual((await retired).map(entry => entry.model.model), ['new-account']);
	});
}

test('logging out publishes an empty selectable view before a failing catalog read completes', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	events.fire(accountUpdate());
	await settleCatalogEvents();
	source.readCatalog = async () => { throw new Error('Signed out'); };
	events.fire({ method: 'account/updated', params: { account: { revision: '2', accounts: [] } } });
	await settleCatalogEvents();
	assert.deepEqual(await models.listModels(), []);
});

test('login completion updates the catalog while a duplicate account update stays quiet', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	events.fire(accountUpdate());
	await settleCatalogEvents();
	const updated = accountUpdate({ accountId: 'account-b' });
	if (updated.method !== 'account/updated') { throw new Error('Expected account snapshot'); }
	source.catalog = [modelEntry('signed-in')];
	events.fire({ method: 'account/login/completed', params: { loginId: 'login-b', status: { type: 'succeeded' }, account: updated.params.account } });
	await settleCatalogEvents();
	const changes = source.changes;
	events.fire(updated);
	await settleCatalogEvents();
	assert.deepEqual((await models.listModels()).map(entry => entry.model.model), ['signed-in']);
	assert.equal(source.changes, changes);
	assert.deepEqual([source.configWrites, source.selectionWrites], [0, 0]);
});

test('failed login with the same model account does not clear usable catalog metadata', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	const initial = accountUpdate();
	if (initial.method !== 'account/updated') { throw new Error('Expected account snapshot'); }
	events.fire(initial);
	await settleCatalogEvents();
	const snapshot = await models.listModelCatalog();
	const changes = source.changes;
	source.readCatalog = async () => { throw new Error('Temporary refresh failure'); };
	events.fire({ method: 'account/login/completed', params: { loginId: 'login-failed', status: { type: 'failed', failure: { code: 'cancelled', message: 'Cancelled' } }, account: initial.params.account } });
	await settleCatalogEvents();
	assert.equal(await models.listModelCatalog(), snapshot);
	assert.equal(source.changes, changes);
});

test('API key changes retire pending data and notify even when the new credential read fails', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	await models.listModelCatalog();
	const old = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => old.p;
	const retired = models.refreshModels();
	source.readCatalog = async () => { throw new Error('New credential unavailable'); };
	events.fire({ method: 'provider/apiKey/changed', params: { connection: 'openai-api', apiKeyConfigured: true } });
	await settleCatalogEvents();
	await old.complete({ models: [modelEntry('old-credential')] });
	assert.deepEqual(await retired, []);
	const changes = source.changes;
	events.fire({ method: 'provider/apiKey/changed', params: { connection: 'openai-api', apiKeyConfigured: false } });
	await settleCatalogEvents();
	assert.equal(source.changes, changes + 1);
	assert.deepEqual(await models.listModels(), []);
	assert.deepEqual([source.configWrites, source.selectionWrites], [0, 0]);
});

test('provider-only readiness changes notify consumers even when model metadata is identical', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	source.providers = [{ provider: 'openai', connection: 'openai-api', access: 'apiKey', active: true, configured: true, ready: false, displayName: 'OpenAI', apiKeyPolicy: 'required', apiKeyConfigured: false }];
	await models.listModelCatalog();
	const changes = source.changes;
	source.providers = source.providers.map(provider => ({ ...provider, ready: true, apiKeyConfigured: true }));
	events.fire(modelsUpdated());
	await settleCatalogEvents();
	assert.equal(source.changes, changes + 1);
	events.fire(modelsUpdated());
	await settleCatalogEvents();
	assert.equal(source.changes, changes + 1);
});

for (const event of [
	accountUpdate({ credentialRevision: '2' }),
	{ method: 'account/login/completed', params: { loginId: 'first-login', status: { type: 'failed', failure: { code: 'cancelled', message: 'Cancelled' } }, account: accountRead() } },
] satisfies ServerNotification[]) {
	test(`the first same-account ${event.method} keeps a loaded catalog when rereading fails`, async () => {
		using resources = new DisposableStore();
		const { source, models, events } = catalogFixture(resources);
		const snapshot = await models.listModelCatalog();
		const changes = source.changes;
		source.readCatalog = async () => { throw new Error('Temporary catalog failure'); };
		events.fire(event);
		await settleCatalogEvents();
		assert.equal(await models.listModelCatalog(), snapshot);
		assert.deepEqual({ changes: source.changes, accountReads: source.accountReads, catalogReads: source.catalogReads }, { changes, accountReads: 1, catalogReads: 2 });
	});
}

test('the first unrelated account event keeps a loaded catalog when rereading fails', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	const snapshot = await models.listModelCatalog();
	const changes = source.changes;
	source.readCatalog = async () => { throw new Error('Temporary catalog failure'); };
	events.fire({ method: 'account/updated', params: { account: { revision: '2', accounts: [...source.account.accounts, { provider: 'github', accountId: 'github-user', email: null, displayName: null, organization: null, plan: null, status: 'ready', credentialRevision: '1' }] } } });
	await settleCatalogEvents();
	assert.equal(await models.listModelCatalog(), snapshot);
	assert.deepEqual({ changes: source.changes, accountReads: source.accountReads, catalogReads: source.catalogReads }, { changes, accountReads: 1, catalogReads: 2 });
});

test('the first changed model account clears a loaded catalog before a failing reread', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	await models.listModels();
	source.readCatalog = async () => { throw new Error('New account unavailable'); };
	events.fire(accountUpdate({ accountId: 'account-b' }));
	const immediate = await models.listModels();
	await settleCatalogEvents();
	assert.deepEqual({ immediate, settled: await models.listModels() }, { immediate: [], settled: [] });
});

test('an initial account snapshot gates catalog acceptance and cannot replace a changed account', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	const account = new DeferredPromise<AccountReadResult>();
	const catalog = new DeferredPromise<ModelListResult>();
	source.readAccount = () => account.p;
	source.readCatalog = () => catalog.p;
	let completed = false;
	const pending = models.listModels().then(entries => { completed = true; return entries; });
	await catalog.complete({ models: [modelEntry('old-account')] });
	await settleCatalogEvents();
	const acceptedBeforeAccount = completed;
	source.catalog = [modelEntry('new-account')];
	source.readCatalog = undefined;
	events.fire(accountUpdate({ accountId: 'account-b' }));
	await settleCatalogEvents();
	await account.complete(accountRead());
	const current = await pending;
	source.readCatalog = async () => { throw new Error('Temporary catalog failure'); };
	events.fire(accountUpdate({ accountId: 'account-b', credentialRevision: '2' }));
	await settleCatalogEvents();
	assert.deepEqual({ acceptedBeforeAccount, returned: current.map(entry => entry.model.model), retained: (await models.listModels()).map(entry => entry.model.model) }, { acceptedBeforeAccount: false, returned: ['new-account'], retained: ['new-account'] });
});

for (const rejects of [false, true]) {
	test(`a reconnected catalog ignores an old account snapshot ${rejects ? 'failure' : 'completion'}`, async () => {
		using resources = new DisposableStore();
		const { source, models, events, states } = catalogFixture(resources);
		const account = new DeferredPromise<AccountReadResult>();
		void account.p.catch(() => { });
		source.readAccount = () => account.p;
		const retired = models.listModels();
		states.fire('crashed');
		source.generation++;
		source.readAccount = undefined;
		source.account = accountRead({ accountId: 'account-b' });
		source.catalog = [modelEntry('restored')];
		states.fire('ready');
		await settleCatalogEvents();
		if (rejects) await account.error(new Error('Retired account read'));
		else await account.complete(accountRead());
		const current = await retired;
		source.readCatalog = async () => { throw new Error('Temporary catalog failure'); };
		events.fire(accountUpdate({ accountId: 'account-b', credentialRevision: '2' }));
		await settleCatalogEvents();
		assert.deepEqual({ returned: current.map(entry => entry.model.model), retained: (await models.listModels()).map(entry => entry.model.model) }, { returned: ['restored'], retained: ['restored'] });
	});
}

test('a failed initial account read cannot publish an unscoped catalog and can retry', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	source.readAccount = async () => { throw new Error('Account snapshot unavailable'); };
	let failure: unknown;
	try { await models.listModels(); } catch (error) { failure = error; }
	const changesBeforeRetry = source.changes;
	source.readAccount = undefined;
	assert.deepEqual({ failure: failure instanceof Error ? failure.message : undefined, changesBeforeRetry, recovered: (await models.listModels()).map(entry => entry.model.model), accountReads: source.accountReads }, { failure: 'Account snapshot unavailable', changesBeforeRetry: 0, recovered: ['initial'], accountReads: 2 });
});

test('model catalog creation rejects a missing required account service', () => {
	using resources = new DisposableStore();
	assert.throws(() => catalogFixture(resources, true), { message: `Unknown service: ${IAccountService.description}` });
});


function externalModelsUpdated(identity: string | null): ServerNotification {
	return { method: 'provider/models/updated', params: { connection: 'kimi-desktop', catalogScope: { connection: 'kimi-desktop', identity }, result: { type: 'failed', failure: { code: 'unreachable' } } } };
}

test('ready external connections read cached authoritative rows without remote discovery', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	source.providers.push({ provider: 'kimi-desktop', connection: 'kimi-desktop', access: 'local', active: true, configured: true, ready: true, displayName: 'Kimi Desktop', apiKeyPolicy: 'unsupported', apiKeyConfigured: false });
	source.readDiscovery = async () => { throw new Error('Network unavailable'); };
	source.catalogScopes = [{ connection: 'kimi-desktop', identity: 'scope-a' }];
	assert.deepEqual({ names: (await models.listModels()).map(entry => entry.model.model), discoveries: source.discoveries }, { names: ['initial'], discoveries: [] });
});

for (const identity of ['scope-b', null]) {
	test(`external credential changes retire previous rows before a failed read (${identity})`, async () => {
		using resources = new DisposableStore();
		const { source, models, events } = catalogFixture(resources);
		source.catalogScopes = [{ connection: 'kimi-desktop', identity: 'scope-a' }];
		await models.listModels();
		source.readCatalog = async () => { throw new Error('Current scope unavailable'); };
		events.fire(externalModelsUpdated(identity));
		await settleCatalogEvents();
		assert.deepEqual(await models.listModels(), []);
		assert.deepEqual([source.configWrites, source.selectionWrites], [0, 0]);
	});
}

test('same external credential failure retains the exact accepted catalog', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	source.catalogScopes = [{ connection: 'kimi-desktop', identity: 'scope-a' }];
	const catalog = await models.listModelCatalog();
	const changes = source.changes;
	source.readCatalog = async () => { throw new Error('Temporary read failure'); };
	events.fire(externalModelsUpdated('scope-a'));
	await settleCatalogEvents();
	assert.equal(await models.listModelCatalog(), catalog);
	assert.equal(source.changes, changes);
});

test('a late external snapshot cannot restore credentials retired by a scope notification', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	source.catalogScopes = [{ connection: 'kimi-desktop', identity: 'scope-a' }];
	await models.listModels();
	const pending = new DeferredPromise<ModelListResult>();
	source.readCatalog = () => pending.p;
	const refresh = models.refreshModels();
	source.readCatalog = undefined;
	source.catalog = [modelEntry('current-external')];
	source.catalogScopes = [{ connection: 'kimi-desktop', identity: 'scope-b' }];
	events.fire(externalModelsUpdated('scope-b'));
	await pending.complete({ models: [modelEntry('retired-external')], catalog_scopes: [{ connection: 'kimi-desktop', identity: 'scope-a' }] });
	await refresh;
	await settleCatalogEvents();
	assert.deepEqual((await models.listModels()).map(entry => entry.model.model), ['current-external']);
});

function modelCatalogApi(
	readCatalog: (picker?: string) => Promise<ModelListResult>,
	readProviders: () => Promise<ProviderListResult> = async () => ({ providers: [] }),
	readDiscovery: (connection: string) => Promise<ModelListResult['models']> = async () => [],
	notifications: Event<ServerNotification> = Event.None,
): IAgentModelsService {
	return createAppServerAgentModelsService({
		isReady: true,
		onNotification: notifications,
		async request(definition: { method: string; }, params: { connection?: string; picker?: string; }): Promise<unknown> {
			switch (definition.method) {
				case 'model/list': return readCatalog(params.picker);
				case 'provider/list': return readProviders();
				case 'provider/models/list': return { type: 'models', models: await readDiscovery(params.connection!) };
				default: throw new Error(`Unexpected model request: ${definition.method}`);
			}
		},
	} as unknown as AppServerProtocolClient);
}


test('Model and effort saves serialize against fresh backend revisions while Auto retains executable defaults', async () => {
	using resources = new DisposableStore();
	const first = new DeferredPromise<void>();
	let defaults = { codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 1, model: null as import('../../../../../platform/models/common/agentModels.js').ModelRef | null, reasoningEffort: null as import('../../../../../platform/models/common/agentModels.js').ModelReasoningEffort | null };
	const writes: unknown[] = [];
	const api = {
		...modelCatalogApi(async () => ({ models: [] })),
		readDefaults: async () => defaults,
		configureDefaults: async (update: import('../../../../../platform/models/common/agentModels.js').AgentModelDefaultsUpdate, revision: number) => {
			writes.push({ update, revision });
			if (writes.length === 1) await first.p;
			assert.equal(revision, defaults.revision);
			defaults = { codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: revision + 1, model: update.model === undefined ? defaults.model : update.model, reasoningEffort: update.reasoningEffort === undefined ? defaults.reasoningEffort : update.reasoningEffort };
		},
	};
	const models = resources.add(new LanguageModelsService(api,
		{ connectionGeneration: 1, onConnectionState: () => ({ dispose() { } }) } as unknown as IAppServerApi,
		{ onDidChangeModels: Event.None, getDefaultNewChatModel: () => undefined, rememberSelectedModel: (value: import('../../../../../platform/models/common/agentModels.js').ModelRef | undefined | null) => assert.ok(value === null || value === undefined, 'Backend model references must not duplicate UI profile state') } as unknown as ILanguageModelsConfigurationService,
		{ onDidChangeAccounts: Event.None } as IAccountService));
	const model = { provider: 'example', model: 'reasoning' };
	const nextModel = { provider: 'example', model: 'another' };
	const select = models.rememberSelectedModel(model);
	const effort = models.saveReasoningEffort('high');
	const switchModel = models.rememberSelectedModel(nextModel);
	const auto = models.rememberSelectedModel(undefined);
	await Promise.resolve(); await Promise.resolve();
	assert.equal(writes.length, 1);
	await first.complete();
	await Promise.all([select, effort, switchModel, auto]);
	assert.deepEqual(writes, [
		{ revision: 1, update: { model } },
		{ revision: 2, update: { reasoningEffort: 'high' } },
		{ revision: 3, update: { model: nextModel } },
	]);
	assert.deepEqual(await models.readModelDefaults(), { codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 4, model: nextModel, reasoningEffort: 'high' });
});

test('A failed default save leaves the backend snapshot intact and permits a later save', async () => {
	using resources = new DisposableStore();
	let fail = true;
	let configured = false;
	const defaults = { codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 3, model: null, reasoningEffort: null };
	const models = resources.add(new LanguageModelsService({
		...modelCatalogApi(async () => ({ models: [] })),
		readDefaults: async () => defaults,
		configureDefaults: async () => { if (fail) throw new Error('write rejected'); configured = true; },
	}, { connectionGeneration: 1, onConnectionState: () => ({ dispose() { } }) } as unknown as IAppServerApi,
		{ onDidChangeModels: Event.None, rememberSelectedModel: () => { } } as unknown as ILanguageModelsConfigurationService,
		{ onDidChangeAccounts: Event.None } as IAccountService));
	await models.readModelDefaults();
	await assert.rejects(models.rememberSelectedModel({ provider: 'example', model: 'test' }), /write rejected/);
	assert.deepEqual(await models.readModelDefaults(), defaults);
	assert.equal(configured, false);
	fail = false; await models.rememberSelectedModel({ provider: 'example', model: 'test' }); assert.equal(configured, true);
});


test('A late model-default snapshot from a disconnected connection cannot become the new profile selection', async () => {
	using resources = new DisposableStore();
	const connection = resources.add(new Emitter<AppServerConnectionState>());
	const old = new DeferredPromise<{ codeReviewModel: null; commitMessageModel: null; commitMessageEnabled: boolean; revision: number; model: null; reasoningEffort: null; }>();
	let generation = 1;
	const models = resources.add(new LanguageModelsService({ ...modelCatalogApi(async () => ({ models: [] })), readDefaults: () => old.p },
		{ get connectionGeneration() { return generation; }, onConnectionState: connection.event } as unknown as IAppServerApi,
		{ onDidChangeModels: Event.None } as ILanguageModelsConfigurationService,
		{ onDidChangeAccounts: Event.None } as IAccountService));
	const reading = models.readModelDefaults();
	connection.fire('stopped');
	await old.complete({ codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 99, model: null, reasoningEffort: null });
	await assert.rejects(reading, error => isCancellationError(error));
});


for (const pendingOperation of ['read', 'write'] as const) {
	test(`A ${pendingOperation} from a closed connection cannot apply a model choice even without a replacement generation`, async () => {
		using resources = new DisposableStore();
		const connection = resources.add(new Emitter<AppServerConnectionState>());
		const pending = new DeferredPromise<void>();
		const started = new DeferredPromise<void>();
		let writes = 0;
		let remembered = 0;
		const models = resources.add(new LanguageModelsService({
			...modelCatalogApi(async () => ({ models: [] })),
			readDefaults: async () => { if (pendingOperation === 'read') { await started.complete(); await pending.p; } return { codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 1, model: null, reasoningEffort: null }; },
			configureDefaults: async () => { writes++; if (pendingOperation === 'write') { await started.complete(); await pending.p; } },
		}, { connectionGeneration: 1, onConnectionState: connection.event } as unknown as IAppServerApi,
			{ onDidChangeModels: Event.None, rememberSelectedModel: () => remembered++ } as unknown as ILanguageModelsConfigurationService,
			{ onDidChangeAccounts: Event.None } as IAccountService));
		const saving = models.rememberSelectedModel({ provider: 'example', model: 'test' });
		const rejected = assert.rejects(saving, error => isCancellationError(error));
		await started.p;
		connection.fire('crashed');
		await pending.complete();
		await rejected;
		assert.equal(writes, pendingOperation === 'read' ? 0 : 1);
		assert.equal(remembered, 0);
	});
}


test('A config notification racing a confirmed model save cannot turn its readback into a failed choice', async () => {
	using resources = new DisposableStore();
	const readback = new DeferredPromise<Awaited<ReturnType<IAgentModelsService['readDefaults']>>>();
	const reading = new DeferredPromise<void>();
	const notifications = resources.add(new Emitter<ServerNotification>());
	let defaults: Awaited<ReturnType<IAgentModelsService['readDefaults']>> = { codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 1, model: null, reasoningEffort: null };
	let reads = 0;
	let writes = 0;
	let remembered = 0;
	const model = { provider: 'example', model: 'test' };
	const models = resources.add(new LanguageModelsService({
		...modelCatalogApi(async () => ({ models: [] }), undefined, undefined, notifications.event),
		readDefaults: async () => { if (++reads === 2) { await reading.complete(); return readback.p; } return defaults; },
		configureDefaults: async () => { writes++; defaults = { ...defaults, revision: 2, model }; },
	}, { connectionGeneration: 1, onConnectionState: () => ({ dispose() { } }) } as unknown as IAppServerApi,
		{ onDidChangeModels: Event.None, rememberSelectedModel: () => remembered++ } as unknown as ILanguageModelsConfigurationService,
		{ onDidChangeAccounts: Event.None } as IAccountService));
	const saving = models.rememberSelectedModel(model);
	await reading.p;
	notifications.fire({ method: 'config/changed', params: { revision: 2, generation: 2 } });
	await readback.complete(defaults);
	await saving;
	assert.equal(reads, 3);
	assert.equal(writes, 1);
	assert.equal(remembered, 1);
	assert.deepEqual(await models.readModelDefaults(), defaults);
});


test('Config notifications refresh a cached catalog after a provider is removed in another window', async () => {
	using resources = new DisposableStore();
	const { source, models, events } = catalogFixture(resources);
	source.catalog = [modelEntry('custom', 'custom-gateway'), modelEntry('builtin', 'openai')];
	await models.listModelCatalog();
	source.catalog = [modelEntry('builtin', 'openai')];
	events.fire({ method: 'config/changed', params: { revision: 2, generation: 2 } });
	await settleCatalogEvents();
	assert.deepEqual((await models.listModelCatalog()).map(entry => entry.model.provider), ['openai']);
	assert.equal(source.catalogReads, 2);
});


test('Catalog adapters preserve source, capability unknowns and exact published rates, and notify metadata-only changes', async () => {
	using resources = new DisposableStore();
	const { source, models } = catalogFixture(resources);
	const dto = modelEntry('priced');
	dto.capabilities.agent_mode = 'supported';
	dto.source = { provider_id: 'openai', connection_id: 'openai', metadata: 'providerLive' };
	dto.pricing = [{ currency: 'USD', service_tier: 'default', region: 'global', min_input_tokens: 0, max_input_tokens: 272001, input: '0', output: '2.000001', cache_read: null, cache_write: null, reviewed_at: '2026-09-04', revision: 'fixture', source_urls: ['https://example.test/pricing'] }];
	source.catalog = [dto];
	const first = (await models.refreshModels())[0];
	assert.deepEqual(first.source, { providerId: 'openai', connectionId: 'openai', metadata: 'providerLive' });
	assert.equal(first.capabilities?.agentMode, 'supported');
	assert.equal(first.pricing?.[0].input, '0');
	assert.equal(first.pricing?.[0].output, '2.000001');
	assert.equal(Object.isFrozen(first.pricing?.[0].sourceUrls), true);
	let changes = source.changes;
	dto.capabilities.agent_mode = 'unsupported';
	await models.refreshModels();
	assert.equal(source.changes, ++changes);
	dto.source.metadata = 'persistedObservation';
	await models.refreshModels();
	assert.equal(source.changes, ++changes);
	dto.pricing[0].output = '3';
	await models.refreshModels();
	assert.equal(source.changes, ++changes);
	assert.equal(first.pricing?.[0].output, '2.000001');
	dto.pricing = [];
	assert.equal((await models.refreshModels())[0].pricing?.length, 0);
	assert.equal(source.changes, ++changes);
});

test('Discovery-only status changes notify consumers, attach to the exact connection and withdraw cleanly', async () => {
	using resources = new DisposableStore();
	const wire: ModelListResult = { models: [modelEntry()], catalog_statuses: [] };
	const providers: ProviderListResult = { providers: [{ provider: 'openai', connection: 'openai', access: 'apiKey', active: true, configured: true, ready: true, displayName: 'OpenAI', apiKeyPolicy: 'required', apiKeyConfigured: true }] };
	const models = resources.add(new LanguageModelsService(
		modelCatalogApi(async () => wire, async () => providers),
		{ onConnectionState: () => ({ dispose() { } }) } as unknown as IAppServerApi,
		{ onDidChangeModels: Event.None } as unknown as ILanguageModelsConfigurationService,
		{ onDidChangeAccounts: Event.None, read: async () => ({ revision: 1n, accounts: [] }) } as unknown as IAccountService,
	));
	let changes = 0;
	resources.add(models.onDidChangeModels(() => changes++));
	await models.refreshModels();
	const initial = changes;
	wire.catalog_statuses = [{ provider: 'openai', connection: 'openai', freshness: 'staleUsable', issues: ['refreshFailed'] }];
	await models.refreshModels();
	assert.equal(changes, initial + 1);
	assert.deepEqual((await models.listModelProviders())[0].catalog, wire.catalog_statuses[0]);
	await models.refreshModels();
	assert.equal(changes, initial + 1);
	wire.catalog_statuses = [];
	await models.refreshModels();
	assert.equal(changes, initial + 2);
	assert.equal((await models.listModelProviders())[0].catalog, undefined);
	providers.connectionSelection = { openai: { type: 'selected' } };
	await models.refreshModels();
	assert.equal(changes, initial + 3, 'Connection selection evidence invalidates provider status');
	assert.deepEqual((await models.listModelProviders())[0].selection, { type: 'selected' });
});
