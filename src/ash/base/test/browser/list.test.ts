import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { DragAndDropDataKind } from '../../browser/ui/dnd/dnd.js';
import { ListDragOverEffectPosition, ListDragTargetSector } from '../../browser/ui/list/list.js';
import { ListView } from '../../browser/ui/list/listView.js';
import { List } from '../../browser/ui/list/listWidget.js';
import { h } from '../../browser/dom.js';
import { scheduleAtNextAnimationFrame } from '../../browser/scheduler.js';
import { isMacintosh } from '../../common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

suite('List splice lifecycle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('ListView pans wide rows while keeping vertical rows virtualized', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using view = new ListView<number>(dom.window.document.body, {
				horizontalScrolling: true,
				getId: item => String(item), getHeight: () => 22,
				renderItem: item => h(dom.window.document, 'span', undefined, String(item)),
			});
			Object.defineProperties(view.scrollElement, {
				clientWidth: { value: 200 }, clientHeight: { value: 44 },
				scrollWidth: { value: 800 }, scrollHeight: { value: 22_000 },
			});
			view.items = Array.from({ length: 1000 }, (_, index) => index);
			view.layout(44);
			view.scrollElement.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: 120, shiftKey: true, bubbles: true, cancelable: true }));
			assert.equal(view.scrollElement.scrollLeft, 120);
			assert.equal(view.scrollTop, 0);
			view.scrollElement.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: 1200, bubbles: true, cancelable: true }));
			assert.equal(view.scrollTop, 1200);
			assert.equal(view.row(0), undefined);
			assert.ok(view.element.children.length < 30);
		} finally { dom.window.close(); }
	});

	test('ListView reveals the far edge of a tall row and keeps the last row after a shrink', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using view = new ListView<number>(dom.window.document.body, {
				getHeight: height => height, overscanRows: 1,
				renderItem: height => h(dom.window.document, 'span', undefined, String(height)),
			});
			// The browser can report the old scroll extent until the next layout.
			Object.defineProperties(view.scrollElement, {
				clientWidth: { value: 200 }, clientHeight: { value: 100 }, scrollHeight: { value: 320 },
			});
			view.items = [20, 200, 100];
			view.layout(100);
			view.reveal(1);
			assert.equal(view.scrollTop, 120);
			view.items = [10, 20, 30];
			assert.deepEqual([...view.element.children].map(row => row.textContent), ['20', '30']);
		} finally { dom.window.close(); }
	});

	test('ListView publishes an anchored reflow after updating attached rows', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			let rowHeight = 24;
			using view = new ListView<number>(dom.window.document.body, {
				getHeight: () => rowHeight,
				renderItem: item => h(dom.window.document, 'button', undefined, String(item)),
			});
			const viewport = view.scrollElement;
			Object.defineProperties(viewport, {
				clientWidth: { value: 200 }, clientHeight: { value: 60 },
				scrollHeight: { get: () => parseFloat(view.element.style.height) || 0 },
				scrollTo: { value: (left: number, top: number) => { viewport.scrollLeft = left; viewport.scrollTop = top; } },
			});
			view.items = Array.from({ length: 20 }, (_, index) => index);
			view.layout(60);
			const row = view.row(2)!;
			const button = row.querySelector('button')!;
			button.focus();
			let observed: { top: number; height: string; rowTop: string; } | undefined;
			using subscription = view.onDidScroll(top => { observed = { top, height: row.style.height, rowTop: row.style.top }; });
			rowHeight = 36;
			const state = view.updateElementHeights({ index: 2, offset: 4, left: 0 });
			assert.equal(state?.top, 76);
			assert.deepEqual(observed, { top: 76, height: '36px', rowTop: '72px' });
			assert.equal(view.row(2), row);
			assert.equal(dom.window.document.activeElement, button);
		} finally { dom.window.close(); }
	});

	test('ListView recycled templates reset selection for their new item', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using view = new ListView<string>(dom.window.document.body, { getId: item => item, renderItem: item => h(dom.window.document, 'span', undefined, item) });
			view.items = ['before'];
			const row = view.row(0)!;
			row.setAttribute('aria-selected', 'true');
			view.splice(0, 1, ['after']);
			assert.equal(view.row(0), row, 'the discarded template is reused for a different item');
			assert.equal(row.getAttribute('aria-selected'), 'false');
			assert.equal(row.textContent, 'after');
		} finally { dom.window.close(); }
	});

	test('List metadata refresh retains selection without redundant mutations and projects changed accessibility', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const item = { id: 'item', label: 'Original', level: 1, expanded: false as boolean | undefined };
			using list = new List<typeof item>(dom.window.document.body, {
				getId: item => item.id,
				accessibilityProvider: { getAriaLabel: item => item.label, getAriaLevel: item => item.level, isExpanded: item => item.expanded },
				renderItem: item => h(dom.window.document, 'span', undefined, item.id),
			});
			list.items = [item];
			list.setSelection([0]);
			const row = list.row(0)!;
			const observer = new dom.window.MutationObserver(() => { });
			observer.observe(row, { attributes: true, childList: true, subtree: true });
			try {
				list.splice(0, 0);
				assert.equal(observer.takeRecords().length, 0);
				assert.equal(row.getAttribute('aria-selected'), 'true');
				item.label = 'Updated';
				item.level = 2;
				item.expanded = true;
				list.splice(0, 0);
				assert.equal(row.getAttribute('aria-label'), 'Updated');
				assert.equal(row.getAttribute('aria-level'), '2');
				assert.equal(row.getAttribute('aria-expanded'), 'true');
				assert.equal(row.getAttribute('aria-selected'), 'true');
				item.expanded = undefined;
				list.splice(0, 0);
				assert.equal(row.hasAttribute('aria-expanded'), false);
			} finally { observer.disconnect(); }
		} finally { dom.window.close(); }
	});

	test('List splice preserves unaffected controls, selection and disposal without offscreen row caching', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const removed: string[] = [];
			using list = new List<string>(dom.window.document.body, {
				getId: item => item,
				keyboardNavigation: true,
				renderItem: item => h(dom.window.document, 'button', undefined, item),
				updateItem: (_item, index, row) => { row.dataset.renderedIndex = String(index); },
				onDidRemoveRow: row => { removed.push(row.textContent!); },
			});
			list.items = ['before', 'after'];
			list.setActiveIndex(1);
			list.setSelection([1]);
			const before = list.row(0)!;
			const after = list.row(1)!;
			const control = after.querySelector('button')!;
			control.focus();
			list.splice(1, 0, ['middle']);
			assert.equal(list.row(0), before);
			assert.equal(list.row(2), after);
			assert.equal(dom.window.document.activeElement, control);
			assert.equal(after.dataset.renderedIndex, '2');
			assert.equal(list.activeItem, 'after');
			assert.deepEqual(list.selection, ['after']);
			assert.equal(list.element.getAttribute('aria-activedescendant'), after.id);
			assert.deepEqual(removed, []);
			list.splice(1, 1);
			list.splice(1, 0, []);
			assert.equal(list.row(1), after);
			assert.equal(after.dataset.renderedIndex, '1');
			assert.equal(dom.window.document.activeElement, control);
			assert.deepEqual(removed, ['middle']);
		} finally { dom.window.close(); }
	});

	test('List restores selection after a splice without rereading unrelated identities', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const reads = new Set<string>();
			using list = new List<string>(dom.window.document.body, {
				getId: item => { reads.add(item); return item; },
				renderItem: item => h(dom.window.document, 'span', {}, item),
			});
			list.items = ['prefix', 'a', 'b', 'c', 'tail'];
			list.setActiveIndex(4);
			list.setSelection([1, 3, 4]);
			reads.clear();
			list.splice(1, 3, ['c', 'a']);
			assert.equal(reads.has('prefix'), false);
			assert.deepEqual(list.selection, ['a', 'c', 'tail']);
			assert.equal(list.activeIndex, 3);
			assert.throws(() => list.splice(1, 1, ['tail']), /Duplicate List item ID/);
			assert.throws(() => list.splice(1, 2, ['c', 'c']), /Duplicate List item ID/);
			list.splice(1, 2, ['a', 'b']);
			assert.deepEqual(list.selection, ['a', 'tail']);
			assert.equal(list.activeItem, 'tail');
		} finally { dom.window.close(); }
	});

	test('ListView splice refreshes shifted index-dependent renderers and retains the untouched prefix', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using view = new ListView<string>(dom.window.document.body, {
				getId: item => item,
				renderItem: (item, index) => h(dom.window.document, 'span', undefined, `${item}:${index}`),
			});
			view.items = ['before', 'after'];
			const before = view.row(0)!;
			view.splice(1, 0, ['middle']);
			assert.equal(view.row(0), before);
			assert.deepEqual([...view.element.children].map(row => row.textContent), ['before:0', 'middle:1', 'after:2']);
			const after = view.row(2)!;
			view.splice(1, 1, ['replacement']);
			assert.equal(view.row(2), after);
			assert.deepEqual([...view.element.children].map(row => row.textContent), ['before:0', 'replacement:1', 'after:2']);
		} finally { dom.window.close(); }
	});
});

test('ListView refreshes retained row geometry when a content splice changes delegate height', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		let height = 24;
		using view = new ListView<string>(dom.window.document.body, {
			getId: item => item,
			getHeight: () => height,
			reuseRows: true,
			renderItem: item => h(dom.window.document, 'span', undefined, item),
		});
		const viewport = view.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		Object.defineProperties(viewport, {
			clientWidth: { value: 300 },
			clientHeight: { value: 200 },
			scrollHeight: { get: () => height * 2 },
		});
		view.items = ['First', 'Second'];
		const first = view.row(0)!;
		const second = view.row(1)!;
		for (height of [40, 24]) {
			view.splice(0, 2, ['First', 'Second']);
			assert.equal(view.row(0), first);
			assert.equal(view.row(1), second);
			assert.equal(first.style.height, `${height}px`);
			assert.equal(second.style.height, `${height}px`);
			assert.equal(second.style.top, `${height}px`);
			assert.equal(view.element.style.height, `${height * 2}px`);
		}
	} finally { dom.window.close(); }
});

test('List navigates by labels without taking text input or modifier shortcuts', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<string>(dom.window.document.body, {
			keyboardNavigation: true,
			focusOnMouseMove: false,
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: item => item },
			renderItem: item => h(dom.window.document, 'span', undefined, item),
		});
		list.items = ['Alpha', 'Beta', 'Bravo', 'Charlie'];
		const press = (key: string, options: KeyboardEventInit = {}): void => {
			list.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, ...options }));
		};
		press('b');
		assert.equal(list.activeItem, 'Beta');
		press('b');
		assert.equal(list.activeItem, 'Bravo');
		press('r');
		assert.equal(list.activeItem, 'Bravo');
		press('c', { ctrlKey: true });
		press('c', { isComposing: true });
		assert.equal(list.activeItem, 'Bravo');
		const input = h(dom.window.document, 'input');
		list.row(3)!.append(input);
		input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		assert.equal(list.activeItem, 'Bravo');
		list.element.dispatchEvent(new dom.window.FocusEvent('focusout'));
		press('c');
		assert.equal(list.activeItem, 'Charlie');
		assert.equal(list.element.getAttribute('aria-activedescendant'), list.row(3)!.id);
	} finally { dom.window.close(); }
});

test('List paging reaches the visible edge before scrolling to the next page', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<number>(dom.window.document.body, {
			getHeight: () => 20,
			renderItem: item => h(dom.window.document, 'span', undefined, String(item)),
		});
		const viewport = list.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		Object.defineProperties(viewport, {
			clientWidth: { value: 100 },
			clientHeight: { value: 200 },
			scrollHeight: { value: 600 },
		});
		list.items = Array.from({ length: 30 }, (_, index) => index);
		await list.focusNextPage();
		assert.equal(list.activeIndex, 9);
		assert.equal(viewport.scrollTop, 0);
		await list.focusNextPage();
		assert.equal(list.activeIndex, 19);
		assert.equal(viewport.scrollTop, 200);
		await list.focusPreviousPage();
		assert.equal(list.activeIndex, 10);
		await list.focusPreviousPage();
		assert.equal(list.activeIndex, 0);
		assert.equal(viewport.scrollTop, 0);
	} finally { dom.window.close(); }
});

test('List range selection retains its anchor through pointer, keyboard and row changes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<string>(dom.window.document.body, {
			getId: item => item,
			multipleSelectionSupport: true,
			keyboardNavigation: true,
			focusOnMouseMove: false,
			renderItem: item => h(dom.window.document, 'span', undefined, item),
		});
		list.items = ['First', 'Second', 'Third', 'Fourth'];
		const click = (index: number, options: MouseEventInit = {}): void => {
			list.row(index)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ...options }));
		};
		click(1);
		click(3, { shiftKey: true });
		assert.deepEqual(list.selection, ['Second', 'Third', 'Fourth']);
		click(2, { shiftKey: true });
		assert.deepEqual(list.selection, ['Second', 'Third']);
		list.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
		assert.deepEqual(list.selection, ['Second']);
		list.splice(0, 0, ['Inserted']);
		click(4, { shiftKey: true });
		assert.deepEqual(list.selection, ['Second', 'Third', 'Fourth']);
		click(3, isMacintosh ? { metaKey: true } : { ctrlKey: true });
		assert.deepEqual(list.selection, ['Second', 'Fourth']);
		assert.equal(list.element.getAttribute('aria-multiselectable'), 'true');
	} finally { dom.window.close(); }
});

test('List Shift+Arrow starts a new range after label navigation leaves the selection', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<string>(dom.window.document.body, {
			keyboardNavigation: true, multipleSelectionSupport: true,
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: item => item },
			renderItem: item => h(dom.window.document, 'span', undefined, item),
		});
		list.items = ['Alpha', 'Beta', 'Charlie', 'Delta'];
		list.row(0)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		list.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'c', bubbles: true }));
		assert.deepEqual({ focus: list.activeItem, selection: list.selection }, { focus: 'Charlie', selection: ['Alpha'] });
		const extend = (key: string) => list.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true }));
		extend('ArrowDown');
		assert.deepEqual(list.selection, ['Charlie', 'Delta']);
		extend('ArrowUp');
		assert.deepEqual(list.selection, ['Charlie']);
	} finally { dom.window.close(); }
});

test('List programmatic selection starts a new keyboard range at the selected item', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<string>(dom.window.document.body, {
			getId: item => item, multipleSelectionSupport: true, keyboardNavigation: true,
			renderItem: item => h(dom.window.document, 'span', undefined, item),
		});
		list.items = ['First', 'Second', 'Third'];
		list.setSelection([2]);
		list.setSelection([0]);
		list.setActiveIndex(0);
		list.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
		assert.deepEqual(list.selection, ['First', 'Second']);
	} finally { dom.window.close(); }
});

test('List keeps single selection unless multiple selection is enabled', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<string>(dom.window.document.body, { renderItem: item => h(dom.window.document, 'span', undefined, item) });
		list.items = ['First', 'Second'];
		list.row(0)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		list.row(1)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, shiftKey: true }));
		assert.deepEqual(list.selection, ['Second']);
		assert.equal(list.element.hasAttribute('aria-multiselectable'), false);
	} finally { dom.window.close(); }
});

test('ListView owns flat rows and sizing without Widget selection policy', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const view = new ListView<string>(dom.window.document.body, {
		getId: (item) => item,
		getHeight: () => 24,
		renderItem: (item) => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	Object.defineProperty(view.scrollElement, 'clientHeight', { value: 120 });
	view.items = ['First', 'Second'];
	assert.equal(view.row(0)?.style.height, '24px');
	assert.equal(view.element.hasAttribute('aria-activedescendant'), false);
	assert.equal(view.element.querySelector('.focused'), null);
	view.updateElementHeight(1, 30);
	assert.equal(view.getElementTop(1), 24);
	assert.equal(view.getElementHeight(1), 30);
	view.dispose();
	dom.window.close();
});

test('ListView can host independently focusable tree items without duplicating their semantics', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using view = new ListView<string>(dom.window.document.body, {
			role: 'tree',
			accessibilityProvider: { getRole: () => 'presentation' },
			renderItem: item => {
				const commit = h(dom.window.document, 'div', undefined, item);
				commit.setAttribute('role', 'treeitem');
				commit.tabIndex = 0;
				return commit;
			},
		});
		view.items = ['First'];
		const row = view.row(0)!;
		assert.equal(row.getAttribute('role'), 'presentation');
		assert.equal(row.hasAttribute('aria-selected'), false);
		const item = row.querySelector<HTMLElement>('[role="treeitem"]')!;
		item.focus();
		assert.equal(dom.window.document.activeElement, item);
	} finally { dom.window.close(); }
});

test('ListView keeps unchanged rows attached when tree items are inserted or removed', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const view = new ListView<string>(dom.window.document.body, {
		getId: item => item,
		reuseRows: true,
		renderItem: item => {
			const label = h(dom.window.document, 'button');
			label.textContent = item;
			return label;
		},
	});
	view.items = ['Before', 'Folder', 'After'];
	const before = view.row(0);
	const folder = view.row(1);
	const after = view.row(2);
	const focusedButton = folder?.querySelector('button');
	assert.ok(focusedButton);
	focusedButton.focus();
	const observer = new dom.window.MutationObserver(() => undefined);
	observer.observe(view.element, { childList: true });

	view.items = ['Before', 'Folder', 'Child', 'After'];
	assert.deepEqual([...view.element.children].map(row => row.textContent), ['Before', 'Folder', 'Child', 'After']);
	assert.equal(view.row(0), before);
	assert.equal(view.row(1), folder);
	assert.equal(view.row(3), after);
	assert.equal(dom.window.document.activeElement, focusedButton);
	assert.equal(observer.takeRecords().flatMap(record => [...record.removedNodes]).length, 0);

	view.items = ['Before', 'Folder', 'After'];
	assert.equal(view.row(2), after);
	assert.equal(dom.window.document.activeElement, focusedButton);
	assert.deepEqual(observer.takeRecords().flatMap(record => [...record.removedNodes].map(node => node.textContent)), ['Child']);
	observer.disconnect();
	view.dispose();
	dom.window.close();
});

test('ListView splice measures changed rows and keeps unchanged rows mounted', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const measured: string[] = [];
	const view = new ListView<string>(dom.window.document.body, {
		getId: item => item,
		getHeight: item => { measured.push(item); return 22; },
		reuseRows: true,
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	Object.defineProperty(view.scrollElement, 'clientHeight', { value: 120 });
	view.items = ['Before', 'Folder', 'After'];
	const after = view.row(2);
	assert.ok(after);
	measured.length = 0;

	view.splice(2, 0, ['Child 1', 'Child 2']);
	assert.deepEqual([...new Set(measured)], ['Child 1', 'Child 2']);
	assert.equal(view.row(4), after);
	assert.deepEqual(view.items, ['Before', 'Folder', 'Child 1', 'Child 2', 'After']);
	assert.throws(() => view.splice(2, 0, ['After']), /Duplicate List item ID/);
	assert.deepEqual(view.items, ['Before', 'Folder', 'Child 1', 'Child 2', 'After']);
	measured.length = 0;
	view.splice(2, 2);
	assert.deepEqual(measured, []);
	assert.equal(view.row(2), after);
	view.dispose();
	dom.window.close();
});

test('ListView reuses hidden rows and releases the bounded cache', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const disposed: string[] = [];
	let created = 0;
	const view = new ListView<string>(dom.window.document.body, {
		getId: item => item,
		reuseRows: true,
		renderItem: item => {
			created += 1;
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
		onDidRemoveRow: row => disposed.push(row.dataset.listId!),
	});
	const items = Array.from({ length: 130 }, (_, index) => String(index));
	view.items = items;
	const first = view.row(0);
	const last = view.row(129);
	view.items = [];
	assert.equal(disposed.length, 2);
	view.items = ['129'];
	assert.equal(view.row(0), last);
	assert.equal(created, 130);
	view.items = ['0'];
	assert.equal(view.row(0) === first, false);
	assert.equal(created, 131);
	view.dispose();
	assert.equal(disposed.length, 131);
	dom.window.close();
});

test('List splice preserves focus and selection when rows move', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const list = new List<string>(dom.window.document.body, {
		getId: item => item,
		reuseRows: true,
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	list.items = ['Before', 'Selected', 'After'];
	list.setActiveIndex(1);
	list.setSelection([1]);
	const selectedRow = list.row(1);
	assert.ok(selectedRow);

	list.splice(1, 0, ['Inserted']);
	assert.equal(list.activeItem, 'Selected');
	assert.deepEqual(list.selection, ['Selected']);
	assert.equal(list.activeIndex, 2);
	assert.equal(list.row(2), selectedRow);
	assert.equal(list.element.getAttribute('aria-activedescendant'), selectedRow.id);
	assert.equal(selectedRow.getAttribute('aria-selected'), 'true');
	list.splice(1, 1);
	assert.equal(list.activeIndex, 1);
	assert.equal(list.row(1), selectedRow);
	list.dispose();
	dom.window.close();
});

test('List splice without IDs keeps surviving selections, rendered state and focus on their items', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<string>(dom.window.document.body, {
			multipleSelectionSupport: true,
			renderItem: item => h(dom.window.document, 'span', undefined, item),
		});
		list.items = ['A', 'B', 'C', 'D', 'E', 'F'];
		list.setSelection([0, 2, 4, 5]);
		list.setActiveIndex(4);
		const changes: { items: readonly string[]; indexes: readonly number[]; }[] = [];
		using listener = list.onDidChangeSelection(({ items, indexes }) => changes.push({ items, indexes }));
		const readState = () => ({
			selected: list.selection,
			rendered: [...list.element.querySelectorAll('.selected')].map(row => row.textContent),
			accessible: [...list.element.querySelectorAll('[aria-selected=true]')].map(row => row.textContent),
			focused: list.activeItem,
			activeDescendant: list.element.getAttribute('aria-activedescendant'),
		});

		list.splice(2, 1, ['X', 'Y']);
		assert.deepEqual(readState(), {
			selected: ['A', 'E', 'F'], rendered: ['A', 'E', 'F'], accessible: ['A', 'E', 'F'],
			focused: 'E', activeDescendant: list.row(5)!.id,
		});
		list.rerender(5);
		assert.deepEqual(readState(), {
			selected: ['A', 'E', 'F'], rendered: ['A', 'E', 'F'], accessible: ['A', 'E', 'F'],
			focused: 'E', activeDescendant: list.row(5)!.id,
		});
		// An oversized deletion removes the selected tail while preserving earlier choices.
		list.splice(6, 20);
		assert.deepEqual(readState(), {
			selected: ['A', 'E'], rendered: ['A', 'E'], accessible: ['A', 'E'],
			focused: 'E', activeDescendant: list.row(5)!.id,
		});
		assert.deepEqual(changes, [
			{ items: ['A', 'E', 'F'], indexes: [0, 5, 6] },
			{ items: ['A', 'E'], indexes: [0, 5] },
		]);
	} finally { dom.window.close(); }
});

test('List splice without IDs moves the range anchor and clears it when its item is replaced', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<string>(dom.window.document.body, {
			multipleSelectionSupport: true,
			keyboardNavigation: true,
			focusOnMouseMove: false,
			renderItem: item => h(dom.window.document, 'span', undefined, item),
		});
		list.items = ['A', 'B', 'C', 'D', 'E'];
		list.row(2)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		list.splice(0, 1);
		list.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
		assert.deepEqual({ focus: list.activeItem, selected: list.selection }, { focus: 'D', selected: ['C', 'D'] });
		list.splice(1, 1, ['Replacement']);
		list.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
		assert.deepEqual({ focus: list.activeItem, selected: list.selection }, { focus: 'E', selected: ['D', 'E'] });
	} finally { dom.window.close(); }
});

test('List splice without IDs does not transfer selection to a replacement at the same index', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using list = new List<string>(dom.window.document.body, { renderItem: item => h(dom.window.document, 'span', undefined, item) });
		list.items = ['Original', 'Retained'];
		list.setSelection([0]);
		const focusChanges: (string | undefined)[] = [];
		using listener = list.onDidChangeActive(({ item }) => focusChanges.push(item));
		list.splice(0, 1, ['Replacement']);
		assert.deepEqual({ selected: list.selection, focus: list.activeItem, focusChanges }, {
			selected: [], focus: 'Replacement', focusChanges: ['Replacement'],
		});
		assert.equal(list.row(0)!.getAttribute('aria-selected'), 'false');
	} finally { dom.window.close(); }
});

test('List clears logical focus without discarding selection or leaving an active descendant', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const list = new List<string>(dom.window.document.body, {
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	list.items = ['First', 'Second'];
	list.setActiveIndex(1);
	list.setSelection([1]);
	const changes: number[] = [];
	list.onDidChangeActive(event => changes.push(event.index));
	list.setActiveIndex(-1);
	assert.equal(list.activeItem, undefined);
	assert.deepEqual(list.selection, ['Second']);
	assert.equal(list.element.hasAttribute('aria-activedescendant'), false);
	assert.equal(list.element.querySelector('.focused'), null);
	assert.deepEqual(changes, [-1]);
	list.dispose();
	dom.window.close();
});

test('ListView owns the scrollbar and reports its scroll position', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const view = new ListView<string>(dom.window.document.body, {
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	view.items = ['First', 'Second'];
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport');
	assert.ok(viewport);
	assert.equal(view.domNode.parentElement, dom.window.document.body);
	assert.equal(view.element.parentElement?.className, 'ash-scrollbar-content');
	assert.equal(view.row(0)?.style.height, '');
	Object.defineProperties(viewport, {
		clientWidth: { value: 100 },
		clientHeight: { value: 100 },
		scrollHeight: { value: 400 },
	});
	const positions: number[] = [];
	view.onDidScroll(position => positions.push(position));
	view.layout(100);
	viewport.scrollTop = 35;
	viewport.dispatchEvent(new dom.window.Event('scroll'));
	assert.equal(positions.at(-1), 35);
	view.dispose();
	assert.equal(view.domNode.isConnected, false);
	dom.window.close();
});

test('ListView renders only the viewport while preserving logical positions', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const view = new ListView<string>(dom.window.document.body, {
		getId: item => item,
		getHeight: () => 22,
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport');
	assert.ok(viewport);
	Object.defineProperties(viewport, {
		clientWidth: { value: 100 },
		clientHeight: { value: 44 },
		scrollHeight: { value: 2_200 },
	});
	view.items = Array.from({ length: 100 }, (_, index) => `Item ${index}`);
	assert.equal(view.getElementTop(50), 1_100);
	assert.ok(view.element.querySelectorAll(':scope > .ash-list-row').length < 100);
	viewport.scrollTop = 1_100;
	viewport.dispatchEvent(new dom.window.Event('scroll'));
	const indexes = [...view.element.querySelectorAll<HTMLElement>(':scope > .ash-list-row')].map(row => Number(row.dataset.index));
	assert.ok(indexes.includes(50));
	assert.equal(view.indexAt(1_100), 50);
	view.dispose();
	dom.window.close();
});

test('List switches between virtual and content-sized rows without retaining pooled geometry', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		let fixedHeight = true;
		const height = () => 22;
		using list = new List<string>(dom.window.document.body, {
			get getHeight() { return fixedHeight ? height : undefined; },
			renderItem: item => h(dom.window.document, 'span', undefined, item),
		});
		const viewport = list.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		Object.defineProperties(viewport, {
			clientWidth: { value: 100 }, clientHeight: { value: 44 }, scrollHeight: { value: 44 },
		});
		list.items = ['First', 'Second'];
		list.layout(44);
		assert.equal((list.element.children[1] as HTMLElement).style.top, '22px');
		fixedHeight = false;
		list.items = ['First with detail', 'Second with detail'];
		for (const row of list.element.children) {
			assert.equal((row as HTMLElement).style.position, '');
			assert.equal((row as HTMLElement).style.top, '');
			assert.equal((row as HTMLElement).style.height, '');
		}
		fixedHeight = true;
		list.items = ['First', 'Second'];
		assert.equal((list.element.children[1] as HTMLElement).style.top, '22px');
		assert.equal((list.element.children[1] as HTMLElement).style.height, '22px');
	} finally { dom.window.close(); }
});

test('ListView leaves attached rows untouched during scrolling but refreshes changed and returning rows', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		let updates = 0;
		using view = new ListView<{ id: string; expanded: boolean; }>(dom.window.document.body, {
			getId: item => item.id,
			getHeight: () => 22,
			reuseRows: true,
			accessibilityProvider: { isExpanded: item => item.expanded },
			renderItem: item => h(dom.window.document, 'span', undefined, item.id),
			updateItem: () => { updates += 1; },
		});
		const viewport = view.scrollElement;
		Object.defineProperties(viewport, {
			clientWidth: { value: 100 },
			clientHeight: { value: 44 },
			scrollHeight: { value: 2_200 },
		});
		const items = Array.from({ length: 100 }, (_, index) => ({ id: String(index), expanded: false }));
		view.items = items;
		const first = view.row(0)!;
		const observer = new dom.window.MutationObserver(() => undefined);
		observer.observe(first, { attributes: true, childList: true, subtree: true });
		try {
			view.scrollBy(8);
			assert.deepEqual({ mutations: observer.takeRecords().length, updates, row: view.row(0) }, { mutations: 0, updates: 0, row: first });
			items[0]!.expanded = true;
			view.rerender(0);
			assert.equal(first.getAttribute('aria-expanded'), 'true');
			view.splice(0, 0, [{ id: 'inserted', expanded: false }]);
			assert.equal(view.row(1), first);
			assert.equal(first.dataset.index, '1');
			assert.equal(first.style.top, '22px');
			view.scrollBy(1_100);
			assert.equal(view.row(1), undefined);
			items[0]!.expanded = false;
			view.scrollBy(-1_100);
			assert.equal(view.row(1), first);
			assert.equal(first.getAttribute('aria-expanded'), 'false');
		} finally { observer.disconnect(); }
	} finally { dom.window.close(); }
});

test('ListView mounts no rows while its viewport is hidden and restores visible rows on layout', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const view = new ListView<string>(dom.window.document.body, {
		getId: item => item,
		getHeight: () => 22,
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport');
	assert.ok(viewport);
	let height = 0;
	Object.defineProperties(viewport, {
		clientWidth: { value: 100 },
		clientHeight: { get: () => height },
		scrollHeight: { value: 110_000 },
	});
	view.items = Array.from({ length: 5_000 }, (_, index) => `Item ${index}`);
	assert.equal(view.element.querySelectorAll(':scope > .ash-list-row').length, 0);
	assert.equal(view.getElementTop(4_999), 109_978);

	height = 44;
	view.layout(44);
	assert.ok(view.row(0));
	assert.ok(view.element.querySelectorAll(':scope > .ash-list-row').length < 5_000);
	height = 0;
	view.layout(0);
	assert.equal(view.element.querySelectorAll(':scope > .ash-list-row').length, 0);
	view.dispose();
	dom.window.close();
});

test('List restores its active descendant when a hidden viewport becomes visible', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const list = new List<string>(dom.window.document.body, {
		getId: item => item,
		getHeight: () => 22,
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	const viewport = list.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport');
	assert.ok(viewport);
	let height = 0;
	Object.defineProperties(viewport, {
		clientWidth: { value: 100 },
		clientHeight: { get: () => height },
		scrollHeight: { value: 2_200 },
	});
	list.items = Array.from({ length: 100 }, (_, index) => `Item ${index}`);
	assert.equal(list.element.hasAttribute('aria-activedescendant'), false);
	height = 44;
	list.layout(44);
	assert.equal(list.element.getAttribute('aria-activedescendant'), list.row(0)?.id);
	assert.equal(list.row(0)?.classList.contains('is-active'), true);
	height = 0;
	list.layout(0);
	assert.equal(list.element.hasAttribute('aria-activedescendant'), false);
	list.dispose();
	dom.window.close();
});

test('List reveals a row after its hidden viewport becomes visible before a resize notification', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using view = new ListView<number>(dom.window.document.body, {
			getHeight: () => 22,
			renderItem: item => h(dom.window.document, 'span', undefined, String(item)),
		});
		const viewport = view.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		let isVisible = false;
		Object.defineProperties(viewport, {
			clientWidth: { get: () => isVisible ? 100 : 0 },
			clientHeight: { get: () => isVisible ? 44 : 0 },
			scrollHeight: { get: () => isVisible ? 2_200 : 0 },
		});
		view.items = Array.from({ length: 100 }, (_, index) => index);
		assert.equal(view.row(50), undefined);
		isVisible = true;
		view.reveal(50, 0.5);
		assert.equal(viewport.scrollTop, 1_089);
		assert.equal(view.row(50)?.textContent, '50');
	} finally { dom.window.close(); }
});

test('List Home and End reveal the focused row even when its focus and selection have not changed', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using list = new List<string>(dom.window.document.body, {
		keyboardNavigation: true, loopNavigation: false,
		getId: item => item, getHeight: () => 22,
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	const viewport = list.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
	Object.defineProperties(viewport, {
		clientWidth: { value: 100 },
		clientHeight: { value: 44 },
		scrollHeight: { value: 2_200 }
	});
	list.items = Array.from({ length: 100 }, (_, index) => String(index));
	for (const [key, index, scrollTop] of [['Home', 0, 0], ['End', 99, 2_156]] as const) {
		list.setActiveIndex(index);
		list.setSelection([index]);
		viewport.scrollTop = key === 'Home' ? 1_100 : 0;
		viewport.dispatchEvent(new dom.window.Event('scroll'));
		assert.equal(list.row(index), undefined);
		list.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key }));
		assert.deepEqual({ index: list.activeIndex, selection: list.selection, scrollTop: list.scrollTop }, { index, selection: [String(index)], scrollTop });
		assert.ok(list.row(index));
	}
	dom.window.close();
});

test('List keeps focus state when scrolling creates a row', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const list = new List<string>(dom.window.document.body, {
		getId: item => item,
		getHeight: () => 22,
		renderItem: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	const viewport = list.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport');
	assert.ok(viewport);
	Object.defineProperties(viewport, {
		clientWidth: { value: 100 },
		clientHeight: { value: 44 },
		scrollHeight: { value: 2_200 },
	});
	list.items = Array.from({ length: 100 }, (_, index) => `Item ${index}`);
	list.setActiveIndex(50);
	const activeRow = list.row(50);
	assert.ok(activeRow);
	assert.equal(activeRow.classList.contains('is-active'), true);
	assert.equal(list.element.getAttribute('aria-activedescendant'), activeRow.id);
	list.dispose();
	dom.window.close();
});

test('List renders in its owner document and owns active navigation', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const list = new List<string>(dom.window.document.body, {
		ariaLabel: 'Choices',
		renderItem: (item) => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	const active: (string | undefined)[] = [];
	list.onDidChangeActive(({ item }) => active.push(item));

	list.items = ['First', 'Second', 'Third'];
	assert.equal(list.element.ownerDocument, dom.window.document);
	assert.equal(list.element.getAttribute('role'), 'listbox');
	assert.equal(list.element.getAttribute('aria-label'), 'Choices');
	assert.equal(list.activeItem, 'First');
	assert.equal(
		list.element.querySelector('.is-active')?.textContent,
		'First',
	);

	list.focusPrevious();
	assert.equal(list.activeItem, 'Third');
	list.focusNext();
	assert.equal(list.activeItem, 'First');
	assert.deepEqual(active, ['First', 'Third', 'First']);

	list.dispose();
	dom.window.close();
});

test('List maps mouse interaction to activation and acceptance', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const list = new List<string>(dom.window.document.body, {
		renderItem: (item) => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
	list.items = ['First', 'Second'];
	const accepted: string[] = [];
	list.onDidAccept(({ item }) => accepted.push(item));
	const second = list.element.querySelectorAll<HTMLElement>(
		'.ash-list-row',
	)[1];
	assert.ok(second);

	second.dispatchEvent(new dom.window.MouseEvent('mousemove', {
		bubbles: true,
	}));
	assert.equal(list.activeItem, 'Second');
	second.dispatchEvent(new dom.window.MouseEvent('click', {
		bubbles: true,
	}));
	assert.deepEqual(accepted, ['Second']);
	assert.equal(second.getAttribute('aria-selected'), 'true');

	list.items = [];
	assert.equal(list.activeItem, undefined);
	assert.equal(list.element.childElementCount, 0);

	list.dispose();
	dom.window.close();
});

test('List DnD snapshots the pressed row independently of transfer text and removes it next frame', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
	try {
		using list = createDndList(dom, {
			onDragStart: (_data, event) => event.dataTransfer?.setData('text/plain', '/files/notes.txt'),
			onDragOver: () => true,
			drop: () => { },
		});
		list.items = ['notes.txt'];
		const row = list.row(0)!;
		row.append(h(dom.window.document, 'button', { attributes: { id: 'actions' } }));
		row.getBoundingClientRect = () => new dom.window.DOMRect(0, 40, 240, 32);
		const transfer = testDataTransfer();
		const images: Element[] = [];
		transfer.setDragImage = (element, x, y) => {
			assert.deepEqual([x, y], [0, 12]);
			images.push(element);
		};
		row.dispatchEvent(dragEvent(dom, 'dragstart', 52, transfer));
		assert.equal(images.length, 1);
		const image = images[0]! as HTMLElement;
		assert.equal(image.style.width, '240px');
		assert.equal(image.isConnected, true);
		assert.equal(image.getAttribute('aria-hidden'), 'true');
		assert.ok(image.classList.contains('ash-drag-thumbnail'));
		assert.equal(image.inert, true);
		assert.equal(image.textContent, 'notes.txt');
		assert.ok(image.querySelector('button'));
		assert.equal(image.querySelector('[id]'), null);
		assert.equal(transfer.getData('text/plain'), '/files/notes.txt');
		await new Promise<void>(resolve => scheduleAtNextAnimationFrame(row.ownerDocument.defaultView!, resolve));
		assert.equal(image.isConnected, false);
		row.dispatchEvent(dragEvent(dom, 'dragend', 0, transfer));
	} finally { dom.window.close(); }
});

test('List DnD mounts a transparent native image and keeps one lifted row across recycling and external drops', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
	try {
		const { document } = dom.window;
		const kinds: string[] = [];
		using list = new ListView<string>(document.body, {
			getId: item => item,
			renderItem: item => h(document, 'button', undefined, item),
			dnd: {
				getDragURI: item => `ash://${item}`,
				liveDragPreview: true,
				onDragOver: data => { kinds.push(data.kind); return false; },
				drop: () => assert.fail(),
			},
		});
		list.items = ['Draft', 'Notes'];
		const transfer = testDataTransfer();
		const images: Element[] = [];
		transfer.setDragImage = element => images.push(element);
		list.row(0)!.dispatchEvent(dragEvent(dom, 'dragstart', 10, transfer));
		assert.equal(images.length, 1);
		const blank = images[0]!;
		assert.ok(blank instanceof dom.window.HTMLCanvasElement && blank.isConnected);
		assert.deepEqual([blank.width, blank.height], [1, 1]);
		assert.deepEqual(transfer.types, ['text/uri-list']);
		await new Promise<void>(resolve => scheduleAtNextAnimationFrame(document.defaultView!, resolve));
		assert.equal(blank.isConnected, false);
		const preview = document.querySelector<HTMLElement>('.ash-drag-thumbnail')!;
		assert.equal(preview.inert, true);
		assert.equal(preview.getAttribute('aria-hidden'), 'true');
		assert.equal(preview.querySelector('[id], .ash-dnd-dragging, .ash-list-reorder-source'), null);
		assert.equal(preview.querySelector('button')?.textContent, 'Draft');
		const source = '.ash-list-reorder-source.ash-dnd-dragging';
		assert.equal(list.element.querySelector(source), list.row(0));
		list.items = ['Notes'];
		assert.equal(list.element.querySelector(source), null);
		list.items = ['Notes', 'Draft'];
		assert.equal(list.element.querySelector(source), list.row(1));
		document.body.dispatchEvent(dragEvent(dom, 'dragover', 35, transfer));
		assert.equal(preview.style.transform, 'translate(0px, 25px)');
		document.body.dispatchEvent(dragEvent(dom, 'drop', 35, transfer));
		assert.equal(document.querySelector('.ash-drag-thumbnail, .ash-dnd-dragging, .ash-list-reorder-source'), null);
		list.row(0)!.dispatchEvent(dragEvent(dom, 'dragover', 0, testDataTransfer(['Files'])));
		assert.deepEqual(kinds, [DragAndDropDataKind.Native]);
	} finally { dom.window.close(); }
});

test('List DnD lets another list describe the action without adding preview text to the transfer', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using source = createDndList(dom, {
			liveDragPreview: true,
			onDragOver: () => false,
			drop: () => assert.fail(),
		});
		using target = createDndList(dom, {
			onDragOver: () => ({ accept: true, label: 'Move to Design', effect: 'move' }),
			drop: () => assert.fail(),
		});
		source.items = ['Draft'];
		target.items = ['Design'];
		const transfer = testDataTransfer();
		const preview = () => dom.window.document.querySelector('.ash-drag-thumbnail');
		source.row(0)!.dispatchEvent(dragEvent(dom, 'dragstart', 0, transfer));
		assert.equal(transfer.types.includes('text/plain'), false);
		target.row(0)!.dispatchEvent(dragEvent(dom, 'dragover', 0, transfer));
		const image = preview();
		assert.equal(image?.querySelector('.ash-drag-target-label')?.textContent, 'Move to Design');
		assert.equal(image?.querySelector('.ash-list-row')?.textContent, 'Draft');
		assert.equal(dom.window.document.querySelectorAll('.ash-drag-image').length, 1);
		assert.equal(transfer.dropEffect, 'move');
		source.row(0)!.dispatchEvent(dragEvent(dom, 'dragover', 0, transfer));
		assert.equal(preview(), image);
		assert.equal(image?.textContent, 'Draft');
		assert.equal(transfer.dropEffect, 'none');
		source.row(0)!.dispatchEvent(dragEvent(dom, 'dragend', 0, transfer));
		assert.equal(preview(), null);
	} finally { dom.window.close(); }
});

test('List DnD exposes target sectors and positional feedback', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const events: string[] = [];
	const list = createDndList(dom, {
		onDragStart: (data) => events.push(`start:${data.kind}:${data.types.join(',')}`),
		onDragOver: (data, target, _index, sector) => {
			events.push(`over:${data.kind}:${target}:${sector}`);
			return { accept: true, effect: 'move', position: ListDragOverEffectPosition.Before };
		},
		drop: (data, target, _index, sector) => events.push(`drop:${data.kind}:${target}:${sector}`),
	});
	list.items = ['First', 'Second'];
	const first = list.row(0)!;
	const second = list.row(1)!;
	second.getBoundingClientRect = () => ({ top: 40, bottom: 80, left: 0, right: 100, width: 100, height: 40, x: 0, y: 40, toJSON() { } });
	const transfer = testDataTransfer();
	const down = new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
	first.dispatchEvent(down);
	assert.equal(down.defaultPrevented, false, 'A draggable row must allow the browser to start dragging');
	first.dispatchEvent(dragEvent(dom, 'dragstart', 10, transfer));
	second.dispatchEvent(dragEvent(dom, 'dragover', 79, transfer));
	assert.equal(second.classList.contains('ash-dnd-drop-before'), true);
	second.dispatchEvent(dragEvent(dom, 'drop', 79, transfer));
	first.dispatchEvent(dragEvent(dom, 'dragend', 10, transfer));
	assert.deepEqual(events, [
		`start:${DragAndDropDataKind.Internal}:text/uri-list`,
		`over:${DragAndDropDataKind.Internal}:Second:${ListDragTargetSector.Bottom}`,
		`drop:${DragAndDropDataKind.Internal}:Second:${ListDragTargetSector.Bottom}`,
	]);
	assert.equal(second.classList.contains('ash-dnd-drop-before'), false);
	list.dispose();
	dom.window.close();
});

test('List DnD clears feedback before a drop replaces the rows and forgets the source on cancellation', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const kinds: string[] = [];
	using list = createDndList(dom, {
		onDragOver: data => {
			kinds.push(data.kind);
			return { accept: true, position: ListDragOverEffectPosition.Before };
		},
		drop: () => {
			assert.equal(list.element.querySelector('.ash-dnd-dragging, .ash-dnd-drop-before'), null);
			list.items = ['Second', 'First'];
		},
	});
	list.items = ['First', 'Second'];
	const transfer = testDataTransfer();
	list.row(0)!.dispatchEvent(dragEvent(dom, 'dragstart', 0, transfer));
	list.row(1)!.dispatchEvent(dragEvent(dom, 'dragover', 0, transfer));
	list.row(1)!.dispatchEvent(dragEvent(dom, 'drop', 0, transfer));
	assert.deepEqual(list.items, ['Second', 'First']);
	list.row(0)!.dispatchEvent(dragEvent(dom, 'dragstart', 0, transfer));
	list.row(0)!.dispatchEvent(dragEvent(dom, 'dragend', 0, transfer));
	list.row(1)!.dispatchEvent(dragEvent(dom, 'dragover', 0, testDataTransfer(['Files'])));
	assert.deepEqual(kinds, [DragAndDropDataKind.Internal, DragAndDropDataKind.Native]);
	dom.window.close();
});

test('List DnD distinguishes cross-list and native payloads', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const observed: string[] = [];
	const source = createDndList(dom, { onDragOver: () => false, drop: () => { } });
	const target = createDndList(dom, {
		onDragOver: (data) => {
			observed.push(`over:${data.kind}:${data.elements.join(',')}:${data.types.join(',')}`);
			return true;
		},
		drop: (data) => observed.push(`drop:${data.kind}:${data.elements.join(',')}:${data.files.length}`),
	});
	source.items = ['Source'];
	target.items = ['Target'];
	const transfer = testDataTransfer();
	source.row(0)!.dispatchEvent(dragEvent(dom, 'dragstart', 0, transfer));
	target.row(0)!.dispatchEvent(dragEvent(dom, 'dragover', 0, transfer));
	target.row(0)!.dispatchEvent(dragEvent(dom, 'drop', 0, transfer));
	source.row(0)!.dispatchEvent(dragEvent(dom, 'dragend', 0, transfer));
	const file = new dom.window.File(['content'], 'notes.txt', { type: 'text/plain' });
	const nativeTransfer = testDataTransfer(['Files'], [file]);
	target.row(0)!.dispatchEvent(dragEvent(dom, 'dragover', 0, nativeTransfer));
	target.row(0)!.dispatchEvent(dragEvent(dom, 'drop', 0, nativeTransfer));
	assert.deepEqual(observed, [
		`over:${DragAndDropDataKind.External}:Source:text/uri-list`,
		`drop:${DragAndDropDataKind.External}:Source:0`,
		`over:${DragAndDropDataKind.Native}::Files`,
		`drop:${DragAndDropDataKind.Native}::1`,
	]);
	source.dispose();
	target.dispose();
	dom.window.close();
});

test('List DnD scrolls an overflowing target near its edge', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using list = createDndList(dom, { onDragOver: () => true, drop: () => { } });
	list.items = ['Target'];
	const viewport = list.scrollElement;
	Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 100 });
	Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 400 });
	viewport.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100, x: 0, y: 0, toJSON() { } });
	list.layout(100);
	const transfer = testDataTransfer(['Files']);
	list.row(0)!.dispatchEvent(dragEvent(dom, 'dragover', 98, transfer));
	await new Promise((resolve) => dom.window.setTimeout(resolve, 40));
	assert.ok(viewport.scrollTop > 0);
	list.row(0)!.dispatchEvent(dragEvent(dom, 'drop', 98, transfer));
	dom.window.close();
});

test('List DnD keeps feedback across nested leave events and clears an actual leave', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	let leaves = 0;
	const list = createDndList(dom, { onDragOver: () => true, onDragLeave: () => leaves += 1, drop: () => { } });
	list.items = ['Target'];
	const row = list.row(0)!;
	const transfer = testDataTransfer(['Files']);
	row.dispatchEvent(dragEvent(dom, 'dragover', 0, transfer));
	row.dispatchEvent(dragEvent(dom, 'dragleave', 0, transfer));
	row.dispatchEvent(dragEvent(dom, 'dragover', 0, transfer));
	await new Promise((resolve) => dom.window.setTimeout(resolve, 120));
	assert.equal(row.classList.contains('drag-over'), true);
	assert.equal(leaves, 0);
	row.dispatchEvent(dragEvent(dom, 'dragleave', 0, transfer));
	await new Promise((resolve) => dom.window.setTimeout(resolve, 120));
	assert.equal(row.classList.contains('drag-over'), false);
	assert.equal(leaves, 1);
	list.dispose();
	dom.window.close();
});

function createDndList(dom: JSDOM, callbacks: Pick<NonNullable<ConstructorParameters<typeof List<string>>[1]['dnd']>, 'onDragOver' | 'drop'> & Partial<NonNullable<ConstructorParameters<typeof List<string>>[1]['dnd']>>): List<string> {
	return new List<string>(dom.window.document.body, {
		dnd: { getDragURI: (item) => `ash://${item}`, ...callbacks },
		renderItem: (item) => {
			const label = h(dom.window.document, 'span');
			label.textContent = item;
			return label;
		},
	});
}

function dragEvent(dom: JSDOM, type: string, clientY: number, dataTransfer: DataTransfer): DragEvent {
	const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }) as unknown as DragEvent;
	Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
	return event;
}

function testDataTransfer(initialTypes: readonly string[] = [], files: readonly File[] = []): DataTransfer {
	const types = [...initialTypes];
	const values = new Map<string, string>();
	return {
		dropEffect: 'none',
		effectAllowed: 'none',
		files,
		types,
		setDragImage() { },
		setData(type: string, value: string) {
			values.set(type, value);
			if (!types.includes(type)) types.push(type);
		},
		getData: (type: string) => values.get(type) ?? '',
	} as unknown as DataTransfer;
}
