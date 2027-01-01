import { loadCanvasRuntime } from '../../common/engine/canvasRuntime.js';
import { LRUCache } from '../../../../../base/common/map.js';
import { Disposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import type { IFileContent } from '../../../../../platform/files/common/files.js';
import { readCanvasFile, type CanvasDocument } from '../../common/model/canvasDocument.js';
import { decodeCanvasPackage, type CanvasDirectory, type CanvasBlockReader } from '../../common/storage/canvasPackage.js';
import { retainCanvasFile } from '../../common/model/canvasModel.js';

const maxBytes = 8 * 1024 * 1024;
const maxEntries = 4;
interface Entry {
	readonly selection?: string;
	readonly revision: string;
	readonly document: CanvasDocument;
	readonly root: IDisposable;
}

/** The source read always supplies the authoritative revision. A cache hit
 * never bypasses file access, ownership, media verification or font layout. */
export class CanvasDocumentCache extends Disposable {
	private readonly recent = new LRUCache<string, Entry>(maxEntries);
	private evict(key: string): void {
		const old = this.recent.peek(key);
		this.recent.delete(key);
		old?.root.dispose();
	}

	override dispose(): void {
		for (const key of this.recent.keys()) this.evict(key);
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
		await loadCanvasRuntime();
		const index = native?.index;
		const cacheable = !!revision && (index ? index.blocks.reduce((size, block) => size + block[1], 0) : content.length) <= maxBytes;
		if (!index && (!cacheable || this.isDisposed)) return readCanvasFile(content).document;

		const parsed = native ? await decodeCanvasPackage(native.index, native.read, true, native.slots?.map(i => native.index.blocks[i])) : readCanvasFile(content);
		const { document } = parsed;
		if (!cacheable || !parsed.cacheable || this.isDisposed) return document;
		// A concurrent catalog read can finish while the editor waits for storage.
		const concurrent = this.recent.peek(key);
		if (concurrent?.revision === revision && concurrent.selection === selection) return this.recent.get(key)!.document;
		this.evict(key);
		if (this.recent.size >= maxEntries) this.evict(this.recent.keys().next().value!);
		this.recent.set(key, { revision, selection, document, root: retainCanvasFile(document) });
		return document;
	}

	forget(key: string): void {
		this.evict(key);
	}
}
