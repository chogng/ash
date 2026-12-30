import assert from 'node:assert/strict';
import { test } from 'mocha';
import { worksheetEdits, createWorksheet } from '../../common/worksheet.js';
import { parseSheetRange } from '../../common/sheetRanges.js';

test('Bound edits reject the entire batch on protected cells and follow structural changes', () => {
	const sheet = createWorksheet([['a', 'b'], ['c', 'd']]);
	sheet.protectedRanges = [parseSheetRange('B2')!];
	assert.throws(() => worksheetEdits(sheet, [
		{ type: 'cells', row: 1, column: 1, rows: [['changed']] },
		{ type: 'deleteRows', row: 1, count: 1 },
		{ type: 'cells', row: 1, column: 2, rows: [['blocked']] },
	]), /Unprotect/);
	assert.throws(() => worksheetEdits(sheet, [{ type: 'deleteColumns', column: 2, count: 1 }]), /Unprotect/);
	assert.deepEqual(sheet.rows, [['a', 'b'], ['c', 'd']]);
	const next = worksheetEdits(sheet, [{ type: 'deleteColumns', column: 1, count: 1 }]);
	assert.deepEqual(next.protectedRanges, [parseSheetRange('A2')]);
	assert.deepEqual(next.rows, [['b'], ['d']]);
});
