import type { ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { describeCanvasShape } from '../canvasShapeDescription.js';
import { CanvasComments } from '../canvasComments.js';
import '../../../../../base/browser/ui/edgeFade.css';
import { canvasShortcutKeys, canvasVectorShortcutKeys } from '../canvasShortcutKeys.js';
import { describeCanvasEffect } from '../canvasEffectLabels.js';
import { canvasEffects } from '../../common/model/canvasEffects.js';
import { canvasPaints } from '../../common/model/canvasPaint.js';
import { canvasNetworkRegions } from '../../common/model/canvasVectorNetwork.js';
import { canvasPathEditingContours, moveCanvasPathNode } from '../../common/model/canvasVector.js';
import type { AssetVersion } from '../../../../../platform/assets/common/assetService.js';
import './canvasEditorWidget.css';
import '../../../artifact/browser/widget/artifactSurface.css';
import { addDisposableListener, h, isElement, type IDimension } from '../../../../../base/browser/dom.js';
import type { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { Separator, type IAction } from '../../../../../base/common/actions.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { localize, onDidChangeLanguage } from '../../../../../nls.js';
import { FloatingToolbar } from '../../../../../platform/actions/browser/floatingToolbar.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { CanvasEditorMode, CanvasTool } from '../../common/config/canvasEditorConfiguration.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { getCanvasShapeEntries, hitTestCanvasShapes } from '../../common/model/hitTest.js';
import type { ContextMenuAnchor } from '../../../../../base/browser/contextmenu.js';
import { canvasBounds, type CanvasBounds, type CanvasPoint } from '../../../canvas/common/canvasGeometry.js';
import { DocumentCommands } from '../../common/commands/documentCommands.js';
import { CanvasSelection } from '../../common/canvasSelection.js';
import type { CanvasImageCopy, CanvasWorkingCopy } from '../canvasWorkingCopy.js';
import type { CanvasFrameNavigator } from '../canvasFrameNavigator.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { CanvasMediaPreview } from '../rendering/canvasMedia.js';
import { CanvasViewport } from '../../../canvas/common/canvasViewport.js';
import { CanvasEditorInputController } from '../controller/canvasEditorInputController.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ArtifactContextMenu, artifactDropdownProvider } from '../../../artifact/browser/widget/artifactContextMenu.js';
import { resolveCanvasConnectors } from '../../common/model/canvasConnectors.js';
import { CanvasEditorActions, canvasInteraction } from '../canvasEditorActions.js';
import type { CanvasEditorContributionContext, CanvasEditorContributionFactory, ICanvasEditorView, ICanvasDrawingContribution, ICanvasPropertiesContribution, ICanvasEditorContribution, ICanvasEditorExtensions, ICanvasTextContribution } from '../canvasEditorBrowser.js';

const KEYBOARD_ZOOM_FACTOR = 1.2;
const KEYBOARD_PAN_DISTANCE = 60;
const focusedViews = new WeakMap<Element, CanvasEditorWidget>();

type CanvasInsert = { readonly kind: 'text'; readonly text: string; } | (CanvasImageCopy & { readonly kind: 'image'; });

interface PageView {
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
export class CanvasEditorWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly commands: DocumentCommands;
	public readonly selection = new CanvasSelection();
	private readonly viewChange = this._register(new Emitter<void>());
	public readonly onDidChangeView = this.viewChange.event;
	private readonly layoutChange = this._register(new Emitter<IDimension>());
	public readonly onDidLayout = this.layoutChange.event;
	private readonly mediaPreview = this._register(new CanvasMediaPreview());
	private readonly camera = new CanvasViewport();
	private readonly canvas: ICanvasEditorView;
	public readonly properties: ICanvasPropertiesContribution;
	private readonly contentDomNode: HTMLElement;
	private readonly messageDomNode: HTMLElement;
	private readonly contextMenu: ArtifactContextMenu;
	private vectorSelectionStatus: string | undefined;
	readonly toolbar: FloatingToolbar;
	readonly comments: CanvasComments;
	private readonly editorActions?: CanvasEditorActions;
	readonly text: ICanvasTextContribution;
	private readonly drawing: ICanvasDrawingContribution;
	private readonly contributions: ICanvasEditorExtensions;
	private visible = true;
	private readonly scopedContext: IContextKeyService;
	private tool = CanvasTool.Select;
	private mode = CanvasEditorMode.Design;
	private readonly input: CanvasEditorInputController;
	private dimension: IDimension = { width: 0, height: 0 };
	private pageView?: PageView & { size?: PageArea; zoom?: number; dx: number; dy: number; };

	constructor(
		ownerDocument: Document,
		public readonly workingCopy: CanvasWorkingCopy,
		contributionsFactory: CanvasEditorContributionFactory,
		@IContextKeyService contextKeys: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.commands = new DocumentCommands(workingCopy.model, () => this.pageView?.pages.selectedId ?? this.presentedFrame?.id);
		this.domNode = h(ownerDocument, 'section', { className: 'ash-sessions-design-view', attributes: { role: 'region', 'aria-label': localize('sessions.design.canvas', 'Design canvas'), tabindex: '0' } });
		const scopedContext = this.scopedContext = this._register(contextKeys.createScoped(this.domNode));
		focusedViews.set(this.domNode, this);
		this._register(toDisposable(() => {
			this.cancelGesture();
			focusedViews.delete(this.domNode);
		}));
		this.canvas = this._register(contributionsFactory.createCanvasView(ownerDocument));
		this.canvas.setTool(this.tool);
		const stage = h(ownerDocument, 'div', { className: 'ash-sessions-design-stage ash-artifact-surface ash-fade-vertical' });
		this.contextMenu = this._register(instantiationService.createInstance(ArtifactContextMenu, {
			getActionsContext: () => this,
		}));
		const context: CanvasEditorContributionContext = {
			getToolAnchor: id => this.toolbar.actions.getActionAnchor(id),
			ownerDocument,
			editorDomNode: this.domNode,
			canvasDomNode: this.canvas.domNode,
			viewport: this.camera,
			overlayDomNode: this.canvas.overlayDomNode,
			toDesignPoint: point => this.toDesignPoint(point),
			workingCopy,
			commands: this.commands,
			selection: this.selection,
			getTool: () => this.tool,
			getInteraction: () => this.interaction,
			getMode: () => this.mode,
			setMode: mode => this.setMode(mode),
			revealShape: id => this.revealShape(id),
			comment: (id, anchor) => this.comments.open(id, anchor),
			createCommentPin: (parent, open) => this.comments.view.createPin(parent, open),
			setTool: tool => this.setTool(tool),
			editText: (id, returnTo) => this.text.edit(id, returnTo),
			ensureVisible: bounds => this.ensureVisible(bounds),
			importVideo: () => this.importMedia('video'),
			finishEditing: () => { this.text.finish(); this.cancelGesture(); },
			selectShape: id => this.selectShape(id),
			renderCanvas: () => this.renderShapes(),
			focusCanvas: () => this.focus(),
			runFileOperation: operation => this.runFileOperation(operation),
		};
		const contributions = this.contributions = this._register(contributionsFactory.createFeatures(context));
		this.text = contributions.text;
		this.drawing = contributions.drawing;
		this.properties = contributions.properties;
		const contextMenuProvider = artifactDropdownProvider(instantiationService.get(IContextMenuService), { getCheckedActionsRepresentation: () => 'radio' });
		if (!contributions.tools?.toolMenu) {
			this.editorActions = new CanvasEditorActions(scopedContext);
		}
		this.toolbar = this._register(instantiationService.createInstance(FloatingToolbar, stage, {
			menuId: contributionsFactory.floatingToolbarMenuId,
			horizontalInset: 16,
			...(contributions.tools?.toolMenu ?? this.editorActions?.toolbarOptions(contextMenuProvider)),
			actionContext: this,
			ariaLabel: localize('sessions.artifacts.canvasTools', 'Canvas tools'),
			contextMenuProvider,
		}));
		stage.append(this.canvas.domNode);
		for (const feature of contributions.byId.values()) {
			if (feature.layer) stage.append(feature.layer);
			if (feature.onDidChangeScene) this._register(feature.onDidChangeScene(() => this.renderShapes()));
		}
		stage.append(this.toolbar.element);
		this.comments = this._register(new CanvasComments(context, this, () => this.pageView?.pages, instantiationService));
		for (const feature of contributions.byId.values()) {
			if (feature.overlay) stage.append(feature.overlay);
		}

		this.contentDomNode = h(ownerDocument, 'div', { className: 'ash-sessions-design-content', attributes: { 'aria-hidden': 'true' } });
		this.messageDomNode = h(ownerDocument, 'div', { className: 'ash-sessions-design-message', attributes: { role: 'status', 'aria-live': 'polite' } });
		this.domNode.append(stage, this.messageDomNode, this.contentDomNode);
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
		this._register(addDisposableListener(this.domNode, 'focus', () => { active.set(true); this.canvas.setFocused(this.domNode.matches(':focus-visible')); }));
		this._register(addDisposableListener(this.domNode, 'blur', () => { active.set(false); this.canvas.setFocused(false); }));
		this._register(this.workingCopy.model.onDidChange(kind => {
			this.cancelGesture();
			if (kind === 'replace') { this.text.finish(false); this.select([]); }
			else if (this.selection.retain(getCanvasShapeEntries(this.workingCopy.model.value.shapes).map(entry => entry.shape))) { this.announceSelection(); }
			this.render();
		}));
		const updateRestoring = () => {
			this.domNode.inert = workingCopy.isRestoring;
			this.domNode.setAttribute('aria-busy', String(workingCopy.isRestoring));
		};
		updateRestoring();
		this._register(workingCopy.onDidChange(event => {
			if (this.domNode.inert !== workingCopy.isRestoring) { updateRestoring(); }
			if (workingCopy.isBusy) { this.cancelGesture(); }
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
		this._register(this.drawing.onDidChange(() => this.renderShapes()));
		this.input = this._register(new CanvasEditorInputController({
			viewport: this.canvas.domNode,
			domNode: this.domNode,
			getTool: () => this.tool,
			getInteraction: () => this.interaction,
			getFixedPage: () => this.pageView?.pages.selectedFrame,
			handleWheel: (wheel, action) => {
				const view = this.pageView;
				if (!view) { return false; }
				if (!view.pages.selectedId) { return true; }
				if (action === 'zoom' || view.zoom !== undefined) { return !view.size; }
				if (!this.text.editingId && !this.workingCopy.isBusy) { view.scroll(wheel); }
				return true;
			},
			getShapesForHitTesting: () => this.activeContribution?.getScene?.().shapes ?? this.visibleShapes,
			render: () => this.render(),
			applyTransform: () => this.applyInputTransform(),
			selectionChanged: () => this.announceSelection(),
			editText: id => {
				if (this.tool === CanvasTool.Text && this.contributions.tools?.createText) this.setTool(CanvasTool.Select);
				this.text.edit(id);
			},
			finishText: () => this.text.finish(),
		}, workingCopy, this.commands, this.selection, this.camera, this.drawing));

		this._register(onDidChangeLanguage(() => {
			this.toolbar.actions.setAriaLabel(localize('sessions.artifacts.canvasTools', 'Canvas tools'));
			this.render();
		}));
		this._register(addDisposableListener(this.domNode, 'keydown', event => this.handleKeyDown(event)));
		this._register(addDisposableListener(this.canvas.domNode, 'contextmenu', event => this.handleContextMenu(event)));
	}

	public initialize(): void {
		this.render();
		this.applyTransform();
	}

	public focus(): void {
		for (const feature of this.contributions.byId.values()) {
			if (feature.focus?.()) return;
		}
		this.domNode.focus();
	}

	public getContribution<T extends ICanvasEditorContribution>(id: string): T | undefined {
		return this.contributions.byId.get(id) as T | undefined;
	}

	public layout(dimension: IDimension): void {
		this.dimension = dimension;
		this.layoutChange.fire(dimension);
	}
	public focusProperties(): void { this.properties.focus(); }
	private get activeContribution() { return this.contributions.byMode.get(this.mode); }
	public get presentedFrame() { return this.activeContribution?.presentedFrame; }
	private get interaction() { return this.pageView && !this.pageView.pages.selectedFrame ? 'none' : canvasInteraction(this.mode); }

	/** Page workspaces share the editor and history, but own the visible frame and camera. */
	public usePageView(options: PageView): void {
		const view = this.pageView = { ...options, dx: 0, dy: 0 };
		this.camera.zoomLimits = { min: 0.1, max: 4 };
		const changePage = () => {
			view.dx = view.dy = 0;
			this.text.finish();
			this.cancelGesture();
			this.selection.set([]);
			this.render();
		};
		this._register(view.pages.onDidChangeSelection(changePage));
		// Only the fit area participates in layout. The viewport paints and receives input behind floating controls.
		const viewport = this.canvas.domNode;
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

	private applyInputTransform(): void {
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

	private get visibleShapes(): readonly CanvasShape[] {
		if (!this.pageView) { return this.workingCopy.model.value.shapes; }
		const frame = this.pageView.pages.selectedFrame;
		// Show and hit-test off-page objects while editing. Thumbnails and playback use the original clip.
		return frame ? [{ ...frame, clip: false }] : [];
	}

	public get editableShapes(): readonly CanvasShape[] {
		if (!this.pageView) { return this.workingCopy.model.value.shapes; }
		return this.pageView.pages.selectedFrame?.children ?? [];
	}

	private fitPage(): void {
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
		this.canvas.applyTransform(this.camera);
	}
	public get currentMode(): CanvasEditorMode { return this.mode; }
	public get currentTool(): CanvasTool { return this.tool; }
	public get modeProperties() { return this.activeContribution?.modeProperties; }
	public get hasProperties(): boolean { return this.interaction === 'edit'; }
	public get propertySections(): HTMLElement[] {
		return [...this.contributions.byId.values()].flatMap(feature => feature.propertySection ?? []);
	}
	public get sectionHelp(): string[] {
		return [...this.contributions.byId.values()].flatMap(feature => feature.sectionHelp ?? []);
	}
	public selectShape(id: string): void {
		this.selectShapes([id]);
	}
	public selectShapes(ids: readonly string[]): void {
		if (this.workingCopy.isBusy) return;
		this.cancelGesture();
		this.select(ids);
		this.render();
	}
	/** Pan just far enough to keep a new object and its controls within reach. */
	private ensureVisible(bounds: CanvasBounds): void {
		if (this.pageView) { return; }
		const { clientWidth, clientHeight } = this.canvas.domNode;
		if (!clientWidth || !clientHeight) { return; }
		const { scale, panX, panY } = this.camera;
		const shift = (start: number, size: number, end: number) => size > end - 32
			? (end + 32 - size) / 2 - start : Math.max(32 - start, Math.min(0, end - start - size));
		const dx = shift(bounds.x * scale + panX, bounds.width * scale, clientWidth - 32);
		const dy = shift(bounds.y * scale + panY, bounds.height * scale, clientHeight - this.toolbar.element.offsetHeight - 48);
		if (dx || dy) { this.camera.panBy(dx, dy); this.applyTransform(); }
	}

	public fitContent(): void {
		if (this.pageView) { return; }
		const bounds = canvasBounds(this.workingCopy.model.value.shapes.filter(shape => shape.visible !== false));
		this.camera.fitBounds(bounds, this.dimension.width, this.canvas.domNode.clientHeight - this.toolbar.element.offsetHeight, { x: 40, y: 48 });
		this.applyTransform();
	}

	public revealShape(id: string): void {
		if (this.pageView) { return; }
		const entry = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === id);
		if (!entry) { return; }
		this.selectShapes([id]);
		const inset = this.activeContribution?.layer?.offsetTop;
		const height = inset && inset > 0 ? inset : this.toolbar.element.offsetTop || this.canvas.domNode.clientHeight;
		this.camera.fitBounds(entry.world, this.dimension.width, height, { x: 24, y: 50 });
		this.applyTransform();
	}
	public setVisible(visible: boolean): void {
		if (!visible) { this.text.finish(); }
		const changed = this.visible !== visible;
		this.visible = visible;
		if (changed && visible) this.renderShapes();
		for (const feature of this.contributions.byId.values()) feature.setVisible?.(visible);
		if (!visible) {
			this.toolbar.actions.hideDropdown();
			this.comments.update([], false);
			this.cancelGesture();
			this.properties.cancel();
			this.contextMenu.hide();
		}
		this.activeContribution?.setActive?.(visible);
	}

	public addOverlay(element: Element): void {
		this.canvas.domNode.after(element);
	}

	public canRun(precondition: ContextKeyExpression | undefined): boolean {
		return this.visible && !this.isDisposed && this.scopedContext.contextMatchesRules(precondition);
	}

	public static getFocused(element: HTMLElement): CanvasEditorWidget | undefined {
		const root = element.closest('.ash-sessions-design-view');
		return root ? focusedViews.get(root) : undefined;
	}

	public getAccessibleContent(): string {
		const status = this.workingCopy.automaticallySaves ? this.workingCopy.saveStatus + '\n' : '';
		const content = this.activeContribution?.getAccessibleContent?.();
		if (content !== undefined) return status + content;
		const extra = [...this.contributions.byId.values()].map(feature => feature.getAccessibleContent?.()).filter(Boolean);
		return status + [this.contentDomNode.textContent, this.text.getAccessibleContent(), ...extra].join('\n');
	}
	public undo(): void { if (this.workingCopy.isBusy) { return; } this.cancelGesture(); this.workingCopy.model.undo(); }
	public redo(): void { if (this.workingCopy.isBusy) { return; } this.cancelGesture(); this.workingCopy.model.redo(); }
	public formatText(format: 'bold' | 'italic' | 'underline'): void { this.text.toggleFormat(format); }
	public selectAll(): void {
		if (this.text.editingId) { this.text.selectAll(); return; }
		if (this.selection.editingVector && this.selectedShape?.kind === 'path') { this.selection.nodeIndices.clear(); canvasPathEditingContours(this.selectedShape)[this.selection.contourIndex].nodes.forEach((_, index) => this.selection.nodeIndices.add(index)); this.render(); return; }
		if (this.workingCopy.isBusy) { return; }
		this.cancelGesture();
		this.select(this.editableShapes.map(shape => shape.id));
		this.render();
		this.focus();
	}

	private get selectedShape(): CanvasShape | undefined { return this.selection.ids.size === 1 ? this.selectedShapes[0] : undefined; }
	public get selectedShapes(): readonly CanvasShape[] { return getCanvasShapeEntries(this.workingCopy.model.value.shapes).filter(entry => this.selection.ids.has(entry.shape.id) && !entry.ancestors.some(id => this.selection.ids.has(id))).map(entry => entry.shape); }

	public revealPage(id: string): void {
		if (this.pageView?.pages.frames.some(frame => frame.id === id)) this.pageView.reveal(id);
	}

	private select(ids: readonly string[]): void {
		this.selection.set(ids);
		this.announceSelection();
	}

	private announceSelection(): void {
		this.messageDomNode.textContent = localize('sessions.design.selectionCount', '{0} objects selected.', this.selection.ids.size);
	}

	private action(id: string, label: string, run: () => unknown, enabled = true): IAction {
		return { id: `sessions.design.${id}`, label, tooltip: label, enabled, run };
	}

	private addShape(kind: 'rectangle' | 'ellipse' | 'text' | 'path'): void {
		if (this.workingCopy.isBusy) { return; }
		// A direct insertion selects its result, including when the text tool was active.
		this.setTool(CanvasTool.Select);
		if (this.contributions.tools?.createShape && (kind === 'rectangle' || kind === 'ellipse')) {
			const shape = this.contributions.tools.createShape({ ...this.viewportCenter(), width: 1, height: 1 }, kind);
			this.commands.insertShape(shape);
			this.select([shape.id]);
		} else {
			this.select([this.commands.addShape(kind, this.viewportCenter(), localize('sessions.design.text', 'Text'))]);
		}
		this.render();
		this.focus();
	}

	public setTool(tool: CanvasTool): void {
		this.comments.view.setReviewing(false);
		if (this.workingCopy.isPageBased && (tool === CanvasTool.Hand || tool === CanvasTool.Pen)) { return; }
		if (this.workingCopy.isBusy || this.interaction === 'none') { return; }
		this.text.finish();
		this.cancelGesture();
		this.tool = tool; this.selection.editingGradient = false; this.selection.editingBlur = false; this.selection.paintingVector = false; this.selection.editingWidth = false;
		this.canvas.setTool(tool);
		this.render();
	}

	public setMode(mode: CanvasEditorMode): void {
		this.comments.view.setReviewing(false);
		if (this.workingCopy.isPageBased && mode !== CanvasEditorMode.Design) return;
		if (mode !== CanvasEditorMode.Design && mode !== CanvasEditorMode.Draw && !this.contributions.byMode.has(mode)) return;
		this.cancelGesture();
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
		this.canvas.setTool(this.tool);
		this.render();
	}

	public addFrame(): void {
		if (this.workingCopy.isPageBased) return;
		if (this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.cancelGesture();
		this.select([this.commands.addFrame(this.viewportCenter())]);
		this.render();
		this.focus();
	}

	public viewportCenter(): CanvasPoint {
		const frame = this.pageView?.pages.selectedFrame;
		if (frame) { return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }; }
		return this.camera.toWorld({ x: this.dimension.width / 2, y: this.canvas.domNode.clientHeight / 2 });
	}

	public get assetDropTarget(): HTMLElement { return this.workingCopy.kind === 'motion' ? this.domNode : this.canvas.domNode; }

	private toDesignPoint(point: { clientX: number; clientY: number; }): CanvasPoint {
		const rect = this.canvas.domNode.getBoundingClientRect();
		return this.camera.toWorld({ x: point.clientX - rect.left, y: point.clientY - rect.top });
	}

	public canInsertAsset(event?: DragEvent): boolean {
		if (this.isDisposed || !this.visible || this.workingCopy.isBusy || (this.interaction !== 'edit' && this.mode !== CanvasEditorMode.Motion) || this.pageView?.pages.isPresenting) return false;
		if (this.presentedFrame) return !!this.presentedFrame.insertionPoint(event);
		const frame = this.pageView?.pages.selectedFrame;
		if (!event || !frame) return true;
		const point = this.toDesignPoint(event);
		return point.x >= frame.x && point.y >= frame.y && point.x <= frame.x + frame.width && point.y <= frame.y + frame.height;
	}

	/** A panel can resize the viewport. Keep click insertion in the selected frame. */
	private selectedAssetFrame() {
		if (!this.selection.ids.size) return undefined;
		const entries = getCanvasShapeEntries(this.workingCopy.model.value.shapes);
		const selected = entries.find(entry => this.selection.ids.has(entry.shape.id));
		if (!selected) return undefined;
		const frame = selected.world.kind === 'frame' ? selected.world : entries.find(entry =>
			entry.world.kind === 'frame' && selected.ancestors.includes(entry.shape.id))?.world;
		return frame?.kind === 'frame' && !frame.instance && frame.component?.kind !== 'set' ? frame : undefined;
	}

	public async insertAsset(asset: CanvasInsert, event?: DragEvent): Promise<void> {
		const presentation = this.presentedFrame;
		const insertion = presentation?.insertionPoint(event);
		if (presentation && !insertion) return;
		const page = this.pageView?.pages.selectedFrame;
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
				&& !this.workingCopy.model.value.assets.find(item => item.id === target.assetId)?.versions.some(version => version.id === target.assetVersionId && version.video);
			const isCurrent = () => this.visible && !this.isDisposed && this.pageView?.pages.selectedId === page?.id && this.presentedFrame?.id === presentation?.id;
			id = await this.workingCopy.insertImageCopy(asset, replace ? { imageId: target.id, isCurrent } : slot ? { placeholderId: slot.id, isCurrent } : { ...point, frameId: page?.id ?? presentation?.id, isCurrent });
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
				const inserted = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === id);
				if (inserted) this.ensureVisible(inserted.world);
			}
		}
		this.focus();
	}

	public async importImage(): Promise<void> {
		if (this.workingCopy.isPageBased) return this.pageView?.importImage();
		return this.importMedia('image');
	}

	private async importMedia(kind: 'image' | 'video'): Promise<void> {
		if (this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.cancelGesture();
		const selected = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => this.selection.ids.has(entry.shape.id));
		const center = selected?.world.kind === 'frame' ? { x: selected.world.x + selected.world.width / 2, y: selected.world.y + selected.world.height / 2 } : this.viewportCenter();
		const id = await this.workingCopy.importMedia(center, kind);
		if (this.isDisposed) { return; }
		if (id) {
			this.select([id]);
			if (this.contributions.tools && this.tool !== CanvasTool.Select) { this.setTool(CanvasTool.Select); }
			else { this.render(); }
		}
		this.focus();
	}

	public async adoptAssetVersion(version: AssetVersion): Promise<void> {
		this.setMode(CanvasEditorMode.Design);
		this.cancelGesture();
		const id = await this.workingCopy.adoptAssetVersion(version, this.viewportCenter());
		if (this.isDisposed) { return; }
		if (id) { this.select([id]); this.render(); }
		this.focus();
	}

	public duplicateSelected(): void {
		if (this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.cancelGesture();
		const ids = this.commands.duplicate(this.selection.ids);
		if (ids.length) { this.select(ids); }
		this.render(); this.focus();
	}

	public addAutoLayout(): void {
		if (this.workingCopy.isPageBased || this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.cancelGesture();
		const id = this.commands.addAutoLayout(this.selection.ids);
		if (id) { this.select([id]); this.render(); }
		this.focus();
	}

	public createComponent(): void {
		if (this.workingCopy.isPageBased || this.workingCopy.isBusy || this.interaction !== 'edit' || this.selectedShapes.some(shape => shape.locked)) { return; }
		this.cancelGesture();
		const id = this.commands.components.create(this.selection.ids);
		if (id) { this.select([id]); this.render(); }
		this.focus();
	}

	public detachInstance(): void {
		if (this.workingCopy.isPageBased || this.workingCopy.isBusy || this.interaction !== 'edit' || !this.selectedShape || this.selectedShape.locked) { return; }
		this.cancelGesture();
		this.commands.components.detach(this.selectedShape.id);
		this.focus();
	}

	public reorderSelected(order: 'front' | 'back' | 'forward' | 'backward'): void {
		if (this.workingCopy.isBusy || this.interaction !== 'edit') { return; }
		this.cancelGesture();
		this.commands.reorder(this.selection.ids, order);
	}

	/** Layers and canvas share editing shortcuts while retaining their own navigation keys. */
	public handleLayerKeyDown(event: KeyboardEvent): boolean {
		if (event.defaultPrevented || this.workingCopy.isBusy || this.interaction !== 'edit' || this.input.isGesturing) { return false; }
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') { this.duplicateSelected(); }
		else if ((event.ctrlKey || event.metaKey) && (event.code === 'BracketLeft' || event.code === 'BracketRight' || event.key === '[' || event.key === ']')) {
			this.reorderSelected(event.code === 'BracketRight' || event.key === ']' ? event.shiftKey ? 'front' : 'forward' : event.shiftKey ? 'back' : 'backward');
		} else if (this.workingCopy.isPageBased || !this.handleDesignShortcut(event)) {
			return false;
		}
		event.preventDefault(); event.stopPropagation(); return true;
	}

	private handleDesignShortcut(event: KeyboardEvent): boolean {
		const vectorKey = event.code.startsWith('Key') ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
		const vectorAction = event.altKey && event.shiftKey ? ({
			[canvasVectorShortcutKeys.flatten]: 'vectorFlatten',
			[canvasVectorShortcutKeys.union]: 'vectorunion',
			[canvasVectorShortcutKeys.subtract]: 'vectorsubtract',
			[canvasVectorShortcutKeys.intersect]: 'vectorintersect',
			[canvasVectorShortcutKeys.exclude]: 'vectorexclude',
		} as Record<string, string>)[vectorKey] : (event.ctrlKey || event.metaKey) && event.altKey && vectorKey === canvasVectorShortcutKeys.outline
			? 'vectorOutline' : (event.ctrlKey || event.metaKey) && vectorKey === canvasVectorShortcutKeys.transform
				? event.shiftKey ? 'vectorOutline' : 'vectorFlatten' : undefined;
		if (vectorAction) { const action = this.properties.getActions().find(action => action.id === `sessions.design.${vectorAction}`); if (action?.enabled) { void action.run(); } return true; }
		if ((event.ctrlKey || event.metaKey) && event.altKey && (event.code === 'KeyK' || event.key.toLowerCase() === 'k')) { this.createComponent(); }
		else if ((event.ctrlKey || event.metaKey) && event.altKey && (event.code === 'KeyB' || event.key.toLowerCase() === 'b')) { this.detachInstance(); }
		else if (event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'a') { this.addAutoLayout(); }
		else { return false; }
		return true;
	}

	private renderShapes(): void {
		if (this.presentedFrame) {
			// The presentation owns its stage. Keep review threads live without drawing the full design board behind it.
			this.comments.update([], this.visible && !this.workingCopy.isBusy);
			this.viewChange.fire();
			return;
		}
		this.canvas.domNode.style.backgroundColor = this.pageView ? '' : this.properties.background ?? '#ffffff';
		this.fitPage();
		const scene = this.activeContribution?.getScene?.();
		const preview = (shape: CanvasShape): CanvasShape => {
			const fillPreview = this.properties.preview;
			const updated = fillPreview?.id === shape.id ? fillPreview : this.input.preview.find(preview => preview.id === shape.id) ?? shape;
			if (updated.kind !== 'frame' && updated.kind !== 'group') { return updated; } const children = updated.children.map(preview); return children.every((child, index) => child === updated.children[index]) ? updated : { ...updated, children };
		};
		const source = (scene?.shapes ?? this.visibleShapes).map(preview);
		const shapes = this.input.preview.length ? resolveCanvasConnectors(source) : source;
		const entries = getCanvasShapeEntries(shapes);
		const selected = entries.filter(entry => this.selection.ids.has(entry.shape.id));
		this.canvas.render({
			shapes,
			selectedShapes: selected.map(entry => entry.world),
			images: this.mediaPreview.getSources(this.workingCopy.model.value, version => this.workingCopy.readMedia(version)),
			draft: this.drawing.preview,
			selectionRect: this.input.selectionRect, activeContour: this.selection.contourIndex, selectedNodes: this.selection.nodeIndices,
			gradient: this.selection.editingGradient ? { paintId: this.selection.paintId, stopId: this.selection.gradientStopId } : undefined,
			blur: this.selection.editingBlur ? { effectId: this.selection.effectId, handle: this.selection.blurHandle } : undefined,
			showWidthHandles: this.selection.editingVector && this.selection.editingWidth && !selected.some(entry => this.commands.components.isInstanceChild(entry.shape.id)), selectedWidthPoints: this.selection.widthPointIds,
			showPathHandles: !this.selection.editingWidth && this.selection.editingVector && this.interaction === 'edit' && !selected.some(entry => this.commands.components.isInstanceChild(entry.shape.id)),
			scale: this.camera.scale,
			opacity: scene?.opacity,
		});
		const vectorStatus = this.selection.editingVector && this.selectedShape?.kind === 'path' ? `${this.selectedShape.id}:${this.selection.contourIndex}:${[...this.selection.nodeIndices].join(',')}:${this.selection.paintingVector}:${this.selection.editingWidth}:${[...this.selection.widthPointIds].join(',')}` : undefined;
		if (vectorStatus !== this.vectorSelectionStatus && vectorStatus) { this.messageDomNode.textContent = this.selection.editingWidth ? localize('sessions.design.widthSelection', '{0} width points selected. Drag side handles to change width, drag centers to move, or use the width fields. Delete removes width points; Escape exits vector editing.', this.selection.widthPointIds.size) : this.selection.paintingVector ? localize('sessions.design.networkPaintStatus', 'Paint regions enabled. Click a closed region to toggle its fill; Shift+B returns to node selection.') : localize('sessions.design.vectorSelection', '{0} nodes selected. Escape exits vector editing.', this.selection.nodeIndices.size); }
		this.vectorSelectionStatus = vectorStatus;
		this.text.update();
		if (this.text.editingId) { this.canvas.domNode.querySelector<SVGElement>(`[data-shape-id="${this.text.editingId}"]`)?.setAttribute('visibility', 'hidden'); }
		const showProperties = this.hasProperties;
		this.properties.domNode.inert = selected.some(entry => entry.shape.locked);
		// A properties preview changes the canvas, not the committed anchors addressed by the other editing controls.
		this.properties.update(showProperties && selected.length === 1 ? this.properties.preview ? this.selectedShape : selected[0].shape : undefined, showProperties, this.pageView?.pages.selectedFrame);
		const canComment = this.visible && this.interaction !== 'none' && !this.pageView?.pages.isPresenting && !this.workingCopy.isBusy;
		this.comments.update(canComment && (this.tool === CanvasTool.Select || this.comments.view.isReviewing) ? entries : [], canComment);
		for (const feature of this.contributions.byId.values()) feature.afterRender?.(this.camera.scale, shapes, entries);
		this.viewChange.fire();
	}

	public hitTest(point: CanvasPoint): CanvasShape | undefined {
		return hitTestCanvasShapes(this.activeContribution?.getScene?.().shapes ?? this.visibleShapes, point);
	}

	private handleContextMenu(event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
		this.cancelGesture();
		const bounds = this.canvas.domNode.getBoundingClientRect();
		const point = this.camera.toWorld({ x: event.clientX - bounds.left, y: event.clientY - bounds.top });
		const hit = this.hitTest(point);
		const shape = hit?.id === this.pageView?.pages.selectedId ? undefined : hit;
		// An empty page has its own commands. On an infinite canvas keep the multi-selection.
		if (!this.workingCopy.isBusy && (shape ? !this.selection.ids.has(shape.id) : this.pageView && this.selection.ids.size)) {
			this.select(shape ? [shape.id] : []);
			this.render();
		}
		this.showContextMenu({ x: event.clientX, y: event.clientY, targetWindow: this.domNode.ownerDocument.defaultView! });
	}

	public showContextMenu(anchor: ContextMenuAnchor, restoreFocus: () => void = () => this.focus()): void {
		this.cancelGesture();
		this.focus();
		this.contextMenu.show({ anchor, actions: this.getContextMenuActions(), restoreFocus, autoSelectFirstItem: isElement(anchor) });
	}

	private getContextMenuActions(): readonly IAction[] {
		const page = this.workingCopy.isPageBased;
		const selected = this.selectedShape;
		const selectionActions = selected ? [...this.contributions.byId.values()].flatMap(feature => feature.getSelectionActions?.(selected) ?? []) : [];
		// Pages own object commands through ArtifactContext and share the image library action.
		if (page && this.selection.ids.size) return selected?.kind === 'image' ? selectionActions : [];
		const shapes = this.workingCopy.model.value.shapes;
		const history = [
			this.action('undo', localize('sessions.design.undo', 'Undo'), () => this.undo(), !this.workingCopy.isBusy && this.workingCopy.model.canUndo),
			this.action('redo', localize('sessions.design.redo', 'Redo'), () => this.redo(), !this.workingCopy.isBusy && this.workingCopy.model.canRedo),
		];
		const selectAll = this.action('selectAll', localize('sessions.design.selectAll', 'Select all'), () => this.selectAll(), !this.workingCopy.isBusy && this.editableShapes.length > 0);
		const files = [
			this.action('importImage', localize('sessions.design.importImage', 'Import image'), () => this.importImage(), !this.workingCopy.isBusy && this.interaction === 'edit'),
			...(this.contributions.tools?.getDocumentActions?.() ?? []),
			this.action('export', localize('sessions.design.export', 'Export SVG'), () => this.runFileOperation(() => this.workingCopy.exportDocument()), !this.workingCopy.isBusy && shapes.length > 0),
			...(!page && !this.workingCopy.artifactKind ? [this.action('open', localize('sessions.design.open', 'Open design'), () => this.runFileOperation(() => this.workingCopy.openDocument()), !this.workingCopy.isBusy)] : []),
			...(this.workingCopy.needsSaveRetry ? [this.action('retrySave', localize('sessions.design.retrySave', 'Retry saving'), () => this.workingCopy.flushAutoSave(), !this.workingCopy.isRestoring)] : []),
			...(this.workingCopy.automaticallySaves ? [this.action('saveCopy', this.workingCopy.copyTitle.value, () => this.runFileOperation(() => this.workingCopy.saveCopy()), !this.workingCopy.isBusy)] : []),
		];
		if (page) return [...history, new Separator(), selectAll, new Separator(), ...files];

		return [
			...history,
			new Separator(),
			this.action('delete', localize('sessions.design.delete', 'Delete'), () => this.deleteSelected(), !this.workingCopy.isBusy && this.selection.ids.size > 0),
			selectAll,
			this.action('duplicate', localize('sessions.design.duplicate', 'Duplicate'), () => this.duplicateSelected(), !this.workingCopy.isBusy && this.selection.ids.size > 0),
			...selectionActions,
			this.action('bringToFront', localize('sessions.design.bringToFront', 'Bring to front'), () => this.reorderSelected('front'), !this.workingCopy.isBusy && this.selection.ids.size > 0),
			this.action('sendToBack', localize('sessions.design.sendToBack', 'Send to back'), () => this.reorderSelected('back'), !this.workingCopy.isBusy && this.selection.ids.size > 0),
			this.action('addAutoLayout', localize('sessions.design.addAutoLayout', 'Add auto layout'), () => this.addAutoLayout(), !this.workingCopy.isBusy && this.commands.canAddAutoLayout(this.selection.ids)),
			this.action('group', localize('sessions.design.group', 'Group'), () => this.groupSelected(), !this.workingCopy.isBusy && this.commands.canGroup(this.selection.ids)),
			this.action('createComponent', localize('sessions.design.createComponent', 'Create component'), () => this.createComponent(), !this.workingCopy.isBusy && this.commands.components.canCreate(this.selection.ids)),
			this.action('detachInstance', localize('sessions.design.detachInstance', 'Detach instance'), () => this.detachInstance(), !this.workingCopy.isBusy && selected?.kind === 'frame' && !!selected.instance && !this.commands.components.isInstanceChild(selected.id)),
			this.action('ungroup', localize('sessions.design.ungroup', 'Ungroup'), () => this.ungroupSelected(), !this.workingCopy.isBusy && selected?.kind === 'group' && !selected.motion),
			...this.properties.getActions(),
			new Separator(),
			this.action('addFrame', localize('sessions.design.addFrame', 'Add frame (F)'), () => this.addFrame(), !this.workingCopy.isBusy && this.interaction === 'edit'),
			...files,
		];
	}

	private render(): void {
		this.renderShapes();
		const shapes = this.visibleShapes;
		const selected = this.selectedShape;
		this.editorActions?.update(this.tool, this.mode, this.workingCopy.isBusy);
		for (const feature of this.contributions.byId.values()) feature.updateSelection?.(selected, this.workingCopy.isBusy);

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
			else if (shape.kind === 'path') { content += '\n' + localize('sessions.design.pathDescription', '{0} nodes; closed: {1}', shape.network?.vertices.length ?? shape.nodes.length, shape.closed ? localize('sessions.design.yes', 'Yes') : localize('sessions.design.no', 'No')); }
			if (shape.kind === 'image') { content += '\n' + this.workingCopy.model.value.assets.find(asset => asset.id === shape.assetId)!.name; }
			if (shape.kind === 'group' || shape.kind === 'frame') { content += '\n' + shape.children.map(describe).join('\n'); }
			if (canvasEffects(shape).length) { content += '\n' + localize('sessions.design.effectsReview', 'Effects: {0}', canvasEffects(shape).map(describeCanvasEffect).join('; ')); }
			for (const feature of this.contributions.byId.values()) {
				const detail = feature.describeShape?.(shape);
				if (detail) content += '\n' + detail;
			}
			return content;
		};
		this.contentDomNode.textContent = shapes.length === 0 ? localize('sessions.design.empty', 'The design document is empty.') : shapes.map(describe).join('\n');
		const resources = this.commands.resources.value;
		if (resources.collections.length || resources.styles.length || resources.libraries.length) { this.contentDomNode.textContent += '\n' + localize('sessions.design.resourceDescription', 'Variables: {0}. Styles: {1}. Libraries: {2}.', resources.variables.map(variable => variable.name).join(', '), resources.styles.map(style => style.name).join(', '), resources.libraries.map(library => library.name).join(', ')); }
		this.domNode.classList.toggle('dirty', this.workingCopy.isDirty);
	}

	private cancelGesture(): void { this.input.cancelGesture(); }

	public deleteSelected(): void {
		if (this.workingCopy.isBusy) { return; }
		this.cancelGesture();
		this.commands.removeShapes(this.selection.ids);
		this.focus();
	}

	private groupSelected(): void {
		if (this.workingCopy.isBusy) { return; }
		this.cancelGesture();
		const id = this.commands.group(this.selection.ids);
		if (id) { this.select([id]); this.render(); }
		this.focus();
	}

	private ungroupSelected(): void {
		if (this.workingCopy.isBusy || this.selectedShape?.kind !== 'group' || this.selectedShape.motion) { return; }
		this.cancelGesture();
		this.select(this.commands.ungroup(this.selectedShape.id));
		this.render(); this.focus();
	}


	private handleBlurKeyDown(event: KeyboardEvent): boolean {
		if (!this.selection.editingBlur) { return false; }
		if (event.key === 'Escape') {
			this.cancelGesture();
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
		if (event.target === this.domNode) { this.canvas.setFocused(true); }
		if (event.defaultPrevented || event.target !== this.domNode) { return; }
		if (event.key === 'Escape' && this.properties.preview) { this.properties.cancel(); this.render(); event.preventDefault(); return; }
		if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
			event.preventDefault();
			this.showContextMenu(this.canvas.domNode);
			return;
		}
		if (this.workingCopy.isBusy || this.interaction === 'none') { return; }
		if (this.pageView && ['Enter', 'F2', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)
			&& this.selection.ids.size && this.selectedShapes.some(shape => shape.locked)) {
			event.preventDefault();
			return;
		}
		if (this.handleBlurKeyDown(event)) { return; }
		if (event.key === 'Enter' && this.properties.preview) { const apply = this.properties.getActions().find(action => action.id === 'sessions.design.offsetApply' && action.enabled); if (apply) { void apply.run(); event.preventDefault(); return; } }
		if (this.selection.editingWidth && this.selectedShape?.kind === 'path' && ['Delete', 'Backspace'].includes(event.key) && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const path = this.selectedShape; this.commands.vector.update({ ...path, widthPoints: path.widthPoints?.filter(point => !this.selection.widthPointIds.has(point.id)) }); this.selection.widthPointIds.clear(); this.render(); event.preventDefault(); return;
		}
		if ((event.key === 'Enter' || event.key === 'F2') && this.selectedShapes.length === 1 && this.selectedShapes[0].kind === 'text') { event.preventDefault(); this.text.edit(this.selectedShapes[0].id); return; }
		if (event.shiftKey && event.code === canvasVectorShortcutKeys.paintRegions && this.selection.editingVector && this.selectedShape?.kind === 'path' && this.selectedShape.network) { this.selection.paintingVector = !this.selection.paintingVector; this.render(); event.preventDefault(); return; }
		if (this.selection.editingGradient && this.selectedShape && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const shape = this.selectedShape, paints = canvasPaints(shape), paint = paints.find(paint => paint.id === this.selection.paintId) ?? paints[0];
			if (paint && paint.type !== 'solid') {
				const stop = paint.stops.find(stop => stop.id === this.selection.gradientStopId) ?? paint.stops[0];
				if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) { const delta = (event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 1) * (event.shiftKey ? .1 : .01); this.commands.updateShape({ ...shape, fills: paints.map(value => value.id === paint.id ? { ...paint, stops: paint.stops.map(value => value.id === stop.id ? { ...value, position: Math.max(0, Math.min(1, value.position + delta)) } : value).sort((a, b) => a.position - b.position) } : value) }); event.preventDefault(); return; }
				if (event.key === 'Delete' || event.key === 'Backspace') { if (paint.stops.length > 2) { this.commands.updateShape({ ...shape, fills: paints.map(value => value.id === paint.id ? { ...paint, stops: paint.stops.filter(value => value.id !== stop.id) } : value) }); this.selection.gradientStopId = undefined; } event.preventDefault(); return; }
			}
		}
		if (event.key === 'Escape' && this.selection.editingGradient) { this.selection.editingGradient = false; this.render(); event.preventDefault(); return; }
		if (event.key === 'Escape' && this.selection.editingVector) { this.selection.editingVector = false; this.selection.paintingVector = false; this.selection.editingWidth = false; this.announceSelection(); this.render(); event.preventDefault(); return; }
		if (!this.workingCopy.isPageBased && event.key === 'Enter' && this.selectedShape?.kind === 'path' && !this.selectedShape.connector && !this.commands.components.isInstanceChild(this.selectedShape.id)) { this.selection.editingVector = !this.selection.editingVector; this.announceSelection(); this.render(); event.preventDefault(); return; }
		if (event.key === 'Escape') { this.cancelGesture(); this.select([]); this.render(); event.preventDefault(); return; }
		if (this.input.isGesturing) { return; }

		if (this.handleLayerKeyDown(event)) { return; }
		if (this.workingCopy.isPageBased && event.altKey) return;
		if (event.ctrlKey || event.metaKey) {
			if (event.key.toLowerCase() === 'a') { this.selectAll(); event.preventDefault(); }
			return;
		}
		const shapes = this.selectedShapes;
		const distance = event.shiftKey ? 10 : 1;
		const directions: Record<string, CanvasPoint> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
		const direction = directions[event.key];
		if (this.selection.editingVector && this.selectedShape?.kind === 'path' && !this.commands.components.isInstanceChild(this.selectedShape.id) && (direction || ['Delete', 'Backspace'].includes(event.key))) {
			const path = this.selectedShape;
			if (direction) {
				const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
				const angle = -placed.rotation * Math.PI / 180;
				this.commands.vector.editContour(path, this.selection.contourIndex, contour => ({ ...contour, nodes: contour.nodes.map((node, index) => this.selection.nodeIndices.has(index) ? moveCanvasPathNode(node, 'anchor', { x: node.x + (direction.x * Math.cos(angle) - direction.y * Math.sin(angle)) * distance / placed.width, y: node.y + (direction.x * Math.sin(angle) + direction.y * Math.cos(angle)) * distance / placed.height }, path.width, path.height) : node) }));
			} else if (event.shiftKey) { this.commands.vector.healNodes(path, this.selection.contourIndex, this.selection.nodeIndices); this.selection.selectNode(0, 0); this.render(); }
			else { this.commands.vector.removeNodes(path, this.selection.contourIndex, this.selection.nodeIndices); }
			event.preventDefault(); return;
		}
		if (direction) {
			if (shapes.length) {
				const entries = getCanvasShapeEntries(this.workingCopy.model.value.shapes);
				this.commands.updateShapes(shapes.map(shape => {
					const entry = entries.find(entry => entry.shape.id === shape.id)!;
					const radians = -(entry.world.rotation - shape.rotation) * Math.PI / 180;
					const step = distance / entry.parentScale;
					return { ...shape, x: shape.x + (direction.x * Math.cos(radians) - direction.y * Math.sin(radians)) * step, y: shape.y + (direction.x * Math.sin(radians) + direction.y * Math.cos(radians)) * step };
				}));
			}
			else if (!this.pageView) { this.camera.panBy(-direction.x * KEYBOARD_PAN_DISTANCE, -direction.y * KEYBOARD_PAN_DISTANCE); this.applyTransform(); }
		} else {
			// Leave registered shortcuts to the workbench resolver, including user overrides.
			if (this.contributions.tools?.registeredToolKeys?.has(event.key.toLowerCase())) { return; }
			const key = event.key.toLowerCase();
			switch (key) {
				case canvasShortcutKeys.importImage: void this.importImage(); break;
				case canvasShortcutKeys.selectTool: this.setTool(CanvasTool.Select); break;
				case canvasShortcutKeys.addToSelection: {
					const shapes = getCanvasShapeEntries(this.editableShapes).map(entry => entry.shape);
					const next = shapes.find(shape => !this.selection.ids.has(shape.id));
					if (next) { this.selection.add(next.id); this.announceSelection(); this.render(); }
					break;
				}
				case 'delete': case 'backspace': this.deleteSelected(); break;
				case 'tab': {
					const shapes = getCanvasShapeEntries(this.editableShapes).map(entry => entry.shape);
					const index = shapes.findIndex(item => item.id === this.selectedShapes.at(-1)?.id);
					const next = index + (event.shiftKey ? -1 : 1);
					if (next < 0 || next >= shapes.length) { return; }
					this.select([shapes[next].id]);
					this.render();
					break;
				}
				default:
					if (this.workingCopy.isPageBased || !this.handleDesignToolKey(key)) return;
			}
		}
		event.preventDefault();
	}

	private handleDesignToolKey(key: string): boolean {
		switch (key) {
			case canvasShortcutKeys.addFrame: this.addFrame(); break;
			case canvasShortcutKeys.handTool: this.setTool(CanvasTool.Hand); break;
			case canvasShortcutKeys.addRectangle: this.addShape('rectangle'); break;
			case canvasShortcutKeys.addEllipse: this.addShape('ellipse'); break;
			case canvasShortcutKeys.textTool: this.setTool(CanvasTool.Text); break;
			case canvasShortcutKeys.penTool: this.setTool(CanvasTool.Pen); break;
			case canvasShortcutKeys.group: this.groupSelected(); break;
			case canvasShortcutKeys.ungroup: this.ungroupSelected(); break;
			case canvasShortcutKeys.zoomIn: case canvasShortcutKeys.zoomInAlternate: this.zoomAtCenter(KEYBOARD_ZOOM_FACTOR); break;
			case canvasShortcutKeys.zoomOut: case canvasShortcutKeys.zoomOutAlternate: this.zoomAtCenter(1 / KEYBOARD_ZOOM_FACTOR); break;
			case canvasShortcutKeys.resetZoom: this.camera.reset(); this.applyTransform(); break;
			default: return false;
		}
		return true;
	}

	private zoomAtCenter(factor: number): void {
		if (this.pageView) { return; }
		this.camera.zoomAt({ x: this.dimension.width / 2, y: this.canvas.domNode.clientHeight / 2 }, factor);
		this.applyTransform();
	}

	private applyTransform(): void {
		this.canvas.applyTransform(this.camera);
		this.renderShapes();
	}

	private async runFileOperation(operation: () => Promise<unknown>): Promise<void> {
		this.cancelGesture();
		await operation();
		if (!this.isDisposed) { this.focus(); }
	}

	public async saveDocument(): Promise<boolean> {
		this.cancelGesture();
		const saved = await this.workingCopy.saveDocument();
		if (!this.isDisposed) { this.focus(); }
		return saved;
	}
}
