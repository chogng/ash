import { getSessionGroupIdOfSection } from '../sessionGroupsService.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { DragAndDropDataKind } from '../../../../../base/browser/ui/dnd/dnd.js';
import type { ListDragOverPosition, ListDragTargetSector } from '../../../../../base/browser/ui/list/list.js';
import type { TreeDragAndDrop, TreeDragData, TreeDragOverReaction } from '../../../../../base/browser/ui/tree/tree.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import type { URI } from '../../../../../base/common/uri.js';
import { fillChatReferenceDragData } from '../dnd.js';
import type { ISessionListOrganization, SessionListElement } from './sessionsListCommon.js';

export interface SessionsListDragOptions {
	resolve(id: string): SessionListElement | undefined;
	organization(element: SessionListElement): ISessionListOrganization | undefined;
	reference?(element: SessionListElement): URI | undefined;
	canReorder?(element: SessionListElement): boolean;
	showsChildren?(element: SessionListElement): boolean;
	reorder?(source: SessionListElement, target: SessionListElement, position: ListDragOverPosition): (() => void | Promise<void>) | undefined;
	didMove?(source: SessionListElement, target: SessionListElement, from: string | undefined): void;
	onError(error: unknown): void;
}

export class SessionsListDragAndDrop extends Disposable implements TreeDragAndDrop<SessionListElement> {
	private readonly referenceDrag = this._register(new MutableDisposable());

	constructor(document: Document, private readonly options: SessionsListDragOptions) {
		super();
		// A composer can consume the drag and cause the source row to be removed.
		this._register(addDisposableListener(document, 'dragend', () => this.referenceDrag.clear(), true));
	}

	getDragURI(element: SessionListElement): string | undefined {
		const reference = this.options.reference?.(element);
		if (reference) return reference.toString();
		const organization = this.options.organization(element);
		if (organization?.setPinned || organization?.project || organization?.moveToGroup || this.options.canReorder?.(element)) {
			return `ash-session-list:${encodeURIComponent(element.id)}`;
		}
	}

	onDragStart(data: TreeDragData<SessionListElement>, event: DragEvent): void {
		this.referenceDrag.clear();
		if (data.kind !== DragAndDropDataKind.Internal || !event.dataTransfer) return;
		const element = data.elements[0];
		if (!element) return;
		const reference = this.options.reference?.(element);
		if (reference) {
			this.referenceDrag.value = fillChatReferenceDragData(event.dataTransfer, reference);
			event.dataTransfer.effectAllowed = this.options.organization(element) ? 'copyMove' : 'copy';
		} else {
			event.dataTransfer.clearData('text/uri-list');
			event.dataTransfer.setData('application/x-ash-session-order', '');
			event.dataTransfer.effectAllowed = 'move';
		}
	}

	private dropPosition(target: SessionListElement | undefined, sector: ListDragTargetSector | undefined): ListDragOverPosition {
		if (!target?.sectionOrderId) return 'over';
		if (sector === 'top') return 'before';
		// Below an expanded header is the start of its contents.
		if (sector === 'bottom' && !this.options.showsChildren?.(target)) return 'after';
		return 'over';
	}

	onDragOver(data: TreeDragData<SessionListElement>, target: SessionListElement | undefined, _index?: number, sector?: ListDragTargetSector): boolean | TreeDragOverReaction {
		const position = this.dropPosition(target, sector);
		if (!this.operation(data, target, position)) return false;
		if (target?.sectionOrderId && data.kind === DragAndDropDataKind.Internal && data.elements[0]?.sectionOrderId) {
			return { accept: true, effect: 'move', position, autoExpand: position === 'over' };
		}
		return true;
	}

	drop(data: TreeDragData<SessionListElement>, target: SessionListElement | undefined, _index?: number, sector?: ListDragTargetSector): void {
		const run = this.operation(data, target, this.dropPosition(target, sector));
		if (!run || !target || data.kind !== DragAndDropDataKind.Internal) return;
		const source = this.options.resolve(data.elements[0]!.id);
		if (!source) return;
		const from = source.parentSection;
		try {
			void Promise.resolve(run()).then(() => this.options.didMove?.(source, target, from), this.options.onError);
		} catch (error) {
			this.options.onError(error);
		}
	}

	private operation(data: TreeDragData<SessionListElement>, target: SessionListElement | undefined, position: ListDragOverPosition): (() => void | Promise<void>) | undefined {
		if (data.kind !== DragAndDropDataKind.Internal || !target) return;
		const source = data.elements[0] && this.options.resolve(data.elements[0].id);
		if (!source || source.id === target.id) return;
		const reorder = this.options.reorder?.(source, target, position);
		if (reorder) return reorder;
		const item = this.options.organization(source);
		if (!item) return;
		const project = item.project;
		const destination = target.projectId ?? target.parentProjectId;
		const from = source.parentSection;
		const leavingPinned = from === 'pinned' && !source.parentProjectId && item.pinned;
		if (destination) {
			if (!project?.destinations.some(({ id }) => id === destination)) return;
			const filed = from && getSessionGroupIdOfSection(from) !== undefined && source.groupDropTarget;
			if (project.current === destination && !filed && !leavingPinned) return;
			return async () => {
				if (project.current !== destination) await project.move(destination);
				if (filed) await item.moveToGroup?.(null);
				if (leavingPinned) await item.setPinned?.(false);
			};
		}
		const section = target.section ?? target.parentSection;
		if (section === from) return;
		if (section === 'pinned' && item.setPinned) return () => item.setPinned!(true);
		if (section === 'recent') {
			if (leavingPinned && item.setPinned) return () => item.setPinned!(false);
			if (project?.current && source.parentProjectId) return () => project.move(undefined);
			if (from && getSessionGroupIdOfSection(from) !== undefined && item.moveToGroup) return () => item.moveToGroup!(null);
		}
		const groupId = section && getSessionGroupIdOfSection(section);
		if (groupId && target.groupDropTarget && item.moveToGroup) {
			return async () => {
				await item.moveToGroup!(groupId);
				if (item.pinned) await item.setPinned?.(false);
			};
		}
	}
}
