import { BroadcastDataChannel } from '../../../base/browser/broadcast.js';
import { IndexedDB } from '../../../base/browser/indexedDB.js';
import { readBlobStream } from './blobFileStream.js';
import { throwIfCancelled, type CancellationToken } from '../../../base/common/cancellation.js';
import { Disposable, DisposableMap, type DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { URI } from '../../../base/common/uri.js';
import {
	createFileSystemProviderError,
	FileSystemProviderErrorCode,
	FileKind,
	FileNotFoundError,
	FileRevisionConflictError,
	FileSystemProviderCapabilities,
	type IFileReadStreamOptions,
	type IFileStreamWriteOptions,
	type IFileSystemProviderWithFileReadStreamCapability,
	type IFileStat,
	type IFileEntry,
	type IFileBytes,
	type IFileWriteOptions,
	type IFileWriteResult,
	type IFileChangeEvent,
	type IWatchOptions,
	type FileExistingTargetBehavior,
	type FileMissingTargetBehavior,
	type FileDeleteMode,
} from '../common/files.js';

interface Entry {
	readonly kind: FileKind.File | FileKind.Directory;
	readonly bytes: Uint8Array | Blob;
	readonly revision: string;
	readonly modifiedAtMillis: number;
}

/** Browser files with atomic revision checks shared by every window on the same origin. */
export class IndexedDBFileSystemProvider extends Disposable implements IFileSystemProviderWithFileReadStreamCapability {
	private readonly reads = this._register(new DisposableMap<object, DisposableStore>());
	public readonly capabilities = FileSystemProviderCapabilities.FileReadStream | FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.FileFolderCopy | FileSystemProviderCapabilities.PathCaseSensitive;
	public readonly onDidChangeCapabilities = Event.None;
	private readonly changes = this._register(new Emitter<IFileChangeEvent>());
	public readonly onDidChangeFiles = this.changes.event;
	private readonly channel: BroadcastDataChannel<null>;

	private constructor(private readonly database: IndexedDB, private readonly scheme: string) {
		super();
		this._register(toDisposable(() => database.close()));
		this.channel = this._register(new BroadcastDataChannel<null>('ash-user-data-files'));
		this._register(this.channel.onDidReceiveData(() => this.changes.fire({ resources: undefined })));
	}

	public static async create(factory: IDBFactory, scheme: string): Promise<IndexedDBFileSystemProvider> {
		const database = await IndexedDB.create('ash-user-data-files', 2, ['files'], factory, transaction => {
			transaction.objectStore('files').createIndex('kind', 'kind');
		});
		return new IndexedDBFileSystemProvider(database, scheme);
	}

	public async stat(resource: URI): Promise<IFileStat> {
		return this.access(false, entries => this.fileStat(resource, this.entry(entries, resource)), resource);
	}

	public async readDirectory(resource: URI): Promise<readonly IFileEntry[]> {
		this.assertNotDisposed();
		const key = this.key(resource);
		const prefix = key.replace(/\/$/u, '') + '/';
		// Request only primary keys, in one consistent view. The index includes
		// empty directories and is populated for existing files during upgrade.
		const [target, children, folders] = await this.database.runInTransaction('files', 'readonly', store => [
			store.getAllKeys(key, 1),
			store.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')),
			store.index('kind').getAllKeys(FileKind.Directory),
		]);
		if (!target.length) throw new FileNotFoundError(resource);
		const directories = new Set(folders);
		if (!directories.has(key)) {
			throw createFileSystemProviderError('Expected a directory', FileSystemProviderErrorCode.FileNotADirectory);
		}
		const entries: IFileEntry[] = [];
		for (const child of children) {
			if (typeof child !== 'string' || child === key || child.includes('/', prefix.length)) continue;
			entries.push({ resource: URI.parse(child), name: child.slice(prefix.length), kind: directories.has(child) ? FileKind.Directory : FileKind.File });
		}
		return entries;
	}

	public async readFile(resource: URI): Promise<IFileBytes> {
		const { bytes, revision } = await this.file(resource);
		return { resource, bytes: ArrayBuffer.isView(bytes) ? bytes : new Uint8Array(await bytes.arrayBuffer()), revision };
	}

	public readFileStream(resource: URI, options: IFileReadStreamOptions, token: CancellationToken) {
		this.assertNotDisposed();
		const blob = this.file(resource).then(({ bytes }) => ArrayBuffer.isView(bytes) ? new Blob([Uint8Array.from(bytes)]) : bytes);
		return readBlobStream(blob, options, token, this.reads);
	}

	private file(resource: URI): Promise<Entry> {
		return this.access(false, entries => {
			const entry = this.entry(entries, resource);
			if (entry.kind !== FileKind.File) {
				throw createFileSystemProviderError('Expected a file', FileSystemProviderErrorCode.FileIsADirectory);
			}
			return entry;
		}, resource);
	}

	public watch(resource: URI, _options: IWatchOptions): IDisposable {
		this.assertNotDisposed();
		this.key(resource);
		// Cross-window invalidations are already delivered by the database-owned BroadcastChannel.
		return Disposable.None;
	}

	public async createFile(resource: URI, existing: FileExistingTargetBehavior): Promise<IFileStat> {
		return this.access(true, entries => {
			const current = entries.get(this.key(resource));
			if (current?.kind === FileKind.Directory) {
				throw createFileSystemProviderError('Expected a file', FileSystemProviderErrorCode.FileIsADirectory);
			}
			if (current && existing === 'error') {
				throw createFileSystemProviderError('File already exists', FileSystemProviderErrorCode.FileExists);
			}
			if (current && existing === 'ignore') {
				return this.fileStat(resource, current);
			}
			this.parents(entries, resource);
			const entry = this.newEntry(FileKind.File, new Uint8Array());
			entries.set(this.key(resource), entry);
			return this.fileStat(resource, entry);
		});
	}

	public async createDirectory(resource: URI): Promise<IFileStat> {
		return this.access(true, entries => {
			this.parents(entries, resource);
			const entry = entries.get(this.key(resource)) ?? this.newEntry(FileKind.Directory, new Uint8Array());
			if (entry.kind !== FileKind.Directory) {
				throw createFileSystemProviderError('A file occupies this directory', FileSystemProviderErrorCode.FileExists);
			}
			entries.set(this.key(resource), entry);
			return this.fileStat(resource, entry);
		}, resource);
	}

	public async copy(source: URI, target: URI): Promise<void> {
		await this.transfer(source, target, 'error', false);
	}

	public async rename(source: URI, target: URI, existing: FileExistingTargetBehavior): Promise<void> {
		await this.transfer(source, target, existing, true);
	}

	public async delete(resource: URI, missing: FileMissingTargetBehavior, mode: FileDeleteMode): Promise<void> {
		await this.access(true, entries => {
			const key = this.key(resource);
			if (!entries.has(key) && missing === 'error') {
				throw new FileNotFoundError(resource);
			}
			const children = [...entries.keys()].filter(candidate => candidate.startsWith(key + '/'));
			if (children.length && mode !== 'recursive') {
				throw new Error('Directory is not empty');
			}
			for (const child of children) {
				entries.delete(child);
			}
			entries.delete(key);
		});
	}

	public async writeFileStream(resource: URI, contents: AsyncIterable<Uint8Array>, token: CancellationToken, options: IFileStreamWriteOptions): Promise<void> {
		// Keep payloads in browser-managed Blob storage. Open the transaction only for publication.
		const parts: Blob[] = [];
		for await (const chunk of contents) {
			throwIfCancelled(token);
			parts.push(new Blob([Uint8Array.from(chunk)]));
		}
		throwIfCancelled(token);
		const file = new Blob(parts);
		if (file.size !== options.sizeBytes) throw new Error('File size changed during transfer');
		await this.writeFile(resource, file, { create: true, overwrite: options.overwrite }, token);
	}

	public async writeFile(resource: URI, bytes: Entry['bytes'], options: IFileWriteOptions, token?: CancellationToken | AbortSignal): Promise<IFileWriteResult> {
		return this.access(true, entries => {
			if (token) throwIfCancelled(token);
			const key = this.key(resource);
			const current = entries.get(key);
			if (current && !options.overwrite) throw createFileSystemProviderError('File already exists', FileSystemProviderErrorCode.FileExists);
			if (!current && !options.create) throw new FileNotFoundError(resource);
			if (options.expectedRevision !== undefined && current?.revision !== options.expectedRevision) {
				throw new FileRevisionConflictError(resource);
			}
			if (current?.kind === FileKind.Directory) {
				throw createFileSystemProviderError('Expected a file', FileSystemProviderErrorCode.FileIsADirectory);
			}
			this.parents(entries, resource);
			const entry = this.newEntry(FileKind.File, bytes);
			entries.set(key, entry);
			return { stat: this.fileStat(resource, entry), revision: entry.revision };
		}, resource);
	}

	public async deleteFileIfUnchanged(resource: URI, expectedRevision: string): Promise<void> {
		await this.access(true, entries => {
			const key = this.key(resource);
			const entry = entries.get(key);
			if (!entry) {
				throw new FileNotFoundError(resource);
			}
			if (entry.kind !== FileKind.File || entry.revision !== expectedRevision) {
				throw new FileRevisionConflictError(resource);
			}
			entries.delete(key);
		}, resource);
	}

	private async transfer(source: URI, target: URI, existing: FileExistingTargetBehavior, move: boolean): Promise<void> {
		await this.access(true, entries => {
			const from = this.key(source);
			const to = this.key(target);
			this.entry(entries, source);
			if (to === from || to.startsWith(from + '/')) {
				throw new Error('Cannot move or copy into itself');
			}
			if (entries.has(to)) {
				if (existing === 'ignore') {
					return;
				}
				if (existing === 'error') {
					throw createFileSystemProviderError('Target already exists', FileSystemProviderErrorCode.FileExists);
				}
				for (const key of entries.keys()) {
					if (key === to || key.startsWith(to + '/')) {
						entries.delete(key);
					}
				}
			}
			this.parents(entries, target);
			for (const [key, entry] of [...entries]) {
				if (key !== from && !key.startsWith(from + '/')) {
					continue;
				}
				entries.set(to + key.slice(from.length), this.newEntry(entry.kind, entry.bytes));
				if (move) {
					entries.delete(key);
				}
			}
		});
	}

	private async access<T>(write: boolean, operation: (entries: Map<string, Entry>) => T, target?: URI): Promise<T> {
		this.assertNotDisposed();
		let result!: T;
		let changed = false;
		let failure: unknown;
		try {
			await this.database.runInTransaction('files', write ? 'readwrite' : 'readonly', store => {
				const apply = (before: Map<string, Entry>) => {
					try {
						const entries = new Map(before);
						result = operation(entries);
						if (write) {
							for (const key of before.keys()) {
								if (!entries.has(key)) {
									changed = true;
									store.delete(key);
								}
							}
							for (const [key, entry] of entries) {
								if (before.get(key) !== entry) {
									changed = true;
									store.put(entry, key);
								}
							}
						}
					} catch (error) { failure = error; store.transaction.abort(); }
				};
				// Updating one file or ensuring a directory only needs the target
				// and its ancestors. Keep revision and parent checks in this same
				// transaction without cloning every other draft into the renderer.
				if (target) {
					const entries = new Map<string, Entry>();
					for (const key of this.parentKeys(target)) {
						const read = store.get(key);
						read.onsuccess = () => { if (read.result) entries.set(key, read.result); };
					}
					// The target is requested last, after all parent reads.
					const key = this.key(target);
					const last = store.get(key);
					last.onsuccess = () => {
						if (last.result) entries.set(key, last.result);
						apply(entries);
					};
					return last;
				}
				const keys = store.getAllKeys();
				const values = store.getAll();
				values.onsuccess = () => apply(new Map(keys.result.map((key, index) => [String(key), values.result[index] as Entry])));
				return values;
			});
		} catch (error) {
			throw failure ?? error;
		}
		if (changed && !this.isDisposed) { this.channel.postData(null); this.changes.fire({ resources: undefined }); }
		return result;
	}

	private key(resource: URI): string {
		if (resource.scheme !== this.scheme || resource.query || resource.fragment || resource.path.split('/').some(segment => segment === '.' || segment === '..')) {
			throw new TypeError('Invalid file resource');
		}
		return resource.toString();
	}

	private entry(entries: Map<string, Entry>, resource: URI): Entry {
		const entry = entries.get(this.key(resource));
		if (!entry) {
			throw new FileNotFoundError(resource);
		}
		return entry;
	}

	private *parentKeys(resource: URI): Iterable<string> {
		const segments = resource.path.split('/').filter(Boolean);
		for (let index = 1; index < segments.length; index++) {
			yield this.key(resource.with({ path: '/' + segments.slice(0, index).join('/') }));
		}
	}

	private parents(entries: Map<string, Entry>, resource: URI): void {
		for (const key of this.parentKeys(resource)) {
			const parent = entries.get(key);
			if (parent && parent.kind !== FileKind.Directory) {
				throw createFileSystemProviderError('Parent is not a directory', FileSystemProviderErrorCode.FileNotADirectory);
			}
			if (!parent) {
				entries.set(key, this.newEntry(FileKind.Directory, new Uint8Array()));
			}
		}
	}

	private newEntry(kind: Entry['kind'], bytes: Entry['bytes']): Entry {
		return { kind, bytes, revision: crypto.randomUUID(), modifiedAtMillis: Date.now() };
	}

	private fileStat(resource: URI, entry: Entry): IFileStat {
		return { resource, kind: entry.kind, sizeBytes: ArrayBuffer.isView(entry.bytes) ? entry.bytes.byteLength : entry.bytes.size, readonly: false, modifiedAtMillis: entry.modifiedAtMillis };
	}
}
