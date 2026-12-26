import { SessionsListSearchFilter } from './sessionsListSearch.js';
import { addDisposableListener, isHTMLElement } from '../../../../../base/browser/dom.js';
import type { IListStyles } from '../../../../../base/browser/ui/list/listWidget.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import type { IAction } from '../../../../../base/common/actions.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { defaultFindWidgetStyles, defaultListStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import type { ISessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import type { ISessionsListModelService, ISessionsListTreeNode, SessionsListMode } from '../sessionsListModelService.js';
import { sessionOrderActions } from './sessionsListActions.js';
import { attentionSection } from './sessionsListCommon.js';
import { SessionsListDragAndDrop, type SessionsListDragOptions } from './sessionsListDragAndDrop.js';
import { getActiveSessionRow } from './sessionsListHelpers.js';
import { SessionsListRenderedRows } from './sessionsListRenderedRows.js';
import { collapseRenderers } from './sessionsListRenderers.js';

interface SessionTreeRow {
	readonly domNode: HTMLElement;
	readonly active: boolean;
	renderCurrent(selected: boolean): void;
	describe(children: readonly ISessionsListTreeNode[]): ISessionsListTreeNode;
}

/** Shared tree renderer for the retained controls supplied by each session sidebar. */
export class SessionsListTree extends WorkbenchObjectTree<HTMLElement> {
	private findOrigin?: HTMLElement;
	private requestedRow: string | undefined;
	private currentRow: SessionTreeRow | undefined;
	private readonly dragAndDrop: SessionsListDragAndDrop | undefined;
	private readonly renderedRows = new SessionsListRenderedRows();

	constructor(container: HTMLElement, title: string, configurationService: IConfigurationService, private readonly optionsForRows: {
		readonly rowForId: (id: string) => SessionTreeRow | undefined;
		readonly searchFields: (element: HTMLElement) => string;
		readonly sectionTitle: (key: string) => string;
		readonly trackSelection: boolean;
		readonly styles?: IListStyles;
		readonly scrolling: 'external' | 'managed';
	}, private readonly order: {
		readonly model: ISessionsListModelService;
		readonly sections: ISessionSectionOrderService;
		readonly mode: SessionsListMode;
	}, dragOptions: SessionsListDragOptions) {
		const dnd = new SessionsListDragAndDrop(container.ownerDocument, {
			...dragOptions,
			canReorder: element => !!element.dataset.sectionOrderId,
			reorder: (source, target) => {
				if (target.dataset.parentSection === attentionSection) return undefined;
				const attribute = source.dataset.rowOrderId ? 'rowOrderId' : 'sectionOrderId';
				const id = target.dataset[attribute];
				if (source.dataset[attribute] && id && this.parentOf(source) === this.parentOf(target)) {
					return () => this.moveOrderedItem(source, attribute, id);
				}
			},
			didMove: (source, target, from) => {
				const id = target.dataset.rowOrderId;
				if (id && source.dataset.rowOrderId && source.dataset.parentSection !== from && this.parentOf(source) === this.parentOf(target)) {
					this.moveOrderedItem(source, 'rowOrderId', id);
				}
			},
		});
		super(container, {
			configurationService,
			ariaLabel: title,
			styles: optionsForRows.styles ?? {
				...defaultListStyles,
				listHoverBackground: 'transparent',
				listActiveSelectionBackground: 'transparent',
				listInactiveSelectionBackground: 'transparent',
			},
			modelOptions: { identityProvider: { getId: SessionsListTree.id } },
			indent: 0,
			defaultIndent: 0,
			keyboardNavigationLabelProvider: new SessionsListSearchFilter(optionsForRows.searchFields),
			findMode: 'filter',
			findWidgetStyles: defaultFindWidgetStyles,
			reuseRows: true,
			expandOnDoubleClick: false,
			expandOnlyOnTwistieClick: true,
			accessibilityProvider: {
				getAriaLabel: SessionsListRenderedRows.getRowLabel,
				isDisabled: element => element.classList.contains('ash-sessions-list-project-empty') || undefined,
			},
			scrolling: optionsForRows.scrolling,
			dnd,
			twistieAdditionalCssClass: () => 'ash-tree-twistie-hidden',
			renderElement: element => element,
			rowClassName: element => collapseRenderers.get(element)?.rowClassName,
			renderTwistie: (element, state) => {
				collapseRenderers.get(element)?.renderCollapse(!state.expanded, state.collapsible);
			},
		});
		if (optionsForRows.trackSelection) {
			this._register(this.onDidChangeSelection(({ browserEvent }) => {
				if (browserEvent) this.syncSelection();
			}));
			this._register(this.onDidChangeCollapseState(() => this.syncSelection()));
		}
		this.dragAndDrop = dnd;
		this._register(dnd);
		this.element.classList.add('ash-sidebar-tree', 'ash-sessions-list-tree');
		this.element.tabIndex = -1;
		this._register(this.onDidChangeFind(({ pattern }) => {
			if (pattern || !this.findOrigin || !this.element.querySelector('.ash-tree-find-widget[hidden]')) return;
			const origin = this.findOrigin;
			this.findOrigin = undefined;
			queueMicrotask(() => {
				if (origin.isConnected && this.element.ownerDocument.activeElement === this.element) origin.focus({ preventScroll: true });
			});
		}));
		// The shared tree owns the indent outside the retained conversation button.
		this._register(this.onPointer(({ element, browserEvent }) => {
			const target = browserEvent.target;
			if (browserEvent.button === 0 && isHTMLElement(target) && target.classList.contains('ash-tree-row')
				&& element.dataset.parentProjectId && !element.classList.contains('ash-sessions-list-project-row')) {
				element.querySelector<HTMLButtonElement>('.ash-sessions-list-item')?.click();
			}
		}));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			const source = event.target;
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !isHTMLElement(source)) return;
			const forward = event.key === 'ArrowRight';
			// Chromium sends accessibility expand/collapse to the requested row independently of keyboard focus.
			if (source.matches('[role="treeitem"]') && source.dataset.treeId) {
				const section = this.model.getNode(source.dataset.treeId);
				if (!section?.collapsible || section.element.dataset.section === undefined || !source.contains(section.element)) return;
				event.preventDefault();
				event.stopPropagation();
				this.setRowCollapsed(section.id, !forward);
				return;
			}
			// Keyboard navigation moves real focus between the nested row buttons.
			if (!source.matches('.ash-sessions-list-item, .ash-sessions-list-section-toggle')) return;
			const row = source.closest<HTMLElement>('[data-item], [data-section]');
			const node = row && this.model.getNode(SessionsListTree.id(row));
			if (!node) return;
			const toggle = node.collapsible && node.collapsed === forward;
			const target = forward ? node.children[0]?.element : this.model.getParent(node.id)?.element;
			if (!toggle && !target) return;
			event.preventDefault();
			event.stopPropagation();
			if (toggle) this.setRowCollapsed(node.id, !forward);
			else if (target) this.focusRow(target);
		}, true));
	}

	override openFind(): void {
		const focused = this.element.ownerDocument.activeElement;
		if (isHTMLElement(focused) && this.element.contains(focused) && !focused.closest('.ash-tree-find-widget')) this.findOrigin = focused;
		super.openFind();
	}

	readTree(): readonly ISessionsListTreeNode[] {
		const read = (nodes: readonly ObjectTreeNode<HTMLElement>[]): ISessionsListTreeNode[] => nodes.flatMap(node => {
			const { element } = node;
			const children = read(node.children);
			const key = element.dataset.section;
			if (key !== undefined) {
				return [{
					id: key, kind: element.dataset.projectId === undefined ? 'section' : 'project', label: this.optionsForRows.sectionTitle(key),
					collapsed: node.collapsed, children,
				}];
			}
			const item = this.optionsForRows.rowForId(node.id);
			if (!item) return [];
			const row = item.describe(children);
			return [node.collapsible ? { ...row, collapsed: node.collapsed } : row];
		});
		return read(this.model.rootNodes);
	}

	syncSelection(requestedId?: string): void {
		if (requestedId) this.requestedRow = requestedId;
		const model = this.model;
		const requested = this.requestedRow ? model.getNode(this.requestedRow) : undefined;
		const previous = this.currentRow && model.getNode(SessionsListTree.id(this.currentRow.domNode));
		const selected = getActiveSessionRow(model.visibleNodes,
			node => !!this.optionsForRows.rowForId(node.id)?.active,
			({ element }) => element.dataset.parentSection === 'recent' || !!element.dataset.parentSection?.startsWith('grouping:'),
			requested, previous);
		const id = selected?.id;
		const current = id ? this.optionsForRows.rowForId(id) : undefined;
		if (current !== this.currentRow) {
			this.currentRow?.renderCurrent(false);
			this.currentRow = current;
			current?.renderCurrent(true);
		}
		if (requested === selected || !requested) this.requestedRow = undefined;
		this.setSelection(id ? [id] : []);
	}

	captureFocus() {
		const ownerDocument = this.domNode.ownerDocument;
		const focused = this.domNode.contains(ownerDocument.activeElement) ? ownerDocument.activeElement as HTMLElement : undefined;
		const focusedRow = focused?.closest<HTMLElement>('[data-section], [data-item]');
		const focusIndex = focusedRow ? this.model.visibleNodes.findIndex(node => node.element === focusedRow) : -1;
		const restoreFocus = (fallback: () => void) => {
			if (focused?.isConnected && !focused.closest('[hidden]') && ownerDocument.activeElement !== focused) focused.focus({ preventScroll: true });
			else if (focusedRow && !focusedRow.isConnected && ownerDocument.activeElement === ownerDocument.body) {
				const visible = this.model.visibleNodes;
				const next = this.model.getElement(SessionsListTree.id(focusedRow)) ?? visible[Math.min(focusIndex, visible.length - 1)]?.element;
				if (next) this.focusRow(next, true);
				else fallback();
			} else if (focusedRow?.dataset.section === attentionSection && !this.model.has(`section:${attentionSection}`)) fallback();
		};
		return { focused, restoreFocus };
	}

	static id(element: HTMLElement): string {
		return element.dataset.section === undefined ? element.dataset.item ?? element.className : `section:${element.dataset.section}`;
	}

	updateChildren(branches: readonly ObjectTreeElement<HTMLElement>[]): void {
		this.renderedRows.updateChildren(this, branches, this.dragAndDrop);
	}

	private moveOrderedItem(element: HTMLElement, attribute: 'rowOrderId' | 'sectionOrderId', targetId: string): void {
		const parent = this.parentOf(element);
		const id = element.dataset[attribute];
		if (!id || parent?.element.dataset.section === attentionSection) return;
		const ids = this.orderedSiblingIds(parent, attribute);
		if (attribute === 'rowOrderId') {
			const section = parent?.element.dataset.section ?? '';
			this.order.model.moveSession(this.order.mode, section, ids, id, targetId);
		} else {
			this.order.sections.reorder(this.order.mode, ids, id, targetId);
		}
	}

	private parentOf(element: HTMLElement): ObjectTreeNode<HTMLElement> | undefined {
		return this.model.getParent(SessionsListTree.id(element));
	}

	private orderedSiblingIds(parent: ObjectTreeNode<HTMLElement> | undefined, attribute: 'rowOrderId' | 'sectionOrderId'): string[] {
		return (parent?.children ?? this.model.rootNodes).flatMap(({ element }) => {
			const id = element.dataset[attribute];
			return id ? [id] : [];
		});
	}

	orderActions(element: HTMLElement, kind: 'row' | 'section'): IAction[] {
		const attribute = kind === 'row' ? 'rowOrderId' : 'sectionOrderId';
		const id = element.dataset[attribute];
		const parent = this.parentOf(element);
		if (!id || parent?.element.dataset.section === attentionSection) {
			return [];
		}
		const ids = this.orderedSiblingIds(parent, attribute);
		return sessionOrderActions(ids, id, target => this.moveOrderedItem(element, attribute, target));
	}

	setSectionCollapsed(key: string, collapsed?: boolean): void {
		this.setRowCollapsed(`section:${key}`, collapsed);
	}

	setRowCollapsed(id: string, collapsed?: boolean): void {
		const current = this.isCollapsed(id);
		if (current === undefined || current === collapsed) return;
		if (collapsed ?? !current) {
			const document = this.element.ownerDocument;
			const active = document.activeElement;
			const row = this.model.getElement(id);
			this.collapse(id);
			if (active && !active.isConnected && document.activeElement === document.body && row) this.focusRow(row, true);
		} else {
			this.expand(id);
		}
	}

	focusRow(row: HTMLElement, preventScroll = false): void {
		let node = this.model.getNode(SessionsListTree.id(row));
		while (node && !node.element.isConnected) node = this.model.getParent(node.id);
		const target = node?.element ?? (row.isConnected ? row : this.getVisibleElements().find(element => element.dataset.section === row.dataset.parentSection));
		target?.querySelector<HTMLButtonElement>('.ash-sessions-list-item, .ash-sessions-list-section-toggle')?.focus({ preventScroll });
	}
}
