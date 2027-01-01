import { Lazy } from '../../../../../base/common/lazy.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import type { Constructor } from '../../../../../platform/instantiation/common/descriptors.js';
import { canvasPathNodeCount, canvasParentDelta, getCanvasImage, mapCanvasShapes, describeCanvasShape, getCanvasShapeEntries } from '../../../canvas/common/model/canvasShapes.js';
import type { ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { describeCanvasEffect, canvasEffects } from '../../../canvas/common/model/canvasEffects.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { CanvasComments } from '../canvasComments.js';
import '../../../../../base/browser/ui/edgeFade.css';
import { registerCanvasEditorTarget } from '../canvasEditorService.js';
import { getCanvasGradientStop, getCanvasPaint, moveCanvasGradientStop, withCanvasPaint } from '../../../canvas/common/model/canvasPaint.js';
import { canvasNetworkRegions } from '../../../canvas/common/model/canvasVectorNetwork.js';
import { canvasPathEditingContours, moveCanvasPathNode } from '../../../canvas/common/model/canvasVector.js';
import type { AssetVersion } from '../../../../../platform/assets/common/assetService.js';
import './canvasEditorWidget.css';
import '../../../artifact/browser/artifactSurface.css';
import { addDisposableListener, h, isElement, svg, type IDimension } from '../../../../../base/browser/dom.js';
import type { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { PixelRatio } from '../../../../../base/browser/pixelRatio.js';
import { observeElementSize, observeResize } from '../../../../../base/browser/observer.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { localize, onDidChangeLanguage } from '../../../../../nls.js';
import { FloatingToolbar } from '../../../../../platform/actions/browser/floatingToolbar.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { CanvasEditorMode, CanvasTool } from '../../common/canvasEditorModes.js';
import type { CanvasShape } from '../../../canvas/common/model/canvasDocument.js';
import { hitTestCanvasShapes, WasmCanvasScene } from '../../../canvas/common/engine/wasmCanvasScene.js';
import { canvasBounds, rotateCanvasDelta, type CanvasBounds, type CanvasPoint, CanvasViewport } from '../../../canvas/common/canvasGeometry.js';
import { DocumentCommands } from '../../../canvas/common/commands/documentCommands.js';
import type { CanvasShapeCreation, CanvasShapeDefinition } from '../canvasShapeDefinitions.js';
import { getCanvasDocumentOptions } from '../canvasDocumentOptions.js';
import { CanvasSelection } from '../../common/canvasSelection.js';
import type { CanvasImageCopy } from '../canvasMediaImports.js';
import type { CanvasWorkingCopy } from '../workingCopy/canvasWorkingCopy.js';
import type { CanvasFrameNavigator } from '../canvasFrameNavigator.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { CanvasMediaPreview, type CanvasImageSource } from '../../../canvas/browser/rendering/canvasMedia.js';
import { CanvasEditorInputController } from '../controller/canvasEditorInputController.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import type { CanvasTextShape } from '../../../canvas/common/model/canvasText.js';
import { CanvasClipboard } from './canvasClipboard.js';
import { canvasAIEnabled, CanvasObjectContext } from './canvasObjectContext.js';
import { artifactDropdownProvider } from '../../../artifact/browser/artifactContextMenu.js';
import { resolveCanvasConnectors } from '../../../canvas/common/model/canvasConnectors.js';
import { CanvasEditorActions, getCanvasMode } from '../canvasEditorActions.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { CanvasEditorView } from './canvasEditorView.js';
import { getCanvasVectorContours, isCanvasVectorGeometryReady } from '../../../canvas/browser/rendering/canvasVectorGeometry.js';
import { CanvasTextEditor } from './canvasTextEditor.js';
import { CanvasPropertiesWidget } from '../properties/canvasPropertiesWidget.js';
import { getCanvasEditorContributions, type CanvasSelectionArea, type ICanvasEditor, type ICanvasEditorContribution, type IFixedSceneEditor } from '../canvasEditorBrowser.js';

type CanvasInsert = { readonly kind: 'text'; readonly text: string; } | (CanvasImageCopy & { readonly kind: 'image'; });

interface PageView {
	isEditing(): boolean;
	getSelectionArea(): CanvasSelectionArea | undefined;
	readonly pages: CanvasFrameNavigator;
	readonly panMargin: number;
	getFitPadding(width: number, height: number): CanvasPoint;
	reveal(id: string): void;
	importImage(): Promise<void>;
	scroll(wheel: IMouseWheelEvent): void;
}

interface PageArea extends CanvasBounds {
	readonly padding: CanvasPoint;
}

/** A single view of a shared canvas document with its own camera, selection and tools. */
export class CanvasEditorWidget extends Disposable implements ICanvasEditor {
	public readonly domNode: HTMLElement;
	public readonly commands: DocumentCommands;
	public readonly selection: CanvasSelection;
	private readonly viewChange = this._register(new Emitter<void>());
	public readonly onDidChangeView = this.viewChange.event;
	private readonly layoutChange = this._register(new Emitter<IDimension>());
	public readonly onDidLayout = this.layoutChange.event;
	private readonly mediaPreview = this._register(new CanvasMediaPreview(version => this.workingCopy.readMedia(version)));
	public get imageSources(): ReadonlyMap<string, CanvasImageSource> { return this.mediaPreview.sources.get(this.workingCopy.model.value); }
	private readonly camera = this._register(new CanvasViewport());
	public readonly canvasDomNode: HTMLElement;
	public readonly overlayDomNode: SVGGElement;
	private readonly editingStage: HTMLElement;
	private readonly fixedScene?: IFixedSceneEditor;
	private readonly editingView: Lazy<{ view: CanvasEditorView; toolbar: FloatingToolbar; }>;
	private mountedView: HTMLElement;
	private canvasSize?: IDimension;
	public readonly properties: CanvasPropertiesWidget;
	private readonly messageDomNode: HTMLElement;
	public readonly objectContext: CanvasObjectContext;
	public readonly clipboard: CanvasClipboard;
	private vectorSelectionStatus: string | undefined;
	public get toolbar(): FloatingToolbar { return this.editingView.value.toolbar; }
	readonly comments: CanvasComments;
	readonly shapes: readonly CanvasShapeDefinition[];
	private readonly editorActions: CanvasEditorActions;
	readonly text: CanvasTextEditor;
	private readonly contributions: ICanvasEditorContribution[] = [];
	private readonly tools?: ICanvasEditorContribution;
	private visible = true;
	private presentationActive = false;
	private readonly retryWriter: RunOnceScheduler;
	public readonly contextKeys: IContextKeyService;
	private tool = CanvasTool.Select;
	private mode = CanvasEditorMode.Design;
	private readonly input: CanvasEditorInputController;
	private readonly scene = this._register(new WasmCanvasScene());
	private dimension: IDimension = { width: 0, height: 0 };
	private pageView?: PageView & { size?: PageArea; zoom?: number; dx: number; dy: number; };

	constructor(
		ownerDocument: Document,
		public readonly workingCopy: CanvasWorkingCopy,
		@IContextKeyService contextKeys: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.shapes = getCanvasDocumentOptions(workingCopy.kind)?.shapes ?? [];
		this.selection = this._register(new CanvasSelection(workingCopy.model));
		this.commands = new DocumentCommands(workingCopy.model, () => this.presentedFrame?.id ?? this.currentPage?.id);
		this.domNode = h(ownerDocument, 'section', { className: 'ash-sessions-design-view', attributes: { role: 'region', 'aria-label': localize('sessions.design.canvas', 'Design canvas'), tabindex: '0' } });
		const scopedContext = this.contextKeys = this._register(contextKeys.createScoped(this.domNode));
		const config = instantiationService.get(IConfigurationService);
		const aiEnabled = canvasAIEnabled.bindTo(scopedContext);
		const updateAI = () => aiEnabled.set(!config.getValue<boolean>(ChatAIDisabledSettingId));
		updateAI();
		this._register(config.onDidChangeConfiguration(event => { if (event.affectsConfiguration(ChatAIDisabledSettingId)) updateAI(); }));
		this._register(registerCanvasEditorTarget(this.domNode, this));
		// Contributions bind to stable targets even when a finite player opens before the board.
		this.canvasDomNode = h(ownerDocument, 'div', { className: 'ash-canvas-viewport' });
		this._register(toDisposable(() => this.canvasDomNode.remove()));
		this.overlayDomNode = svg(ownerDocument, 'g');
		const stage = h(ownerDocument, 'div', { className: 'ash-sessions-design-stage ash-artifact-surface ash-fade-vertical' });
		this.editingStage = this.mountedView = stage;
		this.text = this._register(instantiationService.createInstance(CanvasTextEditor, this));
		this._register(toDisposable(() => { this.contributions.length = 0; }));
		try {
			for (const [ctor, descriptor] of getCanvasEditorContributions()) {
				if (descriptor.kind && descriptor.kind !== workingCopy.kind) continue;
				if (descriptor.mode && workingCopy.isPageBased) continue;
				const feature = this._register(instantiationService.createInstance(ctor, this));
				this.contributions.push(feature);
				this.fixedScene ??= feature.fixedScene;
				if (feature.createText || feature.toolMenu) this.tools ??= feature;
			}
			this.properties = this._register(instantiationService.createInstance(CanvasPropertiesWidget, this));
		} catch (error) {
			this.dispose();
			throw error;
		}
		const contextMenuProvider = artifactDropdownProvider(instantiationService.get(IContextMenuService), { getCheckedActionsRepresentation: () => 'radio' });
		this.editorActions = new CanvasEditorActions(scopedContext, this.shapes, this.tools?.toolMenu);
		if (this.fixedScene) {
			this.domNode.setAttribute('aria-label', this.fixedScene.sceneLabel);
			stage.classList.remove('ash-fade-vertical');
			stage.classList.add('ash-fixed-scene');
		}
		stage.append(this.canvasDomNode);
		for (const feature of this.contributions) {
			if (feature.layer) stage.append(feature.layer);
			if (feature.onDidChangeScene) this._register(feature.onDidChangeScene(() => this.renderShapes()));
		}
		this.editingView = new Lazy(() => {
			const view = this._register(instantiationService.createInstance(CanvasEditorView, this.canvasDomNode, this.overlayDomNode, this.scene, () => this.renderShapes()));
			view.setTool(this.tool);
			view.applyTransform(this.camera);
			const toolbar = this._register(instantiationService.createInstance(FloatingToolbar, stage, {
				menuId: this.fixedScene?.sceneToolbarMenu ?? Menus.ArtifactFloatingToolbar, contextKeyService: scopedContext,
				position: 'bottom-center',
				...this.editorActions.toolbarOptions(contextMenuProvider, instantiationService.get(IContextViewService), () => this.focus()),
				actionContext: this,
				ariaLabel: this.fixedScene?.sceneLabel ?? localize('sessions.artifacts.canvasTools', 'Canvas tools'),
				contextMenuProvider,
			}));
			return { view, toolbar };
		});
		this.comments = this._register(new CanvasComments(this, () => this.pageView?.pages, instantiationService));
		this.objectContext = this._register(new CanvasObjectContext(this, instantiationService));
		this.clipboard = new CanvasClipboard(this, instantiationService);
		for (const feature of this.contributions) {
			if (feature.overlay) stage.append(feature.overlay);
		}

		this.messageDomNode = h(ownerDocument, 'div', { className: 'ash-sessions-design-message', attributes: { role: 'status', 'aria-live': 'polite' } });
		this.domNode.append(stage, this.messageDomNode);
		scopedContext.createKey('sessionsDesignCanvasFocused', true);
		scopedContext.createKey('sessionsCanvasPageBased', workingCopy.isPageBased);
		const active = scopedContext.createKey<boolean>('sessionsDesignCanvasActive', false);
		const textEditing = scopedContext.createKey<boolean>('sessionsDesignTextEditing', false);
		const presenting = scopedContext.createKey<boolean>('sessionsCanvasPresentationFocused', false);
		this._register(addDisposableListener(this.domNode, 'focusin', event => {
			const target = event.target as Element;
			textEditing.set(!!target.closest('[contenteditable][data-artifact-canvas-text]'));
			presenting.set(!!this.presentedFrame && !target.closest('input, textarea, select, [contenteditable]'));
		}));
		this._register(addDisposableListener(this.domNode, 'focusout', () => { textEditing.set(false); presenting.set(false); }));
		this._register(addDisposableListener(this.domNode, 'focus', () => { active.set(true); this.editingView.rawValue?.view.setFocused(this.domNode.matches(':focus-visible')); }));
		this._register(addDisposableListener(this.domNode, 'blur', () => { active.set(false); this.editingView.rawValue?.view.setFocused(false); }));
		this._register(this.workingCopy.model.onDidChange(kind => {
			if (kind !== 'hydrate') this.input.cancelGesture();
			if (kind === 'replace') { this.clipboard.reset(); this.text.finish(false); this.select([]); }
			else if (this.selection.retain()) { this.announceSelection(); }
			this.render();
		}));
		// A focused reader can outlive the writer without receiving another focus event.
		let retryDelay = 250;
		const canRetry = () => !this.isDisposed && this.visible && workingCopy.isReadOnly && !workingCopy.isDirty && !workingCopy.isFileBusy;
		this.retryWriter = this._register(new RunOnceScheduler(async () => {
			if (!canRetry() || !ownerDocument.hasFocus()) return;
			await workingCopy.retryWriteAccess();
			if (canRetry()) {
				retryDelay = Math.min(5000, retryDelay * 2);
				this.retryWriter.schedule(retryDelay);
			}
		}, retryDelay));
		const updateRestoring = () => {
			if (canRetry()) {
				if (!this.retryWriter.isScheduled()) this.retryWriter.schedule(retryDelay);
			} else {
				this.retryWriter.cancel();
				retryDelay = 250;
			}
			this.updateInteraction();
			this.domNode.setAttribute('aria-busy', String(workingCopy.isRestoring));
		};
		updateRestoring();
		if (ownerDocument.defaultView) this._register(addDisposableListener(ownerDocument.defaultView, 'focus', () => {
			if (canRetry()) this.retryWriter.schedule(0);
			else if (this.visible && workingCopy.isReadOnly) void workingCopy.retryWriteAccess();
		}));
		this._register(workingCopy.onDidChange(event => {
			updateRestoring();
			if (workingCopy.isBusy) { this.input.cancelGesture(); }
			if (event.message !== undefined) {
				if (workingCopy.needsSaveRetry) { this.notifications.error(event.message); }
				else { this.messageDomNode.textContent = event.message; }
			}
			// Saving a snapshot must not overwrite an in-progress property edit before blur.
			if (event.autoSave) {
				this.domNode.classList.toggle('dirty', this.workingCopy.isDirty);
			} else {
				this.render();
			}
		}));
		this.input = this._register(new CanvasEditorInputController(this, this.camera));
		this.canvasDomNode.dataset.canvasEngine = 'rust';
		this._register(observeElementSize(this.canvasDomNode, size => {
			this.canvasSize = size;
			if (size.width && size.height) this.renderShapes();
		}));
		if (ownerDocument.defaultView?.Path2D) this._register(PixelRatio.getInstance(ownerDocument.defaultView).onDidChange(() => this.renderShapes()));
		if (this.fixedScene) this.setMode(this.fixedScene.playbackMode);
		else this.renderShapes();

		this._register(onDidChangeLanguage(() => {
			if (this.fixedScene) this.domNode.setAttribute('aria-label', this.fixedScene.sceneLabel);
			this.editingView.rawValue?.toolbar.actions.setAriaLabel(this.fixedScene?.sceneLabel ?? localize('sessions.artifacts.canvasTools', 'Canvas tools'));
			this.render();
		}));
		this._register(addDisposableListener(this.domNode, 'keydown', event => this.handleKeyDown(event)));
	}

	public get ownerDocument(): Document { return this.domNode.ownerDocument; }
	public previewLayers() { return this.editingView.value.view.previewLayers(); }
	public get viewport(): Readonly<Pick<CanvasViewport, 'panX' | 'panY' | 'scale'>> { return this.camera; }

	public getSelectionArea(): CanvasSelectionArea | undefined {
		if (!this.visible || this.isDisposed || this.presentedFrame) return undefined;
		if (this.pageView) return this.pageView.isEditing() ? this.pageView.getSelectionArea() : undefined;
		return { left: 0, top: 0, right: this.canvasDomNode.clientWidth, bottom: this.toolbar.element.offsetTop || this.canvasDomNode.clientHeight };
	}

	public finishEditing(): void {
		this.text.finish();
		this.input.cancelGesture();
	}

	public showTextMenu(anchor: HTMLElement | MouseEvent): void { this.objectContext.showText(anchor); }

	public initialize(): void {
		if (this.presentedFrame) return;
		this.render();
		this.applyTransform();
	}

	public focus(): void {
		for (const feature of this.contributions) {
			if (feature.focus?.()) return;
		}
		this.domNode.focus();
	}

	public getContribution<T extends ICanvasEditorContribution>(ctor: Constructor<T>): T | undefined {
		return this.contributions.find((feature): feature is T => feature instanceof ctor);
	}

	public layout(dimension: IDimension): void {
		this.dimension = dimension;
		this.layoutChange.fire(dimension);
	}
	public focusProperties(): void { this.properties.focus(); }
	private get activeContribution() {
		const ctor = getCanvasMode(this.mode)?.contribution;
		return ctor ? this.getContribution(ctor) : undefined;
	}
	public get presentedFrame() { return this.activeContribution?.presentedFrame; }
	public get interaction() { return this.pageView && !this.pageView.pages.selectedFrame ? 'none' : getCanvasMode(this.mode)?.interaction ?? 'edit'; }

	/** Page workspaces share the editor and history, but own the visible frame and camera. */
	public usePageView(options: PageView): void {
		const view = this.pageView = { ...options, dx: 0, dy: 0 };
		this.camera.zoomLimits = { min: 0.1, max: 4 };
		const changePage = () => {
			view.dx = view.dy = 0;
			this.text.finish();
			this.input.cancelGesture();
			this.selection.set([]);
			this.render();
		};
		this._register(view.pages.onDidChangeSelection(changePage));
		// Only the fit area participates in layout. The viewport paints and receives input behind floating controls.
		const viewport = this.canvasDomNode;
		const fitArea = h(viewport.ownerDocument, 'div', { className: 'ash-canvas-page-fit' });
		viewport.before(fitArea);
		this._register(toDisposable(() => fitArea.remove()));
		const measure = () => {
			// Centered layouts can move the fit area without resizing it.
			const { left, top, width, height } = fitArea.getBoundingClientRect();
			if (!width || !height) { return; }
			const origin = viewport.getBoundingClientRect();
			this.layoutPage({ x: left - origin.left, y: top - origin.top, width, height });
		};
		// A detached editor and its original window have different resize observers.
		const observer = this._register(new MutableDisposable());
		let owner: Document | undefined;
		const observeFit = () => {
			if (owner === viewport.ownerDocument) return;
			owner = viewport.ownerDocument;
			observer.value = observeResize([fitArea, viewport.parentElement!], measure);
		};
		this._register(this.onDidLayout(observeFit));
		observeFit();
		changePage();
	}

	/** Reuse the last measured bounds when page controls change only the fit padding. */
	public layoutPage(area: CanvasBounds | undefined = this.pageView?.size): void {
		const view = this.pageView;
		if (!view || !area) return;
		const padding = view.getFitPadding(area.width, area.height);
		const previous = view.size;
		const frame = view.pages.selectedFrame;
		if (previous && frame && view.zoom !== undefined) {
			const oldFit = CanvasViewport.fitScale(frame, previous.width, previous.height, previous.padding);
			const fit = CanvasViewport.fitScale(frame, area.width, area.height, padding);
			// Below fit, keep the relative magnification. Above fit, keep the absolute zoom until the page fits.
			const zoom = this.camera.clampZoom(view.zoom < oldFit ? view.zoom * fit / oldFit : Math.max(view.zoom, fit));
			// Center axes that fit. For overflow, preserve local scroll and zoom around the new center.
			const ratio = zoom / view.zoom;
			view.dx = frame.width * zoom <= area.width ? 0 : (view.dx + (previous.width - area.width) / 2) * ratio;
			view.dy = frame.height * zoom <= area.height ? 0 : (view.dy + (previous.height - area.height) / 2) * ratio;
			view.zoom = zoom;
		}
		view.size = { ...area, padding };
		this.renderShapes();
	}

	public setPageZoom(zoom: number | undefined): void {
		if (!this.pageView) { return; }
		this.pageView.zoom = zoom === undefined ? undefined : this.camera.clampZoom(zoom);
		this.pageView.dx = this.pageView.dy = 0;
		this.renderShapes();
	}

	public panPageBy(dx: number, dy: number): void {
		const view = this.pageView;
		if (view?.zoom === undefined || (!dx && !dy)) return;
		view.dx += dx;
		view.dy += dy;
		this.renderShapes();
	}

	public get pageTransform() {
		const { scale, panX, panY } = this.camera;
		const frame = this.pageView?.pages.selectedFrame;
		return { scale, x: panX + (frame?.x ?? 0) * scale, y: panY + (frame?.y ?? 0) * scale, area: this.pageView?.size };
	}

	public handlePageWheel(wheel: IMouseWheelEvent, zoom: boolean): boolean {
		if (this.fixedScene) return true;
		const view = this.pageView;
		if (!view) return false;
		if (!view.pages.selectedId) return true;
		if (zoom || view.zoom !== undefined) return !view.size;
		if (!this.text.editingId && !this.workingCopy.isBusy) view.scroll(wheel);
		return true;
	}

	public editText(id: string): void {
		if (this.tool === CanvasTool.Text && this.tools?.createText) this.setTool(CanvasTool.Select);
		this.text.edit(id);
	}

	public applyInputTransform(): void {
		if (this.fixedScene) { this.renderShapes(); return; }
		const view = this.pageView;
		const frame = view?.pages.selectedFrame;
		if (!frame || !view?.size) { this.applyTransform(); return; }
		// Page layout stores offsets from the centered slide, even for frames away from the world origin.
		const { scale, panX, panY } = this.camera;
		view.zoom = scale;
		view.dx = panX + (frame.x + frame.width / 2) * scale - view.size.x - view.size.width / 2;
		view.dy = panY + (frame.y + frame.height / 2) * scale - view.size.y - view.size.height / 2;
		this.renderShapes();
	}

	private readonly pageRoots = new WeakCachedFunction((frame: Extract<CanvasShape, { kind: 'frame'; }>): readonly CanvasShape[] => [{ ...frame, clip: false }]);

	private get visibleShapes(): readonly CanvasShape[] {
		if (this.fixedScene) return this.fixedScene.sceneRoots;
		if (!this.pageView) { return this.workingCopy.model.value.shapes; }
		const frame = this.pageView.pages.selectedFrame;
		// Show and hit-test off-page objects while editing. Thumbnails and playback use the original clip.
		return frame ? this.pageRoots.get(frame) : [];
	}

	public get editableShapes(): readonly CanvasShape[] {
		if (this.fixedScene) return this.fixedScene.currentFrame?.children ?? [];
		if (!this.pageView) { return this.workingCopy.model.value.shapes; }
		return this.pageView.pages.selectedFrame?.children ?? [];
	}

	private fitPage(): void {
		if (this.fixedScene) {
			const frame = this.fixedScene.currentFrame;
			if (this.canvasSize?.width && this.canvasSize.height && frame) {
				this.camera.fitBounds(frame, this.canvasSize.width, this.canvasSize.height, { x: 12, y: 12 }, { min: 0, max: Infinity });
				this.editingView.value.view.applyTransform(this.camera);
			}
			return;
		}
		const view = this.pageView;
		const frame = view?.pages.selectedFrame;
		if (!frame || !view?.size) { return; }
		const { width, height, padding } = view.size;
		this.camera.fitBounds(frame, width, height, padding, { min: view.zoom ?? 0, max: view.zoom ?? Infinity });
		this.camera.panBy(view.size.x, view.size.y);
		if (view.zoom) {
			const limitX = Math.max(0, (frame.width * view.zoom - width) / 2 + view.panMargin);
			const limitY = Math.max(0, (frame.height * view.zoom - height) / 2 + view.panMargin);
			view.dx = Math.min(limitX, Math.max(-limitX, view.dx));
			view.dy = Math.min(limitY, Math.max(-limitY, view.dy));
			this.camera.panBy(view.dx, view.dy);
		}
		this.editingView.rawValue?.view.applyTransform(this.camera);
	}
	public get currentMode(): CanvasEditorMode { return this.mode; }
	public get currentTool(): CanvasTool { return this.tool; }
	public get isPlacementTool(): boolean {
		return this.tool === CanvasTool.Shape || (this.tool === CanvasTool.Text && !!this.tools?.createText);
	}
	public get modeProperties() { return this.activeContribution?.modeProperties; }
	public get hasProperties(): boolean { return this.interaction === 'edit'; }

	public get propertySections(): HTMLElement[] {
		return this.contributions.flatMap(feature => feature.propertySection ?? []);
	}
	public get sectionHelp(): string[] {
		return this.contributions.flatMap(feature => feature.sectionHelp ?? []);
	}
	public selectShape(id: string): void {
		this.selectShapes([id]);
	}
	public selectShapes(ids: readonly string[]): void {
		if (this.workingCopy.isBusy) return;
		this.input.cancelGesture();
		this.select(ids);
		this.render();
	}
	/** Pan just far enough to keep a new object and its controls within reach. */
	public ensureVisible(bounds: CanvasBounds): void {
		if (!this.isInfiniteCanvas) { return; }
		const { clientWidth, clientHeight } = this.canvasDomNode;
		if (!clientWidth || !clientHeight) { return; }
		const { scale, panX, panY } = this.camera;
		const shift = (start: number, size: number, end: number) => size > end - 32
			? (end + 32 - size) / 2 - start : Math.max(32 - start, Math.min(0, end - start - size));
		const dx = shift(bounds.x * scale + panX, bounds.width * scale, clientWidth - 32);
		const dy = shift(bounds.y * scale + panY, bounds.height * scale, clientHeight - this.toolbar.element.offsetHeight - 48);
		if (dx || dy) { this.camera.panBy(dx, dy); this.applyTransform(); }
	}

	public fitContent(): void {
		if (this.workingCopy.hasPendingTiles) {
			void this.workingCopy.loadBoard().then(() => { if (!this.isDisposed) this.fitContent(); }, error => this.notifications.error(error));
			return;
		}
		if (!this.isInfiniteCanvas) { return; }
		const bounds = canvasBounds(this.workingCopy.model.value.shapes.filter(shape => shape.visible !== false));
		this.camera.fitBounds(bounds, this.dimension.width, this.canvasDomNode.clientHeight - this.toolbar.element.offsetHeight, { x: 40, y: 48 });
		this.applyTransform();
	}

	public revealShape(id: string): void {
		if (!this.isInfiniteCanvas) { return; }
		const entry = this.workingCopy.model.getShapeEntry(id);
		if (!entry && this.workingCopy.hasPendingTiles) {
			void this.workingCopy.loadBoard().then(() => { if (!this.isDisposed) this.revealShape(id); }, error => this.notifications.error(error));
			return;
		}
		if (!entry) { return; }
		this.selectShapes([id]);
		const inset = this.activeContribution?.layer?.offsetTop;
		const height = inset && inset > 0 ? inset : this.toolbar.element.offsetTop || this.canvasDomNode.clientHeight;
		this.camera.fitBounds(entry.world, this.dimension.width, height, { x: 24, y: 50 });
		this.applyTransform();
	}
	/** The properties pane can live outside the presenting editor group. */
	public setPresentationActive(active: boolean): void {
		this.presentationActive = active;
		this.updateInteraction();
		this.renderShapes();
	}

	private updateInteraction(): void {
		this.domNode.inert = this.presentationActive || this.workingCopy.isRestoring || this.workingCopy.isReadOnly;
	}

	public setVisible(visible: boolean): void {
		if (!visible) { this.text.finish(); }
		const changed = this.visible !== visible;
		this.visible = visible;
		if (visible && changed && this.workingCopy.isReadOnly) this.retryWriter.schedule(0);
		for (const feature of this.contributions) feature.setVisible?.(visible);
		// Page tools start hidden and become editable on the first visibility notification.
		this.activeContribution?.setActive?.(visible);
		if (visible && (changed || this.pageView)) this.renderShapes();
		if (!visible) {
			this.editingView.rawValue?.toolbar.actions.hideDropdown();
			this.comments.update([], false);
			this.input.cancelGesture();
			this.properties.cancel();
			this.objectContext.reset();
		}
	}

	public addOverlay(element: Element): void {
		this.canvasDomNode.after(element);
	}

	public canRun(precondition: ContextKeyExpression | undefined): boolean {
		return this.visible && !this.presentationActive && !this.isDisposed && this.contextKeys.contextMatchesRules(precondition);
	}

	public getAccessibleContent(): string {
		const status = this.workingCopy.automaticallySaves ? this.workingCopy.saveStatus + '\n' : '';
		const content = this.activeContribution?.getAccessibleContent?.();
		if (content !== undefined) return status + content;
		const extra = this.contributions.map(feature => feature.getAccessibleContent?.()).filter(Boolean);
		return status + [this.describeDocument(), this.text.getAccessibleContent(), ...extra].join('\n');
	}
	public undo(): void { if (this.workingCopy.isBusy) { return; } this.input.cancelGesture(); this.workingCopy.model.undo(); }
	public redo(): void { if (this.workingCopy.isBusy) { return; } this.input.cancelGesture(); this.workingCopy.model.redo(); }
	public selectAll(): void {
		if (this.workingCopy.hasPendingTiles) {
			void this.workingCopy.loadBoard().then(() => { if (!this.isDisposed) this.selectAll(); }, error => this.notifications.error(error));
			return;
		}
		if (this.text.editingId) { this.text.selectAll(); return; }
		if (this.selection.editingVector && this.selectedShape?.kind === 'path') { this.selection.selectAllNodes(canvasPathEditingContours(this.selectedShape)[this.selection.contourIndex].nodes.length); this.render(); return; }
		if (this.workingCopy.isBusy) { return; }
		this.input.cancelGesture();
		this.select(this.editableShapes.map(shape => shape.id));
		this.render();
		this.focus();
	}

	private get selectedShape(): CanvasShape | undefined { return this.selection.singleShape; }
	public get selectedShapes(): readonly CanvasShape[] { return this.selection.shapes; }

	public revealPage(id: string): void {
		if (this.pageView?.pages.frames.some(frame => frame.id === id)) this.pageView.reveal(id);
	}

	private select(ids: readonly string[]): void {
		this.selection.set(ids);
		this.announceSelection();
	}

	public announceSelection(): void {
		this.messageDomNode.textContent = localize('sessions.design.selectionCount', '{0} objects selected.', this.selection.ids.size);
	}

	public get isInfiniteCanvas(): boolean { return !this.fixedScene && !this.workingCopy.isPageBased; }
	public get currentPage() { return this.pageView?.pages.selectedFrame ?? this.fixedScene?.currentFrame; }

	public get isCanvasEditing(): boolean {
		return this.visible && !this.isDisposed && !this.presentedFrame && this.interaction === 'edit' && (!this.pageView || this.pageView.isEditing());
	}

	public prepareText(draft: CanvasTextShape): CanvasTextShape {
		return this.tools?.createText?.(draft) ?? draft;
	}

	/** Drop asynchronous results if their document, page or selection is no longer current. */
	public captureSelection(): () => boolean {
		const version = this.workingCopy.model.version;
		const page = this.currentPage?.id;
		const selected = this.selection.capture();
		const range = this.text.range;
		return () => this.isCanvasEditing && !this.workingCopy.isBusy && version === this.workingCopy.model.version &&
			range?.start === this.text.range?.start && range?.end === this.text.range?.end &&
			page === this.currentPage?.id && selected();
	}

	public get preferredShape(): CanvasShapeDefinition | undefined { return this.editorActions.preferredShape; }

	/** Arm placement without changing the document. */
	public startShape(id: string): void {
		if (!this.isCanvasEditing || this.workingCopy.isBusy || !this.shapes.some(shape => shape.id === id)) return;
		this.editorActions.chooseShape(id);
		this.setTool(CanvasTool.Shape);
	}

	public createShape(definition: CanvasShapeDefinition, bounds: CanvasBounds, drag?: CanvasShapeCreation['drag']): CanvasShape {
		return definition.create({
			bounds, drag, pageBased: this.workingCopy.isPageBased, model: this.workingCopy.model,
			hitTest: point => this.scene.hitWorld(point),
		});
	}

	/** Direct insertion uses the same defaults as a click without changing the preferred shape. */
	public addShape(id: string): void {
		const definition = this.shapes.find(shape => shape.id === id);
		if (!definition || !this.isCanvasEditing || this.workingCopy.isBusy || this.workingCopy.isPageBased) return;
		this.setTool(CanvasTool.Select);
		const shape = this.createShape(definition, { ...this.viewportCenter(), width: 1, height: 1 });
		this.commands.insertShape(shape);
		this.select([shape.id]);
		this.render();
		this.focus();
	}

	public setTool(tool: CanvasTool): void {
		if (tool === CanvasTool.Shape && !this.preferredShape) return;
		this.comments.view.setReviewing(false);
		if (!this.isInfiniteCanvas && tool === CanvasTool.Hand) return;
		if (this.workingCopy.isPageBased && tool === CanvasTool.Pen) { return; }
		if (this.workingCopy.isBusy || this.interaction === 'none') { return; }
		this.text.finish();
		this.input.cancelGesture();
		this.tool = tool; this.selection.editingGradient = false; this.selection.editingBlur = false; this.selection.paintingVector = false; this.selection.editingWidth = false;
		this.editingView.rawValue?.view.setTool(tool);
		this.render();
		if (this.isPlacementTool) this.focus();
	}

	public setMode(mode: CanvasEditorMode): void {
		const action = getCanvasMode(mode);
		if (mode === CanvasEditorMode.Scene) {
			if (!this.fixedScene?.currentFrame) return;
		} else {
			if (this.fixedScene && mode !== this.fixedScene.playbackMode) return;
			if (!action || (action.contribution && !this.getContribution(action.contribution))) return;
		}
		if (action?.requiresFullBoard && this.workingCopy.hasPendingTiles) {
			void this.workingCopy.loadBoard().then(() => { if (!this.isDisposed) this.setMode(mode); }, error => this.notifications.error(error));
			return;
		}
		this.comments.view.setReviewing(false);
		if (this.workingCopy.isPageBased && mode !== CanvasEditorMode.Design) return;
		this.input.cancelGesture();
		const previous = this.activeContribution;
		if (previous) this.domNode.classList.remove(this.mode + '-mode');
		this.mode = mode;
		if (this.activeContribution) this.domNode.classList.add(mode + '-mode');
		this.selection.editingGradient = false;
		this.selection.editingBlur = false;
		this.selection.editingWidth = false;
		if (previous !== this.activeContribution) previous?.setActive?.(false);
		this.activeContribution?.setActive?.(this.visible);
		this.tool = mode === CanvasEditorMode.Draw ? CanvasTool.Pen : CanvasTool.Select;
		this.editingView.rawValue?.view.setTool(this.tool);
		this.render();
	}

	public addFrame(): void {
		if (!this.isInfiniteCanvas) return;
		if (this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.input.cancelGesture();
		this.select([this.commands.addFrame(this.viewportCenter())]);
		this.render();
		this.focus();
	}

	public viewportCenter(): CanvasPoint {
		const frame = this.currentPage;
		if (frame) { return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }; }
		return this.camera.toWorld({ x: this.dimension.width / 2, y: this.canvasDomNode.clientHeight / 2 });
	}

	public toViewportPoint(point: { clientX: number; clientY: number; }): CanvasPoint {
		const rect = this.canvasDomNode.getBoundingClientRect();
		return { x: point.clientX - rect.left, y: point.clientY - rect.top };
	}

	public toDesignPoint(point: { clientX: number; clientY: number; }): CanvasPoint {
		return this.camera.toWorld(this.toViewportPoint(point));
	}

	public canInsertAsset(event?: DragEvent): boolean {
		if (this.isDisposed || !this.visible || this.workingCopy.isBusy || this.presentationActive) return false;
		if (this.interaction !== 'edit' && !getCanvasMode(this.mode)?.acceptsAssets) return false;
		if (this.presentedFrame) return !!this.presentedFrame.insertionPoint(event);
		const frame = this.currentPage;
		if (!event || !frame) return true;
		const point = this.toDesignPoint(event);
		return point.x >= frame.x && point.y >= frame.y && point.x <= frame.x + frame.width && point.y <= frame.y + frame.height;
	}

	/** A panel can resize the viewport. Keep click insertion in the selected frame. */
	private selectedAssetFrame() {
		if (!this.selection.ids.size) return undefined;
		const model = this.workingCopy.model;
		const selected = model.getShapeEntries(this.selection.ids)[0];
		if (!selected) return undefined;
		const frame = selected.world.kind === 'frame' ? selected.world : selected.ancestors.map(id => model.getShapeEntry(id)?.world).find(shape => shape?.kind === 'frame');
		return frame?.kind === 'frame' && !frame.instance && frame.component?.kind !== 'set' ? frame : undefined;
	}

	public async insertAsset(asset: CanvasInsert, event?: DragEvent): Promise<void> {
		const presentation = this.presentedFrame;
		const insertion = presentation?.insertionPoint(event);
		if (presentation && !insertion) return;
		const page = this.currentPage;
		const current = presentation && this.workingCopy.model.value.shapes.find(shape => shape.id === presentation.id);
		const frame = current?.kind === 'frame' ? current : page ?? (event ? undefined : this.selectedAssetFrame());
		const point = insertion ?? (event ? this.toDesignPoint(event) : frame ? { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 } : this.viewportCenter());
		const target = event && !presentation ? hitTestCanvasShapes(page ? [page] : this.workingCopy.model.value.shapes, point) : undefined;
		if (asset.kind === 'text' && (!event || target?.kind === 'text' && isElement(event.target) && event.target.closest('[contenteditable=true]'))
			&& this.text.insertText(asset.text)) return;
		this.setTool(CanvasTool.Select);
		let id: string | undefined;
		if (asset.kind === 'image') {
			const slot = target?.kind === 'rectangle' && target.imagePlaceholder ? target
				: !event ? frame?.children.find(child => child.kind === 'rectangle' && child.imagePlaceholder && child.visible !== false) : undefined;
			const replace = target?.kind === 'image' && !this.commands.components.isInstanceChild(target.id)
				&& !getCanvasImage(this.workingCopy.model.value, target)?.version.video;
			const isCurrent = () => this.visible && !this.isDisposed && this.currentPage?.id === page?.id && this.presentedFrame?.id === presentation?.id;
			id = await this.workingCopy.imports.insertImageCopy(asset, replace ? { imageId: target.id, isCurrent } : slot ? { placeholderId: slot.id, isCurrent } : { ...point, frameId: page?.id ?? presentation?.id, isCurrent });
			if (!this.canInsertAsset() || !isCurrent()) return;
		} else {
			id = generateUuid();
			const width = Math.min(frame?.width ?? 460, 460);
			const fontSize = 32;
			this.commands.insertShape({
				id, kind: 'text', text: asset.text, width, height: 40, fontSize, rotation: 0,
				x: frame ? Math.max(frame.x, Math.min(point.x - width / 2, frame.x + frame.width - width)) : point.x - width / 2,
				y: frame ? Math.max(frame.y, Math.min(point.y - 20, frame.y + frame.height - 40)) : point.y - 20,
				textAutoResize: 'height', fill: '#242424',
			});
		}
		if (id) {
			this.selectShape(id);
			if (!page && !event && !presentation) {
				const inserted = this.workingCopy.model.getShapeEntry(id);
				if (inserted) this.ensureVisible(inserted.world);
			}
		}
		this.focus();
	}

	public async replaceImage(shape: CanvasShape): Promise<void> {
		const { selection, workingCopy } = this;
		const target = shape.kind === 'image' ? { imageId: shape.id } : { placeholderId: shape.id };
		// Opening the file picker makes the working copy busy and hides the toolbar.
		const isCurrent = () => this.canRun(undefined) && this.interaction === 'edit' &&
			this.currentTool === CanvasTool.Select && selection.ids.size === 1 && selection.ids.has(shape.id) &&
			this.selectedShapes[0] === shape;
		await workingCopy.imports.fromFile({ ...target, isCurrent }, 'image');
		if (this.canRun(undefined) && selection.ids.has(shape.id)) this.focus();
	}

	public async importImage(): Promise<void> {
		if (this.workingCopy.isPageBased) return this.pageView?.importImage();
		return this.importMedia('image');
	}

	public async importMedia(kind: 'image' | 'video'): Promise<void> {
		if (this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.input.cancelGesture();
		const selected = this.workingCopy.model.getShapeEntries(this.selection.ids)[0];
		const center = selected?.world.kind === 'frame' ? { x: selected.world.x + selected.world.width / 2, y: selected.world.y + selected.world.height / 2 } : this.viewportCenter();
		const id = await this.workingCopy.imports.fromFile(center, kind);
		if (this.isDisposed) { return; }
		if (id) {
			this.select([id]);
			if ((this.tools || this.isPlacementTool) && this.tool !== CanvasTool.Select) { this.setTool(CanvasTool.Select); }
			else { this.render(); }
		}
		this.focus();
	}

	public async adoptAssetVersion(version: AssetVersion): Promise<void> {
		this.setMode(this.fixedScene ? CanvasEditorMode.Scene : CanvasEditorMode.Design);
		this.input.cancelGesture();
		const id = await this.workingCopy.imports.adoptAssetVersion(version, this.viewportCenter());
		if (this.isDisposed) { return; }
		if (id) { this.select([id]); this.render(); }
		this.focus();
	}

	public scaleSelected(scale: number): void {
		this.commands.scaleObjects(this.selectedShapes, scale);
	}

	public toggleSelectedLock(): void {
		if (this.workingCopy.isBusy || this.interaction !== 'edit') return;
		const shapes = this.selectedShapes;
		if (!shapes.length || shapes.some(shape => this.commands.components.isInstanceChild(shape.id))) return;
		const locked = shapes.some(shape => shape.locked) ? undefined : true;
		this.selectShapes(shapes.map(shape => shape.id));
		this.commands.updateShapes(shapes.map(shape => ({ ...shape, locked })));
	}

	public duplicateSelected(): void {
		if (this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.input.cancelGesture();
		const ids = this.commands.duplicate(this.selection.ids);
		if (ids.length) { this.select(ids); }
		this.render(); this.focus();
	}

	public addAutoLayout(): void {
		if (!this.isInfiniteCanvas || this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.input.cancelGesture();
		const id = this.commands.addAutoLayout(this.selection.ids);
		if (id) { this.select([id]); this.render(); }
		this.focus();
	}

	public createComponent(): void {
		if (!this.isInfiniteCanvas || this.workingCopy.isBusy || this.interaction !== 'edit' || this.selectedShapes.some(shape => shape.locked)) { return; }
		this.input.cancelGesture();
		const id = this.commands.components.create(this.selection.ids);
		if (id) { this.select([id]); this.render(); }
		this.focus();
	}

	public detachInstance(): void {
		if (!this.isInfiniteCanvas || this.workingCopy.isBusy || this.interaction !== 'edit' || !this.selectedShape || this.selectedShape.locked) { return; }
		this.input.cancelGesture();
		this.commands.components.detach(this.selectedShape.id);
		this.focus();
	}

	public reorderSelected(order: 'front' | 'back' | 'forward' | 'backward'): void {
		if (this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.input.cancelGesture();
		this.commands.reorder(this.selection.ids, order);
	}

	public get isGesturing(): boolean { return this.input.isGesturing; }

	public get sceneVersion(): string {
		return `${this.workingCopy.model.version}:${this.currentPage?.id ?? ''}:${this.mode}`;
	}

	public beginSceneDrag(shapes: readonly CanvasShape[]): WasmCanvasScene | undefined {
		return this.scene.beginDrag(this.sceneVersion, shapes) ? this.scene : undefined;
	}

	public renderShapes(): void {
		const frame = this.presentedFrame;
		if (!this.visible && this.mountedView !== this.editingStage) return;
		const view = frame?.view ?? this.editingStage;
		if (view !== this.mountedView) {
			this.editingView.rawValue?.toolbar.actions.hideDropdown();
			this.mountedView.replaceWith(view);
			this.mountedView = view;
		}
		if (frame) {
			// The presentation owns its stage. Keep review threads live without drawing the full design board behind it.
			this.objectContext.reset();
			this.comments.update([], this.visible && !this.workingCopy.isBusy);
			this.viewChange.fire();
			return;
		}
		const editing = this.editingView.value;
		this.fitPage();
		if (this.isInfiniteCanvas && this.canvasSize?.width && this.canvasSize.height) {
			const { scale } = this.camera;
			this.workingCopy.setViewport({
				...this.camera.toWorld({ x: -48, y: -48 }),
				width: (this.canvasSize.width + 96) / scale, height: (this.canvasSize.height + 96) / scale
			}, this.selection.ids);
		}
		const scene = this.activeContribution?.getScene?.();
		const { preview } = this.input;
		const fill = this.properties.preview;
		let shapes = scene?.shapes ?? this.visibleShapes;
		const moved = !fill && preview.length === 1 && this.scene.previewRoots(shapes, preview[0]);
		if (moved) shapes = moved;
		else if (fill || preview.length) {
			const edits = new Map(preview.map(shape => [shape.id, shape]));
			if (fill) edits.set(fill.id, fill);
			shapes = mapCanvasShapes(shapes, shape => edits.get(shape.id) ?? shape);
			if (preview.length) shapes = resolveCanvasConnectors(shapes);
		}
		const entries = this.scene.update(shapes, this.sceneVersion, isCanvasVectorGeometryReady() ? getCanvasVectorContours : undefined);
		const { entries: selected, worlds, blockedByAncestor, locked } = this.scene.selection(this.selection.ids);
		const editPath = this.selection.editingVector && !selected.some(entry => this.commands.components.isInstanceChild(entry.shape.id));
		editing.view.render({
			shapes, camera: this.camera, size: this.canvasSize, editingId: this.text.editingId,
			background: this.isInfiniteCanvas ? this.properties.background ?? '#ffffff' : undefined,
			selectedShapes: worlds,
			images: this.imageSources,
			draft: this.input.draft,
			selectionRect: this.input.selectionRect, activeContour: this.selection.contourIndex, selectedNodes: this.selection.nodeIndices,
			gradient: this.selection.editingGradient ? { paintId: this.selection.paintId, stopId: this.selection.gradientStopId } : undefined,
			blur: this.selection.editingBlur ? { effectId: this.selection.effectId, handle: this.selection.blurHandle } : undefined,
			showWidthHandles: editPath && this.selection.editingWidth, selectedWidthPoints: this.selection.widthPointIds,
			showPathHandles: editPath && !this.selection.editingWidth && this.interaction === 'edit',
			scale: this.camera.scale,
			opacity: scene?.opacity,
		});
		const vectorStatus = this.selection.editingVector && this.selectedShape?.kind === 'path' ? `${this.selectedShape.id}:${this.selection.contourIndex}:${[...this.selection.nodeIndices].join(',')}:${this.selection.paintingVector}:${this.selection.editingWidth}:${[...this.selection.widthPointIds].join(',')}` : undefined;
		if (vectorStatus !== this.vectorSelectionStatus && vectorStatus) { this.messageDomNode.textContent = this.selection.editingWidth ? localize('sessions.design.widthSelection', '{0} width points selected. Drag side handles to change width, drag centers to move, or use the width fields. Delete removes width points; Escape exits vector editing.', this.selection.widthPointIds.size) : this.selection.paintingVector ? localize('sessions.design.networkPaintStatus', 'Paint regions enabled. Click a closed region to toggle its fill; Shift+B returns to node selection.') : localize('sessions.design.vectorSelection', '{0} nodes selected. Escape exits vector editing.', this.selection.nodeIndices.size); }
		this.vectorSelectionStatus = vectorStatus;
		this.text.update();
		if (this.text.editingId) { this.canvasDomNode.querySelector<SVGElement>(`[data-shape-id="${this.text.editingId}"]`)?.setAttribute('visibility', 'hidden'); }
		this.objectContext.update(selected, blockedByAncestor);
		const showProperties = this.hasProperties;
		this.properties.domNode.inert = this.presentationActive || locked;
		// A properties preview changes the canvas, not the committed anchors addressed by the other editing controls.
		this.properties.update(showProperties && selected.length === 1 ? this.properties.preview ? this.selectedShape : selected[0].shape : undefined, showProperties, this.currentPage);
		const canComment = this.visible && this.interaction !== 'none' && !this.presentationActive && !this.workingCopy.isBusy;
		const showComments = canComment && (this.tool === CanvasTool.Select || this.tool === CanvasTool.Text || this.comments.view.isReviewing);
		this.comments.update(showComments ? this.scene.commentEntries(this.comments.view.activeId) : [], canComment);
		const state = { scale: this.camera.scale, shapes, entries, selected, blockedByAncestor };
		for (const feature of this.contributions) feature.afterRender?.(state);
		this.viewChange.fire();
	}

	public hitTest(point: CanvasPoint, deep = false, contours = false): CanvasShape | undefined {
		return this.scene.hit(point, deep, contours);
	}

	public render(): void {
		this.renderShapes();
		const selected = this.selectedShape;
		this.editorActions.update(this.tool, this.mode, this.workingCopy.isBusy);
		for (const feature of this.contributions) feature.updateSelection?.(selected, this.workingCopy.isBusy);

		this.domNode.classList.toggle('dirty', this.workingCopy.isDirty);
	}

	private describeDocument(): string {
		const shapes = this.visibleShapes;
		const describe = (shape: CanvasShape, index: number): string => {
			let content = describeCanvasShape(shape, index);
			if (this.selection.ids.has(shape.id)) { content += ' · ' + localize('sessions.design.selected', 'Selected'); }
			if (shape.kind === 'frame' && shape.component) {
				content += '\n' + (shape.component.kind === 'set' ? localize('sessions.design.componentSet', 'Component set') : localize('sessions.design.mainComponent', 'Main component'));
				if (shape.component.kind === 'main' && shape.component.variant) { content += ': ' + Object.entries(shape.component.variant).map(([key, value]) => `${key}=${value}`).join(', '); }
			}
			if (shape.kind === 'frame' && shape.instance) {
				const main = this.commands.components.getMain(shape.id);
				content += '\n' + (main ? localize('sessions.design.instanceOf', 'Instance of {0}', main.name || localize('sessions.design.component', 'Component')) : localize('sessions.design.missingMain', 'Main component is missing'));
			}
			if (shape.visible === false) { content += '\n' + localize('sessions.design.hidden', 'Hidden'); }
			if (Object.keys(shape.bindings ?? {}).length || Object.keys(shape.styleBindings ?? {}).length) { content += '\n' + localize('sessions.design.resourceReferenceCount', '{0} variable bindings; {1} style references.', Object.keys(shape.bindings ?? {}).length, Object.keys(shape.styleBindings ?? {}).length); }
			if (shape.overrides?.length) { content += '\n' + localize('sessions.design.overrideCount', '{0} property overrides.', shape.overrides.length); }
			if (shape.kind === 'frame' && shape.autoLayout) { content += '\n' + localize('sessions.design.layoutDescription', '{0} auto layout; gap {1}; padding top {2}, right {3}, bottom {4}, left {5}.', shape.autoLayout.direction === 'grid' ? localize('sessions.design.gridLayout', 'Grid') : shape.autoLayout.direction === 'horizontal' ? localize('sessions.design.horizontal', 'Horizontal') : localize('sessions.design.vertical', 'Vertical'), shape.autoLayout.gap, shape.autoLayout.padding.top, shape.autoLayout.padding.right, shape.autoLayout.padding.bottom, shape.autoLayout.padding.left); }
			if (shape.kind === 'frame' && shape.autoLayout?.wrap) { content += '\n' + localize('sessions.design.wrapDescription', 'Wrap enabled; line gap {0}.', shape.autoLayout.crossGap ?? shape.autoLayout.gap); }
			if (shape.kind === 'frame' && shape.autoLayout?.direction === 'grid' && shape.autoLayout.grid) {
				const grid = shape.autoLayout.grid;
				content += '\n' + localize('sessions.design.gridDescription', '{0} columns; rows: {1}; row gap {2}; positioning: {3}.', grid.columns.length, grid.autoRows ? localize('sessions.design.automatic', 'Auto') : grid.rows.length, shape.autoLayout.crossGap ?? shape.autoLayout.gap, grid.positioning === 'auto' ? localize('sessions.design.automatic', 'Auto') : localize('sessions.design.manual', 'Manual'));
			}
			if (shape.gridCell) { content += '\n' + localize('sessions.design.cellDescription', 'Column span {0}; row span {1}.', shape.gridCell.columnSpan ?? 1, shape.gridCell.rowSpan ?? 1); }
			if (shape.sizeLimits) { content += '\n' + localize('sessions.design.limitsDescription', 'Width limits: {0} to {1}; height limits: {2} to {3}.', shape.sizeLimits.minWidth ?? localize('sessions.design.noLimit', 'None'), shape.sizeLimits.maxWidth ?? localize('sessions.design.noLimit', 'None'), shape.sizeLimits.minHeight ?? localize('sessions.design.noLimit', 'None'), shape.sizeLimits.maxHeight ?? localize('sessions.design.noLimit', 'None')); }
			if (shape.kind === 'text') { content += `\n${shape.text}`; }
			if (shape.kind === 'path' && shape.network) { content += '\n' + localize('sessions.design.networkDescription', '{0} shared nodes; {1} segments; {2} filled regions.', shape.network.vertices.length, shape.network.edges.length, canvasNetworkRegions(shape.network).filter(region => region.filled).length); }
			else if (shape.kind === 'path') { content += '\n' + localize('sessions.design.pathDescription', '{0} nodes; closed: {1}', canvasPathNodeCount(shape), shape.closed ? localize('sessions.design.yes', 'Yes') : localize('sessions.design.no', 'No')); }
			if (shape.kind === 'image') { content += '\n' + getCanvasImage(this.workingCopy.model.value, shape)!.asset.name; }
			if (shape.kind === 'group' || shape.kind === 'frame') { content += '\n' + shape.children.map(describe).join('\n'); }
			if (canvasEffects(shape).length) { content += '\n' + localize('sessions.design.effectsReview', 'Effects: {0}', canvasEffects(shape).map(describeCanvasEffect).join('; ')); }
			for (const feature of this.contributions) {
				const detail = feature.describeShape?.(shape);
				if (detail) content += '\n' + detail;
			}
			return content;
		};
		let content = shapes.length === 0 ? localize('sessions.design.empty', 'The design document is empty.') : shapes.map(describe).join('\n');
		const resources = this.commands.resources.value;
		if (resources.collections.length || resources.styles.length || resources.libraries.length) { content += '\n' + localize('sessions.design.resourceDescription', 'Variables: {0}. Styles: {1}. Libraries: {2}.', resources.variables.map(variable => variable.name).join(', '), resources.styles.map(style => style.name).join(', '), resources.libraries.map(library => library.name).join(', ')); }
		return content;
	}

	public deleteSelected(): void {
		if (this.workingCopy.isBusy) { return; }
		this.input.cancelGesture();
		this.commands.removeShapes(this.selection.ids);
		this.focus();
	}

	public groupSelected(): void {
		if (this.workingCopy.isBusy) { return; }
		this.input.cancelGesture();
		const id = this.commands.group(this.selection.ids);
		if (id) { this.select([id]); this.render(); }
		this.focus();
	}

	public ungroupSelected(): void {
		if (this.workingCopy.isBusy || this.selectedShape?.kind !== 'group' || this.selectedShape.motion) { return; }
		this.input.cancelGesture();
		this.select(this.commands.ungroup(this.selectedShape.id));
		this.render(); this.focus();
	}


	private handleBlurKeyDown(event: KeyboardEvent): boolean {
		if (!this.selection.editingBlur) { return false; }
		if (event.key === 'Escape') {
			this.input.cancelGesture();
			this.selection.editingBlur = false;
			this.render();
			event.preventDefault();
			return true;
		}
		const shape = this.selectedShape;
		if (!shape || this.commands.components.isInstanceChild(shape.id)) { return false; }
		const effects = canvasEffects(shape), effect = effects.find(effect => effect.id === this.selection.effectId);
		if (!effect || !('progressive' in effect) || !effect.progressive || effect.visible === false) { return false; }
		if (event.key === 'Enter') {
			this.selection.blurHandle = this.selection.blurHandle === 'start' ? 'end' : 'start';
			this.render();
		} else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
			if (!this.input.isGesturing) {
				const handle = this.selection.blurHandle, point = effect.progressive[handle];
				const amount = event.shiftKey ? 10 : 1;
				const x = point.x + (event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0) / shape.width;
				const y = point.y + (event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0) / shape.height;
				this.commands.updateShape({
					...shape, effects: effects.map(value => value.id === effect.id ? {
						...effect, progressive: { ...effect.progressive!, [handle]: { x, y } }
					} : value)
				});
			}
		} else { return false; }
		this.messageDomNode.textContent = this.selection.blurHandle === 'start'
			? localize('sessions.design.blurStartSelected', 'Blur start selected. Arrow keys move it; Shift moves ten pixels. Enter selects the end. Escape exits blur editing.')
			: localize('sessions.design.blurEndSelected', 'Blur end selected. Arrow keys move it; Shift moves ten pixels. Enter selects the start. Escape exits blur editing.');
		event.preventDefault();
		return true;
	}

	private handleKeyDown(event: KeyboardEvent): void {
		if (event.target === this.domNode) { this.editingView.rawValue?.view.setFocused(true); }
		if (event.defaultPrevented || event.target !== this.domNode) { return; }
		if (event.key === 'Escape' && this.properties.preview) { this.properties.cancel(); this.render(); event.preventDefault(); return; }
		if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
			event.preventDefault();
			this.objectContext.showContextMenu(this.canvasDomNode);
			return;
		}
		if (this.workingCopy.isBusy || this.interaction === 'none') { return; }
		if (['Enter', 'F2', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)
			&& this.selection.ids.size && this.selectedShapes.some(shape => shape.locked)) {
			event.preventDefault();
			return;
		}
		if (this.handleBlurKeyDown(event)) { return; }
		if (event.key === 'Enter' && this.properties.applyPreview()) { event.preventDefault(); return; }
		if (this.selection.editingWidth && this.selectedShape?.kind === 'path' && ['Delete', 'Backspace'].includes(event.key) && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const path = this.selectedShape; this.commands.vector.update({ ...path, widthPoints: path.widthPoints?.filter(point => !this.selection.widthPointIds.has(point.id)) }); this.selection.clearWidths(); this.render(); event.preventDefault(); return;
		}
		if ((event.key === 'Enter' || event.key === 'F2') && this.selectedShapes.length === 1 && this.selectedShapes[0].kind === 'text') { event.preventDefault(); this.text.edit(this.selectedShapes[0].id); return; }
		if (this.selection.editingGradient && this.selectedShape && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const shape = this.selectedShape, paint = getCanvasPaint(shape, this.selection.paintId);
			if (paint && paint.type !== 'solid') {
				const stop = getCanvasGradientStop(paint, this.selection.gradientStopId);
				if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
					const delta = (event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 1) * (event.shiftKey ? .1 : .01);
					this.commands.updateShape(withCanvasPaint(shape, moveCanvasGradientStop(paint, stop.id, stop.position + delta)));
					event.preventDefault();
					return;
				}
				if (event.key === 'Delete' || event.key === 'Backspace') {
					if (paint.stops.length > 2) {
						this.commands.updateShape(withCanvasPaint(shape, { ...paint, stops: paint.stops.filter(value => value !== stop) }));
						this.selection.gradientStopId = undefined;
					}
					event.preventDefault();
					return;
				}
			}
		}
		if (event.key === 'Escape' && this.selection.editingGradient) { this.selection.editingGradient = false; this.render(); event.preventDefault(); return; }
		if (event.key === 'Escape' && this.selection.editingVector) { this.selection.editingVector = false; this.selection.paintingVector = false; this.selection.editingWidth = false; this.announceSelection(); this.render(); event.preventDefault(); return; }
		if (!this.workingCopy.isPageBased && event.key === 'Enter' && this.selectedShape?.kind === 'path' && !this.selectedShape.connector && !this.commands.components.isInstanceChild(this.selectedShape.id)) { this.selection.editingVector = !this.selection.editingVector; this.announceSelection(); this.render(); event.preventDefault(); return; }
		if (event.key === 'Escape') { this.input.cancelGesture(); this.select([]); this.render(); event.preventDefault(); return; }
		if (this.input.isGesturing) { return; }

		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const shapes = this.selectedShapes;
		const distance = event.shiftKey ? 10 : 1;
		const directions: Record<string, CanvasPoint> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
		const direction = directions[event.key];
		if (this.selection.editingVector && this.selectedShape?.kind === 'path' && !this.commands.components.isInstanceChild(this.selectedShape.id) && (direction || ['Delete', 'Backspace'].includes(event.key))) {
			const path = this.selectedShape;
			if (direction) {
				const placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
				const delta = rotateCanvasDelta(direction, -placed.rotation);
				this.commands.vector.editContour(path, this.selection.contourIndex, contour => ({
					...contour,
					nodes: contour.nodes.map((node, index) => this.selection.nodeIndices.has(index)
						? moveCanvasPathNode(node, 'anchor', { x: node.x + delta.x * distance / placed.width, y: node.y + delta.y * distance / placed.height }, path.width, path.height)
						: node),
				}));
			} else if (event.shiftKey) { this.commands.vector.healNodes(path, this.selection.contourIndex, this.selection.nodeIndices); this.selection.selectNode(0, 0); this.render(); }
			else { this.commands.vector.removeNodes(path, this.selection.contourIndex, this.selection.nodeIndices); }
			event.preventDefault(); return;
		}
		if (direction) {
			if (shapes.length) {
				this.commands.updateShapes(shapes.map(shape => {
					const entry = this.workingCopy.model.getShapeEntry(shape.id)!;
					const delta = canvasParentDelta(entry, { x: direction.x * distance, y: direction.y * distance });
					return { ...shape, x: shape.x + delta.x, y: shape.y + delta.y };
				}));
			}
			else if (this.isInfiniteCanvas) { this.camera.panByStep(direction); this.applyTransform(); }
		} else if (event.key === 'Tab') {
			const entries = this.editableEntries;
			const last = this.selectedShapes.at(-1)?.id;
			const index = entries.findIndex(entry => entry.shape.id === last);
			const next = entries[index + (event.shiftKey ? -1 : 1)];
			if (!next) return;
			this.select([next.shape.id]);
			this.render();
		} else {
			return;
		}
		event.preventDefault();
	}

	public get editableEntries() {
		return this.isInfiniteCanvas ? this.workingCopy.model.shapeEntries : getCanvasShapeEntries(this.editableShapes);
	}

	public selectNextLayer(): void {
		const next = this.editableEntries.find(entry => !this.selection.ids.has(entry.shape.id));
		if (!next) return;
		this.selection.add(next.shape.id);
		this.announceSelection();
		this.render();
	}

	public togglePaintRegions(): void {
		this.selection.paintingVector = !this.selection.paintingVector;
		this.render();
	}

	public zoomAtCenter(step: -1 | 0 | 1): void {
		if (!this.isInfiniteCanvas) return;
		if (!step) this.camera.reset();
		else this.camera.zoomByStep({ x: this.dimension.width / 2, y: this.canvasDomNode.clientHeight / 2 }, step);
		this.applyTransform();
	}

	private applyTransform(): void {
		this.editingView.rawValue?.view.applyTransform(this.camera);
		this.renderShapes();
	}

	public async runFileOperation(operation: () => Promise<unknown>): Promise<void> {
		this.input.cancelGesture();
		await operation();
		if (!this.isDisposed) { this.focus(); }
	}

	public async saveDocument(): Promise<boolean> {
		this.input.cancelGesture();
		const saved = await this.workingCopy.saveDocument();
		if (!this.isDisposed) { this.focus(); }
		return saved;
	}
}
