export interface CellAddress { readonly row: number; readonly column: number; }

export interface SheetRange {
	readonly top: number;
	readonly left: number;
	readonly bottom: number;
	readonly right: number;
}

export function getColumnName(column: number): string {
	let name = '';
	for (let index = column + 1; index > 0; index = Math.floor((index - 1) / 26)) {
		name = String.fromCharCode(65 + (index - 1) % 26) + name;
	}
	return name;
}

export function parseAddress(value: string): CellAddress | undefined {
	const match = /^([A-Z]{1,4})([1-9]\d{0,5})$/u.exec(value.trim().toUpperCase());
	if (!match) return undefined;
	let col = 0;
	for (const letter of match[1]) col = col * 26 + letter.charCodeAt(0) - 64;
	return { row: Number(match[2]) - 1, column: col - 1 };
}

export function cellRange(start: CellAddress, end = start): SheetRange {
	return {
		top: Math.min(start.row, end.row), bottom: Math.max(start.row, end.row),
		left: Math.min(start.column, end.column), right: Math.max(start.column, end.column),
	};
}

export function parseCellRange(input: string): SheetRange | undefined {
	const parts = input.split(':');
	const start = parseAddress(parts[0]);
	const end = parts.length === 1 ? start : parseAddress(parts[1]);
	if (parts.length > 2 || !start || !end) return undefined;
	return cellRange(start, end);
}
