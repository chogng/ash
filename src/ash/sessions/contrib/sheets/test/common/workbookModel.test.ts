import assert from 'node:assert/strict';
import { test } from 'mocha';
import { WorkbookModel } from '../../common/workbookModel.js';
import { CellFormat, createWorksheet, isWorkbook, maxSheetCells, parseSheetRange, rowHeight } from '../../common/worksheet.js';

test('Named ranges survive restore, follow line edits and stay local to their worksheet', () => {
	const book = new WorkbookModel('ranges', 'sheet', [['']], undefined, () => { });
	const entry = { name: 'sales_2026', range: parseSheetRange('B2:C4')! };
	book.editNamedRange(undefined, entry);
	assert.ok(isWorkbook(book.content));
	assert.deepEqual(book.rows, [['']]);
	assert.equal(book.isBlank, false);
	book.restore(JSON.parse(JSON.stringify(book.content)));
	const original = book.sheet;
	book.duplicateSheet(original);
	book.insertLine('row', 2);
	book.insertLine('column', 0);
	assert.deepEqual(book.sheet.namedRanges?.[0].range, parseSheetRange('C2:D5'));
	assert.deepEqual(original.namedRanges, [entry]);
	book.deleteRow(1);
	assert.deepEqual(book.sheet.namedRanges?.[0].range, parseSheetRange('C2:D4'));
	book.deleteSheet();
	book.editNamedRange(book.sheet.namedRanges![0]);
	assert.deepEqual(book.content, [['']]);
});

test('Named ranges reject ambiguous names, oversized references, stale edits and protected sheet changes', () => {
	const book = new WorkbookModel('ranges', 'sheet', [['']], undefined, () => { });
	const entry = { name: 'Budget', range: parseSheetRange('A1:B131072')! };
	book.editNamedRange(undefined, entry);
	const version = book.version.get();
	assert.equal(book.canInsertLine('row', 0), false);
	for (const name of ['', 'a1', 'budget', 'a b', '12', 'two+three', 'x'.repeat(101)]) {
		book.editNamedRange(undefined, { ...entry, name });
		assert.ok(!isWorkbook({ sheets: [{ ...book.sheet, namedRanges: [entry, { ...entry, name }] }], activeSheet: 0 }));
	}
	for (const namedRanges of [{}, [null], [{ name: 'Range' }], [{ ...entry, range: { ...entry.range, bottom: maxSheetCells } }]]) {
		assert.ok(!isWorkbook({ sheets: [{ ...book.sheet, namedRanges }], activeSheet: 0 }));
	}
	book.editNamedRange({ ...entry });
	assert.equal(book.version.get(), version);
	book.toggleProtection(book.sheet);
	book.editNamedRange(entry);
	book.editNamedRange(undefined, { ...entry, name: 'Other' });
	assert.deepEqual(book.sheet.namedRanges, [entry]);
});

test('Cell threads persist with the workbook, follow shifted cells and leave plain CSV unchanged', () => {
	const book = new WorkbookModel('comments', 'sheet', [['one'], ['two']], undefined, () => { });
	const thread = { messages: [{ id: 'c1249df2-4be1-4a27-b301-ec0f671ea5ce', body: 'Check', createdAt: 123 }] };
	book.setComments({ A2: thread });
	assert.equal(isWorkbook(book.content), true);
	assert.equal(book.exportText().includes('Check'), false);
	book.insertLine('row', 1);
	assert.deepEqual(book.sheet.comments, { A3: thread });
	book.restore(JSON.parse(JSON.stringify(book.content)));
	assert.deepEqual(book.sheet.comments, { A3: thread });
	book.deleteRow(2);
	assert.equal(Array.isArray(book.content), true);
	book.setComments({ Z1: { messages: [] } });
	assert.equal(isWorkbook(book.content), false);
});

test('Rectangular edits expand a worksheet and preserve a minimum row and column', () => {
	let saves = 0;
	const model = new WorkbookModel('book', 'sheet', [['original']], undefined, () => saves++);
	model.setCells(0, 1, [['a', 'b'], ['c', 'd']]);
	assert.deepEqual(model.rows, [['original', 'a', 'b'], ['', 'c', 'd']]);
	assert.equal(saves, 1);
	model.deleteRow(0);
	model.deleteColumn(1);
	assert.deepEqual(model.rows, [['', 'd']]);
	model.deleteColumn(0);
	const revision = model.version.get();
	model.deleteRow(0);
	model.deleteColumn(0);
	assert.deepEqual(model.rows, [['d']]);
	assert.equal(model.version.get(), revision);
	assert.equal(saves, 4);
});

test('Manual row heights survive saves and move with rows without materializing blank cells', () => {
	const book = new WorkbookModel('heights', 'sheet', [['first'], ['second']], undefined, () => { });
	book.setRowHeight(1, rowHeight.default);
	book.setRowHeight(2000, 42);
	assert.equal(book.rows.length, 2);
	assert.ok(isWorkbook(book.content));
	const saved = JSON.stringify(book.content);
	const restored = new WorkbookModel('restored', 'sheet', JSON.parse(saved), undefined, () => { });
	assert.deepEqual(restored.sheet.heights, { 1: 28, 2000: 42 });
	restored.insertLine('row', 1);
	assert.deepEqual(restored.sheet.heights, { 2: 28, 2001: 42 });
	restored.deleteRow(2);
	assert.deepEqual(restored.sheet.heights, { 2000: 42 });
	restored.deleteRow(0);
	assert.deepEqual(restored.sheet.heights, { 1999: 42 });
	restored.setRowHeight(1999, undefined);
	assert.ok(!('heights' in restored.sheet));
	assert.deepEqual(restored.content, [['']]);
	restored.setRowHeight(maxSheetCells - 1, 60);
	assert.equal(restored.canInsertLine('row', 0), false);
	for (const heights of [null, [], { '-1': 28 }, { [maxSheetCells]: 28 }, { 0: '28' }, { 0: rowHeight.min - 1 }, { 1: rowHeight.max + 1 }]) {
		assert.equal(isWorkbook({ activeSheet: 0, sheets: [{ ...restored.sheet, heights }] }), false);
	}
});

test('Duplicate inserts an independent copy next to the target and avoids hidden name collisions', () => {
	const book = new WorkbookModel('copy', 'sheet', [['10', '=A1*2']], undefined, () => { });
	const original = book.sheet;
	book.setFormats({ B1: CellFormat.Bold }, { B1: { fill: '#ff00aa' } });
	book.setColumnWidth(1, 129);
	book.setTabColor(original, '#2563c4');
	book.addSheet();
	book.renameSheet('sheet1 (2)');
	book.hideSheet(book.sheet);
	book.addSheet();
	book.duplicateSheet(original);
	assert.deepEqual(book.sheets.map(sheet => sheet.name), ['Sheet1', 'Sheet1 (3)', 'sheet1 (2)', 'Sheet3']);
	assert.equal(book.activeSheet, 1);
	assert.deepEqual(book.sheet, { ...original, name: 'Sheet1 (3)' });
	assert.notEqual(book.sheet.colors?.B1, original.colors?.B1);
	book.setCell(0, 0, '20');
	book.setColumnWidth(1, 175);
	assert.equal(original.rows[0][0], '10');
	assert.equal(original.widths[1], 129);
	assert.ok(isWorkbook(book.content));
});

test('Hidden sheets cannot become active implicitly or leave a workbook without visible tabs', () => {
	const book = new WorkbookModel('tabs', 'sheet', [['one']], undefined, () => { });
	book.addSheet([['two']]);
	book.addSheet([['three']]);
	book.addSheet([['four']]);
	const [one, two, three, four] = book.sheets;
	book.hideSheet(three);
	book.selectSheet(2);
	assert.equal(book.sheet, four);
	book.deleteSheet(one);
	assert.equal(book.sheet, four);
	book.hideSheet(four);
	assert.equal(book.sheet, two);
	const version = book.version.get();
	book.hideSheet(two);
	book.deleteSheet();
	assert.equal(book.version.get(), version);
	assert.ok(isWorkbook(book.content));
	assert.equal(isWorkbook({ ...book.content, activeSheet: 1 }), false);
	book.showSheet(three);
	assert.equal(book.sheet, three);
	book.deleteSheet();
	assert.equal(book.sheet, two);
});

test('Protection and tab colors survive single-sheet saves and reset to plain rows', () => {
	const book = new WorkbookModel('protected', 'sheet', [['old', 'value'], ['1', '2']], undefined, () => { });
	book.setTabColor(book.sheet, 'red');
	assert.equal(book.sheet.tabColor, undefined);
	book.setTabColor(book.sheet, '#12345680');
	assert.ok(isWorkbook(book.content));
	book.toggleProtection(book.sheet);
	const saved = structuredClone(book.content);
	const restored = new WorkbookModel('restored', 'sheet', structuredClone(saved), undefined, () => { });
	const version = restored.version.get();
	restored.setCell(0, 0, 'new');
	restored.setCells(0, 1, [['paste']]);
	restored.replaceSheet({ ...restored.sheet, rows: [['replacement']] });
	restored.merge({ top: 0, left: 0, bottom: 0, right: 1 }, 'all');
	restored.setColumnWidth(0, 400);
	restored.setRowHeight(0, 100);
	restored.setFormats({ A1: CellFormat.Bold });
	restored.toggleGridlines();
	restored.insertLine('column', restored.columnCount);
	restored.deleteRow(0);
	assert.equal(restored.renameSheet('Changed'), false);
	assert.equal(restored.version.get(), version);
	assert.deepEqual(restored.content, saved);
	for (const bad of [{ tabColor: 'red' }, { protected: 1 }, { hidden: 'false' }, { hidden: true }]) {
		assert.equal(isWorkbook({ ...saved, sheets: [{ ...restored.sheet, ...bad }] }), false);
	}
	restored.setTabColor(restored.sheet);
	assert.ok(isWorkbook(restored.content));
	restored.toggleProtection(restored.sheet);
	assert.deepEqual(restored.content, book.rows);
	restored.setCell(0, 0, 'new');
	assert.equal(restored.rows[0][0], 'new');
});

test('Import appends worksheets in one edit, disambiguates their names and focuses the first new sheet', () => {
	let saves = 0;
	const model = new WorkbookModel('book', 'sheet', [['original']], undefined, () => saves++);
	model.appendWorksheets([]);
	assert.equal(saves, 0);
	model.appendWorksheets([createWorksheet([['a']], 'sheet1'), createWorksheet([['b']], 'Sheet1 (2)'), createWorksheet([['c']], 'Sales')]);
	assert.equal(saves, 1);
	assert.deepEqual(model.sheets.map(sheet => sheet.name), ['Sheet1', 'sheet1 (2)', 'Sheet1 (2) (2)', 'Sales']);
	assert.deepEqual(model.sheets[0].rows, [['original']]);
	assert.equal(model.activeSheet, 1);
	assert.ok(isWorkbook(model.content));
});
