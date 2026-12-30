import type { LengthEdit } from '../../../../editor/common/core/edits/lengthEdit.js';
import { OffsetRange } from '../../../../editor/common/core/ranges/offsetRange.js';
import { WeakCachedFunction } from '../../../../base/common/cache.js';
import { isRecord } from '../../../../base/common/types.js';
import { getColumnName, maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import type { Worksheet } from './worksheet.js';

export interface CellAddress { readonly row: number; readonly column: number; }

// Keep keys stable when the sheet grows. Even ZZZZ fits in this stride.
const stride = 2 ** 20;

export function cellKey(row: number, column: number): number {
	return row * stride + column;
}

export function cellAddress(key: number): CellAddress {
	return { row: Math.floor(key / stride), column: key % stride };
}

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

export interface SheetLineChange {
	readonly axis: keyof CellAddress;
	readonly edit: LengthEdit;
}

/** Convert the inclusive cell range to offsets. Inserting after the last cell must not extend it. */
export function shiftSheetRange(range: SheetRange, { axis, edit }: SheetLineChange): SheetRange | undefined {
	const start = axis === 'row' ? 'top' : 'left';
	const end = axis === 'row' ? 'bottom' : 'right';
	if (edit.isEmpty() || edit.replacements[0].replaceRange.start > range[end]) return range;
	const next = edit.applyToOffsetRange(new OffsetRange(range[start], range[end] + 1));
	return next.isEmpty ? undefined : { ...range, [start]: next.start, [end]: next.endExclusive - 1 };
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
export function reserveRange(cells: Set<number>, { top, left, bottom, right }: SheetRange, limit: number): boolean {
	if (cells.size + (bottom - top + 1) * (right - left + 1) > limit) return false;
	for (let row = top; row <= bottom; row++) {
		for (let column = left; column <= right; column++) {
			const key = cellKey(row, column);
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
		&& isMultiCell(range) && reserveRange(occupied, range, height * width));
}

/** Maps visible coordinates to the same anchor even when it is outside the viewport. */
export class SheetMerges {
	static readonly empty = new SheetMerges();
	private static readonly indices = new WeakCachedFunction((ranges: readonly SheetRange[]) => new SheetMerges(ranges));

	static forSheet(sheet: Worksheet): SheetMerges {
		return sheet.merges?.length ? this.indices.get(sheet.merges) : this.empty;
	}

	private readonly cells = new Map<number, SheetRange>();
	constructor(readonly ranges?: readonly SheetRange[]) {
		for (const range of ranges ?? []) {
			for (let row = range.top; row <= range.bottom; row++) {
				for (let column = range.left; column <= range.right; column++) {
					this.cells.set(cellKey(row, column), range);
				}
			}
		}
	}

	at(row: number, column: number): SheetRange | undefined {
		return column < 0 || column >= stride ? undefined : this.cells.get(cellKey(row, column));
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

/** Keep the changed offsets compact for a dense paste. Only sparse requests,
 * coalesced edits and local calculations need the individual addresses. */
export class BlockChanges {
	constructor(private readonly offsets: Uint32Array, private readonly top: number, private readonly left: number,
		private readonly width: number, readonly nonVolatile: boolean) { }

	get length(): number { return this.offsets.length; }
	get firstColumn(): number { return this.left + this.offsets[0] % this.width; }

	*[Symbol.iterator](): IterableIterator<CellAddress> {
		for (const offset of this.offsets) {
			yield { row: this.top + Math.floor(offset / this.width), column: this.left + offset % this.width };
		}
	}
}

export type InputChanges = readonly CellAddress[] | BlockChanges;

// Match whole references and ranges, skipping quoted text, longer names and calls such as LOG10(...).
export const formulaReference = /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{M}\p{N}_.])([A-Za-z]{1,4}[1-9]\d{0,5})(?:\s*:\s*([A-Za-z]{1,4}[1-9]\d{0,5}))?(?![\p{L}\p{M}\p{N}_.]|\s*\()/gu;

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
export function parseCellNumber(text: string, allowPercent = false): number | undefined {
	const input = text.trim();
	const percent = allowPercent && input.endsWith('%');
	const literal = percent ? input.slice(0, -1) : input;
	if (!numeric.test(literal)) return undefined;
	const value = Number(literal);
	return Number.isFinite(value) ? percent ? value / 100 : value : undefined;
}

export function isNumeric(text: string): boolean {
	return parseCellNumber(text) !== undefined;
}

/** Display values can include a percent sign. Raw worksheet numbers cannot. */
export function parseDisplayNumber(text: string): number | undefined {
	return parseCellNumber(text, true);
}

export function growTable(cells: string[][], height: number, width: number): void {
	width = Math.max(cells[0].length, width);
	if (width > cells[0].length) for (const line of cells) while (line.length < width) line.push('');
	while (cells.length < height) cells.push(Array<string>(width).fill(''));
}

export function setTableCells(cells: string[][], row: number, column: number, values: readonly (readonly string[])[], changes?: CellAddress[]): void {
	const width = values.reduce((width, line) => Math.max(width, line.length), 0);
	growTable(cells, row + values.length, column + width);
	for (let offset = 0; offset < values.length; offset++) {
		const line = values[offset], target = cells[row + offset];
		for (let cell = 0; cell < line.length; cell++) {
			const value = line[cell];
			if (target[column + cell] === value) continue;
			target[column + cell] = value;
			changes?.push({ row: row + offset, column: column + cell });
		}
	}
}

export function selectionText(range: SheetRange, read: (row: number, column: number) => string): string {
	const { top, left, bottom, right } = range;
	const rows: string[] = [];
	for (let row = top; row <= bottom; row++) {
		const values: string[] = [];
		for (let column = left; column <= right; column++) {
			const value = read(row, column);
			values.push(/[\t\n"]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value);
		}
		rows.push(values.join('\t'));
	}
	return rows.join('\n');
}
