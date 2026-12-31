import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { DocumentCommands } from '../../common/commands/documentCommands.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { addCanvasGradientStop, maxGradientStops, moveCanvasGradientHandle, moveCanvasGradientStop, createCanvasPaint, canvasGradientPosition, canvasPaints, sampleCanvasPaint, withCanvasPaintColor, type CanvasPaint } from '../../common/model/canvasPaint.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../common/model/canvasShapes.js';

function parseCanvasPaints(fills: unknown) {
	return parseCanvasDocument(JSON.stringify({ version: 1, shapes: [{ ...rectangle(), fills }] })).shapes[0].fills;
}

const rectangle = (): CanvasShape => ({ id: generateUuid(), kind: 'rectangle', x: 0, y: 0, width: 200, height: 100, rotation: 0, fill: '#3366ff' });
const gradient = (type: Exclude<CanvasPaint['type'], 'solid'> = 'linear') => createCanvasPaint(type, '#ff0000') as Exclude<CanvasPaint, {
	type: 'solid';
}>;
test('Paint stacks preserve order, empty fills, immutable history and legacy single-color files', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model), source = rectangle();
	model.replace(documentFromShapes([source]));
	assert.equal(canvasPaints(source)[0].type, 'solid');
	assert.equal(withCanvasPaintColor(source, undefined, undefined, '#112233').fill, '#112233');
	const fills: CanvasPaint[] = [{ ...gradient(), opacity: .4, blendMode: 'multiply' }, { ...createCanvasPaint('solid'), visible: false }];
	commands.updateShape({ ...source, fills, blendMode: 'normal' });
	const painted = model.value.shapes[0];
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	assert.ok(Object.isFrozen(painted.fills));
	assert.ok(Object.isFrozen((painted.fills![0] as ReturnType<typeof gradient>).stops[0]));
	assert.ok(Object.isFrozen((painted.fills![0] as ReturnType<typeof gradient>).handles[0]));
	model.undo();
	assert.deepEqual(model.value.shapes[0], source);
	model.redo();
	assert.deepEqual(model.value.shapes[0], painted);
	commands.updateShape({ ...painted, fills: [] });
	assert.deepEqual(canvasPaints(model.value.shapes[0]), []);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes[0].fills, []);
});
test('Gradient coordinates use the full affine axes for linear, elliptical, clockwise angular and diamond fills', () => {
	const handles = [{ x: .2, y: .3 }, { x: .6, y: .5 }, { x: .1, y: .8 }] as const;
	const p = { x: .2 + .4 * .3 - .1 * .4, y: .3 + .2 * .3 + .5 * .4 };
	for (const [type, expected] of [['linear', .3], ['radial', .5], ['diamond', .7], ['angular', Math.atan2(.4, .3) / (2 * Math.PI)]] as const) {
		assert.ok(Math.abs(canvasGradientPosition({ ...gradient(type), handles }, p) - expected) < 1e-10);
	}
	assert.equal(canvasGradientPosition(gradient('angular'), { x: .5, y: 1 }), .25);
	assert.equal(canvasGradientPosition(gradient('angular'), { x: .5, y: 0 }), .75);
});
test('Dragging an origin translates its axes while numeric edits leave the other handles fixed', () => {
	const paint = gradient(), target = { x: .25, y: .75 };
	const moved = moveCanvasGradientHandle(paint, 0, target, true)!;
	assert.deepEqual(moved.handles, [target, { x: 1.25, y: .75 }, { x: .25, y: 1.75 }]);
	const edited = moveCanvasGradientHandle(paint, 0, target)!;
	assert.deepEqual(edited.handles, [target, { x: 1, y: .5 }, { x: 0, y: 1.5 }]);
	assert.deepEqual(paint.handles[0], { x: 0, y: .5 });
	assert.deepEqual(parseCanvasPaints([edited]), [edited]);
	assert.equal(moveCanvasGradientHandle(paint, 1, paint.handles[0]), undefined);
	assert.equal(moveCanvasGradientHandle(paint, 0, { x: 10000, y: 0 }, true), undefined);
	assert.equal(moveCanvasGradientHandle(paint, 1, { x: 0, y: NaN }), undefined);
	assert.equal(moveCanvasGradientHandle(paint, 3, target), undefined);
});

test('Gradient stops sample the current color and keep stable order at coincident positions', () => {
	const paint = gradient();
	const added = addCanvasGradientStop(paint, .5)!;
	assert.equal(added.stop.color, '#ff8080ff');
	assert.equal(added.paint.stops[1], added.stop);
	assert.equal(paint.stops.length, 2);
	const moved = moveCanvasGradientStop(added.paint, added.stop.id, 2);
	assert.deepEqual(moved.stops.map(stop => stop.position), [0, 1, 1]);
	assert.equal(moved.stops[1].id, added.stop.id);
	assert.deepEqual(parseCanvasPaints([moved]), [moved]);
	assert.equal(addCanvasGradientStop({ ...paint, stops: Array(maxGradientStops).fill(added.stop) }, .25), undefined);
});

test('Gradient interpolation premultiplies transparent colors and retains coincident hard stops', () => {
	const paint = gradient(), stops = [{ id: generateUuid(), position: 0, color: '#ff000000' }, { id: generateUuid(), position: 1, color: '#0000ff' }];
	assert.deepEqual(sampleCanvasPaint({ ...paint, stops }, .5), [0, 0, 255, 127.5]);
	const hard = { ...paint, stops: [{ ...stops[0], position: .5, color: '#ff0000' }, { ...stops[1], position: .5 }] };
	assert.deepEqual(sampleCanvasPaint(hard, .499), [255, 0, 0, 255]);
	assert.deepEqual(sampleCanvasPaint(hard, .5), [0, 0, 255, 255]);
	assert.deepEqual(parseCanvasPaints([hard]), [hard]);
});
test('Persistence rejects invalid paint identities, colors, blend scopes, stops and degenerate axes', () => {
	const paint = gradient();
	for (const bad of [[paint, paint], [{ ...paint, opacity: -1 }], [{ ...paint, blendMode: 'pass-through' }], [{ ...paint, visible: 1 }], [{ ...paint, handles: [paint.handles[0], paint.handles[0], paint.handles[2]] }], [{ ...paint, stops: [paint.stops[0]] }], [{ ...paint, stops: paint.stops.slice().reverse() }], [{ ...paint, stops: [paint.stops[0], paint.stops[0]] }], [{ ...paint, stops: [{ ...paint.stops[0], color: 'url(https://example.com)' }, paint.stops[1]] }], [{ ...paint, type: 'mesh' }], [{ ...paint, extra: true }]]) {
		assert.throws(() => parseCanvasPaints(bad), /Invalid design fill/u);
	}
	assert.throws(() => parseCanvasDocument(JSON.stringify({ version: 1, shapes: [{ ...rectangle(), blendMode: 'invalid' }] })));
});
test('Fill styles and library instances retain stacks, inherit updates and isolate local overrides', () => {
	using source = new CanvasModel();
	const author = new DocumentCommands(source), shape = { ...rectangle(), fills: [gradient(), createCanvasPaint('solid')] };
	const main: CanvasShape = { ...rectangle(), kind: 'frame', clip: false, children: [shape], component: { kind: 'main' } };
	source.applyEdit([main]);
	const find = (model: CanvasModel, id: string) => flattenCanvasShapes(model.value.shapes).find(shape => shape.id === id)!;
	const style = author.resources.createStyle(find(source, shape.id), 'fill', 'Gradient');
	using consumer = new CanvasModel();
	const commands = new DocumentCommands(consumer);
	const publish = (version: string) => commands.resources.acceptLibrary({ id: source.value.documentId, name: 'Paints', uri: 'file:///paint.ash-design-library', version: version.repeat(64), enabled: true, document: source.value });
	publish('a');
	const instance = commands.components.createInstance(main.id)!;
	const child = (find(consumer, instance) as Extract<CanvasShape, {
		kind: 'frame';
	}>).children[0];
	assert.deepEqual(child.fills, shape.fills);
	// Rebuilding a paint in a different key order must retain the inherited style.
	const reordered = child.fills!.map(({ id, ...paint }) => ({ ...paint, id }));
	commands.updateShape({ ...child, fills: reordered });
	assert.equal(find(consumer, child.id).styleBindings?.fill, style);
	assert.ok(!find(consumer, child.id).overrides?.includes('fills'));
	author.resources.updateStyle(style, { ...shape, fills: [gradient('radial')] });
	publish('b');
	assert.equal(find(consumer, child.id).fills![0].type, 'radial');
	commands.updateShape({ ...find(consumer, child.id), fills: [createCanvasPaint('solid', '#00ff00')], blendMode: 'screen' });
	author.resources.updateStyle(style, { ...shape, fills: [gradient('diamond')] });
	publish('c');
	assert.equal(find(consumer, child.id).fills![0].type, 'solid');
	commands.components.reset(child.id);
	assert.equal(find(consumer, child.id).fills![0].type, 'diamond');
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(consumer.value)), consumer.value);
});
test('Color variables target the first paint without duplicating legacy fallback state or changing other stops', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model), source = { ...rectangle(), fills: [gradient()] };
	model.applyEdit([source]);
	const resources = commands.resources, collection = resources.addCollection('Theme'), mode = resources.value.collections[0].defaultMode, color = resources.addVariable(collection, 'Accent', 'color');
	resources.setVariableValue(color, mode, '#112233');
	resources.bind(new Set([source.id]), 'fill', color);
	const painted = model.value.shapes[0], paint = painted.fills![0] as ReturnType<typeof gradient>;
	assert.equal(painted.fill, source.fill);
	assert.equal(paint.stops[0].color, '#112233');
	assert.equal(paint.stops[1].color, '#ffffff');
	commands.updateShape(withCanvasPaintColor(painted, paint.id, paint.stops[0].id, '#aabbcc'));
	resources.setVariableValue(color, mode, '#000000');
	assert.equal((model.value.shapes[0].fills![0] as ReturnType<typeof gradient>).stops[0].color, '#aabbcc');
	assert.equal(model.value.shapes[0].bindings?.fill, undefined);
});

test('Color edits recover stale inspector identities and create a paint when binding an empty fill stack', () => {
	const paint = gradient(), shape = { ...rectangle(), fills: [paint] };
	const edited = withCanvasPaintColor(shape, generateUuid(), generateUuid(), '#123456');
	assert.equal((edited.fills![0] as ReturnType<typeof gradient>).stops[0].color, '#123456');
	assert.equal((edited.fills![0] as ReturnType<typeof gradient>).stops[1].color, '#ffffff');
	const empty = withCanvasPaintColor({ ...shape, fills: [] }, undefined, undefined, '#abcdef');
	assert.equal(empty.fills?.length, 1); assert.deepEqual(sampleCanvasPaint(empty.fills![0], 0), [171, 205, 239, 255]);
});
