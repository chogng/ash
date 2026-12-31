import { loadSheetRuntime } from '../../browser/sheetRuntime.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { translateFormula, SheetCalculation } from '../../common/sheetFormula.js';
import { importExcelWorksheet } from '../../common/importExcelWorksheet.js';
import { importExcel } from '../../browser/sheetImport.js';
import { isWorkbook } from '../../common/worksheet.js';
import { maxTableCells, maxImportSize } from '../../../../common/delimitedText.js';
import { excelFixture, readBinaryFixture, xlsmFixture } from '../../../../../../../extensions/office/test/browser/excelFixture.js';

async function read(bytes: Uint8Array, cancel = false) {
	const dom = new JSDOM();
	try {
		const result = await importExcel(bytes, dom.window.document, new AbortController().signal, async items => {
			assert.deepEqual(items, ['First', 'Budget']);
			return cancel ? undefined : [items[1]];
		});
		return result?.[0];
	} finally { dom.window.close(); }
}

test('XLS import reads a selected binary worksheet with Chinese labels, formats, literal text and merges', async () => {
	await loadSheetRuntime();
	const { names, sheet } = readBinaryFixture(maxTableCells, maxImportSize);
	assert.deepEqual(names, ['目录', '销售明细']);
	const result = importExcelWorksheet(names[1], sheet);
	assert.ok('sheet' in result);
	assert.deepEqual(result.sheet.rows, [['城市', '销量', '增长率', '完成'], ['杭州', '32', '0.125', 'TRUE'], ['', '', '', ''], ['=A1', '', '', '']]);
	assert.deepEqual(result.sheet.numberFormats?.C2, { kind: 'custom', pattern: '0.00%' });
	assert.deepEqual(result.sheet.numberFormats?.A4, { kind: 'text' });
	assert.deepEqual(result.sheet.merges, [{ top: 3, left: 0, bottom: 3, right: 1 }]);
	assert.ok(isWorkbook({ sheets: [result.sheet], activeSheet: 0 }));
});

test('Excel import follows relationships, preserves sparse cells, literal text, formats, formulas and merges', async () => {
	const file = excelFixture('<row><c t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>=1+2</t></is></c></row>'
		+ '<row r="3"><c r="A3"><v>7</v></c><c r="B3" s="1"><v>0.5</v></c><c r="C3"><f>$A$3*B3</f><v>3.5</v></c>'
		+ '<c r="D3"><f>First!A1</f><v>19</v></c><c r="E3" t="b"><v>1</v></c></row>', '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>');
	const result = await read(file);
	assert.ok(result);
	assert.equal(result.sheet.name, 'Budget');
	assert.deepEqual(result.sheet.rows, [['Units', '', '=1+2', '', ''], ['', '', '', '', ''], ['7', '0.5', '=$A$3*B3', '19', 'TRUE']]);
	assert.deepEqual(result.sheet.numberFormats?.C1, { kind: 'text' });
	assert.deepEqual(result.sheet.numberFormats?.B3, { kind: 'percent', decimals: 2 });
	assert.equal(result.frozen, 1);
	assert.equal(result.sheet.merges?.length, 1);
	assert.ok(isWorkbook({ sheets: [result.sheet], activeSheet: 0 }));
	assert.equal(await read(file, true), undefined);
});

test('Excel import converts dates from the 1904 calendar without shifting times or ordinary numbers', async () => {
	const file = excelFixture('<row><c s="2"><v>1</v></c><c s="3"><v>0.5</v></c><c><v>2</v></c></row>', '', true);
	assert.deepEqual((await read(file))?.sheet.rows, [['1463', '0.5', '2']]);
});

test('Excel import preserves supported calls and dollar signs inside text', async () => {
	const result = await read(excelFixture('<row><c><v>3</v></c><c><f>IF($A$1,ROUND(A1,1),"$5")</f></c></row>'));
	assert.deepEqual(result?.sheet.rows, [['3', '=IF($A$1,ROUND(A1,1),"$5")']]);
	assert.equal(result?.frozen, 0);
});

test('Excel references keep their anchors when calculated and filled in Sheets', async () => {
	const result = await read(excelFixture('<row><c><v>3</v></c><c><f>$A$1+A1</f></c></row><row><c><v>10</v></c></row>'));
	assert.ok(result);
	const rows = result.sheet.rows;
	assert.equal(rows[0][1], '=$A$1+A1');
	rows[1][1] = translateFormula(rows[0][1], 1, 0);
	assert.equal(rows[1][1], '=$A$1+A2');
	using calculation = SheetCalculation.forSheet(result.sheet);
	assert.equal(calculation.display(1, 1), '13');
	assert.equal(translateFormula('=SUM($A1:B$2)+$C$3+"$A1"', 1, 1), '=SUM($A2:C$2)+$C$3+"$A1"');
});

test('Excel import rejects invalid files, expansion past the grid limit and unsupported formulas without saved values', async () => {
	await assert.rejects(read(new Uint8Array(4)));
	await assert.rejects(read(excelFixture('<row r="40000"><c r="Z40000"><v>1</v></c></row>')), /262,144/);
	await assert.rejects(read(excelFixture('<row><c><f>UNKNOWN(A1,1,0)</f></c></row>')), /A1/);
	await assert.rejects(read(excelFixture('<row><c t="s"><v>3</v></c></row>')));
});

test('XLSM skips VBA only on the macro-enabled path, preserves workbook order and skips the picker for a single sheet', async () => {
	const dom = new JSDOM();
	try {
		const owner = dom.window.document;
		const signal = new AbortController().signal;
		const bytes = xlsmFixture();
		await assert.rejects(importExcel(bytes, owner, signal, async names => names));
		const results = await importExcel(bytes, owner, signal, async names => [...names].reverse(), 'xlsm');
		assert.deepEqual(results?.map(item => item.sheet.name), ['Sheet1', 'Summary']);
		assert.deepEqual(results?.[0].sheet.rows, [['Units', 'Total'], ['12', '=A2*5']]);
		assert.deepEqual(results?.[1].sheet.rows, [['60']]);
		assert.equal(results?.[1].frozen, 1);
		assert.deepEqual(results?.[1].examples, ['A1']);
		const single = await importExcel(xlsmFixture(true), owner, signal, async () => assert.fail('unexpected picker'), 'xlsm');
		assert.equal(single?.length, 1);
	} finally { dom.window.close(); }
});

test('Excel skips extraction and checksum work for worksheets outside the selection', async () => {
	const file = excelFixture('<row><c><v>123456789</v></c></row>');
	const offset = Buffer.from(file).indexOf('123456789');
	assert.ok(offset >= 0);
	file[offset] ^= 1;
	const dom = new JSDOM();
	try {
		const owner = dom.window.document, signal = new AbortController().signal;
		const first = await importExcel(file, owner, signal, async () => ['First']);
		assert.deepEqual(first?.map(item => item.sheet.name), ['First']);
		await assert.rejects(importExcel(file, owner, signal, async () => ['Budget']), /Could not read/);
	} finally { dom.window.close(); }
});

test('Excel imports only selected sheets and rejects an entire batch if a later sheet is invalid', async () => {
	const dom = new JSDOM();
	try {
		const file = excelFixture('<row><c><f>First!A1</f></c></row>');
		const owner = dom.window.document;
		const controller = new AbortController();
		const { signal } = controller;
		await assert.rejects(importExcel(file, owner, signal, async names => names), /Budget!A1/);
		const first = await importExcel(file, owner, signal, async () => ['First']);
		assert.deepEqual(first?.map(item => item.sheet.name), ['First']);
		assert.deepEqual(first?.[0].omitted, []);
		assert.equal(await importExcel(file, owner, signal, async () => []), undefined);
		assert.equal(await importExcel(file, owner, signal, async names => {
			controller.abort();
			return names;
		}), undefined);
	} finally { dom.window.close(); }
});

test('Excel reports only formatting used in a selected worksheet and bounds the formula examples', async () => {
	const data = '<row ht="30">' + '<c s="4"><f>First!A1</f><v>0</v></c>'.repeat(5) + '</row>';
	const result = await read(excelFixture(data, '<conditionalFormatting sqref="A1:E1"/>'));
	assert.deepEqual(result?.omitted.sort(), ['alignment', 'border', 'conditional', 'dimensions', 'fill', 'font', 'number']);
	assert.equal(result?.frozen, 5);
	assert.deepEqual(result?.examples, ['A1', 'B1', 'C1']);
});

test('Sheets collects skipped formats after reading cells without changing the Excel source', async () => {
	await loadSheetRuntime();
	const omitted = new Set<'fill'>();
	function* cells() {
		yield { row: 0, column: 0, value: '1', type: 'number', format: { kind: 'custom', pattern: '' } } as const;
		omitted.add('fill');
	}
	const merges = [{ top: 0, left: 0, bottom: 0, right: 1 }];
	const result = importExcelWorksheet('Budget', { cells: cells(), merges, omitted });
	assert.ok('sheet' in result);
	assert.deepEqual(result.omitted, ['fill', 'number']);
	assert.deepEqual([...omitted], ['fill']);
	assert.notEqual(result.sheet.merges, merges);
});

test('Custom Excel masks shift months in 1904 workbooks and preserve minutes and literal labels', () => {
	const cells = ['mmmm', 'mm:ss', '[h]:mm', '0 "days"', 'yyyy-mm-dd'].map((pattern, column) => ({
		row: 0, column, value: '1', type: 'number' as const, format: { kind: 'custom' as const, pattern },
	}));
	const result = importExcelWorksheet('Calendar', { calendarSerial: value => value + 1462, cells, merges: [], omitted: new Set() });
	assert.ok('sheet' in result);
	assert.deepEqual(result.sheet.rows, [['1463', '1', '1', '1', '1463']]);
});
