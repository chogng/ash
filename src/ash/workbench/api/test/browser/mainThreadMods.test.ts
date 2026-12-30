import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import type { IExtensionHostApi, ExtensionHostFleetSnapshot, ExtensionHostInvocationRequest, JsonValue } from '../../../../platform/extensions/common/extensionHostApi.js';
import { IExtensionService } from '../../../services/extensions/common/extensionService.js';
import type { ModPlacement } from '../../../services/extensions/browser/modSurface.js';
import { ChatSlashCommandService } from '../../../contrib/chat/common/participants/chatSlashCommands.js';
import { SlashCommandCatalog } from '../../../contrib/chat/common/slashCommands.js';
import { suggestSlashParameters } from '../../../contrib/chat/common/slashCommandParameters.js';
import { MainThreadMods, parseModParameters, parseModView } from '../../browser/mainThreadMods.js';

const band = { kind: 'band', id: 'count', title: 'Count', actions: [{ id: 'next', label: 'Next' }] };

test('Mod parameter declarations only admit bounded plain data and distinct keys', () => {
	const item = { name: 'start', choices: ['0', '5'] };
	for (const invalid of [
		[], [item, item], [item, { name: 'start', kind: 'option' }], [{ name: '__proto__' }],
		[{ ...item, kind: 'script' }], [{ ...item, kind: 'option', rest: true }], [{ ...item, script: 'run' }],
		[{ ...item, choices: ['1', '1'] }], [{ ...item, choices: ['first\nsecond'] }], [{ ...item, choices: ['x'.repeat(129)] }],
		[{ ...item, choices: () => [] }], [{ ...item, choices: 'dynamic' }], [{ ...item, choices: [{ value: 'x', command: 'run' }] }],
		[{ ...item, choices: 'search' }], [{ ...item, choices: { search: 'eval' } }],
		[{ ...item, rest: true }, { name: 'extra' }], Array.from({ length: 17 }, (_, index) => ({ name: 'p' + index })),
	]) assert.throws(() => parseModParameters(invalid), TypeError);
});

test('Mod view parsing rejects foreign controls, duplicate actions and unbounded content', () => {
	assert.deepEqual(parseModView({ ...band, text: '<b>' }), { ...band, text: '<b>' });
	const underlay = { kind: 'band', id: 'notice', title: 'Notice', slot: 'underlay', text: 'Ready' };
	assert.deepEqual(parseModView(underlay), { ...underlay, actions: [] });
	for (const change of [
		{ html: '<b>' }, { kind: 'webview' }, { title: 'a'.repeat(81) }, { text: 'a'.repeat(513) },
		{ actions: [...band.actions, ...band.actions] }, { actions: [{ ...band.actions[0], command: 'doSomething' }] },
		{ kind: 'scenes', source: 'file' }, { source: 'all' },
		{ slot: 'body > .ash-chat' }, { slot: 'host.missing' }, { slot: 'underlay' },
		{ kind: 'scenes', source: 'mod', actions: undefined, slot: 'titlebar' },
	]) assert.throws(() => parseModView({ ...band, ...change }));
	assert.equal(parseModView({ ...band, slot: 'host.inspector' }, ['host.inspector']).slot, 'host.inspector');
});

test('Mod commands belong to the declared worker, dispatch only explicit events and retire with the snapshot', async () => {
	using slash = new ChatSlashCommandService();
	const events: JsonValue[] = [];
	const placed: ModPlacement[] = [];
	const pending = new DeferredPromise<JsonValue>();
	const errors: unknown[] = [];
	const invoke = async (event: Record<string, JsonValue>): Promise<JsonValue> => {
		events.push(event);
		if (event.type === 'activate') return [{ kind: 'register', command: { name: 'count', description: 'Count' } }];
		if (event.type === 'ui.action') return pending.p;
		return [{ kind: 'place', view: band }];
	};
	using bridge = new MainThreadMods(1000, {
		invoke: async (request: ExtensionHostInvocationRequest) => invoke((request.payload as { data: Record<string, JsonValue>; }).data),
	} as unknown as IExtensionHostApi, {
		getExtensionPointContributions: () => [{ description: { id: 'test.mod', sourceKind: 'builtIn', packageSha256: 'digest' }, value: [{ id: 'counter', commands: ['count'] }] }],
	} as unknown as IExtensionService, slash, {
		_serviceBrand: undefined,
		slots: ['abovePrompt'], registerSlot: () => { throw new Error('Unexpected slot registration'); },
		registerHomeEffect: () => { throw new Error('Unexpected home effect'); },
		capture: () => async placement => { placed.push(placement); },
	}, { error: (message: string) => { errors.push(message); } } as unknown as ILogService);
	const snapshot = (packageDigest: string): ExtensionHostFleetSnapshot => ({
		generation: 1, extensions: [{
			id: 'test.mod', packageDigest, lifecycle: 'ready', incarnation: 1, activationGeneration: 1,
			registrations: [{ kind: 'dataChannel', channelId: 'mod.ui.v1', registrationId: 'ash.mod.counter' }],
		}],
	} as unknown as ExtensionHostFleetSnapshot);
	await bridge.update(snapshot('stale'));
	assert.deepEqual(slash.getCommands(), []);
	await Promise.all([bridge.update(snapshot('digest')), bridge.update(snapshot('digest'))]);
	assert.deepEqual(slash.getCommands().map(entry => entry.command), ['count']);
	await slash.executeCommand('count', '  three  ', URI.parse('test://private/session'));
	assert.equal(placed.length, 1);
	placed[0]!.action('unknown');
	placed[0]!.action('next');
	assert.deepEqual(events, [{ type: 'activate' }, { type: 'command.run', command: 'count', args: 'three' }, { type: 'ui.action', id: 'count', action: 'next' }].map(event => ({ ...event, slots: ['abovePrompt'] })));
	const active = snapshot('digest');
	await bridge.update({ ...active, generation: 2, extensions: active.extensions.map(owner => ({ ...owner, registrations: [] })) });
	assert.deepEqual(slash.getCommands(), []);
	assert.equal(placed[0]!.signal.aborted, true);
	await pending.complete([{ kind: 'place', view: band }]);
	await Promise.resolve();
	assert.equal(placed.length, 1);
	assert.deepEqual(errors, []);
});

test('dynamic Mod choices use the owning registration, discard UI effects and stop on cancellation or unload', async () => {
	using slash = new ChatSlashCommandService();
	const calls: { data: JsonValue; signal: AbortSignal; }[] = [];
	const errors: unknown[] = [];
	const pending = new DeferredPromise<JsonValue>();
	const command = 'pick';
	let reply: JsonValue | Promise<JsonValue> = [];
	using bridge = new MainThreadMods(2000, {
		invoke: async (request: ExtensionHostInvocationRequest, signal: AbortSignal) => {
			assert.equal(request.extensionId, 'test/places');
			assert.equal(request.registrationId, 'ash.mod.places');
			const { data } = request.payload as { data: Record<string, JsonValue>; };
			if (data.type === 'activate') return [{
				kind: 'register', command: {
					name: command, description: 'Pick', parameters: [
						{ name: 'area', choices: ['North Bay', 'West'] }, { name: 'city', choices: 'dynamic' },
						{ name: 'street', kind: 'option', choices: 'search' },
					]
				}
			}];
			calls.push({ data, signal });
			return reply;
		},
	} as unknown as IExtensionHostApi, {
		getExtensionPointContributions: () => [{
			description: { id: 'test.places', sourceKind: 'plugin', runtimeBinding: { runtimeId: 'test/places', packageDigest: 'digest' } },
			value: [{ id: 'places', commands: [command] }],
		}],
	} as unknown as IExtensionService, slash, {
		_serviceBrand: undefined,
		slots: ['abovePrompt'], registerSlot: () => { throw new Error('Unexpected slot registration'); },
		registerHomeEffect: () => { throw new Error('Unexpected home effect'); },
		capture: () => { throw new Error('Completion must not place a view'); },
	}, { error: (...args: unknown[]) => { errors.push(args); } } as unknown as ILogService);
	await bridge.update({
		generation: 1, extensions: [{
			id: 'test/places', packageDigest: 'digest', lifecycle: 'ready', incarnation: 1, activationGeneration: 1,
			registrations: [{ kind: 'dataChannel', channelId: 'mod.ui.v1', registrationId: 'ash.mod.places' }],
		}]
	} as unknown as ExtensionHostFleetSnapshot);
	const parameters = slash.getCommands()[0]!.parameters!;
	const complete = (text: string, cursor = text.length) => suggestSlashParameters(parameters, text, cursor);
	await complete('W');
	// Without quotes these are two positional values, exactly as at submission.
	assert.deepEqual((await complete('North Bay '))?.items.map(item => item.label), ['--street']);
	assert.equal(calls.length, 0);
	reply = ['Blue Hill', 'Amber'];
	const middle = await complete('"North Bay" Blu --street secret', 15);
	assert.deepEqual(middle?.items.map(item => item.insert), ['"Blue Hill"']);
	assert.deepEqual(calls[0]?.data, { type: 'command.complete', command, parameter: 'city', params: { area: 'North Bay' } });
	reply = ['Park'];
	assert.deepEqual((await complete('West Elm --street '))?.items.map(item => item.label), ['Park']);
	const request = { type: 'command.complete', command, parameter: 'street', params: { area: 'West', city: 'Elm' } };
	assert.deepEqual(calls[1]?.data, { ...request, query: '' });
	using typing = new CancellationTokenSource();
	const initial = 'West Elm --street X';
	const superseded = suggestSlashParameters(parameters, initial, initial.length, typing.token);
	typing.cancel();
	assert.equal(await superseded, undefined);
	const prefix = 'West Elm --street "Xi Hu';
	reply = ['西湖路', 'West Lake'];
	const matches = await complete(prefix + 'private" --later secret', prefix.length);
	assert.equal(calls.length, 3);
	assert.deepEqual(calls[2]?.data, { ...request, query: 'Xi Hu' });
	assert.deepEqual(matches?.items.map(item => item.insert), ['西湖路', '"West Lake"']);
	for (const value of [[], [{ kind: 'place', view: band }], ['x', 'x'], ['a\nb'], ['x'.repeat(129)], Array.from({ length: 129 }, (_, i) => String(i))]) {
		reply = value;
		assert.deepEqual((await complete('West Elm --street '))?.items, []);
	}
	assert.equal(errors.length, 5);
	reply = pending.p;
	using source = new CancellationTokenSource();
	const stale = suggestSlashParameters(parameters, 'West ', 5, source.token);
	const staleSignal = calls.at(-1)!.signal;
	source.cancel();
	assert.equal(staleSignal.aborted, true);
	assert.equal(await stale, undefined);
	const retired = complete('West Elm --street ');
	const retiredSignal = calls.at(-1)!.signal;
	await bridge.update({ generation: 2, extensions: [] } as unknown as ExtensionHostFleetSnapshot);
	assert.equal(retiredSignal.aborted, true);
	await pending.complete(['Late']);
	assert.deepEqual((await retired)?.items, []);
	const count = calls.length;
	await complete('West ');
	assert.equal(calls.length, count);
	assert.equal(errors.length, 5);
});

test('an attested plugin can show only one view and loses it when access is withdrawn', async () => {
	using slash = new ChatSlashCommandService();
	const placements: ModPlacement[] = [];
	const command = 'slot-demo';
	const runtimeId = 'example/mod-slots:counter';
	const binding = { runtimeId, packageDigest: 'runtime-digest' };
	const description = { id: 'example.mod-slots', sourceKind: 'plugin', packageSha256: 'catalog-digest', runtimeBinding: binding };
	const commands = new SlashCommandCatalog([], []);
	using listener = slash.onDidChangeCommands(() => commands.setClientCommands(slash.getCommands()));
	const calls: JsonValue[] = [];
	let enabled = false;
	let effects: JsonValue = [];
	const errors: unknown[] = [];
	using bridge = new MainThreadMods(1000, {
		invoke: async (request: ExtensionHostInvocationRequest) => {
			assert.equal(request.extensionId, runtimeId);
			const { data } = request.payload as { data: Record<string, JsonValue>; };
			if (data.type === 'activate') return [{
				kind: 'register', command: {
					name: command, description: 'Counter', parameters: [
						{ name: 'start', choices: ['0', '5', '10'] }, { name: 'step', kind: 'option', choices: ['1', '2', '5'] },
					]
				}
			}];
			calls.push(data);
			return effects;
		},
	} as unknown as IExtensionHostApi, {
		getExtensionPointContributions: () => enabled ? [{ description, value: [{ id: 'counter', commands: [command] }] }] : [],
	} as unknown as IExtensionService, slash, {
		_serviceBrand: undefined,
		slots: ['pane', 'titlebar', 'statusLine'], registerSlot: () => { throw new Error('Unexpected slot registration'); },
		registerHomeEffect: () => { throw new Error('Unexpected home effect'); },
		capture: () => async placement => { placements.push(placement); },
	}, { error: (...args: unknown[]) => { errors.push(args); } } as unknown as ILogService);
	const snapshot = (id = runtimeId, packageDigest = binding.packageDigest) => ({
		generation: 1, extensions: [{
			id, packageDigest, lifecycle: 'ready', incarnation: 1, activationGeneration: 1,
			registrations: [{ kind: 'dataChannel', channelId: 'mod.ui.v1', registrationId: 'ash.mod.counter' }],
		}],
	} as unknown as ExtensionHostFleetSnapshot);
	await bridge.update(snapshot());
	assert.deepEqual(slash.getCommands(), []);
	enabled = true;
	await bridge.update(snapshot(description.id));
	assert.deepEqual(slash.getCommands(), []);
	await bridge.update(snapshot(runtimeId, description.packageSha256));
	assert.deepEqual(slash.getCommands(), []);
	description.sourceKind = 'user';
	await bridge.update(snapshot());
	assert.deepEqual(slash.getCommands(), []);
	description.sourceKind = 'plugin';
	await bridge.update(snapshot());
	assert.equal(slash.getCommands()[0]?.command, command);
	const parameters = commands.parameters(command)!;
	assert.deepEqual((await suggestSlashParameters(parameters, '5 --step ', 9))?.items.map(item => item.label), ['1', '2', '5']);
	assert.deepEqual(calls, []);
	await assert.rejects(slash.executeCommand(command, '5 --bad 2', URI.parse('test://private/session')));
	assert.deepEqual(calls, []);
	await slash.executeCommand(command, '5 --step 2', URI.parse('test://private/session'));
	assert.deepEqual(calls, [{ type: 'command.run', command, args: '5 --step 2', params: { start: '5', step: '2' }, slots: ['pane', 'titlebar', 'statusLine'] }]);
	const run = () => slash.executeCommand(command, '', URI.parse('test://private/session'));
	const show = (id: string, slot: string) => ({ kind: 'place', view: { ...band, id, slot } });
	effects = [show('count', 'pane')];
	await run();
	assert.deepEqual(placements.map(p => [p.extensionId, p.view.slot]), [[description.id, 'pane']]);
	effects = [show('count', 'pane'), show('label', 'statusLine')];
	await assert.rejects(run(), TypeError);
	assert.ok(placements.every(p => !p.signal.aborted));
	effects = [show('count', 'titlebar')];
	await run();
	assert.equal(placements[0]!.signal.aborted, true);
	assert.equal(placements[1]!.signal.aborted, false);
	assert.equal(placements[1]!.view.slot, 'titlebar');
	enabled = false;
	await bridge.update(snapshot());
	assert.deepEqual(slash.getCommands(), []);
	assert.equal(commands.parameters(command), undefined);
	assert.ok(placements.every(p => p.signal.aborted));
	assert.deepEqual(errors, []);
});
