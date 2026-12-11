import assert from 'node:assert/strict';
import { test } from 'mocha';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { renderMarkdown } from '../../../../../base/browser/markdownRenderer.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import type { ModelProviderCredentialStatus } from '../../../../../platform/models/common/agentModels.js';
import { modelRefIdentity, type ModelCatalogEntry } from '../../../../services/chat/common/modelCatalog.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { ChatModelsViewModel, isLanguageModelProviderEntry, isStatusEntry, type ILanguageModelEntry, type IViewModelEntry } from '../../browser/chatManagement/chatModelsViewModel.js';
import { getModelHoverContent } from '../../browser/chatManagement/chatModelsWidget.js';

const catalog: readonly ModelCatalogEntry[] = [
	{ model: { provider: 'first', model: 'newest' }, displayName: 'New Model', longContext: null, inputModalities: ['text', 'image'], description: 'A supplied description.', contextWindow: 128000 },
	{ model: { provider: 'first', model: 'older' }, displayName: 'Older Model', longContext: null, inputModalities: ['text'] },
	{ model: { provider: 'second', model: 'other' }, displayName: 'Other', longContext: null },
];

function setup(resources: DisposableStore) {
	const services = resources.add(new InstantiationService());
	const changed = resources.add(new Emitter<void>());
	const enabled = new Set([modelRefIdentity(catalog[0].model)]);
	const writes: { provider: string; model: string; visible: boolean; }[] = [];
	const source = {
		read: async (): Promise<readonly ModelCatalogEntry[]> => catalog,
		providers: async (): Promise<readonly ModelProviderCredentialStatus[]> => [
			{ connection: 'first', provider: 'vendor-a', displayName: 'First Provider' },
			{ connection: 'second', provider: 'vendor-b', displayName: 'Second Provider' },
		] as ModelProviderCredentialStatus[],
		failWrite: false,
	};
	services.registerInstance(ILanguageModelsService, {
		onDidChangeModels: changed.event,
		listModelCatalog: () => source.read(),
		listModelProviders: () => source.providers(),
		isModelVisible: model => enabled.has(modelRefIdentity(model)),
		setModelVisible: async (model, visible) => {
			if (source.failWrite) { throw new Error('Write rejected'); }
			writes.push({ ...model, visible });
			if (visible) { enabled.add(modelRefIdentity(model)); } else { enabled.delete(modelRefIdentity(model)); }
			changed.fire();
		},
	} as ILanguageModelsService);
	const view = resources.add(services.createInstance(ChatModelsViewModel));
	const models = (filter: string): ILanguageModelEntry[] => view.filter(filter).filter((entry): entry is ILanguageModelEntry => entry.type === 'model');
	return { view, source, changed, enabled, writes, models };
}

test('Catalog construction requires its domain service and refresh produces real splice events', async () => {
	using resources = new DisposableStore();
	const empty = resources.add(new InstantiationService());
	assert.throws(() => empty.createInstance(ChatModelsViewModel), /languageModelsService/);
	const { view } = setup(resources);
	const projection: IViewModelEntry[] = [];
	resources.add(view.onDidChange(event => {
		projection.splice(event.at, event.removed, ...event.added);
		assert.deepEqual(projection, view.viewModelEntries);
	}));
	assert.equal(view.shouldRefilter(), true);
	await view.refresh();
	assert.equal(view.shouldRefilter(), false);
	assert.equal(projection.filter(entry => entry.type === 'model').length, 3);
	assert.equal(projection.filter(isLanguageModelProviderEntry).length, 2);
});

test('Catalog filters quoted provider names, OR providers, text and declared vision without inferring unknown capabilities', async () => {
	using resources = new DisposableStore();
	const { view, models } = setup(resources);
	await view.refresh();
	assert.deepEqual(models('@provider:"FIRST Provider"').map(entry => entry.model.model.model), ['newest', 'older']);
	assert.equal(models('@provider:first @provider:second').length, 3);
	assert.deepEqual(models('@provider:first @capability:vision "new model"').map(entry => entry.model.model.model), ['newest']);
	assert.equal(models('@capability:tools').length, 0);
	assert.equal(models('@capability:agent').length, 0);
	assert.equal(models('@capability:vision @provider:second').length, 0);
	assert.equal(models('first/older').length, 1);
	assert.equal(models('second provider').length, 1);
	assert.equal(models('  ').length, 3);
});

test('Provider headings keep connection identities and model visibility changes stay scoped to one model', async () => {
	using resources = new DisposableStore();
	const { view, source, writes, models } = setup(resources);
	source.providers = async () => ['first', 'second'].map(connection => ({ connection, provider: 'same-vendor', displayName: 'Same name' })) as ModelProviderCredentialStatus[];
	await view.refresh();
	const groups = view.viewModelEntries.filter(isLanguageModelProviderEntry);
	assert.equal(groups.length, 2);
	assert.notEqual(groups[0].id, groups[1].id);
	await view.toggleModelHidden(models('@provider:first older')[0]);
	assert.deepEqual(writes, [{ provider: 'first', model: 'older', visible: true }]);
	assert.ok(models('@provider:first').every(entry => !entry.model.hidden));
	assert.equal(models('@provider:second')[0].model.hidden, true);
});

test('Model order uses the full catalog and survives filtered edits, catalog refreshes and new discoveries until reset', async () => {
	using resources = new DisposableStore();
	const { view, source, enabled, models } = setup(resources);
	enabled.add(modelRefIdentity(catalog[2].model));
	view.filter('older');
	await view.refresh();
	const ordered = (): string[] => models('').sort((a, b) => a.order - b.order).map(entry => entry.model.displayName);
	assert.deepEqual(ordered(), ['New Model', 'Other', 'Older Model']);
	await view.toggleModelHidden(models('older')[0]);
	await view.toggleModelHidden(models('newest')[0]);
	assert.deepEqual(ordered(), ['New Model', 'Other', 'Older Model']);
	const discovered: ModelCatalogEntry = { model: { provider: 'first', model: 'discovered' }, displayName: 'Discovered', longContext: null };
	source.read = async () => [discovered, ...[...catalog].reverse()];
	await view.refresh();
	assert.deepEqual(ordered(), ['New Model', 'Other', 'Older Model', 'Discovered']);
	view.resetModelOrder();
	assert.deepEqual(ordered(), ['Other', 'Older Model', 'Discovered', 'New Model']);
});

test('Provider headings always expose matching models and preserve a surviving selection', async () => {
	using resources = new DisposableStore();
	const { view, models } = setup(resources);
	await view.refresh();
	view.selectedEntry = models('')[0];
	const id = view.selectedEntry.id;
	await view.refresh();
	assert.equal(view.selectedEntry?.id, id);
	assert.deepEqual(view.viewModelEntries.map(entry => entry.type), ['vendor', 'model', 'model', 'vendor', 'model']);
	assert.equal(models('other').length, 1);
	assert.deepEqual(view.viewModelEntries.map(entry => entry.type), ['vendor', 'model']);
	assert.equal(models('').length, 3);
});

test('A single configured provider retains its heading and all models', async () => {
	using resources = new DisposableStore();
	const { view, source } = setup(resources);
	const providers = await source.providers();
	source.providers = async () => [
		{ ...providers[0], provider: 'first' },
		{ ...providers[0], provider: 'first', connection: 'first-subscription', displayName: 'First Subscription' },
		{ ...providers[1], provider: 'second' },
	];
	source.read = async () => catalog.slice(0, 2);
	await view.refresh();
	assert.deepEqual(view.viewModelEntries.map(entry => entry.type), ['vendor', 'model', 'model']);
	assert.equal(view.viewModelEntries.find(isLanguageModelProviderEntry)?.label, 'First Provider');
	assert.deepEqual(view.getCatalogProviders(), [{ id: 'first', label: 'First Provider' }]);
});

test('Catalog refresh is independent of a pending provider credential observation', async () => {
	using resources = new DisposableStore();
	const { view, source, models } = setup(resources);
	const providers = new DeferredPromise<readonly ModelProviderCredentialStatus[]>();
	source.providers = () => providers.p;
	await view.refresh();
	assert.equal(models('').length, 3);
	assert.deepEqual(view.getConfiguredVendors().map(provider => provider.group.vendor), ['first', 'second']);
	assert.deepEqual(view.getVendors().map(provider => provider.vendor), ['first', 'second']);
	await providers.complete([]);
});

test('Retired refresh results and failures cannot overwrite a successor catalog or a disposed model', async () => {
	using resources = new DisposableStore();
	const { view, source, models } = setup(resources);
	const first = new DeferredPromise<readonly ModelCatalogEntry[]>();
	source.read = () => first.p;
	const retired = view.refresh();
	source.read = async () => [catalog[2]];
	await view.refresh();
	await first.complete([catalog[0]]);
	await retired;
	assert.deepEqual(models('').map(entry => entry.model.displayName), ['Other']);
	const late = new DeferredPromise<readonly ModelCatalogEntry[]>();
	source.read = () => late.p;
	const pending = view.refresh();
	view.dispose();
	await late.complete(catalog);
	await pending;
	assert.deepEqual(view.viewModelEntries.filter(entry => entry.type === 'model').map(entry => entry.model.displayName), ['Other']);
});

test('A failed refresh keeps the last catalog with an error status and a failed visibility write keeps service truth', async () => {
	using resources = new DisposableStore();
	const { view, source, models } = setup(resources);
	await view.refresh();
	source.read = async () => { throw new Error('Offline'); };
	await assert.rejects(view.refresh(), /Offline/);
	assert.equal(view.viewModelEntries.filter(entry => entry.type === 'model').length, 3);
	assert.ok(view.viewModelEntries.some(isStatusEntry));
	source.failWrite = true;
	const entry = models('newest')[0];
	await assert.rejects(view.toggleModelHidden(entry), /Write rejected/);
	assert.equal(models('newest')[0].model.hidden, false);
});

test('Model hover exposes supplied identity, description and context without fabricated pricing or capabilities', async () => {
	using resources = new DisposableStore();
	const { view, models } = setup(resources);
	await view.refresh();
	const hover = getModelHoverContent(models('newest')[0].model);
	using rendered = renderMarkdown(hover, { ownerDocument: browserEnvironment.window.document });
	const text = rendered.element.textContent!.replaceAll('\u00a0', ' ');
	assert.ok(text.includes('A supplied description.'));
	assert.match(text, /Max context: 128,000 tokens/);
	assert.equal(hover.isTrusted, false);
	assert.doesNotMatch(hover.value, /credits|cost|tool calling/iu);
});

test('Model hover distinguishes the declared maximum context from the usable input budget', async () => {
	using resources = new DisposableStore();
	const { view, source, models } = setup(resources);
	source.read = async () => [{ ...catalog[0], maximumContextWindow: 256_000, usableContextWindow: 96_000 }];
	await view.refresh();
	const hover = getModelHoverContent(models('newest')[0].model);
	using rendered = renderMarkdown(hover, { ownerDocument: browserEnvironment.window.document });
	const text = rendered.element.textContent!.replaceAll('\u00a0', ' ');
	assert.match(text, /Max context: 256,000 tokens/);
	assert.match(text, /Usable context: 96,000 input tokens/);
	assert.doesNotMatch(text, /128,000/);
});


test('Provider filters use exact identities and fuzzy model searches retain source highlight ranges', async () => {
	using resources = new DisposableStore();
	const { view, source, models } = setup(resources);
	source.read = async () => [
		{ model: { provider: 'openai', model: 'vision' }, displayName: 'ClaudeCodeModel', longContext: null },
		{ model: { provider: 'openai-compatible', model: 'other' }, displayName: 'Claude Code Model', longContext: null },
	];
	source.providers = async () => [
		{ connection: 'openai', provider: 'openai', displayName: 'OpenAI' },
		{ connection: 'openai-compatible', provider: 'custom', displayName: 'OpenAI Compatible' },
	] as ModelProviderCredentialStatus[];
	await view.refresh();
	assert.deepEqual(models('@provider:OPENAI').map(entry => entry.model.model.provider), ['openai']);
	assert.deepEqual(models('@provider:" OpenAI Compatible "').map(entry => entry.model.model.provider), ['openai-compatible']);
	assert.equal(models('@provider:open').length, 0);
	assert.equal(models('@provider:openai @provider:openai-compatible').length, 2);
	assert.deepEqual(models('CCM').map(entry => entry.modelNameMatches), [
		[{ start: 0, end: 1 }, { start: 6, end: 7 }, { start: 10, end: 11 }],
		[{ start: 0, end: 1 }, { start: 7, end: 8 }, { start: 12, end: 13 }],
	]);
});

test('Tools and Agent filters require independent affirmative declarations and support their aliases', async () => {
	using resources = new DisposableStore();
	const { view, source, models } = setup(resources);
	source.read = async () => [
		{ ...catalog[0], capabilities: { toolCalling: 'supported', agentMode: 'unknown' } },
		{ ...catalog[1], capabilities: { toolCalling: 'unsupported', agentMode: 'supported' } },
		{ ...catalog[2], capabilities: { toolCalling: 'unknown', agentMode: 'unsupported' } },
	];
	await view.refresh();
	for (const filter of ['@capability:tools', '@capability:toolCalling']) { assert.deepEqual(models(filter).map(entry => entry.model.model.model), ['newest']); }
	assert.deepEqual(models('@capability:agent').map(entry => entry.model.model.model), ['older']);
	assert.deepEqual(models('@capability:agentMode'), []);
	assert.equal(models('@capability:tools @capability:agent').length, 0);
	using rendered = renderMarkdown(getModelHoverContent(models('newest')[0].model), { ownerDocument: browserEnvironment.window.document });
	const hover = rendered.element.textContent!.replaceAll('\u00a0', ' ');
	assert.match(hover, /Tools: Supported; Multi-step Agent workflows: Unknown/);
	assert.match(hover, /Pricing unavailable/);
});


test('Model descriptions render reference rates with currency, tier, range, provenance and exact zero prices', async () => {
	using resources = new DisposableStore();
	const { view, source, models } = setup(resources);
	source.read = async () => [{ ...catalog[0], source: { providerId: 'openai', connectionId: 'api-connection', metadata: 'persistedObservation' }, pricing: [{ currency: 'USD', serviceTier: 'priority', region: 'global', minInputTokens: 0, maxInputTokens: 272001, input: '0', output: '2.000001', cacheRead: null, cacheWrite: null, revision: 'published-card', reviewedAt: '2026-09-04', sourceUrls: ['https://example.test/prices'] }] }];
	await view.refresh();
	using rendered = renderMarkdown(getModelHoverContent(models('')[0].model), { ownerDocument: browserEnvironment.window.document });
	const hover = rendered.element.textContent!.replaceAll('\u00a0', ' ');
	for (const fact of ['Saved provider observation', 'api-connection', 'USD per 1M tokens', 'Input 0', '2.000001', 'priority', '272,001', '2026-09-04', 'published-card', 'https://example.test/prices']) { assert.ok(hover.includes(fact), fact); }
});

test('Connection errors and empty observations remain scoped while healthy providers retain their models', async () => {
	using resources = new DisposableStore();
	const { view, source } = setup(resources);
	const connection = { access: 'apiKey' as const, active: true, configured: true, ready: true, apiKeyPolicy: 'optional' as const, apiKeyConfigured: true };
	source.providers = async () => [
		{ ...connection, connection: 'first', provider: 'vendor-a', displayName: 'First Provider', catalog: { provider: 'first', connection: 'first', freshness: 'staleUsable', issues: ['refreshFailed'] } },
		{ ...connection, connection: 'empty-connection', provider: 'empty-connection', displayName: 'Empty Connection', catalog: { provider: 'empty-connection', connection: 'empty-connection', freshness: 'fresh', issues: [] } },
	];
	await view.refresh(); await new Promise(resolve => setTimeout(resolve, 0));
	const entries = view.filter('');
	assert.ok(entries.some(entry => entry.type === 'model' && entry.model.model.provider === 'second'));
	assert.ok(entries.some(entry => entry.type === 'status' && entry.provider === 'first' && entry.message.includes('Previously known models')));
	assert.ok(entries.some(entry => entry.type === 'status' && entry.provider === 'empty-connection' && entry.message.includes('no models')));
	assert.ok(view.filter('@provider:empty-connection').some(entry => entry.type === 'vendor'));
	assert.ok(!view.filter('@provider:second').some(entry => entry.type === 'status'));
});
