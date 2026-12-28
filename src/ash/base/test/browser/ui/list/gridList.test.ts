import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import type { ListReorder } from '../../../../browser/ui/list/list.js';
import { GridList } from '../../../../browser/ui/list/gridList.js';
import { Disposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('GridList', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createGrid(reorder?: ListReorder) {
		const { window } = new JSDOM('<!doctype html><body style="column-gap:10px;row-gap:10px"></body>');
		const { document } = window;
		let width = 430;
		Object.defineProperties(window.HTMLElement.prototype, {
			clientWidth: { get: () => width },
			clientHeight: { get: () => 120 },
			scrollTo: { value(this: HTMLElement, _left: number, top: number) { this.scrollTop = top; } },
			scrollHeight: { get(this: HTMLElement) { return parseFloat(this.querySelector<HTMLElement>('.ash-list')?.style.height ?? '') || 120; } },
		});
		const alive = new Set<string>();
		const visited: string[] = [];
		const navigated: string[] = [];
		const grid = new GridList<string>(document.body, {
			minimumColumnWidth: 100, getId: id => id, reorder,
			getHeight: (id, width) => id === '1' ? width : width / 2,
			createItem: id => new class extends Disposable {
				readonly element = document.createElement('button');
				update(value: string) {
					visited.push(value);
					alive.add(value);
					this.element.textContent = value;
				}
				override dispose(): void {
					alive.delete(id);
					super.dispose();
				}
			}(),
			onNavigate: id => navigated.push(id),
		});
		const press = (key: string) => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
		const resize = (size: number) => { width = size; grid.layout(); };
		const rows = () => [...document.querySelectorAll<HTMLElement>('.ash-list-row')];
		return { window, document, grid, press, resize, rows, alive, visited, navigated };
	}

	test('virtualizes whole rows, measures the tallest cell and navigates an incomplete last row', () => {
		const { window, document, grid, press, rows, alive, visited, navigated } = createGrid();
		try {
			grid.setItems(Array.from({ length: 2002 }, (_, i) => String(i)));
			assert.equal(grid.columnCount, 4);
			assert.equal(rows()[0]!.style.height, '110px');
			assert.equal(rows()[1]!.style.top, '110px');
			assert.deepEqual(rows().map(row => row.childElementCount), [4, 4, 4, 4]);
			assert.equal(alive.size, 16);
			grid.focus();
			press('ArrowRight');
			press('ArrowDown');
			press('End');
			assert.equal(document.activeElement?.textContent, '2001');
			assert.equal(rows().at(-1)!.childElementCount, 2);
			assert.equal(alive.has('0'), false);
			assert.equal(visited.includes('900'), false);
			assert.ok(alive.size < 24);
			press('ArrowRight');
			press('ArrowUp');
			press('Home');
			assert.deepEqual(navigated, ['1', '5', '2001', '1997', '0']);
			assert.equal(document.activeElement?.textContent, '0');
			grid.setItems([]);
			assert.equal(alive.size, 0);
			assert.equal(rows().length, 0);
		} finally {
			grid.dispose();
			window.close();
		}
	});

	test('keeps insertion at the row edge and clamps an incomplete last row to its final item', () => {
		const drops: unknown[] = [];
		const { window, document, grid, rows } = createGrid({
			createDragPreview: handle => handle.ownerDocument.body.appendChild(handle.ownerDocument.createElement('div')),
			onReorder: (...args) => drops.push(args),
		});
		try {
			grid.setItems(['a', 'b', 'c', 'd', 'e', 'f']);
			const [first, last] = rows();
			first!.getBoundingClientRect = () => new window.DOMRect(0, 0, 430, 60);
			last!.getBoundingClientRect = () => new window.DOMRect(0, 60, 430, 60);
			document.querySelector('.ash-grid-list')!.getBoundingClientRect = () => new window.DOMRect(0, 0, 430, 120);
			const pointer = (type: string, x: number, y: number) => first!.children[1]!.dispatchEvent(new window.PointerEvent(type, {
				pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: type === 'pointerup' ? 0 : 1,
				bubbles: true, clientX: x, clientY: y, altKey: type === 'pointerdown',
			}));
			pointer('pointerdown', 145, 32);
			pointer('pointermove', 400, 30);
			assert.equal(document.querySelector('.ash-list-copying .ash-dnd-dragging')?.textContent, 'b');
			assert.equal(document.querySelector('.ash-dnd-drop-after')?.textContent, 'd');
			pointer('pointermove', 15, 70);
			assert.equal(document.querySelector('.ash-dnd-drop-before')?.textContent, 'e');
			assert.equal(document.querySelector('.ash-dnd-drop-after'), null);
			pointer('pointermove', 400, 70);
			assert.equal(document.querySelector('.ash-dnd-drop-after')?.textContent, 'f');
			pointer('pointerup', 400, 70);
			assert.deepEqual(drops, [[1, 5, 'after', true]]);
			assert.equal(document.querySelector('.ash-dnd-dragging'), null);
			assert.equal(document.querySelector('.ash-dnd-drop-after'), null);
		} finally {
			grid.dispose();
			window.close();
		}
	});

	test('keeps mounted cells between column breakpoints and releases them when hidden', () => {
		const { window, document, grid, rows, resize, alive, visited } = createGrid();
		try {
			const items = Array.from({ length: 300 }, (_, i) => String(i));
			grid.setActive('1');
			grid.setItems(items);
			grid.focus();
			const focused = document.activeElement;
			visited.length = 0;
			resize(450);
			assert.equal(rows()[0]!.style.height, '115px');
			assert.equal(document.activeElement, focused);
			assert.deepEqual(visited, []);
			assert.throws(() => grid.setItems(['a', 'a']), /Duplicate GridList/);
			assert.equal(document.activeElement, focused);
			resize(0);
			assert.equal(alive.size, 0);
			grid.setItems(['5', '1']);
			resize(300);
			assert.deepEqual([...alive], ['5', '1']);
			assert.equal(document.querySelector('[aria-current]')?.textContent, '1');
		} finally {
			grid.dispose();
			window.close();
		}
	});

	test('keeps the focused item through resize, reorder and data changes without firing navigation', () => {
		const { window, grid, document, resize, press, navigated, rows } = createGrid();
		try {
			const items = Array.from({ length: 250 }, (_, i) => String(i));
			grid.setActive('167');
			grid.setItems(items);
			grid.focus();
			const assertFocused = () => {
				const cell = document.activeElement!;
				assert.equal(cell.textContent, '167');
				assert.deepEqual([...document.querySelectorAll('[aria-current]')], [cell]);
				assert.deepEqual([...document.querySelectorAll('button[tabindex="0"]')], [cell]);
			};
			assertFocused();
			resize(320);
			assert.equal(grid.columnCount, 3);
			assertFocused();
			assert.equal(document.activeElement?.parentElement?.dataset.index, '55');
			grid.setItems([...items].reverse());
			assertFocused();
			assert.equal(document.activeElement?.parentElement?.dataset.index, '27');
			resize(75);
			assert.equal(grid.columnCount, 1);
			assert.ok(rows().every(row => row.childElementCount === 1));
			assertFocused();
			assert.deepEqual(navigated, []);
			press('ArrowDown');
			assert.deepEqual(navigated, ['166']);
		} finally {
			grid.dispose();
			window.close();
		}
	});
});
