import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { AppServerLocalGitService } from '../../browser/appServerLocalGitService.js';
import { decodeAppServerRequestParams, decodeAppServerResult } from '../../../../../../.build/protocol/typescript/AppServerProtocolDecoder.js';
import { AppServerRemoteError } from '../../../agentHost/common/appServerError.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import type { ServerNotification } from '../../../../../../.build/protocol/typescript/index.js';

test('comparison branches preserve the symbolic default or an explicit null', async () => {
	const references = [
		{ name: 'stable', kind: 'localBranch', objectId: 'a'.repeat(40), remoteName: null, current: false },
		{ name: 'origin/stable', kind: 'remoteBranch', objectId: 'b'.repeat(40), remoteName: 'origin', current: false },
	];
	for (const defaultRef of [null, 'origin/stable']) {
		const service = new AppServerLocalGitService({
			generation: 1, state: 'ready', onStateChange: Event.None,
			request: async () => decodeAppServerResult('git/sessionComparison', {
				kind: 'branches', references, defaultRef,
			}),
		} as unknown as AppServerProtocolClient);
		const result = await service.readSessionComparison({ sessionId: 'session', path: '/repo' }, 'repo', { kind: 'branches' }, new AbortController().signal);
		assert.equal(result.kind, 'branches');
		assert.equal(result.defaultRef, defaultRef);
		assert.deepEqual(result.references.map(ref => ref.remote), [false, true]);
	}
});

test('read-only worktree deltas restore exact line endings and distinguish deletion from an empty line', async () => {
	const edits = [
		{ start: 0, end: 0, replacement: '' },
		{ start: 1, end: 2, replacement: 'new\nextra' },
		{ start: 3, end: 4, replacement: null },
	];
	const service = new AppServerLocalGitService({
		generation: 1, state: 'ready', onStateChange: Event.None,
		request: async (definition: { method: 'git/worktree/changes'; }, params: unknown) => {
			decodeAppServerRequestParams(definition.method, params);
			assert.deepEqual(params, { sourcePath: '/repo', query: 'diff', nativeDiff: true });
			return decodeAppServerResult(definition.method, {
				kind: 'diff', files: [{
					path: 'doc', originalPath: null, original: { kind: 'text', text: 'first\r\nold\r\nlast\r\ngone\r\n' },
					modified: { lineEdits: edits, crlf: true, trimCompatible: false },
				}]
			});
		},
	} as unknown as AppServerProtocolClient);
	const read = () => service.readWorktreeChanges('/repo', 'diff', new AbortController().signal);
	const result = await read();
	assert.equal(result.kind, 'diff');
	assert.deepEqual(result.files[0]!.modified, { kind: 'text', text: '\r\nfirst\r\nnew\r\nextra\r\nlast\r\n' });
	assert.deepEqual(result.files[0]!.alignment, { spans: [[0, 0, 0, 1], [1, 2, 2, 4], [3, 4, 5, 5]], trimCompatible: false });
	edits.push({ start: 4, end: 7, replacement: null });
	await assert.rejects(read, /exceeds original/);
});

test('comparison baselines are scoped to the checkout, session and connection generation', async () => {
	const id = 'a'.repeat(64);
	const signal = new AbortController().signal;
	using state = new Emitter<void>();
	const offers: (string[] | undefined)[] = [];
	const connection = {
		generation: 1, state: 'ready', onStateChange: state.event,
		request: async (definition: { method: 'git/worktree/changes' | 'git/sessionComparison'; }, params: { knownBaselines?: string[]; }) => {
			decodeAppServerRequestParams(definition.method, params);
			offers.push(params.knownBaselines);
			const reuse = params.knownBaselines?.includes(id);
			return decodeAppServerResult(definition.method, {
				kind: definition.method === 'git/sessionComparison' ? 'changes' : 'diff',
				files: [{
					path: 'note', originalPath: null, baselineId: id, original: reuse ? null : { kind: 'text', text: 'a\r\nold\r\n' },
					modified: { lineEdits: [{ start: 1, end: 2, replacement: reuse ? 'more' : 'edit' }], crlf: true, trimCompatible: true },
				}],
			});
		},
	};
	const service = new AppServerLocalGitService(connection as unknown as AppServerProtocolClient);
	const read = (root = '/repo') => service.readWorktreeChanges(root, 'diff', signal);
	const first = await read();
	assert.equal(first.kind, 'diff');
	const changed = await read();
	assert.equal(changed.kind, 'diff');
	assert.notEqual(changed.files[0]!.revision, first.files[0]!.revision);
	assert.deepEqual(changed.files[0]!.original, { kind: 'text', text: 'a\r\nold\r\n' });
	assert.deepEqual(changed.files[0]!.modified, { kind: 'text', text: 'a\r\nmore\r\n' });
	assert.deepEqual(changed.files[0]!.alignment?.spans, [[1, 2, 1, 2]]);
	await read('/other');
	const session = () => service.readSessionComparison({ sessionId: 'session', path: '/other' }, 'repo', { kind: 'uncommitted' }, signal);
	await session();
	await session();
	connection.generation++;
	await session();
	state.fire();
	await session();
	state.fire();
	assert.deepEqual(offers, [undefined, [id], undefined, undefined, [id], undefined, undefined]);
});

test('an evicted comparison retries the whole snapshot once and rejects unsolicited references', async () => {
	using state = new Emitter<void>();
	const signal = new AbortController().signal;
	let calls = 0;
	const id = 'b'.repeat(64);
	const service = new AppServerLocalGitService({
		generation: 1, state: 'ready', onStateChange: state.event,
		request: async (_: unknown, params: { knownBaselines?: string[]; }) => {
			calls++;
			if (calls === 2) {
				assert.deepEqual(params.knownBaselines, [id]);
				state.fire();
			}
			if (calls === 3) assert.equal(params.knownBaselines, undefined);
			return {
				kind: 'diff', files: [{
					path: 'note', originalPath: null, baselineId: calls === 4 ? 'c'.repeat(64) : id,
					original: calls % 2 === 0 ? null : { kind: 'text', text: 'old' },
					modified: { lineEdits: [{ start: 0, end: 1, replacement: String(calls) }], crlf: false, trimCompatible: true },
				}]
			};
		},
	} as unknown as AppServerProtocolClient);
	const read = () => service.readWorktreeChanges('/repo', 'diff', signal);
	await read();
	const retried = await read();
	assert.equal(retried.kind, 'diff');
	assert.deepEqual(retried.files[0]!.modified, { kind: 'text', text: '3' });
	await assert.rejects(read, /Unacknowledged/);
	assert.equal(calls, 4);
	state.fire();
});

test('comparison baseline offers stay within the entry and UTF-16 budgets and ignore cancelled reads', async () => {
	using state = new Emitter<void>();
	const controller = new AbortController();
	let calls = 0;
	const ids = Array.from({ length: 40 }, (_, i) => i.toString(16).padStart(64, '0'));
	const service = new AppServerLocalGitService({
		generation: 1, state: 'ready', onStateChange: state.event,
		request: async (_: unknown, params: { knownBaselines?: string[]; }) => {
			calls++;
			if (calls === 1) controller.abort();
			if (calls === 2) assert.equal(params.knownBaselines, undefined);
			if (calls === 3) assert.deepEqual(params.knownBaselines, ids.slice(-32));
			if (calls === 4) assert.deepEqual(params.knownBaselines, ids.slice(1, 3));
			return {
				kind: 'diff', files: (calls === 3 ? ids.slice(0, 3) : ids).map((baselineId, i) => ({
					path: String(i), originalPath: null, baselineId,
					original: { kind: 'text', text: 'x'.repeat(calls === 3 ? 2 * 1024 * 1024 : 1) },
					modified: { lineEdits: [{ start: 0, end: 1, replacement: 'edit' }], crlf: false, trimCompatible: true },
				}))
			};
		},
	} as unknown as AppServerProtocolClient);
	const read = (signal = new AbortController().signal) => service.readWorktreeChanges('/repo', 'diff', signal);
	await assert.rejects(read(controller.signal), { name: 'CancellationError' });
	await read();
	await read();
	await read();
	state.fire();
});

test('worktree choices use the captured workspace repositories and exclude unavailable or owned checkouts', async () => {
	const calls: unknown[] = [];
	const service = new AppServerLocalGitService({
		generation: 1, state: 'ready', onStateChange: Event.None,
		request: async (definition: { method: 'git/repositories' | 'git/worktree/list'; }, params: unknown) => {
			decodeAppServerRequestParams(definition.method, params);
			calls.push([definition.method, params]);
			if (definition.method === 'git/repositories') { return { repositories: [{ id: 'repo', label: 'Project', path: '.' }] }; }
			return {
				worktrees: [
					{ path: '/source', branch: 'main', current: true, state: 'ready' },
					{ path: '/review', branch: null, current: false, state: 'ready' },
					{ path: '/locked', branch: null, current: false, state: 'locked' },
					{ path: '/owned', branch: null, current: false, state: 'threadOwned' },
				]
			};
		},
	} as unknown as AppServerProtocolClient);
	assert.deepEqual(await service.listWorktrees(CancellationToken.None), [
		{ label: 'main', path: '/source', sourcePath: '/source' },
		{ label: 'Project', path: '/review', sourcePath: '/source' },
	]);
	assert.deepEqual(calls, [['git/repositories', {}], ['git/worktree/list', { repositoryId: 'repo' }]]);
});

test('worktrees for a draft outside the window use the selected source and exclude unavailable checkouts', async () => {
	const sourcePath = '/draft/repo';
	const service = new AppServerLocalGitService({
		generation: 1, state: 'ready', onStateChange: Event.None,
		request: async (definition: { method: string; }, params: unknown) => {
			assert.equal(definition.method, 'git/worktree/list');
			assert.deepEqual(params, { sourcePath });
			decodeAppServerRequestParams('git/worktree/list', params);
			return {
				worktrees: [
					{ path: '/resolved/repo', branch: 'main', current: true, state: 'ready' },
					{ path: '/review', branch: 'review', current: false, state: 'ready' },
					{ path: '/owned', branch: null, current: false, state: 'threadOwned' },
				]
			};
		},
	} as unknown as AppServerProtocolClient);
	assert.deepEqual(await service.listWorktrees(CancellationToken.None, sourcePath), [
		{ label: 'main', path: sourcePath, sourcePath },
		{ label: 'review', path: '/review', sourcePath },
	]);
});

test('worktree watchers ignore old connection notifications and release the current lease', async () => {
	using notifications = new Emitter<ServerNotification>();
	using states = new Emitter<AppServerProtocolClient['state']>();
	const calls: { method: string; watchId: string; sourcePath?: string; }[] = [];
	const connection = {
		generation: 1, state: 'ready' as AppServerProtocolClient['state'],
		onNotification: notifications.event, onStateChange: states.event,
		async request(definition: { method: 'git/worktree/watch' | 'git/worktree/unwatch'; }, params: { watchId: string; sourcePath?: string; }) {
			decodeAppServerRequestParams(definition.method, params);
			calls.push({ method: definition.method, ...params });
		},
	};
	const service = new AppServerLocalGitService(connection as unknown as AppServerProtocolClient);
	const events: string[] = [];
	using watch = service.watchWorktrees('/repo', event => events.push(event));
	await Promise.resolve();
	assert.equal(calls[0]?.sourcePath, '/repo');
	const firstId = calls[0]!.watchId;
	const notify = (watchId: string) => notifications.fire({ method: 'git/worktree/changed', params: { watchId, watching: true } });
	notify(firstId);
	connection.state = 'stopped';
	states.fire('stopped');
	connection.generation++;
	connection.state = 'ready';
	states.fire('ready');
	await Promise.resolve();
	const currentId = calls[1]!.watchId;
	assert.notEqual(currentId, firstId);
	notify(firstId);
	notify(currentId);
	assert.deepEqual(events, ['ready', 'changed', 'ready', 'changed']);
	watch.dispose();
	assert.deepEqual(calls.at(-1), { method: 'git/worktree/unwatch', watchId: currentId });
});

test('App local Git sends typed clone and cancellation requests with the same operation identity', async () => {
	const requests: unknown[] = [];
	const connection = {
		request: async (definition: { method: 'git/cloneTo' | 'git/cloneTo/cancel'; }, params: unknown, options: unknown) => {
			decodeAppServerRequestParams(definition.method, params);
			requests.push([definition.method, params, options]);
			return {};
		},
	} as unknown as AppServerProtocolClient;
	const service = new AppServerLocalGitService(connection);
	await service.clone('operation', 'https://example.test/plugin.git', '/workspace/new', 'release');
	await service.cancel('operation');
	assert.deepEqual(requests, [
		['git/cloneTo', { operationId: 'operation', url: 'https://example.test/plugin.git', targetPath: '/workspace/new', reference: 'release' }, { timeoutMs: 1_200_000 }],
		['git/cloneTo/cancel', { operationId: 'operation' }, undefined],
	]);
});

test('worktree handoff keeps status lightweight and decodes byte-exact snapshot contents', async () => {
	const identity = { repositoryId: 'f'.repeat(64), head: 'e'.repeat(40) };
	const requests: unknown[] = [];
	const sourcePath = '/worktree';
	const signal = new AbortController().signal;
	const service = new AppServerLocalGitService({
		generation: 1, state: 'ready',
		request: async (definition: { method: 'git/worktree/changes'; }, params: { query: string; }, options: { signal: AbortSignal; }) => {
			decodeAppServerRequestParams(definition.method, params);
			requests.push(params);
			assert.equal(options.signal, signal);
			if (params.query === 'status') return { kind: 'status', identity, changedPaths: ['data.bin'] };
			return {
				kind: 'snapshot', identity, unsupportedPaths: [],
				files: [{ path: 'data.bin', originalPath: null, original: { kind: 'missing' }, modified: { kind: 'binary', data: 'AP8J' } }],
			};
		},
	} as unknown as AppServerProtocolClient);
	assert.deepEqual(await service.readWorktreeEditStatus(sourcePath, signal), { ...identity, changedPaths: ['data.bin'] });
	assert.deepEqual(await service.readWorktreeEditSnapshot(sourcePath, signal), {
		...identity, unsupportedPaths: [],
		files: [{ path: 'data.bin', originalPath: null, original: null, modified: Uint8Array.of(0, 255, 9), omitted: false }],
	});
	assert.deepEqual(requests, [{ sourcePath, query: 'status' }, { sourcePath, query: 'snapshot' }]);
});

test('The generated local Git decoder rejects unbounded identities and arbitrary command arguments', () => {
	const params = { operationId: 'operation', url: 'url', targetPath: '/workspace/new', reference: null };
	assert.throws(() => decodeAppServerRequestParams('git/cloneTo', { ...params, operationId: 'x'.repeat(129) }));
	assert.throws(() => decodeAppServerRequestParams('git/cloneTo', { ...params, args: ['reset', '--hard'] }));
});

test('App local Git translates structured host cancellation into a domain cancellation error', async () => {
	const connection = { request: async () => { throw new AppServerRemoteError(-32800, 'cancelled', { kind: 'RequestCancelled' }); } } as unknown as AppServerProtocolClient;
	await assert.rejects(new AppServerLocalGitService(connection).clone('operation', 'url', '/workspace/new'), { name: 'CancellationError' });
});


test('Session repository contexts use the captured connection and retain typed metadata without transport DTOs', async () => {
	const { Event } = await import('../../../../base/common/event.js');
	const calls: unknown[] = [];
	const service = new AppServerLocalGitService({
		generation: 2, state: 'ready', onStateChange: Event.None,
		request: async (definition: { method: string; }, params: unknown) => {
			decodeAppServerRequestParams('git/repositoryContexts', params);
			calls.push([definition.method, params]);
			return { repositories: [{ id: 'same-repo', label: 'Repo', path: 'nested', rootPath: '/historical/nested', head: { type: 'detached', objectId: 'a'.repeat(40) }, targetBranch: 'main', remotes: [{ name: 'origin', identity: null }] }] };
		},
	} as unknown as AppServerProtocolClient);
	assert.deepEqual(await service.readRepositoryContexts({ sessionId: 'same-session', path: '/historical' }), [{
		id: 'same-repo', label: 'Repo', path: 'nested', rootPath: '/historical/nested',
		head: { type: 'detached', name: '', objectId: 'a'.repeat(40) }, targetBranch: 'main', remotes: [{ name: 'origin' }],
	}]);
	assert.deepEqual(calls, [['git/repositoryContexts', { sessionDirectory: { sessionId: 'same-session', path: '/historical' } }]]);
});

test('session repository contexts are empty when inspection is denied and propagate Git failures', async () => {
	let failure = new AppServerRemoteError(-32043, 'PermissionRequired', { kind: 'PermissionRequired' });
	const service = new AppServerLocalGitService({
		generation: 1, state: 'ready', onStateChange: Event.None, request: async () => { throw failure; },
	} as unknown as AppServerProtocolClient);
	const directory = { sessionId: 'session', path: '/history' };
	assert.deepEqual(await service.readRepositoryContexts(directory), []);
	failure = new AppServerRemoteError(-32061, 'GitOperationFailed', { kind: 'GitOperationFailed' });
	await assert.rejects(service.readRepositoryContexts(directory), error => error === failure);
});

test('repository reads retire on caller cancellation or connection replacement and cannot publish late snapshots', async () => {
	const { DeferredPromise } = await import('../../../../base/common/async.js');
	const { CancellationTokenSource } = await import('../../../../base/common/cancellation.js');
	const { Emitter } = await import('../../../../base/common/event.js');
	using changes = new Emitter<import('../../../agentHost/common/appServerApi.js').AppServerConnectionState>();
	let response = new DeferredPromise<unknown>();
	const service = new AppServerLocalGitService({
		generation: 1, state: 'ready', onStateChange: changes.event, request: () => response.p,
	} as unknown as AppServerProtocolClient);
	using source = new CancellationTokenSource();
	const first = service.readRepositoryContexts({ sessionId: 'session', path: '/repo' }, source.token);
	const cancelled = assert.rejects(first, { name: 'CancellationError' });
	source.cancel();
	await cancelled;
	await response.complete({ repositories: [] });
	response = new DeferredPromise<unknown>();
	const next = service.readRepositoryContexts({ sessionId: 'session', path: '/repo' });
	const retired = assert.rejects(next, { name: 'CancellationError' });
	changes.fire('restarting');
	await retired;
	await response.complete({ repositories: [] });
});
