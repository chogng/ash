import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import { setTimeout as delay } from 'node:timers/promises';
import { AppServerCallService } from '../../browser/appServerCallService.js';
import { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { WEB_APP_SERVER_CONNECT_EVENT, WEB_APP_SERVER_CONNECTED_EVENT, WEB_APP_SERVER_FRAME_EVENT, type AppServerTransport } from '../../../agentHost/common/appServerTransport.js';
import { APP_SERVER_SCHEMA_HASH, APP_SERVER_PROTOCOL_MAJOR, type InitializeResult, type ServerCapabilities, type CallStatus, type CallDocumentParams, type MeetingInfo } from '../../../../../../.build/protocol/typescript/index.js';
import { DisposableTracker, installDisposableTracker, toDisposable } from '../../../../base/common/lifecycle.js';

class Transport implements AppServerTransport {
	private readonly listeners = new Map<string, Set<(value: unknown) => void>>();
	public readonly pending: number[] = [];
	public readonly meetings: { method: string; params: unknown; }[] = [];
	public currentMeeting?: MeetingInfo;
	public readonly documentRequests: CallDocumentParams[] = [];
	public status: CallStatus = { resourceId: '', sequence: 1, connection: 'connected', call: { id: 'call', revision: 1, mediaEpoch: 1, mediaRoom: 'room', mediaState: { state: 'ready' }, members: [{ id: 'owner', role: 'owner' }], documents: [] }, memberId: 'owner', participants: [], muted: true, deafened: false, microphoneAllowed: true, screenSharing: false, error: null };
	public on(event: string, listener: (value: unknown) => void): void { const listeners = this.listeners.get(event) ?? new Set(); listeners.add(listener); this.listeners.set(event, listeners); }
	public off(event: string, listener: (value: unknown) => void): void { this.listeners.get(event)?.delete(listener); }
	private emit(event: string, value: unknown): void { for (const listener of this.listeners.get(event) ?? []) { listener(value); } }
	public reply(id: number, result: unknown): void { this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', id, result }) }); }
	public changed(connection: CallStatus['connection']): void { this.status = { ...this.status, sequence: this.status.sequence + 1, connection }; this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', method: 'call/changed', params: this.status }) }); }
	public send(event: string, payload?: unknown): void {
		if (event === WEB_APP_SERVER_CONNECT_EVENT) { this.emit(WEB_APP_SERVER_CONNECTED_EVENT, { protocolVersion: 1, workspaceId: 'test', workspaceRoot: '/test' }); return; }
		if (event !== WEB_APP_SERVER_FRAME_EVENT) { return; }
		const request = JSON.parse((payload as { frame: string; }).frame) as { id: number; method: string; params: { resourceId: string; }; };
		let result: unknown;
		if (request.method === 'initialize') {
			const capabilities = {
				agentInteractions: true,
				documentCollaboration: true,
				sessions: true,
				threads: true,
				turns: true,
				projects: true,
				memories: true, approvalEnvironment: true,
				resources: true,
				attachments: true,
				fileSystem: true,
				git: true,
				github: false,
				contentSearch: true,
				terminal: true,
				debugAdapter: true,
				updateReplay: true,
				extensions: true,
				extensionHost: true,
				connectors: true,
				plugins: true,
				extensionManagement: true,
				mcp: true,
				mcpOAuth: true,
			} satisfies Omit<ServerCapabilities, 'contracts'>;
			result = { serverInfo: { name: 'ash-app-server', version: '1' }, protocolVersion: { major: APP_SERVER_PROTOCOL_MAJOR }, schemaHash: APP_SERVER_SCHEMA_HASH, capabilities: { ...capabilities, contracts: { memoryDiagnostics: { version: 1 } } }, slashCommands: [] } satisfies InitializeResult;
		} else if (request.method === 'call/start') { this.status.resourceId = request.params.resourceId; result = this.status; }
		else if (request.method === 'call/end') {
			result = { ...this.status, sequence: this.status.sequence + 1, connection: 'ended' };
		}
		else if (request.method === 'meeting/control' || request.method === 'meeting/history') {
			this.meetings.push({ method: request.method, params: request.params });
			result = { meetings: this.currentMeeting ? [this.currentMeeting] : [], segments: [], hasMore: false };
		}
		else if (request.method === 'meeting/ask' || request.method === 'meeting/ask/cancel' || request.method === 'meeting/assign') {
			this.meetings.push({ method: request.method, params: request.params });
			if (request.method === 'meeting/ask' && this.meetings.length > 1) { this.pending.push(request.id); return; }
			result = request.method === 'meeting/ask' ? { items: [{ kind: 'summary', text: 'Tuesday', sources: [3] }] }
				: request.method === 'meeting/assign' ? { assignments: [{ version: 1, itemIndex: 2, memberId: 'me', claimId: 'claim', started: false }] } : null;
		}
		else if (request.method === 'meeting/summarize' || request.method === 'meeting/summarize/cancel') {
			this.meetings.push({ method: request.method, params: request.params });
			if (request.method === 'meeting/summarize' && this.meetings.length > 1) { this.pending.push(request.id); return; }
			result = request.method === 'meeting/summarize' ? {
				version: 1, fromSequence: 2, throughSequence: 3, createdAt: 123,
				items: [{ kind: 'decision', text: 'Ship Tuesday.', sources: [3] }],
			} : null;
		}
		else if (request.method === 'meeting/local/summarize' || request.method === 'meeting/local/summarize/cancel') {
			this.meetings.push({ method: request.method, params: request.params });
			result = request.method === 'meeting/local/summarize' ? {
				version: 1, fromSequence: 1, throughSequence: 2, createdAt: 456,
				items: [{ kind: 'summary', text: 'Local summary.', sources: [1, 2] }],
			} : null;
		}
		else if (request.method === 'meeting/local/ask' || request.method === 'meeting/local/ask/cancel') {
			this.meetings.push({ method: request.method, params: request.params });
			result = request.method === 'meeting/local/ask'
				? { items: [{ kind: 'summary', text: 'Local answer.', sources: [1] }] }
				: null;
		}
		else if (request.method === 'call/document') {
			const params = request.params as CallDocumentParams;
			this.documentRequests.push(params);
			const change = params.change;
			const documents = change.type === 'share' ? [change.document] : [];
			this.status = { ...this.status, sequence: this.status.sequence + 1, call: { ...this.status.call, revision: this.status.call.revision + 1, documents } };
			result = this.status;
		}
		else if (request.method === 'call/screenFrames') { this.pending.push(request.id); return; }
		else { throw new Error(`Unexpected request ${request.method}`); }
		this.reply(request.id, result);
	}
}

async function pending(transport: Transport): Promise<number> {
	for (let attempt = 0; attempt < 100 && transport.pending.length === 0; attempt++) { await delay(5); }
	assert.equal(transport.pending.length, 1);
	return transport.pending.shift()!;
}

const pixels = { mediaEpoch: 1, tracks: ['screen'], frames: [{ trackId: 'screen', participantId: 'speaker', jpeg: btoa('pixels') }] };

test('shared screens reject a delayed response after reconnecting in the same media room', async () => {
	const tracker = new DisposableTracker();
	using registration = installDisposableTracker(tracker);
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	const service = new AppServerCallService(client);
	try {
		await service.start({ type: 'local' });
		const first = await pending(transport);
		transport.changed('reconnecting');
		transport.changed('connected');
		transport.reply(first, pixels);
		await delay(5);
		assert.equal(service.screens.length, 0);
		transport.reply(await pending(transport), pixels);
		await delay(5);
		assert.equal(service.screens[0]?.participantId, 'speaker');
		assert.deepEqual(service.screens[0]?.data, new TextEncoder().encode('pixels'));
		transport.reply(await pending(transport), { mediaEpoch: 1, tracks: [], frames: [] });
		await delay(5);
		assert.equal(service.screens.length, 0);
		const late = await pending(transport);
		service.dispose();
		transport.reply(late, pixels);
		await delay(100);
		assert.equal(service.screens.length, 0);
		assert.deepEqual(transport.pending, []);
	} finally { service.dispose(); client.dispose(); }
	tracker.assertNoLeaks();
});

test('static shares keep the last frame without repainting or overlapping screen requests', async () => {
	const tracker = new DisposableTracker();
	using registration = installDisposableTracker(tracker);
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	const service = new AppServerCallService(client);
	try {
		await service.start({ type: 'local' });
		transport.reply(await pending(transport), pixels);
		const next = await pending(transport);
		const screen = service.screens[0];
		assert.ok(screen);
		let changes = 0;
		using subscription = service.onDidChangeScreens(() => changes++);
		await delay(50);
		assert.deepEqual(transport.pending, []);
		transport.reply(next, { mediaEpoch: 1, tracks: ['screen'], frames: [] });
		const remove = await pending(transport);
		assert.equal(service.screens[0], screen);
		assert.equal(changes, 0);
		transport.reply(remove, { mediaEpoch: 1, tracks: [], frames: [] });
		await pending(transport);
		assert.equal(service.screens.length, 0);
		assert.equal(changes, 1);
	} finally { service.dispose(); client.dispose(); }
	tracker.assertNoLeaks();
});

test('meeting history is independent of media and consent uses only the current call resource', async () => {
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	const service = new AppServerCallService(client);
	try {
		const query = { serverUrl: 'https://example.test', spaceId: 'space', channelId: 'channel', meetingId: null, after: 0, before: 0 };
		assert.deepEqual(await service.meetingHistory(query), { meetings: [], segments: [], hasMore: false });
		assert.equal(service.state, undefined);
		transport.status.call.channelId = 'channel';
		await service.start({ type: 'local' });
		const action = { type: 'consent' as const, meetingId: 'first', accept: true };
		await service.meeting(action);
		const permission = { type: 'setPermission', permission: 'minutes', enabled: false, expectedRevision: 3 } as const;
		await service.meeting(permission);
		const check = { ...query, meetingId: 'first', purpose: 'shareMinutes' as const };
		await service.meetingHistory(check);
		assert.deepEqual(transport.meetings, [
			{ method: 'meeting/history', params: query },
			{ method: 'meeting/control', params: { resourceId: transport.status.resourceId, action } },
			{ method: 'meeting/control', params: { resourceId: transport.status.resourceId, action: permission } },
			{ method: 'meeting/history', params: check },
		]);
	} finally { service.dispose(); client.dispose(); }
});

test('meeting Q&A cancellation and assignment requests remain scoped to the user and operation', async () => {
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	const service = new AppServerCallService(client);
	try {
		const ref = { serverUrl: 'https://example.test', channelId: 'channel', spaceId: 'space', meetingId: 'meeting', memberId: 'me' };
		const question = { ...ref, fromSequence: 1, throughSequence: 3, question: 'When?' };
		const answer = await service.askMeeting(question, new AbortController().signal);
		assert.deepEqual(answer, [{ kind: 'summary', text: 'Tuesday', sources: [3] }]);
		const claim = { ...ref, version: 1, itemIndex: 2, claimId: 'claim', change: 'claim' as const, operationId: 'op' };
		const assignments = await service.assignMeeting(claim);
		assert.equal(assignments[0].memberId, 'me');
		assert.deepEqual(transport.meetings[1], { method: 'meeting/assign', params: claim });
		const controller = new AbortController();
		const pending = service.askMeeting(question, controller.signal);
		await delay(0);
		controller.abort();
		transport.reply(transport.pending.shift()!, { items: answer });
		await assert.rejects(pending);
		const { operationId } = transport.meetings[2].params as { operationId: string; };
		assert.ok(operationId);
		assert.deepEqual(transport.meetings[3], { method: 'meeting/ask/cancel', params: { operationId } });
	} finally { service.dispose(); client.dispose(); }
});

test('only the managing client that started or resumed transcription signals its explicit end', async () => {
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	using cleanup = toDisposable(() => client.dispose());
	await client.connect();
	using service = new AppServerCallService(client);
	transport.status.call.channelId = 'channel';
	const ended: string[] = [];
	using listener = service.onDidEndMeeting(event => ended.push(event.meetingId));
	await service.start({ type: 'local' });
	const first = {
		id: 'first', ordinal: 1, title: 'Sync', host: 'Host', startedAt: 1, endedAt: 0, state: 'recording',
		confirmed: true, canManage: true, canRead: true, pending: 0, failure: false,
	} satisfies MeetingInfo;
	transport.currentMeeting = { ...first, state: 'ended' };
	await service.meeting({ type: 'read', meetingId: 'first', after: 0 });
	await service.meeting({ type: 'stop', meetingId: 'first' });
	assert.deepEqual(ended, []);
	transport.currentMeeting = first;
	await service.meeting({ type: 'start', operationId: 'start', title: 'Sync' });
	transport.currentMeeting = { ...first, state: 'ended' };
	await service.meeting({ type: 'stop', meetingId: 'first' });
	await service.meeting({ type: 'stop', meetingId: 'first' });
	assert.deepEqual(ended, ['first']);
	transport.currentMeeting = { ...first, id: 'second' };
	await service.meeting({ type: 'resume', meetingId: 'second' });
	await service.end();
	assert.deepEqual(ended, ['first', 'second']);
});

test('a delegated host handles room closure once, while a former host or a leaving member does not', async () => {
	for (const scenario of ['delegated', 'transferred', 'left', 'reclaimed']) {
		const transport = new Transport();
		const client = new AppServerProtocolClient(transport);
		using cleanup = toDisposable(() => client.dispose());
		await client.connect();
		using service = new AppServerCallService(client);
		transport.status.call.channelId = 'channel';
		transport.status.call.members.push({ id: 'sam', role: 'speaker' });
		if (scenario === 'delegated' || scenario === 'left') transport.status.memberId = 'sam';
		const ended: string[] = [];
		using listener = service.onDidEndMeeting(event => ended.push(event.meetingId));
		await service.start({ type: 'local' });
		const first = {
			id: 'first', ordinal: 1, title: 'Sync', host: 'Sam', hostId: 'sam', hostRevision: 1, startedAt: 1, endedAt: 0, state: 'paused',
			confirmed: true, canManage: transport.status.memberId === 'sam', canRead: true, pending: 0, failure: false,
		} satisfies MeetingInfo;
		if (scenario === 'transferred') {
			transport.currentMeeting = { ...first, hostId: 'owner', hostRevision: 0, canManage: true };
			await service.meeting({ type: 'start', operationId: 'start', title: 'Sync' });
			transport.currentMeeting = first;
			await service.meeting({ type: 'transferHost', meetingId: 'first', memberId: 'sam', hostRevision: 0 });
		} else {
			transport.currentMeeting = first;
			await service.meeting({ type: 'read', meetingId: null, after: 0 });
		}
		if (scenario === 'reclaimed') {
			transport.currentMeeting = { ...first, hostId: 'owner', hostRevision: 2, canManage: true };
			await service.meeting({ type: 'takeOver', meetingId: 'first', hostRevision: 1 });
			transport.currentMeeting = first;
			await service.meeting({ type: 'read', meetingId: 'first', after: 0 });
		}
		if (scenario !== 'left') transport.status.call.mediaState = { state: 'closed' };
		transport.changed('ended');
		transport.changed('ended');
		assert.deepEqual(ended, scenario === 'delegated' || scenario === 'reclaimed' ? ['first'] : [], scenario);
	}
});

test('meeting minutes send only a range and cancellation targets the running operation', async () => {
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	const service = new AppServerCallService(client);
	try {
		const query = { serverUrl: 'https://example.test', spaceId: 'space', channelId: 'channel', meetingId: 'meeting', expectedVersion: 0, fromSequence: 2, throughSequence: 3, options: { language: 'zh-CN', template: 'summary' } } as const;
		const saved = await service.summarizeMeeting(query, new AbortController().signal);
		assert.deepEqual(saved.items, [{ kind: 'decision', text: 'Ship Tuesday.', sources: [3] }]);
		const controller = new AbortController();
		const retry = service.summarizeMeeting({ ...query, expectedVersion: 1 }, controller.signal);
		await delay(0);
		controller.abort();
		// The protocol keeps the request slot until the original operation replies.
		transport.reply(transport.pending.shift()!, saved);
		await assert.rejects(retry);
		await delay(0);
		const [first, second, cancel] = transport.meetings;
		const { operationId } = second.params as { operationId: string; };
		assert.ok(operationId && operationId !== (first.params as { operationId: string; }).operationId);
		assert.deepEqual(second, { method: 'meeting/summarize', params: { ...query, expectedVersion: 1, operationId } });
		assert.deepEqual(cancel, { method: 'meeting/summarize/cancel', params: { operationId } });

		const closing = service.summarizeMeeting(query, new AbortController().signal);
		await delay(0);
		service.dispose();
		transport.reply(transport.pending.shift()!, saved);
		await assert.rejects(closing);
		assert.equal(transport.meetings.at(-1)?.method, 'meeting/summarize/cancel');
		await assert.rejects(service.summarizeMeeting(query, new AbortController().signal));
		assert.equal(transport.meetings.length, 5);
	} finally { service.dispose(); client.dispose(); }
});

test('call document changes use the resource and current revision and expose only domain references', async () => {
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	using service = new AppServerCallService(client);
	await service.start({ type: 'local' });
	const document = { serverUrl: 'https://documents.example', roomId: 'document-shared', schemaId: 'arkdown-markdown-v1', contentType: 'application/test-document', title: 'Notes' };
	await service.shareDocument(document);
	assert.deepEqual(service.state?.documents, [document]);
	assert.equal(transport.documentRequests[0]?.resourceId, transport.status.resourceId);
	assert.equal(transport.documentRequests[0]?.revision, 1);
	assert.deepEqual(transport.documentRequests[0]?.change, { type: 'share', document });
	await service.unshareDocument(document);
	assert.deepEqual(service.state?.documents, []);
	assert.equal(transport.documentRequests[1]?.revision, 2);
	assert.deepEqual(transport.documentRequests[1]?.change, { type: 'unshare', serverUrl: document.serverUrl, roomId: document.roomId });
	service.dispose();
	client.dispose();
});

test('screen polling delivers all H.264 chunks in order and clears the batch on reconnect', async () => {
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	const service = new AppServerCallService(client);
	try {
		await service.start({ type: 'local' });
		const frames = [1, 2, 3].map(sequence => ({ trackId: 'screen', participantId: 'peer', sequence, key: sequence === 1, rotation: 90, h264: btoa(String.fromCharCode(sequence)) }));
		transport.reply(await pending(transport), { mediaEpoch: 1, tracks: ['screen'], frames });
		await pending(transport);
		assert.deepEqual(service.screens[0]?.chunks?.map(chunk => [chunk.data[0], chunk.sequence, chunk.key]), [[1, 1, true], [2, 2, false], [3, 3, false]]);
		transport.changed('reconnecting');
		assert.equal(service.screens.length, 0);
	} finally { service.dispose(); client.dispose(); }
});

test('desktop screen sockets retire on reconnect and reject stale frames and unknown tracks', async () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
	const sockets: Socket[] = [];
	class Socket {
		public onmessage: ((event: { data: ArrayBuffer; }) => void) | undefined;
		public closed = false;
		public acks = 0;
		constructor(public readonly url: string, public readonly protocol: string) { sockets.push(this); }
		public close(): void { this.closed = true; }
		public send(): void { this.acks++; }
	}
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	const service = new AppServerCallService(client, true, true);
	const channel = { port: 54321, ticket: 'a'.repeat(64) };
	const response = { channel, mediaEpoch: 1, tracks: ['s'], frames: [] };
	const packet = { data: new Uint8Array([1, 2, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 115, 97, 255]).buffer };
	try {
		Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
		await service.start({ type: 'local' });
		transport.reply(await pending(transport), response);
		const next = await pending(transport);
		const first = sockets[0];
		assert.equal(first.url, 'ws://127.0.0.1:54321/screen');
		assert.equal(first.protocol, 'ash-screen.' + channel.ticket);
		const receive = first.onmessage!;
		const unknown = packet.data.slice(0);
		new Uint8Array(unknown)[12] = 120;
		receive({ data: unknown });
		assert.equal(service.screens.length, 0);
		receive(packet);
		assert.equal(first.acks, 2);
		assert.equal(service.screens[0].chunks?.[0].data[0], 255);
		transport.changed('reconnecting');
		assert.equal(first.closed, true);
		transport.changed('connected');
		transport.reply(next, response);
		transport.reply(await pending(transport), { ...response, channel: { ...channel, ticket: 'b'.repeat(64) } });
		const end = await pending(transport);
		receive(packet);
		assert.equal(service.screens.length, 0);
		sockets[1].onmessage!(packet);
		assert.equal(service.screens.length, 1);
		transport.reply(end, { mediaEpoch: 1, tracks: [], frames: [] });
		await pending(transport);
		assert.equal(sockets[1].closed, true);
		assert.equal(service.screens.length, 0);
	} finally {
		service.dispose();
		client.dispose();
		if (original) { Object.defineProperty(globalThis, 'WebSocket', original); }
		else { Reflect.deleteProperty(globalThis, 'WebSocket'); }
	}
});

test('local meeting summarize and ask forward typed RPC requests and decode results', async () => {
	const transport = new Transport();
	const client = new AppServerProtocolClient(transport);
	await client.connect();
	const service = new AppServerCallService(client);
	try {
		const segments = [
			{ sequence: 1, memberId: 'local', speaker: 'You', startMs: 0, endMs: 1000, text: 'Ship Friday' },
			{ sequence: 2, memberId: 'local', speaker: 'You', startMs: 1500, endMs: 2500, text: 'Check tests' },
		];
		const options = { language: 'en', template: 'actions' } as const;
		const minutes = await service.summarizeLocalMeeting({ expectedVersion: 0, segments, options }, new AbortController().signal);
		assert.equal(minutes.version, 1);
		assert.equal(minutes.items[0].text, 'Local summary.');
		assert.deepEqual(transport.meetings[0].params, { expectedVersion: 0, segments, options, operationId: (transport.meetings[0].params as { operationId: string; }).operationId });
		const answer = await service.askLocalMeeting({ question: 'When?', segments }, new AbortController().signal);
		assert.equal(answer[0].text, 'Local answer.');
		assert.deepEqual(transport.meetings.map(m => m.method), ['meeting/local/summarize', 'meeting/local/ask']);
	} finally {
		service.dispose();
		client.dispose();
	}
});
