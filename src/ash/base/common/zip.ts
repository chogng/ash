import { exactBytes, type IByteSource } from './byteStream.js';
import { VSBuffer } from './buffer.js';

const maxArchiveBytes = 64 * 1024 * 1024;
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
	let value = index;
	for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
	return value >>> 0;
});

/** ZIP's checksum is shared by stored-file creation and browser extraction. */
export function crc32(bytes: Uint8Array, previous = 0): number {
	let value = previous ^ 0xffffffff;
	for (let i = 0; i < bytes.length; i++) value = crcTable[(value ^ bytes[i]!) & 255]! ^ (value >>> 8);
	return (value ^ 0xffffffff) >>> 0;
}

/** Package paths are relative and cannot escape their archive root. */
export function isValidZipPath(path: string): boolean {
	return !!path && !path.startsWith('/') && !/[\\:\0]/u.test(path) && !path.split('/').some(part => !part || part === '.' || part === '..');
}

const sentinel = 0xffffffff;

interface ZipPart {
	readonly path: string;
	readonly contents: Uint8Array | IByteSource;
}

function plan(files: readonly ZipPart[], limit: number) {
	const names = new Set<string>();
	let start = 0, length = 0;
	const entries = files.map(({ path, contents }) => {
		if (!isValidZipPath(path)) throw new TypeError('Invalid ZIP part path');
		if (names.has(path.toLowerCase())) throw new TypeError('ZIP paths must be unique');
		names.add(path.toLowerCase());
		const name = encoder.encode(path);
		if (name.length > 0xffff) throw new RangeError('ZIP part path is too long');
		const descriptor = !ArrayBuffer.isView(contents);
		const size = descriptor ? contents.size : contents.byteLength;
		if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('Invalid ZIP part size');
		const offset = start;
		const wide = size >= sentinel;
		start += 30 + name.length + (wide ? 20 : 0) + size + (descriptor ? wide ? 24 : 16 : 0);
		length += 46 + name.length + (wide || offset >= sentinel ? 4 : 0) + (wide ? 16 : 0) + (offset >= sentinel ? 8 : 0);
		return { name, size, offset, contents, descriptor, wide, checksum: 0 };
	});
	const zip64 = start >= sentinel || length >= sentinel || entries.length >= 0xffff;
	const size = start + length + (zip64 ? 76 : 0) + 22;
	if (!Number.isSafeInteger(size) || size > limit) throw new RangeError('ZIP exceeds byte limit');
	return { entries, start, length, size, zip64 };
}

type Entry = ReturnType<typeof plan>['entries'][number];

// The two headers share the fields from "version needed" through the extra length.
function header(entry: Entry, central: boolean): Uint8Array {
	const { name, size, offset, wide, descriptor, checksum } = entry;
	const base = central ? 46 : 30;
	const shift = central ? 2 : 0;
	const wideOffset = central && offset >= sentinel;
	const extra = wide || wideOffset ? 4 + (wide ? 16 : 0) + (wideOffset ? 8 : 0) : 0;
	const bytes = new Uint8Array(base + name.length + extra);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
	if (central) {
		view.setUint16(4, extra ? 45 : 20, true);
		view.setUint32(42, wideOffset ? sentinel : offset, true);
	}
	view.setUint16(shift + 4, extra ? 45 : 20, true);
	view.setUint16(shift + 6, descriptor ? 0x808 : 0x800, true);
	view.setUint16(shift + 12, 0x21, true);
	view.setUint32(shift + 14, checksum, true);
	const length = wide ? sentinel : descriptor && !central ? 0 : size;
	view.setUint32(shift + 18, length, true);
	view.setUint32(shift + 22, length, true);
	view.setUint16(shift + 26, name.length, true);
	view.setUint16(shift + 28, extra, true);
	bytes.set(name, base);
	if (extra) {
		let at = base + name.length;
		view.setUint16(at, 1, true);
		view.setUint16(at + 2, extra - 4, true);
		at += 4;
		if (wide) {
			view.setBigUint64(at, BigInt(size), true);
			view.setBigUint64(at + 8, BigInt(size), true);
			at += 16;
		}
		if (wideOffset) view.setBigUint64(at, BigInt(offset), true);
	}
	return bytes;
}

function endRecord({ entries, start, length, zip64 }: ReturnType<typeof plan>): Uint8Array {
	const bytes = new Uint8Array(zip64 ? 98 : 22);
	const view = new DataView(bytes.buffer);
	const at = bytes.length - 22;
	if (zip64) {
		view.setUint32(0, 0x06064b50, true);
		view.setBigUint64(4, 44n, true);
		view.setUint16(12, 45, true);
		view.setUint16(14, 45, true);
		view.setBigUint64(24, BigInt(entries.length), true);
		view.setBigUint64(32, BigInt(entries.length), true);
		view.setBigUint64(40, BigInt(length), true);
		view.setBigUint64(48, BigInt(start), true);
		view.setUint32(56, 0x07064b50, true);
		view.setBigUint64(64, BigInt(start + length), true);
		view.setUint32(72, 1, true);
	}
	view.setUint32(at, 0x06054b50, true);
	view.setUint16(at + 8, Math.min(entries.length, 0xffff), true);
	view.setUint16(at + 10, Math.min(entries.length, 0xffff), true);
	view.setUint32(at + 12, Math.min(length, sentinel), true);
	view.setUint32(at + 16, Math.min(start, sentinel), true);
	return bytes;
}

function dataDescriptor({ checksum, size, wide }: Entry): Uint8Array {
	const bytes = new Uint8Array(wide ? 24 : 16);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, 0x08074b50, true);
	view.setUint32(4, checksum, true);
	if (wide) {
		view.setBigUint64(8, BigInt(size), true);
		view.setBigUint64(16, BigInt(size), true);
	} else {
		view.setUint32(8, size, true);
		view.setUint32(12, size, true);
	}
	return bytes;
}

/** Stored ZIP with a known wire length. Streamed parts use trailing checksums, so no seek or second pass is needed. */
export function createZipStream(files: readonly ZipPart[]): IByteSource {
	const archive = plan(files, Number.MAX_SAFE_INTEGER);
	return {
		size: archive.size,
		async *stream() {
			const entries = archive.entries.map(entry => ({ ...entry }));
			for (const entry of entries) {
				const { contents } = entry;
				if (ArrayBuffer.isView(contents)) {
					entry.checksum = crc32(contents);
					yield header(entry, false);
					yield contents;
				} else {
					yield header(entry, false);
					for await (const chunk of exactBytes(contents.stream(), entry.size)) {
						entry.checksum = crc32(chunk, entry.checksum);
						yield chunk;
					}
					yield dataDescriptor(entry);
				}
			}
			for (const entry of entries) yield header(entry, true);
			yield endRecord(archive);
		},
	};
}

/** Bounded synchronous writer for small in-memory documents. */
export function createZip(files: readonly { readonly path: string; readonly contents: VSBuffer; }[], limit = maxArchiveBytes): VSBuffer {
	const archive = plan(files.map(({ path, contents }) => ({ path, contents: contents.buffer })), limit);
	const result = VSBuffer.alloc(archive.size);
	let position = 0;
	const append = (bytes: Uint8Array) => { result.buffer.set(bytes, position); position += bytes.length; };
	for (const entry of archive.entries) {
		const bytes = entry.contents as Uint8Array;
		entry.checksum = crc32(bytes);
		append(header(entry, false));
		append(bytes);
	}
	for (const entry of archive.entries) append(header(entry, true));
	append(endRecord(archive));
	return result;
}
