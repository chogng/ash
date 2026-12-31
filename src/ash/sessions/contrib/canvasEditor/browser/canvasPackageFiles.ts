import { URI } from '../../../../base/common/uri.js';
import { dirname } from '../../../../base/common/resources.js';
import { FileNotFoundError, type IFileContent, type IFileService } from '../../../../platform/files/common/files.js';
import { localize } from '../../../../nls.js';
import { artifactDigest } from '../../artifact/common/artifactStorage.js';
import type { CanvasDocument, CanvasVideoSource } from '../common/model/canvasDocument.js';
import { canvasDirectory, encodeCanvasPackage, readCanvasPage, type CanvasBlockReader } from '../common/model/canvasPackage.js';
import type { CanvasDocumentCache } from './canvasDocumentCache.js';

type Reader = Pick<IFileService, 'readFileBytes'>;

export function readCanvasPackage(files: Reader, cache: CanvasDocumentCache, read: IFileContent, signal: AbortSignal) {
	const readBlock: CanvasBlockReader = async (digest, size) => {
		signal.throwIfAborted();
		const block = await files.readFileBytes(URI.joinPath(dirname(read.resource), 'blocks', digest), { size });
		signal.throwIfAborted();
		return block.bytes;
	};
	const directory = canvasDirectory(read.content);
	const page = directory?.pages ? (index: number) => readCanvasPage(directory, readBlock, index) : undefined;
	return cache.read(read, directory && { index: directory, read: readBlock }).then(document => ({ document, page }));
}

/** Immutable blocks must all be durable before the conditional directory
 * write. An interrupted save cannot invalidate the previous directory. */
export async function writeCanvasPackage(files: IFileService, resource: URI, content: string, name: string, expectedRevision: string | undefined, check: () => { writeGeneration?: string; }) {
	const { manifest, blocks } = await encodeCanvasPackage(content, name);
	const folder = resource.joinPathSegment('blocks');
	check();
	await files.createDirectory(folder);
	for (const [hash, bytes] of blocks) {
		const target = folder.joinPathSegment(hash);
		try {
			const previous = await files.readFileBytes(target, { size: bytes.length });
			if (await artifactDigest(previous.bytes) !== hash) throw new Error('Invalid existing canvas block');
		} catch (error) {
			if (!(error instanceof FileNotFoundError)) throw error;
			await files.writeFileBytes(target, bytes, { create: true, overwrite: false, ...check() });
		}
	}
	return files.writeFile({ resource: resource.joinPathSegment('manifest.json'), content: manifest, expectedRevision }, {
		create: expectedRevision === undefined, overwrite: expectedRevision !== undefined, ...check(),
	});
}

/** Bound the number of concurrent file transfers. Posters participate in
 * first paint. Original videos are fetched only by a playback or copy request. */
export class CanvasPackageMedia {
	private readonly pending = new Map<string, Promise<Uint8Array>>();
	private readonly videos = new Set<string>();
	readonly bytes = new Map<string, Uint8Array>();

	constructor(private readonly files: Reader, private readonly root: URI, private readonly signal: AbortSignal) { }

	async open(document: CanvasDocument): Promise<void> {
		const images = new Map<string, string>();
		for (const asset of document.assets) {
			for (const version of asset.versions) {
				images.set(version.sha256, asset.name);
				if (version.video) this.videos.add(version.video.sha256);
			}
		}
		const entries = [...images];
		for (let i = 0; i < entries.length; i += 4) {
			await Promise.all(entries.slice(i, i + 4).map(([hash, name]) => this.load(hash, name)));
		}
	}

	has(hash: string): boolean { return this.videos.has(hash); }

	async video(source: CanvasVideoSource): Promise<Uint8Array> {
		if (!this.has(source.sha256)) throw new Error('Unknown canvas video');
		return this.load(source.sha256, source.path);
	}

	private async load(hash: string, name: string): Promise<Uint8Array> {
		this.signal.throwIfAborted();
		const existing = this.bytes.get(hash);
		if (existing) return existing;
		const active = this.pending.get(hash);
		if (active) return active;
		const read = this.files.readFileBytes(URI.joinPath(this.root, 'assets', hash)).then(async ({ bytes }) => {
			if (await artifactDigest(bytes) !== hash) throw new Error(localize('sessions.design.mediaCorrupt', 'Media content does not match its saved version: {0}', name));
			this.signal.throwIfAborted();
			this.bytes.set(hash, bytes);
			return bytes;
		}).finally(() => this.pending.delete(hash));
		this.pending.set(hash, read);
		return read;
	}
}
