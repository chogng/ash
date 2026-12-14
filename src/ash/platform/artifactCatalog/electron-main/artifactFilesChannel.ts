import { cp, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SequencerByKey } from '../../../base/common/async.js';
import { CancellationToken, throwIfCancelled } from '../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../base/common/lifecycle.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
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

	// Project operations must see one complete library even during a concurrent relocation.
	withDirectory<T>(operation: (root: string) => Promise<T>): Promise<T> {
		return this.queue.queue('files', async () => {
			if (!extUriBiasedIgnorePathCase.isEqual(this.root, this.logicalRoot) && !(await lstat(this.directory)).isDirectory()) {
				throw new Error('Artifact directory unavailable');
			}
			return operation(this.directory);
		});
	}

	async call<T>(context: string, command: string, value?: unknown, token = CancellationToken.None): Promise<T> {
		if (!this.accepts(context)) throw new Error('Unavailable artifact storage');
		if (command !== 'relocate') return this.withDirectory(() => this.disk.call<T>(context, command, value, token));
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
