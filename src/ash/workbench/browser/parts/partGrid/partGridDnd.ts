import { addDisposableListener, h, isNode } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { LocalSelectionTransfer } from '../../../../platform/dnd/browser/dnd.js';
import { EditorInputCapabilities } from '../../../common/editor.js';
import { DraggedEditorIdentifier, editorTabPointerDrag, isEditorTabCopyRequested } from '../editor/editorTabDragAndDrop.js';
import { partGridEdges, type PartGridEdge } from '../../../common/partGrid.js';
import type { IPartGridPartFactory, PartGrid, PartGridLocation } from './partGrid.js';
import type { IEditorPart } from '../editor/editorPart.js';

type PartGridDrop = { location: PartGridLocation; } | { merge: IEditorPart; };

type GridPointer = Pick<MouseEvent, 'clientX' | 'clientY' | 'altKey' | 'ctrlKey'>;

function nearestSide(rect: DOMRect, event: GridPointer, relative: boolean): { edge: PartGridEdge; distance: number; } | undefined {
	if (!rect.width || !rect.height) return undefined;
	const width = relative ? rect.width : 1;
	const height = relative ? rect.height : 1;
	const distances = {
		left: (event.clientX - rect.left) / width, right: (rect.right - event.clientX) / width,
		top: (event.clientY - rect.top) / height, bottom: (rect.bottom - event.clientY) / height,
	};
	const distance = Math.min(...Object.values(distances));
	const edge = partGridEdges.find(side => distances[side] === distance);
	return distance >= 0 && edge ? { edge, distance } : undefined;
}

/** Window edges win. Inside a card, leave tab drops to the editor outside its narrow split zone. */
export function getPartGridDropAt(grid: PartGrid, event: GridPointer, source?: IEditorPart): PartGridDrop | undefined {
	const outer = nearestSide(grid.element.getBoundingClientRect(), event, false);
	if (!outer) return undefined;
	if (outer.distance <= 16) return { location: { edge: outer.edge } };
	for (const reference of grid.createdParts) {
		if (reference === source) continue;
		const bounds = reference.domNode.getBoundingClientRect();
		const side = nearestSide(bounds, event, !!source);
		if (!side) continue;
		if (source && side.distance > 0.25) return { merge: reference };
		if (source || side.distance <= 8) return { location: { edge: side.edge, reference } };
	}
	return undefined;
}

export function showPartGridDrop(surface: HTMLElement, feedback: HTMLElement, drop: PartGridDrop | undefined): void {
	if (!drop) return feedback.remove();
	const reference = 'merge' in drop ? drop.merge : drop.location.reference;
	const edge = 'merge' in drop ? undefined : drop.location.edge;
	const area = surface.getBoundingClientRect();
	const rect = reference?.domNode.getBoundingClientRect() ?? area;
	const share = reference ? 0.5 : 1 / 3;
	const width = rect.width * (edge === 'left' || edge === 'right' ? share : 1);
	const height = rect.height * (edge === 'top' || edge === 'bottom' ? share : 1);
	feedback.dataset.edge = edge ?? 'merge';
	feedback.style.left = (edge === 'right' ? rect.right - width : rect.left) - area.left + 'px';
	feedback.style.top = (edge === 'bottom' ? rect.bottom - height : rect.top) - area.top + 'px';
	feedback.style.width = width + 'px';
	feedback.style.height = height + 'px';
	if (!feedback.isConnected) surface.append(feedback);
}

export class PartGridDropTarget extends Disposable {
	private readonly transfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
	private readonly feedback: HTMLElement;

	constructor(private readonly grid: PartGrid, private readonly factory: IPartGridPartFactory) {
		super();
		const surface = grid.element;
		this.feedback = h(surface.ownerDocument, 'div', { className: 'ash-part-grid-edge-drop' });
		this.feedback.setAttribute('aria-hidden', 'true');
		this._register(toDisposable(() => this.feedback.remove()));
		this._register(editorTabPointerDrag.registerTarget(surface, {
			capture: true,
			onDragOver: event => {
				const edge = this.hitTest(event);
				showPartGridDrop(surface, this.feedback, edge);
				return !!edge;
			},
			onDragLeave: () => this.feedback.remove(),
			onDrop: event => this.drop(event),
		}));
		this._register(addDisposableListener(surface, 'dragover', event => {
			const edge = this.hitTest(event);
			showPartGridDrop(surface, this.feedback, edge);
			if (!edge) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.dataTransfer) event.dataTransfer.dropEffect = this.dropCopies(event) ? 'copy' : 'move';
		}, true));
		this._register(addDisposableListener(surface, 'dragleave', event => {
			if (!isNode(event.relatedTarget) || !surface.contains(event.relatedTarget)) this.feedback.remove();
		}));
		this._register(addDisposableListener(surface.ownerDocument, 'dragend', () => this.feedback.remove()));
		this._register(addDisposableListener(surface, 'drop', event => {
			if (!this.drop(event)) return;
			event.preventDefault();
			event.stopPropagation();
		}, true));
	}

	private drop(event: GridPointer): boolean {
		const edge = this.hitTest(event);
		this.feedback.remove();
		const drag = edge && this.draggedEditors();
		if (!edge || !('location' in edge) || !drag) return false;
		const copy = this.dropCopies(event);
		this.transfer.clearData(DraggedEditorIdentifier.prototype);
		void this.grid.moveEditorsIntoNewPart(edge.location, drag.source, drag.inputs, copy).catch(this.factory.reportError);
		return true;
	}

	private draggedEditors() {
		const data = this.transfer.getData(DraggedEditorIdentifier.prototype);
		const source = data?.[0]?.source;
		if (!source || !data?.length) return undefined;
		const selected = new Set(data.filter(item => item.source === source).map(item => item.input));
		const inputs = data[0]!.wholeGroup ? source.inputs : source.inputs.filter(input => selected.has(input));
		return inputs.length && inputs.every(this.factory.accepts) ? { source, inputs } : undefined;
	}

	private dropCopies(event: GridPointer): boolean {
		return isEditorTabCopyRequested(event) && !!this.draggedEditors()?.inputs.every(input => !((input.capabilities ?? 0) & EditorInputCapabilities.Singleton));
	}

	private hitTest(event: GridPointer): PartGridDrop | undefined {
		if (!this.draggedEditors()) return undefined;
		return getPartGridDropAt(this.grid, event);
	}
}
