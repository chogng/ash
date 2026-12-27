import { addDisposableListener, h } from '../../dom.js';
import { FastDomNode } from '../../fastDomNode.js';
import { GlobalPointerMoveMonitor } from '../../globalPointerMoveMonitor.js';
import { StandardPointerEvent } from '../../mouseEvent.js';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import type { ScrollbarAxisMetrics } from './scrollbarState.js';
import { ScrollbarVisibility } from '../../../common/scrollable.js';
import { ScrollbarVisibilityController } from './scrollbarVisibilityController.js';

export type ScrollbarAxis = 'horizontal' | 'vertical';

export interface ScrollbarHost {
	onEdgeHover(hovered: boolean): void;
	onDragStart(): void;
	onDragEnd(): void;
}

export interface AbstractScrollbarOptions {
	readonly host: ScrollbarHost;
	readonly viewport: HTMLElement;
	readonly nativeScrolling?: boolean;
	readonly tabStop?: boolean;
	readonly trackClickBehavior: 'jump' | 'page';
	readonly getMetrics: () => ScrollbarAxisMetrics;
	readonly setPosition: (position: number) => void;
}

/** Owns the DOM and direct input behavior for one scrollbar axis. */
export abstract class AbstractScrollbar extends Disposable {
	readonly track: HTMLDivElement;
	readonly thumb: HTMLDivElement;
	public readonly trackNode: FastDomNode<HTMLDivElement>;
	private readonly thumbNode: FastDomNode<HTMLDivElement>;
	private readonly scrollEffect: KeyframeEffect | undefined;
	private thumbTravel = -1;
	protected readonly options: AbstractScrollbarOptions;
	private readonly getMetrics: () => ScrollbarAxisMetrics;
	private readonly setPosition: (position: number) => void;
	private readonly drag = this._register(new GlobalPointerMoveMonitor());
	private readonly visibility = this._register(new ScrollbarVisibilityController(ScrollbarVisibility.Auto, 'ash-scrollbar-visible', 'ash-scrollbar-invisible'));

	protected constructor(
		container: HTMLElement,
		private readonly axis: ScrollbarAxis,
		options: AbstractScrollbarOptions,
	) {
		super();
		this.options = options;
		this.getMetrics = options.getMetrics;
		this.setPosition = options.setPosition;
		const track = h(container.ownerDocument, 'div');
		const thumb = h(container.ownerDocument, 'div');
		this.track = track;
		this.thumb = thumb;
		this.trackNode = new FastDomNode(track);
		this.thumbNode = new FastDomNode(thumb);
		this._register(toDisposable(() => track.remove()));

		this.trackNode.setClassName(
			`ash-scrollbar-track ash-scrollbar-track-${axis}`,
		);
		this.visibility.setDomNode(this.trackNode);
		track.setAttribute('role', 'scrollbar');
		track.setAttribute('aria-label', `${capitalize(axis)} scrollbar`);
		track.setAttribute('aria-orientation', axis);
		track.setAttribute('aria-controls', options.viewport.id);
		track.setAttribute('aria-valuemin', '0');
		this.thumbNode.setClassName('ash-scrollbar-thumb');
		track.append(thumb);
		container.append(track);

		if (options.nativeScrolling && typeof ScrollTimeline === 'function') {
			// Native scrolling can advance on the compositor while the renderer is busy.
			// Bind the thumb to that same offset, including between DOM scroll events.
			const timeline = new ScrollTimeline({ source: options.viewport, axis: axis === 'vertical' ? 'y' : 'x' });
			this.scrollEffect = new KeyframeEffect(thumb, null, { fill: 'both' });
			const animation = new Animation(this.scrollEffect, timeline);
			animation.play();
			this._register(toDisposable(() => animation.cancel()));
		}

		this._register(addDisposableListener(
			track,
			'pointerdown',
			(event: PointerEvent) => {
				this.delegatePointerDown(event);
			},
		));
		this._register(addDisposableListener(
			track,
			'keydown',
			(event: KeyboardEvent) => this.handleKeydown(event),
		));
	}

	public canDelegatePointerDown(): boolean {
		return !this.isDisposed && this.rendered && !this.track.classList.contains('disabled');
	}

	public delegatePointerDown(event: PointerEvent): void {
		if (!this.canDelegatePointerDown()) return;
		if (event.target === this.thumb) this.beginThumbDrag(event);
		else this.handleTrackPointerDown(event);
	}

	get rendered(): boolean {
		return !this.track.hidden;
	}

	public setVisibility(visibility: ScrollbarVisibility): void {
		this.visibility.setVisibility(visibility);
	}

	public setShouldBeVisible(visible: boolean): void {
		this.visibility.setShouldBeVisible(visible);
	}

	private applyThumbMetrics(metrics: ScrollbarAxisMetrics): void {
		const vertical = this.axis === 'vertical';
		if (vertical) {
			this.thumbNode.setHeight(metrics.thumbSize);
		} else {
			this.thumbNode.setWidth(metrics.thumbSize);
		}
		if (!this.scrollEffect) {
			this.thumbNode.setTransform(vertical
				? `translate3d(0, ${metrics.thumbPosition}px, 0)`
				: `translate3d(${metrics.thumbPosition}px, 0, 0)`);
			return;
		}
		const travel = metrics.trackSize - metrics.thumbSize;
		if (travel !== this.thumbTravel) {
			this.thumbTravel = travel;
			const translate = vertical ? 'translateY' : 'translateX';
			this.scrollEffect.setKeyframes({ transform: [`${translate}(0px)`, `${translate}(${travel}px)`] });
		}
	}

	protected abstract pointerCoordinate(
		event: Pick<PointerEvent, 'clientX' | 'clientY'>,
	): number;

	protected abstract trackPointerCoordinate(
		event: Pick<PointerEvent, 'clientX' | 'clientY'>,
		bounds: DOMRect,
	): number;

	protected abstract keyboardDelta(
		key: string,
		step: number,
	): number | undefined;

	render(metrics: ScrollbarAxisMetrics, rendered: boolean): void {
		this.visibility.setIsNeeded(rendered);
		const tabIndex = rendered && metrics.maximumPosition > 0 && this.options.tabStop !== false ? 0 : -1;
		if (this.track.tabIndex !== tabIndex) this.track.tabIndex = tabIndex;
		this.updateAriaAttribute(
			'aria-valuemax',
			String(Math.round(metrics.maximumPosition)),
		);
		this.updateAriaAttribute(
			'aria-valuenow',
			String(Math.round(metrics.position)),
		);
		this.updateAriaAttribute(
			'aria-disabled',
			String(metrics.maximumPosition === 0),
		);
		this.trackNode.toggleClassName('disabled', metrics.maximumPosition === 0);
		this.applyThumbMetrics(metrics);
	}

	private updateAriaAttribute(name: string, value: string): void {
		if (this.track.getAttribute(name) !== value) this.track.setAttribute(name, value);
	}

	private handleKeydown(event: KeyboardEvent): void {
		const metrics = this.getMetrics();
		const step = event.altKey ? 10 : 40;
		const delta = this.keyboardDelta(event.key, step);
		let next = metrics.position;
		if (delta !== undefined) {
			next += delta;
		} else {
			switch (event.key) {
				case 'PageUp':
					next = metrics.position - metrics.viewportSize;
					break;
				case 'PageDown':
					next = metrics.position + metrics.viewportSize;
					break;
				case 'Home':
					next = 0;
					break;
				case 'End':
					next = metrics.maximumPosition;
					break;
				default:
					return;
			}
		}
		event.preventDefault();
		event.stopPropagation();
		this.setPosition(next);
	}

	private beginThumbDrag(browserEvent: PointerEvent): void {
		const event = new StandardPointerEvent(browserEvent);
		if (!event.leftButton) return;
		event.stop();
		const startCoordinate = this.pointerCoordinate(event);
		const startMetrics = this.getMetrics();
		const thumbTravel = startMetrics.trackSize - startMetrics.thumbSize;
		if (thumbTravel <= 0 || startMetrics.maximumPosition <= 0) return;
		this.trackNode.toggleClassName('active', true);
		this.options.host.onDragStart();
		this.drag.startMonitoring(this.track, browserEvent.pointerId, browserEvent.buttons, nextBrowserEvent => {
			const next = new StandardPointerEvent(nextBrowserEvent);
			const pointerDelta =
				this.pointerCoordinate(next) - startCoordinate;
			this.setPosition(
				startMetrics.position +
				pointerDelta * startMetrics.maximumPosition / thumbTravel,
			);
		}, () => {
			this.trackNode.toggleClassName('active', false);
			this.options.host.onDragEnd();
		}, browserEvent.pointerType);
	}

	private handleTrackPointerDown(browserEvent: PointerEvent): void {
		const event = new StandardPointerEvent(browserEvent);
		if (!event.leftButton) return;
		event.stop();
		const bounds = this.track.getBoundingClientRect();
		const coordinate = this.trackPointerCoordinate(event, bounds);
		const metrics = this.getMetrics();
		let next: number;
		if (this.options.trackClickBehavior === 'page') {
			next = coordinate < metrics.thumbPosition
				? metrics.position - metrics.viewportSize
				: metrics.position + metrics.viewportSize;
		} else {
			const targetThumbPosition = coordinate - metrics.thumbSize / 2;
			const thumbTravel = metrics.trackSize - metrics.thumbSize;
			next = thumbTravel <= 0
				? 0
				: targetThumbPosition *
				metrics.maximumPosition /
				thumbTravel;
		}
		this.setPosition(next);
	}
}

function capitalize(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1);
}
