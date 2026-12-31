import { utils, write } from '@e965/xlsx';
import { createZip, VSBuffer } from '../../../../sdk/builtin-editor/office.js';
import { XlsImportWorker } from '../../browser/excel/xlsImportWorker.js';
import { worksheet } from '../../browser/excel/worksheet.js';
import { office } from '../../browser/officePackage.js';

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationships = (body: string) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + body + '</Relationships>';
const rel = (id: string, type: string, path: string) => '<Relationship Id="' + id + '" Type="' + office + '/' + type + '" Target="' + path + '"/>';

export function readBinaryFixture(maxCells: number, maxCharacters: number) {
	const reader = new XlsImportWorker();
	const names = reader.$open(xlsFixture());
	const source = reader.$worksheet(names[1], maxCells, maxCharacters);
	if ('error' in source) throw new Error(source.error);
	return { names, sheet: worksheet(source) };
}

export function xlsFixture(large = false) {
	const book = utils.book_new();
	utils.book_append_sheet(book, utils.aoa_to_sheet([['First']]), '目录');
	const sheet = utils.aoa_to_sheet([['城市', '销量', '增长率', '完成'], ['杭州', 32, 0.125, true], [], ['=A1']]);
	sheet.C2.z = '0.00%';
	sheet['!merges'] = [utils.decode_range('A4:B4')];
	if (large) utils.sheet_add_aoa(sheet, [[1]], { origin: 'Z40000' });
	utils.book_append_sheet(book, sheet, '销售明细');
	return new Uint8Array(write(book, { type: 'array', bookType: 'biff8' }));
}

export function xlsmFixture(single = false) {
	const book = utils.book_new();
	// Exercise an actual macro-enabled package with an opaque, inert VBA part.
	book.vbaraw = new Uint8Array([0x41, 0x53, 0x48]);
	utils.book_append_sheet(book, utils.aoa_to_sheet([['Units', 'Total'], [12, { t: 'n', f: 'A2*5', v: 60 }]]), 'Sheet1');
	if (!single) utils.book_append_sheet(book, utils.aoa_to_sheet([[{ t: 'n', f: 'Sheet1!B2', v: 60 }]]), 'Summary');
	return new Uint8Array(write(book, { type: 'array', bookType: 'xlsm' }));
}

export function excelFixture(data: string, extra = '', date1904 = false) {
	const parts = {
		'_rels/.rels': relationships(rel('root', 'officeDocument', 'xl/workbook.xml')),
		'xl/workbook.xml': '<workbook xmlns="' + ns + '" xmlns:r="' + office + '"><workbookPr date1904="' + Number(date1904) + '"/><sheets><sheet name="First" r:id="a"/><sheet name="Budget" r:id="b"/></sheets></workbook>',
		'xl/_rels/workbook.xml.rels': relationships(rel('a', 'worksheet', 'worksheets/sheet2.xml') + rel('b', 'worksheet', '/xl/worksheets/sheet1.xml')
			+ rel('c', 'sharedStrings', 'sharedStrings.xml') + rel('d', 'styles', 'styles.xml')),
		'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + ns + '"><sheetData>' + data + '</sheetData>' + extra + '</worksheet>',
		'xl/worksheets/sheet2.xml': '<worksheet xmlns="' + ns + '"><sheetData/></worksheet>',
		'xl/sharedStrings.xml': '<sst xmlns="' + ns + '"><si><r><t>Unit</t></r><r><t>s</t></r></si></sst>',
		'xl/styles.xml': '<styleSheet xmlns="' + ns + '"><cellXfs><xf numFmtId="0"/><xf numFmtId="10"/><xf numFmtId="14"/><xf numFmtId="20"/><xf numFmtId="999" fontId="1" fillId="2" borderId="3"><alignment horizontal="center"/></xf></cellXfs></styleSheet>',
	};
	return createZip(Object.entries(parts).map(([path, value]) => ({ path, contents: VSBuffer.fromString(value) }))).buffer;
}
