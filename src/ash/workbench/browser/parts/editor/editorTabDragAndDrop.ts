import { EditorInputCapabilities, type IResourceEditorInput } from '../../../common/editor.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { PointerDragAndDrop } from '../../../../base/browser/ui/dnd/pointerDnd.js';
import { LocalSelectionTransfer } from '../../../../platform/dnd/browser/dnd.js';
import type { EditorGroupView } from './editorGroupView.js';
import type { Direction } from '../../../../base/browser/ui/grid/grid.js';

/** The side of a tab at which an Editor drop will insert its source. */
export type EditorTabDropPosition = 'before' | 'after';
export type EditorTabDropEffect = 'move' | 'copy' | 'none';

/** Editor and conversation hosts share this local drag domain across workbench windows. */
export const editorTabPointerDrag = new PointerDragAndDrop();

export type EditorGroupDropAction = 'move' | 'copy' | 'open';

export interface EditorGroupDropOperation {
	readonly effect: 'move' | 'copy';
	readonly wholeGroup: boolean;
	/** Snapshot used to size the new group and the remaining source tabs. */
	readonly source: EditorGroupView | undefined;
	readonly inputs: readonly IResourceEditorInput[];
	/** A tab from the target group can only be dropped on a split edge. */
	readonly centerAction: EditorGroupDropAction | undefined;
}

/**
 * Coordinates one local editor selection drag across editor groups.
 *
 * MultiEditorTabsControl owns DOM drag events and feedback, while EditorPart owns
 * the source group, target group, and the resulting Editor lifetime changes.
 */
export interface IEditorTabDragAndDrop {
	start(source: EditorGroupView, input: IResourceEditorInput): void;
	startGroup?(source: EditorGroupView): void;
	isDragging(): boolean;
	getOperation(target: EditorGroupView, copyRequested: boolean, splitDirection?: Direction): EditorTabDropEffect;
	/** Editor-area drops can split or merge groups, but must not empty a group onto itself. */
	getGroupDropOperation(target: EditorGroupView, copyRequested: boolean): EditorGroupDropOperation | undefined;
	drop(target: EditorGroupView, targetInput: IResourceEditorInput | undefined, position: EditorTabDropPosition, splitDirection?: Direction, copyRequested?: boolean, targetArea?: 'tabs' | 'content'): void;
	end(): void;
}

/** One editor in the drag snapshot. The primary editor is the first transfer entry. */
export class DraggedEditorIdentifier {
	constructor(
		readonly source: EditorGroupView | undefined,
		readonly input: IResourceEditorInput,
		readonly wholeGroup = false,
		readonly sourceIndex = -1,
		/** A retained pane can lend a different input to another editor part. */
		readonly external?: readonly DraggedEditorIdentifier[],
	) { }
}

/** The resolved target of an editor tab drag. */
export interface EditorTabDropEvent {
	/** Absent when a contribution lends an input that has no editor group yet. */
	readonly source: EditorGroupView | undefined;
	readonly input: IResourceEditorInput;
	/** Selection captured at drag start, in source tab order. */
	readonly inputs?: readonly IResourceEditorInput[];
	readonly copy?: boolean;
	readonly target: EditorGroupView;
	readonly targetInput: IResourceEditorInput | undefined;
	/** Whitespace in the tab strip still reorders; the same group's content does not. */
	readonly targetArea?: 'tabs' | 'content';
	readonly position: EditorTabDropPosition;
	readonly splitDirection?: Direction;
	readonly wholeGroup?: boolean;
}

/**
 * Coordinates Editor tab transfer inside one renderer process.
 *
 * Tab controls project native or pointer gestures. EditorPart owns the move.
 */
export class EditorTabDragAndDropController implements IEditorTabDragAndDrop {
	private readonly transfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
	private readonly accepted = new WeakMap<readonly DraggedEditorIdentifier[], boolean>();

	constructor(
		private readonly onDrop: (event: EditorTabDropEvent) => void,
		private readonly onEnd: () => void,
		private readonly accepts: (inputs: readonly IResourceEditorInput[]) => boolean,
		private readonly ownsGroup?: (source: EditorGroupView) => boolean,
		private readonly getExternalInput?: (input: IResourceEditorInput) => IResourceEditorInput | undefined,
	) { }

	private get selection(): readonly DraggedEditorIdentifier[] | undefined {
		const data = this.transfer.getData(DraggedEditorIdentifier.prototype);
		const first = data?.[0];
		if (first?.external && first.source && this.ownsGroup && !this.ownsGroup(first.source)) return first.external;
		return data;
	}

	get source(): EditorGroupView | undefined {
		return this.selection?.[0]?.source;
	}

	start(source: EditorGroupView, input: IResourceEditorInput): void {
		const inputs = source.selectedInputs.includes(input) ? source.selectedInputs : [input];
		const primaryFirst = [input, ...inputs.filter(selected => selected !== input)];
		const external = inputs.length === 1 ? this.getExternalInput?.(input) : undefined;
		this.transfer.setData(
			primaryFirst.map(selected => new DraggedEditorIdentifier(source, selected, false, source.inputs.indexOf(selected),
				external && [new DraggedEditorIdentifier(undefined, external)])),
			DraggedEditorIdentifier.prototype,
		);
	}

	startGroup(source: EditorGroupView): void {
		if (!source.activeInput) return;
		this.transfer.setData([new DraggedEditorIdentifier(source, source.activeInput, true)], DraggedEditorIdentifier.prototype);
	}

	isDragging(): boolean {
		return this.transfer.hasData(DraggedEditorIdentifier.prototype);
	}

	/** Resolve editor support once per incoming selection. EditorPart checks again before committing. */
	canReceive(): boolean {
		const data = this.selection;
		const first = data?.[0];
		if (!data || !first) return false;
		let accepted = this.accepted.get(data);
		if (accepted === undefined) {
			accepted = this.accepts(first.wholeGroup && first.source ? first.source.inputs : data.map(item => item.input));
			this.accepted.set(data, accepted);
		}
		return accepted;
	}

	getOperation(target: EditorGroupView, copyRequested: boolean, splitDirection?: Direction): EditorTabDropEffect {
		return this.operation(target, copyRequested && (this.source !== target || splitDirection !== undefined))?.effect ?? 'none';
	}

	private operation(target: EditorGroupView, copyRequested: boolean): Omit<EditorGroupDropOperation, 'centerAction'> | undefined {
		const data = this.selection;
		const first = data?.[0];
		if (!first || !this.canReceive()) return undefined;
		const { source, wholeGroup } = first;
		const inputs = wholeGroup && source ? source.inputs : data!.map(item => item.input);
		let copy = false;
		if (source) {
			for (const input of inputs) {
				if (copyRequested && !((input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.Singleton)) {
					copy = true;
				} else if (source !== target && typeof input.canMove?.(source.id, target.id) === 'string') {
					return undefined;
				}
			}
		}
		return { effect: copy ? 'copy' : 'move', source, wholeGroup, inputs };
	}

	getGroupDropOperation(target: EditorGroupView, copyRequested: boolean): EditorGroupDropOperation | undefined {
		const operation = this.operation(target, copyRequested);
		if (!operation) return undefined;
		const { effect, source, wholeGroup, inputs } = operation;
		if (effect === 'move' && source === target && (wholeGroup || target.inputs.length <= inputs.length)) return undefined;
		const centerAction = source === target ? undefined : source ? effect : 'open';
		return { ...operation, centerAction };
	}

	drop(target: EditorGroupView, targetInput: IResourceEditorInput | undefined, position: EditorTabDropPosition, splitDirection?: Direction, copyRequested = false, targetArea: 'tabs' | 'content' = 'tabs'): void {
		const data = this.selection;
		const dragged = data?.[0];
		const effect = this.getOperation(target, copyRequested, splitDirection);
		this.end();
		if (!dragged || effect === 'none') return;
		const inputs = data!.filter(item => item.source === dragged.source);
		inputs.sort((left, right) => left.sourceIndex - right.sourceIndex);
		this.onDrop({
			source: dragged.source,
			input: dragged.input,
			inputs: inputs.map(item => item.input),
			copy: effect === 'copy',
			target,
			targetInput,
			targetArea,
			position,
			wholeGroup: dragged.wholeGroup,
			...(splitDirection !== undefined ? { splitDirection } : {}),
		});
	}

	end(): void {
		this.transfer.clearData(DraggedEditorIdentifier.prototype);
		this.onEnd();
	}
}

/** Interpret the copy modifier once at editor drag event boundaries. */
export function isEditorTabCopyRequested(event: Pick<MouseEvent, 'altKey' | 'ctrlKey'>): boolean {
	return isMacintosh ? event.altKey : event.ctrlKey;
}
