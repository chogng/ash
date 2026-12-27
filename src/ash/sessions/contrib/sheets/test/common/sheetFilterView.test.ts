import assert from 'node:assert/strict';
import { test } from 'mocha';
import { filterRows, isFilterView, type SheetFilterView } from '../../common/sheetFilterView.js';
import { WorkbookModel } from '../../common/workbookModel.js';
import { createWorksheet } from '../../common/worksheet.js';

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
	assert.deepEqual(filterRows(book.sheet, view, book.locale), [0, 4, 1]);
	assert.deepEqual(filterRows(book.sheet, { ...view, filters: [] }, book.locale), [0, 2, 4, 1, 3]);
	assert.deepEqual(filterRows(book.sheet, { ...view, sort: undefined }, book.locale), [0, 1, 4]);
	assert.deepEqual(filterRows(book.sheet, { ...view, query: 'OTHer' }, book.locale), [0, 4]);
	assert.deepEqual(filterRows(book.sheet, { ...view, query: '40' }, book.locale), [0, 1]);
	assert.deepEqual(book.serializeContent(), before);
	assert.equal(book.exportText(), csv);
	assert.equal(book.version.get(), version);
});

test('Sorting is stable, compares numbers and percentages, and keeps blanks last in both directions', () => {
	const sheet = createWorksheet([['20'], ['2'], [''], ['-5'], ['200%'], ['Order 10'], ['Order 2']]);
	const view = { name: '', header: false, filters: [] };
	assert.deepEqual(filterRows(sheet, { ...view, sort: { column: 0, descending: false } }, 'en'), [3, 1, 4, 0, 6, 5, 2]);
	assert.deepEqual(filterRows(sheet, { ...view, sort: { column: 0, descending: true } }, 'en'), [5, 6, 0, 1, 4, 3, 2]);
	assert.deepEqual(filterRows(sheet, { ...view, filters: [{ column: 0, condition: 'duplicate' }] }, 'en'), [1, 4]);
	assert.deepEqual(filterRows(sheet, { ...view, filters: [{ column: 0, condition: 'blank' }] }, 'en'), [2]);
	assert.deepEqual(filterRows(sheet, { ...view, filters: [{ column: 0, condition: 'greater', value: '20' }] }, 'en'), []);
	assert.deepEqual(filterRows(sheet, { ...view, header: true, filters: [{ column: 0, condition: 'maximum' }] }, 'en'), [0, 1, 4]);
});

test('Covered values in merged cells stay hidden while formulas still use the original addresses', () => {
	const sheet = createWorksheet([['Name', 'Amount', 'Total'], ['Merged', '900', '=B2+1'], ['Other', '2', '=B3+1']]);
	sheet.merges = [{ top: 1, left: 0, bottom: 1, right: 1 }];
	const view = { name: '', header: true, filters: [] };
	assert.deepEqual(filterRows(sheet, { ...view, filters: [{ column: 1, condition: 'blank' }] }, 'en'), [0, 1]);
	assert.deepEqual(filterRows(sheet, { ...view, filters: [{ column: 2, condition: 'greater', value: '100' }] }, 'en'), [0, 1]);
	assert.equal(sheet.rows[1][1], '900');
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
