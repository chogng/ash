import { defaultButtonStyles } from '../../theme/browser/defaultStyles.js';
import type { ActionBarOptions, ActionBarOrientation, ActionViewItemProvider } from '../../../base/browser/ui/actionbar/actionbar.js';
import type { AnchorPosition } from '../../../base/browser/ui/contextview/contextview.js';
import { ToolBar, type IToolBarResponsiveBehaviorOptions, type MoreActionsPlacement, type ToolBarPresentation } from '../../../base/browser/ui/toolbar/toolbar.js';
import { SubmenuAction, type IAction, type IActionRunner } from '../../../base/common/actions.js';
import { Emitter } from '../../../base/common/event.js';
import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import { getWindow, getWindowId } from '../../../base/browser/dom.js';
import type { IContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../contextview/browser/contextView.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { IActionViewItemService } from './actionViewItemService.js';
import { createActionViewItem, getActionBarActions } from './menuEntryActionViewItem.js';
import { IMenuService, MenuId, SubmenuItemAction, type IMenu, type IMenuActionOptions, type IMenuChangeEvent } from '../common/actions.js';

export interface IWorkbenchToolBarOptions {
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
			responsiveBehavior: options.responsiveBehavior,
			buttonStyles: defaultButtonStyles,
			contextMenuProvider,
			ariaLabel: options.ariaLabel,
			orientation: options.orientation,
			tabNavigation: options.tabNavigation,
			presentation: options.presentation,
			highlightToggledItems: options.highlightToggledItems,
			moreActionsPlacement: options.moreActionsPlacement,
			hoverAnchorPosition: options.hoverAnchorPosition,
			actionViewItemProvider: (action, actionViewItemOptions) =>
				options.actionViewItemProvider?.(action, actionViewItemOptions) ??
				createActionViewItem(action, contextMenuProvider, actionViewItemOptions),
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
			if (this.update(event)) this.changeMenuItemsEmitter.fire(this);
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

	setTrailingActions(actions: readonly IAction[]): void {
		this.menuTrailingActions = actions;
		this.update();
	}

	override setActions(_primaryActions: readonly IAction[], _secondaryActions: readonly IAction[] = []): never {
		throw new Error('MenuWorkbenchToolBar actions are owned by its MenuId');
	}

	private update(event?: IMenuChangeEvent): boolean {
		const groups = this.menu.getActions(this.menuOptions);
		const { primary, secondary } = getActionBarActions(
			groups,
			this.toolbarOptions?.primaryGroup,
			this.toolbarOptions?.shouldInlineSubmenu,
			this.toolbarOptions?.useSeparatorsInPrimaryActions,
		);
		const actions = [...this.leadingActions, ...primary];
		const empty = actions.length === 0 && secondary.length === 0 && this.menuTrailingActions.length === 0;
		// Scoped menus can depend on a changed key while all their actions remain hidden.
		if (empty && this.element.hidden && this.element.classList.contains('empty')) return false;
		if (this.element.hidden !== empty) this.element.hidden = empty;
		this.element.classList.toggle('empty', empty);
		if (event?.isStructuralChange === false) {
			super.updateActions(actions, secondary, this.menuTrailingActions);
		} else {
			super.setActions(actions, secondary, this.menuTrailingActions);
		}
		return true;
	}
}
