import './hover.css';
import { Emitter } from '../../../common/event.js';
import { cancelOnDispose, type CancellationToken } from '../../../common/cancellation.js';
import { Disposable, MutableDisposable, DisposableStore, type IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { addDisposableListener, getComposedEventTarget, getWindow, isComposedAncestor, isHTMLElement, isNode, h, SafeTriangle, stopEvent } from '../../dom.js';
import { disposableWindowTimeout } from '../../scheduler.js';
import { restoreFocus, trapTabFocus } from '../../focus.js';
import { getAriaAttribute, setAriaAttribute } from '../aria/aria.js';
import { setupMenuButton } from '../dropdown/dropdown.js';
import { AnchorAlignment, AnchorAxisAlignment, AnchorPosition, ContextView, ContextViewHideReason, type IContextViewProvider } from '../contextview/contextview.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../common/keybindingLabels.js';
import type { ResolvedKeybinding } from '../../../common/keybindings.js';
import { KeybindingLabel, type KeybindingLabelPresentation } from '../keybindinglabel/keybindinglabel.js';
import { HoverPosition } from './hoverWidget.js';
import { HoverHideDelay, HoverPointerGracePeriod, repeatsVisibleLabel } from './hoverDelegate.js';

export type HoverContentValue = string | HTMLElement | undefined;
/** A factory's token is cancelled when its content is replaced, hidden or disposed. */
export type HoverContent = HoverContentValue | ((token: CancellationToken) => HoverContentValue);
export type HoverDelay = number | (() => number);
export type HoverPersistence = 'transient' | 'sticky';

export interface IHoverAppearanceOptions {
	/** Defaults to compact for plain text and regular for custom content. */
	readonly compact?: boolean;
	/** Compact action hints use keycaps by default. */
	readonly keybindingPresentation?: KeybindingLabelPresentation;
}

export interface IHoverPositionOptions {
	hoverPosition?: HoverPosition;
}

/** Element hover inputs resolved together after the delay, immediately before display. */
export interface IDelayedHoverOptions {
	content: string | HTMLElement;
	appearance?: IHoverAppearanceOptions;
	position?: IHoverPositionOptions;
}

export interface IHoverLifecycleOptions {
	/** Default appearance for lazily resolved content. */
	readonly appearance?: IHoverAppearanceOptions;
	readonly commandId?: string;
	/** Related targets skip the delay when moving between their hovers. */
	readonly groupId?: string;
	/** Uses the configured shorter pointer delay. */
	readonly reducedDelay?: boolean;
	/** Enter or Space moves keyboard focus into the tooltip. */
	readonly setupKeyboardEvents?: boolean;
}

export interface HoverOptions {
	readonly target: HTMLElement;
	/** Position relative to this element while keeping interaction and description on the target. */
	readonly anchor?: HTMLElement;
	readonly content: HoverContent;
	readonly appearance?: IHoverAppearanceOptions;
	readonly getHoverOptions?: () => IDelayedHoverOptions;
	/** Resolve at display time so remaps and keyboard layout changes are reflected. */
	readonly getKeybinding?: () => ResolvedKeybinding | undefined;
	readonly delayMs?: HoverDelay;
	readonly persistence?: HoverPersistence;
	readonly enabled?: () => boolean;
	readonly pointerHoverEnabled?: () => boolean;
	/** Start the pointer delay on movement and restart it until the pointer settles. */
	readonly waitForPointerRest?: boolean;
	readonly focusHoverEnabled?: () => boolean;
	/** Nested controls own their hints while the pointer or focus is inside them. */
	readonly isNestedTrigger?: (source: EventTarget | null) => boolean;
	readonly anchorAlignment?: AnchorAlignment;
	readonly anchorAxisAlignment?: AnchorAxisAlignment;
	readonly anchorPosition?: AnchorPosition;
	readonly gap?: number;
	readonly contextViewProvider?: IContextViewProvider;
	readonly setupKeyboardEvents?: boolean;
	readonly trapFocus?: boolean;
	/** Accessible name for an interactive, nonmodal hover. */
	readonly dialogLabel?: string;
	/** The content owns the menu role, keyboard navigation and initial focus. */
	readonly menu?: { focus(): void; };
	/** The coordinating owner can include child hover views in this hover's interaction boundary. */
	readonly isTargetWithin?: (target: Node) => boolean;
}

let hoverId = 0;

/** A managed, accessible tooltip hosted in a ContextView. */
export class Hover extends Disposable {
	readonly element: HTMLElement;
	private readonly anchor: HTMLElement;
	private readonly contextView: IContextViewProvider;
	private readonly showTimer = this._register(new MutableDisposable<IDisposable>());
	private readonly hideTimer = this._register(new MutableDisposable<IDisposable>());
	private readonly tooltipListeners = this._register(new DisposableStore());
	private readonly contentLifetime = this._register(new DisposableStore());
	private readonly _onDidShow = this._register(new Emitter<void>());
	private readonly _onDidHide = this._register(new Emitter<ContextViewHideReason | undefined>());
	readonly onDidShow = this._onDidShow.event;
	readonly onDidHide = this._onDidHide.event;
	private readonly delayMs: HoverDelay;
	private readonly persistence: HoverPersistence;
	private readonly enabled: (() => boolean) | undefined;
	private readonly pointerHoverEnabled: (() => boolean) | undefined;
	private readonly waitForPointerRest: boolean;
	private readonly isNestedTrigger: HoverOptions['isNestedTrigger'];
	private readonly anchorAlignment: AnchorAlignment;
	private readonly anchorAxisAlignment: AnchorAxisAlignment;
	private readonly anchorPosition: AnchorPosition;
	private readonly gap: number;
	private content: HoverContent;
	private readonly appearance: IHoverAppearanceOptions | undefined;
	private readonly getKeybinding: HoverOptions['getKeybinding'];
	private readonly getHoverOptions: (() => IDelayedHoverOptions) | undefined;
	private tooltip: HTMLDivElement | undefined;
	private previousTitle: string | undefined;
	private previousDescription: string | undefined;
	private descriptionApplied = false;
	private _visible = false;
	private pointerDown = false;
	private pointerOver = false;
	private targetFocused = false;
	private readonly targetExitListeners = this._register(new MutableDisposable<DisposableStore>());
	private hoverFocused = false;
	private pointerInHover = false;
	private travel: { readonly area: SafeTriangle; readonly until: number; } | undefined;
	private pointerLocked = false;
	private hideOnKeyDown = true;
	private keyboardFocusTrapped = false;
	private readonly trapFocus: boolean;
	private readonly dialogLabel: string | undefined;
	private readonly menu: HoverOptions['menu'];
	private readonly isTargetWithin: ((target: Node) => boolean) | undefined;

	constructor(options: HoverOptions) {
		super();
		const { target, focusHoverEnabled } = options;
		this.element = target;
		this.anchor = options.anchor ?? target;
		this.content = options.content;
		this.appearance = options.appearance;
		this.getKeybinding = options.getKeybinding;
		this.getHoverOptions = options.getHoverOptions;
		this.trapFocus = options.trapFocus ?? false;
		this.dialogLabel = options.dialogLabel;
		this.menu = options.menu;
		this.isTargetWithin = options.isTargetWithin;
		this.delayMs = options.delayMs ?? 300;
		this.persistence = options.persistence ?? 'transient';
		this.enabled = options.enabled;
		this.pointerHoverEnabled = options.pointerHoverEnabled;
		this.waitForPointerRest = options.waitForPointerRest ?? false;
		this.isNestedTrigger = options.isNestedTrigger;
		this.anchorAlignment = options.anchorAlignment ??
			AnchorAlignment.Center;
		this.anchorAxisAlignment = options.anchorAxisAlignment ??
			AnchorAxisAlignment.Vertical;
		this.anchorPosition = options.anchorPosition ??
			AnchorPosition.Above;
		this.gap = Math.max(0, options.gap ?? 6);
		this.contextView = options.contextViewProvider ??
			this._register(new ContextView(target.ownerDocument.body));

		const title = target.getAttribute('title');
		if (title !== null) {
			this.previousTitle = title;
			target.removeAttribute('title');
		}
		this._register(toDisposable(() => {
			this.restoreDescription();
			if (this.previousTitle !== undefined) {
				target.setAttribute('title', this.previousTitle);
			}
		}));

		this._register(addDisposableListener(target, 'pointerenter', event => {
			if ((this.menu || this.waitForPointerRest) && event.pointerType === 'touch') return;
			if (this.waitForPointerRest && event.buttons !== 0) return;
			this.travel = undefined;
			this.pointerOver = true;
			this.bindTargetExitListeners();
			this.hideTimer.clear();
			// Reflow and scrolling can put a row under a stationary pointer.
			if (!this.waitForPointerRest) this.scheduleShow('pointer');
		}));
		this._register(addDisposableListener(target, 'pointerdown', () => {
			this.pointerDown = true;
			this.bindTargetExitListeners();
			this.hide();
		}, true));
		this._register(addDisposableListener(target, 'focusin', (event: FocusEvent) => {
			this.targetFocused = true;
			this.bindTargetExitListeners();
			// Focus returning from a dismissed hover or removed overlay must not reopen it.
			const fromHover = isHTMLElement(event.relatedTarget) &&
				event.relatedTarget.closest('.ash-hover') !== null;
			const keyboardFocus = focusHoverEnabled?.() ?? !!event.relatedTarget;
			if (this.menu || this.dialogLabel || this.pointerDown || !keyboardFocus || fromHover || this.isNestedTrigger?.(getComposedEventTarget(event))) {
				return;
			}
			this.scheduleShow('focus');
		}));
		if (this.menu) {
			this._register(setupMenuButton(target, () => this.show(true)));
			this._register(addDisposableListener(target, 'contextmenu', event => {
				stopEvent(event);
				this.show(true);
			}));
		}
		if (options.setupKeyboardEvents) {
			this._register(addDisposableListener(target, 'keydown', (event: KeyboardEvent) => {
				if (event.key !== ' ' && event.key !== 'Enter') return;
				event.preventDefault();
				event.stopPropagation();
				this.show(true);
			}));
		}
	}

	/** Idle targets need only activation listeners; exit tracking belongs to an interaction. */
	private bindTargetExitListeners(): void {
		if (this.targetExitListeners.value) return;
		const listeners = new DisposableStore();
		this.targetExitListeners.value = listeners;
		let origin: { x: number; y: number; delay: number; } | undefined;
		if (this.waitForPointerRest) {
			let source: EventTarget | null;
			let nested = false;
			listeners.add(addDisposableListener(this.element, 'pointermove', event => {
				if (!this.pointerOver || this.pointerDown || event.buttons !== 0 || event.pointerType === 'touch') return;
				if (this.pointerLocked || this.hoverFocused || this.pointerHoverEnabled?.() === false) return;
				const target = getComposedEventTarget(event);
				if (source !== target) {
					source = target;
					nested = this.isNestedTrigger?.(source) ?? false;
					if (nested) {
						origin = undefined;
						this.hide();
					}
				}
				if (nested || this.visible) return;
				// A cancelled visit stays dismissed until the pointer leaves the trigger.
				if (origin && !this.showTimer.value) return;
				// Compare with the start of the pause so slow travel accumulates but jitter does not.
				if (origin && (event.clientX - origin.x) ** 2 + (event.clientY - origin.y) ** 2 < 2) return;
				origin = { x: event.clientX, y: event.clientY, delay: origin?.delay ?? this.resolveDelay() };
				this.showTimer.clear();
				this.scheduleShow('pointer', origin.delay);
			}));
			listeners.add(addDisposableListener(this.element.ownerDocument, 'scroll', event => {
				const target = getComposedEventTarget(event);
				if (!this.hoverFocused && !this.pointerLocked && isNode(target) && isComposedAncestor(this.element, target)) {
					origin = undefined;
					this.hide();
				}
			}, true));
		}
		if (this.menu) {
			// Let the pointer settle before a menu covers adjacent controls.
			listeners.add(addDisposableListener(this.element, 'pointermove', event => {
				if (!this.pointerOver || !this.showTimer.value || event.movementX ** 2 + event.movementY ** 2 < 2) return;
				this.showTimer.clear();
				this.scheduleShow('pointer');
			}));
		}
		for (const type of ['pointerup', 'pointercancel'] as const) {
			listeners.add(addDisposableListener(this.element, type, () => {
				this.pointerDown = false;
				this.releaseTargetExitListeners();
			}, true));
		}
		listeners.add(addDisposableListener(this.element, 'pointerleave', event => {
			origin = undefined;
			this.pointerOver = false;
			this.pointerDown = false;
			this.releaseTargetExitListeners();
			if (!this.isInsideHover(event.relatedTarget)) {
				if (this.tooltip && this.menu && !this.hoverFocused) {
					this.travel = { area: new SafeTriangle(event.clientX, event.clientY, this.tooltip), until: Date.now() + HoverPointerGracePeriod };
				}
				this.scheduleHide();
			}
		}));
		listeners.add(addDisposableListener(this.element, 'focusout', event => {
			this.targetFocused = false;
			this.releaseTargetExitListeners();
			if (!this.isInsideHover(event.relatedTarget)) this.scheduleHide();
		}));
		listeners.add(addDisposableListener(this.element.ownerDocument, 'keydown', event => {
			if (event.isComposing || event.defaultPrevented) { return; }
			if (event.key === 'Alt') {
				this.pointerLocked = true;
				this.hideTimer.clear();
				return;
			}
			if (event.key === 'Escape' || (this.hideOnKeyDown && !event.ctrlKey && !event.metaKey && !['Shift', 'Control', 'Meta'].includes(event.key))) {
				this.hide();
			}
		}));
		listeners.add(addDisposableListener(this.element.ownerDocument, 'keyup', event => {
			if (event.key !== 'Alt') { return; }
			this.pointerLocked = false;
			if (!this.pointerOver && !this.pointerInHover && !this.hoverFocused && this.persistence !== 'sticky') { this.hide(); }
			this.releaseTargetExitListeners();
		}));
		listeners.add(addDisposableListener(getWindow(this.element), 'blur', () => {
			this.pointerOver = false;
			this.pointerDown = false;
			this.targetFocused = false;
			this.hide();
			this.releaseTargetExitListeners();
		}));
	}

	private releaseTargetExitListeners(): void {
		if (!this.pointerOver && !this.pointerDown && !this.targetFocused && !this.visible && !this.pointerLocked) {
			this.targetExitListeners.clear();
		}
	}

	get visible(): boolean {
		return this._visible;
	}

	/** Current rendered root for coordinating child views; callers must not mutate its content. */
	get domNode(): HTMLElement | undefined {
		return this.tooltip;
	}

	protected override disposeCore(): void {
		// Notify callers while subscriptions still exist, then release owned resources.
		this.hide();
		super.disposeCore();
	}

	show(focus = false): void {
		this.showTimer.clear();
		this.hideTimer.clear();
		// A keyboard invocation can promote an existing preview to a menu with a shield.
		const activateMenu = !!this.menu && focus;
		if (activateMenu && this.visible && !this.hoverFocused) this.hide();
		if (this.visible) {
			if (focus) { this.focusTooltip(); }
			return;
		}
		if (this.enabled?.() === false) {
			return;
		}
		const ownerDocument = this.element.ownerDocument;
		const tooltip = h(ownerDocument, 'div');
		hoverId += 1;
		tooltip.id = `ash-hover-${hoverId}`;
		if (this.menu) {
			tooltip.className = 'ash-hover-menu';
		} else {
			tooltip.className = this.dialogLabel ? 'ash-hover ash-hover-dialog' : 'ash-hover';
			tooltip.setAttribute('role', this.dialogLabel ? 'dialog' : 'tooltip');
			if (this.dialogLabel) tooltip.setAttribute('aria-label', this.dialogLabel);
		}
		const hoverOptions = this.getHoverOptions?.();
		if (!this.renderContent(tooltip, hoverOptions)) {
			this.contentLifetime.clear();
			return;
		}
		const { anchorAxisAlignment, anchorPosition } = this.resolvePosition(hoverOptions?.position?.hoverPosition);
		// Explicit show() calls also need exit tracking, even without a preceding enter event.
		this.bindTargetExitListeners();
		this.bindTooltipListeners(tooltip, activateMenu);
		this.tooltip = tooltip;
		if (this.menu || (this.dialogLabel && this.element.getAttribute('aria-haspopup') === 'dialog')) {
			this.element.setAttribute('aria-expanded', 'true');
			this.element.setAttribute('aria-controls', tooltip.id);
		} else if (!this.dialogLabel) {
			this.applyDescription(tooltip.id);
		}
		// Layout can synchronously rebuild and dispose the target while measuring
		// its anchor. Treat the view as active first so disposal can close it.
		this._visible = true;
		const shown = this.contextView.show({
			anchor: this.anchor,
			content: tooltip,
			anchorAlignment: this.anchorAlignment,
			anchorAxisAlignment,
			anchorPosition,
			gap: this.gap,
			presentation: this.menu ? 'menu' : this.dialogLabel ? 'dialog' : 'hover',
			blockOutsidePointer: activateMenu,
			focusRestore: this.menu ? this.element : undefined,
			closeOnTab: !!this.menu,
			dismissOnFocusOut: !!this.menu,
			isTargetWithin: this.isTargetWithin,
			onHide: (reason) => this.didHide(reason),
		});
		if (!shown) {
			if (this._visible) {
				this.didHide();
			}
			return;
		}
		this._onDidShow.fire();
		if (focus) { this.focusTooltip(); }
	}

	private focusTooltip(): void {
		if (!this.tooltip) { return; }
		if (this.menu) {
			this.hoverFocused = true;
			this.menu.focus();
			return;
		}
		if (!this.trapFocus && !this.keyboardFocusTrapped) {
			this.tooltipListeners.add(trapTabFocus(this.tooltip));
			this.keyboardFocusTrapped = true;
		}
		this.tooltip.tabIndex = -1;
		this.tooltip.focus();
	}

	hide(): void {
		this.showTimer.clear();
		this.hideTimer.clear();
		if (!this._visible) {
			this.contentLifetime.clear();
			return;
		}
		this.contextView.hide();
	}

	update(content: HoverContent): void {
		this.content = content;
		if (!this._visible || !this.tooltip) return;
		if (!this.renderContent(this.tooltip)) {
			this.hide();
			return;
		}
		this.contextView.layout();
	}

	private resolvePosition(position: HoverPosition | undefined): { anchorAxisAlignment: AnchorAxisAlignment; anchorPosition: AnchorPosition; } {
		let anchorAxisAlignment = this.anchorAxisAlignment;
		let anchorPosition = this.anchorPosition;
		switch (position) {
			case HoverPosition.LEFT:
				anchorAxisAlignment = AnchorAxisAlignment.Horizontal;
				anchorPosition = AnchorPosition.Above;
				break;
			case HoverPosition.RIGHT:
				anchorAxisAlignment = AnchorAxisAlignment.Horizontal;
				anchorPosition = AnchorPosition.Below;
				break;
			case HoverPosition.BELOW:
				anchorAxisAlignment = AnchorAxisAlignment.Vertical;
				anchorPosition = AnchorPosition.Below;
				break;
			case HoverPosition.ABOVE:
				anchorAxisAlignment = AnchorAxisAlignment.Vertical;
				anchorPosition = AnchorPosition.Above;
				break;
		}
		return { anchorAxisAlignment, anchorPosition };
	}

	private bindTooltipListeners(tooltip: HTMLDivElement, activateMenu: boolean): void {
		const ownerDocument = this.element.ownerDocument;
		this.tooltipListeners.clear();
		if (this.trapFocus) this.tooltipListeners.add(trapTabFocus(tooltip));
		this.tooltipListeners.add(addDisposableListener(tooltip, 'pointerenter', () => {
			this.travel = undefined;
			this.pointerInHover = true;
			this.hideTimer.clear();
		}));
		this.tooltipListeners.add(addDisposableListener(tooltip, 'pointerleave', event => {
			this.pointerInHover = false;
			if (isNode(event.relatedTarget) && this.element.contains(event.relatedTarget)) {
				return;
			}
			this.scheduleHide();
		}));
		// Menu rows take focus on mouse movement. Only keyboard navigation should pin the menu.
		this.tooltipListeners.add(addDisposableListener(tooltip, this.menu ? 'keydown' : 'focusin', () => {
			this.hoverFocused = true;
			this.hideTimer.clear();
		}, true));
		this.tooltipListeners.add(addDisposableListener(tooltip, 'focusout', event => {
			// ContextView hides its DOM before reporting Escape, blurring actions with no next target.
			if (this.isInsideHover(event.relatedTarget)) return;
			if (event.relatedTarget) this.hoverFocused = false;
			if (isNode(event.relatedTarget) && this.element.contains(event.relatedTarget)) {
				return;
			}
			this.scheduleHide();
		}));

		this.tooltipListeners.add(addDisposableListener(ownerDocument, 'pointermove', event => this.handlePointerMove(event, tooltip)));
		// ContextView owns the full dismissal gesture for an activated menu.
		if (activateMenu) return;
		const dismissOutsideTooltip = (event: Event) => {
			if (this.isInsideHover(event.target)) {
				return;
			}
			this.hide();
		};
		this.tooltipListeners.add(addDisposableListener(ownerDocument, 'pointerdown', dismissOutsideTooltip, true));
		this.tooltipListeners.add(addDisposableListener(ownerDocument, 'click', dismissOutsideTooltip, true));
	}

	private handlePointerMove(event: PointerEvent, tooltip: HTMLDivElement): void {
		if (tooltip.classList.contains('ash-hover-passthrough')) return;
		this.pointerInHover = this.isInsideHover(event.target) || (isNode(event.target) && this.element.contains(event.target)) ||
			isPointInHoverRegion(event.clientX, event.clientY, this.element.getBoundingClientRect(), tooltip.getBoundingClientRect());
		if (this.persistence === 'sticky' || this.hoverFocused || this.pointerLocked) { return; }
		if (this.pointerInHover) {
			this.hideTimer.clear();
		} else if (this.travel && this.travel.area.contains(event.clientX, event.clientY)) {
			const remaining = this.travel.until - Date.now();
			if (remaining > 0) {
				this.hideTimer.clear();
				this.scheduleHide(Math.min(HoverHideDelay, remaining));
			} else {
				this.hide();
			}
		} else {
			this.travel = undefined;
			this.scheduleHide();
		}
	}

	private isCompact(content: HoverContent, compact = this.appearance?.compact): boolean {
		return !this.dialogLabel && (compact ?? typeof content === 'string');
	}

	private resolveDelay(): number {
		return Math.max(0, typeof this.delayMs === 'function' ? this.delayMs() : this.delayMs);
	}

	private scheduleShow(trigger: 'pointer' | 'focus', delay?: number): void {
		if (this.visible || this.showTimer.value) return;
		this.showTimer.value = disposableWindowTimeout(
			getWindow(this.element),
			() => {
				this.showTimer.clear();
				if (trigger === 'pointer' && this.pointerHoverEnabled?.() === false) return;
				this.show();
			},
			delay ?? this.resolveDelay(),
		);
	}

	private scheduleHide(delay = HoverHideDelay): void {
		this.showTimer.clear();
		if (
			this.persistence === 'sticky' ||
			this.pointerLocked ||
			this.hoverFocused ||
			!this.visible ||
			this.hideTimer.value
		) return;
		if (this.tooltip?.classList.contains('ash-hover-passthrough')) {
			this.hide();
			return;
		}
		this.hideTimer.value = disposableWindowTimeout(
			getWindow(this.element),
			() => {
				this.hideTimer.clear();
				this.hide();
			},
			delay,
		);
	}

	private renderContent(container: HTMLElement, options?: IDelayedHoverOptions): boolean {
		this.contentLifetime.clear();
		const source = options?.content ?? this.content;
		const content = typeof source === 'function' ? source(cancelOnDispose(this.contentLifetime)) : source;
		const isText = typeof content === 'string';
		container.classList.toggle('ash-hover-passthrough', isText && !this.dialogLabel && this.persistence === 'transient');
		this.hideOnKeyDown = isText;
		const isCompact = this.isCompact(content, options?.appearance?.compact);
		container.classList.toggle('ash-hover-compact', isCompact);
		container.replaceChildren();
		if (content === undefined || content === '') return false;
		const keybinding = isText && isCompact ? this.getKeybinding?.() : undefined;
		if (isText && !keybinding && !this.dialogLabel && repeatsVisibleLabel(this.element, content)) return false;
		if (!this.dialogLabel && !this.menu) {
			setAriaAttribute(container, 'label', keybinding ? `${content} ${getKeybindingLabel(keybinding, KeybindingLabelStyle.Aria)}` : undefined);
		}
		if (isText && keybinding) {
			const row = h(container.ownerDocument, 'div', { className: 'ash-hover-action' });
			row.append(h(container.ownerDocument, 'span', content));
			const presentation = options?.appearance?.keybindingPresentation ?? this.appearance?.keybindingPresentation ?? 'keycap';
			this.contentLifetime.add(new KeybindingLabel(row, { keybinding, presentation, useArrowSymbols: true }));
			container.append(row);
		} else {
			container.append(content);
		}
		return true;
	}

	private isInsideHover(candidate: EventTarget | null): boolean {
		return isNode(candidate) && (Boolean(this.tooltip?.contains(candidate)) || this.isTargetWithin?.(candidate) === true);
	}

	private applyDescription(id: string): void {
		this.previousDescription = getAriaAttribute(
			this.element,
			'describedby',
		);
		this.descriptionApplied = true;
		const ids = new Set(
			this.previousDescription?.split(/\s+/).filter(Boolean) ?? [],
		);
		ids.add(id);
		setAriaAttribute(this.element, 'describedby', [...ids].join(' '));
	}

	private restoreDescription(): void {
		if (!this.descriptionApplied) return;
		if (this.previousDescription === undefined) {
			setAriaAttribute(this.element, 'describedby', undefined);
		} else {
			setAriaAttribute(
				this.element,
				'describedby',
				this.previousDescription,
			);
		}
		this.previousDescription = undefined;
		this.descriptionApplied = false;
	}

	private didHide(reason?: ContextViewHideReason): void {
		this.showTimer.clear();
		this.hideTimer.clear();
		const wasVisible = this._visible;
		const returnFocus = !this.menu && reason === ContextViewHideReason.Escape && this.hoverFocused;
		this._visible = false;
		this.travel = undefined;
		this.hoverFocused = false;
		this.pointerInHover = false;
		this.pointerLocked = false;
		this.keyboardFocusTrapped = false;
		this.tooltip = undefined;
		this.releaseTargetExitListeners();
		if (!this.contentLifetime.isDisposed) this.contentLifetime.clear();
		if (!this.tooltipListeners.isDisposed) this.tooltipListeners.clear();
		this.restoreDescription();
		if (this.menu || (this.dialogLabel && this.element.getAttribute('aria-haspopup') === 'dialog')) {
			this.element.setAttribute('aria-expanded', 'false');
			this.element.removeAttribute('aria-controls');
		}
		if (returnFocus) restoreFocus(this.element);
		if (wasVisible) this._onDidHide.fire(reason);
	}
}

function isPointInHoverRegion(x: number, y: number, target: DOMRect, tooltip: DOMRect): boolean {
	const containsPoint = (bounds: DOMRect): boolean => {
		return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
	};
	if (containsPoint(target) || containsPoint(tooltip)) {
		return true;
	}

	// Only the gap within both rectangles' shared span keeps the hover open.
	const inHorizontalGap = x >= Math.min(target.right, tooltip.right)
		&& x <= Math.max(target.left, tooltip.left)
		&& y >= Math.max(target.top, tooltip.top)
		&& y <= Math.min(target.bottom, tooltip.bottom);
	const inVerticalGap = y >= Math.min(target.bottom, tooltip.bottom)
		&& y <= Math.max(target.top, tooltip.top)
		&& x >= Math.max(target.left, tooltip.left)
		&& x <= Math.min(target.right, tooltip.right);
	return inHorizontalGap || inVerticalGap;
}
