import { toCsv } from '../../../common/delimitedText.js';
import { findFirst, findLast } from '../../../../base/common/arraysFind.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import type { ConditionalFormat } from './conditionalFormats.js';
import type { SheetChart } from './sheetCharts.js';
import type { NumberSettings } from './numberFormats.js';
import { SheetMerges, subtractRange, validSheetRange, type MergeMode, type SheetRange } from './sheetRanges.js';
import { asWorkbook, canDeleteLines, canInsertLine, cellProtected, fitsSheet, isProtected, validCellLink, columnWidth, createWorksheet, deleteLines, insertLine, isColor, maxSheetCells, parseAddress, cellName, rangeLabel, rowHeight, validNamedRanges, type CellAddress, type NamedRange, type WorkbookContent, type Workbook, type Worksheet } from './worksheet.js';
import { isNumeric, replaceFormulaNames } from './sheetFormula.js';
import { isResult, updateDynamic } from './dynamicSheet.js';
import { setTableCells } from './sheetCells.js';

const defaults = Intl.DateTimeFormat().resolvedOptions();

export class WorkbookModel {
	private readonly titleValue;
	private readonly versionValue = observableValue(this, 0);
	public readonly version: IObservable<number> = this.versionValue;
	public readonly title: IObservable<string | undefined>;

	constructor(
		public readonly id: string,
		public readonly kind: 'sheet',
		content: WorkbookContent,
		public revision: string | undefined,
		private readonly onChange: (draft: WorkbookModel) => void,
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
		if (!this.mergeIndex || this.mergeIndex.ranges !== this.sheet.merges) this.mergeIndex = new SheetMerges(this.sheet.merges, maxSheetCells);
		return this.mergeIndex;
	}

	/** Keep the original file and history format for plain single worksheets. */
	public exportText(): string { return toCsv(this.rows); }
	public serializeContent() {
		const content = this.content;
		return Array.isArray(content) ? { rows: content } : { workbook: content };
	}
	public get isBlank(): boolean {
		return this.isPlainSheet && this.rows.length === 1 && this.columnCount === 1 && this.rows[0][0] === '';
	}

	private get isPlainSheet(): boolean {
		return this.sheets.length === 1 && this.sheet.name === 'Sheet1' && !this.sheet.tabColor && !this.sheet.protected && !this.sheet.dynamic
			&& !this.sheet.protectedRanges?.length && !this.sheet.frozen && !Object.keys(this.sheet.links ?? {}).length
			&& !this.sheet.merges?.length && !this.sheet.conditionalFormats?.length && !this.sheet.charts?.length && !this.sheet.namedRanges?.length
			&& !this.sheet.dropdowns?.length && !this.book.locale && !this.book.timeZone && !Object.keys(this.sheet.numberFormats ?? {}).length
			&& !Object.keys(this.sheet.comments ?? {}).length && !Object.keys(this.sheet.formats).length && !Object.keys(this.sheet.colors ?? {}).length
			&& !Object.keys(this.sheet.widths).length && !Object.keys(this.sheet.heights ?? {}).length;
	}

	public get content(): WorkbookContent {
		return this.isPlainSheet && this.sheet.gridlines !== false ? this.cells : this.book;
	}

	public restore(content: WorkbookContent): void {
		this.book = asWorkbook(content);
		this.changed();
	}

	public replaceSheet(sheet: Worksheet): void {
		if (this.sheet.protected) return;
		this.sheet.rows = sheet.rows;
		if (sheet.protectedRanges?.length) this.sheet.protectedRanges = sheet.protectedRanges;
		else delete this.sheet.protectedRanges;
		if (sheet.links) {
			this.sheet.links = { ...sheet.links };
			this.clearBlankLinks(Object.keys(sheet.links).map(key => parseAddress(key)!));
		} else delete this.sheet.links;
		if (sheet.dynamic) this.sheet.dynamic = sheet.dynamic;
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
		if (sheet.namedRanges?.length) this.sheet.namedRanges = sheet.namedRanges;
		else delete this.sheet.namedRanges;
		this.sheet.widths = sheet.widths;
		if (sheet.heights) this.sheet.heights = sheet.heights;
		else delete this.sheet.heights;
		if (sheet.merges?.length) this.sheet.merges = sheet.merges;
		else delete this.sheet.merges;
		this.cellsChanged();
	}

	public merge(range: SheetRange, mode: MergeMode): void {
		if (isProtected(this.sheet, this.merges.expand(range)) || Math.max(this.cells.length, range.bottom + 1) * Math.max(this.columnCount, range.right + 1) > maxSheetCells) return;
		const merges = this.merges.withMerge(range, mode);
		if (mode !== 'unmerge' && this.cells[range.bottom]?.[range.right] === undefined) {
			setTableCells(this.cells, range.bottom, range.right, [['']]);
		}
		if (merges.length) this.sheet.merges = merges;
		else delete this.sheet.merges;
		this.changed();
	}

	public setColumnWidth(index: number, width: number): void {
		if (this.sheet.protected) return;
		if (width === columnWidth.default) delete this.sheet.widths[index];
		else this.sheet.widths[index] = width;
		this.changed();
	}

	public setRowHeight(index: number, height: number | undefined): void {
		if (this.sheet.protected || !Number.isInteger(index) || index < 0 || index >= maxSheetCells) return;
		if (height !== undefined && (!Number.isFinite(height) || height < rowHeight.min || height > rowHeight.max)) return;
		if (this.sheet.heights?.[index] === height) return;
		const heights = { ...this.sheet.heights };
		if (height === undefined) delete heights[index];
		else heights[index] = height;
		if (Object.keys(heights).length) this.sheet.heights = heights;
		else delete this.sheet.heights;
		this.changed();
	}

	/** Removing a name leaves its formulas pointing at the same cells. */
	public editNamedRange(current: NamedRange | undefined, next?: NamedRange): void {
		if (this.sheet.protected || (!current && !next)) return;
		const names = [...this.sheet.namedRanges ?? []];
		const index = current ? names.indexOf(current) : names.length;
		if (index < 0) return;
		if (next) names[index] = next;
		else names.splice(index, 1);
		if (!validNamedRanges(names)) return;
		if (current && current.name !== next?.name) {
			const replacements = new Map([[current.name.toUpperCase(), next?.name ?? rangeLabel(current.range)]]);
			for (const [row, line] of this.cells.entries()) {
				for (const [column, raw] of line.entries()) {
					if (!raw.startsWith('=') || this.sheet.numberFormats?.[cellName({ row, column })]?.kind === 'text') continue;
					line[column] = replaceFormulaNames(raw, replacements);
				}
			}
		}
		if (names.length) this.sheet.namedRanges = names;
		else delete this.sheet.namedRanges;
		this.cellsChanged();
	}

	public setCharts(charts: readonly SheetChart[]): void {
		if (this.sheet.protected) return;
		if (charts.length) this.sheet.charts = charts;
		else delete this.sheet.charts;
		this.changed();
	}

	public setConditionalFormats(rules: readonly ConditionalFormat[]): void {
		if (this.sheet.protected) return;
		if (rules.length) this.sheet.conditionalFormats = rules;
		else delete this.sheet.conditionalFormats;
		this.changed();
	}

	public toggleGridlines(): void {
		if (this.sheet.protected) return;
		if (this.sheet.gridlines === false) delete this.sheet.gridlines;
		else this.sheet.gridlines = false;
		this.changed();
	}

	public setComments(comments: Worksheet['comments']): void {
		if (this.sheet.protected) return;
		if (comments && Object.keys(comments).length) this.sheet.comments = comments;
		else delete this.sheet.comments;
		this.changed();
	}

	public setFormats(formats: Worksheet['formats'], colors = this.sheet.colors, borders = this.sheet.borderStyles, numbers = this.sheet.numberFormats): void {
		if (this.sheet.protected) return;
		if (numbers && Object.keys(numbers).length) this.sheet.numberFormats = numbers;
		else delete this.sheet.numberFormats;
		this.sheet.formats = formats;
		if (colors && Object.keys(colors).length) this.sheet.colors = colors;
		else delete this.sheet.colors;
		if (borders && Object.keys(borders).length) this.sheet.borderStyles = borders;
		else delete this.sheet.borderStyles;
		this.cellsChanged();
	}

	public selectSheet(index: number): void {
		if (!this.sheets[index] || this.sheets[index].hidden || this.activeSheet === index) return;
		this.book.activeSheet = index;
		this.changed();
	}

	public addSheet(rows: string[][] = [['']]): void {
		let number = this.sheets.length + 1;
		while (this.sheets.some(sheet => sheet.name.toLowerCase() === 'sheet' + number)) number++;
		this.appendWorksheet(createWorksheet(rows, 'Sheet' + number));
	}

	public appendWorksheet(sheet: Worksheet): void {
		this.appendWorksheets([sheet]);
	}

	public appendWorksheets(sheets: readonly Worksheet[]): void {
		if (!sheets.length) return;
		const first = this.sheets.length;
		const names = new Set(this.sheets.map(sheet => sheet.name.toLowerCase()));
		for (const sheet of sheets) {
			sheet.name = this.uniqueName(sheet.name, names);
			names.add(sheet.name.toLowerCase());
			this.book.sheets.push(sheet);
		}
		this.selectSheet(first);
	}

	public canRenameSheet(name: string, sheet: Worksheet): boolean {
		return !sheet.protected && this.sheets.includes(sheet) && !!name.trim() && name.length <= 100
			&& !this.sheets.some(other => other !== sheet && other.name.toLowerCase() === name.toLowerCase());
	}

	public renameSheet(name: string, sheet = this.sheet): boolean {
		if (!this.canRenameSheet(name, sheet)) return false;
		sheet.name = name;
		this.changed();
		return true;
	}

	private uniqueName(base: string, names = new Set(this.sheets.map(other => other.name.toLowerCase()))): string {
		let name = base.slice(0, 100);
		for (let number = 2; names.has(name.toLowerCase()); number++) {
			const suffix = ' (' + number + ')';
			name = base.slice(0, 100 - suffix.length) + suffix;
		}
		return name;
	}

	public duplicateSheet(sheet: Worksheet): void {
		const index = this.sheets.indexOf(sheet);
		if (index < 0) return;
		const copy = structuredClone(sheet);
		copy.name = this.uniqueName(sheet.name);
		delete copy.hidden;
		delete copy.comments;
		this.book.sheets.splice(index + 1, 0, copy);
		this.book.activeSheet = index + 1;
		this.changed();
	}

	public setTabColor(sheet: Worksheet, color?: string): void {
		if (!this.sheets.includes(sheet) || color === sheet.tabColor || color !== undefined && !isColor(color)) return;
		if (color) sheet.tabColor = color;
		else delete sheet.tabColor;
		this.changed();
	}

	public toggleCellProtection(range: SheetRange): void {
		if (this.sheet.protected || !validSheetRange(range, maxSheetCells)) return;
		const ranges = this.sheet.protectedRanges ?? [];
		const next = isProtected(this.sheet, range) ? ranges.flatMap(item => subtractRange(item, range)) : [...ranges, range];
		if (next.length) this.sheet.protectedRanges = next;
		else delete this.sheet.protectedRanges;
		this.changed();
	}

	public setFrozen(rows: number, columns: number): void {
		if (this.sheet.protected || ![rows, columns].every(n => Number.isInteger(n) && n >= 0 && n < maxSheetCells)) return;
		if (rows || columns) this.sheet.frozen = { rows, columns };
		else delete this.sheet.frozen;
		this.changed();
	}

	public setLink(at: CellAddress, url?: string): void {
		if (![at.row, at.column].every(n => Number.isInteger(n) && n >= 0) || cellProtected(this.sheet, at)) return;
		if (url !== undefined && (!validCellLink(url) || !fitsSheet(this.sheet, at.row, at.column))) return;
		const key = cellName(at);
		const links = { ...this.sheet.links };
		if (links[key] === url) return;
		if (url) links[key] = url;
		else delete links[key];
		if (Object.keys(links).length) this.sheet.links = links;
		else delete this.sheet.links;
		if (url && !this.cells[at.row]?.[at.column]) this.setCell(at.row, at.column, url);
		else this.changed();
	}

	public toggleProtection(sheet: Worksheet): void {
		if (!this.sheets.includes(sheet)) return;
		if (sheet.protected) delete sheet.protected;
		else sheet.protected = true;
		this.changed();
	}

	public showSheet(sheet: Worksheet): void {
		const index = this.sheets.indexOf(sheet);
		if (index < 0 || !sheet.hidden) return;
		delete sheet.hidden;
		this.selectSheet(index);
	}

	public canHideSheet(sheet: Worksheet): boolean {
		return !sheet.hidden && this.sheets.includes(sheet) && this.sheets.some(other => other !== sheet && !other.hidden);
	}

	public hideSheet(sheet: Worksheet): void { this.removeTab(sheet, false); }
	public deleteSheet(sheet = this.sheet): void {
		if (!sheet.protected) this.removeTab(sheet, true);
	}

	private removeTab(sheet: Worksheet, remove: boolean): void {
		if (!this.canHideSheet(sheet)) return;
		const index = this.sheets.indexOf(sheet);
		// Keep the active worksheet when the menu was opened on a different tab.
		const active = this.sheet !== sheet ? this.sheet
			: findFirst(this.sheets, other => !other.hidden, index + 1) ?? findLast(this.sheets, other => !other.hidden, index - 1)!;
		if (remove) this.book.sheets.splice(index, 1);
		else sheet.hidden = true;
		this.book.activeSheet = this.sheets.indexOf(active);
		this.changed();
	}

	public rename(title: string): void {
		this.titleValue.set(title, undefined);
		this.changed();
	}

	public setCell(row: number, column: number, value: string): void {
		if (cellProtected(this.sheet, { row, column })) return;
		if (this.cells[row]?.[column] === undefined) {
			if (value) this.setCells(row, column, [[value]]);
			return;
		}
		if (this.cells[row][column] === value) { return; }
		this.cells[row][column] = value;
		this.cellsChanged([{ row, column }]);
	}

	/** Applies a rectangular clipboard block as one model change and save request. */
	public setCells(row: number, column: number, values: readonly (readonly string[])[]): void {
		if (this.sheet.protected || this.sheet.protectedRanges?.length && isProtected(this.sheet, {
			top: row, left: column, bottom: row + values.length - 1,
			right: column + values.reduce((width, line) => Math.max(width, line.length), 0) - 1
		})) return;
		const changes: CellAddress[] = [];
		const height = this.cells.length, width = this.columnCount;
		setTableCells(this.cells, row, column, values, changes);
		if (changes.length || height !== this.cells.length || width !== this.columnCount) this.cellsChanged(changes);
	}

	public canInsertLine(axis: keyof CellAddress, index: number, active?: CellAddress): boolean {
		return canInsertLine(this.sheet, axis, index, active);
	}

	public insertLine(axis: keyof CellAddress, index: number): void {
		if (!this.canInsertLine(axis, index)) return;
		insertLine(this.sheet, axis, index, true);
		this.cellsChanged();
	}

	public deleteRow(row: number): void {
		if (!canDeleteLines(this.sheet, 'row', row, 1) || this.cells.length === 1) return;
		deleteLines(this.sheet, 'row', row, 1, true);
		this.cellsChanged();
	}

	public deleteColumn(column: number): void {
		if (!canDeleteLines(this.sheet, 'column', column, 1) || this.columnCount === 1) return;
		deleteLines(this.sheet, 'column', column, 1, true);
		this.cellsChanged();
	}

	public setDynamicResult(at: CellAddress): void {
		if (this.sheet.protected || !this.sheet.dynamic || !isResult(this.sheet, at)) return;
		this.sheet.dynamic.result = cellName(at);
		this.cellsChanged();
	}

	public setDynamicInput(key: string, value: string): void {
		if (this.sheet.protected || !this.sheet.dynamic?.inputs[key] || !isNumeric(value)) return;
		const { row, column } = parseAddress(key)!;
		if (cellProtected(this.sheet, { row, column }) || this.cells[row][column] === value) return;
		this.cells[row][column] = value;
		// A transient calculation error (e.g. a zero divisor) must not remove the other sliders.
		this.changed();
	}

	public resetDynamic(): void {
		if (this.sheet.protected || !this.sheet.dynamic) return;
		for (const [key, baseline] of Object.entries(this.sheet.dynamic.inputs)) {
			const { row, column } = parseAddress(key)!;
			if (cellProtected(this.sheet, { row, column }) || this.cells[row][column] === baseline) continue;
			this.cells[row][column] = baseline;
		}
		this.changed();
	}

	private clearBlankLinks(changes: readonly CellAddress[]): void {
		const { links } = this.sheet;
		if (!links) return;
		for (const at of changes) {
			if (!this.cells[at.row]?.[at.column]) delete links[cellName(at)];
		}
	}

	private cellsChanged(changes?: CellAddress[]): void {
		if (changes) this.clearBlankLinks(changes);
		if (this.sheet.dynamic) updateDynamic(this.sheet);
		this.changed();
	}

	private changed(): void {
		this.versionValue.set(this.versionValue.get() + 1, undefined);
		this.onChange(this);
	}
}
