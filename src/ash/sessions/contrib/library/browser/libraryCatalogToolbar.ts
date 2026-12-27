import { h } from '../../../../base/browser/dom.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { MenusRegistry, SubmenuItemAction, type MenuId } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { LibraryPageHost } from './libraryPage.js';
import './libraryCatalogToolbar.css';

const commands = {
	grid: { id: 'sessions.artifacts.layoutGrid', title: localize2('sessions.artifacts.layoutGrid', 'Grid view'), icon: Lxicon.layoutGrid },
	list: { id: 'sessions.artifacts.layoutList', title: localize2('sessions.artifacts.layoutList', 'List view'), icon: Lxicon.listUnordered },
};
type CatalogTarget = Record<keyof typeof commands | 'filter', () => void>;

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
	CommandsRegistry.register(filterId, (_accessor, target) => {
		const filter = (target as CatalogTarget | undefined)?.filter;
		if (typeof filter === 'function') filter();
	});
	MenusRegistry.appendMenuItem(menu, { command: { id: filterId, title: filterTitle, icon: Lxicon.listFilter }, group: 'navigation', order: 1 });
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

class CatalogFilterItem extends DropdownMenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-catalog-filter');
	}
}

export function createLibraryMenuButton(parent: HTMLElement, label: string): Button {
	const trigger = new Button(parent, { ...defaultButtonStyles, presentation: 'primary', label });
	const indicator = h(parent.ownerDocument, 'span', { className: 'ash-dropdown-menu-indicator' });
	appendIcon(Lxicon.chevronDownCompact, indicator);
	trigger.element.append(indicator);
	return trigger;
}

interface LibraryCatalogToolbarOptions {
	readonly menu: MenuId;
	readonly filterId: string;
	readonly ariaLabel: string;
	readonly activeLabel: string;
	readonly buttonClassName: string;
	readonly actions: () => readonly IAction[];
}

/** A catalog owns its commands and filters. The toolbar keeps their visual and accessible state in sync. */
export class LibraryCatalogToolbar extends Disposable {
	private readonly toolbar: MenuWorkbenchToolBar;
	private filter!: CatalogFilterItem;

	constructor(
		parent: HTMLElement, panel: HTMLElement, layout: LibraryPageHost['layout'],
		private readonly options: LibraryCatalogToolbarOptions,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const menus = instantiation.get(IContextMenuService);
		const target: CatalogTarget = {
			grid: () => layout.set('grid'),
			list: () => layout.set('list'),
			filter: () => this.filter.show(true),
		};
		this.toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, parent, options.menu, {
			ariaLabel: options.ariaLabel,
			menuOptions: { arg: target },
			actionViewItemProvider: (action, itemOptions) => {
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.LibraryCatalogLayout) {
					return new LibraryLayoutActionViewItem(action, itemOptions, panel, layout);
				}
				if (action.id !== options.filterId) return undefined;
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
