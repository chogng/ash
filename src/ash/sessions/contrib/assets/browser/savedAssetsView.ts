import { addDisposableListener, getWindow, h, isElement, isHTMLElement, isNode, stopEvent } from '../../../../base/browser/dom.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { resourceFileName, saveResourceAs } from '../../../../workbench/browser/download.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import type { CatalogFilterToolbar } from '../../../browser/ui/catalogFilterToolbar.js';
import { createCatalogMenuButton } from '../../../browser/ui/catalogPage.js';
import { LibraryCardWidget, type LibraryCardOptions } from '../../library/browser/libraryCardWidget.js';
import { bindAssetCardActions } from './assetCardActions.js';
import { AssetCollectionsView } from './assetCollectionsView.js';
import { ISavedAssets, artifactAssetSnapshot, type AssetCollection, type SavedAsset, type ArtifactAsset } from './savedAssets.js';
import './savedAssetsView.css';

type Filter = 'all' | SavedAsset['kind'];
interface Catalog {
	readonly toolbar: CatalogFilterToolbar;
	readonly scope: HTMLElement;
	readonly search: SessionsSearchBox;
	readonly tools: HTMLElement;
}
export interface AssetPicker {
	readonly documentId: string;
	action(asset: ArtifactAsset): { label: string; icon?: Icon; };
	activate(asset: ArtifactAsset): void;
	drag?(asset: ArtifactAsset | undefined, event: DragEvent): void;
}

/** One catalog for the full library and the in-editor picker. */
export class SavedAssetsView extends Disposable {
	private readonly tiles = this._register(new DisposableStore());
	private readonly cards = new Map<string, LibraryCardWidget>();
	private readonly editing = this._register(new DisposableStore());
	private readonly collections: AssetCollectionsView;
	private addMenu?: DropdownMenu;
	private readonly grid: HTMLElement;
	private readonly form: HTMLElement;
	private readonly pickerFilters?: SegmentedControl<Filter>;
	private readonly catalog?: Catalog;
	private readonly picker?: AssetPicker;
	private readonly selectAll?: Checkbox;
	private matches: string[] = [];
	private readonly search: SessionsSearchBox;
	private filter: Filter = 'all';
	private assets: SavedAsset[] = [];
	private dragged?: string[];
	private visible = false;
	private revision = 0;

	constructor(
		private readonly root: HTMLElement,
		options: Catalog | AssetPicker,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@ISavedAssets private readonly library: ISavedAssets,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@ISessionsService private readonly sessions: ISessionsService,
	) {
		super();
		const doc = root.ownerDocument;
		const catalog = this.catalog = 'toolbar' in options ? options : undefined;
		const picker = this.picker = 'documentId' in options ? options : undefined;
		root.classList.add('ash-saved-assets', picker ? 'picker' : 'catalog');
		const actions = picker ? undefined : h(doc, 'div', { className: 'ash-asset-actions' });
		this.collections = this._register(instantiation.createInstance(AssetCollectionsView, root, (keepFilters?: boolean) => {
			if (keepFilters) this.render();
			else this.resetFilters();
		}, actions));
		this.search = catalog?.search ?? this._register(new SessionsSearchBox(root, localize('sessions.assets.search', 'Search assets')));
		this._register(this.search.onDidChange(() => this.render()));
		const bar = h(doc, 'div', { className: 'ash-assets-bar' });
		this.grid = h(doc, 'div', { className: picker ? 'ash-asset-grid' : 'ash-asset-grid ash-library-grid' });
		this.form = h(doc, 'div', { className: 'ash-asset-form' });
		this.form.hidden = true;
		root.append(bar, this.form, this.grid);
		if (catalog && actions) {
			catalog.tools.append(actions);
			this.selectAll = this._register(new Checkbox(bar, {
				...defaultCheckboxStyles, label: localize('sessions.assets.selectAll', 'Select all results'),
				onChange: checked => {
					this.collections.setSelected(this.matches, checked);
					this.render();
				},
			}));
			this.selectAll.element.hidden = true;
			this.addImportActions(bar, actions, catalog.scope);
		} else {
			this.pickerFilters = this._register(new SegmentedControl<Filter>(bar, {
				ariaLabel: localize('sessions.assets.filter', 'Asset type'), sizing: 'content', selectedId: 'all',
				items: [
					{ id: 'all', label: localize('sessions.assets.all', 'All') },
					{ id: 'image', label: localize('sessions.assets.images', 'Images') },
					{ id: 'text', label: localize('sessions.assets.text', 'Text') },
				],
				onActivate: id => this.setFilter(id),
			}));
		}
		this._register(library.onDidChange(() => { if (this.visible) void this.refresh(); }));
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (this.catalog) this.catalog.tools.hidden = !visible || !this.form.hidden;
		if (visible) void this.refresh(true);
		else {
			this.catalog?.toolbar.hide();
			this.addMenu?.hide();
			this.revision++;
			this.dragged = undefined;
			this.root.classList.remove('accept-drop');
			this.cards.clear();
			this.tiles.clear();
			this.grid.replaceChildren();
			this.assets = [];
			this.matches = [];
		}
	}

	restorePinnedCollection(): void {
		if (this.visible) void this.refresh(true);
	}

	private async refresh(restore = false): Promise<void> {
		const revision = ++this.revision;
		try {
			const library = await this.library.snapshot();
			if (this.isDisposed || revision !== this.revision) return;
			const snapshot = this.picker ? artifactAssetSnapshot(library) : library;
			this.assets = snapshot.assets;
			this.collections.update(snapshot, this.picker?.documentId, restore);
			if (restore && this.picker) this.resetFilters();
			else this.render();
		} catch (error) {
			if (!this.isDisposed && revision === this.revision) this.notifications.error(String(error));
		}
	}

	filterActions(): readonly IAction[] {
		const choice = (id: Filter, label: string): IAction => ({
			id: `assets.type.${id}`, label, tooltip: '', enabled: true, checked: this.filter === id,
			run: () => this.setFilter(id),
		});
		return [new SubmenuAction('assets.type', localize('sessions.assets.type', 'Type'), [
			choice('all', localize('sessions.assets.anyType', 'Any')),
			choice('image', localize('sessions.assets.image', 'Image')),
			choice('file', localize('sessions.assets.file', 'File')),
			choice('text', localize('sessions.assets.text', 'Text')),
		])];
	}

	private setFilter(filter: Filter): void {
		this.filter = filter;
		this.pickerFilters?.setSelection(filter);
		this.catalog?.toolbar.setFiltered(filter !== 'all');
		this.render();
	}

	private resetFilters(): void {
		this.search.value = '';
		this.setFilter('all');
	}

	private addImportActions(bar: HTMLElement, actions: HTMLElement, target: HTMLElement): void {
		const doc = this.root.ownerDocument;
		const files = h(doc, 'input', { properties: { type: 'file', multiple: true, hidden: true } });
		bar.append(files);
		const trigger = this._register(createCatalogMenuButton(actions, localize('sessions.assets.add', 'Add')));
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
			this.root.classList.toggle('accept-drop', !folder);
			folder?.classList.add('accept-drop');
		}));
		this._register(addDisposableListener(target, 'dragleave', event => {
			const folder = folderAt(event.target);
			if (folder && folder !== folderAt(event.relatedTarget)) folder.classList.remove('accept-drop');
			if (!isNode(event.relatedTarget) || !target.contains(event.relatedTarget)) this.root.classList.remove('accept-drop');
		}));
		this._register(addDisposableListener(target, 'drop', event => {
			if (!this.visible) return;
			const folder = folderAt(event.target);
			folder?.classList.remove('accept-drop');
			this.root.classList.remove('accept-drop');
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

	private image(asset: SavedAsset & { kind: 'image'; }, scope: DisposableStore): HTMLImageElement {
		const { url, registration } = createObjectUrl(getWindow(this.root), asset.blob);
		scope.add(registration);
		return h(this.root.ownerDocument, 'img', { properties: { loading: 'lazy', alt: '', draggable: false, src: url.href } });
	}

	private edit(asset: SavedAsset | undefined, trigger: HTMLElement, initial = ''): void {
		const scope = this.editing;
		if (!this.form.hidden) return;
		this.form.hidden = false;
		if (this.catalog) this.catalog.tools.hidden = true;
		const collectionId = this.collections.current?.id;
		const doc = this.root.ownerDocument;
		const title = localize('sessions.assets.name', 'Asset name');
		const name = scope.add(new InputBox(this.form, { inputBoxStyles: defaultInputBoxStyles, placeholder: title, ariaLabel: title }));
		name.inputElement.maxLength = 200;
		name.value = asset?.title ?? '';
		const label = localize('sessions.assets.content', 'Text content');
		const text = asset && asset.kind !== 'text' ? undefined : scope.add(new InputBox(this.form, {
			inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, multiline: { sizing: 'fixed' }, ariaLabel: label, placeholder: label,
		}));
		if (text) text.value = asset?.kind === 'text' ? asset.text : initial;
		if (asset?.kind === 'image') this.form.append(this.image(asset, scope));
		const actions = h(doc, 'div', { className: 'ash-asset-actions' });
		this.form.append(actions);
		if (asset?.kind === 'file') scope.add(new Button(actions, {
			...defaultButtonStyles, icon: Lxicon.download, label: localize('sessions.assets.saveAs', 'Save as…'),
			onClick: () => void this.instantiation.invokeFunction(saveResourceAs, asset.blob, resourceFileName(asset.fileName, ''), doc)
				.catch(error => this.notifications.error(String(error))),
		}));
		const origin = asset?.origin;
		if (origin) scope.add(new Button(actions, {
			...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.chatSession, label: localize('sessions.assets.source', 'Open source chat'),
			onClick: () => void this.sessions.openSession(origin.sessionId, origin.threadId).catch(error => this.notifications.error(String(error))),
		}));
		const close = () => {
			scope.clear();
			this.form.replaceChildren();
			this.form.hidden = true;
			if (this.catalog) this.catalog.tools.hidden = !this.visible;
			if (trigger.isConnected) trigger.focus();
			else this.search.focus();
		};
		const cancel = scope.add(new Button(actions, { ...defaultButtonStyles, label: localize('sessions.assets.cancel', 'Cancel'), onClick: close }));
		const save = scope.add(new Button(actions, {
			...defaultButtonStyles, presentation: 'primary', label: localize('sessions.assets.save', 'Save'),
			onClick: async () => {
				const title = name.value.trim();
				const content = text?.value.trim() ?? '';
				save.busy = true;
				cancel.enabled = false;
				try {
					if (!asset) await this.library.addText(content, title, undefined, collectionId);
					else await this.library.update(asset.kind === 'text' ? { ...asset, title, text: content } : { ...asset, title });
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
		if (!this.selectAll) return;
		const count = this.matches.filter(id => this.collections.selected.has(id)).length;
		this.selectAll.element.hidden = this.matches.length < 2;
		this.selectAll.checked = count > 0 && count === this.matches.length;
		this.selectAll.input.indeterminate = count > 0 && count < this.matches.length;
	}

	private render(): void {
		if (!this.visible) return;
		const doc = this.root.ownerDocument;
		const query = this.search.value.trim().toLocaleLowerCase();
		const filtered = this.assets.filter(asset => (this.filter === 'all' || asset.kind === this.filter)
			&& (!query || [asset.title, asset.origin?.title, asset.kind === 'text' && asset.text].some(value => value && value.toLocaleLowerCase().includes(query))));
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
		for (const asset of matches) {
			if (this.picker) {
				if (asset.kind !== 'file') this.renderPickerAsset(this.picker, asset);
			} else this.renderAsset(asset);
		}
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
					: !this.collections.isAll ? localize('sessions.assets.noMembers', 'No assets here yet.')
						: this.picker ? localize('sessions.assets.pickerEmpty', 'Save images or text in Your library to use them here.')
							: localize('sessions.assets.empty', 'Drop files here, paste text or save a selection from a chat.');
			this.grid.append(h(doc, 'p', { className: 'ash-assets-empty', attributes: { role: 'status' } }, empty));
		}
	}

	private renderFolder(folder: AssetCollection, keepFilters: boolean): void {
		const { button, illustration } = this.tiles.add(this.instantiation.createInstance(LibraryCardWidget, this.grid, {
			title: folder.name,
			detail: localize('sessions.assets.groupDetail', 'Collection · {0}', folder.assetIds.size),
			onOpen: () => this.collections.openFolder(folder.id, keepFilters),
		}));
		button.classList.add('ash-asset-folder');
		button.dataset.collection = folder.id;
		appendIcon(Lxicon.folder, illustration);
	}

	private renderPickerAsset(picker: AssetPicker, asset: ArtifactAsset): void {
		const doc = this.root.ownerDocument;
		const card = h(doc, 'div', { className: 'ash-asset-card ' + asset.kind });
		const action = picker.action(asset);
		const open = this.tiles.add(new Button(card, {
			...defaultButtonStyles, presentation: 'quiet', label: asset.title, ariaLabel: action.label, icon: action.icon, title: action.label,
			onClick: () => picker.activate(asset),
		}));
		const preview = h(doc, 'span', { className: 'ash-asset-preview' });
		preview.append(asset.kind === 'image' ? this.image(asset, this.tiles) : h(doc, 'span', {}, asset.text));
		open.element.classList.add('ash-asset-open');
		open.element.prepend(preview);
		this.grid.append(card);
		const drag = picker.drag;
		if (drag) {
			open.element.draggable = true;
			this.tiles.add(addDisposableListener(open.element, 'dragstart', event => drag(asset, event)));
			this.tiles.add(addDisposableListener(open.element, 'dragend', event => drag(undefined, event)));
		}
	}

	private renderAsset(asset: SavedAsset): void {
		const group = this.collections.current;
		const source = asset.origin?.title || (asset.kind === 'image' ? asset.width + ' × ' + asset.height
			: asset.kind === 'file' ? ByteSize.formatSize(asset.blob.size) : localize('sessions.assets.text', 'Text'));
		const card = this.tiles.add(this.instantiation.createInstance(LibraryCardWidget, this.grid, {
			title: asset.title, ariaLabel: localize('sessions.assets.edit', 'Edit {0}', asset.title),
			detail: asset.pinned ? localize('sessions.assets.pinnedDetail', 'Pinned · {0}', source) : source,
			onOpen: () => {
				if (this.collections.selecting) checkbox.input.click();
				else this.edit(asset, card.button);
			},
			menu: {
				toolbar: Menus.AssetCardToolbar,
				isAvailable: () => !this.collections.selecting,
				bind: (_, context) => bindAssetCardActions(context, {
					[asset.pinned ? 'unpin' : 'pin']: () => this.library.update({ ...asset, pinned: !asset.pinned }),
					...(group ? { removeMember: () => this.library.changeMembers(group.id, [asset.id], false) }
						: { remove: () => this.removeAsset(asset) }),
				}),
			},
		} satisfies LibraryCardOptions));
		this.cards.set(asset.id, card);
		const { element, button, illustration } = card;
		element.classList.add('ash-asset-card', asset.kind);
		element.dataset.assetId = asset.id;
		button.classList.add('ash-asset-open');
		appendIcon(asset.kind === 'file' ? Lxicon.file : asset.kind === 'image' ? Lxicon.image : Lxicon.fileText, illustration);
		if (asset.kind !== 'file') {
			const cover = card.createCover(asset.kind === 'image' ? 'frame' : 'page');
			cover.append(asset.kind === 'image' ? this.image(asset, this.tiles)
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
