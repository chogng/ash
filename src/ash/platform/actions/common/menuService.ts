import { Separator, type IAction } from '../../../base/common/actions.js';
import { groupAdjacentBy } from '../../../base/common/arrays.js';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore, type IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { localize, onDidChangeLanguage } from '../../../nls.js';
import { commandActionLabel, isCommandActionToggleInfo } from '../../action/common/action.js';
import { ICommandService } from '../../commands/common/commands.js';
import { type ContextKeyExpression, IContextKeyService } from '../../contextkey/common/contextkey.js';
import { IStorageService, StorageScope, StorageTarget } from '../../storage/common/storage.js';
import {
	compareMenuGroups, type IMenu, type IMenuActionOptions, type IMenuChangeEvent, type IMenuCreateOptions,
	type IMenuItem, type IMenuItemHide, type IMenuService, isIMenuItem, type MenuActionGroup, MenuId,
	MenuItemAction, MenuRegistry, type MenuRegistryItem, SubmenuItemAction,
} from './actions.js';

export class MenuService implements IMenuService {
	declare readonly _serviceBrand: undefined;
	private readonly hidden: PersistedMenuHideState;

	constructor(commandService: ICommandService, contextKeyService: IContextKeyService);
	constructor(commandService: ICommandService, contextKeyService: IContextKeyService, storage: IStorageService);
	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IStorageService storage?: IStorageService,
	) {
		this.hidden = new PersistedMenuHideState(storage);
	}

	createMenu(id: MenuId, contextKeyService = this.contextKeyService, options?: IMenuCreateOptions): IMenu {
		return new MenuImpl(id, this.commandService, contextKeyService, this.hidden, options);
	}

	getMenuActions(id: MenuId, contextKeyService = this.contextKeyService, options?: IMenuActionOptions): readonly MenuActionGroup[] {
		return createMenuActionGroups(id, this.commandService, contextKeyService, options, this.hidden);
	}

	getMenuContexts(id: MenuId): ReadonlySet<string> {
		const info = new MenuInfoSnapshot(id, false);
		return new Set([...info.structureContextKeys, ...info.enablementContextKeys, ...info.toggleContextKeys]);
	}

	resetHiddenStates(menuIds?: readonly MenuId[]): void {
		this.hidden.reset(menuIds);
	}
}

const prefix = 'workbench.menu.hidden.';

/** Store only exceptions to each menu's defaults. The command palette and other placements stay independent. */
class PersistedMenuHideState {
	private readonly memory = new Map<string, string>();
	private readonly cache = new Map<string, { raw: string; exceptions: ReadonlySet<string>; }>();
	private readonly listeners = new Set<(key: string) => void>();

	constructor(private readonly storage?: IStorageService) { }

	onChange(menuIds: ReadonlySet<MenuId>, update: () => void): IDisposable {
		const listener = (key: string) => {
			if (!key.startsWith(prefix)) return;
			for (const menu of menuIds) {
				if (key === prefix + menu.id) {
					update();
					break;
				}
			}
		};
		if (this.storage) {
			return this.storage.onDidChangeValue(event => {
				if (event.scope === StorageScope.PROFILE) listener(event.key);
			});
		}
		this.listeners.add(listener);
		return toDisposable(() => this.listeners.delete(listener));
	}

	private read(key: string): ReadonlySet<string> | undefined {
		const raw = this.storage?.get(key, StorageScope.PROFILE) ?? this.memory.get(key);
		if (raw) {
			const cached = this.cache.get(key);
			if (cached?.raw === raw) return cached.exceptions;
			try {
				const ids: unknown = JSON.parse(raw);
				if (Array.isArray(ids)) {
					const exceptions = new Set(ids.filter(id => typeof id === 'string'));
					this.cache.set(key, { raw, exceptions });
					return exceptions;
				}
			} catch { /* Invalid preference data falls back to the contributed defaults. */ }
		}
		this.cache.delete(key);
		return undefined;
	}

	private write(key: string, items: Set<string>): void {
		if (this.storage) {
			if (items.size) this.storage.store(key, JSON.stringify([...items]), StorageScope.PROFILE, StorageTarget.USER);
			else this.storage.remove(key, StorageScope.PROFILE);
		} else {
			if (items.size) this.memory.set(key, JSON.stringify([...items]));
			else if (!this.memory.delete(key)) return;
			for (const listener of [...this.listeners]) listener(key);
		}
	}

	reset(menuIds?: readonly MenuId[]): void {
		const keys = menuIds?.map(menu => prefix + menu.id)
			?? this.storage?.keys(StorageScope.PROFILE, StorageTarget.USER) ?? this.memory.keys();
		for (const key of keys) {
			if (key.startsWith(prefix)) this.write(key, new Set());
		}
	}

	/** Caller-supplied menu actions may be retained across multiple edits. */
	forMenu(menuId: MenuId): (item: MenuRegistryItem) => IMenuItemHide {
		const key = prefix + menuId.id;
		const modified = (id: string) => this.read(key)?.has(id) ?? false;
		return item => {
			const command = isIMenuItem(item) ? item.command : item;
			const id = isIMenuItem(item) ? item.command.id : item.submenu.id;
			const byDefault = !!item.isHiddenByDefault;
			const isHidden = () => modified(id) !== byDefault;
			const setHidden = (hidden: boolean) => {
				const next = new Set(this.read(key));
				if (hidden === byDefault) next.delete(id);
				else next.add(id);
				this.write(key, next);
			};
			let hide: IAction | undefined;
			let toggle: IAction | undefined;
			return {
				menuId,
				get isHidden() { return isHidden(); },
				get isModifiedFromDefault() { return modified(id); },
				get hide() {
					if (!hide) {
						const label = localize('toolbar.hide', 'Hide {0}', commandActionLabel(command.title));
						hide = { id: `hide/${menuId.id}/${id}`, label, tooltip: label, enabled: true, run: () => setHidden(true) };
					}
					return hide;
				},
				get toggle() {
					if (!toggle) {
						const label = commandActionLabel(command.title);
						toggle = {
							id: `toggle/${menuId.id}/${id}`, label, tooltip: label, enabled: true,
							get checked() { return !isHidden(); },
							run: () => setHidden(!isHidden()),
						};
					}
					return toggle;
				},
				reset: () => this.reset([menuId]),
			};
		};
	}
}

/** Read the command palette without creating runnable actions or reading customization state. */
export function getEnabledMenuItems(id: MenuId, contextKeyService: IContextKeyService): IMenuItem[] {
	return MenuRegistry.getMenuItems(id)
		.filter((item): item is IMenuItem => isIMenuItem(item)
			&& contextKeyService.contextMatchesRules(item.when)
			&& contextKeyService.contextMatchesRules(item.command.precondition))
		.sort(compareMenuItems);
}

class MenuImpl extends Disposable implements IMenu {
	private readonly listeners = this._register(new DisposableStore());
	private readonly scheduler?: RunOnceScheduler;
	private pending?: IMenuChangeEvent;
	private readonly changed = this._register(new Emitter<IMenuChangeEvent>({
		onWillAddFirstListener: () => this.listen(),
		onDidRemoveLastListener: () => {
			this.listeners.clear();
			this.scheduler?.cancel();
			this.pending = undefined;
		},
	}));
	readonly onDidChange = this.changed.event;

	constructor(
		private readonly id: MenuId,
		private readonly commandService: ICommandService,
		private readonly contextKeyService: IContextKeyService,
		private readonly hidden: PersistedMenuHideState,
		private readonly options?: IMenuCreateOptions,
	) {
		super();
		if (options?.eventDebounceDelay) {
			this.scheduler = this._register(new RunOnceScheduler(() => this.flushChanges(), options.eventDebounceDelay));
		}
	}

	private listen(): void {
		const info = new MenuInfoSnapshot(this.id, !!this.options?.emitEventsForSubmenuChanges);
		this.listeners.add(MenuRegistry.onDidChangeMenu(event => {
			for (const id of info.menuIds) {
				if (!event.has(id)) continue;
				info.refresh();
				this.fire(true, true, true);
				break;
			}
		}));
		this.listeners.add(this.hidden.onChange(info.menuIds, () => this.fire(true, false, false)));
		this.listeners.add(onDidChangeLanguage(() => this.fire(true, false, false)));
		this.listeners.add(this.contextKeyService.onDidChangeContext(event => {
			const structure = event.affectsSome(info.structureContextKeys);
			const enablement = event.affectsSome(info.enablementContextKeys);
			const toggle = event.affectsSome(info.toggleContextKeys);
			if (structure || enablement || toggle) this.fire(structure, enablement, toggle);
		}));
	}

	private fire(isStructuralChange: boolean, isEnablementChange: boolean, isToggleChange: boolean): void {
		if (!this.scheduler) {
			this.changed.fire({ menu: this, isStructuralChange, isEnablementChange, isToggleChange });
			return;
		}
		this.pending = {
			menu: this,
			isStructuralChange: isStructuralChange || !!this.pending?.isStructuralChange,
			isEnablementChange: isEnablementChange || !!this.pending?.isEnablementChange,
			isToggleChange: isToggleChange || !!this.pending?.isToggleChange,
		};
		this.scheduler.schedule();
	}

	flushChanges(): boolean {
		if (!this.pending) return false;
		this.scheduler?.cancel();
		const event = this.pending;
		this.pending = undefined;
		this.changed.fire(event);
		return true;
	}

	getActions(options?: IMenuActionOptions): readonly MenuActionGroup[] {
		return createMenuActionGroups(this.id, this.commandService, this.contextKeyService, options, this.hidden);
	}
}

class MenuInfoSnapshot {
	readonly menuIds = new Set<MenuId>();
	readonly structureContextKeys = new Set<string>();
	readonly enablementContextKeys = new Set<string>();
	readonly toggleContextKeys = new Set<string>();

	constructor(private readonly id: MenuId, private readonly includeSubmenus: boolean) {
		this.refresh();
	}

	refresh(): void {
		this.menuIds.clear();
		this.structureContextKeys.clear();
		this.enablementContextKeys.clear();
		this.toggleContextKeys.clear();
		this.collectMenu(this.id);
	}

	private collectMenu(menuId: MenuId): void {
		if (this.menuIds.has(menuId)) return;
		this.menuIds.add(menuId);
		for (const item of MenuRegistry.getMenuItems(menuId)) {
			addExpressionKeys(item.when, this.structureContextKeys);
			if (!isIMenuItem(item)) {
				addExpressionKeys(item.toggled, this.toggleContextKeys);
				if (this.includeSubmenus) this.collectMenu(item.submenu);
				continue;
			}
			for (const command of [item.command, item.alt]) {
				if (!command) continue;
				addExpressionKeys(command.precondition, this.enablementContextKeys);
				const toggled = command.toggled;
				addExpressionKeys(
					toggled && isCommandActionToggleInfo(toggled)
						? toggled.condition
						: toggled,
					this.toggleContextKeys,
				);
			}
		}
	}
}

function addExpressionKeys(expression: ContextKeyExpression | undefined, keys: Set<string>): void {
	if (!expression) return;
	for (const key of expression.keys()) keys.add(key);
}

function createMenuActionGroups(
	id: MenuId,
	commandService: ICommandService,
	contextKeyService: IContextKeyService,
	options: IMenuActionOptions | undefined,
	hidden: PersistedMenuHideState,
	ancestors = new Set<MenuId>(),
): readonly MenuActionGroup[] {
	if (ancestors.has(id)) throw new Error(`Menu contribution cycle detected at '${id.id}'`);
	ancestors.add(id);
	const sorted = MenuRegistry.getMenuItems(id)
		.filter(item => contextKeyService.contextMatchesRules(item.when))
		.sort(compareMenuItems);
	const groups: MenuActionGroup[] = [];
	const visibility = hidden.forMenu(id);
	for (const items of groupAdjacentBy(sorted, (a, b) => (a.group ?? '') === (b.group ?? ''))) {
		const group = items[0].group ?? '';
		const groupTitle = MenuRegistry.getMenuGroup(id, group)?.title;
		const actionOptions = groupTitle ? { ...options, groupTitle } : options;
		const actions: IAction[] = [];
		for (const item of items) {
			if (isIMenuItem(item)) {
				actions.push(new MenuItemAction(item.command, item.alt, actionOptions, visibility(item), item.menuShortcut, contextKeyService, commandService));
			} else {
				const children = createMenuActionGroups(item.submenu, commandService, contextKeyService, options, hidden, ancestors);
				const submenu = Separator.join(...children.map(([, actions]) => actions));
				if (!submenu.length && !options?.preserveEmptySubmenus) continue;
				const checked = item.toggled ? contextKeyService.contextMatchesRules(item.toggled) : undefined;
				actions.push(new SubmenuItemAction(item, visibility(item), submenu, checked, groupTitle));
			}
		}
		if (actions.length) groups.push([group, actions]);
	}
	ancestors.delete(id);
	return groups;
}

function compareMenuItems(
	first: MenuRegistryItem,
	second: MenuRegistryItem,
): number {
	const groupComparison = compareMenuGroups(first.group, second.group);
	if (groupComparison !== 0) return groupComparison;

	const orderComparison = (first.order ?? 0) - (second.order ?? 0);
	if (orderComparison !== 0) return orderComparison;

	return itemTitle(first).localeCompare(itemTitle(second));
}

function itemTitle(item: MenuRegistryItem): string {
	if (!isIMenuItem(item)) return typeof item.title === 'string' ? item.title : item.title.original;
	return typeof item.command.title === 'string'
		? item.command.title
		: item.command.title.original;
}
