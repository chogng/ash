import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import type { DropdownIndicatorOptions } from '../../../base/browser/ui/dropdown/dropdown.js';
import { DropdownMenuActionViewItem, type DropdownMenuActionViewItemOptions } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { DropdownWithPrimaryActionViewItem } from './dropdownWithPrimaryActionViewItem.js';
import { defaultButtonStyles } from '../../theme/browser/defaultStyles.js';
import { prepareActions } from '../../../base/browser/ui/actionbar/actionbar.js';
import { ToolBar, type ToolBarOptions } from '../../../base/browser/ui/toolbar/toolbar.js';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { localize } from '../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../commands/common/commands.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { Separator, SubmenuAction, type IAction } from '../../../base/common/actions.js';
import { Emitter } from '../../../base/common/event.js';
import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import { addDisposableListener, getWindow, getWindowId, isElement } from '../../../base/browser/dom.js';
import type { IContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../contextview/browser/contextView.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { IActionViewItemService } from './actionViewItemService.js';
import { createActionViewItem, getActionBarActions } from './menuEntryActionViewItem.js';
import { IMenuService, joinContextMenuGroups, MenuId, MenuItemAction, SubmenuItemAction, type MenuActionGroup, type IMenu, type IMenuActionOptions } from '../common/actions.js';

/** A primary action can share its toolbar slot with a menu of related actions. */
export interface IToolBarAction extends IAction {
	readonly iconOnly?: boolean;
	readonly presentation?: ActionViewItemOptions['buttonPresentation'];
	readonly dropdown?: {
		readonly label: string;
		readonly actions: readonly IAction[];
		readonly separateButtons?: boolean;
	};
}

/** A toolbar dropdown is already a submenu when used in overflow or a context menu. */
export class ToolBarMenu extends SubmenuAction {
	override readonly tooltip = this.label;
	override readonly checked: boolean | undefined;

	constructor(
		id: string, label: string, actions: readonly IAction[], icon: IAction['icon'],
		readonly options: Pick<DropdownMenuActionViewItemOptions, 'indicator' | 'buttonClassName'> & {
			readonly enabled?: boolean;
			readonly checked?: boolean;
		} = {},
	) {
		super(id, label, actions, icon, undefined, options.enabled);
		this.checked = options.checked;
	}
}

function splitMenu(action: IToolBarAction, icon?: IAction['icon']): ToolBarMenu | undefined {
	const dropdown = action.dropdown;
	if (!dropdown) return undefined;
	// The primary action can be a child of this menu. A distinct ID avoids a menu cycle.
	return new ToolBarMenu(action.id + '.menu', dropdown.label, dropdown.actions, icon, { enabled: action.enabled });
}

const configureShortcutCommand = 'workbench.action.openKeyboardShortcuts';

export const enum HiddenItemStrategy {
	NoHide = -1,
	Ignore = 0,
	RenderInSecondaryGroup = 1,
}

export interface IWorkbenchToolBarOptions extends DropdownIndicatorOptions, Omit<ToolBarOptions, 'buttonStyles' | 'contextMenuProvider'> {
	/** Default presentation of instance actions. Contributed commands keep their registered views. */
	readonly iconOnly?: boolean;
	/** Hosts opt in to personalization. Temporary and row toolbars keep their original actions. */
	readonly hiddenItemStrategy?: HiddenItemStrategy;
	readonly alwaysShownItems?: readonly string[];
	readonly configureKeybinding?: boolean;
	readonly resetMenu?: MenuId | false;
	readonly contextMenu?: MenuId;
	readonly getContextMenuActions?: () => readonly IAction[];
	readonly menuOptions?: IMenuActionOptions;
	readonly contextKeyService?: IContextKeyService;
	readonly menuService?: IMenuService;
	readonly commandService?: ICommandService;
	readonly overflowBehavior?: { readonly maxItems: number; readonly exempted?: readonly string[]; };
	readonly telemetrySource?: string;
	readonly telemetryService?: ITelemetryService;
}

/**
 * Adapts platform action representations to the base ToolBar.
 *
 * Callers still own the primary and secondary action lists. Menu-backed
 * population belongs to MenuWorkbenchToolBar.
 */
export class WorkbenchToolBar extends ToolBar {
	constructor(
		container: HTMLElement,
		contextMenuProvider: IContextMenuProvider,
		options: IWorkbenchToolBarOptions = {},
	) {
		super(container, {
			...options,
			responsiveBehavior: options.responsiveBehavior && {
				...options.responsiveBehavior,
				getOverflowAction: options.responsiveBehavior.getOverflowAction ?? (action => splitMenu(action, action.icon) ?? action),
			},
			buttonStyles: defaultButtonStyles,
			contextMenuProvider,
			actionViewItemProvider: (action: IToolBarAction, itemOptions) => {
				const viewOptions = options.compactIndicator === undefined ? itemOptions : { ...itemOptions, compactIndicator: options.compactIndicator };
				const custom = options.actionViewItemProvider?.(action, viewOptions) ?? createActionViewItem(action, contextMenuProvider, viewOptions);
				if (custom || action instanceof Separator) return custom;
				const iconOnly = action.iconOnly ?? options.iconOnly;
				if (!action.dropdown && !(action instanceof ToolBarMenu) && iconOnly === undefined && !action.presentation &&
					(!(action instanceof SubmenuAction) || options.compactIndicator === undefined)) return undefined;
				const controls = {
					...viewOptions,
					iconOnly,
					buttonPresentation: action.presentation ?? itemOptions.buttonPresentation,
				};
				const menu = splitMenu(action);
				if (menu) {
					return new DropdownWithPrimaryActionViewItem(action, menu, menu.actions, contextMenuProvider, {
						...controls, separateButtons: action.dropdown?.separateButtons,
					});
				}
				if (action instanceof SubmenuAction) {
					const dropdown = action instanceof ToolBarMenu ? action.options : undefined;
					return new DropdownMenuActionViewItem(action, action.loadActions ?? action.actions, contextMenuProvider, {
						...controls,
						indicator: dropdown?.indicator ?? 'visible',
						buttonClassName: dropdown?.buttonClassName,
					});
				}
				return new ButtonActionViewItem(action, controls);
			},
		});
		this.settings = options;
		this.provider = contextMenuProvider;
		if ((options.hiddenItemStrategy ?? HiddenItemStrategy.NoHide) !== HiddenItemStrategy.NoHide
			|| options.configureKeybinding || options.contextMenu || options.getContextMenuActions) {
			this._register(addDisposableListener(this.element, 'contextmenu', event => this.showContextMenu(event)));
			// An explicit toolbar context menu takes precedence over the focused dropdown.
			this._register(addDisposableListener(this.element, 'keydown', event => {
				if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) this.showContextMenu(event);
			}, true));
		}
		const { telemetryService, telemetrySource } = options;
		if (telemetryService && telemetrySource) {
			this._register(this.actionBar.onWillRun(({ action }) => {
				// Instance action IDs can contain resource names. Only report registered commands.
				if (!CommandsRegistry.hasCommand(action.id)) return;
				telemetryService.publicLog2<{ id: string; from: string; }, {
					owner: 'ash';
					comment: 'Registered commands invoked from a toolbar.';
					id: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Command identifier.'; };
					from: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Toolbar location.'; };
				}>('workbenchActionExecuted', { id: action.id, from: telemetrySource });
			}));
		}
	}

	private readonly settings: IWorkbenchToolBarOptions;
	private readonly provider: IContextMenuProvider;
	private customizable: (MenuItemAction | SubmenuItemAction)[] = [];
	private canHideLast = false;
	private forcedVisible?: IAction;
	private refreshVisibility?: () => void;

	override setActions(primary: readonly IAction[], secondary: readonly IAction[] = [], trailing: readonly IAction[] = []): void {
		this.actionBar.runWhenIdle(() => {
			// The manual variant has no IMenu subscription to re-apply a customization.
			if ((this.settings.hiddenItemStrategy ?? HiddenItemStrategy.NoHide) !== HiddenItemStrategy.NoHide) {
				this.refreshVisibility = () => this.setActions(primary, secondary, trailing);
			}
			this.applyActions(primary, secondary, trailing, false);
		});
	}

	private alwaysShown(action: IAction): boolean {
		if (action instanceof SubmenuItemAction && action.item.isAlwaysShown) return true;
		const id = action instanceof SubmenuItemAction ? action.item.submenu.id : action.id;
		return !!this.settings.alwaysShownItems?.includes(id);
	}

	protected override applyActions(primary: readonly IAction[], secondary: readonly IAction[], trailing: readonly IAction[], update: boolean): void {
		const { hiddenItemStrategy: strategy = HiddenItemStrategy.NoHide, overflowBehavior } = this.settings;
		if (strategy === HiddenItemStrategy.NoHide && !overflowBehavior) {
			super.applyActions(primary, secondary, trailing, update);
			return;
		}
		this.customizable = [];
		this.forcedVisible = undefined;
		const hidden = new Set<IAction>();
		for (const action of primary) {
			if (strategy === HiddenItemStrategy.NoHide || this.alwaysShown(action)) continue;
			if (!(action instanceof MenuItemAction || action instanceof SubmenuItemAction) || !action.hideActions) continue;
			this.customizable.push(action);
			if (action.hideActions.isHidden) hidden.add(action);
		}
		const visible = primary.filter(action => action.id !== Separator.ID && !hidden.has(action));
		// Context changes can remove the last previously visible action. Leave a route back to customization.
		if (strategy === HiddenItemStrategy.Ignore && !visible.length && !trailing.length && this.customizable.length) {
			this.forcedVisible = this.customizable[0];
			hidden.delete(this.forcedVisible);
			visible.push(this.forcedVisible);
		}
		this.canHideLast = strategy !== HiddenItemStrategy.Ignore || visible.length > 1 || trailing.length > 0;
		const limit = overflowBehavior?.maxItems ?? Infinity;
		const exempt = (action: IAction) => this.alwaysShown(action) || overflowBehavior?.exempted?.includes(action.id);
		let remaining = Math.max(0, Math.trunc(limit) - visible.filter(exempt).length);
		const inline: IAction[] = [];
		const extra: IAction[] = [];
		for (const action of primary) {
			if (action.id === Separator.ID) {
				inline.push(action);
				extra.push(action);
			} else if (hidden.has(action)) {
				if (strategy === HiddenItemStrategy.RenderInSecondaryGroup) extra.push(action);
			} else if (exempt(action) || remaining-- > 0) {
				inline.push(action);
			} else {
				extra.push(splitMenu(action, action.icon) ?? action);
			}
		}
		super.applyActions(inline, Separator.join(prepareActions(extra), secondary), trailing, update);
	}

	private showContextMenu(event: MouseEvent | KeyboardEvent): void {
		if (event.defaultPrevented || !isElement(event.target) || event.target.closest('.ash-toolbar') !== this.element) return;
		const target = event.target.closest<HTMLElement>('.ash-action-view-item');
		const action = target && this.getItemAction(target);
		if (!action || action.id === Separator.ID) return;
		const { menuService, commandService, contextMenu, menuOptions, contextKeyService } = this.settings;
		const groups: MenuActionGroup[] = contextMenu && menuService
			? [...menuService.getMenuActions(contextMenu, menuOptions, contextKeyService)] : [];
		const create = (id: string, label: string, run: () => unknown, enabled = true): IAction => ({ id, label, tooltip: label, enabled, run });
		if (this.settings.configureKeybinding && commandService && CommandsRegistry.hasCommand(configureShortcutCommand)
			&& !(action instanceof SubmenuAction)
			&& (action instanceof MenuItemAction || CommandsRegistry.hasCommand(action.id))) {
			groups.push(['4_manage', [create('configureKeybinding/' + action.id, localize('quickAccess.configureKeybinding', 'Configure Keybinding'),
				() => commandService.executeCommand(configureShortcutCommand, '@command:' + action.id))]]);
		}

		const refresh = this.refreshVisibility;
		const change = (edit: () => void) => {
			edit();
			// A menu-backed host refreshes through its IMenu subscription.
			if (!this.isDisposed && this.refreshVisibility === refresh) refresh?.();
		};
		const toggles: IAction[] = [];
		const resets = new Map<MenuId, () => void>();
		let modified = false;
		const seen = new Set<string>();
		for (const item of this.customizable) {
			const state = item.hideActions!;
			const key = state.menuId.id + '/' + state.id;
			const checked = !state.isHidden || item === this.forcedVisible;
			const enabled = this.canHideLast || !checked;
			if (item === action) {
				groups.push(['2_organize', [create('hide/' + key, localize('toolbar.hide', 'Hide {0}', item.label),
					() => change(() => state.setHidden(true)), enabled)]]);
			}
			if (seen.has(key)) continue;
			seen.add(key);
			modified ||= state.isModifiedFromDefault;
			resets.set(state.menuId, state.reset);
			toggles.push({ ...create('toggle/' + key, item.label, () => change(() => state.setHidden(checked)), enabled), checked });
		}
		if (toggles.length) groups.push(['1_state', toggles]);
		if (modified && this.settings.resetMenu !== false) {
			const root = this.settings.resetMenu;
			const menuIds = new Set(resets.keys());
			if (root) menuIds.add(root);
			groups.push(['4_manage', [create('resetThisMenu', localize('toolbar.resetMenu', 'Reset Menu'), () => change(() => {
				if (menuService?.resetHiddenStates) menuService.resetHiddenStates([...menuIds]);
				else for (const reset of resets.values()) reset();
			}))]]);
		}
		const actions = Separator.join(joinContextMenuGroups(groups), this.settings.getContextMenuActions?.() ?? []);
		if (!actions.length) return;
		event.preventDefault();
		event.stopPropagation();
		const keyboard = event.type === 'keydown';
		const button = event.target.closest<HTMLElement>('button,[tabindex]') ?? target;
		const anchor = 'clientX' in event ? { x: event.clientX, y: event.clientY, targetWindow: getWindow(target) } : button;
		this.provider.showContextMenu({
			getAnchor: () => anchor, getActions: () => actions, getActionsContext: () => this.actionBar.context,
			focusRestore: button, autoSelectFirstItem: keyboard, getCheckedActionsRepresentation: () => 'checkbox',
		});
	}
}

export interface IMenuWorkbenchToolBarOptions extends IWorkbenchToolBarOptions {
	/** Supplies the popup surface for a host with its own contextual menus. */
	readonly contextMenuProvider?: IContextMenuProvider;
	/** Initial action context, available to registered view factories during construction. */
	readonly actionContext?: unknown;
	readonly leadingActions?: readonly IAction[];
	readonly eventDebounceDelay?: number;
	readonly toolbarOptions?: IToolBarRenderOptions;
}

export interface IToolBarRenderOptions {
	readonly primaryGroup?: string | ((group: string) => boolean);
	readonly shouldInlineSubmenu?: (action: SubmenuAction, group: string, groupSize: number) => boolean;
	readonly useSeparatorsInPrimaryActions?: boolean;
}

/** Keeps a WorkbenchToolBar synchronized with one registered menu location. */
export class MenuWorkbenchToolBar extends WorkbenchToolBar {
	private readonly changeMenuItemsEmitter = this._register(new Emitter<this>());
	readonly onDidChangeMenuItems = this.changeMenuItemsEmitter.event;
	private readonly menuOptions: IMenuActionOptions | undefined;
	private readonly toolbarOptions: IToolBarRenderOptions | undefined;
	private leadingActions: readonly IAction[];
	private additionalPrimary: readonly IAction[] = [];
	private additionalSecondary: readonly IAction[] = [];
	private menuTrailingActions: readonly IAction[] = [];
	private readonly menu: IMenu;
	private readonly scheduler?: RunOnceScheduler;
	private notify = false;
	private structural = false;

	constructor(
		container: HTMLElement,
		menuId: MenuId,
		options: IMenuWorkbenchToolBarOptions | undefined,
		@IMenuService menuService: IMenuService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IActionViewItemService actionViewItems: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		options ??= {};
		super(container, options.contextMenuProvider ?? contextMenuService, {
			resetMenu: menuId,
			...options,
			menuService,
			commandService: options.commandService ?? (options.configureKeybinding ? instantiationService.getOptional(ICommandService) : undefined),
			telemetryService: options.telemetryService ?? (options.telemetrySource ? instantiationService.getOptional(ITelemetryService) : undefined),
			actionViewItemProvider: (action, itemOptions) => {
				const itemId = action instanceof SubmenuItemAction ? action.item.submenu : action.id;
				const factory = actionViewItems.lookUp(menuId, itemId);
				if (!factory) return options.actionViewItemProvider?.(action, itemOptions);
				return factory(action, { ...itemOptions, actionContext: options.actionContext }, instantiationService, getWindowId(getWindow(container)) ?? 0);
			},
		});
		this.leadingActions = options.leadingActions ?? [];
		this.menuOptions = options.menuOptions;
		this.toolbarOptions = options.toolbarOptions;
		const menu = this._register(menuService.createMenu(menuId, options.contextKeyService));
		this.menu = menu;
		this.context = options.actionContext;
		if (options.eventDebounceDelay) {
			this.scheduler = this._register(new RunOnceScheduler(() => this.update(false), options.eventDebounceDelay));
		}
		this._register(menu.onDidChange(event => {
			this.notify = true;
			this.structural ||= event.isStructuralChange;
			if (this.scheduler) this.scheduler.schedule();
			else this.update(false);
		}));
		this._register(actionViewItems.onDidChange(changedMenu => {
			if (changedMenu !== menuId) return;
			this.notify = true;
			this.update();
		}));
		this.update();
	}

	refresh(): void {
		this.update();
	}

	setLeadingActions(actions: readonly IAction[]): void {
		this.leadingActions = actions;
		this.update();
	}

	/** Instance actions and menu contributions share the same measurements and overflow menu. */
	setAdditionalActions(primary: readonly IAction[], secondary: readonly IAction[] = [], trailing: readonly IAction[] = []): void {
		this.additionalPrimary = primary;
		this.additionalSecondary = secondary;
		this.menuTrailingActions = trailing;
		this.update(false);
	}

	setTrailingActions(actions: readonly IAction[]): void {
		this.menuTrailingActions = actions;
		this.update();
	}

	override setActions(_primaryActions: readonly IAction[], _secondaryActions: readonly IAction[] = []): never {
		throw new Error('MenuWorkbenchToolBar actions are owned by its MenuId');
	}

	private update(isStructuralChange = true): void {
		this.structural ||= isStructuralChange;
		this.scheduler?.cancel();
		this.actionBar.runWhenIdle(() => {
			const structural = this.structural;
			const notify = this.notify;
			this.structural = this.notify = false;
			if (this.renderMenu(structural) && notify) this.changeMenuItemsEmitter.fire(this);
		});
	}

	private renderMenu(isStructuralChange: boolean): boolean {
		const groups = this.menu.getActions(this.menuOptions);
		const { primary, secondary } = getActionBarActions(
			groups,
			this.toolbarOptions?.primaryGroup,
			this.toolbarOptions?.shouldInlineSubmenu,
			this.toolbarOptions?.useSeparatorsInPrimaryActions,
		);
		const actions = Separator.join([...this.leadingActions, ...primary], this.additionalPrimary);
		const menuActions = Separator.join(secondary, this.additionalSecondary);
		const empty = actions.length === 0 && menuActions.length === 0 && this.menuTrailingActions.length === 0;
		// Scoped menus can depend on a changed key while all their actions remain hidden.
		if (empty && this.element.hidden && this.element.classList.contains('empty')) return false;
		if (this.element.hidden !== empty) this.element.hidden = empty;
		this.element.classList.toggle('empty', empty);
		super.applyActions(actions, menuActions, this.menuTrailingActions, !isStructuralChange);
		return true;
	}
}
