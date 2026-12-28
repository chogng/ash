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

// Check the complete shape before exposing any model writes. A field's end
// points at its delimiter (or the end of the source), even for quoted fields.
function scanTable(source: string, separator: ',' | '\t', field: (start: number, end: number, last: boolean) => void) {
	let width = 0, height = 0, columns = 0;
	let nextSeparator = -1, nextLine = -1;
	for (let i = 0; i <= source.length;) {
		const start = i;
		if (source[i] === '"') {
			i++;
			while (true) {
				const end = source.indexOf('"', i);
				if (end < 0) return undefined;
				i = end + 1;
				if (source[i] !== '"') break;
				i++;
			}
			if (i < source.length && source[i] !== separator && source[i] !== '\n') return undefined;
		} else {
			// Each search advances monotonically, including across quoted cells.
			if (nextSeparator < i) {
				nextSeparator = source.indexOf(separator, i);
				if (nextSeparator < 0) nextSeparator = source.length;
			}
			if (nextLine < i) {
				nextLine = source.indexOf('\n', i);
				if (nextLine < 0) nextLine = source.length;
			}
			i = Math.min(nextSeparator, nextLine);
		}
		width = Math.max(width, ++columns);
		if (width * (height + 1) > maxTableCells) return undefined;
		const last = source[i] !== separator;
		field(start, i, last);
		i++;
		if (last) {
			height++;
			columns = 0;
			if (i >= source.length) break;
		}
	}
	return { height, width };
}

function normalized(text: string): string {
	const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
	return source.includes('\r') ? source.replace(/\r\n?/gu, '\n') : source;
}

export function tableField(source: string, start: number, end: number): string {
	if (start === end) return '';
	if (source.charCodeAt(start) !== 34) return source.slice(start, end);
	const quoted = source.slice(start + 1, end - 1);
	return quoted.includes('"') ? quoted.replaceAll('""', '"') : quoted;
}

/** A compact preflight for large pastes. No per-cell strings or rows are
 * allocated until the destination rectangle passes the editor's checks. */
export function indexTableText(text: string) {
	if (text.length > maxImportSize) return;
	const source = normalized(text);
	let ends = new Uint32Array(Math.min(maxTableCells, Math.max(256, Math.ceil(source.length / 12))));
	let count = 0;
	const size = scanTable(source, '\t', (_, end) => {
		if (count === ends.length) {
			const next = new Uint32Array(Math.min(maxTableCells, count * 2));
			next.set(ends);
			ends = next;
		}
		ends[count++] = end;
	});
	if (size) return { ...size, source, ends: ends.subarray(0, count) };
}

/** Read quoted CSV/TSV fields and check rectangular size before padding ragged rows. */
export function parseTableText(text: string, separator: ',' | '\t' | 'auto', padRows = true): string[][] | undefined {
	if (text.length > maxImportSize) return undefined;
	const source = normalized(text);
	const rows: string[][] = [];
	let row: string[] = [];
	const size = scanTable(source, separator === 'auto' ? clipboardSeparator(source) : separator, (start, end, last) => {
		row.push(tableField(source, start, end));
		if (last) {
			rows.push(row);
			row = [];
		}
	});
	if (!size) return;
	// Pasting into existing cells must not clear values beyond the end of a short row.
	if (padRows) {
		for (const line of rows) while (line.length < size.width) line.push('');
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
