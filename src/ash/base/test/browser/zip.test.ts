import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { test } from 'mocha';
import { VSBuffer } from '../../common/buffer.js';
import { collectBytes } from '../../common/byteStream.js';
import { createZip, createZipStream } from '../../common/zip.js';
import { openZip, unzipFiles } from '../../browser/zip.js';

test('browser ZIP extraction reads the common writer without losing Unicode, empty files or binary bytes', async () => {
	const files = [
		{ path: '资料/中文.txt', contents: VSBuffer.fromString('内容🙂') },
		{ path: 'empty', contents: VSBuffer.alloc(0) },
		{ path: 'binary', contents: VSBuffer.wrap(new Uint8Array([0, 127, 255])) },
	];
	const result = await unzipFiles(createZip(files).buffer, new AbortController().signal);
	assert.deepEqual([...result.keys()], files.map(file => file.path));
	for (const file of files) assert.deepEqual(result.get(file.path), file.contents.buffer);
});

test('a ZIP directory reads a requested Blob range once and leaves other payloads untouched', async () => {
	const archive = createZip([
		{ path: 'fonts/font', contents: VSBuffer.alloc(256 * 1024) },
		{ path: 'cover', contents: VSBuffer.fromString('image') },
	]).buffer;
	const source = new class extends Blob {
		read = 0;
		override slice(start?: number, end?: number) {
			const part = super.slice(start, end);
			this.read += part.size;
			return part;
		}
		override arrayBuffer(): Promise<ArrayBuffer> { throw new Error('Unexpected whole-file read'); }
	}([new Uint8Array(archive)]);
	const controller = new AbortController();
	const entries = await openZip(source, controller.signal, 1024);
	const cover = entries.get('cover')!;
	const [first, second] = await Promise.all([cover.buffer(), cover.buffer()]);
	assert.equal(new TextDecoder().decode(first), 'image');
	assert.equal(first, second);
	const directorySize = new DataView(archive.buffer, archive.byteOffset).getUint32(archive.length - 10, true);
	assert.equal(source.read, 22 + directorySize + 30 + 'cover'.length + cover.size);
	await assert.rejects(entries.get('fonts/font')!.buffer(), /byte limit/u);
	controller.abort();
	await assert.rejects(cover.buffer(), { name: 'AbortError' });
});

test('ZIP indexing handles comments and rejects truncated or ambiguous directories before reading payloads', async () => {
	const signal = new AbortController().signal;
	const contents = VSBuffer.fromString('part');
	const bytes = createZip(['a', 'b'].map(path => ({ path, contents }))).buffer;
	const archive = new Uint8Array(bytes.length + 4);
	archive.set(bytes);
	archive.set([80, 75, 5, 6], bytes.length);
	const view = new DataView(archive.buffer);
	view.setUint16(bytes.length - 2, 4, true);
	assert.equal((await openZip(new Blob([archive]), signal)).size, 2);
	await assert.rejects(openZip(archive.subarray(0, -1), signal), /directory/u);
	const directory = view.getUint32(bytes.length - 6, true);
	archive[directory + 46] = 'B'.charCodeAt(0);
	await assert.rejects(openZip(archive, signal), /Unsupported ZIP entry/u);
});

test('cancelling a ZIP entry during its header read skips the payload', async () => {
	const archive = createZip([{ path: 'a', contents: VSBuffer.fromString('body') }]).buffer;
	const controller = new AbortController();
	const source = new class extends Blob {
		override slice(start?: number, end?: number) {
			if (start === 0) controller.abort();
			return super.slice(start, end);
		}
	}([new Uint8Array(archive)]);
	const entries = await openZip(source, controller.signal);
	await assert.rejects(entries.get('a')!.buffer(), { name: 'AbortError' });
});

test('ZIP byte limits apply to the archive and the sum of expanded entries', async () => {
	const signal = new AbortController().signal;
	const data = new Uint8Array(512).fill(7);
	const contents = VSBuffer.wrap(deflateRawSync(data));
	const archive = createZip(['a', 'b'].map(path => ({ path, contents }))).buffer;
	// Retain the writer's offsets and replace its stored-entry metadata with Deflate metadata.
	const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
	const directory = view.getUint32(archive.length - 6, true);
	for (const central of [directory, directory + 47]) {
		const local = view.getUint32(central + 42, true);
		for (const method of [central + 10, local + 8]) {
			view.setUint16(method, 8, true);
			view.setUint32(method + 6, crc32(data), true);
			view.setUint32(method + 14, data.length, true);
		}
	}
	await assert.rejects(openZip(archive, signal, { maxExpansionRatio: 2 }), /Unsupported ZIP entry/u);
	const limit = data.length * 2;
	assert.deepEqual((await unzipFiles(archive, signal, limit)).get('b'), data);
	await assert.rejects(unzipFiles(archive, signal, archive.length - 1), /Invalid ZIP size/u);
	await assert.rejects(unzipFiles(archive, signal, limit - 1), /byte limit/u);
	view.setUint32(directory + 24, 1, true);
	await assert.rejects(unzipFiles(archive, signal), /exceeds declared size/u);
});

test('browser ZIP extraction rejects damaged payloads and cancellation', async () => {
	const archive = createZip([{ path: 'a', contents: VSBuffer.fromString('body') }]).buffer;
	archive[31] ^= 1;
	await assert.rejects(unzipFiles(archive, new AbortController().signal), /checksum/u);
	const controller = new AbortController(); controller.abort();
	await assert.rejects(unzipFiles(createZip([{ path: 'b', contents: VSBuffer.fromString('body') }]).buffer, controller.signal), { name: 'AbortError' });
});

test('ZIP64 directories keep all entries past the 16-bit count and reject unsafe offsets', async function () {
	this.timeout(30000);
	const empty = new Uint8Array();
	const archive = createZipStream(Array.from({ length: 65536 }, (_, index) => ({ path: 'item' + index, contents: empty })));
	const bytes = await collectBytes(archive);
	const signal = new AbortController().signal;
	const policy = { maxExpansionRatio: 1 };
	const entries = await openZip(bytes, signal, policy);
	assert.equal(entries.size, 65536);
	assert.deepEqual(await entries.get('item65535')!.buffer(), empty);
	new DataView(bytes.buffer).setBigUint64(bytes.length - 34, 2n ** 53n, true);
	await assert.rejects(openZip(bytes, signal, policy), /ZIP64/u);
});

test('a ZIP producer must match the exact declared size and finish its verification', async () => {
	for (const size of [0, 1, 2]) {
		const contents = { size, async *stream() { yield Uint8Array.of(5); if (size === 1) throw new Error('Invalid digest'); } };
		await assert.rejects(collectBytes(createZipStream([{ path: 'a', contents }])), /size|Truncated|digest/u);
	}
});
