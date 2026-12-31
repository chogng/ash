import '../edgeFade.css';
import edgeFadeCSS from '../edgeFade.css?inline';
import './menu.css';
import menuCSS from './menu.css?inline';
import buttonCSS from '../button/button.css?inline';
import actionbarCSS from '../actionbar/actionbar.css?inline';
import iconlabelCSS from '../iconlabel/iconlabel.css?inline';
import iconCSS from '../lxicons/lxicon.css?inline';
import keybindingLabelCSS from '../keybindinglabel/keybindinglabel.css?inline';
import contextviewCSS from '../contextview/contextview.css?inline';
import type { Button, IButtonStyles } from '../button/button.js';
import type { IKeybindingLabelStyles } from '../keybindinglabel/keybindinglabel.js';
import { getActionForAltMode, type IAction, type IActionRunner, Separator, SubmenuAction } from '../../../common/actions.js';
import { RunOnceScheduler } from '../../../common/async.js';
import { onUnexpectedError } from '../../../common/errors.js';
import { addDisposableListener, isComposedAncestor, isElement, isNode, h, ModifierKeyEmitter, getActiveElement, getShadowRoot, getWindow, SafeTriangle } from '../../dom.js';
import { createStyleSheet } from '../../domStylesheets.js';
import { isModifierKey } from '../../keyboardEvent.js';
import { Keybinding, logicalKey, matchesResolvedChord, resolveKeybinding, ResolvedKeybinding } from '../../../common/keybindings.js';
import { isMacintosh } from '../../../common/platform.js';
import { type IDisposable, MutableDisposable, toDisposable } from '../../../common/lifecycle.js';
import { Scrollable } from '../../../common/scrollable.js';
import { observeResize } from '../../observer.js';
import { disposableWindowTimeout, scheduleAtNextAnimationFrame } from '../../scheduler.js';
import { Lxicon } from '../../../common/lxicons.js';
import type { Icon } from '../../../common/icon.js';
import { URI } from '../../../common/uri.js';
import { ActionBar, prepareActions } from '../actionbar/actionbar.js';
import { ActionViewItem, SeparatorActionViewItem, type ActionViewItemOptions } from '../actionbar/actionViewItems.js';
import { AnchorAlignment, AnchorAxisAlignment, AnchorPosition, ContextView, ContextViewFocusRestore, ContextViewHideReason } from '../contextview/contextview.js';
import { getHoverDelegate, HoverHideDelay, HoverPointerGracePeriod } from '../hover/hoverDelegate.js';
import { appendIcon, getWindowIcon } from '../lxicons/lxicon.js';
import { KeybindingLabel } from '../keybindinglabel/keybindinglabel.js';

export interface MenuActionViewItemOptions extends ActionViewItemOptions {
	/** A search row can replace its sibling results while retaining its own action and focus. */
	readonly setMenuActions?: (actions: readonly IAction[]) => void;
	/** Independent row operations; they execute without selecting the parent menu item. */
	readonly inlineActions?: readonly IAction[];
	readonly getIcon?: (action: IAction) => Icon | URI | undefined;
	readonly menuStyles?: IMenuStyles;
	readonly submenuOptions?: IMenuOptions;
	readonly enableMnemonics?: boolean;
	readonly useEventAsContext?: boolean;
	readonly keybindingLabelStyles?: IKeybindingLabelStyles;
	readonly ariaDescription?: string;
	readonly tooltip?: string;
	readonly onDidSelect?: () => void;
	readonly submenuLayer?: number;
	readonly contextViewContainer?: HTMLElement | ShadowRoot;
	readonly keybinding?: ResolvedKeybinding;
	readonly getKeyBinding?: (
		action: IAction,
	) => ResolvedKeybinding | undefined;
	readonly checkedActionRepresentation?: 'radio' | 'checkbox';
	/** Controls the visual checkmark while retaining the checked state for assistive technology. */
	readonly checkmark?: 'visible' | 'hidden';
	readonly onWillOpenSubmenu?: (item: ActionViewItem) => void;
}

interface MenuItemHostOptions extends MenuActionViewItemOptions {
	readonly onExpandInline?: (item: SubmenuMenuActionViewItem, selectFirst: boolean) => void;
	readonly onInvalidFocus?: () => void;
	readonly onDidChangeIconColumn?: () => void;
}

/** Menus project one action, selected from current modifiers, into a stable control. */
abstract class MenuButtonActionViewItem extends ActionViewItem {
	private readonly shortcut = this._register(new MutableDisposable<KeybindingLabel>());
	private readonly localBinding?: ResolvedKeybinding;
	private shortcutValue: ResolvedKeybinding | undefined;
	private renderedLabel: string | undefined;
	private renderedLabelDescription: string | undefined;
	private renderedMenuDescription: string | undefined;
	private renderedAriaDescription: string | undefined;
	private groupHeader?: HTMLElement;
	private hint: HTMLElement | undefined;
	private renderedClass: string | undefined;
	private renderedIcon: Icon | URI | undefined;
	private actionIcon: HTMLElement | undefined;
	protected readonly iconPlacement: NonNullable<IMenuOptions['iconPlacement']>;
	protected iconSlot: HTMLElement | undefined;
	protected button!: Button;

	constructor(action: IAction, protected readonly menuOptions: MenuItemHostOptions = {}) {
		super(action, menuOptions);
		this.iconPlacement = menuOptions.submenuOptions?.iconPlacement ?? 'leading';
		if (action.menuShortcut) {
			const binding = resolveKeybinding(Keybinding.single(logicalKey(action.menuShortcut)));
			this.localBinding = isMacintosh && action.menuShortcut === 'Backspace'
				? new ResolvedKeybinding([{ ...binding.chords[0]!, label: '⌫' }], binding.operatingSystem)
				: binding;
		}
	}

	abstract runAction(event?: MouseEvent | KeyboardEvent): unknown;

	override focus(): void { this.button.focus(); }

	override setTabbable(tabbable: boolean): void {
		this.button.element.tabIndex = tabbable ? 0 : -1;
	}

	get reservesIconColumn(): boolean {
		return (this.iconSlot?.childElementCount ?? 0) > 0;
	}

	setGroupHeader(header: HTMLElement | undefined): void {
		if (this.groupHeader === header) return;
		this.groupHeader = header;
		this.updateAriaDescription();
	}

	private updateAriaDescription(): void {
		const button = this.button.element;
		const description = this.renderedAriaDescription;
		// aria-describedby takes precedence over aria-description. Preserve the row's own hint too.
		if (this.groupHeader && !description) button.setAttribute('aria-describedby', this.groupHeader.id);
		else button.removeAttribute('aria-describedby');
		if (description) button.setAttribute('aria-description', this.groupHeader ? `${this.groupHeader.textContent}, ${description}` : description);
		else button.removeAttribute('aria-description');
	}

	protected createIconSlot(placement: 'leading' | 'trailing'): HTMLElement {
		const button = this.button.element;
		const slot = h(button.ownerDocument, 'span', {
			className: `ash-menu-${placement}-slot`,
			attributes: { 'aria-hidden': 'true' },
		});
		if (placement === 'trailing') button.append(slot);
		else button.prepend(slot);
		return slot;
	}

	override render(container: HTMLElement): void {
		this.button = this.createButton(container, {
			label: this.action.label,
			ariaLabel: this.action.label,
			title: this.menuOptions.tooltip,
			enabled: this.action.enabled,
			onClick: event => this.runAction(event),
		});
		const refresh = (): void => {
			const reserved = this.reservesIconColumn;
			if (this.update()) this.menuOptions.onInvalidFocus?.();
			if (reserved !== this.reservesIconColumn) this.menuOptions.onDidChangeIconColumn?.();
		};
		if (this.action.onDidChange) this._register(this.action.onDidChange(refresh));
		if (this.action.alt?.onDidChange) this._register(this.action.alt.onDidChange(refresh));
		const targetWindow = container.ownerDocument.defaultView;
		if (targetWindow && this.action.alt) {
			this._register(ModifierKeyEmitter.getInstance(targetWindow).event(refresh));
		}
	}

	protected get displayedAction(): IAction {
		if (!this.action.alt) return this.action;
		const targetWindow = this.button.element.ownerDocument.defaultView;
		return getActionForAltMode(this.action, targetWindow ? ModifierKeyEmitter.getInstance(targetWindow).keyStatus : {});
	}

	get mnemonic(): string | undefined {
		return this.menuOptions.enableMnemonics ? parseMenuLabel(this.displayedAction.label).mnemonic : undefined;
	}

	matchesShortcut(event: KeyboardEvent): boolean {
		if (this.localBinding && this.displayedAction === this.action) {
			return !event.repeat && matchesResolvedChord(this.localBinding.chords[0]!, event);
		}
		return this.mnemonic === event.key.toLocaleLowerCase();
	}

	update(): boolean {
		const action = this.displayedAction;
		const lostFocus = !action.enabled && getActiveElement(this.button.element.ownerDocument) === this.button.element;
		this.button.enabled = action.enabled;
		this.button.element.classList.toggle('ash-menu-destructive-action', action.destructive === true);
		const parsed = parseMenuLabel(action.label, this.menuOptions.enableMnemonics === true);
		if (this.renderedLabel !== action.label || this.renderedLabelDescription !== action.labelDescription
			|| this.renderedMenuDescription !== action.menuDescription) {
			this.button.setLabel(parsed.label, action.menuDescription ?? action.labelDescription);
			this.button.element.classList.toggle('ash-menu-detail-row', !!action.menuDescription);
			this.button.element.setAttribute('aria-label', action.labelDescription ? `${parsed.label} ${action.labelDescription}` : parsed.label);
			const label = this.button.element.querySelector<HTMLElement>('.ash-button-label');
			if (label && this.menuOptions.enableMnemonics && parsed.index !== undefined) {
				const key = h(label.ownerDocument, 'u');
				key.textContent = parsed.label[parsed.index]!;
				label.replaceChildren(parsed.label.slice(0, parsed.index), key, parsed.label.slice(parsed.index + 1));
			}
			this.renderedLabel = action.label;
			this.renderedLabelDescription = action.labelDescription;
			this.renderedMenuDescription = action.menuDescription;
		}
		const hint = action.menuHint;
		this.updateHint(hint);
		const description = this.menuOptions.ariaDescription ?? action.menuDescription ?? hint;
		if (description !== this.renderedAriaDescription) {
			this.renderedAriaDescription = description;
			this.updateAriaDescription();
		}
		const shortcut = (action === this.action && action.menuShortcut) || this.mnemonic;
		if (shortcut) this.button.element.setAttribute('aria-keyshortcuts', shortcut);
		else this.button.element.removeAttribute('aria-keyshortcuts');
		const iconSource = this.iconSlot ? this.menuOptions.getIcon?.(action) ?? action.icon : undefined;
		if (this.renderedIcon !== iconSource) {
			this.actionIcon?.remove();
			this.actionIcon = undefined;
			// A submenu with trailing icons reserves its only slot for the arrow.
			if (this.iconSlot && iconSource) {
				const icon = this.actionIcon = h(this.button.element.ownerDocument, 'span', { className: 'ash-menu-action-icon' });
				if (URI.isUri(iconSource)) {
					const image = h(icon.ownerDocument, 'img');
					image.alt = '';
					image.src = iconSource.toString();
					icon.append(image);
				} else appendIcon(iconSource, icon);
				this.iconSlot.prepend(icon);
			}
			this.renderedIcon = iconSource;
		}
		if (this.actionIcon) this.actionIcon.style.color = action.iconColor ?? '';
		if (this.renderedClass !== action.class) {
			for (const name of this.renderedClass?.split(/\s+/).filter(Boolean) ?? []) this.button.element.classList.remove(name);
			for (const name of action.class?.split(/\s+/).filter(Boolean) ?? []) this.button.element.classList.add(name);
			this.renderedClass = action.class;
		}
		return lostFocus;
	}

	private updateHint(value: string | undefined): void {
		if (this.hint?.textContent === value) return;
		const button = this.button.element;
		if (value) {
			if (!this.hint) {
				this.hint = h(button.ownerDocument, 'span', { className: 'ash-menu-hint' });
				button.append(this.hint);
			}
			this.hint.textContent = value;
		} else {
			this.hint?.remove();
			this.hint = undefined;
		}
	}

	protected updateKeybinding(action: IAction): void {
		const keybinding = action === this.action && this.localBinding ? this.localBinding
			: action.keybinding ?? (this.menuOptions.getKeyBinding ? this.menuOptions.getKeyBinding(action)
				: action === this.action ? this.menuOptions.keybinding : undefined);
		if (this.shortcutValue !== keybinding) {
			this.shortcut.clear();
			if (keybinding) {
				const label = this.shortcut.value = new KeybindingLabel(this.button.element, {
					...this.menuOptions.keybindingLabelStyles, keybinding,
				});
				label.element.classList.add('ash-menu-keybinding');
				if (keybinding === this.localBinding) label.element.setAttribute('aria-hidden', 'true');
			}
			this.shortcutValue = keybinding;
		}
	}
}

/** Runnable menu action with live checked, shortcut and alternative presentation. */
export class MenuActionViewItem extends MenuButtonActionViewItem {
	private checkSlot: HTMLElement | undefined;
	private checkIcon: HTMLElement | undefined;
	private badge: HTMLElement | undefined;
	private rowActions: ActionBar | undefined;

	override setActionContext(context: unknown): void {
		super.setActionContext(context);
		if (this.rowActions) this.rowActions.context = context;
	}

	override setTabbable(tabbable: boolean): void {
		super.setTabbable(tabbable);
		this.rowActions?.setFocusable(tabbable);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if (this.iconPlacement !== 'none') {
			this.iconSlot = this.createIconSlot(this.iconPlacement === 'trailing' ? 'trailing' : 'leading');
		}
		if (this.menuOptions.checkmark !== 'hidden') {
			this.checkSlot = this.iconPlacement === 'leading-with-trailing-check' || this.iconPlacement === 'none'
				? this.createIconSlot('trailing') : this.iconSlot;
		}
		if (this.menuOptions.inlineActions?.length) {
			container.classList.add('has-inline-actions');
			this.button.element.style.setProperty('--ash-menu-row-action-count', String(this.menuOptions.inlineActions.length));
			const actions = this.rowActions = this._register(new ActionBar(container, {
				actions: this.menuOptions.inlineActions,
				ariaLabel: this.action.label,
				actionRunner: this.actionRunner,
				tabNavigation: 'each-action',
				actionViewItemOptions: { buttonStyles: this.menuOptions.buttonStyles, iconOnly: true },
			}));
			actions.context = this.actionContext;
			actions.domNode.classList.add('ash-menu-row-actions', 'ash-fade-actions');
		}
		this.update();
	}

	override update(): boolean {
		const lostFocus = super.update();
		const action = this.displayedAction;
		this.button.checked = action.checked;
		this.button.element.removeAttribute('aria-pressed');
		const checked = action.checked !== undefined;
		this.button.element.setAttribute('role', checked
			? this.menuOptions.checkedActionRepresentation === 'radio' ? 'menuitemradio' : 'menuitemcheckbox'
			: 'menuitem');
		if (checked) this.button.element.setAttribute('aria-checked', String(action.checked));
		else this.button.element.removeAttribute('aria-checked');
		const slot = this.checkSlot;
		if (slot) {
			const placement = this.iconPlacement === 'leading' ? 'leading' : 'trailing';
			slot.classList.toggle(`ash-menu-${placement}-check`, checked);
			if (checked) {
				this.checkIcon ??= appendIcon(getWindowIcon(slot.ownerDocument, Lxicon.check, Lxicon.checkLarge), slot);
			} else {
				this.checkIcon?.remove();
				this.checkIcon = undefined;
			}
		}
		if (action.badge && !this.badge) {
			this.badge = h(this.button.element.ownerDocument, 'span', { className: 'ash-menu-badge' });
			this.button.element.append(this.badge);
		}
		if (this.badge) {
			this.badge.textContent = action.badge ?? '';
			this.badge.hidden = !action.badge;
		}
		this.updateKeybinding(action);
		return lostFocus;
	}

	override runAction(event?: MouseEvent | KeyboardEvent): unknown {
		const targetWindow = this.button.element.ownerDocument.defaultView;
		const action = getActionForAltMode(this.action, event ?? (this.action.alt && targetWindow ? ModifierKeyEmitter.getInstance(targetWindow).keyStatus : {}));
		if (!action.enabled) return;
		try {
			return this.runActionWithContext(action, this.menuOptions.useEventAsContext ? event : this.actionContext);
		} finally {
			this.menuOptions.onDidSelect?.();
		}
	}
}

/** Menu view item that owns the nested Menu for a submenu action. */
export class SubmenuMenuActionViewItem extends MenuButtonActionViewItem {
	private readonly submenuAction: SubmenuAction;
	private readonly onDidSelect: (() => void) | undefined;
	private readonly submenuLayer: number;
	private readonly contextViewContainer: HTMLElement | ShadowRoot | undefined;
	private readonly getKeyBinding:
		| ((action: IAction) => ResolvedKeybinding | undefined)
		| undefined;
	private readonly onWillOpenSubmenu: ((item: ActionViewItem) => void) | undefined;
	private readonly showScheduler = this._register(new RunOnceScheduler(() => {
		if (this.pointerInside) this.open(false);
	}, 250));
	private readonly hideScheduler = this._register(new RunOnceScheduler(() => {
		const activeElement = getActiveElement(this.button.element.ownerDocument);
		if (this.ownsTrigger(activeElement) || (isNode(activeElement) && this.contains(activeElement))) return;
		this.close();
	}, 750));
	private contextView: ContextView | undefined;
	private menu: Menu | undefined;
	private loadVersion = 0;
	private pointerInside = false;
	private lastPointerPosition: { x: number; y: number; } | undefined;

	constructor(
		action: SubmenuAction,
		private readonly options: MenuActionViewItemOptions & { readonly expandInline?: boolean; } = {},
	) {
		super(action, options);
		this.submenuAction = action;
		this.onDidSelect = options.onDidSelect;
		this.submenuLayer = options.submenuLayer ?? 20;
		this.contextViewContainer = options.contextViewContainer;
		this.getKeyBinding = options.getKeyBinding;
		this.onWillOpenSubmenu = options.onWillOpenSubmenu;
	}

	/** A static list can replace its disclosure row without opening another popup. */
	private get expandsInline(): boolean {
		return !!this.options.expandInline && !!this.menuOptions.onExpandInline && !this.submenuAction.loadActions && this.submenuAction.actions.length > 0;
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if (this.iconPlacement === 'leading' || this.iconPlacement === 'leading-with-trailing-check') {
			this.iconSlot = this.createIconSlot('leading');
		}
		const ownerDocument = container.ownerDocument;
		if (
			this.contextViewContainer &&
			this.contextViewContainer.ownerDocument !== ownerDocument
		) {
			throw new Error('Context view container belongs to another document');
		}
		this.button.element.setAttribute('role', 'menuitem');
		this.button.element.classList.add('ash-submenu-trigger');
		if (!this.expandsInline) this.button.element.setAttribute('aria-haspopup', 'menu');
		this.button.element.setAttribute('aria-expanded', 'false');
		const indicator = h(ownerDocument, 'span');
		indicator.className = this.iconPlacement === 'leading' ? 'ash-submenu-indicator' : 'ash-submenu-indicator ash-menu-trailing-slot';
		indicator.setAttribute('aria-hidden', 'true');
		appendIcon(this.expandsInline
			? getWindowIcon(ownerDocument, Lxicon.chevronDownCompact, Lxicon.chevronDown)
			: getWindowIcon(ownerDocument, Lxicon.chevronRightCompact, Lxicon.chevronRight), indicator);
		this.button.element.append(indicator);
		this._register(addDisposableListener(container, 'mouseenter', (event) => {
			this.lastPointerPosition = { x: event.clientX, y: event.clientY };
		}));
		this._register(addDisposableListener(container, 'mousemove', (event) => {
			const previous = this.lastPointerPosition;
			// Some input paths report zero deltas, so compare positions before ignoring movement.
			const moved = Boolean(
				event.movementX || event.movementY ||
				(previous && (previous.x !== event.clientX || previous.y !== event.clientY))
			);
			this.lastPointerPosition = { x: event.clientX, y: event.clientY };
			if (moved) this.openFromPointer();
		}));
		this._register(addDisposableListener(container, 'mouseleave', () => {
			this.pointerInside = false;
			this.lastPointerPosition = undefined;
			this.showScheduler.cancel();
		}));
		this._register(addDisposableListener(container, 'focusout', () => this.hideScheduler.schedule()));
		this._register(addDisposableListener(container, 'focusin', () => this.hideScheduler.cancel()));
		this.update();
	}

	override get reservesIconColumn(): boolean {
		return this.iconPlacement === 'trailing' || super.reservesIconColumn;
	}

	override runAction(): void {
		this.open();
	}

	updatePointerFocus(onTrigger: boolean, delay?: number): void {
		if (onTrigger) this.hideScheduler.cancel();
		else if (delay !== undefined || !this.hideScheduler.isScheduled()) this.hideScheduler.schedule(delay);
	}

	getOpenSubmenuElement(): HTMLElement | undefined {
		return this.isExpanded ? this.contextView?.element : undefined;
	}

	private openFromPointer(): void {
		if (this.pointerInside || !this.action.enabled) return;
		this.pointerInside = true;
		const delay = this.options.submenuOptions?.submenuHoverDelay;
		if (delay === 0) this.open(false);
		else this.showScheduler.schedule(delay ?? getHoverDelegate().submenuHoverDelay);
	}

	open(selectFirst = true): void {
		if (!this.button) return;
		if (this.expandsInline) {
			this.menuOptions.onExpandInline?.(this, selectFirst);
			return;
		}
		// ActionBar renders detached rows. Resolve the host after the trigger has joined its tree.
		const trigger = this.button.element;
		const sharedView = this.options.submenuOptions?.submenuContextView;
		if (!this.contextView) {
			this.contextView = sharedView ?? this._register(new ContextView(
				this.contextViewContainer ?? trigger.closest('.ash-context-view')?.parentElement ??
				getShadowRoot(trigger) ?? trigger.closest<HTMLElement>('dialog, [data-color-scheme]') ?? trigger.ownerDocument.body,
			));
			if (sharedView) this._register(toDisposable(() => this.close()));
			else this._register(this.contextView.onDidHide(reason => this.onSubmenuHidden(reason)));
			this._register(addDisposableListener(this.contextView.element, 'focusout', () => this.hideScheduler.schedule()));
			this._register(addDisposableListener(this.contextView.element, 'focusin', () => this.hideScheduler.cancel()));
		}
		// Build only the requested level instead of eagerly traversing the action graph.
		if (!this.menu) {
			const host = sharedView ? h(this.button.element.ownerDocument, 'div') : this.contextView.element;
			this.menu = this._register(new Menu(host, this.submenuAction.actions, {
				...this.options.submenuOptions,
				buttonStyles: this.options.buttonStyles,
				keybindingLabelStyles: this.options.keybindingLabelStyles,
				contextViewContainer: this.contextViewContainer,
				layer: this.submenuLayer,
				getKeyBinding: this.getKeyBinding,
				actionRunner: this.actionRunner,
				context: this.actionContext,
				ariaLabel: cleanMnemonic(this.action.label),
				className: this.options.submenuOptions?.submenuClassName,
				iconPlacement: this.options.submenuOptions?.submenuIconPlacement ?? this.iconPlacement,
				submenuHoverDelay: undefined,
				submenuContextView: undefined,
				submenuIds: new Set([...(this.options.submenuOptions?.submenuIds ?? []), this.action.id]),
				onDidSelect: () => {
					this.close();
					this.button.focus();
					this.onDidSelect?.();
				},
			}, this.options.menuStyles ?? unthemedMenuStyles));
			if (this.options.submenuOptions?.tabLeavesSubmenu) {
				this._register(addDisposableListener(this.menu.getContainer(), 'keydown', event => {
					if (event.key !== 'Tab' || event.isComposing || event.defaultPrevented) return;
					this.close();
					// Resume native tab navigation from the trigger in its parent DOM order.
					this.button.focus();
					event.stopPropagation();
				}, true));
			}
			this._register(this.menu.onDidCancel(() => {
				this.close();
				this.button.focus();
			}));
		}
		this.showScheduler.cancel();
		if (!this.isExpanded) {
			const loadActions = this.submenuAction.loadActions;
			if (loadActions) this.menu.setActions(this.submenuAction.actions);
			const content = this.menu.getContainer();
			const rowSelector = ':scope > .ash-action-view-item > :is(.ash-button, .ash-input-box)';
			const alignBottom = this.options.submenuOptions?.submenuVerticalAlignment === 'bottom';
			const gap = parseFloat(getWindow(trigger).getComputedStyle(trigger).getPropertyValue('--ash-menu-submenu-gap'));
			this.onWillOpenSubmenu?.(this);
			const shown = this.contextView.show({
				anchor: trigger,
				horizontalAnchor: ContextView.getContainingMenu(trigger)?.element,
				content,
				anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
				// Resolve the alignment row at layout time because loading can replace it.
				get alignTopTo() {
					return alignBottom ? undefined : content.querySelector(rowSelector) ?? undefined;
				},
				get alignBottomTo() {
					if (!alignBottom) return undefined;
					const rows = content.querySelectorAll(rowSelector);
					return rows[rows.length - 1];
				},
				// Nested menus align to the parent row; vertical direction positions the MenuBar popup.
				anchorAlignment: AnchorAlignment.Left,
				anchorPosition: (this.options.submenuOptions?.expandDirection?.horizontal ??
					(this.options.submenuOptions?.anchorAlignment === AnchorAlignment.Right ? HorizontalDirection.Left : HorizontalDirection.Right)) === HorizontalDirection.Left
					? AnchorPosition.Above : AnchorPosition.Below,
				gap: Number.isFinite(gap) ? gap : 2,
				presentation: 'menu',
				// The root menu's shield must leave every level of the menu reachable.
				blockOutsidePointer: false,
				layer: this.submenuLayer,
				focusRestore: ContextViewFocusRestore.None,
				isTargetWithin: (target) => this.menu?.contains(target) ?? false,
				onEscape: () => this.menu?.collapseInline() ?? false,
				onHide: this.options.submenuOptions?.submenuContextView ? reason => this.onSubmenuHidden(reason) : undefined,
			});
			if (!shown) return;
			this.button.element.setAttribute('aria-expanded', 'true');
			if (loadActions) {
				const menu = this.menu;
				const version = ++this.loadVersion;
				void loadActions().then(actions => {
					if (version !== this.loadVersion || !this.isExpanded) return;
					const hadFocus = menu.isFocused();
					menu.setActions(actions);
					this.contextView?.layout();
					if (hadFocus) menu.focusFirst();
				}, error => {
					if (version !== this.loadVersion || !this.isExpanded) return;
					this.close();
					this.button.focus();
					onUnexpectedError(error);
				});
			}
		}
		if (selectFirst) this.menu.focusFirst();
	}

	override setActionContext(context: unknown): void {
		super.setActionContext(context);
		if (this.menu) this.menu.context = context;
	}

	override get actionRunner(): IActionRunner | undefined { return super.actionRunner; }
	override set actionRunner(runner: IActionRunner | undefined) {
		super.actionRunner = runner;
		if (runner && this.menu) this.menu.actionRunner = runner;
	}

	close(): void {
		this.showScheduler.cancel();
		this.hideScheduler.cancel();
		if (!this.options.submenuOptions?.submenuContextView || this.isExpanded) { this.contextView?.hide(); }
	}

	private onSubmenuHidden(reason: ContextViewHideReason): void {
		this.loadVersion++;
		this.showScheduler.cancel();
		this.hideScheduler.cancel();
		this.menu?.closeSubmenus();
		this.button.element.setAttribute('aria-expanded', 'false');
		if (reason === ContextViewHideReason.Escape) this.button.focus();
	}

	get isExpanded(): boolean {
		return this.contextView?.visible === true && (!this.options.submenuOptions?.submenuContextView ||
			(!!this.menu && this.contextView.element.contains(this.menu.getContainer())));
	}

	override update(): boolean {
		const lostFocus = super.update();
		if (this.iconPlacement !== 'leading') {
			this.updateKeybinding(this.displayedAction);
		}
		this.menu?.update();
		return lostFocus;
	}

	contains(target: Node): boolean {
		if (this.options.submenuOptions?.submenuContextView && !this.isExpanded) return false;
		return isComposedAncestor(target, this.contextView?.element) || this.menu?.contains(target) === true;
	}

	ownsTrigger(target: Element | null): boolean {
		return target === this.button.element;
	}
}

class MenuSeparatorActionViewItem extends SeparatorActionViewItem {
	private static nextId = 0;
	header?: HTMLElement;

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.toggle('ash-menu-header', !!this.action.label);
		if (!this.action.label) return;
		container.setAttribute('role', 'presentation');
		const header = this.header = h(container.ownerDocument, 'span');
		header.id = `ash-menu-header-${MenuSeparatorActionViewItem.nextId++}`;
		header.textContent = this.action.label;
		container.append(header);
	}
}

/** Creates the menu representation for an action. */
function createMenuActionViewItem(
	action: IAction,
	options: MenuActionViewItemOptions = {},
): ActionViewItem {
	if (action instanceof Separator) {
		return new MenuSeparatorActionViewItem(action);
	}
	if (action instanceof SubmenuAction) {
		return new SubmenuMenuActionViewItem(action, options);
	}
	return new MenuActionViewItem(action, options);
}

/** Host-provided CSS colors, resolved through the containing theme root. */
export interface IMenuStyles {
	readonly foregroundColor: string | undefined;
	readonly backgroundColor: string | undefined;
	readonly selectionForegroundColor: string | undefined;
	readonly selectionBackgroundColor: string | undefined;
	readonly borderColor: string | undefined;
	readonly selectionBorderColor: string | undefined;
	readonly scrollbarShadow: string | undefined;
	readonly scrollbarSliderBackground: string | undefined;
	readonly scrollbarSliderHoverBackground: string | undefined;
	readonly scrollbarSliderActiveBackground: string | undefined;
	readonly separatorColor: string | undefined;
	readonly shadowColor: string | undefined;
}

export const unthemedMenuStyles: IMenuStyles = {
	foregroundColor: undefined, backgroundColor: undefined,
	selectionForegroundColor: undefined, selectionBackgroundColor: undefined,
	borderColor: undefined, separatorColor: undefined, shadowColor: undefined,
	selectionBorderColor: undefined, scrollbarShadow: undefined,
	scrollbarSliderBackground: undefined, scrollbarSliderHoverBackground: undefined, scrollbarSliderActiveBackground: undefined,
};

export enum HorizontalDirection { Right, Left }
export enum VerticalDirection { Above, Below }
export interface IMenuDirection {
	horizontal: HorizontalDirection;
	vertical: VerticalDirection;
}

export interface IMenuOptions {
	readonly ariaLabel?: string;
	readonly anchorAlignment?: AnchorAlignment;
	readonly expandDirection?: IMenuDirection;
	readonly submenuIds?: Set<string>;
	readonly submenuClassName?: string;
	readonly submenuVerticalAlignment?: 'bottom';
	/** Resume native tab navigation from the parent trigger when leaving a submenu. */
	readonly tabLeavesSubmenu?: boolean;
	/** A caller-owned surface shared with other panels in the same widget. */
	readonly submenuContextView?: ContextView;
	readonly buttonStyles?: IButtonStyles;
	readonly keybindingLabelStyles?: IKeybindingLabelStyles;
	/** Resolve a header from the first action of a group without an explicit separator label. */
	readonly getGroupTitle?: (action: IAction) => string | undefined;
	readonly getAriaDescription?: (action: IAction) => string | undefined;
	readonly getTooltip?: (action: IAction) => string | undefined;
	readonly getInlineActions?: (action: IAction) => readonly IAction[] | undefined;
	readonly getIcon?: (action: IAction) => Icon | URI | undefined;
	readonly enableMnemonics?: boolean;
	readonly useEventAsContext?: boolean;
	/** Milliseconds to wait on this level. Zero opens immediately on pointer movement. */
	readonly submenuHoverDelay?: number;
	readonly contextViewContainer?: HTMLElement | ShadowRoot;
	readonly onDidSelect?: () => void;
	readonly getKeyBinding?: (
		action: IAction,
	) => ResolvedKeybinding | undefined;
	readonly layer?: number;
	readonly actionRunner?: IActionRunner;
	readonly context?: unknown;
	readonly className?: string;
	/** Content width omits the host's standard minimum, including for submenus. */
	readonly width?: 'content' | 'default';
	/** 'none' omits action icons while keeping trailing checks and submenu arrows. */
	readonly iconPlacement?: 'leading' | 'trailing' | 'leading-with-trailing-check' | 'none';
	/** Popup submenus inherit iconPlacement unless this override is set. */
	readonly submenuIconPlacement?: IMenuOptions['iconPlacement'];
	readonly actionViewItemProvider?: (
		action: IAction,
		options: MenuActionViewItemOptions,
	) => ActionViewItem | undefined;
	readonly getCheckedActionsRepresentation?: (
		action: IAction,
	) => 'radio' | 'checkbox';
}

interface MenuEntry {
	readonly action: IAction;
	readonly container: HTMLElement;
	readonly item: ActionViewItem;
}

/** Keyboard-focusable action menu with shared nested-submenu behavior. */
export class Menu extends ActionBar {
	private inlineHistory: { actions: readonly IAction[]; index: number; }[] | undefined;
	private focusedEntry: MenuEntry | undefined;
	private lastPointerPosition: { x: number; y: number; } | undefined;
	private readonly submenuPointerIntent = getHoverDelegate().submenuPointerIntent;
	private readonly pendingHover = this._register(new MutableDisposable());
	private readonly scroll = this._register(new Scrollable({
		forceIntegerValues: false, smoothScrollDuration: 0,
		scheduleAtNextAnimationFrame: callback => scheduleAtNextAnimationFrame(this.domNode.ownerDocument.defaultView!, callback),
	}));
	readonly onScroll = this.scroll.onScroll;

	get scrollOffset(): number { return this.domNode.scrollTop; }

	constructor(container: HTMLElement, actions: readonly IAction[], private readonly options: IMenuOptions, private readonly styles: IMenuStyles) {
		super(container, {
			ariaRole: 'menu', ariaLabel: options.ariaLabel, orientation: 'vertical',
			context: options.context, actionRunner: options.actionRunner,
			// Menu rows handle activation together with submenus, shortcuts and inline actions.
			triggerKeys: { keys: [], keyDown: true },
		});
		const element = this.domNode;
		element.classList.add('ash-menu');
		element.classList.toggle('ash-menu-content-width', options.width === 'content');
		element.classList.toggle('ash-menu-icons-trailing', options.iconPlacement === 'trailing');
		element.classList.toggle('ash-menu-indicators-trailing', options.iconPlacement === 'leading-with-trailing-check' || options.iconPlacement === 'none');
		element.classList.toggle('ash-menu-no-icons', options.iconPlacement === 'none');
		if (options.className) element.classList.add(...options.className.split(/\s+/).filter(Boolean));
		element.tabIndex = -1;
		const colors = {
			'--ash-menu-style-foreground-color': styles.foregroundColor,
			'--ash-menu-style-background-color': styles.backgroundColor,
			'--ash-menu-style-selection-foreground-color': styles.selectionForegroundColor,
			'--ash-menu-style-selection-background-color': styles.selectionBackgroundColor,
			'--ash-menu-style-selection-border-color': styles.selectionBorderColor,
			'--ash-menu-style-scrollbar-shadow': styles.scrollbarShadow,
			'--ash-menu-style-scrollbar-background': styles.scrollbarSliderBackground,
			'--ash-menu-style-scrollbar-hover-background': styles.scrollbarSliderHoverBackground,
			'--ash-menu-style-scrollbar-active-background': styles.scrollbarSliderActiveBackground,
			'--ash-menu-style-border-color': styles.borderColor,
			'--ash-menu-style-separator-color': styles.separatorColor,
			'--ash-menu-style-shadow-color': styles.shadowColor,
		};
		for (const [property, value] of Object.entries(colors)) {
			if (value !== undefined) element.style.setProperty(property, value);
		}
		if (container.classList.contains('ash-context-view')) {
			// ContextView owns the popup shell; restore its presentation when this menu releases it.
			const previous = new Map(Object.keys(colors).map(property => [property, {
				value: container.style.getPropertyValue(property), priority: container.style.getPropertyPriority(property),
			}]));
			for (const [property, value] of Object.entries(colors)) {
				if (value !== undefined) container.style.setProperty(property, value);
			}
			this._register(toDisposable(() => {
				for (const [property, original] of previous) {
					if (original.value) container.style.setProperty(property, original.value, original.priority);
					else container.style.removeProperty(property);
				}
			}));
		}
		const root = getShadowRoot(container);
		if (root) this._register(adoptMenuStyles(root));
		this._register(this.onScroll(event => {
			if (event.scrollLeftChanged || event.scrollTopChanged) this.closeSubmenus();
		}));
		this._register(addDisposableListener(element, 'scroll', () => this.syncScroll()));
		this._register(observeResize(element, () => this.syncScroll()));
		this.setActions(actions);
		this._register(addDisposableListener(element, 'focusin', (event) => {
			const entry = this.findEntry(event.target);
			if (entry && this.isFocusable(entry)) this.setFocusedEntry(entry);
		}));
		this._register(addDisposableListener(element, 'focusout', (event) => {
			if (isNode(event.relatedTarget) && this.contains(event.relatedTarget)) return;
			this.setFocusedEntry(undefined);
		}));
		if (this.submenuPointerIntent) this.trackSubmenuPointer();
		this._register(addDisposableListener(element, 'mouseover', (event) => {
			this.lastPointerPosition = { x: event.clientX, y: event.clientY };
		}));
		this._register(addDisposableListener(element, 'mousemove', (event) => {
			const previous = this.lastPointerPosition;
			const moved = Boolean(event.movementX || event.movementY ||
				(previous && (previous.x !== event.clientX || previous.y !== event.clientY)));
			this.lastPointerPosition = { x: event.clientX, y: event.clientY };
			// Showing a menu under a resting pointer must not select an action.
			if (!moved) return;
			element.classList.add('pointer-navigation');
			this.hoverEntry(this.findEntry(event.target));
		}));
		this._register(addDisposableListener(element, 'mouseout', (event) => {
			if (isNode(event.relatedTarget) && this.contains(event.relatedTarget)) return;
			this.lastPointerPosition = undefined;
			this.setFocusedEntry(undefined);
		}));
		this._register(addDisposableListener(container, 'scroll', (event) => {
			if (event.target !== this.domNode && isNode(event.target) && event.target.contains(this.domNode)) {
				this.closeSubmenus();
			}
		}, true));

	}

	private hoverEntry(entry: MenuEntry | undefined): void {
		const active = getActiveElement(this.domNode.ownerDocument);
		const changed = entry !== this.focusedEntry;
		const focusable = entry && this.isFocusable(entry);
		if (!changed && focusable && active === this.domNode) return;
		// Keep DOM focus on the menu during pointer navigation.
		this.setFocusedEntry(focusable ? entry : undefined, active !== this.domNode);
		if (!focusable) return;
		const expanded = this.submenus.find(item => item.isExpanded);
		if (expanded && expanded !== entry.item && entry.item instanceof SubmenuMenuActionViewItem) {
			entry.item.open(false);
		} else if (active === this.domNode || this.submenuPointerIntent && changed) {
			expanded?.updatePointerFocus(expanded === entry.item, this.submenuPointerIntent ? HoverHideDelay : undefined);
		}
	}

	/** Decide before the crossed row can start its own timer or take focus. */
	private trackSubmenuPointer(): void {
		const element = this.domNode;
		let origin: { x: number; y: number; } | undefined;
		let lastX = 0;
		let travel: { readonly area: SafeTriangle; readonly until: number; } | undefined;
		const reset = (event?: MouseEvent) => {
			origin = event && { x: event.clientX, y: event.clientY };
			lastX = origin?.x ?? 0;
			travel = undefined;
			this.pendingHover.clear();
		};
		this._register(addDisposableListener(element, 'mouseleave', () => reset()));
		this._register(addDisposableListener(element, 'pointerdown', reset, true));
		this._register(addDisposableListener(element, 'keydown', () => reset(), true));
		this._register(addDisposableListener(element, 'mousemove', event => {
			const entry = this.focusedEntry;
			const target = event.target;
			if (!origin || !(entry?.item instanceof SubmenuMenuActionViewItem) ||
				!isNode(target) || entry.container.contains(target)) {
				reset(event);
				return;
			}
			const trigger = entry.item;
			const popup = trigger.getOpenSubmenuElement();
			if (!popup || (event.clientX - lastX) * (event.clientX - origin.x) <= 0) {
				reset(event);
				return;
			}
			// Measure the popup just once for a crossing, even across several rows.
			const now = Date.now();
			if (!travel || !this.pendingHover.value) {
				travel = { area: new SafeTriangle(origin.x, origin.y, popup), until: now + HoverPointerGracePeriod };
			}
			if (now >= travel.until || !travel.area.contains(event.clientX, event.clientY)) {
				reset(event);
				return;
			}
			lastX = event.clientX;
			event.stopPropagation();
			this.pendingHover.value = disposableWindowTimeout(getWindow(element), () => {
				reset();
				if (trigger.isExpanded && element.contains(target)) this.hoverEntry(this.findEntry(target));
			}, Math.min(HoverHideDelay, travel.until - now));
		}, true));
	}

	protected override handleNavigation(event: KeyboardEvent): void {
		const element = this.domNode;
		const ownerDocument = element.ownerDocument;
		if (event.isComposing || event.defaultPrevented || isModifierKey(event)) return;
		// Resume keyboard navigation at the row under the pointer.
		const entry = event.target === element ? this.focusedEntry : this.findEntry(event.target);
		if (event.target === element && entry && this.isFocusable(entry)) this.setFocusedEntry(entry, true);
		element.classList.remove('pointer-navigation');
		let handled = true;
		switch (event.key) {
			case 'Tab': {
				if (entry?.container.classList.contains('has-inline-actions')) {
					const controls = [...entry.container.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
					const current = controls.indexOf(getActiveElement(ownerDocument) as HTMLButtonElement);
					controls[(current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
					break;
				}
				if (this.options.tabLeavesSubmenu) {
					this.closeSubmenus();
					return;
				}
				break;
			}
			case 'Escape':
			case 'ArrowLeft':
				if (!this.collapseInline()) this.cancel();
				break;
			case 'Enter':
			case ' ':
				// Native activation belongs to the focused toolbar button, never the enclosing row.
				if (isElement(event.target) && entry?.container.contains(event.target.closest('[role="toolbar"]'))) {
					event.stopPropagation();
					return;
				}
				this.activate(entry, event);
				break;
			case 'ArrowDown':
			case 'ArrowUp':
			case 'Home':
			case 'End':
				this.closeSubmenus();
				super.handleNavigation(event);
				return;
			case 'ArrowRight':
				{
					const activeElement = getActiveElement(element.ownerDocument);
					const submenu = this.submenus.find((item) =>
						item.ownsTrigger(activeElement)
					);
					if (submenu) submenu.open(true);
					else handled = false;
				}
				break;
			default: {
				const matches = this.entries.filter(entry => this.isFocusable(entry) && entry.item instanceof MenuButtonActionViewItem
					&& entry.item.matchesShortcut(event));
				if (event.ctrlKey || event.metaKey || matches.length === 0) { handled = false; break; }
				if (matches.length === 1) {
					const button = matches[0]!.container.querySelector<HTMLButtonElement>('button');
					button?.dispatchEvent(new ownerDocument.defaultView!.MouseEvent('click', { bubbles: true, altKey: event.altKey, shiftKey: event.shiftKey }));
				} else {
					const current = matches.findIndex(entry => entry === this.focusedEntry);
					this.setFocusedEntry(matches[(current + 1) % matches.length], true);
				}
				break;
			}
		}
		if (!handled) return;
		event.preventDefault();
		event.stopPropagation();
	}

	/** Menu focus and action focus are separate so opening need not highlight a row. */
	indexOfAction(action: IAction): number {
		return this.entries.findIndex(entry => entry.action === action);
	}

	public override focus(selectFirst?: boolean, options?: FocusOptions): void;
	public override focus(index?: number): void;
	public override focus(target: boolean | number = true, options?: FocusOptions): void {
		if (typeof target === 'number') {
			const entry = this.entries[target];
			if (entry && this.isFocusable(entry)) {
				// A host such as a searchable action list can return focus directly to a row.
				this.domNode.classList.remove('pointer-navigation');
				entry.item.focus();
				return;
			}
		} else if (target) {
			this.focusFirst();
			return;
		}
		this.setFocusedEntry(undefined);
		this.domNode.focus({ preventScroll: true, ...options });
	}

	focusFirst(): void {
		this.domNode.classList.remove('pointer-navigation');
		const first = this.entries.find(entry => this.isFocusable(entry));
		if (first) first.item.focus();
		else this.domNode.focus();
	}

	trigger(index: number): void {
		this.activate(this.entries[index]);
	}

	protected override removeEntry(index: number): void {
		if (this.entries[index] === this.focusedEntry) this.setFocusedEntry(undefined);
		super.removeEntry(index);
	}

	override pull(index: number): void {
		super.pull(index);
		this.updateRows();
	}

	override setActions(actions: readonly IAction[], options?: { readonly retainOpenDropdowns?: boolean; }): void {
		this.inlineHistory = undefined;
		super.setActions(this.prepareMenuActions(actions), options);
		this.updateRows();
	}

	private expandInline(item: SubmenuMenuActionViewItem, selectFirst: boolean): void {
		const index = this.entries.findIndex(entry => entry.item === item);
		const action = this.entries[index]?.action;
		if (!(action instanceof SubmenuAction)) return;
		this.closeSubmenus();
		const actions = this.entries.map(entry => entry.action);
		(this.inlineHistory ??= []).push({ actions, index });
		super.setActions([...actions.slice(0, index), ...action.actions, ...actions.slice(index + 1)]);
		this.updateRows();
		if (selectFirst) this.focus(index);
	}

	/** Escape goes back one level without replacing sibling controls such as a search field. */
	collapseInline(): boolean {
		const previous = this.inlineHistory?.pop();
		if (!previous) return false;
		super.setActions(previous.actions);
		this.updateRows();
		this.focus(previous.index);
		return true;
	}

	override updateActions(actions: readonly IAction[]): void {
		super.updateActions(this.prepareMenuActions(actions));
		this.updateRows();
	}

	private prepareMenuActions(actions: readonly IAction[]): IAction[] {
		const ancestors = this.options?.submenuIds;
		return prepareActions(ancestors ? actions.filter(action => !ancestors.has(action.id)) : actions, this.options?.getGroupTitle);
	}

	private updateRows(): void {
		this.updateIconColumn();
		let header: HTMLElement | undefined;
		for (const { item } of this.entries) {
			if (item instanceof MenuSeparatorActionViewItem) header = item.header;
			else if (item instanceof MenuButtonActionViewItem) item.setGroupHeader(header);
		}
	}

	private updateIconColumn(): void {
		this.domNode.classList.toggle('has-icon-column', this.entries.some(({ item }) =>
			item instanceof MenuButtonActionViewItem && item.reservesIconColumn));
	}

	override isFocused(index?: number): boolean {
		const active = getActiveElement(this.domNode.ownerDocument);
		if (index === undefined) return active !== null && this.contains(active);
		const entry = this.entries[index];
		return active !== null && (entry?.container.contains(active) === true ||
			entry?.item instanceof SubmenuMenuActionViewItem && entry.item.contains(active));
	}

	private syncScroll(): void {
		const element = this.domNode;
		element.classList.toggle('scrolled', element.scrollTop > 0);
		this.scroll.setScrollDimensions({
			width: element.clientWidth, height: element.clientHeight,
			scrollWidth: element.scrollWidth, scrollHeight: element.scrollHeight,
		}, true);
		this.scroll.setScrollPositionNow({ scrollLeft: element.scrollLeft, scrollTop: element.scrollTop });
	}

	private get submenus(): SubmenuMenuActionViewItem[] {
		return this.viewItems.filter((item): item is SubmenuMenuActionViewItem => item instanceof SubmenuMenuActionViewItem);
	}

	protected override containsFocus(target: Node): boolean { return this.contains(target); }

	protected override createActionViewItem(action: IAction): ActionViewItem {
		const itemOptions: MenuItemHostOptions = {
			setMenuActions: actions => this.setActions(actions),
			onExpandInline: (item, selectFirst) => this.expandInline(item, selectFirst),
			onInvalidFocus: () => this.focusFirst(),
			onDidChangeIconColumn: () => this.updateIconColumn(),
			menuStyles: this.styles,
			submenuOptions: this.options,
			enableMnemonics: this.options.enableMnemonics,
			useEventAsContext: this.options.useEventAsContext,
			buttonStyles: this.options.buttonStyles,
			keybindingLabelStyles: this.options.keybindingLabelStyles,
			ariaDescription: this.options.getAriaDescription?.(action),
			tooltip: this.options.getTooltip?.(action),
			inlineActions: this.options.getInlineActions?.(action),
			getIcon: this.options.getIcon,
			onDidSelect: this.options.onDidSelect,
			submenuLayer: (this.options.layer ?? 20) + 1,
			contextViewContainer: this.options.contextViewContainer,
			keybinding: this.options.getKeyBinding?.(action),
			getKeyBinding: this.options.getKeyBinding,
			actionRunner: this.actionRunner,
			actionContext: this.context,
			checkedActionRepresentation: this.options.getCheckedActionsRepresentation?.(action),
			onWillOpenSubmenu: (submenu) => {
				this.syncScroll();
				this.closeSubmenus(submenu);
				this.setFocusedEntry(this.entries.find((entry) => entry.item === submenu), getActiveElement(this.domNode.ownerDocument) !== this.domNode);
			},
		};
		const item = this.options.actionViewItemProvider?.(action, itemOptions) ?? createMenuActionViewItem(action, itemOptions);
		return item;
	}

	private activate(entry: MenuEntry | undefined, event?: KeyboardEvent): void {
		if (!entry || !this.isFocusable(entry)) return;
		if (entry.item instanceof MenuButtonActionViewItem) entry.item.runAction(event);
		// A custom row of inline controls has no default action on its caption.
		else if (entry.container.querySelector('[role="toolbar"]')) entry.container.querySelector<HTMLButtonElement>('button:focus')?.click();
		else entry.container.querySelector<HTMLButtonElement>('button')?.click();
	}

	/** Refresh retained action projections, including custom views and open submenus. */
	update(): void {
		let lostFocus = false;
		for (const entry of this.entries) {
			if (entry.item instanceof MenuButtonActionViewItem) {
				lostFocus = entry.item.update() || lostFocus;
			}
		}
		this.updateIconColumn();
		if (lostFocus) this.focusFirst();
	}

	closeSubmenus(except?: ActionViewItem): void {
		this.pendingHover.clear();
		for (const submenu of this.submenus) {
			if (submenu !== except) submenu.close();
		}
	}

	contains(target: Node): boolean {
		return isComposedAncestor(target, this.domNode) ||
			this.submenus.some((submenu) => submenu.contains(target));
	}

	private findEntry(target: EventTarget | null): MenuEntry | undefined {
		if (!isNode(target)) return undefined;
		return this.entries.find(entry => entry.container.contains(target));
	}

	private setFocusedEntry(entry: MenuEntry | undefined, focus = false): void {
		if (entry !== this.focusedEntry) {
			this.focusedEntry?.container.classList.remove('focused');
			this.focusedEntry = entry;
			entry?.container.classList.add('focused');
		}
		if (
			focus &&
			entry &&
			!entry.container.contains(getActiveElement(this.domNode.ownerDocument))
		) {
			// A toolbar row's keyboard default can differ from the button under the pointer.
			if (this.domNode.classList.contains('pointer-navigation') && !(entry.item instanceof MenuButtonActionViewItem)) {
				const toolbar = entry.container.querySelector('[role="toolbar"]');
				if (toolbar) {
					toolbar.querySelector<HTMLButtonElement>('button:hover')?.focus();
					return;
				}
			}
			entry.item.focus();
		}
	}
}

export const MENU_MNEMONIC_REGEX = /\(&([^\s&])\)|(^|[^&])&([^\s&])/;

/** Removes the first mnemonic, including its parenthesized suffix when present. */
export function cleanMnemonic(label: string): string {
	const match = MENU_MNEMONIC_REGEX.exec(label);
	if (!match) return label;
	const start = match.index;
	if (match[1]) return (label.slice(0, start) + label.slice(start + match[0].length)).trim();
	const marker = start + (match[2]?.length ?? 0);
	return (label.slice(0, marker) + label.slice(marker + 1)).trim();
}

function parseMenuLabel(value: string, enabled = true): { label: string; mnemonic?: string; index?: number; } {
	const match = MENU_MNEMONIC_REGEX.exec(value);
	if (!enabled || !match) return { label: cleanMnemonic(value).replace(/&&/g, '&') };
	const marker = match.index + (match[1] ? 1 : match[2]?.length ?? 0);
	const before = value.slice(0, marker).replace(/&&/g, '&');
	return {
		label: before + value.slice(marker + 1).replace(/&&/g, '&'),
		index: before.length,
		mnemonic: (match[1] ?? match[3])?.toLocaleLowerCase(),
	};
}

const shadowMenuStyles = new WeakMap<ShadowRoot, { count: number; registration: IDisposable; }>();

function adoptMenuStyles(root: ShadowRoot): IDisposable {
	let shared = shadowMenuStyles.get(root);
	if (!shared) {
		// Use the component's own styles; theme values already live on each menu root.
		const css = [edgeFadeCSS, buttonCSS, actionbarCSS, iconlabelCSS, iconCSS, keybindingLabelCSS, contextviewCSS, menuCSS].join('\n');
		shared = { count: 0, registration: createStyleSheet(root, css).registration };
		shadowMenuStyles.set(root, shared);
	}
	shared.count++;
	return toDisposable(() => {
		if (--shared.count === 0) {
			shared.registration.dispose();
			shadowMenuStyles.delete(root);
		}
	});
}
