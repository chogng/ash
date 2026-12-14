import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Action, type IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { ToolbarSearchActionViewItem } from '../../../browser/ui/toolbarSearchActionViewItem.js';
import type { CustomizeAddAction } from './customizeSectionRegistry.js';

interface CustomizeToolbarOptions {
	onSearch(): void;
	onFilter(): void;
	onSort(): void;
	focusResults(): void;
	getAddActions(): readonly CustomizeAddAction[];
	run(action: () => Promise<void>): Promise<void>;
}

/** The catalog keeps the same search field and menu triggers when switching sections. */
export class CustomizeToolbar extends Disposable {
	private readonly toolbar: WorkbenchToolBar;
	private readonly search: HTMLInputElement;
	private searchItem!: ToolbarSearchActionViewItem;
	private readonly searchAction: IAction;
	private readonly filter = this._register(new Action('filterSources', localize('customize.filter', 'Filter sources')));
	private readonly sort = this._register(new Action('sortResources', localize('customize.sort', 'Sort resources')));
	private readonly add = this._register(new Action('addResource', localize('customize.add', 'Add')));
	private source: string | undefined;
	private sortDescending = false;

	constructor(
		parent: HTMLElement,
		private readonly options: CustomizeToolbarOptions,
		@IContextMenuService menus: IContextMenuService,
		@ICustomizationMarketplaceService private readonly marketplace: ICustomizationMarketplaceService,
	) {
		super();
		const document = parent.ownerDocument;
		const tools = h(document, 'div', { className: 'ash-customize-tools' });
		parent.append(tools);
		const label = localize('customize.search', 'Search');
		this.search = h(document, 'input', {
			className: 'ash-customize-search',
			properties: { type: 'search', placeholder: label },
			attributes: { 'aria-label': label },
		});
		this._register(addDisposableListener(this.search, 'input', () => options.onSearch()));
		this._register(addDisposableListener(this.search, 'keydown', event => {
			if (event.key === 'ArrowDown' && !event.isComposing) {
				event.preventDefault();
				options.focusResults();
			}
		}));
		this.searchAction = {
			id: 'searchResources', label, tooltip: label, icon: Lxicon.search, enabled: true,
			run: () => {
				this.searchItem.setExpanded(true);
				this.search.focus();
			},
		};
		this.filter.icon = Lxicon.listFilter;
		this.filter.checked = false;
		this.sort.icon = Lxicon.sort;
		this.add.icon = Lxicon.add;
		this.filter.tooltip = localize('customize.filterTooltip', 'Filter');
		for (const action of [this.sort, this.add]) action.tooltip = action.label;
		this.toolbar = this._register(new WorkbenchToolBar(tools, menus, {
			ariaLabel: localize('customize.actions', 'Customization actions'),
			actionViewItemProvider: (action, viewOptions) => {
				if (action === this.searchAction) {
					this.searchItem = new ToolbarSearchActionViewItem(action, viewOptions, this.search, () => {
						this.search.value = '';
						this.searchItem.setExpanded(false);
						this.focus();
						options.onSearch();
					}, localize('customize.closeSearch', 'Close search'));
					return this.searchItem;
				}
				if (action === this.add) {
					return new DropdownMenuActionViewItem(action, () => this.addActions(), {
						showContextMenu: delegate => menus.showContextMenu({
							...delegate, anchorAlignment: AnchorAlignment.Right, gap: 8,
							getMenuClassName: () => 'ash-customize-add-menu',
						}),
					}, { ...viewOptions, iconOnly: false, buttonPresentation: 'primary' });
				}
				if (action !== this.filter && action !== this.sort) return undefined;
				return new DropdownMenuActionViewItem(action,
					() => action === this.filter ? this.filterActions() : this.sortActions(), menus,
					{ ...viewOptions, iconOnly: true, buttonPresentation: 'secondary' });
			},
		}));
		this.toolbar.element.classList.add('ash-customize-actions');
	}

	get query(): string { return this.search.value; }
	get sourceId(): string | undefined { return this.source; }
	get descending(): boolean { return this.sortDescending; }

	focus(): void {
		this.searchItem.focus();
	}

	focusAdd(): void {
		this.toolbar.focus(this.toolbar.getItemsLength() - 1);
	}

	reset(query: string): void {
		this.source = undefined;
		this.filter.checked = false;
		this.search.value = query;
		this.searchItem.setExpanded(!!query);
	}

	setSourceFilterVisible(visible: boolean): void {
		this.toolbar.setActions(visible
			? [this.filter, this.searchAction, this.sort, this.add]
			: [this.searchAction, this.sort, this.add]);
	}

	private filterActions(): IAction[] {
		const select = (id: string | undefined, label: string): IAction => ({
			id: id ?? 'all', label, tooltip: '', enabled: true, checked: this.source === id,
			run: () => {
				this.source = id;
				this.filter.checked = !!id;
				this.options.onFilter();
			},
		});
		return [
			select(undefined, localize('customize.allSources', 'All sources')),
			...this.marketplace.sources.map(source => select(source.id, source.displayName)),
		];
	}

	private sortActions(): IAction[] {
		const select = (descending: boolean, label: string): IAction => ({
			id: descending ? 'descending' : 'ascending', label, tooltip: '', enabled: true,
			checked: this.sortDescending === descending,
			run: () => {
				this.sortDescending = descending;
				this.options.onSort();
			},
		});
		return [
			select(false, localize('customize.ascending', 'Name: A to Z')),
			select(true, localize('customize.descending', 'Name: Z to A')),
		];
	}

	private addActions(): IAction[] {
		return this.options.getAddActions().map(action => ({
			id: action.id, label: action.label, tooltip: '', icon: action.icon, enabled: action.enabled ?? true,
			run: () => this.options.run(async () => action.run()),
		}));
	}
}
