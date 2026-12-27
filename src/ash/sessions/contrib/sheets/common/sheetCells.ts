import type { SheetRange } from './sheetRanges.js';

export interface CellAddress { readonly row: number; readonly column: number; }

// Match whole references and ranges, skipping quoted text, longer names and calls such as LOG10(...).
export const formulaReference = /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{M}\p{N}_.])([A-Za-z]{1,4}[1-9]\d{0,5})(?:\s*:\s*([A-Za-z]{1,4}[1-9]\d{0,5}))?(?![\p{L}\p{M}\p{N}_.]|\s*\()/gu;

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
export function isNumeric(text: string): boolean {
	return numeric.test(text.trim()) && Number.isFinite(Number(text));
}

export function setTableCells(cells: string[][], row: number, column: number, values: readonly (readonly string[])[], changes?: CellAddress[]): void {
	const width = Math.max(cells[0].length, column + values.reduce((width, line) => Math.max(width, line.length), 0));
	while (cells.length < row + values.length) cells.push(Array<string>(cells[0].length).fill(''));
	if (width > cells[0].length) for (const line of cells) while (line.length < width) line.push('');
	for (const [offset, line] of values.entries()) {
		for (const [cell, value] of line.entries()) {
			if (cells[row + offset][column + cell] === value) continue;
			cells[row + offset][column + cell] = value;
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
