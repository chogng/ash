import { isRecord } from '../../../../base/common/types.js';
import { cellName, isMultiCell, validSheetRange, type SheetRange } from './sheetRanges.js';
import { parseDisplayNumber } from './sheetCells.js';
import { CellFormat } from './sheetFormats.js';
import { getColumnName } from '../../../common/delimitedText.js';
import type { SheetCalculation } from './sheetFormula.js';

export const chartTypes = [
	'bar', 'line', 'horizontal', 'stacked', 'normalized', 'area', 'pie', 'timeline',
	'board', 'kpi', 'funnel', 'progress', 'waterfall', 'heatmap', 'sparklines',
] as const;
export type ChartType = typeof chartTypes[number];

export const chartSize = { minWidth: 280, minHeight: 196, maxWidth: 1600, maxHeight: 1200 };

/** Coordinates are relative to the sheet body, excluding the frozen headers. */
export interface SheetChart {
	readonly type: ChartType;
	readonly range: SheetRange;
	readonly title: string;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export function validChart(value: unknown, limit: number): value is SheetChart {
	if (!isRecord(value) || !chartTypes.some(type => type === value.type) || !validSheetRange(value.range, limit)) return false;
	const { title, x, y, width, height } = value;
	return typeof title === 'string' && title.length <= 200 &&
		typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= limit * 800 &&
		typeof y === 'number' && Number.isInteger(y) && y >= 0 && y <= limit * 800 &&
		typeof width === 'number' && Number.isInteger(width) && width >= chartSize.minWidth && width <= chartSize.maxWidth &&
		typeof height === 'number' && Number.isInteger(height) && height >= chartSize.minHeight && height <= chartSize.maxHeight;
}

/** Expand only a single occupied cell. An explicit selection always wins. */
export function chartRange(rows: readonly (readonly string[])[], range: SheetRange): SheetRange {
	let { top, left, bottom, right } = range;
	if (isMultiCell(range) || !rows[top]?.[left]) return range;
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
			return percent && !raw.endsWith('%') && parseDisplayNumber(raw) !== undefined ? calculation.display(r, c, true) : raw;
		});
		if (row.some(Boolean)) rows.push(row);
	}
	if (!rows.length) return requested === 'timeline' ? 'dates' : requested === 'board' ? 'groups' : 'numeric';
	const numeric = (v: string) => parseDisplayNumber(v) !== undefined;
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
		const convert = dates(rows[0]) ? day : parseDisplayNumber;
		if (width < 3) return 'dates';
		for (const c of [1, 2]) series.push({ name: header?.[c] || getColumnName(left + c), values: rows.map(row => convert(row[c])) });
		for (let i = 0; i < rows.length; i++) {
			const start = series[0].values[i], end = series[1].values[i];
			if (start === undefined || end === undefined || end < start) return 'dates';
		}
	} else {
		for (let c = categories ? 1 : 0; c < width; c++) {
			const values = rows.map(row => parseDisplayNumber(row[c]));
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
