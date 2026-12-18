import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import type { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import type { SessionsListDragAndDrop } from './sessionsListDragAndDrop.js';

export class SessionsListRenderedRows {
	private readonly rowMetadata = new WeakMap<HTMLElement, { readonly label: string; readonly draggable: boolean; }>();

	static getRowLabel(element: HTMLElement): string {
		const title = element.querySelector('h3, .ash-sessions-list-item');
		return title?.getAttribute('aria-label') ?? title?.textContent ?? element.textContent ?? '';
	}

	updateChildren(tree: WorkbenchObjectTree<HTMLElement>, branches: readonly ObjectTreeElement<HTMLElement>[], dragAndDrop: SessionsListDragAndDrop | undefined): void {
		// The retained controls own their presentation. Reconcile the tree only for
		// structural changes and update the accessible labels of affected rows.
		let changed = false;
		const updatedLabels: string[] = [];
		const compare = (children: readonly ObjectTreeElement<HTMLElement>[], nodes: readonly ObjectTreeNode<HTMLElement>[]): void => {
			if (children.length !== nodes.length) changed = true;
			for (const [index, branch] of children.entries()) {
				const { element } = branch;
				const node = nodes[index];
				if (node?.element !== element || node.collapsible !== branch.collapsible
					|| node.collapsible && node.collapsed !== (branch.collapsed === ObjectTreeElementCollapseState.Collapsed)) {
					changed = true;
				}
				const label = SessionsListRenderedRows.getRowLabel(element);
				const draggable = dragAndDrop?.getDragURI(element) !== undefined;
				const previous = this.rowMetadata.get(element);
				if (previous?.label !== label || previous.draggable !== draggable) {
					if (previous?.draggable !== draggable) changed = true;
					else if (node) updatedLabels.push(node.id);
					this.rowMetadata.set(element, { label, draggable });
				}
				compare(branch.children ?? [], node?.children ?? []);
			}
		};
		compare(branches, tree.model.rootNodes);
		if (changed) tree.setChildren(branches);
		else for (const id of updatedLabels) tree.rerender(id);
	}
}
