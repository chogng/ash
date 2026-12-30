import './tree.css';
import { findLastIdxMonotonous } from '../../../common/arraysFind.js';
import type { TreeContextMenuEvent } from './tree.js';
import type { DynamicListOptions, IListViewportAnchor, ListAccessibilityProvider } from '../list/list.js';
import type { IInputBoxStyles } from '../inputbox/inputbox.js';
import type { IButtonStyles } from '../button/button.js';
import type { IListStyles } from '../list/listWidget.js';
import { InputBox } from '../inputbox/inputbox.js';
import { Button } from '../button/button.js';
import { localize } from '../../../../nls.js';
import { addDisposableListener, isNode, stopEvent, h } from '../../dom.js';
import { disposableWindowTimeout } from '../../scheduler.js';
import { appendIcon } from '../lxicons/lxicon.js';
import type { ListDragAndDrop, ListDragData, ListRowReorder } from '../list/list.js';
import { List } from '../list/listWidget.js';
import { Emitter, type Event } from '../../../common/event.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../common/lifecycle.js';
import { Lxicon } from '../../../common/lxicons.js';
import { rot } from '../../../common/numbers.js';
import { matchesContiguousSubString, matchesSubString } from '../../../common/filters.js';
import type { AbstractTreeNode, TreeAcceptEvent, TreeActivateEvent, TreeCollapseRequestEvent, TreeDragAndDrop, TreeDragOverReaction, TreeFindMatchType, TreeFindMode, TreeFindResult, TreeFocusChangeEvent, TreeIndentGuides, TreeKeyboardNavigationLabelProvider, TreePointerEvent, TreePointerTarget, TreeSelectionChangeEvent, TreeSelectionPresentation, TreeTwistieState, TreeVisibleSplice } from './tree.js';

/** Styles supplied by the host for the tree-owned find surface and its child controls. */
export interface IFindWidgetStyles {
	readonly listFilterWidgetBackground: string | undefined;
	readonly listFilterWidgetOutline: string | undefined;
	readonly listFilterWidgetNoMatchesOutline: string | undefined;
	readonly listFilterWidgetShadow: string | undefined;
	readonly inputBoxStyles: IInputBoxStyles;
	readonly buttonStyles: IButtonStyles;
}

/** The tree model supplies identity. Native rows retain their own presentation and keyboard controls. */
export type DynamicTreeOptions<T> = Omit<DynamicListOptions<T>, 'getId'>;

export interface AbstractTreeOptions<T, TNode extends AbstractTreeNode<T>> {
	readonly styles?: IListStyles;
	readonly findWidgetStyles?: IFindWidgetStyles;
	readonly ariaLabel?: string;
	/** Content labels come from the host; Tree owns structural ARIA. */
	readonly accessibilityProvider?: Pick<ListAccessibilityProvider<T>, 'getAriaLabel' | 'isChecked' | 'isDisabled'>;
	readonly sizing?: 'fit-content';
	readonly smoothScrolling?: boolean;
	readonly indent?: number;
	/** Leading space before the depth-based indent. Defaults to 8px. */
	readonly defaultIndent?: number;
	readonly indentGuides?: TreeIndentGuides;
	readonly twistieAdditionalCssClass?: (element: TNode) => string | undefined;
	/** Whether the second click of a double-click gesture toggles expansion. Defaults to true. */
	readonly expandOnDoubleClick?: boolean;
	readonly expandOnlyOnTwistieClick?: boolean | ((element: TNode) => boolean);
	readonly getHeight?: (element: TNode) => number;
	readonly dnd?: TreeDragAndDrop<TNode>;
	readonly reorder?: ListRowReorder<T>;
	readonly keyboardNavigationLabelProvider?: TreeKeyboardNavigationLabelProvider<T>;
	readonly findMode?: TreeFindMode;
	readonly findMatchType?: TreeFindMatchType;
	readonly selectionPresentation?: TreeSelectionPresentation;
	readonly multipleSelectionSupport?: boolean;
	readonly enableStickyScroll?: boolean;
	readonly stickyScrollMaxItemCount?: number;
	readonly renderElement: (element: TNode, index: number) => HTMLElement;
	readonly rowClassName?: (element: TNode) => string | undefined;
	readonly updateElement?: (element: TNode, index: number, content: HTMLElement) => void;
	readonly renderTwistie?: (element: TNode, state: TreeTwistieState, container: HTMLSpanElement) => void;
	readonly reuseRows?: boolean;
	readonly onDidRemoveRow?: (row: HTMLDivElement) => void;
}

/**
 * Projects model-owned tree nodes through the shared flat `List` foundation.
 *
 * Implementations provide an already-flattened visible-node sequence. This
 * layer owns tree row semantics and interaction, but never reconstructs or
 * mutates the hierarchy itself.
 */
export class AbstractTree<T, TNode extends AbstractTreeNode<T>> extends Disposable {
	readonly element: HTMLDivElement;
	readonly domNode: HTMLDivElement;
	private readonly list: List<TNode>;
	private readonly options: Partial<AbstractTreeOptions<T, TNode>>;
	private readonly nativeRows: boolean;
	private twistieAdditionalCssClass: AbstractTreeOptions<T, TNode>['twistieAdditionalCssClass'];
	private readonly _onPointer = this._register(new Emitter<TreePointerEvent<TNode>>());
	private readonly _onDidDoubleClick = this._register(new Emitter<TreePointerEvent<TNode>>());
	private readonly _onDidAccept = this._register(new Emitter<TreeAcceptEvent<TNode>>());
	private readonly _onDidChangeFocus = this._register(new Emitter<TreeFocusChangeEvent<TNode>>());
	private readonly _onDidChangeSelection = this._register(new Emitter<TreeSelectionChangeEvent<TNode>>());
	private readonly _onDidRequestCollapseChange = this._register(new Emitter<TreeCollapseRequestEvent<TNode>>());
	private readonly _onDidActivate = this._register(new Emitter<TreeActivateEvent<TNode>>());
	private readonly _onDidChangeFind = this._register(new Emitter<TreeFindResult<TNode>>());
	private readonly findController: TreeFindController<T, TNode> | undefined;
	private readonly stickyContainer: HTMLDivElement | undefined;
	private readonly stickyRows = new Map<TNode, HTMLDivElement>();
	private readonly renderedElements = new WeakMap<HTMLDivElement, T>();
	private readonly rowClassNames = new WeakMap<HTMLDivElement, string>();
	private readonly activeIndentParentIds = new Set<string>();
	private sourceItems: readonly TNode[] = [];
	private findCandidatesProvider: (() => readonly TNode[]) | undefined;
	private findCandidates: readonly TNode[] | undefined;
	private readonly autoExpandTimer = this._register(new MutableDisposable<IDisposable>());
	private autoExpandId: string | undefined;
	private findWidget: { readonly element: HTMLElement; readonly input: InputBox; } | undefined;

	readonly onPointer: Event<TreePointerEvent<TNode>> = this._onPointer.event;
	readonly onContextMenu: Event<TreeContextMenuEvent<TNode>>;
	readonly onDidDoubleClick: Event<TreePointerEvent<TNode>> = this._onDidDoubleClick.event;
	readonly onDidAccept: Event<TreeAcceptEvent<TNode>> = this._onDidAccept.event;
	readonly onDidChangeFocus: Event<TreeFocusChangeEvent<TNode>> = this._onDidChangeFocus.event;
	readonly onDidChangeSelection: Event<TreeSelectionChangeEvent<TNode>> = this._onDidChangeSelection.event;
	readonly onDidRequestCollapseChange: Event<TreeCollapseRequestEvent<TNode>> = this._onDidRequestCollapseChange.event;
	/** @deprecated Prefer the semantic pointer, accept, and collapse events. */
	readonly onDidActivate: Event<TreeActivateEvent<TNode>> = this._onDidActivate.event;
	readonly onDidChangeFind: Event<TreeFindResult<TNode>> = this._onDidChangeFind.event;
	readonly onDidScroll: Event<number>;
	get onDidRenderRows(): Event<void> { return this.list.onDidRenderRows; }

	constructor(container: HTMLElement, options: AbstractTreeOptions<T, TNode> | DynamicTreeOptions<TNode>) {
		super();
		this.nativeRows = 'supportDynamicHeights' in options;
		if ('supportDynamicHeights' in options) {
			this.options = {};
			this.list = this._register(new List<TNode>(container, {
				...options, getId: node => node.id,
			}));
			this.element = this.list.element;
			this.domNode = this.list.domNode;
			this.onContextMenu = this.list.onContextMenu;
			this.onDidScroll = this.list.onDidScroll;
			this.bindListEvents();
			return;
		}
		this.options = options;
		this.twistieAdditionalCssClass = options.twistieAdditionalCssClass;
		validateIndent(options.indent);
		validateDefaultIndent(options.defaultIndent);
		this.findController = options.keyboardNavigationLabelProvider ? new TreeFindController({ labelProvider: options.keyboardNavigationLabelProvider, mode: options.findMode ?? 'highlight', matchType: options.findMatchType ?? 'fuzzy' }) : undefined;
		this.list = this._register(new List<TNode>(container, {
			styles: options.styles,
			ariaLabel: options.ariaLabel,
			role: 'tree',
			sizing: options.sizing,
			smoothScrolling: options.smoothScrolling,
			loopNavigation: false,
			keyboardNavigation: true,
			keyboardNavigationLabelProvider: options.keyboardNavigationLabelProvider ? {
				getKeyboardNavigationLabel: node => {
					const label = options.keyboardNavigationLabelProvider!.getKeyboardNavigationLabel(node.element);
					return typeof label === 'string' || label === undefined ? label : [...label];
				},
			} : undefined,
			multipleSelectionSupport: options.multipleSelectionSupport,
			focusOnMouseMove: false,
			acceptOnClick: false,
			domFocusable: true,
			getId: (node) => node.id,
			getHeight: options.getHeight,
			dnd: options.dnd ? this.asListDragAndDrop(options.dnd) : undefined,
			reorder: options.reorder && {
				pointerDragAndDrop: options.reorder.pointerDragAndDrop,
				getDragOptions: options.reorder.getDragOptions && (index => options.reorder!.getDragOptions!(this.items[index]!.element)),
				getDragHandle: index => options.reorder!.getDragHandle(this.items[index]!.element),
				getRangeEnd: index => this.subtreeEnd(index),
				resolveDrop: (source, target, sector) => options.reorder!.resolveDrop(this.items[source]!.element, this.items[target]!.element, sector),
				onHover: (index, event) => index === undefined || !event ? this.clearAutoExpand() : this.scheduleAutoExpand(this.items[index], event),
			},
			accessibilityProvider: {
				getRole: () => 'treeitem',
				getAriaLabel: node => options.accessibilityProvider?.getAriaLabel?.(node.element),
				getAriaLevel: (node) => node.depth,
				getAriaSetSize: (node) => node.visibleChildrenCount,
				getAriaPosInSet: (node) => node.visibleChildIndex + 1,
				isExpanded: (node) => node.collapsible ? this.isExpanded(node) : undefined,
				isChecked: node => options.accessibilityProvider?.isChecked?.(node.element),
				isDisabled: node => options.accessibilityProvider?.isDisabled?.(node.element),
			},
			renderItem: (node, index, row) => this.renderRow(node, row, index),
			reuseRows: options.reuseRows,
			updateItem: (node, index, row, rerender) => this.updateRow(node, row, rerender, index),
			onDidRemoveRow: options.onDidRemoveRow,
		}));
		this.element = this.list.element;
		this.domNode = this.list.domNode;
		this.onContextMenu = this.list.onContextMenu;
		this.onDidScroll = this.list.onDidScroll;
		this.element.classList.add(
			'ash-tree',
			`ash-tree-indent-guides-${options.indentGuides ?? 'none'}`,
			`ash-tree-selection-${options.selectionPresentation ?? 'active'}`,
		);
		if (options.indent !== undefined) this.element.style.setProperty('--ash-tree-indent', `${options.indent}px`);
		if (options.defaultIndent !== undefined) this.element.style.setProperty('--ash-list-row-padding-start', `${options.defaultIndent}px`);
		if (options.enableStickyScroll) {
			this.stickyContainer = h(this.element.ownerDocument, 'div');
			this.stickyContainer.className = 'ash-tree-sticky-container empty';
			this.stickyContainer.setAttribute('aria-hidden', 'true');
			this.element.append(this.stickyContainer);
			this._register(addDisposableListener(this.stickyContainer, 'click', (event: MouseEvent) => this.onStickyClick(event)));
			this._register(this.list.onDidScroll(() => this.updateStickyScroll(false)));
			this._register(toDisposable(() => {
				for (const row of this.stickyRows.values()) this.options.onDidRemoveRow?.(row);
				this.stickyRows.clear();
				this.stickyContainer?.remove();
			}));
		}
		this.bindListEvents();
		this._register(addDisposableListener(this.element, 'keydown', (event: KeyboardEvent) => this.onKeyDown(event)));
	}

	private bindListEvents(): void {
		this._register(this.list.onPointer((event) => this.onListPointer(event.item, event.browserEvent)));
		this._register(this.list.onDidDoubleClick((event) => this.onListDoubleClick(event.item, event.browserEvent)));
		this._register(this.list.onDidChangeFocus(({ item, browserEvent }) => {
			this.updateActiveIndentGuides();
			this._onDidChangeFocus.fire({ element: item, browserEvent });
		}));
		this._register(this.list.onDidChangeSelection(({ items, browserEvent }) => {
			this.updateActiveIndentGuides();
			this._onDidChangeSelection.fire({ elements: items, browserEvent });
		}));
	}

	public layout(height: number, width?: number): void {
		if (width !== undefined) {
			this.domNode.style.width = `${width}px`;
		}
		this.list.layout(height);
	}

	get items(): readonly TNode[] { return this.list.items; }
	get contentHeight(): number { return this.list.contentHeight; }
	get scrollable() { return this.list.scrollable; }
	layoutViewport(anchor?: 'bottom' | IListViewportAnchor): void { this.list.layoutViewport(anchor); }
	getViewportAnchor(edge: 'top' | 'bottom' = 'top') { return this.list.getViewportAnchor(edge); }
	indexOfId(id: string): number { return this.list.indexOfId(id); }
	elementAt(position: number): T | undefined { return this.list.items[this.list.indexAt(position)]?.element; }
	measureRows(width: number | undefined, measurements: readonly [string, number][]): boolean { return this.list.measureRows(width, measurements); }
	withScrollAnchorAtBottom(update: () => void): void { this.list.withScrollAnchorAtBottom(update); }
	hasUnrenderedNeighbor(id: string, direction: 'previous' | 'next'): boolean { return this.list.hasUnrenderedNeighbor(id, direction); }
	public updateOptions(options: Pick<AbstractTreeOptions<T, TNode>, 'indent' | 'defaultIndent' | 'indentGuides' | 'twistieAdditionalCssClass' | 'smoothScrolling'>): void {
		validateIndent(options.indent);
		validateDefaultIndent(options.defaultIndent);
		this.list.updateOptions(options);
		if (options.indent !== undefined) this.element.style.setProperty('--ash-tree-indent', `${options.indent}px`);
		if (options.defaultIndent !== undefined) this.element.style.setProperty('--ash-list-row-padding-start', `${options.defaultIndent}px`);
		if (options.indentGuides !== undefined) {
			this.element.classList.remove('ash-tree-indent-guides-none', 'ash-tree-indent-guides-onHover', 'ash-tree-indent-guides-always');
			this.element.classList.add(`ash-tree-indent-guides-${options.indentGuides}`);
		}
		if (options.twistieAdditionalCssClass !== undefined) {
			this.twistieAdditionalCssClass = options.twistieAdditionalCssClass;
			this.items.forEach((_node, index) => this.list.rerender(index));
			this.updateStickyScroll();
		}
	}
	clearRetainedRows(): void { this.list.clearRetainedRows(); }
	domFocus(): void { this.list.domFocus(); }
	set items(items: readonly TNode[]) {
		this.sourceItems = items;
		const candidates = this.findController?.query ? this.findableNodes() : items;
		this.spliceItems(this.findController?.update(this.findController.query, candidates, items) ?? items);
		this.restoreStickyContainer();
		this.updateStickyScroll();
		this.emitFindResult();
	}

	spliceVisibleItems(items: readonly TNode[], splice: TreeVisibleSplice<TNode>): void {
		if (this.findController?.query) {
			this.items = items;
			return;
		}
		this.sourceItems = items;
		this.spliceListRange(splice);
		this.restoreStickyContainer();
		this.updateStickyScroll();
		this.emitFindResult();
	}

	rerender(id?: string): void {
		if (this.nativeRows) {
			this.list.rerender();
			return;
		}
		if (this.findController?.query) {
			this.items = this.sourceItems;
			return;
		}
		const rerenderRow = (index: number): void => {
			const row = this.list.row(index);
			if (row) this.renderedElements.delete(row as HTMLDivElement);
			this.list.rerender(index);
		};
		if (id === undefined) {
			this.items.forEach((_node, index) => rerenderRow(index));
		} else {
			const index = this.list.indexOfId(id);
			if (index < 0) return;
			rerenderRow(index);
		}
		this.updateActiveIndentGuides();
		this.updateStickyScroll();
	}

	setFindCandidates(provider: () => readonly TNode[]): void {
		this.findCandidatesProvider = provider;
		this.findCandidates = undefined;
	}
	get focus(): TNode | undefined { return this.list.activeItem; }
	get selection(): readonly TNode[] { return this.list.selection; }
	/** The tree owns the find controls; consumers choose which shortcut opens them. */
	openFind(): void {
		if (!this.findController) return;
		if (!this.findWidget) {
			const element = h(this.element.ownerDocument, 'div');
			element.className = 'ash-tree-find-widget';
			const styles = this.options.findWidgetStyles;
			if (styles?.listFilterWidgetBackground) element.style.backgroundColor = styles.listFilterWidgetBackground;
			if (styles?.listFilterWidgetOutline) element.style.borderColor = styles.listFilterWidgetOutline;
			if (styles?.listFilterWidgetShadow) element.style.boxShadow = `0 2px 8px ${styles.listFilterWidgetShadow}`;
			this.element.append(element);
			this._register(toDisposable(() => element.remove()));
			const label = localize('tree.find', 'Find in Tree');
			const input = this._register(new InputBox(element, { inputBoxStyles: this.options.findWidgetStyles?.inputBoxStyles, type: 'search', presentation: 'compact', ariaLabel: label, placeholder: label }));
			this.findWidget = { element, input };
			this._register(this.list.onDidScroll(() => { element.style.transform = `translateY(${this.list.scrollTop}px)`; }));
			this._register(input.onDidChange(value => this.setFindPattern(value)));
			this._register(addDisposableListener(element, 'keydown', (event: KeyboardEvent) => {
				event.stopPropagation();
				if (event.key === 'Escape') { event.preventDefault(); this.closeFind(); }
				else if (event.key === 'Enter') { event.preventDefault(); if (event.shiftKey) this.findPrevious(); else this.findNext(); }
			}));
			this._register(new Button(element, { ...this.options.findWidgetStyles?.buttonStyles, label: localize('tree.closeFind', 'Close Find'), icon: Lxicon.close, iconOnly: true, size: 'small', onClick: () => this.closeFind() }));
		}
		this.findWidget.element.hidden = false;
		this.findWidget.element.style.transform = `translateY(${this.list.scrollTop}px)`;
		this.findWidget.input.focus();
		this.findWidget.input.select();
	}

	closeFind(): void {
		if (!this.findWidget) return;
		this.findWidget.input.value = '';
		this.findWidget.element.hidden = true;
		this.clearFind();
		this.domFocus();
	}

	get findMode(): TreeFindMode { return this.findController?.mode ?? 'highlight'; }
	set findMode(mode: TreeFindMode) {
		if (!this.findController || this.findController.mode === mode) return;
		this.findController.mode = mode;
		this.setFindPattern(this.findController.query);
	}

	setFocus(id: string, browserEvent?: UIEvent): void {
		const index = this.list.indexOfId(id);
		if (index >= 0) this.list.setActiveIndex(index, browserEvent, { reveal: browserEvent !== undefined });
	}

	get scrollElement(): HTMLElement { return this.list.scrollElement; }
	get scrollTop(): number { return this.list.scrollTop; }
	set scrollTop(top: number) { this.list.scrollTop = top; }
	reveal(id: string, relativeTop?: number): void {
		const index = this.list.indexOfId(id);
		if (index >= 0) this.list.reveal(index, relativeTop);
	}
	getRelativeTop(id: string): number | null {
		const index = this.list.indexOfId(id);
		return index < 0 ? null : this.list.getRelativeTop(index);
	}

	setSelection(ids: readonly string[], browserEvent?: UIEvent): void {
		const indexes = ids.map(id => this.list.indexOfId(id)).sort((a, b) => a - b);
		this.list.setSelection(indexes, browserEvent);
	}

	setFindPattern(pattern: string): void {
		if (!this.findController) throw new Error('Tree find requires a keyboardNavigationLabelProvider');
		const candidates = pattern ? this.findableNodes() : this.sourceItems;
		this.spliceItems(this.findController.update(pattern, candidates, this.sourceItems));
		if (!pattern) this.findCandidates = undefined;
		this.restoreStickyContainer();
		const active = this.findController.activeMatch;
		if (active) {
			this.reveal(active.id);
			this.setFocus(active.id);
		}
		this.updateStickyScroll();
		this.emitFindResult();
	}

	findNext(): TNode | undefined { return this.moveFind(1); }
	findPrevious(): TNode | undefined { return this.moveFind(-1); }
	clearFind(): void { this.setFindPattern(''); }

	updateElementHeight(id: string, height: number | undefined): void {
		const index = this.list.indexOfId(id);
		if (index >= 0) this.list.updateElementHeight(index, height);
		this.updateStickyScroll();
	}

	/** Native section headers can have a compact sticky renderer independent of the source row. */
	getStickyScrollState(headers: readonly { id: string; }[]): { index: number; pinned: boolean; } {
		const viewport = this.list.scrollElement;
		const top = viewport.scrollTop;
		// Tolerate fractional positions after a reveal without duplicating the header at the edge.
		const offset = (header: { id: string; }) => (this.getElementTop(header.id) ?? Infinity) - top;
		const index = findLastIdxMonotonous(headers, header => offset(header) <= 1);
		return { index, pinned: index >= 0 && viewport.clientHeight > 0 && offset(headers[index]!) < -2 };
	}

	getElementTop(id: string): number | undefined {
		const index = this.list.indexOfId(id);
		return index < 0 ? undefined : this.list.getElementTop(index);
	}

	private spliceItems(items: readonly TNode[]): void {
		this.spliceListRange({ start: 0, deleteCount: this.list.items.length, elements: items });
	}

	private spliceListRange(splice: TreeVisibleSplice<TNode>): void {
		if (this.nativeRows) {
			// Reused model nodes can carry new payloads and height estimates.
			this.list.splice(splice.start, splice.deleteCount, splice.elements);
			return;
		}
		const previous = this.list.items;
		let start = splice.start;
		let nextStart = 0;
		while (start < splice.start + splice.deleteCount && nextStart < splice.elements.length && previous[start] === splice.elements[nextStart]) {
			start += 1;
			nextStart += 1;
		}
		let previousEnd = splice.start + splice.deleteCount;
		let nextEnd = splice.elements.length;
		while (previousEnd > start && nextEnd > nextStart && previous[previousEnd - 1] === splice.elements[nextEnd - 1]) {
			previousEnd -= 1;
			nextEnd -= 1;
		}
		this.list.splice(start, previousEnd - start, splice.elements.slice(nextStart, nextEnd));
		this.updateActiveIndentGuides();
	}

	private updateActiveIndentGuides(): void {
		if (this.nativeRows) return;
		this.activeIndentParentIds.clear();
		for (const node of [...this.selection, ...(this.focus ? [this.focus] : [])]) {
			const parent = node.collapsible && this.isExpanded(node) && node.children.length > 0 ? node : node.parent;
			if (parent && parent.depth > 0) this.activeIndentParentIds.add(parent.id);
		}
		this.applyIndentGuideState(this.element.querySelectorAll<HTMLElement>('.ash-tree-indent-guide'));
	}

	private renderIndentGuides(node: TNode, indent: HTMLSpanElement): void {
		const ancestors: AbstractTreeNode<T>[] = [];
		for (let parent = node.parent; parent && parent.depth > 0; parent = parent.parent) ancestors.push(parent);
		ancestors.reverse();
		// Retained rows can move between parents without changing element identity or depth.
		if (indent.childElementCount !== ancestors.length || !ancestors.every((ancestor, index) => (indent.children[index] as HTMLElement).dataset.treeParentId === ancestor.id)) {
			indent.replaceChildren(...ancestors.map(ancestor => {
				const guide = h(indent.ownerDocument, 'span');
				guide.className = 'ash-tree-indent-guide';
				guide.dataset.treeParentId = ancestor.id;
				return guide;
			}));
		}
		// Layout can mount or reattach virtual rows without a focus, selection or scroll event.
		this.applyIndentGuideState(indent.children as HTMLCollectionOf<HTMLElement>);
	}

	private applyIndentGuideState(guides: Iterable<HTMLElement>): void {
		for (const guide of guides) {
			guide.classList.toggle('active', this.activeIndentParentIds.has(guide.dataset.treeParentId!));
		}
	}

	private renderRow(node: TNode, row: HTMLDivElement, index: number): HTMLElement {
		const document = row.ownerDocument;
		row.classList.add('ash-tree-row');
		// List resets the class list when it allocates a row from its cache.
		this.rowClassNames.delete(row);
		this.updateRowClassName(node, row);
		row.dataset.treeId = node.id;
		row.classList.toggle('collapsible', node.collapsible);
		row.classList.toggle('expanded', node.collapsible && this.isExpanded(node));
		row.classList.toggle('collapsed', node.collapsible && !this.isExpanded(node));
		row.classList.toggle('find-match', this.findController?.isMatch(node) ?? false);
		row.style.paddingLeft = treeRowPadding(node.depth);
		row.dataset.treeDepth = String(node.depth);
		row.dataset.treeExpanded = String(node.collapsible && this.isExpanded(node));
		row.dataset.treeCollapsible = String(node.collapsible);
		const inner = h(document, 'div');
		inner.className = 'ash-tree-row-inner';
		const indent = h(document, 'span');
		indent.className = 'ash-tree-indent';
		indent.setAttribute('aria-hidden', 'true');
		this.renderIndentGuides(node, indent);
		const twistie = h(document, 'span');
		twistie.className = ['ash-tree-twistie', this.twistieAdditionalCssClass?.(node)].filter(Boolean).join(' ');
		twistie.setAttribute('aria-hidden', 'true');
		const twistieState = { collapsible: node.collapsible, expanded: node.collapsible && this.isExpanded(node) };
		if (this.options.renderTwistie) this.options.renderTwistie(node, twistieState, twistie);
		else if (twistieState.collapsible) appendIcon(twistieState.expanded ? Lxicon.chevronDown : Lxicon.chevronRight, twistie);
		const contents = h(document, 'div');
		contents.className = 'ash-tree-contents';
		contents.append(this.options.renderElement!(node, index));
		this.renderedElements.set(row, node.element);
		inner.append(indent, twistie, contents);
		return inner;
	}

	private updateRow(node: TNode, row: HTMLDivElement, rerender: boolean, index: number): void {
		const elementChanged = this.renderedElements.get(row) !== node.element;
		if (elementChanged) {
			this.options.onDidRemoveRow?.(row);
			const contents = row.querySelector<HTMLDivElement>(':scope > .ash-tree-row-inner > .ash-tree-contents');
			contents?.replaceChildren(this.options.renderElement!(node, index));
			this.renderedElements.set(row, node.element);
		} else if (this.options.updateElement) {
			const content = row.querySelector<HTMLElement>(':scope > .ash-tree-row-inner > .ash-tree-contents')?.firstElementChild;
			if (content) this.options.updateElement(node, index, content as HTMLElement);
		}
		this.updateRowClassName(node, row);
		row.classList.toggle('collapsible', node.collapsible);
		row.classList.toggle('expanded', node.collapsible && this.isExpanded(node));
		row.classList.toggle('collapsed', node.collapsible && !this.isExpanded(node));
		row.classList.toggle('find-match', this.findController?.isMatch(node) ?? false);
		const padding = treeRowPadding(node.depth);
		if (row.style.paddingLeft !== padding) row.style.paddingLeft = padding;
		const twistie = row.querySelector<HTMLSpanElement>(':scope > .ash-tree-row-inner > .ash-tree-twistie');
		if (!twistie) return;
		const twistieClass = ['ash-tree-twistie', this.twistieAdditionalCssClass?.(node)].filter(Boolean).join(' ');
		if (twistie.className !== twistieClass) twistie.className = twistieClass;
		const expanded = node.collapsible && this.isExpanded(node);
		if (rerender || elementChanged || row.dataset.treeExpanded !== String(expanded) || row.dataset.treeCollapsible !== String(node.collapsible)) {
			twistie.replaceChildren();
			const state = { collapsible: node.collapsible, expanded };
			if (this.options.renderTwistie) this.options.renderTwistie(node, state, twistie);
			else if (state.collapsible) appendIcon(state.expanded ? Lxicon.chevronDown : Lxicon.chevronRight, twistie);
			row.dataset.treeExpanded = String(expanded);
			row.dataset.treeCollapsible = String(node.collapsible);
		}
		const indent = row.querySelector<HTMLSpanElement>(':scope > .ash-tree-row-inner > .ash-tree-indent');
		if (indent) this.renderIndentGuides(node, indent);
		const depth = String(node.depth);
		if (row.dataset.treeDepth !== depth) row.dataset.treeDepth = depth;
	}

	private updateRowClassName(node: TNode, row: HTMLDivElement): void {
		const rowClassName = this.options.rowClassName;
		if (!rowClassName) return;
		const previous = this.rowClassNames.get(row);
		const next = rowClassName(node);
		if (previous === next) return;
		if (previous) row.classList.remove(previous);
		if (next) {
			row.classList.add(next);
			this.rowClassNames.set(row, next);
		} else this.rowClassNames.delete(row);
	}

	private onListPointer(node: TNode, browserEvent: MouseEvent): void {
		const target = this.pointerTarget(browserEvent);
		const canToggle = browserEvent.button === 0 && (this.options.expandOnDoubleClick !== false || browserEvent.detail !== 2);
		if (target === 'twistie') {
			if (canToggle) this.requestCollapseChange(node, browserEvent);
			return;
		}
		if (canToggle && (!this.expandOnlyOnTwistieClick(node) || browserEvent.detail === 2)) this.requestCollapseChange(node, browserEvent);
		const event = { element: node, target, browserEvent } as const;
		this._onPointer.fire(event);
		this._onDidActivate.fire({ element: node, browserEvent });
	}

	private onListDoubleClick(node: TNode, browserEvent: MouseEvent): void {
		const target = this.pointerTarget(browserEvent);
		if (target === 'twistie') return;
		this._onDidDoubleClick.fire({ element: node, target, browserEvent });
	}

	private onKeyDown(event: KeyboardEvent): void {
		const node = this.list.activeItem;
		if (!node) return;
		if (event.key === 'ArrowRight' && node.collapsible) {
			stopEvent(event);
			if (node.collapsed) this._onDidRequestCollapseChange.fire({ element: node, expanded: true, browserEvent: event });
			else if (node.children.length > 0) {
				const childIndex = this.list.activeIndex + 1;
				this.list.setActiveIndex(childIndex, event);
				this.list.setSelection([childIndex], event);
			}
			return;
		}
		if (event.key === 'ArrowLeft') {
			if (node.collapsible && !node.collapsed) {
				stopEvent(event);
				this._onDidRequestCollapseChange.fire({ element: node, expanded: false, browserEvent: event });
			} else if (node.parent) {
				stopEvent(event);
				this.setFocus(node.parent.id, event);
				this.setSelection([node.parent.id], event);
			}
			return;
		}
		if (event.key !== 'Enter' && event.key !== ' ') return;
		stopEvent(event);
		this.list.setSelection([this.list.activeIndex], event);
		this._onDidAccept.fire({ element: node, browserEvent: event });
		this._onDidActivate.fire({ element: node, browserEvent: event });
	}

	private requestCollapseChange(node: TNode, browserEvent: MouseEvent): void {
		if (node.collapsible) this._onDidRequestCollapseChange.fire({ element: node, expanded: node.collapsed, browserEvent });
	}

	private expandOnlyOnTwistieClick(node: TNode): boolean {
		const value = this.options.expandOnlyOnTwistieClick;
		return typeof value === 'function' ? value(node) : value ?? true;
	}

	private pointerTarget(event: MouseEvent): TreePointerTarget {
		if (!isNode(event.target) || event.target.nodeType !== 1) return 'contents';
		return (event.target as Element).closest('.ash-tree-twistie') ? 'twistie' : 'contents';
	}

	private moveFind(delta: 1 | -1): TNode | undefined {
		const candidates = this.findController?.query ? this.findableNodes() : this.sourceItems;
		const match = this.findController?.next(candidates, delta);
		if (match) {
			this.reveal(match.id);
			this.setFocus(match.id);
		}
		this.emitFindResult();
		return match;
	}

	private findableNodes(): readonly TNode[] {
		if (!this.findCandidatesProvider) return this.sourceItems;
		return this.findCandidates ??= this.findCandidatesProvider();
	}

	private isExpanded(node: TNode): boolean { return !node.collapsed || (this.findController?.isExpandedByFilter(node) ?? false); }

	private emitFindResult(): void {
		if (!this.findController) return;
		if (this.findWidget && this.options.findWidgetStyles) {
			const noMatches = !!this.findController.query && this.findController.matchedNodes.length === 0;
			const color = noMatches ? this.options.findWidgetStyles.listFilterWidgetNoMatchesOutline
				: this.options.findWidgetStyles.listFilterWidgetOutline;
			this.findWidget.element.style.borderColor = color ?? '';
		}
		this._onDidChangeFind.fire({ pattern: this.findController.query, matches: this.findController.matchedNodes, activeMatch: this.findController.activeMatch });
	}

	private asListDragAndDrop(dnd: TreeDragAndDrop<TNode>): ListDragAndDrop<TNode> {
		const mapData = (data: ListDragData<TNode>) => data;
		return {
			getDragURI: (element) => dnd.getDragURI(element),
			onDragStart: dnd.onDragStart ? (data, event) => dnd.onDragStart!(mapData(data), event) : undefined,
			onDragOver: (data, target, index, sector, event) => {
				let resolved = target;
				let reaction = dnd.onDragOver(mapData(data), resolved, index, sector, event);
				let normalized: TreeDragOverReaction = typeof reaction === 'boolean' ? { accept: reaction } : reaction;
				while (normalized.bubble === 'up' && resolved?.parent) {
					resolved = resolved.parent as TNode;
					reaction = dnd.onDragOver(mapData(data), resolved, this.list.indexOfId(resolved.id), sector, event);
					normalized = typeof reaction === 'boolean' ? { accept: reaction } : reaction;
				}
				this.scheduleAutoExpand(normalized.accept && normalized.autoExpand ? resolved : undefined, event);
				const feedback = normalized.feedback ?? (normalized.bubble === 'down' && resolved ? this.subtreeIndexes(resolved) : resolved ? [this.list.indexOfId(resolved.id)] : []);
				return { ...normalized, feedback };
			},
			onDragLeave: (data, target, index, event) => {
				this.clearAutoExpand();
				dnd.onDragLeave?.(mapData(data), target, index, event);
			},
			drop: (data, target, index, sector, event) => {
				this.clearAutoExpand();
				dnd.drop(mapData(data), target, index, sector, event);
			},
			onDragEnd: (event) => {
				this.clearAutoExpand();
				dnd.onDragEnd?.(event);
			},
		};
	}

	private subtreeIndexes(node: TNode): readonly number[] {
		const start = this.list.indexOfId(node.id);
		if (start < 0) return [];
		return Array.from({ length: this.subtreeEnd(start) - start }, (_, index) => start + index);
	}

	private subtreeEnd(start: number): number {
		const depth = this.items[start]!.depth;
		let end = start + 1;
		while (end < this.items.length && this.items[end]!.depth > depth) end++;
		return end;
	}

	private scheduleAutoExpand(node: TNode | undefined, browserEvent: MouseEvent): void {
		if (node?.id === this.autoExpandId) return;
		this.clearAutoExpand();
		if (!node?.collapsible || !node.collapsed) return;
		this.autoExpandId = node.id;
		const targetWindow = this.element.ownerDocument.defaultView;
		if (!targetWindow) return;
		this.autoExpandTimer.value = disposableWindowTimeout(targetWindow, () => {
			this.autoExpandTimer.clear();
			this.autoExpandId = undefined;
			this._onDidRequestCollapseChange.fire({ element: node, expanded: true, browserEvent });
		}, 500);
	}

	private clearAutoExpand(): void {
		this.autoExpandTimer.clear();
		this.autoExpandId = undefined;
	}

	private restoreStickyContainer(): void {
		if (this.findWidget && this.findWidget.element.parentElement !== this.element) this.element.append(this.findWidget.element);
		if (this.stickyContainer && this.stickyContainer.parentElement !== this.element) this.element.append(this.stickyContainer);
	}

	private updateStickyScroll(refreshRows = true): void {
		const container = this.stickyContainer;
		if (!container) return;
		const scrollTop = this.list.scrollTop;
		container.style.transform = `translateY(${scrollTop}px)`;
		const firstIndex = this.list.indexAt(scrollTop);
		const first = this.items[firstIndex];
		const ancestors: TNode[] = [];
		for (let node: TNode | undefined = first; node && node.depth > 0; node = node.parent as TNode | undefined) {
			if (node.collapsible && this.isExpanded(node) && node.children.length) ancestors.push(node);
		}
		const max = Math.max(1, this.options.stickyScrollMaxItemCount ?? 7);
		const sticky: { node: TNode; index: number; }[] = [];
		const availableHeight = this.list.renderHeight / 2;
		let height = 0;
		// Visible parents precede the first row. Only that row can be partially scrolled away.
		for (let i = ancestors.length - 1; i >= 0 && sticky.length < max; i--) {
			const node = ancestors[i]!;
			const index = node === first ? firstIndex : this.list.indexOfId(node.id);
			if (index < 0 || (index === firstIndex && this.list.getElementTop(index) >= scrollTop)) continue;
			const nextHeight = height + this.list.getElementHeight(index);
			if (sticky.length && availableHeight > 0 && nextHeight > availableHeight) break;
			sticky.push({ node, index });
			height = nextHeight;
		}
		for (const [node, row] of this.stickyRows) {
			if (sticky.some(entry => entry.node === node)) continue;
			this.options.onDidRemoveRow?.(row);
			row.remove();
			this.stickyRows.delete(node);
		}
		for (const [position, { node, index }] of sticky.entries()) {
			let row = this.stickyRows.get(node);
			if (!row) {
				// Share row geometry and rendering even when the live ancestor is virtualized out.
				row = h(container.ownerDocument, 'div', { className: 'ash-list-row ash-tree-sticky-row' });
				row.append(this.renderRow(node, row, index));
				this.stickyRows.set(node, row);
			} else if (refreshRows) {
				this.renderedElements.delete(row);
				this.updateRow(node, row, true, index);
			}
			row.style.height = `${this.list.getElementHeight(index)}px`;
			const next = container.children.item(position);
			if (next !== row) container.insertBefore(row, next);
		}
		container.classList.toggle('empty', sticky.length === 0);
	}

	private onStickyClick(event: MouseEvent): void {
		if (!isNode(event.target) || event.target.nodeType !== 1) return;
		const row = (event.target as Element).closest<HTMLElement>('.ash-tree-sticky-row');
		if (!row) return;
		const node = [...this.stickyRows].find(([, entry]) => entry === row)?.[0];
		if (!node) return;
		const index = this.list.indexOfId(node.id);
		if (index < 0) return;
		const twistie = this.pointerTarget(event) === 'twistie';
		const top = this.list.getElementTop(index) - row.offsetTop;
		this.domFocus();
		this.list.setActiveIndex(index, event, { reveal: false });
		this.list.setSelection([index], event);
		// A sticky ancestor may already have logical focus while its real row is offscreen.
		this.list.scrollTop = Math.max(0, top);
		if (twistie) this.requestCollapseChange(node, event);
	}
}

function validateIndent(indent: number | undefined): void {
	// Column-based renderers can supply their own indentation without changing the tree hierarchy.
	if (indent !== undefined && indent !== 0 && (!Number.isFinite(indent) || indent < 4 || indent > 40)) throw new RangeError('Tree indent must be zero or between 4 and 40 pixels');
}

function validateDefaultIndent(indent: number | undefined): void {
	if (indent !== undefined && (!Number.isFinite(indent) || indent < 0)) throw new RangeError('Tree default indent must be a non-negative finite number');
}

function treeRowPadding(level: number): string {
	const defaultIndent = 'var(--ash-list-row-padding-start, 8px)';
	return level === 1 ? defaultIndent : `calc(${defaultIndent} + ${Array.from({ length: level - 1 }, () => 'var(--ash-tree-indent, 8px)').join(' + ')})`;
}

interface TreeFindControllerOptions<T, TNode extends AbstractTreeNode<T>> {
	readonly labelProvider: TreeKeyboardNavigationLabelProvider<T>;
	readonly mode: TreeFindMode;
	readonly matchType: TreeFindMatchType;
}

/** Pure find projection owned by AbstractTree. */
class TreeFindController<T, TNode extends AbstractTreeNode<T>> {
	private pattern = '';
	private matches: readonly TNode[] = [];
	private readonly matched = new Set<TNode>();
	private readonly ancestors = new Set<AbstractTreeNode<T>>();
	private activeIndex = -1;

	public mode: TreeFindMode;
	constructor(private readonly options: TreeFindControllerOptions<T, TNode>) { this.mode = options.mode; }

	get query(): string { return this.pattern; }
	get activeMatch(): TNode | undefined { return this.matches[this.activeIndex]; }
	get matchedNodes(): readonly TNode[] { return this.matches; }
	get filtering(): boolean { return this.mode === 'filter' && this.pattern.length > 0; }

	update(pattern: string, candidates: readonly TNode[], visibleNodes: readonly TNode[] = candidates): readonly TNode[] {
		const previousActive = this.activeMatch?.id;
		this.pattern = pattern;
		this.matched.clear();
		this.ancestors.clear();
		const query = pattern.toLocaleLowerCase();
		const matcher = query ? this.options.labelProvider.createFindMatcher?.(pattern) : undefined;
		this.matches = query ? candidates.filter(node => {
			if (!(matcher ? matcher(node.element) : this.matchesNode(node, query))) return false;
			this.matched.add(node);
			if (this.filtering) {
				for (let parent = node.parent; parent && !this.ancestors.has(parent); parent = parent.parent) {
					this.ancestors.add(parent);
				}
			}
			return true;
		}) : [];
		const preservedIndex = previousActive === undefined ? -1 : this.matches.findIndex((node) => node.id === previousActive);
		this.activeIndex = preservedIndex >= 0 ? preservedIndex : this.matches.length > 0 ? 0 : -1;
		if (!this.filtering) return visibleNodes;
		return candidates.filter(node => this.matched.has(node) || this.ancestors.has(node));
	}

	next(nodes: readonly TNode[], delta: 1 | -1): TNode | undefined {
		if (this.matches.length === 0) this.update(this.pattern, nodes);
		if (this.matches.length === 0) return undefined;
		this.activeIndex = rot(this.activeIndex + delta, this.matches.length);
		return this.activeMatch;
	}

	isMatch(node: TNode): boolean { return this.matched.has(node); }
	isExpandedByFilter(node: TNode): boolean { return this.ancestors.has(node); }

	private matchesNode(node: TNode, pattern: string): boolean {
		const value = this.options.labelProvider.getKeyboardNavigationLabel(node.element);
		const labels = typeof value === 'string' ? [value] : value ?? [];
		return labels.some(label => {
			const value = label.toLocaleLowerCase();
			return (this.options.matchType === 'contiguous'
				? matchesContiguousSubString(pattern, value)
				: matchesSubString(pattern, value)) !== null;
		});
	}
}
