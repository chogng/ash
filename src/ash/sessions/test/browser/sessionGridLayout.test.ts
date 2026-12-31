import { Event as AshEvent } from '../../../base/common/event.js';
import { LayoutPriority } from '../../../base/browser/ui/splitview/splitview.js';
import { Orientation } from '../../../base/browser/ui/sash/sash.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import type { IPositionedRectangle } from '../../../base/browser/geometry.js';
import { Direction, type IView } from '../../../base/browser/ui/grid/grid.js';
import { getWindowById } from '../../../base/browser/window.js';
import { installEditorTestDom } from '../../../editor/test/browser/editorTestGlobals.js';
import { SessionGridLayout } from '../../../workbench/browser/parts/sessions/sessionGridLayout.js';
import { bindSessionGridLayoutStorage, loadSessionGridLayout, type SessionGridNode, type SessionGridSnapshot } from '../../../workbench/browser/parts/sessions/sessionGridState.js';
import { StorageScope, StorageTarget, WillSaveStateReason } from '../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';

ensureNoDisposablesAreLeakedInTestSuite();

class TestView implements IView {
	readonly onDidChange = AshEvent.None;
	public readonly element: HTMLDivElement;
	public readonly minimumWidth = 100;
	public readonly maximumWidth = Number.POSITIVE_INFINITY;
	public readonly minimumHeight: number;
	public readonly maximumHeight = Number.POSITIVE_INFINITY;
	public bounds: IPositionedRectangle | undefined;

	constructor(document: Document, minimumHeight = 0) {
		this.minimumHeight = minimumHeight;
		this.element = document.createElement('div');
		this.element.append(document.createElement('input'));
	}

	public layout(width: number, height: number, top: number, left: number): void {
		const bounds = { width, height, top, left };
		this.bounds = bounds;
	}
}

test('Sessions host live views without creating editor groups or title controls', async () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const document = browser.window.document;
	try {
		const first = new TestView(document);
		const second = new TestView(document);
		using layout = new SessionGridLayout(document.body, first);
		layout.layout(1200, 800);
		const firstInput = first.element.querySelector('input')!;
		for (const entries of [
			[{ id: 'draft', view: first }],
			[{ id: 'first', view: first }],
			[{ id: 'first', view: first }, { id: 'second', view: second }],
			[{ id: 'first', view: first }],
		]) {
			layout.reconcile(entries, entries[0]!.id);

			assert.equal(layout.element.querySelector('.ash-editor-group, .ash-editor-title-control, [role=tab]'), null);
			assert.equal(first.bounds!.height, 800);
			assert.equal(first.element.querySelector('input'), firstInput);
		}
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions keeps a single Code pane mounted after returning from Chat', async () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const document = browser.window.document;
	try {
		const code = new TestView(document);
		const chat = new TestView(document);
		using layout = new SessionGridLayout(document.body, code);
		layout.layout(1200, 800);
		layout.reconcile([{ id: 'code', view: code }], 'code');
		layout.reconcile([{ id: 'chat', view: chat }], 'chat', false);
		layout.reconcile([{ id: 'code', view: code }], 'code');
		const pane = code.element.parentElement;
		const input = code.element.querySelector('input')!;
		input.focus();

		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));

		assert.ok(pane?.isConnected && code.element.parentElement === pane);
		assert.equal(document.activeElement, input);
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions resizes a live pane without remounting the focused input or saving a new split', async () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const document = browser.window.document;
	try {
		const view = new TestView(document);
		using layout = new SessionGridLayout(document.body, view);
		layout.reconcile([{ id: 'draft', view }], 'draft');
		layout.layout(1200, 800);
		const pane = view.element.parentElement;
		const input = view.element.querySelector('input')!;
		input.focus();
		assert.equal(document.activeElement, input);
		let saves = 0;
		using listener = layout.onDidChangeLayout(() => saves++);

		layout.layout(800, 800);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		layout.layout(800, 600);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));

		assert.deepEqual(view.bounds, { width: 800, height: 600, top: 0, left: 0 });
		assert.ok(pane?.isConnected && view.element.parentElement === pane);
		assert.equal(document.activeElement, input);
		assert.equal(saves, 0);
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions split insertion preserves an unrelated pane and retained input focus', async () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const document = browser.window.document;
	const first = new TestView(document);
	const second = new TestView(document);
	const third = new TestView(document);
	try {
		using layout = new SessionGridLayout(document.body, first);
		layout.reconcile([{ id: 'first', view: first }, { id: 'second', view: second }], 'first');

		layout.layout(1_200, 800);
		const firstBounds = first.bounds;
		const pane = first.element.parentElement;
		first.element.querySelector('input')!.focus();
		layout.reconcile([{ id: 'first', view: first }, { id: 'second', view: second }, { id: 'third', view: third }], 'first');

		layout.layout(1_200, 800);
		assert.ok(pane?.isConnected && first.element.parentElement === pane);
		assert.deepEqual({ bounds: first.bounds, focused: document.activeElement }, { bounds: firstBounds, focused: first.element.querySelector('input') });
		const beforeMaterialization = [first.bounds, second.bounds, third.bounds];
		layout.reconcile([{ id: 'durable-first', view: first }, { id: 'second', view: second }, { id: 'third', view: third }], 'durable-first');

		assert.deepEqual([first.bounds, second.bounds, third.bounds], beforeMaterialization);
		layout.reconcile([{ id: 'durable-first', view: first }, { id: 'third', view: third }], 'durable-first');
		assert.equal(first.element.parentElement, pane);
		assert.equal(second.element.isConnected, false);
		assert.equal(layout.neighbor('durable-first', Direction.Right), 'third');
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions previews a split during drag and saves the final proportions on release and reset', async () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const { document, MouseEvent } = browser.window;
	try {
		const left = new TestView(document);
		const right = new TestView(document);
		using layout = new SessionGridLayout(document.body, left);
		layout.layout(1000, 600);
		layout.reconcile([{ id: 'left', view: left }, { id: 'right', view: right }], 'left');
		const saved: SessionGridSnapshot[] = [];
		using listener = layout.onDidChangeLayout(snapshot => saved.push(snapshot));
		const sash = layout.element.querySelector<HTMLElement>('.ash-sash-vertical')!;
		assert.equal(left.bounds!.width, 500);
		sash.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 500 }));
		browser.window.dispatchEvent(new MouseEvent('pointermove', { clientX: 550 }));
		browser.window.dispatchEvent(new MouseEvent('pointermove', { clientX: 600 }));
		assert.equal(left.bounds!.width, 500);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.equal(left.bounds!.width, 600);
		assert.equal(saved.length, 0);
		browser.window.dispatchEvent(new MouseEvent('pointermove', { clientX: 650 }));
		browser.window.dispatchEvent(new MouseEvent('pointerup', { clientX: 650 }));
		assert.equal(left.bounds!.width, 650);
		assert.equal(saved.length, 1);
		const restored = new TestView(document);
		using reopened = new SessionGridLayout(document.body, restored, { layout: saved[0]! });
		reopened.reconcile([{ id: 'left', view: restored }, { id: 'right', view: new TestView(document) }], 'left');
		reopened.layout(800, 600);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.equal(restored.bounds!.width, 520);
		sash.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		assert.equal(saved.length, 2);
		assert.equal(left.bounds!.width, 500);
		assert.equal(saved[1]!.root.data[0]!.size, saved[1]!.root.data[1]!.size);
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions saves final grid geometry once and resumes live writes if shutdown fails', async () => {
	const browser = new JSDOM('', { url: 'https://ash.test' });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	try {
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		const view = new TestView(browser.window.document);
		using layout = new SessionGridLayout(browser.window.document.body, view);
		const lifecycle = { willShutdown: false };
		using binding = bindSessionGridLayoutStorage(storage, layout, lifecycle);
		const show = (id: string) => layout.reconcile([{ id, view }], id);
		const saved = () => storedIds(JSON.parse(storage.get('sessions.gridState', StorageScope.WORKSPACE)!).layout);
		layout.layout(1000, 600);
		show('live');
		lifecycle.willShutdown = true;
		show('final');
		assert.deepEqual(saved(), ['live']);
		await storage.flush(WillSaveStateReason.SHUTDOWN);
		assert.deepEqual(saved(), ['final']);
		show('teardown');
		assert.deepEqual(saved(), ['final']);
		await storage.flush(WillSaveStateReason.PERIODIC);
		assert.deepEqual(saved(), ['final']);
		lifecycle.willShutdown = false;
		show('resumed');
		assert.deepEqual(saved(), ['resumed']);
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions maximization preserves saved split geometry and follows explicit pane activation', () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const document = browser.window.document;
	try {
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		const left = new TestView(document);
		const right = new TestView(document);
		using layout = new SessionGridLayout(document.body, left, loadSessionGridLayout(storage));
		using binding = bindSessionGridLayoutStorage(storage, layout, { willShutdown: false });
		const entries = [{ id: 'left', view: left }, { id: 'right', view: right }];
		layout.reconcile(entries, 'left');
		layout.layout(1200, 800);
		assert.equal(layout.neighbor('left', Direction.Right), 'right');
		assert.equal(layout.neighbor('right', Direction.Up), undefined);

		const splitWidth = left.bounds!.width;
		const saved = storage.get('sessions.gridState', StorageScope.WORKSPACE);
		assert.ok(saved);
		layout.toggleMaximized('left');
		assert.equal(left.bounds!.width, 1200);
		assert.equal(layout.neighbor('left', Direction.Right), undefined);
		assert.equal(storage.get('sessions.gridState', StorageScope.WORKSPACE), saved);

		layout.reconcile(entries, 'right');
		assert.equal(left.bounds!.width, splitWidth);
		assert.equal(layout.neighbor('right', Direction.Left), 'left');
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions rearrangement keeps live inputs and does not steal focus from another region', async () => {
	const browser = new JSDOM('<!doctype html><body><button>Sidebar</button></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const document = browser.window.document;
	const first = new TestView(document);
	const second = new TestView(document);
	try {
		using layout = new SessionGridLayout(document.body, first);
		layout.reconcile([{ id: 'first', view: first }, { id: 'second', view: second }], 'first');

		layout.layout(1_200, 800);
		first.element.querySelector('input')!.value = 'Unsent text';
		const pane = first.element.parentElement;
		const sidebar = document.querySelector('button')!;
		sidebar.focus();
		layout.reconcile([{ id: 'second', view: second }, { id: 'first', view: first }], 'first');

		assert.ok(pane?.isConnected && first.element.parentElement === pane);
		assert.equal(layout.neighbor('first', Direction.Left), 'second');
		assert.deepEqual({ focused: document.activeElement, input: first.element.querySelector('input')!.value }, { focused: sidebar, input: 'Unsent text' });
		layout.reconcile([{ id: 'first', view: first }], 'first');

		assert.equal(second.element.isConnected, false);
		assert.equal(first.element.isConnected, true);
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions restores and immediately saves widths from both legacy layouts without reviving missing panes', async () => {
	const browser = new JSDOM('<!doctype html><body><button>Sidebar</button></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	try {
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		storage.store('sessions.gridState.chat', JSON.stringify({ version: 1, widths: [{ id: 'first', width: 300 }, { id: 'missing', width: 200 }, { id: 'second', width: 600 }] }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		storage.store('sessions.gridState.code', JSON.stringify({ version: 1, widths: [{ id: 'code', width: 900 }] }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const first = new TestView(browser.window.document);
		const second = new TestView(browser.window.document);
		using layout = new SessionGridLayout(browser.window.document.body, first, loadSessionGridLayout(storage));
		using binding = bindSessionGridLayoutStorage(storage, layout, { willShutdown: false });
		layout.layout(0, 0);
		layout.reconcile([{ id: 'first', view: first }, { id: 'second', view: second }], 'second');

		const input = second.element.querySelector('input')!;
		input.value = 'Unsent text';
		browser.window.document.querySelector('button')!.focus();
		layout.layout(600, 800);
		layout.setVisible(false);
		layout.layout(1_200, 800);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.equal(JSON.parse(storage.get('sessions.gridState.chat', StorageScope.WORKSPACE)!).widths[0].width, 300, 'Hidden layouts retain their pending saved widths');
		layout.setVisible(true);
		layout.layout(1_200, 800);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		const stored = JSON.parse(storage.get('sessions.gridState', StorageScope.WORKSPACE)!);
		assert.deepEqual({ widths: [first.bounds!.width, second.bounds!.width], draft: input.value, focus: browser.window.document.activeElement?.tagName, stored: { version: stored.version, ids: storedIds(stored.layout), orientation: stored.layout.orientation, sizes: stored.layout.root.data.map((child: { size: number; }) => child.size) }, code: storage.get('sessions.gridState.code', StorageScope.WORKSPACE), chat: storage.get('sessions.gridState.chat', StorageScope.WORKSPACE) }, {
			widths: [400, 800], draft: 'Unsent text', focus: 'BUTTON', stored: { version: 4, ids: ['first', 'second'], orientation: Orientation.HORIZONTAL, sizes: [400, 800] }, code: undefined, chat: undefined,
		});
		layout.layout(150, 800);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		layout.layout(1_200, 800);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.deepEqual({ widths: [first.bounds!.width, second.bounds!.width], input: second.element.querySelector('input') }, { widths: [400, 800], input });
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions ignores saved widths when every pane has been replaced before its first layout', async () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	try {
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		storage.store('sessions.gridState.code', JSON.stringify({ version: 1, widths: [{ id: 'old', width: 900 }] }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const view = new TestView(browser.window.document);
		using layout = new SessionGridLayout(browser.window.document.body, view, loadSessionGridLayout(storage));
		using binding = bindSessionGridLayoutStorage(storage, layout, { willShutdown: false });
		layout.reconcile([{ id: 'new', view }], 'new');

		layout.layout(1_200, 800);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.equal(view.bounds!.width, 1_200);
		const stored = JSON.parse(storage.get('sessions.gridState', StorageScope.WORKSPACE)!);
		assert.deepEqual({ version: stored.version, ids: storedIds(stored.layout) }, { version: 4, ids: ['new'] });
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions upgrades a single version 3 leaf to a Grid that can be read again after saving', () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		const leaf = { type: 'leaf', data: { id: 'only' }, size: 640 };
		storage.store('sessions.gridState', JSON.stringify({
			version: 3, layout: { ...leaf, priority: LayoutPriority.Normal, visible: true },
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const { layout } = loadSessionGridLayout(storage);
		assert.deepEqual(layout, {
			orientation: Orientation.HORIZONTAL, width: 640, height: 1,
			root: { type: 'branch', size: 1, data: [leaf] },
		});
		storage.store('sessions.gridState', JSON.stringify({ version: 4, layout }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		assert.deepEqual(loadSessionGridLayout(storage).layout, layout);
	} finally {
		browser.window.close();
	}
});

function savedNestedLayout(): object {
	const leaf = (id: string, size: number) => ({ type: 'leaf', data: { groupId: id }, size, visible: true, priority: LayoutPriority.Normal });
	return {
		version: 2,
		groups: ['first', 'second', 'third'].map(id => ({ groupId: `saved-${id}`, id })),
		layout: {
			type: 'branch', orientation: Orientation.HORIZONTAL, size: 1200, priority: LayoutPriority.Normal,
			children: [leaf('saved-first', 400), { type: 'branch', orientation: Orientation.VERTICAL, size: 800, priority: LayoutPriority.Normal, children: [leaf('saved-second', 200), leaf('saved-third', 400)] }],
		},
	};
}

test('Sessions restores a nested split as providers arrive and retains the complete saved layout until all bindings resolve', async () => {
	const browser = new JSDOM('<!doctype html><body><button>Sidebar</button></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	try {
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		const saved = savedNestedLayout();
		storage.store('sessions.gridState', JSON.stringify(saved), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const migrated = loadSessionGridLayout(storage).layout!;
		assert.deepEqual([migrated.width, migrated.height, migrated.root.size], [1200, 600, 600]);
		const empty = new TestView(browser.window.document);
		const first = new TestView(browser.window.document);
		const second = new TestView(browser.window.document);
		const third = new TestView(browser.window.document);
		using layout = new SessionGridLayout(browser.window.document.body, empty, loadSessionGridLayout(storage));
		using binding = bindSessionGridLayoutStorage(storage, layout, { willShutdown: false });
		layout.layout(1200, 600);

		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.deepEqual(JSON.parse(storage.get('sessions.gridState', StorageScope.WORKSPACE)!), saved);
		layout.reconcile([{ id: 'first', view: first }, { id: 'third', view: third }], 'third');

		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		const input = third.element.querySelector('input')!;
		input.value = 'Keep the live draft';
		input.focus();
		await storage.flush();
		assert.deepEqual(JSON.parse(storage.get('sessions.gridState', StorageScope.WORKSPACE)!), saved);
		layout.reconcile([{ id: 'first', view: first }, { id: 'second', view: second }, { id: 'third', view: third }], 'third');

		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.deepEqual({ sizes: [first, second, third].map(view => ({ width: view.bounds!.width, height: view.bounds!.height })), focused: browser.window.document.activeElement === input, retained: third.element.querySelector('input') === input, text: input.value }, {
			sizes: [{ width: 400, height: 600 }, { width: 800, height: 200 }, { width: 800, height: 400 }], focused: true, retained: true, text: 'Keep the live draft',
		});
		const retainedPane = third.element.parentElement;
		layout.layout(600, 300);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.deepEqual([first.bounds!.width, second.bounds!.height, third.bounds!.height], [200, 100, 200]);
		layout.layout(1200, 600);
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.ok(retainedPane?.isConnected && third.element.parentElement === retainedPane);
		assert.deepEqual([second.bounds!.height, third.bounds!.height], [200, 400]);

		layout.reconcile([{ id: 'chat', view: new TestView(browser.window.document) }], 'chat', false);
		layout.reconcile([{ id: 'first', view: first }, { id: 'second', view: second }, { id: 'third', view: third }], 'third');
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.deepEqual([first.bounds!.width, second.bounds!.height, third.bounds!.height], [400, 200, 400]);

		layout.reconcile([{ id: 'first', view: first }, { id: 'replacement', view: second }, { id: 'third', view: third }], 'replacement');

		const updated = JSON.parse(storage.get('sessions.gridState', StorageScope.WORKSPACE)!);
		assert.deepEqual(storedIds(updated.layout), ['first', 'replacement', 'third']);
		assert.equal(updated.layout.root.data[1].type, 'branch');
		const retained = third.element.parentElement;
		const replacement = new TestView(browser.window.document);
		input.focus();
		layout.reconcile([{ id: 'first', view: first }, { id: 'replacement', view: replacement }, { id: 'third', view: third }], 'third');
		assert.ok(retained?.isConnected && third.element.parentElement === retained);
		assert.equal(browser.window.document.activeElement, input);
		assert.equal(second.element.isConnected, false);
		assert.deepEqual(replacement.bounds, second.bounds);
		storage.remove('sessions.gridState', StorageScope.WORKSPACE);
		await storage.flush();
		assert.deepEqual(JSON.parse(storage.get('sessions.gridState', StorageScope.WORKSPACE)!), updated);
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('Sessions scales saved nested proportions before applying live pane minimum sizes', async () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	try {
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		storage.store('sessions.gridState', JSON.stringify(savedNestedLayout()), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const views = ['first', 'second', 'third'].map(id => ({ id, view: new TestView(browser.window.document, 240) }));
		using layout = new SessionGridLayout(browser.window.document.body, new TestView(browser.window.document, 240), loadSessionGridLayout(storage));
		using binding = bindSessionGridLayoutStorage(storage, layout, { willShutdown: false });
		layout.layout(1800, 900);
		layout.reconcile(views, 'third');
		await new Promise(resolve => browser.window.requestAnimationFrame(resolve));
		assert.deepEqual(views.map(({ view }) => ({ width: view.bounds!.width, height: view.bounds!.height })), [
			{ width: 600, height: 900 }, { width: 1200, height: 300 }, { width: 1200, height: 600 },
		]);
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

test('invalid stored geometry falls back to a usable conversation without mounting an unknown group', async () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const warn = console.warn;
	const warnings: unknown[][] = [];
	console.warn = (...args) => { warnings.push(args); };
	try {
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		storage.store('sessions.gridState', JSON.stringify({ version: 2, groups: [{ groupId: 'known', id: 'first' }], layout: { type: 'leaf', data: { groupId: 'unknown' }, size: 1000, visible: true, priority: LayoutPriority.Normal } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const view = new TestView(browser.window.document);
		using layout = new SessionGridLayout(browser.window.document.body, view, loadSessionGridLayout(storage));
		using binding = bindSessionGridLayoutStorage(storage, layout, { willShutdown: false });
		layout.reconcile([{ id: 'first', view }], 'first');

		layout.layout(1000, 600);
		assert.equal(view.bounds!.width, 1000);
		assert.equal(warnings.length, 1);
		assert.equal(storedIds(JSON.parse(storage.get('sessions.gridState', StorageScope.WORKSPACE)!).layout)[0], 'first');
	} finally {
		console.warn = warn;
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});

function storedIds(snapshot: SessionGridSnapshot): string[] {
	const collect = (node: SessionGridNode): string[] => node.type === 'leaf' ? [node.data.id] : node.data.flatMap(collect);
	return collect(snapshot.root);
}

test('Session grid panes meet edge to edge before and after maximizing', () => {
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(browser, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const { document } = browser.window;
	try {
		const first = new TestView(document);
		const second = new TestView(document);
		using layout = new SessionGridLayout(document.body, first);
		layout.layout(1000, 700);
		layout.reconcile([{ id: 'first', view: first }, { id: 'second', view: second }], 'first');
		assert.equal(first.bounds!.left, 0);
		assert.equal(second.bounds!.left, first.bounds!.width);
		assert.equal(second.bounds!.left + second.bounds!.width, 1000);
		assert.equal(layout.toggleMaximized('missing'), undefined);
		assert.equal(layout.toggleMaximized('first'), true);
		assert.equal(first.bounds!.width, 1000);
		assert.equal(layout.toggleMaximized('first'), false);
		assert.equal(second.bounds!.left, first.bounds!.width);
		assert.equal(layout.element.querySelector('.ash-sash-inset'), null);
	} finally {
		getWindowById(1)?.disposables.dispose();
		browser.window.close();
	}
});
