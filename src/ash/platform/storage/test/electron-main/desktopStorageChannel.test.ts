import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'mocha';
import type { DesktopSessionFolder, DesktopStorageRoots } from '../../common/profileStorageService.js';
import { DesktopStorageChannel } from '../../electron-main/desktopStorageChannel.js';

test('desktop chats get isolated directories and changing the parent leaves existing files intact', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-chat-folders-'));
	try {
		let parent = join(directory, 'original');
		using channel = new DesktopStorageChannel(directory, '', async () => [], context => context === 'agent', undefined, {
			root: () => parent, choose: async () => parent = join(directory, 'changed'),
		});
		const ensure = (id: string, title = '../创建一个 CSV 文件') => channel.call<DesktopSessionFolder>('agent', 'ensureSessionFolder', { id, title });
		await assert.rejects(channel.call('other', 'ensureSessionFolder', { id: 'chat' }), TypeError);
		assert.equal(await channel.call('agent', 'chatFolderRoot', undefined), parent);
		const { path: first, created } = await ensure('../outside');
		assert.equal(created, true);
		assert.match(first.slice(parent.length), /^[\\/]\d{4}-\d{2}-\d{2}[\\/]创建一个-csv-文件$/u);
		await writeFile(join(first, 'note'), 'saved');
		assert.deepEqual(await ensure('../outside', 'renamed'), { path: first, created: false });
		const concurrent = await Promise.all([ensure('code'), ensure('code')]);
		assert.equal(concurrent[0].path, first + '-2');
		const collisions = await Promise.all([ensure('first'), ensure('second')]);
		assert.deepEqual(collisions.map(folder => folder.path).sort(), [first + '-3', first + '-4']);
		assert.ok(collisions.every(folder => folder.created));
		assert.ok((await ensure('empty', '../🚀')).path.endsWith('new-chat'));
		assert.ok((await ensure('device', 'CON')).path.endsWith('new-chat-2'));
		assert.equal(concurrent[0].path, concurrent[1].path);
		assert.equal(concurrent.filter(folder => folder.created).length, 1);
		await channel.call('agent', 'chooseChatFolder', undefined);
		const changed = await ensure('another');
		assert.ok(changed.path.startsWith(parent));
		assert.equal(changed.created, true);
		await rm(changed.path, { recursive: true });
		await symlink(first, changed.path, 'junction');
		await assert.rejects(ensure('another'), /Invalid chat folder/);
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
	using channel = new DesktopStorageChannel('/desktop', '/desktop/User/globalStorage/state.vscdb', async () => sessions, () => false);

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

test('only the owning window can request the active desktop and Artifact roots', async () => {
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'ash-library-usage-')));
	try {
		let active = join(directory, 'profile', 'Artifacts');
		using channel = new DesktopStorageChannel(directory, join(directory, 'state'), async () => [], context => context === 'window:1', () => active);
		await assert.rejects(channel.call('window:2', 'storageRoots', undefined), TypeError);
		const roots = () => channel.call<DesktopStorageRoots>('window:1', 'storageRoots', undefined);
		assert.deepEqual(await roots(), { desktopRoot: directory, workbenchStatePath: join(directory, 'state'), artifactRoot: active });
		active = join(directory, 'Artifacts');
		assert.equal((await roots()).artifactRoot, active);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('only the owning window can query free space for an absolute worktree root', async () => {
	using channel = new DesktopStorageChannel(tmpdir(), '', async () => [], context => context === 'window:1');
	await assert.rejects(channel.call('window:2', 'worktreeAvailableBytes', tmpdir()), TypeError);
	await assert.rejects(channel.call('window:1', 'worktreeAvailableBytes', 'relative'), TypeError);
	assert.ok(await channel.call<number>('window:1', 'worktreeAvailableBytes', tmpdir()) >= 0);
});
