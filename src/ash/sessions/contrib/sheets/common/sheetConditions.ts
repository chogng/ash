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

interface RuleStats {
	min: number;
	max: number;
	duplicates?: Set<string>;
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
export class SheetRules {
	private readonly summaries = new Map<SheetRange, RuleStats>();

	constructor(
		private readonly rules: readonly ConditionalFormat[],
		private readonly calculation: Pick<SheetCalculation, 'display'>,
		private readonly height: number,
		private readonly width: number,
	) { }

	private stats(range: SheetRange, countDuplicates = false): RuleStats {
		const known = this.summaries.get(range);
		if (known && (!countDuplicates || known.duplicates)) return known;
		const seen = countDuplicates ? new Set<string>() : undefined;
		const result: RuleStats = { min: Infinity, max: -Infinity, duplicates: seen && new Set<string>() };
		for (let row = range.top; row <= range.bottom && row < this.height; row++) {
			for (let column = range.left; column <= range.right && column < this.width; column++) {
				const text = this.calculation.display(row, column);
				if (!text) continue;
				const n = parseDisplayNumber(text);
				if (n !== undefined) {
					result.min = Math.min(result.min, n);
					result.max = Math.max(result.max, n);
				}
				if (seen) {
					const key = n === undefined ? text.toLowerCase() : String(n);
					if (seen.has(key)) result.duplicates!.add(key);
					seen.add(key);
				}
			}
		}
		this.summaries.set(range, result);
		return result;
	}

	matches(rule: CellCondition & { range: SheetRange; }, text: string, n = parseDisplayNumber(text)): boolean {
		const value = rule.value ?? '';
		const threshold = parseDisplayNumber(value);
		const equal = n !== undefined && threshold !== undefined ? n === threshold : text.toLowerCase() === value.toLowerCase();
		switch (rule.condition) {
			case 'blank': return !text;
			case 'notBlank': return !!text;
			case 'error': return /^#(?:CYCLE!|ERROR!|REF!|NAME\?|DIV\/0!|NUM!|VALUE!|N\/A)$/u.test(text);
			case 'duplicate': return !!text && !!this.stats(rule.range, true).duplicates?.has(n === undefined ? text.toLowerCase() : String(n));
			case 'minimum': return n !== undefined && n === this.stats(rule.range).min;
			case 'maximum': return n !== undefined && n === this.stats(rule.range).max;
			case 'equal': return equal;
			case 'notEqual': return !!text && !equal;
			case 'contains': return text.toLowerCase().includes(value.toLowerCase());
			case 'notContains': return !!text && !text.toLowerCase().includes(value.toLowerCase());
			case 'startsWith': return text.toLowerCase().startsWith(value.toLowerCase());
			case 'endsWith': return text.toLowerCase().endsWith(value.toLowerCase());
			case 'greater': return n !== undefined && n > threshold!;
			case 'atLeast': return n !== undefined && n >= threshold!;
			case 'less': return n !== undefined && n < threshold!;
			case 'atMost': return n !== undefined && n <= threshold!;
			case 'between': return n !== undefined && n >= threshold! && n <= parseDisplayNumber(rule.upper!)!;
		}
	}

	style(row: number, column: number): RuleStyle | undefined {
		for (const rule of this.rules) {
			const { range, color } = rule;
			if (!containsCell(range, row, column)) continue;
			// Compare calculation results before presentation (e.g. a percentage suffix).
			const text = this.calculation.display(row, column);
			const n = parseDisplayNumber(text);
			if (rule.kind === 'highlight') {
				if (this.matches(rule, text, n)) return { fill: color };
				continue;
			}
			if (n === undefined) continue;
			const { min, max } = this.stats(range);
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
export function filterRows({ rows: cells, merges, locale, calculation, columnCount: width }: WorkbookModel, view: SheetFilterView): readonly number[] {
	const height = cells.length;
	const display = (row: number, column: number) => merges.covered(row, column) ? '' : calculation.display(row, column);
	const rules = new SheetRules([], { display }, height, width);
	const top = view.header ? 1 : 0;
	const filters = view.filters.map(filter => ({
		...filter, range: { top, bottom: height - 1, left: filter.column, right: filter.column },
	}));
	const rows: number[] = [];
	const query = view.query?.trim().toLowerCase();
	for (let row = top; row < height; row++) {
		if (query && !cells[row].some((_, column) => display(row, column).toLowerCase().includes(query))) continue;
		if (filters.every(filter => rules.matches(filter, display(row, filter.column)))) rows.push(row);
	}
	if (view.sort) {
		const { column, descending } = view.sort;
		const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
		const keys = rows.map(row => {
			const text = display(row, column);
			return { row, text, number: parseDisplayNumber(text) };
		});
		keys.sort((a, b) => {
			if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
			const order = a.number === undefined && b.number === undefined ? collator.compare(a.text, b.text)
				: a.number === undefined ? 1 : b.number === undefined ? -1 : a.number - b.number;
			return descending ? -order : order;
		});
		for (const [index, key] of keys.entries()) rows[index] = key.row;
	}
	if (view.header) rows.unshift(0);
	return rows;
}
