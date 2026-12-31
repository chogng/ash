import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { CanvasDocumentCache } from '../../browser/canvasDocumentCache.js';
import { WasmCanvasScene } from '../../common/engine/wasmCanvasScene.js';
import { documentFromShapes, parseCanvasDocument, readCanvasFile, readCanvasHeader, serializeCanvasDocument } from '../../common/model/canvasDocument.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { bufferedPath } from '../../common/model/canvasPathBuffer.js';

const node = (x: number, y: number) => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
const square = (a: number, b: number) => [node(a, a), node(a, b), node(b, b), node(b, a)];
const path = {
	id: '11223344-1234-4888-9555-123456789012', kind: 'path', x: 0, y: 0, width: 100, height: 100, rotation: 0, fill: '#ff0000',
	nodes: square(0, 1), closed: true, strokeWidth: 2, subpaths: [{ nodes: square(.25, .75), closed: true }], fillRule: 'evenodd',
} as const;
const parent = { id: '11223344-1234-4888-9555-123456789013', kind: 'frame', x: 0, y: 0, width: 100, height: 100, rotation: 90, fill: '#ffffff', clip: true, children: [path] } as const;
// Match the writer's normalized field order, as in a saved and reopened file.
function canonical(shapes: Parameters<typeof documentFromShapes>[0]): string {
	return serializeCanvasDocument(parseCanvasDocument(serializeCanvasDocument(documentFromShapes(shapes))));
}

const file = { resource: URI.file('/canvas/manifest.json'), content: canonical([parent]), revision: 'one' };

test('Cached file roots stay lazy through scene creation, picking and export and reopen with fresh undo', async () => {
	using cache = new CanvasDocumentCache(false);
	const original = await cache.read(file);
	using writer = new CanvasModel();
	writer.replace(original);
	const first = writer.version;
	const shape = writer.shapeEntries[1].shape;
	assert.ok(shape.kind === 'path');
	const block = bufferedPath(shape)!;
	using scene = new WasmCanvasScene();
	scene.update(writer.value.shapes, writer.version);
	assert.equal(scene.hit({ x: 10, y: 50 }, true, false), shape);
	assert.notEqual(scene.hit({ x: 50, y: 50 }, true, false), shape);
	assert.equal(writer.serialized, file.content);
	assert.equal(block.materialized, false);
	const contour = shape.subpaths![0];
	assert.deepEqual(contour.nodes, path.subpaths[0].nodes);
	assert.ok(Object.isFrozen(contour.nodes) && Object.isFrozen(contour.nodes[0].incoming));
	assert.equal(block.materialized, false);
	writer.replaceShape({ ...shape, x: 5 });
	assert.ok(block.materialized && writer.canUndo);
	assert.ok(Object.isFrozen(shape.nodes) && Object.isFrozen(shape.nodes[0].outgoing));
	assert.equal(await cache.read(file), original);
	writer.replace(original);
	assert.notEqual(first, writer.version);
	assert.ok(!writer.canUndo && !writer.canRedo);
	assert.equal(writer.serialized, file.content);
	using second = new CanvasModel();
	second.replace(original);
	second.replaceShape({ ...shape, x: 40 });
	assert.equal(writer.serialized, file.content);
	second.undo();
	assert.equal(second.serialized, file.content);
});

test('Binary controls round trip through the schema validator and fail closed on bad lengths and values', () => {
	const { header, reader } = readCanvasFile(file.content);
	const controls = new Float64Array(reader.length);
	reader.write(controls);
	assert.equal(controls.length, 48);
	assert.throws(() => parseCanvasDocument(JSON.stringify(header)));
	assert.throws(() => readCanvasFile(JSON.stringify(header)));
	assert.throws(() => readCanvasHeader(header, controls.slice(1)));
	assert.throws(() => readCanvasHeader(header, new Float64Array(controls.length + 1)));
	assert.throws(() => readCanvasHeader(header, controls.map((v, i) => i ? v : Infinity)));
	const decoded = readCanvasHeader(header, controls).document;
	assert.deepEqual(decoded, parseCanvasDocument(file.content));
	assert.equal(serializeCanvasDocument(decoded), file.content);
});

test('Cache keys include URI and revision, and evicting a file keeps existing writers usable', async () => {
	using cache = new CanvasDocumentCache(false);
	const doc = await cache.read(file);
	using writer = new CanvasModel();
	writer.replace(doc);
	const stale = { ...file, content: 'invalid', revision: 'two' };
	await assert.rejects(cache.read(stale));
	assert.notEqual(await cache.read(file), doc);
	const changed = await cache.read({ ...file, revision: 'two', content: file.content.replace('#ff0000', '#00ee00') });
	assert.equal(serializeCanvasDocument(changed), file.content.replace('#ff0000', '#00ee00'));
	const current = await cache.read(file);
	for (let i = 0; i < 5; i++) {
		assert.notEqual(await cache.read({ ...file, resource: URI.file('/other/' + i) }), doc);
	}
	assert.equal(writer.serialized, file.content);
	assert.notEqual(await cache.read(file), current);
});

test('Noncanonical anchors and optional endpoints use the normal schema and preserve exact bytes', () => {
	const shape = { ...path, closed: false, subpaths: undefined, nodes: [{ ...node(0, 0), endpoint: 'triangle-arrow' as const }, node(1, 1)] };
	const content = canonical([shape]);
	const parsed = readCanvasFile(content);
	assert.equal(parsed.reader.length, 0);
	assert.deepEqual(parsed.document, parseCanvasDocument(content));
	assert.equal(serializeCanvasDocument(parsed.document), content);
	const invalid = JSON.parse(file.content);
	invalid.artifacts[invalid.artifactOrder[0]].objects[path.id].nodes[0].outgoing.extra = 1;
	assert.throws(() => readCanvasFile(JSON.stringify(invalid)));
});
