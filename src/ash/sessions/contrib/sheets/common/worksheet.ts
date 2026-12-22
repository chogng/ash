import { isRecord } from '../../../../base/common/types.js';
import { deleteDropdownLines, validDropdowns, type SheetDropdown } from './sheetDropdowns.js';
import { validNumberFormat, validNumberSettings, type CellNumberFormat } from './numberFormats.js';
import { validChart, type SheetChart } from './sheetCharts.js';
import { validConditionalFormat, type ConditionalFormat } from './conditionalFormats.js';
import { deleteMergedLines, deleteRangeLines, validMerges, type SheetRange } from './sheetRanges.js';

export const maxSheetCells = 262_144;
export const columnWidth = { min: 48, default: 104, max: 800 };

export interface CellAddress { readonly row: number; readonly column: number; }

export function getColumnName(column: number): string {
	let name = '';
	for (let index = column + 1; index > 0; index = Math.floor((index - 1) / 26)) {
		name = String.fromCharCode(65 + (index - 1) % 26) + name;
	}
	return name;
}

export function cellName({ row, column }: CellAddress): string {
	return getColumnName(column) + (row + 1);
}

export function parseAddress(value: string): CellAddress | undefined {
	const match = /^([A-Z]{1,4})([1-9]\d{0,5})$/u.exec(value.trim().toUpperCase());
	if (!match) return undefined;
	let col = 0;
	for (const letter of match[1]) col = col * 26 + letter.charCodeAt(0) - 64;
	return { row: Number(match[2]) - 1, column: col - 1 };
}

/** Flags are stored only for cells that differ from the default style. */
export const enum CellFormat {
	Automatic = 0,
	Bold = 1,
	Italic = 2,
	Underline = 4,
	Left = 8,
	Center = 16,
	Right = 32,
	Percent = 64,
	Top = 128,
	Middle = 256,
	Bottom = 512,
	Wrap = 1024,
	Clip = 2048,
	Alignment = Left | Center | Right,
	VerticalAlignment = Top | Middle | Bottom,
	Wrapping = Wrap | Clip,
	FontSize = 0x7f << 12,
	Strikethrough = 1 << 19,
	BorderTop = 1 << 20,
	BorderRight = 1 << 21,
	BorderBottom = 1 << 22,
	BorderLeft = 1 << 23,
	Borders = BorderTop | BorderRight | BorderBottom | BorderLeft,
	All = Bold | Italic | Underline | Alignment | Percent | VerticalAlignment | Wrapping | FontSize | Strikethrough | Borders,
}

export const defaultFontSize = 10;
export const cellFontSizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];

/** Zero keeps the default size implicit in existing workbooks. Sizes are in points. */
export function fontSizeFormat(points: number): number {
	return points === defaultFontSize ? 0 : points << 12;
}

export function cellFontSize(flags: number): number {
	return ((flags & CellFormat.FontSize) >>> 12) || defaultFontSize;
}

function isCellFormat(flags: unknown): boolean {
	return typeof flags === 'number' && Number.isInteger(flags) && flags > 0 && flags <= CellFormat.All
		&& (flags & CellFormat.Wrapping) !== CellFormat.Wrapping && cellFontSizes.includes(cellFontSize(flags));
}

/** Explicit document colors are stored as #rrggbb or #rrggbbaa. Omitted channels inherit the sheet defaults. */
export interface CellColors {
	readonly text?: string;
	readonly fill?: string;
}

export function isColor(hex: unknown): hex is string {
	return typeof hex === 'string' && /^#[\da-f]{6}(?:[\da-f]{2})?$/iu.test(hex);
}

function isCellColors(value: unknown): value is CellColors {
	return isRecord(value) && (value.text !== undefined || value.fill !== undefined)
		&& Object.entries(value).every(([channel, hex]) => (channel === 'text' || channel === 'fill') && isColor(hex));
}

export const borderFlags = { top: CellFormat.BorderTop, right: CellFormat.BorderRight, bottom: CellFormat.BorderBottom, left: CellFormat.BorderLeft };
export type BorderSide = keyof typeof borderFlags;
export const borderSides = Object.keys(borderFlags) as BorderSide[];
export const borderLines = ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double'] as const;
export type BorderLine = typeof borderLines[number];
export interface BorderStroke {
	readonly line: BorderLine;
	readonly color?: string;
}
export type CellBorders = Partial<Record<BorderSide, BorderStroke>>;

function validBorders(value: unknown, flags: unknown): boolean {
	return typeof flags === 'number' && isRecord(value) && Object.keys(value).length > 0
		&& Object.entries(value).every(([side, stroke]) => Object.hasOwn(borderFlags, side) && !!(flags & borderFlags[side as BorderSide])
			&& isRecord(stroke) && borderLines.some(line => line === stroke.line)
			&& (stroke.color === undefined || isColor(stroke.color)));
}

export function parseSheetRange(input: string): SheetRange | undefined {
	const parts = input.split(':');
	const start = parseAddress(parts[0]);
	const end = parts.length === 1 ? start : parseAddress(parts[1]);
	if (parts.length > 2 || !start || !end) return undefined;
	const top = Math.min(start.row, end.row), bottom = Math.max(start.row, end.row);
	const left = Math.min(start.column, end.column), right = Math.max(start.column, end.column);
	return (bottom + 1) * (right + 1) <= maxSheetCells ? { top, bottom, left, right } : undefined;
}

export interface Worksheet {
	name: string;
	tabColor?: string;
	protected?: boolean;
	hidden?: boolean;
	rows: string[][];
	formats: Record<string, number>;
	colors?: Record<string, CellColors>;
	numberFormats?: Record<string, CellNumberFormat>;
	/** Thin automatic borders need only their side bits in formats. */
	borderStyles?: Record<string, CellBorders>;
	gridlines?: boolean;
	charts?: readonly SheetChart[];
	dropdowns?: readonly SheetDropdown[];
	conditionalFormats?: readonly ConditionalFormat[];
	widths: Record<number, number>;
	merges?: SheetRange[];
}

export interface Workbook {
	sheets: Worksheet[];
	activeSheet: number;
	locale?: string;
	timeZone?: string;
}

export type WorkbookContent = string[][] | Workbook;

export function isSheetRows(value: unknown): value is string[][] {
	if (!Array.isArray(value) || !Array.isArray(value[0]) || value[0].length === 0) return false;
	const width = value[0].length;
	return value.every(row => Array.isArray(row) && row.length === width && row.every(cell => typeof cell === 'string'));
}

export function isWorkbook(value: unknown): value is Workbook {
	if (!isRecord(value) || !Array.isArray(value.sheets) || typeof value.activeSheet !== 'number'
		|| !Number.isInteger(value.activeSheet) || !value.sheets[value.activeSheet] || value.sheets[value.activeSheet].hidden) return false;
	if (!validNumberSettings(value.locale, value.timeZone)) return false;
	const names = new Set<string>();
	return value.sheets.every((sheet: unknown) => {
		if (!isRecord(sheet) || typeof sheet.name !== 'string' || !sheet.name.trim() || names.has(sheet.name.toLowerCase())
			|| !isSheetRows(sheet.rows) || !isRecord(sheet.formats) || Array.isArray(sheet.formats)
			|| !isRecord(sheet.widths) || Array.isArray(sheet.widths)) return false;
		names.add(sheet.name.toLowerCase());
		const formats = sheet.formats;
		return (sheet.merges === undefined || (sheet.rows.length * sheet.rows[0].length <= maxSheetCells && validMerges(sheet.merges, sheet.rows.length, sheet.rows[0].length)))
			&& (sheet.gridlines === undefined || typeof sheet.gridlines === 'boolean')
			&& (sheet.tabColor === undefined || isColor(sheet.tabColor))
			&& (sheet.protected === undefined || typeof sheet.protected === 'boolean')
			&& (sheet.hidden === undefined || typeof sheet.hidden === 'boolean')
			&& (sheet.charts === undefined || Array.isArray(sheet.charts) && sheet.charts.every(chart => validChart(chart, maxSheetCells)))
			&& (sheet.dropdowns === undefined || validDropdowns(sheet.dropdowns, maxSheetCells))
			&& (sheet.conditionalFormats === undefined || Array.isArray(sheet.conditionalFormats)
				&& sheet.conditionalFormats.every(rule => validConditionalFormat(rule, maxSheetCells)))
			&& Object.entries(formats).every(([key, flags]) => parseAddress(key) && isCellFormat(flags))
			&& (sheet.borderStyles === undefined || isRecord(sheet.borderStyles)
				&& Object.entries(sheet.borderStyles).every(([key, borders]) => validBorders(borders, formats[key])))
			&& (sheet.numberFormats === undefined || isRecord(sheet.numberFormats) && !Array.isArray(sheet.numberFormats)
				&& Object.entries(sheet.numberFormats).every(([key, format]) => parseAddress(key) && validNumberFormat(format)))
			&& (sheet.colors === undefined || isRecord(sheet.colors)
				&& Object.entries(sheet.colors).every(([key, colors]) => parseAddress(key) && isCellColors(colors)))
			&& Object.entries(sheet.widths).every(([key, width]) => /^(0|[1-9]\d*)$/u.test(key) && Number(key) < maxSheetCells
				&& typeof width === 'number' && width >= columnWidth.min && width <= columnWidth.max);
	});
}

export function createWorksheet(rows: string[][] = [['']], name = 'Sheet1'): Worksheet {
	return { name, rows, formats: {}, widths: {} };
}

export function asWorkbook(content: WorkbookContent): Workbook {
	return Array.isArray(content) ? { activeSheet: 0, sheets: [createWorksheet(content)] } : content;
}

/** Structural edits from the grid and the bound tool use the same coordinates. */
export function deleteLines(sheet: Worksheet, axis: keyof CellAddress, index: number, count: number, adjustReferences: boolean): void {
	if (axis === 'row') sheet.rows.splice(index, count);
	else for (const row of sheet.rows) row.splice(index, count);
	if (!adjustReferences) return;
	if (sheet.merges) sheet.merges = deleteMergedLines(sheet.merges, axis, index, count);
	if (sheet.dropdowns) {
		sheet.dropdowns = deleteDropdownLines(sheet.dropdowns, axis, index, count);
		if (!sheet.dropdowns.length) delete sheet.dropdowns;
	}
	if (sheet.charts) {
		sheet.charts = sheet.charts.flatMap(chart => {
			const range = deleteRangeLines(chart.range, axis, index, count);
			return range ? [{ ...chart, range }] : [];
		});
		if (!sheet.charts.length) delete sheet.charts;
	}
	if (sheet.conditionalFormats) {
		sheet.conditionalFormats = sheet.conditionalFormats.flatMap(rule => {
			const range = deleteRangeLines(rule.range, axis, index, count);
			return range ? [{ ...rule, range }] : [];
		});
		if (!sheet.conditionalFormats.length) delete sheet.conditionalFormats;
	}
	if (axis === 'column') {
		const widths: Record<number, number> = {};
		for (const [key, width] of Object.entries(sheet.widths)) {
			const column = Number(key);
			if (column < index) widths[column] = width;
			else if (column >= index + count) widths[column - count] = width;
		}
		sheet.widths = widths;
	}
	const shift = (address: CellAddress) => {
		const position = address[axis];
		if (position < index) return cellName(address);
		if (position < index + count) return undefined;
		return cellName({ ...address, [axis]: position - count });
	};
	const shiftCells = <T>(cells: Record<string, T>): Record<string, T> => {
		const result: Record<string, T> = {};
		for (const [key, value] of Object.entries(cells)) {
			const next = shift(parseAddress(key)!);
			if (next) result[next] = value;
		}
		return result;
	};
	sheet.formats = shiftCells(sheet.formats);
	if (sheet.colors) sheet.colors = shiftCells(sheet.colors);
	if (sheet.numberFormats) sheet.numberFormats = shiftCells(sheet.numberFormats);
	if (sheet.borderStyles) sheet.borderStyles = shiftCells(sheet.borderStyles);
	for (const row of sheet.rows) {
		for (const [column, value] of row.entries()) {
			if (!value.startsWith('=')) continue;
			row[column] = value.replace(/\b([A-Za-z]{1,4}[1-9]\d{0,5})\b(?:\s*:\s*([A-Za-z]{1,4}[1-9]\d{0,5})\b)?/gu, (_, first: string, last?: string) => {
				const start = parseAddress(first)!;
				if (!last) return shift(start) ?? '#REF!';
				const end = parseAddress(last)!;
				const low = Math.min(start[axis], end[axis]);
				const high = Math.max(start[axis], end[axis]);
				if (low >= index && high < index + count) return '#REF!';
				// A deleted range endpoint contracts to the nearest surviving line.
				const endpoint = (address: CellAddress) => shift(address)
					?? cellName({ ...address, [axis]: address[axis] === low ? index : index - 1 });
				return endpoint(start) + ':' + endpoint(end);
			});
		}
	}
}
