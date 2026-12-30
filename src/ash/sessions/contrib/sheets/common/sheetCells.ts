import type { SheetRange } from './sheetRanges.js';

export interface CellAddress { readonly row: number; readonly column: number; }

/** Keep the changed offsets compact for a dense paste. Only sparse requests,
 * coalesced edits and local calculations need the individual addresses. */
export class BlockChanges {
	constructor(private readonly offsets: Uint32Array, private readonly top: number, private readonly left: number,
		private readonly width: number, readonly nonVolatile: boolean) { }

	get length(): number { return this.offsets.length; }
	get firstColumn(): number { return this.left + this.offsets[0] % this.width; }

	*[Symbol.iterator](): IterableIterator<CellAddress> {
		for (const offset of this.offsets) {
			yield { row: this.top + Math.floor(offset / this.width), column: this.left + offset % this.width };
		}
	}
}

export type InputChanges = readonly CellAddress[] | BlockChanges;

// Match whole references and ranges, skipping quoted text, longer names and calls such as LOG10(...).
export const formulaReference = /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{M}\p{N}_.])([A-Za-z]{1,4}[1-9]\d{0,5})(?:\s*:\s*([A-Za-z]{1,4}[1-9]\d{0,5}))?(?![\p{L}\p{M}\p{N}_.]|\s*\()/gu;

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
export function parseCellNumber(text: string, allowPercent = false): number | undefined {
	const input = text.trim();
	const percent = allowPercent && input.endsWith('%');
	const literal = percent ? input.slice(0, -1) : input;
	if (!numeric.test(literal)) return undefined;
	const value = Number(literal);
	return Number.isFinite(value) ? percent ? value / 100 : value : undefined;
}

export function isNumeric(text: string): boolean {
	return parseCellNumber(text) !== undefined;
}

/** Display values can include a percent sign. Raw worksheet numbers cannot. */
export function parseDisplayNumber(text: string): number | undefined {
	return parseCellNumber(text, true);
}

export function growTable(cells: string[][], height: number, width: number): void {
	width = Math.max(cells[0].length, width);
	if (width > cells[0].length) for (const line of cells) while (line.length < width) line.push('');
	while (cells.length < height) cells.push(Array<string>(width).fill(''));
}

export function setTableCells(cells: string[][], row: number, column: number, values: readonly (readonly string[])[], changes?: CellAddress[]): void {
	const width = values.reduce((width, line) => Math.max(width, line.length), 0);
	growTable(cells, row + values.length, column + width);
	for (let offset = 0; offset < values.length; offset++) {
		const line = values[offset], target = cells[row + offset];
		for (let cell = 0; cell < line.length; cell++) {
			const value = line[cell];
			if (target[column + cell] === value) continue;
			target[column + cell] = value;
			changes?.push({ row: row + offset, column: column + cell });
		}
	}
}

export function selectionText(range: SheetRange, read: (row: number, column: number) => string): string {
	const { top, left, bottom, right } = range;
	const rows: string[] = [];
	for (let row = top; row <= bottom; row++) {
		const values: string[] = [];
		for (let column = left; column <= right; column++) {
			const value = read(row, column);
			values.push(/[\t\n"]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value);
		}
		rows.push(values.join('\t'));
	}
	return rows.join('\n');
}
