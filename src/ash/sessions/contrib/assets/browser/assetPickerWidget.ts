import { addDisposableListener, getWindow, h, isNode, stopEvent } from '../../../../base/browser/dom.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { encodeImageBlobAsPng } from '../../../../workbench/contrib/mediaPreview/browser/imageEncoder.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { artifactAssetSnapshot, IAssetLibraryService, matchesAssetQuery, unfiledAssetIds, type ArtifactAsset, type AssetCollection } from './assetLibraryService.js';
import './media/assetPickerWidget.css';

const dragType = 'application/x-ash-library-asset';
const allScope = 'all';
const unfiledScope = 'unfiled';
type PickerAssetFilter = 'all' | ArtifactAsset['kind'];

export interface IAssetPickerTarget {
	readonly documentId: string;
	readonly dropTarget?: HTMLElement;
	readonly supportsImages: boolean;
	canInsert(event?: DragEvent): boolean;
	insert(asset: ArtifactAsset, event?: DragEvent): void | Promise<void>;
	focus(): void;
	layout?(): void;
	/** Reveal an editable surface before opening from an alternate view. */
	reveal?(): boolean;
}

/** In-editor side picker for inserting or dragging library assets into an artifact. */
export class AssetPickerWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly closeRequested = this._register(new Emitter<void>());
	readonly onDidRequestClose = this.closeRequested.event;
	private readonly tiles = this._register(new DisposableStore());
	private readonly pinActions = this._register(new DisposableStore());
	private readonly switcher: SelectBox;
	private readonly pinTools: HTMLElement;
	private readonly pinStatus: HTMLElement;
	private readonly search: SessionsSearchBox;
	private readonly filters: SegmentedControl<PickerAssetFilter>;
	private readonly grid: HTMLElement;
	private groups: readonly AssetCollection[] = [];
	private assets: ArtifactAsset[] = [];
	private unassigned = new Set<string>();
	private scope = allScope;
	private filter: PickerAssetFilter = 'all';
	private pinned?: string;
	private documentId?: string;
	private dragged?: ArtifactAsset;
	private visible = false;
	private revision = 0;

	constructor(
		private readonly parent: HTMLElement,
		private readonly target: IAssetPickerTarget,
		@IAssetLibraryService private readonly library: IAssetLibraryService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
		@IWebWorkerService private readonly webWorkers: IWebWorkerService,
	) {
		super();
		const doc = parent.ownerDocument;
		const title = localize('sessions.assets.title', 'Assets');
		this.domNode = h(doc, 'aside', { className: 'ash-asset-picker', attributes: { 'aria-label': title } });
		const header = h(doc, 'div', { className: 'ash-asset-picker-heading' }, h(doc, 'h2', {}, title));
		this._register(new Button(header, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, icon: Lxicon.closeLarge,
			label: localize('sessions.assets.close', 'Close assets'), onClick: () => this.closeRequested.fire(),
		}));

		const body = h(doc, 'div', { className: 'ash-asset-picker-body' });
		const switcherRow = h(doc, 'div', { className: 'ash-assets-switcher' });
		this.switcher = this._register(new SelectBox(switcherRow, {
			ariaLabel: localize('sessions.assets.chooseCollection', 'Choose collection'), options: [], compactIndicator: true,
		}));
		this._register(this.switcher.onDidSelect(({ value }) => this.chooseCollection(value)));
		this.pinTools = h(doc, 'div', { className: 'ash-assets-collection-tools' });
		switcherRow.append(this.pinTools);
		this.pinStatus = h(doc, 'div', { className: 'ash-assets-pin-status', attributes: { role: 'status' } });
		body.append(switcherRow, this.pinStatus);

		this.search = this._register(new SessionsSearchBox(body, localize('sessions.assets.search', 'Search assets')));
		this._register(this.search.onDidChange(() => this.render()));
		const bar = h(doc, 'div', { className: 'ash-assets-bar' });
		this.filters = this._register(new SegmentedControl<PickerAssetFilter>(bar, {
			ariaLabel: localize('sessions.assets.filter', 'Asset type'), sizing: 'content', selectedId: 'all',
			items: [
				{ id: 'all', label: localize('sessions.assets.all', 'All') },
				{ id: 'image', label: localize('sessions.assets.images', 'Images') },
				{ id: 'text', label: localize('sessions.assets.text', 'Text') },
			],
			onActivate: id => this.setFilter(id),
		}));
		this.grid = h(doc, 'div', { className: 'ash-asset-grid' });
		body.append(bar, this.grid);
		this.domNode.append(header, body);

		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) { stopEvent(event); this.closeRequested.fire(); }
		}));
		if (target.dropTarget) this.bindDrop(target.dropTarget);
		parent.append(this.domNode);
		this._register(library.onDidChange(() => { if (this.visible) void this.refresh(); }));
		this._register(toDisposable(() => {
			this.clearDrag();
			this.domNode.remove();
		}));
	}

	focus(): void {
		this.search.focus();
	}

	clearDrag(): void {
		this.dragged = undefined;
		this.target.dropTarget?.classList.remove('ash-asset-drop-target');
	}

	restorePinnedCollection(): void {
		this.clearDrag();
		if (this.visible) void this.refresh(true);
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) {
			void this.refresh(true);
			return;
		}
		this.clearDrag();
		this.revision++;
		this.tiles.clear();
		this.grid.replaceChildren();
		this.assets = [];
	}

	private async refresh(restore = false): Promise<void> {
		const revision = ++this.revision;
		try {
			const snapshot = artifactAssetSnapshot(await this.library.snapshot());
			if (this.isDisposed || revision !== this.revision) return;
			const documentId = this.target.documentId;
			const previousPin = this.pinned;
			this.assets = snapshot.assets;
			this.groups = snapshot.collections;
			this.pinned = documentId ? snapshot.pins.get(documentId) : undefined;
			const followPin = !!documentId && (restore || documentId !== this.documentId || (!!this.pinned && previousPin !== this.pinned));
			this.documentId = documentId;
			if (followPin) this.scope = this.pinned ?? allScope;
			if (this.scope !== allScope && this.scope !== unfiledScope && !this.currentCollection) {
				this.scope = allScope;
			}
			this.unassigned = unfiledAssetIds(snapshot);
			this.switcher.setOptions([
				{ value: allScope, label: localize('sessions.assets.allAssets', 'All assets'), description: String(this.assets.length) },
				{ value: unfiledScope, label: localize('sessions.assets.unfiled', 'Unfiled'), description: String(this.unassigned.size) },
				...this.groups.map(group => ({ value: group.id, label: group.name, description: String(group.assetIds.size) })),
			]);
			this.switcher.value = this.scope;
			this.renderPinControls();
			if (restore) this.resetFilters();
			else this.render();
		} catch (error) {
			if (!this.isDisposed && revision === this.revision) this.notifications.error(String(error));
		}
	}

	private get currentCollection(): AssetCollection | undefined {
		return this.groups.find(group => group.id === this.scope);
	}

	private chooseCollection(id: string): void {
		this.scope = id;
		this.switcher.value = id;
		this.renderPinControls();
		this.resetFilters();
	}

	private setFilter(filter: PickerAssetFilter): void {
		this.filter = filter;
		this.filters.setSelection(filter);
		this.render();
	}

	private resetFilters(): void {
		this.search.value = '';
		this.setFilter('all');
	}

	private containsAsset(id: string): boolean {
		if (this.scope === unfiledScope) return this.unassigned.has(id);
		const current = this.currentCollection;
		return current ? current.assetIds.has(id) : true;
	}

	private renderPinControls(): void {
		this.pinActions.clear();
		this.pinTools.replaceChildren();
		this.pinStatus.replaceChildren();
		const documentId = this.documentId;
		if (!documentId) return;
		const current = this.currentCollection;
		const pinned = this.groups.find(group => group.id === this.pinned);
		if (current) {
			const active = pinned === current;
			const label = active ? localize('sessions.assets.unpinArtifact', 'Unpin from this artifact') : localize('sessions.assets.pinArtifact', 'Pin to this artifact and use by default in chat');
			const action = this.pinActions.add(new Button(this.pinTools, {
				...defaultButtonStyles, label, title: label, icon: active ? Lxicon.unpin : Lxicon.pin, iconOnly: true, presentation: 'quiet',
				onClick: async () => {
					action.busy = true;
					try { await this.library.pinCollection(documentId, active ? undefined : current.id); }
					catch (error) { this.notifications.error(String(error)); }
					finally { if (action.element.isConnected) action.busy = false; }
				},
			}));
			action.checked = active;
		}
		if (pinned && pinned === current) {
			this.pinStatus.textContent = localize('sessions.assets.pinnedArtifact', 'Pinned · Default for this artifact’s chat');
		} else if (pinned) {
			this.pinActions.add(new Button(this.pinStatus, {
				...defaultButtonStyles, icon: Lxicon.arrowLeft, presentation: 'quiet', size: 'small',
				label: localize('sessions.assets.returnToPin', 'Return to {0}', pinned.name),
				onClick: () => { this.chooseCollection(pinned.id); this.switcher.focus(); },
			}));
		}
	}

	private render(): void {
		if (!this.visible) return;
		const doc = this.grid.ownerDocument;
		const query = this.search.value.trim().toLocaleLowerCase();
		const matches = this.assets.filter(asset =>
			(this.filter === 'all' || asset.kind === this.filter)
			&& matchesAssetQuery(asset, query)
			&& this.containsAsset(asset.id));
		this.tiles.clear();
		this.grid.replaceChildren();
		for (const asset of matches) this.renderAssetCard(asset);
		if (!this.grid.childElementCount) {
			const empty = query || this.filter !== 'all' ? localize('sessions.assets.noResults', 'No matching assets.')
				: this.scope !== allScope ? localize('sessions.assets.noMembers', 'No assets here yet.')
					: localize('sessions.assets.pickerEmpty', 'Save images or text in Your library to use them here.');
			this.grid.append(h(doc, 'p', { className: 'ash-assets-empty', attributes: { role: 'status' } }, empty));
		}
	}

	private renderAssetCard(asset: ArtifactAsset): void {
		const doc = this.grid.ownerDocument;
		const card = h(doc, 'div', { className: 'ash-asset-card ' + asset.kind });
		const copyOnly = asset.kind === 'image' && !this.target.supportsImages;
		const label = copyOnly
			? localize('sessions.assets.copyImage', 'Copy image {0}', asset.title)
			: localize('sessions.assets.insert', 'Insert {0}', asset.title);
		const open = this.tiles.add(new Button(card, {
			...defaultButtonStyles, presentation: 'quiet', label: asset.title, ariaLabel: label,
			icon: copyOnly ? Lxicon.copyLarge : undefined, title: label,
			onClick: () => void this.activate(asset),
		}));
		const preview = h(doc, 'span', { className: 'ash-asset-preview' });
		if (asset.kind === 'image') {
			const { url, registration } = createObjectUrl(getWindow(this.grid), asset.blob);
			this.tiles.add(registration);
			preview.append(h(doc, 'img', { properties: { loading: 'lazy', alt: '', draggable: false, src: url.href } }));
		} else {
			preview.append(h(doc, 'span', {}, asset.text));
		}
		open.element.classList.add('ash-asset-open');
		open.element.prepend(preview);
		this.grid.append(card);
		if (this.target.dropTarget) {
			open.element.draggable = true;
			this.tiles.add(addDisposableListener(open.element, 'dragstart', event => {
				this.clearDrag();
				if (!event.dataTransfer || !this.visible || !this.target.canInsert()) return;
				this.dragged = asset;
				event.dataTransfer.effectAllowed = 'copy';
				event.dataTransfer.setData(dragType, asset.id);
			}));
			this.tiles.add(addDisposableListener(open.element, 'dragend', () => this.clearDrag()));
		}
	}

	private async activate(asset: ArtifactAsset, event?: DragEvent): Promise<void> {
		if (!this.visible || this.isDisposed || this.domNode.hidden) return;
		try {
			if (asset.kind === 'image' && !this.target.supportsImages) {
				const bytes = asset.mediaType === 'image/png' ? asset.blob.arrayBuffer().then(buffer => new Uint8Array(buffer))
					: encodeImageBlobAsPng(asset.blob, this.parent.ownerDocument, this.webWorkers);
				await this.clipboard.writeImage(bytes);
				this.notifications.info(localize('sessions.assets.imageCopied', 'Image copied'));
			} else if (this.target.canInsert(event)) {
				await this.target.insert(asset, event);
			} else if (!event) {
				this.notifications.warn(localize('sessions.assets.editRequired', 'Open an editable view to insert this asset.'));
			}
		} catch (error) {
			this.notifications.error(error instanceof Error ? error : String(error));
		}
	}

	private bindDrop(node: HTMLElement): void {
		this._register(addDisposableListener(node, 'dragover', event => {
			if (!this.dragged || !event.dataTransfer?.types.includes(dragType)) return;
			stopEvent(event);
			const valid = this.target.canInsert(event);
			event.dataTransfer.dropEffect = valid ? 'copy' : 'none';
			node.classList.toggle('ash-asset-drop-target', valid);
		}, true));
		this._register(addDisposableListener(node, 'dragleave', event => {
			if (!isNode(event.relatedTarget) || !node.contains(event.relatedTarget)) node.classList.remove('ash-asset-drop-target');
		}));
		this._register(addDisposableListener(node, 'drop', event => {
			const asset = this.dragged;
			if (!asset || event.dataTransfer?.getData(dragType) !== asset.id) return;
			stopEvent(event);
			this.clearDrag();
			void this.activate(asset, event);
		}, true));
	}
}
