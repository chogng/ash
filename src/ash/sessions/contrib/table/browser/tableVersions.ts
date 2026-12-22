import type { ArtifactTableModel } from '../common/artifactTableModel.js';
import type { IArtifactTableService } from '../common/artifactTableService.js';
import { localize } from '../../../../nls.js';
import { chartLabels } from './chartLabels.js';
import { describeRule, rangeLabel } from './ruleLabels.js';
import { describeCellFormat } from './cellFormats.js';
import { describeNumberFormat } from './numberLabels.js';
import { CellFormat, getColumnName, isTableRows, isWorkbook, type TableContent } from '../common/worksheet.js';
import { invalidVersion, versionConflict, type ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';

export function tableVersions(tables: IArtifactTableService, table: ArtifactTableModel): ArtifactVersionTarget {
	function parse(content: string): TableContent {
		const value: unknown = JSON.parse(content);
		if (isTableRows(value) || table.kind === 'sheet' && isWorkbook(value)) return value;
		throw invalidVersion();
	}
	const lines = (rows: string[][]) => rows.map(row => row.map(cell => JSON.stringify(cell)).join('  |  '));
	return {
		resource: tables.resource(table),
		lines(content) {
			const value = parse(content);
			if (Array.isArray(value)) return lines(value);
			const settings = [value.locale, value.timeZone].filter((entry): entry is string => !!entry);
			return settings.concat(value.sheets.flatMap(sheet => [
				'[' + sheet.name + ']', ...lines(sheet.rows),
				...(sheet.gridlines === false ? [localize({ bundle: 'ash.artifacts', key: 'gridlinesHidden' }, 'Gridlines hidden')] : []),
				...(sheet.conditionalFormats ?? []).map(describeRule),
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
				...Array.from(new Set([...Object.keys(sheet.formats), ...Object.keys(sheet.colors ?? {}), ...Object.keys(sheet.numberFormats ?? {})]), key => {
					const number = sheet.numberFormats?.[key];
					const flags = (sheet.formats[key] ?? 0) & (number ? ~CellFormat.Percent : CellFormat.All);
					const styles = describeCellFormat(flags, sheet.colors?.[key], sheet.borderStyles?.[key]);
					return [key, ...styles, ...(number ? [describeNumberFormat(number)] : [])].join(' · ');
				}),
			]));
		},
		capture() {
			const version = table.version.get();
			const check = () => {
				if (tables.drafts.get().get(table.id) !== table || version !== table.version.get()) throw versionConflict();
			};
			return {
				content: JSON.stringify(table.content), check, save: () => tables.save(table),
				async restore(content) {
					const value = parse(content);
					check();
					table.restore(value);
					await tables.save(table);
				},
			};
		},
	};
}
