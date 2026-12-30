import { WorkbookModel } from '../common/workbookModel.js';
import { IArtifactDraftService, mismatchedEdit } from '../../artifact/common/artifactDraftService.js';
import { localize } from '../../../../nls.js';
import { chartLabels, describeRule, describeNumberFormat, describeCellFormat } from './sheetLabels.js';
import { rangeLabel } from '../common/sheetRanges.js';
import { CellFormat } from '../common/sheetFormats.js';
import { getColumnName, isTableRows as isSheetRows, maxTableCells as maxSheetCells, csvExport } from '../../../common/delimitedText.js';
import { invalidWorksheetEdit, isWorkbook, type WorkbookContent, worksheetEdits } from '../common/worksheet.js';
import type { ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';
import { sheetShareSource } from './sheetShare.js';
import { registerStoredDraft } from '../../artifact/browser/artifactDraftCatalog.js';
import { draftVersions, resolveDraftForEdit, versionRows } from '../../artifact/browser/artifactDraftService.js';
import { WorkbookJournal } from '../common/workbookJournal.js';
import type { SheetLineChange } from '../common/sheetLinks.js';

declare module '../../artifact/common/artifactDraftService.js' {
	interface ArtifactDraftModels { readonly sheet: WorkbookModel; }
}

function isWorkbookContent(value: unknown): value is WorkbookContent {
	return isSheetRows(value) || isWorkbook(value);
}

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
	share: sheetShareSource,
	initialContent(content) {
		if (content.type !== 'blank' && (content.type !== 'sheet' || !content.rows.some(row => row.some(cell => cell.trim())))) throw new Error('Expected a nonempty worksheet.');
		const rows = content.type === 'blank' ? [['']] : content.rows;
		if (!isSheetRows(rows) || rows.length * rows[0].length > maxSheetCells) throw invalidWorksheetEdit();
		return rows.map(row => [...row]);
	},
	async withContent(accessor, context, run) {
		const { book, check, save } = await resolveDraftForEdit(accessor.get(IArtifactDraftService), 'sheet', context);
		const snapshot = () => ({ content: JSON.stringify(book.rows), version: JSON.stringify([book.activeSheet, book.sheet.name, book.version.get()]) });
		return run({
			...snapshot(), format: 'sheet-rows-json',
			readOnly: book.sheet.protected,
			commit: async edit => {
				check();
				if (edit.type !== 'editBoundSheet') throw mismatchedEdit();
				if (book.sheet.protected) throw new Error(localize({ bundle: 'ash.artifacts', key: 'sheetReadOnly' }, 'This sheet is protected. Unprotect it to edit cells.'));
				const changes: SheetLineChange[] = [];
				const sheet = worksheetEdits(book.sheet, edit.edits, changes);
				return save(() => book.replaceSheet(sheet, changes), snapshot);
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
