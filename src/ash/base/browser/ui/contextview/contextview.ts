import './contextview.css';
import contextviewCSS from './contextview.css?inline';
import { createStyleSheet } from '../../domStylesheets.js';
import { getOverlayPresentation, mountOverlay, pointOwner } from './overlay.js';
import { findLast } from '../../../common/arraysFind.js';
import { Emitter } from '../../../common/event.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { AnchorAlignment, AnchorAxisAlignment, AnchorPosition, type IRectangle, type ISize, layout2d } from '../../../common/layout.js';
import * as DOM from '../../dom.js';
import { isAncestorOfActiveElement, isFocusable, restoreFocus } from '../../focus.js';
import { getViewport } from '../../geometry.js';
import { observeResize } from '../../observer.js';
import { disposableWindowTimeout } from '../../scheduler.js';
import { isReducedMotion } from '../animations/animations.js';
import { suspendWindowDrag } from '../../window.js';
import { getVisibleWCOTitlebarAreaRect, getWindowControlsOverlay } from '../../browser.js';
import { PixelRatio } from '../../pixelRatio.js';
import { avoidWindowControlsOverlay, type IWindowControlsOverlayPosition, type IWindowControlsOverlayTitlebarRect } from './windowControlsOverlay.js';

export {
	AnchorAlignment,
	AnchorAxisAlignment,
	AnchorPosition,
} from '../../../common/layout.js';

/** A viewport point or rectangle in the originating window. */
export interface IAnchor {
	readonly x: number;
	readonly y: number;
	readonly width?: number;
	readonly height?: number;
	readonly targetWindow?: Window;
}

export type ContextViewAnchor = Element | (IRectangle & { readonly targetWindow?: Window; });

export enum ContextViewFocusRestore {
	None,
	Previous,
}

export enum ContextViewHideReason {
	Programmatic,
	Replaced,
	OutsidePointer,
	Escape,
	WindowBlur,
	AnchorRemoved,
}

/** Named shell treatments; plain lets the content own its floating surface. */
export type ContextViewPresentation = 'default' | 'hover' | 'menu' | 'dialog' | 'plain';

export interface IContextViewCloseAnimation {
	readonly className: string;
	readonly duration: number;
	/** Requirements apply to one ancestor. A nested list accepts any of its classes. */
	readonly requiredAncestorClasses?: readonly (string | readonly string[])[];
}

export const contextViewMenuCloseAnimation: IContextViewCloseAnimation = {
	className: 'ash-context-view-menu-closing',
	duration: 150,
	requiredAncestorClasses: ['ash-enable-motion'],
};

const closeAnimationDurationVariable = '--ash-context-view-close-animation-duration';

export function hasRequiredAncestorClasses(element: HTMLElement, requirements: IContextViewCloseAnimation['requiredAncestorClasses']): boolean {
	if (!requirements?.length) return true;
	for (let node: Element | null = element; node; node = node.parentElement ?? DOM.getShadowRoot(node)?.host ?? null) {
		const classes = node.classList;
		if (requirements.every(item => typeof item === 'string' ? classes.contains(item) : item.some(name => classes.contains(name)))) return true;
	}
	return false;
}

export interface ContextViewOptions {
	readonly anchor: ContextViewAnchor;
	/** Gets the current placement rectangle in the anchor's viewport. An unavailable rectangle dismisses the view. */
	readonly getAnchor?: () => IRectangle | undefined;
	readonly content: HTMLElement;
	/** Keep the last position when false, for example while the view animates out. */
	readonly canRelayout?: boolean;
	/** Update the view before measuring a subsequent layout. */
	readonly layout?: () => void;
	/** Keep a popup in its owner's DOM while escaping its clipping boundaries. */
	readonly hostAsPopover?: boolean | 'allow-keybindings';
	readonly anchorAlignment?: AnchorAlignment;
	readonly anchorPosition?: AnchorPosition;
	readonly anchorAxisAlignment?: AnchorAxisAlignment;
	/** Position beside this surface while keeping the trigger as the vertical and interaction anchor. */
	readonly horizontalAnchor?: Element;
	/** For a side-by-side view, align this content element with the anchor’s top edge. */
	readonly alignTopTo?: Element;
	/** For a side-by-side view, align this content element with the anchor’s bottom edge. */
	readonly alignBottomTo?: Element;
	readonly gap?: number;
	readonly presentation?: ContextViewPresentation;
	/** Apply menu placement and pointer handling to pickers that render their own surface. */
	readonly isMenu?: boolean;
	/** Menus return to their trigger or previous focus. A composite trigger can name its input. */
	readonly focusRestore?: ContextViewFocusRestore | HTMLElement;
	/** Close before native Tab navigation resumes from the trigger. */
	readonly closeOnTab?: boolean;
	/** Root menus dismiss on outside focus. Previews and accessibility surfaces may override this. */
	readonly dismissOnFocusOut?: boolean;
	readonly layer?: number;
	/** Defaults to true for menus. Submenus share the root shield and hover previews stay non-modal. */
	readonly blockOutsidePointer?: boolean;
	/** The button that toggles this popup, which may differ from the positioning anchor. */
	readonly dropdownTrigger?: HTMLElement;
	/** Handle pointer movement over the shield within a composite control such as a menu bar. */
	readonly onOutsidePointerMove?: (event: PointerEvent) => void;
	readonly isTargetWithin?: (target: Node) => boolean;
	/** Handle Escape inside the popup before the default dismissal. */
	readonly onEscape?: (event: KeyboardEvent) => boolean;
	readonly closeAnimation?: IContextViewCloseAnimation;
	/** Runs immediately. Keep visual resources in closing until the exit animation ends. */
	readonly onHide?: (reason: ContextViewHideReason, closing?: DisposableStore) => void;
}

/** Render directly into the mounted host and own the result until dismissal. */
export interface ContextViewRenderOptions extends Omit<ContextViewOptions, 'content'> {
	render(container: HTMLElement): IDisposable;
	onDOMEvent?(event: Event, activeElement: HTMLElement): void;
}

interface MenuRegions {
	readonly selector: string;
	/** Constrain menus to the region's width and stack submenus when neither side fits. */
	readonly containInline?: string;
	/** Default placement for action menus in matching regions. Explicit axes take precedence. */
	readonly preferRight?: { readonly selector: string; readonly gap: number; };
}

const menuRegions = new WeakMap<Document, MenuRegions>();

/** Opt a window into automatic menu placement within its nearest matching region. */
export function registerMenuRegions(document: Document, regions: MenuRegions) {
	menuRegions.set(document, regions);
	return toDisposable(() => menuRegions.delete(document));
}

const popupRevisions = new WeakMap<Document, number>();
const visibleContextViews = new WeakMap<Document, ContextView[]>();

/**
 * Hosts one transient anchored view at a time.
 *
 * Implementations replace the currently visible view when `show` is called
 * again and must invoke that view's `onHide` callback exactly once.
 */
export interface IContextViewProvider {
	show(options: ContextViewOptions): boolean;
	hide(reason?: ContextViewHideReason): void;
	layout(): void;
}

/** An anchored, transient host for menus, hovers, and other overlays. */
export class ContextView
	extends Disposable
	implements IContextViewProvider {
	readonly element: HTMLDivElement;
	private readonly _onDidHide = this._register(new Emitter<ContextViewHideReason>());
	readonly onDidHide = this._onDidHide.event;
	private readonly rendered = this._register(new MutableDisposable<IDisposable>());
	private readonly overlay = this._register(new DisposableStore());
	private readonly closing = this._register(new MutableDisposable<DisposableStore>());
	private readonly visibleListeners = this._register(new DisposableStore());
	private readonly submenus = new Set<ContextView>();
	private restoreFocusTo: HTMLElement | undefined;
	private options: ContextViewOptions | undefined;
	private menuRegion: { element: Element; rightGap?: number; containInline?: boolean; } | undefined;
	private pointerShield: HTMLElement | undefined;
	private hostPlacement = false;

	constructor(container: HTMLElement | ShadowRoot) {
		super();
		const ownerDocument = container.ownerDocument;
		const element = DOM.h(ownerDocument, 'div');
		this.element = element;
		this._register(toDisposable(() => element.remove()));
		element.className = 'ash-context-view';
		element.hidden = true;
		container.append(element);
		this._register(toDisposable(() => this.hide()));
	}

	get visible(): boolean {
		return this.options !== undefined;
	}

	static getPopupRevision(document: Document): number {
		return popupRevisions.get(document) ?? 0;
	}

	static isPointerShield(target: EventTarget | null): boolean {
		return DOM.isHTMLElement(target) && target.classList.contains('ash-context-view-pointer-shield');
	}

	static getContainingDialog(target: Element): ContextView | undefined {
		return findLast(visibleContextViews.get(target.ownerDocument) ?? [], view =>
			view.options?.presentation === 'dialog' && DOM.isComposedAncestor(target, view.element));
	}

	static getContainingMenu(target: Element): ContextView | undefined {
		return findLast(visibleContextViews.get(target.ownerDocument) ?? [], view =>
			view.isMenu && DOM.isComposedAncestor(target, view.element));
	}

	/** The innermost live host, including panels with a separate menu service. */
	static getContainingView(target: Element): ContextView | undefined {
		return findLast(visibleContextViews.get(target.ownerDocument) ?? [], view =>
			DOM.isComposedAncestor(target, view.element));
	}

	private get isMenu(): boolean {
		return this.options?.presentation === 'menu' || this.options?.isMenu === true;
	}

	static getHoverScope(target: HTMLElement): ContextView | undefined {
		return findLast(visibleContextViews.get(target.ownerDocument) ?? [], view =>
			// A pending hint elsewhere must not replace a menu that now owns keyboard focus.
			(view.pointerShield ||
				(view.isMenu && isAncestorOfActiveElement(view.element)) ||
				(view.options?.presentation === 'dialog' && view.contains(target))) &&
			!isTargetInAnotherModal(target, view.element));
	}

	contains(target: Node): boolean {
		return DOM.isComposedAncestor(target, this.element) ||
			DOM.isComposedAncestor(target, this.options?.dropdownTrigger) ||
			this.containsRelatedTarget(target);
	}

	private containsRelatedTarget(target: Node): boolean {
		if (this.options?.isTargetWithin?.(target)) return true;
		for (const submenu of this.submenus) {
			if (submenu.contains(target)) return true;
		}
		return false;
	}

	private canHandleEscape(target: EventTarget | null): boolean {
		if (isTopmostContextView(this)) return true;
		if (!this.options || (this.options.presentation !== 'dialog' && !this.isMenu) || !DOM.isNode(target) || !DOM.isComposedAncestor(target, this.element)) return false;
		const stack = visibleContextViews.get(this.element.ownerDocument);
		const hover = stack?.at(-1);
		if (stack?.at(-2) !== this || hover?.options?.presentation !== 'hover' ||
			!DOM.isElement(hover.options.anchor) || (!this.contains(hover.options.anchor) && !anchorContains(this.options.anchor, hover.options.anchor)) || hover.contains(target)) return false;
		// A tooltip for this popup or its trigger should close with it. A
		// hover that has taken focus still handles its own Escape first.
		hover.hide(ContextViewHideReason.Escape);
		return isTopmostContextView(this);
	}

	show(request: ContextViewOptions | ContextViewRenderOptions): boolean {
		this.hide(ContextViewHideReason.Replaced);
		// A replacement opened by the previous view's hide callback owns the host.
		if (this.visible || this.isDisposed) return false;
		const options = 'render' in request ? { ...request, content: this.element } : request;
		this.visibleListeners.clear();
		const { anchor } = options;
		const isElementAnchor = DOM.isElement(anchor);
		const ownerDocument = isElementAnchor ? anchor.ownerDocument : anchor.targetWindow?.document ?? this.element.ownerDocument;
		const targetWindow = DOM.getWindow(ownerDocument);
		if (this.element.ownerDocument !== ownerDocument) {
			ownerDocument.adoptNode(this.element);
			ownerDocument.body.append(this.element);
		}
		this.options = options;
		const isMenu = this.isMenu;
		const presentation = isMenu ? getOverlayPresentation(this.element) : undefined;
		const trigger = options.dropdownTrigger;
		const restore = options.focusRestore ?? (isMenu || options.hostAsPopover ? trigger ?? ContextViewFocusRestore.Previous : ContextViewFocusRestore.None);
		const target = restore === ContextViewFocusRestore.Previous ? DOM.getActiveElement(ownerDocument) : restore;
		this.restoreFocusTo = DOM.isHTMLElement(target) && target.ownerDocument === ownerDocument ? target : undefined;
		const regions = menuRegions.get(ownerDocument);
		// Window policy replaces edge preferences only for button menus.
		if (regions && isMenu && isElementAnchor
			&& options.anchorAxisAlignment !== AnchorAxisAlignment.Horizontal && options.anchorAlignment !== AnchorAlignment.Center) {
			const element = DOM.closestAcrossShadowRoots(anchor, regions.selector) ?? ownerDocument.documentElement;
			const right = regions.preferRight;
			this.menuRegion = {
				element,
				containInline: !!regions.containInline && element.matches(regions.containInline),
				rightGap: right && options.presentation === 'menu' && element.matches(right.selector) ? right.gap : undefined,
			};
		}
		const owner = isElementAnchor ? anchor : pointOwner(ownerDocument, anchor.left, anchor.top);
		if ('render' in request) DOM.reset(this.element);
		else DOM.reset(this.element, options.content);
		const source = isElementAnchor ? anchor : trigger ?? (DOM.isHTMLElement(restore) ? restore : owner);
		const parent = isMenu && source ? ContextView.getContainingView(source) : undefined;
		if (parent) {
			// Submenus are separate popovers, outside the trigger's original DOM region.
			if (options.horizontalAnchor && parent.menuRegion?.containInline) this.menuRegion = parent.menuRegion;
			// A child may live beside its owner in the top layer, including point menus.
			parent.submenus.add(this);
			this.visibleListeners.add(toDisposable(() => parent.submenus.delete(this)));
			this.visibleListeners.add(parent.onDidHide(reason => this.hide(reason)));
		}
		if (trigger && trigger.ownerDocument === ownerDocument) {
			const expanded = trigger.getAttribute('aria-expanded');
			// A controller may own a longer lifetime, including loading or an exit animation.
			if (expanded !== 'true') {
				trigger.setAttribute('aria-expanded', 'true');
				this.visibleListeners.add(toDisposable(() => {
					if (expanded === null) trigger.removeAttribute('aria-expanded');
					else trigger.setAttribute('aria-expanded', expanded);
				}));
			}
			// Keep the menu focused until the trigger's click can toggle it.
			this.visibleListeners.add(DOM.addDisposableListener(trigger, 'mousedown', event => {
				if (event.button === 0) event.preventDefault();
			}));
		}
		const modalSubmenu = parent?.isMenu && presentation?.modalSubmenus;
		if (modalSubmenu || (options.blockOutsidePointer ?? (isMenu && !parent?.isMenu))) {
			const shield = this.pointerShield = DOM.h(ownerDocument, 'div', { className: 'ash-context-view-pointer-shield' });
			shield.setAttribute('aria-hidden', 'true');
			this.element.prepend(shield);
			// A tap can open the view on pointerup, before its compatibility click hits the new shield.
			let pressed = false;
			this.visibleListeners.add(DOM.addDisposableListener(shield, 'pointerdown', event => {
				pressed = true;
				// Keep focus until the dismissal click so a blur cannot remove the shield mid-gesture.
				if (isMenu) event.preventDefault();
			}));
			this.visibleListeners.add(DOM.addDisposableListener(shield, 'pointercancel', () => { pressed = false; }));
			// Consume the dismissal click before it can reach the background.
			this.visibleListeners.add(DOM.addDisposableListener(shield, 'click', event => {
				event.stopPropagation();
				if (!pressed && event.detail !== 0) return;
				this.hide(modalSubmenu ? ContextViewHideReason.Escape : ContextViewHideReason.OutsidePointer);
			}));
			this.visibleListeners.add(DOM.addDisposableListener(shield, 'contextmenu', event => event.preventDefault()));
			if (options.onOutsidePointerMove) {
				this.visibleListeners.add(DOM.addDisposableListener(shield, 'pointermove', options.onOutsidePointerMove));
			}
		}
		this.element.className =
			`ash-context-view ash-context-view-${options.presentation ?? 'default'}`;
		this.element.style.setProperty(
			'--ash-context-view-layer',
			String(options.layer ?? 0),
		);
		this.element.style.visibility = 'hidden';
		this.element.hidden = false;
		const menu = isMenu || options.hostAsPopover ? { shield: this.pointerShield } : undefined;
		const mount = mountOverlay(this.element, owner, () => this.hide(ContextViewHideReason.AnchorRemoved), menu);
		if (!mount) {
			this.hide();
			return false;
		}
		this.overlay.add(mount);
		if (options.hostAsPopover === true) {
			for (const type of ['keydown', 'keyup', 'keypress']) {
				this.visibleListeners.add(DOM.addDisposableListener(this.element, type, event => event.stopPropagation()));
			}
		}
		if ('render' in request) {
			// Prebuilt menus already share a stylesheet with their submenus in the same shadow root.
			const root = DOM.getShadowRoot(this.element);
			if (root) this.overlay.add(createStyleSheet(root, contextviewCSS).registration);
			const parent = this.element.parentNode;
			if (parent && request.onDOMEvent) {
				const listener = (event: Event) => {
					const active = DOM.getActiveElement(ownerDocument);
					if (DOM.isHTMLElement(active)) request.onDOMEvent?.(event, active);
				};
				for (const type of ['click', 'keydown', 'focus', 'blur']) {
					this.visibleListeners.add(DOM.addDisposableListener(parent, type, listener));
				}
				this.visibleListeners.add(DOM.addDisposableListener(parent, 'click', listener, true));
			}
			let rendered: IDisposable;
			try {
				rendered = request.render(this.element);
			} catch (error) {
				if (this.options === options) this.hide();
				throw error;
			}
			if (this.options !== options) {
				rendered.dispose();
				return false;
			}
			this.rendered.value = rendered;
		}
		if (presentation) {
			// A sheet inserts its own header immediately before the rendered menu.
			const content = 'render' in request ? this.element.querySelector<HTMLElement>(':scope > :not(.ash-context-view-pointer-shield)') : options.content;
			const placement = content && presentation.present('menu', this.element, content, () => this.hide(
				modalSubmenu ? ContextViewHideReason.Escape : ContextViewHideReason.Programmatic));
			if (placement) {
				this.visibleListeners.add(placement);
				this.hostPlacement = true;
			}
		}
		this.layoutAtAnchor(options, true);
		if (this.options !== options) return false;
		this.element.style.visibility = '';
		registerVisibleContextView(this);
		if (options.dismissOnFocusOut ?? (isMenu && !!this.pointerShield)) {
			this.visibleListeners.add(DOM.addDisposableListener(ownerDocument, 'focusin', event => {
				const target = DOM.getComposedEventTarget(event);
				if (!DOM.isNode(target) || this.contains(target) || isTargetInAnotherModal(target, this.element) || (!this.pointerShield && anchorContains(anchor, target))) return;
				this.hide();
			}, true));
		}
		if (options.presentation !== 'hover') {
			this.visibleListeners.add(suspendWindowDrag(ownerDocument));
			popupRevisions.set(ownerDocument, ContextView.getPopupRevision(ownerDocument) + 1);
		}

		this.visibleListeners.add(DOM.addDisposableListener(
			ownerDocument,
			'pointerdown',
			(event: PointerEvent) => {
				const target = DOM.getComposedEventTarget(event);
				if (isTargetInAnotherModal(target, this.element)) return;
				// A shield owns the dismissal gesture, even when another view is open beneath it.
				if (ContextView.isPointerShield(target)) return;
				if (
					DOM.isNode(target) &&
					!this.contains(target) &&
					!(options.getAnchor === undefined && anchorContains(options.anchor, target))
				) {
					this.hide(ContextViewHideReason.OutsidePointer);
				}
			},
			true,
		));
		this.visibleListeners.add(DOM.addDisposableListener(
			ownerDocument,
			'keydown',
			(event: KeyboardEvent) => {
				if (event.isComposing) return;
				const target = DOM.getComposedEventTarget(event);
				if (event.key === 'Tab' && options.closeOnTab && isTopmostContextView(this) && DOM.isNode(target) && DOM.isComposedAncestor(target, this.element)) {
					// Do not prevent the browser's default Tab navigation.
					event.stopPropagation();
					this.hide();
					return;
				}
				if (event.key !== 'Escape') return;
				if (isTargetInAnotherModal(target, this.element) || !this.canHandleEscape(target)) return;
				DOM.stopEvent(event);
				if (!options.onEscape?.(event)) {
					this.hide(ContextViewHideReason.Escape);
				}
			},
			true,
		));
		this.visibleListeners.add(DOM.addDisposableListener(
			targetWindow,
			'blur',
			() => this.hide(ContextViewHideReason.WindowBlur),
		));
		this.visibleListeners.add(DOM.addDisposableListener(
			targetWindow,
			'resize',
			() => this.layout(),
		));
		if (typeof targetWindow.matchMedia === 'function') {
			this.visibleListeners.add(PixelRatio.getInstance(targetWindow).onDidChange(() => this.layout()));
		}
		const overlay = getWindowControlsOverlay(targetWindow);
		if (overlay) {
			this.visibleListeners.add(DOM.addDisposableListener(overlay, 'geometrychange', () => this.layout()));
		}
		const visualViewport = targetWindow.visualViewport;
		if (visualViewport) {
			this.visibleListeners.add(DOM.addDisposableListener(
				visualViewport,
				'resize',
				() => this.layout(),
			));
			this.visibleListeners.add(DOM.addDisposableListener(
				visualViewport,
				'scroll',
				() => this.layout(),
			));
		}
		this.visibleListeners.add(DOM.addDisposableListener(
			ownerDocument,
			'scroll',
			() => this.layout(),
			true,
		));
		const observed: Element[] = [this.element];
		if (isElementAnchor) observed.push(anchor);
		if (options.horizontalAnchor) observed.push(options.horizontalAnchor);
		if (options.dropdownTrigger && options.dropdownTrigger !== anchor) observed.push(options.dropdownTrigger);
		if (this.menuRegion) observed.push(this.menuRegion.element);
		this.visibleListeners.add(observeResize(observed, () => this.layout()));
		return true;
	}

	layout(): void {
		const options = this.options;
		if (options) this.layoutAtAnchor(options);
	}

	private layoutAtAnchor(options: ContextViewOptions, initial = false): void {
		// A hidden anchor loses its layout box. A rendered zero-size anchor still has one.
		if (DOM.isElement(options.anchor) && (!options.anchor.isConnected ||
			(this.element.popover === 'manual' && !options.getAnchor && options.anchor.getClientRects().length === 0))) {
			this.hide(ContextViewHideReason.AnchorRemoved);
			return;
		}
		if (!initial) {
			if (options.canRelayout === false) return;
			options.layout?.();
			if (this.options !== options) return;
		}
		const targetWindow = DOM.getWindow(this.element);
		const anchor = options.getAnchor ? options.getAnchor() :
			DOM.isElement(options.anchor) ? options.anchor.getBoundingClientRect() : options.anchor;
		if (this.options !== options) return;
		if (!anchor) {
			this.hide(ContextViewHideReason.AnchorRemoved);
			return;
		}
		if (this.hostPlacement) return;
		const viewport = getViewport(targetWindow);
		const region = this.menuRegion?.element.getBoundingClientRect();
		let available = viewport;
		if (region && this.menuRegion?.containInline) {
			const left = Math.max(viewport.left, region.left);
			const right = Math.min(viewport.left + viewport.width, region.right);
			if (right > left) available = { ...viewport, left, width: right - left };
		}
		const zoom = DOM.getDomNodeZoomLevel(this.element);
		// Measure after constraining the surface in its own CSS pixels. Client rects already include zoom.
		this.element.style.setProperty('--ash-context-view-viewport-width', `${available.width / zoom}px`);
		this.element.style.setProperty('--ash-context-view-viewport-height', `${viewport.height / zoom}px`);
		const bounds = this.element.getBoundingClientRect();
		// The shield covers the viewport. Recompute the button hole when its scroll host moves.
		const trigger = options.dropdownTrigger;
		if (this.pointerShield && trigger?.ownerDocument === this.element.ownerDocument) {
			const rect = trigger.getBoundingClientRect();
			const left = rect.left / zoom;
			const top = rect.top / zoom;
			const right = rect.right / zoom;
			const bottom = rect.bottom / zoom;
			this.pointerShield.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px ${top}px)`;
		}
		const rightGap = this.menuRegion?.rightGap;
		const gap = (options.gap ?? rightGap ?? 0) * zoom;
		const besideRegion = region && rightGap !== undefined && options.anchorAxisAlignment === undefined
			&& region.right + gap + bounds.width <= available.left + available.width;
		const horizontal = options.horizontalAnchor?.getBoundingClientRect() ?? anchor;
		// When neither side fits, open against the trigger row within the parent menu's column.
		const stacked = this.menuRegion?.containInline && options.horizontalAnchor && options.anchorAxisAlignment === AnchorAxisAlignment.Horizontal
			&& horizontal.left - gap - bounds.width < available.left
			&& horizontal.left + horizontal.width + gap + bounds.width > available.left + available.width;
		// Only side-by-side menus need the surface inset for row alignment.
		let top = anchor.top;
		if (!stacked && options.anchorAxisAlignment === AnchorAxisAlignment.Horizontal) {
			const { alignBottomTo, alignTopTo } = options;
			if (alignBottomTo) {
				const rowBottom = alignBottomTo.getBoundingClientRect().bottom - bounds.top + options.content.scrollTop * zoom;
				top += anchor.height - rowBottom;
			} else if (alignTopTo) {
				top -= alignTopTo.getBoundingClientRect().top - bounds.top + options.content.scrollTop * zoom;
			}
		}
		const anchorRect = { left: horizontal.left, top, width: besideRegion ? region.right - horizontal.left : horizontal.width, height: anchor.height };
		let axis = options.anchorAxisAlignment;
		let alignment = region && !options.horizontalAnchor ? AnchorAlignment.Auto : options.anchorAlignment;
		let preferred = options.anchorPosition;
		if (stacked) {
			axis = AnchorAxisAlignment.Vertical;
			alignment = AnchorAlignment.Left;
			preferred = AnchorPosition.Above;
		} else if (besideRegion) {
			axis = AnchorAxisAlignment.Horizontal;
			alignment = AnchorAlignment.Left;
			preferred = AnchorPosition.Below;
		}
		const result = layout2d(available, bounds, anchorRect, {
			anchorAlignment: alignment, alignmentRegion: region, anchorPosition: preferred, anchorAxisAlignment: axis, gap,
		});
		const titlebar = getVisibleWCOTitlebarAreaRect(targetWindow);
		const controls = titlebar && {
			x: titlebar.x - viewport.left, y: titlebar.y - viewport.top,
			width: titlebar.width, height: titlebar.height,
		};
		const adjusted = avoidWindowControlsOverlay(controls, viewport, bounds, result);
		const position = alignViewToDevicePixels(adjusted, viewport, bounds, anchorRect,
			targetWindow.devicePixelRatio * (targetWindow.visualViewport?.scale ?? 1), controls);
		this.element.classList.toggle(
			'ash-context-view-above',
			result.anchorPosition === AnchorPosition.Above,
		);
		this.element.classList.toggle(
			'ash-context-view-below',
			result.anchorPosition === AnchorPosition.Below,
		);
		this.element.classList.toggle(
			'ash-context-view-align-right',
			result.anchorAlignment === AnchorAlignment.Right,
		);
		this.element.classList.toggle(
			'ash-context-view-align-left',
			result.anchorAlignment === AnchorAlignment.Left,
		);
		this.element.classList.toggle(
			'ash-context-view-align-center',
			result.anchorAlignment === AnchorAlignment.Center,
		);
		if (result.anchorAlignment === AnchorAlignment.Center && axis !== AnchorAxisAlignment.Horizontal) {
			this.element.style.setProperty('--ash-context-view-anchor-offset', `${(anchor.left + anchor.width / 2 - position.left) / zoom}px`);
		} else {
			this.element.style.removeProperty('--ash-context-view-anchor-offset');
		}
		this.element.classList.toggle(
			'ash-context-view-axis-horizontal',
			axis === AnchorAxisAlignment.Horizontal,
		);
		this.element.style.left = `${position.left / zoom}px`;
		this.element.style.top = `${position.top / zoom}px`;
	}

	hide(
		reason: ContextViewHideReason = ContextViewHideReason.Programmatic,
	): void {
		const skipAnimation = this.isDisposed || reason === ContextViewHideReason.Replaced ||
			reason === ContextViewHideReason.AnchorRemoved || reason === ContextViewHideReason.WindowBlur;
		if (this.closing.value) {
			if (skipAnimation) this.closing.clear();
			return;
		}
		const options = this.options;
		if (!options) return;
		// Removing content loses its active element; a newer view or modal owns its own focus.
		const activeElement = DOM.getActiveElement(this.element.ownerDocument);
		// Related hosts such as submenus delegate focus return even when mounted outside this DOM.
		const shouldRestoreFocus = this.restoreFocusTo && reason !== ContextViewHideReason.WindowBlur &&
			!isTargetInAnotherModal(activeElement, this.element) &&
			((isTopmostContextView(this) && isAncestorOfActiveElement(this.element)) ||
				(activeElement !== null && this.containsRelatedTarget(activeElement)));
		const rendered = this.rendered.clearAndLeak();
		const animation = !skipAnimation && !this.hostPlacement && this.element.isConnected &&
			this.element.style.visibility !== 'hidden' ? options.closeAnimation : undefined;
		this.options = undefined;
		this.hostPlacement = false;
		this.menuRegion = undefined;
		this.pointerShield?.remove();
		this.pointerShield = undefined;
		unregisterVisibleContextView(this);
		this.visibleListeners.clear();
		const restoreFocusTo = this.restoreFocusTo;
		this.restoreFocusTo = undefined;
		const closing = animation && this.startCloseAnimation(animation, rendered);
		if (!closing) this.reset();
		try {
			if (
				shouldRestoreFocus &&
				restoreFocusTo &&
				isFocusable(restoreFocusTo)
			) {
				restoreFocus(restoreFocusTo, reason === ContextViewHideReason.OutsidePointer ? false : undefined);
			}
		} finally {
			try {
				options.onHide?.(reason, closing?.isDisposed ? undefined : closing);
			} finally {
				try {
					if (!closing) rendered?.dispose();
				} finally {
					this._onDidHide.fire(reason);
				}
			}
		}
	}

	private startCloseAnimation(animation: IContextViewCloseAnimation, rendered: IDisposable | undefined): DisposableStore | undefined {
		if (animation.duration <= 0 || !hasRequiredAncestorClasses(this.element, animation.requiredAncestorClasses) || isReducedMotion(this.element)) {
			return undefined;
		}
		// Reset the shared host before disposing a rendering that may open a successor.
		const lifetime = this.closing.value = new DisposableStore();
		lifetime.add(rendered);
		const resources = lifetime.add(new DisposableStore());
		lifetime.add(toDisposable(() => {
			this.element.classList.remove(animation.className);
			this.element.style.removeProperty(closeAnimationDurationVariable);
			this.element.inert = false;
			this.reset();
		}));
		lifetime.add(disposableWindowTimeout(DOM.getWindow(this.element), () => this.closing.clear(), animation.duration));
		this.element.style.setProperty(closeAnimationDurationVariable, `${animation.duration}ms`);
		this.element.classList.add(animation.className);
		this.element.inert = true;
		return resources;
	}

	private reset(): void {
		this.overlay.clear();
		this.element.hidden = true;
		DOM.reset(this.element);
		this.element.style.removeProperty('--ash-context-view-layer');
	}
}

/** All measurements are client rectangles, including any CSS zoom on the popup and anchor. */
function alignViewToDevicePixels(
	position: IWindowControlsOverlayPosition,
	viewport: IRectangle,
	view: ISize,
	anchor: IRectangle,
	pixelRatio: number,
	controls: IWindowControlsOverlayTitlebarRect | undefined,
): IWindowControlsOverlayPosition {
	const left = snapAxis(position.left, view.width, anchor.left, anchor.width, viewport.left, viewport.width, pixelRatio);
	const top = snapAxis(position.top, view.height, anchor.top, anchor.height, viewport.top, viewport.height, pixelRatio);
	const aligned = { left, top };
	// Rounding one edge back into a native control must not undo alignment on the other axis.
	const clear = (candidate: IWindowControlsOverlayPosition) => avoidWindowControlsOverlay(controls, viewport, view, candidate) === candidate;
	if (controls && !clear(aligned)) {
		const horizontal = { left, top: position.top };
		const vertical = { left: position.left, top };
		return clear(horizontal) ? horizontal : clear(vertical) ? vertical : position;
	}
	return aligned;
}

function snapAxis(
	start: number, size: number, anchorStart: number, anchorSize: number,
	origin: number, extent: number, ratio: number,
): number {
	const epsilon = 0.001;
	const end = start + size;
	const anchorEnd = anchorStart + anchorSize;
	const before = end <= anchorStart + epsilon;
	const beside = before || start >= anchorEnd - epsilon;
	const trailing = Math.abs(end - anchorEnd) <= epsilon && Math.abs(start - anchorStart) > epsilon;
	// Above, to the left, or flush with the far edge, align the edge touching the anchor.
	// The painted size is itself a whole number of device pixels.
	const pixel = before || (!beside && trailing)
		? Math.round((end - origin) * ratio) - Math.round(size * ratio)
		: Math.round((start - origin) * ratio);
	const limit = (extent - size) * ratio;
	if (pixel >= 0 && pixel <= limit + epsilon) return origin + pixel / ratio;
	// A side-by-side popup has no room to round towards its anchor without covering it.
	if (beside || limit < 0) return start;
	return origin + (pixel < 0 ? 0 : Math.floor(limit)) / ratio;
}

function registerVisibleContextView(contextView: ContextView): void {
	const ownerDocument = contextView.element.ownerDocument;
	const stack = visibleContextViews.get(ownerDocument);
	if (stack) stack.push(contextView);
	else visibleContextViews.set(ownerDocument, [contextView]);
}

function unregisterVisibleContextView(contextView: ContextView): void {
	const ownerDocument = contextView.element.ownerDocument;
	const stack = visibleContextViews.get(ownerDocument);
	if (!stack) return;
	const index = stack.lastIndexOf(contextView);
	if (index >= 0) stack.splice(index, 1);
	if (stack.length === 0) visibleContextViews.delete(ownerDocument);
}

function isTopmostContextView(contextView: ContextView): boolean {
	const stack = visibleContextViews.get(contextView.element.ownerDocument);
	return stack?.[stack.length - 1] === contextView;
}

/** A modal above the anchored view owns its focus, clicks and Escape until it closes. */
function isTargetInAnotherModal(target: EventTarget | null, view: HTMLElement): boolean {
	if (!DOM.isNode(target)) return false;
	const modal = DOM.closestAcrossShadowRoots(DOM.isElement(target) ? target : target.parentElement, 'dialog:modal');
	return !!modal && !DOM.isComposedAncestor(view, modal);
}

function anchorContains(anchor: ContextViewAnchor, target: Node): boolean {
	return DOM.isElement(anchor) && DOM.isComposedAncestor(target, anchor);
}
