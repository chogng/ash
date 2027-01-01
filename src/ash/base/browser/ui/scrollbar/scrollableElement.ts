import '../edgeFade.css';
import './scrollbar.css';
import { localize } from '../../../../nls.js';
import { Scrollable, SmoothScrollingOperation, ScrollbarVisibility as ScrollbarVisibilityOption, type INewScrollPosition } from '../../../common/scrollable.js';
import { isReducedMotion } from '../animations/animations.js';
import type { IMouseWheelEvent } from '../../mouseEvent.js';
import type { ScrollableElementCreationOptions, ScrollableElementChangeOptions } from './scrollableElementOptions.js';
import { addDisposableListener, h } from '../../dom.js';
import { FastDomNode } from '../../fastDomNode.js';
import { GlobalPointerMoveMonitor } from '../../globalPointerMoveMonitor.js';
import { StandardWheelEvent } from '../../mouseEvent.js';
import { observeResize } from '../../observer.js';
import { AnimationFrameScheduler, disposableWindowTimeout, scheduleAtNextAnimationFrame } from '../../scheduler.js';
import { Emitter, type Event } from '../../../common/event.js';
import { Disposable, MutableDisposable, type IDisposable, toDisposable } from '../../../common/lifecycle.js';
import type { ScrollbarAxis, ScrollbarHost } from './abstractScrollbar.js';
import { HorizontalScrollbar } from './horizontalScrollbar.js';
import {
	clampScrollbarPosition,
	createScrollbarAxisMetrics,
	type ScrollbarAxisMetrics,
} from './scrollbarState.js';
import {
	DEFAULT_SCROLLBAR_SIZE,
	resolveScrollableElementOptions,
	type ScrollableElementUpdateOptions,
	type ResolvedScrollableElementOptions,
	type ScrollableElementOptions,
	type ScrollbarTrackInset,
	type ScrollbarVisibility,
} from './scrollableElementOptions.js';
import { VerticalScrollbar } from './verticalScrollbar.js';

export type {
	ScrollableElementOptions,
	ScrollbarTrackInset,
	ScrollbarVisibility,
	ScrollbarWheelOptions,
	ScrollDirection,
} from './scrollableElementOptions.js';
export type { ScrollbarAxis } from './abstractScrollbar.js';
export { DEFAULT_SCROLLBAR_SIZE } from './scrollableElementOptions.js';

let defaultScrollbarSize = DEFAULT_SCROLLBAR_SIZE;
const defaultScrollbarSizeChanged = new Emitter<number>();

/** Update implicit sizes, including existing containers; explicit component sizes are preserved. */
export function setGlobalDefaultScrollbarSize(size: number): void {
	if (!Number.isFinite(size) || size <= 0) throw new RangeError('Scrollbar size must be a positive finite number');
	if (size === defaultScrollbarSize) return;
	defaultScrollbarSize = size;
	defaultScrollbarSizeChanged.fire(size);
}

export interface ScrollPosition {
	readonly left: number;
	readonly top: number;
}

export interface ScrollableElementState extends ScrollPosition {
	readonly width: number;
	readonly height: number;
	readonly scrollWidth: number;
	readonly scrollHeight: number;
	readonly maximumLeft: number;
	readonly maximumTop: number;
}

export interface ScrollableScrollEvent {
	readonly previous: ScrollPosition;
	readonly current: ScrollableElementState;
}

const initialState: ScrollableElementState = {
	left: 0,
	top: 0,
	width: 0,
	height: 0,
	scrollWidth: 0,
	scrollHeight: 0,
	maximumLeft: 0,
	maximumTop: 0,
};
let nextScrollableId = 1;
const SCROLLBAR_HIDE_DELAY = 500;

/** Both axes stay visible while the pointer is over the content or its edge, or a thumb is held. */
class ScrollbarActivity extends Disposable implements ScrollbarHost {
	private hovered = false;
	private edgeHovered = false;
	private dragging = false;
	private readonly hideTimer = this._register(new MutableDisposable<IDisposable>());

	constructor(private readonly target: HTMLElement, private readonly update: () => void) {
		super();
	}

	listen(): void {
		this.hovered = this.target.matches(':hover');
		this._register(addDisposableListener(this.target, 'mouseenter', () => {
			this.hovered = true;
			this.updateInteraction();
		}));
		this._register(addDisposableListener(this.target, 'mouseleave', () => {
			this.hovered = false;
			this.updateInteraction();
		}));
	}

	onEdgeHover(hovered: boolean): void {
		this.edgeHovered = hovered;
		this.updateInteraction();
	}

	onDragStart(): void {
		this.dragging = true;
		this.updateInteraction();
	}

	onDragEnd(): void {
		this.dragging = false;
		this.updateInteraction();
	}

	private updateInteraction(): void {
		this.hideTimer.clear();
		this.update();
	}

	private get interacting(): boolean {
		return this.hovered || this.edgeHovered || this.dragging;
	}

	get visible(): boolean {
		return this.interacting || !!this.hideTimer.value;
	}

	onScroll(): void {
		if (this.interacting) return;
		const wasVisible = this.visible;
		this.hideTimer.value = disposableWindowTimeout(ownerWindow(this.target), () => this.updateInteraction(), SCROLLBAR_HIDE_DELAY);
		if (!wasVisible) this.update();
	}
}

/**
 * Themeable two-axis scroll container with managed wheel and pointer input.
 *
 * Content remains in a native scrolling viewport for keyboard, touch, focus
 * reveal, and accessibility behavior. The native bars are hidden and mirrored
 * by stable DOM tracks whose visibility and interaction are controlled here.
 */
export class ScrollableElement extends Disposable {
	readonly element: HTMLDivElement;
	readonly scrollableElement: HTMLDivElement;
	readonly contentElement: HTMLDivElement;
	readonly onDidScroll: Event<ScrollableScrollEvent>;
	private readonly horizontal: HorizontalScrollbar;
	private readonly vertical: VerticalScrollbar;
	private readonly corner: HTMLDivElement;
	private readonly cornerNode: FastDomNode<HTMLDivElement>;
	private options: ResolvedScrollableElementOptions;
	private explicitScrollbarSize: boolean;
	private readonly activity: ScrollbarActivity;
	private readonly onScrollOption: ((position: ScrollPosition) => void) | undefined;
	private readonly onDidScrollEmitter: Emitter<ScrollableScrollEvent>;
	private _state = initialState;
	private pendingReveal: Element | undefined;
	private readonly smoothScroll = this._register(new MutableDisposable<IDisposable>());
	private smoothScrolling: SmoothScrollingOperation | undefined;
	private readonly wheelClassifier = new MouseWheelClassifier();

	constructor(container: HTMLElement, options: ScrollableElementOptions = {}) {
		super();
		this.options = resolveScrollableElementOptions({ ...options, scrollbarSize: options.scrollbarSize ?? defaultScrollbarSize });
		this.explicitScrollbarSize = options.scrollbarSize !== undefined;
		this.onScrollOption = options.onScroll;
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'div');
		const viewport = h(ownerDocument, 'div');
		const content = h(ownerDocument, 'div');
		viewport.id = `ash-scrollable-${nextScrollableId++}`;
		this.activity = this._register(new ScrollbarActivity(element, () => this.updateVisibility()));
		const horizontal = this._register(new HorizontalScrollbar(element, {
			host: this.activity,
			viewport,
			nativeScrolling: options.handleMouseWheel === false,
			tabStop: options.scrollbarTabStop,
			trackClickBehavior: this.options.trackClickBehavior,
			getMetrics: () => this.axisInputMetrics('horizontal'),
			setPosition: (position) =>
				this.setAxisPosition('horizontal', position),
		}));
		const vertical = this._register(new VerticalScrollbar(element, {
			host: this.activity,
			viewport,
			nativeScrolling: options.handleMouseWheel === false,
			tabStop: options.scrollbarTabStop,
			trackClickBehavior: this.options.trackClickBehavior,
			getMetrics: () => this.axisInputMetrics('vertical'),
			setPosition: (position) =>
				this.setAxisPosition('vertical', position),
		}));
		const corner = h(ownerDocument, 'div');
		this.element = element;
		this.scrollableElement = viewport;
		this.contentElement = content;
		this.horizontal = horizontal;
		this.vertical = vertical;
		this.corner = corner;
		this.cornerNode = new FastDomNode(corner);
		this.onDidScrollEmitter = this._register(new Emitter<ScrollableScrollEvent>());
		this.onDidScroll = this.onDidScrollEmitter.event;

		element.className = 'ash-scrollable-element ash-scrollbar';
		element.dataset.scrollDirection = this.options.direction;
		element.tabIndex = options.tabIndex ?? 0;
		this.updateScrollbarDimensions();
		if (options.ariaLabel) {
			element.setAttribute('role', 'region');
			element.setAttribute('aria-label', options.ariaLabel);
		}
		viewport.className = 'ash-scrollbar-viewport';
		if (this.options.direction === 'horizontal') viewport.classList.add('ash-fade-horizontal');
		if (options.scrollbarTabStop === false) viewport.tabIndex = -1;
		content.className = 'ash-scrollbar-content';
		horizontal.setVisibility(scrollbarVisibility(this.options.horizontal));
		vertical.setVisibility(scrollbarVisibility(this.options.vertical));
		this.cornerNode.setClassName('ash-scrollbar-corner');
		viewport.append(content);
		element.append(
			viewport,
			horizontal.track,
			vertical.track,
			corner,
		);
		container.append(element);
		this.activity.listen();
		this.updateVisibility();

		this._register(toDisposable(() => {
			this.pendingReveal = undefined;
			element.remove();
		}));
		this._register(addDisposableListener(viewport, 'scroll', () =>
			this.handleNativeScroll(),
		));
		if (options.handleMouseWheel !== false) this.registerWheelTarget(viewport);
		this._register(addDisposableListener(element, 'keydown', (event: KeyboardEvent) =>
			this.handleContainerKeydown(event),
		));
		// Direct manipulation and focus navigation interrupt an outstanding wheel gesture.
		for (const type of ['pointerdown', 'keydown']) {
			this._register(addDisposableListener(element, type, () => this.smoothScroll.clear(), true));
		}
		this._register(addDisposableListener(ownerWindow(element), 'blur', () => this.smoothScroll.clear()));

		// Scroll listeners can resize the observed content while updating the viewport.
		const resizeLayout = this._register(new AnimationFrameScheduler(ownerWindow(element), () => this.layout()));
		this._register(observeResize([element, content], () => resizeLayout.schedule()));
		this._register(defaultScrollbarSizeChanged.event(size => {
			if (this.explicitScrollbarSize) return;
			this.options = { ...this.options, scrollbarSize: size };
			this.updateScrollbarDimensions();
			this.layout();
		}));
		this.layout();
	}

	get state(): ScrollableElementState {
		return this._state;
	}

	public updateOptions(options: ScrollableElementUpdateOptions): void {
		if (options.scrollbarSize !== undefined) this.explicitScrollbarSize = true;
		const direction = this.options.direction;
		const resolved = resolveScrollableElementOptions({
			...this.options,
			...options,
			trackInset: options.trackInset ? { ...this.options.trackInset, ...options.trackInset } : this.options.trackInset,
			direction: 'both',
		});
		// Axis ownership is fixed at creation; changing presentation must not enable another axis.
		this.options = {
			...resolved,
			direction,
			horizontal: direction === 'vertical' ? 'hidden' : resolved.horizontal,
			vertical: direction === 'horizontal' ? 'hidden' : resolved.vertical,
		};
		if (!this.options.mouseWheelSmoothScroll) this.smoothScroll.clear();
		this.updateScrollbarDimensions();
		this.horizontal.setVisibility(scrollbarVisibility(this.options.horizontal));
		this.vertical.setVisibility(scrollbarVisibility(this.options.vertical));
		this.layout();
	}

	private updateScrollbarDimensions(): void {
		this.element.style.setProperty('--ash-scrollbar-size', `${this.options.scrollbarSize}px`);
		// Reservation follows the configured axis, including while an auto track is faded or unnecessary.
		this.element.style.setProperty('--ash-scrollbar-vertical-size', `${this.options.vertical === 'hidden' ? 0 : this.options.scrollbarSize}px`);
	}

	setContent(content: Element): void {
		this.replaceChildren(content);
	}

	append(...children: readonly (Node | string)[]): void {
		this.contentElement.append(...children);
		this.layout();
	}

	replaceChildren(...children: readonly (Node | string)[]): void {
		this.contentElement.replaceChildren(...children);
		this.layout();
	}

	layout(): void {
		const width = Math.max(0, this.scrollableElement.clientWidth);
		const height = Math.max(0, this.scrollableElement.clientHeight);
		const scrollWidth = this.options.direction === 'vertical'
			? width
			: Math.max(width, this.scrollableElement.scrollWidth);
		const scrollHeight = this.options.direction === 'horizontal'
			? height
			: Math.max(height, this.scrollableElement.scrollHeight);
		const maximumLeft = Math.max(0, scrollWidth - width);
		// Both extents are rounded to CSS pixels. Preserve a reachable fractional
		// bottom instead of pulling the viewport up on the next resize or scroll.
		const nativeTop = this.scrollableElement.scrollTop;
		const roundedBottom = scrollHeight - height;
		const maximumTop = this.options.direction !== 'horizontal' && nativeTop > roundedBottom && nativeTop < roundedBottom + 1
			? nativeTop : roundedBottom;
		if (width !== this._state.width || height !== this._state.height || scrollWidth !== this._state.scrollWidth || scrollHeight !== this._state.scrollHeight) {
			this.smoothScroll.clear();
		}
		const left = clampScrollbarPosition(
			this.scrollableElement.scrollLeft,
			maximumLeft,
		);
		const top = clampScrollbarPosition(nativeTop, maximumTop);
		if (
			left !== this.scrollableElement.scrollLeft ||
			top !== nativeTop
		) {
			this.scrollableElement.scrollLeft = left;
			this.scrollableElement.scrollTop = top;
		}
		this.commitState({
			left,
			top,
			width,
			height,
			scrollWidth,
			scrollHeight,
			maximumLeft,
			maximumTop,
		});
		this.applyPendingReveal();
	}

	scrollTo(left: number, top: number): void {
		this.setScrollPosition(left, top);
	}

	scrollBy(deltaLeft: number, deltaTop: number): void {
		this.setScrollPosition(
			this._state.left + deltaLeft,
			this._state.top + deltaTop,
		);
	}

	/** Reveals a descendant at the nearest visible edge on the enabled axes. */
	reveal(element: Element): void {
		if (!this.contentElement.contains(element)) {
			throw new RangeError('ScrollableElement can only reveal its descendants');
		}
		this.pendingReveal = element;
		this.layout();
	}

	private applyPendingReveal(): void {
		const element = this.pendingReveal;
		if (!element) return;
		if (!this.contentElement.contains(element)) {
			this.pendingReveal = undefined;
			return;
		}
		if (
			(this.options.direction !== 'vertical' && this._state.width <= 0) ||
			(this.options.direction !== 'horizontal' && this._state.height <= 0)
		) return;
		this.pendingReveal = undefined;
		const viewportBounds = this.scrollableElement.getBoundingClientRect();
		const elementBounds = element.getBoundingClientRect();
		let left = this._state.left;
		let top = this._state.top;
		if (this.options.direction !== 'vertical') {
			const viewportLeft = viewportBounds.left;
			const viewportRight = viewportBounds.left + this._state.width -
				(this.vertical.rendered ? this.options.scrollbarSize : 0);
			if (elementBounds.left < viewportLeft) {
				left += elementBounds.left - viewportLeft;
			} else if (elementBounds.right > viewportRight) {
				left += elementBounds.right - viewportRight;
			}
		}
		if (this.options.direction !== 'horizontal') {
			const viewportTop = viewportBounds.top;
			const viewportBottom = viewportBounds.top + this._state.height -
				(this.horizontal.rendered ? this.options.scrollbarSize : 0);
			if (elementBounds.top < viewportTop) {
				top += elementBounds.top - viewportTop;
			} else if (elementBounds.bottom > viewportBottom) {
				top += elementBounds.bottom - viewportBottom;
			}
		}
		this.setScrollPosition(left, top);
	}

	private handleNativeScroll(): void {
		const previous = this._state;
		// Wheel, thumb and API scrolling already committed this position. Size
		// changes are measured by the resize observer independently of this event.
		if (this.scrollableElement.scrollLeft === previous.left && this.scrollableElement.scrollTop === previous.top) return;
		this.smoothScroll.clear();
		this.layout();
		if (
			previous.left === this._state.left &&
			previous.top === this._state.top
		) return;
		this.activity.onScroll();
	}

	/** Overlay controls outside the viewport can share its wheel handling. */
	protected registerWheelTarget(target: HTMLElement): void {
		this._register(addDisposableListener(target, 'wheel', event => this.handleWheel(event), { passive: false }));
	}

	private handleWheel(browserEvent: WheelEvent): void {
		const wheel = new StandardWheelEvent(browserEvent, {
			pageWidth: this._state.width,
			pageHeight: this._state.height,
		});
		if (this.options.mouseWheelSmoothScroll) {
			this.wheelClassifier.acceptStandardWheelEvent(wheel);
		}
		const smooth = this.options.mouseWheelSmoothScroll && this.wheelClassifier.isPhysicalMouseWheel() && !isReducedMotion(this.element);
		let deltaX = wheel.deltaX;
		let deltaY = wheel.deltaY;
		if (
			wheel.shiftKey &&
			this.options.wheel.shift === 'horizontal' &&
			deltaX === 0
		) {
			deltaX = deltaY;
			deltaY = 0;
		}
		if (this.options.direction === 'horizontal' && this.options.wheel.scrollYToX) {
			if (deltaX === 0) deltaX = deltaY;
			deltaY = 0;
		} else if (this.options.direction === 'vertical') {
			deltaX = 0;
		}
		if (
			this.options.wheel.axis === 'predominant' &&
			deltaX !== 0 &&
			deltaY !== 0
		) {
			if (Math.abs(deltaX) > Math.abs(deltaY)) deltaY = 0;
			else deltaX = 0;
		}
		if (this.options.direction === 'horizontal') deltaY = 0;
		const sensitivity = this.options.wheel.sensitivity * (
			wheel.altKey ? this.options.wheel.fastSensitivity : 1
		);
		const previous = smooth ? this.smoothScrolling?.to : undefined;
		const left = (previous?.scrollLeft ?? this._state.left) + deltaX * sensitivity;
		const top = (previous?.scrollTop ?? this._state.top) + deltaY * sensitivity;
		const changed = smooth ? this.setScrollPositionSmooth(left, top) : this.setScrollPosition(left, top);
		if (
			changed ||
			this.options.wheel.consume === 'always'
		) {
			wheel.stop();
		}
	}

	private handleContainerKeydown(event: KeyboardEvent): void {
		if (event.target !== this.element) return;
		const step = event.altKey ? 10 : 40;
		let left = this._state.left;
		let top = this._state.top;
		switch (event.key) {
			case 'ArrowLeft':
				if (this.options.direction === 'vertical') return;
				left -= step;
				break;
			case 'ArrowRight':
				if (this.options.direction === 'vertical') return;
				left += step;
				break;
			case 'ArrowUp':
				if (this.options.direction === 'horizontal') return;
				top -= step;
				break;
			case 'ArrowDown':
				if (this.options.direction === 'horizontal') return;
				top += step;
				break;
			case 'PageUp':
				if (this.options.direction === 'horizontal') {
					left -= this._state.width;
				} else {
					top -= this._state.height;
				}
				break;
			case 'PageDown':
				if (this.options.direction === 'horizontal') {
					left += this._state.width;
				} else {
					top += this._state.height;
				}
				break;
			case 'Home':
				if (this.options.direction === 'horizontal') left = 0;
				else top = 0;
				break;
			case 'End':
				if (this.options.direction === 'horizontal') {
					left = this._state.maximumLeft;
				} else {
					top = this._state.maximumTop;
				}
				break;
			default: return;
		}
		event.preventDefault();
		this.setScrollPosition(left, top);
	}

	private setAxisPosition(axis: ScrollbarAxis, position: number): boolean {
		return axis === 'horizontal'
			? this.setScrollPosition(position, this._state.top)
			: this.setScrollPosition(this._state.left, position);
	}

	private setScrollPosition(left: number, top: number): boolean {
		this.smoothScroll.clear();
		return this.applyScrollPosition(left, top);
	}

	private setScrollPositionSmooth(left: number, top: number): boolean {
		left = clampScrollbarPosition(left, this._state.maximumLeft);
		top = clampScrollbarPosition(top, this._state.maximumTop);
		const previous = this.smoothScrolling?.to;
		if (left === (previous?.scrollLeft ?? this._state.left) && top === (previous?.scrollTop ?? this._state.top)) return false;
		this.smoothScroll.clear();
		const dimensions = { width: this._state.width, height: this._state.height };
		const operation = SmoothScrollingOperation.start(
			{ ...dimensions, scrollLeft: this._state.left, scrollTop: this._state.top },
			{ ...dimensions, scrollLeft: left, scrollTop: top },
			125,
		);
		this.smoothScrolling = operation;
		this.smoothScroll.value = toDisposable(() => {
			operation.dispose();
			this.smoothScrolling = undefined;
		});
		const tick = (): void => {
			operation.animationFrameDisposable = null;
			if (isReducedMotion(this.element)) {
				this.smoothScroll.clear();
				return;
			}
			const update = operation.tick();
			this.applyScrollPosition(update.scrollLeft, update.scrollTop);
			// Scroll listeners may reveal a row or resize the content during this frame.
			if (this.smoothScrolling !== operation) return;
			if (update.isDone) this.smoothScroll.clear();
			else operation.animationFrameDisposable = scheduleAtNextAnimationFrame(ownerWindow(this.element), tick);
		};
		operation.animationFrameDisposable = scheduleAtNextAnimationFrame(ownerWindow(this.element), tick);
		return true;
	}

	private applyScrollPosition(left: number, top: number): boolean {
		left = clampScrollbarPosition(left, this._state.maximumLeft);
		top = clampScrollbarPosition(top, this._state.maximumTop);
		if (left === this._state.left && top === this._state.top) return false;
		this.scrollableElement.scrollLeft = left;
		this.scrollableElement.scrollTop = top;
		// Read the viewport's rounded position so its later scroll event acknowledges this frame.
		this.commitState({ ...this._state, left: this.scrollableElement.scrollLeft, top: this.scrollableElement.scrollTop });
		this.activity.onScroll();
		return true;
	}

	private commitState(next: ScrollableElementState): void {
		const previous = this._state;
		this._state = next;
		if (this.options.direction === 'horizontal') {
			// Extents are rounded to CSS pixels, even when the position is fractional.
			const left = Math.round(next.left);
			this.element.classList.toggle('can-scroll-left', left > 0);
			this.element.classList.toggle('can-scroll-right', left < next.maximumLeft);
		}
		this.render();
		if (previous.left === next.left && previous.top === next.top) return;
		const previousPosition = {
			left: previous.left,
			top: previous.top,
		};
		this.onDidScrollEmitter.fire({
			previous: previousPosition,
			current: next,
		});
		this.onScrollOption?.({ left: next.left, top: next.top });
	}

	private render(): void {
		const horizontalNeeded = this._state.maximumLeft > 0;
		const verticalNeeded = this._state.maximumTop > 0;
		const horizontalRendered = isRendered(
			this.options.horizontal,
			horizontalNeeded,
		);
		const verticalRendered = isRendered(
			this.options.vertical,
			verticalNeeded,
		);
		const horizontalTrack = this.axisTrackInsets('horizontal', verticalRendered);
		const verticalTrack = this.axisTrackInsets('vertical', horizontalRendered);
		this.element.classList.toggle('has-horizontal-scrollbar', horizontalRendered);
		this.horizontal.trackNode.setLeft(horizontalTrack.start);
		this.horizontal.trackNode.setRight(horizontalTrack.end);
		this.vertical.trackNode.setTop(verticalTrack.start);
		this.vertical.trackNode.setBottom(verticalTrack.end);
		const cornerHidden = !(horizontalRendered && verticalRendered);
		if (this.corner.hidden !== cornerHidden) this.corner.hidden = cornerHidden;
		this.horizontal.render(
			createScrollbarAxisMetrics(
				this._state.width,
				this._state.scrollWidth,
				this._state.left,
				horizontalTrack.size,
				this.options.minimumThumbSize,
			),
			horizontalRendered,
		);
		this.vertical.render(
			createScrollbarAxisMetrics(
				this._state.height,
				this._state.scrollHeight,
				this._state.top,
				verticalTrack.size,
				this.options.minimumThumbSize,
			),
			verticalRendered,
		);
	}

	private axisTrackInsets(axis: ScrollbarAxis, oppositeRendered: boolean): { readonly start: number; readonly end: number; readonly size: number; } {
		const viewportSize = axis === 'horizontal' ? this._state.width : this._state.height;
		const end = oppositeRendered ? this.options.scrollbarSize : 0;
		const rawStart = axis === 'horizontal' ? this.options.trackInset.left : this.options.trackInset.top;
		const start = Math.min(rawStart, Math.max(0, viewportSize - end));
		return { start, end, size: Math.max(0, viewportSize - start - end) };
	}

	private axisInputMetrics(axis: ScrollbarAxis): ScrollbarAxisMetrics {
		// A drag can grab the visible thumb before the viewport delivers its scroll event.
		this.handleNativeScroll();
		const oppositeRendered = axis === 'horizontal'
			? this.vertical.rendered
			: this.horizontal.rendered;
		const trackSize = this.axisTrackInsets(axis, oppositeRendered).size;
		return axis === 'horizontal'
			? createScrollbarAxisMetrics(
				this._state.width,
				this._state.scrollWidth,
				this._state.left,
				trackSize,
				this.options.minimumThumbSize,
			)
			: createScrollbarAxisMetrics(
				this._state.height,
				this._state.scrollHeight,
				this._state.top,
				trackSize,
				this.options.minimumThumbSize,
			);
	}

	private updateVisibility(): void {
		const visible = this.activity.visible;
		this.horizontal.setShouldBeVisible(visible);
		this.vertical.setShouldBeVisible(visible);
	}
}

function scrollbarVisibility(visibility: ScrollbarVisibility): ScrollbarVisibilityOption {
	switch (visibility) {
		case 'visible': return ScrollbarVisibilityOption.Visible;
		case 'hidden': return ScrollbarVisibilityOption.Hidden;
		case 'auto': return ScrollbarVisibilityOption.Auto;
	}
}

function isRendered(
	visibility: ScrollbarVisibility,
	needed: boolean,
): boolean {
	return visibility === 'visible' ||
		(visibility === 'auto' && needed);
}

function ownerWindow(element: HTMLElement): Window {
	const targetWindow = element.ownerDocument.defaultView;
	if (!targetWindow) throw new Error('ScrollableElement requires a browser window');
	return targetWindow;
}

/** Classifies discrete wheel ticks and continuous motion in one input stream. */
export class MouseWheelClassifier {
	private physicalMouseWheel = false;
	private wheelInput: {
		magnitude: number;
		horizontal: boolean;
		quantum: number;
		discreteCount: number;
		continuousTime: number;
	} | undefined;

	public isPhysicalMouseWheel(): boolean {
		return this.physicalMouseWheel;
	}

	public acceptStandardWheelEvent(event: IMouseWheelEvent): void {
		if (event.browserEvent.deltaMode !== 0) {
			this.wheelInput = undefined;
			this.physicalMouseWheel = true;
			return;
		}
		// Classify before sensitivity and axis mapping. Keep CSS pixels for
		// scrolling; only the device evidence uses conventional 40px steps.
		const magnitude = Math.max(Math.abs(event.deltaX), Math.abs(event.deltaY)) / 40;
		if (magnitude === 0) {
			this.physicalMouseWheel = true;
			return;
		}
		const horizontal = event.deltaX !== 0;
		const previous = this.wheelInput;
		const repeated = previous !== undefined && previous.horizontal === horizontal
			&& magnitude >= 1 && Math.abs(previous.magnitude - magnitude) < 0.00001;
		let quantum = previous?.quantum ?? 0;
		if (repeated) quantum = quantum > 0 ? Math.min(quantum, magnitude) : magnitude;
		const wholeStep = Math.abs(magnitude - Math.round(magnitude)) < 0.00001;
		const learnedStep = quantum > 0 && Math.abs(magnitude / quantum - Math.round(magnitude / quantum)) < 0.00001;
		const discreteCount = wholeStep || learnedStep ? (previous?.discreteCount ?? 0) + 1 : 0;
		const now = event.browserEvent.timeStamp;
		const continuousTime = previous?.continuousTime ?? -Infinity;
		const continuous = (event.deltaX !== 0 && event.deltaY !== 0) || discreteCount === 0
			|| (now - continuousTime <= 100 && discreteCount < 2 && !repeated);
		this.wheelInput = {
			magnitude,
			horizontal,
			quantum: continuous ? 0 : quantum,
			discreteCount,
			continuousTime: continuous ? now : continuousTime,
		};
		this.physicalMouseWheel = !continuous;
	}
}

export interface IOverviewRulerLayoutInfo {
	parent: HTMLElement;
	insertBefore: HTMLElement;
}

/** Scrollbar controls for content whose scroll state is owned by its caller. */
export class SmoothScrollableElement extends Disposable {
	private readonly domNode: HTMLDivElement;
	private readonly horizontal: HorizontalScrollbar;
	private readonly vertical: VerticalScrollbar;
	private horizontalMetrics = createScrollbarAxisMetrics(0, 0, 0, 0, 0);
	private verticalMetrics = createScrollbarAxisMetrics(0, 0, 0, 0, 0);
	private readonly activity: ScrollbarActivity;
	private readonly arrows: { button: HTMLButtonElement; axis: ScrollbarAxis; direction: number; }[] = [];
	private readonly arrowPress = this._register(new GlobalPointerMoveMonitor());
	private readonly arrowRepeat = this._register(new MutableDisposable<IDisposable>());
	private readonly inertia = this._register(new MutableDisposable<IDisposable>());
	private applyingInertia = false;
	private readonly wheelEvents = new WeakSet<WheelEvent>();
	private readonly wheelClassifier = new MouseWheelClassifier();
	private options: ScrollableElementCreationOptions;

	constructor(element: HTMLElement, options: ScrollableElementCreationOptions, private readonly scrollable: Scrollable) {
		super();
		this.options = { ...options };
		const root = h(element.ownerDocument, 'div');
		this.domNode = root;
		root.className = `ash-smooth-scrollable ${options.className ?? ''}`.trim();
		this._register(toDisposable(() => root.remove()));
		root.append(element);
		if (!element.id) element.id = `ash-scrollable-${nextScrollableId++}`;
		const owner = this;
		const eventTarget = options.listenOnDomNode ?? root;
		this.activity = this._register(new ScrollbarActivity(eventTarget, () => this.updateVisibility()));
		this.horizontal = this._register(new HorizontalScrollbar(root, {
			host: this.activity,
			viewport: element,
			get trackClickBehavior() { return owner.options.scrollByPage ? 'page' : 'jump'; },
			getMetrics: () => this.horizontalMetrics,
			setPosition: scrollLeft => scrollable.setScrollPositionNow({ scrollLeft }),
		}));
		this.vertical = this._register(new VerticalScrollbar(root, {
			host: this.activity,
			viewport: element,
			get trackClickBehavior() { return owner.options.scrollByPage ? 'page' : 'jump'; },
			getMetrics: () => this.verticalMetrics,
			setPosition: scrollTop => scrollable.setScrollPositionNow({ scrollTop }),
		}));
		const arrowDefinitions = [
			{ axis: 'horizontal', direction: -1, glyph: '◂', label: localize('scrollLeft', 'Scroll left') },
			{ axis: 'horizontal', direction: 1, glyph: '▸', label: localize('scrollRight', 'Scroll right') },
			{ axis: 'vertical', direction: -1, glyph: '▴', label: localize('scrollUp', 'Scroll up') },
			{ axis: 'vertical', direction: 1, glyph: '▾', label: localize('scrollDown', 'Scroll down') },
		] as const;
		for (const { axis, direction, glyph, label } of arrowDefinitions) {
			const button = h(element.ownerDocument, 'button');
			button.type = 'button';
			button.className = `ash-scrollbar-arrow ash-scrollbar-arrow-${axis}`;
			button.textContent = glyph;
			button.setAttribute('aria-label', label);
			button.setAttribute('aria-controls', element.id);
			button.hidden = true;
			root.append(button);
			this.arrows.push({ button, axis, direction });
			const activate = (): void => {
				this.inertia.clear();
				const position = scrollable.getCurrentScrollPosition();
				scrollable.setScrollPositionNow(axis === 'horizontal'
					? { scrollLeft: position.scrollLeft + direction * 40 }
					: { scrollTop: position.scrollTop + direction * 40 });
			};
			this._register(addDisposableListener(button, 'click', (event: MouseEvent) => {
				event.stopPropagation();
				if (event.detail === 0 && !button.disabled) {
					activate();
				}
			}));
			this._register(addDisposableListener(button, 'pointerdown', (event: PointerEvent) => {
				if (event.button !== 0 || button.disabled) {
					return;
				}
				event.preventDefault();
				event.stopPropagation();
				this.arrowPress.stopMonitoring(true);
				this.arrowPress.startMonitoring(button, event.pointerId, event.buttons, () => { },
					() => this.arrowRepeat.clear(), event.pointerType);
				const targetWindow = element.ownerDocument.defaultView!;
				const tick = (): void => {
					if (button.hidden || button.disabled) {
						this.arrowPress.stopMonitoring(true);
						return;
					}
					activate();
					if (this.arrowPress.isMonitoring()) { this.arrowRepeat.value = disposableWindowTimeout(targetWindow, tick, 50); }
				};
				activate();
				if (this.arrowPress.isMonitoring()) { this.arrowRepeat.value = disposableWindowTimeout(targetWindow, tick, 300); }
			}));
		}
		this.activity.listen();
		for (const type of ['pointerdown', 'keydown']) {
			this._register(addDisposableListener(eventTarget, type, () => this.inertia.clear(), true));
		}
		this._register(addDisposableListener(element.ownerDocument.defaultView!, 'blur', () => this.inertia.clear()));
		this._register(addDisposableListener(eventTarget, 'wheel', (event: WheelEvent) => {
			const dimensions = scrollable.getScrollDimensions();
			this.delegateScrollFromMouseWheelEvent(new StandardWheelEvent(event, { pageWidth: dimensions.width, pageHeight: dimensions.height }));
		}, { passive: false }));
		this._register(scrollable.onScroll(event => {
			if (!this.applyingInertia || event.widthChanged || event.heightChanged || event.scrollWidthChanged || event.scrollHeightChanged) {
				this.inertia.clear();
			}
			if (event.scrollLeftChanged || event.scrollTopChanged) {
				this.activity.onScroll();
			}
			if (!this.options.lazyRender) this.renderNow();
		}));
		this._register(defaultScrollbarSizeChanged.event(() => {
			if (this.options.horizontalScrollbarSize === undefined || this.options.verticalScrollbarSize === undefined) this.renderNow();
		}));
	}

	public getDomNode(): HTMLElement { return this.domNode; }

	public getOverviewRulerLayoutInfo(): IOverviewRulerLayoutInfo {
		return { parent: this.domNode, insertBefore: this.vertical.track };
	}

	public delegateVerticalScrollbarPointerDown(event: PointerEvent): void {
		this.vertical.delegatePointerDown(event);
	}

	public updateOptions(options: ScrollableElementChangeOptions): void {
		this.inertia.clear();
		this.arrowPress.stopMonitoring(true);
		this.options = { ...this.options, ...options };
		if (!this.options.lazyRender) this.renderNow();
	}

	public setScrollPosition(position: INewScrollPosition & { reuseAnimation?: boolean; }): void {
		this.inertia.clear();
		this.scrollable.setScrollPositionSmooth(position, position.reuseAnimation);
	}

	public delegateScrollFromMouseWheelEvent(event: IMouseWheelEvent): void {
		if (event.browserEvent.defaultPrevented || this.options.handleMouseWheel === false) return;
		if (this.wheelEvents.has(event.browserEvent)) {
			return;
		}
		this.wheelEvents.add(event.browserEvent);
		this.inertia.clear();
		this.wheelClassifier.acceptStandardWheelEvent(event);
		const continuous = !this.wheelClassifier.isPhysicalMouseWheel();
		let { deltaX, deltaY } = event;
		if (event.shiftKey && deltaX === 0) {
			deltaX = deltaY;
			deltaY = 0;
		}
		if (this.options.scrollPredominantAxis !== false) {
			if (Math.abs(deltaY) >= Math.abs(deltaX)) deltaX = 0;
			else deltaY = 0;
		}
		const speed = (this.options.mouseWheelScrollSensitivity ?? 1) * (event.altKey ? this.options.fastScrollSensitivity ?? 5 : 1);
		// Preserve both directions of subpixel input in integer scroll viewports.
		const distanceX = Math.sign(deltaX * speed) * Math.ceil(Math.abs(deltaX * speed));
		const distanceY = Math.sign(deltaY * speed) * Math.ceil(Math.abs(deltaY * speed));
		const previous = this.scrollable.getFutureScrollPosition();
		const dimensions = this.scrollable.getScrollDimensions();
		const scrollLeft = clampScrollbarPosition(previous.scrollLeft + distanceX, dimensions.scrollWidth - dimensions.width);
		const scrollTop = clampScrollbarPosition(previous.scrollTop + distanceY, dimensions.scrollHeight - dimensions.height);
		const changed = scrollLeft !== previous.scrollLeft || scrollTop !== previous.scrollTop;
		if (changed) {
			if (this.options.inertialScroll && continuous) {
				this.scrollable.setScrollPositionNow({ scrollLeft, scrollTop });
				this.continueInertia(deltaX * speed, deltaY * speed);
			} else if (continuous || this.options.mouseWheelSmoothScroll === false) {
				this.scrollable.setScrollPositionNow({ scrollLeft, scrollTop });
			} else {
				this.setScrollPosition({ scrollLeft, scrollTop, reuseAnimation: true });
			}
		}
		if (changed || this.options.alwaysConsumeMouseWheel) event.preventDefault();
	}

	private continueInertia(deltaX: number, deltaY: number): void {
		const targetWindow = this.domNode.ownerDocument.defaultView!;
		let previousTime = targetWindow.performance.now();
		const startTime = previousTime;
		const tick = (): void => {
			const now = targetWindow.performance.now();
			const elapsed = now - previousTime;
			previousTime = now;
			if (elapsed > 100 || now - startTime > 1200) {
				this.inertia.clear();
				return;
			}
			const decay = Math.exp(-elapsed / 160);
			const distance = 160 / 16 * (1 - decay);
			const before = this.scrollable.getCurrentScrollPosition();
			this.applyingInertia = true;
			try {
				this.scrollable.setScrollPositionNow({
					scrollLeft: before.scrollLeft + deltaX * distance,
					scrollTop: before.scrollTop + deltaY * distance,
				});
			} finally {
				this.applyingInertia = false;
			}
			const after = this.scrollable.getCurrentScrollPosition();
			deltaX = after.scrollLeft === before.scrollLeft ? 0 : deltaX * decay;
			deltaY = after.scrollTop === before.scrollTop ? 0 : deltaY * decay;
			if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 0.5) {
				this.inertia.clear();
				return;
			}
			this.inertia.value = scheduleAtNextAnimationFrame(targetWindow, tick);
		};
		this.inertia.value = scheduleAtNextAnimationFrame(targetWindow, tick);
	}

	public renderNow(): void {
		const { width, height, scrollWidth, scrollHeight } = this.scrollable.getScrollDimensions();
		const { scrollLeft, scrollTop } = this.scrollable.getCurrentScrollPosition();
		const horizontalSize = this.options.horizontalScrollbarSize ?? defaultScrollbarSize;
		const verticalSize = this.options.verticalScrollbarSize ?? defaultScrollbarSize;
		const horizontalRendered = horizontalSize > 0 && this.isRendered(this.options.horizontal, scrollWidth > width);
		const verticalRendered = verticalSize > 0 && this.isRendered(this.options.vertical, scrollHeight > height);
		this.horizontal.trackNode.setHeight(horizontalSize);
		this.vertical.trackNode.setWidth(verticalSize);
		this.horizontal.track.style.setProperty('--ash-scrollbar-size', `${horizontalSize}px`);
		this.vertical.track.style.setProperty('--ash-scrollbar-size', `${verticalSize}px`);
		const horizontalLength = Math.max(0, width - (verticalRendered ? verticalSize : 0));
		const verticalLength = Math.max(0, height - (horizontalRendered ? horizontalSize : 0));
		const horizontalArrow = this.options.horizontalHasArrows ? Math.min(this.options.arrowSize ?? 11, horizontalLength / 2) : 0;
		const verticalArrow = this.options.verticalHasArrows ? Math.min(this.options.arrowSize ?? 11, verticalLength / 2) : 0;
		this.horizontal.trackNode.setLeft(horizontalArrow);
		this.horizontal.trackNode.setRight((verticalRendered ? verticalSize : 0) + horizontalArrow);
		this.vertical.trackNode.setTop(verticalArrow);
		this.vertical.trackNode.setBottom((horizontalRendered ? horizontalSize : 0) + verticalArrow);
		this.horizontal.track.style.setProperty('--ash-scrollbar-slider-size', `${Math.min(horizontalSize, this.options.horizontalSliderSize ?? horizontalSize)}px`);
		this.vertical.track.style.setProperty('--ash-scrollbar-slider-size', `${Math.min(verticalSize, this.options.verticalSliderSize ?? verticalSize)}px`);
		// The caller projects content scrolling; controls stay in this fixed host.
		this.horizontalMetrics = createScrollbarAxisMetrics(width, scrollWidth, scrollLeft, horizontalLength - 2 * horizontalArrow, 20);
		this.verticalMetrics = createScrollbarAxisMetrics(height, scrollHeight, scrollTop, verticalLength - 2 * verticalArrow, 20);
		this.horizontal.render(this.horizontalMetrics, horizontalRendered);
		this.vertical.render(this.verticalMetrics, verticalRendered);
		for (const { button, axis, direction } of this.arrows) {
			const horizontal = axis === 'horizontal';
			const size = horizontal ? horizontalArrow : verticalArrow;
			const metrics = horizontal ? this.horizontalMetrics : this.verticalMetrics;
			const hidden = size === 0 || !(horizontal ? horizontalRendered : verticalRendered);
			const disabled = direction < 0 ? metrics.position <= 0 : metrics.position >= metrics.maximumPosition;
			if (button.hidden !== hidden) button.hidden = hidden;
			if (button.disabled !== disabled) button.disabled = disabled;
			if (hidden) continue;
			button.style.width = `${horizontal ? size : verticalSize}px`;
			button.style.height = `${horizontal ? horizontalSize : size}px`;
			const length = horizontal ? horizontalLength : verticalLength;
			const offset = direction < 0 ? 0 : length - size;
			button.style.left = `${horizontal ? offset : width - verticalSize}px`;
			button.style.top = `${horizontal ? height - horizontalSize : offset}px`;
		}
		this.updateVisibility();
	}

	private isRendered(visibility: ScrollbarVisibilityOption | undefined, needed: boolean): boolean {
		return visibility === ScrollbarVisibilityOption.Visible || (visibility !== ScrollbarVisibilityOption.Hidden && needed);
	}

	private updateVisibility(): void {
		const reveal = this.activity.visible;
		this.horizontal.setVisibility(this.options.horizontal ?? ScrollbarVisibilityOption.Auto);
		this.vertical.setVisibility(this.options.vertical ?? ScrollbarVisibilityOption.Auto);
		this.horizontal.setShouldBeVisible(reveal);
		this.vertical.setShouldBeVisible(reveal);
		for (const { button, axis } of this.arrows) {
			const visibility = axis === 'horizontal' ? this.horizontal.track.dataset.visibility : this.vertical.track.dataset.visibility;
			if (button.dataset.visibility !== visibility) button.dataset.visibility = visibility;
		}
	}
}
