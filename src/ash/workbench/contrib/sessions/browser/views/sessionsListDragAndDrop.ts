import { getSessionGroupIdOfSection } from '../sessionGroupsService.js';
import { localize } from '../../../../../nls.js';
import type { ListDragOverEffectPosition, ListDragTargetSector } from '../../../../../base/browser/ui/list/list.js';
import type { ISessionListOrganization, SessionListElement } from './sessionsListCommon.js';

export function moveToLabel(title: string): string {
	return localize('sessions.list.moveToTarget', 'Move to {0}', title);
}

export interface SessionsListDragOptions {
	resolve(id: string): SessionListElement | undefined;
	organization(element: SessionListElement): ISessionListOrganization | undefined;
	sessionTarget(element: SessionListElement): { row: SessionListElement; lastIndex: number; } | undefined;
	reorder?(source: SessionListElement, target: SessionListElement, position: ListDragOverEffectPosition): (() => void | Promise<void>) | undefined;
	didMove?(source: SessionListElement, target: SessionListElement, from: string | undefined, position: ListDragOverEffectPosition): void;
	onError(error: unknown): void;
}

export class SessionsListDragAndDrop {
	constructor(private readonly options: SessionsListDragOptions) { }

	canDrag(element: SessionListElement): boolean {
		if (element.data.header?.group) return !!element.sectionOrderId && !!element.groupDropTarget;
		if (element.data.item?.target) return true;
		const organization = this.options.organization(element);
		return !!(organization?.setPinned || organization?.project || organization?.moveToGroup);
	}

	resolveDrop(source: SessionListElement, target: SessionListElement, sector: ListDragTargetSector) {
		let position: ListDragOverEffectPosition = 'over';
		let feedbackIndex: number | undefined;
		if (source.rowOrderId) {
			const session = this.options.sessionTarget(target);
			if (session) {
				// A nested chat travels with its session. A drop on it lands below the whole branch.
				position = session.row.id !== target.id || sector === 'center-bottom' || sector === 'bottom' ? 'after' : 'before';
				target = session.row;
				if (position === 'after') feedbackIndex = session.lastIndex;
			}
		}
		if (source.id === target.id) return;
		const run = this.operation(source, target, position);
		if (!run) return;
		const section = position === 'over' && (target.section ? target : this.options.resolve('section:' + target.parentSection));
		return {
			position, feedbackIndex, autoExpand: position === 'over' && !!target.section,
			label: section ? moveToLabel(section.data.title) : undefined,
			drop: () => {
				const from = source.parentSection;
				try {
					void Promise.resolve(run()).then(() => this.options.didMove?.(source, target, from, position), this.options.onError);
				} catch (error) {
					this.options.onError(error);
				}
			},
		};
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
