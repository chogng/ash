import { Emitter } from '../../../common/event.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../common/lifecycle.js';
import { addDisposableListener, getShadowRoot, getWindow, isHTMLElement, stopEvent } from '../../dom.js';
import { GlobalPointerMoveMonitor } from '../../globalPointerMoveMonitor.js';
import { disposableWindowTimeout } from '../../scheduler.js';
import { getWindows, getWindowScreenInfo, onWillUnregisterWindow, suspendWindowDrag } from '../../window.js';
import { createRowDragImage, DragPreview, DropFeedback, setDragging, type DragImageOptions, type DropTarget } from './dnd.js';

/** Coordinates and hit element belong to the receiving document, even during capture. */
export interface PointerDragEvent extends Pick<MouseEvent, 'clientX' | 'clientY' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'> {
	readonly kind: 'pointer';
	readonly target: Element;
}

export function isPointerDragEvent(event: DragEvent | PointerDragEvent): event is PointerDragEvent {
	return 'kind' in event && event.kind === 'pointer';
}

interface PointerDragImage extends DragImageOptions {
	readonly label: string;
}

interface PointerDragSource {
	readonly handle: HTMLElement;
	onDragStart(): PointerDragImage;
	onDragEnd(): void;
}

interface PointerDropTarget {
	/** An enclosing layout can reserve its edges before the nested surface handles them. */
	readonly capture?: boolean;
	/** Return a target to use the shared marker, action label and cursor. */
	onDragOver(event: PointerDragEvent): boolean | DropTarget;
	onDragLeave?(): void;
	onDrop(event: PointerDragEvent): void;
}

interface PointerReorder {
	move(event: PointerEvent): void;
	resolveDrop(event: MouseEvent): { drop(): void; } | undefined;
}

function isRelease(event: MouseEvent | KeyboardEvent | undefined): event is MouseEvent {
	return event?.type === 'pointerup' || event?.type === 'mouseup';
}

/** Wait for an intentional move before capturing so a click still reaches the original control. */
export function trackPointerReorder(
	viewport: HTMLElement,
	handle: HTMLElement,
	down: PointerEvent,
	start: (lifetime: DisposableStore, first: PointerEvent) => PointerReorder | undefined,
): IDisposable {
	const gesture = new DisposableStore();
	const pending = gesture.add(new DisposableStore());
	const window = getWindow(handle);
	for (const type of ['pointerup', 'pointercancel'] as const) {
		pending.add(addDisposableListener(window, type, event => {
			if (event.pointerId === down.pointerId) gesture.dispose();
		}));
	}
	pending.add(addDisposableListener(window, 'blur', () => gesture.dispose()));
	pending.add(addDisposableListener(window, 'pointermove', event => {
		if (event.pointerId !== down.pointerId) return;
		if (!(event.buttons & 1) || !handle.isConnected) return gesture.dispose();
		if (Math.max(Math.abs(event.clientX - down.clientX), Math.abs(event.clientY - down.clientY)) <= 3) return;
		pending.dispose();
		const monitor = gesture.add(new GlobalPointerMoveMonitor());
		const active = gesture.add(new DisposableStore());
		const reorder = start(active, event);
		if (!reorder || active.isDisposed) return gesture.dispose();
		active.add(addDisposableListener(window, 'keydown', key => {
			if (key.key !== 'Escape') return;
			stopEvent(key);
			// Hold capture until release so cancelling over the source cannot click it.
			active.dispose();
		}, true));
		monitor.startMonitoring(viewport, down.pointerId, 1, move => {
			if (!active.isDisposed) reorder.move(move);
		}, release => {
			const target = !active.isDisposed && isRelease(release) ? reorder.resolveDrop(release) : undefined;
			gesture.dispose();
			target?.drop();
		}, down.pointerType);
	}));
	return gesture;
}

/** Pointer capture makes the pressed surface the cursor owner, even outside its bounds. */
function setPointerCursor(capture: HTMLElement, effect: 'move' | 'copy' | 'none' | undefined): void {
	if (effect === undefined) delete capture.dataset.dndCursor;
	else if (capture.dataset.dndCursor !== effect) capture.dataset.dndCursor = effect;
}

/** A captured reorder can lift a range vertically or move a custom preview in two dimensions. */
export class PointerDragFeedback extends Disposable {
	private readonly receiver = this._register(new DropFeedback());
	private readonly preview: HTMLElement;
	private readonly action?: DragPreview;
	private handle?: HTMLElement;
	private lifted: readonly HTMLElement[] = [];
	private displaced: readonly HTMLElement[] = [];

	constructor(
		private readonly capture: HTMLElement,
		private readonly down: PointerEvent,
		image: HTMLElement | { readonly rows: readonly HTMLElement[]; },
		private readonly copy: boolean,
	) {
		super();
		if (!isHTMLElement(image)) {
			this.preview = createRowDragImage(capture, image.rows);
			this.action = this._register(new DragPreview(capture.ownerDocument, { variant: 'action' }, this.preview));
		} else {
			this.preview = image;
			this._register(toDisposable(() => image.remove()));
		}
		this.preview.setAttribute('aria-hidden', 'true');
		const mode = copy ? 'ash-list-copying' : 'ash-list-reordering';
		capture.classList.add(mode);
		this._register(toDisposable(() => {
			this.setHandle(undefined);
			this.setRange([], [], 0);
			capture.classList.remove(mode);
			setPointerCursor(capture, undefined);
		}));
	}

	setHandle(handle: HTMLElement | undefined): void {
		if (this.handle !== handle) setDragging(this.handle, false);
		this.handle = handle;
		setDragging(handle, true);
	}

	/** Only mounted elements participate. Release recycled elements before moving their replacements. */
	setRange(lifted: readonly HTMLElement[], displaced: readonly HTMLElement[], offset: number): void {
		for (const element of this.lifted) element.classList.remove('ash-list-reorder-source');
		for (const element of this.displaced) element.style.removeProperty('translate');
		this.lifted = lifted;
		this.displaced = displaced;
		for (const element of lifted) element.classList.add('ash-list-reorder-source');
		for (const element of displaced) element.style.translate = `0 ${offset}px`;
	}

	show(point: PointerEvent, target: DropTarget | undefined, overSource: boolean): void {
		const dx = this.action ? 0 : point.clientX - this.down.clientX;
		this.preview.style.transform = `translate(${dx}px, ${point.clientY - this.down.clientY}px)`;
		this.action?.show(point, target?.label);
		setPointerCursor(this.capture, !target && !overSource ? 'none' : this.copy ? 'copy' : 'move');
		this.receiver.show(target);
	}
}

/** A gesture stays captured in its source window. Only registered sibling windows share the gesture. */
function hitTest(source: Window, event: MouseEvent, modifiers: MouseEvent | KeyboardEvent): PointerDragEvent | undefined {
	const point = (window: Window, clientX: number, clientY: number): PointerDragEvent | undefined => {
		const target = window.document.elementFromPoint(clientX, clientY);
		if (!target) return undefined;
		const { altKey, ctrlKey, metaKey, shiftKey } = modifiers;
		return { kind: 'pointer', target, clientX, clientY, altKey, ctrlKey, metaKey, shiftKey };
	};
	const inside = (window: Window, x: number, y: number) => x >= 0 && x < window.innerWidth && y >= 0 && y < window.innerHeight;
	// The pressed window leads other ordinary windows. A pinned window can sit
	// above either the source or a more recently registered sibling.
	let candidate = inside(source, event.clientX, event.clientY) ? source : undefined;
	let clientX = event.clientX;
	let clientY = event.clientY;
	if (candidate && getWindowScreenInfo(candidate)?.alwaysOnTop) return point(candidate, clientX, clientY);
	const windows = getWindows();
	for (let index = windows.length - 1; index >= 0; index--) {
		const { window } = windows[index]!;
		const info = getWindowScreenInfo(window);
		if (candidate && !info?.alwaysOnTop) continue;
		if (window === source || window.closed || !window.innerWidth || !window.document?.body || window.document.visibilityState === 'hidden') continue;
		// Screen coordinates include the native frame. Side borders are symmetric
		// and the bottom resize border has the same thickness as a side border.
		const zoom = info?.zoomFactor ?? (window.outerWidth / window.innerWidth || 1);
		const border = Math.max(0, window.outerWidth - window.innerWidth * zoom) / 2;
		const top = window.screenY + Math.max(0, window.outerHeight - window.innerHeight * zoom - border);
		const x = (event.screenX - window.screenX - border) / zoom;
		const y = (event.screenY - top) / zoom;
		if (!inside(window, x, y)) continue;
		if (info?.alwaysOnTop) return point(window, x, y);
		candidate = window;
		clientX = x;
		clientY = y;
	}
	return candidate ? point(candidate, clientX, clientY) : undefined;
}

/** Chromium dispatches click after capture is released, including after Escape. */
function suppressDragClick(window: Window, pointerId: number): void {
	const release = new DisposableStore();
	release.add(addDisposableListener(window, 'click', click => {
		if (click.detail && (!('pointerId' in click) || click.pointerId === pointerId)) {
			stopEvent(click, { immediate: true });
			release.dispose();
		}
	}, true));
	release.add(disposableWindowTimeout(window, () => release.dispose(), 0));
}

/** One in-process drag domain. Targets share the owner's model without synthesizing a DataTransfer. */
export class PointerDragAndDrop extends Disposable {
	private readonly targets = new WeakMap<Element, PointerDropTarget>();
	private readonly started = this._register(new Emitter<DisposableStore>());
	private readonly monitor = this._register(new GlobalPointerMoveMonitor());
	/** Attach temporary hit surfaces, including surfaces over native views, to the gesture lifetime. */
	readonly onDidStart = this.started.event;

	registerTarget(element: HTMLElement, target: PointerDropTarget): IDisposable {
		this.targets.set(element, target);
		return toDisposable(() => {
			if (this.targets.get(element) === target) this.targets.delete(element);
		});
	}

	registerSource(element: HTMLElement, resolve: (down: PointerEvent) => PointerDragSource | undefined): IDisposable {
		const listeners = new DisposableStore();
		const gesture = listeners.add(new DisposableStore());
		const monitor = this.monitor;
		listeners.add(addDisposableListener(element, 'pointerdown', down => {
			if (!down.isPrimary || down.button !== 0 || down.defaultPrevented || this.isDisposed || monitor.isMonitoring()) return;
			const source = resolve(down);
			if (!source) return;
			// The pressed control can live under a natively draggable ancestor.
			down.preventDefault();
			gesture.add(toDisposable(() => monitor.stopMonitoring(false)));
			const window = getWindow(element);
			const feedback = gesture.add(new DisposableStore());
			const receiver = feedback.add(new DropFeedback());
			let image: PointerDragImage | undefined;
			let lastMove: PointerEvent | undefined;
			let preview: DragPreview | undefined;
			let current: PointerDropTarget | undefined;
			const leave = () => {
				current?.onDragLeave?.();
				current = undefined;
				receiver.clear();
				preview?.dispose();
				preview = undefined;
			};
			gesture.add(onWillUnregisterWindow(registration => {
				if (registration.window === window) {
					monitor.stopMonitoring(true);
				} else if (preview?.ownerDocument === registration.window.document) {
					// Closing a pinned window can expose another target at the same point.
					feedback.dispose();
				}
			}));
			const update = (event: MouseEvent, release: boolean, modifiers: MouseEvent | KeyboardEvent = event) => {
				if (feedback.isDisposed) return;
				if (!source.handle.isConnected) return monitor.stopMonitoring(true);
				if (!image) {
					if (release || Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 4) return;
					image = source.onDragStart();
					feedback.add(toDisposable(() => source.onDragEnd()));
					feedback.add(toDisposable(leave));
					feedback.add(toDisposable(() => setPointerCursor(source.handle, undefined)));
					feedback.add(suspendWindowDrag(element.ownerDocument));
					this.started.fire(feedback);
				}
				const point = hitTest(window, event, modifiers);
				if (!point) {
					setPointerCursor(source.handle, 'none');
					return leave();
				}
				const next = this.dragOver(point);
				const document = point.target.ownerDocument;
				if (current !== next?.target || preview?.ownerDocument !== document) leave();
				current = next?.target;
				receiver.show(next?.feedback);
				setPointerCursor(source.handle, next ? next.feedback?.effect ?? 'move' : 'none');
				if (release) {
					current?.onDrop(point);
					return;
				}
				preview ??= new DragPreview(document, image);
				preview.show(point, next?.feedback?.label ?? image.label);
			};
			for (const type of ['keydown', 'keyup'] as const) {
				gesture.add(addDisposableListener(window, type, event => {
					if (feedback.isDisposed || event.repeat) return;
					if (event.key === 'Escape' && type === 'keydown') {
						if (image) stopEvent(event, { immediate: true });
						// Hold capture until release so cancelling over the source cannot click it.
						feedback.dispose();
					} else if (image && lastMove && ['Control', 'Alt', 'Meta', 'Shift'].includes(event.key)) {
						update(lastMove, false, event);
					}
				}, true));
			}
			monitor.startMonitoring(source.handle, down.pointerId, 1, event => {
				lastMove = event;
				update(event, false);
			}, event => {
				try {
					if (image && isRelease(event)) {
						suppressDragClick(window, down.pointerId);
						update(event, true);
					}
				} finally {
					gesture.clear();
				}
			}, down.pointerType);
		}));
		return listeners;
	}

	private dragOver(event: PointerDragEvent): { target: PointerDropTarget; feedback?: DropTarget; } | undefined {
		const targets: PointerDropTarget[] = [];
		for (let node: Element | null = event.target; node; node = node.parentElement ?? getShadowRoot(node)?.host ?? null) {
			const target = this.targets.get(node);
			if (target?.capture) targets.unshift(target);
			else if (target) targets.push(target);
		}
		for (const target of targets) {
			const result = target.onDragOver(event);
			if (result) return { target, feedback: result === true ? undefined : result };
		}
	}

	protected override disposeCore(): void {
		this.monitor.stopMonitoring(true);
		super.disposeCore();
	}
}
