import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import type { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { InMemoryConfigurationService } from '../../../configuration/common/inMemoryConfigurationService.js';
import { projectMaterialFilesLocation, resolveProjectMaterialFilesDirectory } from '../../../projects/common/projectMaterialFiles.js';
import type { DesktopStorageMeasureRequest, DesktopStorageUsage } from '../../common/profileStorageService.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../common/storage.js';
import { DesktopProfileStorageService } from '../../electron-browser/desktopProfileStorageService.js';

const profile = URI.file('/profile');
const defaultProjectFilesRoot = resolveProjectMaterialFilesDirectory(profile, undefined).root.fsPath;
const newProjectFilesRoot = URI.file('/new project files').fsPath;
const savedUsageKey = 'sessions.deviceStorage.usage.v2';

function storageFixture(changes: Event<void>) {
	let serverReads = 0;
	let cachedBytes = 4_000;
	let blockedRead: DeferredPromise<DesktopStorageUsage> | undefined;
	const serverProjectFilesRoots: Array<string | undefined> = [];
	const desktopRequests: DesktopStorageMeasureRequest[] = [];
	const desktop: IChannel = {
		listen: <T>(event: string): Event<T> => {
			assert.equal(event, 'watchOverview');
			return (listener, thisArgs, disposables) => {
				const subscription = changes(() => listener.call(thisArgs, 'changed' as T), undefined, disposables);
				listener.call(thisArgs, 'ready' as T);
				return subscription;
			};
		},
		call: async <T>(command: string, value?: DesktopStorageMeasureRequest): Promise<T> => {
			if (command === 'clearCache') {
				cachedBytes = 0;
				return undefined as T;
			}
			assert.equal(command, 'measure');
			desktopRequests.push(value!);
			if (blockedRead) {
				const pending = blockedRead;
				blockedRead = undefined;
				return await pending.p as T;
			}
			return { root: '/desktop', bytes: cachedBytes, complete: true } as T;
		},
	};
	const connection = {
		onStateChange: () => Disposable.None,
		request: async (method: { readonly method: string; }, input: { readonly projectFilesRoot?: string; }) => {
			assert.equal(method.method, 'storage/overview');
			serverReads++;
			serverProjectFilesRoots.push(input.projectFilesRoot);
			return {
				profileRoot: '/profile', worktreeRoot: '/worktrees', worktreeBytes: 1_000,
				sessionBytes: 2_000, projectFilesBytes: input.projectFilesRoot === newProjectFilesRoot ? 7_000 : 500,
				otherBytes: 3_000, complete: true, worktrees: [],
			};
		},
	} as unknown as AppServerProtocolClient;
	return {
		desktop, connection, serverProjectFilesRoots, desktopRequests,
		get reads() { return serverReads; },
		set bytes(value: number) { cachedBytes = value; },
		blockNextRead: () => blockedRead = new DeferredPromise<DesktopStorageUsage>(),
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

test('device storage counts a profile library once and includes external artifact storage', async () => {
	const fixture = storageFixture(Event.None);
	using configuration = new InMemoryConfigurationService();
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, savedUsage().storage, configuration);
	for (const artifactsInProfile of [true, false]) {
		const pending = fixture.blockNextRead();
		const read = storage.refreshOverview();
		await pending.complete({ root: '/desktop', bytes: 25, artifactBytes: 500, artifactsInProfile, complete: true });
		const overview = await read;
		assert.equal(overview.artifactBytes, 500);
		assert.equal(overview.otherBytes, artifactsInProfile ? 2_500 : 3_000);
	}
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
	assert.equal(fixture.reads, 2, 'manual refresh does not wait for the background timer');
	await flushPromises();
	assert.equal(storage.overview.get()?.desktop?.bytes, 4_000);

	await storage.clearDesktopCache();
	assert.equal(fixture.reads, 3, 'cleanup immediately starts a new measurement');
	await flushPromises();
	assert.equal(storage.overview.get()?.desktop?.bytes, 0);
	await pending.complete({ root: '/desktop', bytes: 8_000, complete: true });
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
	await pending.complete({ root: '/desktop', bytes: 9_000, complete: true });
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
	assert.deepEqual(fixture.desktopRequests.map(request => request.projectFilesRoot), fixture.serverProjectFilesRoots);
	await pending.complete({ root: '/desktop', bytes: 600, complete: true });
	await superseded;
	assert.equal(storage.overview.get()?.desktop?.bytes, 4_000);
	assert.equal(JSON.parse(saved.values.get(savedUsageKey)!).projectFilesRoot, newProjectFilesRoot);

	using defaultConfiguration = new InMemoryConfigurationService();
	using restored = new DesktopProfileStorageService(fixture.desktop, fixture.connection, profile, saved.storage, defaultConfiguration);
	assert.equal(restored.overview.get(), undefined, 'an estimate from a different folder is never shown at startup');
});
