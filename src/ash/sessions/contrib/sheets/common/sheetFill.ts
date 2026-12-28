import { indexTableText, maxImportSize, parseTableText, tableField } from '../../../common/delimitedText.js';
import { BlockChanges, formulaReference, growTable, type CellAddress } from './sheetCells.js';
import { formulaCopies, isVolatile, translateFormula } from './sheetFormula.js';
import type { SheetRange } from './sheetRanges.js';
import { filledFormula, templateCandidate, type FormulaTemplate, type TemplateColumns } from './sheetTemplates.js';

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
				const copy = formulaCopies(source[top + r]?.[left] ?? '');
				for (let c = 0; c < width; c++) rows[r][c] = copy(0, c);
			}
			return new SheetBlock(rows);
		}
		const templates = new Array<FormulaTemplate | undefined>(width);
		let shared = false;
		for (let c = 0; c < width; c++) {
			const seed = (direction === 'down' ? source[top]?.[left + c] : source[active.row]?.[active.column]) ?? '';
			const dr = direction === 'down' ? 0 : top - active.row;
			const dc = direction === 'down' ? 0 : left + c - active.column;
			const first = translateFormula(seed, dr, dc);
			rows[0][c] = first;
			if (!first.startsWith('=') || (!first.includes('#REF!') && ![...first.matchAll(formulaReference)].some(match => match[1]))) {
				for (let r = 1; r < height; r++) rows[r][c] = first;
				if (height >= 256 && first.startsWith('=') && first.length <= 4097) {
					templates[c] = 'same';
					shared = true;
				}
				continue;
			}
			// The normal translator canonicalizes ranges and lowercase addresses.
			// Check the far endpoint too. An out-of-bounds reference must still
			// turn into #REF! at exactly the same row as an individual copy.
			const pattern = height > 1 && first.length <= 4097 ? filledFormula(first, height) : undefined;
			const last = pattern?.render(height - 1);
			if (pattern && last && last.length <= 4097 && last === translateFormula(seed, dr + height - 1, dc)) {
				for (let r = 1; r < height; r++) rows[r][c] = pattern.render(r);
				if (height >= 256) {
					templates[c] = 'relative';
					shared = true;
				}
			} else {
				const copy = formulaCopies(seed);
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
