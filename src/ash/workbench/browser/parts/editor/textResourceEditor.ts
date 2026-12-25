import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { Schemas } from '../../../../base/common/network.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { TextResourceEditorInput } from '../../../common/editor/textResourceEditorInput.js';
import type { IBulkEditOptions } from '../../../../editor/browser/services/bulkEditService.js';
import type { IModelContentChangedEvent } from '../../../../editor/common/textModelEvents.js';
import { addDisposableListener, stopEvent, h } from '../../../../base/browser/dom.js';
import { type IDimension } from '../../../../base/browser/dom.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { assertDefined } from '../../../../base/common/types.js';
import * as strings from '../../../../base/common/strings.js';
import type { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService, type IConfigurationOverrides } from '../../../../platform/configuration/common/configuration.js';
import { EditorPaneSelectionChangeReason, type IEditorPaneWithSelection, type IResourceEditorInput, type ISaveOptions, type EditorPaneStatus } from '../../../common/editor.js';
import { TextEditorSelectionSource } from '../../../../platform/editor/common/editor.js';
import { type ITextResourceStore } from '../../../services/textmodelResolver/common/textResourceStore.js';
import { CodeEditorWidget, type CodeEditorWidgetOptions } from '../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { type ICodeEditorViewState, type IEditorDecorationsCollection } from '../../../../editor/common/editorCommon.js';
import { ITextModelResourceService, type TextModelInput, type TextModelReference } from '../../../services/textmodelResolver/common/textModelResourceService.js';
import { type EditorTextDirection } from '../../../../editor/browser/view.js';
import { EditorLineWrapping, type ConfigurationChangedEvent, type EditorLayoutInfo, type IEditorOptions } from '../../../../editor/common/config/editorOptions.js';
import { EditorMinimapConfiguration } from '../../../../editor/common/config/editorConfigurationSchema.js';
import { type IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { TEXT_FILE_WORKING_COPY_TYPE_ID, type IWorkingCopy } from '../../../services/workingCopy/common/workingCopy.js';
import { type Range } from '../../../../editor/common/core/range.js';
import { type LocationLink, type WorkspaceEdit } from '../../../../editor/common/languages.js';
import { type ILanguageDiagnosticsService } from '../../../services/language/common/languageDiagnosticsService.js';
import type { Selection } from '../../../../editor/common/core/selection.js';
import { TextModel } from '../../../../editor/common/model/textModel.js';
import type { IModelDeltaDecoration } from '../../../../editor/common/model.js';
import type { IEditorMouseEvent, IViewZoneChangeAccessor } from '../../../../editor/browser/editorBrowser.js';
import type { ICursorSelectionChangedEvent } from '../../../../editor/common/cursorEvents.js';

import type { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { AbstractTextCodeEditor, type ITextCodeEditorControl } from './textCodeEditor.js';
import { toEditorPaneSelectionChangeReason } from './textEditor.js';

const lineNumbersConfiguration = 'editor.lineNumbers';
const wordWrapConfiguration = 'editor.wordWrap';
const tabCompletionConfiguration = 'editor.tabCompletion';
const renderWhitespaceConfiguration = 'editor.renderWhitespace';
const renderControlCharactersConfiguration = 'editor.renderControlCharacters';

export { CODE_EDITOR_ID } from '../../../common/editor/codeEditorId.js';
import { CODE_EDITOR_ID } from '../../../common/editor/codeEditorId.js';

export interface EditorPanePart extends IDisposable, ITextCodeEditorControl {
	readonly onMouseUp?: Event<IEditorMouseEvent>;
	readonly onDidChangeModelContent: Event<IModelContentChangedEvent>;
	readonly onDidScrollChange: Event<{ readonly scrollTopChanged: boolean; readonly scrollLeftChanged: boolean; }>;
	readonly onDidChangeConfiguration: Event<ConfigurationChangedEvent>;
	readonly onDidLayoutChange: Event<EditorLayoutInfo>;
	readonly onDidChangeCursorSelection: Event<ICursorSelectionChangedEvent>;
	getSelections(): Selection[] | null;
	setSelection(selection: Range, source?: string): void;
	layout(dimension: IDimension): void;
	focus(): void;
	getValue(): string;
	getModel(): TextModel | null;
	createDecorationsCollection(decorations?: IModelDeltaDecoration[]): IEditorDecorationsCollection;
	getScrollTop(): number;
	getScrollLeft(): number;
	getVisibleRanges(): Range[];
	getTopForLineNumber(lineNumber: number): number;
	getBottomForLineNumber(lineNumber: number): number;
	getLayoutInfo(): EditorLayoutInfo;
	setScrollTop(scrollTop: number): void;
	setScrollLeft(scrollLeft: number): void;
	changeViewZones(callback: (accessor: IViewZoneChangeAccessor) => void): void;
	executeEdits(source: string, edits: { range: Range; text: string; }[]): boolean;
	updateOptions(options: Readonly<IEditorOptions>): void;
	revealRange?(range: Range): void;
	saveViewState?(): ICodeEditorViewState | null;
	restoreViewState?(state: ICodeEditorViewState): void;
	announceAccessibilityStatus?(message: string): void;
}

export interface EditorPanePartOptions extends CodeEditorWidgetOptions {
	readonly languageDiagnosticsService?: ILanguageDiagnosticsService;
	readonly accessibilityService?: IAccessibilityService;
}

export interface EditorPaneOptions {
	readonly editorId?: string;
	readonly workingCopyService?: IWorkingCopyService;
	readonly createPart?: (options: EditorPanePartOptions) => EditorPanePart;
	readonly languageDiagnosticsService?: ILanguageDiagnosticsService;
	readonly accessibilityService?: IAccessibilityService;
	readonly lineWrapping?: EditorLineWrapping;
	readonly wrappingIndent?: CodeEditorWidgetOptions['wrappingIndent'];
	readonly fontFamily?: string;
	readonly fontSize?: number;
	readonly lineHeight?: number;
	readonly fontLigatures?: boolean;
	readonly experimentalGpuAcceleration?: CodeEditorWidgetOptions['experimentalGpuAcceleration'];
	readonly minimap?: CodeEditorWidgetOptions['minimap'];
	readonly renderLineHighlight?: CodeEditorWidgetOptions['renderLineHighlight'];
	readonly renderLineHighlightOnlyWhenFocus?: CodeEditorWidgetOptions['renderLineHighlightOnlyWhenFocus'];
	readonly cursorStyle?: CodeEditorWidgetOptions['cursorStyle'];
	readonly cursorBlinking?: CodeEditorWidgetOptions['cursorBlinking'];
	readonly cursorSmoothCaretAnimation?: CodeEditorWidgetOptions['cursorSmoothCaretAnimation'];
	readonly cursorWidth?: CodeEditorWidgetOptions['cursorWidth'];
	readonly cursorHeight?: CodeEditorWidgetOptions['cursorHeight'];
	readonly lineNumbers?: CodeEditorWidgetOptions['lineNumbers'];
	readonly guides?: CodeEditorWidgetOptions['guides'];
	readonly bracketPairColorization?: CodeEditorWidgetOptions['bracketPairColorization'];
	readonly matchBrackets?: CodeEditorWidgetOptions['matchBrackets'];
	readonly stickyScroll?: CodeEditorWidgetOptions['stickyScroll'];
	readonly suggestions?: CodeEditorWidgetOptions['suggestions'];
	readonly inlineCompletions?: CodeEditorWidgetOptions['inlineCompletions'];
	readonly parameterHints?: boolean;
	readonly inlayHints?: CodeEditorWidgetOptions['inlayHints'];
	readonly codeLens?: boolean;
	readonly colorDecorators?: CodeEditorWidgetOptions['colorDecorators'];
	readonly colorDecoratorsActivatedOn?: CodeEditorWidgetOptions['colorDecoratorsActivatedOn'];
	readonly colorDecoratorsLimit?: CodeEditorWidgetOptions['colorDecoratorsLimit'];
	readonly defaultColorDecorators?: CodeEditorWidgetOptions['defaultColorDecorators'];
	readonly formatOnSave?: boolean;
	readonly find?: CodeEditorWidgetOptions['find'];
	readonly indentation?: CodeEditorWidgetOptions['indentation'];
	/** Browser paragraph direction forwarded to every created editor part. */
	readonly textDirection?: EditorTextDirection;
	readonly onExecuteEditorCommand?: CodeEditorWidgetOptions['onExecuteEditorCommand'];
	readonly onOpenLocation?: (location: LocationLink) => void | Promise<void>;
	readonly onApplyWorkspaceEdit?: (edit: WorkspaceEdit, options?: IBulkEditOptions) => void | boolean | Promise<void | boolean>;
	readonly placeholder?: string;
	readonly showUnicodeHighlights?: boolean;
	readonly onSave?: () => Promise<void | boolean>;
	/** Uses the current working copy because the pane can be reused for another resource. */
	readonly onSaveError?: (error: unknown, resource: URI | undefined) => void | boolean | Promise<void | boolean>;
}

/** Workbench pane that composes the text model, input, view, and language services. */
export class TextResourceEditor extends AbstractTextCodeEditor<EditorPanePart> implements IEditorPaneWithSelection {
	readonly id: string;
	readonly viewStateTypeId = 'stanza.code.textView';
	private readonly selectionChangeEmitter = this._register(new Emitter<EditorPaneSelectionChangeReason>());
	readonly onDidChangeSelection = this.selectionChangeEmitter.event;
	private readonly providedModel = this._register(new MutableDisposable<TextResourceEditorInput>());
	private readonly loadingProvidedInput = this._register(new MutableDisposable<TextResourceEditorInput>());
	private readonly workingCopySlot = this._register(new MutableDisposable<IWorkingCopy>());
	private readonly part = this._register(new MutableDisposable<EditorPanePart>());
	private readonly statusListener = this._register(new MutableDisposable<IDisposable>());
	private readonly createPart: (options: EditorPanePartOptions) => EditorPanePart;
	private container: HTMLDivElement | undefined;
	private saving = false;
	private beforeSaveHooks: Array<() => void | Promise<void>> = [];

	public override getControl(): EditorPanePart | undefined {
		return this.part.value;
	}

	getSelection(): Range | undefined {
		return this.part.value?.getSelections()?.[0];
	}

	restoreSelection(selection: Range, source: TextEditorSelectionSource): void {
		const part = this.part.value;
		if (!part) return;
		part.setSelection(selection, source);
		part.revealRange?.(selection);
	}

	get workingCopy(): IWorkingCopy | undefined {
		return this.workingCopySlot.value;
	}

	constructor(
		private readonly resourceStore: ITextResourceStore,
		private readonly options: EditorPaneOptions,
		@ITextModelResourceService private readonly modelService: ITextModelResourceService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ITextModelService private readonly textModelService: ITextModelService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super(options.editorId ?? CODE_EDITOR_ID, themeService, storageService);
		this.id = options.editorId ?? CODE_EDITOR_ID;
		if (!resourceStore || typeof resourceStore.resolve !== 'function' || typeof resourceStore.save !== 'function' || typeof resourceStore.onDidChange !== 'function') {
			this.dispose();
			throw new TypeError('Code editor pane requires a text resource store');
		}
		this.createPart = options.createPart ?? (partOptions => this.instantiationService.createInstance(CodeEditorWidget, partOptions));
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			const part = this.part.value;
			if (!part) return;
			const model = part.getModel();
			const fontOverrides = model ? { resource: model.uri, overrideIdentifier: model.getLanguageId() } : {};

			const update: {
				fontFamily?: IEditorOptions['fontFamily'];
				fontSize?: IEditorOptions['fontSize'];
				lineHeight?: IEditorOptions['lineHeight'];
				fontLigatures?: IEditorOptions['fontLigatures'];
				lineNumbers?: IEditorOptions['lineNumbers'];
				wordWrap?: IEditorOptions['wordWrap'];
				wordWrapColumn?: IEditorOptions['wordWrapColumn'];
				tabCompletion?: IEditorOptions['tabCompletion'];
				minimap?: IEditorOptions['minimap'];
				renderWhitespace?: IEditorOptions['renderWhitespace'];
				renderControlCharacters?: IEditorOptions['renderControlCharacters'];
				selectionClipboard?: IEditorOptions['selectionClipboard'];
				find?: IEditorOptions['find'];
				formatOnType?: boolean;
				colorDecorators?: boolean;
				colorDecoratorsLimit?: number;
				folding?: boolean;
				foldingMaximumRegions?: number;
				foldingStrategy?: IEditorOptions['foldingStrategy'];
			} = {};
			if (event.affectsConfiguration('editor.colorDecorators', fontOverrides)) update.colorDecorators = this.configurationService.getValue('editor.colorDecorators', fontOverrides);
			if (event.affectsConfiguration('editor.colorDecoratorsLimit', fontOverrides)) update.colorDecoratorsLimit = this.configurationService.getValue('editor.colorDecoratorsLimit', fontOverrides);
			if (event.affectsConfiguration('editor.folding', fontOverrides)) update.folding = this.configurationService.getValue('editor.folding', fontOverrides);
			if (event.affectsConfiguration('editor.foldingMaximumRegions', fontOverrides)) update.foldingMaximumRegions = this.configurationService.getValue('editor.foldingMaximumRegions', fontOverrides);
			if (event.affectsConfiguration('editor.foldingStrategy', fontOverrides)) update.foldingStrategy = this.configurationService.getValue('editor.foldingStrategy', fontOverrides);
			if (event.affectsConfiguration('editor.formatOnType', fontOverrides)) {
				update.formatOnType = this.configurationService.getValue<boolean>('editor.formatOnType', fontOverrides);
			}
			if (this.options.fontFamily === undefined && event.affectsConfiguration('editor.fontFamily', fontOverrides)) {
				update.fontFamily = this.configurationService.getValue<string>('editor.fontFamily', fontOverrides) || undefined;
			}
			if (this.options.fontSize === undefined && event.affectsConfiguration('editor.fontSize', fontOverrides)) {
				update.fontSize = this.configurationService.getValue('editor.fontSize', fontOverrides);
			}
			if (this.options.lineHeight === undefined && event.affectsConfiguration('editor.lineHeight')) {
				update.lineHeight = this.configurationService.getValue('editor.lineHeight');
			}
			if (this.options.fontLigatures === undefined && event.affectsConfiguration('editor.fontLigatures')) {
				update.fontLigatures = this.configurationService.getValue('editor.fontLigatures');
			}
			if (this.options.lineNumbers === undefined && event.affectsConfiguration(lineNumbersConfiguration)) {
				update.lineNumbers = this.configurationService.getValue<boolean>(lineNumbersConfiguration) ? 'on' : 'off';
			}
			if (this.options.lineWrapping === undefined && event.affectsConfiguration(wordWrapConfiguration, fontOverrides)) {
				update.wordWrap = this.configurationService.getValue(wordWrapConfiguration, fontOverrides);
			}
			if (event.affectsConfiguration('editor.wordWrapColumn', fontOverrides)) {
				update.wordWrapColumn = this.configurationService.getValue('editor.wordWrapColumn', fontOverrides);
			}
			if (event.affectsConfiguration(tabCompletionConfiguration, fontOverrides)) {
				update.tabCompletion = this.configurationService.getValue(tabCompletionConfiguration, fontOverrides);
			}
			if (this.options.minimap === undefined && Object.values(EditorMinimapConfiguration).some(key => event.affectsConfiguration(key, fontOverrides))) {
				update.minimap = this.readMinimapOptions(fontOverrides);
			}
			if (event.affectsConfiguration(renderWhitespaceConfiguration)) {
				update.renderWhitespace = this.configurationService.getValue(renderWhitespaceConfiguration);
			}
			if (event.affectsConfiguration(renderControlCharactersConfiguration)) {
				update.renderControlCharacters = this.configurationService.getValue(renderControlCharactersConfiguration);
			}
			if (event.affectsConfiguration('editor.find')) {
				update.find = this.readFindOptions();
			}
			if (event.affectsConfiguration('editor.selectionClipboard')) {
				update.selectionClipboard = this.configurationService.getValue<boolean>('editor.selectionClipboard');
			}
			if (Object.keys(update).length > 0) part.updateOptions(update);
		}));
	}

	private readFindOptions(): IEditorOptions['find'] {
		return {
			seedSearchStringFromSelection: this.configurationService.getValue<boolean>('editor.find.seedSearchStringFromSelection') === false ? 'never' : 'always',
			autoFindInSelection: this.configurationService.getValue<boolean>('editor.find.autoFindInSelection') ? 'always' : 'never',
			globalFindClipboard: this.configurationService.getValue<boolean>('editor.find.globalFindClipboard'),
			loop: this.configurationService.getValue<boolean>('editor.find.loop'),
			...this.options.find,
		};
	}

	private readMinimapOptions(overrides: IConfigurationOverrides): IEditorOptions['minimap'] {
		return {
			enabled: this.configurationService.getValue(EditorMinimapConfiguration.enabled, overrides),
			renderCharacters: this.configurationService.getValue(EditorMinimapConfiguration.renderCharacters, overrides),
			size: this.configurationService.getValue(EditorMinimapConfiguration.size, overrides),
			showSlider: this.configurationService.getValue(EditorMinimapConfiguration.showSlider, overrides),
			side: this.configurationService.getValue(EditorMinimapConfiguration.side, overrides),
			maxColumn: this.configurationService.getValue(EditorMinimapConfiguration.maxColumn, overrides),
			scale: this.configurationService.getValue(EditorMinimapConfiguration.scale, overrides),
			autohide: this.configurationService.getValue(EditorMinimapConfiguration.autohide, overrides),
			showRegionSectionHeaders: this.configurationService.getValue(EditorMinimapConfiguration.showRegionSectionHeaders, overrides),
			showMarkSectionHeaders: this.configurationService.getValue(EditorMinimapConfiguration.showMarkSectionHeaders, overrides),
			markSectionHeaderRegex: this.configurationService.getValue(EditorMinimapConfiguration.markSectionHeaderRegex, overrides),
			sectionHeaderFontSize: this.configurationService.getValue(EditorMinimapConfiguration.sectionHeaderFontSize, overrides),
			sectionHeaderLetterSpacing: this.configurationService.getValue(EditorMinimapConfiguration.sectionHeaderLetterSpacing, overrides),
		};
	}

	public override create(parent: HTMLElement): void {
		if (this.container) throw new ReferenceError('EditorPane has already been created');
		const container = h(parent.ownerDocument, 'div');
		container.className = 'stanza-editor-pane';
		parent.append(container);
		super.create(container);
		this.container = container;
		this._register(addDisposableListener<KeyboardEvent>(container, 'keydown', event => this.handleSaveKeydown(event)));
		this._register(toDisposable(() => {
			container.remove();
			this.container = undefined;
		}));
	}

	public override async setInput(input: IResourceEditorInput & TextModelInput & {
		/** Supplies the editable view while the resolved file model retains its working copy. */
		readonly resolveEditorModel?: (model: TextModel) => TextModel;
	}, signal: AbortSignal): Promise<void> {
		const container = this.requireContainer();
		throwIfCancelled(signal, 'Code editor input loading was cancelled');
		const isProvidedResource = input.resource.scheme !== Schemas.file && this.textModelService.canHandleResource(input.resource);
		// Requests can be shared by groups. Each pane owns its resolved input so closing
		// one view releases only that view's reference, including an unfinished load.
		const providedInput = isProvidedResource ? this.instantiationService.createInstance(TextResourceEditorInput, input.resource, input.label) : undefined;
		this.loadingProvidedInput.value = providedInput;
		using cancellationListener = providedInput ? addDisposableListener(signal, 'abort', () => providedInput.dispose(), { once: true }) : undefined;
		let modelReference: TextModelReference | undefined;
		let resolvedModel: TextModel;
		let part: EditorPanePart | undefined;
		let workingCopy: EditorWorkingCopy | undefined;
		const beforeSaveHooks: Array<() => void | Promise<void>> = [];
		try {
			// The live editor subscribes to token changes. Publish text while its
			// viewport is being parsed, including when the grammar is still loading.
			modelReference = isProvidedResource ? undefined : await this.modelService.acquire(input, signal, { waitForSyntax: false });
			const model = providedInput ? (await providedInput.resolve()).textEditorModel : modelReference!.model;
			throwIfCancelled(signal, 'Code editor input loading was cancelled');
			if (!(model instanceof TextModel)) throw new TypeError('Text resource editor requires a TextModel');
			resolvedModel = input.resolveEditorModel?.(model) ?? model;
			const fontOverrides = { resource: model.uri, overrideIdentifier: model.getLanguageId() };
			part = this.createPart({
				container,
				model: resolvedModel,
				ariaLabel: input.label,
				readOnly: isProvidedResource || input.readOnly,
				languageDiagnosticsService: this.options.languageDiagnosticsService,
				accessibilityService: this.options.accessibilityService,
				lineWrapping: this.options.lineWrapping,
				wordWrap: this.options.lineWrapping ?? this.configurationService.getValue(wordWrapConfiguration, fontOverrides),
				wordWrapColumn: this.configurationService.getValue('editor.wordWrapColumn', fontOverrides),
				tabCompletion: this.configurationService.getValue(tabCompletionConfiguration, fontOverrides),
				formatOnType: this.configurationService.getValue<boolean>('editor.formatOnType', fontOverrides),
				wrappingIndent: this.options.wrappingIndent,
				fontFamily: this.options.fontFamily ?? (this.configurationService.getValue<string>('editor.fontFamily', fontOverrides) || undefined),
				fontSize: this.options.fontSize ?? this.configurationService.getValue<number>('editor.fontSize', fontOverrides),
				lineHeight: this.options.lineHeight ?? this.configurationService.getValue<number>('editor.lineHeight'),
				fontLigatures: this.options.fontLigatures ?? this.configurationService.getValue<boolean>('editor.fontLigatures'),
				experimentalGpuAcceleration: this.options.experimentalGpuAcceleration,
				minimap: this.options.minimap ?? this.readMinimapOptions(fontOverrides),
				renderWhitespace: this.configurationService.getValue(renderWhitespaceConfiguration),
				renderControlCharacters: this.configurationService.getValue(renderControlCharactersConfiguration),
				renderLineHighlight: this.options.renderLineHighlight,
				renderLineHighlightOnlyWhenFocus: this.options.renderLineHighlightOnlyWhenFocus,
				cursorStyle: this.options.cursorStyle,
				cursorBlinking: this.options.cursorBlinking,
				cursorSmoothCaretAnimation: this.options.cursorSmoothCaretAnimation,
				cursorWidth: this.options.cursorWidth,
				cursorHeight: this.options.cursorHeight,
				lineNumbers: this.options.lineNumbers ?? (this.configurationService.getValue<boolean>(lineNumbersConfiguration) ? 'on' : 'off'),
				guides: this.options.guides,
				bracketPairColorization: this.options.bracketPairColorization,
				matchBrackets: this.options.matchBrackets,
				stickyScroll: this.options.stickyScroll,
				suggestions: this.options.suggestions,
				inlineCompletions: this.options.inlineCompletions,
				parameterHints: this.options.parameterHints === undefined ? undefined : { enabled: this.options.parameterHints },
				inlayHints: this.options.inlayHints,
				codeLens: this.options.codeLens,
				colorDecorators: this.options.colorDecorators,
				colorDecoratorsActivatedOn: this.options.colorDecoratorsActivatedOn,
				colorDecoratorsLimit: this.configurationService.getValue('editor.colorDecoratorsLimit', fontOverrides),
				folding: this.configurationService.getValue('editor.folding', fontOverrides),
				foldingMaximumRegions: this.configurationService.getValue('editor.foldingMaximumRegions', fontOverrides),
				foldingStrategy: this.configurationService.getValue('editor.foldingStrategy', fontOverrides),
				defaultColorDecorators: this.options.defaultColorDecorators,
				formatOnSave: this.options.formatOnSave,
				find: this.readFindOptions(),
				selectionClipboard: this.configurationService.getValue<boolean>('editor.selectionClipboard'),
				indentation: this.options.indentation,
				textDirection: this.options.textDirection,
				onExecuteEditorCommand: this.options.onExecuteEditorCommand,
				onOpenLocation: this.options.onOpenLocation,
				onApplyWorkspaceEdit: this.options.onApplyWorkspaceEdit,
				placeholder: this.options.placeholder,
				showUnicodeHighlights: this.options.showUnicodeHighlights,
				registerBeforeSave: isProvidedResource ? undefined : hook => {
					beforeSaveHooks.push(hook);
					return toDisposable(() => {
						const index = beforeSaveHooks.indexOf(hook);
						if (index >= 0) beforeSaveHooks.splice(index, 1);
					});
				},
			});
			if (modelReference) workingCopy = new EditorWorkingCopy(
				modelReference,
				input,
				this.options.workingCopyService,
				input.resource.scheme === 'untitled' ? this.options.onSave : undefined,
			);
			throwIfCancelled(signal, 'Code editor input loading was cancelled');
		} catch (error) {
			part?.dispose();
			workingCopy?.dispose();
			if (!workingCopy) modelReference?.dispose();
			if (this.loadingProvidedInput.value === providedInput) this.loadingProvidedInput.clear();
			providedInput?.dispose();
			throw error;
		}
		const shouldRestoreFocus = container.contains(container.ownerDocument.activeElement);
		this.statusListener.clear();
		this.part.value = part;
		this.beforeSaveHooks = beforeSaveHooks;
		this.workingCopySlot.value = workingCopy;
		this.providedModel.value = this.loadingProvidedInput.clearAndLeak();
		this.languageId = resolvedModel.getLanguageId();
		const statusListeners = new DisposableStore();
		statusListeners.add(part.onDidScrollChange(() => this.scrollChangeEmitter.fire()));
		// Declarative language registration can finish after a file has opened.
		statusListeners.add(resolvedModel.onDidChangeLanguage(() => {
			this.languageId = resolvedModel.getLanguageId();
			const fontOverrides = { resource: resolvedModel.uri, overrideIdentifier: this.languageId };
			part.updateOptions({
				minimap: this.options.minimap ?? this.readMinimapOptions(fontOverrides),
				colorDecoratorsLimit: this.configurationService.getValue('editor.colorDecoratorsLimit', fontOverrides),
				foldingMaximumRegions: this.configurationService.getValue('editor.foldingMaximumRegions', fontOverrides),
				fontFamily: this.options.fontFamily ?? (this.configurationService.getValue<string>('editor.fontFamily', fontOverrides) || undefined),
				fontSize: this.options.fontSize ?? this.configurationService.getValue<number>('editor.fontSize', fontOverrides),
				wordWrap: this.options.lineWrapping ?? this.configurationService.getValue(wordWrapConfiguration, fontOverrides),
				wordWrapColumn: this.configurationService.getValue('editor.wordWrapColumn', fontOverrides),
				tabCompletion: this.configurationService.getValue(tabCompletionConfiguration, fontOverrides),
				formatOnType: this.configurationService.getValue<boolean>('editor.formatOnType', fontOverrides),
			});
			this.statusChangeEmitter.fire();
		}));
		statusListeners.add(part.onDidChangeCursorSelection(event => {
			this.statusChangeEmitter.fire();
			this.selectionChangeEmitter.fire(toEditorPaneSelectionChangeReason(event.source));
		}));
		statusListeners.add(part.onDidChangeModelContent(() => {
			this.statusChangeEmitter.fire();
			this.selectionChangeEmitter.fire(EditorPaneSelectionChangeReason.EDIT);
		}));
		if (modelReference) statusListeners.add(modelReference.onDidChangeExternalChange(() => {
			if (modelReference.hasExternalChange) part.announceAccessibilityStatus?.('File changed on disk. Local edits are preserved.');
			this.statusChangeEmitter.fire();
		}));
		if (input.onDidChangeLabel) statusListeners.add(input.onDidChangeLabel(() => part.updateOptions({ ariaLabel: input.label })));
		this.statusListener.value = statusListeners;
		part.layout(this.dimension);
		if (shouldRestoreFocus && !container.hidden) {
			part.focus();
		}
		this.statusChangeEmitter.fire();
	}

	public override clearInput(): void {
		this.loadingProvidedInput.clear();
		this.statusListener.clear();
		this.part.clear();
		this.beforeSaveHooks = [];
		this.workingCopySlot.clear();
		this.providedModel.clear();
		this.languageId = undefined;
		this.statusChangeEmitter.fire();
	}

	public override setVisible(visibility: boolean): void {
		super.setVisible(visibility);
		if (visibility) this.part.value?.layout(this.dimension);
	}

	async saveAs(resource: URI): Promise<void> {
		const workingCopy = this.workingCopy;
		if (workingCopy) {
			await workingCopy.saveAs(resource, new AbortController().signal);
			return;
		}
		if (!this.getControl()) throw new Error('Cannot save an unloaded text editor');
		await this.resourceStore.save({ resource, text: this.getValue() }, new AbortController().signal);
	}

	get isDirty(): boolean {
		return this.workingCopy?.isDirty ?? false;
	}

	get hasExternalChange(): boolean {
		return this.workingCopy?.hasExternalChange ?? false;
	}

	async save(options?: ISaveOptions): Promise<void> {
		const workingCopy = this.workingCopy;
		try {
			if (!options?.skipSaveParticipants) {
				for (const hook of [...this.beforeSaveHooks]) await hook();
			}
			// A participant may await while this pane is reused for another input.
			if (this.workingCopy !== workingCopy) { throw new CancellationError(); }
			await workingCopy?.save(new AbortController().signal, options);
		} catch (error) {
			if (isCancellationError(error)) { throw error; }
			const recovered = await this.handleSaveError(error);
			if (recovered === true) { return; }
			// A presented failure remains a rejected save. Commands suppress cancellation so
			// dismissing its recovery dialog does not present the same failure a second time.
			if (recovered === false) { throw new CancellationError(undefined, error); }
			throw error;
		}
	}

	/** True means recovered, false means presented but not recovered, and void leaves reporting to the caller. */
	protected handleSaveError(error: unknown): void | boolean | Promise<void | boolean> {
		return (this.options.onSaveError ?? reportSaveError)(error, this.workingCopy?.resource);
	}

	async revert(): Promise<void> {
		await this.workingCopy?.revert(new AbortController().signal);
	}

	private handleSaveKeydown(event: KeyboardEvent): void {
		if (this.providedModel.value || event.defaultPrevented || event.isComposing || event.getModifierState('AltGraph')) return;
		if ((!event.ctrlKey && !event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 's') return;
		stopEvent(event);
		if (this.saving) return;
		this.saving = true;
		void this.save().then(() => {
			this.part.value?.announceAccessibilityStatus?.('Saved');
		}).catch(error => {
			const message = error instanceof Error && error.message.trim().length > 0 ? error.message.trim() : 'unknown error';
			this.part.value?.announceAccessibilityStatus?.(`Save failed: ${message}`);
		}).finally(() => {
			this.saving = false;
		});
	}

	private requireContainer(): HTMLDivElement {
		assertDefined(this.container, new ReferenceError('EditorPane has not been created'));
		return this.container;
	}
}

function reportSaveError(error: unknown): void {
	console.error('Code editor save failed', error);
}

export class EditorWorkingCopy extends Disposable implements IWorkingCopy {
	readonly resource: URI;
	readonly typeId = TEXT_FILE_WORKING_COPY_TYPE_ID;
	readonly backupKind = 'text' as const;
	readonly backupLanguageId: string | undefined;
	readonly backupContentType: string | undefined;
	readonly onDidChangeDirty: IWorkingCopy['onDidChangeDirty'];
	readonly onDidChangeExternalChange: IWorkingCopy['onDidChangeExternalChange'];
	readonly onDidChangeContent: IWorkingCopy['onDidChangeContent'];

	constructor(
		private readonly reference: TextModelReference,
		private readonly input: IResourceEditorInput,
		workingCopyService: IWorkingCopyService | undefined,
		private readonly saveUntitled: (() => Promise<void | boolean>) | undefined,
	) {
		super();
		this._register(reference);
		this.resource = input.resource;
		this.backupLanguageId = input.languageId;
		this.backupContentType = input.contentType;
		this.onDidChangeDirty = reference.onDidChangeDirty;
		this.onDidChangeExternalChange = reference.onDidChangeExternalChange;
		this.onDidChangeContent = listener => reference.model.onDidChangeContent(() => listener());
		if (workingCopyService) this._register(workingCopyService.register(this));
	}

	get isDirty(): boolean {
		return this.reference.isDirty;
	}

	get backupLabel(): string | undefined {
		return this.input.label;
	}

	get hasExternalChange(): boolean {
		return this.reference.hasExternalChange;
	}

	backup(): string {
		return this.reference.model.getText();
	}

	restoreBackup(content: string): void {
		this.reference.model.reset(content);
	}

	save(signal: AbortSignal, options?: ISaveOptions): Promise<void> {
		throwIfCancelled(signal, 'Code editor working-copy save was cancelled');
		if (this.resource.scheme === 'untitled') return this.saveUntitledDocument();
		return this.reference.save(signal, options);
	}

	async saveAs(resource: URI, signal: AbortSignal): Promise<void> {
		await this.reference.saveAs(resource, signal);
	}

	revert(signal: AbortSignal): Promise<void> {
		return this.reference.revert(signal);
	}

	private async saveUntitledDocument(): Promise<void> {
		const result = await this.saveUntitled?.();
		if (result === false) return;
		if (!this.saveUntitled) throw new Error('Untitled code editor has no save handler');
	}
}
