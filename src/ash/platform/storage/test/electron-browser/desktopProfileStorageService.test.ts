import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import type { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { InMemoryConfigurationService } from '../../../configuration/common/inMemoryConfigurationService.js';
import { projectMaterialFilesLocation, resolveProjectMaterialFilesDirectory } from '../../../projects/common/projectMaterialFiles.js';
import type { DesktopStorageRoots } from '../../common/profileStorageService.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../common/storage.js';
import { DesktopProfileStorageService } from '../../electron-browser/desktopProfileStorageService.js';

const profile = URI.file('/profile');
const defaultProjectFilesRoot = resolveProjectMaterialFilesDirectory(profile, undefined).root.fsPath;
const newProjectFilesRoot = URI.file('/new project files').fsPath;
const savedUsageKey = 'sessions.deviceStorage.usage.v2';

function storageFixture(changes: Event<void>, initial: 'ready' | 'unavailable' = 'ready', states: Event<string> = Event.None) {
	let serverReads = 0;
	let cachedBytes = 4_000;
	let blockedRead: DeferredPromise<{ desktopBytes: number; artifactBytes?: number; }> | undefined;
	const serverProjectFilesRoots: Array<string | undefined> = [];
	const desktopRequests: string[] = [];
	const desktop: IChannel = {
		listen: () => { throw new Error('Storage watches belong to the server'); },
		call: async <T>(command: string, value?: string): Promise<T> => {
			if (command === 'clearCache') {
				cachedBytes = 0;
				return undefined as T;
			}
			if (command === 'storageRoots') return { desktopRoot: '/desktop', workbenchStatePath: '/desktop/state', artifactRoot: '/library' } as T;
			assert.equal(command, 'worktreeAvailableBytes');
			desktopRequests.push(value!);
			return 42 as T;
		},
	};
	const connection = {
		state: 'ready', generation: 1,
		onStateChange: states,
		onNotification: Event.map(changes, () => ({ method: 'storage/changed', params: {} })),
		request: async (method: { readonly method: string; }, input: DesktopStorageRoots & { readonly projectFilesRoot?: string; }) => {
			assert.equal(method.method, 'storage/overview');
			assert.equal(input.desktopRoot, '/desktop');
			assert.equal(input.workbenchStatePath, '/desktop/state');
			assert.equal(input.artifactRoot, '/library');
			serverReads++;
			serverProjectFilesRoots.push(input.projectFilesRoot);
			const pending = blockedRead;
			blockedRead = undefined;
			const measured = pending ? await pending.p : { desktopBytes: cachedBytes };
			return {
				profileRoot: '/profile', worktreeRoot: '/worktrees', worktreeBytes: 1_000,
				sessionBytes: 2_000, projectFilesBytes: input.projectFilesRoot === newProjectFilesRoot ? 7_000 : 500,
				...measured, watching: initial === 'ready', otherBytes: 3_000, complete: true, worktrees: [],
			};
		},
	} as unknown as AppServerProtocolClient;
	return {
		desktop, connection, serverProjectFilesRoots, desktopRequests,
		get reads() { return serverReads; },
		set bytes(value: number) { cachedBytes = value; },
		blockNextRead: () => blockedRead = new DeferredPromise<{ desktopBytes: number; artifactBytes?: number; }>(),
	};
}

const flushPromises = () => new Promise<void>(resolve => setImmediate(resolve));

function savedUsage() {
	const values = new Map<string, string>();
	const storage = {
		get(key: string, scope: StorageScope, fallback?: string): string | undefined {
			assert.equal(scope, StorageScope.APPLICATION);
			return values.get(key) ?? fallback;
		},
		store(key: string, value: string, scope: StorageScope, target: StorageTarget): void {
			assert.equal(scope, StorageScope.APPLICATION);
			assert.equal(target, StorageTarget.MACHINE);
			values.set(key, value);
		},
	} as IStorageService;
	return { storage, values };
}

test('retained directory deletion forwards the reviewed revision and never discards a protected directory', async () => {
	const fixture = storageFixture(Event.None);
	const calls: unknown[] = [];
	const directory = { title: 'One', reason: 'changes', discardRevision: 'revision', path: '/checkout' };
	const connection = {
		...fixture.connection,
		request: async (method: { method: string; }, params: unknown) => {
			calls.push([method.method, params]);
			return { items: [directory] };
		},
	} as unknown as AppServerProtocolClient;
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, connection, profile, savedUsage().storage, configuration);
	const [item] = await storage.readRetainedDirectories(['one']);
	await assert.rejects(storage.discardRetainedDirectory({ ...item, reason: 'shared', discardRevision: null }));
	await storage.discardRetainedDirectory(item);
	assert.deepEqual(calls, [
		['storage/worktree/retained', { sessionIds: ['one'] }],
		['storage/worktree/discardRetained', { path: '/checkout', expectedRevision: 'revision', confirmed: true }],
	]);
});

test('device storage uses server totals without subtracting the library twice', async () => {
	const fixture = storageFixture(Event.None);
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, savedUsage().storage, configuration);
	const pending = fixture.blockNextRead();
	const read = storage.refreshOverview();
	await pending.complete({ desktopBytes: 25, artifactBytes: 500 });
	const overview = await read;
	assert.equal(overview.artifactBytes, 500);
	assert.equal(overview.otherBytes, 3_000);
	assert.equal(overview.worktreeAvailableBytes, 42);
	assert.deepEqual(overview.desktop, { root: '/desktop', bytes: 25 });
});

test('unavailable watches allow measurement without reusing stale totals', async () => {
	const fixture = storageFixture(Event.None, 'unavailable');
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, savedUsage().storage, configuration);
	const signal = new AbortController().signal;
	assert.equal((await storage.readOverview(signal)).desktop?.bytes, 4_000);
	fixture.bytes = 8_000;
	assert.equal((await storage.readOverview(signal)).desktop?.bytes, 8_000);
	assert.equal(fixture.reads, 2);
});

test('reconnecting starts a fresh storage subscription before reusing cached totals', async () => {
	using states = new Emitter<string>();
	const fixture = storageFixture(Event.None, 'ready', states.event);
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, savedUsage().storage, configuration);
	const signal = new AbortController().signal;
	await storage.readOverview(signal);
	states.fire('disconnected');
	fixture.bytes = 6_000;
	states.fire('ready');
	assert.equal((await storage.readOverview(signal)).desktop?.bytes, 6_000);
	await storage.readOverview(signal);
	assert.equal(fixture.reads, 2);
});

test('device storage reuses a snapshot and only measures again after grouped changes', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	using restoreTimers = toDisposable(() => mock.timers.reset());
	using changes = new Emitter<void>();
	const fixture = storageFixture(changes.event);
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, savedUsage().storage, configuration);
	const signal = new AbortController().signal;
	let updates = 0;
	using listener = storage.overview.onDidChange(() => { updates++; });

	const first = await storage.readOverview(signal);
	for (let attempt = 0; attempt < 3; attempt++) {
		assert.equal(await storage.readOverview(signal), first);
		mock.timers.tick(10_000);
		await flushPromises();
	}
	assert.equal(fixture.reads, 1);
	assert.equal(updates, 1);

	changes.fire();
	changes.fire();
	mock.timers.tick(1_000);
	await flushPromises();
	assert.equal(fixture.reads, 2);
	assert.equal(storage.overview.get(), first, 'identical estimates retain the existing snapshot');
	assert.equal(updates, 1);

	fixture.bytes = 8_000;
	changes.fire();
	assert.equal(storage.overview.get(), first, 'a pending refresh keeps the previous estimate available');
	mock.timers.tick(1_000);
	await flushPromises();
	assert.equal(storage.overview.get()?.desktop?.bytes, 8_000);
	assert.equal(updates, 2);
	assert.equal(fixture.reads, 3);
});

test('manual refresh and cache cleanup measure immediately and discard superseded results', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	using restoreTimers = toDisposable(() => mock.timers.reset());
	using changes = new Emitter<void>();
	const fixture = storageFixture(changes.event);
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, savedUsage().storage, configuration);
	await storage.readOverview(new AbortController().signal);

	fixture.bytes = 8_000;
	changes.fire();
	const pending = fixture.blockNextRead();
	const interrupted = assert.rejects(storage.refreshOverview(), { name: 'CancellationError' });
	await flushPromises();
	assert.equal(fixture.reads, 2, 'manual refresh does not wait for the background timer');
	assert.equal(storage.overview.get()?.desktop?.bytes, 4_000);

	await storage.clearDesktopCache();
	await flushPromises();
	assert.equal(fixture.reads, 3, 'cleanup immediately starts a new measurement');
	assert.equal(storage.overview.get()?.desktop?.bytes, 0);
	await pending.complete({ desktopBytes: 8_000 });
	await interrupted;
	mock.timers.tick(10_000);
	await flushPromises();
	assert.equal(fixture.reads, 3, 'manual work consumes the earlier scheduled refresh');
	assert.equal(storage.overview.get()?.desktop?.bytes, 0);
});

test('a restarted storage service shows saved totals while it checks for offline changes', async () => {
	const saved = savedUsage();
	const signal = new AbortController().signal;
	const first = storageFixture(Event.None);
	using configuration = new InMemoryConfigurationService();
	{
		using storage = new DesktopProfileStorageService(first.desktop, first.connection, profile, saved.storage, configuration);
		await storage.readOverview(signal);
		assert.equal(first.reads, 1);
	}

	const record = JSON.parse(saved.values.get(savedUsageKey)!);
	assert.equal(record.desktop.bytes, 4_000);
	assert.equal(record.projectFilesBytes, 500);
	assert.equal(record.projectFilesRoot, defaultProjectFilesRoot);
	assert.equal('worktrees' in record, false);
	assert.equal('worktreeAvailableBytes' in record, false);

	const second = storageFixture(Event.None);
	using restored = new DesktopProfileStorageService(second.desktop, second.connection, profile, saved.storage, configuration);
	assert.equal(second.reads, 0);
	assert.equal(restored.overview.get()?.desktop?.bytes, 4_000);
	const pending = second.blockNextRead();
	const checked = restored.readOverview(signal);
	await flushPromises();
	assert.equal(restored.overview.get()?.desktop?.bytes, 4_000);
	await pending.complete({ desktopBytes: 9_000 });
	assert.equal((await checked).desktop?.bytes, 9_000);
	assert.equal(restored.overview.get()?.desktop?.bytes, 9_000);
	assert.equal(JSON.parse(saved.values.get(savedUsageKey)!).desktop.bytes, 9_000);
	await restored.readOverview(signal);
	assert.equal(second.reads, 1);
});

test('invalid saved totals are ignored and replaced by the first measurement', async () => {
	const saved = savedUsage();
	saved.values.set(savedUsageKey, JSON.stringify({
		profileRoot: '/profile', worktreeRoot: '/worktrees', desktop: { root: '/desktop', bytes: -1 },
		worktreeBytes: 1_000, sessionBytes: 2_000, projectFilesRoot: defaultProjectFilesRoot, projectFilesBytes: 500, otherBytes: 3_000, complete: true,
	}));
	const fixture = storageFixture(Event.None);
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, saved.storage, configuration);
	assert.equal(storage.overview.get(), undefined);
	await storage.readOverview(new AbortController().signal);
	assert.equal(storage.overview.get()?.desktop?.bytes, 4_000);
	assert.equal(JSON.parse(saved.values.get(savedUsageKey)!).desktop.bytes, 4_000);
});

test('changing the copy directory immediately replaces the estimate and cancels a scan of the previous path', async () => {
	const saved = savedUsage();
	const fixture = storageFixture(Event.None);
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, saved.storage, configuration);
	const signal = new AbortController().signal;
	assert.equal((await storage.readOverview(signal)).projectFilesBytes, 500);
	const pending = fixture.blockNextRead();
	const superseded = assert.rejects(storage.refreshOverview(), { name: 'CancellationError' });
	await flushPromises();

	await configuration.updateValue(projectMaterialFilesLocation, { path: newProjectFilesRoot, authority: resolveProjectMaterialFilesDirectory(profile, undefined).authority });
	assert.equal(storage.overview.get(), undefined);
	assert.equal((await storage.readOverview(signal)).projectFilesBytes, 7_000);
	assert.deepEqual(fixture.serverProjectFilesRoots, [defaultProjectFilesRoot, defaultProjectFilesRoot, newProjectFilesRoot]);
	assert.deepEqual(fixture.desktopRequests, ['/worktrees', '/worktrees']);
	await pending.complete({ desktopBytes: 600 });
	await superseded;
	assert.equal(storage.overview.get()?.desktop?.bytes, 4_000);
	assert.equal(JSON.parse(saved.values.get(savedUsageKey)!).projectFilesRoot, newProjectFilesRoot);

	using defaultConfiguration = new InMemoryConfigurationService();
	using restored = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, saved.storage, defaultConfiguration);
	assert.equal(restored.overview.get(), undefined, 'an estimate from a different folder is never shown at startup');
});
