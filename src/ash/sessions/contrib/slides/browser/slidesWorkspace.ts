import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { IArtifactWorkspace } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import type { CanvasVideos } from '../../canvasEditor/browser/canvasVideos.js';
import { CanvasWorkspace, ArtifactWorkspaceCanEdit } from '../../canvasEditor/browser/canvasWorkspace.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasDocument.js';
import { isCanvasTextLink } from '../../canvasEditor/common/model/canvasText.js';
import { SlideLayoutPicker } from './slideLayouts.js';
import { SlideObjectActions } from './slideObjectActions.js';
import { SlideShapeSelectionOverlay } from './slideShapeSelectionOverlay.js';
import { SlidesTools } from './slidesTools.js';
import { SlidesActive, createSlidesEditorToolbarOptions, SlidesView } from './slidesView.js';
import './media/slidesWorkspace.css';

export const SlidesPageContext = {
	HasSlides: new RawContextKey<boolean>('sessions.artifacts.slides.hasSlides', false),
	CanMoveEarlier: new RawContextKey<boolean>('sessions.artifacts.slides.canMoveEarlier', false),
	CanMoveLater: new RawContextKey<boolean>('sessions.artifacts.slides.canMoveLater', false),
};

export const HasActiveSlide = ContextKeyExpr.and(SlidesActive, SlidesPageContext.HasSlides.isEqualTo(true));
export const SlidesEditable = ContextKeyExpr.and(SlidesActive, ArtifactWorkspaceCanEdit.isEqualTo(true));

export class SlidesWorkspace extends CanvasWorkspace {
	protected override readonly openDocumentMenu = Menus.ArtifactEditorToolbar;
	editorToolbarOptions: IArtifactWorkspace['editorToolbarOptions'];
	private slidesView!: SlidesView;
	get view(): SlidesView { return this.slidesView; }
	get pages(): CanvasFrameNavigator { return this.getOrCreateFrameNavigator(); }
	get tools(): SlidesTools { return this.editor.getContribution<SlidesTools>(SlidesTools.ID)!; }

	private layoutPicker!: SlideLayoutPicker;
	objects!: SlideObjectActions;

	protected override createModeContent(instantiation: IInstantiationService): void {
		const contextKeys = instantiation.get(IContextKeyService);
		const pages = this.pages;
		const tools = this.tools;
		this.slidesView = this._register(new SlidesView(this.editor, pages, contextKeys, (notes, group) => this.updateNotes(notes, group)));
		this.objects = instantiation.createInstance(SlideObjectActions, this.editor, tools, pages);
		this.editor.usePageView({
			pages, add: () => this.addSlide(), scroll: wheel => this.view.scroll(wheel),
			reveal: id => { this.view.setGrid(false); pages.select(id); },
		});
		const overlay = this._register(instantiation.createInstance(SlideShapeSelectionOverlay, tools.context, this.editor));
		tools.bindPage(pages, entries => {
			this.objects.updateSelection(entries);
			overlay.update(entries);
		});
		this._register(pages.onDidChangePresentation(() => tools.context.renderCanvas()));
		this.layoutPicker = this._register(new SlideLayoutPicker(tools.context, pages, (children, group) => {
			this.view.setGrid(false);
			pages.select(this.addFrame(1280, 720, children, group));
		}));
		this.editorToolbarOptions = createSlidesEditorToolbarOptions(this.view, contextKeys, instantiation.get(IContextMenuService));
		this.bindPresentationMedia(tools.videos, instantiation.get(IOpenerService));
	}

	public addSlide(): void {
		this.layoutPicker.addSlide();
	}

	public openAssets(): void { this.assetPicker.toggle(true); }

	private updateNotes(notes: string, group: object): void {
		const frame = this.pages.selectedFrame;
		if (!frame || !this.tools.enabled) return;
		const { model } = this.document;
		const updated = { ...frame, speakerNotes: notes || undefined };
		model.applyEdit(model.value.shapes.map(shape => shape === frame ? updated : shape), undefined, undefined, group);
	}

	reorder(offset: -1 | 1): void {
		const { frames, selectedId } = this.pages;
		const index = frames.findIndex(frame => frame.id === selectedId);
		const adjacent = frames[index + offset];
		if (!adjacent || index < 0) return;
		const { model } = this.document;
		const shapes = [...model.value.shapes];
		const source = shapes.indexOf(frames[index]);
		const target = shapes.indexOf(adjacent);
		[shapes[source], shapes[target]] = [shapes[target], shapes[source]];
		model.applyEdit(shapes);
	}

	public present(): void {
		this.pages.showPreview(true);
	}

	private bindPresentationMedia(videos: CanvasVideos, opener: IOpenerService): void {
		const links = this._register(new DisposableStore());
		this._register(this.pages.onDidRenderPreview(({ frame, scene }) => {
			links.clear();
			const items = new Map(flattenCanvasShapes([frame]).map(item => [item.id, item]));
			for (const element of scene.querySelectorAll<SVGElement | HTMLElement>('[data-shape-id], [data-canvas-text-link]')) {
				const item = items.get(element.dataset.shapeId!);
				const url = element.dataset.canvasTextLink ?? item?.interactions?.find(interaction => interaction.trigger === 'click')?.actions.find(step => step.action === 'url')?.url;
				let run: () => void;
				if (url && (element.dataset.canvasTextLink ? isCanvasTextLink(url) : /^https?:\/\//iu.test(url))) {
					element.setAttribute('role', 'link');
					if (element.dataset.canvasTextLink) element.setAttribute('title', url);
					else element.setAttribute('aria-label', url);
					run = () => { void opener.open(url, { openExternal: true, allowCommands: false, fromUserGesture: true }); };
				} else if (item?.kind === 'image') {
					const asset = this.document.model.value.assets.find(asset => asset.id === item.assetId);
					if (!asset?.versions.some(version => version.id === item.assetVersionId && version.video)) continue;
					element.setAttribute('role', 'button');
					element.setAttribute('aria-label', localize('sessions.artifacts.whiteboard.play', 'Play {0}', asset.name));
					run = () => videos.play(item.assetVersionId, this.pages.previewDomNode);
				} else { continue; }
				element.setAttribute('tabindex', '0');
				links.add(addDisposableListener(element, 'click', event => { stopEvent(event); run(); }));
				links.add(addDisposableListener(element, 'keydown', event => {
					if (event.key === 'Enter' || event.key === ' ') { stopEvent(event); run(); }
				}));
			}
		}));
	}

	protected override revealAssets(): boolean {
		if (!this.view.isGrid) return false;
		this.view.setGrid(false);
		return true;
	}

	protected override bindToolbarContext(contextKeys: IContextKeyService): () => void {
		const earlier = SlidesPageContext.CanMoveEarlier.bindTo(contextKeys);
		const later = SlidesPageContext.CanMoveLater.bindTo(contextKeys);
		const hasSlides = SlidesPageContext.HasSlides.bindTo(contextKeys);
		const update = () => {
			const frames = this.pages.frames;
			const index = frames.findIndex(frame => frame.id === this.pages.selectedId);
			earlier.set(index > 0);
			later.set(index >= 0 && index < frames.length - 1);
			hasSlides.set(frames.length > 0);
		};
		this._register(this.pages.onDidChangeSelection(() => {
			this.assetPicker.clearDrag();
			if (!this.pages.selectedFrame) this.assetPicker.toggle(false);
			contextKeys.bufferChangeEvents(update);
		}));
		return update;
	}
}
