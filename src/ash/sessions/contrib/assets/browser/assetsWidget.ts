import { addDisposableListener, getWindow, h, isElement, isHTMLElement, isNode, stopEvent } from '../../../../base/browser/dom.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import type { IAction } from '../../../../base/common/actions.js';
import { TaskQueue } from '../../../../base/common/async.js';
import { Iterable } from '../../../../base/common/iterator.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { LRUCache } from '../../../../base/common/map.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { resourceFileName, saveResourceAs } from '../../../../workbench/browser/download.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { ILibrarySectionHost, ILibrarySectionWidget } from '../../library/browser/library.js';
import { createLibraryMenuButton, createLibraryMessage, emptyFolderLabel, LibraryCoverObserver, LibraryCoverPreview, LibraryItem, type LibraryItemOptions, LibraryToolbar } from '../../library/browser/libraryWidgets.js';
import { AssetFolderToolbar } from './assetFolderToolbar.js';
import { assetFilePreview, assetIcon, hasAssetViewer, openLibraryAsset, removeLibraryAsset } from './assetEditor.js';
import { renderAssetForm } from './assetForm.js';
import { IAssetLibraryService, matchesAssetQuery, type AssetFolder, type SavedAsset } from './assetLibraryService.js';
import { bindAssetActions } from './assetsActions.js';
import { assetFilterId, createAssetFilterActions, type AssetFilter } from './assetsViewActions.js';
import './media/assetsWidget.css';

/** Library Assets section widget: search, filter, import, edit, preview and organize folders. */
export class AssetsWidget extends Disposable implements ILibrarySectionWidget {
	static readonly id = 'assets';
	static get title(): string { return localize('sessions.assets.title', 'Assets'); }

	private readonly tiles = this._register(new DisposableStore());
	private readonly cards = new Map<string, LibraryItem>();
	private readonly covers: LibraryCoverObserver;
	private readonly previewQueue = new TaskQueue();
	private readonly filePreviews = new LRUCache<string, string>(32);
	private readonly editing = this._register(new DisposableStore());
	private returnToAsset: string | undefined;
	private opening?: AbortController;
	private pendingFocus: string | undefined;
	private readonly results: HTMLElement;
	private readonly tools: HTMLElement;
	private readonly importActions: HTMLElement;
	private readonly toolbar: LibraryToolbar;
	private readonly folderTools: AssetFolderToolbar;
	private readonly search: InputBox;
	private readonly selectAll: Checkbox;
	private readonly grid: HTMLElement;
	private readonly form: HTMLElement;
	private addMenu?: DropdownMenu;
	private matches: string[] = [];
	private filter: AssetFilter;
	private readonly state: {
		query?: string; folder?: string; filter?: AssetFilter; asset?: string;
		draft?: { name: string; text: string; folder?: string; };
	};
	private draftInput?: { focus(): void; };
	private assets: SavedAsset[] = [];
	private dragged?: string[];
	private visible = false;
	private revision = 0;

	constructor(
		{ scope, search, actions, content, panelId, layout, createItems, getViewState }: ILibrarySectionHost,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IAssetLibraryService private readonly library: IAssetLibraryService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		const doc = content.ownerDocument;
		this.state = getViewState({});
		this.filter = this.state.filter ?? 'all';
		this.returnToAsset = this.state.asset;
		this.results = content;
		content.id = panelId + '-asset-results';
		content.classList.add('ash-assets-widget');
		this.tools = h(doc, 'div', { className: 'ash-catalog-tools' });
		actions.append(this.tools);
		this.search = this._register(new InputBox(search, {
			presentation: 'search',
			ariaLabel: localize('sessions.assets.search', 'Search assets'),
			ariaControls: panelId,
		}));
		this.search.value = this.state.query ?? '';
		this._register(this.search.onDidChange(() => this.render()));
		this.toolbar = this._register(instantiation.createInstance(LibraryToolbar, this.tools, content, layout, {
			menu: Menus.AssetCatalogToolbar, filterId: assetFilterId, buttonClassName: 'ash-assets-filter',
			ariaLabel: localize('sessions.assets.actions', 'Asset actions'),
			activeLabel: localize('sessions.assets.filterActive', 'Filter assets, filter active'),
			actions: () => createAssetFilterActions(this.filter, filter => this.setFilter(filter)),
		}));
		this.importActions = h(doc, 'div', { className: 'ash-asset-actions' });
		this.tools.append(this.importActions);

		this.grid = createItems();
		this.grid.classList.add('ash-asset-grid');
		this.covers = this._register(new LibraryCoverObserver(this.grid));
		this._register(toDisposable(() => {
			this.previewQueue.clearPending();
			this.filePreviews.clear();
		}));
		let updated = Promise.resolve();
		this.folderTools = this._register(instantiation.createInstance(AssetFolderToolbar, content, () => updated, () => this.search.focus()));
		this._register(this.folderTools.onDidChangeSelecting(selecting => {
			this.grid.classList.toggle('selecting', selecting);
			this.importActions.hidden = selecting;
		}));
		this._register(this.folderTools.onDidChange(keepFilters => {
			if (keepFilters) this.render();
			else this.resetFilters();
		}));

		const bar = h(doc, 'div', { className: 'ash-assets-bar' });
		this.form = h(doc, 'div', { className: 'ash-asset-form' });
		this.form.hidden = true;
		content.append(bar, this.form, this.grid);

		this.selectAll = this._register(new Checkbox(bar, {
			...defaultCheckboxStyles, label: localize('sessions.assets.selectAll', 'Select all results'),
			onChange: checked => {
				this.folderTools.setSelected(this.matches, checked);
				this.render();
			},
		}));
		this.selectAll.element.hidden = true;
		this.folderTools.navigation.currentId = this.state.folder;
		this.toolbar.setFiltered(this.filter !== 'all');
		if (this.state.draft) this.pasteText(undefined, this.state.draft.text);
		this.bindImportAndDrop(bar, scope);
		this._register(toDisposable(() => this.opening?.abort()));
		this._register(library.onDidChange(() => { if (this.visible) updated = this.refresh(); }));
	}

	protected override disposeCore(): void {
		this.state.query = this.search.value;
		this.state.filter = this.filter;
		this.state.folder = this.folderTools.navigation.currentId;
		this.state.asset = this.returnToAsset;
		super.disposeCore();
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		this.tools.hidden = !visible || !this.form.hidden;
		if (visible) {
			void this.refresh();
			return;
		}
		this.toolbar.hide();
		this.opening?.abort();
		this.addMenu?.hide();
		this.revision++;
		this.pendingFocus = undefined;
		this.dragged = undefined;
		this.results.classList.remove('accept-drop');
		this.cards.clear();
		this.tiles.clear();
		this.grid.replaceChildren();
		this.assets = [];
		this.matches = [];
	}

	getAccessibilityHelp(): string {
		return localize('sessions.assets.help', 'In Assets, import files or paste text. Open Filter assets and choose Type to filter by image, file or text. Open images and PDFs in preview tabs. Use Left and Right Arrow to browse matching images and Escape to close the image preview. Opening a PPTX file for the first time creates an editable copy in Slides. Press Shift+F10 on a file to save the original. Choose Grid view or List view. Hover or focus an asset to select its checkbox, or press Shift+F10 for rename, pin and removal actions. Select multiple assets to add them to a folder. An asset can belong to several folders. Use More actions to rename or delete a folder. Removing it from the last one returns it to the Assets tab alongside the folders.');
	}

	getAccessibleContent(): string {
		return [AssetsWidget.title, this.results.innerText].join('\n');
	}

	private async refresh(): Promise<void> {
		const revision = ++this.revision;
		try {
			const snapshot = await this.library.snapshot();
			if (this.isDisposed || revision !== this.revision) return;
			const restoreFocus = this.folderTools.navigation.rememberFocus();
			this.assets = snapshot.assets;
			this.folderTools.update(snapshot);
			this.render();
			restoreFocus();
			const pending = this.pendingFocus;
			this.pendingFocus = undefined;
			if (pending && this.search.hasFocus()) this.cards.get(pending)?.focus();
		} catch (error) {
			if (!this.isDisposed && revision === this.revision) this.notifications.error(String(error));
		}
	}

	private setFilter(filter: AssetFilter): void {
		this.filter = filter;
		this.toolbar.setFiltered(filter !== 'all');
		this.render();
	}

	private resetFilters(): void {
		this.search.value = '';
		this.setFilter('all');
	}

	private bindImportAndDrop(bar: HTMLElement, target: HTMLElement): void {
		const doc = this.results.ownerDocument;
		const files = h(doc, 'input', { properties: { type: 'file', multiple: true, hidden: true } });
		bar.append(files);
		const trigger = this._register(createLibraryMenuButton(this.importActions, localize('sessions.assets.add', 'Add')));
		const importFiles: IAction = {
			id: 'sessions.assets.import', label: localize('sessions.assets.import', 'Import files'), icon: Lxicon.upload,
			tooltip: '', enabled: true, run: () => files.click(),
		};
		this.addMenu = this._register(new DropdownMenu(trigger.element,
			() => this.folderTools.current ? [importFiles] : [importFiles, this.folderTools.navigation.createAction()], {
			showContextMenu: delegate => this.menus.showContextMenu({
				...delegate, anchorAlignment: AnchorAlignment.Right, gap: 6,
			}),
		}));
		this._register(addDisposableListener(files, 'change', () => {
			void this.importFiles(Array.from(files.files ?? []));
			files.value = '';
		}));
		const folderAt = (node: EventTarget | null) => isElement(node) ? node.closest<HTMLElement>('[data-library-folder]') : null;
		this._register(addDisposableListener(target, 'dragover', event => {
			if (!this.visible || !event.dataTransfer) return;
			const folder = folderAt(event.target);
			if (this.dragged ? !folder : !event.dataTransfer.types.includes('Files')) return;
			stopEvent(event);
			event.dataTransfer.dropEffect = this.dragged ? 'move' : 'copy';
			this.results.classList.toggle('accept-drop', !folder);
			folder?.classList.add('accept-drop');
		}));
		this._register(addDisposableListener(target, 'dragleave', event => {
			const folder = folderAt(event.target);
			if (folder && folder !== folderAt(event.relatedTarget)) folder.classList.remove('accept-drop');
			if (!isNode(event.relatedTarget) || !target.contains(event.relatedTarget)) this.results.classList.remove('accept-drop');
		}));
		this._register(addDisposableListener(target, 'drop', event => {
			if (!this.visible) return;
			const folder = folderAt(event.target);
			folder?.classList.remove('accept-drop');
			this.results.classList.remove('accept-drop');
			const id = folder?.dataset.libraryFolder;
			if (this.dragged && id) {
				stopEvent(event);
				void this.library.changeMembers(id, this.dragged, true).catch(error => this.notifications.error(String(error)));
			} else if (event.dataTransfer?.files.length) {
				stopEvent(event);
				void this.importFiles(Array.from(event.dataTransfer.files), id);
			}
		}));
		this._register(addDisposableListener(doc, 'paste', event => {
			if (!this.visible || !this.form.hidden || event.defaultPrevented || !event.clipboardData) return;
			const element = event.target;
			if (!isElement(element) || element.closest('input, textarea, [contenteditable=true]')) return;
			if (element !== doc.body && !target.contains(element)) return;
			const data = event.clipboardData;
			if (data.files.length) {
				stopEvent(event);
				void this.importFiles(Array.from(data.files));
			} else if (data.getData('text/plain').trim()) {
				stopEvent(event);
				const active = doc.activeElement;
				this.pasteText(isHTMLElement(active) && target.contains(active) ? active : target, data.getData('text/plain'));
			}
		}));
	}

	private async importFiles(files: File[], folderId = this.folderTools.current?.id): Promise<void> {
		for (const file of files) {
			try { await this.library.addFile(file, folderId); }
			catch (error) { this.notifications.error(String(error)); }
		}
		if (!this.isDisposed) this.resetFilters();
	}

	private renderPreview(asset: SavedAsset, item: LibraryItem, slot?: HTMLElement): void {
		const doc = this.results.ownerDocument;
		if (asset.kind === 'file') {
			const preview = assetFilePreview(asset);
			if (!preview) return;
			const cover = slot ?? item.createCover(preview.layout);
			this.tiles.add(new LibraryCoverPreview(cover, async (owner, signal) => {
				// The original file is immutable. Reuse its cover across filters, renames and folders.
				const src = this.filePreviews.get(asset.id) ?? await this.previewQueue.scheduleSkipIfCleared(async () => {
					if (signal.aborted) return undefined;
					const cached = this.filePreviews.get(asset.id);
					if (cached) return cached;
					const url = await preview.render(this.instantiation, asset, owner, signal);
					if (url && !signal.aborted) this.filePreviews.set(asset.id, url);
					return url;
				});
				if (!src || signal.aborted) return undefined;
				const image = h(owner, 'img', { properties: { alt: '', draggable: false, src } });
				if (preview.layout === 'page') image.classList.add('ash-asset-page');
				await image.decode();
				return image;
			}, { observe: this.covers.observe }));
			return;
		}
		const cover = slot ?? item.createCover(asset.kind === 'image' ? 'frame' : 'page');
		if (asset.kind === 'text') {
			cover.append(h(doc, 'span', { className: 'ash-asset-preview' }, asset.text));
			return;
		}
		const { url, registration } = createObjectUrl(getWindow(this.results), asset.blob);
		this.tiles.add(registration);
		cover.append(h(doc, 'img', { properties: { loading: 'lazy', alt: '', draggable: false, src: url.href } }));
	}

	public focus(): void {
		if (this.draftInput) return this.draftInput.focus();
		const card = this.returnToAsset && this.cards.get(this.returnToAsset);
		if (!card && this.returnToAsset) this.pendingFocus = this.returnToAsset;
		this.returnToAsset = undefined;
		if (card) card.focus();
		else this.search.focus();
	}

	private async renameAsset(asset: SavedAsset): Promise<void> {
		let value = asset.title;
		let detail: string | undefined;
		while (!this.isDisposed) {
			const result = await this.dialogs.input({
				message: asset.kind === 'image' ? localize('sessions.assets.renameImage', 'Rename image') : localize('sessions.assets.renameFile', 'Rename file'), detail,
				inputs: [{ placeholder: localize('sessions.assets.name', 'Asset name'), value }],
				primaryButton: localize('sessions.assets.save', 'Save'),
			});
			if (!result.confirmed || this.isDisposed) return;
			value = result.values?.[0]?.trim() ?? '';
			if (!value || value.length > 200) {
				detail = localize('sessions.assets.invalidName', 'Enter a name between 1 and 200 characters.');
				continue;
			}
			if (value === asset.title) return;
			try {
				await this.library.update({ ...asset, title: value });
				return;
			} catch (error) {
				detail = error instanceof Error ? error.message : String(error);
			}
		}
	}

	private pasteText(trigger: HTMLElement | undefined, initial: string): void {
		if (!this.form.hidden) return;
		const draft = this.state.draft ??= { name: '', text: initial, folder: this.folderTools.current?.id };
		this.form.hidden = false;
		this.tools.hidden = true;
		const close = (saved: boolean) => {
			this.draftInput = this.state.draft = undefined;
			this.editing.clear();
			this.form.replaceChildren();
			this.form.hidden = true;
			this.tools.hidden = !this.visible;
			if (saved) this.resetFilters();
			if (trigger?.isConnected) trigger.focus();
			else this.search.focus();
		};
		this.draftInput = this.instantiation.invokeFunction(renderAssetForm, this.editing, this.form, undefined, close, draft, draft.folder);
		if (trigger) {
			this.draftInput.focus();
			this.form.scrollIntoView({ block: 'nearest' });
		}
	}

	private updateSelectAll(): void {
		const count = this.matches.filter(id => this.folderTools.selected.has(id)).length;
		this.selectAll.element.hidden = this.matches.length < 2;
		this.selectAll.checked = count > 0 && count === this.matches.length;
		this.selectAll.input.indeterminate = count > 0 && count < this.matches.length;
	}

	private render(): void {
		if (!this.visible) return;
		const doc = this.results.ownerDocument;
		const query = this.search.value.trim().toLocaleLowerCase();
		const filtered = this.assets.filter(asset => (this.filter === 'all' || asset.kind === this.filter) && matchesAssetQuery(asset, query));
		const matches = filtered.filter(asset => this.folderTools.contains(asset.id));
		const active = doc.activeElement;
		const focusedId = this.grid.contains(active) ? active?.closest<HTMLElement>('[data-asset-id]')?.dataset.assetId : undefined;
		const part = focusedId ? this.cards.get(focusedId)?.focusedPart : undefined;
		const index = focusedId ? this.matches.indexOf(focusedId) : -1;
		this.dragged = undefined;
		this.cards.clear();
		this.tiles.clear();
		this.grid.replaceChildren();
		this.matches = matches.map(asset => asset.id);
		this.updateSelectAll();
		const folders = this.folderTools.folders;
		if (folders.length) {
			// A match inside a folder keeps the filter active when the folder opens.
			const ids = query || this.filter !== 'all' ? new Set(filtered.map(asset => asset.id)) : undefined;
			for (const folder of folders) {
				if (!ids || (this.filter === 'all' && folder.name.toLocaleLowerCase().includes(query))) {
					this.renderFolder(folder, this.assets, false);
				} else if (Array.from(folder.assetIds).some(id => ids.has(id))) {
					this.renderFolder(folder, filtered, true);
				}
			}
		}
		for (const asset of matches) this.renderAsset(asset, matches);
		if (focusedId && this.form.hidden) {
			const card = this.cards.get(focusedId);
			if (card) card.focus(part);
			else if (this.matches.length) this.cards.get(this.matches[Math.min(index, this.matches.length - 1)])?.focus();
			else this.search.focus();
		}
		if (!this.grid.childElementCount) {
			const empty = query || this.filter !== 'all' ? localize('sessions.assets.noResults', 'No matching assets.')
				: this.folderTools.selecting ? localize('sessions.assets.noMore', 'All assets are in this folder.')
					: !this.folderTools.isAtRoot ? emptyFolderLabel
						: localize('sessions.assets.empty', 'Drop files here, paste text or save a selection from a chat.');
			this.grid.append(createLibraryMessage(doc, empty));
		}
	}

	private renderFolder(folder: AssetFolder, assets: readonly SavedAsset[], keepFilters: boolean): void {
		const detail = localize('sessions.assets.groupDetail', 'Folder · {0}', folder.assetIds.size);
		const item = this.tiles.add(this.folderTools.navigation.createItem(this.grid, folder, detail, keepFilters));
		const members = Iterable.filter(assets, asset => folder.assetIds.has(asset.id));
		item.createFolderCover(members, ({ fallback, preview }, member) => {
			appendIcon(assetIcon(member), fallback);
			this.renderPreview(member, item, preview);
		});
	}

	private renderAsset(asset: SavedAsset, matches: readonly SavedAsset[]): void {
		const group = this.folderTools.current;
		const source = asset.origin?.title || (asset.kind === 'image' ? asset.width + ' × ' + asset.height
			: asset.kind === 'file' ? ByteSize.formatSize(asset.blob.size) : localize('sessions.assets.text', 'Text'));
		const card = this.tiles.add(this.instantiation.createInstance(LibraryItem, this.grid, {
			title: asset.title, ariaLabel: asset.kind === 'image' ? localize('media.image.previewNamed', 'Preview {0}', asset.title)
				: hasAssetViewer(asset) ? localize('sessions.assets.open', 'Open {0}', asset.title) : localize('sessions.assets.edit', 'Edit {0}', asset.title),
			detail: asset.pinned ? localize('sessions.assets.pinnedDetail', 'Pinned · {0}', source) : source,
			icon: assetIcon(asset),
			selection: {
				ariaLabel: localize('sessions.assets.select', 'Select {0}', asset.title),
				checked: this.folderTools.selected.has(asset.id),
				isSelecting: () => this.folderTools.selecting,
				onChange: checked => {
					this.folderTools.setSelected([asset.id], checked);
					this.updateSelectAll();
				},
			},
			onOpen: () => {
				this.returnToAsset = asset.id;
				const imageIds = asset.kind === 'image' ? matches.filter(item => item.kind === 'image').map(item => item.id) : [];
				this.opening?.abort();
				const controller = this.opening = new AbortController();
				card.busy = true;
				void this.instantiation.invokeFunction(openLibraryAsset, asset, imageIds, controller.signal)
					.catch(error => { if (!controller.signal.aborted) this.notifications.error(String(error)); })
					.finally(() => {
						if (this.opening === controller) this.opening = undefined;
						if (!card.isDisposed) card.busy = false;
					});
			},
			menu: {
				toolbar: Menus.AssetCardToolbar,
				bind: (_, context) => bindAssetActions(context, {
					...(asset.kind !== 'text' ? { rename: () => this.renameAsset(asset) } : {}),
					...(asset.kind === 'file' ? { saveAs: () => this.instantiation.invokeFunction(saveResourceAs, asset.blob, resourceFileName(asset.fileName, ''), this.grid.ownerDocument) } : {}),
					[asset.pinned ? 'unpin' : 'pin']: () => this.library.update({ ...asset, pinned: !asset.pinned }),
					...(group ? { removeMember: () => this.library.changeMembers(group.id, [asset.id], false) }
						: { remove: () => this.removeAsset(asset) }),
				}),
			},
		} satisfies LibraryItemOptions));
		this.cards.set(asset.id, card);
		const { element, button } = card;
		element.classList.add('ash-asset-card', asset.kind);
		element.dataset.assetId = asset.id;
		button.classList.add('ash-asset-open');
		this.renderPreview(asset, card);
		if (this.folderTools.folders.length) {
			button.draggable = true;
			this.tiles.add(addDisposableListener(button, 'dragstart', event => {
				if (!event.dataTransfer) return;
				this.dragged = this.folderTools.selected.has(asset.id) ? [...this.folderTools.selected] : [asset.id];
				event.dataTransfer.effectAllowed = 'move';
				event.dataTransfer.setData('application/x-ash-asset', asset.id);
			}));
			this.tiles.add(addDisposableListener(button, 'dragend', () => this.dragged = undefined));
		}
	}

	private async removeAsset(asset: SavedAsset): Promise<void> {
		const result = await this.dialogs.confirm({
			message: localize('sessions.assets.removeConfirm', 'Remove “{0}” from Your library?', asset.title),
			detail: asset.kind === 'file' ? undefined : localize('sessions.assets.removeDetail', 'Copies already inserted in artifacts will stay in place.'),
			primaryButton: localize('sessions.assets.removeAction', 'Remove'), destructive: true,
		});
		if (result.confirmed) {
			try { await removeLibraryAsset(this.instantiation, asset); }
			catch (error) { this.notifications.error(String(error)); }
		}
	}
}
