import { DisposableStore } from '../../../src/ash/base/common/lifecycle.js';
import { Registry } from '../../../src/ash/platform/registry/common/platform.js';
import { CancellationToken } from '../../../src/ash/base/common/cancellation.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { parseJsonc } from '../../../src/ash/base/common/jsonc.js';
import { URI } from '../../../src/ash/base/common/uri.js';
import { type JsonSchema } from '../../../src/ash/base/common/jsonSchema.js';
import { Position } from '../../../src/ash/editor/common/core/position.js';
import { Range } from '../../../src/ash/editor/common/core/range.js';
import { CompletionItemKind, CompletionTriggerKind, createLanguageFeatureRequest, type LanguageDiagnostic, type LanguageDiagnosticsPublisher } from '../../../src/ash/editor/common/languages.js';
import { TextModel } from '../../../src/ash/editor/common/model/textModel.js';
import { Extensions as JSONExtensions, type IJSONContributionRegistry } from '../../../src/ash/platform/jsonschemas/common/jsonContributionRegistry.js';
import { acquireJsonLanguageDiagnostics } from '../../../test/fixtures/jsonLanguageFeatures.js';
import { createJsonCompletionProvider, createJsonFormattingProvider, createJsonHoverProvider } from '../../../test/fixtures/jsonLanguageFeatures.js';

const jsonRegistry = Registry.as<IJSONContributionRegistry>(JSONExtensions.JSONContribution);

const resource = URI.parse('test:/nested.jsonc');
const schema = Object.freeze({
	type: 'object' as const,
	properties: Object.freeze({
		editor: Object.freeze({
			type: 'object' as const,
			properties: Object.freeze({
				enabled: Object.freeze({ type: 'boolean' as const, default: true, title: 'Enabled', description: 'Controls the editor.' }),
			}),
		}),
	}),
});

test('generic JSON language features resolve nested schema completion, hover, and formatting', async () => {
	using schemaStore = new DisposableStore();
	const registry = associatedRegistry(schemaStore);
	const completion = createJsonCompletionProvider(registry);
	using completionModel = new TextModel('{ "editor": { "en\n}', { resource, languageId: 'jsonc' });
	const completionPosition = new Position((0) + 1, (completionModel.getLineLength((0) + 1)) + 1);
	const completionResult = await completion.provideCompletionItems(completionModel, completionPosition, { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(completionResult?.suggestions.map(item => item.label), ['enabled']);

	using valueCompletionModel = new TextModel('{ "editor": { "enabled": ', { resource, languageId: 'jsonc' });
	const valueCompletionResult = await completion.provideCompletionItems(valueCompletionModel, new Position((0) + 1, (valueCompletionModel.getLineLength((0) + 1)) + 1), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(valueCompletionResult?.suggestions.map(item => item.label), ['true', 'false']);

	using validModel = new TextModel('{"editor":{"enabled":true,// note\n},}', { resource, languageId: 'jsonc' });
	const token = CancellationToken.None;
	const hover = await createJsonHoverProvider(registry).provideHover(validModel, new Position((0) + 1, (13) + 1), token);
	assert.match(hover?.contents.map(content => content.value).join('\n').replaceAll('&nbsp;', ' ') ?? '', /Enabled[\s\S]*Controls the editor/u);

	validModel.setLanguage('jsonc');
	const edits = await createJsonFormattingProvider().provideDocumentFormattingEdits(validModel, { tabSize: 2, insertSpaces: true }, CancellationToken.None);
	assert.ok(edits);
	assert.ok(edits.length > 0);
	validModel.applyEdits(edits);
	assert.match(validModel.getValue(), /\/\/ note/u);
	assert.deepEqual(parseJsonc(validModel.getValue(), 'formatted document'), { editor: { enabled: true } });

	validModel.setLanguage('json');
	const strictJsonEdits = await createJsonFormattingProvider().provideDocumentFormattingEdits(validModel, { tabSize: 2, insertSpaces: true }, CancellationToken.None);
	assert.deepEqual(strictJsonEdits, []);
});

test('JSON resources publish syntax diagnostics and associated schemas add validation', async () => {
	using schemaStore = new DisposableStore();
	const registry = associatedRegistry(schemaStore);
	using model = new TextModel('{ "editor": { "enabled": "yes" } }');
	let diagnostics: readonly LanguageDiagnostic[] = [];
	const publisher: LanguageDiagnosticsPublisher = {
		update(_revision, next): void {
			diagnostics = next;
		},
		dispose(): void { },
		[Symbol.dispose](): void { },
	};
	using registration = await acquireJsonLanguageDiagnostics(resource, 'jsonc', model, () => publisher, registry)!;

	assert.match(diagnostics[0]?.message ?? '', /Expected "boolean"/u);
	model.reset('{ "editor": { "enabled": true, }, }');
	await registration.settled();
	assert.deepEqual(diagnostics, []);

	using strictModel = new TextModel('{ "enabled": true, // comment\n }');
	let strictDiagnostics: readonly LanguageDiagnostic[] = [];
	using strictRegistration = await acquireJsonLanguageDiagnostics(URI.parse('test:/unassociated.json'), 'json', strictModel, () => ({
		update(_revision, next): void {
			strictDiagnostics = next;
		},
		dispose(): void { },
		[Symbol.dispose](): void { },
	}), registry)!;
	assert.match(strictDiagnostics.map(diagnostic => diagnostic.message).join('\n'), /Comments/u);
});

for (const [label, source, expected] of [
	['empty array', '{"preferences":[|]}', '{"preferences":["text"]}'],
	['existing item', '{"preferences":["html","te|xt"]}', '{"preferences":["html","text"]}'],
	['unfinished item', '{"preferences":["te|', '{"preferences":["text"'],
	['comment after comma', '{"preferences":["html", /* keep */ |]}', '{"preferences":["html", /* keep */ "text"]}'],
	['insertion before another item', '{"preferences":[| "html"]}', '{"preferences":["text", "html"]}'],
] as const) {
	test(`JSON array completion preserves surrounding values for ${label}`, async () => {
		using schemaStore = new DisposableStore();
		const registry = jsonRegistry;
		const itemSchema: JsonSchema = {
			type: 'string',
			anyOf: [
				{ type: 'string' },
				{ enum: ['text', 'html'], enumDescriptions: ['Plain content', 'Markup'] },
				{ enum: ['text'] },
			],
		};
		registry.registerSchema('test://schema/array', {
			type: 'object', properties: { preferences: { type: 'array', items: itemSchema } },
		}, schemaStore);
		using association = registry.registerSchemaAssociation('test://schema/array', resource.toString());
		using model = new TextModel(source.replace('|', ''), { resource, languageId: 'jsonc' });
		const result = await createJsonCompletionProvider(registry).provideCompletionItems(model, model.getPositionAt(source.indexOf('|')), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
		assert.deepEqual(result?.suggestions.map(item => [item.label, item.kind, item.documentation]), [
			['"text"', CompletionItemKind.Value, 'Plain content'],
			['"html"', CompletionItemKind.Value, 'Markup'],
		]);
		const item = result!.suggestions[0]!;
		model.applyEdits([{ range: item.range!, text: item.insertText! }]);
		assert.equal(model.getValue(), expected);
	});
}

test('JSON completion resolves nested and root array items through oneOf schemas', async () => {
	using schemaStore = new DisposableStore();
	const registry = jsonRegistry;
	registry.registerSchema('test://schema/root-array', {
		type: 'array', items: { type: 'array', items: { oneOf: [{ enum: [true] }, { enum: [false] }] } },
	}, schemaStore);
	using association = registry.registerSchemaAssociation('test://schema/root-array', resource.toString());
	using model = new TextModel('[[true],[]]', { resource, languageId: 'jsonc' });
	const result = await createJsonCompletionProvider(registry).provideCompletionItems(model, model.getPositionAt(9), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(result?.suggestions.map(item => item.label), ['true', 'false']);
	const item = result!.suggestions[1]!;
	model.applyEdits([{ range: item.range!, text: item.insertText! }]);
	assert.equal(model.getValue(), '[[true],[false]]');
});

test('JSON completion does not replace a populated array with its default after the array closes', async () => {
	using schemaStore = new DisposableStore();
	const registry = jsonRegistry;
	registry.registerSchema('test://schema/array-default', {
		type: 'object', properties: { preferences: { type: 'array', default: [], items: { enum: ['text'] } } },
	}, schemaStore);
	using association = registry.registerSchemaAssociation('test://schema/array-default', resource.toString());
	using model = new TextModel('{"preferences":["text"]}', { resource, languageId: 'jsonc' });
	const result = await createJsonCompletionProvider(registry).provideCompletionItems(model, model.getPositionAt(model.getValue().indexOf(']') + 1), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.equal(result, undefined);
});

function associatedRegistry(schemaStore: DisposableStore): IJSONContributionRegistry {
	const registry = jsonRegistry;
	registry.registerSchema('test://schema/nested', schema, schemaStore);
	schemaStore.add(registry.registerSchemaAssociation('test://schema/nested', resource.toString()));
	return registry;
}

for (const marked of [
	'{ // co|mment\n}',
	'{ // comment|\n}',
	'{ /* co|mment */ }',
	'{ "editor": /* co|mment */ {} }',
	'{ "editor": { "enabled": /* co|mment */ true } }',
	'{ "editor": { "enabled": true /* co|mment */ } }',
	'{ "editor": { "enabled": true /* unfinished|',
	'// comment|',
	'/* unfinished|',
]) {
	test(`JSONC schema features leave comment content alone: ${JSON.stringify(marked)}`, async () => {
		using store = new DisposableStore();
		const registry = associatedRegistry(store);
		using model = new TextModel(marked.replace('|', ''), { resource, languageId: 'jsonc' });
		const token = CancellationToken.None;
		const request = {
			...createLanguageFeatureRequest(model, 'jsonc', token), requestId: 1, resource,
			position: model.getPositionAt(marked.indexOf('|')),
		};
		assert.equal(await createJsonCompletionProvider(registry).provideCompletionItems(model, request.position, { triggerKind: CompletionTriggerKind.Invoke }, token), undefined);
		assert.equal(await createJsonHoverProvider(registry).provideHover(request.model, request.position, token), undefined);
	});
}

for (const [marked, expected] of [
	['{ "editor": { "en|", } }', { editor: { enabled: true } }],
	['{ "editor": { /* keep */ | }, "other":42 }', { editor: { enabled: true }, other: 42 }],
	['{ "editor": { /* keep */| } }', { editor: { enabled: true } }],
	['{ "editor": { /* 💡 */ "en|", } }', { editor: { enabled: true } }],
	['{ /* 💡 */ "editor": { /* 🚀 */ "en|", } }', { editor: { enabled: true } }],
	['{ "editor": { // keep\n| } }', { editor: { enabled: true } }],
	['{ "editor": { | "other":42 } }', { editor: { enabled: true, other: 42 } }],
] as const) {
	test(`JSONC property completion inserts only the needed separator: ${marked}`, async () => {
		using store = new DisposableStore();
		const registry = associatedRegistry(store);
		using model = new TextModel(marked.replace('|', ''), { resource, languageId: 'jsonc' });
		const result = await createJsonCompletionProvider(registry).provideCompletionItems(model, model.getPositionAt(marked.indexOf('|')), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
		const item = result?.suggestions.find(item => item.label === 'enabled');
		assert.ok(item);
		model.applyEdits([{ range: item.range!, text: item.insertText! }]);
		assert.deepEqual(parseJsonc(model.getValue()), expected);
		if (marked.includes('/* keep */')) assert.ok(model.getValue().includes('/* keep */'));
	});
}

test('strict JSON completion does not add a trailing comma before an enclosing property', async () => {
	using store = new DisposableStore();
	const registry = associatedRegistry(store);
	const marked = '{ "editor": { | }, "other":42 }';
	using model = new TextModel(marked.replace('|', ''), { resource, languageId: 'jsonc' });
	const result = await createJsonCompletionProvider(registry).provideCompletionItems(model, model.getPositionAt(marked.indexOf('|')), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	const item = result!.suggestions[0]!;
	model.applyEdits([{ range: item.range!, text: item.insertText! }]);
	assert.deepEqual(JSON.parse(model.getValue()), { editor: { enabled: true }, other: 42 });
});

test('JSONC comment detection keeps schema completion inside strings containing comment delimiters', async () => {
	using store = new DisposableStore();
	const registry = associatedRegistry(store);
	const marked = '{ "editor": { "enabled": "https://example.com/*keep*/|" } }';
	using model = new TextModel(marked.replace('|', ''), { resource, languageId: 'jsonc' });
	const result = await createJsonCompletionProvider(registry).provideCompletionItems(model, model.getPositionAt(marked.indexOf('|')), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(result?.suggestions.map(item => item.label), ['true', 'false']);
});

test('JSONC hover preserves UTF-16 ranges after comments containing emoji', async () => {
	using store = new DisposableStore();
	const registry = associatedRegistry(store);
	using model = new TextModel('{ "editor": { /* 💡 */ "enabled": true } }', { resource, languageId: 'jsonc' });
	const token = CancellationToken.None;
	const start = model.getValue().indexOf('"enabled"');
	const hover = await createJsonHoverProvider(registry).provideHover(model, model.getPositionAt(start + 3), token);
	assert.match(hover?.contents.map(content => content.value).join('\n').replaceAll('&nbsp;', ' ') ?? '', /Controls the editor/u);
	assert.deepEqual(hover?.range, Range.fromPositions(model.getPositionAt(start), model.getPositionAt(start + '"enabled"'.length)));
});

test('JSON pattern associations refresh completion, hover and diagnostics while keeping each schema reference root', async () => {
	using store = new DisposableStore();
	const target = URI.parse('test:/configs/schema-events.jsonc');
	const first = {
		type: 'object' as const,
		definitions: { mode: { type: 'string' as const, enum: ['on'], description: 'First mode' } },
		properties: { mode: { $ref: '#/definitions/mode' } },
	};
	const second = {
		type: 'object' as const,
		definitions: { mode: { type: 'string' as const, enum: ['off'], description: 'Second mode' } },
		properties: { mode: { $ref: '#/definitions/mode' } },
	};
	jsonRegistry.registerSchema('test://schema/events-first', first, store);
	jsonRegistry.registerSchema('test://schema/events-second', second, store);
	store.add(jsonRegistry.registerSchemaAssociation('test://schema/events-first', '**/schema-events.jsonc'));
	const secondAssociation = store.add(jsonRegistry.registerSchemaAssociation('test://schema/events-second', target.toString()));
	using model = new TextModel('{"mode":"other"}', { resource: target, languageId: 'jsonc' });
	let diagnostics: readonly LanguageDiagnostic[] = [];
	using registration = await acquireJsonLanguageDiagnostics(target, 'jsonc', model, () => ({
		update(_revision, next): void { diagnostics = next; },
		dispose(): void { },
		[Symbol.dispose](): void { },
	}))!;
	assert.equal(diagnostics.length, 2);
	using incomplete = new TextModel('{"mode":', { resource: target, languageId: 'jsonc' });
	const completion = await createJsonCompletionProvider().provideCompletionItems(incomplete, incomplete.getPositionAt(incomplete.length), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
	assert.deepEqual(completion?.suggestions.map(item => item.label), ['"on"', '"off"']);
	assert.equal(new Set(completion!.suggestions.map(item => item.id)).size, completion!.suggestions.length);
	const token = CancellationToken.None;
	const hover = await createJsonHoverProvider().provideHover(model, new Position(1, 3), token);
	assert.deepEqual(hover?.contents.map(content => content.value.replaceAll('&nbsp;', ' ')), ['First mode']);
	first.definitions.mode.enum = ['other'];
	jsonRegistry.notifySchemaChanged('test://schema/events-first');
	await registration.settled();
	assert.equal(diagnostics.length, 1);
	secondAssociation.dispose();
	await registration.settled();
	assert.deepEqual(diagnostics, []);
	first.definitions.mode.enum = ['on'];
	jsonRegistry.notifySchemaChanged('test://schema/events-first');
	await registration.settled();
	assert.equal(diagnostics.length, 1);
	store.add(jsonRegistry.registerSchemaAssociation('test://schema/events-first', '!**/schema-events.jsonc'));
	await registration.settled();
	assert.deepEqual(diagnostics, []);
});

for (const [label, markedSource, expected] of [
	['conditional arguments', '[{"command":"editor.action.pasteAs","args":{"|":null}}]', ['kind', 'preferences']],
	['provider kind', '[{"command":"editor.action.pasteAs","args":{"kind":|}}]', ['"text"', '"uri"']],
	['ordered preferences', '[{"command":"editor.action.pasteAs","args":{"preferences":[|]}}]', ['"text"', '"uri"']],
	['unrelated command', '[{"command":"other.command","args":{"|":null}}]', []],
] as const) {
	test(`JSON completion follows allOf command conditions for ${label}`, async () => {
		using schemaStore = new DisposableStore();
		const registry = jsonRegistry;
		registry.registerSchema('test://conditional-keybindings', {
			type: 'array', items: {
				type: 'object', properties: { command: { type: 'string' }, args: { type: 'object' } },
				allOf: [{
					if: { required: ['command'], properties: { command: { const: 'editor.action.pasteAs' } } },
					then: { properties: { args: { anyOf: [{ type: 'object', properties: { kind: { enum: ['text', 'uri'] } } }, { type: 'object', properties: { preferences: { type: 'array', items: { enum: ['text', 'uri'] } } } }] } } },
				}],
			},
		}, schemaStore);
		using association = registry.registerSchemaAssociation('test://conditional-keybindings', resource.toString());
		const offset = markedSource.indexOf('|');
		using model = new TextModel(markedSource.replace('|', ''), { resource, languageId: 'jsonc' });
		const result = await createJsonCompletionProvider(registry).provideCompletionItems(model, model.getPositionAt(offset), { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None);
		assert.deepEqual(result?.suggestions.map(item => item.label) ?? [], expected);
	});
}
