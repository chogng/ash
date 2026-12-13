import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../base/browser/ui/tree/objectTreeModel.js';
import { ObjectTreeElementCollapseState } from '../../../../base/browser/ui/tree/tree.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { WorkbenchObjectTree, type WorkbenchObjectTreeOptions } from '../../../../platform/list/browser/listService.js';
import { defaultListStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { SidebarGroup } from './sidebarGroup.js';
import './media/sidebarTree.css';

interface SidebarTreeOptions<T> extends Omit<WorkbenchObjectTreeOptions<T>, 'modelOptions' | 'renderElement'> {
	readonly getId: (item: T) => string;
	/** Compares the data of two elements with the same ID, including data used by their actions. */
	readonly equalElements?: (left: T, right: T) => boolean;
	readonly getLabel: (item: T) => string;
	readonly getIcon?: (item: T) => Icon | undefined;
	readonly decorateIcon?: (item: T, icon: HTMLElement) => void;
	readonly getTooltip?: (item: T) => string | undefined;
	readonly getRowKind?: (item: T) => 'group' | 'child' | undefined;
	readonly getGroupToolbar?: (item: T) => HTMLElement | undefined;
	readonly getItemToolbar?: (item: T) => HTMLElement | undefined;
	readonly getAction?: (item: T) => (() => void) | undefined;
	readonly renderElement?: WorkbenchObjectTreeOptions<T>['renderElement'];
}

/** Navigation tree for Agent Window sidebars. The caller supplies the nodes and the active content. */
export class SidebarTree<T> extends WorkbenchObjectTree<T> {
	private current: { readonly id: string | undefined; } | undefined;
	private readonly getId: (item: T) => string;
	private readonly equalElements: (left: T, right: T) => boolean;

	constructor(container: HTMLElement, options: SidebarTreeOptions<T>) {
		const { getId, equalElements = Object.is, getLabel, getIcon, decorateIcon, getTooltip, getRowKind, getGroupToolbar, getItemToolbar, getAction, renderElement, ...treeOptions } = options;
		const document = container.ownerDocument;
		super(container, {
			styles: {
				...defaultListStyles,
				listHoverBackground: 'var(--ash-sessions-sidebar-hover-background)',
				listActiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
				listInactiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
				listActiveSelectionForeground: 'var(--ash-foreground)',
			},
			scrolling: 'managed',
			indent: 0,
			defaultIndent: 0,
			indentGuides: 'none',
			reuseRows: true,
			// Group titles toggle on each click, including the second click in a rapid pair.
			expandOnDoubleClick: !!getRowKind,
			expandOnlyOnTwistieClick: item => getRowKind?.(item) !== 'group',
			accessibilityProvider: { getAriaLabel: getLabel },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: getLabel },
			rowClassName: getRowKind && (item => {
				const kind = getRowKind(item);
				return kind && `ash-sidebar-tree-${kind}`;
			}),
			getHeight: getRowKind && (item => {
				const kind = getRowKind(item);
				return kind === 'group' ? 40 : kind === 'child' ? 34 : 32;
			}),
			twistieAdditionalCssClass: item => getRowKind?.(item) === 'group' ? 'ash-tree-twistie-hidden' : undefined,
			renderTwistie: (item, state, twistie) => {
				if (state.collapsible && getRowKind?.(item) !== 'group') {
					appendIcon(state.expanded ? Lxicon.chevronDownCompact : Lxicon.chevronRightCompact, twistie);
				}
			},
			...treeOptions,
			modelOptions: { identityProvider: { getId } },
			renderElement: renderElement ?? ((item, node) => {
				const title = getLabel(item);
				const label = h(document, 'span', { className: 'ash-sidebar-tree-label', properties: { title: getTooltip?.(item) ?? title } }, title);
				if (getRowKind?.(item) === 'group') {
					const group = new SidebarGroup(document, label, 'trailing');
					group.button.tabIndex = -1;
					group.icon.classList.add('ash-tree-twistie');
					group.setInteractive(node.collapsible || !!getAction?.(item));
					const toolbar = getGroupToolbar?.(item);
					if (toolbar) {
						group.element.classList.add('ash-sidebar-group-with-toolbar');
						group.element.append(toolbar);
					}
					return group.element;
				}
				const row = h(document, 'span', { className: 'ash-sidebar-tree-item' });
				const icon = getIcon?.(item);
				if (icon) {
					const element = appendIcon(icon, row);
					decorateIcon?.(item, element);
				}
				row.append(label);
				const actions = getItemToolbar?.(item);
				if (actions) {
					actions.classList.add('ash-sidebar-tree-item-actions');
					return h(document, 'div', { className: 'ash-sidebar-tree-item-with-actions' }, row, actions);
				}
				return row;
			}),
		});
		this.getId = getId;
		this.equalElements = equalElements;
		this.element.classList.add('ash-sidebar-tree');
		if (!renderElement) {
			container.classList.add('ash-sidebar-tree-container');
			this.element.classList.add('ash-sidebar-tree-navigation');
			this.domNode.classList.add('ash-sidebar-tree-scrollable');
			// The list focuses itself on click and can inherit :focus-visible from an input.
			const clearPointerFocus = () => this.element.classList.remove('pointer-focus');
			this._register(addDisposableListener(this.element, 'pointerdown', () => this.element.classList.add('pointer-focus')));
			this._register(addDisposableListener(this.element, 'keydown', clearPointerFocus, true));
			this._register(addDisposableListener(this.element, 'blur', clearPointerFocus));
		}
		this._register(this.onDidChangeSelection(({ browserEvent }) => {
			if (browserEvent) this.syncCurrent();
		}));
		this._register(this.onDidChangeCollapseState(() => this.syncCurrent()));
		if (getRowKind || getAction) {
			this._register(this.onDidActivate(({ element, node, browserEvent }) => {
				const mouse = 'button' in browserEvent;
				if (mouse && browserEvent.button !== 0) return;
				if (!mouse && node.collapsible && getRowKind?.(element) === 'group') this.toggleCollapsed(node.id);
				getAction?.(element)?.();
			}));
		}
	}

	override setChildren(children: readonly ObjectTreeElement<T>[]): void {
		super.setChildren(children);
		this.syncCurrent();
	}

	/** Retain the rendered rows when a data refresh leaves the tree projection unchanged. */
	updateRows(children: readonly ObjectTreeElement<T>[]): void {
		if (!this.matchesChildren(children, this.model.rootNodes)) this.setChildren(children);
	}

	private matchesChildren(children: readonly ObjectTreeElement<T>[], nodes: readonly ObjectTreeNode<T>[]): boolean {
		return children.length === nodes.length && children.every((child, index) => {
			const node = nodes[index]!;
			const collapsible = child.collapsible ?? !!child.children?.length;
			if (node.id !== this.getId(child.element) || !this.equalElements(node.element, child.element)
				|| collapsible !== node.collapsible) return false;
			if (collapsible && typeof child.collapsed === 'string'
				&& node.collapsed !== (child.collapsed === ObjectTreeElementCollapseState.Collapsed)) return false;
			return child.children ? this.matchesChildren(child.children, node.children) : !node.children.length;
		});
	}

	/** Keep the highlight on the open page when keyboard navigation moves focus. */
	setCurrent(id: string | undefined): void {
		this.current = { id };
		this.syncCurrent();
	}

	private syncCurrent(): void {
		if (!this.current) return;
		const { id } = this.current;
		this.setSelection(id === undefined ? [] : [id]);
	}
}
