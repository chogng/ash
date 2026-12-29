import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import {
	assertFileReadSize, FileKind, FileNotFoundError, FileOperationNotSupportedError, FileSystemProviderCapabilities,
	type IFileBytes, type IFileReadLimits, type IFileStat, type IFileSystemProvider,
} from '../../../../platform/files/common/files.js';
import { resourceFileName } from '../../../../workbench/browser/download.js';
import { libraryAssetScheme } from '../../../common/artifactEditors.js';
import type { IAssetLibraryService, SavedFile } from './assetLibraryService.js';

export function assetFileResource(asset: SavedFile): URI {
	return URI.from({ scheme: libraryAssetScheme, path: '/' + asset.id + '/' + resourceFileName(asset.fileName, '') });
}

/** The immutable original stays in IndexedDB. Tabs and working copies refer to it by ID. */
export class AssetFileSystemProvider implements IFileSystemProvider {
	readonly capabilities = FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.Readonly | FileSystemProviderCapabilities.PathCaseSensitive;
	readonly onDidChangeCapabilities = Event.None;
	readonly onDidChangeFiles = Event.None;

	constructor(private readonly library: IAssetLibraryService) { }

	private async resolve(resource: URI): Promise<SavedFile> {
		const id = resource.path.split('/')[1];
		const asset = id && isUUID(id) ? await this.library.getAsset(id) : undefined;
		if (asset?.kind !== 'file' || assetFileResource(asset).toString() !== resource.toString()) throw new FileNotFoundError(resource);
		return asset;
	}

	async stat(resource: URI): Promise<IFileStat> {
		const asset = await this.resolve(resource);
		return { resource, kind: FileKind.File, sizeBytes: asset.blob.size, readonly: true, modifiedAtMillis: asset.addedAt };
	}

	async readFile(resource: URI, limits?: IFileReadLimits): Promise<IFileBytes> {
		const asset = await this.resolve(resource);
		assertFileReadSize(asset.blob.size, limits);
		return { resource, bytes: new Uint8Array(await asset.blob.arrayBuffer()), revision: asset.id };
	}

	watch(): typeof Disposable.None { return Disposable.None; }
	async readDirectory(resource: URI): Promise<never> { throw new FileOperationNotSupportedError(resource, 'readDirectory'); }
	async writeFile(resource: URI): Promise<never> { throw new FileOperationNotSupportedError(resource, 'writeFile'); }
	async createFile(resource: URI): Promise<never> { throw new FileOperationNotSupportedError(resource, 'createFile'); }
	async createDirectory(resource: URI): Promise<never> { throw new FileOperationNotSupportedError(resource, 'createDirectory'); }
	async copy(resource: URI): Promise<never> { throw new FileOperationNotSupportedError(resource, 'copy'); }
	async rename(resource: URI): Promise<never> { throw new FileOperationNotSupportedError(resource, 'rename'); }
	async delete(resource: URI): Promise<never> { throw new FileOperationNotSupportedError(resource, 'delete'); }
}
