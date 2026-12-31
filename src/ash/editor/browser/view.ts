import { Emitter } from '../../base/common/event.js';
import { getTextViewFeatures, onDidChangeTextViewFeatures, type TextViewFeatureContext, type TextViewFeature } from './view/viewFeatures.js';
import type { IMouseWheelEvent } from '../../base/browser/mouseEvent.js';
import { Event } from '../../base/common/event.js';
import { addDisposableListener, getClientArea, h } from '../../base/browser/dom.js';
import { FastDomNode } from '../../base/browser/fastDomNode.js';
import { PixelRatio, type IPixelRatioMonitor } from '../../base/browser/pixelRatio.js';
import { disposableWindowTimeout, runAtThisOrScheduleAtNextAnimationFrame } from '../../base/browser/scheduler.js';
import { DisposableMap, DisposableStore, MutableDisposable, markAsSingleton, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { type ISize } from '../../base/common/layout.js';
import { clamp, isFiniteNumber } from '../../base/common/numbers.js';
import { resolveEditorIndentationOptions, type EditorIndentationOptions, type ResolvedEditorIndentationOptions } from '../common/core/misc/indentation.js';
import { Position } from '../common/core/position.js';
import { type IDimension } from '../common/core/2d/dimension.js';
import { ScrollType } from '../common/editorCommon.js';
import { Range } from '../common/core/range.js';
import { TextModel } from '../common/model/textModel.js';
import { type IViewModel, type EditorScrollPosition, type TextMeasurer } from '../common/viewModel.js';
import { ViewEventHandler } from '../common/viewEventHandler.js';
import * as viewEvents from '../common/viewEvents.js';
import { type EditorVisualLineProjection } from '../common/viewModel/modelLineProjection.js';
import { EditorLineWrapping, EditorOption, type EditorLayoutInfo, type EditorMinimapOptions, type FindComputedEditorOptionValueById, RenderLineNumbersType, isWrappingIndent, WrappingIndent } from '../common/config/editorOptions.js';
import { type FontInfo } from '../common/config/fontInfo.js';
import { type EditorViewportChange, EditorViewportChangeReason, type EditorViewportLayout, ViewLayout } from '../common/viewLayout/viewLayout.js';
import { type ClientPoint, type EditorHitTarget, EditorHitTargetKind, hitTestStanzaVisualEditorPoint } from '../common/viewModel/pointerHitTest.js';
import { applyFontInfo } from './config/domFontInfo.js';
import { EditorConfiguration } from './config/editorConfiguration.js';
import { DecorationsOverlay } from './viewParts/decorations/decorations.js';
import { type SemanticTokenSource } from './viewParts/viewLines/viewLine.js';
import { getTextGraphemeBoundaries } from '../common/core/textSegmentation.js';
import { Margin } from './viewParts/margin/margin.js';
import { GlyphMarginWidgets } from './viewParts/glyphMargin/glyphMargin.js';
import { GlyphMarginLane } from '../common/model.js';
import { Rulers } from './viewParts/rulers/rulers.js';
import { GpuMarkOverlay } from './viewParts/gpuMark/gpuMark.js';
import { RulersGpu } from './viewParts/rulersGpu/rulersGpu.js';
import { EditorScrollbar } from './viewParts/editorScrollbar/editorScrollbar.js';
import { LineNumbersOverlay } from './viewParts/lineNumbers/lineNumbers.js';
import { BlockDecorations } from './viewParts/blockDecorations/blockDecorations.js';
import { CurrentLineHighlightOverlay, CurrentLineMarginHighlightOverlay } from './viewParts/currentLineHighlight/currentLineHighlight.js';
import { LinesDecorationsOverlay } from './viewParts/linesDecorations/linesDecorations.js';
import { MarginViewLineDecorationsOverlay } from './viewParts/marginDecorations/marginDecorations.js';
import { SelectionsOverlay } from './viewParts/selections/selections.js';
import { ViewCursors } from './viewParts/viewCursors/viewCursors.js';
import { WhitespaceOverlay } from './viewParts/whitespace/whitespace.js';
import { DecorationsOverviewRuler } from './viewParts/overviewRuler/decorationsOverviewRuler.js';
import { OverviewRuler } from './viewParts/overviewRuler/overviewRuler.js';
import { ScrollDecorationViewPart } from './viewParts/scrollDecoration/scrollDecoration.js';
import { ViewContentWidgets } from './viewParts/contentWidgets/contentWidgets.js';
import { ViewOverlayWidgets } from './viewParts/overlayWidgets/overlayWidgets.js';
import { type ViewPart } from './view/viewPart.js';
import { ViewContext } from '../common/viewModel/viewContext.js';
import type { IColorTheme } from '../../platform/theme/common/themeService.js';
import type { IContentWidget, IEditorAriaOptions, IGlyphMarginWidget, IOverlayWidget, IViewZoneChangeAccessor } from './editorBrowser.js';
import { ContentViewOverlays, MarginViewOverlays } from './view/viewOverlays.js';
import { ViewLines } from './viewParts/viewLines/viewLines.js';
import { ViewLinesGpu } from './viewParts/viewLinesGpu/viewLinesGpu.js';
import { ViewGpuContext } from './gpu/viewGpuContext.js';
import { EditorSemanticHighlightingConfiguration } from '../common/config/editorConfigurationSchema.js';
import type { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { ViewZones } from './viewParts/viewZones/viewZones.js';
import { type HorizontalPosition, RenderingContext } from './view/renderingContext.js';
import { ViewportData } from '../common/viewLayout/viewLinesViewportData.js';
import { ViewController, type ICommandDelegate, type ViewControllerOptions } from './view/viewController.js';
import { type AbstractEditContext, type EditContextCharacterBounds, type EditContextOptions } from './controller/editContext/editContext.js';
import { type IClipboardCopyEvent, type IClipboardPasteEvent } from './controller/editContext/clipboardUtils.js';
import { NativeEditContext, type NativeEditContextOptions } from './controller/editContext/native/nativeEditContext.js';
import { TextAreaEditContext } from './controller/editContext/textArea/textAreaEditContext.js';
import { MouseHandler, type IPointerHandlerHelper } from './controller/mouseHandler.js';
import { PointerHandlerLastRenderData } from './controller/mouseTarget.js';
import './widget/codeEditor/editor.css';

interface BrowserCaretPosition {
	readonly offsetNode: Node;
	readonly offset: number;
}

interface BrowserCaretRange {
	readonly startContainer: Node;
	readonly startOffset: number;
}

interface BrowserCaretDocument {
	caretPositionFromPoint?(x: number, y: number): BrowserCaretPosition | null;
	caretRangeFromPoint?(x: number, y: number): BrowserCaretRange | null;
}

export type EditorViewportPresentation = 'document' | 'embedded';

export enum EditorTextDirection {
	Auto = 'auto',
	LeftToRight = 'ltr',
	RightToLeft = 'rtl',
}

/** Chooses which component renders the visible focus outline for an Stanza viewport. */
export type EditorFocusOutlineOwner = 'editor' | 'host';

/** Space reserved around the editor's projected text rows. */
export interface EditorViewportPadding {
	readonly right: number;
	readonly left: number;
}

export interface EditorViewportOptions {
	readonly container: HTMLElement;
	/** Reused by the Widget across model attachments; View owns its children. */
	readonly rootDomNode?: HTMLDivElement;
	readonly overflowWidgetsDomNode?: HTMLElement;
	readonly viewModel: IViewModel;
	readonly commandDelegate: ICommandDelegate;
	readonly controller?: ViewControllerOptions;
	readonly configuration: EditorConfiguration;
	readonly theme: IColorTheme;
	readonly dimension?: IDimension;
	/** The host supplies aligned geometry before this View's first scheduled paint. */
	readonly deferInitialRender?: boolean;
	readonly padding?: EditorViewportPadding;
	readonly ariaLabel?: string;
	readonly textMeasurer?: TextMeasurer & { refresh?(): boolean; };
	readonly semanticTokenSource?: SemanticTokenSource;
	readonly configurationService?: IConfigurationService;
	readonly presentation?: EditorViewportPresentation;
	/** `host` delegates the visible focus outline to the viewport's direct host. */
	readonly focusOutlineOwner?: EditorFocusOutlineOwner;
	readonly indentation?: EditorIndentationOptions;
	/** Browser text-direction input; automatic direction is the default. */
	readonly textDirection?: EditorTextDirection;
}

export interface EditorContentPosition {
	readonly left: number;
	readonly top: number;
	readonly height: number;
}

/**
 * Read-only browser projection of one Stanza text model.
 *
 * The common viewport owns layout math. This component owns the scroll host,
 * measurement inputs, and ordered visual-part lifecycle; individual parts own
 * their projected DOM and canvas surfaces.
 */
export class View extends ViewEventHandler {
	readonly domNode: FastDomNode<HTMLDivElement>;
	readonly onDidChangeLayout: Event<EditorViewportChange>;
	readonly onWillCopy: Event<IClipboardCopyEvent>;
	readonly onWillCut: Event<IClipboardCopyEvent>;
	readonly onWillPaste: Event<IClipboardPasteEvent>;
	readonly controller: ViewController;
	private _fontInfo: FontInfo;
	private readonly model: TextModel;
	private readonly viewport: ViewLayout;
	private readonly contentElement: HTMLDivElement;
	private readonly contentNode: FastDomNode<HTMLDivElement>;
	private readonly textMetricsElement: HTMLSpanElement;
	private readonly accessibilityStatus: Text;
	private readonly viewContext: ViewContext;
	private readonly viewParts: ViewPart[] = [];
	private readonly featureScopes = new DisposableMap<string, DisposableStore & { readonly feature: TextViewFeature; }>();
	private readonly featureTokensChanged = this._register(new Emitter<void>());
	private readonly scrollbar: EditorScrollbar;
	private readonly viewGpuContext: ViewGpuContext | undefined;
	private readonly viewLines: ViewLines;
	private readonly viewLinesGpu: ViewLinesGpu | undefined;
	private readonly viewZones: ViewZones;
	private readonly contentWidgets: ViewContentWidgets;
	private readonly overlayWidgets: ViewOverlayWidgets;
	private readonly glyphMarginWidgets: GlyphMarginWidgets;
	private readonly margin: Margin;
	private readonly contentViewOverlays: ContentViewOverlays;
	private readonly marginViewOverlays: MarginViewOverlays;
	private readonly decorations: DecorationsOverlay;
	private readonly viewCursors: ViewCursors;
	private readonly textMeasurer: TextMeasurer & { refresh?(): boolean; };
	private readonly viewModel: IViewModel;
	readonly coordinatesConverter: IViewModel['coordinatesConverter'];
	readonly cursorConfig: IViewModel['cursorConfig'];
	private readonly presentation: EditorViewportPresentation;
	private readonly focusOutlineOwner: EditorFocusOutlineOwner;
	private readonly padding: EditorViewportPadding;
	private readonly indentation: ResolvedEditorIndentationOptions;
	private readonly textDirection: EditorTextDirection;
	private readonly editorConfiguration: EditorConfiguration;
	private readonly pixelRatio: IPixelRatioMonitor;
	private changingLayout = false;
	private projectionRevision = 0;
	private inputRenderQueued = false;
	private pendingInputFrame: { version: number; started: number; } | undefined;
	private readonly pendingRender = this._register(new MutableDisposable<IDisposable>());
	private renderedLayout: EditorViewportLayout | undefined;
	private glyphMarginLanesDirty = true;
	private marginOnly = false;

	get currentLayout(): EditorViewportLayout {
		return this.viewport.layout;
	}

	getLayoutInfo(): EditorLayoutInfo {
		return this.editorConfiguration.options.get(EditorOption.layoutInfo);
	}

	getOption<T extends EditorOption>(id: T): FindComputedEditorOptionValueById<T> {
		return this.editorConfiguration.options.get(id);
	}

	get fontInfo(): FontInfo {
		return this._fontInfo;
	}

	constructor(options: EditorViewportOptions) {
		validateEditorViewportOptions(options);
		super();
		const ownerDocument = options.container.ownerDocument;
		const ownerWindow = ownerDocument.defaultView;
		if (!ownerWindow) throw new ReferenceError('Editor viewport requires a browser window');
		this.pixelRatio = PixelRatio.getInstance(ownerWindow);
		if (!(options.viewModel.model instanceof TextModel)) throw new TypeError('Editor view requires the editor text model implementation');
		const viewport = options.viewModel.viewLayout;
		if (!(viewport instanceof ViewLayout)) throw new TypeError('Editor view requires the editor view layout implementation');
		if (options.rootDomNode && (options.rootDomNode.parentElement !== options.container || options.rootDomNode.childNodes.length > 0)) {
			throw new TypeError('Editor view requires an empty root in its container');
		}
		this.viewModel = options.viewModel;
		this.model = options.viewModel.model;
		this.domNode = new FastDomNode(options.rootDomNode ?? h(ownerDocument, 'div'));
		this.contentElement = h(ownerDocument, 'div');
		this.contentNode = new FastDomNode(this.contentElement);
		this.textMetricsElement = h(ownerDocument, 'span');
		const accessibilityStatusElement = h(ownerDocument, 'div');
		this.accessibilityStatus = ownerDocument.createTextNode('');
		accessibilityStatusElement.append(this.accessibilityStatus);
		this.presentation = options.presentation ?? 'document';
		this.focusOutlineOwner = options.focusOutlineOwner ?? 'editor';
		this.editorConfiguration = options.configuration;
		const mouseStyle = this.editorConfiguration.options.get(EditorOption.mouseStyle);
		this.padding = resolveEditorViewportPadding(options.padding);
		this.indentation = resolveEditorIndentationOptions(options.indentation);
		this.textDirection = options.textDirection ?? EditorTextDirection.Auto;
		this.domNode.domNode.className = 'stanza-editor';
		this.domNode.domNode.classList.add(`stanza-editor-${this.presentation}`);
		this.domNode.domNode.classList.add(`stanza-editor-focus-owner-${this.focusOutlineOwner}`);
		this.domNode.domNode.classList.add(`stanza-editor-direction-${this.textDirection}`);
		this.domNode.domNode.classList.add(`stanza-editor-mouse-${mouseStyle}`);
		this.domNode.domNode.classList.toggle('hide-line-numbers', options.configuration.options.get(EditorOption.lineNumbers).renderType === RenderLineNumbersType.Off);
		this.domNode.domNode.style.tabSize = String(this.indentation.tabSize);
		this.domNode.domNode.style.setProperty('--stanza-editor-padding-left', `${this.padding.left}px`);
		this.domNode.domNode.style.setProperty('--stanza-editor-padding-right', `${this.padding.right}px`);
		this.domNode.domNode.dir = this.textDirection;
		this.domNode.domNode.classList.toggle('word-wrapped', this.softWrapping);
		// The text input owns the Tab stop; region focus still delegates to that input.
		this.domNode.domNode.tabIndex = -1;
		this.domNode.domNode.setAttribute('role', 'region');
		this.domNode.domNode.setAttribute('aria-label', options.ariaLabel ?? 'Stanza editor');
		this.contentNode.setClassName('stanza-editor-content');
		this.textMetricsElement.className =
			'stanza-editor-text-metrics';
		this.textMetricsElement.setAttribute('aria-hidden', 'true');
		accessibilityStatusElement.className = 'stanza-editor-accessibility-status';
		accessibilityStatusElement.setAttribute('aria-live', 'polite');
		accessibilityStatusElement.setAttribute('aria-atomic', 'true');
		this.domNode.domNode.append(this.contentElement, this.textMetricsElement, accessibilityStatusElement);
		if (options.rootDomNode) {
			this._register(toDisposable(() => {
				this.domNode.domNode.replaceChildren();
			}));
		} else {
			options.container.append(this.domNode.domNode);
			this._register(toDisposable(() => this.domNode.domNode.remove()));
		}
		this._fontInfo = this.editorConfiguration.options.get(EditorOption.fontInfo);
		applyFontInfo(this.domNode.domNode, this.fontInfo);
		// The default measurer reads its font once, after the configured declaration
		// is installed. A caller-owned measurer still refreshes for this new View.
		this.textMeasurer = options.textMeasurer ?? new BrowserTextMeasurer(this.textMetricsElement, this.editorConfiguration);
		if (options.textMeasurer) this.textMeasurer.refresh?.();
		const spaceWidth = this.fontInfo.spaceWidth;
		this.cursorConfig = this.viewModel.cursorConfig;
		this.coordinatesConverter = this.viewModel.coordinatesConverter;
		this.viewport = viewport;
		this.onDidChangeLayout = viewport.onDidChange;
		this._register(viewport.onDidChange(event => {
			// Scroll offsets and horizontal extent already reach the interested
			// parts through ViewScrollChangedEvent. A growing line does not
			// invalidate every widget, gutter and visible text row.
			if (event.reason !== EditorViewportChangeReason.Scroll && event.reason !== EditorViewportChangeReason.ContentWidth) {
				for (const part of this.viewParts) part.forceShouldRender();
			}
			this.scheduleProjection();
		}));
		this.viewContext = new ViewContext(this.editorConfiguration, options.theme, this.viewModel);
		// Update the shared theme before Parts handle the same theme event.
		this.viewModel.addViewEventHandler(this);
		this._register(toDisposable(() => this.viewModel.removeViewEventHandler(this)));
		this.scrollbar = this.registerViewPart(new EditorScrollbar(this.viewContext, this.contentNode, this.domNode, this.domNode));
		this.domNode.domNode.prepend(this.scrollbar.getDomNode().domNode);
		let gpuContext: ViewGpuContext | undefined;
		try {
			gpuContext = this.editorConfiguration.options.get(EditorOption.experimentalGpuAcceleration) === 'on'
				&& this.domNode.domNode.ownerDocument.defaultView?.navigator.gpu
				? this._register(new ViewGpuContext(this.viewContext, lineNumber => {
					const visualLine = this.visualProjection.lineAt(lineNumber - 1);
					if (!visualLine || visualLine.projectionData?.injectionOffsets) return [];
					const tokens = options.semanticTokenSource?.getLineTokens(visualLine.logicalLineIndex);
					if (!tokens?.length) return [];
					if (visualLine.startColumn === 0 && tokens[tokens.length - 1]!.endColumn <= visualLine.endColumn) return tokens;
					return tokens.flatMap(token => {
						const startColumn = Math.max(token.startColumn, visualLine.startColumn);
						const endColumn = Math.min(token.endColumn, visualLine.endColumn);
						return endColumn > startColumn ? [{ ...token, startColumn: startColumn - visualLine.startColumn, endColumn: endColumn - visualLine.startColumn }] : [];
					});
				}, theme => {
					const preference = options.configurationService?.getValue<boolean | 'configuredByTheme'>(EditorSemanticHighlightingConfiguration);
					return preference === true || (preference !== false && theme.semanticHighlighting === true);
				}))
				: undefined;
		} catch {
			// An optional rendering backend must not prevent the editor from opening.
			gpuContext = undefined;
		}
		this.viewGpuContext = gpuContext;
		if (options.configurationService) {
			this._register(options.configurationService.onDidChangeConfiguration(event => {
				if (!event.affectsConfiguration(EditorSemanticHighlightingConfiguration)) return;
				this.viewGpuContext?.refreshSemanticStyles(this.viewContext.theme.value);
				this.viewLines.onTokensChanged();
				this.featureTokensChanged.fire();
				this.scheduleProjection();
			}));
		}
		this.controller = this._register(new ViewController(this, options.viewModel, options.controller ?? {}, options.commandDelegate, controller => {
			const input = createEditContext(this.viewContext, this.scrollbar.getDomNode().domNode, {
				...options.controller,
				readOnly: options.viewModel.cursorConfig.readOnly,
				textDirection: this.editorTextDirection,
				ownerId: controller.ownerId,
				characterBoundsProvider: modelOffset => this.characterBoundsAt(modelOffset),
				viewController: controller,
				viewport: this,
			});
			this.scrollbar.getDomNode().domNode.append(input.domNode.domNode);
			return this.registerViewPart(input);
		}));
		this.onWillCopy = this.controller.editContext.onWillCopy;
		this.onWillCut = this.controller.editContext.onWillCut;
		this.onWillPaste = this.controller.editContext.onWillPaste;
		this.viewZones = this.registerViewPart(new ViewZones(this.viewContext));
		this.contentWidgets = this.registerViewPart(new ViewContentWidgets(this.viewContext, this.domNode));
		this.overlayWidgets = this.registerViewPart(new ViewOverlayWidgets(this.viewContext, {
			viewDomNode: this.domNode.domNode,
			requestRender: () => this.scheduleProjection(),
		}));
		this.viewLines = this.registerViewPart(new ViewLines(this.viewContext, {
			host: this.contentElement,
			model: this.model,
			readVisualProjection: () => this.visualProjection,
			readProjectionRevision: () => this.projectionRevision,
			isInputPending: () => this.inputRenderQueued,
			semanticTokenSource: options.semanticTokenSource,
			semanticHighlightingEnabled: theme => {
				const preference = options.configurationService?.getValue<boolean | 'configuredByTheme'>(EditorSemanticHighlightingConfiguration);
				return preference === true || (preference !== false && theme.semanticHighlighting === true);
			},
			configuration: this.editorConfiguration,
			themeType: options.theme.colorScheme,
			tabSize: this.indentation.tabSize,
			textMeasurer: this.textMeasurer,
			viewGpuContext: this.viewGpuContext,
		}));
		this.viewLinesGpu = this.viewGpuContext
			? this.registerViewPart(new ViewLinesGpu(this.viewContext, this.viewGpuContext, () => {
				// A backend transition changes retained row content even when the model
				// and viewport are unchanged; scheduling alone does not dirty those rows.
				this.viewLines.onFlushed();
				this.viewLines.forceShouldRender();
				this.scheduleProjection();
			}))
			: undefined;
		this.contentViewOverlays = this.registerViewPart(new ContentViewOverlays(this.viewContext, this.contentElement));
		this.decorations = new DecorationsOverlay(this.viewContext, () => this.textLeft);
		this.contentViewOverlays.addDynamicOverlay(new CurrentLineHighlightOverlay(this.viewContext));
		this.contentViewOverlays.addDynamicOverlay(new SelectionsOverlay(this.viewContext, this.viewModel, this.model, this.contentElement, () => this.visualProjection, () => this.textLeft, this.textMeasurer));
		// Opaque decoration backgrounds must be painted before indentation and bracket guides.
		this.contentViewOverlays.addDynamicOverlay(this.decorations);

		this.contentViewOverlays.addDynamicOverlay(new WhitespaceOverlay(
			this.viewContext,
			this.model,
			this.viewModel,
			this.contentElement,
			() => this.visualProjection,
			() => this.textLeft,
			this.textMeasurer,
		));
		this.viewCursors = this.registerViewPart(new ViewCursors(this.viewContext, {
			host: this.contentElement,
			semanticTokenSource: options.semanticTokenSource,
			readVisualProjection: () => this.visualProjection,
			readTextLeft: () => this.textLeft,
			textMeasurer: this.textMeasurer,
		}, this.model, this.viewModel));
		const blockDecorations = this.registerViewPart(new BlockDecorations(this.viewContext));
		this.margin = this.registerViewPart(new Margin(this.viewContext));
		this.marginViewOverlays = this.registerViewPart(new MarginViewOverlays(this.viewContext, this.contentElement));
		this.marginViewOverlays.addDynamicOverlay(new CurrentLineMarginHighlightOverlay(this.viewContext));
		this.marginViewOverlays.addDynamicOverlay(new MarginViewLineDecorationsOverlay(this.viewContext));
		this.marginViewOverlays.addDynamicOverlay(new LinesDecorationsOverlay(this.viewContext));
		this.marginViewOverlays.addDynamicOverlay(new LineNumbersOverlay(this.viewContext, {
			viewModel: this.viewModel,
			readVisualProjection: () => this.visualProjection,
		}));
		this.glyphMarginWidgets = this.registerViewPart(new GlyphMarginWidgets(this.viewContext));
		this.margin.getDomNode().domNode.append(this.viewZones.marginDomNode.domNode, this.marginViewOverlays.getDomNode().domNode, this.glyphMarginWidgets.domNode.domNode);
		let rulersDomNode: HTMLElement | undefined;
		if (this.viewLinesGpu) {
			this.marginViewOverlays.addDynamicOverlay(new GpuMarkOverlay(this.viewContext, this.viewGpuContext!));
			this.registerViewPart(new RulersGpu(
				this.viewContext,
				this.viewGpuContext!,
			));
		} else {
			rulersDomNode = this.registerViewPart(new Rulers(this.viewContext, {
				host: this.contentElement,
				readTextLeft: () => this.textLeft,
			})).domNode.domNode;
		}
		const featureContext: Omit<TextViewFeatureContext, 'register' | 'registerPart' | 'registerContentOverlay'> = {
			context: this.viewContext, host: this.domNode.domNode, contentHost: this.contentElement,
			model: this.model, viewModel: this.viewModel, textMeasurer: this.textMeasurer,
			semanticTokenSource: options.semanticTokenSource,
			semanticHighlightingEnabled: theme => {
				const preference = options.configurationService?.getValue<boolean | 'configuredByTheme'>(EditorSemanticHighlightingConfiguration);
				return preference === true || (preference !== false && theme.semanticHighlighting === true);
			},
			readLayout: () => this.viewport.layout,
			readVisualProjection: () => this.visualProjection,
			readProjectionRevision: () => this.projectionRevision,
			readTextLeft: () => this.textLeft,
			scrollTo: position => this.scrollTo(position),
			requestRender: () => this.scheduleProjection(),
			onDidChangeTokens: this.featureTokensChanged.event,
		};
		const refreshFeatures = () => {
			const active = new Set<string>();
			for (const feature of getTextViewFeatures()) {
				const lifetime = new DisposableStore();
				const context: TextViewFeatureContext = {
					...featureContext,
					register: value => lifetime.add(value),
					registerPart: part => {
						lifetime.add(part);
						this.viewParts.push(part);
						lifetime.add(toDisposable(() => {
							const index = this.viewParts.indexOf(part);
							if (index >= 0) this.viewParts.splice(index, 1);
						}));
						return part;
					},
					registerContentOverlay: overlay => lifetime.add(this.contentViewOverlays.registerDynamicOverlay(overlay, this.decorations)),
				};
				if (feature.when && !feature.when(context)) { lifetime.dispose(); continue; }
				active.add(feature.id);
				if (this.featureScopes.get(feature.id)?.feature === feature) { lifetime.dispose(); continue; }
				this.featureScopes.deleteAndDispose(feature.id);
				try {
					feature.install(context);
					this.featureScopes.set(feature.id, Object.assign(lifetime, { feature }));
				} catch (error) { lifetime.dispose(); onUnexpectedError(error); }
			}
			for (const id of this.featureScopes.keys()) if (!active.has(id)) this.featureScopes.deleteAndDispose(id);
			this.scheduleProjection();
		};
		this._register(onDidChangeTextViewFeatures(refreshFeatures));
		this._register(this.editorConfiguration.onDidChange(refreshFeatures));
		refreshFeatures();
		const decorationsOverviewRuler = this.registerViewPart(new DecorationsOverviewRuler(this.viewContext));
		const scrollDecoration = this.registerViewPart(new ScrollDecorationViewPart(this.viewContext, this.domNode.domNode));

		// Paint selection and decoration backgrounds before glyphs, including opaque theme colors.
		// Parts own their nodes; the host owns the visual stacking order.
		this.contentElement.append(
			this.contentViewOverlays.getDomNode().domNode,
			this.viewLines.getDomNode().domNode,
			this.viewCursors.getDomNode().domNode,
			this.contentWidgets.domNode.domNode,
			this.viewZones.domNode.domNode,
			...(rulersDomNode ? [rulersDomNode] : []),
		);
		this.domNode.domNode.append(
			...(this.viewGpuContext ? [this.viewGpuContext.canvas.domNode] : []),
			blockDecorations.domNode.domNode,
			this.margin.getDomNode().domNode,
			this.overlayWidgets.getDomNode().domNode,
			scrollDecoration.getDomNode().domNode,
		);
		const overviewRulerLayout = this.scrollbar.getOverviewRulerLayoutInfo();
		overviewRulerLayout.parent.insertBefore(decorationsOverviewRuler.getDomNode(), overviewRulerLayout.insertBefore);
		this._register(addDisposableListener(decorationsOverviewRuler.getDomNode(), 'pointerdown', (event: PointerEvent) => this.delegateVerticalScrollbarPointerDown(event)));
		this._register(new MouseHandler(this.viewContext, this.controller, this.createPointerHandlerHelper()));
		const overflowWidgetsHost = options.overflowWidgetsDomNode ?? ownerDocument.body;
		overflowWidgetsHost.append(
			this.contentWidgets.overflowingContentWidgetsDomNode.domNode,
			this.overlayWidgets.overflowingOverlayWidgetsDomNode.domNode,
		);
		this.updateAccessibilityStatus();
		const semanticTokenSource = options.semanticTokenSource;
		const updateTokenReadiness = () => this.domNode.domNode.classList.toggle('tokens-ready', this.textModel.tokenization.modelVersion === this.textModel.version && this.textModel.tokenization.tokenCount > 0);
		updateTokenReadiness();
		if (semanticTokenSource) {
			const refreshSemanticTokens = () => {
				updateTokenReadiness();
				this.viewLines.onTokensChanged();
				this.viewLines.forceShouldRender();
				this.viewLinesGpu?.forceShouldRender();
				this.viewCursors.forceShouldRender();
				this.featureTokensChanged.fire();
				this.scheduleProjection();
			};
			if (semanticTokenSource === this.textModel.tokenization.renderedTokens) {
				// ViewModel already delivers lexical changes with their affected rows.
				// The composite source also emits those changes without ranges.
				this._register(this.textModel.onDidChangeTokens(updateTokenReadiness));
				const documentTokens = this.textModel.tokenization.semanticTokens;
				if (documentTokens) {
					let hadTokens = documentTokens.lines.length > 0;
					this._register(documentTokens.onDidChange(() => {
						// Version notifications from an empty semantic provider
						// leave the lexical row invalidations intact.
						const hasTokens = documentTokens.lines.length > 0;
						const refresh = hadTokens || hasTokens;
						hadTokens = hasTokens;
						if (refresh) refreshSemanticTokens();
					}));
				}
			} else {
				this._register(semanticTokenSource.onDidChange(refreshSemanticTokens));
			}
		}
		const fontSet = ownerDocument.fonts;
		if (fontSet) {
			this._register(addDisposableListener(fontSet, 'loadingdone', () => {
				this.refreshFontMetrics();
			}));
		}

		this._register(this.editorConfiguration.onDidChange(event => {
			if (event.hasChanged(EditorOption.mouseStyle)) {
				for (const style of ['text', 'default', 'copy']) {
					this.domNode.domNode.classList.toggle(`stanza-editor-mouse-${style}`, style === this.editorConfiguration.options.get(EditorOption.mouseStyle));
				}
			}
			if (event.hasChanged(EditorOption.fontInfo)) this.applyFontConfiguration();
			else if (event.hasChanged(EditorOption.disableMonospaceOptimizations)) this.refreshFontMetrics(true);
			if (event.hasChanged(EditorOption.wrappingInfo)) {
				this.domNode.domNode.classList.toggle('word-wrapped', this.softWrapping);
			}
			if (!this.changingLayout && event.hasChanged(EditorOption.layoutInfo)) {
				const layoutInfo = this.editorConfiguration.options.get(EditorOption.layoutInfo);
				this.domNode.setWidth(layoutInfo.width);
				this.domNode.setHeight(layoutInfo.height);
				// Configuration can change before the view-model finishes publishing cursor and line events.
				this.scheduleProjection();
			}
		}));
		this._register(this.pixelRatio.onDidChange(() => this.render(false, true)));
		this._register(this.featureScopes);
		this.layout(options.dimension ?? getClientArea(this.domNode.domNode));
		// An explicitly empty viewport is staged by its host. Its pending render
		// can consume the final dimensions instead of painting an interim view.
		if (!options.deferInitialRender && (options.dimension?.width !== 0 || options.dimension.height !== 0)) this.render(true, false);
	}

	private get softWrapping(): boolean {
		return this.editorConfiguration.options.get(EditorOption.wrappingInfo).wrappingColumn > 0;
	}

	private get minimap(): EditorMinimapOptions {
		return this.editorConfiguration.options.get(EditorOption.minimap);
	}

	get viewportLayout(): EditorViewportLayout {
		return this.viewport.layout;
	}

	get textModel(): TextModel {
		return this.model;
	}

	get lineWrapping(): EditorLineWrapping {
		return this.softWrapping
			? EditorLineWrapping.On
			: EditorLineWrapping.Off;
	}

	get wrappingIndent(): WrappingIndent {
		return this.editorConfiguration.options.get(EditorOption.wrappingIndent);
	}

	/** Returns the browser paragraph direction used by the text projection. */
	get editorTextDirection(): EditorTextDirection {
		return this.textDirection;
	}

	/** Changes only this viewport's visual row projection; document text is unaffected. */
	setLineWrapping(lineWrapping: EditorLineWrapping): EditorViewportLayout {
		if (!Object.values(EditorLineWrapping).includes(lineWrapping)) {
			throw new TypeError('Unknown Stanza editor line wrapping mode');
		}
		const nextSoftWrapping = lineWrapping === EditorLineWrapping.On;
		if (nextSoftWrapping === this.softWrapping) return this.viewport.layout;
		this.editorConfiguration.updateOptions({ wordWrap: nextSoftWrapping ? 'on' : 'off' });
		this.domNode.domNode.classList.toggle('word-wrapped', nextSoftWrapping);
		this.render(true, false);
		return this.viewport.layout;
	}

	setWrappingIndent(wrappingIndent: WrappingIndent): EditorViewportLayout {
		if (!isWrappingIndent(wrappingIndent)) {
			throw new TypeError('Unknown Stanza wrapping indent mode');
		}
		if (wrappingIndent === this.wrappingIndent) return this.viewport.layout;
		this.editorConfiguration.updateOptions({ wrappingIndent: rawWrappingIndent(wrappingIndent) });
		this.render(true, false);
		return this.viewport.layout;
	}

	/** Returns the current measured visual-row mapping for browser interactions. */
	getVisualLineProjection(): EditorVisualLineProjection {
		return this.visualProjection;
	}

	/** Measures text with the same font metrics used by the rendered viewport. */
	measureTextWidth(text: string): number {
		return this.textMeasurer.measureLineWidth(text);
	}

	getLineWidth(lineNumber: number): number {
		return this.viewLines.getLineWidth(lineNumber);
	}

	resetLineWidthCaches(): void {
		this.viewLines.resetLineWidthCaches();
	}

	layout(size: ISize = getClientArea(this.domNode.domNode)): EditorViewportLayout {
		this.changingLayout = true;
		try {
			this.editorConfiguration.observeContainer(size);
			return this.layoutViewport(size);
		} finally {
			this.changingLayout = false;
		}
	}

	writeScreenReaderContent(reason: string): void {
		this.controller.editContext.writeScreenReaderContent(reason);
	}

	focus(): void {
		this.controller.editContext.focus();
	}

	isFocused(): boolean {
		return this.controller.editContext.isFocused();
	}

	isWidgetFocused(): boolean {
		const activeElement = this.domNode.domNode.ownerDocument.activeElement;
		return activeElement !== null && this.domNode.domNode.contains(activeElement);
	}

	refreshFocusState(): void {
		this.controller.editContext.refreshFocusState();
	}

	setAriaOptions(options: IEditorAriaOptions): void {
		this.controller.editContext.setAriaOptions(options);
	}

	/** Inline diffs use the original editor for line numbers and alignment only. */
	setMarginOnly(marginOnly: boolean): void {
		if (this.marginOnly === marginOnly || this.viewLinesGpu) return;
		this.marginOnly = marginOnly;
		this.contentViewOverlays.getDomNode().domNode.hidden = marginOnly;
		if (marginOnly) this.viewLines.clearRenderedLines();
		this.render(false, true);
	}

	render(now: boolean, everything: boolean): void {
		if (everything) {
			this.forceShouldRender();
			for (const viewPart of this.viewParts) viewPart.forceShouldRender();
		}
		if (now) {
			this.pendingInputFrame = undefined;
			this.pendingRender.clear();
			editorRenderingCoordinator.render([() => this.prepareRenderPass()]);
		} else {
			this.scheduleProjection();
		}
	}

	private layoutViewport(size: ISize): EditorViewportLayout {
		this.domNode.setWidth(size.width);
		this.domNode.setHeight(size.height);
		const layout = this.viewport.layout;
		// Grid layout and ResizeObserver may report the same resize before a frame.
		// Geometry stays synchronous; text and canvas rendering consume the final size.
		this.scheduleProjection();
		return layout;
	}

	/** Announces one editor status message through the viewport's live region. */
	announceAccessibilityStatus(message: string): void {
		if (typeof message !== 'string' || message.trim().length === 0) {
			throw new TypeError('Stanza accessibility status must be a non-empty string');
		}
		this.accessibilityStatus.data = message.trim();
	}

	refreshFontMetrics(force = false): EditorViewportLayout {
		if (!this.textMeasurer.refresh?.() && !force) return this.viewport.layout;
		this.viewLines.resetLineWidthCaches();
		this.viewLines.forceShouldRender();
		const layout = this.viewport.layout;
		this.scheduleProjection();
		return layout;
	}

	private applyFontConfiguration(): void {
		this._fontInfo = this.editorConfiguration.options.get(EditorOption.fontInfo);
		applyFontInfo(this.domNode.domNode, this._fontInfo);
		this.refreshFontMetrics(true);
	}

	setLineHeight(lineHeight: number): EditorViewportLayout {
		this.editorConfiguration.updateOptions({ lineHeight });
		return this.viewport.layout;
	}

	changeViewZones(callback: (accessor: IViewZoneChangeAccessor) => void): void {
		if (this.viewZones.changeViewZones(callback)) this.scheduleProjection();
	}

	/** Layout visibility is current even when the zone's DOM is awaiting a frame. */
	isViewZoneVisible(id: string): boolean {
		return this.viewport.getWhitespaceViewportData().some(whitespace => whitespace.id === id && whitespace.height > 0);
	}

	createOverviewRuler(cssClassName: string): OverviewRuler {
		return new OverviewRuler(this.viewContext, cssClassName);
	}

	addContentWidget(widget: IContentWidget): void {
		this.contentWidgets.addWidget(widget);
		this.layoutContentWidget(widget);
	}

	layoutContentWidget(widget: IContentWidget): void {
		this.contentWidgets.setWidgetPosition(widget, widget.getPosition());
		this.scheduleProjection();
	}

	removeContentWidget(widget: IContentWidget): void {
		this.contentWidgets.removeWidget(widget);
	}

	addOverlayWidget(widget: IOverlayWidget): void {
		this.overlayWidgets.addWidget(widget);
		this.layoutOverlayWidget(widget);
	}

	layoutOverlayWidget(widget: IOverlayWidget): void {
		this.overlayWidgets.setWidgetPosition(widget, widget.getPosition());
		this.scheduleProjection();
	}

	removeOverlayWidget(widget: IOverlayWidget): void {
		this.overlayWidgets.removeWidget(widget);
		this.scheduleProjection();
	}

	addGlyphMarginWidget(widget: IGlyphMarginWidget): void {
		this.glyphMarginWidgets.addWidget(widget);
		this.glyphMarginLanesDirty = true;
		this.scheduleProjection();
	}

	layoutGlyphMarginWidget(widget: IGlyphMarginWidget): void {
		if (this.glyphMarginWidgets.setWidgetPosition(widget, widget.getPosition())) {
			this.glyphMarginLanesDirty = true;
			this.scheduleProjection();
		}
	}

	removeGlyphMarginWidget(widget: IGlyphMarginWidget): void {
		this.glyphMarginWidgets.removeWidget(widget);
		this.glyphMarginLanesDirty = true;
		this.scheduleProjection();
	}

	scrollTo(position: EditorScrollPosition): EditorViewportLayout {
		this.viewport.setScrollPosition({ scrollLeft: position.left, scrollTop: position.top }, ScrollType.Immediate);
		const layout = this.viewport.layout;
		this.render(true, false);
		return layout;
	}

	revealPosition(position: Position): EditorViewportLayout {
		this.model.offsetAt(position);
		const layout = this.viewport.layout;
		const visualProjection = this.visualProjection;
		const visualLineIndex = visualProjection.visualLineIndexAt(position);
		const visualLine = visualProjection.lineAt(visualLineIndex)!;
		const lineTop = this.viewport.getVerticalOffsetForLineIndex(visualLineIndex);
		const lineBottom = lineTop + this.viewport.getLineHeightForLineNumber(visualLineIndex + 1);
		let top = layout.scrollPosition.top;
		if (lineTop < top) {
			top = lineTop;
		} else if (lineBottom > top + layout.viewportSize.height) {
			top = lineBottom - layout.viewportSize.height;
		}

		const line = this.model.getLineContent((visualLine.logicalLineIndex) + 1);
		const columnIndex = position.column - 1;
		const domCaretLeft = this.domCaretLeft(visualLineIndex, columnIndex - visualLine.startColumn);
		const caretLeft = domCaretLeft ?? (this.contentTextLeft + (visualLine.wrappedTextIndentWidth ?? 0) +
			this.textMeasurer.measureLineWidth(line.slice(visualLine.startColumn, columnIndex)));
		const caretRight = caretLeft + Math.max(
			1,
			this.textMeasurer.measureLineWidth(' '),
		);
		let left = this.softWrapping ? 0 : layout.scrollPosition.left;
		if (caretLeft < left + this.contentTextLeft) {
			left = caretLeft - this.contentTextLeft;
		} else if (caretRight > left + layout.viewportSize.width) {
			left = caretRight - layout.viewportSize.width;
		}
		return this.scrollTo({ left, top });
	}

	getPositionContentCoordinates(position: Position): EditorContentPosition {
		this.model.offsetAt(position);
		const visualProjection = this.visualProjection;
		const visualLineIndex = visualProjection.visualLineIndexAt(position);
		const visualLine = visualProjection.lineAt(visualLineIndex)!;
		const columnIndex = position.column - 1;
		const domCaretLeft = this.domCaretLeft(visualLineIndex, columnIndex - visualLine.startColumn);
		return Object.freeze({
			left: domCaretLeft ?? (this.contentTextLeft + (visualLine.wrappedTextIndentWidth ?? 0) + this.textMeasurer.measureLineWidth(
				this.model.getLineContent((visualLine.logicalLineIndex) + 1).slice(visualLine.startColumn, columnIndex),
			)),
			top: this.viewport.getVerticalOffsetForLineIndex(visualLineIndex),
			height: this.viewport.getLineHeightForLineNumber(visualLineIndex + 1),
		});
	}

	/** Returns a browser-shaped x-coordinate for one rendered visual cursor, when available. */
	getVisualHorizontalOffset(position: Position): number | undefined {
		this.model.offsetAt(position);
		const viewPosition = this.viewModel.coordinatesConverter.convertModelPositionToViewPosition(position);
		return this.viewLines.visibleRangeForPosition(viewPosition)?.left;
	}

	/** Resolves the nearest browser-shaped cursor on one currently rendered visual line. */
	getNearestPositionAtVisualHorizontalOffset(visualLineIndex: number, horizontalOffset: number): Position | undefined {
		if (!isFiniteNumber(horizontalOffset)) throw new RangeError('Stanza visual cursor horizontal offset must be finite');
		if (this.editorTextDirection === EditorTextDirection.LeftToRight) return undefined;
		const visualLine = this.visualProjection.lineAt(visualLineIndex);
		if (!visualLine) return undefined;
		const text = this.model.getLineContent((visualLine.logicalLineIndex) + 1).slice(visualLine.startColumn, visualLine.endColumn);
		let nearestColumn: number | undefined;
		let nearestDistance = Number.POSITIVE_INFINITY;
		for (const column of getTextGraphemeBoundaries(text)) {
			const position = new Position((visualLine.logicalLineIndex) + 1, visualLine.startColumn + column + 1);
			const left = this.viewLines.visibleRangeForPosition(new Position(visualLineIndex + 1, column + 1))?.left;
			if (left === undefined) return undefined;
			const distance = Math.abs(left - horizontalOffset);
			if (distance < nearestDistance) {
				nearestColumn = column;
				nearestDistance = distance;
			}
		}
		return nearestColumn === undefined
			? undefined
			: new Position((visualLine.logicalLineIndex) + 1, (visualLine.startColumn + nearestColumn) + 1);
	}

	public delegateVerticalScrollbarPointerDown(event: PointerEvent): void {
		this.scrollbar.delegateVerticalScrollbarPointerDown(event);
	}

	public delegateScrollFromMouseWheelEvent(event: IMouseWheelEvent): void {
		this.scrollbar.delegateScrollFromMouseWheelEvent(event);
	}

	private createPointerHandlerHelper(): IPointerHandlerHelper {
		return {
			viewDomNode: this.domNode.domNode,
			linesContentDomNode: this.contentElement,
			viewLinesDomNode: this.viewLines.getDomNode().domNode,
			viewLinesGpu: this.viewLinesGpu,
			delegateScrollFromMouseWheelEvent: event => this.delegateScrollFromMouseWheelEvent(event),
			focusTextArea: () => this.controller.editContext.focus(),
			dispatchTextAreaEvent: event => this.controller.element.dispatchEvent(event),
			getLastRenderData: () => new PointerHandlerLastRenderData(this.viewCursors.getLastRenderData(), this.controller.editContext.getLastRenderData()),
			renderNow: () => {
				if (!this.isDisposed) this.render(true, false);
			},
			shouldSuppressMouseDownOnViewZone: id => this.viewZones.shouldSuppressMouseDownOnViewZone(id),
			shouldSuppressMouseDownOnWidget: id => this.contentWidgets.shouldSuppressMouseDownOnWidget(id),
			getPositionFromDOMInfo: (spanNode, offset) => this.getPositionFromDOMInfo(spanNode, offset),
			visibleRangeForPosition: (lineNumber, column): HorizontalPosition | null => {
				const position = new Position(lineNumber, column);
				return this.viewLines.visibleRangeForPosition(position) ?? this.viewLinesGpu?.visibleRangeForPosition(position) ?? null;
			},
			getLineWidth: lineNumber => this.viewLinesGpu?.getLineWidth(lineNumber) ?? this.viewLines.getLineWidth(lineNumber),
		};
	}

	getTargetAtClientPoint(
		point: ClientPoint,
	): EditorHitTarget | undefined {
		validateClientPoint(point);
		const domTarget = this.editorTextDirection === EditorTextDirection.LeftToRight
			? undefined
			: this.getDomTargetAtClientPoint(point);
		if (domTarget) return domTarget;
		const bounds = this.domNode.domNode.getBoundingClientRect();
		return this.hitTestViewportPoint(
			point.clientX - bounds.left,
			point.clientY - bounds.top,
		);
	}

	getNearestTargetAtClientPoint(point: ClientPoint): EditorHitTarget | undefined {
		validateClientPoint(point);
		const domTarget = this.editorTextDirection === EditorTextDirection.LeftToRight
			? undefined
			: this.getDomTargetAtClientPoint(point);
		if (domTarget) return domTarget;
		const layout = this.viewport.layout;
		if (
			layout.viewportSize.width === 0 ||
			layout.viewportSize.height === 0
		) {
			return undefined;
		}
		const bounds = this.domNode.domNode.getBoundingClientRect();
		return this.hitTestViewportPoint(
			clamp(point.clientX - bounds.left, 0, layout.viewportSize.width - 0.5),
			clamp(point.clientY - bounds.top, 0, layout.viewportSize.height - 0.5),
		);
	}

	private hitTestViewportPoint(left: number, top: number): EditorHitTarget | undefined {
		return hitTestStanzaVisualEditorPoint(
			this.model,
			this.visualProjection,
			this.viewport.layout,
			{ left: left - this.contentOffsetLeft, top },
			{
				gutterWidth: this.gutterWidth,
				textLeft: this.textLeft,
				paddingTop: this.editorConfiguration.options.get(EditorOption.padding).top,
				getLineIndexAtVerticalOffset: offset => this.viewport.getLineIndexAtVerticalOffset(offset),
			},
			this.textMeasurer,
		);
	}

	private getDomTargetAtClientPoint(point: ClientPoint): EditorHitTarget | undefined {
		const document = this.domNode.domNode.ownerDocument as unknown as BrowserCaretDocument;
		const caret = document.caretPositionFromPoint?.(point.clientX, point.clientY) ?? document.caretRangeFromPoint?.(point.clientX, point.clientY);
		if (!caret) return undefined;
		const node = 'offsetNode' in caret ? caret.offsetNode : caret.startContainer;
		const offset = 'offsetNode' in caret ? caret.offset : caret.startOffset;
		const viewPosition = this.getPositionFromDOMInfo(node, offset);
		return viewPosition ? Object.freeze({
			kind: EditorHitTargetKind.Text,
			position: this.coordinatesConverter.convertViewPositionToModelPosition(viewPosition),
			viewPosition,
			injectedText: this.viewModel.getInjectedTextAt(viewPosition),
		}) : undefined;
	}

	getPositionFromDOMInfo(spanNode: Node, offset: number): Position | null {
		return this.viewLines.getPositionFromDOMInfo(spanNode, offset);
	}

	getInjectedTextAt(viewPosition: Position): ReturnType<IViewModel['getInjectedTextAt']> {
		return this.viewModel.getInjectedTextAt(viewPosition);
	}

	private domCaretLeft(visualLineIndex: number, offset: number): number | undefined {
		if (this.editorTextDirection === EditorTextDirection.LeftToRight) return undefined;
		const visualLine = this.visualProjection.lineAt(visualLineIndex);
		if (!visualLine) return undefined;
		const left = this.viewLines.visibleRangeForPosition(new Position(visualLineIndex + 1, offset + 1))?.left;
		return left === undefined ? undefined : this.contentTextLeft + left;
	}

	private get gutterWidth(): number {
		return Math.max(0, this.editorConfiguration.options.get(EditorOption.layoutInfo).contentLeft - this.contentOffsetLeft);
	}

	private get textLeft(): number {
		return this.gutterWidth + this.textMeasurer.contentLeftPadding;
	}

	private get contentTextLeft(): number {
		return this.contentOffsetLeft + this.textLeft;
	}

	private get contentOffsetLeft(): number {
		return this.minimap.side === 'left'
			? this.editorConfiguration.options.get(EditorOption.layoutInfo).minimap.minimapWidth
			: 0;
	}

	private prepareRenderPass(): EditorRenderPass | undefined {
		if (this.isDisposed) return undefined;
		if (this.renderedLayout === this.viewport.layout && !this.shouldRender() && !this.viewParts.some(part => part.shouldRender())) return undefined;
		if (this.glyphMarginLanesDirty) {
			this.glyphMarginLanesDirty = false;
			this.computeGlyphMarginLanes();
		}
		const layout = this.viewport.layout;
		const startLineNumber = layout.visibleLines.startLineIndex + 1;
		const endLineNumber = layout.visibleLines.endLineIndexExclusive;
		if (startLineNumber <= endLineNumber) {
			// Publish the exact ranges once, excluding folded gaps.
			this.viewModel.visibleLinesStabilized();
		}
		const viewportData = this.createViewportData();
		// Keep tokenization, line wrapping and margin zones active for deleted lines.
		if (this.marginOnly) {
			this.viewLines.onDidRender();
			this.contentViewOverlays.onDidRender();
		}
		for (const part of this.viewParts) {
			if (part.shouldRender()) part.onBeforeRender(viewportData);
		}
		let context: RenderingContext;
		let parts: ViewPart[];
		let projectedLayout = layout;
		return {
			owner: this,
			renderText: () => {
				const contentOffsetLeft = this.contentOffsetLeft;
				// Content rows exclude the left minimap from their gutter; the fixed margin uses editor coordinates.
				this.contentElement.style.setProperty('--stanza-editor-gutter-width', `${this.gutterWidth}px`);
				this.projectScrollPosition(this.viewport.layout);
				if (this.viewLines.shouldRender()) {
					this.viewLines.renderText(viewportData);
					this.viewLines.onDidRender();
				}
				if (this.viewLinesGpu?.shouldRender()) {
					this.viewLinesGpu.renderText(viewportData);
					this.viewLinesGpu.onDidRender();
					if (this.viewLines.shouldRender()) {
						// A failed GPU frame restores DOM glyphs before Parts measure this frame.
						this.viewLines.renderText(viewportData);
						this.viewLines.onDidRender();
					}
				}
				this.viewLines.applyHorizontalReveal(viewportData, this.viewLinesGpu);
				const textLayout = this.viewport.layout;
				// The pass below consumes the width and horizontal reveal produced
				// by text measurement. A vertical move still needs fresh viewport data.
				if (textLayout.scrollPosition.top === layout.scrollPosition.top
					&& textLayout.viewportSize === layout.viewportSize
					&& textLayout.contentSize.height === layout.contentSize.height) projectedLayout = textLayout;
				this.domNode.domNode.classList.toggle('horizontally-scrollable', textLayout.maximumScrollPosition.left > 0);
				this.domNode.domNode.classList.toggle('vertically-scrollable', textLayout.maximumScrollPosition.top > 0);
				this.contentNode.setWidth(textLayout.contentSize.width - contentOffsetLeft);
				this.contentNode.setHeight(textLayout.contentSize.height);
				// Text rendering can change scroll geometry. Bind the context and
				// collect invalidated Parts only after those changes have settled.
				context = this.createRenderingContext(viewportData);
				parts = this.viewParts.filter(part => part !== this.viewLines && part !== this.viewLinesGpu && part.shouldRender());
			},
			prepareParts: () => {
				for (const part of parts) part.prepareRender(context);
			},
			renderParts: () => {
				for (const part of parts) {
					part.render(context);
					part.onDidRender();
				}
				this.projectScrollPosition(this.viewport.layout);
				this.renderedLayout = projectedLayout;
				this.onDidRender();
			},
		};
	}

	private computeGlyphMarginLanes(): void {
		const glyphs: { readonly range: Range; readonly lane: GlyphMarginLane; readonly persist?: boolean; }[] = [];
		let maxLineNumber = 0;
		for (const decoration of this.model.getAllMarginDecorations()) {
			const lane = decoration.options.glyphMargin?.position ?? GlyphMarginLane.Center;
			maxLineNumber = Math.max(maxLineNumber, decoration.range.endLineNumber);
			glyphs.push({ range: decoration.range, lane, persist: decoration.options.glyphMargin?.persistLane });
		}
		for (const widget of this.glyphMarginWidgets.getWidgets()) {
			const range = this.model.validateRange(widget.preference.range);
			maxLineNumber = Math.max(maxLineNumber, range.endLineNumber);
			glyphs.push({ range, lane: widget.preference.lane });
		}
		glyphs.sort((left, right) => Range.compareRangesUsingStarts(left.range, right.range));
		this.viewModel.glyphLanes.reset(maxLineNumber);
		for (const glyph of glyphs) this.viewModel.glyphLanes.push(glyph.lane, glyph.range, glyph.persist);
		this.editorConfiguration.setGlyphMarginDecorationLaneCount(this.viewModel.glyphLanes.requiredLanes);
	}

	// Project changed DOM rows as soon as the input transaction has settled.
	// On a stable viewport keep the scheduled frame for reveal, cursor and
	// overlay geometry. More input before that frame shares those reads.
	public scheduleInputRender(): void {
		if (this.isDisposed || this.inputRenderQueued) return;
		this.inputRenderQueued = true;
		const version = this.model.version;
		queueMicrotask(() => {
			this.inputRenderQueued = false;
			if (this.isDisposed || !this.pendingRender.value || this.model.version === version) return;
			// GPU rows and their hit-test geometry are published together. Leave
			// the coordinated frame in place so edits, tokens and reveals share
			// one submission instead of flushing every Part on the input stack.
			if (this.viewGpuContext && !this.viewGpuContext.isDisposed) {
				const tree = this.model.tokenization.syntaxTree;
				if (tree?.execution === 'rust' && tree.modelVersion === version && this.model.version === version + 1) {
					this.pendingInputFrame = { version: this.model.version, started: performance.now() };
				}
				return;
			}
			if (this.marginOnly || this.renderedLayout !== this.viewport.layout || !this.viewLines.shouldRender()) {
				this.render(true, false);
				return;
			}
			// Keep ViewLines dirty until the frame measures the new widths.
			// Its layer retains the projected rows unless more events arrive.
			try {
				this.viewLines.renderRows(this.createViewportData());
			} catch (error) {
				onUnexpectedError(error);
			}
		});
	}

	private scheduleProjection(): void {
		if (this.isDisposed || this.pendingRender.value) return;
		const targetWindow = this.domNode.domNode.ownerDocument.defaultView!;
		this.pendingRender.value = editorRenderingCoordinator.schedule(targetWindow, () => {
			this.pendingRender.clear();
			const input = this.pendingInputFrame;
			this.pendingInputFrame = undefined;
			if (input && this.model.version === input.version && this.model.tokenization.modelVersion !== input.version
				&& performance.now() - input.started < 2) {
				// An early frame can occupy the renderer for longer than the
				// in-flight viewport request. Give the reply a turn before
				// encoding old colors. Flush directly on either outcome, without
				// waiting another frame or extending the timeout on more input.
				const wait = this.pendingRender.value = new DisposableStore();
				const flush = () => {
					if (this.pendingRender.value === wait) this.render(true, false);
				};
				wait.add(disposableWindowTimeout(targetWindow, flush, 2));
				wait.add(this.model.onDidChangeTokens(() => {
					if (this.model.tokenization.modelVersion === this.model.version) queueMicrotask(flush);
				}));
				return undefined;
			}
			return this.prepareRenderPass();
		});
	}

	private updateAccessibilityStatus(selectionSet = this.viewModel.getCursorStates().map(state => state.modelState.selection)): void {
		const selection = selectionSet[0]!;
		if (!selection) return;
		const position = selection.getPosition();
		if (selectionSet.length > 1) {
			const totalSelectedLength = selectionSet.reduce((length, current) =>
				length + this.model.offsetAt(current.getEndPosition()) - this.model.offsetAt(current.getStartPosition()), 0);
			const summary = totalSelectedLength === 0
				? `${selectionSet.length} cursors`
				: `${selectionSet.length} selections, ${totalSelectedLength} characters selected`;
			this.announceAccessibilityStatus(`${summary}; primary at Line ${position.lineNumber}, column ${position.column}`);
			return;
		}
		const selectedLength = selection.isEmpty() ? 0 : this.model.offsetAt(selection.getEndPosition()) - this.model.offsetAt(selection.getStartPosition());
		this.announceAccessibilityStatus(selectedLength === 0
			? `Line ${position.lineNumber}, column ${position.column}`
			: `Line ${position.lineNumber}, column ${position.column}, ${selectedLength} characters selected`);
	}

	private createViewportData(): ViewportData {
		return new ViewportData(
			this.viewModel.getCursorStates().map(state => state.viewState.selection),
			this.viewport.getLinesViewportData(),
			this.viewport.getWhitespaceViewportData(),
			this.viewModel,
		);
	}

	private createRenderingContext(viewportData: ViewportData): RenderingContext {
		return new RenderingContext(this.viewport, viewportData, this.viewLines, this.viewLinesGpu);
	}

	private characterBoundsAt(modelOffset: number): EditContextCharacterBounds | undefined {
		if (!Number.isSafeInteger(modelOffset) || modelOffset < 0 || modelOffset >= this.model.length) return undefined;
		const position = this.model.positionAt(modelOffset);
		const next = this.model.positionAt(Math.min(this.model.length, modelOffset + 1));
		const start = this.getPositionContentCoordinates(position);
		const end = this.getPositionContentCoordinates(next);
		return Object.freeze({
			left: Math.min(start.left, end.left) - this.getLayoutInfo().contentLeft,
			top: start.top,
			width: position.lineNumber === next.lineNumber ? Math.max(1, Math.abs(end.left - start.left)) : Math.max(1, this.measureTextWidth(' ')),
			height: start.height,
		});
	}

	private get visualProjection(): EditorVisualLineProjection {
		// The mapping owner updates it before publishing view events, so every
		// consumer sees the same rows even while those events are being delivered.
		return this.viewModel.getVisualLineProjection();
	}

	private registerViewPart<T extends ViewPart>(part: T): T {
		this.viewParts.push(part);
		return this._register(part);
	}

	private projectScrollPosition(layout: EditorViewportLayout): void {
		// ViewLayout is the sole scroll owner. A DOM scroll offset can be reset by
		// visibility or reparenting without notifying the editor, so paint from the model.
		const bodyOffsetLeft = this.contentOffsetLeft - this.getLayoutInfo().contentLeft;
		this.contentNode.setTransform(`translate3d(${bodyOffsetLeft - layout.scrollPosition.left}px, ${-layout.scrollPosition.top}px, 0)`);
	}

	public override handleEvents(events: viewEvents.ViewEvent[]): void {
		super.handleEvents(events);
		if (this.changingLayout || this.isDisposed) return;
		// Parts receive this batch after the host. Evaluate their invalidation in
		// the scheduled frame, once every handler has consumed the same events.
		this.scheduleProjection();
	}

	public override onConfigurationChanged(event: viewEvents.ViewConfigurationChangedEvent): boolean {
		this.domNode.domNode.classList.toggle(
			'hide-line-numbers',
			this.editorConfiguration.options.get(EditorOption.lineNumbers).renderType === RenderLineNumbersType.Off,
		);
		if (event.hasChanged(EditorOption.fontInfo)) {
			this.projectionRevision += 1;
		}
		return true;
	}

	public override onThemeChanged(event: viewEvents.ViewThemeChangedEvent): boolean {
		this.viewContext.theme.update(event.theme);
		return false;
	}

	public override onCursorStateChanged(event: viewEvents.ViewCursorStateChangedEvent): boolean {
		// A pending cursor event must not replace help announced by a focused overflow widget.
		if (this.isFocused()) this.updateAccessibilityStatus(event.modelSelections);
		return true;
	}

	public override onFocusChanged(event: viewEvents.ViewFocusChangedEvent): boolean {
		// JSON reveal and other callers can set a selection before the input receives focus.
		// A collected focus event can outlive that focus when an overflow widget opens.
		if (event.isFocused && this.isFocused()) this.updateAccessibilityStatus();
		return true;
	}

	public override onScrollChanged(event: viewEvents.ViewScrollChangedEvent): boolean {
		// Commit the transform with its rows in renderText. Moving the old window
		// during wheel dispatch forces hit testing against a half-updated view.
		return event.scrollLeftChanged || event.scrollTopChanged;
	}

	public override onFlushed(): boolean {
		this.projectionRevision += 1;
		this.glyphMarginLanesDirty = true;
		return true;
	}

	public override onDecorationsChanged(event: viewEvents.ViewDecorationsChangedEvent): boolean {
		if (event.affectsGlyphMargin) this.glyphMarginLanesDirty = true;
		return false;
	}

	public override onLineMappingChanged(): boolean {
		this.projectionRevision += 1;
		return true;
	}
}

interface EditorRenderPass {
	readonly owner: View;
	renderText(): void;
	prepareParts(): void;
	renderParts(): void;
}

/** Coordinates editor rendering across windows through one pending batch. */
class EditorRenderingCoordinator {
	private readonly pending = new Set<() => EditorRenderPass | undefined>();
	private readonly frames = markAsSingleton(new DisposableMap<Window>());

	public schedule(targetWindow: Window, prepare: () => EditorRenderPass | undefined): IDisposable {
		this.pending.add(prepare);
		if (!this.frames.has(targetWindow)) {
			this.frames.set(targetWindow, runAtThisOrScheduleAtNextAnimationFrame(targetWindow, () => {
				this.frames.deleteAndDispose(targetWindow);
				// Whichever window gets a frame first consumes all queued editors.
				// Requests created while rendering belong to the next batch.
				const batch = [...this.pending];
				this.pending.clear();
				this.render(batch);
			}, 100));
		}
		return toDisposable(() => {
			if (this.pending.delete(prepare) && this.pending.size === 0) {
				for (const window of this.frames.keys()) {
					this.frames.deleteAndDispose(window);
				}
			}
		});
	}

	public render(requests: Iterable<() => EditorRenderPass | undefined>): void {
		const passes = new Set<EditorRenderPass>();
		for (const prepare of requests) {
			try {
				const pass = prepare();
				if (pass) passes.add(pass);
			} catch (error) {
				onUnexpectedError(error);
			}
		}
		// Finish every editor's text and scroll geometry before measuring Parts;
		// every Part measurement must then finish before any Part writes geometry.
		for (const phase of ['renderText', 'prepareParts', 'renderParts'] as const) {
			for (const pass of passes) {
				if (pass.owner.isDisposed) {
					passes.delete(pass);
					continue;
				}
				try {
					pass[phase]();
				} catch (error) {
					passes.delete(pass);
					onUnexpectedError(error);
				}
			}
		}
	}
}

const editorRenderingCoordinator = new EditorRenderingCoordinator();

function validateEditorViewportOptions(options: EditorViewportOptions): void {
	if (!(options.viewModel.model instanceof TextModel)) throw new TypeError('Editor view requires the editor text model implementation');
	if (!(options.viewModel.viewLayout instanceof ViewLayout)) throw new TypeError('Editor view requires the editor view layout implementation');
	resolveEditorIndentationOptions(options.indentation);
	const textDirection = options.textDirection ?? EditorTextDirection.Auto;
	if (!Object.values(EditorTextDirection).includes(textDirection)) throw new TypeError('Unknown Stanza editor text direction');
	const focusOutlineOwner = options.focusOutlineOwner ?? 'editor';
	if (focusOutlineOwner !== 'editor' && focusOutlineOwner !== 'host') throw new TypeError('Unknown Stanza editor focus outline owner');
	if (options.semanticTokenSource && options.semanticTokenSource.textModel !== options.viewModel.model) {
		throw new TypeError('Stanza viewport and semantic token source must share one text model');
	}
}

type EditorEditContextOptions = EditContextOptions & Partial<Pick<NativeEditContextOptions, 'logService'>>;

function createEditContext(context: ViewContext, container: HTMLElement, options: EditorEditContextOptions): AbstractEditContext {
	const ownerWindow = container.ownerDocument.defaultView;
	if (typeof ownerWindow?.EditContext !== 'function') return new TextAreaEditContext(context, container, options);
	const logService = options.logService;
	if (!logService) throw new ReferenceError('Native EditContext requires the editor log service');
	return new NativeEditContext(context, container, { ...options, logService });
}

function rawWrappingIndent(value: WrappingIndent): 'none' | 'same' | 'indent' | 'deepIndent' {
	switch (value) {
		case WrappingIndent.None: return 'none';
		case WrappingIndent.Same: return 'same';
		case WrappingIndent.Indent: return 'indent';
		case WrappingIndent.DeepIndent: return 'deepIndent';
	}
}

interface BrowserTextMetrics {
	readonly signature: string;
	readonly font: string;
	readonly fontSize: number;
	readonly letterSpacing: number;
	readonly spaceWidth: number;
	readonly monospaceWidth: number | undefined;
	readonly tabSize: number;
	readonly horizontalPadding: number;
	readonly contentLeftPadding: number;
}

class BrowserTextMeasurer implements TextMeasurer {
	private readonly context: CanvasRenderingContext2D | undefined;
	private metrics: BrowserTextMetrics;

	constructor(private readonly referenceElement: HTMLElement, private readonly configuration: EditorConfiguration) {
		try {
			this.context = h(referenceElement.ownerDocument, 'canvas').getContext('2d') ?? undefined;
		} catch {
			this.context = undefined;
		}
		this.metrics = this.readMetrics();
	}

	get horizontalPadding(): number { return this.metrics.horizontalPadding; }
	get contentLeftPadding(): number { return this.metrics.contentLeftPadding; }

	refresh(): boolean {
		const metrics = this.readMetrics();
		if (metrics.signature === this.metrics.signature) return false;
		this.metrics = metrics;
		return true;
	}

	measureLineWidth(text: string): number {
		if (!text.includes('\t')) return this.measureSegment(text);
		const tabStopWidth = Math.max(1, this.metrics.spaceWidth * this.metrics.tabSize);
		let width = 0;
		const segments = text.split('\t');
		for (let index = 0; index < segments.length; index += 1) {
			width += this.measureSegment(segments[index]!);
			if (index + 1 < segments.length) width = (Math.floor(width / tabStopWidth) + 1) * tabStopWidth;
		}
		return width;
	}

	private readMetrics(): BrowserTextMetrics {
		const ownerWindow = this.referenceElement.ownerDocument.defaultView;
		if (!ownerWindow) throw new ReferenceError('Editor text measurement requires a browser window');
		const style = ownerWindow.getComputedStyle(this.referenceElement);
		const fontSize = cssNumber(style.fontSize, 14);
		const letterSpacing = style.letterSpacing === 'normal' ? 0 : cssNumber(style.letterSpacing, 0);
		const tabSize = Math.max(1, cssNumber(style.tabSize, 4));
		const contentLeftPadding = cssNumber(style.paddingLeft, 0);
		const horizontalPadding = contentLeftPadding + cssNumber(style.paddingRight, 0);
		const font = `${style.fontStyle || 'normal'} ${style.fontVariantCaps || 'normal'} ${style.fontWeight || '400'} ${style.fontSize || `${fontSize}px`} ${style.fontFamily || 'monospace'}`;
		const language = this.referenceElement.closest('[lang]')?.getAttribute('lang') ?? this.referenceElement.ownerDocument.documentElement.lang;
		if (this.context) {
			// Detached canvases do not inherit language, which affects the font
			// selected for generic families such as monospace on Windows.
			this.context.canvas.lang = language;
			this.context.font = font;
			this.context.textBaseline = 'alphabetic';
		}
		const spaceWidth = positiveNumber(this.context?.measureText(' ').width, fontSize * 0.6);
		const fontInfo = this.configuration.options.get(EditorOption.fontInfo);
		const monospaceWidth = this.context && fontInfo.isTrusted && fontInfo.isMonospace
			&& !this.configuration.options.get(EditorOption.disableMonospaceOptimizations)
			&& style.fontVariantCaps === 'normal' && style.fontVariationSettings === 'normal'
			? this.context.measureText('n').width : undefined;
		return Object.freeze({
			signature: JSON.stringify([language, font, letterSpacing, style.fontFeatureSettings, style.fontVariationSettings, tabSize, horizontalPadding, spaceWidth, monospaceWidth]),
			font,
			fontSize,
			letterSpacing,
			spaceWidth,
			monospaceWidth,
			tabSize,
			horizontalPadding,
			contentLeftPadding,
		});
	}

	private measureSegment(text: string): number {
		if (!text) return 0;
		// FontMeasurements verifies monospace widths with ligatures disabled. Sending
		// every ASCII line to Canvas also retains Blink's shaped-text cache for all
		// open documents. Complex text and proportional fonts still need shaping.
		if (this.metrics.monospaceWidth !== undefined && /^[\x20-\x7e]+$/u.test(text)) {
			return Math.max(0, text.length * (this.metrics.monospaceWidth + this.metrics.letterSpacing));
		}
		const characterCount = this.context && this.metrics.letterSpacing === 0 ? 0 : Array.from(text).length;
		const width = this.context?.measureText(text).width ?? characterCount * this.metrics.fontSize * 0.6;
		return Math.max(0, width + characterCount * this.metrics.letterSpacing);
	}
}

function cssNumber(value: string, fallback: number): number {
	const parsed = Number.parseFloat(value);
	return Number.isFinite(parsed) ? parsed : fallback;
}

function positiveNumber(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function validateClientPoint(point: ClientPoint): void {
	if (
		!point ||
		!isFiniteNumber(point.clientX) ||
		!isFiniteNumber(point.clientY)
	) {
		throw new RangeError(
			'Stanza client point must contain finite coordinates',
		);
	}
}

function resolveEditorViewportPadding(padding: EditorViewportPadding | undefined): EditorViewportPadding {
	return Object.freeze({
		right: nonNegativePaddingValue(padding?.right ?? 12, 'right'),
		left: nonNegativePaddingValue(padding?.left ?? 12, 'left'),
	});
}

function nonNegativePaddingValue(value: number, side: keyof EditorViewportPadding): number {
	if (!isFiniteNumber(value) || value < 0) {
		throw new RangeError(`Stanza editor padding.${side} must be non-negative and finite`);
	}
	return value;
}
