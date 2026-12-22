import { ruleNumber, type ConditionalFormat } from '../../table/common/conditionalFormats.js';
import type { SheetRange } from '../../table/common/sheetRanges.js';
import type { SheetCalculation } from './sheetFormula.js';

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

/** The grid recreates this cache with the calculation on each sheet revision. */
export class SheetRules {
	private readonly summaries = new Map<SheetRange, RuleStats>();

	constructor(
		private readonly rules: readonly ConditionalFormat[],
		private readonly calculation: SheetCalculation,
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
				const n = ruleNumber(text);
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

	private matches(rule: Extract<ConditionalFormat, { kind: 'highlight'; }>, text: string, n: number | undefined): boolean {
		const value = rule.value ?? '';
		const threshold = ruleNumber(value);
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
			case 'between': return n !== undefined && n >= threshold! && n <= ruleNumber(rule.upper!)!;
		}
	}

	style(row: number, column: number): RuleStyle | undefined {
		for (const rule of this.rules) {
			const { range, color } = rule;
			if (row < range.top || row > range.bottom || column < range.left || column > range.right) continue;
			// Compare calculation results before presentation (e.g. a percentage suffix).
			const text = this.calculation.display(row, column);
			const n = ruleNumber(text);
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
