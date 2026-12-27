import { addDisposableListener, h, isNode, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { encodeImageBlobAsPng } from '../../../../workbench/contrib/mediaPreview/browser/imageEncoder.js';
import type { ArtifactAsset } from './savedAssets.js';
import { SavedAssetsView, type AssetPicker } from './savedAssetsView.js';
import './assetsPanel.css';

const dragType = 'application/x-ash-library-asset';

export interface AssetTarget {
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

/** One lazy panel per editor. Only the target knows how to apply an asset to its document. */
export class AssetsPanel extends Disposable {
	private panel?: HTMLElement;
	private browser?: SavedAssetsView;
	private dragged?: ArtifactAsset;
	private active = true;

	constructor(
		private readonly parent: HTMLElement,
		private readonly target: AssetTarget,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this._register(toDisposable(() => {
			this.clearDrag();
			this.panel?.remove();
		}));
	}

	private create(): HTMLElement {
		const doc = this.parent.ownerDocument;
		const title = localize('sessions.assets.title', 'Assets');
		const panel = h(doc, 'aside', { className: 'ash-assets-panel', attributes: { 'aria-label': title } });
		const header = h(doc, 'div', { className: 'ash-assets-panel-heading' }, h(doc, 'h2', {}, title));
		this._register(new Button(header, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, icon: Lxicon.close,
			label: localize('sessions.assets.close', 'Close assets'), onClick: () => this.toggle(false),
		}));
		const content = h(doc, 'div');
		panel.append(header, content);
		const { target } = this;
		const dropTarget = target.dropTarget;
		this.browser = this._register(this.instantiation.createInstance(SavedAssetsView, content, {
			get documentId() { return target.documentId; },
			action: asset => asset.kind === 'image' && !target.supportsImages
				? { label: localize('sessions.assets.copyImage', 'Copy image {0}', asset.title), icon: Lxicon.copy }
				: { label: localize('sessions.assets.insert', 'Insert {0}', asset.title) },
			activate: asset => void this.activate(asset),
			drag: dropTarget ? (asset, event) => {
				this.clearDrag();
				if (!asset || !event.dataTransfer || !this.active || !target.canInsert()) return;
				this.dragged = asset;
				event.dataTransfer.effectAllowed = 'copy';
				event.dataTransfer.setData(dragType, asset.id);
			} : undefined,
		} satisfies AssetPicker));
		this._register(addDisposableListener(panel, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) { stopEvent(event); this.toggle(false); }
		}));
		if (dropTarget) this.bindDrop(dropTarget);
		this.parent.append(panel);
		return panel;
	}

	private async activate(asset: ArtifactAsset, event?: DragEvent): Promise<void> {
		if (!this.active || this.isDisposed || this.panel?.hidden) return;
		try {
			if (asset.kind === 'image' && !this.target.supportsImages) {
				const bytes = asset.mediaType === 'image/png' ? asset.blob.arrayBuffer().then(buffer => new Uint8Array(buffer))
					: encodeImageBlobAsPng(asset.blob, this.parent.ownerDocument, this.instantiation.get(IWebWorkerService));
				await this.instantiation.get(IClipboardService).writeImage(bytes);
				this.instantiation.get(INotificationService).info(localize('sessions.assets.imageCopied', 'Image copied'));
			} else if (this.target.canInsert(event)) {
				await this.target.insert(asset, event);
			} else if (!event) {
				this.instantiation.get(INotificationService).warn(localize('sessions.assets.editRequired', 'Open an editable view to insert this asset.'));
			}
		} catch (error) {
			this.instantiation.get(INotificationService).error(error instanceof Error ? error : String(error));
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

	clearDrag(): void {
		this.dragged = undefined;
		this.target.dropTarget?.classList.remove('ash-asset-drop-target');
	}

	restorePinnedCollection(): void {
		this.clearDrag();
		this.browser?.restorePinnedCollection();
	}

	setActive(active: boolean): void {
		this.active = active;
		if (!active) this.clearDrag();
		this.browser?.setVisible(active && !this.panel?.hidden);
	}

	toggle(open?: boolean): void {
		if (!this.active || this.isDisposed || (!this.panel && open === false)) return;
		const reveal = open !== false && this.target.reveal?.();
		const visible = open ?? (reveal || !this.panel || this.panel.hidden !== false);
		const panel = this.panel ??= this.create();
		panel.hidden = !visible;
		if (!visible) this.clearDrag();
		this.browser?.setVisible(visible);
		this.target.layout?.();
		if (visible) panel.querySelector('input')?.focus();
		else this.target.focus();
	}
}
