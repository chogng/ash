import { loadSheetRuntime } from './sheetRuntime.js';
import { WeakCachedFunction } from '../../../../base/common/cache.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { readSheetPage } from '../common/sheetPage.js';
import { h } from '../../../../base/browser/dom.js';
import { draftShareSource, registerStoredDraft } from '../../artifact/browser/artifactDraftCatalog.js';
import { sharePage } from '../../share/browser/sharePage.js';
import { chartData } from '../common/sheetCharts.js';
import { SheetMerges, cellName, rangeLabel } from '../common/sheetCells.js';
import { WorkbookModel } from '../common/workbookModel.js';
import { resolveSheetLocation, sheetLocationLabel, validCellLink } from '../common/sheetLinks.js';
import { CellFormat } from '../common/sheetFormats.js';
import { getColumnName, isTableRows as isSheetRows, maxTableCells as maxSheetCells, csvExport } from '../../../common/delimitedText.js';
import { type Worksheet, invalidWorksheetEdit, isWorkbook, type WorkbookContent, worksheetEdits } from '../common/worksheet.js';
import { chartErrors, chartLabels, describeRule, describeNumberFormat, describeCellFormat } from './sheetLabels.js';
import { plotChart } from './sheetChartPlot.js';
import { IArtifactDraftService, mismatchedEdit } from '../../artifact/common/artifactDraftService.js';
import { localize } from '../../../../nls.js';
import type { ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';
import { draftVersions, resolveDraftForEdit, versionRows } from '../../artifact/browser/artifactDraftService.js';
import { WorkbookJournal } from '../common/workbookJournal.js';

declare module '../../artifact/common/artifactDraftService.js' {
	interface ArtifactDraftModels { readonly sheet: WorkbookModel; }
}

function isWorkbookContent(value: unknown): value is WorkbookContent {
	return isSheetRows(value) || isWorkbook(value);
}

// A reloaded model can reuse a version number. Bind continuations and
// edits to this live workbook, including changes that have not been saved.
const workbookIdentity = new WeakCachedFunction<WorkbookModel, string>(() => generateUuid());

export const sheetDraft = registerStoredDraft('sheet', {
	exportFormat: csvExport,
	restoreCommand: 'sessions.restore.artifactsSheets',
	editorId: 'sessions.editor.sheets', entryId: 'artifacts.sheets.sheet', paneClass: 'ash-sheets-editor-pane',
	read: (file, snapshot) => snapshot === undefined ? file.workbook ?? file.rows : WorkbookJournal.read(file.layout, snapshot),
	prepare: book => book.prepareSave(),
	create(id, content = [['']], revision, save, title, createdAt) {
		if (!(content instanceof WorkbookJournal) && !isWorkbookContent(content)) throw new TypeError('Invalid workbook');
		return new WorkbookModel(id, 'sheet', content, revision, save, title, createdAt);
	},
}, {
	share: draftShareSource(async (book, title, owner) => {
		await loadSheetRuntime();
		return renderWorkbook(book, title, owner);
	}),
	initialContent(content) {
		if (content.type !== 'blank' && (content.type !== 'sheet' || !content.rows.some(row => row.some(cell => cell.trim())))) throw new Error('Expected a nonempty worksheet.');
		const rows = content.type === 'blank' ? [['']] : content.rows;
		if (!isSheetRows(rows) || rows.length * rows[0].length > maxSheetCells) throw invalidWorksheetEdit();
		return rows.map(row => [...row]);
	},
	async withContent(accessor, context, run) {
		const { book, check, save, snapshot } = await resolveDraftForEdit(accessor.get(IArtifactDraftService), 'sheet', context,
			book => ({ version: JSON.stringify([workbookIdentity.get(book), book.activeSheet, book.version.get()]) }));
		return run({
			...snapshot, format: 'sheet-rows-json',
			readOnly: book.sheet.protected,
			sheetPage: (request, revision) => {
				check();
				return readSheetPage(book.sheet, request, revision);
			},
			commit: async edit => {
				check();
				if (edit.type !== 'editBoundSheet') throw mismatchedEdit();
				if (book.sheet.protected) throw new Error(localize({ bundle: 'ash.artifacts', key: 'sheetReadOnly' }, 'This sheet is protected. Unprotect it to edit cells.'));
				const plan = worksheetEdits(book.sheet, edit.edits);
				return save(() => book.applyEdits(plan));
			},
		});
	},
});

export function workbookVersions(sheets: IArtifactDraftService, book: WorkbookModel): ArtifactVersionTarget {
	return draftVersions(sheets, book, isWorkbookContent, value => {
		if (Array.isArray(value)) return versionRows(value);
		const settings = [value.locale, value.timeZone].filter((entry): entry is string => !!entry);
		return settings.concat(value.sheets.flatMap(sheet => [
			'[' + sheet.name + ']', ...versionRows(sheet.rows),
			...(sheet.dynamic ? [[localize({ bundle: 'ash.artifacts', key: 'dynamicSheet' }, 'Dynamic sheet'), sheet.dynamic.result,
			...Object.entries(sheet.dynamic.inputs).map(([key, value]) => key + '=' + value)].filter(Boolean).join(' · ')] : []),
			...(sheet.tabColor ? [localize({ bundle: 'ash.artifacts', key: 'sheetTabColor' }, 'Tab Color') + ' · ' + sheet.tabColor] : []),
			...(sheet.protected ? [localize({ bundle: 'ash.artifacts', key: 'sheetProtected' }, 'Protected sheet')] : []),
			...(sheet.protectedRanges ?? []).map(range => localize({ bundle: 'ash.artifacts', key: 'protectCells' }, 'Protect cells') + ' · ' + rangeLabel(range)),
			...Object.entries(sheet.links ?? {}).map(([key, url]) => [key, localize({ bundle: 'ash.artifacts', key: 'sheetLink' }, 'Link'), url].join(' · ')),
			...(sheet.frozen?.rows ? [localize({ bundle: 'ash.artifacts', key: 'freezeRows' }, 'Through row {0}', sheet.frozen.rows)] : []),
			...(sheet.frozen?.columns ? [localize({ bundle: 'ash.artifacts', key: 'freezeColumns' }, 'Through column {0}', getColumnName(sheet.frozen.columns - 1))] : []),
			...(sheet.hidden ? [localize({ bundle: 'ash.artifacts', key: 'sheetHidden' }, 'Hidden sheet')] : []),
			...(sheet.gridlines === false ? [localize({ bundle: 'ash.artifacts', key: 'gridlinesHidden' }, 'Gridlines hidden')] : []),
			...(sheet.conditionalFormats ?? []).map(describeRule),
			...(sheet.namedRanges ?? []).map(item => [localize({ bundle: 'ash.artifacts', key: 'namedRanges' }, 'Named ranges'), item.name, rangeLabel(item.range)].join(' · ')),
			...(sheet.dropdowns ?? []).map(list => [
				localize({ bundle: 'ash.artifacts', key: 'sheetDropdown' }, 'Dropdown'), rangeLabel(list.range),
				list.header && localize({ bundle: 'ash.artifacts', key: 'sheetDropdownHeader' }, 'Header row'),
				list.multiple && localize({ bundle: 'ash.artifacts', key: 'sheetDropdownMultiple' }, 'Multiple options'),
				...list.options.map(option => option.label + ' ' + option.color),
			].filter(Boolean).join(' · ')),
			...(sheet.charts ?? []).map(chart => [chartLabels[chart.type], chart.title, rangeLabel(chart.range),
			chart.x + ', ' + chart.y, chart.width + ' × ' + chart.height].filter(Boolean).join(' · ')),
			...(sheet.merges ?? []).map(({ left, top, right, bottom }) => localize({ bundle: 'ash.artifacts', key: 'merge' }, 'Merge')
				+ ' · ' + getColumnName(left) + (top + 1) + ':' + getColumnName(right) + (bottom + 1)),
			...Object.entries(sheet.widths).map(([index, width]) =>
				localize({ bundle: 'ash.artifacts', key: 'columnWidth' }, 'Column {0} width', getColumnName(Number(index))) + ' · ' + width + ' px'),
			...Object.entries(sheet.heights ?? {}).map(([index, height]) =>
				localize({ bundle: 'ash.artifacts', key: 'rowHeight' }, 'Row {0} height', Number(index) + 1) + ' · ' + height + ' px'),
			...Array.from(new Set([...Object.keys(sheet.formats), ...Object.keys(sheet.colors ?? {}), ...Object.keys(sheet.numberFormats ?? {})]), key => {
				const number = sheet.numberFormats?.[key];
				const flags = (sheet.formats[key] ?? 0) & (number ? ~CellFormat.Percent : CellFormat.All);
				const styles = describeCellFormat(flags, sheet.colors?.[key], sheet.borderStyles?.[key]);
				return [key, ...styles, ...(number ? [describeNumberFormat(number)] : [])].join(' · ');
			}),
		]));
	});
}

/** Build the complete public address space first, including backward and cross-sheet references. */
function publishedSheets(sheets: readonly Worksheet[]) {
	const pages = new Map(sheets.map((sheet, index) => [sheet, {
		id: 'sheet-' + (index + 1), merges: SheetMerges.forSheet(sheet), anchors: new Set<string>(),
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
	const { numbers } = book;
	const { pages, links } = publishedSheets(sheets);
	for (const [sheet, { id, merges, anchors }] of pages) {
		tabs.append(h(doc, 'a', { attributes: { href: '#' + id } }, sheet.name));
		const section = h(doc, 'section', { attributes: { id } }, h(doc, 'h2', {}, sheet.name));
		const values = book.calculationFor(sheet);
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
				const { flags, value: text, align } = numbers.cell(sheet, values, r, c, key);
				if (anchors.has(key)) cell.id = id + '-' + key;
				const link = links.get(sheet.links?.[key] ?? '');
				if (link) cell.append(h(doc, 'a', { attributes: { ...link, rel: 'noopener noreferrer' } }, text));
				else cell.textContent = text;
				if (flags & CellFormat.Bold) cell.style.fontWeight = 'bold';
				if (flags & CellFormat.Italic) cell.style.fontStyle = 'italic';
				if (align !== 'start') cell.style.textAlign = align;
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
