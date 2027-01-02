import { IndexedDB } from '../../../../base/browser/indexedDB.js';
import { ResourceQueue } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { privateChatOrigin } from '../../../../platform/cloud/common/cloud.js';
import { shareId } from '../../../../platform/share/common/shareProtocol.js';
import type { ISavedShare } from './share.js';

const store = 'shares';

export interface IShareState {
	readonly version: string;
	readonly expiresAt?: number;
}

export interface IShareHandle {
	readonly accountId?: string;
	readonly id: string;
	readonly key: CryptoKey;
	readonly resource: string;
	readonly title: string;
	readonly origin: string;
	readonly private: boolean;
	readonly state?: IShareState;
}

export interface IShareEntry {
	readonly handle: IShareHandle | undefined;
	save(handle: IShareHandle): Promise<void>;
	remove(): Promise<void>;
}

export async function createShareHandle(resource: URI, title: string, origin: string, restricted: boolean, accountId?: string): Promise<IShareHandle> {
	const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return { id: Date.now() + '-' + crypto.randomUUID(), accountId, key, resource: resource.toString(), title, origin, private: restricted };
}

/** Keep management keys local. Serialize each resource and server across windows in this profile. */
export class ShareStorage extends Disposable {
	private database: Promise<IndexedDB> | undefined;
	private readonly queue = this._register(new ResourceQueue());

	private open(): Promise<IndexedDB> {
		this.assertNotDisposed();
		return this.database ??= IndexedDB.create('ash-share', 1, [store]).catch(error => {
			this.database = undefined;
			throw error;
		});
	}

	async list(server: string, scheme: string, accountId?: string): Promise<ISavedShare[]> {
		const db = await this.open();
		const records: IShareHandle[] = await db.runInTransaction(store, 'readonly', entries => entries.getAll());
		return records.flatMap(({ id, resource, title, private: restricted, origin, accountId: owner }) => {
			if (owner !== accountId || origin !== (restricted ? privateChatOrigin(server) : server)) return [];
			const uri = URI.parse(resource);
			return uri.scheme === scheme ? [{ id, resource: uri, title, privateOrigin: restricted ? origin : undefined }] : [];
		});
	}

	run<T>(server: string, resource: URI, privateOrigin: string | undefined, operation: (entry: IShareEntry) => Promise<T>, accountId?: string): Promise<T> {
		const key = JSON.stringify([privateOrigin, resource.toString(), server, ...accountId ? [accountId] : []]);
		const lock = 'ash-share:' + key;
		const invoke = async () => {
			const db = await this.open();
			const origin = privateOrigin ?? server;
			let handle: IShareHandle | undefined = await db.runInTransaction(store, 'readonly', entries => entries.get(key));
			if (!handle && !accountId) {
				// Recover legacy keys only for the exact server selected by the owner.
				const legacy = JSON.stringify([privateOrigin, resource.toString()]);
				const previous: IShareHandle | undefined = await db.runInTransaction(store, 'readonly', entries => entries.get(legacy));
				if (previous?.origin === origin) {
					handle = previous;
					await db.runInTransaction(store, 'readwrite', entries => {
						entries.delete(legacy);
						return entries.put(previous, key);
					});
				}
			}
			if (handle && (!shareId.test(handle.id) || handle.resource !== resource.toString() || handle.private !== !!privateOrigin
				|| handle.origin !== origin || handle.accountId !== accountId || !(handle.key instanceof CryptoKey) || handle.key.extractable
				|| handle.key.algorithm.name !== 'HMAC' || !handle.key.usages.includes('sign'))) {
				throw new Error(localize('sessions.share.invalidKey', 'The key for managing this link is unavailable in this profile.'));
			}
			return operation({
				handle,
				save: async value => { await db.runInTransaction(store, 'readwrite', entries => entries.put(value, key)); },
				remove: async () => { await db.runInTransaction(store, 'readwrite', entries => entries.delete(key)); },
			});
		};
		if (navigator.locks) return navigator.locks.request(lock, invoke);
		return this.queue.queueFor(URI.from({ scheme: 'share', path: '/' + lock }), invoke);
	}

	protected override disposeCore(): void {
		void this.database?.then(database => database.close(), () => { });
		super.disposeCore();
	}
}
