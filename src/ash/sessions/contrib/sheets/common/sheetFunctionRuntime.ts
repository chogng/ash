import * as formulas from '@formulajs/formulajs';
import { dateToSerial } from 'numfmt';
import { functionGroups } from './sheetFunctions.js';
import { maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import { RE2JS } from 're2js';

export type Scalar = number | string | boolean | null;
export type Argument = Scalar | Scalar[][];
type Calculation = (...args: Argument[]) => unknown;

function matrix(input: Argument): Scalar[][] {
	return Array.isArray(input) ? input : [[input]];
}

/** Apply a scalar operation over a range while preserving its orientation. */
export function elementwise(left: Argument, right: Argument, apply: (a: Scalar, b: Scalar) => Scalar): Argument {
	if (!Array.isArray(left)) {
		return Array.isArray(right) ? right.map(row => row.map(b => apply(left, b))) : apply(left, right);
	}
	if (!Array.isArray(right)) return left.map(row => row.map(a => apply(a, right)));
	if (left.length !== right.length || left[0].length !== right[0].length) throw new Error('#VALUE!');
	return left.map((row, i) => row.map((a, j) => apply(a, right[i][j])));
}

function filter(input: Argument, ...conditions: Argument[]): Argument {
	const data = matrix(input);
	const last = conditions[conditions.length - 1];
	const fallback = conditions.length > 1 && !Array.isArray(last) && typeof last !== 'boolean' ? conditions.pop() : undefined;
	const masks = conditions.map(matrix);
	const columns = masks[0].length === 1 && masks[0][0].length > 1;
	const size = columns ? data[0].length : data.length;
	const keep = Array<boolean>(size).fill(true);
	for (const mask of masks) {
		if (mask.length !== (columns ? 1 : size) || mask[0].length !== (columns ? size : 1)) throw new Error('#VALUE!');
		for (let i = 0; i < size; i++) {
			const flag = columns ? mask[0][i] : mask[i][0];
			keep[i] &&= typeof flag === 'string' ? /^true$/iu.test(flag) || !!Number(flag) : !!flag;
		}
	}
	if (!keep.some(Boolean)) {
		if (fallback !== undefined) return fallback;
		throw new Error('#N/A');
	}
	return columns ? data.map(row => row.filter((_, i) => keep[i])) : data.filter((_, i) => keep[i]);
}

function sortN(input: Argument, count: Argument = 1, ties: Argument = 0, column: Argument = 1, ascending: Argument = true): Scalar[][] {
	const data = matrix(input);
	const n = Number(count), mode = Number(ties), key = Number(column) - 1;
	if (!Number.isInteger(n) || n < 1 || ![0, 1, 2, 3].includes(mode)
		|| !Number.isInteger(key) || key < 0 || key >= data[0].length) throw new Error('#VALUE!');
	const compare = (a: Scalar, b: Scalar) => {
		if (a === b) return 0;
		if (a === null || b === null) return a === null ? 1 : -1;
		const order = typeof a === 'number' && typeof b === 'number' ? a - b
			: String(a).localeCompare(String(b), 'en', { sensitivity: 'accent' });
		return ascending ? order : -order;
	};
	const sorted = data.slice().sort((a, b) => compare(a[key], b[key]));
	if (mode === 0) return sorted.slice(0, n);
	const result: Scalar[][] = [];
	let distinct = 0;
	for (const [i, row] of sorted.entries()) {
		const tied = i > 0 && compare(sorted[i - 1][key], row[key]) === 0;
		if (!tied) distinct++;
		if (mode === 1 ? i >= n && !tied : distinct > n) break;
		if (!tied || mode !== 2) result.push(row);
	}
	return result;
}

function split(input: Argument, delimiter: Argument, each: Argument = true, skipEmpty: Argument = true): Scalar[][] {
	const text = String(input ?? ''), separator = String(delimiter ?? '');
	if (!separator || text.length > 32767) throw new Error('#VALUE!');
	let parts: string[];
	if (each && separator.length > 1) {
		const separators = new Set(separator);
		parts = [''];
		for (const char of text) {
			if (separators.has(char)) parts.push('');
			else parts[parts.length - 1] += char;
		}
	} else parts = text.split(separator);
	if (skipEmpty) parts = parts.filter(Boolean);
	return [parts.length ? parts : ['']];
}

// Use a linear-time matcher for patterns supplied by cells or imported workbooks.
function regex(operation: 'match' | 'extract' | 'replace', input: Argument, expression: Argument, replacement?: Argument): Argument {
	const pattern = String(expression ?? '');
	if (pattern.length > 1024) throw new Error('#VALUE!');
	try {
		const compiled = RE2JS.compile(pattern);
		let budget = 8_000_000;
		return elementwise(input, null, value => {
			const text = String(value ?? '');
			const matcher = compiled.matcher(text);
			budget -= (text.length + 1) * matcher.programSize();
			if (budget < 0) throw new Error('#NUM!');
			if (operation === 'match') return matcher.find();
			if (operation === 'extract') {
				if (!matcher.find()) throw new Error('#N/A');
				return matcher.group(matcher.groupCount() ? 1 : 0) ?? '';
			}
			const template = String(replacement ?? '');
			let result = '', offset = 0;
			while (matcher.find()) {
				result += text.slice(offset, matcher.start()) + template.replace(/\$(\d{1,2}|\$|&)/gu, (_, token: string) =>
					token === '$' ? '$' : matcher.group(token === '&' ? 0 : Number(token)) ?? '');
				offset = matcher.end();
				if (result.length > 32767) throw new Error('#VALUE!');
			}
			return result + text.slice(offset);
		});
	} catch (error) {
		if (error instanceof Error && error.message.startsWith('#')) throw error;
		throw new Error('#VALUE!');
	}
}

export const arrayFunctions: ReadonlyMap<string, (...args: Argument[]) => Argument> = new Map([
	['FILTER', filter], ['SORTN', sortN], ['SPLIT', split],
	['REGEXMATCH', (text, pattern) => regex('match', text, pattern)],
	['REGEXEXTRACT', (text, pattern) => regex('extract', text, pattern)],
	['REGEXREPLACE', (text, pattern, replacement) => regex('replace', text, pattern, replacement)],
]);

function values(arg: Argument): Scalar[] {
	return Array.isArray(arg) ? arg.flat() : [arg];
}

function lookup(key: Argument, range: Argument, mode: Argument = 0, direction: Argument = 1): number {
	const list = values(range);
	const normalize = (value: Argument) => typeof value === 'string' ? value.toUpperCase() : value;
	const target = normalize(key);
	const reverse = Number(direction) < 0;
	let best = Infinity, found = -1;
	for (let offset = 0; offset < list.length; offset++) {
		const i = reverse ? list.length - 1 - offset : offset;
		if (normalize(list[i]) === target) return i;
		if (mode === 0) continue;
		if (mode !== 1 && mode !== -1) throw new Error('#VALUE!');
		const delta = (Number(list[i]) - Number(key)) * mode;
		if (delta > 0 && delta < best) { best = delta; found = i; }
	}
	return found;
}

// The library's XIRR loop has no iteration limit. Stop on non-convergence.
function xirr(amounts: Argument, dates: Argument, guess: Argument = 0.1): number {
	const cash = values(amounts).map(Number);
	const days = values(dates).map(Number);
	if (cash.length !== days.length || !cash.some(n => n > 0) || !cash.some(n => n < 0)) throw new Error('#NUM!');
	const years = days.map(day => (day - days[0]) / 365);
	let rate = Number(guess);
	for (let step = 0; step < 100 && Number.isFinite(rate) && rate > -1; step++) {
		let net = 0, slope = 0;
		for (let i = 0; i < cash.length; i++) {
			const discounted = cash[i] / (1 + rate) ** years[i];
			net += discounted;
			slope -= years[i] * discounted / (1 + rate);
		}
		if (Math.abs(net) < 1e-9) return rate;
		if (!slope) break;
		const change = net / slope;
		rate -= change;
		if (Math.abs(change) < 1e-10) return rate;
	}
	throw new Error('#NUM!');
}

// Compatibility names and worksheet functions whose defaults differ from Formula.js.
const overrides: Record<string, Calculation> = {
	CEILING: (number, step = 1) => formulas.CEILING(number, step),
	FLOOR: (number, step = 1) => formulas.FLOOR(number, step),
	'ERF.PRECISE': formulas.ERF, 'ERFC.PRECISE': formulas.ERFC,
	CONFIDENCE: formulas.CONFIDENCE.NORM, 'FORECAST.LINEAR': formulas.FORECAST,
	MODE: formulas.MODE.SNGL, PERCENTILE: formulas.PERCENTILE.INC, PERCENTRANK: formulas.PERCENTRANK.INC,
	POISSON: formulas.POISSON.DIST, QUARTILE: formulas.QUARTILE.INC, RANK: formulas.RANK.EQ,
	STDEV: formulas.STDEV.S, VAR: formulas.VAR.S, WEIBULL: formulas.WEIBULL.DIST,
	COUNTUNIQUE: (...args) => new Set(args.flatMap(values)).size,
	'AVERAGE.WEIGHTED': (...args) => {
		let total = 0, weight = 0;
		for (let i = 0; i < args.length; i += 2) {
			const data = values(args[i]), weights = values(args[i + 1]);
			if (data.length !== weights.length) throw new Error('#VALUE!');
			for (const [j, value] of data.entries()) {
				total += Number(value) * Number(weights[j]);
				weight += Number(weights[j]);
			}
		}
		if (!weight) throw new Error('#DIV/0!');
		return total / weight;
	},
	ISBETWEEN: (n, low, high, left = true, right = true) =>
		(left ? Number(n) >= Number(low) : Number(n) > Number(low)) && (right ? Number(n) <= Number(high) : Number(n) < Number(high)),
	ISEMAIL: value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(String(value)),
	ISURL: value => {
		try { return !!new URL(String(value)).hostname; }
		catch { return false; }
	},
	HYPERLINK: (url, label = url) => label,
	ENCODEURL: value => encodeURIComponent(String(value)),
	JOIN: (delimiter, ...args) => args.flatMap(values).join(String(delimiter)),
	TO_DATE: Number,
	EPOCHTODATE: (time, unit = 1) => Number(time) / (86400 * 1000 ** (Number(unit) - 1)) + 25569,
	XIRR: xirr,
	MATCH: (key, range, mode = 1) => {
		// Exact matches compare cell text literally, without constructing a RegExp from a cell.
		if (mode !== 0) return formulas.MATCH(key, range, mode);
		const index = lookup(key, range);
		if (index < 0) throw new Error('#N/A');
		return index + 1;
	},
	XMATCH: (key, range, mode, direction) => {
		const index = lookup(key, range, mode, direction);
		if (index < 0) throw new Error('#N/A');
		return index + 1;
	},
	XLOOKUP: (key, range, result, fallback, mode, direction) => {
		const index = lookup(key, range, mode, direction);
		if (index < 0 && fallback === undefined) throw new Error('#N/A');
		return index < 0 ? fallback : values(result)[index];
	},
	// Euclid's algorithm avoids trial division up to the square root of arbitrary cell values.
	LCM: (...args) => args.flatMap(values).reduce<number>((product, value) => {
		const n = Math.trunc(Number(value));
		if (n < 0 || !Number.isSafeInteger(n)) throw new Error('#NUM!');
		if (!product || !n) return 0;
		return product / formulas.GCD(product, n) * n;
	}, 1),
};

// Only resolve names from the static catalog. A cell never selects a JavaScript property.
function resolve(name: string): Calculation | undefined {
	if (Object.hasOwn(overrides, name)) return overrides[name];
	let implementation: unknown = formulas;
	for (const part of name.split('.')) {
		if (!implementation || !Object.hasOwn(implementation, part)) {
			implementation = Reflect.get(formulas, name.replaceAll('.', ''));
			break;
		}
		implementation = Reflect.get(implementation as object, part);
	}
	return typeof implementation === 'function' ? implementation as Calculation : undefined;
}

const calculations = new Map(functionGroups.flatMap(group => group.items.map(({ name, signature }) => {
	const parameters = signature.slice(name.length + 1, -1).split(', ').filter(Boolean);
	const min = parameters.filter(arg => !arg.startsWith('[') && arg !== '…').length;
	const max = parameters.includes('…') ? Infinity : parameters.length;
	return [name, { run: resolve(name), min, max }] as const;
})));

export function canCalculate(name: string, arity?: number): boolean {
	const entry = calculations.get(name);
	return !!entry && (!!entry.run || arrayFunctions.has(name) || name === 'LET' || name === 'ISFORMULA')
		&& (arity === undefined || arity >= entry.min && arity <= entry.max);
}

/** Snapshot the allowlist once per worker. A missing upper bound is variadic. */
export function calculationSignatures(): string {
	const rows: string[] = [];
	for (const [name, { min, max }] of calculations) {
		if (canCalculate(name)) rows.push([name, min, Number.isFinite(max) ? max : ''].join(','));
	}
	return rows.join('\n');
}

/** Bound arguments that determine iteration counts or output sizes before dispatching to the library. */
function checkSize(name: string, args: Argument[]): void {
	const limit = (value: Argument, maximum = maxSheetCells) => {
		if (value !== undefined && !(Math.abs(Number(value)) <= maximum)) throw new Error('#NUM!');
	};
	switch (name) {
		case 'REPT': limit(args[1], 32767 / Math.max(1, String(args[0]).length)); break;
		case 'BASE': limit(args[2], 32767); break;
		case 'ROMAN': limit(args[0], 3999); break;
		case 'FACT': case 'COMBIN': case 'PERMUT':
			limit(args[0], 170);
			if (Number(args[0]) < 0 || Number(args[1]) < 0 || Number(args[1]) > Number(args[0])) throw new Error('#NUM!');
			break;
		case 'FREQUENCY': limit(values(args[0]).length * values(args[1]).length, maxSheetCells * 4); break;
		case 'CONCAT': case 'CONCATENATE': case 'JOIN': case 'TEXTJOIN': {
			const start = name === 'JOIN' ? 1 : name === 'TEXTJOIN' ? 2 : 0;
			const separator = start ? String(args[0] ?? '').length : 0;
			let size = -separator;
			for (const arg of args.slice(start)) {
				for (const value of values(arg)) {
					if (name === 'TEXTJOIN' && args[1] && !value) continue;
					size += separator + String(value ?? '').length;
					if (size > 32767) throw new Error('#VALUE!');
				}
			}
			break;
		}
		case 'SUBSTITUTE':
			if (!String(args[1]).length || String(args[0]).length * Math.max(1, String(args[2]).length) > maxSheetCells) throw new Error('#VALUE!');
			break;
		case 'CUMIPMT': case 'CUMPRINC': limit(args[3]); limit(args[4]); break;
		case 'DB': case 'DDB': limit(args[2]); limit(args[3]); break;
		case 'WORKDAY': case 'WORKDAY.INTL': case 'NETWORKDAYS': case 'NETWORKDAYS.INTL': {
			const holidays = args[name.endsWith('.INTL') ? 3 : 2];
			const days = name.startsWith('WORKDAY') ? Number(args[1]) : formulas.DAYS(args[1], args[0]);
			limit(Number(days) * Math.max(1, values(holidays).length));
			break;
		}
		case 'BINOM.INV': case 'CRITBINOM': limit(args[0], 10000); break;
		case 'BINOM.DIST.RANGE': limit(args[0]); limit(args[2]); limit(args[3]); break;
		case 'HSTACK': case 'VSTACK': case 'MMULT': {
			let width = 0, height = 0;
			for (const arg of args) {
				const rows = Array.isArray(arg) ? arg.length : 1;
				const cols = Array.isArray(arg) ? arg[0]?.length ?? 0 : 1;
				width = name === 'HSTACK' ? width + cols : Math.max(width, cols);
				height = name === 'VSTACK' ? height + rows : Math.max(height, rows);
			}
			if (width * height > maxSheetCells) throw new Error('#NUM!');
			if (name === 'MMULT' && Array.isArray(args[0]) && Array.isArray(args[1])) {
				limit(args[0].length * args[1].length * args[1][0].length, maxSheetCells * 8);
			}
		}
	}
}

export function calculateFunction(name: string, args: Argument[]): Argument {
	const arrayFunction = arrayFunctions.get(name);
	if (arrayFunction) return arrayFunction(...args);
	const run = calculations.get(name)?.run;
	if (!run) throw new Error('#NAME?');
	checkSize(name, args);
	let result = run(...args);
	// Formula.js also uses arrays for tuple-like scalar return values.
	while (Array.isArray(result)) result = result[0];
	if (result instanceof Error) throw result;
	if (result instanceof Date) {
		result = dateToSerial([result.getFullYear(), result.getMonth() + 1, result.getDate(), result.getHours(), result.getMinutes(), result.getSeconds()]);
	}
	if (typeof result === 'string' || typeof result === 'boolean' || typeof result === 'number') return result;
	throw new Error('#VALUE!');
}
