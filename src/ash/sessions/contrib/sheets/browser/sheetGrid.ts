import { GlobalPointerMoveMonitor, isPointerRelease } from '../../../../base/browser/globalPointerMoveMonitor.js';
import { addDisposableListener, getShadowRoot, isHTMLElement, h } from '../../../../base/browser/dom.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { selectionText, type CellAddress, isNumeric, parseDisplayNumber } from '../common/sheetCells.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { appendDropdownIndicator } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { Orientation, SplitView } from '../../../../base/browser/ui/splitview/splitview.js';
import { findFirstIdxMonotonousOrArrLen } from '../../../../base/common/arraysFind.js';
import { Color } from '../../../../base/common/color.js';
import { Event } from '../../../../base/common/event.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { GridColumnLayout, type GridWindow, GridVirtualizer } from '../../../../base/common/virtualizer.js';
import { localize } from '../../../../nls.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { ArtifactCommentPin } from '../../artifact/browser/artifactCommentPin.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { SheetRules } from '../common/conditionalFormats.js';
import { chartSize, type ChartType, type SheetChart, chartData } from '../common/sheetCharts.js';
import { SheetChartView, type ChartAction } from './sheetChartView.js';
import { SheetMerges, type SheetRange, cellName } from '../common/sheetRanges.js';
import { type SheetDropdown, dropdownValues } from '../common/sheetDropdowns.js';
import { borderFlags, borderSides, CellFormat, cellFontSize, defaultFontSize, type CellBorders } from '../common/sheetFormats.js';
import { cellProtected, isProtected, columnWidth, rowHeight } from '../common/worksheet.js';
import { getColumnName } from '../../../common/delimitedText.js';
import type { SheetCalculation } from '../common/sheetFormula.js';
import { SheetNumbers } from '../common/sheetNumbers.js';
import { SheetRowLayout } from './sheetRowLayout.js';
import { SheetCalculationScheduler } from './sheetCalculationScheduler.js';
import { SheetResults, type SheetWorkerStartup } from './sheetWorkerClient.js';

function renderBorders(cell: HTMLElement, flags: number, near?: CellBorders, far?: CellBorders): void {
	for (const side of borderSides) cell.classList.toggle('border-' + side, !!(flags & borderFlags[side]));
	if (!near && !far) {
		if (cell.style.getPropertyValue('--ash-sheet-border-inset')) {
			cell.style.removeProperty('--ash-sheet-border-inset');
			for (const side of borderSides) cell.style.removeProperty('--ash-sheet-border-' + side);
		}
		return;
	}
	const insets: string[] = [];
	for (const side of borderSides) {
		const visible = !!(flags & borderFlags[side]);
		const leading = side === 'top' || side === 'left';
		const stroke = visible ? (leading ? near : far)?.[side] : undefined;
		const line = stroke?.line;
		const width = line === 'medium' ? 2 : line === 'thick' || line === 'double' ? 3 : 1;
		const style = line === 'dashed' || line === 'dotted' || line === 'double' ? line : 'solid';
		const color = stroke?.color ?? 'var(--ash-sheet-auto-ink, var(--ash-foreground))';
		cell.style.setProperty('--ash-sheet-border-' + side, stroke ? width + 'px ' + style + ' ' + color : '');
		// Opposing edges must cover exactly the same pixels, including even widths.
		insets.push(width === 3 || width === 2 && !leading ? '-2px' : '-1px');
	}
	cell.style.setProperty('--ash-sheet-border-inset', insets.join(' '));
}

const gutter = 48;
const minRows = 1000;
const minColumns = 26;
const rowHeaderIds = new IdGenerator('ash-sheet-row-');
const noMerges = new SheetMerges(undefined, 0);

export function cellAddress(target: EventTarget | null): CellAddress | undefined {
	if (!isHTMLElement(target) || target.dataset.row === undefined) return undefined;
	return { row: Number(target.dataset.row), column: Number(target.dataset.column) };
}

export function headerAxis(target: HTMLElement): keyof CellAddress | undefined {
	if (target.dataset.sheetRow !== undefined) return 'row';
	if (target.dataset.sheetColumn !== undefined) return 'column';
	return undefined;
}

interface GridActions {
	createCommentPin(parent: HTMLElement, key: string): ArtifactCommentPin;
	worker: SheetWorkerStartup;
	calculated(): void;
	resizeColumn(column: number, width: number): void;
	resizeRow(row: number, height: number | undefined): void;
	changeChart: ChartAction;
}

/** Automatic ink follows the painted background, including a translucent fill over the theme. */
function automaticInk(fill: string): string {
	if (fill.length === 7) return `contrast-color(${fill})`;
	const { r, g, b, a } = Color.Format.CSS.parseHex(fill)!.rgba;
	return `contrast-color(color-mix(in srgb, rgb(${r} ${g} ${b}) ${a * 100}%, var(--ash-sheet-surface)))`;
}

interface GridRow {
	readonly element: HTMLElement;
	readonly inputs: Map<number, HTMLTextAreaElement>;
}

interface OverflowText {
	readonly text: HTMLElement;
	readonly width: number;
	readonly center: boolean;
	left: number;
	right: number;
}

/** A centered label can spill further on one side. Two labels in the same gap must never overlap. */
function limitOverflow(labels: OverflowText[], gaps: [OverflowText, OverflowText][]): void {
	for (const [before, after] of gaps) {
		const space = before.right;
		const right = Math.max(0, before.text.scrollWidth - before.width) / (before.center ? 2 : 1);
		const left = Math.max(0, after.text.scrollWidth - after.width) / (after.center ? 2 : 1);
		if (left + right > space) {
			before.right = Math.min(right, Math.max(space / 2, space - left));
			after.left = space - before.right;
		}
	}
	for (const { text, width, center, left, right } of labels) {
		const extra = center ? 2 * Math.max(left, right) : left + right;
		text.style.maxWidth = (width + extra) + 'px';
		text.style.clipPath = center && left !== right
			? `inset(0 max(0px, 50% - ${width / 2 + right}px) 0 max(0px, 50% - ${width / 2 + left}px))` : '';
	}
}

/** The scroll extent includes blank cells. List also keeps focused rows and offscreen merge owners mounted. */
export class SheetGrid extends Disposable {
	private readonly pins = this._register(new DisposableMap<HTMLElement, ArtifactCommentPin>());
	readonly element: HTMLDivElement;
	readonly handle: HTMLElement;
	private readonly canvas: HTMLElement;
	private readonly columnHeaders: SplitView<number>;
	private readonly rowHeaders: SplitView<number>;
	private readonly rowHeaderPrefix = rowHeaderIds.nextId() + '-';
	private readonly chartLayer: HTMLElement;
	private readonly charts = new Map<SheetChart, SheetChartView>();
	private readonly columnLayout = new GridColumnLayout();
	private readonly grid = new GridVirtualizer(this.columnLayout);
	private visibleCells = new Map<number, Set<number>>();
	private viewport: GridWindow = { rows: { start: 0, end: 0 }, columns: { start: 0, end: 0 } };
	private readonly rows = new Map<number, GridRow>();
	private readonly list: WorkbenchList<number>;
	private readonly layout: SheetRowLayout;
	private readonly occupied = new Map<number, number[]>();
	private readonly referenceBoxes: { range: SheetRange; box: HTMLElement; }[] = [];
	private readonly dropdowns = new Map<number, Map<number, SheetDropdown>>();
	private readonly pills = new WeakMap<HTMLElement, { list: SheetDropdown; value: string; }>();
	private selectedLine?: keyof CellAddress;
	private previousMerges: readonly SheetRange[] | undefined;
	private previousColumns = 0;
	private previousRows = 0;
	private renderedWidth = -1;
	private renderedHeight = -1;
	private opening = true;
	private readonly scheduler: AnimationFrameScheduler;
	private readonly background?: SheetCalculationScheduler;
	private calculation: SheetCalculation;
	private numbers: SheetNumbers;
	private readonly order?: readonly number[];

	// Only layout and selection use visible offsets. Reads use original cell addresses.
	private sourceRow(row: number): number { return this.order?.[row] ?? row; }
	private get merges(): SheetMerges { return this.order ? noMerges : this.source.merges; }

	get values(): SheetCalculation { return this.calculation; }
	prepareCalculation(): void { this.background?.prepare(); }

	displayCell({ row, column }: CellAddress, calculation = this.calculation): string {
		if (this.order && this.source.merges.covered(row, column)) return '';
		const sheet = this.source.sheet;
		const key = cellName({ row, column });
		const spec = sheet.numberFormats?.[key];
		const base = calculation.display(row, column, !spec && !!(sheet.formats[key] & CellFormat.Percent));
		return spec ? this.numbers.display(base, spec) ?? base : base;
	}

	displayText(range: SheetRange = { top: 0, left: 0, bottom: this.rowCount - 1, right: this.columnCount - 1 }): string {
		return selectionText(range, (row, column) => this.displayCell({ row: this.sourceRow(row), column }));
	}

	activeValue(): string {
		return this.calculation.display(this.active.row, this.active.column);
	}

	numberSample(): string {
		const active = this.rendered.display(this.active.row, this.active.column);
		if (isNumeric(active)) return active;
		const { top, bottom, left, right } = this.range;
		for (let row = top; row <= bottom && row < this.source.rows.length; row++) {
			for (let column = left; column <= right && column < this.source.columnCount; column++) {
				const value = this.rendered.display(row, column);
				if (isNumeric(value)) return value;
			}
		}
		return '';
	}
	private rules?: SheetRules;
	private active: CellAddress = { row: 0, column: 0 };
	private range: SheetRange = { top: 0, left: 0, bottom: 0, right: 0 };
	private editing = false;
	private extraRows = 0;
	private extraColumns = 0;
	private frozenRows = 0;
	private frozenColumns = 0;
	private scrollX = 0;
	private scrollY = 0;

	constructor(
		private readonly document: Document,
		private readonly source: WorkbookModel,
		configurationService: IConfigurationService,
		private readonly options: GridActions | { order: readonly number[]; calculation: SheetCalculation; },
	) {
		super();
		const order = this.order = 'order' in options ? options.order : undefined;
		this.calculation = 'order' in options ? options.calculation : source.calculation;
		if (!('order' in options)) this.background = this._register(new SheetCalculationScheduler(document.defaultView!, () => this.calculation, {
			worker: options.worker,
			sheet: () => source.sheet,
			updated: () => {
				this.element.removeAttribute('aria-busy');
				this.occupied.clear();
				this.dropdowns.clear();
				this.refreshSummaries();
				options.calculated();
				// The paste already laid out the viewport. A packed result can
				// update its mounted labels without measuring the grid again.
				if (!this.scheduler.scheduled && !this.refreshNumbers()) this.scheduler.schedule();
			},
		}));
		this.numbers = new SheetNumbers(source);
		this.handle = h(document, 'span', { className: 'ash-sheet-handle', attributes: { 'aria-hidden': 'true' } });
		const corner = h(document, 'div', { className: 'ash-sheet-corner', attributes: { role: 'columnheader', 'aria-colindex': 1 } });
		const header = h(document, 'div', { className: 'ash-sheet-header', attributes: { role: 'row', 'aria-rowindex': 1 } }, corner);
		this.chartLayer = h(document, 'div', { className: 'ash-sheet-charts' });
		const body = h(document, 'div', { className: 'ash-sheet-rows', attributes: { role: 'rowgroup' } });
		this.canvas = h(document, 'div', { className: 'ash-sheet-canvas', attributes: { role: 'presentation' } }, header, body, this.chartLayer);
		this.element = h(document, 'div', { className: 'ash-sheet-grid', attributes: { role: 'grid', 'aria-multiselectable': 'true' } }, this.canvas);
		this.list = this._register(new WorkbenchList<number>('SheetRows', body, {
			configurationService,
			supportDynamicHeights: true, viewport: this.element, getHeight: () => rowHeight.default,
			getRenderRange: () => ({ ...this.viewport.rows, additionalRows: this.visibleCells.keys() }),
			keepMounted: id => this.document.activeElement?.id === this.rowHeaderPrefix + id,
			renderRow: index => (this.rows.get(index) ?? this.makeRow(index)).element,
			disposeItem: id => this.rows.delete(Number(id)),
		}));
		this.layout = new SheetRowLayout(this.list);
		this.element.style.setProperty('--ash-sheet-row', rowHeight.default + 'px');
		this.element.style.setProperty('--ash-sheet-gutter', gutter + 'px');
		this.scheduler = this._register(new AnimationFrameScheduler(document.defaultView!, () => {
			this.opening = false;
			this.render();
		}));
		const { columnLayout, layout, list } = this;
		this.columnHeaders = this._register(new SplitView<number>(header, {
			orientation: Orientation.HORIZONTAL,
			getRenderRange: () => ({ ...this.viewport.columns, pinned: this.frozenColumns }),
			independentLayout: {
				get viewCount() { return columnLayout.columnCount; },
				get readOnly() { return !!order || !!source.sheet.protected; },
				minimumSize: columnWidth.min, maximumSize: columnWidth.max, defaultSize: columnWidth.default,
				getViewSize: index => columnLayout.columnWidth(index),
				getViewOffset: index => columnLayout.columnOffset(index) + (index < this.frozenColumns ? this.scrollX : 0),
				setViewSize: (index, width) => columnLayout.setColumnWidth(index, width),
				createView: index => this.createHeader('column', index),
				getSashLabel: index => localize({ bundle: 'ash.artifacts', key: 'columnWidth' }, 'Column {0} width', getColumnName(index)),
			},
		}));
		this.rowHeaders = this._register(new SplitView<number>(this.canvas, {
			orientation: Orientation.VERTICAL,
			getRenderRange: () => ({ ...this.viewport.rows, pinned: this.frozenRows }),
			independentLayout: {
				get viewCount() { return list.geometry.count; },
				get readOnly() { return !!order || !!source.sheet.protected; },
				minimumSize: rowHeight.min, maximumSize: rowHeight.max, defaultSize: rowHeight.default,
				getViewSize: index => layout.rowSize(index),
				getViewOffset: index => layout.offset(index) + (index < this.frozenRows ? this.scrollY : 0),
				setViewSize: (index, height) => layout.previewHeight(index, height),
				resetViewSize: index => layout.previewHeight(index, undefined),
				createView: index => this.createHeader('row', index),
				getSashLabel: index => localize({ bundle: 'ash.artifacts', key: 'rowHeight' }, 'Row {0} height', index + 1),
			},
		}));
		this.rowHeaders.el.classList.add('ash-sheet-row-headers');
		const { columnHeaders, rowHeaders } = this;
		this._register(Event.any(columnHeaders.onDidChangeViewSizes, rowHeaders.onDidChangeViewSizes)(() => this.scheduler.schedule()));
		// Preview in the shared layouts, then commit one undoable workbook change.
		if ('resizeColumn' in options) {
			this._register(Event.any(columnHeaders.onDidSashChange, columnHeaders.onDidSashReset)(index => options.resizeColumn(index, columnLayout.columnWidth(index))));
			this._register(Event.any(rowHeaders.onDidSashChange, rowHeaders.onDidSashReset)(index => options.resizeRow(index, layout.manualHeight(index))));
		}
		this._register(this.list.onDidScroll(() => this.scheduler.schedule()));
		this._register(observeElementSize(this.element, () => {
			if (this.viewportChanged()) this.scheduler.schedule();
		}));
		this._register(toDisposable(() => {
			for (const chart of this.charts.values()) chart.dispose();
		}));
	}

	private get rendered() { return this.background?.view ?? this.calculation; }
	/** Keep capture on the original control so a click still opens its link or dropdown. */
	bindSelection(
		select: (cell: CellAddress, extend: boolean) => void,
		header: (target: HTMLElement, axis: keyof CellAddress) => void,
		edit?: { isEditing(): boolean; point(cell: CellAddress, extend: boolean): boolean; fill(): void; },
	): void {
		const monitor = this._register(new GlobalPointerMoveMonitor());
		this._register(addDisposableListener(this.element, 'pointerdown', event => {
			const target = event.target;
			if (!isHTMLElement(target) || monitor.isMonitoring()) return;
			const axis = headerAxis(target);
			// A secondary click must not focus a different textarea and collapse a range.
			if (event.button === 2 || isMacintosh && event.ctrlKey && event.button === 0) {
				if (axis || target.closest('.ash-sheet-cell:not(.editing)')) event.preventDefault();
				return;
			}
			if (event.button !== 0) return;
			if (axis) {
				event.preventDefault();
				header(target, axis);
				return;
			}
			const filling = edit && target === this.handle;
			let last = cellAddress(target);
			if (!filling && (!last || edit?.isEditing() && this.activeInput === target)) return;
			event.preventDefault();
			const pointing = last && edit?.point(last, event.shiftKey);
			if (last && !pointing) select(last, event.shiftKey);
			const root = getShadowRoot(this.element) ?? this.document;
			// Expanding the range removes the fill handle. Capture on the stable grid for that drag.
			monitor.startMonitoring(filling ? this.element : target, event.pointerId, event.buttons, move => {
				const hovered = root.elementFromPoint(move.clientX, move.clientY);
				if (!this.element.contains(hovered)) return;
				const cell = cellAddress(hovered);
				if (!cell || cell.row === last?.row && cell.column === last.column) return;
				last = cell;
				if (pointing && edit) edit.point(cell, true);
				else select(cell, true);
			}, end => {
				if (filling && isPointerRelease(end)) edit.fill();
			}, event.pointerType);
		}));
	}

	get rowCount(): number { return this.order?.length ?? Math.max(minRows, this.extraRows, this.rendered.rowCount, this.layout.minimumCount); }
	get columnCount(): number { return this.order ? this.source.columnCount : Math.max(minColumns, this.extraColumns, this.rendered.columnCount); }

	readChart(range: SheetRange, type?: ChartType) {
		return chartData(this.calculation, range, type, this.source.sheet.formats);
	}

	newChart(range: SheetRange, type: ChartType): SheetChart {
		const { scrollTop, scrollLeft, clientWidth, clientHeight } = this.element;
		const room = clientWidth - gutter;
		const width = Math.max(chartSize.minWidth, Math.min(420, room - 32));
		const height = Math.max(chartSize.minHeight, Math.min(274, clientHeight - 126));
		const right = this.columnLayout.columnOffset(range.right + 1);
		const beside = right >= scrollLeft && right + width + 32 <= scrollLeft + room;
		const below = range.bottom < this.rowCount ? this.layout.offset(range.bottom + 1) : 0;
		const x = beside ? right + 16 : scrollLeft + 16;
		let y = beside ? Math.max(scrollTop, Math.min(this.layout.offset(range.top), scrollTop + clientHeight - height - 122)) + 12
			: Math.max(scrollTop + 12, Math.min(below + 16, scrollTop + clientHeight - height - 110));
		for (const chart of this.charts.keys()) {
			if (Math.abs(chart.x - x) < width && Math.abs(chart.y - y) < 36) y = chart.y + 40;
		}
		return { type, range, title: '', x: Math.round(x), y: Math.round(y), width, height };
	}

	focusChart(chart: SheetChart, resize: boolean): void { this.charts.get(chart)?.focus(resize); }

	private refreshCharts(charts: readonly SheetChart[] = []): void {
		if ('order' in this.options) return;
		for (const [chart, view] of this.charts) {
			if (!charts.includes(chart)) {
				view.dispose();
				this.charts.delete(chart);
			}
		}
		let width = 0, height = 0;
		for (const chart of charts) {
			let view = this.charts.get(chart);
			if (!view) {
				view = new SheetChartView(this.chartLayer, chart, this.options.changeChart, () => this.activeInput?.focus({ preventScroll: true }));
				this.charts.set(chart, view);
			}
			view.render(this.readChart(chart.range, chart.type), !!this.source.sheet.protected);
			width = Math.max(width, gutter + chart.x + chart.width + 12);
			height = Math.max(height, rowHeight.default + chart.y + chart.height + 76);
		}
		this.canvas.style.minWidth = width + 'px';
		this.canvas.style.minHeight = height + 'px';
	}

	hasNumbers(range: SheetRange): boolean {
		for (let row = range.top; row <= range.bottom && row < this.source.rows.length; row++) {
			for (let column = range.left; column <= range.right && column < this.source.columnCount; column++) {
				if (parseDisplayNumber(this.calculation.display(row, column)) !== undefined) return true;
			}
		}
		return false;
	}

	refresh(reset: boolean): void {
		if (reset) {
			this.extraRows = this.extraColumns = 0;
			this.element.scrollTop = this.element.scrollLeft = 0;
		}
		const { sheet, rows, columnCount } = this.source;
		this.element.setAttribute('aria-readonly', String(!!this.order || !!sheet.protected));
		this.element.classList.toggle('hide-gridlines', sheet.gridlines === false);
		if (reset || sheet.merges !== this.previousMerges || rows.length !== this.previousRows || columnCount !== this.previousColumns) {
			this.layout.reset();
		}
		this.previousRows = rows.length;
		this.previousColumns = columnCount;
		this.previousMerges = sheet.merges;
		this.occupied.clear();
		this.dropdowns.clear();
		if (this.order && sheet.heights) {
			const visible: Record<number, number> = {};
			for (const [index, row] of this.order.entries()) {
				if (sheet.heights[row] !== undefined) visible[index] = sheet.heights[row];
			}
			this.layout.setHeights(visible);
		} else this.layout.setHeights(sheet.heights);
		if (!this.order) this.calculation = this.source.calculation;
		this.background?.schedule();
		if (this.background?.busy) this.element.setAttribute('aria-busy', 'true');
		else this.element.removeAttribute('aria-busy');
		this.columnLayout.setColumns(this.columnCount, columnWidth.default);
		this.columnLayout.clearWidths();
		for (const [key, width] of Object.entries(this.source.sheet.widths)) this.columnLayout.setColumnWidth(Number(key), width);
		this.numbers = new SheetNumbers(this.source);
		this.refreshSummaries();
	}

	private refreshSummaries(): void {
		const { sheet, rows, columnCount } = this.source;
		if (this.background?.busy) {
			if ([...this.charts.keys()].some(chart => !sheet.charts?.includes(chart))) this.refreshCharts([]);
			this.rules = undefined;
			return;
		}
		if (sheet.charts?.length || this.charts.size) this.refreshCharts(sheet.charts);
		this.rules = sheet.conditionalFormats?.length ? new SheetRules(sheet.conditionalFormats, this.calculation, rows.length, columnCount) : undefined;
	}

	update(active: CellAddress, range: SheetRange, editing: boolean, reveal?: CellAddress, selectedLine?: keyof CellAddress): void {
		this.selectedLine = selectedLine;
		this.active = active;
		this.range = range;
		this.editing = editing;
		if (reveal) {
			this.extraRows = Math.max(this.extraRows, range.bottom + 1);
			this.extraColumns = Math.max(this.extraColumns, range.right + 1);
			this.size();
			const { clientWidth, clientHeight, scrollLeft, scrollTop } = this.element;
			// Exclude the frozen headers and leave room for floating actions.
			const merge = this.merges.at(reveal.row, reveal.column);
			const width = this.columnLayout.columnOffset(this.frozenColumns);
			const height = this.layout.offset(this.frozenRows);
			const position = this.grid.reveal(this.list.geometry, {
				left: scrollLeft + width, top: scrollTop + height, width: clientWidth - gutter - width,
				height: clientHeight - height - rowHeight.default - Math.min(72, clientHeight / 3),
			}, reveal.row, reveal.column, merge?.bottom, merge?.right);
			if (reveal.row >= this.frozenRows && position.top !== scrollTop + height) this.element.scrollTop = position.top - height;
			if (reveal.column >= this.frozenColumns && position.left !== scrollLeft + width) this.element.scrollLeft = position.left - width;
		}
		this.render();
	}

	setFormulaReferences(references: readonly { range: SheetRange; color: string; }[]): void {
		for (const { box } of this.referenceBoxes) box.remove();
		this.referenceBoxes.length = 0;
		for (const { range, color } of references) {
			const box = h(this.document, 'div', { className: 'ash-sheet-reference', attributes: { 'aria-hidden': 'true' } });
			box.style.color = color;
			this.canvas.append(box);
			this.referenceBoxes.push({ range, box });
		}
		this.positionReferences();
	}

	private positionReferences(): void {
		for (const { range, box } of this.referenceBoxes) {
			const { left, top, right, bottom } = range;
			box.hidden = top >= this.rowCount || left >= this.columnCount;
			if (box.hidden) continue;
			const x = this.columnLayout.columnOffset(left);
			box.style.left = gutter + x + 'px';
			box.style.top = rowHeight.default + this.layout.offset(top) + 'px';
			box.style.width = this.columnLayout.columnOffset(Math.min(right + 1, this.columnCount)) - x + 'px';
			box.style.height = this.layout.height(top, Math.min(bottom, this.rowCount - 1)) + 'px';
		}
	}

	/** Leave at least one scrollable cell and never split a merged cell between panes. */
	canFreeze(rows: number, columns: number): boolean {
		if (rows && (rows >= this.rowCount || this.layout.offset(rows) + rowHeight.default * 2 + 72 > this.element.clientHeight)) return false;
		if (columns && (columns >= this.columnCount || this.columnLayout.columnOffset(columns) + gutter + columnWidth.min > this.element.clientWidth)) return false;
		return !this.source.sheet.merges?.some(({ top, bottom, left, right }) =>
			top < rows && rows <= bottom || left < columns && columns <= right);
	}

	private size(): void {
		this.layout.resize(this.rowCount);
		this.layout.reflow();
		this.columnLayout.setColumns(this.columnCount, columnWidth.default);
		const frozen = !this.order && this.source.sheet.frozen;
		this.frozenRows = frozen && this.canFreeze(frozen.rows, 0) ? frozen.rows : 0;
		this.frozenColumns = frozen && this.canFreeze(0, frozen.columns) ? frozen.columns : 0;
		this.canvas.style.width = (gutter + this.grid.width) + 'px';
		this.canvas.style.height = (this.list.contentHeight + rowHeight.default + 76) + 'px';
		this.element.setAttribute('aria-rowcount', String(this.rowCount + 1));
		this.element.setAttribute('aria-colcount', String(this.columnCount + 1));
	}

	get activeInput(): HTMLTextAreaElement | undefined {
		return this.rows.get(this.active.row)?.inputs.get(this.active.column);
	}

	private createHeader(axis: keyof CellAddress, index: number) {
		const row = axis === 'row';
		const label = h(this.document, 'div', {
			className: row ? 'ash-sheet-number' : 'ash-sheet-column',
			dataset: row ? { sheetRow: String(index) } : { sheetColumn: String(index) },
			attributes: { role: row ? 'rowheader' : 'columnheader', tabindex: -1, 'aria-haspopup': 'menu', 'aria-colindex': row ? 1 : index + 2 },
		}, row ? String(this.sourceRow(index) + 1) : getColumnName(index));
		if (this.order) label.removeAttribute('aria-haspopup');
		if (row) label.id = this.rowHeaderPrefix + index;
		return {
			element: label,
			layout: () => {
				const { top, bottom, left, right } = this.range;
				const selected = row ? index >= top && index <= bottom : index >= left && index <= right;
				label.classList.toggle('frozen', index < (row ? this.frozenRows : this.frozenColumns));
				label.classList.toggle('selected', (!this.selectedLine || this.selectedLine === axis) && selected);
				label.setAttribute('aria-selected', String(this.selectedLine === axis && index === this.active[axis]));
			},
		};
	}

	private makeRow(index: number): GridRow {
		const element = h(this.document, 'div', {
			className: 'ash-sheet-row',
			attributes: { role: 'row', 'aria-rowindex': index + 2 },
		});
		const row = { element, inputs: new Map<number, HTMLTextAreaElement>() };
		this.rows.set(index, row);
		return row;
	}

	private makeCell(row: GridRow, address: CellAddress): HTMLTextAreaElement {
		const name = cellName({ row: this.sourceRow(address.row), column: address.column });
		const input = h(this.document, 'textarea', {
			attributes: { rows: 1, 'aria-label': localize({ bundle: 'ash.artifacts', key: 'cell' }, 'Cell {0}', name), spellcheck: 'false', autocomplete: 'off' },
			dataset: { row: String(address.row), column: String(address.column) },
		});
		row.element.append(h(this.document, 'div', { className: 'ash-sheet-cell', attributes: { role: 'gridcell', 'aria-colindex': address.column + 2 } }, input));
		row.inputs.set(address.column, input);
		return input;
	}

	private refreshNumbers(): boolean {
		const result = this.rendered;
		if (!(result instanceof SheetResults) || !result.numericRunOnly || this.editing
			|| !Array.isArray(this.source.content)) return false;
		// Blank neighbours can share text overflow. Leave those rows, spills
		// and styled sheets to the regular layout and measurement pass.
		for (const [r, columns] of this.visibleCells) {
			const line = this.source.rows[r];
			if (!line) continue;
			for (const c of columns) {
				if (!line[c]?.startsWith('=')) continue;
				if ((c > 0 && !line[c - 1]) || (c + 1 < line.length && !line[c + 1])) return false;
				const input = this.rows.get(r)?.inputs.get(c);
				if (!input) return false;
				const value = result.display(r, c);
				if (value === input.value) continue;
				if (!isNumeric(value)) return false;
				input.value = value;
				input.parentElement!.style.textAlign = 'right';
				const text = this.renderText(input, value, 0, 'right')!;
				text.style.maxWidth = (this.columnLayout.columnWidth(c) - 1) + 'px';
			}
		}
		return true;
	}

	private viewportChanged(): boolean {
		return this.element.clientWidth !== this.renderedWidth || this.element.clientHeight !== this.renderedHeight;
	}

	/** Pane restoration can lay out the same viewport several times. Content
	 * edits, changes to selection and scrolling still render independently. */
	layoutViewport(): void {
		if (this.viewportChanged()) this.render();
	}

	render(): void {
		this.size();
		const unusedPins = new Set(this.pins.keys());
		const readOnly = !!this.order || !!this.source.sheet.protected;
		const selectionLocked = readOnly || isProtected(this.source.sheet, this.range);
		const { scrollLeft, scrollTop, clientWidth, clientHeight } = this.element;
		this.renderedWidth = clientWidth;
		this.renderedHeight = clientHeight;
		this.scrollX = scrollLeft;
		this.scrollY = scrollTop;
		const width = this.columnLayout.columnOffset(this.frozenColumns);
		const height = this.layout.offset(this.frozenRows);
		// Keep A1 focusable during the initial pane layout. Mount the rest of
		// the viewport at frame time, once the surrounding panes have settled.
		if (clientHeight && clientWidth && this.opening) {
			if (this.background?.busy && this.source.rows.length >= 256 && !height && !scrollTop
				&& !this.active.row && !this.range.bottom && !this.editing) this.scheduler.schedule();
			else this.opening = false;
		}
		const viewport = this.grid.visible(this.list.geometry, {
			left: scrollLeft + width, top: scrollTop + height, width: clientWidth - width,
			height: this.opening ? Math.min(clientHeight, rowHeight.default) : clientHeight - height,
		}, { rows: this.opening ? 0 : 1, trailingWidth: columnWidth.default });
		this.viewport = viewport;
		const { columns } = viewport;
		this.columnHeaders.layout(this.grid.width, rowHeight.default);
		const { top, left, bottom, right } = this.range;
		const merges = this.merges;
		const span = (row: number, column: number) => merges.at(row, column);
		const visible = this.grid.cells(viewport, span);
		// Keep the fixed strips mounted without rendering the gap to a distant viewport.
		const add = (window: GridWindow) => {
			for (const [row, cells] of this.grid.cells(window, span)) {
				const existing = visible.get(row);
				if (existing) for (const column of cells) existing.add(column);
				else visible.set(row, cells);
			}
		};
		const rows = { start: 0, end: this.frozenRows }, cols = { start: 0, end: this.frozenColumns };
		if (rows.end) add({ rows, columns });
		if (cols.end) add({ rows: viewport.rows, columns: cols });
		if (rows.end && cols.end) add({ rows, columns: cols });
		// Text can spill into the viewport from the nearest occupied cell on either side.
		for (const [r, cells] of visible) {
			if (r >= this.frozenRows && (r < viewport.rows.start || r >= viewport.rows.end)) continue;
			const occupied = this.occupiedColumns(r);
			const before = occupied[findFirstIdxMonotonousOrArrLen(occupied, c => c >= columns.start) - 1];
			const after = occupied[findFirstIdxMonotonousOrArrLen(occupied, c => c >= columns.end)];
			if (after !== undefined && !merges.at(r, after)) cells.add(after);
			if (before !== undefined && !merges.at(r, before)) visible.set(r, new Set([before, ...cells]));
		}
		const focused = this.document.activeElement;
		// List only reconciles row membership. Cells below can change on a horizontal scroll.
		this.visibleCells = visible;
		this.list.layout(clientHeight || rowHeight.default);
		const measured: { row: number; bottom: number; column: number; text: HTMLElement; }[] = [];
		const labels: OverflowText[] = [];
		const gaps: [OverflowText, OverflowText][] = [];
		for (const [r, cells] of visible) {
			const row = this.rows.get(r)!;
			row.element.classList.toggle('frozen', r < this.frozenRows);
			row.element.style.translate = r < this.frozenRows ? '0 ' + scrollTop + 'px' : '';
			const selectedRow = r >= top && r <= bottom;
			const sourceRow = this.sourceRow(r);
			const lists = this.dropdowns.get(sourceRow);
			for (const [index, input] of row.inputs) {
				if (!cells.has(index) && (input !== this.document.activeElement || merges.at(r, index))) {
					input.parentElement!.remove();
					row.inputs.delete(index);
				}
			}
			let previous: OverflowText | undefined;
			for (const c of this.frozenColumns ? [...cells].sort((a, b) => a - b) : cells) {
				const input = row.inputs.get(c) ?? this.makeCell(row, { row: r, column: c });
				const cell = input.parentElement!;
				const active = this.active.row === r && this.active.column === c;
				const editing = active && this.editing;
				const key = cellName({ row: sourceRow, column: c });
				const thread = !this.order && this.source.sheet.comments?.[key];
				cell.classList.toggle('has-comment', !!thread && !thread.resolved);
				if (thread && !thread.resolved && 'createCommentPin' in this.options) {
					let pin = this.pins.get(cell);
					if (!pin) {
						pin = this.pins.set(cell, this.options.createCommentPin(cell, key));
						pin.element.classList.add('ash-sheet-comment-pin');
					}
					pin.update(this.source.activeSheet + ':' + key, localize('comments.at', 'Comments at {0}', key), thread);
					unusedPins.delete(cell);
				}
				const link = !this.order && this.source.sheet.links?.[key];
				cell.classList.toggle('linked', !!link);
				if (link) input.title = this.source.linkLabel(link);
				else input.removeAttribute('title');
				cell.classList.toggle('frozen', c < this.frozenColumns);
				cell.style.translate = c < this.frozenColumns ? scrollLeft + 'px' : '';
				cell.classList.toggle('freeze-bottom', r + 1 === this.frozenRows);
				cell.classList.toggle('freeze-right', c + 1 === this.frozenColumns);
				const flags = this.source.sheet.formats[key] ?? 0;
				const colors = this.source.sheet.colors?.[key];
				const conditional = this.rules?.style(sourceRow, c);
				const fill = conditional?.fill ?? colors?.fill;
				cell.style.setProperty('--ash-sheet-auto-ink', fill ? automaticInk(fill) : '');
				cell.style.color = colors?.text ?? '';
				cell.style.backgroundColor = fill ?? '';
				const bar = conditional?.bar;
				cell.style.backgroundImage = bar && bar.to > bar.from
					? `linear-gradient(to right, transparent ${bar.from}%, ${bar.color}55 ${bar.from}% ${bar.to}%, transparent ${bar.to}%)` : '';
				const dropdown = lists?.get(c);
				const spec = this.source.sheet.numberFormats?.[key];
				const base = this.order && this.source.merges.covered(sourceRow, c) ? ''
					: editing || dropdown ? this.source.rows[sourceRow]?.[c] ?? '' : this.rendered.display(sourceRow, c, !spec && !!(flags & CellFormat.Percent));
				const formatted = !editing && !dropdown && spec ? this.numbers.display(base, spec) : undefined;
				const value = formatted ?? base;
				if (input.value !== value) input.value = value;
				const locked = active ? selectionLocked : readOnly || cellProtected(this.source.sheet, { row: sourceRow, column: c });
				if (input.readOnly !== locked) input.readOnly = locked;
				if (input.tabIndex !== (active ? 0 : -1)) input.tabIndex = active ? 0 : -1;
				const merge = merges.at(r, c);
				cell.classList.toggle('merged', !!merge);
				cell.classList.toggle('fixed-height', this.layout.manualHeight(merge?.bottom ?? r) !== undefined);
				let borders = flags & CellFormat.Borders;
				let farKey = key;
				if (merge) {
					// The far sides of a merged cell belong to the opposite corner, not the anchor.
					farKey = cellName({ row: merge.bottom, column: merge.right });
					const last = this.source.sheet.formats[farKey] ?? 0;
					borders = (flags & (CellFormat.BorderTop | CellFormat.BorderLeft)) | (last & (CellFormat.BorderRight | CellFormat.BorderBottom));
					cell.style.left = (gutter + this.columnLayout.columnOffset(c)) + 'px';
					cell.style.width = (this.columnLayout.columnOffset(merge.right + 1) - this.columnLayout.columnOffset(c)) + 'px';
					cell.setAttribute('aria-rowspan', String(merge.bottom - r + 1));
					cell.setAttribute('aria-colspan', String(merge.right - c + 1));
				} else {
					cell.style.left = (gutter + this.columnLayout.columnOffset(c)) + 'px';
					cell.style.width = this.columnLayout.columnWidth(c) + 'px';
					cell.style.removeProperty('--ash-sheet-row');
					cell.removeAttribute('aria-rowspan');
					cell.removeAttribute('aria-colspan');
				}
				const styles = this.source.sheet.borderStyles;
				renderBorders(cell, borders, styles?.[key], styles?.[farKey]);
				const selected = (selectedRow || this.selectedLine === 'column') && (this.selectedLine === 'row' || c >= left && c <= right);
				if (cell.getAttribute('aria-selected') !== String(selected)) cell.setAttribute('aria-selected', String(selected));
				cell.classList.toggle('in-range', selected && !active);
				cell.classList.toggle('active', active);
				cell.classList.toggle('dynamic-input-highlight', !active && !selected && !!this.source.sheet.dynamic?.inputs[key]);
				if (!locked && active && !editing && !this.selectedLine && top === bottom && left === right) {
					if (this.handle.parentElement !== cell) cell.append(this.handle);
				} else if (this.handle.parentElement === cell) this.handle.remove();
				cell.classList.toggle('editing', editing);
				cell.classList.toggle('bold', !!(flags & CellFormat.Bold));
				cell.classList.toggle('italic', !!(flags & CellFormat.Italic));
				cell.classList.toggle('underline', !!(flags & CellFormat.Underline));
				cell.classList.toggle('strikethrough', !!(flags & CellFormat.Strikethrough));
				cell.classList.toggle('align-top', !(flags & (CellFormat.Middle | CellFormat.Bottom)));
				cell.classList.toggle('align-bottom', !!(flags & CellFormat.Bottom));
				const align = flags & CellFormat.Left ? 'left' : flags & CellFormat.Center ? 'center'
					: flags & CellFormat.Right || spec?.kind !== 'text' && (formatted !== undefined || isNumeric(base) || flags & CellFormat.Percent) ? 'right' : 'start';
				const points = cellFontSize(flags);
				cell.style.fontSize = points + 'pt';
				cell.style.textAlign = align;
				const wrap = !!(flags & CellFormat.Wrap);
				cell.classList.toggle('wrap', wrap);
				if (dropdown) {
					const text = this.renderDropdown(input, dropdown, value);
					if (dropdown.multiple && text.childElementCount > 1) measured.push({ row: r, bottom: merge?.bottom ?? r, column: c, text });
					else this.layout.measure(r, merge?.bottom ?? r, c, rowHeight.default);
					previous = undefined;
					continue;
				}
				if (input.hasAttribute('aria-haspopup')) {
					input.removeAttribute('aria-haspopup');
					input.removeAttribute('aria-expanded');
					input.previousElementSibling?.remove();
				}
				const text = this.renderText(input, value, flags, align);
				if (text && value && !merge && !(flags & CellFormat.Wrapping)) {
					const label = this.overflowText(text, r, c, align);
					if (label.left && previous?.right) gaps.push([previous, label]);
					labels.push(label);
					previous = label;
				} else {
					if (text) {
						text.style.maxWidth = '';
						text.style.clipPath = '';
					}
					if (value || merge) previous = undefined;
				}
				const lastRow = merge?.bottom ?? r;
				if (text && (wrap || points > defaultFontSize)) measured.push({ row: r, bottom: lastRow, column: c, text });
				else this.layout.measure(r, lastRow, c, rowHeight.default);
			}
		}
		for (const cell of unusedPins) this.pins.deleteAndDispose(cell);
		// Batch measurements after all text and column widths have been written.
		for (const { row, bottom, column, text } of measured) {
			this.layout.measure(row, bottom, column, text.scrollHeight + 6);
		}
		limitOverflow(labels, gaps);
		const anchor = this.list.geometry.indexAt(scrollTop);
		const anchorTop = this.layout.offset(anchor);
		if (this.layout.reflow()) {
			this.size();
			this.element.scrollTop = scrollTop + this.layout.offset(anchor) - anchorTop;
			this.scheduler.schedule();
		}
		this.positionReferences();
		this.rowHeaders.layout(this.list.contentHeight, gutter);
		for (const [r, row] of this.rows) {
			// An offscreen editor or merged cell can outlive its virtual row header.
			const id = this.rowHeaderPrefix + r;
			if (r < this.frozenRows || r >= viewport.rows.start && r < viewport.rows.end || focused?.id === id) row.element.setAttribute('aria-owns', id);
			else row.element.removeAttribute('aria-owns');
			row.element.style.setProperty('--ash-sheet-row', this.layout.height(r) + 'px');
			const cells = visible.get(r);
			if (!cells) continue;
			for (const c of cells) {
				const merge = merges.at(r, c);
				if (merge) row.inputs.get(c)!.parentElement!.style.setProperty('--ash-sheet-row', this.layout.height(r, merge.bottom) + 'px');
			}
		}
	}

	private occupiedColumns(row: number): number[] {
		row = this.sourceRow(row);
		let occupied = this.occupied.get(row);
		if (!occupied) {
			occupied = [];
			const values = this.source.rows[row];
			if (values) {
				const merges = this.source.merges;
				for (let column = 0; column < values.length; column++) {
					if (values[column] || merges.at(row, column)) occupied.push(column);
				}
			}
			const outputs = this.rendered.spilledColumns(row);
			if (outputs) for (const column of outputs) occupied.push(column);
			// A blank dropdown also blocks text spilling from its neighbour.
			for (const list of this.order ? [] : this.source.sheet.dropdowns ?? []) {
				const { top, bottom, left, right } = list.range;
				if (row < top || row > bottom || row === top && list.header) continue;
				let cells = this.dropdowns.get(row);
				if (!cells) this.dropdowns.set(row, cells = new Map());
				for (let column = left; column <= right; column++) {
					cells.set(column, list);
					if (!values?.[column] && !this.source.merges.at(row, column)) occupied.push(column);
				}
			}
			if (outputs || this.dropdowns.has(row)) occupied.sort((a, b) => a - b);
			this.occupied.set(row, occupied);
		}
		return occupied;
	}

	private renderDropdown(input: HTMLTextAreaElement, list: SheetDropdown, value: string): HTMLElement {
		const previous = this.pills.get(input);
		if (previous?.list === list && previous.value === value && input.hasAttribute('aria-haspopup')) return input.previousElementSibling as HTMLElement;
		this.pills.set(input, { list, value });
		input.setAttribute('aria-haspopup', 'menu');
		input.previousElementSibling?.remove();
		const strip = h(this.document, 'span', { className: 'ash-sheet-text ash-sheet-dropdown', attributes: { 'aria-hidden': 'true' } });
		for (const label of value ? dropdownValues(list, value) : ['']) {
			const chip = h(this.document, 'span', { className: 'ash-sheet-dropdown-chip' }, label);
			const match = list.options.find(option => option.label.toLowerCase() === label.toLowerCase());
			if (match) chip.style.setProperty('--ash-sheet-option-color', match.color);
			strip.append(chip);
		}
		appendDropdownIndicator(strip.lastElementChild as HTMLElement, { embedded: true });
		input.before(strip);
		return strip;
	}

	/** The editor stays inside its cell. Spilled text never captures a neighbouring click. */
	private renderText(input: HTMLTextAreaElement, value: string, flags: number, align: string): HTMLElement | undefined {
		let text = input.previousElementSibling as HTMLElement | null;
		if (!value && !(flags & CellFormat.FontSize)) {
			text?.remove();
			return undefined;
		}
		if (!text) {
			text = h(this.document, 'span', { className: 'ash-sheet-text', attributes: { 'aria-hidden': 'true' } });
			input.before(text);
		}
		const content = flags & CellFormat.Wrap ? value : value.replace(/\r?\n/gu, ' ');
		// Preserve the child list when only the displayed number changes.
		const label = text.firstChild;
		if (label?.nodeType === 3 && content) {
			if (label.nodeValue !== content) label.nodeValue = content;
		} else if (text.textContent !== content) text.textContent = content;
		text.style.justifySelf = align === 'right' ? 'end' : align === 'center' ? 'center' : 'start';
		return text;
	}

	private overflowText(text: HTMLElement, row: number, column: number, align: string): OverflowText {
		const occupied = this.occupiedColumns(row);
		const index = findFirstIdxMonotonousOrArrLen(occupied, c => c >= column);
		const center = align === 'center';
		return {
			text, center, width: this.columnLayout.columnWidth(column) - 1,
			left: center || align === 'right' ? this.columnLayout.columnOffset(column) - this.columnLayout.columnOffset((occupied[index - 1] ?? -1) + 1) : 0,
			right: align === 'right' ? 0 : this.columnLayout.columnOffset(occupied[index + 1] ?? this.columnCount) - this.columnLayout.columnOffset(column + 1),
		};
	}
}
