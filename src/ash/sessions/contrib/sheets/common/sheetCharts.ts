import { isRecord } from '../../../../base/common/types.js';
import { validSheetRange, type SheetRange } from './sheetRanges.js';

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
