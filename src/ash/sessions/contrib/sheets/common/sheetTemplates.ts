const encoder = new TextEncoder();

export type FormulaTemplate = 'relative' | 'same';
export type TemplateColumns = readonly (FormulaTemplate | undefined)[];

/** A snapshot may contain edits to individual members of a shared column.
 * Keep its original first row even when the first formula itself changed. */
export interface TemplateOverrides {
	readonly first: readonly string[];
	readonly offsets: readonly number[];
}

export interface SheetOpening {
	readonly templates: TemplateColumns;
	readonly overrides?: TemplateOverrides;
	/** Undefined when eligibility needs to be checked at cell level. */
	readonly count?: number;
}

// Match the whole string. Only decimal row numbers in A1 references may
// advance. Never normalize quoted text, numeric constants or function names.
export function filledFormula(first: string, height: number) {
	if (!/^=[A-Za-z0-9_.,:+*/^&<>=() -]+$/.test(first)) return;
	const parts: { start: number; end: number; row: number; text: string; }[] = [];
	let start = 0;
	for (const token of first.matchAll(/[A-Za-z_][A-Za-z0-9_.]*/g)) {
		const ref = /^[A-Za-z]{1,4}([1-9]\d{0,5})$/.exec(token[0]);
		if (!ref || /^\s*\(/.test(first.slice(token.index + token[0].length))) continue;
		// Exclude exponents, malformed identifiers and addresses that would
		// exceed the evaluator's six-digit row limit when copied down.
		if (/[\d.]/.test(first[token.index - 1]) || Number(ref[1]) + height - 1 > 999999) return;
		const end = token.index + token[0].length;
		const digits = end - ref[1].length;
		parts.push({ start, end: digits, row: Number(ref[1]), text: first.slice(start, digits) });
		start = end;
	}
	if (!parts.length) return;
	const source = encoder.encode(first);
	const render = (row: number) => {
		let value = '';
		for (const part of parts) value += part.text + (part.row + row);
		return value + first.slice(start);
	};
	const matches = (raw: string, row: number) => {
		if (raw.length > 4097) return false;
		let pos = 0;
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			// Compare long literal runs at once. Avoid substrings for short A1 prefixes.
			if (part.text.length >= 6) {
				if (raw.indexOf(part.text, pos) !== pos) return false;
				pos += part.text.length;
			} else {
				for (let j = part.start; j < part.end; j++) {
					if (raw.charCodeAt(pos++) !== source[j]) return false;
				}
			}
			if (raw.charCodeAt(pos) === 48) return false;
			let value = 0;
			while (pos < raw.length) {
				const digit = raw.charCodeAt(pos) - 48;
				if ((digit >>> 0) > 9) break;
				value = value * 10 + digit;
				pos++;
			}
			if (value !== part.row + row) return false;
		}
		if (raw.length - pos !== source.length - start) return false;
		for (let j = start; j < source.length; j++) {
			if (raw.charCodeAt(pos++) !== source[j]) return false;
		}
		return true;
	};
	// Persist the literal pieces and row numbers, independent of future changes
	// to the formula tokenizer.
	const segments = () => [...parts.flatMap(({ text, row }) => [text, row]), first.slice(start)];
	return { matches, render, segments };
}

/** Start one candidate per formula column. The caller discards it on
 * the first mismatch, including a missing field in a ragged paste. */
export function templateCandidate(first: string, second: string, height: number) {
	if (!first.startsWith('=') || first.length > 4097) return;
	if (second === first) return { kind: 'same' as const, matches: (raw: string) => raw === first };
	const matches = filledFormula(first, height)?.matches;
	if (matches && matches(second, 1)) return { kind: 'relative' as const, matches };
}

export function detectTemplates(rows: number, width: number, raw: (row: number, column: number) => string): TemplateColumns | undefined {
	const columns = new Array<FormulaTemplate | undefined>(width);
	let shared = false;
	for (let c = 0; c < width; c++) {
		const candidate = templateCandidate(raw(0, c), raw(1, c), rows);
		if (!candidate) continue;
		let r = 2;
		for (; r < rows && candidate.matches(raw(r, c), r); r++) { /* Verify the entire column. */ }
		if (r !== rows) continue;
		columns[c] = candidate.kind;
		shared = true;
	}
	return shared ? columns : undefined;
}
