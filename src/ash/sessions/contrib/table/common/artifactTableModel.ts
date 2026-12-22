import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import type { ConditionalFormat } from './conditionalFormats.js';
import type { SheetChart } from './sheetCharts.js';
import type { NumberSettings } from './numberFormats.js';
import { SheetMerges, type MergeMode, type SheetRange } from './sheetRanges.js';
import { asWorkbook, columnWidth, createWorksheet, deleteLines, maxTableCells, type TableContent, type Workbook, type Worksheet } from './worksheet.js';

export type ArtifactTableKind = 'sheet' | 'data';

const defaults = Intl.DateTimeFormat().resolvedOptions();

export class ArtifactTableModel {
	private readonly titleValue;
	private readonly versionValue = observableValue(this, 0);
	public readonly version: IObservable<number> = this.versionValue;
	public readonly title: IObservable<string | undefined>;

	constructor(
		public readonly id: string,
		public readonly kind: ArtifactTableKind,
		content: TableContent,
		public revision: string | undefined,
		private readonly onChange: (draft: ArtifactTableModel) => void,
		title?: string,
		public readonly createdAt?: number,
	) {
		this.book = asWorkbook(content);
		this.titleValue = observableValue(this, title);
		this.title = this.titleValue;
	}

	private book: Workbook;
	private mergeIndex?: SheetMerges;
	public get sheets(): readonly Worksheet[] { return this.book.sheets; }
	public get activeSheet(): number { return this.book.activeSheet; }
	public get sheet(): Worksheet { return this.sheets[this.activeSheet]; }
	public get locale(): string { return this.book.locale ?? defaults.locale; }
	public get timeZone(): string { return this.book.timeZone ?? defaults.timeZone; }
	public setNumberSettings(settings: NumberSettings): void {
		if (this.locale === settings.locale && this.timeZone === settings.timeZone) return;
		this.book.locale = settings.locale;
		this.book.timeZone = settings.timeZone;
		this.changed();
	}
	private get cells(): string[][] { return this.sheet.rows; }
	public get rows(): readonly (readonly string[])[] { return this.cells; }
	public get columnCount(): number { return this.cells[0].length; }
	public get merges(): SheetMerges {
		if (!this.mergeIndex || this.mergeIndex.ranges !== this.sheet.merges) this.mergeIndex = new SheetMerges(this.sheet.merges, maxTableCells);
		return this.mergeIndex;
	}

	/** Keep the original file and history format for plain single tables. */
	public get content(): TableContent {
		return this.sheets.length === 1 && this.sheet.name === 'Sheet1' && !this.sheet.merges?.length && this.sheet.gridlines !== false && !this.sheet.conditionalFormats?.length && !this.sheet.charts?.length
			&& !this.sheet.dropdowns?.length && !this.book.locale && !this.book.timeZone && !Object.keys(this.sheet.numberFormats ?? {}).length
			&& !Object.keys(this.sheet.formats).length && !Object.keys(this.sheet.colors ?? {}).length
			&& !Object.keys(this.sheet.widths).length ? this.cells : this.book;
	}

	public restore(content: TableContent): void {
		this.book = asWorkbook(content);
		this.changed();
	}

	public replaceSheet(sheet: Worksheet): void {
		this.sheet.rows = sheet.rows;
		this.sheet.formats = sheet.formats;
		if (sheet.numberFormats) this.sheet.numberFormats = sheet.numberFormats;
		else delete this.sheet.numberFormats;
		if (sheet.colors) this.sheet.colors = sheet.colors;
		else delete this.sheet.colors;
		if (sheet.borderStyles) this.sheet.borderStyles = sheet.borderStyles;
		else delete this.sheet.borderStyles;
		if (sheet.gridlines === false) this.sheet.gridlines = false;
		else delete this.sheet.gridlines;
		if (sheet.conditionalFormats?.length) this.sheet.conditionalFormats = sheet.conditionalFormats;
		else delete this.sheet.conditionalFormats;
		if (sheet.dropdowns?.length) this.sheet.dropdowns = sheet.dropdowns;
		else delete this.sheet.dropdowns;
		if (sheet.charts?.length) this.sheet.charts = sheet.charts;
		else delete this.sheet.charts;
		this.sheet.widths = sheet.widths;
		if (sheet.merges?.length) this.sheet.merges = sheet.merges;
		else delete this.sheet.merges;
		this.changed();
	}

	public merge(range: SheetRange, mode: MergeMode): void {
		if (this.kind !== 'sheet' || Math.max(this.cells.length, range.bottom + 1) * Math.max(this.columnCount, range.right + 1) > maxTableCells) return;
		const merges = this.merges.withMerge(range, mode);
		if (mode !== 'unmerge' && this.cells[range.bottom]?.[range.right] === undefined) {
			setArtifactTableCells(this.cells, range.bottom, range.right, [['']]);
		}
		if (merges.length) this.sheet.merges = merges;
		else delete this.sheet.merges;
		this.changed();
	}

	public setColumnWidth(index: number, width: number): void {
		if (width === columnWidth.default) delete this.sheet.widths[index];
		else this.sheet.widths[index] = width;
		this.changed();
	}

	public setCharts(charts: readonly SheetChart[]): void {
		if (charts.length) this.sheet.charts = charts;
		else delete this.sheet.charts;
		this.changed();
	}

	public setConditionalFormats(rules: readonly ConditionalFormat[]): void {
		if (rules.length) this.sheet.conditionalFormats = rules;
		else delete this.sheet.conditionalFormats;
		this.changed();
	}

	public toggleGridlines(): void {
		if (this.sheet.gridlines === false) delete this.sheet.gridlines;
		else this.sheet.gridlines = false;
		this.changed();
	}

	public setFormats(formats: Worksheet['formats'], colors = this.sheet.colors, borders = this.sheet.borderStyles, numbers = this.sheet.numberFormats): void {
		if (numbers && Object.keys(numbers).length) this.sheet.numberFormats = numbers;
		else delete this.sheet.numberFormats;
		this.sheet.formats = formats;
		if (colors && Object.keys(colors).length) this.sheet.colors = colors;
		else delete this.sheet.colors;
		if (borders && Object.keys(borders).length) this.sheet.borderStyles = borders;
		else delete this.sheet.borderStyles;
		this.changed();
	}

	public selectSheet(index: number): void {
		if (!this.sheets[index] || this.activeSheet === index) return;
		this.book.activeSheet = index;
		this.changed();
	}

	public addSheet(rows: string[][] = [['']]): void {
		let number = this.sheets.length + 1;
		while (this.sheets.some(sheet => sheet.name.toLowerCase() === 'sheet' + number)) number++;
		this.book.sheets.push(createWorksheet(rows, 'Sheet' + number));
		this.selectSheet(this.sheets.length - 1);
	}

	public renameSheet(name: string): boolean {
		if (!name || name.length > 100 || this.sheets.some(sheet => sheet !== this.sheet && sheet.name.toLowerCase() === name.toLowerCase())) return false;
		this.sheet.name = name;
		this.changed();
		return true;
	}

	public deleteSheet(): void {
		if (this.sheets.length === 1) return;
		this.book.sheets.splice(this.activeSheet, 1);
		this.book.activeSheet = Math.min(this.activeSheet, this.sheets.length - 1);
		this.changed();
	}

	public rename(title: string): void {
		this.titleValue.set(title, undefined);
		this.changed();
	}

	public setCell(row: number, column: number, value: string): void {
		if (this.cells[row]?.[column] === undefined) {
			if (value) this.setCells(row, column, [[value]]);
			return;
		}
		if (this.cells[row][column] === value) { return; }
		this.cells[row][column] = value;
		this.changed();
	}

	/** Applies a rectangular clipboard block as one model change and save request. */
	public setCells(row: number, column: number, values: readonly (readonly string[])[]): void {
		setArtifactTableCells(this.cells, row, column, values);
		this.changed();
	}

	public deleteRow(row: number): void {
		if (this.cells.length === 1) return;
		deleteLines(this.sheet, 'row', row, 1, this.kind === 'sheet');
		this.changed();
	}

	public deleteColumn(column: number): void {
		if (this.columnCount === 1) return;
		deleteLines(this.sheet, 'column', column, 1, this.kind === 'sheet');
		this.changed();
	}

	private changed(): void {
		this.versionValue.set(this.versionValue.get() + 1, undefined);
		this.onChange(this);
	}

	public addRow(): void {
		this.cells.push(Array<string>(this.columnCount).fill(''));
		this.changed();
	}

	public addColumn(): void {
		for (const row of this.cells) { row.push(''); }
		this.changed();
	}
}

export function setArtifactTableCells(cells: string[][], row: number, column: number, values: readonly (readonly string[])[]): void {
	const width = Math.max(cells[0].length, column + values.reduce((width, line) => Math.max(width, line.length), 0));
	while (cells.length < row + values.length) cells.push(Array<string>(cells[0].length).fill(''));
	for (const line of cells) while (line.length < width) line.push('');
	for (const [offset, line] of values.entries()) {
		for (const [cell, value] of line.entries()) cells[row + offset][column + cell] = value;
	}
}
