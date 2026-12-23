import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { StorageScope } from '../common/storage.js';
import { storageIdentityKey, type IStorageEntry, type IStorageIdentity, type IStorageSnapshot } from '../common/storageIpc.js';

export type StorageRequest =
	| { kind: 'read'; identity: IStorageIdentity; }
	| { kind: 'create'; identity: IStorageIdentity; }
	| { kind: 'update'; identity: IStorageIdentity; key: string; entry: IStorageEntry | null; revision: number; }
	| { kind: 'emptyWindows'; }
	| { kind: 'remove'; identity: IStorageIdentity; };

// Keep canonical identifiers readable. Arbitrary workspace URIs, device names and
// case variants must not escape the root or alias each other on Windows/macOS.
function segment(id: string): string {
	if (/^[a-z0-9_-]{1,128}$/.test(id) && !/^(con|aux|nul|prn|com\d|lpt\d)$/.test(id)) return id;
	return '~' + createHash('sha256').update(JSON.stringify(id)).digest('hex');
}

function databasePath(root: string, { scope, id }: IStorageIdentity): string {
	if (scope === StorageScope.WORKSPACE) return join(root, 'workspaceStorage', segment(id), 'state.vscdb');
	if (scope === StorageScope.PROFILE && id !== 'default') return join(root, 'profiles', segment(id), 'globalStorage', 'state.vscdb');
	return join(root, 'globalStorage', 'state.vscdb');
}

function read(db: DatabaseSync, identity: IStorageIdentity): IStorageSnapshot | undefined {
	const scope = storageIdentityKey(identity);
	const metadata = db.prepare('SELECT revision FROM Scopes WHERE scope = ?').get(scope);
	if (!metadata) return undefined;
	const entries: Record<string, IStorageEntry> = Object.create(null);
	for (const row of db.prepare('SELECT key, value FROM ItemTable WHERE scope = ?').iterate(scope)) {
		entries[JSON.parse(String(row.key))] = JSON.parse(String(row.value));
	}
	return { identity, revision: Number(metadata.revision), entries, isNew: false };
}

function execute(root: string, request: StorageRequest): IStorageSnapshot | string[] | undefined {
	if (request.kind === 'emptyWindows') {
		const folder = join(root, 'workspaceStorage');
		if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return [];
		return readdirSync(folder, { withFileTypes: true })
			.filter(item => item.isDirectory() && item.name.startsWith('empty-window-') && segment(item.name) === item.name)
			.map(item => item.name);
	}
	const { identity } = request;
	const file = databasePath(root, identity);
	const directory = dirname(file);
	// A redirected scope directory must not redirect writes or maintenance to another workspace.
	for (let parent = directory; parent !== root; parent = dirname(parent)) {
		const info = lstatSync(parent, { throwIfNoEntry: false });
		if (info && !info.isDirectory()) throw new Error('Invalid storage directory');
	}
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (stat && !stat.isFile()) throw new Error('Invalid storage database path');
	if (!stat && request.kind === 'read') return undefined;
	if (request.kind === 'remove') {
		if (stat) unlinkSync(file);
		try { rmdirSync(directory); } catch (error) {
			if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
		}
		return undefined;
	}
	if (request.kind === 'create') mkdirSync(directory, { recursive: true });
	const db = new DatabaseSync(file, { timeout: 1000 });
	try {
		const version = db.prepare('PRAGMA user_version').get()!.user_version;
		if (version === 0) {
			// An interrupted first transaction can leave an empty database.
			if (db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()) throw new Error('Unknown storage schema');
			if (request.kind === 'read') return undefined;
		} else if (version !== 1) throw new Error('Unsupported storage database version');
		if (request.kind === 'read') return read(db, identity);
		const scope = storageIdentityKey(identity);
		db.exec('BEGIN IMMEDIATE');
		if (version === 0) {
			db.exec(`CREATE TABLE Scopes (scope TEXT PRIMARY KEY, revision INTEGER NOT NULL);
				CREATE TABLE ItemTable (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(scope, key)) WITHOUT ROWID;
				PRAGMA user_version = 1`);
		}
		if (request.kind === 'create') {
			db.prepare('INSERT INTO Scopes VALUES (?, 0)').run(scope);
		} else {
			const result = db.prepare('UPDATE Scopes SET revision = ? WHERE scope = ? AND revision = ?').run(request.revision, scope, request.revision - 1);
			if (result.changes !== 1) throw new Error('Desktop storage revision conflict');
			if (request.entry) db.prepare('INSERT OR REPLACE INTO ItemTable VALUES (?, ?, ?)').run(scope, JSON.stringify(request.key), JSON.stringify(request.entry));
			else db.prepare('DELETE FROM ItemTable WHERE scope = ? AND key = ?').run(scope, JSON.stringify(request.key));
		}
		db.exec('COMMIT');
		return undefined;
	} finally {
		// Closing rolls back any uncommitted changes and releases idle workspace files.
		db.close();
	}
}

parentPort!.on('message', (request: StorageRequest) => {
	try { parentPort!.postMessage({ value: execute(resolve(workerData), request) }); }
	catch (error) { parentPort!.postMessage({ error }); }
});
