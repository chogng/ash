import type { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import { h } from '../../../../base/browser/dom.js';
import type { ActionViewItemProvider } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { disposableTimeout, raceCancellationError, RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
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
import { ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ExtensionUiTarget, IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { changeExtensionPackage } from '../../../../workbench/contrib/extensions/browser/extensionPackageActions.js';
import { CustomizationListWidget } from '../../../../workbench/contrib/extensions/browser/customizationListWidget.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { itemDescription, type CustomizeItem, type CustomizeInstallTarget } from './customizeItems.js';
import { ExtensionDetailWidget, showExtensionActionProgress } from '../../../../workbench/contrib/extensions/browser/extensionDetailWidget.js';
import './customizeDetailWidget.css';
import { CustomizeDiscoveryCache } from './customizeDiscoveryCache.js';
import { installedItems } from './customizeMarketplace.js';
import { createImportAction } from './customizeImport.js';
import { CustomizeItemsModel } from './customizeItemsModel.js';
import {
	customizeSectionRegistry,
	type CustomizeAddAction,
	type CustomizeSection,
	type CustomizeSectionContribution,
} from './customizeSectionRegistry.js';
import { CustomizeToolbar } from './customizeToolbar.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { AbstractCustomView, type ICustomViewElements, ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import './customizeView.css';

type Collection = 'yours' | 'discover';
type CatalogLocation = { readonly section?: CustomizeSectionContribution; readonly collection: Collection; };

interface CustomizeTarget { category: string; collection: Collection; query?: string; }

export function parseCustomizeTarget(value: unknown): CustomizeTarget | undefined {
	if (!isRecord(value)) return;
	const { category, collection, query } = value;
	if (typeof category === 'string' && (category === 'all' || customizeSectionRegistry.get(category)) && (collection === 'yours' || collection === 'discover')
		&& (query === undefined || typeof query === 'string')) return { category, collection, query };
}

class InstallActionViewItem extends ButtonActionViewItem {
	protected override async runAction(): Promise<void> {
		using progress = showExtensionActionProgress(this.button);
		await super.runAction();
	}
}

const installActionViewItem: ActionViewItemProvider = (action, options) => new InstallActionViewItem(action, options);

/** Renders the registered catalog sections and owns the navigation between catalog and details. */
export class CustomizeView extends AbstractCustomView {
	static readonly ID = 'customize';
	readonly title = observableValue(this, localize('customize.title', 'Customize'));
	private root!: HTMLElement;
	private catalog!: HTMLElement;
	private viewport!: HTMLElement;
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
	private readonly introductions = new Map<string, HTMLElement>();
	private toolbar!: CustomizeToolbar;
	private tabs!: TabList<Collection>;
	private get yoursLabel() { return localize('customize.yours', 'Yours'); }
	private more!: Button;
	private retry!: Button;
	private readonly sections = customizeSectionRegistry.all;
	private readonly catalogs = this.sections.filter(section => section.discoverySectionId === undefined);
	private readonly sectionInstances = this._register(new DisposableMap<string, CustomizeSection>());
	private get discoverLabel() { return localize('customize.discover', 'Discover'); }
	private readonly all = {
		id: 'all', get label() { return localize('customize.allResources', 'All'); },
		icon: Lxicon.shape,
		get title() { return localize('customize.discoverTitle', 'Make Ash your own'); },
		get description() { return localize('customize.discoverDescription', 'Explore plugins and skills to connect services and add new ways to work.'); },
		cacheDiscovery: this.catalogs.every(section => section.cacheDiscovery),
		supportsSourceFilter: this.catalogs.some(section => section.supportsSourceFilter),
	};
	private location: CatalogLocation = { collection: 'discover' };
	private get section() { return this.location.section; }
	private get collection(): Collection { return this.location.collection; }
	private readonly discovery = new CustomizeDiscoveryCache();
	private readonly model = this._register(new CustomizeItemsModel(
		section => this.getSection(section),
		() => this.sessions.getActiveConversation()?.sessionId,
	));
	private request: CancellationTokenSource | undefined;
	private shown = false;
	private opening = false;
	private readonly refresh = this._register(new RunOnceScheduler(() => { void this.load(); }, 200));

	constructor(
		private readonly installedVersionsSectionId: string,
		private readonly state: { target?: CustomizeTarget; scrollTop?: number; filters?: CustomizeToolbar['filters']; },
		@ICustomViewService private readonly views: ICustomViewService,
		@ICustomizationMarketplaceService marketplace: ICustomizationMarketplaceService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IChatSessionNavigationService private readonly sessions: IChatSessionNavigationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IAccessibleViewService private readonly accessible: IAccessibleViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this._register(marketplace.onDidChangeSources(() => {
			this.discovery.clear();
			if (this.collection === 'discover') this.request?.dispose(true);
			if (this.shown) {
				this.refresh.schedule();
			}
		}));
		this._register(
			toDisposable(() => {
				this.request?.dispose(true);
			}),
		);
	}

	render(column: HTMLElement, { root, toolbar, scroll, viewport }: ICustomViewElements): void {
		const document = column.ownerDocument;
		this.root = root;
		this.root.classList.add('ash-customize', 'ash-sessions-page');
		this._register(this.contexts.createScoped(this.root)).createKey('sessionsCustomizeFocused', true);
		this.catalog = scroll;
		this.viewport = viewport;
		this.viewport.classList.add('ash-customize-catalog');
		this.tabs = this._register(
			new TabList<Collection>(toolbar, {
				ariaLabel: localize('customize.categories', 'Customization categories'),
				presentation: 'underline',
				onActivate: id => {
					if (id !== this.collection || this.section) this.openCatalog('all', id, '', false);
				},
			}),
		);
		this.tabs.element.classList.add('ash-catalog-tabs');
		this.toolbar = this._register(this.instantiationService.createInstance(CustomizeToolbar, toolbar, {
			types: [this.all, ...this.catalogs.map(section => ({
				id: section.id,
				get label() { return section.label; },
				icon: section.filterIcon ?? section.icon,
			}))],
			onTypeChange: (id: string) => {
				if (id !== (this.section?.id ?? 'all')) {
					this.location = { collection: this.collection, section: customizeSectionRegistry.get(id) };
					this.updateControls();
					void this.load();
				}
			},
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
			onViewChange: () => this.renderRows(),
			focusResults: () => this.list.focus(),
			getAddActions: () => this.getAddActions(),
			run: (action: () => Promise<void>) => this.run(action),
		}));
		this.panel = h(document, 'div', {
			className: 'ash-customize-panel',
			attributes: { id: 'ash-customize-panel', role: 'tabpanel' },
		});
		column.append(this.panel);
		const hero = h(document, 'div', { className: 'ash-customize-hero' });
		const yours = {
			id: 'yours',
			get title() { return localize('customize.yoursTitle', 'Manage your resources'); },
			get description() { return localize('customize.yoursDescription', 'Review installed plugins and skills, or manage connections to your services.'); },
		};
		const introductions = [yours, this.all, ...this.catalogs].map(section => {
			const heading = h(document, 'h2');
			const description = h(document, 'p');
			const introduction = h(document, 'div', {}, heading, description);
			this.introductions.set(section.id, introduction);
			hero.append(introduction);
			return { section, heading, description };
		});
		this.panel.append(hero);
		this.heading = h(document, 'h2', {
			className: 'ash-customize-results-heading',
			attributes: { id: 'ash-customize-results-title' },
		});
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
		this.panel.append(this.heading, this.message, this.retry.element);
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
		const navigation = h(document, 'div', { className: 'ash-customize-detail-navigation ash-catalog-content' });
		this.back = this._register(
			new Button(navigation, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: this.discoverLabel,
				icon: Lxicon.arrowLeft,
				onClick: () => this.showCatalog(),
			}),
		);
		this.detailHost = h(document, 'div', { className: 'ash-customize-detail-host' });
		this.details.append(navigation, this.detailHost);
		this.root.append(this.details);
		this.registerAccessibility();
		const updateLabels = () => {
			const hint = this.accessible.getOpenAriaHint(AccessibilityVerbositySettingId.Customize);
			this.title.set(localize('customize.title', 'Customize'));
			if (hint) this.root.setAttribute('aria-description', hint);
			else this.root.removeAttribute('aria-description');
			this.tabs.setAriaLabel(localize('customize.categories', 'Customization categories'));
			for (const { section, heading, description } of introductions) {
				heading.textContent = section.title;
				description.textContent = section.description;
			}
			this.retry.label = localize('customize.retry', 'Retry');
			this.more.label = localize('customize.more', 'Load more');
			this.updateControls();
			if (!this.details.hidden) this.updateBackLabel();
		};
		updateLabels();
		this._register(onDidChangeLanguage(() => {
			updateLabels();
			this.discovery.clear();
			for (const section of this.sections) this.model.invalidateInstalled(section.id);
			if (!this.shown) return;
			if (this.collection === 'yours') {
				void this.load();
			} else if (this.model.empty && this.panel.getAttribute('aria-busy') === 'true') {
				this.message.textContent = localize('customize.loading', 'Loading resources…');
			} else if (this.model.empty && this.model.note) {
				void this.load();
			} else {
				void this.renderRows();
			}
		}));
		this.shown = true;
		let first = true;
		this._register(autorun(reader => {
			const opening = this.views.activeCustomViewOpen.read(reader);
			if (opening?.descriptor.id !== CustomizeView.ID) return;
			let target: CustomizeTarget | undefined;
			if (opening.state) {
				try { target = parseCustomizeTarget(JSON.parse(opening.state)); } catch { /* Ignore obsolete history. */ }
			}
			const initial = first;
			first = false;
			if (target) {
				this.state.scrollTop = undefined;
				this.openCatalog(target.category, target.collection, target.query, false);
			} else if (initial) {
				const saved = this.state.target;
				if (saved) this.openCatalog(saved.category, saved.collection, saved.query, false, this.state.filters);
				else void this.load();
			}
		}));
	}

	private openCatalog(category: string, collection: Collection, query = '', focus = true, filters?: CustomizeToolbar['filters']): void {
		const requested = customizeSectionRegistry.get(category);
		const section = collection === 'discover' && requested?.discoverySectionId
			? customizeSectionRegistry.get(requested.discoverySectionId) : requested;
		if (!section && category !== 'all') {
			return;
		}
		this.showCatalog(false);
		this.location = { section, collection };
		this.updateControls();
		this.toolbar.reset(query, filters);
		void this.load();
		if (focus) this.focus();
	}

	protected override disposeCore(): void {
		if (this.shown) {
			this.state.filters = this.toolbar.filters;
			this.state.target = { category: this.section?.id ?? 'all', collection: this.collection, query: this.toolbar.query };
			this.state.scrollTop = this.details.hidden ? this.viewport.scrollTop : this.catalogScrollTop;
		}
		this.shown = false;
		super.disposeCore();
	}

	override focus(): void {
		if (!this.details.hidden) this.back.focus();
		else this.toolbar.focus();
	}
	layout(width: number, _height: number): void {
		this.root.classList.toggle('narrow', width < 760);
	}

	private updateControls(): void {
		const section = this.section;
		const discover = this.collection === 'discover';
		const type = section ?? this.all;
		const tabs = [
			{ id: 'yours', label: this.yoursLabel },
			{ id: 'discover', label: this.discoverLabel },
		] as const;
		this.tabs.setTabs(tabs.map(({ id, label }) => ({
			id, label, value: id, tabId: `ash-customize-${id}`, panelId: this.panel.id,
		})), this.collection);
		this.panel.setAttribute('aria-labelledby', section ? this.heading.id : `ash-customize-${this.collection}`);
		this.toolbar.setCatalog(section?.discoverySectionId ? 'all' : type.id, discover, !!type.supportsSourceFilter);
		for (const [id, introduction] of this.introductions) {
			introduction.inert = id !== (discover ? type.id : 'yours');
		}
		const label = type.label.toLocaleLowerCase();
		this.heading.textContent = discover
			? section ? localize('customize.discoverResources', 'Discover {0}', label) : localize('customize.discoverAll', 'Discover plugins and skills')
			: !section ? localize('customize.installedResources', 'Installed resources and connections')
				: section.discoverySectionId ? section.label : localize('customize.yourResources', 'Your {0}', label);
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
		const type = section ?? this.all;
		const changed = this.model.resetIfChanged(type.id, discover, sourceId, query);
		const append = mode === 'append' && !changed;
		const browse = discover && !!type.cacheDiscovery && !query && !sourceId && !append;
		const cached = browse ? this.discovery.get(type.id, sessionId) : undefined;
		const background = mode === 'read' && !!cached?.page.items.length;
		this.retry.element.hidden = true;
		using loading = new DisposableStore();
		loading.add(request.token.onCancellationRequested(() => loading.dispose()));
		try {
			if (cached?.fresh && mode === 'read') {
				if (changed) {
					this.model.setPage(cached.page, false);
					await this.renderRows();
				}
				return;
			}
			this.panel.setAttribute('aria-busy', 'true');
			this.more.enabled = false;
			const pending = discover
				? this.model.readDiscovery(section ? [section] : this.catalogs, {
					query, sourceId, forceRefresh: mode === 'refresh', token: request.token,
				}, append)
				: section ? this.model.readInstalled(section) : this.model.readAllInstalled(this.sections);
			if (changed) {
				if (cached) this.model.setPage(cached.page, false);
				if (this.model.empty) {
					this.list.setItems([]);
					this.more.element.hidden = true;
				} else {
					void this.renderRows();
				}
			}
			if (this.model.empty) {
				const skeleton = discover && type.cacheDiscovery;
				this.setMessage(localize('customize.loading', 'Loading resources…'), !skeleton);
				if (skeleton) disposableTimeout(() => loading.add(this.list.showSkeleton()), 150, loading);
			}
			const result = await pending;
			loading.dispose();
			if (request.token.isCancellationRequested || !this.shown) return;
			const sessionChanged = () => {
				if (sessionId === this.sessions.getActiveConversation()?.sessionId) return false;
				this.refresh.schedule();
				return true;
			};
			if (sessionChanged()) return;
			// A failed provider may return a partial page instead of rejecting the read.
			if (result.sourceFailed && result.note && !append && (!this.model.empty || !result.items.length)) {
				this.showLoadFailure(result.note, background);
				return;
			}
			// A cancelled refresh must not evict the last complete page of another view.
			if (mode === 'refresh' && discover) {
				this.discovery.invalidate(this.all.id);
				for (const target of section ? [section] : this.catalogs) this.discovery.invalidate(target.id);
			}
			this.model.setPage(result, append);
			const ids = discover ? [] : [...new Set(result.items.flatMap(item => item.registryIds ?? []))].sort();
			if (ids.length) {
				// Show local resources immediately. A slow marketplace must not block their actions.
				const cached = this.extensions.cachedLookup(ids);
				if (!cached) void this.renderRows();
				const gallery = cached ?? await this.extensions.lookup(ids).catch(() => undefined);
				if (request.token.isCancellationRequested || !this.shown || sessionChanged()) return;
				if (gallery) this.model.setPage({ ...result, items: installedItems(this.extensions, result.items, gallery) }, false);
			}
			if (browse) this.discovery.remember(type.id, result, sessionId);
			await this.renderRows();
			if (!request.token.isCancellationRequested && result.sourceFailed) this.retry.element.hidden = false;
		} catch (error) {
			if (request.token.isCancellationRequested || !this.shown || isCancellationError(error)) return;
			this.showLoadFailure(localize('customize.loadFailed', 'Could not load resources: {0}', String(error)), background);
		} finally {
			if (this.request === request && !request.token.isCancellationRequested) {
				this.panel.setAttribute('aria-busy', 'false');
				this.more.enabled = true;
			}
		}
	}

	private showLoadFailure(message: string, background: boolean): void {
		this.model.clearCursor();
		this.more.element.hidden = true;
		this.setMessage(message, !background);
		this.retry.element.hidden = background;
	}

	private getAddActions(): CustomizeAddAction[] {
		const sections = (this.section ? [this.section] : this.collection === 'discover' ? this.catalogs : this.sections)
			.map(section => this.getSection(section));
		const actions = sections.flatMap(section => section.getAddActions?.() ?? [])
			.filter(action => this.section || action.id !== 'discover');
		const importers = sections.flatMap(section => section.importer ?? []);
		if (importers.length) {
			actions.unshift(createImportAction(importers, this.menus, mount => {
				if (!this.shown || this.isDisposed) { return; }
				const signal = this.beginDetails();
				this.returnFocus = () => { this.toolbar.focusAdd(); return true; };
				this.detailResources.add(mount(this.detailHost, signal));
			}));
		}
		return actions;
	}

	private getSection(section: CustomizeSectionContribution): CustomizeSection {
		const existing = this.sectionInstances.get(section.id);
		if (existing) {
			return existing;
		}
		const isVisible = () => this.shown && !this.isDisposed && (!this.section || this.section === section);
		const instance = section.create(this.instantiationService, {
			document: this.root.ownerDocument,
			isVisible,
			readInstalled: related => this.model.readInstalled(related),
			browse: {
				id: 'discover', get label() { return localize('customize.browse', 'Browse catalog'); }, icon: Lxicon.telescope,
				run: () => this.openCatalog(section.id, 'discover', '', false),
			},
			refresh: () => {
				this.discovery.invalidate(section.id);
				this.discovery.invalidate(this.all.id);
				this.model.invalidateInstalled(section.id);
				if (this.shown) {
					this.refresh.schedule();
				}
			},
			showInstalled: () => {
				if (isVisible()) {
					this.openCatalog(section.id, 'yours', '', !this.details.hidden);
				}
			},
			openInput: input => this.openInput(input),
		});
		return this.sectionInstances.set(section.id, instance);
	}

	private renderGeneration = 0;

	private async renderRows(): Promise<void> {
		const generation = ++this.renderGeneration;
		const token = this.request?.token;
		const query = this.toolbar.query.trim();
		let items = this.model.getItems(query, this.toolbar.sort);
		const verified = this.toolbar.verification;
		if (verified !== undefined && items.length) {
			// Only an explicit filter needs release data for rows outside the viewport.
			const matches = await Promise.all(items.map(async item => {
				const status = item.verified;
				return typeof status === 'function' ? status().catch(() => undefined) : !!status;
			}));
			if (generation !== this.renderGeneration || token?.isCancellationRequested || this.isDisposed || !this.shown) return;
			items = items.filter((_, index) => matches[index] === verified);
		}
		const focused = this.list.focusedId;
		this.list.setItems(items.map(item => {
			const target = item.installTarget;
			return {
				id: item.id, icon: item.icon ?? this.section?.icon ?? Lxicon.extensionsLarge, loadIcon: item.loadIcon, name: item.name,
				description: itemDescription(item), metadata: item.metadata, verified: item.verified,
				open: () => { void this.run(() => this.showItemDetails(item)); },
				action: target && {
					id: target.update ? 'customize.updateResource' : 'customize.installResource',
					actionViewItemProvider: target.update ? undefined : installActionViewItem,
					icon: target.update ? Lxicon.sync : Lxicon.addLarge,
					label: target.update
						? localize('customize.updateResource', 'Update {0} to {1}', item.name, target.version)
						: localize('customize.installResource', 'Install {0}', item.name),
					run: (token: CancellationToken) => this.run(() => this.installResource(target, token)),
				},
			};
		}), this.collection === 'discover' && !!(this.section ?? this.all).cacheDiscovery);
		if (items.length && this.state.scrollTop !== undefined) {
			this.viewport.scrollTop = this.state.scrollTop;
			this.state.scrollTop = undefined;
		}
		if (focused && !this.list.focusedId) this.toolbar.focus();
		const message = [
			this.model.note,
			items.length
				? ''
				: query || verified !== undefined
					? localize('customize.noMatches', 'No matching resources. Try changing the search or filters.')
					: this.collection !== 'discover'
						? localize('customize.empty', 'Nothing here yet. Discover resources or use Add to get started.')
						: localize('customize.noResults', 'No resources are available from these sources.'),
		]
			.filter(Boolean)
			.join('\n');
		this.setMessage(message || localize('customize.count', '{0} resources', items.length), !!message);
		this.more.element.hidden = !this.model.hasMore;
	}

	private setMessage(text: string, visible = true): void {
		if (this.message.textContent !== text) this.message.textContent = text;
		this.message.hidden = !text;
		// Counts and refresh announcements must not insert a row above the results.
		this.message.classList.toggle('status-only', !visible);
	}

	private beginDetails(): AbortSignal {
		if (this.details.hidden) { this.catalogScrollTop = this.viewport.scrollTop; }
		this.detailResources.clear();
		this.detailWidget = undefined;
		const request = new AbortController();
		this.detailResources.add(toDisposable(() => request.abort()));
		this.catalog.hidden = true;
		this.details.hidden = false;
		this.updateBackLabel();
		this.back.focus();
		return request.signal;
	}

	private updateBackLabel(): void {
		this.back.label = this.section?.label ?? (this.collection === 'discover' ? this.discoverLabel : this.yoursLabel);
		this.back.element.setAttribute('aria-label', localize('customize.backToCollection', 'Back to {0}', this.back.label));
	}

	private async openInput(input: EditorInput, item?: CustomizeItem): Promise<void> {
		if (!this.shown || this.isDisposed) {
			input.dispose();
			return;
		}
		const signal = this.beginDetails();
		const widget = this.instantiationService.createInstance(ExtensionDetailWidget, this.detailHost, {
			target: ExtensionUiTarget.Agents,
			get tabLabel() { return localize('customize.detailTabs', 'Resource details'); },
			get loading() { return localize('customize.loading', 'Loading resources…'); },
			get help() { return localize('customize.resourceDetailHelp', 'Use Tab to reach the tabs and Left or Right Arrow to move between them. Press Space on the switch to change the selected resource. Additional information moves below the content in a narrow window. Use the Back button above the details to return to the resource list and restore your focus.'); },
			getHint: () => this.accessible.getOpenAriaHint(AccessibilityVerbositySettingId.Customize),
			sessionId: this.sessions.getActiveConversation()?.sessionId,
			fallbackIcon: item && (item.icon ?? this.section?.icon ?? Lxicon.extensionsLarge),
			catalog: item?.packageId ? {
				title: item.name,
				get description() { return itemDescription(item); },
				...(item.loadIcon && { icon: { loadRegistryIcon: item.loadIcon } }),
			} : item?.loadIcon ? { icon: { loadRegistryIcon: item.loadIcon } } : undefined,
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
		this.viewport.scrollTop = this.catalogScrollTop;
	}

	private async installResource(target: CustomizeInstallTarget, token: CancellationToken): Promise<void> {
		const location = this.location;
		const details = await this.extensions.get(target.id, target.version);
		if (token.isCancellationRequested || !this.shown || this.location !== location) return;
		const result = await changeExtensionPackage(this.extensions, this.dialogs, this.notifications, target.update ? 'update' : 'install', details, target.update, ExtensionUiTarget.Agents, this.instantiationService);
		if (result && this.shown && !this.isDisposed) {
			await this.load();
		}
	}

	private async showItemDetails(item: CustomizeItem): Promise<void> {
		const location = this.location;
		const input = await item.getInput();
		if (this.location !== location || !this.shown || this.isDisposed) {
			input.dispose();
			return;
		}
		await this.openInput(input, item);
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
										'Use Left and Right Arrow, then Enter to select Yours or Discover. Yours lists installed resources and connections. Discover browses the catalog. Use Tab to reach the resource type filter and arrow keys then Enter to select All, Plugins or Skills. Use Tab to reach the actions toolbar and resource results. Activate Search to expand its input; Escape or Close search clears and collapses it, returning focus to Search. Empty search also collapses when focus leaves. In the toolbar, Left and Right Arrow move between Search, Filter and sort resources, and Add; Up or Down Arrow opens the focused menu. Down Arrow in search moves to the first result. Arrow keys, Home and End move between results. Enter opens details. For an available package, press Tab to reach Install, then Enter to start installation. Use the Back button above the details to return to the same category, search, filters, sorting and scroll position, with focus restored to the control that opened the details. Choose Add, then Import plugin or skill. Drop or select a .zip or .plugin archive to install it immediately, or select SKILL.md to save a personal skill. Drop a folder to detect a plugin or skill, or press Enter on the drop area to choose a file or folder. Installing a plugin from Git requires an open workspace folder. In Skills, Create a skill opens its instructions in the editor. Create with Ash starts a new chat draft using the skill creator without sending it. In Yours, open Add and choose Add connection to set up a service account or MCP server. Load more continues catalog results. Retry repeats a failed read. Escape closes menus and restores focus. Global navigation remains available while this page is open.',
									),
							() => {
								if (focused.isConnected && !focused.closest('[inert]')) focused.focus();
								else this.focus();
							},
							AccessibilityVerbositySettingId.Customize,
						);
					},
				}),
			);
	}
}
