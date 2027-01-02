import assert from 'node:assert/strict';
import { test } from 'mocha';
import { worksheetEdits, createWorksheet, isWorkbook, rowHeight } from '../../common/worksheet.js';
import { lookupSheetAddress, resolveSheetLocation, sheetHref } from '../../common/sheetLinks.js';
import { WorkbookModel } from '../../common/workbookModel.js';
import { CellFormat } from '../../common/sheetFormats.js';
import { maxTableCells as maxSheetCells } from '../../../../common/delimitedText.js';
import { parseSheetRange } from '../../common/sheetCells.js';

test('Bound cell batches share the incremental journal and publish once after validation', () => {
	const rows = Array.from({ length: 4096 }, () => ['1', '2']);
	const book = new WorkbookModel('edits', 'sheet', rows, undefined, () => { });
	const before = book.prepareSave()!;
	before.committed!();
	const calculation = book.calculation;
	assert.ok(calculation.workerSafe);
	const plan = worksheetEdits(book.sheet, [
		{ type: 'cells', row: 1, column: 1, rows: [['3', '4']] },
		{ type: 'cells', row: 1, column: 2, rows: [['=A1+2']] },
	]);
	assert.deepEqual(rows[0], ['1', '2']);
	book.applyEdits(plan);
	assert.equal(book.version.get(), 1);
	assert.equal(book.calculation, calculation);
	assert.equal(book.calculation.display(0, 1), '5');
	assert.equal(book.rows, rows);
	assert.equal(book.prepareSave()!.snapshot, undefined);
	assert.throws(() => worksheetEdits(book.sheet, [
		{ type: 'cells', row: 1, column: 1, rows: [['6']] },
		{ type: 'cells', row: 1, column: 64, rows: [['wide']] },
		{ type: 'cells', row: 4097, column: 1, rows: [['tall']] },
	]), /valid rectangular/);
	assert.deepEqual(rows[0], ['3', '=A1+2']);
});

test('Bound structural edits move and remove comments like manual edits', () => {
	const book = new WorkbookModel('comments', 'sheet', [['a', 'b'], ['c', 'd'], ['e', 'f']], undefined, () => { });
	const note = { messages: [{ id: 'c1249df2-4be1-4a27-b301-ec0f671ea5ce', body: 'note', createdAt: 123 }] };
	book.setComments({ B2: note });
	book.applyEdits(worksheetEdits(book.sheet, [{ type: 'deleteRows', row: 1, count: 1 }]));
	assert.deepEqual(book.sheet.comments, { B1: note });
	book.applyEdits(worksheetEdits(book.sheet, [{ type: 'deleteColumns', column: 2, count: 1 }]));
	assert.deepEqual(Object.keys(book.sheet.comments ?? {}), []);
});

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
	book.deleteLine('row', 1);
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
	const thread = {
		startedBy: { authorId: 'ebabc29f-4355-40d3-80ee-444552f52f94', authorName: 'Casey' },
		messages: [{ id: 'c1249df2-4be1-4a27-b301-ec0f671ea5ce', body: 'Check', createdAt: 123, authorId: '93a3577e-a3a5-47c9-8a0c-45b61935d1bc', authorName: 'Zoë' }],
	};
	book.setComments({ A2: thread });
	assert.equal(isWorkbook(book.content), true);
	assert.equal(book.exportText().includes('Check'), false);
	book.insertLine('row', 1);
	assert.deepEqual(book.sheet.comments, { A3: thread });
	book.restore(JSON.parse(JSON.stringify(book.content)));
	assert.deepEqual(book.sheet.comments, { A3: thread });
	book.deleteLine('row', 2);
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
	model.deleteLine('row', 0);
	model.deleteLine('column', 1);
	assert.deepEqual(model.rows, [['', 'd']]);
	model.deleteLine('column', 0);
	const revision = model.version.get();
	model.deleteLine('row', 0);
	model.deleteLine('column', 0);
	assert.deepEqual(model.rows, [['d']]);
	assert.equal(model.version.get(), revision);
	assert.equal(saves, 4);
});

test('Invalid line deletions never mutate cells, references or the model version', () => {
	const rows = [['=B2', '2'], ['3', '4']];
	const book = new WorkbookModel('book', 'sheet', structuredClone(rows), undefined, () => assert.fail('Unexpected save'));
	const version = book.version.get();
	for (const axis of ['row', 'column'] as const) {
		for (const index of [-1, 0.5, 2, NaN]) {
			assert.equal(book.canDeleteLine(axis, index), false);
			book.deleteLine(axis, index);
		}
	}
	assert.throws(() => worksheetEdits(book.sheet, [{ type: 'deleteRows', row: 0, count: 1 }]), /valid rectangular cell range/);
	assert.throws(() => worksheetEdits(book.sheet, [{ type: 'deleteColumns', column: 1, count: 2 }]), /valid rectangular cell range/);
	assert.deepEqual(book.rows, rows);
	assert.equal(book.version.get(), version);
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
	restored.deleteLine('row', 2);
	assert.deepEqual(restored.sheet.heights, { 2000: 42 });
	restored.deleteLine('row', 0);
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
	restored.deleteLine('row', 0);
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

test('Cell protection covers rectangular writes and can be lifted for part of a selection', () => {
	const book = new WorkbookModel('cells', 'sheet', [['a', 'b'], ['c', 'd']], undefined, () => { });
	book.toggleCellProtection(parseSheetRange('B2:D4')!);
	book.toggleCellProtection(parseSheetRange('C3')!);
	const saved = structuredClone(book.content);
	assert.ok(isWorkbook(saved));
	book.restore(structuredClone(saved));
	const version = book.version.get();
	book.setCell(1, 1, 'blocked');
	book.setFormattedCell({ row: 1, column: 1 }, 'blocked\nedit', 'wrap');
	book.setCells(0, 0, [['1', '2'], ['3', '4']]);
	book.setLink({ row: 1, column: 1 }, 'https://example.com/');
	book.merge(parseSheetRange('A1:B2')!, 'all');
	book.deleteLine('row', 1);
	book.deleteLine('column', 1);
	assert.equal(book.version.get(), version);
	assert.deepEqual(book.content, saved);
	book.setCell(2, 2, 'allowed');
	assert.equal(book.rows[2][2], 'allowed');
	book.deleteLine('row', 0);
	book.insertLine('column', 0);
	book.setCell(0, 2, 'blocked');
	assert.equal(book.rows[0][2], 'd');
	book.toggleCellProtection(parseSheetRange('C1:E3')!);
	assert.deepEqual(book.content, book.rows);
});

test('Links preserve formulas, follow cells and round-trip with frozen panes', () => {
	let saves = 0;
	const book = new WorkbookModel('links', 'sheet', [['=1+1']], undefined, () => saves++);
	const at = { row: 0, column: 0 };
	const url = 'https://example.com/';
	book.setLink({ row: -1, column: 0 }, url);
	book.setLink({ row: 1000000, column: 1 }, url);
	book.setLink(at, 'javascript:alert(1)');
	assert.equal(saves, 0);
	book.setLink(at, url);
	assert.equal(book.rows[0][0], '=1+1');
	book.setLink({ row: 1, column: 1 }, url);
	assert.equal(saves, 2);
	assert.equal(book.rows[1][1], url);
	book.insertLine('row', 0);
	book.setFrozen(2, 1);
	const saved = structuredClone(book.content);
	assert.ok(isWorkbook(saved));
	book.restore(saved);
	assert.deepEqual(book.sheet.frozen, { rows: 2, columns: 1 });
	assert.deepEqual(book.sheet.links, { A2: url, B3: url });
	for (const bad of [{ links: { A1: 'file:///secret' } }, { links: { A1: 'invalid' } }, { protectedRanges: [{}] }, { frozen: { columns: -1, rows: 1 } }]) {
		assert.equal(isWorkbook({ ...saved, sheets: [{ ...book.sheet, ...bad }] }), false);
	}
	book.setFrozen(0, 0);
	book.deleteLine('row', 1);
	book.setCell(1, 1, '');
	assert.deepEqual(book.content, book.rows);
	book.setLink(at, url);
	book.replaceSheet({ ...book.sheet, rows: [['', ''], ['', '']] });
	assert.deepEqual(book.content, book.rows);
});

test('A line break replaces only the wrapping mode in a single model change', () => {
	const book = new WorkbookModel('wrap', 'sheet', [['first']], undefined, () => { });
	const style = CellFormat.Bold | CellFormat.Right;
	book.setFormats({ A1: style | CellFormat.Clip }, undefined, undefined, { A1: { kind: 'text' } });
	const version = book.version.get();
	book.setFormattedCell({ row: 0, column: 0 }, 'first\nsecond', 'wrap');
	assert.equal(book.version.get(), version + 1);
	assert.equal(book.rows[0][0], 'first\nsecond');
	assert.equal(book.sheet.formats.A1, style | CellFormat.Wrap);
	assert.deepEqual(book.sheet.numberFormats?.A1, { kind: 'text' });
	assert.ok(isWorkbook(book.content));
});

test('Local history restores dates, formatting and comments without retaining unrelated rows', () => {
	const rows = Array.from({ length: 4096 }, () => ['=1+1', 'original']);
	const book = new WorkbookModel('metadata', 'sheet', rows, undefined, () => { });
	book.setFormats({ A1: CellFormat.Percent, B1: CellFormat.Bold }, undefined, undefined, { A1: { kind: 'text' } });
	book.prepareSave()!.committed!();
	const range = parseSheetRange('A1')!;
	assert.equal(book.calculation.display(0, 0), '=1+1');
	const date = book.captureCells(range, 0, 'valuesAndFormats');
	book.setFormattedCell({ row: 0, column: 0 }, '45000', 'date');
	const redo = book.captureCells(range, 0, 'valuesAndFormats');
	assert.deepEqual(date.values, ['=1+1']);
	book.restoreCells(date);
	assert.equal(book.rows, rows);
	assert.equal(book.sheet.formats.A1, CellFormat.Percent);
	assert.equal(book.calculation.display(0, 0), '=1+1');
	book.restoreCells(redo);
	assert.equal(book.calculation.display(0, 0), '45000');
	assert.deepEqual(book.sheet.numberFormats?.A1, { kind: 'date' });
	const styles = book.captureCells(range, 0, 'formats');
	assert.deepEqual(styles.values, []);
	book.setFormats({ A1: CellFormat.Bold, B1: CellFormat.Italic }, { A1: { fill: '#abcdef' } });
	book.restoreCells(styles);
	assert.deepEqual(book.sheet.formats, { B1: CellFormat.Italic });
	assert.equal(book.sheet.colors, undefined);
	const comments = book.captureCells(range, 0, 'comments');
	const thread = { messages: [{ id: 'c1249df2-4be1-4a27-b301-ec0f671ea5ce', body: 'note', createdAt: 123 }] };
	const dataVersion = book.dataVersion;
	book.setComments({ A1: thread, B1: thread });
	book.restoreCells(comments);
	assert.equal(book.dataVersion, dataVersion);
	assert.deepEqual(book.sheet.comments, { B1: thread });
	assert.equal(book.prepareSave()!.snapshot, undefined);
});

test('View changes preserve chart data and cell edits preserve the worksheet tabs', () => {
	const book = new WorkbookModel('refresh', 'sheet', [['1']], undefined, () => { });
	book.setCell(0, 0, '2');
	assert.equal(book.structureVersion, 0);
	const data = book.dataVersion;
	assert.equal(data, book.version.get());
	book.setColumnWidth(0, 120);
	book.setRowHeight(0, 30);
	book.toggleGridlines();
	assert.equal(book.dataVersion, data);
	assert.equal(book.structureVersion, 0);
	book.addSheet();
	assert.equal(book.structureVersion, book.version.get());
	assert.equal(book.dataVersion, book.version.get());
});

test('Paste history stores only overwritten cells and restores the old extent and formulas', () => {
	const book = new WorkbookModel('paste', 'sheet', [['2', '=A1*2'], ['4', '=A2*2']], undefined, () => { });
	const range = { top: 1, left: 1, bottom: 1024, right: 2 };
	const before = book.captureCells(range);
	assert.deepEqual(before.values, ['=A2*2']);
	assert.equal(book.calculation.display(1, 1), '8');
	const unchanged = book.rows[0];
	book.setCells(1, 1, Array.from({ length: 1024 }, (_, r) => [String(r + 1), '=B' + (r + 2) + '*3']));
	assert.equal(book.calculation.display(1024, 2), '3072');
	const after = book.captureCells(before.range, before.sheet);
	book.restoreCells(before);
	assert.equal(book.rows[0], unchanged);
	assert.deepEqual(book.rows, [['2', '=A1*2'], ['4', '=A2*2']]);
	assert.equal(book.calculation.display(1, 1), '8');
	assert.equal(book.calculation.display(1024, 2), '');
	book.restoreCells(after);
	assert.equal(book.rows.length, 1025);
	assert.deepEqual(book.rows[0], ['2', '=A1*2', '']);
	assert.equal(book.calculation.display(1024, 2), '3072');
});

test('Paste history keeps the edited sheet distinct from the active tab when undoing', () => {
	const book = new WorkbookModel('paste', 'sheet', [['original']], undefined, () => { });
	book.addSheet([['other']]);
	book.selectSheet(0);
	const before = book.captureCells({ top: 2, left: 3, bottom: 1025, right: 3 });
	assert.equal(before.values.length, 0);
	book.setCells(2, 3, Array.from({ length: 1024 }, () => ['data']));
	book.selectSheet(1);
	const after = book.captureCells(before.range, before.sheet);
	book.restoreCells(before);
	assert.equal(book.activeSheet, 0);
	assert.deepEqual(book.rows, [['original']]);
	book.restoreCells(after);
	assert.equal(book.activeSheet, 1);
	assert.deepEqual(book.rows, [['other']]);
	assert.equal(book.sheets[0].rows[1025][3], 'data');
	assert.equal(book.sheets[0].rows[1][3], '');
});

test('Legacy links outside the address policy stay removable without exposing their credentials', () => {
	const sheet = createWorksheet([['Report', 'Notes']]);
	const legacy = 'https://user:secret@example.com/';
	sheet.links = { A1: legacy };
	const saved = { sheets: [sheet], activeSheet: 0 };
	assert.ok(isWorkbook(saved));
	const book = new WorkbookModel('legacy', 'sheet', saved, undefined, () => { });
	assert.equal(book.linkLabel(legacy), 'Destination unavailable');
	book.setLink({ row: 0, column: 1 }, legacy);
	assert.equal(sheet.links.B1, undefined);
	book.setLink({ row: 0, column: 0 }, undefined);
	assert.equal(sheet.links, undefined);
	assert.equal(sheet.rows[0][0], 'Report');
});

test('Sheet locations acquire IDs only on use, survive renames, and keep formulas and names intact', () => {
	const book = new WorkbookModel('links', 'sheet', [['=1+1']], undefined, () => { });
	const source = book.sheet;
	const local = sheetHref({ sheet: source, range: parseSheetRange('C2')! });
	assert.equal(resolveSheetLocation(book.sheets, local)?.sheet, source);
	assert.deepEqual(book.content, [['=1+1']]);
	assert.equal(source.id, undefined);
	book.saveLocation(local);
	assert.ok(isWorkbook(book.content));
	assert.ok(source.id);
	book.addSheet([['1'], ['2'], ['3']]);
	const target = book.sheet;
	book.renameSheet("John's sales");
	const entry = { name: 'Sales', range: parseSheetRange('A2:A3')! };
	book.editNamedRange(undefined, entry);
	book.selectSheet(0);
	const match = lookupSheetAddress(book.sheets, source, "'John''s sales'!sales")!;
	assert.equal(match.named, entry);
	const named = sheetHref(match);
	const tab = sheetHref({ sheet: target });
	book.setLink({ row: 0, column: 0 }, named);
	book.setLink({ row: 0, column: 1 }, tab);
	assert.equal(source.rows[0][0], '=1+1');
	assert.equal(source.rows[0][1], "John's sales");
	book.selectSheet(1);
	book.renameSheet('Revenue');
	book.editNamedRange(entry, { name: 'Total', range: parseSheetRange('A1:A3')! });
	assert.equal(book.linkLabel(named), 'Revenue!Total');
	book.insertLine('row', 1);
	assert.deepEqual(resolveSheetLocation(book.sheets, named)?.range, parseSheetRange('A1:A4'));
	book.hideSheet(target);
	assert.equal(resolveSheetLocation(book.sheets, named), undefined);
	assert.equal(lookupSheetAddress(book.sheets, book.sheet, 'Revenue!A3'), undefined);
	book.showSheet(target);
	const saved = structuredClone(book.content);
	assert.ok(isWorkbook(saved));
	book.restore(saved);
	assert.equal(resolveSheetLocation(book.sheets, tab)?.sheet, book.sheets[1]);
	assert.equal(resolveSheetLocation(book.sheets, named)?.named?.name, 'Total');
	assert.equal(isWorkbook({ ...saved, sheets: [saved.sheets[0], { ...saved.sheets[1], id: source.id }] }), false);
	book.deleteSheet(book.sheets[1]);
	book.addSheet();
	book.renameSheet('Revenue');
	assert.equal(resolveSheetLocation(book.sheets, tab), undefined);
	assert.equal(resolveSheetLocation(book.sheets, named), undefined);
});

test('Incoming addresses and copied self-links follow structural edits, including bound changes', () => {
	const first = createWorksheet([['Source', 'Destination']]);
	const second = createWorksheet([['Total', '0'], ['Q1', '1'], ['Q2', '2'], ['Q3', '3']], 'Quarter');
	const book = new WorkbookModel('links', 'sheet', { sheets: [first, second], activeSheet: 0 }, undefined, () => { });
	const range = sheetHref({ sheet: second, range: parseSheetRange('A2:B4')! });
	book.setLink({ row: 0, column: 0 }, range);
	book.setLink({ row: 0, column: 1 }, sheetHref({ sheet: second, range: parseSheetRange('A3')! }));
	book.selectSheet(1);
	book.setLink({ row: 0, column: 0 }, range);
	book.duplicateSheet(second);
	assert.notEqual(book.sheet.id, second.id);
	assert.equal(resolveSheetLocation(book.sheets, book.sheet.links!.A1)?.sheet, book.sheet);
	const copy = book.sheet;
	book.selectSheet(1);
	book.insertLine('row', 1);
	book.insertLine('column', 1);
	assert.equal(book.linkLabel(first.links!.A1), 'Quarter!A3:C5');
	assert.equal(book.linkLabel(first.links!.B1), 'Quarter!A4');
	assert.equal(book.linkLabel(copy.links!.A1), copy.name + '!A2:B4');
	const next = worksheetEdits(second, [{ type: 'deleteRows', row: 3, count: 2 }]);
	assert.equal(book.linkLabel(first.links!.A1), 'Quarter!A3:C5');
	book.applyEdits(next);
	assert.equal(book.linkLabel(first.links!.A1), 'Quarter!A3:C3');
	assert.equal(first.links!.B1, undefined);
	assert.equal(first.links!.A1, second.links!.A1);
	book.deleteLine('column', 1);
	assert.equal(book.linkLabel(first.links!.A1), 'Quarter!A3:B3');
	book.deleteLine('row', 2);
	assert.equal(first.links?.A1, undefined);
	assert.equal(second.links?.A1, undefined);
	assert.ok(isWorkbook(book.content));
});
