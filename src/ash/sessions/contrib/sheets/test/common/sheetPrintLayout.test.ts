import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CellFormat } from '../../common/sheetFormats.js';
import { sheetPrintLayout } from '../../common/sheetPrintLayout.js';
import { WorkbookModel } from '../../common/workbookModel.js';

function workbook(rows: string[][]) {
	return new WorkbookModel('print', 'sheet', rows, undefined, () => { });
}

test('Print layout trims trailing empty rows, includes spill results and respects manual sizes', () => {
	const book = workbook([['=SPLIT("a-b-c","-")'], [''], [''], ['']]);
	book.sheet.widths[1] = 212;
	book.sheet.heights = { 0: 42 };
	book.sheet.formats.A2 = CellFormat.BorderBottom;
	const before = JSON.stringify(book.content);
	const layout = sheetPrintLayout(book.sheet, book.calculation, new Map([[0, 89], [1, 72]]));
	assert.deepEqual(layout.x, [0, 104, 316, 420]);
	assert.deepEqual(layout.y, [0, 42, 114]);
	assert.equal(layout.count, 1);
	assert.ok(layout.paperWidth < layout.paperHeight);
	assert.equal(JSON.stringify(book.content), before);
});

test('Print layout moves an entire merged range to the next page without dropping a row', () => {
	const book = workbook(Array.from({ length: 60 }, (_, i) => [String(i), '']));
	book.sheet.merges = [{ left: 0, right: 1, top: 34, bottom: 38 }];
	const layout = sheetPrintLayout(book.sheet, book.calculation, new Map());
	assert.equal(layout.count, 2);
	assert.equal(layout.page(0).rows.limit, 34);
	assert.equal(layout.page(1).rows.first, 34);
	assert.equal(layout.page(1).rows.limit, 60);
	assert.equal(layout.page(1).cols.limit, 2);
});

test('Print layout keeps view order and source heights without exposing filtered records or charts', () => {
	const book = workbook([['Header'], ['Hidden'], ['Visible']]);
	book.sheet.heights = { 1: 400, 2: 64 };
	book.sheet.charts = [{ type: 'bar', range: { top: 0, bottom: 2, left: 0, right: 0 }, title: 'Totals', x: 1500, y: 0, width: 400, height: 260 }];
	const layout = sheetPrintLayout(book.sheet, book.calculation, new Map(), [2, 0]);
	assert.deepEqual(layout.y, [0, 64, 92]);
	assert.deepEqual(layout.charts, []);
	assert.equal(layout.count, 1);
	const empty = sheetPrintLayout(book.sheet, book.calculation, new Map(), []);
	assert.equal(empty.page(0).rows.limit, 0);
	assert.equal(empty.count, 1);
});

test('Print layout uses landscape for wide sheets and keeps an overlapping chart and merge together', () => {
	const book = workbook([Array.from({ length: 20 }, (_, i) => String(i))]);
	const range = { top: 0, bottom: 0, left: 10, right: 12 };
	book.sheet.merges = [range];
	book.sheet.charts = [{ type: 'bar', range, title: 'Totals', x: 1220, y: 0, width: 420, height: 260 }];
	const layout = sheetPrintLayout(book.sheet, book.calculation, new Map());
	assert.ok(layout.paperWidth > layout.paperHeight);
	assert.equal(layout.count, 2);
	assert.equal(layout.page(0).cols.limit, 10);
	assert.equal(layout.page(1).cols.first, 10);
	assert.equal(layout.page(1).cols.limit, 20);
	assert.equal(layout.page(1).rows.end, 260);
});

test('Print layout fits an oversized merge on one page and bounds the visible cells on a long sheet', () => {
	const book = workbook(Array.from({ length: 5000 }, (_, i) => [String(i)]));
	book.sheet.merges = [{ top: 0, bottom: 59, left: 0, right: 0 }];
	const layout = sheetPrintLayout(book.sheet, book.calculation, new Map());
	const first = layout.page(0);
	assert.equal(first.rows.limit, 60);
	assert.ok(first.zoom < 1);
	assert.ok(first.rows.end * first.zoom <= layout.paperHeight - 2 * layout.margin);
	assert.equal(layout.page(1).rows.first, 60);
	assert.equal(layout.page(layout.count - 1).rows.limit, 5000);
});
