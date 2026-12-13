import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './media/activityBarPart.css';
import { addDisposableListener, getWindow, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { MenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { parse } from '../../../../base/common/json.js';
import { Button, type IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { AnchorAxisAlignment } from '../../../../base/common/layout.js';
import type { Event } from '../../../../base/common/event.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { combinedDisposable, Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { CompositeActionViewItem, getActivityHoverPosition, type ICompositeBarActionViewItemOptions } from '../../../../workbench/browser/parts/compositeBarActions.js';
import { ActivityBarPosition } from '../../../../workbench/common/configuration.js';
import { getSessionsActivityBarLocationOptions, SessionsConfiguration, type SessionsActivityBarLocation } from '../../../common/configuration.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { getFittingActionCount } from '../../../../base/browser/ui/toolbar/toolbar.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { autorun, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { IMenuService, MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { Part } from '../../../../workbench/browser/part.js';
import { pointerNavigation } from '../../../services/agentWindow/common/agentWindowService.js';
import { sessionsActivityBarWidth } from '../../../common/activityBarWindow.js';
import { activityBarPositionCommandPrefix, Menus } from '../../menus.js';
import { ActivityBarItemContext, SessionsActivityBarLocationContext } from '../../../common/contextkeys.js';

const pinnedActionsKey = 'sessions.activityBar.pinnedCodeActions';
const actionOrderKey = 'sessions.activityBar.actionOrder';
const previousCodeOrderKey = 'sessions.activityBar.codeActionOrder';
const previousPageOrderKey = 'sessions.activityBar.pageOrder';
const layoutMenuGroup = 'z_layout';

for (const [order, option] of getSessionsActivityBarLocationOptions().entries()) {
	const id = activityBarPositionCommandPrefix + option.value;
	CommandsRegistry.register(id, accessor => accessor.get(IConfigurationService).updateValue(SessionsConfiguration.activityBarLocation, option.value));
	MenusRegistry.appendMenuItem(Menus.ActivityBarPosition, {
		command: { id, get title() { return option.label; }, toggled: SessionsActivityBarLocationContext.isEqualTo(option.value) },
		order,
	});
}
for (const menuId of [Menus.ActivityBarContext, Menus.TitleBarContext]) {
	MenusRegistry.appendMenuItem(menuId, {
		submenu: Menus.ActivityBarPosition,
		get title() { return localize2('sessions.activityBar.location.title', 'Navigation Dock'); },
		group: layoutMenuGroup,
	});
}

export interface IExternalActivityBarHost extends IDisposable {
	readonly onDidChangeHost: Event<HTMLElement | undefined>;
	setVisible(visible: boolean): void;
}

/** Fixed Grid slot for window-edge navigation, outside the conversation sidebar. */
export class ActivityBarPart extends Part {
	readonly host: HTMLElement;
	override get minimumWidth(): number { return sessionsActivityBarWidth; }
	override get maximumWidth(): number { return this.minimumWidth; }

	constructor(container: HTMLElement, @IThemeService theme: IThemeService, @IStorageService storage: IStorageService) {
		super(container, 'window-edge-activitybar', theme, storage);
		this.host = this.contentDomNode;
		this.host.classList.add('ash-sessions-activity-host', 'side');
		this.setVisible(false);
	}

	moveHost(container?: HTMLElement): void {
		const target = container ?? this.domNode;
		if (this.host.parentElement === target) return;
		const focused = this.host.ownerDocument.activeElement;
		target.append(this.host);
		if (target.ownerDocument === this.domNode.ownerDocument && isHTMLElement(focused) && this.host.contains(focused)) focused.focus();
	}
}

/** Owns navigation actions and moves between hosts without replacing its action state. */
export class ActivityBar extends Disposable {
	public readonly domNode: HTMLDivElement;
	private readonly navigation: ActionBar;
	private readonly restoreOrderAction: IAction;
	private readonly moreAction: IAction = {
		id: 'sessions.activity.more',
		label: localize('sessions.activity.more', 'More'),
		tooltip: '',
		icon: Lxicon.ellipsis,
		enabled: true,
		run() { },
	};
	private readonly actions = new Map<string, ActivityAction>();
	private readonly shortcutSeparator = new Separator();
	private order: string[];
	private readonly pinnedActions = observableValue<ReadonlySet<string>>(this, new Set());
	private moreActionIds = new Set<string>();
	private contributedPinIds = new Set<string>();
	private menuActions: readonly ActivityAction[] = [];
	private orderedActions: ActivityAction[] = [];
	private draggedActionId: string | undefined;
	private horizontal = false;

	constructor(
		container: HTMLElement,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IMenuService private readonly menus: IMenuService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.domNode = h(container.ownerDocument, 'div');
		this.domNode.className = 'ash-sessions-activity-content';
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this.order = this.readOrder();
		this.pinnedActions.set(this.readPinnedActions());
		const menu = this._register(menus.createMenu(Menus.ActivityBar, contextKeys));
		this.navigation = this._register(new ActionBar(this.domNode, {
			actionViewItemOptions: { buttonStyles: defaultButtonStyles },
			ariaLabel: localize('sessions.activity.navigation', 'Navigation'),
			orientation: 'vertical',
			actionViewItemProvider: action => {
				if (action === this.shortcutSeparator) return undefined;
				if (action === this.moreAction) {
					return new MoreActionViewItem(action, contextMenuService, () => this.menuActions, {
						canPin: id => this.moreActionIds.has(id),
						pins: this.pinnedActions,
						setPinned: (id, pinned) => this.setActionPinned(id, pinned),
					});
				}
				const options: ICompositeBarActionViewItemOptions = {
					presentation: 'navigation',
					navigationClassName: 'ash-sessions-activity-item',
					onDidChange: (action as ActivityAction).current.onDidChange,
					hoverOptions: { position: () => this.getHoverPosition() },
				};
				return new CompositeActionViewItem(action, options);
			},
			dragAndDrop: {
				isDropTarget: target => target instanceof ActivityAction,
				canDrop: (_event, target) => this.draggedActionId !== undefined && target instanceof ActivityAction
					&& this.isPinned(this.draggedActionId) === this.isPinned(target.id),
				onDragStart: (action, event) => {
					this.draggedActionId = action.id;
					event.dataTransfer!.setData('text/plain', action.id);
					event.dataTransfer!.effectAllowed = 'move';
				},
				onDrop: (target, position) => {
					const id = this.draggedActionId;
					this.draggedActionId = undefined;
					if (id && target) this.moveAction(id, target.id, position);
				},
				onDragEnd: () => { this.draggedActionId = undefined; },
			},
		}));
		this.navigation.domNode.classList.add('ash-sessions-navigation', 'ash-activity-bar-navigation');
		const layout = this._register(new AnimationFrameScheduler(getWindow(this.domNode), () => {
			if (this.horizontal) this.renderNavigation();
		}));
		this._register(observeResize(this.navigation.domNode, () => {
			if (this.horizontal) layout.schedule();
		}));
		const updateActions = (): void => {
			const groups = menu.getActions({ shouldForwardArgs: true });
			const more = groups.find(([group]) => group === 'more')?.[1] ?? [];
			const contributedPins = groups.find(([group]) => group === 'pinned')?.[1] ?? [];
			this.moreActionIds = new Set(more.map(action => action.id));
			// Resource shortcuts arrive already pinned by their feature owners.
			this.contributedPinIds = new Set(contributedPins.map(action => action.id));
			const entries = [...groups.flatMap(([group, actions]) => group === 'more' || group === 'pinned' ? [] : actions), ...more, ...contributedPins];
			for (const id of this.actions.keys()) {
				if (!entries.some(action => action.id === id)) { this.actions.delete(id); }
			}
			for (const action of entries) {
				const retained = this.actions.get(action.id);
				if (retained) { retained.current.set(action); }
				else { this.actions.set(action.id, new ActivityAction(action)); }
			}
			const registered = entries.map(action => this.actions.get(action.id)!);
			this.orderedActions = [
				...this.order.filter(id => this.actions.has(id)).map(id => this.actions.get(id)!),
				...registered.filter(action => !this.order.includes(action.id)),
			];
			this.renderNavigation();
		};
		this.restoreOrderAction = {
			id: 'sessions.action.activityBar.restoreDefaultOrder',
			label: localize('sessions.activity.restoreDefaultOrder', 'Restore Default Navigation Order'),
			tooltip: '',
			enabled: true,
			run: () => {
				if (this.order.length === 0) return;
				this.storage.remove(actionOrderKey, StorageScope.PROFILE);
				this.order = [];
				updateActions();
				status(localize('sessions.activity.defaultOrderRestored', 'Default navigation order restored.'));
			},
		};
		this._register(menu.onDidChange(updateActions));
		this._register(storage.onDidChangeValue(event => {
			if (event.scope !== StorageScope.PROFILE) return;
			if (event.key === pinnedActionsKey) {
				this.pinnedActions.set(this.readPinnedActions());
				this.renderNavigation({ retainOpenDropdowns: true });
			} else if (event.external && event.key === actionOrderKey) {
				this.order = this.readOrder();
				updateActions();
			}
		}));
		updateActions();

		this._register(addDisposableListener(this.domNode, 'contextmenu', event => this.showContextMenu(event)));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) this.showContextMenu(event);
		}));
	}

	public registerRestoreOrderCommand(): IDisposable {
		const action = this.restoreOrderAction;
		return combinedDisposable(
			CommandsRegistry.register(action.id, () => action.run()),
			MenusRegistry.appendMenuItem(MenuId.CommandPalette, { command: { id: action.id, title: action.label } }),
		);
	}

	public setLocation(location: SessionsActivityBarLocation, host: HTMLElement): void {
		const focused = this.domNode.ownerDocument.activeElement as HTMLElement | null;
		const focusedId = focused?.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		const navigationTabStop = this.navigation.domNode.querySelector('[tabindex="0"]')?.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		const restoreFocus = focused && this.domNode.contains(focused);
		const horizontal = location === ActivityBarPosition.TOP || location === ActivityBarPosition.BOTTOM;
		this.horizontal = horizontal;
		if (this.domNode.parentElement !== host) host.prepend(this.domNode);
		this.domNode.classList.toggle('horizontal', horizontal);
		this.navigation.setOrientation(horizontal ? 'horizontal' : 'vertical');
		this.renderNavigation();
		if (navigationTabStop) { this.restoreNavigationTabStop(navigationTabStop); }
		if (restoreFocus && focusedId) {
			this.restoreNavigationTabStop(focusedId);
			this.navigation.focus();
		}
	}

	getNavigationActions(): readonly IAction[] {
		return this.orderedActions.filter(action => action.enabled);
	}

	focus(): void {
		this.navigation.focus();
	}

	private getHoverPosition(): HoverPosition {
		const location = this.configurationService.getValue<SessionsActivityBarLocation>(SessionsConfiguration.activityBarLocation);
		return getActivityHoverPosition(location === 'auto' ? ActivityBarPosition.DEFAULT : location, 'left');
	}

	public showContextMenu(event: MouseEvent | KeyboardEvent): void {
		event.preventDefault();
		event.stopPropagation();
		this.contextMenuService.showContextMenu({
			getAnchor: () => event.type === 'contextmenu'
				? { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY, targetWindow: this.domNode.ownerDocument.defaultView ?? undefined }
				: event.target as HTMLElement,
			getActions: () => this.getContextMenuActions(event.target as Element),
			iconPlacement: 'trailing',
			getCheckedActionsRepresentation: () => 'radio',
			autoSelectFirstItem: event.type === 'keydown',
		});
	}

	private getContextMenuActions(target: Element): readonly IAction[] {
		const id = target.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		// Menu actions snapshot their conditions; a detached scope keeps the target out of window state.
		using context = this.contextKeys.createScoped(h(this.domNode.ownerDocument, 'div'));
		if (id) ActivityBarItemContext.bindTo(context).set(id);
		SessionsActivityBarLocationContext.bindTo(context).set(this.configurationService.getValue<SessionsActivityBarLocation>(SessionsConfiguration.activityBarLocation));
		const groups = this.menus.getMenuActions(Menus.ActivityBarContext, { renderShortTitle: true }, context);
		const restoreOrder = this.order.length > 0 && (!id || id === this.moreAction.id) ? [this.restoreOrderAction] : [];
		return Separator.join(
			...groups.filter(([group]) => group !== layoutMenuGroup).map(([, actions]) => [...actions]),
			[...this.getUnpinActions(target)], [...this.getOrderActions(target)],
			...groups.filter(([group]) => group === layoutMenuGroup).map(([, actions]) => [...actions]),
			restoreOrder,
		);
	}

	private getUnpinActions(target: Element): readonly IAction[] {
		const id = target.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		if (!id || !this.moreActionIds.has(id) || !this.pinnedActions.get().has(id)) return [];
		return [{
			id: 'sessions.activity.unpin',
			label: localize('sessions.activity.unpin', 'Unpin from Sidebar'),
			icon: Lxicon.unpin,
			tooltip: '',
			enabled: true,
			run: () => {
				this.setActionPinned(id, false);
				this.navigation.setTabStop(this.moreAction.id);
				this.navigation.focus();
			},
		}];
	}

	private readPinnedActions(): Set<string> {
		const saved = parse(this.storage.get(pinnedActionsKey, StorageScope.PROFILE, '[]'));
		return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []);
	}

	private setActionPinned(id: string, pinned: boolean): void {
		const action = this.actions.get(id);
		if (!action || !this.moreActionIds.has(id)) return;
		const pins = this.readPinnedActions();
		if (pinned) pins.add(id);
		else pins.delete(id);
		this.storage.store(pinnedActionsKey, JSON.stringify([...pins]), StorageScope.PROFILE, StorageTarget.USER);
		status(pinned
			? localize('sessions.activity.pinned', '{0} pinned to the sidebar.', action.label)
			: localize('sessions.activity.unpinned', '{0} unpinned from the sidebar.', action.label));
	}

	private getOrderActions(target: Element): readonly IAction[] {
		const id = target.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		if (!id) return [];
		const actions = this.getNavigationGroup(id);
		const index = actions.findIndex(action => action.id === id);
		if (index < 0) return [];
		const previous = actions[index - 1];
		const next = actions[index + 1];
		return [
			{ id: 'sessions.activity.moveBefore', label: localize('sessions.activity.moveBefore', 'Move earlier'), tooltip: '', enabled: previous !== undefined, run: () => { if (previous) this.moveAction(id, previous.id, 'before'); } },
			{ id: 'sessions.activity.moveAfter', label: localize('sessions.activity.moveAfter', 'Move later'), tooltip: '', enabled: next !== undefined, run: () => { if (next) this.moveAction(id, next.id, 'after'); } },
		];
	}

	private moveAction(id: string, targetId: string, position: 'before' | 'after'): void {
		const group = this.getNavigationGroup(id);
		const action = group.find(action => action.id === id);
		const targetIndex = group.findIndex(action => action.id === targetId);
		if (!action || id === targetId || targetIndex < 0) return;
		// Dropping on either side of the same gap must not move any hidden actions.
		if (group[targetIndex + (position === 'before' ? -1 : 1)] === action) return;
		const actions = this.orderedActions.filter(action => action.id !== id);
		const index = actions.findIndex(action => action.id === targetId) + (position === 'after' ? 1 : 0);
		actions.splice(index, 0, action);
		this.orderedActions = actions;
		// Keep the slots of actions contributed only in the other workspace mode.
		const reordered = actions.map(action => action.id);
		let next = 0;
		this.order = [...this.order.map(id => this.actions.has(id) ? reordered[next++]! : id), ...reordered.slice(next)];
		this.storage.store(actionOrderKey, JSON.stringify(this.order), StorageScope.PROFILE, StorageTarget.USER);
		this.renderNavigation();
		this.restoreNavigationTabStop(id);
		this.navigation.focus();
		const updatedGroup = this.getNavigationGroup(id);
		status(localize('sessions.activity.moved', '{0}, position {1} of {2}', action.label, updatedGroup.indexOf(action) + 1, updatedGroup.length));
	}

	private isPrimary(id: string): boolean {
		return !this.moreActionIds.has(id) && !this.contributedPinIds.has(id);
	}

	private isPinned(id: string): boolean {
		return this.contributedPinIds.has(id) || (this.moreActionIds.has(id) && this.pinnedActions.get().has(id));
	}

	private getNavigationGroup(id: string): readonly ActivityAction[] {
		return this.isPinned(id)
			? this.orderedActions.filter(action => this.isPinned(action.id))
			: this.orderedActions.filter(action => this.isPrimary(action.id));
	}

	private restoreNavigationTabStop(id: string): void {
		const action = id === this.moreAction.id ? this.moreAction : this.actions.get(id);
		if (action?.enabled && this.navigation.hasAction(action)) {
			this.navigation.setTabStop(id);
		} else if (this.navigation.hasAction(this.moreAction)) {
			this.navigation.setTabStop(this.moreAction.id);
		}
	}

	private renderNavigation(options?: { readonly retainOpenDropdowns?: boolean; }): void {
		const primary = this.orderedActions.filter(action => this.isPrimary(action.id));
		const pinned = this.orderedActions.filter(action => this.isPinned(action.id));
		const optional = this.orderedActions.filter(action => this.moreActionIds.has(action.id));
		let visiblePrimary = primary;
		let visiblePins = pinned;
		if (this.horizontal) {
			const bar = this.navigation.domNode;
			const availableWidth = bar.getBoundingClientRect().width;
			const styles = getWindow(bar).getComputedStyle(bar);
			const actionWidth = Number.parseFloat(styles.getPropertyValue('--ash-spacing-size240'));
			const separatorWidth = Number.parseFloat(styles.getPropertyValue('--ash-strokeThickness')) || 1;
			// A hidden sidebar is measured again when it becomes visible.
			if (availableWidth > 0 && actionWidth > 0) {
				const gap = Number.parseFloat(styles.columnGap) || 0;
				const separator = primary.length > 0 && pinned.length > 0 ? [this.shortcutSeparator] : [];
				const count = getFittingActionCount([...primary, ...separator, ...pinned], this.moreAction, {
					availableWidth,
					gap,
					getWidth: action => action === this.shortcutSeparator ? separatorWidth : actionWidth,
					hasMenuActions: optional.length > 0,
				});
				visiblePins = pinned.slice(0, Math.max(0, count - primary.length - separator.length));
				if (visiblePins.length === 0) {
					// The overflow helper drops trailing separators. Reserve the divider with More when it is the only shortcut.
					const primaryCount = getFittingActionCount(primary, this.moreAction, {
						availableWidth,
						gap,
						getWidth: action => action === this.moreAction ? actionWidth + separatorWidth + gap : actionWidth,
						hasMenuActions: optional.length > 0 || pinned.length > 0,
					});
					visiblePrimary = primary.slice(0, primaryCount);
				}
			}
		}
		this.menuActions = [...new Set([...primary.slice(visiblePrimary.length), ...optional, ...pinned.slice(visiblePins.length)])];
		const shortcuts = this.menuActions.length > 0 ? [...visiblePins, this.moreAction] : visiblePins;
		const activeElement = this.domNode.ownerDocument.activeElement;
		const focusedAction = isHTMLElement(activeElement) ? this.navigation.getAction(activeElement) : undefined;
		this.navigation.setActions([
			...visiblePrimary,
			...(visiblePrimary.length > 0 && shortcuts.length > 0 ? [this.shortcutSeparator] : []),
			...shortcuts,
		], options);
		if (focusedAction && this.menuActions.some(action => action === focusedAction) && !this.navigation.hasAction(focusedAction)) {
			this.restoreNavigationTabStop(focusedAction.id);
			this.navigation.focus();
		}
	}

	private readOrder(): string[] {
		const read = (saved: string | undefined): string[] => {
			if (saved === undefined) return [];
			const order: unknown = parse(saved);
			if (!Array.isArray(order) || !order.every(id => typeof id === 'string') || new Set(order).size !== order.length) {
				throw new TypeError(localize('sessions.activity.invalidOrder', 'Saved navigation order is invalid.'));
			}
			return order;
		};
		const saved = this.storage.get(actionOrderKey, StorageScope.PROFILE);
		const oldPages = this.storage.get(previousPageOrderKey, StorageScope.PROFILE);
		const oldCode = this.storage.get(previousCodeOrderKey, StorageScope.PROFILE);
		if (saved === undefined && oldPages === undefined && oldCode === undefined) return [];
		const chatOrder = saved === undefined
			? read(oldPages).map(id => id === 'colab' ? 'sessions.open.collaboration' : `sessions.open.${id}`)
			: read(saved);
		// Keep the established Chat order and append entries that were saved only in Code.
		const migrated = [...new Set([...chatOrder, ...read(oldCode)].map(id => {
			if (id === 'sessions.open.chat') return 'sessions.newSession';
			return id === 'sessions.open.design' ? 'sessions.open.artifacts' : id;
		}).filter(id => id !== 'sessions.open.code' && id !== 'sessions.open.teams' && id !== 'sessions.search'))];
		const serialized = JSON.stringify(migrated);
		if (serialized !== saved) this.storage.store(actionOrderKey, serialized, StorageScope.PROFILE, StorageTarget.USER);
		if (oldPages !== undefined) this.storage.remove(previousPageOrderKey, StorageScope.PROFILE);
		if (oldCode !== undefined) this.storage.remove(previousCodeOrderKey, StorageScope.PROFILE);
		return migrated;
	}

	public updateHelpHint(hint: string | undefined): void {
		const label = localize('sessions.activity.navigation', 'Navigation');
		this.navigation.domNode.setAttribute('aria-label', hint ? localize('sessions.activity.helpHint', '{0}. {1}', label, hint) : label);
	}
}

class MoreActionViewItem extends DropdownMenuActionViewItem {
	constructor(action: IAction, contextMenus: IContextMenuService, getActions: () => readonly IAction[], pinControls: {
		readonly canPin: (id: string) => boolean;
		readonly pins: IObservable<ReadonlySet<string>>;
		readonly setPinned: (id: string, pinned: boolean) => void;
	}) {
		super(action, getActions, {
			showContextMenu: delegate => contextMenus.showContextMenu({
				...delegate,
				getActionViewItem: (item, options) => {
					const menuOptions = { ...options, useEventAsContext: true };
					return pinControls.canPin(item.id) ? new PinnableMenuActionViewItem(item, menuOptions,
						pinControls.pins.map(ids => ids.has(item.id)), pinned => pinControls.setPinned(item.id, pinned)) : new MenuActionViewItem(item, menuOptions);
				},
				getMenuClassName: () => 'ash-sessions-navigation-menu',
				iconPlacement: 'leading-with-trailing-check',
				getCheckedActionsRepresentation: () => 'radio',
			}),
		}, { buttonStyles: defaultButtonStyles }, () => ({ anchorAxisAlignment: AnchorAxisAlignment.Horizontal }));
	}

	protected override createButton(container: HTMLElement, options: IButtonOptions): Button {
		const button = super.createButton(container, { ...options, iconOnly: true });
		button.element.classList.add('ash-sessions-activity-item', 'ash-sessions-activity-more');
		return button;
	}
}

class PinnableMenuActionViewItem extends MenuActionViewItem {
	private readonly pinItem: ButtonActionViewItem;

	constructor(action: IAction, options: MenuActionViewItemOptions, pinned: IObservable<boolean>, setPinned: (pinned: boolean) => void) {
		super(action, { ...options, checkmark: 'hidden' });
		this.pinItem = this._register(new SidebarPinActionViewItem(action, options, pinned, setPinned, () => this.focus()));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-sessions-navigation-menu-row');
		this.button.element.classList.add('ash-sessions-navigation-menu-primary');
		this.pinItem.render(container);
		this._register(addDisposableListener(this.button.element, 'keydown', event => {
			if (event.key !== 'ArrowRight') return;
			event.preventDefault();
			this.pinItem.focus();
		}));
	}
}

class SidebarPinActionViewItem extends ButtonActionViewItem {
	constructor(
		private readonly entry: IAction,
		options: ActionViewItemOptions,
		private readonly pinned: IObservable<boolean>,
		setPinned: (pinned: boolean) => void,
		private readonly focusPrimary: () => void,
	) {
		super({
			id: 'sessions.activity.pin', label: '', tooltip: '', enabled: true, run: () => setPinned(!pinned.get()),
		}, { ...options, iconOnly: true, actionRunner: undefined });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const button = this.button.element;
		button.classList.add('ash-sessions-navigation-menu-pin');
		button.setAttribute('role', 'menuitem');
		this._register(autorun(reader => {
			const pinned = this.pinned.read(reader);
			const label = pinned
				? localize('sessions.activity.unpinItem', 'Unpin {0} from Sidebar', this.entry.label)
				: localize('sessions.activity.pin', 'Pin {0} to Sidebar', this.entry.label);
			this.button.icon = pinned ? Lxicon.pinFilled : Lxicon.pin;
			this.button.setTitle(label);
			button.setAttribute('aria-label', label);
		}));
		this.setTabbable(false);
		this._register(addDisposableListener(button, 'keydown', event => {
			if (event.key === 'ArrowLeft') {
				event.preventDefault();
				this.focusPrimary();
			} else if (event.key === 'Enter' || event.key === ' ') {
				// Leave activation to the native button instead of the menu's primary action.
				event.stopPropagation();
			}
		}));
	}
}

/** Retain the button identity while menus resolve changing context keys. */
class ActivityAction implements IAction {
	public readonly current;
	public readonly id: string;
	constructor(action: IAction) {
		this.id = action.id;
		this.current = observableValue<IAction>(this, action);
	}
	public get label(): string { return this.current.get().label; }
	public get tooltip(): string { return this.current.get().tooltip; }
	public get icon(): IAction['icon'] { return this.current.get().icon; }
	public get enabled(): boolean { return this.current.get().enabled; }
	public get checked(): boolean | undefined { return this.current.get().checked; }
	public run(event?: MouseEvent | KeyboardEvent): unknown {
		// Keyboard and assistive activation generate a click with zero detail.
		const action = this.current.get();
		return event?.type === 'click' && event.detail > 0 ? action.run(pointerNavigation) : action.run();
	}
}
