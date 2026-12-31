import type { ActionViewItem, ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import type { IAction } from '../../../base/common/actions.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';
import { createDecorator, type IInstantiationService } from '../../instantiation/common/instantiation.js';
import type { MenuId } from '../common/actions.js';

export interface IActionViewItemFactory {
	(action: IAction, options: ActionViewItemOptions, instantiationService: IInstantiationService, windowId: number): ActionViewItem | undefined;
}

export const IActionViewItemService = createDecorator<IActionViewItemService>('actionViewItemService');

/** Window-owned presentations keyed by the menu and command or submenu they render. */
export interface IActionViewItemService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<MenuId>;
	register(menu: MenuId, item: MenuId | string, provider: IActionViewItemFactory, event?: Event<unknown>): IDisposable;
	lookUp(menu: MenuId, item: MenuId | string): IActionViewItemFactory | undefined;
}

class ActionViewItemService extends Disposable implements IActionViewItemService {
	declare readonly _serviceBrand: undefined;
	private readonly presentations = new Map<MenuId, Map<string, IActionViewItemFactory>>();
	private readonly changed = this._register(new Emitter<MenuId>());
	readonly onDidChange = this.changed.event;
	private readonly lifetimes = this._register(new DisposableStore());

	register(menu: MenuId, item: MenuId | string, provider: IActionViewItemFactory, event?: Event<unknown>): IDisposable {
		this.assertNotDisposed();
		let entries = this.presentations.get(menu);
		if (!entries) this.presentations.set(menu, entries = new Map());
		const id = typeof item === 'string' ? item : item.id;
		if (entries.has(id)) throw new Error(`Action presentation for ${id} is already registered in ${menu.id}`);
		entries.set(id, provider);
		const lifetime = this.lifetimes.add(new DisposableStore());
		if (event) lifetime.add(event(() => this.changed.fire(menu)));
		lifetime.add(toDisposable(() => {
			entries.delete(id);
			if (!entries.size) this.presentations.delete(menu);
			this.changed.fire(menu);
		}));
		this.changed.fire(menu);
		return toDisposable(() => { this.lifetimes.delete(lifetime); lifetime.dispose(); });
	}

	lookUp(menu: MenuId, item: MenuId | string): IActionViewItemFactory | undefined {
		return this.presentations.get(menu)?.get(typeof item === 'string' ? item : item.id);
	}
}

registerSingleton(IActionViewItemService, ActionViewItemService, InstantiationType.Delayed);
