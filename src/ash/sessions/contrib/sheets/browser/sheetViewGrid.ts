import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { selectionText, type CellAddress } from '../common/sheetCells.js';
import type { SheetCalculation } from '../common/sheetFormula.js';
import type { SheetRange } from '../common/sheetRanges.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { SheetGrid } from './sheetGrid.js';

/** Separate selection and listeners keep visible offsets out of every editing command. */
export class SheetViewGrid extends Disposable {
	private readonly grid: SheetGrid;
	private start: CellAddress = { row: 0, column: 0 };
	private end = this.start;
	private readonly all: SheetRange;

	constructor(parent: HTMLElement, source: WorkbookModel, config: IConfigurationService, private readonly order: readonly number[],
		label: string, calculation: SheetCalculation, private readonly inspect: (cell: CellAddress) => void) {
		super();
		this.all = { top: 0, left: 0, bottom: order.length - 1, right: source.columnCount - 1 };
		this.grid = this._register(new SheetGrid(parent.ownerDocument, source, config, { order, calculation }));
		const { element } = this.grid;
		element.classList.add('ash-sheet-view-grid');
		element.setAttribute('aria-label', label);
		parent.prepend(element);
		this._register(toDisposable(() => element.remove()));
		this.grid.refresh(true);
		this.select(this.start);
		let dragging = false;
		const address = (target: HTMLElement) => ({ row: Number(target.dataset.row), column: Number(target.dataset.column) });
		this._register(addDisposableListener(element, 'pointerdown', event => {
			if (event.button !== 0) return;
			const target = event.target as HTMLElement;
			const { sheetColumn, sheetRow, row } = target.dataset;
			if (row === undefined && sheetColumn === undefined && sheetRow === undefined) return;
			event.preventDefault();
			dragging = row !== undefined;
			if (dragging) this.select(address(target), event.shiftKey);
			else {
				this.start = { row: Number(sheetRow ?? 0), column: Number(sheetColumn ?? 0) };
				this.select({ row: Number(sheetRow ?? this.all.bottom), column: Number(sheetColumn ?? this.all.right) }, true, false);
			}
		}));
		this._register(addDisposableListener(element, 'pointerover', event => {
			const target = event.target as HTMLElement;
			if (dragging && event.buttons === 1 && target.dataset.row !== undefined) this.select(address(target), true);
		}));
		this._register(addDisposableListener(parent.ownerDocument, 'pointerup', () => dragging = false));
		this._register(addDisposableListener(parent.ownerDocument, 'pointercancel', () => dragging = false));
		this._register(addDisposableListener(element, 'keydown', event => {
			if (event.isComposing || event.altKey) return;
			let { row, column } = event.shiftKey ? this.end : this.start;
			const primary = event.metaKey || event.ctrlKey;
			if (primary && event.key.toLowerCase() === 'a') {
				stopEvent(event);
				this.start = { row: 0, column: 0 };
				this.select({ row: this.all.bottom, column: this.all.right }, true, false);
				return;
			}
			switch (event.key) {
				case 'ArrowLeft': column = primary ? 0 : column - 1; break;
				case 'ArrowRight': column = primary ? this.all.right : column + 1; break;
				case 'ArrowUp': row = primary ? 0 : row - 1; break;
				case 'ArrowDown': row = primary ? this.all.bottom : row + 1; break;
				case 'Enter': row += event.shiftKey ? -1 : 1; break;
				default: return;
			}
			stopEvent(event);
			this.select({ row: Math.max(0, Math.min(row, this.all.bottom)), column: Math.max(0, Math.min(column, this.all.right)) },
				event.shiftKey && event.key !== 'Enter');
		}));
		this._register(addDisposableListener(element, 'copy', event => {
			if (!event.clipboardData) return;
			event.preventDefault();
			event.clipboardData.setData('text/plain', this.text(this.range));
		}));
	}

	private get range(): SheetRange {
		return {
			top: Math.min(this.start.row, this.end.row), bottom: Math.max(this.start.row, this.end.row),
			left: Math.min(this.start.column, this.end.column), right: Math.max(this.start.column, this.end.column),
		};
	}

	private select(end: CellAddress, extend = false, reveal = true): void {
		if (!extend) this.start = end;
		this.end = end;
		this.grid.update(this.start, this.range, false, reveal ? end : undefined);
		this.inspect({ row: this.order[this.start.row], column: this.start.column });
		this.focus();
	}

	focus(): void { this.grid.activeInput?.focus({ preventScroll: true }); }

	text(range = this.all): string {
		return selectionText(range, (row, column) => this.grid.displayCell({ row: this.order[row], column }));
	}
}
