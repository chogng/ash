import { getSessionGroupIdOfSection } from '../sessionGroupsService.js';
import { addDisposableListener, isHTMLElement } from '../../../../../base/browser/dom.js';
import { scheduleAtNextAnimationFrame } from '../../../../../base/browser/scheduler.js';
import { DragAndDropDataKind } from '../../../../../base/browser/ui/dnd/dnd.js';
import type { ListDragOverEffectPosition, ListDragTargetSector } from '../../../../../base/browser/ui/list/list.js';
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
	sessionTarget(element: SessionListElement, event: DragEvent): { row: SessionListElement; lastIndex: number; } | undefined;
	reorder?(source: SessionListElement, target: SessionListElement, position: ListDragOverEffectPosition): (() => void | Promise<void>) | undefined;
	didMove?(source: SessionListElement, target: SessionListElement, from: string | undefined, position: ListDragOverEffectPosition): void;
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
		const row = isHTMLElement(event.target) && event.target.closest<HTMLElement>('.ash-tree-row');
		if (row && row.ownerDocument.defaultView && element.data.item) {
			// Capture the full row at the grab point before dimming it in the list.
			const bounds = row.getBoundingClientRect();
			row.classList.add('ash-sessions-list-drag-image');
			event.dataTransfer.setDragImage(row, event.clientX - bounds.left, event.clientY - bounds.top);
			scheduleAtNextAnimationFrame(row.ownerDocument.defaultView, () => row.classList.remove('ash-sessions-list-drag-image'));
		}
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

	private groupPosition(target: SessionListElement, sector: ListDragTargetSector | undefined): ListDragOverEffectPosition {
		if (!target.sectionOrderId) return 'over';
		if (sector === 'top') return 'before';
		// Below an expanded header is the start of its contents.
		if (sector === 'bottom' && !this.options.showsChildren?.(target)) return 'after';
		return 'over';
	}

	private resolveDrop(data: TreeDragData<SessionListElement>, target: SessionListElement | undefined, sector: ListDragTargetSector | undefined, event: DragEvent) {
		if (data.kind !== DragAndDropDataKind.Internal || !target) return;
		const source = data.elements[0] && this.options.resolve(data.elements[0].id);
		if (!source) return;
		let position: ListDragOverEffectPosition = 'over';
		let feedback: number[] | undefined;
		if (source.sectionOrderId) {
			position = this.groupPosition(target, sector);
		} else if (source.rowOrderId) {
			const session = this.options.sessionTarget(target, event);
			if (session) {
				// A nested chat travels with its session. A drop on it lands below the whole branch.
				position = session.row.id !== target.id || sector === 'center-bottom' || sector === 'bottom' ? 'after' : 'before';
				target = session.row;
				if (position === 'after') feedback = [session.lastIndex];
			}
		}
		if (source.id === target.id) return;
		const run = this.operation(source, target, position);
		if (run) return { source, target, position, feedback, run };
	}

	onDragOver(data: TreeDragData<SessionListElement>, target: SessionListElement | undefined, _index: number | undefined, sector: ListDragTargetSector | undefined, event: DragEvent): boolean | TreeDragOverReaction {
		const drop = this.resolveDrop(data, target, sector, event);
		if (!drop) return false;
		const { position, feedback } = drop;
		return { accept: true, effect: 'move', position, feedback, autoExpand: position === 'over' && !!target?.section };
	}

	drop(data: TreeDragData<SessionListElement>, target: SessionListElement | undefined, _index: number | undefined, sector: ListDragTargetSector | undefined, event: DragEvent): void {
		const drop = this.resolveDrop(data, target, sector, event);
		if (!drop) return;
		this.referenceDrag.clear();
		const from = drop.source.parentSection;
		try {
			void Promise.resolve(drop.run()).then(() => this.options.didMove?.(drop.source, drop.target, from, drop.position), this.options.onError);
		} catch (error) {
			this.options.onError(error);
		}
	}

	private operation(source: SessionListElement, target: SessionListElement, position: ListDragOverEffectPosition): (() => void | Promise<void>) | undefined {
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
