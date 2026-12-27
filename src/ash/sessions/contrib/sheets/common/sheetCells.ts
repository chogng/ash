export interface CellAddress { readonly row: number; readonly column: number; }

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
export function isNumeric(text: string): boolean {
	return numeric.test(text.trim()) && Number.isFinite(Number(text));
}

export function setTableCells(cells: string[][], row: number, column: number, values: readonly (readonly string[])[]): void {
	const width = Math.max(cells[0].length, column + values.reduce((width, line) => Math.max(width, line.length), 0));
	while (cells.length < row + values.length) cells.push(Array<string>(cells[0].length).fill(''));
	for (const line of cells) while (line.length < width) line.push('');
	for (const [offset, line] of values.entries()) {
		for (const [cell, value] of line.entries()) cells[row + offset][column + cell] = value;
	}
}
