import assert from 'node:assert/strict';
import { test } from 'mocha';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasAsset, type CanvasAutoLayout, type CanvasShape } from '../../../canvas/common/model/canvasDocument.js';
import { slideCover } from '../../../slides/common/slideCover.js';
import { flattenCanvasShapes, mapCanvasShapes, getCanvasShapeEntries } from '../../../canvas/common/model/canvasShapes.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { isCanvasConnector, connectorRoute } from '../../../canvas/common/model/canvasConnectors.js';
import { canvasPathGeometry } from '../../../canvas/common/model/canvasVector.js';
import { CanvasSelection } from '../../common/canvasSelection.js';
import { CanvasModel } from '../../../canvas/common/model/canvasModel.js';
import { DocumentCommands } from '../../../canvas/common/commands/documentCommands.js';
import { hitTestCanvasShapes, WasmCanvasScene } from '../../../canvas/common/engine/wasmCanvasScene.js';
import { sampleDesignMotion } from '../../../motion/common/motion.js';
import { CanvasWorkspaceId } from '../../../canvas/common/canvasKinds.js';

test('Deferred slides retain their source order across save, reorder, delete and undo', () => {
	using model = new CanvasModel(CanvasWorkspaceId.Slides);
	const first: CanvasShape = { kind: 'frame', id: generateUuid(), x: 0, y: 0, width: 1280, height: 720, fill: '#ffffff', rotation: 0, clip: true, children: [] };
	const second = { ...first, id: generateUuid(), sourcePage: 1, x: 1320 };
	const saved = serializeCanvasDocument(documentFromShapes([first, second], model.value));
	model.replace(parseCanvasDocument(saved));
	assert.deepEqual(model.pendingPages(), [1]);
	model.applyEdit([{ ...second, x: 0 }, { ...first, x: 1320, speakerNotes: 'Edited' }]);
	model.applyEdit([first]);
	assert.deepEqual(model.pendingPages(), []);
	assert.deepEqual(model.pendingPages(true), [1]);
	model.undo();
	model.resolvePages([1], [{ ...first, id: generateUuid(), speakerNotes: 'Imported' }], []);
	assert.deepEqual(model.pendingPages(true), []);
	assert.deepEqual(model.value.shapes.map(shape => [shape.id, shape.x, shape.kind === 'frame' && shape.speakerNotes]), [
		[second.id, 0, 'Imported'], [first.id, 1320, 'Edited'],
	]);
	model.redo();
	assert.deepEqual(model.value.shapes.map(shape => shape.id), [first.id]);
	model.undo();
	model.undo();
	assert.equal(model.canUndo, false);
	assert.deepEqual(model.value.shapes[1], { ...first, id: second.id, x: 1320, speakerNotes: 'Imported' });
	const invalid = documentFromShapes([{ ...second, sourcePage: -1 }], model.value);
	assert.throws(() => parseCanvasDocument(serializeCanvasDocument(invalid)));
	const board = documentFromShapes([first, second], { ...model.value, mode: CanvasWorkspaceId.Whiteboard });
	assert.throws(() => parseCanvasDocument(serializeCanvasDocument(board)));
});

test('One geometry index follows the committed tree while views keep independent selections', () => {
	using model = new CanvasModel();
	using first = new CanvasSelection(model), second = new CanvasSelection(model);
	const child: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 5, y: 10, width: 10, height: 20, rotation: 0, fill: '#000000' };
	const frame: CanvasShape = { ...child, kind: 'frame', id: generateUuid(), x: 100, y: 200, width: 200, height: 200, clip: true, children: [child] };
	model.replace(documentFromShapes([frame]));
	first.set([child.id]);
	second.set([frame.id, child.id]);
	const original = model.shapeEntries;
	assert.equal(model.getShapeEntry(child.id), original[1]);
	assert.equal(first.singleShape, original[1].shape);
	assert.equal(original[1].world.x, 105);
	assert.equal(second.singleShape, undefined);
	assert.deepEqual(second.shapes, [original[0].shape]);
	assert.equal(model.shapeEntries, original);
	model.applyEdit([{ ...frame, x: 300 }]);
	assert.notEqual(model.shapeEntries, original);
	assert.equal(model.getShapeEntry(child.id)?.world.x, 305);
	model.undo();
	assert.equal(model.getShapeEntry(child.id)?.world.x, 105);
	model.redo();
	assert.equal(model.getShapeEntry(child.id)?.world.x, 305);
	model.applyEdit([]);
	assert.equal(first.singleShape, undefined);
	assert.equal(first.retain(), true);
	assert.equal(first.ids.size, 0);
	assert.equal(second.ids.size, 2);
});

test('Each pane reuses its selection plan and root shapes until the selection or document changes', () => {
	using model = new CanvasModel();
	using first = new CanvasSelection(model), second = new CanvasSelection(model);
	const commands = new DocumentCommands(model);
	const ids = [0, 50, 100].map(x => commands.addShape('rectangle', { x, y: 20 }));
	first.set(ids);
	second.set(ids.slice(0, 2));
	const plan = first.plan, shapes = first.shapes;
	assert.equal(plan.distribute, true);
	assert.equal(second.plan.distribute, false);
	assert.equal(first.plan, plan);
	assert.equal(first.shapes, shapes);
	first.toggle(ids[2]);
	assert.equal(first.plan.distribute, false);
	assert.deepEqual(first.shapes, shapes.slice(0, 2));
	first.add(ids[2]);
	assert.equal(first.plan.distribute, true);
	commands.updateShape({ ...shapes[0], locked: true });
	assert.equal(first.plan.distribute, false);
	assert.equal(first.shapes[0].locked, true);
	assert.equal(second.plan.align, false);
	model.undo();
	assert.equal(first.plan.distribute, true);
	assert.equal(second.plan.align, true);
	assert.deepEqual(first.shapes, shapes);
	model.redo();
	assert.equal(first.plan.distribute, false);
	commands.removeShapes(new Set([ids[1]]));
	assert.equal(first.retain(), true);
	assert.deepEqual(first.shapes.map(shape => shape.id), [ids[0], ids[2]]);
	assert.deepEqual(model.selectionPlan(first.ids).editable, [1]);
});

test('Vector actions distinguish text outlines, mixed flattening and boolean operations', () => {
	using model = new CanvasModel();
	using selection = new CanvasSelection(model);
	const commands = new DocumentCommands(model);
	const text = commands.addShape('text', { x: 0, y: 0 }, 'Title');
	const rectangle = commands.addShape('rectangle', { x: 50, y: 0 });
	const ellipse = commands.addShape('ellipse', { x: 100, y: 0 });
	selection.set([text]);
	assert.equal(selection.plan.textOnly, true);
	assert.equal(selection.plan.flatten, true);
	assert.equal(selection.plan.vector, false);
	selection.add(rectangle);
	assert.equal(selection.plan.hasText, true);
	assert.equal(selection.plan.textOnly, false);
	assert.equal(selection.plan.flatten, true);
	assert.equal(selection.plan.combine, false);
	selection.set([rectangle, ellipse]);
	assert.equal(selection.plan.hasText, false);
	assert.equal(selection.plan.combine, true);
	const group = commands.group(selection.ids)!;
	selection.set([group]);
	assert.equal(selection.plan.vector, true);
	assert.equal(selection.plan.flatten, true);
	selection.set([rectangle]);
	assert.equal(selection.singleEntry?.parent?.id, group);
	model.undo();
	assert.equal(selection.singleEntry?.parent, undefined);
});

test('Batch edits skip locked subtrees and retain unchanged branches', () => {
	using model = new CanvasModel();
	const child: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 5, y: 10, width: 10, height: 20, rotation: 0, fill: '#000000' };
	const frame: CanvasShape = { ...child, kind: 'frame', id: generateUuid(), locked: true, clip: true, children: [child] };
	const other = { ...child, id: generateUuid() };
	const shapes = [frame, other];
	assert.equal(mapCanvasShapes(shapes, shape => shape), shapes);
	const next = mapCanvasShapes(shapes, shape => shape.id === other.id ? { ...shape, x: 50 } : shape);
	assert.equal(next[0], frame);
	assert.equal(other.x, 5);
	model.replace(documentFromShapes(shapes));
	const commands = new DocumentCommands(model);
	commands.updateShape({ ...child, x: 25 });
	assert.equal(model.canUndo, false);
	commands.updateShapes([{ ...child, x: 25 }, next[1]]);
	assert.equal(model.getShapeEntry(child.id)?.shape.x, 5);
	assert.equal(model.getShapeEntry(other.id)?.shape.x, 50);
	model.undo();
	assert.equal(model.getShapeEntry(other.id)?.shape.x, 5);
	assert.equal(model.canUndo, false);
});

test('Canvas snapshots reuse untouched paths and own nested values even in shallow-frozen input', () => {
	using model = new CanvasModel();
	const anchor = { x: 0, y: 0 };
	const corner = { x: 1, y: 1 };
	const nodes = [{ ...anchor, incoming: anchor, outgoing: anchor }, { ...corner, incoming: corner, outgoing: corner }];
	const path: CanvasShape = Object.freeze({
		id: generateUuid(), kind: 'path', x: 0, y: 0, width: 50, height: 20, rotation: 0, fill: '#112233',
		nodes, strokeWidth: 2, closed: false,
	});
	const other: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 10, y: 10, width: 12, height: 20, rotation: 0, fill: '#000000' };
	model.replace(documentFromShapes([path, other]));
	const saved = model.value.shapes[0];
	assert.ok(saved.kind === 'path' && Object.isFrozen(saved.nodes[0].incoming));
	anchor.x = .25;
	assert.equal(saved.nodes[0].incoming.x, 0);
	const commands = new DocumentCommands(model);
	commands.updateShape({ ...other, x: 40 });
	assert.equal(model.value.shapes[0], saved);
	commands.updateShape({ ...saved, x: 15 });
	const moved = model.value.shapes[0];
	assert.ok(moved.kind === 'path');
	assert.equal(moved.nodes, saved.nodes);
	assert.equal(saved.x, 0);
	model.undo();
	assert.equal(model.value.shapes[0], saved);
	assert.deepEqual(parseCanvasDocument(model.serialized), model.value);
});

test('Canvas rejects files saved in the retired prototype workspace', () => {
	const document = documentFromShapes([]);
	const file = JSON.parse(serializeCanvasDocument(document));
	file.artifacts[document.artifactId].mode = 'prototype';
	assert.throws(() => parseCanvasDocument(JSON.stringify(file)), /Invalid Artifacts document mode/u);
});

test('Canvas comment positions survive ordinary edits, serialization and undo', () => {
	using model = new CanvasModel(CanvasWorkspaceId.Design);
	const pin = { id: generateUuid(), point: { x: 42, y: -30 }, thread: { messages: [{ id: generateUuid(), createdAt: 123, body: 'More room' }] } };
	model.setCommentPins([pin]);
	new DocumentCommands(model).addShape('ellipse', { x: 0, y: 0 });
	const saved = serializeCanvasDocument(model.value);
	assert.deepEqual(parseCanvasDocument(saved).commentPins, [pin]);
	assert.equal(Object.isFrozen(model.value.commentPins![0].point), true);
	model.undo();
	assert.deepEqual(model.value.commentPins, [pin]);
	model.undo();
	assert.equal(model.value.commentPins, undefined);
	const file = JSON.parse(saved);
	file.artifacts[model.value.artifactId].commentPins.push(pin);
	assert.throws(() => parseCanvasDocument(JSON.stringify(file)));
});

test('Slides places frames at a gap atomically, preserving non-frame layers and the original cover', () => {
	using model = new CanvasModel(CanvasWorkspaceId.Slides);
	const commands = new DocumentCommands(model);
	const first = commands.addFrame({ x: 320, y: 240 });
	const child = commands.addShape('rectangle', { x: 320, y: 240 });
	const layer = commands.addShape('ellipse', { x: 1200, y: 1100 });
	const second = commands.addFrame({ x: 1000, y: 240 });
	const third = commands.addFrame({ x: 1680, y: 240 });
	const roots = () => model.value.shapes.map(shape => shape.id);
	model.setCoverFrame(first);
	const initial = model.version;
	commands.placeFrame(first, first, 'after');
	commands.placeFrame(first, second, 'before');
	commands.placeFrame(child, third, 'after');
	commands.placeFrame(first, 'missing', 'before');
	assert.equal(model.version, initial);
	commands.placeFrame(first, third, 'after');
	assert.deepEqual(roots(), [second, layer, third, first]);
	assert.equal(model.value.coverFrameId, first);
	model.undo();
	assert.deepEqual(roots(), [first, layer, second, third]);
	model.redo();
	commands.placeFrame(first, second, 'before');
	assert.deepEqual(roots(), [first, layer, second, third]);
	const copy = commands.placeFrame(first, third, 'before', true);
	assert.ok(copy && copy !== first);
	assert.deepEqual(roots(), [first, layer, second, copy, third]);
	assert.equal(model.value.coverFrameId, first);
	const copied = model.value.shapes[3];
	assert.ok(copied.kind === 'frame' && copied.children[0].id !== child);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes.map(shape => shape.id), roots());
	model.undo();
	assert.deepEqual(roots(), [first, layer, second, third]);
});

test('Slides persists a single cover by frame ID through editing, reordering and deletion history', () => {
	using model = new CanvasModel(CanvasWorkspaceId.Slides);
	const commands = new DocumentCommands(model);
	const first = commands.addFrame({ x: 320, y: 240 });
	const second = commands.addFrame({ x: 1000, y: 240 });
	const child = commands.addShape('rectangle', { x: 1000, y: 240 });
	const preview = () => slideCover(model.value.shapes, model.value.coverFrameId)?.id;
	assert.equal(preview(), first);
	assert.equal(model.setCoverFrame(child), false);
	assert.equal(model.value.coverFrameId, undefined);
	assert.equal(model.setCoverFrame(second), true);
	assert.equal(preview(), second);
	assert.deepEqual(model.value.shapes.map(shape => shape.id), [first, second]);
	const version = model.version;
	assert.equal(model.setCoverFrame(second), false);
	assert.equal(model.version, version);
	model.undo();
	assert.equal(model.value.coverFrameId, undefined);
	model.redo();
	const saved = serializeCanvasDocument(model.value);
	model.replace(parseCanvasDocument(saved));
	assert.equal(preview(), second);
	commands.duplicate(new Set([second]));
	model.applyEdit([...model.value.shapes].reverse());
	assert.equal(preview(), second);
	commands.removeShapes(new Set([second]));
	assert.equal(model.value.coverFrameId, undefined);
	assert.equal(preview(), model.value.shapes[0].id);
	model.undo();
	assert.equal(model.value.coverFrameId, second);
	assert.equal(preview(), second);

	const file = JSON.parse(saved);
	const artifact = file.artifacts[model.value.artifactId];
	artifact.coverFrameId = child;
	assert.throws(() => parseCanvasDocument(JSON.stringify(file)));
	artifact.coverFrameId = first;
	artifact.mode = CanvasWorkspaceId.Design;
	assert.throws(() => parseCanvasDocument(JSON.stringify(file)));
	using design = new CanvasModel(CanvasWorkspaceId.Design);
	const frame = new DocumentCommands(design).addFrame({ x: 0, y: 0 });
	const before = design.version;
	assert.equal(design.setCoverFrame(frame), false);
	assert.equal(design.version, before);
});

test('Slides protects locked objects across reloads and replaces a layer in one history step', () => {
	using model = new CanvasModel(CanvasWorkspaceId.Slides);
	const commands = new DocumentCommands(model);
	const page = commands.addFrame({ x: 320, y: 240 });
	const id = commands.addShape('text', { x: 200, y: 180 }, 'Hello');
	const target = commands.addShape('rectangle', { x: 300, y: 180 });
	const top = commands.addShape('ellipse', { x: 100, y: 180 });
	const shapes = () => flattenCanvasShapes(model.value.shapes);
	const source = () => shapes().find(item => item.id === id)!;
	commands.updateShape({ ...source(), locked: true });
	const saved = serializeCanvasDocument(model.value);
	model.replace(parseCanvasDocument(saved));
	const reloaded = model.value;
	assert.equal(source().locked, true);
	commands.updateGeometry(source(), 'x', 0);
	commands.removeShapes(new Set([id]));
	commands.reorder(new Set([id]), 'front');
	assert.equal(model.selectionPlan(new Set([id, top])).group, false);
	assert.equal(model.value, reloaded);
	const invalid = JSON.parse(saved);
	invalid.artifacts[model.value.artifactId].objects[id].locked = 'true';
	assert.throws(() => parseCanvasDocument(JSON.stringify(invalid)));
	const [copy] = commands.pasteObjects(page, [source()], { x: 100, y: 0 }, [shapes().find(shape => shape.id === target)!]);
	assert.notEqual(id, copy);
	assert.deepEqual(shapes().map(shape => shape.id), [page, id, copy, top]);
	assert.equal(shapes()[2].locked, undefined);
	assert.equal(shapes()[2].x, source().x + 100);
	model.undo();
	assert.equal(model.value, reloaded);
});

test('Slides shape comments follow their object through save, reload and undo without copying to duplicates', () => {
	using model = new CanvasModel(CanvasWorkspaceId.Slides);
	const commands = new DocumentCommands(model);
	const page = commands.addFrame({ x: 320, y: 240 });
	const id = commands.addShape('rectangle', { x: 200, y: 180 });
	const shape = () => flattenCanvasShapes(model.value.shapes).find(item => item.id === id)!;
	const message = { id: generateUuid(), authorId: generateUuid(), authorName: 'Casey', body: 'Move this to the left.', createdAt: Date.now() };
	const starter = { authorId: generateUuid(), authorName: 'Robin' };
	commands.updateShape({ ...shape(), comments: [message], commentsStartedBy: starter });
	commands.updateGeometry(shape(), 'x', 30);
	const saved = serializeCanvasDocument(model.value);
	model.replace(parseCanvasDocument(saved));
	assert.deepEqual(shape().comments, [message]);
	assert.deepEqual(shape().commentsStartedBy, starter);
	assert.equal(shape().x, 30);
	assert.equal(Object.isFrozen(shape().comments![0]), true);
	commands.duplicate(new Set([page]));
	assert.equal(flattenCanvasShapes(model.value.shapes).filter(s => s.comments?.length).length, 1);
	assert.equal(flattenCanvasShapes(model.value.shapes).filter(s => s.commentsStartedBy).length, 1);
	commands.removeShapes(new Set([id]));
	assert.equal(shape(), undefined);
	model.undo();
	assert.deepEqual(shape().comments, [message]);
	assert.deepEqual(shape().commentsStartedBy, starter);
	for (const invalid of [null, [{ ...message, body: '  ' }], [message, message], [{ ...message, createdAt: 'yesterday' }], [{ ...message, authorId: 'invalid' }], [{ ...message, authorName: ' ' }], [{ ...message, authorId: undefined }]]) {
		const file = JSON.parse(saved);
		file.artifacts[model.value.artifactId].objects[id].comments = invalid;
		assert.throws(() => parseCanvasDocument(JSON.stringify(file)), TypeError);
	}
});

test('Canvas arrows track object bounds through edits, copies, deletion and reload', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const from = commands.addShape('rectangle', { x: 60, y: 40 });
	const to = commands.addShape('ellipse', { x: 300, y: 40 });
	const [a, b] = model.value.shapes;
	const arrow: CanvasShape = {
		id: generateUuid(), kind: 'path', fill: '#445566', closed: false, strokeWidth: 2,
		connector: { from, to }, ...canvasPathGeometry(connectorRoute(a, b), undefined, 'triangle-arrow'),
	};
	commands.insertShape(arrow);
	const points = () => {
		const path = model.value.shapes.find(isCanvasConnector)!;
		return path.nodes.map(node => [path.x + node.x * path.width, path.y + node.y * path.height]);
	};
	assert.deepEqual(points(), [[120, 40], [240, 40]]);
	commands.updateShape({ ...b, y: 80 });
	assert.deepEqual(points(), [[120, 40], [180, 40], [180, 120], [240, 120]]);
	const serialized = serializeCanvasDocument(model.value);
	model.replace(parseCanvasDocument(serialized));
	assert.equal(model.value.shapes.find(isCanvasConnector)?.nodes.at(-1)?.endpoint, 'triangle-arrow');
	commands.updateShape({ ...b, x: 0, y: 300, height: 160 });
	assert.deepEqual(points(), [[60, 80], [60, 300]]);
	commands.removeShapes(new Set([from]));
	assert.deepEqual(model.value.shapes.map(s => s.id), [to]);
	model.undo();
	assert.deepEqual(points(), [[60, 80], [60, 300]]);
	const [fromCopy, toCopy, arrowCopy] = commands.duplicate(new Set([from, to, arrow.id]));
	assert.deepEqual(model.value.shapes.filter(isCanvasConnector).map(s => [s.id, s.connector]), [
		[arrow.id, { from, to }], [arrowCopy, { from: fromCopy, to: toCopy }],
	]);
	assert.throws(() => parseCanvasDocument(serialized.replace(`"from": "${from}"`, `"from": "${to}"`)), TypeError);
});

test('Design transparent fills survive serialization and the committed undo history', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	commands.addShape('rectangle', { x: 60, y: 40 });
	commands.updateShape({ ...model.value.shapes[0], fill: '#ff800040' });
	assert.equal(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes[0].fill, '#ff800040');
	model.undo();
	assert.equal(model.value.shapes[0].fill, '#808080');
	model.redo();
	assert.equal(model.value.shapes[0].fill, '#ff800040');
	for (const fill of ['#fff', '#ff80004', '#ff8000400', 'rgba(255, 0, 0, 0.5)']) {
		assert.throws(() => parseCanvasDocument(JSON.stringify({ version: 1, shapes: [{ ...model.value.shapes[0], fill }] })), TypeError);
	}
});

test('Metadata edits retain geometry and Save As replaces the identity on both sides of undo', () => {
	using model = new CanvasModel();
	new DocumentCommands(model).addShape('rectangle', { x: 10, y: 15 });
	const entries = model.shapeEntries;
	model.setTitle('Draft');
	model.setBackground('#123456');
	model.undo();
	const id = generateUuid();
	model.changeIdentity(id);
	assert.equal(model.shapeEntries, entries);
	model.undo();
	assert.equal(model.value.title, undefined);
	assert.equal(model.value.documentId, id);
	model.redo();
	model.redo();
	assert.equal(model.value.title, 'Draft');
	assert.equal(model.value.background, '#123456');
	assert.equal(model.value.documentId, id);
	assert.equal(model.shapeEntries, entries);
});

test('Design documents round trip fractional coordinates and discard redo after a new edit', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const id = commands.addShape('rectangle', { x: 0.25, y: -10.5 });
	const shape = { ...model.value.shapes[0], width: 1.25, rotation: 37 };
	commands.updateShape(shape);
	const serialized = serializeCanvasDocument(model.value);
	assert.deepEqual(parseCanvasDocument(serialized), model.value);
	model.undo();
	model.redo();
	assert.equal(serializeCanvasDocument(model.value), serialized);
	model.undo();
	commands.removeShapes(new Set([id]));
	assert.deepEqual([model.value.shapes, model.canRedo], [[], false]);
	model.undo();
	assert.equal(model.value.shapes[0].width, 120);
});

test('Design motion validates ordered keyframes and keeps animation positions through edits, groups and history', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const id = commands.addShape('rectangle', { x: 60, y: 40 });
	const shape = model.value.shapes[0];
	const motion = {
		duration: 1000, loop: false, keyframes: [
			{ offset: 0, x: 0, y: 0, rotation: 0, opacity: 1 },
			{ offset: 1, x: 100, y: 200, rotation: 90, opacity: 0 },
		]
	};
	commands.updateShape({ ...shape, motion });
	assert.deepEqual(sampleDesignMotion(model.value.shapes[0], 500), { offset: 0.5, x: 50, y: 100, rotation: 45, opacity: 0.5 });
	for (const invalid of [
		{ ...motion, duration: 0 },
		{ ...motion, loop: 'true' },
		{ ...motion, keyframes: [...motion.keyframes].reverse() },
		{ ...motion, keyframes: [{ ...motion.keyframes[0], opacity: 2 }, motion.keyframes[1]] },
		{ ...motion, keyframes: [motion.keyframes[0], motion.keyframes[0], motion.keyframes[1]] },
	]) { assert.throws(() => parseCanvasDocument(JSON.stringify({ version: 1, shapes: [{ ...shape, motion: invalid }] })), TypeError); }
	commands.updateGeometry(model.value.shapes[0], 'x', 20);
	assert.equal(sampleDesignMotion(model.value.shapes[0], 500).x, 70);
	model.undo();
	assert.equal(sampleDesignMotion(model.value.shapes[0], 500).x, 50);
	const second = commands.addShape('ellipse', { x: 200, y: 40 });
	const group = commands.group(new Set([id, second]))!;
	commands.updateGeometry(model.value.shapes[0], 'rotation', 90);
	commands.updateGeometry(model.value.shapes[0], 'width', model.value.shapes[0].width * 2);
	const placed = model.getShapeEntry(id)!.world;
	commands.ungroup(group);
	const animated = model.value.shapes.find(shape => shape.id === id)!;
	assert.deepEqual(animated, placed);
	assert.equal(animated.motion!.keyframes[1].rotation, 180);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	assert.ok(Object.isFrozen(animated.motion!.keyframes[0]));
});

test('Design files reject unsupported versions, duplicate identities and invalid geometry', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	commands.addShape('rectangle', { x: 0, y: 0 });
	const shape = model.value.shapes[0];
	for (const document of [
		{ version: 2, shapes: [] },
		{ version: 1, shapes: [shape, shape] },
		{ version: 1, shapes: [{ ...shape, width: 0 }] },
		{ version: 1, shapes: [{ ...shape, rotation: null }] },
		{ version: 1, shapes: [{ ...shape, fill: 'url(https://example.com)' }] },
		{ version: 1, shapes: [{ ...shape, kind: 'path' }] },
		{ version: 1, shapes: [], unknown: true },
	]) { assert.throws(() => parseCanvasDocument(JSON.stringify(document)), TypeError); }
});

test('Design hit testing respects paint order, ellipse contours and rotation', () => {
	const rectangle: CanvasShape = { id: 'back', kind: 'rectangle', x: -100, y: -100, width: 200, height: 200, rotation: 0, fill: '#808080' };
	const ellipse: CanvasShape = { ...rectangle, id: 'front', kind: 'ellipse', x: 0, y: 0, width: 100, height: 40, rotation: 90 };
	assert.equal(hitTestCanvasShapes([rectangle, ellipse], { x: 50, y: 60 })?.id, 'front');
	assert.equal(hitTestCanvasShapes([rectangle, ellipse], { x: 68, y: 65 })?.id, 'back');
	assert.equal(hitTestCanvasShapes([ellipse], { x: 0, y: 0 }), undefined);
	assert.equal(hitTestCanvasShapes([{ ...ellipse, kind: 'rectangle' }], { x: 68, y: 65 })?.id, 'front');
});

test('Design text, paths and nested groups round trip and undo as complete edits', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const text = commands.addShape('text', { x: 0, y: 0 }, '中文 <text>\nsecond line');
	const path = commands.addShape('path', { x: 200, y: 100 });
	const original = model.value;
	const group = commands.group(new Set([text, path]))!;
	commands.addShape('ellipse', { x: -50, y: -30 });
	const nested = commands.group(new Set(model.value.shapes.map(shape => shape.id)))!;
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	assert.equal(Object.isFrozen((model.value.shapes[0] as Extract<CanvasShape, { kind: 'group'; }>).children), true);
	commands.ungroup(nested);
	commands.ungroup(group);
	assert.deepEqual(model.value.shapes.slice(0, 2), original.shapes);
	model.undo();
	assert.equal(model.value.shapes[0].kind, 'group');
	model.redo();
	assert.deepEqual(model.value.shapes.slice(0, 2), original.shapes);
});

test('Ungroup preserves child centers, rotation and size after a group transform', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const textId = commands.addShape('text', { x: 0, y: 0 }, 'Hello');
	const pathId = commands.addShape('path', { x: 200, y: 100 });
	const id = commands.group(new Set([textId, pathId]))!;
	const group = model.value.shapes[0] as Extract<CanvasShape, { kind: 'group'; }>;
	commands.updateShape({ ...group, x: 100, y: 200, width: group.width * 2, height: group.height * 2, rotation: 90 });
	commands.ungroup(id);
	const text = model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>;
	const child = group.children[0];
	assert.ok(Math.abs(text.x + text.width / 2 - (100 + group.width - ((child.y + child.height / 2) * 2 - group.height))) < 1e-8);
	assert.ok(Math.abs(text.y + text.height / 2 - (200 + group.height + ((child.x + child.width / 2) * 2 - group.width))) < 1e-8);
	assert.deepEqual([text.width, text.height, text.rotation, text.fontSize], [child.width * 2, child.height * 2, 90, 48]);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Design files reject malformed text, path points, groups and duplicate nested IDs', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const textId = commands.addShape('text', { x: 0, y: 0 });
	const pathId = commands.addShape('path', { x: 200, y: 100 });
	const text = model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>;
	const path = model.value.shapes[1] as Extract<CanvasShape, { kind: 'path'; }>;
	commands.group(new Set([textId, pathId]));
	const group = model.value.shapes[0] as Extract<CanvasShape, { kind: 'group'; }>;
	for (const shape of [
		{ ...text, text: null }, { ...text, fontSize: -1 },
		{ ...path, nodes: [] }, { ...path, strokeWidth: -1 }, { ...path, closed: 'false' },
		{ ...path, nodes: [{ ...path.nodes[0], incoming: { x: Infinity, y: 0 } }, path.nodes[1]] },
		{ ...path, nodes: [{ ...path.nodes[0], mirroring: ['angle'] }, path.nodes[1]] },
		{ ...group, children: [text, text] }, { ...group, height: group.height * 2 },
	]) { assert.throws(() => parseCanvasDocument(JSON.stringify({ version: 1, shapes: [shape] })), TypeError); }
});

test('Open path hit testing follows its cubic curve instead of its rectangular bounds', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	commands.addShape('path', { x: 60, y: 40 });
	const path = model.value.shapes[0];
	assert.equal(hitTestCanvasShapes([path], { x: 60, y: 40 })?.id, path.id);
	assert.equal(hitTestCanvasShapes([path], { x: 60, y: 0 }), undefined);
});

test('Frame children keep local geometry through resizing, grouping and versioned file round trips', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const frameId = commands.addFrame({ x: 500, y: 400 });
	const childId = commands.addShape('rectangle', { x: 500, y: 400 });
	const textId = commands.addShape('text', { x: 600, y: 400 }, '产品');
	const original = flattenCanvasShapes(model.value.shapes).find(shape => shape.id === childId)!;
	const frame = model.value.shapes[0];
	assert.equal(original.x, 260);
	commands.updateGeometry(frame, 'width', 1000);
	assert.deepEqual(flattenCanvasShapes(model.value.shapes).find(shape => shape.id === childId), original);
	const groupId = commands.group(new Set([childId, textId]))!;
	assert.ok(groupId);
	assert.deepEqual(commands.ungroup(groupId), [childId, textId]);
	assert.deepEqual(flattenCanvasShapes(model.value.shapes).find(shape => shape.id === childId), original);
	const content = serializeCanvasDocument(model.value);
	const manifest = JSON.parse(content);
	assert.deepEqual(manifest.artifacts[model.value.artifactId].roots, [frameId]);
	assert.deepEqual(manifest.artifacts[model.value.artifactId].objects[frameId].children, [childId, textId]);
	assert.deepEqual(parseCanvasDocument(content), model.value);
	assert.equal(hitTestCanvasShapes(model.value.shapes, { x: 450, y: 400 })!.id, childId);
});

test('Image uses share immutable media versions while crop edits and deletion undo independently', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const asset: CanvasAsset = { id: generateUuid(), name: 'product.png', versions: [{ id: generateUuid(), sha256: 'a'.repeat(64), path: `assets/${'a'.repeat(64)}`, mediaType: 'image/png', width: 800, height: 600 }] };
	const image: CanvasShape = { id: generateUuid(), kind: 'image', assetId: asset.id, assetVersionId: asset.versions[0].id, crop: { x: 0, y: 0, width: 1, height: 1 }, x: 0, y: 0, width: 400, height: 300, rotation: 0, fill: '#ffffff' };
	commands.insertShape(image, [asset]);
	const second = { ...image, id: generateUuid(), x: 500 };
	commands.insertShape(second);
	commands.updateShape({ ...image, crop: { x: 0.2, y: 0, width: 0.8, height: 1 } });
	assert.deepEqual(model.value.shapes[1], second);
	assert.equal(model.value.assets.length, 1);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	commands.removeShapes(new Set([image.id, second.id]));
	assert.equal(model.value.assets[0].versions[0].id, asset.versions[0].id);
	model.undo();
	assert.equal(model.value.shapes.length, 2);
	model.undo();
	assert.deepEqual(model.value.shapes[0], image);
});

test('Version 2 rejects cycles, duplicate placement, unowned objects and missing or escaping media references', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const frameId = commands.addFrame({ x: 0, y: 0 });
	const childId = commands.addShape('rectangle', { x: 0, y: 0 });
	const source = serializeCanvasDocument(model.value);
	type Manifest = { artifacts: Record<string, { roots: string[]; objects: Record<string, Record<string, unknown>>; }>; };
	for (const mutate of [
		(value: Manifest) => { value.artifacts[model.value.artifactId].objects[frameId].children = [frameId]; },
		(value: Manifest) => { value.artifacts[model.value.artifactId].roots.push(childId); },
		(value: Manifest) => { value.artifacts[model.value.artifactId].objects[frameId].children = []; },
		(value: Manifest) => { Object.assign(value.artifacts[model.value.artifactId].objects[childId], { kind: 'image', assetId: generateUuid(), assetVersionId: generateUuid(), crop: { x: 0, y: 0, width: 1, height: 1 } }); },
	]) {
		const value = JSON.parse(source) as Manifest;
		mutate(value);
		assert.throws(() => parseCanvasDocument(JSON.stringify(value)), TypeError);
	}
	const image: CanvasShape = { id: generateUuid(), kind: 'image', assetId: generateUuid(), assetVersionId: generateUuid(), crop: { x: 0, y: 0, width: 1, height: 1 }, x: 0, y: 0, width: 1, height: 1, rotation: 0, fill: '#ffffff' };
	const asset: CanvasAsset = { id: image.assetId, name: 'image', versions: [{ id: image.assetVersionId, sha256: 'a'.repeat(64), path: '../external.png', mediaType: 'image/png', width: 1, height: 1 }] };
	assert.throws(() => parseCanvasDocument(serializeCanvasDocument(documentFromShapes([image], undefined, [asset]))), TypeError);
	const validAsset = { ...asset, versions: asset.versions.map(version => ({ ...version, path: `assets/${version.sha256}` })) };
	const duplicate = { ...validAsset, id: generateUuid() };
	assert.throws(() => parseCanvasDocument(serializeCanvasDocument(documentFromShapes([image], undefined, [validAsset, duplicate]))), /Invalid design asset version/u);
});

test('Edit tokens change on undo, redo, replacement and Save As while no-op edits retain the token', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const initial = model.version;
	commands.addShape('rectangle', { x: 0, y: 0 });
	const edited = model.version;
	const identity = model.value.documentId;
	assert.notEqual(initial, edited);
	model.applyEdit(model.value.shapes);
	assert.equal(model.version, edited);
	model.undo();
	assert.notEqual(model.version, initial);
	model.redo();
	assert.notEqual(model.version, edited);
	const replacement = model.version;
	model.replace(model.value);
	assert.notEqual(model.version, replacement);
	commands.addShape('ellipse', { x: 0, y: 0 });
	const copyId = generateUuid();
	model.changeIdentity(copyId);
	model.undo();
	assert.equal(model.value.documentId, copyId);
	assert.notEqual(model.value.documentId, identity);
	assert.equal(model.value.shapes.length, 1);
});

test('Rotated frames use the same local coordinates for rendering, input and hit testing', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	commands.addFrame({ x: 500, y: 400 });
	commands.updateGeometry(model.value.shapes[0], 'rotation', 90);
	const id = commands.addShape('rectangle', { x: 500, y: 500 });
	const entry = getCanvasShapeEntries(model.value.shapes).find(entry => entry.shape.id === id)!;
	assert.deepEqual([entry.world.x, entry.world.y, entry.world.rotation], [440, 460, 0]);
	assert.equal(hitTestCanvasShapes(model.value.shapes, { x: 500, y: 500 })!.id, id);
	const animated: CanvasShape = { ...entry.world, id: generateUuid(), motion: { duration: 1000, loop: false, keyframes: [{ offset: 0, x: 440, y: 460, rotation: 0, opacity: 1 }, { offset: 1, x: 480, y: 460, rotation: 45, opacity: 1 }] } };
	commands.insertShape(animated);
	const stored = getCanvasShapeEntries(model.value.shapes).find(entry => entry.shape.id === animated.id)!;
	assert.deepEqual(stored.world.motion, animated.motion);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Ungrouping scaled frames preserves their visible contents and nested text', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const frameId = commands.addFrame({ x: 0, y: 0 });
	const textId = commands.addShape('text', { x: 0, y: 0 }, 'Product');
	const otherId = commands.addShape('rectangle', { x: 1000, y: 0 });
	const groupId = commands.group(new Set([frameId, otherId]))!;
	commands.updateGeometry(model.value.shapes[0], 'width', model.value.shapes[0].width * 2);
	commands.ungroup(groupId);
	const frame = model.value.shapes.find(shape => shape.id === frameId)!;
	assert.equal(frame.kind, 'frame');
	assert.equal(frame.width, 1280);
	const text = flattenCanvasShapes(model.value.shapes).find(shape => shape.id === textId)!;
	assert.equal(text.kind, 'text');
	if (text.kind !== 'text') { throw new Error('Expected text'); }
	assert.equal(text.width, 480);
	assert.equal(text.fontSize, 48);
	assert.equal(text.x, 400);
	model.undo();
	assert.equal(model.value.shapes[0].kind, 'group');
});

function layoutRectangle(x = 0, y = 0, width = 40, height = 20): CanvasShape {
	return { id: generateUuid(), kind: 'rectangle', x, y, width, height, rotation: 0, fill: '#808080' };
}

function layoutFrame(children: readonly CanvasShape[], autoLayout?: CanvasAutoLayout): Extract<CanvasShape, { kind: 'frame'; }> {
	return { id: generateUuid(), kind: 'frame', x: 0, y: 0, width: 300, height: 200, rotation: 0, fill: '#ffffff', clip: true, children, ...(autoLayout ? { autoLayout } : {}) };
}

test('Canvas page links remap duplicated destinations and disappear with deleted frames in the same undo entry', async () => {
	const { frameHref, relativePageHref, resolveCanvasPage } = await import('../../../canvas/common/model/canvasInteractions.js');
	const { canvasObjectLink } = await import('../../../canvas/common/model/canvasInteractions.js');
	using model = new CanvasModel(CanvasWorkspaceId.Slides);
	const target = layoutFrame([]);
	const button = layoutRectangle();
	const label: CanvasShape = {
		...layoutRectangle(), kind: 'text', text: 'Go next', fontSize: 14, textRuns: [
			{ start: 0, end: 2, style: { textLink: frameHref(target.id), fontWeight: 700 } },
			{ start: 3, end: 7, style: { textLink: relativePageHref('next') } },
		],
	};
	const home = layoutFrame([button, label]);
	model.replace(documentFromShapes([home, target], model.value));
	const commands = new DocumentCommands(model);
	commands.setObjectLink(button, frameHref(target.id));
	const [first, second] = commands.duplicate(new Set([home.id, target.id]));
	const clone = model.value.shapes.find(shape => shape.id === first)!;
	assert.ok(clone.kind === 'frame' && clone.children[1].kind === 'text');
	assert.equal(canvasObjectLink(clone.children[0])?.href, frameHref(second));
	assert.equal(clone.children[1].textRuns![0].style.textLink, frameHref(second));
	assert.equal(clone.children[1].textRuns![1].style.textLink, relativePageHref('next'));
	const before = serializeCanvasDocument(model.value);
	commands.removeShapes(new Set([target.id]));
	const original = model.value.shapes[0];
	assert.ok(original.kind === 'frame' && original.children[1].kind === 'text');
	assert.equal(original.children[0].interactions?.length ?? 0, 0);
	assert.deepEqual(original.children[1].textRuns![0].style, { fontWeight: 700 });
	assert.equal(original.children[1].textRuns![1].style.textLink, relativePageHref('next'));
	assert.equal(resolveCanvasPage([home, target], home.id, '#slide-previous'), undefined);
	assert.equal(resolveCanvasPage([home, target], target.id, '#slide-next'), undefined);
	assert.equal(resolveCanvasPage([home, target], target.id, '#slide-first'), home);
	assert.equal(resolveCanvasPage([home, target], home.id, '#slide-last'), target);
	model.undo();
	assert.equal(serializeCanvasDocument(model.value), before);
});

test('Canvas page references reject unknown, ambiguous and executable link targets', async () => {
	const { parseInteractionProperties, defaultInteractionTransition: transition } = await import('../../../canvas/common/model/canvasInteractions.js');
	const { parseCanvasTextStyle } = await import('../../../canvas/common/model/canvasText.js');
	const parse = (step: object) => parseInteractionProperties({ interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ ...step, transition }] }] });
	for (const action of [
		{ action: 'navigate', relative: 'sideways' },
		{ action: 'navigate', relative: 'first', destination: generateUuid() },
		{ action: 'navigate', relative: 'last', url: 'https://example.org/' },
		{ action: 'navigate', destination: '#slide-next' },
		{ action: 'url', relative: 'previous', url: 'https://example.org/' },
	]) assert.throws(() => parse(action));
	for (const href of ['#frame-unknown', '#slide-3', '#slide-next?x', 'javascript:alert(1)', 'ash://artifact/test', 'https://user:pass@example.org']) {
		assert.throws(() => parseCanvasTextStyle({ textLink: href }));
	}
});

const rowLayout: CanvasAutoLayout = { direction: 'horizontal', gap: 10, padding: { top: 5, right: 20, bottom: 15, left: 10 }, align: 'center', justify: 'start', width: 'fixed', height: 'fixed' };

test('Nested fill allocation retains unrelated cards and responds to parent resizes', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const fill = { width: 'fill', height: 'fill' } as const;
	const badge = { ...layoutRectangle(12, 18), layoutPositioning: 'absolute' } as const;
	const tile = { ...layoutRectangle(), sizing: fill };
	const row = { ...layoutFrame([badge, tile], rowLayout), sizing: fill };
	const card = layoutFrame([row], rowLayout);
	const other = layoutFrame([layoutRectangle()], rowLayout);
	model.replace(documentFromShapes([layoutFrame([card, other])]));
	const initial = model.serialized;
	const sibling = model.getShapeEntry(other.id)!.shape;
	const width = model.getShapeEntry(tile.id)!.shape.width;
	commands.updateShape({ ...badge, x: 24 });
	assert.equal(model.getShapeEntry(other.id)!.shape, sibling);
	assert.equal(model.getShapeEntry(badge.id)!.shape.x, 24);
	commands.updateShape({ ...model.getShapeEntry(card.id)!.shape, width: card.width + 80 });
	assert.equal(model.getShapeEntry(tile.id)!.shape.width, width + 80);
	model.undo();
	model.undo();
	assert.equal(model.serialized, initial);
});

test('Design auto layout wraps siblings, reflows edits and round trips one undoable document', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const first = layoutRectangle(10, 30);
	const second = layoutRectangle(90, 80, 60, 30);
	model.replace(documentFromShapes([first, second]));
	const id = commands.addAutoLayout(new Set([first.id, second.id]))!;
	let frame = model.value.shapes[0];
	assert.equal(frame.kind, 'frame');
	if (frame.kind !== 'frame') { return; }
	assert.deepEqual([frame.id, frame.x, frame.y, frame.width, frame.height], [id, 10, 30, 136, 54]);
	assert.deepEqual(frame.children.map(({ x, y, width, height }) => [x, y, width, height]), [[12, 12, 40, 20], [64, 12, 60, 30]]);
	commands.updateGeometry(frame.children[0], 'width', 80);
	frame = model.value.shapes[0] as typeof frame;
	assert.equal(frame.width, 176);
	assert.equal(frame.children[1].x, 104);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	assert.ok(Object.isFrozen(frame.autoLayout!.padding));
	const version = model.version;
	model.applyEdit(model.value.shapes);
	assert.equal(model.version, version, 'resolved layout is idempotent');
	model.undo();
	assert.equal(model.value.shapes[0].width, 136);
	model.undo();
	assert.deepEqual(model.value.shapes, [first, second]);
	model.redo();
	assert.equal(model.value.shapes[0].id, id);
});

test('Design nested auto layout allocates fill space and carries child animation with reflow', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const fixed = layoutRectangle();
	const child: CanvasShape = { ...layoutRectangle(), motion: { duration: 100, loop: false, keyframes: [{ offset: 0, x: 0, y: 0, rotation: 0, opacity: 1 }, { offset: 1, x: 20, y: 10, rotation: 0, opacity: 1 }] } };
	const nested = { ...layoutFrame([child], { ...rowLayout, width: 'hug', height: 'hug' }), sizing: { width: 'fill', height: 'fill' } } as const;
	const frame = layoutFrame([fixed, nested], rowLayout);
	model.applyEdit([frame]);
	let resolved = model.value.shapes[0] as typeof frame;
	assert.deepEqual(resolved.children.map(({ x, y, width, height }) => [x, y, width, height]), [[10, 85, 40, 20], [60, 5, 220, 180]]);
	let inner = resolved.children[1] as typeof frame;
	assert.deepEqual(inner.children[0].motion!.keyframes.map(({ x, y }) => [x, y]), [[10, 75], [30, 85]]);
	commands.updateGeometry(resolved, 'width', 400);
	resolved = model.value.shapes[0] as typeof frame;
	assert.equal(resolved.children[1].width, 320);
	inner = resolved.children[1] as typeof frame;
	assert.equal(inner.children[0].motion!.keyframes[1].x, 30, 'reflow never accumulates animation offsets');
	const serialized = serializeCanvasDocument(model.value);
	model.applyEdit(model.value.shapes);
	assert.equal(serializeCanvasDocument(model.value), serialized);
});

test('Design vertical hugging frames propagate nested content edits and distribute free space', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const child = layoutRectangle();
	const inner = layoutFrame([child], { ...rowLayout, width: 'hug', height: 'hug' });
	const outer = layoutFrame([inner, layoutRectangle()], { ...rowLayout, direction: 'vertical', width: 'hug', height: 'hug' });
	model.applyEdit([outer]);
	let resolved = model.value.shapes[0] as typeof outer;
	assert.deepEqual([resolved.width, resolved.height], [100, 90]);
	commands.updateGeometry((resolved.children[0] as typeof inner).children[0], 'height', 60);
	resolved = model.value.shapes[0] as typeof outer;
	assert.equal(resolved.height, 130);
	assert.equal(resolved.children[1].y, 95);
	commands.updateShape({ ...resolved, height: 200, autoLayout: { ...resolved.autoLayout!, height: 'fixed', justify: 'space-between' } });
	resolved = model.value.shapes[0] as typeof outer;
	assert.equal(resolved.children[1].y, 165);
	commands.removeShapes(new Set([child.id]));
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Design frame constraints resize nested contents in local coordinates and undo atomically', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const children = (['start', 'center', 'end', 'stretch', 'scale'] as const).map(mode => ({ ...layoutRectangle(30, 40, 60, 50), constraints: { horizontal: mode, vertical: mode } }));
	const inner = { ...layoutFrame([{ ...layoutRectangle(10, 10), constraints: { horizontal: 'end', vertical: 'end' } }]), width: 100, height: 100, constraints: { horizontal: 'stretch', vertical: 'stretch' } } as const;
	const frame = { ...layoutFrame([...children, inner]), rotation: 90 };
	model.replace(documentFromShapes([frame]));
	commands.updateShape({ ...frame, width: 600, height: 400 });
	const resized = model.value.shapes[0] as typeof frame;
	assert.deepEqual(resized.children.slice(0, 5).map(({ x, y, width, height }) => [x, y, width, height]), [[30, 40, 60, 50], [180, 140, 60, 50], [330, 240, 60, 50], [30, 40, 360, 250], [60, 80, 120, 100]]);
	const resizedInner = resized.children[5] as typeof inner;
	assert.deepEqual([resizedInner.width, resizedInner.height, resizedInner.children[0].x, resizedInner.children[0].y], [400, 300, 310, 210]);
	model.undo();
	assert.deepEqual(model.value.shapes, [frame]);
	model.redo();
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Design alignment uses rotated bounds, distributes equal gaps and respects sibling ownership', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const shapes = [layoutRectangle(0, 30, 20, 20), layoutRectangle(50, 70, 40, 20), layoutRectangle(130, 10, 30, 20)];
	model.replace(documentFromShapes(shapes));
	const ids = new Set(shapes.map(shape => shape.id));
	commands.distribute(ids, 'horizontal');
	assert.deepEqual(model.value.shapes.map(shape => shape.x), [0, 55, 130]);
	commands.align(ids, 'vertical', 'end');
	assert.deepEqual(model.value.shapes.map(shape => shape.y), [70, 70, 70]);
	const child = { ...layoutRectangle(50, 40, 40, 20), rotation: 90 };
	const frame = layoutFrame([child]);
	model.replace(documentFromShapes([frame, shapes[0]]));
	commands.align(new Set([child.id]), 'horizontal', 'start');
	assert.equal((model.value.shapes[0] as typeof frame).children[0].x, -10);
	const version = model.version;
	commands.align(new Set([child.id, shapes[0].id]), 'vertical', 'center');
	assert.equal(model.version, version, 'cross-parent selections do not mutate geometry');
});

test('Design duplicates complete subtrees once and reorders stable selections without reversing them', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const child = layoutRectangle();
	const frame = { ...layoutFrame([child]), name: 'Card' };
	const a = layoutRectangle(); const b = layoutRectangle(); const c = layoutRectangle();
	model.replace(documentFromShapes([a, b, frame, c]));
	const copies = commands.duplicate(new Set([frame.id, child.id]));
	assert.equal(copies.length, 1);
	const copy = model.value.shapes[3] as typeof frame;
	assert.deepEqual([copy.name, copy.x, copy.y, copy.children[0].x], ['Card', 20, 20, 0]);
	assert.notEqual(copy.id, frame.id);
	assert.notEqual(copy.children[0].id, child.id);
	assert.equal(new Set(flattenCanvasShapes(model.value.shapes).map(shape => shape.id)).size, 7);
	model.undo();
	commands.reorder(new Set([a.id, frame.id]), 'front');
	assert.deepEqual(model.value.shapes.map(shape => shape.id), [b.id, c.id, a.id, frame.id]);
	commands.reorder(new Set([a.id, frame.id]), 'backward');
	assert.deepEqual(model.value.shapes.map(shape => shape.id), [b.id, a.id, frame.id, c.id]);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Design files reject malformed layout, sizing and constraints at the persistence boundary', () => {
	const frame = layoutFrame([layoutRectangle()], rowLayout);
	const document = documentFromShapes([frame]);
	for (const override of [
		{ autoLayout: { ...rowLayout, gap: -1 } }, { autoLayout: { ...rowLayout, padding: { ...rowLayout.padding, left: null } } },
		{ autoLayout: { ...rowLayout, padding: { ...rowLayout.padding, extra: 2 } } }, { autoLayout: { ...rowLayout, width: 'fill' } },
		{ autoLayout: { ...rowLayout, direction: 'diagonal' } }, { autoLayout: { ...rowLayout, justify: 'invalid' } },
		{ autoLayout: { ...rowLayout, direction: ['horizontal'] } }, { sizing: { width: ['fixed'], height: 'fixed' } }, { constraints: { horizontal: ['end'], vertical: 'start' } },
		{ sizing: { width: 'stretch', height: 'fixed' } }, { constraints: { horizontal: 'center' } }, { name: 42 },
	]) {
		const serialized = JSON.parse(serializeCanvasDocument(document));
		Object.assign(serialized.artifacts[document.artifactId].objects[frame.id], override);
		assert.throws(() => parseCanvasDocument(JSON.stringify(serialized)), TypeError);
	}
});

test('Design wrap breaks horizontal rows and vertical columns in layer order and hugs the result', () => {
	for (const horizontal of [true, false]) {
		using model = new CanvasModel();
		const children = [20, 30, 40].map(size => layoutRectangle(0, 0, horizontal ? 100 : size, horizontal ? size : 100));
		const layout: CanvasAutoLayout = { ...rowLayout, direction: horizontal ? 'horizontal' : 'vertical', wrap: true, crossGap: 7, padding: { top: 10, right: 10, bottom: 10, left: 10 }, align: 'start', width: horizontal ? 'fixed' : 'hug', height: horizontal ? 'hug' : 'fixed' };
		const frame = { ...layoutFrame(children, layout), width: 240, height: 240 };
		model.applyEdit([frame]);
		let resolved = model.value.shapes[0] as typeof frame;
		assert.deepEqual([resolved.width, resolved.height], horizontal ? [240, 97] : [97, 240]);
		assert.deepEqual(resolved.children.map(child => horizontal ? [child.x, child.y] : [child.y, child.x]), [[10, 10], [120, 10], [10, 47]]);
		new DocumentCommands(model).updateGeometry(resolved, horizontal ? 'width' : 'height', 130);
		resolved = model.value.shapes[0] as typeof frame;
		assert.equal(resolved[horizontal ? 'height' : 'width'], 124);
		assert.deepEqual(resolved.children.map(child => horizontal ? [child.x, child.y] : [child.y, child.x]), [[10, 10], [10, 37], [10, 74]]);
		const version = model.version;
		model.applyEdit(model.value.shapes);
		assert.equal(model.version, version, 'line breaks do not depend on previous positions');
	}
});

test('Design size limits clamp fixed and hugging dimensions, including max-driven wrapping', () => {
	using model = new CanvasModel();
	const layout: CanvasAutoLayout = { ...rowLayout, wrap: true, crossGap: 8, padding: { top: 10, right: 10, bottom: 10, left: 10 }, align: 'start', width: 'hug', height: 'hug' };
	model.applyEdit([{ ...layoutFrame(Array.from({ length: 3 }, () => layoutRectangle(0, 0, 80, 20)), layout), sizeLimits: { minWidth: 100, maxWidth: 200, minHeight: 80 } }]);
	let frame = model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	assert.deepEqual([frame.width, frame.height, frame.children[2].y], [200, 80, 38]);
	const commands = new DocumentCommands(model);
	commands.updateGeometry(frame, 'width', 500);
	frame = model.value.shapes[0] as typeof frame;
	assert.equal(frame.width, 200);
	assert.equal(frame.autoLayout?.width, 'fixed');
	commands.updateGeometry(frame, 'width', 30);
	frame = model.value.shapes[0] as typeof frame;
	assert.equal(frame.width, 100);
	assert.equal(frame.height, 96);
	model.undo(); assert.equal(model.value.shapes[0].width, 200);
	model.redo(); assert.equal(model.value.shapes[0].width, 100);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	assert.ok(Object.isFrozen(frame.sizeLimits));
});

test('Design fill redistributes bounded shares and preserves minimum sizes when space runs out', () => {
	using model = new CanvasModel();
	const layout: CanvasAutoLayout = { ...rowLayout, gap: 0, padding: { top: 0, right: 0, bottom: 0, left: 0 } };
	const children: CanvasShape[] = [{ minWidth: 150 }, { maxWidth: 40 }, {}].map(sizeLimits => ({ ...layoutRectangle(), sizing: { width: 'fill', height: 'fixed' }, sizeLimits }));
	model.applyEdit([layoutFrame(children, layout)]);
	let frame = model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	assert.deepEqual(frame.children.map(child => child.width), [150, 40, 110]);
	new DocumentCommands(model).updateGeometry(frame, 'width', 100);
	frame = model.value.shapes[0] as typeof frame;
	assert.deepEqual(frame.children.map(child => child.width), [150, 0.001, 0.001]);
	new DocumentCommands(model).updateGeometry(frame, 'width', 600);
	frame = model.value.shapes[0] as typeof frame;
	assert.deepEqual(frame.children.map(child => child.width), [280, 40, 280]);
});

test('Design wrapping fill children use minimum dimensions for stable line breaking', () => {
	using model = new CanvasModel();
	const children: CanvasShape[] = Array.from({ length: 3 }, () => ({ ...layoutRectangle(), sizing: { width: 'fill', height: 'fixed' }, sizeLimits: { minWidth: 80 } }));
	const layout: CanvasAutoLayout = { ...rowLayout, wrap: true, align: 'start', padding: { top: 0, right: 0, bottom: 0, left: 0 }, height: 'hug' };
	model.applyEdit([{ ...layoutFrame(children, layout), width: 250 }]);
	let frame = model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	assert.deepEqual(frame.children.map(child => [child.x, child.y, child.width]), [[0, 0, 120], [130, 0, 120], [0, 30, 250]]);
	const version = model.version;
	model.applyEdit(model.value.shapes);
	assert.equal(model.version, version);
	new DocumentCommands(model).updateGeometry(frame, 'width', 500);
	frame = model.value.shapes[0] as typeof frame;
	assert.deepEqual(frame.children.map(child => [child.y, child.width]), [[0, 160], [0, 160], [0, 160]]);
});

test('Design nested wrap remeasures hug height after receiving a fill width', () => {
	using model = new CanvasModel();
	const inner: CanvasShape = { ...layoutFrame(Array.from({ length: 3 }, () => layoutRectangle(0, 0, 80, 20)), { ...rowLayout, wrap: true, height: 'hug', align: 'start', padding: { top: 0, right: 0, bottom: 0, left: 0 } }), sizing: { width: 'fill', height: 'fixed' } };
	const outer = { ...layoutFrame([inner], { ...rowLayout, height: 'hug', align: 'start', padding: { top: 0, right: 0, bottom: 0, left: 0 } }), width: 170 };
	model.applyEdit([outer]);
	let resolved = model.value.shapes[0] as typeof outer;
	assert.deepEqual([resolved.width, resolved.height, resolved.children[0].height], [170, 50, 50]);
	new DocumentCommands(model).updateGeometry(resolved, 'width', 260);
	resolved = model.value.shapes[0] as typeof outer;
	assert.deepEqual([resolved.height, resolved.children[0].height], [20, 20]);
});

const gridLayout: CanvasAutoLayout = { ...rowLayout, direction: 'grid', gap: 10, crossGap: 8, padding: { top: 10, right: 10, bottom: 10, left: 10 }, grid: { columns: [{ sizing: 'fill', value: 1 }, { sizing: 'fill', value: 2 }], rows: [{ sizing: 'fill', value: 1 }], autoRows: true, positioning: 'auto' } };

test('Design grid allocates fractional tracks, automatic rows and spans without overlapping cells', () => {
	using model = new CanvasModel();
	const children: CanvasShape[] = Array.from({ length: 4 }, (_, index) => ({ ...layoutRectangle(), sizing: { width: 'fill', height: 'fill' }, ...(index === 1 ? { gridCell: { columnSpan: 2 } } : {}) }));
	model.applyEdit([{ ...layoutFrame(children, gridLayout), width: 330, height: 216 }]);
	let frame = model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	assert.deepEqual(frame.children.map(child => [child.x, child.y, child.width, child.height]), [[10, 10, 100, 60], [10, 78, 310, 60], [10, 146, 100, 60], [120, 146, 200, 60]]);
	const commands = new DocumentCommands(model);
	commands.removeShapes(new Set([children[1].id]));
	frame = model.value.shapes[0] as typeof frame;
	assert.deepEqual(frame.children.map(child => [child.x, child.y, child.height]), [[10, 10, 94], [120, 10, 94], [10, 112, 94]]);
	commands.removeShapes(new Set([children[3].id]));
	frame = model.value.shapes[0] as typeof frame;
	assert.equal(frame.children[0].height, 196);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	assert.ok(Object.isFrozen(frame.autoLayout!.grid!.columns[0]));
	const version = model.version; model.applyEdit(model.value.shapes); assert.equal(model.version, version);
});

test('Design grid combines fixed, hug and fill tracks and aligns bounded children inside their cells', () => {
	using model = new CanvasModel();
	const children: CanvasShape[] = [layoutRectangle(0, 0, 20, 30), layoutRectangle(0, 0, 60, 20), { ...layoutRectangle(), sizing: { width: 'fill', height: 'fill' }, sizeLimits: { maxWidth: 50, maxHeight: 40 }, gridCell: { horizontal: 'end', vertical: 'center' } }];
	const layout: CanvasAutoLayout = { ...gridLayout, grid: { ...gridLayout.grid!, columns: [{ sizing: 'fixed', value: 60 }, { sizing: 'hug' }, { sizing: 'fill', value: 1 }] } };
	model.applyEdit([layoutFrame(children, layout)]);
	const frame = model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	assert.deepEqual(frame.children.map(child => [child.x, child.y, child.width, child.height]), [[10, 10, 20, 30], [80, 10, 60, 20], [240, 80, 50, 40]]);
	const commands = new DocumentCommands(model);
	commands.align(new Set([children[0].id, children[1].id]), 'horizontal', 'center');
	const aligned = model.value.shapes[0] as typeof frame;
	assert.deepEqual(aligned.children.slice(0, 2).map(child => child.x), [30, 80]);
	assert.equal(model.selectionPlan(new Set(children.map(child => child.id))).distribute, false);
});

test('Design manual grid preserves empty cells and resolves collisions while growing rows', () => {
	using model = new CanvasModel();
	const layout: CanvasAutoLayout = { ...gridLayout, grid: { ...gridLayout.grid!, positioning: 'manual', autoRows: false, rows: [{ sizing: 'fixed', value: 40 }] } };
	const children: CanvasShape[] = [
		{ ...layoutRectangle(), gridCell: { row: 2, column: 2, rowSpan: 2 } },
		{ ...layoutRectangle(), gridCell: { row: 2, column: 2 } },
		{ ...layoutRectangle(), gridCell: { row: 1, column: 1 } },
	];
	model.applyEdit([{ ...layoutFrame(children, layout), height: 232 }]);
	const frame = model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	assert.deepEqual(frame.children.map(child => [child.x, child.y]), [[110, 58], [10, 144], [10, 10]]);
	new DocumentCommands(model).removeShapes(new Set([children[2].id]));
	assert.equal((model.value.shapes[0] as typeof frame).children[0].y, 58);
});

test('Design persistence rejects malformed grid, wrapping and dimension bounds', () => {
	const frame = layoutFrame([layoutRectangle()], gridLayout);
	const document = documentFromShapes([frame]);
	for (const properties of [
		{ sizeLimits: { minWidth: -1 } }, { sizeLimits: { maxWidth: 0 } }, { sizeLimits: { minWidth: 100, maxWidth: 50 } }, { sizeLimits: { maxHeight: '100' } }, { sizeLimits: { extra: 1 } },
		{ gridCell: { rowSpan: 0 } }, { gridCell: { column: 1.5 } }, { gridCell: { columnSpan: 1001 } }, { gridCell: { horizontal: ['end'] } },
		{ autoLayout: { ...gridLayout, grid: undefined } }, { autoLayout: { ...gridLayout, wrap: true } }, { autoLayout: { ...rowLayout, wrap: 'yes' } }, { autoLayout: { ...rowLayout, crossGap: -1 } },
		{ autoLayout: { ...gridLayout, grid: { ...gridLayout.grid, columns: [] } } },
		{ autoLayout: { ...gridLayout, grid: { ...gridLayout.grid, rows: [{ sizing: 'fill', value: 0 }] } } },
		{ autoLayout: { ...gridLayout, grid: { ...gridLayout.grid, rows: [{ sizing: 'hug', value: 2 }] } } },
		{ autoLayout: { ...gridLayout, grid: { ...gridLayout.grid, positioning: ['auto'] } } },
	]) {
		const file = JSON.parse(serializeCanvasDocument(document));
		Object.assign(file.artifacts[document.artifactId].objects[frame.id], properties);
		assert.throws(() => parseCanvasDocument(JSON.stringify(file)), TypeError);
	}
});


test('Design creation date survives edits, serialization and undo while legacy documents keep an unknown date', () => {
	using model = new CanvasModel();
	const createdAt = model.value.createdAt;
	assert.equal(typeof createdAt, 'number');
	new DocumentCommands(model).addShape('rectangle', { x: 0, y: 0 });
	model.undo();
	model.redo();
	const serialized = serializeCanvasDocument(model.value);
	assert.equal(parseCanvasDocument(serialized).createdAt, createdAt);
	const legacy = JSON.parse(serialized);
	delete legacy.createdAt;
	assert.equal(parseCanvasDocument(JSON.stringify(legacy)).createdAt, undefined);
	for (const invalid of [-1, 'today', null]) {
		assert.throws(() => parseCanvasDocument(JSON.stringify({ ...legacy, createdAt: invalid })));
	}
});

test('Pane selection snapshots stay stable across toggles, rotated marquee and reset', () => {
	using model = new CanvasModel();
	using selection = new CanvasSelection(model);
	const ids = [generateUuid(), generateUuid()];
	selection.set([ids[0], ids[0], ids[1]]);
	const snapshot = selection.ids;
	selection.toggle(ids[0]);
	assert.deepEqual([...snapshot], ids);
	assert.deepEqual([...selection.ids], [ids[1]]);
	selection.selectNode(0, 1);
	const capture = selection.capture();
	selection.marquee({ x: 0, y: 0, width: 100, height: 20, rotation: 90 },
		[{ x: 0, y: .5 }, { x: 1, y: .5 }], { x: 45, y: -45, width: 10, height: 10 });
	assert.deepEqual([...selection.nodeIndices], [0]);
	assert.equal(capture(), false);
	selection.selectWidth(ids[1]);
	selection.set([]);
	assert.equal(selection.widthPointIds.size, 0);
	assert.equal(selection.editingHandles, false);
});

test('Scene selection reuses world frames until the selection or preview changes', () => {
	using scene = new WasmCanvasScene();
	const child: CanvasShape = { kind: 'rectangle', id: generateUuid(), x: 2, y: 3, width: 12, height: 20, rotation: 0, fill: '#aa0000' };
	const frame: CanvasShape = { ...child, kind: 'frame', id: generateUuid(), x: 100, locked: true, clip: true, children: [child] };
	const shapes = [frame];
	const ids = new Set([child.id]);
	scene.update(shapes, 'a');
	const first = scene.selection(ids);
	assert.equal(first.worlds[0].x, 102);
	assert.equal(first.blockedByAncestor, true);
	assert.equal(first.locked, false);
	scene.update(shapes, 'a');
	scene.commentEntries(frame.id);
	assert.equal(scene.selection(ids), first);
	scene.update([{ ...frame, x: 200, locked: false }], 'a');
	const preview = scene.selection(ids);
	assert.equal(preview.worlds[0].x, 202);
	assert.equal(preview.blockedByAncestor, false);
	assert.equal(scene.selection(new Set([child.id, frame.id])).blockedByAncestor, true);
	assert.equal(scene.selection(new Set()).entries.length, 0);
});

test('A snapped preview expires on cancellation and a new press reads the current origin', () => {
	using scene = new WasmCanvasScene();
	const shape: CanvasShape = { kind: 'ellipse', id: generateUuid(), x: 4, y: 7, width: 12, height: 20, rotation: 0, fill: '#aa0000' };
	const delta = { x: 3, y: -5 };
	scene.update([shape], 'a');
	assert.ok(scene.beginDrag('a', [shape]));
	const first = scene.preview('a', [shape], delta)!;
	assert.equal(first[0].x, 7);
	first.pop();
	assert.equal(scene.preview('a', [shape], delta)![0].y, 2);
	assert.equal(scene.preview('a', [shape], { ...delta, x: 6 })![0].x, 10);
	scene.cancelDrag();
	assert.equal(scene.preview('a', [shape], delta), undefined);
	const next = { ...shape, x: 8 };
	scene.update([next], 'b');
	assert.ok(scene.beginDrag('b', [next]));
	assert.equal(scene.preview('a', [next], delta), undefined);
	assert.equal(scene.preview('b', [next], delta)![0].x, 11);
	assert.ok(scene.endDrag('b'));
});
