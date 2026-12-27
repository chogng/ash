import assert from 'node:assert/strict';
import { mkdir, mkdtemp, mkdtempDisposable, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'mocha';
import type { DesktopSessionFolder, DesktopStorageRoots } from '../../common/profileStorageService.js';
import { DesktopStorageChannel } from '../../electron-main/desktopStorageChannel.js';

test('opening a retained directory rejects other windows, relative paths and files', async () => {
	await using directory = await mkdtempDisposable(join(tmpdir(), 'ash-retained-'));
	const opened: string[] = [];
	using channel = new DesktopStorageChannel(directory.path, '', async () => [], context => context === 'agent', undefined, undefined,
		async path => { opened.push(path); return ''; });
	const file = join(directory.path, 'note');
	await writeFile(file, 'keep');
	await assert.rejects(channel.call('other', 'openWorktreeDirectory', directory.path), TypeError);
	await assert.rejects(channel.call('agent', 'openWorktreeDirectory', 'relative'), TypeError);
	await assert.rejects(channel.call('agent', 'openWorktreeDirectory', file), TypeError);
	assert.deepEqual(opened, []);
	await channel.call('agent', 'openWorktreeDirectory', directory.path);
	assert.deepEqual(opened, [directory.path]);
});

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

test('desktop project previews do not allocate and projects never adopt existing files, folders or symlinks', async () => {
	await using temp = await mkdtempDisposable(join(tmpdir(), 'ash-project-folders-'));
	let parent = join(temp.path, 'configured');
	using channel = new DesktopStorageChannel(temp.path, '', async () => [], context => context === 'agent', undefined, {
		root: () => parent, choose: async () => parent = join(temp.path, 'changed'),
	});
	const ensure = (id: string, name = 'New project', start = 1) =>
		channel.call<DesktopSessionFolder>('agent', 'ensureProjectFolder', { id, name, start });
	const preview = () => channel.call<string>('agent', 'previewProjectFolder', { name: 'New project', start: 1 });
	await assert.rejects(channel.call('other', 'ensureProjectFolder', { id: 'a', name: 'Private', start: 1 }), TypeError);
	await assert.rejects(channel.call('agent', 'ensureProjectFolder', { id: 'a', name: 'Private', start: -1 }), TypeError);
	assert.equal(await preview(), join(parent, 'New project'));
	assert.deepEqual(await readdir(temp.path), []);
	const first = await ensure('a');
	assert.deepEqual(first, { path: join(parent, 'New project'), created: true });
	await writeFile(join(first.path, 'note'), 'saved');
	await symlink(first.path, join(parent, 'New project 2'), 'junction');
	await writeFile(join(parent, 'New project 3'), 'saved');
	assert.equal(await preview(), join(parent, 'New project 4'));
	const pair = await Promise.all([ensure('b'), ensure('c')]);
	assert.deepEqual(pair.map(folder => basename(folder.path)).sort(), ['New project 4', 'New project 5']);
	assert.equal(basename((await ensure('d', 'New project', 7)).path), 'New project 7');
	assert.equal(basename((await ensure('custom', '专题 My App')).path), '专题 My App');
	for (const name of ['..', '../outside', 'a/b', 'C:\\data', 'CON.txt', '🚀'.repeat(130)]) {
		const created = await ensure(name, name);
		assert.equal(dirname(created.path), parent);
		assert.ok(Buffer.byteLength(basename(created.path)) <= 255);
	}
	await channel.call('agent', 'chooseChatFolder', undefined);
	assert.deepEqual(await ensure('a'), { path: first.path, created: false });
	assert.equal((await ensure('new')).path, join(parent, 'New project'));
	const session = await channel.call<DesktopSessionFolder>('agent', 'ensureSessionFolder', { id: 'a', title: 'New project' });
	assert.notEqual(session.path, first.path);
	assert.equal(await readFile(join(first.path, 'note'), 'utf8'), 'saved');
	await rm(first.path, { recursive: true });
	await mkdir(join(temp.path, 'other'));
	await symlink(join(temp.path, 'other'), first.path, 'junction');
	await assert.rejects(ensure('a'), /Invalid chat folder/);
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
