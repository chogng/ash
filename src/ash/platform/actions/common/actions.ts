import { Separator, SubmenuAction, type IAction } from '../../../base/common/actions.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import type { Icon } from '../../../base/common/icon.js';
import type { Keybinding } from '../../../base/common/keybindings.js';
import { DisposableStore, type IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { LinkedList } from '../../../base/common/linkedList.js';
import { getOrSet } from '../../../base/common/map.js';
import { operatingSystem, OperatingSystem } from '../../../base/common/platform.js';
import { commandActionLabel, type CommandActionTitle, type ICommandAction, isCommandActionToggleInfo } from '../../action/common/action.js';
import { CommandsRegistry, ICommandService } from '../../commands/common/commands.js';
import { ContextKeyExpr, type ContextKeyExpression, IContextKeyService } from '../../contextkey/common/contextkey.js';
import { createDecorator, type ServicesAccessor } from '../../instantiation/common/instantiation.js';
import { KeybindingsRegistry, type KeybindingSource } from '../../keybinding/common/keybindingsRegistry.js';

export interface IMenuItemHide {
	readonly menuId: MenuId;
	readonly isHidden: boolean;
	readonly isModifiedFromDefault: boolean;
	readonly hide: IAction;
	readonly toggle: IAction;
	reset(): void;
}

export interface IMenuItem {
	readonly isHiddenByDefault?: boolean;
	readonly command: ICommandAction;
	readonly alt?: ICommandAction;
	/** Key for this menu placement, independent of the command's keybindings. */
	readonly menuShortcut?: string;
	readonly when?: ContextKeyExpression;
	readonly group?: 'navigation' | string;
	readonly order?: number;
}

export interface ISubmenuItem {
	readonly isHiddenByDefault?: boolean;
	readonly isAlwaysShown?: boolean;
	readonly toggled?: ContextKeyExpression;
	/** The checked child names the current value of this single-choice submenu. */
	readonly isSelection?: boolean;
	/** Show a primary command beside the dropdown. Defaults to the first command. */
	readonly isSplitButton?: boolean | {
		/** Remember the last command selected from this dropdown in the workspace. */
		readonly togglePrimaryAction?: boolean;
		/** Only these commands can become primary, including when run outside the dropdown. */
		readonly primaryActionIds?: readonly string[];
		readonly excludePrimaryActionFromDropdown?: boolean;
		readonly highlightChecked?: boolean;
	};
	readonly title: CommandActionTitle;
	readonly submenu: MenuId;
	readonly icon?: Icon;
	readonly when?: ContextKeyExpression;
	readonly group?: 'navigation' | string;
	readonly order?: number;
}

export type MenuRegistryItem = IMenuItem | ISubmenuItem;

export function isIMenuItem(item: unknown): item is IMenuItem {
	return !!item && typeof item === 'object' && 'command' in item && item.command !== undefined;
}

export function isISubmenuItem(item: unknown): item is ISubmenuItem {
	return !!item && typeof item === 'object' && 'submenu' in item && item.submenu !== undefined;
}

export interface IMenuGroup {
	readonly group: string;
	readonly title: string;
}

/** Identifies an action contribution location, regardless of its final UI. */
export class MenuId {
	private static readonly instances = new Map<string, MenuId>();

	static readonly CommandPalette = new MenuId('CommandPalette');
	static readonly BrowserActionsToolbar = new MenuId('BrowserActionsToolbar');
	static readonly BrowserChatActionsMenu = new MenuId('BrowserChatActionsMenu');
	static readonly BrowserTabContext = new MenuId('BrowserTabContext');
	static readonly CommandCenter = new MenuId('CommandCenter');
	static readonly GlobalActivity = new MenuId('GlobalActivity');
	static readonly SidebarTitle = new MenuId('SidebarTitle');
	static readonly ViewContainerTitle = new MenuId('ViewContainerTitle');
	static readonly ViewContainerTitleContext = new MenuId('ViewContainerTitleContext');
	static readonly ActivityBarPositionMenu = new MenuId('ActivityBarPositionMenu');
	static readonly TitleBar = new MenuId('TitleBar');
	static readonly NotificationsCenterPositionMenu = new MenuId('NotificationsCenterPositionMenu');
	static readonly LayoutControlMenu = new MenuId('LayoutControlMenu');
	static readonly TitleBarLeft = new MenuId('TitleBarLeft');
	static readonly TitleBarAdjacentCenter = new MenuId('TitleBarAdjacentCenter');
	static readonly EditorTitle = new MenuId('EditorTitle');
	static readonly EditorTabsBarAddTab = new MenuId('EditorTabsBarAddTab');
	static readonly EditorTabsTrailing = new MenuId('EditorTabsTrailing');
	static readonly ModalEditorTitle = new MenuId('ModalEditorTitle');
	static readonly CompactWindowEditorTitle = new MenuId('CompactWindowEditorTitle');
	static readonly DiffEditorViewSubmenu = new MenuId('DiffEditorViewSubmenu');
	static readonly EditorTitleContext = new MenuId('EditorTitleContext');
	static readonly EditorSplitMoveSubmenu = new MenuId('EditorSplitMoveSubmenu');
	static readonly TouchBarContext = new MenuId('TouchBarContext');
	static readonly EditorContext = new MenuId('EditorContext');
	static readonly EditorContextPeek = new MenuId('EditorContextPeek');
	static readonly StickyScrollContext = new MenuId('StickyScrollContext');
	static readonly SimpleEditorContext = new MenuId('SimpleEditorContext');
	static readonly EditorContextCopy = new MenuId('EditorContextCopy');
	static readonly EditorContextShare = new MenuId('EditorContextShare');
	static readonly ExplorerContext = new MenuId('ExplorerContext');
	static readonly ExplorerContextShare = new MenuId('ExplorerContextShare');
	static readonly MenubarCopy = new MenuId('MenubarCopy');
	static readonly MultiDiffEditorFileToolbar = new MenuId('MultiDiffEditorFileToolbar');
	static readonly DiffEditorHunkToolbar = new MenuId('DiffEditorHunkToolbar');
	static readonly DiffEditorSelectionToolbar = new MenuId('DiffEditorSelectionToolbar');
	static readonly CommentGlyphContext = new MenuId('CommentGlyphContext');
	static readonly CommentThreadActions = new MenuId('CommentThreadActions');
	static readonly CommentActions = new MenuId('CommentActions');
	static readonly AgentEditorCommentsToolbar = new MenuId('AgentEditorCommentsToolbar');
	static readonly ChatEditingReviewToolbar = new MenuId('ChatEditingReviewToolbar');
	static readonly ChatTitle = new MenuId('ChatTitle');
	static readonly ChatContext = new MenuId('ChatContext');
	static readonly ChatResponseSelection = new MenuId('ChatResponseSelection');
	static readonly ChatMessageTitle = new MenuId('ChatMessageTitle');
	static readonly ChatMessageFooter = new MenuId('ChatMessageFooter');
	static readonly ChatCodeBlockToolbar = new MenuId('ChatCodeBlockToolbar');
	static readonly ChatMessageCheckpoint = new MenuId('ChatMessageCheckpoint');
	static readonly ChatExecute = new MenuId('ChatExecute');
	static readonly ChatExecuteQueue = new MenuId('ChatExecuteQueue');
	static readonly ChatNewMenu = new MenuId('ChatNewMenu');
	static readonly ChatTitleLayout = new MenuId('ChatTitleLayout');
	static readonly ChatSessionsLayout = new MenuId('chatAgentSessionsOrientationSubmenu');
	static readonly ChatInput = new MenuId('ChatInput');
	static readonly ChatInputSecondary = new MenuId('ChatInputSecondary');
	static readonly ChatInputStatus = new MenuId('ChatInputStatus');
	static readonly ChatTipToolbar = new MenuId('ChatTipToolbar');
	static readonly ChatTipContext = new MenuId('ChatTipContext');
	static readonly ChatInputResourceAttachmentContext = new MenuId('ChatInputResourceAttachmentContext');
	static readonly ChatInputSymbolAttachmentContext = new MenuId('ChatInputSymbolAttachmentContext');
	static readonly SCMTitle = new MenuId('SCMTitle');
	static readonly SCMInputBox = new MenuId('SCMInputBox');
	static readonly SCMResourceGroupContext = new MenuId('SCMResourceGroupContext');
	static readonly SCMHistoryTitle = new MenuId('SCMHistoryTitle');
	static readonly SCMHistoryItemContext = new MenuId('SCMHistoryItemContext');
	static readonly SCMHistoryItemRefContext = new MenuId('SCMHistoryItemRefContext');
	static readonly SCMHistoryItemChangeContext = new MenuId('SCMHistoryItemChangeContext');
	static readonly PanelTitle = new MenuId('PanelTitle');
	static readonly AuxiliaryBarTitle = new MenuId('AuxiliaryBarTitle');
	static readonly ChatHostTitle = new MenuId('ChatHostTitle');
	static readonly TerminalTitle = new MenuId('TerminalTitle');
	static readonly TerminalNewDropdownContext = new MenuId('TerminalNewDropdownContext');
	static readonly TerminalInstanceContext = new MenuId('TerminalInstanceContext');
	static readonly MenubarMainMenu = new MenuId('MenubarMainMenu');
	static readonly MenubarFileMenu = new MenuId('MenubarFileMenu');
	static readonly MenubarEditMenu = new MenuId('MenubarEditMenu');
	static readonly MenubarSelectionMenu = new MenuId(
		'MenubarSelectionMenu',
	);
	static readonly MenubarViewMenu = new MenuId('MenubarViewMenu');
	static readonly MenubarGoMenu = new MenuId('MenubarGoMenu');
	static readonly MenubarRunMenu = new MenuId('MenubarRunMenu');
	static readonly MenubarTerminalMenu = new MenuId(
		'MenubarTerminalMenu',
	);
	static readonly MenubarHelpMenu = new MenuId('MenubarHelpMenu');

	static for(identifier: string): MenuId {
		return this.instances.get(identifier) ?? new MenuId(identifier);
	}

	readonly id: string;

	constructor(identifier: string) {
		if (MenuId.instances.has(identifier)) {
			throw new TypeError(
				`MenuId '${identifier}' already exists; use MenuId.for()`,
			);
		}
		this.id = identifier;
		MenuId.instances.set(identifier, this);
	}
}

export interface IMenuRegistryChangeEvent {
	has(id: MenuId): boolean;
}

interface MenuContribution {
	readonly id: MenuId;
	readonly item: MenuRegistryItem;
}

export interface IMenuRegistry {
	readonly onDidChangeMenu: Event<IMenuRegistryChangeEvent>;
	addCommand(command: ICommandAction): IDisposable;
	getCommand(id: string): ICommandAction | undefined;
	getCommands(): Map<string, ICommandAction>;
	appendMenuItem(id: MenuId, item: MenuRegistryItem): IDisposable;
	appendMenuItems(entries: Iterable<MenuContribution>): IDisposable;
	getMenuItems(id: MenuId): MenuRegistryItem[];
	appendMenuGroup(id: MenuId, group: IMenuGroup): IDisposable;
	getMenuGroup(id: MenuId, group: string): IMenuGroup | undefined;
}

class MenuRegistryImpl implements IMenuRegistry {
	private readonly commands = new Map<string, LinkedList<ICommandAction>>();
	private readonly items = new Map<MenuId, LinkedList<MenuRegistryItem>>();
	private readonly groups = new Map<MenuId, LinkedList<IMenuGroup>>();
	private readonly changed = new Emitter<IMenuRegistryChangeEvent>();
	readonly onDidChangeMenu = this.changed.event;

	addCommand(command: ICommandAction): IDisposable {
		return this.register([], command);
	}

	getCommand(id: string): ICommandAction | undefined {
		return this.commands.get(id)?.peek();
	}

	getCommands(): Map<string, ICommandAction> {
		const result = new Map<string, ICommandAction>();
		for (const [id, commands] of this.commands) result.set(id, commands.peek()!);
		return result;
	}

	appendMenuItem(id: MenuId, item: MenuRegistryItem): IDisposable {
		return this.register([{ id, item }]);
	}

	appendMenuItems(entries: Iterable<MenuContribution>): IDisposable {
		return this.register([...entries]);
	}

	/** Publish an action's palette metadata and placements together, including on disposal. */
	register(entries: readonly MenuContribution[], command?: ICommandAction): IDisposable {
		const changed = new Set<MenuId>();
		const removals: (() => void)[] = [];
		if (command) {
			const commands = getOrSet(this.commands, command.id, new LinkedList<ICommandAction>());
			const remove = commands.push(command);
			removals.push(() => {
				remove();
				if (commands.isEmpty()) this.commands.delete(command.id);
			});
			changed.add(MenuId.CommandPalette);
		}
		for (const { id, item } of entries) {
			const items = getOrSet(this.items, id, new LinkedList<MenuRegistryItem>());
			const remove = items.push(item);
			removals.push(() => {
				remove();
				if (items.isEmpty()) this.items.delete(id);
			});
			changed.add(id);
		}
		if (changed.size) this.changed.fire(changed);
		return toDisposable(() => {
			for (const remove of removals) remove();
			if (changed.size) this.changed.fire(changed);
		});
	}

	getMenuItems(id: MenuId): MenuRegistryItem[] {
		const items = Array.from(this.items.get(id) ?? []);
		if (id === MenuId.CommandPalette) {
			// Explicit placements own visibility even when their when clause is false.
			const explicit = new Set<string>();
			for (const item of items) {
				if (!isIMenuItem(item)) continue;
				explicit.add(item.command.id);
				if (item.alt) explicit.add(item.alt.id);
			}
			for (const [id, commands] of this.commands) {
				if (!explicit.has(id)) items.push({ command: commands.peek()! });
			}
		}
		return items;
	}

	appendMenuGroup(id: MenuId, group: IMenuGroup): IDisposable {
		const groups = getOrSet(this.groups, id, new LinkedList<IMenuGroup>());
		const remove = groups.unshift(group);
		this.changed.fire(new Set([id]));
		return toDisposable(() => {
			remove();
			if (groups.isEmpty()) this.groups.delete(id);
			this.changed.fire(new Set([id]));
		});
	}

	getMenuGroup(id: MenuId, group: string): IMenuGroup | undefined {
		for (const candidate of this.groups.get(id) ?? []) {
			if (candidate.group === group) return candidate;
		}
		return undefined;
	}
}

const registry = new MenuRegistryImpl();
export const MenuRegistry: IMenuRegistry = registry;

export interface IMenuActionOptions {
	readonly arg?: unknown;
	readonly args?: readonly unknown[];
	readonly shouldForwardArgs?: boolean;
	readonly renderShortTitle?: boolean;
	readonly preserveEmptySubmenus?: boolean;
}

export interface IMenuItemActionOptions extends IMenuActionOptions {
	readonly groupTitle?: string;
}

export type MenuActionGroup = readonly [
	group: string,
	actions: readonly IAction[],
];

export function compareMenuGroups(
	first: string | undefined,
	second: string | undefined,
): number {
	if ((first ?? '') === (second ?? '')) return 0;
	if (!first) return 1;
	if (!second) return -1;
	if (first === 'navigation') return -1;
	if (second === 'navigation') return 1;
	return first.localeCompare(second);
}

/** Merge dynamic and registered actions in menu order, preserving insertion order within each group. */
export function joinContextMenuGroups(groups: readonly MenuActionGroup[]): IAction[] {
	const merged = new Map<string, IAction[]>();
	for (const [group, actions] of groups) {
		getOrSet(merged, group, []).push(...actions);
	}
	return Separator.join(...[...merged].sort(([a], [b]) => compareMenuGroups(a, b)).map(([, actions]) => actions));
}

export interface IMenuChangeEvent {
	readonly menu: IMenu;
	readonly isStructuralChange: boolean;
	readonly isEnablementChange: boolean;
	readonly isToggleChange: boolean;
}

export interface IMenu extends IDisposable {
	readonly onDidChange: Event<IMenuChangeEvent>;

	getActions(options?: IMenuActionOptions): readonly MenuActionGroup[];
	/** Deliver a pending change immediately when a host explicitly refreshes. */
	flushChanges(): boolean;
}

export interface IMenuCreateOptions {
	readonly emitEventsForSubmenuChanges?: boolean;
	/** Omit the delay to keep changes synchronous. */
	readonly eventDebounceDelay?: number;
}

export const IMenuService = createDecorator<IMenuService>('menuService');

export interface IMenuService {
	readonly _serviceBrand: undefined;
	createMenu(id: MenuId, contextKeyService?: IContextKeyService, options?: IMenuCreateOptions): IMenu;
	getMenuActions(id: MenuId, contextKeyService?: IContextKeyService, options?: IMenuActionOptions): readonly MenuActionGroup[];
	getMenuContexts(id: MenuId): ReadonlySet<string>;
	resetHiddenStates(menuIds?: readonly MenuId[]): void;
}

/** A command contribution resolved into a runnable UI action. */
export class MenuItemAction implements IAction {
	readonly id: string;
	readonly label: string;
	readonly tooltip: string;
	readonly icon?: Icon;
	readonly destructive?: boolean;
	readonly enabled: boolean;
	readonly checked?: boolean;
	readonly alt: MenuItemAction | undefined;
	readonly groupTitle: string | undefined;

	static label(item: ICommandAction, options?: IMenuActionOptions): string {
		return commandActionLabel(options?.renderShortTitle && item.shortTitle ? item.shortTitle : item.title);
	}

	constructor(
		readonly item: ICommandAction,
		alt: ICommandAction | undefined,
		private readonly options: IMenuItemActionOptions | undefined,
		readonly hideActions: IMenuItemHide | undefined,
		readonly menuShortcut: string | undefined,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		this.id = item.id;
		this.alt = alt ? new MenuItemAction(alt, undefined, options, hideActions, undefined, contextKeyService, commandService) : undefined;
		this.groupTitle = options?.groupTitle;
		this.label = MenuItemAction.label(item, options);
		this.tooltip = item.tooltip
			? commandActionLabel(item.tooltip)
			: this.label;
		this.icon = item.icon;
		this.destructive = item.destructive;
		this.enabled = contextKeyService.contextMatchesRules(item.precondition);

		if (item.toggled) {
			const toggled = isCommandActionToggleInfo(item.toggled)
				? item.toggled
				: { condition: item.toggled };
			this.checked = contextKeyService.contextMatchesRules(toggled.condition);
			if (this.checked) {
				if (toggled.title) this.label = commandActionLabel(toggled.title);
				if (toggled.tooltip) {
					this.tooltip = commandActionLabel(toggled.tooltip);
				}
				if (toggled.icon) this.icon = toggled.icon;
			}
		}
	}

	run(...args: readonly unknown[]): Promise<unknown> {
		const commandArgs: unknown[] = [];
		if (this.options?.args) {
			commandArgs.push(...this.options.args);
		} else if (this.options && 'arg' in this.options) {
			commandArgs.push(this.options.arg);
		}
		if (this.options?.shouldForwardArgs) commandArgs.push(...args);
		return this.commandService.executeCommand(this.id, ...commandArgs);
	}
}

/** A submenu contribution resolved into a nested runtime action. */
export class SubmenuItemAction extends SubmenuAction {
	override readonly tooltip: string;
	override readonly checked: boolean | undefined;
	readonly menuHint?: string;

	constructor(
		readonly item: ISubmenuItem,
		readonly hideActions: IMenuItemHide | undefined,
		actions: readonly IAction[],
		checked?: boolean,
		readonly groupTitle?: string,
	) {
		super(`submenu.${item.submenu.id}`, commandActionLabel(item.title), actions, item.icon);
		this.checked = checked;
		this.tooltip = item.icon ? this.label : '';
		if (item.isSelection) this.menuHint = actions.find(action => action.checked)?.label;
	}
}

export function getMenuActionGroupTitle(action: IAction): string | undefined {
	return action instanceof MenuItemAction || action instanceof SubmenuItemAction ? action.groupTitle : undefined;
}

type OneOrMany<T> = T | readonly T[];

type ActionKeybinding = Keybinding | number | readonly number[];

interface IAction2PlatformKeybindingOptions {
	readonly primary: ActionKeybinding;
	readonly secondary?: readonly ActionKeybinding[];
}

export interface IAction2KeybindingOptions extends IAction2PlatformKeybindingOptions {
	readonly win?: IAction2PlatformKeybindingOptions;
	readonly linux?: IAction2PlatformKeybindingOptions;
	readonly mac?: IAction2PlatformKeybindingOptions;
	readonly when?: ContextKeyExpression;
	readonly args?: readonly unknown[];
	readonly source?: KeybindingSource;
	readonly priority?: number;
	readonly weight?: number;
}

export interface IAction2Options extends ICommandAction {
	readonly menu?: OneOrMany<{ readonly id: MenuId; readonly precondition?: null; } & Omit<IMenuItem, 'command'>>;
	readonly keybinding?: OneOrMany<IAction2KeybindingOptions>;
	readonly f1?: boolean;
}

/** Base class for a statically declared command and its UI contributions. */
export abstract class Action2 {
	constructor(readonly desc: Readonly<IAction2Options>) { }

	abstract run(
		accessor: ServicesAccessor,
		...args: readonly unknown[]
	): unknown;
}

/**
 * Registers a built-in action for the current JavaScript realm.
 *
 * Static contribution modules intentionally keep registrations for the realm
 * lifetime. Dynamic callers must retain and dispose the returned registration.
 */
export function registerAction2(
	ctor: new () => Action2,
): IDisposable {
	const action = new ctor();
	const registrations = new DisposableStore();

	try {
		registrations.add(CommandsRegistry.registerMany([{
			id: action.desc.id,
			handler: (accessor, ...args) => action.run(accessor, ...args),
			metadata: { description: action.desc.title, ...action.desc.metadata, title: action.desc.metadata?.title ?? action.desc.title },
		}]));

		for (const contribution of toArray(action.desc.keybinding)) {
			const platformContribution = getPlatformKeybinding(contribution);
			const keybindings = [
				platformContribution?.primary ?? contribution.primary,
				...(platformContribution?.secondary ?? contribution.secondary ?? []),
			];
			const when = ContextKeyExpr.and(
				action.desc.precondition,
				contribution.when,
			);
			for (const keybinding of keybindings) {
				// Numeric zero explicitly disables a shortcut on the selected platform.
				if (keybinding === 0) continue;
				registrations.add(KeybindingsRegistry.registerKeybindingRule({
					command: action.desc.id,
					keybinding,
					when,
					args: contribution.args,
					source: contribution.source,
					priority: contribution.priority ?? contribution.weight,
				}));
			}
		}

		const menuItems: MenuContribution[] = [];
		for (const { id, precondition, ...placement } of toArray(action.desc.menu)) {
			const command = precondition === null ? { ...action.desc, precondition: undefined } : action.desc;
			menuItems.push({ id, item: { command, ...placement } });
		}
		if (action.desc.f1) {
			menuItems.push({ id: MenuId.CommandPalette, item: { command: action.desc, when: action.desc.precondition } });
		}
		if (menuItems.length) {
			registrations.add(registry.register(menuItems, action.desc.f1 ? action.desc : undefined));
		}
	} catch (error) {
		registrations.dispose();
		throw error;
	}

	return registrations;
}

function toArray<T>(value: OneOrMany<T> | undefined): readonly T[] {
	if (value === undefined) return [];
	return Array.isArray(value) ? value : [value as T];
}

function getPlatformKeybinding(options: IAction2KeybindingOptions): IAction2PlatformKeybindingOptions | undefined {
	if (operatingSystem === OperatingSystem.Windows) return options.win;
	if (operatingSystem === OperatingSystem.Macintosh) return options.mac;
	return options.linux;
}
