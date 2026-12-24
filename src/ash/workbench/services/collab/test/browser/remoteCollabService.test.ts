import { codec, note, schemaId } from './roomFixture.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { RemoteCollabService } from '../../browser/remoteCollabService.js';

const TOKEN = '0123456789abcdef0123456789abcdef';

test('Remote collaboration uses authenticated HTTP without App Server or session state', async () => {
	const document = note();
	const requests: Request[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input, init) => {
		const request = new Request(input, init);
		requests.push(request);
		if (request.url.endsWith('/rooms/open')) {
			return jsonResponse({ clientId: 'client-a', schemaId, snapshot: { roomId: 'markdown-remote', version: 0, document: codec.serialize(document) } });
		}
		if (request.url.endsWith('/rooms/submit')) {
			const transaction = note('A');
			return jsonResponse({ status: 'accepted', update: { roomId: 'markdown-remote', clientId: 'client-a', sequence: 1, baseVersion: 0, version: 1, transaction: codec.serializeTransaction(transaction) } });
		}
		return new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
	}) as typeof fetch;
	try {
		using service = new RemoteCollabService();
		using connection = await service.open({ codec, clientId: 'client-a', schemaId, document }, { endpoint: 'https://collaboration.ash.example', bearerToken: TOKEN }, new AbortController().signal);
		const transaction = note('A');
		const outcome = await connection.submit({ clientId: 'client-a', sequence: 1, baseVersion: 0, transaction }, note('A'), new AbortController().signal);

		assert.equal(connection.roomId, 'markdown-remote');
		assert.equal(outcome.kind, 'accepted');
		assert.equal(outcome.kind === 'accepted' ? outcome.update.version : -1, 1);
		assert.equal(requests[0]?.url, 'https://collaboration.ash.example/v1/document-collaboration/rooms/open');
		assert.equal(requests[0]?.headers.get('authorization'), `Bearer ${TOKEN}`);
		const submitRequest = requests.find(request => request.url.endsWith('/rooms/submit'));
		assert.equal(submitRequest?.url, 'https://collaboration.ash.example/v1/document-collaboration/rooms/submit');
		assert.equal(submitRequest?.headers.get('authorization'), `Bearer ${TOKEN}`);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test('Remote collaboration delivers ordered long-poll updates to its connection', async () => {
	const document = note();
	const remoteTransaction = note('R');
	let resolvePoll: (() => void) | undefined;
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((input, init) => {
		const request = new Request(input, init);
		if (request.url.endsWith('/rooms/open')) return Promise.resolve(jsonResponse({ clientId: 'client-a', schemaId, snapshot: { roomId: 'markdown-remote', version: 0, document: codec.serialize(document) } }));
		if (request.url.includes('/presence?')) return new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
		return new Promise<Response>((resolve, reject) => {
			const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
			request.signal.addEventListener('abort', onAbort, { once: true });
			resolvePoll = () => {
				request.signal.removeEventListener('abort', onAbort);
				resolve(jsonResponse({ status: 'updates', updates: [{ roomId: 'markdown-remote', clientId: 'client-b', sequence: 1, baseVersion: 0, version: 1, transaction: codec.serializeTransaction(remoteTransaction) }] }));
			};
		});
	}) as typeof fetch;
	try {
		using service = new RemoteCollabService();
		using connection = await service.open({ codec, clientId: 'client-a', schemaId, document }, { endpoint: 'https://collaboration.ash.example', bearerToken: TOKEN }, new AbortController().signal);
		const updates: unknown[] = [];
		connection.onDidReceiveUpdate(update => {
			updates.push(update.transaction);
		});
		await waitFor(() => resolvePoll !== undefined);
		resolvePoll?.();
		await waitFor(() => updates.length === 1);

		assert.deepEqual(updates[0], remoteTransaction);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test('Remote collaboration retries a transient long-poll transport failure', async () => {
	const document = note();
	const remoteTransaction = note('R');
	let polls = 0;
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((input, init) => {
		const request = new Request(input, init);
		if (request.url.endsWith('/rooms/open')) return Promise.resolve(jsonResponse({ clientId: 'client-a', schemaId, snapshot: { roomId: 'markdown-remote', version: 0, document: codec.serialize(document) } }));
		if (request.url.includes('/presence?')) return new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
		polls += 1;
		if (polls === 1) return Promise.reject(new TypeError('temporary network failure'));
		if (polls === 2) return Promise.resolve(jsonResponse({ status: 'updates', updates: [{ roomId: 'markdown-remote', clientId: 'client-b', sequence: 1, baseVersion: 0, version: 1, transaction: codec.serializeTransaction(remoteTransaction) }] }));
		return new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
	}) as typeof fetch;
	try {
		using service = new RemoteCollabService();
		using connection = await service.open({ codec, clientId: 'client-a', schemaId, document }, { endpoint: 'https://collaboration.ash.example', bearerToken: TOKEN }, new AbortController().signal);
		const updates: unknown[] = [];
		connection.onDidReceiveUpdate(update => {
			updates.push(update.transaction);
		});
		await new Promise(resolve => setTimeout(resolve, 350));

		assert.equal(polls >= 2, true);
		assert.deepEqual(updates[0], remoteTransaction);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test('Remote collaboration publishes local presence and projects remote selections', async () => {
	const document = note();
	let resolvePresence: (() => void) | undefined;
	const requests: Request[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((input, init) => {
		const request = new Request(input, init);
		requests.push(request);
		if (request.url.endsWith('/rooms/open')) return Promise.resolve(jsonResponse({ clientId: 'client-a', schemaId, snapshot: { roomId: 'markdown-remote', version: 0, document: codec.serialize(document) } }));
		if (request.url.endsWith('/rooms/presence')) return Promise.resolve(new Response(null, { status: 204 }));
		if (request.url.includes('/presence?')) {
			return new Promise<Response>((resolve, reject) => {
				const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
				request.signal.addEventListener('abort', onAbort, { once: true });
				resolvePresence = () => {
					request.signal.removeEventListener('abort', onAbort);
					resolve(jsonResponse({ generation: 1, presences: [{ clientId: 'client-b', selection: JSON.stringify({ kind: 'text', anchor: { nodeId: 'text-1', offset: 0 }, head: { nodeId: 'text-1', offset: 1 } }) }] }));
				};
			});
		}
		return new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
	}) as typeof fetch;
	try {
		using service = new RemoteCollabService();
		using connection = await service.open({ codec, clientId: 'client-a', schemaId, document }, { endpoint: 'https://collaboration.ash.example', bearerToken: TOKEN }, new AbortController().signal);
		const presences: (readonly { readonly clientId: string; }[])[] = [];
		connection.onDidReceivePresence(presence => presences.push(presence));
		await connection.updatePresence({ kind: 'text', anchor: { nodeId: 'text-1', offset: 1 }, head: { nodeId: 'text-1', offset: 1 } }, new AbortController().signal);
		await waitFor(() => resolvePresence !== undefined);
		resolvePresence?.();
		await waitFor(() => presences.length === 1);

		const publish = requests.find(request => request.url.endsWith('/rooms/presence'));
		assert.deepEqual(await publish?.json(), { roomId: 'markdown-remote', clientId: 'client-a', selection: JSON.stringify({ kind: 'text', anchor: { nodeId: 'text-1', offset: 1 }, head: { nodeId: 'text-1', offset: 1 } }) });
		assert.equal(presences[0]?.[0]?.clientId, 'client-b');
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test('Remote collaboration exposes a viewer room as read-only', async () => {
	const document = note();
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((input, init) => {
		const request = new Request(input, init);
		if (request.url.endsWith('/rooms/open')) return Promise.resolve(jsonResponse({ clientId: 'client-viewer', schemaId, snapshot: { roomId: 'markdown-remote', version: 0, document: codec.serialize(document) }, canEdit: false, canManageMembers: false }));
		return new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
	}) as typeof fetch;
	try {
		using service = new RemoteCollabService();
		using connection = await service.open({ codec, clientId: 'client-viewer', schemaId, document }, { endpoint: 'https://collaboration.ash.example', bearerToken: TOKEN }, new AbortController().signal);
		assert.equal(connection.canEdit, false);
		assert.equal(connection.canManageMembers, false);
		await assert.rejects(connection.createInvite('Writer', 'editor', new AbortController().signal), /cannot create room invitations/);
		await assert.rejects(connection.listMembers(new AbortController().signal), /cannot inspect room members/);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test('Remote collaboration owners create typed room invitations', async () => {
	const document = note();
	const requests: Request[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((input, init) => {
		const request = new Request(input, init);
		requests.push(request);
		if (request.url.endsWith('/rooms/open')) return Promise.resolve(jsonResponse({ clientId: 'client-owner', principalId: 'owner-1', schemaId, snapshot: { roomId: 'markdown-remote', version: 0, document: codec.serialize(document) }, canEdit: true, canManageMembers: true }));
		if (request.url.endsWith('/rooms/invites')) return Promise.resolve(jsonResponse({ roomId: 'markdown-remote', principalId: 'member-1', displayName: 'Writer', role: 'editor', accessToken: 'member-token' }));
		if (request.url.endsWith('/markdown-remote/members')) return Promise.resolve(jsonResponse({ members: [{ principalId: 'owner-1', displayName: 'Owner', role: 'owner' }, { principalId: 'member-1', displayName: 'Writer', role: 'editor' }] }));
		if (request.url.endsWith('/rooms/members/rotate-token')) return Promise.resolve(jsonResponse({ roomId: 'markdown-remote', principalId: 'member-1', displayName: 'Writer', role: 'editor', accessToken: 'rotated-token' }));
		if (request.url.endsWith('/rooms/members/revoke')) return Promise.resolve(new Response(null, { status: 204 }));
		return new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
	}) as typeof fetch;
	try {
		using service = new RemoteCollabService();
		using connection = await service.open({ codec, clientId: 'client-owner', schemaId, document }, { endpoint: 'https://collaboration.ash.example', bearerToken: TOKEN }, new AbortController().signal);
		const invite = await connection.createInvite(' Writer ', 'editor', new AbortController().signal);
		const members = await connection.listMembers(new AbortController().signal);
		const rotated = await connection.rotateMemberAccessToken('member-1', new AbortController().signal);
		await connection.revokeMember('member-1', new AbortController().signal);

		assert.equal(connection.canManageMembers, true);
		assert.equal(connection.principalId, 'owner-1');
		assert.deepEqual(invite, { roomId: 'markdown-remote', principalId: 'member-1', displayName: 'Writer', role: 'editor', accessToken: 'member-token' });
		assert.deepEqual(members, [{ principalId: 'owner-1', displayName: 'Owner', role: 'owner' }, { principalId: 'member-1', displayName: 'Writer', role: 'editor' }]);
		assert.equal(rotated.accessToken, 'rotated-token');
		const request = requests.find(candidate => candidate.url.endsWith('/rooms/invites'));
		assert.equal(request?.headers.get('authorization'), `Bearer ${TOKEN}`);
		assert.deepEqual(await request?.json(), { roomId: 'markdown-remote', displayName: 'Writer', role: 'editor' });
		const rotateRequest = requests.find(candidate => candidate.url.endsWith('/rooms/members/rotate-token'));
		assert.deepEqual(await rotateRequest?.json(), { roomId: 'markdown-remote', principalId: 'member-1' });
		const revokeRequest = requests.find(candidate => candidate.url.endsWith('/rooms/members/revoke'));
		assert.deepEqual(await revokeRequest?.json(), { roomId: 'markdown-remote', principalId: 'member-1' });
	} finally {
		globalThis.fetch = originalFetch;
	}
});


function jsonResponse(value: object): Response {
	return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

async function waitFor(condition: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		if (condition()) return;
		await Promise.resolve();
	}
	assert.fail('Expected asynchronous collaboration condition to become true');
}
