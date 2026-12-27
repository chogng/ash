import { Event as AshEvent } from '../../common/event.js';
import { GridView } from '../../browser/ui/grid/gridview.js';
import { Orientation, type IBoundarySashes } from '../../browser/ui/sash/sash.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import type { IPositionedRectangle } from '../../browser/geometry.js';
import { h } from '../../browser/dom.js';

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
	KeyboardEvent: browserEnvironment.window.KeyboardEvent,
	PointerEvent: browserEnvironment.window.MouseEvent,
})) {
	Object.defineProperty(globalThis, name, {
		configurable: true,
		value,
	});
}

const { Direction, Grid, SerializableGrid, Sizing } = await import(
	'../../browser/ui/grid/grid.js'
);

class TestView {
	boundaries: IBoundarySashes = {};
	setBoundarySashes(sashes: IBoundarySashes): void { this.boundaries = sashes; }
	readonly onDidChange = AshEvent.None;
	toJSON(): object { return {}; }
	readonly element: HTMLDivElement;
	bounds: IPositionedRectangle | undefined;

	constructor(
		ownerDocument: Document,
		readonly minimumWidth = 0,
		readonly maximumWidth = Number.POSITIVE_INFINITY,
		readonly minimumHeight = 0,
		readonly maximumHeight = Number.POSITIVE_INFINITY,
	) {
		this.element = h(ownerDocument, 'div');
	}

	layout(width: number, height: number, top: number, left: number): void {
		const bounds = { width, height, top, left }; this.bounds = bounds;
	}
}

class SerializableTestView extends TestView {
	onVisibilityChange: (() => void) | undefined;
	constructor(
		ownerDocument: Document,
		readonly id: string,
	) {
		super(ownerDocument);
	}

	override toJSON(): object {
		return { id: this.id };
	}

	setVisible(): void {
		this.onVisibilityChange?.();
	}
}

test('Grid numeric insertion and cross-branch movement preserve leading sizes and the focused input', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const [main, files, editor, terminal] = Array.from({ length: 4 }, () => new TestView(dom.window.document));
		using grid = new Grid(main!);
		dom.window.document.body.append(grid.element);
		grid.layout(900, 600);
		grid.addView(files!, 300, main!, Direction.Right);
		grid.addView(editor!, 180, files!, Direction.Down);
		grid.addView(terminal!, 100, main!, Direction.Left);
		assert.deepEqual([main, files, editor, terminal].map(view => Math.round(grid.getViewSize(view!).width)), [600, 200, 200, 100]);
		// Card frame insets and animations do not participate in layout navigation.
		for (const view of [main, files, editor, terminal]) view!.element.getBoundingClientRect = () => { throw new Error('Navigation must use committed Grid boxes'); };
		assert.deepEqual(grid.getNeighborViews(main!, Direction.Right), [files, editor]);
		const input = dom.window.document.createElement('textarea');
		input.value = 'retained input';
		editor!.element.append(input);
		input.focus();
		input.setSelectionRange(2, 6);
		grid.moveView(editor!, 150, main!, Direction.Left);
		assert.equal(dom.window.document.activeElement, input);
		assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 6]);
		assert.deepEqual([main, files, editor, terminal].map(view => Math.round(grid.getViewSize(view!).width)), [600, 50, 150, 100]);
		grid.resizeView(editor!, { width: 200 });
		assert.deepEqual(grid.getViewSize(editor!), { width: 200, height: 600 });
		assert.deepEqual(grid.getViewSize(), { width: 900, height: 600 });
	} finally { dom.window.close(); }
});

test('SerializableGrid rejects invalid geometry before reviving views', () => {
	let calls = 0;
	assert.throws(() => SerializableGrid.deserialize({
		width: 600, height: 300, orientation: Orientation.HORIZONTAL,
		root: { type: 'branch', size: 300, data: [{ type: 'leaf', size: 100, data: 1 }, { type: 'leaf', size: -1, data: 2 }] },
	}, { fromJSON: () => { calls++; throw new Error('unexpected revival'); } }), /size/);
	assert.equal(calls, 0);
});

test('Grid addresses topology mutations by view identity', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const left = new TestView(dom.window.document, 100);
	const editor = new TestView(dom.window.document, 100);
	const panel = new TestView(dom.window.document, 100);
	const auxiliary = new TestView(dom.window.document, 100);
	const grid = new Grid<TestView>(GridView.deserialize({
		orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
			type: 'branch',
			size: 800,
			data: [
				{ type: 'leaf', data: left, size: 200 },
				{ type: 'leaf', data: editor, size: 600 },
			],
		}
	}, { fromJSON: data => data as TestView }));
	dom.window.document.body.append(grid.element);
	grid.layout(800, 600);

	grid.addView(panel, Sizing.Split, editor, Direction.Down);
	assert.deepEqual(grid.getViewSize(editor), { width: 600, height: 300 });
	assert.deepEqual(grid.getViewSize(panel), { width: 600, height: 300 });

	grid.addView(auxiliary, 100, editor, Direction.Right);
	assert.deepEqual(grid.getViewSize(auxiliary), { width: 100, height: 300 });

	grid.removeView(panel);
	assert.equal(panel.element.parentElement, null);
	assert.deepEqual(grid.getViewSize(editor), { width: 500, height: 600 });

	grid.moveView(auxiliary, 100, left, Direction.Left);
	assert.deepEqual(grid.getViewSize(auxiliary), { width: 100, height: 600 });
	assert.equal(auxiliary.element.parentElement?.style.left, '0px');
	assert.equal(left.element.parentElement?.style.left, '100px');

	grid.dispose();
	dom.window.close();
});

test('SerializableGrid persists a mutated GridView topology', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const editor = new SerializableTestView(dom.window.document, 'editor');
	const panel = new SerializableTestView(dom.window.document, 'panel');
	const grid = new SerializableGrid(editor);
	dom.window.document.body.append(grid.element);
	grid.layout(800, 600);
	grid.addView(panel, Sizing.Split, editor, Direction.Down);

	const snapshot = grid.serialize();
	const restoredViews = new Map<string, SerializableTestView>();
	const restored = SerializableGrid.deserialize(snapshot,
		{
			fromJSON(data) {
				const { id } = data as { id: string; };
				if (typeof id !== 'string') {
					throw new TypeError('Serialized test view ID must be a string');
				}
				const view = new SerializableTestView(dom.window.document, id);
				restoredViews.set(id, view);
				return view;
			},
		},
	);
	restored.layout(800, 600);

	assert.deepEqual(
		restored.getViewSize(restoredViews.get('editor')!),
		{ width: 800, height: 300 },
	);
	assert.deepEqual(
		restored.getViewSize(restoredViews.get('panel')!),
		{ width: 800, height: 300 },
	);

	restored.dispose();
	grid.dispose();
	dom.window.close();
});

test('Grid maximization restores nested geometry, hidden caches and the focused view', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const [navigation, chat, files, terminal, info, outside] = ['navigation', 'chat', 'files', 'terminal', 'info', 'outside']
		.map(id => new SerializableTestView(dom.window.document, id));
	const input = dom.window.document.createElement('input');
	input.value = 'retained document';
	files!.element.append(input);
	const grid = SerializableGrid.deserialize({
		orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
			type: 'branch', size: 900, data: [
				{ type: 'leaf', data: navigation!, size: 100 },
				{
					type: 'branch', size: 700, data: [
						{ type: 'leaf', data: chat!, size: 350 },
						{
							type: 'branch', size: 250, data: [
								{ type: 'leaf', data: files!, size: 450 },
								{ type: 'leaf', data: terminal!, size: 250 },
							],
						},
					],
				},
				{ type: 'leaf', data: info!, size: 180, visible: false },
				{ type: 'leaf', data: outside!, size: 100 },
			],
		}
	}, { fromJSON: data => data as SerializableTestView });
	dom.window.document.body.append(grid.element);
	try {
		grid.layout(900, 600);
		const normal = grid.serialize();
		const views = [navigation!, chat!, files!, terminal!, info!, outside!];
		for (const view of views) {
			view.onVisibilityChange = () => {
				for (const candidate of views) {
					assert.doesNotThrow(() => grid.isViewVisible(candidate), 'visibility observers see a complete tree');
				}
			};
		}
		const filesParent = files!.element.parentElement;
		input.focus();
		input.setSelectionRange(2, 7);
		files!.element.scrollTop = 55;
		const transitions: boolean[] = [];
		grid.onDidChangeViewMaximized(value => {
			assert.equal(grid.hasMaximizedView(), value);
			transitions.push(value);
		});

		grid.maximizeView(files!, [navigation!, info!]);
		assert.equal(grid.isViewMaximized(files!), true);
		assert.equal(grid.isViewVisible(chat!), false);
		assert.equal(grid.isViewVisible(terminal!), false);
		assert.equal(grid.isViewVisible(info!), false, 'excluded hidden views stay hidden');
		assert.equal(grid.isViewVisible(navigation!), true);
		assert.deepEqual(grid.getViewSize(files!), { width: 800, height: 600 });
		assert.equal(files!.element.parentElement, filesParent, 'maximizing retains the live content attachment');
		assert.equal(dom.window.document.activeElement, input);
		const saved = grid.serialize();
		assert.match(JSON.stringify(saved), /"maximized":true/);
		using restored = SerializableGrid.deserialize(saved, { fromJSON: data => new SerializableTestView(dom.window.document, (data as { id: string; }).id) });
		restored.layout(900, 600);
		assert.ok(restored.hasMaximizedView());
		restored.exitMaximizedView();
		assert.ok(!restored.hasMaximizedView());
		grid.exitMaximizedView();
		assert.equal(files!.element.parentElement, filesParent, 'restore keeps the same pane');
		assert.deepEqual(grid.serialize(), normal);
		assert.equal(dom.window.document.activeElement, input);
		assert.deepEqual([input.selectionStart, input.selectionEnd, files!.element.scrollTop], [2, 7, 55]);

		grid.maximizeView(terminal!, [navigation!]);
		grid.maximizeView(files!, [navigation!]);
		assert.equal(grid.isViewMaximized(files!), true);
		grid.exitMaximizedView();
		assert.deepEqual(grid.serialize(), normal, 'switching the maximized view retains the original arrangement');
		assert.deepEqual(transitions, [true, false, true, false, true, false]);

		grid.maximizeView(files!, [navigation!]);
		grid.setViewVisible(info!, true);
		assert.equal(grid.hasMaximizedView(), false);
		assert.equal(grid.isViewVisible(info!), true);
		assert.equal(grid.isViewVisible(chat!), true);
		assert.equal(grid.isViewVisible(terminal!), true);
		grid.setViewVisible(info!, false);
		grid.maximizeView(files!, [navigation!]);
		grid.resizeView(terminal!, { width: 340, height: 250 });
		assert.equal(grid.hasMaximizedView(), false);
		assert.equal(grid.getViewSize(terminal!).width, 340);
		for (const view of views) view.onVisibilityChange = undefined;
		grid.maximizeView(files!, [navigation!]);
		grid.moveView(terminal!, Sizing.Split, chat!, Direction.Right);
		assert.equal(grid.hasMaximizedView(), false);
		assert.equal(grid.isViewVisible(chat!), true);
		assert.equal(grid.isViewVisible(terminal!), true);
		grid.maximizeView(files!);
		grid.removeView(files!);
		assert.equal(grid.hasMaximizedView(), false);
		assert.equal(files!.element.isConnected, false);
	} finally {
		grid.dispose();
		dom.window.close();
	}
});

test('Grid only maximizes an arrangement containing multiple views', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const view = new TestView(dom.window.document);
	const grid = new Grid(view);
	dom.window.document.body.append(grid.element);
	try {
		assert.throws(() => grid.maximizeView(view), /at least two views/);
		assert.equal(grid.hasMaximizedView(), false);
	} finally {
		grid.dispose();
		dom.window.close();
	}
});

test('Grid rotates nested splits while retaining views, hidden sizes and focus', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const navigation = new SerializableTestView(dom.window.document, 'navigation');
	const editor = new SerializableTestView(dom.window.document, 'editor');
	const preview = new SerializableTestView(dom.window.document, 'preview');
	const input = dom.window.document.createElement('textarea');
	input.value = 'unsaved document';
	editor.element.append(input);
	const grid = SerializableGrid.deserialize({
		orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
			type: 'branch', size: 1000, data: [
				{ type: 'leaf', data: navigation, size: 250 },
				{
					type: 'branch', size: 750, data: [
						{ type: 'leaf', data: editor, size: 200 },
						{ type: 'leaf', data: preview, size: 400 },
					],
				},
			],
		}
	}, { fromJSON: data => data as SerializableTestView });
	dom.window.document.body.append(grid.element);
	try {
		grid.layout(1000, 600);
		input.focus();
		input.setSelectionRange(3, 9);
		editor.element.scrollTop = 73;
		grid.orientation = Orientation.VERTICAL;
		assert.equal(grid.orientation, Orientation.VERTICAL);
		assert.deepEqual(grid.getViewSize(navigation), { width: 1000, height: 150 });
		assert.ok(Math.abs(grid.getViewSize(editor).width - 1000 / 3) < 0.001);
		assert.equal(grid.getViewSize(editor).height, 450);
		assert.ok(Math.abs(grid.getViewSize(preview).width - 2000 / 3) < 0.001);
		assert.equal(preview.bounds?.top, 150);
		assert.ok(Math.abs(preview.bounds!.left - 1000 / 3) < 0.001);
		assert.equal(dom.window.document.activeElement, input);
		grid.orientation = Orientation.HORIZONTAL;
		assert.deepEqual(grid.getViewSize(navigation), { width: 250, height: 600 });
		assert.equal(grid.getViewSize(editor).width, 750);
		assert.ok(Math.abs(grid.getViewSize(editor).height - 200) < 0.001);
		assert.equal(grid.getViewSize(preview).width, 750);
		assert.ok(Math.abs(grid.getViewSize(preview).height - 400) < 0.001);

		grid.setViewVisible(preview, false);
		grid.orientation = Orientation.VERTICAL;
		assert.equal(grid.isViewVisible(preview), false);
		assert.ok(Math.abs(grid.getViewSize(preview).width - 2000 / 3) < 0.001);
		grid.orientation = Orientation.HORIZONTAL;
		assert.equal(grid.isViewVisible(preview), false);
		assert.equal(grid.getViewSize(preview).width, 750);
		assert.ok(Math.abs(grid.getViewSize(preview).height - 400) < 0.001);
		assert.deepEqual(grid.getViewSize(editor), { width: 750, height: 600 });
		assert.equal(dom.window.document.activeElement, input);
		assert.deepEqual([input.selectionStart, input.selectionEnd, editor.element.scrollTop], [3, 9, 73]);
		assert.equal(input.value, 'unsaved document');

		grid.maximizeView(editor);
		grid.orientation = Orientation.HORIZONTAL;
		assert.equal(grid.isViewMaximized(editor), true, 'setting the current orientation leaves maximization intact');
		grid.orientation = Orientation.VERTICAL;
		assert.equal(grid.hasMaximizedView(), false);
		assert.equal(grid.isViewVisible(navigation), true);
		assert.equal(grid.isViewVisible(editor), true);
		assert.equal(grid.isViewVisible(preview), false);
	} finally {
		grid.dispose();
		dom.window.close();
	}
});

test('Grid accepts an orientation before its first layout and ignores unchanged assignments', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const editor = new TestView(dom.window.document);
	const preview = new TestView(dom.window.document);
	const grid = new Grid<TestView>(GridView.deserialize({
		orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
			type: 'branch', size: 1, data: [
				{ type: 'leaf', data: editor, size: 600 },
				{ type: 'leaf', data: preview, size: 200, visible: false },
			],
		}
	}, { fromJSON: data => data as TestView }));
	dom.window.document.body.append(grid.element);
	try {
		let changes = 0;
		grid.onDidChange(() => changes++);
		grid.orientation = Orientation.VERTICAL;
		assert.equal(changes, 1);
		grid.orientation = Orientation.VERTICAL;
		assert.equal(changes, 1);
		grid.layout(800, 600);
		assert.deepEqual(grid.getViewSize(editor), { width: 800, height: 600 });
		assert.equal(grid.isViewVisible(preview), false);
		assert.ok(Number.isFinite(grid.getViewSize(preview).height));
		grid.setViewVisible(preview, true);
		assert.equal(changes, 2, 'revealing a view publishes one completed Grid change');
		grid.setViewVisible(preview, false);
		assert.equal(changes, 3, 'hiding a view publishes one completed Grid change');
	} finally {
		grid.dispose();
		dom.window.close();
	}
});

test('Grid relays completed nested sash gestures and resets independently of code-driven changes', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const navigation = new TestView(dom.window.document);
	const editor = new TestView(dom.window.document);
	const preview = new TestView(dom.window.document);
	const gridview = GridView.deserialize({
		orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
			type: 'branch', size: 600, data: [
				{ type: 'leaf', data: navigation, size: 200 },
				{
					type: 'branch', size: 400, data: [
						{ type: 'leaf', data: editor, size: 180 },
						{ type: 'leaf', data: preview, size: 220 },
					],
				},
			],
		}
	}, { fromJSON: data => data as TestView });
	dom.window.document.body.append(gridview.element);
	using grid = new Grid<TestView>(gridview);
	try {
		grid.layout(600, 400);
		let completed = 0;
		let resets = 0;
		const resetLocations: (readonly number[])[] = [];
		grid.onDidSashChange(() => completed++);
		gridview.onDidSashReset(location => resetLocations.push(location));
		grid.onDidSashReset(() => {
			resets++;
			assert.equal(grid.getViewSize(editor).height, grid.getViewSize(preview).height, 'reset is applied before notifying consumers');
		});
		const staleSash = grid.element.querySelector<HTMLElement>('.ash-sash-horizontal')!;
		grid.resizeView(editor, { width: 400, height: 170 });
		grid.setViewVisible(preview, false);
		grid.setViewVisible(preview, true);
		grid.orientation = Orientation.VERTICAL;
		grid.orientation = Orientation.HORIZONTAL;
		staleSash.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown' }));
		assert.equal(completed, 0, 'code changes and disposed tree listeners never report user resizing');
		assert.equal(resets, 0);
		const sash = grid.element.querySelector<HTMLElement>('.ash-sash-horizontal')!;
		sash.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 170 }));
		dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientY: 190 }));
		assert.equal(completed, 0);
		dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { clientY: 190 }));
		assert.equal(completed, 1);
		sash.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		assert.equal(completed, 2);
		sash.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }));
		assert.equal(completed, 2);
		assert.equal(resets, 1);
		assert.deepEqual(resetLocations, [[1, 0]]);
	} finally {
		grid.dispose();
		dom.window.close();
	}
});

test('Grid scales editor splits proportionally and keeps the untouched pane attached', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const [a, b, c] = [new TestView(dom.window.document), new TestView(dom.window.document), new TestView(dom.window.document)];
		using grid = new Grid(a);
		dom.window.document.body.append(grid.element);
		grid.layout(1000, 600);
		grid.addView(b, Sizing.Split, a, Direction.Right);
		grid.resizeView(a, { width: 300 });
		grid.layout(1400, 600);
		assert.deepEqual([a, b].map(view => Math.round(grid.getViewSize(view).width)), [420, 980]);
		const wrapper = a.element.parentElement;
		grid.addView(c, Sizing.Split, b, Direction.Down);
		assert.equal(a.element.parentElement, wrapper);
		grid.removeView(c);
		assert.equal(a.element.parentElement, wrapper);
	} finally { dom.window.close(); }
});

test('An aligned 2x2 grid shares the stricter constraints and restores proportions', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const views = [350, 100, 100, 200].map(min => new TestView(dom.window.document, min));
		using grid = new Grid<TestView>(GridView.deserialize({
			orientation: Orientation.VERTICAL, width: 800, height: 600, root: {
				type: 'branch', size: 600, data: [0, 2].map(index => ({
					type: 'branch', size: 300,
					data: views.slice(index, index + 2).map(view => ({ type: 'leaf', data: view, size: 400 })),
				})),
			}
		}, { fromJSON: data => data as TestView }));
		dom.window.document.body.append(grid.element);
		grid.layout(800, 600);
		assert.equal(grid.minimumWidth, 550);
		grid.layout(600, 600);
		assert.deepEqual(views.map(view => grid.getViewSize(view).width), [350, 250, 350, 250]);
		grid.layout(800, 600);
		assert.deepEqual(views.map(view => grid.getViewSize(view).width), [400, 400, 400, 400]);
		views[0]!.boundaries.right!.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
		assert.deepEqual(views.map(view => grid.getViewSize(view).width), [410, 390, 410, 390]);
		grid.resizeViewInDirection(views[0]!, Direction.Right, 50);
		assert.deepEqual(views.map(view => grid.getViewSize(view).width), [460, 340, 460, 340]);
		grid.resizeViewInDirection(views[3]!, Direction.Left, 200);
		assert.deepEqual(views.map(view => grid.getViewSize(view).width), [350, 450, 350, 450]);
		grid.distributeViewSizes();
		assert.deepEqual(views.map(view => grid.getViewSize(view).width), [400, 400, 400, 400]);
	} finally { dom.window.close(); }
});

test('Grid distributes balanced additions, resizes either edge and preserves view identities on reorder', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const a = new TestView(dom.window.document, 100);
		const b = new TestView(dom.window.document, 100);
		const c = new TestView(dom.window.document, 100);
		using grid = new Grid(a);
		dom.window.document.body.append(grid.element);
		grid.layout(900, 600);
		grid.addView(b, Sizing.Split, a, Direction.Right);
		grid.addView(c, Sizing.Auto, b, Direction.Right);
		const widths = () => [a, b, c].map(view => grid.getViewSize(view).width);
		assert.deepEqual(widths(), [300, 300, 300]);
		grid.resizeViewInDirection(b, Direction.Left, 50);
		assert.deepEqual(widths(), [250, 350, 300]);
		assert.deepEqual(grid.getNeighborViews(a, Direction.Left, true), [c]);
		grid.expandView(b);
		assert.equal(grid.isViewExpanded(b), true);
		assert.deepEqual(widths(), [100, 700, 100]);
		grid.distributeViewSizes();
		assert.deepEqual(widths(), [300, 300, 300]);
		grid.swapViews(c, a);
		const at = (index: number) => grid.getViews().children[index]!;
		const last = at(2);
		assert.ok('view' in last && last.view === a);
		grid.moveViewTo(a, [0]);
		assert.deepEqual(grid.getNeighborViews(a, Direction.Right), [c]);
		const events: number[] = [];
		grid.onDidChange(() => {
			const branch = at(1);
			events.push('children' in branch ? branch.children.length : 0);
		});
		grid.moveViewTo(c, [1, 1]);
		assert.deepEqual(events, [2]);
		assert.deepEqual(grid.getNeighborViews(b, Direction.Down), [c]);
		const before = grid.getViewSize(c);
		assert.throws(() => grid.moveViewTo(c, [9, 1]), RangeError);
		const branch = at(1);
		assert.ok('children' in branch);
		const moved = branch.children[1]!;
		assert.ok('view' in moved && moved.view === c);
		assert.deepEqual(grid.getViewSize(c), before);
	} finally {
		dom.window.close();
	}
});

test('Grid publishes initial visibility only after attachment and retains the layout origin during edits', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const a = new SerializableTestView(dom.window.document, 'a');
		const b = new SerializableTestView(dom.window.document, 'b');
		const notifications: string[] = [];
		a.onVisibilityChange = () => notifications.push('a');
		b.onVisibilityChange = () => notifications.push('b');
		using grid = new Grid(a);
		dom.window.document.body.append(grid.element);
		assert.deepEqual(notifications, ['a']);
		grid.layout(600, 300, 20, 40);
		grid.addView(b, Sizing.Split, a, Direction.Right);
		assert.deepEqual(notifications, ['a', 'b']);
		assert.deepEqual(b.bounds, { left: 340, top: 20, width: 300, height: 300 });
		assert.deepEqual(grid.getNeighborViews(b, Direction.Right, true), [a]);
		grid.setViewVisible(b, false);
		assert.equal(a.bounds!.left, 40);
	} finally { dom.window.close(); }
});
