import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'mocha';
import { ProductSlashCommands, type SlashCommandDefinition } from '../../../../services/chat/common/chatService.js';
import { DesktopSlashCommands, isCodeWorkflowSlashCommand, matchedCharacterIndices, parseSlashCommandInput, SlashCommandCatalog } from '../../common/slashCommands.js';
import { parseSlashParameters, suggestSlashParameters, type SlashCommandParameter } from '../../common/slashCommandParameters.js';

const local = [{
	definition: { name: 'history', description: 'Show chat history', argumentMode: 'none' as const },
	actionId: 'chat.history',
}];

test('parameter completion follows positional and named values, quotes spaces and preserves a trailing option', async () => {
	const parameters: SlashCommandParameter[] = [
		{ name: 'target', required: true, choices: ['North Bay', 'West'] },
		{ name: 'color', choices: values => values.target === 'North Bay' ? ['Indigo', 'Mint'] : ['Tan'] },
		{ name: 'format', kind: 'option', choices: ['a4', 'letter'] },
		{ name: 'copies', kind: 'option', choices: ['1', '2'] },
	];
	const complete = async (source: string, cursor = source.length) => suggestSlashParameters(parameters, source, cursor);
	assert.deepEqual((await complete(''))?.items.map(item => item.insert), ['"North Bay"', 'West']);
	assert.deepEqual((await complete('"North B'))?.items.map(item => item.insert), ['"North Bay"']);
	assert.deepEqual((await complete('"North Bay" '))?.items.map(item => item.label), ['Indigo', 'Mint', '--format', '--copies']);
	assert.equal((await complete('"North Bay" '))?.preselect, false);
	assert.deepEqual((await complete('"North Bay" Mint --format '))?.items.map(item => item.label), ['a4', 'letter']);
	assert.deepEqual((await complete('West Tan --format a4 '))?.items.map(item => item.label), ['--copies']);
	assert.deepEqual((await complete('West Tan --format a4 --copies 2 '))?.items, []);
	const middle = await complete('West Tan --format a4', 6);
	assert.deepEqual([middle?.start, middle?.end, middle?.items[0]?.insert], [5, 8, 'Tan']);
	assert.deepEqual(parseSlashParameters(parameters, '"North Bay" --copies 2 Indigo --format a4'), {
		target: 'North Bay', copies: '2', color: 'Indigo', format: 'a4',
	});
	for (const invalid of ['', 'West --format', 'West --format a4 --format letter', 'West --unknown x', '"West', 'West Tan Extra']) {
		assert.equal(parseSlashParameters(parameters, invalid), undefined);
	}
});

test('parameter completion searches the decoded value only to the cursor and preserves adjacent options', async () => {
	const queries: unknown[] = [];
	const parameters: SlashCommandParameter[] = [
		{ name: 'area', kind: 'option' },
		{
			name: 'term', rest: true, choices: {
				search(query, params) {
					queries.push([query, params]);
					return ['West Lake', '西湖'];
				}
			}
		},
	];
	const prefix = '--area CN "A\\"B';
	const source = prefix + 'trailing" --other private';
	const result = await suggestSlashParameters(parameters, source, prefix.length);
	assert.deepEqual(queries, [['A"B', { area: 'CN' }]]);
	assert.equal(source.slice(0, result!.start) + result!.items[0].insert + source.slice(result!.end), '--area CN "West Lake" --other private');
	const rest = '--area CN Xi Hu';
	const second = await suggestSlashParameters(parameters, rest, rest.length);
	assert.deepEqual(queries[1], ['Xi Hu', { area: 'CN' }]);
	assert.deepEqual(second?.items.map(item => item.label), ['West Lake', '西湖']);
	assert.equal(second?.start, rest.indexOf('Xi'));
	const flag = 'Xi --ar';
	assert.deepEqual((await suggestSlashParameters(parameters, flag, flag.length))?.items.map(item => item.label), ['--area']);
	assert.equal(queries.length, 2);
});

test('Mod commands are local UI operations and cannot shadow product or server commands', () => {
	const catalog = new SlashCommandCatalog(local, [{ name: 'remote', description: 'Remote', argumentMode: 'optional' }]);
	catalog.setClientCommands(['history', 'remote', 'show-count'].map(command => ({ command, detail: 'Mod', ui: { runOnAccept: true } })));
	assert.equal(catalog.binding('history')?.origin, 'local');
	assert.equal(catalog.binding('remote')?.origin, 'server');
	assert.deepEqual(catalog.binding('show-count'), { origin: 'ui', runOnAccept: true });
	catalog.setClientCommands([]);
	assert.equal(catalog.binding('show-count'), undefined);
});

test('Chat discovers Extensions through the sidebar and preserves old slash bindings', () => {
	const catalog = new SlashCommandCatalog(DesktopSlashCommands, []);
	assert.ok(catalog.matching('').some(command => command.name === 'skills'));
	assert.ok(catalog.matching('plugins').some(command => command.name === 'plugins'));
	assert.ok(!catalog.commands.some(command => command.name === 'extensions'));
	assert.ok(!catalog.matching('extensions').some(command => command.name === 'extensions'));
	assert.equal(parseSlashCommandInput('/extensions', catalog).kind, 'command');
	assert.equal(parseSlashCommandInput('/plugins', catalog).kind, 'command');
});

test('Product Slash Commands preserve shared definitions and local panel arguments', () => {
	const catalog = new SlashCommandCatalog(DesktopSlashCommands, []);
	assert.deepEqual(catalog.binding('skills'), { origin: 'local', actionId: 'workbench.action.chat.configure.skills' });
	assert.equal(catalog.get('chats'), undefined);
	for (const definition of Object.values(ProductSlashCommands)) {
		if (definition.name === ProductSlashCommands.side.name || definition.name === ProductSlashCommands.btw.name) continue;
		assert.deepEqual(catalog.get(definition.name), definition);
		assert.equal(catalog.binding(definition.name)?.origin, 'local');
		assert.equal(parseSlashCommandInput(`/${definition.name}`, catalog).kind, 'command');
		const parsed = parseSlashCommandInput(`/${definition.name} rust tools`, catalog);
		if (definition.argumentMode === 'none') {
			assert.equal(parsed.kind, 'unknown');
		} else {
			assert.equal(parsed.kind, 'command');
			if (parsed.kind === 'command') { assert.equal(parsed.argumentsText, 'rust tools'); }
		}
	}
});

test('Slash Command input switches only for a leading slash', () => {
	const catalog = new SlashCommandCatalog(local, []);
	assert.deepEqual(parseSlashCommandInput('explain /history', catalog), { kind: 'message', text: 'explain /history' });
	assert.deepEqual(parseSlashCommandInput(' /history', catalog), { kind: 'message', text: ' /history' });
	assert.deepEqual(parseSlashCommandInput('/', catalog), { kind: 'unknown', name: '' });
	assert.equal(parseSlashCommandInput('/HISTORY', catalog).kind, 'unknown');
	assert.deepEqual(parseSlashCommandInput('/history project', catalog), { kind: 'unknown', name: 'history' });
});

test('Slash Command catalog composes local and server definitions', () => {
	const catalog = new SlashCommandCatalog(local, [{ name: 'diagnose', description: 'Inspect workspace', argumentMode: 'optional' }]);
	assert.equal(catalog.binding('history')?.origin, 'local');
	assert.equal(catalog.binding('chats'), undefined);
	assert.equal(parseSlashCommandInput('/chats', catalog).kind, 'unknown');
	assert.equal(catalog.binding('diagnose')?.origin, 'server');
	assert.deepEqual(catalog.matching('d').map(command => command.name), ['diagnose']);
	assert.deepEqual(catalog.matching('hstry').map(command => command.name), ['history']);
	assert.deepEqual(catalog.matching('chat').map(command => command.name), ['history']);
	assert.equal(parseSlashCommandInput('/diagnose now', catalog).kind, 'command');
	assert.equal(parseSlashCommandInput('/hstry', catalog).kind, 'unknown');
	assert.deepEqual(matchedCharacterIndices('history', 'hstry'), [0, 2, 3, 5, 6]);
	const localized = new SlashCommandCatalog([], [{ name: 'config', description: '检查设置', argumentMode: 'none' }]);
	assert.deepEqual(localized.matching('设'), []);
	assert.deepEqual(localized.matching('设置').map(command => command.name), ['config']);
});

test('Slash Command catalog rejects invalid and colliding definitions', () => {
	assert.throws(() => new SlashCommandCatalog(local, [{ name: 'history', description: 'Collision', argumentMode: 'none' }]), /Duplicate/);
	assert.throws(() => new SlashCommandCatalog([], [{ name: 'Invalid', description: 'Bad name', argumentMode: 'none' }]), /Invalid/);
	assert.throws(() => new SlashCommandCatalog([], [{ name: 'valid', description: ' ', argumentMode: 'none' }]), /description/);
});

test('Code exposes task commands and Side Chat through the same slash catalog', () => {
	const server: SlashCommandDefinition[] = ['ask', 'plan', 'debug', 'swarm', 'team'].map(name => ({ name, description: name, argumentMode: 'optional' }));
	const code = new SlashCommandCatalog(DesktopSlashCommands, server);
	code.setClientCommands([ProductSlashCommands.side, ProductSlashCommands.btw].map(definition => ({ command: definition.name, detail: definition.description, argumentHint: definition.argumentHint })));

	assert.notEqual(code.get('btw'), code.get('side'));
	assert.deepEqual(code.matching('').filter(command => ['side', 'btw'].includes(command.name)).map(command => command.name).sort(), ['btw', 'side']);
	assert.deepEqual(code.matching('bt').map(command => command.name), ['btw']);
	const followUp = parseSlashCommandInput('/btw Check it', code);
	assert.equal(followUp.kind, 'command');
	if (followUp.kind === 'command') {
		assert.equal(followUp.command.name, 'btw');
		assert.equal(followUp.argumentsText, 'Check it');
	}
	assert.deepEqual(code.binding('plan'), { origin: 'server', delivery: 'message' });
	assert.equal(isCodeWorkflowSlashCommand('/develop status'), false);
	assert.deepEqual(code.binding('team'), { origin: 'server', delivery: 'command' });
	for (const name of ['ask', 'side', 'btw', 'debug', 'plan', 'swarm']) {
		assert.ok(code.matching(name).some(command => command.name === name));
		assert.equal(parseSlashCommandInput(`/${name} Check it`, code).kind, 'command');
	}
});

test('Desktop adapter matches the shared Slash Commands conformance fixture', () => {
	const fixture = JSON.parse(readFileSync(join(process.cwd(), 'crates', 'slash-commands', 'fixtures', 'conformance.json'), 'utf8')) as {
		definitions: SlashCommandDefinition[];
		matching: { query: string; names: string[]; }[];
		inputs: { text: string; kind: string; name?: string; arguments?: string; }[];
		invalidDefinitions: SlashCommandDefinition[];
	};
	const catalog = new SlashCommandCatalog([], fixture.definitions);
	for (const matching of fixture.matching) {
		assert.deepEqual(catalog.matching(matching.query).map(command => command.name), matching.names);
	}
	for (const input of fixture.inputs) {
		const parsed = parseSlashCommandInput(input.text, catalog);
		assert.equal(parsed.kind, input.kind);
		if (parsed.kind === 'command') {
			assert.equal(parsed.command.name, input.name);
			assert.equal(parsed.argumentsText, input.arguments);
		}
	}
	for (const definition of fixture.invalidDefinitions) {
		assert.throws(() => new SlashCommandCatalog([], [definition]));
	}
});
