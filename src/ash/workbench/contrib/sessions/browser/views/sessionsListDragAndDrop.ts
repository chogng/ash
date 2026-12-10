import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { DragAndDropDataKind } from '../../../../../base/browser/ui/dnd/dnd.js';
import type { TreeDragAndDrop, TreeDragData } from '../../../../../base/browser/ui/tree/tree.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import type { URI } from '../../../../../base/common/uri.js';
import { fillChatReferenceDragData } from '../dnd.js';

export interface SessionsListDragOptions {
	id(element: HTMLElement): string;
	organization(element: HTMLElement): {
		readonly pinned?: boolean;
		readonly setPinned?: (pinned: boolean) => void | Promise<void>;
		readonly moveToGroup?: (id: string | null) => Promise<void>;
		readonly project?: {
			readonly current?: string;
			readonly destinations: readonly { readonly id: string; }[];
			move(projectId: string | undefined): Promise<void>;
		};
	} | undefined;
	reference?(element: HTMLElement): URI | undefined;
	canReorder?(element: HTMLElement): boolean;
	reorder?(source: HTMLElement, target: HTMLElement): (() => void) | undefined;
	didMove?(source: HTMLElement, target: HTMLElement, from: string | undefined): void;
	onError(error: unknown): void;
}

export class SessionsListDragAndDrop extends Disposable implements TreeDragAndDrop<HTMLElement> {
	private readonly referenceDrag = this._register(new MutableDisposable());

	constructor(document: Document, private readonly options: SessionsListDragOptions) {
		super();
		// A composer can consume the drag and cause the source row to be removed.
		this._register(addDisposableListener(document, 'dragend', () => this.referenceDrag.clear(), true));
	}

	getDragURI(element: HTMLElement): string | undefined {
		const reference = this.options.reference?.(element);
		if (reference) return reference.toString();
		const organization = this.options.organization(element);
		if (organization?.setPinned || organization?.project || organization?.moveToGroup || this.options.canReorder?.(element)) {
			return `ash-session-list:${encodeURIComponent(this.options.id(element))}`;
		}
	}

	onDragStart(data: TreeDragData<HTMLElement>, event: DragEvent): void {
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

	onDragOver(data: TreeDragData<HTMLElement>, target: HTMLElement | undefined): boolean {
		return !!this.operation(data, target);
	}

	drop(data: TreeDragData<HTMLElement>, target: HTMLElement | undefined): void {
		const run = this.operation(data, target);
		if (!run || !target || data.kind !== DragAndDropDataKind.Internal) return;
		const source = data.elements[0]!;
		const from = source.dataset.parentSection;
		try {
			void Promise.resolve(run()).then(() => this.options.didMove?.(source, target, from), this.options.onError);
		} catch (error) {
			this.options.onError(error);
		}
	}

	private operation(data: TreeDragData<HTMLElement>, target: HTMLElement | undefined): (() => void | Promise<void>) | undefined {
		if (data.kind !== DragAndDropDataKind.Internal || !target) return;
		const source = data.elements[0];
		if (!source?.isConnected || source === target) return;
		const reorder = this.options.reorder?.(source, target);
		if (reorder) return reorder;
		const item = this.options.organization(source);
		if (!item) return;
		const project = item.project;
		const destination = target.dataset.projectId ?? target.dataset.parentProjectId;
		const from = source.dataset.parentSection;
		const leavingPinned = from === 'pinned' && !source.dataset.parentProjectId && item.pinned;
		if (destination) {
			if (!project?.destinations.some(({ id }) => id === destination)) return;
			if (project.current === destination) {
				if (leavingPinned && item.setPinned) return () => item.setPinned!(false);
				return;
			}
			return async () => {
				await project.move(destination);
				if (leavingPinned) await item.setPinned?.(false);
			};
		}
		const section = target.dataset.section ?? target.dataset.parentSection;
		if (section === from) return;
		if (section === 'pinned' && item.setPinned) return () => item.setPinned!(true);
		if (section === 'recent') {
			if (leavingPinned && item.setPinned) return () => item.setPinned!(false);
			if (project?.current && source.dataset.parentProjectId) return () => project.move(undefined);
			if (item.moveToGroup) return () => item.moveToGroup!(null);
		}
		if (section?.startsWith('group:') && target.dataset.groupDropTarget === 'true' && item.moveToGroup) {
			return async () => {
				await item.moveToGroup!(section.slice('group:'.length));
				if (item.pinned) await item.setPinned?.(false);
			};
		}
	}
}
