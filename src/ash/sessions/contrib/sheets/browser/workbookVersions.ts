import type { WorkbookModel } from '../common/workbookModel.js';
import type { IArtifactDraftService } from '../../artifact/common/artifactDraftService.js';
import { localize } from '../../../../nls.js';
import { chartLabels } from './chartLabels.js';
import { describeRule, rangeLabel } from './ruleLabels.js';
import { describeCellFormat } from './cellFormats.js';
import { describeNumberFormat } from './numberLabels.js';
import { CellFormat, getColumnName, isSheetRows, isWorkbook, type WorkbookContent } from '../common/worksheet.js';
import { invalidVersion, versionConflict, type ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';

export function workbookVersions(sheets: IArtifactDraftService, book: WorkbookModel): ArtifactVersionTarget {
	function parse(content: string): WorkbookContent {
		const value: unknown = JSON.parse(content);
		if (isSheetRows(value) || isWorkbook(value)) return value;
		throw invalidVersion();
	}
	const lines = (rows: string[][]) => rows.map(row => row.map(cell => JSON.stringify(cell)).join('  |  '));
	return {
		resource: sheets.resource(book),
		lines(content) {
			const value = parse(content);
			if (Array.isArray(value)) return lines(value);
			const settings = [value.locale, value.timeZone].filter((entry): entry is string => !!entry);
			return settings.concat(value.sheets.flatMap(sheet => [
				'[' + sheet.name + ']', ...lines(sheet.rows),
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
		},
		capture() {
			const version = book.version.get();
			const check = () => {
				if (sheets.forKind('sheet').drafts.get().get(book.id) !== book || version !== book.version.get()) throw versionConflict();
			};
			return {
				content: JSON.stringify(book.content), check, save: () => sheets.save(book),
				async restore(content) {
					const value = parse(content);
					check();
					book.restore(value);
					await sheets.save(book);
				},
			};
		},
	};
}
