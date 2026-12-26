import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { Action2, MenuItemAction, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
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
import { SlidesView, slidesThumbnails, slidesViewMenu } from './slidesView.js';
import { SlidesPropertiesViewPane } from './slidesPropertiesView.js';
import { SlidesTools } from './slidesTools.js';
import './slides.css';

const CanMoveSlideEarlier = new RawContextKey<boolean>('sessions.artifacts.slides.canMoveEarlier', false);
const CanMoveSlideLater = new RawContextKey<boolean>('sessions.artifacts.slides.canMoveLater', false);
const HasSlides = new RawContextKey<boolean>('sessions.artifacts.slides.hasSlides', false);

class SlidesWorkspace extends CanvasWorkspace {
	editorToolbarOptions: IArtifactWorkspace['editorToolbarOptions'];
	view!: SlidesView;
	tools!: SlidesTools;
	private pages!: CanvasFrameNavigator;
	public static registerToolbarActions(): void {
		const when = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Slides);
		const menu = { id: Menus.ArtifactEditorToolbar, group: 'navigation', when };
		const editable = ArtifactWorkspaceCanEdit.isEqualTo(true);
		const showPages = ContextKeyExpr.and(when, slidesThumbnails.isEqualTo(false));
		for (const { run, ...desc } of [
			{
				id: 'sessions.artifacts.slides.add', title: localize2('sessions.artifacts.slides.add', 'Add slide'), icon: Lxicon.add,
				precondition: editable, menu: { ...menu, order: 0 },
				run: (workspace: SlidesWorkspace) => workspace.addSlide(),
			},
			// The overflow menu opens the grid when the inline page picker cannot fit.
			{
				id: 'sessions.artifacts.slides.pages', title: localize2('sessions.artifacts.pages', 'Pages'),
				precondition: ContextKeyExpr.and(editable, showPages, HasSlides.isEqualTo(true)), menu: { ...menu, when: showPages, order: 1 },
				run: (workspace: SlidesWorkspace) => workspace.view.run('grid'),
			},
			{
				id: 'sessions.artifacts.slides.earlier', title: localize2('sessions.artifacts.slides.earlier', 'Move slide earlier'), icon: Lxicon.arrowLeft,
				precondition: ContextKeyExpr.and(editable, CanMoveSlideEarlier.isEqualTo(true)), menu: { ...menu, order: 2 },
				run: (workspace: SlidesWorkspace) => workspace.reorder(-1),
			},
			{
				id: 'sessions.artifacts.slides.later', title: localize2('sessions.artifacts.slides.later', 'Move slide later'), icon: Lxicon.arrowRight,
				precondition: ContextKeyExpr.and(editable, CanMoveSlideLater.isEqualTo(true)), menu: { ...menu, order: 3 },
				run: (workspace: SlidesWorkspace) => workspace.reorder(1),
			},
			{
				id: 'sessions.artifacts.slides.present', title: localize2('sessions.artifacts.slides.present', 'Present'), icon: Lxicon.play,
				precondition: ContextKeyExpr.and(editable, HasSlides.isEqualTo(true)), menu: { ...menu, order: 4 },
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
		tools.pages = this.pages;
		this.editor.usePageView(this.pages, () => this.addSlide());
		this.view = this._register(new SlidesView(this.editor, this.pages, contextKeyService));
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
					if (action.id === 'sessions.artifacts.slides.add') return new MenuEntryActionViewItem(action, { ...options, iconOnly: false });
					if (action.id === 'sessions.artifacts.slides.pages') return new CanvasPageActionViewItem(action, this.pages);
				}
				return undefined;
			},
		};
		const empty = this._register(new Button(this.editor.domNode, {
			label: localize('sessions.artifacts.slides.first', 'Create first slide'), icon: Lxicon.add,
			presentation: 'secondary', onClick: () => this.addSlide(),
		}));
		empty.element.classList.add('ash-slides-empty');
		const update = () => {
			this.editor.domNode.classList.toggle('ash-slides-has-page', !!this.pages.selectedId);
			empty.enabled = !this.document.isBusy;
		};
		this._register(this.pages.onDidChangeSelection(update));
		this._register(this.document.onDidChange(update));
		update();
		this.bindPresentationMedia(tools, instantiation.get(IOpenerService));
	}

	private addSlide(): void {
		this.view.run('one');
		this.pages.select(this.addFrame(1280, 720));
		this.editor.focus();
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
	private reorder(offset: number): void {
		const shapes = [...this.document.model.value.shapes];
		const frames = this.pages.frames;
		const index = frames.findIndex(frame => frame.id === this.pages.selectedId);
		const adjacent = frames[index + offset];
		if (!adjacent || index < 0) { return; }
		const source = shapes.indexOf(frames[index]);
		const target = shapes.indexOf(adjacent);
		[shapes[source], shapes[target]] = [shapes[target], shapes[source]];
		this.document.model.applyEdit(shapes);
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
		this._register(this.pages.onDidChangeSelection(() => contextKeys.bufferChangeEvents(update)));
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
	toolsHelp: () => localize('sessions.artifacts.slides.toolsHelp', 'Use the bottom toolbar to insert text, media, tables and shapes. Open Shape tools and use the arrow keys to choose a shape. Enter selects it and Escape closes the menu. The main button reuses the last shape. Choose Text <keybinding:sessions.artifacts.slides.text>, Rectangle <keybinding:sessions.artifacts.slides.rectangle>, Rounded rectangle <keybinding:sessions.artifacts.slides.roundedRectangle>, Ellipse <keybinding:sessions.artifacts.slides.ellipse>, Line <keybinding:sessions.artifacts.slides.line> or Connector <keybinding:sessions.artifacts.slides.connector>, then click or drag on the slide. Escape returns to selection. Ask Ash adds the selected content or current slide text to the chat draft.'),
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
	help: localize('sessions.artifacts.slides.help', 'Add slide creates a 16:9 slide. Use the thumbnails or Pages to switch slides. View switches between one slide and a grid and controls thumbnails, speaker notes, rulers and zoom. Fit the slide <keybinding:sessions.artifacts.slides.fit> centers the page as the window changes. Move slide earlier and Move slide later change presentation order and support Undo. During a presentation use Left and Right to change slides and Escape to return to editing.'),
}, SlidesWorkspace);

registerCanvasDocument('slides', () => getArtifactWorkspaceTitle(ArtifactWorkspaceId.Slides));
