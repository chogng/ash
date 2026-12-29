import type {
	IContextMenuDelegate,
	IContextMenuProvider,
} from '../../contextmenu.js';
import { h } from '../../dom.js';
import { isAgentWindow } from '../../window.js';
import type { IAction } from '../../../common/actions.js';
import { Emitter } from '../../../common/event.js';
import { ActionViewItem, type ActionViewItemOptions } from '../actionbar/actionViewItems.js';
import type { Button } from '../button/button.js';
import { appendDropdownIndicator, DropdownMenu, type DropdownIndicatorOptions, type DropdownMenuActions } from './dropdown.js';

export type { DropdownMenuActions } from './dropdown.js';

/** Instance actions and contributed submenus share the same split button surfaces. */
export function createSplitActionParts(container: HTMLElement, primary: IAction, options: ActionViewItemOptions & { readonly separateButtons?: boolean; }) {
	const quiet = (options.buttonPresentation ?? 'quiet') === 'quiet';
	container.classList.add('ash-split-action');
	container.classList.toggle('primary', options.buttonPresentation === 'primary');
	container.classList.toggle('separated', options.separateButtons ?? (quiet && isAgentWindow(container.ownerDocument)));
	const primaryContainer = h(container.ownerDocument, 'div', { className: 'ash-split-action-primary' });
	primaryContainer.classList.toggle('icon', primary.icon !== undefined);
	const dropdownContainer = h(container.ownerDocument, 'div', { className: 'ash-split-action-dropdown' });
	return { primaryContainer, dropdownContainer };
}

export interface DropdownMenuActionViewItemOptions extends ActionViewItemOptions, DropdownIndicatorOptions {
	/** Toolbars normally hide the indicator on icon-only actions. */
	readonly indicator?: 'automatic' | 'visible';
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
	override readonly onDidChangeDropdownVisibility = this.onDidChangeVisibility;
	private button: Button | undefined;
	private dropdown: DropdownMenu | undefined;
	private readonly indicator: 'automatic' | 'visible';
	private readonly compactIndicator: boolean;
	private readonly indicatorOnly: boolean;
	private readonly menuWidth: IContextMenuDelegate['menuWidth'];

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
		this.indicatorOnly = !!options.iconOnly && !action.icon;
	}

	override render(container: HTMLElement): void {
		if (this.button) {
			throw new Error(`Action view item is already rendered: ${this.action.id}`);
		}
		const button = this.createButton(container, {
			label: this.indicatorOnly ? '' : this.action.label,
			icon: this.action.icon,
			ariaLabel: this.action.label,
			enabled: this.action.enabled,
			checked: this.action.checked,
		});
		this.button = button;
		this.bindTooltip(button);
		container.classList.add('ash-dropdown-menu-action-view-item');
		container.classList.toggle('ash-dropdown-menu-indicator-visible', this.indicator === 'visible');
		this.dropdown = this._register(new DropdownMenu(button.element, this.actions, this.contextMenuProvider, () => {
			const context = this.actionContext;
			return {
				getActionsContext: () => context,
				actionRunner: this.actionRunner,
				menuWidth: this.menuWidth,
				...this.getAnchorOptions?.(button.element),
			};
		}));
		this._register(this.dropdown.onDidChangeVisibility(visible => this._onDidChangeVisibility.fire(visible)));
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
		appendDropdownIndicator(indicator, { compactIndicator: this.compactIndicator, embedded: this.actionViewItemOptions.iconOnly });
		button.element.append(indicator);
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
		if (!this.indicatorOnly) this.button.setLabel(label, description);
		this.button.element.setAttribute('aria-label', ariaLabel);
	}

	override setTabbable(tabbable: boolean): void {
		if (this.button) this.button.element.tabIndex = tabbable ? 0 : -1;
	}

	show(autoSelectFirstItem = false): void {
		this.dropdown?.show(autoSelectFirstItem);
	}

	toggle(autoSelectFirstItem = false): void {
		this.dropdown?.toggle(autoSelectFirstItem);
	}

	hide(): void {
		this.dropdown?.hide();
	}

	override hideDropdown(): void { this.hide(); }

	protected override disposeCore(): void {
		try {
			this.hide();
		} finally {
			super.disposeCore();
		}
	}
}
