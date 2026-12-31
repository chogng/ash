import assert from 'node:assert/strict';
import { test } from 'mocha';
import { byteChunkSize, byteSource, collectBytes } from '../../../../../base/common/byteStream.js';
import { openZip } from '../../../../../base/browser/zip.js';
import { createArtifactArchive, openArtifactArchive } from '../../browser/artifactArchive.js';

test('Ash round trips more than 256 MiB without requesting the whole media file', async function () {
	this.timeout(30000);
	const signal = new AbortController().signal;
	const chunk = new Uint8Array(byteChunkSize).fill(37);
	const size = 256 * 1024 * 1024 + 1;
	let started = false;
	const media = {
		size,
		async *stream() {
			started = true;
			for (let i = 0; i < size - 1; i += chunk.length) yield chunk;
			yield Uint8Array.of(91);
		},
	};
	const archive = createArtifactArchive('motion', new Map([['assets/movie', media]]));
	assert.equal(started, false);
	// Keep only references to the repeated media chunk, never a 256 MiB test allocation.
	const parts: { offset: number; bytes: Uint8Array; }[] = [];
	let length = 0;
	for await (const bytes of archive.stream()) {
		assert.ok(bytes.length <= byteChunkSize);
		parts.push({ offset: length, bytes });
		length += bytes.length;
	}
	assert.equal(length, archive.size);
	const source = {
		size: length,
		async read(offset: number, count: number) {
			assert.ok(count <= byteChunkSize);
			const result = new Uint8Array(count);
			for (const part of parts) {
				if (part.offset >= offset + count) break;
				if (part.offset + part.bytes.length <= offset) continue;
				result.set(part.bytes.subarray(Math.max(0, offset - part.offset), offset + count - part.offset), Math.max(0, part.offset - offset));
			}
			return result;
		},
	};
	const { kind, entries } = await openArtifactArchive(source, signal);
	assert.equal(kind, 'motion');
	let received = 0;
	for await (const bytes of entries.get('assets/movie')!.stream()) {
		assert.equal(bytes[0], received === size - 1 ? 91 : 37);
		received += bytes.length;
	}
	assert.equal(received, size);
});

test('Ash accepts large directories without changing the default document budget', async () => {
	const signal = new AbortController().signal;
	const parts = new Map(Array.from({ length: 2400 }, (_, i) => ['assets/' + i, Uint8Array.of(i)] as const));
	const bytes = await collectBytes(createArtifactArchive('motion', parts));
	const { entries } = await openArtifactArchive(new Blob([Uint8Array.from(bytes)]), signal);
	assert.equal(entries.size, parts.size);
	assert.deepEqual(await entries.get('assets/2399')!.buffer(), Uint8Array.of(2399));
	await assert.rejects(openZip(bytes, signal), /directory bounds/u);
});

test('Ash refuses damaged stored data, overlapping records and mismatched local names', async () => {
	const controller = new AbortController();
	const signal = controller.signal;
	const bytes = await collectBytes(createArtifactArchive('motion', new Map([['part', byteSource(Uint8Array.of(9))]])));
	const data = new DataView(bytes.buffer, bytes.byteOffset);
	const first = data.getUint32(bytes.length - 6, true);
	const second = first + 46 + data.getUint16(first + 28, true);
	const local = data.getUint32(second + 42, true);
	data.setUint32(second + 42, 0, true);
	await assert.rejects(openArtifactArchive(bytes, signal), /Overlapping/u);
	data.setUint32(second + 42, local, true);
	const { entries } = await openArtifactArchive(bytes, signal);
	const entry = entries.get('part')!;
	bytes[local + 30] ^= 1;
	await assert.rejects(collectBytes(entry), /header/u);
	bytes[local + 30] ^= 1;
	bytes[local + 34] ^= 1;
	await assert.rejects(collectBytes(entry), /checksum/u);
	bytes[local + 34] ^= 1;
	bytes[local + 39] ^= 1;
	await assert.rejects(collectBytes(entry), /descriptor/u);
	controller.abort();
	await assert.rejects(collectBytes(entry), { name: 'AbortError' });
});
