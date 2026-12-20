import { addDisposableListener } from '../../../../base/browser/dom.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment, AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import type { IAction } from '../../../../base/common/actions.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import type { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { OpenSettingsCommandId } from '../../../../workbench/contrib/preferences/common/preferences.js';
import { Menus } from '../../../browser/menus.js';
import { OPEN_ASH_WINDOW_COMMAND_ID, OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID } from '../../../common/sessionCommands.js';
import { hasSubscriptionAccount, logOutCommandId } from './subscriptionLogout.js';
import './media/sessionsAccountMenu.css';

const accountsActionId = 'sessions.activity.accounts';

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: accountsActionId,
			title: localize2('workbench.accounts', 'Accounts'),
			menu: { id: Menus.SidebarFooter, group: 'navigation', order: 10 },
		});
	}

	// The registered view opens the menu from its own anchor.
	run(): void { }
});

MenusRegistry.appendMenuItems([
	{
		id: Menus.AccountMenu, item: {
			group: 'navigation', order: 0, command: {
				id: OpenSettingsCommandId, get title() { return localize('workbench.manageSettings', 'Settings'); }, icon: Lxicon.gear,
			}
		}
	},
	{
		id: Menus.AccountMenu, item: {
			group: 'navigation', order: 1, command: {
				id: 'sessions.manage.api-keys', get title() { return localize('sessions.settings.apiKeys', 'API Keys'); }, icon: Lxicon.key,
			}
		}
	},
	{
		id: Menus.AccountMenu, item: {
			group: 'navigation', order: 2, command: {
				id: OPEN_ASH_WINDOW_COMMAND_ID, get title() { return localize('sessions.menu.openIde', 'Open IDE'); }, icon: Lxicon.code,
			}
		}
	},
	{
		id: Menus.AccountMenu, item: {
			group: 'navigation', order: 3, submenu: Menus.AccountHelp,
			title: localize2({ bundle: 'ash.menu', key: 'help' }, 'Help'), icon: Lxicon.question,
		}
	},
	{
		id: Menus.AccountHelp, item: {
			group: 'navigation', order: 0, command: {
				id: OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID, get title() { return localize('sessions.accountMenu.shortcuts', 'Shortcuts'); }, icon: Lxicon.recordKeys,
			}
		}
	},
	{
		id: Menus.AccountMenu, item: {
			when: hasSubscriptionAccount.isEqualTo(true), command: {
				id: logOutCommandId, get title() { return localize('sessions.accountMenu.logOut', 'Log out'); }, icon: Lxicon.signOut,
			}
		}
	},
]);

/** Sessions account menu opened from the sidebar footer. */
export class SessionsAccountMenu {
	constructor(
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
	) { }

	registerActionViewItem(presentations: IActionViewItemService, showContextMenu: (event: MouseEvent | KeyboardEvent) => void): IDisposable {
		return presentations.register(Menus.SidebarFooter, accountsActionId, (action, options, instantiation) =>
			instantiation.createInstance(AccountsActionViewItem, action, options, this, showContextMenu));
	}

	public show(anchor: HTMLElement, autoSelectFirstItem = false, cancellationToken?: CancellationToken): void {
		const footer = anchor.closest('.ash-sessions-sidebar-footer > .ash-toolbar');
		// The popup restores this trigger before an action opens a dialog.
		anchor.focus();
		anchor.classList.add('active');
		anchor.setAttribute('aria-expanded', 'true');
		this.contextMenus.showContextMenu({
			getAnchor: () => footer ?? anchor,
			anchorAlignment: footer ? AnchorAlignment.Center : undefined,
			anchorPosition: footer ? AnchorPosition.Above : undefined,
			gap: footer ? 6 : undefined,
			menuId: Menus.AccountMenu,
			contextKeyService: this.contextKeys.getContextKeyService(anchor),
			getMenuClassName: () => footer ? 'ash-sessions-account-menu ash-sessions-sidebar-account-menu' : 'ash-sessions-account-menu',
			autoSelectFirstItem,
			cancellationToken,
			onHide: () => {
				anchor.classList.remove('active');
				anchor.setAttribute('aria-expanded', 'false');
			},
		});
	}
}

class AccountsActionViewItem extends ActionViewItem {
	private button!: Button;

	constructor(
		action: IAction,
		private readonly options: ActionViewItemOptions,
		private readonly menu: SessionsAccountMenu,
		private readonly showContextMenu: (event: MouseEvent | KeyboardEvent) => void,
		@IHoverService private readonly hover: IHoverService,
	) { super(action, options); }

	override render(container: HTMLElement): void {
		const anchorLifetime = new CancellationTokenSource();
		const button = this.button = this.createButton(container, {
			label: this.action.label,
			icon: Lxicon.account,
			iconOnly: false,
			onClick: event => this.menu.show(button.element, event.detail === 0, anchorLifetime.token),
		});
		// The visible menu can be positioned relative to the footer, which outlives this button.
		this._register(toDisposable(() => anchorLifetime.dispose(true)));
		container.classList.add('ash-sessions-activity-bottom');
		container.classList.add('labeled');
		button.element.classList.add('ash-sessions-activity-item');
		button.element.setAttribute('aria-haspopup', 'menu');
		button.element.setAttribute('aria-expanded', 'false');
		this._register(this.hover.setupDelayedHover(button.element, {
			content: this.action.label,
			position: { hoverPosition: HoverPosition.ABOVE },
		}, { groupId: this.options.hoverGroupId }));
		this._register(addDisposableListener(button.element, 'contextmenu', this.showContextMenu));
		this._register(addDisposableListener(button.element, 'keydown', event => {
			if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
				this.showContextMenu(event);
			}
		}));
	}

	override focus(): void { this.button.focus(); }
	override setTabbable(tabbable: boolean): void { this.button.element.tabIndex = tabbable ? 0 : -1; }
}
