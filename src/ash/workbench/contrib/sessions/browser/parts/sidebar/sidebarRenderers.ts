import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { getHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../../base/browser/ui/tree/objectTreeModel.js';
import { ObjectTreeElementCollapseState } from '../../../../../../base/browser/ui/tree/tree.js';
import type { Icon } from '../../../../../../base/common/icon.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { DisposableStore, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import type { WorkbenchObjectTree, WorkbenchObjectTreeOptions } from '../../../../../../platform/list/browser/listService.js';
import { defaultListStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { SidebarGroup } from './sidebarGroup.js';
import './media/sidebarRenderers.css';

export const sidebarListStyles = {
	...defaultListStyles,
	listHoverBackground: 'var(--ash-sessions-sidebar-hover-background)',
	listActiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
	listInactiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
	listActiveSelectionForeground: 'var(--ash-foreground)',
};

interface NavigationItem {
	readonly id: string;
	readonly label: string;
}

interface NavigationRendererOptions<T> {
	readonly getIcon?: (item: T) => Icon | undefined;
	readonly getTooltip?: (item: T) => string | undefined;
	readonly getRowKind: (item: T) => 'group' | 'child' | undefined;
	readonly getGroupToolbar?: (item: T) => HTMLElement | undefined;
	readonly getItemToolbar?: (item: T) => HTMLElement | undefined;
}

/** Shared row layout for grouped navigation. Each view owns its tree and actions. */
export function sidebarNavigationRenderer<T extends NavigationItem>(document: Document, options: NavigationRendererOptions<T>) {
	const { getRowKind, getIcon, getTooltip, getGroupToolbar, getItemToolbar } = options;
	const hovers = new WeakMap<HTMLElement, IDisposable>();
	return {
		styles: sidebarListStyles,
		modelOptions: { identityProvider: { getId: item => item.id } },
		scrolling: 'managed',
		indent: 0,
		defaultIndent: 0,
		indentGuides: 'none',
		reuseRows: true,
		// Group titles toggle on each click, including the second click in a rapid pair.
		expandOnDoubleClick: true,
		expandOnlyOnTwistieClick: item => getRowKind(item) !== 'group',
		accessibilityProvider: { getAriaLabel: item => item.label },
		keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: item => item.label },
		rowClassName: item => {
			const kind = getRowKind(item);
			return kind && `ash-sidebar-tree-${kind}`;
		},
		getHeight: item => {
			const kind = getRowKind(item);
			return kind === 'group' ? 40 : kind === 'child' ? 34 : 32;
		},
		twistieAdditionalCssClass: item => getRowKind(item) === 'group' ? 'ash-tree-twistie-hidden' : undefined,
		renderTwistie: (item, state, twistie) => {
			if (state.collapsible && getRowKind(item) !== 'group') {
				appendIcon(state.expanded ? Lxicon.chevronDownCompact : Lxicon.chevronRightCompact, twistie);
			}
		},
		onDidRemoveRow: row => {
			const label = row.querySelector<HTMLElement>('.ash-sidebar-tree-label');
			if (label) hovers.get(label)?.dispose();
		},
		renderElement: (item, node) => {
			const title = item.label;
			const label = h(document, 'span', { className: 'ash-sidebar-tree-label' }, title);
			const tooltip = getTooltip?.(item) ?? title;
			hovers.set(label, getHoverDelegate().setupDelayedHover(label, { content: tooltip }));
			if (getRowKind(item) === 'group') {
				const group = new SidebarGroup(document, label, 'trailing');
				group.button.tabIndex = -1;
				group.icon.classList.add('ash-tree-twistie');
				group.setInteractive(node.collapsible);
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
				appendIcon(icon, row);
			}
			row.append(label);
			const actions = getItemToolbar?.(item);
			if (actions) {
				actions.classList.add('ash-sidebar-tree-item-actions');
				return h(document, 'div', { className: 'ash-sidebar-tree-item-with-actions' }, row, actions);
			}
			return row;
		},
	} satisfies Omit<WorkbenchObjectTreeOptions<T>, 'configurationService' | 'ariaLabel'>;
}

export function trackPointerFocus(element: HTMLElement): DisposableStore {
	// A list focused by a click can inherit :focus-visible from a text input.
	const store = new DisposableStore();
	const clear = () => element.classList.remove('pointer-focus');
	store.add(addDisposableListener(element, 'pointerdown', () => element.classList.add('pointer-focus')));
	store.add(addDisposableListener(element, 'keydown', clear, true));
	store.add(addDisposableListener(element, 'blur', clear));
	return store;
}

export function bindSidebarNavigation<T>(container: HTMLElement, tree: WorkbenchObjectTree<T>, activate: (item: T) => void, syncSelection: () => void): DisposableStore {
	container.classList.add('ash-sidebar-tree-container');
	tree.element.classList.add('ash-sidebar-tree', 'ash-sidebar-tree-navigation');
	tree.domNode.classList.add('ash-sidebar-tree-scrollable');
	const store = trackPointerFocus(tree.element);
	store.add(tree.onPointer(({ element, browserEvent }) => {
		if (browserEvent.button === 0) activate(element);
	}));
	store.add(tree.onDidAccept(({ element, node }) => {
		if (node.collapsible) tree.toggleCollapsed(node.id);
		activate(element);
	}));
	// Moving keyboard focus must leave the open page highlighted.
	store.add(tree.onDidChangeSelection(({ browserEvent }) => {
		if (browserEvent) syncSelection();
	}));
	store.add(tree.onDidChangeCollapseState(() => syncSelection()));
	return store;
}

/** Keep mounted toolbars and focus when a refresh leaves the projection unchanged. */
export function updateSidebarRows<T extends NavigationItem>(tree: WorkbenchObjectTree<T>, children: readonly ObjectTreeElement<T>[], equal: (left: T, right: T) => boolean): void {
	function matches(rows: readonly ObjectTreeElement<T>[], nodes: readonly ObjectTreeNode<T>[]): boolean {
		return rows.length === nodes.length && rows.every((child, index) => {
			const node = nodes[index]!;
			const collapsible = child.collapsible ?? !!child.children?.length;
			if (node.id !== child.element.id || !equal(node.element, child.element) || collapsible !== node.collapsible) return false;
			if (collapsible && typeof child.collapsed === 'string'
				&& node.collapsed !== (child.collapsed === ObjectTreeElementCollapseState.Collapsed)) return false;
			return child.children ? matches(child.children, node.children) : !node.children.length;
		});
	}
	if (!matches(children, tree.model.rootNodes)) tree.setChildren(children);
}
