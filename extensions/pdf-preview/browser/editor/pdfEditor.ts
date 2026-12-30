import { Action, AnchorAlignment, AnchorPosition, Delayer, DisposableStore, type Icon, KeyCode, KeyMod, Lxicon, MutableDisposable, RunOnceScheduler, basename, clamp, isCancellationError, layout2d, toDisposable } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import { type PdfAnnotationEdit, type PdfDestination, type PdfPage, type PdfPoint, type PdfRect, type PdfRegionRaster, parsePdfDestination } from '../../../../sdk/builtin-editor/pdf.js';
import { ConfigurationTarget, IConfigurationService, IContextKeyService, IContextMenuService, IInstantiationService, ILogService, INotificationService, IStorageService, IThemeService, KeybindingWeight, KeybindingsRegistry, RawContextKey, WorkbenchToolBar, defaultButtonStyles } from '../../../../sdk/builtin-editor/services.js';
import { AnimationFrameScheduler, Button, ButtonActionViewItem, type IDimension, ModifierKeyEmitter, MouseWheelClassifier, PixelRatio, ScrollableElement, StandardWheelEvent, ZoomAnchor, addDisposableListener, getActiveElement, getWindow, getWindowIcon, h, isChrome, isEditableElement, isHTMLElement, observeElementSize, status } from '../../../../sdk/builtin-editor/ui.js';
import { CopyActionViewItem, EditorPane, type IEditorOptions, type IEditorPaneWithViewState, RedoCommand, UndoCommand, registerResourceEditorAccessibility } from '../../../../sdk/builtin-editor/workbench.js';
import { PdfDocumentModel, type PdfAnnotationPatch, type IPdfEditorInput } from '../pdfDocumentModel.js';
import { IPdfWorkingCopyService } from '../pdfWorkingCopyService.js';
import { PdfPageView } from '../pdfPageView.js';
import { PdfRasterWorkerClient } from '../pdfRasterWorkerClient.js';
import { PdfAnnotations, isReviewAnnotation } from '../annotations/pdfAnnotations.js';
import { PdfNavigation } from '../navigation/pdfNavigation.js';
import { PdfTools } from '../tools/pdfTools.js';
import { PdfContinuousView } from '../pdfContinuousView.js';
import { getPdfRasterDimension, getPdfVisibleBounds, pdfRasterEncloses, pdfRasterIntersects, type PdfRasterDetail, type PdfZoomProjection } from '../pdfRasterDetail.js';
import { PdfSelectionActions, type PdfSelectionActionsHost } from '../pdfSelectionActions.js';
import { PdfScrollMode, pdfScrollModeSetting } from '../pdfConfiguration.js';
import { PdfEditorLayout } from './layout.js';
import { PdfFind } from './pdfFind.js';
import { createPdfToolbar } from './toolbar.js';
import './media/pdfEditor.css';

type PdfTool = 'ink' | 'eraser' | 'text';
type PdfZoom = 'page' | 'width' | number;
type PdfScrollPosition = { readonly left: number; readonly top: number; };
type PdfDetailRequest = { readonly view: PdfPageView; readonly page: PdfPage; readonly detail: PdfRasterDetail; };
type PdfDetailOperation = PdfDetailRequest & { readonly controller: AbortController; };

const pdfEditorFocus = new RawContextKey<boolean>('sessions.pdfEditorFocus', false);
const initialRasterDimension = 1600;
const maximumRasterDimension = 2048;
const rasterRefreshInterval = 64;
const zoomRasterRefreshInterval = 24;
const wheelGestureInterval = 50;
const fastScrollPixelsPerMillisecond = 2.5;

/** aspdf's Agent Window reader. Native PDF state is a derived snapshot of its working copy. */
export class PdfEditor extends EditorPane implements IEditorPaneWithViewState {
	public readonly viewStateTypeId = 'sessions.pdfPreview';
	private readonly inputLifetime = this._register(new MutableDisposable<DisposableStore>());
	private readonly pageLifetime = this._register(new MutableDisposable<DisposableStore>());
	private readonly continuousLifetime = this._register(new MutableDisposable<DisposableStore>());
	private readonly rasterWorker = this._register(new PdfRasterWorkerClient());
	private continuous: PdfContinuousView | undefined;
	private pagedView!: PdfPageView;
	private activeView!: PdfPageView;
	private readingArea!: HTMLElement;
	private editorLayout!: PdfEditorLayout;
	private navigation!: PdfNavigation;
	private navigationAction!: Action;
	private scrollMode = PdfScrollMode.Paged;
	private pendingViewState = false;
	private pendingCitation: PdfDestination | undefined;
	private citationCheck: AbortController | undefined;
	private find!: PdfFind;
	private findAction!: Action;
	private toolsAction!: Action;
	private readonly tools = this._register(new MutableDisposable<PdfTools>());
	private documentContent!: HTMLElement;
	private viewCreated = false;
	private element!: HTMLElement;
	private surface!: HTMLElement;
	private pageScroll!: ScrollableElement;
	private annotations!: PdfAnnotations;
	private commentsAction!: Action;
	private stage!: HTMLElement;
	private progress!: HTMLElement;
	private pageInput!: HTMLInputElement;
	private pageCount!: HTMLElement;
	private previous!: Action;
	private next!: Action;
	private saveAction!: Action;
	private highlightAction!: Action;
	private noteAction!: Action;
	private selectionPopup!: HTMLElement;
	private selectionLayout!: AnimationFrameScheduler;
	private selectionActions!: PdfSelectionActions;
	private selectingText = false;
	private selectionDismissed = false;
	private inkAction!: Action;
	private eraserAction!: Action;
	private textAction!: Action;
	private fitAction!: Action;
	private scrollModeAction!: Action;
	private readonly scrollModeActions: Action[] = [];
	private zoom: PdfZoom = 'page';
	private wheelZoomFrame!: AnimationFrameScheduler;
	private wheelZoom: { scale: number; readonly x: ZoomAnchor; readonly y: ZoomAnchor; readonly viewport: DOMRect; readonly scroll: PdfScrollPosition; } | undefined;
	private wheelScrollPosition: { readonly exact: PdfScrollPosition; readonly measured: PdfScrollPosition; } | undefined;
	private continuousWheelZoom: { scale: number; x: number; y: number; } | undefined;
	private wheelNavigation: { time: number; readonly direction: number; distance: number; turned: boolean; } | undefined;
	private tool: PdfTool | undefined;
	private stroke: PdfPoint[] | undefined;
	private strokePreview: SVGPolylineElement | undefined;
	private pointerId: number | undefined;
	private keyboardPoint: PdfPoint = { x: 0.5, y: 0.5 };
	private readonly eraseLifetime = this._register(new MutableDisposable<DisposableStore>());
	private readonly textLifetime = this._register(new MutableDisposable<DisposableStore>());
	private model: PdfDocumentModel | undefined;
	private discardOnClose = false;
	private displayedPage: PdfPage | undefined;
	private renderedDimension = initialRasterDimension;
	private pageRender: { readonly controller: AbortController; readonly refinement: boolean; readonly scrollBeforeTurn: { left: number; top: number; }; } | undefined;
	private pagePaint: Promise<void> | undefined;
	private readonly pageTurnDelay = this._register(new Delayer<void>(90));
	private readonly zoomRefinement = this._register(new RunOnceScheduler(() => this.scheduleRasterRefinement(), 160));
	private readonly wheelRasterSettle = this._register(new RunOnceScheduler(() => {
		this.flushWheelZoom();
		this.continuous?.settleWheelZoom();
		if (this.wheelRasterFocus?.slowPinch) { this.batchZoomDetails = 'settledPinch'; }
		this.wheelRasterFocus = undefined;
		this.wheelScrollPosition = undefined;
		this.rasterRefreshDelay.cancel();
		this.nextRasterRefresh = 0;
		this.scheduleRasterRefinement();
	}, 90));
	private batchZoomDetails: boolean | 'settledPinch' = false;
	private wheelRasterFocus: (PdfPoint & { readonly direction: PdfZoomProjection['direction']; readonly slowPinch: boolean; }) | undefined;
	private readonly scrollSettle = this._register(new RunOnceScheduler(() => {
		const fast = this.readingScroll?.fast;
		this.finishReadingScroll();
		if (this.model?.maximumRegionDimension) {
			// A fling suspends tile rendering. Resume it at the landing position.
			if (fast && !this.wheelRasterFocus) {
				this.rasterRefreshDelay.cancel();
				this.nextRasterRefresh = 0;
			}
			this.scheduleRasterRefinement();
		}
	}, 90));
	private readonly rasterRefreshDelay = this._register(new RunOnceScheduler(() => this.rasterRefinementFrame.schedule(), rasterRefreshInterval));
	private rasterRefinementFrame!: AnimationFrameScheduler;
	private nextRasterRefresh = 0;
	private regionLatency = 0;
	private readingScroll: { readonly viewport: HTMLElement; readonly left: number; readonly top: number; readonly time: number; readonly fast: boolean; readonly verticalVelocity: number; } | undefined;
	private pendingDetails: PdfDetailRequest[] = [];
	private detailRequest: PdfDetailOperation | undefined;
	private detailPaint: { readonly operation: PdfDetailOperation; readonly ready: Promise<void>; } | undefined;
	private pageNumber = 1;
	private busy = false;
	private savedPage = 1;
	public get workingCopy(): PdfDocumentModel | undefined { return this.model; }

	constructor(
		public readonly id: string,
		@IPdfWorkingCopyService private readonly workingCopies: IPdfWorkingCopyService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ILogService private readonly logService: ILogService,
		@INotificationService private readonly notifications: INotificationService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) { super(id, theme, storage); }

	public override create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		this.element = h(document, 'section', { className: 'ash-sessions-pdf-preview' });
		this._register(toDisposable(() => this.element.remove()));
		const controls = h(document, 'div', { className: 'ash-editor-pane-toolbar ash-sessions-pdf-controls', attributes: { role: 'group', 'aria-label': localize('sessions.pdfPreview.controls', 'PDF controls') } });
		this._register(observeElementSize(controls, ({ width }) => controls.classList.toggle('narrow', width < 680)));
		const navigationLabel = localize('sessions.pdfPreview.pageNavigation', 'PDF page navigation');
		const content = this.documentContent = h(document, 'div', { className: 'ash-sessions-pdf-content' });
		this.readingArea = h(document, 'div', { className: 'ash-sessions-pdf-reading-area' });
		this.editorLayout = this._register(this.instantiation.createInstance(PdfEditorLayout,
			content, this.readingArea, navigationLabel, () => this.annotations.layout(),
		));
		const { navigationSidebar, annotationSidebar } = this.editorLayout;
		this.navigation = this._register(new PdfNavigation(navigationSidebar, navigationLabel,
			(number, signal) => this.model!.renderThumbnail(number, signal),
			signal => this.model!.readOutline(signal),
			number => {
				if (number !== this.pageNumber) { void this.showPage(number); }
			},
			target => { void this.showPage(target.page, { scrollTarget: target.top ?? 0 }); },
			message => this.notifications.error(message),
		));
		this._register(navigationSidebar.onDidChangeVisibility(visible => {
			const page = this.displayedPage;
			if (visible && page) { this.navigation.setPage(page.page, page.pageCount); }
		}));
		const navigation = h(document, 'div', { className: 'ash-sessions-pdf-navigation' });
		controls.append(navigation);
		this.navigationAction = this.action('navigation', navigationLabel, Lxicon.listUnordered,
			() => this.editorLayout.setSideVisible('left', !navigationSidebar.visible), false);
		this.navigationAction.enabled = false;
		this.previous = this.action('previous', localize('sessions.pdfPreview.previous', 'Previous page'), Lxicon.chevronLeft, () => this.showPage(this.pageNumber - 1), false);
		this._register(createPdfToolbar(navigation, this.contextMenus, [this.navigationAction, this.previous], {
			ariaLabel: navigationLabel,
			tabNavigation: 'each-action',
			sidebarToggle: { action: this.navigationAction, sidebar: navigationSidebar },
		}));
		const pages = h(document, 'div', { className: 'ash-sessions-pdf-pagination' });
		this.pageInput = h(document, 'input', { className: 'ash-sessions-pdf-page-number', properties: { type: 'text', inputMode: 'numeric', value: '1' }, attributes: { 'aria-label': localize('sessions.pdfPreview.pageNumber', 'Page number') } });
		this.pageCount = h(document, 'span', { properties: { textContent: '/–' }, attributes: { 'aria-hidden': 'true' } });
		pages.append(this.pageInput, this.pageCount);
		navigation.append(pages);
		const commitPage = () => {
			const value = this.pageInput.value.trim();
			const number = Number(value);
			if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > (this.displayedPage?.pageCount ?? 0)) {
				this.pageInput.value = String(this.pageNumber);
				status(localize('sessions.pdfPreview.invalidPage', 'Enter a page number between 1 and {0}.', this.displayedPage?.pageCount ?? 1));
				return;
			}
			if (number !== this.pageNumber) { void this.showPage(number); }
		};
		this._register(addDisposableListener(this.pageInput, 'change', commitPage));
		this._register(addDisposableListener(this.pageInput, 'keydown', event => {
			if (event.key === 'Enter') { event.preventDefault(); commitPage(); }
			if (event.key === 'Escape') { event.preventDefault(); this.pageInput.value = String(this.pageNumber); this.pageInput.select(); }
		}));
		this.next = this.action('next', localize('sessions.pdfPreview.next', 'Next page'), Lxicon.chevronRight, () => this.showPage(this.pageNumber + 1), false);
		this._register(createPdfToolbar(navigation, this.contextMenus, [this.next], {
			ariaLabel: localize('sessions.pdfPreview.next', 'Next page'),
		}));
		this.highlightAction = this.action('highlight', localize('sessions.pdfPreview.highlight', 'Highlight selection'), Lxicon.editLine, () => this.highlight(this.annotations.noteText));
		this.noteAction = this.action('note', localize('sessions.pdfPreview.addNote', 'Add note'), getWindowIcon(document, Lxicon.comment, Lxicon.note), () => this.edit({ kind: 'note', bounds: { x: 0.05, y: 0.05, width: 0.04, height: 0.04 }, contents: this.annotations.noteText }));
		this.inkAction = this.action('ink', localize('sessions.pdfPreview.draw', 'Draw'), getWindowIcon(document, Lxicon.pen, Lxicon.editWrite), () => this.selectTool('ink'));
		this.eraserAction = this.action('eraser', localize('sessions.pdfPreview.erase', 'Erase highlights and drawings'), getWindowIcon(document, Lxicon.clearAll, Lxicon.eraser), () => this.selectTool('eraser'));
		this.textAction = this.action('text', localize('sessions.pdfPreview.addText', 'Add text box'), Lxicon.text, () => this.selectTool('text'));
		const markup = h(document, 'div', { className: 'ash-sessions-pdf-markup' });
		this._register(createPdfToolbar(markup, this.contextMenus, [this.noteAction, this.highlightAction, this.inkAction, this.eraserAction, this.textAction], {
			ariaLabel: localize('sessions.pdfPreview.annotations', 'PDF annotations'),
		}));
		controls.append(markup);
		this.fitAction = this.action('fit', localize('sessions.pdfPreview.fitPage', 'Fit page'), Lxicon.screenNormal, () => this.setZoom(this.zoom === 'page' ? 'width' : 'page'), false);
		this.scrollModeAction = this.action('scrollMode', localize('sessions.pdfPreview.scrollMode', 'Scroll mode'), Lxicon.file, () => undefined, false);
		for (const [mode, label, icon] of [
			[PdfScrollMode.Continuous, localize('sessions.pdfPreview.continuous', 'Continuous scrolling'), Lxicon.files],
			[PdfScrollMode.Paged, localize('sessions.pdfPreview.paged', 'Page scrolling'), Lxicon.file],
		] as const) {
			this.scrollModeActions.push(this.action(mode, label, icon, async () => {
				try { await this.configuration.updateValue(pdfScrollModeSetting, mode, ConfigurationTarget.USER_LOCAL); }
				catch (error) { this.showError(error); }
			}, false));
		}
		this.saveAction = this.action('save', localize('sessions.pdfPreview.save', 'Save changes'), Lxicon.save, () => this.saveFromEditor(), false);
		this.findAction = this.action('find', localize('sessions.pdfPreview.find', 'Find in PDF'), Lxicon.search, () => this.showFind(), false);
		this.toolsAction = this.action('tools', localize('sessions.pdfPreview.tools.title', 'PDF tools'), getWindowIcon(document, Lxicon.layout, Lxicon.layoutGrid), () => this.toggleTools(), false);
		this.commentsAction = this.action('comments', localize('sessions.pdfPreview.comments', 'PDF comments'), getWindowIcon(document, Lxicon.commentDiscussion, Lxicon.commentSession),
			() => this.editorLayout.setSideVisible('right', !annotationSidebar.visible), false);
		this.commentsAction.enabled = false;
		const documentActions = h(document, 'div', { className: 'ash-sessions-pdf-document-actions' });
		this._register(createPdfToolbar(documentActions, this.contextMenus, [this.findAction, this.toolsAction, this.fitAction, this.scrollModeAction, this.saveAction, this.commentsAction], {
			ariaLabel: localize('sessions.pdfPreview.documentActions', 'PDF document actions'),
			sidebarToggle: { action: this.commentsAction, sidebar: annotationSidebar },
			scrollMode: { action: this.scrollModeAction, choices: this.scrollModeActions },
		}));
		controls.append(documentActions);
		this.progress = h(document, 'span', { className: 'ash-sessions-pdf-status', attributes: { role: 'status' } });
		this.pageScroll = this._register(new ScrollableElement(this.readingArea, {
			direction: 'both', vertical: 'auto', horizontal: 'auto',
			ariaLabel: localize('sessions.pdfPreview.documentPage', 'PDF page'),
			handleMouseWheel: false,
		}));
		this.surface = this.pageScroll.element;
		this.surface.classList.add('ash-sessions-pdf-page');
		for (const keybinding of [KeyMod.CtrlCmd | KeyCode.KeyF, KeyCode.F3, KeyMod.Shift | KeyCode.F3]) {
			this._register(KeybindingsRegistry.registerKeybindingPassThrough({ keybinding, when: pdfEditorFocus.isEqualTo(true), priority: KeybindingWeight.WorkbenchContrib + 10 }));
		}
		for (const key of [KeyCode.Equal, KeyMod.Shift | KeyCode.Equal, KeyCode.Minus, KeyCode.NumpadAdd, KeyCode.NumpadSubtract, KeyCode.Digit0]) {
			for (const modifier of [KeyMod.CtrlCmd, KeyMod.WinCtrl]) {
				this._register(KeybindingsRegistry.registerKeybindingPassThrough({ keybinding: modifier | key, when: pdfEditorFocus.isEqualTo(true), priority: KeybindingWeight.WorkbenchContrib + 10 }));
			}
		}
		this.wheelZoomFrame = this._register(new AnimationFrameScheduler(getWindow(this.surface), () => this.flushWheelZoom()));
		this.rasterRefinementFrame = this._register(new AnimationFrameScheduler(getWindow(this.surface), () => {
			this.refineRaster();
			this.continuous?.resumePagePrefetch();
		}));
		const modifierKeys = ModifierKeyEmitter.getInstance(getWindow(this.readingArea));
		const wheelClassifier = new MouseWheelClassifier();
		let wheelGesture: { readonly zoom: boolean; time: number; } | undefined;
		// Consume modified input before the shared scroll owner or Chromium handles it.
		this._register(addDisposableListener(this.readingArea, 'wheel', event => {
			const viewport = this.continuous?.viewport ?? this.pageScroll.scrollableElement;
			const wheel = new StandardWheelEvent(event, event.deltaMode === WheelEvent.DOM_DELTA_PAGE
				? { pageWidth: viewport.clientWidth, pageHeight: viewport.clientHeight } : undefined);
			const modified = event.ctrlKey || event.metaKey;
			// Chromium encodes a touchpad pinch as Ctrl+pixel-wheel, independently of the physical key.
			const pinch = isChrome && event.isTrusted && event.ctrlKey && !event.metaKey && !modifierKeys.keyStatus.ctrlKey
				&& event.deltaMode === WheelEvent.DOM_DELTA_PIXEL;
			let continuous = false;
			let zoom = modified;
			if (event.isTrusted && !pinch && (wheel.deltaX !== 0 || wheel.deltaY !== 0)) {
				wheelClassifier.acceptStandardWheelEvent(wheel);
				continuous = !wheelClassifier.isPhysicalMouseWheel();
				if (!continuous) {
					wheelGesture = undefined;
				} else {
					// A modifier pressed during scroll momentum does not turn it into zoom.
					if (wheelGesture && event.timeStamp - wheelGesture.time <= wheelGestureInterval) {
						zoom = wheelGesture.zoom;
						wheelGesture.time = event.timeStamp;
					} else {
						wheelGesture = { zoom, time: event.timeStamp };
					}
				}
			} else if (pinch) {
				wheelGesture = undefined;
			}
			if (!zoom && !modified) {
				this.flushWheelZoom();
				this.continuous?.commitWheelZoom();
				this.wheelScrollPosition = undefined;
				this.handlePageWheel(wheel);
				return;
			}
			this.wheelNavigation = undefined;
			wheel.stop();
			if (zoom && !this.busy && !this.stroke && wheel.deltaY !== 0) {
				this.queueWheelZoom(wheel, pinch ? 'pinch' : continuous ? 'continuous' : 'wheel');
			}
		}, { capture: true, passive: false }));
		this._register(addDisposableListener(this.readingArea, 'pointerdown', () => {
			wheelGesture = undefined;
			this.flushWheelZoom();
			this.continuous?.commitWheelZoom();
			this.wheelScrollPosition = undefined;
		}, true));
		this._register(this.pageScroll.onDidScroll(() => { if (!this.continuous) { this.handleReadingScroll(); } }));
		this.pageScroll.contentElement.classList.add('ash-sessions-pdf-sheet');
		this.pagedView = this._register(this.createPageView());
		this.activeView = this.pagedView;
		this.stage = this.pagedView.domNode;
		this._register(addDisposableListener(this.readingArea, 'keydown', event => {
			this.continuous?.commitWheelZoom();
			this.handlePageKeydown(event);
		}, true));
		const observer = new ResizeObserver(() => {
			this.flushWheelZoom();
			this.updateZoom();
			this.restorePendingViewState();
			this.scheduleRasterRefinement();
		});
		observer.observe(this.readingArea);
		this._register(toDisposable(() => observer.disconnect()));
		this._register(PixelRatio.getInstance(getWindow(this.readingArea)).onDidChange(() => this.scheduleRasterRefinement()));
		this.pageScroll.append(this.stage);
		this.createSelectionToolbar();
		this.annotations = this._register(new PdfAnnotations(annotationSidebar.contentElement,
			edit => { void this.perform(() => this.edit(edit)); },
		));
		this.element.append(content, this.progress);
		parent.append(this.element);
		super.create(this.element);
		this.createEditorToolbar(controls, this.element, content);
		this.bindEditorContextKey(this.contextKeys, pdfEditorFocus, true);
		this.find = this._register(new PdfFind(this.element, {
			model: () => this.model,
			page: () => this.pageNumber,
			reveal: (target, signal) => { void this.showPage(target.page, { scrollTarget: target.bounds[0] ?? 0, targetSignal: signal }); },
			focusPage: () => this.focus(),
		}, this.instantiation));
		this._register(registerResourceEditorAccessibility(this.element, this.configuration,
			() => this.accessibleContent(), () => localize('sessions.pdfPreview.help', 'The page opens centered and fitted to the reading area. Use the arrow keys, Page Up and Page Down to scroll. Use Scroll mode to choose Continuous scrolling or Page scrolling. New PDFs use the last selected mode. Continuous scrolling places pages in one scrollable document. In Page scrolling, scroll the mouse wheel or press Page Up or Page Down at a page boundary to turn pages. Hold Control or Command and use the mouse wheel to zoom around the pointer. With the page focused, Control or Command plus + or - zooms in or out; Control or Command plus 0 restores 100 percent. Enter a page number and press Enter to navigate, or use Previous page and Next page. Select text and choose Highlight selection. Enter annotation text and choose Add note. Choose Draw and drag on the page; with the page focused, press Space to start a stroke, use arrow keys to draw and press Enter to finish. Choose Erase highlights and drawings, then click a mark or focus its erase button and press Enter. Choose Add text box, then click the page or press Enter with the page focused; enter text and press Control+Enter or Command+Enter to apply. Escape cancels the current tool or text box. Fit page and Fit width switch the page size. Save changes writes annotations into the PDF file. Save a copy lets you choose where to write a PDF with your annotations when the source is read-only. Control+Z or Command+Z undoes an edit; add Shift to redo. Existing annotations have Update and Delete controls. When closing a PDF with unsaved changes, choose Save, Don\'t Save, or Cancel.')
				+ '\n\n' + localize('sessions.pdfPreview.thumbnailsHelp', 'PDF page navigation opens the sidebar to the left of the document. Use Left and Right to focus Thumbnails or Outline, then Enter to switch tabs. In Thumbnails, use Up and Down to change pages, or Home and End to go to the first and last page. Outline is blank when the PDF has no bookmarks. Use the arrow keys to browse bookmarks and Enter to open a chapter. Escape closes the sidebar and returns focus to PDF page navigation.')
				+ '\n\n' + localize('sessions.pdfPreview.commentsHelp', 'The PDF comments button shows or hides the annotation pane. Press Escape in the pane to close it and return focus to the button.')
				+ '\n\n' + localize('sessions.pdfPreview.findHelp', 'Press Control+F or Command+F to find text across the PDF. Enter or F3 goes to the next match. Add Shift to go back. Escape clears the temporary highlights. Scanned pages may need OCR.')
				+ '\n\n' + localize('sessions.pdfPreview.tools.help', 'Open PDF tools to organize, compare, fill, recognize, compress, crop, redact or clean up a PDF. Use Alt+Up and Alt+Down to move selected pages. Escape cancels the current operation or returns to the reader.')
				+ '\n\n' + localize('sessions.pdfPreview.resizeSidebarsHelp', 'Drag a divider beside the PDF to resize its sidebar. With the divider focused, use Left or Right to resize. Double-click the divider to restore the default width.')
				+ '\n\n' + localize('sessions.pdfPreview.selectionHelp', 'Selecting text opens the selection toolbar. Press Shift+F10 to focus it, use arrow keys to choose an action, and press Escape to return to the page. Copy copies the selected text. Translate with Ash opens a translation request in the chat draft. Add comment creates a note at the selection and Highlight marks the selected text.'), element => this.containsEditorElement(element)));
		// Workbench dispatches edit commands before bubbling DOM key events.
		for (const [command, operation] of [[UndoCommand, 'undo'], [RedoCommand, 'redo']] as const) {
			this._register(command.addImplementation(120, 'pdf-editor', () => {
				const target = getActiveElement(document);
				if (!this.model || !target || !this.containsEditorElement(target) || ['INPUT', 'TEXTAREA'].includes(target.tagName)) { return false; }
				if (this.tools.value?.visible) { return this.tools.value.history(operation); }
				return this.applyHistory(operation);
			}));
		}
		this.registerEditorKeydown(event => {
			if (this.tools.value?.visible || event.isComposing || event.keyCode === 229) { return; }
			const find = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
			if (this.findAction.enabled && (find || event.key === 'F3')) {
				event.preventDefault(); event.stopImmediatePropagation();
				if (find || !this.find.visible) { this.showFind(); }
				else { this.find.navigate(event.shiftKey); }
				return;
			}
			if (event.key === 'Escape' && this.find.active && !this.textLifetime.value && !this.tool) {
				event.preventDefault(); event.stopPropagation();
				this.find.close(true);
				return;
			}
			if ((event.ctrlKey || event.metaKey) && ['+', '=', '-', '0'].includes(event.key)) {
				event.preventDefault(); event.stopImmediatePropagation();
				if (!this.busy && !this.stroke && this.displayedPage) {
					if (event.key === '0') { this.setZoom(1); }
					else { this.zoomBy(event.key === '-' ? 1 / 1.2 : 1.2); }
					status(localize('sessions.pdfPreview.zoomLevel', 'PDF zoom: {0}%', Math.round(this.currentScale() * 100)));
				}
				return;
			}
			if (event.key === 'Escape' && !this.textLifetime.value) { this.selectTool(undefined); }
			const target = event.target as HTMLElement;
			if (this.model && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !['INPUT', 'TEXTAREA'].includes(target.tagName)) {
				event.preventDefault(); event.stopPropagation();
				void this.applyHistory(event.shiftKey ? 'redo' : 'undo');
			}
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); void this.saveFromEditor(); }
		});
		this._register(toDisposable(() => this.clearInput()));
		this._register(this.configuration.onDidChangeConfiguration(event => {
			if (!event.affectsConfiguration(pdfScrollModeSetting)) { return; }
			if (!this.pendingViewState) { this.savedPage = this.pageNumber; }
			this.pendingViewState = true;
			this.restorePendingViewState();
		}));
		this.viewCreated = true;
	}

	private setLoading(loading: boolean): void {
		if (loading) { this.readingArea.setAttribute('aria-busy', 'true'); }
		else { this.readingArea.removeAttribute('aria-busy'); }
		this.progress.classList.toggle('loading', loading);
	}

	private toggleTools(): void {
		const model = this.model;
		if (this.tools.value?.visible) { this.tools.value.dismiss(); return; }
		if (!model?.current || !this.toolsAction.enabled) { return; }
		if (model.isDirty) {
			this.notifications.warn(localize('sessions.pdfPreview.tools.saveFirst', 'Save the PDF changes before using this tool.'));
			return;
		}
		this.citationCheck?.abort();
		this.pendingCitation = undefined;
		if (this.tool) { this.selectTool(undefined); }
		this.dismissSelectionToolbar();
		this.find.close();
		this.tools.value ??= this.instantiation.createInstance(PdfTools, this.element, model, () => {
			this.documentContent.inert = false;
			this.updateControls();
			this.surface.focus();
		});
		this.documentContent.inert = true;
		this.tools.value.show(this.displayedPage?.page ?? this.pageNumber);
		this.updateControls();
	}

	private resetTools(): void {
		this.tools.clear();
		this.documentContent.inert = false;
	}

	private showFind(): void {
		if (!this.findAction.enabled || this.stroke || this.textLifetime.value) { return; }
		this.citationCheck?.abort();
		this.pendingCitation = undefined;
		if (this.tool) { this.selectTool(undefined); }
		const selected = this.selectedText()?.text;
		this.dismissSelectionToolbar();
		this.find.show(selected);
	}

	public setOptions(options: IEditorOptions): void {
		const target = options.resourceFragment && parsePdfDestination(options.resourceFragment);
		if (!target) { return; }
		if (this.tools.value?.visible) { this.tools.value.dismiss(); }
		this.citationCheck?.abort();
		if (this.stroke || this.textLifetime.value) {
			this.notifications.warn(localize('sessions.pdfPreview.pendingAnnotation', 'Finish or cancel the current annotation before following the reference.'));
			return;
		}
		if (this.tool) { this.selectTool(undefined); }
		this.find.close();
		this.pendingCitation = target;
		this.restorePendingViewState();
	}

	private async openCitation(model: PdfDocumentModel, target: PdfDestination): Promise<void> {
		const controller = this.citationCheck = new AbortController();
		try {
			if (target.page > (this.displayedPage?.pageCount ?? 0)) {
				this.notifications.warn(localize('sessions.pdfPreview.missingPage', 'This page is outside the current PDF.'));
				return;
			}
			const result = target.sha256 ? await model.verifyCitation(target.sha256, controller.signal) : 'match';
			if (controller.signal.aborted || this.model !== model) { return; }
			switch (result) {
				case 'draft':
					this.notifications.warn(localize('sessions.pdfPreview.draftCitation', 'This reference points to the saved PDF. Save or discard your edits and search again.'));
					return;
				case 'differentVersion':
					this.notifications.warn(localize('sessions.pdfPreview.staleCitation', 'This reference is for a different PDF version. Reopen the current file and search again.'));
					return;
				case 'externalChange':
					this.notifications.warn(localize('sessions.pdfPreview.sourceChanged', 'The PDF file changed. Reopen it to read the current version.'));
					return;
			}
			this.find.cite(target);
		} catch (error) {
			if (!controller.signal.aborted && this.model === model) { this.reportReadError(error, true); }
		} finally {
			if (this.citationCheck === controller) { this.citationCheck = undefined; }
		}
	}

	public override async setInput(input: IPdfEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		this.clearInput();
		this.pendingViewState = true;
		this.element.setAttribute('aria-label', localize('sessions.pdfPreview.reader', 'PDF — {0}', input.label ?? basename(input.resource)));
		const store = new DisposableStore();
		this.inputLifetime.value = store;
		const lease = this.workingCopies.acquire(input);
		store.add(toDisposable(() => lease.release(this.discardOnClose)));
		const model = lease.model;
		this.model = model;
		store.add(model.onDidRevert(() => this.navigation.resetOutline()));
		store.add(model.onDidChangeDocument(change => {
			if (change === 'state') { this.updateSaveAction(); return; }
			this.resetTools();
			this.citationCheck?.abort();
			if (this.find.active) { this.find.refresh(); }
			this.updateControls();
			const patch = typeof change === 'object' ? change : undefined;
			const number = typeof change === 'number' ? change : patch?.page.page;
			this.navigation.thumbnails.refresh(number, patch);
			if (number !== undefined && number !== this.pageNumber) {
				this.continuous?.invalidatePage(number, patch);
				return;
			}
			if (change === 'reset') { this.continuous?.invalidateOtherPages(this.activeView); }
			if (model.recoveryError) { this.showError(model.recoveryError); }
			else if (!this.busy) { void this.showPage(this.pageNumber, { dimension: this.renderedDimension, background: true, patch }); }
		}));
		const abort = () => { if (this.inputLifetime.value === store) { this.clearInput(); } };
		signal.addEventListener('abort', abort, { once: true });
		store.add(toDisposable(() => signal.removeEventListener('abort', abort)));
		this.progress.textContent = localize('sessions.pdfPreview.loading', 'Loading PDF…');
		this.setLoading(true);
		const ready = this.loadInput(lease.ready, store, signal);
		if (input.backgroundLoad) {
			void ready.catch(error => { if (!signal.aborted && this.inputLifetime.value === store) { this.reportReadError(error); } });
		} else {
			await ready;
		}
	}

	private async loadInput(ready: Promise<void>, store: DisposableStore, signal: AbortSignal): Promise<void> {
		try {
			await ready;
			signal.throwIfAborted();
			if (this.inputLifetime.value !== store) { return; }
			await this.showPage(this.savedPage, { background: true });
			if (this.inputLifetime.value === store) { this.restorePendingViewState(); }
		} catch (error) {
			signal.throwIfAborted();
			if (this.inputLifetime.value === store) {
				this.progress.textContent = '';
				this.reportReadError(error);
			}
		} finally {
			if (this.inputLifetime.value === store) { this.setLoading(false); }
		}
	}

	private action(id: string, label: string, icon: Icon, run: () => Promise<unknown> | void, serialize = true): Action {
		const action = this._register(new Action(`sessions.pdfPreview.${id}`, label, '', true, async () => {
			if (serialize) { return this.perform(async () => run()); }
			await run();
		}));
		action.icon = icon;
		action.tooltip = label;
		return action;
	}

	private createSelectionToolbar(): void {
		const document = this.readingArea.ownerDocument;
		const popup = this.selectionPopup = h(document, 'div', {
			className: 'ash-sessions-pdf-selection-toolbar',
			properties: { hidden: true },
		});
		this.readingArea.append(popup);
		this.selectionLayout = this._register(new AnimationFrameScheduler(getWindow(popup), () => this.layoutSelectionToolbar()));
		const actions = this.selectionActions = this._register(this.instantiation.createInstance(PdfSelectionActions, {
			document,
			getSelection: () => {
				const selected = this.selectedText();
				if (!selected) { return; }
				const input = this.inputLifetime.value;
				return {
					text: selected.text,
					isCurrent: () => input === this.inputLifetime.value && !this.isDisposed,
				};
			},
			dismiss: () => this.dismissSelectionToolbar(true),
			addComment: readContents => this.addSelectionNote(readContents),
			highlight: () => this.perform(() => this.highlight()),
			showError: error => this.showError(error),
		} satisfies PdfSelectionActionsHost));
		const toolbar = this._register(new WorkbenchToolBar(popup, this.contextMenus, {
			ariaLabel: localize('sessions.pdfPreview.selectionActions', 'PDF selection actions'),
			actionViewItemProvider: (action, options) => action === actions.copy
				? new CopyActionViewItem(action, { ...options, iconOnly: true }, () => actions.getCopyOperation())
				: new ButtonActionViewItem(action, { ...options, iconOnly: true }),
		}));
		toolbar.setActions(actions.actions);
		// Keep the native selection when a pointer activates a toolbar button.
		this._register(addDisposableListener(popup, 'mousedown', event => event.preventDefault()));
		this._register(addDisposableListener(document, 'copy', event => {
			if (isHTMLElement(event.target) && isEditableElement(event.target)) { return; }
			actions.handleCopy(event);
		}));
		this._register(addDisposableListener(document, 'pointerdown', event => {
			const target = event.target as Node;
			if (popup.contains(target)) { return; }
			this.selectingText = event.isPrimary && event.button === 0 && this.surface.contains(target);
			this.dismissSelectionToolbar();
		}, true));
		for (const eventType of ['pointerup', 'pointercancel'] as const) {
			this._register(addDisposableListener(document, eventType, event => {
				if (!event.isPrimary || !this.selectingText) { return; }
				this.selectingText = false;
				this.selectionDismissed = false;
				this.selectionLayout.schedule();
			}));
		}
		this._register(addDisposableListener(document, 'selectionchange', () => {
			this.selectionDismissed = false;
			this.selectionLayout.schedule();
		}));
		this._register(addDisposableListener(this.readingArea, 'scroll', () => {
			if (!popup.hidden || document.getSelection()?.isCollapsed === false) { this.selectionLayout.schedule(); }
		}, true));
		this._register(addDisposableListener(document, 'focusin', event => {
			if (!popup.hidden && !this.readingArea.contains(event.target as Node)) { this.dismissSelectionToolbar(); }
		}));
		this._register(addDisposableListener(this.readingArea, 'keydown', event => {
			if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
				this.selectionDismissed = false;
				this.layoutSelectionToolbar();
				if (popup.hidden) { return; }
				toolbar.focus();
			} else if (event.key === 'Escape' && !popup.hidden) {
				this.dismissSelectionToolbar(true);
			} else {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
		}));
	}

	private selectedText(): { readonly range: Range; readonly text: string; } | undefined {
		const selection = this.readingArea.ownerDocument.getSelection();
		if (!selection?.rangeCount || selection.isCollapsed) { return; }
		const range = selection.getRangeAt(0);
		const inTextLayer = (node: Node) => {
			const element = isHTMLElement(node) ? node : node.parentElement;
			return this.surface.contains(element) && !!element?.closest('.ash-sessions-pdf-text-content:not([inert])');
		};
		if (!inTextLayer(range.startContainer) || !inTextLayer(range.endContainer)) { return; }
		const text = range.toString();
		if (text.trim()) { return { range, text }; }
	}

	private layoutSelectionToolbar(): void {
		const popup = this.selectionPopup;
		const document = popup.ownerDocument;
		const active = getActiveElement(document);
		if (this.selectionDismissed || this.selectingText || this.busy || this.isNavigating() || this.tool ||
			(active && active !== document.body && !this.readingArea.contains(active))) {
			popup.hidden = true;
			return;
		}
		const selected = this.selectedText();
		if (!selected) {
			popup.hidden = true;
			return;
		}
		const viewport = this.readingArea.getBoundingClientRect();
		const bounds = selected.range.getBoundingClientRect();
		if (!bounds.width || !bounds.height || viewport.width <= 16 || viewport.height <= 16 ||
			bounds.bottom <= viewport.top || bounds.top >= viewport.bottom ||
			bounds.right <= viewport.left || bounds.left >= viewport.right) {
			popup.hidden = true;
			return;
		}
		const editable = !this.displayedPage?.annotationRestriction && this.stage.contains(selected.range.commonAncestorContainer);
		this.selectionActions.setEditable(editable);
		const left = Math.max(bounds.left, viewport.left);
		const top = Math.max(bounds.top, viewport.top);
		popup.hidden = false;
		const position = layout2d(
			{ left: viewport.left + 8, top: viewport.top + 8, width: viewport.width - 16, height: viewport.height - 16 },
			popup.getBoundingClientRect(),
			{ left, top, width: Math.min(bounds.right, viewport.right) - left, height: Math.min(bounds.bottom, viewport.bottom) - top },
			{ anchorAlignment: AnchorAlignment.Center, anchorPosition: AnchorPosition.Above, gap: 8 },
		);
		popup.style.left = `${position.left - viewport.left}px`;
		popup.style.top = `${position.top - viewport.top}px`;
	}

	private dismissSelectionToolbar(restoreFocus = false): void {
		this.selectionDismissed = true;
		if (!this.selectionPopup) { return; }
		const wasFocused = this.selectionPopup.contains(this.selectionPopup.ownerDocument.activeElement);
		this.selectionPopup.hidden = true;
		if (restoreFocus && wasFocused) { this.surface.focus({ preventScroll: true }); }
	}

	private async addSelectionNote(readContents: () => Promise<string | undefined>): Promise<void> {
		const selected = this.selectedText();
		const bounds = selected && this.selectionBounds(selected.range);
		if (!bounds) { return; }
		const input = this.inputLifetime.value;
		const page = this.displayedPage;
		this.dismissSelectionToolbar(true);
		try {
			const contents = await readContents();
			if (input !== this.inputLifetime.value || page !== this.displayedPage || !contents) { return; }
			const size = 0.04;
			const anchor = {
				x: Math.min(bounds.x + bounds.width, 1 - size),
				y: Math.min(bounds.y, 1 - size),
				width: size,
				height: size,
			};
			await this.perform(() => this.edit({ kind: 'note', bounds: anchor, contents }));
		} catch (error) {
			if (input === this.inputLifetime.value && page === this.displayedPage && !this.isDisposed) { this.showError(error); }
		}
	}

	private createPageView(): PdfPageView {
		const view = new PdfPageView(this.element.ownerDocument, {
			pointerDown: event => {
				if (view !== this.activeView) {
					if (this.busy || this.isNavigating() || this.stroke || this.textLifetime.value || !view.page) { return; }
					this.activatePage(view);
				}
				this.handlePointerDown(event);
			},
			pointerMove: event => this.handlePointerMove(event),
			pointerUp: event => { if (event.pointerId === this.pointerId) { void this.perform(() => this.finishStroke()); } },
			pointerCancel: () => this.cancelStroke(),
		}, (page, dimension, region, signal) => this.model!.renderRegion(page.page, dimension, region, signal, page.annotationVersion),
			this.rasterWorker, (parent, number) => this.find.attach(parent, number));
		return view;
	}

	private async setScrollMode(mode: PdfScrollMode): Promise<void> {
		if (mode === this.scrollMode || !this.displayedPage || this.stroke || this.textLifetime.value) { return; }
		await this.perform(async () => {
			const page = this.displayedPage!;
			const number = this.pageNumber;
			const document = this.element.ownerDocument;
			const hadFocus = this.element.contains(getActiveElement(document));
			this.wheelNavigation = undefined;
			this.scrollMode = mode;
			if (mode === PdfScrollMode.Continuous) {
				const store = new DisposableStore();
				this.continuousLifetime.value = store;
				this.pageScroll.element.hidden = true;
				const continuous = this.continuous = store.add(new PdfContinuousView(this.readingArea, page, {
					createPage: () => this.createPageView(),
					loadPage: (number, dimension, signal) => this.model!.render(number, undefined, { dimension, signal }),
					loadThumbnail: (number, signal, dimension) => this.model!.renderThumbnail(number, signal, dimension),
					maximumRegionDimension: () => this.model?.maximumRegionDimension,
					loadLandingDetail: async (number, detail, signal) => {
						const model = this.model!;
						const version = model.annotationVersion(number);
						const bytes = await model.renderRegion(number, detail.dimension, detail.region, signal, version);
						return bytes && model.annotationVersion(number) === version ? { bytes, version } : undefined;
					},
					canPrefetchLandingDetail: () => !!this.model?.supportsRegionPrefetch,
					prefetchLandingDetail: async (number, detail, signal) => {
						const model = this.model!;
						const version = model.annotationVersion(number);
						const raster = await model.prefetchRaster(number, detail.dimension, signal, detail.region);
						return raster ? { bytes: raster.bytes, version } : undefined;
					},
					canPrefetchPageImage: () => !!this.model?.supportsPagePrefetch,
					prefetchPageImage: async (number, dimension, signal) => {
						const model = this.model!;
						const version = model.annotationVersion(number);
						const image = await model.prefetchRaster(number, dimension, signal);
						return image ? { image, version } : undefined;
					},
					isActive: view => this.activeView === view,
					// A speculative full page uses the same document queue as every visible tile.
					canPrefetchPage: () => !this.rasterRefinementFrame.scheduled && !this.rasterRefreshDelay.isScheduled()
						&& !this.detailRequest && this.pendingDetails.length === 0,
					verticalVelocity: () => this.readingScroll?.verticalVelocity ?? 0,
					scrollActivity: () => this.readingScroll?.fast ? 'fast' : this.readingScroll ? 'scrolling' : 'idle',
					onDidChangePage: view => {
						if (!this.busy && !this.isNavigating() && !this.stroke && !this.textLifetime.value) { this.activatePage(view); }
					},
					onDidLoadPage: () => {
						if (this.model?.maximumRegionDimension) { this.scheduleRasterRefinement(); }
					},
					onError: error => this.reportReadError(error),
				}));
				this.surface = continuous.domNode;
				let scrollsSinceEnd = 0;
				store.add(addDisposableListener(continuous.viewport, 'scroll', () => {
					scrollsSinceEnd++;
					this.handleReadingScroll();
				}));
				store.add(addDisposableListener(continuous.viewport, 'scrollend', () => {
					// A native gesture ends once, while scrollbar dragging can end each
					// individual scrollTop assignment. Keep the idle timer for those steps.
					if (scrollsSinceEnd > 1 && !this.wheelRasterFocus) { this.scrollSettle.flush(); }
					scrollsSinceEnd = 0;
				}));
				continuous.layout(this.zoom);
				try {
					const view = await continuous.reveal(number);
					if (this.continuous !== continuous) { return; }
					this.activatePage(view);
					this.pagedView.clear();
				} catch (error) {
					if (this.continuous !== continuous) { return; }
					this.continuous = undefined; this.continuousLifetime.clear();
					this.scrollMode = PdfScrollMode.Paged;
					this.surface = this.pageScroll.element; this.surface.hidden = false;
					throw error;
				}
			} else {
				this.pageLifetime.clear(); this.eraseLifetime.clear();
				this.activeView = this.pagedView; this.stage = this.pagedView.domNode;
				this.continuous = undefined; this.continuousLifetime.clear();
				this.surface = this.pageScroll.element; this.surface.hidden = false;
				await this.paint(undefined, number, initialRasterDimension);
				this.pageScroll.scrollTo(0, 0);
			}
			const focused = getActiveElement(document);
			if (hadFocus && (!focused || focused === document.body || this.element.contains(focused))) { this.surface.focus(); }
		}, error => this.reportReadError(error));
	}

	private async perform(run: () => Promise<unknown>, reportError = (error: unknown) => this.showError(error)): Promise<void> {
		if (this.busy || this.isNavigating()) { return; }
		const input = this.inputLifetime.value;
		this.flushWheelZoom();
		this.zoomRefinement.cancel();
		this.cancelDetailRefinement();
		this.pageRender?.controller.abort();
		this.pageTurnDelay.cancel();
		this.busy = true; this.updateControls();
		try { await run(); }
		catch (error) {
			if (input === this.inputLifetime.value && !isCancellationError(error)) { reportError(error); }
		}
		finally {
			this.busy = false;
			this.updateControls();
			this.restorePendingViewState();
			this.scheduleRasterRefinement();
		}
	}

	private isNavigating(): boolean {
		return this.pageRender !== undefined && this.displayedPage?.page !== this.pageNumber;
	}

	private async showPage(number: number, {
		dimension = initialRasterDimension, refinement = false, scrollTarget = 'start', background = refinement, patch, targetSignal,
	}: { dimension?: number; refinement?: boolean; scrollTarget?: 'start' | 'end' | number | PdfRect; background?: boolean; patch?: PdfAnnotationPatch; targetSignal?: AbortSignal; } = {}): Promise<void> {
		if (!this.model || (this.busy && this.displayedPage) || !Number.isSafeInteger(number) || number < 1 || number > (this.displayedPage?.pageCount ?? Infinity)) { return; }
		const previous = this.displayedPage?.page ?? 1;
		const replacingTurn = this.isNavigating();
		// Stepping between matches on a ready paged view only moves its viewport.
		const moveWithinPage = targetSignal !== undefined && !this.pageRender && this.displayedPage?.page === number;
		const replacesPageRequest = this.pageRender && !this.pageRender.refinement && !refinement;
		this.pageRender?.controller.abort();
		const scrollBeforeTurn = this.pageRender?.scrollBeforeTurn ?? this.pageScroll.state;
		const request = { controller: new AbortController(), refinement, scrollBeforeTurn };
		this.pageRender = request;
		const signal = targetSignal ? AbortSignal.any([request.controller.signal, targetSignal]) : request.controller.signal;
		if (!refinement) { this.cancelDetailRefinement(); }
		if (number !== previous) {
			this.zoomRefinement.cancel();
			if (!this.continuous) { this.clearZoomDetail(); }
			this.textLifetime.clear(); this.cancelStroke();
		}
		this.pageNumber = number;
		this.pageInput.value = String(number);
		this.updateControls();
		try {
			const continuous = this.continuous;
			const reuseDisplayedPage = !continuous && !refinement && (moveWithinPage || (replacingTurn && number === this.displayedPage?.page));
			if (!continuous && !refinement) {
				// Draw while the virtual row still owns its decoded image, even if a previous raster is pending.
				const thumbnail = number !== previous ? this.navigation.thumbnails.getThumbnail(number) : undefined;
				if (thumbnail) {
					this.pagedView.showThumbnail(thumbnail);
					this.updateZoom();
					this.pageScroll.scrollTo(0, scrollTarget === 'end' ? this.pageScroll.state.maximumTop : 0);
				} else if (replacingTurn) {
					this.pagedView.clearThumbnail();
					this.updateZoom();
					this.pageScroll.scrollTo(scrollBeforeTurn.left, scrollBeforeTurn.top);
				}
			}
			// Keep coalescing repeated input. Continuous navigation can take over the
			// viewport's existing renders, so it needs a shorter settling interval.
			if (replacesPageRequest) {
				await this.pageTurnDelay.trigger(() => undefined, continuous ? 40 : undefined);
			}
			// Only the latest request may start once the previous render has released its buffer.
			await this.pagePaint;
			if (signal.aborted) { return; }
			const outlineTop = typeof scrollTarget === 'string' ? undefined : scrollTarget;
			let paint: Promise<void> | undefined;
			if (continuous && !refinement && (number !== previous || replacesPageRequest || outlineTop !== undefined)) {
				const thumbnail = this.navigation.thumbnails.getThumbnail(number);
				paint = continuous.reveal(number, outlineTop, thumbnail, signal).then(view => {
					if (!signal.aborted) { this.activatePage(view); }
				});
			} else if (!reuseDisplayedPage) {
				paint = this.paint(undefined, number, dimension, signal, patch);
			}
			if (paint) {
				this.pagePaint = paint.catch(() => undefined);
				await paint;
			}
			if (signal.aborted) { return; }
			if (!this.continuous) {
				if (outlineTop !== undefined) {
					const pageBounds = this.stage.getBoundingClientRect();
					const viewport = this.pageScroll.scrollableElement.getBoundingClientRect();
					const pageTop = this.pageScroll.state.top + pageBounds.top - viewport.top;
					if (typeof outlineTop === 'number') {
						this.pageScroll.scrollTo(0, pageTop + pageBounds.height * outlineTop);
					} else {
						const left = this.pageScroll.state.left + pageBounds.left - viewport.left;
						this.pageScroll.scrollTo(left + pageBounds.width * (outlineTop.x + outlineTop.width / 2) - viewport.width / 2,
							pageTop + pageBounds.height * (outlineTop.y + outlineTop.height / 2) - viewport.height / 2);
					}
				} else if (number !== previous) {
					this.pageScroll.scrollTo(0, scrollTarget === 'end' ? this.pageScroll.state.maximumTop : 0);
				}
			}
		} catch (error) {
			if (signal.aborted) { return; }
			this.pageNumber = previous;
			this.pageInput.value = String(previous);
			if (!this.continuous) {
				this.pagedView.clearThumbnail();
				this.updateZoom();
				this.pageScroll.scrollTo(scrollBeforeTurn.left, scrollBeforeTurn.top);
			}
			if (!this.displayedPage) { this.progress.textContent = ''; }
			this.reportReadError(error, !background);
		} finally {
			if (this.pageRender === request) {
				if (targetSignal?.aborted && this.displayedPage) {
					this.pageNumber = this.displayedPage.page;
					this.pageInput.value = String(this.pageNumber);
					this.pagedView.clearThumbnail();
				}
				this.pageRender = undefined;
				this.pagePaint = undefined;
				this.updateControls();
				this.restorePendingViewState();
				if (!refinement) { this.scheduleRasterRefinement(); }
			}
		}
	}

	private async edit(edit: PdfAnnotationEdit): Promise<void> {
		if (!this.model) { return; }
		if (this.annotationRestriction) { this.notifications.warn(this.annotationRestriction); return; }
		await this.paint(edit);
	}

	private async applyHistory(operation: 'undo' | 'redo'): Promise<void> {
		const model = this.model;
		if (!model || !(operation === 'undo' ? model.canUndo : model.canRedo)) { return; }
		await this.perform(async () => {
			const change = await model[operation]();
			const number = typeof change === 'number' ? change : change?.page.page;
			if (this.model === model && this.pageNumber === number) {
				await this.paint(undefined, number, this.renderedDimension, undefined, typeof change === 'object' ? change : undefined);
			}
		});
	}

	private async highlight(contents?: string): Promise<void> {
		const selection = this.element.ownerDocument.getSelection();
		if (!selection?.rangeCount || !selection.toString().trim()) {
			throw new Error(localize('sessions.pdfPreview.selectText', 'Select text on the page first.'));
		}
		const range = selection.getRangeAt(0);
		const bounds = this.selectionBounds(range);
		if (!bounds) { return; }
		const text = contents || selection.toString().slice(0, 8192);
		this.dismissSelectionToolbar(true);
		await this.edit({ kind: 'highlight', bounds, contents: text });
		if (selection.rangeCount && selection.getRangeAt(0) === range) { selection.removeAllRanges(); }
	}

	private selectionBounds(range: Range): PdfRect | undefined {
		if (!this.stage.contains(range.commonAncestorContainer)) { return; }
		return this.activeView.selectionBounds(range);
	}

	private async paint(edit?: PdfAnnotationEdit, number = this.pageNumber, dimension = this.renderedDimension, signal?: AbortSignal, patch?: PdfAnnotationPatch): Promise<void> {
		const model = this.model;
		if (!model) { return; }
		const input = this.inputLifetime.value;
		const view = this.activeView;
		const isCurrent = () => !signal?.aborted && this.inputLifetime.value === input && view === this.activeView;
		if (patch && await view.applySharedPatch(patch)) {
			if (isCurrent()) { this.activatePage(view); }
			return;
		}
		if (!isCurrent()) { return; }
		const { page, bytes } = await model.render(number, edit, { dimension, signal, base: edit ? view.page : undefined });
		if (!isCurrent()) { return; }
		if (page.imageRegion) {
			try {
				await view.renderAnnotationRegion(page, bytes, page.imageRegion);
			} catch {
				// The edit already committed. Recover an unusable patch by reading the edited page once.
				if (!isCurrent()) { return; }
				const full = await model.render(number, undefined, { dimension, signal });
				if (!isCurrent()) { return; }
				await view.render(full.page, full.bytes, dimension, signal);
			}
		} else {
			await view.render(page, bytes, dimension, signal);
		}
		if (!isCurrent()) { return; }
		this.renderedDimension = view.dimension;
		this.activatePage(view);
	}

	private activatePage(view: PdfPageView): void {
		const page = view.page;
		if (!page || (this.activeView === view && this.displayedPage === page)) { return; }
		if (this.displayedPage?.page !== page.page) {
			if (this.pageRender?.refinement) { this.pageRender.controller.abort(); }
		}
		this.textLifetime.clear(); this.cancelStroke();
		const store = new DisposableStore();
		this.pageLifetime.value = store;
		this.activeView = view;
		this.stage = view.domNode;
		this.displayedPage = page;
		this.renderedDimension = view.dimension;
		this.pageNumber = page.page;
		this.pageInput.value = String(page.page);
		store.add(view.onDidChangeText(() => this.updateControls()));
		this.renderEraseTargets();
		this.annotations.setAnnotations(page.annotations, this.annotationRestriction);
		// CSS supplies the minimum square size, even with wider fallback digits.
		this.pageInput.style.width = `${String(page.pageCount).length}ch`;
		this.pageCount.textContent = `/${page.pageCount}`;
		const progress = localize('sessions.pdfPreview.page', 'Page {0} of {1}', page.page, page.pageCount);
		this.progress.classList.toggle('load-error', false);
		if (this.progress.textContent !== progress) { this.progress.textContent = progress; }
		if (this.editorLayout.annotationSidebar.visible) { this.annotations.layout(); }
		if (this.continuous) { this.updateFitAction(); }
		else { this.updateZoom(); }
		this.updateControls();
		this.scheduleRasterRefinement();
	}

	private selectTool(tool: PdfTool | undefined): void {
		this.cancelStroke();
		this.textLifetime.clear();
		this.tool = tool === this.tool ? undefined : tool;
		this.updateFindAction();
		if (!this.stage) { return; }
		if (this.tool) {
			// A delayed match or citation must never turn the page under a draft.
			this.citationCheck?.abort();
			this.pendingCitation = undefined;
			if (this.find.active) { this.find.close(); }
		}
		this.inkAction.checked = this.tool === 'ink';
		this.eraserAction.checked = this.tool === 'eraser';
		this.textAction.checked = this.tool === 'text';
		this.stage.classList.toggle('drawing', this.tool === 'ink');
		this.readingArea.classList.toggle('erasing', this.tool === 'eraser');
		if (this.tool === 'eraser' && this.selectedText()) { this.readingArea.ownerDocument.getSelection()?.removeAllRanges(); }
		this.stage.classList.toggle('adding-text', this.tool === 'text');
		if (this.tool) { this.dismissSelectionToolbar(); }
		this.renderEraseTargets();
		if (this.tool) { this.surface.focus(); }
	}

	private pagePoint(event: PointerEvent): PdfPoint {
		const rect = this.stage.getBoundingClientRect();
		return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
	}

	private handlePointerDown(event: PointerEvent): void {
		if (event.button !== 0 || !event.isPrimary || this.busy || this.isNavigating() || !this.displayedPage || this.textLifetime.value) { return; }
		if (this.tool === 'text') {
			event.preventDefault();
			this.openTextBox(this.pagePoint(event));
		} else if (this.tool === 'ink') {
			event.preventDefault();
			this.surface.focus();
			this.startStroke(this.pagePoint(event));
			this.pointerId = event.pointerId;
			this.stage.setPointerCapture(event.pointerId);
		}
	}

	private handlePointerMove(event: PointerEvent): void {
		if (this.busy || event.pointerId !== this.pointerId || !this.stroke) { return; }
		this.extendStroke(this.pagePoint(event));
	}

	private startStroke(point: PdfPoint): void {
		this.cancelStroke();
		this.stroke = [point];
		this.updateFindAction();
		const svg = this.element.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.classList.add('ash-sessions-pdf-stroke');
		svg.setAttribute('viewBox', '0 0 1 1');
		svg.setAttribute('preserveAspectRatio', 'none');
		svg.setAttribute('aria-hidden', 'true');
		this.strokePreview = this.element.ownerDocument.createElementNS(svg.namespaceURI, 'polyline') as SVGPolylineElement;
		this.strokePreview.setAttribute('vector-effect', 'non-scaling-stroke');
		svg.append(this.strokePreview);
		this.stage.append(svg);
	}

	private extendStroke(point: PdfPoint): void {
		if (!this.stroke) { return; }
		// Bound one stroke to the native operation budget, retaining the final pointer position.
		if (this.stroke.length === 1024) { this.stroke[this.stroke.length - 1] = point; }
		else { this.stroke.push(point); }
		this.strokePreview?.setAttribute('points', this.stroke.map(point => `${point.x.toFixed(5)},${point.y.toFixed(5)}`).join(' '));
	}

	private async finishStroke(): Promise<void> {
		const points = this.stroke;
		// Keep the preview visible until the committed stroke is painted.
		try {
			if (points && points.length > 1) { await this.edit({ kind: 'ink', points }); }
		} finally { this.cancelStroke(); }
	}

	private cancelStroke(): void {
		if (this.pointerId !== undefined && this.stage.hasPointerCapture(this.pointerId)) { this.stage.releasePointerCapture(this.pointerId); }
		this.pointerId = undefined;
		if (this.stroke) {
			this.stroke = undefined;
			this.updateFindAction();
		}
		this.strokePreview?.parentElement?.remove();
		this.strokePreview = undefined;
	}

	private turnPageAtBoundary(direction: number): boolean {
		const page = this.displayedPage;
		if (!page || this.busy || this.isNavigating() || this.stroke || this.textLifetime.value || this.continuous) { return false; }
		const { top, maximumTop } = this.pageScroll.state;
		if (direction > 0 ? top < maximumTop - 1 : top > 1) { return false; }
		const number = this.pageNumber + direction;
		if (number < 1 || number > page.pageCount) { return false; }
		void this.showPage(number, { scrollTarget: direction < 0 ? 'end' : 'start' });
		return true;
	}

	private handlePageWheel(wheel: StandardWheelEvent): void {
		if (this.continuous) { return; }
		const event = wheel.browserEvent;
		const target = event.target as HTMLElement;
		if (event.shiftKey || event.altKey || target.closest('input, textarea, [contenteditable="true"]')) { return; }
		if (Math.abs(wheel.deltaY) <= Math.abs(wheel.deltaX)) { return; }
		const direction = Math.sign(wheel.deltaY);
		let gesture = this.wheelNavigation;
		if (!gesture || event.timeStamp - gesture.time > 200 || gesture.direction !== direction) {
			gesture = this.wheelNavigation = { time: event.timeStamp, direction, distance: 0, turned: false };
		}
		gesture.time = event.timeStamp;
		// A trackpad's momentum must not turn another page after the raster arrives.
		if (gesture.turned) { wheel.stop(); return; }
		const { top, maximumTop } = this.pageScroll.state;
		if (direction > 0 ? top < maximumTop - 1 : top > 1) {
			gesture.distance = 0;
			return;
		}
		gesture.distance += Math.abs(wheel.deltaY);
		if (gesture.distance >= 60 && this.turnPageAtBoundary(direction)) {
			gesture.turned = true;
			wheel.stop();
		}
	}

	private handlePageKeydown(event: KeyboardEvent): void {
		if (event.target !== this.surface || this.busy || this.isNavigating()) { return; }
		if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && ['PageUp', 'PageDown'].includes(event.key)
			&& this.turnPageAtBoundary(event.key === 'PageDown' ? 1 : -1)) {
			event.preventDefault(); event.stopImmediatePropagation();
			return;
		}
		if (this.tool === 'text' && event.key === 'Enter') {
			event.preventDefault(); event.stopImmediatePropagation();
			this.openTextBox(this.keyboardPoint);
		} else if (this.tool === 'ink') {
			if (event.key === ' ' || event.key === 'Enter') {
				event.preventDefault(); event.stopImmediatePropagation();
				if (this.stroke) { void this.perform(() => this.finishStroke()); }
				else { this.startStroke(this.keyboardPoint); }
			} else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
				event.preventDefault(); event.stopImmediatePropagation();
				const step = event.shiftKey ? 0.05 : 0.01;
				this.keyboardPoint = {
					x: Math.max(0, Math.min(1, this.keyboardPoint.x + (event.key === 'ArrowRight' ? step : 0) - (event.key === 'ArrowLeft' ? step : 0))),
					y: Math.max(0, Math.min(1, this.keyboardPoint.y + (event.key === 'ArrowDown' ? step : 0) - (event.key === 'ArrowUp' ? step : 0))),
				};
				this.extendStroke(this.keyboardPoint);
			}
		}
	}

	private renderEraseTargets(): void {
		this.eraseLifetime.clear();
		if (this.tool !== 'eraser') { return; }
		const store = new DisposableStore();
		this.eraseLifetime.value = store;
		for (const annotation of this.displayedPage?.annotations ?? []) {
			if (annotation.kind !== 'Highlight' && annotation.kind !== 'Ink') { continue; }
			const label = annotation.kind === 'Ink' ? localize('sessions.pdfPreview.eraseDrawing', 'Erase drawing') : localize('sessions.pdfPreview.eraseHighlight', 'Erase highlight');
			const target = h(this.element.ownerDocument, 'button', { className: 'ash-sessions-pdf-erase-target', properties: { type: 'button' }, attributes: { 'aria-label': label } });
			this.position(target, annotation.bounds);
			store.add(addDisposableListener(target, 'click', () => { void this.perform(() => this.edit({ kind: 'delete', index: annotation.index })); }));
			this.stage.append(target);
			store.add(toDisposable(() => target.remove()));
		}
	}

	private openTextBox(point: PdfPoint): void {
		this.textLifetime.clear();
		const store = new DisposableStore();
		this.textLifetime.value = store;
		this.updateFindAction();
		const document = this.element.ownerDocument;
		const bounds = { x: Math.min(point.x, 0.65), y: Math.min(point.y, 0.84), width: 0.35, height: 0.16 };
		const editor = h(document, 'div', { className: 'ash-sessions-pdf-text-editor ash-text-field ash-sessions-composer-field' });
		this.position(editor, bounds);
		const input = h(document, 'textarea', { properties: { maxLength: 8192, rows: 3 }, attributes: { 'aria-label': localize('sessions.pdfPreview.textBox', 'Text box') } });
		const actions = h(document, 'div', { className: 'ash-sessions-pdf-text-actions' });
		const cancel = () => { this.textLifetime.clear(); this.updateFindAction(); this.surface.focus(); };
		const apply = async () => {
			if (!input.value.trim()) { cancel(); return; }
			await this.edit({ kind: 'text', bounds, contents: input.value });
			cancel();
		};
		store.add(new Button(actions, { ...defaultButtonStyles, presentation: 'secondary', label: localize('sessions.pdfPreview.applyText', 'Apply text'), icon: Lxicon.check, iconOnly: true, onClick: () => { void this.perform(apply); } }));
		store.add(new Button(actions, { ...defaultButtonStyles, presentation: 'secondary', label: localize('sessions.pdfPreview.cancelText', 'Cancel text'), icon: Lxicon.close, iconOnly: true, onClick: cancel }));
		store.add(addDisposableListener(editor, 'keydown', event => {
			if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
			if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); void this.perform(apply); }
		}));
		editor.append(input, actions);
		this.stage.append(editor);
		store.add(toDisposable(() => editor.remove()));
		input.focus();
	}

	private position(element: HTMLElement, bounds: PdfRect): void {
		element.style.left = `${bounds.x * 100}%`; element.style.top = `${bounds.y * 100}%`;
		element.style.width = `${bounds.width * 100}%`; element.style.height = `${bounds.height * 100}%`;
	}

	private currentScale(clientY?: number): number {
		if (this.continuous) { return this.continuous.scaleAt(clientY); }
		const page = this.displayedPage;
		return page ? this.stage.getBoundingClientRect().width / (page.widthPoints * 96 / 72) : 1;
	}

	private zoomBy(factor: number): void {
		this.flushWheelZoom();
		const current = this.currentScale();
		if (current <= 0) { return; }
		const scale = clamp(current * factor, 0.1, 8);
		// A fitted page can lie outside the manual range. Keep gesture direction consistent at that boundary.
		if (factor > 1 ? scale <= current : scale >= current) { return; }
		this.setZoom(scale);
	}

	private zoomAnchors(scroll?: PdfScrollPosition): { readonly x: ZoomAnchor; readonly y: ZoomAnchor; } {
		const viewport = this.pageScroll.scrollableElement;
		const style = getWindow(viewport).getComputedStyle(this.pageScroll.contentElement);
		const size = this.stage.getBoundingClientRect();
		return {
			x: new ZoomAnchor({ viewport: viewport.clientWidth, scroll: scroll?.left ?? viewport.scrollLeft, size: size.width, insetStart: parseFloat(style.paddingLeft), insetEnd: parseFloat(style.paddingRight) }),
			y: new ZoomAnchor({ viewport: viewport.clientHeight, scroll: scroll?.top ?? viewport.scrollTop, size: size.height, insetStart: parseFloat(style.paddingTop), insetEnd: parseFloat(style.paddingBottom) }),
		};
	}

	private queueWheelZoom(wheel: StandardWheelEvent, input: 'pinch' | 'continuous' | 'wheel'): void {
		const page = this.displayedPage;
		if (!page) { return; }
		const current = this.continuousWheelZoom?.scale ?? this.wheelZoom?.scale ?? (typeof this.zoom === 'number' ? this.zoom : this.currentScale(wheel.browserEvent.clientY));
		if (current <= 0) { return; }
		const delta = clamp(wheel.deltaY, -240, 240);
		// Unconfirmed continuous devices can emit large deltas. Bound their single-event change
		// without clipping scale changes explicitly encoded by Chromium's pinch events.
		const factor = Math.exp(-delta * (input === 'wheel' ? 0.002 : 0.01));
		const scale = clamp(current * (input === 'continuous' ? clamp(factor, 0.75, 1.25) : factor), 0.1, 8);
		if (delta < 0 ? scale <= current : scale >= current) { return; }
		const direction = scale > current ? 'in' : 'out';
		if (this.continuous) {
			this.continuousWheelZoom = { scale, x: wheel.browserEvent.clientX, y: wheel.browserEvent.clientY };
			this.wheelZoomFrame.schedule();
			this.queueZoomRefinement(wheel.browserEvent, direction, input === 'pinch');
			return;
		}
		if (!this.wheelZoom) {
			const viewport = this.pageScroll.scrollableElement;
			const scroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
			const previous = this.wheelScrollPosition;
			// Native scroll positions round at every frame. Carry the fraction
			// across the pinch unless another input moved the viewport.
			const anchors = this.zoomAnchors({
				left: previous?.measured.left === scroll.left ? previous.exact.left : scroll.left,
				top: previous?.measured.top === scroll.top ? previous.exact.top : scroll.top,
			});
			this.wheelZoom = { scale: current, ...anchors, viewport: viewport.getBoundingClientRect(), scroll };
		}
		const zoom = this.wheelZoom;
		const width = page.widthPoints * 96 / 72 * scale;
		zoom.x.zoomAround(wheel.browserEvent.clientX - zoom.viewport.left, width);
		zoom.y.zoomAround(wheel.browserEvent.clientY - zoom.viewport.top, width * page.height / page.width);
		zoom.scale = scale;
		this.wheelZoomFrame.schedule();
		this.queueZoomRefinement(wheel.browserEvent, direction);
	}

	private flushWheelZoom(): void {
		const continuousZoom = this.continuousWheelZoom;
		if (continuousZoom && this.continuous) {
			this.cancelWheelZoom();
			this.zoom = continuousZoom.scale;
			if (this.wheelRasterFocus) { this.continuous.previewWheelZoom(this.zoom, continuousZoom); }
			else { this.continuous.layout(this.zoom, continuousZoom); }
			this.updateFitAction();
			return;
		}
		const zoom = this.wheelZoom;
		if (!zoom) { return; }
		this.cancelWheelZoom();
		const viewport = this.pageScroll.scrollableElement;
		const left = zoom.x.scrollPosition + viewport.scrollLeft - zoom.scroll.left;
		const top = zoom.y.scrollPosition + viewport.scrollTop - zoom.scroll.top;
		this.zoom = zoom.scale;
		this.updateZoom({ left, top });
		const state = this.pageScroll.state;
		this.wheelScrollPosition = {
			exact: { left: clamp(left, 0, state.maximumLeft), top: clamp(top, 0, state.maximumTop) },
			measured: { left: state.left, top: state.top },
		};
	}

	private cancelWheelZoom(): void {
		this.wheelZoomFrame?.cancel();
		this.wheelZoom = undefined;
		this.continuousWheelZoom = undefined;
		this.wheelScrollPosition = undefined;
	}

	private setZoom(zoom: PdfZoom): void {
		this.cancelWheelZoom();
		const page = this.displayedPage;
		const previousScale = this.currentScale();
		if (!page || this.busy || this.stroke || previousScale <= 0) { return; }
		this.zoomRefinement.cancel();
		this.wheelRasterSettle.cancel();
		this.wheelRasterFocus = undefined;
		if (this.continuous) {
			const viewport = this.continuous.viewport.getBoundingClientRect();
			this.zoom = zoom;
			this.continuous.layout(zoom, { x: viewport.left + viewport.width / 2, y: viewport.top + viewport.height / 2 });
			this.batchZoomDetails = this.currentScale() > previousScale;
			this.scheduleRasterRefinement();
			this.updateFitAction();
			return;
		}
		const anchor = this.zoomAnchors();
		this.zoom = zoom;
		this.updateZoom();
		this.batchZoomDetails = this.currentScale() > previousScale;
		this.scheduleRasterRefinement();
		if (typeof zoom !== 'number') { this.pageScroll.scrollTo(0, 0); return; }
		const width = page.widthPoints * 96 / 72 * zoom;
		anchor.x.zoomAround(anchor.x.viewport / 2, width);
		anchor.y.zoomAround(anchor.y.viewport / 2, width * page.height / page.width);
		this.pageScroll.scrollTo(anchor.x.scrollPosition, anchor.y.scrollPosition);
	}

	private queueZoomRefinement(event: Pick<MouseEvent, 'clientX' | 'clientY'>, direction: PdfZoomProjection['direction'], pinch = false): void {
		if (this.model?.maximumRegionDimension) {
			const previous = this.wheelRasterFocus;
			if (previous?.direction !== direction) {
				this.rasterRefreshDelay.cancel();
				this.nextRasterRefresh = 0;
			}
			this.batchZoomDetails = direction === 'in';
			const latency = Math.max(this.regionLatency, this.continuous?.landingDetailLatency ?? 0);
			const slowPinch = pinch && direction === 'in' && latency >= 60;
			this.wheelRasterFocus = { x: event.clientX, y: event.clientY, direction, slowPinch };
			// Give an expensive final crop a head start once pinch input has gone quiet.
			this.wheelRasterSettle.schedule(slowPinch ? 45 : undefined);
			this.scheduleRasterRefinement();
			return;
		}
		this.cancelDetailRefinement();
		if (this.pageRender?.refinement) {
			this.pageRender.controller.abort();
		}
		this.zoomRefinement.schedule();
	}

	private scheduleRasterRefinement(): void {
		if (this.isDisposed || this.zoomRefinement.isScheduled() || this.rasterRefinementFrame.scheduled || this.rasterRefreshDelay.isScheduled()) { return; }
		const delay = this.nextRasterRefresh - this.rasterRefinementFrame.targetWindow.performance.now();
		// Coalesce motion to a bounded rate without extending the deadline on each event.
		if (delay > 0) { this.rasterRefreshDelay.schedule(delay); }
		else { this.rasterRefinementFrame.schedule(); }
	}

	private refineRaster(): void {
		const model = this.model;
		if (!model || !this.displayedPage || this.busy || this.stroke || !this.isVisible() || (this.pageRender && !this.pageRender.refinement)) { return; }
		this.flushWheelZoom();
		this.nextRasterRefresh = this.rasterRefinementFrame.targetWindow.performance.now() + (this.wheelRasterFocus ? zoomRasterRefreshInterval : rasterRefreshInterval);
		const pixelRatio = getWindow(this.stage).devicePixelRatio;
		const maximumRegionDimension = model.maximumRegionDimension;
		if (maximumRegionDimension === undefined) {
			const dimension = getPdfRasterDimension(this.stage.getBoundingClientRect(), pixelRatio, this.renderedDimension, maximumRasterDimension);
			if (dimension > this.renderedDimension) { void this.showPage(this.pageNumber, { dimension, refinement: true }); }
			return;
		}
		const viewport = this.continuous?.rasterViewport() ?? this.pageScroll.scrollableElement.getBoundingClientRect();
		const zoomAnchor = this.wheelRasterFocus;
		const current = this.detailRequest;
		const painting = this.detailPaint?.operation;
		const inProgress = [current, painting === current ? undefined : painting]
			.filter((operation): operation is PdfDetailOperation => operation !== undefined && !operation.controller.signal.aborted);
		if (!zoomAnchor && this.readingScroll?.fast) {
			// A fling moves through tiles faster than they can be painted. Keep the
			// ready pixels and spend the render budget when the viewport slows down.
			this.pendingDetails = [];
			for (const operation of inProgress) {
				const bounds = getPdfVisibleBounds(this.continuous?.rasterBounds(operation.view) ?? operation.view.domNode.getBoundingClientRect(), viewport);
				if (!bounds || !pdfRasterIntersects(operation.detail.bounds, bounds)) { operation.controller.abort(); }
			}
			return;
		}
		const keep = new Set<PdfDetailOperation>();
		const batch = new Map<PdfPageView, number>();
		let batchReady = true;
		const requests: { readonly request: PdfDetailRequest; readonly distance: number; }[] = [];
		const centerX = zoomAnchor?.x ?? viewport.left + viewport.width / 2;
		const centerY = zoomAnchor?.y ?? viewport.top + viewport.height / 2;
		for (const view of this.continuous?.rasterPages() ?? [this.pagedView]) {
			const page = view.page;
			if (!page) { continue; }
			const bounds = this.continuous?.rasterBounds(view) ?? view.domNode.getBoundingClientRect();
			const physicalDimension = Math.max(bounds.width, bounds.height) * pixelRatio;
			const dimension = getPdfRasterDimension(bounds, pixelRatio, view.dimension, maximumRegionDimension);
			const visible = getPdfVisibleBounds(bounds, viewport);
			if (!zoomAnchor && (view.wholePageDetailDimension >= Math.ceil(physicalDimension) - 1
				|| (!visible && view.wholePageDetailDimension > view.dimension))) { continue; }
			// On HiDPI the fitted page can already be close to exhausting its
			// opening raster. Warm one visible text page ahead of the first zoom.
			const warmFit = this.zoom === 'page' && dimension === view.dimension && page.page === this.pageNumber && pixelRatio > 1
				&& physicalDimension >= view.dimension * 0.85
				&& page.imageSize < page.width * page.height;
			if (!visible || (dimension === view.dimension && !warmFit && !zoomAnchor)) {
				view.clearDetails();
				continue;
			}
			const prediction = zoomAnchor ? {
				direction: zoomAnchor.direction,
				physicalDimension,
				point: { x: (zoomAnchor.x - bounds.left) / bounds.width, y: (zoomAnchor.y - bounds.top) / bounds.height },
				viewport: { x: (viewport.left - bounds.left) / bounds.width, y: (viewport.top - bounds.top) / bounds.height, width: viewport.width / bounds.width, height: viewport.height / bounds.height },
			} : undefined;
			const settledPinchDensity = this.batchZoomDetails === 'settledPinch' ? Math.min(dimension, Math.ceil(physicalDimension)) : undefined;
			const missing = view.retainZoomDetails(page, visible, dimension, maximumRegionDimension, {
				active: !!zoomAnchor || warmFit, prediction, warmFit, batch: !!this.batchZoomDetails, settledPinchDensity,
			});
			if (this.batchZoomDetails) {
				batch.set(view, settledPinchDensity ?? dimension);
				if (missing.length) { batchReady = false; }
			}
			// A nearby density can sharpen the current view while the next request is queued.
			const active = inProgress.filter(operation => operation.view === view && operation.page === page
				&& operation.detail.dimension >= dimension / 2 && pdfRasterIntersects(operation.detail.bounds, visible));
			if (missing.length) {
				for (const operation of active) {
					if (this.batchZoomDetails && !missing.some(detail => detail.key === operation.detail.key)) { continue; }
					// On reversal, a dense crop that already misses the viewport
					// edges would delay the wider raster as more of the page appears.
					if (zoomAnchor?.direction === 'out' && operation.detail.dimension > dimension && !pdfRasterEncloses(operation.detail.bounds, visible)) { continue; }
					keep.add(operation);
				}
			}
			for (const detail of missing) {
				if (active.some(operation => operation.detail.key === detail.key)) { continue; }
				const dx = bounds.left + (detail.bounds.x + detail.bounds.width / 2) * bounds.width - centerX;
				const dy = bounds.top + (detail.bounds.y + detail.bounds.height / 2) * bounds.height - centerY;
				requests.push({ request: { view, page, detail }, distance: dx * dx + dy * dy });
			}
		}
		if (this.batchZoomDetails && batchReady) {
			let atDisplayDensity = true;
			for (const [view, dimension] of batch) {
				if (!view.presentZoomDetails(dimension)) { atDisplayDensity = false; }
			}
			if (!zoomAnchor && atDisplayDensity) { this.batchZoomDetails = false; }
			if (!atDisplayDensity) { this.scheduleRasterRefinement(); }
		}
		// Scrolling can expose new tiles while PDFium is still working. Preserve the
		// request if its tile still intersects the viewport, and replace only queued work.
		requests.sort((left, right) => left.distance - right.distance);
		const limit = !zoomAnchor && this.scrollSettle.isScheduled() ? 1 : requests.length;
		this.pendingDetails = requests.slice(0, limit).map(entry => entry.request);
		for (const operation of inProgress) { if (!keep.has(operation)) { operation.controller.abort(); } }
		if (zoomAnchor && !current && !requests.length) { this.nextRasterRefresh = 0; }
		void this.renderNextDetail();
	}

	private handleReadingScroll(): void {
		this.flushWheelZoom();
		if (!this.continuous && !this.model?.maximumRegionDimension) { return; }
		const viewport = this.continuous?.viewport ?? this.pageScroll.scrollableElement;
		const { scrollLeft: left, scrollTop: top } = viewport;
		const time = this.rasterRefinementFrame.targetWindow.performance.now();
		const previous = this.readingScroll;
		const fast = previous?.viewport === viewport && Math.max(Math.abs(left - previous.left), Math.abs(top - previous.top))
			> Math.max(16, time - previous.time) * fastScrollPixelsPerMillisecond;
		let verticalVelocity = 0;
		if (previous?.viewport === viewport) {
			const elapsed = Math.max(1, time - previous.time);
			const instantaneous = (top - previous.top) / elapsed;
			// Scroll events can bunch within a frame. Smooth the projection while
			// moving in one direction and react immediately to a reversal.
			verticalVelocity = previous.verticalVelocity * instantaneous > 0
				? previous.verticalVelocity + (instantaneous - previous.verticalVelocity) * Math.min(1, elapsed / 40)
				: instantaneous;
		}
		this.readingScroll = { viewport, left, top, time, fast, verticalVelocity };
		// Detail tiles and page previews share the document queue. A continuous fling
		// can leave this page before the next scheduled tile refresh notices the move.
		if (fast && !previous.fast && this.continuous && !this.wheelRasterFocus) { this.cancelPendingDetails(); }
		this.scrollSettle.schedule();
		if (this.model?.maximumRegionDimension) { this.scheduleRasterRefinement(); }
	}

	private finishReadingScroll(): void {
		if (this.readingScroll) {
			this.readingScroll = undefined;
			this.continuous?.scheduleViewportUpdate();
		}
	}

	private cancelDetailRefinement(): void {
		this.continuous?.commitWheelZoom();
		this.batchZoomDetails = false;
		this.wheelRasterSettle.cancel();
		this.wheelRasterFocus = undefined;
		this.scrollSettle.cancel();
		this.finishReadingScroll();
		this.rasterRefinementFrame?.cancel();
		this.rasterRefreshDelay.cancel();
		this.cancelPendingDetails();
		this.continuous?.resumePagePrefetch();
	}

	private cancelPendingDetails(): void {
		this.pendingDetails = [];
		this.detailRequest?.controller.abort();
		this.detailPaint?.operation.controller.abort();
	}

	private clearZoomDetail(): void {
		this.cancelDetailRefinement();
		this.pagedView?.clearDetails();
		for (const view of this.continuous?.mountedPages() ?? []) { view.clearDetails(); }
	}

	private async renderNextDetail(): Promise<void> {
		// A scheduled frame has newer viewport geometry than any queued work.
		const model = this.model;
		if (!model || this.detailRequest || this.rasterRefinementFrame.scheduled) { return; }
		const next = this.pendingDetails.shift();
		if (!next) { return; }
		const { view, page, detail } = next;
		if (view.page !== page || !view.domNode.isConnected) { this.scheduleRasterRefinement(); return; }
		const controller = new AbortController();
		const request = this.detailRequest = { ...next, controller };
		const { signal } = controller;
		try {
			const clock = this.rasterRefinementFrame.targetWindow.performance;
			const started = clock.now();
			const bytes = await model.renderRegion(page.page, detail.dimension, detail.region, signal);
			if (!bytes) { return; }
			if (!signal.aborted) { this.regionLatency = this.regionLatency ? this.regionLatency * 0.75 + (clock.now() - started) * 0.25 : clock.now() - started; }
			// Keep at most one paint and one request in flight. During zoom-in,
			// PDFium can start the next tile while Chromium decodes this one.
			if (this.detailPaint) { await this.detailPaint.ready; }
			if (signal.aborted || view.page !== page) { return; }
			const paint = { operation: request, ready: this.paintDetail(request, bytes) };
			this.detailPaint = paint;
			void paint.ready.then(() => { if (this.detailPaint === paint) { this.detailPaint = undefined; } });
			if (this.wheelRasterFocus?.direction !== 'in') { await paint.ready; }
		} catch (error) {
			// The base raster covers a failed tile while the remaining tiles render.
			if (!signal.aborted && !isCancellationError(error)) { this.logService.trace('PDF detail rendering failed', error); }
		} finally {
			if (this.detailRequest === request) {
				this.detailRequest = undefined;
				if (this.wheelRasterFocus || !this.rasterRefreshDelay.isScheduled()) { void this.renderNextDetail(); }
				if (!this.detailRequest && !this.pendingDetails.length) { this.continuous?.resumePagePrefetch(); }
			}
		}
	}

	private async paintDetail({ view, detail, controller: { signal } }: PdfDetailOperation, bytes: PdfRegionRaster): Promise<void> {
		try {
			await view.renderDetail(bytes, detail, signal);
			if (this.batchZoomDetails && !this.pendingDetails.length) { this.rasterRefinementFrame.schedule(); }
		} catch (error) {
			if (!signal.aborted && !isCancellationError(error)) { this.logService.trace('PDF detail rendering failed', error); }
		}
	}

	private updateZoom(scroll?: PdfScrollPosition): void {
		if (!this.pageScroll || !this.fitAction) { return; }
		const page = this.activeView?.geometry;
		if (!page) { return; }
		if (this.continuous) { this.continuous.layout(this.zoom); this.updateFitAction(); return; }
		const viewport = this.pageScroll.scrollableElement;
		let pageWidth: number;
		if (typeof this.zoom === 'number') {
			pageWidth = page.widthPoints * 96 / 72 * this.zoom;
		} else {
			const style = getWindow(viewport).getComputedStyle(this.pageScroll.contentElement);
			const width = Math.max(1, viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
			const height = Math.max(1, viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
			pageWidth = this.zoom === 'page' ? Math.min(width, height * page.widthPoints / page.heightPoints) : width;
		}
		this.activeView.setSize(pageWidth, pageWidth * page.heightPoints / page.widthPoints);
		// Measure and publish the resized scroll extent at its final anchored position.
		if (scroll) { viewport.scrollTo(scroll.left, scroll.top); }
		this.pageScroll.layout();
		this.updateFitAction();
	}

	private updateFitAction(): void {
		if (this.selectionPopup && (!this.selectionPopup.hidden || this.selectionPopup.ownerDocument.getSelection()?.isCollapsed === false)) {
			this.selectionLayout.schedule();
		}
		this.fitAction.label = this.fitAction.tooltip = this.zoom === 'page' ? localize('sessions.pdfPreview.fitWidth', 'Fit width') : localize('sessions.pdfPreview.fitPage', 'Fit page');
		this.fitAction.icon = this.zoom === 'page' ? Lxicon.screenFull : Lxicon.screenNormal;
	}

	private updateSaveAction(): void {
		this.saveAction.label = this.saveAction.tooltip = this.model?.savesCopy
			? localize('sessions.pdfPreview.saveCopy', 'Save a copy') : localize('sessions.pdfPreview.save', 'Save changes');
		this.saveAction.enabled = !this.busy && !this.isNavigating() && !!this.model?.isDirty;
	}

	private get annotationRestriction(): string | undefined {
		switch (this.displayedPage?.annotationRestriction) {
			case 'signed': return localize('sessions.pdfPreview.signed', 'Annotations are unavailable because this PDF has a digital signature.');
			case 'protected': return localize('sessions.pdfPreview.protected', 'Annotations are unavailable because this PDF is protected.');
			default: return undefined;
		}
	}

	private updateFindAction(): void {
		const ready = !!this.displayedPage && !this.busy && !this.stroke && !this.textLifetime.value;
		this.findAction.enabled = ready && !this.tools.value?.visible && !!this.model?.supportsSearch;
		this.toolsAction.checked = !!this.tools.value?.visible;
		this.toolsAction.enabled = this.toolsAction.checked || ready && !!this.model?.supportsProcessing;
	}

	private updateControls(): void {
		if (!this.previous) { return; }
		const page = this.tools.value?.visible ? undefined : this.displayedPage;
		const navigating = this.isNavigating();
		this.navigationAction.enabled = !!page;
		this.commentsAction.enabled = !!page;
		this.updateFindAction();
		this.navigation.thumbnails.setPaused(this.busy || !!this.pageRender || !!this.tools.value?.visible);
		if (page && !navigating) { this.navigation.setPage(page.page, page.pageCount); }
		this.previous.enabled = !this.busy && !!page && this.pageNumber > 1;
		this.next.enabled = !this.busy && !!page && this.pageNumber < page.pageCount;
		this.updateSaveAction();
		const restriction = this.annotationRestriction;
		const editable = !this.busy && !navigating && !!page && !restriction;
		this.highlightAction.enabled = editable && this.activeView.hasText;
		this.highlightAction.tooltip = restriction ?? this.highlightAction.label;
		for (const action of [this.noteAction, this.inkAction, this.eraserAction, this.textAction]) {
			action.enabled = editable;
			action.tooltip = restriction ?? action.label;
		}
		this.fitAction.enabled = !!page;
		this.scrollModeAction.enabled = !this.busy && !navigating && !!page;
		this.scrollModeAction.icon = this.scrollMode === PdfScrollMode.Continuous ? Lxicon.files : Lxicon.file;
		for (const action of this.scrollModeActions) { action.checked = action.id === `sessions.pdfPreview.${this.scrollMode}`; }
		this.pageInput.disabled = this.busy || !page;
		this.annotations.setNoteEnabled(!this.busy && !!page && !restriction);
		this.element.setAttribute('aria-busy', String(this.busy || navigating));
		this.selectionLayout?.schedule();
	}

	private showError(error: unknown): void {
		if (this.isDisposed) { return; }
		this.notifications.error(localize('sessions.pdfPreview.operationFailed', 'Could not complete the PDF operation: {0}', error instanceof Error ? error.message : String(error)));
	}

	private reportReadError(error: unknown, userInitiated = false): void {
		if (this.isDisposed || isCancellationError(error)) { return; }
		if (!this.displayedPage) {
			this.logService.warn('PDF could not be loaded', error);
			this.progress.classList.add('load-error');
			this.progress.textContent = localize('sessions.pdfPreview.loadFailed', 'Could not load this PDF. Reopen the file to try again.');
		} else if (userInitiated && this.isVisible() && this.readingArea.clientWidth > 0 && this.readingArea.clientHeight > 0) {
			this.showError(error);
		} else {
			// A retained reader can load pages while the conversation is in front.
			this.logService.trace('Background PDF page load failed', error);
		}
	}

	private accessibleContent(): string {
		const page = this.displayedPage;
		if (!page) { return this.progress.textContent ?? ''; }
		return [this.progress.textContent, this.annotationRestriction, page.text || localize('sessions.pdfPreview.noText', 'This page has no extractable text.'),
		...page.annotations.filter(isReviewAnnotation).map(annotation => `${annotation.kind}: ${annotation.contents}`),
		page.textTruncated || page.annotationsTruncated ? localize('sessions.pdfPreview.truncated', 'Some page content exceeds the reading limit.') : ''].filter(Boolean).join('\n\n');
	}

	private async saveFromEditor(): Promise<void> {
		const model = this.model;
		try { await this.save(); }
		catch (error) { if (this.model === model && !isCancellationError(error)) { this.reportSaveError(error); } }
	}

	public override async save(): Promise<void> { await this.model?.save(new AbortController().signal); }
	public override reportSaveError(error: unknown): void { this.showError(error); }
	public discardWorkingCopyOnClose(): void { this.discardOnClose = true; }
	public override clearInput(): void {
		// The pane host also clears the input when create() fails before the controls exist.
		if (!this.viewCreated) { return; }
		this.resetTools();
		this.citationCheck?.abort();
		this.pendingCitation = undefined;
		this.find.clearInput();
		this.editorLayout.setSideVisible('left', false);
		this.navigation.resetOutline();
		this.dismissSelectionToolbar();
		this.selectingText = false;
		this.cancelWheelZoom();
		this.wheelNavigation = undefined;
		this.zoomRefinement.cancel();
		this.clearZoomDetail();
		this.pageRender?.controller.abort();
		this.pageTurnDelay.cancel();
		this.pageRender = undefined;
		this.pagePaint = undefined;
		this.displayedPage = undefined;
		this.renderedDimension = initialRasterDimension;
		this.textLifetime.clear(); this.cancelStroke(); this.selectTool(undefined);
		this.continuous = undefined; this.continuousLifetime.clear(); this.activeView = this.pagedView; this.stage = this.pagedView?.domNode; this.scrollMode = PdfScrollMode.Paged;
		this.rasterWorker.reset();
		if (this.pageScroll) { this.surface = this.pageScroll.element; this.surface.hidden = false; }
		this.pageLifetime.clear(); this.inputLifetime.clear(); this.discardOnClose = false; this.model = undefined; this.pageNumber = 1;
		this.regionLatency = 0;
		this.pagedView?.clear(); this.annotations.clear();
		this.pageScroll?.scrollTo(0, 0);
		this.progress.classList.remove('load-error');
		this.progress.textContent = '';
		this.setLoading(false);
		this.pageInput.value = '1';
		this.pageCount.textContent = '/–';
		this.editorLayout.setSideVisible('right', false);
		this.updateControls();
	}
	public override focus(): void {
		if (this.tools.value?.visible) { this.tools.value.focus(); }
		else { this.surface.focus(); }
	}
	public override setVisible(visible: boolean): void {
		if (!visible) {
			if (this.find?.visible) { this.find.close(); }
			this.continuous?.retainViewport();
			this.zoomRefinement.cancel();
			this.clearZoomDetail();
		}
		super.setVisible(visible);
		if (visible) {
			this.continuous?.layout(this.zoom);
			this.scheduleRasterRefinement();
		}
	}
	public override layout(_dimension: IDimension): void {
		this.flushWheelZoom();
		this.editorLayout.layout();
		this.updateZoom();
		this.restorePendingViewState();
	}
	public saveViewState(): unknown { return { page: this.pageNumber }; }
	public restoreViewState(state: unknown): void {
		// Older states included a per-file mode. The profile now owns that preference.
		if (state && typeof state === 'object' && 'page' in state) { state = state.page; }
		if (typeof state === 'number' && Number.isSafeInteger(state) && state > 0) {
			const number = state;
			this.savedPage = number;
			this.pendingViewState = true;
			this.restorePendingViewState();
		}
	}

	private restorePendingViewState(): void {
		// Startup restores inactive panes before their page and viewport are ready.
		if ((!this.pendingViewState && !this.pendingCitation) || !this.displayedPage || this.busy || this.isNavigating()
			|| this.readingArea.clientWidth === 0 || this.readingArea.clientHeight === 0) { return; }
		const restore = this.pendingViewState;
		this.pendingViewState = false;
		const model = this.model;
		const number = this.savedPage;
		const mode = this.configuration.getValue<PdfScrollMode>(pdfScrollModeSetting);
		void this.setScrollMode(mode).then(() => {
			if (this.model !== model || !model || this.configuration.getValue<PdfScrollMode>(pdfScrollModeSetting) !== mode) { return; }
			if (this.pendingCitation) {
				const target = this.pendingCitation;
				this.pendingCitation = undefined;
				return this.openCitation(model, target);
			}
			if (restore && !this.citationCheck && !this.find.active && this.savedPage === number && number !== this.pageNumber) { return this.showPage(number, { background: true }); }
		});
	}

}
