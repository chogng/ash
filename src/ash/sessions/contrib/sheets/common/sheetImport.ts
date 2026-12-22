import { maxTableCells } from '../../table/common/worksheet.js';

export const maxImportSize = 4_000_000;

/** Read quoted CSV/TSV fields and check rectangular size before padding ragged rows. */
export function parseSheetText(text: string, separator: ',' | '\t'): string[][] | undefined {
	if (text.length > maxImportSize) return undefined;
	const rows: string[][] = [];
	let row: string[] = [];
	let width = 1;
	const source = text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
	for (let i = 0; i <= source.length;) {
		let value = '';
		if (source[i] === '"') {
			i++;
			while (true) {
				const end = source.indexOf('"', i);
				if (end < 0) return undefined;
				value += source.slice(i, end);
				i = end + 1;
				if (source[i] !== '"') break;
				value += '"';
				i++;
			}
			if (i < source.length && source[i] !== separator && source[i] !== '\n') return undefined;
		} else {
			const start = i;
			while (i < source.length && source[i] !== separator && source[i] !== '\n') i++;
			value = source.slice(start, i);
		}
		row.push(value);
		width = Math.max(width, row.length);
		if (width * (rows.length + 1) > maxTableCells) return undefined;
		if (source[i++] !== separator) {
			rows.push(row);
			row = [];
			if (i >= source.length) break;
		}
	}
	for (const line of rows) while (line.length < width) line.push('');
	return rows;
}
