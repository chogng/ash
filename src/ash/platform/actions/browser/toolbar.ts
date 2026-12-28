import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import type { DropdownIndicatorOptions } from '../../../base/browser/ui/dropdown/dropdown.js';
import { DropdownMenuActionViewItem, type DropdownMenuActionViewItemOptions } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { DropdownWithPrimaryActionViewItem } from './dropdownWithPrimaryActionViewItem.js';
import { defaultButtonStyles } from '../../theme/browser/defaultStyles.js';
import type { ActionBarOptions, ActionBarOrientation, ActionViewItemProvider } from '../../../base/browser/ui/actionbar/actionbar.js';
import type { AnchorPosition } from '../../../base/browser/ui/contextview/contextview.js';
import { ToolBar, type IToolBarResponsiveBehaviorOptions, type MoreActionsPlacement, type ToolBarPresentation } from '../../../base/browser/ui/toolbar/toolbar.js';
import { Separator, SubmenuAction, type IAction, type IActionRunner } from '../../../base/common/actions.js';
import { Emitter } from '../../../base/common/event.js';
import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import { getWindow, getWindowId } from '../../../base/browser/dom.js';
import type { IContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../contextview/browser/contextView.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { IActionViewItemService } from './actionViewItemService.js';
import { createActionViewItem, getActionBarActions } from './menuEntryActionViewItem.js';
import { IMenuService, MenuId, SubmenuItemAction, type IMenu, type IMenuActionOptions } from '../common/actions.js';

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

export interface IWorkbenchToolBarOptions extends DropdownIndicatorOptions {
	/** Default presentation of instance actions. Contributed commands keep their registered views. */
	readonly iconOnly?: boolean;
	readonly actionRunner?: IActionRunner;
	readonly responsiveBehavior?: IToolBarResponsiveBehaviorOptions;
	readonly ariaLabel?: string;
	readonly orientation?: ActionBarOrientation;
	readonly tabNavigation?: ActionBarOptions['tabNavigation'];
	readonly actionViewItemProvider?: ActionViewItemProvider;
	readonly presentation?: ToolBarPresentation;
	readonly highlightToggledItems?: boolean;
	readonly moreActionsPlacement?: MoreActionsPlacement;
	readonly hoverAnchorPosition?: AnchorPosition;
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
			actionRunner: options.actionRunner,
			responsiveBehavior: options.responsiveBehavior && {
				...options.responsiveBehavior,
				getOverflowAction: options.responsiveBehavior.getOverflowAction ?? (action => splitMenu(action, action.icon) ?? action),
			},
			buttonStyles: defaultButtonStyles,
			contextMenuProvider,
			ariaLabel: options.ariaLabel,
			orientation: options.orientation,
			tabNavigation: options.tabNavigation,
			presentation: options.presentation,
			highlightToggledItems: options.highlightToggledItems,
			moreActionsPlacement: options.moreActionsPlacement,
			hoverAnchorPosition: options.hoverAnchorPosition,
			actionViewItemProvider: (action: IToolBarAction, itemOptions) => {
				const viewOptions = options.compactIndicator === undefined ? itemOptions : { ...itemOptions, compactIndicator: options.compactIndicator };
				const custom = options.actionViewItemProvider?.(action, viewOptions) ?? createActionViewItem(action, contextMenuProvider, viewOptions);
				if (custom || action instanceof Separator) return custom;
				const iconOnly = action.iconOnly ?? options.iconOnly;
				if (!action.dropdown && !(action instanceof SubmenuAction) && iconOnly === undefined && !action.presentation) return undefined;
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
	}
}

export interface IMenuWorkbenchToolBarOptions extends IWorkbenchToolBarOptions {
	/** Supplies the popup surface for a host with its own contextual menus. */
	readonly contextMenuProvider?: IContextMenuProvider;
	/** Initial action context, available to registered view factories during construction. */
	readonly actionContext?: unknown;
	readonly leadingActions?: readonly IAction[];
	readonly menuOptions?: IMenuActionOptions;
	readonly contextKeyService?: IContextKeyService;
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
			...options,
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
		this._register(menu.onDidChange((event) => {
			if (this.update(event.isStructuralChange)) this.changeMenuItemsEmitter.fire(this);
		}));
		this._register(actionViewItems.onDidChange(changedMenu => {
			if (changedMenu !== menuId) return;
			this.update();
			this.changeMenuItemsEmitter.fire(this);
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

	private update(isStructuralChange = true): boolean {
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
		if (!isStructuralChange) {
			super.updateActions(actions, menuActions, this.menuTrailingActions);
		} else {
			super.setActions(actions, menuActions, this.menuTrailingActions);
		}
		return true;
	}
}
