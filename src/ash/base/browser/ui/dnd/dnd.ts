import './dnd.css';
import { getWindow, h } from '../../dom.js';
import { scheduleAtNextAnimationFrame } from '../../scheduler.js';

export interface DragImageOptions {
	readonly variant?: 'default' | 'tab';
	readonly count?: number;
}

/** The same caption can be used for a native snapshot or a live pointer preview. */
export function createDragImage(document: Document, label: string, options?: DragImageOptions): HTMLElement {
	const caption = h(document, 'span', { className: 'ash-drag-image-label' }, h(document, 'span', undefined, label));
	// Keep the selection count visible even when the name is truncated.
	const count = options?.count ?? 1;
	if (count > 1) caption.append(` + ${count - 1}`);
	const image = h(document, 'div', { className: 'ash-drag-image', attributes: { 'aria-hidden': 'true' } }, caption);
	if (options?.variant === 'tab') image.classList.add('ash-tab-drag-image');
	return image;
}

/** Mount the native drag image in the source's theme until the browser takes its snapshot. */
export function applyDragImage(event: DragEvent, container: HTMLElement, label: string, options?: DragImageOptions): void {
	if (!event.dataTransfer) return;
	const image = createDragImage(container.ownerDocument, label, options);
	container.append(image);
	scheduleAtNextAnimationFrame(getWindow(container), () => image.remove());
	// Leave the insertion edge visible beside the pointer.
	event.dataTransfer.setDragImage(image, -8, -8);
}

export const DndCssClasses = {
	Draggable: 'ash-dnd-draggable',
	Dragging: 'ash-dnd-dragging',
	DropTarget: 'ash-dnd-drop-target',
	DropBefore: 'ash-dnd-drop-before',
	DropAfter: 'ash-dnd-drop-after',
} as const;

export const DragAndDropDataKind = Object.freeze({
	Internal: 'internal',
	External: 'external',
	Native: 'native',
} as const);

export type DragAndDropDataKind = typeof DragAndDropDataKind[keyof typeof DragAndDropDataKind];

/** One collection drag payload as observed by a browser UI component. */
export interface DragAndDropData<T> {
	readonly kind: DragAndDropDataKind;
	readonly elements: readonly T[];
	readonly types: readonly string[];
	readonly files: readonly File[];
}

/** Projects collection elements without erasing native or cross-list origin. */
export function mapDragAndDropData<T, R>(data: DragAndDropData<T>, map: (element: T) => R): DragAndDropData<R> {
	return {
		kind: data.kind,
		elements: data.elements.map(map),
		types: data.types,
		files: data.files,
	};
}
