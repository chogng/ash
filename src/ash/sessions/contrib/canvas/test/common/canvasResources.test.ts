import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { DocumentCommands } from '../../common/commands/documentCommands.js';
import { connectorRoute } from '../../common/model/canvasConnectors.js';
import { canvasPathGeometry } from '../../common/model/canvasVector.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../common/model/canvasShapes.js';
import { createCanvasVariableResolver, getCanvasResourceCatalog, type CanvasLibrary } from '../../common/model/canvasResources.js';
import { hitTestCanvasShapes } from '../../common/engine/wasmCanvasScene.js';

type Frame = Extract<CanvasShape, { kind: 'frame'; }>;
type Text = Extract<CanvasShape, { kind: 'text'; }>;
function rectangle(): CanvasShape { return { id: generateUuid(), kind: 'rectangle', x: 0, y: 0, width: 100, height: 40, rotation: 0, fill: '#808080' }; }
function frame(children: readonly CanvasShape[]): Frame { return { ...rectangle(), kind: 'frame', children, clip: false }; }
function text(): Text { return { ...rectangle(), kind: 'text', text: 'Label', fontSize: 16 }; }
function find<T extends CanvasShape = CanvasShape>(model: CanvasModel, id: string): T { return flattenCanvasShapes(model.value.shapes).find(shape => shape.id === id) as T; }
function roundTrip(model: CanvasModel): void { assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value); }
function library(model: CanvasModel, version = 'a'.repeat(64)): CanvasLibrary { return { id: model.value.documentId, name: 'UI', uri: 'file:///ui.ash-design-library', version, enabled: true, document: model.value }; }

test('Library version identity ignores property order and rejects changed metadata atomically', () => {
	using model = new CanvasModel();
	const resources = new DocumentCommands(model).resources;
	const sha256 = 'a'.repeat(64), path = 'assets/' + sha256, id = generateUuid();
	const mediaType = 'image/png' as const;
	const asset = { id: generateUuid(), name: 'Picture', versions: [{ id, sha256, path, mediaType, width: 8, height: 8 }] };
	const source = documentFromShapes([], undefined, [asset]);
	const publication = (width: number, version: string): CanvasLibrary => ({
		id: source.documentId, name: 'UI', uri: 'file:///ui.ash-design-library', enabled: true, version: version.repeat(64),
		document: documentFromShapes([], source, [{ ...asset, versions: [{ id, width, height: 8, mediaType, sha256, path }] }]),
	});
	resources.acceptLibrary({ ...publication(8, 'a'), document: source });
	resources.acceptLibrary(publication(8, 'b'));
	assert.equal(resources.value.libraries[0].version, 'b'.repeat(64));
	assert.deepEqual(model.value.assets, [asset]);
	const accepted = model.value;
	assert.throws(() => resources.acceptLibrary(publication(9, 'c')), /conflicting resource identities/);
	assert.equal(model.value, accepted);
	model.undo();
	assert.equal(resources.value.libraries[0].version, 'a'.repeat(64));
});

test('Removing alias dependencies and styles preserves unrelated layer identities', () => {
	using model = new CanvasModel();
	const resources = new DocumentCommands(model).resources;
	const a = rectangle(), b = rectangle();
	model.applyEdit([a, b]);
	const collection = resources.addCollection('Theme');
	const mode = resources.value.collections[0].defaultMode;
	const source = resources.addVariable(collection, 'Source', 'color');
	const alias = resources.addVariable(collection, 'Alias', 'color');
	resources.setVariableValue(alias, mode, { alias: source });
	resources.bind(new Set([a.id]), 'fill', alias);
	const style = resources.createStyle(find(model, a.id), 'fill', 'Paint');
	const independent = resources.addVariable(resources.addCollection('Separate'), 'Accent', 'color');
	resources.bind(new Set([b.id]), 'fill', independent);
	const second = resources.createStyle(find(model, b.id), 'fill', 'Independent paint');
	const untouched = find(model, b.id);
	resources.deleteVariable(source);
	assert.equal(find(model, b.id), untouched);
	model.undo();
	assert.equal(find(model, a.id).styleBindings?.fill, style);
	resources.deleteStyle(style);
	assert.equal(find(model, b.id), untouched);
	resources.deleteCollection(collection);
	assert.equal(find(model, b.id), untouched);
	assert.equal(resources.value.styles.find(item => item.id === second)?.bindings?.fill, independent);
	roundTrip(model);
});

test('Layer validation rejects unknown bindings and properties outside their supported layer kind', () => {
	const id = generateUuid();
	for (const fields of [
		{ bindings: { unknown: id } },
		{ bindings: { text: id } },
		{ bindings: { gap: id } },
		{ styleBindings: { grid: id } },
		{ variableModes: { [id]: 'bad' } },
		{ layoutGuide: { size: 4, color: '#000000' } },
	]) {
		const input = { version: 1, shapes: [{ ...rectangle(), ...fields }] };
		assert.throws(() => parseCanvasDocument(JSON.stringify(input)), /Invalid design resource/u);
	}
});

test('Design variables inherit collection modes through frames, aliases and styles, including reload and undo', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const resources = commands.resources;
	const a = rectangle(); const b = rectangle(); const parent = frame([a, frame([b])]); model.applyEdit([parent]);
	const collection = resources.addCollection('Theme'); const light = resources.value.collections[0].defaultMode; const dark = resources.addMode(collection, 'Dark');
	const color = resources.addVariable(collection, 'Colors/Primary', 'color');
	resources.setVariableValue(color, light, '#ffffff'); resources.setVariableValue(color, dark, '#111111');
	const alias = resources.addVariable(collection, 'Semantic/Surface', 'color');
	resources.setVariableValue(alias, light, { alias: color }); resources.setVariableValue(alias, dark, { alias: color });
	resources.bind(new Set([a.id, b.id]), 'fill', alias);
	const style = resources.createStyle(find(model, a.id), 'fill', 'Surface'); resources.applyStyle(new Set([b.id]), 'fill', style);
	resources.setMode(new Set([parent.id]), collection, dark);
	assert.equal(find(model, a.id).fill, '#111111'); assert.equal(find(model, b.id).fill, '#111111');
	resources.setMode(new Set([b.id]), collection, light); assert.equal(find(model, b.id).fill, '#ffffff');
	resources.setVariableValue(color, dark, '#222222'); assert.equal(find(model, a.id).fill, '#222222'); assert.equal(find(model, b.id).fill, '#ffffff');
	model.undo(); assert.equal(find(model, a.id).fill, '#111111'); model.redo();
	roundTrip(model); const persisted = model.value; model.replace(parseCanvasDocument(serializeCanvasDocument(persisted))); assert.deepEqual(model.value, persisted);
	assert.ok(Object.isFrozen(model.value.resources!.variables[0].values));
});

test('Design variable aliases reject cross-type and cyclic dependencies before committing history', () => {
	using model = new CanvasModel(); const resources = new DocumentCommands(model).resources;
	const collection = resources.addCollection('Theme'); const mode = resources.value.collections[0].defaultMode;
	const first = resources.addVariable(collection, 'First', 'number'); const second = resources.addVariable(collection, 'Second', 'number'); const color = resources.addVariable(collection, 'Color', 'color');
	resources.setVariableValue(first, mode, { alias: second }); const before = serializeCanvasDocument(model.value); const version = model.version;
	assert.throws(() => resources.setVariableValue(second, mode, { alias: first }), /circular/u);
	assert.throws(() => resources.setVariableValue(second, mode, { alias: color }), /Invalid design resource/u);
	assert.equal(model.version, version); assert.equal(serializeCanvasDocument(model.value), before);
});

test('Design boolean and numeric variables drive hidden children, auto layout and hit testing', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const resources = commands.resources;
	const a = rectangle(); const b = rectangle();
	const parent: Frame = { ...frame([a, b]), width: 400, autoLayout: { direction: 'horizontal', gap: 10, padding: { top: 0, bottom: 0, left: 0, right: 0 }, align: 'start', justify: 'start', width: 'hug', height: 'hug' } }; model.applyEdit([parent]);
	const collection = resources.addCollection('Layout'); const mode = resources.value.collections[0].defaultMode;
	const gap = resources.addVariable(collection, 'Gap', 'number'); resources.setVariableValue(gap, mode, 24); resources.bind(new Set([parent.id]), 'gap', gap);
	assert.equal(find(model, b.id).x, 124); assert.equal(find(model, parent.id).width, 224);
	const visible = resources.addVariable(collection, 'Show first', 'boolean'); resources.bind(new Set([a.id]), 'visible', visible); resources.setVariableValue(visible, mode, false);
	assert.equal(find(model, b.id).x, 0); assert.equal(find(model, parent.id).width, 100); assert.equal(find<Frame>(model, parent.id).children.length, 2);
	assert.equal(hitTestCanvasShapes(model.value.shapes, { x: 5, y: 5 })?.id, b.id);
	resources.setVariableValue(visible, mode, true); assert.equal(find(model, b.id).x, 124); roundTrip(model);
});

test('Design direct edits detach just their variable property and retain literal values on deletion', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const resources = commands.resources; const shape = rectangle(); model.applyEdit([shape]);
	const collection = resources.addCollection('Sizes'); const mode = resources.value.collections[0].defaultMode; const width = resources.addVariable(collection, 'Width', 'number');
	resources.setVariableValue(width, mode, 220); resources.bind(new Set([shape.id]), 'width', width); resources.bind(new Set([shape.id]), 'height', width);
	commands.updateShape({ ...find(model, shape.id), width: 150 }); resources.setVariableValue(width, mode, 180);
	assert.equal(find(model, shape.id).width, 150); assert.equal(find(model, shape.id).height, 180); assert.equal(find(model, shape.id).bindings?.width, undefined);
	resources.deleteVariable(width); assert.equal(find(model, shape.id).height, 180); assert.deepEqual(find(model, shape.id).bindings, {}); roundTrip(model);
});

test('Design deleting modes and collections preserves materialized values and rewrites dependent aliases', () => {
	using model = new CanvasModel(); const resources = new DocumentCommands(model).resources;
	const collection = resources.addCollection('Base'); const mode = resources.value.collections[0].defaultMode; const dark = resources.addMode(collection, 'Dark');
	const number = resources.addVariable(collection, 'Number', 'number'); resources.setVariableValue(number, mode, 42); resources.setVariableValue(number, dark, 84);
	const semantic = resources.addCollection('Semantic'); const semanticMode = resources.value.collections[1].defaultMode; const alias = resources.addVariable(semantic, 'Alias', 'number'); resources.setVariableValue(alias, semanticMode, { alias: number });
	resources.setMode(new Set(), collection, dark); assert.equal(createCanvasVariableResolver(getCanvasResourceCatalog(resources.value))(alias, resources.value.modes), 84);
	resources.deleteMode(collection, dark); assert.equal(resources.value.modes?.[collection], undefined); assert.equal(createCanvasVariableResolver(getCanvasResourceCatalog(resources.value))(alias), 42);
	resources.deleteCollection(collection); assert.equal(createCanvasVariableResolver(getCanvasResourceCatalog(resources.value))(alias), 42); assert.equal(resources.value.variables.length, 1); roundTrip(model);
});

test('Design paint, text, effect and guide styles update references atomically and detach without visual changes', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const resources = commands.resources; const a = text(); const b = text(); const board = frame([]); model.applyEdit([a, b, board]);
	const style = resources.createStyle(a, 'text', 'Body'); resources.applyStyle(new Set([b.id]), 'text', style);
	commands.updateShape({ ...find<Text>(model, a.id), fontSize: 28, fontFamily: 'serif', fontWeight: 700, lineHeight: 36, letterSpacing: 2 });
	assert.equal(find(model, a.id).styleBindings?.text, undefined);
	resources.updateStyle(style, find(model, a.id)); assert.equal(find<Text>(model, b.id).fontSize, 28); assert.equal(find<Text>(model, b.id).fontFamily, 'serif');
	resources.deleteStyle(style); assert.equal(find<Text>(model, b.id).fontWeight, 700); assert.equal(find(model, b.id).styleBindings?.text, undefined);
	commands.updateShape({ ...find(model, a.id), effects: { x: 1, y: 2, blur: 8, color: '#00000040' } }); const effect = resources.createStyle(find(model, a.id), 'effect', 'Shadow'); resources.applyStyle(new Set([b.id]), 'effect', effect);
	assert.deepEqual(find(model, b.id).effects, find(model, a.id).effects);
	commands.updateShape({ ...find<Frame>(model, board.id), layoutGuide: { size: 8, color: '#ff000040' } }); resources.createStyle(find(model, board.id), 'grid', 'Grid');
	roundTrip(model); model.undo(); assert.equal(resources.value.styles.length, 1); model.redo(); assert.equal(resources.value.styles.length, 2);
});

test('Design resource changes preserve literal instance overrides and instance mode choices', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const resources = commands.resources;
	const label = text(); const source: Frame = { ...frame([label]), component: { kind: 'main' } }; model.applyEdit([source]);
	const collection = resources.addCollection('Theme'); const mode = resources.value.collections[0].defaultMode; const dark = resources.addMode(collection, 'Dark'); const color = resources.addVariable(collection, 'Color', 'color');
	resources.setVariableValue(color, mode, '#ff0000'); resources.setVariableValue(color, dark, '#000000'); resources.bind(new Set([label.id]), 'fill', color);
	const instance = commands.components.createInstance(source.id)!; const child = find<Frame>(model, instance).children[0].id;
	resources.setMode(new Set([instance]), collection, dark); assert.equal(find(model, child).fill, '#000000');
	commands.updateShape({ ...find(model, child), fill: '#00ff00' }); resources.setVariableValue(color, dark, '#333333');
	assert.equal(find(model, child).fill, '#00ff00'); commands.components.reset(child); assert.equal(find(model, child).fill, '#333333'); roundTrip(model);
});

test('Design libraries accept explicit versions, reuse component variants and preserve instance overrides and history', () => {
	using source = new CanvasModel(); const author = new DocumentCommands(source); const label = text(); const main: Frame = { ...frame([label]), name: 'Button', component: { kind: 'main' } }; source.applyEdit([main]);
	const collection = author.resources.addCollection('Theme'); const mode = author.resources.value.collections[0].defaultMode; const color = author.resources.addVariable(collection, 'Brand', 'color'); author.resources.setVariableValue(color, mode, '#ff0000'); author.resources.bind(new Set([label.id]), 'fill', color);
	using consumer = new CanvasModel(); const commands = new DocumentCommands(consumer); commands.resources.acceptLibrary(library(source));
	const id = commands.components.createInstance(main.id)!; const child = find<Frame>(consumer, id).children[0].id;
	assert.equal(find(consumer, child).fill, '#ff0000'); assert.equal(commands.components.preparePush(id), undefined);
	commands.updateShape({ ...find<Text>(consumer, child), text: 'Custom' });
	author.resources.setVariableValue(color, mode, '#0000ff'); author.updateShape({ ...find<Text>(source, label.id), text: 'Published' });
	assert.equal(find(consumer, child).fill, '#ff0000');
	commands.resources.acceptLibrary(library(source, 'b'.repeat(64)));
	assert.equal(find(consumer, child).fill, '#0000ff'); assert.equal(find<Text>(consumer, child).text, 'Custom'); assert.equal(find<Frame>(consumer, id).children[0].id, child);
	consumer.undo(); assert.equal(find(consumer, child).fill, '#ff0000'); consumer.redo(); roundTrip(consumer);
	commands.resources.setLibraryEnabled(source.value.documentId, false); assert.equal(commands.components.mains.length, 0); assert.equal(getCanvasResourceCatalog(commands.resources.value, true).variables.length, 0); assert.equal(find(consumer, child).fill, '#0000ff');
	const before = consumer.value; consumer.replace(parseCanvasDocument(serializeCanvasDocument(before))); assert.deepEqual(consumer.value, before);
	commands.components.detach(id); assert.equal(find<Frame>(consumer, id).instance, undefined); assert.equal(find<Text>(consumer, child).text, 'Custom'); roundTrip(consumer);
});

test('Design library removals retain missing component and variable appearance, and conflicting identities are rejected', () => {
	using source = new CanvasModel(); const main: Frame = { ...frame([text()]), component: { kind: 'main' } }; source.applyEdit([main]);
	using consumer = new CanvasModel(); const commands = new DocumentCommands(consumer); commands.resources.acceptLibrary(library(source)); const id = commands.components.createInstance(main.id)!;
	source.applyEdit([]); commands.resources.acceptLibrary(library(source, 'c'.repeat(64))); assert.equal(find<Frame>(consumer, id).children.length, 1); assert.equal(commands.components.getMain(id), undefined); roundTrip(consumer);
	const token = consumer.version; assert.throws(() => commands.resources.acceptLibrary({ ...library(source), id: consumer.value.documentId }), /conflicting/u); assert.equal(consumer.version, token);
});

test('Design resources reject malformed persistence values, type mismatches and recursive library payloads', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const shape = text(); model.applyEdit([shape]);
	const collection = commands.resources.addCollection('Colors'); const mode = commands.resources.value.collections[0].defaultMode; const color = commands.resources.addVariable(collection, 'Color', 'color'); commands.resources.bind(new Set([shape.id]), 'fill', color);
	const valid = JSON.parse(serializeCanvasDocument(model.value));
	for (const mutate of [
		(value: any) => { value.resources.variables[0].values[mode] = '#bad'; },
		(value: any) => { value.resources.variables[0].values[mode] = { alias: color }; },
		(value: any) => { value.resources.collections[0].defaultMode = generateUuid(); },
		(value: any) => { value.artifacts[value.artifactOrder[0]].objects[shape.id].bindings = { width: color }; },
		(value: any) => { value.artifacts[value.artifactOrder[0]].objects[shape.id].opacity = 2; },
		(value: any) => { value.artifacts[value.artifactOrder[0]].objects[shape.id].effects = { x: 0, y: 0, blur: -1, color: '#000000' }; },
	]) { const value = structuredClone(valid); mutate(value); assert.throws(() => parseCanvasDocument(JSON.stringify(value)), /Invalid/u); }
	using consumer = new CanvasModel(); const resources = new DocumentCommands(consumer).resources; resources.acceptLibrary(library(model));
	const recursive = JSON.parse(serializeCanvasDocument(consumer.value)); recursive.resources.libraries[0].document.resources.libraries.push(structuredClone(recursive.resources.libraries[0]));
	assert.throws(() => parseCanvasDocument(JSON.stringify(recursive)), /Invalid/u);
});

test('Design Save As preserves resources across undo history and inherited values are resolved from definitions on load', () => {
	using model = new CanvasModel(); const resources = new DocumentCommands(model).resources; const shape = rectangle(); model.applyEdit([shape]);
	const collection = resources.addCollection('Theme'); const variable = resources.addVariable(collection, 'Color', 'color'); const mode = resources.value.collections[0].defaultMode; resources.setVariableValue(variable, mode, '#112233'); resources.bind(new Set([shape.id]), 'fill', variable);
	model.changeIdentity(generateUuid()); const documentId = model.value.documentId; model.undo(); assert.equal(model.value.documentId, documentId); assert.equal(model.value.resources!.variables.length, 1); model.redo(); roundTrip(model);
	const file = JSON.parse(serializeCanvasDocument(model.value)); file.artifacts[file.artifactOrder[0]].objects[shape.id].fill = '#ffffff'; model.replace(parseCanvasDocument(JSON.stringify(file))); assert.equal(find(model, shape.id).fill, '#112233');
});

test('Design instance binding overrides inherit unrelated new bindings and can reset or push one property', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const resources = commands.resources;
	const label = text(); const main: Frame = { ...frame([label]), component: { kind: 'main' } }; model.applyEdit([main]);
	const collection = resources.addCollection('Theme'); const mode = resources.value.collections[0].defaultMode;
	const color = resources.addVariable(collection, 'Color', 'color'); const size = resources.addVariable(collection, 'Size', 'number'); resources.setVariableValue(size, mode, 24);
	const first = commands.components.createInstance(main.id)!; const child = find<Frame>(model, first).children[0].id;
	resources.bind(new Set([child]), 'fill', color);
	resources.bind(new Set([label.id]), 'fontSize', size);
	assert.equal(find<Text>(model, child).fontSize, 24); assert.equal(find(model, child).bindings?.fill, color); assert.equal(find(model, child).bindings?.fontSize, size);
	assert.deepEqual(find(model, child).overrides, ['bindings:fill']);
	commands.components.preparePush(first)?.(); assert.equal(find(model, label.id).bindings?.fill, color); assert.equal(find(model, label.id).bindings?.fontSize, size);
	commands.updateShape({ ...find(model, child), fill: '#123456' }); resources.setVariableValue(size, mode, 32); assert.equal(find<Text>(model, child).fontSize, 32); assert.equal(find(model, child).fill, '#123456');
	commands.components.reset(child); assert.equal(find(model, child).fill, '#808080'); assert.equal(find<Text>(model, child).fontSize, 32); roundTrip(model);
});

test('Design deleting a variable used inside a style preserves each layer mode and its alias values', () => {
	using model = new CanvasModel(); const commands = new DocumentCommands(model); const resources = commands.resources;
	const a = rectangle(); const b = rectangle(); model.applyEdit([a, b]);
	const collection = resources.addCollection('Theme'); const light = resources.value.collections[0].defaultMode; const dark = resources.addMode(collection, 'Dark'); const color = resources.addVariable(collection, 'Color', 'color');
	resources.setVariableValue(color, light, '#ffffff'); resources.setVariableValue(color, dark, '#000000');
	const alias = resources.addVariable(collection, 'Alias', 'color'); resources.setVariableValue(alias, light, { alias: color }); resources.setVariableValue(alias, dark, { alias: color });
	resources.bind(new Set([a.id]), 'fill', alias); const style = resources.createStyle(find(model, a.id), 'fill', 'Surface'); resources.applyStyle(new Set([b.id]), 'fill', style); resources.setMode(new Set([b.id]), collection, dark);
	resources.deleteVariable(color); assert.equal(find(model, a.id).fill, '#ffffff'); assert.equal(find(model, b.id).fill, '#000000'); assert.equal(find(model, b.id).styleBindings?.fill, undefined);
	assert.equal(createCanvasVariableResolver(getCanvasResourceCatalog(resources.value))(alias, { [collection]: dark }), '#000000'); roundTrip(model); model.undo(); assert.equal(find(model, b.id).styleBindings?.fill, style);
});

test('Bindings distinguish absent aliases, false overrides and cycles in the selected mode', () => {
	const catalog = {
		collections: [{ id: 'theme', name: 'Theme', modes: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], defaultMode: 'a' }],
		variables: [
			{ id: 'show', name: 'Show', type: 'boolean', collectionId: 'theme', values: { a: { alias: 'source' }, b: { alias: 'source' } } },
			{ id: 'source', name: 'Source', type: 'boolean', collectionId: 'theme', values: { a: true, b: { alias: 'show' } } },
			{ id: 'removed', name: 'Removed', type: 'boolean', collectionId: 'theme', values: { a: { alias: 'missing' }, b: false } },
		],
	} as const;
	const read = createCanvasVariableResolver(catalog);
	assert.equal(read('show', { theme: 'unknown' }), true);
	assert.equal(read('removed'), undefined);
	assert.throws(() => read('show', { theme: 'b' }));
	assert.equal(read('removed', { theme: 'b' }), false);
	assert.equal(createCanvasVariableResolver(catalog, { source: false })('show'), false);
	assert.equal(read('show'), true);
});

test('Mode switches measure only affected branches and route through moved ancestors', () => {
	const measured: string[] = [];
	using model = new CanvasModel(undefined, shape => {
		measured.push(shape.id);
		return { width: shape.fontSize * 4, height: shape.fontSize };
	});
	const resources = new DocumentCommands(model).resources;
	const row = (children: CanvasShape[]): Frame => ({
		...frame(children), width: 600, height: 100,
		autoLayout: { direction: 'horizontal', gap: 12, padding: { top: 0, bottom: 0, left: 0, right: 0 }, align: 'start', justify: 'start', width: 'fixed', height: 'fixed' },
	});
	const arrow = (from: CanvasShape, to: CanvasShape): CanvasShape => ({
		id: generateUuid(), kind: 'path', fill: '#445566', closed: false, strokeWidth: 2,
		connector: { from: from.id, to: to.id }, ...canvasPathGeometry(connectorRoute(from, to), undefined, 'triangle-arrow'),
	});
	const label: Text = { ...text(), textAutoResize: 'width' };
	const other: Text = { ...text(), textAutoResize: 'width' };
	const end = rectangle(), start = { ...rectangle(), x: 700 };
	const moving = frame([end]), changing = row([label, moving]);
	const a = rectangle(), b = { ...rectangle(), x: 300 };
	const fixed = { ...row([other, a, b]), y: 400 };
	const link = arrow(end, start), unrelated = arrow(a, b);
	model.applyEdit([changing, fixed, start, link, unrelated]);
	const collection = resources.addCollection('Density');
	const normal = resources.value.collections[0].defaultMode, large = resources.addMode(collection, 'Large');
	const size = resources.addVariable(collection, 'Size', 'number');
	resources.setVariableValue(size, large, 32);
	const semantic = resources.addCollection('Type');
	const alias = resources.addVariable(semantic, 'Label', 'number');
	resources.setVariableValue(alias, resources.value.collections[1].defaultMode, { alias: size });
	resources.bind(new Set([label.id, other.id]), 'fontSize', alias);
	resources.setMode(new Set([fixed.id]), collection, normal);
	const saved = model.serialized;
	const before = find(model, link.id), stable = find(model, unrelated.id), subtree = find(model, fixed.id);
	const target = find(model, end.id);
	measured.length = 0;
	resources.setMode(new Set(), collection, large);
	assert.deepEqual(measured, [label.id]);
	assert.equal(find(model, end.id), target);
	assert.equal(find(model, moving.id).x, 140);
	assert.notEqual(find(model, link.id).x, before.x);
	assert.equal(find(model, unrelated.id), stable);
	assert.equal(find(model, fixed.id), subtree);
	roundTrip(model);
	const edited = model.serialized;
	model.undo();
	assert.equal(model.serialized, saved);
	model.redo();
	assert.equal(model.serialized, edited);
	resources.setMode(new Set([fixed.id]), collection, '');
	assert.equal(find<Text>(model, other.id).fontSize, 32);
	assert.equal(find<Text>(model, label.id).fontSize, 32);
	roundTrip(model);
});

test('Paint-only mode edits preserve measured geometry and instance mode overrides', () => {
	let measures = 0;
	using model = new CanvasModel(undefined, () => { measures++; return { width: 64, height: 20 }; });
	const commands = new DocumentCommands(model), resources = commands.resources;
	const label: Text = { ...text(), textAutoResize: 'width' };
	const main: Frame = { ...frame([label]), component: { kind: 'main' } };
	model.applyEdit([main]);
	const collection = resources.addCollection('Theme'), day = resources.value.collections[0].defaultMode;
	const night = resources.addMode(collection, 'Night');
	const color = resources.addVariable(collection, 'Ink', 'color');
	resources.setVariableValue(color, night, '#123456');
	resources.bind(new Set([label.id]), 'fill', color);
	const first = commands.components.createInstance(main.id)!;
	const second = commands.components.createInstance(main.id)!;
	resources.setMode(new Set([second]), collection, day);
	const pinned = find<Frame>(model, second);
	measures = 0;
	resources.setMode(new Set([main.id]), collection, night);
	assert.equal(measures, 0);
	assert.equal(find<Frame>(model, first).children[0].fill, '#123456');
	assert.equal(find<Frame>(model, second), pinned);
	assert.equal(pinned.children[0].fill, '#808080');
	const version = model.version;
	resources.setMode(new Set([main.id]), collection, night);
	resources.setMode(new Set([main.id]), collection, generateUuid());
	assert.equal(model.version, version);
	const expected = model.value;
	const saved = model.serialized;
	model.undo();
	model.redo();
	assert.equal(model.serialized, saved);
	model.replace(parseCanvasDocument(saved));
	assert.deepEqual(model.value, expected);
});

test('A changed hug size reaches its parent flow while a fixed frame keeps its outer allocation', () => {
	using model = new CanvasModel();
	const resources = new DocumentCommands(model).resources;
	const row = (children: CanvasShape[], width: 'fixed' | 'hug'): Frame => ({
		...frame(children), width: 600, height: 100,
		autoLayout: { direction: 'horizontal', gap: 10, padding: { top: 0, bottom: 0, left: 0, right: 0 }, align: 'start', justify: 'start', width, height: 'fixed' },
	});
	const a = rectangle(), b = rectangle();
	const hugging = row([a, b], 'hug');
	const sibling = rectangle();
	const fixed = row([hugging, sibling], 'fixed');
	const outer = rectangle();
	const root = row([fixed, outer], 'hug');
	model.applyEdit([root]);
	const collection = resources.addCollection('Spacing');
	const large = resources.addMode(collection, 'Large');
	const gap = resources.addVariable(collection, 'Gap', 'number');
	resources.setVariableValue(gap, large, 60);
	resources.bind(new Set([hugging.id]), 'gap', gap);
	const stable = find(model, outer.id);
	resources.setMode(new Set([root.id]), collection, large);
	assert.equal(find(model, b.id).x, 160);
	assert.equal(find(model, hugging.id).width, 260);
	assert.equal(find(model, sibling.id).x, 270);
	assert.equal(find(model, fixed.id).width, 600);
	assert.equal(find(model, outer.id), stable);
	assert.equal(find(model, root.id).width, 710);
	const expected = model.value;
	model.replace(parseCanvasDocument(model.serialized));
	assert.deepEqual(model.value, expected);
});
