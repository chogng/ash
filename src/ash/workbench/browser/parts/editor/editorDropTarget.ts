import './media/editordroptarget.css';
import { addDisposableListener, h, isNode } from '../../../../base/browser/dom.js';
import { Direction } from '../../../../base/browser/ui/grid/grid.js';
import type { PointerDragEvent } from '../../../../base/browser/ui/dnd/pointerDnd.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { EditorOpenSideBySideDirectionConfiguration } from '../../../services/editor/common/editorConfiguration.js';
import type { EditorGroupView } from './editorGroupView.js';
import { editorTabPointerDrag, isEditorTabCopyRequested, type EditorGroupDropAction, type EditorGroupDropOperation, type IEditorTabDragAndDrop } from './editorTabDragAndDrop.js';

type DropAction = EditorGroupDropAction | Direction;

type SplitBounds = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
/** A host can predict a resized split, decline the edge, or leave the ordinary half-group preview in place. */
export type EditorSplitPreviewProvider = (group: EditorGroupView, direction: Direction, operation: EditorGroupDropOperation) => SplitBounds | false | undefined;

function dropHint(action: DropAction): { icon: Icon; text: string; } {
	switch (action) {
		case 'move': return { icon: Lxicon.keyboardTab, text: localize('workbench.editorDrop.move', 'Move here') };
		case 'copy': return { icon: Lxicon.copy, text: localize('workbench.editorDrop.copy', 'Copy here') };
		case 'open': return { icon: Lxicon.openPreview, text: localize('workbench.editorDrop.open', 'Open here') };
		case Direction.Left: return { icon: Lxicon.layoutSidebarLeft, text: localize('workbench.editorDrop.splitLeft', 'Split left') };
		case Direction.Right: return { icon: Lxicon.layoutSidebarRight, text: localize('workbench.editorDrop.splitRight', 'Split right') };
		case Direction.Up: return { icon: Lxicon.layoutPanel, text: localize('workbench.editorDrop.splitUp', 'Split up') };
		case Direction.Down: return { icon: Lxicon.layoutPanel, text: localize('workbench.editorDrop.splitDown', 'Split down') };
	}
}

/** Owns the editor area's drop feedback and routes a dropped tab to its group. */
export class EditorDropTarget extends Disposable {
	private readonly feedback = this._register(new DisposableStore());
	private readonly isSessionsWindow: boolean;
	private preview: { group: EditorGroupView; label: HTMLElement; action: DropAction; effect: EditorGroupDropOperation['effect']; projected: boolean; } | undefined;

	constructor(
		container: HTMLElement,
		private readonly findGroup: (target: Node) => EditorGroupView | undefined,
		private readonly dragAndDrop: IEditorTabDragAndDrop,
		private readonly supportsSplitting: () => boolean,
		private readonly splitPreview: EditorSplitPreviewProvider,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super();
		this.isSessionsWindow = contextKeys.getValue(IsSessionsWindowContext.key) === true;
		this._register(toDisposable(() => this.clearFeedback()));
		// The editor surface handles its own drops, so a tab drop must be routed before it reaches a pane.
		this._register(addDisposableListener(container, 'drop', event => this.onDrop(event), true));
		this._register(addDisposableListener(container, 'dragenter', event => {
			if (this.dragAndDrop.isDragging()) this.onDragOver(event);
		}));
		this._register(addDisposableListener(container, 'dragover', event => this.onDragOver(event)));
		this._register(editorTabPointerDrag.registerTarget(container, {
			onDragOver: event => {
				this.updatePreview(event);
				return !!this.preview;
			},
			onDragLeave: () => this.clearFeedback(),
			onDrop: event => {
				const group = this.getTargetGroup(event.target);
				if (group) this.drop(group, isEditorTabCopyRequested(event));
			},
		}));
	}

	private getTargetGroup(target: EventTarget | null): EditorGroupView | undefined {
		if (!this.dragAndDrop.isDragging() || !isNode(target)) { return undefined; }
		const group = this.findGroup(target);
		return group?.isTitleTarget(target) ? undefined : group;
	}

	private onDragOver(event: DragEvent): void {
		event.preventDefault();
		const effect = this.updatePreview(event);
		if (event.dataTransfer && effect) event.dataTransfer.dropEffect = effect;
	}

	private updatePreview(event: DragEvent | PointerDragEvent): 'move' | 'copy' | 'none' | undefined {
		const group = this.getTargetGroup(event.target);
		if (!group) {
			this.clearFeedback();
			return undefined;
		}
		const operation = this.dragAndDrop.getGroupDropOperation(group, isEditorTabCopyRequested(event));
		let direction: Direction | undefined;
		if (operation && this.supportsSplitting()) {
			const preferred = this.configurationService.getValue<'right' | 'down'>(EditorOpenSideBySideDirectionConfiguration);
			const mode = operation.wholeGroup ? 'group' : this.isSessionsWindow ? 'agentTab' : 'tab';
			direction = dropSplitDirection(event, group, mode, preferred);
		}
		const action = direction ?? operation?.centerAction;
		if (!operation || action === undefined) {
			this.clearFeedback();
			// Returning to the source is a neutral stop on the way to another group.
			// Keep the move cursor without advertising a split or a merge.
			return this.isSessionsWindow ? 'move' : 'none';
		}

		if (this.preview?.group !== group) this.clearFeedback();
		if (this.preview?.action === action && this.preview.effect === operation.effect) return operation.effect;
		const bounds = direction === undefined ? undefined : this.splitPreview(group, direction, operation);
		// Only a projected split changes the overlay's coordinate system. Keep the
		// ordinary indicator mounted when switching edges or toggling copy.
		if (bounds !== undefined || this.preview?.projected) this.clearFeedback();
		if (bounds === false) return 'none';
		const label = this.preview?.label ?? this.showPreview(group, bounds);
		this.preview = { group, label, action, effect: operation.effect, projected: !!bounds };
		const hint = dropHint(action);
		label.replaceChildren();
		appendIcon(hint.icon, label);
		label.append(h(label.ownerDocument, 'span', { className: 'ash-editor-drop-text' }, hint.text));
		if (direction === undefined) {
			delete group.domNode.dataset.editorDropDirection;
		} else {
			group.domNode.dataset.editorDropDirection = Direction[direction].toLowerCase();
		}
		return operation.effect;
	}

	private showPreview(group: EditorGroupView, split?: SplitBounds): HTMLElement {
		const document = group.domNode.ownerDocument;
		const label = h(document, 'div', { className: 'ash-drop-overlay-label ash-editor-drop-label' });
		const indicator = h(document, 'div', { className: 'ash-editor-drop-indicator' }, label);
		const preview = h(document, 'div', { className: 'ash-editor-drop-preview', attributes: { 'aria-hidden': 'true' } }, indicator);

		// The hit surface stays below the tabs so they can still accept reorder drops.
		// Hosted tabs and the group live in separately clipped parts of the window.
		const top = split?.top ?? group.hostedTabsTop;
		if (top !== undefined) {
			const bounds = split ?? group.domNode.getBoundingClientRect();
			preview.popover = 'manual';
			preview.style.top = `${top}px`;
			preview.style.left = `${bounds.left}px`;
			preview.style.width = `${bounds.width}px`;
			preview.style.height = `${bounds.height + bounds.top - top}px`;
			if (split) indicator.style.inset = '0';
		}

		group.domNode.append(preview);
		this.feedback.add(toDisposable(() => preview.remove()));
		// Captured drops and drags from hosted tabs don't always bubble back to the
		// editor container. Track the active group's boundary for this drag only.
		this.feedback.add(addDisposableListener(group.domNode, 'dragleave', event => {
			if (this.getTargetGroup(event.relatedTarget) !== group) { this.clearFeedback(); }
		}));
		this.feedback.add(addDisposableListener(document, 'dragend', () => this.clearFeedback(), true));
		if (top !== undefined) { preview.showPopover(); }
		return label;
	}

	private onDrop(event: DragEvent): void {
		const group = this.getTargetGroup(event.target);
		if (!group) {
			this.clearFeedback();
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		if (!this.preview) this.updatePreview(event);
		this.drop(group, isEditorTabCopyRequested(event));
	}

	private drop(group: EditorGroupView, copyRequested: boolean): void {
		const operation = this.dragAndDrop.getGroupDropOperation(group, copyRequested);
		const action = this.preview?.group === group ? this.preview.action : undefined;
		const direction = typeof action === 'number' ? action : undefined;
		this.clearFeedback();
		if (!operation || action === undefined || (direction === undefined ? !operation.centerAction : this.splitPreview(group, direction, operation) === false)) {
			this.dragAndDrop.end();
			return;
		}
		this.dragAndDrop.drop(group, undefined, 'after', direction, copyRequested, 'content');
	}

	private clearFeedback(): void {
		if (!this.preview) { return; }
		delete this.preview.group.domNode.dataset.editorDropDirection;
		this.preview = undefined;
		this.feedback.clear();
	}
}

function dropSplitDirection(event: Pick<MouseEvent, 'clientX' | 'clientY'>, group: EditorGroupView, mode: 'group' | 'tab' | 'agentTab', preferredDirection: 'right' | 'down'): Direction | undefined {
	const bounds = group.domNode.getBoundingClientRect();
	const scale = group.domNode.offsetHeight > 0 ? bounds.height / group.domNode.offsetHeight : 1;
	const titleHeight = group.titleHeight.offset * scale;
	const height = bounds.height - titleHeight;
	if (bounds.width <= 0 || height <= 0) return undefined;
	const x = (event.clientX - bounds.left) / bounds.width;
	const y = (event.clientY - bounds.top - titleHeight) / height;
	if (x < 0 || x > 1 || y < 0 || y > 1) return undefined;
	if (mode === 'agentTab') {
		// Compare fractions so the nearest edge stays reachable in tall, narrow panes.
		const horizontal = Math.min(x, 1 - x);
		const vertical = Math.min(y, 1 - y);
		if (Math.min(horizontal, vertical) > 0.25) return undefined;
		if (horizontal < vertical || (horizontal === vertical && preferredDirection === 'right')) {
			return x < 0.5 ? Direction.Left : Direction.Right;
		}
		return y < 0.5 ? Direction.Up : Direction.Down;
	}
	// The preferred split axis wins at corners and has a wider entry zone for groups.
	const vertical = preferredDirection === 'down';
	const primary = vertical ? y : x;
	const secondary = vertical ? x : y;
	const edge = mode === 'group' ? 0.3 : 0.1;
	if (primary > edge && primary < 1 - edge && secondary > 0.1 && secondary < 0.9) return undefined;
	const directions = vertical ? [Direction.Up, Direction.Down, Direction.Left, Direction.Right] : [Direction.Left, Direction.Right, Direction.Up, Direction.Down];
	return primary < 1 / 3 ? directions[0] : primary > 2 / 3 ? directions[1] : directions[secondary < 0.5 ? 2 : 3];
}
