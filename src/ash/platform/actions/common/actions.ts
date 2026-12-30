import {
	Separator,
	SubmenuAction,
	type IAction,
} from '../../../base/common/actions.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import type { Icon } from '../../../base/common/icon.js';
import type { Keybinding } from '../../../base/common/keybindings.js';
import {
	DisposableStore,
	type IDisposable,
	toDisposable,
} from '../../../base/common/lifecycle.js';
import { getOrSet } from '../../../base/common/map.js';
import { operatingSystem, OperatingSystem } from '../../../base/common/platform.js';
import {
	commandActionLabel,
	type CommandActionTitle,
	type ICommandAction,
	isCommandActionToggleInfo,
} from '../../action/common/action.js';
import {
	CommandsRegistry,
	type ICommandService,
} from '../../commands/common/commands.js';
import type {
	ContextKeyExpression,
	IContextKeyService,
} from '../../contextkey/common/contextkey.js';
import {
	ContextKeyExpr,
} from '../../contextkey/common/contextkey.js';
import {
	createServiceIdentifier,
	type ServicesAccessor,
} from '../../instantiation/common/instantiation.js';
import {
	KeybindingsRegistry,
	type KeybindingSource,
} from '../../keybinding/common/keybindingsRegistry.js';

export interface IMenuItemHide {
	readonly menuId: MenuId;
	readonly id: string;
	readonly isHidden: boolean;
	readonly isModifiedFromDefault: boolean;
	setHidden(hidden: boolean): void;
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
	/** The checked child names the current value of this single-choice submenu. */
	readonly isSelection?: boolean;
	/** Render the first submenu action as the primary trigger beside its action menu. */
	readonly isSplitButton?: boolean | {
		readonly excludePrimaryActionFromDropdown: boolean;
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

export function isMenuItem(item: MenuRegistryItem): item is IMenuItem {
	return 'command' in item;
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

/** Keeps each placement's lifetime separate when callers reuse one menu item object. */
interface MenuContribution {
	readonly id: MenuId;
	readonly item: MenuRegistryItem;
}

/** Realm-wide registry of static and dynamic action placements. */
export class MenuRegistry {
	private readonly items = new Map<MenuId, MenuContribution[]>();
	private readonly _onDidChangeMenu = new Emitter<IMenuRegistryChangeEvent>();

	readonly onDidChangeMenu: Event<IMenuRegistryChangeEvent> =
		this._onDidChangeMenu.event;

	appendMenuItem(id: MenuId, item: MenuRegistryItem): IDisposable {
		return this.appendMenuItems([{ id, item }]);
	}

	appendMenuItems(
		entries: Iterable<{ readonly id: MenuId; readonly item: MenuRegistryItem; }>,
	): IDisposable {
		const contributions = Array.from(entries, ({ id, item }) => ({ id, item }));
		const changed = new Set<MenuId>();
		for (const contribution of contributions) {
			getOrSet(this.items, contribution.id, []).push(contribution);
			changed.add(contribution.id);
		}
		if (changed.size > 0) this._onDidChangeMenu.fire(changed);

		return toDisposable(() => {
			const removed = new Set<MenuId>();
			for (const contribution of contributions) {
				const current = this.items.get(contribution.id);
				if (!current) continue;
				const index = current.indexOf(contribution);
				if (index < 0) continue;
				current.splice(index, 1);
				if (current.length === 0) this.items.delete(contribution.id);
				removed.add(contribution.id);
			}
			if (removed.size > 0) this._onDidChangeMenu.fire(removed);
		});
	}

	getMenuItems(id: MenuId): readonly MenuRegistryItem[] {
		return (this.items.get(id) ?? []).map(({ item }) => item);
	}
}

/** Realm-wide menu contributions populated by static contribution modules. */
export const MenusRegistry = new MenuRegistry();

export interface IMenuActionOptions {
	readonly arg?: unknown;
	readonly args?: readonly unknown[];
	readonly shouldForwardArgs?: boolean;
	readonly renderShortTitle?: boolean;
	readonly preserveEmptySubmenus?: boolean;
}

export type MenuActionGroup = readonly [
	group: string,
	actions: readonly IAction[],
];

export function compareMenuGroups(
	first: string | undefined,
	second: string | undefined,
): number {
	if (first === second) return 0;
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
	readonly isStructuralChange: boolean;
	readonly isEnablementChange: boolean;
	readonly isToggleChange: boolean;
}

export interface IMenu extends IDisposable {
	readonly onDidChange: Event<IMenuChangeEvent>;

	getActions(options?: IMenuActionOptions): readonly MenuActionGroup[];
}

export interface IMenuService {
	readonly _serviceBrand: undefined;
	resetHiddenStates?(menuIds?: readonly MenuId[]): void;

	createMenu(
		id: MenuId,
		contextKeyService?: IContextKeyService,
	): IMenu;

	getMenuActions(
		id: MenuId,
		options?: IMenuActionOptions,
		contextKeyService?: IContextKeyService,
	): readonly MenuActionGroup[];
}

export const IMenuService =
	createServiceIdentifier<IMenuService>('menuService');

/** A command contribution resolved into a runnable UI action. */
export class MenuItemAction implements IAction {
	readonly id: string;
	readonly label: string;
	readonly tooltip: string;
	readonly icon?: Icon;
	readonly destructive?: boolean;
	readonly enabled: boolean;
	readonly checked?: boolean;
	private readonly options: IMenuActionOptions | undefined;
	private readonly commandService: ICommandService;

	constructor(
		readonly item: ICommandAction,
		readonly alt: MenuItemAction | undefined,
		options: IMenuActionOptions | undefined,
		contextKeyService: IContextKeyService,
		commandService: ICommandService,
		readonly menuShortcut?: string,
		readonly hideActions?: IMenuItemHide,
	) {
		this.options = options;
		this.commandService = commandService;
		this.id = item.id;
		this.label = options?.renderShortTitle && item.shortTitle
			? commandActionLabel(item.shortTitle)
			: commandActionLabel(item.title);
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
	readonly menuHint?: string;

	constructor(
		readonly item: ISubmenuItem,
		actions: readonly IAction[],
		readonly hideActions?: IMenuItemHide,
	) {
		super(`submenu.${item.submenu.id}`, commandActionLabel(item.title), actions, item.icon);
		this.tooltip = item.icon ? this.label : '';
		if (item.isSelection) this.menuHint = actions.find(action => action.checked)?.label;
	}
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
	readonly menu?: OneOrMany<{ readonly id: MenuId; } & Omit<IMenuItem, 'command' | 'alt'>>;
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

		const menuItems: Array<{ id: MenuId; item: MenuRegistryItem; }> = [];
		for (const placement of toArray(action.desc.menu)) {
			menuItems.push({
				id: placement.id,
				item: {
					command: action.desc,
					menuShortcut: placement.menuShortcut,
					...(placement.isHiddenByDefault ? { isHiddenByDefault: true } : {}),
					when: placement.when,
					group: placement.group,
					order: placement.order,
				},
			});
		}

		if (action.desc.f1) {
			menuItems.push({
				id: MenuId.CommandPalette,
				item: { command: action.desc, when: action.desc.precondition },
			});
		}
		if (menuItems.length > 0) {
			registrations.add(MenusRegistry.appendMenuItems(menuItems));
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
