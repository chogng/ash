import './sash.css';
import { addDisposableListener, getWindow, h } from '../../dom.js';
import { ManagedStyleSheet } from '../../domStylesheets.js';
import { disposableWindowTimeout, scheduleAtNextAnimationFrame } from '../../scheduler.js';
import { type IDisposable, MutableDisposable, Disposable, DisposableStore, toDisposable } from '../../../common/lifecycle.js';
import { isFiniteNumber } from '../../../common/numbers.js';

export enum Orientation {
	VERTICAL,
	HORIZONTAL,
}

/** Separators surrounding a view, in physical screen directions. Borrowed from its Grid. */
export interface IBoundarySashes {
	readonly top?: Sash;
	readonly right?: Sash;
	readonly bottom?: Sash;
	readonly left?: Sash;
}

/** The directions in which a Sash can currently resize its owner. */
export enum SashState {
	Disabled,
	AtMinimum,
	AtMaximum,
	Enabled,
}

/**
 * An opt-in placement treatment for a Sash hosted between inset surfaces.
 *
 * The Sash continues to use its configured drag target and hover feedback,
 * while its own cross-axis footprint expands to the full visual gap. Its
 * long-axis endpoints are clipped by half the gap, preventing perpendicular
 * Sashes from competing for pointer events at grid intersections.
 */
export interface InsetSashPresentation {
	readonly type: 'inset';
	readonly gap: number;
}

export type SashPresentation = InsetSashPresentation | undefined;

/** Selects feedback for existing and future Sashes without changing placement or input geometry. */
export function bindSashFeedbackPresentation(container: HTMLElement, presentation: 'handle'): IDisposable {
	const scopeClass = `ash-sash-${presentation}-scope`;
	container.classList.add(scopeClass);
	return toDisposable(() => container.classList.remove(scopeClass));
}

/** Visual and interaction settings applied to every Sash below one element. */
export interface SashSettings {
	readonly dragAreaSize: number;
	readonly hoverFeedbackSize: number;
	readonly hoverDelay: number;
}

export interface ISashEvent {
	readonly startX: number;
	readonly currentX: number;
	readonly startY: number;
	readonly currentY: number;
	/** Ash extension: keyboard steps use the same coordinate contract as pointer movement. */
	readonly input: 'pointer' | 'keyboard';
	readonly altKey: boolean;
}

export interface IVerticalSashLayoutProvider {
	getVerticalSashLeft(sash: Sash): number;
	getVerticalSashTop?(sash: Sash): number;
	getVerticalSashHeight?(sash: Sash): number;
}

export interface IHorizontalSashLayoutProvider {
	getHorizontalSashTop(sash: Sash): number;
	getHorizontalSashLeft?(sash: Sash): number;
	getHorizontalSashWidth?(sash: Sash): number;
}

export interface ISashOptions {
	readonly orientation: Orientation;
	readonly presentation?: SashPresentation;
}

const SashDragAreaSizeProperty = '--ash-sash-dragAreaSize';
const SashHoverFeedbackSizeProperty = '--ash-sash-hoverFeedbackSize';
const SashHoverDelayProperty = '--ash-sash-hover-delay';
const DefaultSashHoverDelay = 300;
let nextSashSettingsBindingId = 1;

/**
 * Projects Sash settings onto one DOM subtree and restores prior values when
 * disposed.
 */
export class SashSettingsBinding extends Disposable {
	private readonly scopeClass: string;
	private readonly styleSheet: ManagedStyleSheet;

	constructor(container: HTMLElement) {
		super();
		this.scopeClass =
			`ash-sash-settings-${nextSashSettingsBindingId++}`;
		container.classList.add(this.scopeClass);
		this._register(toDisposable(() => container.classList.remove(this.scopeClass)));
		this.styleSheet = this._register(new ManagedStyleSheet(
			container.ownerDocument,
		));
	}

	update(settings: SashSettings): void {
		assertPositiveFinite(settings.dragAreaSize, 'drag area size');
		assertPositiveFinite(settings.hoverFeedbackSize, 'hover feedback size');
		assertNonNegativeFinite(settings.hoverDelay, 'hover delay');
		this.styleSheet.setText(`
      .${this.scopeClass} .ash-sash {
        ${SashDragAreaSizeProperty}: ${settings.dragAreaSize}px;
        ${SashHoverFeedbackSizeProperty}: ${settings.hoverFeedbackSize}px;
        ${SashHoverDelayProperty}: ${settings.hoverDelay}ms;
      }
    `);
	}
}

/** A draggable and keyboard-operable separator owned by a layout control. */
export class Sash extends Disposable {
	readonly element: HTMLDivElement;
	private _state = SashState.Enabled;
	private readonly startListeners = new Set<(event: ISashEvent) => void>();
	private readonly changeListeners = new Set<(event: ISashEvent) => void>();
	private readonly resetListeners = new Set<() => void>();
	private readonly endListeners = new Set<() => void>();
	private readonly stateListeners = new Set<(state: SashState) => void>();
	private readonly dragListeners: DisposableStore;
	private readonly hoverTimer: MutableDisposable<IDisposable>;
	private readonly orthogonalStartListener: MutableDisposable<IDisposable>;
	private readonly orthogonalEndListener: MutableDisposable<IDisposable>;
	private readonly orthogonalStartResources: DisposableStore;
	private readonly orthogonalEndResources: DisposableStore;
	private _orthogonalStartSash: Sash | undefined;
	private _orthogonalEndSash: Sash | undefined;
	private _linkedSash: Sash | undefined;
	private _presentation: SashPresentation;
	private feedbackOffset = 0;
	readonly orientation: Orientation;
	/** Coalesce pointer samples for boundaries that relayout a large view on every move. */
	coalescePointerMoves = false;

	constructor(
		container: HTMLElement,
		private readonly layoutProvider: IVerticalSashLayoutProvider | IHorizontalSashLayoutProvider,
		options: ISashOptions,
	) {
		super();
		const { orientation } = options;
		this.orientation = orientation;
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'div');
		this.element = element;
		this._register(toDisposable(() => element.remove()));
		element.className = `ash-sash ash-sash-${orientation === Orientation.VERTICAL ? 'vertical' : 'horizontal'}`;
		this._presentation = undefined;
		this.presentation = options.presentation;
		element.setAttribute('role', 'separator');
		element.setAttribute('aria-orientation', orientation === Orientation.VERTICAL ? 'vertical' : 'horizontal');
		element.setAttribute('aria-disabled', 'false');
		element.tabIndex = 0;
		container.append(element);
		this.dragListeners = this._register(new DisposableStore());
		this.hoverTimer = this._register(new MutableDisposable<IDisposable>());
		this.orthogonalStartListener = this._register(new MutableDisposable<IDisposable>());
		this.orthogonalEndListener = this._register(new MutableDisposable<IDisposable>());
		this.orthogonalStartResources = this._register(new DisposableStore());
		this.orthogonalEndResources = this._register(new DisposableStore());
		this._register(toDisposable(() => {
			const linkedSash = this._linkedSash;
			this._linkedSash = undefined;
			if (linkedSash?.linkedSash === this) linkedSash.linkedSash = undefined;
			this.startListeners.clear();
			this.changeListeners.clear();
			this.resetListeners.clear();
			this.endListeners.clear();
			this.stateListeners.clear();
		}));
		this._register(addDisposableListener(element, 'pointerdown', (event: PointerEvent) =>
			this.beginDrag(event),
		));
		this._register(addDisposableListener(element, 'keydown', (event: KeyboardEvent) =>
			this.handleKeydown(event),
		));
		this._register(addDisposableListener(element, 'pointerenter', () =>
			this.beginHover(),
		));
		this._register(addDisposableListener(element, 'pointerleave', () =>
			this.endHover(),
		));
		this._register(addDisposableListener(element, 'dblclick', () => this.reset()));
	}

	layout(): void {
		if (this.orientation === Orientation.VERTICAL) {
			const provider = this.layoutProvider as IVerticalSashLayoutProvider;
			this.element.style.left = `${provider.getVerticalSashLeft(this)}px`;
			if (provider.getVerticalSashTop) this.element.style.top = `${provider.getVerticalSashTop(this)}px`;
			if (provider.getVerticalSashHeight) this.element.style.height = `${provider.getVerticalSashHeight(this)}px`;
		} else {
			const provider = this.layoutProvider as IHorizontalSashLayoutProvider;
			this.element.style.top = `${provider.getHorizontalSashTop(this)}px`;
			if (provider.getHorizontalSashLeft) this.element.style.left = `${provider.getHorizontalSashLeft(this)}px`;
			if (provider.getHorizontalSashWidth) this.element.style.width = `${provider.getHorizontalSashWidth(this)}px`;
		}
	}

	/** Moves the feedback center along the separator without changing its input geometry. */
	setFeedbackOffset(offset: number): void {
		if (offset === this.feedbackOffset) return;
		this.feedbackOffset = offset;
		this.element.style.setProperty('--ash-sash-feedback-center-offset', `${offset}px`);
	}

	onDidStart(listener: (event: ISashEvent) => void): IDisposable {
		this.startListeners.add(listener);
		return toDisposable(() => this.startListeners.delete(listener));
	}

	onDidChange(listener: (event: ISashEvent) => void): IDisposable {
		this.changeListeners.add(listener);
		return toDisposable(() => this.changeListeners.delete(listener));
	}

	onDidReset(listener: () => void): IDisposable {
		this.resetListeners.add(listener);
		return toDisposable(() => this.resetListeners.delete(listener));
	}

	onDidEnd(listener: () => void): IDisposable {
		this.endListeners.add(listener);
		return toDisposable(() => this.endListeners.delete(listener));
	}

	onDidChangeState(listener: (state: SashState) => void): IDisposable {
		this.stateListeners.add(listener);
		return toDisposable(() => this.stateListeners.delete(listener));
	}

	get state(): SashState {
		return this._state;
	}

	get presentation(): SashPresentation {
		return this._presentation;
	}

	set presentation(presentation: SashPresentation) {
		if (sameSashPresentation(this._presentation, presentation)) return;
		if (presentation?.type === 'inset') assertPositiveFinite(presentation.gap, 'inset gap');
		this._presentation = presentation;
		this.element.classList.toggle('ash-sash-inset', presentation?.type === 'inset');
		if (presentation?.type === 'inset') {
			this.element.style.setProperty('--ash-sash-inset-gap', `${presentation.gap}px`);
		} else {
			this.element.style.removeProperty('--ash-sash-inset-gap');
		}
	}

	set state(state: SashState) {
		if (this._state === state) return;
		this._state = state;
		const disabled = state === SashState.Disabled;
		this.element.classList.toggle('ash-sash-disabled', disabled);
		this.element.classList.toggle('ash-sash-minimum', state === SashState.AtMinimum);
		this.element.classList.toggle('ash-sash-maximum', state === SashState.AtMaximum);
		this.element.setAttribute('aria-disabled', String(disabled));
		this.element.tabIndex = disabled ? -1 : 0;
		if (disabled) this.clearSashHoverState();
		this.updateOrthogonalHandle('start');
		this.updateOrthogonalHandle('end');
		for (const listener of this.stateListeners) listener(state);
	}

	get orthogonalStartSash(): Sash | undefined {
		return this._orthogonalStartSash;
	}

	set orthogonalStartSash(sash: Sash | undefined) {
		this.setOrthogonalSash('start', sash);
	}

	get orthogonalEndSash(): Sash | undefined {
		return this._orthogonalEndSash;
	}

	set orthogonalEndSash(sash: Sash | undefined) {
		this.setOrthogonalSash('end', sash);
	}

	/** A same-orientation Sash which receives this Sash's interactions. */
	get linkedSash(): Sash | undefined {
		return this._linkedSash;
	}

	set linkedSash(sash: Sash | undefined) {
		if (sash === this) throw new TypeError('A Sash cannot link to itself');
		if (sash && sash.orientation !== this.orientation) {
			throw new TypeError('Linked Sashes must use the same orientation');
		}
		this._linkedSash = sash;
	}

	clearSashHoverState(): void {
		this.hoverTimer.clear();
		this.element.classList.remove('ash-sash-hover');
	}

	private beginDrag(event: PointerEvent, fromLinkedSash = false): void {
		if (event.button !== 0 || this._state === SashState.Disabled) return;
		event.preventDefault();
		this.endHover(fromLinkedSash);
		this.element.classList.add('ash-sash-active');
		this.dragListeners.clear();
		for (const listener of this.startListeners) listener({
			startX: event.clientX, currentX: event.clientX,
			startY: event.clientY, currentY: event.clientY,
			input: 'pointer', altKey: event.altKey,
		});
		if (
			!fromLinkedSash &&
			typeof event.pointerId === 'number' &&
			typeof this.element.setPointerCapture === 'function'
		) {
			this.element.setPointerCapture(event.pointerId);
		}
		const move = (next: PointerEvent) => {
			const dragEvent: ISashEvent = {
				startX: event.clientX, currentX: next.clientX,
				startY: event.clientY, currentY: next.clientY,
				input: 'pointer',
				altKey: next.altKey,
			};
			for (const listener of this.changeListeners) listener(dragEvent);
		};
		const targetWindow = getWindow(this.element);
		const coalesce = this.coalescePointerMoves && !fromLinkedSash && !this._linkedSash;
		const frame = this.dragListeners.add(new MutableDisposable<IDisposable>());
		let pending: PointerEvent | undefined;
		let altKey = event.altKey;
		const flush = () => {
			frame.clear();
			const last = pending;
			pending = undefined;
			if (last) move(last);
		};
		const queueMove = (next: PointerEvent) => {
			// SplitView takes a new resize snapshot at each modifier transition.
			if (next.altKey !== altKey) {
				flush();
				altKey = next.altKey;
				move(next);
				return;
			}
			pending = next;
			if (!frame.value) frame.value = scheduleAtNextAnimationFrame(targetWindow, flush);
		};
		const stop = () => {
			// Commit the last sample even if the pointer was released before the next frame.
			flush();
			this.dragListeners.clear();
			this.element.classList.remove('ash-sash-active');
			if (
				!fromLinkedSash &&
				typeof event.pointerId === 'number' &&
				typeof this.element.hasPointerCapture === 'function' &&
				this.element.hasPointerCapture(event.pointerId)
			) {
				this.element.releasePointerCapture(event.pointerId);
			}
			this.fire(this.endListeners);
		};
		this.dragListeners.add(addDisposableListener(
			targetWindow,
			'pointermove',
			coalesce ? queueMove : move,
		));
		this.dragListeners.add(addDisposableListener(
			targetWindow,
			'pointerup',
			stop,
			{ once: true },
		));
		this.dragListeners.add(addDisposableListener(
			targetWindow,
			'pointercancel',
			stop,
			{ once: true },
		));
		this.dragListeners.add(addDisposableListener(
			targetWindow,
			'blur',
			stop,
			{ once: true },
		));
		if (!fromLinkedSash) this._linkedSash?.beginDrag(event, true);
	}

	private beginHover(fromLinkedSash = false): void {
		if (this._state === SashState.Disabled) return;
		if (!fromLinkedSash) this._linkedSash?.beginHover(true);
		this.hoverTimer.clear();
		const delay = sashHoverDelay(this.element);
		if (delay === 0) {
			this.element.classList.add('ash-sash-hover');
			return;
		}
		const targetWindow = getWindow(this.element);
		this.hoverTimer.value = disposableWindowTimeout(targetWindow, () => {
			this.element.classList.add('ash-sash-hover');
		}, delay);
	}

	private endHover(fromLinkedSash = false): void {
		this.hoverTimer.clear();
		this.element.classList.remove('ash-sash-hover');
		if (!fromLinkedSash) this._linkedSash?.endHover(true);
	}

	private handleKeydown(event: KeyboardEvent, fromLinkedSash = false): void {
		if (this._state === SashState.Disabled) return;
		const delta = this.keyboardDelta(event);
		if (delta === undefined) return;
		event.preventDefault();
		for (const listener of this.startListeners) listener({
			startX: 0, currentX: 0, startY: 0, currentY: 0, input: 'keyboard', altKey: false,
		});
		for (const listener of this.changeListeners) {
			listener({
				startX: 0, startY: 0,
				currentX: this.orientation === Orientation.VERTICAL ? delta : 0,
				currentY: this.orientation === Orientation.HORIZONTAL ? delta : 0,
				input: 'keyboard', altKey: false,
			});
		}
		this.fire(this.endListeners);
		if (!fromLinkedSash) this._linkedSash?.handleKeydown(event, true);
	}

	private setOrthogonalSash(edge: 'start' | 'end', sash: Sash | undefined): void {
		if (sash?.orientation === this.orientation) {
			throw new TypeError('Orthogonal Sashes must use different orientations');
		}
		const current = edge === 'start' ? this._orthogonalStartSash : this._orthogonalEndSash;
		if (current === sash) return;
		if (edge === 'start') {
			this._orthogonalStartSash = sash;
			this.orthogonalStartListener.value = sash?.onDidChangeState(() => this.updateOrthogonalHandle('start'));
		} else {
			this._orthogonalEndSash = sash;
			this.orthogonalEndListener.value = sash?.onDidChangeState(() => this.updateOrthogonalHandle('end'));
		}
		this.updateOrthogonalHandle(edge);
	}

	private updateOrthogonalHandle(edge: 'start' | 'end'): void {
		const resources = edge === 'start' ? this.orthogonalStartResources : this.orthogonalEndResources;
		const orthogonalSash = edge === 'start' ? this._orthogonalStartSash : this._orthogonalEndSash;
		const stateClass = `ash-sash-has-orthogonal-${edge}`;
		resources.clear();
		this.element.classList.remove(stateClass);
		if (!orthogonalSash || this.state === SashState.Disabled || orthogonalSash.state === SashState.Disabled) return;
		const handle = h(this.element.ownerDocument, 'div');
		handle.className = `ash-sash-orthogonal-handle ash-sash-orthogonal-handle-${edge}`;
		this.element.append(handle);
		this.element.classList.add(stateClass);
		resources.add(toDisposable(() => {
			handle.remove();
			this.element.classList.remove(stateClass);
		}));
		resources.add(addDisposableListener(handle, 'pointerdown', (event: PointerEvent) => {
			event.stopPropagation();
			this.beginDrag(event);
			orthogonalSash.beginDrag(event);
		}));
		resources.add(addDisposableListener(handle, 'dblclick', (event: MouseEvent) => {
			event.stopPropagation();
			this.reset();
			orthogonalSash.reset();
		}));
		resources.add(addDisposableListener(handle, 'pointerenter', () => orthogonalSash.beginHover()));
		resources.add(addDisposableListener(handle, 'pointerleave', () => orthogonalSash.endHover()));
	}

	private keyboardDelta(event: KeyboardEvent): number | undefined {
		const step = event.altKey ? 1 : 10;
		if (this.orientation === Orientation.VERTICAL) {
			if (event.key === 'ArrowLeft') return -step;
			if (event.key === 'ArrowRight') return step;
			return undefined;
		}
		if (event.key === 'ArrowUp') return -step;
		if (event.key === 'ArrowDown') return step;
		return undefined;
	}

	private reset(fromLinkedSash = false): void {
		if (this._state === SashState.Disabled) return;
		this.fire(this.resetListeners);
		if (!fromLinkedSash) this._linkedSash?.reset(true);
	}

	private fire(listeners: ReadonlySet<() => void>): void {
		for (const listener of listeners) listener();
	}
}

function sashHoverDelay(element: HTMLElement): number {
	const value = getWindow(element).getComputedStyle(element)
		.getPropertyValue(SashHoverDelayProperty)
		.trim();
	if (value === '') return DefaultSashHoverDelay;
	const milliseconds = value.endsWith('ms')
		? Number(value.slice(0, -2))
		: Number.NaN;
	return isFiniteNumber(milliseconds) && milliseconds >= 0
		? milliseconds
		: DefaultSashHoverDelay;
}

function sameSashPresentation(left: SashPresentation, right: SashPresentation): boolean {
	if (left === right) return true;
	return left?.type === 'inset' && right?.type === 'inset' && left.gap === right.gap;
}

function assertPositiveFinite(value: number, name: string): void {
	if (!isFiniteNumber(value) || value <= 0) {
		throw new RangeError(`Sash ${name} must be a positive finite number`);
	}
}

function assertNonNegativeFinite(value: number, name: string): void {
	if (!isFiniteNumber(value) || value < 0) {
		throw new RangeError(
			`Sash ${name} must be a non-negative finite number`,
		);
	}
}
