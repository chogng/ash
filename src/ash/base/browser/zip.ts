import { Lazy } from '../common/lazy.js';
import { crc32, isValidZipPath } from '../common/zip.js';

const decoder = new TextDecoder('utf-8', { fatal: true });
const defaultLimit = 64 * 1024 * 1024;
const endRecordSize = 22;

export interface IZipEntry {
	readonly size: number;
	readonly compressedSize: number;
	/** Read and verify this entry once, sharing the result for the lifetime of the directory. */
	buffer(): Promise<Uint8Array>;
}

type ZipSource = Blob | Uint8Array;

async function range(source: ZipSource, offset: number, length: number, signal: AbortSignal): Promise<Uint8Array> {
	signal.throwIfAborted();
	if (ArrayBuffer.isView(source)) return source.subarray(offset, offset + length);
	const data = await source.slice(offset, offset + length).arrayBuffer();
	signal.throwIfAborted();
	return new Uint8Array(data);
}

function view(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

async function directoryRecord(source: ZipSource, signal: AbortSignal) {
	signal.throwIfAborted();
	const length = ArrayBuffer.isView(source) ? source.byteLength : source.size;
	if (length < endRecordSize) throw new TypeError('Invalid ZIP size');
	// Most Office files have no comment. Only scan the full comment range when necessary.
	let offset = length - endRecordSize;
	let tail = view(await range(source, offset, endRecordSize, signal));
	if (tail.getUint32(0, true) !== 0x06054b50 || tail.getUint16(20, true)) {
		offset = Math.max(0, offset - 0xffff);
		tail = view(await range(source, offset, length - offset, signal));
	}
	for (let i = tail.byteLength - endRecordSize; i >= 0; i--) {
		if (tail.getUint32(i, true) !== 0x06054b50 || i + endRecordSize + tail.getUint16(i + 20, true) !== tail.byteLength) continue;
		const count = tail.getUint16(i + 10, true);
		const size = tail.getUint32(i + 12, true);
		const start = tail.getUint32(i + 16, true);
		if (tail.getUint32(i + 4, true) || tail.getUint16(i + 8, true) !== count || count > 2000 || start + size > offset + i) {
			throw new TypeError('Invalid ZIP directory bounds');
		}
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
	readonly local: number;
	readonly method: number;
	readonly checksum: number;
	readonly size: number;
	readonly compressedSize: number;
}

async function readEntry(source: ZipSource, entry: EntryLocation, directoryStart: number, signal: AbortSignal) {
	const { local, method, size, compressedSize, checksum } = entry;
	const header = view(await range(source, local, 30, signal));
	if (header.getUint32(0, true) !== 0x04034b50 || header.getUint16(8, true) !== method || header.getUint16(6, true) & 1) {
		throw new TypeError('Invalid ZIP header');
	}
	const offset = local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
	if (offset + compressedSize > directoryStart) throw new TypeError('Truncated ZIP entry');
	const part = source.slice(offset, offset + compressedSize);
	let output: Uint8Array;
	if (method === 8) {
		output = await inflate(ArrayBuffer.isView(part) ? new Blob([part]) : part, size, signal);
	} else {
		output = ArrayBuffer.isView(part) ? part : new Uint8Array(await part.arrayBuffer());
	}
	signal.throwIfAborted();
	if (output.length !== size || crc32(output) !== checksum) throw new TypeError('ZIP checksum mismatch');
	return output;
}

/** Index a ZIP once. Only requested entries consume the compressed and expanded byte budgets. */
export async function openZip(source: ZipSource, signal: AbortSignal, limit = defaultLimit): Promise<Map<string, IZipEntry>> {
	const { count, size: directorySize, start } = await directoryRecord(source, signal);
	if (directorySize > limit || directorySize < count * 46) throw new TypeError('Invalid ZIP directory bounds');
	const directory = await range(source, start, directorySize, signal);
	const index = view(directory);
	const entries = new Map<string, IZipEntry>();
	const names = new Set<string>();
	let position = 0, expanded = 0, compressed = 0;
	for (let i = 0; i < count; i++) {
		signal.throwIfAborted();
		if (position + 46 > directorySize || index.getUint32(position, true) !== 0x02014b50) throw new TypeError('Invalid ZIP entry');
		const flags = index.getUint16(position + 8, true), method = index.getUint16(position + 10, true);
		const checksum = index.getUint32(position + 16, true), compressedSize = index.getUint32(position + 20, true), size = index.getUint32(position + 24, true);
		const nameLength = index.getUint16(position + 28, true), local = index.getUint32(position + 42, true);
		const name = decoder.decode(directory.subarray(position + 46, position + 46 + nameLength));
		position += 46 + nameLength + index.getUint16(position + 30, true) + index.getUint16(position + 32, true);
		const folder = name.endsWith('/');
		if (position > directorySize || name.length >= 500 || !isValidZipPath(folder ? name.slice(0, -1) : name)
			|| names.has(name.toLowerCase()) || flags & 1 || (method !== 0 && method !== 8) || (method === 0 && size !== compressedSize)
			|| local + 30 + compressedSize > start || (folder && size)) {
			throw new TypeError('Unsupported ZIP entry');
		}
		names.add(name.toLowerCase());
		if (folder) continue;

		const contents = new Lazy(() => {
			if (expanded + size > limit || compressed + compressedSize > limit) throw new RangeError('ZIP entries exceed byte limit');
			expanded += size;
			compressed += compressedSize;
			return readEntry(source, { local, method, size, compressedSize, checksum }, start, signal);
		});
		entries.set(name, {
			size, compressedSize,
			async buffer() {
				signal.throwIfAborted();
				return contents.value;
			},
		});
	}
	return entries;
}

export async function unzipFiles(bytes: Uint8Array, signal: AbortSignal, limit = defaultLimit): Promise<Map<string, Uint8Array>> {
	if (bytes.length > limit) throw new TypeError('Invalid ZIP size');
	const files = new Map<string, Uint8Array>();
	for (const [path, entry] of await openZip(bytes, signal, limit)) files.set(path, await entry.buffer());
	return files;
}
