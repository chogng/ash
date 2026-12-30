import { cp, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SequencerByKey } from '../../../base/common/async.js';
import { CancellationToken, throwIfCancelled } from '../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { isRecord } from '../../../base/common/types.js';
import { isUUID } from '../../../base/common/uuid.js';
import { FileRevisionConflictError } from '../../files/common/files.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService, ConfigurationTarget } from '../../configuration/common/configuration.js';
import { DiskFileSystemProvider } from '../../files/node/diskFileSystemProvider.js';
import { AbstractDiskFileSystemProviderChannel } from '../../files/node/diskFileSystemProviderServer.js';
import { FileUserDataProvider } from '../../userData/common/fileUserDataProvider.js';
import { artifactFilesLocation, artifactFilesRoot, artifactFolder } from '../common/artifactFiles.js';

class ArtifactDiskChannel extends AbstractDiskFileSystemProviderChannel<string> { }

/** A single writer queue keeps file requests on one side of a storage switch.
 * Only the physical root changes. Editors and the catalog retain profile-relative addresses. */
export class ArtifactFilesChannel extends Disposable implements IServerChannel<string> {
	private readonly logicalRoot: URI;
	private readonly queue = new SequencerByKey<string>();
	private readonly mounted = this._register(new MutableDisposable<DisposableStore>());
	private readonly remounted = this._register(new Emitter<void>());
	private readonly changes = this._register(new Emitter<readonly string[] | undefined>());
	// A storage subscription fences in-flight writes from a retired renderer generation.
	private readonly fences = new Map<string, { root: URI; context: string; generation: string; }>();
	private disk!: ArtifactDiskChannel;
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
		this.disk = lifetime.add(new ArtifactDiskChannel(mapped));
		lifetime.add(mapped.onDidChangeFiles(event => this.changes.fire(event.resources?.map(resource => resource.toString()))));
		this.root = root;
		this.mounted.value = lifetime;
		this.remounted.fire();
		this.changes.fire(undefined);
	}

	listen<T>(context: string, event: string, value?: unknown): Event<T> {
		if (!this.accepts(context)) throw new Error('Unavailable artifact storage');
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
		if (root.query || root.fragment || !root.path.endsWith('.ash-design') || !extUriBiasedIgnorePathCase.isEqualOrParent(root, this.logicalRoot)
			|| root.path.split('/').some(segment => segment === '..' || segment === '.' || segment.includes('\\'))) {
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

	/** Check the generation inside the same queue as the provider's conditional write. */
	private async operation<T>(context: string, command: string, value: unknown, token: CancellationToken): Promise<T> {
		if (!extUriBiasedIgnorePathCase.isEqual(this.root, this.logicalRoot) && !(await lstat(this.directory)).isDirectory()) {
			throw new Error('Artifact directory unavailable');
		}
		if (!this.accepts(context)) throw new Error('Unavailable artifact storage');
		if (command === 'deleteOwned' || command === 'collectBlocks') {
			const { root, generation } = this.fenceRequest(value);
			const fence = this.fences.get(extUriBiasedIgnorePathCase.getComparisonKey(root));
			if (!fence || fence.context !== context || fence.generation !== generation || !isRecord(value) || typeof value.expectedRevision !== 'string') throw new FileRevisionConflictError(root);
			const manifest = root.joinPathSegment('manifest.json');
			const read = await this.disk.call<{ revision: string; bytes: string; }>(context, 'readFile', { resource: manifest.toString() }, token);
			if (read.revision !== value.expectedRevision || this.overlap(root) !== fence) throw new FileRevisionConflictError(root);
			if (command === 'collectBlocks') {
				// Hold the same queue as the manifest commit. A renderer cannot
				// collect a live block or outlive the write generation.
				const content = Buffer.from(read.bytes, 'base64').toString('utf8');
				if (!Array.isArray(value.hashes) || value.hashes.length > 1024 || JSON.parse(content).schemaVersion !== 4
					|| !value.hashes.every(key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) && !content.includes(key))) throw new FileRevisionConflictError(root);
				for (const hash of value.hashes) {
					if (this.overlap(root) !== fence) throw new FileRevisionConflictError(root);
					await this.disk.call(context, 'delete', { resource: URI.joinPath(root, 'blocks', hash).toString(), missing: 'ignore', mode: 'fileOrEmptyDirectory' }, token);
				}
				return undefined as T;
			}
			return this.disk.call<T>(context, 'delete', { resource: root.toString(), missing: 'error', mode: 'recursive' }, token);
		}
		if (isRecord(value) && typeof value.resource === 'string') {
			const resource = URI.parse(value.resource);
			if (command === 'writeFile') {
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
