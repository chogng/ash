import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { GridList, type GridListLayout } from '../../../../base/browser/ui/list/gridList.js';
import type { ListReorder } from '../../../../base/browser/ui/list/list.js';
import { ListView } from '../../../../base/browser/ui/list/listView.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import '../../../../base/browser/ui/list/list.css';

export interface IndexRailItem {
	readonly id: string;
	/** The rail owns activation, focus and selection of this button. */
	readonly button: HTMLButtonElement;
	readonly store: Pick<DisposableStore, 'add'>;
	/** Secondary actions dismiss the panel without selecting the item. */
	action(run: () => void): HTMLButtonElement;
}

export interface IndexRailItemRenderer<T> {
	/** Provide a wrapper containing the primary button for rows with additional actions. */
	readonly element?: HTMLElement;
	/** Align the collapsed mark with this part of the row when the overlay expands. */
	readonly markAnchor?: Element;
	update(item: T, index: number, previous: T | undefined): void;
}

export type IndexRailListOptions<T> = {
	readonly label: string;
	readonly listClassName?: string;
	readonly ariaCurrent?: 'true' | 'page';
	readonly selectOnNavigate?: boolean;
	readonly reorder?: ListReorder<string>;
	readonly getId: (item: T) => string;
	readonly onSelect: (id: string, source: 'activate' | 'navigate' | 'step') => void;
} & ({
	readonly getLabel: (item: T) => string;
} | {
	/** Updates and reorders reuse the renderer while its row is retained. */
	readonly createItem: (row: IndexRailItem) => IndexRailItemRenderer<T>;
});

class Row<T> extends DisposableStore {
	height?: number;
	readonly measurement = this.add(new MutableDisposable());
	version = -1;
	readonly button: HTMLButtonElement;
	readonly element: HTMLElement;
	private readonly renderer: IndexRailItemRenderer<T>;
	private item?: T;

	get focusTarget(): HTMLElement { return this.button; }

	constructor(owner: Document, id: string, options: IndexRailListOptions<T>, dismiss: () => void) {
		super();
		const action = (run: () => void) => {
			const button = h(owner, 'button', { properties: { type: 'button' } });
			button.onclick = () => {
				dismiss();
				run();
			};
			return button;
		};
		const button = this.button = action(() => options.onSelect(id, 'activate'));
		this.renderer = 'createItem' in options
			? options.createItem({ id, button, store: this, action })
			: { update: item => { button.textContent = options.getLabel(item); } };
		this.element = this.renderer.element ?? button;
		this.element.dataset.indexRailId = id;
		this.renderer.markAnchor?.setAttribute('data-index-rail-anchor', '');
		this.add(toDisposable(() => this.element.remove()));
	}

	update(item: T, index: number): void {
		this.renderer.update(item, index, this.item);
		this.item = item;
	}
}

/** A keyed list shared by the floating panel, grouped markers and inline grid. */
export class IndexRailList<T> extends Disposable {
	readonly element: HTMLElement;
	private readonly rows = this._register(new DisposableMap<string, Row<T>>());
	private readonly grid = this._register(new MutableDisposable<GridList<T>>());
	private readonly virtual = this._register(new MutableDisposable<ListView<string>>());
	private readonly viewListeners = this._register(new DisposableStore());
	private readonly remeasure: AnimationFrameScheduler;
	private items: readonly T[] = [];
	private version = 0;
	private inline = false;
	private readonly reorder?: ListReorder;
	private active: string | undefined;

	constructor(owner: Document, private readonly options: IndexRailListOptions<T>, private readonly dismiss: () => void) {
		super();
		this.element = h(owner, 'nav', { className: options.listClassName ?? 'ash-index-rail-list' });
		this.element.classList.add('ash-index-rail-panel');
		this.element.onkeydown = event => this.navigate(event);
		const reorder = options.reorder;
		if (reorder) {
			this.reorder = {
				createDragPreview: handle => reorder.createDragPreview(handle),
				onReorder: (from, to, position, copy) => reorder.onReorder(options.getId(this.items[from]), options.getId(this.items[to]), position, copy),
			};
		}
		this.remeasure = this._register(new AnimationFrameScheduler(getWindow(this.element), () => {
			const view = this.view;
			if (!view?.renderHeight || !view.items.length) return;
			const index = view.indexAt(view.scrollTop);
			view.updateElementHeights({ index, offset: view.scrollTop - view.getElementTop(index), left: 0 });
		}));
		this._register(toDisposable(() => this.element.remove()));
	}

	get activeId(): string | undefined { return this.active; }
	get view(): ListView<string> | undefined { return this.virtual.value; }

	get isGrid(): boolean { return !!this.grid.value; }

	setInline(inline: boolean, layout?: GridListLayout<T>): void {
		this.inline = inline;
		this.element.classList.toggle('ash-index-rail-panel', !inline);
		this.element.classList.toggle('ash-index-rail-inline', inline && !layout);
		this.viewListeners.clear();
		this.virtual.clear();
		this.remeasure.cancel();
		this.rows.clearAndDisposeAll();
		this.grid.clear();
		this.items = [];
		if (!inline || !layout) return;
		const grid = new GridList(this.element, {
			...layout,
			reorder: this.reorder,
			getId: this.options.getId,
			ariaCurrent: this.options.ariaCurrent,
			selectOnNavigate: !!this.options.selectOnNavigate,
			createItem: id => new Row(this.element.ownerDocument, id, this.options, this.dismiss),
			onNavigate: item => {
				if (this.options.selectOnNavigate) this.options.onSelect(this.options.getId(item), 'navigate');
			},
		});
		this.grid.value = grid;
		grid.setActive(this.active);
	}

	private updateRow(id: string, index: number): Row<T> {
		const row = this.rows.get(id) ?? this.rows.set(id, new Row(this.element.ownerDocument, id, this.options, this.dismiss));
		// Measuring a row and mounting it can happen in the same render pass.
		if (row.version !== this.version) {
			row.update(this.items[index], index);
			row.version = this.version;
		}
		this.updateCurrent(row, id === this.active);
		return row;
	}

	private createView(ids: readonly string[]): ListView<string> {
		const panel = this.element;
		const gap = parseFloat(getWindow(panel).getComputedStyle(panel).rowGap) || 0;
		let estimate = 28;
		const observed = new Set<Row<T>>();
		const mount = (id: string, index: number) => {
			const row = this.updateRow(id, index);
			observed.add(row);
			row.measurement.value = observeElementSize(row.element, ({ height }) => {
				if (this.inline) height = Math.ceil(height);
				if (height <= 0 || height === (row.height ?? estimate)) return;
				row.height = height;
				this.remeasure.schedule();
			});
			return row.element;
		};
		const view = new ListView<string>(panel, {
			getId: id => id,
			getHeight: id => (this.rows.get(id)?.height ?? estimate) + gap,
			sizing: this.inline ? undefined : 'fit-content',
			reorder: this.inline && this.reorder ? {
				...this.reorder,
				getDragHandle: index => {
					const id = this.view?.items[index];
					return id === undefined ? undefined : this.rows.get(id)?.button;
				},
			} : undefined,
			overscanRows: 2,
			reuseRows: true,
			scrollbarTabStop: false,
			accessibilityProvider: { getRole: () => 'presentation' },
			renderItem: (id, index, node) => {
				if (this.inline) node.style.paddingBlock = `${gap / 2}px`;
				return mount(id, index);
			},
			updateItem: (id, index, node, cached) => {
				// A removed ID may return while ListView still caches the empty wrapper.
				if (!node.firstElementChild) node.append(mount(id, index));
				else if (cached) mount(id, index);
				else this.updateRow(id, index);
			},
			onDidRemoveRow: node => {
				if (this.view) this.rows.deleteAndDispose(node.dataset.listId!);
			},
		});
		// The enclosing navigation and its buttons already provide the accessible roles.
		view.element.setAttribute('role', 'presentation');
		this.virtual.value = view;
		// A scroll can unmount a focused control in either the inline list or the overlay.
		// Keep keyboard navigation at the visible edge without changing the selected item.
		let focused: HTMLElement | undefined;
		this.viewListeners.add(addDisposableListener(panel, 'focusin', event => {
			focused = event.target as HTMLElement;
		}));
		this.viewListeners.add(addDisposableListener(panel, 'focusout', event => {
			if (event.relatedTarget) focused = undefined;
		}));
		this.viewListeners.add(view.onDidScroll(() => {
			if (focused && !focused.isConnected && panel.ownerDocument.activeElement === panel.ownerDocument.body) {
				view.scrollElement.focus({ preventScroll: true });
			}
		}));
		this.viewListeners.add(view.onDidRenderRows(() => {
			// ListView retains detached rows for reuse. Stop measuring them before a
			// viewport resize can deliver a zero-size notification for a removed row.
			for (const row of observed) {
				if (view.element.contains(row.element)) continue;
				row.measurement.clear();
				observed.delete(row);
			}
			if (this.inline) this.updateTabStop();
		}));

		// Measure one natural row at the actual list width, with scrollbar space
		// reserved, before the overlay positions itself around a distant item.
		view.items = [ids[0]];
		const sample = this.rows.get(ids[0])?.element;
		estimate = sample?.getBoundingClientRect().height || sample?.offsetHeight || estimate;
		if (this.inline) estimate = Math.ceil(estimate);
		return view;
	}

	/** Release stale rows even when the panel is closed, without requesting fresh previews. */
	retain(items: readonly T[]): void {
		if (!this.rows.size) return;
		const ids = new Set(items.map(item => this.options.getId(item)));
		for (const id of this.rows.keys()) {
			if (!ids.has(id)) this.rows.deleteAndDispose(id);
		}
	}

	render(items: readonly T[], overlay = false): void {
		if (this.grid.value) { this.items = items; this.grid.value.setItems(items); return; }
		const panel = this.element;
		const focused = panel.ownerDocument.activeElement;
		const focusedRow = focused?.closest<HTMLElement>('[data-index-rail-id]');
		const focusedId = focusedRow && panel.contains(focusedRow) ? focusedRow.dataset.indexRailId : undefined;
		const controls = (row: Element) => Array.from(row.querySelectorAll<HTMLElement>('button, summary'));
		const column = focusedId === undefined ? -1 : controls(focusedRow!).indexOf(focused as HTMLElement);
		this.items = items;
		this.version++;
		this.retain(items);
		if (overlay || this.inline) {
			const ids = items.map(item => this.options.getId(item));
			// A layout change can precede the first item. Measure only a real row.
			if (!ids.length && !this.view) return;
			const initial = !this.view;
			const view = this.view ?? this.createView(ids);
			view.items = ids;
			if (this.inline && initial) this.revealCurrent();
		} else {
			for (const [index, item] of items.entries()) {
				const row = this.updateRow(this.options.getId(item), index);
				const current = panel.children[index];
				if (current !== row.element) panel.insertBefore(row.element, current ?? null);
			}
		}
		if (focusedId !== undefined && panel.ownerDocument.activeElement !== focused) {
			this.view?.reveal(this.view.indexOfId(focusedId));
			const row = this.rows.get(focusedId);
			const control = row ? controls(row.element)[column] ?? row.button : this.currentRow()?.button ?? panel.querySelector('button');
			control?.focus({ preventScroll: true });
		}
	}

	private updateTabStop(): void {
		const view = this.view;
		if (!view || !this.inline || !this.options.selectOnNavigate) return;
		view.scrollElement.tabIndex = this.items.length && !this.currentRow()?.button.isConnected ? 0 : -1;
	}

	private currentRow(): Row<T> | undefined {
		return this.active === undefined ? undefined : this.rows.get(this.active);
	}

	private updateCurrent(row: Row<T>, selected: boolean): void {
		if (selected) row.button.setAttribute('aria-current', this.options.ariaCurrent ?? 'true');
		else row.button.removeAttribute('aria-current');
		if (this.options.selectOnNavigate) row.button.tabIndex = selected ? 0 : -1;
	}

	setActive(id: string | undefined): void {
		if (id === this.active) return;
		const previous = this.currentRow();
		if (previous) this.updateCurrent(previous, false);
		this.active = id;
		this.grid.value?.setActive(id);
		const current = this.currentRow();
		if (current) this.updateCurrent(current, true);
		this.updateTabStop();
	}

	focus(): void {
		if (this.grid.value) { this.grid.value.focus(); return; }
		if (this.view) this.revealCurrent();
		(this.currentRow()?.button ?? this.element.querySelector('button'))?.focus({ preventScroll: !!this.view });
	}

	revealCurrent(): void {
		if (this.grid.value) { this.grid.value.revealCurrent(); return; }
		if (this.view) {
			if (this.active !== undefined) this.view.reveal(this.view.indexOfId(this.active));
			return;
		}
		this.currentRow()?.button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
	}

	private navigate(event: KeyboardEvent): void {
		if (this.grid.value || event.defaultPrevented) return;
		const panel = this.element;
		const target = event.target as HTMLElement;
		const view = this.view;
		// A wheel scroll can recycle the focused row. Resume at the visible edge.
		const row = target === view?.scrollElement
			? view.row(view.indexAt(view.scrollTop))?.firstElementChild as HTMLElement | undefined
			: target.closest<HTMLElement>('[data-index-rail-id]');
		if (!row || !panel.contains(row)) return;
		const buttons = (element: Element) => element.matches('button') ? [element as HTMLButtonElement] : Array.from(element.querySelectorAll<HTMLButtonElement>(':scope > button'));
		let index = view ? view.indexOfId(row.dataset.indexRailId!) : Array.from(panel.children).indexOf(row);
		let column = target === view?.scrollElement ? 0 : buttons(row).indexOf(target as HTMLButtonElement);
		if (column < 0) return;
		const select = this.options.selectOnNavigate;
		switch (event.key) {
			case 'ArrowUp': index--; break;
			case 'ArrowDown': index++; break;
			case 'Home': index = 0; break;
			case 'End': index = this.items.length - 1; break;
			case 'ArrowLeft': if (select) index--; else column--; break;
			case 'ArrowRight': if (select) index++; else column++; break;
			default: return;
		}
		stopEvent(event);
		if (index < 0 || index >= this.items.length) return;
		view?.reveal(index);
		const next = this.rows.get(this.options.getId(this.items[index]))?.element;
		if (!next) return;
		const targets = buttons(next);
		if (select && next !== row) this.options.onSelect(next.dataset.indexRailId!, 'navigate');
		targets[Math.min(Math.max(column, 0), targets.length - 1)]?.focus({ preventScroll: !!view });
	}
}
