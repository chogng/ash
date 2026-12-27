import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { Table } from '../../../../browser/ui/table/tableWidget.js';
import type { ITableRenderer } from '../../../../browser/ui/table/table.js';
import { Emitter } from '../../../../common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('Table list integration', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createTable(document: Document, renderer: ITableRenderer<string, HTMLElement>) {
		const table = new Table<string>('Records', document.body, { headerRowHeight: 24, getHeight: () => 25 },
			['name', 'action'].map(label => ({ label, weight: 1, templateId: renderer.templateId, project: (id: string) => label + '-' + id })),
			[renderer], { identityProvider: { getId: id => id }, accessibilityProvider: { getAriaLabel: id => 'Record ' + id } });
		const viewport = table.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		Object.defineProperties(viewport, {
			clientWidth: { value: 420 }, clientHeight: { value: 200 }, scrollHeight: { get: () => table.length * 25 },
		});
		table.layout(224, 420);
		return table;
	}

	test('keeps cell focus separate from selection across virtual page jumps and reorder', () => {
		const { window } = new JSDOM('<!doctype html><body></body>');
		try {
			const { document } = window;
			using table = createTable(document, {
				templateId: 'text', renderTemplate: cell => cell,
				renderElement: (value, _, cell) => { cell.textContent = value; }, disposeTemplate() { },
			});
			const items = Array.from({ length: 160 }, (_, i) => String(i));
			table.splice(0, 0, items);
			const body = table.domNode.querySelector('[role="rowgroup"]')!;
			assert.ok(body.querySelectorAll('[role="row"]').length < items.length);
			assert.equal(body.querySelectorAll('[role="listbox"], [role="option"]').length, 0);
			const keys = (key: string) => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
			const selection: string[] = [];
			using change = table.onDidChangeSelection(event => selection.push(...event.elements));
			table.setSelection([0]);
			table.domFocus();
			keys('ArrowRight');
			keys('ArrowRight');
			keys('ArrowDown');
			assert.equal(document.activeElement?.textContent, 'action-1');
			keys('End');
			assert.equal(document.activeElement?.textContent, 'action-159');
			assert.deepEqual(table.getFocus(), [159]);
			assert.deepEqual(table.getSelection(), [0]);
			assert.deepEqual(selection, ['0']);
			table.splice(0, items.length, items.reverse());
			assert.deepEqual(table.getFocus(), [0]);
			assert.deepEqual(table.getSelection(), [159]);
			assert.equal(document.activeElement?.textContent, 'action-159');
			assert.equal(body.querySelectorAll('[role="row"][tabindex="0"]').length, 1);
			assert.equal(body.hasAttribute('aria-activedescendant'), false);
			keys('ArrowLeft');
			keys('Enter');
			assert.equal(document.activeElement?.textContent, 'name-159');
			assert.deepEqual(table.getSelection(), [0]);
			assert.deepEqual(selection, ['0', '159']);
			table.splice(0, 1);
			assert.deepEqual(table.getSelection(), []);
			assert.equal(document.activeElement?.textContent, 'name-158');
			table.splice(0, table.length);
			assert.deepEqual(table.getFocus(), []);
			assert.equal(document.activeElement, table.domNode);
		} finally { window.close(); }
	});

	test('keeps input and button events local and restores control focus when the record moves', () => {
		const { window } = new JSDOM('<!doctype html><body></body>');
		try {
			const { document } = window;
			using table = createTable(document, {
				templateId: 'control',
				renderTemplate: cell => cell.appendChild(document.createElement(cell.getAttribute('aria-colindex') === '1' ? 'input' : 'button')),
				renderElement: (value, _, control) => { control.setAttribute('aria-label', value); }, disposeTemplate() { },
			});
			table.splice(0, 0, ['a', 'b']);
			table.setSelection([0]);
			for (const selector of ['input', 'button']) {
				const target = table.domNode.querySelectorAll<HTMLElement>(selector)[1]!;
				target.focus();
				assert.equal(target.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true })), true);
				target.click();
				for (const key of ['ArrowLeft', 'Home', 'Enter', ' ']) {
					assert.equal(target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })), true);
				}
				assert.equal(document.activeElement, target);
				assert.deepEqual(table.getFocus(), [1]);
				assert.deepEqual(table.getSelection(), [0]);
			}
			table.splice(0, 2, ['b', 'a']);
			assert.equal(document.activeElement?.getAttribute('aria-label'), 'action-b');
			assert.deepEqual(table.getSelection(), [1]);
		} finally { window.close(); }
	});

	test('virtualizes columns, pins the active editor and restores it across virtual row jumps', () => {
		const { window } = new JSDOM('<!doctype html><body></body>');
		try {
			const { document } = window;
			const bound = new Map<HTMLElement, string>();
			const templates = new Set<HTMLElement>();
			let projections = 0;
			const renderer: ITableRenderer<string, HTMLInputElement> = {
				templateId: 'edit',
				renderTemplate(cell) {
					const input = cell.appendChild(document.createElement('input'));
					templates.add(input);
					return input;
				},
				renderElement(value, _, input, details) {
					assert.equal(details?.height, 25);
					assert.ok(!bound.has(input));
					bound.set(input, value);
					input.value = value;
				},
				disposeElement(value, _, input) {
					assert.equal(bound.get(input), value);
					bound.delete(input);
				},
				disposeTemplate(input) {
					assert.ok(!bound.has(input));
					assert.ok(templates.delete(input));
				},
			};
			const columns = Array.from({ length: 32 }, (_, i) => ({
				label: String(i), weight: 1, minimumWidth: 80, maximumWidth: 80, templateId: renderer.templateId,
				project(row: string) { projections++; return row + '-' + i; },
			}));
			{
				using table = new Table<string>('Wide', document.body, { headerRowHeight: 24, getHeight: () => 25 },
					columns, [renderer], { identityProvider: { getId: row => row } });
				const root = table.domNode;
				Object.defineProperties(root.querySelector('.ash-scrollbar-viewport')!, {
					clientWidth: { value: 2560 }, clientHeight: { value: 200 }, scrollHeight: { get: () => table.length * 25 },
				});
				table.layout(224, 215);
				const rows = Array.from({ length: 160 }, (_, i) => String(i));
				table.splice(0, 0, rows);
				table.setSelection([0]);
				const scroll = (left: number) => {
					root.scrollLeft = left;
					root.dispatchEvent(new window.Event('scroll'));
				};
				const keys = (key: string) => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
				const row = root.querySelector('.ash-table-row')!;
				const mounted = () => [...row.querySelectorAll('[role="gridcell"]')].map(cell => Number(cell.getAttribute('aria-colindex')));
				const count = root.querySelectorAll('.ash-table-row').length;
				assert.deepEqual(mounted(), [1, 2, 3, 4]);
				assert.equal(projections, count * 4);
				const editor = row.querySelector('input')!;
				editor.focus();
				editor.value = 'draft';
				scroll(8);
				assert.equal(projections, count * 4);
				scroll(85);
				assert.equal(projections, count * 5);
				scroll(1605);
				assert.deepEqual(mounted(), [1, 20, 21, 22, 23, 24]);
				assert.equal(templates.size, count * 5 + 1);
				assert.equal(document.activeElement, editor);
				assert.equal(editor.value, 'draft');
				const cell = row.querySelector<HTMLElement>('[aria-colindex="21"]')!;
				assert.equal(cell.style.left, '1600px');
				assert.equal(cell.style.width, '80px');
				cell.focus();
				assert.ok(!editor.isConnected);
				assert.deepEqual(mounted(), [20, 21, 22, 23, 24]);
				for (let i = 0; i < 11; i++) keys('ArrowRight');
				assert.equal(root.scrollLeft, 2560 - 215);
				assert.equal(document.activeElement?.getAttribute('aria-colindex'), '32');
				keys('End');
				const last = document.activeElement!.querySelector('input')!;
				assert.equal(last.value, '159-31');
				last.focus();
				scroll(0);
				assert.equal(document.activeElement, last);
				table.splice(0, rows.length, rows.reverse());
				assert.equal((document.activeElement as HTMLInputElement).value, '159-31');
				assert.equal(root.scrollLeft, 2560 - 215);
				assert.deepEqual(table.getFocus(), [0]);
				assert.deepEqual(table.getSelection(), [159]);
				table.rerender();
				assert.equal((document.activeElement as HTMLInputElement).value, '159-31');
				document.activeElement!.closest<HTMLElement>('[role="gridcell"]')!.focus();
				for (let i = 0; i < 31; i++) keys('ArrowLeft');
				assert.equal(root.scrollLeft, 0);
				assert.equal(document.activeElement?.getAttribute('aria-colindex'), '1');
				assert.deepEqual([...document.activeElement!.parentElement!.children].map(cell => cell.getAttribute('aria-colindex')), ['1', '2', '3', '4']);
			}
			assert.equal(bound.size, 0);
			assert.equal(templates.size, 0);
		} finally { window.close(); }
	});

	test('shares one bounded column window across headers, sashes and cells in a wide table', () => {
		const { window } = new JSDOM('<!doctype html><body></body>');
		try {
			let measurements = 0;
			const columns = Array.from({ length: 10_000 }, (_, index) => ({
				label: 'Column ' + index, weight: 1, templateId: 'text',
				get minimumWidth() { measurements++; return 100; },
				project: () => index,
			}));
			const renderer: ITableRenderer<number, HTMLElement> = {
				templateId: 'text', renderTemplate: cell => cell,
				renderElement(value, _, cell) { cell.textContent = String(value); },
				disposeTemplate() { },
			};
			using table = new Table<string>('Wide', window.document.body, { headerRowHeight: 24, getHeight: () => 25 }, columns, [renderer]);
			const root = table.domNode;
			assert.equal(root.querySelectorAll('.ash-split-view-pane, .ash-sash').length, 0);
			Object.defineProperties(root.querySelector('.ash-scrollbar-viewport')!, { clientWidth: { value: 1_000_000 }, clientHeight: { value: 200 } });
			table.layout(224, 780);
			table.splice(0, 0, ['row']);
			assert.ok(measurements < columns.length * 20);
			const check = (left: number, first: number, last: number) => {
				measurements = 0;
				root.scrollLeft = left;
				root.dispatchEvent(new window.Event('scroll'));
				const indexes = Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
				const nodes = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
				const headers = nodes('[role="columnheader"]');
				assert.deepEqual(headers.map(header => Number(header.getAttribute('aria-colindex'))), indexes.map(i => i + 1));
				assert.deepEqual(headers.map(header => header.textContent), indexes.map(i => 'Column ' + i));
				assert.deepEqual(nodes('[role="gridcell"]').map(cell => Number(cell.textContent)), indexes);
				assert.deepEqual(nodes('.ash-split-view-pane').map(pane => pane.style.left), indexes.map(i => (i * 100) + 'px'));
				assert.deepEqual(nodes('.ash-sash').map(sash => sash.style.left), indexes.filter(i => i < columns.length - 1).map(i => ((i + 1) * 100) + 'px'));
				assert.ok(measurements < 100, 'scrolling should only read constraints for newly mounted handles');
			};
			check(0, 0, 8);
			const retained = root.querySelectorAll('[role="columnheader"]')[4];
			check(205, 1, 10);
			assert.equal(root.querySelectorAll('[role="columnheader"]')[3], retained);
			check(500_000, 4999, 5008);
			check(999_220, 9991, 9999);
			check(0, 0, 8);
			assert.equal(root.getAttribute('aria-colcount'), '10000');
		} finally { window.close(); }
	});

	test('uses live SplitView constraints and rolls back failed horizontal mounts', () => {
		const { window } = new JSDOM('<!doctype html><body></body>');
		try {
			using changed = new Emitter<void>();
			let firstWidth = 80;
			let fail = true;
			const released: number[] = [];
			const columns = Array.from({ length: 6 }, (_, index) => ({
				label: String(index), weight: 1, templateId: 'text',
				get minimumWidth() { return index === 0 ? firstWidth : 80; },
				get maximumWidth() { return this.minimumWidth; },
				onDidChangeWidthConstraints: index === 0 ? changed.event : undefined,
				project: () => index,
			}));
			const renderer: ITableRenderer<number, HTMLElement> = {
				templateId: 'text', renderTemplate: cell => cell,
				renderElement(value, _, cell) {
					if (fail && value === 4) throw new Error('failed horizontal render');
					cell.textContent = String(value);
				},
				disposeElement(value) { released.push(value); },
				disposeTemplate() { },
			};
			using table = new Table<string>('Constraints', window.document.body, { headerRowHeight: 24, getHeight: () => 25 }, columns, [renderer]);
			const root = table.domNode;
			Object.defineProperties(root.querySelector('.ash-scrollbar-viewport')!, { clientWidth: { value: 480 }, clientHeight: { value: 200 } });
			table.layout(224, 0);
			table.splice(0, 0, ['a']);
			assert.equal(root.querySelectorAll('[role="gridcell"]').length, 0);
			table.layout(224, 130);
			const second = root.querySelector<HTMLElement>('[role="gridcell"][aria-colindex="2"]')!;
			second.focus();
			assert.throws(() => table.layout(224, 335), /failed horizontal render/);
			assert.deepEqual(released, [3, 4]);
			assert.equal(root.querySelectorAll('[role="gridcell"]').length, 3);
			fail = false;
			table.layout(224, 335);
			assert.equal(root.querySelectorAll('[role="gridcell"]').length, 6);
			firstWidth = 163.5;
			changed.fire();
			assert.equal(second.style.left, '163.5px');
			assert.equal(root.querySelector<HTMLElement>('.ash-table-body')!.style.width, '563.5px');
			assert.equal(root.querySelectorAll('[role="gridcell"]').length, 5);
			assert.equal(window.document.activeElement, second);
			firstWidth = 80;
			changed.fire();
			assert.equal(second.style.left, '80px');
			assert.equal(root.querySelector<HTMLElement>('.ash-table-body')!.style.width, '480px');
		} finally { window.close(); }
	});

	test('recycles cell templates and releases each projected value before rebinding', () => {
		const { window } = new JSDOM('<!doctype html><body></body>');
		try {
			const bound = new Map<HTMLElement, string>();
			let created = 0;
			let disposed = 0;
			{
				using table = createTable(window.document, {
					templateId: 'label',
					renderTemplate(cell) { created++; return cell; },
					renderElement(value, _, cell, details) {
						assert.equal(details?.height, 25);
						assert.equal(bound.has(cell), false);
						bound.set(cell, value);
					},
					disposeElement(value, _, cell) {
						assert.equal(bound.get(cell), value);
						bound.delete(cell);
					},
					disposeTemplate(cell) { assert.equal(bound.has(cell), false); disposed++; },
				});
				table.splice(0, 0, ['a', 'b']);
				table.rerender();
				table.splice(0, 2, ['c', 'd']);
				assert.equal(created, 4);
				assert.equal(disposed, 0);
				assert.deepEqual([...bound.values()].sort(), ['action-c', 'action-d', 'name-c', 'name-d']);
			}
			assert.equal(bound.size, 0);
			assert.equal(disposed, created);
		} finally { window.close(); }
	});

	test('cleans up partial templates and only releases cells that started rendering', () => {
		const { window } = new JSDOM('<!doctype html><body></body>');
		try {
			const released: string[] = [];
			let failTemplate = true;
			using table = createTable(window.document, {
				templateId: 'label',
				renderTemplate(cell) {
					if (failTemplate && cell.getAttribute('aria-colindex') === '2') throw new Error('second template failed');
					return cell;
				},
				renderElement(value) { if (value === 'name-b') throw new Error('first value failed'); },
				disposeElement(value) { released.push(value); },
				disposeTemplate(cell) { released.push('template-' + cell.getAttribute('aria-colindex')); },
			});
			assert.throws(() => table.splice(0, 0, ['a']), /second template failed/);
			failTemplate = false;
			assert.throws(() => table.splice(0, 1, ['b']), /first value failed/);
			assert.deepEqual(released, ['template-1', 'name-b']);
			table.splice(0, 1, ['c']);
			assert.equal(table.domNode.querySelector('[aria-rowindex="2"]')?.getAttribute('aria-label'), 'Record c');
		} finally { window.close(); }
	});
});
