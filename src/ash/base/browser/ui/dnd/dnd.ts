import './dnd.css';
import { equals } from '../../../common/arrays.js';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import { addDisposableListener, getWindow, h, isNode } from '../../dom.js';
import { scheduleAtNextAnimationFrame } from '../../scheduler.js';

export interface DragImageOptions {
	/** Only tabs replace the source thumbnail with a caption. */
	readonly tab?: string;
	readonly count?: number;
}

function createTabImage(document: Document, label: string, count = 1): HTMLElement {
	const caption = h(document, 'span', { className: 'ash-drag-image-label' }, h(document, 'span', undefined, label));
	if (count > 1) caption.append(` + ${count - 1}`);
	return h(document, 'div', { className: 'ash-drag-image ash-tab-drag-image', attributes: { 'aria-hidden': 'true' } }, caption);
}

/** Keep the source in its original layout and snapshot only the pressed surface or mounted range. */
function createThumbnail(document: Document, elements: readonly HTMLElement[], count = 1, list?: HTMLElement): HTMLElement {
	const image = h(document, 'div', { className: 'ash-drag-image ash-drag-thumbnail', attributes: { 'aria-hidden': 'true' } });
	image.inert = true;
	image.style.width = `${elements[0]!.getBoundingClientRect().width}px`;
	if (list) {
		image.classList.add(...list.classList);
		for (const property of Array.from(list.style)) {
			if (property.startsWith('--')) image.style.setProperty(property, list.style.getPropertyValue(property));
		}
	}
	for (const element of elements) {
		const copy = element.cloneNode(true) as HTMLElement;
		copy.style.position = 'relative';
		copy.style.inset = 'auto';
		if (element === elements[0]) copy.style.marginBlockStart = '0';
		image.append(copy);
	}
	for (const node of image.querySelectorAll('[id]')) node.removeAttribute('id');
	if (count > 1) image.append(h(document, 'span', { className: 'ash-drag-count' }, `+ ${count - 1}`));
	return image;
}

/** Use the same thumbnail for a native snapshot, including drags that leave the window. */
export function applyDragImage(event: DragEvent, source: HTMLElement, count?: number, viewport?: HTMLElement): void {
	if (!event.dataTransfer) return;
	const parent = source.parentElement ?? source.ownerDocument.body;
	const image = createThumbnail(source.ownerDocument, [source], count, viewport ? parent : undefined);
	const bounds = source.getBoundingClientRect();
	setNativeDragImage(event.dataTransfer, viewport ?? parent, image, event.clientX - bounds.left, event.clientY - bounds.top);
}

function setNativeDragImage(transfer: DataTransfer, container: HTMLElement, image: HTMLElement, x: number, y: number): void {
	// Chromium needs a rendered element at snapshot time, even for a transparent image.
	container.append(image);
	scheduleAtNextAnimationFrame(getWindow(container), () => image.remove());
	transfer.setDragImage(image, x, y);
}

/** A live thumbnail or tab capsule. Destination hints belong to the current preview. */
export class DragPreview extends Disposable {
	private rows: readonly HTMLElement[] = [];
	private hint?: HTMLElement;
	readonly ownerDocument: Document;

	private constructor(
		private readonly image: HTMLElement,
		host: HTMLElement,
		private readonly grab?: { readonly x: number; readonly y: number; readonly fixedLeft?: number; },
	) {
		super();
		this.ownerDocument = host.ownerDocument;
		image.popover = 'manual';
		host.append(image);
		image.showPopover?.();
		this._register(toDisposable(() => {
			this.setRows([]);
			image.remove();
		}));
	}

	static forPointer(document: Document, handle: HTMLElement, origin: MouseEvent, options: DragImageOptions): DragPreview {
		if (options.tab !== undefined) return new DragPreview(createTabImage(document, options.tab, options.count), document.body);
		const bounds = handle.getBoundingClientRect();
		return new DragPreview(createThumbnail(document, [handle], options.count), document.body,
			{ x: origin.clientX - bounds.left, y: origin.clientY - bounds.top });
	}

	static forRows(viewport: HTMLElement, rows: readonly HTMLElement[], origin: MouseEvent, axis: 'vertical' | 'both', count?: number): DragPreview {
		const first = rows[0]!;
		const bounds = first.getBoundingClientRect();
		const image = createThumbnail(viewport.ownerDocument, rows, count, first.parentElement!);
		const preview = new DragPreview(image, viewport, {
			x: origin.clientX - bounds.left, y: origin.clientY - bounds.top,
			fixedLeft: axis === 'vertical' ? bounds.left : undefined,
		});
		preview.setRows(rows);
		preview.show(origin);
		return preview;
	}

	/** Keep the original gap on the current mounted rows as the list recycles them. */
	setRows(rows: readonly HTMLElement[]): void {
		if (equals(this.rows, rows)) return;
		for (const row of this.rows) row.classList.remove('ash-list-reorder-source');
		this.rows = rows;
		for (const row of rows) row.classList.add('ash-list-reorder-source');
	}

	/** Native images freeze at dragstart. Leave the payload and cursor with the browser. */
	startNative(transfer: DataTransfer, container: HTMLElement): void {
		const document = container.ownerDocument;
		const blank = document.createElement('canvas');
		blank.width = blank.height = 1;
		blank.className = 'ash-dnd-native-placeholder';
		setNativeDragImage(transfer, document.body, blank, 0, 0);
		this._register(addDisposableListener(document, 'dragover', e => {
			if (!container.contains(e.target as Node)) this.show(e);
		}, true));
		this._register(addDisposableListener(document, 'dragleave', e => {
			if (!e.relatedTarget) this.image.hidden = true;
		}, true));
	}

	show(point: Pick<MouseEvent, 'clientX' | 'clientY'>, label?: string): void {
		if (this.isDisposed) return;
		const { image, grab } = this;
		image.hidden = false;
		if (label) {
			if (!this.hint) {
				this.hint = h(this.ownerDocument, 'span', { className: 'ash-drag-target-label' });
				image.append(this.hint);
			}
			if (this.hint.textContent !== label) this.hint.textContent = label;
		} else if (this.hint) {
			this.hint.remove();
			this.hint = undefined;
		}
		if (grab && !label) {
			image.style.transform = `translate(${grab.fixedLeft ?? point.clientX - grab.x}px, ${point.clientY - grab.y}px)`;
			return;
		}
		// Leave the destination visible beside the pointer.
		const viewport = getWindow(image);
		const top = grab ? point.clientY - grab.y : point.clientY + 20;
		const x = Math.max(0, Math.min(point.clientX + 12, viewport.innerWidth - image.offsetWidth - 4));
		const y = Math.max(0, Math.min(top, viewport.innerHeight - image.offsetHeight - 4));
		image.style.transform = `translate(${x}px, ${y}px)`;
	}
}

export const DndCssClasses = {
	Draggable: 'ash-dnd-draggable',
	Dragging: 'ash-dnd-dragging',
	DropTarget: 'ash-dnd-drop-target',
	DropBefore: 'ash-dnd-drop-before',
	DropAfter: 'ash-dnd-drop-after',
} as const;

export function setDraggable(element: HTMLElement, draggable: boolean): void {
	if (element.draggable !== draggable) element.draggable = draggable;
	element.classList.toggle(DndCssClasses.Draggable, draggable);
}

export function setDragging(element: HTMLElement | undefined, dragging: boolean): void {
	element?.classList.toggle(DndCssClasses.Dragging, dragging);
}

export function setDropEffect(event: DragEvent, effect: 'move' | 'copy' | 'none'): void {
	if (event.dataTransfer) event.dataTransfer.dropEffect = effect;
}

export const DropPosition = Object.freeze({ Over: 'over', Before: 'before', After: 'after' } as const);
export type DropPosition = typeof DropPosition[keyof typeof DropPosition];

/** Receivers resolve geometry. The same target can be painted for native or pointer input. */
export interface DropTarget {
	readonly elements: readonly HTMLElement[];
	readonly position: DropPosition;
	readonly axis?: 'block' | 'inline';
	readonly label?: string;
	readonly effect?: 'move' | 'copy';
}

const dropClasses = {
	over: DndCssClasses.DropTarget,
	before: DndCssClasses.DropBefore,
	after: DndCssClasses.DropAfter,
};

/** One receiver owns the highlight until the target changes or the gesture ends. */
export class DropFeedback extends Disposable {
	private current?: DropTarget;

	contains(element: HTMLElement): boolean {
		return this.current?.elements.includes(element) ?? false;
	}

	showNative(event: DragEvent, target: DropTarget | undefined, preview?: DragPreview): void {
		setDropEffect(event, target ? target.effect ?? 'move' : 'none');
		if (preview && isNode(event.target) && preview.ownerDocument === event.target.ownerDocument) preview.show(event, target?.label);
		this.show(target);
	}

	show(target: DropTarget | undefined): void {
		if (!target) return this.clear();
		if (this.current?.position === target.position && this.current.axis === target.axis
			&& equals(this.current.elements, target.elements)) return;
		this.clear();
		this.current = target;
		for (const element of target.elements) {
			element.classList.add(dropClasses[target.position]);
			if (target.position === 'over') element.classList.add('drag-over');
			else if (target.axis) element.classList.add('ash-dnd-insert-' + target.axis);
		}
	}

	clear(): void {
		if (!this.current) return;
		const { elements, position, axis } = this.current;
		this.current = undefined;
		for (const element of elements) {
			element.classList.remove(dropClasses[position]);
			if (position === 'over') element.classList.remove('drag-over');
			else if (axis) element.classList.remove('ash-dnd-insert-' + axis);
		}
	}

	protected override disposeCore(): void {
		this.clear();
		super.disposeCore();
	}
}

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
