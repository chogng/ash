import { initSync } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc.js';
import { read, utils, type CellObject, type WorkBook, type WorkSheet } from '@e965/xlsx';
import { excelWorksheet, type ExcelCell, type ExcelFormat, type ExcelResult } from '../common/excelWorksheet.js';
import { type CellNumberFormat, validPattern } from '../common/sheetFormats.js';
import { parseAddress } from '../common/sheetCells.js';

function* cells(sheet: WorkSheet, omitted: Set<ExcelFormat>): Iterable<ExcelCell> {
	const formats = new Map<string, CellNumberFormat | undefined>();
	for (const key of Object.keys(sheet)) {
		if (key.startsWith('!')) continue;
		const address = parseAddress(key);
		if (!address) throw new Error('Invalid cell address');
		const cell: CellObject = sheet[key];
		if (cell.s?.patternType && cell.s.patternType !== 'none') omitted.add('fill');
		if (cell.t === 'z' || (cell.v == null && cell.f === undefined)) continue;
		const pattern = typeof cell.z === 'string' ? cell.z : 'General';
		if (!formats.has(pattern)) {
			const format = pattern === '@' ? { kind: 'text' } as const
				: pattern !== 'General' && validPattern(pattern) ? { kind: 'custom', pattern } as const : undefined;
			formats.set(pattern, format);
			if (pattern !== 'General' && !format) omitted.add('number');
		}
		const value = cell.t === 'e' ? utils.format_cell(cell) : cell.t === 'b' ? (cell.v ? 'TRUE' : 'FALSE') : String(cell.v ?? '');
		yield {
			...address, value, formula: cell.f, format: formats.get(pattern),
			type: cell.t === 'n' ? 'number' : cell.t === 's' ? 'text' : 'other',
		};
	}
}

/** Keep the binary workbook in one worker until all selected sheets have been read. */
export class XlsImportWorker {
	private book?: WorkBook;

	$open(bytes: Uint8Array, module: WebAssembly.Module): string[] {
		initSync({ module });
		// Restrict the general-purpose reader to compound files. Renamed CSV, HTML and ZIP files must fail.
		if (![0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, index) => bytes[index] === byte)) return [];
		const book = read(bytes, { type: 'array', cellFormula: true, cellNF: true, cellStyles: true, cellHTML: false, cellText: false, bookVBA: false });
		if (!book.Workbook?.Sheets) return [];
		this.book = book;
		return book.SheetNames.filter(name => {
			if (!name.trim() || !Object.hasOwn(book.Sheets, name)) return false;
			const type = book.Sheets[name]['!type'];
			return !type || type === 'sheet';
		});
	}

	$worksheet(name: string): ExcelResult {
		const book = this.book;
		if (!book || !Object.hasOwn(book.Sheets, name)) return { error: 'invalid' };
		const sheet = book.Sheets[name];
		const merges = (sheet['!merges'] ?? []).map(({ s, e }) => ({ top: s.r, left: s.c, bottom: e.r, right: e.c }));
		const omitted = new Set<ExcelFormat>();
		if (sheet['!cols']?.length || sheet['!rows']?.length) omitted.add('dimensions');
		return excelWorksheet(name, !!book.Workbook?.WBProps?.date1904, cells(sheet, omitted), merges, omitted);
	}
}
