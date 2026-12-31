import { indexTableText, maxImportSize, maxTableCells as maxSheetCells, parseTableText, tableField } from '../../../common/delimitedText.js';
import { BlockChanges, formulaCellName, formulaAddress, type FormulaAddress, formulaReference, growTable, type CellAddress, type SheetRange } from './sheetCells.js';

const encoder = new TextEncoder();
export const maxExpressionLength = 4096;
const maxFormulaLength = 1 + maxExpressionLength;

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
		if (raw.length > maxFormulaLength) return false;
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
function templateCandidate(first: string, second: string, height: number) {
	if (!first.startsWith('=') || first.length > maxFormulaLength) return;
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

const volatileCall = /\b(?:RAND(?:BETWEEN)?|TODAY|NOW)\s*\(/iu;

// Short arithmetic expressions usually have no calls. For longer formulas a
// separate search for '(' costs more than testing the call names directly.
export function isVolatile(raw: string): boolean {
	return (raw.length >= 16 || raw.includes('(')) && volatileCall.test(raw);
}

function moveAddress(address: FormulaAddress, rows: number, columns: number, mode: 'fill' | 'rebase'): string {
	const row = address.row + (mode === 'fill' && address.fixedRow ? 0 : rows);
	const column = address.column + (mode === 'fill' && address.fixedColumn ? 0 : columns);
	if (row < 0 || column < 0 || (row + 1) * (column + 1) > maxSheetCells) return '#REF!';
	return formulaCellName(address, row, column);
}

/** Parse the source addresses once for horizontal copies and formulas outside
 * the shared-column grammar. Each destination still has its own bounds check. */
export function formulaCopies(value: string, mode: 'fill' | 'rebase' = 'fill') {
	const parts: { before: string; address: FormulaAddress; }[] = [];
	let start = 0;
	if (value.startsWith('=')) {
		for (const match of value.matchAll(formulaReference)) {
			if (!match[1]) continue;
			parts.push({ before: value.slice(start, match.index), address: formulaAddress(match[1]) });
			if (match[2]) parts.push({ before: ':', address: formulaAddress(match[2]) });
			start = match.index + match[0].length;
		}
	}
	if (!parts.length) return undefined;
	const tail = value.slice(start);
	return (rows: number, columns: number) => {
		let result = '';
		for (const part of parts) result += part.before + moveAddress(part.address, rows, columns, mode);
		return result + tail;
	};
}

type Rows = readonly (readonly string[])[];

/** A generated block or the exact result of decoding one clipboard string.
 * The model copies strings from these rows and never takes ownership of them. */
export class SheetBlock {
	private constructor(readonly values: Rows, readonly templates?: TemplateColumns) { }

	get height(): number { return this.values.length; }
	get width(): number { return this.values[0].length; }

	static paste(text: string): SheetBlock | SheetTsv | undefined {
		if (!text || text.length > maxImportSize) return;
		if (!/[\t\n\r]/u.test(text)) return new SheetBlock([[text]]);
		if (text.length < 256) {
			const rows = parseTableText(text, '\t');
			return rows && new SheetBlock(rows);
		}
		const index = indexTableText(text);
		return index && new SheetTsv(index);
	}

	static fill(source: Rows, range: SheetRange, active: CellAddress, direction: 'anchor' | 'down' | 'right'): SheetBlock {
		const { top, left, bottom, right } = range;
		const height = bottom - top + 1, width = right - left + 1;
		const rows = Array.from({ length: height }, () => new Array<string>(width));
		if (direction === 'right') {
			for (let r = 0; r < height; r++) {
				const seed = source[top + r]?.[left] ?? '';
				const copy = formulaCopies(seed);
				for (let c = 0; c < width; c++) rows[r][c] = copy?.(0, c) ?? seed;
			}
			return new SheetBlock(rows);
		}
		const templates = new Array<FormulaTemplate | undefined>(width);
		const anchor = direction === 'anchor' ? source[active.row]?.[active.column] ?? '' : undefined;
		const copyAnchor = anchor !== undefined ? formulaCopies(anchor) : undefined;
		const dr = direction === 'down' ? 0 : top - active.row;
		let shared = false;
		for (let c = 0; c < width; c++) {
			const seed = anchor ?? source[top]?.[left + c] ?? '';
			const copy = direction === 'down' ? formulaCopies(seed) : copyAnchor;
			const dc = direction === 'down' ? 0 : left + c - active.column;
			const first = copy?.(dr, dc) ?? seed;
			rows[0][c] = first;
			if (!copy) {
				for (let r = 1; r < height; r++) rows[r][c] = first;
				if (height >= 256 && first.startsWith('=') && first.length <= maxFormulaLength) {
					templates[c] = 'same';
					shared = true;
				}
				continue;
			}
			// The normal translator canonicalizes ranges and lowercase addresses.
			// Check the far endpoint too. An out-of-bounds reference must still
			// turn into #REF! at exactly the same row as an individual copy.
			const pattern = height > 1 && first.length <= maxFormulaLength ? filledFormula(first, height) : undefined;
			const last = pattern?.render(height - 1);
			if (pattern && last && last.length <= maxFormulaLength && last === copy(dr + height - 1, dc)) {
				for (let r = 1; r < height; r++) rows[r][c] = pattern.render(r);
				if (height >= 256) {
					templates[c] = 'relative';
					shared = true;
				}
			} else {
				for (let r = 1; r < height; r++) rows[r][c] = copy(dr + r, dc);
			}
		}
		return new SheetBlock(rows, shared ? templates : undefined);
	}
}

type TableIndex = NonNullable<ReturnType<typeof indexTableText>>;

/** The first successful write decodes each field once. The clipboard keeps
 * only a flat array of the same strings, independent of later model edits. */
export class SheetTsv {
	readonly height: number;
	readonly width: number;
	private values?: string[];
	private checked?: TemplateColumns;
	get templates(): TemplateColumns | undefined { return this.checked; }

	private index?: TableIndex;
	private nonVolatile = false;

	constructor(index: TableIndex) {
		this.index = index;
		this.height = index.height;
		this.width = index.width;
	}

	write(cells: string[][], top: number, left: number): BlockChanges {
		const { height, width } = this;
		growTable(cells, top + height, left + width);
		const cached = this.values;
		// With no padding, each write consumes an offset before storing a
		// change. Reuse that prefix without touching any unread field ends.
		const rectangular = this.index?.ends.length === height * width;
		const offsets = rectangular && height >= 256 ? this.index!.ends : new Uint32Array(height * width);
		let changed = 0;
		if (cached) {
			for (let row = 0, i = 0; row < height; row++) {
				const target = cells[top + row];
				for (let c = 0; c < width; c++, i++) {
					if (target[left + c] === cached[i]) continue;
					target[left + c] = cached[i];
					offsets[changed++] = i;
				}
			}
			return new BlockChanges(offsets.subarray(0, changed), top, left, width, this.nonVolatile);
		}

		const { source, ends } = this.index!;
		const fields = height >= 256 ? new Array<string>(height * width) : undefined;
		const candidates = fields && new Array<ReturnType<typeof templateCandidate>>(width);
		let nonVolatile = !!candidates;
		let start = 0, field = 0;
		for (let row = 0, i = 0; row < height; row++) {
			const target = cells[top + row];
			let padding = false;
			for (let c = 0; c < width; c++, i++) {
				let value = '';
				if (!padding) {
					const end = ends[field++];
					value = tableField(source, start, end);
					start = end + 1;
					padding = !rectangular && (end === source.length || source.charCodeAt(end) === 10);
				}
				if (fields && candidates) {
					const candidate = candidates[c];
					if (row === 1) candidates[c] = templateCandidate(fields[c], value, height);
					else if (candidate && !candidate.matches(value, row)) candidates[c] = undefined;
					// A match changes only row digits. The first field already
					// established whether this formula calls a volatile function.
					if (!candidates[c] && value.startsWith('=') && isVolatile(value)) nonVolatile = false;
					fields[i] = value;
				}
				if (target[left + c] === value) continue;
				target[left + c] = value;
				offsets[changed++] = i;
			}
		}
		if (candidates) this.checked = candidates.some(Boolean) ? candidates.map(c => c?.kind) : [];
		this.nonVolatile = nonVolatile;
		if (fields) {
			this.values = fields;
			this.index = undefined;
		}
		return new BlockChanges(offsets.subarray(0, changed), top, left, width, this.nonVolatile);
	}
}

/** One entry per editor. A fill can become a clipboard source only if
 * the same selection is copied before the model changes. */
export class SheetPaste {
	private last?: { block: SheetBlock | SheetTsv; } & ({ text: string; } | { version: number; range: SheetRange; });

	modelChanged(): void {
		if (this.last && 'version' in this.last) this.last = undefined;
	}

	filled(block: SheetBlock, version: number, range: SheetRange): void {
		if (block.templates?.length) this.last = { block, version, range };
	}

	copied(text: string, version: number, range: SheetRange): void {
		const last = this.last;
		if (!last || 'text' in last) return;
		this.last = undefined;
		const { top, bottom, left, right } = last.range;
		if (version !== last.version || top !== range.top || bottom !== range.bottom || left !== range.left || right !== range.right) return;
		// Normalizing CRs or a leading BOM can change the decoded values.
		if (text.length <= maxImportSize && !text.includes('\r') && !text.startsWith('\uFEFF')) this.last = { text, block: last.block };
	}

	read(text: string): SheetBlock | SheetTsv | undefined {
		if (this.last && 'text' in this.last && this.last.text === text) return this.last.block;
		const block = SheetBlock.paste(text);
		this.last = block && block.height >= 256 ? { text, block } : undefined;
		return block;
	}
}
