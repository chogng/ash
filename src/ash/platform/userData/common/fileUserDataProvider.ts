import { extUri } from '../../../base/common/resources.js';
import { Disposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { URI } from '../../../base/common/uri.js';
import { Schemas } from '../../../base/common/network.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import { bufferFileImport, hasFileReadStreamCapability, FileOperationNotSupportedError, type IFileReadLimits, type IFileReadStreamOptions, type IFileStreamWriteOptions } from '../../files/common/files.js';
import type { IFileSystemProvider, IFileStat, IFileEntry, IFileBytes, IFileWriteOptions, IFileWriteResult, IFileChangeEvent, IWatchOptions, FileSystemProviderCapabilities, FileExistingTargetBehavior, FileMissingTargetBehavior, FileDeleteMode } from '../../files/common/files.js';

/** Maps the UI profile scheme to the host's granted user-data directory. */
export class FileUserDataProvider extends Disposable implements IFileSystemProvider {
	public get capabilities(): FileSystemProviderCapabilities { return this.files.capabilities; }
	public get onDidChangeCapabilities(): Event<void> { return this.files.onDidChangeCapabilities; }
	private readonly mountRoot: URI | undefined;
	private readonly changes = this._register(new Emitter<IFileChangeEvent>());
	public readonly onDidChangeFiles = this.changes.event;

	constructor(
		private readonly files: IFileSystemProvider,
		private readonly home: URI,
		private readonly mount?: { readonly folder: string; readonly provider: IFileSystemProvider; },
		private readonly root = URI.from({ scheme: Schemas.vscodeUserData, path: '/user' }),
	) {
		super();
		this.mountRoot = mount && URI.joinPath(root, mount.folder);
		const observe = (provider: IFileSystemProvider) => this._register(provider.onDidChangeFiles(event => {
			if (!event.resources) { this.changes.fire(event); return; }
			const resources = event.resources.filter(resource => extUri.isEqualOrParent(resource, home)).map(resource =>
				root.with({ path: root.path + resource.path.slice(home.path.replace(/\/$/u, '').length) })).filter(resource => this.provider(resource) === provider);
			if (resources.length) {
				this.changes.fire({ resources });
			}
		}));
		observe(files);
		if (mount) observe(mount.provider);
	}

	private provider(resource: URI, target?: URI): IFileSystemProvider {
		if (!this.mount || !this.mountRoot) return this.files;
		const mountRoot = this.mountRoot;
		const mounted = (uri: URI) => extUri.isEqualOrParent(uri, mountRoot);
		if (target && mounted(resource) !== mounted(target)) throw new Error('Cannot transfer across profile mounts');
		return mounted(resource) ? this.mount.provider : this.files;
	}

	public async stat(resource: URI): Promise<IFileStat> {
		return { ...await this.provider(resource).stat(this.toFile(resource)), resource };
	}

	public async readDirectory(resource: URI): Promise<readonly IFileEntry[]> {
		return (await this.provider(resource).readDirectory(this.toFile(resource))).map(entry => ({ ...entry, resource: URI.joinPath(resource, entry.name) }));
	}

	public async readFile(resource: URI, limits?: IFileReadLimits): Promise<IFileBytes> {
		return { ...await this.provider(resource).readFile(this.toFile(resource), limits), resource };
	}

	public readFileStream(resource: URI, options: IFileReadStreamOptions, token: CancellationToken) {
		const provider = this.provider(resource);
		if (!hasFileReadStreamCapability(provider)) throw new FileOperationNotSupportedError(resource, 'readFileStream');
		return provider.readFileStream(this.toFile(resource), options, token);
	}

	public async writeFileStream(resource: URI, contents: AsyncIterable<Uint8Array>, token: CancellationToken, options: IFileStreamWriteOptions): Promise<void> {
		const provider = this.provider(resource);
		const file = this.toFile(resource);
		if (provider.writeFileStream) return provider.writeFileStream(file, contents, token, options);
		const bytes = await bufferFileImport(contents, options.sizeBytes, token);
		await provider.writeFile(file, bytes, { ...options, create: true });
	}

	public watch(resource: URI, options: IWatchOptions): IDisposable {
		return this.provider(resource).watch(this.toFile(resource), options);
	}

	public async writeFile(resource: URI, bytes: Uint8Array, options: IFileWriteOptions): Promise<IFileWriteResult> {
		const result = await this.provider(resource).writeFile(this.toFile(resource), bytes, options);
		return { ...result, stat: { ...result.stat, resource } };
	}

	public async createFile(resource: URI, existing: FileExistingTargetBehavior): Promise<IFileStat> {
		return { ...await this.provider(resource).createFile(this.toFile(resource), existing), resource };
	}

	public async createDirectory(resource: URI): Promise<IFileStat> {
		return { ...await this.provider(resource).createDirectory(this.toFile(resource)), resource };
	}

	public copy(source: URI, target: URI): Promise<void> {
		return this.provider(source, target).copy(this.toFile(source), this.toFile(target));
	}

	public rename(source: URI, target: URI, existing: FileExistingTargetBehavior): Promise<void> {
		return this.provider(source, target).rename(this.toFile(source), this.toFile(target), existing);
	}

	public delete(resource: URI, missing: FileMissingTargetBehavior, mode: FileDeleteMode): Promise<void> {
		return this.provider(resource).delete(this.toFile(resource), missing, mode);
	}

	private toFile(resource: URI): URI {
		const segments = resource.path === this.root.path ? [] : resource.path.slice(this.root.path.length + 1).split('/');
		if (resource.scheme !== this.root.scheme || resource.authority !== this.root.authority || resource.query || resource.fragment ||
			(resource.path !== this.root.path && !resource.path.startsWith(this.root.path + '/')) || segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) {
			throw new TypeError('Expected a current-profile resource');
		}
		return URI.joinPath(this.home, ...segments);
	}
}
