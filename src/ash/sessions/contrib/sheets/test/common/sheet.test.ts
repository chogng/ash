import assert from 'node:assert/strict';
import { test } from 'mocha';
import { WorkbookModel } from '../../common/workbookModel.js';
import { parseCellNumber, parseDisplayNumber, cellName, parseAddress, parseSheetRange } from '../../common/sheetCells.js';
import { validConditionalFormat, type ConditionalFormat, SheetRules } from '../../common/sheetConditions.js';
import { CellFormat, cellFontSize, cellFontSizes, fontSizeFormat, innerBorders, withBorders, decimalFormat, SheetNumbers, validPattern } from '../../common/sheetFormats.js';
import { isWorkbook } from '../../common/worksheet.js';
import { maxTableCells as maxSheetCells, parseTableText } from '../../../../common/delimitedText.js';
import { chartData, chartRange } from '../../common/sheetCharts.js';
import { SheetCalculation, translateFormula } from '../../common/sheetFormula.js';
import { dropdownAt, validDropdowns, type SheetDropdown, createDropdown, dropdownProblem, dropdownValues, editDropdown, joinDropdownValues } from '../../common/sheetDropdowns.js';

test('Dropdowns infer unique values without replacing formulas or overlapping another list', () => {
	const table = new WorkbookModel('options', 'sheet', [['One', '=1+1'], ['Two', ''], ['One', '']], undefined, () => { });
	const presets = [[{ label: 'Ready', color: '#aabbcc' }]];
	const list = createDropdown(table.sheet, parseSheetRange('A1:A3')!, presets);
	assert.ok(typeof list !== 'string');
	assert.deepEqual(list.options.map(option => option.label), ['One', 'Two']);
	assert.equal(createDropdown(table.sheet, parseSheetRange('B1:B2')!, presets), 'formula');
	table.replaceSheet(editDropdown(table.sheet, undefined, list));
	assert.ok(isWorkbook(table.content));
	assert.equal(createDropdown(table.sheet, parseSheetRange('A3:A4')!, presets), 'conflict');
	assert.equal(dropdownProblem(table.sheet, { ...list, options: [...list.options, { label: 'ONE', color: '#ccaabb' }] }, list), 'duplicate');
	assert.equal(table.rows[0][1], '=1+1');
	for (const bad of [{ ...list, options: [] }, { ...list, multiple: 'yes' }, { ...list, options: [{ label: 'A', color: 'bad' }] },
	{ ...list, options: Array.from({ length: 101 }, (_, i) => ({ label: String(i), color: '#aabbcc' })) }]) {
		assert.equal(isWorkbook({ ...table.content, sheets: [{ ...table.sheet, dropdowns: [bad] }] }), false);
	}
	assert.equal(validDropdowns([list, list], 100), false);
});

test('Dropdown multi-selection quotes labels and renames only matching values in its data rows', () => {
	const labels = ['Done', 'Ready, set', '"Review"'];
	const list: SheetDropdown = {
		range: parseSheetRange('A1:A3')!, header: true, multiple: true,
		options: labels.map(label => ({ label, color: '#aa34bb' })),
	};
	const raw = joinDropdownValues(labels);
	assert.deepEqual(dropdownValues(list, raw), labels);
	assert.deepEqual(dropdownValues(list, labels[1]), [labels[1]]);
	const table = new WorkbookModel('rename', 'sheet', [['Done'], [raw], ['Done'], ['Done']], undefined, () => { });
	table.replaceSheet(editDropdown(table.sheet, undefined, list));
	const next = { ...list, options: [{ label: 'Closed', color: '#56cdef' }, ...list.options.slice(1)] };
	const update = editDropdown(table.sheet, list, next, new Map([['Done', 'Closed']]));
	assert.equal(table.rows[1][0], raw);
	table.replaceSheet(update);
	assert.deepEqual(dropdownValues(next, table.rows[1][0]), ['Closed', ...labels.slice(1)]);
	assert.deepEqual(table.rows.map(row => row[0]).filter(value => !value.includes(',')), ['Done', 'Closed', 'Done']);
	table.replaceSheet(editDropdown(table.sheet, next));
	assert.ok(Array.isArray(table.content));
	assert.equal(table.rows[2][0], 'Closed');
});

test('Dropdown ranges survive save, header deletion, column shifts and removal of the last data row', () => {
	const table = new WorkbookModel('lists', 'sheet', [['', 'Stage'], ['', ''], ['', '']], undefined, () => { });
	const list = { range: parseSheetRange('B1:B3')!, header: true, options: [{ label: 'Ready', color: '#446688' }] };
	table.replaceSheet(editDropdown(table.sheet, undefined, list));
	assert.ok(isWorkbook(table.content));
	const copy = new WorkbookModel('restored', 'sheet', structuredClone(table.content), undefined, () => { });
	assert.equal(dropdownAt(copy.sheet.dropdowns, { row: 0, column: 1 }), undefined);
	copy.deleteLine('column', 0);
	copy.deleteLine('row', 0);
	assert.deepEqual(dropdownAt(copy.sheet.dropdowns, { row: 0, column: 0 })?.range, parseSheetRange('A1:A2'));
	table.deleteLine('row', 2);
	table.deleteLine('row', 1);
	assert.equal(table.sheet.dropdowns, undefined);
});

test('Sheet number formats leave formula inputs intact and use the workbook locale', () => {
	const numbers = new SheetNumbers({ locale: 'en-US', timeZone: 'UTC' });
	const rows = [['=1/8', '007', '=SUM(A1:B1)', '=A1*2']];
	const calc = new SheetCalculation(rows, { B1: { kind: 'text' } });
	assert.equal(numbers.display(calc.display(0, 0), { kind: 'percent', decimals: 2 }), '12.50%');
	assert.equal(calc.display(0, 2), '0.125');
	assert.equal(calc.display(0, 3), '0.25');
	assert.equal(rows[0][0], '=1/8');
	assert.equal(new SheetCalculation(rows, { A1: { kind: 'text' } }).display(0, 0), '=1/8');
	assert.equal(numbers.display('1234.5', { kind: 'number', decimals: 0 }), '1,235');
	assert.equal(numbers.display('-1234.5', { kind: 'parentheses', decimals: 2 }), '(1,234.50)');
	assert.equal(numbers.display('1234', { kind: 'scientific', decimals: 2 }), '1.23E+03');
	assert.equal(numbers.display('1234', { kind: 'currency', currency: 'JPY', decimals: 0 }), '¥1,234');
	assert.equal(numbers.display('#DIV/0!', { kind: 'percent', decimals: 2 }), undefined);
	assert.equal(numbers.display('', { kind: 'number', decimals: 2 }), undefined);
	assert.equal(new SheetNumbers({ locale: 'de-DE', timeZone: 'UTC' }).display('1234.5', { kind: 'number', decimals: 2 }), '1.234,50');
	assert.deepEqual(decimalFormat(undefined, '0.125', true), { kind: 'percent', decimals: 1 });
	assert.deepEqual(decimalFormat(undefined, '3.5e-3', false), { kind: 'number', decimals: 4 });
	assert.equal(decimalFormat({ kind: 'text' }, '007', false), undefined);
});

test('Workbook number formatting follows locale and time zone across edits', () => {
	const book = new WorkbookModel('settings', 'sheet', [['1234.5']], undefined, () => { });
	book.setNumberSettings({ locale: 'en-US', timeZone: 'UTC' });
	const first = book.numbers;
	const number = { kind: 'number', decimals: 1 } as const;
	const date = { kind: 'date' } as const;
	const instant = '2026-03-15T00:00:00Z';
	assert.equal(first.display(instant, date), '3/15/2026');
	book.setCell(0, 0, '2345.5');
	assert.equal(book.numbers, first);
	book.setNumberSettings({ locale: 'en-US', timeZone: 'America/New_York' });
	assert.equal(book.numbers.display(instant, date), '3/14/2026');
	book.setNumberSettings({ locale: 'de-DE', timeZone: 'UTC' });
	assert.equal(book.numbers.display('2345.5', number), '2.345,5');
	assert.equal(first.display('2345.5', number), '2,345.5');
});

test('Sheet number formats support serial dates, zoned instants, elapsed times and custom codes', () => {
	const numbers = new SheetNumbers({ locale: 'en-US', timeZone: 'America/New_York' });
	assert.equal(numbers.display('46096.604166666664', { kind: 'date' }), '3/15/2026');
	assert.equal(numbers.display('2026-03-15', { kind: 'longMonth' }), 'March 15, 2026');
	assert.equal(numbers.display('2026-03-15T00:00:00Z', { kind: 'date' }), '3/14/2026');
	assert.equal(numbers.display('14:30', { kind: 'time' }), '2:30 PM');
	assert.equal(numbers.display('25:01:03', { kind: 'duration' }), '25:01:03');
	assert.equal(numbers.display('2026-03-15', { kind: 'custom', pattern: 'yyyy-mm-dd' }), '2026-03-15');
	assert.equal(numbers.display('7', { kind: 'custom', pattern: '000' }), '007');
	assert.equal(numbers.display('0.25', { kind: 'custom', pattern: '0.0%' }), '25.0%');
	assert.equal(numbers.display('42', { kind: 'custom', pattern: '0.00 "kg"' }), '42.00 kg');
	assert.equal(numbers.display('42', { kind: 'custom', pattern: '[invalid' }), undefined);
	for (const pattern of ['hello', 'invalid', '', '[Red', '0.0.0', '0'.repeat(256)]) assert.equal(validPattern(pattern), false);
});

test('Sheet number formats and settings round trip, validate and follow structural edits', () => {
	const table = new WorkbookModel('numbers', 'sheet', [['', ''], ['', '5']], undefined, () => { });
	table.setFormats({}, undefined, undefined, { B2: { kind: 'currency', currency: 'EUR', decimals: 2 } });
	assert.ok(isWorkbook(table.content));
	table.setNumberSettings({ locale: 'de-DE', timeZone: 'Europe/Berlin' });
	const copy = new WorkbookModel('copy', 'sheet', structuredClone(table.content), undefined, () => { });
	copy.deleteLine('row', 0);
	copy.deleteLine('column', 0);
	assert.deepEqual(copy.sheet.numberFormats, { A1: { kind: 'currency', currency: 'EUR', decimals: 2 } });
	assert.equal(copy.timeZone, 'Europe/Berlin');
	assert.equal(copy.locale, 'de-DE');
	assert.equal(isWorkbook({ ...table.content, timeZone: 'invalid' }), false);
	for (const invalid of [{ kind: 'number', decimals: 31 }, { kind: 'currency', currency: 'XX', decimals: 2 }, { kind: 'custom', pattern: '' }, { kind: 'other' }]) {
		assert.equal(isWorkbook({ activeSheet: 0, sheets: [{ ...table.sheet, numberFormats: { A1: invalid } }] }), false);
	}
	table.replaceSheet({ name: 'Sheet1', rows: [['']], formats: {}, widths: {} });
	assert.equal(table.sheet.numberFormats, undefined);
	assert.ok(isWorkbook(table.content));
});

test('Sheet formulas evaluate arithmetic, ranges, blanks and dependencies without changing raw input', () => {
	const data = [
		['Title', '2', '=SUM(B1:B3)', '=AVERAGE(A1:B3)', '=1+2*3', '=0.2+0.1'],
		['', '4', '=C1*2', '=COUNT(A1:B3)', '=-(B1+3)/2', '0.125'],
		['', '', '=MAX(B1:C2)-MIN(B1:B3)', '=C2+Z1', '=SUM(2,3,B1:B3)', '=C3/100'],
	];
	const calc = new SheetCalculation(data);
	assert.deepEqual(data.map((row, r) => row.map((_, c) => calc.display(r, c, c === 5))), [
		['Title', '2', '6', '3', '7', '30%'],
		['', '4', '12', '2', '-2.5', '12.5%'],
		['', '', '10', '12', '11', '10%'],
	]);
	assert.equal(data[0][2], '=SUM(B1:B3)');
});

test('Named ranges resolve whole identifiers in aggregates, arithmetic and fill operations', () => {
	const rows = [
		['3', '=SUM(销售A1, B3, 1)', '=COUNT(销售A1)', '=rate * A1', '=SUM(销售A1) / Rate'],
		['7', '=AVERAGE(销售A1)', '=销售A1', '=SUM(loop)', '=missing'],
		['text', '2', '', '', ''],
	];
	const names = [
		{ name: '销售A1', range: parseSheetRange('A1:A5')! },
		{ name: 'Rate', range: parseSheetRange('B3')! },
		{ name: 'loop', range: parseSheetRange('D1:D2')! },
	];
	const calc = SheetCalculation.forSheet({ name: 'Sheet1', formats: {}, widths: {}, rows, namedRanges: names });
	assert.deepEqual(rows.slice(0, 2).map((line, r) => line.map((_, c) => calc.display(r, c))), [
		['3', '13', '2', '6', '5'], ['7', '5', '#VALUE!', '#CYCLE!', '#NAME?'],
	]);
	assert.equal(translateFormula('=SUM(销售A1)+A1+1E2', 1, 1), '=SUM(销售A1)+B2+1E2');
});

test('Named range edits update formula references atomically and keep plain text intact', () => {
	const book = new WorkbookModel('names', 'sheet', [['2', '=sum (SUM) + sum_total', '=sum'], ['5', '="sum"', '=Sum!A1']], undefined, () => { });
	book.setFormats({}, undefined, undefined, { C1: { kind: 'text' } });
	const current = { name: 'Sum', range: parseSheetRange('A1:A2')! };
	book.editNamedRange(undefined, current);
	book.editNamedRange(undefined, { name: 'sum_total', range: parseSheetRange('A1')! });
	const next = { name: '销售A1', range: parseSheetRange('A1:A2')! };
	const before = book.version.get();
	book.editNamedRange(current, next);
	assert.equal(book.version.get(), before + 1);
	assert.deepEqual(book.rows[0], ['2', '=sum (销售A1) + sum_total', '=sum']);
	assert.deepEqual(book.rows[1], ['5', '="sum"', '=Sum!A1']);
	book.insertLine('column', 0);
	assert.equal(book.rows[0][2], '=sum (销售A1) + sum_total');
	assert.equal(SheetCalculation.forSheet(book.sheet).display(0, 2), '9');
	book.editNamedRange(book.sheet.namedRanges![0]);
	assert.equal(book.rows[0][2], '=sum (B1:B2) + sum_total');
});

test('Sheet formulas reject cycles, invalid syntax, unknown functions and non-numeric operands', () => {
	const values = ['=B1', '=A1', '=1/0', '=UNKNOWN()', 'text', '=E1*2', '=2+', '=globalThis.alert(1)', '=SUM(A1:B1)'];
	const calc = new SheetCalculation([values]);
	assert.deepEqual(values.map((_, c) => calc.display(0, c)), ['#CYCLE!', '#CYCLE!', '#DIV/0!', '#NAME?', 'text', '#VALUE!', '#ERROR!', '#NAME?', '#CYCLE!']);
});

test('Sheet aggregates ignore text and empty references in single cells and ranges', () => {
	const calc = new SheetCalculation([['Text', '', '12', '=COUNT(A1,B1,C1)', '=AVERAGE(A1,B1,C1)', '=SUM(C1:C999999)']]);
	assert.equal(calc.display(0, 3), '1');
	assert.equal(calc.display(0, 4), '12');
	assert.equal(calc.display(0, 5), '12');
});

test('Sheet CSV and clipboard input preserve quotes, empty fields and embedded newlines with bounded rectangular padding', () => {
	assert.deepEqual(parseTableText('\uFEFF"地区","a,b",c\r\n"line\n2","a""b",\r\nlast', ','), [
		['地区', 'a,b', 'c'], ['line\n2', 'a"b', ''], ['last', '', ''],
	]);
	assert.deepEqual(parseTableText('A\tB\r\n"c\td"\t\r\n', '\t'), [['A', 'B'], ['c\td', '']]);
	assert.deepEqual(parseTableText('x\t"y\nz"\n"a\tb"\t3\n4', '\t'), [['x', 'y\nz'], ['a\tb', '3'], ['4', '']]);
	assert.deepEqual(parseTableText('1\r\n\r\n2\r3', '\t'), [['1'], [''], ['2'], ['3']]);
	assert.deepEqual(parseTableText('a,"b,c",d\n,,\n1', 'auto', false), [['a', 'b,c', 'd'], ['', '', ''], ['1']]);
	assert.equal(parseTableText('a,"unclosed', ','), undefined);
	assert.equal(parseTableText(','.repeat(1024) + '\n'.repeat(256), ','), undefined);
});

test('Sheet viewport addresses and formats survive structural edits and worksheet switches', () => {
	assert.equal(cellName(parseAddress(' aa102 ')!), 'AA102');
	assert.equal(parseAddress('A0'), undefined);
	const table = new WorkbookModel('test', 'sheet', [['']], undefined, () => { });
	assert.deepEqual(table.content, [['']]);
	table.setCell(2, 2, '4');
	table.setCell(2, 3, '=C3+B2');
	table.setFormats({ C3: CellFormat.Bold, B2: CellFormat.Underline });
	table.deleteLine('row', 1);
	table.deleteLine('column', 0);
	assert.deepEqual(table.sheet.formats, { B2: CellFormat.Bold });
	assert.equal(table.rows[1][2], '=B2+#REF!');
	table.addSheet();
	assert.equal(table.renameSheet('sheet1'), false);
	assert.equal(table.renameSheet('Budget'), true);
	table.setCell(0, 0, 'new');
	assert.equal(isWorkbook(table.content), true);
	const restored = new WorkbookModel('copy', 'sheet', structuredClone(table.content), undefined, () => { });
	assert.equal(restored.sheet.name, 'Budget');
	assert.equal(restored.rows[0][0], 'new');
	restored.deleteSheet();
	restored.deleteSheet();
	assert.equal(restored.sheets.length, 1);
	assert.equal(restored.rows[1][1], '4');
	assert.equal(table.sheets.length, 2);
	assert.equal(isWorkbook({ sheets: table.sheets, activeSheet: 2 }), false);
	assert.equal(isWorkbook({ sheets: [table.sheet, table.sheet], activeSheet: 0 }), false);
});

test('Sheet colors on blank cells survive structural edits and validate document colors', () => {
	const table = new WorkbookModel('colors', 'sheet', [['', ''], ['', '']], undefined, () => { });
	const colors = { text: '#2563c4', fill: '#fff0b580' };
	table.setFormats({}, { B2: colors, A1: { fill: '#ff0000' } });
	assert.ok(isWorkbook(table.content));
	table.deleteLine('row', 0);
	table.deleteLine('column', 0);
	assert.deepEqual(table.sheet.colors, { A1: colors });
	table.setFormats({ A1: CellFormat.Bold });
	const copy = new WorkbookModel('copy', 'sheet', structuredClone(table.content), undefined, () => { });
	assert.deepEqual(copy.sheet.colors, { A1: colors });
	for (const invalid of [[], { A1: {} }, { B1: { fill: 'red' } }, { A1: { text: '#fff', fill: '#ffffff' } },
	{ A0: colors }, { A1: { text: '#ffffff', fill: 42 } }, { A1: { fill: 'url(x)' } }]) {
		assert.equal(isWorkbook({ activeSheet: 0, sheets: [{ ...copy.sheet, colors: invalid }] }), false);
	}
	copy.setFormats({}, {});
	assert.deepEqual(copy.content, [['']]);
	assert.equal(copy.sheet.colors, undefined);
});

test('Sheet borders compose without changing unrelated styles or adding redundant edits', () => {
	const table = new WorkbookModel('borders', 'sheet', [['', ''], ['', '']], undefined, () => { });
	const range = { top: 0, left: 0, bottom: 1, right: 1 };
	const base = { formats: { A1: CellFormat.Bold, C2: CellFormat.Italic | CellFormat.BorderLeft | CellFormat.BorderBottom } };
	const outer = withBorders(base, table.merges, range, 'outer');
	assert.equal(outer.formats.A1, CellFormat.Bold | CellFormat.BorderLeft | CellFormat.BorderTop);
	assert.equal(outer.formats.B2, CellFormat.BorderRight | CellFormat.BorderBottom);
	assert.equal(withBorders(outer, table.merges, range, 'outer'), outer);
	for (const mode of ['left', 'right', 'top', 'bottom'] as const) {
		assert.equal(withBorders(outer, table.merges, range, mode), outer);
	}
	const sides = withBorders(withBorders(base, table.merges, range, 'left'), table.merges, range, 'bottom');
	assert.deepEqual(sides.formats, { ...base.formats, A1: CellFormat.Bold | CellFormat.BorderLeft, A2: CellFormat.BorderLeft | CellFormat.BorderBottom, B2: CellFormat.BorderBottom });
	const all = withBorders(outer, table.merges, range, 'inner');
	assert.deepEqual(all, withBorders(base, table.merges, range, 'all'));
	assert.equal(all.formats.A1, CellFormat.Bold | CellFormat.Borders);
	assert.equal(all.formats.B2, CellFormat.Borders);
	assert.deepEqual(withBorders(all, table.merges, range, 'clear').formats, { A1: CellFormat.Bold, C2: CellFormat.Italic | CellFormat.BorderBottom });
	assert.equal(base.formats.A1, CellFormat.Bold);
	table.setFormats(all.formats);
	assert.equal(isWorkbook(table.content), true);
	table.deleteLine('column', 0);
	assert.equal(table.sheet.formats.A2, CellFormat.Borders);
});

test('Sheet strokes restyle shared edges and leave unrelated sides intact', () => {
	const table = new WorkbookModel('strokes', 'sheet', [['', ''], ['', '']], undefined, () => { });
	const range = { top: 0, left: 0, bottom: 1, right: 1 };
	const a1 = { ...range, right: 0, bottom: 0 };
	const blue = { line: 'double', color: '#2563c4' } as const;
	const dashed = { line: 'dashed' } as const;
	const all = withBorders(table.sheet, table.merges, range, 'all', blue);
	assert.equal(withBorders(all, table.merges, range, 'all', blue), all);
	const restyled = withBorders(all, table.merges, a1, 'bottom', dashed);
	assert.equal(restyled.formats, all.formats);
	assert.deepEqual(restyled.borderStyles?.A1, { top: blue, left: blue, right: blue, bottom: dashed });
	assert.deepEqual(restyled.borderStyles?.A2.top, dashed);
	assert.deepEqual(all.borderStyles?.A2.top, blue);
	const thin = withBorders(restyled, table.merges, a1, 'bottom');
	assert.equal(thin.borderStyles?.A2.top, undefined);
	assert.equal(thin.formats.A2, CellFormat.Borders);
	const cleared = withBorders(thin, table.merges, a1, 'clear');
	assert.equal(cleared.borderStyles?.A1, undefined);
	assert.equal(cleared.borderStyles?.B1.left, undefined);
	table.setFormats(cleared.formats, undefined, cleared.borderStyles);
	assert.equal(isWorkbook(table.content), true);
	table.deleteLine('row', 0);
	table.deleteLine('column', 0);
	assert.deepEqual(table.sheet.borderStyles?.A1, all.borderStyles?.B2);
	const reset = withBorders(table.sheet, table.merges, a1, 'clear');
	table.setFormats(reset.formats, undefined, reset.borderStyles);
	assert.deepEqual(table.content, [['']]);
});

test('Sheet gridlines persist independently and invalid border styles are rejected', () => {
	const table = new WorkbookModel('gridlines', 'sheet', [['']], undefined, () => { });
	table.toggleGridlines();
	assert.ok(isWorkbook(table.content));
	const copy = new WorkbookModel('copy', 'sheet', structuredClone(table.content), undefined, () => { });
	copy.addSheet();
	assert.equal(copy.sheet.gridlines, undefined);
	copy.deleteSheet();
	assert.equal(copy.sheet.gridlines, false);
	copy.toggleGridlines();
	assert.deepEqual(copy.content, [['']]);
	const book = (changes: object) => ({ sheets: [{ ...table.sheet, formats: { A1: CellFormat.BorderTop }, ...changes }], activeSheet: 0 });
	assert.equal(isWorkbook(book({ gridlines: 1 })), false);
	for (const top of [{ line: 'other' }, { line: 'dotted', color: 'red' }, null]) {
		assert.equal(isWorkbook(book({ borderStyles: { A1: { top } } })), false);
	}
	assert.equal(isWorkbook(book({ borderStyles: { A1: { bottom: { line: 'thin' } } } })), false);
	assert.equal(isWorkbook(book({ borderStyles: { A1: { top: { line: 'dotted', color: '#10203080' } } } })), true);
});

test('Sheet inner borders follow visible boundaries and skip the interior of merged cells', () => {
	const table = new WorkbookModel('merge', 'sheet', [['', ''], ['', '']], undefined, () => { });
	const range = { top: 0, left: 0, bottom: 1, right: 1 };
	table.merge(range, 'horizontal');
	assert.deepEqual(innerBorders(table.merges, range), { horizontal: true, vertical: false });
	const lines = withBorders({ formats: {} }, table.merges, range, 'inner');
	assert.deepEqual(lines.formats, { A1: CellFormat.BorderBottom, B1: CellFormat.BorderBottom, A2: CellFormat.BorderTop, B2: CellFormat.BorderTop });
	assert.equal(withBorders(lines, table.merges, range, 'vertical'), lines);
	table.merge(range, 'vertical');
	assert.deepEqual(innerBorders(table.merges, range), { horizontal: false, vertical: true });
	table.merge(range, 'all');
	assert.deepEqual(innerBorders(table.merges, range), { horizontal: false, vertical: false });
	assert.deepEqual(withBorders({ formats: {} }, table.merges, range, 'inner').formats, {});
	const outline = withBorders({ formats: {} }, table.merges, range, 'all');
	table.merge(range, 'unmerge');
	assert.deepEqual(outline, withBorders({ formats: {} }, table.merges, range, 'outer'));
});

test('Sheet size and wrapping preserve other formats and validate stored values', () => {
	const table = new WorkbookModel('format', 'sheet', [['heading']], undefined, () => { });
	const base = CellFormat.Bold | CellFormat.Center | CellFormat.Bottom | CellFormat.Underline | CellFormat.Strikethrough;
	assert.equal(cellFontSize(base), 10);
	assert.equal(fontSizeFormat(10), 0);
	for (const points of cellFontSizes) {
		for (const mode of [0, CellFormat.Wrap, CellFormat.Clip]) {
			const flags = base | fontSizeFormat(points) | mode;
			table.setFormats({ A1: flags });
			assert.equal(isWorkbook(table.content), true);
			assert.equal(cellFontSize(flags), points);
			assert.equal(flags & CellFormat.Wrapping, mode);
			assert.equal(flags & ~(CellFormat.FontSize | CellFormat.Wrapping), base);
		}
	}
	for (const invalid of [CellFormat.Wrap | CellFormat.Clip, fontSizeFormat(127), CellFormat.All + 1, 2 ** 32 + base]) {
		table.setFormats({ A1: invalid });
		assert.equal(isWorkbook(table.content), false);
	}
});

test('Sheet fill translates relative references and protects out-of-bounds references', () => {
	assert.equal(translateFormula('=SUM(A1:B2)*AA7', 2, 1), '=SUM(B3:C4)*AB9');
	assert.equal(translateFormula('=A1', -1, 0), '=#REF!');
	assert.equal(translateFormula('A1', 2, 3), 'A1');
});

test('Structural edits move anchored references without removing the locks', () => {
	const table = new WorkbookModel('inputs', 'sheet', [['1', '=SUM($A$1:A$2)+$A2'], ['2', '']], undefined, () => { });
	table.insertLine('row', 1);
	table.insertLine('column', 0);
	assert.equal(table.sheet.rows[0][2], '=SUM($B$1:B$3)+$B3');
});

test('Inserting a row and column moves formulas, formats, widths and ranges together', () => {
	let saves = 0;
	const table = new WorkbookModel('insert', 'sheet', [
		['=B2', '=SUM(B2:A1)', '=B2'],
		['1', '2', '3'],
	], undefined, () => saves++);
	const range = parseSheetRange('A1:B2')!;
	table.setFormats({ B2: CellFormat.Bold | CellFormat.BorderLeft }, { B2: { fill: '#ff00aa' } },
		{ B2: { left: { line: 'thick' } } }, { B2: { kind: 'percent', decimals: 0 }, C1: { kind: 'text' } });
	table.setColumnWidth(1, 180);
	table.merge(parseSheetRange('A2:B2')!, 'all');
	table.setConditionalFormats([{ kind: 'highlight', range, condition: 'blank', color: '#cccccc' }]);
	table.setCharts([{ type: 'line', title: '', range, x: 0, y: 0, width: 320, height: 220 }]);
	table.replaceSheet({ ...table.sheet, dropdowns: [{ range: parseSheetRange('C1:C2')!, header: true, options: [{ label: '3', color: '#cccccc' }] }] });
	const before = structuredClone(table.content);
	saves = 0;
	table.insertLine('row', 1);
	table.insertLine('column', 1);
	assert.equal(saves, 2);
	assert.deepEqual(table.rows, [['=C3', '', '=SUM(C3:A1)', '=B2'], ['', '', '', ''], ['1', '', '2', '3']]);
	assert.deepEqual(table.sheet.widths, { 2: 180 });
	assert.deepEqual(table.sheet.formats, { C3: CellFormat.Bold | CellFormat.BorderLeft });
	assert.deepEqual(table.sheet.colors, { C3: { fill: '#ff00aa' } });
	assert.deepEqual(table.sheet.borderStyles, { C3: { left: { line: 'thick' } } });
	assert.deepEqual(table.sheet.numberFormats, { C3: { kind: 'percent', decimals: 0 }, D1: { kind: 'text' } });
	assert.deepEqual(table.merges.at(2, 1), parseSheetRange('A3:C3'));
	assert.deepEqual(table.sheet.conditionalFormats?.[0].range, parseSheetRange('A1:C3'));
	assert.deepEqual(table.sheet.charts?.[0].range, parseSheetRange('A1:C3'));
	assert.deepEqual(table.sheet.dropdowns?.[0].range, parseSheetRange('D1:D3'));
	assert.ok(isWorkbook(table.content));
	table.deleteLine('row', 1);
	table.deleteLine('column', 1);
	assert.deepEqual(table.content, before);
});

test('Inserting at the far edge leaves a reversed formula and its rule unchanged', () => {
	const table = new WorkbookModel('insert', 'sheet', [['1', '=SUM(A2:A1)'], ['2', ''], ['3', '']], undefined, () => { });
	const range = parseSheetRange('A1:A2')!;
	table.setConditionalFormats([{ kind: 'highlight', range, condition: 'blank', color: '#cccccc' }]);
	table.insertLine('row', 2);
	assert.equal(table.rows[0][1], '=SUM(A2:A1)');
	assert.deepEqual(table.sheet.conditionalFormats?.[0].range, range);
	table.insertLine('row', 1);
	assert.equal(table.rows[0][1], '=SUM(A3:A1)');
	assert.deepEqual(table.sheet.conditionalFormats?.[0].range, parseSheetRange('A1:A3'));
	table.deleteLine('row', 1);
	assert.equal(table.rows[0][1], '=SUM(A2:A1)');
	assert.deepEqual(table.sheet.conditionalFormats?.[0].range, range);
});

test('Insertions reach virtual cells and respect size limits, distant rules and sheet protection', () => {
	const table = new WorkbookModel('insert', 'sheet', [['=B7']], undefined, () => { });
	table.insertLine('row', 6);
	table.insertLine('column', 1);
	assert.equal(table.rows.length, 7);
	assert.deepEqual(table.rows[0], ['=C8', '']);
	assert.deepEqual(table.rows[6], ['', '']);
	table.setConditionalFormats([{ kind: 'highlight', range: parseSheetRange('A1:B131072')!, condition: 'blank', color: '#cccccc' }]);
	const version = table.version.get();
	table.insertLine('row', 0);
	table.insertLine('column', 1);
	table.insertLine('row', maxSheetCells);
	table.insertLine('column', -1);
	assert.equal(table.version.get(), version);
	table.setConditionalFormats([]);
	table.toggleProtection(table.sheet);
	const before = structuredClone(table.content);
	table.insertLine('column', 0);
	table.insertLine('row', 3);
	assert.deepEqual(table.content, before);
});

test('Sheet deletion contracts ranges in either direction and moves saved column widths', () => {
	const table = new WorkbookModel('test', 'sheet', [
		['', '', '=SUM(A2:A4)', '=SUM(B4:B2)', '=SUM(A2:B2)'],
		['1', '5', '', '', ''], ['2', '6', '', '', ''], ['3', '7', '', '', ''],
	], undefined, () => { });
	table.setColumnWidth(0, 123);
	table.setColumnWidth(1, 145);
	table.deleteLine('row', 1);
	assert.deepEqual(table.rows[0].slice(2), ['=SUM(A2:A3)', '=SUM(B3:B2)', '=SUM(#REF!)']);
	table.deleteLine('column', 0);
	assert.deepEqual(table.sheet.widths, { 0: 145 });
	assert.equal(isWorkbook(table.content), true);
	assert.equal(new SheetCalculation(table.rows).display(0, 2), '13');
	table.setColumnWidth(0, 104);
	assert.equal(Array.isArray(table.content), true);
});

test('Sheet merges keep hidden formulas and values, and round-trip alongside both alignment axes', () => {
	const rows = [['Header', '=A2*2'], ['12', '13']];
	const table = new WorkbookModel('merge', 'sheet', structuredClone(rows), undefined, () => { });
	const block = { top: 0, left: 0, bottom: 1, right: 1 };
	table.merge(block, 'all');
	table.setFormats({ A1: CellFormat.Center | CellFormat.Bottom });
	assert.equal(isWorkbook(table.content), true);
	const copy = new WorkbookModel('copy', 'sheet', structuredClone(table.content), undefined, () => { });
	assert.deepEqual(copy.merges.at(1, 1), block);
	assert.equal(copy.sheet.formats.A1, CellFormat.Center | CellFormat.Bottom);
	copy.merge(block, 'horizontal');
	assert.deepEqual(copy.merges.anchor({ row: 1, column: 1 }), { row: 1, column: 0 });
	copy.merge(block, 'vertical');
	assert.deepEqual(copy.merges.anchor({ row: 1, column: 1 }), { row: 0, column: 1 });
	copy.merge(block, 'unmerge');
	assert.deepEqual(copy.rows, rows);
	assert.equal(new SheetCalculation(copy.rows).display(0, 1), '24');
	assert.equal(copy.merges.at(1, 1), undefined);
	assert.deepEqual(table.merges.at(1, 1), block);
});

test('Sheet merge selections expand across adjacent merges and shrink after deleting rows or columns', () => {
	const table = new WorkbookModel('merge', 'sheet', [['']], undefined, () => { });
	table.merge({ top: 1, left: 1, bottom: 3, right: 2 }, 'all');
	table.merge({ top: 2, left: 3, bottom: 4, right: 3 }, 'all');
	const expanded = table.merges.expand({ top: 1, left: 2, bottom: 1, right: 3 });
	assert.deepEqual(expanded, { top: 1, left: 1, bottom: 4, right: 3 });
	table.merge(expanded, 'all');
	assert.deepEqual(table.sheet.merges, [expanded]);
	table.deleteLine('column', 0);
	table.deleteLine('row', 2);
	assert.deepEqual(table.sheet.merges, [{ top: 1, left: 0, bottom: 3, right: 2 }]);
	table.deleteLine('row', 1);
	table.deleteLine('row', 1);
	table.deleteLine('column', 1);
	table.deleteLine('column', 0);
	assert.equal(table.merges.at(1, 0), undefined);
	assert.equal(Array.isArray(table.content), true);
});

test('Sheet restore rejects overlapping, malformed and oversized merged ranges', () => {
	const table = new WorkbookModel('merge', 'sheet', [['a', 'b'], ['c', 'd']], undefined, () => { });
	const area = { top: 0, left: 0, bottom: 1, right: 1 };
	const valid = (merges: unknown) => isWorkbook({ activeSheet: 0, sheets: [{ ...table.sheet, merges }] });
	assert.equal(valid(undefined), true);
	assert.equal(valid([area]), true);
	assert.equal(valid([area, { ...area, bottom: 0 }]), false);
	assert.equal(valid([{ ...area, top: -1 }]), false);
	assert.equal(valid([{ ...area, left: 0.5 }]), false);
	assert.equal(valid([{ ...area, bottom: 0, right: 0 }]), false);
	assert.equal(valid([{ ...area, bottom: 1_000_000 }]), false);
});

test('Sheet conditional formats compare calculated numbers, text, errors, duplicates and blanks in priority order', () => {
	const rows = [['=1/2', '0.5', 'Blue', 'BLUE', '=0/0', '', '250', '1']];
	const range = parseSheetRange('A1:H1')!;
	const rule = (condition: Extract<ConditionalFormat, { kind: 'highlight'; }>['condition'], value?: string, upper?: string): ConditionalFormat =>
		({ kind: 'highlight', range, color: '#112233', condition, value, upper });
	const matches = (format: ConditionalFormat) => {
		using rules = new SheetRules([format], new SheetCalculation(rows), 1, 8);
		return rows[0].flatMap((_, index) => rules.style(0, index) ? [index] : []);
	};
	assert.deepEqual(matches(rule('equal', '50%')), [0, 1]);
	assert.deepEqual(matches(rule('between', '0.5', '1')), [0, 1, 7]);
	assert.deepEqual(matches(rule('contains', 'lu')), [2, 3]);
	assert.deepEqual(matches(rule('duplicate')), [0, 1, 2, 3]);
	assert.deepEqual(matches(rule('blank')), [5]);
	assert.deepEqual(matches(rule('error')), [4]);
	assert.deepEqual(matches(rule('maximum')), [6]);
	assert.deepEqual(matches(rule('minimum')), [0, 1]);
	using rules = new SheetRules([rule('less', '1'), { ...rule('notBlank'), color: '#445566' }], new SheetCalculation(rows), 1, 8);
	assert.equal(rules.style(0, 0)?.fill, '#112233');
	assert.equal(rules.style(0, 2)?.fill, '#445566');
	assert.equal(rules.style(1, 0), undefined);
	assert.equal(parseDisplayNumber(' -20% '), -0.2);
	assert.equal(parseCellNumber(' -20% '), undefined);
	assert.equal(parseCellNumber(' +.2E2 '), 20);
	for (const text of ['', '1e999', '1 %', '0x12', '5%%']) assert.equal(parseDisplayNumber(text), undefined);
});

test('Conditional formats index clipped ranges from the first selected cell', () => {
	const rows = [['', 'outside', ''], ['', '50%', 'one'], ['', 'ONE', '0.5'], ['', 'outside', '']];
	const range = parseSheetRange('B2:D6')!;
	using rules = new SheetRules([{ kind: 'highlight', range, color: '#112233', condition: 'duplicate' }], new SheetCalculation(rows), 4, 3);
	for (const row of [1, 2]) for (const column of [1, 2]) assert.equal(rules.style(row, column)?.fill, '#112233');
	assert.equal(rules.style(3, 1), undefined);
	assert.equal(rules.style(1, 3), undefined);
});

test('Sheet scales interpolate and bars use a shared zero including negative values', () => {
	const rows = [['-5'], ['0'], ['=5+0'], ['text']];
	const range = parseSheetRange('A1:A4')!;
	const calculate = (format: ConditionalFormat) => new SheetRules([format], new SheetCalculation(rows), 4, 1);
	using scale = calculate({ kind: 'colorScale', range, low: '#aa0000', middle: '#ffaa00', color: '#008800' });
	assert.deepEqual(rows.map((_, index) => scale.style(index, 0)?.fill), ['#aa0000', '#ffaa00', '#008800', undefined]);
	using bar = calculate({ kind: 'dataBar', range, color: '#000000' });
	assert.deepEqual(bar.style(0, 0)?.bar, { color: '#000000', from: 0, to: 50 });
	assert.deepEqual(bar.style(2, 0)?.bar, { color: '#000000', from: 50, to: 100 });
	assert.equal(bar.style(3, 0), undefined);
	const single = { ...range, top: 2, bottom: 2 };
	using singleBar = calculate({ kind: 'dataBar', range: single, maximum: 10, color: '#000000' });
	using singleScale = calculate({ kind: 'colorScale', range: single, low: '#000000', color: '#ffffff' });
	assert.equal(singleBar.style(2, 0)?.bar?.to, 50);
	assert.equal(singleScale.style(2, 0)?.fill, '#808080');
});

test('Sheet rule ranges survive persistence and shrink or disappear with their rows and columns', () => {
	const table = new WorkbookModel('rules', 'sheet', [['1', '2'], ['3', '4']], undefined, () => { });
	assert.equal(parseSheetRange('A1:Z999999'), undefined);
	assert.equal(parseSheetRange('C3:'), undefined);
	const range = parseSheetRange(' b2 : b1 ')!;
	assert.deepEqual(range, { top: 0, bottom: 1, left: 1, right: 1 });
	const rule = { range, color: '#ffffaa', kind: 'highlight', condition: 'blank' } as const;
	for (const bad of [{ condition: 'greater' }, { condition: 'unknown' }, { color: 'red' }, { range: {} }, { kind: 'dataBar', maximum: 0 }]) {
		assert.equal(validConditionalFormat({ ...rule, ...bad }, 100), false);
	}
	table.setConditionalFormats([rule]);
	assert.ok(isWorkbook(table.content));
	const copy = new WorkbookModel('copy', 'sheet', structuredClone(table.content), undefined, () => { });
	copy.addSheet();
	assert.equal(copy.sheet.conditionalFormats, undefined);
	copy.deleteSheet();
	copy.deleteLine('row', 0);
	assert.deepEqual(copy.sheet.conditionalFormats, [{ ...rule, range: parseSheetRange('B1') }]);
	copy.deleteLine('column', 1);
	assert.equal(copy.sheet.conditionalFormats, undefined);
	assert.deepEqual(copy.content, [['3']]);
});

test('Chart selection expands only a single cell and computes formula values before plotting', () => {
	const rows = [['Name', 'Budget', 'Share', '', 'Other'], ['One', '10', '40%', '', '5'], ['Two', '=B2*2', '60%', '', '6']];
	const range = parseSheetRange('A1:C3')!;
	assert.deepEqual(chartRange(rows, parseSheetRange('B2')!), range);
	assert.deepEqual(chartRange(rows, parseSheetRange('C1:C3')!), parseSheetRange('C1:C3'));
	assert.deepEqual(chartRange(rows, parseSheetRange('D1')!), parseSheetRange('D1'));
	const chart = chartData(new SheetCalculation(rows), range);
	assert.ok(typeof chart !== 'string');
	assert.equal(chart.type, 'bar');
	assert.deepEqual(chart.labels, ['One', 'Two']);
	assert.deepEqual(chart.series, [{ name: 'Budget', values: [10, 20] }, { name: 'Share', values: [0.4, 0.6], percent: true }]);
	const percentages = chartData(new SheetCalculation([['=3/5']]), parseSheetRange('A1')!, 'progress', { A1: CellFormat.Percent });
	assert.ok(typeof percentages !== 'string');
	assert.deepEqual(percentages.series[0], { name: 'A', values: [0.6], percent: true });
	assert.equal(chartData(new SheetCalculation(rows), parseSheetRange('A1:A3')!, 'line'), 'numeric');
	assert.equal(chartData(new SheetCalculation([['10'], ['-1']]), parseSheetRange('A1:A2')!, 'pie'), 'positive');
});

test('Quick charts recognize time axes and status boards and reject inverted intervals', () => {
	const table = [['Task', 'Start', 'End'], ['A', '2026-12-01', '2026-12-05'], ['B', '2026-12-03', '2026-12-06']];
	const range = parseSheetRange('A1:C3')!;
	const data = chartData(new SheetCalculation(table), range);
	assert.ok(typeof data !== 'string');
	assert.equal(data.type, 'timeline');
	assert.equal(data.series[1].values[0]! - data.series[0].values[0]!, 4);
	table[1][2] = '2026-11-01';
	assert.equal(chartData(new SheetCalculation(table), range, 'timeline'), 'dates');
	const board = chartData(new SheetCalculation([['名称', '状态'], ['A', '进行中'], ['B', '完成']]), parseSheetRange('A1:B3')!);
	assert.ok(typeof board !== 'string');
	assert.equal(board.type, 'board');
	assert.deepEqual(board.labels, ['A', 'B']);
	const line = chartData(new SheetCalculation([['Date', 'Value'], ['2026-12-01', '10'], ['2026-12-02', '15']]), parseSheetRange('A1:B3')!);
	assert.ok(typeof line !== 'string');
	assert.equal(line.type, 'line');
});

test('Charts round-trip in a worksheet, follow deleted lines, and keep invalid frames out of a workbook', () => {
	const model = new WorkbookModel('chart', 'sheet', [['A', '2'], ['B', '3'], ['C', '4']], undefined, () => { });
	const chart = { type: 'bar', title: 'Views', range: parseSheetRange('B2:B3')!, x: 100, y: 150, width: 400, height: 250 } as const;
	model.setCharts([chart]);
	assert.ok(isWorkbook(model.content));
	for (const invalid of [{ type: 'unknown' }, { x: -1 }, { width: Infinity }, { height: 0 }, { range: { top: 2 } }]) {
		const sheet = { ...model.sheet, charts: [{ ...chart, ...invalid }] };
		assert.equal(isWorkbook({ sheets: [sheet], activeSheet: 0 }), false);
	}
	const copy = new WorkbookModel('copy', 'sheet', structuredClone(model.content), undefined, () => { });
	assert.deepEqual(copy.sheet.charts, [chart]);
	copy.addSheet();
	assert.equal(copy.sheets[1].charts, undefined);
	copy.deleteSheet();
	copy.deleteLine('row', 0);
	assert.deepEqual(copy.sheet.charts?.[0].range, parseSheetRange('B1:B2'));
	copy.deleteLine('column', 1);
	assert.deepEqual(copy.content, [['B'], ['C']]);
});

test('Custom masks localize numeric fields and calendar names without changing quoted labels', () => {
	const numbers = new SheetNumbers({ locale: 'de-DE', timeZone: 'UTC' });
	const show = (value: string, pattern: string) => numbers.display(value, { kind: 'custom', pattern });
	assert.equal(show('1234.5', '#,##0.00'), '1.234,50');
	assert.equal(show('1234', '0.00E+00'), '1,23E+03');
	assert.equal(show('15.03.2026', 'dddd, d. mmmm yyyy'), 'Sonntag, 15. März 2026');
	assert.equal(show('15 März 2026', 'yyyy-mm-dd'), '2026-03-15');
	assert.equal(show('60', 'yyyy-mm-dd'), '1900-02-29');
	assert.equal(show('1.5', '[h]:mm:ss'), '36:00:00');
	assert.equal(show('03/04/2026', 'yyyy-mm-dd'), '2026-04-03');
	assert.equal(show('7', '000 "days"'), '007 days');
	assert.equal(show('ABC', '"sku-"@'), 'sku-ABC');
	assert.equal(show('#N/A', '"sku-"@'), undefined);
	assert.equal(validPattern('General'), true);
	assert.equal(validPattern('ss.0000000000'), false);
});
