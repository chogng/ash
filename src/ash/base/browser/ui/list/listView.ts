import { addDisposableListener, isNode, h } from '../../dom.js';
import { DataTransfers } from '../../dnd.js';
import { equals } from '../../../common/arrays.js';
import { Emitter, type Event } from '../../../common/event.js';
import { Disposable, MutableDisposable, type IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { Mimes } from '../../../common/mime.js';
import { isFiniteNumber } from '../../../common/numbers.js';
import { disposableWindowTimeout, scheduleAtNextAnimationFrame } from '../../scheduler.js';
import { observeResize } from '../../observer.js';
import { setAriaAttribute, setRole } from '../aria/aria.js';
import { DndCssClasses, DragAndDropDataKind, type DragAndDropData, type DragAndDropDataKind as DragDataKind } from '../dnd/dnd.js';
import { ScrollableElement } from '../scrollbar/scrollableElement.js';
import { RangeMap } from './rangeMap.js';
import { RowCache, type IRow } from './rowCache.js';
import { CombinedSpliceable } from './splice.js';
import {
	ListDragOverPosition, ListDragTargetSector,
	type IListRenderer, type ListAccessibilityProvider, type ListDragAndDrop,
	type ListDragOverReaction, type ListDragOverPosition as DragOverPosition,
	type ListScrolling, type ListDragTargetSector as DragTargetSector,
} from './list.js';

export interface ListViewOptions<T> {
	readonly ariaLabel?: string;
	readonly role?: 'listbox' | 'tree' | 'rowgroup';
	readonly scrolling?: ListScrolling;
	/** Lets a managed list size to its rows, up to the scroll container's CSS max-height. */
	readonly sizing?: 'fit-content';
	readonly scrollbarTabStop?: boolean;
	readonly smoothScrolling?: boolean;
	readonly handleMouseWheel?: boolean;
	/** Mount this many neighboring rows for asynchronously rendered content. Defaults to a 200px buffer. */
	readonly overscanRows?: number;
	/** Allows wide row content to pan while retaining vertical row virtualization. */
	readonly horizontalScrolling?: boolean;
	readonly domFocusable?: boolean;
	readonly getId?: (item: T) => string;
	/** A fixed height enables viewport virtualization for managed scrolling; omit it for content-sized rows. */
	readonly getHeight?: (item: T) => number;
	readonly dnd?: ListDragAndDrop<T>;
	readonly getDragElements?: (item: T, index: number) => readonly T[];
	readonly accessibilityProvider?: ListAccessibilityProvider<T>;
	/** A fragment mounts sibling elements directly in the owned row. */
	readonly renderItem: (item: T, index: number, row: HTMLDivElement) => HTMLElement | DocumentFragment;
	/** Retains matching rows while visible and in a bounded offscreen cache. */
	readonly reuseRows?: boolean;
	readonly updateItem?: (item: T, index: number, row: HTMLDivElement, rerender: boolean) => void;
	/** Releases resources when a row is permanently discarded, including cache eviction. */
	readonly onDidRemoveRow?: (row: HTMLDivElement) => void;
}

/** Template rows are returned to RowCache when they leave the viewport. */
interface TemplateListViewOptions<T> extends Omit<ListViewOptions<T>, 'renderItem' | 'updateItem' | 'reuseRows' | 'onDidRemoveRow'> {
	readonly renderers: readonly IListRenderer<T, any>[];
	readonly getTemplateId: (item: T) => string;
	readonly onDidRenderItem: (row: HTMLDivElement, index: number) => void;
	readonly reuseRows?: never;
	readonly updateItem?: never;
}

interface ListRow<T> {
	readonly item: T;
	readonly row: HTMLDivElement;
	readonly index: number;
}

// Used only until a content-sized row can be measured. Virtualized lists supply getHeight.
const DefaultRowHeight = 22;

/** Low-level flat row view that owns DOM, sizing, scrolling, and DnD. */
export class ListView<T> extends Disposable {
	readonly element: HTMLDivElement;
	readonly domNode: HTMLDivElement;
	private readonly scrollable: ScrollableElement | undefined;
	private readonly _onDidScroll = this._register(new Emitter<number>());
	private readonly _onDidRenderRows = this._register(new Emitter<void>());
	private readonly heightOverrides = new Map<string, number>();
	private readonly renderedRows = new Map<string, ListRow<T>>();
	private readonly retainedRows = new Map<string, ListRow<T>>();
	private readonly itemIndexes = new Map<string, number>();
	private _items: readonly T[] = [];
	private itemIds: readonly string[] = [];
	private readonly rangeMap = new RangeMap();
	private readonly rowCache: RowCache<T>;
	private readonly rowTemplates = new WeakMap<HTMLDivElement, IRow>();
	private readonly renderers: Map<string, IListRenderer<T, any>>;
	private readonly spliceable: CombinedSpliceable<{ readonly item: T; readonly id: string; }>;

	readonly onDidScroll: Event<number> = this._onDidScroll.event;
	readonly onDidRenderRows: Event<void> = this._onDidRenderRows.event;

	constructor(container: HTMLElement, private readonly options: ListViewOptions<T> | TemplateListViewOptions<T>) {
		super();
		const ownerDocument = container.ownerDocument;
		this.spliceable = new CombinedSpliceable([
			{
				splice: (start, deleteCount, inserted) => {
					if (!deleteCount && !inserted.length) return;
					this._items = [...this._items.slice(0, start), ...inserted.map(entry => entry.item), ...this._items.slice(start + deleteCount)];
					if (!options.getId) {
						this.itemIds = this._items.map((_item, index) => String(index));
						return;
					}
					if (deleteCount === this.itemIds.length) this.itemIndexes.clear();
					else for (let i = start; i < start + deleteCount; i++) this.itemIndexes.delete(this.itemIds[i]!);
					this.itemIds = [...this.itemIds.slice(0, start), ...inserted.map(entry => entry.id), ...this.itemIds.slice(start + deleteCount)];
					// Replacements keep the suffix in place. Insertions and removals shift it.
					const end = inserted.length === deleteCount ? start + inserted.length : this.itemIds.length;
					for (let i = start; i < end; i++) this.itemIndexes.set(this.itemIds[i]!, i);
				},
			},
			{
				splice: (start, deleteCount, inserted) => {
					if (options.getId) {
						this.rangeMap.splice(start, deleteCount, inserted.map((entry, offset) => ({ size: this.itemHeight(entry.item, start + offset) })));
					} else {
						this.rangeMap.splice(0, this.rangeMap.count, this._items.map((item, index) => ({ size: this.itemHeight(item, index) })));
					}
				},
			},
		]);
		this.element = h(ownerDocument, 'div');
		this.element.className = 'ash-list';
		this.element.id = `ash-list-${listSequence++}`;
		if ('renderers' in options) {
			this.renderers = new Map(options.renderers.map(renderer => [renderer.templateId, renderer]));
		} else {
			const renderer: IListRenderer<T, HTMLDivElement> = {
				templateId: 'row',
				renderTemplate: container => container as HTMLDivElement,
				renderElement: (item, index, row) => row.replaceChildren(options.renderItem(item, index, row)),
				disposeElement: (_item, _index, row) => {
					options.onDidRemoveRow?.(row);
					row.replaceChildren();
				},
				disposeTemplate: row => row.replaceChildren(),
			};
			this.renderers = new Map([[renderer.templateId, renderer]]);
		}
		this.rowCache = this._register(new RowCache(this.renderers, ownerDocument));
		setRole(this.element, options.role ?? 'listbox');
		if (options.ariaLabel) setAriaAttribute(this.element, 'label', options.ariaLabel);
		if (options.domFocusable === true) this.element.tabIndex = 0;
		this.element.style.overflow = options.scrolling === 'external' || options.scrolling === 'managed' ? 'visible' : 'auto';
		if (options.scrolling === 'managed') {
			this.element.classList.add('ash-list-managed');
			if (options.getHeight) this.element.style.position = 'relative';
			this.scrollable = this._register(new ScrollableElement(container, {
				direction: options.horizontalScrolling ? 'both' : 'vertical',
				tabIndex: -1,
				scrollbarTabStop: options.scrollbarTabStop,
				mouseWheelSmoothScroll: options.smoothScrolling,
				handleMouseWheel: options.handleMouseWheel,
			}));
			this.scrollable.setContent(this.element);
			this.domNode = this.scrollable.element;
			this.domNode.classList.add('ash-list-scrollable');
			this.domNode.classList.toggle('ash-list-fit-content', options.sizing === 'fit-content');
		} else {
			this.scrollable = undefined;
			this.domNode = this.element;
			container.append(this.element);
		}
		this._register(toDisposable(() => this.element.remove()));
		this._register(toDisposable(() => {
			for (const [id, rendered] of [...this.renderedRows]) this.removeRenderedRow(id, rendered);
			this.clearRetainedRows();
		}));
		if (this.scrollable) this._register(this.scrollable.onDidScroll(event => {
			if (this.isVirtualized) this.renderRows('scroll');
			this._onDidScroll.fire(event.current.top);
		}));
		else this._register(addDisposableListener(this.element, 'scroll', () => this._onDidScroll.fire(this.element.scrollTop)));
		if (this.scrollable) this._register(observeResize([this.domNode], () => {
			this.scrollable?.layout();
			this.renderRows('viewport');
		}));
		if (options.dnd) this._register(new ListViewDragAndDrop(this, options.dnd, options.getDragElements ?? ((item) => [item])));
	}

	updateOptions(options: Pick<ListViewOptions<T>, 'smoothScrolling'>): void {
		if (options.smoothScrolling !== undefined) this.scrollable?.updateOptions({ mouseWheelSmoothScroll: options.smoothScrolling });
	}

	get items(): readonly T[] { return this._items; }
	indexOfId(id: string): number {
		return this.options.getId ? this.itemIndexes.get(id) ?? -1 : this.itemIds.indexOf(id);
	}
	clearRetainedRows(): void {
		for (const retained of this.retainedRows.values()) this.releaseRow(retained.row, retained.item, retained.index);
		this.retainedRows.clear();
	}

	layout(height: number): void {
		this.domNode.style.height = `${height}px`;
		this.scrollable?.layout();
		this.renderRows();
		this.scrollable?.layout();
	}

	set items(items: readonly T[]) {
		this.splice(0, this._items.length, items);
	}

	splice(start: number, deleteCount: number, elements: readonly T[] = []): readonly T[] {
		if (!Number.isInteger(start) || start < 0 || start > this._items.length) {
			throw new RangeError(`Invalid List splice position: ${start}`);
		}
		if (!Number.isInteger(deleteCount) || deleteCount < 0) {
			throw new RangeError('List deleteCount must be a non-negative integer');
		}
		const boundedDeleteCount = Math.min(deleteCount, this._items.length - start);
		const deleteEnd = start + boundedDeleteCount;
		const deleted = this._items.slice(start, start + boundedDeleteCount);
		const getId = this.options.getId;
		const inserted = elements.map((item, index) => ({ item, id: this.itemId(item, start + index) }));
		if (getId && inserted.length) {
			const seen = new Set<string>();
			for (const { id } of inserted) {
				const index = this.itemIndexes.get(id);
				if (seen.has(id) || (index !== undefined && (index < start || index >= deleteEnd))) {
					throw new TypeError(`Duplicate List item ID: ${id}`);
				}
				seen.add(id);
			}
		}

		if (!this.options.reuseRows) {
			for (const [itemId, rendered] of [...this.renderedRows]) {
				const replaced = rendered.index >= start && rendered.index < deleteEnd;
				// A renderer without updateItem must rerender when its index argument changes.
				const shifted = elements.length !== boundedDeleteCount && rendered.index >= deleteEnd && !this.options.updateItem;
				if (replaced || shifted) this.removeRenderedRow(itemId, rendered);
			}
		}
		this.spliceable.splice(start, boundedDeleteCount, inserted);

		if (this.isVirtualized) {
			this.element.style.height = `${this.rangeMap.size}px`;
		}
		this.scrollable?.layout();
		this.renderRows();
		if (!this.isVirtualized) {
			this.scrollable?.layout();
		}
		return deleted;
	}

	rerender(index: number): void {
		const item = this._items[index];
		const row = this.row(index) as HTMLDivElement | undefined;
		if (item === undefined || !row) return;
		if (this.options.reuseRows && this.options.updateItem) {
			this.updateAccessibility(row, item, index);
			this.options.updateItem(item, index, row, true);
			return;
		}
		const next = row.nextSibling;
		const id = this.itemIds[index]!;
		this.rowCache.transact(() => {
			this.removeRenderedRow(id, this.renderedRows.get(id)!);
			const replacement = this.createRow(item, index, id);
			this.positionRow(replacement, index);
			this.renderedRows.set(id, { item, row: replacement, index });
			if (replacement.nextSibling !== next || replacement.parentElement !== this.element) {
				this.element.insertBefore(replacement, next);
			}
		});
	}

	private renderRows(reason: 'content' | 'viewport' | 'scroll' = 'content'): void {
		if (this.isVirtualized && this.element.style.position !== 'relative') this.element.style.position = 'relative';
		const range = this.renderRange();
		const rows: HTMLDivElement[] = [];
		const visibleIds = new Set<string>();
		for (let index = range.start; index < range.end; index += 1) {
			const item = this._items[index]!;
			const itemId = this.itemIds[index]!;
			visibleIds.add(itemId);
			const cached = this.retainedRows.get(itemId);
			if (cached) {
				this.retainedRows.delete(itemId);
			}
			const existing = this.renderedRows.get(itemId) ?? cached;
			// Scroll and resize change row visibility, not the content or state of attached rows.
			if (reason !== 'content' && !cached && existing?.item === item && existing.index === index) {
				rows.push(existing.row);
				continue;
			}

			let row: HTMLDivElement;
			if (existing?.item === item) {
				row = existing.row;
				if (existing.index !== index) row.dataset.index = String(index);
				this.updateAccessibility(row, item, index);
				const draggable = this.options.dnd?.getDragURI(item) !== undefined;
				if (row.draggable !== draggable) {
					row.draggable = draggable;
					row.classList.toggle(DndCssClasses.Draggable, draggable);
				}
				this.options.updateItem?.(item, index, row, cached !== undefined);
				if (cached) {
					this.updateRowHeight(row, item, itemId);
				} else if (this.options.getHeight) {
					// Reuse the splice's measured geometry; retained items can change height too.
					this.updateMeasuredRowHeight(row, index, this.rangeMap.positionAt(index));
				}
			} else {
				if (existing) {
					this.removeRenderedRow(itemId, existing);
				}
				row = this.createRow(item, index, itemId);
			}
			this.positionRow(row, index);
			this.renderedRows.set(itemId, { item, row, index });
			rows.push(row);
		}

		for (const [itemId, rendered] of [...this.renderedRows]) {
			if (visibleIds.has(itemId)) {
				continue;
			}
			if (this.options.reuseRows && this.options.getId) {
				this.retainRenderedRow(itemId, rendered);
			} else {
				this.removeRenderedRow(itemId, rendered, reason === 'scroll');
			}
		}

		const contentHeight = this.isVirtualized ? `${this.rangeMap.size}px` : '';
		if (this.element.style.height !== contentHeight) {
			this.element.style.height = contentHeight;
		}
		let previous: HTMLDivElement | undefined;
		for (let index = 0; index < rows.length; index++) {
			let row = rows[index]!;
			const next = previous ? previous.nextSibling : this.element.firstChild;
			if (row !== next) {
				if (row.parentElement !== this.element) {
					// A streamed batch should enter the live list in one mutation. Leave
					// attached rows in place so appending cannot blur their controls.
					const additions = this.element.ownerDocument.createDocumentFragment();
					additions.append(row);
					while (index + 1 < rows.length && rows[index + 1]!.parentElement !== this.element) {
						row = rows[++index]!;
						additions.append(row);
					}
					this.element.insertBefore(additions, next);
				} else this.element.insertBefore(row, next);
			}
			previous = row;
		}
		this._onDidRenderRows.fire();
	}

	private createRow(item: T, index: number, itemId: string): HTMLDivElement {
		const options = this.options;
		const templated = 'renderers' in options;
		const templateId = templated ? options.getTemplateId(item) : 'row';
		const template = this.rowCache.alloc(templateId).row;
		const row = template.domNode as HTMLDivElement;
		this.rowTemplates.set(row, template);
		if (templated) row.classList.add('ash-list-row');
		else row.className = 'ash-list-row';
		row.id = `${this.element.id}-item-${encodeURIComponent(itemId)}`;
		row.dataset.index = String(index);
		row.dataset.listId = itemId;
		try {
			const height = templated ? this.measuredHeight(index) : undefined;
			if (height !== undefined) row.style.height = `${height}px`;
			else this.updateRowHeight(row, item, itemId);
			row.draggable = options.dnd?.getDragURI(item) !== undefined;
			row.classList.toggle(DndCssClasses.Draggable, row.draggable);
			this.updateAccessibility(row, item, index, true);
			this.renderers.get(templateId)!.renderElement(item, index, template.templateData, templated ? { height } : undefined);
			if (templated) options.onDidRenderItem(row, index);
		} catch (error) {
			// A failed render never enters renderedRows, so release its element resources here.
			this.releaseRow(row, item, index);
			throw error;
		}
		return row;
	}

	private positionRow(row: HTMLDivElement, index: number): void {
		if (!this.isVirtualized) {
			row.style.removeProperty('position');
			row.style.removeProperty('top');
			row.style.removeProperty('right');
			row.style.removeProperty('left');
			return;
		}
		row.style.position = 'absolute';
		row.style.top = `${this.rangeMap.positionAt(index)}px`;
		row.style.right = '0';
		row.style.left = '0';
	}

	private updateRowHeight(row: HTMLElement, item: T, itemId: string): void {
		const height = this.heightOverrides.get(itemId) ?? normalizeHeight(this.options.getHeight?.(item));
		if (height === undefined) {
			row.style.removeProperty('height');
		} else {
			row.style.height = `${height}px`;
		}
	}

	private measuredHeight(index: number, top = this.rangeMap.positionAt(index)): number {
		const bottom = index + 1 === this.rangeMap.count ? this.rangeMap.size : this.rangeMap.positionAt(index + 1);
		return bottom - top;
	}

	private updateMeasuredRowHeight(row: HTMLElement, index: number, top: number): void {
		const height = `${this.measuredHeight(index, top)}px`;
		if (row.style.height !== height) row.style.height = height;
	}

	private removeRenderedRow(itemId: string, rendered: ListRow<T>, onScroll = false): void {
		this.renderedRows.delete(itemId);
		this.releaseRow(rendered.row, rendered.item, rendered.index, onScroll);
	}

	private releaseRow(row: HTMLDivElement, item: T, index: number, onScroll = false): void {
		const template = this.rowTemplates.get(row)!;
		try {
			this.renderers.get(template.templateId)!.disposeElement?.(item, index, template.templateData,
				'renderers' in this.options ? { height: this.measuredHeight(index), onScroll } : undefined);
		} finally {
			this.rowCache.release(template);
		}
	}

	private retainRenderedRow(itemId: string, rendered: ListRow<T>): void {
		rendered.row.remove();
		this.renderedRows.delete(itemId);
		this.retainedRows.set(itemId, rendered);
		if (this.retainedRows.size <= 128) return;
		const first = this.retainedRows.keys().next().value!;
		const evicted = this.retainedRows.get(first)!;
		this.retainedRows.delete(first);
		this.releaseRow(evicted.row, evicted.item, evicted.index);
	}

	private renderRange(): { readonly start: number; readonly end: number; } {
		const scrollable = this.scrollable;
		if (!this.isVirtualized || !scrollable) return { start: 0, end: this._items.length };
		if (scrollable.state.height <= 0) return { start: 0, end: 0 };
		const viewport = scrollable.state;
		if (this.options.overscanRows !== undefined) {
			const start = Math.max(0, this.indexAt(viewport.top) - this.options.overscanRows);
			const end = Math.min(this._items.length, this.indexAt(viewport.top + viewport.height) + 1 + this.options.overscanRows);
			return { start, end };
		}
		const start = Math.max(0, this.indexAt(Math.max(0, viewport.top - 200)));
		const end = Math.min(this._items.length, this.indexAt(viewport.top + viewport.height + 200) + 1);
		return { start, end };
	}

	private updateAccessibility(row: HTMLDivElement, item: T, index: number, resetSelection = false): void {
		const accessibility = this.options.accessibilityProvider;
		const role = accessibility?.getRole?.(item) ?? (this.options.role === 'tree' ? 'treeitem' : 'option');
		setRole(row, role);
		// Selection belongs to List; refreshing row metadata must not reset its retained state.
		if (role === 'presentation') setAriaAttribute(row, 'selected', undefined);
		else if (resetSelection || !row.hasAttribute('aria-selected')) setAriaAttribute(row, 'selected', false);
		this.setNumericAria(row, 'aria-level', accessibility?.getAriaLevel?.(item));
		// Only the mounted slice of a virtual list is visible to assistive technology.
		const virtualOption = role === 'option' && this.isVirtualized;
		this.setNumericAria(row, 'aria-setsize', accessibility?.getAriaSetSize?.(item) ?? (virtualOption ? this._items.length : undefined));
		this.setNumericAria(row, 'aria-posinset', accessibility?.getAriaPosInSet?.(item) ?? (virtualOption ? index + 1 : undefined));
		const expanded = accessibility?.isExpanded?.(item);
		setAriaAttribute(row, 'expanded', expanded);
		setAriaAttribute(row, 'checked', accessibility?.isChecked?.(item));
		setAriaAttribute(row, 'disabled', accessibility?.isDisabled?.(item));
		const ariaLabel = accessibility?.getAriaLabel?.(item);
		setAriaAttribute(row, 'label', ariaLabel || undefined);
	}

	row(index: number): HTMLElement | undefined {
		const item = this._items[index];
		if (item === undefined) return undefined;
		return this.renderedRows.get(this.itemIds[index]!)?.row;
	}

	get scrollTop(): number { return this.scrollable?.state.top ?? this.element.scrollTop; }
	set scrollTop(top: number) {
		if (this.scrollable) this.scrollable.scrollTo(this.scrollable.state.left, top);
		else this.element.scrollTop = top;
	}
	get renderHeight(): number { return this.scrollable?.state.height ?? this.element.clientHeight; }

	reveal(index: number, relativeTop?: number): void {
		if (!this.scrollable || index < 0 || index >= this._items.length) return;
		if (!this.isVirtualized) {
			const row = this.row(index);
			if (row) this.scrollable.reveal(row);
			return;
		}
		// A recently shown list may still have the scroll bounds of its hidden viewport.
		this.scrollable.layout();
		const top = this.getElementTop(index);
		const bottom = top + this.getElementHeight(index);
		const viewport = this.scrollable.state;
		if (relativeTop !== undefined) this.scrollable.scrollTo(viewport.left, top - relativeTop * (viewport.height - this.getElementHeight(index)));
		else if (top < viewport.top) this.scrollable.scrollTo(viewport.left, top);
		else if (bottom > viewport.top + viewport.height) this.scrollable.scrollTo(viewport.left, bottom - viewport.height);
	}

	get scrollElement(): HTMLElement { return this.scrollable?.scrollableElement ?? this.element; }
	scrollBy(delta: number): void {
		if (this.scrollable) this.scrollable.scrollBy(0, delta);
		else this.element.scrollTop += delta;
	}

	getRowIndex(event: MouseEvent | DragEvent): number | undefined {
		if (!isNode(event.target) || event.target.nodeType !== 1) return undefined;
		const row = (event.target as Element).closest<HTMLElement>('.ash-list-row');
		if (!row || row.parentElement !== this.element) return undefined;
		const index = Number(row.dataset.index);
		return Number.isInteger(index) ? index : undefined;
	}

	/** Reflow a virtual list around a row without replacing its items, DOM or focus. */
	updateElementHeights(anchor: { index: number; offset: number; left: number; }): ScrollableElement['state'] | undefined {
		if (!this.isVirtualized || !this.scrollable) return;
		this.rangeMap.remeasure(index => this.itemHeight(this._items[index]!, index));
		this.element.style.height = `${this.rangeMap.size}px`;
		// Write the geometry before scrollTo forces layout. Attached rows can
		// keep their content and focus through the resulting viewport update.
		for (const { row, index } of this.renderedRows.values()) {
			const top = this.rangeMap.positionAt(index);
			this.updateMeasuredRowHeight(row, index, top);
			row.style.top = `${top}px`;
		}
		const previous = this.scrollable.state;
		this.scrollElement.scrollTo(anchor.left, this.getElementTop(anchor.index) + anchor.offset);
		this.scrollable.layout();
		const state = this.scrollable.state;
		// A position change already rendered rows through onDidScroll.
		if (state.left === previous.left && state.top === previous.top) { this.renderRows('viewport'); }
		return state;
	}

	updateElementHeight(index: number, height: number | undefined): void {
		const item = this._items[index];
		if (item === undefined) return;
		const id = this.itemIds[index]!;
		if (height === undefined) this.heightOverrides.delete(id);
		else {
			const normalized = normalizeHeight(height);
			if (normalized === undefined) throw new RangeError('List row height must be a positive finite number');
			this.heightOverrides.set(id, normalized);
		}
		this.rangeMap.splice(index, 1, [{ size: this.itemHeight(item, index) }]);
		this.scrollable?.layout();
		this.renderRows();
		this.scrollable?.layout();
		const row = this.row(index);
		if (!row) return;
		this.updateRowHeight(row, item, id);
	}

	getElementTop(index: number): number {
		if (this._items.length === 0) return 0;
		if (!this.isVirtualized) {
			let top = 0;
			for (let current = 0; current < index && current < this._items.length; current += 1) top += this.getElementHeight(current);
			return top;
		}
		if (index >= this._items.length) return this.rangeMap.size;
		return this.rangeMap.positionAt(Math.max(0, index));
	}

	getElementHeight(index: number): number {
		const item = this._items[index];
		if (item === undefined) return 0;
		const configured = this.heightOverrides.get(this.itemIds[index]!) ?? normalizeHeight(this.options.getHeight?.(item));
		if (configured !== undefined) return configured;
		const measured = this.row(index)?.getBoundingClientRect().height;
		return measured !== undefined && measured > 0 ? measured : DefaultRowHeight;
	}

	indexAt(position: number): number {
		if (this._items.length === 0) return -1;
		if (!this.isVirtualized) {
			let top = 0;
			for (let index = 0; index < this._items.length; index += 1) {
				top += this.getElementHeight(index);
				if (position < top) return index;
			}
			return this._items.length - 1;
		}
		return Math.min(Math.max(0, this.rangeMap.indexAt(position)), this._items.length - 1);
	}

	private itemHeight(item: T, index: number): number { return this.heightOverrides.get(this.itemIds[index]!) ?? normalizeHeight(this.options.getHeight?.(item)) ?? DefaultRowHeight; }
	private get isVirtualized(): boolean { return this.scrollable !== undefined && this.options.getHeight !== undefined; }
	private itemId(item: T, index: number): string { return this.options.getId?.(item) ?? String(index); }
	private setNumericAria(row: HTMLElement, name: string, value: number | undefined): void {
		if (row.getAttribute(name) === (value === undefined ? null : String(value))) return;
		if (value !== undefined) row.setAttribute(name, String(value));
		else row.removeAttribute(name);
	}
}

interface MutableDragAndDropData<T> extends DragAndDropData<T> {
	update(dataTransfer: DataTransfer | null): void;
}

interface ActiveListDragSession {
	readonly source: object;
	readonly data: DragAndDropData<unknown>;
}

let activeListDragSession: ActiveListDragSession | undefined;

class ListViewDragAndDrop<T> extends Disposable {
	private currentData: MutableDragAndDropData<T> | undefined;
	private canDrop = false;
	private feedbackIndexes: readonly number[] = [];
	private feedbackPosition: DragOverPosition = ListDragOverPosition.Over;
	private sourceRow: HTMLElement | undefined;
	private readonly dragLeave = this._register(new MutableDisposable<IDisposable>());
	private readonly autoScroll = this._register(new MutableDisposable<IDisposable>());
	private dragPointerY: number | undefined;

	constructor(private readonly view: ListView<T>, private readonly dnd: ListDragAndDrop<T>, private readonly getDragElements: (item: T, index: number) => readonly T[]) {
		super();
		this._register(addDisposableListener(view.element, 'dragstart', (event: DragEvent) => this.onDragStart(event)));
		this._register(addDisposableListener(view.element, 'dragover', (event: DragEvent) => this.onDragOver(event)));
		this._register(addDisposableListener(view.element, 'dragleave', (event: DragEvent) => this.onDragLeave(event)));
		this._register(addDisposableListener(view.element, 'drop', (event: DragEvent) => this.onDrop(event)));
		this._register(addDisposableListener(view.element, 'dragend', (event: DragEvent) => this.onDragEnd(event)));
		this._register(toDisposable(() => {
			this.cancelDragLeave();
			this.stopAutoScroll();
			this.clearFeedback();
			this.clearActiveSession();
		}));
	}

	private onDragStart(event: DragEvent): void {
		const index = this.view.getRowIndex(event);
		if (index === undefined) return;
		const item = this.view.items[index];
		if (item === undefined) return;
		const uri = this.dnd.getDragURI(item);
		if (uri === undefined) return;
		const elements = this.getDragElements(item, index);
		const data = new MutableElementDragAndDropData(DragAndDropDataKind.Internal, elements);
		this.currentData = data;
		activeListDragSession = { source: this, data: data as DragAndDropData<unknown> };
		this.sourceRow = this.view.row(index);
		this.sourceRow?.classList.add(DndCssClasses.Dragging);
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'copyMove';
			event.dataTransfer.setData(Mimes.uriList, uri);
			const label = this.dnd.getDragLabel?.(elements, event);
			if (label) event.dataTransfer.setData(DataTransfers.TEXT, label);
			data.update(event.dataTransfer);
		}
		this.dnd.onDragStart?.(data, event);
	}

	private onDragOver(event: DragEvent): void {
		this.cancelDragLeave();
		const data = this.resolveDragData(event.dataTransfer);
		const index = this.view.getRowIndex(event);
		const target = index === undefined ? undefined : this.view.items[index];
		const sector = this.targetSector(event, index);
		const result = this.dnd.onDragOver(data, target, index, sector, event);
		const reaction: ListDragOverReaction = typeof result === 'boolean' ? { accept: result } : result;
		this.canDrop = reaction.accept;
		if (!reaction.accept) {
			this.clearFeedback();
			this.stopAutoScroll();
			return;
		}
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = reaction.effect ?? 'move';
		this.applyFeedback(reaction.feedback ?? (index === undefined ? [-1] : [index]), reaction.position ?? ListDragOverPosition.Over);
		this.updateAutoScroll(event);
	}

	private onDragLeave(event: DragEvent): void {
		this.cancelDragLeave();
		const ownerWindow = this.view.element.ownerDocument.defaultView;
		if (!ownerWindow) {
			this.finishDragLeave(event);
			return;
		}
		this.dragLeave.value = disposableWindowTimeout(ownerWindow, () => {
			this.dragLeave.clear();
			this.finishDragLeave(event);
		}, 100);
	}

	private finishDragLeave(event: DragEvent): void {
		const data = this.currentData;
		if (data) {
			const index = this.view.getRowIndex(event);
			this.dnd.onDragLeave?.(data, index === undefined ? undefined : this.view.items[index], index, event);
		}
		this.canDrop = false;
		this.currentData = this.sourceRow ? this.currentData : undefined;
		this.clearFeedback();
		this.stopAutoScroll();
	}

	private onDrop(event: DragEvent): void {
		this.cancelDragLeave();
		const data = this.currentData;
		if (!this.canDrop || !data) {
			this.resetDropTarget();
			return;
		}
		event.preventDefault();
		data.update(event.dataTransfer);
		const index = this.view.getRowIndex(event);
		this.dnd.drop(data, index === undefined ? undefined : this.view.items[index], index, this.targetSector(event, index), event);
		this.resetDropTarget();
		activeListDragSession = undefined;
	}

	private onDragEnd(event: DragEvent): void {
		const wasSource = this.sourceRow !== undefined;
		this.cancelDragLeave();
		this.resetDropTarget();
		this.sourceRow?.classList.remove(DndCssClasses.Dragging);
		this.sourceRow = undefined;
		this.clearActiveSession();
		if (wasSource) this.dnd.onDragEnd?.(event);
	}

	private resolveDragData(dataTransfer: DataTransfer | null): MutableDragAndDropData<T> {
		if (!this.currentData) {
			const active = activeListDragSession;
			this.currentData = active
				? new MutableElementDragAndDropData(DragAndDropDataKind.External, active.data.elements as readonly T[], active.data.types, active.data.files)
				: new MutableNativeDragAndDropData<T>();
		}
		this.currentData.update(dataTransfer);
		return this.currentData;
	}

	private targetSector(event: DragEvent, index: number | undefined): DragTargetSector | undefined {
		if (index === undefined) return undefined;
		const row = this.view.row(index);
		if (!row) return undefined;
		const rect = row.getBoundingClientRect();
		if (!(rect.height > 0) || !Number.isFinite(event.clientY)) return ListDragTargetSector.CenterTop;
		const relative = Math.max(0, Math.min(0.999, (event.clientY - rect.top) / rect.height));
		if (relative < 0.25) return ListDragTargetSector.Top;
		if (relative < 0.5) return ListDragTargetSector.CenterTop;
		if (relative < 0.75) return ListDragTargetSector.CenterBottom;
		return ListDragTargetSector.Bottom;
	}

	private applyFeedback(indexes: readonly number[], position: DragOverPosition): void {
		const length = this.view.items.length;
		let normalized = [...new Set(indexes)].filter((index) => index >= -1 && index < length).sort((left, right) => left - right);
		if (normalized.includes(-1)) normalized = [-1];
		if (normalized.length > 1 && position !== ListDragOverPosition.Over) throw new TypeError('Multiple List drag feedback rows require the over position');
		if (position === ListDragOverPosition.After && normalized.length === 1 && normalized[0] !== -1 && normalized[0]! < length - 1) {
			normalized = [normalized[0]! + 1];
			position = ListDragOverPosition.Before;
		}
		if (equals(this.feedbackIndexes, normalized) && this.feedbackPosition === position) {
			return;
		}
		this.clearFeedback();
		this.feedbackIndexes = normalized;
		this.feedbackPosition = position;
		const className = feedbackClass(position);
		for (const index of normalized) {
			const target = index === -1 ? this.view.element : this.view.row(index);
			target?.classList.add(className);
			if (position === ListDragOverPosition.Over) target?.classList.add('drag-over');
		}
	}

	private clearFeedback(): void {
		const className = feedbackClass(this.feedbackPosition);
		for (const index of this.feedbackIndexes) {
			const target = index === -1 ? this.view.element : this.view.row(index);
			target?.classList.remove(className, 'drag-over');
		}
		this.feedbackIndexes = [];
		this.feedbackPosition = ListDragOverPosition.Over;
	}

	private resetDropTarget(): void {
		this.canDrop = false;
		this.currentData = this.sourceRow ? this.currentData : undefined;
		this.clearFeedback();
		this.stopAutoScroll();
	}

	private updateAutoScroll(event: DragEvent): void {
		this.dragPointerY = event.clientY;
		if (!Number.isFinite(this.dragPointerY) || this.autoScroll.value) return;
		this.scheduleAutoScroll();
	}

	private scheduleAutoScroll(): void {
		const ownerWindow = this.view.element.ownerDocument.defaultView;
		if (!ownerWindow) return;
		const callback = () => {
			this.autoScroll.clear();
			const pointerY = this.dragPointerY;
			const element = this.view.scrollElement;
			const rect = element.getBoundingClientRect();
			if (pointerY === undefined || !(rect.height > 0) || element.scrollHeight <= element.clientHeight) return;
			const edge = Math.min(35, rect.height / 2);
			const topDistance = pointerY - rect.top;
			const bottomDistance = rect.bottom - pointerY;
			let delta = 0;
			if (topDistance < edge) {
				delta = -Math.max(1, Math.ceil((edge - topDistance) * 0.4));
			} else if (bottomDistance < edge) {
				delta = Math.max(1, Math.ceil((edge - bottomDistance) * 0.4));
			}
			if (delta === 0) return;
			this.view.scrollBy(Math.max(-14, Math.min(14, delta)));
			this.scheduleAutoScroll();
		};
		this.autoScroll.value = scheduleAtNextAnimationFrame(ownerWindow, callback);
	}

	private stopAutoScroll(): void {
		this.autoScroll.clear();
		this.dragPointerY = undefined;
	}

	private cancelDragLeave(): void {
		this.dragLeave.clear();
	}

	private clearActiveSession(): void { if (activeListDragSession?.source === this) activeListDragSession = undefined; }
}

class MutableElementDragAndDropData<T> implements MutableDragAndDropData<T> {
	readonly elements: readonly T[];
	readonly types: string[];
	readonly files: File[];

	constructor(readonly kind: DragDataKind, elements: readonly T[], types: readonly string[] = [], files: readonly File[] = []) {
		this.elements = [...elements];
		this.types = [...types];
		this.files = [...files];
	}

	update(dataTransfer: DataTransfer | null): void {
		if (!dataTransfer) return;
		this.types.splice(0, this.types.length, ...Array.from(dataTransfer.types ?? []));
		this.files.splice(0, this.files.length, ...Array.from(dataTransfer.files ?? []));
	}
}

class MutableNativeDragAndDropData<T> implements MutableDragAndDropData<T> {
	readonly kind = DragAndDropDataKind.Native;
	readonly elements: readonly T[] = [];
	readonly types: string[] = [];
	readonly files: File[] = [];

	update(dataTransfer: DataTransfer | null): void {
		if (!dataTransfer) return;
		this.types.splice(0, this.types.length, ...Array.from(dataTransfer.types ?? []));
		this.files.splice(0, this.files.length, ...Array.from(dataTransfer.files ?? []));
	}
}

function feedbackClass(position: DragOverPosition): string {
	if (position === ListDragOverPosition.Before) return DndCssClasses.DropBefore;
	if (position === ListDragOverPosition.After) return DndCssClasses.DropAfter;
	return DndCssClasses.DropTarget;
}

function normalizeHeight(value: number | undefined): number | undefined { return isFiniteNumber(value) && value > 0 ? value : undefined; }

let listSequence = 1;
