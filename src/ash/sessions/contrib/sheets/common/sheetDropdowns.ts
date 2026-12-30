import { isColor } from './sheetFormats.js';
import { isRecord } from '../../../../base/common/types.js';
import { cellName, containsCell, deleteRangeLines, intersects, reserveRange, validSheetRange, type SheetRange } from './sheetRanges.js';
import { type CellAddress, setTableCells } from './sheetCells.js';
import { maxTableCells as maxSheetCells, parseTableText } from '../../../common/delimitedText.js';
import type { Worksheet } from './worksheet.js';

export const maxDropdownOptions = 100;
export interface DropdownOption {
	readonly label: string;
	readonly color: string;
}

export interface SheetDropdown {
	readonly range: SheetRange;
	readonly options: readonly DropdownOption[];
	readonly multiple?: boolean;
	readonly header?: boolean;
}

export function validOptionName(label: string): boolean {
	return !!label.trim() && label === label.trim() && !label.startsWith('=') && !/[\r\n\t]/u.test(label);
}

export function validDropdowns(value: unknown, limit: number): value is readonly SheetDropdown[] {
	if (!Array.isArray(value)) return false;
	const cells = new Set<number>();
	return value.every((list: unknown) => {
		if (!isRecord(list) || !validSheetRange(list.range, limit)
			|| list.header !== undefined && typeof list.header !== 'boolean'
			|| list.multiple !== undefined && typeof list.multiple !== 'boolean'
			|| !Array.isArray(list.options) || !list.options.length || list.options.length > maxDropdownOptions) return false;
		if (list.header && list.range.top === list.range.bottom) return false;
		const names = new Set<string>();
		for (const option of list.options) {
			if (!isRecord(option) || typeof option.label !== 'string' || !validOptionName(option.label)
				|| !isColor(option.color)) return false;
			const key = option.label.toLowerCase();
			if (names.has(key)) return false;
			names.add(key);
		}
		return reserveRange(cells, list.range, limit, limit);
	});
}

export function dropdownAt(lists: readonly SheetDropdown[] | undefined, { row, column }: CellAddress, includeHeader = false): SheetDropdown | undefined {
	return lists?.find(({ range, header }) => containsCell(range, row, column)
		&& (includeHeader || !header || row !== range.top));
}

export function deleteDropdownLines(lists: readonly SheetDropdown[], axis: keyof CellAddress, index: number, count: number): SheetDropdown[] {
	return lists.flatMap(list => {
		const range = deleteRangeLines(list.range, axis, index, count);
		if (!range) return [];
		const header = list.header && !(axis === 'row' && index <= list.range.top && index + count > list.range.top);
		return header && range.top === range.bottom ? [] : [{ ...list, range, header }];
	});
}

export type DropdownError = 'conflict' | 'formula' | 'invalid' | 'limit' | 'name' | 'duplicate';

export function dropdownValues(list: SheetDropdown, raw: string): string[] {
	if (!raw) return [];
	if (!list.multiple || list.options.some(option => option.label === raw)) return [raw];
	const values = parseTableText(raw, ',');
	return values?.length === 1 ? values[0].map(value => value.trim()) : [raw];
}

/** Store plain cell text. Quote commas and quotes only when representing several labels. */
export function joinDropdownValues(values: readonly string[]): string {
	if (values.length === 1) return values[0];
	return values.map(label => /[",]/u.test(label) ? '"' + label.replaceAll('"', '""') + '"' : label).join(',');
}

export function dropdownProblem(sheet: Worksheet, next: SheetDropdown, current?: SheetDropdown): DropdownError | undefined {
	const names = new Set<string>();
	for (const { label } of next.options) {
		if (!validOptionName(label)) return 'name';
		if (names.has(label.toLowerCase())) return 'duplicate';
		names.add(label.toLowerCase());
	}
	const { top, bottom, left, right } = next.range;
	const others = sheet.dropdowns?.filter(list => list !== current) ?? [];
	if (others.some(({ range }) => intersects(range, next.range))) return 'conflict';
	if (!validDropdowns([...others, next], maxSheetCells)) return 'invalid';
	for (let row = top + (next.header ? 1 : 0); row <= bottom && row < sheet.rows.length; row++) {
		for (let col = left; col <= right && col < sheet.rows[row].length; col++) {
			if (sheet.rows[row][col].startsWith('=') && sheet.numberFormats?.[cellName({ row, column: col })]?.kind !== 'text') return 'formula';
		}
	}
	return undefined;
}

export function createDropdown(sheet: Worksheet, range: SheetRange, presets: readonly (readonly DropdownOption[])[]): SheetDropdown | DropdownError {
	const base = { range, options: presets[0] };
	const error = dropdownProblem(sheet, base);
	if (error) return error;
	const labels = new Map<string, string>();
	for (let row = range.top; row <= range.bottom && row < sheet.rows.length; row++) {
		for (let column = range.left; column <= range.right && column < sheet.rows[row].length; column++) {
			const label = sheet.rows[row][column].trim();
			if (!label) continue;
			if (!validOptionName(label)) return 'name';
			if (!labels.has(label.toLowerCase())) labels.set(label.toLowerCase(), label);
			if (labels.size > maxDropdownOptions) return 'limit';
		}
	}
	const options = presets.find(set => [...labels.values()].every(label => set.some(option => option.label === label)));
	return { range, options: options ?? Array.from(labels.values(), (label, i) => ({ label, color: base.options[i % base.options.length].color })) };
}

/** Update the list and any affected values together so a single undo restores both. */
export function editDropdown(sheet: Worksheet, current?: SheetDropdown, next?: SheetDropdown,
	renamed?: ReadonlyMap<string, string>, pick?: { cell: CellAddress; value: string; },
): Worksheet {
	const dropdowns = [...sheet.dropdowns ?? []];
	const index = current ? dropdowns.indexOf(current) : dropdowns.length;
	if (index < 0) return sheet;
	if (next) dropdowns[index] = next;
	else dropdowns.splice(index, 1);
	let rows = sheet.rows;
	const write = (row: number, column: number, value: string) => {
		if (rows === sheet.rows) rows = rows.slice();
		if (rows[row] && rows[row] === sheet.rows[row]) rows[row] = rows[row].slice();
		if (rows[row]?.[column] !== undefined) rows[row][column] = value;
		else {
			if (column >= rows[0].length) rows = rows.map(line => line.slice());
			setTableCells(rows, row, column, [[value]]);
		}
	};
	if (current && next && renamed?.size) {
		const top = Math.max(current.range.top + (current.header ? 1 : 0), next.range.top + (next.header ? 1 : 0));
		const bottom = Math.min(current.range.bottom, next.range.bottom);
		const left = Math.max(current.range.left, next.range.left);
		const right = Math.min(current.range.right, next.range.right);
		for (let row = top; row <= bottom && row < rows.length; row++) {
			for (let column = left; column <= right && column < rows[row].length; column++) {
				const raw = rows[row][column];
				if (!raw || raw.startsWith('=')) continue;
				const values = dropdownValues(current, raw);
				if (values.some(value => renamed.has(value))) write(row, column, joinDropdownValues(values.map(value => renamed.get(value) ?? value)));
			}
		}
	}
	if (pick) write(pick.cell.row, pick.cell.column, pick.value);
	return { ...sheet, rows, dropdowns };
}
