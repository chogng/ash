import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { Action2, MenuItemAction, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { artifactAssetsAction } from '../../artifact/browser/artifactAssets.js';
import type { IArtifactWorkspace } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import { artifactMenuPresentation } from '../../artifact/browser/widget/artifactContextMenu.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';
import { registerCanvasDocument } from '../../canvasEditor/browser/canvasCatalog.js';
import { registerCanvasDocumentOptions } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorExtensions.js';
import { CanvasFrameNavigator, CanvasPageActionViewItem } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasDocument.js';
import type { SlideLayouts } from './slideLayouts.js';
import { activeSlide, HasSlides, SlidesView, slidesThumbnails, slidesViewMenu } from './slidesView.js';
import { SlidesPropertiesViewPane } from './slidesPropertiesView.js';
import { CanMoveSlideEarlier, CanMoveSlideLater, SlidesTools } from './slidesTools.js';
import './slides.css';

class SlidesWorkspace extends CanvasWorkspace {
	editorToolbarOptions: IArtifactWorkspace['editorToolbarOptions'];
	view!: SlidesView;
	tools!: SlidesTools;
	private pages!: CanvasFrameNavigator;
	private layouts!: SlideLayouts;
	public static registerToolbarActions(): void {
		const when = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Slides);
		const menu = { id: Menus.ArtifactEditorToolbar, group: 'navigation', when: activeSlide };
		const editable = ArtifactWorkspaceCanEdit.isEqualTo(true);
		const showPages = ContextKeyExpr.and(activeSlide, slidesThumbnails.isEqualTo(false));
		for (const { run, ...desc } of [
			{
				id: 'sessions.artifacts.slides.add', title: localize2('sessions.artifacts.slides.add', 'Add slide'), icon: Lxicon.add,
				precondition: editable, menu: { ...menu, order: 0 },
				run: (workspace: SlidesWorkspace) => workspace.layouts.addSlide(),
			},
			// The overflow menu opens the grid when the inline page picker cannot fit.
			{
				id: 'sessions.artifacts.slides.pages', title: localize2('sessions.artifacts.pages', 'Pages'),
				precondition: ContextKeyExpr.and(editable, showPages), menu: { ...menu, when: showPages, order: 1 },
				run: (workspace: SlidesWorkspace) => workspace.view.run('grid'),
			},
			{
				id: 'sessions.artifacts.slides.present', title: localize2('sessions.artifacts.slides.present', 'Present'), icon: Lxicon.play,
				precondition: ContextKeyExpr.and(editable, HasSlides.isEqualTo(true)), menu: { ...menu, when, order: 2 },
				run: (workspace: SlidesWorkspace) => workspace.pages.showPreview(true),
			},
		]) {
			registerAction2(class extends Action2 {
				constructor() { super(desc); }
				override run(_accessor: ServicesAccessor, workspace: unknown) {
					if (workspace instanceof SlidesWorkspace && workspace.canRun(desc.precondition)) return run(workspace);
				}
			});
		}
	}
	protected override createModeContent(instantiation: IInstantiationService): void {
		const menus = instantiation.get(IContextMenuService);
		const contextKeyService = instantiation.get(IContextKeyService);
		this.pages = this._register(new CanvasFrameNavigator(this.contentDomNode, this.document));
		this._register(this.pages.onDidChangePresentation(visible => this.setToolbarActive(!visible)));
		const tools = this.tools = this.editor.getContribution<SlidesTools>(SlidesTools.id)!;
		this.editor.usePageView({ pages: this.pages, add: () => this.layouts.addSlide(), scroll: wheel => this.view.scroll(wheel) });
		this.view = this._register(new SlidesView(this.editor, this.pages, contextKeyService));
		this.layouts = tools.attachPages(this.editor, this.pages, () => this.assetsPanel.toggle(true), (children, group) => {
			this.view.run('one');
			this.pages.select(this.addFrame(1280, 720, children, group));
		});
		this.editorToolbarOptions = {
			contextKeyService,
			responsiveBehavior: { enabled: true },
			actionViewItemProvider: (action, options) => {
				if (action instanceof SubmenuItemAction && action.item.submenu === slidesViewMenu) {
					return new DropdownMenuActionViewItem(action, action.actions, {
						showContextMenu: delegate => menus.showContextMenu({
							...delegate, ...artifactMenuPresentation({
								menuClassName: 'ash-slides-view-menu',
								getMenuActionViewItem: (item, options) => this.view.menuItem(item, options),
							}, delegate),
							gap: 4,
						}),
					}, { ...options, iconOnly: false, indicator: 'visible' });
				}
				if (action instanceof MenuItemAction) {
					if (action.id === 'sessions.artifacts.slides.add' || action.id === artifactAssetsAction) return new MenuEntryActionViewItem(action, { ...options, iconOnly: false });
					if (action.id === 'sessions.artifacts.slides.pages') return new CanvasPageActionViewItem(action, this.pages);
				}
				return undefined;
			},
		};
		this.bindPresentationMedia(tools, instantiation.get(IOpenerService));
	}

	private bindPresentationMedia(tools: SlidesTools, opener: IOpenerService): void {
		const links = this._register(new DisposableStore());
		this._register(this.pages.onDidRenderPreview(({ frame, scene }) => {
			links.clear();
			const items = new Map(flattenCanvasShapes([frame]).map(item => [item.id, item]));
			for (const element of scene.querySelectorAll<SVGElement>('[data-shape-id]')) {
				const item = items.get(element.dataset.shapeId!);
				const url = item?.interactions?.find(interaction => interaction.trigger === 'click')?.actions.find(step => step.action === 'url')?.url;
				let run: () => void;
				if (url && /^https?:\/\//iu.test(url)) {
					element.setAttribute('role', 'link');
					element.setAttribute('aria-label', url);
					run = () => { void opener.open(url, { openExternal: true, allowCommands: false, fromUserGesture: true }); };
				} else if (item?.kind === 'image') {
					const asset = this.document.model.value.assets.find(asset => asset.id === item.assetId);
					if (!asset?.versions.some(version => version.id === item.assetVersionId && version.video)) continue;
					element.setAttribute('role', 'button');
					element.setAttribute('aria-label', localize('sessions.artifacts.whiteboard.play', 'Play {0}', asset.name));
					run = () => tools.videos.play(item.assetVersionId, this.pages.previewDomNode);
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
		this.view.run('one');
		return true;
	}

	protected override bindToolbarContext(contextKeys: IContextKeyService): () => void {
		const earlier = CanMoveSlideEarlier.bindTo(contextKeys);
		const later = CanMoveSlideLater.bindTo(contextKeys);
		const hasSlides = HasSlides.bindTo(contextKeys);
		const update = () => {
			const frames = this.pages.frames;
			const index = frames.findIndex(frame => frame.id === this.pages.selectedId);
			earlier.set(index > 0);
			later.set(index >= 0 && index < frames.length - 1);
			hasSlides.set(frames.length > 0);
		};
		this._register(this.pages.onDidChangeSelection(() => {
			this.assetsPanel.clearDrag();
			if (!this.pages.selectedFrame) this.assetsPanel.toggle(false);
			contextKeys.bufferChangeEvents(update);
		}));
		return update;
	}
	public override focus(): void { if (this.pages.isPresenting) { this.pages.focus(); } else { super.focus(); } }
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.pages.setVisible(visible);
		if (visible && this.pages.isPresenting) this.setToolbarActive(false);
	}
}

registerCanvasDocumentOptions('slides', {
	suggestTitle: document => document.shapes.find(shape => shape.kind === 'frame' && shape.name?.trim())?.name,
	toolsHelp: () => localize('sessions.artifacts.slides.toolsHelp', 'The bottom toolbar inserts shapes, tables and media on the current slide. Choose Text <keybinding:sessions.artifacts.slides.text>, then click to type or drag to draw a text box. Open Assets or choose From library under Insert media. Drag a saved asset onto the slide or activate its card to insert a copy. Drop an image on another image to replace it. Choose a collection and pin it to this presentation to see it first when Assets reopens. Switching collections leaves the pin in place. Allow Ash to use the pinned collection in the presentation chat, or type @ to choose collections, images or text for a single message. In Shape tools, use the arrow keys and press Enter to insert a shape. Escape closes the menu. The main button inserts another copy of the last shape. Drag a corner of a selected shape to resize it. Hold Shift to keep its proportions. The floating toolbar changes fill, stacking order and alignment, opens shape comments or shows shape properties. In a comment, Enter posts and Shift+Enter inserts a new line. Select a comment marker to reopen the thread. Objects can be dragged off the slide and back. To draw a shape, use a keyboard shortcut for Rectangle <keybinding:sessions.artifacts.slides.rectangle>, Rounded rectangle <keybinding:sessions.artifacts.slides.roundedRectangle>, Ellipse <keybinding:sessions.artifacts.slides.ellipse>, Line <keybinding:sessions.artifacts.slides.line> or Connector <keybinding:sessions.artifacts.slides.connector>, then click or drag on the slide. Escape returns to selection. Ask Ash adds the selected content or current slide text to the chat draft.'),
	packageRequiredMessage: localize2('sessions.artifacts.slides.openPackage', 'Choose an Ash Slides file package (.ash-design).'),
	copy: {
		title: localize2('sessions.artifacts.slides.exportCopy', 'Export editable copy'),
		filename: 'slides.ash-design',
		message: name => localize('sessions.design.exported', 'Exported {0}', name),
	},
});

registerCanvasEditorContribution(SlidesTools.id, {
	create: (context, services) => context.workingCopy.kind === 'slides' ? services.createInstance(SlidesTools, context) : undefined,
});
SlidesWorkspace.registerToolbarActions();
registerCanvasProperties(SlidesPropertiesViewPane);

registerCanvasWorkspace({
	id: ArtifactWorkspaceId.Slides,
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Slides),
	description: localize('sessions.artifacts.slides.description', 'Build a slide deck, arrange pages and present your work.'),
	icon: creationIcons.slides,
	help: localize('sessions.artifacts.slides.help', 'Choose Title, Bullets, Image + caption or Blank for the first slide. Add slide creates a 16:9 slide with six layouts to choose from below the canvas. Select a thumbnail to switch slides. In narrow editors, use the arrows or hover over the marks between them to see thumbnails. Turn off Slide thumbnails in View to use the Pages menu. View also offers a grid, speaker notes, rulers and zoom. Fit the slide <keybinding:sessions.artifacts.slides.fit> centers the page as the window changes. In fit mode, scroll up or down on the canvas to change slides. The canvas context menu offers Move slide earlier and Move slide later. Undo restores the previous order. During a presentation, scroll or use Left and Right to change slides and press Escape to return to editing.'),
}, SlidesWorkspace);

registerCanvasDocument('slides', () => getArtifactWorkspaceTitle(ArtifactWorkspaceId.Slides));
