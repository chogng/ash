import { IndexedDB } from '../../../../base/browser/indexedDB.js';
import { runWhenGlobalIdle } from '../../../../base/common/async.js';
import { hash } from '../../../../base/common/hash.js';
import { LRUCache } from '../../../../base/common/map.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { IFileContent } from '../../../../platform/files/common/files.js';
import { artifactDigest } from '../../artifact/common/artifactStorage.js';
import { readCanvasFile, readCanvasHeader, type CanvasDocument } from '../common/model/canvasDocument.js';
import { decodeCanvasPackage, type CanvasDirectory, type CanvasBlockReader } from '../common/model/canvasPackage.js';
import { retainCanvasFile } from '../common/model/canvasModel.js';

const store = 'documents';
const maxBytes = 8 * 1024 * 1024;
const minPersistentChars = 64 * 1024;
const maxEntries = 4;
const format = 1;
type Parsed = ReturnType<typeof readCanvasFile>;
interface RecordData { readonly key: string; readonly revision: string; readonly bytes: Uint8Array; readonly digest: string; }
interface Entry {
	readonly selection?: string;
	readonly revision: string;
	readonly document: CanvasDocument;
	readonly root: IDisposable;
	pending?: IDisposable;
	write?: () => Promise<void>;
}

async function encode(key: string, revision: string, parsed: Parsed): Promise<RecordData | undefined> {
	const header = new TextEncoder().encode(JSON.stringify([format, key, revision, parsed.header]));
	const start = Math.ceil((4 + header.length) / 8) * 8;
	const length = start + parsed.reader.length * 8;
	if (length > maxBytes) return undefined;
	const bytes = new Uint8Array(length);
	new DataView(bytes.buffer).setUint32(0, header.length, true);
	bytes.set(header, 4);
	parsed.reader.write(new Float64Array(bytes.buffer, start));
	return { key, revision, bytes, digest: await artifactDigest(bytes) };
}

async function decode(key: string, revision: string, record?: RecordData): Promise<Parsed | undefined> {
	if (!record || record.key !== key || record.revision !== revision || !(record.bytes instanceof Uint8Array)) return undefined;
	const { bytes, digest } = record;
	if (bytes.length > maxBytes || bytes.length < 8 || bytes.length % 8 || await artifactDigest(bytes) !== digest) return undefined;
	const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
	const start = Math.ceil((4 + size) / 8) * 8;
	if (start >= bytes.length) return undefined;
	const [version, resource, source, header] = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(4, 4 + size)));
	if (version !== format || resource !== key || revision !== source) return undefined;
	return readCanvasHeader(header, new Float64Array(bytes.buffer, bytes.byteOffset + start, (bytes.length - start) / 8));
}

/** The source read always supplies the authoritative revision. A cache hit
 * never bypasses file access, ownership, media verification or font layout. */
export class CanvasDocumentCache extends Disposable {
	private readonly recent = new LRUCache<string, Entry>(maxEntries);
	private database?: Promise<IndexedDB>;
	private ready?: IndexedDB;
	private readonly occupied = new Set<IDBValidKey>();
	constructor(private readonly persistent = true) { super(); }

	/** Start alongside package discovery. Opening a document never waits
	 * for an IndexedDB upgrade or a connection to become available. */
	async connect(): Promise<void> {
		if (!this.persistent || this.isDisposed || typeof indexedDB === 'undefined') return;
		try { await this.db(); } catch { /* Memory caching remains available. */ }
	}

	private db(): Promise<IndexedDB> {
		return this.database ??= IndexedDB.create('ash-canvas-cache', 1, [store]).then(async db => {
			try {
				// A stale directory can only turn a hit into a miss. The record
				// itself must still match the source revision and checksum.
				const slots = await db.runInTransaction(store, 'readonly', table => table.getAllKeys());
				for (const slot of slots) this.occupied.add(slot);
				this.ready = db;
				return db;
			} catch (error) {
				db.close();
				throw error;
			}
		}).catch(error => {
			this.database = undefined;
			throw error;
		});
	}

	private evict(key: string): void {
		const old = this.recent.peek(key);
		this.recent.delete(key);
		old?.pending?.dispose();
		old?.root.dispose();
	}

	override dispose(): void {
		for (const key of this.recent.keys()) this.evict(key);
		void this.database?.then(db => db.close(), () => { });
		super.dispose();
	}

	/** Retire the cached projection once its working copy starts streaming.
	 * The working copy has its own checkpoint, independent of the cache. */
	releaseView(file: IFileContent): void {
		const key = file.resource.toString();
		if (this.recent.peek(key)?.revision === file.revision) this.evict(key);
	}

	async read({ resource, content, revision }: IFileContent, native?: { index: CanvasDirectory; read: CanvasBlockReader; slots?: readonly number[]; }): Promise<CanvasDocument> {
		const key = resource.toString(), selection = native?.slots?.join(',');
		const previous = this.recent.get(key);
		if (revision && previous?.revision === revision && previous.selection === selection) return previous.document;
		if (previous) this.evict(key);
		const index = native?.index;
		const cacheable = !!revision && (index ? index.blocks.reduce((size, block) => size + block[1], 0) : content.length) <= maxBytes;
		if (!index && (!cacheable || this.isDisposed)) return readCanvasFile(content).document;

		// Fixed slots bound persistent storage. Collisions cause a miss because
		// each checked record contains the full resource and exact revision.
		const slot = hash(key) & 15;
		const disk = !index && this.persistent && content.length >= minPersistentChars && typeof indexedDB !== 'undefined';
		let cached: Parsed | undefined;
		if (disk && this.ready && this.occupied.has(slot)) {
			try {
				cached = await decode(key, revision, await this.ready.runInTransaction(store, 'readonly', table => table.get(slot)));
			} catch { /* Incompatible, damaged or unavailable cache. Read the manifest. */ }
		}
		const parsed = native ? await decodeCanvasPackage(native.index, native.read, true, native.slots?.map(i => native.index.blocks[i])) : cached ?? readCanvasFile(content);
		const { document } = parsed;
		if (!cacheable || !parsed.cacheable || this.isDisposed) return document;
		// A concurrent catalog read can finish while the editor waits for storage.
		const concurrent = this.recent.peek(key);
		if (concurrent?.revision === revision && concurrent.selection === selection) return this.recent.get(key)!.document;
		this.evict(key);
		if (this.recent.size >= maxEntries) this.evict(this.recent.keys().next().value!);
		const entry: Entry = { revision, selection, document, root: retainCanvasFile(document) };
		this.recent.set(key, entry);
		if (disk && !cached && parsed.reader.length) {
			entry.write = () => {
				entry.pending?.dispose();
				entry.pending = undefined;
				const write = this.persist(key, slot, entry, parsed);
				entry.write = () => write;
				return write;
			};
			entry.pending = runWhenGlobalIdle(() => void entry.write?.(), 1000);
		}
		return document;
	}

	/** Complete pending derived writes before releasing the backing store. */
	async flush(): Promise<void> {
		await Promise.all([...this.recent.values()].map(entry => entry.write?.()));
	}

	private async persist(key: string, slot: number, entry: Entry, parsed: Parsed): Promise<void> {
		try {
			const record = await encode(key, entry.revision, parsed);
			if (!record || this.recent.peek(key) !== entry) return;
			const db = await this.db();
			if (this.recent.peek(key) !== entry) return;
			await db.runInTransaction(store, 'readwrite', table => table.put(record, slot));
			this.occupied.add(slot);
		} catch { /* A cache write must never fail a working copy save. */ }
	}

	async forget(key: string): Promise<void> {
		this.evict(key);
		if (this.persistent && typeof indexedDB !== 'undefined') {
			try {
				const db = await this.db();
				const slot = hash(key) & 15;
				if (!this.occupied.has(slot)) return;
				await db.runInTransaction(store, 'readwrite', table => {
					const request = table.openCursor(slot);
					request.onsuccess = () => {
						if (request.result?.value?.key === key) {
							request.result.delete();
							this.occupied.delete(slot);
						}
					};
					return request;
				});
			} catch { /* Best effort for derived data. */ }
		}
	}
}
