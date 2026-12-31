import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DocumentCommands } from '../../../canvasEditor/common/commands/documentCommands.js';
import { parseCanvasDesignTokens, withDesignSystems, designVariableReader } from '../../../canvasEditor/common/model/canvasDesignTokens.js';
import { parseCanvasDocument, serializeCanvasDocument } from '../../../canvasEditor/common/model/canvasDocument.js';
import { CanvasModel } from '../../../canvasEditor/common/model/canvasModel.js';
import { createCanvasVariableResolver, getCanvasResourceCatalog, resolveCanvasResources, type CanvasLibrary } from '../../../canvasEditor/common/model/canvasResources.js';
import { createDesignSystemFrame } from '../../common/designSystemFrame.js';

function system(source = 'file:///Studio/tokens.json', accent = '#30a'): CanvasLibrary {
	const document = parseCanvasDesignTokens({
		version: 1,
		color: {
			themes: [{ id: 'day', name: 'Day' }, { id: 'night', name: 'Night' }],
			tokens: [
				{ name: 'surface', value: { day: '#fff', night: '#111' } },
				{ name: 'ink', value: { day: '#111', night: '#fff' } },
				{ name: 'link', value: '{accent}' },
				{ name: 'accent', value: { day: accent, night: '#aaeeff' } },
				{ name: 'border', value: { day: '#11223380' } },
			],
		},
		type: {
			families: { sans: 'Georgia, serif' }, groups: [{
				family: 'sans', styles: [
					{ name: 'display', fontSize: '2rem', fontWeight: 600, letterSpacing: '-0.01em', lineHeight: 1.25 },
					{ name: 'body', fontSize: '16px', lineHeight: '22px' },
				]
			}]
		},
		spacing: { tokens: [{ name: 'gap', value: '8px' }] },
	}, source, 'Studio');
	return { id: document.documentId, name: 'Studio', enabled: true, uri: source, version: 'f'.repeat(64), document };
}

test('Design system starters keep theme aliases and typography through edit, undo, reload and a new source revision', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const library = system();
	commands.resources.acceptLibrary(library);
	const { value } = commands.resources;
	const frame = createDesignSystemFrame(library, value)!;
	assert.equal(frame.fill, '#ffffff');
	const heading = frame.children[0];
	assert.ok(heading.kind === 'text');
	assert.equal(heading.fontFamily, 'Georgia, serif');
	assert.equal(heading.fontSize, 32);
	assert.equal(heading.fontWeight, 600);
	assert.equal(heading.letterSpacing, -0.32);
	assert.equal(heading.lineHeight, 40);
	assert.equal(frame.children[3].fill, '#3300aa');
	commands.insertShape(frame);
	const current = () => {
		const shape = model.value.shapes[0];
		assert.ok(shape.kind === 'frame');
		return shape;
	};
	const resources = library.document.resources!;
	const [collection] = resources.collections;
	commands.resources.setMode(new Set([frame.id]), collection.id, collection.modes[1].id);
	assert.equal(current().fill, '#111111');
	assert.equal(current().children[0].fill, '#ffffff');
	assert.equal(current().children[3].fill, '#aaeeff');
	assert.equal(current().children[5].fill, '#11223380');
	assert.equal(createCanvasVariableResolver(getCanvasResourceCatalog(value))(resources.variables[5].id), 8);
	model.undo();
	assert.deepEqual(current(), frame);
	const saved = serializeCanvasDocument(model.value);
	model.replace(parseCanvasDocument(saved));
	assert.deepEqual(model.value, parseCanvasDocument(saved));
	commands.resources.acceptLibrary(system(library.uri, '#c50'));
	assert.equal(current().children[3].fill, '#cc5500');
	model.undo();
	assert.equal(current().children[3].fill, '#3300aa');
});

test('Design system names are scoped by source and disabled libraries do not offer starters', () => {
	using model = new CanvasModel();
	const { resources } = new DocumentCommands(model);
	const first = system();
	const second = system('file:///Other/tokens.json', '#def');
	resources.acceptLibrary(first);
	resources.acceptLibrary(second);
	assert.equal(resources.value.libraries.length, 2);
	assert.equal(createDesignSystemFrame(second, resources.value)!.children[3].fill, '#ddeeff');
	assert.equal(createDesignSystemFrame(first, resources.value)!.children[3].fill, '#3300aa');
	resources.setLibraryEnabled(second.id, false);
	assert.equal(createDesignSystemFrame(resources.value.libraries[1], resources.value), undefined);
});

test('Design system files reject broken references, cycles, duplicate names and unsafe font stacks', () => {
	const parse = (tokens: unknown[]) => parseCanvasDesignTokens({ version: 1, color: { tokens } }, 'source', 'Name');
	assert.throws(() => parse([{ name: 'ink', value: '{missing}' }]));
	assert.throws(() => parse([{ name: 'ink', value: '{link}' }, { name: 'link', value: '{ink}' }]));
	assert.throws(() => parse([{ name: 'ink', value: '#fff' }, { name: 'ink', value: '#000' }]));
	assert.throws(() => parse([{ name: 'ink', value: '#zzzzzz' }]));
	assert.throws(() => parseCanvasDesignTokens({
		version: 1, type: {
			families: { sans: 'url(example)' }, groups: [{ family: 'sans', styles: [{ name: 'body', fontSize: 14 }] }],
		}
	}, 'source', 'Name'));
});

test('Design system theme values preserve transparent colors, layered shadows and usage after serialization', () => {
	const document = parseCanvasDesignTokens({
		version: 1, color: {
			themes: [{ id: 'day' }, { id: 'night' }],
			tokens: [{ name: 'veil', usage: 'On imagery', value: { day: 'rgba(12, 40, 200, .5)', night: 'transparent' } }],
		},
		shadow: {
			tokens: [{
				name: 'raised', value: {
					day: '0 1px 2px rgba(12, 40 , 200, .5), inset -1px 0 4px -2px #222', night: 'none',
				}, usage: 'Panels'
			}]
		},
	}, 'palette', 'Palette');
	const resources = parseCanvasDocument(serializeCanvasDocument(document)).resources!;
	const [day, night] = resources.collections[0].modes;
	assert.equal(resources.variables[0].usage, 'On imagery');
	assert.equal(resources.variables[0].values[day.id], '#0c28c880');
	assert.equal(resources.variables[0].values[night.id], '#00000000');
	const [style] = resources.styles;
	assert.equal(style.usage, 'Panels');
	const effects = style.modeEffects!.values;
	assert.deepEqual(effects[night.id], []);
	const layers = effects[day.id];
	assert.ok(Array.isArray(layers) && layers.length === 2);
	assert.equal(layers[0].color, '#0c28c880');
	assert.equal(layers[1].type, 'inner-shadow');
	assert.equal(layers[1].spread, -2);
});

test('Design system token errors identify unsupported color channels, shadow layers and long usage', () => {
	const parse = (family: string, value: string, usage?: string) => parseCanvasDesignTokens({
		version: 1, [family]: { tokens: [{ name: 'accent', value, usage }] },
	}, 'palette', 'Palette');
	for (const value of ['rgb(300,2,2)', 'rgba(0,1,2,1.2)', 'rgb(1,2,3,.5)', 'rgba(1,2,3)', 'url(image)']) {
		assert.throws(() => parse('color', value), /accent/u);
	}
	for (const value of ['1px 2px url(image)', '1px 2px -1px #111', '0 0 #000,', Array(9).fill('0 1px #fff').join(', ')]) {
		assert.throws(() => parse('shadow', value), /accent/u);
	}
	assert.throws(() => parse('color', '#abc', 'x'.repeat(1025)), /accent/u);
	assert.throws(() => parseCanvasDesignTokens({
		version: 1, shadow: { tokens: [{ name: 'raised', value: 'none' }, { name: 'raised', value: '0 1px #fff' }] },
	}, 'palette', 'Palette'), /raised/u);
});

test('Design system alias lookups stay local to a system, theme and render across a full-size palette', () => {
	const build = (name: string, day: string) => {
		const tokens = Array.from({ length: 600 }, (_, i) => ({
			name: i ? 'color' + i : 'paper',
			value: i === 599 ? { day, night: '#102030' } : '{color' + (i + 1) + '}',
		}));
		const document = parseCanvasDesignTokens({
			version: 1, color: {
				themes: [{ id: 'day', name: 'Day' }, { id: 'night', name: 'Night' }], tokens,
			}
		}, name, name);
		return { id: document.documentId, document, name, enabled: true, uri: name, version: 'a'.repeat(64) };
	};
	const first = build('First', '#fff');
	const second = build('Second', '#eee');
	const resources = withDesignSystems(undefined, [first, second]);
	const catalog = getCanvasResourceCatalog(resources);
	const local = first.document.resources!;
	const { id, modes } = local.collections[0];
	const read = designVariableReader(local);
	assert.deepEqual(read(local.variables[0]), { Day: '#ffffff', Night: '#102030' });
	assert.deepEqual(read(local.variables[599]), { Day: '#ffffff', Night: '#102030' });
	const other = createCanvasVariableResolver(catalog, { [local.variables[599].id]: '#aabbcc' });
	assert.equal(other(local.variables[0].id), '#aabbcc');
	const frame = createDesignSystemFrame(first, resources)!;
	const sibling = createDesignSystemFrame(second, resources)!;
	const dark = { ...frame, variableModes: { [id]: modes[1].id } };
	const rendered = resolveCanvasResources([frame, dark, sibling], resources);
	assert.deepEqual(rendered.map(shape => shape.fill), ['#ffffff', '#102030', '#eeeeee']);
});
