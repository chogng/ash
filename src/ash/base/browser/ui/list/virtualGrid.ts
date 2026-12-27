import { findFirstIdxMonotonousOrArrLen } from '../../../common/arraysFind.js';
import type { IRangeMap } from './rangeMap.js';

/** Geometry is shared with the owner of row measurements (e.g. ListView). */
export type GridRows = Pick<IRangeMap, 'count' | 'indexAt' | 'positionAt' | 'size'>;

export interface GridViewport {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

/** Zero-based, half-open bounds. */
export interface GridRange {
	readonly start: number;
	readonly end: number;
}

export interface GridWindow {
	readonly rows: GridRange;
	readonly columns: GridRange;
}

interface GridOverscan {
	readonly rows?: number;
	readonly columns?: number;
	readonly trailingWidth?: number;
}

function visibleRange(axis: Pick<GridRows, 'count' | 'indexAt'>, offset: number, length: number, buffer: number): GridRange {
	if (!axis.count || length <= 0) return { start: 0, end: 0 };
	return {
		start: Math.max(0, axis.indexAt(Math.max(0, offset)) - buffer),
		end: Math.min(axis.count, axis.indexAt(Math.max(0, offset + length)) + 1 + buffer),
	};
}

/** Read-only, ordered measurements. The owner can change them between layouts. */
export interface IGridColumnLayout {
	readonly columnCount: number;
	columnWidth(column: number): number;
	columnOffset(column: number): number;
	/** Optional fast path for layouts with uniform spacing. */
	readonly uniformStride?: number;
}

/** Stores only deviations from the default width, even for very large sheets. */
export class GridColumnLayout implements IGridColumnLayout {
	private readonly widths = new Map<number, number>();
	private adjustments?: { column: number; delta: number; }[];
	private defaultWidth = 0;
	private gap = 0;
	private count = 0;

	get columnCount(): number { return this.count; }
	get uniformStride(): number | undefined { return this.widths.size ? undefined : this.defaultWidth + this.gap; }

	setColumns(count: number, width: number, gap = 0): void {
		if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(width) || width < 0 || !Number.isFinite(gap) || gap < 0) {
			throw new RangeError('Invalid grid column geometry');
		}
		if (this.defaultWidth !== width) this.adjustments = undefined;
		this.count = count;
		this.defaultWidth = width;
		this.gap = gap;
	}

	/** A responsive grid fits an integral number of evenly sized columns. */
	fitColumns(width: number, minimumWidth: number, gap: number): void {
		if (!Number.isFinite(minimumWidth) || minimumWidth <= 0) throw new RangeError('Grid column width must be positive');
		const count = Math.max(1, Math.floor((width + gap) / (minimumWidth + gap)));
		this.setColumns(count, (width + gap) / count - gap, gap);
		this.clearWidths();
	}

	clearWidths(): void {
		this.widths.clear();
		this.adjustments = undefined;
	}

	setColumnWidth(column: number, width: number): void {
		if (!Number.isSafeInteger(column) || column < 0 || !Number.isFinite(width) || width <= 0) throw new RangeError('Invalid grid column width');
		this.adjustments = undefined;
		if (width === this.defaultWidth) this.widths.delete(column);
		else this.widths.set(column, width);
	}

	columnWidth(column: number): number { return this.widths.get(column) ?? this.defaultWidth; }

	columnOffset(index: number): number {
		const x = index * (this.defaultWidth + this.gap);
		if (!this.widths.size) return x;
		// Cache cumulative changes only at resized columns. Scrolling can then
		// look up cell bounds without scanning all custom widths for every cell.
		if (!this.adjustments) {
			let delta = 0;
			this.adjustments = [...this.widths].sort(([a], [b]) => a - b).map(([column, width]) => {
				delta += width - this.defaultWidth;
				return { column, delta };
			});
		}
		const i = findFirstIdxMonotonousOrArrLen(this.adjustments, item => item.column >= index);
		return x + (this.adjustments[i - 1]?.delta ?? 0);
	}
}

/** Calculates render windows and scroll targets without owning either axis. */
export class VirtualGrid {
	constructor(readonly columns: IGridColumnLayout) { }

	get width(): number {
		const last = this.columns.columnCount - 1;
		return last < 0 ? 0 : this.columns.columnOffset(last) + this.columns.columnWidth(last);
	}

	columnAt(position: number): number {
		const { columnCount, uniformStride } = this.columns;
		if (position < 0 || !columnCount) return -1;
		if (position >= this.width) return columnCount;
		if (uniformStride) return Math.floor(position / uniformStride);
		let first = 0, end = columnCount;
		while (first + 1 < end) {
			const middle = Math.floor((first + end) / 2);
			if (this.columns.columnOffset(middle) <= position) first = middle;
			else end = middle;
		}
		return first;
	}

	visibleColumns(left: number, width: number, overscan = 0): GridRange {
		return visibleRange({ count: this.columns.columnCount, indexAt: x => this.columnAt(x) }, left, width, overscan);
	}

	visible(rows: GridRows, viewport: GridViewport, overscan: GridOverscan = {}): GridWindow {
		if (viewport.width <= 0 || viewport.height <= 0) return { rows: { start: 0, end: 0 }, columns: { start: 0, end: 0 } };
		return {
			rows: visibleRange(rows, viewport.top, viewport.height, overscan.rows ?? 0),
			columns: this.visibleColumns(viewport.left, viewport.width + (overscan.trailingWidth ?? 0), overscan.columns),
		};
	}

	/** Map covered cells back to their owning cell, even when it starts outside the window. */
	cells(range: GridWindow, spanAt: (row: number, column: number) => { top: number; left: number; } | undefined): Map<number, Set<number>> {
		const visible = new Map<number, Set<number>>();
		const ensureRow = (row: number) => {
			let cells = visible.get(row);
			if (!cells) visible.set(row, cells = new Set());
			return cells;
		};
		for (let row = range.rows.start; row < range.rows.end; row++) {
			const cells = ensureRow(row);
			for (let column = range.columns.start; column < range.columns.end; column++) {
				const span = spanAt(row, column);
				if (span) ensureRow(span.top).add(span.left);
				else cells.add(column);
			}
		}
		return visible;
	}

	revealColumn(left: number, width: number, column: number, rightColumn = column): number {
		const right = this.columns.columnOffset(rightColumn) + this.columns.columnWidth(rightColumn);
		return Math.min(this.columns.columnOffset(column), Math.max(left, right - width));
	}

	/** Scroll the smallest distance that reveals the target. Exclude fixed headers from the viewport. */
	reveal(rows: GridRows, viewport: GridViewport, row: number, column: number, bottomRow = row, rightColumn = column): { top: number; left: number; } {
		const top = rows.positionAt(row);
		const bottom = bottomRow + 1 >= rows.count ? rows.size : rows.positionAt(bottomRow + 1);
		return {
			top: Math.min(top, Math.max(viewport.top, bottom - viewport.height)),
			left: this.revealColumn(viewport.left, viewport.width, column, rightColumn),
		};
	}
}
