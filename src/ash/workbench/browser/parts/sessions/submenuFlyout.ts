import { addDisposableListener, h, isNode, stopEvent } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAxisAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Menu } from '../../../../base/browser/ui/menu/menu.js';
import type { SubmenuAction } from '../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { defaultButtonStyles, defaultKeybindingLabelStyles, defaultMenuStyles } from '../../../../platform/theme/browser/defaultStyles.js';

/** A toolbar button whose submenu opens beside it without taking focus on hover. */
export class SubmenuFlyout extends ButtonActionViewItem {
	private readonly presentation = this._register(new MutableDisposable<DisposableStore>());
	private readonly hoverOpen = this._register(new RunOnceScheduler(() => this.show(false), 250));
	private readonly hoverClose = this._register(new RunOnceScheduler(() => this.close(true), 300));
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
			if (event.pointerType === 'mouse' && !this.menu && !anchor.disabled) this.hoverOpen.schedule();
		}));
		this._register(addDisposableListener(anchor, 'pointerleave', () => this.leave()));
		this._register(addDisposableListener(anchor, 'keydown', event => {
			if (event.key !== 'ArrowRight' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			stopEvent(event);
			this.show(true);
		}));
		if (this.action.onDidChange) {
			this._register(this.action.onDidChange(() => {
				if (!this.action.enabled) this.close();
			}));
		}
	}

	protected override setupTooltip(): void {
		// The full label is already visible on the card, which also opens a menu on hover.
	}

	protected override runAction(): void {
		this.show(true);
	}

	private show(activate: boolean): void {
		this.hoverOpen.cancel();
		this.hoverClose.cancel();
		const anchor = this.button.element;
		if (!anchor.isConnected || anchor.disabled || this.submenu.actions.length === 0) return;
		if (!this.menu) this.open(anchor);
		if (activate && this.menu) {
			this.activated = true;
			this.menu.focusFirst();
		}
	}

	private open(anchor: HTMLButtonElement): void {
		const lifetime = new DisposableStore();
		this.presentation.value = lifetime;
		const menu = lifetime.add(new Menu(h(anchor.ownerDocument, 'div'), this.submenu.actions, {
			ariaLabel: this.action.label,
			actionRunner: this.actionRunner,
			context: this.actionContext,
			buttonStyles: defaultButtonStyles,
			keybindingLabelStyles: defaultKeybindingLabelStyles,
			iconPlacement: this.contextView.menuIconPlacement,
			getKeyBinding: action => this.keybindings.lookupKeybinding(action.id),
			onDidSelect: () => this.close(true),
		}, defaultMenuStyles));
		this.menu = menu;
		const content = menu.getContainer();
		lifetime.add(addDisposableListener(content, 'pointerenter', () => this.hoverClose.cancel()));
		lifetime.add(addDisposableListener(content, 'pointerleave', () => this.leave()));
		lifetime.add(menu.onDidCancel(() => this.close(true)));
		lifetime.add(addDisposableListener(content, 'keydown', event => {
			if (event.key !== 'Tab' || event.isComposing || event.defaultPrevented) return;
			// Resume native Tab navigation from the card's position in the toolbar.
			this.close(true);
			event.stopPropagation();
		}, true));
		lifetime.add(addDisposableListener(anchor.ownerDocument, 'focusin', event => {
			if (isNode(event.target) && !anchor.contains(event.target) && !menu.contains(event.target)) this.close();
		}));
		try {
			const shown = this.contextView.show({
				anchor,
				content,
				anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
				gap: 2,
				presentation: 'menu',
				layer: 10,
				isTargetWithin: target => menu.contains(target),
				onEscape: () => {
					this.close(true);
					return true;
				},
				onHide: () => this.release(anchor),
			});
			if (shown) anchor.setAttribute('aria-expanded', 'true');
			else this.release(anchor);
		} catch (error) {
			this.close();
			this.release(anchor);
			throw error;
		}
	}

	private leave(): void {
		this.hoverOpen.cancel();
		if (this.menu && !this.activated) this.hoverClose.schedule();
	}

	private close(restoreFocus = false): void {
		this.hoverOpen.cancel();
		this.hoverClose.cancel();
		if (!this.menu) return;
		const restoreAnchor = restoreFocus && this.menu.isFocused();
		this.contextView.hide();
		if (restoreAnchor && this.button.element.isConnected) this.focus();
	}

	private release(anchor: HTMLButtonElement): void {
		this.hoverClose.cancel();
		this.menu = undefined;
		this.activated = false;
		anchor.setAttribute('aria-expanded', 'false');
		this.presentation.clear();
	}

	protected override disposeCore(): void {
		this.close();
		super.disposeCore();
	}
}
