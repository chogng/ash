import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { artifactDigest } from '../../../artifact/common/artifactStorage.js';
import { CanvasDocumentCache } from '../../browser/canvasDocumentCache.js';
import { CanvasPackageMedia, readCanvasPackage } from '../../browser/canvasPackageFiles.js';
import { WasmCanvasScene } from '../../common/engine/wasmCanvasScene.js';
import { CanvasWorkspaceId } from '../../common/canvasKinds.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { NativeBoard, NativeLeaf } from '../../common/model/canvasNativeBoard.js';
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

test('Native panes share a rotated compound path without expanding anchors or leaking a preview', async () => {
	const square = (a: number, b: number) => [[a, a], [b, a], [b, b], [a, b]].map(([x, y]) => ({ x, y, incoming: { x, y }, outgoing: { x, y } }));
	const ring = {
		id: generateUuid(), kind: 'path' as const, x: 10, y: 10, width: 100, height: 100, rotation: 0, fill: '#111111',
		closed: true, strokeWidth: 1, fillRule: 'evenodd' as const, nodes: square(0, 1), subpaths: [{ closed: true, nodes: square(.3, .7) }],
	};
	const frame = { id: generateUuid(), kind: 'frame' as const, x: 0, y: 0, width: 240, height: 240, rotation: 90, fill: '#ffffff', clip: true, children: [ring] };
	const { file, files, source } = await fixture([frame]);
	using cache = new CanvasDocumentCache(false);
	const { document } = await readCanvasPackage(files, cache, file, signal);
	using model = new CanvasModel();
	model.replace(document);
	const { version } = model;
	const entry = model.getShapeEntry(ring.id)!;
	assert.ok(entry.shape.kind === 'path');
	const block = bufferedPath(entry.shape)!;
	assert.equal(entry.world.rotation, 90);
	using first = new WasmCanvasScene();
	using second = new WasmCanvasScene();
	first.update(model.value.shapes, version);
	second.update(model.value.shapes, version);
	const point = { x: 180, y: 30 };
	assert.equal(first.hit(point, true, true)?.id, ring.id);
	assert.equal(first.hit({ x: 180, y: 60 }, true, true)?.id, frame.id);
	assert.ok(first.beginDrag(version, [entry.shape]));
	const [moved] = first.preview(version, [entry.shape], { x: 0, y: 160 })!;
	first.update([{ ...frame, children: [moved] }], version);
	assert.ok(first.endDrag(version));
	assert.equal(first.hit(point, true, true)?.id, frame.id);
	assert.equal(first.hit({ x: 180, y: 250 }, true, true), undefined);
	assert.equal(second.hit(point, true, true)?.id, ring.id);
	model.replaceShape(moved);
	assert.equal(model.getShapeEntry(ring.id)!.shape.x, 170);
	const original = parseCanvasDocument(source);
	const parent = original.shapes[0];
	assert.ok(parent.kind === 'frame');
	const expected = { ...parent, children: [{ ...parent.children[0], x: moved.x, y: moved.y }] };
	const edited = serializeCanvasDocument({ ...original, shapes: [expected] });
	assert.equal(model.serialized, edited);
	const snapshot = model.nativeSnapshot();
	using saved = snapshot.root;
	const encoded = await encodeNativePackage(snapshot, 'Moved');
	const restored = await decodeCanvasPackage(encoded.index, async hash => encoded.blocks.get(hash)!);
	using reopened = new CanvasModel();
	reopened.replace(restored.document);
	assert.equal(reopened.serialized, edited);
	model.undo();
	assert.equal(model.serialized, source);
	model.redo();
	assert.equal(model.serialized, edited);
	model.replace((await readCanvasPackage(files, cache, file, signal)).document);
	first.update(model.value.shapes, model.version);
	assert.equal(first.hit(point, true, true)?.id, ring.id);
	assert.equal(block.materialized, false);
});

test('Native draw and history leave unselected siblings unread across pane-local drags', async () => {
	const paths = [10, 180, 850].map(x => ({ ...path(6), x, rotation: 0 }));
	const frame = { id: generateUuid(), kind: 'frame' as const, x: 0, y: 0, width: 1000, height: 200, rotation: 0, fill: '#ffffff', clip: true, children: paths };
	const { index, blocks } = await fixture([frame]);
	const { document } = await decodeCanvasPackage(index, async hash => blocks.get(hash)!);
	const board = NativeBoard.get(document.shapes)!;
	const untouched = board.leaves[2];
	assert.ok(untouched instanceof NativeLeaf);
	// A read would have to cache the shape on this slot.
	Object.freeze(untouched);
	using model = new CanvasModel();
	model.replace(document);
	using first = new WasmCanvasScene();
	using second = new WasmCanvasScene();
	const update = (pane: WasmCanvasScene) => pane.update(model.value.shapes, model.version);
	const view = { x: 0, y: 0, width: 400, height: 200 };
	const centers = (pane: WasmCanvasScene) => Array.from(pane.draw(view)!.rows.filter((_, i) => i > 11 && i % 11 === 1));
	update(first);
	update(second);
	assert.deepEqual(centers(first), [55, 225]);
	assert.equal(first.draw({ ...view, x: 750 })!.rows[11], 3);
	model.refreshTextLayout();
	for (const [i, offset] of [30, -10].entries()) {
		const shape = model.getShapeEntry(paths[i].id)!.shape;
		assert.equal(shape.fill, paths[i].fill);
		assert.ok(first.beginDrag(model.version, [shape]));
		const [moved] = first.preview(model.version, [shape], { x: offset, y: 0 })!;
		first.update(first.previewRoots(model.value.shapes, moved)!, model.version);
		assert.equal(centers(first)[i], paths[i].x + 45 + offset);
		assert.equal(centers(second)[i], paths[i].x + 45);
		assert.ok(first.endDrag(model.version));
		model.replaceShape(moved);
		update(first);
		update(second);
		assert.deepEqual(centers(first), centers(second));
	}
	assert.deepEqual(centers(first), [85, 215]);
	assert.deepEqual(model.boardPins(document), new Set(paths.slice(0, 2).map(shape => shape.id)));
	model.undo();
	update(first);
	assert.deepEqual(centers(first), [85, 225]);
	model.undo();
	update(second);
	assert.deepEqual(centers(second), [55, 225]);
	model.redo();
	model.redo();
	using reopened = new WasmCanvasScene();
	update(reopened);
	assert.deepEqual(centers(reopened), [85, 215]);
});

test('Saving a translated primitive reads bounds without projecting other leaves', async () => {
	const shapes = Array.from({ length: 128 }, (_, i) => ({
		id: generateUuid(), kind: i % 2 ? 'ellipse' as const : 'rectangle' as const,
		x: i * 100, y: 0, width: 50, height: 50, rotation: 0, fill: '#884411',
	}));
	const { index, blocks } = await fixture(shapes);
	const { document } = await decodeCanvasPackage(index, async hash => blocks.get(hash)!);
	using model = new CanvasModel();
	model.replace(document);
	const board = NativeBoard.get(document.shapes)!;
	Object.freeze(board.leaves[0]);
	const before = model.nativeSnapshot();
	using original = before.root;
	const moved = { ...shapes[1], y: -100 };
	model.replaceShape(moved);
	const after = model.nativeSnapshot();
	using current = after.root;
	const encoded = await encodeNativePackage(after, 'Moved', { index, root: original });
	assert.equal(encoded.blocks.size, 1);
	assert.ok(encoded.index.tiles![0][3] <= moved.y);
	const loaded = await decodeCanvasPackage(encoded.index, async hash => encoded.blocks.get(hash) ?? blocks.get(hash)!);
	using restored = new CanvasModel();
	restored.replace(loaded.document);
	assert.deepEqual(restored.getShapeEntry(moved.id)?.shape, moved);
	assert.equal(model.serialized, restored.serialized);
});

test('A frame followed by a root leaf keeps its original ownership', async () => {
	const frame = { id: generateUuid(), kind: 'frame' as const, x: 0, y: 0, width: 200, height: 200, rotation: 0, fill: '#ffffff', clip: true, children: [path(4)] };
	const { index, blocks, source } = await fixture([frame, path(4)]);
	const { document } = await decodeCanvasPackage(index, async hash => blocks.get(hash)!);
	using model = new CanvasModel();
	model.replace(document);
	assert.equal(serializeCanvasDocument(model.value), source);
});

test('Compact native rows preserve optional fields and reject invalid fill rules', async () => {
	const shape = path(5);
	assert.ok(shape.kind === 'path');
	const { index, blocks, source } = await fixture([
		{ ...shape, fillRule: 'evenodd', subpaths: [] },
		{ ...shape, id: generateUuid(), stroke: '#ff0000', strokeAlignment: 'outside' },
		{ ...shape, id: generateUuid(), closed: false },
	]);
	const { document } = await decodeCanvasPackage(index, async hash => blocks.get(hash)!);
	using model = new CanvasModel();
	model.replace(document);
	using pane = new WasmCanvasScene();
	pane.update(model.value.shapes, model.version);
	assert.equal(serializeCanvasDocument(model.value), source);
	assert.equal(model.serialized, source);
	const bytes = blocks.get(index.blocks[0][0])!.slice();
	const rule = new TextEncoder().encode('evenodd');
	const offset = bytes.findIndex((_, i) => rule.every((v, j) => bytes[i + j] === v));
	assert.ok(offset >= 0);
	bytes.set(new TextEncoder().encode('invalid'), offset);
	await assert.rejects(decodeCanvasPackage({ ...index, blocks: [[await artifactDigest(bytes), bytes.length]] }, async () => bytes));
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
