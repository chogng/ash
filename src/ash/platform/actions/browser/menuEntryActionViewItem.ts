import { defaultButtonStyles } from '../../theme/browser/defaultStyles.js';
import '../../../base/browser/ui/dropdown/dropdown.css';
import { addDisposableListener, h, ModifierKeyEmitter, stopEvent } from '../../../base/browser/dom.js';
import { observeElementSize } from '../../../base/browser/observer.js';
import { setAriaAttribute } from '../../../base/browser/ui/aria/aria.js';
import { ActionViewItem, ButtonActionViewItem, type ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import type { DropdownIndicatorOptions } from '../../../base/browser/ui/dropdown/dropdown.js';
import { DropdownMenuActionViewItem } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Separator, SubmenuAction, type IAction, type IActionRunner } from '../../../base/common/actions.js';
import { Event } from '../../../base/common/event.js';
import { isLinux, isWindows } from '../../../base/common/platform.js';
import { MenuItemAction, SubmenuItemAction } from '../common/actions.js';

export interface PrimaryAndSecondaryActions {
	readonly primary: IAction[];
	readonly secondary: IAction[];
}

type MenuActionGroups = ReadonlyArray<readonly [string, readonly IAction[]]>;

export function getContextMenuActions(
	groups: MenuActionGroups,
	primaryGroup?: string,
): PrimaryAndSecondaryActions {
	const target: PrimaryAndSecondaryActions = { primary: [], secondary: [] };
	fillInActions(
		groups,
		target,
		primaryGroup ? (group) => group === primaryGroup : undefined,
	);
	return target;
}

export function getFlatContextMenuActions(
	groups: MenuActionGroups,
	primaryGroup?: string,
): IAction[] {
	const target: IAction[] = [];
	fillInActions(
		groups,
		target,
		primaryGroup ? (group) => group === primaryGroup : undefined,
	);
	return target;
}

export function getActionBarActions(
	groups: MenuActionGroups,
	primaryGroup?: string | ((group: string) => boolean),
	shouldInlineSubmenu?: (action: SubmenuAction, group: string, groupSize: number) => boolean,
	useSeparatorsInPrimaryActions = false,
): PrimaryAndSecondaryActions {
	const target: PrimaryAndSecondaryActions = { primary: [], secondary: [] };
	fillInActionBarActions(
		groups,
		target,
		primaryGroup,
		shouldInlineSubmenu,
		useSeparatorsInPrimaryActions,
	);
	return target;
}

export function getFlatActionBarActions(
	groups: MenuActionGroups,
	primaryGroup?: string | ((group: string) => boolean),
	shouldInlineSubmenu?: (action: SubmenuAction, group: string, groupSize: number) => boolean,
	useSeparatorsInPrimaryActions = false,
): IAction[] {
	const target: IAction[] = [];
	fillInActionBarActions(
		groups,
		target,
		primaryGroup,
		shouldInlineSubmenu,
		useSeparatorsInPrimaryActions,
	);
	return target;
}

export function fillInActionBarActions(
	groups: MenuActionGroups,
	target: IAction[] | PrimaryAndSecondaryActions,
	primaryGroup?: string | ((group: string) => boolean),
	shouldInlineSubmenu?: (action: SubmenuAction, group: string, groupSize: number) => boolean,
	useSeparatorsInPrimaryActions = false,
): void {
	const isPrimaryGroup = typeof primaryGroup === 'string'
		? (group: string): boolean => group === primaryGroup
		: primaryGroup;
	fillInActions(
		groups,
		target,
		isPrimaryGroup,
		shouldInlineSubmenu,
		useSeparatorsInPrimaryActions,
	);
}

function fillInActions(
	groups: MenuActionGroups,
	target: IAction[] | PrimaryAndSecondaryActions,
	isPrimaryGroup: (group: string) => boolean = (group) => group === 'navigation',
	shouldInlineSubmenu: (action: SubmenuAction, group: string, groupSize: number) => boolean = () => false,
	useSeparatorsInPrimaryActions = false,
): void {
	const primary = Array.isArray(target) ? target : target.primary;
	const secondary = Array.isArray(target) ? target : target.secondary;
	const submenus: Array<{ readonly group: string; readonly action: SubmenuAction; readonly index: number; }> = [];

	for (const [group, groupActions] of groups) {
		const isPrimary = isPrimaryGroup(group);
		const bucket = isPrimary ? primary : secondary;
		if (bucket.length > 0 && (!isPrimary || useSeparatorsInPrimaryActions)) {
			bucket.push(new Separator());
		}
		for (const action of groupActions) {
			const index = bucket.push(action) - 1;
			if (action instanceof SubmenuAction) submenus.push({ group, action, index });
		}
	}

	for (const { group, action, index } of submenus.reverse()) {
		const bucket = isPrimaryGroup(group) ? primary : secondary;
		if (shouldInlineSubmenu(action, group, bucket.length)) {
			bucket.splice(index, 1, ...action.actions);
		}
	}
}

export interface IMenuEntryActionViewItemOptions extends ActionViewItemOptions, DropdownIndicatorOptions {
	/** Supplies the command context for a menu anchored to this button. */
	readonly menuTrigger?: (anchor: HTMLElement, fromKeyboard: boolean) => unknown;
}

/** Contributed toolbar actions; popup rows use the shared base Menu view items. */
export class MenuEntryActionViewItem extends ButtonActionViewItem {
	private readonly menuTrigger: IMenuEntryActionViewItemOptions['menuTrigger'];
	private readonly menuItemAction: MenuItemAction;
	private activeAction: MenuItemAction;
	private isMouseOver = false;

	constructor(action: MenuItemAction, options: IMenuEntryActionViewItemOptions = {}) {
		super(action, {
			buttonStyles: defaultButtonStyles,
			...options
		});
		this.menuTrigger = options.menuTrigger;
		this.menuItemAction = action;
		this.activeAction = action;
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-menu-entry');
		if (this.menuTrigger) {
			this.button.element.setAttribute('aria-haspopup', 'menu');
			this.button.element.setAttribute('aria-expanded', 'false');
		}
		if (!this.menuItemAction.alt) return;
		const targetWindow = container.ownerDocument.defaultView;
		if (!targetWindow) return;
		const modifiers = ModifierKeyEmitter.getInstance(targetWindow);
		const update = (): void => this.updateAlternativeState(modifiers);
		this._register(modifiers.event(update));
		this._register(addDisposableListener(container, 'mouseenter', () => {
			this.isMouseOver = true;
			update();
		}));
		this._register(addDisposableListener(container, 'mouseleave', () => {
			this.isMouseOver = false;
			update();
		}));
		update();
	}

	protected override runAction(event?: MouseEvent | KeyboardEvent): unknown {
		const context = this.menuTrigger ? this.menuTrigger(this.button.element, !event?.detail) : this.actionContext;
		return this.runActionWithContext(this.activeAction, context);
	}

	private updateAlternativeState(modifiers: ModifierKeyEmitter): void {
		const status = modifiers.keyStatus;
		const alternate = this.menuItemAction.alt;
		const nextAction = alternate?.enabled && (status.altKey || (status.shiftKey && this.isMouseOver))
			? alternate
			: this.menuItemAction;
		if (this.activeAction === nextAction) return;
		this.activeAction = nextAction;
		this.button.label = nextAction.label;
		this.button.icon = nextAction.icon;
		this.button.enabled = nextAction.enabled;
		this.button.checked = nextAction.checked;
		this.button.setTitle(nextAction.tooltip, nextAction.id);
		setAriaAttribute(this.button.element, 'label', nextAction.label);
	}
}

/**
 * ActionBar representation of a contributed submenu.
 *
 * The trigger retains toolbar semantics while its popup delegates all menu-row
 * rendering, keyboard navigation, and nested submenus to base Menu.
 */
export class SubmenuEntryActionViewItem
	extends DropdownMenuActionViewItem {
	constructor(
		action: SubmenuItemAction,
		contextMenuProvider: IContextMenuProvider,
		options: IMenuEntryActionViewItemOptions = {},
		getActions: () => readonly IAction[] = () => action.actions,
	) {
		super(action, getActions, contextMenuProvider, {
			buttonStyles: defaultButtonStyles,
			...options
		});
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-menu-entry');
	}
}

/**
 * Presents a contributed submenu with its first action as the default command.
 * The command retains MenuEntryActionViewItem's modifier and command semantics;
 * the submenu keeps its own enabled state and popup lifetime.
 */
export class DropdownWithDefaultActionViewItem extends ActionViewItem {
	private readonly defaultAction: IAction;
	private readonly defaultItem: ActionViewItem;
	private readonly dropdownItem: DropdownMenuActionViewItem;
	public override readonly onDidChangeDropdownVisibility;
	public override readonly onDidChangeEnabled;
	private tabbable = true;
	private dropdownContainer?: HTMLElement;

	override get actionRunner(): IActionRunner | undefined {
		return super.actionRunner;
	}

	override set actionRunner(runner: IActionRunner | undefined) {
		super.actionRunner = runner;
		this.defaultItem.actionRunner = runner;
		this.dropdownItem.actionRunner = runner;
	}

	override setActionContext(context: unknown): void {
		super.setActionContext(context);
		this.defaultItem.setActionContext(context);
		this.dropdownItem.setActionContext(context);
	}

	constructor(
		action: SubmenuItemAction,
		contextMenuProvider: IContextMenuProvider,
		private readonly options: IMenuEntryActionViewItemOptions = {},
	) {
		super(action, options);
		const defaultAction = action.actions.find(candidate => !(candidate instanceof Separator));
		if (!defaultAction) {
			throw new Error(`Split menu has no default action: ${action.id}`);
		}
		this.defaultAction = defaultAction;
		this.onDidChangeEnabled = defaultAction.onDidChange && Event.map(defaultAction.onDidChange, () => undefined);
		this.defaultItem = this._register(defaultAction instanceof MenuItemAction
			? new MenuEntryActionViewItem(defaultAction, options)
			: new ButtonActionViewItem(defaultAction, { buttonStyles: defaultButtonStyles, ...options }));
		const split = action.item.isSplitButton;
		this.dropdownItem = this._register(new SubmenuEntryActionViewItem(action, contextMenuProvider, { ...options, compactIndicator: true },
			typeof split === 'object' && split.excludePrimaryActionFromDropdown
				? () => action.actions.slice(action.actions.indexOf(defaultAction) + 1).filter((item, index) => index > 0 || !(item instanceof Separator))
				: undefined));
		this.onDidChangeDropdownVisibility = this.dropdownItem.onDidChangeVisibility;
	}

	override hideDropdown(): void {
		this.dropdownItem.hide();
	}

	public override render(container: HTMLElement): void {
		container.classList.add('ash-dropdown-with-default-action-view-item', 'ash-split-action');
		const split = this.action instanceof SubmenuItemAction ? this.action.item.isSplitButton : undefined;
		container.classList.toggle('highlight-checked', typeof split === 'object' && split.highlightChecked === true);
		container.classList.toggle('primary', this.options.buttonPresentation === 'primary');
		const updateChecked = (): void => { container.classList.toggle('checked', this.defaultAction.checked === true); };
		updateChecked();
		if (this.defaultAction.onDidChange) this._register(this.defaultAction.onDidChange(updateChecked));
		const primaryContainer = h(container.ownerDocument, 'div');
		primaryContainer.className = 'ash-split-action-primary';
		primaryContainer.classList.toggle('icon', this.defaultAction.icon !== undefined);
		const dropdownContainer = this.dropdownContainer = h(container.ownerDocument, 'div');
		dropdownContainer.className = 'ash-split-action-dropdown';
		container.append(primaryContainer, dropdownContainer);
		this.defaultItem.render(primaryContainer);
		this.dropdownItem.render(dropdownContainer);
		this._register(addDisposableListener(container, 'focusin', () => this.setTabbable(this.tabbable)));
		this._register(this.onDidChangeDropdownVisibility(visible => container.classList.toggle('active', visible)));
		this._register(addDisposableListener(primaryContainer, 'keydown', event => {
			if (event.key !== 'ArrowRight' || !this.dropdownItem.isEnabled() || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
				return;
			}
			stopEvent(event);
			this.dropdownItem.focus();
		}));
		this._register(addDisposableListener(dropdownContainer, 'keydown', event => {
			if (event.key !== 'ArrowLeft' || !this.defaultAction.enabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
				return;
			}
			stopEvent(event);
			this.defaultItem.focus();
		}));
		if (this.options.buttonPresentation === 'primary') {
			this._register(observeElementSize(primaryContainer, size => {
				if (size.height > 0) {
					dropdownContainer.style.width = `${size.height}px`;
				}
			}));
		}
	}

	public override isEnabled(): boolean {
		return this.defaultItem.isEnabled() || this.dropdownItem.isEnabled();
	}

	public override focus(fromRight = false): void {
		if ((fromRight || !this.defaultItem.isEnabled()) && this.dropdownItem.isEnabled()) {
			this.dropdownItem.focus();
		} else {
			this.defaultItem.focus();
		}
	}

	public override setTabbable(tabbable: boolean): void {
		this.tabbable = tabbable;
		const useDropdown = this.dropdownItem.isEnabled() && (!this.defaultItem.isEnabled() || this.dropdownContainer?.matches(':focus-within') === true);
		this.defaultItem.setTabbable(tabbable && !useDropdown && this.defaultItem.isEnabled());
		this.dropdownItem.setTabbable(tabbable && useDropdown);
	}
}

/**
 * Creates the ActionBar representation for a platform menu contribution.
 *
 * Returning undefined lets ActionBar use its base representation for actions
 * that were not produced by the platform menu service.
 */
export function createActionViewItem(
	action: IAction,
	contextMenuProvider: IContextMenuProvider,
	options: IMenuEntryActionViewItemOptions = {},
): ActionViewItem | undefined {
	if (action instanceof MenuItemAction) {
		return new MenuEntryActionViewItem(action, options);
	}
	if (action instanceof SubmenuItemAction) {
		if (action.item.isSplitButton && action.actions.some(candidate => !(candidate instanceof Separator))) {
			return new DropdownWithDefaultActionViewItem(action, contextMenuProvider, options);
		}
		return new SubmenuEntryActionViewItem(action, contextMenuProvider, options);
	}
	return undefined;
}
