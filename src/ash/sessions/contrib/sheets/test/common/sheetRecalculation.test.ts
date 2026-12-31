import assert from 'node:assert/strict';
import { test } from 'mocha';
import { SheetBlock, SheetPaste } from '../../common/sheetFill.js';
import { SheetCalculation, translateFormula } from '../../common/sheetFormula.js';
import { WorkbookModel } from '../../common/workbookModel.js';
import { cellName, parseSheetRange } from '../../common/sheetCells.js';

function workbook(rows: string[][]): WorkbookModel {
	return new WorkbookModel('recalculation', 'sheet', rows, undefined, () => { });
}

function trace(rows: string[][]) {
	const reads: string[] = [];
	const calculation = new SheetCalculation(rows, undefined, (at, value) => {
		reads.push(cellName(at));
		return value;
	});
	return {
		reads, calculation,
		edit(row: number, column: number, value: string) {
			rows[row][column] = value;
			calculation.invalidate([{ row, column }]);
		},
	};
}

test('Edits invalidate a diamond once, on demand, without rereading independent inputs', () => {
	const { calculation, reads, edit } = trace([['2', '=A1*2', '=B1+1', '=B1+2', '=C1+D1', '10', '=F1+1']]);
	assert.equal(calculation.display(0, 4), '11');
	assert.equal(calculation.display(0, 6), '11');
	assert.deepEqual(reads.splice(0), ['A1', 'F1']);
	edit(0, 0, '3');
	edit(0, 0, '4');
	assert.equal(calculation.display(0, 6), '11');
	assert.deepEqual(reads, []);
	assert.equal(calculation.display(0, 4), '19');
	assert.equal(calculation.display(0, 3), '10');
	assert.deepEqual(reads, ['A1']);
});

test('An IF branch switch and a formula replacement detach obsolete dependencies', () => {
	const { calculation, reads, edit } = trace([['1', '7', '8', '=IF(A1,B1,C1)', '=D1+1']]);
	assert.equal(calculation.display(0, 4), '8');
	edit(0, 2, '20');
	assert.equal(calculation.display(0, 4), '8');
	assert.deepEqual(reads.splice(0), ['A1', 'B1']);
	edit(0, 0, '0');
	assert.equal(calculation.display(0, 4), '21');
	edit(0, 1, '30');
	assert.equal(calculation.display(0, 4), '21');
	assert.deepEqual(reads.splice(0), ['A1', 'C1']);
	edit(0, 3, '=B1*2');
	assert.equal(calculation.display(0, 4), '61');
	edit(0, 2, '40');
	assert.equal(calculation.display(0, 4), '61');
	assert.deepEqual(reads, ['B1']);
});

test('A batch updates named, matrix and streaming ranges including cells beyond the old grid', () => {
	const book = workbook([['=SUM(Sales)', '=SUM(D2:F999999)', '=COUNTIF(D2:F6,">0")', '=A1+B1+C1']]);
	book.editNamedRange(undefined, { name: 'Sales', range: parseSheetRange('D2:F6')! });
	const calc = book.calculation;
	assert.equal(calc.display(0, 3), '0');
	book.setCells(1, 3, [['1', '2'], ['-2', '4']]);
	book.setCell(5, 5, '5');
	assert.equal(book.calculation, calc);
	assert.deepEqual([0, 1, 2, 3].map(c => calc.display(0, c)), ['10', '10', '4', '24']);
	book.setCell(6, 5, '7');
	assert.equal(calc.display(0, 3), '31');
	book.editNamedRange(book.sheet.namedRanges![0], { name: 'Sales', range: parseSheetRange('D2:D3')! });
	assert.equal(book.calculation.display(0, 3), '20');
});

test('Bounds checks exclude other cells sharing the same range index tiles', () => {
	const { calculation, reads, edit } = trace(Array.from({ length: 7 }, (_, r) =>
		[r ? '1' : '=SUM(D4:F6)', '1', '1', '1', '1', '1', '1']));
	assert.equal(calculation.display(0, 0), '9');
	edit(2, 3, '4');
	edit(5, 6, '4');
	assert.equal(calculation.display(0, 0), '9');
	assert.equal(reads.length, 9);
	for (const r of [3, 5]) for (const c of [3, 5]) edit(r, c, '2');
	assert.equal(calculation.display(0, 0), '13');
	assert.equal(reads.length, 18);
});

test('Cached errors and cycles recover when their dependencies change', () => {
	const book = workbook([['0', '=1/A1', '=IFERROR(B1,7)', '=C1+1']]);
	const calc = book.calculation;
	assert.equal(calc.display(0, 3), '8');
	book.setCell(0, 0, '2');
	assert.equal(calc.display(0, 3), '1.5');
	book.setCell(0, 0, '=D1');
	assert.equal(calc.display(0, 1), '#CYCLE!');
	assert.equal(calc.display(0, 3), '#CYCLE!');
	book.setCell(0, 0, '4');
	assert.equal(calc.display(0, 3), '1.25');
	book.setCell(0, 1, '=Unknown()');
	assert.equal(calc.display(0, 3), '8');
	book.setCell(0, 1, '=A1');
	assert.equal(calc.display(0, 3), '5');
});

test('Formats, tab switches and layout reuse calculations while text changes ISFORMULA and numeric reads', () => {
	const book = workbook([['=2+1', '=ISFORMULA(A1)', '=SUM(A1)', '=IF(B1,C1,-C1)']]);
	const calc = book.calculation;
	assert.equal(calc.display(0, 3), '3');
	book.setColumnWidth(1, 160);
	book.toggleGridlines();
	book.setFormats({}, {}, {}, { A1: { kind: 'percent', decimals: 1 } });
	book.addSheet([['=5']]);
	assert.notEqual(book.calculation, calc);
	book.selectSheet(0);
	assert.equal(book.calculation, calc);
	book.setFormats({}, {}, {}, { A1: { kind: 'text' } });
	assert.equal(calc.display(0, 3), '0');
	book.setFormats({}, {}, {}, {});
	assert.equal(calc.display(0, 3), '3');
	book.setCell(0, 0, '3');
	assert.equal(calc.display(0, 3), '-3');
});

test('Volatile results and consumers refresh once per data edit, including nested calls', () => {
	const { calculation, reads, edit } = trace([['10', '=IF(A1,RAND(),0)', '=A1+B1', '0']]);
	const value = calculation.display(0, 2);
	assert.equal(calculation.display(0, 2), value);
	assert.deepEqual(reads.splice(0), ['A1', 'A1']);
	edit(0, 3, '1');
	calculation.display(0, 2);
	calculation.display(0, 2);
	assert.deepEqual(reads, ['A1', 'A1']);
});

test('Spills grow into previously blank references, shrink, unblock and propagate across arrays', () => {
	const book = workbook([
		['=SPLIT(C2&"X"&D2,"X",FALSE,FALSE)', '', '=B1&"!"', '=D2&"!"'],
		['a,b', '=SPLIT(A2,",")', '', ''],
	]);
	const calc = book.calculation;
	const results = () => [0, 1, 2, 3].map(c => calc.display(0, c));
	assert.deepEqual(results(), ['b', '', '!', '!']);
	book.setCell(1, 0, 'm,n,o,p');
	assert.deepEqual(results(), ['n', 'o', 'o!', 'o!']);
	assert.equal(calc.columnCount, 5);
	book.setCell(1, 2, 'stop');
	assert.equal(calc.display(1, 1), '#SPILL!');
	assert.deepEqual(results(), ['stop', '', '!', '!']);
	assert.equal(calc.columnCount, 4);
	book.setCell(1, 2, '');
	assert.deepEqual(results(), ['n', 'o', 'o!', 'o!']);
	book.setCell(1, 0, 'z');
	assert.deepEqual(results(), ['', '', '!', '!']);
	book.setCell(1, 1, '');
	assert.equal(calc.spilledColumns(1), undefined);
	book.setCell(1, 1, '=SPLIT("1,2,3",",")');
	assert.deepEqual(results(), ['2', '3', '3!', '3!']);
});

test('Unrelated changes leave array outputs and their source reads intact', () => {
	const { calculation, reads, edit } = trace([['2', '=FILTER(A1:A2,A1:A2>0)', ''], ['3', '', '']]);
	assert.equal(calculation.display(1, 1), '3');
	reads.length = 0;
	edit(0, 2, '4');
	assert.equal(calculation.display(1, 1), '3');
	assert.deepEqual(reads, []);
	edit(0, 0, '-1');
	assert.equal(calculation.display(1, 1), '');
	assert.equal(calculation.display(0, 1), '3');
});

test('Dynamic sliders share incremental results and structural changes rebuild shifted references', () => {
	const book = workbook([['2', '3', '=A1*B1', '=C1+1']]);
	book.sheet.dynamic = { result: 'D1', inputs: { A1: '2', B1: '3' } };
	const calc = book.calculation;
	assert.equal(calc.display(0, 3), '7');
	book.setDynamicInput('B1', '4');
	assert.equal(calc.display(0, 3), '9');
	book.resetDynamic();
	assert.equal(calc.display(0, 3), '7');
	book.insertLine('column', 1);
	book.setCell(0, 2, '5');
	assert.equal(book.calculation.display(0, 4), '11');
	book.deleteLine('column', 1);
	assert.equal(book.calculation.display(0, 3), '11');
	book.restore([['7', '=A1+2']]);
	assert.equal(book.calculation.display(0, 1), '9');
});

test('A newly expanded spill wins the same overlap as a fresh calculation', () => {
	const book = workbook([['1', '', '=FILTER(A1:A2,A1:A2>0)'], ['-1', '=SPLIT("a,b",",")', '']]);
	const calc = book.calculation;
	assert.equal(calc.display(1, 2), 'b');
	book.setCell(1, 0, '2');
	assert.equal(calc.display(1, 2), '2');
	assert.equal(calc.display(1, 1), '#SPILL!');
	book.setCell(1, 0, '0');
	assert.equal(calc.display(1, 2), 'b');
	book.merge(parseSheetRange('B2:C2')!, 'all');
	assert.equal(book.calculation.display(1, 1), '#SPILL!');
	book.merge(parseSheetRange('B2:C2')!, 'unmerge');
	assert.equal(book.calculation.display(1, 2), 'b');
});

test('Sheet replacements update conditional array outputs even when a reader renders first', () => {
	const book = workbook([['1', '=IF(A1,A2:B2,0)', '', '=C1&"!"'], ['4', '5', '', '']]);
	const calc = book.calculation;
	assert.equal(calc.display(0, 3), '5!');
	const next = structuredClone(book.sheet);
	next.rows[1][1] = '9';
	book.replaceSheet(next);
	assert.equal(book.calculation, calc);
	assert.equal(calc.display(0, 3), '9!');
	book.setCell(0, 0, '0');
	assert.equal(calc.display(0, 3), '!');
	book.setCell(1, 1, '8');
	book.setCell(0, 0, '1');
	assert.equal(calc.display(0, 3), '8!');
});

test('Scalar calls over arrays stay lazy while range expressions publish their outputs', () => {
	const { calculation, reads, edit } = trace([
		['2', '=SUM(FILTER(A1:A2,A1:A2>0))+1', '=SUM(1)+A1:A2'],
		['3', '', ''],
	]);
	assert.equal(calculation.display(1, 2), '4');
	assert.deepEqual(reads.splice(0), ['A1', 'A2']);
	edit(1, 0, '5');
	assert.equal(calculation.display(1, 2), '6');
	assert.deepEqual(reads, ['A1', 'A2']);
	assert.equal(calculation.display(0, 1), '8');
});

test('A spill limited by another virtual dimension retries after that dimension shrinks', () => {
	const book = workbook([[Array(512).fill('x').join(','), '=SPLIT(A1,",")'], ['', '=C3:C514+1']]);
	const calc = book.calculation;
	assert.equal(calc.display(1, 1), '#SPILL!');
	book.setCell(0, 0, 'x');
	assert.equal(calc.display(512, 1), '1');
	assert.equal(calc.columnCount, 2);
	assert.equal(calc.rowCount, 513);
	book.setCell(0, 0, Array(512).fill('x').join(','));
	assert.equal(calc.display(1, 1), '#SPILL!');
	assert.equal(calc.rowCount, 2);
});

test('Background batches survive errors, removed formulas, text conversion and foreground reads', () => {
	const book = workbook([['1', '=1/0', '=A1', '=C1+1', '=A1+3', '=G1', '=F1']]);
	const calc = book.calculation;
	calc.calculateBatch(() => true);
	assert.equal(calc.display(0, 1), '#DIV/0!');
	book.setCell(0, 2, '7');
	book.setFormats({}, {}, {}, { E1: { kind: 'text' } });
	assert.equal(calc.display(0, 3), '8');
	calc.calculateBatch(() => false);
	assert.equal(calc.hasPendingFormulas, false);
	assert.equal(calc.display(0, 4), '=A1+3');
	assert.equal(calc.display(0, 6), '#CYCLE!');
	book.setCells(0, 5, [['=A1', '=F1+1']]);
	calc.calculateBatch(() => false);
	assert.equal(calc.display(0, 6), '2');
	assert.equal(calc.hasPendingFormulas, false);
});

test('Paused array calculation respects replaced anchors and resolves later output references', () => {
	const { calculation, reads, edit } = trace([
		['1', '=SPLIT(A1&",x",",")', '', '=C2&"!"'],
		['2', '=SPLIT(A2&",y",",")', '', ''],
		['3', '=SPLIT(A3&",z",",")', '', ''],
	]);
	calculation.calculateBatch(() => true);
	assert.deepEqual(reads, ['A1']);
	edit(1, 1, '=SPLIT(A2&",w",",")');
	edit(2, 1, '');
	calculation.calculateBatch(() => true);
	assert.deepEqual(reads, ['A1', 'A2']);
	assert.equal(calculation.display(0, 3), 'w!');
	assert.equal(calculation.display(2, 2), '');
	assert.equal(calculation.hasPendingFormulas, false);
});

test('Dense edits invalidate overlapping ranges and downstream reads but skip unchanged holes', () => {
	const rows = Array.from({ length: 256 }, (_, i) => ['1', '=A' + (i + 1) + '*2', '=SUM(B1:B999999)', '']);
	rows[0][3] = '=SUM(A80:A120)';
	rows[1][3] = '=C1+C256';
	const { calculation, reads } = trace(rows);
	calculation.calculateBatch(() => false);
	reads.length = 0;
	const changes = [];
	for (let row = 0; row < rows.length; row++) {
		if (row >= 79 && row < 120) continue;
		rows[row][0] = '3';
		changes.push({ row, column: 0 });
	}
	calculation.invalidate(changes);
	assert.equal(calculation.display(0, 3), '41');
	assert.deepEqual(reads, []);
	assert.equal(calculation.display(1, 3), String(4 * (215 * 3 + 41)));
	assert.equal(reads.length, changes.length);
	calculation.calculateBatch(() => false);
	assert.equal(calculation.hasPendingFormulas, false);
});

test('A partial scalar sweep can resume from an intervening edit without retaining stale values', () => {
	const rows = [['1', '=A1*2', '=B1+3', '=C1+4']];
	const calc = new SheetCalculation(rows);
	calc.calculateBatch(() => false);
	rows[0][0] = '5';
	calc.invalidate([{ row: 0, column: 0 }]);
	calc.calculateBatch(() => true);
	assert.ok(calc.hasPendingFormulas);
	assert.equal(calc.display(0, 1), '10');
	rows[0][0] = '7';
	calc.invalidate([{ row: 0, column: 0 }]);
	calc.calculateBatch(() => false);
	assert.equal(calc.hasPendingFormulas, false);
	assert.equal(calc.display(0, 3), '21');
});

test('Shared point references unlink duplicates safely and integer formatting preserves 15 digits', () => {
	const book = workbook([['3', '=A1+A1', '=A1*3', '=A1*5', '=1234567890123456', '=0.1+0.2']]);
	const calc = book.calculation;
	calc.calculateBatch(() => false);
	book.setCells(0, 1, [['7', '8']]);
	book.setCell(0, 0, '4');
	assert.equal(calc.display(0, 3), '20');
	assert.equal(calc.display(0, 4), '1234567890123460');
	assert.equal(calc.display(0, 5), '0.3');
	assert.equal(calc.display(0, 5, true), '30%');
});

test('Generated fills agree with individual copies across digit boundaries, quoted cells and invalid endpoints', () => {
	const seeds = [
		'=ROUND(a9/3,2)+ABS(b99*2)', '=LOG10(A1)+SUM(A1 : b2)', '=A1&"B9"', '=1E3+A3', '=A262143',
		'=XFD1', '=Tax_2026+1', '=ROW()', '="A1"', '=A1+sales1', '=A1+B1', 'text', '',
	];
	const range = { top: 0, bottom: 299, left: 0, right: seeds.length - 1 };
	const down = SheetBlock.fill([seeds], range, { row: 0, column: 0 }, 'down');
	assert.equal(down.templates?.[0], 'relative');
	assert.equal(down.templates?.[4], undefined);
	assert.equal(down.templates?.[8], 'same');
	for (let r = 0; r < down.values.length; r++) {
		assert.deepEqual(down.values[r], seeds.map(seed => translateFormula(seed, r, 0)));
	}
	const anchor = { row: 2, column: 1 };
	const source = [['=A9'], ['=B1'], ['=C4', '=A1+B3']];
	for (const direction of ['anchor', 'right'] as const) {
		const block = SheetBlock.fill(source, { ...range, right: 2 }, anchor, direction);
		for (let r = 0; r < block.values.length; r++) {
			for (let c = 0; c < 3; c++) {
				const expected = direction === 'anchor' ? translateFormula('=A1+B3', r - 2, c - 1)
					: translateFormula(source[r]?.[0] ?? '', 0, c);
				assert.equal(block.values[r][c], expected);
			}
		}
	}
});

test('A paste reuses only identical text and later edits revoke opening templates', () => {
	const clipboard = new SheetPaste();
	const text = Array.from({ length: 300 }, (_, row) => (row + 1) + '\t=A' + (row + 1)).join('\n');
	const first = clipboard.read(text)!;
	assert.equal(clipboard.read(text), first);
	const book = workbook([['']]);
	book.setCells(0, 0, first);
	assert.equal(first.templates?.[1], 'relative');
	assert.equal(book.calculation.openingTemplates?.[1], 'relative');
	book.setCell(298, 1, '=0');
	assert.equal(book.calculation.openingTemplates, undefined);
	book.setCells(0, 0, first);
	assert.equal(book.rows[298][1], '=A299');
	const changed = clipboard.read(text + '+7')!;
	assert.notEqual(changed, first);
	book.setCells(0, 0, changed);
	assert.deepEqual(changed.templates, []);
	assert.equal(book.rows[299][1], '=A300+7');
	assert.equal(clipboard.read(text + '+7'), changed);
	assert.equal(clipboard.read('"incomplete\n'), undefined);
	assert.notEqual(clipboard.read(text), first);
});

test('Template volatility follows both ordinary and shared columns on overwrite', () => {
	const book = workbook(Array.from({ length: 300 }, () => ['0', '']));
	const calc = book.calculation;
	assert.equal(calc.workerSafe, true);
	const paste = (literal: string, call: string) => book.setCells(0, 0, SheetBlock.paste(
		Array.from({ length: 300 }, (_, i) => (i === 299 ? literal : '1') + '\t=' + call + 'A' + (i + 1)).join('\n'))!);
	paste('=NOW()', '');
	assert.equal(calc.workerSafe, false);
	paste('1', 'RAND()+');
	assert.equal(calc.workerSafe, false);
	paste('2', 'ABS(1)+');
	assert.equal(calc.workerSafe, true);
});

test('Internal copy reuses the matching fill only at the original revision and bounds', () => {
	const clipboard = new SheetPaste();
	const range = { top: 2, bottom: 301, left: 1, right: 1 };
	const block = SheetBlock.fill([[], [], ['', '=A3+1']], range, { row: 2, column: 1 }, 'down');
	const text = block.values.map(row => row[0]).join('\n');
	clipboard.filled(block, 3, range);
	clipboard.copied(text, 3, range);
	assert.equal(clipboard.read(text), block);
	assert.notEqual(clipboard.read(text + '+1'), block);
	clipboard.filled(block, 4, range);
	clipboard.copied(text, 5, range);
	assert.notEqual(clipboard.read(text), block);
	clipboard.filled(block, 6, range);
	clipboard.copied(text, 6, { ...range, top: 1 });
	assert.notEqual(clipboard.read(text), block);
});

test('External paste preserves literal quotes without a field separator', () => {
	const book = workbook([['']]);
	const text = '"' + 'x'.repeat(300) + '"';
	book.setCells(0, 0, SheetBlock.paste(text)!);
	assert.deepEqual(book.rows, [[text]]);
});

test('External paste checks the whole rectangle before decoding into the model', () => {
	const clipboard = new SheetPaste();
	const text = Array.from({ length: 256 }, (_, i) => 'x\t=A' + (i + 1)).join('\n');
	assert.equal(clipboard.read(text + '\n"unterminated'), undefined);
	assert.equal(clipboard.read(text + '\n"quoted"suffix'), undefined);
	assert.equal(clipboard.read(text + '\n' + '\t'.repeat(1024)), undefined);
	const block = clipboard.read(text)!;
	const book = workbook([['before']]);
	const version = book.version.get();
	book.sheet.protectedRanges = [{ top: 255, bottom: 255, left: 1, right: 1 }];
	book.setCells(0, 0, block);
	assert.equal(book.version.get(), version);
	assert.deepEqual(book.rows, [['before']]);
	assert.equal(block.templates, undefined);
	delete book.sheet.protectedRanges;
	book.setCells(0, 0, clipboard.read(text)!);
	assert.equal(book.version.get(), version + 1);
	assert.equal(block.templates?.[1], 'relative');
	assert.deepEqual(book.rows[255], ['x', '=A256']);
	book.setCells(0, 0, block);
	assert.equal(book.version.get(), version + 1);
});

test('External paste decodes escaped fields and pads short rows before certifying columns', () => {
	const clipboard = new SheetPaste();
	const text = '\uFEFF' + Array.from({ length: 300 }, (_, i) => {
		const first = i === 0 ? '"a""b\tc\r\nd"' : '中';
		return first + '\t"=A' + (i + 1) + '"' + (i === 299 ? '' : '\t=B' + (i + 1));
	}).join('\r\n') + '\r\n';
	const block = clipboard.read(text)!;
	const book = workbook([['']]);
	book.setCell(300, 3, 'old');
	book.setLink({ row: 300, column: 3 }, 'https://example.com/');
	book.setCells(1, 1, block);
	assert.deepEqual(block.templates, [undefined, 'relative', undefined]);
	assert.deepEqual(book.rows[1], ['', 'a"b\tc\nd', '=A1', '=B1']);
	assert.deepEqual(book.rows[300], ['', '中', '=A300', '']);
	assert.equal(book.sheet.links?.D301, undefined);
	book.setCell(1, 1, 'edited');
	book.setCells(0, 0, clipboard.read(text)!);
	assert.deepEqual(book.rows[0].slice(0, 3), ['a"b\tc\nd', '=A1', '=B1']);
	assert.deepEqual(book.rows[299].slice(0, 3), ['中', '=A300', '']);
});

test('Compact paste offsets preserve sparse edits, unchanged fields and earlier queued batches', () => {
	const book = workbook(Array.from({ length: 300 }, () => ['x', '1', '']));
	const calc = book.calculation;
	assert.equal(calc.workerSafe, true);
	const batches: Iterable<{ row: number; column: number; }>[] = [];
	const subscription = calc.onDidChangeInputs(({ changes }) => batches.push(changes));
	try {
		const text = Array.from({ length: 300 }, (_, r) => '1\t=A' + (r + 1)).join('\n');
		const block = SheetBlock.paste(text)!;
		book.setCells(0, 1, block);
		book.setCell(101, 1, 'other');
		book.setCell(299, 2, '=0');
		book.setCells(0, 1, block);
		assert.deepEqual([...batches[0]], Array.from({ length: 300 }, (_, row) => ({ row, column: 2 })));
		assert.deepEqual([...batches[3]], [{ row: 101, column: 1 }, { row: 299, column: 2 }]);
	} finally {
		subscription.dispose();
	}
});

test('On-demand reads respect slider overrides on shared columns, lazy branches and indexed ranges', () => {
	const rows = Array.from({ length: 512 }, (_, i) => [String(i + 1), '=A' + (i + 1) + '*2', '']);
	rows[0][2] = '=IF(B512=6,SUMIF(A1:A512,">500"),1/0)';
	let last = 3;
	using calc = new SheetCalculation(rows, undefined, (at, raw) => at.row === 511 ? String(last) : raw);
	assert.equal(calc.display(0, 2), '5566');
	last = 4;
	calc.invalidate([{ row: 511, column: 0 }]);
	assert.equal(calc.display(0, 2), '#DIV/0!');
	assert.equal(calc.display(511, 1), '8');
});
