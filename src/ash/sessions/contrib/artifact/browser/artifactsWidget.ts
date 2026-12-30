import { type ServicesAccessor, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import type { IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { activeChatDraft, type ChatDraftTarget } from '../../chat/browser/chatDraftContext.js';
import { LibraryEditor } from '../../library/browser/libraryEditor.js';
import { activeModeKey } from '../common/artifactStorage.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { addDisposableListener, getWindow, h, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import { Iterable } from '../../../../base/common/iterator.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { IntervalTimer } from '../../../../base/common/async.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactCardPreview, ArtifactCardWidget, type ArtifactCardWidgetOptions } from './artifactCardWidget.js';
import { ArtifactCardActions } from './artifactCardActions.js';
import { artifactFoldersKey } from './artifactFolders.js';
import { type ArtifactCatalog, artifactCardId, createLibraryArtifactCatalog, type ArtifactCard } from './artifactCatalog.js';
import { artifactDate, selectArtifactCards, type ArtifactSort, type ArtifactOwner } from './artifactCatalogFilter.js';
import { localize, localize2 } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { appendArtifactIcon, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { NewArtifactWidget } from './newArtifactWidget.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import type { ILibrarySectionHost, ILibrarySectionWidget, LibraryFolder, LibraryFolderProvider } from '../../library/browser/library.js';
import { registerLibraryToolbarActions } from '../../library/browser/libraryActions.js';
import { createLibraryMessage, emptyFolderLabel, folderLabel, LibraryFolders, LibraryToolbar } from '../../library/browser/libraryWidgets.js';
import './artifactsWidget.css';

const artifactResultsIds = new IdGenerator('ash-artifacts-results-');
const filterId = 'sessions.artifacts.sortAndFilter';

export function registerArtifactCatalogActions(): void {
	registerLibraryToolbarActions(Menus.ArtifactCatalogToolbar, filterId, localize2('sessions.artifacts.sortAndFilter', 'Sort and filter'), localize2('sessions.artifacts.layout', 'Artifact view'));
}

export class ArtifactsWidget extends Disposable implements ILibrarySectionWidget {
	public static readonly id = 'artifacts';
	public static get title(): string { return localize('sessions.artifacts.title', 'Artifacts'); }
	public draftTarget: ChatDraftTarget | undefined;
	private readonly domNode: HTMLElement;
	private visible = false;
	private readonly artifactsDomNode: HTMLElement;
	private readonly grid: HTMLElement;
	private readonly folderStore = this._register(new DisposableStore());
	private readonly cardPress = this._register(new MutableDisposable());
	private readonly cardWidgets = this._register(new DisposableMap<string, ArtifactCardWidget>());
	private readonly observePreview: ArtifactCardWidgetOptions['observe'];
	private resultsDirty = true;
	private readonly toolbar: LibraryToolbar;
	private readonly catalog: ArtifactCatalog;
	private readonly cardActions: ArtifactCardActions;
	private readonly creation: NewArtifactWidget;
	private readonly artifactSearch: SessionsSearchBox;
	private sort: ArtifactSort = 'modified';
	private descending = true;
	private owner: ArtifactOwner = 'anyone';
	private readonly folders: LibraryFolders;
	private kind: ArtifactCard['kind'] | 'any' = 'any';
	private readonly dateTimer = this._register(new IntervalTimer());
	private folderDates: { element: HTMLTimeElement; timestamp: number | undefined; prefix: string; }[] = [];
	private returnToCard: string | undefined;

	constructor(
		{ scope, search, actions, content, panelId, layout, getShared, createItems }: ILibrarySectionHost,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.domNode = scope;
		this.observePreview = this.createPreviewObserver();
		this.catalog = getShared(createLibraryArtifactCatalog);
		this.cardActions = instantiation.createInstance(ArtifactCardActions);
		this._register(storageService.onDidChangeValue(event => {
			if (event.scope === StorageScope.WORKSPACE && event.key === artifactFoldersKey) this.renderArtifacts();
		}));
		this._register(autorun(reader => {
			for (const source of this.catalog.sources) {
				const key = source.activeWorkspaceKey?.read(reader);
				if (key) this.returnToCard = key;
			}
		}));
		const { ownerDocument } = content;
		content.classList.add('ash-artifacts-widget');
		actions.classList.add('ash-catalog-tools');
		this.artifactSearch = this._register(new SessionsSearchBox(search, localize('sessions.artifacts.search', 'Search artifacts'), { ariaControls: panelId }));
		this.artifactsDomNode = h(ownerDocument, 'div', { className: 'ash-artifacts-results', attributes: { id: artifactResultsIds.nextId(), 'aria-live': 'polite' } });
		this.grid = createItems();
		this.grid.classList.add('ash-artifacts-work-grid');
		this.toolbar = this._register(instantiation.createInstance(LibraryToolbar, actions, this.artifactsDomNode, layout, {
			menu: Menus.ArtifactCatalogToolbar, filterId, buttonClassName: 'ash-artifacts-sort',
			ariaLabel: localize('sessions.artifacts.actions', 'Artifact actions'),
			activeLabel: localize('sessions.artifacts.filtersActive', 'Sort and filter, filters active'),
			actions: () => this.getCatalogActions(),
		}));
		const storage = this.cardActions.folders;
		this.folders = this._register(instantiation.createInstance(LibraryFolders, this.artifactsDomNode, {
			backLabel: localize('sessions.library.backToArtifacts', 'Back to artifacts'),
			deleteDetail: localize('sessions.library.keepArtifacts', 'The artifacts in this folder will stay in your library.'),
			create: name => storage.create(name),
			rename: (id, name) => storage.rename(id, name),
			delete: id => storage.delete(id),
			navigate: keepFilters => {
				if (!keepFilters) {
					this.artifactSearch.inputElement.value = '';
					this.kind = 'any';
					this.owner = 'anyone';
				}
				this.renderArtifacts();
			},
			focusSearch: () => this.artifactSearch.focus(),
		} satisfies LibraryFolderProvider));
		this.creation = this._register(instantiation.createInstance(NewArtifactWidget, actions, this.folders));
		this._register(this.artifactSearch.onDidChange(() => this.renderArtifacts()));
		content.append(this.creation.domNode, this.artifactsDomNode);
		// Blurring the adjacent editor can autosave and reorder cards before the click lands.
		this._register(addDisposableListener(this.artifactsDomNode, 'pointerdown', event => {
			if (event.button !== 0 || !event.isPrimary) return;
			const owner = getWindow(this.artifactsDomNode);
			const listeners = this.cardPress.value = new DisposableStore();
			const release = () => {
				this.cardPress.value = scheduleAtNextAnimationFrame(owner, () => {
					this.cardPress.clear();
					if (this.resultsDirty) this.renderArtifacts();
				});
			};
			listeners.add(addDisposableListener(owner, 'pointerup', release, true));
			listeners.add(addDisposableListener(owner, 'pointercancel', release, true));
			listeners.add(addDisposableListener(owner, 'blur', release));
		}, true));
		this._register(autorun(reader => {
			this.catalog.cards.read(reader);
			for (const source of this.catalog.sources) {
				source.isRestoring?.read(reader);
				source.error?.read(reader);
			}
			if (this.cardPress.value) this.resultsDirty = true;
			else this.renderArtifacts();
		}));
	}

	private updateDates(): void {
		for (const [, widget] of this.cardWidgets) widget.updateDate();
		for (const { element, timestamp, prefix } of this.folderDates) {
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
		const folders = Array.from(this.cardActions.folders.list()).sort((a, b) => a.name.localeCompare(b.name));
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
				...this.catalog.sources.flatMap(source => source.filterKind ? [typeChoice(source.filterKind, getArtifactTitle(source.filterKind))] : []),
			]),
			...(folders.length ? [new SubmenuAction('artifacts.folder', folderLabel, [
				choice('artifacts.folder.all', localize('sessions.artifacts.allFolders', 'All folders'), this.folders.currentId === undefined, () => { this.folders.currentId = undefined; }),
				...folders.map(({ id, name }) => choice(`artifacts.folder.${id}`, name, this.folders.currentId === id, () => { this.folders.currentId = id; })),
			])] : []),
			new Separator(),
			{
				id: 'artifacts.reset', tooltip: '', label: localize('sessions.artifacts.resetFilters', 'Reset filters'), enabled: true, run: () => {
					this.sort = 'modified'; this.descending = true; this.owner = 'anyone'; this.artifactSearch.inputElement.value = '';
					this.kind = 'any'; this.folders.currentId = undefined;
					this.renderArtifacts();
				}
			},
		];
	}

	private createPreviewObserver(): ArtifactCardWidgetOptions['observe'] {
		const listeners = new Map<Element, (visible: boolean) => void>();
		const Observer = getWindow(this.domNode).IntersectionObserver;
		if (!Observer) return undefined;
		const observer = new Observer(entries => {
			for (const { target, isIntersecting } of entries) listeners.get(target)?.(isIntersecting);
		});
		this._register(toDisposable(() => observer.disconnect()));
		return (cover, onVisibility) => {
			listeners.set(cover, onVisibility);
			observer.observe(cover);
			return toDisposable(() => {
				observer.unobserve(cover);
				listeners.delete(cover);
			});
		};
	}

	private filteredCards(folders = this.cardActions.folders.list()): readonly ArtifactCard[] {
		const membership = new Map(folders.flatMap(folder => folder.items.map(id => [id, folder] as const)));
		const cards = this.catalog.cards.get().map(card => {
			const folder = membership.get(artifactCardId(card));
			return folder ? { ...card, folder: folder.name } : card;
		});
		const current = this.folders.currentId;
		return selectArtifactCards(current ? cards.filter(card => membership.get(artifactCardId(card))?.id === current) : cards, {
			sort: this.sort, descending: this.descending, owner: this.owner, kind: this.kind,
		}, this.artifactSearch.value);
	}

	private renderArtifacts(): void {
		this.resultsDirty = !this.visible;
		if (this.resultsDirty) return;
		const restoreFolderFocus = this.folders.rememberFocus();
		const allFolders = this.cardActions.folders.list();
		const current = allFolders.find(folder => folder.id === this.folders.currentId);
		if (!current) this.folders.currentId = undefined;
		const focused = this.findCard(widget => !!widget.focusedPart);
		const part = focused?.focusedPart;
		this.folderStore.clear();
		this.folderDates = [];
		const hasFilters = this.owner !== 'anyone' || this.kind !== 'any' || !!this.folders.currentId;
		this.toolbar.setFiltered(hasFilters);
		this.creation.setFiltered(hasFilters || !!this.artifactSearch.value.trim());
		const { grid } = this;
		for (const child of Array.from(this.artifactsDomNode.children)) {
			if (child !== grid) child.remove();
		}
		const cards = this.filteredCards(allFolders);
		const present = new Set(cards.map(artifactCardId));
		for (const id of this.cardWidgets.keys()) {
			if (!present.has(id)) this.cardWidgets.deleteAndDispose(id);
		}
		const restoring = this.catalog.sources.some(source => source.isRestoring?.get());
		this.artifactsDomNode.setAttribute('aria-busy', String(restoring));
		for (const source of this.catalog.sources) {
			const error = source.error?.get();
			if (error) {
				const message = createLibraryMessage(this.domNode.ownerDocument, error);
				this.artifactsDomNode.insertBefore(message, grid.parentNode ? grid : null);
			}
		}
		const query = this.artifactSearch.value.trim().toLocaleLowerCase();
		const folders = current ? [] : allFolders.filter(folder =>
			(!query || folder.name.toLocaleLowerCase().includes(query)) &&
			((this.kind === 'any' && this.owner === 'anyone') || cards.some(card => card.folder === folder.name)));
		if (current) this.artifactsDomNode.insertBefore(this.folders.createHeader(this.folderStore, current), grid.parentNode ? grid : null);
		if (cards.length || folders.length) {
			if (!grid.parentNode) this.artifactsDomNode.append(grid);
			const items: HTMLElement[] = [];
			for (const folder of folders) {
				const members = Iterable.filter(cards, card => card.folder === folder.name);
				items.push(this.renderFolder(grid, folder, folder.modifiedAt, members));
			}
			for (const card of cards) items.push(this.renderCard(card).element);
			// Leave unchanged cards connected so hover, focus and pending preview reads survive restoration.
			let next = grid.firstElementChild;
			for (const item of items) {
				if (item !== next) grid.insertBefore(item, next);
				next = item.nextElementSibling;
			}
			if (focused && !focused.focusedPart) this.cardWidgets.get(focused.id)?.focus(part);
		} else {
			grid.remove();
			const message = restoring ? localize('sessions.artifacts.loading', 'Loading artifacts…')
				: this.folders.currentId && !query && this.kind === 'any' && this.owner === 'anyone' ? emptyFolderLabel
					: query || hasFilters ? localize('sessions.artifacts.noMatches', 'No artifacts match these filters.') : localize('sessions.artifacts.empty', 'Your work will appear here.');
			this.artifactsDomNode.append(createLibraryMessage(this.domNode.ownerDocument, message));
		}
		restoreFolderFocus();
	}

	private findCard(predicate: (widget: ArtifactCardWidget) => boolean): ArtifactCardWidget | undefined {
		for (const [, widget] of this.cardWidgets) {
			if (predicate(widget)) return widget;
		}
		return undefined;
	}

	private renderCard(card: ArtifactCard): ArtifactCardWidget {
		const id = artifactCardId(card);
		const existing = this.cardWidgets.get(id);
		const showFolder = !this.folders.currentId;
		if (existing?.tryUpdate(card, showFolder)) return existing;
		return this.cardWidgets.set(id, this.instantiation.createInstance(ArtifactCardWidget, this.grid, card, {
			showFolder, actions: this.cardActions, catalog: this.catalog, observe: this.observePreview, preview: existing?.preview,
			onOpen: () => {
				this.returnToCard = id;
				void this.commands.executeCommand(card.command.id, ...card.command.args).catch(error => this.notifications.error(error));
			},
		}));
	}

	private renderFolder(grid: HTMLElement, folder: LibraryFolder, modifiedAt: number | undefined, members: Iterable<ArtifactCard>): HTMLElement {
		const detail = modifiedAt === undefined ? folderLabel : this.folderDate(modifiedAt, folderLabel + ' · ');
		const item = this.folderStore.add(this.folders.createItem(grid, folder, detail, true));
		item.button.classList.add('ash-artifacts-card');
		item.createFolderCover(members, ({ fallback, preview }, member) => {
			appendArtifactIcon(member.kind, fallback);
			if (member.createPreview) {
				this.folderStore.add(new ArtifactCardPreview(preview, member, { catalog: this.catalog, observe: this.observePreview }));
			}
		});
		return item.element;
	}

	private folderDate(timestamp: number, prefix: string): HTMLTimeElement {
		const date = h(this.domNode.ownerDocument, 'time') as HTMLTimeElement;
		date.dateTime = new Date(timestamp).toISOString();
		const formatted = artifactDate(timestamp);
		date.textContent = prefix + formatted.label;
		date.title = formatted.title;
		this.folderDates.push({ element: date, timestamp, prefix });
		return date;
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (!visible) {
			this.cardPress.clear();
			this.dateTimer.cancel();
			this.creation.hide();
			this.toolbar.hide();
			for (const [, widget] of this.cardWidgets) widget.hideMenu();
			return;
		}
		if (this.resultsDirty) this.renderArtifacts();
		else this.updateDates();
		this.dateTimer.cancelAndSet(() => this.updateDates(), 60_000);
	}

	public onDidLeave(): void { this.draftTarget = undefined; }

	public focus(): void {
		const key = this.returnToCard;
		this.returnToCard = undefined;
		const widget = key ? this.cardWidgets.get(key) ?? this.findCard(item => item.card.workspaceKey === key) : undefined;
		if (widget) widget.focus();
		else this.domNode.focus();
	}

	public getAccessibilityHelp(): string {
		return localize('sessions.artifacts.catalogHelp', 'In Artifacts, open New to choose a type, create a folder, or hide or show creation shortcuts. Searching, filtering or opening a folder temporarily hides the shortcuts. When the row overflows, Scroll left and Scroll right reveal more cards. Press Enter on a creation card to select its type in New Chat. The editor opens when the first content is saved. Press Enter on a saved artifact to open it in an editor tab. Search filters by title or folder name. Sort and filter opens a menu with Sort by, Owner and Type submenus. Use Right to open a submenu and Left to return; Escape closes the menu and returns focus to its button. Sort by Last edited, Date created or Name, in ascending or descending order. Owner, Type and Folder filters combine with search. Reset filters restores the defaults. Hover or focus a saved card to reveal More actions, or press Shift+F10. Move to searches or creates a folder. Use More actions on a folder or beside its title to rename or delete it. Cards show the last modified date, or the creation date when no modification date is available; opening a file does not change its date. Missing dates sort last. Choose Grid view or List view to change how artifacts appear.');
	}

	public getAccessibleContent(): string {
		const cards = this.filteredCards();
		const shortcuts = [localize('sessions.library.new', 'New'), ...(this.creation.domNode.hidden ? [] : chatCreationKinds.map(getArtifactTitle))];
		return [ArtifactsWidget.title, ...shortcuts, ...cards.map(card => `${card.title}: ${card.detail}, ${artifactDate(card.modifiedAt ?? card.createdAt).label}`)].join('\n');
	}
}

function catalog(editor: LibraryEditor): ArtifactsWidget | undefined {
	const section = editor.getSection(ArtifactsWidget.id);
	return section instanceof ArtifactsWidget ? section : undefined;
}

export function libraryDraftTarget(accessor: ServicesAccessor) {
	const editor = accessor.getOptional(IEditorService)?.activeEditorPane;
	if (editor instanceof LibraryEditor && editor.isVisible() && editor.domNode.checkVisibility()) return catalog(editor)?.draftTarget;
	return undefined;
}

export function prepareArtifactCatalog(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): () => void {
	const storage = accessor.get(IStorageService);
	const editors = accessor.get(IEditorService);
	const current = editors.activeEditorPane;
	const origin = options?.source ? undefined : current instanceof LibraryEditor && current.isVisible()
		? catalog(current)?.draftTarget : activeChatDraft(accessor);
	return () => {
		storage.remove(activeModeKey, StorageScope.WORKSPACE);
		const editor = editors.activeEditorPane;
		const page = editor instanceof LibraryEditor && catalog(editor);
		if (page) page.draftTarget = origin;
	};
}
