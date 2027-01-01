import { artifactChatButton, ArtifactChatInput, artifactChatInputCommand, artifactSelection } from '../../artifact/browser/artifactChatInput.js';
import { artifactDropdownProvider } from '../../artifact/browser/artifactContextMenu.js';
import { canvasAskContext } from '../../canvasEditor/browser/controller/canvasAskActions.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { type IAction, Separator } from '../../../../base/common/actions.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { MenuItemAction, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import type { CanvasVideos } from '../../canvasEditor/browser/canvasVideos.js';
import { CanvasWorkspace, ArtifactWorkspaceCanEdit } from '../../canvasEditor/browser/canvasWorkspace.js';
import { presentSlideAnimations } from './slideAnimationPlayback.js';
import { flattenCanvasShapes } from '../../canvas/common/model/canvasShapes.js';
import { canvasLinkHref, resolveCanvasPage } from '../../canvas/common/model/canvasInteractions.js';
import { isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { SlidesPresentation } from './slidesPresentation.js';
import { SlideLayoutPicker } from './slideLayouts.js';
import { copyArtifactLocationLink } from '../../artifact/browser/artifactLinkCommands.js';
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

export function slideAskContext(editor: CanvasEditorWidget) {
	const slide = editor.currentPage;
	if (!slide) return {};
	const pages = editor.workingCopy.model.value.shapes.filter(shape => shape.kind === 'frame');
	return {
		title: localize('sessions.artifacts.pageNumber', 'Page {0}', pages.indexOf(slide) + 1),
		objects: [slide], attachment: { kind: 'slideSelection', data: { slideId: slide.id } },
	};
}

export class SlidesWorkspace extends CanvasWorkspace {
	protected override readonly openDocumentMenu = Menus.ArtifactEditorToolbar;
	private slidesView!: SlidesView;
	private chatInput!: ArtifactChatInput;
	get view(): SlidesView { return this.slidesView; }
	get pages(): CanvasFrameNavigator { return this.getOrCreateFrameNavigator(); }
	get tools(): SlidesTools { return this.editor.getContribution(SlidesTools)!; }

	private layoutPicker!: SlideLayoutPicker;

	public async copyLink(slide = this.pages.selectedId): Promise<void> {
		if (!slide) return;
		const identity = { type: 'canvas', id: this.document.model.value.documentId } as const;
		const copied = await this.instantiation.invokeFunction(copyArtifactLocationLink, identity, { slide });
		if (copied && !this.editor.isDisposed) this.editor.clipboard.clear();
	}

	protected override createModeContent(instantiation: IInstantiationService): void {
		const contextKeys = instantiation.get(IContextKeyService);
		const pages = this.pages;
		const tools = this.tools;
		const menus = instantiation.get(IContextMenuService);
		const toolbar = this.mountBottomToolbar(instantiation, {
			moreActionsPlacement: { beforeActionId: artifactChatInputCommand.id },
			responsiveBehavior: { overflowsLast: item => item.id === artifactChatInputCommand.id },
			actionViewItemProvider: (action, options) => {
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.SlidesMedia) {
					return new DropdownMenuActionViewItem(action, action.actions, artifactDropdownProvider(menus), {
						...options, iconOnly: true, indicator: 'visible', compactIndicator: true,
					});
				}
				if (action instanceof MenuItemAction && action.id === artifactChatInputCommand.id) {
					return artifactChatButton(action, options);
				}
				return undefined;
			},
		});
		this.chatInput = this._register(instantiation.createInstance(ArtifactChatInput, {
			toolbar: toolbar.element, owner: this.editor, scope: this.editor.contextKeys, focus: () => this.editor.focus(),
			selection: () => {
				const context = canvasAskContext(this.editor, { context: slideAskContext });
				return context && (context.selection ?? artifactSelection(this.document.name, context.draft));
			},
		}));
		this.slidesView = this._register(new SlidesView(this.editor, pages, contextKeys, instantiation.get(IStorageService), toolbar.root, {
			menus, add: () => this.addSlide(), getActions: id => this.thumbnailActions(id),
			canDrag: () => tools.enabled,
			onDidEnterGrid: () => this.chatInput.hide(),
			drop: async (id, target, side, copy) => {
				if (copy && !await this.document.loadPage(id)) return;
				if (!tools.enabled) return;
				tools.context.finishEditing();
				const placed = tools.context.commands.placeFrame(id, target, side, copy);
				if (!placed) return;
				if (copy) pages.select(placed);
				const position = pages.frames.findIndex(frame => frame.id === placed) + 1;
				status(localize('sessions.artifacts.slides.placed', 'Slide placed at position {0}.', position));
			},
		}, (notes, group) => this.updateNotes(notes, group)));
		const presentation = this._register(new MutableDisposable<SlidesPresentation>());
		this._register(pages.onDidChangePresentation(open => {
			if (open) {
				this.chatInput.hide();
				presentation.value = instantiation.createInstance(SlidesPresentation, pages, this.editor);
			} else presentation.clear();
		}));
		this.editor.usePageView({
			pages, importImage: () => tools.insertMedia('image'), scroll: wheel => this.view.scroll(wheel),
			isEditing: () => tools.enabled && !this.view.isGrid,
			getSelectionArea: () => this.view.selectionArea,
			panMargin: this.view.panMargin, getFitPadding: (width, height) => this.view.getFitPadding(width, height),
			reveal: id => { this.view.setGrid(false); pages.select(id); },
		});

		tools.bindPage(pages, entries => this.view.updateRulers(entries));
		this.layoutPicker = this._register(new SlideLayoutPicker(tools.context, pages, (children, group) => {
			this.view.setGrid(false);
			pages.select(this.addFrame(1280, 720, children, group));
		}));
		this.editorToolbarOptions = createSlidesEditorToolbarOptions(this.view, contextKeys, menus);
		this.bindPresentationMedia(tools.videos, instantiation.get(IOpenerService), instantiation.get(IAccessibilityService));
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

	private thumbnailActions(id: string): IAction[] {
		const { pages, tools } = this;
		const { frames } = pages;
		const index = frames.findIndex(frame => frame.id === id);
		if (index < 0) return [];
		const edit = (name: string, label: string, enabled: boolean, run: () => void): IAction => ({
			id: 'sessions.artifacts.slides.' + name, label, tooltip: '', enabled: enabled && tools.enabled,
			run: async () => {
				if ((name === 'duplicate' || name === 'setCover') && !await this.document.loadPage(id)) return;
				if (!tools.enabled || !pages.frames.some(frame => frame.id === id)) return;
				tools.context.finishEditing();
				run();
			},
		});
		return Separator.join(
			[edit('duplicate', localize('sessions.artifacts.slides.duplicate', 'Duplicate slide'), true, () => {
				const [copy] = tools.context.commands.duplicate(new Set([id]));
				if (copy) pages.select(copy);
			})],
			[edit('setCover', localize('sessions.artifacts.slides.setCover', 'Set as cover'), this.document.model.value.coverFrameId !== id, () => {
				if (!this.document.model.setCoverFrame(id)) return;
				const position = pages.frames.findIndex(frame => frame.id === id);
				status(localize('sessions.artifacts.slides.coverSet', 'Slide {0} is now the cover.', position + 1));
			})],
			[
				edit('earlier', localize('sessions.artifacts.slides.earlier', 'Move slide earlier'), index > 0, () => this.reorder(-1, id)),
				edit('later', localize('sessions.artifacts.slides.later', 'Move slide later'), index < frames.length - 1, () => this.reorder(1, id)),
			],
			[{
				id: 'sessions.artifacts.slides.copyLink', label: localize('sessions.artifacts.slides.copyLink', 'Copy link to slide'),
				tooltip: '', enabled: true, run: () => this.copyLink(id),
			}],
			[edit('delete', localize('sessions.artifacts.slides.delete', 'Delete slide'), frames.length > 1, () => {
				const current = pages.frames;
				const position = current.findIndex(frame => frame.id === id);
				const next = current[position + 1] ?? current[position - 1];
				if (!next) return;
				if (pages.selectedId === id) pages.select(next.id);
				tools.context.commands.removeShapes(new Set([id]));
			})],
		);
	}

	reorder(offset: -1 | 1, id = this.pages.selectedId): void {
		const { frames } = this.pages;
		const index = frames.findIndex(frame => frame.id === id);
		const adjacent = frames[index + offset];
		if (!adjacent || index < 0) return;
		this.tools.context.commands.placeFrame(frames[index].id, adjacent.id, offset < 0 ? 'before' : 'after');
	}

	public present(): void {
		this.pages.present();
	}

	private bindPresentationMedia(videos: CanvasVideos, opener: IOpenerService, accessibility: IAccessibilityService): void {
		const links = this._register(new DisposableStore());
		this._register(this.pages.onDidChangePresentation(visible => { if (!visible) links.clear(); }));
		this._register(this.pages.onDidRenderFrame(({ frame, scene, backwards }) => {
			links.clear();
			if (frame.kind === 'frame') presentSlideAnimations(this.pages, scene, frame.children, backwards, links, accessibility);
			const frames = this.pages.presentationFrames;
			const items = new Map(flattenCanvasShapes([frame]).map(item => [item.id, item]));
			for (const element of scene.querySelectorAll<SVGElement | HTMLElement>('[data-shape-id], [data-canvas-text-link]')) {
				const item = items.get(element.dataset.shapeId!);
				const step = item?.interactions?.find(interaction => interaction.trigger === 'click')?.actions[0];
				const href = element.dataset.canvasTextLink ?? (step && canvasLinkHref(step));
				let run: () => void;
				if (href) {
					const page = resolveCanvasPage(frames, frame.id, href);
					const label = page ? localize('sessions.artifacts.slides.number', 'Slide {0}', frames.indexOf(page) + 1) : href;
					if (isArtifactWebLink(href)) {
						run = () => { void opener.open(href, { openExternal: true, allowCommands: false, fromUserGesture: true }); };
					} else if (page) {
						run = () => { this.pages.select(page.id); this.pages.focus(); };
					} else {
						// An unavailable jump must not turn into a click that advances the presentation.
						links.add(addDisposableListener(element, 'click', event => stopEvent(event)));
						continue;
					}
					element.setAttribute('role', 'link');
					if (element.dataset.canvasTextLink) element.setAttribute('title', label);
					else element.setAttribute('aria-label', label);
				} else if (item?.kind === 'image') {
					const asset = this.document.model.value.assets.find(asset => asset.id === item.assetId);
					if (!asset?.versions.some(version => version.id === item.assetVersionId && version.video)) continue;
					element.setAttribute('role', 'button');
					element.setAttribute('aria-label', localize('sessions.artifacts.whiteboard.play', 'Play {0}', asset.name));
					run = () => videos.play(item.assetVersionId, this.pages.presentation.domNode);
				} else { continue; }
				element.setAttribute('tabindex', '0');
				links.add(addDisposableListener(element, 'click', event => { stopEvent(event); run(); }));
				links.add(addDisposableListener(element, 'keydown', event => {
					if (event.key === 'Enter' || event.key === ' ') { stopEvent(event); run(); }
				}));
			}
		}));
	}

	public override setVisible(visible: boolean): void {
		if (!visible) this.chatInput?.hide();
		super.setVisible(visible);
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
