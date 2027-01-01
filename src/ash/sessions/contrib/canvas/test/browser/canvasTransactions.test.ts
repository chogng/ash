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
	assert.throws(() => apply(document, base.version, [{ type: 'update', id: child, fields: { y: 4 } }]), /Unlock/);
	assert.throws(() => apply(document, base.version, [{ type: 'remove', id: child }]), /Unlock/);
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
	const inherited = editor.snapshot();
	assert.throws(() => apply(editor, editor.version, [{ type: 'remove', id: copy.id }]));
	assert.throws(() => apply(editor, editor.version, [
		{ type: 'update', id: child, fields: { width: 40 } }, { type: 'remove', id: copy.id },
	]));
	assert.deepEqual(editor.snapshot(), inherited);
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
	assert.equal(reopened.serialized, saved);
	assert.equal(serializeCanvasDocument(reopened.value), saved);
});

test('User and tool edits respect an ancestor lock across explicit unlock, undo and redo', async () => {
	using model = open('design', await fixture);
	const commands = new DocumentCommands(model, () => frame);
	const lock = (locked: true | undefined) => commands.updateShape({ ...model.getShapeEntry(frame)!.shape, locked });
	lock(true);
	const before = model.snapshot();
	const shape = model.getShapeEntry(child)!.shape;
	commands.insertShape({ ...shape, id: added });
	commands.updateShape({ ...shape, x: 40 });
	commands.removeShapes(new Set([child]));
	assert.deepEqual(commands.pasteObjects(frame, [shape], { x: 0, y: 0 }, []), []);
	const edit: ArtifactCanvasEdit = { type: 'update', id: child, fields: { x: 40 } };
	assert.throws(() => apply(model, before.version, [
		{ type: 'add', id: added, shape: { kind: 'ellipse', bounds: { x: 1, y: 2, width: 20, height: 10 }, fill: '#ff0000' } }, edit,
	]), /Unlock/);
	assert.deepEqual(model.snapshot(), before);
	lock(undefined);
	model.undo();
	assert.equal(model.serialized, before.content);
	assert.throws(() => apply(model, model.version, [edit]), /Unlock/);
	model.redo();
	apply(model, model.version, [edit]);
	assert.equal(model.getShapeEntry(child)?.shape.x, 40);
	model.undo();
	assert.equal(model.serialized, await fixture);
});

test('Removing the last nested child prunes groups and preserves the frame for both writers', async () => {
	const original = parseCanvasDocument(await fixture);
	const parent = original.shapes[0];
	assert.ok(parent.kind === 'frame');
	const group: CanvasShape = {
		id: added, x: 0, y: 0, width: 32, height: 32, rotation: 0, fill: '#ffffff',
		kind: 'group', contentWidth: 32, contentHeight: 32, children: parent.children,
	};
	const second = '11223344-1234-4888-9555-123456789022';
	const nested = { ...group, children: [...group.children, { ...group.children[0], id: second }] };
	const input = serializeCanvasDocument(documentFromShapes([{ ...parent, children: [nested] }], original));
	using model = open('design', input);
	new DocumentCommands(model).removeShapes(new Set([child, second]));
	const removed = model.serialized;
	assert.equal(model.shapeEntries.length, 1);
	assert.equal(model.shapeEntries[0].shape.id, frame);
	assert.equal(serializeCanvasDocument(parseCanvasDocument(removed)), removed);
	model.undo();
	assert.equal(model.serialized, input);
	assert.throws(() => apply(model, model.version, [{ type: 'remove', id: added }, { type: 'remove', id: child }]));
	assert.equal(model.serialized, input);
	apply(model, model.version, [{ type: 'remove', id: child }, { type: 'remove', id: second }]);
	assert.equal(model.serialized, removed);
	model.undo();
	apply(model, model.version, [
		{ type: 'update', id: child, fields: { x: 5 } }, { type: 'remove', id: child }, { type: 'remove', id: second },
	]);
	assert.equal(model.serialized, removed);
	model.undo();
	assert.equal(model.serialized, input);
});

test('Immutable views share a projection while panes keep independent preview indices', async () => {
	using model = open('design', await fixture);
	using a = new WasmCanvasScene();
	using b = new WasmCanvasScene();
	const initial = a.update(model.value.shapes, model.version);
	assert.equal(model.shapeEntries, initial);
	assert.equal(b.update(model.value.shapes, model.version), initial);
	const root = model.value.shapes[0];
	assert.ok(root.kind === 'frame');
	const preview = [{ ...root, x: root.x + 200 }];
	assert.notEqual(a.update(preview, model.version), initial);
	assert.equal(b.update(model.value.shapes, model.version), initial);
	const point = { x: 120, y: 90 };
	assert.equal(a.hit(point, false, false), undefined);
	assert.equal(a.update(model.value.shapes, model.version), initial);
	assert.equal(a.hit(point, false, false), root);
});

test('Property inputs and tools share proportional group sizing and explicit text sizing', async () => {
	const original = parseCanvasDocument(await fixture);
	const parent = original.shapes[0];
	assert.ok(parent.kind === 'frame');
	const group: CanvasShape = {
		id: added, x: 0, y: 0, width: 80, height: 40, rotation: 0, fill: '#ffffff',
		kind: 'group', contentWidth: 40, contentHeight: 20, children: parent.children,
	};
	const text: CanvasShape = {
		...parent.children[0], kind: 'text', text: 'Caption', fontSize: 14, textAutoResize: 'width',
		sizing: { width: 'fill', height: 'fixed' },
	};
	for (const shape of [group, text]) {
		using model = open('design', serializeCanvasDocument(documentFromShapes([shape], original)));
		const commands = new DocumentCommands(model);
		const before = model.snapshot();
		const id = shape.id;
		commands.updateGeometry(model.getShapeEntry(id)!.shape, 'width', 90);
		const edited = model.serialized;
		const next = model.getShapeEntry(id)!.shape;
		assert.equal(next.width, 90);
		if (next.kind === 'group') assert.equal(next.height, 45);
		else {
			assert.ok(next.kind === 'text');
			assert.equal(next.sizing?.width, 'fixed');
			assert.equal(next.textAutoResize, 'height');
		}
		model.undo();
		assert.equal(model.serialized, before.content);
		if (shape.kind === 'group') {
			assert.throws(() => apply(model, model.version, [{ type: 'update', id, fields: { width: 90, height: 40 } }]));
			assert.equal(model.serialized, before.content);
		}
		apply(model, model.version, [{ type: 'update', id, fields: { width: 90 } }]);
		assert.equal(model.serialized, edited);
	}
});

test('Packed and rich siblings preserve precision, optional fields and history through failed replacement', async () => {
	using model = open('design', await fixture);
	const root = model.value.shapes[0];
	assert.ok(root.kind === 'frame');
	const plain = { ...root.children[0], kind: 'ellipse' as const, x: 0.000001, y: -3.125, rotation: 1e-7, fill: '#aBcDeF80' };
	const rich = { ...plain, id: added, name: 'Second', locked: true, visible: false, opacity: 0.75 };
	const source = serializeCanvasDocument(documentFromShapes([{ ...root, children: [plain, rich] }], model.value));
	model.replace(parseCanvasDocument(source));
	const canonical = model.serialized;
	assert.equal(canonical, serializeCanvasDocument(model.value));
	assert.deepEqual(model.getShapeEntry(child)?.shape, plain);
	assert.deepEqual(model.getShapeEntry(added)?.shape, rich);
	assert.ok(model.isLocked(added));
	assert.ok(canonical.includes('"rotation": 1e-7'));
	const shapes = model.value.shapes;
	const before = model.shapeEntries;
	assert.throws(() => model.replace(documentFromShapes([plain, plain])), /invalidOwnership/);
	assert.equal(model.value.shapes, shapes);
	using scene = new WasmCanvasScene();
	assert.equal(scene.update(shapes, model.version), before);
	apply(model, model.version, [{ type: 'update', id: child, fields: { y: 17.5 } }]);
	assert.equal(model.serialized, canonical.replace('"y": -3.125', '"y": 17.5'));
	assert.equal(scene.update(model.value.shapes, model.version)[1].world.x, before[1].world.x - 20.625);
	model.undo();
	assert.equal(model.serialized, canonical);
	assert.deepEqual(scene.update(model.value.shapes, model.version), before);
});

test('A sparse edit retains changed parent fields alongside changed leaves', async () => {
	using model = open('design', await fixture);
	using saved = model.checkpoint();
	const root = model.value.shapes[0];
	assert.ok(root.kind === 'frame');
	model.applyEdit([{ ...root, name: 'Moving frame', children: [{ ...root.children[0], y: 18 }] }]);
	assert.equal(saved.matches(), false);
	assert.equal(model.serialized, serializeCanvasDocument(model.value));
	assert.equal(model.getShapeEntry(frame)?.shape.name, 'Moving frame');
	assert.equal(model.getShapeEntry(child)?.shape.y, 18);
	model.undo();
	assert.equal(saved.matches(), true);
	assert.equal(model.serialized, await fixture);
});

test('A completed write uses its pinned document even when another edit arrived', async () => {
	using model = open('design', await fixture);
	const written = { document: model.value, content: model.serialized };
	move(model);
	using saved = model.checkpoint(written);
	assert.equal(saved.matches(), false);
	model.undo();
	assert.equal(saved.matches(), true);
	model.redo();
	assert.equal(saved.matches(), false);
	model.replace(parseCanvasDocument(written.content));
	assert.equal(saved.matches(), true);
});

test('Reopened curves share picking geometry and keep exact bytes through a tool edit', () => {
	const node = (x: number, y: number) => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
	const square = (a: number, b: number) => [node(a, a), node(a, b), node(b, b), node(b, a)];
	const path = {
		id: child, x: 0, y: 0, width: 100, height: 100, rotation: 0, fill: '#000000', fillRule: 'evenodd',
		subpaths: [{ nodes: square(.25, .75), closed: true }], kind: 'path', nodes: square(0, 1), closed: true, strokeWidth: 2,
	} as const;
	const outside = { ...path, id: added, x: 120, strokeAlignment: 'outside' } as const;
	const corner = { ...path, id: frame, x: 240, nodes: [{ x: 0, y: 0, cornerRadius: 8, incoming: { x: 0, y: 0 }, outgoing: { x: 0, y: 0 } }, ...path.nodes.slice(1)] };
	const input = serializeCanvasDocument(documentFromShapes([path, outside, corner]));
	using model = open('design', input);
	const initial = model.snapshot();
	assert.equal(initial.content, serializeCanvasDocument(model.value));
	using shared = new WasmCanvasScene();
	using detached = new WasmCanvasScene();
	shared.update(model.value.shapes, initial.version);
	detached.update([...model.value.shapes], initial.version);
	for (let x = -5; x <= 350; x += 2) {
		for (const y of [0, 5, 25, 50, 104]) {
			assert.equal(shared.hit({ x, y }, false, false), detached.hit({ x, y }, false, false));
		}
	}
	assert.equal(shared.hit({ x: 50, y: 50 }, false, false), undefined);
	assert.equal(shared.hit({ x: 10, y: 50 }, false, false)?.id, child);
	apply(model, initial.version, [{ type: 'update', id: child, fields: { y: 180 } }]);
	shared.update(model.value.shapes, model.version);
	assert.equal(shared.hit({ x: 10, y: 50 }, false, false), undefined);
	assert.equal(shared.hit({ x: 10, y: 230 }, false, false)?.id, child);
	assert.equal(model.serialized, serializeCanvasDocument(model.value));
	model.undo();
	assert.equal(model.serialized, initial.content);

	using saved = model.checkpoint();
	const first = model.value.shapes[0];
	assert.ok(first.kind === 'path');
	assert.ok(Object.isFrozen(first.subpaths?.[0]));
	assert.ok(Object.isFrozen(first.nodes[0].outgoing));
	const commands = new DocumentCommands(model);
	commands.updateShapes([{ ...first, y: 42 }]);
	assert.equal(saved.matches(), false);
	assert.equal(model.serialized, serializeCanvasDocument(model.value));
	commands.updateShapes([first]);
	assert.equal(saved.matches(), true);
	assert.equal(model.serialized, initial.content);
	const changed = { ...first, nodes: [node(.125, .125), ...first.nodes.slice(1)] };
	commands.updateShapes([changed]);
	commands.updateShapes([{ ...model.getShapeEntry(child)!.shape, x: 12 }]);
	assert.equal(saved.matches(), false);
	assert.equal(model.serialized, serializeCanvasDocument(model.value));
	model.undo();
	model.undo();
	assert.equal(saved.matches(), true);
});
