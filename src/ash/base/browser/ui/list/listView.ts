import { DragAndDropDataKind, type DragAndDropData } from '../../dnd.js';
import { addDisposableListener, isNode, h } from '../../dom.js';
import { equals } from '../../../common/arrays.js';
import { Emitter, type Event } from '../../../common/event.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { Mimes } from '../../../common/mime.js';
import { isFiniteNumber } from '../../../common/numbers.js';
import { getRevealOffset, getVisibleRange, type RangeGeometry, type VirtualRange } from '../../../common/virtualizer.js';
import { disposableWindowTimeout, scheduleAtNextAnimationFrame } from '../../scheduler.js';
import { observeResize } from '../../observer.js';
import { setAriaAttribute, setRole } from '../aria/aria.js';
import { applyDragImage, DragPreview, DropFeedback, setDraggable, setDragging, setPointerCursor, type DropTarget } from '../dnd/dnd.js';
import { PointerDragAndDrop, trackPointerReorder } from '../dnd/pointerDnd.js';
import { ScrollableElement } from '../scrollbar/scrollableElement.js';
import { RangeMap } from './rangeMap.js';
import { RowCache, type IRow } from './rowCache.js';
import { CombinedSpliceable } from './splice.js';
import {
	ListDragOverEffectPosition, ListDragTargetSector,
	type IListRenderer, type ListAccessibilityProvider, type ListDragAndDrop,
	type DynamicListOptions, type IListViewportAnchor,
	type ListDragOverReaction, type ListInsertionPosition, type ListReorder, type ListRowReorder,
	type ListDragTargetSector as DragTargetSector,
} from './list.js';

const nativeControlSelector = 'button, a, summary, textarea, input, select, audio, video, [tabindex="0"], [contenteditable="true"]';

interface ListInsertion {
	readonly index: number;
	readonly position: ListInsertionPosition;
	readonly cell?: HTMLElement;
}

interface PointerDrop extends ListInsertion {
	drop(): void;
}

interface ListViewReorder extends ListReorder {
	getDragHandle(index: number): HTMLElement | undefined;
	/** A wrapping layout resolves the column within the row that ListView hit. */
	getCellInsertion?(row: number, event: MouseEvent): ListInsertion | undefined;
}

interface ListRangeReorder extends ListRowReorder<number> {
	getRangeEnd(index: number): number;
	onHover(index: number | undefined, event?: MouseEvent): void;
}

export interface ListViewOptions<T> {
	readonly ariaLabel?: string;
	readonly role?: 'listbox' | 'tree' | 'rowgroup';
	/** Lets a list size to its rows, up to the scroll container's CSS max-height. */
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
	/** A fixed height enables viewport virtualization; omit it for content-sized rows. */
	readonly getHeight?: (item: T) => number;
	readonly dnd?: ListDragAndDrop<T>;
	readonly reorder?: ListViewReorder | ListRangeReorder;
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
	readonly scrollable?: ScrollableElement;
	private paddingTop = 0;
	private selectionStart?: string;
	private readonly dynamic?: DynamicListOptions<T>;
	private readonly gaps = new Map<number, { end: number; element: HTMLDivElement; }>();
	private readonly mounted = new Map<string, HTMLElement>();
	private readonly rowIds = new WeakMap<Element, string>();
	private range?: VirtualRange;
	private pins: readonly number[] = [];
	private buffered = false;
	private observer?: ResizeObserver;
	private nativeHeight = Infinity;
	private measuredWidth?: number;
	private estimates?: number[];
	private readonly options: Omit<ListViewOptions<T>, 'renderItem'> | TemplateListViewOptions<T>;
	private readonly _onDidScroll = this._register(new Emitter<number>());
	private readonly _onDidRenderRows = this._register(new Emitter<void>());
	private readonly heightOverrides = new Map<string, number>();
	private readonly renderedRows = new Map<string, ListRow<T>>();
	private readonly retainedRows = new Map<string, ListRow<T>>();
	private readonly itemIndexes = new Map<string, number>();
	private _items: readonly T[] = [];
	private itemIds: readonly string[] = [];
	private readonly rangeMap = new RangeMap();
	private readonly rowCache?: RowCache<T>;
	private readonly dragAndDrop?: ListViewDragAndDrop<T>;
	private readonly rowTemplates = new WeakMap<HTMLDivElement, IRow>();
	private readonly renderers = new Map<string, IListRenderer<T, any>>();
	private readonly spliceable: CombinedSpliceable<{ readonly item: T; readonly id: string; }>;

	readonly onDidScroll: Event<number> = this._onDidScroll.event;
	readonly onDidRenderRows: Event<void> = this._onDidRenderRows.event;

	constructor(container: HTMLElement, options: ListViewOptions<T> | TemplateListViewOptions<T> | DynamicListOptions<T>) {
		super();
		this.options = options;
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
					if (this.estimates) {
						// Measuring a visible row should never rescan the content of offscreen items.
						this.estimates = [...this.estimates.slice(0, start),
						...inserted.map(entry => normalizeHeight(options.getHeight?.(entry.item)) ?? DefaultRowHeight),
						...this.estimates.slice(start + deleteCount)];
					}
					if (options.getId) {
						this.rangeMap.splice(start, deleteCount, inserted.map((entry, offset) => ({ size: this.itemHeight(entry.item, start + offset) })));
					} else {
						this.rangeMap.splice(0, this.rangeMap.count, this._items.map((item, index) => ({ size: this.itemHeight(item, index) })));
					}
				},
			},
		]);
		if ('supportDynamicHeights' in options) {
			this.dynamic = options;
			if (options.viewport) {
				if (container.localName !== 'div') throw new TypeError('A hosted list requires a div content element');
				this.element = container as HTMLDivElement;
				this.domNode = options.viewport;
				this._register(addDisposableListener(this.domNode, 'scroll', () => this._onDidScroll.fire(this.scrollTop)));
			} else {
				this.scrollable = this._register(new ScrollableElement(container, {
					direction: 'vertical', vertical: 'auto', tabIndex: -1, scrollbarTabStop: false,
				}));
				this.element = this.scrollable.contentElement;
				this.domNode = this.scrollable.element;
				this._register(this.scrollable.onDidScroll(event => {
					if (!options.getScrollTop && Number.isFinite(this.nativeHeight)) this.layout(this.nativeHeight);
					this._onDidScroll.fire(event.current.top);
				}));
			}
			if (options.ariaLabel) setAriaAttribute(this.element, 'label', options.ariaLabel);
			if (options.getId) this.estimates = [];
			if (options.userSelection && options.onDidChangePinnedRows) {
				this.trackSelection(options.onDidChangePinnedRows);
			}
			this._register(toDisposable(() => this.clearNativeRows()));
			return;
		}
		this.element = h(ownerDocument, 'div');
		this.element.className = 'ash-list';
		this.element.id = `ash-list-${listSequence++}`;
		if ('renderers' in options) {
			for (const renderer of options.renderers) this.renderers.set(renderer.templateId, renderer);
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
			this.renderers.set(renderer.templateId, renderer);
		}
		this.rowCache = this._register(new RowCache(this.renderers, ownerDocument));
		setRole(this.element, options.role ?? 'listbox');
		if (options.ariaLabel) setAriaAttribute(this.element, 'label', options.ariaLabel);
		if (options.domFocusable === true) this.element.tabIndex = 0;
		this.element.style.overflow = 'visible';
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
		this._register(toDisposable(() => this.element.remove()));
		this._register(toDisposable(() => {
			for (const [id, rendered] of [...this.renderedRows]) this.removeRenderedRow(id, rendered);
			this.clearRetainedRows();
		}));
		this._register(this.scrollable.onDidScroll(event => {
			if (this.isVirtualized) this.renderRows('scroll');
			this._onDidScroll.fire(event.current.top);
		}));
		this._register(observeResize([this.domNode], () => {
			this.scrollable?.layout();
			this.renderRows('viewport');
		}));
		if (options.dnd || options.reorder) this.dragAndDrop = this._register(new ListViewDragAndDrop(this, options.dnd, options.reorder, options.getDragElements ?? ((item) => [item])));
	}

	updateOptions(options: Pick<ListViewOptions<T>, 'smoothScrolling'>): void {
		if (options.smoothScrolling !== undefined) this.scrollable?.updateOptions({ mouseWheelSmoothScroll: options.smoothScrolling });
	}

	get contentHeight(): number { return this.rangeMap.size; }
	get geometry(): RangeGeometry { return this.rangeMap; }

	get measurements(): readonly [string, number][] { return [...this.heightOverrides]; }

	/** Measure the mounted native rows once after the renderer has committed its content. */
	layoutViewport(anchor?: 'bottom' | IListViewportAnchor): void {
		const measure = () => {
			if (!this.dynamic || !Number.isFinite(this.nativeHeight) || !this.scrollElement.clientHeight) return;
			const win = this.element.ownerDocument.defaultView!;
			const style = win.getComputedStyle(this.element);
			this.paddingTop = parseFloat(style.paddingTop) || 0;
			const width = this.element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
			if (width <= 0) return;
			const measurements: [string, number][] = [];
			for (const [id, row] of this.mounted) {
				const height = row.getBoundingClientRect().height;
				if (height > 0) measurements.push([id, height + (parseFloat(win.getComputedStyle(row).marginBottom) || 0)]);
			}
			this.measureRows(width, measurements);
		};
		if (anchor === 'bottom') {
			this.withScrollAnchorAtBottom(measure);
			return;
		}
		measure();
		this.scrollable?.layout();
		if (!anchor) return;
		const index = this.resolveIndex(anchor.id);
		if (index === undefined) return;
		const row = this.row(index);
		const top = row ? row.getBoundingClientRect().top - this.element.getBoundingClientRect().top : this.getElementTop(index);
		this.scrollTop = top - anchor.viewportTop;
	}

	private trackSelection(changed: () => void): void {
		const document = this.element.ownerDocument;
		this._register(addDisposableListener<PointerEvent>(this.element, 'pointerdown', event => {
			if (!Number.isFinite(this.nativeHeight) || event.button !== 0 || event.pointerType !== 'mouse') return;
			if ((event.target as Element).closest(nativeControlSelector)) return;
			const index = this.getRowIndex(event);
			if (index !== undefined) this.selectionStart = this.itemIds[index] ?? String(index);
		}));
		const endSelection = () => {
			if (this.selectionStart === undefined) return;
			this.selectionStart = undefined;
			changed();
		};
		this._register(addDisposableListener(document, 'pointerup', endSelection));
		this._register(addDisposableListener(document, 'pointercancel', endSelection));
		this._register(addDisposableListener(document, 'selectionchange', () => {
			if (Number.isFinite(this.nativeHeight)) changed();
		}));
	}

	/** Batch one frame of measured heights. Changing the wrapping width invalidates offscreen rows too. */
	measureRows(width: number | undefined, measurements: readonly [string, number][]): boolean {
		let changed = this.measuredWidth !== width;
		if (changed) {
			this.measuredWidth = width;
			this.heightOverrides.clear();
		}
		for (const [id, height] of measurements) {
			if (this.resolveIndex(id) === undefined || !normalizeHeight(height) || this.heightOverrides.get(id) === height) continue;
			this.heightOverrides.set(id, height);
			changed = true;
		}
		if (changed) this.remeasureRows(index => this.itemHeight(this._items[index]!, index));
		return changed;
	}

	/** Refresh native rows in order so the delegate can read offsets of earlier rows. */
	remeasureRows(sizeAt: (index: number) => number): void {
		if (!this.dynamic) throw new Error('Expected a dynamic ListView');
		this.rangeMap.remeasure(sizeAt);
		this.resizeGaps();
	}

	private indexOfTarget(target: Element): number | undefined {
		let row: Element | null = target;
		while (row && row.parentElement !== this.element) row = row.parentElement;
		const id = row ? this.rowIds.get(row) : undefined;
		return id !== undefined && this.mounted.get(id) === row ? this.resolveIndex(id) : undefined;
	}

	private invalidateRange(): void {
		this.range = undefined;
		this.buffered = false;
	}

	private observeRows(enabled: boolean): void {
		if (!enabled) {
			this.observer?.disconnect();
			this.observer = undefined;
			return;
		}
		const Resize = this.element.ownerDocument.defaultView?.ResizeObserver;
		if (this.observer || !Resize || !this.dynamic!.onDidResize) return;
		this.observer = new Resize(this.dynamic!.onDidResize);
		this.observer.observe(this.scrollElement);
		for (const row of this.mounted.values()) this.observer.observe(row, { box: 'border-box' });
	}

	private offset(index: number): number {
		return index === this.rangeMap.count ? this.rangeMap.size : this.rangeMap.positionAt(index);
	}

	private resizeGaps(): void {
		this.buffered = false;
		if (!this.range) return;
		for (const [start, gap] of this.gaps) this.sizeGap(gap.element, start, gap.end);
	}

	private sizeGap(element: HTMLElement, start: number, end: number): void {
		const height = (this.offset(end) - this.offset(start)) + 'px';
		if (element.style.height !== height) element.style.height = height;
	}

	private nativeRange(height: number, options: DynamicListOptions<T>): VirtualRange {
		const previous = this.range;
		const count = this.rangeMap.count;
		const top = (options.getScrollTop?.() ?? this.scrollTop) - this.paddingTop;
		const overscan = options.overscan?.() ?? 0;
		const neighbors = options.neighbors?.() ?? 0;
		// Keep keyboard neighbors outside the pixel buffer, even beside a very tall row.
		if (this.buffered && previous && (previous.start === 0 || this.offset(previous.start + neighbors) <= top - overscan / 3)
			&& (previous.end === count || this.offset(previous.end - neighbors) >= top + height + overscan / 3)) return previous;
		const range = getVisibleRange(this.rangeMap, top, height, { pixels: overscan, items: neighbors });
		return count && range.start === count ? { start: count - 1, end: count } : range;
	}

	private pinnedRows(range: VirtualRange, options: DynamicListOptions<T>, additionalRows?: Iterable<number>): number[] {
		if (!this.mounted.size && !additionalRows) return [];
		const doc = this.element.ownerDocument;
		const active = doc.activeElement;
		const selection = options.userSelection ? doc.getSelection() : null;
		const selecting = selection && !selection.isCollapsed;
		const origin = this.selectionStart;
		const dragStart = origin === undefined ? undefined : this.resolveIndex(origin);
		let anchor = dragStart;
		let extent: number | undefined;
		const pins = new Set<number>();
		const retain = (index: number, neighbors = 0) => {
			for (let i = Math.max(0, index - neighbors); i <= Math.min(this.rangeMap.count - 1, index + neighbors); i++) {
				if (i < range.start || i >= range.end) pins.add(i);
			}
		};
		// An offscreen owner of visible content may have never been mounted.
		if (additionalRows) for (const index of additionalRows) {
			if (Number.isInteger(index)) retain(index);
		}
		for (const [id, row] of this.mounted) {
			const index = this.resolveIndex(id);
			if (index === undefined) continue;
			if (row.contains(active)) retain(index, options.focusNeighbors);
			else if (options.keepMounted?.(id)) retain(index);
			if (selecting) {
				if (anchor === undefined && row.contains(selection.anchorNode)) anchor = index;
				if (row.contains(selection.focusNode)) extent = index;
			}
		}
		if (anchor !== undefined || extent !== undefined) {
			// A drag may reach the viewport edge before the browser moves the selection endpoint.
			const first = anchor ?? range.start;
			const last = extent ?? first;
			const start = Math.min(first, last, dragStart === undefined ? first : range.start);
			const end = Math.max(first, last, dragStart === undefined ? last : range.end - 1);
			for (let index = start; index <= end; index++) retain(index, options.focusNeighbors);
		}
		return [...pins].sort((a, b) => a - b);
	}

	private layoutNativeRows(options: DynamicListOptions<T>, height: number, onScroll: boolean): void {
		if (height === 0) {
			this.clearNativeRows();
			return;
		}
		const items = this._items;
		const ids = this.itemIds;
		const exact = options.getRenderRange?.();
		const virtual = !!exact || Number.isFinite(height);
		const range = exact ?? (virtual ? this.nativeRange(height, options) : { start: 0, end: items.length });
		if (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 || range.start > range.end || range.end > items.length) {
			throw new RangeError('Invalid List render range');
		}
		this.observeRows(virtual);
		const pins = virtual ? this.pinnedRows(range, options, exact?.additionalRows) : [];
		this.buffered = virtual && !exact;
		if (virtual && onScroll && this.range?.start === range.start && this.range.end === range.end && equals(pins, this.pins)) return;
		const indexes: number[] = [];
		for (const index of pins) if (index < range.start) indexes.push(index);
		for (let index = range.start; index < range.end; index++) indexes.push(index);
		for (const index of pins) if (index >= range.end) indexes.push(index);
		const pinned = new Set(pins);
		const retired = [...this.mounted.keys()].filter(id => {
			const index = this.resolveIndex(id);
			return index === undefined || (index < range.start || index >= range.end) && !pinned.has(index);
		});
		this.removeNativeRows(options, retired);

		const gaps = new Set<number>();
		let start = 0;
		const gapTo = (end: number) => {
			if (start === end) return;
			const element = this.gaps.get(start)?.element ?? h(this.element.ownerDocument, 'div', {
				className: 'ash-list-gap', attributes: { 'aria-hidden': 'true' },
			});
			this.sizeGap(element, start, end);
			this.gaps.set(start, { end, element });
			gaps.add(start);
		};
		for (const index of indexes) {
			gapTo(index);
			start = index + 1;
		}
		gapTo(items.length);
		for (const [index, gap] of this.gaps) {
			if (gaps.has(index)) continue;
			gap.element.remove();
			this.gaps.delete(index);
		}

		// Leave retained rows in place to preserve native focus and selection.
		let next = this.element.firstChild;
		const place = (element: HTMLElement) => {
			if (element !== next) {
				options.beforeLayout?.();
				this.element.insertBefore(element, next);
			}
			next = element.nextSibling;
		};
		start = 0;
		for (const index of indexes) {
			if (start !== index) place(this.gaps.get(start)!.element);
			start = index + 1;
			const id = ids[index] ?? String(index);
			const item = items[index]!;
			const previous = this.mounted.get(id);
			const after = previous && previous === next ? previous.nextSibling : next;
			const row = options.renderRow(item, index, { onScroll });
			if (!row) continue;
			if (row !== previous) {
				if (previous) {
					this.observer?.unobserve(previous);
					previous.remove();
				}
				next = after;
				this.mounted.set(id, row);
				this.rowIds.set(row, id);
				this.observer?.observe(row, { box: 'border-box' });
			}
			place(row);
			if (row !== previous) options.onDidMount?.(item);
		}
		if (start < items.length) place(this.gaps.get(start)!.element);
		this.range = range;
		this.pins = pins;
		this._onDidRenderRows.fire();
	}

	private removeNativeRows(options: DynamicListOptions<T>, ids: string[]): void {
		if (!ids.length) return;
		options.beforeLayout?.();
		options.beforeRemove?.(ids);
		for (const id of ids) {
			const row = this.mounted.get(id)!;
			this.observer?.unobserve(row);
			options.disposeItem(id);
			row.remove();
			this.mounted.delete(id);
		}
	}

	private clearNativeRows(): void {
		this.observeRows(false);
		this.removeNativeRows(this.dynamic!, [...this.mounted.keys()]);
		for (const gap of this.gaps.values()) gap.element.remove();
		this.gaps.clear();
		this.invalidateRange();
		this.pins = [];
	}

	withScrollAnchorAtBottom(update: () => void): void {
		update();
		this.scrollElement.scrollTop = this.scrollElement.scrollHeight;
		this.scrollable?.layout();
	}

	get items(): readonly T[] { return this._items; }
	indexOfId(id: string): number { return this.resolveIndex(id) ?? -1; }
	private resolveIndex(id: string): number | undefined {
		if (this.options.getId) return this.itemIndexes.get(id);
		const index = Number(id);
		return Number.isInteger(index) && index >= 0 && index < this._items.length && String(index) === id ? index : undefined;
	}
	clearRetainedRows(): void {
		for (const retained of this.retainedRows.values()) this.releaseRow(retained.row, retained.item, retained.index);
		this.retainedRows.clear();
	}

	layout(height: number): void {
		if (this.dynamic) {
			if (!Number.isFinite(height) || height === 0) this.selectionStart = undefined;
			if (this.scrollable && Number.isFinite(height) && !Number.isFinite(this.nativeHeight)) {
				this.paddingTop = parseFloat(this.element.ownerDocument.defaultView!.getComputedStyle(this.element).paddingTop) || 0;
			}
			this.nativeHeight = height;
			this.layoutNativeRows(this.dynamic, height, !!this.range && Number.isFinite(height));
			return;
		}
		this.domNode.style.height = `${height}px`;
		if (!this.scrollable) return;
		this.scrollable.layout();
		this.renderRows();
		this.scrollable.layout();
	}

	set items(items: readonly T[]) {
		if (this.dynamic && this._items === items) return;
		this.splice(0, this._items.length, items);
	}

	splice(start: number, deleteCount: number, elements: readonly T[] = []): readonly T[] {
		if (!Number.isInteger(start) || start < 0 || start > this._items.length) {
			throw new RangeError(`Invalid List splice position: ${start}`);
		}
		if (!Number.isInteger(deleteCount) || deleteCount < 0) {
			throw new RangeError('List deleteCount must be a non-negative integer');
		}
		this.dragAndDrop?.onWillSplice();
		const boundedDeleteCount = Math.min(deleteCount, this._items.length - start);
		if (this.dynamic && !boundedDeleteCount && !elements.length) {
			this.invalidateRange();
			return [];
		}
		const deleteEnd = start + boundedDeleteCount;
		const deleted = this._items.slice(start, start + boundedDeleteCount);
		const getId = this.options.getId;
		if (this.dynamic && !getId) {
			// Positional rows need neither an ID table nor an estimate object for every empty line.
			this._items = start === 0 && deleteEnd === this._items.length
				? elements : [...this._items.slice(0, start), ...elements, ...this._items.slice(deleteEnd)];
			for (const id of this.heightOverrides.keys()) if (Number(id) >= start) this.heightOverrides.delete(id);
			this.rangeMap.remeasure(index => this.itemHeight(this._items[index]!, index), this._items.length);
			this.invalidateRange();
			return deleted;
		}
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

		if (this.dynamic || !this.scrollable) {
			// Keep a complete input snapshot so repeated viewport passes can skip unchanged items.
			if (start === 0 && elements.length === this._items.length) this._items = elements;
			this.invalidateRange();
			for (const id of this.heightOverrides.keys()) if (!this.itemIndexes.has(id)) this.heightOverrides.delete(id);
			return deleted;
		}
		if (this.isVirtualized) {
			this.element.style.height = `${this.rangeMap.size}px`;
		}
		this.scrollable.layout();
		this.renderRows();
		if (!this.isVirtualized) {
			this.scrollable.layout();
		}
		return deleted;
	}

	rerender(index?: number): void {
		if (this.dynamic) {
			this.layoutNativeRows(this.dynamic, this.nativeHeight, false);
			return;
		}
		if (index === undefined) {
			this.renderRows();
			return;
		}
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
		this.rowCache?.transact(() => {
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
				const draggable = this.dragAndDrop?.isDraggable(item) ?? false;
				if (row.draggable !== draggable) setDraggable(row, draggable);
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
		const template = this.rowCache!.alloc(templateId).row;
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
			setDraggable(row, this.dragAndDrop?.isDraggable(item) ?? false);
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
			this.rowCache!.release(template);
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

	private renderRange(): VirtualRange {
		if (!this.isVirtualized) return { start: 0, end: this._items.length };
		const viewport = this.scrollable!.state;
		if (viewport.height <= 0) return { start: 0, end: 0 };
		// Clamp to a real row before adding neighbors when content shrinks during a scroll.
		const rows = { count: this._items.length, indexAt: (position: number) => this.indexAt(position) };
		return getVisibleRange(rows, viewport.top, viewport.height,
			this.options.overscanRows === undefined ? { pixels: 200 } : { items: this.options.overscanRows });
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
		const id = this.itemIds[index] ?? String(index);
		return this.dynamic ? this.mounted.get(id) : this.renderedRows.get(id)?.row;
	}

	/** Intersect a logical range with the mounted rows, in visual order. */
	rowsInRange(start: number, end: number): HTMLElement[] {
		const visible = this.renderRange();
		const rows: HTMLElement[] = [];
		for (let index = Math.max(start, visible.start); index < Math.min(end, visible.end); index++) {
			const row = this.row(index);
			if (row) rows.push(row);
		}
		return rows;
	}

	hasUnrenderedNeighbor(id: string, direction: 'previous' | 'next'): boolean {
		const index = this.indexOfId(id);
		if (index < 0) return false;
		const neighbor = index + (direction === 'previous' ? -1 : 1);
		return neighbor >= 0 && neighbor < this._items.length && !this.row(neighbor);
	}

	get scrollTop(): number { return this.scrollable?.state.top ?? this.domNode.scrollTop; }
	set scrollTop(top: number) {
		if (this.scrollable) this.scrollable.scrollTo(this.scrollable.state.left, top);
		else this.domNode.scrollTop = top;
	}
	get renderHeight(): number { return this.scrollable?.state.height ?? this.domNode.clientHeight; }

	reveal(index: number, relativeTop?: number): void {
		if (index < 0 || index >= this._items.length) return;
		if (!this.isVirtualized) {
			const row = this.row(index);
			if (row) this.scrollable?.reveal(row);
			return;
		}
		// A recently shown list may still have the scroll bounds of its hidden viewport.
		this.scrollable?.layout();
		const top = this.getElementTop(index);
		const height = this.getElementHeight(index);
		const target = relativeTop === undefined
			? getRevealOffset(this.scrollTop, this.renderHeight, top, top + height, 'direction')
			: top - relativeTop * (this.renderHeight - height);
		if (relativeTop !== undefined || target !== this.scrollTop) this.scrollTop = target;
		// Scrolling can be clamped or coalesced. Reveal still needs the row before a caller can focus it.
		if (this.dynamic && this.scrollable && !this.row(index)) this.layout(this.nativeHeight);
	}

	get scrollElement(): HTMLElement { return this.scrollable?.scrollableElement ?? this.domNode; }
	scrollBy(delta: number): void {
		if (this.scrollable) this.scrollable.scrollBy(0, delta);
		else this.domNode.scrollTop += delta;
	}

	getRowIndex(event: Pick<globalThis.Event, 'target'>): number | undefined {
		if (!isNode(event.target) || event.target.nodeType !== 1) return undefined;
		if (this.dynamic) return this.indexOfTarget(event.target as Element);
		const row = (event.target as Element).closest<HTMLElement>('.ash-list-row');
		if (!row || row.parentElement !== this.element) return undefined;
		const index = Number(row.dataset.index);
		return Number.isInteger(index) ? index : undefined;
	}

	/** Read the first or last visible native row, including a row represented by a gap. */
	getViewportAnchor(edge: 'top' | 'bottom'): IListViewportAnchor | undefined {
		const viewport = this.scrollElement;
		if (Number.isFinite(this.nativeHeight)) {
			const top = viewport.scrollTop;
			const index = this.indexAt(edge === 'top' ? top : top + Math.max(0, viewport.clientHeight - 1));
			if (index < 0) return undefined;
			return { id: this.itemIds[index] ?? String(index), viewportTop: this.getElementTop(index) - top };
		}
		const bounds = viewport.getBoundingClientRect();
		const rows = this.element.children;
		let low = 0;
		let high = rows.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (rows[middle]!.getBoundingClientRect().bottom <= bounds.top) low = middle + 1;
			else high = middle;
		}
		let anchor: IListViewportAnchor | undefined;
		for (let i = low; i < rows.length; i++) {
			const row = rows[i]!;
			const rect = row.getBoundingClientRect();
			if (rect.top >= bounds.bottom) break;
			const id = this.rowIds.get(row);
			if (id !== undefined && rect.bottom > bounds.top) {
				anchor = { id, viewportTop: rect.top - bounds.top };
				if (edge === 'top') break;
			}
		}
		return anchor;
	}

	/** Reflow a virtual list around a row without replacing its items, DOM or focus. */
	updateElementHeights(anchor: { index: number; offset: number; left: number; }): ScrollableElement['state'] | undefined {
		if (this.dynamic || !this.isVirtualized || !this.scrollable) return;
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
		const id = this.itemIds[index] ?? String(index);
		if (height === undefined) this.heightOverrides.delete(id);
		else {
			const normalized = normalizeHeight(height);
			if (normalized === undefined) throw new RangeError('List row height must be a positive finite number');
			this.heightOverrides.set(id, normalized);
		}
		this.rangeMap.splice(index, 1, [{ size: this.itemHeight(item, index) }]);
		if (this.dynamic || !this.scrollable) {
			this.resizeGaps();
			return;
		}
		this.scrollable.layout();
		this.renderRows();
		this.scrollable.layout();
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
		if (this.dynamic && this.scrollable && !Number.isFinite(this.nativeHeight)) {
			const row = this.row(index);
			if (row) return row.getBoundingClientRect().top - this.scrollElement.getBoundingClientRect().top + this.scrollElement.scrollTop;
		}
		return this.paddingTop + this.offset(Math.min(this._items.length, Math.max(0, index)));
	}

	getElementHeight(index: number): number {
		const item = this._items[index];
		if (item === undefined) return 0;
		if (this.dynamic) return this.measuredHeight(index);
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
		return Math.min(Math.max(0, this.rangeMap.indexAt(position - this.paddingTop)), this._items.length - 1);
	}

	private itemHeight(item: T, index: number): number {
		const override = this.heightOverrides.size ? this.heightOverrides.get(this.itemIds[index] ?? String(index)) : undefined;
		return override ?? this.estimates?.[index] ?? normalizeHeight(this.options.getHeight?.(item)) ?? DefaultRowHeight;
	}
	private get isVirtualized(): boolean { return this.options.getHeight !== undefined; }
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
	readonly feedback: DisposableStore;
	readonly data: DragAndDropData<unknown>;
}

let activeListDragSession: ActiveListDragSession | undefined;

class ListViewDragAndDrop<T> extends Disposable {
	private currentData: MutableDragAndDropData<T> | undefined;
	private canDrop = false;
	private readonly receiver = this._register(new DropFeedback());
	private readonly reorder = this._register(new MutableDisposable<IDisposable>());
	private isSource = false;
	private readonly dragLeave = this._register(new MutableDisposable<IDisposable>());
	private readonly autoScroll = this._register(new MutableDisposable<IDisposable>());
	private dragPointerY: number | undefined;

	constructor(private readonly view: ListView<T>, private readonly dnd: ListDragAndDrop<T> | undefined, reorder: ListViewOptions<T>['reorder'], private readonly getDragElements: (item: T, index: number) => readonly T[]) {
		super();
		if (reorder) {
			if ('getRangeEnd' in reorder) this.registerRowDrag(reorder);
			else this._register(addDisposableListener(view.element, 'pointerdown', event => this.press(reorder, event)));
		}
		if (!dnd) return;
		this._register(addDisposableListener(view.element, 'dragstart', (event: DragEvent) => this.onDragStart(event)));
		this._register(addDisposableListener(view.element, 'dragover', (event: DragEvent) => this.onDragOver(event)));
		this._register(addDisposableListener(view.element, 'dragleave', (event: DragEvent) => this.onDragLeave(event)));
		this._register(addDisposableListener(view.element, 'drop', (event: DragEvent) => this.onDrop(event)));
		this._register(addDisposableListener(view.element, 'dragend', (event: DragEvent) => this.onDragEnd(event)));
		this._register(toDisposable(() => {
			this.cancelDragLeave();
			this.stopAutoScroll();
			this.receiver.clear();
			this.clearActiveSession();
		}));
	}

	isDraggable(item: T): boolean { return this.dnd?.getDragURI(item) !== undefined; }

	onWillSplice(): void {
		// Only the custom preview uses flat indexes. Row drags follow their source by ID.
		this.reorder.clear();
	}

	private registerRowDrag(dnd: ListRangeReorder): void {
		const controller = dnd.pointerDragAndDrop ?? this._register(new PointerDragAndDrop());
		const viewport = this.view.domNode;
		this._register(controller.registerSource(this.view.element, down => {
			if (down.pointerType === 'touch') return;
			const index = this.view.getRowIndex(down);
			if (index === undefined) return;
			const handle = dnd.getDragHandle(index);
			if (!handle || !isNode(down.target) || !handle.contains(down.target)) return;
			const id = this.view.row(index)!.dataset.listId!;
			const options = dnd.getDragOptions?.(index);
			return {
				handle: viewport, deferCapture: true, data: options?.data,
				onDragStart: (lifetime, refresh) => this.liftRows(controller, dnd, id, down, options?.axis ?? 'vertical', lifetime, refresh),
			};
		}));
	}

	private liftRows(controller: PointerDragAndDrop, dnd: ListRangeReorder, id: string, down: PointerEvent, axis: 'vertical' | 'both', lifetime: DisposableStore, refresh: () => void): DragPreview | undefined {
		const view = this.view;
		const viewport = view.domNode;
		let start = view.indexOfId(id);
		if (start < 0 || !view.row(start)) return;
		const vertical = axis === 'vertical';
		let end = dnd.getRangeEnd(start);
		const lifted = () => view.rowsInRange(start, vertical ? end : start + 1);
		const preview = DragPreview.forRows(viewport, lifted(), down, axis);
		let mounted = view.row(start);
		setDragging(mounted, true);
		if (vertical) viewport.classList.add('ash-list-reordering');
		let displaced: readonly HTMLElement[] = [];
		let slot: number | undefined;
		const shift = (next: number | undefined) => {
			if (!vertical || slot === next) return;
			for (const row of displaced) row.style.removeProperty('translate');
			slot = next;
			displaced = [];
			if (next === undefined) return;
			const height = view.getElementTop(end) - view.getElementTop(start);
			displaced = next < start ? view.rowsInRange(next, start) : view.rowsInRange(end, next);
			for (const row of displaced) row.style.translate = '0 ' + (next < start ? height : -height) + 'px';
		};
		let drop: (() => void) | undefined;
		const leave = () => {
			drop = undefined;
			dnd.onHover(undefined);
			this.stopAutoScroll();
			shift(undefined);
		};
		lifetime.add(toDisposable(() => {
			leave();
			setDragging(mounted, false);
			if (vertical) viewport.classList.remove('ash-list-reordering');
		}));
		lifetime.add(view.onDidRenderRows(() => {
			start = view.indexOfId(id);
			if (start < 0) return lifetime.dispose();
			end = dnd.getRangeEnd(start);
			setDragging(mounted, false);
			mounted = view.row(start);
			setDragging(mounted, true);
			preview.setRows(lifted());
			shift(undefined);
			refresh();
		}));
		lifetime.add(view.onDidScroll(refresh));
		lifetime.add(controller.registerTarget(viewport, {
			onDragOver: event => {
				// Shifted branches use their logical positions. Free-moving rows use the painted hit target.
				let index = vertical ? view.indexAt(event.clientY - view.element.getBoundingClientRect().top) : view.getRowIndex(event);
				if (index === undefined || index < 0) {
					leave();
					return false;
				}
				// The insertion gap above a heading belongs to the preceding row.
				if (!vertical && index > 0 && event.clientY < view.row(index)!.getBoundingClientRect().top) index--;
				const overSource = index >= start && index < end;
				const sector = this.targetSector(event, index, vertical ? dnd : undefined);
				const target = !overSource && sector ? dnd.resolveDrop(start, index, sector) : undefined;
				if (overSource || target) this.updateAutoScroll(event);
				else this.stopAutoScroll();
				drop = target?.drop;
				dnd.onHover(target?.autoExpand ? index : undefined, event.browserEvent);
				const edge = target?.feedbackIndex ?? index;
				shift(!target || target.position === 'over' ? undefined : target.position === 'before' ? edge : edge + 1);
				return target ? this.dropRange([edge], target) : overSource;
			},
			onDragLeave: leave,
			onDrop: () => {
				// A synchronous move may recycle every mounted row.
				const commit = drop;
				lifetime.dispose();
				commit?.();
			},
		}));
		return preview;
	}

	private press(dnd: ListViewReorder, down: PointerEvent): void {
		if (down.button !== 0 || !down.isPrimary || down.pointerType === 'touch' || down.defaultPrevented) return;
		const row = this.view.getRowIndex(down);
		if (row === undefined) return;
		const index = dnd.getCellInsertion ? dnd.getCellInsertion(row, down)?.index : row;
		if (index === undefined) return;
		const handle = dnd.getDragHandle(index);
		if (!handle || !isNode(down.target) || !handle.contains(down.target)) return;
		this.reorder.value = trackPointerReorder(this.view.domNode, handle, down, (lifetime, first) =>
			this.startReorder(dnd, index, handle, down, first, lifetime));
	}

	private pointerDrop(dnd: ListViewReorder, source: number, copy: boolean, event: MouseEvent): PointerDrop | undefined {
		const bounds = this.view.domNode.getBoundingClientRect();
		if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
			this.stopAutoScroll();
			return;
		}
		this.updateAutoScroll(event);
		const index = this.view.indexAt(event.clientY - this.view.element.getBoundingClientRect().top);
		if (index < 0) return;
		if (dnd.getCellInsertion) {
			const cell = dnd.getCellInsertion(index, event);
			if (cell) return { ...cell, drop: () => dnd.onReorder(source, cell.index, cell.position, copy) };
			return;
		}
		const sector = this.targetSector(event, index);
		if (!sector) return;
		const before = sector === ListDragTargetSector.Top || sector === ListDragTargetSector.CenterTop;
		const position = before ? ListDragOverEffectPosition.Before : ListDragOverEffectPosition.After;
		return { index, position, drop: () => dnd.onReorder(source, index, position, copy) };
	}

	private startReorder(dnd: ListViewReorder, source: number, handle: HTMLElement, down: PointerEvent, first: PointerEvent, lifetime: DisposableStore) {
		const image = dnd.createDragPreview(handle);
		if (!image) return;
		const copy = down.altKey;
		const visuals = lifetime.add(new PointerDragFeedback(this.view.domNode, down, image, copy));
		let pointer = first;
		const refresh = (rendered = false) => {
			if (lifetime.isDisposed) return;
			if (rendered) visuals.setHandle(dnd.getDragHandle(source));
			const target = this.pointerDrop(dnd, source, copy, pointer);
			visuals.show(pointer, target && this.dropRange([target.index], target, target.cell));
		};
		lifetime.add(this.view.onDidRenderRows(() => refresh(true)));
		lifetime.add(this.view.onDidScroll(() => refresh()));
		lifetime.add(toDisposable(() => this.resetDropTarget()));
		refresh(true);
		return {
			move: (event: PointerEvent) => {
				pointer = event;
				refresh();
			},
			resolveDrop: (event: MouseEvent) => this.pointerDrop(dnd, source, copy, event),
		};
	}

	private onDragStart(event: DragEvent): void {
		if (!this.dnd) return;
		const index = this.view.getRowIndex(event);
		if (index === undefined) return;
		const item = this.view.items[index];
		const row = this.view.row(index);
		if (item === undefined || !row) return;
		const uri = this.dnd.getDragURI(item);
		if (uri === undefined) return;
		const elements = this.getDragElements(item, index);
		const data = new MutableElementDragAndDropData(DragAndDropDataKind.Internal, elements);
		this.currentData = data;
		activeListDragSession?.feedback.dispose();
		this.isSource = true;
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'copyMove';
			event.dataTransfer.setData(Mimes.uriList, uri);
			applyDragImage(event, row, elements.length, this.view.domNode);
			data.update(event.dataTransfer);
		}
		const feedback = new DisposableStore();
		// The pressed row can scroll out of the list and be reused before release.
		const id = row.dataset.listId!;
		let mounted: HTMLElement | undefined = row;
		setDragging(row, true);
		feedback.add(this.view.onDidRenderRows(() => {
			const next = this.view.row(this.view.indexOfId(id));
			if (next === mounted) return;
			setDragging(mounted, false);
			mounted = next;
			setDragging(mounted, true);
		}));
		feedback.add(toDisposable(() => setDragging(mounted, false)));
		activeListDragSession = { source: this, data, feedback };
		// A drop outside the list can detach the original row before dragend bubbles.
		feedback.add(addDisposableListener(row.ownerDocument, 'drop', event => {
			if (isNode(event.target) && this.view.element.contains(event.target)) return;
			this.cancelDragLeave();
			this.resetDropTarget();
			this.clearActiveSession();
		}, true));
		feedback.add(addDisposableListener(row, 'dragend', event => {
			if (!this.view.element.contains(row)) this.onDragEnd(event);
		}));
		this.dnd.onDragStart?.(data, event);
	}

	private onDragOver(event: DragEvent): void {
		if (!this.dnd) return;
		this.cancelDragLeave();
		const data = this.resolveDragData(event.dataTransfer);
		const index = this.view.getRowIndex(event);
		const target = index === undefined ? undefined : this.view.items[index];
		const sector = this.targetSector(event, index);
		const result = this.dnd.onDragOver(data, target, index, sector, event);
		const reaction: ListDragOverReaction = typeof result === 'boolean' ? { accept: result } : result;
		this.canDrop = reaction.accept;
		const range = reaction.accept ? this.dropRange(reaction.feedback ?? [index ?? -1], reaction) : undefined;
		this.receiver.showNative(event, range);
		if (!reaction.accept) return this.stopAutoScroll();
		event.preventDefault();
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
			this.dnd?.onDragLeave?.(data, index === undefined ? undefined : this.view.items[index], index, event);
		}
		this.canDrop = false;
		if (activeListDragSession?.source !== this) this.currentData = undefined;
		this.receiver.clear();
		this.stopAutoScroll();
	}

	private onDrop(event: DragEvent): void {
		this.cancelDragLeave();
		const data = this.currentData;
		// A synchronous reorder can recycle both rows before dragend reaches the list.
		this.clearActiveSession();
		if (!this.canDrop || !data) {
			this.resetDropTarget();
			return;
		}
		event.preventDefault();
		data.update(event.dataTransfer);
		const index = this.view.getRowIndex(event);
		const sector = this.targetSector(event, index);
		this.resetDropTarget();
		this.dnd?.drop(data, index === undefined ? undefined : this.view.items[index], index, sector, event);
	}

	private onDragEnd(event: DragEvent): void {
		const wasSource = this.isSource;
		this.cancelDragLeave();
		this.resetDropTarget();
		this.isSource = false;
		this.clearActiveSession();
		if (wasSource) this.dnd?.onDragEnd?.(event);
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

	private targetSector(event: Pick<MouseEvent, 'clientY'>, index: number | undefined, range?: ListRangeReorder): DragTargetSector | undefined {
		if (index === undefined) return undefined;
		const row = this.view.row(index);
		if (!row) return undefined;
		const rect = row.getBoundingClientRect();
		if (!(rect.height > 0) || !Number.isFinite(event.clientY)) return ListDragTargetSector.CenterTop;
		const top = range && row.offsetParent === this.view.element
			? this.view.element.getBoundingClientRect().top + row.offsetTop : rect.top;
		// Extra content below a handle grows the drop area, not the insertion edges.
		const edge = Math.min(rect.height, range?.getDragHandle(index)?.getBoundingClientRect().height || rect.height) / 4;
		const offset = event.clientY - top;
		if (offset < edge) return ListDragTargetSector.Top;
		if (offset < rect.height / 2) return ListDragTargetSector.CenterTop;
		if (offset < rect.height - edge) return ListDragTargetSector.CenterBottom;
		return ListDragTargetSector.Bottom;
	}

	private dropRange(indexes: readonly number[], reaction: Partial<Pick<DropTarget, 'position' | 'label' | 'effect'>>, cell?: HTMLElement): DropTarget {
		const { label, effect } = reaction;
		let position = reaction.position ?? ListDragOverEffectPosition.Over;
		// A wrapping cell's trailing edge cannot move to the start of the next row.
		if (cell) return { elements: [cell], position, label, effect, axis: 'inline' };
		const length = this.view.items.length;
		let normalized = [...new Set(indexes)].filter(index => index >= -1 && index < length).sort((left, right) => left - right);
		if (normalized.includes(-1)) normalized = [-1];
		if (normalized.length > 1 && position !== ListDragOverEffectPosition.Over) throw new TypeError('Multiple List drag feedback rows require the over position');
		if (position === ListDragOverEffectPosition.After && normalized.length === 1 && normalized[0] !== -1 && normalized[0]! < length - 1) {
			normalized = [normalized[0]! + 1];
			position = ListDragOverEffectPosition.Before;
		}
		const elements = normalized.map(index => index === -1 ? this.view.element : this.view.row(index)).filter(row => row !== undefined);
		return { elements, position, label, effect, axis: 'block' };
	}

	private resetDropTarget(): void {
		this.canDrop = false;
		this.currentData = undefined;
		this.receiver.clear();
		this.stopAutoScroll();
	}

	private updateAutoScroll(event: Pick<MouseEvent, 'clientY'>): void {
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
			const top = this.view.scrollTop;
			this.view.scrollBy(Math.max(-14, Math.min(14, delta)));
			if (top !== this.view.scrollTop && !this.autoScroll.value) this.scheduleAutoScroll();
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

	private clearActiveSession(): void {
		if (activeListDragSession?.source !== this) return;
		activeListDragSession.feedback.dispose();
		activeListDragSession = undefined;
	}
}

/** Feedback for a custom reorder preview, such as a slide thumbnail. */
class PointerDragFeedback extends Disposable {
	private readonly receiver = this._register(new DropFeedback());
	private handle?: HTMLElement;

	constructor(
		private readonly capture: HTMLElement,
		private readonly down: PointerEvent,
		private readonly preview: HTMLElement,
		private readonly copy: boolean,
	) {
		super();
		preview.setAttribute('aria-hidden', 'true');
		this._register(toDisposable(() => preview.remove()));
		const mode = copy ? 'ash-list-copying' : 'ash-list-reordering';
		capture.classList.add(mode);
		this._register(toDisposable(() => {
			this.setHandle(undefined);
			capture.classList.remove(mode);
			setPointerCursor(capture, undefined);
		}));
	}

	setHandle(handle: HTMLElement | undefined): void {
		if (this.handle !== handle) setDragging(this.handle, false);
		this.handle = handle;
		setDragging(handle, true);
	}

	show(point: PointerEvent, target: DropTarget | undefined): void {
		this.preview.style.transform = `translate(${point.clientX - this.down.clientX}px, ${point.clientY - this.down.clientY}px)`;
		setPointerCursor(this.capture, !target ? 'none' : this.copy ? 'copy' : 'move');
		this.receiver.show(target);
	}
}

class MutableElementDragAndDropData<T> implements MutableDragAndDropData<T> {
	readonly elements: readonly T[];
	readonly types: string[];
	readonly files: File[];

	constructor(readonly kind: DragAndDropDataKind, elements: readonly T[], types: readonly string[] = [], files: readonly File[] = []) {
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

function normalizeHeight(value: number | undefined): number | undefined { return isFiniteNumber(value) && value > 0 ? value : undefined; }

let listSequence = 1;
