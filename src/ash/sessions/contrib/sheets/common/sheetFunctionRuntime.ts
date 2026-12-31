import { functionGroups } from './sheetFunctions.js';

export type Scalar = number | string | boolean | null;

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
