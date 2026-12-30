import { functionGroups, type SheetFunction } from './sheetFunctions.js';
import { parseSheetRange, rangeLabel, type SheetRange } from './sheetRanges.js';
import type { NamedRange } from './worksheet.js';

const catalog = new Map(functionGroups.flatMap(group => group.items.map(item => [item.name, item] as const)));
const pairs = new Set(['SUMIFS', 'COUNTIFS', 'AVERAGEIFS', 'MAXIFS', 'MINIFS', 'AVERAGE.WEIGHTED', 'COUNTUNIQUEIFS', 'IFS', 'LET', 'SWITCH']);

export interface FormulaReference {
	readonly start: number;
	readonly end: number;
	readonly range: SheetRange;
	readonly color: number;
}

export interface FormulaGuide {
	readonly item: SheetFunction;
	readonly start: number;
	readonly index: number;
	readonly parameters: string[];
	readonly active: number;
}

interface Call {
	readonly name: string;
	readonly start: number;
	readonly open: number;
	index: number;
}

/** The ellipsis repeats one argument or a pair. LET ends in a result expression. */
function guideAt(call: Call, endsHere: boolean): FormulaGuide | undefined {
	const { name, start, index } = call;
	const item = catalog.get(name);
	if (!item || item.signature.endsWith('()')) return undefined;
	const parameters = item.signature.slice(name.length + 1, -1).split(', ');
	const repeat = parameters.indexOf('…');
	let active = index;
	if (repeat >= 0 && index >= repeat) {
		const length = pairs.has(name) ? 2 : 1;
		active = repeat - length + (index - repeat) % length;
		if (endsHere && repeat + 1 < parameters.length && (index - repeat) % length === 0) active = repeat + 1;
	}
	return { item, start, index, parameters, active };
}

// Incomplete identifiers and unclosed strings are normal while typing.
const tokens = /"(?:[^"]|"")*"?|'(?:[^']|'')*'?|(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?|[\p{L}_][\p{L}\p{M}\p{N}_.]*|\S/giu;

export function formulaHelp(text: string, caret: number, names: readonly NamedRange[] = []) {
	const references: FormulaReference[] = [];
	const colors = new Map<string, number>();
	const stack: Call[] = [];
	let brackets: [number, number] | undefined;
	let guide: FormulaGuide | undefined;
	let previous = '', previousAt = 0, quoted = false;
	const parts = Array.from(text.matchAll(tokens));
	const ranges = new Map(names.map(entry => [entry.name.toUpperCase(), entry.range]));
	for (const [i, match] of parts.entries()) {
		const token = match[0], at = match.index!;
		if (token === '(') {
			const call = { name: previous.toUpperCase(), start: previousAt, open: at, index: 0 };
			stack.push(call);
		} else if (token === ')') {
			const call = stack.pop();
			if (call && (caret === at || caret === at + 1 || caret === call.open || caret === call.open + 1)) {
				if (!brackets || caret === at + 1 || caret === call.open + 1) brackets = [call.open, at];
			}
		} else if (token === ',') {
			const call = stack.at(-1);
			if (call) call.index++;
		} else if (token.startsWith('"') || token.startsWith("'")) {
			if (caret > at && (caret < at + token.length || caret === at + token.length && token.split(token[0]).length % 2 === 0)) quoted = true;
		} else if (previous !== ':' && parts[i + 1]?.[0] !== '(' && /^[\p{L}_]/u.test(token)) {
			const to = parts[i + 1]?.[0] === ':' ? parts[i + 2] : undefined;
			const area = to && parseSheetRange(token + ':' + to[0]);
			const range = area || ranges.get(token.toUpperCase()) || parseSheetRange(token);
			if (range) {
				const key = rangeLabel(range);
				const color = colors.get(key) ?? colors.size;
				colors.set(key, color);
				references.push({ start: at, end: area ? to!.index! + to![0].length : at + token.length, color, range });
			}
		}
		if (at < caret && (parts[i + 1]?.index ?? text.length) >= caret) {
			const current = stack.slice().reverse().find(call => catalog.has(call.name));
			if (current) guide = guideAt(current, /^\s*(?:\)|$)/u.test(text.slice(caret)));
		}
		previous = token;
		previousAt = at;
	}
	const before = text.slice(0, caret);
	const prefix = !quoted && !/[\p{L}\p{M}\p{N}_.]/u.test(text[caret] ?? '')
		? /[=+\-*/^(,<>&]\s*([\p{L}_][\p{L}\p{M}\p{N}_.]*)?$/u.exec(before) : null;
	const canPoint = !quoted && /[=+\-*/^(,<>&:]\s*$/u.test(before) && /^\s*(?:[),+\-*/^<>=&:]|$)/u.test(text.slice(caret));
	return { guide, references, brackets, canPoint, prefix: prefix ? prefix[1] ?? '' : undefined };
}
