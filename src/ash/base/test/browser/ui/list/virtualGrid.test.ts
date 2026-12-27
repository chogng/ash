import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { RangeMap } from '../../../../browser/ui/list/rangeMap.js';
import { GridColumnLayout, VirtualGrid } from '../../../../browser/ui/list/virtualGrid.js';

suite('VirtualGrid', () => {
	function createGrid() {
		const rows = new RangeMap();
		rows.splice(0, 0, [20, 30, 50, 20, 30, 40].map(size => ({ size })));
		const columnLayout = new GridColumnLayout();
		const grid = new VirtualGrid(columnLayout);
		columnLayout.setColumns(100_000, 100);
		columnLayout.setColumnWidth(3, 60);
		columnLayout.setColumnWidth(1, 150);
		return { grid, rows, columnLayout };
	}

	test('uses measured row heights, sparse column widths and separate buffers', () => {
		const { grid, rows, columnLayout } = createGrid();
		assert.equal(grid.width, 10_000_010);
		assert.equal(columnLayout.columnOffset(4), 410);
		assert.equal(grid.columnAt(249), 1);
		assert.equal(grid.columnAt(250), 2);
		const viewport = { left: 251, top: 55, width: 110, height: 53 };
		assert.deepEqual(grid.visible(rows, viewport), { rows: { start: 2, end: 4 }, columns: { start: 2, end: 4 } });
		assert.deepEqual(grid.visible(rows, viewport, { rows: 1, trailingWidth: 100 }), {
			rows: { start: 1, end: 5 }, columns: { start: 2, end: 5 },
		});
		columnLayout.setColumnWidth(1, 100);
		assert.equal(grid.columnAt(201), 2);
		assert.equal(columnLayout.columnOffset(4), 360);
		rows.remeasure(() => 30);
		assert.deepEqual(grid.visible(rows, viewport).rows, { start: 1, end: 4 });
		assert.deepEqual(grid.visible(rows, { ...viewport, left: 9_999_950, top: 179 }, { rows: 2, columns: 1 }), {
			rows: { start: 3, end: 6 }, columns: { start: 99_998, end: 100_000 },
		});
	});

	test('reads live column bounds from an external layout without scanning every column', () => {
		let firstWidth = 50.5;
		let lookups = 0;
		const grid = new VirtualGrid({
			columnCount: 100_000,
			columnWidth: index => index ? 80 : firstWidth,
			columnOffset: index => {
				lookups++;
				assert.ok(index >= 0 && index < 100_000);
				return index ? firstWidth + (index - 1) * 80 : 0;
			},
		});
		assert.deepEqual(grid.visibleColumns(50.5, 159, 1), { start: 0, end: 4 });
		assert.deepEqual(grid.visibleColumns(0, 0, 2), { start: 0, end: 0 });
		assert.equal(grid.revealColumn(0, 200, 99_999), grid.width - 200);
		firstWidth = 95.25;
		assert.deepEqual(grid.visibleColumns(50.5, 159), { start: 0, end: 3 });
		assert.equal(grid.revealColumn(500, 200, 1), 95.25);
		assert.ok(lookups < 100);
	});

	test('maps a partially visible span to one offscreen anchor and keeps visible row headers', () => {
		const { grid, rows } = createGrid();
		const range = grid.visible(rows, { left: 260, top: 56, width: 132, height: 70 });
		const cells = grid.cells(range, (r, c) => r < 4 && c < 4 ? { top: 1, left: 1 } : undefined);
		assert.deepEqual(cells, new Map([
			[1, new Set([1])], [2, new Set<number>()], [3, new Set<number>()], [4, new Set([2, 3])],
		]));
	});

	test('reveals spans on both axes and aligns oversized cells to the leading edge', () => {
		const { grid, rows } = createGrid();
		const viewport = { left: 10, top: 10, width: 200, height: 90 };
		assert.deepEqual(grid.reveal(rows, viewport, 2, 2, 3, 3), { left: 210, top: 30 });
		assert.deepEqual(grid.reveal(rows, viewport, 0, 0), { left: 0, top: 0 });
		assert.deepEqual(grid.reveal(rows, viewport, 1, 1, 5, 4), { left: 100, top: 20 });
		assert.deepEqual(grid.reveal(rows, { ...viewport, left: 100, top: 20 }, 1, 1), { left: 100, top: 20 });
	});

	test('fits equal columns across breakpoints, including a narrow or hidden viewport', () => {
		const { grid, rows, columnLayout } = createGrid();
		columnLayout.fitColumns(430, 100, 10);
		assert.equal(columnLayout.columnCount, 4);
		assert.equal(columnLayout.columnWidth(1), 100);
		assert.equal(columnLayout.columnOffset(3), 330);
		assert.equal(grid.width, 430);
		columnLayout.fitColumns(429, 100, 10);
		assert.equal(columnLayout.columnCount, 3);
		columnLayout.fitColumns(75, 100, 10);
		assert.equal(columnLayout.columnCount, 1);
		assert.equal(grid.width, 75);
		assert.deepEqual(grid.visible(rows, { top: 0, left: 0, width: 0, height: 25 }, { trailingWidth: 100 }), {
			rows: { start: 0, end: 0 }, columns: { start: 0, end: 0 },
		});
	});
});
