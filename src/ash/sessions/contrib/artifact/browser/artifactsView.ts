import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { SessionsSearchBox } from '../../../browser/ui/sessionsSearchBox.js';
import { createCatalogPage } from '../../../browser/ui/catalogPage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, getWindow, h, type IDimension } from '../../../../base/browser/dom.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { TabList, type TabListItem } from '../../../../base/browser/ui/tablist/tabList.js';
import { Action, Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import { DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, autorunWithStore } from '../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IAccessibleViewService, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { IntervalTimer } from '../../../../base/common/async.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ArtifactCatalog, artifactCardId } from './artifactCatalog.js';
import { artifactDate, selectArtifactCards, type ArtifactSort, type ArtifactOwner } from './artifactCatalogFilter.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { createArtifactCatalogSources, type ArtifactCard, type ArtifactCatalogSource } from './artifactWorkspaceRegistry.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ToolbarSearchActionViewItem } from '../../../browser/ui/toolbarSearchActionViewItem.js';
import { appendArtifactIcon, getArtifactTitle } from './artifactKindPresentation.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { NewArtifactWidget } from './newArtifactWidget.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';

type ArtifactFilter = 'all' | 'yours' | 'shared';

const pages = new WeakMap<Element, ArtifactsView>();
const artifactResultsIds = new IdGenerator('ash-artifacts-results-');

class ArtifactToggleActionViewItem extends ButtonActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		if (this.action.onDidChange) {
			this._register(this.action.onDidChange(() => { this.button.checked = this.action.checked; }));
		}
	}
}

/** The gallery stays in the navigation group while documents live in their own editor group. */
export class ArtifactsView extends EditorPane {
	public static readonly ID = 'sessions.editor.artifactsHome';
	public readonly id = ArtifactsView.ID;
	public domNode!: HTMLElement;
	private readonly catalogSources: readonly ArtifactCatalogSource[];
	private artifactsDomNode!: HTMLElement;
	private readonly artifactCards = this._register(new DisposableStore());
	private resultsDirty = true;
	private search!: HTMLInputElement;
	private sortAction!: Action;
	private readonly catalog: ArtifactCatalog;
	private filters!: TabList<ArtifactFilter>;
	private tabs!: readonly TabListItem<ArtifactFilter>[];
	private sort: ArtifactSort = 'modified';
	private descending = true;
	private owner: ArtifactOwner = 'anyone';
	private kind: ArtifactCard['kind'] | 'any' = 'any';
	private sortDropdown!: DropdownMenuActionViewItem;
	private sortButton!: HTMLElement;
	private readonly displayedPreviews = new Map<string, { content: Element; version: string | number | undefined; }>();
	private readonly dateTimer = this._register(new IntervalTimer());
	private dates: { element: HTMLTimeElement; timestamp: number | undefined; prefix: string; }[] = [];
	private filter: ArtifactFilter = 'all';
	private returnToCard: string | undefined;

	constructor(
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
	) {
		super(ArtifactsView.ID, themeService, storageService);
		this.catalogSources = createArtifactCatalogSources(instantiation);
		this._register(autorun(reader => {
			for (const source of this.catalogSources) {
				const key = source.activeWorkspaceKey?.read(reader);
				if (key) this.returnToCard = key;
			}
		}));
		this.catalog = this._register(instantiation.createInstance(ArtifactCatalog, this.catalogSources));
	}

	public override create(parent: HTMLElement): void {
		super.create(parent);
		const { ownerDocument } = parent;
		const { instantiation, contextKeys, accessibleViews } = this;
		const title = localize('sessions.artifacts.title', 'Artifacts');
		this.domNode = h(ownerDocument, 'section', { className: 'ash-artifacts', attributes: { role: 'region', tabindex: '-1', 'aria-label': title } });
		parent.append(this.domNode);
		pages.set(this.domNode, this);
		this._register(contextKeys.createScoped(this.domNode)).createKey('sessionsArtifactsFocused', true);
		const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.Artifacts);
		if (hint) { this.domNode.setAttribute('aria-description', hint); }
		const { column, toolbar, scroll } = createCatalogPage(this.domNode, title);
		this._register(scroll).element.classList.add('ash-artifacts-home');
		const panelId = artifactResultsIds.nextId();
		const filterTabs = [
			{ id: 'all', label: localize('sessions.artifacts.all', 'All') },
			{ id: 'yours', label: localize('sessions.artifacts.yours', 'Yours') },
			{ id: 'shared', label: localize('sessions.artifacts.shared', 'Shared with you') },
		] as const;
		const tabs = this.tabs = filterTabs.map(tab => ({ ...tab, value: tab.id, tabId: `${panelId}-${tab.id}`, panelId }));
		const filters = this.filters = this._register(new TabList<ArtifactFilter>(toolbar, {
			ariaLabel: localize('sessions.artifacts.filters', 'Artifact ownership'),
			presentation: 'navigation',
			onActivate: filter => {
				this.filter = filter;
				this.owner = filter === 'yours' ? 'you' : 'anyone';
				filters.setTabs(tabs, filter);
				this.artifactsDomNode.setAttribute('aria-labelledby', `${panelId}-${filter}`);
				this.renderArtifacts();
			},
		}));
		filters.setTabs(tabs, this.filter);
		const searchLabel = localize('sessions.artifacts.search', 'Search artifacts');
		const searchBox = this._register(new SessionsSearchBox(toolbar, searchLabel, { variant: 'expandable' }));
		this.search = searchBox.inputElement;
		this._register(searchBox.onDidChange(() => this.renderArtifacts()));
		let searchItem: ToolbarSearchActionViewItem;
		const searchAction = {
			id: 'sessions.artifacts.search',
			label: searchLabel,
			tooltip: searchLabel,
			icon: Lxicon.search,
			enabled: true,
			run: () => {
				searchItem.setExpanded(true);
				searchItem.focus();
			},
		};
		const sortLabel = localize('sessions.artifacts.sortAndFilter', 'Sort and filter');
		this.sortAction = this._register(new Action('sessions.artifacts.sortAndFilter', sortLabel, '', true, () => this.sortDropdown.show()));
		this.sortAction.icon = Lxicon.sortPrecedence;
		this.sortAction.tooltip = sortLabel;
		const layoutLabel = localize('sessions.artifacts.layoutGrid', 'Layout grid');
		const layoutAction = this._register(new Action('sessions.artifacts.layoutGrid', layoutLabel, '', true, () => {
			layoutAction.checked = !layoutAction.checked;
			this.artifactsDomNode.classList.toggle('list-view', !layoutAction.checked);
		}));
		layoutAction.icon = Lxicon.layoutGrid;
		layoutAction.tooltip = layoutLabel;
		layoutAction.checked = true;
		const actionBar = this._register(new ActionBar(toolbar, {
			ariaLabel: localize('sessions.artifacts.actions', 'Artifact actions'),
			actions: [searchAction, this.sortAction, layoutAction],
			actionViewItemOptions: { buttonStyles: defaultButtonStyles, iconOnly: true },
			actionViewItemProvider: (action, options) => {
				if (action === searchAction) {
					searchItem = new ToolbarSearchActionViewItem(action, options, searchBox, localize('sessions.artifacts.closeSearch', 'Close artifact search'));
					return searchItem;
				}
				if (action === this.sortAction) {
					this.sortDropdown = new DropdownMenuActionViewItem(action, () => this.getCatalogActions(), {
						showContextMenu: delegate => this.contextMenus.showContextMenu({
							...delegate,
							iconPlacement: 'trailing', getCheckedActionsRepresentation: () => 'radio',
						}),
					}, options);
					return this.sortDropdown;
				}
				return new ArtifactToggleActionViewItem(action, options);
			},
		}));
		actionBar.domNode.classList.add('ash-artifacts-actions');
		this.sortButton = actionBar.domNode.querySelector(`[data-action-id="${this.sortAction.id}"] button`)!;
		this.sortButton.classList.add('ash-artifacts-sort');
		actionBar.domNode.querySelector(`[data-action-id="${layoutAction.id}"] button`)!.setAttribute('aria-controls', panelId);
		const introduction = h(ownerDocument, 'h2', { className: 'ash-artifacts-introduction' }, localize('sessions.artifacts.introduction', 'Make something new'));
		const creation = this._register(instantiation.createInstance(NewArtifactWidget, ownerDocument));
		this.artifactsDomNode = h(ownerDocument, 'section', { className: 'ash-artifacts-results', attributes: { id: panelId, role: 'tabpanel', 'aria-labelledby': `${panelId}-${this.filter}`, 'aria-live': 'polite' } });
		column.append(introduction, creation.domNode, this.artifactsDomNode);
		this._register(autorun(reader => {
			this.catalog.cards.read(reader);
			for (const source of this.catalogSources) {
				source.isRestoring?.read(reader);
				source.error?.read(reader);
			}
			this.renderArtifacts();
		}));
	}

	private updateDates(): void {
		for (const { element, timestamp, prefix } of this.dates) {
			const formatted = artifactDate(timestamp);
			const label = prefix + formatted.label;
			if (element.textContent !== label) element.textContent = label;
			if (element.title !== formatted.title) element.title = formatted.title;
		}
	}

	private getCatalogActions(): readonly IAction[] {
		const choice = (id: string, label: string, checked: boolean, apply: () => void): IAction => ({
			id, label, tooltip: '', enabled: true, checked, run: () => { apply(); this.renderArtifacts(); },
		});
		const typeChoice = (kind: ArtifactCard['kind'] | 'any', label: string): IAction =>
			choice(`artifacts.type.${kind}`, label, this.kind === kind, () => { this.kind = kind; });
		const sort = [
			choice('artifacts.sort.modified', localize('sessions.artifacts.lastEdited', 'Last edited'), this.sort === 'modified', () => { this.sort = 'modified'; }),
			choice('artifacts.sort.created', localize('sessions.artifacts.dateCreated', 'Date created'), this.sort === 'created', () => { this.sort = 'created'; }),
			choice('artifacts.sort.name', localize('sessions.artifacts.name', 'Name'), this.sort === 'name', () => { this.sort = 'name'; }),
			new Separator(),
			choice('artifacts.sort.ascending', localize('sessions.artifacts.ascending', 'Ascending'), !this.descending, () => { this.descending = false; }),
			choice('artifacts.sort.descending', localize('sessions.artifacts.descending', 'Descending'), this.descending, () => { this.descending = true; }),
		];
		const owner = [
			['anyone', localize('sessions.artifacts.anyone', 'Anyone')],
			['you', localize('sessions.artifacts.you', 'You')],
			['others', localize('sessions.artifacts.others', 'Others')],
		] as const;
		return [
			new SubmenuAction('artifacts.sortBy', localize('sessions.artifacts.sortBy', 'Sort by'), sort),
			new SubmenuAction('artifacts.owner', localize('sessions.artifacts.owner', 'Owner'), owner.map(([value, label]) =>
				choice(`artifacts.owner.${value}`, label, this.owner === value, () => {
					this.owner = value;
					this.filter = value === 'you' ? 'yours' : 'all';
					this.filters.setTabs(this.tabs, this.filter);
					this.artifactsDomNode.setAttribute('aria-labelledby', this.tabs.find(tab => tab.value === this.filter)!.tabId);
				}))),
			new SubmenuAction('artifacts.type', localize('sessions.artifacts.type', 'Type'), [
				typeChoice('any', localize('sessions.artifacts.anyType', 'Any')),
				...chatCreationKinds.map(kind => typeChoice(kind, getArtifactTitle(kind))),
				...this.catalogSources.flatMap(source => source.filterKind ? [typeChoice(source.filterKind, getArtifactTitle(source.filterKind))] : []),
			]),
			new Separator(),
			{
				id: 'artifacts.reset', tooltip: '', label: localize('sessions.artifacts.resetFilters', 'Reset filters'), enabled: true, run: () => {
					this.sort = 'modified'; this.descending = true; this.owner = 'anyone'; this.filter = 'all'; this.search.value = '';
					this.filters.setTabs(this.tabs, this.filter);
					this.artifactsDomNode.setAttribute('aria-labelledby', this.tabs[0].tabId);
					this.kind = 'any';
					this.renderArtifacts();
				}
			},
		];
	}

	private createIllustration(kind: ArtifactCard['kind']): HTMLElement {
		const preview = h(this.domNode.ownerDocument, 'span', {
			className: 'ash-artifacts-illustration ash-artifact-type',
			attributes: { 'aria-hidden': 'true', 'data-artifact-kind': kind },
		});
		appendArtifactIcon(kind, preview);
		return preview;
	}

	private observePreviews(covers: ReadonlyMap<Element, ArtifactCard>): void {
		const Observer = getWindow(this.domNode).IntersectionObserver;
		if (!Observer || !covers.size) return;
		const visible = this.artifactCards.add(new DisposableMap<Element>());
		const observer = new Observer(entries => {
			if (visible.isDisposed) return;
			for (const { target, isIntersecting } of entries) {
				const card = covers.get(target)!;
				const key = artifactCardId(card);
				if (!isIntersecting) {
					visible.deleteAndDispose(target);
					this.displayedPreviews.delete(key);
					target.replaceChildren();
					continue;
				}
				visible.set(target, autorunWithStore((reader, store) => {
					const version = card.previewVersion?.read(reader);
					if (target.firstChild && this.displayedPreviews.get(key)?.version === version) return;
					const controller = new AbortController();
					store.add(toDisposable(() => controller.abort()));
					void this.loadPreview(card, target, version, controller.signal);
				}));
			}
		});
		this.artifactCards.add(toDisposable(() => observer.disconnect()));
		for (const cover of covers.keys()) observer.observe(cover);
	}

	private async loadPreview(card: ArtifactCard, cover: Element, version: string | number | undefined, signal: AbortSignal): Promise<void> {
		try {
			const content = await this.catalog.getPreview(card, cover.ownerDocument, signal);
			if (signal.aborted) return;
			const key = artifactCardId(card);
			if (content) {
				this.displayedPreviews.set(key, { content, version });
				cover.replaceChildren(content);
			} else {
				this.displayedPreviews.delete(key);
				cover.replaceChildren();
			}
		} catch {
			// A missing or unsupported preview must not prevent opening the artifact.
		}
	}

	private filteredCards(): readonly ArtifactCard[] {
		return this.filter === 'shared' ? [] : selectArtifactCards(this.catalog.cards.get(), {
			sort: this.sort, descending: this.descending, owner: this.owner, kind: this.kind,
		}, this.search.value);
	}

	private renderArtifacts(): void {
		this.resultsDirty = !this.isVisible();
		if (this.resultsDirty) return;
		const focusedCard = this.artifactsDomNode.contains(this.domNode.ownerDocument.activeElement)
			? (this.domNode.ownerDocument.activeElement as HTMLElement).closest<HTMLElement>('[data-artifact-id]')?.dataset.artifactId : undefined;
		this.artifactCards.clear();
		this.dates = [];
		const hasFilters = this.owner !== 'anyone' || this.kind !== 'any';
		this.sortButton?.classList.toggle('filtered', hasFilters);
		this.sortButton?.setAttribute('aria-label', hasFilters ? localize('sessions.artifacts.filtersActive', 'Sort and filter, filters active') : this.sortAction.label);
		this.artifactsDomNode.replaceChildren();
		const cards = this.filteredCards();
		const restoring = this.filter !== 'shared' && this.catalogSources.some(source => source.isRestoring?.get());
		this.artifactsDomNode.setAttribute('aria-busy', String(restoring));
		for (const source of this.filter === 'shared' ? [] : this.catalogSources) {
			const error = source.error?.get();
			if (error) this.artifactsDomNode.append(h(this.domNode.ownerDocument, 'p', { className: 'ash-artifacts-empty', attributes: { role: 'status' } }, error));
		}
		// Keep visible previews mounted through the next IntersectionObserver delivery.
		const previous = new Map(this.displayedPreviews);
		this.displayedPreviews.clear();
		if (cards.length) {
			const grid = h(this.domNode.ownerDocument, 'div', { className: 'ash-artifacts-work-grid' });
			this.artifactsDomNode.append(grid);
			const previews = new Map<Element, ArtifactCard>();
			for (const card of cards) {
				const cover = this.renderCard(card, grid);
				if (!card.createPreview) continue;
				const key = artifactCardId(card);
				const preview = previous.get(key);
				if (preview) {
					cover.append(preview.content);
					this.displayedPreviews.set(key, preview);
				}
				previews.set(cover, card);
			}
			this.observePreviews(previews);
		} else {
			const message = restoring ? localize('sessions.artifacts.loading', 'Loading artifacts…') : this.filter === 'shared' ? localize('sessions.artifacts.noShared', 'No artifacts have been shared with you.')
				: this.search.value.trim() || hasFilters ? localize('sessions.artifacts.noMatches', 'No artifacts match these filters.') : localize('sessions.artifacts.empty', 'Your work will appear here.');
			this.artifactsDomNode.append(h(this.domNode.ownerDocument, 'p', { className: 'ash-artifacts-empty' }, message));
		}
		if (focusedCard) {
			Array.from(this.artifactsDomNode.querySelectorAll<HTMLElement>('[data-artifact-id]')).find(card => card.dataset.artifactId === focusedCard)?.focus();
		}
	}

	private renderCard(card: ArtifactCard, container: HTMLElement): HTMLElement {
		const button = this.artifactCards.add(new Button(container, { ...defaultButtonStyles, presentation: 'secondary', label: card.title, title: card.title, onClick: () => { this.returnToCard = artifactCardId(card); void this.commands.executeCommand(card.command.id, ...card.command.args).catch(error => this.notifications.error(error)); } }));
		button.element.classList.add('ash-artifacts-card', card.kind);
		const actions = card.contextActions;
		if (actions?.length) {
			const showMenu = (event: Event) => {
				event.preventDefault();
				event.stopPropagation();
				this.contextMenus.showContextMenu({
					getAnchor: () => button.element,
					getActions: () => actions.map(action => ({
						id: action.id, label: action.label, tooltip: '', enabled: true, icon: action.icon,
						run: () => this.commands.executeCommand(action.id, ...action.args),
					})),
				});
			};
			this.artifactCards.add(addDisposableListener(button.element, 'contextmenu', showMenu));
			this.artifactCards.add(addDisposableListener(button.element, 'keydown', event => {
				if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') showMenu(event);
			}));
		}
		button.element.setAttribute('aria-label', `${card.title}, ${card.detail}`);
		button.element.dataset.artifactId = artifactCardId(card);
		if (card.workspaceKey) { button.element.dataset.artifactWorkspace = card.workspaceKey; }
		if (card.artifactResource) button.element.dataset.artifactResource = card.artifactResource;
		const illustration = this.createIllustration(card.kind);
		const cover = h(illustration.ownerDocument, 'span', { className: 'ash-artifacts-cover' });
		illustration.append(cover);
		button.element.prepend(illustration);
		const timestamp = card.modifiedAt ?? card.createdAt;
		const date = h(this.domNode.ownerDocument, 'time', { className: 'ash-artifacts-card-detail', attributes: { id: artifactResultsIds.nextId() } }) as HTMLTimeElement;
		if (timestamp !== undefined) date.dateTime = new Date(timestamp).toISOString();
		const formatted = artifactDate(timestamp);
		const prefix = card.showDetailWithDate ? card.detail + ' · ' : '';
		date.textContent = prefix + formatted.label;
		date.title = formatted.title;
		button.element.setAttribute('aria-describedby', date.id);
		button.element.append(date);
		this.dates.push({ element: date, timestamp, prefix });
		return cover;
	}

	public static getFocused(element: HTMLElement): ArtifactsView | undefined {
		const root = element.closest('.ash-artifacts');
		return root ? pages.get(root) : undefined;
	}

	// The gallery has one fixed input. Its filters and scroll position belong to the pane.
	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> { signal.throwIfAborted(); }
	public override clearInput(): void { }

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		if (!visible) this.sortDropdown.hide();
		this.dateTimer.cancel();
		if (visible) {
			if (this.resultsDirty) this.renderArtifacts();
			else this.updateDates();
			this.dateTimer.cancelAndSet(() => this.updateDates(), 60_000);
		}
	}
	public override layout(dimension: IDimension): void {
		this.domNode.classList.toggle('narrow', dimension.width < 600);
		this.domNode.classList.toggle('compact', dimension.width < 420);
	}
	public override focus(): void {
		const key = this.returnToCard;
		this.returnToCard = undefined;
		const card = key ? Array.from(this.artifactsDomNode.querySelectorAll<HTMLElement>('[data-artifact-id]'))
			.find(card => card.dataset.artifactId === key || card.dataset.artifactWorkspace === key) : undefined;
		(card ?? this.domNode).focus();
	}
	public getWorkspaceAccessibilityHelp(): undefined { return undefined; }
	public getAccessibleContent(): string {
		const cards = this.filteredCards();
		return [localize('sessions.artifacts.title', 'Artifacts'), ...chatCreationKinds.map(getArtifactTitle), ...cards.map(card => `${card.title}: ${card.detail}, ${artifactDate(card.modifiedAt ?? card.createdAt).label}`)].join('\n');
	}
	protected override disposeCore(): void { pages.delete(this.domNode); super.disposeCore(); this.domNode?.remove(); }
}
