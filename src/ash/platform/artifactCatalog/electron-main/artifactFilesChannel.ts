import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SequencerByKey } from '../../../base/common/async.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken, throwIfCancelled } from '../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { isRecord } from '../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../base/common/uuid.js';
import { FileRevisionConflictError, FileSystemProviderErrorCode, toFileSystemProviderErrorCode } from '../../files/common/files.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService, ConfigurationTarget } from '../../configuration/common/configuration.js';
import { DiskFileSystemProvider } from '../../files/node/diskFileSystemProvider.js';
import { AbstractDiskFileSystemProviderChannel } from '../../files/node/diskFileSystemProviderServer.js';
import { FileUserDataProvider } from '../../userData/common/fileUserDataProvider.js';
import { maxArtifactBlockReadBytes, maxArtifactBlocksPerRead } from '../common/artifactBlocks.js';
import { artifactFilesLocation, artifactFilesRoot, artifactFolder, isArtifactDirectory } from '../common/artifactFiles.js';

type FileOwner = string | symbol;
interface ArtifactFence { root: URI; context: FileOwner; generation: string; }

export type NativeArtifactAction =
	| { type: 'locate'; }
	| { type: 'reserve'; documentId: string; mount: string; generation: string; }
	| { type: 'publish'; documentId: string; generation: string; expectedRevision: string; manifest: string; collect: string[]; };

export type NativeArtifactResult =
	| { type: 'located'; documentId: string; resource: string; directory: string; mount: string; }
	| { type: 'reserved'; }
	| { type: 'published'; revision: string; }
	| { type: 'unavailable' | 'conflict' | 'recoveryRequired'; };

class ArtifactDiskChannel extends AbstractDiskFileSystemProviderChannel<string> { }

/** A single writer queue keeps file requests on one side of a storage switch.
 * Only the physical root changes. Editors and the catalog retain profile-relative addresses. */
export class ArtifactFilesChannel extends Disposable implements IServerChannel<string> {
	private readonly logicalRoot: URI;
	private readonly queue = new SequencerByKey<string>();
	private readonly mounted = this._register(new MutableDisposable<DisposableStore>());
	private readonly remounted = this._register(new Emitter<void>());
	private readonly nativeRelease = this._register(new Emitter<string>());
	private readonly changes = this._register(new Emitter<readonly string[] | undefined>());
	// A storage subscription fences in-flight writes from a retired renderer generation.
	private readonly fences = new Map<string, ArtifactFence>();
	private mountId = generateUuid();
	private disk!: ArtifactDiskChannel;
	private mapped!: FileUserDataProvider;
	private root: URI;

	constructor(
		profile: URI,
		private readonly accepts: (context: string) => boolean,
		private readonly choose: (context: string, parent: string) => Promise<string | undefined>,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this.logicalRoot = artifactFilesRoot(profile);
		this.root = this.configuredRoot();
		this.mount(this.root);
	}

	get directory(): string { return this.root.fsPath; }

	private configuredRoot(): URI {
		const path = this.configuration.getValue<string>(artifactFilesLocation);
		return path ? URI.file(path) : this.logicalRoot;
	}

	private mount(root: URI): void {
		const lifetime = new DisposableStore();
		const disk = lifetime.add(new DiskFileSystemProvider([root]));
		const mapped = lifetime.add(new FileUserDataProvider(disk, root, undefined, this.logicalRoot));
		this.mapped = mapped;
		this.disk = lifetime.add(new ArtifactDiskChannel(mapped));
		lifetime.add(mapped.onDidChangeFiles(event => this.changes.fire(event.resources?.map(resource => resource.toString()))));
		this.root = root;
		this.mountId = generateUuid();
		this.mounted.value = lifetime;
		this.remounted.fire();
		this.changes.fire(undefined);
	}

	listen<T>(context: string, event: string, value?: unknown): Event<T> {
		if (!this.accepts(context)) throw new Error('Unavailable artifact storage');
		if (event === 'readFileStream' || event === 'writeFileStream') return this.disk.listen<T>(context, event, value);
		if (event === 'nativeRelease') return this.nativeRelease.event as Event<T>;
		if (event === 'fileChange') return this.changes.event as Event<T>;
		if (event === 'writeFence') {
			const { root, generation } = this.fenceRequest(value);
			const key = extUriBiasedIgnorePathCase.getComparisonKey(root);
			return (listener, thisArgs, disposables) => {
				const fence = { root, generation, context };
				let cancelled = false;
				const subscription = toDisposable(() => {
					cancelled = true;
					if (this.fences.get(key) === fence) this.fences.delete(key);
				});
				if (Array.isArray(disposables)) disposables.push(subscription);
				else disposables?.add(subscription);
				void this.queue.queue('files', async () => {
					if (cancelled) return;
					const available = this.accepts(context) && !this.isDisposed && !this.overlap(root);
					if (available) this.fences.set(key, fence);
					listener.call(thisArgs, available as T);
				});
				return subscription;
			};
		}
		if (event !== 'watch') throw new TypeError('Unknown artifact storage event');
		return (listener, thisArgs, disposables) => {
			const lifetime = new DisposableStore();
			const watch = lifetime.add(new MutableDisposable());
			const attach = () => { watch.value = this.disk.listen<T>(context, event, value)(listener, thisArgs); };
			attach();
			lifetime.add(this.remounted.event(attach));
			if (Array.isArray(disposables)) disposables.push(lifetime);
			else disposables?.add(lifetime);
			return lifetime;
		};
	}

	private fenceRequest(value: unknown) {
		if (!isRecord(value) || typeof value.resource !== 'string' || typeof value.generation !== 'string' || !isUUID(value.generation)) {
			throw new TypeError('Invalid write generation');
		}
		const root = URI.parse(value.resource, true);
		if (!isArtifactDirectory(root, this.logicalRoot)) {
			throw new TypeError('Invalid artifact package');
		}
		return { root, generation: value.generation };
	}

	private overlap(resource: URI) {
		for (const fence of this.fences.values()) {
			if (extUriBiasedIgnorePathCase.isEqualOrParent(resource, fence.root) || extUriBiasedIgnorePathCase.isEqualOrParent(fence.root, resource)) return fence;
		}
		return undefined;
	}

	/** Native reservations are only reachable from the application connection.
	 * Never accept a renderer-supplied path, mount or storage owner here. */
	nativeOperation(owner: symbol, resolve: () => Promise<{ kind: string; id: string; } | undefined>, action: NativeArtifactAction, signal: AbortSignal): Promise<NativeArtifactResult> {
		return this.queue.queue<NativeArtifactResult>('files', async () => {
			const binding = await resolve();
			signal.throwIfAborted();
			if (this.isDisposed || !binding || !isUUID(binding.id) || !['design', 'slides', 'whiteboard', 'motion'].includes(binding.kind)) return { type: 'unavailable' };
			const root = URI.joinPath(this.logicalRoot, binding.kind, binding.id);
			const resource = extUriBiasedIgnorePathCase.getComparisonKey(root);
			if (action.type === 'locate') {
				return { type: 'located', resource, directory: this.directory, mount: this.mountId, documentId: binding.id };
			}
			if (action.documentId !== binding.id || !isUUID(action.generation)) return { type: 'conflict' };
			if (action.type === 'reserve') {
				if (action.mount !== this.mountId || this.overlap(root) || !(await lstat(this.directory)).isDirectory()) return { type: 'conflict' };
				signal.throwIfAborted();
				this.fences.set(resource, { root, context: owner, generation: action.generation });
				return { type: 'reserved' };
			}
			try {
				const revision = await this.publish(owner, root, action.generation, action.expectedRevision, action.manifest, action.collect);
				return { type: 'published', revision };
			} catch (error) {
				if (error instanceof FileRevisionConflictError) return { type: 'conflict' };
				throw error;
			}
		});
	}

	releaseNative(owner: symbol, claim?: { resource: string; generation: string; }): Promise<void> {
		return this.queue.queue('files', async () => {
			// The server claims the writer before reserving this queue. An
			// interrupted reservation can block a window even without a fence.
			if (claim && !this.fences.has(claim.resource)) {
				this.nativeRelease.fire(claim.resource);
				return;
			}
			for (const [key, fence] of this.fences) {
				if (fence.context === owner && (!claim || key === claim.resource && fence.generation === claim.generation)) {
					this.fences.delete(key);
					this.nativeRelease.fire(key);
				}
			}
		});
	}

	private current(context: FileOwner, root: URI, generation: string): ArtifactFence {
		const fence = this.fences.get(extUriBiasedIgnorePathCase.getComparisonKey(root));
		if (!fence || fence.context !== context || fence.generation !== generation || this.overlap(root) !== fence) throw new FileRevisionConflictError(root);
		return fence;
	}

	private async stage(fence: ArtifactFence, value: unknown, token: CancellationToken): Promise<void> {
		if (!Array.isArray(value) || !value.length || value.length > maxArtifactBlocksPerRead) throw new TypeError('Invalid artifact block request');
		let total = 0;
		const blocks = value.map(block => {
			if (!isRecord(block) || typeof block.digest !== 'string' || !/^[a-f0-9]{64}$/.test(block.digest) || typeof block.data !== 'string'
				|| block.data.length > Math.ceil(maxArtifactBlockReadBytes / 3) * 4) throw new TypeError('Invalid artifact block');
			const bytes = Buffer.from(block.data, 'base64');
			if (!bytes.byteLength || (total += bytes.byteLength) > maxArtifactBlockReadBytes || createHash('sha256').update(bytes).digest('hex') !== block.digest) throw new Error('Invalid artifact block content');
			return { bytes, digest: block.digest };
		});
		const results = await Promise.allSettled(blocks.map(async ({ digest, bytes }) => {
			throwIfCancelled(token);
			const target = URI.joinPath(fence.root, 'blocks', digest);
			try {
				await this.mapped.writeFile(target, bytes, { create: true, overwrite: false, writeGeneration: fence.generation });
			} catch (error) {
				if (toFileSystemProviderErrorCode(error as Error) !== FileSystemProviderErrorCode.FileExists) throw error;
				const prior = await this.mapped.readFile(target, { size: bytes.byteLength });
				if (prior.revision !== digest) throw new Error('Invalid existing artifact block');
			}
		}));
		for (const result of results) if (result.status === 'rejected') throw result.reason;
		this.current(fence.context, fence.root, fence.generation);
	}

	private async publish(context: FileOwner, root: URI, generation: string, expectedRevision: string | undefined, manifest: string, collect: readonly string[]): Promise<string> {
		this.current(context, root, generation);
		const bytes = Buffer.from(manifest);
		if (bytes.byteLength > 128 * 1024) throw new TypeError('Invalid artifact manifest size');
		const index: unknown = JSON.parse(manifest);
		if (!isRecord(index) || index.schemaVersion !== 4 || typeof index.documentId !== 'string' || !isUUID(index.documentId)
			|| !Array.isArray(index.blocks) || !index.blocks.length || (typeof context === 'symbol' && (index.documentId !== root.path.split('/').at(-1) || index.mode !== root.path.split('/').at(-2)))) {
			throw new TypeError('Invalid artifact manifest');
		}
		const target = root.joinPathSegment('manifest.json');
		const revision = createHash('sha256').update(bytes).digest('hex');
		try {
			await this.mapped.writeFile(target, bytes, { create: expectedRevision === undefined, overwrite: expectedRevision !== undefined, expectedRevision, writeGeneration: generation });
		} catch (error) {
			// A failure after rename can lose the acknowledgement. Only the
			// exact staged bytes count as a completed publication.
			if (error instanceof FileRevisionConflictError || toFileSystemProviderErrorCode(error as Error) === FileSystemProviderErrorCode.FileExists
				|| (await this.mapped.readFile(target, { size: bytes.byteLength }).catch(() => undefined))?.revision !== revision) throw error;
		}
		try {
			if (collect.length) await this.collect(context, root, generation, revision, collect);
		} catch { /* A committed save remains successful when garbage collection fails. */ }
		return revision;
	}

	private async collect(context: FileOwner, root: URI, generation: string, expected: string, hashes: readonly string[]): Promise<void> {
		this.current(context, root, generation);
		const read = await this.mapped.readFile(root.joinPathSegment('manifest.json'), { size: 128 * 1024 });
		const content = Buffer.from(read.bytes).toString();
		if (read.revision !== expected || hashes.length > 1024 || JSON.parse(content).schemaVersion !== 4
			|| !hashes.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && !content.includes(hash))) throw new FileRevisionConflictError(root);
		for (const hash of hashes) {
			this.current(context, root, generation);
			await this.mapped.delete(URI.joinPath(root, 'blocks', hash), 'ignore', 'fileOrEmptyDirectory');
		}
	}

	private async readBlocks(value: unknown, token: CancellationToken): Promise<VSBuffer> {
		if (!isRecord(value) || typeof value.resource !== 'string' || !Array.isArray(value.blocks)
			|| !value.blocks.length || value.blocks.length > maxArtifactBlocksPerRead) throw new TypeError('Invalid artifact block request');
		const root = URI.parse(value.resource, true);
		if (!isArtifactDirectory(root, this.logicalRoot)) throw new TypeError('Invalid artifact package');
		let total = 0;
		const blocks = value.blocks.map(block => {
			if (!isRecord(block) || typeof block.digest !== 'string' || !/^[a-f0-9]{64}$/.test(block.digest)
				|| typeof block.size !== 'number' || !Number.isSafeInteger(block.size) || block.size <= 0
				|| (total += block.size) > maxArtifactBlockReadBytes) throw new TypeError('Invalid artifact block');
			return { digest: block.digest, size: block.size };
		});
		throwIfCancelled(token);
		// Wait for every read, including on error, before allowing a remount.
		const results = await Promise.allSettled(blocks.map(async ({ digest, size }) => {
			const block = await this.mapped.readFile(URI.joinPath(root, 'blocks', digest), { size });
			// DiskFileSystemProvider revisions are the SHA-256 of the bytes read.
			if (block.bytes.byteLength !== size || block.revision !== digest) throw new Error('Invalid artifact block content');
			return VSBuffer.wrap(block.bytes);
		}));
		throwIfCancelled(token);
		return VSBuffer.concat(results.map(result => {
			if (result.status === 'rejected') throw result.reason;
			return result.value;
		}), total);
	}

	/** Check the generation inside the same queue as the provider's conditional write. */
	private async operation<T>(context: string, command: string, value: unknown, token: CancellationToken): Promise<T> {
		if (!extUriBiasedIgnorePathCase.isEqual(this.root, this.logicalRoot) && !(await lstat(this.directory)).isDirectory()) {
			throw new Error('Artifact directory unavailable');
		}
		if (!this.accepts(context)) throw new Error('Unavailable artifact storage');
		if (command === 'readBlocks') return this.readBlocks(value, token) as Promise<T>;
		if (command === 'stageBlocks' || command === 'publish' || command === 'deleteOwned' || command === 'collectBlocks') {
			const { root, generation } = this.fenceRequest(value);
			const fence = this.current(context, root, generation);
			if (!isRecord(value)) throw new FileRevisionConflictError(root);
			throwIfCancelled(token);
			if (command === 'stageBlocks') return this.stage(fence, value.blocks, token) as Promise<T>;
			if (command === 'publish') {
				if (typeof value.manifest !== 'string' || !Array.isArray(value.collect) || value.expectedRevision !== undefined && typeof value.expectedRevision !== 'string') throw new TypeError('Invalid artifact publication');
				return this.publish(context, root, generation, value.expectedRevision, value.manifest, value.collect) as Promise<T>;
			}
			if (typeof value.expectedRevision !== 'string') throw new FileRevisionConflictError(root);
			if (command === 'collectBlocks') {
				if (!Array.isArray(value.hashes)) throw new FileRevisionConflictError(root);
				return this.collect(context, root, generation, value.expectedRevision, value.hashes) as Promise<T>;
			}
			const read = await this.mapped.readFile(root.joinPathSegment('manifest.json'));
			if (read.revision !== value.expectedRevision || this.overlap(root) !== fence) throw new FileRevisionConflictError(root);
			return this.disk.call<T>(context, 'delete', { resource: root.toString(), missing: 'error', mode: 'recursive' }, token);
		}
		if (isRecord(value) && typeof value.resource === 'string') {
			const resource = URI.parse(value.resource);
			if (command === 'writeFile' || command === 'finishFileStream') {
				const generation = isRecord(value.options) ? value.options.writeGeneration : undefined;
				const fence = this.overlap(resource);
				if (generation !== fence?.generation || fence && fence.context !== context) throw new FileRevisionConflictError(resource);
			}
			if ((command === 'delete' || command === 'rename' || command === 'createFile') && this.overlap(resource)) throw new FileRevisionConflictError(resource);
			if ((command === 'rename' || command === 'copy') && typeof value.target === 'string' && this.overlap(URI.parse(value.target))) throw new FileRevisionConflictError(resource);
		}
		return this.disk.call<T>(context, command, value, token);
	}

	async call<T>(context: string, command: string, value?: unknown, token = CancellationToken.None): Promise<T> {
		if (!this.accepts(context)) throw new Error('Unavailable artifact storage');
		if (command !== 'relocate') return this.queue.queue('files', () => this.operation<T>(context, command, value, token));
		if (value !== undefined) throw new TypeError('Unexpected relocation arguments');
		const source = this.root;
		const selected = await this.choose(context, dirname(source.fsPath));
		if (!selected) return undefined as T;
		return this.queue.queue('files', async () => {
			throwIfCancelled(token);
			if ([...this.fences.values()].some(fence => typeof fence.context === 'symbol')) throw new FileRevisionConflictError(source);
			if (!this.accepts(context) || source !== this.root) throw new Error('Artifact storage changed');
			const target = URI.file(join(await realpath(selected), artifactFolder));
			if (extUriBiasedIgnorePathCase.isEqual(source, target)) return undefined as T;
			if (extUriBiasedIgnorePathCase.isEqualOrParent(target, source)) throw new Error('Nested artifact directory');
			// Never merge into an existing tree or remove the original on failure.
			if (extUriBiasedIgnorePathCase.isEqual(source, this.logicalRoot)) await mkdir(source.fsPath, { recursive: true });
			if (!(await lstat(source.fsPath)).isDirectory()) throw new Error('Invalid artifact directory');
			const canonical = URI.file(await realpath(source.fsPath));
			if (extUriBiasedIgnorePathCase.isEqualOrParent(target, canonical)) throw new Error('Nested artifact directory');
			await mkdir(target.fsPath);
			for (const name of await readdir(source.fsPath)) {
				await cp(join(source.fsPath, name), join(target.fsPath, name), {
					recursive: true, force: false, errorOnExist: true,
					filter: async path => {
						throwIfCancelled(token);
						const stat = await lstat(path);
						if (!stat.isDirectory() && !stat.isFile()) throw new Error('Unsupported artifact entry');
						return true;
					},
				});
			}
			throwIfCancelled(token);
			if (!this.accepts(context) || !extUriBiasedIgnorePathCase.isEqual(source, this.configuredRoot())) throw new Error('Artifact storage changed');
			await this.configuration.updateValue(artifactFilesLocation, target.fsPath, ConfigurationTarget.USER_LOCAL);
			this.mount(target);
			return target.fsPath as T;
		});
	}
}
