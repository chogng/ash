import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAxisAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Menu } from '../../../../base/browser/ui/menu/menu.js';
import type { SubmenuAction } from '../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { defaultButtonStyles, defaultKeybindingLabelStyles, defaultMenuStyles } from '../../../../platform/theme/browser/defaultStyles.js';

/** A toolbar button whose submenu opens beside it without taking focus on hover. */
export class SubmenuFlyout extends ButtonActionViewItem {
	private readonly visibility = this._register(new Emitter<boolean>());
	override readonly onDidChangeDropdownVisibility = this.visibility.event;
	private readonly presentation = this._register(new DisposableStore());
	private readonly hoverOpen = this._register(new RunOnceScheduler(() => this.show(false), 250));
	private readonly hoverClose = this._register(new RunOnceScheduler(() => this.hideDropdown(), 300));
	private menu: Menu | undefined;
	private activated = false;

	constructor(
		private readonly submenu: SubmenuAction,
		options: ActionViewItemOptions,
		@IContextViewService private readonly contextView: IContextViewService,
		@IKeybindingService private readonly keybindings: IKeybindingService,
	) {
		super(submenu, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const anchor = this.button.element;
		anchor.setAttribute('aria-haspopup', 'menu');
		anchor.setAttribute('aria-expanded', 'false');
		const indicator = h(anchor.ownerDocument, 'span', { className: 'ash-add-tab-submenu-indicator' });
		indicator.setAttribute('aria-hidden', 'true');
		appendIcon(Lxicon.chevronRight, indicator);
		anchor.append(indicator);
		this._register(addDisposableListener(anchor, 'pointerenter', event => {
			this.hoverClose.cancel();
			if (event.pointerType === 'mouse' && !this.menu && !anchor.disabled) {
				this.hoverOpen.schedule(getHoverDelegate().submenuHoverDelay);
			}
		}));
		this._register(addDisposableListener(anchor, 'pointerleave', () => this.leave()));
		this._register(addDisposableListener(anchor, 'keydown', event => {
			if (event.key !== 'ArrowRight' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			stopEvent(event);
			this.show(true);
		}));
		if (this.action.onDidChange) {
			this._register(this.action.onDidChange(() => {
				if (!this.action.enabled) this.hideDropdown();
			}));
		}
	}

	protected override setupTooltip(): void {
		// The full label is already visible on the card, which also opens a menu on hover.
	}

	protected override runAction(): void {
		if (this.activated) this.hideDropdown();
		else this.show(true);
	}

	private show(activate: boolean): void {
		this.hoverOpen.cancel();
		this.hoverClose.cancel();
		const anchor = this.button.element;
		if (!anchor.isConnected || anchor.disabled || this.submenu.actions.length === 0) return;
		if (!this.menu || (activate && !this.activated)) this.open(anchor, activate);
		if (activate) this.menu?.focusFirst();
	}

	private createMenu(anchor: HTMLButtonElement): Menu {
		const menu = this.presentation.add(new Menu(h(anchor.ownerDocument, 'div'), this.submenu.actions, {
			ariaLabel: this.action.label,
			actionRunner: this.actionRunner,
			context: this.actionContext,
			buttonStyles: defaultButtonStyles,
			keybindingLabelStyles: defaultKeybindingLabelStyles,
			iconPlacement: this.contextView.menuIconPlacement,
			getKeyBinding: action => this.keybindings.lookupKeybinding(action.id),
			onDidSelect: () => this.hideDropdown(),
		}, defaultMenuStyles));
		const content = menu.getContainer();
		this.presentation.add(addDisposableListener(content, 'pointerenter', () => this.hoverClose.cancel()));
		this.presentation.add(addDisposableListener(content, 'pointerleave', () => this.leave()));
		this.presentation.add(menu.onDidCancel(() => this.hideDropdown()));
		return menu;
	}

	private open(anchor: HTMLButtonElement, activate: boolean): void {
		const opening = !this.menu;
		this.menu ??= this.createMenu(anchor);
		this.activated = activate;
		try {
			const shown = this.contextView.show({
				anchor,
				content: this.menu.getContainer(),
				anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
				gap: 2,
				presentation: 'menu',
				blockOutsidePointer: activate,
				layer: 10,
				dropdownTrigger: anchor,
				closeOnTab: true,
				dismissOnFocusOut: true,
				onHide: () => {
					// Activation replaces the preview's view to block outside clicks. The same menu stays open.
					if (this.activated === activate) this.release();
				},
			});
			if (!shown) {
				this.release();
			} else if (opening) {
				this.presentation.add(toDisposable(() => this.visibility.fire(false)));
				this.visibility.fire(true);
			}
		} catch (error) {
			this.hideDropdown();
			this.release();
			throw error;
		}
	}

	private leave(): void {
		this.hoverOpen.cancel();
		if (this.menu && !this.activated) this.hoverClose.schedule();
	}

	override hideDropdown(): void {
		this.hoverOpen.cancel();
		this.hoverClose.cancel();
		if (!this.menu) return;
		this.contextView.hide();
	}

	private release(): void {
		this.hoverClose.cancel();
		this.menu = undefined;
		this.activated = false;
		this.presentation.clear();
	}

	protected override disposeCore(): void {
		this.hideDropdown();
		super.disposeCore();
	}
}
