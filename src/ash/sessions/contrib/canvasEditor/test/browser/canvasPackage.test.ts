import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { artifactDigest } from '../../../artifact/common/artifactStorage.js';
import { CanvasDocumentCache } from '../../browser/canvasDocumentCache.js';
import { CanvasPackageMedia, readCanvasPackage } from '../../browser/canvasPackageFiles.js';
import { CanvasWorkspaceId } from '../../common/canvasKinds.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { bufferedPath } from '../../common/model/canvasPathBuffer.js';
import { canvasDirectory, decodeCanvasPackage, encodeCanvasPackage } from '../../common/model/canvasPackage.js';

const root = URI.file('/saved.ash-design');
const signal = new AbortController().signal;
function path(n: number): CanvasShape {
	const nodes = Array.from({ length: n }, (_, i) => {
		const x = i / n, y = i % 2;
		return { x, y, incoming: { x, y }, outgoing: { x, y } };
	});
	return { id: generateUuid(), kind: 'path', x: 10.5, y: 30, width: 90, height: 70, rotation: 45, fill: '#111111', closed: true, strokeWidth: 1, nodes };
}

async function fixture(shapes: CanvasShape[], mode = CanvasWorkspaceId.Design) {
	const source = serializeCanvasDocument(parseCanvasDocument(serializeCanvasDocument(documentFromShapes(shapes, { mode, documentId: generateUuid(), artifactId: generateUuid() }))));
	const encoded = await encodeCanvasPackage(source, 'Sample');
	const index = canvasDirectory(encoded.manifest)!;
	const calls: string[] = [];
	const files = {
		async readFileBytes(resource: URI) {
			const hash = resource.path.split('/').at(-1)!;
			calls.push(hash);
			const original = encoded.blocks.get(hash)!;
			// IPC and pooled buffers do not guarantee aligned views.
			const bytes = new Uint8Array(original.length + 1).subarray(1);
			bytes.set(original);
			return { resource, bytes, revision: hash };
		},
	};
	const file = { resource: root.joinPathSegment('manifest.json'), revision: 'saved', content: encoded.manifest };
	return { index, calls, file, files, source, ...encoded };
}

test('Native controls span files and reach the Rust writer without expanded anchors', async () => {
	const { index, calls, file, files, source } = await fixture([path(6000), path(6000)]);
	assert.equal(index.blocks.length, 3);
	assert.ok(file.content.length < 1024);
	assert.equal(calls.length, 0);
	using cache = new CanvasDocumentCache(false);
	const { document } = await readCanvasPackage(files, cache, file, signal);
	assert.equal(calls.length, 3);
	using model = new CanvasModel();
	model.replace(document);
	assert.equal(model.serialized, source);
	for (const shape of model.value.shapes) assert.ok(shape.kind === 'path' && bufferedPath(shape)?.materialized === false);
	const next = await readCanvasPackage(files, cache, file, signal);
	assert.equal(next.document, document);
	assert.equal(calls.length, 3);
	assert.deepEqual(document, parseCanvasDocument(source));
});

test('A native directory never substitutes stale, damaged, or misidentified data', async () => {
	const { index, blocks, manifest } = await fixture([path(4)]);
	const read = async (hash: string) => blocks.get(hash)!;
	assert.throws(() => canvasDirectory(manifest.replace(index.blocks[0][0], '../outside')));
	assert.throws(() => canvasDirectory(JSON.stringify({ ...index, blocks: [['0'.repeat(64), 2 ** 32]] })));
	await assert.rejects(decodeCanvasPackage({ ...index, documentId: generateUuid() }, read));
	await assert.rejects(decodeCanvasPackage(index, async hash => (await read(hash)).subarray(8)));
	await assert.rejects(decodeCanvasPackage(index, async hash => (await read(hash)).map(v => v ^ 3)));
	const controls = blocks.get(index.blocks[1][0])!.slice();
	new DataView(controls.buffer).setFloat64(0, Infinity, true);
	const key = await artifactDigest(controls);
	blocks.set(key, controls);
	await assert.rejects(decodeCanvasPackage({ ...index, blocks: [index.blocks[0], [key, controls.length]] }, read), /controls/);
});

test('Opening a native deck reads the first slide, then only the requested slide', async () => {
	const pages = Array.from({ length: 3 }, (_, i) => ({
		id: generateUuid(), kind: 'frame' as const, x: 300 * i, y: 0, width: 300, height: 180, rotation: 0, fill: '#ffffff', clip: true, children: [path(500)],
	}));
	const { index, file, files, calls, source, blocks } = await fixture(pages, CanvasWorkspaceId.Slides);
	assert.equal(index.pages?.length, 2);
	using cache = new CanvasDocumentCache(false);
	const { document, page } = await readCanvasPackage(files, cache, file, signal);
	assert.deepEqual(calls, index.blocks.map(([hash]) => hash));
	assert.ok(document.shapes[1].kind === 'frame' && document.shapes[1].sourcePage === 0);
	calls.length = 0;
	assert.deepEqual(await page!(1), pages[2]);
	assert.deepEqual(calls, index.pages![1][1].map(([hash]) => hash));
	assert.equal(serializeCanvasDocument((await decodeCanvasPackage(index, async key => blocks.get(key)!)).document), source);
});

test('Posters load before playback, concurrent movie requests share a read and corruption is retryable', async () => {
	const poster = Uint8Array.of(1, 2), movie = Uint8Array.of(3, 4);
	const imageHash = await artifactDigest(poster), digest = await artifactDigest(movie);
	const video = { mediaType: 'video/webm' as const, sha256: digest, path: 'assets/' + digest };
	const version = { id: generateUuid(), width: 1, height: 1, mediaType: 'image/png' as const, sha256: imageHash, path: 'assets/' + imageHash, video };
	const doc = documentFromShapes([], undefined, [{ id: generateUuid(), name: 'Movie', versions: [version] }]);
	let reads = 0;
	const media = new CanvasPackageMedia({
		async readFileBytes(resource) {
			reads++;
			return { resource, revision: 'a', bytes: reads <= 2 ? poster : movie };
		}
	}, root, signal);
	await media.open(doc);
	assert.equal(reads, 1);
	await assert.rejects(media.video(video), /does not match/);
	assert.equal(media.bytes.has(digest), false);
	assert.deepEqual(await Promise.all([media.video(video), media.video(video)]), [movie, movie]);
	assert.equal(reads, 3);
});
