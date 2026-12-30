import { addDisposableListener, isHTMLElement } from '../../../../../base/browser/dom.js';
import type { ListDragOverEffectPosition, ListDragTargetSector } from '../../../../../base/browser/ui/list/list.js';
import type { IListStyles } from '../../../../../base/browser/ui/list/listWidget.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import type { IAction } from '../../../../../base/common/actions.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { defaultListStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import type { ISessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { LocalChatSessionUri } from '../../../chat/common/model/chatUri.js';
import { sessionPointerDrag } from '../dnd.js';
import { getSessionGroupIdOfSection, getSessionGroupSectionId, type ISessionGroupsService, type ISessionGroupPlacement, type SessionGroupTree } from '../sessionGroupsService.js';
import type { ISessionsListModelService, ISessionsListTreeNode, SessionsListMode } from '../sessionsListModelService.js';
import { sessionOrderActions } from './sessionsListActions.js';
import { attentionSection } from './sessionsListCommon.js';
import { moveToLabel, SessionsListDragAndDrop, type SessionsListDragOptions } from './sessionsListDragAndDrop.js';
import { getActiveSessionRow } from './sessionsListHelpers.js';
import { SessionsListProjectMotion } from './sessionsListProjectMotion.js';
import { SessionsListRenderedRows } from './sessionsListRenderedRows.js';
import type { SessionListElement } from './sessionsListCommon.js';
import { SessionItemTemplate } from './sessionsListRenderers.js';

export class SessionsListTree extends WorkbenchObjectTree<SessionListElement> {
	private requestedRow: string | undefined;
	private currentRow: string | undefined;
	get currentId(): string | undefined { return this.currentRow; }
	private groupTree?: SessionGroupTree;

	constructor(container: HTMLElement, title: string, configurationService: IConfigurationService, private readonly renderedRows: SessionsListRenderedRows, optionsForRows: {
		readonly trackSelection: boolean;
		readonly styles?: IListStyles;
	}, private readonly order: {
		readonly model: ISessionsListModelService;
		readonly sections: ISessionSectionOrderService;
		readonly groups: ISessionGroupsService;
		readonly mode: SessionsListMode;
	}, dragOptions: Pick<SessionsListDragOptions, 'organization' | 'onError'>) {
		const dnd = new SessionsListDragAndDrop({
			...dragOptions,
			resolve: id => this.model.getElement(id),
			sessionTarget: element => {
				const rows = this.viewNodes;
				let node = this.model.getNode(element.id);
				while (node?.element.threadDepth !== undefined) node = node.parent;
				if (!node?.element.rowOrderId) return;
				let lastIndex = this.indexOfId(node.id);
				while (rows[lastIndex + 1]?.depth > node.depth) lastIndex++;
				return { row: node.element, lastIndex };
			},
			reorder: (source, target, position) => {
				if (target.parentSection === attentionSection) return undefined;
				const id = target.rowOrderId;
				if (position !== 'over' && source.rowOrderId && id && this.parentOf(source) === this.parentOf(target)) {
					return () => this.moveOrderedItem(source, 'rowOrderId', id, position);
				}
			},
			didMove: (source, target, from, position) => {
				if (this.isDisposed) return;
				if (source.data.item && target.data.header?.group && target.section) this.setSectionCollapsed(target.section, false);
				const id = target.rowOrderId;
				const moved = this.model.getElement(source.id);
				if (position !== 'over' && moved && id && moved.rowOrderId && moved.parentSection !== from && this.parentOf(moved) === this.parentOf(target)) {
					this.moveOrderedItem(moved, 'rowOrderId', id, position);
				}
			},
		});
		const virtual = !!container.ownerDocument.defaultView?.ResizeObserver;
		let projectMotion: SessionsListProjectMotion | undefined;
		super(container, {
			configurationService,
			ariaLabel: title,
			styles: optionsForRows.styles ?? {
				...defaultListStyles,
				listHoverBackground: 'transparent',
				listActiveSelectionBackground: 'transparent',
				listInactiveSelectionBackground: 'transparent',
			},
			modelOptions: { identityProvider: { getId: element => element.id }, preserveCollapseStateByIdentity: false },
			indent: 0,
			defaultIndent: 0,
			virtualDelegate: renderedRows.delegate,
			virtualized: virtual,
			onWillRender: () => projectMotion?.willRender(),
			renderers: renderedRows.renderers,
			expandOnDoubleClick: false,
			expandOnlyOnTwistieClick: true,
			accessibilityProvider: {
				getAriaLabel: element => renderedRows.getRowLabel(element),
			},
			reorder: {
				pointerDragAndDrop: sessionPointerDrag,
				getDragHandle: element => {
					const row = renderedRows.get(element.id);
					if (!row?.button || row.button.disabled || row.domNode.classList.contains('renaming')) return;
					if (dnd.canDrag(element)) return row.button;
				},
				getDragOptions: element => {
					if (element.data.header?.group) return { axis: 'vertical' };
					const target = element.data.item?.target;
					return { axis: 'both', data: target && LocalChatSessionUri.forSession(target.sessionId, target.threadId) };
				},
				resolveDrop: (source, target, sector) => source.data.header?.group
					? this.groupDrop(source, target, sector, dragOptions.onError)
					: dnd.resolveDrop(source, target, sector),
			},
			rowClassName: element => element.section === undefined ? undefined : 'ash-sessions-list-section-row',
			renderTwistie: (element, state) => {
				renderedRows.get(element.id)?.renderCollapse(!state.expanded, state.collapsible);
			},
		});
		if (virtual) {
			this.element.classList.add('ash-sessions-list-virtual');
			projectMotion = this._register(new SessionsListProjectMotion(this));
		}
		if (optionsForRows.trackSelection) {
			this._register(this.onDidChangeSelection(({ browserEvent }) => {
				if (browserEvent) this.syncSelection();
			}));
			this._register(this.onDidChangeCollapseState(() => this.syncSelection()));
		}
		this.element.classList.add('ash-sessions-list-tree');
		this.element.tabIndex = -1;
		// The shared tree owns the indent outside the conversation button.
		this._register(this.onPointer(({ element, browserEvent }) => {
			const target = browserEvent.target;
			if (browserEvent.button === 0 && isHTMLElement(target) && target.classList.contains('ash-tree-row')
				&& element.parentProjectId && element.data.item) {
				this.renderedRows.get(element.id)?.button?.click();
			}
		}));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			const source = event.target;
			if (event.isComposing || !isHTMLElement(source)) return;
			// Keyboard navigation moves real focus between the nested row buttons.
			const rowButton = source.matches('.ash-sessions-list-item, .ash-sessions-list-section-toggle');
			if (rowButton && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
				event.preventDefault();
				event.stopPropagation();
				const direction = event.key === 'End' || event.key === 'ArrowUp' ? -1 : 1;
				this.focusNavigableRow(direction, event.key === 'Home' || event.key === 'End' ? undefined : source);
				return;
			}
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const forward = event.key === 'ArrowRight';
			// Chromium sends accessibility expand/collapse to the requested row independently of keyboard focus.
			if (source.matches('[role="treeitem"]') && source.dataset.treeId) {
				const section = this.model.getNode(source.dataset.treeId);
				if (!section?.collapsible || section.element.section === undefined || !this.element.contains(source)) return;
				event.preventDefault();
				event.stopPropagation();
				// A project above the focused list toolbar can move its row during expansion.
				const { restoreFocus } = this.captureFocus();
				this.setRowCollapsed(section.id, !forward);
				restoreFocus(() => this.focusRow(section.element, true));
				return;
			}
			if (!rowButton) return;
			const row = source.closest<HTMLElement>('.ash-tree-row');
			const node = row?.dataset.treeId && this.model.getNode(row.dataset.treeId);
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

	readTree(): readonly ISessionsListTreeNode[] {
		const read = (nodes: readonly ObjectTreeNode<SessionListElement>[]): ISessionsListTreeNode[] => nodes.flatMap<ISessionsListTreeNode>(node => {
			const { element } = node;
			const children = read(node.children);
			const key = element.section;
			if (key !== undefined) {
				return [{
					id: key, kind: element.projectId === undefined ? 'section' : 'project', label: element.data.title,
					collapsed: node.collapsed, children,
				}];
			}
			const item = element.data.item;
			if (!item) return [];
			const kind = item.selectionThreadId !== undefined ? 'session' : item.catalog || item.target ? 'chat' : 'draft';
			return [{
				id: element.id, kind, label: element.data.title, ...item.target,
				...(children.length ? { children } : {}), ...(node.collapsible ? { collapsed: node.collapsed } : {})
			}];
		});
		return read(this.model.rootNodes);
	}

	syncSelection(requestedId?: string): void {
		if (requestedId) this.requestedRow = requestedId;
		const model = this.model;
		const requested = this.requestedRow ? model.getNode(this.requestedRow) : undefined;
		const previous = this.currentRow ? model.getNode(this.currentRow) : undefined;
		const selected = getActiveSessionRow(model.visibleNodes,
			node => !!node.element.data.item?.active,
			requested, previous);
		const id = selected?.id;
		if (id !== this.currentRow) {
			const previous = this.currentRow ? this.renderedRows.get(this.currentRow) : undefined;
			if (previous instanceof SessionItemTemplate) previous.renderCurrent(false);
			this.currentRow = id;
			const current = id && this.renderedRows.get(id);
			if (current instanceof SessionItemTemplate) current.renderCurrent(true);
		}
		if (requested === selected || !requested) this.requestedRow = undefined;
		this.setSelection(id ? [id] : []);
	}

	captureFocus() {
		const ownerDocument = this.domNode.ownerDocument;
		const focused = this.domNode.contains(ownerDocument.activeElement) ? ownerDocument.activeElement as HTMLElement : undefined;
		const id = focused?.closest<HTMLElement>('.ash-tree-row')?.dataset.treeId;
		const index = id ? this.model.visibleNodes.findIndex(node => node.id === id) : -1;
		const action = focused?.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		const editing = focused?.closest('.renaming');
		const restoreFocus = (fallback: () => void) => {
			if (!id || ownerDocument.activeElement !== ownerDocument.body) return;
			if (this.model.has(id)) {
				if (!this.renderedRows.get(id)) this.reveal(id);
				const view = this.renderedRows.get(id);
				if (editing && view?.domNode.classList.contains('renaming')) return;
				if (focused && view?.domNode.contains(focused) && !focused.closest('[hidden]')) {
					focused.focus({ preventScroll: true });
					return;
				}
				if (view && action) {
					const trigger = Array.from(view.domNode.querySelectorAll<HTMLElement>('[data-action-id]'))
						.find(button => button.dataset.actionId === action)?.querySelector('button');
					if (trigger && !trigger.disabled) {
						trigger.focus({ preventScroll: true });
						return;
					}
				}
				this.focusRow(id, true);
			} else {
				const nodes = this.model.visibleNodes;
				const next = nodes[Math.min(index, nodes.length - 1)];
				if (next) this.focusRow(next.element, true);
				else fallback();
			}
		};
		return { focused, restoreFocus };
	}

	updateChildren(branches: readonly ObjectTreeElement<SessionListElement>[], groupTree: SessionGroupTree | undefined): void {
		this.groupTree = groupTree;
		this.renderedRows.updateChildren(this, branches);
	}

	focusNavigableRow(direction: 1 | -1, from?: Element): boolean {
		// Use the visible list index, including rows outside the viewport. Only inspect candidates until a stop is found.
		const nodes = this.viewNodes;
		const start = from ? Number(from.closest<HTMLElement>('.ash-tree-row')?.dataset.index) + direction
			: direction === 1 ? 0 : nodes.length - 1;
		for (let index = start; index >= 0 && index < nodes.length; index += direction) {
			const element = nodes[index].element;
			if (!element.data.item && !element.section || element.data.item?.catalog?.disabled) continue;
			this.reveal(element.id);
			const button = this.renderedRows.get(element.id)?.button;
			if (!button || button.disabled || button.closest('[hidden]')) continue;
			button.focus({ preventScroll: true });
			return true;
		}
		return false;
	}

	private groupDrop(source: SessionListElement, target: SessionListElement, sector: ListDragTargetSector, onError: (error: unknown) => void) {
		const group = source.data.header?.group;
		if (!group) return;
		const node = this.model.getNode(target.id);
		if (!node) return;
		const header = target.data.header?.group;
		let section = node;
		while (section.parent && !section.element.section) section = section.parent;
		const destination = section.element.data.header?.group;
		if (!destination) return;
		// An expanded group's trailing edge is on its last visible row, below the header.
		const next = this.viewNodes[this.indexOfId(target.id) + 1];
		let position: ListDragOverEffectPosition = 'over';
		if (header && sector === 'top') position = 'before';
		else if (sector === 'bottom' && (!next || next.depth <= section.depth)) position = 'after';
		const parentId = position === 'over' ? destination.sectionId : destination.parentId;
		if (position === 'over' && parentId === group.parentId) return;
		if (!this.groupTree?.canMove(group.sectionId, parentId)) return;
		const placement: ISessionGroupPlacement | undefined = position === 'over' ? undefined : { siblingId: destination.sectionId, position };
		return {
			position, autoExpand: position === 'over' && !!header,
			label: position === 'over' ? moveToLabel(destination.name) : undefined,
			drop: () => { void this.moveGroup(group.sectionId, parentId, placement).catch(onError); },
		};
	}

	async moveGroup(id: string, parentId: string | undefined, placement?: ISessionGroupPlacement): Promise<void> {
		const { groups, mode, sections } = this.order;
		await groups.moveGroup(id, parentId, parentId ? placement : undefined);
		const tree = groups.getTree(mode);
		if (!parentId && placement) {
			const ids = tree.getSubgroups().map(group => getSessionGroupSectionId(group.sectionId));
			sections.reorder(mode, ids, getSessionGroupSectionId(id), getSessionGroupSectionId(placement.siblingId), placement.position);
		}
		if (parentId && !this.isDisposed) {
			for (const ancestor of tree.getPath(parentId)) this.setSectionCollapsed(getSessionGroupSectionId(ancestor.sectionId), false);
		}
	}

	private moveOrderedItem(element: SessionListElement, attribute: 'rowOrderId' | 'sectionOrderId', targetId: string, position?: 'before' | 'after'): void | Promise<void> {
		const parent = this.parentOf(element);
		const id = element[attribute];
		if (!id || parent?.element.section === attentionSection) return;
		const ids = this.orderedSiblingIds(parent, attribute);
		if (attribute === 'rowOrderId') {
			const section = parent?.element.section ?? '';
			this.order.model.moveSession(this.order.mode, section, ids, id, targetId, position);
		} else if (parent?.element.data.header?.group) {
			const parentId = parent.element.data.header.group.sectionId;
			return this.moveGroup(getSessionGroupIdOfSection(id)!, parentId, {
				siblingId: getSessionGroupIdOfSection(targetId)!, position: ids.indexOf(id) < ids.indexOf(targetId) ? 'after' : 'before',
			});
		} else {
			this.order.sections.reorder(this.order.mode, ids, id, targetId);
		}
	}

	private parentOf(element: SessionListElement): ObjectTreeNode<SessionListElement> | undefined {
		return this.model.getParent(element.id);
	}

	private orderedSiblingIds(parent: ObjectTreeNode<SessionListElement> | undefined, attribute: 'rowOrderId' | 'sectionOrderId'): string[] {
		return (parent?.children ?? this.model.rootNodes).flatMap(({ element }) => {
			const id = element[attribute];
			return id ? [id] : [];
		});
	}

	orderActions(element: SessionListElement, kind: 'row' | 'section'): IAction[] {
		const attribute = kind === 'row' ? 'rowOrderId' : 'sectionOrderId';
		const id = element[attribute];
		const parent = this.parentOf(element);
		if (!id || parent?.element.section === attentionSection) {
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

	focusRow(row: SessionListElement | string, preventScroll = false): void {
		const id = typeof row === 'string' ? row : row.id;
		let node = this.model.getNode(id);
		if (node && !this.renderedRows.get(node.id)) this.reveal(node.id);
		while (node && !this.renderedRows.get(node.id)) node = this.model.getParent(node.id);
		if (node) this.renderedRows.get(node.id)?.button?.focus({ preventScroll });
	}
}
