import { registerTestWorkbenchHostServices } from '../../../src/ash/workbench/test/common/workbenchHostTestServices.js';
import { IAppServerApi } from '../../../src/ash/platform/agentHost/common/appServerApi.js';
import bundledDarkTheme from '../../../extensions/theme-defaults/themes/ash-dark.json' with { type: 'json' };
import bundledLightTheme from '../../../extensions/theme-defaults/themes/ash-light.json' with { type: 'json' };
import bundledHighContrastDarkTheme from '../../../extensions/theme-defaults/themes/ash-high-contrast-dark.json' with { type: 'json' };
import bundledHighContrastLightTheme from '../../../extensions/theme-defaults/themes/ash-high-contrast-light.json' with { type: 'json' };
import { TestUriIdentityServices } from '../../../src/ash/platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { IUriIdentityService } from '../../../src/ash/platform/uriIdentity/common/uriIdentity.js';
import { createTestEditorServices, createTestFileService } from '../../../src/ash/workbench/test/common/testEditorServices.js';

import { createDisconnectedRendererApi } from '../../../src/ash/workbench/browser/rendererApi.js';
import { MultiDiffEditor } from '../../../src/ash/workbench/contrib/multiDiffEditor/browser/multiDiffEditor.js';
import { IMultiDiffSourceResolverService, MultiDiffSourceResolverService } from '../../../src/ash/workbench/contrib/multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { CopyPasteController } from '../../../src/ash/editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import '../../../src/ash/workbench/contrib/callHierarchy/browser/callHierarchy.contribution.js';
import '../../../src/ash/workbench/contrib/typeHierarchy/browser/typeHierarchy.contribution.js';
import { BrowserTextModelService } from '../../../src/ash/workbench/services/textmodelResolver/browser/browserTextModelService.js';
import { DiffService } from '../../../src/ash/workbench/services/diff/browser/diffService.js';
import { IDiffService } from '../../../src/ash/workbench/services/diff/common/diffService.js';
import { IFileTextModelService } from '../../../src/ash/workbench/services/textmodelResolver/common/textModelResourceService.js';
import { IEditorService } from '../../../src/ash/workbench/services/editor/common/editorService.js';
import { productLanguagePackCatalogs } from '../../../src/ash/workbench/services/localization/common/localizationCatalogs.js';
import { setNlsResolver, formatNlsMessage } from '../../../src/ash/nls.js';
import { ILanguageFeatureDebounceService } from '../../../src/ash/editor/common/services/languageFeatureDebounce.js';
import { IInstantiationService } from '../../../src/ash/platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../src/ash/platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../src/ash/workbench/services/storage/browser/storageService.js';
import { IInlineCompletionsService } from '../../../src/ash/editor/browser/services/inlineCompletionsService.js';
import { InlineCompletionsController } from '../../../src/ash/editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import type { ICodeEditor } from '../../../src/ash/editor/browser/editorBrowser.js';
import { CommandsRegistry, ICommandService, type ICommandMetadata } from '../../../src/ash/platform/commands/common/commands.js';
import { IContextKeyService } from "../../../src/ash/platform/contextkey/browser/contextKeyService.js";
import { ICodeEditorService } from '../../../src/ash/editor/browser/services/codeEditorService.js';
import { IOpenerService } from '../../../src/ash/platform/opener/common/opener.js';
import { LinkDetector } from '../../../src/ash/editor/contrib/links/browser/links.js';
import { observableCodeEditor } from '../../../src/ash/editor/browser/observableCodeEditor.js';
import { FindController, FindStartFocusAction } from '../../../src/ash/editor/contrib/find/browser/findController.js';
import { StickyScrollController } from '../../../src/ash/editor/contrib/stickyScroll/browser/stickyScrollController.js';
import { noneDisposable, DisposableStore, toDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { IClipboardService } from '../../../src/ash/platform/clipboard/common/clipboardService.js';
import { CutAction, PasteAction } from '../../../src/ash/editor/contrib/clipboard/browser/clipboard.js';
import { FontStyle, MetadataConsts, TokenMetadata } from '../../../src/ash/editor/common/encodedTokenAttributes.js';
import { SparseMultilineTokens } from '../../../src/ash/editor/common/tokens/sparseMultilineTokens.js';
import { formatEditor, FormattingConflicts, FormattingKind, FormattingMode } from '../../../src/ash/editor/contrib/format/browser/format.js';
import { DefaultFormatter } from '../../../src/ash/workbench/contrib/format/browser/formatActionsMultiple.js';
import '../../../src/ash/workbench/contrib/format/browser/format.contribution.js';
import { ExtensionIdentifier } from '../../../src/ash/platform/extensions/common/extensions.js';
import { FoldingController } from '../../../src/ash/editor/contrib/folding/browser/folding.js';
import { withAbortSignal, type CancellationToken } from '../../../src/ash/base/common/cancellation.js';
import { scheduleAtNextAnimationFrame } from '../../../src/ash/base/browser/scheduler.js';
import { addDisposableListener, h } from '../../../src/ash/base/browser/dom.js';
import { type Range } from '../../../src/ash/editor/common/core/range.js';
import { type EditorLayoutInfo, type IEditorOptions } from '../../../src/ash/editor/common/config/editorOptions.js';
import { EndOfLineSequence, type ITextModel } from '../../../src/ash/editor/common/model.js';
import { IVersionedEditorWorkerClient } from '../../../src/ash/editor/browser/services/editorWorkerService.js';
import { ILanguageFeaturesService } from '../../../src/ash/editor/common/services/languageFeatures.js';
import { HierarchicalKind } from '../../../src/ash/base/common/hierarchicalKind.js';
import { StandaloneServices } from '../../../src/ash/editor/standalone/browser/standaloneServices.js';
import { IConfigurationService } from '../../../src/ash/platform/configuration/common/configuration.js';
import { Color } from '../../../src/ash/base/common/color.js';
import { SymbolKind, createCompletionRequest, createLanguageFeatureRequest, type LanguageFeatureRequest, type LanguageRenameRequest, type LanguageCodeActionRequest, TokenizationRegistry } from '../../../src/ash/editor/common/languages.js';
import * as stanza from '../../../src/ash/editor/editor.main.js';
import { EditorOption } from '../../../src/ash/editor/common/config/editorOptions.js';
import { ScrollType } from '../../../src/ash/editor/common/editorCommon.js';
import { EditorExtensionsRegistry } from '../../../src/ash/editor/browser/editorExtensions.js';
import { MenusRegistry, MenuId } from '../../../src/ash/platform/actions/common/actions.js';
import { KeybindingsRegistry } from '../../../src/ash/platform/keybinding/common/keybindingsRegistry.js';
import { Keybinding, logicalKey } from '../../../src/ash/base/common/keybindings.js';
import { IKeybindingService } from '../../../src/ash/platform/keybinding/common/keybinding.js';
import { FontMeasurements } from '../../../src/ash/editor/browser/config/fontMeasurements.js';
import { AccessibilitySupport, IAccessibilityService } from '../../../src/ash/platform/accessibility/common/accessibility.js';
import { StandaloneEditor } from '../../../src/ash/editor/standalone/browser/standaloneCodeEditor.js';
import { IBulkEditService } from '../../../src/ash/editor/browser/services/bulkEditService.js';
import { BulkEditService } from '../../../src/ash/workbench/contrib/bulkEdit/browser/bulkEditService.js';
import { BulkEditPane } from '../../../src/ash/workbench/contrib/bulkEdit/browser/preview/bulkEditPane.js';
import { ITextModelResourceService } from '../../../src/ash/workbench/services/textmodelResolver/common/textModelResourceService.js';
import { IWorkingCopyService } from '../../../src/ash/workbench/services/workingCopy/common/workingCopyService.js';
import { IWorkingCopyFileService, WorkingCopyFileService } from '../../../src/ash/workbench/services/workingCopy/common/workingCopyFileService.js';
import { BrowserWorkingCopyService } from '../../../src/ash/workbench/services/workingCopy/browser/browserWorkingCopyService.js';
import { IFileService } from '../../../src/ash/platform/files/common/files.js';
import { MemoryFileService, MemoryResourceStore, TestDialogService } from '../../../src/ash/workbench/contrib/bulkEdit/test/browser/bulkEditTestServices.js';
import { IDialogService } from '../../../src/ash/platform/dialogs/common/dialogs.js';
import { Event as EventUtils } from '../../../src/ash/base/common/event.js';
import { bindTestColorTheme } from './themeFixture.js';
import { IThemeService, noFileIconTheme } from '../../../src/ash/platform/theme/common/themeService.js';
import { IResourceIconRenderer } from '../../../src/ash/workbench/browser/labels.js';
if (new URLSearchParams(location.search).has('workbenchStyles')) {
	await import('../../../src/ash/workbench/browser/media/style.css');
	await import('../../../src/ash/workbench/contrib/modernUI/browser/media/roundedCorners.css');
	document.body.classList.add('ash-workbench', 'modern-ui');
}
import '../../../src/ash/workbench/contrib/bulkEdit/browser/preview/bulkEdit.css';
import type { IQuickPickItem } from '../../../src/ash/platform/quickinput/common/quickInput.js';
import { CommandsQuickAccessProvider } from '../../../src/ash/workbench/contrib/quickaccess/browser/commandsQuickAccess.js';
import { IPreferencesService } from '../../../src/ash/workbench/services/preferences/common/preferences.js';
import { IQuickInputService } from '../../../src/ash/platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../src/ash/platform/quickinput/test/browser/testQuickInputService.js';
import { DialogService } from '../../../src/ash/workbench/services/dialogs/common/dialogService.js';

interface EditorState {
	readonly value: string | null;
	readonly disposed: boolean;
	readonly registered: boolean;
	readonly modelRegistered: boolean;
	readonly mounted: boolean;
	readonly placeholder: boolean;
	readonly theme: string | null;
}

interface RenderOwnershipState {
	readonly injectedWidth: number;
	readonly scrollWidth: number;
	readonly scrollLeft: number;
	readonly clearedScrollLeft: number;
	readonly clearedScrollWidth: number;
	readonly cursorScans: number;
	readonly resizeScans: number;
	readonly minimapCanvas: { readonly width: number; readonly height: number; };
	readonly configuredCanvas: { readonly width: number; readonly height: number; };
}

interface CreationEvent {
	readonly model: string;
	readonly registered: boolean;
	readonly mounted: boolean;
	readonly placeholder: boolean;
	readonly theme: string | null;
}

interface UndoState {
	readonly value: string;
	readonly version: number;
	readonly callerSelections: readonly string[];
	readonly ownedSelections: readonly string[];
	readonly callerFocused: boolean;
	readonly ownedFocused: boolean;
	readonly activeInput: 'caller' | 'owned' | 'other';
}

interface LineIdentityState {
	readonly value: string;
	readonly version: number;
	readonly ids: readonly string[];
	readonly longLineIndex: number;
	readonly longLineEnd: readonly [number, number];
}

interface KeyboardEditingState {
	readonly value: string;
	readonly version: number;
	readonly selection: string | null;
	readonly focused: boolean;
}

interface WrappedLayoutState {
	readonly value: string;
	readonly version: number;
	readonly modelLineCount: number;
	readonly contentHeight: number;
}

interface ScrollGeometryState {
	readonly version: number;
	readonly lineCount: number;
	readonly logicalTop: number;
	readonly domTop: number;
	readonly domHeight: number;
	readonly viewportHeight: number;
	readonly contentHeight: number;
	readonly caretLine: number | null;
	readonly focus: 'editor' | 'picker' | 'other';
	readonly commandExecutions: number;
}

interface ScrollGeometryEvent {
	readonly type: string;
	readonly time: number;
	readonly state: ScrollGeometryState;
	readonly preventScroll?: boolean;
	readonly stack?: string;
}

interface ViewZoneState {
	readonly version: number;
	readonly lineTop: number;
	readonly contentHeight: number;
	readonly computedHeights: readonly number[];
}

interface InlineRequestState {
	requests: { kind: string; text: string; languageId: string; aborted: boolean; }[];
	delay: number;
	shared: boolean;
}

type CodeActionOutcome = 'edit' | 'disabled' | 'stale' | 'error';
interface CodeActionRequestState {
	phase: 'query' | 'resolve';
	languageId: string;
	version: number;
	range: string;
	original: boolean;
	sameContext: boolean;
	aborted: boolean;
}

type RenameOutcome = 'edit' | 'empty' | 'stale' | 'error';
interface RenameRequestState {
	phase: 'prepare' | 'edit';
	languageId: string;
	version: number;
	position: string;
	newName: string | undefined;
	sameSnapshot: boolean;
	aborted: boolean;
}

interface ParameterHintRequestState {
	text: string;
	languageId: string;
	position: string;
	context: stanza.SignatureHelpContext;
	aborted: boolean;
}

type LanguageRequestKind = 'hover' | 'selection' | 'definition' | 'call' | 'type' | 'symbols';
type LanguageRequestChange = 'text' | 'selection' | 'language' | 'provider' | 'model' | 'dispose' | 'blur';
type ContributionRequestKind = 'colors' | 'highlights' | 'completion' | 'folding' | 'links' | 'codelens' | 'hover';
interface StandaloneHarness {
	prepareTokenTheme(kind: 'plain' | 'encoded' | 'lazy' | 'activation' | 'monarch' | 'monarch-embedded'): void;
	setTokenInspectionPosition(column: number): void;
	detachTokenInspectionModel(): void;
	removeMonarchCommentStart(): void;
	colorizePreview(): Promise<{ modelsBefore: number; modelsAfter: number; }>;
	readTokenTheme(): { colors: string[]; styles: number[]; languages: string[]; html: string | null; factoryCalls: number; };
	finishTokenProvider(): void;
	removeTokenProvider(): void;
	createEmptyEditor(): { readonly modelsAdded: number; readonly model: null; readonly id: string; };
	attachEmptyEditor(): void;
	detachEmptyEditor(): { readonly value: string; readonly modelDisposed: boolean; };
	updateContributionOptions(options: IEditorOptions): void;
	saveFoldingViewState(): void;
	restoreFoldingViewState(): void;
	readContributionDecorations(): { colors: number; highlights: number; folding: number; };
	prepareStickyHeaders(): void;
	prepareStickySymbols(): void;
	changeStickySources(change: 'initial' | 'larger' | 'remove' | 'empty'): Promise<void>;
	setStickySyntax(foreground: string | null): void;
	runStickyCommand(id: string): Promise<void>;
	scrollSticky(top: number, left?: number): void;
	hideStickyLines(start: number, end: number): void;
	readStickyState(): { starts: number[]; ends: number[]; offset: number; focused: boolean; line: number; scrollLeft: number; hidden: number[][]; };
	setStickyTheme(name: string): void;
	setKeyboardReadOnly(readOnly: boolean): void;
	layoutContribution(width: number, height?: number): void;
	toggleClosedFindOption(): void;
	prepareFindHighlights(overlap: boolean): void;
	prepareCompletionGeometry(scrolled: boolean): void;
	readCompletionGeometry(): { caret: { left: number; top: number; height: number; }; api: { left: number; top: number; height: number; }; widget: { left: number; top: number; }; contentLeft: number; textLeft: number; };
	prepareContributionRequests(kind: ContributionRequestKind, triggerCharacters?: readonly string[]): void;
	prepareLinkCandidates(): void;
	readContributionRequests(): { languageId: string; aborted: boolean; }[];
	finishContributionRequest(index: number, empty?: boolean): Promise<void>;
	changeContributionState(reason: 'language' | 'edit' | 'dispose' | 'provider' | 'off' | 'on' | 'selection' | 'blur' | 'readonly'): void;
	contributionPoint(column: number): { x: number; y: number; };
	readSelectionHighlights(): number;
	prepareColorPicker(documentation?: boolean): void;
	executeColorCommand(id: string, color?: number[], range?: [number, number, number, number]): Promise<unknown>;
	invokeLanguageAction(id: string): void;
	setFoldingSelections(selections: [number, number, number, number][]): void;
	setFoldingModelAttached(attached: boolean): void;
	prepareFoldingProviders(): void;
	selectFoldingProvider(id: string | null): void;
	readFoldingProviderRanges(): number[][];
	prepareFoldingKeybinding(command?: string, args?: unknown): void;
	readFoldingCommandState(): { supported: boolean; inChordMode: boolean; };
	runFoldingCommand(command: string, args?: unknown): Promise<void>;
	readFoldingMetadata(command: string): Omit<ICommandMetadata, 'args'> & { args: { name: string; description?: string; schema?: unknown; }[]; };
	readLanguageActions(): { rename: boolean; quickFix: boolean; };
	prepareLanguageRequest(kind: LanguageRequestKind, emptyDefinition?: boolean): void;
	prepareMultipleDocumentSymbols(): void;
	readDocumentSymbolCommand(): Promise<readonly string[]>;
	languageHoverPoint(): { x: number; y: number; };
	readLanguageRequests(): { languageId: string; aborted: boolean; }[];
	readDefinitionPosition(): { lineNumber: number; column: number; } | null;
	prepareStickyMenu(): void;
	readStickyMenu(): { callerEnabled: boolean; ownedEnabled: boolean; inChordMode: boolean; };
	finishLanguageRequest(index: number): Promise<void>;
	changeLanguageRequest(reason: LanguageRequestChange): void;
	prepareParameterHints(enabled?: boolean, cycle?: boolean, triggers?: readonly string[], retriggers?: readonly string[]): void;
	readParameterHintRequests(): ParameterHintRequestState[];
	finishParameterHintRequest(index: number, outcome: 'hints' | 'empty' | 'error', hints?: stanza.SignatureHelp): Promise<void>;
	runParameterHintCommand(id: string, global?: boolean): Promise<void>;
	readParameterHintContext(): { supported: boolean; visible: boolean | undefined; multiple: boolean | undefined; };
	changeParameterHintsState(reason: 'text' | 'selection' | 'language' | 'provider' | 'off' | 'on' | 'model' | 'contribution' | 'dispose' | 'blur'): void;
	queueParameterHints(reason: 'escape' | 'selection' | 'off' | 'blur' | 'dispose' | 'type'): void;
	shareParameterHintsModel(): void;
	prepareRenameRequests(phase: 'prepare' | 'edit'): void;
	readRenameRequests(): RenameRequestState[];
	finishRenameRequest(index: number, outcome: RenameOutcome): Promise<void>;
	changeRenameState(reason: 'text' | 'selection' | 'language' | 'provider' | 'readonly' | 'model' | 'contribution' | 'dispose' | 'blur'): void;
	prepareCodeActionRequests(phase: 'query' | 'resolve'): void;
	readCodeActionRequests(): CodeActionRequestState[];
	finishCodeActionRequest(index: number, outcome: CodeActionOutcome): Promise<void>;
	changeCodeActionState(reason: 'text' | 'selection' | 'language' | 'provider' | 'readonly' | 'model' | 'contribution' | 'dispose'): void;
	prepareInlayRequests(): void;
	readInlayRequests(): { text: string; languageId: string; resource: string | undefined; range: string; aborted: boolean; }[];
	finishInlayRequest(index: number, label: string, padding?: { paddingLeft: boolean; paddingRight: boolean; }): Promise<void>;
	changeInlayState(reason: 'text' | 'shrink' | 'language' | 'provider' | 'off' | 'on' | 'contribution' | 'model' | 'dispose' | 'layout'): void;
	addBrokenInlayProvider(): void;
	prepareBracketCompletion(value: string, insertText: string, column: number, tokenType: 'other' | 'string' | 'comment' | 'unavailable', completeBracketPairs: boolean, replaceLength?: number): void;
	prepareInlineEdit(): Promise<void>;
	prepareInlineRequests(): void;
	readInlineRequests(): InlineRequestState;
	finishInlineRequest(index: number): Promise<void>;
	cancelInlineRequests(reason: 'position' | 'provider' | 'snooze' | 'dispose' | 'model' | 'blur' | 'language'): void;
	prepareLinks(): void;
	readOpenedLinks(): string[];
	readLinkAtCursor(): string | undefined;
	setSemanticProvider(tokenType: string | null): void;
	prepareLanguageWorkers(): void;
	readLanguageWorkers(): { tokens: string[]; diagnostics: string[]; current: boolean; };

	runSharedInlineSnooze(): Promise<{ shared: boolean; visibleBefore: number; visibleAfter: number; callsWhilePaused: number; pausedAfterDispose: boolean; resumed: boolean; }>;
	runEmptyWordPattern(): { word: string; startColumn: number; endColumn: number; } | null;
	runDisposedLanguageRequest(kind: 'codeAction' | 'rename' | 'parameterHints' | 'queuedParameterHints'): Promise<{ calls: number; aborted: boolean; }>;
	runEditorActivity(): Promise<boolean[]>;
	runHistoryCommands(useAlias: boolean): Promise<string[]>;
	prepareStandaloneCommands(): void;
	prepareDynamicKeybindings(): void;
	setDynamicKeybindingContext(enabled: boolean): void;
	prepareStandaloneAction(): void;
	readStandaloneAction(): { calls: string[]; available: boolean; menu: boolean; registered: boolean; };
	runStandaloneAction(value: string): Promise<void>;
	runStandaloneActionCommand(value: string): Promise<void>;
	releaseStandaloneAction(): void;
	runStandaloneCommand(value: string): Promise<string>;
	readStandaloneCommands(): { readonly calls: string[]; readonly registered: boolean; };
	releaseStandaloneCommands(): void;
	prepareInputHistory(input: 'Find' | 'Replace'): void;
	runInputHistoryCommand(command: 'undo' | 'redo' | 'default:undo' | 'default:redo'): Promise<string[]>;
	runSelectAllCommand(): Promise<{ selections: string[]; inputSelection: string; }>;
	runFocusRouting(): Promise<{
		states: { stage: string; text: boolean; widget: boolean; observedText: boolean; observedWidget: boolean; contextText: boolean; contextWidget: boolean; widgetEvents: string; }[];
		events: string[];
		activeAfterBlur: boolean;
		values: string[];
		activeAfterDispose: boolean;
	}>;

	runFormatterChoice(outcome: 'second' | 'empty' | 'decline' | 'error' | 'cancel' | 'silent' | 'languageChoice' | 'languageResult'): Promise<{ value: string; calls: string[]; modes: number[]; errors: string[]; }>;

	runOverlappingFormatting(cancel: boolean): Promise<{ value: string; ranges: string[]; cancelled: boolean; }>;

	runSelectionFormatting(mode: 'ranges' | 'single' | 'empty' | 'cancel' | 'readonly'): Promise<{ value: string; ranges: string[]; cancelled: boolean; }>;

	prepareDeferredFormatting(): void;
	prepareProductFormatting(mode: 'type' | 'choice'): void;
	readDeferredFormatting(): { aborted: boolean[]; value: string; };
	finishDeferredFormatting(): void;
	readEOL(): string;
	runFormatting(change: 'none' | 'position' | 'model' | 'readonly' | 'eol' | 'returnPosition' | 'range'): Promise<string>;
	runUnicodeFormatting(original: string, formatted: string): Promise<string>;

	prepareLineComment(options?: { insertSpace?: boolean; ignoreEmptyLines?: boolean; readOnly?: boolean; languageId?: string; value?: string; }): void;
	prepareLineCopy(emptyTail?: boolean): void;
	prepareBrackets(value: string, columns: (number | [number, number])[], readOnly?: boolean): void;
	configureBracketColors(enabled: boolean, independent: boolean): void;
	setBracketTheme(scheme: keyof typeof stanza.ColorScheme, colors?: readonly string[]): void;
	prepareGuides(value: string): void;
	getControl(): ReturnType<typeof stanza.editor.create>;
	configureGuides(options: IEditorOptions): void;
	setGuideTheme(scheme: keyof typeof stanza.ColorScheme, colors?: Record<string, string>): void;
	prepareBracketToken(): void;
	prepareLineJoin(): void;
	prepareMulticursor(): void;
	prepareEditorContextMenu(providers: boolean, readOnly?: boolean): void;
	changeEditorContextMenuState(change: 'language' | 'provider' | 'readonly' | 'selection' | 'other'): void;
	runDeferredRichCopy(fail: boolean): Promise<{ pendingHtml: string; finishedHtml: string; rejected: boolean; writtenText: string; }>;
	runDeferredClipboard(command: 'cut' | 'paste', change: 'none' | 'selection' | 'focus' | 'readonly' | 'composition' | 'escape' | 'model' | 'dispose', fromOutside: boolean): Promise<{ value: string; finishedBeforeTransfer: boolean; }>;
	runActiveClipboard(command: 'copy' | 'cut' | 'paste', target: 'outside' | 'readonly' | 'find'): Promise<{ values: string[]; written: string; reads: number; focused: boolean; documentCommands: string[]; }>;
	runFilePaste(): Promise<{ value: string; handled: boolean; fileReads: number; }>;
	finishPaste(): Promise<void>;
	runFileDrop(): { value: string; dragOverHandled: boolean; dropHandled: boolean; fileReads: number; };
	runTextDrop(enabled: boolean): Promise<{ value: string; dragOverHandled: boolean; dropHandled: boolean; }>;
	runUriPaste(enabled: boolean): Promise<{ value: string; handled: boolean; }>;
	startPasteAsPicker(args?: { readonly preferences: readonly string[]; }, plainText?: boolean): void;
	pasteClipboardFile(mime: string): Promise<{ name: string; bytes: number[]; value: string; }>;
	runPasteProviderSelector(): Promise<{ value: string; handled: boolean; }>;
	runPasteSnippetWithAdditionalEdit(): Promise<{ value: string; otherValue: string; handled: boolean; }>;
	runLineAction(id: string, args?: unknown): Promise<void>;
	prepareMoveSelectedText(): void;
	prepareFinalNewLine(): void;
	prepareInPlaceReplace(): void;
	runScopedActions(): Promise<{ supported: boolean[]; values: string[]; otherValue: string; sameContext: boolean; focusRetained: boolean; }>;
	readLineCopy(): { value: string; selections: string[]; };
	prepareLongLine(): void;
	readLongLineLimit(): number;
	prepareReferencePreview(): void;
	setParentFontSize(): void;
	updateRenderingOptions(enabled: boolean): number;
	readFontMetrics(): { halfwidth: number; fullwidth: number; space: number; digit: number; };
	configureAccessibility(hostEnabled: boolean, option: 'auto' | 'on' | 'off'): { support: number; indent: number; };
	prepareLineCountConfiguration(lines: number, size: 'fill' | 'fit', content?: string): void;
	foldConfigurationLines(folded: boolean): void;
	readLineCountConfiguration(): { lines: number; viewLines: number; digitWidth: number; layout: EditorLayoutInfo; };
	setTestMarkers(enabled: boolean): void;
	exerciseMarkerApi(): { readonly first: string[]; readonly second: string[]; readonly afterClear: string[]; readonly events: string[][]; };
	exerciseMarkerBoundary(): { readonly errors: string[]; readonly messages: string[]; readonly changed: number; readonly version: number | undefined; readonly code: string | undefined; };
	setMinimapColor(color: string): void;
	readMinimapPixel(): number[];
	exerciseRenderOwnership(): RenderOwnershipState;

	checkContracts(): Promise<{ wrapping: string; wrapped: boolean; animated: boolean; settled: boolean; top: number; interrupted: boolean; detached: boolean; eventTexts: string[]; }>;
	readonly events: readonly CreationEvent[];
	state(kind: 'caller' | 'owned'): EditorState;
	switchOwnedToCaller(): { readonly ownedModelDisposed: boolean; readonly ownedModelRegistered: boolean; readonly rootRetained: boolean; readonly editorCount: number; readonly currentModelIsCaller: boolean; };
	detachOwned(): { readonly modelIsNull: boolean; readonly value: string; readonly rootMounted: boolean; readonly inputCount: number; };
	reattachOwned(): void;
	getOwnedValue(): string;
	getCallerVersion(): number;
	tryOverlappingSurrogateEdits(): { readonly rejected: boolean; readonly value: string; readonly versionUnchanged: boolean; };
	applySurrogateEdit(): string;
	resetSameValue(): {
		readonly beforeVersion: number;
		readonly afterVersion: number;
		readonly alternativeVersion: number;
		readonly snapshotValue: string | null;
		readonly events: readonly { readonly version: number; readonly reason: string; readonly changes: number; }[];
	};
	prepareSelectionUndo(): UndoState;
	applySelectionEdit(): UndoState;
	readSelectionUndo(): UndoState;
	enableCodeActions(kind?: 'single' | 'navigation' | 'grouped'): void;
	prepareCodeActionPreview(kind?: 'single' | 'multiple'): void;
	setActionMenuLanguage(locale: 'en' | 'zh-CN'): void;
	registerBundledThemes(): void;
	setActionMenuTheme(theme: string): void;
	prepareLineIdentity(): LineIdentityState;
	splitLineIdentity(): LineIdentityState;
	readLineIdentity(): LineIdentityState;
	openLargeModel(): {
		readonly textUnits: number;
		readonly lineCount: number;
		readonly tooLargeForTokenization: boolean;
		readonly tooLargeForSynchronization: boolean;
		readonly attachedEditors: number;
		readonly firstChunkPrefix: string;
	};
	enableCompletionNavigation(snippet?: string, reset?: boolean): void;
	getCallerPosition(): { readonly lineNumber: number; readonly column: number; } | null;
	prepareKeyboardEditing(): KeyboardEditingState;
	readKeyboardEditing(): KeyboardEditingState;
	selectRange(): KeyboardEditingState;
	configureClipboardTokens(highlighting: boolean, colorsAvailable?: boolean): void;
	prepareClipboard(value?: string, selections?: [number, number, number, number][], emptySelectionClipboard?: boolean): KeyboardEditingState;
	prepareWrappedLayout(): WrappedLayoutState;
	prepareProportionalWrap(): WrappedLayoutState;
	resizeWrappedLayout(width: number): WrappedLayoutState;
	editWrappedText(value: string): WrappedLayoutState;
	readWrappedLayout(): WrappedLayoutState;
	prepareViewZone(unit: 'pixels' | 'lines'): ViewZoneState;
	prepareFoldedViewZone(showInHiddenAreas: boolean): number;
	resizeViewZone(height: number, afterLineNumber: number): ViewZoneState;
	removeViewZone(): ViewZoneState;
	prepareScrollGeometry(lineCount: number): ScrollGeometryState;
	appendAndReveal(mode: 'scroll' | 'reveal'): ScrollGeometryState;
	readScrollGeometry(): ScrollGeometryState;
	readScrollGeometryEvents(): readonly ScrollGeometryEvent[];
	openScrollGeometryPicker(): void;
	prepareVisibleRows(): { readonly lineCount: number; readonly version: number; };
	scrollVisibleRows(top: number): number;
	editVisibleRow(lineIndex: number): string;
	prepareCursorGutter(): { readonly version: number; readonly modelLineCount: number; };
	moveGutterCaret(lineNumber: number, column: number): void;
	shortenGutterLine(): number;
	preparePointerSelection(): void;
	readPointerSelection(): { readonly value: string; readonly version: number; readonly selection: string | null; readonly ownedSelection: string | null; readonly focused: boolean; readonly mouseUpEvents: number; };
	prepareMultiCursor(): void;
	readMultiCursor(): { readonly value: string; readonly version: number; readonly selections: readonly string[]; readonly ownedSelections: readonly string[]; readonly focused: boolean; };
	releaseCaller(): void;
	releaseOwned(): void;
	runStandaloneWebWorker(): Promise<{ readonly initial: readonly { uri: string; version: number; value: string; }[]; readonly changed: readonly { uri: string; version: number; value: string; }[]; readonly afterRemoval: readonly { uri: string; version: number; value: string; }[]; readonly host: string; readonly disposed: boolean; readonly transferred: { readonly detached: number; readonly bytes: readonly number[]; }; }>;
	dispose(): void;
}

declare global {
	interface Window {
		ashStandaloneIntegration: StandaloneHarness;
	}
}

const callerContainer = document.querySelector<HTMLElement>('#caller')!;
const ownedContainer = document.querySelector<HTMLElement>('#owned')!;
const callerResource = stanza.URI.parse('inmemory://stanza/caller.txt');
const ownedResource = stanza.URI.parse('inmemory://stanza/owned.txt');
// Empty models must use an explicit EOL so editing expectations are identical on every host.
await StandaloneServices.get(IConfigurationService).updateValue('files.eol', new URL(location.href).searchParams.get('eol') === 'crlf' ? '\r\n' : '\n');
const typescriptConfiguration = stanza.languages.setLanguageConfiguration('typescript', {
	comments: { lineComment: '//', blockComment: ['/*', '*/'] },
	brackets: [['{', '}'], ['[', ']'], ['(', ')']],
	colorizedBracketPairs: [['{', '}'], ['[', ']'], ['(', ')']],
	indentationRules: { increaseIndentPattern: /\{\s*$/, decreaseIndentPattern: /^\s*\}/ },
});
const events: CreationEvent[] = [];
const listener = stanza.editor.onDidCreateEditor(editor => {
	const model = editor.getModel();
	// Pooled Diff controls register before binding a model; this log records model-backed creation.
	if (!model) return;
	const container = model.uri.toString() === callerResource.toString() ? callerContainer : ownedContainer;
	events.push({
		model: model.uri.toString(),
		registered: stanza.editor.getEditors().includes(editor),
		mounted: container.contains(editor.getDomNode()),
		placeholder: editor.getContribution('editor.contrib.placeholderText') !== null,
		theme: container.getAttribute('data-color-theme'),
	});
});
const callerModel = stanza.editor.createModel('caller', 'plaintext', callerResource);
const openedLinks: string[] = [];
StandaloneServices.get(IOpenerService).setDefaultExternalOpener({
	openExternal: async target => { openedLinks.push(target); return true; },
});
const callerEditor = stanza.editor.create(callerContainer, {
	model: callerModel,
	placeholder: 'Caller model',
	folding: !new URL(location.href).searchParams.has('contributionsOff'),
	colorDecorators: !new URL(location.href).searchParams.has('contributionsOff'),
	occurrencesHighlight: new URL(location.href).searchParams.has('contributionsOff') ? 'off' : 'singleFile',
	stickyScroll: { enabled: !new URL(location.href).searchParams.has('contributionsOff') },
	codeLens: !new URL(location.href).searchParams.has('codeLensOff'),
	inlayHints: { enabled: new URL(location.href).searchParams.has('inlayHintsOff') ? 'off' : 'on' },
});
const ownedEditor = stanza.editor.create(ownedContainer, {
	value: 'owned', language: 'plaintext', resource: ownedResource, placeholder: 'Owned model',
});
callerEditor.layout({ width: callerContainer.clientWidth, height: callerContainer.clientHeight });
ownedEditor.layout({ width: ownedContainer.clientWidth, height: ownedContainer.clientHeight });
function waitForCallerValue(expected: string): Promise<void> {
	if (callerEditor.getValue() === expected) return Promise.resolve();
	return new Promise(resolve => {
		const listener = callerEditor.onDidChangeModelContent(() => {
			if (callerEditor.getValue() !== expected) return;
			listener.dispose();
			resolve();
		});
	});
}
function openFindReplace(): void {
	void callerEditor.getContribution<FindController>(FindController.ID)!.start({
		forceRevealReplace: true,
		seedSearchStringFromSelection: 'single',
		seedSearchStringFromNonEmptySelection: false,
		seedSearchStringFromGlobalClipboard: false,
		shouldFocus: FindStartFocusAction.FocusFindInput,
		shouldAnimate: false,
		updateSearchScope: true,
		loop: true,
	});
}
const ownedModel = ownedEditor.getModel();
if (!ownedModel) throw new Error('Owned standalone editor has no model');
let pointerMouseUpEvents = 0;
const pointerMouseUpListener = callerEditor.onMouseUp(() => { pointerMouseUpEvents += 1; });
const languageRequestProviders = new DisposableStore();
const tokenThemeResources = new DisposableStore();
let finishTokenProvider: (() => void) | undefined;
let tokenFactoryCalls = 0;
const languageRequests: { languageId: string; signal: CancellationToken; finish: () => void; }[] = [];
let definitionPosition: { lineNumber: number; column: number; } | null = null;
let referenceRegistration: { dispose(): void; } | undefined;
let parameterHintsRegistration: ReturnType<typeof stanza.languages.registerSignatureHelpProvider> | undefined;
const parameterHintRequests: {
	state: Omit<ParameterHintRequestState, 'aborted'>;
	signal: CancellationToken;
	finish: (outcome: 'hints' | 'empty' | 'error', hints?: stanza.SignatureHelp) => void;
}[] = [];
let renameRegistration: ReturnType<typeof stanza.languages.registerRenameProvider> | undefined;
const renameRequests: {
	state: Omit<RenameRequestState, 'aborted'>;
	signal: CancellationToken;
	finish: (outcome: RenameOutcome) => void;
}[] = [];
let codeActionRegistration: ReturnType<typeof stanza.languages.registerCodeActionProvider> | undefined;
const actionPreviewResources = new DisposableStore();
const codeActionRequests: {
	state: Omit<CodeActionRequestState, 'aborted'>;
	signal: CancellationToken;
	finish: (outcome: CodeActionOutcome) => void;
}[] = [];
let inlineRegistration: ReturnType<typeof stanza.languages.registerInlineCompletionsProvider> | undefined;
const inlineBracketResources = new DisposableStore();
const inlineRequests: { kind: string; text: string; languageId: string; token: CancellationToken; resolve: () => void; }[] = [];
let inlayRegistration: ReturnType<typeof stanza.languages.registerInlayHintsProvider> | undefined;
let brokenInlayRegistration: ReturnType<typeof stanza.languages.registerInlayHintsProvider> | undefined;
const inlayRequests: {
	text: string;
	languageId: string;
	resource: string | undefined;
	range: string;
	signal: CancellationToken;
	resolve: (hints: readonly stanza.InlayHint[]) => void;
}[] = [];
let semanticRegistration: ReturnType<typeof stanza.languages.registerDocumentSemanticTokensProvider> | undefined;
let completionRegistration: ReturnType<typeof stanza.languages.registerCompletionItemProvider> | undefined;
const contributionProviders = new DisposableStore();
const standaloneCommands = new DisposableStore();
const standaloneAction = new DisposableStore();
const standaloneActionCalls: string[] = [];
const standaloneCommandCalls: string[] = [];
const contributionRequests: { languageId: string; isAborted: () => boolean; finish: (empty: boolean) => void; }[] = [];

function deferContributionRequest<T>(languageId: string, isAborted: () => boolean, result: T, empty: T): Promise<T> {
	return new Promise(resolve => contributionRequests.push({ languageId, isAborted, finish: isEmpty => resolve(isEmpty ? empty : result) }));
}
let viewZone: stanza.IViewZone | undefined;
let viewZoneId = '';
const computedZoneHeights: number[] = [];
let longLineId: string | undefined;
let largeModel: ReturnType<typeof stanza.editor.createModel> | undefined;

function state(kind: 'caller' | 'owned'): EditorState {
	const editor = kind === 'caller' ? callerEditor : ownedEditor;
	const model = kind === 'caller' ? callerModel : ownedModel;
	if (!model) throw new Error('Standalone integration model is missing');
	const container = kind === 'caller' ? callerContainer : ownedContainer;
	return {
		value: model.isDisposed() ? null : model.getValue(),
		disposed: model.isDisposed(),
		registered: stanza.editor.getEditors().includes(editor),
		modelRegistered: stanza.editor.getModel(model.uri) === model,
		mounted: container.contains(editor.getDomNode()),
		placeholder: container.querySelector('.stanza-editor-placeholder-text') !== null,
		theme: container.getAttribute('data-color-theme'),
	};
}

function readSelectionUndo(): UndoState {
	const callerSelections = callerEditor.getSelections();
	const ownedSelections = ownedEditor.getSelections();
	if (!callerSelections || !ownedSelections) throw new Error('Shared editor selections are unavailable');
	const activeElement = document.activeElement;
	let activeInput: UndoState['activeInput'] = 'other';
	if (callerContainer.contains(activeElement)) activeInput = 'caller';
	else if (ownedContainer.contains(activeElement)) activeInput = 'owned';
	return {
		value: callerModel.getValue(),
		version: callerModel.getVersionId(),
		callerSelections: callerSelections.map(selection => selection.toString()),
		ownedSelections: ownedSelections.map(selection => selection.toString()),
		callerFocused: callerEditor.hasTextFocus(),
		ownedFocused: ownedEditor.hasTextFocus(),
		activeInput,
	};
}

function readLineIdentity(): LineIdentityState {
	if (!(callerModel instanceof stanza.TextModel) || !longLineId) throw new Error('Line identity model is unavailable');
	const end = callerModel.textPositionAt({ lineId: longLineId, offset: 6 });
	return {
		value: callerModel.getValue(),
		version: callerModel.getVersionId(),
		ids: callerModel.lineDocument.lines.values.map(line => line.id),
		longLineIndex: callerModel.getLineIndex(longLineId),
		longLineEnd: [end.lineNumber, end.column],
	};
}

function readKeyboardEditing(): KeyboardEditingState {
	return {
		value: callerModel.getValue(),
		version: callerModel.getVersionId(),
		selection: callerEditor.getSelection()?.toString() ?? null,
		focused: callerEditor.hasTextFocus(),
	};
}

function readWrappedLayout(): WrappedLayoutState {
	return {
		value: callerModel.getValue(),
		version: callerModel.getVersionId(),
		modelLineCount: callerModel.getLineCount(),
		contentHeight: callerEditor.getContentHeight(),
	};
}

function readViewZone(): ViewZoneState {
	return {
		version: callerModel.getVersionId(),
		lineTop: callerEditor.getTopForLineNumber(2),
		contentHeight: callerEditor.getContentHeight(),
		computedHeights: [...computedZoneHeights],
	};
}

let deferredFormatting: { token: CancellationToken; resolve: () => void; }[] = [];
let formattingProvider: { dispose(): void; } | undefined;
const productFormattingResources = new DisposableStore();
let bracketTokenRegistration: { dispose(): void; } | undefined;
let stickySyntaxRegistration: { dispose(): void; } | undefined;
let stickyOutlineRegistration: { dispose(): void; } | undefined;
const scrollGeometryResources = new DisposableStore();
const scrollGeometryEvents: ScrollGeometryEvent[] = [];
let scrollGeometryCommandExecutions = 0;
function readScrollGeometry(): ScrollGeometryState {
	const root = callerEditor.getDomNode()!;
	const scroll = root.querySelector<HTMLElement>(':scope > .ash-smooth-scrollable')!;
	const active = document.activeElement;
	return {
		version: callerModel.getVersionId(),
		lineCount: callerModel.getLineCount(),
		logicalTop: callerEditor.getScrollTop(),
		domTop: scroll.scrollTop,
		domHeight: scroll.scrollHeight,
		viewportHeight: scroll.clientHeight,
		contentHeight: callerEditor.getContentHeight(),
		caretLine: callerEditor.getPosition()?.lineNumber ?? null,
		focus: root.contains(active) ? 'editor' : active?.closest('.ash-quick-pick') ? 'picker' : 'other',
		commandExecutions: scrollGeometryCommandExecutions,
	};
}
function recordScrollGeometry(type: string): void {
	scrollGeometryEvents.push({ type, time: performance.now(), state: readScrollGeometry() });
}
const emptyResources = new DisposableStore();
let emptyEditor: stanza.IStandaloneCodeEditor;
let savedFoldingViewState: ReturnType<typeof callerEditor.saveViewState> = null;

window.ashStandaloneIntegration = {
	setTokenInspectionPosition: column => callerEditor.setPosition(new stanza.Position(1, column)),
	detachTokenInspectionModel: () => callerEditor.setModel(null),
	prepareTokenTheme: kind => {
		tokenThemeResources.clear();
		tokenFactoryCalls = 0;
		finishTokenProvider = undefined;
		stanza.editor.defineTheme('token-theme-first', {
			base: 'vs', inherit: true, rules: [
				{ token: 'entity', foreground: '123456', fontStyle: 'italic' },
				{ token: 'comment', foreground: '654321' },
			], colors: {}
		});
		stanza.editor.defineTheme('token-theme-second', {
			base: 'vs-dark', inherit: true, rules: [
				{ token: 'entity', foreground: '234567', fontStyle: 'bold' },
				{ token: 'comment', foreground: '765432' },
			], colors: {}
		});
		stanza.editor.setTheme('token-theme-first');
		stanza.editor.setModelLanguage(callerModel, 'plaintext');
		callerEditor.setValue('alpha beta');
		const state: stanza.IState = { clone: () => state, equals: other => other === state };
		const plain: stanza.TokensProvider = {
			getInitialState: () => state,
			tokenize: () => ({ endState: state, tokens: [{ startIndex: 0, scopes: 'entity.member' }, { startIndex: 6, scopes: 'comment.line' }] }),
		};
		if (kind === 'encoded') {
			stanza.languages.setColorMap(['', '#abcdef', '#ffffff', '#123456']);
			const languageId = stanza.languages.getEncodedLanguageId('plaintext');
			tokenThemeResources.add(stanza.languages.setTokensProvider('plaintext', {
				getInitialState: () => state,
				tokenizeEncoded: () => ({
					endState: state, tokens: new Uint32Array([
						0, languageId | (3 << MetadataConsts.FOREGROUND_OFFSET) | (2 << MetadataConsts.BACKGROUND_OFFSET) | (FontStyle.Bold << MetadataConsts.FONT_STYLE_OFFSET),
						6, languageId | (1 << MetadataConsts.FOREGROUND_OFFSET) | (2 << MetadataConsts.BACKGROUND_OFFSET),
					])
				}),
			}));
			tokenThemeResources.add(toDisposable(() => stanza.languages.setColorMap(null)));
		} else if (kind === 'monarch-embedded') {
			tokenThemeResources.add(stanza.languages.registerLanguages([
				{ description: { id: 'monarch-host' } }, { description: { id: 'monarch-child' } },
			]));
			tokenThemeResources.add(stanza.languages.onLanguageEncountered('monarch-child', () => {
				tokenFactoryCalls++;
				tokenThemeResources.add(stanza.languages.setTokensProvider('monarch-child', plain));
			}));
			tokenThemeResources.add(stanza.languages.setMonarchTokensProvider('monarch-host', {
				tokenizer: {
					root: [
						[/<</, { token: 'delimiter', next: '@embedded', nextEmbedded: 'monarch-child' }],
						[/>>/, 'delimiter'], [/\w+/, 'identifier'], [/\s+/, ''],
					],
					embedded: [[/>>/, { token: '@rematch', next: '@pop', nextEmbedded: '@pop' }]],
				},
			}));
			callerEditor.setValue('<<alpha beta>> tail');
			stanza.editor.setModelLanguage(callerModel, 'monarch-host');
		} else if (kind === 'monarch') {
			tokenThemeResources.add(stanza.languages.registerLanguages([{ description: { id: 'monarch-live' } }]));
			tokenThemeResources.add(stanza.languages.setMonarchTokensProvider('monarch-live', {
				keywords: ['alpha'],
				tokenizer: {
					root: [
						[/\/\*/, 'comment', '@comment'],
						[/[a-z]+/, { cases: { '@keywords': 'entity.member', '@default': 'identifier' } }],
						[/\s+/, ''],
					],
					comment: [[/\*\//, 'comment', '@pop'], [/[^*]+/, 'comment'], [/\*/, 'comment']],
				},
			}));
			callerEditor.setValue('alpha /* note\nbeta */ gamma');
			stanza.editor.setModelLanguage(callerModel, 'monarch-live');
		} else if (kind === 'activation') {
			tokenThemeResources.add(stanza.languages.registerLanguages([{ description: { id: 'activation-test' } }]));
			tokenThemeResources.add(stanza.languages.onLanguage('activation-test', () => {
				tokenFactoryCalls++;
				tokenThemeResources.add(stanza.languages.setTokensProvider('activation-test', plain));
			}));
			stanza.editor.setModelLanguage(callerModel, 'activation-test');
			stanza.editor.setModelLanguage(callerModel, 'plaintext');
			stanza.editor.setModelLanguage(callerModel, 'activation-test');
		} else if (kind === 'lazy') {
			tokenThemeResources.add(stanza.languages.registerTokensProviderFactory('plaintext', {
				create: () => {
					tokenFactoryCalls++;
					return new Promise(resolve => { finishTokenProvider = () => resolve(plain); });
				},
			}));
		} else {
			tokenThemeResources.add(stanza.languages.setTokensProvider('plaintext', plain));
		}
		callerEditor.focus();
	},
	removeMonarchCommentStart: () => {
		callerEditor.executeEdits('monarch-test', [{ range: new stanza.Range(1, 7, 1, 9), text: '  ' }]);
	},
	colorizePreview: async () => {
		const modelsBefore = stanza.editor.getModels().length;
		const element = document.createElement('pre');
		element.id = 'colorized-preview';
		element.setAttribute('data-lang', callerModel.getLanguageId());
		element.textContent = 'alpha\t<img src=x onerror=alert(1)>\n/* hello */';
		document.body.append(element);
		tokenThemeResources.add(toDisposable(() => element.remove()));
		await stanza.editor.colorizeElement(element, { theme: 'token-theme-first', tabSize: 4 });
		return { modelsBefore, modelsAfter: stanza.editor.getModels().length };
	},
	readTokenTheme: () => {
		const tokens = callerModel.tokenization.getLineTokens(1);
		const palette = TokenizationRegistry.getColorMap()!;
		const metadata = Array.from({ length: tokens.getCount() }, (_, index) => tokens.getMetadata(index));
		return {
			colors: metadata.map(value => Color.Format.CSS.formatHex(palette[TokenMetadata.getForeground(value)]!)),
			styles: metadata.map(value => TokenMetadata.getFontStyle(value)),
			languages: metadata.map((_, index) => tokens.getLanguageId(index)),
			html: callerEditor._getViewModel()!.getRichTextToCopy([callerModel.getFullModelRange()], false)?.html ?? null,
			factoryCalls: tokenFactoryCalls,
		};
	},
	finishTokenProvider: () => {
		if (!finishTokenProvider) throw new Error('Token provider was not requested');
		finishTokenProvider();
	},
	removeTokenProvider: () => tokenThemeResources.clear(),
	createEmptyEditor: () => {
		listener.dispose();
		emptyResources.clear();
		const container = document.createElement('div');
		container.id = 'empty';
		document.body.append(container);
		emptyResources.add(toDisposable(() => container.remove()));
		const modelsBefore = stanza.editor.getModels().length;
		emptyEditor = emptyResources.add(stanza.editor.create(container, { model: null, value: 'ignored' }));
		emptyEditor.layout({ width: 600, height: 240 });
		if (emptyEditor.getModel() !== null) throw new Error('Empty editor allocated a model');
		return { modelsAdded: stanza.editor.getModels().length - modelsBefore, model: null, id: emptyEditor.getId() };
	},
	attachEmptyEditor: () => {
		emptyEditor.setModel(callerModel);
		emptyEditor.layout({ width: 600, height: 240 });
		emptyEditor.focus();
	},
	detachEmptyEditor: () => {
		emptyEditor.setModel(null);
		return { value: callerModel.getValue(), modelDisposed: callerModel.isDisposed() };
	},
	updateContributionOptions: options => callerEditor.updateOptions(options),
	saveFoldingViewState: () => { savedFoldingViewState = callerEditor.saveViewState(); },
	restoreFoldingViewState: () => callerEditor.restoreViewState(savedFoldingViewState),
	readContributionDecorations: () => {
		const decorations = callerModel.getAllDecorations();
		return {
			colors: decorations.filter(decoration => decoration.options.description === 'colorDetector').length,
			highlights: decorations.filter(decoration => decoration.options.description === 'word-highlight').length,
			folding: decorations.filter(decoration => decoration.options.description?.startsWith('folding-')).length,
		};
	},
	prepareStickyHeaders: () => {
		callerEditor.setValue(['function outer() {', '  function inner() {', ...Array.from({ length: 80 }, (_, index) => `    item ${index}`), '  }', '}', ...Array.from({ length: 30 }, () => 'outside')].join('\n'));
		callerEditor.setScrollTop(200);
	},
	prepareStickySymbols: () => {
		languageRequestProviders.clear();
		callerEditor.setValue(['// leading comment', 'class Outer {', '  // method comment', '  method() {', ...Array.from({ length: 80 }, () => `    ${'body '.repeat(40)}`), '  }', '}'].join('\n'));
		callerEditor.setScrollTop(200);
		languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', {
			provideDocumentSymbols: (document, token) => new Promise(resolve => {
				languageRequests.push({
					languageId: document.getLanguageId(),
					signal: token,
					finish: () => resolve([{
						name: 'Outer', kind: SymbolKind.Class, range: new stanza.Range(1, 1, 86, 2), selectionRange: new stanza.Range(2, 1, 2, 6),
						children: [{ name: 'method', kind: SymbolKind.Function, range: new stanza.Range(3, 1, 85, 4), selectionRange: new stanza.Range(4, 3, 4, 9) }],
					}]),
				});
			}),
		}));
	},
	changeStickySources: change => {
		const symbol = (start: number, end: number): stanza.DocumentSymbol => ({
			name: `scope${start}`, kind: SymbolKind.Function, range: new stanza.Range(start, 1, end, 2), selectionRange: new stanza.Range(start, 1, start, 2),
		});
		if (change === 'initial') {
			languageRequestProviders.clear();
			window.ashStandaloneIntegration.prepareStickyHeaders();
			stickyOutlineRegistration = languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', {
				provideDocumentSymbols: () => [{ ...symbol(2, 83), children: [symbol(3, 82)] }],
			}));
			languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', { provideDocumentSymbols: () => [symbol(1, 84)] }));
			languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', { provideDocumentSymbols: () => [] }));
		} else if (change === 'larger') {
			languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', {
				provideDocumentSymbols: () => [{ ...symbol(1, 114), children: [symbol(2, 113)] }],
			}));
		} else if (change === 'remove') {
			stickyOutlineRegistration!.dispose();
		} else {
			languageRequestProviders.clear();
			languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', { provideDocumentSymbols: () => [] }));
		}
		return new Promise(resolve => {
			const provider = StickyScrollController.get(callerEditor)!.stickyScrollCandidateProvider;
			const listener = languageRequestProviders.add(provider.onDidChangeStickyScroll(() => {
				listener.dispose();
				resolve();
			}));
		});
	},
	setStickySyntax: foreground => {
		stickySyntaxRegistration?.dispose();
		stickySyntaxRegistration = foreground === null ? undefined : stanza.languages.registerSyntaxProvider({
			id: 'sticky-color-test',
			languageIds: ['plaintext'],
			provideTokens: request => ({
				tokens: request.snapshot.getText().split('\n').map((line, index) => ({
					range: new stanza.Range(index + 1, 1, index + 1, line.length + 1),
					tokenType: 'keyword', modifiers: [], presentation: { foreground, fontStyle: ['bold'] },
				})),
			}),
		});
	},
	runStickyCommand: async id => {
		if (!callerEditor.hasWidgetFocus()) callerEditor.focus();
		await callerEditor.invokeWithinContext(accessor => CommandsRegistry.getCommand(id)!(accessor));
	},
	scrollSticky: (top, left = 0) => callerEditor.setScrollPosition({ scrollTop: top, scrollLeft: left }),
	hideStickyLines: (start, end) => callerEditor._getViewModel()!.setHiddenAreas([new stanza.Range(start, 1, end, 1)]),
	readStickyState: () => {
		const controller = StickyScrollController.get(callerEditor)!;
		const state = controller.findScrollWidgetState();
		return {
			starts: state.startLineNumbers,
			ends: state.endLineNumbers,
			offset: state.lastLineRelativePosition,
			focused: controller.isFocused(),
			line: callerEditor.getPosition()!.lineNumber,
			scrollLeft: callerEditor.getScrollLeft(),
			hidden: callerEditor._getViewModel()!.getHiddenAreas().map(range => [range.startLineNumber, range.endLineNumber]),
		};
	},
	setStickyTheme: name => callerEditor.updateOptions({ theme: name }),
	setKeyboardReadOnly: readOnly => callerEditor.updateOptions({ readOnly }),
	layoutContribution: (width, height = 180) => callerEditor.layout({ width, height }),
	toggleClosedFindOption: () => callerEditor.getContribution<FindController>(FindController.ID)!.toggleCaseSensitive(),
	prepareFindHighlights: overlap => {
		callerEditor.updateOptions({ occurrencesHighlight: 'off' });
		callerEditor.setValue('alpha alpha');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		for (const [id, colorScheme, background, focus] of [
			['find-test-light', stanza.ColorScheme.Light, '#ff0000', '#0000ff'],
			['find-test-dark', stanza.ColorScheme.Dark, '#00ff00', '#ff0000'],
			['find-test-hc-dark', stanza.ColorScheme.HighContrastDark, '#ff0000', '#0000ff'],
			['find-test-hc-light', stanza.ColorScheme.HighContrastLight, '#00ff00', '#ff0000'],
		] as const) {
			stanza.editor.defineNamedTheme(id, {
				label: id,
				colorScheme,
				colors: { 'search.matchBackground': background, focusBorder: focus },
			});
		}
		if (overlap) {
			// A separate owner retains ordinary matches while editor Find changes its current match.
			callerModel.deltaDecorations([], [1, 7].map(column => ({
				range: new stanza.Range(1, column, 1, column + 5),
				options: { description: 'independent-find-match', className: 'findMatch' },
			})));
		}
	},
	prepareCompletionGeometry: scrolled => {
		const lineNumber = scrolled ? 40 : 1;
		callerEditor.setValue(Array.from({ length: 80 }, () => 'alpha '.repeat(50)).join('\n'));
		callerEditor.setPosition(new stanza.Position(lineNumber, scrolled ? 31 : 6));
		callerEditor.setScrollPosition({ scrollTop: scrolled ? 650 : 0, scrollLeft: scrolled ? 80 : 0 });
		callerEditor.focus();
	},
	readCompletionGeometry: () => {
		const position = callerEditor.getPosition()!;
		const row = callerContainer.querySelector<HTMLElement>(`.view-line[data-logical-line-index="${position.lineNumber - 1}"]`)!;
		const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
		let remaining = position.column - 1;
		let text: Node | null;
		const range = document.createRange();
		while (text = walker.nextNode()) {
			if (remaining <= text.textContent!.length) {
				range.setStart(text, remaining);
				break;
			}
			remaining -= text.textContent!.length;
		}
		range.collapse(true);
		const caret = range.getBoundingClientRect();
		const root = callerEditor.getDomNode()!.getBoundingClientRect();
		const input = callerContainer.querySelector('.stanza-editor-input')!;
		const widget = document.getElementById(input.getAttribute('aria-controls')!)!.getBoundingClientRect();
		return {
			caret: { left: caret.left - root.left, top: caret.top - root.top, height: caret.height },
			api: callerEditor.getScrolledVisiblePosition(position)!,
			widget: { left: widget.left - root.left, top: widget.top - root.top },
			contentLeft: callerEditor.getLayoutInfo().contentLeft,
			textLeft: observableCodeEditor(callerEditor).getLeftOfPosition(position),
		};
	},
	prepareContributionRequests: (kind, triggerCharacters) => {
		contributionProviders.clear();
		callerModel.setLanguage('typescript');
		callerEditor.setValue('alpha beta\n  gamma\nalpha');
		callerEditor.setPosition(new stanza.Position(1, 6));
		callerEditor.focus();
		const selector = ['typescript', 'javascript'];
		if (kind === 'completion') {
			contributionProviders.add(stanza.languages.registerCompletionItemProvider(selector, {
				triggerCharacters,
				provideCompletionItems: (document, position, context, signal) => {
					const request = createCompletionRequest(document, position, context);
					return deferContributionRequest<stanza.CompletionList>(request.languageId, () => signal.isCancellationRequested, {
					suggestions: [{ label: `completion: ${request.languageId}`, kind: stanza.languages.CompletionItemKind.Text, range: stanza.Range.fromPositions(request.position), insertText: 'result' }],
					incomplete: true,
				}, { suggestions: [], incomplete: false });
				},
			}));
		} else if (kind === 'colors') {
			contributionProviders.add(stanza.languages.registerColorProvider(selector, {
				provideDocumentColors: (document, signal) => deferContributionRequest(document.getLanguageId(), () => signal.isCancellationRequested, [
					{ range: new stanza.Range(1, 1, 1, 6), color: { red: 1, green: 0, blue: 0, alpha: 1 } },
					{ range: new stanza.Range(3, 1, 3, 6), color: { red: 0, green: 1, blue: 0, alpha: 1 } },
				], []),
				provideColorPresentations: () => [],
			}));
		} else if (kind === 'highlights') {
			callerEditor.updateOptions({ occurrencesHighlightDelay: 0 });
			callerEditor.setPosition(new stanza.Position(1, 1));
			contributionProviders.add(stanza.languages.registerDocumentHighlightProvider(selector, {
				provideDocumentHighlights: (model, _position, token) => deferContributionRequest(model.getLanguageId(), () => token.isCancellationRequested, [
					{ range: new stanza.Range(1, 1, 1, 6), kind: stanza.DocumentHighlightKind.Read },
					{ range: new stanza.Range(3, 1, 3, 6), kind: stanza.DocumentHighlightKind.Read },
				], []),
			}));
		} else if (kind === 'folding') {
			contributionProviders.add(stanza.languages.registerFoldingRangeProvider(selector, {
				provideFoldingRanges: (document, context, signal) => deferContributionRequest(document.getLanguageId(), () => signal.isCancellationRequested, [{ start: 1, end: 3 }], []),
			}));
		} else if (kind === 'links') {
			contributionProviders.add(stanza.languages.registerLinkProvider(selector, {
				provideLinks: async (document, signal) => ({ links: await deferContributionRequest(document.getLanguageId(), () => signal.isCancellationRequested, [{ range: new stanza.Range(1, 1, 1, 6), url: `https://example.invalid/${document.getLanguageId()}` }], []) }),
			}));
		} else if (kind === 'codelens') {
			contributionProviders.add(stanza.languages.registerCodeLensProvider(selector, {
				provideCodeLenses: (model, token) => deferContributionRequest<stanza.CodeLensList>(model.getLanguageId(), () => token.isCancellationRequested, {
					lenses: [{ range: new stanza.Range(1, 1, 1, 6), command: { id: 'test.command', title: `lens: ${model.getLanguageId()}` } }],
				}, { lenses: [] }),
			}));
		} else {
			contributionProviders.add(stanza.languages.registerHoverProvider(selector, {
				provideHover: (document, position, token) => {
					if (position.column >= 6) {
						return undefined;
					}
					return { contents: [{ value: 'alpha documentation' }] };
				},
			}));
		}
	},
	prepareLinkCandidates: () => {
		contributionProviders.clear();
		openedLinks.length = 0;
		callerEditor.setValue('https://one.test https://two.test');
		contributionProviders.add(stanza.languages.registerLinkProvider('*', {
			provideLinks: () => ({ links: [{ range: new stanza.Range(1, 1, 1, 17), url: 'https://resolved.test' }] }),
		}));
	},
	readContributionRequests: () => contributionRequests.map(request => ({ languageId: request.languageId, aborted: request.isAborted() })),
	finishContributionRequest: async (index, empty = false) => {
		contributionRequests[index]!.finish(empty);
		await new Promise(resolve => setTimeout(resolve, 0));
	},
	changeContributionState: reason => {
		switch (reason) {
			case 'language': callerModel.setLanguage('javascript'); break;
			case 'edit': callerModel.applyEdits([{ range: new stanza.Range(1, 1, 1, 1), text: 'x' }]); break;
			case 'dispose': callerEditor.dispose(); break;
			case 'provider': contributionProviders.clear(); break;
			case 'off': callerEditor.updateOptions({ codeLens: false, selectionHighlight: false }); break;
			case 'on': callerEditor.updateOptions({ codeLens: true, selectionHighlight: true }); break;
			case 'selection': callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6)); break;
			case 'blur': ownedEditor.focus(); break;
			case 'readonly': callerEditor.updateOptions({ readOnly: true }); break;
		}
	},
	contributionPoint: column => {
		const position = callerEditor.getScrolledVisiblePosition(new stanza.Position(1, column))!;
		const bounds = callerEditor.getDomNode()!.getBoundingClientRect();
		return { x: bounds.left + position.left + 2, y: bounds.top + position.top + position.height / 2 };
	},
	readSelectionHighlights: () => callerModel.getAllDecorations().filter(decoration => decoration.options.className === 'selection-highlight').length,
	invokeLanguageAction: id => { callerEditor.trigger('test', id, {}); },
	setFoldingSelections: selections => callerEditor.setSelections(selections.map(selection => new stanza.Selection(...selection))),
	setFoldingModelAttached: attached => callerEditor.setModel(attached ? callerModel : null),
	prepareFoldingProviders: () => {
		contributionProviders.clear();
		callerModel.setLanguage('plaintext');
		callerEditor.setValue('one\ntwo\nthree\nfour\nfive');
		callerEditor.setPosition(new stanza.Position(1, 1));
		callerEditor.updateOptions({ foldingStrategy: 'auto' });
		contributionProviders.add(stanza.languages.registerFoldingRangeProvider('plaintext', {
			id: 'test.first', provideFoldingRanges: (document, context, token) => document === callerModel && document.getLineCount() > 2 ? [{ start: 1, end: 3 }] : [],
		}));
		contributionProviders.add(stanza.languages.registerFoldingRangeProvider('plaintext', {
			id: 'test.second', provideFoldingRanges: (document, context, token) => document === callerModel && document.getLineCount() > 3 ? [{ start: 2, end: 4 }] : [],
		}));
	},
	selectFoldingProvider: id => {
		contributionProviders.add(FoldingController.setFoldingRangeProviderSelector(providers => id === null ? undefined : providers.filter(provider => provider.id === id)));
	},
	readFoldingProviderRanges: () => callerModel.getAllDecorations().filter(decoration => decoration.options.description === 'folding-expanded').map(decoration => [decoration.range.startLineNumber, decoration.range.endLineNumber]),
	prepareFoldingKeybinding: (command = 'editor.foldAll', args) => {
		contributionProviders.add(KeybindingsRegistry.registerKeybindingRule({
			command,
			keybinding: Keybinding.chord(logicalKey('F9'), logicalKey('F10')),
			args: [args],
		}));
	},
	readFoldingCommandState: () => ({
		supported: callerEditor.getAction('editor.foldAll')!.isSupported(),
		inChordMode: StandaloneServices.get(IKeybindingService).inChordMode,
	}),
	runFoldingCommand: (command, args) => callerEditor.invokeWithinContext(accessor => accessor.get(ICommandService).executeCommand<void>(command, args)),
	readFoldingMetadata: command => {
		const metadata = callerEditor.getAction(command)!.metadata!;
		return {
			description: metadata.description,
			args: metadata.args!.map(({ name, description, schema }) => ({ name, description, schema })),
		};
	},
	readLanguageActions: () => ({
		rename: callerEditor.getAction('editor.action.rename')?.isSupported() ?? false,
		quickFix: callerEditor.getAction('editor.action.quickFix')?.isSupported() ?? false,
	}),
	prepareEditorContextMenu: (providers, readOnly = false) => {
		languageRequestProviders.clear();
		callerModel.setLanguage('plaintext');
		callerEditor.updateOptions({ readOnly, contextmenu: true });
		callerEditor.setValue('alpha beta alpha');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		callerEditor.focus();
		if (!providers) return;
		const location = { uri: callerResource, range: new stanza.Range(1, 7, 1, 11) };
		languageRequestProviders.add(stanza.languages.registerDefinitionProvider('plaintext', { provideDefinition: () => [location] }));
		languageRequestProviders.add(stanza.languages.registerDeclarationProvider('plaintext', { provideDeclaration: () => [location] }));
		languageRequestProviders.add(stanza.languages.registerTypeDefinitionProvider('plaintext', { provideTypeDefinition: () => [location] }));
		languageRequestProviders.add(stanza.languages.registerImplementationProvider('plaintext', { provideImplementation: () => [location] }));
		languageRequestProviders.add(stanza.languages.registerReferenceProvider('plaintext', { provideReferences: () => [location] }));
		const item = { name: 'alpha', _sessionId: 'session', _itemId: 'root', kind: SymbolKind.Function, uri: location.uri, range: location.range, selectionRange: location.range };
		languageRequestProviders.add(stanza.languages.registerCallHierarchyProvider('plaintext', {
			prepareCallHierarchy: () => ({ roots: [item], ...noneDisposable }),
			provideIncomingCalls: () => [{ from: { ...item, _itemId: 'caller', name: 'caller' }, fromRanges: [item.range] }],
			provideOutgoingCalls: () => [],
		}));
		languageRequestProviders.add(stanza.languages.registerTypeHierarchyProvider('plaintext', {
			prepareTypeHierarchy: () => ({ roots: [item], ...noneDisposable }),
			provideSupertypes: () => [{ ...item, name: 'base' }],
			provideSubtypes: () => [],
		}));
		languageRequestProviders.add(stanza.languages.registerDocumentFormattingEditProvider('plaintext', {
			provideDocumentFormattingEdits: model => [{ range: model.getFullModelRange(), text: 'formatted' }],
		}));
		languageRequestProviders.add(stanza.languages.registerDocumentRangeFormattingEditProvider('plaintext', {
			provideDocumentRangeFormattingEdits: (_model, range) => [{ range, text: 'selection' }],
		}));
		languageRequestProviders.add(stanza.languages.registerRenameProvider('plaintext', {
			resolveRenameLocation: () => ({ range: new stanza.Range(1, 1, 1, 6), text: 'alpha' }),
			provideRenameEdits: (document, position, newName, token) => ({ edits: [{ resource: document.uri, textEdit: { range: new stanza.Range(1, 1, 1, 6), text: newName! } }] }),
		}));
		languageRequestProviders.add(stanza.languages.registerCodeActionProvider('plaintext', {
			provideCodeActions: (document, range, context, token) => ({ actions: ['quickfix', 'refactor.extract', 'refactoring', 'source.organizeImports'].map(kind => ({
				title: `Apply ${kind}`,
				kind,
				edit: { edits: [{ resource: document.uri, textEdit: { range: range, text: kind } }] },
			})), ...noneDisposable }),
		}));
	},
	changeEditorContextMenuState: change => {
		if (change === 'language') callerModel.setLanguage('typescript');
		if (change === 'provider') languageRequestProviders.clear();
		if (change === 'readonly') callerEditor.updateOptions({ readOnly: true });
		if (change === 'selection') callerEditor.setPosition(new stanza.Position(1, 2));
		if (change === 'other') {
			ownedModel.setLanguage('typescript');
			ownedEditor.focus();
		}
	},
	prepareLanguageRequest: (kind, emptyDefinition = false) => {
		languageRequestProviders.clear();
		callerEditor.setValue('first second');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		callerEditor.focus();
		const defer = <T>(request: Pick<LanguageFeatureRequest, 'languageId' | 'token'>, value: T): Promise<T> => new Promise(resolve => {
			languageRequests.push({ languageId: request.languageId, signal: request.token, finish: () => resolve(value) });
		});
		if (kind === 'hover') {
			languageRequestProviders.add(stanza.languages.registerHoverProvider('*', {
				provideHover: (document, position, token) => {
					const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri, position };
					return defer(request, { contents: [new stanza.MarkdownString().appendText(`hover: ${request.languageId}`)] });
				},
			}));
		} else if (kind === 'selection') {
			languageRequestProviders.add(stanza.languages.registerSelectionRangeProvider('*', {
				provideSelectionRanges: (document, positions, token) => {
					const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri, ranges: positions.map(position => stanza.Range.fromPositions(position)) };
					return defer(request, positions.map(() => [{ range: new stanza.Range(1, 1, 1, 13) }]));
				},
			}));
		} else if (kind === 'definition') {
			languageRequestProviders.add(stanza.languages.registerDefinitionProvider('*', {
				provideDefinition: (document, position, token) => {
					const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri, position };
					definitionPosition = { lineNumber: request.position.lineNumber, column: request.position.column };
					return defer(request, emptyDefinition ? [] : [{ uri: callerResource, range: new stanza.Range(1, 7, 1, 13) }]);
				},
			}));
		} else if (kind === 'symbols') {
			languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', {
				provideDocumentSymbols: (document, token) => {
					const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri };
					return defer(request, [{ name: 'second', kind: SymbolKind.Function, range: new stanza.Range(1, 7, 1, 13), selectionRange: new stanza.Range(1, 7, 1, 13) }]);
				},
			}));
		} else {
			const item = { name: 'root', _sessionId: 'session', _itemId: 'root', kind: SymbolKind.Function, uri: callerResource, range: new stanza.Range(1, 1, 1, 6), selectionRange: new stanza.Range(1, 1, 1, 6), data: { opaque: 'root' } };
			if (kind === 'call') {
				languageRequestProviders.add(stanza.languages.registerCallHierarchyProvider('*', {
					prepareCallHierarchy: (document, position, token) => {
						const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri, position };
						return defer(request, { roots: [item], ...noneDisposable });
					},
					provideIncomingCalls: (_item, token) => defer({ languageId: callerModel.getLanguageId(), token }, [{ from: { ...item, _itemId: 'caller', name: 'caller' }, fromRanges: [item.range] }]),
					provideOutgoingCalls: (_item, token) => defer({ languageId: callerModel.getLanguageId(), token }, [{ to: { ...item, _itemId: 'callee', name: 'callee' }, fromRanges: [item.range] }]),
				}));
			} else {
				languageRequestProviders.add(stanza.languages.registerTypeHierarchyProvider('*', {
					prepareTypeHierarchy: (document, position, token) => {
						const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri, position };
						return defer(request, { roots: [item], ...noneDisposable });
					},
					provideSupertypes: (_item, token) => defer({ languageId: callerModel.getLanguageId(), token }, [{ ...item, name: 'base' }]),
					provideSubtypes: (_item, token) => defer({ languageId: callerModel.getLanguageId(), token }, [{ ...item, name: 'derived' }]),
				}));
			}
		}
	},
	prepareMultipleDocumentSymbols: () => {
		languageRequestProviders.clear();
		callerEditor.setValue('first second');
		callerEditor.focus();
		languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', {
			provideDocumentSymbols: () => [{ name: 'first', kind: SymbolKind.Function, range: new stanza.Range(1, 1, 1, 6), selectionRange: new stanza.Range(1, 1, 1, 6) }],
		}));
		languageRequestProviders.add(stanza.languages.registerDocumentSymbolProvider('*', {
			provideDocumentSymbols: () => [{ name: 'second', kind: SymbolKind.Function, range: new stanza.Range(1, 7, 1, 13), selectionRange: new stanza.Range(1, 7, 1, 13) }],
		}));
	},
	readDocumentSymbolCommand: async () => {
		const symbols = await StandaloneServices.get(ICommandService).executeCommand<readonly stanza.DocumentSymbol[]>(
			'_executeDocumentSymbolProvider', callerModel.uri,
		);
		return symbols.map(symbol => symbol.name);
	},
	languageHoverPoint: () => {
		const bounds = callerEditor.getDomNode()!.getBoundingClientRect();
		const point = callerEditor.getScrolledVisiblePosition(new stanza.Position(1, 3))!;
		return { x: bounds.left + point.left + 2, y: bounds.top + point.top + point.height / 2 };
	},
	readLanguageRequests: () => languageRequests.map(request => ({ languageId: request.languageId, aborted: request.signal.isCancellationRequested })),
	readDefinitionPosition: () => definitionPosition,
	prepareStickyMenu: () => {
		contributionProviders.add(CommandsRegistry.register('test.sticky.fail', () => { throw new Error('Sticky command failed'); }));
		contributionProviders.add(MenusRegistry.appendMenuItem(MenuId.StickyScrollContext, {
			command: { id: 'test.sticky.fail', title: 'Fail sticky command' },
		}));
		contributionProviders.add(KeybindingsRegistry.registerKeybindingRule({
			command: 'editor.action.toggleStickyScroll',
			keybinding: Keybinding.chord(logicalKey('F9'), logicalKey('F10')),
		}));
	},
	readStickyMenu: () => ({
		callerEnabled: callerEditor.getOption(EditorOption.stickyScroll).enabled,
		ownedEnabled: ownedEditor.getOption(EditorOption.stickyScroll).enabled,
		inChordMode: StandaloneServices.get(IKeybindingService).inChordMode,
	}),
	finishLanguageRequest: async index => {
		languageRequests[index]!.finish();
		await Promise.resolve();
		await Promise.resolve();
	},
	changeLanguageRequest: reason => {
		if (reason === 'text') callerEditor.setValue('changed');
		if (reason === 'selection') callerEditor.setPosition(new stanza.Position(1, 2));
		if (reason === 'language') callerModel.setLanguage('typescript');
		if (reason === 'provider') languageRequestProviders.clear();
		if (reason === 'model') callerEditor.setModel(ownedModel);
		if (reason === 'dispose') callerEditor.dispose();
		if (reason === 'blur') ownedEditor.focus();
	},
	prepareColorPicker: (documentation = false) => {
		languageRequestProviders.clear();
		if (documentation) { languageRequestProviders.add(stanza.languages.registerHoverProvider('*', { provideHover: () => ({ contents: [{ value: 'Color documentation' }] }) })); }
		callerEditor.setValue('const color = #ff000080;');
		callerModel.setLanguage('css');
		callerEditor.setPosition(new stanza.Position(1, 16));
		callerEditor.focus();
	},
	executeColorCommand: (id, color, range) => callerEditor.invokeWithinContext(accessor => accessor.get(ICommandService).executeCommand(id, ...(color ? [color, { uri: callerModel.uri, range: new stanza.Range(...range!) }] : [callerModel.uri]))),
	prepareParameterHints: (enabled = true, cycle = true, triggers = ['(', ','], retriggers = []) => {
		parameterHintsRegistration?.dispose();
		callerEditor.setValue('call');
		callerEditor.setPosition(new stanza.Position(1, 5));
		callerEditor.updateOptions({ parameterHints: { enabled, cycle } });
		callerEditor.focus();
		parameterHintsRegistration = stanza.languages.registerSignatureHelpProvider('*', {
			signatureHelpTriggerCharacters: triggers,
			signatureHelpRetriggerCharacters: retriggers,
			provideSignatureHelp: (document, position, signal, context) => new Promise((resolve, reject) => parameterHintRequests.push({
				state: {
					text: document.createVersionedSnapshot().getText(),
					languageId: document.getLanguageId(),
					position: position.toString(),
					context: context,
				},
				signal,
				finish: (outcome, hints) => {
					if (outcome === 'error') {
						reject(new Error('parameter hints failed'));
					} else {
						resolve({ value: hints ?? {
							activeSignature: 0, activeParameter: 0,
							signatures: outcome === 'empty' ? [] : [{
								label: `call(value): ${document.getLanguageId()}`,
								parameters: [{ label: 'value' }],
								activeParameter: 0,
							}]
						}, ...noneDisposable });
					}
				},
			})),
		});
	},
	readParameterHintRequests: () => parameterHintRequests.map(request => ({ ...request.state, aborted: request.signal.isCancellationRequested })),
	finishParameterHintRequest: async (index, outcome, hints) => {
		parameterHintRequests[index]!.finish(outcome, hints);
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	},
	runParameterHintCommand: async (id, global = false) => {
		if (global) {
			const command = CommandsRegistry.getCommand(id);
			if (!command) throw new Error(`Missing parameter hint command: ${id}`);
			await StandaloneServices.get(IInstantiationService).invokeFunction(accessor => command(accessor));
		} else {
			callerEditor.trigger('test', id, {});
		}
	},
	readParameterHintContext: () => callerEditor.invokeWithinContext(accessor => {
		const context = accessor.get(IContextKeyService);
		return {
			supported: callerEditor.getAction('editor.action.triggerParameterHints')?.isSupported() ?? false,
			visible: context.getValue<boolean>('parameterHintsVisible'),
			multiple: context.getValue<boolean>('parameterHintsMultipleSignatures'),
		};
	}),
	changeParameterHintsState: reason => {
		if (reason === 'text') callerEditor.setValue('changed');
		if (reason === 'selection') callerEditor.setPosition(new stanza.Position(1, 2));
		if (reason === 'language') callerModel.setLanguage('typescript');
		if (reason === 'provider') parameterHintsRegistration?.dispose();
		if (reason === 'off' || reason === 'on') callerEditor.updateOptions({ parameterHints: { enabled: reason === 'on' } });
		if (reason === 'model') callerEditor.setModel(ownedModel);
		if (reason === 'contribution') callerEditor.getContribution('editor.controller.parameterHints')!.dispose();
		if (reason === 'dispose') callerEditor.dispose();
		if (reason === 'blur') ownedEditor.focus();
	},
	queueParameterHints: reason => {
		callerEditor.trigger('keyboard', 'type', { text: '(' });
		if (reason === 'escape') {
			callerContainer.querySelector('.stanza-editor-input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		} else if (reason === 'type') {
			callerEditor.trigger('keyboard', 'type', { text: 'a,' });
		} else {
			window.ashStandaloneIntegration.changeParameterHintsState(reason);
		}
	},
	shareParameterHintsModel: () => {
		ownedEditor.setModel(callerModel);
		callerEditor.focus();
	},
	prepareRenameRequests: phase => {
		renameRegistration?.dispose();
		callerEditor.setValue('value');
		callerEditor.setPosition(new stanza.Position(1, 3));
		callerEditor.focus();
		let preparation: LanguageRenameRequest;
		const wait = (requestPhase: 'prepare' | 'edit', context: LanguageRenameRequest, signal: CancellationToken): Promise<RenameOutcome> => {
			return new Promise((resolve, reject) => renameRequests.push({
				state: {
					phase: requestPhase,
					languageId: context.languageId,
					version: context.snapshot.version,
					position: context.position.toString(),
					newName: context.newName,
					sameSnapshot: context.model === preparation.model && context.snapshot.version === preparation.snapshot.version && context.position.equals(preparation.position) && signal === preparation.token,
				},
				signal,
				finish: outcome => {
					if (outcome === 'error') reject(new Error('rename request failed'));
					else resolve(outcome);
				},
			}));
		};
		renameRegistration = stanza.languages.registerRenameProvider('*', {
			resolveRenameLocation: async (document, position, signal) => {
				const context = { ...createLanguageFeatureRequest(document, document.getLanguageId(), signal), resource: document.uri, position };
				preparation = context;
				if (phase === 'prepare' && await wait('prepare', context, signal) === 'empty') return undefined;
				return { range: new stanza.Range(1, 1, 1, 6), text: 'value' };
			},
			provideRenameEdits: async (document, position, newName, signal) => {
				const context = { ...createLanguageFeatureRequest(document, document.getLanguageId(), signal), resource: document.uri, position, newName };
				const outcome = phase === 'edit' ? await wait('edit', context, signal) : 'edit';
				return {
					edits: outcome === 'empty' ? [] : [{ resource: context.resource, versionId: context.snapshot.version + (outcome === 'stale' ? 1 : 0), textEdit: { range: new stanza.Range(1, 1, 1, 6), text: context.newName! } }]
				};
			},
		});
	},
	readRenameRequests: () => renameRequests.map(request => ({ ...request.state, aborted: request.signal.isCancellationRequested })),
	finishRenameRequest: async (index, outcome) => {
		renameRequests[index]!.finish(outcome);
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	},
	changeRenameState: reason => {
		if (reason === 'text') callerEditor.setValue('changed');
		if (reason === 'selection') callerEditor.setPosition(new stanza.Position(1, 2));
		if (reason === 'language') callerModel.setLanguage('typescript');
		if (reason === 'provider') renameRegistration?.dispose();
		if (reason === 'readonly') callerEditor.updateOptions({ readOnly: true });
		if (reason === 'model') callerEditor.setModel(ownedModel);
		if (reason === 'contribution') callerEditor.getContribution('editor.contrib.renameController')!.dispose();
		if (reason === 'dispose') callerEditor.dispose();
		if (reason === 'blur') ownedEditor.focus();
	},
	prepareCodeActionRequests: phase => {
		codeActionRegistration?.dispose();
		callerEditor.setValue('value');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		callerEditor.focus();
		const original = { title: 'Replace value', data: { id: 1 } };
		let queryContext: LanguageCodeActionRequest;
		const wait = (
			requestPhase: 'query' | 'resolve',
			context: LanguageCodeActionRequest,
			signal: CancellationToken,
			action: stanza.CodeAction,
		): Promise<stanza.CodeAction> => {
			return new Promise((resolve, reject) => codeActionRequests.push({
				state: {
					phase: requestPhase,
					languageId: context.languageId,
					version: context.snapshot.version,
					range: context.range.toString(),
					original: action === original,
					sameContext: context === queryContext && signal === queryContext.token,
				},
				signal,
				finish: outcome => {
					if (outcome === 'error') {
						reject(new Error('code action resolve failed'));
						return;
					}
					resolve({
						...action,
						...(outcome === 'disabled' ? { disabledReason: 'Action is unavailable' } : {}),
						edit: {
							edits: [{ resource: context.resource, versionId: context.snapshot.version + (outcome === 'stale' ? 1 : 0), textEdit: { range: context.range, text: 'result' } }]
						},
					});
				},
			}));
		};
		codeActionRegistration = stanza.languages.registerCodeActionProvider('*', {
			provideCodeActions: async (document, range, actionContext, signal) => {
				const context = { ...createLanguageFeatureRequest(document, document.getLanguageId(), signal), resource: document.uri, range, ...actionContext };
				queryContext = context;
				return { actions: phase === 'query' ? [await wait('query', context, signal, original)] : [original], ...noneDisposable };
			},
			resolveCodeAction: (action, token) => wait('resolve', queryContext, token, action),
		});
	},
	readCodeActionRequests: () => codeActionRequests.map(request => ({ ...request.state, aborted: request.signal.isCancellationRequested })),
	finishCodeActionRequest: async (index, outcome) => {
		codeActionRequests[index]!.finish(outcome);
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	},
	changeCodeActionState: reason => {
		if (reason === 'text') callerEditor.setValue('changed');
		if (reason === 'selection') callerEditor.setPosition(new stanza.Position(1, 2));
		if (reason === 'language') callerModel.setLanguage('typescript');
		if (reason === 'provider') codeActionRegistration?.dispose();
		if (reason === 'readonly') callerEditor.updateOptions({ readOnly: true });
		if (reason === 'model') callerEditor.setModel(ownedModel);
		if (reason === 'contribution') callerEditor.getContribution('editor.contrib.codeActionController')!.dispose();
		if (reason === 'dispose') callerEditor.dispose();
	},
	prepareInlayRequests: () => {
		inlayRegistration?.dispose();
		callerEditor.setValue('call(value)');
		callerEditor.focus();
		inlayRegistration = stanza.languages.registerInlayHintsProvider('*', {
			provideInlayHints: (document, range, signal) => {
				if (document !== callerModel) return { hints: [], ...noneDisposable };
				return new Promise(resolve => inlayRequests.push({
					text: document.getValue(),
					languageId: document.getLanguageId(),
					resource: document.uri?.toString(),
					range: range.toString(),
					signal,
					resolve: hints => resolve({ hints, ...noneDisposable }),
				}));
			},
		});
	},
	readInlayRequests: () => inlayRequests.map(({ resolve: _resolve, signal, ...request }) => ({ ...request, aborted: signal.isCancellationRequested })),
	finishInlayRequest: async (index, label, padding) => {
		inlayRequests[index]!.resolve([{ position: new stanza.Position(1, 6), label, tooltip: 'inlay detail', ...padding }]);
		await Promise.resolve();
		await Promise.resolve();
	},
	changeInlayState: reason => {
		if (reason === 'shrink') callerEditor.setValue('');
		if (reason === 'text') {
			callerEditor.executeEdits('test.inlay', [{ range: new stanza.Range(1, 1, 1, 1), text: 'a' }]);
			callerEditor.executeEdits('test.inlay', [{ range: new stanza.Range(1, 1, 1, 1), text: 'b' }]);
		}
		if (reason === 'language') callerModel.setLanguage('typescript');
		if (reason === 'provider') inlayRegistration?.dispose();
		if (reason === 'off' || reason === 'on') callerEditor.updateOptions({ inlayHints: { enabled: reason } });
		if (reason === 'contribution') callerEditor.getContribution('editor.contrib.inlayHints')!.dispose();
		if (reason === 'model') callerEditor.setModel(ownedModel);
		if (reason === 'dispose') callerEditor.dispose();
		if (reason === 'layout') callerEditor.layout({ width: 340, height: 220 });
	},
	addBrokenInlayProvider: () => {
		brokenInlayRegistration = stanza.languages.registerInlayHintsProvider('*', {
			provideInlayHints: () => { throw new Error('inlay provider failed'); },
		});
	},
	prepareLinks: () => {
		openedLinks.length = 0;
		callerEditor.setValue('https://example.test/path');
	},
	readOpenedLinks: () => [...openedLinks],
	readLinkAtCursor: () => LinkDetector.get(callerEditor)?.getLinkOccurrence(callerEditor.getPosition())?.target,
	setSemanticProvider: tokenType => {
		semanticRegistration?.dispose();
		semanticRegistration = undefined;
		if (tokenType === null) return;
		semanticRegistration = stanza.languages.registerDocumentSemanticTokensProvider('plaintext', {
			getLegend: () => ({ tokenTypes: [tokenType], tokenModifiers: ['readonly'] }),
			releaseDocumentSemanticTokens() { },
			provideDocumentSemanticTokens: model => model === callerModel ? { data: new Uint32Array([0, 0, 6, 0, 1]) } : undefined,
		});
	},
	prepareLanguageWorkers: () => {
		callerModel.setLanguage('typescript');
		callerEditor.setValue('const alphabet = 1;\nconst alpha = (\nal');
		callerEditor.setPosition(new stanza.Position(3, 3));
		callerEditor.focus();
	},
	readLanguageWorkers: () => {
		if (!(callerModel instanceof stanza.TextModel)) throw new Error('Expected the standalone text model');
		return {
			tokens: callerModel.tokenization.getLanguageTokens(0).map(token => token.tokenType),
			diagnostics: callerModel.diagnostics.results.result?.value.diagnostics.map(diagnostic => diagnostic.message) ?? [],
			current: callerModel.tokenization.modelVersion === callerModel.version,
		};
	},
	prepareBracketCompletion: (value, insertText, column, tokenType, completeBracketPairs, replaceLength = 0) => {
		inlineRegistration?.dispose();
		inlineBracketResources.clear();
		callerEditor.setValue(value);
		callerModel.setLanguage('typescript');
		callerEditor.setPosition(new stanza.Position(1, column));
		if (tokenType !== 'unavailable') {
			inlineBracketResources.add(stanza.languages.registerSyntaxProvider({
				id: 'inline-bracket-test', languageIds: ['typescript'], tokenPriority: 100,
				provideTokens: () => ({ tokens: [] }),
				provideTokensForLines: request => ({
					tokens: request.tokenize.lines.flatMap((line, index) => line.length ? [{
						range: new stanza.Range(index + 1, 1, index + 1, line.length + 1), tokenType, modifiers: [],
					}] : [])
				}),
			}));
		}
		inlineRegistration = stanza.languages.registerInlineCompletionsProvider('typescript', {
			provideInlineCompletions: () => ({ items: [{
				insertText, completeBracketPairs, range: new stanza.Range(1, column, 1, column + replaceLength),
				additionalTextEdits: [{ range: new stanza.Range(1, 1, 1, 1), text: '/* accepted */ ' }],
			}] })
		});
		callerEditor.focus();
	},
	prepareInlineEdit: async () => {
		inlineRegistration?.dispose();
		callerEditor.setValue('one' + '\n'.repeat(40) + 'old');
		callerEditor.setPosition(new stanza.Position(1, 1));
		callerEditor.focus();
		inlineRegistration = stanza.languages.registerInlineCompletionsProvider('*', {
			provideInlineCompletions: (_model, _position, context) => context.includeInlineCompletions
				? ({ items: [{ isInlineEdit: true, range: new stanza.Range(41, 1, 41, 4), insertText: 'new' }] })
				: ({ items: [{ isInlineEdit: true, range: new stanza.Range(1, 1, 1, 4), insertText: 'two' }] }),
		});
		await InlineCompletionsController.get(callerEditor)!.trigger();
	},
	prepareInlineRequests: () => {
		inlineRegistration?.dispose();
		inlineRequests.length = 0;
		callerEditor.setValue('');
		callerEditor.focus();
		inlineRegistration = stanza.languages.registerInlineCompletionsProvider('*', {
			provideInlineCompletions: async (model, _position, context, token) => {
				await new Promise<void>(resolve => inlineRequests.push({
					kind: context.triggerKind === stanza.InlineCompletionTriggerKind.Automatic ? 'automatic' : 'explicit',
					text: model.getValue(),
					languageId: model.getLanguageId(),
					token,
					resolve,
				}));
				return { items: [{ insertText: ' suggestion' }] };
			},
		});
	},
	readInlineRequests: () => {
		const service = StandaloneServices.get(ILanguageFeatureDebounceService);
		const other = ownedEditor.invokeWithinContext(accessor => accessor.get(ILanguageFeatureDebounceService));
		const features = StandaloneServices.get(ILanguageFeaturesService);
		return {
			requests: inlineRequests.map(request => ({ kind: request.kind, text: request.text, languageId: request.languageId, aborted: request.token.isCancellationRequested })),
			delay: service.for(features.inlineCompletionsProvider, 'Inline completions', { min: 50, max: 500 }).get(callerModel),
			shared: service === other,
		};
	},
	finishInlineRequest: async index => {
		inlineRequests[index]!.resolve();
		await Promise.resolve();
		await Promise.resolve();
	},
	cancelInlineRequests: reason => {
		if (reason === 'position') callerEditor.setPosition(new stanza.Position(1, 1));
		if (reason === 'provider') inlineRegistration?.dispose();
		if (reason === 'snooze') callerEditor.invokeWithinContext(accessor => accessor.get(IInlineCompletionsService)).snooze(10_000);
		if (reason === 'blur') ownedEditor.focus();
		if (reason === 'language') callerModel.setLanguage('typescript');
		if (reason === 'dispose') callerEditor.dispose();
		if (reason === 'model') callerEditor.setModel(ownedEditor.getModel());
	},
	runSharedInlineSnooze: async () => {
		const service = callerEditor.invokeWithinContext(accessor => accessor.get(IInlineCompletionsService));
		const other = ownedEditor.invokeWithinContext(accessor => accessor.get(IInlineCompletionsService));
		let calls = 0;
		using provider = stanza.languages.registerInlineCompletionsProvider('*', {
			provideInlineCompletions: () => {
				calls++;
				return { items: [{ insertText: ' suggestion' }] };
			},
		});
		const trigger = (editor: ICodeEditor): Promise<void> => InlineCompletionsController.get(editor)!.trigger();
		const visible = async (): Promise<number> => {
			await new Promise(resolve => requestAnimationFrame(resolve));
			return document.querySelectorAll('.stanza-editor-inline-completion:not([hidden])').length;
		};
		try {
			await trigger(callerEditor);
			await trigger(ownedEditor);
			const visibleBefore = await visible();
			service.snooze(10_000);
			const visibleAfter = await visible();
			const previousCalls = calls;
			await trigger(callerEditor);
			await trigger(ownedEditor);
			const callsWhilePaused = calls - previousCalls;
			ownedEditor.dispose();
			const pausedAfterDispose = service.isSnoozing();
			service.cancelSnooze();
			await trigger(callerEditor);
			return { shared: service === other, visibleBefore, visibleAfter, callsWhilePaused, pausedAfterDispose, resumed: await visible() === 1 };
		} finally {
			service.cancelSnooze();
		}
	},
	runEmptyWordPattern: () => {
		using configuration = stanza.languages.setLanguageConfiguration('plaintext', { wordPattern: /foo|a*/gu });
		callerEditor.setValue('😀 foo');
		return callerModel.getWordAtPosition(new stanza.Position(1, 4));
	},
	runDisposedLanguageRequest: async kind => {
		const features = callerEditor.invokeWithinContext(accessor => accessor.get(ILanguageFeaturesService));
		let calls = 0;
		let signal: CancellationToken | undefined;
		let release!: () => void;
		let started!: () => void;
		const pending = new Promise<void>(resolve => { release = resolve; });
		const ready = new Promise<void>(resolve => { started = resolve; });
		const wait = async (requestSignal: CancellationToken): Promise<void> => {
			calls++;
			signal = requestSignal;
			started();
			await pending;
		};
		using provider = kind === 'codeAction'
			? features.codeActionProvider.register('plaintext', { provideCodeActions: async (document, range, context, signal) => { await wait(signal); return { actions: [], ...noneDisposable }; } })
			: kind === 'rename'
				? features.renameProvider.register('plaintext', {
					resolveRenameLocation: async (document, position, signal) => { await wait(signal); return undefined; },
					provideRenameEdits: () => ({ edits: [] }),
				})
				: features.signatureHelpProvider.register('plaintext', { signatureHelpTriggerCharacters: ['('], provideSignatureHelp: async (document, position, signal, context) => { await wait(signal); return undefined; } });
		try {
			callerEditor.focus();
			const hints = kind === 'parameterHints' || kind === 'queuedParameterHints' ? callerEditor.getContribution('editor.controller.parameterHints') : undefined;
			if (kind === 'queuedParameterHints') {
				callerEditor.executeEdits('test', [{ range: new stanza.Range(1, 1, 1, 1), text: '(' }]);
			} else {
				const key = kind === 'rename' ? 'F2' : kind === 'codeAction' ? '.' : ' ';
				callerContainer.querySelector('.stanza-editor-input')!.dispatchEvent(new KeyboardEvent('keydown', {
					key, ctrlKey: kind !== 'rename', shiftKey: kind === 'parameterHints', bubbles: true, cancelable: true,
				}));
				await ready;
			}
			hints?.dispose();
			const aborted = signal?.isCancellationRequested ?? false;
			if (!hints) callerEditor.dispose();
			release();
			await new Promise<void>(resolve => setTimeout(resolve, 0));
			return { calls, aborted: hints ? aborted : signal?.isCancellationRequested ?? false };
		} finally {
			release();
		}
	},
	runFormatterChoice: async outcome => {
		const language = callerModel.getLanguageId();
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		callerEditor.setValue('alpha');
		callerEditor.setPosition(new stanza.Position(1, 1));
		const calls: string[] = [];
		const modes: number[] = [];
		const errors: string[] = [];
		const selected = stanza.languages.registerDocumentFormattingEditProvider('*', {
			provideDocumentFormattingEdits: model => {
				calls.push('selected');
				if (outcome === 'languageResult') callerModel.setLanguage('typescript');
				if (outcome === 'error') throw new Error('formatter failed');
				return outcome === 'empty' ? [] : [{ range: model.getFullModelRange(), text: 'SELECTED' }];
			},
		});
		const other = stanza.languages.registerDocumentFormattingEditProvider('*', {
			provideDocumentFormattingEdits: model => { calls.push('other'); return [{ range: model.getFullModelRange(), text: 'OTHER' }]; },
		});
		let choosing!: () => void;
		const started = new Promise<void>(resolve => { choosing = resolve; });
		const selector = FormattingConflicts.setFormatterSelector(async (providers, _model, mode, kind) => {
			if (kind !== FormattingKind.File) throw new Error('Unexpected formatting kind');
			modes.push(mode);
			choosing();
			if (outcome === 'cancel') return new Promise(() => { });
			if (outcome === 'languageChoice') await gate;
			return outcome === 'decline' ? undefined : providers[1];
		});
		try {
			const request = callerEditor.invokeWithinContext(accessor => formatEditor(
				callerEditor, accessor.get(ILanguageFeaturesService), accessor.get(IVersionedEditorWorkerClient),
				FormattingKind.File, outcome === 'silent' ? FormattingMode.Silent : FormattingMode.Explicit,
			)).catch(error => { errors.push((error as Error).message); });
			await started;
			if (outcome === 'cancel') callerEditor.setPosition(new stanza.Position(1, 3));
			if (outcome === 'languageChoice') callerModel.setLanguage('typescript');
			release();
			await request;
			return { value: callerEditor.getValue(), calls, modes, errors };
		} finally {
			selector.dispose();
			callerModel.setLanguage(language);
			other.dispose();
			selected.dispose();
		}
	},
	runOverlappingFormatting: async cancel => {
		callerEditor.setValue('alpha\nbeta\ngamma');
		callerEditor.setSelections([new stanza.Selection(1, 1, 1, 6), new stanza.Selection(3, 1, 3, 6)]);
		callerEditor.focus();
		const ranges: string[] = [];
		let cancelled = false;
		const provider = stanza.languages.registerDocumentRangeFormattingEditProvider('*', {
			provideDocumentRangeFormattingEdits: (model, range, _options, token) => {
				ranges.push(range.toString());
				if (range.startLineNumber !== range.endLineNumber) {
					if (cancel) {
						callerEditor.setSelections([new stanza.Selection(1, 1, 1, 6), new stanza.Selection(3, 2, 3, 6)]);
						cancelled = token.isCancellationRequested;
						return new Promise(() => { });
					}
					return [{ range, text: model.getValueInRange(range).toUpperCase() }];
				}
				return [{ range: model.getFullModelRange(), text: 'discard me', eol: EndOfLineSequence.CRLF }];
			},
		});
		try {
			await window.ashStandaloneIntegration.runLineAction('editor.action.formatSelection');
			return { value: callerEditor.getValue(), ranges, cancelled };
		} finally {
			provider.dispose();
		}
	},
	runSelectionFormatting: async mode => {
		callerEditor.setValue('alpha\nbeta\ngamma');
		callerEditor.setSelections(mode === 'empty'
			? [new stanza.Selection(2, 3, 2, 3)]
			: [new stanza.Selection(1, 1, 1, 6), new stanza.Selection(3, 1, 3, 6)]);
		callerEditor.focus();
		const ranges: string[] = [];
		let token: CancellationToken | undefined;
		let release!: () => void;
		const ready = new Promise<void>(resolve => { release = resolve; });
		let providerStarted!: () => void;
		const enteredProvider = new Promise<void>(resolve => { providerStarted = resolve; });
		const provide = async (selected: Range[], receivedToken: CancellationToken) => {
			token = receivedToken;
			ranges.push(...selected.map(range => range.toString()));
			providerStarted();
			if (mode === 'cancel') await ready;
			return selected.map(range => ({ range, text: callerModel.getValueInRange(range).toUpperCase() }));
		};
		const provider = stanza.languages.registerDocumentRangeFormattingEditProvider('*', {
			provideDocumentRangeFormattingEdits: (_model, range, _options, token) => provide([range], token),
			...(mode === 'single' ? {} : {
				provideDocumentRangesFormattingEdits: (_model: ITextModel, ranges: Range[], _options: { tabSize: number; insertSpaces: boolean; }, token: CancellationToken) => provide(ranges, token),
			}),
		});
		try {
			if (mode === 'readonly') callerEditor.updateOptions({ readOnly: true });
			const request = window.ashStandaloneIntegration.runLineAction('editor.action.formatSelection');
			if (mode === 'cancel') {
				await enteredProvider;
				// Change the anchor while keeping the primary caret at the same position.
				callerEditor.setSelection(new stanza.Selection(1, 2, 1, 6));
			}
			release();
			await request;
			return { value: callerEditor.getValue(), ranges, cancelled: token?.isCancellationRequested ?? false };
		} finally {
			provider.dispose();
			callerEditor.updateOptions({ readOnly: false });
		}
	},
	prepareProductFormatting: mode => {
		productFormattingResources.clear();
		callerEditor.setValue('alpha');
		callerEditor.setPosition(new stanza.Position(1, 6));
		callerEditor.updateOptions({ formatOnType: mode === 'type' });
		callerEditor.focus();
		if (mode === 'type') {
			productFormattingResources.add(stanza.languages.registerOnTypeFormattingEditProvider('*', {
				autoFormatTriggerCharacters: [';', '\n'],
				provideOnTypeFormattingEdits: model => [{ range: model.getFullModelRange(), text: model.getValue().toUpperCase() }],
			}));
		} else {
			productFormattingResources.add(StandaloneServices.get(IInstantiationService).createInstance(DefaultFormatter));
			for (const [id, text] of [['First', 'FIRST'], ['Second', 'SECOND']]) {
				productFormattingResources.add(stanza.languages.registerDocumentFormattingEditProvider('*', {
					extensionId: new ExtensionIdentifier(`fixture.${id}`), displayName: `${id} formatter`,
					provideDocumentFormattingEdits: model => [{ range: model.getFullModelRange(), text }],
				}));
			}
		}
	},
	prepareDeferredFormatting: () => {
		formattingProvider?.dispose();
		deferredFormatting = [];
		callerEditor.setValue('alpha');
		callerEditor.setPosition(new stanza.Position(1, 1));
		callerEditor.focus();
		formattingProvider = stanza.languages.registerDocumentFormattingEditProvider('*', {
			provideDocumentFormattingEdits: async (_model, _options, token) => {
				await new Promise<void>(resolve => deferredFormatting.push({ token, resolve }));
				return [{ range: new stanza.Range(1, 1, 1, 6), text: 'ALPHA' }];
			},
		});
	},
	readDeferredFormatting: () => ({ aborted: deferredFormatting.map(request => request.token.isCancellationRequested), value: callerEditor.getValue() }),
	finishDeferredFormatting: () => { for (const request of deferredFormatting) request.resolve(); },
	readEOL: () => callerEditor.getModel()!.getEOL(),
	runUnicodeFormatting: async (original, formatted) => {
		callerEditor.setValue(original);
		callerEditor.focus();
		const provider = stanza.languages.registerDocumentFormattingEditProvider('*', {
			provideDocumentFormattingEdits: () => [{ range: callerModel.getFullModelRange(), text: formatted }],
		});
		try {
			await window.ashStandaloneIntegration.runLineAction('editor.action.formatDocument');
			return callerEditor.getValue();
		} finally {
			provider.dispose();
		}
	},
	runFormatting: async change => {
		callerEditor.setValue('alpha');
		callerEditor.setPosition(new stanza.Position(1, 1));
		callerEditor.focus();
		let release!: () => void;
		const ready = new Promise<void>(resolve => { release = resolve; });
		const provideEdits = async () => {
			await ready;
			return [{ range: new stanza.Range(1, 1, 1, 6), text: change === 'eol' ? 'alpha' : 'ALPHA', ...(change === 'eol' ? { eol: EndOfLineSequence.CRLF } : {}) }];
		};
		const provider = change === 'range'
			? stanza.languages.registerDocumentRangeFormattingEditProvider('*', { provideDocumentRangeFormattingEdits: provideEdits })
			: stanza.languages.registerDocumentFormattingEditProvider('*', { provideDocumentFormattingEdits: provideEdits });
		try {
			const formatting = window.ashStandaloneIntegration.runLineAction('editor.action.formatDocument');
			if (change === 'position' || change === 'returnPosition') callerEditor.setPosition(new stanza.Position(1, 3));
			if (change === 'returnPosition') callerEditor.setPosition(new stanza.Position(1, 1));
			if (change === 'model') callerEditor.setModel(ownedModel);
			if (change === 'readonly') callerEditor.updateOptions({ readOnly: true });
			release();
			await formatting;
			return change === 'eol' ? callerEditor.getModel()!.getEOL() : callerEditor.getValue();
		} finally {
			provider.dispose();
			callerEditor.updateOptions({ readOnly: false });
			if (change === 'model') callerEditor.setModel(callerModel);
		}
	},
	prepareLineComment: options => {
		window.ashStandaloneIntegration.prepareLineCopy();
		callerModel.setLanguage(options?.languageId ?? 'typescript');
		callerEditor.updateOptions({ comments: { insertSpace: options?.insertSpace ?? true, ignoreEmptyLines: options?.ignoreEmptyLines ?? true }, readOnly: options?.readOnly ?? false });
		if (options?.value !== undefined) {
			callerEditor.setValue(options.value);
			callerEditor.setSelection(callerModel.getFullModelRange());
		}
	},
	prepareLineCopy: emptyTail => {
		callerEditor.setValue(emptyTail ? 'head\ntail\n' : 'alpha\nbeta\ngamma');
		callerEditor.setSelections(emptyTail
			? [new stanza.Selection(3, 1, 3, 1), new stanza.Selection(2, 3, 2, 1)]
			: [new stanza.Selection(3, 4, 3, 2), new stanza.Selection(1, 2, 1, 2)]);
		callerEditor.focus();
	},
	prepareBrackets: (value, columns, readOnly = false) => {
		callerEditor.updateOptions({ readOnly: false });
		callerEditor.setValue(value);
		callerModel.setLanguage('typescript');
		callerEditor.setSelections(columns.map(column => Array.isArray(column) ? new stanza.Selection(1, column[0], 1, column[1]) : new stanza.Selection(1, column, 1, column)));
		callerEditor.updateOptions({ readOnly });
		callerEditor.focus();
	},
	configureBracketColors: (enabled, independent) => {
		callerModel.updateOptions({ bracketColorizationOptions: { enabled: true, independentColorPoolPerBracketType: independent } });
		callerEditor.updateOptions({ bracketPairColorization: { enabled }, guides: { bracketPairs: true } });
	},
	setBracketTheme: (scheme, colors) => {
		stanza.editor.defineNamedTheme('bracket-test', {
			label: 'Bracket test',
			colorScheme: stanza.ColorScheme[scheme],
			colors: colors && Object.fromEntries(colors.map((color, index) => [`editorBracketHighlight.foreground${index + 1}`, color])),
		});
		stanza.editor.setTheme('bracket-test');
	},
	prepareBracketToken: () => {
		bracketTokenRegistration?.dispose();
		bracketTokenRegistration = stanza.languages.registerSyntaxProvider({
			id: 'bracket-color-test',
			languageIds: ['typescript'],
			provideTokens: request => ({
				tokens: [{
					range: new stanza.Range(1, 1, 1, request.snapshot.getText().length + 1),
					tokenType: 'other', modifiers: [], presentation: { foreground: '#123456', fontStyle: ['bold'] },
				}]
			}),
		});
	},
	getControl: () => callerEditor,
	prepareGuides: value => {
		callerEditor.setValue(value);
		callerModel.setLanguage('typescript');
		callerModel.updateOptions({ tabSize: 4, indentSize: 2, bracketColorizationOptions: { enabled: true, independentColorPoolPerBracketType: false } });
		callerEditor.updateOptions({
			lineHeight: 20,
			wordWrap: 'off',
			guides: { indentation: true, highlightActiveIndentation: 'always', bracketPairs: true, bracketPairsHorizontal: true, highlightActiveBracketPair: true },
		});
		callerEditor.setPosition(new stanza.Position(1, 1));
		callerEditor.focus();
	},
	configureGuides: options => callerEditor.updateOptions(options),
	setGuideTheme: (scheme, colors) => {
		stanza.editor.defineNamedTheme('guide-test', { label: 'Guide test', colorScheme: stanza.ColorScheme[scheme], colors });
		stanza.editor.setTheme('guide-test');
	},
	prepareLineJoin: () => {
		callerEditor.setValue('😀 one\r\n  two\r\nkeep\r\n三\r\n  four');
		callerEditor.setSelections([new stanza.Selection(4, 2, 4, 2), new stanza.Selection(1, 3, 1, 3)]);
		callerEditor.focus();
	},
	prepareMulticursor: () => {
		callerEditor.setValue('alpha\nbeta');
		callerEditor.setSelection(new stanza.Selection(1, 1, 2, 5));
		callerEditor.focus();
	},
	runEditorActivity: async () => {
		const editors = StandaloneServices.get(ICodeEditorService);
		const outside = document.createElement('button');
		const container = document.createElement('div');
		document.body.append(outside, container);
		callerEditor.focus();
		ownedEditor.focus();
		callerEditor.focus();
		const third = stanza.editor.create(container, { value: 'third' });
		try {
			outside.focus();
			await new Promise(resolve => setTimeout(resolve, 0));
			const creationPreservesActive = editors.getActiveCodeEditor() === callerEditor;
			callerEditor.setModel(null);
			callerEditor.setModel(callerModel);
			callerEditor.focus();
			outside.focus();
			await new Promise(resolve => setTimeout(resolve, 0));
			const switchPreservesActive = editors.getActiveCodeEditor() === callerEditor;
			callerEditor.dispose();
			const removalRestoresRecent = editors.getActiveCodeEditor() === ownedEditor;
			editors.removeCodeEditor(ownedEditor);
			ownedEditor.focus();
			const removedEditorIgnored = editors.getActiveCodeEditor() === third;
			return [creationPreservesActive, switchPreservesActive, removalRestoresRecent, removedEditorIgnored];
		} finally {
			third.dispose();
			container.remove();
			outside.remove();
		}
	},
	prepareStandaloneCommands: () => {
		standaloneCommands.clear();
		standaloneCommandCalls.length = 0;
		standaloneCommands.add(stanza.editor.addCommand({
			id: 'test.standalone.command',
			run: () => { standaloneCommandCalls.push('key'); },
		}));
		standaloneCommands.add(stanza.editor.registerCommand('test.standalone.alias', (_accessor, value) => {
			standaloneCommandCalls.push(`alias:${String(value)}`);
			return String(value);
		}));
		standaloneCommands.add(stanza.editor.addKeybindingRule({
			command: 'test.standalone.command',
			keybinding: stanza.KeyCode.F8,
		}));
	},
	prepareDynamicKeybindings: () => {
		callerEditor.invokeWithinContext(accessor => {
			const context = accessor.get(IContextKeyService);
			context.setContext('test.language', 'typescript');
			context.setContext('test.languages', ['typescript', 'rust']);
			context.setContext('test.count', '2');
			context.setContext('test.path', 'readme.md');
		});
		standaloneCommands.add(stanza.editor.addKeybindingRules([
			{ keybinding: stanza.KeyCode.F7, command: 'test.standalone.alias', commandArgs: 'batch', when: String.raw`editorTextFocus && test.dynamicEnabled && test.language in test.languages && test.count >= 2 && test.path =~ /\.md$/ && true` },
			{ keybinding: stanza.KeyCode.F8, command: null, when: 'editorTextFocus && test.dynamicEnabled' },
		]));
		standaloneCommands.add(stanza.editor.addKeybindingRule({ keybinding: stanza.KeyCode.F5, command: 'test.standalone.alias', commandArgs: 'single' }));
	},
	setDynamicKeybindingContext: enabled => callerEditor.invokeWithinContext(accessor => accessor.get(IContextKeyService).setContext('test.dynamicEnabled', enabled)),
	prepareStandaloneAction: () => {
		standaloneAction.clear();
		standaloneActionCalls.length = 0;
		standaloneAction.add(stanza.editor.addEditorAction({
			id: 'test.standalone.action', label: 'Standalone test action',
			precondition: 'test.dynamicEnabled',
			keybindings: [stanza.KeyCode.F6],
			keybindingContext: 'editorTextFocus',
			contextMenuGroupId: '1_modification', contextMenuOrder: 1,
			run: (editor, ...args) => { standaloneActionCalls.push(`${editor === callerEditor ? 'caller' : 'owned'}:${String(args[0] ?? 'key')}`); },
		}));
	},
	readStandaloneAction: () => ({
		calls: [...standaloneActionCalls],
		available: callerEditor.getAction('test.standalone.action') !== null,
		menu: MenusRegistry.getMenuItems(MenuId.EditorContext).some(item => 'command' in item && item.command.id === 'test.standalone.action'),
		registered: CommandsRegistry.hasCommand('test.standalone.action'),
	}),
	runStandaloneAction: async value => { await callerEditor.getAction('test.standalone.action')?.run(value); },
	runStandaloneActionCommand: async value => { await StandaloneServices.get(ICommandService).executeCommand('test.standalone.action', value); },
	releaseStandaloneAction: () => standaloneAction.clear(),
	runStandaloneCommand: value => StandaloneServices.get(ICommandService).executeCommand<string>('test.standalone.alias', value),
	readStandaloneCommands: () => ({
		calls: [...standaloneCommandCalls],
		registered: CommandsRegistry.hasCommand('test.standalone.command') && CommandsRegistry.hasCommand('test.standalone.alias'),
	}),
	releaseStandaloneCommands: () => standaloneCommands.clear(),
	runHistoryCommands: async useAlias => {
		const services = StandaloneServices.get(IInstantiationService);
		const outside = document.createElement('button');
		document.body.append(outside);
		callerEditor.setValue('alpha');
		ownedEditor.setValue('bravo');
		callerEditor.focus();
		callerEditor.executeEdits('test', [{ range: new stanza.Range(1, 6, 1, 6), text: '!' }]);
		callerEditor.pushUndoStop();
		const values: string[] = [];
		const run = async (operation: 'undo' | 'redo'): Promise<void> => {
			const command = CommandsRegistry.getCommand(useAlias ? `default:${operation}` : operation)!;
			await services.invokeFunction(accessor => command(accessor));
			values.push(`${callerEditor.getValue()}|${ownedEditor.getValue()}`);
		};
		try {
			await run('undo');
			callerEditor.updateOptions({ readOnly: true });
			await run('redo');
			callerEditor.updateOptions({ readOnly: false });
			outside.focus();
			await new Promise(resolve => setTimeout(resolve, 0));
			await run('redo');
			callerEditor.updateOptions({ readOnly: true });
			await run('undo');
			callerEditor.updateOptions({ readOnly: false });
			openFindReplace();
			callerEditor.getDomNode()!.querySelector<HTMLInputElement>('input[aria-label="Find"]')!.focus();
			await run('undo');
			callerEditor.focus();
			await run('undo');
			return values;
		} finally {
			callerEditor.updateOptions({ readOnly: false });
			outside.remove();
		}
	},
	prepareInputHistory: input => {
		callerEditor.setValue('alpha');
		ownedEditor.setValue('bravo');
		callerEditor.focus();
		callerEditor.executeEdits('test', [{ range: new stanza.Range(1, 6, 1, 6), text: '!' }]);
		callerEditor.pushUndoStop();
		// Replacement controls are only available in writable editors.
		callerEditor.updateOptions({ readOnly: input === 'Find' });
		openFindReplace();
	},
	runInputHistoryCommand: async id => {
		const command = CommandsRegistry.getCommand(id)!;
		await StandaloneServices.get(IInstantiationService).invokeFunction(accessor => command(accessor));
		return [callerEditor.getValue(), ownedEditor.getValue()];
	},
	runSelectAllCommand: async () => {
		const services = StandaloneServices.get(IInstantiationService);
		const command = CommandsRegistry.getCommand('editor.action.selectAll')!;
		const outside = document.createElement('button');
		document.body.append(outside);
		callerEditor.setValue('one\ntwo');
		ownedEditor.setValue('other');
		ownedEditor.setPosition({ lineNumber: 1, column: 2 });
		callerEditor.focus();
		const selections: string[] = [];
		const run = async (): Promise<void> => {
			await services.invokeFunction(accessor => command(accessor));
			selections.push(`${callerEditor.getSelection()}|${ownedEditor.getSelection()}`);
		};
		try {
			await run();
			callerEditor.setPosition({ lineNumber: 1, column: 2 });
			callerEditor.updateOptions({ readOnly: true });
			outside.focus();
			await new Promise(resolve => setTimeout(resolve, 0));
			await run();
			callerEditor.setPosition({ lineNumber: 1, column: 2 });
			openFindReplace();
			const input = callerEditor.getDomNode()!.querySelector<HTMLInputElement>('input[aria-label="Find"]')!;
			input.value = 'needle';
			input.focus();
			input.setSelectionRange(2, 2);
			await run();
			return { selections, inputSelection: input.value.slice(input.selectionStart!, input.selectionEnd!) };
		} finally {
			callerEditor.updateOptions({ readOnly: false });
			outside.remove();
		}
	},
	runFocusRouting: async () => {
		callerEditor.setValue('alpha');
		ownedEditor.setValue('bravo');
		const outside = document.createElement('button');
		outside.textContent = 'Editor action';
		document.body.append(outside);
		outside.focus();
		await new Promise(resolve => setTimeout(resolve, 0));
		using listeners = new DisposableStore();
		const events: string[] = [];
		listeners.add(callerEditor.onDidFocusEditorWidget(() => events.push('focus')));
		listeners.add(callerEditor.onDidBlurEditorWidget(() => events.push('blur')));
		const observed = observableCodeEditor(callerEditor);
		const states: { stage: string; text: boolean; widget: boolean; observedText: boolean; observedWidget: boolean; contextText: boolean; contextWidget: boolean; widgetEvents: string; }[] = [];
		const read = (stage: string): void => {
			const context = callerEditor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
			states.push({
				stage, text: callerEditor.hasTextFocus(), widget: callerEditor.hasWidgetFocus(),
				observedText: observed.isTextFocused.get(), observedWidget: observed.isFocused.get(),
				contextText: context.getValue<boolean>('editorTextFocus') ?? false,
				contextWidget: context.getValue<boolean>('editorFocus') ?? false,
				widgetEvents: events.join(','),
			});
		};
		try {
			callerEditor.focus();
			read('text');
			openFindReplace();
			await new Promise(resolve => setTimeout(resolve, 0));
			read('find');
			callerEditor.getDomNode()!.querySelector<HTMLInputElement>('input[aria-label="Replace"]')!.focus();
			await new Promise(resolve => setTimeout(resolve, 0));
			read('replace');
			outside.focus();
			await new Promise(resolve => setTimeout(resolve, 0));
			read('outside');
			const services = StandaloneServices.get(IInstantiationService);
			const editors = services.get(ICodeEditorService);
			const activeAfterBlur = editors.getActiveCodeEditor() === callerEditor;
			const action = [...EditorExtensionsRegistry.getEditorActions()].find(action => action.id === 'editor.action.copyLinesDownAction');
			if (!action) throw new Error('Copy line action is unavailable');
			await services.invokeFunction(accessor => action.runCommand(accessor, undefined));
			const values = [callerEditor.getValue(), ownedEditor.getValue()];
			callerEditor.dispose();
			await new Promise(resolve => setTimeout(resolve, 0));
			return { states, events, activeAfterBlur, values, activeAfterDispose: editors.getActiveCodeEditor() === ownedEditor };
		} finally {
			outside.remove();
		}
	},
	runDeferredRichCopy: async fail => {
		callerEditor.setValue('const value = 1;');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		callerEditor.updateOptions({ copyWithSyntaxHighlighting: false });
		callerEditor.focus();
		const clipboard = callerEditor.invokeWithinContext(accessor => accessor.get(IClipboardService));
		const writeText = clipboard.writeText;
		const execCommand = document.execCommand;
		let finishTransfer!: () => void;
		const transfer = new Promise<void>(resolve => { finishTransfer = resolve; });
		let writtenText = '';
		clipboard.writeText = async text => {
			writtenText = text;
			await transfer;
			if (fail) throw new Error('Clipboard write rejected');
		};
		document.execCommand = () => false;
		try {
			const action = [...EditorExtensionsRegistry.getEditorActions()].find(action => action.id === 'editor.action.clipboardCopyWithSyntaxHighlightingAction');
			if (!action) throw new Error('Rich copy action is unavailable');
			const completion = Promise.resolve(callerEditor.invokeWithinContext(accessor => action.runEditorCommand(accessor, callerEditor, {}))).then(() => false, () => true);
			const input = document.activeElement!;
			const pendingData = new DataTransfer();
			input.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: pendingData }));
			finishTransfer();
			const rejected = await completion;
			const finishedData = new DataTransfer();
			input.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: finishedData }));
			return { pendingHtml: pendingData.getData('text/html'), finishedHtml: finishedData.getData('text/html'), rejected, writtenText };
		} finally {
			finishTransfer();
			clipboard.writeText = writeText;
			document.execCommand = execCommand;
		}
	},
	runActiveClipboard: async (command, target) => {
		callerEditor.setValue('alpha');
		ownedEditor.setValue('bravo');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		ownedEditor.focus();
		callerEditor.focus();
		callerEditor.updateOptions({ readOnly: target === 'readonly' });
		const outside = document.createElement('button');
		document.body.append(outside);
		const clipboard = StandaloneServices.get(IClipboardService);
		const readText = clipboard.readText;
		const writeText = clipboard.writeText;
		const execCommand = document.execCommand;
		let written = '';
		let reads = 0;
		const documentCommands: string[] = [];
		clipboard.readText = async () => { reads++; return 'omega'; };
		clipboard.writeText = async text => { written = text; };
		document.execCommand = command => { documentCommands.push(command); return false; };
		try {
			if (target === 'find') {
				openFindReplace();
				callerEditor.getDomNode()!.querySelector<HTMLInputElement>('input[aria-label="Find"]')!.focus();
			} else {
				outside.focus();
			}
			await new Promise(resolve => setTimeout(resolve, 0));
			const id = { copy: 'editor.action.clipboardCopyAction', cut: 'editor.action.clipboardCutAction', paste: 'editor.action.clipboardPasteAction' }[command];
			const action = CommandsRegistry.getCommand(id)!;
			await StandaloneServices.get(IInstantiationService).invokeFunction(accessor => action(accessor));
			return { values: [callerEditor.getValue(), ownedEditor.getValue()], written, reads, focused: callerEditor.hasTextFocus(), documentCommands };
		} finally {
			clipboard.readText = readText;
			clipboard.writeText = writeText;
			document.execCommand = execCommand;
			callerEditor.updateOptions({ readOnly: false });
			outside.remove();
		}
	},
	runDeferredClipboard: async (command, change, fromOutside) => {
		callerEditor.setValue('alpha');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		callerEditor.focus();
		const outside = document.createElement('button');
		document.body.append(outside);
		if (fromOutside) outside.focus();
		const clipboard = callerEditor.invokeWithinContext(accessor => accessor.get(IClipboardService));
		const readText = clipboard.readText;
		const writeText = clipboard.writeText;
		const execCommand = document.execCommand;
		let finishTransfer!: () => void;
		const transfer = new Promise<void>(resolve => { finishTransfer = resolve; });
		clipboard.readText = async () => { await transfer; return 'omega'; };
		clipboard.writeText = async () => { await transfer; };
		if (command === 'cut') {
			document.execCommand = () => false;
		}
		try {
			const action = command === 'cut' ? CutAction : PasteAction;
			if (!action) throw new Error('Clipboard command is unavailable');
			let finished = false;
			const completion = Promise.resolve(callerEditor.invokeWithinContext(accessor => action.runCommand(accessor, undefined))).then(() => { finished = true; });
			const input = document.activeElement!;
			if (change === 'selection') {
				callerEditor.setPosition(new stanza.Position(1, 3));
				callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
			} else if (change === 'focus') {
				ownedEditor.focus();
				callerEditor.focus();
			} else if (change === 'readonly') {
				callerEditor.updateOptions({ readOnly: true });
				callerEditor.updateOptions({ readOnly: false });
			} else if (change === 'composition') {
				const target = input instanceof HTMLTextAreaElement ? input : (input as HTMLElement & { editContext?: EventTarget; }).editContext;
				if (!target) throw new Error('Composition target is unavailable');
				target.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
				target.dispatchEvent(new CompositionEvent('compositionend', { data: '' }));
			} else if (change === 'escape') {
				input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
			} else if (change === 'model') {
				callerEditor.setModel(null);
				callerEditor.setModel(callerModel);
				callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
			} else if (change === 'dispose') {
				callerEditor.dispose();
			}
			await new Promise(resolve => setTimeout(resolve, 0));
			const finishedBeforeTransfer = finished;
			finishTransfer();
			await completion;
			return { value: callerModel.getValue(), finishedBeforeTransfer };
		} finally {
			finishTransfer();
			outside.remove();
			clipboard.readText = readText;
			clipboard.writeText = writeText;
			document.execCommand = execCommand;
		}
	},
	finishPaste: async () => { await CopyPasteController.get(callerEditor)?.finishedPaste(); },
	runFilePaste: async () => {
		callerEditor.setValue('alpha');
		callerEditor.setPosition(new stanza.Position(1, 6));
		callerEditor.focus();
		let fileReads = 0;
		const file = new File(['content'], 'snippet.txt', { type: 'text/plain' });
		Object.defineProperty(file, 'text', {
			value: () => {
				fileReads += 1;
				return Promise.resolve('content');
			}
		});
		const clipboardData = new DataTransfer();
		clipboardData.items.add(file);
		const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData });

		document.activeElement!.dispatchEvent(paste);
		await CopyPasteController.get(callerEditor)?.finishedPaste();

		return { value: callerEditor.getValue(), handled: paste.defaultPrevented, fileReads };
	},
	runFileDrop: () => {
		callerEditor.setValue('alpha');
		let fileReads = 0;
		const file = new File(['content'], 'snippet.txt', { type: 'text/plain' });
		Object.defineProperty(file, 'text', {
			value: () => {
				fileReads += 1;
				return Promise.resolve('content');
			}
		});
		const dataTransfer = new DataTransfer();
		dataTransfer.items.add(file);
		const node = callerEditor.getDomNode()!;
		const bounds = node.getBoundingClientRect();
		const position = callerEditor.getScrolledVisiblePosition(new stanza.Position(1, 6))!;
		const clientX = bounds.left + position.left;
		const clientY = bounds.top + position.top + position.height / 2;
		const dragOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientX, clientY });
		const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX, clientY });

		node.dispatchEvent(dragOver);
		node.dispatchEvent(drop);

		return {
			value: callerEditor.getValue(),
			dragOverHandled: dragOver.defaultPrevented,
			dropHandled: drop.defaultPrevented,
			fileReads,
		};
	},
	runTextDrop: async enabled => {
		callerEditor.setValue('alpha');
		callerEditor.updateOptions({ dropIntoEditor: { enabled } });
		const dataTransfer = new DataTransfer();
		dataTransfer.setData('text/plain', ' dropped');
		const node = callerEditor.getDomNode()!;
		const bounds = node.getBoundingClientRect();
		const position = callerEditor.getScrolledVisiblePosition(new stanza.Position(1, 6))!;
		const clientX = bounds.left + position.left;
		const clientY = bounds.top + position.top + position.height / 2;
		const dragOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientX, clientY });
		const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX, clientY });
		try {
			const changed = enabled ? waitForCallerValue('alpha dropped') : Promise.resolve();
			node.dispatchEvent(dragOver);
			node.dispatchEvent(drop);
			await changed;
			return { value: callerEditor.getValue(), dragOverHandled: dragOver.defaultPrevented, dropHandled: drop.defaultPrevented };
		} finally {
			callerEditor.updateOptions({ dropIntoEditor: { enabled: true } });
		}
	},
	runUriPaste: async enabled => {
		callerEditor.setValue('alpha');
		callerEditor.setPosition(new stanza.Position(1, 6));
		callerEditor.updateOptions({ pasteAs: { enabled } });
		callerEditor.focus();
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/uri-list', 'https://example.test/snippet');
		const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData });
		try {
			const changed = enabled ? waitForCallerValue('alphahttps://example.test/snippet') : Promise.resolve();
			document.activeElement!.dispatchEvent(paste);
			await changed;
			return { value: callerEditor.getValue(), handled: paste.defaultPrevented };
		} finally {
			callerEditor.updateOptions({ pasteAs: { enabled: true } });
		}
	},
	pasteClipboardFile: async mime => {
		callerEditor.setValue('old');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 4));
		callerEditor.focus();
		const kind = new HierarchicalKind('file.browserTest');
		let name = '';
		let bytes: number[] = [];
		using provider = StandaloneServices.get(ILanguageFeaturesService).documentPasteEditProvider.register({
			language: callerModel.getLanguageId(), hasAccessToAllModels: true,
		}, {
			copyMimeTypes: [], pasteMimeTypes: ['files'], providedPasteEditKinds: [kind],
			async provideDocumentPasteEdits(_model, _ranges, transfer) {
				const file = transfer.get(mime)?.asFile();
				if (!file) {
					throw new Error(`Missing clipboard file for ${mime}`);
				}
				name = file.name;
				bytes = Array.from(await file.data());
				return { edits: [{ title: 'Insert Clipboard File', kind, insertText: name }], dispose() { } };
			},
		});
		await callerEditor.getAction('editor.action.pasteAs')!.run({ kind: kind.value });
		return { name, bytes, value: callerEditor.getValue() };
	},
	startPasteAsPicker: (args, plainText) => {
		callerEditor.setValue('alpha');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		callerEditor.focus();
		const clipboard = navigator.clipboard;
		const priorRead = Object.getOwnPropertyDescriptor(clipboard, 'read');
		Object.defineProperty(clipboard, 'read', {
			configurable: true,
			value: async () => [{
				types: ['text/plain', 'text/html'],
				getType: async (type: string) => new Blob([type === 'text/html' ? '<b>markup</b>' : 'plain'], { type }),
			}],
		});
		const action = callerEditor.getAction(plainText ? 'editor.action.pasteAsText' : 'editor.action.pasteAs');
		if (!action) throw new Error('Paste As action is missing');
		void action.run(args).finally(() => {
			if (priorRead) Object.defineProperty(clipboard, 'read', priorRead);
			else Reflect.deleteProperty(clipboard, 'read');
		});
	},
	runPasteProviderSelector: async () => {
		callerEditor.setValue('alpha');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		callerEditor.focus();
		const kind = new HierarchicalKind('text.browserTest');
		const features = StandaloneServices.get(ILanguageFeaturesService);
		contributionProviders.add(features.documentPasteEditProvider.register({
			language: callerModel.getLanguageId(),
			hasAccessToAllModels: true,
		}, {
			copyMimeTypes: [],
			pasteMimeTypes: ['text/plain'],
			providedPasteEditKinds: [kind],
			async provideDocumentPasteEdits() {
				return { edits: [{ title: 'Insert Browser Test Text', kind, insertText: 'CUSTOM' }], dispose() { } };
			},
		}));
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', 'plain');
		const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData });
		const changed = waitForCallerValue('CUSTOM');
		document.activeElement!.dispatchEvent(paste);
		await changed;
		return { value: callerEditor.getValue(), handled: paste.defaultPrevented };
	},
	runPasteSnippetWithAdditionalEdit: async () => {
		callerEditor.setValue('alpha');
		ownedEditor.setValue('trail');
		callerEditor.setSelection(new stanza.Selection(1, 1, 1, 6));
		callerEditor.focus();
		const kind = new HierarchicalKind('text.browserSnippet');
		const features = StandaloneServices.get(ILanguageFeaturesService);
		contributionProviders.add(features.documentPasteEditProvider.register({
			language: callerModel.getLanguageId(),
			hasAccessToAllModels: true,
		}, {
			copyMimeTypes: [],
			pasteMimeTypes: ['text/plain'],
			providedPasteEditKinds: [kind],
			async provideDocumentPasteEdits() {
				return {
					edits: [{
						title: 'Insert Browser Snippet',
						kind,
						insertText: { snippet: '${1:name}(${2:value})$0' },
						additionalEdit: { edits: [{ resource: ownedModel.uri, textEdit: { range: new stanza.Range(1, 1, 1, 6), text: 'EXTRA' } }] },
					}],
					dispose() { },
				};
			},
		}));
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', 'plain');
		const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData });
		const changed = waitForCallerValue('name(value)');
		document.activeElement!.dispatchEvent(paste);
		await changed;
		return { value: callerEditor.getValue(), otherValue: ownedEditor.getValue(), handled: paste.defaultPrevented };
	},
	runScopedActions: async () => {
		callerEditor.setValue('alpha\nbeta\ngamma');
		callerEditor.setPosition({ lineNumber: 1, column: 1 });
		callerEditor.updateOptions({ readOnly: true });
		ownedEditor.focus();
		const context = callerEditor.invokeWithinContext(accessor => accessor.get(IContextKeyService));
		const action = callerEditor.getAction('editor.action.deleteLines')!;
		const supported = [action.isSupported()];
		await action.run();
		const values = [callerEditor.getValue()];
		callerEditor.updateOptions({ readOnly: false });
		supported.push(action.isSupported());
		await action.run();
		values.push(callerEditor.getValue());
		callerEditor.setModel(null);
		await action.run();
		callerEditor.setModel(callerModel);
		await action.run();
		values.push(callerEditor.getValue());
		return {
			supported, values, otherValue: ownedEditor.getValue(),
			sameContext: context === callerEditor.invokeWithinContext(accessor => accessor.get(IContextKeyService)),
			focusRetained: ownedEditor.hasTextFocus(),
		};
	},
	runLineAction: async (id, args) => {
		const action = callerEditor.getAction(id);
		if (!action) throw new Error(`Missing editor action: ${id}`);
		await action.run(args);
	},
	prepareMoveSelectedText: () => {
		callerEditor.setValue('012345');
		callerEditor.setSelection(new stanza.Selection(1, 3, 1, 5));
		callerEditor.focus();
	},
	prepareFinalNewLine: () => {
		callerEditor.setValue('alpha');
		callerEditor.setSelection(new stanza.Selection(1, 2, 1, 4));
		callerEditor.focus();
	},
	prepareInPlaceReplace: () => {
		callerEditor.setValue('flag true');
		callerEditor.setSelection(new stanza.Selection(1, 6, 1, 10));
		callerEditor.focus();
	},
	readLineCopy: () => ({ value: callerEditor.getValue(), selections: (callerEditor.getSelections() ?? []).map(selection => selection.toString()) }),
	prepareLongLine: () => {
		callerEditor.updateOptions({ wordWrap: 'off', stopRenderingLineAfter: 8 });
		callerEditor.setValue('0123456789abcdefghij');
	},
	readLongLineLimit: () => callerEditor.getOption(EditorOption.stopRenderingLineAfter),
	updateRenderingOptions: enabled => {
		callerEditor.updateOptions({
			minimap: { enabled, side: 'left', showSlider: 'always' },
			mouseStyle: enabled ? 'copy' : 'default',
			fontSize: enabled ? 18 : 14,
			wordWrap: enabled ? 'on' : 'off',
		});
		return callerModel.getVersionId();
	},
	readFontMetrics: () => {
		FontMeasurements.clearAllFontInfos();
		const font = callerEditor.getOption(EditorOption.fontInfo);
		return {
			halfwidth: font.typicalHalfwidthCharacterWidth,
			fullwidth: font.typicalFullwidthCharacterWidth,
			space: font.spaceWidth,
			digit: font.maxDigitWidth,
		};
	},
	configureAccessibility: (hostEnabled, option) => {
		const service = StandaloneServices.get(IAccessibilityService);
		service.setAccessibilitySupport(hostEnabled ? AccessibilitySupport.Enabled : AccessibilitySupport.Disabled);
		callerEditor.updateOptions({ accessibilitySupport: option, wrappingIndent: 'indent' });
		callerEditor.focus();
		return {
			support: callerEditor.getOption(EditorOption.accessibilitySupport),
			indent: callerEditor.getOption(EditorOption.wrappingIndent),
		};
	},
	prepareLineCountConfiguration: (lines, size, content = 'line') => {
		callerEditor.setModel(null);
		callerModel.setValue(Array.from({ length: lines }, () => content).join('\n'));
		callerEditor.updateOptions({
			lineNumbersMinChars: 1,
			lineHeight: 20,
			wordWrap: 'off',
			padding: { top: 0, bottom: 0 },
			scrollBeyondLastLine: false,
			minimap: { enabled: true, size },
			folding: false,
		});
		callerEditor.setModel(callerModel);
		callerEditor.layout({ width: 400, height: 120 });
		callerEditor.setPosition(new stanza.Position(lines, callerModel.getLineMaxColumn(lines)));
		callerEditor.focus();
	},
	foldConfigurationLines: folded => {
		callerEditor._getViewModel()!.setHiddenAreas(folded ? [new stanza.Range(2, 1, callerModel.getLineCount() - 1, 1)] : []);
	},
	readLineCountConfiguration: () => ({
		lines: callerModel.getLineCount(),
		viewLines: callerEditor._getViewModel()!.getLineCount(),
		digitWidth: callerEditor.getOption(EditorOption.fontInfo).maxDigitWidth,
		layout: callerEditor.getLayoutInfo(),
	}),
	prepareReferencePreview: () => {
		callerEditor.setValue('alpha beta\nalpha gamma');
		callerEditor.setPosition(new stanza.Position(1, 2));
		referenceRegistration?.dispose();
		referenceRegistration = stanza.languages.registerReferenceProvider('plaintext', {
			provideReferences: () => [
				{ uri: callerResource, range: new stanza.Range(1, 1, 1, 6) },
				{ uri: callerResource, range: new stanza.Range(2, 1, 2, 6) },
			],
		});
	},
	setParentFontSize: () => callerEditor.updateOptions({ fontSize: 18 }),
	setTestMarkers: enabled => {
		if (enabled) stanza.editor.setModelMarkers(callerModel, 'integration', [{ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 4, severity: stanza.MarkerSeverity.Error, message: 'Test marker' }]);
		else stanza.editor.removeAllMarkers('integration');
	},
	exerciseMarkerApi: () => {
		const events: string[][] = [];
		const listener = stanza.editor.onDidChangeMarkers(resources => events.push(resources.map(resource => resource.toString())));
		const range = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 4 };
		try {
			stanza.editor.setModelMarkers(callerModel, 'marker-api', [{ ...range, severity: stanza.MarkerSeverity.Error, message: 'caller' }]);
			stanza.editor.setModelMarkers(ownedModel, 'marker-api', [{ ...range, severity: stanza.MarkerSeverity.Warning, message: 'owned' }]);
			const first = stanza.editor.getModelMarkers({ owner: 'marker-api', resource: callerResource, take: 1 }).map(marker => marker.message);
			const second = stanza.editor.getModelMarkers({ owner: 'marker-api', resource: ownedResource }).map(marker => marker.message);
			stanza.editor.setModelMarkers(callerModel, 'marker-api', []);
			const afterClear = stanza.editor.getModelMarkers({ owner: 'marker-api' }).map(marker => marker.message);
			stanza.editor.removeAllMarkers('marker-api');
			return { first, second, afterClear, events };
		} finally {
			listener.dispose();
			stanza.editor.removeAllMarkers('marker-api');
		}
	},
	exerciseMarkerBoundary: () => {
		const marker: stanza.IMarkerData = {
			startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 4,
			severity: stanza.MarkerSeverity.Error, message: 'retained',
			modelVersionId: callerModel.getVersionId(),
			code: { value: '0', target: stanza.URI.parse('https://example.com/diagnostic/0') },
		};
		stanza.editor.setModelMarkers(callerModel, 'marker-boundary', [marker]);
		let changed = 0;
		const listener = stanza.editor.onDidChangeMarkers(() => changed++);
		const errors: string[] = [];
		try {
			for (const invalid of [
				{ ...marker, startLineNumber: 0 },
				{ ...marker, startColumn: -1 },
				{ ...marker, endColumn: 0 },
				{ ...marker, message: '' },
				{ ...marker, severity: 32 as stanza.MarkerSeverity },
				{ ...marker, code: 0 as unknown as string },
			]) {
				try { stanza.editor.setModelMarkers(callerModel, 'marker-boundary', [{ ...marker, message: 'partial' }, invalid]); }
				catch (error) { errors.push((error as Error).message); }
			}
			const values = stanza.editor.getModelMarkers({ owner: 'marker-boundary', severities: stanza.MarkerSeverity.Error | stanza.MarkerSeverity.Warning, take: 1 });
			return {
				errors, messages: values.map(value => value.message), changed,
				version: values[0]?.modelVersionId,
				code: typeof values[0]?.code === 'object' ? values[0].code.value : values[0]?.code,
			};
		} finally {
			listener.dispose();
			stanza.editor.removeAllMarkers('marker-boundary');
		}
	},
	setMinimapColor: color => {
		callerEditor.setValue('abcdefghijk');
		callerEditor.updateOptions({ minimap: { enabled: true } });
		TokenizationRegistry.setColorMap([Color.fromHex('#000000'), Color.fromHex(color), Color.fromHex('#ffffff')]);
	},
	exerciseRenderOwnership: () => {
		const host = document.createElement('div');
		host.style.cssText = 'position:relative;width:300px;height:160px';
		document.body.append(host);
		const instance = stanza.editor.create(host, {
			value: 'abc',
			fontFamily: 'monospace',
			lineHeight: 20,
			minimap: { enabled: false },
			glyphMargin: true,
			wordWrap: 'off',
			dimension: { width: 300, height: 160 },
		}) as StandaloneEditor;
		const model = instance.getModel()!;
		const original = model.getAllMarginDecorations;
		try {
			const hints = model.deltaDecorations([], [{
				range: new stanza.Range(1, 4, 1, 4),
				options: { description: 'wide injected text', after: { content: 'x'.repeat(600) } },
			}]);
			instance.view.render(true, false);
			const injectedWidth = host.querySelector('.stanza-editor-line-text')!.getBoundingClientRect().width;
			const scrollWidth = instance.view.viewportLayout.contentSize.width;
			instance.setScrollLeft(10000);
			instance.view.render(true, false);
			const scrollLeft = instance.getScrollLeft();
			model.deltaDecorations(hints, []);
			instance.view.render(true, false);
			const clearedScrollLeft = instance.getScrollLeft();
			const clearedScrollWidth = instance.view.viewportLayout.contentSize.width;
			instance.setValue(Array.from({ length: 40 }, () => 'abcdef').join('\n'));
			model.deltaDecorations([], Array.from({ length: 40 }, (_, i) => ({
				range: new stanza.Range(i + 1, 1, i + 1, 2),
				options: { description: 'inline decoration', className: 'inline-decoration' },
			})));
			instance.view.render(true, false);
			let scans = 0;
			model.getAllMarginDecorations = (...args) => { scans++; return original.apply(model, args); };
			for (let lineNumber = 2; lineNumber <= 6; lineNumber++) {
				instance.setPosition(new stanza.Position(lineNumber, 1));
				instance.view.render(true, false);
			}
			const cursorScans = scans;
			scans = 0;
			for (let offset = 0; offset < 5; offset++) {
				instance.layout({ width: 301 + offset, height: 160 });
				instance.view.render(true, false);
			}
			const resizeScans = scans;
			instance.updateOptions({ minimap: { enabled: true, side: 'left', size: 'fill' }, scrollBeyondLastLine: true });
			instance.layout({ width: 300, height: 160 });
			instance.view.render(true, false);
			const canvas = host.querySelector<HTMLCanvasElement>('.minimap canvas')!;
			const configured = instance.getLayoutInfo().minimap;
			return {
				injectedWidth, scrollWidth, scrollLeft, clearedScrollLeft, clearedScrollWidth, cursorScans, resizeScans,
				minimapCanvas: { width: canvas.width, height: canvas.height },
				configuredCanvas: { width: configured.minimapCanvasInnerWidth, height: configured.minimapCanvasInnerHeight },
			};
		} finally {
			model.getAllMarginDecorations = original;
			instance.dispose();
			host.remove();
		}
	},
	readMinimapPixel: () => {
		const canvas = callerContainer.querySelector<HTMLCanvasElement>('.minimap canvas')!;
		const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
		for (let index = 0; index < data.length; index += 4) {
			if (data[index + 3] > 0) return Array.from(data.slice(index, index + 4));
		}
		return [];
	},
	checkContracts: async () => {
		const host = h(document, 'div');
		document.body.append(host);
		const instance = stanza.editor.create(host, { value: 'long text '.repeat(100) + '\n' + 'line\n'.repeat(100), wordWrap: 'on', smoothScrolling: true });
		const eventTexts: string[] = [];
		const listener = instance.onDidChangeModelContent(event => eventTexts.push(...event.changes.map(change => change.text)));
		try {
			instance.layout({ width: 260, height: 100 });
			const wrapping = instance.getOption(EditorOption.wordWrap);
			const wrapped = instance.getTopForLineNumber(2) > instance.getOption(EditorOption.lineHeight);
			instance.setScrollTop(600, ScrollType.Smooth);
			const animated = instance.hasPendingScrollAnimation();
			const deadline = performance.now() + 2000;
			while (instance.hasPendingScrollAnimation() && performance.now() < deadline) {
				await new Promise<void>(resolve => scheduleAtNextAnimationFrame(window, () => resolve()));
			}
			const settled = !instance.hasPendingScrollAnimation();
			const top = instance.getScrollTop();
			instance.setScrollTop(900, ScrollType.Smooth);
			const root = instance.getDomNode()!.querySelector<HTMLElement>(':scope > .ash-smooth-scrollable')!;
			root.scrollTop = 200;
			root.dispatchEvent(new Event('scroll'));
			const interrupted = !instance.hasPendingScrollAnimation() && instance.getScrollTop() === 800;
			instance.executeEdits('test', [{ range: new stanza.Range(1, 1, 1, 1), text: 'X' }]);
			instance.setModel(null);
			instance.changeViewZones(() => { throw new Error('Detached callback must not run'); });
			instance.restoreViewState(null);
			const detached = instance.saveViewState() === null && !instance.hasPendingScrollAnimation();
			return { wrapping, wrapped, animated, settled, top, interrupted, detached, eventTexts };
		} finally {
			listener.dispose();
			instance.dispose();
			host.remove();
		}
	},
	events,
	state,
	switchOwnedToCaller: () => {
		const root = ownedEditor.getDomNode();
		ownedEditor.setModel(callerModel);
		return {
			ownedModelDisposed: ownedModel.isDisposed(),
			ownedModelRegistered: stanza.editor.getModel(ownedResource) !== null,
			rootRetained: ownedEditor.getDomNode() === root,
			editorCount: stanza.editor.getEditors().length,
			currentModelIsCaller: ownedEditor.getModel() === callerModel,
		};
	},
	detachOwned: () => {
		ownedEditor.setModel(null);
		return {
			modelIsNull: ownedEditor.getModel() === null,
			value: ownedEditor.getValue(),
			rootMounted: ownedContainer.contains(ownedEditor.getDomNode()),
			inputCount: ownedContainer.querySelectorAll('.stanza-editor-input').length,
		};
	},
	reattachOwned: () => ownedEditor.setModel(callerModel),
	getOwnedValue: () => ownedEditor.getValue(),
	getCallerVersion: () => callerModel.getVersionId(),
	tryOverlappingSurrogateEdits: () => {
		callerEditor.setValue('a📚b');
		const version = callerModel.getVersionId();
		let rejected = false;
		try {
			callerEditor.executeEdits('browser', [
				{ range: new stanza.Range(1, 2, 1, 3), text: 'X' },
				{ range: new stanza.Range(1, 3, 1, 4), text: 'Y' },
			]);
		} catch (error) {
			if (!(error instanceof Error) || !/overlap/u.test(error.message)) throw error;
			rejected = true;
		}
		return { rejected, value: callerModel.getValue(), versionUnchanged: callerModel.getVersionId() === version };
	},
	applySurrogateEdit: () => {
		callerEditor.executeEdits('browser', [{ range: new stanza.Range(1, 2, 1, 3), text: '' }]);
		return callerModel.getValue();
	},
	resetSameValue: () => {
		callerEditor.setValue('stable');
		const snapshot = callerModel.createSnapshot();
		const beforeVersion = callerModel.getVersionId();
		const events: Array<{ readonly version: number; readonly reason: string; readonly changes: number; }> = [];
		using listener = callerModel.onDidChangeContent(change => events.push({
			version: change.version,
			reason: change.reason,
			changes: change.changes.length,
		}));
		callerEditor.setValue('stable');
		return {
			beforeVersion,
			afterVersion: callerModel.getVersionId(),
			alternativeVersion: callerModel.getAlternativeVersionId(),
			snapshotValue: snapshot.read(),
			events,
		};
	},
	prepareSelectionUndo: () => {
		callerEditor.setValue('alpha\nbeta');
		callerEditor.setSelections([
			new stanza.Selection(1, 6, 1, 1),
			new stanza.Selection(2, 1, 2, 5),
		]);
		ownedEditor.setSelections([new stanza.Selection(2, 3, 2, 3)]);
		return readSelectionUndo();
	},
	applySelectionEdit: () => {
		callerEditor.pushUndoStop();
		callerEditor.executeEdits('browser', [
			{ range: new stanza.Range(1, 1, 1, 6), text: 'A' },
			{ range: new stanza.Range(2, 1, 2, 5), text: 'B' },
		], [
			new stanza.Selection(1, 2, 1, 2),
			new stanza.Selection(2, 2, 2, 2),
		]);
		callerEditor.pushUndoStop();
		return readSelectionUndo();
	},
	readSelectionUndo,
	registerBundledThemes: () => {
		// Standalone defaults omit extension overrides. Use the shipped color maps
		// when verifying the bundled themes rather than duplicating them here.
		for (const [id, theme, colorScheme] of [
			['ash-dark', bundledDarkTheme, stanza.ColorScheme.Dark],
			['ash-light', bundledLightTheme, stanza.ColorScheme.Light],
			['ash-high-contrast-dark', bundledHighContrastDarkTheme, stanza.ColorScheme.HighContrastDark],
			['ash-high-contrast-light', bundledHighContrastLightTheme, stanza.ColorScheme.HighContrastLight],
		] as const) {
			stanza.editor.defineNamedTheme(id, { label: theme.name, colorScheme, colors: theme.colors });
		}
	},
	setActionMenuTheme: theme => stanza.editor.setTheme(theme),
	setActionMenuLanguage: locale => {
		const catalog = productLanguagePackCatalogs.find(candidate => candidate.locale === locale)!;
		setNlsResolver((bundle, key, message, parameters) => formatNlsMessage(catalog.bundles[bundle]?.[key] ?? message, parameters));
	},
	enableCodeActions: (kind = 'single') => {
		codeActionRegistration?.dispose();
		codeActionRegistration = stanza.languages.registerCodeActionProvider('plaintext', {
			provideCodeActions: () => ({ actions: kind === 'single' ? [{ title: 'Example code action' }] : [
				{ title: 'Unavailable first action', kind: kind === 'grouped' ? 'quickfix' : undefined, disabledReason: 'Read only' },
				{ title: 'First action', kind: kind === 'grouped' ? 'quickfix' : undefined, edit: { edits: [{ resource: callerEditor.getModel()!.uri, textEdit: { range: callerEditor.getModel()!.getFullModelRange(), text: 'first' } }] } },
				{ title: 'Unavailable middle action', kind: kind === 'grouped' ? 'refactor.extract' : undefined, disabledReason: 'Read only' },
				{ title: 'Last action', kind: kind === 'grouped' ? 'refactor.rewrite' : undefined, edit: { edits: [{ resource: callerEditor.getModel()!.uri, textEdit: { range: callerEditor.getModel()!.getFullModelRange(), text: 'last' } }] } },
			], ...noneDisposable }),
		});
	},
	prepareCodeActionPreview: (kind = 'single') => {
		if (!(callerModel instanceof stanza.TextModel)) throw new Error('Preview requires the shared text model');
		actionPreviewResources.clear();
		const files = actionPreviewResources.add(createTestFileService(new MemoryFileService([[callerModel.uri, 'value']]), [callerModel.uri.scheme]));
		const uriIdentityServices = actionPreviewResources.add(new TestUriIdentityServices(files));
		callerEditor.setValue('value');
		const parent = StandaloneServices.initialize();
		// Seed the host on the parent that owns the inherited label registrations.
		if (!parent.has(IAppServerApi)) {
			registerTestWorkbenchHostServices(parent, createDisconnectedRendererApi());
		}
		const services = actionPreviewResources.add(parent.createChild());
		const snapshots = actionPreviewResources.add(uriIdentityServices.createInstance(BrowserTextModelService, actionPreviewResources.add(new MemoryResourceStore([])), {}));
		services.registerInstance(ITextModelResourceService, {
			_serviceBrand: undefined,
			acquire: async (input, signal) => input.resource.toString() === callerModel.uri.toString() ? ({
				resource: callerModel.uri, model: callerModel, isDirty: false, hasExternalChange: false,
				onDidChangeDirty: EventUtils.None, onDidChangeExternalChange: EventUtils.None,
				save: async () => { }, saveAs: async () => { throw new Error('Preview must not save copies'); }, revert: async () => { }, dispose: () => { }, [Symbol.dispose]: () => { },
			}) : await snapshots.acquire(input, signal),
			dispose: () => { }, [Symbol.dispose]: () => { },
		});
		services.registerInstance(IFileTextModelService, {
			onDidChangeEncoding: snapshots.onDidChangeEncoding,
			getEncodingSupport: resource => snapshots.getEncodingSupport(resource),
			...services.get(ITextModelResourceService),
			addSaveParticipant: participant => snapshots.addSaveParticipant(participant),
			addSaveCompletionParticipant: participant => snapshots.addSaveCompletionParticipant(participant),
			hasPendingSaveRecovery: resource => snapshots.hasPendingSaveRecovery(resource),
			waitForSaveRecovery: resource => snapshots.waitForSaveRecovery(resource),
			getModel: resource => resource.toString() === callerModel.uri.toString() ? callerModel : null,
			getModels: () => [callerModel],
			getModelsRequestingLanguageFeatures: () => [callerModel],
			onModelRemoved: EventUtils.None,
			onModelLanguageChanged: EventUtils.None,
			onDidRequestLanguageFeatures: EventUtils.None,
			refresh: async () => { },
			onModelAdded: EventUtils.None,
		});
		services.registerInstance(IWorkingCopyService, actionPreviewResources.add(uriIdentityServices.createInstance(BrowserWorkingCopyService)));
		services.registerInstance(IResourceIconRenderer, { _serviceBrand: undefined, onDidChangeResourceIcons: EventUtils.None, getFileIconTheme: () => noFileIconTheme, renderFileIcon() { } });
		services.registerInstance(IFileService, files);
		services.registerInstance(IUriIdentityService, uriIdentityServices.get(IUriIdentityService));
		services.registerSingleton(IWorkingCopyFileService, () => services.createInstance(WorkingCopyFileService));
		services.registerInstance(IDialogService, new TestDialogService());
		services.registerInstance(IEditorService, {
			_serviceBrand: undefined,
			save: async () => { throw new Error('Saving is outside this fixture'); },
			saveAll: async () => { throw new Error('Saving is outside this fixture'); },
			onDidActiveEditorChange: EventUtils.None, onDidVisibleEditorsChange: EventUtils.None,
			activeEditor: undefined, visibleEditors: [], activeEditorPane: undefined, visibleEditorPanes: [], focusActiveEditor: () => { },
			openEditor: async input => {
				if (!services.has(IMultiDiffSourceResolverService)) services.registerSingleton(IMultiDiffSourceResolverService, () => services.createInstance(MultiDiffSourceResolverService));
				const host = h(document, 'div');
				host.id = 'action-preview-diff';
				host.style.width = '800px';
				host.style.height = '320px';
				document.body.append(host);
				actionPreviewResources.add(bindTestColorTheme(parent.get(IThemeService), host));
				actionPreviewResources.add(toDisposable(() => host.remove()));
				const editorServices = actionPreviewResources.add(createTestEditorServices(undefined, services));
				editorServices.registerSingleton(IDiffService, () => editorServices.createInstance(DiffService));
				const diff = actionPreviewResources.add(editorServices.createInstance(MultiDiffEditor, {}));
				diff.create(host);
				diff.layout({ width: 800, height: 320 });
				await diff.setInput(input, new AbortController().signal);
			},
		});
		const bulkEdits = actionPreviewResources.add(services.createInstance(BulkEditService));
		services.registerInstance(IBulkEditService, bulkEdits);
		const editorHost = h(document, 'div');
		editorHost.id = 'action-preview-editor';
		editorHost.style.width = '640px';
		editorHost.style.height = '100px';
		const paneHost = h(document, 'div');
		paneHost.id = 'action-preview-pane';
		actionPreviewResources.add(bindTestColorTheme(parent.get(IThemeService), paneHost));
		document.body.append(editorHost, paneHost);
		actionPreviewResources.add(toDisposable(() => { editorHost.remove(); paneHost.remove(); }));
		const pane = actionPreviewResources.add(services.createInstance(BulkEditPane, paneHost, { id: BulkEditPane.ID, title: 'Refactor Preview' }));
		paneHost.append(pane.element);
		pane.setVisible(true);
		actionPreviewResources.add(bulkEdits.setPreviewHandler(async (edits, options) => {
			return await withAbortSignal(options!.token!, signal => pane.setInput(edits, signal)) ?? [];
		}));
		const previewEditor = actionPreviewResources.add(services.createInstance(StandaloneEditor, { container: editorHost, model: callerModel, ariaLabel: 'preview.ts', dimension: { width: 640, height: 100 } }, callerModel, false));
		actionPreviewResources.add(StandaloneServices.get(ILanguageFeaturesService).codeActionProvider.register('plaintext', {
			provideCodeActions: () => ({ actions: [{
				title: 'Replace value with result', kind: 'refactor.rewrite', edit: {
					edits: [...(kind === 'multiple' ? [
							{ range: new stanza.Range(1, 1, 1, 3), text: 're' },
							{ range: new stanza.Range(1, 3, 1, 6), text: 'sult' },
						] : [{ range: callerModel.getFullModelRange(), text: 'result' }]).map(textEdit => ({ resource: callerModel.uri, versionId: callerModel.getVersionId(), textEdit }))]
				}
			}], ...noneDisposable }),
		}));
		previewEditor.focus();
	},
	prepareLineIdentity: () => {
		callerEditor.setValue('a\nlonger');
		if (!(callerModel instanceof stanza.TextModel)) throw new Error('Line identity model is unavailable');
		longLineId = callerModel.getLineId(1);
		return readLineIdentity();
	},
	splitLineIdentity: () => {
		callerEditor.executeEdits('browser', [{ range: new stanza.Range(1, 2, 1, 2), text: '\n' }]);
		return readLineIdentity();
	},
	readLineIdentity,
	openLargeModel: () => {
		const value = Array(20_500).fill('x'.repeat(1_024)).join('\n');
		largeModel = stanza.editor.createModel(value, 'plaintext', stanza.URI.parse('inmemory://stanza/large.txt'));
		const snapshot = largeModel.createSnapshot();
		callerEditor.setModel(largeModel);
		ownedEditor.setModel(largeModel);
		return {
			textUnits: largeModel.getValueLength(),
			lineCount: largeModel.getLineCount(),
			tooLargeForTokenization: largeModel.isTooLargeForTokenization(),
			tooLargeForSynchronization: largeModel.isTooLargeForSyncing(),
			attachedEditors: largeModel.getAttachedEditorCount(),
			firstChunkPrefix: snapshot.read()?.slice(0, 32) ?? '',
		};
	},
	enableCompletionNavigation: (snippet, reset = true) => {
		completionRegistration?.dispose();
		completionRegistration = stanza.languages.registerCompletionItemProvider('plaintext', {
			provideCompletionItems: (document, position, context, token) => {
				const request = createCompletionRequest(document, position, context);
				return ({
				suggestions: ['constant', 'console'].map(label => ({
					label,
					kind: stanza.languages.CompletionItemKind.Text,
					range: stanza.Range.fromPositions(request.position),
					insertText: snippet ?? label,
					insertTextRules: snippet !== undefined ? stanza.languages.CompletionItemInsertTextRule.InsertAsSnippet : stanza.languages.CompletionItemInsertTextRule.None,
				})),
				incomplete: false,
			});
			},
		});
		if (reset) {
			callerEditor.setValue('con');
			callerEditor.setPosition(new stanza.Position(1, 4));
		}
	},
	getCallerPosition: () => {
		const position = callerEditor.getPosition();
		return position ? { lineNumber: position.lineNumber, column: position.column } : null;
	},
	prepareKeyboardEditing: () => {
		callerEditor.setValue('first\nsecond');
		callerEditor.setPosition(new stanza.Position(1, 3));
		return readKeyboardEditing();
	},
	readKeyboardEditing,
	selectRange: () => {
		callerEditor.setSelection({ startLineNumber: 1, startColumn: 2, endLineNumber: 2, endColumn: 4 });
		return readKeyboardEditing();
	},
	configureClipboardTokens: (highlighting, colorsAvailable = true) => {
		callerEditor.updateOptions({ copyWithSyntaxHighlighting: highlighting });
		callerModel.setLanguage('typescript');
		TokenizationRegistry.setColorMap((colorsAvailable ? ['#000000', '#222222', '#ffffff', '#123456', '#654321'] : ['#000000', '#222222', '#ffffff']).map(Color.fromHex));
		const keyword = MetadataConsts.SEMANTIC_USE_FOREGROUND | MetadataConsts.SEMANTIC_USE_BOLD | MetadataConsts.SEMANTIC_USE_ITALIC
			| (3 << MetadataConsts.FOREGROUND_OFFSET) | ((FontStyle.Bold | FontStyle.Italic) << MetadataConsts.FONT_STYLE_OFFSET);
		const string = MetadataConsts.SEMANTIC_USE_FOREGROUND | MetadataConsts.SEMANTIC_USE_UNDERLINE
			| (4 << MetadataConsts.FOREGROUND_OFFSET) | (FontStyle.Underline << MetadataConsts.FONT_STYLE_OFFSET);
		callerModel.tokenization.setSemanticTokens([SparseMultilineTokens.create(1, new Uint32Array([0, 0, 5, keyword, 1, 1, 8, string]))], true);
	},
	prepareClipboard: (value = 'alpha beta', selections = [[1, 1, 1, 6]], emptySelectionClipboard = true) => {
		callerEditor.updateOptions({ emptySelectionClipboard });
		callerEditor.setValue(value);
		callerEditor.setSelections(selections.map(selection => new stanza.Selection(...selection)));
		return readKeyboardEditing();
	},
	prepareWrappedLayout: () => {
		callerContainer.style.width = '120px';
		callerContainer.style.height = '80px';
		callerEditor.layout({ width: 120, height: 80 });
		callerEditor.updateOptions({ wordWrap: 'on', wrappingIndent: 'none' });
		callerEditor.setValue('abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
		callerEditor.setPosition(new stanza.Position(1, 1));
		return readWrappedLayout();
	},
	prepareProportionalWrap: () => {
		callerContainer.style.width = '320px';
		callerContainer.style.height = '80px';
		callerEditor.layout({ width: 320, height: 80 });
		callerEditor.updateOptions({ fontFamily: 'Arial', wordWrap: 'wordWrapColumn', wordWrapColumn: 6, wrappingIndent: 'none' });
		callerEditor.setValue('abc defgh');
		return readWrappedLayout();
	},
	resizeWrappedLayout: width => {
		callerContainer.style.width = `${width}px`;
		callerEditor.layout({ width, height: 80 });
		return readWrappedLayout();
	},
	editWrappedText: value => {
		callerEditor.executeEdits('wrap', [{ range: new stanza.Range(1, 1, 1, callerModel.getLineMaxColumn(1)), text: value }]);
		return readWrappedLayout();
	},
	readWrappedLayout,
	prepareViewZone: unit => {
		callerEditor.updateOptions({ lineHeight: 20, padding: { top: 0, bottom: 0 }, scrollBeyondLastLine: false });
		callerEditor.setValue(['first', 'second', ...Array.from({ length: 10 }, (_, index) => `line-${index + 3}`)].join('\n'));
		callerEditor.setPosition(new stanza.Position(2, 1));
		callerEditor.createDecorationsCollection([{
			range: new stanza.Range(2, 1, 2, 7),
			options: { description: 'view zone geometry', blockClassName: 'ash-zone-block-probe' },
		}]);
		const domNode = h(document, 'div');
		domNode.className = 'ash-zone-probe';
		const marginDomNode = h(document, 'div');
		marginDomNode.className = 'ash-zone-margin-probe';
		viewZone = {
			afterLineNumber: 1,
			domNode,
			marginDomNode,
			suppressMouseDown: true,
			onComputedHeight(height) {
				computedZoneHeights.push(height);
				this.domNode.dataset.computedHeight = String(height);
			},
			onDomNodeTop(top) {
				this.domNode.dataset.top = String(top);
			},
		};
		if (unit === 'pixels') {
			viewZone.heightInPx = 0;
		} else {
			viewZone.heightInLines = 0;
		}
		callerEditor.changeViewZones(accessor => { viewZoneId = accessor.addZone(viewZone!); });
		return readViewZone();
	},
	prepareFoldedViewZone: showInHiddenAreas => {
		callerEditor.updateOptions({ lineHeight: 20, padding: { top: 0, bottom: 0 }, wordWrap: 'wordWrapColumn', wordWrapColumn: 10, wrappingIndent: 'none', showFoldingControls: 'always', scrollBeyondLastLine: false });
		callerEditor.setValue(['abcdefghijklmnopqrstuvwxy', '  x', '  y', ...Array.from({ length: 30 }, () => 'tail')].join('\n'));
		callerEditor.setPosition(new stanza.Position(1, 1));
		callerEditor.createDecorationsCollection([
			{
				range: new stanza.Range(1, 11, 1, 21),
				options: { description: 'wrapped fold header', inlineClassName: 'ash-folded-inline-probe' },
			},
			{
				range: new stanza.Range(2, 3, 2, 4),
				options: { description: 'hidden fold body', inlineClassName: 'ash-folded-hidden-probe' },
			},
			{
				range: new stanza.Range(1, 1, 3, 4),
				options: { description: 'fold and zone geometry', blockClassName: 'ash-folded-block-probe' },
			},
		]);
		const domNode = h(document, 'div');
		domNode.className = 'ash-folded-zone-probe';
		const marginDomNode = h(document, 'div');
		marginDomNode.className = 'ash-folded-zone-margin-probe';
		viewZone = {
			afterLineNumber: 2,
			heightInPx: 40,
			showInHiddenAreas,
			domNode,
			marginDomNode,
			onComputedHeight(height) {
				this.domNode.dataset.computedHeight = String(height);
			},
			onDomNodeTop(top) {
				this.domNode.dataset.top = String(top);
			},
		};
		callerEditor.changeViewZones(accessor => { viewZoneId = accessor.addZone(viewZone!); });
		return callerModel.getVersionId();
	},
	resizeViewZone: (height, afterLineNumber) => {
		if (!viewZone) throw new Error('View zone has not been created');
		if (viewZone.heightInPx !== undefined) {
			viewZone.heightInPx = height;
		} else {
			viewZone.heightInLines = height;
		}
		viewZone.afterLineNumber = afterLineNumber;
		callerEditor.changeViewZones(accessor => accessor.layoutZone(viewZoneId));
		return readViewZone();
	},
	removeViewZone: () => {
		callerEditor.changeViewZones(accessor => accessor.removeZone(viewZoneId));
		return readViewZone();
	},
	prepareScrollGeometry: lineCount => {
		scrollGeometryResources.clear();
		scrollGeometryEvents.length = 0;
		scrollGeometryCommandExecutions = 0;
		callerContainer.style.height = '126px';
		callerEditor.updateOptions({ readOnly: true, lineHeight: 18, scrollBeyondLastLine: false, smoothScrolling: false, wordWrap: 'off', minimap: { enabled: false }, stickyScroll: { enabled: false } });
		callerEditor.layout({ width: callerContainer.clientWidth, height: 126 });
		callerEditor.setValue(Array.from({ length: lineCount }, (_, index) => `row-${index + 1}`).join('\n'));
		callerEditor.setPosition(new stanza.Position(1, 1));
		callerEditor.focus();
		const root = callerEditor.getDomNode()!;
		const scroll = root.querySelector<HTMLElement>(':scope > .ash-smooth-scrollable')!;
		const input = root.querySelector<HTMLElement>('.stanza-editor-input')!;
		scrollGeometryResources.add(callerEditor.onDidScrollChange(() => recordScrollGeometry('logical-scroll')));
		scrollGeometryResources.add(addDisposableListener(scroll, 'scroll', () => recordScrollGeometry('dom-scroll')));
		scrollGeometryResources.add(addDisposableListener(input, 'focus', () => recordScrollGeometry('focus')));
		scrollGeometryResources.add(addDisposableListener(input, 'blur', () => recordScrollGeometry('blur')));
		const originalFocus = input.focus;
		// Record the real restore call without changing browser focus or scroll semantics.
		input.focus = function (options?: FocusOptions): void {
			scrollGeometryEvents.push({ type: 'focus-call-before', time: performance.now(), state: readScrollGeometry(), preventScroll: options?.preventScroll ?? false, stack: new Error('Focus restore call').stack });
			originalFocus.call(this, options);
			recordScrollGeometry('focus-call-after');
		};
		scrollGeometryResources.add(toDisposable(() => { delete (input as Partial<HTMLElement>).focus; }));
		return readScrollGeometry();
	},
	appendAndReveal: mode => {
		const lineNumber = callerModel.getLineCount();
		const column = callerModel.getLineMaxColumn(lineNumber);
		callerModel.applyEdits([{ range: new stanza.Range(lineNumber, column, lineNumber, column), text: Array.from({ length: 20 - lineNumber }, (_, index) => `\nrow-${lineNumber + index + 1}`).join('') }]);
		if (mode === 'scroll') {
			callerEditor.setScrollTop(callerEditor.getContentHeight());
		} else {
			callerEditor.revealPosition(new stanza.Position(20, callerModel.getLineMaxColumn(20)), ScrollType.Smooth);
		}
		return readScrollGeometry();
	},
	readScrollGeometry,
	readScrollGeometryEvents: () => [...scrollGeometryEvents],
	openScrollGeometryPicker: () => {
		const commands = StandaloneServices.get(ICommandService);
		const inputs = scrollGeometryResources.add(new TestQuickInputService({ container: document.body, contextKeyService: StandaloneServices.get(IContextKeyService) }));
		scrollGeometryResources.add(CommandsRegistry.register('test.scrollGeometry.keepPosition', () => { scrollGeometryCommandExecutions += 1; recordScrollGeometry('command'); }));
		scrollGeometryResources.add(MenusRegistry.appendMenuItem(MenuId.CommandPalette, { command: { id: 'test.scrollGeometry.keepPosition', title: 'Keep editor position' } }));
		const picker = scrollGeometryResources.add(inputs.createQuickPick<IQuickPickItem>());
		const dialogs = scrollGeometryResources.add(new DialogService());
		const services = scrollGeometryResources.add(StandaloneServices.get(IInstantiationService).createChild());
		services.registerInstance(IDialogService, dialogs);
		services.registerInstance(IStorageService, scrollGeometryResources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'standalone', flushInterval: 0 })));
		services.registerInstance(IQuickInputService, inputs);
		services.registerInstance(IPreferencesService, {
			_serviceBrand: undefined,
			openSettings: async () => { throw new Error('Unexpected settings request'); },
			openUserSettings: async () => { throw new Error('Unexpected user settings request'); },
			openGlobalKeybindingSettings: async () => { throw new Error('Unexpected keybindings request'); },
		});
		const provider = services.createInstance(CommandsQuickAccessProvider);
		scrollGeometryResources.add(provider.provide(picker));
		picker.value = 'Keep editor position';
		picker.show();
	},
	prepareVisibleRows: () => {
		callerContainer.style.height = '80px';
		callerEditor.layout({ width: callerContainer.clientWidth, height: 80 });
		callerEditor.setValue(Array.from({ length: 80 }, (_, index) => `line-${String(index).padStart(2, '0')}`).join('\n'));
		return { lineCount: callerModel.getLineCount(), version: callerModel.getVersionId() };
	},
	scrollVisibleRows: top => {
		callerEditor.setScrollTop(top);
		return callerEditor.getScrollTop();
	},
	editVisibleRow: lineIndex => {
		const lineNumber = lineIndex + 1;
		callerEditor.executeEdits('visible-row', [{
			range: new stanza.Range(lineNumber, 1, lineNumber, callerModel.getLineMaxColumn(lineNumber)),
			text: `changed-${lineIndex}`,
		}]);
		return callerModel.getLineContent(lineNumber);
	},
	prepareCursorGutter: () => {
		callerContainer.style.width = '220px';
		callerContainer.style.height = '320px';
		callerEditor.layout({ width: 220, height: 320 });
		callerEditor.updateOptions({ wordWrap: 'on', lineNumbers: 'relative', glyphMargin: true, cursorBlinking: 'solid' });
		callerEditor.setValue('abcdefghijklmnopqrstuvwxyz0123456789\nnext');
		callerEditor.setPosition(new stanza.Position(1, callerModel.getLineMaxColumn(1)));
		callerEditor.createDecorationsCollection([{
			range: new stanza.Range(1, 1, 1, 1),
			options: { description: 'gutter integration marker', glyphMarginClassName: 'ash-gutter-probe' },
		}]);
		return { version: callerModel.getVersionId(), modelLineCount: callerModel.getLineCount() };
	},
	moveGutterCaret: (lineNumber, column) => callerEditor.setPosition(new stanza.Position(lineNumber, column)),
	shortenGutterLine: () => {
		callerEditor.executeEdits('gutter', [{ range: new stanza.Range(1, 1, 1, callerModel.getLineMaxColumn(1)), text: 'short' }]);
		return callerModel.getVersionId();
	},
	preparePointerSelection: () => {
		pointerMouseUpEvents = 0;
		callerEditor.setValue('alpha beta\nsecond line');
	},
	readPointerSelection: () => ({
		value: callerModel.getValue(),
		version: callerModel.getVersionId(),
		selection: callerEditor.getSelection()?.toString() ?? null,
		ownedSelection: ownedEditor.getSelection()?.toString() ?? null,
		focused: callerEditor.hasTextFocus(),
		mouseUpEvents: pointerMouseUpEvents,
	}),
	prepareMultiCursor: () => {
		callerEditor.setValue('abcd\nefgh');
	},
	readMultiCursor: () => ({
		value: callerModel.getValue(),
		version: callerModel.getVersionId(),
		selections: callerEditor.getSelections()?.map(selection => selection.toString()) ?? [],
		ownedSelections: ownedEditor.getSelections()?.map(selection => selection.toString()) ?? [],
		focused: callerEditor.hasTextFocus(),
	}),
	releaseCaller: () => {
		callerEditor.dispose();
		callerModel.setValue('changed after editor disposal');
	},
	releaseOwned: () => ownedEditor.dispose(),
	runStandaloneWebWorker: async () => {
		const extra = stanza.editor.createModel('second', 'plaintext', stanza.URI.parse('inmemory://stanza/worker-extra.txt'));
		const worker = stanza.editor.createWebWorker<{
			readModels(): Promise<{ uri: string; version: number; value: string; }[]>;
			callHost(value: string): Promise<string>;
			echoBuffer(value: ArrayBuffer): Promise<ArrayBuffer>;
		}>({
			worker: new Worker(new URL('../../integration/browser/standaloneWebWorker.worker.ts', import.meta.url), { type: 'module' }),
			host: { echo: (value: string) => `host:${value}` },
			keepIdleModels: true,
		});
		try {
			const proxy = await worker.withSyncedResources([callerResource, extra.uri]);
			const initial = await proxy.readModels();
			callerModel.setValue('changed in main thread');
			const changed = await proxy.readModels();
			const host = await proxy.callHost('hello');
			const buffer = new Uint8Array([3, 7, 11]);
			const echoed = await proxy.echoBuffer(buffer.buffer);
			const transferred = { detached: buffer.byteLength, bytes: [...new Uint8Array(echoed)] };
			extra.dispose();
			const afterRemoval = await proxy.readModels();
			worker.dispose();
			let disposed = false;
			try { await proxy.readModels(); } catch { disposed = true; }
			return { initial, changed, afterRemoval, host, disposed, transferred };
		} finally {
			worker.dispose();
			extra.dispose();
		}
	},
	dispose: () => {
		scrollGeometryResources.dispose();
		actionPreviewResources.dispose();
		emptyResources.dispose();
		standaloneCommands.dispose();
		standaloneAction.dispose();
		contributionProviders.dispose();
		for (const request of contributionRequests) {
			request.finish(true);
		}
		languageRequestProviders.dispose();
		tokenThemeResources.dispose();
		parameterHintsRegistration?.dispose();
		for (const request of parameterHintRequests) request.finish('empty');
		renameRegistration?.dispose();
		for (const request of renameRequests) request.finish('empty');
		for (const request of codeActionRequests) request.finish('disabled');
		inlayRegistration?.dispose();
		brokenInlayRegistration?.dispose();
		for (const request of inlayRequests) request.resolve([]);
		inlineBracketResources.dispose();
		inlineRegistration?.dispose();
		for (const request of inlineRequests) request.resolve();
		formattingProvider?.dispose();
		productFormattingResources.dispose();
		bracketTokenRegistration?.dispose();
		stickySyntaxRegistration?.dispose();
		for (const request of deferredFormatting) request.resolve();
		referenceRegistration?.dispose();
		TokenizationRegistry.setColorMap([]);
		codeActionRegistration?.dispose();
		semanticRegistration?.dispose();
		completionRegistration?.dispose();
		ownedEditor.dispose();
		callerEditor.dispose();
		largeModel?.dispose();
		callerModel.dispose();
		typescriptConfiguration.dispose();
		pointerMouseUpListener.dispose();
		listener.dispose();
	},
};
