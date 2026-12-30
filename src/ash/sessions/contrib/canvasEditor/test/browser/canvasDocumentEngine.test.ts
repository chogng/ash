import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { test } from 'mocha';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import { WasmCanvasDocument } from '../../browser/engine/wasmCanvasDocument.js';
import { canvasKinds, canvasModes } from '../../common/canvasKinds.js';
import { freezeCanvasDocument, type ICanvasDocumentEngine } from '../../common/engine/canvasDocumentEngine.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';
import { ExistingDocument } from '../common/existingDocument.js';

const child = '11223344-1234-4888-9555-123456789012';
const frame = '11223344-1234-4888-9555-123456789013';
const added = '11223344-1234-4888-9555-123456789011';
const fixture = readFile('crates/canvas/tests/fixtures/rotated-frame.json', 'utf8');

async function loadBindings() {
	const url = pathToFileURL('.build/canvas/web/ash_canvas.js');
	const bindings = await import(url.href) as typeof import('../../../../../../../.build/canvas/web/ash_canvas.js');
	bindings.initSync({ module: await readFile(new URL('ash_canvas_bg.wasm', url)) });
	return bindings;
}

const bindings = loadBindings();

function replay(document: ICanvasDocumentEngine, source: 'gesture' | 'tool'): string {
	const changes: string[] = [];
	using listener = document.onDidChange(kind => changes.push(kind));
	const initial = freezeCanvasDocument(document);
	if (source === 'gesture') document.translate(initial.version, child, { x: 12, y: 0 });
	else document.apply(initial.version, [{ type: 'update', id: child, fields: { x: null, y: 18, font: null, text: null } }]);
	const moved = freezeCanvasDocument(document);
	assert.notEqual(moved.version, initial.version);
	assert.equal(moved.content, initial.content.replace('"y": 30', '"y": 18'));
	assert.deepEqual(changes, ['edit']);
	assert.throws(() => document.translate(initial.version, child, { x: 1, y: 2 }), /staleVersion/);
	assert.throws(() => document.undo(initial.version), /staleVersion/);
	document.undo(moved.version);
	assert.equal(document.canUndo, false);
	assert.equal(document.serialized, initial.content);
	const restored = document.version;
	assert.notEqual(restored, initial.version);
	document.apply(restored, [{ type: 'update', id: child, fields: { y: 30 } }]);
	assert.equal(document.version, restored);
	assert.equal(document.canRedo, true);
	assert.throws(() => document.apply(initial.version, [{ type: 'remove', id: frame }]), /staleVersion/);
	document.redo(restored);
	assert.equal(document.serialized, moved.content);
	assert.equal(document.canRedo, false);
	assert.deepEqual(changes, ['edit', 'edit', 'edit']);
	return moved.content;
}

for (const kind of canvasKinds) {
	test('Canvas engine replays ' + kind + ' gesture and tool traces through TypeScript and WASM', async () => {
		const { CanvasDocument } = await bindings;
		const input = serializeCanvasDocument({ ...parseCanvasDocument(await fixture), mode: canvasModes[kind] });
		using editor = new ExistingDocument(kind, input);
		using agent = new ExistingDocument(kind, input);
		using wasmEditor = new WasmCanvasDocument(new CanvasDocument(input));
		using wasmAgent = new WasmCanvasDocument(new CanvasDocument(input));
		const result = replay(editor, 'gesture');
		assert.equal(replay(agent, 'tool'), result);
		assert.equal(replay(wasmEditor, 'gesture'), result);
		assert.equal(replay(wasmAgent, 'tool'), result);
		assert.equal(serializeCanvasDocument(parseCanvasDocument(result)), result);
		using reopened = new WasmCanvasDocument(new CanvasDocument(result));
		assert.equal(reopened.serialized, result);
		assert.equal(reopened.canUndo, false);
		assert.throws(() => reopened.redo(wasmEditor.version), /staleVersion/);
	});
}

test('A new frame keeps its bytes and redo branch on a tool no-op before parsing', async () => {
	const { CanvasDocument } = await bindings;
	const rectangle: CanvasShape = { id: child, kind: 'rectangle', x: 20, y: 30, width: 12, height: 12, rotation: 0, fill: '#000000' };
	const root: CanvasShape = { id: frame, kind: 'frame', x: 0, y: 0, width: 240, height: 180, rotation: 90, fill: '#ffffff', clip: true, children: [rectangle] };
	using legacy = new ExistingDocument('design', await fixture);
	legacy.replace(documentFromShapes([root], legacy.value));
	const fresh = legacy.serialized;
	assert.equal(fresh, await fixture);
	// Older files could place kind before geometry on both frames and leaves.
	const reordered = JSON.parse(fresh);
	const objects = reordered.artifacts[reordered.artifactOrder[0]].objects;
	objects[frame] = { ...root, children: [child] };
	objects[child] = rectangle;
	using wasm = new WasmCanvasDocument(new CanvasDocument(JSON.stringify(reordered)));
	assert.equal(wasm.serialized, await fixture);
	for (const document of [legacy, wasm]) {
		document.translate(document.version, child, { x: 12, y: 0 });
		document.undo(document.version);
		const before = freezeCanvasDocument(document);
		let changes = 0;
		using listener = document.onDidChange(() => changes++);
		document.apply(before.version, [{ type: 'update', id: child, fields: { y: 30 } }]);
		assert.deepEqual(freezeCanvasDocument(document), before);
		assert.equal(changes, 0);
		assert.equal(document.canRedo, true);
		assert.equal(document.canUndo, false);
	}
});

test('Atomic batches preserve paint order, numeric formatting and the last good root on failure', async () => {
	const { CanvasDocument } = await bindings;
	using legacy = new ExistingDocument('design', await fixture);
	using wasm = new WasmCanvasDocument(new CanvasDocument(await fixture));
	const batch: ArtifactCanvasEdit[] = [
		{ type: 'add', id: added, parent: frame, shape: { kind: 'ellipse', bounds: { x: -0, y: 1e-6, width: 2.5, height: 1e-7 }, fill: '#ff000080' } },
		{ type: 'update', id: added, fields: { rotation: 1.2345678901234567 } },
		{ type: 'remove', id: child },
	];
	for (const document of [legacy, wasm]) {
		const base = freezeCanvasDocument(document);
		assert.throws(() => document.apply(base.version, [...batch, { type: 'remove', id: child }]));
		assert.deepEqual(freezeCanvasDocument(document), base);
		assert.equal(document.canUndo, false);
		document.apply(base.version, batch);
	}
	assert.equal(wasm.serialized, legacy.serialized);
	wasm.undo(wasm.version);
	assert.equal(wasm.serialized, await fixture);
	assert.equal(wasm.canUndo, false);
});

test('Unsupported content and commands fail closed without dropping fields', async () => {
	const { CanvasDocument } = await bindings;
	const input = await fixture;
	assert.throws(() => new CanvasDocument(input.replace('"kind": "rectangle"', '"kind": "rectangle", "locked": true')), /invalidDocument/);
	using wasm = new WasmCanvasDocument(new CanvasDocument(input));
	const base = freezeCanvasDocument(wasm);
	assert.throws(() => wasm.apply(base.version, [{ type: 'clearMotion', id: child }]), /unsupportedEdit/);
	assert.throws(() => wasm.apply(base.version, [{ type: 'update', id: child, fields: { y: NaN } }]), /invalidNumber/);
	assert.throws(() => wasm.translate(base.version, child, { x: Infinity, y: 0 }), /invalidShape/);
	assert.deepEqual(freezeCanvasDocument(wasm), base);
	assert.equal(wasm.canUndo, false);
});
