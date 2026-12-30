import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { workingCopyBackupKey, type IWorkingCopyBackupService, type WorkingCopyBackup } from '../common/workingCopyBackupService.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { type IBackupWorkspace, BackupError } from '../../../../platform/backup/common/backup.js';

interface StoredBackup {
	readonly key: string;
	readonly workspaceId: string;
	readonly resource: string;
	readonly kind: WorkingCopyBackup['kind'];
	readonly typeId?: string;
	readonly content: string;
	readonly updatedAt: number;
	readonly revision?: string;
	readonly languageId?: string;
	readonly contentType?: string;
	readonly label?: string;
}

const DATABASE_NAME = 'ash-working-copy-backups';
const DATABASE_VERSION = 2;
const STORE_NAME = 'backups';

/** IndexedDB-backed backups for browser and disconnected UI runtimes. */
export class IndexedDbWorkingCopyBackupService extends Disposable implements IWorkingCopyBackupService {
	declare readonly _serviceBrand: undefined;
	private readonly database: Promise<IDBDatabase | undefined>;
	private readonly fallback = new Map<string, StoredBackup>();
	private readonly observed = new Map<string, StoredBackup>();
	private readonly legacyClaims = new Map<string, StoredBackup>();
	private readonly snapshots = new WeakMap<WorkingCopyBackup, StoredBackup>();
	private movedRecords: { readonly workspaceId: string; readonly records: readonly StoredBackup[]; } | undefined;

	constructor(private workspaceId: string, factory: IDBFactory | undefined = globalThis.indexedDB) {
		super();
		if (!workspaceId.trim()) throw new TypeError('Working-copy backup service requires a workspace id');
		this.database = factory ? openDatabase(factory) : Promise.resolve(undefined);
		this._register(toDisposable(() => { void this.database.then(database => database?.close()).catch(() => undefined); }));
	}

	async list(exclude?: ReadonlySet<string>): Promise<readonly WorkingCopyBackup[]> {
		const workspaceId = this.workspaceId;
		const database = await this.database;
		const records = database
			? await request<StoredBackup[]>(database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).index('workspaceId').getAll(workspaceId))
			: [...this.fallback.values()].filter(record => record.workspaceId === workspaceId);
		const result: WorkingCopyBackup[] = [];
		for (const record of records.sort((left, right) => left.updatedAt - right.updatedAt)) {
			const backup = deserialize(record);
			if (!backup || exclude?.has(workingCopyBackupKey(backup.resource, backup.typeId))) continue;
			result.push(backup);
			this.observed.set(record.key, record);
			this.snapshots.set(backup, record);
		}
		return Object.freeze(result);
	}

	async resolve(resource: URI, typeId?: string): Promise<WorkingCopyBackup | undefined> {
		const workspaceId = this.workspaceId;
		const database = await this.database;
		const store = database?.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
		let record: StoredBackup | undefined;
		if (typeId === undefined) {
			const records = store
				? await request<StoredBackup[]>(store.index('workspaceResource').getAll([workspaceId, resource.toString()]))
				: [...this.fallback.values()].filter(candidate => candidate.workspaceId === workspaceId && candidate.resource === resource.toString());
			record = records.reduce<StoredBackup | undefined>((latest, candidate) => !latest || candidate.updatedAt > latest.updatedAt ? candidate : latest, undefined);
		} else if (store) {
			const read = request<StoredBackup | undefined>(store.get(backupKey(workspaceId, resource, typeId)));
			const legacy = request<StoredBackup | undefined>(store.get(backupKey(workspaceId, resource)));
			const [typed, untyped] = await Promise.all([read, legacy]);
			record = typed ?? untyped;
		} else {
			record = this.fallback.get(backupKey(workspaceId, resource, typeId)) ?? this.fallback.get(backupKey(workspaceId, resource));
		}
		if (!record) return undefined;
		const backup = deserialize(record);
		if (backup && workspaceId === this.workspaceId && !this.isDisposed) {
			this.observed.set(record.key, record);
			this.snapshots.set(backup, record);
		}
		return backup;
	}

	claimLegacyBackup(backup: WorkingCopyBackup, typeId: string): void {
		const expected = this.snapshots.get(backup);
		if (!expected?.typeId && expected?.workspaceId === this.workspaceId && this.observed.get(expected.key) === expected) {
			this.legacyClaims.set(backupKey(expected.workspaceId, backup.resource, typeId), expected);
		}
	}

	async store(backup: WorkingCopyBackup): Promise<void> {
		validateBackup(backup);
		const workspaceId = this.workspaceId;
		const key = backupKey(workspaceId, backup.resource, backup.typeId);
		const expected = this.observed.get(key);
		const database = await this.database;
		const record = { key, workspaceId, resource: backup.resource.toString(), kind: backup.kind, content: backup.content, updatedAt: backup.updatedAt, revision: generateUuid(), ...(backup.typeId ? { typeId: backup.typeId } : {}), ...(backup.languageId ? { languageId: backup.languageId } : {}), ...(backup.contentType ? { contentType: backup.contentType } : {}), ...(backup.label ? { label: backup.label } : {}) } satisfies StoredBackup;
		if (!database) {
			if (!sameVersion(this.fallback.get(key), expected)) throw new BackupError('conflict');
			this.fallback.set(key, record);
		} else {
			const transaction = database.transaction(STORE_NAME, 'readwrite');
			const store = transaction.objectStore(STORE_NAME);
			const reading = store.get(key) as IDBRequest<StoredBackup | undefined>;
			let conflict = false;
			reading.onsuccess = () => {
				if (!sameVersion(reading.result, expected)) {
					conflict = true;
					transaction.abort();
					return;
				}
				store.put(record);
			};
			try { await transactionDone(transaction); }
			catch (error) { if (conflict) throw new BackupError('conflict'); throw error; }
		}
		this.observed.set(key, record);
		await this.retireLegacy(key);
	}

	async delete(resource: URI, typeId?: string): Promise<void> {
		const key = backupKey(this.workspaceId, resource, typeId);
		const expected = this.observed.get(key);
		// An unopened recovery record is not evidence that this writer may discard it.
		if (expected) await this.deleteRecordIfUnchanged(expected);
		await this.retireLegacy(key);
	}

	private async retireLegacy(key: string): Promise<void> {
		const legacy = this.legacyClaims.get(key);
		if (!legacy) return;
		await this.deleteRecordIfUnchanged(legacy);
		if (this.legacyClaims.get(key) === legacy) this.legacyClaims.delete(key);
	}


	/** Move only observed source versions; conflicting target drafts abort the whole transaction. */
	async moveBackups(target: IBackupWorkspace): Promise<void> {
		const sourceId = this.workspaceId;
		if (target.id === sourceId) return;
		const prepare = (source: readonly StoredBackup[], destination: readonly StoredBackup[]): StoredBackup[] => {
			const current = new Map(source.map(record => [record.key, record]));
			for (const [key, expected] of this.observed) {
				if (expected.workspaceId === sourceId && !sameVersion(current.get(key), expected)) throw new BackupError('conflict');
			}
			const existing = new Set(destination.map(record => record.key));
			return source.map(record => {
				const key = backupKey(target.id, URI.parse(record.resource), record.typeId);
				if (!sameVersion(record, this.observed.get(record.key)) || existing.has(key)) throw new BackupError('conflict');
				return { ...record, key, workspaceId: target.id, revision: generateUuid() };
			});
		};
		const database = await this.database;
		let movedRecords: readonly StoredBackup[] = [];
		if (!database) {
			const records = [...this.fallback.values()];
			const source = records.filter(record => record.workspaceId === sourceId);
			const destination = records.filter(record => record.workspaceId === target.id);
			const moved = movedRecords = prepare(source, destination);
			for (const record of moved) this.fallback.set(record.key, record);
			for (const record of source) this.fallback.delete(record.key);
		} else {
			const transaction = database.transaction(STORE_NAME, 'readwrite');
			const store = transaction.objectStore(STORE_NAME);
			const source = store.index('workspaceId').getAll(sourceId) as IDBRequest<StoredBackup[]>;
			const destination = store.index('workspaceId').getAll(target.id) as IDBRequest<StoredBackup[]>;
			let completed = 0;
			let failure: unknown;
			const loaded = () => {
				if (++completed !== 2) return;
				try {
					const moved = movedRecords = prepare(source.result, destination.result);
					for (const record of moved) store.put(record);
					for (const record of source.result) store.delete(record.key);
				} catch (error) { failure = error; transaction.abort(); }
			};
			source.onsuccess = loaded;
			destination.onsuccess = loaded;
			try { await transactionDone(transaction); }
			catch (error) { throw failure ?? error; }
		}
		for (const [key, record] of this.observed) if (record.workspaceId === sourceId) this.observed.delete(key);
		this.movedRecords = { workspaceId: target.id, records: movedRecords };
	}

	switchWorkspace(workspaceId: string): void {
		if (!workspaceId.trim()) throw new TypeError('Working-copy backup service requires a workspace id');
		this.legacyClaims.clear();
		this.workspaceId = workspaceId;
		this.observed.clear();
		if (this.movedRecords?.workspaceId === workspaceId) for (const record of this.movedRecords.records) this.observed.set(record.key, record);
		this.movedRecords = undefined;
	}

	/** Migration may remove only the source version acknowledged by the new storage owner. */
	async deleteIfUnchanged(backup: WorkingCopyBackup): Promise<void> {
		const expected = this.snapshots.get(backup) ?? { ...backup, key: backupKey(this.workspaceId, backup.resource, backup.typeId), workspaceId: this.workspaceId, resource: backup.resource.toString() };
		await this.deleteRecordIfUnchanged(expected);
	}

	private async deleteRecordIfUnchanged(expected: StoredBackup): Promise<void> {
		const key = expected.key;
		const database = await this.database;
		if (!database) {
			const record = this.fallback.get(key);
			if (record && !sameVersion(record, expected)) throw new BackupError('conflict');
			this.fallback.delete(key);
		} else {
			const transaction = database.transaction(STORE_NAME, 'readwrite');
			const store = transaction.objectStore(STORE_NAME);
			const reading = store.get(key) as IDBRequest<StoredBackup | undefined>;
			let conflict = false;
			reading.onsuccess = () => {
				if (!reading.result) return;
				if (sameVersion(reading.result, expected)) store.delete(key);
				else conflict = true;
			};
			await transactionDone(transaction);
			if (conflict) throw new BackupError('conflict');
		}
		if (sameVersion(this.observed.get(key), expected)) this.observed.delete(key);
	}
}

function sameVersion(record: StoredBackup | undefined, expected: StoredBackup | undefined): boolean {
	if (!record || !expected) return record === expected;
	return record.revision === expected.revision && record.kind === expected.kind && record.content === expected.content && record.updatedAt === expected.updatedAt
		&& record.typeId === expected.typeId && record.languageId === expected.languageId && record.contentType === expected.contentType && record.label === expected.label;
}

function backupKey(workspaceId: string, resource: URI, typeId?: string): string {
	const key = workspaceId + String.fromCharCode(0) + resource.toString();
	return typeId ? key + String.fromCharCode(0) + typeId : key;
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const opening = factory.open(DATABASE_NAME, DATABASE_VERSION);
		opening.onupgradeneeded = () => {
			const store = opening.result.objectStoreNames.contains(STORE_NAME)
				? opening.transaction!.objectStore(STORE_NAME)
				: opening.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
			if (!store.indexNames.contains('workspaceId')) store.createIndex('workspaceId', 'workspaceId');
			store.createIndex('workspaceResource', ['workspaceId', 'resource']);
			const reading = store.openCursor();
			reading.onsuccess = () => {
				const cursor = reading.result;
				if (!cursor) return;
				const record: StoredBackup = cursor.value;
				if (typeof record.typeId === 'string' && record.typeId) {
					const key = record.key + String.fromCharCode(0) + record.typeId;
					if (record.key === record.workspaceId + String.fromCharCode(0) + record.resource) {
						cursor.delete();
						store.add({ ...record, key });
					}
				}
				cursor.continue();
			};
		};
		opening.onsuccess = () => {
			const database = opening.result;
			database.onversionchange = () => database.close();
			resolve(database);
		};
		opening.onerror = () => reject(opening.error ?? new Error('Failed to open working-copy backup database'));
		opening.onblocked = () => reject(new Error('Working-copy backup database upgrade is blocked'));
	});
}

function deserialize(record: StoredBackup): WorkingCopyBackup | undefined {
	try {
		return Object.freeze({ resource: URI.parse(record.resource), kind: record.kind, content: record.content, updatedAt: record.updatedAt, ...(typeof record.typeId === 'string' && record.typeId ? { typeId: record.typeId } : {}), ...(record.languageId ? { languageId: record.languageId } : {}), ...(record.contentType ? { contentType: record.contentType } : {}), ...(record.label ? { label: record.label } : {}) });
	} catch (error) {
		console.error(`Ignoring invalid working-copy backup '${record.resource}'`, error);
		return undefined;
	}
}

function request<T>(value: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		value.onsuccess = () => resolve(value.result);
		value.onerror = () => reject(value.error ?? new Error('Working-copy backup database request failed'));
	});
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error ?? new Error('Working-copy backup transaction failed'));
		transaction.onabort = () => reject(transaction.error ?? new Error('Working-copy backup transaction was aborted'));
	});
}

function validateBackup(backup: WorkingCopyBackup): void {
	if (!backup.resource || typeof backup.content !== 'string') throw new TypeError('Working-copy backup requires a resource and serialized content');
	if (backup.kind !== 'text' && backup.kind !== 'structuredDocument') throw new TypeError('Working-copy backup kind is invalid');
	if (!Number.isSafeInteger(backup.updatedAt) || backup.updatedAt < 0) throw new RangeError('Working-copy backup timestamp is invalid');
}
