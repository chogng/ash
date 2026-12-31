import { byteChunkSize, type IByteSource } from '../../../base/common/byteStream.js';
import { generateUuid } from '../../../base/common/uuid.js';

/** Codecs deliver packets synchronously. Drain batches between frames so the
 * encoder never needs to retain the full movie or know its final size. */
export class MediaBuffer {
	private readonly name = 'ash-export-' + generateUuid();
	private directory?: FileSystemDirectoryHandle;
	private writer?: FileSystemWritableFileStream;
	private readonly blobs: Blob[] = [];
	private pending: Uint8Array<ArrayBuffer>[] = [];
	private buffered = 0;
	private size = 0;

	push(...parts: Uint8Array<ArrayBuffer>[]): void {
		for (const part of parts) {
			this.pending.push(part);
			this.buffered += part.byteLength;
			this.size += part.byteLength;
		}
	}

	async drain(): Promise<void> {
		if (this.buffered < byteChunkSize) return;
		if (!this.writer && !this.blobs.length && typeof globalThis.navigator?.storage?.getDirectory === 'function') {
			let directory: FileSystemDirectoryHandle | undefined;
			try {
				directory = await navigator.storage.getDirectory();
			} catch (error) {
				// Sandboxed previews may disable origin-private files.
				if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
			}
			if (directory) {
				const file = await directory.getFileHandle(this.name, { create: true });
				this.directory = directory;
				this.writer = await file.createWritable();
			}
		}
		await this.flush();
	}

	private async flush(): Promise<void> {
		if (!this.buffered) return;
		const data = new Blob(this.pending);
		this.pending = [];
		this.buffered = 0;
		if (this.writer) await this.writer.write(data);
		else this.blobs.push(data);
	}

	async finish(): Promise<IByteSource> {
		await this.drain();
		await this.flush();
		await this.writer?.close();
		this.writer = undefined;
		const data = this.directory ? await (await this.directory.getFileHandle(this.name)).getFile() : new Blob(this.blobs);
		if (data.size !== this.size) throw new Error('Incomplete encoded media');
		return {
			size: data.size,
			async *stream() {
				for (let offset = 0; offset < data.size; offset += byteChunkSize) {
					yield new Uint8Array(await data.slice(offset, offset + byteChunkSize).arrayBuffer());
				}
			},
		};
	}

	async dispose(): Promise<void> {
		this.pending = [];
		this.blobs.length = 0;
		try {
			await this.writer?.abort();
		} finally {
			const directory = this.directory;
			this.directory = undefined;
			this.writer = undefined;
			await directory?.removeEntry(this.name);
		}
	}
}
