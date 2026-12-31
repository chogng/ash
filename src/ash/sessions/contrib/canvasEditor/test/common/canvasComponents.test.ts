import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { CanvasSelection } from '../../common/canvasSelection.js';
import { DocumentCommands } from '../../../canvas/common/commands/documentCommands.js';
import { CanvasModel } from '../../../canvas/common/model/canvasModel.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../../canvas/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../../canvas/common/model/canvasShapes.js';
import { hitTestCanvasShapes } from '../../../canvas/common/engine/wasmCanvasScene.js';

type Frame = Extract<CanvasShape, { kind: 'frame'; }>;
type Text = Extract<CanvasShape, { kind: 'text'; }>;
function text(name = 'Label'): Text { return { id: generateUuid(), kind: 'text', name, text: 'Default', fontSize: 16, x: 8, y: 8, width: 80, height: 24, rotation: 0, fill: '#000000' }; }
function main(children: readonly CanvasShape[] = [text()]): Frame { return { id: generateUuid(), name: 'Button', kind: 'frame', x: 20, y: 20, width: 120, height: 40, rotation: 0, fill: '#ffffff', clip: false, children, component: { kind: 'main' } }; }
function find<T extends CanvasShape = Frame>(model: CanvasModel, id: string): T { return flattenCanvasShapes(model.value.shapes).find(shape => shape.id === id) as T; }
function roundTrip(model: CanvasModel): void { assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value); }

test('Component eligibility follows the pane selection, ownership, locks and undo', () => {
	using model = new CanvasModel();
	using selection = new CanvasSelection(model);
	const { components } = new DocumentCommands(model);
	const a = main([]), b = main([]);
	model.applyEdit([a, b]);
	selection.set([b.id, a.id]);
	assert.equal(selection.plan.componentSet, true);
	assert.equal(model.selectionPlan(selection.ids).componentSet, true);
	const set = components.combine(selection.ids);
	assert.ok(set);
	assert.equal(components.getSet(a.id)?.id, set);
	assert.equal(selection.plan.componentSet, false);
	assert.equal(components.combine(selection.ids), undefined);
	model.undo();
	assert.equal(selection.plan.componentSet, true);
	model.applyEdit([a, { ...b, locked: true }]);
	assert.equal(selection.plan.componentSet, false);
	assert.equal(components.combine(selection.ids), undefined);
});

test('Prepared overrides cannot overwrite a later edit', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const source = main();
	model.applyEdit([source]);
	const id = commands.components.createInstance(source.id)!;
	const child = find(model, id).children[0] as Text;
	commands.updateShape({ ...child, text: 'First' });
	const push = commands.components.preparePush(id);
	assert.ok(push);
	commands.updateShape({ ...find<Text>(model, child.id), text: 'Second' });
	assert.equal(find<Text>(model, child.id).text, 'Second');
	const version = model.version;
	push();
	assert.equal(model.version, version);
	assert.equal(find<Text>(model, child.id).text, 'Second');
	assert.equal(find<Text>(model, source.children[0].id).text, 'Default');
});

test('Design comments are local to a component or its instance', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const message = { id: generateUuid(), body: 'Adjust the component', createdAt: 1 };
	const source = { ...main([{ ...text(), comments: [message] }]), comments: [message] };
	model.applyEdit([source]);
	const id = commands.components.createInstance(source.id)!;
	const instance = find(model, id);
	assert.equal(instance.comments, undefined);
	assert.equal(instance.children[0].comments, undefined);
	const response = { ...message, id: generateUuid(), body: 'Adjust the instance' };
	commands.updateShape({ ...instance, comments: [response], commentsResolved: true });
	assert.deepEqual(find(model, source.id).comments, [message]);
	assert.deepEqual(find(model, id).comments, [response]);
	roundTrip(model);
});

test('Nested text edits share a single undo group and preserve instance ownership', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const { component: _component, ...container } = main();
	const source = main([container]);
	model.applyEdit([source]);
	const id = commands.components.createInstance(source.id)!;
	const childId = (find(model, id).children[0] as Frame).children[0].id;
	const group = {};
	commands.replaceText(childId, 0, 7, 'A', undefined, group);
	commands.replaceText(childId, 1, 1, 'B', undefined, group);
	assert.equal(commands.components.getInstance(childId)?.id, id);
	assert.equal(commands.components.isInstanceChild(id), false);
	assert.equal(commands.components.isInstanceChild(childId), true);
	assert.equal(commands.getTextShape(childId)?.text, 'AB');
	assert.equal(commands.getTextShape(container.children[0].id)?.text, 'Default');
	model.undo();
	assert.equal(commands.getTextShape(childId)?.text, 'Default');
	model.redo();
	assert.equal(commands.getTextShape(childId)?.text, 'AB');
	roundTrip(model);
});

test('Design components propagate main edits while overrides, stable IDs and undo survive save', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const source = main();
	model.applyEdit([source]);
	const id = commands.components.createInstance(source.id)!;
	const childId = find(model, id).children[0].id;
	commands.updateShape({ ...find<Text>(model, childId), text: 'Custom' });
	commands.updateShape({ ...find<Text>(model, source.children[0].id), text: 'Changed main', fill: '#ff0000' });
	assert.deepEqual(find<Text>(model, childId).overrides, ['text', 'textRuns']);
	assert.equal(find<Text>(model, childId).text, 'Custom');
	assert.equal(find(model, childId).fill, '#ff0000');
	const version = model.version; model.applyEdit(model.value.shapes); assert.equal(model.version, version);
	commands.components.reset(id, 'text'); assert.equal(find<Text>(model, childId).text, 'Changed main');
	model.undo(); assert.equal(find<Text>(model, childId).text, 'Custom'); model.redo();
	assert.equal(find(model, id).children[0].id, childId);
	roundTrip(model); assert.ok(Object.isFrozen(find(model, id).instance));
});

test('Design component commands create from siblings, duplicate as instances and guard inherited structure', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const a = commands.addShape('rectangle', { x: 20, y: 20 }); const b = commands.addShape('text', { x: 250, y: 20 }, 'Label');
	const id = commands.components.create(new Set([a, b]))!;
	assert.equal(find(model, id).component?.kind, 'main');
	const instance = commands.duplicate(new Set([id]))[0];
	assert.equal(find(model, instance).instance?.componentId, id);
	const inherited = find(model, instance).children.map(child => child.id);
	const version = model.version;
	commands.removeShapes(new Set(inherited)); commands.reorder(new Set([inherited[0]]), 'front');
	assert.deepEqual(commands.duplicate(new Set(inherited)), []);
	const plan = model.selectionPlan(new Set(inherited));
	assert.equal(plan.group, false);
	assert.equal(plan.component, false);
	assert.equal(plan.hasInstanceChild, true);
	assert.equal(plan.hasIndependent, false);
	assert.equal(model.version, version);
	commands.removeShapes(new Set([a])); assert.equal(find(model, instance).children.length, 1);
	commands.updateShape({ ...find<Frame>(model, id), children: [...find(model, id).children, text('New')] });
	assert.equal(find(model, instance).children.length, 2); roundTrip(model);
});

test('Design nested components inherit outer overrides, push to their owning main and detach without losing inner links', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const inner = main();
	model.applyEdit([inner]); const nested = commands.components.createInstance(inner.id)!;
	const innerLabel = find(model, nested).children[0].id;
	commands.updateShape({ ...find<Text>(model, innerLabel), text: 'Outer default' });
	const outer = main([find(model, nested)]);
	model.applyEdit([find(model, inner.id), outer]);
	const id = commands.components.createInstance(outer.id)!;
	const nestedCopy = find(model, id).children[0] as Frame; const label = nestedCopy.children[0].id;
	assert.equal(find<Text>(model, label).text, 'Outer default');
	commands.updateShape({ ...find<Text>(model, label), text: 'Pushed outer' });
	commands.components.preparePush(id)?.();
	assert.equal(find<Text>(model, inner.children[0].id).text, 'Default');
	assert.equal(find<Text>(model, innerLabel).text, 'Pushed outer');
	assert.equal(find<Text>(model, label).text, 'Pushed outer');
	commands.components.detach(id);
	assert.equal(find(model, id).instance, undefined);
	assert.equal(find(model, nestedCopy.id).instance?.componentId, inner.id);
	assert.equal(find<Text>(model, label).text, 'Pushed outer');
	commands.updateShape({ ...find<Text>(model, inner.children[0].id), fill: '#123456' });
	assert.equal(find(model, label).fill, '#123456'); roundTrip(model);
});

test('Design component variants preserve matching overrides and stable IDs across multiple properties', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const source = main();
	model.applyEdit([source]); const variant = commands.components.addVariant(source.id)!;
	const set = commands.components.getSet(source.id)!; assert.equal(set.children.length, 2);
	assert.equal(commands.components.setProperties(set.id, ['State', 'Size']), true);
	assert.equal(commands.components.setVariantValue(source.id, 'State', 'Default'), true);
	assert.equal(commands.components.setVariantValue(variant, 'State', 'Hover'), true);
	assert.equal(commands.components.setVariantValue(variant, 'State', 'Default'), false);
	const id = commands.components.createInstance(set.id)!; const label = find(model, id).children[0].id;
	commands.updateShape({ ...find<Text>(model, label), text: 'Saved label', name: 'Custom layer' });
	commands.updateShape({ ...find(model, variant), fill: '#ffee00', width: 160 });
	commands.components.selectVariant(id, 'State', 'Hover');
	assert.equal(find(model, id).instance?.componentId, variant); assert.equal(find(model, id).width, 160);
	assert.equal(find(model, id).fill, '#ffee00'); assert.equal(find(model, id).children[0].id, label);
	assert.equal(find<Text>(model, label).text, 'Saved label');
	assert.equal(commands.components.setProperties(set.id, ['Size']), false);
	assert.equal(commands.components.setProperties(set.id, ['Status', 'Size'], ['State', 'Status']), true);
	assert.deepEqual((find(model, variant).component as { variant: object; }).variant, { Status: 'Hover', Size: 'Default' });
	roundTrip(model); model.undo(); roundTrip(model);
});

test('Appending a component variant skips used names and expands the set around the new child', () => {
	using model = new CanvasModel();
	const { components } = new DocumentCommands(model);
	const source = main();
	model.applyEdit([source]);
	const second = components.addVariant(source.id)!;
	assert.equal(components.setVariantValue(second, 'State', 'Variant 3'), true);
	const set = components.getSet(second)!;
	const right = Math.max(...set.children.map(child => child.x + child.width));
	const third = components.addVariant(second)!;
	const appended = find(model, third);
	assert.equal(appended.x, right + 24);
	assert.equal(appended.y, 24);
	assert.deepEqual(appended.component, { kind: 'main', variant: { State: 'Variant 4' } });
	assert.equal(find(model, set.id).width, appended.x + appended.width + 24);
	roundTrip(model);
	model.undo();
	assert.equal(components.getSet(second)?.children.length, 2);
});

test('Design swaps drop overrides from unmatched layers and reject recursive component dependencies', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const first = main(); const second = main([text('Other')]);
	model.applyEdit([first, second]); const id = commands.components.createInstance(first.id)!;
	commands.updateShape({ ...find<Text>(model, find(model, id).children[0].id), text: 'Override' });
	commands.components.swap(id, second.id);
	assert.equal((find(model, id).children[0] as Text).text, 'Default');
	const outer = main([find(model, id)]); model.applyEdit([find(model, first.id), find(model, second.id), outer]);
	assert.deepEqual(commands.components.swapTargets(id).map(frame => frame.id), [first.id, second.id]);
	const version = model.version; commands.components.swap(id, outer.id); assert.equal(model.version, version);
	roundTrip(model);
});

test('Design variant swaps preserve equal-source styles but adopt differing target styles', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const source = main();
	model.applyEdit([source]); const variant = commands.components.addVariant(source.id)!;
	const id = commands.components.createInstance(source.id)!;
	commands.updateShape({ ...find(model, id), fill: '#ff0000' });
	commands.components.swap(id, variant); assert.equal(find(model, id).fill, '#ff0000');
	commands.updateShape({ ...find(model, source.id), fill: '#0000ff' });
	commands.components.swap(id, source.id); assert.equal(find(model, id).fill, '#0000ff');
	assert.equal(find(model, id).overrides?.includes('fill') ?? false, false);
});

test('Design instances reject inherited position and text-bound edits while root placement stays independent', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const source = main();
	model.applyEdit([source]); const id = commands.components.createInstance(source.id)!;
	const label = find(model, id).children[0]; const version = model.version;
	commands.updateShape({ ...label, x: 100, y: 200, rotation: 45, width: 500, height: 400 });
	assert.equal(model.version, version);
	commands.updateShape({ ...find(model, id), x: 300, y: 400, rotation: 15 });
	assert.deepEqual([find(model, id).x, find(model, id).y, find(model, id).rotation], [300, 400, 15]);
	assert.equal(find(model, id).overrides, undefined);
});

test('Design deleted mains retain instance appearance and can be restored, including overrides and history', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const source = main();
	model.applyEdit([source]); const id = commands.components.createInstance(source.id)!;
	const label = find(model, id).children[0].id;
	commands.updateShape({ ...find<Text>(model, label), text: 'Orphan label' });
	commands.removeShapes(new Set([source.id])); assert.equal(find<Text>(model, label).text, 'Orphan label'); roundTrip(model);
	assert.equal(commands.components.restore(id), source.id); assert.equal(find<Text>(model, label).text, 'Orphan label');
	commands.components.reset(id); assert.equal(find<Text>(model, label).text, 'Orphan label');
	roundTrip(model); model.undo(); model.undo(); assert.equal(commands.components.getMain(id), undefined);
});

test('Design instance dimensions apply constraints without cumulative drift or derived child overrides', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const label = { ...text(), constraints: { horizontal: 'end' as const, vertical: 'start' as const } }; const source = main([label]);
	model.applyEdit([source]); const id = commands.components.createInstance(source.id)!;
	commands.updateGeometry(find(model, id), 'width', 220);
	assert.equal(find(model, id).children[0].x, 108); assert.equal(find(model, id).children[0].overrides, undefined);
	commands.updateShape({ ...find(model, source.id), fill: '#112233' });
	assert.equal(find(model, id).children[0].x, 108);
	commands.updateGeometry(find(model, source.id), 'width', 170);
	assert.equal(find(model, id).children[0].x, 108);
	commands.components.reset(id); assert.equal(find(model, id).width, 170); assert.equal(find(model, id).children[0].x, 58);
	roundTrip(model);
});

test('Design component schema rejects malformed metadata, variant conflicts and dependency cycles', () => {
	const source = main();
	const validate = (shapes: readonly CanvasShape[]): void => { parseCanvasDocument(serializeCanvasDocument(documentFromShapes(shapes))); };
	assert.throws(() => validate([{ ...source, sourceId: generateUuid() }]), TypeError);
	assert.throws(() => validate([{ ...source, overrides: ['fill'] }]), TypeError);
	assert.throws(() => validate([{ ...source, instance: { componentId: source.id } }]), TypeError);
	assert.throws(() => validate([{ ...source, component: { kind: 'main', variant: { State: 'Default' } } }]), TypeError);
	const recursive: Frame = { ...source, children: [{ ...main([]), component: undefined, instance: { componentId: source.id } }] };
	assert.throws(() => validate([recursive]), TypeError);
	const set: Frame = { ...main([]), component: { kind: 'set', properties: ['State'] }, children: [source] };
	assert.throws(() => validate([set]), TypeError);
	const variant: Frame = { ...source, component: { kind: 'main', variant: { State: 'Default' } } };
	assert.throws(() => validate([{ ...set, children: [variant, { ...variant, id: generateUuid(), children: [] }] }]), TypeError);
});

test('Design nested instance swaps reset to their outer source and cannot push recursive definitions', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const first = main(); const second = main();
	model.applyEdit([first, second]); const childId = commands.components.createInstance(first.id)!;
	const outer = main([find(model, childId)]); model.applyEdit([find(model, first.id), find(model, second.id), outer]);
	const instanceId = commands.components.createInstance(outer.id)!;
	const nestedId = find(model, instanceId).children[0].id;
	commands.components.swap(nestedId, second.id);
	assert.equal(find(model, nestedId).instance?.componentId, second.id);
	commands.updateShape({ ...find<Text>(model, second.children[0].id), text: 'Second' });
	assert.equal((find(model, nestedId).children[0] as Text).text, 'Second');
	commands.components.reset(instanceId);
	assert.equal(find(model, nestedId).instance?.componentId, first.id);
	commands.components.swap(nestedId, outer.id);
	assert.equal(commands.components.preparePush(instanceId), undefined);
	const version = model.version; commands.components.preparePush(instanceId)?.(); assert.equal(model.version, version);
	roundTrip(model);
});

test('Design component hit testing selects its root unless deep selection is requested', () => {
	const source = main(); const point = { x: source.x + 12, y: source.y + 12 };
	assert.equal(hitTestCanvasShapes([source], point)?.id, source.id);
	assert.equal(hitTestCanvasShapes([source], point, true)?.id, source.children[0].id);
});

test('Design pushing a nested swap retains its overrides without modifying the swapped component', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const first = main(); const second = main();
	model.applyEdit([first, second]); const childId = commands.components.createInstance(first.id)!;
	const outer = main([find(model, childId)]); model.applyEdit([find(model, first.id), find(model, second.id), outer]);
	const instanceId = commands.components.createInstance(outer.id)!; const nestedId = find(model, instanceId).children[0].id;
	commands.components.swap(nestedId, second.id);
	commands.updateShape({ ...find<Text>(model, find(model, nestedId).children[0].id), text: 'Only outer' });
	commands.components.preparePush(instanceId)?.();
	assert.equal(find(model, childId).instance?.componentId, second.id);
	assert.equal((find(model, childId).children[0] as Text).text, 'Only outer');
	assert.equal(find<Text>(model, second.children[0].id).text, 'Default');
	assert.equal(((find(model, instanceId).children[0] as Frame).children[0] as Text).text, 'Only outer');
	roundTrip(model);
});

test('Design restoring a missing outer main preserves nested instance appearance and future inheritance', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const inner = main();
	model.applyEdit([inner]); const nested = commands.components.createInstance(inner.id)!;
	commands.updateShape({ ...find<Text>(model, find(model, nested).children[0].id), text: 'Outer label' });
	const outer = main([find(model, nested)]); model.applyEdit([find(model, inner.id), outer]);
	const id = commands.components.createInstance(outer.id)!;
	commands.removeShapes(new Set([outer.id])); commands.components.restore(id);
	assert.equal(((find(model, id).children[0] as Frame).children[0] as Text).text, 'Outer label');
	commands.updateShape({ ...find<Text>(model, inner.children[0].id), fill: '#ff0099' });
	assert.equal((find(model, id).children[0] as Frame).children[0].fill, '#ff0099');
	roundTrip(model);
});

test('Design reopens instances from the owning main while retaining explicit overrides and orphan snapshots', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const source = main();
	model.applyEdit([source]); const id = commands.components.createInstance(source.id)!;
	const instance = find(model, id); const label = instance.children[0] as Text;
	const stale: Frame = { ...instance, fill: '#00ffff', children: [{ ...label, text: 'Saved override', overrides: ['text'] }] };
	model.replace(documentFromShapes([source, stale], model.value));
	assert.equal(find(model, id).fill, source.fill); assert.equal((find(model, id).children[0] as Text).text, 'Saved override');
	assert.equal(model.canUndo, false);
	model.replace(documentFromShapes([stale], model.value)); assert.equal(find(model, id).fill, '#00ffff');
	roundTrip(model);
});
