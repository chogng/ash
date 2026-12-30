import { h } from '../../../../base/browser/dom.js';
import { draftShareSource } from '../../artifact/browser/artifactDraftCatalog.js';
import { sharePage } from '../../share/browser/sharePage.js';
import { chartData } from '../common/sheetCharts.js';
import { SheetCalculation } from '../common/sheetFormula.js';
import { isNumeric } from '../common/sheetCells.js';
import { SheetNumbers } from '../common/sheetNumbers.js';
import { SheetMerges, cellName } from '../common/sheetRanges.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { resolveSheetLocation, sheetLocationLabel, validCellLink } from '../common/sheetLinks.js';
import { CellFormat } from '../common/sheetFormats.js';
import { getColumnName } from '../../../common/delimitedText.js';
import type { Worksheet } from '../common/worksheet.js';
import { chartErrors, chartLabels } from './sheetLabels.js';
import { plotChart } from './sheetChartPlot.js';

/** Build the complete public address space first, including backward and cross-sheet references. */
function publishedSheets(sheets: readonly Worksheet[]) {
	const pages = new Map(sheets.map((sheet, index) => [sheet, {
		id: 'sheet-' + (index + 1), merges: new SheetMerges(sheet.merges, sheet.rows[0].length), anchors: new Set<string>(),
	}]));
	const links = new Map<string, { href: string; title: string; }>();
	for (const sheet of sheets) {
		for (const link of Object.values(sheet.links ?? {})) {
			if (links.has(link) || !validCellLink(link)) continue;
			if (!link.startsWith('#')) {
				links.set(link, { href: link, title: link });
				continue;
			}
			const target = resolveSheetLocation(sheets, link);
			if (!target) continue;
			const page = pages.get(target.sheet)!;
			let href = '#' + page.id;
			if (target.range) {
				const { top, left } = page.merges.expand(target.range);
				if (top >= target.sheet.rows.length || left >= target.sheet.rows[0].length) continue;
				const address = cellName({ row: top, column: left });
				page.anchors.add(address);
				href += '-' + address;
			}
			links.set(link, { href, title: sheetLocationLabel(target) });
		}
	}
	return { pages, links };
}

export function renderWorkbook(book: WorkbookModel, title: string, doc: Document) {
	const body = h(doc, 'div');
	const tabs = h(doc, 'nav');
	const sheets = book.sheets.filter(sheet => !sheet.hidden);
	if (sheets.length > 1) body.append(tabs);
	const numbers = new SheetNumbers(book);
	const { pages, links } = publishedSheets(sheets);
	for (const [sheet, { id, merges, anchors }] of pages) {
		tabs.append(h(doc, 'a', { attributes: { href: '#' + id } }, sheet.name));
		const section = h(doc, 'section', { attributes: { id } }, h(doc, 'h2', {}, sheet.name));
		const values = SheetCalculation.forSheet(sheet);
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
				if (anchors.has(key)) cell.id = id + '-' + key;
				const link = links.get(sheet.links?.[key] ?? '');
				if (link) cell.append(h(doc, 'a', { attributes: { ...link, rel: 'noopener noreferrer' } }, text));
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
td{min-width:90px;max-width:500px;scroll-margin:52px 84px}td:target,section:target h2{outline:2px solid #2563eb;outline-offset:-2px}tr:hover td{background:#f7fbff}`)];
}

export const sheetShareSource = draftShareSource(renderWorkbook);
