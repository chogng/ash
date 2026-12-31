import type { ExcelCell, ExcelFormat, ExcelWorksheet } from '../../../../../../extensions/office/common/api.js';
import { maxImportSize, maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import { calendarDate, type CellNumberFormat, validPattern } from './sheetFormats.js';
import { isNumeric, validMerges, cellName } from './sheetCells.js';
import { supportsFormula } from './sheetFormula.js';
import { createWorksheet, type Worksheet } from './worksheet.js';

export interface ImportedWorksheet {
	readonly sheet: Worksheet;
	readonly characters: number;
	readonly frozen: number;
	readonly examples: string[];
	readonly omitted: ExcelFormat[];
}

export type ExcelResult = ImportedWorksheet
	| { error: 'invalid' | 'size'; } | { error: 'missing'; address: string; };

/** Build a native worksheet using Sheets' grid limits, formula support and format rules. */
export function importExcelWorksheet(name: string, { cells: source, merges, omitted, calendarSerial }: ExcelWorksheet): ExcelResult {
	const sheet = createWorksheet([['']], name);
	const cells: { row: number; column: number; value: string; }[] = [];
	const formats = new Map<ExcelCell['format'], CellNumberFormat | undefined>();
	const dateFormats = new Map<CellNumberFormat, boolean>();
	const examples: string[] = [];
	let skippedNumberFormat = false;
	let height = 1, width = 1, length = 0, frozen = 0;
	const fits = (row: number, column: number) => {
		height = Math.max(height, row + 1);
		width = Math.max(width, column + 1);
		return height * width <= maxSheetCells;
	};
	for (const cell of source) {
		const { row, column, type, formula } = cell;
		if (!fits(row, column) || cells.length >= maxSheetCells) return { error: 'size' };
		let { value } = cell;
		if (!formats.has(cell.format)) {
			if (cell.format?.kind === 'custom') {
				const { pattern, fallback } = cell.format;
				const format = validPattern(pattern) ? { kind: 'custom' as const, pattern } : fallback;
				if (!format) skippedNumberFormat = true;
				formats.set(cell.format, format);
			} else formats.set(cell.format, cell.format);
		}
		let format = formats.get(cell.format);
		if (formula && supportsFormula(formula)) {
			value = '=' + formula;
			if (format?.kind === 'text') format = undefined;
		} else {
			if (formula !== undefined) {
				if (!value) return { error: 'missing', address: cellName(cell) };
				frozen++;
				if (examples.length < 3) examples.push(cellName(cell));
			}
			if (type === 'number') {
				if (!isNumeric(value)) return { error: 'invalid' };
				// Apply the workbook calendar only to dates, keeping times and durations unchanged.
				if (calendarSerial && format) {
					if (!dateFormats.has(format)) dateFormats.set(format, calendarDate(format));
					if (dateFormats.get(format)) value = String(calendarSerial(Number(value)));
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
		sheet.merges = [...merges];
	}
	sheet.rows = Array.from({ length: height }, () => Array<string>(width).fill(''));
	for (const { row, column, value } of cells) sheet.rows[row][column] = value;
	const skipped = [...omitted];
	if (skippedNumberFormat && !omitted.has('number')) skipped.push('number');
	return { sheet, characters: length, frozen, examples, omitted: skipped };
}
