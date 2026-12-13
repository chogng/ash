import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { test } from 'mocha';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { AppServerRemoteError } from '../../../agentHost/common/appServerError.js';
import { createAppServerConnectorApi, type BrowserConnectorHostServices } from '../../browser/connectorApi.js';
import type { DocumentProviderRequest } from '../../common/connectorService.js';

const serverId = 'marketplace:ash.sheets@ash:mcp:document-provider';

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
	const id = 'a'.repeat(64), revision = 'b'.repeat(64);
	const bound: DocumentProviderRequest[] = [
		{ action: 'apply', id, revision, name: 'format', input: { bold: true, range: 'B2', sheet: 'Sales' } },
		{ action: 'edit', id, revision, changes: [{ start: 0, end: 1, text: 'X' }] },
		{ action: 'read', id, offset: 0 },
		{ action: 'disconnect', id },
	];
	for (const request of bound) {
		const { send, generations, failure } = fixture(2);
		await assert.rejects(send(request), error => error === failure);
		assert.deepEqual(generations, [1]);
	}
});
