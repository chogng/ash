import { addDisposableListener, getWindow, stopEvent } from '../../dom.js';
import { observeElementSize } from '../../observer.js';
import { AnimationFrameScheduler } from '../../scheduler.js';
import { Disposable, DisposableMap, type IDisposable } from '../../../common/lifecycle.js';
import { GridColumnLayout, GridVirtualizer } from '../../../common/virtualizer.js';
import { ListDragOverEffectPosition, type ListReorder } from './list.js';
import { ListView } from './listView.js';
import './list.css';
import './gridList.css';

export interface GridListLayout<T> {
	readonly minimumColumnWidth: number;
	/** Natural item height at this column width, excluding the gap between rows. */
	readonly getHeight: (item: T, width: number) => number;
}

export interface GridListCell<T> extends IDisposable {
	readonly element: HTMLElement;
	readonly focusTarget?: HTMLElement;
	update(item: T, index: number): void;
}

export interface GridListOptions<T> extends GridListLayout<T> {
	readonly getId: (item: T) => string;
	readonly reorder?: ListReorder;
	readonly createItem: (id: string) => GridListCell<T>;
	readonly ariaCurrent?: 'true' | 'page';
	readonly selectOnNavigate?: boolean;
	readonly onNavigate?: (item: T, index: number) => void;
}

interface GridAnchor {
	readonly id: string;
	readonly offset: number;
	readonly currentVisible: boolean;
}

/** A flat sequence of focusable items, virtualized one responsive row at a time. */
export class GridList<T> extends Disposable {
	private readonly view: ListView<number>;
	private readonly cells = this._register(new DisposableMap<string, GridListCell<T>>());
	private indexes = new Map<string, number>();
	private items: readonly T[] = [];
	private ids: string[] = [];
	private active: string | undefined;
	private readonly columnLayout = new GridColumnLayout();
	private readonly columns = new GridVirtualizer(this.columnLayout);
	private width = 0;
	private height = 0;
	private pendingFocus: string | undefined;
	private columnGap = 0;
	private rowGap = 0;

	constructor(private readonly container: HTMLElement, private readonly options: GridListOptions<T>) {
		super();
		this.columnLayout.fitColumns(0, options.minimumColumnWidth, 0);
		const { reorder } = options;
		this.view = this._register(new ListView<number>(container, {
			getHeight: start => this.rowHeight(start),
			reorder: reorder && {
				createDragPreview: handle => reorder.createDragPreview(handle),
				onReorder: (from, to, position, copy) => reorder.onReorder(from, to, position, copy),
				getDragHandle: index => {
					const cell = this.cells.get(this.ids[index]!);
					return cell?.focusTarget ?? cell?.element;
				},
				getCellInsertion: (row, event) => this.cellInsertion(row, event),
			},
			overscanRows: 2,
			scrollbarTabStop: false,
			accessibilityProvider: { getRole: () => 'presentation' },
			renderItem: (start, _index, row) => this.renderRow(start, row),
			onDidRemoveRow: row => {
				if (!row.contains(row.ownerDocument.activeElement)) return;
				// A smaller viewport can recycle the focused row before the new
				// columns are laid out. A wheel scroll should stay where it landed.
				if (this.view.renderHeight !== this.height) this.pendingFocus = this.focusedId();
				this.view.scrollElement.focus({ preventScroll: true });
			},
		}));
		this.view.domNode.classList.add('ash-grid-list');
		this.view.element.setAttribute('role', 'presentation');
		this._register(this.view.onDidRenderRows(() => {
			// Cells can move between physical rows during a reflow. Release them only
			// once all the new rows have been attached.
			for (const [id, cell] of this.cells) {
				if (!this.view.element.contains(cell.element)) this.cells.deleteAndDispose(id);
			}
			this.updateTabStop();
		}));
		this._register(addDisposableListener(this.view.scrollElement, 'keydown', event => this.navigate(event)));
		const layout = this._register(new AnimationFrameScheduler(getWindow(container), () => this.layout()));
		this._register(observeElementSize(this.view.domNode, () => layout.schedule()));
	}

	get columnCount(): number { return this.columnLayout.columnCount; }

	setItems(items: readonly T[]): void {
		const ids = items.map(this.options.getId);
		const indexes = new Map<string, number>();
		for (const [index, id] of ids.entries()) {
			if (indexes.has(id)) throw new TypeError(`Duplicate GridList item ID: ${id}`);
			indexes.set(id, index);
		}
		const anchor = this.anchor();
		this.indexes = indexes;
		this.items = items;
		this.ids = ids;
		this.measure();
		this.reflow(anchor);
	}

	layout(): void {
		const anchor = this.anchor();
		const { columnCount, columnGap, rowGap } = this;
		if (!this.measure()) return;
		// Between column breakpoints only the row geometry changes. Keep the
		// mounted controls, including focus, in the document.
		const sameRows = columnCount === this.columnCount && columnGap === this.columnGap && rowGap === this.rowGap;
		this.reflow(anchor, sameRows);
	}

	private measure(): boolean {
		const width = this.view.element.clientWidth;
		const height = this.view.domNode.clientHeight;
		const style = getWindow(this.container).getComputedStyle(this.container);
		const columnGap = parseFloat(style.columnGap) || 0;
		const rowGap = parseFloat(style.rowGap) || 0;
		if (this.width === width && this.height === height && this.columnGap === columnGap && this.rowGap === rowGap) return false;
		this.width = width;
		this.height = height;
		this.columnGap = columnGap;
		this.rowGap = rowGap;
		this.columnLayout.fitColumns(width, this.options.minimumColumnWidth, columnGap);
		return true;
	}

	private anchor(): GridAnchor | undefined {
		const row = this.view.indexAt(this.view.scrollTop);
		if (row < 0) return;
		const start = this.view.items[row]!;
		const active = this.active === undefined ? undefined : this.indexes.get(this.active);
		const bottom = this.view.scrollTop + this.height;
		const currentVisible = active === undefined || (active >= start && this.view.getElementTop(Math.floor(active / this.columnCount)) < bottom);
		return { id: this.ids[start]!, offset: this.view.scrollTop - this.view.getElementTop(row), currentVisible };
	}

	private reflow(anchor: GridAnchor | undefined, sameRows = false): void {
		const focused = this.container.ownerDocument.activeElement === this.view.scrollElement ? this.pendingFocus : this.focusedId();
		this.pendingFocus = undefined;
		if (!this.width) {
			this.view.items = [];
			return;
		}
		const index = anchor && this.indexes.get(anchor.id);
		const row = index === undefined ? 0 : Math.floor(index / this.columnCount);
		if (sameRows && anchor) {
			this.view.updateElementHeights({ index: row, offset: Math.min(anchor.offset, this.rowHeight(row * this.columnCount) - 1), left: 0 });
		} else {
			this.view.items = Array.from({ length: Math.ceil(this.items.length / this.columnCount) }, (_, i) => i * this.columnCount);
			if (anchor && index !== undefined) {
				this.view.scrollTop = this.view.getElementTop(row) + Math.min(anchor.offset, this.view.getElementHeight(row) - 1);
			}
		}
		if (focused !== undefined) this.focus(this.indexes.has(focused) ? focused : this.active);
		else if (!anchor || anchor.currentVisible) this.revealCurrent();
	}

	private rowHeight(start: number): number {
		let height = 0;
		for (let i = start; i < Math.min(start + this.columnCount, this.items.length); i++) {
			height = Math.max(height, this.options.getHeight(this.items[i]!, this.columnLayout.columnWidth(i - start)));
		}
		return Math.ceil(height) + this.rowGap;
	}

	private cellInsertion(row: number, event: MouseEvent) {
		const start = this.view.items[row];
		const bounds = this.view.row(row)?.getBoundingClientRect();
		if (start === undefined || !bounds) return;
		const end = Math.min(start + this.columnCount, this.items.length);
		const x = event.clientX - bounds.left;
		const above = start === 0 && event.clientY < bounds.top + this.rowGap / 2;
		const below = end === this.items.length && event.clientY > bounds.bottom - this.rowGap / 2;
		const column = this.columns.columnAt(x + this.columnGap / 2);
		const index = above ? start : below ? end - 1 : Math.min(end - 1, start + Math.max(0, column));
		const cell = this.cells.get(this.ids[index]!)?.element;
		if (!cell) return;
		const middle = this.columnLayout.columnOffset(index - start) + this.columnLayout.columnWidth(index - start) / 2;
		const before = above || (!below && x < middle);
		return { index, cell, position: before ? ListDragOverEffectPosition.Before : ListDragOverEffectPosition.After };
	}

	private renderRow(start: number, row: HTMLElement): DocumentFragment {
		row.style.gridTemplateColumns = `repeat(${this.columnCount}, minmax(0, 1fr))`;
		row.style.columnGap = `${this.columnGap}px`;
		row.style.paddingBlock = `${this.rowGap / 2}px`;
		const fragment = row.ownerDocument.createDocumentFragment();
		// Columns always fit the viewport. Only whole rows scroll out of view.
		const end = Math.min(start + this.columnCount, this.items.length);
		for (let index = start; index < end; index++) {
			const id = this.ids[index]!;
			const cell = this.cells.get(id) ?? this.cells.set(id, this.options.createItem(id));
			cell.update(this.items[index]!, index);
			this.updateCurrent(cell, id === this.active);
			fragment.append(cell.element);
		}
		return fragment;
	}

	private updateCurrent(cell: GridListCell<T>, current: boolean): void {
		const target = cell.focusTarget ?? cell.element;
		target.tabIndex = current ? 0 : -1;
		if (current) target.setAttribute('aria-current', this.options.ariaCurrent ?? 'true');
		else target.removeAttribute('aria-current');
	}

	private updateTabStop(): void {
		// Keep a keyboard entry point when the current item has scrolled out.
		this.view.scrollElement.tabIndex = this.items.length && (this.active === undefined || !this.cells.has(this.active)) ? 0 : -1;
	}

	setActive(id: string | undefined): void {
		if (this.active === id) return;
		const previous = this.active === undefined ? undefined : this.cells.get(this.active);
		if (previous) this.updateCurrent(previous, false);
		this.active = id;
		const current = id === undefined ? undefined : this.cells.get(id);
		if (current) this.updateCurrent(current, true);
		this.updateTabStop();
	}

	revealCurrent(): void {
		const index = this.active === undefined ? undefined : this.indexes.get(this.active);
		if (index !== undefined) this.view.reveal(Math.floor(index / this.columnCount));
	}

	focus(id = this.active): void {
		const index = id === undefined ? 0 : this.indexes.get(id) ?? 0;
		this.view.reveal(Math.floor(index / this.columnCount));
		const cell = this.cells.get(this.ids[index]!);
		if (cell) (cell.focusTarget ?? cell.element).focus({ preventScroll: true });
	}

	private focusedId(): string | undefined {
		const focused = this.container.ownerDocument.activeElement;
		for (const [id, cell] of this.cells) {
			if (cell.element.contains(focused)) return id;
		}
		return undefined;
	}

	private navigate(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing) return;
		const id = this.focusedId();
		const cell = id === undefined ? undefined : this.cells.get(id);
		if (event.target !== this.view.scrollElement && event.target !== (cell?.focusTarget ?? cell?.element)) return;
		let index = id === undefined ? this.view.items[this.view.indexAt(this.view.scrollTop)] : this.indexes.get(id);
		if (index === undefined) return;
		switch (event.key) {
			case 'ArrowUp': index -= this.columnCount; break;
			case 'ArrowDown': index += this.columnCount; break;
			case 'ArrowLeft': index--; break;
			case 'ArrowRight': index++; break;
			case 'Home': index = 0; break;
			case 'End': index = this.items.length - 1; break;
			default: return;
		}
		stopEvent(event);
		if (index < 0 || index >= this.items.length || this.ids[index] === id) return;
		if (this.options.selectOnNavigate !== false) this.setActive(this.ids[index]);
		this.focus(this.ids[index]);
		this.options.onNavigate?.(this.items[index]!, index);
	}
}
