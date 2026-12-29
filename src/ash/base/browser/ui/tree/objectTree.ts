import type { IListElementRenderDetails, IListViewportAnchor, IListVirtualDelegate, ListAccessibilityProvider, ListRowReorder } from '../list/list.js';
import { RowCache, type IRow } from '../list/rowCache.js';
import type { DynamicTreeOptions, IFindWidgetStyles } from './abstractTree.js';
import type { IListStyles } from '../list/listWidget.js';
import { Emitter, Event } from '../../../common/event.js';
import type { ITreeNode, ITreeRenderer, TreeContextMenuEvent } from './tree.js';
import { Disposable } from '../../../common/lifecycle.js';
import { AbstractTree } from './abstractTree.js';
import { CompressibleObjectTreeModel, type CompressibleObjectTreeModelOptions, type CompressibleTreeElement, type CompressedTreeNode } from './compressedObjectTreeModel.js';
import { ObjectTreeModel, type ObjectTreeElement, type ObjectTreeModelOptions, type ObjectTreeNode } from './objectTreeModel.js';
import { flattenTreeNodes, mapTreeDragData, type TreeDragAndDrop, type TreeFindMatchType, type TreeFindMode, type TreeFindResult, type TreeIndentGuides, type TreeKeyboardNavigationLabelProvider, type TreePointerTarget, type TreeSelectionPresentation, type TreeTwistieState, type TreeVisibleSplice } from './tree.js';

export interface ObjectTreeOptions<TNode> {
	readonly styles?: IListStyles;
	readonly findWidgetStyles?: IFindWidgetStyles;
	readonly ariaLabel?: string;
	readonly accessibilityProvider?: Pick<ListAccessibilityProvider<TNode>, 'getAriaLabel' | 'isChecked' | 'isDisabled'>;
	readonly sizing?: 'fit-content';
	readonly smoothScrolling?: boolean;
	readonly indent?: number;
	readonly defaultIndent?: number;
	readonly indentGuides?: TreeIndentGuides;
	readonly twistieAdditionalCssClass?: (element: TNode) => string | undefined;
	readonly expandOnDoubleClick?: boolean;
	readonly expandOnlyOnTwistieClick?: boolean | ((element: TNode) => boolean);
	readonly getHeight?: (element: TNode) => number;
	readonly dnd?: TreeDragAndDrop<TNode>;
	readonly reorder?: ListRowReorder<TNode>;
	readonly keyboardNavigationLabelProvider?: TreeKeyboardNavigationLabelProvider<TNode>;
	readonly findMode?: TreeFindMode;
	readonly findMatchType?: TreeFindMatchType;
	readonly selectionPresentation?: TreeSelectionPresentation;
	readonly multipleSelectionSupport?: boolean;
	readonly enableStickyScroll?: boolean;
	readonly stickyScrollMaxItemCount?: number;
	readonly modelOptions: ObjectTreeModelOptions<TNode>;
	readonly onWillRender?: () => void;
	readonly reuseRows?: boolean;
	/** Releases resources for a discarded row or replaced payload; data-tree-id identifies its model node. */
	readonly onDidRemoveRow?: (row: HTMLDivElement) => void;
	readonly renderElement: (element: TNode, node: ObjectTreeNode<TNode>) => HTMLElement;
	/** Projects a renderer-owned CSS class onto the list row, including retained rows. */
	readonly rowClassName?: (element: TNode) => string | undefined;
	readonly virtualDelegate?: never;
	readonly renderers?: never;
	readonly renderTwistie?: (element: TNode, state: TreeTwistieState, container: HTMLSpanElement) => void;
}

/** Template renderers own reusable content, while the tree retains row structure and ARIA. */
export interface ObjectTreeRendererOptions<T> extends Omit<ObjectTreeOptions<T>, 'renderElement' | 'virtualDelegate' | 'renderers' | 'getHeight'> {
	readonly renderElement?: never;
	readonly getHeight?: never;
	/** Disable windowing when the host cannot measure its viewport. */
	readonly virtualized?: boolean;
	readonly virtualDelegate: IListVirtualDelegate<T>;
	readonly renderers: readonly ITreeRenderer<T, any, any>[];
}

export interface DynamicObjectTreeOptions<T> extends DynamicTreeOptions<T> {
	readonly modelOptions: ObjectTreeModelOptions<T>;
	readonly onWillRender?: () => void;
}

export interface ObjectTreeActivateEvent<TNode> {
	readonly element: TNode;
	readonly node: ObjectTreeNode<TNode>;
	readonly browserEvent: MouseEvent | KeyboardEvent;
}

export interface ObjectTreePointerEvent<TNode> {
	readonly element: TNode;
	readonly node: ObjectTreeNode<TNode>;
	readonly target: TreePointerTarget;
	readonly browserEvent: MouseEvent;
}

export interface ObjectTreeAcceptEvent<TNode> {
	readonly element: TNode;
	readonly node: ObjectTreeNode<TNode>;
	readonly browserEvent: KeyboardEvent;
}

export interface ObjectTreeFocusChangeEvent<TNode> {
	readonly element: TNode | undefined;
	readonly node: ObjectTreeNode<TNode> | undefined;
	readonly browserEvent: UIEvent | undefined;
}

export interface ObjectTreeSelectionChangeEvent<TNode> {
	readonly elements: readonly TNode[];
	readonly nodes: readonly ObjectTreeNode<TNode>[];
	readonly browserEvent: UIEvent | undefined;
}

export interface ObjectTreeCollapseStateChangeEvent<TNode> {
	readonly element: TNode;
	readonly node: ObjectTreeNode<TNode>;
	readonly collapsed: boolean;
	readonly browserEvent: MouseEvent | KeyboardEvent | undefined;
}

export interface ObjectTreeFindResult<TNode> {
	readonly pattern: string;
	readonly matches: readonly TNode[];
	readonly activeMatch: TNode | undefined;
}

/** Model-driven accessible tree view for ordinary single-action rows. */
export class ObjectTree<TNode> extends Disposable {
	readonly element: HTMLDivElement;
	readonly domNode: HTMLDivElement;
	readonly model: ObjectTreeModel<TNode>;
	private readonly tree: AbstractTree<TNode, ObjectTreeNode<TNode>>;
	private readonly _onPointer = this._register(new Emitter<ObjectTreePointerEvent<TNode>>());
	private readonly _onDidDoubleClick = this._register(new Emitter<ObjectTreePointerEvent<TNode>>());
	private readonly _onDidAccept = this._register(new Emitter<ObjectTreeAcceptEvent<TNode>>());
	private readonly _onDidChangeFocus = this._register(new Emitter<ObjectTreeFocusChangeEvent<TNode>>());
	private readonly _onDidChangeSelection = this._register(new Emitter<ObjectTreeSelectionChangeEvent<TNode>>());
	private readonly _onDidChangeCollapseState = this._register(new Emitter<ObjectTreeCollapseStateChangeEvent<TNode>>());
	private readonly _onDidActivate = this._register(new Emitter<ObjectTreeActivateEvent<TNode>>());
	private readonly _onDidChangeFind = this._register(new Emitter<ObjectTreeFindResult<TNode>>());
	private readonly onWillRender: (() => void) | undefined;
	private collapseBrowserEvent: { readonly id: string; readonly event: MouseEvent | KeyboardEvent; } | undefined;

	readonly onPointer: Event<ObjectTreePointerEvent<TNode>> = this._onPointer.event;
	readonly onContextMenu: Event<TreeContextMenuEvent<TNode>>;
	readonly onDidDoubleClick: Event<ObjectTreePointerEvent<TNode>> = this._onDidDoubleClick.event;
	readonly onDidAccept: Event<ObjectTreeAcceptEvent<TNode>> = this._onDidAccept.event;
	readonly onDidChangeFocus: Event<ObjectTreeFocusChangeEvent<TNode>> = this._onDidChangeFocus.event;
	readonly onDidChangeSelection: Event<ObjectTreeSelectionChangeEvent<TNode>> = this._onDidChangeSelection.event;
	readonly onDidChangeCollapseState: Event<ObjectTreeCollapseStateChangeEvent<TNode>> = this._onDidChangeCollapseState.event;
	/** @deprecated Prefer the semantic pointer, accept, and collapse events. */
	readonly onDidActivate: Event<ObjectTreeActivateEvent<TNode>> = this._onDidActivate.event;
	readonly onDidChangeFind: Event<ObjectTreeFindResult<TNode>> = this._onDidChangeFind.event;
	readonly onDidScroll: Event<number>;
	get onDidRenderRows(): Event<void> { return this.tree.onDidRenderRows; }

	public updateOptions(options: Pick<ObjectTreeOptions<TNode>, 'indent' | 'defaultIndent' | 'indentGuides' | 'twistieAdditionalCssClass' | 'smoothScrolling'>): void {
		this.tree.updateOptions({ ...options, twistieAdditionalCssClass: options.twistieAdditionalCssClass ? node => options.twistieAdditionalCssClass!(node.element) : undefined });
	}

	constructor(container: HTMLElement, options: ObjectTreeOptions<TNode> | ObjectTreeRendererOptions<TNode> | DynamicObjectTreeOptions<TNode>) {
		super();
		this.onWillRender = options.onWillRender;
		this.model = this._register(new ObjectTreeModel(options.modelOptions));
		this.tree = this._register(this.createTree(container, options));
		this.element = this.tree.element;
		this.domNode = this.tree.domNode;
		this.onDidScroll = this.tree.onDidScroll;
		this.onContextMenu = Event.map(this.tree.onContextMenu, ({ element, ...event }) => ({ ...event, element: element?.element }));
		this._register(this.model.onDidChange(({ kind, node, visibleSplice }) => {
			if (kind === 'rerender') {
				this.onWillRender?.();
				this.tree.rerender(node?.id);
				return;
			}
			this.render(kind === 'structure' || kind === 'sort', visibleSplice);
			if (kind === 'filter' && 'renderers' in options && options.renderers?.length) for (const node of this.model.visibleNodes) this.tree.rerender(node.id);
		}));
		this._register(this.model.onDidChangeCollapseState(({ node, collapsed }) => {
			this._onDidChangeCollapseState.fire({ element: node.element, node, collapsed, browserEvent: this.collapseBrowserEvent?.id === node.id ? this.collapseBrowserEvent.event : undefined });
		}));
		this._register(this.tree.onPointer(({ element: node, target, browserEvent }) => {
			this._onPointer.fire({ element: node.element, node, target, browserEvent });
		}));
		this._register(this.tree.onDidDoubleClick(({ element: node, target, browserEvent }) => {
			this._onDidDoubleClick.fire({ element: node.element, node, target, browserEvent });
		}));
		this._register(this.tree.onDidAccept(({ element: node, browserEvent }) => {
			this._onDidAccept.fire({ element: node.element, node, browserEvent });
		}));
		this._register(this.tree.onDidChangeFocus(({ element: node, browserEvent }) => {
			this._onDidChangeFocus.fire({ element: node?.element, node, browserEvent });
		}));
		this._register(this.tree.onDidChangeSelection(({ elements: nodes, browserEvent }) => {
			this._onDidChangeSelection.fire({ elements: nodes.map((node) => node.element), nodes, browserEvent });
		}));
		this._register(this.tree.onDidRequestCollapseChange(({ element: node, expanded, browserEvent }) => {
			this.collapseBrowserEvent = { id: node.id, event: browserEvent };
			try {
				if (expanded) this.model.expand(node.id);
				else this.model.collapse(node.id);
			} finally {
				this.collapseBrowserEvent = undefined;
			}
		}));
		this._register(this.tree.onDidActivate(({ element: node, browserEvent }) => {
			this._onDidActivate.fire({ element: node.element, node, browserEvent });
		}));
		this._register(this.tree.onDidChangeFind((event: TreeFindResult<ObjectTreeNode<TNode>>) => {
			this._onDidChangeFind.fire({ pattern: event.pattern, matches: event.matches.map((node) => node.element), activeMatch: event.activeMatch?.element });
		}));
		this.render(true);
	}

	private createTree(container: HTMLElement, options: ObjectTreeOptions<TNode> | ObjectTreeRendererOptions<TNode> | DynamicObjectTreeOptions<TNode>): AbstractTree<TNode, ObjectTreeNode<TNode>> {
		if ('supportDynamicHeights' in options) {
			return new AbstractTree<TNode, ObjectTreeNode<TNode>>(container, {
				...options, getHeight: node => options.getHeight(node.element),
				renderRow: (node, index, details) => options.renderRow(node.element, index, details),
				onDidMount: node => options.onDidMount?.(node.element),
			});
		}
		const expandOnlyOnTwistieClick = options.expandOnlyOnTwistieClick;
		const renderers = new Map(options.renderers?.map(renderer => [renderer.templateId, renderer]));
		if (renderers.size ? !options.virtualDelegate || options.renderElement : !options.renderElement) {
			this.dispose();
			throw new TypeError('ObjectTree requires either a render callback or a virtual delegate with renderers');
		}
		const templates = renderers.size ? this._register(new RowCache<ITreeNode<TNode>>(renderers, container.ownerDocument)) : undefined;
		const mounted = new Map<HTMLElement, { row: IRow; node: ObjectTreeNode<TNode>; index: number; details: IListElementRenderDetails; }>();
		const release = (row: HTMLDivElement): void => {
			const content = row.querySelector<HTMLElement>(':scope > .ash-tree-row-inner > .ash-tree-contents')?.firstElementChild;
			const entry = content && mounted.get(content as HTMLElement);
			if (entry) {
				mounted.delete(content as HTMLElement);
				try { renderers.get(entry.row.templateId)!.disposeElement?.(entry.node, entry.index, entry.row.templateData, entry.details); }
				finally { templates!.release(entry.row); }
			}
			options.onDidRemoveRow?.(row);
		};
		return new AbstractTree<TNode, ObjectTreeNode<TNode>>(container, {
			styles: options.styles,
			findWidgetStyles: options.findWidgetStyles,
			ariaLabel: options.ariaLabel,
			accessibilityProvider: options.accessibilityProvider,
			sizing: options.sizing,
			smoothScrolling: options.smoothScrolling,
			indent: options.indent,
			defaultIndent: options.defaultIndent,
			indentGuides: options.indentGuides,
			twistieAdditionalCssClass: options.twistieAdditionalCssClass ? node => options.twistieAdditionalCssClass!(node.element) : undefined,
			expandOnDoubleClick: options.expandOnDoubleClick,
			expandOnlyOnTwistieClick: typeof expandOnlyOnTwistieClick === 'function' ? (node) => expandOnlyOnTwistieClick(node.element) : expandOnlyOnTwistieClick,
			getHeight: options.virtualDelegate && options.virtualized !== false ? node => options.virtualDelegate!.getHeight(node.element) : options.getHeight ? node => options.getHeight!(node.element) : undefined,
			dnd: options.dnd ? mapDragAndDrop(options.dnd) : undefined,
			reorder: options.reorder,
			keyboardNavigationLabelProvider: options.keyboardNavigationLabelProvider,
			findMode: options.findMode,
			findMatchType: options.findMatchType,
			selectionPresentation: options.selectionPresentation,
			multipleSelectionSupport: options.multipleSelectionSupport,
			enableStickyScroll: options.enableStickyScroll,
			stickyScrollMaxItemCount: options.stickyScrollMaxItemCount,
			reuseRows: templates ? false : options.reuseRows,
			rowClassName: options.rowClassName && (node => options.rowClassName!(node.element)),
			onDidRemoveRow: templates ? release : options.onDidRemoveRow,
			updateElement: templates ? (node, index, content) => {
				const entry = mounted.get(content);
				if (!entry || entry.index === index) return;
				const renderer = renderers.get(entry.row.templateId)!;
				renderer.disposeElement?.(entry.node, entry.index, entry.row.templateData, entry.details);
				entry.node = node;
				entry.index = index;
				renderer.renderElement(node, index, entry.row.templateData, entry.details);
			} : undefined,
			renderElement: (node, index) => {
				if (!templates) return options.renderElement!(node.element, node);
				const { row } = templates.alloc(options.virtualDelegate!.getTemplateId(node.element));
				row.domNode.classList.add('ash-tree-template');
				const renderer = renderers.get(row.templateId)!;
				const details = { height: options.virtualDelegate!.getHeight(node.element) };
				try { renderer.renderElement(node, index, row.templateData, details); }
				catch (error) {
					try { renderer.disposeElement?.(node, index, row.templateData, details); }
					finally { templates.release(row); }
					throw error;
				}
				mounted.set(row.domNode, { row, node, index, details });
				return row.domNode;
			},
			renderTwistie: options.renderTwistie
				? (node, state, container) => options.renderTwistie!(node.element, state, container)
				: undefined,
		});
	}

	setChildren(children: readonly ObjectTreeElement<TNode>[]): void {
		this.model.setChildren(children);
	}

	setNodeChildren(parentId: string, children: readonly ObjectTreeElement<TNode>[]): void {
		this.model.setNodeChildren(parentId, children);
	}

	collapse(id: string): boolean {
		return this.model.collapse(id);
	}

	expand(id: string): boolean {
		return this.model.expand(id);
	}

	toggleCollapsed(id: string): boolean {
		return this.model.toggleCollapsed(id);
	}

	/** Changes the direct children of a branch, or the root rows when no parent is supplied. */
	setChildrenCollapsed(parentId: string | undefined, collapsed: boolean): void {
		const children = parentId === undefined ? this.model.rootNodes : this.model.getNode(parentId)?.children ?? [];
		// Collapse listeners can rebuild rows while the operation is in progress.
		for (const id of children.map(child => child.id)) {
			const child = this.model.getNode(id);
			if (!child?.collapsible || child.collapsed === collapsed) continue;
			if (collapsed) this.collapse(id);
			else this.expand(id);
		}
	}

	collapseRecursive(id: string): boolean {
		return this.model.collapseRecursive(id);
	}

	expandRecursive(id: string): boolean {
		return this.model.expandRecursive(id);
	}

	expandTo(id: string): boolean {
		return this.model.expandTo(id);
	}
	isCollapsed(id: string): boolean | undefined { return this.model.getNode(id)?.collapsed; }

	public layout(height: number, width?: number): void { this.tree.layout(height, width); }

	get focus(): TNode | undefined {
		return this.tree.focus?.element;
	}

	get selection(): readonly TNode[] {
		return this.tree.selection.map((node) => node.element);
	}
	getVisibleElements(): readonly TNode[] { return this.model.visibleNodes.map((node) => node.element); }
	/** Includes offscreen rows, respecting the tree's current find filter. */
	protected get viewNodes(): readonly ObjectTreeNode<TNode>[] { return this.tree.items; }
	openFind(): void { this.tree.openFind(); }
	closeFind(): void { this.tree.closeFind(); }
	get findMode(): TreeFindMode { return this.tree.findMode; }
	set findMode(mode: TreeFindMode) { this.tree.findMode = mode; }

	domFocus(): void { this.tree.domFocus(); }
	rerender(id?: string): void { this.model.rerender(id); }

	setFocus(id: string, browserEvent?: UIEvent): void {
		this.tree.setFocus(id, browserEvent);
	}

	get contentHeight(): number { return this.tree.contentHeight; }
	get scrollable() { return this.tree.scrollable; }
	layoutViewport(anchor?: 'bottom' | IListViewportAnchor): void { this.tree.layoutViewport(anchor); }
	getViewportAnchor(edge: 'top' | 'bottom' = 'top') { return this.tree.getViewportAnchor(edge); }
	indexOfId(id: string): number { return this.tree.indexOfId(id); }
	elementAt(position: number): TNode | undefined { return this.tree.elementAt(position); }
	measureRows(width: number | undefined, measurements: readonly [string, number][]): boolean { return this.tree.measureRows(width, measurements); }
	withScrollAnchorAtBottom(update: () => void): void { this.tree.withScrollAnchorAtBottom(update); }
	hasUnrenderedNeighbor(id: string, direction: 'previous' | 'next'): boolean { return this.tree.hasUnrenderedNeighbor(id, direction); }
	get scrollElement(): HTMLElement { return this.tree.scrollElement; }
	get scrollTop(): number { return this.tree.scrollTop; }
	set scrollTop(top: number) { this.tree.scrollTop = top; }
	reveal(id: string, relativeTop?: number): void { this.tree.reveal(id, relativeTop); }
	getRelativeTop(id: string): number | null { return this.tree.getRelativeTop(id); }

	setSelection(ids: readonly string[], browserEvent?: UIEvent): void {
		this.tree.setSelection(ids, browserEvent);
	}

	setFindPattern(pattern: string): void { this.tree.setFindPattern(pattern); }
	findNext(): TNode | undefined { return this.tree.findNext()?.element; }
	findPrevious(): TNode | undefined { return this.tree.findPrevious()?.element; }
	clearFind(): void { this.tree.clearFind(); }

	updateElementHeight(id: string, height: number | undefined): void { this.tree.updateElementHeight(id, height); }
	getStickyScrollState(headers: readonly { id: string; }[]) { return this.tree.getStickyScrollState(headers); }
	getElementTop(id: string): number | undefined { return this.tree.getElementTop(id); }

	private render(structureChanged: boolean, visibleSplice?: TreeVisibleSplice<ObjectTreeNode<TNode>>): void {
		this.onWillRender?.();
		if (structureChanged) this.tree.setFindCandidates(() => flattenTreeNodes(this.model.rootNodes));
		if (visibleSplice) this.tree.spliceVisibleItems(this.model.visibleNodes, visibleSplice);
		else this.tree.items = this.model.visibleNodes;
		// Removed nodes may still have detached rows; release them after the new visible rows are mounted.
		if (structureChanged) this.tree.clearRetainedRows();
	}
}

function mapDragAndDrop<T>(dnd: TreeDragAndDrop<T>): TreeDragAndDrop<ObjectTreeNode<T>> {
	const elements = (nodes: readonly ObjectTreeNode<T>[]) => nodes.map((node) => node.element);
	return {
		getDragURI: (node) => dnd.getDragURI(node.element),
		getDragLabel: dnd.getDragLabel ? (nodes, event) => dnd.getDragLabel!(elements(nodes), event) : undefined,
		onDragStart: dnd.onDragStart ? (data, event) => dnd.onDragStart!(mapTreeDragData(data, (node) => node.element), event) : undefined,
		onDragOver: (data, target, index, sector, event) => dnd.onDragOver(mapTreeDragData(data, (node) => node.element), target?.element, index, sector, event),
		onDragLeave: dnd.onDragLeave ? (data, target, index, event) => dnd.onDragLeave!(mapTreeDragData(data, (node) => node.element), target?.element, index, event) : undefined,
		drop: (data, target, index, sector, event) => dnd.drop(mapTreeDragData(data, (node) => node.element), target?.element, index, sector, event),
		onDragEnd: dnd.onDragEnd,
	};
}

export interface CompressibleKeyboardNavigationLabelProvider<T> {
	getKeyboardNavigationLabel(element: T): string | readonly string[] | undefined;
	getCompressedNodeKeyboardNavigationLabel(elements: readonly T[]): string | readonly string[] | undefined;
}

export interface CompressibleObjectTreeOptions<T> {
	readonly styles?: IListStyles;
	readonly findWidgetStyles?: IFindWidgetStyles;
	readonly onWillRender?: () => void;
	readonly reuseRows?: boolean;
	readonly onDidRemoveRow?: (row: HTMLDivElement) => void;
	readonly ariaLabel?: string;
	readonly accessibilityProvider?: Pick<ListAccessibilityProvider<T>, 'getAriaLabel'>;
	readonly multipleSelectionSupport?: boolean;
	readonly smoothScrolling?: boolean;
	readonly indent?: number;
	readonly indentGuides?: TreeIndentGuides;
	readonly twistieAdditionalCssClass?: (elements: readonly T[]) => string | undefined;
	readonly expandOnDoubleClick?: boolean;
	readonly expandOnlyOnTwistieClick?: boolean | ((elements: readonly T[]) => boolean);
	readonly getHeight?: (elements: readonly T[]) => number;
	readonly dnd?: TreeDragAndDrop<T>;
	readonly keyboardNavigationLabelProvider?: CompressibleKeyboardNavigationLabelProvider<T>;
	readonly findMode?: TreeFindMode;
	readonly findMatchType?: TreeFindMatchType;
	readonly enableStickyScroll?: boolean;
	readonly stickyScrollMaxItemCount?: number;
	readonly modelOptions: CompressibleObjectTreeModelOptions<T>;
	readonly renderCompressedElements: (elements: readonly T[], node: ObjectTreeNode<CompressedTreeNode<T>>) => HTMLElement;
	readonly renderTwistie?: (elements: readonly T[], state: TreeTwistieState, container: HTMLSpanElement) => void;
}

export interface CompressibleTreePointerEvent<T> {
	readonly element: T;
	readonly elements: readonly T[];
	readonly node: ObjectTreeNode<CompressedTreeNode<T>>;
	readonly target: TreePointerTarget;
	readonly browserEvent: MouseEvent;
}

export interface CompressibleTreeAcceptEvent<T> {
	readonly element: T;
	readonly elements: readonly T[];
	readonly node: ObjectTreeNode<CompressedTreeNode<T>>;
	readonly browserEvent: KeyboardEvent;
}

export interface CompressibleTreeFocusChangeEvent<T> {
	readonly element: T | undefined;
	readonly elements: readonly T[];
	readonly browserEvent: UIEvent | undefined;
}

export interface CompressibleTreeSelectionChangeEvent<T> {
	readonly elements: readonly T[];
	readonly compressedElements: readonly (readonly T[])[];
	readonly browserEvent: UIEvent | undefined;
}

/** Object tree widget whose rows represent maximal compressible single-child chains. */
export class CompressibleObjectTree<T> extends Disposable {
	readonly onContextMenu: Event<TreeContextMenuEvent<T>>;
	private collapseBrowserEvent: { readonly id: string; readonly event: MouseEvent | KeyboardEvent; } | undefined;
	readonly element: HTMLDivElement;
	readonly domNode: HTMLDivElement;
	readonly model: CompressibleObjectTreeModel<T>;
	private readonly tree: AbstractTree<CompressedTreeNode<T>, ObjectTreeNode<CompressedTreeNode<T>>>;
	private readonly _onPointer = this._register(new Emitter<CompressibleTreePointerEvent<T>>());
	private readonly _onDidDoubleClick = this._register(new Emitter<CompressibleTreePointerEvent<T>>());
	private readonly _onDidAccept = this._register(new Emitter<CompressibleTreeAcceptEvent<T>>());
	private readonly _onDidChangeFocus = this._register(new Emitter<CompressibleTreeFocusChangeEvent<T>>());
	private readonly _onDidChangeSelection = this._register(new Emitter<CompressibleTreeSelectionChangeEvent<T>>());
	private readonly _onDidChangeCollapseState = this._register(new Emitter<{ readonly element: T; readonly elements: readonly T[]; readonly collapsed: boolean; readonly browserEvent: MouseEvent | KeyboardEvent | undefined; }>());

	readonly onPointer: Event<CompressibleTreePointerEvent<T>> = this._onPointer.event;
	readonly onDidDoubleClick: Event<CompressibleTreePointerEvent<T>> = this._onDidDoubleClick.event;
	readonly onDidAccept: Event<CompressibleTreeAcceptEvent<T>> = this._onDidAccept.event;
	readonly onDidChangeFocus: Event<CompressibleTreeFocusChangeEvent<T>> = this._onDidChangeFocus.event;
	readonly onDidChangeSelection: Event<CompressibleTreeSelectionChangeEvent<T>> = this._onDidChangeSelection.event;
	readonly onDidChangeCollapseState: Event<{ readonly element: T; readonly elements: readonly T[]; readonly collapsed: boolean; readonly browserEvent: MouseEvent | KeyboardEvent | undefined; }> = this._onDidChangeCollapseState.event;

	public updateOptions(options: Pick<CompressibleObjectTreeOptions<T>, 'indent' | 'indentGuides' | 'twistieAdditionalCssClass' | 'smoothScrolling'>): void {
		this.tree.updateOptions({ ...options, twistieAdditionalCssClass: options.twistieAdditionalCssClass ? node => options.twistieAdditionalCssClass!(node.element.elements) : undefined });
	}

	constructor(container: HTMLElement, private readonly options: CompressibleObjectTreeOptions<T>) {
		super();
		const expandOnlyOnTwistieClick = options.expandOnlyOnTwistieClick;
		this.model = this._register(new CompressibleObjectTreeModel(options.modelOptions));
		this.tree = this._register(new AbstractTree(container, {
			styles: options.styles,
			findWidgetStyles: options.findWidgetStyles,
			ariaLabel: options.ariaLabel,
			accessibilityProvider: { getAriaLabel: node => options.accessibilityProvider?.getAriaLabel?.(node.elements.at(-1)!) },
			multipleSelectionSupport: options.multipleSelectionSupport,
			smoothScrolling: options.smoothScrolling,
			indent: options.indent,
			indentGuides: options.indentGuides,
			twistieAdditionalCssClass: options.twistieAdditionalCssClass ? node => options.twistieAdditionalCssClass!(node.element.elements) : undefined,
			expandOnDoubleClick: options.expandOnDoubleClick,
			expandOnlyOnTwistieClick: typeof expandOnlyOnTwistieClick === 'function' ? (node) => expandOnlyOnTwistieClick(node.element.elements) : expandOnlyOnTwistieClick,
			getHeight: options.getHeight ? (node) => options.getHeight!(node.element.elements) : undefined,
			dnd: options.dnd ? mapCompressedDragAndDrop(options.dnd) : undefined,
			keyboardNavigationLabelProvider: options.keyboardNavigationLabelProvider ? { getKeyboardNavigationLabel: (compressed) => options.keyboardNavigationLabelProvider!.getCompressedNodeKeyboardNavigationLabel(compressed.elements) } : undefined,
			findMode: options.findMode,
			findMatchType: options.findMatchType,
			enableStickyScroll: options.enableStickyScroll,
			stickyScrollMaxItemCount: options.stickyScrollMaxItemCount,
			reuseRows: options.reuseRows,
			onDidRemoveRow: options.onDidRemoveRow,
			renderElement: (node) => options.renderCompressedElements(node.element.elements, node),
			renderTwistie: options.renderTwistie ? (node, state, container) => options.renderTwistie!(node.element.elements, state, container) : undefined,
		}));
		this.element = this.tree.element;
		this.domNode = this.tree.domNode;
		this._register(this.model.onDidChange(() => this.render()));
		this.onContextMenu = Event.map(this.tree.onContextMenu, ({ element, ...event }) => ({ ...event, element: element ? lastCompressedElement(element.element.elements) : undefined }));
		this._register(this.model.onDidChangeCollapseState(({ node, collapsed }) => this._onDidChangeCollapseState.fire({ element: lastCompressedElement(node.element.elements), elements: node.element.elements, collapsed, browserEvent: this.collapseBrowserEvent?.id === node.id ? this.collapseBrowserEvent.event : undefined })));
		this._register(this.tree.onPointer(({ element: node, target, browserEvent }) => this._onPointer.fire({ element: lastCompressedElement(node.element.elements), elements: node.element.elements, node, target, browserEvent })));
		this._register(this.tree.onDidDoubleClick(({ element: node, target, browserEvent }) => this._onDidDoubleClick.fire({ element: lastCompressedElement(node.element.elements), elements: node.element.elements, node, target, browserEvent })));
		this._register(this.tree.onDidAccept(({ element: node, browserEvent }) => this._onDidAccept.fire({ element: lastCompressedElement(node.element.elements), elements: node.element.elements, node, browserEvent })));
		this._register(this.tree.onDidChangeFocus(({ element: node, browserEvent }) => this._onDidChangeFocus.fire({ element: node ? lastCompressedElement(node.element.elements) : undefined, elements: node?.element.elements ?? [], browserEvent })));
		this._register(this.tree.onDidChangeSelection(({ elements: nodes, browserEvent }) => this._onDidChangeSelection.fire({ elements: nodes.map((node) => lastCompressedElement(node.element.elements)), compressedElements: nodes.map((node) => node.element.elements), browserEvent })));
		this._register(this.tree.onDidRequestCollapseChange(({ element: node, expanded, browserEvent }) => {
			const element = lastCompressedElement(node.element.elements);
			this.collapseBrowserEvent = { id: node.id, event: browserEvent };
			try {
				if (expanded) this.model.expand(element);
				else this.model.collapse(element);
			} finally { this.collapseBrowserEvent = undefined; }
		}));
		this.render();
	}

	setChildren(children: readonly CompressibleTreeElement<T>[]): void { this.model.setChildren(children); }
	setNodeChildren(element: T, children: readonly CompressibleTreeElement<T>[]): void { this.model.setNodeChildren(element, children); }
	setCompressionEnabled(enabled: boolean): void { this.model.setCompressionEnabled(enabled); }
	getCompressedTreeNode(element: T): CompressedTreeNode<T> | undefined { return this.model.getCompressedNode(element); }
	collapse(element: T): boolean { return this.model.collapse(element); }
	expand(element: T): boolean { return this.model.expand(element); }
	expandTo(element: T): boolean { return this.model.expandTo(element); }
	openFind(): void { this.tree.openFind(); }
	setFindPattern(pattern: string): void { this.tree.setFindPattern(pattern); }
	findNext(): T | undefined { return this.tree.findNext()?.element.elements.at(-1); }
	findPrevious(): T | undefined { return this.tree.findPrevious()?.element.elements.at(-1); }
	clearFind(): void { this.tree.clearFind(); }
	public layout(height: number, width?: number): void { this.tree.layout(height, width); }

	get focus(): T | undefined { return this.tree.focus ? lastCompressedElement(this.tree.focus.element.elements) : undefined; }
	get selection(): readonly T[] { return this.tree.selection.map((node) => lastCompressedElement(node.element.elements)); }
	getVisibleElements(): readonly T[] { return this.model.visibleNodes.map((node) => lastCompressedElement(node.element.elements)); }
	domFocus(): void { this.tree.domFocus(); }
	rerender(element?: T): void { this.model.rerender(element); }
	setFocus(element: T, browserEvent?: UIEvent): void {
		const node = this.model.getNode(element);
		if (node) this.tree.setFocus(node.id, browserEvent);
	}
	get scrollTop(): number { return this.tree.scrollTop; }
	set scrollTop(top: number) { this.tree.scrollTop = top; }
	reveal(element: T, relativeTop?: number): void {
		const node = this.model.getNode(element);
		if (node) this.tree.reveal(node.id, relativeTop);
	}
	getRelativeTop(element: T): number | null {
		const node = this.model.getNode(element);
		return node ? this.tree.getRelativeTop(node.id) : null;
	}
	setSelection(elements: readonly T[], browserEvent?: UIEvent): void {
		const ids = [...new Set(elements.flatMap((element) => {
			const node = this.model.getNode(element);
			return node ? [node.id] : [];
		}))];
		this.tree.setSelection(ids, browserEvent);
	}
	updateElementHeight(element: T, height: number | undefined): void {
		const node = this.model.getNode(element);
		if (node) this.tree.updateElementHeight(node.id, height);
	}

	private render(): void {
		this.options.onWillRender?.();
		this.tree.setFindCandidates(() => flattenTreeNodes(this.model.rootNodes));
		this.tree.items = this.model.visibleNodes;
	}
}

function mapCompressedDragAndDrop<T>(dnd: TreeDragAndDrop<T>): TreeDragAndDrop<ObjectTreeNode<CompressedTreeNode<T>>> {
	const originals = (nodes: readonly ObjectTreeNode<CompressedTreeNode<T>>[]) => nodes.map((node) => lastCompressedElement(node.element.elements));
	return {
		getDragURI: (node) => dnd.getDragURI(lastCompressedElement(node.element.elements)),
		getDragLabel: dnd.getDragLabel ? (nodes, event) => dnd.getDragLabel!(originals(nodes), event) : undefined,
		onDragStart: dnd.onDragStart ? (data, event) => dnd.onDragStart!(mapTreeDragData(data, (node) => lastCompressedElement(node.element.elements)), event) : undefined,
		onDragOver: (data, target, index, sector, event) => dnd.onDragOver(mapTreeDragData(data, (node) => lastCompressedElement(node.element.elements)), target ? lastCompressedElement(target.element.elements) : undefined, index, sector, event),
		onDragLeave: dnd.onDragLeave ? (data, target, index, event) => dnd.onDragLeave!(mapTreeDragData(data, (node) => lastCompressedElement(node.element.elements)), target ? lastCompressedElement(target.element.elements) : undefined, index, event) : undefined,
		drop: (data, target, index, sector, event) => dnd.drop(mapTreeDragData(data, (node) => lastCompressedElement(node.element.elements)), target ? lastCompressedElement(target.element.elements) : undefined, index, sector, event),
		onDragEnd: dnd.onDragEnd,
	};
}

function lastCompressedElement<T>(elements: readonly T[]): T {
	const element = elements[elements.length - 1];
	if (element === undefined) throw new Error('Compressed tree nodes must contain at least one element');
	return element;
}
