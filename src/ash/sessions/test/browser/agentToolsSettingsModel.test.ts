import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import type { AgentTool, AgentToolManager } from '../../../platform/agentHost/common/appServerApi.js';
import type { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import type { ISessionProviderScope, ISessionProviderScopeService } from '../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { AgentToolsSettingsModel } from '../../contrib/preferences/browser/agentToolsSettingsModel.js';

const python: AgentTool = { runtime: 'python', version: '3.13', state: 'missing', installedVersion: null, downloadBytes: 1048576, installedBytes: 0, sources: ['https://github.com/chogng/ash-agent-tools/releases/tag/v0.1.3'] };

function host(providerId: string, agentTools: AgentToolManager): ISessionProviderScope {
	return { providerId, assertCurrent() { }, services: { host: { appServer: { agentTools, connectionGeneration: 1, onConnectionState: Event.None } } } } as unknown as ISessionProviderScope;
}

function rows(model: AgentToolsSettingsModel) {
	const list = model.fields.find(f => f.kind === 'list');
	assert.ok(list?.kind === 'list');
	return list.rows;
}

test('Agent tools use explicit mutations and expose diagnostics and repair on the selected host', async () => {
	const updates: string[] = [];
	let reads = 0;
	const scope = host('test', {
		list: async () => { reads++; return [python]; },
		update: async (runtime, operation) => {
			assert.equal(runtime, 'python');
			updates.push(operation);
			return [{ ...python, state: operation === 'check' ? 'damaged' : operation === 'disable' ? 'disabled' : 'ready', installedVersion: '3.13', installedBytes: 2097152 }];
		},
	});
	const scopes = { getScope: () => scope, onDidChange: Event.None, onDidChangeScopes: Event.None } as ISessionProviderScopeService;
	const confirmations: string[] = [];
	using model = new AgentToolsSettingsModel(scopes, { confirm: async ({ detail }: { detail: string; }) => { confirmations.push(detail); return { confirmed: true }; } } as unknown as IDialogService);
	assert.equal(reads, 0);
	model.setVisible(true);
	await Promise.resolve();
	assert.equal(reads, 1);
	assert.deepEqual(updates, []);
	assert.match(rows(model)[0].description!, /1 MiB/u);
	assert.equal(rows(model)[0].actions.length, 1);
	await rows(model)[0].actions[0].run();
	assert.ok(python.sources.every(source => confirmations[0].includes(source)) && confirmations[0].includes('1 MiB'));
	assert.match(rows(model)[0].description!, /2 MiB/u);
	for (const index of [1, 1, 0, 0]) await rows(model)[0].actions[index].run();
	assert.deepEqual(updates, ['repair', 'disable', 'enable', 'check', 'repair']);
	assert.equal(confirmations.length, 2);
});

test('Bundled tools expose diagnostics and opt-out without requiring a download', async () => {
	const scope = host('test', { list: async () => [{ ...python, state: 'bundled' }], update: async () => [] });
	const scopes = { getScope: () => scope, onDidChange: Event.None, onDidChangeScopes: Event.None } as ISessionProviderScopeService;
	using model = new AgentToolsSettingsModel(scopes, {} as IDialogService);
	model.setVisible(true);
	await Promise.resolve();
	assert.deepEqual(rows(model)[0].actions.map(action => action.label), ['Check', 'Disable', 'Reinstall']);
	assert.doesNotMatch(rows(model)[0].description!, /download/iu);
});

test('A host switch invalidates pending confirmations, stale actions and late list results', async () => {
	using changed = new Emitter<void>();
	const confirm = new DeferredPromise<{ confirmed: boolean; }>();
	const late = new DeferredPromise<readonly AgentTool[]>();
	let updates = 0;
	const update = async () => { updates++; return []; };
	let selected = host('first', { list: async () => [python], update });
	const scopes = { getScope: () => selected, onDidChange: changed.event, onDidChangeScopes: Event.None } as ISessionProviderScopeService;
	using model = new AgentToolsSettingsModel(scopes, { confirm: () => confirm.p } as unknown as IDialogService);
	model.setVisible(true);
	await Promise.resolve();
	const stale = rows(model)[0].actions[0];
	const installing = stale.run();
	selected = host('second', { list: () => late.p, update });
	changed.fire();
	selected = host('third', { list: async () => [{ ...python, runtime: 'node', state: 'unsupported' }], update });
	changed.fire();
	await confirm.complete({ confirmed: true });
	await installing;
	await late.complete([python]);
	await stale.run();
	assert.equal(updates, 0);
	assert.equal(rows(model)[0].id, 'node');
	assert.equal(rows(model)[0].actions.length, 0);
	model.setVisible(false);
	assert.equal(rows(model).length, 0);
});
