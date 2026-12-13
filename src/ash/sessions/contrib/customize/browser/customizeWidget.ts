import type { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { raceCancellationError, RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { derived, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import {
	AccessibleContentProvider,
	AccessibleViewProviderId,
	AccessibleViewType,
	AccessibilityVerbositySettingId,
	IAccessibleViewService,
} from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ExtensionUiTarget, IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { changeExtensionPackage } from '../../../../workbench/contrib/extensions/browser/extensionPackageActions.js';
import { CustomizationListWidget } from '../../../../workbench/contrib/extensions/browser/customizationListWidget.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IWorkbenchLayoutService } from '../../../../workbench/services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import type { CustomizeItem, CustomizeInstallTarget } from './customizeItems.js';
import { ExtensionDetailWidget } from '../../../../workbench/contrib/extensions/browser/extensionDetailWidget.js';
import './customizeDetailWidget.css';
import { CustomizeDiscoveryCache } from './customizeDiscoveryCache.js';
import { CustomizeItemsModel } from './customizeItemsModel.js';
import {
	customizeSectionRegistry,
	type CustomizeSection,
	type CustomizeSectionContribution,
} from './customizeSectionRegistry.js';
import { CustomizeToolbar } from './customizeToolbar.js';
import './customizeEditor.css';

type Collection = 'yours' | 'discover';
type CatalogLocation = { readonly section: CustomizeSectionContribution; readonly collection: Collection; };
type InstalledSelection = { readonly category: string; readonly id: string; };
export const CUSTOMIZE_NAVIGATION_CONTAINER = 'sessions.customize.navigation';
export const CUSTOMIZE_NAVIGATION_VIEW = CUSTOMIZE_NAVIGATION_CONTAINER + '.view';
/** Renders the registered catalog sections and owns the navigation between catalog and details. */
export class CustomizeWidget extends Disposable {
	private root!: HTMLElement;
	private catalog!: HTMLElement;
	private catalogHeader!: HTMLElement;
	private details!: HTMLElement;
	private detailHost!: HTMLElement;
	private back!: Button;
	private detailWidget: ExtensionDetailWidget | undefined;
	private catalogScrollTop = 0;
	private returnFocus:
		{ readonly element: HTMLElement; readonly resourceId?: string; } | (() => boolean) | undefined;
	private readonly detailResources = this._register(new DisposableStore());
	private panel!: HTMLElement;
	private list!: CustomizationListWidget;
	private message!: HTMLElement;
	private heading!: HTMLElement;
	private hero!: HTMLElement;
	private heroTitle!: HTMLElement;
	private heroDescription!: HTMLElement;
	private toolbar!: CustomizeToolbar;
	private tabs!: TabList<CustomizeSectionContribution>;
	private collectionControl!: SegmentedControl<Collection>;
	private more!: Button;
	private retry!: Button;
	private readonly sections = customizeSectionRegistry.all;
	private readonly sidebarSections = [...this.sections].sort((a, b) => a.sidebarOrder - b.sidebarOrder);
	private readonly sectionInstances = this._register(new DisposableMap<string, CustomizeSection>());
	private readonly location = observableValue<CatalogLocation>(this, { section: this.sections[0]!, collection: 'discover' });
	private get section(): CustomizeSectionContribution { return this.location.get().section; }
	private get collection(): Collection { return this.location.get().collection; }
	private get installedCategory(): string | undefined {
		return this.collection === 'yours' && this.section.showInstalledInSidebar ? this.section.id : undefined;
	}
	private readonly installedSelection = observableValue<InstalledSelection | undefined>(this, undefined);
	private readonly discovery: CustomizeDiscoveryCache;
	private readonly model = this._register(new CustomizeItemsModel(
		section => this.getSection(section),
		() => this.sessions.getActiveConversation()?.sessionId,
	));
	public readonly navigation = derived(reader => {
		const { section, collection } = this.location.read(reader);
		return {
			current: collection === 'discover' ? 'discover' : section.id,
			selected: this.installedSelection.read(reader),
		};
	});
	public readonly navigationGroups = derived(reader => {
		const catalogs = this.model.installedCatalogs.read(reader);
		return this.sidebarSections.map(section => ({
			id: section.id,
			label: section.installedLabel ?? section.label,
			icon: section.icon,
			items: section.showInstalledInSidebar ? (catalogs.get(section.id)?.items ?? []) : undefined,
		}));
	});
	private request: CancellationTokenSource | undefined;
	private shown = false;
	private opening = false;
	private readonly refresh = this._register(new RunOnceScheduler(() => { void this.load(); }, 200));
	private readonly installedRefresh = this._register(new RunOnceScheduler(() => this.refreshInstalled(), 200));

	constructor(
		private readonly installedVersionsSectionId: string,
		@ICustomizationMarketplaceService marketplace: ICustomizationMarketplaceService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IChatSessionNavigationService private readonly sessions: IChatSessionNavigationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IAccessibleViewService private readonly accessible: IAccessibleViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IViewsService private readonly views: IViewsService,
	) {
		super();
		this.discovery = instantiationService.createInstance(CustomizeDiscoveryCache);
		this._register(marketplace.onDidChangeSources(() => {
			this.discovery.clear(this.sections);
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

	public create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		this.root = h(document, 'section', { className: 'ash-customize ash-sessions-page' });
		parent.append(this.root);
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
					this.toolbar.reset('');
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
		this.toolbar = this._register(this.instantiationService.createInstance(CustomizeToolbar, toolbar, {
			onSearch: () => {
				if (this.collection === 'discover') {
					this.request?.dispose(true);
					this.model.clearCursor();
					this.more.element.hidden = true;
					this.refresh.schedule();
				} else {
					this.renderRows();
				}
			},
			onFilter: () => { void this.load(); },
			onSort: () => this.renderRows(),
			focusResults: () => this.list.focus(),
			getAddActions: () => this.getSection(this.section).getAddActions(),
			run: (action: () => Promise<void>) => this.run(action),
		}));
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
		this.heading = h(document, 'h2', { attributes: { id: 'ash-customize-results-title' } });
		header.append(this.heading);
		const refresh = localize('customize.refresh', 'Refresh');
		const resultsToolbar = this._register(new WorkbenchToolBar(header, this.menus, { ariaLabel: refresh }));
		resultsToolbar.setActions([{
			id: 'customize.refresh', label: refresh, tooltip: refresh, icon: Lxicon.refresh, enabled: true,
			run: () => {
				void this.load('refresh');
				this.refreshInstalled();
			},
		}]);
		this.message = h(document, 'p', {
			className: 'ash-customize-message',
			attributes: { role: 'status', 'aria-live': 'polite' },
		});
		this.retry = this._register(
			new Button(this.panel, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('customize.retry', 'Retry'),
				onClick: () => {
					void this.load('refresh');
				},
			}),
		);
		this.retry.element.hidden = true;
		this.panel.append(header, this.message, this.retry.element);
		this.list = this._register(new CustomizationListWidget(this.panel, this.menus));
		this.more = this._register(
			new Button(this.panel, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('customize.more', 'Load more'),
				onClick: () => {
					void this.load('append');
				},
			}),
		);
		this.more.element.hidden = true;
		this.details = h(document, 'div', { className: 'ash-customize-details' });
		this.details.hidden = true;
		const navigation = h(document, 'div', { className: 'ash-customize-detail-navigation' });
		this.back = this._register(
			new Button(navigation, {
				...defaultButtonStyles,
				presentation: 'secondary',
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

	public openCatalog(category: string, collection: Collection, query = '', focus = true): void {
		const section = customizeSectionRegistry.get(category);
		if (!section) {
			return;
		}
		this.showCatalog(false);
		this.location.set({ section, collection }, undefined);
		this.updateControls();
		this.toolbar.reset(query);
		void this.load();
		if (focus) this.focus();
	}

	public openSidebarCatalog(target: string): void {
		if (target === 'discover') {
			this.openCatalog(this.section.id, 'discover', '', false);
		} else if (this.section.id !== target || this.collection !== 'yours' || !this.details.hidden) {
			this.openCatalog(target, 'yours', '', false);
		}
	}

	public openSidebarResource(category: string, id: string, restoreFocus: () => boolean): void {
		const item = this.model.installedCatalogs.get().get(category)?.items.find(candidate => candidate.id === id);
		if (!item || !this.shown) {
			return;
		}
		if (this.installedCategory !== category) {
			this.openSidebarCatalog(category);
		}
		this.returnFocus = restoreFocus;
		void this.showItemDetails(item).catch(error => {
			if (!this.isDisposed && this.shown && !isCancellationError(error)) this.setMessage(String(error));
		});
	}

	public clearInput(): void {
		this.request?.dispose(true);
		this.refresh.cancel();
		this.installedRefresh.cancel();
		this.showCatalog(false);
	}
	public focus(): void {
		if (!this.details.hidden) this.back.focus();
		else this.toolbar.focus();
	}
	public layout(dimension: IDimension): void {
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		this.root.classList.toggle('narrow', dimension.width < 760);
	}
	public setVisible(visible: boolean): void {
		this.shown = visible;
		this.detailWidget?.setVisible(visible);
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
		this.toolbar.setSourceFilterVisible(this.collection === 'discover' && !!section.supportsSourceFilter);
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

	private async load(mode: 'read' | 'refresh' | 'append' = 'read'): Promise<void> {
		if (!this.shown || !this.list) return;
		this.refresh.cancel();
		this.request?.dispose(true);
		const request = (this.request = new CancellationTokenSource());
		const sessionId = this.sessions.getActiveConversation()?.sessionId;
		const section = this.section;
		const discover = this.collection === 'discover';
		const query = this.toolbar.query.trim();
		const sourceId = this.toolbar.sourceId;
		const changed = this.model.resetIfChanged(section.id, discover, sourceId, query);
		const append = mode === 'append' && !changed;
		const browse = discover && section.cacheDiscovery && !query && !sourceId && !append;
		if (mode === 'refresh') this.discovery.invalidate(section);
		this.retry.element.hidden = true;
		try {
			const cached = browse && mode === 'read' && this.discovery.get(section);
			if (cached) {
				if (changed) {
					this.model.setPage(cached, false);
					this.renderRows();
				}
				return;
			}
			this.panel.setAttribute('aria-busy', 'true');
			this.more.enabled = false;
			const pending = discover
				? this.getSection(section).readDiscover({
					query, sourceId, cursor: append ? this.model.cursor : undefined,
					forceRefresh: mode === 'refresh', token: request.token,
				})
				: this.model.readInstalled(section);
			if (changed) {
				const preview = browse && this.discovery.preview(section, pending, request.token);
				if (preview) this.model.setPreview(preview);
				this.renderRows();
			}
			if (this.model.empty) this.setMessage(localize('customize.loading', 'Loading resources…'));
			const result = await pending;
			if (request.token.isCancellationRequested || !this.shown) return;
			if (sessionId !== this.sessions.getActiveConversation()?.sessionId) {
				this.refresh.schedule();
				return;
			}
			if (browse) this.discovery.remember(section, result);
			this.model.setPage(result, append);
			this.renderRows();
		} catch (error) {
			if (request.token.isCancellationRequested || !this.shown || isCancellationError(error)) return;
			this.model.clearCursor();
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
			readInstalled: related => this.model.readInstalled(related),
			browse: {
				id: 'discover', label: localize('customize.browse', 'Browse catalog'), icon: Lxicon.telescope,
				run: () => this.selectCollection('discover'),
			},
			refresh: () => {
				this.discovery.invalidate(section);
				this.model.invalidateInstalled(section.id);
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
			openAddPage: mount => {
				if (!isVisible()) { return; }
				const signal = this.beginDetails();
				this.returnFocus = () => { this.toolbar.focusAdd(); return true; };
				this.detailResources.add(mount(this.detailHost, signal));
			},
			openInput: input => this.openInput(input),
		});
		return this.sectionInstances.set(section.id, instance);
	}

	private refreshInstalled(): void {
		if (!this.shown) return;
		this.installedRefresh.cancel();
		for (const section of this.sections) {
			if (!section.showInstalledInSidebar) {
				continue;
			}
			void this.model.readInstalled(section).catch(() => {
				// The corresponding catalog reports its read failure and offers Retry.
			});
		}
	}

	private renderRows(): void {
		const query = this.toolbar.query.trim();
		const items = this.model.getItems(this.collection === 'discover' ? '' : query, this.toolbar.descending);
		const focused = this.list.focusedId;
		this.list.setItems(items.map(item => {
			const target = item.installTarget;
			return {
				id: item.id, icon: item.icon ?? this.section.icon, loadIcon: item.loadIcon, name: item.name,
				description: item.description, metadata: item.metadata, verified: item.verified,
				open: () => { void this.run(() => this.showItemDetails(item)); },
				action: target && {
					id: target.update ? 'customize.updateResource' : 'customize.installResource',
					icon: target.update ? Lxicon.sync : Lxicon.add,
					label: target.update
						? localize('customize.updateResource', 'Update {0} to {1}', item.name, target.version)
						: localize('customize.installResource', 'Install {0}', item.name),
					run: (token: CancellationToken) => this.run(() => this.installResource(target, token)),
				},
			};
		}));
		if (focused && !this.list.focusedId) this.toolbar.focus();
		const message = [
			this.model.note,
			items.length
				? ''
				: query
					? localize('customize.noMatches', 'No matching resources. Try another search.')
					: this.collection === 'yours'
						? localize('customize.empty', 'Nothing here yet. Discover resources or use Add to get started.')
						: localize('customize.noResults', 'No resources are available from these sources.'),
		]
			.filter(Boolean)
			.join('\n');
		this.setMessage(message || localize('customize.count', '{0} resources', items.length), !!message);
		this.more.element.hidden = !this.model.cursor;
	}

	private setMessage(text: string, visible = true): void {
		this.message.textContent = text;
		this.message.hidden = !text;
		// Counts and refresh announcements must not insert a row above the results.
		this.message.classList.toggle('status-only', !visible);
	}

	private beginDetails(): AbortSignal {
		if (this.details.hidden) { this.catalogScrollTop = this.catalog.scrollTop; }
		this.detailResources.clear();
		this.detailWidget = undefined;
		const request = new AbortController();
		this.detailResources.add(toDisposable(() => request.abort()));
		this.catalog.hidden = true;
		this.details.hidden = false;
		this.back.label = this.section.label;
		this.back.element.setAttribute('aria-label', localize('customize.backToCollection', 'Back to {0}', this.back.label));
		this.back.focus();
		return request.signal;
	}

	private async openInput(input: EditorInput, icon?: Icon): Promise<void> {
		if (!this.shown || this.isDisposed) {
			input.dispose();
			return;
		}
		const signal = this.beginDetails();
		const widget = this.instantiationService.createInstance(ExtensionDetailWidget, this.detailHost, {
			target: ExtensionUiTarget.Agents,
			tabLabel: localize('customize.detailTabs', 'Resource details'),
			loading: localize('customize.loading', 'Loading resources…'),
			help: localize('customize.resourceDetailHelp', 'Use Tab to reach the tabs and Left or Right Arrow to move between them. Press Space on the switch to change the selected resource. Additional information moves below the content in a narrow window. Use the Back button above the details to return to the resource list and restore your focus.'),
			getHint: () => this.accessible.getOpenAriaHint(AccessibilityVerbositySettingId.Customize),
			sessionId: this.sessions.getActiveConversation()?.sessionId,
			fallbackIcon: icon,
			open: (next: EditorInput) => this.openInput(next),
			openInstalledVersions: (query: string) => this.openCatalog(this.installedVersionsSectionId, 'yours', query),
		});
		this.detailResources.add(input);
		this.detailResources.add(widget);
		this.detailWidget = widget;
		try {
			await raceCancellationError(widget.setInput(input, signal), signal);
		} catch (error) {
			if (signal.aborted || this.isDisposed || this.detailWidget !== widget) return;
			this.showCatalog(this.shown);
			this.message.hidden = false;
			this.message.textContent = localize('customize.loadFailed', 'Could not load resources: {0}', String(error));
		}
	}

	private showCatalog(restoreFocus = true): void {
		if (this.details.hidden) return;
		this.detailResources.clear();
		this.detailWidget = undefined;
		this.installedSelection.set(undefined, undefined);
		this.details.hidden = true;
		this.catalog.hidden = false;
		const previous = this.returnFocus;
		this.returnFocus = undefined;
		if (restoreFocus && !(typeof previous === 'function' && previous())) {
			const trigger = typeof previous === 'function' ? undefined : previous;
			if (trigger?.element.isConnected && trigger.element.getClientRects().length) {
				trigger.element.focus({ preventScroll: true });
			} else if (!trigger?.resourceId || !this.list.focus(trigger.resourceId)) {
				this.toolbar.focus();
			}
		}
		this.catalog.scrollTop = this.catalogScrollTop;
	}

	private async installResource(target: CustomizeInstallTarget, token: CancellationToken): Promise<void> {
		const location = this.location.get();
		const details = await this.extensions.get(target.id, target.version);
		if (token.isCancellationRequested || !this.shown || this.location.get() !== location) return;
		const result = await changeExtensionPackage(this.extensions, this.dialogs, this.notifications, target.update ? 'update' : 'install', details, target.update);
		if (result && this.shown && !this.isDisposed) {
			this.refreshInstalled();
			await this.load();
		}
	}

	private async showItemDetails(item: CustomizeItem): Promise<void> {
		const location = this.location.get();
		const input = await item.getInput();
		if (this.location.get() !== location || !this.shown || this.isDisposed) {
			input.dispose();
			return;
		}
		const category = this.installedCategory;
		if (category) {
			this.installedSelection.set({ category, id: item.id }, undefined);
		}
		await this.openInput(input, category ? item.icon ?? this.section.icon : undefined);
	}

	private async run(action: () => Promise<unknown>): Promise<void> {
		if (this.opening) return;
		this.opening = true;
		const focused = this.root.ownerDocument.activeElement;
		if (this.details.hidden && focused instanceof HTMLElement && this.catalog.contains(focused)) {
			this.returnFocus = {
				element: focused,
				resourceId: this.list.focusedId,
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
							(this.detailWidget && this.detailHost.contains(focused))
						)
							return undefined;
						return new AccessibleContentProvider(
							AccessibleViewProviderId.Customize,
							{ type },
							() =>
								type === AccessibleViewType.View
									? !this.details.hidden
										? this.details.innerText
										: this.panel.innerText
									: localize(
										'customize.help',
										'Choose Discover, an installed resource or Connections in the Customize sidebar. In Discover, use Left and Right Arrow on the category tabs, then Enter to select. When the sidebar is hidden, use the category tabs and switch between Yours and Discover here. Use Tab to reach the actions toolbar and resource results. Activate Search to expand its input; Escape or Close search clears and collapses it, returning focus to Search. Empty search also collapses when focus leaves. In the toolbar, Left and Right Arrow move between Search, source filtering, sorting and Add; Up or Down Arrow opens the focused menu. Down Arrow in search moves to the first result. Arrow keys, Home and End move between results. Enter opens details. For an available package, press Tab to reach Install, then Enter to review the installation. Use the Back button above the details to return to the same category, search, sorting and scroll position, with focus restored to the control that opened the details. In Skills, Add offers Upload skill (a SKILL.md file or skill folder), Create a skill, and Create with Ash. Upload and Create save a personal skill; Create opens its instructions in the editor. Create with Ash starts a new chat draft using the skill creator without sending it. In Connectors, open Add and choose Add connection to set up a service account or MCP server. In Plugins, choose Add and then Upload plugin to drop or select an offline package. Installation starts immediately. Load more continues catalog results. Refresh reloads current state, and Retry repeats a failed read. Escape closes menus and restores focus. Global navigation remains available while this page is open.',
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
