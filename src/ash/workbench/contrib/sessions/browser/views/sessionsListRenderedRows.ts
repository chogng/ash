import { setAriaAttribute } from '../../../../../base/browser/ui/aria/aria.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { ObjectTreeElementCollapseState, type ITreeNode, type ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import type { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import type { SessionListElement } from './sessionsListCommon.js';
import type { SessionsListDragAndDrop } from './sessionsListDragAndDrop.js';
import { SessionsTreeDelegate, type SessionTemplate } from './sessionsListRenderers.js';
import { updateSessionIndent } from './sessionsListIndentGuides.js';

type SessionRenderer = ITreeRenderer<SessionListElement, unknown, SessionTemplate>;

interface RenderedRow {
	readonly renderer: SessionRenderer;
	readonly template: SessionTemplate;
	readonly index: number;
}

function setRowAttributes(element: SessionListElement, row: HTMLElement): void {
	for (const key of ['section', 'rowOrderId', 'sectionOrderId', 'parentProject', 'parentSection', 'parentProjectId', 'groupDropTarget', 'projectId'] as const) {
		const value = element[key];
		if (value === undefined) delete row.dataset[key];
		else row.dataset[key] = String(value);
	}
	const catalogProject = element.data.header?.catalogProjectId;
	if (catalogProject) row.dataset.catalogProject = 'true';
	else delete row.dataset.catalogProject;
	row.classList.toggle('ash-chat-navigation-project', !!catalogProject);
	if (!element.section && element.kind !== 'status') row.dataset.item = element.id;
	else if (element.projectId !== undefined) row.dataset.item = 'project:' + element.projectId;
	else delete row.dataset.item;
	updateSessionIndent(row, element);
}

/** RowCache owns the templates. This index contains only the bindings currently mounted by the tree. */
export class SessionsListRenderedRows {
	readonly delegate: SessionsTreeDelegate;
	readonly renderers: readonly SessionRenderer[];
	private readonly mounted = new Map<string, RenderedRow>();
	private readonly draggable = new WeakMap<SessionListElement, boolean>();

	constructor(renderers: readonly SessionRenderer[], release: (element: SessionListElement, template: SessionTemplate) => void, isCollapsed: (id: string) => boolean | undefined) {
		this.delegate = new SessionsTreeDelegate(isCollapsed);
		this.renderers = renderers.map(renderer => ({
			templateId: renderer.templateId,
			renderTemplate: container => renderer.renderTemplate(container),
			renderElement: (node, index, template) => {
				const row = { renderer, template, index };
				this.mounted.set(node.element.id, row);
				setRowAttributes(node.element, template.domNode);
				this.refresh(node, row);
			},
			disposeElement: (node, index, template) => {
				this.mounted.delete(node.element.id);
				release(node.element, template);
				renderer.disposeElement?.(node, index, template);
			},
			disposeTemplate: template => renderer.disposeTemplate(template),
		}));
	}

	get(id: string): SessionTemplate | undefined { return this.mounted.get(id)?.template; }
	*visible(): Iterable<SessionTemplate> { for (const row of this.mounted.values()) yield row.template; }

	private refresh(node: ITreeNode<SessionListElement>, { renderer, index, template }: RenderedRow): void {
		renderer.renderElement(node, index, template);
		template.renderCollapse(node.collapsed, node.collapsible);
		const row = template.domNode.closest<HTMLElement>('.ash-tree-row');
		if (row) setAriaAttribute(row, 'label', this.getRowLabel(node.element));
	}

	getRowLabel(element: SessionListElement): string {
		return this.get(element.id)?.button?.getAttribute('aria-label') ?? element.data.title;
	}

	updateChildren(tree: WorkbenchObjectTree<SessionListElement>, branches: readonly ObjectTreeElement<SessionListElement>[], dragAndDrop: SessionsListDragAndDrop): void {
		this.delegate.firstId = branches[0]?.element.id;
		const sameStructure = (children: readonly ObjectTreeElement<SessionListElement>[], nodes: readonly ObjectTreeNode<SessionListElement>[]): boolean => {
			let same = children.length === nodes.length;
			for (const [index, branch] of children.entries()) {
				const { element } = branch;
				const node = nodes[index];
				const old = node?.element;
				const draggable = dragAndDrop.getDragURI(element) !== undefined;
				this.draggable.set(element, draggable);
				if (!old || old.id !== element.id || old.kind !== element.kind || old.projectId !== element.projectId
					|| old.rowOrderId !== element.rowOrderId || old.sectionOrderId !== element.sectionOrderId
					|| old.sessionCollapseId !== element.sessionCollapseId || old.groupDropTarget !== element.groupDropTarget
					|| !!old.data.header?.expandedDescription !== !!element.data.header?.expandedDescription
					|| this.draggable.get(old) !== draggable || node.collapsible !== branch.collapsible
					|| node.collapsible && node.collapsed !== (branch.collapsed === ObjectTreeElementCollapseState.Collapsed)) same = false;
				if (!sameStructure(branch.children ?? [], node?.children ?? [])) same = false;
			}
			return same;
		};
		if (!sameStructure(branches, tree.model.rootNodes)) {
			tree.setChildren(branches);
			return;
		}
		// Keep the tree and active controls intact for metadata-only updates.
		const update = (children: readonly ObjectTreeElement<SessionListElement>[], nodes: readonly ObjectTreeNode<SessionListElement>[]) => {
			for (const [index, branch] of children.entries()) {
				const node = nodes[index];
				node.element.data = branch.element.data;
				const row = this.mounted.get(node.id);
				if (row) this.refresh(node, row);
				if (branch.children) update(branch.children, node.children);
			}
		};
		update(branches, tree.model.rootNodes);
	}
}
