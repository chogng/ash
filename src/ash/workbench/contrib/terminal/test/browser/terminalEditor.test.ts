import { Emitter, Event } from '../../../../../base/common/event.js';
import { Direction, Orientation } from '../../../../../base/browser/ui/grid/grid.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TerminalEditorService } from '../../browser/terminalEditorService.js';
import { ITerminalService, type ITerminalInstance, type ICreateTerminalOptions, type TerminalInstanceState } from '../../browser/terminal.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IEditorGroupsService, GroupDirection, type IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { TerminalLocation } from '../../../../../platform/terminal/common/terminal.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { TerminalEditorInput } from '../../browser/terminalEditorInput.js';
import { TerminalInputSerializer } from '../../browser/terminalEditorSerializer.js';
import { getTerminalUri, parseTerminalUri, getInstanceFromResource } from '../../browser/terminalUri.js';
import { EditorInputSerializerRegistry } from '../../../../services/editor/common/editorInputSerializer.js';

ensureNoDisposablesAreLeakedInTestSuite();

suite('Terminal editor resource boundary', () => {
	test('working sets persist only identity, not executable configuration', () => {
		const registry = new EditorInputSerializerRegistry();
		using registration = registry.register(new TerminalInputSerializer());
		const resource = getTerminalUri('session-one', 3, 'Shell');
		const saved = registry.serialize(new TerminalEditorInput(resource));
		assert.deepEqual(saved.value, { resource: resource.toString() });
		const restored = registry.deserialize(saved);
		assert.ok(restored instanceof TerminalEditorInput);
		assert.equal(restored.label, 'Shell');
		assert.equal(restored.terminalInstance, undefined);
	});

	test('nested terminal splits round-trip their pane identities and orientations', () => {
		const serializer = new TerminalInputSerializer();
		const first = getTerminalUri('first', 1);
		const second = getTerminalUri('second', 2);
		const third = getTerminalUri('third', 3);
		const input = new TerminalEditorInput(first);
		input.addPane(second, Direction.Right);
		input.addPane(third, Direction.Down, second);
		const mixed = serializer.deserialize(serializer.serialize(input));
		assert.deepEqual(mixed.layout.get(), input.layout.get());
		mixed.activeResource = third;
		mixed.removePane(third);
		assert.equal(mixed.activeResource?.path, second.path, 'focus stays in the affected branch when its last split closes');
		input.removePane(first);
		const restored = serializer.deserialize(serializer.serialize(input));
		assert.equal(restored.resource.path, first.path);
		assert.deepEqual(restored.layout.get(), {
			orientation: Orientation.VERTICAL, size: 1, children: [
				{ resource: second, size: 0.5 }, { resource: third, size: 0.5 },
			]
		});
		const legacy = serializer.deserialize({
			resource: first.toString(), panes: [
				{ resource: second.toString(), size: 0.75 }, { resource: third.toString(), size: 0.25 },
			]
		});
		assert.deepEqual(legacy.layout.get(), {
			orientation: Orientation.VERTICAL, size: 1, children: [
				{ resource: second, size: 0.75 }, { resource: third, size: 0.25 },
			]
		});
	});

	test('left and up splits insert before their source in the same row or column', () => {
		const source = getTerminalUri('directions', 1);
		const right = getTerminalUri('directions', 2);
		const left = getTerminalUri('directions', 3);
		const up = getTerminalUri('directions', 4);
		const input = new TerminalEditorInput(source);
		input.addPane(right, Direction.Right);
		input.addPane(left, Direction.Left, source);
		input.addPane(up, Direction.Up, right);
		assert.deepEqual(input.layout.get(), {
			orientation: Orientation.HORIZONTAL, size: 1, children: [
				{ resource: left, size: 0.25 }, { resource: source, size: 0.25 },
				{ orientation: Orientation.VERTICAL, size: 0.5, children: [{ resource: up, size: 0.5 }, { resource: right, size: 0.5 }] },
			]
		});
	});

	test('incarnations with a reused instance number cannot bind an old resource', () => {
		const instance = { resource: getTerminalUri('current-session', 1, 'New') };
		assert.equal(getInstanceFromResource([instance], getTerminalUri('old-session', 1)), undefined);
		assert.equal(getInstanceFromResource([instance], instance.resource.with({ fragment: 'Old label', query: 'command' })), instance);
	});

	test('rejects forged resource schemes, authorities, IDs and persistence values', () => {
		for (const value of ['file:/session/1', 'vscode-terminal://host/session/1', 'vscode-terminal:/session/0', 'vscode-terminal:/session/1x', 'vscode-terminal:/session/9007199254740992', 'vscode-terminal:/session/1/extra']) {
			assert.throws(() => parseTerminalUri(URI.parse(value)), TypeError);
		}
		const serializer = new TerminalInputSerializer();
		for (const value of [null, [], {}, { resource: 3 }, { resource: 'file:/session/1' }]) assert.throws(() => serializer.deserialize(value), TypeError);
	});
});


suite('Terminal editor destination', () => {
	test('a background open keeps the original input target through editor selection notifications', async () => {
		using changed = new Emitter<void>();
		const original = { resource: getTerminalUri('session', 1), target: TerminalLocation.Panel } as ITerminalInstance;
		const background = { resource: getTerminalUri('session', 2), target: TerminalLocation.Panel } as ITerminalInstance;
		let active = original;
		let selected: TerminalEditorInput | undefined;
		const terminals = {
			instances: [original, background], onDidDisposeInstance: Event.None, onDidChangeInstances: Event.None,
			setActiveInstance: (instance: ITerminalInstance) => { active = instance; },
		} as unknown as ITerminalService;
		const editors = {
			onDidActiveEditorChange: changed.event,
			get activeEditor() { return selected; },
			openEditor: async (input: TerminalEditorInput) => { selected = input; changed.fire(); },
		} as unknown as IEditorService;
		const groups = { groups: [], onDidChangeGroups: Event.None } as unknown as IEditorGroupsService;
		using service = new TerminalEditorService(terminals, editors, groups);
		await service.openEditor(background, { preserveFocus: true });
		assert.equal(active, original);
		await service.openEditor(background);
		assert.equal(active, background);
	});

	test('the captured auxiliary group receives the same instance even when another group is active', async () => {
		const instance = { resource: getTerminalUri('session', 1), target: TerminalLocation.Panel } as ITerminalInstance;
		const requests: unknown[] = [];
		const terminals = { instances: [instance], onDidDisposeInstance: Event.None, onDidChangeInstances: Event.None, setActiveInstance: (active: ITerminalInstance) => { assert.equal(active, instance); } } as unknown as ITerminalService;
		const editors = { onDidActiveEditorChange: Event.None, openEditor: async (input, options, target) => { requests.push([input, options, target]); } } as IEditorService;
		const groups = { groups: [], onDidChangeGroups: Event.None } as unknown as IEditorGroupsService;
		using service = new TerminalEditorService(terminals, editors, groups);
		await service.openEditor(instance, { viewColumn: 12 });
		assert.equal(instance.target, TerminalLocation.Editor);
		const [input, options, target] = requests[0] as [TerminalEditorInput, unknown, unknown];
		assert.equal(input.terminalInstance, instance);
		assert.deepEqual(options, { pinned: true, ignoreError: true, preserveFocus: undefined });
		assert.deepEqual(target, { groupId: 12 });
	});
});

function splitFixture(expectedDirection = GroupDirection.RIGHT) {
	const lifetime = new DisposableStore();
	const state = lifetime.add(new Emitter<TerminalInstanceState>());
	const source = { resource: getTerminalUri('split', 1), target: TerminalLocation.Editor, state: 'running', onDidChangeState: state.event, shellLaunchConfig: { executable: '/bin/bash', env: { TEST: 'retained' } } } as unknown as ITerminalInstance;
	const created = { resource: getTerminalUri('split', 2), target: TerminalLocation.Editor } as ITerminalInstance;
	const input = new TerminalEditorInput(source.resource!, source);
	const origin = { id: 7, inputs: [input], onDidChangeEditors: Event.None } as unknown as IEditorGroup;
	const destination = { id: 8, inputs: [], onDidChangeEditors: Event.None } as unknown as IEditorGroup;
	const allGroups = [origin];
	const instances = [source];
	const closed: ITerminalInstance[] = [];
	const removed: IEditorGroup[] = [];
	const requests: ICreateTerminalOptions[] = [];
	let create = async (options: ICreateTerminalOptions): Promise<ITerminalInstance> => {
		requests.push(options);
		instances.push(created);
		return created;
	};
	const terminals = { instances, onDidDisposeInstance: Event.None, onDidChangeInstances: Event.None, createTerminal: (options: ICreateTerminalOptions) => create(options), closeTerminal: async (instance: ITerminalInstance) => { closed.push(instance); instances.splice(instances.indexOf(instance), 1); } } as unknown as ITerminalService;
	const groups = {
		groups: allGroups, onDidChangeGroups: Event.None,
		getGroup: (id: number) => allGroups.find(group => group.id === id),
		addGroup: (reference: IEditorGroup, direction: GroupDirection) => { assert.equal(reference, origin); assert.equal(direction, expectedDirection); allGroups.push(destination); return destination; },
		removeGroup: async (group: IEditorGroup) => { removed.push(group); allGroups.splice(allGroups.indexOf(group), 1); return true; },
	} as unknown as IEditorGroupsService;
	const service = lifetime.add(new TerminalEditorService(terminals, { onDidActiveEditorChange: Event.None } as IEditorService, groups));
	return { lifetime, input, source, created, destination, allGroups, instances, state, closed, removed, requests, service, setCreate: (value: typeof create) => create = value };
}

test('a downward split opens a separate group without changing the source tab or stealing focus', async () => {
	const f = splitFixture(GroupDirection.DOWN);
	using lifetime = f.lifetime;
	await f.service.splitInstance(f.source, { direction: GroupDirection.DOWN, preserveFocus: true });
	assert.deepEqual(f.requests[0]?.location, { parentTerminal: f.source, viewColumn: f.destination.id, preserveFocus: true });
	assert.deepEqual(f.input.panes.get().map(pane => pane.resource), [f.source.resource]);
	assert.deepEqual(f.closed, []);
	assert.deepEqual(f.removed, []);
});

test('the focused shell determines the source when an editor holds several panes', async () => {
	const f = splitFixture();
	using lifetime = f.lifetime;
	f.instances.push(f.created);
	f.input.addPane(f.created.resource!, Direction.Down);
	f.input.activeResource = f.created.resource;
	assert.equal(f.service.getInstanceFromInput(f.input), f.created);
	await f.service.detachInstance(f.created);
	assert.equal(f.service.getInstanceFromInput(f.input), f.source);
});

test('an unavailable terminal tab cannot create a split process', async () => {
	const f = splitFixture();
	using lifetime = f.lifetime;
	f.instances.length = 0;
	await assert.rejects(f.service.splitInstance(f.source), isCancellationError);
	assert.deepEqual(f.requests, []);
});

test('a shell created after its split tab closes is released', async () => {
	const f = splitFixture();
	using lifetime = f.lifetime;
	const pending = new DeferredPromise<ITerminalInstance>();
	f.setCreate(() => pending.p);
	const rejected = assert.rejects(f.service.splitInstance(f.source), isCancellationError);
	f.allGroups.length = 0;
	f.instances.push(f.created);
	await pending.complete(f.created);
	await rejected;
	assert.deepEqual(f.input.panes.get().map(pane => pane.resource), [f.source.resource]);
	assert.deepEqual(f.closed, [f.created]);
});

test('editor terminal split captures the original group and reuses parent launch resolution', async () => {
	const f = splitFixture();
	using lifetime = f.lifetime;
	assert.equal(await f.service.splitInstance(f.source), f.created);
	assert.equal(f.requests[0]?.config, f.source.shellLaunchConfig);
	assert.deepEqual(f.requests[0]?.location, { parentTerminal: f.source, viewColumn: 8, preserveFocus: undefined });
	assert.deepEqual(f.closed, []);
	assert.deepEqual(f.removed, []);
});

test('editor terminal split removes only its empty destination after creation fails', async () => {
	const f = splitFixture();
	using lifetime = f.lifetime;
	f.setCreate(async () => { throw new Error('Shell launch failed'); });
	await assert.rejects(f.service.splitInstance(f.source), /Shell launch failed/);
	assert.deepEqual(f.instances, [f.source]);
	assert.deepEqual(f.closed, []);
	assert.deepEqual(f.removed, [f.destination]);
});

test('editor terminal split closes a late new process after the parent changes generation', async () => {
	const f = splitFixture();
	using lifetime = f.lifetime;
	const pending = new DeferredPromise<ITerminalInstance>();
	f.setCreate(() => pending.p);
	const splitting = f.service.splitInstance(f.source);
	const rejected = assert.rejects(splitting, isCancellationError);
	f.state.fire('disconnected');
	f.instances.push(f.created);
	await pending.complete(f.created);
	await rejected;
	assert.deepEqual(f.instances, [f.source]);
	assert.deepEqual(f.closed, [f.created]);
	assert.deepEqual(f.removed, [f.destination]);
});
