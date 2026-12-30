import { isSidebarFooterToggle, sidebarFooterActions } from '../sidebarFooter.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './media/activityBarPart.css';
import { addDisposableListener, closestAcrossShadowRoots, getComposedEventTarget, h, isElement } from '../../../../base/browser/dom.js';
import { parse } from '../../../../base/common/json.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { combinedDisposable, Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { CompositeActionViewItem, getActivityHoverPosition, type ICompositeBarActionViewItemOptions } from '../../../../workbench/browser/parts/compositeBarActions.js';
import { ActivityBarPosition } from '../../../../workbench/common/configuration.js';
import { getFeatureMaturityInfo } from '../../../../workbench/common/featureMaturity.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Badge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { constObservable, observableValue } from '../../../../base/common/observable.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { IMenuService, MenuId, MenuItemAction, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { pointerNavigation, OPEN_AGENT_WINDOW_MODE_COMMAND, type AgentWindowMode } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ActivityBarItemContext, AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { CUSTOMIZE_SIDEBAR_COMMAND_ID } from '../../../common/sessionCommands.js';

import { bindSidebarShortcut } from '../../../../workbench/contrib/sessions/browser/parts/sidebar/sidebarShortcut.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { showSidebarDialog } from './sidebarDialog.js';

const newSessionId = 'sessions.newSession';

function isCustomizable(id: string): boolean {
	return id !== newSessionId && id !== CUSTOMIZE_SIDEBAR_COMMAND_ID;
}

interface Layout {
	readonly order: readonly string[];
	readonly overrides: ReadonlyMap<string, boolean>;
}

function layoutKey(mode: AgentWindowMode): string {
	return 'sessions.sidebar.layout.' + mode;
}

function ordered<T extends IAction>(actions: readonly T[], order: readonly string[]): T[] {
	const byId = new Map(actions.map(action => [action.id, action]));
	const result: T[] = [];
	for (const id of order) {
		const item = byId.get(id);
		if (item) result.push(item);
		byId.delete(id);
	}
	return [...result, ...byId.values()];
}

/** Keep unavailable contributions in their saved slots. */
function reordered(layout: Layout, items: readonly IAction[], id: string, target: string, after: boolean): Layout {
	const ids = items.map(item => item.id);
	if (id === target || !ids.includes(id) || !ids.includes(target)) return layout;
	const next = ids.filter(value => value !== id);
	next.splice(next.indexOf(target) + Number(after), 0, id);
	let index = 0;
	const order = layout.order.map(value => ids.includes(value) ? next[index++]! : value);
	return { ...layout, order: [...order, ...next.slice(index)] };
}

/** Owns the sidebar navigation and its per-mode customization. */
export class ActivityBar extends Disposable {
	public readonly domNode: HTMLDivElement;
	private readonly navigation: ActionBar;
	private readonly restoreOrderAction: IAction;
	private readonly actions = new Map<string, ActivityAction>();
	private defaults = new Set<string>();
	private layout: Layout = { order: [], overrides: new Map() };
	private orderedActions: ActivityAction[] = [];
	private draggedActionId: string | undefined;
	private readonly showLabels = constObservable(true);

	constructor(
		container: HTMLElement,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IMenuService private readonly menus: IMenuService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IKeybindingService keybindings: IKeybindingService,
		@IStorageService private readonly storage: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this.domNode = h(container.ownerDocument, 'div');
		this.domNode.className = 'ash-sessions-activity-content';
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		const menu = this._register(menus.createMenu(Menus.ActivityBar, contextKeys));
		this.navigation = this._register(new ActionBar(this.domNode, {
			actionViewItemOptions: { buttonStyles: defaultButtonStyles },
			ariaLabel: localize('sessions.activity.navigation', 'Navigation'),
			orientation: 'vertical',
			actionViewItemProvider: action => {
				const options: ICompositeBarActionViewItemOptions = {
					presentation: 'navigation',
					navigationClassName: 'ash-sessions-activity-item',
					showNavigationLabels: this.showLabels,
					onDidChange: (action as ActivityAction).current.onDidChange,
					hoverOptions: { position: () => getActivityHoverPosition(ActivityBarPosition.DEFAULT, 'left') },
				};
				return new ActivityActionViewItem(action, options, contextKeys, menus, instantiation, keybindings);
			},
			dragAndDrop: {
				isDropTarget: target => target instanceof ActivityAction && isCustomizable(target.id),
				canDrop: (_event, target) => this.draggedActionId !== undefined && target instanceof ActivityAction,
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
		this._register(this.navigation.onDidRun(({ error }) => {
			if (error !== undefined) onUnexpectedError(error);
		}));
		this.navigation.domNode.classList.add('ash-sessions-navigation', 'ash-activity-bar-navigation');
		const updateActions = (): void => {
			const groups = menu.getActions({ shouldForwardArgs: true });
			this.layout = this.readLayout(this.mode);
			const { entries, defaults } = this.navigationItems(groups);
			this.defaults = defaults;
			for (const id of this.actions.keys()) {
				if (!entries.some(action => action.id === id)) { this.actions.delete(id); }
			}
			for (const action of entries) {
				const retained = this.actions.get(action.id);
				if (retained) { retained.current.set(action); }
				else { this.actions.set(action.id, new ActivityAction(action)); }
			}
			const registered = entries.map(action => this.actions.get(action.id)!);
			this.orderedActions = ordered(registered.filter(action => isCustomizable(action.id)), this.layout.order);
			this.renderNavigation();
		};
		this.restoreOrderAction = {
			id: 'sessions.action.activityBar.restoreDefaultOrder',
			label: localize('sessions.activity.restoreDefaultOrder', 'Restore Default Navigation Order'),
			tooltip: '',
			enabled: true,
			run: () => {
				this.save(this.mode, { ...this.layout, order: [] });
				status(localize('sessions.activity.defaultOrderRestored', 'Default navigation order restored.'));
			},
		};
		this._register(menu.onDidChange(updateActions));
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === layoutKey(this.mode)) updateActions();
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

	private get mode(): AgentWindowMode {
		return this.contextKeys.getValue(AgentWindowModeContext.key) === 'code' ? 'code' : 'chat';
	}

	private navigationItems(groups: ReturnType<IMenuService['getMenuActions']>) {
		const primary = groups.flatMap(([group, items]) => group === 'more' ? [] : items);
		const optional = groups.flatMap(([group, items]) => group === 'more' ? items : []);
		return { entries: [...primary, ...optional], defaults: new Set(primary.map(item => item.id)) };
	}

	private readLayout(mode: AgentWindowMode): Layout {
		const data: unknown = parse(this.storage.get(layoutKey(mode), StorageScope.PROFILE, '{}'));
		const overrides = new Map<string, boolean>();
		if (data && typeof data === 'object' && 'order' in data && Array.isArray(data.order)
			&& data.order.every(id => typeof id === 'string') && new Set(data.order).size === data.order.length
			&& 'overrides' in data && data.overrides && typeof data.overrides === 'object' && !Array.isArray(data.overrides)) {
			for (const [id, value] of Object.entries(data.overrides)) {
				if (isCustomizable(id) && typeof value === 'boolean') overrides.set(id, value);
			}
			return { order: data.order.filter(isCustomizable), overrides };
		}
		return { order: [], overrides };
	}

	private save(mode: AgentWindowMode, layout: Layout): void {
		if (!layout.order.length && !layout.overrides.size) this.storage.remove(layoutKey(mode), StorageScope.PROFILE);
		else this.storage.store(layoutKey(mode), JSON.stringify({ order: layout.order, overrides: Object.fromEntries(layout.overrides) }), StorageScope.PROFILE, StorageTarget.USER);
	}

	private setPinned(mode: AgentWindowMode, action: IAction, pinned: boolean, defaultPinned: boolean): void {
		const layout = this.readLayout(mode);
		const overrides = new Map(layout.overrides);
		if (pinned === defaultPinned) overrides.delete(action.id);
		else overrides.set(action.id, pinned);
		this.save(mode, { ...layout, overrides });
		status(pinned
			? localize('sessions.activity.pinned', '{0} pinned to the sidebar.', action.label)
			: localize('sessions.activity.unpinned', '{0} unpinned from the sidebar.', action.label));
	}

	public async customize(owner: HTMLElement): Promise<void> {
		using context = this.contextKeys.createScoped(h(owner.ownerDocument, 'div'));
		const modeKey = AgentWindowModeContext.bindTo(context);
		const selected = await showSidebarDialog(owner, this.mode, this.contextKeys, mode => {
			modeKey.set(mode);
			const { entries, defaults } = this.navigationItems(this.menus.getMenuActions(Menus.ActivityBar, { shouldForwardArgs: true }, context));
			const layout = this.readLayout(mode);
			const items = ordered(entries.filter(action => isCustomizable(action.id)), layout.order);
			return {
				items: items.map(action => new ActivityAction(action)),
				pinned: id => layout.overrides.get(id) ?? defaults.has(id),
				setPinned: (action, value) => this.setPinned(mode, action, value, defaults.has(action.id)),
				move: (id, target, after) => this.save(mode, reordered(this.readLayout(mode), items, id, target, after)),
				reset: () => this.save(mode, { order: [], overrides: new Map() }),
			};
		}, this.instantiation.getOptional(IHostService));
		if (!selected || this.isDisposed) return;
		if (selected.mode !== this.mode) await this.instantiation.get(ICommandService).executeCommand(OPEN_AGENT_WINDOW_MODE_COMMAND, selected.mode);
		const action = this.actions.get(selected.id);
		if (!this.isDisposed && this.mode === selected.mode && action?.enabled) await action.run();
	}

	focus(): void {
		this.navigation.focus();
	}

	public showContextMenu(event: MouseEvent | KeyboardEvent): void {
		event.preventDefault();
		event.stopPropagation();
		const target = getComposedEventTarget(event);
		if (!isElement(target)) return;
		const item = closestAcrossShadowRoots<HTMLElement>(target, '.ash-sessions-activity-item')
			?? closestAcrossShadowRoots(target, '.ash-action-row')?.querySelector<HTMLElement>(':scope > .ash-sessions-activity-item');
		this.contextMenuService.showContextMenu({
			getAnchor: () => 'clientX' in event
				? { x: event.clientX, y: event.clientY, targetWindow: this.domNode.ownerDocument.defaultView ?? undefined }
				: target,
			getActions: () => this.getContextMenuActions(item ?? target),
			menuTarget: item ? { element: item } : undefined,
			iconPlacement: 'trailing',
			getCheckedActionsRepresentation: action => isSidebarFooterToggle(action) ? 'checkbox' : 'radio',
			autoSelectFirstItem: event.type === 'keydown',
		});
	}

	private getContextMenuActions(target: Element): readonly IAction[] {
		const id = target.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		// Menu actions snapshot their conditions; a detached scope keeps the target out of window state.
		using context = this.contextKeys.createScoped(h(this.domNode.ownerDocument, 'div'));
		if (id) ActivityBarItemContext.bindTo(context).set(id);
		const groups = this.menus.getMenuActions(Menus.ActivityBarContext, { renderShortTitle: true }, context);
		return Separator.join(
			...groups.map(([, actions]) => [...actions]),
			[...this.getUnpinActions(target)], [...this.getOrderActions(target)],
			sidebarFooterActions(this.storage),
			[{
				id: CUSTOMIZE_SIDEBAR_COMMAND_ID, label: localize('sessions.sidebar.customize', 'Customize Sidebar…'), tooltip: '', enabled: true,
				run: () => this.instantiation.get(ICommandService).executeCommand(CUSTOMIZE_SIDEBAR_COMMAND_ID)
			}],
			this.layout.order.length ? [this.restoreOrderAction] : [],
		);
	}

	private getUnpinActions(target: Element): readonly IAction[] {
		const id = target.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		const action = id && isCustomizable(id) && this.actions.get(id);
		if (!action) return [];
		return [{
			id: 'sessions.activity.unpin',
			label: localize('sessions.activity.unpin', 'Unpin from Sidebar'),
			icon: Lxicon.unpin,
			tooltip: '',
			enabled: true,
			run: () => {
				this.setPinned(this.mode, action, false, this.defaults.has(action.id));
				this.navigation.focus();
			},
		}];
	}

	private getOrderActions(target: Element): readonly IAction[] {
		const id = target.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		if (!id) return [];
		const actions = this.getVisibleNavigationActions();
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
		const group = this.getVisibleNavigationActions();
		const action = group.find(action => action.id === id);
		const targetIndex = group.findIndex(action => action.id === targetId);
		if (!action || id === targetId || targetIndex < 0) return;
		// Dropping on either side of the same gap must not move any hidden actions.
		if (group[targetIndex + (position === 'before' ? -1 : 1)] === action) return;
		this.save(this.mode, reordered(this.layout, this.orderedActions, id, targetId, position === 'after'));
		this.navigation.setTabStop(id);
		this.navigation.focus();
		const updatedGroup = this.getVisibleNavigationActions();
		status(localize('sessions.activity.moved', '{0}, position {1} of {2}', action.label, updatedGroup.indexOf(action) + 1, updatedGroup.length));
	}

	private getVisibleNavigationActions(): ActivityAction[] {
		return this.orderedActions.filter(action => this.layout.overrides.get(action.id) ?? this.defaults.has(action.id));
	}

	private renderNavigation(): void {
		const first = this.actions.get(newSessionId);
		const more = this.actions.get(CUSTOMIZE_SIDEBAR_COMMAND_ID);
		const visible = this.getVisibleNavigationActions();
		if (first) visible.unshift(first);
		if (more) visible.push(more);
		this.navigation.setActions(visible);
	}

	public updateHelpHint(hint: string | undefined): void {
		const label = localize('sessions.activity.navigation', 'Navigation');
		this.navigation.domNode.setAttribute('aria-label', hint ? localize('sessions.activity.helpHint', '{0}. {1}', label, hint) : label);
	}
}

class ActivityActionViewItem extends CompositeActionViewItem {
	constructor(
		action: IAction,
		options: ICompositeBarActionViewItemOptions,
		private readonly contextKeys: IContextKeyService,
		private readonly menus: IMenuService,
		private readonly instantiation: IInstantiationService,
		private readonly keybindings: IKeybindingService,
	) {
		super(action, options);
	}

	override get draggable(): boolean {
		return isCustomizable(this.action.id);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const context = this._register(this.contextKeys.createScoped(container));
		ActivityBarItemContext.bindTo(context).set(this.action.id);
		const button = this.button!.element;
		button.classList.add('ash-sessions-navigation-item');
		if (this.action.id === CUSTOMIZE_SIDEBAR_COMMAND_ID) button.setAttribute('aria-haspopup', 'dialog');
		const hint = h(container.ownerDocument, 'span', { className: 'ash-sessions-activity-shortcut', attributes: { 'aria-hidden': 'true' } });
		button.append(hint);
		const action = this.action as ActivityAction;
		const badge = this._register(new MutableDisposable<Badge>());
		let badgeLabel: string | undefined;
		const updateBadge = () => {
			const label = action.maturity?.label;
			if (label === badgeLabel) return;
			badgeLabel = label;
			badge.value = label ? new Badge(button, label) : undefined;
			button.append(hint);
		};
		updateBadge();
		this._register(action.current.onDidChange(updateBadge));
		this._register(bindSidebarShortcut(button, hint, action.id, this.keybindings, context, action.current.onDidChange, () => action.maturity?.description));
		if (!this.menus.getMenuActions(Menus.ActivityBarItemToolbar, undefined, context).length) return;
		container.classList.add('ash-action-row');
		const toolbar = this._register(this.instantiation.createInstance(MenuWorkbenchToolBar, container, Menus.ActivityBarItemToolbar, {
			ariaLabel: this.action.label, contextKeyService: context, presentation: 'inline-action',
		}));
		toolbar.element.classList.add('ash-sessions-activity-actions');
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
	public get maturity() {
		const action = this.current.get();
		return action instanceof MenuItemAction ? getFeatureMaturityInfo(action.item.tags, 'navigation') : undefined;
	}
	public get tooltip(): string {
		const action = this.current.get();
		return this.maturity?.description ?? (action.tooltip === action.label ? '' : action.tooltip);
	}
	public get icon(): IAction['icon'] {
		const action = this.current.get();
		return action instanceof MenuItemAction ? action.item.icon : action.icon;
	}
	public get enabled(): boolean { return this.current.get().enabled; }
	public get checked(): boolean | undefined { return this.current.get().checked; }
	public run(event?: MouseEvent | KeyboardEvent): unknown {
		// Keyboard and assistive activation generate a click with zero detail.
		const action = this.current.get();
		return event?.type === 'click' && event.detail > 0 ? action.run(pointerNavigation) : action.run();
	}
}
