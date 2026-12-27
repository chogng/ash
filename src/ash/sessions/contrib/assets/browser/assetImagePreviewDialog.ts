import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { resourceFileName, saveResourceAs } from '../../../../workbench/browser/download.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { ImageViewer } from '../../../../workbench/contrib/mediaPreview/browser/imageViewer.js';
import { imagePreviewFormatName } from '../../../../workbench/contrib/mediaPreview/common/mediaPreview.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import type { SavedAsset } from './assetLibraryService.js';
import './media/assetImagePreviewDialog.css';

type SavedImageAsset = Extract<SavedAsset, { kind: 'image'; }>;

/** Browse the images in the current result set without replacing the library or its scroll position. */
export class AssetImagePreviewDialog extends Disposable {
	private readonly dialog: Dialog;
	private readonly viewer: ImageViewer;
	private readonly source = this._register(new MutableDisposable());
	private readonly metadata: HTMLElement;
	private readonly feedback: HTMLElement;
	private readonly position: HTMLElement;
	private readonly scale: Button;
	private readonly chat: Button;
	private readonly controls: readonly Button[];

	constructor(
		private readonly owner: HTMLElement,
		private readonly images: readonly SavedImageAsset[],
		private index: number,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ILayoutService layoutService: ILayoutService,
		@IHostService host: IHostService,
		@ISessionsService private readonly sessions: ISessionsService,
	) {
		super();
		const container = layoutService.getContainer(getWindow(owner));
		const doc = owner.ownerDocument;
		const details = h(doc, 'div', { className: 'ash-asset-image-details' });
		this.metadata = h(doc, 'span');
		this.feedback = h(doc, 'span', { attributes: { role: 'status' } });
		details.append(this.metadata, this.feedback);
		const stage = h(doc, 'div', { className: 'ash-asset-image-stage' });
		this.viewer = this._register(instantiation.createInstance(ImageViewer, stage, { wheelZoom: true, dragPan: true }));
		this.viewer.domNode.setAttribute('aria-description', localize('sessions.assets.viewerHelp', 'Press Plus or Minus to zoom, 1 for actual size, or 0 to fit. Drag or press Shift with an arrow key to pan. Press Escape to close.'));
		const navigation = h(doc, 'div', { className: 'ash-asset-image-navigation' });
		const zoom = h(doc, 'div', { className: 'ash-asset-image-zoom' });
		const actions = h(doc, 'div', { className: 'ash-asset-image-actions' });
		this.dialog = this._register(new Dialog(container, images[index].title, [], createWorkbenchDialogOptions({
			layout: 'form', extraClasses: ['ash-asset-image-preview-dialog'], closeOnBackdropClick: true, disableDefaultAction: true,
			renderBody: body => body.append(details, stage),
			renderFooter: footer => footer.append(navigation, zoom, actions),
		}, host)));

		this.position = h(doc, 'span', { attributes: { role: 'status' } });
		if (images.length > 1) {
			const move = (step: number) => {
				this.index = (this.index + step + this.images.length) % this.images.length;
				void this.load();
			};
			this.createButton(navigation, Lxicon.chevronLeft, localize('sessions.assets.previousImage', 'Previous image'), () => move(-1));
			navigation.append(this.position);
			this.createButton(navigation, Lxicon.chevronRight, localize('sessions.assets.nextImage', 'Next image'), () => move(1));
			this._register(addDisposableListener(this.dialog.domNode, 'keydown', event => {
				if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
				if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
				stopEvent(event);
				// The focused action may be disabled or hidden while the next image loads.
				this.viewer.domNode.focus({ preventScroll: true });
				move(event.key === 'ArrowLeft' ? -1 : 1);
			}));
		}

		const zoomOut = this.createButton(zoom, Lxicon.remove, localize('media.image.zoomOut', 'Zoom out'), () => this.viewer.zoomOut());
		const actualSize = localize('media.image.actualSize', 'Actual size');
		this.scale = this._register(new Button(zoom, {
			...defaultButtonStyles, presentation: 'quiet', label: '', title: actualSize, ariaLabel: actualSize, onClick: () => this.viewer.setScale(1),
		}));
		const percent = new Intl.NumberFormat(getNLSLanguage(), { style: 'percent' });
		this._register(this.viewer.onDidChangeDisplayScale(value => {
			const label = percent.format(value);
			if (this.scale.label === label) return;
			this.scale.label = label;
			this.scale.element.setAttribute('aria-description', localize('media.image.zoomValue', 'Zoom: {0}', label));
		}));
		const zoomIn = this.createButton(zoom, Lxicon.add, localize('media.image.zoomIn', 'Zoom in'), () => this.viewer.zoomIn());
		const fit = this.createButton(zoom, Lxicon.screenFull, localize('media.image.fit', 'Fit to window'), () => this.viewer.setScale('fit'));
		this.chat = this.createButton(actions, Lxicon.chatSession, localize('sessions.assets.source', 'Open source chat'), async () => {
			const origin = this.images[this.index].origin;
			if (origin) {
				await this.sessions.openSession(origin.sessionId, origin.threadId);
				await this.dialog.requestClose();
			}
		});
		const copy = this.createButton(actions, Lxicon.copy, localize('media.image.copy', 'Copy image'), async () => {
			const image = this.images[this.index];
			await this.viewer.copyImage();
			if (this.images[this.index] === image) this.feedback.textContent = localize('sessions.assets.imageCopied', 'Image copied');
		});
		this._register(this.viewer.onDidFailCopy(error => this.feedback.textContent = toErrorMessage(error)));
		this.createButton(actions, Lxicon.download, localize('media.image.save', 'Save image'), () => {
			const { title, blob } = this.images[this.index];
			return this.instantiation.invokeFunction(saveResourceAs, blob, resourceFileName(title, blob.type), doc);
		});
		const open = host.openImage?.bind(host);
		if (open) {
			this.createButton(actions, Lxicon.openInProduct, localize('sessions.assets.openImage', 'Open in default app'), async () => {
				await open(new Uint8Array(await this.images[this.index].blob.arrayBuffer()));
			});
		}
		this.controls = [zoomOut, this.scale, zoomIn, fit, copy];
	}

	public async show(): Promise<void> {
		const closed = this.dialog.show();
		void this.load();
		await closed;
	}

	private createButton(parent: HTMLElement, icon: Icon, label: string, run: () => void | Promise<void>): Button {
		const control = this._register(new Button(parent, {
			...defaultButtonStyles, presentation: 'quiet', icon, iconOnly: true, label, title: label,
			onClick: async () => {
				control.busy = true;
				try { await run(); }
				catch (error) { this.feedback.textContent = toErrorMessage(error); }
				finally { control.busy = false; }
			},
		}));
		return control;
	}

	private async load(): Promise<void> {
		const { title, blob, mediaType, width, height, origin } = this.images[this.index];
		this.dialog.updateMessage(title);
		this.position.textContent = `${this.index + 1} / ${this.images.length}`;
		this.metadata.textContent = `${imagePreviewFormatName(mediaType)} · ${width} × ${height} · ${ByteSize.formatSize(blob.size)}`;
		this.chat.hidden = !origin;
		this.feedback.textContent = '';
		// Clear the previous pixels and copy source together before publishing the new URL.
		this.viewer.clear();
		for (const control of this.controls) control.enabled = false;
		this.scale.label = '…';
		this.scale.element.removeAttribute('aria-description');
		try {
			const { url, registration } = createObjectUrl(getWindow(this.owner), blob);
			this.source.value = registration;
			const ready = await this.viewer.setSource(url.href, {
				alt: title, data: { mimeType: mediaType, read: async () => new Uint8Array(await blob.arrayBuffer()) },
			});
			if (!ready || this.isDisposed) return;
			for (const control of this.controls) control.enabled = true;
		} catch (error) {
			if (this.isDisposed) return;
			this.scale.label = '—';
			this.feedback.textContent = toErrorMessage(error);
		}
	}
}
