import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'mocha';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import type { DesktopStorageUsage, DesktopStorageWatchEvent } from '../../common/profileStorageService.js';
import { DesktopStorageChannel } from '../../electron-main/desktopStorageChannel.js';

test('desktop chats get isolated directories and changing the parent leaves existing files intact', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-chat-folders-'));
	try {
		let parent = join(directory, 'original');
		using channel = new DesktopStorageChannel(directory, directory, '', async () => [], context => context === 'agent', assert.fail, undefined, {
			root: () => parent, choose: async () => parent = join(directory, 'changed'),
		});
		const ensure = (id: string) => channel.call<string>('agent', 'ensureChatFolder', id);
		await assert.rejects(channel.call('other', 'ensureChatFolder', 'chat'), TypeError);
		assert.equal(await channel.call('agent', 'chatFolderRoot', undefined), parent);
		const first = await ensure('../outside');
		assert.ok(first.startsWith(join(parent, 'Chat-')));
		await writeFile(join(first, 'note'), 'saved');
		assert.equal(await ensure('../outside'), first);
		assert.notEqual(await ensure('code'), first);
		await channel.call('agent', 'chooseChatFolder', undefined);
		assert.ok((await ensure('another')).startsWith(join(parent, 'Chat-')));
		assert.equal(await readFile(join(first, 'note'), 'utf8'), 'saved');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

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

		await channel.call('window:1', 'measure', { worktreeRoot: worktrees });
		await nextChange.p; // The external watch may have missed changes made during its registration.
		nextChange = new DeferredPromise<void>();
		await writeFile(join(worktrees, 'checkout-fixture'), 'worktree');
		await nextChange.p;
		assert.deepEqual(errors, []);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('desktop storage measures the active Artifact library separately from desktop and profile data', async () => {
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'ash-library-usage-')));
	try {
		const profile = join(directory, 'profile');
		let active = join(profile, 'Artifacts');
		await mkdir(active, { recursive: true });
		await writeFile(join(active, 'design'), 'abc');
		using channel = new DesktopStorageChannel(directory, profile, join(directory, 'state'), async () => [], () => true, error => assert.fail(error), () => active);
		const measure = () => channel.call<DesktopStorageUsage>('window:1', 'measure', { worktreeRoot: join(profile, 'worktrees') });
		const first = await measure();
		assert.equal(first.artifactBytes, 3);
		assert.equal(first.artifactsInProfile, true);
		active = join(directory, 'Artifacts');
		await mkdir(active);
		await writeFile(join(active, 'table'), '12345');
		const second = await measure();
		assert.equal(second.bytes, 0);
		assert.equal(second.artifactBytes, 5);
		assert.equal(second.artifactsInProfile, false);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('desktop storage excludes project copies inside desktop data and watches a relocated copy directory', async () => {
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'ash-desktop-project-usage-')));
	const desktop = join(directory, 'desktop');
	const profile = join(desktop, 'profile');
	const desktopCopies = join(desktop, 'copies');
	const externalCopies = join(directory, 'external copies');
	const worktreeRoot = join(profile, 'worktrees');
	try {
		await Promise.all([mkdir(worktreeRoot, { recursive: true }), mkdir(desktopCopies, { recursive: true }), mkdir(externalCopies)]);
		await Promise.all([writeFile(join(desktop, 'cache'), 'cache'), writeFile(join(desktopCopies, 'paper.pdf'), 'paper')]);
		using channel = new DesktopStorageChannel(desktop, profile, join(desktop, 'workbench-state.json'), async () => [], context => context === 'window:1', error => assert.fail(error));
		const request = { worktreeRoot, projectFilesRoot: desktopCopies };
		await assert.rejects(channel.call('window:2', 'measure', request), TypeError);
		await assert.rejects(channel.call('window:1', 'measure', { ...request, projectFilesRoot: 'relative' }), TypeError);
		const initial = await channel.call<DesktopStorageUsage>('window:1', 'measure', request);
		assert.equal(initial.bytes, 5);

		const ready = new DeferredPromise<void>();
		let changed = new DeferredPromise<void>();
		using watcher = channel.listen<DesktopStorageWatchEvent>('window:1', 'watchOverview', undefined)(event => {
			if (event === 'ready') void ready.complete();
			else void changed.complete();
		});
		await ready.p;
		const relocated = await channel.call<DesktopStorageUsage>('window:1', 'measure', { ...request, projectFilesRoot: externalCopies });
		assert.equal(relocated.bytes, 10, 'the old location counts toward desktop data again');
		await changed.p; // The newly watched root emits an event after attaching.
		changed = new DeferredPromise<void>();
		await writeFile(join(externalCopies, 'paper.pdf'), 'new copy');
		await changed.p;
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
