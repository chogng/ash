import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import type { CustomModelProvider } from '../../../../../platform/models/common/agentModels.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import type { ModelCatalogEntry } from '../../../../services/chat/common/modelCatalog.js';
import { ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { ProviderSettingsModel } from '../../../chat/browser/chatManagement/chatManagement.contribution.js';
import { ManagementFormRenderer } from '../../browser/settingsTree.js';
import { IAccessibleViewService, AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';

const provider: CustomModelProvider = { id: 'custom-test', name: 'Test gateway', baseUrl: 'https://test.example/v1', apiFormat: 'chatCompletions', order: 1, models: [] };
const discovered = (id: string): ModelCatalogEntry => ({ model: { provider: provider.id, model: id }, displayName: id, longContext: null, discovered: true });
const nextTurn = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

function setup(resources: DisposableStore, configuration = provider) {
	const document = browserEnvironment.window.document;
	const services = resources.add(new InstantiationService());
	const notifications = resources.add(new TestNotificationService());
	const enabled = new Set<string>();
	const calls = { discovery: 0, removals: [] as string[], probes: [] as string[], writes: [] as CustomModelProvider[] };
	const source = { catalog: [] as readonly ModelCatalogEntry[], failDiscovery: false, failSave: false, confirmed: false, failRemove: false, probe: undefined as Promise<{ type: 'passed'; }> | undefined };
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: source.confirmed }) } as unknown as IDialogService);
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(document.body)));
	const models: Partial<ILanguageModelsService> = {
		onDidChangeModels: Event.None,
		listModelCatalog: async () => source.catalog,
		refreshModels: async () => source.catalog,
		isModelVisible: model => enabled.has(model.model),
		setModelVisible: async (model, visible) => { if (visible) { enabled.add(model.model); } else { enabled.delete(model.model); } },
		removeCustomModelProvider: async connection => { if (source.failRemove) { throw new Error('Removal rejected'); } calls.removals.push(connection); },
		saveCustomModelProvider: async value => { if (source.failSave) { throw new Error('Write rejected'); } calls.writes.push(value); },
		testProviderModel: async (_provider, id) => { calls.probes.push(id); return source.probe ?? (id === 'rejected' ? { type: 'failed', message: 'Not authorized' } : { type: 'passed' }); },
		discoverProviderModels: async () => { calls.discovery++; if (source.failDiscovery) { throw new Error('Endpoint unavailable'); } return source.catalog; },
	};
	services.registerInstance(ILanguageModelsService, models as ILanguageModelsService);
	services.registerInstance(IContextKeyService, resources.add(new ContextKeyService()));
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(IConfigurationService, { onDidChangeConfiguration: Event.None } as unknown as IConfigurationService);
	services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } });
	const card = resources.add(services.createInstance(ProviderSettingsModel, configuration, false, false));
	const renderer = resources.add(services.createInstance(ManagementFormRenderer, { container: document.body }, card, AccessibleViewProviderId.ChatModelConfiguration, AccessibilityVerbositySettingId.ChatModelConfiguration));
	const element = renderer.renderSection();
	document.body.append(element);
	resources.add(toDisposable(() => element.remove()));
	renderer.setVisible(true);
	const button = (label: string): HTMLButtonElement => [...element.querySelectorAll('button')].find(button => button.textContent === label || button.getAttribute('aria-label') === label)!;
	return { card, element, notifications, enabled, calls, source, button, models };
}

test('Provider Test models discovers an empty table once and tests every row without enabling models', async () => {
	using resources = new DisposableStore();
	const { element, source, calls, button, enabled, notifications } = setup(resources);
	source.catalog = [discovered('available'), discovered('rejected')];
	button('Test models').click();
	await nextTurn();
	assert.equal(calls.discovery, 1);
	assert.deepEqual(calls.probes, ['available', 'rejected']);
	assert.deepEqual([...enabled], []);
	assert.equal(element.querySelectorAll('tbody > tr').length, 2);
	assert.deepEqual(notifications.model.getNotifications().map(item => [item.severity, item.message]), [[Severity.Warning, 'Test gateway: 1 of 2 models passed.']]);
	button('Test models').click();
	await nextTurn();
	assert.equal(calls.discovery, 1);
	assert.deepEqual(calls.probes, ['available', 'rejected', 'available', 'rejected']);
});

test('Provider refresh retains manual mappings, discovery membership and visibility after deleting a declaration', async () => {
	using resources = new DisposableStore();
	const { card, element, source, calls, enabled, button } = setup(resources, { ...provider, models: [{ id: 'available', contextWindow: 1_000_000 }, { id: 'local-alias', contextWindow: 128000, upstreamModel: 'available' }] });
	source.catalog = [discovered('available')];
	await card.initialize();
	element.querySelector<HTMLInputElement>('input[aria-label="Enable available"]')!.click();
	await nextTurn();
	assert.equal(enabled.has('available'), true);
	button('Delete model available').click();
	await nextTurn();
	assert.equal(enabled.has('available'), false);
	assert.deepEqual(calls.writes.at(-1)?.models, [{ id: 'local-alias', contextWindow: 128000, upstreamModel: 'available' }]);
	element.querySelector<HTMLInputElement>('input[aria-label="Enable available"]')!.click();
	button('Refresh models').click();
	await nextTurn();
	assert.equal(enabled.has('available'), true);
	assert.match((element.textContent ?? ''), /local-alias/);
	const rows = element.querySelectorAll('tbody > tr').length;
	source.failDiscovery = true;
	button('Refresh models').click();
	await nextTurn();
	assert.equal(element.querySelectorAll('tbody > tr').length, rows);
	assert.match((element.textContent ?? ''), /Endpoint unavailable/);
});

test('Provider manual models test without discovery and a failed deletion preserves the declaration', async () => {
	using resources = new DisposableStore();
	const { element, calls, source, button } = setup(resources, { ...provider, models: [{ id: 'manual', contextWindow: 128000 }] });
	button('Test models').click();
	await nextTurn();
	assert.equal(calls.discovery, 0);
	assert.deepEqual(calls.probes, ['manual']);
	source.failSave = true;
	button('Delete model manual').click();
	await nextTurn();
	assert.equal(element.querySelectorAll('tbody > tr').length, 1);
	assert.match((element.textContent ?? ''), /manual/);
	assert.match((element.textContent ?? ''), /Write rejected/);
});

test('Provider empty discovery stays distinct from a failed discovery and permits retry', async () => {
	using resources = new DisposableStore();
	const { element, source, calls, button, notifications } = setup(resources);
	button('Refresh models').click();
	await nextTurn();
	assert.match((element.textContent ?? ''), /returned no models/);
	assert.equal(notifications.model.getNotifications().length, 0);
	source.failDiscovery = true;
	button('Test models').click();
	await nextTurn();
	assert.deepEqual(calls.probes, []);
	assert.equal(button('Test models').disabled, false);
	assert.match((element.textContent ?? ''), /Endpoint unavailable/);
});

test('Disposing a provider form prevents its pending probe from announcing a late success', async () => {
	using resources = new DisposableStore();
	const { card, source, button, notifications } = setup(resources, { ...provider, models: [{ id: 'manual', contextWindow: 128000 }] });
	const probe = new DeferredPromise<{ type: 'passed'; }>();
	source.probe = probe.p;
	button('Test models').click();
	await nextTurn();
	assert.equal(button('Test models').disabled, true);
	card.dispose();
	await probe.complete({ type: 'passed' });
	await nextTurn();
	assert.equal(notifications.model.getNotifications().length, 0);
});

test('Provider deletion requires confirmation, reports failures and emits removal only after domain success', async () => {
	using resources = new DisposableStore();
	const { card, element, source, calls, button } = setup(resources);
	let removed = 0;
	resources.add(card.onDidDelete(() => removed++));
	button('Delete provider').click();
	await nextTurn();
	assert.deepEqual(calls.removals, []);
	assert.equal(removed, 0);
	source.confirmed = true;
	source.failRemove = true;
	button('Delete provider').click();
	await nextTurn();
	assert.equal(removed, 0);
	assert.match((element.textContent ?? ''), /Removal rejected/);
	assert.equal(button('Delete provider').disabled, false);
	source.failRemove = false;
	button('Delete provider').click();
	await nextTurn();
	assert.deepEqual(calls.removals, ['custom-test']);
	assert.equal(removed, 1);
});

test('Provider deletion waits for a credential save already started by blur', async () => {
	using resources = new DisposableStore();
	const { element, source, calls, button, models } = setup(resources);
	source.confirmed = true;
	const saved = new DeferredPromise<void>();
	const started = new DeferredPromise<void>();
	models.setModelProviderApiKey = async () => { await started.complete(); await saved.p; };
	const key = element.querySelector<HTMLInputElement>('input[type="password"]')!;
	key.value = 'test-key';
	key.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	key.dispatchEvent(new browserEnvironment.window.Event('blur'));
	await started.p;
	button('Delete provider').click();
	await nextTurn();
	assert.deepEqual(calls.removals, []);
	await saved.complete();
	await nextTurn();
	assert.deepEqual(calls.removals, ['custom-test']);
});

test('Provider tests wait for the shared credential write and leave the key out of the rendered text', async () => {
	using resources = new DisposableStore();
	const { element, calls, button, models } = setup(resources, { ...provider, models: [{ id: 'manual', contextWindow: 128000 }] });
	const save = new DeferredPromise<void>();
	const started = new DeferredPromise<void>();
	models.setModelProviderApiKey = async () => { await started.complete(); await save.p; };
	const key = element.querySelector<HTMLInputElement>('input[type="password"]')!;
	key.value = 'test-key';
	key.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	button('Test models').click();
	await started.p;
	assert.deepEqual(calls.probes, []);
	assert.doesNotMatch(element.textContent ?? '', /test-key/);
	await save.complete();
	await nextTurn();
	assert.equal(key.value, '••••••••');
	assert.deepEqual(calls.probes, ['manual']);
});
