import { RE2JS } from 're2js';
import { maxTableCells } from '../../../common/delimitedText.js';
import type { Argument, Scalar } from './sheetFunctionRuntime.js';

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
