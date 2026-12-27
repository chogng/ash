import { isRecord } from '../../../../base/common/types.js';
import { validSheetRange, type SheetRange } from './sheetRanges.js';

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

export function ruleNumber(text: string): number | undefined {
	const input = text.trim();
	if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/iu.test(input)) return undefined;
	const value = input.endsWith('%') ? Number(input.slice(0, -1)) / 100 : Number(input);
	return Number.isFinite(value) ? value : undefined;
}

export function validOperands(condition: Condition, value?: string, upper?: string): boolean {
	const type = conditions[condition];
	if (type === 'none') return value === undefined && upper === undefined;
	if (typeof value !== 'string' || !value.trim()) return false;
	if (type === 'pair') {
		const from = ruleNumber(value);
		const to = typeof upper === 'string' ? ruleNumber(upper) : undefined;
		return from !== undefined && to !== undefined && from <= to;
	}
	return upper === undefined && (type !== 'number' || ruleNumber(value) !== undefined);
}

export function validCellCondition(rule: unknown): rule is CellCondition {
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
