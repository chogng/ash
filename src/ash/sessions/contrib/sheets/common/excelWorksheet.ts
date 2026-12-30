import { tokenize } from 'numfmt';
import { maxImportSize, maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import type { CellNumberFormat } from './sheetFormats.js';
import { isNumeric, type CellAddress } from './sheetCells.js';
import { supportsFormula } from './sheetFormula.js';
import { validMerges, type SheetRange, cellName } from './sheetRanges.js';
import { createWorksheet, type Worksheet } from './worksheet.js';

export interface ExcelCell extends CellAddress {
	readonly value: string;
	readonly formula?: string;
	readonly type: 'number' | 'text' | 'other';
	readonly format?: CellNumberFormat;
}

export type ExcelFormat = 'number' | 'font' | 'fill' | 'border' | 'alignment' | 'conditional' | 'dimensions';

export interface ImportedWorksheet {
	readonly sheet: Worksheet;
	readonly characters: number;
	readonly frozen: number;
	readonly examples: string[];
	readonly omitted: ExcelFormat[];
}

export type ExcelResult = ImportedWorksheet
	| { error: 'invalid' | 'size'; } | { error: 'missing'; address: string; };

function calendarDate(format: CellNumberFormat): boolean {
	return format.kind === 'date' || format.kind === 'dateTime'
		|| format.kind === 'custom' && tokenize(format.pattern).some(token => token.type === 'DATETIME' && /^[yd]/iu.test(token.raw));
}

/** Excel readers share grid limits, formula grammar and fallback to saved results. */
export function excelWorksheet(name: string, date1904: boolean, source: Iterable<ExcelCell>, merges: SheetRange[], omitted = new Set<ExcelFormat>()): ExcelResult {
	const sheet = createWorksheet([['']], name);
	const cells: { row: number; column: number; value: string; }[] = [];
	const dateFormats = new Map<CellNumberFormat, boolean>();
	const examples: string[] = [];
	let height = 1, width = 1, length = 0, frozen = 0;
	const fits = (row: number, column: number) => {
		height = Math.max(height, row + 1);
		width = Math.max(width, column + 1);
		return height * width <= maxSheetCells;
	};
	for (const cell of source) {
		const { row, column, type, formula } = cell;
		if (!fits(row, column) || cells.length >= maxSheetCells) return { error: 'size' };
		let { value, format } = cell;
		const expression = formula?.replace(/"(?:[^"]|"")*"|\$(?=[A-Z]|\d)/giu, token => token === '$' ? '' : token);
		if (expression && supportsFormula(expression)) {
			value = '=' + expression;
			if (format?.kind === 'text') format = undefined;
		} else {
			if (formula !== undefined) {
				if (!value) return { error: 'missing', address: cellName(cell) };
				frozen++;
				if (examples.length < 3) examples.push(cellName(cell));
			}
			if (type === 'number') {
				if (!isNumeric(value)) return { error: 'invalid' };
				// The grid uses the 1900 calendar. Time-only values and durations have no epoch.
				if (date1904 && format) {
					if (!dateFormats.has(format)) dateFormats.set(format, calendarDate(format));
					if (dateFormats.get(format)) value = String(Number(value) + 1462);
				}
			}
			if (type === 'text' || value.startsWith('=')) format = { kind: 'text' };
		}
		length += value.length;
		if (length > maxImportSize) return { error: 'size' };
		if (format) (sheet.numberFormats ??= {})[cellName(cell)] = format;
		cells.push({ row, column, value });
	}
	if (merges.length) {
		if (!merges.every(range => fits(range.bottom, range.right))) return { error: 'size' };
		if (!validMerges(merges, height, width)) return { error: 'invalid' };
		sheet.merges = merges;
	}
	sheet.rows = Array.from({ length: height }, () => Array<string>(width).fill(''));
	for (const { row, column, value } of cells) sheet.rows[row][column] = value;
	return { sheet, characters: length, frozen, examples, omitted: [...omitted] };
}
