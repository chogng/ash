import assert from 'node:assert/strict';
import { test } from 'mocha';
import { dynamicSnapshot, sliderRange } from '../../common/dynamicSheet.js';
import { SheetCalculation } from '../../common/sheetFormula.js';
import { createWorksheet, isWorkbook, parseSheetRange } from '../../common/worksheet.js';
import { WorkbookModel } from '../../common/workbookModel.js';
import { worksheetEdits } from '../../browser/tools/worksheetEdits.js';

test('Dynamic sheets relocate local formulas and freeze references outside the selection', () => {
	const sheet = createWorksheet([['20', 'Units', 'Price', 'Sales', 'Other'], ['', '4', '10', '=C2*B2', '=A1+D2']]);
	const copy = dynamicSnapshot(sheet, parseSheetRange('B1:E2')!, { row: 1, column: 3 }, 'Forecast');
	assert.deepEqual(copy.rows[1], ['4', '10', '=B2*A2', '60']);
	assert.deepEqual(copy.dynamic, { result: 'C2', inputs: { B2: '10', A2: '4' } });
	const model = new WorkbookModel('sheet', 'sheet', { sheets: [sheet], activeSheet: 0 }, undefined, () => { });
	model.appendWorksheet(copy);
	model.setCell(1, 0, '7');
	assert.equal(new SheetCalculation(model.rows).display(1, 2), '70');
	assert.equal(sheet.rows[1][1], '4');
	model.insertLine('column', 0);
	model.insertLine('row', 0);
	assert.deepEqual(model.sheet.dynamic, { result: 'D3', inputs: { C3: '10', B3: '4' } });
	assert.ok(isWorkbook(model.content));
	model.restore(JSON.parse(JSON.stringify(model.content)));
	model.resetDynamic();
	assert.equal(model.rows[2][1], '4');
	model.deleteColumn(2);
	assert.ok(!model.sheet.dynamic?.inputs.C3);
	assert.ok(isWorkbook(model.content));
});

test('Dynamic sheets keep local named inputs and freeze outside names, including after agent edits', () => {
	const sheet = createWorksheet([['8', '2', '3', '=SUM(价格)', '=Tax+D1']]);
	sheet.namedRanges = [{ name: 'Tax', range: parseSheetRange('A1')! }, { name: '价格', range: parseSheetRange('B1:C1')! }];
	const copy = dynamicSnapshot(sheet, parseSheetRange('B1:E1')!, { row: 0, column: 3 }, 'Forecast');
	assert.deepEqual(copy.rows[0], ['2', '3', '=SUM(价格)', '13']);
	assert.deepEqual(copy.dynamic?.inputs, { A1: '2', B1: '3' });
	const book = new WorkbookModel('book', 'sheet', { sheets: [copy], activeSheet: 0 }, undefined, () => { });
	book.replaceSheet(worksheetEdits(copy, [{ type: 'deleteColumns', column: 1, count: 1 }], true));
	assert.deepEqual(copy.namedRanges, [{ name: '价格', range: parseSheetRange('A1') }]);
	assert.deepEqual(copy.dynamic?.inputs, { A1: '3' });
	book.replaceSheet(worksheetEdits(copy, [{ type: 'deleteColumns', column: 1, count: 1 }], true));
	assert.equal(copy.namedRanges, undefined);
	assert.deepEqual(copy.dynamic?.inputs, {});
});

test('Agent edits to an empty dynamic sheet discover direct, nested and range inputs and respect protection', () => {
	const book = new WorkbookModel('book', 'sheet', [['']], undefined, () => { });
	book.appendWorksheet(dynamicSnapshot(book.sheet, parseSheetRange('A1')!, { row: 0, column: 0 }, 'Sheet1'));
	assert.equal(book.sheet.name, 'Sheet1 (2)');
	book.replaceSheet(worksheetEdits(book.sheet, [{
		type: 'cells', row: 1, column: 1, rows: [
			['Net', '=B2*B3', '', ''], ['Total', '=SUM(C2:D2)', '10', '5'], ['Rate', '0.5', '', ''],
		]
	}], true));
	assert.deepEqual(book.sheet.dynamic, { result: 'B1', inputs: { C2: '10', D2: '5', B3: '0.5' } });
	book.setCell(1, 2, '12');
	book.setDynamicResult({ row: 1, column: 1 });
	assert.deepEqual(book.sheet.dynamic, { result: 'B2', inputs: { C2: '10', D2: '5' } });
	book.toggleProtection(book.sheet);
	book.resetDynamic();
	assert.equal(book.rows[1][2], '12');
	book.toggleProtection(book.sheet);
	book.resetDynamic();
	assert.equal(book.rows[1][2], '10');
	book.replaceSheet(worksheetEdits(book.sheet, [{ type: 'deleteRows', row: 1, count: 1 }], true));
	assert.deepEqual(book.sheet.dynamic, { result: 'B1', inputs: { C1: '10', D1: '5' } });
	const saved = JSON.parse(JSON.stringify(book.content));
	saved.sheets[1].dynamic.inputs.Z999 = '1';
	assert.ok(!isWorkbook(saved));
	assert.deepEqual(sliderRange('-8'), { min: -16, max: 0, step: 1 });
	assert.deepEqual(sliderRange('0'), { min: -1, max: 1, step: 0.01 });
});

test('A zero divisor keeps all sliders and original values across tab changes and undo', () => {
	const book = new WorkbookModel('book', 'sheet', [['10', '2', '7', '=A1/B1+C1']], undefined, () => { });
	book.appendWorksheet(dynamicSnapshot(book.sheet, parseSheetRange('A1:D1')!, { row: 0, column: 3 }, 'Model'));
	book.setDynamicInput('B1', '0');
	book.setDynamicInput('C1', '8');
	assert.equal(new SheetCalculation(book.rows).display(0, 3), '#DIV/0!');
	book.selectSheet(0);
	book.selectSheet(1);
	book.restore(JSON.parse(JSON.stringify(book.content)));
	assert.deepEqual(book.sheet.dynamic?.inputs, { A1: '10', B1: '2', C1: '7' });
	book.resetDynamic();
	assert.equal(new SheetCalculation(book.rows).display(0, 3), '12');
	const invalid = JSON.parse(JSON.stringify(book.content));
	invalid.sheets[1].dynamic.inputs.D1 = '2';
	assert.ok(!isWorkbook(invalid));
});
