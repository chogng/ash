import { isRecord } from '../../../../base/common/types.js';
import { growTable, type InputChanges } from './sheetCells.js';
import { isVolatile } from './sheetFormula.js';
import { filledFormula, type FormulaTemplate, type SheetOpening, type TemplateColumns } from './sheetTemplates.js';
import { isTableRows as isSheetRows, maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import { isWorkbook, type Workbook, type Worksheet } from './worksheet.js';

const minCells = 8192;
export const maxJournalEdits = 8192;
const maxText = 128 * 1024;
const maxExpanded = 16 * 1024 * 1024;

/** The final row may itself be an exception, so bound the full expansion
 * using the original template rather than the current last cell. */
function snapshotRows(rows: string[][], templates?: TemplateColumns, first: readonly string[] = rows[0]) {
	if (!templates?.some(Boolean) || templates.length !== rows[0].length) return rows;
	const height = rows.length;
	let expanded = 0;
	const columns = rows[0].map((_, column) => {
		const kind = templates[column];
		if (kind) {
			const seed = first[column];
			const formula = kind === 'relative' ? filledFormula(seed, height) : undefined;
			const parts = kind === 'same' ? [seed] : formula?.segments();
			const bound = height * (formula?.render(height - 1) ?? seed).length;
			if (parts && expanded + bound <= maxExpanded) {
				expanded += bound;
				return { parts };
			}
		}
		return rows.map(row => row[column]);
	});
	return { height, columns };
}

function readRows(value: unknown): { rows: string[][]; opening?: SheetOpening; } {
	if (isSheetRows(value)) return { rows: value };
	if (!isRecord(value) || typeof value.height !== 'number' || !Number.isInteger(value.height) || value.height < 1
		|| !Array.isArray(value.columns) || !value.columns.length || value.height * value.columns.length > maxSheetCells) {
		throw new TypeError('Invalid snapshot rows');
	}
	const { height, columns } = value;
	const rows = new Array<string[]>(height);
	for (let r = 0; r < height; r++) rows[r] = new Array<string>(columns.length);
	const templates = new Array<FormulaTemplate | undefined>(columns.length);
	let expanded = 0, count = 0, volatile = false;
	columns.forEach((column: unknown, c: number) => {
		if (Array.isArray(column) && column.length === height) {
			for (let r = 0; r < height; r++) {
				const raw: unknown = column[r];
				if (typeof raw !== 'string') throw new TypeError('Invalid snapshot cell');
				if (raw.startsWith('=')) {
					count++;
					volatile ||= isVolatile(raw);
				}
				rows[r][c] = raw;
			}
			return;
		}
		if (!isRecord(column) || !Array.isArray(column.parts) || column.parts.length % 2 !== 1) throw new TypeError('Invalid formula template');
		const parts = column.parts;
		let size = 0;
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			if (i % 2 === 0) {
				if (typeof part !== 'string') throw new TypeError('Invalid formula text');
				size += part.length;
			} else {
				if (!Number.isInteger(part) || part < 1 || part + height - 1 > 999999) throw new TypeError('Invalid formula row');
				size += String(part + height - 1).length;
			}
		}
		expanded += height * size;
		if (!parts[0].startsWith('=') || size > 4097 || expanded > maxExpanded) throw new TypeError('Invalid formula expansion');
		// Stored segments describe how to reproduce the text. Reuse them for
		// evaluation only if today's tokenizer shifts exactly the same digits.
		const first = parts.join('');
		if (parts.length === 1) templates[c] = 'same';
		else {
			const canonical = filledFormula(first, height)?.segments();
			if (canonical?.length === parts.length && canonical.every((part, j) => part === parts[j])) templates[c] = 'relative';
		}
		count += height;
		volatile ||= !templates[c] || isVolatile(first);
		for (let r = 0; r < height; r++) {
			let raw = parts[0];
			for (let i = 1; i < parts.length; i += 2) raw += (parts[i] + r) + parts[i + 1];
			rows[r][c] = raw;
		}
	});
	return { rows, opening: { templates, count: volatile ? undefined : count } };
}

/** The initial rows are immutable on disk. The head contains the latest metadata
 * and one value per edited address since that snapshot, including after reload.
 * Keep addresses independent of the current width so growing a table is cheap. */
export class WorkbookJournal {
	/** Only an acknowledged snapshot may be reused by the next save. */
	committed = false;
	private readonly edits = new Map<Worksheet, Set<number>>();
	private readonly openings = new WeakMap<Worksheet, SheetOpening>();
	private readonly limit: number;
	private count = 0;

	constructor(readonly book: Workbook) {
		this.limit = Math.min(maxJournalEdits, Math.floor(cellCount(book) / 4));
		for (const sheet of book.sheets) this.edits.set(sheet, new Set());
	}

	static enabled(book: Workbook): boolean {
		return cellCount(book) >= minCells && book.sheets.every(({ rows }) => rows.length * rows[0].length <= maxSheetCells);
	}

	takeOpening(sheet: Worksheet): SheetOpening | undefined {
		const opening = this.openings.get(sheet);
		this.openings.delete(sheet);
		return opening;
	}

	record(sheet: Worksheet, changes: InputChanges): boolean {
		this.openings.delete(sheet);
		const keys = this.edits.get(sheet);
		if (!keys || changes.length > this.limit) return false;
		const before = keys.size;
		for (const { row, column } of changes) keys.add(row * maxSheetCells + column);
		this.count += keys.size - before;
		return this.count <= this.limit;
	}

	/** A first edit to a legacy file can keep the original formula columns.
	 * Publish the edited members in the same bounded head as any later edits. */
	snapshot(columns: (sheet: Worksheet) => SheetOpening | undefined): string {
		let units = 0;
		return JSON.stringify(this.book.sheets.map(sheet => {
			const { rows } = sheet;
			const info = columns(sheet);
			if (!info?.overrides) return snapshotRows(rows, info?.templates);
			const width = rows[0].length;
			const { first, offsets } = info.overrides;
			const size = offsets.reduce((sum, key) => sum + rows[Math.floor(key / width)][key % width].length, 0);
			if (units + size > maxText || this.count + offsets.length > this.limit) {
				// Keep compressing the other columns when a large edit exceeds the budget.
				const intact = info.templates.slice();
				for (const key of offsets) intact[key % width] = undefined;
				return snapshotRows(rows, intact);
			}
			units += size;
			const keys = this.edits.get(sheet)!;
			for (const key of offsets) keys.add(Math.floor(key / width) * maxSheetCells + key % width);
			this.count += offsets.length;
			return snapshotRows(rows, info.templates, first);
		}));
	}

	layout() {
		let units = 0;
		const sheets = [];
		for (const sheet of this.book.sheets) {
			const { rows, ...metadata } = sheet;
			const height = rows.length, width = rows[0].length;
			const changes: (number | string)[] = [];
			for (const key of this.edits.get(sheet)!) {
				const row = Math.floor(key / maxSheetCells), column = key % maxSheetCells;
				const value = rows[row][column];
				units += value.length;
				if (units > maxText) return undefined;
				changes.push(row * width + column, value);
			}
			sheets.push({ metadata, height, width, changes });
		}
		return { ...this.book, sheets };
	}

	static read(layout: unknown, snapshot: unknown): WorkbookJournal {
		if (!isRecord(layout) || !Array.isArray(layout.sheets) || !Array.isArray(snapshot)
			|| layout.sheets.length !== snapshot.length) throw new TypeError('Invalid sheet snapshot');
		const edits: Set<number>[] = [];
		const openings: (SheetOpening | undefined)[] = [];
		let count = 0;
		const sheets = layout.sheets.map((item: unknown, i: number) => {
			const { rows, opening } = readRows(snapshot[i]);
			if (!isRecord(item) || !isRecord(item.metadata)) throw new TypeError('Invalid sheet rows');
			const { height, width, changes } = item;
			if (typeof height !== 'number' || !Number.isInteger(height) || height < rows.length
				|| typeof width !== 'number' || !Number.isInteger(width) || width < rows[0].length
				|| height * width > maxSheetCells || !Array.isArray(changes) || changes.length % 2
				|| count + changes.length / 2 > maxJournalEdits) throw new TypeError('Invalid sheet dimensions or edits');
			count += changes.length / 2;
			const reuse = opening && height === rows.length && width === rows[0].length ? opening : undefined;
			const first = reuse && changes.length ? rows[0].slice() : undefined;
			const exceptions = new Set<number>();
			let formulas = reuse?.count;
			growTable(rows, height, width);
			const keys = new Set<number>();
			edits.push(keys);
			for (let j = 0; j < changes.length; j += 2) {
				const offset = changes[j], value = changes[j + 1];
				if (!Number.isInteger(offset) || offset < 0 || offset >= height * width || typeof value !== 'string') throw new TypeError('Invalid cell edit');
				const row = Math.floor(offset / width), column = offset % width;
				const previous = rows[row][column];
				if (reuse && value !== previous) {
					if (reuse.templates[column]) exceptions.add(offset);
					if (formulas !== undefined) {
						if (previous.startsWith('=')) formulas--;
						if (value.startsWith('=')) formulas = isVolatile(value) ? undefined : formulas + 1;
					}
				}
				rows[row][column] = value;
				keys.add(row * maxSheetCells + column);
			}
			if (reuse) openings[i] = {
				templates: reuse.templates, count: formulas,
				overrides: first && exceptions.size ? { first, offsets: [...exceptions].sort((a, b) => a - b) } : undefined,
			};
			return { ...item.metadata, rows };
		});
		const book = { ...layout, sheets };
		if (!isWorkbook(book)) throw new TypeError('Invalid snapshot workbook');
		const journal = new WorkbookJournal(book);
		journal.committed = true;
		book.sheets.forEach((sheet, i) => {
			journal.edits.set(sheet, edits[i]);
			const opening = openings[i];
			if (opening) journal.openings.set(sheet, opening);
		});
		journal.count = count;
		return journal;
	}
}

function cellCount(book: Workbook): number {
	return book.sheets.reduce((n, sheet) => n + sheet.rows.length * sheet.rows[0].length, 0);
}
