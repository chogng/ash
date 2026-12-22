import { localize } from '../../nls.js';

export const maxTableCells = 262_144;

export function getColumnName(column: number): string {
	let name = '';
	for (let index = column + 1; index > 0; index = Math.floor((index - 1) / 26)) {
		name = String.fromCharCode(65 + (index - 1) % 26) + name;
	}
	return name;
}

export function isTableRows(value: unknown): value is string[][] {
	if (!Array.isArray(value) || !Array.isArray(value[0]) || value[0].length === 0) return false;
	const width = value[0].length;
	return value.every(row => Array.isArray(row) && row.length === width && row.every(cell => typeof cell === 'string'));
}

export const maxImportSize = 4_000_000;

// Spreadsheet copies favor tabs. Tabs embedded in quoted CSV fields are part of the value.
function clipboardSeparator(text: string): ',' | '\t' {
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '"' && (quoted || i === 0 || /[,\t\r\n]/u.test(text[i - 1]))) {
			if (quoted && text[i + 1] === '"') i++;
			else quoted = !quoted;
		} else if (!quoted && text[i] === '\t') return '\t';
	}
	return ',';
}

/** Read quoted CSV/TSV fields and check rectangular size before padding ragged rows. */
export function parseTableText(text: string, separator: ',' | '\t' | 'auto', padRows = true): string[][] | undefined {
	if (text.length > maxImportSize) return undefined;
	const rows: string[][] = [];
	let row: string[] = [];
	let width = 1;
	const source = text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
	if (separator === 'auto') separator = clipboardSeparator(source);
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
	// Pasting into existing cells must not clear values beyond the end of a short row.
	if (padRows) {
		for (const line of rows) while (line.length < width) line.push('');
	}
	return rows;
}

export const csvExport = {
	extension: 'csv',
	name: 'CSV',
	get label() { return localize({ bundle: 'ash.artifacts', key: 'exportCsv' }, 'Export CSV'); },
};

export function toCsv(rows: readonly (readonly string[])[]): string {
	return rows.map(row => row.map(value => `"${value.replaceAll('"', '""')}"`).join(',')).join('\r\n');
}
