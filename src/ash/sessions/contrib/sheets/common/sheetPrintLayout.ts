import { parseAddress } from './sheetCells.js';
import type { SheetValues } from './sheetFormula.js';
import { columnWidth, rowHeight, type Worksheet } from './worksheet.js';

// A4 in CSS pixels at 96 dpi, with half-inch margins.
const shortEdge = 794;
const longEdge = 1123;
const margin = 48;

interface Span { start: number; end: number; }
interface Band extends Span { first: number; limit: number; }

function offsets(count: number, size: (index: number) => number): number[] {
	const result = [0];
	for (let i = 0; i < count; i++) result.push(result[i] + size(i));
	return result;
}

/** Break at cell edges, keeping every merge and floating chart on one page. */
function bands(edges: number[], spans: Span[], available: number): Band[] {
	const extent = edges[edges.length - 1];
	const extra = new Set<number>();
	for (const { start, end } of spans) {
		if (start > extent) extra.add(start);
		if (end > extent) extra.add(end);
	}
	const stops = [...edges, ...Array.from(extra).sort((a, b) => a - b)];
	spans.sort((a, b) => a.start - b.start);
	const result: Band[] = [];
	let first = 0, last = 0, next = 0, blockedUntil = 0;
	function finish() {
		result.push({ start: stops[first], end: stops[last], first, limit: Math.min(last, edges.length - 1) });
		first = last;
	}
	for (let i = 1; i < stops.length; i++) {
		const edge = stops[i];
		while (next < spans.length && spans[next].start < edge) blockedUntil = Math.max(blockedUntil, spans[next++].end);
		if (edge < blockedUntil) continue;
		if (edge - stops[first] > available && last > first) finish();
		last = i;
	}
	finish();
	return result;
}

function usedRange(sheet: Worksheet, values: SheetValues) {
	let rows = 0, columns = 0;
	function include(row: number, column: number) {
		rows = Math.max(rows, row + 1);
		columns = Math.max(columns, column + 1);
	}
	for (let row = 0, length = values.rowCount; row < length; row++) {
		const cells = sheet.rows[row];
		let last = (cells?.length ?? 0) - 1;
		while (last >= 0 && !cells[last]) last--;
		if (last >= 0) include(row, last);
		const spill = values.spilledColumns(row);
		if (spill) for (const column of spill) include(row, column);
	}
	for (const records of [sheet.formats, sheet.colors, sheet.borderStyles]) {
		for (const key of Object.keys(records ?? {})) {
			const at = parseAddress(key);
			if (at) include(at.row, at.column);
		}
	}
	for (const merge of sheet.merges ?? []) include(merge.bottom, merge.right);
	return { rows, columns };
}

/** A filtered grid shows its ordered records without floating objects or merged ranges. */
export function sheetPrintLayout(sheet: Worksheet, values: SheetValues, autoHeights: ReadonlyMap<number, number>, order?: readonly number[]) {
	const { rows, columns } = order ? { rows: order.length, columns: sheet.rows[0].length } : usedRange(sheet, values);
	const merges = order ? [] : sheet.merges ?? [];
	const charts = order ? [] : sheet.charts ?? [];
	const x = offsets(columns, c => sheet.widths[c] ?? columnWidth.default);
	const y = offsets(rows, index => {
		const row = order?.[index] ?? index;
		return sheet.heights?.[row] ?? autoHeights.get(row) ?? rowHeight.default;
	});
	const horizontal = merges.map(m => ({ start: x[m.left], end: x[m.right + 1] }));
	const vertical = merges.map(m => ({ start: y[m.top], end: y[m.bottom + 1] }));
	let width = x[columns];
	for (const chart of charts) {
		horizontal.push({ start: chart.x, end: chart.x + chart.width });
		vertical.push({ start: chart.y, end: chart.y + chart.height });
		width = Math.max(width, chart.x + chart.width);
	}
	const landscape = width > shortEdge - 2 * margin;
	const paperWidth = landscape ? longEdge : shortEdge;
	const paperHeight = landscape ? shortEdge : longEdge;
	const innerWidth = paperWidth - 2 * margin;
	const innerHeight = paperHeight - 2 * margin;
	// Keep wide sheets legible by continuing on the next page after a modest reduction.
	const scale = Math.min(1, Math.max(0.75, innerWidth / Math.max(1, width)));
	const across = bands(x, horizontal, Math.ceil(innerWidth / scale));
	const down = bands(y, vertical, Math.ceil(innerHeight / scale));
	return {
		x, y, margin, paperWidth, paperHeight, charts, count: across.length * down.length,
		page(index: number) {
			const cols = across[index % across.length];
			const rows = down[Math.floor(index / across.length)];
			const zoom = Math.min(scale, innerWidth / Math.max(1, cols.end - cols.start), innerHeight / Math.max(1, rows.end - rows.start));
			return { cols, rows, zoom };
		},
	};
}
