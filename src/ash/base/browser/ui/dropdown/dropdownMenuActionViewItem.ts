import type {
	IContextMenuDelegate,
	IContextMenuProvider,
} from '../../contextmenu.js';
import { addDisposableListener, stopEvent, h } from '../../dom.js';
import type { IAction } from '../../../common/actions.js';
import { CancellationTokenSource } from '../../../common/cancellation.js';
import { Emitter } from '../../../common/event.js';
import { MutableDisposable } from '../../../common/lifecycle.js';
import { Lxicon } from '../../../common/lxicons.js';
import { ActionViewItem, type ActionViewItemOptions } from '../actionbar/actionViewItems.js';
import { Button } from '../button/button.js';
import { appendIcon } from '../lxicons/lxicon.js';

export type DropdownMenuActions =
	| readonly IAction[]
	| (() => readonly IAction[]);

export interface DropdownMenuActionViewItemOptions extends ActionViewItemOptions {
	/** Toolbars normally hide the indicator on icon-only actions. */
	readonly indicator?: 'automatic' | 'visible';
	readonly compactIndicator?: boolean;
	readonly menuWidth?: IContextMenuDelegate['menuWidth'];
}

/**
 * ActionBar item that delegates a dropdown action menu to the host provider.
 *
 * The provider owns menu rendering, positioning, native/browser selection, and
 * dismissal. This item owns only its trigger and expanded accessibility state.
 */
export class DropdownMenuActionViewItem extends ActionViewItem {
	private readonly actions: DropdownMenuActions;
	private readonly contextMenuProvider: IContextMenuProvider;
	private readonly _onDidChangeVisibility = this._register(new Emitter<boolean>());
	readonly onDidChangeVisibility = this._onDidChangeVisibility.event;
	private button: Button | undefined;
	private visible = false;
	private readonly indicator: 'automatic' | 'visible';
	private readonly compactIndicator: boolean;
	private readonly menuWidth: IContextMenuDelegate['menuWidth'];
	private readonly menuCancellation = this._register(new MutableDisposable<CancellationTokenSource>());

	constructor(
		action: IAction,
		actions: DropdownMenuActions,
		contextMenuProvider: IContextMenuProvider,
		options: DropdownMenuActionViewItemOptions = {},
		private readonly getAnchorOptions?: (anchor: HTMLElement) => Pick<IContextMenuDelegate, 'anchorAlignment' | 'anchorAxisAlignment'>,
	) {
		super(action, options);
		this.actions = actions;
		this.contextMenuProvider = contextMenuProvider;
		this.indicator = options.indicator ?? 'automatic';
		this.menuWidth = options.menuWidth;
		this.compactIndicator = !!options.compactIndicator;
	}

	override render(container: HTMLElement): void {
		if (this.button) {
			throw new Error(`Action view item is already rendered: ${this.action.id}`);
		}
		const button = this.createButton(container, {
			label: this.action.label,
			icon: this.action.icon,
			ariaLabel: this.action.label,
			enabled: this.action.enabled,
			checked: this.action.checked,
			onClick: event => {
				if (this.visible) {
					this.hide();
				} else {
					this.show(event.detail === 0);
				}
			},
		});
		this.button = button;
		this.bindTooltip(button);
		container.classList.add('ash-dropdown-menu-action-view-item');
		container.classList.toggle('ash-dropdown-menu-indicator-visible', this.indicator === 'visible');
		button.element.setAttribute('aria-haspopup', 'menu');
		button.element.setAttribute('aria-expanded', 'false');
		if (this.action.onDidChange) {
			this._register(this.action.onDidChange(event => {
				if (!event || 'label' in event) this.setLabel(this.action.label);
				button.enabled = this.action.enabled;
				button.checked = this.action.checked;
				if (!button.enabled) this.hide();
			}));
		}
		const indicator = h(container.ownerDocument, 'span');
		indicator.className = 'ash-dropdown-menu-indicator';
		indicator.setAttribute('aria-hidden', 'true');
		appendIcon(this.compactIndicator ? Lxicon.chevronDownCompact : Lxicon.chevronDown, indicator);
		button.element.append(indicator);
		this._register(addDisposableListener(button.element, 'keydown', (event) => {
			if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
			stopEvent(event);
			this.show(true);
		}));
	}

	protected bindTooltip(button: Button): void {
		button.setTitle(this.action.tooltip, this.action.id);
		if (this.action.onDidChange) {
			this._register(this.action.onDidChange(event => {
				if (!event || 'tooltip' in event) button.setTitle(this.action.tooltip, this.action.id);
			}));
		}
	}

	override focus(): void {
		this.button?.focus();
	}

	setLabel(label: string, ariaLabel = label, description?: string): void {
		if (!this.button) return;
		this.button.setLabel(label, description);
		this.button.element.setAttribute('aria-label', ariaLabel);
	}

	override setTabbable(tabbable: boolean): void {
		if (this.button) this.button.element.tabIndex = tabbable ? 0 : -1;
	}

	show(autoSelectFirstItem = false): void {
		const button = this.button;
		if (this.isDisposed || !button?.enabled || this.visible) return;
		const actions = typeof this.actions === 'function'
			? this.actions()
			: this.actions;
		if (actions.length === 0) return;

		const cancellation = new CancellationTokenSource();
		this.menuCancellation.value = cancellation;
		// Native hosts can read context at selection time; bind both hosts to the opened menu's target.
		const context = this.actionContext;
		const actionRunner = this.actionRunner;
		this.setVisible(true);
		const options: IContextMenuDelegate = {
			getAnchor: () => button.element,
			getActions: () => actions,
			getActionsContext: () => context,
			actionRunner,
			autoSelectFirstItem,
			menuWidth: this.menuWidth,
			...this.getAnchorOptions?.(button.element),
			cancellationToken: cancellation.token,
			onHide: () => {
				if (this.menuCancellation.value !== cancellation) return;
				this.menuCancellation.clear();
				this.setVisible(false);
			},
		};
		try {
			this.contextMenuProvider.showContextMenu(options);
		} catch (error) {
			options.onHide?.(true);
			throw error;
		}
	}

	hide(): void {
		this.menuCancellation.value?.cancel();
	}

	protected override disposeCore(): void {
		// Close this item's presentation while its trigger and visibility listeners still exist.
		try {
			this.hide();
		} finally {
			super.disposeCore();
		}
	}

	private setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.button?.element.setAttribute('aria-expanded', String(visible));
		this.button?.toggleClassName('active', visible);
		this._onDidChangeVisibility.fire(visible);
	}
}
