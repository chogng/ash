import assert from 'node:assert/strict';
import { test } from 'mocha';
import { SheetBlock } from '../../common/sheetFill.js';
import { WorkbookJournal } from '../../common/workbookJournal.js';
import { WorkbookModel } from '../../common/workbookModel.js';
import { createWorksheet } from '../../common/worksheet.js';
import { maxTableCells as maxSheetCells } from '../../../../common/delimitedText.js';

const rows = () => Array.from({ length: 4096 }, (_, i) => [String(i + 1), '=A' + (i + 1) + '*2']);

test('A checkpoint coalesces intervening edits and a late acknowledgement cannot revive a discarded journal', () => {
	const book = new WorkbookModel('test', 'sheet', rows(), undefined, () => { });
	const first = book.prepareSave()!;
	book.setCell(0, 0, '5');
	book.setCell(0, 0, '6');
	first.committed!();
	assert.deepEqual(book.prepareSave()!.fields.layout!.sheets[0].changes, [0, '6']);
	assert.equal(open(book, first.snapshot!).calculation.display(0, 1), '12');
	book.insertLine('row', 3);
	const failed = book.prepareSave()!;
	book.setCell(3, 0, 'retry');
	const retry = book.prepareSave()!;
	assert.equal(JSON.parse(retry.snapshot!)[0][3][0], 'retry');
	failed.committed!();
	book.deleteLine('row', 3);
	retry.committed!();
	assert.ok(book.prepareSave()?.snapshot);
});

test('Opening a snapshot preserves volatility and text overrides and revokes stale templates', () => {
	const model = new WorkbookModel('test', 'sheet', rows(), undefined, () => { });
	const layout = model.prepareSave()!.fields.layout!;
	const metadata = layout.sheets[0].metadata;
	function restore(parts: (string | number)[], changes: (number | string)[] = [], text = false) {
		const cells = { height: 4096, columns: [Array(4096).fill('1'), { parts }] };
		const sheet = { ...layout.sheets[0], metadata: text ? { ...metadata, numberFormats: { B1: { kind: 'text' } } } : metadata, changes };
		const snapshot = WorkbookJournal.read({ ...layout, sheets: [sheet] }, [cells]);
		return new WorkbookModel('test', 'sheet', snapshot, 'revision', () => { });
	}
	const compact = restore(['=A', 1, '*2'], [0, '7']);
	assert.equal(compact.calculation.pendingCount, 4096);
	assert.equal(compact.calculation.openingTemplates?.[1], 'relative');
	assert.equal(compact.calculation.display(0, 1), '14');
	compact.setCell(0, 1, '=NOW()');
	assert.deepEqual(compact.calculation.openingColumns?.overrides?.offsets, [1]);
	assert.equal(compact.calculation.workerSafe, false);
	assert.equal(restore(['=RAND()']).calculation.workerSafe, false);
	assert.equal(restore(['=A', 1, '*2'], [8191, '=TODAY()']).calculation.workerSafe, false);
	const text = restore(['=A', 1, '*2'], [1, '=NOW()'], true);
	assert.ok(text.calculation.workerSafe);
	assert.equal(text.calculation.pendingCount, 4095);
	assert.equal(text.calculation.display(0, 1), '=NOW()');
	const constant = restore(['=', 1, '*2']);
	assert.equal(constant.calculation.openingTemplates?.[1], undefined);
	assert.equal(constant.calculation.display(9, 1), '20');
	const stale = restore(['=A', 1, '*2']);
	stale.setCell(4, 1, '=42');
	// An edit before the first calculation must revoke the unopened snapshot.
	assert.equal(stale.calculation.openingColumns, undefined);
	assert.equal(stale.calculation.display(4, 1), '42');
	const expanded = restore(['=A', 1, '*2']);
	expanded.merge({ top: 4096, bottom: 4096, left: 0, right: 1 }, 'all');
	assert.equal(expanded.calculation.openingColumns, undefined);
	assert.equal(expanded.calculation.pendingCount, 4096);
});

function open(book: WorkbookModel, snapshot: string): WorkbookModel {
	const delta = book.prepareSave()!;
	assert.equal(delta.snapshot, undefined);
	const restored = WorkbookJournal.read(structuredClone(delta.fields.layout), JSON.parse(snapshot));
	assert.deepEqual(restored.book.sheets, book.sheets);
	return new WorkbookModel('test', 'sheet', restored, 'revision', () => { });
}

test('A legacy workbook carries sparse exceptions into the first checkpoint', () => {
	const book = new WorkbookModel('test', 'sheet', rows().map(row => [...row, '=42']), 'old', () => { });
	assert.equal(book.calculation.pendingCount, 8192);
	book.setCell(0, 0, '100');
	assert.equal(book.calculation.openingTemplates?.[1], 'relative');
	book.setCell(16, 2, '=A17');
	assert.equal(book.calculation.openingTemplates?.[2], undefined);
	const checkpoint = book.prepareSave()!;
	const { columns } = JSON.parse(checkpoint.snapshot!)[0];
	assert.equal(columns[0][0], '100');
	assert.deepEqual(columns[1].parts, ['=A', 1, '*2']);
	assert.deepEqual(columns[2].parts, ['=42']);
	assert.deepEqual(checkpoint.fields.layout!.sheets[0].changes, [50, '=A17']);
	checkpoint.committed!();
	const again = open(book, checkpoint.snapshot!);
	assert.equal(again.calculation.display(0, 1), '200');
	assert.equal(again.calculation.display(16, 2), '17');
	book.setCell(4096, 0, 'new row');
	assert.equal(book.calculation.openingTemplates, undefined);
});

test('First and last row exceptions survive migration, retry and oversized replacements', () => {
	const book = new WorkbookModel('test', 'sheet', rows(), 'old', () => { });
	assert.equal(book.calculation.pendingCount, 4096);
	book.setCell(4095, 1, '');
	book.setCell(0, 1, '=A2*3');
	const save = book.prepareSave()!;
	assert.deepEqual(JSON.parse(save.snapshot!)[0].columns[1].parts, ['=A', 1, '*2']);
	assert.deepEqual(save.fields.layout!.sheets[0].changes, [1, '=A2*3', 8191, '']);
	book.setCell(0, 1, '=A4*3');
	const retry = book.prepareSave()!;
	assert.deepEqual(retry.fields.layout!.sheets[0].changes, [1, '=A4*3', 8191, '']);
	retry.committed!();
	const restored = open(book, retry.snapshot!);
	assert.equal(restored.calculation.display(0, 1), '12');
	assert.equal(restored.calculation.display(4095, 1), '');
	restored.setCell(4, 1, 'x'.repeat(140000));
	const large = restored.prepareSave()!;
	assert.deepEqual(large.fields.layout!.sheets[0].changes, []);
	large.committed!();
	open(restored, large.snapshot!);
});

test('Template replacements share a workbook-wide text budget and keep both sheets readable', () => {
	const book = new WorkbookModel('test', 'sheet', {
		sheets: [createWorksheet(rows()), createWorksheet(rows(), 'Other')], activeSheet: 0,
	}, 'old', () => { });
	for (const index of [0, 1]) {
		book.selectSheet(index);
		assert.equal(book.calculation.pendingCount, 4096);
		book.setCell(0, 1, String(index).repeat(70_000));
	}
	const save = book.prepareSave()!;
	const payload = JSON.parse(save.snapshot!);
	assert.deepEqual(payload[0].columns[1].parts, ['=A', 1, '*2']);
	assert.equal(payload[1][0][1], '1'.repeat(70_000));
	assert.deepEqual(save.fields.layout!.sheets.map(sheet => sheet.changes.length), [2, 0]);
	save.committed!();
	const restored = open(book, save.snapshot!);
	restored.setCell(1, 0, '8');
	const next = open(restored, save.snapshot!);
	assert.equal(next.calculation.display(1, 1), '16');
	next.selectSheet(0);
	assert.equal(next.calculation.display(1, 1), '4');
});

test('Workbook journal coalesces edits across sheets, growth, undo, metadata and reload', () => {
	const book = new WorkbookModel('test', 'sheet', {
		sheets: [createWorksheet(rows()), createWorksheet([['seed']], 'Other')], activeSheet: 0,
	}, 'revision', () => { });
	const first = book.prepareSave()!;
	first.committed!();
	book.setCell(4095, 1, '=A4096+1');
	book.setCell(4095, 1, '=A4096+2');
	book.setCell(0, 2, 'added column');
	book.setColumnWidth(0, 152);
	book.setLink({ row: 12, column: 0 }, 'https://example.org');
	book.setCell(12, 0, '');
	const before = book.captureCells({ top: 2, left: 0, bottom: 3, right: 1 });
	book.setCells(2, 0, [['9', '=A3'], ['8', '=A4']]);
	book.restoreCells(before);
	book.selectSheet(1);
	book.setCell(3, 0, 'new row');
	book.renameSheet('Report');
	const next = open(book, first.snapshot!);
	assert.equal(next.activeSheet, 1);
	next.selectSheet(0);
	assert.equal(next.calculation.display(4095, 1), '4098');
	next.setCell(4095, 0, '4');
	const last = open(next, first.snapshot!);
	assert.equal(last.calculation.display(4095, 1), '6');
	assert.equal(last.prepareSave()!.fields.layout!.sheets[0].changes.length, 16);
});

test('Workbook journal renews the snapshot on structural edits, dense writes, shrink and long text', () => {
	const book = new WorkbookModel('test', 'sheet', rows(), undefined, () => { });
	for (const change of [
		() => book.insertLine('row', 1),
		() => book.setCells(0, 1, Array.from({ length: 2200 }, () => ['changed'])),
		() => book.setCell(0, 0, 'x'.repeat(140000)),
		() => book.replaceSheet({ ...book.sheet, rows: rows() }),
		() => book.duplicateSheet(book.sheet),
		() => book.deleteSheet(),
		() => {
			const before = book.captureCells({ top: 4096, bottom: 4096, left: 1, right: 1 });
			book.setCell(4096, 1, 'tail');
			book.restoreCells(before);
		},
	]) {
		const state = book.prepareSave()!;
		assert.ok(state.snapshot);
		state.committed!();
		assert.equal(book.prepareSave()?.snapshot, undefined);
		change();
	}
	assert.ok(book.prepareSave()?.snapshot);
	book.restore([['small']]);
	assert.equal(book.prepareSave(), undefined);
});

test('Verified formula columns survive snapshot expansion, exceptions and incremental edits', () => {
	const book = new WorkbookModel('test', 'sheet', [['']], undefined, () => { });
	const text = Array.from({ length: 2300 }, (_, i) =>
		[i, '=ROUND(a' + (i + 9) + '/3,2)+ABS(B' + (i + 7) + '*4)', '="fixed"', i === 1999 ? '=1' : '=A' + (i + 1)].join('\t')).join('\n');
	book.setCells(0, 0, SheetBlock.paste(text)!);
	const first = book.prepareSave()!;
	const columns = JSON.parse(first.snapshot!)[0].columns;
	assert.deepEqual(columns[1].parts, ['=ROUND(a', 9, '/3,2)+ABS(B', 7, '*4)']);
	assert.deepEqual(columns[2].parts, ['="fixed"']);
	assert.equal(columns[3][1999], '=1');
	first.committed!();
	book.setCell(2288, 1, '=2');
	open(book, first.snapshot!);
	book.setCell(0, 0, 'x'.repeat(140000));
	const next = book.prepareSave()!;
	const checkpoint = JSON.parse(next.snapshot!);
	assert.deepEqual(checkpoint[0].columns[1].parts, columns[1].parts);
	assert.deepEqual(next.fields.layout!.sheets[0].changes, [9153, '=2']);
	assert.deepEqual(checkpoint[0].columns[2].parts, ['="fixed"']);
	assert.deepEqual(WorkbookJournal.read(next.fields.layout, checkpoint).book.sheets, book.sheets);
});

test('Invalid journal data cannot extend a sheet past its limits or silently drop edits', () => {
	const book = new WorkbookModel('test', 'sheet', rows(), undefined, () => { });
	const state = book.prepareSave()!;
	const layout = state.fields.layout!;
	const snapshot = JSON.parse(state.snapshot!);
	const sheet = layout.sheets[0];
	for (const invalid of [{ height: maxSheetCells }, { width: 1 }, { changes: [-1, ''] }, { changes: [1, false] }, { changes: [2] }, { changes: [8192, 'bad'] }]) {
		assert.throws(() => WorkbookJournal.read({ ...layout, sheets: [{ ...sheet, ...invalid }] }, snapshot), TypeError);
	}
	assert.throws(() => WorkbookJournal.read(layout, []), TypeError);
	assert.throws(() => WorkbookJournal.read(layout, [{ height: 4096, columns: [{ parts: ['=A', -1, ''] }] }]), TypeError);
});
