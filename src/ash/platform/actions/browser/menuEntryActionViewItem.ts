import { defaultButtonStyles, defaultSelectBoxStyles } from '../../theme/browser/defaultStyles.js';
import '../../../base/browser/ui/dropdown/dropdown.css';
import './menuEntryActionViewItem.css';
import { addDisposableListener, ModifierKeyEmitter, stopEvent } from '../../../base/browser/dom.js';
import { observeElementSize } from '../../../base/browser/observer.js';
import { setAriaAttribute } from '../../../base/browser/ui/aria/aria.js';
import { prepareActions } from '../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem, ButtonActionViewItem, type ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { isReducedMotion } from '../../../base/browser/ui/animations/animations.js';
import { SelectBox, type SelectBoxOptions, type SelectOption } from '../../../base/browser/ui/selectbox/selectbox.js';
import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import type { DropdownIndicatorOptions } from '../../../base/browser/ui/dropdown/dropdown.js';
import { createSplitActionParts, DropdownMenuActionViewItem } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { ActionRunner, Separator, SubmenuAction, type IAction, type IActionRunner } from '../../../base/common/actions.js';
import { Emitter } from '../../../base/common/event.js';
import { getKeybindingLabel } from '../../../base/common/keybindingLabels.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { ICommandService } from '../../commands/common/commands.js';
import { IContextKeyService } from '../../contextkey/common/contextkey.js';
import { IContextViewService } from '../../contextview/browser/contextView.js';
import type { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { IKeybindingService } from '../../keybinding/common/keybinding.js';
import { IStorageService, StorageScope, StorageTarget } from '../../storage/common/storage.js';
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
			&& (this.isMouseOver || !isReducedMotion(this.button.element))
			? alternate
			: this.menuItemAction;
		if (this.activeAction === nextAction) return;
		this.activeAction = nextAction;
		this.updateLabel(nextAction);
		this.button.icon = nextAction.icon;
		this.button.enabled = nextAction.enabled;
		this.button.checked = nextAction.checked;
		this.button.setTitle(nextAction.tooltip, nextAction.id);
		setAriaAttribute(this.button.element, 'label', nextAction.label);
	}

	protected updateLabel(action: MenuItemAction): void {
		this.button.label = action.label;
	}

	protected get commandAction(): MenuItemAction { return this.activeAction; }
}

export interface ITextOnlyMenuEntryActionViewItemOptions extends IMenuEntryActionViewItemOptions {
	readonly conversational?: boolean;
	readonly useComma?: boolean;
}

export class TextOnlyMenuEntryActionViewItem extends MenuEntryActionViewItem {
	constructor(
		action: MenuItemAction,
		private readonly options: ITextOnlyMenuEntryActionViewItemOptions | undefined,
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
	) {
		super(action, { ...options, iconOnly: false });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('text-only');
		container.classList.toggle('use-comma', !!this.options?.useComma);
		this.updateLabel(this.commandAction);
		this._register(this.keybindings.onDidUpdateKeybindings(() => this.updateLabel(this.commandAction)));
	}

	protected override updateLabel(action: MenuItemAction): void {
		const binding = this.keybindings.lookupKeybinding(action.id, this.contextKeys);
		if (!binding) return super.updateLabel(action);
		const shortcut = getKeybindingLabel(binding).replace(/\benter\b/gi, '⏎').replace(/\bescape\b/gi, 'Esc');
		this.button.label = this.options?.conversational
			? localize('menu.shortcutToAction', '{1} to {0}', action.label, shortcut)
			: localize('menu.actionWithShortcut', '{0} ({1})', action.label, shortcut);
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

export interface IDropdownWithDefaultActionViewItemOptions extends IMenuEntryActionViewItemOptions {
	readonly storageService?: IStorageService;
	readonly commandService?: ICommandService;
}

/** A contributed split button keeps the dropdown alive when its primary command changes. */
export class DropdownWithDefaultActionViewItem extends ActionViewItem {
	private readonly primaryStore = this._register(new DisposableStore());
	private readonly enabledChanged = this._register(new Emitter<void>());
	override readonly onDidChangeEnabled = this.enabledChanged.event;
	private defaultItem: ActionViewItem;
	private readonly dropdownItem: DropdownMenuActionViewItem;
	override readonly onDidChangeDropdownVisibility;
	private tabbable = true;
	private primaryContainer?: HTMLElement;
	private dropdownContainer?: HTMLElement;
	private readonly storageKey: string;
	private readonly primaryActions: readonly IAction[];
	private readonly fallbackRunner?: IActionRunner;

	override get actionRunner(): IActionRunner | undefined {
		return super.actionRunner;
	}

	override set actionRunner(runner: IActionRunner | undefined) {
		super.actionRunner = runner;
		this.defaultItem.actionRunner = runner;
		this.setDropdownRunner(runner);
	}

	override setActionContext(context: unknown): void {
		super.setActionContext(context);
		this.defaultItem.setActionContext(context);
		this.dropdownItem.setActionContext(context);
	}

	constructor(
		submenu: SubmenuItemAction,
		contextMenuProvider: IContextMenuProvider,
		private readonly options: IDropdownWithDefaultActionViewItemOptions = {},
	) {
		super(submenu, options);
		const split = typeof submenu.item.isSplitButton === 'object' ? submenu.item.isSplitButton : undefined;
		this.storageKey = `${submenu.item.submenu.id}_lastActionId`;
		const eligible = submenu.actions.filter(action => !(action instanceof Separator || action instanceof SubmenuAction));
		const ids = split?.primaryActionIds;
		this.primaryActions = ids?.length ? eligible.filter(action => ids.includes(action.id)) : eligible;
		const storedId = split?.togglePrimaryAction && options.storageService?.get(this.storageKey, StorageScope.WORKSPACE);
		const primary = this.primaryActions.find(action => action.id === storedId) ?? this.primaryActions[0] ?? eligible[0];
		if (!primary) throw new Error(`Split menu has no default action: ${submenu.id}`);
		this.defaultItem = this.createPrimary(primary);
		this.dropdownItem = this._register(new SubmenuEntryActionViewItem(submenu, contextMenuProvider,
			{ ...options, iconOnly: true, compactIndicator: true },
			split?.excludePrimaryActionFromDropdown
				? () => prepareActions(submenu.actions.filter(action => action.id !== this.defaultItem.action.id))
				: undefined));
		this.onDidChangeDropdownVisibility = this.dropdownItem.onDidChangeVisibility;
		if (split?.togglePrimaryAction) {
			this.fallbackRunner = this._register(new ActionRunner());
			if (ids?.length && options.commandService) {
				this._register(options.commandService.onDidExecuteCommand(({ commandId }) => {
					const action = this.primaryActions.find(action => action.id === commandId);
					if (action) this.updatePrimary(action);
				}));
			}
			this.setDropdownRunner(this.actionRunner);
		}
	}

	private setDropdownRunner(runner: IActionRunner | undefined): void {
		if (!this.fallbackRunner) {
			this.dropdownItem.actionRunner = runner;
			return;
		}
		// Only local dropdown runs promote an unrestricted command. Keep the host's events and context.
		const delegate = runner ?? this.fallbackRunner;
		this.dropdownItem.actionRunner = {
			onWillRun: delegate.onWillRun,
			onDidRun: delegate.onDidRun,
			run: (action, context) => {
				// A command can rebuild the toolbar before its promise resolves.
				if (this.primaryActions.includes(action)) this.updatePrimary(action);
				return delegate.run(action, context);
			},
		};
	}

	private createPrimary(action: IAction): ActionViewItem {
		const item = this.primaryStore.add(action instanceof MenuItemAction
			? new MenuEntryActionViewItem(action, this.options)
			: new ButtonActionViewItem(action, { buttonStyles: defaultButtonStyles, ...this.options }));
		item.actionRunner = this.actionRunner;
		item.setActionContext(this.actionContext);
		if (action.onDidChange) this.primaryStore.add(action.onDidChange(() => {
			this.primaryContainer?.parentElement?.classList.toggle('checked', action.checked === true);
			this.enabledChanged.fire();
		}));
		return item;
	}

	private updatePrimary(action: IAction): void {
		const storage = this.options.storageService;
		if (storage && storage.get(this.storageKey, StorageScope.WORKSPACE) !== action.id) {
			storage.store(this.storageKey, action.id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		if (this.isDisposed || action === this.defaultItem.action) return;
		const container = this.primaryContainer;
		const focused = container?.matches(':focus-within');
		this.primaryStore.clear();
		this.defaultItem = this.createPrimary(action);
		if (container) {
			container.replaceChildren();
			this.renderPrimary(container);
			this.setTabbable(this.tabbable);
			if (focused) this.focus();
		}
		this.enabledChanged.fire();
	}

	private renderPrimary(container: HTMLElement): void {
		container.classList.toggle('icon', !!this.defaultItem.action.icon);
		container.parentElement?.classList.toggle('checked', this.defaultItem.action.checked === true);
		this.defaultItem.render(container);
	}

	override hideDropdown(): void {
		this.dropdownItem.hide();
	}

	public override render(container: HTMLElement): void {
		const { primaryContainer, dropdownContainer } = createSplitActionParts(container, this.defaultItem.action, this.options);
		container.classList.add('ash-dropdown-with-default-action-view-item');
		const split = this.action instanceof SubmenuItemAction ? this.action.item.isSplitButton : undefined;
		container.classList.toggle('highlight-checked', typeof split === 'object' && split.highlightChecked === true);
		this.primaryContainer = primaryContainer;
		this.dropdownContainer = dropdownContainer;
		container.append(primaryContainer, dropdownContainer);
		this.renderPrimary(primaryContainer);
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
			if (event.key !== 'ArrowLeft' || !this.defaultItem.isEnabled() || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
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

/** A toolbar selection shows its checked value. Popup submenus keep their normal menu rows. */
class SubmenuEntrySelectActionViewItem extends ActionViewItem {
	private readonly visibility = this._register(new Emitter<boolean>());
	override readonly onDidChangeDropdownVisibility = this.visibility.event;
	private select?: SelectBox;

	constructor(
		private readonly submenu: SubmenuItemAction,
		private readonly options: IMenuEntryActionViewItemOptions,
		private readonly contextViewProvider: SelectBoxOptions['contextViewProvider'],
	) {
		super(submenu, options);
	}

	override render(container: HTMLElement): void {
		const options: SelectOption[] = [];
		let selectedValue: string | undefined;
		let separator = false;
		for (const [index, action] of this.submenu.actions.entries()) {
			if (action instanceof Separator) {
				separator = options.length > 0;
				continue;
			}
			const value = String(index);
			if (action.checked) selectedValue ??= value;
			options.push({ value, label: action.label, disabled: !action.enabled, separatorBefore: separator });
			separator = false;
		}
		container.classList.add('ash-menu-entry');
		const select = this.select = this._register(new SelectBox(container, {
			options, selectedValue, enabled: this.submenu.enabled, ariaLabel: this.submenu.tooltip || this.submenu.label,
			compactIndicator: this.options.compactIndicator, contextViewProvider: this.contextViewProvider,
		}, defaultSelectBoxStyles));
		this._register(select.onDidChangeVisibility(({ visible }) => this.visibility.fire(visible)));
		this._register(select.onDidSelect(({ value }) => this.runActionWithContext(this.submenu.actions[Number(value)])));
	}

	override isEnabled(): boolean { return this.submenu.enabled && this.submenu.actions.some(action => action.enabled); }
	override setTabbable(tabbable: boolean): void { this.select?.setFocusable(tabbable); }
	override focus(): void { this.select?.focus(); }
	override blur(): void { this.select?.blur(); }
	override hideDropdown(): void { this.select?.hide(); }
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
	services?: IInstantiationService,
): ActionViewItem | undefined {
	if (action instanceof MenuItemAction) {
		return new MenuEntryActionViewItem(action, options);
	}
	if (action instanceof SubmenuItemAction) {
		if (action.item.isSelection && action.actions.length && !action.actions.some(child => child instanceof SubmenuAction)) {
			return new SubmenuEntrySelectActionViewItem(action, options, services?.getOptional(IContextViewService));
		}
		const split = action.item.isSplitButton;
		if (split && action.actions.some(candidate => !(candidate instanceof Separator || candidate instanceof SubmenuAction))) {
			return new DropdownWithDefaultActionViewItem(action, contextMenuProvider, typeof split === 'object' && split.togglePrimaryAction ? {
				...options,
				storageService: services?.get(IStorageService),
				commandService: split.primaryActionIds?.length ? services?.get(ICommandService) : undefined,
			} : options);
		}
		return new SubmenuEntryActionViewItem(action, contextMenuProvider, options);
	}
	return undefined;
}
