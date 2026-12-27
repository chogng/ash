import { addDisposableListener, getWindow, h, isElement, isHTMLElement, isNode, stopEvent } from '../../../../base/browser/dom.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { resourceFileName, saveResourceAs } from '../../../../workbench/browser/download.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import type { ILibrarySectionHost, ILibrarySectionWidget } from '../../library/browser/library.js';
import { createLibraryMenuButton, LibraryItemWidget, type LibraryItemOptions, LibraryToolbar } from '../../library/browser/libraryWidgets.js';
import { AssetCollectionToolbar } from './assetCollectionToolbar.js';
import { AssetImagePreviewDialog } from './assetImagePreviewDialog.js';
import { IAssetLibraryService, matchesAssetQuery, type AssetCollection, type SavedAsset } from './assetLibraryService.js';
import { bindAssetActions } from './assetsActions.js';
import { assetFilterId, createAssetFilterActions, type AssetFilter } from './assetsViewActions.js';
import './media/assetsWidget.css';

/** Library Assets section widget: search, filter, import, edit, preview and organize collections. */
export class AssetsWidget extends Disposable implements ILibrarySectionWidget {
	static readonly id = 'assets';
	static get title(): string { return localize('sessions.assets.title', 'Assets'); }

	private readonly tiles = this._register(new DisposableStore());
	private readonly cards = new Map<string, LibraryItemWidget>();
	private readonly editing = this._register(new DisposableStore());
	private readonly preview = this._register(new MutableDisposable<AssetImagePreviewDialog>());
	private readonly results: HTMLElement;
	private readonly tools: HTMLElement;
	private readonly importActions: HTMLElement;
	private readonly toolbar: LibraryToolbar;
	private readonly collections: AssetCollectionToolbar;
	private readonly search: SessionsSearchBox;
	private readonly selectAll: Checkbox;
	private readonly grid: HTMLElement;
	private readonly form: HTMLElement;
	private addMenu?: DropdownMenu;
	private matches: string[] = [];
	private filter: AssetFilter = 'all';
	private assets: SavedAsset[] = [];
	private dragged?: string[];
	private visible = false;
	private revision = 0;

	constructor(
		{ scope, search, actions, content, panelId, layout }: ILibrarySectionHost,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IAssetLibraryService private readonly library: IAssetLibraryService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@ISessionsService private readonly sessions: ISessionsService,
	) {
		super();
		const doc = content.ownerDocument;
		this.results = content;
		content.id = panelId + '-asset-results';
		content.classList.add('ash-assets-widget');
		this.tools = h(doc, 'div', { className: 'ash-catalog-tools' });
		actions.append(this.tools);
		this.search = this._register(new SessionsSearchBox(search, localize('sessions.assets.search', 'Search assets'), { ariaControls: panelId }));
		this._register(this.search.onDidChange(() => this.render()));
		this.toolbar = this._register(instantiation.createInstance(LibraryToolbar, this.tools, content, layout, {
			menu: Menus.AssetCatalogToolbar, filterId: assetFilterId, buttonClassName: 'ash-assets-filter',
			ariaLabel: localize('sessions.assets.actions', 'Asset actions'),
			activeLabel: localize('sessions.assets.filterActive', 'Filter assets, filter active'),
			actions: () => createAssetFilterActions(this.filter, filter => this.setFilter(filter)),
		}));
		this.importActions = h(doc, 'div', { className: 'ash-asset-actions' });
		this.tools.append(this.importActions);

		this.collections = this._register(instantiation.createInstance(AssetCollectionToolbar, content));
		this._register(this.collections.onDidChangeSelecting(selecting => {
			content.classList.toggle('selecting', selecting);
			this.importActions.hidden = selecting;
		}));
		this._register(this.collections.onDidChange(({ keepFilters, focusFolderId }) => {
			if (keepFilters) this.render();
			else this.resetFilters();
			if (focusFolderId) {
				this.grid.querySelector<HTMLElement>(`[data-collection="${CSS.escape(focusFolderId)}"]`)?.focus();
			}
		}));

		const bar = h(doc, 'div', { className: 'ash-assets-bar' });
		this.form = h(doc, 'div', { className: 'ash-asset-form' });
		this.form.hidden = true;
		this.grid = h(doc, 'div', { className: 'ash-asset-grid ash-library-grid' });
		content.append(bar, this.form, this.grid);

		this.selectAll = this._register(new Checkbox(bar, {
			...defaultCheckboxStyles, label: localize('sessions.assets.selectAll', 'Select all results'),
			onChange: checked => {
				this.collections.setSelected(this.matches, checked);
				this.render();
			},
		}));
		this.selectAll.element.hidden = true;
		this.bindImportAndDrop(bar, scope);
		this._register(library.onDidChange(() => { if (this.visible) void this.refresh(); }));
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
		this.preview.clear();
		this.addMenu?.hide();
		this.revision++;
		this.dragged = undefined;
		this.results.classList.remove('accept-drop');
		this.cards.clear();
		this.tiles.clear();
		this.grid.replaceChildren();
		this.assets = [];
		this.matches = [];
	}

	getAccessibilityHelp(): string {
		return localize('sessions.assets.help', 'In Assets, import files or paste text. Open Filter assets and choose Type to filter by image, file or text. Open an image to preview it. Use Left and Right Arrow to browse matching images, and Escape to return. Press Shift+F10 on an image card to rename it. Open other cards to edit text or save a copy of a file. Choose Grid view or List view. Hover or focus an asset to select its checkbox, or press Shift+F10 for pin and removal actions. Select multiple assets to add them to a collection. Open a folder to browse a collection. An asset can belong to several collections. Removing it from the last one returns it to the Assets tab alongside the folders.');
	}

	getAccessibleContent(): string {
		return [AssetsWidget.title, this.results.innerText].join('\n');
	}

	private async refresh(): Promise<void> {
		const revision = ++this.revision;
		try {
			const snapshot = await this.library.snapshot();
			if (this.isDisposed || revision !== this.revision) return;
			this.assets = snapshot.assets;
			this.collections.update(snapshot);
			this.render();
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
			() => this.collections.current ? [importFiles] : [importFiles, this.collections.createAction()], {
			showContextMenu: delegate => this.menus.showContextMenu({
				...delegate, anchorAlignment: AnchorAlignment.Right, gap: 6, iconPlacement: 'leading',
			}),
		}));
		this._register(addDisposableListener(files, 'change', () => {
			void this.importFiles(Array.from(files.files ?? []));
			files.value = '';
		}));
		const folderAt = (node: EventTarget | null) => isElement(node) ? node.closest<HTMLElement>('.ash-asset-folder') : null;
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
			const id = folder?.dataset.collection;
			if (this.dragged && id) {
				stopEvent(event);
				void this.library.changeMembers(id, this.dragged, true).catch(error => this.notifications.error(String(error)));
			} else if (event.dataTransfer?.files.length) {
				stopEvent(event);
				void this.importFiles(Array.from(event.dataTransfer.files), id);
			}
		}));
		this._register(addDisposableListener(doc, 'paste', event => {
			if (!this.visible || !this.form.hidden || this.preview.value || event.defaultPrevented || !event.clipboardData) return;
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
				this.edit(undefined, isHTMLElement(active) && target.contains(active) ? active : target, data.getData('text/plain'));
			}
		}));
	}

	private async importFiles(files: File[], collectionId = this.collections.current?.id): Promise<void> {
		for (const file of files) {
			try { await this.library.addFile(file, collectionId); }
			catch (error) { this.notifications.error(String(error)); }
		}
		if (!this.isDisposed) this.resetFilters();
	}

	private createImageElement(asset: Extract<SavedAsset, { kind: 'image'; }>, scope: DisposableStore): HTMLImageElement {
		const { url, registration } = createObjectUrl(getWindow(this.results), asset.blob);
		scope.add(registration);
		return h(this.results.ownerDocument, 'img', { properties: { loading: 'lazy', alt: '', draggable: false, src: url.href } });
	}

	private async previewImage(asset: Extract<SavedAsset, { kind: 'image'; }>, matches: readonly SavedAsset[]): Promise<void> {
		const images = matches.filter(item => item.kind === 'image');
		const dialog = this.preview.value = this.instantiation.createInstance(AssetImagePreviewDialog, this.results, images, images.indexOf(asset));
		try {
			await dialog.show();
		} catch (error) {
			this.notifications.error(String(error));
		} finally {
			if (this.preview.value === dialog) this.preview.clear();
		}
	}

	private async renameImage(asset: SavedAsset): Promise<void> {
		let value = asset.title;
		let detail: string | undefined;
		while (!this.isDisposed) {
			const result = await this.dialogs.input({
				message: localize('sessions.assets.renameImage', 'Rename image'), detail,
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

	private edit(asset: Exclude<SavedAsset, { kind: 'image'; }> | undefined, trigger: HTMLElement, initial = ''): void {
		const scope = this.editing;
		if (!this.form.hidden) return;
		this.form.hidden = false;
		this.tools.hidden = true;
		const collectionId = this.collections.current?.id;
		const doc = this.results.ownerDocument;
		const title = localize('sessions.assets.name', 'Asset name');
		const name = scope.add(new InputBox(this.form, { inputBoxStyles: defaultInputBoxStyles, placeholder: title, ariaLabel: title }));
		name.inputElement.maxLength = 200;
		name.value = asset?.title ?? '';
		const label = localize('sessions.assets.content', 'Text content');
		const text = asset && asset.kind !== 'text' ? undefined : scope.add(new InputBox(this.form, {
			inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, multiline: { sizing: 'fixed' }, ariaLabel: label, placeholder: label,
		}));
		if (text) text.value = asset?.kind === 'text' ? asset.text : initial;
		const actions = h(doc, 'div', { className: 'ash-asset-actions' });
		this.form.append(actions);
		if (asset?.kind === 'file') {
			scope.add(new Button(actions, {
				...defaultButtonStyles, icon: Lxicon.download, label: localize('sessions.assets.saveAs', 'Save as…'),
				onClick: () => void this.instantiation.invokeFunction(saveResourceAs, asset.blob, resourceFileName(asset.fileName, ''), doc)
					.catch(error => this.notifications.error(String(error))),
			}));
		}
		const origin = asset?.origin;
		if (origin) {
			scope.add(new Button(actions, {
				...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.chatSession, label: localize('sessions.assets.source', 'Open source chat'),
				onClick: () => void this.sessions.openSession(origin.sessionId, origin.threadId).catch(error => this.notifications.error(String(error))),
			}));
		}
		const close = () => {
			scope.clear();
			this.form.replaceChildren();
			this.form.hidden = true;
			this.tools.hidden = !this.visible;
			if (trigger.isConnected) trigger.focus();
			else this.search.focus();
		};
		const cancel = scope.add(new Button(actions, { ...defaultButtonStyles, label: localize('sessions.assets.cancel', 'Cancel'), onClick: close }));
		const save = scope.add(new Button(actions, {
			...defaultButtonStyles, presentation: 'primary', label: localize('sessions.assets.save', 'Save'),
			onClick: async () => {
				const nextTitle = name.value.trim();
				const content = text?.value.trim() ?? '';
				save.busy = true;
				cancel.enabled = false;
				try {
					if (!asset) await this.library.addText(content, nextTitle, undefined, collectionId);
					else await this.library.update(asset.kind === 'text' ? { ...asset, title: nextTitle, text: content } : { ...asset, title: nextTitle });
					if (!this.isDisposed) { close(); this.resetFilters(); }
				} catch (error) {
					this.notifications.error(String(error));
					save.busy = false;
					cancel.enabled = true;
				}
			},
		}));
		const validate = () => { save.enabled = (!asset || !!name.value.trim()) && (!text || !!text.value.trim()); };
		scope.add(name.onDidChange(validate));
		if (text) scope.add(text.onDidChange(validate));
		validate();
		scope.add(addDisposableListener(this.form, 'keydown', event => {
			if (event.key === 'Escape' && cancel.enabled) { stopEvent(event); close(); }
		}));
		(asset ? name : text)?.focus();
		this.form.scrollIntoView({ block: 'nearest' });
	}

	private updateSelectAll(): void {
		const count = this.matches.filter(id => this.collections.selected.has(id)).length;
		this.selectAll.element.hidden = this.matches.length < 2;
		this.selectAll.checked = count > 0 && count === this.matches.length;
		this.selectAll.input.indeterminate = count > 0 && count < this.matches.length;
	}

	private render(): void {
		if (!this.visible) return;
		const doc = this.results.ownerDocument;
		const query = this.search.value.trim().toLocaleLowerCase();
		const filtered = this.assets.filter(asset => (this.filter === 'all' || asset.kind === this.filter) && matchesAssetQuery(asset, query));
		const matches = filtered.filter(asset => this.collections.contains(asset.id));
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
		const folders = this.collections.folders;
		if (folders.length) {
			// A match inside a folder keeps the filter active when the folder opens.
			const ids = query || this.filter !== 'all' ? new Set(filtered.map(asset => asset.id)) : undefined;
			for (const folder of folders) {
				if (!ids || (this.filter === 'all' && folder.name.toLocaleLowerCase().includes(query))) {
					this.renderFolder(folder, false);
				} else if (Array.from(folder.assetIds).some(id => ids.has(id))) {
					this.renderFolder(folder, true);
				}
			}
		}
		for (const asset of matches) this.renderAsset(asset, matches);
		if (focusedId && this.form.hidden) {
			const card = this.cards.get(focusedId);
			if (card && part) card.focus(part);
			else if (card) card.element.querySelector('input')?.focus();
			else if (this.matches.length) this.cards.get(this.matches[Math.min(index, this.matches.length - 1)])?.focus();
			else this.search.focus();
		}
		if (!this.grid.childElementCount) {
			const empty = query || this.filter !== 'all' ? localize('sessions.assets.noResults', 'No matching assets.')
				: this.collections.selecting ? localize('sessions.assets.noMore', 'All assets are in this collection.')
					: !this.collections.isAtRoot ? localize('sessions.assets.noMembers', 'No assets here yet.')
						: localize('sessions.assets.empty', 'Drop files here, paste text or save a selection from a chat.');
			this.grid.append(h(doc, 'p', { className: 'ash-assets-empty', attributes: { role: 'status' } }, empty));
		}
	}

	private renderFolder(folder: AssetCollection, keepFilters: boolean): void {
		const { button, illustration } = this.tiles.add(this.instantiation.createInstance(LibraryItemWidget, this.grid, {
			title: folder.name,
			detail: localize('sessions.assets.groupDetail', 'Collection · {0}', folder.assetIds.size),
			onOpen: () => this.collections.openFolder(folder.id, keepFilters),
		}));
		button.classList.add('ash-asset-folder');
		button.dataset.collection = folder.id;
		appendIcon(Lxicon.folder, illustration);
	}

	private renderAsset(asset: SavedAsset, matches: readonly SavedAsset[]): void {
		const group = this.collections.current;
		const source = asset.origin?.title || (asset.kind === 'image' ? asset.width + ' × ' + asset.height
			: asset.kind === 'file' ? ByteSize.formatSize(asset.blob.size) : localize('sessions.assets.text', 'Text'));
		const card = this.tiles.add(this.instantiation.createInstance(LibraryItemWidget, this.grid, {
			title: asset.title, ariaLabel: asset.kind === 'image' ? localize('media.image.previewNamed', 'Preview {0}', asset.title)
				: localize('sessions.assets.edit', 'Edit {0}', asset.title),
			detail: asset.pinned ? localize('sessions.assets.pinnedDetail', 'Pinned · {0}', source) : source,
			onOpen: () => {
				if (this.collections.selecting) checkbox.input.click();
				else if (asset.kind === 'image') void this.previewImage(asset, matches);
				else this.edit(asset, card.button);
			},
			menu: {
				toolbar: Menus.AssetCardToolbar,
				isAvailable: () => !this.collections.selecting,
				bind: (_, context) => bindAssetActions(context, {
					...(asset.kind === 'image' ? { rename: () => this.renameImage(asset) } : {}),
					[asset.pinned ? 'unpin' : 'pin']: () => this.library.update({ ...asset, pinned: !asset.pinned }),
					...(group ? { removeMember: () => this.library.changeMembers(group.id, [asset.id], false) }
						: { remove: () => this.removeAsset(asset) }),
				}),
			},
		} satisfies LibraryItemOptions));
		this.cards.set(asset.id, card);
		const { element, button, illustration } = card;
		element.classList.add('ash-asset-card', asset.kind);
		element.dataset.assetId = asset.id;
		button.classList.add('ash-asset-open');
		appendIcon(asset.kind === 'file' ? Lxicon.file : asset.kind === 'image' ? Lxicon.image : Lxicon.fileText, illustration);
		if (asset.kind !== 'file') {
			const cover = card.createCover(asset.kind === 'image' ? 'frame' : 'page');
			cover.append(asset.kind === 'image' ? this.createImageElement(asset, this.tiles)
				: h(element.ownerDocument, 'span', { className: 'ash-asset-preview' }, asset.text));
		}
		const checkbox = this.tiles.add(new Checkbox(element, {
			...defaultCheckboxStyles, ariaLabel: localize('sessions.assets.select', 'Select {0}', asset.title),
			checked: this.collections.selected.has(asset.id),
			onChange: checked => {
				this.collections.setSelected([asset.id], checked);
				this.updateSelectAll();
				element.classList.toggle('selected', checked);
			},
		}));
		button.after(checkbox.element);
		element.classList.toggle('selected', checkbox.checked);
		if (this.collections.folders.length) {
			button.draggable = true;
			this.tiles.add(addDisposableListener(button, 'dragstart', event => {
				if (!event.dataTransfer) return;
				this.dragged = this.collections.selected.has(asset.id) ? [...this.collections.selected] : [asset.id];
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
		if (result.confirmed) await this.library.remove(asset.id);
	}
}
