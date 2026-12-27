import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenusRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { CatalogFilterToolbar, registerCatalogFilter } from '../../../browser/ui/catalogFilterToolbar.js';

const sort = 'sessions.artifacts.sortAndFilter';
const commands = {
	grid: { id: 'sessions.artifacts.layoutGrid', title: localize2('sessions.artifacts.layoutGrid', 'Grid view'), icon: Lxicon.layoutGrid },
	list: { id: 'sessions.artifacts.layoutList', title: localize2('sessions.artifacts.layoutList', 'List view'), icon: Lxicon.listUnordered },
};
type CatalogTarget = Partial<Record<keyof typeof commands, () => void>>;

export function registerArtifactCatalogActions(): void {
	registerCatalogFilter(Menus.ArtifactCatalogToolbar, sort, localize2('sessions.artifacts.sortAndFilter', 'Sort and filter'));
	for (const [key, order] of [['grid', 1], ['list', 2]] as const) {
		const command = commands[key];
		CommandsRegistry.register(command.id, (_accessor, target) => {
			const run = (target as CatalogTarget | undefined)?.[key];
			if (typeof run === 'function') run();
		});
		MenusRegistry.appendMenuItem(Menus.ArtifactCatalogLayout, { command, group: 'navigation', order });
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

export class ArtifactCatalogToolbar extends CatalogFilterToolbar {
	constructor(
		parent: HTMLElement, panel: HTMLElement, sortActions: () => readonly IAction[],
		@IInstantiationService instantiation: IInstantiationService,
	) {
		let layout: ArtifactLayoutActionViewItem;
		super(parent, {
			menu: Menus.ArtifactCatalogToolbar, filterId: sort, buttonClassName: 'ash-artifacts-sort',
			ariaLabel: localize('sessions.artifacts.actions', 'Artifact actions'),
			activeLabel: localize('sessions.artifacts.filtersActive', 'Sort and filter, filters active'),
			actions: sortActions,
			target: { grid: () => layout.setLayout('grid'), list: () => layout.setLayout('list') },
			actionViewItemProvider: (action, options) => {
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.ArtifactCatalogLayout) {
					return layout = new ArtifactLayoutActionViewItem(action, options, panel);
				}
				return undefined;
			},
		}, instantiation);
	}
}
