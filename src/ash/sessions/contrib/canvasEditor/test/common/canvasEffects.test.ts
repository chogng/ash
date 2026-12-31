import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { DocumentCommands } from '../../common/commands/documentCommands.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { canAddCanvasEffect, createCanvasEffect, canvasEffectPadding, canvasEffects, supportsCanvasShadowSpread, type CanvasEffect } from '../../common/model/canvasEffects.js';
import { createCanvasPaint } from '../../common/model/canvasPaint.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../common/model/canvasShapes.js';

function parseCanvasEffects(effects: unknown) {
	return parseCanvasDocument(JSON.stringify({ version: 1, shapes: [{ ...rectangle(), effects }] })).shapes[0].effects;
}

const rectangle = (): CanvasShape => ({ id: generateUuid(), kind: 'rectangle', x: 0, y: 0, width: 200, height: 100, rotation: 0, fill: '#3366ff' });
const progressive = { startBlur: 32, start: { x: -.25, y: .1 }, end: { x: 1.25, y: .9 } };
const stack = (): readonly CanvasEffect[] => [
	createCanvasEffect('inner-shadow'), createCanvasEffect('drop-shadow'),
	{ id: generateUuid(), type: 'layer-blur', blur: 4, progressive },
	{ id: generateUuid(), type: 'background-blur', blur: 24, progressive: { ...progressive, startBlur: 0 } }
];

test('Progressive blur validates both endpoints, preserves reversed ranges and expands bounds for the larger radius', () => {
	const blur = { id: generateUuid(), type: 'layer-blur' as const, blur: 4, progressive };
	assert.deepEqual(parseCanvasEffects([blur]), [blur]);
	assert.equal(canvasEffectPadding({ ...rectangle(), effects: [blur] }), 64);
	const coincident = { ...blur, progressive: { ...progressive, start: progressive.end } };
	assert.deepEqual(parseCanvasEffects([coincident]), [coincident]);
	for (const invalid of [
		null, {}, { ...progressive, startBlur: -1 }, { ...progressive, startBlur: Infinity },
		{ ...progressive, start: { x: 0 } }, { ...progressive, end: { x: NaN, y: 0 } },
		{ ...progressive, end: { x: 0, y: 0, z: 1 } }, { ...progressive, unexpected: true }
	]) { assert.throws(() => parseCanvasEffects([{ ...blur, progressive: invalid }]), /Invalid design effect/u); }
	assert.throws(() => parseCanvasEffects([{ ...createCanvasEffect('drop-shadow'), progressive }]), /Invalid design effect/u);
	using model = new CanvasModel();
	model.replace(documentFromShapes([{ ...rectangle(), effects: [blur] }]));
	const saved = canvasEffects(model.value.shapes[0])[0];
	assert.ok('progressive' in saved && Object.isFrozen(saved.progressive?.start));
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Effect stacks retain order, visibility, immutable history and legacy shadow compatibility', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const shape = { ...rectangle(), effects: { x: -4, y: 8, blur: 12, color: '#12345680' } };
	model.replace(documentFromShapes([shape]));
	assert.equal(canvasEffects(shape)[0].type, 'drop-shadow');
	assert.equal((canvasEffects(shape)[0] as Extract<CanvasEffect, { type: 'drop-shadow' | 'inner-shadow'; }>).showBehind, true);
	commands.updateShape({ ...shape, effects: stack().map((effect, index) => ({ ...effect, visible: index !== 2 })) });
	assert.ok(Array.isArray(model.value.shapes[0].effects));
	assert.ok(Object.isFrozen(model.value.shapes[0].effects));
	assert.ok(Object.isFrozen(canvasEffects(model.value.shapes[0])[0]));
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	model.undo(); assert.deepEqual(model.value.shapes[0].effects, shape.effects);
	model.redo(); assert.equal(canvasEffects(model.value.shapes[0]).length, 4);
	commands.updateShape({ ...model.value.shapes[0], effects: [] });
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes[0].effects, []);
});

test('Effect persistence rejects duplicate identities, invalid fields and counts beyond Figma limits', () => {
	const drop = createCanvasEffect('drop-shadow'), blur = createCanvasEffect('layer-blur');
	for (const value of [
		[drop, drop], [{ ...drop, id: 'bad' }], [{ ...drop, blur: -1 }], [{ ...drop, x: Infinity }], [{ ...drop, visible: 'yes' }],
		[{ ...drop, color: 'url(https://example.com)' }], [{ ...drop, blendMode: 'pass-through' }], [{ ...drop, showBehind: 1 }], [{ ...drop, spread: NaN }],
		[{ ...blur, x: 0 }], [{ ...drop, type: 'inner-shadow', showBehind: true }], [{ ...blur, type: 'unknown' }], [{ ...blur, blur: '4' }],
		[blur, { ...blur, id: generateUuid() }], Array.from({ length: 9 }, () => createCanvasEffect('inner-shadow')),
	]) { assert.throws(() => parseCanvasEffects(value), /Invalid design effect/u); }
	const maximum = [...Array.from({ length: 8 }, () => createCanvasEffect('drop-shadow')), ...Array.from({ length: 8 }, () => createCanvasEffect('inner-shadow')), blur, createCanvasEffect('background-blur')];
	assert.deepEqual(parseCanvasEffects(maximum), maximum);
	assert.equal(canAddCanvasEffect(maximum, 'drop-shadow'), false);
	assert.equal(canAddCanvasEffect(maximum, 'background-blur'), false);
	assert.deepEqual(parseCanvasEffects([{ ...drop, x: -20, spread: -12 }]), [{ ...drop, x: -20, spread: -12 }]);
	assert.throws(() => parseCanvasDocument(JSON.stringify({ version: 1, shapes: [{ ...rectangle(), effects: [{ ...blur, blur: -1 }] }] })));
});

test('Spread follows geometry and clipped-frame fill coverage without discarding unsupported values', () => {
	const shape = rectangle();
	const frame: CanvasShape = { ...shape, kind: 'frame', children: [], clip: true };
	assert.equal(supportsCanvasShadowSpread(shape), true);
	assert.equal(supportsCanvasShadowSpread({ ...shape, kind: 'ellipse' }), true);
	assert.equal(supportsCanvasShadowSpread(frame), true);
	assert.equal(supportsCanvasShadowSpread({ ...frame, clip: false }), false);
	assert.equal(supportsCanvasShadowSpread({ ...frame, fills: [] }), false);
	assert.equal(supportsCanvasShadowSpread({ ...frame, fills: [{ ...createCanvasPaint('solid'), opacity: .009 }] }), false);
	assert.equal(supportsCanvasShadowSpread({ ...frame, fills: [{ ...createCanvasPaint('solid'), visible: false }] }), false);
	assert.equal(supportsCanvasShadowSpread({ ...frame, fills: [createCanvasPaint('solid', '#ffffff00')] }), false);
	assert.equal(supportsCanvasShadowSpread({ ...frame, fills: [{ ...createCanvasPaint('solid'), opacity: .01 }] }), true);
	assert.equal(supportsCanvasShadowSpread({ ...shape, kind: 'text', text: 'Shadow', fontSize: 20 }), false);
});

test('Effect bounds include shadow offsets, layer blur and scaled nested content but respect clipping', () => {
	const drop = { ...createCanvasEffect('drop-shadow'), x: -20, y: 5, spread: 10, blur: 8 } as CanvasEffect;
	const child = { ...rectangle(), effects: [drop, { ...createCanvasEffect('layer-blur'), blur: 5 }] };
	assert.equal(canvasEffectPadding(child), 56);
	assert.equal(canvasEffectPadding({ ...child, effects: [{ ...drop, visible: false }] }), 0);
	const frame: CanvasShape = { ...rectangle(), kind: 'frame', children: [child], clip: true };
	assert.equal(canvasEffectPadding(frame), 0);
	assert.equal(canvasEffectPadding({ ...frame, clip: false }), 56);
	assert.equal(canvasEffectPadding({ ...rectangle(), kind: 'group', children: [child], contentWidth: 100, contentHeight: 50 }), 112);
});

test('Effect styles publish complete stacks, update library instances and retain local overrides', () => {
	using source = new CanvasModel();
	const author = new DocumentCommands(source), shape = { ...rectangle(), effects: stack() };
	const main: CanvasShape = { ...rectangle(), kind: 'frame', clip: false, children: [shape], component: { kind: 'main' } };
	source.applyEdit([main]);
	const find = (model: CanvasModel, id: string) => flattenCanvasShapes(model.value.shapes).find(shape => shape.id === id)!;
	const style = author.resources.createStyle(find(source, shape.id), 'effect', 'Glass');
	using consumer = new CanvasModel();
	const commands = new DocumentCommands(consumer);
	const publish = (version: string) => commands.resources.acceptLibrary({ id: source.value.documentId, name: 'Effects', uri: 'file:///effects.ash-design-library', version: version.repeat(64), enabled: true, document: source.value });
	publish('a');
	const instance = commands.components.createInstance(main.id)!;
	const child = (find(consumer, instance) as Extract<CanvasShape, { kind: 'frame'; }>).children[0];
	assert.deepEqual(child.effects, shape.effects);
	author.resources.updateStyle(style, { ...shape, effects: [createCanvasEffect('layer-blur')] });
	publish('b');
	assert.equal(canvasEffects(find(consumer, child.id))[0].type, 'layer-blur');
	commands.updateShape({ ...find(consumer, child.id), effects: [createCanvasEffect('inner-shadow')] });
	author.resources.updateStyle(style, { ...shape, effects: [createCanvasEffect('background-blur')] });
	publish('c');
	assert.equal(canvasEffects(find(consumer, child.id))[0].type, 'inner-shadow');
	commands.components.reset(child.id);
	assert.equal(canvasEffects(find(consumer, child.id))[0].type, 'background-blur');
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(consumer.value)), consumer.value);
});
