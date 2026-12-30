import { isRecord } from '../../../../base/common/types.js';
import { getColumnName, maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import type { CellAddress } from './sheetCells.js';
import type { Worksheet } from './worksheet.js';

export interface SheetRange {
	readonly top: number;
	readonly left: number;
	readonly bottom: number;
	readonly right: number;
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

export function cellRange(start: CellAddress, end = start): SheetRange {
	return {
		top: Math.min(start.row, end.row), bottom: Math.max(start.row, end.row),
		left: Math.min(start.column, end.column), right: Math.max(start.column, end.column),
	};
}

export function containsCell(range: SheetRange, row: number, column: number): boolean {
	return row >= range.top && row <= range.bottom && column >= range.left && column <= range.right;
}

export function parseSheetRange(input: string): SheetRange | undefined {
	const parts = input.split(':');
	const start = parseAddress(parts[0]);
	const end = parts.length === 1 ? start : parseAddress(parts[1]);
	if (parts.length > 2 || !start || !end) return undefined;
	const range = cellRange(start, end);
	return (range.bottom + 1) * (range.right + 1) <= maxSheetCells ? range : undefined;
}

export function rangeLabel({ top, left, bottom, right }: SheetRange): string {
	const from = cellName({ row: top, column: left });
	return top === bottom && left === right ? from : from + ':' + cellName({ row: bottom, column: right });
}

export function fitsSheet(sheet: Worksheet, row: number, column: number): boolean {
	return Math.max(row + 1, sheet.rows.length) * Math.max(column + 1, sheet.rows[0].length) <= maxSheetCells;
}

/** Both ends move before a range. Inside it only the far edge moves. */
export function insertRangeLine(range: SheetRange, axis: keyof CellAddress, index: number): SheetRange {
	const start = axis === 'row' ? 'top' : 'left';
	const end = axis === 'row' ? 'bottom' : 'right';
	if (index > range[end]) return range;
	return { ...range, [start]: range[start] + (index <= range[start] ? 1 : 0), [end]: range[end] + 1 };
}

export function validSheetRange(value: unknown, limit: number): value is SheetRange {
	if (!isRecord(value)) return false;
	const { top, left, bottom, right } = value;
	return typeof top === 'number' && typeof left === 'number' && typeof bottom === 'number' && typeof right === 'number'
		&& [top, left, bottom, right].every(Number.isInteger) && top >= 0 && left >= 0 && top <= bottom && left <= right
		&& (bottom + 1) * (right + 1) <= limit;
}

export type MergeMode = 'all' | 'horizontal' | 'vertical' | 'unmerge';

export function intersects(a: SheetRange, b: SheetRange): boolean {
	return a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;
}

/** Keep only the parts of an existing protection outside the unlocked selection. */
export function subtractRange(range: SheetRange, selection: SheetRange): SheetRange[] {
	if (!intersects(range, selection)) return [range];
	const result: SheetRange[] = [];
	if (range.top < selection.top) result.push({ ...range, bottom: selection.top - 1 });
	if (range.bottom > selection.bottom) result.push({ ...range, top: selection.bottom + 1 });
	const top = Math.max(range.top, selection.top), bottom = Math.min(range.bottom, selection.bottom);
	if (range.left < selection.left) result.push({ top, bottom, left: range.left, right: selection.left - 1 });
	if (range.right > selection.right) result.push({ top, bottom, left: selection.right + 1, right: range.right });
	return result;
}

export function isMultiCell(range: SheetRange): boolean {
	return range.top !== range.bottom || range.left !== range.right;
}

/** Merges and dropdowns each require disjoint ranges with a bounded total size. */
export function reserveRange(cells: Set<number>, { top, left, bottom, right }: SheetRange, width: number, limit: number): boolean {
	if (cells.size + (bottom - top + 1) * (right - left + 1) > limit) return false;
	for (let row = top; row <= bottom; row++) {
		for (let column = left; column <= right; column++) {
			const key = row * width + column;
			if (cells.has(key)) return false;
			cells.add(key);
		}
	}
	return true;
}

export function validMerges(value: unknown, height: number, width: number): value is SheetRange[] {
	if (!Array.isArray(value)) return false;
	const occupied = new Set<number>();
	return value.every((range: unknown) => validSheetRange(range, height * width) && range.bottom < height && range.right < width
		&& isMultiCell(range) && reserveRange(occupied, range, width, height * width));
}

/** Maps visible coordinates to the same anchor even when it is outside the viewport. */
export class SheetMerges {
	private readonly cells = new Map<number, SheetRange>();
	constructor(readonly ranges: readonly SheetRange[] | undefined, private readonly width: number) {
		for (const range of ranges ?? []) {
			for (let row = range.top; row <= range.bottom; row++) {
				for (let column = range.left; column <= range.right; column++) {
					this.cells.set(row * width + column, range);
				}
			}
		}
	}

	at(row: number, column: number): SheetRange | undefined {
		return column < this.width ? this.cells.get(row * this.width + column) : undefined;
	}

	covered(row: number, column: number): boolean {
		const merge = this.at(row, column);
		return !!merge && (row !== merge.top || column !== merge.left);
	}

	anchor(address: CellAddress): CellAddress {
		const merge = this.at(address.row, address.column);
		return merge ? { row: merge.top, column: merge.left } : address;
	}

	intersects(range: SheetRange): boolean {
		return this.ranges?.some(merge => intersects(range, merge)) ?? false;
	}

	/** Include whole merged cells when a drag intersects only part of one. */
	expand(range: SheetRange): SheetRange {
		if (!this.ranges?.length) return range;
		if (!isMultiCell(range)) return this.at(range.top, range.left) ?? range;
		const result = { ...range };
		let changed: boolean;
		do {
			changed = false;
			for (const merge of this.ranges) {
				if (!intersects(result, merge)) continue;
				if (merge.top < result.top) { result.top = merge.top; changed = true; }
				if (merge.left < result.left) { result.left = merge.left; changed = true; }
				if (merge.bottom > result.bottom) { result.bottom = merge.bottom; changed = true; }
				if (merge.right > result.right) { result.right = merge.right; changed = true; }
			}
		} while (changed);
		return result;
	}

	/** Merge is display metadata. Hidden values and formulas survive unmerging. */
	withMerge(selection: SheetRange, mode: MergeMode): SheetRange[] {
		const range = this.expand(selection);
		const next = this.ranges?.filter(merge => !intersects(range, merge)) ?? [];
		if (mode === 'all' && isMultiCell(range)) next.push(range);
		if (mode === 'horizontal' && range.left < range.right) {
			for (let row = range.top; row <= range.bottom; row++) next.push({ ...range, top: row, bottom: row });
		}
		if (mode === 'vertical' && range.top < range.bottom) {
			for (let column = range.left; column <= range.right; column++) next.push({ ...range, left: column, right: column });
		}
		return next;
	}
}

export function deleteMergedLines(ranges: readonly SheetRange[], axis: keyof CellAddress, index: number, count: number): SheetRange[] {
	return ranges.flatMap(range => {
		const next = deleteRangeLines(range, axis, index, count);
		return next && isMultiCell(next) ? [next] : [];
	});
}

/** Deleting lines shifts both ends of a range. A rule can still cover a single cell. */
export function deleteRangeLines(range: SheetRange, axis: keyof CellAddress, index: number, count: number): SheetRange | undefined {
	const start = axis === 'row' ? 'top' : 'left';
	const end = axis === 'row' ? 'bottom' : 'right';
	const shift = (position: number) => position - Math.min(count, Math.max(position - index, 0));
	const next = { ...range, [start]: shift(range[start]), [end]: shift(range[end] + 1) - 1 };
	return next[start] <= next[end] ? next : undefined;
}
