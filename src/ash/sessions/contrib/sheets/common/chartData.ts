import { ruleNumber } from '../../table/common/conditionalFormats.js';
import type { ChartType } from '../../table/common/sheetCharts.js';
import type { SheetRange } from '../../table/common/sheetRanges.js';
import { CellFormat, cellName, getColumnName } from '../../table/common/worksheet.js';
import type { SheetCalculation } from './sheetFormula.js';

/** Expand only a single occupied cell. An explicit selection always wins. */
export function chartRange(rows: readonly (readonly string[])[], range: SheetRange): SheetRange {
	let { top, left, bottom, right } = range;
	if (top !== bottom || left !== right || !rows[top]?.[left]) return range;
	const occupied = (r: number) => rows[r]?.slice(left, right + 1).some(Boolean);
	do {
		while (left && rows[top][left - 1]) left--;
		while (rows[top][right + 1]) right++;
		while (top && occupied(top - 1)) top--;
		while (occupied(bottom + 1)) bottom++;
		const adjacent = (c: number) => {
			for (let i = top; i <= bottom; i++) if (rows[i][c]) return true;
			return false;
		};
		while (left && adjacent(left - 1)) left--;
		while (adjacent(right + 1)) right++;
	} while (occupied(top - 1) || occupied(bottom + 1));
	return { top, left, bottom, right };
}

export interface ChartSeries {
	readonly name: string;
	readonly percent?: boolean;
	readonly values: (number | undefined)[];
}

export interface ChartData {
	readonly type: ChartType;
	readonly labels: string[];
	readonly series: ChartSeries[];
	readonly rows: string[][];
}

export type ChartError = 'numeric' | 'positive' | 'dates' | 'groups' | 'large';

function day(text: string): number | undefined {
	if (!/^\d{4}-\d{2}-\d{2}$/u.test(text)) return undefined;
	const time = Date.parse(text);
	return Number.isFinite(time) && new Date(time).toISOString().startsWith(text) ? time / 86400000 : undefined;
}

/** Only the range and presentation are persisted. All values come from this sheet revision. */
export function chartData(calculation: SheetCalculation, range: SheetRange, requested?: ChartType, formats: Readonly<Record<string, number>> = {}): ChartData | ChartError {
	const { top, left, bottom, right } = range;
	const width = right - left + 1;
	// Keep repeated SVG updates bounded while the spreadsheet is being edited.
	if ((bottom - top + 1) * width > 4096) return 'large';
	const rows: string[][] = [];
	for (let r = top; r <= bottom; r++) {
		const row = Array.from({ length: width }, (_, i) => {
			const c = left + i;
			const raw = calculation.display(r, c).trim();
			const percent = raw && formats[cellName({ row: r, column: c })] & CellFormat.Percent;
			return percent && !raw.endsWith('%') && ruleNumber(raw) !== undefined ? calculation.display(r, c, true) : raw;
		});
		if (row.some(Boolean)) rows.push(row);
	}
	if (!rows.length) return requested === 'timeline' ? 'dates' : requested === 'board' ? 'groups' : 'numeric';
	const numeric = (v: string) => ruleNumber(v) !== undefined;
	const dates = (row: string[]) => width >= 3 && day(row[1]) !== undefined && day(row[2]) !== undefined;
	const hasNumbers = rows.some(row => row.some(numeric));
	const type = requested ?? (rows.some(dates) ? 'timeline' : !hasNumbers && width >= 2 ? 'board'
		: rows.length > 12 || rows.some(row => day(row[0]) !== undefined) ? 'line' : 'bar');
	const first = rows[0];
	const header = rows.length > 1 && (type === 'board' ? /^(status|stage|state|owner|状态|阶段|进度|负责人)$/iu.test(first[1])
		: type === 'timeline' ? !dates(first) && !first.slice(1, 3).some(numeric)
			: !first.some(numeric) && hasNumbers) ? rows.shift() : undefined;
	const categories = width > 1 && (type === 'timeline' || type === 'board' || rows.some(row => row[0] && !numeric(row[0]))
		|| /^(year|month|day|date|time|年份?|月份?|日期|时间)$/iu.test(header?.[0] ?? ''));
	const labels = rows.map((row, i) => categories && row[0] ? row[0] : String(i + 1));
	const series: ChartSeries[] = [];
	if (type === 'board') {
		if (!rows.every(row => row[0] && row[1])) return 'groups';
		if (new Set(rows.map(row => row[1])).size > 20) return 'large';
	} else if (type === 'timeline') {
		const convert = dates(rows[0]) ? day : ruleNumber;
		if (width < 3) return 'dates';
		for (const c of [1, 2]) series.push({ name: header?.[c] || getColumnName(left + c), values: rows.map(row => convert(row[c])) });
		for (let i = 0; i < rows.length; i++) {
			const start = series[0].values[i], end = series[1].values[i];
			if (start === undefined || end === undefined || end < start) return 'dates';
		}
	} else {
		for (let c = categories ? 1 : 0; c < width; c++) {
			const values = rows.map(row => ruleNumber(row[c]));
			if (!values.some(value => value !== undefined)) continue;
			const percent = rows.every((row, i) => values[i] === undefined || row[c].endsWith('%'));
			series.push({ name: header?.[c] || getColumnName(left + c), values, ...(percent && { percent }) });
		}
		if (!series.length) return 'numeric';
		if (type === 'pie' || type === 'funnel' || type === 'waterfall' || type === 'progress') {
			series.length = 1;
			const values = series[0].values;
			if (type !== 'waterfall' && (values.some(v => v !== undefined && v < 0) || !values.some(v => v && v > 0))) return 'positive';
		}
		if (series.length > 24) return 'large';
	}
	return { type, labels, rows, series };
}
