import { structuralEquals } from '../../../../base/common/equals.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { Icon } from '../../../../base/common/icon.js';
import { IMultiDiffSourceResolverService } from './multiDiffSourceResolverService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { type IResourceEditorInput, type ISaveOptions, editorFactoryRegistry } from '../../../common/editor.js';
import { Emitter } from '../../../../base/common/event.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import type { IWorkingCopy } from '../../../services/workingCopy/common/workingCopy.js';
import { EditorWorkingCopy } from '../../../browser/parts/editor/textResourceEditor.js';
import { TextFileBinaryError } from '../../../services/textfile/common/textFileService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import './media/multiDiffEditorPane.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { type IDimension } from '../../../../base/browser/dom.js';
import { CancellationTokenSource, throwIfCancelled } from '../../../../base/common/cancellation.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { assertDefined, isRecord } from '../../../../base/common/types.js';
import { MultiDiffEditorWidget } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.js';
import type { DiffEditorWidget } from '../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { DocumentDiffItem, MultiDiffEditorModel, type IDocumentDiffItem } from '../../../../editor/browser/widget/multiDiffEditor/model.js';
import { bindActionContext } from '../../../../editor/browser/widget/multiDiffEditor/utils.js';
import { type MultiDiffEditorLocation } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorViewModel.js';
import { DiffModel } from '../../../../editor/common/diff/diffModel.js';
import { ICodeHighlightingService } from '../../../services/codeHighlighting/browser/codeHighlightingService.js';
import { maximumChatHighlightLength } from '../../../services/codeHighlighting/browser/chatHighlightProtocol.js';
import { ReviewSnapshot, type ReviewHighlighter } from '../../../../editor/common/diff/reviewSnapshot.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { type DiffLineStatistics, type IDocumentDiffProvider } from '../../../../editor/common/diff/documentDiffProvider.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ITextModelResourceService, type TextModelInput, type TextModelReference } from '../../../services/textmodelResolver/common/textModelResourceService.js';
import { IDiffService } from '../../../services/diff/common/diffService.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { type IEditorPaneWithViewState } from '../../../browser/parts/editor/editorWithViewState.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { resolveMultiDiffTexts, serializeMultiDiffInput, createMultiDiffEditorInput, isMultiDiffEditorInput, MULTI_DIFF_EDITOR_ID, multiDiffEditorItemKey, type MultiDiffEditorInput, type MultiDiffEditorInputItem } from './multiDiffEditorInput.js';
import { MultiDiffEditorToolbar } from './multiDiffEditorToolbar.js';
import { localize } from '../../../../nls.js';
import { posix } from '../../../../base/common/path.js';
import { Range } from '../../../../editor/common/core/range.js';
import { URI } from '../../../../base/common/uri.js';
import type { RevealOptions } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorWidgetImpl.js';
import type { IMultiDiffResourceId, IMultiDiffEditorOptionsViewState } from '../../../../editor/common/multiDiffEditor.js';
import {
	ActiveEditorContext, ActiveEditorReadonlyContext, IsSessionsWindowContext, StaticResourceContextKey,
} from '../../../common/contextkeys.js';
import { CodeEditorConfiguration } from '../../codeEditor/common/editorConfiguration.js';
import { getDiffComputationOptions, getDiffWordWrap } from '../../../common/editor/editorOptions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IResourceLabelService, type IResourceLabel } from '../../../browser/labels.js';
import { WorkbenchConfiguration } from '../../../common/configuration.js';
import { getMultiDiffEditorFileListViewMode, isMultiDiffEditorFileListEnabled, MultiDiffEditorFileIsBinaryContext, MultiDiffEditorFileListAvailableContext, MultiDiffEditorFileListEnabledContext, MultiDiffEditorFileListViewModeContext, onDidChangeMultiDiffEditorFileList, type MultiDiffEditorFileListViewMode } from '../common/multiDiffEditor.js';
import { type IMultiDiffFileListPresentation, MultiDiffEditorWithFileListWidget, renderStatistics } from './multiDiffEditorWithFileListWidget.js';

export const MultiDiffEditorAllCollapsed = new RawContextKey<boolean>('multiDiffEditorAllCollapsed', false);
export const MultiDiffEditorHideUnchangedRegions = new RawContextKey<boolean>('multiDiffEditorHideUnchangedRegions', true);
export const MultiDiffEditorPreview = new RawContextKey<boolean>('multiDiffEditorPreview', false);

export interface MultiDiffEditorOptions {
	/** A composed editor retains its own menu identity while reusing this comparison widget. */
	readonly activeEditorId?: string;
	readonly showFileListStatistics?: boolean;
	readonly createFileListActions?: (row: HTMLElement, item: MultiDiffEditorInputItem) => IDisposable;
	readonly viewMode?: 'inline' | 'sideBySide';
	readonly compactFileHeader?: boolean;
	/** Keep snapshot previews inline without editor entry points or changes to profile preferences. */
	readonly previewOnly?: boolean;
	readonly fileHeaderHeight?: number;
	/** Session hosts can resolve an immutable revision only when the file is projected. */
	readonly resolveItem?: (item: MultiDiffEditorInputItem, signal: AbortSignal) => Promise<MultiDiffEditorInputItem>;
	readonly createFileActions?: (container: HTMLElement, item: MultiDiffEditorInputItem) => IDisposable;
	readonly attachEditor?: (item: MultiDiffEditorInputItem, editor: DiffEditorWidget) => IDisposable | undefined;
	readonly lineHeight?: number;
	readonly wordWrapColumn?: number;
	readonly fontFamily?: string;
	readonly fontSize?: number;
	readonly fontLigatures?: boolean;
	readonly showLineNumbers?: boolean;
	readonly showInlineChanges?: boolean;
	readonly loopChanges?: boolean;
}

/** Workbench pane that loads visible comparisons and hosts the generic editor widget. */
export class MultiDiffEditor extends EditorPane implements IEditorPaneWithViewState {
	public readonly id = MULTI_DIFF_EDITOR_ID;
	public readonly viewStateTypeId = 'ash.multiDiffEditor';
	private readonly session = this._register(new MutableDisposable<MultiDiffEditorSession>());
	private readonly pendingSession = this._register(new MutableDisposable<MultiDiffEditorSession>());
	private editorContainerDomNode: HTMLDivElement | undefined;
	private dimension: IDimension = { width: 0, height: 0 };
	private readonly workingCopiesEmitter = this._register(new Emitter<void>());
	private readonly workingCopiesListener = this._register(new MutableDisposable<IDisposable>());
	private readonly collapseStateListener = this._register(new MutableDisposable<IDisposable>());
	private readonly hideUnchangedRegionsListener = this._register(new MutableDisposable<IDisposable>());
	private previewEnabled = false;
	private fileListAvailable: boolean;
	private presentation: IMultiDiffFileListPresentation | undefined;
	public readonly onDidChangeWorkingCopies = this.workingCopiesEmitter.event;

	public getWorkingCopies(): readonly IWorkingCopy[] {
		return this.session.value?.workingCopies ?? [];
	}

	public get workingCopy(): IWorkingCopy | undefined {
		return this.session.value?.getActiveWorkingCopy();
	}

	public async save(options?: ISaveOptions): Promise<void> {
		await this.session.value?.save(options);
	}

	constructor(
		private readonly options: MultiDiffEditorOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly fileListStorage: IStorageService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super(MULTI_DIFF_EDITOR_ID, themeService, fileListStorage);
		this.fileListAvailable = (!options.activeEditorId || options.activeEditorId === MULTI_DIFF_EDITOR_ID) && !options.attachEditor;
		this._register(onDidChangeMultiDiffEditorFileList(fileListStorage, () => this.updateFileList()));
		this.previewEnabled = !options.attachEditor && (options.previewOnly || configuration.getValue(CodeEditorConfiguration.diffReviewPreview));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (options.previewOnly || !event.affectsConfiguration(CodeEditorConfiguration.diffReviewPreview)) return;
			this.previewEnabled = !options.attachEditor && configuration.getValue(CodeEditorConfiguration.diffReviewPreview);
			this.session.value?.editor?.setPreview(this.previewEnabled);
			this.updateCollapseContext();
		}));
	}

	public override create(parent: HTMLElement): void {
		if (this.editorContainerDomNode) throw new ReferenceError('MultiDiffEditor has already been created');
		const editorContainerDomNode = h(parent.ownerDocument, 'div');
		editorContainerDomNode.className = 'stanza-multi-diff-editor-pane';
		parent.append(editorContainerDomNode);
		super.create(editorContainerDomNode);
		this.editorContainerDomNode = editorContainerDomNode;
		this._register(toDisposable(() => {
			editorContainerDomNode.remove();
			this.editorContainerDomNode = undefined;
		}));
	}

	public override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		if (!isMultiDiffEditorInput(input)) throw new TypeError('Multi-diff editor pane requires a multi-diff editor input');
		const container = this.requireContainer();
		throwIfCancelled(signal, 'Multi-diff editor input loading was cancelled');
		let next: MultiDiffEditorSession | undefined;
		try {
			next = this.instantiationService.createInstance(
				MultiDiffEditorSession, container, input,
				input.label ?? 'Changes', this.options, signal,
			);
			this.pendingSession.value = next;
			if (this.presentation) next.comparison.setPresentation(this.presentation);
			next.setFileListState(this.fileListEnabled, getMultiDiffEditorFileListViewMode(this.fileListStorage) ?? 'list');
			next.layout(this.dimension);
			await next.resolveVisible();
			throwIfCancelled(signal, 'Multi-diff editor input loading was cancelled');
			if (this.pendingSession.value !== next) throw new Error('Multi-diff editor input loading was cancelled');
		} catch (error) {
			if (this.pendingSession.value === next) this.pendingSession.clear();
			next?.dispose();
			throw error;
		}
		this.session.value = this.pendingSession.clearAndLeak();
		this.workingCopiesListener.value = this.session.value?.onDidChangeWorkingCopies(() => this.workingCopiesEmitter.fire());
		this.collapseStateListener.value = this.session.value?.editor?.onDidChangeCollapseState(() => this.updateCollapseContext());
		this.hideUnchangedRegionsListener.value = this.session.value?.editor?.onDidChangeHideUnchangedRegions(() => this.updateCollapseContext());
		this.updateCollapseContext();
		this.updateFileList();
		this.workingCopiesEmitter.fire();
		this.session.value?.show();
	}

	public override clearInput(): void {
		this.collapseStateListener.clear();
		this.hideUnchangedRegionsListener.clear();
		this.workingCopiesListener.clear();
		this.pendingSession.clear();
		this.session.clear();
		this.updateCollapseContext();
		this.updateFileList();
		this.workingCopiesEmitter.fire();
	}

	/** Updates an open comparison from the same source while retaining its file navigator. */
	public updateInput(input: MultiDiffEditorInput): boolean {
		const session = this.session.value;
		if (!session || session.resource.toString() !== input.resource.toString()) return false;
		session.updateInput(input);
		return true;
	}

	public override layout(dimension: IDimension): void {
		this.dimension = { width: Math.max(0, dimension.width), height: Math.max(0, dimension.height) };
		this.session.value?.layout(this.dimension);
	}

	public override setVisible(visibility: boolean): void {
		super.setVisible(visibility);
		this.session.value?.setVisible(visibility);
		if (visibility) this.session.value?.layout(this.dimension);
		if (visibility) this.updateCollapseContext();
		if (visibility) this.updateFileList();
	}

	public setFileListPresentation(presentation: IMultiDiffFileListPresentation): void {
		const previous = this.presentation;
		this.presentation = presentation;
		this.session.value?.comparison.setPresentation(presentation);
		this.pendingSession.value?.comparison.setPresentation(presentation);
		if (previous?.enabled !== presentation.enabled) this.updateFileList();
	}

	public get comparisonItems(): readonly IDocumentDiffItem[] {
		return this.session.value?.model.items ?? [];
	}

	public setFileListAvailable(available: boolean): void {
		this.fileListAvailable = available;
		this.updateFileList();
	}

	private get fileListEnabled(): boolean {
		return this.fileListAvailable && (this.presentation?.enabled ?? isMultiDiffEditorFileListEnabled(this.fileListStorage));
	}

	private updateFileList(): void {
		const enabled = this.fileListEnabled;
		const mode = getMultiDiffEditorFileListViewMode(this.fileListStorage) ?? 'list';
		this.session.value?.setFileListState(enabled, mode);
		this.pendingSession.value?.setFileListState(enabled, mode);
		if (this.isVisible()) {
			this.contextKeyService.setContext(MultiDiffEditorFileListAvailableContext.key, this.fileListAvailable);
			this.contextKeyService.setContext(MultiDiffEditorFileListEnabledContext.key, enabled);
			this.contextKeyService.setContext(MultiDiffEditorFileListViewModeContext.key, mode);
		}
	}

	public override focus(): void {
		this.session.value?.focus();
	}

	public override getControl(): DiffEditorWidget | undefined {
		return this.session.value?.editor?.getActiveControl();
	}

	public get preview(): boolean { return this.previewEnabled; }
	public async togglePreview(): Promise<void> {
		if (this.options.attachEditor || this.options.previewOnly) return;
		await this.configuration.updateValue(CodeEditorConfiguration.diffReviewPreview, !this.previewEnabled);
	}
	public reveal(resource: IMultiDiffResourceId, options?: RevealOptions): void { this.session.value?.editor?.reveal(resource, options); }
	public setViewMode(mode: 'inline' | 'sideBySide'): void {
		this.session.value?.editor?.setViewMode(mode === 'sideBySide', false, 0);
	}
	public showWholeFile(item: MultiDiffEditorInputItem): void {
		this.session.value?.editor?.showWholeFile(multiDiffEditorItemKey(item));
	}

	public setFileCollapsed(item: MultiDiffEditorInputItem, collapsed: boolean): void {
		this.session.value?.editor?.setItemCollapsed(multiDiffEditorItemKey(item), collapsed);
	}
	public getReviewLocation(): ReturnType<MultiDiffEditorWidget['getReviewLocation']> { return this.session.value?.editor?.getReviewLocation(); }
	public getAccessibleContent(): string | undefined { return this.session.value?.editor?.getAccessibleContent(); }
	public getFileListAccessibleContent(): string | undefined { return this.session.value?.getFileListAccessibleContent(); }

	public getActiveDiffItem(): MultiDiffEditorInputItem | undefined {
		return this.session.value?.getActiveDiffItem();
	}

	public saveViewState(): unknown {
		return this.session.value?.saveViewState() ?? null;
	}

	public restoreViewState(state: unknown): void {
		const editor = this.session.value?.editor;
		if (!editor) throw new Error('Multi-diff editor view-state restoration is unavailable');
		if (isRecord(state) && (Object.keys(state).length === 0 || 'revealData' in state)) {
			const reveal = state.revealData;
			if (reveal === undefined) { return; }
			if (!isRecord(reveal) || !isRecord(reveal.resource)
				|| ![reveal.resource.original, reveal.resource.modified].some(resource => resource instanceof URI)
				|| ![reveal.resource.original, reveal.resource.modified].every(resource => resource === undefined || resource instanceof URI)
				|| (reveal.range !== undefined && (!Range.isIRange(reveal.range)
					|| ![reveal.range.startLineNumber, reveal.range.startColumn, reveal.range.endLineNumber, reveal.range.endColumn].every(value => Number.isSafeInteger(value) && value > 0)))) {
				throw new TypeError('Invalid multi-diff editor view state');
			}
			const options = reveal as unknown as NonNullable<IMultiDiffEditorOptionsViewState['revealData']>;
			editor.reveal(options.resource, { range: options.range ? Range.lift(options.range) : undefined, highlight: false });
			return;
		}
		this.session.value!.restoreViewState(state);
	}

	public toggleWordWrap(): void {
		this.session.value?.editor?.toggleWordWrap();
	}

	public nextChange(): Promise<MultiDiffEditorLocation | undefined> | undefined {
		return this.session.value?.editor?.nextChange();
	}

	public previousChange(): Promise<MultiDiffEditorLocation | undefined> | undefined {
		return this.session.value?.editor?.previousChange();
	}

	public collapseAll(): void {
		this.session.value?.editor?.collapseAll();
	}

	public expandAll(): void {
		this.session.value?.editor?.expandAll();
	}

	public toggleCollapseAll(): void {
		this.session.value?.editor?.toggleCollapseAll();
	}

	private updateCollapseContext(): void {
		// Retained hidden tabs must not overwrite the active editor's title state.
		if (this.isVisible()) {
			this.contextKeyService.setContext(MultiDiffEditorAllCollapsed.key, this.session.value?.editor?.allCollapsed ?? false);
			this.contextKeyService.setContext(MultiDiffEditorHideUnchangedRegions.key, this.session.value?.editor?.collapseUnchangedRegions ?? true);
			this.contextKeyService.setContext(MultiDiffEditorPreview.key, this.previewEnabled);
		}
	}

	public toggleCollapseUnchangedRegions(): Promise<void> | undefined {
		return this.session.value?.editor?.toggleCollapseUnchangedRegions();
	}

	private requireContainer(): HTMLDivElement {
		assertDefined(this.editorContainerDomNode, new ReferenceError('Multi-diff editor pane has not been created'));
		return this.editorContainerDomNode;
	}
}

interface ComparisonEntry {
	readonly input: MultiDiffEditorInputItem;
	readonly item: DocumentDiffItem;
	readonly resolve: () => Promise<MultiDiffEditorInputItem>;
	statistics?: DiffLineStatistics;
	pending?: {
		readonly controller: AbortController;
		readonly result: Promise<DiffLineStatistics | undefined>;
		users: number;
	};
}

class MultiDiffEditorSession extends Disposable {
	private readonly copies = new Map<string, IWorkingCopy>();
	private readonly copiesEmitter = this._register(new Emitter<void>());
	public readonly onDidChangeWorkingCopies = this.copiesEmitter.event;
	public get workingCopies(): readonly IWorkingCopy[] { return [...this.copies.values()]; }
	public readonly editor: MultiDiffEditorWidget | undefined;
	private readonly models = new Set<DiffModel>();
	private readonly idleComparisons = new Map<DocumentDiffItem, number>();
	private readonly itemResources = this._register(new MutableDisposable<DisposableStore>());
	readonly model: MultiDiffEditorModel;
	private entries = new Map<string, ComparisonEntry>();
	private refreshGeneration = 0;
	private pendingViewState: unknown;
	private readonly computationService: IDocumentDiffProvider;
	private readonly emptyDomNode: HTMLDivElement;
	private readonly abortController = new AbortController();
	private readonly openingAbortListener = this._register(new MutableDisposable<IDisposable>());
	private readonly domNode: HTMLDivElement;
	private readonly editorDomNode: HTMLDivElement;
	readonly comparison: MultiDiffEditorWithFileListWidget;
	private dimension: IDimension = { width: 0, height: 0 };
	private readonly toolbar = this._register(new MutableDisposable<MultiDiffEditorToolbar>());
	private visible = false;
	private hasBeenVisible = false;

	constructor(
		container: HTMLElement,
		private paneInput: MultiDiffEditorInput,
		private readonly label: string,
		private readonly options: MultiDiffEditorOptions,
		initialSignal: AbortSignal,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IDialogService private readonly dialogs: IDialogService,
		@ICommandService private readonly commandService: ICommandService,
		@IMultiDiffSourceResolverService private readonly sourceResolvers: IMultiDiffSourceResolverService,
		@IWorkingCopyService private readonly workingCopyService: IWorkingCopyService,
		@IResourceLabelService private readonly resourceLabels: IResourceLabelService,
		@ITextModelResourceService private readonly modelService: ITextModelResourceService,
		@IDiffService diffService: IDiffService,

		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super();
		try {
			this.domNode = h(container.ownerDocument, 'div');
			this.domNode.className = 'stanza-multi-diff-editor-session pending';
			this.editorDomNode = h(container.ownerDocument, 'div');
			this.editorDomNode.className = 'stanza-multi-diff-editor-host';
			const comparisonContainer = h(container.ownerDocument, 'div', { className: 'ash-multi-diff-comparison' });
			this.domNode.append(comparisonContainer);
			container.append(this.domNode);
			this._register(toDisposable(() => this.domNode.remove()));
			const abort = (): void => this.abortController.abort();
			this.openingAbortListener.value = addDisposableListener(initialSignal, 'abort', abort, { once: true });
			if (initialSignal.aborted) abort();
			const computationService = diffService.createComputationService();
			this._register(computationService);
			this.computationService = computationService;
			const resources = new DisposableStore();
			this.itemResources.value = resources;
			const items = this.createItems(paneInput, resources);
			this.model = this._register(new MultiDiffEditorModel(items));
			const isSessionsWindow = contextKeyService.getValue(IsSessionsWindowContext.key) === true;
			this._register(configuration.onDidChangeConfiguration(event => {
				for (const entry of this.entries.values()) {
					if (!entry.item.snapshot && entry.item.state !== 'loading') continue;
					const overrideIdentifier = this.snapshotLanguage(entry.input.modified);
					if (event.affectsConfiguration(CodeEditorConfiguration.diffIgnoreTrimWhitespace, { overrideIdentifier })
						|| event.affectsConfiguration(CodeEditorConfiguration.diffMaxComputationTime, { overrideIdentifier })
						|| event.affectsConfiguration('diffEditor.experimental.showMoves')) entry.item.invalidatePreview();
				}
				if (event.affectsConfiguration(CodeEditorConfiguration.diffIgnoreTrimWhitespace)
					|| event.affectsConfiguration(CodeEditorConfiguration.diffMaxComputationTime)) {
					for (const entry of this.entries.values()) {
						entry.statistics = undefined;
						entry.pending = undefined;
					}
				}
				if (!isSessionsWindow && event.affectsConfiguration(WorkbenchConfiguration.modernUI)) {
					this.editor?.setLayoutStyle(configuration.getValue<boolean>(WorkbenchConfiguration.modernUI) ? 'modern' : 'flat');
				}
				if (!options.viewMode && isSessionsWindow && (event.affectsConfiguration('diffEditor.renderSideBySide')
					|| event.affectsConfiguration('diffEditor.useInlineViewWhenSpaceIsLimited')
					|| event.affectsConfiguration('diffEditor.renderSideBySideInlineBreakpoint'))) {
					this.editor?.setViewMode(
						configuration.getValue('diffEditor.renderSideBySide'),
						configuration.getValue('diffEditor.useInlineViewWhenSpaceIsLimited'),
						configuration.getValue('diffEditor.renderSideBySideInlineBreakpoint'),
					);
				}
				if (event.affectsConfiguration(CodeEditorConfiguration.diffWordWrap)
					|| event.affectsConfiguration(CodeEditorConfiguration.wordWrap)) {
					if (!options.previewOnly) this.editor?.setConfiguredWordWrap(getDiffWordWrap(configuration));
				}
				if ([CodeEditorConfiguration.wordWrapColumn, CodeEditorConfiguration.lineHeight, CodeEditorConfiguration.fontFamily,
				CodeEditorConfiguration.fontSize, CodeEditorConfiguration.fontLigatures,
				CodeEditorConfiguration.diffShowLineNumbers, CodeEditorConfiguration.diffShowInlineChanges,
				CodeEditorConfiguration.diffLoopChanges].some(key => event.affectsConfiguration(key))) {
					this.editor?.updateOptions(this.getEditorOptions());
				}
				for (const model of this.models) {
					const languageId = model.modified.getLanguageId();
					if (event.affectsConfiguration(CodeEditorConfiguration.diffIgnoreTrimWhitespace, { overrideIdentifier: languageId })
						|| event.affectsConfiguration(CodeEditorConfiguration.diffMaxComputationTime, { overrideIdentifier: languageId })
						|| event.affectsConfiguration('diffEditor.experimental.showMoves')) {
						model.updateOptions(getDiffComputationOptions(configuration, languageId));
					}
				}
			}));
			const labels = this._register(this.resourceLabels.createGroup());
			this._register(toDisposable(() => this.abortController.abort()));
			this.emptyDomNode = h(container.ownerDocument, 'div');
			this.emptyDomNode.className = 'stanza-multi-diff-editor-empty';
			this.emptyDomNode.textContent = localize('multiDiff.empty', 'No changes in this selection.');
			this.editor = this._register(instantiationService.createInstance(MultiDiffEditorWidget, {
				container: this.editorDomNode,
				model: this.model,
				preview: !options.attachEditor && (options.previewOnly || configuration.getValue<boolean>(CodeEditorConfiguration.diffReviewPreview)),
				attachEditor: options.attachEditor && ((item: IDocumentDiffItem, editor: DiffEditorWidget) => {
					const input = this.entries.get(item.id)?.input;
					return input && options.attachEditor!(input, editor);
				}),
				onOpenEditor: options.previewOnly ? undefined : (item: IDocumentDiffItem, side: 'original' | 'modified', range: Range) => {
					const entry = this.entries.get(item.id);
					if (!entry) return;
					// Writable comparisons share their TextModel, unsaved text and undo history.
					// Snapshot sources may explicitly supply a live-file destination instead.
					const retention = item.retain?.();
					void entry.resolve().then(input => {
						if (this.isDisposed || entry !== this.entries.get(item.id)) return;
						const target = side === 'modified' ? input.goToFile ?? input.modified : input.original;
						return this.editorService.openEditor(target, { pinned: true, revealIfOpened: true, selection: range });
					})
						.catch(error => { if (!this.isDisposed) void this.dialogs.error(String(error)); })
						.finally(() => retention?.dispose());
				},
				wordWrap: options.previewOnly ? 'off' : getDiffWordWrap(configuration),
				...(options.viewMode ? { renderSideBySide: options.viewMode === 'sideBySide', useInlineViewWhenSpaceIsLimited: false } : isSessionsWindow ? {
					renderSideBySide: configuration.getValue<boolean>('diffEditor.renderSideBySide'),
					useInlineViewWhenSpaceIsLimited: configuration.getValue<boolean>('diffEditor.useInlineViewWhenSpaceIsLimited'),
					renderSideBySideInlineBreakpoint: configuration.getValue<number>('diffEditor.renderSideBySideInlineBreakpoint'),
				} : {}),
				layoutStyle: !isSessionsWindow && configuration.getValue<boolean>(WorkbenchConfiguration.modernUI) ? 'modern' : 'flat',
				...this.getEditorOptions(),
				workbenchUIElementFactory: {
					compactFileHeader: options.compactFileHeader,
					fileHeaderHeight: options.fileHeaderHeight,
					canReuseHeader: (item: IDocumentDiffItem) => {
						const entry = this.entries.get(item.id);
						return !!options.compactFileHeader && !!(entry?.statistics || entry?.input.fileList?.statistics);
					},
					createResourceLabel: (container: HTMLElement, item: IDocumentDiffItem) => {
						const input = this.entries.get(item.id)?.input;
						if (!input) throw new RangeError(`Unknown multi-diff item '${item.id}'`);
						const modifiedResource = input.modified.preferredResource ?? input.modified.resource;
						const resource = input.modified.preferredResource ?? input.goToFile?.resource ?? modifiedResource;
						const originalResource = input.original.preferredResource ?? input.original.resource;
						const { fileList } = input;
						const originalPath = fileList?.originalPath;
						const resources = new DisposableStore();
						const currentDomNode = h(container.ownerDocument, 'span');
						currentDomNode.className = 'ash-multi-diff-resource';
						container.append(currentDomNode);
						setComparisonFileLabel(resources.add(labels.create(currentDomNode)), resource, fileList?.path);
						// Snapshot identifiers can differ even when both sides represent the same path.
						const hasPreferredPaths = input.original.preferredResource && input.modified.preferredResource;
						const renamed = originalPath !== undefined ? originalPath !== fileList?.path
							: (!fileList || hasPreferredPaths) && originalResource.path !== modifiedResource.path;
						if (renamed) {
							const statusDomNode = h(container.ownerDocument, 'span');
							statusDomNode.className = 'ash-multi-diff-rename-status';
							statusDomNode.textContent = 'R';
							const originalDomNode = h(container.ownerDocument, 'span');
							originalDomNode.className = 'ash-multi-diff-resource original';
							container.append(statusDomNode, originalDomNode);
							setComparisonFileLabel(resources.add(labels.create(originalDomNode)), originalResource, originalPath, true);
						}
						return resources;
					},
					createItemActions: (container: HTMLElement, item: IDocumentDiffItem) => {
						const input = this.entries.get(item.id)?.input;
						if (!input) throw new RangeError(`Unknown multi-diff item '${item.id}'`);
						if (options.compactFileHeader && (options.createFileActions || options.previewOnly)) {
							const resources = new DisposableStore();
							const stats = h(container.ownerDocument, 'span');
							container.append(stats);
							resources.add(this.renderStatistics(stats, input));
							if (options.createFileActions) resources.add(options.createFileActions(container, input));
							return resources;
						}
						const actions = this.createFileActions(container, item, input);
						if (!options.createFileActions) return actions;
						const resources = new DisposableStore();
						resources.add(actions);
						resources.add(options.createFileActions(container, input));
						return resources;
					},
				},
			}));
			const renderDetails = (row: HTMLElement, input: MultiDiffEditorInputItem) => {
				const resources = new DisposableStore();
				if (options.showFileListStatistics) resources.add(this.renderStatistics(row, input));
				if (options.createFileListActions) resources.add(options.createFileListActions(row, input));
				return resources;
			};
			this.comparison = this._register(instantiationService.createInstance(MultiDiffEditorWithFileListWidget,
				comparisonContainer, this.editorDomNode, this.editor,
				options.showFileListStatistics || options.createFileListActions ? renderDetails : undefined));
			this.comparison.setItems(paneInput.items);
			this.createToolbar();
			this.updateEmptyState();
			this._register(this.sourceResolvers.onDidChange(() => { void this.refreshSource().catch(error => { if (!this.isDisposed) void this.dialogs.error(String(error)); }); }));
			void this.refreshSource().catch(error => { if (!this.isDisposed) void this.dialogs.error(String(error)); });
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	public layout(dimension: IDimension): void {
		this.dimension = dimension;
		const toolbarHeight = this.toolbar.value?.domNode.offsetHeight ?? (this.toolbar.value ? 40 : 0);
		this.comparison.layout({ width: dimension.width, height: Math.max(0, dimension.height - toolbarHeight) });
	}

	public setFileListState(enabled: boolean, viewMode: MultiDiffEditorFileListViewMode): void {
		this.comparison.setFileListState(enabled, viewMode);
	}

	public async resolveVisible(): Promise<void> {
		await this.editor?.resolveVisible();
		// Build the hidden candidate and compute its diff while lexical providers
		// initialize. Publishing still waits for the same fully ready text models.
		using syntax = CancellationTokenSource.fromAbortSignal(this.abortController.signal);
		await Promise.all([...this.models].flatMap(model => [
			model.original.tokenization.whenReady(syntax.token),
			model.modified.tokenization.whenReady(syntax.token),
		]));
	}

	public show(): void {
		// Once published, lazy comparisons belong to the pane's lifetime.
		this.openingAbortListener.clear();
		this.domNode.classList.remove('pending');
	}

	public setVisible(visible: boolean): void {
		const resumed = visible && this.hasBeenVisible && !this.visible;
		this.visible = visible;
		if (visible) this.hasBeenVisible = true;
		this.editor?.setVisible(visible);
		// A reviewed snapshot can stay unchanged while its live file is edited in
		// another tab. Reconcile through the source owner when returning to review.
		if (resumed && this.editor?.preview) {
			void this.refreshSource().catch(error => { if (!this.isDisposed) void this.dialogs.error(String(error)); });
		}
	}

	private renderStatistics(row: HTMLElement, input: MultiDiffEditorInputItem): IDisposable {
		const entry = this.entries.get(multiDiffEditorItemKey(input));
		const item = entry?.item;
		const lifetime = new DisposableStore();
		const render = (statistics?: DiffLineStatistics) => {
			if (lifetime.isDisposed) return;
			const listener = renderStatistics(row, input, item, statistics, this.editor?.preview);
			if (listener) lifetime.add(listener);
		};
		const { original, modified } = input;
		const provider = this.computationService;
		if (!entry || input.fileList?.statistics || input.binary || input.unavailableMessage || !original.readOnly || !modified.readOnly
			|| (!input.compressedTexts && (original.initialText === undefined || modified.initialText === undefined)) || !provider.computeLineStatistics) {
			render();
			return lifetime;
		}
		if (entry.statistics) {
			render(entry.statistics);
			return lifetime;
		}
		const before = original.initialText;
		const after = modified.initialText;
		// Projection starts full comparisons for expanded rows before this microtask.
		// Collapsed headers and the file list share counts independently of model eviction.
		queueMicrotask(() => {
			if (lifetime.isDisposed) return;
			if (!entry.pending) {
				if (entry.item.state !== 'unresolved') return render();
				const language = modified.languageId ?? this.instantiationService.getOptional(ILanguageService)?.guessLanguageIdByFilepathOrFirstLine(modified.resource) ?? 'plaintext';
				const options = getDiffComputationOptions(this.configuration, language);
				// Boundary rotation and character matching never change line counts.
				if (input.alignment && !input.compressedTexts && (!options.ignoreTrimWhitespace || input.alignment.trimCompatible)) {
					let additions = 0, deletions = 0;
					for (const [a, b, c, d] of input.alignment.spans) {
						additions += d - c;
						deletions += b - a;
					}
					entry.statistics = { additions: after ? additions : 0, deletions: before ? deletions : 0 };
					return render(entry.statistics);
				}
				const controller = new AbortController();
				// File list statistics must not retain expanded text or allocate editor models.
				const result = input.compressedTexts
					? resolveMultiDiffTexts(input, controller.signal).then(pair => provider.computeLineStatistics!(pair.original.initialText!, pair.modified.initialText!, options, controller.signal))
					: provider.computeLineStatistics!(before!, after!, options, controller.signal);
				entry.pending = { controller, result, users: 0 };
			}
			const request = entry.pending;
			request.users++;
			lifetime.add(toDisposable(() => {
				if (--request.users === 0 && entry.pending === request) {
					entry.pending = undefined;
					request.controller.abort();
				}
			}));
			void request.result.then(result => {
				if (entry.pending === request) {
					entry.pending = undefined;
					entry.statistics = result;
				}
				if (result) render(result);
			}, () => {
				if (entry.pending === request) entry.pending = undefined;
				if (!request.controller.signal.aborted) render();
			});
		});
		return lifetime;
	}

	private async loadItem(input: MultiDiffEditorInputItem, resources: DisposableStore, signal: AbortSignal): Promise<DiffModel | undefined> {
		using references = new DisposableStore();
		const acquisition = new AbortController();
		const acquisitionSignal = AbortSignal.any([signal, acquisition.signal]);
		const acquire = async (side: TextModelInput): Promise<TextModelReference> => {
			const reference = await this.modelService.acquire(side, acquisitionSignal, { waitForSyntax: false });
			if (this.isDisposed || acquisitionSignal.aborted || resources.isDisposed || references.isDisposed) {
				reference.dispose();
				throw new Error('Multi-diff editor input loading was cancelled');
			}
			return references.add(reference);
		};
		try {
			const [original, modified] = await Promise.all([acquire(input.original), acquire(input.modified)]);
			references.delete(original);
			resources.add(original);
			references.delete(modified);
			if (input.modified.readOnly === true) {
				resources.add(modified);
			} else {
				const copy = resources.add(new EditorWorkingCopy(modified, input.modified, this.workingCopyService, undefined));
				const id = multiDiffEditorItemKey(input);
				this.copies.set(id, copy);
				resources.add(toDisposable(() => {
					if (this.copies.get(id) === copy) {
						this.copies.delete(id);
						if (!this.isDisposed) this.copiesEmitter.fire();
					}
				}));
				this.copiesEmitter.fire();
			}
			const model = resources.add(new DiffModel({
				original: original.model,
				modified: modified.model,
				diffProvider: this.computationService,
				patch: input.original.readOnly && input.modified.readOnly ? input.patch : undefined,
				// A shared editor model may already have a newer version than the input.
				initialAlignment: input.alignment && input.original.readOnly && input.modified.readOnly
					&& original.model.getValue() === input.original.initialText && modified.model.getValue() === input.modified.initialText
					? input.alignment : undefined,
				diffOptions: getDiffComputationOptions(this.configuration, modified.model.getLanguageId()),
			}));
			resources.add(modified.model.onDidChangeLanguage(() => {
				model.updateOptions(getDiffComputationOptions(this.configuration, model.modified.getLanguageId()));
			}));
			this.models.add(model);
			resources.add(toDisposable(() => this.models.delete(model)));
			return model;
		} catch (error) {
			acquisition.abort();
			resources.dispose();
			if (error instanceof TextFileBinaryError) return undefined;
			throw error;
		}
	}

	public focus(): void {
		this.editor?.focus();
	}

	public getActiveWorkingCopy(): IWorkingCopy | undefined {
		const item = this.editor?.getActiveItem();
		return item ? this.copies.get(item.id) : undefined;
	}

	public async save(options?: ISaveOptions): Promise<void> {
		// Collapsing or virtualizing a file must not exclude it from an explicit Save.
		await Promise.all(this.model.items.filter(item => !item.binary && !item.unavailableMessage && !item.readOnly).map(item => item.resolve()));
		throwIfCancelled(this.abortController.signal, 'Multi-diff save was cancelled');
		for (const copy of this.workingCopies) {
			if (copy.isDirty) await copy.save(this.abortController.signal, options);
		}
	}

	public getActiveDiffItem(): MultiDiffEditorInputItem | undefined {
		const item = this.editor?.getActiveItem();
		return item ? this.entries.get(item.id)?.input : undefined;
	}

	public getFileListAccessibleContent(): string {
		return this.paneInput.items.map(item => item.unavailableMessage ? `${item.label}\n${item.unavailableMessage}` : item.label).join('\n');
	}

	private createFileActions(container: HTMLElement, item: IDocumentDiffItem, input: MultiDiffEditorInputItem): IDisposable {
		const actions: IAction[] = [];
		for (const action of input.actions ?? []) {
			actions.push(new PaneAction(action.id, action.label, action.tooltip, action.icon ? Icon.fromId(action.icon) : undefined, action.enabled !== false, () => this.commandService.executeCommand(action.command, ...action.arguments)));
		}
		const resources = new DisposableStore();
		const scoped = resources.add(this.contextKeyService.createScoped(container));
		ActiveEditorContext.bindTo(scoped).set(this.options.activeEditorId ?? MULTI_DIFF_EDITOR_ID);
		scoped.createKey<boolean>(MultiDiffEditorFileIsBinaryContext.key, input.binary === true);
		for (const [key, value] of Object.entries(input.contextKeys ?? {})) { scoped.createKey(key, value); }
		const resource = (input.goToFile ?? input.modified).resource;
		ActiveEditorReadonlyContext.bindTo(scoped).set(input.modified.readOnly === true);
		const resourceContext = new StaticResourceContextKey(scoped);
		const languageListener = resources.add(new MutableDisposable<IDisposable>());
		const updateLanguage = (): void => {
			resourceContext.set(resource, item.model?.modified.getLanguageId() ?? input.modified.languageId);
			languageListener.value = item.model?.modified.onDidChangeLanguage(() => resourceContext.set(resource, item.model!.modified.getLanguageId()));
		};
		resources.add(item.onDidChange(updateLanguage));
		updateLanguage();
		const toolbar = resources.add(this.instantiationService.createInstance(MenuWorkbenchToolBar, container, MenuId.MultiDiffEditorFileToolbar, {
			ariaLabel: localize('multiDiff.fileActions', '{0} actions', input.label),
			presentation: 'inherit-foreground',
			contextKeyService: scoped,
			menuOptions: { arg: input.goToFile ?? input.modified },
		}));
		toolbar.setTrailingActions(actions.map(action => bindActionContext(action, () => input)));
		return resources;
	}

	private getEditorOptions(): Pick<MultiDiffEditorOptions, 'lineHeight' | 'fontFamily' | 'fontSize' | 'fontLigatures' | 'showLineNumbers' | 'showInlineChanges' | 'loopChanges' | 'wordWrapColumn'> {
		return {
			lineHeight: this.options.lineHeight ?? this.configuration.getValue(CodeEditorConfiguration.lineHeight),
			wordWrapColumn: this.options.wordWrapColumn ?? this.configuration.getValue(CodeEditorConfiguration.wordWrapColumn),
			fontFamily: this.options.fontFamily ?? (this.configuration.getValue<string>(CodeEditorConfiguration.fontFamily) || undefined),
			fontSize: this.options.fontSize ?? this.configuration.getValue(CodeEditorConfiguration.fontSize),
			fontLigatures: this.options.fontLigatures ?? this.configuration.getValue(CodeEditorConfiguration.fontLigatures),
			showLineNumbers: this.options.showLineNumbers ?? this.configuration.getValue(CodeEditorConfiguration.diffShowLineNumbers),
			showInlineChanges: this.options.showInlineChanges ?? this.configuration.getValue(CodeEditorConfiguration.diffShowInlineChanges),
			loopChanges: this.options.loopChanges ?? this.configuration.getValue(CodeEditorConfiguration.diffLoopChanges),
		};
	}

	private updateEmptyState(): void {
		const empty = this.model.items.length === 0;
		if (this.editor) {
			this.editor.domNode.hidden = empty;
			this.editor.domNode.setAttribute('aria-label', localize('multiDiff.ariaLabel', '{0}, {1} files', this.label, this.model.items.length));
		}
		if (empty) this.editorDomNode.prepend(this.emptyDomNode);
		else this.emptyDomNode.remove();
	}

	private createToolbar(): void {
		const editor = this.editor;
		const source = this.paneInput.source;
		if (!editor || !source || source.kind === 'snapshot' && !source.actions?.length) return;
		this.toolbar.value = this.instantiationService.createInstance(MultiDiffEditorToolbar, {
			container: this.domNode,
			input: this.paneInput,
			editor,
		});
		this.domNode.prepend(this.toolbar.value.domNode);
	}

	private createItems(input: MultiDiffEditorInput, resources: DisposableStore): IDocumentDiffItem[] {
		const abort = new AbortController();
		const cancel = (): void => abort.abort();
		resources.add(addDisposableListener(this.abortController.signal, 'abort', cancel, { once: true }));
		if (this.abortController.signal.aborted) cancel();
		resources.add(toDisposable(() => abort.abort()));
		const previous = this.entries;
		this.entries = new Map();
		return input.items.map(item => {
			const id = multiDiffEditorItemKey(item);
			const loaded = resources.add(new MutableDisposable<DisposableStore>());
			let pending: Promise<MultiDiffEditorInputItem> | undefined;
			const resolve = () => pending ??= this.options.resolveItem?.(item, abort.signal) ?? resolveMultiDiffTexts(item, abort.signal);
			const comparison = resources.add(new DocumentDiffItem({
				id, label: item.label, binary: item.binary, unavailableMessage: item.unavailableMessage,
				originalUri: item.original.resource, modifiedUri: item.modified.resource,
				originalLabel: item.original.label, modifiedLabel: item.modified.label,
				readOnly: item.modified.readOnly,
				loadPreview: item.original.readOnly && item.modified.readOnly && !this.options.attachEditor ? async () => {
					const languages = { original: this.snapshotLanguage(item.original), modified: this.snapshotLanguage(item.modified) };
					let highlight: ReviewHighlighter | undefined;
					if (languages.original !== 'plaintext' || languages.modified !== 'plaintext') {
						const service = this.instantiationService.getOptional(ICodeHighlightingService);
						if (!service) return undefined;
						highlight = (side, text, signal) => service.highlight(languages[side], text, signal);
					}
					const options = {
						...getDiffComputationOptions(this.configuration, languages.modified),
						languageId: languages.original === languages.modified ? languages.modified : undefined,
					};
					if (item.patch && item.original.initialText === undefined && item.modified.initialText === undefined) {
						const snapshot = ReviewSnapshot.fromPatch(item.patch, options, highlight);
						if (snapshot) return snapshot;
					}
					const { original, modified, patch, alignment } = await resolve();
					if (original.initialText === undefined || modified.initialText === undefined) return undefined;
					// Larger code files still need their editor's incremental language provider.
					if (highlight && Math.max(original.initialText.length, modified.initialText.length) > maximumChatHighlightLength) return undefined;
					return ReviewSnapshot.create(original.initialText, modified.initialText, patch, this.computationService, options, abort.signal, highlight, alignment);
				} : undefined,
			}, item.binary || item.unavailableMessage ? undefined : () => {
				const lifetime = new DisposableStore();
				loaded.value = lifetime;
				return resolve().then(input => this.loadItem(input, lifetime, abort.signal));
			}, item.modified.readOnly === true ? {
				onDidChange: comparison => this.updateComparisonCache(comparison),
				release: () => { pending = undefined; loaded.clear(); },
			} : undefined));
			const old = previous.get(id);
			// A worktree refresh replaces input objects even for unchanged files.
			const statistics = old?.statistics && old.input.modified.languageId === item.modified.languageId
				&& old.input.modified.resource.path === item.modified.resource.path
				&& old.input.compressedTexts?.data === item.compressedTexts?.data
				&& old.input.compressedTexts?.originalBytes === item.compressedTexts?.originalBytes
				&& old.input.original.initialText === item.original.initialText && old.input.modified.initialText === item.modified.initialText
				? old.statistics : undefined;
			this.entries.set(id, { input: item, item: comparison, resolve, statistics });
			resources.add(toDisposable(() => this.idleComparisons.delete(comparison)));
			return comparison;
		});
	}

	private snapshotLanguage(side: IResourceEditorInput): string {
		return side.languageId ?? this.instantiationService.getOptional(ILanguageService)?.guessLanguageIdByFilepathOrFirstLine(side.preferredResource ?? side.resource) ?? 'plaintext';
	}

	private updateComparisonCache(item: DocumentDiffItem): void {
		if (this.isDisposed) return;
		this.idleComparisons.delete(item);
		const comparison = item.model ?? item.snapshot;
		if (!item.isInUse && comparison) {
			// UTF-16 source size is a cheap budget estimate; the item cap also bounds
			// model, token and diff overhead for many small historical comparisons.
			this.idleComparisons.set(item, 2 * (comparison.original.getValueLength() + comparison.modified.getValueLength()));
		}
		// Keep one recently hidden full editor for a scroll reversal. Lightweight
		// previews can fill the remaining slots without keeping language services alive.
		let bytes = 0;
		let models = 0;
		for (const [candidate, size] of this.idleComparisons) {
			bytes += size;
			if (candidate.model) models++;
		}
		for (const [candidate, size] of this.idleComparisons) {
			if (this.idleComparisons.size <= 5 && bytes <= 16 * 1024 * 1024 && (models <= 1 || !candidate.model)) continue;
			const model = !!candidate.model;
			if (!candidate.release()) continue;
			this.idleComparisons.delete(candidate);
			if (model) models--;
			bytes -= size;
		}
	}

	private async refreshSource(): Promise<void> {
		if (this.paneInput.source?.kind !== 'external') return;
		const generation = ++this.refreshGeneration;
		try {
			const resolved = await this.sourceResolvers.resolve(this.paneInput.resource);
			if (!resolved) return;
			const next = createMultiDiffEditorInput(resolved.resource, resolved.resources, resolved.label, resolved.source);
			if (this.isDisposed || this.abortController.signal.aborted || generation !== this.refreshGeneration) return;
			this.updateInput(next);
		} catch (error) {
			if (generation !== this.refreshGeneration || this.isDisposed) return;
			throw error;
		}
	}

	public get resource(): URI { return this.paneInput.resource; }

	public saveViewState(): unknown {
		return this.pendingViewState ?? this.editor?.saveViewState();
	}

	public restoreViewState(state: unknown): void {
		this.editor?.restoreViewState(state);
		// A resolver can register after workspace restoration. Keep the unfiltered
		// file ids until the source has actually populated the view model.
		if (!this.model.items.length && this.paneInput.source?.kind === 'external') this.pendingViewState = state;
	}

	public updateInput(next: MultiDiffEditorInput): void {
		// An unchanged snapshot must retain the models used by an in-flight toolbar action.
		if (structuralEquals(serializeMultiDiffInput(this.paneInput, editorFactoryRegistry), serializeMultiDiffInput(next, editorFactoryRegistry))) return;
		const state = this.pendingViewState ?? (this.model.items.length ? this.editor?.saveViewState() : undefined);
		const resources = new DisposableStore();
		const items = this.createItems(next, resources);
		this.paneInput = next;
		this.model.setItems(items);
		this.itemResources.value = resources;
		if (state && items.length) {
			this.editor?.restoreViewState(state);
			this.pendingViewState = undefined;
		}
		this.updateEmptyState();
		this.createToolbar();
		this.comparison.setItems(next.items);
		this.layout(this.dimension);
	}

}

function setComparisonFileLabel(label: IResourceLabel, resource: URI, path: string | undefined, strikethrough = false): void {
	if (path === undefined) {
		label.setFile(resource, { strikethrough });
		return;
	}

	const directory = posix.dirname(path);
	label.setResource({ resource, name: posix.basename(path), description: directory === '.' ? undefined : directory }, {
		title: path,
		strikethrough,
	});
}

class PaneAction implements IAction {
	constructor(readonly id: string, readonly label: string, readonly tooltip: string, readonly icon: IAction['icon'], readonly enabled: boolean, private readonly execute: (input: MultiDiffEditorInputItem) => unknown, readonly checked?: boolean) { }

	public run(context?: unknown): unknown {
		return this.execute(context as MultiDiffEditorInputItem);
	}
}
