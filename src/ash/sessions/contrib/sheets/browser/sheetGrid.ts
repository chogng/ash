import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Orientation, Sash, SashState } from '../../../../base/browser/ui/sash/sash.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { findFirstIdxMonotonousOrArrLen } from '../../../../base/common/arraysFind.js';
import { Color } from '../../../../base/common/color.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { ruleNumber } from '../common/conditionalFormats.js';
import { chartSize, type ChartType, type SheetChart } from '../common/sheetCharts.js';
import { chartData } from '../common/chartData.js';
import { SheetChartView, type ChartAction } from './sheetChartView.js';
import type { SheetRange } from '../common/sheetRanges.js';
import type { SheetDropdown } from '../common/sheetDropdowns.js';
import { dropdownValues } from '../common/dropdownValues.js';
import { borderFlags, borderSides, CellFormat, cellFontSize, cellName, columnWidth, defaultFontSize, getColumnName, type CellAddress, type CellBorders } from '../common/worksheet.js';
import { isNumeric, SheetCalculation } from '../common/sheetFormula.js';
import { SheetNumbers } from '../common/sheetNumbers.js';
import { SheetRules } from '../common/sheetRules.js';
import { rowHeight, SheetRowLayout } from './sheetRowLayout.js';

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

/** Automatic ink follows the painted background, including a translucent fill over the theme. */
function automaticInk(fill: string): string {
	if (fill.length === 7) return `contrast-color(${fill})`;
	const { r, g, b, a } = Color.Format.CSS.parseHex(fill)!.rgba;
	return `contrast-color(color-mix(in srgb, rgb(${r} ${g} ${b}) ${a * 100}%, var(--ash-sheet-surface)))`;
}

interface GridRow {
	readonly element: HTMLElement;
	readonly label: HTMLElement;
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

/** The scroll extent includes blank cells. Only the viewport and the focused input own DOM nodes. */
export class SheetGrid extends Disposable {
	readonly element: HTMLElement;
	readonly handle: HTMLElement;
	private readonly canvas: HTMLElement;
	private readonly header: HTMLElement;
	private readonly chartLayer: HTMLElement;
	private readonly charts = new Map<SheetChart, SheetChartView>();
	private readonly widths = new Map<number, number>();
	private readonly columns = new Map<number, { label: HTMLElement; sash: Sash; store: DisposableStore; }>();
	private readonly rows = new Map<number, GridRow>();
	private readonly layout = new SheetRowLayout();
	private readonly occupied = new Map<number, number[]>();
	private readonly dropdowns = new Map<number, Map<number, SheetDropdown>>();
	private readonly pills = new WeakMap<HTMLElement, { list: SheetDropdown; value: string; }>();
	private selectedLine?: keyof CellAddress;
	private previousMerges: readonly SheetRange[] | undefined;
	private previousColumns = 0;
	private previousRows = 0;
	private readonly scheduler: AnimationFrameScheduler;
	private calculation: SheetCalculation;
	private numbers: SheetNumbers;

	activeValue(): string {
		return this.calculation.display(this.active.row, this.active.column);
	}

	numberSample(): string {
		const active = this.activeValue();
		if (isNumeric(active)) return active;
		const { top, bottom, left, right } = this.range;
		for (let row = top; row <= bottom && row < this.source.rows.length; row++) {
			for (let column = left; column <= right && column < this.source.columnCount; column++) {
				const value = this.calculation.display(row, column);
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

	constructor(
		private readonly document: Document,
		private readonly source: WorkbookModel,
		private readonly resize: (column: number, width: number) => void,
		private readonly changeChart: ChartAction,
	) {
		super();
		this.calculation = new SheetCalculation(source.rows, source.sheet.numberFormats);
		this.numbers = new SheetNumbers(source);
		this.handle = h(document, 'span', { className: 'ash-sheet-handle', attributes: { 'aria-hidden': 'true' } });
		const corner = h(document, 'div', { className: 'ash-sheet-corner', attributes: { role: 'columnheader', 'aria-colindex': 1 } });
		this.header = h(document, 'div', { className: 'ash-sheet-header', attributes: { role: 'row', 'aria-rowindex': 1 } }, corner);
		this.chartLayer = h(document, 'div', { className: 'ash-sheet-charts' });
		this.canvas = h(document, 'div', { className: 'ash-sheet-canvas', attributes: { role: 'presentation' } }, this.header, this.chartLayer);
		this.element = h(document, 'div', { className: 'ash-sheet-grid', attributes: { role: 'grid', 'aria-multiselectable': 'true' } }, this.canvas);
		this.element.style.setProperty('--ash-sheet-row', rowHeight + 'px');
		this.element.style.setProperty('--ash-sheet-gutter', gutter + 'px');
		this.scheduler = this._register(new AnimationFrameScheduler(document.defaultView!, () => this.render()));
		this._register(addDisposableListener(this.element, 'scroll', () => this.scheduler.schedule()));
		this._register(observeElementSize(this.element, () => this.scheduler.schedule()));
		this._register(toDisposable(() => {
			for (const column of this.columns.values()) column.store.dispose();
			for (const chart of this.charts.values()) chart.dispose();
		}));
	}

	get rowCount(): number { return Math.max(minRows, this.extraRows, this.source.rows.length); }
	get columnCount(): number { return Math.max(minColumns, this.extraColumns, this.source.columnCount); }

	readChart(range: SheetRange, type?: ChartType) {
		return chartData(this.calculation, range, type, this.source.sheet.formats);
	}

	newChart(range: SheetRange, type: ChartType): SheetChart {
		const { scrollTop, scrollLeft, clientWidth, clientHeight } = this.element;
		const room = clientWidth - gutter;
		const width = Math.max(chartSize.minWidth, Math.min(420, room - 32));
		const height = Math.max(chartSize.minHeight, Math.min(274, clientHeight - 126));
		const right = this.offset(range.right + 1);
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
				view = new SheetChartView(this.chartLayer, chart, this.changeChart, () => this.activeInput?.focus({ preventScroll: true }));
				this.charts.set(chart, view);
			}
			view.render(this.readChart(chart.range, chart.type), !!this.source.sheet.protected);
			width = Math.max(width, gutter + chart.x + chart.width + 12);
			height = Math.max(height, rowHeight + chart.y + chart.height + 76);
		}
		this.canvas.style.minWidth = width + 'px';
		this.canvas.style.minHeight = height + 'px';
	}

	hasNumbers(range: SheetRange): boolean {
		for (let row = range.top; row <= range.bottom && row < this.source.rows.length; row++) {
			for (let column = range.left; column <= range.right && column < this.source.columnCount; column++) {
				if (ruleNumber(this.calculation.display(row, column)) !== undefined) return true;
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
		this.element.setAttribute('aria-readonly', String(!!sheet.protected));
		this.element.classList.toggle('hide-gridlines', sheet.gridlines === false);
		if (reset || sheet.merges !== this.previousMerges || rows.length !== this.previousRows || columnCount !== this.previousColumns) {
			this.layout.reset();
		}
		this.previousRows = rows.length;
		this.previousColumns = columnCount;
		this.previousMerges = sheet.merges;
		this.occupied.clear();
		this.dropdowns.clear();
		this.widths.clear();
		for (const [key, width] of Object.entries(this.source.sheet.widths)) this.widths.set(Number(key), width);
		this.calculation = new SheetCalculation(rows, sheet.numberFormats);
		this.numbers = new SheetNumbers(this.source);
		if (sheet.charts?.length || this.charts.size) this.refreshCharts(sheet.charts);
		this.rules = sheet.conditionalFormats?.length ? new SheetRules(sheet.conditionalFormats, this.calculation, rows.length, columnCount) : undefined;
	}

	update(active: CellAddress, range: SheetRange, editing: boolean, reveal?: CellAddress, selectedLine?: keyof CellAddress): void {
		this.selectedLine = selectedLine;
		this.active = active;
		this.range = range;
		this.editing = editing;
		if (reveal) {
			this.extraRows = Math.max(this.extraRows, reveal.row + 1);
			this.extraColumns = Math.max(this.extraColumns, reveal.column + 1);
			this.size();
			const { clientWidth, clientHeight, scrollLeft, scrollTop } = this.element;
			const top = this.layout.offset(reveal.row);
			const left = this.offset(reveal.column);
			// Leave room for the floating actions when navigating into the last visible rows.
			const height = this.layout.height(reveal.row, this.source.merges.at(reveal.row, reveal.column)?.bottom);
			const bottom = top + height + rowHeight + Math.min(72, clientHeight / 3);
			const right = left + gutter + this.width(reveal.column);
			if (top < scrollTop) this.element.scrollTop = top;
			else if (bottom > scrollTop + clientHeight) this.element.scrollTop = Math.min(top, bottom - clientHeight);
			if (left < scrollLeft) this.element.scrollLeft = left;
			else if (right > scrollLeft + clientWidth) this.element.scrollLeft = right - clientWidth;
		}
		this.render();
	}

	private width(index: number): number { return this.widths.get(index) ?? columnWidth.default; }
	private offset(index: number): number {
		let x = index * columnWidth.default;
		for (const [column, width] of this.widths) if (column < index) x += width - columnWidth.default;
		return x;
	}
	private size(): void {
		this.layout.resize(this.rowCount);
		this.canvas.style.width = (gutter + this.offset(this.columnCount)) + 'px';
		this.canvas.style.height = (this.layout.offset(this.rowCount) + rowHeight + 76) + 'px';
		this.element.setAttribute('aria-rowcount', String(this.rowCount + 1));
		this.element.setAttribute('aria-colcount', String(this.columnCount + 1));
	}

	get activeInput(): HTMLTextAreaElement | undefined {
		return this.rows.get(this.active.row)?.inputs.get(this.active.column);
	}

	private addColumn(index: number): void {
		const store = new DisposableStore();
		const label = h(this.document, 'div', {
			className: 'ash-sheet-column', dataset: { sheetColumn: String(index) },
			attributes: { role: 'columnheader', tabindex: -1, 'aria-haspopup': 'menu', 'aria-colindex': index + 2 },
		}, getColumnName(index));
		this.header.append(label);
		const sash = store.add(new Sash(this.header, {
			getVerticalSashLeft: () => gutter + this.offset(index + 1),
			getVerticalSashHeight: () => rowHeight,
		}, { orientation: Orientation.VERTICAL }));
		sash.element.setAttribute('aria-label', localize({ bundle: 'ash.artifacts', key: 'columnWidth' }, 'Column {0} width', getColumnName(index)));
		let start = 0;
		store.add(sash.onDidStart(() => start = this.width(index)));
		store.add(sash.onDidChange(event => {
			this.widths.set(index, Math.max(columnWidth.min, Math.min(columnWidth.max, start + event.currentX - event.startX)));
			this.scheduler.schedule();
		}));
		store.add(sash.onDidEnd(() => {
			if (this.width(index) !== start) this.resize(index, this.width(index));
		}));
		store.add(sash.onDidReset(() => {
			if (this.width(index) !== columnWidth.default) this.resize(index, columnWidth.default);
		}));
		this.columns.set(index, { label, sash, store });
	}

	private makeRow(index: number): GridRow {
		const label = h(this.document, 'div', {
			className: 'ash-sheet-number', dataset: { sheetRow: String(index) },
			attributes: { role: 'rowheader', tabindex: -1, 'aria-haspopup': 'menu', 'aria-colindex': 1 },
		}, String(index + 1));
		const element = h(this.document, 'div', {
			className: 'ash-sheet-row',
			attributes: { role: 'row', 'aria-rowindex': index + 2 },
		}, label);
		this.canvas.append(element);
		const row = { label, element, inputs: new Map<number, HTMLTextAreaElement>() };
		this.rows.set(index, row);
		return row;
	}

	private makeCell(row: GridRow, address: CellAddress): HTMLTextAreaElement {
		const name = cellName(address);
		const input = h(this.document, 'textarea', {
			attributes: { rows: 1, 'aria-label': localize({ bundle: 'ash.artifacts', key: 'cell' }, 'Cell {0}', name), spellcheck: 'false', autocomplete: 'off' },
			dataset: { row: String(address.row), column: String(address.column) },
		});
		row.element.append(h(this.document, 'div', { className: 'ash-sheet-cell', attributes: { role: 'gridcell', 'aria-colindex': address.column + 2 } }, input));
		row.inputs.set(address.column, input);
		return input;
	}

	render(): void {
		this.size();
		const readOnly = !!this.source.sheet.protected;
		const { scrollLeft, scrollTop, clientWidth, clientHeight } = this.element;
		let first = 0, last = this.columnCount;
		while (first + 1 < last) {
			const middle = Math.floor((first + last) / 2);
			if (this.offset(middle) <= scrollLeft) first = middle;
			else last = middle;
		}
		const end = Math.min(this.rowCount, this.layout.indexAt(scrollTop + clientHeight) + 2);
		const start = Math.max(0, this.layout.indexAt(scrollTop) - 1);
		const columns: number[] = [];
		for (let i = first; i < this.columnCount && this.offset(i) <= scrollLeft + clientWidth + columnWidth.default; i++) columns.push(i);
		for (const [index, { label, sash, store }] of this.columns) {
			if (!columns.includes(index) && this.document.activeElement !== sash.element) {
				store.dispose();
				label.remove();
				this.columns.delete(index);
			}
		}
		const { top, left, bottom, right } = this.range;
		for (const index of columns) {
			if (!this.columns.has(index)) this.addColumn(index);
			const { label, sash } = this.columns.get(index)!;
			label.style.left = (gutter + this.offset(index)) + 'px';
			label.style.width = this.width(index) + 'px';
			label.classList.toggle('selected', this.selectedLine !== 'row' && index >= left && index <= right);
			label.setAttribute('aria-selected', String(this.selectedLine === 'column' && index === this.active.column));
			sash.state = readOnly ? SashState.Disabled : SashState.Enabled;
			sash.layout();
		}
		// A merged cell owns one input. Keep its anchor while any covered cell is visible.
		const visible = new Map<number, Set<number>>();
		const merges = this.source.merges;
		for (let r = start; r < end; r++) {
			const cells = new Set<number>();
			visible.set(r, cells);
			// Text may spill into the viewport from a non-empty cell on either side.
			const occupied = this.occupiedColumns(r);
			const before = occupied[findFirstIdxMonotonousOrArrLen(occupied, c => c >= first) - 1];
			const after = occupied[findFirstIdxMonotonousOrArrLen(occupied, c => c > columns[columns.length - 1])];
			if (before !== undefined && !merges.at(r, before)) cells.add(before);
			for (const c of columns) {
				const merge = merges.at(r, c);
				if (!merge) cells.add(c);
				else {
					let anchors = visible.get(merge.top);
					if (!anchors) visible.set(merge.top, anchors = new Set<number>());
					anchors.add(merge.left);
				}
			}
			if (after !== undefined && !merges.at(r, after)) cells.add(after);
		}
		for (const [index, row] of this.rows) {
			if (!visible.has(index) && !row.element.contains(this.document.activeElement)) {
				row.element.remove();
				this.rows.delete(index);
			}
		}
		const measured: { row: number; bottom: number; column: number; text: HTMLElement; }[] = [];
		const labels: OverflowText[] = [];
		const gaps: [OverflowText, OverflowText][] = [];
		for (const [r, cells] of visible) {
			const row = this.rows.get(r) ?? this.makeRow(r);
			const selectedRow = r >= top && r <= bottom;
			const lists = this.dropdowns.get(r);
			row.label.classList.toggle('selected', this.selectedLine !== 'column' && selectedRow);
			row.label.setAttribute('aria-selected', String(this.selectedLine === 'row' && r === this.active.row));
			for (const [index, input] of row.inputs) {
				if (!cells.has(index) && (input !== this.document.activeElement || merges.at(r, index))) {
					input.parentElement!.remove();
					row.inputs.delete(index);
				}
			}
			let previous: OverflowText | undefined;
			for (const c of cells) {
				const input = row.inputs.get(c) ?? this.makeCell(row, { row: r, column: c });
				const cell = input.parentElement!;
				const active = this.active.row === r && this.active.column === c;
				const editing = active && this.editing;
				const key = cellName({ row: r, column: c });
				const flags = this.source.sheet.formats[key] ?? 0;
				const colors = this.source.sheet.colors?.[key];
				const conditional = this.rules?.style(r, c);
				const fill = conditional?.fill ?? colors?.fill;
				cell.style.setProperty('--ash-sheet-auto-ink', fill ? automaticInk(fill) : '');
				cell.style.color = colors?.text ?? '';
				cell.style.backgroundColor = fill ?? '';
				const bar = conditional?.bar;
				cell.style.backgroundImage = bar && bar.to > bar.from
					? `linear-gradient(to right, transparent ${bar.from}%, ${bar.color}55 ${bar.from}% ${bar.to}%, transparent ${bar.to}%)` : '';
				const dropdown = lists?.get(c);
				const spec = this.source.sheet.numberFormats?.[key];
				const base = editing || dropdown ? this.source.rows[r]?.[c] ?? '' : this.calculation.display(r, c, !spec && !!(flags & CellFormat.Percent));
				const formatted = !editing && !dropdown && spec ? this.numbers.display(base, spec) : undefined;
				const value = formatted ?? base;
				if (input.value !== value) input.value = value;
				if (input.readOnly !== readOnly) input.readOnly = readOnly;
				input.tabIndex = active ? 0 : -1;
				const merge = merges.at(r, c);
				cell.classList.toggle('merged', !!merge);
				let borders = flags & CellFormat.Borders;
				let farKey = key;
				if (merge) {
					// The far sides of a merged cell belong to the opposite corner, not the anchor.
					farKey = cellName({ row: merge.bottom, column: merge.right });
					const last = this.source.sheet.formats[farKey] ?? 0;
					borders = (flags & (CellFormat.BorderTop | CellFormat.BorderLeft)) | (last & (CellFormat.BorderRight | CellFormat.BorderBottom));
					cell.style.left = (gutter + this.offset(c)) + 'px';
					cell.style.width = (this.offset(merge.right + 1) - this.offset(c)) + 'px';
					cell.setAttribute('aria-rowspan', String(merge.bottom - r + 1));
					cell.setAttribute('aria-colspan', String(merge.right - c + 1));
				} else {
					cell.style.left = (gutter + this.offset(c)) + 'px';
					cell.style.width = this.width(c) + 'px';
					cell.style.removeProperty('--ash-sheet-row');
					cell.removeAttribute('aria-rowspan');
					cell.removeAttribute('aria-colspan');
				}
				const styles = this.source.sheet.borderStyles;
				renderBorders(cell, borders, styles?.[key], styles?.[farKey]);
				const selected = (selectedRow || this.selectedLine === 'column') && (this.selectedLine === 'row' || c >= left && c <= right);
				cell.setAttribute('aria-selected', String(selected));
				cell.classList.toggle('in-range', selected && !active);
				cell.classList.toggle('active', active);
				if (!readOnly && active && !editing && !this.selectedLine && top === bottom && left === right) {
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
					else this.layout.measure(r, merge?.bottom ?? r, c, rowHeight);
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
				else this.layout.measure(r, lastRow, c, rowHeight);
			}
		}
		// Batch measurements after all text and column widths have been written.
		for (const { row, bottom, column, text } of measured) {
			this.layout.measure(row, bottom, column, text.offsetHeight + 6);
		}
		limitOverflow(labels, gaps);
		const anchor = this.layout.indexAt(scrollTop);
		const anchorTop = this.layout.offset(anchor);
		if (this.layout.reflow()) {
			this.size();
			this.element.scrollTop = scrollTop + this.layout.offset(anchor) - anchorTop;
			this.scheduler.schedule();
		}
		for (const [r, cells] of visible) {
			const row = this.rows.get(r)!;
			row.element.style.top = (rowHeight + this.layout.offset(r)) + 'px';
			row.element.style.setProperty('--ash-sheet-row', this.layout.height(r) + 'px');
			for (const c of cells) {
				const merge = merges.at(r, c);
				if (merge) row.inputs.get(c)!.parentElement!.style.setProperty('--ash-sheet-row', this.layout.height(r, merge.bottom) + 'px');
			}
		}
	}

	private occupiedColumns(row: number): number[] {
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
			// A blank dropdown also blocks text spilling from its neighbour.
			for (const list of this.source.sheet.dropdowns ?? []) {
				const { top, bottom, left, right } = list.range;
				if (row < top || row > bottom || row === top && list.header) continue;
				let cells = this.dropdowns.get(row);
				if (!cells) this.dropdowns.set(row, cells = new Map());
				for (let column = left; column <= right; column++) {
					cells.set(column, list);
					if (!values?.[column] && !this.source.merges.at(row, column)) occupied.push(column);
				}
			}
			if (this.dropdowns.has(row)) occupied.sort((a, b) => a - b);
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
		appendIcon(Lxicon.chevronDownCompact, strip.lastElementChild as HTMLElement);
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
		if (text.textContent !== content) text.textContent = content;
		text.style.justifySelf = align === 'right' ? 'end' : align === 'center' ? 'center' : 'start';
		return text;
	}

	private overflowText(text: HTMLElement, row: number, column: number, align: string): OverflowText {
		const occupied = this.occupiedColumns(row);
		const index = findFirstIdxMonotonousOrArrLen(occupied, c => c >= column);
		const center = align === 'center';
		return {
			text, center, width: this.width(column) - 1,
			left: center || align === 'right' ? this.offset(column) - this.offset((occupied[index - 1] ?? -1) + 1) : 0,
			right: align === 'right' ? 0 : this.offset(occupied[index + 1] ?? this.columnCount) - this.offset(column + 1),
		};
	}
}
