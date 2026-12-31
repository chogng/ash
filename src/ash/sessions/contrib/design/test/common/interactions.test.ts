import { InteractionCommands } from '../../common/interactionCommands.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { CanvasModel } from '../../../canvasEditor/common/model/canvasModel.js';
import { DocumentCommands } from '../../../canvasEditor/common/commands/documentCommands.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../../canvasEditor/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../../canvasEditor/common/model/canvasShapes.js';
import { defaultInteractionTransition, type InteractionFrame, type CanvasInteraction, type InteractionStep } from '../../../canvasEditor/common/model/canvasInteractions.js';
import { InteractionPlayback, sampleInteractionTransition, transitionProgress } from '../../common/interactionPlayback.js';

function screen(name: string, children: readonly CanvasShape[] = []): InteractionFrame { return { id: generateUuid(), kind: 'frame', name, x: 0, y: 0, width: 390, height: 844, rotation: 0, fill: '#ffffff', clip: true, children }; }
function box(name: string, x = 0): CanvasShape { return { id: generateUuid(), kind: 'rectangle', name, x, y: 20, width: 80, height: 40, rotation: 0, fill: '#000000' }; }
function interaction(action: InteractionStep['action'], destination?: string, changes: Partial<InteractionStep> = {}): CanvasInteraction { return { id: generateUuid(), trigger: 'click', actions: [{ action, ...(destination ? { destination } : {}), transition: defaultInteractionTransition, ...changes }] }; }
function execute(player: InteractionPlayback, interaction: CanvasInteraction, sourceId?: string): boolean { return [...player.run(interaction, sourceId)].length > 0; }

test('Design tool rules survive native layer edits, rewiring, undo and reopen', () => {
	using model = new CanvasModel();
	const button = box('Details'), home = screen('Home', [button]), details = screen('Details'), cart = screen('Cart');
	const rule = generateUuid();
	model.replace(documentFromShapes([home, details, cart]));
	const initial = model.snapshot();
	const wire = { type: 'interaction', id: button.id, rule, trigger: 'click', action: 'navigate', destination: details.id } as const;
	assert.throws(() => model.prepareToolEdit(initial.version, 'design', [
		{ type: 'update', id: button.id, fields: { width: 123 } }, { ...wire, destination: generateUuid() },
	], new Map()), /visible artboard/);
	assert.deepEqual(model.snapshot(), initial);
	using write = model.prepareToolEdit(initial.version, 'design', [
		{ type: 'artboard', id: home.id, flow: 'Shop' }, wire,
	], new Map());
	model.commitEdit(write);
	const hotspot = () => model.getShapeEntry(button.id)!.shape;
	const current = () => hotspot().interactions![0];
	new DocumentCommands(model).updateShape({ ...hotspot(), width: 144 });
	const editor = new InteractionCommands(model);
	editor.setInteractions(button.id, [{ ...current(), actions: [{ ...current().actions[0], action: 'overlay', destination: cart.id }] }]);
	assert.equal(current().id, rule);
	model.undo();
	assert.equal(current().actions[0].destination, details.id);
	assert.equal(hotspot().width, 144);
	model.redo();
	const reopened = parseCanvasDocument(model.snapshot().content);
	const player = new InteractionPlayback(reopened.shapes, home.id);
	const edited = player.hotspots.find(layer => layer.id === button.id)!;
	assert.equal(edited.width, 144);
	assert.ok(execute(player, edited.interactions![0], edited.id));
	assert.equal(player.activeFrame.id, cart.id);
	assert.equal(model.value.shapes[0].flowStart, 'Shop');
});

test('Interaction commands create branched wires and a flow in one edit, save immutable settings and undo target deletion', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const interactionCommands = new InteractionCommands(model); const a = screen('Home', [box('Sign in'), box('Sign up')]), b = screen('Login'), c = screen('Register');
	model.replace(documentFromShapes([a, b, c]));
	interactionCommands.connect(new Set([a.children[0].id]), b.id);
	assert.equal(model.value.shapes[0].flowStart, 'Flow 1');
	assert.equal((model.value.shapes[0] as InteractionFrame).children[0].interactions![0].actions[0].destination, b.id);
	model.undo(); assert.equal(model.value.shapes[0].flowStart, undefined); model.redo();
	interactionCommands.connect(new Set([a.children[1].id]), c.id);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	assert.ok(Object.isFrozen((model.value.shapes[0] as InteractionFrame).children[0].interactions![0].actions[0].transition));
	commands.removeShapes(new Set([b.id]));
	assert.equal((model.value.shapes[0] as InteractionFrame).children[0].interactions?.length, 0);
	model.undo(); assert.equal((model.value.shapes[0] as InteractionFrame).children[0].interactions![0].actions[0].destination, b.id);
});

test('Duplicating screens remaps internal connections and keeps external destinations', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const b = screen('Detail'), c = screen('External'); const a = { ...screen('Home'), flowStart: 'Checkout', interactions: [interaction('navigate', b.id), interaction('overlay', c.id)] };
	model.replace(documentFromShapes([a, b, c]));
	const copies = commands.duplicate(new Set([a.id, b.id]));
	const copy = model.value.shapes.find(shape => shape.id === copies[0])!;
	assert.equal(copy.flowStart, 'Checkout');
	assert.deepEqual(copy.interactions!.map(item => item.actions[0].destination), [copies[1], c.id]);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('The canvas parser rejects invalid actions, durations, triggers, URLs, duplicate IDs and nested starting points', () => {
	const target = screen('Target'); const source = { ...screen('Home'), interactions: [interaction('navigate', target.id)] }; const document = documentFromShapes([source, target]);
	for (const change of [
		(item: any) => { item.actions[0].transition.duration = -1; }, (item: any) => { item.actions[0].transition.duration = 10001; }, (item: any) => { item.trigger = 'unknown'; }, (item: any) => { item.actions[0].action = 'script'; },
		(item: any) => { item.actions[0].action = 'url'; item.actions[0].url = 'javascript:alert(1)'; }, (item: any) => { item.actions[0].action = 'url'; item.actions[0].url = 'command:workbench.action.closeWindow'; },
		(item: any) => { item.trigger = 'delay'; }, (item: any) => { item.trigger = 'key'; }, (item: any) => { item.actions[0].destination = 'not-an-id'; }, (item: any) => { item.actions[0].transition.extra = true; },
	]) {
		const wire = JSON.parse(serializeCanvasDocument(document)); change(wire.artifacts[document.artifactId].objects[source.id].interactions[0]); assert.throws(() => parseCanvasDocument(JSON.stringify(wire)), /interaction/iu);
	}
	const wire = JSON.parse(serializeCanvasDocument(document)); const items = wire.artifacts[document.artifactId].objects[source.id].interactions; items.push(items[0]); assert.throws(() => parseCanvasDocument(JSON.stringify(wire)), /interaction/iu);
	assert.throws(() => parseCanvasDocument(serializeCanvasDocument(documentFromShapes([screen('Root', [{ ...screen('Nested'), flowStart: 'Invalid' }])]))), /interaction/iu);
});

test('Instances inherit interactions and retain explicit overrides across main changes', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const interactionCommands = new InteractionCommands(model); const target = screen('Target'); const main: InteractionFrame = { ...screen('Button', [box('Label')]), component: { kind: 'main' }, interactions: [interaction('navigate', target.id)] };
	model.replace(documentFromShapes([main, target])); const id = commands.components.createInstance(main.id)!;
	assert.equal(model.value.shapes.find(shape => shape.id === id)!.interactions![0].actions[0].destination, target.id);
	interactionCommands.setInteractions(id, [interaction('back')]); interactionCommands.setInteractions(main.id, [interaction('close')]);
	assert.equal(model.value.shapes.find(shape => shape.id === id)!.interactions![0].actions[0].action, 'back');
	commands.components.reset(id); assert.equal(model.value.shapes.find(shape => shape.id === id)!.interactions![0].actions[0].action, 'close');
});

test('Interaction playback follows navigation history, stacks and swaps overlays without changing the document', () => {
	const a = screen('Home'), b = screen('Detail'), c = screen('Dialog'), d = screen('Menu'); const document = documentFromShapes([a, b, c, d]); const saved = serializeCanvasDocument(document);
	const player = new InteractionPlayback(document.shapes, a.id);
	assert.equal(execute(player, interaction('back')), false);
	execute(player, interaction('navigate', b.id)); assert.equal(player.canBack, true);
	execute(player, interaction('overlay', c.id)); execute(player, interaction('overlay', d.id)); assert.equal(player.state.overlays.length, 2);
	execute(player, interaction('close')); assert.equal(player.activeFrame.id, c.id);
	execute(player, interaction('swap', d.id)); assert.equal(player.activeFrame.id, d.id); assert.equal(player.state.overlays.length, 1);
	execute(player, interaction('navigate', a.id)); execute(player, interaction('back')); assert.equal(player.activeFrame.id, d.id);
	execute(player, interaction('close')); execute(player, interaction('back')); assert.equal(player.activeFrame.id, a.id);
	assert.equal(serializeCanvasDocument(document), saved);
});

test('Temporary interactions restore both page and history and invalid destinations are inert', () => {
	const a = screen('Home'), b = screen('Detail'); const player = new InteractionPlayback([a, b], a.id); const snapshot = player.snapshot();
	execute(player, interaction('navigate', b.id)); player.restore(snapshot);
	assert.equal(player.activeFrame.id, a.id); assert.equal(player.canBack, false);
	assert.equal(execute(player, interaction('navigate', generateUuid())), false);
	assert.equal(execute(player, interaction('navigate', a.id)), false);
});

test('Overlay placement and input exclude hidden subtrees and covered screens', () => {
	const click = interaction('back'); const a = screen('Home', [{ ...box('Background'), interactions: [click] }]);
	const dialog = { ...screen('Dialog', [{ ...box('Close'), interactions: [click] }, { ...screen('Hidden', [{ ...box('Invisible'), interactions: [click] }]), visible: false }]), width: 100, height: 200 };
	const player = new InteractionPlayback([a, dialog], a.id);
	execute(player, interaction('overlay', dialog.id, { overlay: { position: 'bottomRight', closeOutside: false, background: true } }));
	assert.deepEqual(player.hotspots.map(shape => shape.name), ['Close']);
	const placed = player.scene.children.at(-1)!; assert.deepEqual([placed.x, placed.y], [290, 644]);
});

function sampleSmart(from: InteractionFrame, to: InteractionFrame, progress: number): InteractionFrame {
	return sampleInteractionTransition(from, to, { ...defaultInteractionTransition, type: 'smart', easing: 'linear' }, progress)[0].shape as InteractionFrame;
}

test('Smart Animate matches hierarchy and names, interpolates geometry and color, and dissolves unmatched layers', () => {
	const from = screen('A', [box('Button', 0), box('Removed')]); const to = screen('B', [{ ...box('Button', 100), width: 160, rotation: 90, fill: '#ffffff', opacity: 0.5 }, box('Added')]);
	const sampled = sampleSmart(from, to, 0.5);
	assert.deepEqual([sampled.children[0].x, sampled.children[0].width, sampled.children[0].rotation, sampled.children[0].fill, sampled.children[0].opacity], [50, 120, 45, '#808080ff', 0.75]);
	assert.deepEqual(sampled.children.slice(1).map(shape => [shape.name, shape.opacity]), [['Added', 0.5], ['Removed', 0.5]]);
	const nested = sampleSmart(screen('A', [screen('Old parent', [box('Same')])]), screen('B', [screen('New parent', [box('Same', 100)])]), 0.5);
	assert.equal(nested.children.length, 2); assert.equal((nested.children[0] as InteractionFrame).children[0].x, 100);
});

test('Smart Animate pairs repeated names per parent and dissolves changed text in place', () => {
	const text = (value: string): CanvasShape => ({ ...box('Label'), kind: 'text', fontSize: 12, text: value });
	const previous = text('First');
	const next = text('Second');
	const from = screen('A', [screen('Group', [box('Duplicate', 10), previous, box('Duplicate', 100)])]);
	const to = screen('B', [screen('Group', [box('Duplicate', 30), next, box('Duplicate', 200)])]);
	for (const t of [0.25, 0.5, 0.75]) {
		const frame = sampleSmart(from, to, t);
		const children = (frame.children[0] as InteractionFrame).children;
		assert.deepEqual(children.map(child => child.x), [10 + 20 * t, 0, 0, 100 + 100 * t]);
		assert.deepEqual(children.slice(1, 3).map(child => [child.id, child.opacity]), [['exit-' + previous.id, 1 - t], [next.id, t]]);
	}
});

test('Interaction transitions have stable endpoints, directional displacement and CSS easing curves', () => {
	const a = { ...screen('A'), x: 0, y: 0 }, b = { ...screen('B'), x: 0, y: 0 };
	for (const type of ['instant', 'dissolve', 'smart', 'moveIn', 'moveOut', 'push', 'slideIn', 'slideOut'] as const) {
		assert.deepEqual(sampleInteractionTransition(a, b, { ...defaultInteractionTransition, type }, 1), [{ shape: b, x: 0, y: 0, opacity: 1 }]);
	}
	const push = sampleInteractionTransition(a, b, { ...defaultInteractionTransition, type: 'push', easing: 'linear' }, 0.5);
	assert.deepEqual(push.map(layer => [layer.x, layer.y]), [[195, 0], [-195, 0]]);
	assert.ok(transitionProgress({ ...defaultInteractionTransition, easing: 'easeIn' }, 0.5) < 0.5); assert.ok(transitionProgress({ ...defaultInteractionTransition, easing: 'easeOut' }, 0.5) > 0.5); assert.ok(Math.abs(transitionProgress({ ...defaultInteractionTransition, easing: 'easeInOut' }, 0.5) - 0.5) < 0.00001);
	assert.equal(flattenCanvasShapes([a, b]).length, 2);
});

test('Flow removal survives saving and overlays cannot duplicate the active page identity', () => {
	using model = new CanvasModel(); const interactionCommands = new InteractionCommands(model); const frame = screen('Home');
	model.replace(documentFromShapes([frame])); interactionCommands.setFlow(frame.id, 'Checkout'); interactionCommands.setFlow(frame.id, undefined);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	const player = new InteractionPlayback([frame], frame.id);
	assert.equal(execute(player, interaction('overlay', frame.id)), false);
	assert.equal(execute(player, interaction('swap', frame.id)), false);
	assert.equal(player.state.overlays.length, 0);
});


test('Draft links remain inert until a URL is entered and nested destinations are rejected', () => {
	const nested = screen('Nested'); const home = { ...screen('Home', [nested]), interactions: [interaction('url', undefined, { url: '' })] };
	const document = documentFromShapes([home]);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(document)), document);
	assert.equal(execute(new InteractionPlayback(document.shapes, home.id), home.interactions[0]), false);
	assert.throws(() => parseCanvasDocument(serializeCanvasDocument(documentFromShapes([{ ...home, interactions: [interaction('navigate', nested.id)] }]))), /interaction/iu);
});

test('Interactive components change only the triggered instance, retain text overrides and restore temporary variants', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const interactionCommands = new InteractionCommands(model);
	const label = { ...box('Label'), kind: 'text' as const, text: 'Default', fontSize: 16 };
	const first: InteractionFrame = { ...screen('Button', [label]), component: { kind: 'main' }, width: 120, height: 40 };
	model.replace(documentFromShapes([first])); const secondId = commands.components.addVariant(first.id)!;
	interactionCommands.connect(new Set([first.id]), secondId);
	const second = flattenCanvasShapes(model.value.shapes).find(shape => shape.id === secondId)!;
	commands.updateShape({ ...second, fill: '#ff0000' });
	const instanceId = commands.components.createInstance(first.id)!;
	const anotherId = commands.components.createInstance(first.id)!;
	const instance = flattenCanvasShapes(model.value.shapes).find(shape => shape.id === instanceId) as InteractionFrame;
	commands.updateShape({ ...instance.children[0], text: 'Custom' } as CanvasShape);
	interactionCommands.setInteractions(instanceId, [...instance.interactions!, interaction('back')]);
	const roots = model.value.shapes; const home = screen('Home', roots.filter(shape => [instanceId, anotherId].includes(shape.id)));
	model.applyEdit([...roots.filter(shape => ![instanceId, anotherId].includes(shape.id)), home]);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	const saved = serializeCanvasDocument(model.value); const player = new InteractionPlayback(model.value.shapes, home.id); const snapshot = player.snapshot();
	const trigger = player.hotspots.find(shape => shape.id === instanceId)!.interactions![0];
	assert.equal(trigger.actions[0].action, 'changeTo'); assert.equal(execute(player, trigger, instanceId), true);
	const changed = flattenCanvasShapes([player.activeFrame]).find(shape => shape.id === instanceId) as InteractionFrame;
	assert.equal(changed.interactions?.at(-1)?.actions[0].action, 'back');
	assert.equal(changed.instance?.componentId, secondId); assert.equal(changed.fill, '#ff0000'); assert.equal((changed.children[0] as typeof label).text, 'Custom');
	assert.equal((flattenCanvasShapes([player.activeFrame]).find(shape => shape.id === anotherId) as InteractionFrame).instance?.componentId, first.id);
	assert.equal(player.canBack, false); player.restore(snapshot);
	assert.equal((flattenCanvasShapes([player.activeFrame]).find(shape => shape.id === instanceId) as InteractionFrame).instance?.componentId, first.id);
	assert.equal(serializeCanvasDocument(model.value), saved);
});


test('Deleting an interaction destination does not turn inherited interactions into instance overrides', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const interactionCommands = new InteractionCommands(model); const target = screen('Target');
	const main: InteractionFrame = { ...screen('Button'), component: { kind: 'main' }, interactions: [interaction('navigate', target.id)] };
	model.replace(documentFromShapes([main, target])); const id = commands.components.createInstance(main.id)!;
	commands.removeShapes(new Set([target.id]));
	assert.equal(model.value.shapes.find(shape => shape.id === id)?.overrides?.includes('interactions') ?? false, false);
	interactionCommands.setInteractions(main.id, [interaction('back')]);
	assert.equal(model.value.shapes.find(shape => shape.id === id)!.interactions![0].actions[0].action, 'back');
});


test('Flow starting points belong to placed instances and survive main edits and reset', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const interactionCommands = new InteractionCommands(model); const main: InteractionFrame = { ...screen('Button'), component: { kind: 'main' } };
	model.replace(documentFromShapes([main])); const id = commands.components.createInstance(main.id)!;
	interactionCommands.setFlow(id, 'Button flow'); commands.updateShape({ ...main, fill: '#ff0000' }); commands.components.reset(id);
	assert.equal(model.value.shapes.find(shape => shape.id === id)!.flowStart, 'Button flow');
	assert.equal(model.value.shapes.find(shape => shape.id === main.id)!.flowStart, undefined);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Interaction expressions preserve variable identities and reject coercion or executable syntax', async () => {
	const { parseInteractionExpression: parse, formatInteractionExpression: format } = await import('../../common/interactionExpression.js');
	const { variables } = interactionResources();
	const expression = parse('count + 1', variables); const renamed = variables.map((variable, index) => index === 0 ? { ...variable, name: 'cart count' } : variable);
	assert.equal(format(expression, renamed), '(`cart count` + 1)'); assert.deepEqual(parse(format(expression, renamed), renamed), expression);
	for (const text of ['count = 5', 'count.toString()', 'true + 1', '3 and true', '"4" == 4', '"x" > "a"', 'constructor()', '1e999', 'unknown + 1', 'count +', '('.repeat(40) + '1' + ')'.repeat(40)]) { assert.throws(() => parse(text, variables), /expression/iu, text); }

});

function interactionResources() {
	const collectionId = generateUuid(), first = generateUuid(), second = generateUuid(), count = generateUuid(), alias = generateUuid();
	return {
		collections: [{ id: collectionId, name: 'State', modes: [{ id: first, name: 'One' }, { id: second, name: 'Two' }], defaultMode: first }], variables: [
			{ id: count, name: 'count', type: 'number' as const, collectionId, values: { [first]: 1, [second]: 20 } },
			{ id: alias, name: 'width', type: 'number' as const, collectionId, values: { [first]: { alias: count }, [second]: { alias: count } } },
		], styles: [], libraries: []
	};
}

test('Interaction chains evaluate conditions after prior writes and yield animations in order', async () => {
	const { parseInteractionExpression: parse } = await import('../../common/interactionExpression.js');
	const resources = interactionResources(), a = screen('Home'), b = screen('Cart'), c = screen('Confirmation');
	const write: InteractionStep = { action: 'setVariable', variableId: resources.variables[0].id, value: parse('count + 1', resources.variables), transition: defaultInteractionTransition };
	const conditional: InteractionStep = {
		action: 'conditional', transition: defaultInteractionTransition, branches: [
			{ condition: parse('count == 2', resources.variables), actions: [{ ...interaction('navigate', b.id).actions[0], transition: { ...defaultInteractionTransition, type: 'smart' } }, interaction('overlay', c.id).actions[0]] },
			{ actions: [interaction('navigate', c.id).actions[0]] },
		]
	};
	const player = new InteractionPlayback([a, b, c], a.id, resources), chain = player.run({ ...interaction('back'), actions: [write, conditional] });
	assert.equal(chain.next().value?.from.id, a.id); assert.equal(player.activeFrame.id, a.id);
	assert.equal(chain.next().value?.transition.type, 'smart'); assert.equal(player.activeFrame.id, b.id); assert.equal(player.state.overlays.length, 0);
	assert.equal(chain.next().value?.from.id, b.id); assert.equal(player.activeFrame.id, c.id); assert.equal(chain.next().done, true);
	const reversed = new InteractionPlayback([a, b, c], a.id, resources);
	execute(reversed, { ...interaction('back'), actions: [conditional, write] }); assert.equal(reversed.activeFrame.id, c.id); assert.equal(reversed.state.overlays.length, 0);
});

test('Interaction writes and modes update bindings and aliases across navigation, reset only on restart or snapshot restore', async () => {
	const { parseInteractionExpression: parse } = await import('../../common/interactionExpression.js');
	const resources = interactionResources(), collection = resources.collections[0], variable = resources.variables[0];
	const a = screen('Home', [{ ...box('Size'), bindings: { width: resources.variables[1].id } }]), b = screen('Other', a.children.map(child => ({ ...child, id: generateUuid() })));
	const doc = documentFromShapes([a, b], { documentId: generateUuid(), artifactId: generateUuid(), resources }), saved = serializeCanvasDocument(doc), player = new InteractionPlayback(doc.shapes, a.id, resources), snapshot = player.snapshot();
	const change = (action: InteractionStep): void => { execute(player, { ...interaction('back'), actions: [action] }); };
	const initial = player.activeFrame;
	assert.equal(initial.children[0].width, 1);
	assert.equal(player.activeFrame, initial);
	assert.equal(player.hotspots, player.hotspots);
	assert.equal(player.scrollRegions, player.scrollRegions);
	change({ action: 'setMode', collectionId: collection.id, modeId: collection.modes[1].id, transition: defaultInteractionTransition }); assert.equal(player.activeFrame.children[0].width, 20);
	change({ action: 'setVariable', variableId: variable.id, value: parse('count + 2', resources.variables), transition: defaultInteractionTransition }); assert.equal(player.activeFrame.children[0].width, 22);
	change(interaction('navigate', b.id).actions[0]); assert.equal(player.activeFrame.children[0].width, 22); change(interaction('back').actions[0]); assert.equal(player.activeFrame.children[0].width, 22);
	player.restore(snapshot); assert.equal(player.activeFrame.children[0].width, 1);
	assert.equal(new InteractionPlayback(doc.shapes, a.id, resources).activeFrame.children[0].width, 1); assert.equal(serializeCanvasDocument(doc), saved);
});

test('Interaction conditionals use the first matching branch, nest, and keep missing references or invalid results inert', async () => {
	const { parseInteractionExpression: parse } = await import('../../common/interactionExpression.js');
	const resources = interactionResources(), a = screen('Home'), b = screen('Yes'), c = screen('Else');
	const nested: InteractionStep = { action: 'conditional', transition: defaultInteractionTransition, branches: [{ condition: parse('count > 0', resources.variables), actions: [interaction('navigate', b.id).actions[0]] }, { actions: [interaction('navigate', c.id).actions[0]] }] };
	const player = new InteractionPlayback([a, b, c], a.id, resources);
	const actions: InteractionStep[] = [{ action: 'setVariable', variableId: resources.variables[0].id, value: parse('1 / 0', resources.variables), transition: defaultInteractionTransition }, { ...nested, branches: [{ condition: parse('count < 0', resources.variables), actions: [] }, { condition: parse('count == 1', resources.variables), actions: [nested] }, { actions: [interaction('navigate', c.id).actions[0]] }] }];
	const effects = [...player.run({ ...interaction('back'), actions })]; assert.equal(effects[0].failed, true); assert.equal(player.activeFrame.id, b.id);
	const unresolved = { ...nested, branches: [{ condition: { kind: 'variable' as const, id: generateUuid() }, actions: [interaction('navigate', c.id).actions[0]] }, { actions: [interaction('navigate', a.id).actions[0]] }] };
	assert.equal([...player.run({ ...interaction('back'), actions: [unresolved] })][0].failed, true); assert.equal(player.activeFrame.id, b.id);
});

test('Action trees round trip, freeze, remap conditional wires on duplication, and remove only deleted target actions', async () => {
	const { parseInteractionExpression: parse } = await import('../../common/interactionExpression.js');
	const resources = interactionResources(), b = screen('Target'), c = screen('Other');
	const nested: InteractionStep = { action: 'conditional', transition: defaultInteractionTransition, branches: [{ condition: parse('count > 0', resources.variables), actions: [interaction('navigate', b.id).actions[0], interaction('overlay', c.id).actions[0]] }, { actions: [] }] };
	const a = { ...screen('Home'), interactions: [{ ...interaction('back'), actions: [nested, interaction('url', undefined, { url: 'https://example.com' }).actions[0]] }] };
	using model = new CanvasModel(); model.replace(documentFromShapes([a, b, c], { documentId: generateUuid(), artifactId: generateUuid(), resources })); const commands = new DocumentCommands(model);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	assert.ok(Object.isFrozen(model.value.shapes[0].interactions![0].actions[0].branches![0].condition));
	const copies = commands.duplicate(new Set([a.id, b.id])); const copied = model.value.shapes.find(shape => shape.id === copies[0])!;
	assert.deepEqual(copied.interactions![0].actions[0].branches![0].actions.map(action => action.destination), [copies[1], c.id]);
	commands.removeShapes(new Set([b.id])); assert.equal(model.value.shapes[0].interactions![0].actions[0].branches![0].actions.length, 1); assert.equal(model.value.shapes[0].interactions![0].actions.length, 2);
	model.undo(); assert.equal(model.value.shapes[0].interactions![0].actions[0].branches![0].actions.length, 2);
});

test('Interaction persistence migrates single actions and rejects malformed action trees, expressions and spring parameters', () => {
	const resources = interactionResources(), b = screen('Target'), a = { ...screen('Home'), interactions: [interaction('navigate', b.id)] }, doc = documentFromShapes([a, b], { documentId: generateUuid(), artifactId: generateUuid(), resources });
	const raw = () => JSON.parse(serializeCanvasDocument(doc));
	const legacy = raw(), item = legacy.artifacts[doc.artifactId].objects[a.id].interactions[0]; Object.assign(item, item.actions[0]); delete item.actions;
	assert.deepEqual(parseCanvasDocument(JSON.stringify(legacy)), doc);
	for (const mutate of [
		(item: any) => { item.actions = []; },
		(item: any) => { item.actions[0].transition.easing = 'spring'; },
		(item: any) => { item.actions[0].transition.spring = { mass: 0, stiffness: 100, damping: 10, initialVelocity: 0 }; },
		(item: any) => { item.actions[0] = { action: 'conditional', transition: defaultInteractionTransition, branches: [{ actions: [] }] }; },
		(item: any) => { item.actions[0] = { action: 'conditional', transition: defaultInteractionTransition, branches: [{ condition: { kind: 'literal', value: 5 }, actions: [] }] }; },
		(item: any) => { item.actions[0] = { action: 'setVariable', transition: defaultInteractionTransition, variableId: resources.variables[0].id, value: { kind: 'literal', value: true } }; },
		(item: any) => { item.actions[0] = { action: 'setVariable', transition: defaultInteractionTransition, variableId: resources.variables[0].id, value: { kind: 'call', value: 'alert(1)' } }; },
		(item: any) => { const leaf = item.actions[0]; for (let i = 0; i < 18; i++) { item.actions = [{ action: 'conditional', transition: defaultInteractionTransition, branches: [{ condition: { kind: 'literal', value: true }, actions: item.actions }] }]; } assert.ok(leaf); },
	]) { const value = raw(); mutate(value.artifacts[doc.artifactId].objects[a.id].interactions[0]); assert.throws(() => parseCanvasDocument(JSON.stringify(value)), /interaction|expression/iu); }
});

test('Custom springs handle under, critical and over damping, preserve overshoot and derive mass-dependent duration', async () => {
	const { springProgress, interactionTransitionDuration } = await import('../../common/interactionPlayback.js');
	const base = { mass: 1, stiffness: 100, damping: 8, initialVelocity: 0 };
	assert.equal(springProgress(0, base), 0); assert.ok(springProgress(0.35, base) > 1);
	for (const damping of [8, 20, 45]) { for (const initialVelocity of [-4, 0, 5]) { const spring = { ...base, damping, initialVelocity }; assert.ok(Number.isFinite(springProgress(0.2, spring))); assert.ok(Math.abs(springProgress(20, spring) - 1) < 0.001); } }
	assert.ok(springProgress(0.05, { ...base, initialVelocity: 5 }) > springProgress(0.05, base));
	const transition = { ...defaultInteractionTransition, type: 'smart' as const, easing: 'spring' as const, spring: base };
	const duration = interactionTransitionDuration(transition); assert.ok(duration > 300); assert.ok(interactionTransitionDuration({ ...transition, spring: { ...base, mass: 2 } }) > duration);
	const a = screen('A', [box('Layer', 0)]), b = screen('B', [{ ...box('Layer', 100), fill: '#ffffff' }]);
	const sample = sampleInteractionTransition(a, b, transition, 350 / duration)[0].shape as InteractionFrame;
	assert.ok(sample.children[0].x > 100); assert.match(sample.children[0].fill, /^#[0-9a-f]{8}$/u); assert.equal(sample.children[0].opacity, 1);
	assert.deepEqual(sampleInteractionTransition(a, b, transition, 1)[0].shape, b);
});

test('Variable dimensions reflow constraints without accumulating geometry changes', () => {
	const resources = interactionResources(), variable = resources.variables[0], child = { ...box('Trailing'), x: 70, width: 10, constraints: { horizontal: 'end' as const, vertical: 'start' as const } };
	const a = { ...screen('Home', [child]), width: 100, bindings: { width: variable.id } };
	const player = new InteractionPlayback([a], a.id, resources);
	execute(player, { ...interaction('back'), actions: [{ action: 'setVariable', variableId: variable.id, value: { kind: 'literal', value: 200 }, transition: defaultInteractionTransition }] });
	assert.equal(player.activeFrame.children[0].x, 170); assert.equal(player.scene.children[0].x, 170); assert.equal(player.scene.children[0].x, 170);
});

test('Deleting a referenced variable mode leaves a saveable inert action and undo restores the mode', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model), resources = interactionResources(), a = screen('Home'), collection = resources.collections[0], modeId = collection.modes[1].id;
	const trigger: CanvasInteraction = { ...interaction('back'), actions: [{ action: 'setMode', collectionId: collection.id, modeId, transition: defaultInteractionTransition }] };
	model.replace(documentFromShapes([{ ...a, interactions: [trigger] }], { documentId: generateUuid(), artifactId: generateUuid(), resources }));
	commands.resources.deleteMode(collection.id, modeId);
	const saved = serializeCanvasDocument(model.value); assert.deepEqual(JSON.parse(serializeCanvasDocument(parseCanvasDocument(saved))), JSON.parse(saved));
	assert.equal([...new InteractionPlayback(model.value.shapes, a.id, model.value.resources).run(trigger)][0].failed, true);
	model.undo(); assert.equal([...new InteractionPlayback(model.value.shapes, a.id, model.value.resources).run(trigger)][0].failed, undefined);
});

test('Interaction scrolling clamps both axes, separates nested viewports, and chains unused wheel distance', () => {
	const inner = { ...screen('List', [{ ...box('End'), x: 500, y: 400 }]), width: 200, height: 100, y: 50, overflowDirection: 'both' as const };
	const outer = { ...screen('Page', [inner, { ...box('Footer'), y: 900 }]), height: 200, overflowDirection: 'vertical' as const };
	const player = new InteractionPlayback([outer], outer.id);
	assert.equal(player.scrollBy(inner.id, { x: 900, y: 600 }), true);
	assert.deepEqual(player.scrollOffset(inner.id), { x: 380, y: 340 });
	assert.deepEqual(player.scrollOffset(outer.id), { x: 0, y: 260 });
	assert.deepEqual([(player.scene.children[0] as InteractionFrame).children[0].x, (player.scene.children[0] as InteractionFrame).children[0].y], [120, 60]);
	player.scrollBy(inner.id, { x: -900, y: -1000 });
	assert.deepEqual(player.scrollOffset(inner.id), { x: 0, y: 0 }); assert.deepEqual(player.scrollOffset(outer.id), { x: 0, y: 0 });
	assert.equal(player.scrollBy(outer.id, { x: 100, y: 0 }), false);
	assert.equal(outer.children[0].y, 50);
});

test('Fixed layers stay above content and sticky layers stop at the viewport and direct parent edges', () => {
	const fixed = { ...box('Fixed'), y: 10, scrollPosition: 'fixed' as const };
	const sticky = { ...box('Sticky'), y: 50, scrollPosition: 'sticky' as const };
	const nestedSticky = { ...box('Nested sticky'), y: 20, scrollPosition: 'sticky' as const };
	const parent = { ...screen('Section', [nestedSticky]), y: 100, height: 300, clip: false };
	const page = { ...screen('Page', [fixed, sticky, parent, { ...box('Footer'), y: 900 }]), height: 200, overflowDirection: 'vertical' as const };
	const player = new InteractionPlayback([page], page.id);
	player.scrollBy(page.id, { x: 0, y: 150 });
	const find = (id: string) => flattenCanvasShapes([player.scene]).find(shape => shape.id === id)!;
	assert.equal(find(fixed.id).y, 10); assert.equal(player.scene.children.at(-1)!.id, fixed.id);
	assert.equal(find(sticky.id).y, 0); assert.equal(find(parent.id).y + find(nestedSticky.id).y, 0);
	player.scrollBy(page.id, { x: 0, y: 250 });
	assert.equal(find(sticky.id).y, 0); assert.equal(find(parent.id).y + find(nestedSticky.id).y, -40);
	assert.equal(player.scene.children.findIndex(shape => shape.id === sticky.id), 0);
	player.scrollEdge(page.id, false); assert.equal(find(sticky.id).y, 50); assert.equal(find(nestedSticky.id).y, 20);
});

test('Horizontal scrolling leaves sticky positioning inactive and fixed positioning cancels both axes', () => {
	const sticky = { ...box('Sticky', 80), scrollPosition: 'sticky' as const }, fixed = { ...box('Fixed', 60), scrollPosition: 'fixed' as const };
	const page = { ...screen('Horizontal', [sticky, fixed, box('End', 900)]), width: 200, overflowDirection: 'horizontal' as const };
	const player = new InteractionPlayback([page], page.id); player.scrollBy(page.id, { x: 150, y: 500 });
	assert.deepEqual(player.scrollOffset(page.id), { x: 150, y: 0 }); assert.deepEqual([player.scene.children[0].x, player.scene.children[0].y], [-70, 20]);
	assert.deepEqual([player.scene.children.at(-1)!.x, player.scene.children.at(-1)!.y], [60, 20]);
});

test('Scroll to resolves nested viewports, scaled groups and conditional chains without rewriting authored geometry', async () => {
	const { interactionScrollTargets } = await import('../../common/interactionScroll.js');
	const target = { ...box('Target'), x: 20, y: 50 };
	const group: CanvasShape = { ...box('Group'), kind: 'group', x: 10, y: 300, width: 200, height: 200, contentWidth: 100, contentHeight: 100, children: [target] };
	const source = box('Button'), page = { ...screen('Page', [source, group, { ...box('Footer'), y: 1000 }]), height: 200, overflowDirection: 'vertical' as const };
	const targets = interactionScrollTargets([page], source.id)!;
	assert.equal(targets.choices(undefined).some(shape => shape.id === target.id), false);
	assert.equal(targets.has(target.id), true);
	assert.equal(targets.has(source.id), false);
	assert.equal(targets.choices(target.id).at(-1)?.id, target.id);
	const inherited = { ...target, sourceId: generateUuid() };
	const instance = { ...page, children: [source, { ...group, children: [inherited] }] };
	const choices = interactionScrollTargets([instance], source.id)!.choices(inherited.sourceId);
	assert.equal(choices.at(-1)?.id, inherited.sourceId);
	assert.equal(choices.at(-1)?.name, target.name);
	const player = new InteractionPlayback([page], page.id);
	const action = interaction('scrollTo', target.id, { transition: { ...defaultInteractionTransition, type: 'scroll' } }).actions[0];
	const chain = { ...interaction('back'), actions: [{ action: 'conditional' as const, transition: defaultInteractionTransition, branches: [{ condition: { kind: 'literal' as const, value: true }, actions: [action] }] }] };
	const effect = [...player.run(chain, source.id)][0]; assert.ok(effect.scroll); assert.equal(effect.transition.type, 'scroll');
	assert.equal(player.scrollOffset(page.id).y, 400); assert.equal(group.y, 300);
	const inner = { ...screen('Inner', [{ ...target, y: 300 }]), y: 100, width: 200, height: 100, overflowDirection: 'vertical' as const };
	const outer = { ...page, children: [inner, { ...box('Footer'), y: 1000 }] }, nested = new InteractionPlayback([outer], outer.id);
	execute(nested, interaction('scrollTo', target.id));
	assert.equal(nested.scrollOffset(inner.id).y, 240); assert.equal(nested.scrollOffset(outer.id).y, 160);
});

test('Scroll positions survive navigation and snapshots, match frame families, and reset destinations recursively', () => {
	const make = (name: string) => ({ ...screen(name, [{ ...screen('List', [{ ...box('Row'), y: 800 }]), height: 100, overflowDirection: 'vertical' as const }, { ...box('Footer'), y: 1000 }]), height: 200, overflowDirection: 'vertical' as const });
	const a = make('Checkout / Empty'), b = make('Checkout / Complete'), c = make('Unrelated');
	const player = new InteractionPlayback([a, b, c], a.id);
	player.scrollBy(a.children[0].id, { x: 0, y: 100 }); player.scrollBy(a.id, { x: 0, y: 200 }); const snapshot = player.snapshot();
	execute(player, interaction('navigate', b.id)); assert.equal(player.scrollOffset(b.id).y, 200); assert.equal(player.scrollOffset(b.children[0].id).y, 100);
	execute(player, interaction('navigate', c.id)); assert.equal(player.scrollOffset(c.id).y, 0);
	execute(player, interaction('back')); assert.equal(player.scrollOffset(b.id).y, 200);
	execute(player, interaction('navigate', a.id, { resetScroll: true })); assert.equal(player.scrollOffset(a.id).y, 0); assert.equal(player.scrollOffset(a.children[0].id).y, 0);
	player.restore(snapshot); assert.equal(player.scrollOffset(a.id).y, 200); assert.equal(player.scrollOffset(a.children[0].id).y, 100);
	execute(player, interaction('navigate', a.id, { resetScroll: true })); assert.equal(player.scrollOffset(a.id).y, 0);
});

test('Scroll settings, deep wires and target deletion save, duplicate and undo through the document owner', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const interactionCommands = new InteractionCommands(model), target = { ...box('End'), y: 900 }, source = box('Jump'), page = { ...screen('Page', [source, target]), height: 200 };
	model.replace(documentFromShapes([page])); interactionCommands.setScroll(page.id, { overflowDirection: 'vertical' }); interactionCommands.setScroll(source.id, { scrollPosition: 'fixed' });
	interactionCommands.connect(new Set([source.id]), target.id);
	const find = (id: string) => flattenCanvasShapes(model.value.shapes).find(shape => shape.id === id)!;
	assert.equal(find(source.id).interactions![0].actions[0].action, 'scrollTo'); assert.equal((find(page.id) as InteractionFrame).children.at(-1)!.id, source.id);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	const copied = commands.duplicate(new Set([page.id]))[0], copy = find(copied) as InteractionFrame;
	const copiedTarget = copy.children.find(shape => shape.name === 'End')!; assert.equal(copy.children.at(-1)!.interactions![0].actions[0].destination, copiedTarget.id);
	commands.removeShapes(new Set([target.id])); assert.equal(find(source.id).interactions!.length, 0);
	model.undo(); assert.equal(find(source.id).interactions![0].actions[0].destination, target.id);
});

test('Auto layout excludes absolute fixed layers from flow and hug sizes and applies their resize constraints', () => {
	using model = new CanvasModel(); const interactionCommands = new InteractionCommands(model);
	const normal = { ...box('Row'), height: 60 }, fixed = { ...box('Toolbar'), x: 120, y: 10, width: 50, constraints: { horizontal: 'end' as const, vertical: 'start' as const } };
	const page: InteractionFrame = { ...screen('Page', [normal, fixed]), width: 200, height: 200, autoLayout: { direction: 'vertical', gap: 0, padding: { top: 0, right: 0, bottom: 0, left: 0 }, align: 'start', justify: 'start', width: 'fixed', height: 'hug' } };
	model.replace(documentFromShapes([page]));
	interactionCommands.setScroll(fixed.id, { scrollPosition: 'fixed' }); assert.equal(flattenCanvasShapes(model.value.shapes).find(shape => shape.id === fixed.id)!.scrollPosition, 'scroll');
	interactionCommands.setScroll(fixed.id, { layoutPositioning: 'absolute', scrollPosition: 'fixed' });
	const current = model.value.shapes[0] as InteractionFrame; assert.equal(current.height, 60);
	const old = current.children.find(shape => shape.id === fixed.id)!; model.applyEdit([{ ...current, width: 300 }]);
	const resized = (model.value.shapes[0] as InteractionFrame).children.find(shape => shape.id === fixed.id)!; assert.equal(resized.x, old.x + 100);
	interactionCommands.setScroll(fixed.id, { layoutPositioning: 'auto' }); assert.equal((model.value.shapes[0] as InteractionFrame).height, 100);
});

test('Scroll file validation rejects unknown directions, object overflow, cross-screen targets and invalid animation types', () => {
	const target = { ...box('End'), y: 900 }, page = { ...screen('Page', [target]), overflowDirection: 'vertical' as const, interactions: [interaction('scrollTo', target.id)] }, other = screen('Other');
	const document = documentFromShapes([page, other]);
	for (const change of [
		(objects: any) => { objects[page.id].overflowDirection = 'diagonal'; },
		(objects: any) => { objects[target.id].overflowDirection = 'vertical'; },
		(objects: any) => { objects[target.id].scrollPosition = 'floating'; },
		(objects: any) => { objects[target.id].layoutPositioning = 'relative'; },
		(objects: any) => { objects[page.id].interactions[0].actions[0].destination = other.id; },
		(objects: any) => { objects[page.id].interactions[0].actions[0].transition.type = 'push'; },
		(objects: any) => { objects[page.id].interactions[0].actions[0].resetScroll = true; },
	]) { const raw = JSON.parse(serializeCanvasDocument(document)); change(raw.artifacts[document.artifactId].objects); assert.throws(() => parseCanvasDocument(JSON.stringify(raw)), /interaction/iu); }
});

test('Interaction clipping removes offscreen keyboard hotspots and exposes them after scroll', () => {
	const hidden = { ...box('Offscreen'), y: 800, interactions: [interaction('back')] }, fixed = { ...box('Pinned'), scrollPosition: 'fixed' as const, interactions: [interaction('back')] };
	const page = { ...screen('Page', [hidden, fixed]), height: 200, overflowDirection: 'vertical' as const }, player = new InteractionPlayback([page], page.id);
	assert.deepEqual(player.hotspots.map(shape => shape.name), ['Pinned']); player.scrollEdge(page.id, true); assert.deepEqual(player.hotspots.map(shape => shape.name), ['Offscreen', 'Pinned']);
});

test('Scroll to inherited component targets resolves the placed instance and saves source references', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model);
	const target = { ...box('End'), y: 900 }, button = { ...box('Jump'), scrollPosition: 'fixed' as const, interactions: [interaction('scrollTo', target.id)] };
	const main: InteractionFrame = { ...screen('List', [button, target]), height: 200, overflowDirection: 'vertical', component: { kind: 'main' } };
	model.replace(documentFromShapes([main])); const first = commands.components.createInstance(main.id)!, second = commands.components.createInstance(main.id)!;
	const saved = serializeCanvasDocument(model.value); assert.deepEqual(parseCanvasDocument(saved), model.value);
	const player = new InteractionPlayback(model.value.shapes, first), source = player.activeFrame.children.find(shape => shape.sourceId === button.id)!;
	execute(player, source.interactions![0], source.id); assert.equal(player.scrollOffset(first).y, 740);
	execute(player, interaction('navigate', second)); assert.equal(player.scrollOffset(second).y, 740); // Same-name screens share positions.
	execute(player, interaction('navigate', first, { resetScroll: true })); assert.equal(player.scrollOffset(first).y, 0);
	assert.equal(serializeCanvasDocument(model.value), saved);
});

test('Scroll ranges ignore fixed overflow and clipped nested contents; rotated input follows local axes', async () => {
	const { interactionScrollRange } = await import('../../common/interactionScroll.js');
	const fixed = { ...box('Fixed'), y: 1000, scrollPosition: 'fixed' as const }, clipped = { ...screen('Clipped', [{ ...box('Hidden overflow'), y: 2000 }]), height: 100 };
	const page = { ...screen('Page', [fixed, clipped]), height: 200, overflowDirection: 'vertical' as const };
	assert.deepEqual(interactionScrollRange(page), { x: 0, y: 0 });
	const inner = { ...clipped, rotation: 90, overflowDirection: 'vertical' as const }, outer = { ...page, children: [inner] }, player = new InteractionPlayback([outer], outer.id);
	player.scrollBy(inner.id, { x: -80, y: 0 }); assert.ok(Math.abs(player.scrollOffset(inner.id).y - 80) < 1e-8); assert.equal(player.scrollOffset(outer.id).y, 0);
});

test('Moving a scroll target across screens removes the invalid wire and undo restores it', () => {
	using model = new CanvasModel(); const target = { ...box('End'), y: 900 }, source = { ...box('Jump'), interactions: [interaction('scrollTo', target.id)] };
	const page = { ...screen('Page', [source, target]), overflowDirection: 'vertical' as const }, other = screen('Other'); model.replace(documentFromShapes([page, other]));
	model.applyEdit([{ ...page, children: [source] }, { ...other, children: [target] }]);
	assert.equal((model.value.shapes[0] as InteractionFrame).children[0].interactions!.length, 0); assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
	model.undo(); assert.equal((model.value.shapes[0] as InteractionFrame).children[0].interactions![0].actions[0].destination, target.id);
});
