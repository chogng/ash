import { addDisposableListener, svg } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import type { CanvasEditorContributionContext } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { attachCanvasVideo } from '../../canvasEditor/browser/rendering/canvasRaster.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import type { CanvasShape, CanvasVideoSource } from '../../canvasEditor/common/model/canvasDocument.js';
import { getCanvasShapeEntries } from '../../canvasEditor/common/model/hitTest.js';

/** Keep controls out of the document, and allocate a video decoder only during playback. */
export class WhiteboardVideos extends Disposable {
	private readonly player = this._register(new MutableDisposable<DisposableStore>());
	private readonly buttons: SVGGElement;
	private readonly sources = new Map<string, { name: string; video: CanvasVideoSource; }>();

	constructor(private readonly context: CanvasEditorContributionContext) {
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

	private play(id: string | undefined): void {
		const source = id && this.sources.get(id);
		if (!source || this.player.value) { return; }
		const { ownerDocument, editorDomNode, workingCopy } = this.context;
		const store = this.player.value = new DisposableStore();
		const video = ownerDocument.createElement('video');
		video.controls = true;
		video.setAttribute('aria-label', source.name);
		store.add(attachCanvasVideo(video, workingCopy.readMedia(source.video), source.video.mediaType));
		const dialog = store.add(new Dialog(editorDomNode, source.name, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-whiteboard-video'], layout: 'form', disableDefaultAction: true, closeOnBackdropClick: true,
			renderBody: body => body.append(video),
		}, undefined)));
		void dialog.show().finally(() => {
			if (this.player.value === store) { this.close(); this.context.focusCanvas(); }
		});
		// Native controls remain available when automatic playback is blocked.
		void video.play().catch(() => undefined);
	}

	public update(scale: number, shapes: readonly CanvasShape[]): void {
		const { ownerDocument, workingCopy } = this.context;
		this.buttons.replaceChildren();
		this.sources.clear();
		if (this.context.getTool() !== CanvasTool.Select || workingCopy.isBusy) { return; }
		for (const asset of workingCopy.model.value.assets) {
			for (const version of asset.versions) {
				if (version.video) { this.sources.set(version.id, { name: asset.name, video: version.video }); }
			}
		}
		if (!this.sources.size) { return; }
		const hidden = new Set<string>();
		for (const { world, ancestors } of getCanvasShapeEntries(shapes)) {
			if (world.visible === false || world.opacity === 0) { hidden.add(world.id); }
			if (world.kind !== 'image' || hidden.has(world.id) || ancestors.some(id => hidden.has(id))) { continue; }
			const source = this.sources.get(world.assetVersionId);
			if (!source) { continue; }
			const size = Math.min(1 / scale, Math.min(world.width, world.height) / 44);
			const transform = `translate(${world.x + world.width / 2} ${world.y + world.height / 2}) scale(${size})`;
			const button = svg(ownerDocument, 'g', {
				className: 'ash-whiteboard-play', attributes: {
					transform, role: 'button', tabindex: '0', 'data-video': world.assetVersionId,
					'aria-label': localize('sessions.artifacts.whiteboard.play', 'Play {0}', source.name),
				}
			});
			button.append(svg(ownerDocument, 'circle', { attributes: { r: '18' } }), svg(ownerDocument, 'path', { attributes: { d: 'M-4 -7 L8 0 L-4 7 Z' } }));
			this.buttons.append(button);
		}
	}
}
