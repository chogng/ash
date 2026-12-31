import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { DocumentCommands } from '../../common/commands/documentCommands.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../common/model/canvasShapes.js';
import { canvasTextSegments, canvasTextStyleAt, formatCanvasText, parseCanvasTextProperties, parseCanvasTextStyle, replaceCanvasText, updateCanvasText, type CanvasTextShape } from '../../common/model/canvasText.js';
import { resolveCanvasLayout } from '../../common/model/layout.js';

function text(content = 'Hello world'): CanvasTextShape { return { id: generateUuid(), kind: 'text', text: content, x: 0, y: 0, width: 100, height: 24, rotation: 0, fill: '#000000', fontSize: 20 }; }
function find(model: CanvasModel, id: string): CanvasTextShape { return flattenCanvasShapes(model.value.shapes).find(shape => shape.id === id) as CanvasTextShape; }

test('Text formatting splits and merges runs while deleting and inserting preserve unaffected styles', () => {
	let shape = formatCanvasText(text(), 0, 5, { fontWeight: 700 });
	shape = formatCanvasText(shape, 3, 8, { fontStyle: 'italic' });
	assert.deepEqual(shape.textRuns?.map(run => [run.start, run.end]), [[0, 3], [3, 5], [5, 8]]);
	shape = replaceCanvasText(shape, 4, 7, '你好');
	assert.equal(shape.text, 'Hell你好orld');
	assert.equal(canvasTextStyleAt(shape, 4).fontWeight, 700);
	assert.equal(canvasTextStyleAt(shape, 6).fontStyle, 'italic');
	shape = formatCanvasText(shape, 0, shape.text.length, { fontWeight: 400, fontStyle: 'normal' });
	assert.equal(shape.textRuns?.length, 1);
	assert.equal(canvasTextSegments(shape).map(run => shape.text.slice(run.start, run.end)).join(''), shape.text);
});

test('Full-text replacement preserves rich suffixes and never splits surrogate pairs', () => {
	const shape = formatCanvasText(text('A😀tail'), 3, 7, { fill: '#ff0000' });
	const updated = updateCanvasText(shape, 'A😃tail');
	assert.deepEqual(updated.textRuns, [{ start: 3, end: 7, style: { fill: '#ff0000' } }]);
	assert.deepEqual(parseCanvasTextProperties({ ...updated }).textRuns, updated.textRuns);
	assert.equal(updateCanvasText(shape, '').textRuns?.length, 0);
});

test('Text persistence rejects overlapping ranges, split Unicode, invalid OpenType values and unknown CSS', () => {
	for (const runs of [
		[{ start: 0, end: 3, style: {} }, { start: 2, end: 4, style: {} }],
		[{ start: 2, end: 4, style: {} }],
		[{ start: 0, end: 99, style: {} }],
		[{ start: 0, end: 1, style: { fontFeatures: { 'bad"': 1 } } }],
	]) { assert.throws(() => parseCanvasTextProperties({ ...text('A😀tail'), textRuns: runs })); }
	assert.throws(() => parseCanvasTextStyle({ fontSize: Infinity }));
	assert.throws(() => parseCanvasTextStyle({ backgroundImage: 'url(https://example.com)' }));
	assert.throws(() => parseCanvasTextStyle({ fontFeatures: { liga: -1 } }));
	assert.doesNotThrow(() => parseCanvasTextStyle({ fontVariations: { slnt: -15, wght: 650 }, fontFeatures: { liga: 0, ss01: 1 }, lineHeight: 0 }));
});

test('Rich text, advanced typography and linked styles round-trip as immutable document values', () => {
	const shape: CanvasTextShape = { ...formatCanvasText(text(), 1, 4, { fontFamily: 'serif', fontSize: 28, fontStyle: 'italic', textDecoration: 'underline', fontVariations: { wght: 550 } }), textAutoResize: 'height', textVerticalAlign: 'center', paragraphSpacing: 12, paragraphIndent: 20, textDirection: 'rtl', textAlign: 'justify', textWrap: 'pretty', textTrim: 'cap-height', maxLines: 3, textTruncate: true };
	const document = documentFromShapes([shape]);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(document)), document);
	const saved = document.shapes[0] as CanvasTextShape;
	assert.ok(Object.isFrozen(saved.textRuns)); assert.ok(Object.isFrozen(saved.textRuns![0].style.fontVariations));
});

test('Continuous typing shares history but formatting and another view split the undo group', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const shape = text(); model.applyEdit([shape]); const group = {};
	commands.replaceText(shape.id, 0, 5, 'Hi', undefined, group); commands.replaceText(shape.id, 2, 2, '!', undefined, group);
	assert.equal(find(model, shape.id).text, 'Hi! world'); model.undo(); assert.equal(find(model, shape.id).text, 'Hello world'); model.redo();
	commands.formatText(shape.id, 0, 3, { fontWeight: 700 }); commands.replaceText(shape.id, 3, 3, '?', undefined, group);
	model.undo(); assert.equal(find(model, shape.id).text, 'Hi! world'); assert.equal(find(model, shape.id).textRuns![0].style.fontWeight, 700);
	model.undo(); assert.equal(find(model, shape.id).textRuns?.length, 0);
});

test('Local and library text styles update ranges without replacing explicit emphasis or alignment', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const a = { ...text('Source'), fontSize: 24, textAlign: 'right' as const, paragraphSpacing: 8, fontFeatures: { liga: 0 } }; const b = { ...text(), textAlign: 'center' as const }; model.applyEdit([a, b]);
	const styleId = commands.resources.createStyle(a, 'text', 'Body');
	const style = commands.resources.value.styles[0]; assert.equal(style.values.textAlign, undefined);
	commands.formatText(b.id, 0, 5, style.values, styleId); commands.formatText(b.id, 0, 5, { fontStyle: 'italic' });
	commands.resources.updateStyle(styleId, { ...a, fontSize: 32, fontFamily: 'serif', paragraphSpacing: 14 });
	assert.equal(canvasTextStyleAt(find(model, b.id), 0).fontSize, 32); assert.equal(canvasTextStyleAt(find(model, b.id), 0).fontStyle, 'italic');
	assert.equal(find(model, b.id).textAlign, 'center'); assert.equal(find(model, b.id).textRuns![0].styleId, styleId);
	assert.equal(canvasTextStyleAt(find(model, b.id), 8).fontSize, 20);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	using consumer = new CanvasModel(); const other = text('Library'); const consuming = new DocumentCommands(consumer); consumer.applyEdit([other]);
	consuming.resources.acceptLibrary({ id: model.value.documentId, name: 'Typography', uri: 'file:///typography.ash-design-library', version: 'a'.repeat(64), enabled: true, document: model.value });
	consuming.formatText(other.id, 0, 7, style.values, styleId); assert.equal(canvasTextStyleAt(find(consumer, other.id), 0).fontSize, 32);
});

test('Text variable replacements preserve styles and leave no out-of-bounds runs', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const shape = formatCanvasText(text('A😀tail'), 3, 7, { fontWeight: 700 }); model.applyEdit([shape]);
	const collection = commands.resources.addCollection('Copy'); const mode = commands.resources.value.collections[0].defaultMode; const variable = commands.resources.addVariable(collection, 'Label', 'string');
	commands.resources.setVariableValue(variable, mode, 'A😃tail'); commands.resources.bind(new Set([shape.id]), 'text', variable);
	assert.equal(canvasTextStyleAt(find(model, shape.id), 3).fontWeight, 700);
	commands.resources.setVariableValue(variable, mode, 'A'); assert.deepEqual(find(model, shape.id).textRuns, []);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Component text overrides carry their ranges and reset together after main text changes', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const label = formatCanvasText(text(), 0, 5, { fontWeight: 700 });
	const main: CanvasShape = { id: generateUuid(), x: 0, y: 0, width: 120, height: 80, rotation: 0, fill: '#ffffff', kind: 'frame', children: [label], clip: true, component: { kind: 'main' } }; model.applyEdit([main]);
	const instanceId = commands.components.createInstance(main.id)!; const instance = flattenCanvasShapes(model.value.shapes).find(shape => shape.id === instanceId)! as Extract<CanvasShape, { kind: 'frame'; }>;
	const id = instance.children[0].id; commands.replaceText(id, 0, 5, 'Custom'); commands.formatText(id, 0, 6, { fontStyle: 'italic' });
	commands.replaceText(label.id, 0, 11, 'Main'); assert.equal(find(model, id).text, 'Custom world'); assert.equal(canvasTextStyleAt(find(model, id), 0).fontStyle, 'italic');
	commands.components.reset(instanceId, 'text'); assert.equal(find(model, id).text, 'Main'); assert.deepEqual(find(model, id).textRuns, find(model, label.id).textRuns);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Font measurement feeds auto width, wrapping auto height, limits and parent hug in one layout', () => {
	const measure = (shape: CanvasTextShape, width: number | undefined) => ({ width: width ?? shape.text.length * 10, height: 20 * Math.max(1, Math.ceil(shape.text.length * 10 / (width ?? Infinity))) });
	const auto = { ...text('1234567890'), textAutoResize: 'width' as const, sizeLimits: { maxWidth: 40 } };
	let result = resolveCanvasLayout([auto], [], measure)[0]; assert.equal(result.width, 40); assert.equal(result.height, 60);
	const child = { ...auto, textAutoResize: 'height' as const, sizeLimits: undefined, sizing: { width: 'fill' as const, height: 'fixed' as const } };
	const frame: CanvasShape = { id: generateUuid(), kind: 'frame', x: 0, y: 0, width: 50, height: 20, rotation: 0, fill: '#ffffff', clip: false, children: [child], autoLayout: { direction: 'vertical', gap: 0, padding: { top: 5, right: 5, bottom: 5, left: 5 }, align: 'start', justify: 'start', width: 'fixed', height: 'hug' } };
	result = resolveCanvasLayout([frame], [], measure)[0]; assert.equal(result.height, 70); assert.equal((result as typeof frame).children[0].width, 40);
	const stable = resolveCanvasLayout([result], [result], measure); assert.deepEqual(stable[0], result);
});

test('Line height and letter spacing unit changes preserve pixels independently for rich font sizes', () => {
	const shape = formatCanvasText({ ...text(), lineHeight: 30, letterSpacing: 2 }, 0, 5, { fontSize: 40 });
	const formatted = formatCanvasText(shape, 0, 11, { lineHeightUnit: 'percent', letterSpacingUnit: 'percent' });
	assert.equal(canvasTextStyleAt(formatted, 0).lineHeight, 75); assert.equal(canvasTextStyleAt(formatted, 8).lineHeight, 150);
	assert.equal(canvasTextStyleAt(formatted, 0).letterSpacing, 5); assert.equal(canvasTextStyleAt(formatted, 8).letterSpacing, 10);
	const restored = formatCanvasText(formatted, 0, 11, { lineHeightUnit: 'px', letterSpacingUnit: 'px' });
	assert.equal(canvasTextStyleAt(restored, 0).lineHeight, 30); assert.equal(canvasTextStyleAt(restored, 8).letterSpacing, 2);
});

test('Loaded font metrics update auto sizing and history without creating an undo step', () => {
	let advance = 10;
	using model = new CanvasModel(undefined, (shape, width) => ({ width: width ?? shape.text.length * advance, height: 20 }));
	const commands = new DocumentCommands(model); const shape = { ...text('AB'), textAutoResize: 'width' as const }; model.applyEdit([shape]);
	commands.replaceText(shape.id, 2, 2, 'CD'); advance = 20; model.refreshTextLayout(); assert.equal(find(model, shape.id).width, 80);
	model.undo(); assert.equal(find(model, shape.id).text, 'AB'); assert.equal(find(model, shape.id).width, 40);
	model.undo(); assert.equal(model.value.shapes.length, 0);
});

test('Rich text keeps linked style overrides on inserted text and after scaling a group', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const a = { ...text('AB'), fontSize: 18, letterSpacing: 2 }; model.applyEdit([a]);
	const id = commands.resources.createStyle(a, 'text', 'Body'); commands.formatText(a.id, 0, 2, commands.resources.value.styles[0].values, id);
	commands.replaceText(a.id, 1, 1, 'X', { fontStyle: 'italic' }); assert.equal(canvasTextStyleAt(find(model, a.id), 1).fontStyle, 'italic');
	commands.resources.updateStyle(id, { ...a, fontSize: 24 }); assert.equal(canvasTextStyleAt(find(model, a.id), 1).fontSize, 24); assert.equal(canvasTextStyleAt(find(model, a.id), 1).fontStyle, 'italic');
	const group: CanvasShape = { id: generateUuid(), kind: 'group', x: 0, y: 0, width: 200, height: 48, contentWidth: 100, contentHeight: 24, rotation: 0, fill: '#808080', children: [find(model, a.id)] };
	model.applyEdit([group]); commands.ungroup(group.id);
	assert.equal(canvasTextStyleAt(find(model, a.id), 1).fontSize, 48); assert.equal(canvasTextStyleAt(find(model, a.id), 1).fontStyle, 'italic');

});

test('Bold and underline shortcuts normalize mixed selections while preserving strikethrough', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const shape = formatCanvasText(formatCanvasText(text(), 0, 5, { fontWeight: 700, textDecoration: 'line-through' }), 6, 11, { textDecoration: 'underline' }); model.applyEdit([shape]);
	commands.toggleTextFormat(shape.id, 0, 11, 'bold'); assert.equal(canvasTextStyleAt(find(model, shape.id), 8).fontWeight, 700); assert.equal(canvasTextStyleAt(find(model, shape.id), 0).fontWeight, 700);
	commands.toggleTextFormat(shape.id, 0, 11, 'underline'); assert.equal(canvasTextStyleAt(find(model, shape.id), 0).textDecoration, 'underline line-through'); assert.equal(canvasTextStyleAt(find(model, shape.id), 8).textDecoration, 'underline');
	model.undo(); assert.equal(canvasTextStyleAt(find(model, shape.id), 0).textDecoration, 'line-through'); assert.equal(canvasTextStyleAt(find(model, shape.id), 8).textDecoration, 'underline');
});

test('loading an unrelated font preserves the canvas revision and active controls', () => {
	using model = new CanvasModel();
	model.applyEdit([text()]);
	const version = model.version;
	let changes = 0;
	using listener = model.onDidChange(() => changes++);
	model.refreshTextLayout();
	assert.equal(model.version, version);
	assert.equal(changes, 0);
});

test('Opening a free frame measures nested text once and keeps unaffected siblings', () => {
	let measurements = 0;
	using model = new CanvasModel(undefined, () => {
		measurements++;
		return { width: 48, height: 24 };
	});
	const auto = { ...text(), textAutoResize: 'width' as const };
	const fixed = text('Fixed');
	const frame: CanvasShape = { id: generateUuid(), kind: 'frame', x: 0, y: 0, width: 160, height: 90, rotation: 0, fill: '#ffffff', clip: true, children: [auto, fixed] };
	const document = documentFromShapes([{ ...frame, id: generateUuid(), children: [frame] }]);
	model.replace(document);
	assert.equal(measurements, 1);
	assert.equal(model.getShapeEntry(auto.id)?.world.width, 48);
	const outer = document.shapes[0];
	assert.ok(outer.kind === 'frame');
	const inner = outer.children[0];
	assert.ok(inner.kind === 'frame');
	assert.equal(model.getShapeEntry(fixed.id)?.shape, inner.children[1]);
	model.refreshTextLayout();
	assert.equal(measurements, 2);
	assert.equal(model.canUndo, false);
});

test('An edit reuses independent text metrics but font refresh remeasures every history root', () => {
	let height = 20;
	const calls: string[] = [];
	using model = new CanvasModel(undefined, shape => {
		calls.push(shape.id);
		return { width: shape.width, height };
	});
	const labels = Array.from({ length: 3 }, (_, i) => ({ ...text(String(i)), textAutoResize: 'height' as const }));
	const frame: CanvasShape = { id: generateUuid(), kind: 'frame', x: 0, y: 0, width: 320, height: 100, rotation: 0, fill: '#ffffff', clip: true, children: labels };
	model.replace(documentFromShapes([frame]));
	calls.length = 0;
	new DocumentCommands(model).updateShape({ ...find(model, labels[0].id), x: 12 });
	assert.deepEqual(calls, [labels[0].id]);
	height = 28;
	model.refreshTextLayout();
	assert.equal(find(model, labels[1].id).height, 28);
	model.undo();
	assert.equal(find(model, labels[0].id).x, 0);
	assert.equal(find(model, labels[1].id).height, 28);
});

test('Grid allocation reenters flow measurement and propagates host failures without retaining a partial layout', () => {
	const sizing = { width: 'fill', height: 'fixed' } as const;
	const label = { ...text(), sizing, textAutoResize: 'height' as const };
	const layout = { gap: 0, padding: { top: 0, right: 0, bottom: 0, left: 0 }, align: 'start', justify: 'start', width: 'fixed', height: 'hug' } as const;
	const stack: CanvasShape = {
		id: generateUuid(), kind: 'frame', x: 0, y: 0, width: 100, height: 24, rotation: 0, fill: '#ffffff', clip: false,
		children: [label], sizing, autoLayout: { ...layout, direction: 'vertical' },
	};
	const grid: CanvasShape = {
		...stack, id: generateUuid(), width: 40, children: [stack], autoLayout: {
			...layout, direction: 'grid', grid: { columns: [{ sizing: 'fill', value: 1 }], rows: [{ sizing: 'hug' }], positioning: 'auto', autoRows: false }
		}
	};
	const failure = new Error('Unavailable font');
	assert.throws(() => resolveCanvasLayout([grid], [], (_shape, width) => {
		if (width === 40) throw failure;
		return { width: 100, height: 24 };
	}), error => error === failure);
	const [resolved] = resolveCanvasLayout([grid], [], (_shape, width = 100) => ({ width, height: Math.ceil(100 / width) * 24 }));
	assert.deepEqual(flattenCanvasShapes([resolved]).map(shape => [shape.width, shape.height]), [[40, 72], [40, 72], [40, 72]]);
	assert.equal(label.height, 24);
});
