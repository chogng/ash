import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { CountBadge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { raceCancellationError, RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { derived, observableValue } from '../../../../base/common/observable.js';
import type { IAction } from '../../../../base/common/actions.js';
import { localize } from '../../../../nls.js';
import {
	AccessibleContentProvider,
	AccessibleViewProviderId,
	AccessibleViewType,
	AccessibilityVerbositySettingId,
	IAccessibleViewService,
} from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import {
	ICustomizationMarketplaceService,
	type ICustomizationMarketplaceCursor,
} from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { ExtensionEditor } from '../../../../workbench/contrib/extensions/browser/extensionEditor.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IWorkbenchLayoutService } from '../../../../workbench/services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { ToolbarSearchActionViewItem } from '../../../browser/ui/toolbarSearchActionViewItem.js';
import { appendResourceIcon, renderCustomizeCard, type CustomizeCard, type CustomizeDetailInput } from './customizeItems.js';
import {
	customizeSectionRegistry,
	type CustomizeCatalog,
	type CustomizeSection,
	type CustomizeSectionContribution,
} from './customizeSectionRegistry.js';
import './customizeEditor.css';

type Collection = 'yours' | 'discover';
type CatalogLocation = { readonly section: CustomizeSectionContribution; readonly collection: Collection; };
type InstalledSelection = { readonly category: string; readonly id: string; };
export const CUSTOMIZE_NAVIGATION_CONTAINER = 'sessions.customize.navigation';
export const CUSTOMIZE_NAVIGATION_VIEW = CUSTOMIZE_NAVIGATION_CONTAINER + '.view';
interface CatalogMenuAction extends IAction {
	readonly getActions: () => readonly IAction[];
}

/** A Sessions catalog projection. The existing domain services and detail editors own all mutations. */
export class CustomizeEditorPane extends EditorPane {
	public readonly id = 'sessions.editor.customize';
	public readonly showEditorTab = false;
	private root!: HTMLElement;
	private catalog!: HTMLElement;
	private catalogHeader!: HTMLElement;
	private details!: HTMLElement;
	private detailHost!: HTMLElement;
	private back!: Button;
	private detailEditor: ExtensionEditor | undefined;
	private catalogScrollTop = 0;
	private returnFocus:
		{ readonly element: HTMLElement; readonly resourceId?: string; readonly action: boolean; } | (() => boolean) | undefined;
	private readonly detailResources = this._register(new DisposableStore());
	private panel!: HTMLElement;
	private grid!: HTMLElement;
	private message!: HTMLElement;
	private heading!: HTMLElement;
	private count!: CountBadge;
	private countContainer!: HTMLElement;
	private hero!: HTMLElement;
	private heroTitle!: HTMLElement;
	private heroDescription!: HTMLElement;
	private search!: HTMLInputElement;
	private searchAction!: IAction;
	private searchActionViewItem!: ToolbarSearchActionViewItem;
	private tabs!: TabList<CustomizeSectionContribution>;
	private collectionControl!: SegmentedControl<Collection>;
	private toolbar!: ActionBar;
	private toolbarActions: readonly CatalogMenuAction[] = [];
	private more!: Button;
	private retry!: Button;
	private readonly sections = customizeSectionRegistry.all;
	private readonly sidebarSections = [...this.sections].sort((a, b) => a.sidebarOrder - b.sidebarOrder);
	private readonly sectionInstances = this._register(new DisposableMap<string, CustomizeSection>());
	private readonly location = observableValue<CatalogLocation>(this, { section: this.sections[0]!, collection: 'yours' });
	private get section(): CustomizeSectionContribution { return this.location.get().section; }
	private get collection(): Collection { return this.location.get().collection; }
	private get installedCategory(): string | undefined {
		return this.collection === 'yours' && this.section.showInstalledInSidebar ? this.section.id : undefined;
	}
	private readonly installedSelection = observableValue<InstalledSelection | undefined>(this, undefined);
	private readonly installedCatalogs = observableValue<ReadonlyMap<string, CustomizeCatalog>>(this, new Map());
	private readonly installedReads = new Map<string, { readonly sessionId: string | undefined; readonly result: Promise<CustomizeCatalog>; }>();
	public readonly navigation = derived(reader => {
		const { section, collection } = this.location.read(reader);
		return {
			current: collection === 'discover' ? 'discover' : section.id,
			selected: this.installedSelection.read(reader),
		};
	});
	public readonly navigationGroups = derived(reader => {
		const catalogs = this.installedCatalogs.read(reader);
		return this.sidebarSections.map(section => ({
			id: section.id,
			label: section.installedLabel ?? section.label,
			icon: section.icon,
			cards: section.showInstalledInSidebar ? (catalogs.get(section.id)?.cards ?? []) : undefined,
		}));
	});
	private sourceId: string | undefined;
	private descending = false;
	private cards: readonly CustomizeCard[] = [];
	private note = '';
	private loadedQuery: string | undefined;
	private cursor: ICustomizationMarketplaceCursor | undefined;
	private request: CancellationTokenSource | undefined;
	private shown = false;
	private opening = false;
	private readonly cardResources = this._register(new DisposableStore());
	private readonly refresh = this._register(new RunOnceScheduler(() => { void this.load(); }, 200));
	private readonly installedRefresh = this._register(new RunOnceScheduler(() => this.refreshInstalled(), 200));

	constructor(
		private readonly installedVersionsSectionId: string,
		@ICustomizationMarketplaceService private readonly marketplace: ICustomizationMarketplaceService,
		@IChatSessionNavigationService private readonly sessions: IChatSessionNavigationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IHoverService private readonly hover: IHoverService,
		@IAccessibleViewService private readonly accessible: IAccessibleViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IViewsService private readonly views: IViewsService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super('sessions.editor.customize', theme, storage);
		this._register(marketplace.onDidChangeSources(() => {
			if (this.shown) {
				this.refresh.schedule();
			}
		}));
		this._register(this.layoutService.onDidChangePartVisibility(({ partId }) => {
			if (partId === 'sidebar') this.updateNavigationControls();
		}));
		this._register(this.views.onDidChangeViewVisibility(({ id }) => {
			if (id === CUSTOMIZE_NAVIGATION_VIEW) this.updateNavigationControls();
		}));
		this._register(
			toDisposable(() => {
				this.request?.dispose(true);
				this.root?.remove();
			}),
		);
	}

	public override create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		this.root = h(document, 'section', { className: 'ash-customize' });
		parent.append(this.root);
		super.create(this.root);
		const hint = this.accessible.getOpenAriaHint(AccessibilityVerbositySettingId.Customize);
		this.root.setAttribute('aria-label', `${localize('customize.title', 'Customize')}${hint ? ` ${hint}` : ''}`);
		this._register(this.contexts.createScoped(this.root)).createKey('sessionsCustomizeFocused', true);
		this.catalog = h(document, 'div', { className: 'ash-customize-catalog' });
		this.root.append(this.catalog);
		this.catalogHeader = h(document, 'header', { className: 'ash-customize-header' });
		this.catalogHeader.append(h(document, 'h1', {}, localize('customize.title', 'Customize')));
		this.catalog.append(this.catalogHeader);
		const toolbar = h(document, 'div', { className: 'ash-customize-toolbar' });
		this.catalogHeader.append(toolbar);
		this.tabs = this._register(
			new TabList(toolbar, {
				ariaLabel: localize('customize.categories', 'Customization categories'),
				presentation: 'navigation',
				onActivate: section => {
					if (section === this.section) {
						return;
					}
					this.location.set({ section, collection: this.collection }, undefined);
					this.sourceId = undefined;
					this.search.value = '';
					this.updateControls();
					void this.load();
				},
			}),
		);
		this.collectionControl = this._register(
			new SegmentedControl(toolbar, {
				ariaLabel: localize('customize.collection', 'Resource collection'),
				items: [
					{ id: 'yours', label: localize('customize.yours', 'Yours') },
					{ id: 'discover', label: localize('customize.discover', 'Discover') },
				],
				selectedId: this.collection,
				onActivate: collection => this.selectCollection(collection),
			}),
		);
		const tools = h(document, 'div', { className: 'ash-customize-tools' });
		toolbar.append(tools);
		const searchLabel = localize('customize.search', 'Search');
		this.search = h(document, 'input', {
			className: 'ash-customize-search',
			properties: { type: 'search', placeholder: searchLabel },
			attributes: { 'aria-label': searchLabel },
		});
		const updateSearch = () => {
			if (this.collection === 'discover') {
				this.request?.dispose(true);
				this.cursor = undefined;
				this.more.element.hidden = true;
				this.refresh.schedule();
			} else this.renderCards();
		};
		this._register(addDisposableListener(this.search, 'input', updateSearch));
		this._register(
			addDisposableListener(this.search, 'keydown', event => {
				if (event.key === 'ArrowDown' && !event.isComposing) {
					event.preventDefault();
					this.grid.querySelector<HTMLButtonElement>('button')?.focus();
				}
			}),
		);
		this.searchAction = {
			id: 'searchResources',
			label: searchLabel,
			tooltip: searchLabel,
			icon: Lxicon.search,
			enabled: true,
			run: () => {
				this.searchActionViewItem.setExpanded(true);
				this.search.focus();
			},
		};
		this.toolbarActions = [
			{
				id: 'filterSources',
				label: localize('customize.filter', 'Filter sources'),
				icon: Lxicon.listFilter,
				getActions: () => [
					this.menuAction(
						'all',
						localize('customize.allSources', 'All sources'),
						() => this.setSource(undefined),
						!this.sourceId,
					),
					...this.marketplace.sources.map(source =>
						this.menuAction(
							source.id,
							source.displayName,
							() => this.setSource(source.id),
							this.sourceId === source.id,
						),
					),
				],
			},
			{
				id: 'sortResources',
				label: localize('customize.sort', 'Sort resources'),
				icon: Lxicon.sort,
				getActions: () => [
					this.menuAction(
						'ascending',
						localize('customize.ascending', 'Name: A to Z'),
						() => {
							this.descending = false;
							this.renderCards();
						},
						!this.descending,
					),
					this.menuAction(
						'descending',
						localize('customize.descending', 'Name: Z to A'),
						() => {
							this.descending = true;
							this.renderCards();
						},
						this.descending,
					),
				],
			},
			{
				id: 'addResource',
				label: localize('customize.add', 'Add'),
				icon: Lxicon.add,
				getActions: () => this.addActions(),
			},
		].map(action => ({ ...action, tooltip: action.label, enabled: true, run: () => undefined }));
		this.toolbar = this._register(
			new ActionBar(tools, {
				ariaLabel: localize('customize.actions', 'Customization actions'),
				actionViewItemOptions: { buttonStyles: defaultButtonStyles },
				actionViewItemProvider: (action, options) => {
					if (action === this.searchAction) {
						this.searchActionViewItem = new ToolbarSearchActionViewItem(
							action,
							options,
							this.search,
							() => {
								this.search.value = '';
								this.searchActionViewItem.setExpanded(false);
								this.searchActionViewItem.focus();
								updateSearch();
							},
							localize('customize.closeSearch', 'Close search'),
						);
						return this.searchActionViewItem;
					}
					const menuAction = this.toolbarActions.find(item => item.id === action.id);
					if (!menuAction) return undefined;
					const provider =
						action.id === 'addResource'
							? {
								showContextMenu: (
									delegate: Parameters<IContextMenuService['showContextMenu']>[0],
								) =>
									this.menus.showContextMenu({
										...delegate,
										anchorAlignment: AnchorAlignment.Right,
										gap: 8,
										getMenuClassName: () => 'ash-customize-add-menu',
									}),
							}
							: this.menus;
					return new DropdownMenuActionViewItem(action, menuAction.getActions, provider, {
						...options,
						buttonPresentation: action.id === 'addResource' ? 'primary' : 'quiet',
					});
				},
			}),
		);
		this.toolbar.domNode.classList.add('ash-customize-actions');
		this.panel = h(document, 'div', {
			className: 'ash-customize-panel',
			attributes: { id: 'ash-customize-panel', role: 'tabpanel' },
		});
		this.catalog.append(this.panel);
		this.hero = h(document, 'div', { className: 'ash-customize-hero' });
		this.heroTitle = h(document, 'h2');
		this.heroDescription = h(document, 'p');
		this.hero.append(this.heroTitle, this.heroDescription);
		this.panel.append(this.hero);
		const header = h(document, 'div', { className: 'ash-customize-results-heading' });
		const title = h(document, 'h2');
		this.heading = h(document, 'span', { attributes: { id: 'ash-customize-results-title' } });
		title.append(this.heading);
		this.countContainer = h(document, 'span', { className: 'ash-customize-count' });
		title.append(this.countContainer);
		this.count = this._register(new CountBadge(this.countContainer, {
			titleFormat: localize('customize.count', '{0} resources'),
		}));
		this.countContainer.hidden = true;
		header.append(title);
		const refresh = this._register(
			new Button(header, {
				...defaultButtonStyles,
				label: localize('customize.refresh', 'Refresh'),
				icon: Lxicon.refresh,
				iconOnly: true,
				onClick: () => {
					void this.load();
					this.refreshInstalled();
				},
			}),
		);
		refresh.setTitle(refresh.label);
		this.message = h(document, 'p', {
			className: 'ash-customize-message',
			attributes: { role: 'status', 'aria-live': 'polite' },
		});
		this.retry = this._register(
			new Button(this.panel, {
				...defaultButtonStyles,
				label: localize('customize.retry', 'Retry'),
				onClick: () => {
					void this.load();
				},
			}),
		);
		this.retry.element.hidden = true;
		this.grid = h(document, 'div', { className: 'ash-customize-grid' });
		this.panel.append(header, this.message, this.retry.element, this.grid);
		this.more = this._register(
			new Button(this.panel, {
				...defaultButtonStyles,
				label: localize('customize.more', 'Load more'),
				onClick: () => {
					void this.load(true);
				},
			}),
		);
		this.more.element.hidden = true;
		this._register(addDisposableListener(this.grid, 'keydown', event => this.navigateCards(event)));
		this.details = h(document, 'div', { className: 'ash-customize-details' });
		this.details.hidden = true;
		const navigation = h(document, 'div', { className: 'ash-customize-detail-navigation' });
		this.back = this._register(
			new Button(navigation, {
				...defaultButtonStyles,
				label: this.section.label,
				icon: Lxicon.arrowLeft,
				onClick: () => this.showCatalog(),
			}),
		);
		this.detailHost = h(document, 'div', { className: 'ash-customize-detail-host' });
		this.details.append(navigation, this.detailHost);
		this.root.append(this.details);
		this.registerAccessibility();
		this.updateControls();
	}

	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
	}

	public openCatalog(category: string, collection: Collection, query = '', focus = true): void {
		const section = customizeSectionRegistry.get(category);
		if (!section) {
			return;
		}
		this.showCatalog(false);
		this.location.set({ section, collection }, undefined);
		this.sourceId = undefined;
		this.search.value = query;
		this.updateControls();
		this.searchActionViewItem.setExpanded(!!query);
		void this.load();
		if (focus) this.focus();
	}

	public openSidebarCatalog(target: string): void {
		if (target === 'discover') {
			this.openCatalog(this.section.id, 'discover', '', false);
		} else if (this.section.id !== target || this.collection !== 'yours' || this.detailEditor) {
			this.openCatalog(target, 'yours', '', false);
		}
	}

	public openSidebarResource(category: string, id: string, restoreFocus: () => boolean): void {
		const card = this.installedCatalogs.get().get(category)?.cards.find(candidate => candidate.id === id);
		if (!card || !this.shown) {
			return;
		}
		if (this.installedCategory !== category) {
			this.openSidebarCatalog(category);
		}
		this.returnFocus = restoreFocus;
		void this.showCardDetails(card).catch(error => {
			if (!this.isDisposed && this.shown && !isCancellationError(error)) this.setMessage(String(error));
		});
	}

	public override clearInput(): void {
		this.request?.dispose(true);
		this.refresh.cancel();
		this.installedRefresh.cancel();
		this.showCatalog(false);
	}
	public override focus(): void {
		if (this.detailEditor) this.back.focus();
		else this.searchActionViewItem.focus();
	}
	public override layout(dimension: IDimension): void {
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		this.root.classList.toggle('narrow', dimension.width < 760);
	}
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.shown = visible;
		this.detailEditor?.setVisible(visible);
		if (visible) {
			void this.load();
			this.refreshInstalled();
		}
		else {
			this.refresh.cancel();
			this.installedRefresh.cancel();
			this.request?.dispose(true);
		}
	}

	private selectCollection(collection: Collection): void {
		if (collection === this.collection) return;
		this.location.set({ section: this.section, collection }, undefined);
		this.updateControls();
		void this.load();
	}

	private updateControls(): void {
		const section = this.section;
		this.tabs.setTabs(
			this.sections.map(item => ({
				id: item.id,
				label: item.label,
				value: item,
				tabId: `ash-customize-${item.id}`,
				panelId: this.panel.id,
			})),
			section.id,
		);
		this.collectionControl.setSelection(this.collection);
		this.updateNavigationControls();
		this.toolbar.setActions([
			this.searchAction,
			...this.toolbarActions.filter(
				action =>
					action.id !== 'filterSources' || (this.collection === 'discover' && section.supportsSourceFilter),
			),
		]);
		this.toolbar.domNode
			.querySelector('[data-action-id="filterSources"] button')
			?.setAttribute('aria-pressed', String(!!this.sourceId));
		this.hero.hidden = this.collection !== 'discover';
		this.heroTitle.textContent = section.title;
		this.heroDescription.textContent = section.description;
		const label = section.label.toLocaleLowerCase();
		this.heading.textContent = this.collection === 'discover'
			? localize('customize.discoverResources', 'Discover {0}', label)
			: section.installedLabel ?? localize('customize.yourResources', 'Your {0}', label);
	}

	private updateNavigationControls(): void {
		if (!this.panel) return;
		const sidebar = this.layoutService.isPartVisible('sidebar') && this.views.isViewVisible(CUSTOMIZE_NAVIGATION_VIEW);
		const showTabs = !sidebar || this.collection === 'discover';
		this.catalogHeader.classList.toggle('compact', !showTabs);
		this.tabs.element.hidden = !showTabs;
		this.collectionControl.domNode.hidden = sidebar;
		this.panel.setAttribute('role', showTabs ? 'tabpanel' : 'region');
		this.panel.setAttribute('aria-labelledby', showTabs ? `ash-customize-${this.section.id}` : this.heading.id);
	}

	private async load(append = false): Promise<void> {
		if (!this.shown || !this.grid) return;
		this.refresh.cancel();
		this.request?.dispose(true);
		const request = (this.request = new CancellationTokenSource());
		const sessionId = this.sessions.getActiveConversation()?.sessionId;
		const cursor = append ? this.cursor : undefined;
		const queryKey = JSON.stringify([
			this.section.id,
			this.collection,
			this.sourceId,
			this.collection === 'discover' ? this.search.value : '',
			sessionId,
		]);
		if (!append && queryKey !== this.loadedQuery) {
			this.cards = [];
			this.note = '';
			this.cursor = undefined;
			this.loadedQuery = queryKey;
			this.renderCards();
			this.countContainer.hidden = true;
		}
		this.panel.setAttribute('aria-busy', 'true');
		this.more.enabled = false;
		this.retry.element.hidden = true;
		this.setMessage(localize('customize.loading', 'Loading resources…'), !this.cards.length);
		try {
			const result = this.collection === 'discover'
				? await this.getSection(this.section).readDiscover({
					query: this.search.value.trim(), sourceId: this.sourceId, cursor, token: request.token,
				})
				: await this.readInstalled(this.section, sessionId);
			if (request.token.isCancellationRequested || !this.shown) return;
			if (sessionId !== this.sessions.getActiveConversation()?.sessionId) {
				this.refresh.schedule();
				return;
			}
			const unique = new Map(
				(append ? [...this.cards, ...result.cards] : result.cards).map(card => [card.id, card]),
			);
			this.cards = [...unique.values()];
			this.note = result.note ?? '';
			this.cursor = result.cursor;
			this.renderCards();
		} catch (error) {
			if (request.token.isCancellationRequested || !this.shown || isCancellationError(error)) return;
			this.cursor = undefined;
			this.more.element.hidden = true;
			this.setMessage(localize('customize.loadFailed', 'Could not load resources: {0}', String(error)));
			this.retry.element.hidden = false;
		} finally {
			if (this.request === request && !request.token.isCancellationRequested) {
				this.panel.setAttribute('aria-busy', 'false');
				this.more.enabled = true;
			}
		}
	}

	private getSection(section: CustomizeSectionContribution): CustomizeSection {
		const existing = this.sectionInstances.get(section.id);
		if (existing) {
			return existing;
		}
		const isVisible = () => this.shown && !this.isDisposed && this.section === section;
		const instance = section.create(this.instantiationService, {
			document: this.root.ownerDocument,
			isVisible,
			browse: {
				id: 'discover', label: localize('customize.browse', 'Browse catalog'), icon: Lxicon.telescope,
				run: () => this.selectCollection('discover'),
			},
			refresh: () => {
				this.installedReads.delete(section.id);
				if (this.shown) {
					this.refresh.schedule();
					if (section.showInstalledInSidebar) {
						this.installedRefresh.schedule();
					}
				}
			},
			showInstalled: () => {
				if (isVisible()) {
					this.openCatalog(section.id, 'yours', '', false);
				}
			},
			openInput: input => this.openInput(input),
		});
		return this.sectionInstances.set(section.id, instance);
	}

	private refreshInstalled(): void {
		if (!this.shown) return;
		this.installedRefresh.cancel();
		const sessionId = this.sessions.getActiveConversation()?.sessionId;
		for (const section of this.sections) {
			if (!section.showInstalledInSidebar) {
				continue;
			}
			void this.readInstalled(section, sessionId).catch(() => {
				// The corresponding catalog reports its read failure and offers Retry.
			});
		}
	}

	/** The sidebar and the installed results use the same pending read and catalog. */
	private readInstalled(section: CustomizeSectionContribution, sessionId: string | undefined): Promise<CustomizeCatalog> {
		const instance = this.getSection(section);
		const scope = section.sessionScoped ? sessionId : undefined;
		if (!section.showInstalledInSidebar) {
			return instance.readInstalled(scope);
		}
		const pending = this.installedReads.get(section.id);
		if (pending && pending.sessionId === scope) {
			return pending.result;
		}
		const result = instance.readInstalled(scope).then(catalog => {
			if (!this.isDisposed && this.installedReads.get(section.id)?.result === result
				&& (!section.sessionScoped || scope === this.sessions.getActiveConversation()?.sessionId)) {
				this.installedCatalogs.set(new Map(this.installedCatalogs.get()).set(section.id, catalog), undefined);
			}
			return catalog;
		}).finally(() => {
			if (this.installedReads.get(section.id)?.result === result) {
				this.installedReads.delete(section.id);
			}
		});
		this.installedReads.set(section.id, { sessionId: scope, result });
		return result;
	}

	private renderCards(): void {
		const active = this.root.ownerDocument.activeElement as HTMLElement | null;
		const focusedId = this.grid.contains(active)
			? active?.closest<HTMLElement>('[data-resource-id]')?.dataset.resourceId
			: undefined;
		this.cardResources.clear();
		this.grid.replaceChildren();
		const query = this.search.value.trim().toLocaleLowerCase();
		const renderItem = this.collection === 'yours' ? this.section.renderInstalled : renderCustomizeCard;
		const cards = this.cards
			.filter(
				card =>
					this.collection === 'discover' ||
					`${card.name} ${card.description} ${card.metadata ?? ''}`.toLocaleLowerCase().includes(query),
			)
			.sort((left, right) => left.name.localeCompare(right.name) * (this.descending ? -1 : 1));
		for (const card of cards) {
			const article = h(this.grid.ownerDocument, 'article');
			article.dataset.resourceId = card.id;
			this.grid.append(article);
			renderItem(article, card, {
				icon: card.icon ?? this.section.icon,
				resources: this.cardResources,
				hover: (element, content) => {
					this.cardResources.add(this.hover.setupDelayedHover(element, () => ({
						content: typeof content === 'string' ? content : content(),
					})));
				},
				open: () => { void this.run(() => this.showCardDetails(card)); },
				runAction: button => { void this.run(() => this.runCardAction(card, button)); },
			});
		}
		this.count.setCount(cards.length);
		this.countContainer.hidden = false;
		const message = [
			this.note,
			cards.length
				? ''
				: query
					? localize('customize.noMatches', 'No matching resources. Try another search.')
					: this.collection === 'yours'
						? localize('customize.empty', 'Nothing here yet. Discover resources or use Add to get started.')
						: localize('customize.noResults', 'No resources are available from these sources.'),
		]
			.filter(Boolean)
			.join('\n');
		this.setMessage(message || localize('customize.count', '{0} resources', cards.length), !!message);
		this.more.element.hidden = !this.cursor;
		if (focusedId) {
			const row = [...this.grid.children].find(row => (row as HTMLElement).dataset.resourceId === focusedId);
			if (row) row.querySelector<HTMLButtonElement>('button')?.focus();
			else this.search.focus();
		}
	}

	private setMessage(text: string, visible = true): void {
		this.message.textContent = text;
		this.message.hidden = !text;
		// Counts and refresh announcements must not insert a row above the cards.
		this.message.classList.toggle('status-only', !visible);
	}

	private navigateCards(event: KeyboardEvent): void {
		const button = event.target as HTMLElement;
		const selector = '.ash-customize-card-name, .ash-customize-row';
		if (!button.matches(selector)) return;
		const buttons = [...this.grid.querySelectorAll<HTMLButtonElement>(selector)];
		const index = buttons.indexOf(button as HTMLButtonElement);
		const columns = this.root.classList.contains('narrow') ? 1 : 2;
		const next =
			event.key === 'ArrowDown'
				? index + columns
				: event.key === 'ArrowUp'
					? index - columns
					: event.key === 'ArrowRight'
						? index + 1
						: event.key === 'ArrowLeft'
							? index - 1
							: event.key === 'Home'
								? 0
								: event.key === 'End'
									? buttons.length - 1
									: undefined;
		if (next === undefined) return;
		event.preventDefault();
		buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus();
	}

	private async openInput(input: CustomizeDetailInput, icon?: Icon): Promise<void> {
		if (!this.shown || this.isDisposed) {
			input.dispose();
			return;
		}
		if (!this.detailEditor) {
			this.catalogScrollTop = this.catalog.scrollTop;
		}
		this.detailResources.clear();
		const request = new AbortController();
		const pane = this.instantiationService.createInstance(ExtensionEditor, {
			presentation: 'page',
			renderCapabilityIcon: icon ? (container: HTMLElement) => appendResourceIcon(container, icon) : undefined,
			openDetails: (next: CustomizeDetailInput) => this.openInput(next),
			openInstalledVersions: (query: string) => this.openCatalog(this.installedVersionsSectionId, 'yours', query),
			accessibilityHelp: localize(
				'customize.detailHelp',
				'Use the Back button above the details to return to your resource list. Your category, search, sorting and scroll position are preserved, and focus returns to the control that opened the details.',
			),
		});
		// The embedded pane borrows services; this navigation owns its request, input and lifetime.
		this.detailResources.add(
			toDisposable(() => {
				request.abort();
				pane.clearInput();
				pane.setVisible(false);
			}),
		);
		this.detailResources.add(input);
		this.detailResources.add(pane);
		this.detailEditor = pane;
		this.catalog.hidden = true;
		this.details.hidden = false;
		this.back.label = this.section.label;
		this.back.element.setAttribute(
			'aria-label',
			localize('customize.backToCollection', 'Back to {0}', this.back.label),
		);
		pane.create(this.detailHost);
		pane.setVisible(true);
		this.back.focus();
		try {
			await raceCancellationError(pane.setInput(input, request.signal), request.signal);
		} catch (error) {
			if (request.signal.aborted || this.isDisposed || this.detailEditor !== pane) return;
			this.showCatalog(this.shown);
			this.message.hidden = false;
			this.message.textContent = localize('customize.loadFailed', 'Could not load resources: {0}', String(error));
		}
	}

	private showCatalog(restoreFocus = true): void {
		if (!this.detailEditor) return;
		this.detailResources.clear();
		this.detailEditor = undefined;
		this.installedSelection.set(undefined, undefined);
		this.details.hidden = true;
		this.catalog.hidden = false;
		const previous = this.returnFocus;
		this.returnFocus = undefined;
		if (restoreFocus && !(typeof previous === 'function' && previous())) {
			const trigger = typeof previous === 'function' ? undefined : previous;
			const row = [...this.grid.children].find(
				row => (row as HTMLElement).dataset.resourceId === trigger?.resourceId,
			);
			const target = trigger?.element.isConnected
				? trigger.element
				: row?.querySelector<HTMLButtonElement>(
					trigger?.action ? '.ash-customize-card-open' : 'button',
				);
			if (target?.getClientRects().length) target.focus({ preventScroll: true });
			else this.searchActionViewItem.focus();
		}
		this.catalog.scrollTop = this.catalogScrollTop;
	}

	private async runCardAction(card: CustomizeCard, button: Button): Promise<void> {
		const document = button.element.ownerDocument;
		const restoreFocus = document.activeElement === button.element;
		button.enabled = false;
		try {
			if (!card.install) {
				await this.showCardDetails(card);
			} else if (await card.install() && this.shown && !this.isDisposed) {
				this.refreshInstalled();
				await this.load();
			}
		} finally {
			if (button.element.isConnected) {
				button.enabled = true;
			}
			// The review dialog cannot restore focus to the disabled install button.
			if (restoreFocus && this.shown && document.activeElement === document.body) {
				const row = [...this.grid.children].find(row => (row as HTMLElement).dataset.resourceId === card.id);
				row?.querySelector<HTMLButtonElement>('.ash-customize-card-open')?.focus();
			}
		}
	}

	private async showCardDetails(card: CustomizeCard): Promise<void> {
		const location = this.location.get();
		const input = await card.getInput();
		if (this.location.get() !== location || !this.shown || this.isDisposed) {
			input.dispose();
			return;
		}
		const category = this.installedCategory;
		if (category) {
			this.installedSelection.set({ category, id: card.id }, undefined);
		}
		await this.openInput(input, category ? card.icon ?? this.section.icon : undefined);
	}

	private async run(action: () => Promise<unknown>): Promise<void> {
		if (this.opening) return;
		this.opening = true;
		const focused = this.root.ownerDocument.activeElement;
		if (!this.detailEditor && focused instanceof HTMLElement && this.catalog.contains(focused)) {
			this.returnFocus = {
				element: focused,
				resourceId: focused.closest<HTMLElement>('[data-resource-id]')?.dataset.resourceId,
				action: focused.classList.contains('ash-customize-card-open'),
			};
		}
		try {
			await action();
		} catch (error) {
			if (!this.isDisposed && this.shown && !isCancellationError(error)) this.setMessage(String(error));
		} finally {
			this.opening = false;
		}
	}

	private setSource(sourceId: string | undefined): void {
		this.sourceId = sourceId;
		this.updateControls();
		void this.load();
	}
	private menuAction(id: string, label: string, action: () => void | Promise<void>, checked?: boolean): IAction {
		return {
			id,
			label,
			tooltip: '',
			enabled: true,
			checked,
			run: async () => {
				await this.run(async () => action());
			},
		};
	}
	private addActions(): readonly IAction[] {
		return this.getSection(this.section).getAddActions().map(action => ({
			...this.menuAction(action.id, action.label, () => action.run()),
			icon: action.icon,
			enabled: action.enabled ?? true,
		}));
	}

	private registerAccessibility(): void {
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View])
			this._register(
				AccessibleViewRegistry.register({
					type,
					priority: 100,
					name: `sessionsCustomize-${type}`,
					when: ContextKeyExpr.has('sessionsCustomizeFocused'),
					getProvider: () => {
						const focused = this.root.ownerDocument.activeElement as HTMLElement | null;
						if (
							!this.shown ||
							!focused ||
							!this.root.contains(focused) ||
							this.detailHost.contains(focused)
						)
							return undefined;
						return new AccessibleContentProvider(
							AccessibleViewProviderId.Customize,
							{ type },
							() =>
								type === AccessibleViewType.View
									? this.detailEditor
										? this.details.innerText
										: this.panel.innerText
									: localize(
										'customize.help',
										'Choose Discover, an installed resource or Connections in the Customize sidebar. In Discover, use Left and Right Arrow on the category tabs, then Enter to select. When the sidebar is hidden, use the category tabs and switch between Yours and Discover here. Use Tab to reach the actions toolbar and resource results. Activate Search to expand its input; Escape or Close search clears and collapses it, returning focus to Search. Empty search also collapses when focus leaves. In the toolbar, Left and Right Arrow move between Search, source filtering, sorting and Add; Up or Down Arrow opens the focused menu. Down Arrow in search moves to the first result. Arrow keys, Home and End move between results; Enter opens resource details within Customize for installation, authorization and enablement. Use the Back button above the details to return to the same category, search, sorting and scroll position, with focus restored to the control that opened the details. In Skills, Add offers Upload skill (a SKILL.md file or skill folder), Create a skill, and Create with Ash. Upload and Create save a personal skill; Create opens its instructions in the editor. Create with Ash starts a new chat draft using the skill creator without sending it. In Connectors, open Add and choose Add connection to set up a service account or MCP server. In Plugins, Add offers catalog browsing and installation. Load more continues catalog results. Refresh reloads current state, and Retry repeats a failed read. Escape closes menus and restores focus. Global navigation remains available while this page is open.',
									),
							() => {
								if (
									focused.isConnected &&
									!focused.closest<HTMLElement>('.ash-toolbar-search-field')?.inert
								)
									focused.focus();
								else this.focus();
							},
							AccessibilityVerbositySettingId.Customize,
						);
					},
				}),
			);
	}
}
