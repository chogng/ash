import { h } from '../../../../base/browser/dom.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SegmentedControl, type SegmentedControlItem } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Action, Separator, type IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { catalogDropdownOptions } from '../../../browser/parts/customViewNode.js';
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
	private readonly search: InputBox;
	private readonly searchAction: Action;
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
		this.search = this._register(new InputBox(tools, { presentation: 'search', ariaLabel: label }));
		this._register(this.search.onDidChange(() => options.onSearch()));
		this._register(this.search.onKeyDown(event => {
			if (event.key === 'ArrowDown' && !event.isComposing) {
				event.preventDefault();
				options.focusResults();
			}
		}));
		this.searchAction = this._register(new Action('searchResources', label, '', true, () => this.search.focus()));
		this.searchAction.icon = Lxicon.searchLarge;
		this.searchAction.tooltip = label;
		this.filter.icon = Lxicon.listFilter;
		this.filter.checked = false;
		this.filter.tooltip = localize('customize.filterTooltip', 'Filter');
		this.toolbar = this._register(new WorkbenchToolBar(tools, menus, {
			ariaLabel: localize('customize.actions', 'Customization actions'),
			actionViewItemProvider: (action, viewOptions) => {
				if (action === this.searchAction) return this.search.asActionViewItem(action, viewOptions);
				if (action === this.add) {
					return new DropdownMenuActionViewItem(action, () => this.addActions(), menus, {
						...viewOptions, ...catalogDropdownOptions, iconOnly: false, buttonPresentation: 'primary',
					});
				}
				if (action !== this.filter) return undefined;
				return new DropdownMenuActionViewItem(action,
					() => Separator.join(this.verificationActions(), this.showSources ? this.sourceActions() : [], this.discover ? this.sortActions() : []), menus,
					{ ...viewOptions, ...catalogDropdownOptions, iconOnly: true, buttonPresentation: 'secondary' });
			},
		}));
		this.toolbar.element.classList.add('ash-customize-actions');
		this.toolbar.setActions([this.searchAction, this.filter, this.add]);
		this._register(onDidChangeLanguage(() => {
			this.types.setLabels(localize('customize.types', 'Resource type'), options.types);
			const label = localize('customize.search', 'Search');
			this.search.placeholder = label;
			this.search.inputElement.setAttribute('aria-label', label);
			this.searchAction.label = label;
			this.searchAction.tooltip = label;
			this.filter.label = localize('customize.filter', 'Filter and sort resources');
			this.filter.tooltip = localize('customize.filterTooltip', 'Filter');
			this.add.label = localize('customize.add', 'Add');
			this.toolbar.setAriaLabel(localize('customize.actions', 'Customization actions'));
		}));
	}

	get query(): string { return this.search.value; }
	get sourceId(): string | undefined { return this.source; }
	get verification(): boolean | undefined { return this.verified; }
	get sort() { return this.discover ? this.order : 'installed' as const; }

	focus(): void {
		this.toolbar.focus(0);
	}

	focusAdd(): void {
		this.toolbar.focus(this.toolbar.getItemsLength() - 1);
	}

	get filters() {
		return { source: this.source, verified: this.verified, order: this.order };
	}

	reset(query: string, filters?: CustomizeToolbar['filters']): void {
		this.source = this.showSources && this.marketplace.sources.some(s => s.id === filters?.source) ? filters?.source : undefined;
		if (filters) {
			this.verified = filters.verified;
			this.order = filters.order;
		}
		this.filter.checked = !!this.source || this.verified !== undefined;
		this.search.inputElement.value = query;
		this.search.setExpanded(!!query);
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
		const add: IAction[] = [];
		const create: IAction[] = [];
		for (const action of this.options.getAddActions()) {
			const group = action.group === 'create' ? create : add;
			group.push({
				id: action.id, label: action.label, tooltip: '', icon: action.icon, enabled: action.enabled ?? true,
				run: () => this.options.run(async () => action.run()),
			});
		}
		return Separator.join(add, create);
	}
}
