import { IndexedDB } from '../../../../base/browser/indexedDB.js';
import { ResourceQueue } from '../../../../base/common/async.js';
import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';

const encoder = new TextEncoder();

export interface IShareHandle {
	readonly id: string;
	readonly key: CryptoKey;
}

export async function createShareHandle(): Promise<IShareHandle> {
	const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return { id: Date.now() + '-' + crypto.randomUUID(), key };
}

export async function shareCredential(handle: IShareHandle, purpose: 'owner' | 'reader'): Promise<string> {
	const value = purpose === 'owner' ? handle.id : `reader:${handle.id}`;
	const signature = await crypto.subtle.sign('HMAC', handle.key, encoder.encode(value));
	return encodeHex(VSBuffer.wrap(new Uint8Array(signature)));
}

/** Serialize changes to the same share across windows in this profile. */
export class ShareStorage extends Disposable {
	private database: Promise<IndexedDB> | undefined;
	private readonly queue = this._register(new ResourceQueue());

	open(): Promise<IndexedDB> {
		this.assertNotDisposed();
		return this.database ??= IndexedDB.create('ash-share', 1, ['shares']).catch(error => {
			this.database = undefined;
			throw error;
		});
	}

	async run<T>(lock: string, operation: (database: IndexedDB) => Promise<T>): Promise<T> {
		const invoke = async () => operation(await this.open());
		if (navigator.locks) return navigator.locks.request(lock, invoke);
		return this.queue.queueFor(URI.from({ scheme: 'share', path: '/' + lock }), invoke);
	}

	protected override disposeCore(): void {
		void this.database?.then(database => database.close(), () => { });
		super.disposeCore();
	}
}
