import { isCommentThread, type ResourceCommentThread } from '../../../../platform/comments/common/comments.js';
import { isRecord } from '../../../../base/common/types.js';
import { deleteDropdownLines, validDropdowns, type SheetDropdown } from './sheetDropdowns.js';
import { validNumberFormat, validNumberSettings, type CellNumberFormat } from './numberFormats.js';
import { validChart, type SheetChart } from './sheetCharts.js';
import { validConditionalFormat, type ConditionalFormat } from './conditionalFormats.js';
import { deleteMergedLines, deleteRangeLines, intersects, validMerges, validSheetRange, type SheetRange } from './sheetRanges.js';
import { getColumnName, isTableRows as isSheetRows, maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import { formulaReference, isNumeric, type CellAddress } from './sheetCells.js';
export { getColumnName, isSheetRows, maxSheetCells, type CellAddress };

export const columnWidth = { min: 48, default: 104, max: 800 };
export const rowHeight = { min: 18, default: 28, max: 800 };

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

export function rangeLabel({ top, left, bottom, right }: SheetRange): string {
	const from = cellName({ row: top, column: left });
	return top === bottom && left === right ? from : from + ':' + cellName({ row: bottom, column: right });
}

export function fitsSheet(sheet: Worksheet, row: number, column: number): boolean {
	return Math.max(row + 1, sheet.rows.length) * Math.max(column + 1, sheet.rows[0].length) <= maxSheetCells;
}

export interface NamedRange {
	readonly name: string;
	readonly range: SheetRange;
}

export function validRangeName(name: string): boolean {
	return name.length <= 100 && /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name) && !parseAddress(name);
}

export function validNamedRanges(value: unknown): value is NamedRange[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	for (const entry of value) {
		if (!isRecord(entry) || typeof entry.name !== 'string' || !validRangeName(entry.name) || !validSheetRange(entry.range, maxSheetCells)) return false;
		const key = entry.name.toUpperCase();
		if (seen.has(key)) return false;
		seen.add(key);
	}
	return true;
}

export interface DynamicSheet {
	result?: string;
	/** Original values keyed by the cells driving the result. */
	inputs: Record<string, string>;
}

export interface Worksheet {
	dynamic?: DynamicSheet;
	name: string;
	tabColor?: string;
	protected?: boolean;
	protectedRanges?: readonly SheetRange[];
	links?: Record<string, string>;
	frozen?: { rows: number; columns: number; };
	hidden?: boolean;
	rows: string[][];
	formats: Record<string, number>;
	comments?: Record<string, ResourceCommentThread>;
	colors?: Record<string, CellColors>;
	numberFormats?: Record<string, CellNumberFormat>;
	/** Thin automatic borders need only their side bits in formats. */
	borderStyles?: Record<string, CellBorders>;
	gridlines?: boolean;
	namedRanges?: readonly NamedRange[];
	charts?: readonly SheetChart[];
	dropdowns?: readonly SheetDropdown[];
	conditionalFormats?: readonly ConditionalFormat[];
	widths: Record<number, number>;
	/** Absent rows follow their content, even when a manual height would have the same pixel value. */
	heights?: Record<number, number>;
	merges?: SheetRange[];
}

export function isProtected(sheet: Worksheet, range: SheetRange): boolean {
	return !!sheet.protected || !!sheet.protectedRanges?.some(locked => intersects(locked, range));
}

export function cellProtected(sheet: Worksheet, { row, column }: CellAddress): boolean {
	return isProtected(sheet, { top: row, bottom: row, left: column, right: column });
}

export function canDeleteLines(sheet: Worksheet, axis: keyof CellAddress, index: number, count: number): boolean {
	const end = index + count - 1;
	return !isProtected(sheet, axis === 'row'
		? { top: index, bottom: end, left: 0, right: maxSheetCells - 1 }
		: { top: 0, bottom: maxSheetCells - 1, left: index, right: end });
}

export function validCellLink(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	try {
		const url = new URL(value);
		return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' && !!url.pathname;
	} catch { return false; }
}

export interface Workbook {
	sheets: Worksheet[];
	activeSheet: number;
	locale?: string;
	timeZone?: string;
}

export type WorkbookContent = string[][] | Workbook;

function validSizes(sizes: unknown, { min, max }: { min: number; max: number; }): boolean {
	return isRecord(sizes) && !Array.isArray(sizes)
		&& Object.entries(sizes).every(([key, value]) => /^(0|[1-9]\d*)$/u.test(key) && Number(key) < maxSheetCells
			&& typeof value === 'number' && value >= min && value <= max);
}

function validDynamic(value: unknown, rows: string[][]): boolean {
	if (!isRecord(value) || !isRecord(value.inputs) || Array.isArray(value.inputs)) return false;
	const cell = (key: unknown) => {
		const address = typeof key === 'string' && parseAddress(key);
		return address && cellName(address) === key ? rows[address.row]?.[address.column] : undefined;
	};
	if (value.result === undefined) return Object.keys(value.inputs).length === 0;
	return !!cell(value.result)?.startsWith('=')
		&& Object.entries(value.inputs).every(([key, baseline]) => isNumeric(cell(key) ?? '') && typeof baseline === 'string' && isNumeric(baseline));
}

export function isWorkbook(value: unknown): value is Workbook {
	if (!isRecord(value) || !Array.isArray(value.sheets) || typeof value.activeSheet !== 'number'
		|| !Number.isInteger(value.activeSheet) || !value.sheets[value.activeSheet] || value.sheets[value.activeSheet].hidden) return false;
	if (!validNumberSettings(value.locale, value.timeZone)) return false;
	const names = new Set<string>();
	return value.sheets.every((sheet: unknown) => {
		if (!isRecord(sheet) || typeof sheet.name !== 'string' || !sheet.name.trim() || names.has(sheet.name.toLowerCase())
			|| !isSheetRows(sheet.rows) || !isRecord(sheet.formats) || Array.isArray(sheet.formats)) return false;
		names.add(sheet.name.toLowerCase());
		const formats = sheet.formats;
		return (sheet.merges === undefined || (sheet.rows.length * sheet.rows[0].length <= maxSheetCells && validMerges(sheet.merges, sheet.rows.length, sheet.rows[0].length)))
			&& (sheet.dynamic === undefined || validDynamic(sheet.dynamic, sheet.rows))
			&& (sheet.namedRanges === undefined || validNamedRanges(sheet.namedRanges))
			&& (sheet.gridlines === undefined || typeof sheet.gridlines === 'boolean')
			&& (sheet.tabColor === undefined || isColor(sheet.tabColor))
			&& (sheet.protected === undefined || typeof sheet.protected === 'boolean')
			&& (sheet.protectedRanges === undefined || Array.isArray(sheet.protectedRanges)
				&& sheet.protectedRanges.every((range: unknown) => validSheetRange(range, maxSheetCells)))
			&& (sheet.links === undefined || isRecord(sheet.links) && !Array.isArray(sheet.links)
				&& Object.entries(sheet.links).every(([key, link]) => {
					const at = parseAddress(key);
					return at && cellName(at) === key && (at.row + 1) * (at.column + 1) <= maxSheetCells && validCellLink(link);
				}))
			&& (sheet.frozen === undefined || isRecord(sheet.frozen) && [sheet.frozen.rows, sheet.frozen.columns].every(n =>
				typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < maxSheetCells))
			&& (sheet.hidden === undefined || typeof sheet.hidden === 'boolean')
			&& (sheet.charts === undefined || Array.isArray(sheet.charts) && sheet.charts.every(chart => validChart(chart, maxSheetCells)))
			&& (sheet.dropdowns === undefined || validDropdowns(sheet.dropdowns, maxSheetCells))
			&& (sheet.conditionalFormats === undefined || Array.isArray(sheet.conditionalFormats)
				&& sheet.conditionalFormats.every(rule => validConditionalFormat(rule, maxSheetCells)))
			&& (sheet.comments === undefined || isRecord(sheet.comments) && !Array.isArray(sheet.comments)
				&& Object.entries(sheet.comments).every(([key, thread]) => {
					const address = parseAddress(key);
					return address && cellName(address) === key && (address.row + 1) * (address.column + 1) <= maxSheetCells && isCommentThread(thread);
				}))
			&& Object.entries(formats).every(([key, flags]) => parseAddress(key) && isCellFormat(flags))
			&& (sheet.borderStyles === undefined || isRecord(sheet.borderStyles)
				&& Object.entries(sheet.borderStyles).every(([key, borders]) => validBorders(borders, formats[key])))
			&& (sheet.numberFormats === undefined || isRecord(sheet.numberFormats) && !Array.isArray(sheet.numberFormats)
				&& Object.entries(sheet.numberFormats).every(([key, format]) => parseAddress(key) && validNumberFormat(format)))
			&& (sheet.colors === undefined || isRecord(sheet.colors)
				&& Object.entries(sheet.colors).every(([key, colors]) => parseAddress(key) && isCellColors(colors)))
			&& validSizes(sheet.widths, columnWidth)
			&& (sheet.heights === undefined || validSizes(sheet.heights, rowHeight));
	});
}

export function createWorksheet(rows: string[][] = [['']], name = 'Sheet1'): Worksheet {
	return { name, rows, formats: {}, widths: {} };
}

export function asWorkbook(content: WorkbookContent): Workbook {
	return Array.isArray(content) ? { activeSheet: 0, sheets: [createWorksheet(content)] } : content;
}

/** Both ends move before a range. Inside it only the far edge moves. */
function insertRangeLine(range: SheetRange, axis: keyof CellAddress, index: number): SheetRange {
	const start = axis === 'row' ? 'top' : 'left';
	const end = axis === 'row' ? 'bottom' : 'right';
	if (index > range[end]) return range;
	return { ...range, [start]: range[start] + (index <= range[start] ? 1 : 0), [end]: range[end] + 1 };
}

export function canInsertLine(sheet: Worksheet, axis: keyof CellAddress, index: number, active?: CellAddress): boolean {
	if (sheet.protected || !Number.isInteger(index) || index < 0) return false;
	const height = sheet.rows.length, width = sheet.rows[0].length;
	const size = axis === 'row'
		? (Math.max(height, index) + 1) * Math.max(width, (active?.column ?? 0) + 1)
		: (Math.max(width, index) + 1) * Math.max(height, (active?.row ?? 0) + 1);
	const sizes = axis === 'column' ? sheet.widths : sheet.heights;
	if (size > maxSheetCells || sizes?.[maxSheetCells - 1] !== undefined) return false;
	// A range can extend beyond the stored cells.
	const fits = ({ range }: { range: SheetRange; }) => {
		const next = insertRangeLine(range, axis, index);
		return (next.bottom + 1) * (next.right + 1) <= maxSheetCells;
	};
	return (sheet.protectedRanges ?? []).every(range => fits({ range })) && (sheet.namedRanges ?? []).every(fits) && (sheet.charts ?? []).every(fits)
		&& (sheet.dropdowns ?? []).every(fits) && (sheet.conditionalFormats ?? []).every(fits);
}

export function insertLine(sheet: Worksheet, axis: keyof CellAddress, index: number, adjustReferences: boolean): void {
	// Empty grid cells are virtual until an edit reaches them.
	if (axis === 'row') {
		const width = sheet.rows[0].length;
		while (sheet.rows.length < index) sheet.rows.push(Array<string>(width).fill(''));
		sheet.rows.splice(index, 0, Array<string>(width).fill(''));
	} else {
		for (const row of sheet.rows) {
			while (row.length < index) row.push('');
			row.splice(index, 0, '');
		}
	}
	if (!adjustReferences) return;
	const expand = (range: SheetRange) => insertRangeLine(range, axis, index);
	if (sheet.merges) sheet.merges = sheet.merges.map(expand);
	if (sheet.protectedRanges) sheet.protectedRanges = sheet.protectedRanges.map(expand);
	if (sheet.namedRanges) sheet.namedRanges = sheet.namedRanges.map(item => ({ ...item, range: expand(item.range) }));
	if (sheet.dropdowns) sheet.dropdowns = sheet.dropdowns.map(list => ({ ...list, range: expand(list.range) }));
	if (sheet.charts) sheet.charts = sheet.charts.map(chart => ({ ...chart, range: expand(chart.range) }));
	if (sheet.conditionalFormats) sheet.conditionalFormats = sheet.conditionalFormats.map(rule => ({ ...rule, range: expand(rule.range) }));
	shiftCellReferences(sheet, axis, index, 0, 1);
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
	const contract = <T extends { range: SheetRange; }>(item: T) => {
		const range = deleteRangeLines(item.range, axis, index, count);
		return range ? [{ ...item, range }] : [];
	};
	if (sheet.protectedRanges) sheet.protectedRanges = sheet.protectedRanges.flatMap(range => deleteRangeLines(range, axis, index, count) ?? []);
	if (!sheet.protectedRanges?.length) delete sheet.protectedRanges;
	if (sheet.namedRanges) sheet.namedRanges = sheet.namedRanges.flatMap(contract);
	if (!sheet.namedRanges?.length) delete sheet.namedRanges;
	if (sheet.charts) sheet.charts = sheet.charts.flatMap(contract);
	if (!sheet.charts?.length) delete sheet.charts;
	if (sheet.conditionalFormats) sheet.conditionalFormats = sheet.conditionalFormats.flatMap(contract);
	if (!sheet.conditionalFormats?.length) delete sheet.conditionalFormats;
	shiftCellReferences(sheet, axis, index, count, 0);
}

function shiftCellReferences(sheet: Worksheet, axis: keyof CellAddress, index: number, removed: number, inserted: number): void {
	const shiftPosition = (position: number) => position < index ? position
		: position < index + removed ? undefined : position + inserted - removed;
	const sizes = axis === 'column' ? sheet.widths : sheet.heights;
	if (sizes) {
		const shifted: Record<number, number> = {};
		for (const [key, size] of Object.entries(sizes)) {
			const position = shiftPosition(Number(key));
			if (position !== undefined) shifted[position] = size;
		}
		if (axis === 'column') sheet.widths = shifted;
		else if (Object.keys(shifted).length) sheet.heights = shifted;
		else delete sheet.heights;
	}
	const shift = (address: CellAddress) => {
		const position = shiftPosition(address[axis]);
		return position === undefined ? undefined : cellName({ ...address, [axis]: position });
	};
	const shiftCells = <T>(cells: Record<string, T>): Record<string, T> => {
		const result: Record<string, T> = {};
		for (const [key, value] of Object.entries(cells)) {
			const next = shift(parseAddress(key)!);
			if (next) result[next] = value;
		}
		return result;
	};
	if (sheet.dynamic) {
		const dynamic = sheet.dynamic;
		if (dynamic.result) dynamic.result = shift(parseAddress(dynamic.result)!);
		dynamic.inputs = shiftCells(dynamic.inputs);
	}
	sheet.formats = shiftCells(sheet.formats);
	if (sheet.comments) sheet.comments = shiftCells(sheet.comments);
	if (sheet.links) sheet.links = shiftCells(sheet.links);
	if (sheet.colors) sheet.colors = shiftCells(sheet.colors);
	if (sheet.numberFormats) sheet.numberFormats = shiftCells(sheet.numberFormats);
	if (sheet.borderStyles) sheet.borderStyles = shiftCells(sheet.borderStyles);
	for (const [rowIndex, row] of sheet.rows.entries()) {
		for (const [column, value] of row.entries()) {
			if (!value.startsWith('=') || sheet.numberFormats?.[cellName({ row: rowIndex, column })]?.kind === 'text') continue;
			row[column] = value.replace(formulaReference, (token, first?: string, last?: string) => {
				if (!first) return token;
				const start = parseAddress(first)!;
				if (!last) return shift(start) ?? '#REF!';
				const end = parseAddress(last)!;
				const low = Math.min(start[axis], end[axis]);
				const high = Math.max(start[axis], end[axis]);
				if (low >= index && high < index + removed) return '#REF!';
				// A deleted range endpoint contracts to the nearest surviving line.
				const endpoint = (address: CellAddress) => shift(address)
					?? cellName({ ...address, [axis]: address[axis] === low ? index : index - 1 });
				return endpoint(start) + ':' + endpoint(end);
			});
		}
	}
}
