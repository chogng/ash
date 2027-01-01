import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { Separator, type IAction, type IActionRunner } from '../../../../base/common/actions.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { menuButtonTarget } from '../../../../base/browser/contextmenu.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IMenuService, MenuId } from '../../../../platform/actions/common/actions.js';
import { localize } from '../../../../nls.js';
import { INotificationService, NotificationsFilter, type INotificationAction } from '../../../../platform/notification/common/notification.js';
import { getNotificationsPosition, NotificationsPosition, NotificationsSettings, type NotificationsModel } from '../../../common/notifications.js';
import type { IStatusbarService } from '../../../services/statusbar/browser/statusbar.js';
import { NotificationsToasts } from './notificationsToasts.js';
import { StatusbarHeight } from '../workbenchPartDimensions.js';
import { NotificationsAlerts } from './notificationsAlerts.js';
import { NotificationsStatus } from './notificationsStatus.js';
import { runPrimaryNotificationAction } from './notificationsActions.js';
import { NotificationsList } from './notificationsList.js';

export interface INotificationsCenterOptions {
	readonly stackedToasts?: boolean;
}

export interface INotificationsCenter {
	readonly _serviceBrand: undefined;
	readonly model: NotificationsModel;
	show(notificationId?: number): void;
	runNotificationAction(id: number, action: INotificationAction, primary: boolean): Promise<void>;
	hide(): void;
	toggle(): void;
	clearAll(): void;
}
export const INotificationsCenter = createServiceIdentifier<INotificationsCenter>('notificationsCenter');
export const NotificationsFocusedContext = new RawContextKey<boolean>('notificationsFocus', false);

/** One window's notification presentation and history controls. */
export class NotificationsCenter extends Disposable implements INotificationsCenter {
	declare readonly _serviceBrand: undefined;
	private readonly panel: HTMLElement;
	private readonly title: HTMLElement;
	private readonly list: HTMLElement;
	private readonly clearButton: NotificationCenterActionViewItem;
	private readonly hideButton: NotificationCenterActionViewItem;
	private readonly notificationList: NotificationsList;
	private readonly status: NotificationsStatus;
	private open = false;
	private previousFocus: Element | null = null;
	private headerMenu: CancellationTokenSource | undefined;
	private contextMenuVisible = false;
	private readonly itemChanges = this._register(new DisposableMap<number>());

	constructor(
		root: HTMLElement,
		readonly model: NotificationsModel,
		toastContainer: HTMLElement,
		private readonly actionRunner: IActionRunner,
		statusbar: IStatusbarService | undefined,
		getHelpHint: (() => string | undefined) | undefined,
		options: INotificationsCenterOptions | undefined,
		@IContextKeyService contextKeys: IContextKeyService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IInstantiationService instantiationService: IInstantiationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IConfigurationService configurationService: IConfigurationService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@ICommandService private readonly commandService: ICommandService,
		@IMenuService menuService: IMenuService,
	) {
		super();
		const document = root.ownerDocument;
		const toasts = this._register(instantiationService.createInstance(NotificationsToasts, toastContainer, this.model, actionRunner));
		if (options?.stackedToasts) toasts.setStacked(true);
		this._register(instantiationService.createInstance(NotificationsAlerts, this.model));
		this.panel = h(document, 'section'); this.panel.className = 'ash-notifications-center';
		this.panel.tabIndex = -1;
		this.panel.style.setProperty('--ash-feedback-statusbar-height', `${statusbar ? StatusbarHeight : 0}px`);
		this.panel.setAttribute('role', 'region'); this.panel.setAttribute('aria-label', localize('notifications.center', 'Notification Center'));
		this.panel.hidden = true;
		const updatePosition = (): void => {
			const position = getNotificationsPosition(configurationService);
			contextKeys.setContext(`config.${NotificationsSettings.NOTIFICATIONS_POSITION}`, position);
			contextKeys.setContext(`config.${NotificationsSettings.NOTIFICATIONS_BUTTON}`, configurationService.getValue<boolean>(NotificationsSettings.NOTIFICATIONS_BUTTON) !== false);
			this.panel.dataset.position = position;
			this.hideButton.icon = position === NotificationsPosition.TOP_RIGHT ? Lxicon.chevronUp : Lxicon.chevronDown;
			toasts.setPosition(position, layoutService.mainContainerOffset.top);
			this.panel.style.setProperty('--ash-notifications-top', `${layoutService.mainContainerOffset.top + 8}px`);
			const statusbarVisible = statusbar && configurationService.getValue<boolean>('workbench.statusBar.visible') !== false;
			this.panel.style.setProperty('--ash-feedback-statusbar-height', `${statusbarVisible ? StatusbarHeight : 0}px`);
			toastContainer.style.setProperty('--ash-feedback-statusbar-height', `${statusbarVisible ? StatusbarHeight : 0}px`);
		};
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(NotificationsSettings.NOTIFICATIONS_POSITION) || event.affectsConfiguration(NotificationsSettings.NOTIFICATIONS_BUTTON) || event.affectsConfiguration('workbench.statusBar.visible')) updatePosition();
		}));
		this._register(layoutService.onDidLayoutMainContainer(updatePosition));
		this._register(toDisposable(() => {
			contextKeys.removeContext(`config.${NotificationsSettings.NOTIFICATIONS_POSITION}`);
			contextKeys.removeContext(`config.${NotificationsSettings.NOTIFICATIONS_BUTTON}`);
		}));
		const header = h(document, 'div'); header.className = 'ash-notifications-center-header';
		this.title = h(document, 'h2');
		header.append(this.title);
		const clear: IAction = {
			id: 'notifications.clearAll',
			label: localize('notifications.clearAll', 'Clear All'),
			tooltip: localize('notifications.clearAll', 'Clear All'),
			icon: Lxicon.clearAll,
			get enabled() { return model.getNotifications().some(item => !item.hasActiveProgress); },
			run: () => this.clearAll(),
		};
		const configureDoNotDisturb: IAction = {
			id: 'notifications.configureDoNotDisturb',
			label: localize('notifications.configureDoNotDisturb', 'Configure Do Not Disturb...'),
			tooltip: localize('notifications.configureDoNotDisturb', 'Configure Do Not Disturb...'),
			icon: Lxicon.bellSlash,
			enabled: true,
			checked: notificationService.getFilter() === NotificationsFilter.ERROR,
			run: () => undefined,
		};
		const positionMenu = this._register(menuService.createMenu(MenuId.NotificationsCenterPositionMenu, contextKeys));
		const configurePosition: IAction = {
			id: 'notifications.configurePosition',
			label: localize('notifications.configurePosition', 'Configure Notifications Position...'),
			tooltip: localize('notifications.configurePosition', 'Configure Notifications Position...'),
			icon: Lxicon.arrowSwap,
			enabled: true,
			run: () => undefined,
		};
		const hide: IAction = {
			id: 'notifications.hideList',
			label: localize('notifications.hideCenter', 'Hide Notification Center'),
			tooltip: localize('notifications.hideCenter', 'Hide Notification Center'),
			icon: Lxicon.chevronDown,
			enabled: true,
			run: () => this.hide(),
		};
		this.clearButton = new NotificationCenterActionViewItem(clear, 'ash-notifications-clear');
		const doNotDisturb = new NotificationCenterActionViewItem(configureDoNotDisturb, undefined, (button, selectFirst) => this.showHeaderMenu(button, this.getDoNotDisturbActions(), selectFirst));
		const position = new NotificationCenterActionViewItem(configurePosition, undefined, (button, selectFirst) => this.showHeaderMenu(button, positionMenu.getActions().flatMap(([, actions]) => actions), selectFirst));
		this.hideButton = new NotificationCenterActionViewItem(hide, 'ash-notifications-hide');
		const items = new Map<IAction, NotificationCenterActionViewItem>([
			[clear, this.clearButton],
			[configureDoNotDisturb, doNotDisturb],
			[configurePosition, position],
			[hide, this.hideButton],
		]);
		const toolbar = this._register(new WorkbenchToolBar(header, contextMenuService, {
			ariaLabel: localize('notifications.title', 'Notifications'),
			actionViewItemProvider: action => items.get(action),
		}));
		toolbar.setActions([...items.keys()]);
		updatePosition();
		const updateDoNotDisturb = (): void => {
			doNotDisturb.checked = notificationService.getFilter() === NotificationsFilter.ERROR;
		};
		this._register(notificationService.onDidChangeFilter(updateDoNotDisturb));
		updateDoNotDisturb();
		this.panel.append(header);
		this.notificationList = this._register(instantiationService.createInstance(NotificationsList, this.panel, 'center', actionRunner));
		this.list = this.notificationList.domNode;
		root.append(this.panel);
		this._register(toDisposable(() => this.panel.remove()));
		const focused = NotificationsFocusedContext.bindTo(contextKeys);
		this._register(addDisposableListener(this.panel, 'focusin', () => {
			focused.set(true);
			const hint = getHelpHint?.();
			if (hint) this.panel.setAttribute('aria-description', hint);
			else this.panel.removeAttribute('aria-description');
		}));
		this._register(addDisposableListener(this.panel, 'focusout', event => {
			if (!this.panel.contains(event.relatedTarget as Node | null)) focused.reset();
		}));
		this._register(toDisposable(() => focused.reset()));
		this._register(this.notificationList.onDidRequestRemove(({ id, fromPrimaryAction }) => { if (fromPrimaryAction || !model.get(id)?.hasActiveProgress) model.remove(id); }));
		const observe = (item: import('../../../common/notifications.js').NotificationItem): void => {
			this.itemChanges.set(item.id, item.onDidChange(() => { this.clearButton.enabled = model.getNotifications().some(item => !item.hasActiveProgress); }));
		};
		for (const item of model.getNotifications()) observe(item);
		this._register(model.onDidAdd(item => { observe(item); this.render(); }));
		this._register(model.onDidRemove(item => {
			this.itemChanges.deleteAndDispose(item.id);
			// Close before replacing focused rows; an explicitly opened empty center stays open.
			if (this.open && model.getNotifications().length === 0) this.hide();
			this.render();
		}));
		this._register(contextMenuService.onDidShowContextMenu(() => { this.contextMenuVisible = true; toasts.setContextMenuOpen(true); }));
		this._register(contextMenuService.onDidHideContextMenu(() => { this.contextMenuVisible = false; toasts.setContextMenuOpen(false); }));
		const onEscape = (event: KeyboardEvent): void => {
			if (!this.open || event.key !== 'Escape' || this.contextMenuVisible || this.headerMenu) return;
			if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			if (document.activeElement?.closest('[role="dialog"]') || document.querySelector('.ash-accessible-view-dialog')) return;
			event.preventDefault();
			event.stopPropagation();
			this.hide();
		};
		this._register(addDisposableListener(document, 'keydown', onEscape, true));
		this.status = this._register(instantiationService.createInstance(NotificationsStatus, model, statusbar, () => this.toggle()));
		this._register(toasts.onDidChangeVisibility(visible => this.status.update(this.open, visible)));
		this.status.update(false, toasts.isVisible);
		this.toasts = toasts;
		this.render();
	}

	private readonly toasts: NotificationsToasts;

	runNotificationAction(id: number, action: INotificationAction, primary: boolean): Promise<void> {
		const item = this.model.get(id);
		const actions = primary ? item?.actions?.primary : item?.actions?.secondary;
		if (!action.enabled || !actions?.includes(action)) return Promise.resolve();
		if (primary) return runPrimaryNotificationAction(action, this.actionRunner, () => this.model.remove(id));
		return this.actionRunner.run({ id: action.id, label: action.label, tooltip: action.tooltip, enabled: true, run: () => action.run() });
	}

	show(notificationId?: number): void {
		if (this.isDisposed) return;
		if (this.open) { this.focusNotification(notificationId); return; }
		this.previousFocus = this.panel.ownerDocument.activeElement;
		this.open = true; this.panel.hidden = false; this.toasts.setHidden(true);
		this.render(); this.status.update(true, this.toasts.isVisible);
		this.focusNotification(notificationId);
	}

	private focusNotification(id?: number): void {
		const row = id === undefined ? undefined : this.list.querySelector<HTMLElement>(`[data-notification-id="${id}"]`);
		if (row) row.focus();
		else {
			this.panel.focus();
			this.notificationList.focusFirst();
		}
	}

	hide(): void {
		if (this.isDisposed || !this.open) return;
		this.cancelHeaderMenu();
		const document = this.panel.ownerDocument;
		const restoreFocus = this.panel.contains(document.activeElement);
		const previousFocus = this.previousFocus;
		this.previousFocus = null;
		this.open = false; this.panel.hidden = true;
		this.render();
		this.toasts.setHidden(false); this.status.update(false, this.toasts.isVisible);
		if (restoreFocus) {
			if (previousFocus instanceof document.defaultView!.HTMLElement && previousFocus.isConnected
				&& !previousFocus.closest('[hidden], [inert], [aria-hidden="true"]') && !previousFocus.matches(':disabled')
				&& previousFocus.checkVisibility?.({ checkVisibilityCSS: true }) !== false) {
				previousFocus.focus();
			} else {
				this.layoutService.focus();
			}
		}
	}

	toggle(): void { if (this.open) this.hide(); else this.show(); }

	clearAll(): void {
		if (this.isDisposed) return;
		// Focus and removal callbacks can add records or reopen the center during this operation.
		const items = this.model.getNotifications().filter(item => !item.hasActiveProgress);
		this.hide();
		for (const item of items) {
			// Restoring focus can start progress on a record selected for clearing.
			if (!this.model.get(item.id)?.hasActiveProgress) this.model.remove(item.id);
		}
	}

	protected override disposeCore(): void {
		this.cancelHeaderMenu();
		this.open = false;
		this.previousFocus = null;
		super.disposeCore();
	}

	private render(): void {
		// History changes invalidate the center's pending header menu.
		this.cancelHeaderMenu();
		const document = this.panel.ownerDocument;
		const focusedRow = document.activeElement?.closest<HTMLElement>('[data-notification-id]');
		const focusedId = this.list.contains(focusedRow ?? null) ? focusedRow?.dataset.notificationId : undefined;
		const focusedIndex = focusedRow ? [...this.list.children].indexOf(focusedRow) : -1;
		const items = this.model.getNotifications().slice().reverse();
		this.title.textContent = items.length ? localize('notifications.title', 'Notifications') : localize('notifications.noNew', 'No New Notifications');
		this.clearButton.enabled = items.some(item => !item.hasActiveProgress);
		this.notificationList.updateNotificationsList(0, this.list.children.length, items);
		if (focusedId && this.open) {
			const retained = this.list.querySelector<HTMLElement>(`[data-notification-id="${focusedId}"]`);
			const adjacent = this.list.children[Math.min(focusedIndex, this.list.children.length - 1)] as HTMLElement | undefined;
			(retained ?? adjacent ?? this.panel).focus();
		}
	}

	private cancelHeaderMenu(): void {
		const source = this.headerMenu;
		this.headerMenu = undefined;
		source?.dispose(true);
	}

	private getDoNotDisturbActions(): IAction[] {
		const service = this.notificationService;
		const muted = service.getFilter() === NotificationsFilter.ERROR;
		const label = muted ? localize('notifications.disableDoNotDisturb', 'Disable Do Not Disturb Mode') : localize('notifications.enableDoNotDisturb', 'Enable Do Not Disturb Mode');
		const actions: IAction[] = [{ id: 'notifications.toggleDoNotDisturbMode', label, tooltip: label, enabled: true, run: () => service.setFilter(muted ? NotificationsFilter.OFF : NotificationsFilter.ERROR) }];
		const sources = service.getFilters().sort((a, b) => a.label.localeCompare(b.label));
		if (sources.length) actions.push(new Separator());
		for (const [index, source] of sources.slice(0, 10).entries()) {
			actions.push({
				id: `notifications.source.${index}`, label: source.label, tooltip: source.label, enabled: true, checked: source.filter === NotificationsFilter.OFF,
				run: () => service.setFilter({ ...source, filter: service.getFilter(source) === NotificationsFilter.OFF ? NotificationsFilter.ERROR : NotificationsFilter.OFF })
			});
		}
		if (sources.length > 10) actions.push(new Separator(), { id: 'notifications.moreSources', label: localize('notifications.moreSources', 'More...'), tooltip: '', enabled: true, run: () => this.commandService.executeCommand('notifications.toggleDoNotDisturbModeBySource') });
		return actions;
	}

	private showHeaderMenu(button: Button, actions: readonly IAction[], autoSelectItem: boolean): void {
		this.cancelHeaderMenu();
		const source = this.headerMenu = new CancellationTokenSource();
		try {
			this.contextMenuService.showContextMenu({
				...menuButtonTarget(button.element), getActions: () => actions, actionRunner: this.actionRunner, autoSelectItem, cancellationToken: source.token,
				onHide: () => {
					if (this.headerMenu === source) this.headerMenu = undefined;
					source.dispose();
				},
			});
		} catch (error) {
			if (this.headerMenu === source) this.cancelHeaderMenu();
			throw error;
		}
	}

}

/** Retains mutable button state while the toolbar owns layout and keyboard navigation. */
class NotificationCenterActionViewItem extends ButtonActionViewItem {
	constructor(
		action: IAction,
		private readonly className?: string,
		private readonly showMenu?: (button: Button, selectFirst: boolean) => void,
	) {
		super(action, { buttonStyles: defaultButtonStyles });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if (this.className) this.button.element.classList.add(this.className);
		if (this.showMenu) {
			this.button.element.setAttribute('aria-haspopup', 'menu');
			this.button.element.setAttribute('aria-expanded', 'false');
			this._register(addDisposableListener(this.button.element, 'keydown', event => {
				if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
				event.preventDefault();
				this.showMenu?.(this.button, true);
			}));
		}
	}

	set enabled(value: boolean) { this.button.enabled = value; }
	set checked(value: boolean) { this.button.checked = value; }
	set icon(value: Button['icon']) { this.button.icon = value; }

	protected override runAction(event?: MouseEvent | KeyboardEvent): unknown {
		if (this.showMenu) return this.showMenu(this.button, (event?.detail ?? 0) === 0);
		return super.runAction();
	}
}
