import './style.css';
import './colors.js';
import { addDisposableListener, getClientArea, getWindow, isNode, stopEvent } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { AriaLiveRegion } from '../../../../base/browser/ui/aria/aria.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { isFiniteNumber, isNonNegativeSafeInteger, rot } from '../../../../base/common/numbers.js';
import { formatNlsMessage, localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { diffEditorDefaultOptions, type HideUnchangedRegionsOptions } from '../../../common/config/diffEditor.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { createBareFontInfoFromRawSettings } from '../../../common/config/fontInfoFromSettings.js';
import { type FontInfo } from '../../../common/config/fontInfo.js';
import { type IDimension } from '../../../common/core/2d/dimension.js';
import type { ReviewModel } from '../../../common/diff/reviewSnapshot.js';
import { type DiffModel } from '../../../common/diff/diffModel.js';
import { ScrollType } from '../../../common/editorCommon.js';
import { LineDiffKind } from '../../../common/diff/lineDiff.js';
import { FontMeasurements } from '../../config/fontMeasurements.js';
import type { CodeEditorWidget } from '../codeEditor/codeEditorWidget.js';
import { DiffEditorWidget } from '../diffEditor/diffEditorWidget.js';
import { type DiffEditorWidgetOptions } from '../diffEditor/diffEditorOptions.js';
import { computeDiffRowLayout, computeDiffPreviewLayout, type DiffRowLayout, type DiffPreviewLayout } from './compressedVirtualizedScrollLayout.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { CompressedVirtualizedScrollView } from './compressedVirtualizedScrollView.js';
import {
	DiffEditorItemTemplate,
	type DiffEditorItemViewState,
	MULTI_DIFF_HORIZONTAL_INSET,
} from './diffEditorItemTemplate.js';
import { type IDocumentDiffItem } from './model.js';
import { extUri } from '../../../../base/common/resources.js';
import type { IMultiDiffResourceId } from '../../../common/multiDiffEditor.js';
import type { Range } from '../../../common/core/range.js';

export interface RevealOptions {
	readonly range?: Range;
	readonly highlight: boolean;
	readonly side?: 'original' | 'modified';
	readonly onRevealed?: (editor: DiffEditorWidget) => void;
}
import { MultiDiffEditorLogger } from './multiDiffEditorLogging.js';
import {
	DEFAULT_LINE_HEIGHT,
	DEFAULT_OVERSCAN_ROW_COUNT,
	hideUnchangedRegions,
	validateMultiDiffEditorOptions,
	type IMultiDiffEditorWidgetOptions,
	type MultiDiffViewOptions,
} from './multiDiffEditorOptions.js';
import { MultiDiffEditorViewModel, type MultiDiffEditorLocation, type MultiDiffEditorViewState } from './multiDiffEditorViewModel.js';
import { VirtualizedItemManager } from './virtualizedItemManager.js';

const SECTION_GAP = 8;

interface MultiDiffSectionLayout {
	readonly top: number;
	readonly bodyHeight: number;
	readonly height: number;
	readonly rows: DiffRowLayout;
}

/** Owns the DOM, layout, and navigation of a continuous multi-file diff surface. */
export class MultiDiffEditorWidgetImpl extends Disposable {
	public readonly domNode: HTMLDivElement;
	private readonly scrollView: CompressedVirtualizedScrollView<DiffEditorItemTemplate>;
	private readonly editorPool: DisposableMap<DiffEditorWidget, DiffEditorWidget>;
	private readonly idleEditors: DiffEditorWidget[] = [];
	private readonly announcements: AriaLiveRegion;
	private items: readonly IDocumentDiffItem[];
	private readonly itemListeners: DisposableStore;
	private readonly sections: VirtualizedItemManager<DiffEditorItemTemplate>;
	private readonly viewModel: MultiDiffEditorViewModel;
	public readonly onDidChangeCollapseState: Event<void>;
	private readonly layouts: MultiDiffSectionLayout[] = [];
	private readonly measuredHeights = new Map<string, number>();
	private hideUnchangedRegionsEnabled: boolean;
	private readonly hideUnchangedRegionsEmitter = this._register(new Emitter<void>());
	public readonly onDidChangeHideUnchangedRegions = this.hideUnchangedRegionsEmitter.event;
	private editorOptions: Pick<IMultiDiffEditorWidgetOptions, 'lineHeight' | 'fontFamily' | 'fontSize' | 'fontLigatures' | 'showLineNumbers' | 'showInlineChanges' | 'loopChanges' | 'wordWrapColumn'>;
	private rowLayouts = new WeakMap<ReviewModel, DiffRowLayout>();
	private lineHeight: number;
	private readonly overscanRowCount: number;
	private loopChanges: boolean;
	private showLineNumbers: boolean;
	private fontInfoSettings: ReturnType<typeof createBareFontInfoFromRawSettings>;
	private fontInfo: FontInfo | undefined;
	private viewOptions: MultiDiffViewOptions;
	private configuredWordWrap: NonNullable<DiffEditorWidgetOptions['wordWrap']>;
	private temporaryWordWrap: 'on' | 'off' | undefined;
	private viewportWidth = 0;
	private projecting = false;
	private viewportHeight = 0;
	private layoutStyle: 'flat' | 'modern';
	private syncingEditorScroll = false;
	private layoutRefreshScheduled = false;
	private wrapCorrection = 0;
	private navigationGeneration = 0;
	private initialNavigation: Promise<MultiDiffEditorLocation | undefined> | undefined;
	private readonly headerHeight: number;
	private readonly workbenchUIElementFactory: IMultiDiffEditorWidgetOptions['workbenchUIElementFactory'];
	private readonly logger: MultiDiffEditorLogger;
	private navigationAbortController = new AbortController();
	private previewEnabled: boolean;
	private readonly onOpenEditor: IMultiDiffEditorWidgetOptions['onOpenEditor'];
	private readonly attachEditor: IMultiDiffEditorWidgetOptions['attachEditor'];
	private readonly expandedPreviewRegions = new WeakMap<ReviewModel, Set<number>>();
	private visible = true;
	private restoredScrollAnchor: MultiDiffEditorViewState['scrollAnchor'];

	constructor(
		options: IMultiDiffEditorWidgetOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILogService logService: ILogService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super();
		this.logger = new MultiDiffEditorLogger(logService);
		validateMultiDiffEditorOptions(options);
		this.previewEnabled = options.preview ?? false;
		this.attachEditor = options.attachEditor;
		this.onOpenEditor = options.onOpenEditor;
		this.layoutStyle = options.layoutStyle ?? 'modern';
		this.items = options.model.items;
		this.hideUnchangedRegionsEnabled = hideUnchangedRegions(configuration);
		this._register(toDisposable(() => this.navigationAbortController.abort()));
		this.viewModel = this._register(new MultiDiffEditorViewModel(this.items));
		this.onDidChangeCollapseState = this.viewModel.onDidChangeCollapseState;
		this.workbenchUIElementFactory = options.workbenchUIElementFactory;
		this.headerHeight = this.workbenchUIElementFactory?.fileHeaderHeight ?? (this.workbenchUIElementFactory?.compactFileHeader ? 36 : 34);
		const rawLineHeight = options.lineHeight ?? DEFAULT_LINE_HEIGHT;
		this.overscanRowCount = options.overscanRowCount ?? DEFAULT_OVERSCAN_ROW_COUNT;
		this.loopChanges = options.loopChanges ?? true;
		this.showLineNumbers = options.showLineNumbers ?? true;
		this.viewOptions = {
			renderSideBySide: options.renderSideBySide,
			useInlineViewWhenSpaceIsLimited: options.useInlineViewWhenSpaceIsLimited,
			renderSideBySideInlineBreakpoint: options.renderSideBySideInlineBreakpoint,
		};
		this.configuredWordWrap = options.wordWrap ?? 'off';
		this.editorOptions = {
			lineHeight: rawLineHeight,
			fontFamily: options.fontFamily,
			fontSize: options.fontSize,
			fontLigatures: options.fontLigatures,
			showLineNumbers: options.showLineNumbers,
			showInlineChanges: options.showInlineChanges,
			loopChanges: options.loopChanges,
			wordWrapColumn: options.wordWrapColumn,
		};
		this.fontInfoSettings = createBareFontInfoFromRawSettings({
			fontFamily: options.fontFamily,
			fontSize: options.fontSize,
			fontLigatures: options.fontLigatures,
			lineHeight: rawLineHeight,
		}, getWindow(options.container).devicePixelRatio);
		// Virtual rows and child editors must use the same computed height for automatic and relative settings.
		this.lineHeight = this.fontInfoSettings.lineHeight;
		const ownerDocument = options.container.ownerDocument;
		// Stores unwind in reverse order: file leases return editors before the pool closes.
		this.editorPool = this._register(new DisposableMap());
		this._register(toDisposable(() => { this.idleEditors.length = 0; }));
		this.scrollView = this._register(new CompressedVirtualizedScrollView(
			options.container,
			(contentDomNode, index, cached) => {
				const item = this.items[index]!;
				const section = cached ?? this.instantiationService.createInstance(DiffEditorItemTemplate,
					contentDomNode, item, () => this.toggleItem(item.id),
					() => this.activateItem(item.id), this.workbenchUIElementFactory, () => this.scheduleLayoutRefresh(),
					(source: CodeEditorWidget) => this.handleEditorScroll(index, source),
					(editor: DiffEditorWidget) => this.releaseEditor(editor),
					this.previewEnabled && this.onOpenEditor ? (side: 'original' | 'modified', range: Range) => this.onOpenEditor!(item, side, range) : undefined,
				);
				section.setCollapsed(this.viewModel.isCollapsed(item.id));
				section.domNode.classList.toggle('active', this.viewModel.activeItemId === item.id);
				const state = this.viewModel.getItemViewState(item.id);
				if (cached) section.updateStatus();
				if (state || cached) section.restoreViewState(state?.original ?? null, state?.modified ?? null, state?.preview, state?.previewScrollLeft);
				return section;
			},
			(index, section) => {
				this.viewModel.saveItemViewState(this.items[index]!.id, section.saveViewState());
				if (section.domNode.contains(section.domNode.ownerDocument.activeElement)) {
					this.domNode.focus({ preventScroll: true });
				}
			},
			section => !section.editor && (this.viewModel.isCollapsed(section.item.id) || section.item.state === 'unresolved')
				&& !!this.workbenchUIElementFactory?.canReuseHeader?.(section.item),
		));
		this.domNode = this.scrollView.domNode;
		this.domNode.style.setProperty('--ash-multi-diff-header-height', this.headerHeight + 'px');
		this.domNode.classList.toggle('review-preview', this.previewEnabled);
		this.domNode.classList.toggle('flat', this.layoutStyle === 'flat');
		this.sections = this.scrollView.sections;
		this.updateWrapStyles();
		this.domNode.classList.toggle('hide-line-numbers', !this.showLineNumbers);
		this.domNode.tabIndex = 0;
		this.domNode.setAttribute('role', 'region');
		this.domNode.setAttribute('aria-label', options.ariaLabel ?? formatNlsMessage(localize('multiDiffEditor.ariaLabel', 'Multi-file diff editor with {0} files'), { 0: this.items.length }));
		this.announcements = this._register(new AriaLiveRegion(ownerDocument, options.container));
		this._register(this.scrollView.onDidScroll(scrollTop => this.project(scrollTop, this.allCollapsed)));
		this._register(addDisposableListener(this.domNode, 'keydown', event => this.handleKeydown(event), true));
		// Explicit scrolling supersedes a header whose short last file could not
		// yet reach the viewport top while neighboring comparisons were loading.
		const releaseAnchor = () => { if (this.restoredScrollAnchor) this.cancelPendingNavigation(); };
		this._register(addDisposableListener(this.domNode, 'wheel', releaseAnchor, { capture: true, passive: true }));
		this._register(addDisposableListener(this.domNode.parentElement!, 'pointerdown', releaseAnchor, true));
		this._register(themeService.onDidColorThemeChange(() => this.project()));
		this._register(addDisposableListener<FocusEvent>(this.domNode, 'focusin', event => {
			if (this.previewEnabled && (!isNode(event.relatedTarget) || !this.domNode.contains(event.relatedTarget))
				&& configuration.getValue<boolean>(AccessibilityVerbositySettingId.DiffEditor)) {
				this.announcements.status(localize('multiDiff.preview.hint', 'Press Alt+F1 for review help or Alt+F2 to read differences.'));
			}
		}));
		// Dispose listeners before the scroll view. Releasing its visible sections
		// can evict several models and synchronously publish item changes.
		this.itemListeners = this._register(new DisposableStore());
		this.bindItems();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('diffEditor.hideUnchangedRegions.enabled')) {
				this.hideUnchangedRegionsEnabled = configuration.getValue('diffEditor.hideUnchangedRegions.enabled');
			}
			if (['enabled', 'contextLineCount', 'minimumLineCount', 'revealLineCount'].some(name => event.affectsConfiguration(`diffEditor.hideUnchangedRegions.${name}`))) {
				this.updateHideUnchangedRegions();
			}
		}));
		this._register(options.model.onDidChangeItems(items => {
			// Source replacement disposes the old models. Their readiness events may
			// never arrive, so release waits before binding the new item generation.
			if (this.items.length || this.navigationGeneration) this.cancelPendingNavigation();
			this.logger.itemsChanged(items);
			// Unmounting can synchronously scroll or release a model. Complete the
			// generation change before those callbacks may project another section.
			const wasProjecting = this.projecting;
			this.projecting = true;
			try {
				// Releasing the last visible lease emits item changes. Stop observing the
				// old generation before unmounting it so it cannot remount retired rows.
				this.itemListeners.clear();
				this.scrollView.resetItems();
				this.items = items;
				this.viewModel.setItems(items);
				this.measuredHeights.clear();
				this.rowLayouts = new WeakMap();
				this.layouts.length = 0;
				this.bindItems();
				if (!options.ariaLabel) this.domNode.setAttribute('aria-label', formatNlsMessage(localize('multiDiffEditor.ariaLabel', 'Multi-file diff editor with {0} files'), { 0: items.length }));
			} finally {
				this.projecting = wasProjecting;
			}
			this.refreshLayout();
			this.initializeNavigation();
		}));
		this._register(observeResize(this.domNode, ([entry]) => {
			if (entry) this.layout({ width: entry.contentRect.width, height: entry.contentRect.height });
		}));
		this.layout(getClientArea(this.domNode));
	}

	public get currentChange(): MultiDiffEditorLocation | undefined {
		return this.viewModel.activeChange;
	}

	public get wordWrap(): boolean {
		return (this.temporaryWordWrap ?? this.configuredWordWrap) !== 'off';
	}

	public focus(): void {
		const itemId = this.viewModel.activeItemId ?? this.items[0]?.id;
		const section = this.sections.get(this.items.findIndex(item => item.id === itemId));
		if (section?.editor) section.editor.focus();
		else if (this.usePreview && section) section.focusPreview();
		else this.domNode.focus({ preventScroll: true });
	}

	public get preview(): boolean { return this.previewEnabled; }
	private get inlinePreview(): boolean {
		return this.viewOptions.renderSideBySide === false || (!!this.viewOptions.useInlineViewWhenSpaceIsLimited
			&& this.viewportWidth - this.horizontalInset <= (this.viewOptions.renderSideBySideInlineBreakpoint ?? diffEditorDefaultOptions.renderSideBySideInlineBreakpoint));
	}

	private get usePreview(): boolean { return this.previewEnabled; }

	private comparison(item: IDocumentDiffItem): ReviewModel | undefined {
		return item.model ?? (this.usePreview && (!item.snapshot?.patchGaps || this.canShowPatch(item)) ? item.snapshot : undefined);
	}

	private canShowPatch(item: IDocumentDiffItem): boolean {
		return this.hideUnchangedRegionsEnabled && !this.wholeFiles.has(item);
	}

	private async resolveComparison(item: IDocumentDiffItem): Promise<ReviewModel | undefined> {
		if (!this.usePreview || !item.resolvePreview) return item.resolve();
		const model = await item.resolvePreview();
		return item.snapshot?.patchGaps && !this.canShowPatch(item) ? item.resolve() : model;
	}

	public setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) this.refreshLayout();
	}

	public setPreview(enabled: boolean): void {
		if (this.previewEnabled === enabled) return;
		for (const section of this.sections.values()) this.viewModel.saveItemViewState(section.item.id, section.saveViewState());
		this.scrollView.resetItems();
		this.previewEnabled = enabled;
		this.domNode.classList.toggle('review-preview', enabled);
		this.rowLayouts = new WeakMap();
		this.measuredHeights.clear();
		this.refreshLayout();
	}

	public getReviewLocation(): DiffEditorItemViewState['preview'] {
		const item = this.getActiveItem();
		if (!item) return undefined;
		return this.sections.get(this.items.indexOf(item))?.saveViewState().preview ?? this.viewModel.getItemViewState(item.id)?.preview;
	}

	public getAccessibleContent(): string | undefined {
		const item = this.getActiveItem();
		return item ? this.sections.get(this.items.indexOf(item))?.getAccessibleContent() : undefined;
	}

	/** The current file keeps its identity when focus moves to its header or a Workbench action. */
	public getActiveControl(): DiffEditorWidget | undefined {
		const index = this.items.findIndex(item => item.id === this.viewModel.activeItemId);
		return this.sections.get(index)?.editor;
	}

	/** File identity remains available when its diff is collapsed or outside the viewport. */
	public getActiveItem(): IDocumentDiffItem | undefined {
		return this.items.find(item => item.id === this.viewModel.activeItemId) ?? this.items[0];
	}

	private wholeFiles = new WeakSet<IDocumentDiffItem>();

	public showWholeFile(itemId: string): void {
		const index = this.items.findIndex(item => item.id === itemId);
		const item = this.items[index];
		if (!item) return;
		this.wholeFiles.add(item);
		const comparison = this.comparison(item);
		if (comparison) this.rowLayouts.delete(comparison);
		this.measuredHeights.delete(itemId);
		this.sections.get(index)?.editor?.setHideUnchangedRegionsOptions(this.getHideUnchangedRegionsOptions(item));
		this.setItemCollapsed(itemId, false);
		this.refreshLayout();
	}

	private getHideUnchangedRegionsOptions(item?: IDocumentDiffItem): HideUnchangedRegionsOptions {
		return {
			enabled: this.hideUnchangedRegionsEnabled && !(item && this.wholeFiles.has(item)),
			contextLineCount: this.configuration.getValue('diffEditor.hideUnchangedRegions.contextLineCount'),
			minimumLineCount: this.configuration.getValue('diffEditor.hideUnchangedRegions.minimumLineCount'),
			revealLineCount: this.configuration.getValue('diffEditor.hideUnchangedRegions.revealLineCount'),
		};
	}

	public get collapseUnchangedRegions(): boolean {
		return this.hideUnchangedRegionsEnabled;
	}

	public async toggleCollapseUnchangedRegions(): Promise<void> {
		const enabled = !this.hideUnchangedRegionsEnabled;
		await this.configuration.updateValue('diffEditor.hideUnchangedRegions.enabled', enabled);
		if (this.isDisposed || this.hideUnchangedRegionsEnabled === enabled) return;
		// The multi-diff starts compact. Remember an explicit toggle in this view
		// even when writing the ordinary diff default removes the setting without an event.
		this.hideUnchangedRegionsEnabled = enabled;
		this.updateHideUnchangedRegions();
	}

	private updateHideUnchangedRegions(): void {
		this.wholeFiles = new WeakSet();
		const options = this.getHideUnchangedRegionsOptions();
		for (const section of this.sections.values()) {
			section.editor?.setHideUnchangedRegionsOptions(options);
		}
		this.measuredHeights.clear();
		this.rowLayouts = new WeakMap();
		this.refreshLayout();
		this.hideUnchangedRegionsEmitter.fire();
	}

	public saveViewState(): MultiDiffEditorViewState {
		for (const section of this.sections.values()) {
			this.viewModel.saveItemViewState(section.item.id, section.saveViewState());
		}
		const scrollTop = this.scrollView.getScrollTopForViewState();
		let index = 0;
		while (index + 1 < this.layouts.length && this.layouts[index + 1]!.top <= scrollTop) index++;
		const layout = this.layouts[index];
		return {
			...this.viewModel.saveViewState(scrollTop),
			...(this.restoredScrollAnchor ? { scrollAnchor: this.restoredScrollAnchor } : layout && layout.top <= scrollTop ? { scrollAnchor: { itemId: this.items[index]!.id, offset: scrollTop - layout.top } } : {}),
		};
	}

	public restoreViewState(state: unknown): void {
		const scrollTop = this.viewModel.restoreViewState(state);
		// Restored state takes precedence over a first-change navigation still waiting for the diff.
		this.cancelPendingNavigation();
		for (const section of this.sections.values()) {
			section.setCollapsed(this.viewModel.isCollapsed(section.item.id));
			section.domNode.classList.toggle('active', section.item.id === this.viewModel.activeItemId);
			const itemState = this.viewModel.getItemViewState(section.item.id);
			section.restoreViewState(itemState?.original ?? null, itemState?.modified ?? null, itemState?.preview, itemState?.previewScrollLeft);
		}
		// Keep the file anchor until its resolved geometry can actually contain it.
		// Short loading estimates can otherwise clamp the saved position into a preceding file.
		this.restoredScrollAnchor = (state as MultiDiffEditorViewState).scrollAnchor;
		this.refreshLayout();
		if (!this.restoredScrollAnchor && !(state as MultiDiffEditorViewState).scrollAnchor) this.scrollView.setLogicalScrollTop(scrollTop);
		this.project();
	}

	public setViewMode(renderSideBySide: boolean, useInlineViewWhenSpaceIsLimited: boolean, inlineBreakpoint: number): void {
		this.rowLayouts = new WeakMap();
		this.viewOptions = { renderSideBySide, useInlineViewWhenSpaceIsLimited, renderSideBySideInlineBreakpoint: inlineBreakpoint };
		for (const section of this.sections.values()) {
			section.editor?.setViewMode(renderSideBySide, useInlineViewWhenSpaceIsLimited, inlineBreakpoint);
		}
		this.measuredHeights.clear();
		this.refreshLayout();
	}

	public setConfiguredWordWrap(mode: NonNullable<DiffEditorWidgetOptions['wordWrap']>): void {
		this.configuredWordWrap = mode;
		this.updateWordWrap();
	}

	public updateOptions(options: Pick<IMultiDiffEditorWidgetOptions, 'lineHeight' | 'fontFamily' | 'fontSize' | 'fontLigatures' | 'showLineNumbers' | 'showInlineChanges' | 'loopChanges' | 'wordWrapColumn'>): void {
		this.editorOptions = { ...this.editorOptions, ...options };
		this.loopChanges = this.editorOptions.loopChanges ?? true;
		this.showLineNumbers = this.editorOptions.showLineNumbers ?? true;
		this.fontInfoSettings = createBareFontInfoFromRawSettings(this.editorOptions, getWindow(this.domNode).devicePixelRatio);
		this.lineHeight = this.fontInfoSettings.lineHeight;
		this.fontInfo = undefined;
		this.updateWrapStyles();
		this.domNode.classList.toggle('hide-line-numbers', !this.showLineNumbers);
		for (const section of this.sections.values()) {
			section.editor?.updateOptions({
				...this.editorOptions,
				lineNumbers: this.showLineNumbers ? 'on' : 'off',
			});
		}
		this.rowLayouts = new WeakMap();
		this.measuredHeights.clear();
		this.refreshLayout();
	}

	public setLayoutStyle(style: 'flat' | 'modern'): void {
		if (this.layoutStyle === style) return;
		this.layoutStyle = style;
		this.domNode.classList.toggle('flat', style === 'flat');
		this.rowLayouts = new WeakMap();
		this.measuredHeights.clear();
		this.refreshLayout();
	}

	private get horizontalInset(): number {
		return this.layoutStyle === 'flat' ? 0 : MULTI_DIFF_HORIZONTAL_INSET;
	}

	public toggleWordWrap(): void {
		this.temporaryWordWrap = this.temporaryWordWrap === undefined ? (this.wordWrap ? 'off' : 'on') : undefined;
		this.updateWordWrap();
		this.announcements.status(this.wordWrap
			? localize('wordWrap.enabled', 'Word wrap on')
			: localize('wordWrap.disabled', 'Word wrap off'));
	}

	public layout(size: IDimension = getClientArea(this.domNode)): void {
		if (!isFiniteNumber(size.width) || size.width < 0 || !isFiniteNumber(size.height) || size.height < 0) {
			throw new RangeError('Multi-diff editor layout size must be finite and non-negative');
		}
		const widthChanged = this.viewportWidth !== size.width;
		const heightChanged = this.viewportHeight !== size.height;
		// The host and ResizeObserver can report the same viewport in a single frame.
		// Item, configuration and visibility changes refresh the projection separately.
		if (!widthChanged && !heightChanged) return;
		this.viewportWidth = size.width;
		this.viewportHeight = size.height;
		if (widthChanged) {
			this.rowLayouts = new WeakMap();
			this.measuredHeights.clear();
		}
		// Collapsed headers fill their container and have fixed heights. Changing the
		// width alone cannot affect the visible range or the vertical scroll anchor.
		if (heightChanged || !this.allCollapsed) this.refreshLayout();
		this.initializeNavigation();
	}

	private initializeNavigation(): void {
		// A restored source may publish its first files after the initial layout.
		if (this.items.length && this.viewportWidth > 0 && this.viewportHeight > 0 && this.navigationGeneration === 0) {
			this.initialNavigation = this.selectRelativeChange(1, false);
		}
	}

	public setItemCollapsed(itemId: string, collapsed: boolean): void {
		if (this.viewModel.isCollapsed(itemId) !== collapsed) this.toggleItem(itemId);
	}

	public toggleItem(itemId: string): boolean {
		const index = this.items.findIndex(item => item.id === itemId);
		const collapsed = this.viewModel.toggleItem(itemId);
		this.logger.itemStateChanged(itemId, collapsed ? 'collapsed' : 'expanded');
		this.sections.get(index)?.setCollapsed(collapsed);
		this.refreshLayout();
		return collapsed;
	}

	public nextChange(): Promise<MultiDiffEditorLocation | undefined> {
		return this.selectRelativeChange(1);
	}

	public previousChange(): Promise<MultiDiffEditorLocation | undefined> {
		return this.selectRelativeChange(-1);
	}

	/** Waits for the comparisons currently projected into the viewport. */
	public async resolveVisible(): Promise<void> {
		if (!this.viewportWidth || !this.viewportHeight) return;
		const signal = this.navigationAbortController.signal;
		// Each item publishes its own load error in the header; one failed file must not close the whole editor.
		await Promise.allSettled([...this.sections.entries()].flatMap(([index]) => {
			if (this.viewModel.isCollapsed(this.items[index]!.id)) return [];
			const item = this.items[index]!;
			const retention = item.retain?.();
			return [this.resolveComparison(item).then(model => model ? this.waitForReady(model, signal) : undefined).finally(() => retention?.dispose())];
		}));
		await this.initialNavigation;
	}

	public collapseAll(): void {
		if (!this.viewModel.collapseAll()) return;
		for (const section of this.sections.values()) section.setCollapsed(true);
		this.refreshLayout();
	}

	public get allCollapsed(): boolean {
		return this.viewModel.allCollapsed;
	}

	public toggleCollapseAll(): void {
		if (this.allCollapsed) {
			this.expandAll();
		} else {
			this.collapseAll();
		}
	}

	public expandAll(): void {
		if (!this.viewModel.expandAll()) return;
		for (const section of this.sections.values()) section.setCollapsed(false);
		this.refreshLayout();
	}

	/** Reveal an explicitly requested file through the existing viewport and collapse state. */
	public reveal(resource: IMultiDiffResourceId, options?: RevealOptions): void {
		if (!resource.original && !resource.modified) { return; }
		const index = this.items.findIndex(item => extUri.isEqual(item.originalUri, resource.original) && extUri.isEqual(item.modifiedUri, resource.modified));
		if (index < 0) { return; }
		this.cancelPendingNavigation();
		const item = this.items[index]!;
		const previous = this.viewModel.activeChange;
		if (previous) this.sections.get(this.items.findIndex(candidate => candidate.id === previous.itemId))?.editor?.clearActiveChange();
		this.viewModel.activeChange = undefined;
		if (this.viewModel.expand(item.id)) {
			this.sections.get(index)?.setCollapsed(false);
			this.refreshLayout();
		}
		this.activateItem(item.id);
		this.scrollView.setLogicalScrollTop(this.layouts[index]!.top);
		this.project();
		if (options?.range) {
			void this.revealEditorRange(index, item, options.range, options).catch(onUnexpectedError);
		}
	}

	private async revealEditorRange(index: number, item: IDocumentDiffItem, range: Range, options: RevealOptions): Promise<void> {
		const generation = this.navigationGeneration;
		const signal = this.navigationAbortController.signal;
		using retention = item.retain?.();
		let model: DiffModel;
		try {
			const resolved = await raceCancellationError(item.resolve(), signal);
			if (!resolved) return;
			model = resolved;
			await this.waitForReady(model, signal);
		} catch {
			// The file header reports resolution errors.
			return;
		}
		if (this.isDisposed || generation !== this.navigationGeneration || this.viewModel.isCollapsed(item.id)) return;
		// Loading can replace estimated row heights and move the requested file.
		this.refreshLayout();
		this.scrollView.setLogicalScrollTop(this.layouts[index]!.top);
		this.project();
		const editor = this.sections.get(index)?.editor;
		if (!editor) return;
		const side = options.side ?? (item.modifiedUri ? 'modified' : 'original');
		const control = side === 'original' ? editor.originalEditor : editor.modifiedEditor;
		const target = model[side].validateRange(range);
		this.syncingEditorScroll = true;
		try {
			editor.revealHiddenRange(side, target);
			if (options.highlight) control.setSelection(target);
			control.revealRange(target, ScrollType.Immediate);
		} finally {
			this.syncingEditorScroll = false;
		}
		// Unfolding changes the item's height. Apply the live geometry before moving
		// the outer viewport, which projects its vertical position back to both sides.
		const contentHeight = editor.getContentHeight();
		if (contentHeight > 0) this.measuredHeights.set(item.id, contentHeight);
		this.refreshLayout();
		const layout = this.layouts[index]!;
		const viewportHeight = Math.max(1, this.viewportHeight - this.headerHeight);
		const start = control.getTopForPosition(target.startLineNumber, target.startColumn);
		const end = control.getTopForPosition(target.endLineNumber, target.endColumn) + control.getOption(EditorOption.lineHeight);
		const padding = Math.max(0, (viewportHeight - (end - start)) / 2);
		const offset = Math.min(Math.max(0, start - padding), Math.max(0, layout.bodyHeight - viewportHeight));
		this.scrollView.setLogicalScrollTop(layout.top + offset);
		this.project();
		options.onRevealed?.(editor);
	}

	private updateWrapStyles(): void {
		const mode = this.temporaryWordWrap ?? this.configuredWordWrap;
		this.domNode.classList.toggle('word-wrapped', this.wordWrap);
		this.domNode.classList.toggle('fixed-wrap-column', mode === 'wordWrapColumn');
		if (mode === 'bounded' || mode === 'wordWrapColumn') {
			this.domNode.style.setProperty('--ash-review-wrap-column', `${this.editorOptions.wordWrapColumn ?? 80}ch`);
		} else {
			this.domNode.style.removeProperty('--ash-review-wrap-column');
		}
	}

	private updateWordWrap(): void {
		this.wrapCorrection = 0;
		this.updateWrapStyles();
		for (const section of this.sections.values()) section.editor?.setConfiguredWordWrap(this.temporaryWordWrap ?? this.configuredWordWrap);
		this.rowLayouts = new WeakMap();
		this.measuredHeights.clear();
		this.refreshLayout();
	}

	private activateItem(itemId: string): void {
		this.viewModel.activeItemId = itemId;
		for (const section of this.sections.values()) section.domNode.classList.toggle('active', section.item.id === itemId);
	}

	private bindItems(): void {
		for (let index = 0; index < this.items.length; index++) {
			const item = this.items[index]!;
			const listener = this.itemListeners.add(new MutableDisposable<IDisposable>());
			const observe = (): void => {
				const model = item.model;
				listener.value = model?.onDidChange(() => {
					this.logger.itemStateChanged(item.id, model.state.kind);
					if (model.state.kind === 'loading') {
						this.sections.get(index)?.updateStatus();
						return;
					}
					this.rowLayouts.delete(model);
					if (model.state.kind === 'ready') this.expandedPreviewRegions.delete(model);
					// Pending computation must not unmount an editor receiving input.
					if (model.state.kind === 'ready') this.measuredHeights.delete(item.id);
					this.sections.get(index)?.updateStatus();
					if (this.viewModel.activeChange?.itemId === item.id) this.viewModel.activeChange = undefined;
					if (!this.viewModel.isCollapsed(item.id)) this.refreshLayout();
				});
			};
			observe();
			this.itemListeners.add(item.onDidChange(() => {
				observe();
				this.sections.get(index)?.updateStatus();
				// Resolving the text models leaves the placeholder intact until the diff
				// is ready. Eviction also preserves the last measured editor height.
				if (this.viewModel.isCollapsed(item.id) || item.state === 'loading' || item.model?.state.kind === 'loading') return;
				if (item.state === 'unresolved' && this.measuredHeights.has(item.id)) return;
				this.refreshLayout();
			}));
		}
	}

	private refreshLayout(): void {
		if (!this.visible) return;
		if (this.projecting) {
			this.scheduleLayoutRefresh();
			return;
		}
		const previousLayouts = this.layouts.slice();
		const previousScrollTop = this.scrollView.getLogicalScrollTop();
		let wrapping: { readonly fontInfo: FontInfo; readonly column: number; } | undefined;
		if (this.wordWrap && !this.usePreview) {
			const gutterWidth = this.showLineNumbers ? 52 : 0;
			const cellWidth = Math.max(1, (this.viewportWidth - this.horizontalInset) / 2 - gutterWidth);
			const fontInfo = this.fontInfo ??= FontMeasurements.readFontInfo(getWindow(this.domNode), this.fontInfoSettings);
			const viewportColumn = Math.max(1, Math.floor(cellWidth / fontInfo.typicalHalfwidthCharacterWidth));
			const mode = this.temporaryWordWrap ?? this.configuredWordWrap;
			const configuredColumn = this.editorOptions.wordWrapColumn ?? 80;
			const column = mode === 'wordWrapColumn' ? configuredColumn : mode === 'bounded' ? Math.min(configuredColumn, viewportColumn) : viewportColumn;
			wrapping = { fontInfo, column };
		}
		const gap = this.layoutStyle === 'flat' ? 0 : SECTION_GAP;
		let top = gap;
		this.layouts.length = 0;
		for (let index = 0; index < this.items.length; index++) {
			const item = this.items[index]!;
			const collapsed = this.viewModel.isCollapsed(item.id);
			const model = this.comparison(item);
			let rows = model ? this.rowLayouts.get(model) : undefined;
			if (!rows && model && !collapsed) {
				rows = this.usePreview
					? computeDiffPreviewLayout(model, this.lineHeight, this.getHideUnchangedRegionsOptions(item), this.expandedPreviewRegions.get(model) ?? new Set(), this.inlinePreview, this.wordWrap)
					: computeDiffRowLayout(item.model!, this.lineHeight, wrapping);
				this.rowLayouts.set(model, rows);
			}
			rows ??= { height: 0, getOffset: () => 0 };
			// A short placeholder would pull many unresolved files into the viewport
			// and load them before the first comparison establishes its real height.
			const estimatedHeight = model?.diff ? rows.height : item.binary || item.unavailableMessage || item.state === 'error' ? this.lineHeight * 5
				: Math.max(this.lineHeight * 5, this.viewportHeight - this.headerHeight);
			const bodyHeight = collapsed ? 0 : Math.max(this.lineHeight, this.measuredHeights.get(item.id) ?? estimatedHeight);
			const height = this.headerHeight + bodyHeight;
			const layout = { top, bodyHeight, height, rows };
			this.layouts.push(layout);
			top += height + gap;
		}
		let appliedScrollTop = this.scrollView.setLayout(this.layouts, top, this.viewportHeight, previousScrollTop);
		if (this.wrapCorrection) {
			this.scrollView.setLogicalScrollTop(appliedScrollTop + this.wrapCorrection);
			this.wrapCorrection = 0;
			appliedScrollTop = this.scrollView.getLogicalScrollTop();
		}
		const anchor = this.restoredScrollAnchor;
		const index = anchor ? this.items.findIndex(item => item.id === anchor.itemId) : -1;
		const restored = this.layouts[index];
		if (restored && anchor) {
			const target = restored.top + Math.min(anchor.offset, Math.max(0, restored.height - 1));
			this.scrollView.setLogicalScrollTop(target);
			// Complete editor folding and neighbor loads can settle after the diff.
			// Keep this file target until an explicit input supersedes restoration.
		} else if (anchor) this.restoredScrollAnchor = undefined;
		this.logger.layoutChanged(previousLayouts, this.layouts, previousScrollTop, appliedScrollTop);
		this.project(restored ? this.scrollView.getLogicalScrollTop() : appliedScrollTop);
	}

	/** Mount editors only around the viewport; file models remain owned by the caller. */
	private project(viewportTop?: number, retainHeaders = false): void {
		if (!this.visible) return;
		if (this.projecting) {
			this.scheduleLayoutRefresh();
			return;
		}
		viewportTop ??= this.scrollView.getLogicalScrollTop();
		// Editor layout and restoration can synchronously scroll; finish this mount pass before changing its range.
		this.projecting = true;
		try {
			const overscan = this.overscanRowCount * this.lineHeight;
			const { start, end } = this.scrollView.project(overscan, viewportTop, retainHeaders);
			for (let index = start; index < end; index++) {
				const item = this.items[index]!;
				const section = this.sections.get(index)!;
				const layout = this.layouts[index]!;
				if (!this.scrollView.isCompressed && this.viewModel.isCollapsed(item.id)) {
					section.layoutCollapsed(layout);
					continue;
				}
				const rendered = this.scrollView.renderedRange(layout, overscan, viewportTop);
				const dimension = section.layout(this.scrollView.isCompressed
					? { top: rendered.top, height: rendered.height, bodyHeight: Math.max(0, rendered.height - this.headerHeight) }
					: layout, this.viewportWidth - this.horizontalInset, this.viewportHeight);
				if (this.viewModel.isCollapsed(item.id) || !this.viewportWidth || !this.viewportHeight) {
					section.unmount();
					continue;
				}
				section.retainModel();
				const comparison = this.comparison(item);
				if (!comparison) {
					if (item.state === 'unresolved' || (item.snapshot && item.state === 'ready')) void this.resolveComparison(item).catch(() => undefined);
					continue;
				}
				if (this.usePreview) {
					if (comparison.state.kind !== 'ready') continue;
					section.renderPreview(comparison, layout.rows as DiffPreviewLayout, Math.max(0, viewportTop - layout.top), this.lineHeight, overscan, {
						family: this.fontInfoSettings.fontFamily, size: this.fontInfoSettings.fontSize, ligatures: this.editorOptions.fontLigatures ?? false,
					}, this.themeService.getColorTheme(), this.editorOptions.showInlineChanges ?? true,
						this.onOpenEditor ? (side, range) => this.onOpenEditor!(item, side, range) : undefined, (row, side) => {
							const current = this.layouts[index]!;
							this.scrollView.setLogicalScrollTop(current.top + current.rows.getOffset(row, side));
							this.project();
						}, row => {
							if (item.snapshot?.patchGaps) {
								this.showWholeFile(item.id);
								return;
							}
							const expanded = this.expandedPreviewRegions.get(comparison) ?? new Set<number>();
							expanded.add(row);
							this.expandedPreviewRegions.set(comparison, expanded);
							this.rowLayouts.delete(comparison);
							this.refreshLayout();
						}, correction => {
							if (viewportTop >= layout.top && viewportTop < layout.top + layout.height) this.wrapCorrection += correction;
							this.scheduleLayoutRefresh();
						});
					continue;
				}
				if (!item.model) continue;
				if (!section.editor) {
					// Mount the final aligned rows once instead of painting the full file
					// and rebuilding it when its first diff and hidden ranges arrive.
					if (item.model.state.kind === 'loading') continue;
					const state = section.saveViewState();
					const restoresCursor = [state.original, state.modified].some(state => state?.cursorState.some(cursor =>
						cursor.position.lineNumber !== 1 || cursor.position.column !== 1
						|| cursor.selectionStart.lineNumber !== 1 || cursor.selectionStart.column !== 1));
					const hiddenRegions = this.getHideUnchangedRegionsOptions(item);
					section.mount(this.acquireEditor({
						container: section.editorHostDomNode,
						dimension,
						model: item.model,
						originalAriaLabel: item.originalLabel,
						modifiedAriaLabel: item.modifiedLabel,
						readOnly: item.readOnly,
						scrollBeyondLastLine: false,
						scrollbar: { vertical: 'hidden', verticalScrollbarSize: 0 },
						overviewRulerLanes: 0,
						renderOverviewRuler: false,
						...this.viewOptions,
						wordWrap: this.temporaryWordWrap ?? this.configuredWordWrap,
						// Restoring the unchanged default cursor emits no selection change.
						// Only other cursors need restoration before compacting their regions.
						hideUnchangedRegions: restoresCursor ? { ...hiddenRegions, enabled: false } : hiddenRegions,
						...this.editorOptions,
					}), dimension, editor => this.attachEditor?.(item, editor));
					if (restoresCursor) {
						section.editor!.setHideUnchangedRegionsOptions(hiddenRegions);
					}
				}
				const editor = section.editor!;
				const contentHeight = editor.getContentHeight();
				if (contentHeight > 0 && Math.abs(contentHeight - (this.measuredHeights.get(item.id) ?? layout.bodyHeight)) > 1) {
					this.measuredHeights.set(item.id, contentHeight);
					this.scheduleLayoutRefresh();
				}
				const desiredScroll = Math.max(0, viewportTop - layout.top);
				this.syncingEditorScroll = true;
				try {
					if (editor.originalEditor.getScrollTop() !== desiredScroll) editor.originalEditor.setScrollTop(desiredScroll);
					if (editor.modifiedEditor.getScrollTop() !== desiredScroll) editor.modifiedEditor.setScrollTop(desiredScroll);
				} finally {
					this.syncingEditorScroll = false;
				}
				if (this.viewModel.activeChange?.itemId === item.id && editor.currentChangeRow !== this.viewModel.activeChange.rowIndex) {
					editor.restoreChangeRow(this.viewModel.activeChange.rowIndex);
				}
			}
		} finally {
			this.projecting = false;
		}
	}

	private acquireEditor(options: DiffEditorWidgetOptions): DiffEditorWidget {
		const editor = this.idleEditors.pop();
		if (!editor) {
			const created = this.instantiationService.createInstance(DiffEditorWidget, options);
			this.editorPool.set(created, created);
			return created;
		}
		// Configuration must not retain a retired file's model or hosting template.
		const { container, model, dimension, ...configuration } = options;
		try {
			container.append(editor.element);
			editor.layout(dimension);
			editor.updateOptions({ ...configuration, readOnly: options.readOnly ?? false });
			editor.setModel(model);
			return editor;
		} catch (error) {
			this.editorPool.deleteAndDispose(editor);
			throw error;
		}
	}

	private releaseEditor(editor: DiffEditorWidget): void {
		if (editor.hasFocus()) this.domNode.focus({ preventScroll: true });
		editor.setModel(null);
		editor.element.remove();
		// Retain only a small set of model-free controls, including after Collapse All.
		if (!this.isDisposed && this.idleEditors.length < 2) this.idleEditors.push(editor);
		else this.editorPool.deleteAndDispose(editor);
	}

	private scheduleLayoutRefresh(): void {
		if (this.layoutRefreshScheduled) return;
		this.layoutRefreshScheduled = true;
		queueMicrotask(() => {
			this.layoutRefreshScheduled = false;
			if (!this.isDisposed) this.refreshLayout();
		});
	}

	private async selectRelativeChange(delta: -1 | 1, focus = true): Promise<MultiDiffEditorLocation | undefined> {
		if (this.items.length === 0) {
			this.announcements.status(localize('diffEditor.noChanges', 'No differences'));
			return undefined;
		}
		const generation = ++this.navigationGeneration;
		const signal = this.navigationAbortController.signal;
		const active = this.viewModel.activeChange;
		const activeIndex = active ? this.items.findIndex(item => item.id === active.itemId) : -1;
		const firstIndex = activeIndex >= 0 ? activeIndex : delta > 0 ? 0 : this.items.length - 1;
		const maxSteps = active && this.loopChanges ? this.items.length + 1 : this.items.length;
		for (let step = 0; step < maxSteps; step++) {
			const rawIndex = firstIndex + step * delta;
			if (!this.loopChanges && (rawIndex < 0 || rawIndex >= this.items.length)) break;
			const index = rot(rawIndex, this.items.length);
			const item = this.items[index]!;
			if (item.binary || item.unavailableMessage) continue;
			const retention = item.retain?.();
			try {
				let model: ReviewModel;
				try {
					const resolved = await this.resolveComparison(item);
					if (!resolved) continue;
					model = resolved;
					await this.waitForReady(model, signal);
				} catch {
					if (!this.isDisposed && generation === this.navigationGeneration) {
						this.announcements.status(formatNlsMessage(localize('multiDiffEditor.loadError', 'Could not load {0}'), { 0: item.label }));
					}
					return undefined;
				}
				if (this.isDisposed || generation !== this.navigationGeneration) return undefined;
				const rows = model.diff!.rows;
				const firstRow = step === 0 && activeIndex === index
					? active!.rowIndex + delta
					: delta > 0 ? 0 : rows.length - 1;
				const hunks = model.diff!.hunks;
				const hunk = delta > 0 ? hunks.find(hunk => hunk.rowEnd > firstRow) : [...hunks].reverse().find(hunk => hunk.rowStart <= firstRow);
				if (hunk) {
					const rowIndex = delta > 0 ? Math.max(firstRow, hunk.rowStart) : Math.min(firstRow, hunk.rowEnd - 1);
					const location = { itemId: item.id, rowIndex };
					this.revealChange(location, focus);
					this.announceChange(location);
					return location;
				}
			} finally { retention?.dispose(); }
		}
		if (active && !this.loopChanges) return active;
		this.announcements.status(localize('diffEditor.noChanges', 'No differences'));
		return undefined;
	}

	private cancelPendingNavigation(): void {
		this.restoredScrollAnchor = undefined;
		this.navigationGeneration++;
		this.navigationAbortController.abort();
		this.navigationAbortController = new AbortController();
		this.initialNavigation = undefined;
	}

	private waitForReady(model: ReviewModel, signal: AbortSignal): Promise<void> {
		if (signal.aborted || ('isDisposed' in model && model.isDisposed)) { return Promise.reject(new Error('Multi-diff navigation was cancelled')); }
		if (model.state.kind === 'ready') return Promise.resolve();
		if (model.state.kind === 'error') return Promise.reject(model.state.error);
		return new Promise<void>((resolve, reject) => {
			const listeners = new DisposableStore();
			listeners.add(model.onDidChange(state => {
				if (state.kind === 'loading') return;
				listeners.dispose();
				if (state.kind === 'error') reject(state.error);
				else resolve();
			}));
			const abort = (): void => {
				listeners.dispose();
				reject(new Error('Multi-diff navigation was cancelled'));
			};
			listeners.add(addDisposableListener(signal, 'abort', abort, { once: true }));
			if (signal.aborted) abort();
		});
	}

	private announceChange(location: MultiDiffEditorLocation): void {
		const item = this.items.find(candidate => candidate.id === location.itemId)!;
		if (this.items.every(candidate => candidate.binary || candidate.unavailableMessage || this.comparison(candidate)?.state.kind === 'ready')) {
			const changes = this.items.flatMap(candidate => candidate.binary || candidate.unavailableMessage ? [] : Array.from(this.comparison(candidate)!.diff!.rows.changedEntries(), ([rowIndex]) => ({ itemId: candidate.id, rowIndex })));
			const selectedIndex = changes.findIndex(change => change.itemId === location.itemId && change.rowIndex === location.rowIndex);
			this.announcements.status(formatNlsMessage(localize('multiDiffEditor.changeLocation', 'Change {0} of {1}, {2}'), { 0: selectedIndex + 1, 1: changes.length, 2: item.label }));
			return;
		}
		this.announcements.status(formatNlsMessage(localize('multiDiffEditor.changeInFile', 'Change in {0}'), { 0: item.label }));
	}

	private revealChange(location: MultiDiffEditorLocation, focus = true): void {
		const itemIndex = this.items.findIndex(item => item.id === location.itemId);
		if (itemIndex < 0) throw new RangeError(`Unknown multi-diff item '${location.itemId}'`);
		const item = this.items[itemIndex]!;
		const model = this.comparison(item);
		if (!isNonNegativeSafeInteger(location.rowIndex) || model?.diff?.rows.get(location.rowIndex)?.kind === LineDiffKind.Unchanged || !model?.diff?.rows.get(location.rowIndex)) {
			throw new RangeError('Multi-diff change row is outside its item');
		}
		const previous = this.viewModel.activeChange;
		if (previous) this.sections.get(this.items.findIndex(item => item.id === previous.itemId))?.editor?.clearActiveChange();
		if (this.viewModel.expand(location.itemId)) {
			this.sections.get(itemIndex)?.setCollapsed(false);
			this.refreshLayout();
		}
		this.viewModel.activeChange = Object.freeze({ ...location });
		this.activateItem(location.itemId);
		let layout = this.layouts[itemIndex]!;
		if (!this.sections.get(itemIndex)?.editor) {
			this.scrollView.setLogicalScrollTop(layout.top);
			this.project();
			layout = this.layouts[itemIndex]!;
		}
		const control = this.sections.get(itemIndex)?.editor;
		const row = model.diff.rows.get(location.rowIndex)!;
		const codeEditor = row.modifiedLineIndex === undefined ? control?.originalEditor : control?.modifiedEditor;
		const lineNumber = (row.modifiedLineIndex ?? row.originalLineIndex ?? 0) + 1;
		// Full-file row offsets overestimate the position after unchanged lines are hidden.
		const rowTop = layout.top + (codeEditor?.getTopForLineNumber(lineNumber) ?? layout.rows.getOffset(location.rowIndex, 'modified'));
		const rowBottom = this.usePreview ? rowTop + this.lineHeight : layout.top + (codeEditor?.getBottomForLineNumber(lineNumber) ?? layout.rows.getOffset(location.rowIndex + 1));
		const editorViewportHeight = Math.max(1, this.viewportHeight - this.headerHeight);
		const scrollTop = this.scrollView.getLogicalScrollTop();
		if (rowTop < scrollTop) this.scrollView.setLogicalScrollTop(rowTop);
		else if (rowBottom > scrollTop + editorViewportHeight) this.scrollView.setLogicalScrollTop(Math.max(0, rowBottom - editorViewportHeight));
		this.project();
		const editor = this.sections.get(itemIndex)?.editor;
		if (this.usePreview) this.sections.get(itemIndex)?.revealPreviewRow(location.rowIndex, focus);
		if (editor) {
			editor.revealChangeRow(location.rowIndex, false);
			const row = model.diff.rows.get(location.rowIndex)!;
			if (!focus) {
				editor.modifiedEditor.setPosition({ lineNumber: Math.min(model.modified.lineCount, lineNumber), column: 1 });
			}
			if (focus) {
				if (row.modifiedLineIndex !== undefined) editor.modifiedEditor.focus();
				else editor.originalEditor.focus();
			}
		}
	}

	private handleEditorScroll(index: number, source: CodeEditorWidget): void {
		// Unfocused children can clamp their scroll while models or hidden regions refresh.
		// The outer viewport owns restoration; only focused editor input may move it.
		if (this.syncingEditorScroll || this.projecting || !source.hasTextFocus()) return;
		if (source.getScrollTop() === 0 && this.scrollView.getLogicalScrollTop() < this.layouts[index]!.top) return;
		const desiredScroll = this.layouts[index]!.top + source.getScrollTop();
		if (Math.abs(this.scrollView.getLogicalScrollTop() - desiredScroll) > 1) this.scrollView.setLogicalScrollTop(desiredScroll);
	}

	private async revealHeader(index: number): Promise<void> {
		this.cancelPendingNavigation();
		const generation = this.navigationGeneration;
		const signal = this.navigationAbortController.signal;
		const item = this.items[index]!;
		this.restoredScrollAnchor = { itemId: item.id, offset: 0 };
		const retention = item.retain?.();
		const reveal = () => {
			this.scrollView.setLogicalScrollTop(this.layouts[index]!.top);
			this.project();
			this.sections.get(index)?.focusHeader();
		};
		try {
			reveal();
			if (item.binary || item.unavailableMessage || this.comparison(item)?.state.kind === 'ready') return;
			const model = await this.resolveComparison(item);
			if (model) await this.waitForReady(model, signal);
			if (this.isDisposed || generation !== this.navigationGeneration) return;
			// Estimated file heights can change while loading. Keep the requested
			// file retained and restore its header after its real rows are known.
			this.refreshLayout();
			reveal();
		} catch {
			if (!this.isDisposed && generation === this.navigationGeneration) {
				this.announcements.status(formatNlsMessage(localize('multiDiffEditor.loadError', 'Could not load {0}'), { 0: item.label }));
			}
		} finally { retention?.dispose(); }
	}

	private handleKeydown(event: KeyboardEvent): void {
		if (this.restoredScrollAnchor && event.isComposing) this.cancelPendingNavigation();
		if (event.defaultPrevented || event.isComposing || event.getModifierState('AltGraph')) return;
		if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
			const current = [...this.sections.entries()].find(([_, section]) => section.isHeaderTarget(event.target))?.[0];
			if (current !== undefined && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
				stopEvent(event);
				const target = event.key === 'Home' ? 0
					: event.key === 'End' ? this.items.length - 1
						: Math.max(0, Math.min(this.items.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)));
				if (target !== current) void this.revealHeader(target);
				return;
			}
		}
		if (this.restoredScrollAnchor) this.cancelPendingNavigation();
		if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'z') {
			stopEvent(event);
			this.toggleWordWrap();
			return;
		}
		if (event.target === this.domNode && !event.altKey && !event.ctrlKey && !event.metaKey) {
			// Keep keyboard paging in the same logical scroll owner as wheel and scrollbar input.
			let distance: number | undefined;
			if (event.key === ' ') distance = event.shiftKey ? -this.viewportHeight : this.viewportHeight;
			else if (!event.shiftKey) {
				switch (event.key) {
					case 'ArrowDown': distance = this.lineHeight; break;
					case 'ArrowUp': distance = -this.lineHeight; break;
					case 'PageDown': distance = this.viewportHeight; break;
					case 'PageUp': distance = -this.viewportHeight; break;
					case 'Home': distance = -Number.MAX_SAFE_INTEGER; break;
					case 'End': distance = Number.MAX_SAFE_INTEGER; break;
				}
			}
			if (distance !== undefined) {
				stopEvent(event);
				this.scrollView.setLogicalScrollTop(this.scrollView.getLogicalScrollTop() + distance);
				return;
			}
		}
		if (event.key !== 'F7' || event.ctrlKey || event.metaKey || event.altKey) return;
		stopEvent(event);
		if (event.shiftKey) this.previousChange();
		else this.nextChange();
	}
}
