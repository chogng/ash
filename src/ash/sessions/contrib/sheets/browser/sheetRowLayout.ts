import { RangeMap } from '../../../../base/browser/ui/list/rangeMap.js';

export const rowHeight = 28;

/** Only tall cells need measurements. A merged cell contributes any extra height to its last row. */
export class SheetRowLayout {
	private readonly positions = new RangeMap();
	private readonly tall = new Map<number, Map<number, { top: number; height: number; }>>();
	private dirty = false;

	reset(): void {
		if (this.tall.size) {
			this.tall.clear();
			this.dirty = true;
		}
	}

	resize(count: number): void {
		const current = this.positions.count;
		if (current < count) this.positions.splice(current, 0, Array(count - current).fill({ size: rowHeight }));
		if (current > count) this.positions.splice(count, current - count);
	}

	measure(top: number, bottom: number, column: number, height: number): void {
		let row = this.tall.get(bottom);
		if (height <= rowHeight * (bottom - top + 1)) {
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
		this.positions.remeasure(index => {
			let size = rowHeight;
			const cells = this.tall.get(index);
			if (cells) {
				for (const { top, height } of cells.values()) {
					size = Math.max(size, height - (this.offset(index) - this.offset(top)));
				}
			}
			return size;
		});
		return true;
	}

	indexAt(position: number): number { return this.positions.indexAt(position); }
	offset(index: number): number {
		return index === this.positions.count ? this.positions.size : this.positions.positionAt(index);
	}
	height(top: number, bottom = top): number { return this.offset(bottom + 1) - this.offset(top); }
}
