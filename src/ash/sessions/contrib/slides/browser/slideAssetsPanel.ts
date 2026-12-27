import { addDisposableListener, h, isElement, isNode, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { ArtifactAsset } from '../../artifact/browser/savedAssets.js';
import { SavedAssetsView } from '../../artifact/browser/savedAssetsView.js';
import type { CanvasEditorContributionContext } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { hitTestCanvasShapes } from '../../canvasEditor/common/model/hitTest.js';

const dragType = 'application/x-ash-library-asset';

export class SlideAssetsPanel extends Disposable {
	private readonly panel: HTMLElement;
	private readonly browser: SavedAssetsView;
	private dragged: ArtifactAsset | undefined;
	private active = false;

	constructor(
		parent: HTMLElement,
		private readonly context: CanvasEditorContributionContext,
		private readonly pages: CanvasFrameNavigator,
		private readonly canEdit: () => boolean,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const doc = parent.ownerDocument;
		const title = localize('sessions.assets.title', 'Assets');
		this.panel = h(doc, 'aside', { className: 'ash-slide-assets', attributes: { 'aria-label': title } });
		this.panel.hidden = true;
		const header = h(doc, 'div', { className: 'ash-slide-assets-heading' }, h(doc, 'h2', {}, title));
		this._register(new Button(header, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, icon: Lxicon.close,
			label: localize('sessions.assets.close', 'Close assets'), onClick: () => this.toggle(),
		}));
		const content = h(doc, 'div');
		this.panel.append(header, content);
		parent.append(this.panel);
		this._register(toDisposable(() => this.panel.remove()));
		this.browser = this._register(instantiation.createInstance(SavedAssetsView, content, undefined, {
			get documentId() { return context.workingCopy.model.value.documentId; },
			insert: (asset: ArtifactAsset) => void this.insert(asset),
			drag: (asset: ArtifactAsset | undefined, event: DragEvent) => {
				this.clearDrag();
				if (!asset || !event.dataTransfer || !this.canEdit()) return;
				this.dragged = asset;
				event.dataTransfer.effectAllowed = 'copy';
				event.dataTransfer.setData(dragType, asset.id);
			},
		}));
		let documentId = context.workingCopy.model.value.documentId;
		this._register(context.workingCopy.model.onDidChange(() => {
			if (documentId !== context.workingCopy.model.value.documentId) {
				documentId = context.workingCopy.model.value.documentId;
				this.browser.restorePinnedCollection();
			}
		}));
		this._register(addDisposableListener(this.panel, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) { stopEvent(event); this.toggle(); }
		}));
		const canvas = context.canvasDomNode;
		this._register(addDisposableListener(canvas, 'dragover', event => {
			if (!this.dragged || !event.dataTransfer?.types.includes(dragType)) return;
			stopEvent(event);
			const valid = this.canEdit() && !!this.point(event);
			event.dataTransfer.dropEffect = valid ? 'copy' : 'none';
			canvas.classList.toggle('ash-slide-asset-target', valid);
		}, true));
		this._register(addDisposableListener(canvas, 'dragleave', event => {
			if (!isNode(event.relatedTarget) || !canvas.contains(event.relatedTarget)) canvas.classList.remove('ash-slide-asset-target');
		}));
		this._register(addDisposableListener(canvas, 'drop', event => {
			const asset = this.dragged;
			if (!asset || event.dataTransfer?.getData(dragType) !== asset.id) return;
			stopEvent(event);
			this.clearDrag();
			void this.insert(asset, event);
		}, true));
		this._register(pages.onDidChangeSelection(() => {
			this.clearDrag();
			if (!pages.selectedFrame) this.setOpen(false);
		}));
		this._register(pages.onDidChangePresentation(presenting => {
			this.clearDrag();
			this.browser.setVisible(!presenting && this.active && !this.panel.hidden);
		}));
	}

	setActive(active: boolean): void {
		this.active = active;
		if (!active) this.clearDrag();
		this.browser.setVisible(active && !this.panel.hidden && !this.pages.isPresenting);
	}

	private clearDrag(): void {
		this.dragged = undefined;
		this.context.canvasDomNode.classList.remove('ash-slide-asset-target');
	}

	toggle(open = !!this.panel.hidden): void {
		this.setOpen(open);
		if (this.panel.hidden) this.context.focusCanvas();
		else this.panel.querySelector('input')?.focus();
	}

	private setOpen(open: boolean): void {
		this.panel.hidden = !open;
		this.setActive(this.active);
	}

	private point(event?: DragEvent) {
		const frame = this.pages.selectedFrame;
		if (!frame) return undefined;
		if (!event) return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
		const point = this.context.toDesignPoint(event);
		if (point.x < frame.x || point.y < frame.y || point.x > frame.x + frame.width || point.y > frame.y + frame.height) return undefined;
		return point;
	}

	private async insert(asset: ArtifactAsset, event?: DragEvent): Promise<void> {
		const frame = this.pages.selectedFrame;
		const point = this.point(event);
		if (!frame || !point || !this.canEdit()) return;
		const { context } = this;
		const target = event ? hitTestCanvasShapes([frame], point) : undefined;
		if (asset.kind === 'text' && (!event || target?.kind === 'text' && isElement(event.target) && event.target.closest('[contenteditable=true]'))
			&& context.insertTextAtCaret(asset.text)) return;
		context.finishEditing();
		context.setTool(CanvasTool.Select);
		let id: string | undefined;
		if (asset.kind === 'image') {
			const slot = target?.kind === 'rectangle' && target.imagePlaceholder ? target
				: !event ? frame.children.find(child => child.kind === 'rectangle' && child.imagePlaceholder && child.visible !== false) : undefined;
			const replace = target?.kind === 'image' && !context.commands.components.isInstanceChild(target.id)
				&& !context.workingCopy.model.value.assets.find(item => item.id === target.assetId)?.versions.some(version => version.id === target.assetVersionId && version.video);
			id = await context.workingCopy.insertImageCopy(asset, replace ? { imageId: target.id } : slot ? { placeholderId: slot.id } : point);
			if (!this.canEdit() || this.pages.selectedId !== frame.id) return;
		} else {
			id = generateUuid();
			const width = Math.min(frame.width, 460);
			const fontSize = 32;
			context.commands.insertShape({
				id, kind: 'text', text: asset.text, width, height: 40, fontSize, rotation: 0,
				x: Math.max(frame.x, Math.min(point.x - width / 2, frame.x + frame.width - width)),
				y: Math.max(frame.y, Math.min(point.y - 20, frame.y + frame.height - 40)),
				textAutoResize: 'height', fill: '#242424',
			});
		}
		if (id) context.selectShape(id);
		context.focusCanvas();
	}
}
