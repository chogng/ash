import type { DragAndDropData } from '../../dnd.js';
import type { PointerDragAndDrop } from '../dnd/pointerDnd.js';
import { DropPosition as ListDragOverEffectPosition } from '../dnd/dnd.js';
import type { VirtualRange } from '../../../common/virtualizer.js';

export interface IKeyboardNavigationLabelProvider<T> {
	getKeyboardNavigationLabel(element: T): { toString(): string | undefined; } | { toString(): string | undefined; }[] | undefined;
}

export interface IListElementRenderDetails {
	readonly height?: number;
	readonly onScroll?: boolean;
}

export interface IListVirtualDelegate<T> {
	getHeight(element: T): number;
	getTemplateId(element: T): string;
}

export interface IListRenderer<T, TTemplateData> {
	readonly templateId: string;
	renderTemplate(container: HTMLElement): TTemplateData;
	renderElement(element: T, index: number, templateData: TTemplateData, details?: IListElementRenderDetails): void;
	disposeElement?(element: T, index: number, templateData: TTemplateData, details?: IListElementRenderDetails): void;
	disposeTemplate(templateData: TTemplateData): void;
}

export interface IListViewportAnchor {
	readonly id: string;
	readonly viewportTop: number;
}

export interface DynamicListOptions<T> {
	readonly supportDynamicHeights: true;
	readonly ariaLabel?: string;
	/** Native controls own drag and drop in a hosted viewport. */
	readonly dnd?: never;
	/** Omit for rows addressed by position, such as blank lines in a large grid. */
	readonly getId?: (item: T) => string;
	readonly getHeight: (item: T) => number;
	/** Omit to let the list create its own ScrollableElement. Hosted rows share an existing viewport. */
	readonly viewport?: HTMLDivElement;
	/** Keep native text selections and their intervening rows attached. */
	readonly userSelection?: boolean;
	/** Extra tab stops on either side of an offscreen focused or selected row. */
	readonly focusNeighbors?: number;
	/** Observe the viewport and the border boxes of mounted rows while windowing. */
	readonly onDidResize?: (entries: readonly ResizeObserverEntry[]) => void;
	/** Hosted rows share scrolling with their parent. Sheet also supplies the owners of merged cells. */
	readonly getRenderRange?: () => (VirtualRange & { additionalRows?: Iterable<number>; }) | undefined;
	/** Supplying a pending scroll position lets the owner coordinate layout with its own rendering pass. */
	readonly getScrollTop?: () => number;
	readonly overscan?: () => number;
	readonly neighbors?: () => number;
	/** Keep active content such as editors and media attached across scrolls. */
	readonly keepMounted?: (id: string) => boolean;
	/** Reconcile pinned rows after the native selection or its pointer origin changes. */
	readonly onDidChangePinnedRows?: () => void;

	/** Snapshot state for the entire batch before removing any nodes. */
	readonly beforeRemove?: (ids: readonly string[]) => void;
	readonly disposeItem: (id: string) => void;
	readonly renderRow: (item: T, index: number, details: IListElementRenderDetails) => HTMLElement | undefined;
	readonly onDidMount?: (item: T) => void;
	readonly beforeLayout?: () => void;
}

export interface ListAccessibilityProvider<T> {
	readonly getRole?: (item: T) => 'option' | 'treeitem' | 'row' | 'presentation';
	readonly getAriaLabel?: (item: T) => string | undefined;
	readonly getAriaLevel?: (item: T) => number | undefined;
	readonly getAriaSetSize?: (item: T) => number | undefined;
	readonly getAriaPosInSet?: (item: T) => number | undefined;
	readonly isExpanded?: (item: T) => boolean | undefined;
	readonly isChecked?: (item: T) => boolean | 'mixed' | undefined;
	readonly isDisabled?: (item: T) => boolean | undefined;
}

export const ListDragTargetSector = Object.freeze({ Top: 'top', CenterTop: 'center-top', CenterBottom: 'center-bottom', Bottom: 'bottom' } as const);
export type ListDragTargetSector = typeof ListDragTargetSector[keyof typeof ListDragTargetSector];

export { ListDragOverEffectPosition };
export type ListInsertionPosition = Exclude<ListDragOverEffectPosition, 'over'>;

/** A reorder stays inside one collection. By default each position identifies an item by its flat index. */
export interface ListReorder<T = number> {
	/** Mount the preview over the handle, or decline the drag. DnD moves and removes it. */
	createDragPreview(handle: HTMLElement): HTMLElement | undefined;
	onReorder(source: T, target: T, position: ListInsertionPosition, copy: boolean): void;
}

/** Reorder rows by their handle while other rows can still use native transfers. */
export interface ListRowReorder<T> {
	/** Share the gesture with other pointer receivers, such as a composer. */
	readonly pointerDragAndDrop?: PointerDragAndDrop;
	getDragOptions?(element: T): { readonly axis: 'vertical' | 'both'; readonly data?: unknown; };
	getDragHandle(element: T): HTMLElement | undefined;
	resolveDrop(source: T, target: T, sector: ListDragTargetSector): {
		readonly position: ListDragOverEffectPosition;
		/** An insertion after a branch can belong to its last visible descendant. */
		readonly feedbackIndex?: number;
		readonly autoExpand?: boolean;
		readonly label?: string;
		drop(): void;
	} | undefined;
}

export type ListDragData<T> = DragAndDropData<T>;

export interface ListDragOverReaction {
	readonly accept: boolean;
	readonly effect?: 'copy' | 'move';
	readonly position?: ListDragOverEffectPosition;
	readonly feedback?: readonly number[];
}

/** HTML drag-and-drop policy owned by a flat List consumer. */
export interface ListDragAndDrop<T> {
	getDragURI(element: T): string | undefined;
	onDragStart?: (data: ListDragData<T>, browserEvent: DragEvent) => void;
	onDragOver: (data: ListDragData<T>, target: T | undefined, targetIndex: number | undefined, targetSector: ListDragTargetSector | undefined, browserEvent: DragEvent) => boolean | ListDragOverReaction;
	onDragLeave?: (data: ListDragData<T>, target: T | undefined, targetIndex: number | undefined, browserEvent: DragEvent) => void;
	drop: (data: ListDragData<T>, target: T | undefined, targetIndex: number | undefined, targetSector: ListDragTargetSector | undefined, browserEvent: DragEvent) => void;
	onDragEnd?: (browserEvent: DragEvent) => void;
}
