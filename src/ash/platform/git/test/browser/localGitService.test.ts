import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { AppServerLocalGitService } from '../../browser/appServerLocalGitService.js';
import { decodeAppServerRequestParams } from '../../../../../../.build/protocol/typescript/AppServerProtocolDecoder.js';
import { AppServerRemoteError } from '../../../agentHost/common/appServerError.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import type { ServerNotification } from '../../../../../../.build/protocol/typescript/index.js';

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
