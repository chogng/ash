import { getActiveElement, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { MenuActionViewItem, SubmenuMenuActionViewItem, type MenuActionViewItemOptions } from '../../../../../../base/browser/ui/menu/menu.js';
import type { IAction, SubmenuAction } from '../../../../../../base/common/actions.js';
import type { Event } from '../../../../../../base/common/event.js';
import type { Icon } from '../../../../../../base/common/icon.js';
import type { IDisposable } from '../../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { localize } from '../../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { MenuEntryActionViewItem, type IMenuEntryActionViewItemOptions } from '../../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import type { MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import type { ApprovalMode } from '../../../../../../platform/agentHost/common/approvalModes.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import type { IActionWidgetDropdownActionProvider } from '../../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { ChatInputPickerActionViewItem } from './chatInputPickerActionItem.js';

export const approvalModeIcons: Record<ApprovalMode, Icon> = {
	auto: Lxicon.sparkle,
	manual: Lxicon.hand,
	bypassPermissions: Lxicon.unlimited,
};

export interface PermissionMenuProvider {
	readonly onDidChange: Event<void>;
	readonly indicator: { readonly icon: Icon; readonly description: string; readonly warning: boolean; } | undefined;
	getMenu(): SubmenuAction | undefined;
}

/** Keep the Add command, accessible name and hit target stable as its idle icon changes. */
export class PermissionAttachActionViewItem extends MenuEntryActionViewItem {
	constructor(action: MenuItemAction, options: IMenuEntryActionViewItemOptions, private readonly permissions: PermissionMenuProvider) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const button = this.button.element;
		let icon: HTMLElement | undefined;
		const update = () => {
			const current = this.permissions.indicator;
			if (current?.icon.id !== icon?.dataset.ashIconId) {
				icon?.remove();
				icon = current && appendIcon(current.icon, button);
				icon?.classList.add('ash-chat-permission-indicator');
				button.classList.toggle('ash-chat-permission-attach', !!current);
				if (current) button.setAttribute('aria-description', current.description);
				else button.removeAttribute('aria-description');
				const title = current ? `${this.action.label} · ${current.description}` : this.action.tooltip;
				this.button.setTitle(title, this.action.id, this.action.keybinding);
			}
			icon?.classList.toggle('warning', current?.warning);
		};
		update();
		this._register(this.permissions.onDidChange(update));
	}
}

/** A native Add submenu keeps keyboard navigation and dismissal in the same menu tree. */
export class PermissionSubmenuItem extends SubmenuMenuActionViewItem {
	constructor(private readonly choices: SubmenuAction, options: MenuActionViewItemOptions, reopen: () => void) {
		super(choices, {
			...options,
			submenuOptions: {
				...options.submenuOptions,
				submenuClassName: 'ash-chat-permission-menu ash-chat-permission-submenu',
				actionViewItemProvider: (choice, view) => new PermissionChoiceItem(choice, {
					...view, checkedActionRepresentation: 'radio', ariaDescription: choice.tooltip,
				}),
			},
		});
		this._register(registerPermissionMenuHelp(() => this.getOpenSubmenuElement(), focused => {
			// A modal help dialog dismisses the context menu when it takes focus.
			if (focused.isConnected && this.isExpanded) focused.focus();
			else reopen();
		}));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.classList.add('ash-chat-permission-trigger');
		const selected = this.choices.actions.find(item => item.checked);
		if (selected) {
			this.button.setLabel(this.action.label, selected.label);
			this.button.element.setAttribute('aria-description', selected.label);
		}
	}

	override open(selectFirst = true): void {
		super.open(selectFirst);
		if (selectFirst) this.getOpenSubmenuElement()?.querySelector<HTMLElement>('[aria-checked="true"]:enabled')?.focus();
	}
}

class PermissionChoiceItem extends MenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		this.button.setLabel(this.action.label, this.action.tooltip);
	}
}

/** Shared permission presentation; the composer owns the selected mode and confirmation policy. */
export class PermissionPickerActionItem extends ChatInputPickerActionViewItem {
	constructor(
		action: IAction,
		private readonly onDidChange: Event<void>,
		actionProvider: IActionWidgetDropdownActionProvider,
		@IActionWidgetService private readonly actionWidget: IActionWidgetService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
		@INotificationService notifications: INotificationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		const title = localize('chat.input.permissions', 'Permissions');
		super(action, {
			actionProvider,
			listOptions: {
				presentation: 'details', className: 'ash-chat-permission-menu ash-action-widget-accent-checks',
				menuIconPlacement: 'leading-with-trailing-check',
				showRowTooltips: false,
				ariaLabel: title, minWidth: 370, maxWidth: 370,
				accessibilityHelp: () => accessibleViews.show(AccessibleViewType.Help),
			},
			tabLeavesPopup: true,
			focusItemOnPointerOpen: false,
			onShow: menu => this.registerMenuHelp(menu),
			onError: error => notifications.error(error instanceof Error ? error : String(error)),
		}, instantiationService);
	}

	public override render(container: HTMLElement): void {
		super.render(container);
		this.element.classList.add('ash-chat-input-permission-picker');
		appendIcon(Lxicon.lock, this.element).classList.add('ash-chat-input-permission-icon');
		this._register(this.onDidChange(() => {
			this.refreshActionLabel();
			this.updateEnabled();
			this.setTabbable(true);
		}));
		this.setTabbable(true);
	}

	public override show(anchor?: HTMLElement): void {
		if (this.action.enabled && this.element.getAttribute('aria-expanded') !== 'true') {
			this.focus();
		}
		super.show(anchor);
	}

	public setCompact(compact: boolean): void {
		this.element.classList.toggle('icon-only', compact);
	}

	private registerMenuHelp(menu: HTMLElement): IDisposable {
		return registerPermissionMenuHelp(() => menu, () => {
			if (menu.isConnected && !menu.inert) { this.actionWidget.focus(); }
			else if (this.element.isConnected) { this.focus(); }
		});
	}
}

function registerPermissionMenuHelp(getMenu: () => HTMLElement | undefined, restore: (focused: HTMLElement) => void): IDisposable {
	return AccessibleViewRegistry.register({
		type: AccessibleViewType.Help, priority: 110, name: 'chat-permissions',
		getProvider: () => {
			const menu = getMenu();
			const focused = menu && getActiveElement(menu.ownerDocument);
			if (!menu || !isHTMLElement(focused) || !menu.contains(focused)) return undefined;
			return new AccessibleContentProvider(
				AccessibleViewProviderId.ActionWidget, { type: AccessibleViewType.Help },
				() => localize('chat.input.permissionsHelp', 'Permissions menu\nUse Up and Down Arrow, Home and End to choose a permission mode. Press Enter or Space to select it. Bypass permissions requires confirmation. Escape closes the menu and returns focus. Tab closes the menu and moves to the next control.'),
				() => restore(focused), AccessibilityVerbositySettingId.Chat,
			);
		},
	});
}
