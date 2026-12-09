import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import type { DesktopStorageUsage } from '../../common/profileStorageService.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../common/storage.js';
import { DesktopProfileStorageService } from '../../electron-browser/desktopProfileStorageService.js';

function storageFixture(changes: Event<void>) {
	let serverReads = 0;
	let cachedBytes = 4_000;
	let blockedRead: DeferredPromise<DesktopStorageUsage> | undefined;
	const desktop: IChannel = {
		listen: <T>(event: string): Event<T> => {
			assert.equal(event, 'watchOverview');
			return (listener, thisArgs, disposables) => {
				const subscription = changes(() => listener.call(thisArgs, 'changed' as T), undefined, disposables);
				listener.call(thisArgs, 'ready' as T);
				return subscription;
			};
		},
		call: async <T>(command: string): Promise<T> => {
			if (command === 'clearCache') {
				cachedBytes = 0;
				return undefined as T;
			}
			assert.equal(command, 'measure');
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
		request: async (method: { readonly method: string; }) => {
			assert.equal(method.method, 'storage/overview');
			serverReads++;
			return {
				profileRoot: '/profile', worktreeRoot: '/worktrees', worktreeBytes: 1_000,
				sessionBytes: 2_000, otherBytes: 3_000, complete: true, worktrees: [],
			};
		},
	} as unknown as AppServerProtocolClient;
	return {
		desktop, connection,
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

test('device storage reuses a snapshot and only measures again after grouped changes', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	using restoreTimers = toDisposable(() => mock.timers.reset());
	using changes = new Emitter<void>();
	const fixture = storageFixture(changes.event);
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, savedUsage().storage);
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
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, savedUsage().storage);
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
	{
		using storage = new DesktopProfileStorageService(first.desktop, first.connection, saved.storage);
		await storage.readOverview(signal);
		assert.equal(first.reads, 1);
	}

	const record = JSON.parse(saved.values.get('sessions.deviceStorage.usage.v1')!);
	assert.equal(record.desktop.bytes, 4_000);
	assert.equal('worktrees' in record, false);
	assert.equal('worktreeAvailableBytes' in record, false);

	const second = storageFixture(Event.None);
	using restored = new DesktopProfileStorageService(second.desktop, second.connection, saved.storage);
	assert.equal(second.reads, 0);
	assert.equal(restored.overview.get()?.desktop?.bytes, 4_000);
	const pending = second.blockNextRead();
	const checked = restored.readOverview(signal);
	await flushPromises();
	assert.equal(restored.overview.get()?.desktop?.bytes, 4_000);
	await pending.complete({ root: '/desktop', bytes: 9_000, complete: true });
	assert.equal((await checked).desktop?.bytes, 9_000);
	assert.equal(restored.overview.get()?.desktop?.bytes, 9_000);
	assert.equal(JSON.parse(saved.values.get('sessions.deviceStorage.usage.v1')!).desktop.bytes, 9_000);
	await restored.readOverview(signal);
	assert.equal(second.reads, 1);
});

test('invalid saved totals are ignored and replaced by the first measurement', async () => {
	const saved = savedUsage();
	const key = 'sessions.deviceStorage.usage.v1';
	saved.values.set(key, JSON.stringify({
		profileRoot: '/profile', worktreeRoot: '/worktrees', desktop: { root: '/desktop', bytes: -1 },
		worktreeBytes: 1_000, sessionBytes: 2_000, otherBytes: 3_000, complete: true,
	}));
	const fixture = storageFixture(Event.None);
	using storage = new DesktopProfileStorageService(fixture.desktop, fixture.connection, saved.storage);
	assert.equal(storage.overview.get(), undefined);
	await storage.readOverview(new AbortController().signal);
	assert.equal(storage.overview.get()?.desktop?.bytes, 4_000);
	assert.equal(JSON.parse(saved.values.get(key)!).desktop.bytes, 4_000);
});
