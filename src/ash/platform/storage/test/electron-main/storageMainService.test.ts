import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { StorageScope, StorageTarget } from '../../common/storage.js';
import { type IStorageIdentity, type IStorageSnapshot, validateStorageSnapshot } from '../../common/storageIpc.js';
import { StorageMainService } from '../../electron-main/storageMainService.js';
import { StorageDatabaseChannel } from '../../electron-main/storageIpc.js';

suite('Desktop storage owner', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const application: IStorageIdentity = { scope: StorageScope.APPLICATION, id: 'application' };
	const entry = (value: string) => ({ value, target: StorageTarget.MACHINE });

	test('inspecting restoration candidates does not create storage or consume its new-workspace defaults', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			using storage = new StorageMainService(join(directory, 'User'));
			await storage.initialize();
			const workspace = { scope: StorageScope.WORKSPACE, id: 'new-workspace' };
			assert.equal(await storage.getItemsIfExists(workspace), undefined);
			assert.equal((await storage.getItems(workspace)).isNew, true);
			await storage.updateItems(workspace, 'checkpoint', entry('saved'));
			assert.equal((await storage.getItemsIfExists(workspace))?.entries.checkpoint?.value, 'saved');
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('close captures participant writes before rejecting late mutations', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			const file = join(directory, 'User');
			using storage = new StorageMainService(file);
			await storage.initialize();
			await storage.getItems(application);
			let saves = 0;
			let saving: Promise<unknown> | undefined;
			using listener = storage.onWillSaveState(() => { saves++; saving = storage.updateItems(application, 'participant', entry('last change')); });
			await storage.close();
			await saving;
			await storage.close();
			assert.equal(saves, 1);
			using restored = new StorageMainService(file);
			await restored.initialize();
			assert.equal((await restored.getItems(application)).entries.participant.value, 'last change');
			assert.throws(() => storage.updateItems(application, 'late', entry('rejected')), /closing/);
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('startup and close drain queued writes even before initialization resolves', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			using storage = new StorageMainService(directory);
			const initializing = storage.initialize();
			const creating = storage.getItems(application);
			const updating = storage.updateItems(application, 'saved', entry('after'));
			const closing = storage.close();
			assert.equal(storage.close(), closing);
			await closing;
			await Promise.all([initializing, creating, updating]);
			assert.throws(() => storage.updateItems(application, 'late', entry('late')), /storage is closing/);
			using restored = new StorageMainService(directory);
			await Promise.all([restored.initialize(), restored.initialize()]);
			assert.deepEqual({ ...(await restored.getItems(application)).entries }, { saved: entry('after') });
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('SQLite isolates scoped keys, preserves targets and revisions and ignores retired JSON', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			const root = join(directory, 'User');
			await writeFile(join(directory, 'workbench-state.json'), 'retired');
			const identities = [application, { scope: StorageScope.PROFILE, id: 'default' }, { scope: StorageScope.PROFILE, id: 'code-sessions' },
				{ scope: StorageScope.WORKSPACE, id: 'sessions' }, { scope: StorageScope.WORKSPACE, id: '../outside' }, { scope: StorageScope.WORKSPACE, id: 'Sessions' }];
			using storage = new StorageMainService(root);
			await storage.initialize();
			for (const identity of identities) {
				assert.equal((await storage.getItems(identity)).isNew, true);
				await storage.updateItems(identity, '__proto__', { value: identity.id, target: StorageTarget.USER });
				await storage.updateItems(identity, 'remove', entry('obsolete'));
				await storage.updateItems(identity, 'remove', null);
			}
			await storage.close();
			for (const folder of ['globalStorage', 'profiles/code-sessions/globalStorage', 'workspaceStorage/sessions']) {
				assert.equal((await readFile(join(root, folder, 'state.vscdb'))).subarray(0, 15).toString(), 'SQLite format 3');
			}
			assert.ok(!(await readdir(root)).includes('outside'));
			using restored = new StorageMainService(root);
			await restored.initialize();
			for (const identity of identities) {
				const snapshot = await restored.getItems(identity);
				assert.equal(snapshot.isNew, false);
				assert.equal(snapshot.revision, 3);
				assert.deepEqual(Object.entries(snapshot.entries), [['__proto__', { value: identity.id, target: StorageTarget.USER }]]);
			}
			assert.equal(await readFile(join(directory, 'workbench-state.json'), 'utf8'), 'retired');
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('close before initialization rejects startup without creating a storage file', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			const file = join(directory, 'unused', 'User');
			using storage = new StorageMainService(file);
			await storage.close();
			const failure: unknown = await storage.initialize().catch(error => error);
			assert.ok(failure instanceof Error);
			assert.match(failure.message, /storage is closing/);
			await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('initialization after disposal returns a rejection that catch can handle', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			const file = join(directory, 'unused', 'User');
			using storage = new StorageMainService(file);
			storage.dispose();
			const failure: unknown = await storage.initialize().catch(error => error);
			assert.ok(failure instanceof ReferenceError);
			await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('initialization failures remain visible and close drains the failed startup', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			const file = join(directory, 'User');
			const folder = join(file, 'globalStorage');
			await mkdir(folder, { recursive: true });
			const path = join(folder, 'state.vscdb');
			await writeFile(path, 'invalid');
			using storage = new StorageMainService(file);
			const initializing = storage.initialize();
			const closing = storage.close();
			await assert.rejects(initializing, /not a database/);
			await closing;
			assert.equal(await readFile(path, 'utf8'), 'invalid');
			await assert.rejects(storage.initialize(), /not a database/);
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('a rejected mutation does not poison flush or writes to another scope', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			const file = join(directory, 'User');
			using storage = new StorageMainService(file);
			await storage.initialize();
			await storage.getItems(application);
			await storage.updateItems(application, 'saved', entry('retained'));
			await assert.rejects(storage.updateItems({ scope: StorageScope.PROFILE, id: 'unknown' }, 'saved', entry('conflict')), /not been initialized/);
			await storage.flush();
			const workspace: IStorageIdentity = { scope: StorageScope.WORKSPACE, id: 'research' };
			await storage.getItems(workspace);
			await storage.updateItems(workspace, 'layout', entry('saved'));
			await storage.flush();
			await storage.close();
			using restored = new StorageMainService(file);
			await restored.initialize();
			assert.deepEqual({ ...(await restored.getItems(application)).entries }, { saved: entry('retained') });
			assert.deepEqual({ ...(await restored.getItems(workspace)).entries }, { layout: entry('saved') });
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('a disk write failure preserves durable data and later writes can be flushed', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			const file = join(directory, 'User');
			using storage = new StorageMainService(file);
			await storage.initialize();
			await storage.getItems(application);
			await storage.updateItems(application, 'saved', entry('retained'));
			const database = new DatabaseSync(join(file, 'globalStorage', 'state.vscdb'));
			const changes: IStorageSnapshot[] = [];
			using listener = storage.onDidChangeStorage(snapshot => changes.push(snapshot));
			try {
				database.exec('BEGIN IMMEDIATE');
				await assert.rejects(storage.updateItems(application, 'saved', entry('failed')), /locked/);
				await storage.flush();
				assert.equal((await storage.getItems(application)).entries.saved.value, 'retained');
				assert.deepEqual(changes, []);
			} finally { database.close(); }
			const workspace: IStorageIdentity = { scope: StorageScope.WORKSPACE, id: 'research' };
			await storage.getItems(workspace);
			await storage.updateItems(workspace, 'layout', entry('saved'));
			await storage.updateItems(application, 'saved', entry('retried'));
			await storage.flush();
			await storage.close();
			using restored = new StorageMainService(file);
			await restored.initialize();
			assert.deepEqual({ ...(await restored.getItems(application)).entries }, { saved: entry('retried') });
			assert.deepEqual({ ...(await restored.getItems(workspace)).entries }, { layout: entry('saved') });
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('concurrent windows merge independent keys and restore the durable result', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			const file = join(directory, 'User');
			using storage = new StorageMainService(file);
			await storage.initialize();
			const channel = new StorageDatabaseChannel(storage);
			await channel.call('window:1', 'getItems', { identity: application });
			await Promise.all([
				channel.call('window:1', 'updateItems', { identity: application, key: 'first', entry: entry('one') }),
				channel.call('window:2', 'updateItems', { identity: application, key: 'second', entry: entry('two') }),
			]);
			await storage.close();
			using restored = new StorageMainService(file);
			await restored.initialize();
			assert.deepEqual({ ...(await restored.getItems(application)).entries }, { first: entry('one'), second: entry('two') });
			assert.equal((await restored.getItems(application)).revision, 2);
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('storage rejects invalid IPC entries and revisions', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			using storage = new StorageMainService(join(directory, 'User'));
			await storage.initialize();
			await storage.getItems(application);
			const channel = new StorageDatabaseChannel(storage);
			await assert.rejects(channel.call('window:1', 'updateItems', { identity: application, key: 'invalid', entry: { value: 1, target: StorageTarget.USER } }), /Invalid storage entry/);
			assert.throws(() => validateStorageSnapshot({ identity: application, revision: -1, isNew: true, entries: {} }), /Invalid storage snapshot/);
		} finally { await rm(directory, { recursive: true, force: true }); }
	});

	test('maintenance retains live and restorable empty windows, Agents and real workspaces', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-store-'));
		try {
			using storage = new StorageMainService(join(directory, 'User'));
			await storage.initialize();
			const ids = ['empty-window-live', 'empty-window-restore', 'empty-window-unused', 'sessions', 'folder-hash'];
			for (const id of ids) { await storage.getItems({ scope: StorageScope.WORKSPACE, id }); }
			const channel = new StorageDatabaseChannel(storage);
			using active = channel.listen('window:1', 'onDidChangeStorage', { ...application, scope: StorageScope.WORKSPACE, id: 'empty-window-live' })(() => { });
			await storage.cleanUpStorage(new Set(['empty-window-restore']));
			const folders = () => readdir(join(directory, 'User', 'workspaceStorage'));
			assert.deepEqual((await folders()).sort(), ['empty-window-live', 'empty-window-restore', 'folder-hash', 'sessions']);
			active.dispose();
			await storage.close();
			using restarted = new StorageMainService(join(directory, 'User'));
			await restarted.initialize();
			await restarted.cleanUpStorage(new Set(['empty-window-restore']));
			assert.deepEqual((await folders()).sort(), ['empty-window-restore', 'folder-hash', 'sessions']);
		} finally { await rm(directory, { recursive: true, force: true }); }
	});
});
