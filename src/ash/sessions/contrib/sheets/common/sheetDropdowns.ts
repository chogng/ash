import { isRecord } from '../../../../base/common/types.js';
import { deleteRangeLines, validSheetRange, type SheetRange } from './sheetRanges.js';
import type { CellAddress } from './worksheet.js';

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
		const { top, left, bottom, right } = list.range;
		if (list.header && top === bottom) return false;
		const names = new Set<string>();
		for (const option of list.options) {
			if (!isRecord(option) || typeof option.label !== 'string' || !validOptionName(option.label)
				|| typeof option.color !== 'string' || !/^#[a-f\d]{6}(?:[a-f\d]{2})?$/iu.test(option.color)) return false;
			const key = option.label.toLowerCase();
			if (names.has(key)) return false;
			names.add(key);
		}
		for (let row = top; row <= bottom; row++) {
			for (let column = left; column <= right; column++) {
				const key = row * limit + column;
				if (cells.has(key) || cells.size >= limit) return false;
				cells.add(key);
			}
		}
		return true;
	});
}

export function dropdownAt(lists: readonly SheetDropdown[] | undefined, { row, column }: CellAddress, includeHeader = false): SheetDropdown | undefined {
	return lists?.find(({ range, header }) => row >= range.top && row <= range.bottom && column >= range.left && column <= range.right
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
