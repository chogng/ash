import './list.css';
import type { ContextMenuAnchor } from '../../contextmenu.js';
import { addDisposableListener, getWindow, isHTMLElement, stopEvent } from '../../dom.js';
import { equals } from '../../../common/arrays.js';
import { Emitter, type Event } from '../../../common/event.js';
import { Disposable, MutableDisposable, type IDisposable } from '../../../common/lifecycle.js';
import { disposableWindowTimeout } from '../../scheduler.js';
import { rot } from '../../../common/numbers.js';
import { isMacintosh } from '../../../common/platform.js';
import { setAriaAttribute } from '../aria/aria.js';
import type { DynamicListOptions, IListViewportAnchor, IListVirtualDelegate, IListRenderer, IKeyboardNavigationLabelProvider, ListAccessibilityProvider, ListDragAndDrop } from './list.js';
import { getTabbableElements } from '../../focus.js';
import { ListView, type ListViewOptions } from './listView.js';

/** Host-provided CSS colors, resolved through the containing theme root. */
export interface IListStyles {
	readonly listBackground: string | undefined;
	readonly listActiveSelectionBackground: string | undefined;
	readonly listActiveSelectionForeground: string | undefined;
	readonly listInactiveSelectionBackground: string | undefined;
	readonly listHoverBackground: string | undefined;
	readonly listFocusOutline: string | undefined;
	readonly listDropBetweenBackground?: string;
	readonly listDropBetweenThickness?: string;
	readonly listDropBetweenRadius?: string;
	readonly treeIndentGuidesStroke: string | undefined;
	readonly treeInactiveIndentGuidesStroke: string | undefined;
}

export interface ListWidgetOptions<T> {
	readonly styles?: IListStyles;
	readonly ariaLabel?: string;
	readonly role?: ListViewOptions<T>['role'];
	readonly sizing?: ListViewOptions<T>['sizing'];
	readonly scrollbarTabStop?: boolean;
	readonly smoothScrolling?: boolean;
	readonly loopNavigation?: boolean;
	readonly keyboardNavigation?: boolean;
	/** When false, arrows move focus and leave selection to explicit activation. */
	readonly selectOnNavigation?: boolean;
	/** Child controls that handle their own pointer and keyboard input. */
	readonly isInteractiveTarget?: (target: EventTarget | null) => boolean;
	readonly mouseSupport?: boolean;
	readonly keyboardNavigationLabelProvider?: IKeyboardNavigationLabelProvider<T>;
	readonly multipleSelectionSupport?: boolean;
	readonly focusOnMouseMove?: boolean;
	readonly acceptOnClick?: boolean;
	readonly domFocusable?: boolean;
	readonly getId?: (item: T) => string;
	readonly dnd?: ListDragAndDrop<T>;
	readonly reorder?: ListViewOptions<T>['reorder'];
	readonly accessibilityProvider?: ListAccessibilityProvider<T>;
}

export interface ListOptions<T> extends ListWidgetOptions<T> {
	readonly getHeight?: (item: T) => number;
	readonly renderItem: (item: T, index: number, row: HTMLDivElement) => HTMLElement | DocumentFragment;
	readonly reuseRows?: boolean;
	readonly updateItem?: (item: T, index: number, row: HTMLDivElement, rerender: boolean) => void;
	readonly onDidRemoveRow?: (row: HTMLDivElement) => void;
}

interface ListRendererOptions<T> extends ListWidgetOptions<T> {
	readonly virtualDelegate: IListVirtualDelegate<T>;
	readonly renderers: readonly IListRenderer<T, any>[];
}

export interface ListActiveChangeEvent<T> {
	readonly item: T | undefined;
	readonly index: number;
	readonly rowId: string | undefined;
	readonly browserEvent?: UIEvent;
}

export interface ListSelectionChangeEvent<T> {
	readonly items: readonly T[];
	readonly indexes: readonly number[];
	readonly browserEvent?: UIEvent;
}

export interface ListPointerEvent<T> {
	readonly item: T;
	readonly index: number;
	readonly browserEvent: MouseEvent;
}

export interface ListContextMenuEvent<T> {
	readonly element: T | undefined;
	readonly anchor: ContextMenuAnchor;
	readonly browserEvent: MouseEvent | KeyboardEvent;
}

export interface ListAcceptEvent<T> {
	readonly item: T;
	readonly index: number;
	readonly browserEvent: MouseEvent | KeyboardEvent | undefined;
}

/** Selection, focus, keyboard, and pointer semantics over a flat ListView. */
export class List<T> extends Disposable {
	readonly element: HTMLDivElement;
	readonly domNode: HTMLDivElement;
	private readonly view: ListView<T>;
	private readonly options: ListWidgetOptions<T> & { readonly supportDynamicHeights?: true; };
	private readonly loopNavigation: boolean;
	private readonly _onDidChangeActive = this._register(new Emitter<ListActiveChangeEvent<T>>());
	private readonly _onDidChangeSelection = this._register(new Emitter<ListSelectionChangeEvent<T>>());
	private readonly _onPointer = this._register(new Emitter<ListPointerEvent<T>>());
	private readonly _onContextMenu = this._register(new Emitter<ListContextMenuEvent<T>>());
	private readonly _onDidDoubleClick = this._register(new Emitter<ListPointerEvent<T>>());
	private readonly _onDidAccept = this._register(new Emitter<ListAcceptEvent<T>>());
	private _activeIndex = -1;
	private _selectionIndexes: readonly number[] = [];
	private selectionAnchor: number | undefined;
	private navigationPrefix = '';
	private readonly navigationTimer = this._register(new MutableDisposable<IDisposable>());

	readonly onDidChangeActive: Event<ListActiveChangeEvent<T>> = this._onDidChangeActive.event;
	readonly onDidChangeFocus: Event<ListActiveChangeEvent<T>> = this._onDidChangeActive.event;
	readonly onDidChangeSelection: Event<ListSelectionChangeEvent<T>> = this._onDidChangeSelection.event;
	readonly onPointer: Event<ListPointerEvent<T>> = this._onPointer.event;
	readonly onContextMenu: Event<ListContextMenuEvent<T>> = this._onContextMenu.event;
	readonly onDidDoubleClick: Event<ListPointerEvent<T>> = this._onDidDoubleClick.event;
	readonly onDidAccept: Event<ListAcceptEvent<T>> = this._onDidAccept.event;
	readonly onDidScroll: Event<number>;
	readonly onDidRenderRows: Event<void>;

	constructor(container: HTMLElement, options: ListOptions<T> | ListRendererOptions<T> | DynamicListOptions<T>) {
		super();
		this.options = options;
		if ('supportDynamicHeights' in options) {
			this.loopNavigation = false;
			this.view = this._register(new ListView<T>(container, options));
			this.element = this.view.element;
			this.domNode = this.view.domNode;
			this.onDidScroll = this.view.onDidScroll;
			this.onDidRenderRows = this.view.onDidRenderRows;
			// Keep native Tab order within mounted rows. Intervene only at a gap.
			if (!options.viewport || options.focusNeighbors) {
				this._register(addDisposableListener<KeyboardEvent>(this.element, 'keydown', event => this.onNativeTab(event, !!options.focusNeighbors)));
			}
			// Track logical focus by ID across splices without stealing focus from native controls.
			this._register(addDisposableListener(this.element, 'focusin', event => {
				const index = this.view.getRowIndex(event);
				if (index !== undefined) this.setActiveIndex(index, event, { reveal: false });
			}));
			return;
		}
		this.loopNavigation = options.loopNavigation ?? true;
		const viewOptions = {
			ariaLabel: options.ariaLabel,
			role: options.role,
			sizing: options.sizing,
			scrollbarTabStop: options.scrollbarTabStop,
			smoothScrolling: options.smoothScrolling,
			domFocusable: options.domFocusable,
			getId: options.getId,
			dnd: options.dnd,
			reorder: options.reorder,
			getDragElements: (item, index) => this._selectionIndexes.includes(index) ? this.selection : [item],
			accessibilityProvider: options.accessibilityProvider,
		} satisfies Omit<ListViewOptions<T>, 'renderItem'>;
		this.view = this._register(new ListView<T>(container, 'virtualDelegate' in options ? {
			...viewOptions,
			renderers: options.renderers,
			getHeight: (item: T) => options.virtualDelegate.getHeight(item),
			getTemplateId: (item: T) => options.virtualDelegate.getTemplateId(item),
			onDidRenderItem: (row: HTMLDivElement, index: number) => this.updateRowState(row, index),
		} : {
			...viewOptions,
			get getHeight() { return options.getHeight; },
			renderItem: (item: T, index: number, row: HTMLDivElement) => {
				const contents = options.renderItem(item, index, row);
				this.updateRowState(row, index);
				return contents;
			},
			reuseRows: options.reuseRows,
			updateItem: (item: T, index: number, row: HTMLDivElement, rerender: boolean) => {
				options.updateItem?.(item, index, row, rerender);
				this.updateRowState(row, index);
			},
			onDidRemoveRow: options.onDidRemoveRow,
		}));
		this.element = this.view.element;
		this.domNode = this.view.domNode;
		if (options.styles) {
			const colors = {
				'--ash-list-style-list-active-selection-background': options.styles.listActiveSelectionBackground,
				'--ash-list-style-list-active-selection-foreground': options.styles.listActiveSelectionForeground,
				'--ash-list-style-list-inactive-selection-background': options.styles.listInactiveSelectionBackground,
				'--ash-list-style-list-hover-background': options.styles.listHoverBackground,
				'--ash-list-style-list-focus-outline': options.styles.listFocusOutline,
				'--ash-list-style-list-drop-between-background': options.styles.listDropBetweenBackground,
				'--ash-list-style-list-drop-between-thickness': options.styles.listDropBetweenThickness,
				'--ash-list-style-list-drop-between-radius': options.styles.listDropBetweenRadius,
				'--ash-list-style-tree-indent-guides-stroke': options.styles.treeIndentGuidesStroke,
				'--ash-list-style-tree-inactive-indent-guides-stroke': options.styles.treeInactiveIndentGuidesStroke,
			};
			for (const [property, value] of Object.entries(colors)) {
				if (value !== undefined) this.element.style.setProperty(property, value);
			}
		}
		if (options.styles?.listBackground) this.element.style.backgroundColor = options.styles.listBackground;
		if (options.styles?.listFocusOutline) this.element.style.outlineColor = options.styles.listFocusOutline;
		if (options.multipleSelectionSupport && options.role !== 'rowgroup') this.element.setAttribute('aria-multiselectable', 'true');
		this.onDidScroll = this.view.onDidScroll;
		this.onDidRenderRows = this.view.onDidRenderRows;
		this._register(this.view.onDidRenderRows(() => this.syncActiveDescendant()));
		if (options.mouseSupport !== false) {
			this._register(addDisposableListener(this.element, 'mousemove', (event: MouseEvent) => {
				if (options.focusOnMouseMove === false) return;
				const index = this.getRowIndex(event);
				if (index !== undefined) this.setActiveIndex(index, event);
			}));
			this._register(addDisposableListener(this.element, 'mousedown', (event: MouseEvent) => {
				const index = this.getRowIndex(event);
				if (index !== undefined) stopEvent(event, { preventDefault: this.view.row(index)?.draggable !== true });
			}));
			this._register(addDisposableListener(this.element, 'click', (event: MouseEvent) => this.onClick(event)));
			this._register(addDisposableListener(this.element, 'auxclick', (event: MouseEvent) => this.onAuxClick(event)));
			this._register(addDisposableListener(this.element, 'dblclick', (event: MouseEvent) => this.onDoubleClick(event)));
		}
		if (options.keyboardNavigation === true) this._register(addDisposableListener(this.element, 'keydown', (event: KeyboardEvent) => this.onKeyDown(event)));
		// Open on release so the trigger key cannot also act on the newly opened menu.
		let contextMenuKeyDown = false;
		const isContextMenuKey = (event: KeyboardEvent) => !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey
			&& ((!isMacintosh && event.key === 'ContextMenu' && !event.shiftKey) || event.shiftKey && event.key === 'F10');
		this._register(addDisposableListener(this.element, 'keydown', (event: KeyboardEvent) => {
			if (event.target !== this.element || !isContextMenuKey(event)) return;
			contextMenuKeyDown = true;
			stopEvent(event);
		}));
		this._register(addDisposableListener(this.element, 'keyup', (event: KeyboardEvent) => {
			contextMenuKeyDown = false;
			if (event.target !== this.element || !isContextMenuKey(event)) return;
			stopEvent(event);
			this._onContextMenu.fire({ element: this.activeItem, anchor: this.row(this.activeIndex) ?? this.element, browserEvent: event });
		}));
		if (options.mouseSupport !== false) this._register(addDisposableListener(this.domNode, 'contextmenu', (event: MouseEvent) => {
			if (contextMenuKeyDown) { stopEvent(event); return; }
			if (options.isInteractiveTarget?.(event.target)) return;
			const index = this.view.getRowIndex(event);
			if (index !== undefined) this.setActiveIndex(index, event);
			this._onContextMenu.fire({ element: index === undefined ? undefined : this.items[index], anchor: { x: event.clientX, y: event.clientY, targetWindow: this.element.ownerDocument.defaultView! }, browserEvent: event });
		}));
		this._register(addDisposableListener(this.element, 'focusout', () => { contextMenuKeyDown = false; this.resetNavigationPrefix(); }));
	}

	private onNativeTab(event: KeyboardEvent, retainNeighbors: boolean): void {
		if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
		const index = this.view.getRowIndex(event);
		if (index === undefined) return;
		const reverse = event.shiftKey;
		const next = index + (reverse ? -1 : 1);
		if (next < 0 || next >= this.items.length || this.row(next)) return;
		if (retainNeighbors) {
			// A held key can outrun the next native scroll event.
			this.view.rerender();
			return;
		}
		const current = getTabbableElements(this.row(index)!);
		if (current.length && (reverse ? current[0] : current.at(-1)) !== event.target) return;
		this.reveal(next, 0);
		const row = this.row(next);
		if (!row) return;
		event.preventDefault();
		const targets = getTabbableElements(row);
		((reverse ? targets.at(-1) : targets[0]) ?? row).focus({ preventScroll: true });
	}

	updateOptions(options: Pick<ListOptions<T>, 'smoothScrolling'>): void { this.view.updateOptions(options); }

	get items(): readonly T[] { return this.view.items; }
	get contentHeight(): number { return this.view.contentHeight; }
	get scrollable() { return this.view.scrollable; }
	layoutViewport(anchor?: 'bottom' | IListViewportAnchor): void { this.view.layoutViewport(anchor); }
	getViewportAnchor(edge: 'top' | 'bottom' = 'top') { return this.view.getViewportAnchor(edge); }
	get geometry() { return this.view.geometry; }
	remeasureRows(sizeAt: (index: number) => number): void { this.view.remeasureRows(sizeAt); }
	get measurements(): readonly [string, number][] { return this.view.measurements; }
	measureRows(width: number | undefined, measurements: readonly [string, number][]): boolean { return this.view.measureRows(width, measurements); }
	withScrollAnchorAtBottom(update: () => void): void { this.view.withScrollAnchorAtBottom(update); }
	hasUnrenderedNeighbor(id: string, direction: 'previous' | 'next'): boolean { return this.view.hasUnrenderedNeighbor(id, direction); }
	indexOfId(id: string): number { return this.view.indexOfId(id); }
	clearRetainedRows(): void { this.view.clearRetainedRows(); }
	layout(height: number): void { this.view.layout(height); }

	set items(items: readonly T[]) {
		if (this.options.supportDynamicHeights && items === this.items) return;
		this.splice(0, this.items.length, items);
	}

	splice(start: number, deleteCount: number, elements: readonly T[] = []): void {
		const focusedId = this.activeItem === undefined ? undefined : this.itemId(this.activeItem, this._activeIndex);
		const selectedIds = this._selectionIndexes.map((index) => this.itemId(this.items[index], index));
		const anchorId = this.selectionAnchor === undefined ? undefined : this.itemId(this.items[this.selectionAnchor], this.selectionAnchor);

		const deleted = this.view.splice(start, deleteCount, elements);
		const findRetainedIndex = (id: string): number => {
			if (this.options.getId) {
				return this.indexOfId(id);
			}
			// Positional IDs must follow surviving rows rather than identify their replacements.
			const index = Number(id);
			if (index < start) {
				return index;
			}
			if (index < start + deleted.length) {
				return -1;
			}
			return index + elements.length - deleted.length;
		};
		const nextActive = focusedId === undefined ? -1 : findRetainedIndex(focusedId);
		if (nextActive >= 0) {
			this._activeIndex = nextActive;
		} else if (this.options.role === 'rowgroup' && this._activeIndex >= 0) {
			// Keep a roving tab stop at the nearest row when the focused record disappears.
			this._activeIndex = Math.min(this._activeIndex, this.items.length - 1);
		} else {
			this._activeIndex = !this.options.supportDynamicHeights && this.items.length > 0 && (this.options.mouseSupport !== false || this.options.keyboardNavigation === true) ? 0 : -1;
		}
		this._selectionIndexes = selectedIds.map(findRetainedIndex).filter((index) => index >= 0);
		const nextAnchor = anchorId === undefined ? -1 : findRetainedIndex(anchorId);
		this.selectionAnchor = nextAnchor >= 0 ? nextAnchor : undefined;
		this.syncRows();

		const nextFocusedId = this.activeItem === undefined ? undefined : this.itemId(this.activeItem, this._activeIndex);
		const nextSelectedIds = this._selectionIndexes.map((index) => this.itemId(this.items[index], index));
		if (focusedId !== nextFocusedId || (focusedId !== undefined && nextActive < 0)) {
			this.emitFocus(undefined);
		}
		if (!equals(selectedIds, nextSelectedIds)) {
			this.emitSelection(undefined);
		}
	}

	get activeIndex(): number { return this._activeIndex; }
	get activeItem(): T | undefined { return this.items[this._activeIndex]; }
	get selection(): readonly T[] { return this._selectionIndexes.map((index) => this.items[index]!).filter((item) => item !== undefined); }
	getSelection(): number[] { return [...this._selectionIndexes]; }

	/** Use -1 to clear logical focus while retaining selection. */
	setActiveIndex(index: number, browserEvent?: UIEvent, options: { readonly reveal?: boolean; } = {}): void {
		if (!Number.isInteger(index) || index < -1 || index >= this.items.length || this._activeIndex === index) return;
		this._activeIndex = index;
		if (index >= 0 && options.reveal !== false) this.reveal(index);
		this.syncRows();
		this.emitFocus(browserEvent);
	}

	setSelection(indexes: readonly number[], browserEvent?: UIEvent): void {
		const normalized = [...new Set(indexes)].filter((index) => Number.isInteger(index) && index >= 0 && index < this.items.length);
		if (equals(this._selectionIndexes, normalized)) {
			return;
		}
		this._selectionIndexes = normalized;
		// A provider-driven replacement starts a new range; Shift input keeps its anchor.
		if (!browserEvent) { this.selectionAnchor = normalized[0]; }
		else { this.selectionAnchor ??= normalized[0]; }
		this.syncRows();
		this.emitSelection(browserEvent);
	}

	focusNext(browserEvent?: UIEvent): void { this.moveActive(1, browserEvent); }
	focusPrevious(browserEvent?: UIEvent): void { this.moveActive(-1, browserEvent); }
	async focusNextPage(browserEvent?: UIEvent): Promise<void> {
		const index = this.pageIndex(1);
		if (index !== undefined) this.setActiveIndex(index, browserEvent);
	}
	async focusPreviousPage(browserEvent?: UIEvent): Promise<void> {
		const index = this.pageIndex(-1);
		if (index !== undefined) this.setActiveIndex(index, browserEvent);
	}
	domFocus(): void { this.element.focus(); }

	acceptActive(browserEvent?: MouseEvent | KeyboardEvent): void {
		const item = this.activeItem;
		if (item !== undefined) this._onDidAccept.fire({ item, index: this._activeIndex, browserEvent });
	}

	row(index: number): HTMLElement | undefined { return this.view.row(index); }
	rerender(index?: number): void { this.view.rerender(index); }
	updateElementHeight(index: number, height: number | undefined): void { this.view.updateElementHeight(index, height); }
	/** Recomputes heights from the list delegate while keeping the first visible item in view. */
	updateElementHeights(): void {
		const top = this.view.scrollTop;
		const index = this.view.indexAt(top);
		if (index < 0) return;
		this.view.updateElementHeights({
			index,
			offset: Math.min(top - this.view.getElementTop(index), this.view.getElementHeight(index) - 1),
			left: this.view.scrollElement.scrollLeft,
		});
	}
	getElementTop(index: number): number { return this.view.getElementTop(index); }
	getElementHeight(index: number): number { return this.view.getElementHeight(index); }
	indexAt(position: number): number { return this.view.indexAt(position); }
	get renderHeight(): number { return this.view.renderHeight; }
	get scrollElement(): HTMLElement { return this.view.scrollElement; }
	get scrollTop(): number { return this.view.scrollTop; }
	set scrollTop(top: number) { this.view.scrollTop = top; }
	reveal(index: number, relativeTop?: number): void {
		this.view.reveal(index, relativeTop);
	}
	getRelativeTop(index: number): number | null {
		const top = this.view.getElementTop(index);
		const height = this.view.getElementHeight(index);
		if (top < this.scrollTop || top + height > this.scrollTop + this.view.renderHeight) return null;
		return (top - this.scrollTop) / Math.max(1, this.view.renderHeight - height);
	}

	private getRowIndex(event: MouseEvent): number | undefined {
		return this.options.isInteractiveTarget?.(event.target) ? undefined : this.view.getRowIndex(event);
	}

	private onClick(event: MouseEvent): void {
		const index = this.getRowIndex(event);
		if (index === undefined) return;
		this.domFocus();
		this.selectFromInput(index, event);
		this.setActiveIndex(index, event);
		this._onPointer.fire({ item: this.items[index]!, index, browserEvent: event });
		if (this.options.acceptOnClick !== false) this.acceptActive(event);
	}

	private onAuxClick(event: MouseEvent): void {
		if (event.button !== 1) return;
		const index = this.getRowIndex(event);
		if (index === undefined) return;
		this.setActiveIndex(index, event);
		this.setSelection([index], event);
		this._onPointer.fire({ item: this.items[index]!, index, browserEvent: event });
	}

	private onDoubleClick(event: MouseEvent): void {
		const index = this.getRowIndex(event);
		if (index !== undefined) this._onDidDoubleClick.fire({ item: this.items[index]!, index, browserEvent: event });
	}

	private onKeyDown(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing || this.options.isInteractiveTarget?.(event.target)) return;
		if (isHTMLElement(event.target) && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
		let index: number | undefined;
		switch (event.key) {
			case 'ArrowDown':
				index = this.nextIndex(1);
				break;
			case 'ArrowUp':
				index = this.nextIndex(-1);
				break;
			case 'Home':
				index = this.items.length > 0 ? 0 : undefined;
				break;
			case 'End':
				index = this.items.length > 0 ? this.items.length - 1 : undefined;
				break;
			case 'PageDown':
				index = this.pageIndex(1);
				break;
			case 'PageUp':
				index = this.pageIndex(-1);
				break;
			default:
				this.navigateByLabel(event);
				return;
		}
		if (index === undefined) {
			return;
		}
		stopEvent(event);
		// Wheel scrolling may hide the focused row without changing its logical index.
		if (index === this._activeIndex) {
			this.view.reveal(index);
		}
		if (this.options.selectOnNavigation !== false) this.selectFromInput(index, event);
		this.setActiveIndex(index, event);
	}

	private pageIndex(direction: 1 | -1): number | undefined {
		if (this.items.length === 0) return undefined;
		const current = Math.max(0, this._activeIndex);
		const pageHeight = this.view.renderHeight;
		const pageEdge = (): number => {
			const position = this.view.scrollTop + (direction === 1 ? pageHeight : 0);
			let index = this.view.indexAt(position);
			if (direction === 1 && this.view.getElementTop(index) + this.view.getElementHeight(index) > position) index--;
			if (direction === -1 && this.view.getElementTop(index) < position) index++;
			return Math.max(0, Math.min(index, this.items.length - 1));
		};
		const edge = pageEdge();
		if (direction === 1 ? current < edge : current > edge) return edge;
		// First reach the visible page edge; a repeated press scrolls to the next page.
		this.view.scrollBy(direction * pageHeight);
		return pageEdge();
	}

	private navigateByLabel(event: KeyboardEvent): void {
		const provider = this.options.keyboardNavigationLabelProvider;
		if (!provider || event.altKey || event.ctrlKey || event.metaKey || event.key.length !== 1 || event.key === ' ') return;
		const character = event.key.toLocaleLowerCase();
		const cycling = this.navigationPrefix === character;
		const start = !this.navigationPrefix || cycling ? this._activeIndex + 1 : this._activeIndex;
		this.navigationPrefix = cycling ? character : this.navigationPrefix + character;
		this.navigationTimer.value = disposableWindowTimeout(getWindow(this.element), () => this.resetNavigationPrefix(), 800);
		for (let offset = 0; offset < this.items.length; offset++) {
			const index = rot(start + offset, this.items.length);
			const label = provider.getKeyboardNavigationLabel(this.items[index]!);
			const labels = Array.isArray(label) ? label : [label];
			if (!labels.some(value => value === undefined || value.toString()?.toLocaleLowerCase().startsWith(this.navigationPrefix))) continue;
			stopEvent(event);
			this.setActiveIndex(index, event);
			return;
		}
	}

	private resetNavigationPrefix(): void {
		this.navigationTimer.clear();
		this.navigationPrefix = '';
	}

	private selectFromInput(index: number, event: MouseEvent | KeyboardEvent): void {
		if (this.options.multipleSelectionSupport && event.shiftKey) {
			if (event.type === 'keydown' && this._activeIndex >= 0 && !this._selectionIndexes.includes(this._activeIndex)) {
				// Focus-only navigation starts the next keyboard range at the focused row.
				this.selectionAnchor = this._activeIndex;
			}
			this.selectionAnchor ??= this._activeIndex >= 0 ? this._activeIndex : index;
			const start = Math.min(this.selectionAnchor, index);
			const end = Math.max(this.selectionAnchor, index);
			this.setSelection(Array.from({ length: end - start + 1 }, (_, offset) => start + offset), event);
			return;
		}
		this.selectionAnchor = index;
		const toggleSelection = isMacintosh ? event.metaKey : event.ctrlKey;
		if (this.options.multipleSelectionSupport && toggleSelection) {
			if (event.type === 'click') {
				const indexes = this._selectionIndexes.includes(index)
					? this._selectionIndexes.filter(selected => selected !== index)
					: [...this._selectionIndexes, index];
				this.setSelection(indexes, event);
			}
			return;
		}
		this.setSelection([index], event);
	}

	private moveActive(delta: number, browserEvent?: UIEvent): void {
		const next = this.nextIndex(delta);
		if (next !== undefined) this.setActiveIndex(next, browserEvent);
	}

	private nextIndex(delta: number): number | undefined {
		const length = this.items.length;
		if (length === 0) return undefined;
		const candidate = this._activeIndex + delta;
		return this.loopNavigation ? rot(candidate, length) : Math.max(0, Math.min(candidate, length - 1));
	}

	private syncRows(): void {
		if (this.options.supportDynamicHeights) return;
		// Logical focus survives virtualized rows leaving the DOM during scrolling.
		this.element.classList.toggle('has-focused-item', this.activeItem !== undefined);
		const rows = this.element.querySelectorAll<HTMLElement>(':scope > .ash-list-row');
		rows.forEach((row) => {
			const index = Number(row.dataset.index);
			this.updateRowState(row, index);
		});
		this.syncActiveDescendant();
	}

	private syncActiveDescendant(): void {
		if (this.options.role === 'rowgroup') return;
		const activeRow = this.view.row(this._activeIndex);
		if (this.element.getAttribute('aria-activedescendant') === (activeRow?.id ?? null)) return;
		if (activeRow) this.element.setAttribute('aria-activedescendant', activeRow.id);
		else this.element.removeAttribute('aria-activedescendant');
	}

	private updateRowState(row: HTMLElement, index: number): void {
		const focused = index === this._activeIndex;
		const selected = this._selectionIndexes.includes(index);
		row.classList.toggle('focused', focused);
		row.classList.toggle('is-active', focused);
		row.classList.toggle('selected', selected);
		if (this.options.role === 'rowgroup') row.tabIndex = focused ? 0 : -1;
		if (row.getAttribute('role') !== 'presentation') setAriaAttribute(row, 'selected', selected);
	}

	private emitFocus(browserEvent?: UIEvent): void {
		this._onDidChangeActive.fire({ item: this.activeItem, index: this._activeIndex, rowId: this.row(this._activeIndex)?.id, browserEvent });
	}

	private emitSelection(browserEvent?: UIEvent): void {
		this._onDidChangeSelection.fire({ items: this.selection, indexes: this._selectionIndexes, browserEvent });
	}

	private itemId(item: T | undefined, index: number): string { return item === undefined ? String(index) : this.options.getId?.(item) ?? String(index); }
}
