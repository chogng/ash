import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { MenusRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { ToolbarSearchActionViewItem } from '../../../browser/ui/toolbarSearchActionViewItem.js';

const commands = {
	search: { id: 'sessions.artifacts.search', title: localize2('sessions.artifacts.search', 'Search artifacts'), icon: Lxicon.search },
	sort: { id: 'sessions.artifacts.sortAndFilter', title: localize2('sessions.artifacts.sortAndFilter', 'Sort and filter'), icon: Lxicon.listFilter },
	grid: { id: 'sessions.artifacts.layoutGrid', title: localize2('sessions.artifacts.layoutGrid', 'Grid view'), icon: Lxicon.layoutGrid },
	list: { id: 'sessions.artifacts.layoutList', title: localize2('sessions.artifacts.layoutList', 'List view'), icon: Lxicon.listUnordered },
};
type CatalogTarget = Record<keyof typeof commands, () => void>;

export function registerArtifactCatalogActions(): void {
	for (const [key, menu, order] of [
		['search', Menus.ArtifactCatalogToolbar, 1], ['sort', Menus.ArtifactCatalogToolbar, 2],
		['grid', Menus.ArtifactCatalogLayout, 1], ['list', Menus.ArtifactCatalogLayout, 2],
	] as const) {
		const command = commands[key];
		CommandsRegistry.register(command.id, (_accessor, target) => {
			const run = (target as CatalogTarget | undefined)?.[key];
			if (typeof run === 'function') run();
		});
		MenusRegistry.appendMenuItem(menu, { command, group: 'navigation', order });
	}
	MenusRegistry.appendMenuItem(Menus.ArtifactCatalogToolbar, {
		submenu: Menus.ArtifactCatalogLayout, title: localize2('sessions.artifacts.layout', 'Artifact view'),
		group: 'navigation', order: 3,
	});
}

/** Present the registered layout commands as a single, keyboard-navigable toolbar item. */
class ArtifactLayoutActionViewItem extends ActionViewItem {
	private control!: SegmentedControl<string>;

	constructor(private readonly layout: SubmenuItemAction, options: ActionViewItemOptions, private readonly panel: HTMLElement) {
		super(layout, options);
	}

	override render(container: HTMLElement): void {
		const actions = this.layout.actions;
		this.control = this._register(new SegmentedControl(container, {
			ariaLabel: this.layout.label, ariaControls: this.panel.id, presentation: 'icon', inToolbar: true,
			items: actions.map(({ id, label, icon, enabled }) => ({ id, label, icon, disabled: !enabled })),
			selectedId: this.panel.classList.contains('list-view') ? commands.list.id : commands.grid.id,
			onActivate: id => this.runActionWithContext(actions.find(item => item.id === id)!),
		}));
	}

	setLayout(layout: 'grid' | 'list'): void {
		this.panel.classList.toggle('list-view', layout === 'list');
		this.control.setSelection(commands[layout].id);
	}

	override focus(): void { this.control.focus(); }
	override setTabbable(tabbable: boolean): void { this.control.setTabbable(tabbable); }
}

export class ArtifactCatalogToolbar extends Disposable {
	readonly search: SessionsSearchBox;
	private readonly toolbar: MenuWorkbenchToolBar;
	private sort!: DropdownMenuActionViewItem;

	constructor(
		parent: HTMLElement, panel: HTMLElement, sortActions: () => readonly IAction[],
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
	) {
		super();
		this.search = this._register(new SessionsSearchBox(parent, commands.search.title.value, { variant: 'expandable', ariaControls: panel.id }));
		let search: ToolbarSearchActionViewItem;
		let layout: ArtifactLayoutActionViewItem;
		const target: CatalogTarget = {
			search: () => { search.setExpanded(true); search.focus(); },
			sort: () => this.sort.show(true),
			grid: () => layout.setLayout('grid'),
			list: () => layout.setLayout('list'),
		};
		this.toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, parent, Menus.ArtifactCatalogToolbar, {
			ariaLabel: localize('sessions.artifacts.actions', 'Artifact actions'),
			menuOptions: { arg: target },
			actionViewItemProvider: (action, options) => {
				if (action.id === commands.search.id) {
					return search = new ToolbarSearchActionViewItem(action, { ...options, iconOnly: true }, this.search, localize('sessions.artifacts.closeSearch', 'Close artifact search'));
				}
				if (action.id === commands.sort.id) {
					return this.sort = new DropdownMenuActionViewItem(action, sortActions, {
						showContextMenu: delegate => menus.showContextMenu({
							...delegate, iconPlacement: 'trailing', getCheckedActionsRepresentation: () => 'radio',
						}),
					}, { ...options, iconOnly: true, buttonClassName: 'ash-artifacts-sort' });
				}
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.ArtifactCatalogLayout) {
					return layout = new ArtifactLayoutActionViewItem(action, options, panel);
				}
				return undefined;
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		this.toolbar.element.classList.add('ash-artifacts-actions');
		this._register(this.toolbar.onDidChangeMenuItems(() => this.updateSortLabel()));
	}

	setFiltered(filtered: boolean): void {
		if (this.toolbar.element.classList.contains('filtered') === filtered) return;
		this.toolbar.element.classList.toggle('filtered', filtered);
		this.updateSortLabel();
	}

	private updateSortLabel(): void {
		this.sort.setLabel(this.sort.action.label, this.toolbar.element.classList.contains('filtered')
			? localize('sessions.artifacts.filtersActive', 'Sort and filter, filters active') : this.sort.action.label);
	}

	hide(): void { this.sort.hide(); }
}
