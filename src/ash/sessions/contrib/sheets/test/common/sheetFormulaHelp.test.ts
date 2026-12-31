import assert from 'node:assert/strict';
import { test } from 'mocha';
import { formulaHelp } from '../../common/sheetFunctions.js';
import { parseSheetRange } from '../../common/sheetCells.js';

function current(text: string) {
	const caret = text.indexOf('|');
	const { guide } = formulaHelp(text.replace('|', ''), caret);
	return guide && [guide.item.name, guide.parameters[guide.active]];
}

test('Argument help follows nesting, caret movement, pairs, quotes and unfinished expressions', () => {
	assert.deepEqual(current('=SUMIF(|'), ['SUMIF', 'condition range']);
	assert.deepEqual(current('=SUMIF(A1:A3,|">0",B1:B3)'), ['SUMIF', 'condition']);
	assert.deepEqual(current('=SUMIF(A1:A3,"a,""b"",(",|'), ['SUMIF', '[sum range]']);
	assert.deepEqual(current('=IF((1+2)>0,ROUND(C1,|2),0)'), ['ROUND', '[places]']);
	assert.deepEqual(current('=IF((1+2)>0,ROUND(C1,2),|0)'), ['IF', '[else]']);
	assert.deepEqual(current('=SUM(A1,A2,|'), ['SUM', 'range']);
	assert.deepEqual(current('=COUNTIFS(A1:A3,1,B1:B3,|'), ['COUNTIFS', 'condition']);
	assert.deepEqual(current('=LET(x,1,y,2,|)'), ['LET', 'formula']);
	assert.equal(current('=SUM(1)|'), undefined);
	assert.equal(current('=NOW(|)'), undefined);
});

test('Matching brackets and references exclude string contents and distinguish calls from cell names', () => {
	const text = '=IF(B1,LOG10(A1),"(F2)")';
	assert.deepEqual(formulaHelp(text, text.length).brackets, [3, text.length - 1]);
	assert.deepEqual(formulaHelp(text, 13).brackets, [12, 15]);
	const refs = formulaHelp('=SUM(A1:A3,销售额,A1:A3,B1,"C2")', 5, [{ name: '销售额', range: parseSheetRange('B4:B5')! }]).references;
	assert.deepEqual(refs.map(item => item.color), [0, 1, 0, 2]);
	assert.deepEqual(refs[1].range, parseSheetRange('B4:B5'));
	assert.equal(formulaHelp(text, 8).references.length, 2);
	const anchored = '=SUM($A$1:B$2,$B2,"$A3")';
	assert.deepEqual(formulaHelp(anchored, 8).references.map(ref => [anchored.slice(ref.start, ref.end), ref.range]), [
		['$A$1:B$2', parseSheetRange('A1:B2')], ['$B2', parseSheetRange('B2')],
	]);
});

test('Formula suggestions and pointing only activate at valid operand positions', () => {
	for (const text of ['=SUM(', '=A1+', '=IF(A1, ', '=']) assert.ok(formulaHelp(text, text.length).canPoint, text);
	for (const text of ['=SUM(A1)', '="x,', '=IF(A1,"a""(', '=B1']) assert.ok(!formulaHelp(text, text.length).canPoint, text);
	assert.equal(formulaHelp('=销售', 3).prefix, '销售');
	assert.equal(formulaHelp('=IF("su', 7).prefix, undefined);
	assert.equal(formulaHelp('=STDEV.P', 8).prefix, 'STDEV.P');
});
