import { h } from '../../../../base/browser/dom.js';
import { draftShareSource } from '../../artifact/browser/artifactDraftCatalog.js';
import { sharePage } from '../../share/browser/sharePage.js';
import { chartData } from '../common/chartData.js';
import { SheetCalculation, isNumeric } from '../common/sheetFormula.js';
import { SheetNumbers } from '../common/sheetNumbers.js';
import { SheetMerges } from '../common/sheetRanges.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { CellFormat, cellName, getColumnName } from '../common/worksheet.js';
import { chartErrors } from './sheetChartDialog.js';
import { chartLabels } from './chartLabels.js';
import { plotChart } from './sheetChartPlot.js';

export function renderWorkbook(book: WorkbookModel, title: string, doc: Document) {
	const body = h(doc, 'div');
	const tabs = h(doc, 'nav');
	const sheets = book.sheets.filter(sheet => !sheet.hidden);
	if (sheets.length > 1) body.append(tabs);
	const numbers = new SheetNumbers(book);
	for (const [index, sheet] of sheets.entries()) {
		const id = 'sheet-' + (index + 1);
		tabs.append(h(doc, 'a', { attributes: { href: '#' + id } }, sheet.name));
		const section = h(doc, 'section', { attributes: { id } }, h(doc, 'h2', {}, sheet.name));
		const values = SheetCalculation.forSheet(sheet);
		const merges = new SheetMerges(sheet.merges, values.columnCount);
		const table = h(doc, 'table');
		const head = table.createTHead().insertRow();
		head.append(h(doc, 'th'));
		for (let c = 0; c < values.columnCount; c++) head.append(h(doc, 'th', { attributes: { scope: 'col' } }, getColumnName(c)));
		const rows = table.createTBody();
		for (let r = 0; r < values.rowCount; r++) {
			const row = rows.insertRow();
			row.append(h(doc, 'th', { attributes: { scope: 'row' } }, String(r + 1)));
			for (let c = 0; c < values.columnCount; c++) {
				if (merges.covered(r, c)) continue;
				const cell = row.insertCell();
				const merge = merges.at(r, c);
				if (merge) {
					cell.rowSpan = merge.bottom - r + 1;
					cell.colSpan = merge.right - c + 1;
				}
				const key = cellName({ row: r, column: c });
				const flags = sheet.formats[key] ?? 0;
				const spec = sheet.numberFormats?.[key];
				const base = values.display(r, c, !spec && !!(flags & CellFormat.Percent));
				const text = spec ? numbers.display(base, spec) ?? base : base;
				const href = sheet.links?.[key];
				if (href) cell.append(h(doc, 'a', { attributes: { href, rel: 'noopener noreferrer' } }, text));
				else cell.textContent = text;
				if (flags & CellFormat.Bold) cell.style.fontWeight = 'bold';
				if (flags & CellFormat.Italic) cell.style.fontStyle = 'italic';
				if (flags & CellFormat.Center) cell.style.textAlign = 'center';
				else if (flags & CellFormat.Right || !(flags & CellFormat.Left) && isNumeric(base)) cell.style.textAlign = 'right';
				const colors = sheet.colors?.[key];
				if (colors?.text) cell.style.color = colors.text;
				if (colors?.fill) cell.style.backgroundColor = colors.fill;
			}
		}
		section.append(h(doc, 'div', { className: 'grid' }, table));
		for (const chart of sheet.charts ?? []) {
			const data = chartData(values, chart.range, chart.type, sheet.formats);
			section.append(h(doc, 'h3', {}, chart.title || chartLabels[chart.type]),
				typeof data === 'string' ? h(doc, 'p', {}, chartErrors[data]) : plotChart(doc, data, chart.width, chart.height));
		}
		body.append(section);
	}
	return [sharePage(title, body, `nav{display:flex;flex-wrap:wrap;gap:16px}section{margin:28px 0;overflow:auto}
h2{font-size:19px}.grid{max-height:78vh;overflow:auto}th{position:sticky;top:0;text-align:center;font-weight:500}tbody th{left:0;top:auto}thead th{z-index:1}
td{min-width:90px;max-width:500px}tr:hover td{background:#f7fbff}`)];
}

export const sheetShareSource = draftShareSource(renderWorkbook);
