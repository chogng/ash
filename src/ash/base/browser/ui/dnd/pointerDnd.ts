import { Emitter } from '../../../common/event.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../common/lifecycle.js';
import { addDisposableListener, getShadowRoot, getWindow, stopEvent } from '../../dom.js';
import { GlobalPointerMoveMonitor } from '../../globalPointerMoveMonitor.js';
import { disposableWindowTimeout } from '../../scheduler.js';
import { getWindows, getWindowScreenInfo, onWillUnregisterWindow, suspendWindowDrag } from '../../window.js';
import { createDragImage, type DragImageOptions } from './dnd.js';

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
	onDragOver(event: PointerDragEvent): boolean;
	onDragLeave?(): void;
	onDrop(event: PointerDragEvent): void;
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

function positionPreview(preview: HTMLElement, point: PointerDragEvent): void {
	const viewport = getWindow(preview);
	const x = Math.max(0, Math.min(point.clientX + 12, viewport.innerWidth - preview.offsetWidth - 4));
	const y = Math.max(0, Math.min(point.clientY + 20, viewport.innerHeight - preview.offsetHeight - 4));
	preview.style.transform = `translate(${x}px, ${y}px)`;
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
			let image: PointerDragImage | undefined;
			let lastMove: PointerEvent | undefined;
			let preview: HTMLElement | undefined;
			let current: PointerDropTarget | undefined;
			const leave = () => {
				current?.onDragLeave?.();
				current = undefined;
				preview?.remove();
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
					feedback.add(suspendWindowDrag(element.ownerDocument));
					this.started.fire(feedback);
				}
				const point = hitTest(window, event, modifiers);
				if (!point) return leave();
				const next = this.dragOver(point);
				const document = point.target.ownerDocument;
				if (current !== next || preview?.ownerDocument !== document) leave();
				current = next;
				if (release) {
					current?.onDrop(point);
					return;
				}
				if (!preview) {
					preview = createDragImage(document, image.label, image);
					preview.popover = 'manual';
					document.body.append(preview);
					preview.showPopover?.();
				}
				positionPreview(preview, point);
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
					if (image && event && 'clientX' in event && (event.type === 'pointerup' || event.type === 'mouseup')) {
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

	private dragOver(event: PointerDragEvent): PointerDropTarget | undefined {
		const targets: PointerDropTarget[] = [];
		for (let node: Element | null = event.target; node; node = node.parentElement ?? getShadowRoot(node)?.host ?? null) {
			const target = this.targets.get(node);
			if (target?.capture) targets.unshift(target);
			else if (target) targets.push(target);
		}
		return targets.find(target => target.onDragOver(event));
	}

	protected override disposeCore(): void {
		this.monitor.stopMonitoring(true);
		super.disposeCore();
	}
}
