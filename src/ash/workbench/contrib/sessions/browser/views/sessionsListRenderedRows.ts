import { setAriaAttribute } from '../../../../../base/browser/ui/aria/aria.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { ObjectTreeElementCollapseState, type ITreeNode, type ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import type { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { sessionTemplateIds, type SessionListElement, type SessionTemplateId } from './sessionsListCommon.js';
import type { SessionsListDragAndDrop } from './sessionsListDragAndDrop.js';
import { SessionItemTemplate, SessionListSection, SessionPlaceholderTemplate } from './sessionsListRenderers.js';
import { updateSessionIndent } from './sessionsListIndentGuides.js';

export type SessionTemplate = SessionItemTemplate | SessionListSection | SessionPlaceholderTemplate;

export interface SessionTemplateDelegate {
	create(document: Document, type: SessionTemplateId): SessionTemplate;
	bind(element: SessionListElement, template: SessionTemplate): void;
	release(element: SessionListElement, template: SessionTemplate): void;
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
	if (!element.section && element.template !== 'status') row.dataset.item = element.id;
	else if (catalogProject || element.template === 'projectLink') row.dataset.item = 'project:' + element.projectId;
	else delete row.dataset.item;
	updateSessionIndent(row, element);
}

/** RowCache owns the templates. This index contains only the bindings currently mounted by the tree. */
export class SessionsListRenderedRows {
	private readonly mounted = new Map<string, SessionTemplate>();
	private readonly draggable = new WeakMap<SessionListElement, boolean>();
	private firstId?: string;

	constructor(private readonly delegate: SessionTemplateDelegate) { }

	get(id: string): SessionTemplate | undefined { return this.mounted.get(id); }
	get visible(): Iterable<SessionTemplate> { return this.mounted.values(); }

	readonly renderers: ITreeRenderer<SessionListElement, unknown, SessionTemplate>[] = sessionTemplateIds.map(templateId => ({
		templateId,
		renderTemplate: container => {
			const template = this.delegate.create(container.ownerDocument, templateId);
			container.append(template.domNode);
			return template;
		},
		renderElement: (node, _index, template) => {
			this.mounted.set(node.element.id, template);
			setRowAttributes(node.element, template.domNode);
			this.refresh(node, template);
		},
		disposeElement: ({ element }, _index, template) => {
			this.mounted.delete(element.id);
			this.delegate.release(element, template);
			template.reset();
		},
		disposeTemplate: template => template.dispose(),
	}));

	private refresh(node: ITreeNode<SessionListElement>, template: SessionTemplate): void {
		this.delegate.bind(node.element, template);
		template.renderCollapse(node.collapsed, node.collapsible);
		const row = template.domNode.closest<HTMLElement>('.ash-tree-row');
		if (row) setAriaAttribute(row, 'label', this.getRowLabel(node.element));
	}

	getTemplateId(element: SessionListElement): string { return element.template; }

	getHeight(element: SessionListElement): number {
		if (element.template === 'status') return 38;
		if (element.parentSection !== undefined) return 34;
		return element.id !== this.firstId && element.template === 'section' ? 40 : 32;
	}

	getRowLabel(element: SessionListElement): string {
		return this.mounted.get(element.id)?.button?.getAttribute('aria-label') ?? element.data.title;
	}

	updateChildren(tree: WorkbenchObjectTree<SessionListElement>, branches: readonly ObjectTreeElement<SessionListElement>[], dragAndDrop: SessionsListDragAndDrop, filtering: boolean): void {
		this.firstId = branches[0]?.element.id;
		const sameStructure = (children: readonly ObjectTreeElement<SessionListElement>[], nodes: readonly ObjectTreeNode<SessionListElement>[]): boolean => {
			let same = children.length === nodes.length;
			for (const [index, branch] of children.entries()) {
				const { element } = branch;
				const node = nodes[index];
				const old = node?.element;
				const draggable = dragAndDrop.getDragURI(element) !== undefined;
				this.draggable.set(element, draggable);
				if (!old || old.id !== element.id || old.template !== element.template || old.projectId !== element.projectId
					|| old.rowOrderId !== element.rowOrderId || old.sectionOrderId !== element.sectionOrderId
					|| old.sessionCollapseId !== element.sessionCollapseId || old.groupDropTarget !== element.groupDropTarget
					|| this.draggable.get(old) !== draggable || node.collapsible !== branch.collapsible
					|| node.collapsible && node.collapsed !== (branch.collapsed === ObjectTreeElementCollapseState.Collapsed)) same = false;
				if (!sameStructure(branch.children ?? [], node?.children ?? [])) same = false;
			}
			return same;
		};
		if (!sameStructure(branches, tree.model.rootNodes) || filtering) {
			tree.setChildren(branches);
			return;
		}
		// Keep the tree and active controls intact for metadata-only updates.
		const update = (children: readonly ObjectTreeElement<SessionListElement>[], nodes: readonly ObjectTreeNode<SessionListElement>[]) => {
			for (const [index, branch] of children.entries()) {
				const node = nodes[index];
				node.element.data = branch.element.data;
				const template = this.mounted.get(node.id);
				if (template) this.refresh(node, template);
				if (branch.children) update(branch.children, node.children);
			}
		};
		update(branches, tree.model.rootNodes);
	}
}
