import { SheetPredicate, SheetView, conditionMask, numericBounds } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc_runtime.js';
import { AbstractDisposable } from '../../../../base/common/lifecycle.js';
import { displayedCells } from './sheetPacket.js';
import type { WorkbookModel } from './workbookModel.js';
import { parseDisplayNumber, containsCell, validSheetRange, type SheetRange } from './sheetCells.js';
import { isRecord } from '../../../../base/common/types.js';
import type { SheetCalculation } from './sheetFormula.js';

export const conditions = {
	greater: 'number', atLeast: 'number', less: 'number', atMost: 'number', between: 'pair',
	equal: 'value', notEqual: 'value', contains: 'text', notContains: 'text', startsWith: 'text', endsWith: 'text',
	blank: 'none', notBlank: 'none', duplicate: 'none', maximum: 'none', minimum: 'none', error: 'none',
} as const;
export type Condition = keyof typeof conditions;
export interface CellCondition {
	readonly condition: Condition;
	readonly value?: string;
	readonly upper?: string;
}
export type ConditionalFormat = {
	readonly range: SheetRange;
	readonly color: string;
} & (
		| { readonly kind: 'highlight'; } & CellCondition
		| { readonly kind: 'colorScale'; readonly low: string; readonly middle?: string; }
		| { readonly kind: 'dataBar'; readonly maximum?: number; }
	);

export function validOperands(condition: Condition, value?: string, upper?: string): boolean {
	const type = conditions[condition];
	if (type === 'none') return value === undefined && upper === undefined;
	if (typeof value !== 'string' || !value.trim()) return false;
	if (type === 'pair') {
		const from = parseDisplayNumber(value);
		const to = typeof upper === 'string' ? parseDisplayNumber(upper) : undefined;
		return from !== undefined && to !== undefined && from <= to;
	}
	return upper === undefined && (type !== 'number' || parseDisplayNumber(value) !== undefined);
}

function validCellCondition(rule: unknown): rule is CellCondition {
	return isRecord(rule) && typeof rule.condition === 'string' && Object.hasOwn(conditions, rule.condition)
		&& (rule.value === undefined || typeof rule.value === 'string') && (rule.upper === undefined || typeof rule.upper === 'string')
		&& validOperands(rule.condition as Condition, rule.value, rule.upper);
}

export function validConditionalFormat(rule: unknown, limit: number): rule is ConditionalFormat {
	const color = (value: unknown) => typeof value === 'string' && /^#[\da-f]{6}$/iu.test(value);
	if (!isRecord(rule) || !validSheetRange(rule.range, limit) || !color(rule.color)) return false;
	switch (rule.kind) {
		case 'colorScale': return color(rule.low) && (rule.middle === undefined || color(rule.middle));
		case 'dataBar': return rule.maximum === undefined || typeof rule.maximum === 'number' && Number.isFinite(rule.maximum) && rule.maximum > 0;
		case 'highlight': return validCellCondition(rule);
		default: return false;
	}
}

interface RuleStyle {
	readonly fill?: string;
	readonly bar?: { color: string; from: number; to: number; };
}

function mix(from: string, to: string, ratio: number): string {
	return '#' + [1, 3, 5].map(i => {
		const a = parseInt(from.slice(i, i + 2), 16);
		const b = parseInt(to.slice(i, i + 2), 16);
		return Math.round(a + (b - a) * ratio).toString(16).padStart(2, '0');
	}).join('');
}

/** Rule summaries live for one grid revision and read the worksheet's cached results. */
export class SheetRules extends AbstractDisposable {
	private readonly summaries = new Map<SheetRange, Float64Array>();
	private readonly duplicates = new Map<SheetRange, Uint8Array>();
	private readonly predicates = new Map<CellCondition, SheetPredicate>();

	constructor(
		private readonly rules: readonly ConditionalFormat[],
		private readonly calculation: Pick<SheetCalculation, 'display'>,
		private readonly height: number,
		private readonly width: number,
	) { super(); }

	protected override disposeCore(): void {
		for (const predicate of this.predicates.values()) predicate.free();
		this.predicates.clear();
		this.duplicates.clear();
		this.summaries.clear();
	}

	private values(range: SheetRange): Uint8Array {
		const values: string[] = [];
		for (let row = range.top; row <= range.bottom && row < this.height; row++) {
			for (let column = range.left; column <= range.right && column < this.width; column++) {
				values.push(this.calculation.display(row, column));
			}
		}
		return displayedCells(values);
	}

	private bounds(range: SheetRange): Float64Array {
		let bounds = this.summaries.get(range);
		if (!bounds) {
			// Color scales and bars only need numeric values. Project them
			// directly into a typed buffer, without copying display strings.
			const bottom = Math.min(this.height, range.bottom + 1);
			const right = Math.min(this.width, range.right + 1);
			const numbers = new Float64Array(Math.max(0, bottom - range.top) * Math.max(0, right - range.left));
			let count = 0;
			for (let row = range.top; row < bottom; row++) {
				for (let column = range.left; column < right; column++) {
					const value = parseDisplayNumber(this.calculation.display(row, column));
					if (value !== undefined) numbers[count++] = value;
				}
			}
			bounds = numericBounds(numbers.subarray(0, count));
			this.summaries.set(range, bounds);
		}
		return bounds;
	}

	private matches(rule: CellCondition & { range: SheetRange; }, row: number, column: number, text: string): boolean {
		const { condition, range } = rule;
		if (condition === 'duplicate') {
			if (!text || row >= this.height || column >= this.width) return false;
			let mask = this.duplicates.get(range);
			if (!mask) {
				mask = conditionMask(this.values(range), condition, '', '');
				this.duplicates.set(range, mask);
			}
			const width = Math.min(range.right + 1, this.width) - range.left;
			return !!mask[(row - range.top) * width + column - range.left];
		}
		if (condition === 'minimum' || condition === 'maximum') {
			const n = parseDisplayNumber(text);
			return n !== undefined && n === this.bounds(range)[condition === 'minimum' ? 0 : 1];
		}
		let predicate = this.predicates.get(rule);
		if (!predicate) {
			predicate = new SheetPredicate(condition, rule.value ?? '', rule.upper ?? '');
			this.predicates.set(rule, predicate);
		}
		return predicate.matches(text);
	}

	style(row: number, column: number): RuleStyle | undefined {
		this.assertNotDisposed();
		for (const rule of this.rules) {
			const { range, color } = rule;
			if (!containsCell(range, row, column)) continue;
			// Compare calculation results before presentation (e.g. a percentage suffix).
			const text = this.calculation.display(row, column);
			if (rule.kind === 'highlight') {
				if (this.matches(rule, row, column, text)) return { fill: color };
				continue;
			}
			const n = parseDisplayNumber(text);
			if (n === undefined) continue;
			const [min, max] = this.bounds(range);
			if (rule.kind === 'colorScale') {
				const t = min === max ? 0.5 : (n - min) / (max - min);
				const fill = !rule.middle ? mix(rule.low, color, t)
					: t <= 0.5 ? mix(rule.low, rule.middle, 2 * t) : mix(rule.middle, color, 2 * t - 1);
				return { fill };
			}
			// Use the same zero point for all positive and negative values in this range.
			const low = Math.min(0, min), high = rule.maximum ?? Math.max(0, max);
			const position = (value: number) => high === low ? 0 : 100 * (Math.min(value, high) - low) / (high - low);
			return { bar: { color, from: position(Math.min(n, 0)), to: position(Math.max(n, 0)) } };
		}
		return undefined;
	}
}

export interface SheetFilter extends CellCondition {
	readonly column: number;
}

export interface SheetFilterView {
	readonly name: string;
	readonly query?: string;
	readonly header: boolean;
	readonly filters: readonly SheetFilter[];
	readonly sort?: { column: number; descending: boolean; };
}

export function isFilterView(value: unknown): value is SheetFilterView {
	const column = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
	return isRecord(value) && typeof value.name === 'string' && !!value.name.trim() && typeof value.header === 'boolean'
		&& (value.query === undefined || typeof value.query === 'string')
		&& Array.isArray(value.filters) && value.filters.every((filter: unknown) =>
			isRecord(filter) && column(filter.column) && validCellCondition(filter))
		&& (value.sort === undefined || isRecord(value.sort) && column(value.sort.column) && typeof value.sort.descending === 'boolean');
}

/** Only the index is reordered. Formula references and formatting always use worksheet coordinates. */
export function filterRows({ rows: cells, merges, locale, calculation }: WorkbookModel, view: SheetFilterView): readonly number[] {
	const top = view.header ? 1 : 0;
	const height = cells.length - top;
	const display = (row: number, column: number) => merges.covered(row, column) ? '' : calculation.display(row, column);
	const query = view.query?.trim().toLowerCase();
	// Stop reading the row at the first hit. A search must not materialize
	// the entire display grid or force unrelated formulas to evaluate.
	const rows = view.header ? [0] : [];
	const order = view.filters.length || view.sort ? orderedRows(view, height, locale, (row, column) => display(row + top, column)) : undefined;
	const count = order?.length ?? height;
	for (let i = 0; i < count; i++) {
		const row = (order?.[i] ?? i) + top;
		if (query && !cells[row].some((_, column) => display(row, column).toLowerCase().includes(query))) continue;
		rows.push(row);
	}
	return rows;
}

function orderedRows(view: SheetFilterView, height: number, locale: string, display: (row: number, column: number) => string): Uint32Array {
	using order = new SheetView(height);
	// Multiple conditions on one column share a single display pass. Keep
	// the sort column until last so only surviving rows need sorting.
	const columns = new Map<number, SheetFilter[]>();
	for (const filter of view.filters) {
		const filters = columns.get(filter.column);
		if (filters) filters.push(filter);
		else columns.set(filter.column, [filter]);
	}
	if (view.sort) {
		const filters = columns.get(view.sort.column) ?? [];
		columns.delete(view.sort.column);
		columns.set(view.sort.column, filters);
	}
	let sorted: Uint32Array | undefined;
	for (const [column, filters] of columns) {
		const values = new Array<string>(height);
		for (let row = 0; row < height; row++) values[row] = display(row, column);
		const bytes = displayedCells(values);
		for (const filter of filters) order.filter(bytes, filter.condition, filter.value ?? '', filter.upper ?? '');
		if (column === view.sort?.column) {
			const { descending } = view.sort;
			const [start, end] = order.sort(bytes, descending);
			sorted = order.rows();
			if (end - start > 1) {
				const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
				const direction = descending ? -1 : 1;
				const text: number[] = [];
				for (let i = start; i < end; i++) text.push(sorted[i]);
				text.sort((a, b) => direction * collator.compare(values[a], values[b]));
				sorted.set(text, start);
			}
		}
	}
	return sorted ?? order.rows();
}
