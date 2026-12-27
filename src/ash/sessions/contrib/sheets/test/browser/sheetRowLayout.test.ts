import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { GridColumnLayout, GridVirtualizer } from '../../../../../base/common/virtualizer.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { SheetRowLayout } from '../../browser/sheetRowLayout.js';
import { SheetMerges } from '../../common/sheetRanges.js';
import { columnWidth, rowHeight } from '../../common/worksheet.js';

function fixture() {
	const dom = new JSDOM('<!doctype html><body><div><div></div></div></body>');
	const viewport = dom.window.document.querySelector('div')!;
	const host = viewport.querySelector('div')!;
	let range = { start: 0, end: 0 };
	let extra: Iterable<number> | undefined;
	const removed: string[] = [];
	const configurationService = new InMemoryConfigurationService();
	const list: WorkbenchList<number> = new WorkbenchList<number>('SheetRows', host, {
		configurationService,
		supportDynamicHeights: true, viewport, getHeight: () => rowHeight.default,
		getRenderRange: () => ({ ...range, additionalRows: extra }),
		renderRow: index => list.row(index) ?? Object.assign(host.ownerDocument.createElement('button'), { textContent: String(index + 1) }),
		disposeItem: id => removed.push(id),
	});
	return {
		list, host, removed, layout: new SheetRowLayout(list),
		render(rows: typeof range, additionalRows?: Iterable<number>) { range = rows; extra = additionalRows; list.layout(120); },
		[Symbol.dispose]() { list.dispose(); configurationService.dispose(); dom.window.close(); }
	};
}

test('A fixed row keeps tracking its content and restores the latest measurement', () => {
	using view = fixture();
	const { list, layout } = view;
	const heights = { 10000: 40, 1: 28 };
	layout.setHeights(heights);
	assert.equal(layout.minimumCount, 10001);
	layout.resize(layout.minimumCount);
	layout.measure(1, 1, 0, 60);
	layout.reflow();
	assert.equal(layout.height(1), 28);
	assert.equal(layout.height(10000), 40);
	layout.measure(1, 1, 0, 87);
	layout.previewHeight(1, undefined);
	layout.reflow();
	assert.equal(layout.height(1), 87);
	assert.equal(layout.offset(2), 115);
	assert.equal(list.indexAt(115), 2);
	assert.equal(layout.height(10000), 40);
	assert.deepEqual(heights, { 1: 28, 10000: 40 });
	layout.setHeights(undefined);
	layout.reflow();
	assert.equal(layout.previewHeight(1, undefined), false);
	layout.previewHeight(1, 105);
	layout.reflow();
	layout.previewHeight(1, 87);
	layout.reflow();
	assert.equal(layout.manualHeight(1), undefined);
	layout.measure(1, 1, 0, 28);
	layout.reflow();
	assert.equal(layout.height(1), 28);
});

test('A merged cell uses the remaining height after preceding manual rows', () => {
	using view = fixture();
	const { layout } = view;
	layout.resize(3);
	layout.measure(0, 1, 0, 54);
	layout.reflow();
	assert.equal(layout.height(0, 1), 56);
	layout.setHeights({ 0: 18 });
	layout.reflow();
	assert.equal(layout.height(1), 36);
	layout.setHeights({ 0: 18, 1: 25 });
	layout.reflow();
	assert.equal(layout.height(0, 1), 43);
	layout.previewHeight(1, undefined);
	layout.reflow();
	assert.equal(layout.height(0, 1), 54);
	assert.equal(layout.height(2), 28);
});

test('Growing and shrinking a sheet preserves dependent row heights in the list', () => {
	using view = fixture();
	const { list, layout } = view;
	layout.setHeights({ 0: 18 });
	layout.measure(0, 1, 0, 80);
	for (const count of [3, 100_000, 2]) {
		layout.resize(count);
		layout.reflow();
		assert.equal(list.items.at(-1), count - 1);
		assert.equal(list.geometry.count, count);
		assert.equal(list.getElementHeight(1), 62);
		assert.equal(list.contentHeight, 80 + (count - 2) * rowHeight.default);
	}
});

test('A first render near the bottom of a tall merge mounts the owner without the intervening rows', () => {
	using view = fixture();
	const { list, layout, host } = view;
	layout.resize(1000);
	const merges = new SheetMerges([{ top: 1, bottom: 999, left: 1, right: 3 }], 26);
	const columns = new GridColumnLayout();
	columns.setColumns(26, columnWidth.default);
	const grid = new GridVirtualizer(columns);
	const window = grid.visible(list.geometry, {
		left: 0, top: layout.offset(979), width: 5 * columnWidth.default, height: 4 * rowHeight.default,
	}, { rows: 1 });
	const cells = grid.cells(window, (row, column) => merges.at(row, column));
	const { removed } = view;
	const render = (additionalRows?: Iterable<number>) => view.render(window.rows, additionalRows);
	render(cells.keys());
	assert.deepEqual(Array.from(host.querySelectorAll('button'), row => row.textContent), ['2', '979', '980', '981', '982', '983', '984', '985']);
	assert.equal(list.row(1)?.nextElementSibling?.getAttribute('aria-hidden'), 'true');
	assert.equal(list.row(200), undefined);
	render();
	assert.deepEqual(removed, ['1']);
	assert.equal(list.row(1), undefined);
});
