import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'mocha';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import { ComponentCommands } from '../../common/commands/componentCommands.js';
import { DocumentCommands } from '../../common/commands/documentCommands.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { WasmCanvasScene } from '../../common/engine/wasmCanvasScene.js';
import { canvasKinds, canvasModes, type CanvasKind } from '../../common/canvasKinds.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';

const child = '11223344-1234-4888-9555-123456789012';
const frame = '11223344-1234-4888-9555-123456789013';
const added = '11223344-1234-4888-9555-123456789011';
const fixture = readFile('crates/canvas/tests/fixtures/rotated-frame.json', 'utf8');

function open(kind: CanvasKind, input: string) {
	const model = new CanvasModel(canvasModes[kind]);
	model.replace(parseCanvasDocument(input));
	return model;
}

function move(model: CanvasModel) {
	using scene = new WasmCanvasScene();
	scene.update(model.value.shapes, model.version);
	const shapes = [model.getShapeEntry(child)!.shape];
	assert.ok(scene.beginDrag(model.version, shapes));
	const preview = scene.preview(model.version, shapes, { x: 12, y: 0 })!;
	assert.ok(scene.endDrag(model.version));
	new DocumentCommands(model).updateShapes(preview);
}

function apply(model: CanvasModel, base: string, edits: readonly ArtifactCanvasEdit[], kind: CanvasKind = 'design') {
	using write = model.prepareToolEdit(base, kind, edits, new Map());
	model.commitEdit(write);
}

function replay(document: CanvasModel, kind: CanvasKind, source: 'gesture' | 'tool'): string {
	const changes: string[] = [];
	using listener = document.onDidChange(kind => changes.push(kind));
	const initial = document.snapshot();
	if (source === 'gesture') move(document);
	else apply(document, initial.version, [{ type: 'update', id: child, fields: { x: null, y: 18, font: null, text: null } }], kind);
	const moved = document.snapshot();
	assert.notEqual(moved.version, initial.version);
	assert.equal(moved.content, initial.content.replace('"y": 30', '"y": 18'));
	assert.deepEqual(changes, ['edit']);
	assert.throws(() => document.redo(initial.version), /staleVersion/);
	assert.throws(() => document.undo(initial.version), /staleVersion/);
	document.undo(moved.version);
	assert.equal(document.canUndo, false);
	assert.equal(document.serialized, initial.content);
	const restored = document.version;
	assert.notEqual(restored, initial.version);
	apply(document, restored, [{ type: 'update', id: child, fields: { y: 30 } }], kind);
	assert.equal(document.version, restored);
	assert.equal(document.canRedo, true);
	assert.throws(() => apply(document, initial.version, [{ type: 'remove', id: frame }], kind), /staleVersion/);
	document.redo(restored);
	assert.equal(document.serialized, moved.content);
	assert.equal(document.canRedo, false);
	assert.deepEqual(changes, ['edit', 'edit', 'edit']);
	return moved.content;
}

for (const kind of canvasKinds) {
	test('Canvas engine replays ' + kind + ' gesture and tool traces through the Rust working copy', async () => {
		const input = serializeCanvasDocument({ ...parseCanvasDocument(await fixture), mode: canvasModes[kind] });
		using editor = open(kind, input);
		using agent = open(kind, input);
		const result = replay(editor, kind, 'gesture');
		assert.equal(replay(agent, kind, 'tool'), result);
		assert.equal(serializeCanvasDocument(parseCanvasDocument(result)), result);
		using reopened = open(kind, result);
		assert.equal(reopened.serialized, result);
		assert.equal(reopened.canUndo, false);
		assert.throws(() => reopened.redo(editor.version), /staleVersion/);
	});
}

test('A new frame keeps its bytes and redo branch on a tool no-op before parsing', async () => {
	const rectangle: CanvasShape = { id: child, kind: 'rectangle', x: 20, y: 30, width: 12, height: 12, rotation: 0, fill: '#000000' };
	const root: CanvasShape = { id: frame, kind: 'frame', x: 0, y: 0, width: 240, height: 180, rotation: 90, fill: '#ffffff', clip: true, children: [rectangle] };
	using workingCopy = open('design', await fixture);
	workingCopy.replace(documentFromShapes([root], workingCopy.value));
	const fresh = workingCopy.serialized;
	assert.equal(fresh, await fixture);
	// Older files could place kind before geometry on both frames and leaves.
	const reordered = JSON.parse(fresh);
	const objects = reordered.artifacts[reordered.artifactOrder[0]].objects;
	objects[frame] = { ...root, children: [child] };
	objects[child] = rectangle;
	using reorderedCopy = open('design', JSON.stringify(reordered));
	assert.equal(reorderedCopy.serialized, await fixture);
	for (const document of [workingCopy, reorderedCopy]) {
		move(document);
		document.undo(document.version);
		const before = document.snapshot();
		let changes = 0;
		using listener = document.onDidChange(() => changes++);
		apply(document, before.version, [{ type: 'update', id: child, fields: { y: 30 } }]);
		assert.deepEqual(document.snapshot(), before);
		assert.equal(changes, 0);
		assert.equal(document.canRedo, true);
		assert.equal(document.canUndo, false);
	}
});

test('Atomic batches preserve paint order, numeric formatting and the last good root on failure', async () => {
	using document = open('design', await fixture);
	const batch: ArtifactCanvasEdit[] = [
		{ type: 'add', id: added, parent: frame, shape: { kind: 'ellipse', bounds: { x: -0, y: 1e-7, width: 2.5, height: 1e-7 }, fill: '#ff000080' } },
		{ type: 'update', id: added, fields: { rotation: 1.2345678901234567 } },
		{ type: 'remove', id: child },
	];
	const base = document.snapshot();
	assert.throws(() => apply(document, base.version, [...batch, { type: 'remove', id: child }]));
	assert.deepEqual(document.snapshot(), base);
	assert.equal(document.canUndo, false);
	apply(document, base.version, batch);
	assert.equal(serializeCanvasDocument(parseCanvasDocument(document.serialized)), document.serialized);
	assert.ok(document.serialized.includes('"y": 1e-7'));
	assert.equal(document.getShapeEntry(added)?.shape.height, 0.001);
	document.undo();
	assert.equal(document.serialized, await fixture);
	assert.equal(document.canUndo, false);
});

test('Invalid commands fail closed and a saved locked layer remains intact', async () => {
	const input = await fixture;
	using document = open('design', input.replace('"kind": "rectangle"', '"kind": "rectangle", "locked": true'));
	const base = document.snapshot();
	assert.equal(document.getShapeEntry(child)?.shape.locked, true);
	assert.throws(() => apply(document, base.version, [{ type: 'remove', id: added }]));
	assert.throws(() => apply(document, base.version, [{ type: 'update', id: child, fields: { y: NaN } }]), /invalidNumber/);
	assert.deepEqual(document.snapshot(), base);
	assert.equal(document.canUndo, false);
});

test('A prepared tool batch cannot overwrite an intervening user edit and undo or consume its redo', async () => {
	using editor = open('design', await fixture);
	const edits: ArtifactCanvasEdit[] = [{ type: 'update', id: child, fields: { x: 22 } }];
	using pending = editor.prepareToolEdit(editor.version, 'design', edits, new Map());
	move(editor);
	const moved = editor.serialized;
	editor.undo();
	const restored = editor.snapshot();
	assert.throws(() => editor.commitEdit(pending), /staleVersion/);
	assert.throws(() => apply(editor, editor.version, [...edits, { type: 'remove', id: added }]));
	assert.deepEqual(editor.snapshot(), restored);
	editor.redo();
	assert.equal(editor.serialized, moved);
	using next = editor.prepareToolEdit(editor.version, 'design', edits, new Map());
	assert.ok(editor.commitEdit(next));
	assert.throws(() => editor.commitEdit(next), /staleVersion/);
	editor.undo();
	assert.equal(editor.serialized, moved);
	editor.undo();
	assert.equal(editor.serialized, await fixture);
});

test('User and tool text replacements keep UTF-16 style ranges and share persisted history', async () => {
	const shape: CanvasShape = {
		id: child, kind: 'text', x: 20, y: 30, width: 220, height: 32, rotation: 0, fill: '#000000', fontSize: 20,
		text: 'Hello 😀tail', textRuns: [{ start: 8, end: 12, style: { fontWeight: 700 } }],
	};
	const initial = serializeCanvasDocument(documentFromShapes([shape], parseCanvasDocument(await fixture)));
	using editor = open('design', initial);
	const original = editor.serialized;
	const current = editor.getShapeEntry(child)!.shape;
	assert.ok(current.kind === 'text');
	const text = 'A😃tail';
	new DocumentCommands(editor).updateShape({ ...current, text });
	const updated = editor.serialized;
	editor.undo();
	apply(editor, editor.version, [{ type: 'update', id: child, fields: { text } }]);
	assert.equal(editor.serialized, updated);
	const layer = parseCanvasDocument(updated).shapes[0];
	assert.ok(layer.kind === 'text');
	assert.deepEqual(layer.textRuns, [{ start: 3, end: 7, style: { fontWeight: 700 } }]);
	editor.undo();
	assert.equal(editor.serialized, original);
	editor.redo();
	using reopened = open('design', editor.serialized);
	assert.equal(reopened.serialized, updated);
	assert.equal(reopened.canUndo, false);
});

test('Agent changes on an existing instance override survive inherited updates and shared undo', async () => {
	using editor = open('design', await fixture);
	const components = new ComponentCommands(editor);
	assert.equal(components.create(new Set([frame])), frame);
	const instance = editor.getShapeEntry(components.createInstance(frame)!)!.shape;
	assert.ok(instance.kind === 'frame');
	const copy = instance.children[0];
	const commands = new DocumentCommands(editor);
	commands.updateShape({ ...copy, fill: '#ff0000' });
	const before = editor.serialized;
	assert.equal(before, serializeCanvasDocument(editor.value));
	apply(editor, editor.version, [{ type: 'update', id: copy.id, fields: { width: 42 } }]);
	const edited = editor.getShapeEntry(copy.id)!.shape;
	assert.equal(edited.width, 42);
	assert.equal(edited.fill, '#ff0000');
	assert.ok(edited.overrides?.includes('width'));
	const saved = editor.serialized;
	assert.equal(saved, serializeCanvasDocument(editor.value));
	commands.updateShape({ ...editor.getShapeEntry(child)!.shape, width: 88, fill: '#ff00ff' });
	assert.equal(editor.getShapeEntry(copy.id)!.shape.width, 42);
	editor.undo();
	assert.equal(editor.serialized, saved);
	editor.undo();
	assert.equal(editor.serialized, before);
	editor.redo();
	using reopened = open('design', editor.serialized);
	assert.equal(reopened.getShapeEntry(copy.id)!.shape.width, 42);
});
