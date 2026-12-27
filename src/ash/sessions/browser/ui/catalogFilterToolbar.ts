import { DropdownMenuActionViewItem } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { IAction } from '../../../base/common/actions.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import type { ILocalizedString } from '../../../nls.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../platform/actions/browser/toolbar.js';
import { MenusRegistry, type MenuId } from '../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import './catalogFilterToolbar.css';

export function registerCatalogFilter(menu: MenuId, id: string, title: ILocalizedString): void {
	CommandsRegistry.register(id, (_accessor, target) => {
		const filter = (target as { filter?: () => void; } | undefined)?.filter;
		if (typeof filter === 'function') filter();
	});
	MenusRegistry.appendMenuItem(menu, { command: { id, title, icon: Lxicon.listFilter }, group: 'navigation', order: 1 });
}

class CatalogFilterItem extends DropdownMenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-catalog-filter');
	}
}

export interface FilterOptions {
	readonly menu: MenuId;
	readonly filterId: string;
	readonly ariaLabel: string;
	readonly activeLabel: string;
	readonly buttonClassName: string;
	readonly actions: () => readonly IAction[];
	readonly target?: Record<string, () => void>;
	readonly actionViewItemProvider?: IMenuWorkbenchToolBarOptions['actionViewItemProvider'];
}

/** A catalog owns its commands and filters. The toolbar keeps their visual and accessible state in sync. */
export class CatalogFilterToolbar extends Disposable {
	private readonly toolbar: MenuWorkbenchToolBar;
	private filter!: CatalogFilterItem;

	constructor(
		parent: HTMLElement,
		private readonly options: FilterOptions,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const menus = instantiation.get(IContextMenuService);
		this.toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, parent, options.menu, {
			ariaLabel: options.ariaLabel,
			menuOptions: { arg: { ...options.target, filter: () => this.filter.show(true) } },
			actionViewItemProvider: (action, itemOptions) => {
				if (action.id !== options.filterId) return options.actionViewItemProvider?.(action, itemOptions);
				return this.filter = new CatalogFilterItem(action, options.actions, {
					showContextMenu: delegate => menus.showContextMenu({
						...delegate, iconPlacement: 'trailing', getCheckedActionsRepresentation: () => 'radio',
					}),
				}, { ...itemOptions, iconOnly: true, buttonClassName: options.buttonClassName });
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		this.toolbar.element.classList.add('ash-catalog-filters');
		this._register(this.toolbar.onDidChangeMenuItems(() => this.updateLabel()));
	}

	setFiltered(filtered: boolean): void {
		if (this.toolbar.element.classList.contains('filtered') === filtered) return;
		this.toolbar.element.classList.toggle('filtered', filtered);
		this.updateLabel();
	}

	private updateLabel(): void {
		const label = this.filter.action.label;
		this.filter.setLabel(label, this.toolbar.element.classList.contains('filtered') ? this.options.activeLabel : label);
	}

	hide(): void { this.filter.hide(); }
}
