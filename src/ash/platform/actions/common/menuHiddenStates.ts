import { toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../storage/common/storage.js';
import type { IMenuItemHide, MenuId, MenuRegistryItem } from './actions.js';

const prefix = 'workbench.menu.hidden.';

/** Store only exceptions to each menu's defaults. The command palette and other placements stay independent. */
export class MenuHiddenStates {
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
			const id = 'command' in item ? item.command.id : item.submenu.id;
			const byDefault = !!item.isHiddenByDefault;
			return {
				menuId, id,
				get isHidden() { return modified(id) !== byDefault; },
				get isModifiedFromDefault() { return modified(id); },
				setHidden: hidden => {
					const next = new Set(this.read(key));
					if (hidden === byDefault) next.delete(id);
					else next.add(id);
					this.write(key, next);
				},
				reset: () => this.reset([menuId]),
			};
		};
	}
}
