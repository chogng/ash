export interface IByteSource {
	readonly size: number;
	stream(): AsyncIterable<Uint8Array>;
}

export interface IByteReader {
	readonly size: number;
	read(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array>;
}

export const byteChunkSize = 256 * 1024;

export function byteSource(bytes: Uint8Array): IByteSource {
	return {
		size: bytes.byteLength,
		async *stream() {
			for (let i = 0; i < bytes.length; i += byteChunkSize) yield bytes.subarray(i, i + byteChunkSize);
		},
	};
}

/** Consume the producer to completion, including any final integrity checks. */
export async function* exactBytes(chunks: AsyncIterable<Uint8Array>, size: number): AsyncIterable<Uint8Array> {
	let remaining = size;
	for await (const chunk of chunks) {
		remaining -= chunk.byteLength;
		if (remaining < 0) throw new RangeError('Stream exceeds declared size');
		if (chunk.byteLength) yield chunk;
	}
	if (remaining !== 0) throw new Error('Truncated byte stream');
}

export async function collectBytes(source: IByteSource): Promise<Uint8Array> {
	const bytes = new Uint8Array(source.size);
	let offset = 0;
	for await (const chunk of exactBytes(source.stream(), source.size)) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}
	return bytes;
}

/** Batch small records for IPC and keep each transfer within one chunk. */
export async function* chunkBytes(input: AsyncIterable<Uint8Array>, size: number): AsyncIterable<Uint8Array> {
	const capacity = Math.max(1, Math.min(byteChunkSize, size));
	let buffer: Uint8Array | undefined;
	let used = 0;
	for await (const bytes of input) {
		for (let offset = 0; offset < bytes.length;) {
			if (!used && bytes.length - offset >= capacity) {
				yield bytes.subarray(offset, offset + capacity);
				offset += capacity;
				continue;
			}
			buffer ??= new Uint8Array(capacity);
			const count = Math.min(bytes.length - offset, capacity - used);
			buffer.set(bytes.subarray(offset, offset + count), used);
			used += count;
			offset += count;
			if (used === capacity) {
				yield buffer;
				buffer = undefined;
				used = 0;
			}
		}
	}
	if (buffer) yield buffer.subarray(0, used);
}
