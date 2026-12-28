import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, getWindow, h, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IntervalTimer } from '../../../../base/common/async.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactCardPreview, ArtifactCardWidget, type ArtifactCardWidgetOptions } from './artifactCardWidget.js';
import { ArtifactCardActions } from './artifactCardActions.js';
import { artifactFoldersKey } from './artifactFolders.js';
import { type ArtifactCatalog, artifactCardId, createLibraryArtifactCatalog } from './artifactCatalog.js';
import { artifactDate, selectArtifactCards, type ArtifactSort, type ArtifactOwner } from './artifactCatalogFilter.js';
import { localize, localize2 } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { ArtifactCard } from './artifactWorkspaceRegistry.js';
import { appendArtifactIcon, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { NewArtifactWidget } from './newArtifactWidget.js';
import type { ChatDraftTarget } from '../../chat/browser/chatDraftContext.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import type { ILibrarySectionHost, ILibrarySectionWidget } from '../../library/browser/library.js';
import { registerLibraryToolbarActions } from '../../library/browser/libraryActions.js';
import { LibraryItemWidget, LibraryToolbar } from '../../library/browser/libraryWidgets.js';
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
	private readonly cardStore = this._register(new DisposableStore());
	private readonly cardPress = this._register(new MutableDisposable());
	private readonly cardWidgets: ArtifactCardWidget[] = [];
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
	private folder: string | undefined;
	private kind: ArtifactCard['kind'] | 'any' = 'any';
	private readonly dateTimer = this._register(new IntervalTimer());
	private folderDates: { element: HTMLTimeElement; timestamp: number | undefined; prefix: string; }[] = [];
	private returnToCard: string | undefined;

	constructor(
		{ scope, search, actions, content, panelId, layout, getShared }: ILibrarySectionHost,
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
		this.toolbar = this._register(instantiation.createInstance(LibraryToolbar, actions, this.artifactsDomNode, layout, {
			menu: Menus.ArtifactCatalogToolbar, filterId, buttonClassName: 'ash-artifacts-sort',
			ariaLabel: localize('sessions.artifacts.actions', 'Artifact actions'),
			activeLabel: localize('sessions.artifacts.filtersActive', 'Sort and filter, filters active'),
			actions: () => this.getCatalogActions(),
		}));
		this.creation = this._register(instantiation.createInstance(NewArtifactWidget, actions, this.cardActions.folders));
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
		for (const widget of this.cardWidgets) widget.updateDate();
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
		const folders = this.cardActions.folders.names();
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
			...(folders.length ? [new SubmenuAction('artifacts.folder', localize('sessions.artifacts.folder', 'Folder'), [
				choice('artifacts.folder.all', localize('sessions.artifacts.allFolders', 'All folders'), this.folder === undefined, () => { this.folder = undefined; }),
				...folders.map((name, index) => choice(`artifacts.folder.${index}`, name, this.folder === name, () => { this.folder = name; })),
			])] : []),
			new Separator(),
			{
				id: 'artifacts.reset', tooltip: '', label: localize('sessions.artifacts.resetFilters', 'Reset filters'), enabled: true, run: () => {
					this.sort = 'modified'; this.descending = true; this.owner = 'anyone'; this.artifactSearch.inputElement.value = '';
					this.kind = 'any'; this.folder = undefined;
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

	private filteredCards(): readonly ArtifactCard[] {
		const folders = this.cardActions.folders.membership();
		const cards = this.catalog.cards.get().map(card => {
			const folder = folders.get(artifactCardId(card));
			return folder ? { ...card, folder } : card;
		});
		return selectArtifactCards(this.folder ? cards.filter(card => card.folder === this.folder) : cards, {
			sort: this.sort, descending: this.descending, owner: this.owner, kind: this.kind,
		}, this.artifactSearch.value);
	}

	private renderArtifacts(): void {
		this.resultsDirty = !this.visible;
		if (this.resultsDirty) return;
		const active = this.domNode.ownerDocument.activeElement;
		const focusedFolder = this.artifactsDomNode.contains(active) ? active?.closest<HTMLElement>('[data-folder]')?.dataset.folder : undefined;
		const focusedBack = active?.classList.contains('ash-artifacts-back');
		const focused = this.cardWidgets.find(widget => widget.focusedPart);
		const part = focused?.focusedPart;
		// Keep mounted covers through the next IntersectionObserver delivery.
		const previous = new Map<string, ArtifactCardWidget['preview']>();
		for (const widget of this.cardWidgets) {
			if (widget.preview) previous.set(widget.id, widget.preview);
		}
		this.cardStore.clear();
		this.cardWidgets.length = 0;
		this.folderDates = [];
		const hasFilters = this.owner !== 'anyone' || this.kind !== 'any' || !!this.folder;
		this.toolbar.setFiltered(hasFilters);
		this.creation.setFiltered(hasFilters || !!this.artifactSearch.value.trim());
		this.artifactsDomNode.replaceChildren();
		const cards = this.filteredCards();
		const restoring = this.catalog.sources.some(source => source.isRestoring?.get());
		this.artifactsDomNode.setAttribute('aria-busy', String(restoring));
		for (const source of this.catalog.sources) {
			const error = source.error?.get();
			if (error) this.artifactsDomNode.append(h(this.domNode.ownerDocument, 'p', { className: 'ash-artifacts-empty', attributes: { role: 'status' } }, error));
		}
		const query = this.artifactSearch.value.trim().toLocaleLowerCase();
		const folders = this.folder ? [] : this.cardActions.folders.list().filter(folder =>
			(!query || folder.name.toLocaleLowerCase().includes(query)) &&
			((this.kind === 'any' && this.owner === 'anyone') || cards.some(card => card.folder === folder.name)));
		if (this.folder) this.renderFolderHeader(this.folder);
		if (cards.length || folders.length) {
			const grid = h(this.domNode.ownerDocument, 'div', { className: 'ash-library-grid ash-artifacts-work-grid' });
			this.artifactsDomNode.append(grid);
			for (const folder of folders) {
				const members = cards.filter(card => card.folder === folder.name).slice(0, 4);
				this.renderFolder(grid, folder.name, folder.modifiedAt, members);
			}
			for (const card of cards) {
				const id = artifactCardId(card);
				const widget = this.cardStore.add(this.instantiation.createInstance(ArtifactCardWidget, grid, card, {
					showFolder: !this.folder, actions: this.cardActions, catalog: this.catalog, observe: this.observePreview, preview: previous.get(id),
					onOpen: () => {
						this.returnToCard = id;
						void this.commands.executeCommand(card.command.id, ...card.command.args).catch(error => this.notifications.error(error));
					},
				}));
				this.cardWidgets.push(widget);
			}
			if (focused) this.cardWidgets.find(widget => widget.id === focused.id)?.focus(part);
		} else {
			const message = restoring ? localize('sessions.artifacts.loading', 'Loading artifacts…')
				: this.folder && !query && this.kind === 'any' && this.owner === 'anyone' ? localize('sessions.artifacts.emptyFolder', 'This folder is empty.')
					: query || hasFilters ? localize('sessions.artifacts.noMatches', 'No artifacts match these filters.') : localize('sessions.artifacts.empty', 'Your work will appear here.');
			this.artifactsDomNode.append(h(this.domNode.ownerDocument, 'p', { className: 'ash-artifacts-empty' }, message));
		}
		if (focusedBack) this.artifactsDomNode.querySelector<HTMLElement>('.ash-artifacts-back')?.focus();
		if (focusedFolder) this.focusFolder(focusedFolder);
	}

	private focusFolder(name: string): void {
		Array.from(this.artifactsDomNode.querySelectorAll<HTMLElement>('[data-folder]'))
			.find(button => button.dataset.folder === name)?.focus();
	}

	private renderFolderHeader(name: string): void {
		const document = this.domNode.ownerDocument;
		const header = h(document, 'div', { className: 'ash-artifacts-folder-header' });
		this.artifactsDomNode.append(header);
		const back = this.cardStore.add(new Button(header, {
			...defaultButtonStyles, icon: Lxicon.arrowLeft, label: localize('sessions.artifacts.allArtifacts', 'All artifacts'),
			onClick: () => {
				this.folder = undefined;
				this.renderArtifacts();
				this.focusFolder(name);
			},
		}));
		back.element.classList.add('ash-artifacts-back');
		header.append(h(document, 'h2', {}, name));
	}

	private renderFolder(grid: HTMLElement, name: string, modifiedAt: number | undefined, members: readonly ArtifactCard[]): void {
		const document = grid.ownerDocument;
		const label = localize('sessions.artifacts.folder', 'Folder');
		const detail = modifiedAt === undefined ? label : this.folderDate(modifiedAt, label + ' · ');
		const { button, illustration } = this.cardStore.add(this.instantiation.createInstance(LibraryItemWidget, grid, {
			title: name, ariaLabel: name + ', ' + label, detail,
			onOpen: () => {
				this.folder = name;
				this.renderArtifacts();
				this.artifactsDomNode.querySelector<HTMLElement>('.ash-artifacts-back')?.focus();
			},
		}));
		button.classList.add('ash-artifacts-card');
		button.dataset.folder = name;
		illustration.classList.add('ash-artifacts-folder');
		appendIcon(Lxicon.folder, illustration);
		for (let index = 0; index < 4; index++) {
			const slot = h(document, 'span', { className: 'ash-artifacts-folder-slot' });
			illustration.append(slot);
			const member = members[index];
			if (!member) continue;
			appendArtifactIcon(member.kind, slot);
			if (member.createPreview) {
				const preview = h(document, 'span', { className: 'ash-artifacts-folder-preview' });
				slot.append(preview);
				this.cardStore.add(new ArtifactCardPreview(preview, member, { catalog: this.catalog, observe: this.observePreview }));
			}
		}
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
			for (const widget of this.cardWidgets) widget.hideMenu();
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
		const widget = key ? this.cardWidgets.find(widget => widget.id === key || widget.card.workspaceKey === key) : undefined;
		if (widget) widget.focus();
		else this.domNode.focus();
	}

	public getAccessibilityHelp(): string {
		return localize('sessions.artifacts.catalogHelp', 'In Artifacts, open New to choose a type, create a folder, or hide or show creation shortcuts. Searching, filtering or opening a folder temporarily hides the shortcuts. When the row overflows, Scroll left and Scroll right reveal more cards. Press Enter on a creation card to select its type in New Chat. The editor opens when the first content is saved. Press Enter on a saved artifact to open it in an editor tab. Search filters by title or folder name. Sort and filter opens a menu with Sort by, Owner and Type submenus. Use Right to open a submenu and Left to return; Escape closes the menu and returns focus to its button. Sort by Last edited, Date created or Name, in ascending or descending order. Owner, Type and Folder filters combine with search. Reset filters restores the defaults. Hover or focus a saved card to reveal More actions, or press Shift+F10. Move to searches or creates a folder. Cards show the last modified date, or the creation date when no modification date is available; opening a file does not change its date. Missing dates sort last. Choose Grid view or List view to change how artifacts appear.');
	}

	public getAccessibleContent(): string {
		const cards = this.filteredCards();
		const shortcuts = [localize('sessions.library.new', 'New'), ...(this.creation.domNode.hidden ? [] : chatCreationKinds.map(getArtifactTitle))];
		return [ArtifactsWidget.title, ...shortcuts, ...cards.map(card => `${card.title}: ${card.detail}, ${artifactDate(card.modifiedAt ?? card.createdAt).label}`)].join('\n');
	}
}
