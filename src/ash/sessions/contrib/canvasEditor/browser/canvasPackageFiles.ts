import type { ArtifactWriteLease } from '../../../../platform/artifactCatalog/common/artifactWrites.js';
import type { CanvasBounds } from '../common/canvasGeometry.js';
import { URI } from '../../../../base/common/uri.js';
import { dirname } from '../../../../base/common/resources.js';
import { FileNotFoundError, type IFileContent, type IFileService } from '../../../../platform/files/common/files.js';
import { localize } from '../../../../nls.js';
import { artifactDigest } from '../../artifact/common/artifactStorage.js';
import type { CanvasDocument, CanvasVideoSource } from '../common/model/canvasDocument.js';
import { canvasDirectory, canvasBlockHashes, canvasTileIndices, encodeNativePackage, type PreviousPackage, type NativeSnapshot, type CanvasDirectory, readCanvasPage, type CanvasBlockReader } from '../common/model/canvasPackage.js';
import type { CanvasDocumentCache } from './canvasDocumentCache.js';

type Reader = Pick<IFileService, 'readFileBytes'>;

export class CanvasTiles {
	private readonly loaded = new Set<number>();
	private readonly bytes = new Map<string, Uint8Array>();

	constructor(readonly index: CanvasDirectory, private readonly cache: CanvasDocumentCache, private readonly file: IFileContent, private readonly read: CanvasBlockReader) { }

	get complete(): boolean { return this.loaded.size === this.index.blocks.length; }
	get slots(): number[] { return [...this.loaded].sort((a, b) => a - b); }

	committed(index: CanvasDirectory, revision: string): CanvasTiles {
		const next = new CanvasTiles(index, this.cache, { ...this.file, revision }, this.read);
		for (const i of this.loaded) {
			next.loaded.add(i);
			const key = index.blocks[i][0];
			const bytes = this.bytes.get(key);
			if (bytes) next.bytes.set(key, bytes);
		}
		return next;
	}

	needs(view?: CanvasBounds): boolean {
		return !this.complete && canvasTileIndices(this.index, view).some(i => !this.loaded.has(i));
	}

	async expand(view?: CanvasBounds, publish?: (document: CanvasDocument, complete: boolean) => void, restore?: readonly number[]) {
		const slots = restore ?? [...new Set([...this.loaded, ...canvasTileIndices(this.index, view)])].sort((a, b) => a - b);
		if (slots[0] !== 0 || slots.some((slot, i) => !Number.isInteger(slot) || slot >= this.index.blocks.length || i > 0 && slot <= slots[i - 1])) {
			throw new TypeError('Invalid canvas block selection');
		}
		const document = await this.cache.read(this.file, {
			index: this.index, slots: slots.length === this.index.blocks.length ? undefined : slots,
			read: async (hash, size) => {
				const cached = this.bytes.get(hash);
				if (cached) return cached;
				const bytes = await this.read(hash, size);
				this.bytes.set(hash, bytes);
				return bytes;
			},
		}).catch(error => { this.bytes.clear(); throw error; });
		// Publish only after validation. A failed history merge must leave
		// these ranges eligible for retry and block a partial full save.
		publish?.(document, slots.length === this.index.blocks.length);
		for (const slot of slots) this.loaded.add(slot);
		if (this.complete) this.bytes.clear();
		return document;
	}
}

export async function readCanvasPackage(files: Reader, cache: CanvasDocumentCache, read: IFileContent, signal: AbortSignal, view?: CanvasBounds, restore?: readonly number[]) {
	const readBlock: CanvasBlockReader = async (digest, size) => {
		signal.throwIfAborted();
		const block = await files.readFileBytes(URI.joinPath(dirname(read.resource), 'blocks', digest), { size });
		signal.throwIfAborted();
		return block.bytes;
	};
	const directory = canvasDirectory(read.content);
	const page = directory?.pages ? (index: number) => readCanvasPage(directory, readBlock, index) : undefined;
	const tiles = directory?.tiles && (view || restore) ? new CanvasTiles(directory, cache, read, readBlock) : undefined;
	const document = tiles ? await tiles.expand(view, undefined, restore) : await cache.read(read, directory && { index: directory, read: readBlock });
	return { document, page, directory, tiles: tiles?.complete ? undefined : tiles };
}

/** A checkpoint owns its layer identities until the conditional commit. */
export async function writeCanvasPackage(files: IFileService, resource: URI, snapshot: NativeSnapshot, name: string, expectedRevision: string | undefined, check: () => { writeGeneration?: string; }, previous?: PreviousPackage, lease?: ArtifactWriteLease) {
	const { manifest, index, blocks } = await encodeNativePackage(snapshot, name, previous);
	const folder = resource.joinPathSegment('blocks');
	check();
	await files.createDirectory(folder);
	const pending = [...blocks];
	for (let i = 0; i < pending.length; i += 8) {
		const results = await Promise.allSettled(pending.slice(i, i + 8).map(async ([hash, bytes]) => {
			const target = folder.joinPathSegment(hash);
			try {
				const prior = await files.readFileBytes(target, { size: bytes.length });
				if (await artifactDigest(prior.bytes) !== hash) throw new Error('Invalid existing canvas block');
			} catch (error) {
				if (!(error instanceof FileNotFoundError)) throw error;
				await files.writeFileBytes(target, bytes, { create: true, overwrite: false, ...check() });
			}
		}));
		for (const result of results) if (result.status === 'rejected') throw result.reason;
	}
	const target = resource.joinPathSegment('manifest.json');
	const result = await files.writeFile({ resource: target, content: manifest, expectedRevision }, {
		create: expectedRevision === undefined, overwrite: expectedRevision !== undefined, ...check(),
	});
	// Keep the preceding revision for recovery. A failed collection cannot
	// roll back a committed save. Never delete media or a live/reused block.
	if (previous?.index.retired?.length) {
		const live = canvasBlockHashes(index);
		const prior = canvasBlockHashes(previous.index);
		const stale = previous.index.retired.filter(key => !live.has(key) && !prior.has(key));
		try {
			check();
			if (stale.length && lease?.collectBlocks) await lease.collectBlocks(result.revision, stale);
			else if (stale.length && !lease?.generation && (await files.readFile(target)).revision === result.revision) {
				for (const hash of stale) {
					check();
					await files.delete(folder.joinPathSegment(hash), 'ignore', 'fileOrEmptyDirectory');
				}
			}
		} catch { /* Collection is best effort after the commit point. */ }
	}
	return { ...result, index };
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
