import { localize } from '../../../../nls.js';
import { toCsv, maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import type { DraftSaveReason } from '../../artifact/common/artifactDraftService.js';
import { findFirst, findLast } from '../../../../base/common/arraysFind.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import type { ConditionalFormat } from './sheetConditions.js';
import type { SheetChart } from './sheetCharts.js';
import { LRUCachedFunction } from '../../../../base/common/cache.js';
import { CellFormat, type NumberSettings, isColor, SheetNumbers } from './sheetFormats.js';
import { SheetMerges, subtractRange, validSheetRange, type MergeMode, type SheetRange, fitsSheet, parseAddress, cellName, rangeLabel, type CellAddress, isNumeric, growTable, setTableCells, type InputChanges, type SheetLineChange } from './sheetCells.js';
import { asWorkbook, deletionProblem, canInsertLine, cellProtected, isProtected, columnWidth, createWorksheet, deleteLines, insertLine, rowHeight, validNamedRanges, type NamedRange, type WorkbookContent, type Workbook, type WorksheetEdits, type Worksheet } from './worksheet.js';
import { validCellLink, adjustSheetLinks, remapCopiedSheet, resolveSheetLocation, saveSheetLocation, sheetLocationLabel } from './sheetLinks.js';
import { replaceFormulaNames, SheetCalculation, type OrderedColumns } from './sheetFormula.js';
import { isResult, updateDynamic } from './dynamicSheet.js';
import { maxJournalEdits, WorkbookJournal } from './workbookJournal.js';
import { SheetBlock, SheetTsv } from './sheetFill.js';

const defaults = Intl.DateTimeFormat().resolvedOptions();

/** Undo retains the edited rectangle, its original extent and only the
 * relevant metadata. No snapshot holds live row arrays or style maps. */
export interface SheetCellSnapshot {
	readonly kind: 'values' | 'formats' | 'comments' | 'valuesAndFormats';
	readonly metadata?: string;
	readonly sheet: number;
	readonly active: number;
	readonly range: SheetRange;
	readonly height: number;
	readonly width: number;
	readonly values: readonly string[];
	readonly length: number;
}

function copyRange<T>(range: SheetRange, source?: Record<string, T>, target?: Record<string, T>): Record<string, T> | undefined {
	if (!source && !target) return;
	const result = { ...target };
	for (let row = range.top; row <= range.bottom; row++) {
		for (let column = range.left; column <= range.right; column++) {
			const key = cellName({ row, column });
			const value = source?.[key];
			if (value !== undefined) result[key] = value;
			else delete result[key];
		}
	}
	return Object.keys(result).length ? result : undefined;
}

export class WorkbookModel {
	private readonly titleValue;
	private readonly versionValue = observableValue(this, 0);
	public readonly version: IObservable<number> = this.versionValue;
	public readonly title: IObservable<string | undefined>;

	constructor(
		public readonly id: string,
		public readonly kind: 'sheet',
		content: WorkbookContent | WorkbookJournal,
		public revision: string | undefined,
		private readonly onChange: (draft: WorkbookModel, reason?: DraftSaveReason) => void,
		title?: string,
		public readonly createdAt?: number,
	) {
		this.journal = content instanceof WorkbookJournal ? content : undefined;
		this.book = content instanceof WorkbookJournal ? content.book : asWorkbook(content);
		this.titleValue = observableValue(this, title);
		this.title = this.titleValue;
	}

	// Consumers may skip intermediate versions. Keep the revision of the last
	// change affecting each projection instead of inspecting just the last edit.
	private structureRevision = 0;
	private dataRevision = 0;
	get structureVersion(): number { return this.structureRevision; }
	get dataVersion(): number { return this.dataRevision; }

	private book: Workbook;
	private journal?: WorkbookJournal;

	/** Capture everything synchronously before the first file write. An edit
	 * racing a new snapshot must not be acknowledged as part of that snapshot. */
	prepareSave() {
		if (!WorkbookJournal.enabled(this.book)) {
			this.journal = undefined;
			return undefined;
		}
		const layout = this.journal?.committed && this.journal.layout();
		if (layout) return { fields: { layout } };
		// Record edits made during I/O against the frozen rows. A failed write
		// leaves the journal uncommitted, so retry captures a fresh snapshot.
		const next = this.journal = new WorkbookJournal(this.book);
		const snapshot = next.snapshot(sheet => this.calculations.get(sheet)?.openingColumns);
		return {
			fields: { layout: next.layout() },
			snapshot,
			committed: () => { next.committed = true; },
		};
	}

	private calculations = new WeakMap<Worksheet, SheetCalculation>();
	public get calculation(): SheetCalculation { return this.calculationFor(this.sheet); }
	public calculationFor(sheet: Worksheet): SheetCalculation {
		let calculation = this.calculations.get(sheet);
		if (!calculation) {
			calculation = SheetCalculation.forSheet(sheet, undefined, this.journal?.takeOpening(sheet), this.locale);
			this.calculations.set(sheet, calculation);
		}
		return calculation;
	}
	public get sheets(): readonly Worksheet[] { return this.book.sheets; }
	public get activeSheet(): number { return this.book.activeSheet; }
	public get sheet(): Worksheet { return this.sheets[this.activeSheet]; }
	private readonly numberFormats = new LRUCachedFunction<NumberSettings, SheetNumbers>(
		{ getCacheKey: settings => settings.locale + ':' + settings.timeZone }, settings => new SheetNumbers(settings));
	public get numbers(): SheetNumbers { return this.numberFormats.get(this); }
	public get locale(): string { return this.book.locale ?? defaults.locale; }
	public get timeZone(): string { return this.book.timeZone ?? defaults.timeZone; }
	public setNumberSettings(settings: NumberSettings): void {
		if (this.locale === settings.locale && this.timeZone === settings.timeZone) return;
		if (this.locale !== settings.locale) this.calculations = new WeakMap();
		this.book.locale = settings.locale;
		this.book.timeZone = settings.timeZone;
		this.changed();
	}
	private get cells(): string[][] { return this.sheet.rows; }
	public get rows(): readonly (readonly string[])[] { return this.cells; }
	public get columnCount(): number { return this.cells[0].length; }
	public get merges(): SheetMerges { return SheetMerges.forSheet(this.sheet); }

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
		return this.sheets.length === 1 && this.sheet.name === 'Sheet1' && !this.sheet.id && !this.sheet.tabColor && !this.sheet.protected && !this.sheet.dynamic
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
		this.journal = undefined;
		this.book = asWorkbook(content);
		this.calculations = new WeakMap();
		this.changed('commit');
	}

	public applyEdits(plan: WorksheetEdits): void {
		if ('sheet' in plan) return this.replaceSheet(plan.sheet, plan.changes);
		if (this.sheet.protected) return;
		if (plan.blocks.length === 1) {
			const [block] = plan.blocks;
			return this.setCells(block.row - 1, block.column - 1, block.rows);
		}
		const height = this.cells.length, width = this.columnCount;
		const changes: CellAddress[] = [];
		for (const block of plan.blocks) setTableCells(this.cells, block.row - 1, block.column - 1, block.rows, changes);
		if (changes.length || height !== this.cells.length || width !== this.columnCount) this.cellsChanged(changes);
	}

	public replaceSheet(sheet: Worksheet, changes: readonly SheetLineChange[] = []): void {
		if (this.sheet.protected) return;
		const calculation = this.calculations.get(this.sheet);
		if (calculation && sheet.rows.length === this.cells.length && sheet.rows[0].length === this.columnCount
			&& structuralEquals(sheet.namedRanges, this.sheet.namedRanges) && structuralEquals(sheet.merges, this.sheet.merges)) {
			calculation.updateRows(sheet.rows);
			calculation.updateFormats(sheet.numberFormats);
		} else this.calculations.delete(this.sheet);
		this.journal = undefined;
		this.sheet.rows = sheet.rows;
		if (sheet.comments && Object.keys(sheet.comments).length) this.sheet.comments = sheet.comments;
		else delete this.sheet.comments;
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
		if (this.sheet.dynamic) updateDynamic(this.sheet);
		adjustSheetLinks(this.sheets, this.sheet, changes);
		this.changed();
	}

	public merge(range: SheetRange, mode: MergeMode): void {
		if (isProtected(this.sheet, this.merges.expand(range)) || !fitsSheet(this.sheet, range.bottom, range.right)) return;
		const merges = this.merges.withMerge(range, mode);
		if (mode !== 'unmerge' && this.cells[range.bottom]?.[range.right] === undefined) {
			setTableCells(this.cells, range.bottom, range.right, [['']]);
			this.recordEdits([]);
		}
		if (merges.length) this.sheet.merges = merges;
		else delete this.sheet.merges;
		this.calculations.delete(this.sheet);
		this.changed();
	}

	public setColumnWidth(index: number, width: number): void {
		if (this.sheet.protected) return;
		const widths = { ...this.sheet.widths };
		if (width === columnWidth.default) delete widths[index];
		else widths[index] = width;
		this.sheet.widths = widths;
		this.changed(undefined, 'view');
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
		this.changed(undefined, 'view');
	}

	/** Removing a name leaves its formulas pointing at the same cells. */
	public editNamedRange(current: NamedRange | undefined, next?: NamedRange): void {
		if (this.sheet.protected || (!current && !next)) return;
		const names = [...this.sheet.namedRanges ?? []];
		const index = current ? names.indexOf(current) : names.length;
		if (index < 0) return;
		if (next) names[index] = current?.id ? { ...next, id: current.id } : next;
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
		this.changed(undefined, 'cells');
	}

	public setConditionalFormats(rules: readonly ConditionalFormat[]): void {
		if (this.sheet.protected) return;
		if (rules.length) this.sheet.conditionalFormats = rules;
		else delete this.sheet.conditionalFormats;
		this.changed(undefined, 'cells');
	}

	public toggleGridlines(): void {
		if (this.sheet.protected) return;
		if (this.sheet.gridlines === false) delete this.sheet.gridlines;
		else this.sheet.gridlines = false;
		this.changed(undefined, 'view');
	}

	public setComments(comments: Worksheet['comments']): void {
		if (this.sheet.protected) return;
		if (comments && Object.keys(comments).length) this.sheet.comments = comments;
		else delete this.sheet.comments;
		this.changed(undefined, 'view');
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
		const inputsChanged = this.calculations.get(this.sheet)?.updateFormats(this.sheet.numberFormats);
		if (this.sheet.dynamic && inputsChanged !== false) updateDynamic(this.sheet);
		this.changed(undefined, 'cells');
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
		this.journal = undefined;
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
		this.journal = undefined;
		const copy = structuredClone(sheet);
		remapCopiedSheet(copy);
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
		this.changed(undefined, 'view');
	}

	public linkLabel(href: string): string {
		if (!href.startsWith('#') && validCellLink(href)) return href;
		const target = resolveSheetLocation(this.sheets, href);
		return target ? sheetLocationLabel(target) : localize('sessions.artifacts.links.missing', 'Destination unavailable');
	}

	public saveLocation(href: string): void {
		const target = resolveSheetLocation(this.sheets, href);
		if (target && saveSheetLocation(target)) this.changed();
	}

	public setLink(at: CellAddress, url?: string): void {
		if (![at.row, at.column].every(n => Number.isInteger(n) && n >= 0) || cellProtected(this.sheet, at)) return;
		if (url !== undefined && (!validCellLink(url) || !fitsSheet(this.sheet, at.row, at.column))) return;
		const key = cellName(at);
		const links = { ...this.sheet.links };
		if (links[key] === url) return;
		const target = url?.startsWith('#') ? resolveSheetLocation(this.sheets, url) : undefined;
		if (url?.startsWith('#') && !target) return;
		if (target) saveSheetLocation(target);
		if (url) links[key] = url;
		else delete links[key];
		if (Object.keys(links).length) this.sheet.links = links;
		else delete this.sheet.links;
		if (url && !this.cells[at.row]?.[at.column]) {
			const text = target ? sheetLocationLabel(target) : url;
			this.setCell(at.row, at.column, text.startsWith('=') ? "'" + text : text);
		} else this.changed();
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
		if (remove) {
			this.journal = undefined;
			this.book.sheets.splice(index, 1);
		}
		else sheet.hidden = true;
		this.book.activeSheet = this.sheets.indexOf(active);
		this.changed();
	}

	public rename(title: string): void {
		this.titleValue.set(title, undefined);
		this.changed();
	}

	public finishEdit(): void { this.onChange(this, 'flush'); }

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

	public setFormattedCell(at: CellAddress, value: string, format: 'date' | 'wrap'): void {
		const sheet = this.sheet;
		if (cellProtected(sheet, at) || !fitsSheet(sheet, at.row, at.column)) return;
		const key = cellName(at);
		const changes: CellAddress[] = [];
		setTableCells(sheet.rows, at.row, at.column, [[value]], changes);
		const flags = sheet.formats[key] ?? 0;
		if (format === 'wrap') {
			if (!(flags & CellFormat.Wrap)) sheet.formats = { ...sheet.formats, [key]: (flags & ~CellFormat.Wrapping) | CellFormat.Wrap };
		} else {
			sheet.formats = { ...sheet.formats, [key]: flags & ~CellFormat.Percent };
			if (!sheet.formats[key]) delete sheet.formats[key];
			sheet.numberFormats = { ...sheet.numberFormats, [key]: { kind: 'date' } };
			this.calculations.get(sheet)?.updateFormats(sheet.numberFormats);
		}
		this.cellsChanged(changes);
	}

	captureCells(range: SheetRange, sheet = this.activeSheet, kind: SheetCellSnapshot['kind'] = 'values'): SheetCellSnapshot {
		const { rows, formats, colors, numberFormats, borderStyles, comments } = this.sheets[sheet];
		const metadata = kind === 'values' ? undefined : JSON.stringify(kind === 'comments' ? { comments: copyRange(range, comments) } : {
			formats: copyRange(range, formats), colors: copyRange(range, colors),
			numberFormats: copyRange(range, numberFormats), borderStyles: copyRange(range, borderStyles),
		});
		const height = rows.length, width = rows[0].length;
		const bottom = kind === 'values' || kind === 'valuesAndFormats' ? Math.min(height, range.bottom + 1) : 0;
		const right = Math.min(width, range.right + 1);
		const values = new Array<string>(Math.max(0, bottom - range.top) * Math.max(0, right - range.left));
		// Include the retained references in the editor's history budget.
		let length = 8 * values.length + (metadata?.length ?? 0);
		for (let r = range.top, i = 0; r < bottom; r++) {
			const line = rows[r];
			for (let c = range.left; c < right; c++) {
				const value = line[c];
				length += value.length;
				values[i++] = value;
			}
		}
		return { kind, metadata, sheet, active: this.activeSheet, range: { ...range }, height, width, values, length };
	}

	restoreCells(snapshot: SheetCellSnapshot): void {
		const { range, height, width, values } = snapshot;
		const sheet = this.sheets[snapshot.sheet];
		const scope = this.activeSheet !== snapshot.active ? 'workbook' : snapshot.kind === 'comments' ? 'view' : 'cells';
		if (snapshot.metadata) {
			const previous: Partial<Worksheet> = JSON.parse(snapshot.metadata);
			if (snapshot.kind === 'comments') {
				sheet.comments = copyRange(range, previous.comments, sheet.comments);
				if (!sheet.comments) delete sheet.comments;
			} else {
				sheet.formats = copyRange(range, previous.formats, sheet.formats) ?? {};
				sheet.colors = copyRange(range, previous.colors, sheet.colors);
				sheet.borderStyles = copyRange(range, previous.borderStyles, sheet.borderStyles);
				sheet.numberFormats = copyRange(range, previous.numberFormats, sheet.numberFormats);
				if (!sheet.colors) delete sheet.colors;
				if (!sheet.borderStyles) delete sheet.borderStyles;
				if (!sheet.numberFormats) delete sheet.numberFormats;
				this.calculations.get(sheet)?.updateFormats(sheet.numberFormats);
			}
			if (snapshot.kind !== 'valuesAndFormats') {
				this.book.activeSheet = snapshot.active;
				this.changed('commit', scope);
				return;
			}
		}
		const rows = sheet.rows;
		const area = (range.bottom - range.top + 1) * (range.right - range.left + 1);
		const edits: CellAddress[] | undefined = area <= maxJournalEdits && height === rows.length && width === rows[0].length ? [] : undefined;
		if (rows.length > height) rows.length = height;
		if (rows[0].length > width) for (const row of rows) row.length = width;
		growTable(rows, height, width);
		const bottom = Math.min(height, range.bottom + 1), right = Math.min(width, range.right + 1);
		for (let r = range.top, i = 0; r < bottom; r++) {
			const line = rows[r];
			for (let c = range.left; c < right; c++) {
				const value = values[i++];
				if (edits && value !== line[c]) edits.push({ row: r, column: c });
				line[c] = value;
			}
		}
		// A shrink can invalidate spill footprints outside the pasted region.
		if (this.journal && (!edits || !this.journal.record(sheet, edits))) this.journal = undefined;
		if (edits) this.calculations.get(sheet)?.invalidate(edits);
		else this.calculations.delete(sheet);
		this.book.activeSheet = snapshot.active;
		this.changed('commit', scope);
	}

	/** Applies a rectangular clipboard block as one model change and save request. */
	public setCells(row: number, column: number, input: readonly (readonly string[])[] | SheetBlock | SheetTsv): void {
		const block = input instanceof SheetBlock || input instanceof SheetTsv ? input : undefined;
		const values = input instanceof SheetBlock ? input.values : input;
		const height = values instanceof SheetTsv ? values.height : values.length;
		if (this.sheet.protected || this.sheet.protectedRanges?.length && isProtected(this.sheet, {
			top: row, left: column, bottom: row + height - 1,
			right: column + (values instanceof SheetTsv ? values.width : values.reduce((width, line) => Math.max(width, line.length), 0)) - 1
		})) return;
		const oldHeight = this.cells.length, oldWidth = this.columnCount;
		let changes: InputChanges;
		if (values instanceof SheetTsv) changes = values.write(this.cells, row, column);
		else {
			const addresses: CellAddress[] = [];
			setTableCells(this.cells, row, column, values, addresses);
			changes = addresses;
		}
		if (!changes.length && oldHeight === this.cells.length && oldWidth === this.columnCount) return;
		// Include an unchanged seed in a dense fill. Small changes to a large
		// selection should still be sent as individual edits.
		const prepared = block?.templates && changes.length >= 256
			&& changes.length * 2 >= height * block.width && !this.sheet.dynamic
			? { top: row, left: column, height, columns: block.width, templates: block.templates, units: 0 } : undefined;
		this.cellsChanged(changes, prepared, block ? 'commit' : undefined);
	}

	public canInsertLine(axis: keyof CellAddress, index: number, active?: CellAddress): boolean {
		return canInsertLine(this.sheet, axis, index, active);
	}

	public insertLine(axis: keyof CellAddress, index: number): void {
		if (!this.canInsertLine(axis, index)) return;
		const change = insertLine(this.sheet, axis, index);
		adjustSheetLinks(this.sheets, this.sheet, [change]);
		this.cellsChanged();
	}

	public canDeleteLine(axis: keyof CellAddress, index: number): boolean {
		return !deletionProblem(this.sheet, axis, index, 1);
	}

	public deleteLine(axis: keyof CellAddress, index: number): void {
		if (!this.canDeleteLine(axis, index)) return;
		const change = deleteLines(this.sheet, axis, index, 1);
		adjustSheetLinks(this.sheets, this.sheet, [change]);
		this.cellsChanged();
	}

	public setDynamicResult(at: CellAddress): void {
		if (this.sheet.protected || !this.sheet.dynamic || !isResult(this.sheet, at)) return;
		this.sheet.dynamic.result = cellName(at);
		updateDynamic(this.sheet);
		this.changed();
	}

	public setDynamicInput(key: string, value: string): void {
		if (this.sheet.protected || !this.sheet.dynamic?.inputs[key] || !isNumeric(value)) return;
		const { row, column } = parseAddress(key)!;
		if (cellProtected(this.sheet, { row, column }) || this.cells[row][column] === value) return;
		this.cells[row][column] = value;
		const changes = [{ row, column }];
		this.recordEdits(changes);
		this.calculations.get(this.sheet)?.invalidate(changes);
		// A transient calculation error (e.g. a zero divisor) must not remove the other sliders.
		this.changed(undefined, 'cells');
	}

	public resetDynamic(): void {
		if (this.sheet.protected || !this.sheet.dynamic) return;
		const changes: CellAddress[] = [];
		for (const [key, baseline] of Object.entries(this.sheet.dynamic.inputs)) {
			const { row, column } = parseAddress(key)!;
			if (cellProtected(this.sheet, { row, column }) || this.cells[row][column] === baseline) continue;
			this.cells[row][column] = baseline;
			changes.push({ row, column });
		}
		this.recordEdits(changes);
		this.calculations.get(this.sheet)?.invalidate(changes);
		this.changed(undefined, 'cells');
	}

	private clearBlankLinks(changes: InputChanges): void {
		const { links } = this.sheet;
		if (!links) return;
		for (const at of changes) {
			if (!this.cells[at.row]?.[at.column]) delete links[cellName(at)];
		}
	}

	private recordEdits(changes?: InputChanges): void {
		if (this.journal && (!changes || !this.journal.record(this.sheet, changes))) this.journal = undefined;
	}

	private cellsChanged(changes?: InputChanges, prepared?: OrderedColumns, reason?: 'commit'): void {
		this.recordEdits(changes);
		if (changes) this.clearBlankLinks(changes);
		// Structural edits can shift references, names and merge geometry together.
		if (changes) (prepared ? this.calculation : this.calculations.get(this.sheet))?.invalidate(changes, prepared);
		else this.calculations.delete(this.sheet);
		if (this.sheet.dynamic) updateDynamic(this.sheet);
		this.changed(reason, changes ? 'cells' : 'workbook');
	}

	private changed(reason?: 'commit', scope: 'workbook' | 'cells' | 'view' = 'workbook'): void {
		const version = this.versionValue.get() + 1;
		if (scope === 'workbook') this.structureRevision = version;
		if (scope !== 'view') this.dataRevision = version;
		this.versionValue.set(version, undefined);
		this.onChange(this, reason);
	}
}
