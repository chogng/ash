import assert from 'node:assert/strict';
import { test } from 'mocha';
import { worksheetEdits } from '../../browser/tools/worksheetEdits.js';
import { createWorksheet, parseSheetRange } from '../../common/worksheet.js';

test('Bound edits reject the entire batch on protected cells and follow structural changes', () => {
	const sheet = createWorksheet([['a', 'b'], ['c', 'd']]);
	sheet.protectedRanges = [parseSheetRange('B2')!];
	assert.throws(() => worksheetEdits(sheet, [
		{ type: 'cells', row: 1, column: 1, rows: [['changed']] },
		{ type: 'deleteRows', row: 1, count: 1 },
		{ type: 'cells', row: 1, column: 2, rows: [['blocked']] },
	], true), /Unprotect/);
	assert.throws(() => worksheetEdits(sheet, [{ type: 'deleteColumns', column: 2, count: 1 }], true), /Unprotect/);
	assert.deepEqual(sheet.rows, [['a', 'b'], ['c', 'd']]);
	const next = worksheetEdits(sheet, [{ type: 'deleteColumns', column: 1, count: 1 }], true);
	assert.deepEqual(next.protectedRanges, [parseSheetRange('A2')]);
	assert.deepEqual(next.rows, [['b'], ['d']]);
});
