import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { createAppServerExtensionManagementApi } from '../../browser/extensionManagementApi.js';

test('Managed package transfers can finish provisioning without extending ordinary catalog reads', async () => {
	const calls: unknown[] = [];
	const connection = {
		request: async (definition: { method: string; }, _params: unknown, options: unknown) => { calls.push([definition.method, options]); },
	} as unknown as AppServerProtocolClient;
	const api = createAppServerExtensionManagementApi(connection);
	const release = { packageId: 'ash.pdf@ash', version: '0.4.0' };
	await api.download(release);
	await api.install(release);
	await api.update({ installationId: 'pdf', version: release.version });
	await api.listInstalled();
	await api.builtInProviders();
	await api.editorExtensions();
	await api.toolDetails({ id: 'pdf', tool: 'make_searchable' });
	await api.get(release);
	assert.deepEqual(calls, [
		['extensions/download', { timeoutMs: 660_000 }],
		['extensions/install', { timeoutMs: 660_000 }],
		['extensions/update', { timeoutMs: 660_000 }],
		['extensions/listInstalled', { timeoutMs: 660_000, timeoutBehavior: 'rejectRequest' }],
		['extensions/builtInProviders', { timeoutMs: 660_000, timeoutBehavior: 'rejectRequest' }],
		['extensions/editorExtensions', { timeoutMs: 660_000, timeoutBehavior: 'rejectRequest' }],
		['extensions/toolDetails', { timeoutMs: 660_000, timeoutBehavior: 'rejectRequest' }],
		['extensions/get', { timeoutBehavior: 'rejectRequest' }],
	]);
});

test('Extensions filtered search requires an advertised search contract before sending a request', async () => {
	const calls: unknown[] = [];
	const contracts: Record<string, { version: number; }> = {};
	const connection = {
		capabilities: { contracts },
		request: async (definition: { method: string; }, params: unknown) => { calls.push([definition.method, params]); return { packages: [] }; },
	} as unknown as AppServerProtocolClient;
	const api = createAppServerExtensionManagementApi(connection);
	const params = { query: '', packageType: null, limit: 20, capabilityKind: 'executable' as const, languageId: 'typescriptreact' };
	await assert.rejects(api.search(params), /does not support Extensions capability and language filters/);
	assert.deepEqual(calls, []);
	await api.search({ ...params, capabilityKind: null, languageId: null });
	contracts.extensionsSearch = { version: 1 };
	assert.deepEqual(await api.search(params), { packages: [] });
	assert.deepEqual(calls, [
		['extensions/search', { ...params, capabilityKind: null, languageId: null }],
		['extensions/search', params],
	]);
});


test('installed lookup sends one source-qualified batch and stays local with older servers', async () => {
	const calls: unknown[] = [];
	const contracts: Record<string, { version: number; }> = {};
	const result = { packages: [], unavailableSources: [] };
	const connection = {
		capabilities: { contracts },
		request: async (definition: { method: string; }, params: unknown) => { calls.push([definition.method, params]); return result; },
	} as unknown as AppServerProtocolClient;
	const api = createAppServerExtensionManagementApi(connection);
	const params = { packageIds: ['ash.github@ash', 'ash.github@team', 'ash.code-review@ash'] };
	assert.deepEqual(await api.lookup(params), result);
	assert.deepEqual(calls, []);
	contracts.extensionsLookup = { version: 1 };
	assert.deepEqual(await api.lookup(params), result);
	assert.deepEqual(calls, [['extensions/lookup', params]]);
});

test('Extension tool detection requires its capability and requests the current App Server only', async () => {
	const calls: unknown[] = [];
	const contracts: Record<string, { version: number; }> = {};
	const environment = { platform: 'linux', executables: ['python3'] };
	const connection = { capabilities: { contracts }, request: async (definition: { method: string; }, params: unknown) => { calls.push([definition.method, params]); return environment; } } as unknown as AppServerProtocolClient;
	const api = createAppServerExtensionManagementApi(connection);
	assert.deepEqual(await api.recommendationEnvironment(), { platform: 'other', executables: [] });
	assert.deepEqual(calls, []);
	contracts.extensionRecommendations = { version: 1 };
	assert.deepEqual(await api.recommendationEnvironment(), environment);
	assert.deepEqual(calls, [['extensions/recommendations/environment', {}]]);
});
