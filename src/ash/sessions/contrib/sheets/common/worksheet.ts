import { LengthEdit } from '../../../../editor/common/core/edits/lengthEdit.js';
import { OffsetRange } from '../../../../editor/common/core/ranges/offsetRange.js';
import { isCellFormat, isCellColors, validBorders, isColor, type CellColors, type CellBorders, validNumberFormat, validNumberSettings, type CellNumberFormat } from './sheetFormats.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { cellName, cellRange, parseAddress, formulaAddress, formulaCellName, shiftSheetRange, isMultiCell, intersects, validMerges, validSheetRange, type SheetRange, formulaReference, isNumeric, type CellAddress, setTableCells, type SheetLineChange } from './sheetCells.js';
import { readableCellLink } from './sheetLinks.js';
import { isCommentThread, type ResourceCommentThread } from '../../../../platform/comments/common/comments.js';
import { isRecord } from '../../../../base/common/types.js';
import { validDropdowns, type SheetDropdown } from './sheetDropdowns.js';
import { validChart, type SheetChart } from './sheetCharts.js';
import { validConditionalFormat, type ConditionalFormat } from './sheetConditions.js';
import { isTableRows as isSheetRows, maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import { localize } from '../../../../nls.js';
import type { ArtifactSheetEdit } from '../../../../platform/agentHost/common/appServerApi.js';

export const columnWidth = { min: 48, default: 104, max: 800 };
export const rowHeight = { min: 18, default: 28, max: 800 };

export interface NamedRange {
	id?: string;
	readonly name: string;
	readonly range: SheetRange;
}

export function validRangeName(name: string): boolean {
	return name.length <= 100 && /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name) && !parseAddress(name);
}

export function validNamedRanges(value: unknown): value is NamedRange[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	const ids = new Set<string>();
	for (const entry of value) {
		if (!isRecord(entry) || typeof entry.name !== 'string' || !validRangeName(entry.name) || !validSheetRange(entry.range, maxSheetCells)) return false;
		if (entry.id !== undefined) {
			if (typeof entry.id !== 'string' || !isUUID(entry.id) || ids.has(entry.id)) return false;
			ids.add(entry.id);
		}
		const key = entry.name.toUpperCase();
		if (seen.has(key)) return false;
		seen.add(key);
	}
	return true;
}

interface DynamicSheet {
	result?: string;
	/** Original values keyed by the cells driving the result. */
	inputs: Record<string, string>;
}

export interface Worksheet {
	/** Allocated on first reference so plain worksheets keep their original storage format. */
	id?: string;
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

export function deletionProblem(sheet: Worksheet, axis: keyof CellAddress, index: number, count: number): 'invalid' | 'protected' | undefined {
	const length = axis === 'row' ? sheet.rows.length : sheet.rows[0].length;
	if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(count) || count <= 0
		|| count >= length || index + count > length) return 'invalid';
	const end = index + count - 1;
	return isProtected(sheet, axis === 'row'
		? { top: index, bottom: end, left: 0, right: maxSheetCells - 1 }
		: { top: 0, bottom: maxSheetCells - 1, left: index, right: end }) ? 'protected' : undefined;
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
	const ids = new Set<string>();
	return value.sheets.every((sheet: unknown) => {
		if (!isRecord(sheet) || typeof sheet.name !== 'string' || !sheet.name.trim() || names.has(sheet.name.toLowerCase())
			|| !isSheetRows(sheet.rows) || !isRecord(sheet.formats) || Array.isArray(sheet.formats)) return false;
		if (sheet.id !== undefined) {
			if (typeof sheet.id !== 'string' || !isUUID(sheet.id) || ids.has(sheet.id)) return false;
			ids.add(sheet.id);
		}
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
					return at && cellName(at) === key && (at.row + 1) * (at.column + 1) <= maxSheetCells && readableCellLink(link);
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

export function canInsertLine(sheet: Worksheet, axis: keyof CellAddress, index: number, active?: CellAddress): boolean {
	if (sheet.protected || !Number.isInteger(index) || index < 0) return false;
	const height = sheet.rows.length, width = sheet.rows[0].length;
	const size = axis === 'row'
		? (Math.max(height, index) + 1) * Math.max(width, (active?.column ?? 0) + 1)
		: (Math.max(width, index) + 1) * Math.max(height, (active?.row ?? 0) + 1);
	const sizes = axis === 'column' ? sheet.widths : sheet.heights;
	if (size > maxSheetCells || sizes?.[maxSheetCells - 1] !== undefined) return false;
	// A range can extend beyond the stored cells.
	const change = { axis, edit: LengthEdit.insert(index, 1) };
	const fits = ({ range }: { range: SheetRange; }) => {
		const next = shiftSheetRange(range, change)!;
		return (next.bottom + 1) * (next.right + 1) <= maxSheetCells;
	};
	return (sheet.protectedRanges ?? []).every(range => fits({ range })) && (sheet.namedRanges ?? []).every(fits) && (sheet.charts ?? []).every(fits)
		&& (sheet.dropdowns ?? []).every(fits) && (sheet.conditionalFormats ?? []).every(fits);
}

export function insertLine(sheet: Worksheet, axis: keyof CellAddress, index: number): SheetLineChange {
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
	return shiftCellReferences(sheet, { axis, edit: LengthEdit.insert(index, 1) });
}

/** Structural edits from the grid and the bound tool use the same coordinates. */
export function deleteLines(sheet: Worksheet, axis: keyof CellAddress, index: number, count: number): SheetLineChange {
	if (axis === 'row') sheet.rows.splice(index, count);
	else for (const row of sheet.rows) row.splice(index, count);
	return shiftCellReferences(sheet, { axis, edit: LengthEdit.delete(OffsetRange.ofStartAndLength(index, count)) });
}

function shiftCellReferences(sheet: Worksheet, change: SheetLineChange): SheetLineChange {
	const { axis, edit } = change;
	const shiftRange = (range: SheetRange) => shiftSheetRange(range, change);
	const shiftItem = <T extends { range: SheetRange; }>(item: T) => {
		const range = shiftRange(item.range);
		return range ? [{ ...item, range }] : [];
	};
	if (sheet.merges) sheet.merges = sheet.merges.flatMap(range => shiftRange(range) ?? []).filter(isMultiCell);
	if (sheet.protectedRanges) sheet.protectedRanges = sheet.protectedRanges.flatMap(range => shiftRange(range) ?? []);
	if (!sheet.protectedRanges?.length) delete sheet.protectedRanges;
	if (sheet.namedRanges) sheet.namedRanges = sheet.namedRanges.flatMap(shiftItem);
	if (!sheet.namedRanges?.length) delete sheet.namedRanges;
	if (sheet.charts) sheet.charts = sheet.charts.flatMap(shiftItem);
	if (!sheet.charts?.length) delete sheet.charts;
	if (sheet.conditionalFormats) sheet.conditionalFormats = sheet.conditionalFormats.flatMap(shiftItem);
	if (!sheet.conditionalFormats?.length) delete sheet.conditionalFormats;
	if (sheet.dropdowns) {
		sheet.dropdowns = sheet.dropdowns.flatMap(list => {
			const range = shiftRange(list.range);
			if (!range) return [];
			const header = list.header && (axis !== 'row' || edit.applyToOffsetOrUndefined(list.range.top) !== undefined);
			return header && range.top === range.bottom ? [] : [{ ...list, range, header }];
		});
		if (!sheet.dropdowns.length) delete sheet.dropdowns;
	}
	const sizes = axis === 'column' ? sheet.widths : sheet.heights;
	if (sizes) {
		const shifted: Record<number, number> = {};
		for (const [key, size] of Object.entries(sizes)) {
			const position = edit.applyToOffsetOrUndefined(Number(key));
			if (position !== undefined) shifted[position] = size;
		}
		if (axis === 'column') sheet.widths = shifted;
		else if (Object.keys(shifted).length) sheet.heights = shifted;
		else delete sheet.heights;
	}
	const shift = (address: CellAddress) => {
		const position = edit.applyToOffsetOrUndefined(address[axis]);
		return position === undefined ? undefined : formulaCellName({ ...address, [axis]: position });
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
				const start = formulaAddress(first);
				if (!last) return shift(start) ?? '#REF!';
				const end = formulaAddress(last);
				const range = shiftRange(cellRange(start, end));
				if (!range) return '#REF!';
				// The written reference may run backwards on either axis.
				const low = axis === 'row' ? range.top : range.left;
				const high = axis === 'row' ? range.bottom : range.right;
				const forward = start[axis] <= end[axis];
				return formulaCellName({ ...start, [axis]: forward ? low : high }) + ':' + formulaCellName({ ...end, [axis]: forward ? high : low });
			});
		}
	}
	return change;
}

type CellBlock = Extract<ArtifactSheetEdit, { type: 'cells'; }>;
export type WorksheetEdits = { blocks: readonly CellBlock[]; } | { sheet: Worksheet; changes: SheetLineChange[]; };

/** Validate before the asynchronous history checkpoint. Only structural edits
 * need a private copy, since they move subsequent coordinates and protection. */
export function worksheetEdits(source: Worksheet, edits: readonly ArtifactSheetEdit[]): WorksheetEdits {
	const structural = edits.some(edit => edit.type !== 'cells');
	const sheet = structural ? structuredClone(source) : source;
	const changes: SheetLineChange[] = [];
	const blocks: CellBlock[] = [];
	let height = sheet.rows.length, width = sheet.rows[0].length;
	for (const edit of edits) {
		if (edit.type === 'cells') {
			const row = edit.row - 1, column = edit.column - 1;
			if (!Number.isSafeInteger(row) || row < 0 || !Number.isSafeInteger(column) || column < 0 || !isSheetRows(edit.rows)) throw invalidWorksheetEdit();
			const bottom = row + edit.rows.length - 1, right = column + edit.rows[0].length - 1;
			height = Math.max(height, bottom + 1);
			width = Math.max(width, right + 1);
			if (height * width > maxSheetCells) throw invalidWorksheetEdit();
			if (isProtected(sheet, { top: row, left: column, bottom, right })) throw protectedCells();
			if (structural) setTableCells(sheet.rows, row, column, edit.rows);
			else blocks.push(edit);
		} else {
			if (edit.type !== 'deleteRows' && edit.type !== 'deleteColumns') throw invalidWorksheetEdit();
			const axis = edit.type === 'deleteRows' ? 'row' : 'column';
			const index = (edit.type === 'deleteRows' ? edit.row : edit.column) - 1;
			const problem = deletionProblem(sheet, axis, index, edit.count);
			if (problem) throw problem === 'invalid' ? invalidWorksheetEdit() : protectedCells();
			changes.push(deleteLines(sheet, axis, index, edit.count));
			height = sheet.rows.length;
			width = sheet.rows[0].length;
		}
	}
	return structural ? { sheet, changes } : { blocks };
}

function protectedCells(): Error {
	return new Error(localize({ bundle: 'ash.artifacts', key: 'protectedCells' }, 'Unprotect the selected cells before editing them.'));
}

export function invalidWorksheetEdit(): Error {
	return new Error(localize('sessions.artifacts.invalidWorksheetEdit', 'Use a valid rectangular cell range and leave at least one row and column.'));
}
