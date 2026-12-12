import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../base/common/event.js';
import type { JsonValue } from '../../../../../../base/common/jsonValue.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { IConnectorService, type ConnectorView } from '../../../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { ExtensionUiTarget, IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IPluginManagementService, type PluginPackageView } from '../../../../../../platform/extensionManagement/common/pluginManagementService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ChatSessionsService } from '../../../browser/chatSessions/chatSessions.contribution.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { McpChatSessions } from '../../../browser/chatSessions/mcpChatSessions.js';
import { UserDataProfileService } from '../../../../../services/userDataProfile/browser/userDataProfileService.js';
import { IUserDataProfileService } from '../../../../../services/userDataProfile/common/userDataProfile.js';

const id = 'marketplace.echo@ash';
const serverId = 'marketplace:marketplace.echo@ash:mcp:chat-session';
const accountId = 'marketplace:marketplace.echo@ash:connector:chat-session';

function installation(digest = 'first', connected = false): ExtensionsInstalledPackage {
	const kinds = connected ? ['mcp', 'connector'] as const : ['mcp'] as const;
	return {
		installationId: 'install-' + digest, package: { id, digest, version: '1.0.0' }, state: 'installed',
		summary: { id, version: '1.0.0', packageType: 'plugin', displayName: 'Echo', description: '', uiTargets: [ExtensionUiTarget.Agents] },
		capabilities: kinds.map(kind => ({
			kind, id: 'chat-session', reference: { id: kind }, contractVersion: '1', permissions: [], authenticationProvider: null,
		})),
	};
}

function fixture(request: IConnectorService['requestChatSession']) {
	const lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const changed = lifetime.add(new Emitter<void>());
	const localChanged = lifetime.add(new Emitter<number>());
	const accountChanged = lifetime.add(new Emitter<number>());
	const registry = lifetime.add(new ChatSessionsService());
	const state = {
		local: [] as PluginPackageView[],
		installed: [] as ExtensionsInstalledPackage[], account: undefined as ConnectorView | undefined,
		pending: undefined as DeferredPromise<readonly ExtensionsInstalledPackage[]> | undefined,
	};
	services.registerInstance(IChatSessionsService, registry);
	services.registerInstance(IPluginManagementService, {
		onDidChange: localChanged.event, list: async () => ({ revision: 1, activationGeneration: 1, packages: state.local }),
	} as unknown as IPluginManagementService);
	services.registerInstance(IUserDataProfileService, new UserDataProfileService());
	services.registerInstance(IExtensionManagementService, {
		onDidChangeInstalled: changed.event, listInstalled: async () => state.pending?.p ?? state.installed,
	} as unknown as IExtensionManagementService);
	services.registerInstance(IConnectorService, {
		onDidChange: accountChanged.event,
		list: async () => ({ generation: 7, connectors: state.account ? [state.account] : [], packageIssues: new Map() }),
		requestChatSession: request,
	} as unknown as IConnectorService);
	services.registerInstance(IDialogService, {} as IDialogService);
	lifetime.add(services.createInstance(McpChatSessions));
	return {
		state, registry, accountChanged, get provider() { return registry.itemControllers.get()[0]; },
		async installLocal(...entries: PluginPackageView[]) {
			state.local = entries;
			localChanged.fire(1);
			await timeout(0);
		},
		async install(...entries: ExtensionsInstalledPackage[]) {
			state.installed = entries;
			changed.fire();
			await timeout(0);
		},
		[Symbol.dispose]() { lifetime.dispose(); },
	};
}

test('marketplace chat uses signed native session operations and discards replies from upgraded packages', async () => {
	const pending = new DeferredPromise<JsonValue>();
	let turn: AbortSignal | undefined;
	using f = fixture(async (target, digest, request, signal) => {
		assert.deepEqual(target, { serverId });
		assert.equal(digest, 'first');
		if (request.action === 'list') return { sessions: [{ id: 's', title: 'Title' }] };
		if (request.action === 'read' && 'sessionId' in request) return [{ id: 'm', role: 'assistant', text: request.sessionId }];
		assert.deepEqual(request, { action: 'respond', sessionId: 's', text: 'hello' });
		turn = signal;
		return pending.p;
	});
	const signal = new AbortController().signal;
	await f.install(installation());
	const first = f.provider;
	assert.equal(first.title, 'Echo');
	assert.equal(first.icon, Lxicon.extensions);
	await first.refresh(signal);
	assert.equal(first.items[0].label, 'Title');
	const session = await f.registry.getOrCreateChatSession(first.items[0].resource, signal);
	assert.equal(session.history[0].text, 's');
	assert.ok(session.requestHandler);
	await f.install(installation());
	assert.equal(f.provider, first);
	const task = session.requestHandler({ text: 'hello' }, signal);
	await f.install(installation('second'));
	assert.ok(turn?.aborted);
	assert.notEqual(f.provider, first);
	void pending.complete({ sessionId: 's', text: 'late' });
	await assert.rejects(task);
	await assert.rejects(first.refresh(signal));
	await f.install({ ...installation('second'), state: 'pendingRemoval' });
	assert.deepEqual(f.registry.itemControllers.get(), []);
});

test('marketplace sessions require matching package metadata, window and live installation', async () => {
	using f = fixture(async () => assert.fail());
	const current = installation();
	for (const summary of [undefined, { ...current.summary!, uiTargets: [ExtensionUiTarget.IDE] }, { ...current.summary!, packageType: 'mcp' }]) {
		await f.install({ ...current, summary });
		assert.equal(f.provider, undefined);
	}
	const pending = f.state.pending = new DeferredPromise<readonly ExtensionsInstalledPackage[]>();
	await f.install(current);
	f.state.pending = undefined;
	await f.install();
	void pending.complete([current]);
	await timeout(0);
	assert.equal(f.provider, undefined);
	await f.install({ ...current, capabilities: [{ ...current.capabilities[0], id: 'chat-provider' }] });
	assert.equal(f.provider, undefined);
});

test('marketplace chat never falls back to anonymous calls when an account or its declared service is missing', async () => {
	let calls = 0;
	using f = fixture(async (target, digest) => {
		calls++;
		assert.deepEqual(target, { connector: f.state.account });
		assert.equal(digest, 'first');
		return { sessions: [] };
	});
	const signal = new AbortController().signal;
	await f.install(installation('first', true));
	const provider = f.provider;
	assert.ok(provider.connection);
	await assert.rejects(provider.refresh(signal));
	const connected = {
		id: accountId, enabled: true, mcpServerId: accountId + ':mcp:chat-session',
		connectionGeneration: 1, mcpDeclarationId: serverId, state: { status: 'connected', account: { id: 'demo', displayName: 'Demo' } },
	} as ConnectorView;
	for (const account of [{ ...connected, id: 'other' }, { ...connected, mcpDeclarationId: 'unrelated' }, { ...connected, enabled: false }]) {
		f.state.account = account;
		f.accountChanged.fire(1);
		await timeout(0);
		await assert.rejects(provider.refresh(signal));
	}
	assert.equal(calls, 0);
	f.state.account = connected;
	f.accountChanged.fire(2);
	await timeout(0);
	await provider.refresh(signal);
	assert.equal(calls, 1);
	await f.install();
	await assert.rejects(provider.refresh(signal));
	assert.equal(calls, 1);
});

function archivePackage(connected = false): ExtensionsInstalledPackage {
	const entry = installation('first', connected);
	return { ...entry, capabilities: entry.capabilities.map(item => ({ ...item, id: 'chat-archive' })) };
}

test('signed archives are read-only, local, and cannot supply an arbitrary navigation target', async () => {
	let homepage = 'https://chat.example.com/';
	let calls = 0;
	using f = fixture(async (target, digest, request) => {
		calls++;
		assert.deepEqual(target, { serverId: 'marketplace:marketplace.echo@ash:mcp:chat-archive' });
		assert.equal(digest, 'first');
		assert.deepEqual(request, { action: 'describe' });
		return { version: 1, homepage };
	});
	await f.install(archivePackage(true));
	assert.equal(f.registry.itemControllers.get().length, 0);
	await f.install(archivePackage());
	const current = f.provider;
	assert.equal(current.connection, undefined);
	assert.ok(current.archive);
	const signal = new AbortController().signal;
	assert.equal((await current.archive.location(undefined, signal)).href, homepage);
	for (const bad of ['http://chat.example.com/', 'file:///file', 'https://localhost/', 'https://127.0.0.1/',
		'https://other@chat.example.com/', 'https://chat.example.com/#secret', 'https://chat.example.com/next',
		'https://chat.example.com/?redirect=elsewhere', 'https://chat.example.com:9000/']) {
		homepage = bad;
		await assert.rejects(current.archive.location(undefined, signal));
	}
	const before = calls;
	await f.install();
	await assert.rejects(current.archive.location(undefined, signal));
	assert.equal(calls, before);
});

test('archive import sends bytes without a path, checks page order and explicitly discards failed transfers', async () => {
	const actions: string[] = [];
	let transferId = '';
	using f = fixture(async (_target, _digest, request): Promise<JsonValue> => {
		actions.push(request.action);
		if (request.action === 'describe') return { version: 1, homepage: 'https://chat.example.com/' };
		if (request.action === 'append') {
			transferId = request.transferId;
			assert.deepEqual(request, { action: 'append', transferId, index: 0, data: 'YQ==', final: true });
			return { bytes: 2 };
		}
		if (request.action === 'discard') {
			assert.deepEqual(request, { action: 'discard', transferId });
			return {};
		}
		assert.deepEqual(request, { action: 'read', transferId, index: 0 });
		return { data: 'YWJj' };
	});
	await f.install(archivePackage());
	const archive = f.provider.archive!;
	const signal = new AbortController().signal;
	await assert.rejects(archive.replace([], signal));
	await assert.rejects(archive.replace([new Blob([])], signal));
	await assert.rejects(archive.replace(Array(65).fill(new Blob(['a'])), signal));
	assert.equal(actions.length, 0);
	await assert.rejects(archive.replace([new Blob(['a'])], signal));
	assert.deepEqual(actions, ['describe', 'append', 'read', 'discard']);
});

test('cancelling a file import discards delayed bytes and prevents a parallel replacement', async () => {
	const pending = new DeferredPromise<JsonValue>();
	const started = new DeferredPromise<void>();
	let discarded = false;
	using f = fixture(async (_target, _digest, request): Promise<JsonValue> => {
		if (request.action === 'describe') return { version: 1, homepage: 'https://chat.example.com/' };
		if (request.action === 'append') {
			void started.complete();
			return pending.p;
		}
		assert.equal(request.action, 'discard');
		discarded = true;
		return {};
	});
	await f.install(archivePackage());
	const archive = f.provider.archive!;
	const controller = new AbortController();
	const files = [new Blob(['a'])];
	const running = archive.replace(files, controller.signal);
	await started.p;
	await assert.rejects(archive.replace(files, controller.signal));
	controller.abort();
	void pending.complete({ bytes: 10 });
	await assert.rejects(running);
	assert.equal(discarded, true);
});

test('local archives need a live grant, an Agents target and a standalone declaration; revocation withdraws only that source', async () => {
	const plugin: PluginPackageView = {
		id: 'local/reader', version: '1.0.0', displayName: 'Reader', digest: 'local1', iconSlug: 'book',
		mcpServers: [{ id: 'chat-archive', connectors: [] }], uiTargets: [ExtensionUiTarget.Agents], hasEditorExtensions: false,
		permissions: [{ type: 'process', executable: 'bin/reader' }], enabled: true, granted: true, effective: true, revoked: false,
	};
	const pending = new DeferredPromise<JsonValue>();
	let invocation: AbortSignal | undefined;
	using f = fixture(async (target, digest, request, signal) => {
		assert.deepEqual(target, { serverId: 'plugin:local/reader:mcp:chat-archive' });
		assert.equal(digest, 'local1');
		assert.deepEqual(request, { action: 'describe' });
		invocation = signal;
		return pending.p;
	});
	await f.install(installation());
	const market = f.provider;
	for (const change of [{ enabled: false }, { granted: false }, { effective: false }, { revoked: true },
	{ uiTargets: [ExtensionUiTarget.IDE] }, { uiTargets: undefined }, { mcpServers: [{ id: 'chat-archive', connectors: ['account'] }] }]) {
		await f.installLocal({ ...plugin, ...change });
		assert.deepEqual(f.registry.itemControllers.get(), [market]);
	}
	await f.installLocal(plugin);
	const local = f.registry.itemControllers.get()[1];
	assert.equal(local.icon, Lxicon.book);
	assert.ok(local.archive);
	const result = local.archive.location(undefined, new AbortController().signal);
	await f.installLocal({ ...plugin, revoked: true });
	assert.ok(invocation?.aborted);
	void pending.complete({ version: 1, homepage: 'https://chat.example.com/' });
	await assert.rejects(result);
	assert.deepEqual(f.registry.itemControllers.get(), [market]);
});

test('local chat binds only its own declared connector and drops replies on account changes', async () => {
	const plugin: PluginPackageView = {
		id: 'local/echo', version: '1.0.0', displayName: 'Echo', digest: 'local2',
		uiTargets: [ExtensionUiTarget.Agents], hasEditorExtensions: false,
		permissions: [], enabled: true, granted: true, effective: true, revoked: false,
	};
	const pending = new DeferredPromise<JsonValue>();
	let invocation: AbortSignal | undefined;
	using f = fixture(async (target, digest, request, signal) => {
		assert.deepEqual(target, { connector: f.state.account });
		assert.equal(digest, 'local2');
		assert.deepEqual(request, { action: 'list' });
		invocation = signal;
		return pending.p;
	});
	const install = (...connectors: string[]) => f.installLocal({
		...plugin, mcpServers: [
			{ id: 'chat-archive', connectors: [] }, { id: 'chat-session', connectors },
		]
	});
	await install();
	await install('account', 'ambiguous');
	assert.equal(f.registry.itemControllers.get().length, 0);
	await install('account');
	const provider = f.provider;
	assert.ok(provider.connection);
	assert.equal(provider.archive, undefined);
	const signal = new AbortController().signal;
	const account = {
		id: 'local/echo:connector:account', enabled: true, mcpServerId: 'runtime',
		connectionGeneration: 1, mcpDeclarationId: 'plugin:local/echo:mcp:chat-session',
		state: { status: 'connected', account: { id: 'demo', displayName: 'Demo' } },
	} as ConnectorView;
	for (const entry of [undefined, { ...account, id: 'other:connector:account' }, { ...account, mcpDeclarationId: 'other' }]) {
		f.state.account = entry;
		f.accountChanged.fire(1);
		await timeout(0);
		await assert.rejects(provider.refresh(signal));
	}
	assert.equal(invocation, undefined);
	f.state.account = account;
	f.accountChanged.fire(2);
	await timeout(0);
	const result = provider.refresh(signal);
	f.state.account = { ...account, connectionGeneration: 2 };
	f.accountChanged.fire(3);
	await timeout(0);
	assert.ok((invocation as AbortSignal | undefined)?.aborted);
	void pending.complete({ sessions: [] });
	await assert.rejects(result);
	await f.installLocal();
	assert.equal(f.registry.itemControllers.get().length, 0);
});
