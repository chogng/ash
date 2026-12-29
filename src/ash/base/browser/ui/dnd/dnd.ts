import './dnd.css';
import { equals } from '../../../common/arrays.js';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import { DataTransfers } from '../../dnd.js';
import { addDisposableListener, getWindow, h, isNode } from '../../dom.js';
import { scheduleAtNextAnimationFrame } from '../../scheduler.js';

export interface DragImageOptions {
	readonly variant?: 'default' | 'tab' | 'action';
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
	if (options?.variant === 'action') image.classList.add('ash-action-drag-image');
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

/** A snapshot also provides plain text. Live labels never change the transfer payload. */
export type DragLabel = string | { readonly preview: string; };

export function startNativeDrag(event: DragEvent, container: HTMLElement, label: DragLabel | undefined): DragPreview | undefined {
	if (!event.dataTransfer || !label) return;
	if (typeof label === 'string') {
		event.dataTransfer.setData(DataTransfers.TEXT, label);
		applyDragImage(event, container, label);
		return;
	}
	const preview = new DragPreview(container.ownerDocument);
	preview.startNative(event, container, label.preview);
	return preview;
}

/** A live action label replaces the source preview while a receiver supplies a more specific action. */
export class DragPreview extends Disposable {
	private readonly image: HTMLElement;
	private readonly caption: HTMLElement;
	private fallback?: string;

	constructor(readonly ownerDocument: Document, private readonly options: DragImageOptions = { variant: 'action' }, private readonly source?: HTMLElement) {
		super();
		this.image = createDragImage(ownerDocument, '', options);
		this.caption = this.image.querySelector('span > span')!;
		this.image.popover = 'manual';
		this._register(toDisposable(() => {
			this.image.remove();
			this.source?.remove();
		}));
	}

	/** Native images freeze at dragstart. Leave the payload and cursor with the browser. */
	startNative(event: DragEvent, container: HTMLElement, label: string): void {
		this.fallback = label;
		const document = container.ownerDocument;
		const blank = document.createElement('canvas');
		blank.width = blank.height = 1;
		event.dataTransfer?.setDragImage(blank, 0, 0);
		this._register(addDisposableListener(document, 'dragover', e => {
			if (!container.contains(e.target as Node)) this.show(e, label);
		}, true));
		this._register(addDisposableListener(document, 'dragleave', e => {
			if (!e.relatedTarget) this.image.remove();
		}, true));
		for (const type of ['dragend', 'drop'] as const) {
			this._register(addDisposableListener(document, type, () => this.dispose(), true));
		}
	}

	show(point: Pick<MouseEvent, 'clientX' | 'clientY'>, label = this.fallback): void {
		if (this.isDisposed) return;
		if (this.source) this.source.hidden = !!label;
		if (!label) {
			this.image.remove();
			return;
		}
		if (this.caption.textContent !== label) this.caption.textContent = label;
		if (!this.image.isConnected) {
			this.image.ownerDocument.body.append(this.image);
			this.image.showPopover?.();
		}
		const viewport = getWindow(this.image);
		const height = this.image.offsetHeight;
		const top = this.options.variant === 'action' ? point.clientY - height / 2 : point.clientY + 20;
		const x = Math.max(0, Math.min(point.clientX + 12, viewport.innerWidth - this.image.offsetWidth - 4));
		const y = Math.max(0, Math.min(top, viewport.innerHeight - height - 4));
		this.image.style.transform = `translate(${x}px, ${y}px)`;
	}
}

/** Snapshot mounted rows in flow so the preview stays independent of scrolling and row recycling. */
export function createRowDragImage(container: HTMLElement, rows: readonly HTMLElement[]): HTMLElement {
	const list = rows[0]!.parentElement!;
	const image = h(container.ownerDocument, 'div', { className: list.className + ' ash-row-drag-image' });
	for (const property of Array.from(list.style)) {
		if (property.startsWith('--')) image.style.setProperty(property, list.style.getPropertyValue(property));
	}
	image.inert = true;
	image.style.top = `${rows[0]!.getBoundingClientRect().top - container.getBoundingClientRect().top}px`;
	for (const row of rows) {
		const copy = row.cloneNode(true) as HTMLElement;
		copy.style.position = 'relative';
		copy.style.top = '';
		if (row === rows[0]) copy.style.marginBlockStart = '0';
		image.append(copy);
	}
	for (const node of image.querySelectorAll('[id]')) node.removeAttribute('id');
	container.append(image);
	return image;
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
