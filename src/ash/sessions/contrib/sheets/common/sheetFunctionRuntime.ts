import { format, parseDate, parseTime, parseValue } from 'numfmt';
import { functionGroups } from './sheetFunctions.js';

export type Scalar = number | string | boolean | null;
export type Argument = Scalar | Scalar[][];

// Insertion-only entries have no calculation semantics yet. The catalog
// coverage test requires an example before any new name can be enabled.
const insertionOnly = new Set([
	'MDETERM', 'MINVERSE', 'SEQUENCE', 'COUNTUNIQUEIFS', 'SPARKLINE', 'LAMBDA', 'ADDRESS',
	'ARRAYFORMULA', 'ARRAY_CONSTRAIN', 'BYCOL', 'BYROW', 'FLATTEN', 'MAP', 'SORTBY', 'TOCOL',
	'TOROW', 'REGEXTEST', 'TEXTAFTER', 'TEXTBEFORE', 'TEXTSPLIT',
]);

const calculations = new Map(functionGroups.flatMap(group => group.items.filter(item => !insertionOnly.has(item.name)).map(({ name, parameters }) => {
	const min = parameters.filter(arg => !arg.startsWith('[') && arg !== '…').length;
	const max = parameters.includes('…') ? Infinity : parameters.length;
	return [name, { min, max }] as const;
})));

export function canCalculate(name: string, arity?: number): boolean {
	const entry = calculations.get(name);
	return !!entry && (arity === undefined || arity >= entry.min && arity <= entry.max);
}

export function calculationSignatures(): string {
	return Array.from(calculations, ([name, { min, max }]) => [name, min, Number.isFinite(max) ? max : ''].join(',')).join('\n');
}

// The only services supplied by the renderer and worker. Use the same
// number-format parser as the grid, including localized dates and masks.
export function calculateFunction(name: string, [input, pattern]: Argument[]): Argument {
	switch (name) {
		case 'TEXT': {
			const code = String(pattern ?? '');
			if (code.length > 1024 || Array.isArray(input) || !Number.isFinite(Number(input))) throw new Error('#VALUE!');
			return format(code, Number(input));
		}
		case 'VALUE': {
			const n = parseValue(String(input ?? ''))?.value;
			if (typeof n !== 'number') throw new Error('#VALUE!');
			return n;
		}
		case 'parseDate': {
			const text = String(input ?? '');
			const parsed = parseDate(text) ?? parseTime(text);
			if (!parsed) throw new Error('#VALUE!');
			return parsed.value;
		}
		default: throw new Error('#VALUE!');
	}
}

export const catalog = {
	invoke(name: string, args: Argument[]) {
		try { return calculateFunction(name, args); }
		catch (error) { throw error instanceof Error && error.message.startsWith('#') ? error.message : '#ERROR!'; }
	},
};
