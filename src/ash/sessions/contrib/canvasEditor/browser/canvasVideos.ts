import './canvasVideos.css';
import { addDisposableListener, svg } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import type { ICanvasEditor } from './canvasEditorBrowser.js';
import { attachCanvasVideo } from '../../canvas/browser/rendering/canvasMedia.js';
import { CanvasTool } from '../common/canvasEditorModes.js';
import type { CanvasVideoSource } from '../../canvas/common/model/canvasDocument.js';
import type { ShapeEntry } from '../../canvas/common/model/canvasShapes.js';

/** Keep controls out of the document, and allocate a video decoder only during playback. */
export class CanvasVideos extends Disposable {
	private readonly player = this._register(new MutableDisposable<DisposableStore>());
	private readonly buttons: SVGGElement;
	private readonly sources = new Map<string, { name: string; video: CanvasVideoSource; }>();

	constructor(private readonly context: ICanvasEditor) {
		super();
		const { ownerDocument, overlayDomNode, workingCopy } = context;
		this.buttons = svg(ownerDocument, 'g');
		overlayDomNode.append(this.buttons);
		this._register(toDisposable(() => this.buttons.remove()));
		this._register(workingCopy.model.onDidChange(() => this.close()));
		this._register(addDisposableListener(this.buttons, 'pointerdown', event => event.stopPropagation()));
		this._register(addDisposableListener(this.buttons, 'click', event => {
			event.stopPropagation();
			this.play((event.target as SVGElement).closest<SVGGElement>('[data-video]')?.dataset.video);
		}));
		this._register(addDisposableListener(this.buttons, 'keydown', event => {
			if (event.key !== 'Enter' && event.key !== ' ') { return; }
			event.preventDefault();
			event.stopPropagation();
			this.play((event.target as SVGElement).dataset.video);
		}));
	}

	public close(): void { this.player.clear(); }

	public play(id: string | undefined, preview?: HTMLElement): void {
		const source = id && this.sources.get(id);
		if (!source || this.player.value || this.isDisposed) return;
		const store = this.player.value = new DisposableStore();
		void this.open(store, source, preview).catch(error => {
			if (this.player.value === store) { this.close(); onUnexpectedError(error); }
		});
	}

	private async open(store: DisposableStore, source: { name: string; video: CanvasVideoSource; }, preview?: HTMLElement): Promise<void> {
		const { ownerDocument, domNode, workingCopy } = this.context;
		const bytes = await workingCopy.loadVideo(source.video);
		if (store.isDisposed) return;
		const video = ownerDocument.createElement('video');
		video.controls = true;
		video.setAttribute('aria-label', source.name);
		store.add(attachCanvasVideo(video, bytes, source.video.mediaType));
		const dialog = store.add(new Dialog(preview ?? domNode, source.name, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-canvas-video'], layout: 'form', disableDefaultAction: true, closeOnBackdropClick: true,
			renderBody: body => body.append(video),
		}, undefined)));
		void dialog.show().finally(() => {
			if (this.player.value === store) { this.close(); if (preview) preview.focus(); else this.context.focus(); }
		});
		// Native controls remain available when automatic playback is blocked.
		void video.play().catch(() => undefined);
	}

	public update(scale: number, entries: readonly ShapeEntry[]): void {
		const { ownerDocument, workingCopy } = this.context;
		this.buttons.replaceChildren();
		this.sources.clear();
		for (const asset of workingCopy.model.value.assets) {
			for (const version of asset.versions) {
				if (version.video) { this.sources.set(version.id, { name: asset.name, video: version.video }); }
			}
		}
		if (!this.sources.size || this.context.currentTool !== CanvasTool.Select || workingCopy.isBusy) { return; }
		const hidden = new Set<string>();
		for (const entry of entries) {
			if (entry.shape.kind === 'path') continue;
			const { world, ancestors } = entry;
			if (world.visible === false || world.opacity === 0) { hidden.add(world.id); }
			if (world.kind !== 'image' || hidden.has(world.id) || ancestors.some(id => hidden.has(id))) { continue; }
			const source = this.sources.get(world.assetVersionId);
			if (!source) { continue; }
			const size = Math.min(1 / scale, Math.min(world.width, world.height) / 44);
			const transform = `translate(${world.x + world.width / 2} ${world.y + world.height / 2}) scale(${size})`;
			const button = svg(ownerDocument, 'g', {
				className: 'ash-canvas-play', attributes: {
					transform, role: 'button', tabindex: '0', 'data-video': world.assetVersionId,
					'aria-label': localize('sessions.artifacts.whiteboard.play', 'Play {0}', source.name),
				}
			});
			button.append(svg(ownerDocument, 'circle', { attributes: { r: '18' } }), svg(ownerDocument, 'path', { attributes: { d: 'M-4 -7 L8 0 L-4 7 Z' } }));
			this.buttons.append(button);
		}
	}
}
