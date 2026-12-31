import { byteChunkSize, collectBytes, exactBytes, type IByteReader, type IByteSource } from '../common/byteStream.js';
import { Lazy } from '../common/lazy.js';
import { crc32, isValidZipPath } from '../common/zip.js';

const decoder = new TextDecoder('utf-8', { fatal: true });
const defaultEntryLimit = 2000;
const defaultLimit = 64 * 1024 * 1024;
const endRecordSize = 22;

export interface IZipEntry extends IByteSource {
	readonly compressedSize: number;
	/** Read and verify this entry once, sharing the result for the lifetime of the directory. */
	buffer(): Promise<Uint8Array>;
}

export type ZipSource = Blob | Uint8Array | IByteReader;

function byteLength(source: ZipSource): number {
	return ArrayBuffer.isView(source) ? source.byteLength : source.size;
}

async function range(source: ZipSource, offset: number, length: number, signal: AbortSignal): Promise<Uint8Array> {
	signal.throwIfAborted();
	if (offset < 0 || length < 0 || offset > byteLength(source) - length) throw new TypeError('Invalid ZIP range');
	if (ArrayBuffer.isView(source)) return source.subarray(offset, offset + length);
	const bytes = 'slice' in source ? new Uint8Array(await source.slice(offset, offset + length).arrayBuffer()) : await source.read(offset, length, signal);
	signal.throwIfAborted();
	if (bytes.length !== length) throw new TypeError('Truncated ZIP range');
	return bytes;
}

function uint64(data: DataView, at: number): number {
	const number = Number(data.getBigUint64(at, true));
	if (!Number.isSafeInteger(number)) throw new RangeError('Invalid ZIP64 offset or size');
	return number;
}

function view(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

async function directoryRecord(source: ZipSource, signal: AbortSignal) {
	signal.throwIfAborted();
	const length = byteLength(source);
	if (!Number.isSafeInteger(length) || length < endRecordSize) throw new TypeError('Invalid ZIP size');
	// Most Office files have no comment. Only scan the full comment range when necessary.
	let offset = length - endRecordSize;
	let tail = view(await range(source, offset, endRecordSize, signal));
	if (tail.getUint32(0, true) !== 0x06054b50 || tail.getUint16(20, true)) {
		offset = Math.max(0, offset - 0xffff);
		tail = view(await range(source, offset, length - offset, signal));
	}
	for (let i = tail.byteLength - endRecordSize; i >= 0; i--) {
		if (tail.getUint32(i, true) !== 0x06054b50 || i + endRecordSize + tail.getUint16(i + 20, true) !== tail.byteLength) continue;
		let count = tail.getUint16(i + 10, true);
		let size = tail.getUint32(i + 12, true);
		let start = tail.getUint32(i + 16, true);
		let end = offset + i;
		if (tail.getUint32(i + 4, true) || tail.getUint16(i + 8, true) !== count) throw new TypeError('Invalid ZIP directory bounds');
		if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
			const locator = view(await range(source, end - 20, 20, signal));
			const record = uint64(locator, 8);
			if (locator.getUint32(0, true) !== 0x07064b50 || locator.getUint32(4, true) || locator.getUint32(16, true) !== 1 || record > end - 76) throw new TypeError('Invalid ZIP64 locator');
			const data = view(await range(source, record, 56, signal));
			if (data.getUint32(0, true) !== 0x06064b50 || uint64(data, 4) !== end - record - 32 || data.getUint32(16, true) || data.getUint32(20, true)
				|| uint64(data, 24) !== uint64(data, 32)) throw new TypeError('Invalid ZIP64 directory');
			count = uint64(data, 32);
			size = uint64(data, 40);
			start = uint64(data, 48);
			end = record;
		}
		if (start > end - size || count > Math.floor(size / 46)) throw new TypeError('Invalid ZIP directory bounds');
		return { count, size, start };
	}
	throw new TypeError('Invalid ZIP directory');
}

/** Inflate exactly the validated byte count and stop on overflow or cancellation. */
export async function inflate(data: Blob, size: number, signal: AbortSignal, format: 'deflate-raw' | 'deflate' = 'deflate-raw'): Promise<Uint8Array> {
	signal.throwIfAborted();
	const output = new Uint8Array(size);
	const reader = data.stream().pipeThrough(new DecompressionStream(format), { signal }).getReader();
	let offset = 0;
	try {
		for (; ;) {
			signal.throwIfAborted();
			const chunk = await reader.read();
			if (chunk.done) break;
			if (offset + chunk.value.length > size) throw new RangeError('Expansion exceeds declared size');
			output.set(chunk.value, offset);
			offset += chunk.value.length;
		}
	} finally {
		await reader.cancel();
	}
	if (offset !== size) throw new TypeError('Truncated compressed data');
	return output;
}

interface EntryLocation {
	readonly name: string;
	readonly local: number;
	readonly method: number;
	readonly flags: number;
	readonly checksum: number;
	readonly size: number;
	readonly compressedSize: number;
	end: number;
}

function zip64Fields(extra: Uint8Array, size: number, compressedSize: number, local = 0) {
	const data = view(extra);
	let at = 0;
	while (at + 4 <= extra.length && data.getUint16(at, true) !== 1) at += 4 + data.getUint16(at + 2, true);
	if (at + 4 > extra.length || at + 4 + data.getUint16(at + 2, true) > extra.length) throw new TypeError('Missing ZIP64 extra field');
	const values = view(extra.subarray(at + 4, at + 4 + data.getUint16(at + 2, true)));
	let pos = 0;
	if (size === 0xffffffff) { size = uint64(values, pos); pos += 8; }
	if (compressedSize === 0xffffffff) { compressedSize = uint64(values, pos); pos += 8; }
	if (local === 0xffffffff) local = uint64(values, pos);
	return { size, compressedSize, local };
}

function location(bytes: Uint8Array, nameLength: number, extra: number): EntryLocation {
	const data = view(bytes);
	const name = decoder.decode(bytes.subarray(46, 46 + nameLength));
	let size = data.getUint32(24, true), compressedSize = data.getUint32(20, true), local = data.getUint32(42, true);
	if (size === 0xffffffff || compressedSize === 0xffffffff || local === 0xffffffff) {
		({ size, compressedSize, local } = zip64Fields(bytes.subarray(46 + nameLength, 46 + nameLength + extra), size, compressedSize, local));
	}
	return { name, size, compressedSize, local, flags: data.getUint16(8, true), method: data.getUint16(10, true), checksum: data.getUint32(16, true), end: 0 };
}

async function checkDescriptor(source: ZipSource, entry: EntryLocation, offset: number, wide: boolean, signal: AbortSignal) {
	const available = entry.end - offset;
	const length = wide ? 20 : 12;
	if (available < length) throw new TypeError('Truncated ZIP descriptor');
	const data = view(await range(source, offset, Math.min(available, length + 4), signal));
	const at = data.byteLength >= length + 4 && data.getUint32(0, true) === 0x08074b50 ? 4 : 0;
	const compressed = wide ? uint64(data, at + 4) : data.getUint32(at + 4, true);
	const size = wide ? uint64(data, at + 12) : data.getUint32(at + 8, true);
	if (data.getUint32(at, true) !== entry.checksum || compressed !== entry.compressedSize || size !== entry.size) throw new TypeError('Invalid ZIP descriptor');
}

async function* readEntry(source: ZipSource, entry: EntryLocation, signal: AbortSignal): AsyncIterable<Uint8Array> {
	const { local, method, size, compressedSize, checksum, end, flags } = entry;
	const header = view(await range(source, local, 30, signal));
	const nameLength = header.getUint16(26, true);
	const offset = local + 30 + nameLength + header.getUint16(28, true);
	if (offset > end - compressedSize || header.getUint32(0, true) !== 0x04034b50 || header.getUint16(8, true) !== method
		|| header.getUint16(6, true) !== flags || decoder.decode(await range(source, local + 30, nameLength, signal)) !== entry.name) {
		throw new TypeError('Invalid ZIP header');
	}
	async function* chunks() {
		for (let i = 0; i < compressedSize; i += byteChunkSize) {
			yield await range(source, offset + i, Math.min(byteChunkSize, compressedSize - i), signal);
		}
	}
	let crc = 0;
	const input = method === 8 ? inflateChunks(chunks(), signal) : chunks();
	for await (const bytes of exactBytes(input, size)) {
		signal.throwIfAborted();
		crc = crc32(bytes, crc);
		yield bytes;
	}
	signal.throwIfAborted();
	if (crc !== checksum) throw new TypeError('ZIP checksum mismatch');
	const localCompressed = header.getUint32(18, true), localSize = header.getUint32(22, true);
	const wide = localCompressed === 0xffffffff || localSize === 0xffffffff;
	if (flags & 8) {
		await checkDescriptor(source, entry, offset + compressedSize, wide || size >= 0xffffffff || compressedSize >= 0xffffffff, signal);
	} else {
		const expected = wide
			? zip64Fields(await range(source, local + 30 + nameLength, header.getUint16(28, true), signal), localSize, localCompressed)
			: { size: localSize, compressedSize: localCompressed };
		if (header.getUint32(14, true) !== checksum || expected.compressedSize !== compressedSize || expected.size !== size) throw new TypeError('Inconsistent ZIP header');
	}
}

async function* inflateChunks(input: AsyncGenerator<Uint8Array>, signal: AbortSignal) {
	const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
		async pull(controller) {
			const next = await input.next();
			if (next.done) controller.close();
			else controller.enqueue(Uint8Array.from(next.value));
		},
		async cancel() { await input.return(undefined); },
	});
	const reader = stream.pipeThrough(new DecompressionStream('deflate-raw'), { signal }).getReader();
	try {
		for (; ;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			yield chunk.value;
		}
	} finally {
		await reader.cancel();
	}
}

/** Numeric budgets protect buffered document readers. Streaming callers instead bound decompression amplification. */
export async function openZip(source: ZipSource, signal: AbortSignal, policy: number | { maxExpansionRatio: number; } = defaultLimit): Promise<Map<string, IZipEntry>> {
	const { count, size: directorySize, start } = await directoryRecord(source, signal);
	const limit = typeof policy === 'number' ? policy : Number.MAX_SAFE_INTEGER;
	if (directorySize > limit || typeof policy === 'number' && count > defaultEntryLimit) throw new TypeError('Invalid ZIP directory bounds');
	const entries = new Map<string, IZipEntry>();
	const names = new Set<string>();
	const locations: EntryLocation[] = [];
	let position = 0, expanded = 0, compressed = 0;
	let windowStart = 0;
	let window: Uint8Array = new Uint8Array();
	for (let i = 0; i < count; i++) {
		signal.throwIfAborted();
		if (position + 46 > directorySize) throw new TypeError('Invalid ZIP entry');
		// A complete central record, including its three 16-bit variable fields, fits in one window.
		if (windowStart + window.length < Math.min(directorySize, position + 46 + 3 * 0xffff)) {
			windowStart = position;
			window = await range(source, start + position, Math.min(byteChunkSize, directorySize - position), signal);
		}
		const bytes = window.subarray(position - windowStart);
		const data = view(bytes);
		if (data.getUint32(0, true) !== 0x02014b50 || data.getUint16(34, true)) throw new TypeError('Invalid ZIP entry');
		const nameLength = data.getUint16(28, true), extra = data.getUint16(30, true);
		position += 46 + nameLength + extra + data.getUint16(32, true);
		if (position > directorySize) throw new TypeError('Invalid ZIP directory bounds');
		const entry = location(bytes, nameLength, extra);
		const { name, flags, local, method, size, compressedSize } = entry;
		const folder = name.endsWith('/');
		const path = folder ? name.slice(0, -1) : name;
		if (name.length >= 500 || !isValidZipPath(path) || names.has(path.toLowerCase()) || flags & ~0x80e
			|| (method !== 0 && method !== 8) || (method === 0 && size !== compressedSize) || local > start - 30 - compressedSize
			|| (folder && size) || (typeof policy !== 'number' && size > compressedSize * policy.maxExpansionRatio)) throw new TypeError('Unsupported ZIP entry');
		names.add(path.toLowerCase());
		locations.push(entry);
		if (folder) continue;

		let reserved = false;
		const reserve = () => {
			if (reserved) return;
			if (size > limit - expanded || compressedSize > limit - compressed) throw new RangeError('ZIP entries exceed byte limit');
			expanded += size;
			compressed += compressedSize;
			reserved = true;
		};
		const part: IZipEntry = {
			size, compressedSize,
			async *stream() {
				reserve();
				yield* readEntry(source, entry, signal);
			},
			async buffer() {
				signal.throwIfAborted();
				reserve();
				return contents.value;
			},
		};
		const contents = new Lazy(() => collectBytes(part));
		entries.set(name, part);
	}
	if (position !== directorySize) throw new TypeError('Invalid ZIP directory length');
	let end = start;
	for (const entry of locations.sort((a, b) => b.local - a.local)) {
		if (entry.local > end - 30 - entry.compressedSize) throw new TypeError('Overlapping ZIP entries');
		entry.end = end;
		end = entry.local;
	}
	return entries;
}

export async function unzipFiles(bytes: Uint8Array, signal: AbortSignal, limit = defaultLimit): Promise<Map<string, Uint8Array>> {
	if (bytes.length > limit) throw new TypeError('Invalid ZIP size');
	const files = new Map<string, Uint8Array>();
	for (const [path, entry] of await openZip(bytes, signal, limit)) files.set(path, await entry.buffer());
	return files;
}
