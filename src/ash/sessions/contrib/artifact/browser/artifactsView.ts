import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { createCatalogPage } from '../../../browser/ui/catalogPage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, getWindow, h, stopEvent, type IDimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import { DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, autorunWithStore, observableValue } from '../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IAccessibleViewService, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IntervalTimer } from '../../../../base/common/async.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { SubmenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { LibraryCatalogToolbar } from './artifactCatalogToolbar.js';
import { ArtifactCardActions } from './artifactCardActions.js';
import { artifactFoldersKey, folderSearchViewItem } from './artifactFolders.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ArtifactCatalog, artifactCardId } from './artifactCatalog.js';
import { artifactDate, selectArtifactCards, type ArtifactSort, type ArtifactOwner } from './artifactCatalogFilter.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { createArtifactCatalogSources, type ArtifactCard, type ArtifactCatalogSource } from './artifactWorkspaceRegistry.js';
import { appendArtifactIcon, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { NewArtifactWidget } from './newArtifactWidget.js';
import { SavedAssetsView } from './savedAssetsView.js';
import type { ChatDraftTarget } from '../../chat/browser/chatDraftContext.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { IChatWorkspaceListModel } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { RecentChats } from '../../projects/browser/views/projectRecents.js';
import { Lxicon } from '../../../../base/common/lxicons.js';

type LibraryTab = 'artifacts' | 'chats' | 'assets';

const pages = new WeakMap<Element, ArtifactsView>();
const artifactResultsIds = new IdGenerator('ash-artifacts-results-');

/** The gallery stays in the navigation group while documents live in their own editor group. */
export class ArtifactsView extends EditorPane {
	public static readonly ID = 'sessions.editor.artifactsHome';
	public readonly id = ArtifactsView.ID;
	public draftTarget: ChatDraftTarget | undefined;
	public domNode!: HTMLElement;
	private readonly catalogSources: readonly ArtifactCatalogSource[];
	private artifactsDomNode!: HTMLElement;
	private readonly artifactCards = this._register(new DisposableStore());
	private resultsDirty = true;
	private catalogToolbar!: LibraryCatalogToolbar;
	private readonly catalog: ArtifactCatalog;
	private readonly cardActions: ArtifactCardActions;
	private openCardMenu: SubmenuEntryActionViewItem | undefined;
	private tab: LibraryTab = 'artifacts';
	private creation!: NewArtifactWidget;
	private artifactSearch!: SessionsSearchBox;
	private readonly chatsVisible = observableValue(this, false);
	private chatResults!: HTMLElement;
	private savedAssets?: SavedAssetsView;
	private assetResults!: HTMLElement;
	private sort: ArtifactSort = 'modified';
	private descending = true;
	private owner: ArtifactOwner = 'anyone';
	private kind: ArtifactCard['kind'] | 'any' = 'any';
	private readonly displayedPreviews = new Map<string, { content: Element; version: string | number | undefined; }>();
	private readonly dateTimer = this._register(new IntervalTimer());
	private dates: { element: HTMLTimeElement; timestamp: number | undefined; prefix: string; }[] = [];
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
		this.cardActions = instantiation.createInstance(ArtifactCardActions);
		this._register(storageService.onDidChangeValue(event => {
			if (event.scope === StorageScope.WORKSPACE && event.key === artifactFoldersKey && this.artifactsDomNode) this.renderArtifacts();
		}));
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
		const title = localize('sessions.library.title', 'Your library');
		this.domNode = h(ownerDocument, 'section', { className: 'ash-artifacts', attributes: { role: 'region', tabindex: '-1', 'aria-label': title } });
		parent.append(this.domNode);
		pages.set(this.domNode, this);
		this._register(contextKeys.createScoped(this.domNode)).createKey('sessionsArtifactsFocused', true);
		const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.Artifacts);
		if (hint) { this.domNode.setAttribute('aria-description', hint); }
		const { column, header, toolbar, scroll } = createCatalogPage(this.domNode, title);
		this._register(scroll).element.classList.add('ash-artifacts-home');
		const panelId = artifactResultsIds.nextId();
		const tabs = ([
			{ id: 'artifacts', label: localize('sessions.artifacts.title', 'Artifacts') },
			{ id: 'chats', label: localize('sessions.list.chats', 'Chats') },
			{ id: 'assets', label: localize('sessions.assets.title', 'Assets') },
		] as const).map(tab => ({ ...tab, value: tab.id, tabId: `${panelId}-${tab.id}`, panelId }));
		const panel = h(ownerDocument, 'div', { className: 'ash-library-panel', attributes: { id: panelId, role: 'tabpanel' } });
		const searches = h(ownerDocument, 'div', { className: 'ash-library-search' });
		header.insertBefore(searches, toolbar);
		const search = (label: string) => this._register(new SessionsSearchBox(searches, label, { ariaControls: panelId }));
		this.artifactSearch = search(localize('sessions.artifacts.search', 'Search artifacts'));
		const chatSearch = search(localize('sessions.library.searchChats', 'Search chats'));
		const assetSearch = search(localize('sessions.assets.search', 'Search assets'));
		const navigation = this._register(new TabList<LibraryTab>(toolbar, {
			ariaLabel: title, presentation: 'underline', onActivate: tab => selectTab(tab),
		}));
		navigation.element.classList.add('ash-catalog-tabs');
		const actions = h(ownerDocument, 'div', { className: 'ash-library-actions' });
		toolbar.append(actions);
		const tools = h(ownerDocument, 'div', { className: 'ash-library-tools' });
		const assetTools = h(ownerDocument, 'div', { className: 'ash-library-tools', properties: { hidden: true } });
		actions.append(tools, assetTools);
		const newChat = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'primary', icon: Lxicon.add, label: localize('sessions.library.newChat', 'New chat'),
			onClick: () => void this.commands.executeCommand('sessions.newSession').catch(error => this.notifications.error(error)),
		}));
		this.artifactsDomNode = h(ownerDocument, 'div', { className: 'ash-artifacts-results', attributes: { id: artifactResultsIds.nextId(), 'aria-live': 'polite' } });
		this.catalogToolbar = this._register(instantiation.createInstance(LibraryCatalogToolbar, tools, this.artifactsDomNode, () => this.getCatalogActions()));
		this.creation = this._register(instantiation.createInstance(NewArtifactWidget, tools));
		this._register(this.artifactSearch.onDidChange(() => this.renderArtifacts()));
		const artifacts = h(ownerDocument, 'div', {}, this.creation.domNode, this.artifactsDomNode);
		this.chatResults = h(ownerDocument, 'div', { className: 'ash-library-chats' });
		this.assetResults = h(ownerDocument, 'div');
		panel.append(artifacts, this.chatResults, this.assetResults);
		column.append(panel);
		this.createChats(chatSearch, scroll.scrollableElement);
		const selectTab = (tab: LibraryTab) => {
			this.tab = tab;
			const chats = tab === 'chats';
			navigation.setTabs(tabs, tab);
			panel.setAttribute('aria-labelledby', `${panelId}-${tab}`);
			tools.hidden = artifacts.hidden = this.artifactSearch.element.hidden = tab !== 'artifacts';
			newChat.element.hidden = this.chatResults.hidden = chatSearch.element.hidden = !chats;
			this.assetResults.hidden = assetSearch.element.hidden = tab !== 'assets';
			if (tab === 'assets' && !this.savedAssets) {
				this.savedAssets = this._register(instantiation.createInstance(SavedAssetsView, this.assetResults, { search: assetSearch, tools: assetTools }, undefined));
			}
			this.savedAssets?.setVisible(tab === 'assets' && this.isVisible());
			this.chatsVisible.set(chats && this.isVisible());
			if (tab !== 'artifacts') {
				this.creation.hide();
				this.catalogToolbar.hide();
				this.openCardMenu?.hide();
			} else if (this.resultsDirty) {
				this.renderArtifacts();
			}
		};
		selectTab(this.tab);
		this._register(autorun(reader => {
			this.catalog.cards.read(reader);
			for (const source of this.catalogSources) {
				source.isRestoring?.read(reader);
				source.error?.read(reader);
			}
			this.renderArtifacts();
		}));
	}

	private createChats(search: SessionsSearchBox, viewport: HTMLElement): void {
		const { ownerDocument } = viewport;
		const message = h(ownerDocument, 'p', { className: 'ash-artifacts-empty', attributes: { role: 'status' } });
		const rows = h(ownerDocument, 'div');
		this.chatResults.append(rows, message);
		const query = observableValue(this, '');
		this._register(search.onDidChange(value => query.set(value.trim().toLocaleLowerCase())));
		this._register(autorunWithStore((reader, store) => {
			if (!this.chatsVisible.read(reader)) return;
			const model = this.instantiation.get(IChatWorkspaceListModel);
			store.add(model.attach(getWindow(viewport), () => this.chatsVisible.get()));
			const list = store.add(this.instantiation.createInstance(RecentChats, rows));
			store.add(autorun(r => {
				const snapshot = model.snapshot.read(r);
				const filter = query.read(r);
				// Pinned, grouped and project rows can all point to the same conversation.
				const chats = snapshot.sections.flatMap(section => [...section.rows, ...section.projects.flatMap(project => project.rows)]);
				chats.push(...(snapshot.forkEntries ?? []));
				const matches = chats.filter(chat => chat.title.toLocaleLowerCase().includes(filter));
				list.setRows(matches);
				message.hidden = matches.length > 0;
				message.textContent = snapshot.loading ? localize('sessions.library.loadingChats', 'Loading chats…')
					: filter ? localize('sessions.library.noMatches', 'No matching chats.') : localize('sessions.library.noChats', 'Your chats will appear here.');
			}));
			store.add(addDisposableListener(viewport, 'scroll', () => {
				if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 100) model.loadMore?.();
			}));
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
				choice(`artifacts.owner.${value}`, label, this.owner === value, () => { this.owner = value; }))),
			new SubmenuAction('artifacts.type', localize('sessions.artifacts.type', 'Type'), [
				typeChoice('any', localize('sessions.artifacts.anyType', 'Any')),
				...chatCreationKinds.map(kind => typeChoice(kind, getArtifactTitle(kind))),
				...this.catalogSources.flatMap(source => source.filterKind ? [typeChoice(source.filterKind, getArtifactTitle(source.filterKind))] : []),
			]),
			new Separator(),
			{
				id: 'artifacts.reset', tooltip: '', label: localize('sessions.artifacts.resetFilters', 'Reset filters'), enabled: true, run: () => {
					this.sort = 'modified'; this.descending = true; this.owner = 'anyone'; this.artifactSearch.inputElement.value = '';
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
		const folders = this.cardActions.folders.membership();
		const cards = this.catalog.cards.get().map(card => {
			const folder = folders.get(artifactCardId(card));
			return folder ? { ...card, folder } : card;
		});
		return selectArtifactCards(cards, {
			sort: this.sort, descending: this.descending, owner: this.owner, kind: this.kind,
		}, this.artifactSearch.value);
	}

	private renderArtifacts(): void {
		this.resultsDirty = !this.isVisible() || this.tab !== 'artifacts';
		if (this.resultsDirty) return;
		const active = this.domNode.ownerDocument.activeElement;
		const focusedItem = this.artifactsDomNode.contains(active) ? active?.closest('.ash-artifacts-item') : undefined;
		const focusedCard = focusedItem?.querySelector<HTMLElement>('[data-artifact-id]')?.dataset.artifactId;
		const focusedMore = active?.classList.contains('ash-artifacts-more');
		this.artifactCards.clear();
		this.openCardMenu = undefined;
		this.dates = [];
		const hasFilters = this.owner !== 'anyone' || this.kind !== 'any';
		this.catalogToolbar.setFiltered(hasFilters);
		this.creation.setFiltered(hasFilters || !!this.artifactSearch.value.trim());
		this.artifactsDomNode.replaceChildren();
		const cards = this.filteredCards();
		const restoring = this.catalogSources.some(source => source.isRestoring?.get());
		this.artifactsDomNode.setAttribute('aria-busy', String(restoring));
		for (const source of this.catalogSources) {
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
			const message = restoring ? localize('sessions.artifacts.loading', 'Loading artifacts…')
				: this.artifactSearch.value.trim() || hasFilters ? localize('sessions.artifacts.noMatches', 'No artifacts match these filters.') : localize('sessions.artifacts.empty', 'Your work will appear here.');
			this.artifactsDomNode.append(h(this.domNode.ownerDocument, 'p', { className: 'ash-artifacts-empty' }, message));
		}
		if (focusedCard) {
			const card = Array.from(this.artifactsDomNode.querySelectorAll<HTMLElement>('[data-artifact-id]')).find(card => card.dataset.artifactId === focusedCard);
			(focusedMore ? card?.parentElement?.querySelector<HTMLElement>('.ash-artifacts-more') : card)?.focus();
		}
	}

	private renderCardToolbar(card: ArtifactCard, item: HTMLElement): void {
		const context = this.artifactCards.add(this.contextKeys.getContextKeyService(item).createScoped(item));
		const target = this.cardActions.bind(card, item, context, this.artifactCards);
		let menu: SubmenuEntryActionViewItem;
		const toolbar = this.artifactCards.add(this.instantiation.createInstance(MenuWorkbenchToolBar, item, Menus.ArtifactCardToolbar, {
			ariaLabel: card.title, contextKeyService: context,
			menuOptions: { arg: target, preserveEmptySubmenus: true },
			actionViewItemProvider: (action, options) => {
				if (!(action instanceof SubmenuItemAction) || action.item.submenu !== Menus.ArtifactCardContext) return undefined;
				return menu = new SubmenuEntryActionViewItem(action, {
					showContextMenu: delegate => this.contextMenus.showContextMenu({
						...delegate, anchorAlignment: AnchorAlignment.Right, gap: 6, iconPlacement: 'leading-with-trailing-check',
						menuTarget: { element: item }, getActionViewItem: folderSearchViewItem,
						getMenuClassName: () => 'ash-artifacts-card-menu', submenuClassName: 'ash-artifacts-folder-menu',
					}),
				}, { ...options, iconOnly: true, buttonPresentation: 'secondary', buttonClassName: 'ash-artifacts-more' },
					() => this.cardActions.getActions(card, action.actions));
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		toolbar.element.classList.add('ash-artifacts-card-toolbar');
		const updateLabel = () => menu.setLabel(menu.action.label, localize('sessions.artifacts.more', 'More actions for {0}', card.title));
		updateLabel();
		this.artifactCards.add(toolbar.onDidChangeMenuItems(updateLabel));
		this.artifactCards.add(toolbar.onDidChangeDropdownVisibility(visible => {
			this.openCardMenu = visible ? menu : undefined;
		}));
		this.artifactCards.add(addDisposableListener(item, 'contextmenu', event => {
			stopEvent(event);
			menu.show();
		}));
		this.artifactCards.add(addDisposableListener(item, 'keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			stopEvent(event);
			menu.show(true);
		}));
	}

	private renderCard(card: ArtifactCard, container: HTMLElement): HTMLElement {
		const item = h(container.ownerDocument, 'div', { className: 'ash-artifacts-item' });
		container.append(item);
		const button = this.artifactCards.add(new Button(item, { ...defaultButtonStyles, presentation: 'secondary', label: card.title, title: card.title, onClick: () => { this.returnToCard = artifactCardId(card); void this.commands.executeCommand(card.command.id, ...card.command.args).catch(error => this.notifications.error(error)); } }));
		button.element.classList.add('ash-artifacts-card', card.kind);
		this.renderCardToolbar(card, item);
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
		const prefix = (card.showDetailWithDate ? card.detail + ' · ' : '') + (card.folder ? card.folder + ' · ' : '');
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
		this.chatsVisible.set(visible && this.tab === 'chats');
		this.savedAssets?.setVisible(visible && this.tab === 'assets');
		if (!visible) {
			this.draftTarget = undefined;
			this.creation.hide();
			this.catalogToolbar.hide();
			this.openCardMenu?.hide();
		}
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
		if (this.tab !== 'artifacts') {
			this.domNode.focus();
			return;
		}
		const key = this.returnToCard;
		this.returnToCard = undefined;
		const card = key ? Array.from(this.artifactsDomNode.querySelectorAll<HTMLElement>('[data-artifact-id]'))
			.find(card => card.dataset.artifactId === key || card.dataset.artifactWorkspace === key) : undefined;
		(card ?? this.domNode).focus();
	}
	public getWorkspaceAccessibilityHelp(): undefined { return undefined; }
	public getAccessibleContent(): string {
		if (this.tab === 'assets') return [localize('sessions.assets.title', 'Assets'), this.assetResults.innerText].join('\n');
		if (this.tab === 'chats') return [localize('sessions.list.chats', 'Chats'), this.chatResults.innerText].join('\n');
		const cards = this.filteredCards();
		const shortcuts = this.creation.domNode.hidden ? [localize('sessions.library.new', 'New')] : chatCreationKinds.map(getArtifactTitle);
		return [localize('sessions.artifacts.title', 'Artifacts'), ...shortcuts, ...cards.map(card => `${card.title}: ${card.detail}, ${artifactDate(card.modifiedAt ?? card.createdAt).label}`)].join('\n');
	}
	protected override disposeCore(): void { pages.delete(this.domNode); super.disposeCore(); this.domNode?.remove(); }
}
