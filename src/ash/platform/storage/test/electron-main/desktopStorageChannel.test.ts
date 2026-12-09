import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'mocha';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import type { DesktopStorageWatchEvent } from '../../common/profileStorageService.js';
import { DesktopStorageChannel } from '../../electron-main/desktopStorageChannel.js';

test('desktop cleanup clears only HTTP and code caches, joins concurrent requests, and can be retried', async () => {
	let failCodeCache = true;
	const calls: string[] = [];
	const sessions = ['desktop', 'browser'].map(name => ({
		clearCache: async () => { calls.push(`${name}:HTTP`); },
		clearCodeCaches: async (options: { urls?: string[]; }) => {
			assert.deepEqual(options.urls, []);
			calls.push(`${name}:code`);
			if (failCodeCache && name === 'desktop') throw new Error('Code cache unavailable');
		},
	}));
	using channel = new DesktopStorageChannel('/desktop', '/profile', '/desktop/workbench-state.json', async () => sessions, () => false, error => assert.fail(error));

	await assert.rejects(channel.call('window:1', 'clearCache', { path: '/profile' }), TypeError);
	assert.deepEqual(calls, [], 'the caller cannot supply a cleanup target');

	const first = channel.call('window:1', 'clearCache', undefined);
	const second = channel.call('window:2', 'clearCache', undefined);
	await Promise.all([assert.rejects(first, AggregateError), assert.rejects(second, AggregateError)]);
	const expected = ['desktop:HTTP', 'desktop:code', 'browser:HTTP', 'browser:code'];
	assert.deepEqual(calls, expected);

	failCodeCache = false;
	await channel.call('window:2', 'clearCache', undefined);
	assert.deepEqual(calls, [...expected, ...expected]);
});

test('storage watchers publish readiness, then detect desktop, profile and external worktree changes', async () => {
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'ash-desktop-storage-watch-')));
	const desktop = join(directory, 'desktop');
	const profile = join(desktop, 'profile');
	const worktrees = join(directory, 'worktrees');
	try {
		await Promise.all([mkdir(profile, { recursive: true }), mkdir(worktrees)]);
		const errors: string[] = [];
		const workbenchStatePath = join(desktop, 'workbench-state.json');
		await writeFile(workbenchStatePath, '{}');
		using channel = new DesktopStorageChannel(desktop, profile, workbenchStatePath, async () => [], context => context === 'window:1', error => errors.push(error));
		assert.throws(() => channel.listen('window:2', 'watchOverview', undefined), TypeError);
		const ready = new DeferredPromise<void>();
		let nextChange = new DeferredPromise<void>();
		using watcher = channel.listen<DesktopStorageWatchEvent>('window:1', 'watchOverview', undefined)(event => {
			if (event === 'ready') void ready.complete();
			else void nextChange.complete();
		});
		await ready.p;
		assert.equal(nextChange.isSettled, false);
		await writeFile(join(profile, 'fixture.json'), '{}');
		await nextChange.p;
		nextChange = new DeferredPromise<void>();

		const temporary = `${workbenchStatePath}.${process.pid}.tmp`;
		await writeFile(temporary, '{"version":2}');
		await rename(temporary, workbenchStatePath);
		await timeout(200);
		assert.equal(nextChange.isSettled, false, 'persisting a snapshot does not invalidate its own estimate');

		await writeFile(join(desktop, 'cache-fixture'), 'desktop');
		await nextChange.p;
		nextChange = new DeferredPromise<void>();

		await channel.call('window:1', 'measure', worktrees);
		await nextChange.p; // The external watch may have missed changes made during its registration.
		nextChange = new DeferredPromise<void>();
		await writeFile(join(worktrees, 'checkout-fixture'), 'worktree');
		await nextChange.p;
		assert.deepEqual(errors, []);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
