import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { IndexRail } from '../../browser/indexRail.js';

/** JSDOM has no layout. Give ListView a viewport four rows high and real scroll bounds. */
function overlayWindow() {
	const { window } = new JSDOM('<!doctype html><body><main></main></body>');
	Object.defineProperties(window.HTMLElement.prototype, {
		clientHeight: { get() { return 120; } },
		offsetHeight: { get() { return 30; } },
		scrollHeight: { get(this: HTMLElement) { return parseFloat(this.querySelector<HTMLElement>('.ash-list')?.style.height ?? '') || 120; } },
	});
	return window;
}

test('horizontal IndexRail retains keyed buttons, focus and active state across reorders', () => {
	const window = overlayWindow();
	try {
		const { document } = window;
		const selected: string[] = [];
		const released: string[] = [];
		using rail = new IndexRail<string>(document.body, {
			label: 'Pages', placement: 'horizontal', selectOnNavigate: true,
			getId: id => id,
			createItem: ({ button, id, store }) => {
				store.add(toDisposable(() => released.push(id)));
				return { update: (item, index) => { button.textContent = item + index; } };
			},
			onSelect: (id, source) => {
				selected.push(source + ':' + id);
				rail.setActive(id);
			},
		});
		rail.setItems(['a', 'b', 'c']);
		rail.setActive('a');
		const [a, b] = rail.element.querySelectorAll('button');
		a.focus();
		a.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		assert.equal(document.activeElement, b);
		assert.equal(b.getAttribute('aria-current'), 'true');
		assert.equal(a.tabIndex, -1);
		rail.setItems(['b', 'a']);
		assert.deepEqual(released, ['c']);
		assert.equal(rail.element.firstElementChild, b);
		assert.equal(document.activeElement, b);
		assert.equal(b.textContent, 'b0');
		assert.equal(b.tabIndex, 0);
		a.click();
		assert.deepEqual(selected, ['navigate:b', 'activate:a']);
		assert.equal(b.hasAttribute('aria-current'), false);
	} finally {
		window.close();
	}
});

test('IndexRail defers overlay rows and refreshes retained items only when the list is needed', () => {
	const window = overlayWindow();
	try {
		const reads: string[] = [];
		const rail = new IndexRail<{ id: string; title: string; }>(window.document.body, {
			label: 'Requests', placement: 'overlay', getId: item => item.id, onSelect: () => { },
			createItem: ({ button }) => ({
				update(item) { reads.push(item.title); button.textContent = item.title; },
			}),
		});
		const handle = rail.element.querySelector('summary')!;
		const list = rail.element.querySelector('nav')!;
		rail.setItems([{ id: 'a', title: 'Draft' }], 300);
		rail.setActive('a');
		rail.setItems([{ id: 'a', title: 'Ready' }], 300);
		assert.equal(list.childElementCount, 0);
		assert.deepEqual(reads, []);
		handle.click();
		const first = list.querySelector('button');
		assert.deepEqual(reads, ['Ready']);
		rail.close();
		rail.setItems([{ id: 'a', title: 'Edited' }, { id: 'b', title: 'New' }], 300);
		rail.setActive('b');
		assert.deepEqual(reads, ['Ready']);
		handle.click();
		assert.equal(list.querySelector('button'), first);
		assert.equal(window.document.activeElement?.textContent, 'New');
		assert.deepEqual(reads, ['Ready', 'Edited', 'New']);
		rail.dispose();
	} finally {
		window.close();
	}
});

test('IndexRail bounds overlay renderer work and releases rows when IDs disappear', () => {
	const window = overlayWindow();
	try {
		const { document } = window;
		const items = Array.from({ length: 2_000 }, (_, i) => String(i));
		const reads: string[] = [];
		const released: string[] = [];
		using rail = new IndexRail<string>(document.body, {
			label: 'Requests', placement: 'overlay', getId: id => id, onSelect: () => { },
			createItem: ({ id, button, store }) => {
				store.add(toDisposable(() => released.push(id)));
				return { update(item) { reads.push(item); button.textContent = item; } };
			},
		});
		rail.setItems(items, 800);
		rail.setActive('0');
		const handle = rail.element.querySelector('summary')!;
		handle.click();
		assert.deepEqual(reads, items.slice(0, 7));
		document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		assert.equal(document.activeElement?.textContent, '1999');
		assert.ok(reads.length <= 14);
		assert.equal(reads.includes('1000'), false);
		rail.close();
		reads.length = 0;
		rail.setItems(items.slice(1), 800);
		assert.deepEqual(released, ['0']);
		assert.deepEqual(reads, []);
		rail.setItems(items, 800);
		handle.click();
		assert.equal(document.activeElement?.textContent, '0');
		assert.equal(rail.element.querySelectorAll('[data-index-rail-id="0"]').length, 1);
	} finally {
		window.close();
	}
});

test('IndexRail overlay shows consecutive marks and dims only clipped ends', () => {
	const window = overlayWindow();
	try {
		const rail = new IndexRail<string>(window.document.body, {
			label: 'Pages', placement: 'overlay', getId: id => id, getLabel: id => id, onSelect: () => { },
		});
		const items = Array.from({ length: 100 }, (_, i) => String(i));
		rail.setItems(items, 800);
		const marks = rail.element.querySelectorAll<HTMLElement>('.ash-index-rail-marks > span');
		assert.equal(marks.length, 40);
		assert.ok(marks[0].classList.contains('active'));
		assert.equal(marks[1].style.opacity, '');
		assert.ok(Number(marks[39].style.opacity) < 1);
		rail.setActive('50');
		assert.ok(marks[20].classList.contains('active'));
		assert.ok(marks[0].style.opacity && marks[0].style.opacity === marks[39].style.opacity);
		rail.setActive('99');
		assert.ok(marks[39].classList.contains('active'));
		assert.equal(marks[38].style.opacity, '');
		rail.element.querySelector('summary')!.click();
		assert.equal(window.document.activeElement?.textContent, '99');
		const list = rail.element.querySelector('nav')!;
		assert.ok(list.querySelectorAll('.ash-list-row').length <= 7);
		assert.equal(list.querySelector('[data-index-rail-id="0"]'), null);
		window.document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
		assert.equal(window.document.activeElement?.textContent, '0');
		assert.equal(list.querySelector('[data-index-rail-id="99"]'), null);
		window.document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		assert.equal(window.document.activeElement?.textContent, '99');
		rail.dispose();
	} finally {
		window.close();
	}
});

test('IndexRail groups marks but keeps every data item reachable by keyboard', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		const { document } = window;
		const selected: string[] = [];
		const rail = new IndexRail<{ id: string; title: string; }>(document.body, {
			label: 'Sections', getId: item => item.id, getLabel: item => item.title,
			onSelect: id => selected.push(id),
		});
		const items = Array.from({ length: 30 }, (_, i) => ({ id: String(i), title: 'Section ' + i }));
		rail.setItems(items, 92);
		rail.setActive('16');
		const handle = rail.element.querySelector('summary')!;
		const marks = handle.querySelectorAll('span > span');
		assert.equal(marks.length, 8);
		assert.ok(marks[4].classList.contains('active'));
		handle.click();
		const rows = rail.element.querySelectorAll('nav > button');
		assert.equal(rows.length, 30);
		assert.equal(document.activeElement, rows[16]);
		assert.equal(rows[16].textContent, 'Section 16');
		rows[16].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		assert.equal(document.activeElement, rows[29]);
		rail.setItems([...items].reverse(), 400);
		assert.equal(document.activeElement, rows[29]);
		assert.equal(handle.querySelectorAll('span > span').length, 24);
		(rows[29] as HTMLButtonElement).click();
		assert.deepEqual(selected, ['29']);
		assert.equal(document.activeElement, handle);
		assert.equal(handle.closest('details')!.open, false);
		rail.setItems([], 400);
		assert.equal(rail.element.hidden, true);
		rail.dispose();
		assert.equal(document.body.childElementCount, 0);
	} finally {
		window.close();
	}
});

test('IndexRail keeps actions focused across data changes and releases each item on removal', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		const { document } = window;
		const reviewed: string[] = [];
		const released: string[] = [];
		const rail = new IndexRail<string>(document.body, {
			label: 'Requests', getId: id => id, onSelect: () => assert.fail('A secondary action must not select a request'),
			createItem: ({ id, button, action, store }) => {
				const element = document.createElement('div');
				const review = action(() => reviewed.push(id));
				element.append(button, review);
				store.add(toDisposable(() => released.push(id)));
				return {
					element,
					update(item, index) { button.textContent = item; review.textContent = String(index); },
				};
			},
		});
		rail.setItems(['one', 'two'], 200);
		const handle = rail.element.querySelector('summary')!;
		assert.equal(rail.element.querySelectorAll('nav button').length, 0);
		handle.click();
		const review = rail.element.querySelectorAll('nav button')[3] as HTMLButtonElement;
		review.focus();
		rail.setItems(['two', 'one'], 200);
		assert.equal(document.activeElement, review);
		assert.equal(review.textContent, '0');
		review.click();
		assert.deepEqual(reviewed, ['two']);
		assert.equal(document.activeElement, handle);
		rail.setItems(['one'], 200);
		assert.deepEqual(released, ['two']);
		rail.dispose();
		assert.deepEqual(released, ['two', 'one']);
	} finally {
		window.close();
	}
});

test('IndexRail ruler spaces close positions and opens only the matching group', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		const { document } = window;
		const selected: string[] = [];
		const rail = new IndexRail<string>(document.body, {
			label: 'Requests', placement: 'ruler', getId: id => id, getLabel: id => id,
			getPosition: () => 0, getMarkLabel: (id, count) => id + '/' + count,
			onSelect: id => selected.push(id),
		});
		rail.setItems(['one', 'two', 'three', 'four'], 48);
		rail.setActive('four');
		const marks = rail.element.querySelectorAll<HTMLButtonElement>('.ash-index-rail-mark');
		assert.deepEqual(Array.from(marks, mark => mark.style.top), ['12px', '36px']);
		assert.equal(marks[1].getAttribute('aria-current'), 'true');
		assert.equal(marks[1].getAttribute('aria-label'), 'three/2');
		marks[1].click();
		assert.deepEqual(Array.from(rail.element.querySelectorAll('nav button'), row => row.textContent), ['three', 'four']);
		assert.equal(document.activeElement?.textContent, 'four');
		document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		assert.equal(document.activeElement, marks[1]);
		marks[0].click();
		rail.element.querySelector('nav button')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
		assert.deepEqual(selected, ['one']);
		assert.equal(marks[0].getAttribute('aria-expanded'), 'false');
		rail.dispose();
	} finally {
		window.close();
	}
});

test('IndexRail shares one list between overlay and inline grid with selection following arrow navigation', () => {
	const window = overlayWindow();
	try {
		const { document } = window;
		const grid = document.querySelector('main')!;
		const events: string[] = [];
		const rail = new IndexRail<string>(document.body, {
			label: 'Pages', placement: 'overlay', ariaCurrent: 'page', selectOnNavigate: true,
			getId: id => id, getLabel: id => id,
			onSelect: (id, source) => { events.push(source + '/' + id); rail.setActive(id); },
		});
		rail.setItems(['one', 'two', 'three', 'four'], 300);
		rail.setActive('one');
		const list = rail.element.querySelector('nav')!;
		assert.equal(list.childElementCount, 0);
		const layout = { minimumColumnWidth: 100, getHeight: () => 30 };
		Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => 200 });
		rail.setInlineHost(grid, layout);
		const buttons = list.querySelectorAll('button');
		assert.equal(grid.firstElementChild, list);
		buttons[0].focus();
		buttons[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		assert.equal(document.activeElement, buttons[2]);
		assert.equal(buttons[0].tabIndex, -1);
		assert.equal(buttons[2].tabIndex, 0);
		assert.equal(buttons[2].getAttribute('aria-current'), 'page');
		rail.setInlineHost(undefined, layout);
		rail.element.querySelector('summary')!.click();
		assert.equal(rail.element.querySelector('nav'), list);
		const overlay = list.querySelectorAll('.ash-list-row > button');
		assert.equal(document.activeElement, overlay[2]);
		overlay[2].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		assert.equal(document.activeElement, overlay[3]);
		(overlay[3] as HTMLButtonElement).click();
		assert.deepEqual(events, ['navigate/three', 'navigate/four', 'activate/four']);
		rail.dispose();
	} finally {
		window.close();
	}
});


test('IndexRail measures cached thumbnail rows only while they are mounted', () => {
	const window = overlayWindow();
	try {
		const { document } = window;
		const measured = new Set<Element>();
		Object.defineProperty(window, 'ResizeObserver', {
			value: class {
				private readonly elements = new Set<Element>();
				observe(element: Element) {
					this.elements.add(element);
					if (element.hasAttribute('data-index-rail-id')) measured.add(element);
				}
				disconnect() { for (const element of this.elements) measured.delete(element); }
			}
		});
		using rail = new IndexRail<string>(document.body, {
			label: 'Slides', placement: 'overlay', selectOnNavigate: true, getId: id => id, getLabel: id => id, onSelect: () => { },
		});
		const host = document.querySelector('main')!;
		rail.setInlineHost(host);
		rail.setItems(Array.from({ length: 59 }, (_, index) => String(index)), 300);
		rail.setActive('0');
		const first = host.querySelector('[data-index-rail-id="0"]')!;
		assert.ok(measured.has(first));
		rail.setActive('58');
		assert.equal(first.isConnected, false);
		assert.equal(measured.has(first), false);
		assert.ok([...measured].every(element => host.contains(element)));
		rail.setActive('0');
		assert.equal(first.isConnected, true);
		assert.ok(measured.has(first));
	} finally { window.close(); }
});

test('IndexRail uses one row per item until a grid layout is requested in the same host', () => {
	const window = overlayWindow();
	try {
		const { document } = window;
		const host = document.querySelector('main')!;
		Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => 200 });
		using rail = new IndexRail<string>(document.body, {
			label: 'Pages', placement: 'overlay', getId: id => id, getLabel: id => id, onSelect: () => { },
		});
		rail.setInlineHost(host);
		assert.equal(host.querySelector('.ash-list-row'), null);
		rail.setItems(['a', 'b', 'c', 'd'], 300);
		rail.setActive('b');
		const rows = () => Array.from(host.querySelectorAll('.ash-list-row'), row => row.textContent);
		assert.deepEqual(rows(), ['a', 'b', 'c', 'd']);
		assert.equal(host.querySelector('.ash-grid-list'), null);
		host.querySelector<HTMLButtonElement>('[aria-current]')!.focus();
		rail.setInlineHost(host, { minimumColumnWidth: 100, getHeight: () => 30 });
		assert.deepEqual(rows(), ['ab', 'cd']);
		assert.equal(document.activeElement?.textContent, 'b');
		rail.setInlineHost(host);
		assert.deepEqual(rows(), ['a', 'b', 'c', 'd']);
		assert.equal(document.activeElement?.textContent, 'b');
	} finally { window.close(); }
});
