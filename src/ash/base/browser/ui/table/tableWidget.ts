import './table.css';
import { addDisposableListener, h } from '../../dom.js';
import { observeElementSize } from '../../observer.js';
import { AnimationFrameScheduler } from '../../scheduler.js';
import { Event } from '../../../common/event.js';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import { GridVirtualizer, type VirtualRange } from '../../../common/virtualizer.js';
import type { IListElementRenderDetails, IListRenderer } from '../list/list.js';
import { List, type ListWidgetOptions } from '../list/listWidget.js';
import { Orientation, SplitView } from '../splitview/splitview.js';
import { TableError, type ITableColumn, type ITableEvent, type ITableRenderer, type ITableVirtualDelegate } from './table.js';

export interface ITableOptions<TRow> extends Pick<ListWidgetOptions<TRow>, 'ariaLabel' | 'smoothScrolling' | 'keyboardNavigationLabelProvider' | 'multipleSelectionSupport'> {
	readonly identityProvider?: { getId(element: TRow): string; };
	readonly accessibilityProvider?: { getAriaLabel(element: TRow): string; };
}

interface CellTemplate {
	readonly container: HTMLElement;
	readonly renderer: ITableRenderer<unknown, unknown>;
	readonly data: unknown;
	binding?: { value: unknown; };
}

interface RowTemplate<TRow> {
	readonly row: HTMLElement;
	readonly contents: HTMLElement;
	readonly cells: Map<number, CellTemplate>;
	binding?: { element: TRow; index: number; details?: IListElementRenderDetails; };
}

/** List recycles rows vertically. Only columns in the grid window need live templates. */
class TableListRenderer<TRow> implements IListRenderer<TRow, RowTemplate<TRow>> {
	readonly templateId = 'table-row';
	private readonly templates = new Set<RowTemplate<TRow>>();
	private readonly renderers: ITableRenderer<unknown, unknown>[];
	private range: VirtualRange = { start: 0, end: 0 };
	private pinned?: { template: RowTemplate<TRow>; column: number; };

	constructor(user: string, private readonly columns: readonly ITableColumn<TRow, unknown>[], renderers: readonly ITableRenderer<unknown, unknown>[], private readonly grid: GridVirtualizer) {
		const byId = new Map(renderers.map(renderer => [renderer.templateId, renderer]));
		this.renderers = columns.map(column => {
			const renderer = byId.get(column.templateId);
			if (!renderer) throw new TableError(user, `Missing renderer: ${column.templateId}`);
			return renderer;
		});
	}

	layout(range: VirtualRange, resized: boolean): void {
		if (!resized && range.start === this.range.start && range.end === this.range.end) return;
		this.pinned = undefined;
		for (const template of this.templates) {
			for (const [column, cell] of template.cells) {
				if (column < range.start || column >= range.end) {
					// A focused editor must survive horizontal scrolling, including its selection.
					if (template.binding && cell.container.contains(template.row.ownerDocument.activeElement)) {
						this.pinned = { template, column };
					} else {
						this.removeCell(template, column);
						continue;
					}
				}
				if (resized) this.position(cell.container, column);
			}
			if (template.binding) this.renderCells(template, range);
		}
		this.range = range;
	}

	releasePinned(relatedTarget: EventTarget | null): void {
		if (!this.pinned) return;
		const { template, column } = this.pinned;
		if (template.cells.get(column)!.container.contains(relatedTarget as Node | null)) return;
		this.pinned = undefined;
		this.removeCell(template, column);
	}

	private position(container: HTMLElement, column: number): void {
		container.style.left = `${this.grid.columns.columnOffset(column)}px`;
		container.style.width = `${this.grid.columns.columnWidth(column)}px`;
	}

	renderTemplate(row: HTMLElement): RowTemplate<TRow> {
		row.classList.add('ash-table-row');
		const contents = h(row.ownerDocument, 'div', { className: 'ash-table-row-cells', attributes: { role: 'presentation' } });
		row.append(contents);
		const template = { row, contents, cells: new Map<number, CellTemplate>() };
		this.templates.add(template);
		return template;
	}

	renderElement(element: TRow, index: number, template: RowTemplate<TRow>, details?: IListElementRenderDetails): void {
		template.row.setAttribute('aria-rowindex', String(index + 2));
		template.binding = { element, index, details };
		this.renderCells(template);
	}

	private createCell(template: RowTemplate<TRow>, column: number, next: Element | null): CellTemplate {
		const renderer = this.renderers[column]!;
		const container = h(template.row.ownerDocument, 'div', {
			className: 'ash-table-cell', attributes: { role: 'gridcell', 'aria-colindex': String(column + 1) },
			properties: { tabIndex: -1 },
		});
		this.position(container, column);
		template.contents.insertBefore(container, next);
		try {
			return { container, renderer, data: renderer.renderTemplate(container) };
		} catch (error) {
			container.remove();
			throw error;
		}
	}

	private renderCells(template: RowTemplate<TRow>, newRange?: VirtualRange): void {
		const { element, index, details } = template.binding!;
		const { start, end } = newRange ?? this.range;
		const added: number[] = [];
		// Insert in logical order without moving retained DOM nodes (which would blur them).
		let next = template.contents.firstElementChild;
		if (this.pinned?.template === template && this.pinned.column < start) next = next!.nextElementSibling;
		let templatesReady = false;
		try {
			for (let column = start; column < end; column++) {
				const existing = template.cells.get(column);
				if (existing) {
					next = existing.container.nextElementSibling;
				} else {
					template.cells.set(column, this.createCell(template, column, next));
					added.push(column);
				}
			}
			templatesReady = true;
			const renderDetails = newRange ? { ...details, onScroll: true } : details;
			for (let column = start; column < end; column++) {
				const cell = template.cells.get(column)!;
				if (cell.binding) continue;
				const value = this.columns[column]!.project(element);
				cell.binding = { value };
				cell.renderer.renderElement(value, index, cell.data, renderDetails);
			}
		} catch (error) {
			// List releases a failed row binding. Horizontal updates run outside List.
			if (newRange || !templatesReady) {
				for (const column of added) this.removeCell(template, column);
			}
			throw error;
		}
	}

	private unbind(cell: CellTemplate, index: number, details?: IListElementRenderDetails): void {
		if (!cell.binding) return;
		const { value } = cell.binding;
		cell.binding = undefined;
		cell.renderer.disposeElement?.(value, index, cell.data, details);
	}

	private removeCell(template: RowTemplate<TRow>, column: number): void {
		const cell = template.cells.get(column)!;
		template.cells.delete(column);
		if (template.binding) this.unbind(cell, template.binding.index, { ...template.binding.details, onScroll: true });
		cell.renderer.disposeTemplate(cell.data);
		cell.container.remove();
	}

	disposeElement(_element: TRow, index: number, template: RowTemplate<TRow>, details?: IListElementRenderDetails): void {
		if (this.pinned?.template === template) this.releasePinned(null);
		template.binding = undefined;
		for (const cell of template.cells.values()) this.unbind(cell, index, details);
	}

	disposeTemplate(template: RowTemplate<TRow>): void {
		this.templates.delete(template);
		for (const cell of template.cells.values()) cell.renderer.disposeTemplate(cell.data);
	}
}

const controlSelector = 'button, input, textarea, select, a, [contenteditable="true"]';

function isCellControl(target: EventTarget | null): boolean {
	return !!(target as HTMLElement | null)?.closest(controlSelector);
}

/** The list owns row state. The table adds column layout and native cell focus. */
export class Table<TRow> extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly header: SplitView<number>;
	private readonly grid: GridVirtualizer;
	private viewportWidth = 0;
	protected readonly list: List<TRow>;
	public readonly onDidChangeFocus: Event<ITableEvent<TRow>>;
	public readonly onDidChangeSelection: Event<ITableEvent<TRow>>;
	private readonly identityProvider: ITableOptions<TRow>['identityProvider'];
	private width = 0;
	private initializedWidths = false;

	constructor(user: string, container: HTMLElement, private readonly virtualDelegate: ITableVirtualDelegate<TRow>, private readonly columns: readonly ITableColumn<TRow, unknown>[], renderers: readonly ITableRenderer<unknown, unknown>[], options: ITableOptions<TRow> = {}) {
		super();
		// SplitView supplies the exact pixel offsets used by the header, including
		// constrained and fractional widths. Never sum or round them in the body.
		this.grid = new GridVirtualizer({
			columnCount: columns.length,
			columnWidth: index => this.header.getViewSize(index),
			columnOffset: index => this.header.getViewOffset(index),
		});
		const renderer = new TableListRenderer(user, columns, renderers, this.grid);
		const document = container.ownerDocument;
		this.domNode = h(document, 'div');
		this.domNode.className = 'ash-table';
		this.domNode.tabIndex = 0;
		this.domNode.setAttribute('role', 'grid');
		this.domNode.setAttribute('aria-colcount', String(columns.length));
		if (options.multipleSelectionSupport) this.domNode.setAttribute('aria-multiselectable', 'true');
		if (options.ariaLabel) {
			this.domNode.setAttribute('aria-label', options.ariaLabel);
		}
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		const headerContainer = h(document, 'div');
		headerContainer.className = 'ash-table-header';
		headerContainer.setAttribute('role', 'row');
		headerContainer.setAttribute('aria-rowindex', '1');
		headerContainer.style.height = `${virtualDelegate.headerRowHeight}px`;
		this.domNode.append(headerContainer);
		this.header = this._register(new SplitView<number>(headerContainer, {
			proportionalLayout: false,
			orientation: Orientation.HORIZONTAL,
			getRenderRange: resized => {
				const range = this.grid.visibleColumns(this.domNode.scrollLeft, this.viewportWidth, 1);
				renderer.layout(range, resized);
				return range;
			},
		}));
		this.header.addViews(columns.map((column, index) => ({
			sizing: column.weight,
			view: {
				get element() {
					const label = h(document, 'div');
					label.className = 'ash-table-column-header';
					label.textContent = column.label;
					label.title = column.tooltip ?? column.label;
					label.setAttribute('role', 'columnheader');
					label.setAttribute('aria-colindex', String(index + 1));
					return label;
				},
				get minimumSize() { return column.minimumWidth ?? 120; },
				get maximumSize() { return column.maximumWidth ?? Number.POSITIVE_INFINITY; },
				onDidChange: column.onDidChangeWidthConstraints ? listener => column.onDidChangeWidthConstraints!(() => {
					listener(undefined);
					if (this.width !== Math.max(this.viewportWidth, this.header.minimumSize)) this.layout(undefined, this.viewportWidth);
				}) : Event.None,
				layout() { },
			},
		})));
		const identityProvider = this.identityProvider = options.identityProvider;
		this.list = this._register(new List<TRow>(this.domNode, {
			role: 'rowgroup',
			getId: identityProvider && (element => identityProvider.getId(element)),
			virtualDelegate: { getHeight: row => virtualDelegate.getHeight(row), getTemplateId: () => renderer.templateId },
			renderers: [renderer],
			accessibilityProvider: { getRole: () => 'row', getAriaLabel: element => options.accessibilityProvider?.getAriaLabel(element) },
			smoothScrolling: options.smoothScrolling,
			multipleSelectionSupport: options.multipleSelectionSupport,
			keyboardNavigationLabelProvider: options.keyboardNavigationLabelProvider,
			keyboardNavigation: true,
			loopNavigation: false,
			selectOnNavigation: false,
			focusOnMouseMove: false,
			isInteractiveTarget: isCellControl,
			acceptOnClick: false,
		}));
		this.list.domNode.classList.add('ash-table-body');
		this.onDidChangeFocus = Event.map(this.list.onDidChangeFocus, ({ item, index, browserEvent }) => ({
			indexes: index < 0 ? [] : [index], elements: item === undefined ? [] : [item], browserEvent,
		}));
		this.onDidChangeSelection = Event.map(this.list.onDidChangeSelection, ({ items, indexes, browserEvent }) => ({
			elements: items, indexes, browserEvent,
		}));
		this._register(this.list.onDidChangeFocus(({ browserEvent, index }) => {
			if (browserEvent?.type === 'keydown') this.focusRow(index, this.columnOf(browserEvent.target));
		}));
		this._register(this.list.onPointer(({ index }) => this.list.row(index)?.focus()));
		this._register(addDisposableListener(this.list.element, 'focusin', event => {
			const row = (event.target as HTMLElement).closest<HTMLElement>('.ash-table-row');
			if (row) this.setFocus([Number(row.dataset.index)]);
		}));
		this._register(addDisposableListener(this.domNode, 'scroll', () => this.header.refreshRenderRange()));
		this._register(addDisposableListener(this.list.element, 'focusout', event => renderer.releasePinned(event.relatedTarget)));
		this._register(addDisposableListener(this.list.element, 'keydown', event => this.handleKeyDown(event)));
		this._register(this.header.onDidSashReset(index => this.resizeColumn(index, columns[index]!.weight / columns.reduce((sum, column) => sum + column.weight, 0) * 100)));
		let observedWidth = 0;
		const resizeLayout = this._register(new AnimationFrameScheduler(document.defaultView!, () => this.layout(undefined, observedWidth)));
		// Column sizing can change horizontal overflow and ancestor heights; write outside resize observation.
		this._register(observeElementSize(this.domNode, size => {
			if (size.width === observedWidth) { return; }
			observedWidth = size.width;
			resizeLayout.schedule();
		}, { box: 'content-box' }));
	}

	public get length(): number { return this.list.items.length; }
	public row(index: number): TRow { return this.list.items[index]!; }
	public getColumnLabels(): string[] { return this.columns.map(column => column.label); }
	public getFocus(): number[] { return this.list.activeIndex < 0 ? [] : [this.list.activeIndex]; }
	public getSelection(): number[] { return this.list.getSelection(); }

	public splice(start: number, deleteCount: number, elements: readonly TRow[] = []): void {
		this.preserveFocus(() => {
			this.list.splice(start, deleteCount, elements);
			this.domNode.setAttribute('aria-rowcount', String(this.length + 1));
			this.domNode.tabIndex = this.length ? -1 : 0;
		});
	}

	public rerender(): void {
		this.preserveFocus(() => {
			for (let index = 0; index < this.length; index++) this.list.rerender(index);
		});
	}

	private preserveFocus(update: () => void): void {
		const focused = this.domNode.ownerDocument.activeElement;
		if (!focused || !this.list.element.contains(focused)) {
			update();
			return;
		}
		const cell = focused.closest('.ash-table-cell');
		const column = this.columnOf(focused);
		// A template can be rebound to a different record. Only restore a child
		// control if List kept the same logical row through the update.
		const control = cell && focused !== cell ? Array.from(cell.querySelectorAll(controlSelector)).indexOf(focused) : -1;
		const record = this.list.activeItem;
		const rowId = control >= 0 && record !== undefined ? this.identityProvider?.getId(record) : undefined;
		update();
		const sameRow = record === this.list.activeItem || (rowId !== undefined && this.list.indexOfId(rowId) === this.list.activeIndex);
		if (!this.list.row(this.list.activeIndex)?.contains(this.domNode.ownerDocument.activeElement) || !sameRow) {
			this.focusRow(this.list.activeIndex, column, sameRow ? control : -1);
		}
	}

	public layout(height?: number, width = this.domNode.clientWidth): void {
		this.viewportWidth = width;
		const minimumWidth = this.header.minimumSize;
		this.width = Math.max(width, minimumWidth);
		this.header.el.style.width = `${this.width}px`;
		this.list.domNode.style.width = `${this.width}px`;
		if (!this.initializedWidths && width > 0) {
			this.initializedWidths = true;
			const totalWeight = this.columns.reduce((sum, column) => sum + column.weight, 0);
			// Seed sizes before the first layout so SplitView only paints one frame.
			if (totalWeight > 0 && width > minimumWidth) {
				for (const [index, column] of this.columns.entries()) this.resizeColumn(index, column.weight / totalWeight * 100);
			}
		}
		if (this.initializedWidths) this.header.layout(this.width, this.virtualDelegate.headerRowHeight);
		if (height !== undefined) {
			this.list.layout(Math.max(0, height - this.virtualDelegate.headerRowHeight));
		}
	}

	public resizeColumn(index: number, percentage: number): void {
		this.header.resizeView(index, this.width * percentage / 100);
	}

	public setFocus(indexes: number[], browserEvent?: UIEvent): void {
		this.list.setActiveIndex(indexes[0] ?? -1, browserEvent, { reveal: false });
	}

	public setSelection(indexes: number[], browserEvent?: UIEvent): void {
		this.list.setSelection(indexes, browserEvent);
	}

	public domFocus(): void {
		if (this.list.activeIndex < 0 && this.length) this.setFocus([0]);
		this.focusRow(this.list.activeIndex);
	}

	private columnOf(target: EventTarget | null): number | undefined {
		const cell = (target as HTMLElement | null)?.closest('.ash-table-cell');
		return cell ? Number(cell.getAttribute('aria-colindex')) - 1 : undefined;
	}

	private focusRow(index: number, column?: number, control = -1): void {
		if (index < 0) { this.domNode.focus(); return; }
		if (column !== undefined && column >= 0 && column < this.columns.length && this.viewportWidth > 0) {
			// Mount the destination synchronously. The native scroll event arrives after focus.
			const left = this.domNode.scrollLeft;
			const target = this.grid.revealColumn(left, this.viewportWidth, column);
			if (target !== left) this.domNode.scrollLeft = target;
			this.header.refreshRenderRange();
		}
		if (!this.list.row(index)) this.list.reveal(index);
		const row = this.list.row(index);
		const cell = column === undefined ? undefined : row?.querySelector<HTMLElement>(`.ash-table-cell[aria-colindex="${column + 1}"]`);
		if (cell && control >= 0) {
			const target = cell.querySelectorAll<HTMLElement>(controlSelector)[control];
			target?.focus();
			if (target && target.ownerDocument.activeElement === target) return;
		}
		(cell ?? row ?? this.domNode).focus();
	}

	private handleKeyDown(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing || isCellControl(event.target)) return;
		const row = (event.target as HTMLElement).closest<HTMLElement>('.ash-table-row');
		if (!row) return;
		const index = Number(row.dataset.index);
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			const column = this.columnOf(event.target) ?? -1;
			const next = column + (event.key === 'ArrowLeft' ? -1 : 1);
			this.focusRow(index, Math.max(0, Math.min(next, this.columns.length - 1)));
			event.preventDefault();
		} else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			this.setFocus([index], event);
			this.setSelection([index], event);
			this.list.acceptActive(event);
		}
	}
}
