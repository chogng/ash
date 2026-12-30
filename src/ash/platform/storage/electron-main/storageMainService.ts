import { Worker } from 'node:worker_threads';
import type { StorageRequest } from './storageDatabase.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { StorageScope, StorageTarget, WillSaveStateReason, type IWillSaveStateEvent } from '../common/storage.js';
import { storageIdentityKey, validateStorageEntries, validateStorageSnapshot, type IStorageIdentity, type IStorageEntry, type IStorageSnapshot } from '../common/storageIpc.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export const IApplicationStorageMainService = createServiceIdentifier<IApplicationStorageMainService>('applicationStorageMainService');

/** The application owns this writer; domain participants enqueue their final keys before it closes. */
export interface IApplicationStorageMainService extends IDisposable {
	readonly _serviceBrand: undefined;
	readonly onDidChangeStorage: Event<IStorageSnapshot>;
	readonly onWillSaveState: Event<IWillSaveStateEvent>;
	initialize(): Promise<void>;
	getItems(identity: IStorageIdentity): Promise<IStorageSnapshot>;
	getItemsIfExists(identity: IStorageIdentity): Promise<IStorageSnapshot | undefined>;
	updateItems(identity: IStorageIdentity, key: string, entry: IStorageEntry | null): Promise<IStorageSnapshot>;
	cleanUpStorage(protectedWorkspaceIds: ReadonlySet<string>): Promise<void>;
	use(identity: IStorageIdentity): IDisposable;
	flush(): Promise<void>;
	close(): Promise<void>;
}

/** One Desktop writer merges key mutations; renderer snapshots never replace an entire scope. */
export class StorageMainService extends Disposable implements IApplicationStorageMainService {
	declare readonly _serviceBrand: undefined;
	private readonly changes = this._register(new Emitter<IStorageSnapshot>());
	public readonly onDidChangeStorage = this.changes.event;
	private readonly saving = this._register(new Emitter<IWillSaveStateEvent>());
	public readonly onWillSaveState = this.saving.event;
	private readonly storages = new Map<string, IStorageSnapshot>();
	private readonly users = new Map<string, number>();
	private queue: Promise<void> = Promise.resolve();
	private initializing: Promise<void> | undefined;
	private closing: Promise<void> | undefined;
	private worker: Worker | undefined;

	constructor(private readonly root: string) {
		super();
		this._register(toDisposable(() => { void this.stopWorker(); }));
	}

	/** The owner queue allows only one outstanding request, including during startup. */
	private request<T = void>(request: StorageRequest): Promise<T> {
		const worker = this.worker ??= new Worker(new URL('./storageDatabase.js', import.meta.url), { workerData: this.root, execArgv: [] });
		return new Promise<T>((resolve, reject) => {
			const release = () => {
				worker.off('message', receive);
				worker.off('error', fail);
				worker.off('exit', exit);
				worker.unref();
			};
			const fail = (error: unknown) => { release(); this.worker = undefined; reject(error); };
			const exit = (code: number) => fail(new Error(`Storage worker exited with code ${code}`));
			const receive = ({ value, error }: { value: T; error?: Error; }) => {
				release();
				if (error) reject(error);
				else resolve(value);
			};
			worker.once('message', receive);
			worker.once('error', fail);
			worker.once('exit', exit);
			worker.ref();
			try { worker.postMessage(request); } catch (error) { release(); reject(error); }
		});
	}

	private async stopWorker(): Promise<void> {
		const worker = this.worker;
		this.worker = undefined;
		await worker?.terminate();
	}

	public async initialize(): Promise<void> {
		this.assertNotDisposed();
		this.initializing ??= this.run(async () => {
			await this.load({ scope: StorageScope.APPLICATION, id: 'application' });
		});
		return this.initializing;
	}

	private async load(identity: IStorageIdentity): Promise<IStorageSnapshot | undefined> {
		const key = storageIdentityKey(identity);
		const cached = this.storages.get(key);
		if (cached) return cached;
		const result = await this.request<unknown>({ kind: 'read', identity });
		if (result === undefined) return undefined;
		const snapshot = validateStorageSnapshot(result);
		this.storages.set(key, snapshot);
		return snapshot;
	}

	/** Inspect restoration candidates without turning a new workspace into an existing one. */
	public getItemsIfExists(identity: IStorageIdentity): Promise<IStorageSnapshot | undefined> {
		return this.run(() => this.load(identity));
	}

	public getItems(identity: IStorageIdentity): Promise<IStorageSnapshot> {
		return this.run(async () => {
			const key = storageIdentityKey(identity);
			const existing = await this.load(identity);
			if (existing) return { ...existing, isNew: false };
			const snapshot: IStorageSnapshot = { identity, revision: 0, isNew: true, entries: validateStorageEntries({}) };
			await this.request({ kind: 'create', identity });
			this.storages.set(key, snapshot);
			return snapshot;
		});
	}

	public updateItems(identity: IStorageIdentity, key: string, entry: IStorageEntry | null): Promise<IStorageSnapshot> {
		return this.run(async () => {
			const current = await this.load(identity);
			if (!current) { throw new Error('Storage scope has not been initialized'); }
			return this.commit(current, key, entry);
		});
	}

	private async commit(current: IStorageSnapshot, key: string, entry: IStorageEntry | null): Promise<IStorageSnapshot> {
		const { identity } = current;
		const revision = current.revision + 1;
		await this.request({ kind: 'update', identity, key, entry, revision });
		const entries: Record<string, IStorageEntry> = Object.assign(Object.create(null), current.entries);
		if (entry) { entries[key] = entry; } else { delete entries[key]; }
		const snapshot = { ...current, revision, entries };
		this.storages.set(storageIdentityKey(identity), snapshot);
		this.changes.fire(snapshot);
		return snapshot;
	}

	/** Compare and persistence share the writer queue, so two windows cannot both win a claim. */
	public compareAndSwapApplicationSharedValue(key: string, expectedValue: string | undefined, newValue: string | undefined): Promise<{ exchanged: boolean; snapshot: IStorageSnapshot; }> {
		return this.run(async () => {
			const identity: IStorageIdentity = { scope: StorageScope.APPLICATION, id: 'application' };
			const current = await this.load(identity);
			if (!current) { throw new Error('Application storage has not been initialized'); }
			if (current.entries[key]?.value !== expectedValue) { return { exchanged: false, snapshot: current }; }
			const entry = newValue === undefined ? null : { value: newValue, target: StorageTarget.MACHINE };
			const snapshot = await this.commit(current, key, entry);
			return { exchanged: true, snapshot };
		});
	}

	public cleanUpStorage(protectedWorkspaceIds: ReadonlySet<string>): Promise<void> {
		return this.run(async () => {
			for (const id of await this.request<string[]>({ kind: 'emptyWindows' })) {
				const identity = { scope: StorageScope.WORKSPACE, id };
				const key = storageIdentityKey(identity);
				if (protectedWorkspaceIds.has(id) || this.users.has(key)) continue;
				await this.request({ kind: 'remove', identity });
				this.storages.delete(key);
			}
		});
	}

	/** Subscriptions protect a scope until the window disconnects, including windows opened during cleanup. */
	public use(identity: IStorageIdentity): IDisposable {
		this.assertNotDisposed();
		const key = storageIdentityKey(identity);
		this.users.set(key, (this.users.get(key) ?? 0) + 1);
		return toDisposable(() => {
			const remaining = this.users.get(key)! - 1;
			if (remaining === 0) { this.users.delete(key); }
			else { this.users.set(key, remaining); }
		});
	}

	public flush(): Promise<void> {
		if (!this.closing) { this.saving.fire({ reason: WillSaveStateReason.PERIODIC }); }
		return this.queue;
	}
	public close(): Promise<void> {
		if (!this.closing) {
			// Participants enqueue synchronously, so the captured queue includes their pending domain writes.
			this.saving.fire({ reason: WillSaveStateReason.SHUTDOWN });
			this.closing = this.queue.then(() => this.stopWorker());
		}
		return this.closing;
	}

	private run<T>(operation: () => Promise<T>): Promise<T> {
		this.assertNotDisposed();
		if (this.closing) { throw new Error('Desktop storage is closing'); }
		const result = this.queue.then(operation);
		// A rejected request settles its caller; it must not block unrelated scopes.
		this.queue = result.then(() => undefined, () => undefined);
		return result;
	}
}
