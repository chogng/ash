import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { StorageScope, StorageTarget, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { Memento } from '../../../../../workbench/common/memento.js';
import { BrowserStorageService, StorageFlushScheduler, migrateBrowserStorage } from '../../../../../workbench/services/storage/browser/storageService.js';

test('storage startup retires the Code namespace, restores all scopes and archives conflicting values', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	try {
		const backend = dom.window.localStorage;
		const entry = (value: string) => ({ value, target: StorageTarget.MACHINE });
		const legacy = JSON.stringify({ version: 1, entries: { editors: entry('paper'), layout: entry('code') } });
		backend.setItem('ash.code.storage.workspace.research', legacy);
		backend.setItem('ash.storage.workspace.research', JSON.stringify({ version: 1, entries: { layout: entry('current') } }));
		backend.setItem('ash.code.storage.application', JSON.stringify({ version: 1, entries: { fonts: entry('font-cache') } }));
		backend.setItem('ash.code.storage.profile.sessions', JSON.stringify({ version: 1, entries: { sidebar: entry('360') } }));
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'research', profileId: 'sessions', flushInterval: 0 });
		assert.deepEqual([
			storage.get('editors', StorageScope.WORKSPACE), storage.get('layout', StorageScope.WORKSPACE),
			storage.get('fonts', StorageScope.APPLICATION), storage.get('sidebar', StorageScope.PROFILE),
		], ['paper', 'current', 'font-cache', '360']);
		assert.equal(backend.getItem('ash.storage.v1.code.workspace.research'), legacy);
		assert.deepEqual(['application', 'workspace.research'].map(scope => backend.getItem(`ash.code.storage.${scope}`)), [null, null]);
		assert.equal(backend.getItem('ash.code.storage.workspace.research'), null);
		storage.remove('editors', StorageScope.WORKSPACE);
		using restored = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'research', profileId: 'sessions', flushInterval: 0 });
		assert.equal(restored.get('editors', StorageScope.WORKSPACE), undefined, 'Archived data must never be replayed');
		assert.equal(restored.isNew(StorageScope.PROFILE), false);
	} finally { dom.window.close(); }
});

test('namespace migration resumes after interrupted cleanup without replacing current state', () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		const backend = dom.window.localStorage;
		const original = JSON.stringify({ version: 1, entries: { saved: { value: 'old', target: StorageTarget.USER } } });
		backend.setItem('ash.code.storage.application', original);
		const interrupted = new Proxy(backend, {
			get(target, property) {
				if (property === 'removeItem') { return () => { throw new Error('Interrupted cleanup'); }; }
				const value = Reflect.get(target, property);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
		assert.throws(() => migrateBrowserStorage(interrupted), /Interrupted cleanup/);
		assert.equal(backend.getItem('ash.storage.v1.code.application'), original);
		backend.setItem('ash.storage.application', JSON.stringify({ version: 1, entries: { saved: { value: 'current', target: StorageTarget.USER } } }));
		migrateBrowserStorage(backend);
		assert.deepEqual(JSON.parse(backend.getItem('ash.storage.application')!).entries, { saved: { value: 'current', target: StorageTarget.USER } });
		assert.equal(backend.getItem('ash.code.storage.application'), null);
		migrateBrowserStorage(backend);
		assert.equal(backend.getItem('ash.storage.v1.code.application'), original);
	} finally { dom.window.close(); }
});

test('a fresh device pairing clears only the active tab scopes and keeps the new credential', () => {
	const dom = new JSDOM('', { url: 'https://phone.example.test' });
	try {
		const backend = dom.window.sessionStorage;
		const options = { ownerWindow: dom.window as unknown as Window, workspaceId: 'mobile', backend, flushInterval: 0 };
		const scopes = [StorageScope.WORKSPACE, StorageScope.PROFILE, StorageScope.APPLICATION];
		backend.setItem('ash.appServer.session', 'next');
		dom.window.localStorage.setItem('ash.storage.workspace.mobile', 'persistent');
		{
			using previous = new BrowserStorageService(options);
			for (const scope of scopes) previous.store('draft', 'previous', scope, StorageTarget.USER);
		}
		{
			using reloaded = new BrowserStorageService(options);
			for (const scope of scopes) assert.equal(reloaded.get('draft', scope), 'previous');
		}
		using paired = new BrowserStorageService({ ...options, reset: true });
		for (const scope of scopes) assert.equal(paired.get('draft', scope), undefined);
		assert.equal(backend.getItem('ash.appServer.session'), 'next');
		assert.equal(dom.window.localStorage.getItem('ash.storage.workspace.mobile'), 'persistent');
	} finally { dom.window.close(); }
});

test('Browser storage persists scoped values and target metadata', () => {
	const dom = new JSDOM('<!doctype html><body></body>', {
		url: 'https://ash.test',
	});
	const first = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-a',
		backend: dom.window.localStorage,
		flushInterval: 0,
	});
	assert.equal(first.isNew(StorageScope.APPLICATION), true);
	assert.equal(first.isNew(StorageScope.PROFILE), true);
	assert.equal(first.isNew(StorageScope.WORKSPACE), true);
	first.store('shared', 'application', StorageScope.APPLICATION, StorageTarget.USER);
	first.store('shared', 42, StorageScope.PROFILE, StorageTarget.MACHINE);
	first.store('shared', true, StorageScope.WORKSPACE, StorageTarget.MACHINE);

	assert.equal(first.get('shared', StorageScope.APPLICATION), 'application');
	assert.equal(first.getNumber('shared', StorageScope.PROFILE), 42);
	assert.equal(first.getBoolean('shared', StorageScope.WORKSPACE), true);
	assert.deepEqual(first.keys(StorageScope.APPLICATION, StorageTarget.USER), ['shared']);
	assert.deepEqual(first.keys(StorageScope.PROFILE, StorageTarget.MACHINE), ['shared']);
	assert.equal(first.isNew(StorageScope.WORKSPACE), true);
	first.dispose();

	const restored = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-a',
		backend: dom.window.localStorage,
		flushInterval: 0,
	});
	assert.equal(restored.get('shared', StorageScope.APPLICATION), 'application');
	assert.equal(restored.getNumber('shared', StorageScope.PROFILE), 42);
	assert.equal(restored.getBoolean('shared', StorageScope.WORKSPACE), true);
	assert.equal(restored.isNew(StorageScope.APPLICATION), false);
	assert.equal(restored.isNew(StorageScope.PROFILE), false);
	assert.equal(restored.isNew(StorageScope.WORKSPACE), false);
	restored.dispose();
	dom.window.close();
});

test('Browser storage isolates workspaces while retaining profile state', () => {
	const dom = new JSDOM('<!doctype html><body></body>', {
		url: 'https://ash.test',
	});
	const first = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-a',
		backend: dom.window.localStorage,
		flushInterval: 0,
	});
	first.store('size', 260, StorageScope.PROFILE, StorageTarget.MACHINE);
	first.store('visible', false, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	first.switchWorkspace('workspace-b');
	assert.equal(first.isNew(StorageScope.WORKSPACE), true);
	assert.equal(first.getNumber('size', StorageScope.PROFILE), 260);
	assert.equal(first.getBoolean('visible', StorageScope.WORKSPACE), undefined);
	first.store('visible', true, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	first.switchWorkspace('workspace-a');
	assert.equal(first.isNew(StorageScope.WORKSPACE), true);
	assert.equal(first.getBoolean('visible', StorageScope.WORKSPACE), false);
	first.switchWorkspace('workspace-b');
	assert.equal(first.getBoolean('visible', StorageScope.WORKSPACE), true);
	first.dispose();

	const second = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-b',
		backend: dom.window.localStorage,
		flushInterval: 0,
	});
	assert.equal(second.getNumber('size', StorageScope.PROFILE), 260);
	assert.equal(second.getBoolean('visible', StorageScope.WORKSPACE), true);
	assert.equal(second.isNew(StorageScope.WORKSPACE), false);
	second.dispose();
	dom.window.close();
});

test('profiles share application and workspace state while keeping their preferences separate', () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		const options = { ownerWindow: dom.window as unknown as Window, workspaceId: 'shared', flushInterval: 0 };
		using first = new BrowserStorageService({ ...options, profileId: 'first' });
		first.store('shared', 'application', StorageScope.APPLICATION, StorageTarget.USER);
		first.store('layout', 'workspace', StorageScope.WORKSPACE, StorageTarget.MACHINE);
		first.store('preference', 'first', StorageScope.PROFILE, StorageTarget.USER);
		using second = new BrowserStorageService({ ...options, profileId: 'second' });
		assert.deepEqual([
			second.get('shared', StorageScope.APPLICATION), second.get('layout', StorageScope.WORKSPACE), second.get('preference', StorageScope.PROFILE),
		], ['application', 'workspace', undefined]);
		second.store('preference', 'second', StorageScope.PROFILE, StorageTarget.USER);
		using restored = new BrowserStorageService({ ...options, profileId: 'first' });
		assert.equal(restored.get('preference', StorageScope.PROFILE), 'first');
	} finally { dom.window.close(); }
});

test('Browser storage saves and reloads Mementos across workspace changes', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', {
		url: 'https://ash.test',
	});
	const seed = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-b',
		backend: dom.window.localStorage,
		flushInterval: 0,
	});
	seed.store('memento/test.workspace', JSON.stringify({ value: 'workspace-b' }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	seed.dispose();

	const storage = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-a',
		backend: dom.window.localStorage,
		flushInterval: 0,
	});
	using listeners = new DisposableStore();
	const memento = new Memento<{ value: string; }>('test.workspace', storage);
	const state = memento.getMemento(StorageScope.WORKSPACE, StorageTarget.MACHINE);
	listeners.add(storage.onWillSaveState(() => memento.saveMemento()));
	memento.onDidChangeValue(StorageScope.WORKSPACE, listeners)(event => {
		if (event.external) memento.reloadMemento(StorageScope.WORKSPACE);
	});
	state.value = 'workspace-a';

	await storage.flush(WillSaveStateReason.WORKSPACE_CHANGE);
	storage.switchWorkspace('workspace-b');
	assert.equal(state.value, 'workspace-b');

	storage.switchWorkspace('workspace-a');
	assert.equal(state.value, 'workspace-a');

	listeners.dispose();
	storage.dispose();
	dom.window.close();
});

test('Browser storage emits changes and will-save lifecycle events', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', {
		url: 'https://ash.test',
	});
	const disposables = new DisposableStore();
	const storage = disposables.add(new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-a',
		backend: dom.window.localStorage,
		flushInterval: 0,
	}));
	const changes: string[] = [];
	const saves: WillSaveStateReason[] = [];
	disposables.add(storage.onDidChangeValue(({ key }) => changes.push(key)));
	disposables.add(storage.onWillSaveState(({ reason }) => saves.push(reason)));

	storage.store('one', 1, StorageScope.PROFILE, StorageTarget.MACHINE);
	storage.store('one', 1, StorageScope.PROFILE, StorageTarget.MACHINE);
	storage.remove('one', StorageScope.PROFILE);
	await storage.flush(WillSaveStateReason.SHUTDOWN);

	assert.deepEqual(changes, ['one', 'one']);
	assert.deepEqual(saves, [WillSaveStateReason.SHUTDOWN]);
	dom.window.dispatchEvent(new dom.window.Event('pagehide'));
	assert.deepEqual(saves, [WillSaveStateReason.SHUTDOWN]);

	disposables.dispose();
	dom.window.close();
});

test('Browser storage projects external document changes', () => {
	const dom = new JSDOM('<!doctype html><body></body>', {
		url: 'https://ash.test',
	});
	const disposables = new DisposableStore();
	const storage = disposables.add(new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-a',
		backend: dom.window.localStorage,
		flushInterval: 0,
	}));
	storage.store('size', 260, StorageScope.PROFILE, StorageTarget.MACHINE);
	const externalChanges: string[] = [];
	disposables.add(storage.onDidChangeValue((event) => {
		if (event.external) externalChanges.push(event.key);
	}));
	const storageKey = [...Array(dom.window.localStorage.length).keys()]
		.map((index) => dom.window.localStorage.key(index))
		.find((key) => key?.includes('.profile.'));
	assert.ok(storageKey);
	const document = JSON.parse(dom.window.localStorage.getItem(storageKey)!) as {
		entries: Record<string, { value: string; target: string; }>;
	};
	document.entries.size!.value = '310';
	const newValue = JSON.stringify(document);
	dom.window.localStorage.setItem(storageKey, newValue);
	dom.window.dispatchEvent(new dom.window.StorageEvent('storage', {
		key: storageKey,
		newValue,
		storageArea: dom.window.localStorage,
	}));

	assert.equal(storage.getNumber('size', StorageScope.PROFILE), 310);
	assert.deepEqual(externalChanges, ['size']);

	disposables.dispose();
	dom.window.close();
});

test('Browser storage reports malformed persisted documents and falls back', () => {
	const dom = new JSDOM('<!doctype html><body></body>', {
		url: 'https://ash.test',
	});
	dom.window.localStorage.setItem(
		'ash.storage.profile.default',
		JSON.stringify({ version: 99 }),
	);
	const errors: unknown[] = [];
	const storage = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace-a',
		backend: dom.window.localStorage,
		flushInterval: 0,
		onError: (error) => errors.push(error),
	});

	assert.equal(storage.get('missing', StorageScope.PROFILE), undefined);
	assert.equal(storage.isNew(StorageScope.PROFILE), false);
	assert.equal(errors.length, 1);

	storage.dispose();
	dom.window.close();
});

test('periodic storage saves stop while hidden and persist boundary state and background writes', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test', pretendToBeVisual: true });
	const timers = new Map<number, () => void>();
	let sequence = 0;
	dom.window.setTimeout = ((callback: () => void) => { timers.set(++sequence, callback); return sequence; }) as typeof dom.window.setTimeout;
	dom.window.clearTimeout = id => { if (id !== undefined) timers.delete(id); };
	let hidden = false;
	Object.defineProperty(dom.window.document, 'hidden', { get: () => hidden });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'background' });
		let saves = 0;
		using listener = storage.onWillSaveState(() => { storage.store('layout', String(++saves), StorageScope.WORKSPACE, StorageTarget.MACHINE); });
		assert.equal(timers.size, 1);
		const fire = [...timers.values()][0]!;
		timers.clear();
		fire();
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(saves, 1);
		assert.equal(timers.size, 1);
		hidden = true;
		dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual([saves, timers.size], [2, 0]);
		storage.store('background-task', 'saved', StorageScope.WORKSPACE, StorageTarget.MACHINE);
		using restored = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'background', flushInterval: 0 });
		assert.deepEqual([restored.get('layout', StorageScope.WORKSPACE), restored.get('background-task', StorageScope.WORKSPACE)], ['2', 'saved']);
		hidden = false;
		dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual([saves, timers.size], [3, 1]);
		storage.dispose();
		assert.equal(timers.size, 0);
	} finally { dom.window.close(); }
});


test('hidden storage saves drain a pending boundary without overlapping and retry failures', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test', pretendToBeVisual: true });
	const timers = new Map<number, () => void>();
	let sequence = 0;
	dom.window.setTimeout = ((callback: () => void) => { timers.set(++sequence, callback); return sequence; }) as typeof dom.window.setTimeout;
	dom.window.clearTimeout = id => { if (id !== undefined) timers.delete(id); };
	let hidden = false;
	Object.defineProperty(dom.window.document, 'hidden', { get: () => hidden });
	let finish: (() => void) | undefined;
	let holdNext = false;
	let saves = 0;
	let fail = false;
	const failure = new Error('storage fixture failure');
	const errors: unknown[] = [];
	try {
		using scheduler = new StorageFlushScheduler(dom.window as unknown as Window, 5000, async () => {
			saves++;
			if (saves === 1 || holdNext) {
				holdNext = false;
				await new Promise<void>(resolve => { finish = resolve; });
			}
			if (fail) throw failure;
		}, error => errors.push(error));
		const fire = [...timers.values()][0]!;
		timers.clear();
		fire();
		hidden = true;
		dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
		assert.deepEqual([saves, timers.size], [1, 0], 'A pending save is not duplicated concurrently');
		finish!();
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual([saves, timers.size], [2, 0], 'The final boundary save drains before suspension');
		fail = true;
		dom.window.dispatchEvent(new dom.window.Event('pagehide'));
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual(errors, [failure]);
		assert.equal(timers.size, 1, 'Persistence failures retain a retry even while hidden');
		fail = false;
		const retry = [...timers.values()][0]!;
		timers.clear();
		retry();
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual([saves, timers.size], [4, 0]);
		holdNext = true;
		dom.window.dispatchEvent(new dom.window.Event('pagehide'));
		scheduler.scheduleRetry();
		scheduler.scheduleRetry();
		assert.deepEqual([saves, timers.size], [5, 0], 'Retry requests do not overlap a running save');
		finish!();
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(timers.size, 1, 'Failures arriving during a save retain a deferred retry');
		const deferredRetry = [...timers.values()][0]!;
		timers.clear();
		deferredRetry();
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual([saves, timers.size], [6, 0]);
	} finally { dom.window.close(); }
});
