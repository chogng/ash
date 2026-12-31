import './sheetPrintPreview.css';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ArtifactPreview } from '../../artifact/browser/artifactPreview.js';
import { cellName, parseAddress } from '../common/sheetCells.js';
import { chartData } from '../common/sheetCharts.js';
import { SheetRules } from '../common/sheetConditions.js';
import { CellFormat, cellFontSize, defaultFontSize } from '../common/sheetFormats.js';
import { sheetPrintLayout } from '../common/sheetPrintLayout.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { columnWidth, rowHeight } from '../common/worksheet.js';
import { styleSheetCell } from './sheetCellStyle.js';
import { plotChart } from './sheetChartPlot.js';
import { chartErrors, chartLabels } from './sheetLabels.js';

export const printPreviewLabel = localize({ bundle: 'ash.artifacts', key: 'sheetPrintPreview' }, 'Print preview');
export const closePrintPreviewLabel = localize({ bundle: 'ash.artifacts', key: 'sheetClosePrintPreview' }, 'Close print preview');

interface SheetPrintSource {
	readonly book: WorkbookModel;
	readonly order?: readonly number[];
}

/** Measure wrapped and oversized text even when the cell was never mounted in the virtual grid. */
function measureRows(host: HTMLElement, { book, order }: SheetPrintSource): Map<number, number> {
	const { sheet, calculation, numbers, merges } = book;
	const heights = new Map<number, number>();
	const visible = order && new Set(order);
	const pending: { top: number; bottom: number; text: HTMLElement; }[] = [];
	const measure = () => {
		for (const { top, bottom, text } of pending) {
			let height = text.scrollHeight + 6;
			for (let i = top; i < bottom; i++) height -= sheet.heights?.[i] ?? heights.get(i) ?? rowHeight.default;
			if (height > (heights.get(bottom) ?? rowHeight.default)) heights.set(bottom, height);
		}
		host.replaceChildren();
		pending.length = 0;
	};
	for (const [key, flags] of Object.entries(sheet.formats)) {
		if (!(flags & CellFormat.Wrap) && cellFontSize(flags) <= defaultFontSize) continue;
		const address = parseAddress(key);
		if (!address) continue;
		const { row, column } = address;
		if (visible && !visible.has(row)) continue;
		const merge = order ? undefined : merges.at(row, column);
		const bottom = merge?.bottom ?? row;
		if (sheet.heights?.[bottom] !== undefined || merges.covered(row, column)) continue;
		const { value, align } = numbers.cell(sheet, calculation, row, column, key);
		const text = h(host.ownerDocument, 'span', { className: 'ash-sheet-text' }, value);
		const cell = h(host.ownerDocument, 'div', { className: 'ash-sheet-cell' }, text);
		styleSheetCell(cell, sheet, key, flags, align, merge, undefined);
		let width = 0;
		for (let c = column; c <= (merge?.right ?? column); c++) width += sheet.widths[c] ?? columnWidth.default;
		cell.style.width = width + 'px';
		host.append(cell);
		pending.push({ top: row, bottom, text });
		if (pending.length === 128) measure();
	}
	measure();
	return heights;
}

function renderPage(body: HTMLElement, { book, order }: SheetPrintSource, layout: ReturnType<typeof sheetPrintLayout>, index: number, rules?: SheetRules): void {
	const doc = body.ownerDocument;
	const { sheet, calculation, numbers, merges } = book;
	const { cols, rows, zoom } = layout.page(index);
	const { x, y } = layout;
	const table = h(doc, 'div', { attributes: { role: 'table', 'aria-label': sheet.name } });
	if (rows.limit > rows.first && cols.limit > cols.first) {
		table.style.width = x[cols.limit] - cols.start + 'px';
		table.style.height = y[rows.limit] - rows.start + 'px';
	} else table.hidden = true;
	for (let row = rows.first; row < rows.limit; row++) {
		const sourceRow = order?.[row] ?? row;
		const line = h(doc, 'div', { attributes: { role: 'row' } });
		for (let column = cols.first; column < cols.limit; column++) {
			const merge = order ? undefined : merges.at(row, column);
			if (merge && row !== merge.top) { column = merge.right; continue; }
			const key = cellName({ row: sourceRow, column });
			const literal = order && merges.covered(sourceRow, column) ? '' : undefined;
			const { value, flags, align } = numbers.cell(sheet, calculation, sourceRow, column, key, literal);
			const label = flags & CellFormat.Wrap ? value : value.replace(/\r?\n/gu, ' ');
			const text = h(doc, 'span', { className: 'ash-sheet-text' }, label);
			const cell = h(doc, 'div', { className: 'ash-sheet-cell', attributes: { role: 'cell' } }, text);
			styleSheetCell(cell, sheet, key, flags, align, merge, rules?.style(sourceRow, column));
			cell.style.left = x[column] - cols.start + 'px';
			cell.style.top = y[row] - rows.start + 'px';
			cell.style.width = x[(merge?.right ?? column) + 1] - x[column] + 'px';
			cell.style.height = y[(merge?.bottom ?? row) + 1] - y[row] + 'px';
			if (merge) {
				cell.setAttribute('aria-rowspan', String(merge.bottom - row + 1));
				cell.setAttribute('aria-colspan', String(merge.right - column + 1));
				column = merge.right;
			}
			line.append(cell);
		}
		table.append(line);
	}
	body.replaceChildren(table);
	body.style.transform = 'scale(' + zoom + ')';
	for (const chart of layout.charts) {
		if (chart.x < cols.start || chart.x >= cols.end || chart.y < rows.start || chart.y >= rows.end) continue;
		const data = chartData(calculation, chart.range, chart.type, sheet.formats);
		const figure = h(doc, 'div', { className: 'ash-sheet-print-chart' },
			h(doc, 'strong', chart.title || chartLabels[chart.type]),
			typeof data === 'string' ? h(doc, 'span', chartErrors[data]) : plotChart(doc, data, chart.width - 34, chart.height - 56));
		figure.style.left = chart.x - cols.start + 'px';
		figure.style.top = chart.y - rows.start + 'px';
		figure.style.width = chart.width + 'px';
		figure.style.height = chart.height + 'px';
		body.append(figure);
	}
}

export class SheetPrintPreview extends ArtifactPreview<SheetPrintSource> {
	private readonly controls = this._register(new DisposableStore());

	constructor(doc: Document, focusEditor: () => void) {
		const host = h(doc, 'section', {
			className: 'ash-sheet-print-preview',
			attributes: { role: 'region', 'aria-label': printPreviewLabel, tabindex: '0' },
		});
		super(host, {
			render: source => this.renderPages(source),
			clear: () => {
				this.controls.clear();
				host.replaceChildren();
			},
			focusEditor,
		});
	}

	private renderPages(source: SheetPrintSource): void {
		const { book, order } = source;
		const host = this.domNode;
		const doc = host.ownerDocument;
		const { sheet, calculation } = book;
		const layout = sheetPrintLayout(sheet, calculation, measureRows(host, source), order);
		const rules = sheet.conditionalFormats?.length ? new SheetRules(sheet.conditionalFormats, calculation, book.rows.length, book.columnCount) : undefined;
		const header = h(doc, 'div', { className: 'ash-sheet-print-controls' });
		const name = h(doc, 'strong', { attributes: { title: sheet.name } }, sheet.name);
		const status = h(doc, 'span', { attributes: { role: 'status' } });
		const paper = h(doc, 'div', { className: 'ash-sheet-print-paper' });
		paper.style.width = layout.paperWidth + 'px';
		paper.style.height = layout.paperHeight + 'px';
		paper.style.padding = layout.margin + 'px';
		const body = h(doc, 'div', { className: 'ash-sheet-print-body' });
		if (sheet.gridlines === false) body.classList.add('hide-gridlines');
		paper.append(body);
		host.append(header, paper);

		let page = -1;
		const show = (index: number) => {
			if (index < 0 || index >= layout.count || index === page) return;
			page = index;
			renderPage(body, source, layout, index, rules);
			status.textContent = localize({ bundle: 'ash.artifacts', key: 'sheetPrintPage' }, 'A4 · Page {0} of {1}', index + 1, layout.count);
			host.scrollTop = host.scrollLeft = 0;
			if ((index === 0 && previous.hasFocus()) || (index === layout.count - 1 && next.hasFocus())) this.focus();
			previous.enabled = index > 0;
			next.enabled = index + 1 < layout.count;
		};
		const button = (label: string, icon: typeof Lxicon.arrowLeft, onClick: () => void) => this.controls.add(new Button(header, {
			...defaultButtonStyles, size: 'small', iconOnly: true, label, title: label, icon, onClick,
		}));
		header.append(name);
		const previous = button(localize({ bundle: 'ash.artifacts', key: 'sheetPrintPrevious' }, 'Previous page'), Lxicon.arrowLeft, () => show(page - 1));
		header.append(status);
		const next = button(localize({ bundle: 'ash.artifacts', key: 'sheetPrintNext' }, 'Next page'), Lxicon.arrowRight, () => show(page + 1));
		let actualSize = false;
		const fit = () => {
			const width = (host.clientWidth - 32) / layout.paperWidth;
			const height = (host.clientHeight - header.offsetHeight - 32) / layout.paperHeight;
			paper.style.zoom = String(actualSize ? 1 : Math.max(0.1, Math.min(1, width, height)));
		};
		const fitPage = localize({ bundle: 'ash.artifacts', key: 'sheetPrintFit' }, 'Fit page');
		const actual = localize({ bundle: 'ash.artifacts', key: 'sheetPrintActual' }, 'Actual size');
		const zoom = this.controls.add(new Button(header, {
			...defaultButtonStyles, size: 'small', presentation: 'quiet', label: '100%', title: actual,
			onClick: () => {
				actualSize = !actualSize;
				zoom.label = actualSize ? fitPage : '100%';
				zoom.setTitle(actualSize ? fitPage : actual);
				host.scrollTop = host.scrollLeft = 0;
				fit();
			},
		}));
		button(closePrintPreviewLabel, Lxicon.close, () => this.close());
		this.controls.add(addDisposableListener(host, 'keydown', event => {
			if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
			const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
			if (!delta) return;
			stopEvent(event);
			show(page + delta);
		}));
		this.controls.add(observeElementSize(host, fit));
		show(0);
		fit();
	}
}
