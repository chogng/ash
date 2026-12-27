import type { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { rowHeight, type Worksheet } from '../common/worksheet.js';

/** Only tall cells need measurements. A merged cell contributes any extra height to its last row. */
export class SheetRowLayout {
	private readonly tall = new Map<number, Map<number, { top: number; height: number; }>>();
	private heights: Worksheet['heights'];
	private preview?: { index: number; height: number | undefined; };
	private manualRows: number[] = [];
	private dirty = false;

	constructor(private readonly list: WorkbenchList<number>) { }

	get minimumCount(): number { return (this.manualRows.at(-1) ?? -1) + 1; }

	setHeights(heights: Worksheet['heights']): void {
		if (this.heights === heights && !this.preview) return;
		this.preview = undefined;
		this.heights = heights;
		// Object.keys returns the worksheet's integer row indexes in ascending order.
		this.manualRows = heights ? Object.keys(heights).map(Number) : [];
		this.dirty = true;
	}

	/** A drag previews one row without mutating the workbook or taking an undo snapshot. */
	previewHeight(index: number, height: number | undefined): boolean {
		const original = this.heights?.[index];
		if (height === undefined && original === undefined) return false;
		// Ending a drag at the starting size must leave an automatic row automatic.
		this.preview = height === (original ?? this.automaticHeight(index)) ? undefined : { index, height };
		this.dirty = true;
		return true;
	}

	manualHeight(index: number): number | undefined {
		return this.preview?.index === index ? this.preview.height : this.heights?.[index];
	}

	rowSize(index: number): number {
		return this.manualHeight(index) ?? this.automaticHeight(index);
	}

	private automaticHeight(index: number): number {
		let size = rowHeight.default;
		const cells = this.tall.get(index);
		if (cells) {
			for (const { top, height } of cells.values()) {
				size = Math.max(size, height - (this.offset(index) - this.offset(top)));
			}
		}
		return size;
	}

	reset(): void {
		if (this.tall.size) {
			this.tall.clear();
			this.dirty = true;
		}
	}

	resize(count: number): void {
		const current = this.list.items.length;
		if (current === count) return;
		if (current < count) this.list.splice(current, 0, Array.from({ length: count - current }, (_, index) => current + index));
		else this.list.splice(count, current - count);
		if (this.tall.size || this.manualRows.length || this.preview) this.dirty = true;
	}

	measure(top: number, bottom: number, column: number, height: number): void {
		let row = this.tall.get(bottom);
		// A preceding row in the same merge can later shrink below its automatic height.
		if (height <= rowHeight.default + rowHeight.min * (bottom - top)) {
			if (row?.delete(column)) {
				if (!row.size) this.tall.delete(bottom);
				this.dirty = true;
			}
			return;
		}
		if (!row) this.tall.set(bottom, row = new Map());
		const previous = row.get(column);
		if (previous?.height === height && previous.top === top) return;
		row.set(column, { top, height });
		this.dirty = true;
	}

	reflow(): boolean {
		if (!this.dirty) return false;
		this.dirty = false;
		// Walk the sparse overrides once instead of probing the workbook for every blank row.
		let next = 0;
		const preview = this.preview?.index;
		this.list.remeasureRows(index => {
			if (index === this.manualRows[next]) next++;
			else if (index !== preview) return this.tall.size ? this.automaticHeight(index) : rowHeight.default;
			return this.rowSize(index);
		});
		return true;
	}

	offset(index: number): number { return this.list.getElementTop(index); }
	height(top: number, bottom = top): number { return this.offset(bottom + 1) - this.offset(top); }
}
