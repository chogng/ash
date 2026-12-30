import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { ListView } from '../../../../browser/ui/list/listView.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('ListView streamed row insertion', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('inserts a whole burst with one live DOM mutation', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using list = new ListView<string>(dom.window.document.body, {
				getId: item => item,
				renderItem: item => Object.assign(dom.window.document.createElement('span'), { textContent: item }),
			});
			const observer = new dom.window.MutationObserver(() => { });
			observer.observe(list.element, { childList: true, characterData: true, subtree: true });
			list.items = Array.from({ length: 2_000 }, (_, index) => `line-${index}`);
			const mutations = observer.takeRecords();
			observer.disconnect();
			assert.equal(mutations.length, 1);
			assert.equal(mutations[0]!.addedNodes.length, 2_000);
			assert.deepEqual([...list.element.children].map(row => row.textContent), list.items);
		} finally { dom.window.close(); }
	});

	test('appends a batch around retained controls without moving their DOM or focus', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using list = new ListView<string>(dom.window.document.body, {
				getId: item => item, reuseRows: true,
				renderItem: item => Object.assign(dom.window.document.createElement('button'), { textContent: item }),
			});
			list.items = ['before', 'source', 'after'];
			const before = list.element.children[0]!;
			const source = list.element.children[1]!;
			const after = list.element.children[2]!;
			const button = source.querySelector('button')!;
			button.focus();
			list.splice(1, 0, ['new-1', 'new-2']);
			list.splice(5, 0, ['tail-1', 'tail-2']);
			assert.equal(list.element.children[0], before);
			assert.equal(list.element.children[3], source);
			assert.equal(list.element.children[4], after);
			assert.equal(dom.window.document.activeElement, button);
			assert.deepEqual([...list.element.children].map(row => row.textContent), ['before', 'new-1', 'new-2', 'source', 'after', 'tail-1', 'tail-2']);
		} finally { dom.window.close(); }
	});

	test('reorders and prepends rows while its container is detached from the document', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const container = dom.window.document.createElement('div');
			using list = new ListView<string>(container, {
				getId: item => item, reuseRows: true,
				renderItem: item => Object.assign(dom.window.document.createElement('span'), { textContent: item }),
			});
			list.items = ['a', 'b'];
			const a = list.element.children[0]!;
			const b = list.element.children[1]!;
			assert.equal(list.element.isConnected, false);
			list.items = ['b', 'a'];
			assert.deepEqual([...list.element.children], [b, a]);
			list.splice(0, 0, ['new-1', 'new-2']);
			assert.deepEqual([...list.element.children].map(row => row.textContent), ['new-1', 'new-2', 'b', 'a']);
			assert.equal(list.element.children[2], b);
			assert.equal(list.element.children[3], a);
		} finally { dom.window.close(); }
	});

});

suite('ListView reordering', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('normalizes insertion feedback, rejects outside drops and cancels before a splice', () => {
		const { window } = new JSDOM('<!doctype html><body></body>');
		const { document } = window;
		try {
			const drops: unknown[] = [];
			const preview = document.createElement('div');
			using view: ListView<string> = new ListView<string>(document.body, {
				renderItem: item => Object.assign(document.createElement('button'), { textContent: item }),
				reorder: {
					getDragHandle: index => view.row(index)?.querySelector('button') ?? undefined,
					createDragPreview: () => document.body.appendChild(preview),
					onReorder: (...args) => drops.push(args),
				},
			});
			view.domNode.getBoundingClientRect = () => new window.DOMRect(0, 0, 120, 90);
			view.items = ['one', 'two', 'three'];
			for (let i = 0; i < 3; i++) view.row(i)!.getBoundingClientRect = () => new window.DOMRect(0, i * 30, 120, 30);
			const source = view.row(2)!.querySelector('button')!;
			const pointer = (type: string, y: number) => source.dispatchEvent(new window.PointerEvent(type, {
				pointerType: 'mouse', pointerId: 1, isPrimary: true, buttons: type === 'pointerup' ? 0 : 1,
				clientX: 30, clientY: y, bubbles: true,
			}));
			pointer('pointerdown', 75);
			pointer('pointermove', 73);
			assert.equal(preview.isConnected, false);
			pointer('pointermove', 20);
			assert.equal(view.domNode.dataset.dndCursor, 'move');
			assert.equal(view.row(1)!.classList.contains('ash-dnd-drop-before'), true);
			assert.equal(preview.isConnected, true);
			pointer('pointermove', -1);
			assert.equal(view.domNode.dataset.dndCursor, 'none');
			assert.equal(view.element.querySelector('.ash-dnd-drop-before'), null);
			pointer('pointerup', -1);
			assert.equal(view.domNode.dataset.dndCursor, undefined);
			assert.equal(preview.isConnected, false);
			pointer('pointerdown', 75);
			pointer('pointermove', 5);
			pointer('pointerup', 5);
			assert.deepEqual(drops, [[2, 0, 'before', false]]);
			pointer('pointerdown', 75);
			pointer('pointermove', 5);
			view.splice(0, 1);
			assert.equal(preview.isConnected, false);
			assert.equal(view.domNode.dataset.dndCursor, undefined);
			assert.equal(source.classList.contains('ash-dnd-dragging'), false);
			window.dispatchEvent(new window.PointerEvent('pointerup', { pointerId: 1, clientY: 5 }));
			assert.equal(drops.length, 1);
		} finally { window.close(); }
	});
});

suite('ListView render failure cleanup', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('releases a partially rendered row before recovering from a failed splice', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		const activeRows = new Set<HTMLElement>();
		const removedItems: string[] = [];
		const renderError = new Error('Render failed');
		try {
			{
				using list = new ListView<string>(dom.window.document.body, {
					getId: item => item,
					renderItem: (item, _index, row) => {
						activeRows.add(row);
						if (item === 'failing') {
							throw renderError;
						}
						return Object.assign(dom.window.document.createElement('span'), { textContent: item });
					},
					onDidRemoveRow: row => {
						activeRows.delete(row);
						removedItems.push(row.dataset.listId!);
					},
				});
				assert.throws(() => list.splice(0, 0, ['retained', 'failing']), error => error === renderError);
				assert.deepEqual(removedItems, ['failing']);
				assert.deepEqual([...activeRows].map(row => row.dataset.listId), ['retained']);

				list.splice(1, 1, ['recovered']);
				assert.deepEqual([...list.element.children].map(row => row.textContent), ['retained', 'recovered']);
				assert.equal(activeRows.size, 2);
			}
			assert.equal(activeRows.size, 0);
			assert.deepEqual(removedItems, ['failing', 'retained', 'recovered']);
		} finally { dom.window.close(); }
	});

	test('releases resources from both the previous row and a failed rerender', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		const activeRows = new Set<HTMLElement>();
		let shouldFail = false;
		let removals = 0;
		const renderError = new Error('Rerender failed');
		try {
			{
				using list = new ListView<string>(dom.window.document.body, {
					renderItem: (item, _index, row) => {
						activeRows.add(row);
						if (shouldFail) {
							throw renderError;
						}
						return Object.assign(dom.window.document.createElement('span'), { textContent: item });
					},
					onDidRemoveRow: row => {
						activeRows.delete(row);
						removals++;
					},
				});
				list.items = ['item'];
				assert.equal(activeRows.size, 1);
				shouldFail = true;
				assert.throws(() => list.rerender(0), error => error === renderError);
				assert.equal(activeRows.size, 0);
				assert.equal(list.element.childElementCount, 0);
				assert.equal(removals, 2);
			}
			assert.equal(removals, 2);
		} finally { dom.window.close(); }
	});

	test('disposes a failing list before queued resize observers can render again', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		const observations = new Set<TestResizeObserver>();
		class TestResizeObserver implements ResizeObserver {
			constructor(private readonly callback: ResizeObserverCallback) { }
			public observe(): void { observations.add(this); }
			public unobserve(): void { }
			public disconnect(): void { observations.delete(this); }
			public deliver(): void { this.callback([], this); }
		}
		Object.defineProperty(dom.window, 'ResizeObserver', { value: TestResizeObserver });
		const renderedItems: string[] = [];
		const renderError = new Error('Render failed');
		try {
			const resizeDelivery = Promise.resolve().then(() => {
				for (const observer of observations) {
					observer.deliver();
				}
			});
			{
				// Release the deliberately failing renderer before yielding to layout delivery.
				using list = new ListView<string>(dom.window.document.body, {
					renderItem: item => {
						renderedItems.push(item);
						if (item === 'failing') {
							throw renderError;
						}
						return Object.assign(dom.window.document.createElement('span'), { textContent: item });
					},
				});
				assert.ok(observations.size > 0);
				assert.throws(() => list.splice(0, 0, ['retained', 'failing']), error => error === renderError);
			}
			assert.equal(observations.size, 0);
			assert.equal(dom.window.document.body.childElementCount, 0);
			await resizeDelivery;
			assert.deepEqual(renderedItems, ['retained', 'failing']);
		} finally { dom.window.close(); }
	});
});

suite('ListView dynamic heights in document flow', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(height = 10, onDidResize?: (entries: readonly ResizeObserverEntry[]) => void) {
		const dom = new JSDOM('<!doctype html><body><div></div></body>');
		const host = dom.window.document.querySelector('div')!;
		let buffer = 0;
		let adjacent = 0;
		let pinned: number[] = [];
		let range: { start: number; end: number; additionalRows?: number[]; } | undefined;
		const removed: string[] = [];
		const list: ListView<string> = new ListView<string>(host, {
			supportDynamicHeights: true, viewport: host, userSelection: true, getId: id => id, getHeight: () => height, onDidResize,
			overscan: () => buffer, neighbors: () => adjacent, keepMounted: id => pinned.includes(Number(id)),
			disposeItem: id => removed.push(id), getRenderRange: () => range,
			renderRow: (id, index) => list.row(index) ?? Object.assign(host.ownerDocument.createElement('button'), { textContent: id }),
		});
		let changed = false;
		const listener = list.onDidRenderRows(() => { changed = true; });
		const render = (top: number, height: number, overscan: number, neighbors = 0, pins: number[] = []) => {
			changed = false;
			range = undefined;
			buffer = overscan;
			adjacent = neighbors;
			pinned = pins;
			host.scrollTop = top;
			list.layout(height);
			return changed;
		};
		const exact = (rows: NonNullable<typeof range>) => {
			changed = false;
			range = rows;
			list.layout(100);
			return changed;
		};
		const contents = () => Array.from(host.children, element => element.textContent || (element as HTMLElement).style.height);
		return { host, list, render, contents, removed, exact, [Symbol.dispose]() { listener.dispose(); list.dispose(); dom.window.close(); } };
	}

	test('reconciles changed identities inside the same viewport and observes only attached rows', () => {
		using view = fixture(10, () => { });
		const { list, host, render, contents } = view;
		const observed = new Set<Element>();
		Object.defineProperty(host.ownerDocument.defaultView!, 'ResizeObserver', {
			value: class {
				observe(row: Element) { observed.add(row); }
				unobserve(row: Element) { observed.delete(row); }
				disconnect() { observed.clear(); }
			}
		});
		list.items = ['a', 'b', 'c'];
		render(0, 9, 0);
		assert.equal(list.hasUnrenderedNeighbor('a', 'previous'), false);
		assert.equal(list.hasUnrenderedNeighbor('a', 'next'), true);
		assert.deepEqual([...observed], [host, list.row(0)]);
		list.splice(0, 1, ['d']);
		assert.equal(render(0, 9, 0, 0, []), true);
		assert.deepEqual(contents(), ['d', '20px']);
		assert.deepEqual([...observed], [host, list.row(0)]);
		list.layout(Infinity);
		assert.equal(list.hasUnrenderedNeighbor('d', 'next'), false);
		assert.equal(observed.size, 0);
		render(0, 9, 0);
		assert.deepEqual([...observed], [host, list.row(0)]);
		list.layout(0);
		assert.equal(observed.size, 0);
	});

	test('collapse and disposal release each mounted row once and retain measurements on reopen', () => {
		using view = fixture();
		const { list, removed } = view;
		list.items = ['a', 'b'];
		list.layout(Infinity);
		list.measureRows(300, [['a', 18]]);
		list.layout(0);
		list.layout(0);
		assert.deepEqual(removed, ['a', 'b']);
		list.layout(Infinity);
		assert.equal(list.contentHeight, 28);
		list.dispose();
		assert.deepEqual(removed, ['a', 'b', 'a', 'b']);
	});

	test('invalidates offscreen measurements when the wrapping width changes', () => {
		using view = fixture();
		const { list } = view;
		list.items = ['first', 'second'];
		list.measureRows(400, [['first', 300]]);
		list.measureRows(400, [['second', 250]]);
		assert.equal(list.contentHeight, 550);
		assert.equal(list.measureRows(400, [['second', 250]]), false);
		assert.equal(list.measureRows(720, [['second', 250]]), true);
		assert.equal(list.getElementTop(1), 10);
		assert.equal(list.contentHeight, 260);
	});

	test('switches between an exact row range and a buffered pixel viewport', () => {
		using view = fixture();
		const { list, host, contents, render } = view;
		list.items = Array.from({ length: 100 }, (_, index) => String(index));
		const range = { start: 40, end: 60 };
		view.exact({ ...range, additionalRows: [1, 1, 45, 99] });
		assert.equal(host.querySelectorAll('button').length, 22);
		assert.equal(view.exact({ ...range, additionalRows: [99, 1] }), false);
		assert.equal(render(460, 10, 20, 0, []), true);
		assert.deepEqual(contents(), ['440px', '44', '45', '46', '47', '48', '49', '500px']);
		assert.throws(() => view.exact({ start: 99, end: 101 }), RangeError);
	});

	test('reuses the buffered window and preserves focus across disjoint mounted runs', () => {
		using view = fixture();
		const { list, host, contents, render, removed } = view;
		list.items = Array.from({ length: 100 }, (_, index) => String(index));
		render(0, 30, 0);
		const focused = list.row(1)!;
		focused.focus();
		render(900, 100, 0, 0, [1]);
		render(400, 30, 20, 0, [97]);
		assert.deepEqual(contents(), ['10px', '1', '360px', '38', '39', '40', '41', '42', '43', '44', '45', '510px', '97', '20px']);
		assert.equal(host.querySelectorAll('[aria-hidden="true"]').length, 4);
		assert.equal(render(410, 30, 20, 0, [97]), false);
		list.measureRows(undefined, [['10', 30]]);
		assert.equal(contents()[2], '380px');
		assert.equal(render(400, 30, 20, 0, []), true);
		assert.ok(removed.includes('97'));
		assert.equal(host.ownerDocument.activeElement, focused);
		list.layout(0);
		assert.equal(host.children.length, 0);
		assert.equal(render(400, 30, 20, 0, [1]), true);
	});

	test('preserves a native selection without mounting the space back to the viewport', () => {
		using view = fixture();
		const { host, list, render, contents } = view;
		list.items = Array.from({ length: 100 }, (_, index) => String(index));
		render(0, 40, 0);
		const selection = host.ownerDocument.getSelection()!;
		selection.setBaseAndExtent(list.row(1)!.firstChild!, 0, list.row(3)!.firstChild!, 1);
		render(900, 20, 0);
		assert.equal(selection.toString(), '123');
		assert.deepEqual(contents(), ['10px', '1', '2', '3', '860px', '90', '91', '92', '70px']);
		selection.removeAllRanges();
		render(900, 20, 0, 0, []);
		assert.equal(list.row(2), undefined);
	});

	test('anchors a reflow to the bottom of the original scroll host', () => {
		using view = fixture();
		const { list, host } = view;
		Object.defineProperty(host, 'scrollHeight', { get: () => list.contentHeight });
		list.items = ['one', 'two'];
		list.withScrollAnchorAtBottom(() => list.measureRows(200, [['two', 80]]));
		assert.equal(host.scrollTop, 90);
	});

	test('restores heights by identity and drops stale measurements', () => {
		using original = fixture();
		original.list.items = ['a', 'b', 'c'];
		original.list.measureRows(undefined, [['a', 25], ['c', 50]]);
		using view = fixture();
		const { list, render, contents } = view;
		render(0, 50, 0);
		assert.deepEqual(contents(), []);
		list.items = ['b', 'c', 'd'];
		list.measureRows(undefined, original.list.measurements);
		assert.equal(list.contentHeight, 70);
		assert.equal(list.indexAt(55), 1);
		assert.equal(list.measureRows(undefined, [['a', 30]]), false);
		assert.deepEqual(list.measurements, [['c', 50]]);
		render(100, 10, 0);
		assert.deepEqual(contents(), ['60px', 'd']);
		render(25, 10, 0, 1);
		assert.deepEqual(contents(), ['b', 'c', 'd']);
	});

	test('keeps the keyboard neighbor of a tall expanded row outside the buffer', () => {
		using view = fixture(400);
		view.list.items = ['a', 'b', 'c', 'd'];
		view.render(0, 200, 100, 1);
		assert.deepEqual(view.contents(), ['a', 'b', '800px']);
		view.render(350, 200, 100, 1);
		assert.deepEqual(view.contents(), ['a', 'b', 'c', '400px']);
	});
});
