import assert from 'node:assert/strict';
import { test } from 'mocha';
import { filterRows, isFilterView, type SheetFilterView } from '../../common/sheetConditions.js';
import { WorkbookModel } from '../../common/workbookModel.js';

test('Sheet filter views use calculated values and leave workbook, formulas, revision and CSV intact', () => {
	const book = new WorkbookModel('orders', 'sheet', [
		['Name', 'Cost', 'Total'], ['One', '20', '=B2*2'], ['Two', '30', '=B3*2'],
		['Three', '10', '=B4*2'], ['Other', '50', '=B5+B4'],
	], undefined, () => assert.fail('The workbook must not change'));
	const view: SheetFilterView = {
		name: 'Orders', header: true, filters: [
			{ column: 0, condition: 'startsWith', value: 'o' },
			{ column: 2, condition: 'between', value: '40', upper: '65' },
		], sort: { column: 2, descending: true }
	};
	const before = structuredClone(book.serializeContent());
	const csv = book.exportText();
	const version = book.version.get();
	for (const row of book.rows) Object.freeze(row);
	Object.freeze(book.rows);
	assert.deepEqual(filterRows(book, view), [0, 4, 1]);
	assert.deepEqual(filterRows(book, { ...view, filters: [] }), [0, 2, 4, 1, 3]);
	assert.deepEqual(filterRows(book, { ...view, sort: undefined }), [0, 1, 4]);
	assert.deepEqual(filterRows(book, { ...view, query: 'OTHer' }), [0, 4]);
	assert.deepEqual(filterRows(book, { ...view, query: '40' }), [0, 1]);
	assert.deepEqual(book.serializeContent(), before);
	assert.equal(book.exportText(), csv);
	assert.equal(book.version.get(), version);
});

test('Sorting is stable, compares numbers and percentages, and keeps blanks last in both directions', () => {
	const book = new WorkbookModel('items', 'sheet', [['20'], ['2'], [''], ['-5'], ['200%'], ['Order 10'], ['Order 2']], undefined, () => assert.fail('The workbook must not change'));
	const view = { name: '', header: false, filters: [] };
	assert.deepEqual(filterRows(book, { ...view, sort: { column: 0, descending: false } }), [3, 1, 4, 0, 6, 5, 2]);
	assert.deepEqual(filterRows(book, { ...view, sort: { column: 0, descending: true } }), [5, 6, 0, 1, 4, 3, 2]);
	assert.deepEqual(filterRows(book, { ...view, filters: [{ column: 0, condition: 'duplicate' }] }), [1, 4]);
	assert.deepEqual(filterRows(book, { ...view, filters: [{ column: 0, condition: 'blank' }] }), [2]);
	assert.deepEqual(filterRows(book, { ...view, filters: [{ column: 0, condition: 'greater', value: '20' }] }), []);
	assert.deepEqual(filterRows(book, { ...view, header: true, filters: [{ column: 0, condition: 'maximum' }] }), [0, 1, 4]);
});

test('Covered values in merged cells stay hidden while formulas still use the original addresses', () => {
	const book = new WorkbookModel('items', 'sheet', [['Name', 'Amount', 'Total'], ['Merged', '900', '=B2+1'], ['Other', '2', '=B3+1']], undefined, () => assert.fail('The workbook must not change'));
	book.sheet.merges = [{ top: 1, left: 0, bottom: 1, right: 1 }];
	const view = { name: '', header: true, filters: [] };
	assert.deepEqual(filterRows(book, { ...view, filters: [{ column: 1, condition: 'blank' }] }), [0, 1]);
	assert.deepEqual(filterRows(book, { ...view, filters: [{ column: 2, condition: 'greater', value: '100' }] }), [0, 1]);
	assert.equal(book.rows[1][1], '900');
});

test('Invalid workspace filter entries are ignored', () => {
	const valid = { name: 'Views', filters: [{ column: 0, condition: 'notBlank' }], header: true };
	assert.ok(isFilterView(valid));
	for (const invalid of [null, {}, { ...valid, name: '' }, { ...valid, sort: { column: -1, descending: false } },
		{ ...valid, filters: [null] }, { ...valid, filters: [{ column: 0, condition: 'unknown' }] },
		{ ...valid, filters: [{ column: 1, condition: 'greater', value: 'bad' }] }]) {
		assert.equal(isFilterView(invalid), false);
	}
});

test('Column filters and localized sort preserve row identity across queries and multiple predicates', () => {
	const book = new WorkbookModel('items', 'sheet', [
		['Label', 'Price'], ['item 10', '25%'], ['item 2', '0.25'], ['Item 2', '0.25'],
		['item 1', '30%'], ['other', '3e-1'], ['item 3', '2'], ['', '0.25'],
	], undefined, () => assert.fail('The workbook must not change'));
	const view: SheetFilterView = {
		name: 'View', header: true, query: 'ITEM', filters: [
			{ column: 1, condition: 'duplicate' },
			{ column: 1, condition: 'between', value: '25%', upper: '30%' },
			{ column: 0, condition: 'notBlank' },
		], sort: { column: 0, descending: false },
	};
	assert.deepEqual(filterRows(book, view), [0, 4, 2, 3, 1]);
	assert.deepEqual(filterRows(book, { ...view, sort: { column: 0, descending: true } }), [0, 1, 2, 3, 4]);
	assert.deepEqual(filterRows(book, { ...view, filters: [{ column: 1, condition: 'minimum' }] }), [0, 2, 3, 1]);
	assert.deepEqual(filterRows(book, { ...view, filters: [{ column: 1, condition: 'maximum' }] }), [0, 6]);
});

test('Displayed column packets preserve separators and non-ASCII strings and handle a header-only view', () => {
	const rows = [['Name'], ['Å\u0000B'], ['å\u0000b'], ['A\nB'], ['Å'], ['😀']];
	const book = new WorkbookModel('text', 'sheet', rows, undefined, () => { });
	const view: SheetFilterView = { name: 'Items', header: true, filters: [{ column: 0, condition: 'duplicate' }] };
	assert.deepEqual(filterRows(book, view), [0, 1, 2]);
	for (const [index, row] of rows.entries()) {
		if (index < 3) continue;
		assert.deepEqual(filterRows(book, { ...view, filters: [{ column: 0, condition: 'equal', value: row[0] }] }), [0, index]);
	}
	book.restore([['Header']]);
	assert.deepEqual(filterRows(book, { ...view, sort: { column: 0, descending: false } }), [0]);
});
