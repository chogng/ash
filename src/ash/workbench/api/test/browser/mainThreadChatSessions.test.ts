import { TestConfigurationService } from '../../../services/configuration/test/common/testServices.js';
import { createDisconnectedAgentHostInputCompletionService } from '../../../../platform/agentHost/browser/appServerAgentService.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../../base/common/event.js';
import { IConnectorService, type ConnectorView } from '../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { IExtensionHostApi, type ExtensionHostFleetSnapshot, type JsonValue } from '../../../../platform/extensions/common/extensionHostApi.js';
import { IExtensionService } from '../../../services/extensions/common/extensionService.js';
import { IChatSessionsService } from '../../../contrib/chat/common/chatSessionsService.js';
import { ContributedChatSessionUri } from '../../../contrib/chat/common/model/chatUri.js';
import { ChatSessionsService } from '../../../contrib/chat/browser/chatSessions/chatSessions.contribution.js';
import { MainThreadChatSessions } from '../../browser/mainThreadChatSessions.js';

const source = { extensionId: 'acme/echo:extension', incarnation: 1, activationGeneration: 2 };
const registrationId = 'chat.session.1.echo';
const controller = () => new AbortController();

function fixture(invoke: (data: Record<string, JsonValue>, signal: AbortSignal) => Promise<JsonValue>, options?: {
	connectors: IConnectorService;
	dialogs: IDialogService;
	sourceKind?: string;
}) {
	const lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	if (options) {
		services.registerInstance(IConnectorService, options.connectors);
		services.registerInstance(IDialogService, options.dialogs);
	}
	services.registerInstance(IExtensionService, {
		getExtensionPointContributions: (name: string) => name === 'chatSessions' ? [{
			description: { id: 'example.echo', sourceKind: options?.sourceKind ?? 'plugin', runtimeBinding: { runtimeId: source.extensionId, packageDigest: 'expected' } },
			value: [{ id: 'echo', displayName: 'Echo', icon: '$(file)', connector: options && 'account' }],
		}] : [],
	} as unknown as IExtensionService);
	services.registerInstance(IExtensionHostApi, {
		invoke: async (request, signal) => {
			assert.equal(request.operation, 'receiveData');
			return invoke((request.payload as { data: Record<string, JsonValue>; }).data, signal);
		},
	} as IExtensionHostApi);
	const registry = lifetime.add(new ChatSessionsService(createDisconnectedAgentHostInputCompletionService(), lifetime.add(new TestConfigurationService())));
	services.registerInstance(IChatSessionsService, registry);
	const adapter = lifetime.add(services.createInstance(MainThreadChatSessions, 5000));
	const update = (handle = registrationId, digest = 'expected', incarnation = source.incarnation) => adapter.update({
		generation: 1, extensions: [{
			id: source.extensionId, packageDigest: digest, lifecycle: 'ready', incarnation, activationGeneration: source.activationGeneration,
			registrations: [{ kind: 'dataChannel', channelId: 'chat.sessions.v1', registrationId: handle }],
		}],
	} as unknown as ExtensionHostFleetSnapshot);
	update();
	const provider = registry.itemControllers.get()[0]!;
	const read = (id: string, signal: AbortSignal) => registry.getOrCreateChatSession(ContributedChatSessionUri.forSession(provider.chatSessionType, id), signal);
	return { adapter, registry, update, provider, read, [Symbol.dispose]: () => lifetime.dispose() };
}

test('the main thread requires the workbench chat sessions service', () => {
	using services = new InstantiationService();
	services.registerInstance(IExtensionHostApi, {} as IExtensionHostApi);
	services.registerInstance(IExtensionService, {} as IExtensionService);
	assert.throws(() => services.createInstance(MainThreadChatSessions, 5000), /chatSessionsService/);
});

test('session declarations must match the current digest, handle and lifetime', async () => {
	let invocation: AbortSignal | undefined;
	const content = new DeferredPromise<JsonValue>();
	using f = fixture(async (_, signal) => { invocation = signal; return content.p; });
	assert.equal(f.provider.title, 'Echo');
	f.update();
	assert.equal(f.registry.itemControllers.get()[0], f.provider);
	let changes = 0;
	using listener = f.provider.onDidChangeChatSessionItems(() => changes++);
	const event = { method: 'chatSessionsChanged', registrationId };
	f.adapter.handleEvent(event, source);
	assert.equal(changes, 1);
	const read = f.read('s', controller().signal);
	f.update('chat.session.2.echo');
	assert.ok(invocation?.aborted);
	assert.notEqual(f.registry.itemControllers.get()[0], f.provider);
	assert.throws(() => f.adapter.handleEvent(event, source));
	void content.complete([]);
	await assert.rejects(read);
	f.update(registrationId, 'other');
	assert.equal(f.registry.itemControllers.get().length, 0);
	f.update('chat.session.1.undeclared');
	assert.equal(f.registry.itemControllers.get().length, 0);
});

test('session streams are scoped to the active request and cannot resume after cancellation', async () => {
	const result = new DeferredPromise<JsonValue>();
	let requestId: JsonValue = null;
	using f = fixture(async data => { requestId = data.requestId!; return result.p; });
	const task = controller();
	const session = await f.registry.getOrCreateChatSession(ContributedChatSessionUri.forDraft(f.provider.chatSessionType, 'new'), task.signal);
	assert.ok(session.requestHandler);
	const pending = session.requestHandler({ text: 'Hello' }, task.signal);
	const event = { method: 'chatSessionProgress', requestId, registrationId, delta: 'Hello' };
	assert.throws(() => f.adapter.handleEvent(event, { ...source, incarnation: 2 }));
	assert.throws(() => f.adapter.handleEvent(event, { ...source, activationGeneration: 3 }));
	assert.throws(() => f.adapter.handleEvent({ ...event, requestId: 'wrong' }, source));
	assert.throws(() => f.adapter.handleEvent({ ...event, delta: 'x'.repeat(65537) }, source));
	f.adapter.handleEvent(event, source);
	f.adapter.handleEvent({ ...event, delta: ' ' }, source);
	task.abort();
	assert.throws(() => f.adapter.handleEvent(event, source));
	void result.complete({ sessionId: 's' });
	await assert.rejects(pending);
	assert.throws(() => f.adapter.handleEvent(event, source));
	assert.equal(session.history.at(-1)?.text, 'Hello ');
});

test('rejects duplicate session identities, dangling project references, invalid roles and redirected replies', async () => {
	const item = { id: 's', title: 'Session' };
	let response: JsonValue = { sessions: [item, item], models: [], projects: [] };
	using f = fixture(async () => response);
	const signal = controller().signal;
	await assert.rejects(f.provider.refresh(signal));
	response = { sessions: [{ ...item, projectId: 'unknown' }], models: [], projects: [] };
	await assert.rejects(f.provider.refresh(signal));
	response = [{ id: 'm', role: 'system', text: 'x' }];
	await assert.rejects(f.read('s', signal));
	response = [];
	const session = await f.read('s', signal);
	response = { sessionId: 'other' };
	assert.ok(session.requestHandler);
	await assert.rejects(session.requestHandler({ text: 'hello' }, signal));
});

test('a connector declaration requires a local plugin identity, even for an otherwise matching runtime', () => {
	using f = fixture(async () => null, { connectors: {} as IConnectorService, dialogs: {} as IDialogService, sourceKind: 'marketplace' });
	assert.deepEqual(f.registry.itemControllers.get(), []);
});

test('connected sessions require consent, bind a single operation and retire late results on account change', async () => {
	using changed = new Emitter<number>();
	const pending = new DeferredPromise<JsonValue>();
	let connector = {
		id: 'acme/echo:connector:account', displayName: 'Example', enabled: true, state: { status: 'disconnected' },
		mcpServerId: 'demo', canConnectOAuth: true, connectionGeneration: 1,
	} as ConnectorView;
	let consent = false;
	let signal: AbortSignal | undefined;
	let calls = 0;
	let invoked = 0;
	const connectors: IConnectorService = {
		_serviceBrand: undefined,
		onDidChange: changed.event,
		list: async () => ({ generation: 4, packageIssues: new Map(), connectors: [connector] }),
		connectOAuth: async (target, generation) => {
			assert.equal(target, connector);
			assert.equal(generation, 4);
			assert.ok(consent);
			connector = { ...connector, state: { status: 'connected', account: { id: 'a', displayName: 'One' } } };
			changed.fire(5);
		},
		requestChatSession: async (target, digest, request, caller) => {
			assert.deepEqual(target, { connector });
			assert.equal(digest, 'expected');
			signal = caller;
			if (++calls === 1) {
				assert.deepEqual(request, { action: 'list' });
				return { sessions: [] };
			}
			assert.deepEqual(request, { action: 'read', sessionId: 's' });
			return pending.p;
		},
		connectApiToken: () => assert.fail(),
		setEnabled: () => assert.fail(),
		refreshOAuth: () => assert.fail(),
		revokeOAuth: () => assert.fail(),
	};
	const dialogs = { prompt: async () => ({ result: consent ? 'oauth' : undefined }) } as unknown as IDialogService;
	using f = fixture(async (data): Promise<JsonValue> => {
		invoked++;
		const connection = data.connection as Record<string, string>;
		assert.deepEqual(Object.keys(connection).sort(), ['id', 'requestId', 'scope']);
		assert.equal(connection.id, 'account');
		assert.equal(connection.scope, f.provider.connection!.scope.get());
		const event = { method: 'chatSessionRequest', registrationId, requestId: connection.requestId };
		assert.throws(() => f.adapter.handleEvent({ ...event, method: 'chatSessionRequest', action: 'respond' }, source));
		assert.throws(() => f.adapter.handleEvent(event, { ...source, incarnation: 2 }));
		const result = f.adapter.handleEvent(event, source)!;
		assert.throws(() => f.adapter.handleEvent(event, source));
		return result;
	}, { connectors, dialogs });
	const connection = f.provider.connection!;
	const caller = controller().signal;
	assert.equal(await connection.connect(), false);
	await assert.rejects(f.provider.refresh(caller));
	assert.equal(invoked, 0);
	consent = true;
	const first = connection.connect();
	assert.equal(connection.connect(), first);
	assert.ok(await first);
	const scope = connection.scope.get();
	assert.ok(scope);
	await f.provider.refresh(caller);
	assert.deepEqual(f.provider.catalog.get(), { projects: [], models: [], items: [] });
	const read = assert.rejects(f.read('s', caller));
	changed.fire(6);
	await timeout(0);
	assert.equal(connection.scope.get(), scope);
	assert.equal(signal?.aborted, false);
	connector = { ...connector, state: { status: 'connected', account: { id: 'b', displayName: 'Two' } } };
	changed.fire(7);
	await timeout(0);
	assert.notEqual(connection.scope.get(), scope);
	assert.equal(signal?.aborted, true);
	void pending.complete([]);
	await read;
	const previous = connection.scope.get();
	connector = { ...connector, connectionGeneration: 2 };
	changed.fire(8);
	await timeout(0);
	assert.notEqual(connection.scope.get(), previous);
	connector = { ...connector, enabled: false };
	changed.fire(9);
	await timeout(0);
	assert.equal(connection.scope.get(), undefined);
	await assert.rejects(f.read('s', caller));
	assert.equal(calls, 2);
	assert.equal(invoked, 2);
});
