import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { SegmentedControl, type SegmentedControlItem } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Action, Separator, type IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { ToolbarSearchActionViewItem } from '../../../browser/ui/toolbarSearchActionViewItem.js';
import type { CustomizeAddAction } from './customizeSectionRegistry.js';

interface CustomizeToolbarOptions {
	readonly types: readonly SegmentedControlItem<string>[];
	onTypeChange(id: string): void;
	onSearch(): void;
	onFilter(): void;
	onViewChange(): void;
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
	private readonly filter = this._register(new Action('filterResources', localize('customize.filter', 'Filter and sort resources')));
	private showSources = false;
	private verified: boolean | undefined;
	private readonly add = this._register(new Action('addResource', localize('customize.add', 'Add')));
	private source: string | undefined;
	private readonly types: SegmentedControl<string>;
	private discover = true;
	private order: 'recommended' | 'updated' = 'recommended';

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
		this.types = this._register(new SegmentedControl(tools, {
			ariaLabel: localize('customize.types', 'Resource type'),
			items: options.types, selectedId: 'all', onActivate: options.onTypeChange,
		}));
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
		this.filter.tooltip = localize('customize.filterTooltip', 'Filter');
		this.add.tooltip = this.add.label;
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
					}, { ...viewOptions, iconOnly: false, buttonPresentation: 'primary', compactIndicator: true });
				}
				if (action !== this.filter) return undefined;
				return new DropdownMenuActionViewItem(action,
					() => Separator.join(this.verificationActions(), this.showSources ? this.sourceActions() : [], this.discover ? this.sortActions() : []), menus,
					{ ...viewOptions, iconOnly: true, buttonPresentation: 'secondary' });
			},
		}));
		this.toolbar.element.classList.add('ash-customize-actions');
		this.toolbar.setActions([this.searchAction, this.filter, this.add]);
	}

	get query(): string { return this.search.value; }
	get sourceId(): string | undefined { return this.source; }
	get verification(): boolean | undefined { return this.verified; }
	get sort() { return this.discover ? this.order : 'installed' as const; }

	focus(): void {
		this.searchItem.focus();
	}

	focusAdd(): void {
		this.toolbar.focus(this.toolbar.getItemsLength() - 1);
	}

	reset(query: string): void {
		this.source = undefined;
		this.filter.checked = this.verified !== undefined;
		this.search.value = query;
		this.searchItem.setExpanded(!!query);
	}

	setCatalog(id: string, discover: boolean, sources: boolean): void {
		this.types.setSelection(id);
		this.discover = discover;
		this.showSources = discover && sources;
		if (!this.showSources) this.source = undefined;
		this.filter.checked = !!this.source || this.verified !== undefined;
	}

	private verificationActions(): IAction[] {
		const select = (value: boolean | undefined, id: string, label: string): IAction => ({
			id, label, tooltip: '', enabled: true, checked: this.verified === value,
			run: () => {
				this.verified = value;
				this.filter.checked = value !== undefined || !!this.source;
				this.options.onViewChange();
			},
		});
		return [
			select(undefined, 'allResources', localize('customize.allResources', 'All')),
			select(true, 'verified', localize({ bundle: 'ash.extensions', key: 'detailDeveloperVerified' }, 'Verified')),
			select(false, 'community', localize({ bundle: 'ash.extensions', key: 'detailDeveloperCommunity' }, 'Community')),
		];
	}

	private sourceActions(): IAction[] {
		const select = (id: string | undefined, label: string): IAction => ({
			id: id ?? 'all', label, tooltip: '', enabled: true, checked: this.source === id,
			run: () => {
				this.source = id;
				this.filter.checked = !!id || this.verified !== undefined;
				this.options.onFilter();
			},
		});
		return [
			select(undefined, localize('customize.allSources', 'All sources')),
			...this.marketplace.sources.map(source => select(source.id, source.displayName)),
		];
	}

	private sortActions(): IAction[] {
		const select = (order: 'recommended' | 'updated', label: string): IAction => ({
			id: order, label, tooltip: '', enabled: true, checked: this.order === order,
			run: () => {
				this.order = order;
				this.options.onViewChange();
			},
		});
		return [
			select('recommended', localize('customize.recommended', 'Recommended')),
			select('updated', localize('customize.updated', 'Recently updated')),
		];
	}

	private addActions(): IAction[] {
		return this.options.getAddActions().map(action => ({
			id: action.id, label: action.label, tooltip: '', icon: action.icon, enabled: action.enabled ?? true,
			run: () => this.options.run(async () => action.run()),
		}));
	}
}
