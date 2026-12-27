import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { autorun } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import { MenusRegistry, SubmenuItemAction, type MenuId } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { CatalogFilterToolbar, registerCatalogFilter, type FilterOptions } from '../../../browser/ui/catalogFilterToolbar.js';
import type { LibraryPageHost } from './libraryPage.js';

const commands = {
	grid: { id: 'sessions.artifacts.layoutGrid', title: localize2('sessions.artifacts.layoutGrid', 'Grid view'), icon: Lxicon.layoutGrid },
	list: { id: 'sessions.artifacts.layoutList', title: localize2('sessions.artifacts.layoutList', 'List view'), icon: Lxicon.listUnordered },
};
type CatalogTarget = Partial<Record<keyof typeof commands, () => void>>;

export function registerLibraryLayoutActions(): void {
	for (const [key, order] of [['grid', 1], ['list', 2]] as const) {
		const command = commands[key];
		CommandsRegistry.register(command.id, (_accessor, target) => {
			const run = (target as CatalogTarget | undefined)?.[key];
			if (typeof run === 'function') run();
		});
		MenusRegistry.appendMenuItem(Menus.LibraryCatalogLayout, { command, group: 'navigation', order });
	}
}

export function registerLibraryCatalog(menu: MenuId, filterId: string, filterTitle: ILocalizedString, layoutTitle: ILocalizedString): void {
	registerCatalogFilter(menu, filterId, filterTitle);
	MenusRegistry.appendMenuItem(menu, {
		submenu: Menus.LibraryCatalogLayout, title: layoutTitle,
		group: 'navigation', order: 3,
	});
}

/** Present the registered layout commands as a single, keyboard-navigable toolbar item. */
class LibraryLayoutActionViewItem extends ActionViewItem {
	private control!: SegmentedControl<string>;

	constructor(private readonly layout: SubmenuItemAction, options: ActionViewItemOptions, private readonly panel: HTMLElement, private readonly selection: LibraryPageHost['layout']) {
		super(layout, options);
	}

	override render(container: HTMLElement): void {
		const actions = this.layout.actions;
		this.control = this._register(new SegmentedControl(container, {
			ariaLabel: this.layout.label, ariaControls: this.panel.id, presentation: 'icon', inToolbar: true,
			items: actions.map(({ id, label, icon, enabled }) => ({ id, label, icon, disabled: !enabled })),
			selectedId: commands[this.selection.get()].id,
			onActivate: id => this.runActionWithContext(actions.find(item => item.id === id)!),
		}));
		this._register(autorun(reader => {
			const layout = this.selection.read(reader);
			this.panel.classList.toggle('list-view', layout === 'list');
			this.control.setSelection(commands[layout].id);
		}));
	}

	override focus(): void { this.control.focus(); }
	override setTabbable(tabbable: boolean): void { this.control.setTabbable(tabbable); }
}

export class LibraryCatalogToolbar extends CatalogFilterToolbar {
	constructor(
		parent: HTMLElement, panel: HTMLElement, layout: LibraryPageHost['layout'],
		options: Omit<FilterOptions, 'target' | 'actionViewItemProvider'>,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super(parent, {
			...options,
			target: { grid: () => layout.set('grid'), list: () => layout.set('list') },
			actionViewItemProvider: (action, options) => {
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.LibraryCatalogLayout) {
					return new LibraryLayoutActionViewItem(action, options, panel, layout);
				}
				return undefined;
			},
		}, instantiation);
	}
}
