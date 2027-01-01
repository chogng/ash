import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { DocumentCommands } from '../../common/commands/documentCommands.js';
import { artifactDigest } from '../../../artifact/common/artifactStorage.js';
import { CanvasDocumentCache } from '../../browser/storage/canvasDocumentCache.js';
import { CanvasPackageMedia, readCanvasPackage, writeCanvasPackage } from '../../browser/storage/canvasPackageFiles.js';
import { WasmCanvasScene } from '../../common/engine/wasmCanvasScene.js';
import { CanvasWorkspaceId } from '../../common/canvasKinds.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';
import { animatedCanvasLayers, CanvasFrameSet, canvasPathNodeCount } from '../../common/model/canvasShapes.js';
import { createCanvasLayerQuery } from '../../common/model/canvasLayers.js';
import { interactionFrames, interactionOverlayRoots } from '../../common/model/canvasInteractions.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { NativeBoard, NativeLeaf } from '../../common/model/canvasNativeBoard.js';
import { bufferedPath } from '../../common/model/canvasPathBuffer.js';
import { canPatchTiles, canvasDirectory, decodeCanvasPackage, encodeNativePackage } from '../../common/storage/canvasPackage.js';

const root = URI.file('/bc063fdb-13df-43ad-b417-7e6bccc6bf46');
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

test('The package cache rejects corrupt batch replies without retrying through the file provider', async () => {
	const { file, calls, files, blocks, source } = await fixture([path(6000), path(6000)]);
	const reads: string[] = [];
	let corrupt = true;
	const options = {
		blocks: {
			_serviceBrand: undefined,
			reader(resource: URI, lifetime: AbortSignal) {
				assert.equal(resource.toString(), root.toString());
				assert.equal(lifetime, signal);
				return async (digest: string, size: number) => {
					reads.push(digest);
					return corrupt ? new Uint8Array(size) : blocks.get(digest)!;
				};
			},
		},
	};
	using cache = new CanvasDocumentCache();
	await assert.rejects(readCanvasPackage(files, cache, file, signal, options), /Invalid canvas package/);
	corrupt = false;
	reads.length = 0;
	const { document } = await readCanvasPackage(files, cache, file, signal, options);
	assert.equal(serializeCanvasDocument(document), source);
	assert.equal(reads.length, 2);
	assert.equal((await readCanvasPackage(files, cache, file, signal, options)).document, document);
	assert.equal(reads.length, 2);
	assert.deepEqual(calls, []);
});

test('Large native controls survive unaligned reads and reach the Rust writer without expanded anchors', async () => {
	const { index, calls, file, files, source } = await fixture([path(6000), path(6000)]);
	assert.equal(index.blocks.length, 2);
	assert.ok(file.content.length < 1024);
	assert.equal(calls.length, 0);
	using cache = new CanvasDocumentCache();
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
	using cache = new CanvasDocumentCache();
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
	const query = createCanvasLayerQuery();
	const layers = query.get(model.value.shapes);
	assert.deepEqual(layers.map(row => row.element.id), [frame.id]);
	assert.deepEqual(layers[0].children?.map(row => row.element.id), paths.map(path => path.id).reverse());
	assert.deepEqual(interactionFrames(model.value.shapes).map(item => item.id), [frame.id]);
	assert.deepEqual(interactionOverlayRoots(model.value.shapes), []);
	assert.deepEqual(animatedCanvasLayers(model.value.shapes), []);
	assert.deepEqual(model.commentedLayers(), []);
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
		assert.ok(shape.kind === 'path');
		assert.equal(canvasPathNodeCount(shape), 6);
		assert.equal(shape.fill, paths[i].fill);
		assert.ok(first.beginDrag(model.version, [shape]));
		const [moved] = first.preview(model.version, [shape], { x: offset, y: 0 })!;
		first.update(first.previewRoots(model.value.shapes, moved)!, model.version);
		assert.equal(centers(first)[i], paths[i].x + 45 + offset);
		assert.equal(centers(second)[i], paths[i].x + 45);
		assert.ok(first.endDrag(model.version));
		model.replaceShape(moved);
		assert.equal(query.get(model.value.shapes), layers);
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
	using cache = new CanvasDocumentCache();
	const { document, tiles } = await readCanvasPackage(files, cache, file, signal, { view: { x: -100, y: -100, width: 300000, height: 500 } });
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
	assert.throws(() => canvasDirectory(JSON.stringify({ ...index, mode: CanvasWorkspaceId.Design })), /Invalid canvas package/);
	using cache = new CanvasDocumentCache();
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
	using cache = new CanvasDocumentCache();
	const view = { x: 0, y: 0, width: 320, height: 180 };
	const { tiles } = await readCanvasPackage(files, cache, file, signal, { view });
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

test('Nested native rows preserve scale, ownership and controls through clipping, previews and history', async () => {
	const near = { ...path(4), x: 0, y: 0, rotation: 0 };
	const styled = { ...path(5), x: 450, name: 'Named curve', stroke: '#00ff00', dashArray: [2, 4] };
	const far = { ...path(7), x: 900, rotation: 0 };
	const group = {
		id: generateUuid(), kind: 'group' as const, x: 0, y: 0, width: 2000, height: 200, contentWidth: 1000, contentHeight: 100,
		rotation: 0, fill: '#ffffff', children: [near, styled, far]
	};
	const frame = { id: generateUuid(), kind: 'frame' as const, x: 0, y: 0, width: 2000, height: 200, rotation: 90, clip: true, fill: '#ffffff', children: [group] };
	const { index, blocks, source } = await fixture([frame]);
	const { document } = await decodeCanvasPackage(index, async hash => blocks.get(hash)!);
	assert.equal(NativeBoard.get(document.shapes), undefined);
	const parent = document.shapes[0];
	assert.ok(parent.kind === 'frame');
	const nested = parent.children[0];
	assert.ok(nested.kind === 'group');
	const untouched = NativeLeaf.get(nested.children[2])!;
	assert.ok(untouched instanceof NativeLeaf);
	Object.freeze(untouched);
	using model = new CanvasModel();
	model.replace(document);
	using pane = new WasmCanvasScene();
	const update = () => pane.update(model.value.shapes, model.version);
	const area = { x: 915, y: -910, width: 230, height: 240 };
	const before = update();
	const draw = pane.draw(area)!;
	assert.deepEqual(Array.from(draw.rows.filter((_, i) => i % 11 === 0)), [0, 1, 2]);
	assert.deepEqual(draw.siblings?.get(nested), [22]);
	const selected = model.getShapeEntries(new Set([near.id, group.id]), { rootsOnly: true });
	assert.deepEqual(selected.map(entry => entry.shape.id), [group.id]);
	const entry = model.getShapeEntry(near.id)!;
	assert.equal(entry, before[2]);
	assert.deepEqual(entry.ancestors, [frame.id, group.id]);
	assert.equal(entry.parentScale, 2);
	assert.equal(entry.world.x + entry.world.width / 2, draw.rows[23]);
	assert.equal(entry.world.y + entry.world.height / 2, draw.rows[24]);
	assert.equal(pane.hit({ x: 1030, y: -810 }, true, false)?.id, near.id);
	assert.ok(entry.shape.kind === 'path');
	assert.deepEqual(entry.shape.nodes, near.kind === 'path' && near.nodes);
	const named = model.getShapeEntry(styled.id)!.shape;
	assert.ok(named.kind === 'path' && Object.isFrozen(named.dashArray));
	assert.equal(bufferedPath(named)?.materialized, false);
	assert.equal(model.serialized, source);
	using detached = new WasmCanvasScene();
	detached.update([nested], 'scope');
	assert.equal(detached.hit({ x: 1890, y: 130 }, true, false)?.id, far.id);
	const shifted = { ...parent, y: 100 };
	pane.update([shifted], model.version);
	assert.equal(pane.draw(area)!.rows[24], draw.rows[24] + 100);
	assert.equal(before[2].world.y, entry.world.y);
	model.replaceShape(shifted);
	update();
	assert.equal(pane.draw(area)!.rows[24], draw.rows[24] + 100);
	model.undo();
	update();
	assert.deepEqual(pane.draw(area)!.rows, draw.rows);
	assert.equal(model.serialized, source);
	// The visible window can now reach the last slot without a full read.
	assert.equal(pane.draw({ ...area, y: 900 })!.rows[22], 4);
	using fresh = new WasmCanvasScene();
	fresh.update(model.value.shapes, model.version);
	assert.deepEqual(fresh.draw(area)!.rows, draw.rows);
});

test('Resolved variable gaps move connector ports without expanding unrelated native paths', async () => {
	const box = (x: number) => ({ id: generateUuid(), kind: 'rectangle' as const, x, y: 0, width: 50, height: 50, rotation: 0, fill: '#123456' });
	const a = box(0), b = box(90), other = { ...path(10), x: 500 };
	const stack: CanvasShape = {
		...box(0), kind: 'frame', clip: false, children: [a, b], autoLayout: {
			direction: 'horizontal', gap: 40, align: 'start', justify: 'start', width: 'hug', height: 'hug', padding: { top: 0, bottom: 0, left: 0, right: 0 },
		}
	};
	const line = path(2);
	assert.ok(line.kind === 'path');
	using writer = new CanvasModel();
	writer.applyEdit([stack, { ...line, closed: false, connector: { from: a.id, to: b.id } }, other]);
	const resources = new DocumentCommands(writer).resources;
	const collection = resources.addCollection('Layout');
	const mode = resources.value.collections[0].defaultMode;
	const gap = resources.addVariable(collection, 'Gap', 'number');
	resources.setVariableValue(gap, mode, 40);
	resources.bind(new Set([stack.id]), 'gap', gap);
	const snapshot = writer.nativeSnapshot();
	using root = snapshot.root;
	const { index, blocks } = await encodeNativePackage(snapshot, 'Layout');
	const { document } = await decodeCanvasPackage(index, async hash => blocks.get(hash)!);
	const untouched = NativeLeaf.get(document.shapes[2])!;
	assert.ok(untouched);
	Object.freeze(untouched);
	using model = new CanvasModel();
	model.replace(document);
	using pane = new WasmCanvasScene();
	assert.ok(CanvasFrameSet.get(model.value.shapes)?.scene);
	const width = () => {
		pane.update(model.value.shapes, model.version);
		const draw = pane.draw({ x: 0, y: 0, width: 400, height: 400 })!;
		const [link] = pane.selection(new Set([line.id])).entries;
		assert.equal(link.world.width, draw.rows[3 * 11 + 3]);
		assert.equal(pane.hit({ x: 50 + link.world.width / 2, y: 25 }, true, true)?.id, line.id);
		return link.world.width;
	};
	assert.equal(width(), 40);
	new DocumentCommands(model).resources.setVariableValue(gap, mode, 80);
	assert.equal(width(), 80);
	const next = model.nativeSnapshot();
	using saved = next.root;
	const encoded = await encodeNativePackage(next, 'Layout', { index, root });
	const restored = await decodeCanvasPackage(encoded.index, async hash => encoded.blocks.get(hash) ?? blocks.get(hash)!);
	using reopened = new CanvasModel();
	reopened.replace(restored.document);
	assert.equal(reopened.serialized, model.serialized);
	assert.equal(reopened.getShapeEntry(line.id)!.world.width, 80);
	model.undo();
	assert.equal(width(), 40);
	assert.equal(model.serialized, writer.serialized);
});

test('An exclusive save verifies existing immutable blocks and leaves a corrupt collision unpublished', async () => {
	using provider = new InMemoryFileSystemProvider();
	using service = new FileService();
	using registration = service.registerProvider('file', provider);
	using model = new CanvasModel();
	model.replace(documentFromShapes([path(8)]));
	const snapshot = model.nativeSnapshot();
	using pinned = snapshot.root;
	await service.createDirectory(root);
	const save = (revision?: string) => writeCanvasPackage(service, root, snapshot, 'Sample', revision, () => ({}));
	const first = await save();
	const second = await save(first.revision);
	assert.deepEqual(second.index.blocks, first.index.blocks);
	const [hash, length] = second.index.blocks[0];
	const block = URI.joinPath(root, 'blocks', hash);
	const corrupted = new Uint8Array(length);
	await service.writeFileBytes(block, corrupted, { create: false, overwrite: true });
	await assert.rejects(save(second.revision), /Invalid existing canvas block/);
	assert.deepEqual((await service.readFileBytes(block)).bytes, corrupted);
	assert.equal((await service.readFile(root.joinPathSegment('manifest.json'))).revision, second.revision);
});

test('Nested blocks pin connector inputs, reuse resident leaves and hydrate every history root', async () => {
	const children = Array.from({ length: 200 }, (_, i) => ({ ...path(6), x: 300 * i, rotation: 0 }));
	const group = {
		id: generateUuid(), kind: 'group' as const, x: 0, y: 0, width: 120000, height: 400,
		contentWidth: 60000, contentHeight: 200, fill: '#ffffff', rotation: 4, children,
	};
	const edge = path(2);
	assert.ok(edge.kind === 'path');
	const link = { ...edge, closed: false, connector: { from: children[1].id, to: children[199].id } };
	const frame = {
		id: generateUuid(), kind: 'frame' as const, x: 0, y: 0, width: group.width, height: group.height,
		fill: '#ffffff', rotation: 90, clip: false, children: [group, link],
	};
	const { index, calls, file, files, blocks } = await fixture([frame]);
	assert.ok(index.ranges);
	using full = new CanvasModel();
	full.replace((await decodeCanvasPackage(index, async hash => blocks.get(hash)!)).document);
	const camera = (n: number) => full.getShapeEntry(children[n].id)!.world;
	using cache = new CanvasDocumentCache();
	const { tiles, document } = await readCanvasPackage(files, cache, file, signal, { view: camera(10) });
	assert.ok(tiles && !tiles.complete);
	using model = new CanvasModel();
	model.replace(document);
	const near = model.getShapeEntry(children[10].id)!.shape;
	assert.equal(model.getShapeEntry(children[140].id), undefined);
	assert.ok(model.getShapeEntry(children[199].id));
	assert.deepEqual(model.getShapeEntry(link.id)?.shape, full.getShapeEntry(link.id)?.shape);
	const original = model.nativeSnapshot();
	using pin = original.root;
	await tiles.expand(camera(140), next => model.replace(next), undefined, { saved: original, pins: () => new Set() });
	assert.ok(model.getShapeEntry(children[140].id));
	assert.equal(model.getShapeEntry(near.id)?.shape, near);
	assert.equal(tiles.needs(camera(10)), false);
	const saved = model.nativeSnapshot();
	using previous = saved.root;
	const route = model.getShapeEntry(link.id)!.shape;
	const moved = { ...near, x: near.x + 11 };
	model.replaceShape(moved);
	const edited = model.nativeSnapshot();
	using current = edited.root;
	const baseline = { index, root: previous, slots: tiles.slots };
	// A move far from both endpoints must preserve the original route and
	// every pinned range. Sparse publication relies on these identities.
	assert.ok(edited.root.sameOrder(previous));
	assert.deepEqual(model.getShapeEntry(link.id)?.shape, full.getShapeEntry(link.id)?.shape);
	assert.strictEqual(model.getShapeEntry(link.id)?.shape, route);
	assert.ok(canPatchTiles(edited, baseline));
	const sparse = await encodeNativePackage(edited, 'Moved', baseline);
	assert.equal(sparse.blocks.size, 1);
	assert.equal(sparse.index.blocks.length, index.blocks.length);
	using reloaded = new CanvasModel();
	reloaded.replace((await decodeCanvasPackage(sparse.index, async hash => sparse.blocks.get(hash) ?? blocks.get(hash)!)).document);
	assert.equal(reloaded.getShapeEntry(near.id)?.shape.x, moved.x);
	assert.ok(reloaded.getShapeEntry(children[100].id));
	await tiles.expand(undefined, next => {
		model.expandBoard(saved, next, root => root.free(), true);
	}, undefined, { saved, pins: () => undefined });
	assert.equal(tiles.complete, true);
	assert.equal(model.serialized, reloaded.serialized);
	assert.equal(new Set(calls).size, calls.length);
	assert.equal(calls.length, index.blocks.length);
	assert.equal(model.getShapeEntry(near.id)?.shape.x, moved.x);
	assert.ok(model.getShapeEntry(children[100].id));
	model.undo();
	assert.equal(model.serialized, full.serialized);
	model.redo();
	assert.equal(model.getShapeEntry(near.id)?.shape.x, moved.x);
	assert.ok(model.getShapeEntry(children[100].id));
});

async function movingWindow(length = 192) {
	const children = Array.from({ length }, (_, i) => ({ ...path(6), x: i * 200, rotation: 0 }));
	const group = {
		id: generateUuid(), kind: 'group' as const, x: 0, y: 0, width: length * 200, height: 200,
		contentWidth: length * 200, contentHeight: 200, fill: '#ffffff', rotation: 0, children,
	};
	const camera = (x: number) => ({ x, y: 0, width: 1000, height: 200 });
	const old = camera(11600), view = camera(11700), target = camera(12700);
	return { ...await fixture([group]), children, old, view, target, camera };
}

test('A predicted window stays private until demand and shares its reads with an arriving camera', async () => {
	for (const wait of [true, false]) {
		const { old, view, target, children, files, file, calls, source, index } = await movingWindow();
		using cache = new CanvasDocumentCache();
		const { tiles, document } = await readCanvasPackage(files, cache, file, signal, { view });
		assert.ok(tiles && tiles.needs(target));
		using model = new CanvasModel();
		model.replace(document);
		const saved = model.nativeSnapshot();
		using root = saved.root;
		const before = tiles.slots;
		const count = calls.length;
		const prediction = tiles.prefetch(old, view, 12, saved);
		if (wait) await prediction;
		assert.equal(calls.length, count + 1);
		assert.deepEqual(tiles.slots, before);
		assert.equal(model.getShapeEntry(children[66].id), undefined);
		const publish = (next: typeof document) => model.replace(next, undefined, 'hydrate');
		await tiles.expand(target, publish, undefined, { saved, pins: () => new Set() });
		await prediction;
		assert.equal(calls.length, count + 1);
		assert.ok(model.getShapeEntry(children[66].id));
		const after = model.nativeSnapshot();
		using current = after.root;
		await tiles.expand(undefined, publish, undefined, { saved: after, pins: () => new Set() });
		assert.equal(model.serialized, source);
		assert.equal(calls.length, index.blocks.length);
		assert.equal(model.canUndo, false);
	}
});

test('A jump past an in-flight prediction paints and picks the new block before the unrelated read finishes', async () => {
	const { children, files, file, calls, old, view, target, source } = await movingWindow();
	using cache = new CanvasDocumentCache();
	const release = new DeferredPromise<void>();
	let delay = false;
	const reader = {
		async readFileBytes(resource: URI) {
			const request = files.readFileBytes(resource);
			if (delay) await release.p;
			return request;
		},
	};
	const { tiles, document } = await readCanvasPackage(reader, cache, file, signal, { view });
	assert.ok(tiles);
	using model = new CanvasModel();
	model.replace(document);
	using pane = new WasmCanvasScene();
	const saved = model.nativeSnapshot();
	using root = saved.root;
	const count = calls.length;
	delay = true;
	const pending = tiles.prefetch(old, view, 12, saved);
	delay = false;
	const far = children[150];
	try {
		await tiles.expand(far, next => model.replace(next, undefined, 'hydrate'), undefined, { saved, pins: () => new Set() });
		assert.equal(calls.length, count + 2);
		assert.ok(tiles.needs(target));
		pane.update(model.value.shapes, model.version);
		assert.ok(pane.draw(far)?.rows.length);
		assert.equal(pane.hit({ x: far.x, y: far.y }, true, true)?.id, far.id);
	} finally { void release.complete(); }
	await pending;
	assert.equal(model.getShapeEntry(children[66].id), undefined);
	assert.ok(model.getShapeEntry(far.id));
	const current = model.nativeSnapshot();
	using checkpoint = current.root;
	await tiles.expand(undefined, next => model.replace(next, undefined, 'hydrate'), undefined, { saved: current, pins: () => new Set() });
	assert.equal(model.serialized, source);
});

test('A new selection can change the eviction victim after prefetch without rereading the new block', async () => {
	const { children, files, file, calls, source, camera } = await movingWindow(640);
	using cache = new CanvasDocumentCache();
	const { tiles, document } = await readCanvasPackage(files, cache, file, signal, { view: camera(400) });
	assert.ok(tiles);
	using model = new CanvasModel();
	model.replace(document);
	const selected = new Set<string>();
	const load = async (view?: ReturnType<typeof camera>) => {
		const saved = model.nativeSnapshot();
		using root = saved.root;
		await tiles.expand(view, next => model.replace(next, undefined, 'hydrate'), undefined, { saved, pins: () => selected });
	};
	for (let i = 1; i < 8; i++) await load(camera(i * 12800 + 400));
	const saved = model.nativeSnapshot();
	using root = saved.root;
	const count = calls.length;
	await tiles.prefetch(camera(101200), camera(101300), 12, saved);
	assert.equal(calls.length, count + 1);
	selected.add(children[2].id);
	await load(camera(102300));
	assert.equal(calls.length, count + 1);
	assert.equal(tiles.overBudget, false);
	assert.ok(model.getShapeEntry(children[2].id));
	assert.equal(model.getShapeEntry(children[66].id), undefined);
	assert.ok(model.getShapeEntry(children[513].id));
	await load();
	assert.equal(model.serialized, source);
});

test('Reversal, zoom and corrupt speculative bytes leave the published window untouched', async () => {
	const { old, view, target, files, file, calls, blocks } = await movingWindow();
	using cache = new CanvasDocumentCache();
	const { tiles, document } = await readCanvasPackage(files, cache, file, signal, { view });
	assert.ok(tiles);
	using model = new CanvasModel();
	model.replace(document);
	const saved = model.nativeSnapshot();
	using root = saved.root;
	const count = calls.length;
	const before = tiles.slots;
	const pending = tiles.prefetch(old, view, 12, saved);
	await tiles.prefetch(view, old, 12, saved);
	await pending;
	await tiles.prefetch(old, view, 12, saved);
	assert.equal(calls.length, count + 2);
	await tiles.prefetch(view, { ...view, width: 900 }, 12, saved);
	const data = blocks.get(calls.at(-1)!)!;
	data[0] ^= 1;
	await tiles.prefetch(old, view, 12, saved);
	assert.equal(calls.length, count + 3);
	assert.deepEqual(tiles.slots, before);
	assert.ok(tiles.needs(target));
	data[0] ^= 1;
	await tiles.expand(target, next => model.replace(next, undefined, 'hydrate'), undefined, { saved, pins: () => new Set() });
	assert.equal(calls.length, count + 4);
	assert.equal(tiles.needs(target), false);
});

test('A sparse camera cannot omit dependencies or publish a damaged range', async () => {
	const children = Array.from({ length: 192 }, (_, i) => ({ ...path(6), x: i * 200 }));
	const group = {
		id: generateUuid(), kind: 'group' as const, x: 0, y: 0, width: 40000, height: 200,
		contentWidth: 40000, contentHeight: 200, fill: '#ffffff', rotation: 0, children,
	};
	const { index, file, files, blocks } = await fixture([group]);
	assert.ok(index.ranges);
	assert.throws(() => canvasDirectory(JSON.stringify({ ...index, ranges: [[0], ...index.ranges!.slice(1)] })));
	assert.throws(() => canvasDirectory(JSON.stringify({ ...index, ranges: [[2, 0, 0, 0, 0], ...index.ranges!.slice(1)] })));
	using cache = new CanvasDocumentCache();
	const [key] = index.blocks.at(-1)!;
	const bytes = blocks.get(key)!;
	bytes[0] ^= 1;
	const { document, tiles } = await readCanvasPackage(files, cache, file, signal, { view: children[5] });
	assert.ok(tiles);
	using model = new CanvasModel();
	model.replace(document);
	const saved = model.nativeSnapshot();
	using pin = saved.root;
	const before = tiles.slots;
	const hydrate = () => tiles.expand(undefined, next => model.replace(next), undefined, { saved, pins: () => new Set() });
	await assert.rejects(hydrate());
	assert.deepEqual(tiles.slots, before);
	assert.equal(model.getShapeEntry(children[180].id), undefined);
	bytes[0] ^= 1;
	await hydrate();
	assert.ok(model.getShapeEntry(children[180].id));
});

test('Small edits on large tiles collapse into one verified span and fall back on a distant edit', async () => {
	const shapes = Array.from({ length: 128 }, (_, i) => ({ ...path(16), x: i * 200 }));
	const { index, blocks } = await fixture(shapes);
	using model = new CanvasModel();
	model.replace((await decodeCanvasPackage(index, async hash => blocks.get(hash)!)).document);
	let saved = model.nativeSnapshot();
	let directory = index;
	try {
		for (const [step, i] of [5, 5, 50].entries()) {
			const shape = model.getShapeEntry(shapes[i].id)!.shape;
			model.replaceShape({ ...shape, x: shape.x + 1 });
			const current = model.nativeSnapshot();
			const encoded = await encodeNativePackage(current, 'Edited', { index: directory, root: saved.root });
			saved.root.free();
			saved = current;
			directory = canvasDirectory(encoded.manifest)!;
			assert.equal(encoded.blocks.size, step === 2 ? 1 : 0);
			assert.equal(!!directory.delta, step !== 2);
			const read = async (hash: string) => encoded.blocks.get(hash) ?? blocks.get(hash)!;
			using restored = new CanvasModel();
			restored.replace((await decodeCanvasPackage(directory, read)).document);
			assert.equal(restored.serialized, model.serialized);
			if (directory.delta) {
				const [hash, offset, patch, digest] = directory.delta;
				const bad = { ...directory, delta: [hash, offset, [patch[0] ^ 1, ...patch.slice(1)], digest] as const };
				await assert.rejects(decodeCanvasPackage(bad, read));
				assert.throws(() => canvasDirectory(JSON.stringify({ ...directory, delta: [hash, -1, patch, digest] })));
			}
		}
	} finally { saved.root.free(); }
});
