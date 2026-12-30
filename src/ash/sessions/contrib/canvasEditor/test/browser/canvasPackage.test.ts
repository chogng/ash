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
import { canvasDirectory, decodeCanvasPackage, encodeNativePackage } from '../../common/model/canvasPackage.js';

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
	using writer = new CanvasModel();
	writer.replace(parseCanvasDocument(source));
	const snapshot = writer.nativeSnapshot();
	using owned = snapshot.root;
	const encoded = await encodeNativePackage(snapshot, 'Sample');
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
	return { ...encoded, index, calls, file, files, source };
}

test('Large native controls survive unaligned reads and reach the Rust writer without expanded anchors', async () => {
	const { index, calls, file, files, source } = await fixture([path(6000), path(6000)]);
	assert.equal(index.blocks.length, 2);
	assert.ok(file.content.length < 1024);
	assert.equal(calls.length, 0);
	using cache = new CanvasDocumentCache(false);
	const { document } = await readCanvasPackage(files, cache, file, signal);
	assert.equal(calls.length, 2);
	using model = new CanvasModel();
	model.replace(document);
	assert.equal(model.serialized, source);
	for (const shape of model.value.shapes) assert.ok(shape.kind === 'path' && bufferedPath(shape)?.materialized === false);
	const next = await readCanvasPackage(files, cache, file, signal);
	assert.equal(next.document, document);
	assert.equal(calls.length, 2);
	assert.deepEqual(document, parseCanvasDocument(source));
});

test('Rust field offsets preserve Unicode, a leading BOM, wide integers and nested styles', async () => {
	const label = '\uFEFFnotes · 𝄞 🖌';
	const shape = {
		id: generateUuid(), kind: 'text' as const, text: label, fontSize: 16, x: -3000000000,
		y: 4000000000, width: 230.5, height: 72, rotation: -14.5, fill: '#114422',
		textRuns: [{ start: 0, end: 3, style: { fontWeight: 700, fontStyle: 'italic' as const } }]
	};
	const { index, blocks, source } = await fixture([shape, { ...shape, id: generateUuid(), text: 'head\0tail' }, path(5)]);
	const { document } = await decodeCanvasPackage(index, async hash => blocks.get(hash)!);
	assert.equal(serializeCanvasDocument(document), source);
	using model = new CanvasModel();
	model.replace(document);
	assert.equal(model.serialized, source);
});

test('A full board shrinks to the viewport without retaining a full control buffer', async () => {
	const shapes = Array.from({ length: 512 }, (_, i) => ({ ...path(5), x: i * 500 }));
	const { file, files, calls } = await fixture(shapes);
	using cache = new CanvasDocumentCache(false);
	const { document, tiles } = await readCanvasPackage(files, cache, file, signal, { x: -100, y: -100, width: 300000, height: 500 });
	assert.ok(tiles?.complete);
	using model = new CanvasModel();
	model.replace(document);
	const saved = model.nativeSnapshot();
	using pin = saved.root;
	calls.length = 0;
	const view = { x: 350, y: -50, width: 250, height: 300 };
	const next = await tiles.expand(view, undefined, undefined, { saved, pins: () => new Set() });
	assert.equal(calls.length, 0);
	assert.equal(tiles.slots.length, 5);
	assert.equal(next.shapes.length, 256);
	assert.equal(next.shapes[0], document.shapes[0]);
	const first = next.shapes[0];
	assert.ok(first.kind === 'path');
	assert.equal(bufferedPath(first)!.span(1).buffer.byteLength, 64 * 5 * 6 * 8);
	model.replace(next);
	assert.equal(model.serialized, serializeCanvasDocument(next));
});

test('An ASH3 object table with aligned frames opens and migrates to ASH4 on save', async () => {
	const shape = { id: generateUuid(), kind: 'rectangle' as const, x: 7, y: 15, width: 60, height: 23, rotation: 42, fill: '#112233' };
	const { source, index } = await fixture([shape]);
	const header = JSON.parse(source);
	const layer = header.artifacts[header.artifactOrder[0]].objects[shape.id];
	for (const axis of ['x', 'y', 'width', 'height', 'rotation']) delete layer[axis];
	const metadata = new TextEncoder().encode(JSON.stringify(header));
	const start = Math.ceil((16 + metadata.length) / 8) * 8;
	const bytes = new Uint8Array(start + 40);
	const view = new DataView(bytes.buffer);
	bytes.set(new TextEncoder().encode('ASH3'));
	view.setUint32(4, metadata.length, true);
	view.setUint32(8, 1, true);
	bytes.set(metadata, 16);
	[7, 15, 60, 23, 42].forEach((v, i) => view.setFloat64(start + i * 8, v, true));
	const legacy = canvasDirectory(JSON.stringify({ ...index, schemaVersion: 3, blocks: [[await artifactDigest(bytes), bytes.length]] }))!;
	using model = new CanvasModel();
	model.replace((await decodeCanvasPackage(legacy, async () => bytes)).document);
	assert.equal(model.serialized, source);
	const snapshot = model.nativeSnapshot();
	using pin = snapshot.root;
	assert.equal((await encodeNativePackage(snapshot, 'Migrated')).index.schemaVersion, 4);
});

test('A native directory never substitutes stale, damaged, or misidentified data', async () => {
	const { index, blocks, manifest } = await fixture([path(4)]);
	const read = async (hash: string) => blocks.get(hash)!;
	assert.throws(() => canvasDirectory(manifest.replace(index.blocks[0][0], '../outside')));
	assert.throws(() => canvasDirectory(JSON.stringify({ ...index, blocks: [['0'.repeat(64), 2 ** 32]] })));
	await assert.rejects(decodeCanvasPackage({ ...index, documentId: generateUuid() }, read));
	await assert.rejects(decodeCanvasPackage(index, async hash => (await read(hash)).subarray(8)));
	await assert.rejects(decodeCanvasPackage(index, async hash => (await read(hash)).map(v => v ^ 3)));
	const controls = blocks.get(index.blocks[0][0])!.slice();
	new DataView(controls.buffer).setFloat64(controls.length - 8, Infinity, true);
	const key = await artifactDigest(controls);
	blocks.set(key, controls);
	await assert.rejects(decodeCanvasPackage({ ...index, blocks: [[key, controls.length]] }, read), /invalidDocument|controls/);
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

test('Rotated compound curves are picked exactly after loading just the candidate block', async () => {
	const { WasmCanvasScene } = await import('../../common/engine/wasmCanvasScene.js');
	const contour = (radius: number) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => {
		const point = { x: .5 + radius * dx, y: .5 + radius * dy };
		return { ...point, incoming: point, outgoing: point };
	});
	const paths: CanvasShape[] = Array.from({ length: 256 }, (_, n) => ({
		...path(4), kind: 'path', x: 300 * n, y: 0, width: 100, height: 100, rotation: 90, nodes: contour(.8),
		subpaths: [{ nodes: contour(.25), closed: true }], fillRule: 'evenodd', closed: true, strokeWidth: 1,
	}));
	const { index, calls, file, files } = await fixture(paths);
	using cache = new CanvasDocumentCache(false);
	const view = { x: 0, y: 0, width: 320, height: 180 };
	const { tiles } = await readCanvasPackage(files, cache, file, signal, view);
	assert.ok(tiles);
	assert.equal(calls.length, 2);
	const x = 300 * 140 + 50;
	const partial = await tiles.expand({ x, y: 120, width: 0, height: 0 });
	assert.deepEqual(calls.slice(2), [index.blocks[3][0]]);
	using model = new CanvasModel();
	model.replace(partial);
	using scene = new WasmCanvasScene();
	scene.update(model.value.shapes, model.version);
	assert.equal(scene.hit({ x, y: 50 }, true, true), undefined);
	assert.equal(scene.hit({ x, y: 120 }, true, true)?.id, paths[140].id);
	assert.deepEqual((await tiles.expand()).shapes, paths);
});
