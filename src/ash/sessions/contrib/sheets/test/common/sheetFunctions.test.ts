import assert from 'node:assert/strict';
import { test } from 'mocha';
import { SheetCalculation, supportsFormula, translateFormula } from '../../common/sheetFormula.js';
import { canCalculate, functionParameters } from '../../common/sheetFunctionRuntime.js';
import { functionGroups, suggestFunctions } from '../../common/sheetFunctions.js';
import { createWorksheet } from '../../common/worksheet.js';
import { parseSheetRange } from '../../common/sheetCells.js';
import { dynamicSnapshot } from '../../common/dynamicSheet.js';
import { WorkbookModel } from '../../common/workbookModel.js';

const entries = functionGroups.flatMap(group => group.items);

test('The Functions menu has one described, searchable entry per function in browse order', () => {
	assert.deepEqual(functionGroups.map(group => group.items.length), [85, 151, 30, 35, 38, 27, 49]);
	assert.equal(new Set(entries.map(item => item.name)).size, 415);
	assert.deepEqual(Object.keys(functionParameters), entries.map(item => item.name));
	assert.equal(entries.filter(item => item.priority !== undefined).length, 170);
	assert.deepEqual(entries.slice(0, 6).map(item => item.name), ['SUM', 'SUMIF', 'ROUND', 'SUMIFS', 'ABS', 'CEILING']);
	assert.equal(entries[5].signature, 'CEILING(number, [step])');
	for (const item of entries) {
		assert.ok(item.description && item.signature.startsWith(item.name + '(') && item.signature.endsWith(')'), item.name);
		const suggestions = suggestFunctions(item.name.toLowerCase());
		assert.ok(suggestions.includes(item), item.name);
		if (item.name.length > 1) assert.equal(suggestions[0], item, item.name);
	}
});

test('Completion prioritizes frequent names, limits single letters and supports partial matches', () => {
	assert.deepEqual(suggestFunctions('su').slice(0, 3).map(item => item.name), ['SUM', 'SUMIF', 'SUMIFS']);
	assert.ok(suggestFunctions('s').every(item => item.priority !== undefined));
	assert.equal(suggestFunctions('n')[0].name, 'NOW');
	assert.equal(suggestFunctions('t')[0].name, 'TODAY');
	assert.deepEqual(suggestFunctions('dev').slice(0, 5).map(item => item.name), ['STDEV', 'STDEV.P', 'STDEV.S', 'STDEVP', 'DEVSQ']);
	assert.ok(!suggestFunctions('ev').some(item => item.name === 'STDEV.P'));
	assert.deepEqual(suggestFunctions(''), []);
	assert.deepEqual(suggestFunctions('A1'), []);
});

test('Volatile calculations stay local and retain their values within a revision', () => {
	const calc = new SheetCalculation([['=RAND()', '=RANDBETWEEN(1,3)', '=TODAY()', '=NOW()']]);
	assert.equal(calc.workerSafe, false);
	const random = calc.display(0, 0);
	assert.ok(Number(random) >= 0 && Number(random) <= 1);
	assert.equal(calc.display(0, 0), random);
	assert.ok(['1', '2', '3'].includes(calc.display(0, 1)));
	const day = Number(calc.display(0, 2));
	assert.ok(Number.isInteger(day) && day > 0);
	assert.ok(Number(calc.display(0, 3)) >= day);
});

function evaluate(expression: string): string {
	return new SheetCalculation([['2', 'east', '=' + expression], ['4', 'west'], ['6', 'east']]).display(0, 2);
}

test('Calculations cover every menu category including the first math entries', () => {
	for (const [expression, expected] of [
		['SUMIF(B1:B3,"east",A1:A3)', '8'], ['SUMIFS(A1:A3,B1:B3,"east",A1:A3,">2")', '6'],
		['ROUND(ABS(-1.23),1)', '1.2'], ['CEILING(7.1)', '8'], ['CEILING(7.1,5)', '10'],
		['LOG10(1000)', '3'], ['STDEV.P(A1:A2)', '1'], ['COUNTIF(A1:A3,">"&A1)', '2'],
		['IF(A1>1,"a""b",1/0)', 'a"b'], ['IFERROR(1/0,"fallback")', 'fallback'], ['IFNA(NA(),"none")', 'none'],
		['XLOOKUP("west",B1:B3,A1:A3)', '4'], ['XMATCH("east",B1:B3,0,-1)', '3'],
		['INDEX(A1:B3,2,2)', 'west'], ['ISFORMULA(C1)', 'TRUE'], ['ROW(A2)+COLUMN()', '5'],
		['UPPER(B1)&" "&TEXT(A1,"0.00")', 'EAST 2.00'], ['YEAR(DATE(2024,2,1))', '2024'], ['PMT(0,10,1000)', '-100'],
	]) {
		assert.ok(supportsFormula(expression), expression);
		assert.equal(evaluate(expression), expected, expression);
	}
	assert.ok(Number(evaluate('NOW()')) > 0);
});

test('Unknown and insertion-only functions stay out of calculation and Excel formula import', () => {
	for (const name of ['LAMBDA', 'UNKNOWN', 'constructor', 'toString', 'globalThis.alert']) {
		assert.equal(canCalculate(name), false);
		assert.equal(supportsFormula(name + '(1)'), false);
		assert.equal(evaluate(name + '(1)'), '#NAME?');
	}
	assert.ok(entries.filter(item => item.priority !== undefined && item.priority < 28).every(item => canCalculate(item.name)));
	assert.equal(supportsFormula('ROUND()'), false);
	assert.equal(supportsFormula('PI(1)'), false);
	assert.equal(evaluate('REPT("x",1E9)'), '#NUM!');
	assert.equal(evaluate('FACT(-1)'), '#NUM!');
	assert.equal(evaluate('NETWORKDAYS(1,10000000)'), '#NUM!');
	assert.equal(evaluate('FREQUENCY(D1:D2000,E1:E2000)'), '#NUM!');
	assert.equal(evaluate('COUNTIF(D1:D999999,2)'), '#NUM!');
	assert.equal(evaluate('IFERROR(C1,0)'), '#CYCLE!');
});

test('Dated cash flows converge for a one-year return and reject unsolvable dates', () => {
	const calc = new SheetCalculation([['-100', '45000', '=XIRR(A1:A2,B1:B2)'], ['110', '45365']]);
	assert.ok(Math.abs(Number(calc.display(0, 2)) - 0.09999999403953552) < 1e-13);
	const invalid = new SheetCalculation([['-100', '45000', '=XIRR(A1:A2,B1:B2)'], ['110', '45000']]);
	assert.equal(invalid.display(0, 2), '#NUM!');
});

test('Sample and population statistics preserve range, alias and error semantics', () => {
	for (const name of ['STDEV', 'STDEV.S', 'VAR', 'VAR.S']) {
		assert.equal(evaluate(name + '(A1:A3)'), name.startsWith('VAR') ? '4' : '2');
		assert.ok(Math.abs(Number(evaluate(name + '(A1:B3,D1,TRUE,"9")')) - (name.startsWith('VAR') ? 10.3 : Math.sqrt(10.3))) < 1e-10);
		assert.equal(evaluate(name + '(A1)'), '#DIV/0!');
		assert.equal(evaluate(name + '(B1:B3)'), '#DIV/0!');
		assert.equal(evaluate(name + '(A1,1/0)'), '#DIV/0!');
	}
	for (const name of ['STDEV.P', 'STDEVP', 'VAR.P', 'VARP']) {
		assert.equal(evaluate(name + '(A1,4)'), '1');
		assert.equal(evaluate(name + '(A1)'), '0');
		assert.equal(evaluate(name + '(B1:B3)'), '#DIV/0!');
	}
	assert.equal(evaluate('VAR.S(1000000000001,1000000000002,1000000000003)'), '1');
	assert.equal(evaluate('STDEV.S(FILTER(A1:A3,A1:A3>0))'), '2');
	assert.equal(evaluate('CORREL(A1:A3,A1:A3*-1)'), '-1');
	assert.equal(evaluate('CORREL(A1:A3*1E100,A1:A3*1E100)'), '1');
	assert.equal(evaluate('CORREL(A1:A3,B1:B3)'), '#DIV/0!');
	assert.equal(evaluate('CORREL(A1:A3,A1:A2)'), '#N/A');
	assert.equal(evaluate('CORREL(A1:A3,A1:A3*0)'), '#DIV/0!');
	assert.equal(evaluate('VAR.S(D1:D999999)'), '#NUM!');
});

test('Excel payment timing and normal probabilities work during synchronous calculation', () => {
	assert.equal(evaluate('ROUND(PMT(0.08/12,10,10000),2)'), '-1037.03');
	assert.equal(evaluate('ROUND(PMT(0.08/12,10,10000,,1),2)'), '-1030.16');
	assert.equal(evaluate('NORMSDIST(0)'), '0.5');
	assert.equal(evaluate('NORM.S.DIST(0,FALSE)'), '0.398942280401433');
	assert.ok(Math.abs(Number(evaluate('NORM.DIST(-10,0,1,TRUE)')) / 7.61985302416047e-24 - 1) < 2e-14);
	assert.ok(Math.abs(Number(evaluate('ERFC(10)')) / 2.088487583762545e-45 - 1) < 2e-14);
});

test('Symmetric beta distributions compare exactly at the midpoint', () => {
	assert.equal(evaluate('BETADIST(0.5,2,2)=0.5'), 'TRUE');
	assert.equal(evaluate('BETA.DIST(6,4,4,TRUE,2,10)=0.5'), 'TRUE');
	assert.equal(evaluate('BETADIST(0.5,0,0)'), '#NUM!');
	assert.equal(evaluate('BETA.DIST(0.5,2,2,FALSE)'), '1.5');
});

test('Student t probabilities and densities retain precision across both tails', () => {
	for (const [expr, expected] of [
		['T.DIST(1,5,TRUE)', 0.8183912661754387],
		['T.DIST(-1,5,TRUE)', 0.1816087338245613],
		['T.DIST.RT(1,5)', 0.1816087338245613],
		['T.DIST.2T(1,5)', 0.3632174676491226],
		['T.DIST(1,2,TRUE)', 0.5 + 0.5 / Math.sqrt(3)],
		['T.DIST(60,1,TRUE)', 0.994695326367377],
		['T.DIST(8,3,FALSE)', 0.000736906520946927],
	] as const) {
		assert.ok(Math.abs(Number(evaluate(expr)) - expected) < 1e-14, expr);
	}
	assert.ok(Number(evaluate('T.DIST(-10000,5,TRUE)')) > 0);
	assert.equal(evaluate('T.DIST(1,0,TRUE)'), '#NUM!');
});

test('Function argument limits apply before expensive loops and allocations', () => {
	for (const expr of ['GAMMA.DIST(1,1E9,1,TRUE)', 'POISSON.DIST(1E9,1,TRUE)', 'CHISQ.DIST(2,1E9,TRUE)',
		'BINOM.INV(1E9,0.25,0.5)', 'BITLSHIFT(1,1E9)', 'BASE(1,2,1E9)', 'WORKDAY(45000,1E9)', 'ROMAN(1E9)']) {
		assert.equal(evaluate(expr), '#NUM!', expr);
	}
	assert.equal(evaluate('IFERROR(SUBSTITUTE("aaa","a",REPT("x",12000)),"large")'), 'large');
	assert.equal(evaluate('MATCH("v",B1:B2,1)'), '1');
	assert.equal(evaluate('ERROR.TYPE(NA())'), '7');
	assert.equal(evaluate('ERROR.TYPE(C1)'), '#CYCLE!');
});

test('Fill, snapshots and structural edits preserve function names and quoted addresses', () => {
	const formula = '=IF(LOG10(B1)>1,"A1:C2","no")';
	assert.equal(translateFormula(formula, 1, 1), '=IF(LOG10(C2)>1,"A1:C2","no")');
	const sheet = createWorksheet([['', '100', formula]]);
	const copy = dynamicSnapshot(sheet, parseSheetRange('B1:C1')!, { row: 0, column: 2 }, 'Copy');
	assert.equal(copy.rows[0][1], '=IF(LOG10(A1)>1,"A1:C2","no")');
	const model = new WorkbookModel('sheet', 'sheet', { sheets: [sheet], activeSheet: 0 }, undefined, () => { });
	model.insertLine('row', 0);
	assert.equal(model.rows[1][2], '=IF(LOG10(B2)>1,"A1:C2","no")');
});

test('A local snapshot rebases anchored cells and preserves anchors for subsequent fills', () => {
	const sheet = createWorksheet([['', '', ''], ['', '100', '=$B$2+B2']]);
	const copy = dynamicSnapshot(sheet, parseSheetRange('B2:C2')!, { row: 1, column: 2 }, 'Copy');
	assert.equal(copy.rows[0][1], '=$A$1+A1');
	assert.equal(translateFormula(copy.rows[0][1], 1, 1), '=$A$1+B2');
});

test('All common functions are available locally, including nested and scoped LET expressions', () => {
	assert.deepEqual(entries.filter(item => item.priority !== undefined && !canCalculate(item.name)), []);
	assert.equal(evaluate('LET(x,2,y,x+3,x*y)'), '10');
	assert.equal(evaluate('LET(x,2,LET(x,x*3,x)+x)'), '8');
	assert.equal(evaluate('LET(销量,A1:A3,SUM(销量))'), '12');
	assert.equal(evaluate('LET(x,2,x)+x'), '#NAME?');
	assert.equal(evaluate('LET(A1,2,A1)'), '#NAME?');
	assert.equal(supportsFormula('LET(x,2)'), false);
});

test('Filtered and sorted arrays flow through nested calls and spill without changing raw cells', () => {
	const rows = [['4', 'A', '=SORTN(FILTER(A1:B4,A1:A4>1),2,0,1,FALSE)'], ['1', 'B'], ['9', 'C'], ['7', 'D']];
	const calc = new SheetCalculation(rows);
	assert.equal(calc.display(1, 3), 'D');
	assert.equal(calc.display(0, 2), '9');
	assert.equal(calc.display(1, 2), '7');
	assert.equal(calc.display(0, 3), 'C');
	assert.equal(rows[1].length, 2);
	assert.equal(evaluate('SUM(FILTER(A1:A3,A1:A3>2,A1:A3<6))'), '4');
	assert.equal(evaluate('FILTER(A1:A3,A1:A3>20,"empty")'), 'empty');
	assert.equal(evaluate('FILTER(A1:A3,A1:A2>0)'), '#VALUE!');
	assert.equal(evaluate('LET(x,A1:A3,SUM(FILTER(x,x>2)))'), '10');
	assert.equal(evaluate('INDEX(SPLIT("first,second",","),1,2)'), 'second');
	assert.equal(evaluate('INDEX(SORT(A1:B3,2),2,1)'), '6');
	assert.equal(evaluate('INDEX(SORT(A1:B3,1,-1),2,2)'), 'west');
	assert.equal(evaluate('SORT(A1:B3,3)'), '#VALUE!');
	assert.equal(evaluate('SORT(A1:B3,1,0)'), '#VALUE!');
	assert.equal(evaluate('SORT(A1:B3,4,1,TRUE)'), '#VALUE!');
	assert.equal(evaluate('SORTN(A1:A3,1,0,2)'), '#VALUE!');
});

test('SORTN handles each tie mode, and a blocked spill leaves all cells untouched', () => {
	for (const [mode, expected] of [['0', '2'], ['1', '3'], ['2', '2'], ['3', '3']]) {
		const calc = new SheetCalculation([['1', '=ROWS(SORTN(A1:A4,2,' + mode + '))'], ['3'], ['2'], ['2']]);
		assert.equal(calc.display(0, 1), expected);
	}
	const calc = new SheetCalculation([['=SPLIT("a-b-c","-")', '', 'keep']]);
	assert.deepEqual([0, 1, 2].map(column => calc.display(0, column)), ['#SPILL!', '', 'keep']);
	const split = new SheetCalculation([['=SPLIT("a::::b","::",FALSE,FALSE)'], ['=C1']]);
	assert.equal(split.columnCount, 3);
	assert.deepEqual(Array.from(split.spilledColumns(0)!), [1, 2]);
	assert.equal(split.display(1, 0), 'b');
	assert.equal(split.display(0, 1), '');
	const merged = createWorksheet([['=SPLIT("a,b",",")', '']]);
	merged.merges = [parseSheetRange('A1:B1')!];
	assert.equal(SheetCalculation.forSheet(merged).display(0, 0), '#SPILL!');
});

test('Regular expression functions extract a capture, match ranges and replace all matches safely', () => {
	assert.equal(evaluate('REGEXEXTRACT("code-123","code-([0-9]+)")'), '123');
	assert.equal(evaluate('REGEXEXTRACT("ABC","xyz")'), '#N/A');
	assert.equal(evaluate('REGEXMATCH("Ash","(?i)^ash$")'), 'TRUE');
	assert.equal(evaluate('REGEXMATCH("abc","[")'), '#VALUE!');
	assert.equal(evaluate('REGEXREPLACE("A12 B34","([A-Z])([0-9]+)","$2$1")'), '12A 34B');
	assert.equal(evaluate('REGEXREPLACE("销售额","额","量")'), '销售量');
	assert.equal(evaluate('SUM(FILTER(A1:A3,REGEXMATCH(B1:B3,"^e")))'), '8');
});
