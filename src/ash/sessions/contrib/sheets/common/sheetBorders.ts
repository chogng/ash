import type { SheetMerges, SheetRange } from '../../table/common/sheetRanges.js';
import { borderFlags, borderSides, CellFormat, cellName, type BorderSide, type BorderStroke, type Worksheet } from '../../table/common/worksheet.js';

export type BorderMode = 'all' | 'outer' | 'inner' | 'horizontal' | 'vertical' | BorderSide | 'clear';

/** A line is available if at least one pair of distinct cells meets along it. */
export function innerBorders(merges: SheetMerges, range: SheetRange): { horizontal: boolean; vertical: boolean; } {
	let horizontal = false, vertical = false;
	for (let column = range.left; range.top < range.bottom && column <= range.right;) {
		const cell = merges.at(range.top, column);
		if (!cell || cell.bottom < range.bottom) { horizontal = true; break; }
		column = cell.right + 1;
	}
	for (let row = range.top; range.left < range.right && row <= range.bottom;) {
		const cell = merges.at(row, range.left);
		if (!cell || cell.right < range.right) { vertical = true; break; }
		row = cell.bottom + 1;
	}
	return { horizontal, vertical };
}

const horizontal = CellFormat.BorderTop | CellFormat.BorderBottom;
const vertical = CellFormat.BorderLeft | CellFormat.BorderRight;
const outerEdges = {
	all: CellFormat.Borders, outer: CellFormat.Borders, inner: 0, horizontal: 0, vertical: 0,
	...borderFlags, clear: 0,
};

function perimeter(range: SheetRange, row: number, column: number): number {
	return (row === range.top ? CellFormat.BorderTop : 0) | (row === range.bottom ? CellFormat.BorderBottom : 0)
		| (column === range.left ? CellFormat.BorderLeft : 0) | (column === range.right ? CellFormat.BorderRight : 0);
}

type BorderState = Pick<Worksheet, 'formats' | 'borderStyles'>;

/** Keep individual edges on the physical cells so they follow row edits and survive unmerging. */
export function withBorders(sheet: BorderState, merges: SheetMerges, range: SheetRange, mode: BorderMode, stroke: BorderStroke = { line: 'thin' }): BorderState {
	const { top, right, bottom, left } = range;
	const { formats, borderStyles } = sheet;
	const style = mode === 'clear' || stroke.line === 'thin' && !stroke.color ? undefined : stroke;
	const outer = outerEdges[mode];
	const inner = mode === 'all' || mode === 'inner' ? CellFormat.Borders
		: mode === 'horizontal' ? horizontal : mode === 'vertical' ? vertical : 0;
	let result = formats;
	let styles = borderStyles;
	const update = (row: number, column: number, edges: number, adjoining = false) => {
		if (!edges) return;
		const key = cellName({ row, column });
		const previous = formats[key] ?? 0;
		if (adjoining && !(previous & edges)) return;
		const value = mode === 'clear' ? previous & ~edges : previous | edges;
		if (value !== previous) {
			if (result === formats) result = { ...formats };
			if (value) result[key] = value;
			else delete result[key];
		}
		const current = borderStyles?.[key];
		if (!style && !current) return;
		const next = { ...current };
		let changed = false;
		for (const side of borderSides) {
			if (!(edges & borderFlags[side])) continue;
			const prior = current?.[side];
			if (prior?.line === style?.line && prior?.color === style?.color) continue;
			changed = true;
			if (style) next[side] = style;
			else delete next[side];
		}
		if (changed) {
			if (!styles || styles === borderStyles) styles = { ...borderStyles };
			if (Object.keys(next).length) styles[key] = next;
			else delete styles[key];
		}
	};
	for (let row = top; row <= bottom; row++) {
		for (let column = left; column <= right; column++) {
			if (mode === 'clear') {
				update(row, column, CellFormat.Borders);
				continue;
			}
			const merge = merges.at(row, column);
			const visible = merge ? perimeter(merge, row, column) : CellFormat.Borders;
			const outside = perimeter(range, row, column);
			update(row, column, visible & ((outside & outer) | (~outside & inner)));
		}
	}
	// Keep an existing opposite edge in sync without creating formats outside the selection.
	const shared = mode === 'clear' ? CellFormat.Borders : outer;
	if (shared & vertical) {
		for (let row = top; row <= bottom; row++) {
			if (left > 0 && shared & CellFormat.BorderLeft) update(row, left - 1, CellFormat.BorderRight, true);
			if (shared & CellFormat.BorderRight) update(row, right + 1, CellFormat.BorderLeft, true);
		}
	}
	if (shared & horizontal) {
		for (let column = left; column <= right; column++) {
			if (top > 0 && shared & CellFormat.BorderTop) update(top - 1, column, CellFormat.BorderBottom, true);
			if (shared & CellFormat.BorderBottom) update(bottom + 1, column, CellFormat.BorderTop, true);
		}
	}
	return result === formats && styles === borderStyles ? sheet : { formats: result, borderStyles: styles };
}
