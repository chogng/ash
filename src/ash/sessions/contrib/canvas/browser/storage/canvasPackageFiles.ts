import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import type { IByteSource } from '../../../../../base/common/byteStream.js';
import { fileByteSource } from '../../../../../platform/files/common/io.js';
import { assetFiles, verifiedMedia, type CanvasSource } from './canvasSource.js';
import { flattenCanvasShapes } from '../../common/model/canvasShapes.js';
import { NativeBoard } from '../../common/model/canvasNativeBoard.js';
import type { ArtifactWriteLease } from '../../../../../platform/artifactCatalog/common/artifactWrites.js';
import type { CanvasBounds } from '../../common/canvasGeometry.js';
import { URI } from '../../../../../base/common/uri.js';
import { dirname } from '../../../../../base/common/resources.js';
import { FileRevisionConflictError, FileNotFoundError, FileSystemProviderErrorCode, toFileSystemProviderErrorCode, type IFileContent, type IFileService } from '../../../../../platform/files/common/files.js';
import { localize } from '../../../../../nls.js';
import { artifactDigest } from '../../../artifact/common/artifactStorage.js';
import { decodeBase64 } from '../../../../../base/common/buffer.js';
import type { CanvasAssetVersion, CanvasDocument, CanvasVideoSource } from '../../common/model/canvasDocument.js';
import { canvasDirectory, canvasBlockHashes, canvasTileIndices, predictCanvasRanges, readCanvasRanges, readCanvasLeaves, takeNativeRoot, windowCanvasTiles, encodeNativePackage, type PreviousPackage, type NativeSnapshot, type CanvasDirectory, readCanvasPage, type CanvasBlockReader } from '../../common/storage/canvasPackage.js';
import type { CanvasDocumentCache } from './canvasDocumentCache.js';
import type { IArtifactBlockService } from '../../../../../platform/artifactCatalog/common/artifactBlocks.js';

export function decodeCanvasMedia(value: unknown): Uint8Array {
	if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) {
		throw new TypeError(localize('sessions.design.backupMediaMissing', 'Missing design backup media'));
	}
	return decodeBase64(value).buffer;
}

type Reader = Pick<IFileService, 'readFileBytes'>;

// Count the encoded payload as a stable proxy for geometry cost. Visible,
// selected and modified ranges can exceed both limits.
const maxRanges = 4;
const maxRangeBytes = 2 * 1024 * 1024;

interface ResidentBoard {
	readonly saved: NativeSnapshot;
	readonly camera?: CanvasBounds;
	/** Recheck edits and selections after I/O. Undefined pins the whole graph. */
	readonly pins: () => ReadonlySet<string> | undefined;
}

interface Prediction {
	readonly base: CanvasDocument;
	readonly ahead: number[];
	readonly slots: Set<number>;
	readonly reads: Map<string, Promise<Uint8Array>>;
	document?: CanvasDocument;
}

export class CanvasTiles {
	private prediction?: Prediction;
	private pending?: Promise<void>;
	private expanding = false;
	// Iteration order is least to most recently visible. Always publish and
	// encode in sorted paint order, even after a backwards pan.
	private loaded = new Set<number>();
	private readonly bytes = new Map<string, Uint8Array>();

	constructor(readonly index: CanvasDirectory, private readonly cache: CanvasDocumentCache, private readonly file: IFileContent, private readonly read: CanvasBlockReader) { }

	get complete(): boolean { return this.loaded.size === this.index.blocks.length; }
	get slots(): number[] { return [...this.loaded].sort((a, b) => a - b); }
	// Container boundaries and pinned inputs split runs sooner on a nested
	// board. Keep more short runs under the same geometry byte budget.
	private get limit(): number { return this.index.ranges ? maxRanges * 2 : maxRanges; }

	private optional(slot: number): boolean {
		return this.index.ranges ? this.index.ranges[slot].length === 5 : slot !== 0;
	}

	get overBudget(): boolean {
		let size = 0, count = 0;
		for (const slot of this.loaded) if (this.optional(slot) && (++count > this.limit || (size += this.index.blocks[slot][1]) > maxRangeBytes)) return true;
		return false;
	}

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

	touch(view: CanvasBounds): void {
		for (const i of canvasTileIndices(this.index, view)) {
			if (i && this.loaded.delete(i)) this.loaded.add(i);
		}
	}

	private retain(wanted: readonly number[], board?: ResidentBoard): Set<number> {
		const next = new Set(this.loaded);
		for (const i of wanted) { next.delete(i); next.add(i); }
		let total = 0, count = 0;
		for (const i of next) if (this.optional(i)) { total += this.index.blocks[i][1]; count++; }
		if (count <= this.limit && total <= maxRangeBytes) return next;
		const pins = board?.pins();
		if (board && !pins) return next;
		const required = new Set(wanted);
		if (board?.camera) for (const i of canvasTileIndices(this.index, board.camera)) required.add(i);
		if (pins?.size && board) {
			const shapes = board.saved.document.shapes;
			const ranges = this.index.ranges;
			const leaves = ranges ? flattenCanvasShapes(shapes) : NativeBoard.get(shapes)?.leaves ?? (shapes[0]?.kind === 'frame' ? shapes[0].children : shapes);
			let cursor = 0;
			for (const i of this.slots) {
				if (!i && !ranges) continue;
				const [start, end] = ranges ? [ranges[i - 1]?.[0] ?? 0, ranges[i][0]] : this.index.tiles![i - 1];
				for (let j = start; j < end; j++) if (pins.has(leaves[cursor++].id)) required.add(i);
			}
		}
		for (const i of next) {
			if (count <= this.limit && total <= maxRangeBytes) break;
			if (required.has(i)) continue;
			next.delete(i);
			count--;
			total -= this.index.blocks[i][1];
		}
		return next;
	}

	cancelPrefetch(): void {
		if (this.prediction?.document) takeNativeRoot(this.prediction.document)?.free();
		this.prediction = undefined;
	}

	/** Keep at most one speculative window outside the model. A foreground
	 * request checks pins again before taking ownership of the checkpoint. */
	prefetch(old: CanvasBounds, view: CanvasBounds, elapsed: number, saved: NativeSnapshot): Promise<void> | undefined {
		if (!this.index.ranges || this.expanding || this.complete || !saved.root.hasDirectory()) return;
		const ahead = predictCanvasRanges(this.index, this.loaded, old, view, elapsed);
		const prior = this.prediction;
		if (prior?.base === saved.document && prior.ahead.length === ahead.length && ahead.every(i => prior.slots.has(i))) return this.pending;
		this.cancelPrefetch();
		if (!ahead.length || this.pending) return;
		const visible = canvasTileIndices(this.index, view);
		if (visible.some(i => !this.loaded.has(i))) return;
		const slots = this.retain([...visible, ...ahead]);
		const job: Prediction = { base: saved.document, ahead, slots, reads: new Map() };
		this.prediction = job;
		this.pending = this.prepare(job, saved).finally(() => { this.pending = undefined; });
		return this.pending;
	}

	private async prepare(job: Prediction, saved: NativeSnapshot): Promise<void> {
		try {
			using root = saved.root.duplicate();
			const blocks = [...job.slots].sort((a, b) => a - b).map(i => this.index.blocks[i]);
			const { document } = await readCanvasRanges(this.index, async (hash, size) => {
				const request = this.read(hash, size);
				job.reads.set(hash, request);
				const bytes = await request;
				if (this.prediction !== job) throw new Error('Retired canvas prediction');
				return bytes;
			}, blocks, { root, document: saved.document }, this.slots);
			if (this.prediction === job) job.document = document;
			else takeNativeRoot(document)?.free();
		} catch {
			// Demand retries and reports errors through the normal read path.
			if (this.prediction === job) this.prediction = undefined;
			job.reads.clear();
		}
	}

	async expand(view?: CanvasBounds, publish?: (document: CanvasDocument, complete: boolean) => void, restore?: readonly number[], board?: ResidentBoard) {
		const wanted = restore ?? canvasTileIndices(this.index, view);
		if (wanted[0] !== 0 || wanted.some((slot, i) => !Number.isInteger(slot) || slot >= this.index.blocks.length || i > 0 && slot <= wanted[i - 1])) {
			throw new TypeError('Invalid canvas block selection');
		}
		this.expanding = true;
		const job = this.prediction;
		const read: CanvasBlockReader = async (hash, size) => {
			const cached = this.bytes.get(hash);
			if (cached) return cached;
			const bytes = await (job?.reads.get(hash) ?? this.read(hash, size));
			this.bytes.set(hash, bytes);
			return bytes;
		};
		const previous = this.loaded;
		let incoming: CanvasDocument | undefined;
		try {
			const nested = this.index.ranges && board;
			const stream = this.index.tiles && view && board && wanted.length < this.index.blocks.length;
			const added = wanted.filter(i => !previous.has(i));
			if (stream && added.length) {
				incoming = await readCanvasLeaves(this.index, read, added, board.saved);
			}
			let next = restore ? new Set(restore) : this.retain(wanted, board);
			let prepared: CanvasDocument | undefined;
			if (job && nested && !restore && added.length && job.base === nested.saved.document && added.every(i => job.slots.has(i))) {
				// Never wait for unrelated speculative reads during a partial hit.
				if (this.pending && job.ahead.every(i => next.has(i))) await this.pending;
				if (job === this.prediction && job.document) {
					const merged = this.retain([...job.ahead, ...wanted], board);
					if (job.slots.size === merged.size && [...merged].every(i => job.slots.has(i))) {
						next = merged;
						prepared = job.document;
						job.document = undefined;
					}
				}
			}
			this.cancelPrefetch();
			if ((stream || nested) && !added.length && previous.size === next.size) {
				this.loaded = next;
				return board.saved.document;
			}
			const complete = next.size === this.index.blocks.length;
			const slots = [...next].sort((a, b) => a - b);
			const document = nested
				? prepared ?? (await readCanvasRanges(this.index, read, slots.map(i => this.index.blocks[i]), nested.saved, this.slots)).document
				: stream
					? windowCanvasTiles(this.index, slots, board.saved, this.slots, added, incoming)
					: await this.cache.read(this.file, { index: this.index, slots: complete ? undefined : slots, read });
			if (stream || nested) this.cache.releaseView(this.file);
			this.loaded = next;
			try { publish?.(document, complete); }
			catch (error) { takeNativeRoot(document)?.free(); throw error; }
			// A streaming checkpoint now owns the geometry and header.
			if (nested) {
				// Keep dependency bytes for fallback after a structural edit.
				for (const [i, range] of this.index.ranges!.entries()) if (range.length === 5) this.bytes.delete(this.index.blocks[i][0]);
			} else if (stream || complete || !this.index.ranges && this.overBudget) this.bytes.clear();
			else {
				const live = new Set(slots.map(i => this.index.blocks[i][0]));
				for (const hash of this.bytes.keys()) if (!live.has(hash)) this.bytes.delete(hash);
			}
			return document;
		} catch (error) {
			this.loaded = previous;
			this.bytes.clear();
			throw error;
		} finally {
			this.expanding = false;
			if (incoming) takeNativeRoot(incoming)?.free();
		}
	}
}

interface PackageReadOptions {
	readonly view?: CanvasBounds;
	readonly restore?: readonly number[];
	readonly blocks?: IArtifactBlockService;
}

export async function readCanvasPackage(files: Reader, cache: CanvasDocumentCache, read: IFileContent, signal: AbortSignal, options: PackageReadOptions = {}) {
	const root = dirname(read.resource);
	const batch = options.blocks?.reader(root, signal);
	const readBlock: CanvasBlockReader = async (digest, size) => {
		signal.throwIfAborted();
		const pending = batch?.(digest, size);
		const bytes = pending ? await pending : (await files.readFileBytes(URI.joinPath(root, 'blocks', digest), { size })).bytes;
		signal.throwIfAborted();
		return bytes;
	};
	const directory = canvasDirectory(read.content);
	const page = directory?.pages ? (index: number) => readCanvasPage(directory, readBlock, index) : undefined;
	const tiles = directory?.tiles || directory?.ranges ? new CanvasTiles(directory, cache, read, readBlock) : undefined;
	const document = tiles ? await tiles.expand(options.view, undefined, options.restore) : await cache.read(read, directory && { index: directory, read: readBlock });
	return { document, page, directory, tiles: tiles?.complete && (directory?.ranges || !tiles.overBudget) ? undefined : tiles };
}

/** Finish every distinct asset before the manifest commit. Imported files are always created exclusively. */
export async function writeCanvasMedia(
	files: IFileService, resource: URI, document: CanvasDocument,
	media: CanvasSource['media'] | ((version: CanvasAssetVersion | CanvasVideoSource) => Promise<IByteSource>),
	check: () => { writeGeneration?: string; }, signal: AbortSignal,
): Promise<void> {
	using cancellation = CancellationTokenSource.fromAbortSignal(signal);
	const written = new Set<string>();
	for (const asset of document.assets) {
		for (const version of assetFiles(asset)) {
			const { sha256, path } = version;
			if (written.has(sha256)) continue;
			written.add(sha256);
			const target = URI.joinPath(resource, path);
			let source: IByteSource | undefined;
			if (typeof media === 'function') {
				let existing: IByteSource | undefined;
				try { existing = await fileByteSource(files, target, signal); }
				catch (error) { if (!(error instanceof FileNotFoundError)) throw error; }
				if (existing) {
					// Checking a stored video must not populate the editor's preview cache.
					for await (const _ of verifiedMedia(existing, sha256).stream()) { /* verify */ }
					continue;
				}
				source = verifiedMedia(await media(version), sha256);
			} else {
				source = media.get(sha256);
				if (!source) throw new TypeError('Missing canvas media');
			}
			await files.writeFileStream(target, source.stream(), cancellation.token, { sizeBytes: source.size, overwrite: false, ...check() });
		}
	}
}

/** A checkpoint owns its layer identities until the conditional commit. */
export async function writeCanvasPackage(files: IFileService, resource: URI, snapshot: NativeSnapshot, name: string, expectedRevision: string | undefined, check: () => { writeGeneration?: string; }, previous?: PreviousPackage, lease?: ArtifactWriteLease) {
	const folder = resource.joinPathSegment('blocks');
	check();
	const [{ manifest, index, blocks }] = await Promise.all([
		encodeNativePackage(snapshot, name, previous),
		previous ? undefined : files.createDirectory(folder),
	]);
	const pending = [...blocks];
	for (let i = 0; i < pending.length; i += 16) {
		const group = pending.slice(i, i + 16);
		check();
		if (await lease?.stageBlocks?.(group)) continue;
		const results = await Promise.allSettled(group.map(async ([hash, bytes]) => {
			const target = folder.joinPathSegment(hash);
			// Immutable blocks can race with another save or a failed attempt.
			// Create exclusively and verify the winner only on collision.
			try {
				await files.writeFileBytes(target, bytes, { create: true, overwrite: false, ...check() });
			} catch (error) {
				if (toFileSystemProviderErrorCode(error as Error) !== FileSystemProviderErrorCode.FileExists) throw error;
				const prior = await files.readFileBytes(target, { size: bytes.length });
				if (await artifactDigest(prior.bytes) !== hash) throw new Error('Invalid existing canvas block');
			}
		}));
		for (const result of results) if (result.status === 'rejected') throw result.reason;
	}
	const target = resource.joinPathSegment('manifest.json');
	const live = canvasBlockHashes(index);
	const prior = previous && canvasBlockHashes(previous.index);
	const stale = previous?.index.retired?.filter(key => !live.has(key) && !prior?.has(key)) ?? [];
	if (lease?.publish) {
		check();
		try {
			const revision = await lease.publish(expectedRevision, manifest, stale);
			return { revision, index };
		} catch (error) {
			// Transport loss after the rename must not replay a save.
			if (error instanceof FileRevisionConflictError) throw error;
			const read = await files.readFile(target).catch(() => undefined);
			if (read?.content !== manifest || read.revision !== await artifactDigest(manifest)) throw error;
			return { revision: read.revision, index };
		}
	}
	const result = await files.writeFile({ resource: target, content: manifest, expectedRevision }, {
		create: expectedRevision === undefined, overwrite: expectedRevision !== undefined, ...check(),
	});
	// Keep the preceding revision for recovery. A failed collection cannot
	// roll back a committed save. Never delete media or a live/reused block.
	if (stale.length) {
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
