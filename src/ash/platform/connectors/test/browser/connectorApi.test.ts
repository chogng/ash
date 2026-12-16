import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { test } from 'mocha';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { AppServerRemoteError } from '../../../agentHost/common/appServerError.js';
import { createAppServerConnectorApi, type BrowserConnectorHostServices } from '../../browser/connectorApi.js';
import type { DocumentProviderRequest } from '../../common/connectorService.js';

const serverId = 'marketplace:ash.sheets@ash:mcp:excel';

test('discovery waits for a cold document runtime before sending a single request', async () => {
	mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
	try {
		let calls = 0;
		const connection = {
			request: async ({ method }: { method: string; }) => {
				if (method === 'mcp/server/status') {
					return { servers: Date.now() < 15_000 ? [] : [{ id: serverId, state: { status: 'connected' }, catalogGeneration: 1 }] };
				}
				assert.equal(method, 'mcp/chatProvider');
				calls++;
				return { outputJson: '{"kind":"provider"}' };
			},
		} as unknown as AppServerProtocolClient;
		const api = createAppServerConnectorApi(connection, {} as BrowserConnectorHostServices);
		const result = api.requestChatSession(serverId, { request: { action: 'describe' }, packageDigest: 'digest' }, new AbortController().signal);
		while (Date.now() < 30_000 && !calls) {
			await setImmediate();
			mock.timers.tick(500);
		}
		assert.equal(await result, '{"kind":"provider"}');
		assert.equal(calls, 1);
	} finally {
		mock.timers.reset();
	}
});

function fixture(generation: number, failAgain = false) {
	const generations: number[] = [];
	const failure = new AppServerRemoteError(-32090, 'Runtime unavailable', { kind: 'McpRuntimeUnavailable' });
	const connection = {
		request: async ({ method }: { method: string; }, params: { catalogGeneration: number; inputJson: string; }) => {
			if (method === 'mcp/server/status') {
				return { servers: [{ id: serverId, state: { status: 'connected' }, catalogGeneration: generations.length ? generation : 1 }] };
			}
			assert.equal(method, 'mcp/chatProvider');
			assert.equal(JSON.parse(params.inputJson).packageDigest, 'signed-package');
			generations.push(params.catalogGeneration);
			if (generations.length === 1 || failAgain) throw failure;
			return { outputJson: '{"kind":"document"}' };
		},
	} as unknown as AppServerProtocolClient;
	const api = createAppServerConnectorApi(connection, {} as BrowserConnectorHostServices);
	const send = (request: DocumentProviderRequest) => api.requestChatSession(serverId, { request, packageDigest: 'signed-package' }, new AbortController().signal);
	return { generations, send, failure };
}

test('document discovery and connection can finish when another installation replaces the MCP catalog', async () => {
	for (const action of ['describe', 'connect'] as const) {
		const { send, generations } = fixture(2);
		assert.equal(await send({ action }), '{"kind":"document"}');
		assert.deepEqual(generations, [1, 2]);
	}
});

test('provider setup retries only once and only on a changed catalog', async () => {
	for (const generation of [1, 2]) {
		const { send, generations, failure } = fixture(generation, true);
		await assert.rejects(send({ action: 'connect' }), error => error === failure);
		assert.deepEqual(generations, generation === 1 ? [1] : [1, 2]);
	}
});

test('a changed catalog never replays an operation bound to the previous document handle', async () => {
	const id = 'a'.repeat(64);
	const bound: DocumentProviderRequest[] = [
		{ action: 'bind', id, sessionId: 'session', threadId: 'thread' },
		{ action: 'disconnect', id },
	];
	for (const request of bound) {
		const { send, generations, failure } = fixture(2);
		await assert.rejects(send(request), error => error === failure);
		assert.deepEqual(generations, [1]);
	}
});

test('connector OAuth forwards the issuer and releases the callback when the browser declines to open', async () => {
	const connectorId = 'marketplace:ash.openalex@ash:connector:openalex';
	for (const opened of [false, true]) {
		const events: string[] = [];
		const client = {
			request: async ({ method }: { method: string; }, params: Record<string, string>) => {
				events.push(method);
				if (method === 'connector/list') { return { connectors: [{ id: connectorId, oauthMethods: ['browser'] }] }; }
				if (method.endsWith('/start')) { return { flowId: 'test', authorizationUrl: 'https://example.org/login' }; }
				if (method.endsWith('/complete')) { assert.equal(params.issuer, 'https://example.org'); }
				return {};
			},
		} as unknown as AppServerProtocolClient;
		const api = createAppServerConnectorApi(client, {
			externalOpener: { openExternal: async () => opened },
			clipboardService: {} as BrowserConnectorHostServices['clipboardService'],
			callbackHost: {
				listen: async () => ({ id: '1', redirectUri: 'http://127.0.0.1:9000/connector-oauth/test' }),
				wait: async () => ({ state: 'state', code: 'test', issuer: 'https://example.org' }),
				close: async () => { events.push('close'); },
			},
		} as BrowserConnectorHostServices);
		const result = api.connectOAuth({ commandId: 'start', connectorId, expectedGeneration: 0, connectionGeneration: 1 });
		if (opened) { await result; } else { await assert.rejects(result); }
		assert.deepEqual(events, ['connector/list', 'connector/connect/oauth/start', ...(opened
			? ['connector/connect/oauth/complete', 'close']
			: ['close', 'connector/connect/oauth/cancel'])]);
	}
});

test('a window without a callback listener does not offer browser sign-in', async () => {
	const client = {
		request: async () => ({ connectors: [{ oauthMethods: ['browser', 'device'] }] }),
	} as unknown as AppServerProtocolClient;
	const api = createAppServerConnectorApi(client, {} as BrowserConnectorHostServices);
	assert.deepEqual((await api.list()).connectors[0].oauthMethods, ['device']);
});
