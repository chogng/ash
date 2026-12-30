import { noneDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { DefaultFormatter } from '../../../src/ash/workbench/contrib/format/browser/formatActionsMultiple.js';
import '../../../src/ash/workbench/contrib/format/browser/format.contribution.js';
import { ExtensionIdentifier } from '../../../src/ash/platform/extensions/common/extensions.js';
import { productLanguagePackCatalogs } from '../../../src/ash/workbench/services/localization/common/localizationCatalogs.js';
import { setNlsResolver, formatNlsMessage } from '../../../src/ash/nls.js';
import { IWebWorkerService } from '../../../src/ash/platform/webWorker/browser/webWorkerService.js';
import { WebWorkerService } from '../../../src/ash/platform/webWorker/browser/webWorkerServiceImpl.js';
import { TreeSitterLibraryService, TreeSitterSyntaxProviders, createTreeSitterSyntaxSession } from '../../../src/ash/workbench/services/treeSitter/browser/treeSitterLibraryService.js';
import { rustSyntaxFixture } from './rustSyntaxHostFixture.js';
import { createDisconnectedSyntaxApi } from '../../../src/ash/platform/syntax/browser/syntaxApi.js';
import { TestThemeService } from '../../../src/ash/platform/theme/test/common/testThemeService.js';
import { SnippetsService } from '../../../src/ash/workbench/contrib/snippets/browser/snippetsService.js';
import { SnippetCompletionProvider } from '../../../src/ash/workbench/contrib/snippets/browser/snippetCompletionProvider.js';
import { TestUriIdentityServices } from '../../../src/ash/platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { registerTestComponentServices } from '../../../src/ash/workbench/test/common/testEditorServices.js';
import '../../../src/ash/workbench/contrib/modernUI/browser/media/roundedCorners.css';
import { asCssVariableName } from '../../../src/ash/platform/theme/common/sizeUtils.js';
import { cornerRadiusSmall } from '../../../src/ash/platform/theme/common/sizes/baseSizes.js';
import { ITextModelService } from '../../../src/ash/editor/common/services/resolverService.js';
import { TextModelResolverService } from '../../../src/ash/workbench/services/textmodelResolver/common/textModelResolverService.js';
import { createLanguageExtensions } from '../../integration/browser/languageExtensions.js';
import { AdapterManager } from '../../../src/ash/workbench/contrib/debug/browser/debugAdapterManager.js';
import { ContextKeyService, IContextKeyService } from '../../../src/ash/platform/contextkey/browser/contextKeyService.js';
import { IMarkerService, MarkerSeverity } from '../../../src/ash/platform/markers/common/markers.js';
import { MarkerService } from '../../../src/ash/platform/markers/common/markerService.js';
import { IMarkerDecorationsService } from '../../../src/ash/editor/common/services/markerDecorations.js';
import { MarkerDecorationsService } from '../../../src/ash/editor/common/services/markerDecorationsService.js';
import { ICodeEditorService } from '../../../src/ash/editor/browser/services/codeEditorService.js';
import { StandaloneCodeEditorService } from '../../../src/ash/editor/standalone/browser/standaloneCodeEditorService.js';
import { IInlineCompletionsService, InlineCompletionsService } from '../../../src/ash/editor/browser/services/inlineCompletionsService.js';
import { bindTestColorTheme } from './themeFixture.js';
import { EditorOption, type IEditorScrollbarOptions, type IEditorOptions } from '../../../src/ash/editor/common/config/editorOptions.js';
import { ICommandService } from '../../../src/ash/platform/commands/common/commands.js';
import '../../../src/ash/workbench/contrib/codeEditor/browser/quickaccess/gotoLineQuickAccess.js';
import '../../../src/ash/workbench/contrib/codeEditor/browser/toggleMinimap.js';
import '../../../src/ash/workbench/contrib/codeEditor/browser/toggleRenderWhitespace.js';
import '../../../src/ash/workbench/contrib/codeEditor/browser/toggleRenderControlCharacter.js';
import '../../../src/ash/workbench/contrib/codeEditor/browser/toggleWordWrap.js';
import { h } from '../../../src/ash/base/browser/dom.js';
import { IThemeService } from '../../../src/ash/platform/theme/common/themeService.js';
import { createColorTheme, darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../src/ash/platform/theme/common/colorTheme.js';
import { URI } from "../../../src/ash/base/common/uri.js";
import { DisposableStore, toDisposable } from "../../../src/ash/base/common/lifecycle.js";
import { Event } from "../../../src/ash/base/common/event.js";
import { createBrowserEditorPart } from "../../../src/ash/workbench/contrib/codeEditor/browser/browserEditorPart.js";
import { TextResourceEditor, type EditorPaneOptions } from "../../../src/ash/workbench/browser/parts/editor/textResourceEditor.js";
import { ILanguageConfigurationService, LanguageConfigurationService } from "../../../src/ash/editor/common/languages/languageConfigurationRegistry.js";
import { ILanguageFeaturesService } from '../../../src/ash/editor/common/services/languageFeatures.js';
import { IFileTextModelService, ITextModelResourceService } from '../../../src/ash/workbench/services/textmodelResolver/common/textModelResourceService.js';
import { IConfigurationService } from '../../../src/ash/platform/configuration/common/configuration.js';
import { SaveParticipantsContribution } from '../../../src/ash/workbench/contrib/codeEditor/browser/saveParticipants.js';
import '../../../src/ash/workbench/contrib/codeActions/browser/codeActions.contribution.js';
import { InstantiationService } from '../../../src/ash/platform/instantiation/common/instantiationService.js';
import { ILogService, NullLoggerService } from '../../../src/ash/platform/log/common/log.js';
import { LanguageFeaturesService } from "../../../src/ash/editor/common/services/languageFeaturesService.js";
import { LanguageService } from "../../../src/ash/editor/common/services/languageService.js";
import { Position } from "../../../src/ash/editor/common/core/position.js";
import { Range } from "../../../src/ash/editor/common/core/range.js";
import { Selection } from "../../../src/ash/editor/common/core/selection.js";
import { GlyphMarginLane } from "../../../src/ash/editor/common/model.js";
import { ContentWidgetPositionPreference, type IContentWidget, type IGlyphMarginWidget } from "../../../src/ash/editor/browser/editorBrowser.js";
import { type IEditorDecorationsCollection } from "../../../src/ash/editor/common/editorCommon.js";
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../src/ash/workbench/services/configuration/test/common/testServices.js';
import { BrowserTextResourceStore } from "../../../src/ash/workbench/contrib/codeEditor/browser/browserTextResourceStore.js";
import { AppServerSyntaxProviders } from "../../../src/ash/workbench/services/language/browser/appServerSyntaxProviders.js";
import { createJsonCompletionProvider, createJsonHoverProvider, createJsonFormattingProvider } from '../jsonLanguageFeatures.js';
import { BrowserTextModelService } from "../../../src/ash/workbench/services/textmodelResolver/browser/browserTextModelService.js";
import { TextModel } from "../../../src/ash/editor/editor.api.js";
import "../../../src/ash/editor/editor.code.all.js";
import { MemoryTextFiles } from "./memoryTextFiles.js";
import { AccessibilitySupport, IAccessibilityService } from '../../../src/ash/platform/accessibility/common/accessibility.js';
import { EditorExtensionsRegistry } from '../../../src/ash/editor/browser/editorExtensions.js';
import { registerCodeEditorServices } from '../../../src/ash/editor/test/browser/testCodeEditor.js';
import { IKeybindingService } from '../../../src/ash/platform/keybinding/common/keybinding.js';
import { IQuickInputService } from '../../../src/ash/platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../src/ash/platform/quickinput/test/browser/testQuickInputService.js';
import { ZoneWidget } from '../../../src/ash/editor/contrib/zoneWidget/browser/zoneWidget.js';
import { setIconResolver } from '../../../src/ash/base/browser/ui/lxicons/lxicon.js';
import { getIconDefinition } from '../../../src/ash/platform/theme/common/iconRegistry.js';

interface WorkbenchSwitchResult {
	readonly paneOwnsEditor: boolean;
	readonly oldEditorDisposed: boolean;
	readonly oldModelDisposed: boolean;
	readonly oldDomConnected: boolean;
	readonly editorCount: number;
	readonly value: string;
}

interface IntegrationHarness {
	readonly apiText: string;
	getControl(): ReturnType<typeof createBrowserEditorPart>;
	getValue(): string;
	setValue(value: string): void;
	save(): Promise<void>;
	enableSaveCodeActions(): Promise<void>;
	getSavedText(): string;
	enableFormatting(locale: 'en' | 'zh-CN'): void;
	formatDocument(): Promise<void>;
	defaultFormatter(): string | null;
	getSyntaxAnalysisCount(): number;
	getBundleIds(): readonly string[];
	hasClipboardContribution(): boolean;
	hasPlaceholderContribution(): boolean;
	switchToOther(): Promise<WorkbenchSwitchResult>;
	getSelection(): { readonly startLineIndex: number; readonly startColumnIndex: number; readonly endLineIndex: number; readonly endColumnIndex: number; };
	setCursors(positions: readonly { readonly lineIndex: number; readonly columnIndex: number; }[], primaryIndex?: number): void;
	revealPosition(lineIndex: number, columnIndex: number): void;
	setScrollLeft(scrollLeft: number): void;
	setScrollbar(options: IEditorScrollbarOptions): void;
	updateOptions(options: IEditorOptions): void;
	runWorkbenchCommand(id: string): Promise<void>;
	getViewSettings(): { readonly minimap: boolean; readonly renderWhitespace: string; readonly renderControlCharacters: boolean; readonly wordWrap: string; readonly wordWrapOverride: string; readonly wrappingColumn: number; };
	setTheme(theme: 'dark' | 'light' | 'contrast' | 'contrastLight'): void;
	setSyntaxColor(color: string): void;
	setSelectionColors(colors: Record<string, string>): void;
	setRenderRichScreenReaderContent(enabled: boolean): void;
	showViewZone(): void;
	removeViewZone(): void;
	showAccessibleZoneWidget(): void;
	showWidgets(): void;
	moveGlyphWidget(lineIndex: number): void;
	removeWidgets(): void;
	showDiagnosticMarker(): void;
	showModelDecorations(): void;
	removeModelDecorations(): void;
	dispose(): void;
}

declare global {
	interface Window {
		ashTextModelIntegration: IntegrationHarness;
	}
}

const root = requiredElement("#editor-root");
// The page owns this size token and its bundled CSS so parallel source edits cannot mix their versions.
document.body.style.setProperty(asCssVariableName(cornerRadiusSmall), '4px');
setIconResolver(root.ownerDocument, icon => getIconDefinition(icon));
const disposables = new DisposableStore();
const uriIdentityServices = disposables.add(new TestUriIdentityServices());
const resource = URI.parse("inmemory://editor/main.rs");
const files = new MemoryTextFiles(resource, "fn main() {\n  answer();\n}\n");
disposables.add(toDisposable(() => files.dispose()));
const resourceStore = new BrowserTextResourceStore(files);
const languageService = disposables.add(new LanguageService());
const configurationService = disposables.add(new WorkbenchConfigurationService());
const languageConfigurationService = disposables.add(new LanguageConfigurationService(configurationService, languageService));
const languageFeaturesService = disposables.add(new LanguageFeaturesService());
const syntaxTheme = disposables.add(new TestThemeService(darkColorTheme));
const syntaxApi = new URL(location.href).searchParams.get('backend') === 'offline'
	? createDisconnectedSyntaxApi(operation => { throw new Error(`Unexpected component syntax request: ${operation}`); })
	: await rustSyntaxFixture();
const library = disposables.add(new TreeSitterLibraryService(syntaxApi, new WebWorkerService()));
const extensions = disposables.add(await createLanguageExtensions({ languageService, languageConfigurationService }, disposables.add(new AdapterManager())));
const snippets = disposables.add(new SnippetsService(extensions));
disposables.add(new SnippetCompletionProvider(snippets, languageFeaturesService));
await extensions.start();
const models = disposables.add(uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {
	languageService, languageConfigurationService, languageFeaturesService,
	createSyntaxSession: (model: TextModel) => createTreeSitterSyntaxSession(model, configurationService, library, syntaxTheme),
	onDidChangeSyntaxBackend: (listener: () => void) => syntaxTheme.onDidColorThemeChange(() => listener()),
}));
disposables.add(new TreeSitterSyntaxProviders(languageFeaturesService));
let syntaxAnalysisCount = 0;
disposables.add(new AppServerSyntaxProviders(languageFeaturesService, {
	_serviceBrand: undefined,
	isAvailable: true, onDidChangeConnection: Event.None,
	generation: 1,
	open: async () => { },
	update: async () => { },
	query: async () => { throw new Error('The legacy fixture API must not receive shared-tree queries'); },
	analyze: async params => {
		syntaxAnalysisCount += 1;
		return {
			revision: params.revision,
			hasErrors: true,
			tokens: [
				{ kind: "keyword", range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 0, columnIndex: 2 } } },
				{ kind: "function", range: { start: { lineIndex: 0, columnIndex: 3 }, end: { lineIndex: 0, columnIndex: 7 } } },
			],
			foldingRanges: [{ range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 2, columnIndex: 1 } } }],
			symbols: [{
				name: "main",
				kind: "function",
				range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 2, columnIndex: 1 } },
				selectionRange: { start: { lineIndex: 0, columnIndex: 3 }, end: { lineIndex: 0, columnIndex: 7 } },
			}],
			diagnostics: [{ kind: "missing", range: { start: { lineIndex: 1, columnIndex: 2 }, end: { lineIndex: 1, columnIndex: 8 } } }],
		};
	},
	selectionRanges: async params => ({ revision: params.revision, ranges: [] }),
	close: async () => { },
}));
let editorPart: ReturnType<typeof createBrowserEditorPart> | undefined;
let viewZoneId: string | undefined;
let contentWidget: IContentWidget | undefined;
let glyphWidget: IGlyphMarginWidget | undefined;
let glyphWidgetLineNumber = 1;
let glyphDecorations: IEditorDecorationsCollection | undefined;
let modelDecorations: IEditorDecorationsCollection | undefined;
const services = disposables.add(new InstantiationService());
services.registerSingleton(IWebWorkerService, () => new WebWorkerService());
services.registerSingleton(IContextKeyService, () => new ContextKeyService());
services.registerSingleton(IMarkerService, () => services.createInstance(MarkerService));
services.registerSingleton(IMarkerDecorationsService, () => services.createInstance(MarkerDecorationsService));
services.registerSingleton(ICodeEditorService, () => services.createInstance(StandaloneCodeEditorService));
services.registerSingleton(IInlineCompletionsService, () => services.createInstance(InlineCompletionsService));
services.registerInstance(ITextModelResourceService, models);
services.registerInstance(IFileTextModelService, models);
services.registerInstance(IConfigurationService, configurationService);
services.registerSingleton(ITextModelService, () => services.createInstance(TextModelResolverService));
const themeService = disposables.add(new TestThemeService(darkColorTheme));
services.registerInstance(IThemeService, themeService);
disposables.add(bindTestColorTheme(themeService, root));
services.registerInstance(ILanguageFeaturesService, languageFeaturesService);
disposables.add(languageFeaturesService.completionProvider.register(createJsonCompletionProvider()));
disposables.add(languageFeaturesService.hoverProvider.register(['json', 'jsonc'], createJsonHoverProvider()));
disposables.add(languageFeaturesService.documentFormattingEditProvider.register(['json', 'jsonc'], createJsonFormattingProvider()));
services.registerInstance(ILanguageConfigurationService, languageConfigurationService);
services.registerInstance(ILogService, new NullLoggerService());
services.registerInstance(IQuickInputService, disposables.add(new TestQuickInputService({
	instantiationService: services,
	container: root,
	contextKeyService: services.get(IContextKeyService),
})));
registerCodeEditorServices(services);
disposables.add(services.createInstance(SaveParticipantsContribution));
services.get(IAccessibilityService).setAccessibilitySupport(AccessibilitySupport.Enabled);
services.get(IKeybindingService);
const pane = disposables.add(registerTestComponentServices(services).createInstance(TextResourceEditor, resourceStore, {
	createPart: options => {
		editorPart = createBrowserEditorPart(services, options);
		return editorPart;
	},
	cursorSmoothCaretAnimation: "explicit",
} satisfies EditorPaneOptions));
const apiModel = disposables.add(new TextModel("editor-api"));

pane.create(root);
pane.layout({ width: 900, height: 420 });
await pane.setInput({ resource, label: "main.rs" }, new AbortController().signal);

window.ashTextModelIntegration = {
	enableFormatting: locale => {
		const catalog = productLanguagePackCatalogs.find(candidate => candidate.locale === locale)!;
		setNlsResolver((bundle, key, message, parameters) => formatNlsMessage(catalog.bundles[bundle]?.[key] ?? message, parameters));
		disposables.add(services.createInstance(DefaultFormatter));
		for (const [id, result] of [['alpha.format', 'ALPHA'], ['beta.format', 'BETA']] as const) {
			disposables.add(languageFeaturesService.documentFormattingEditProvider.register('*', {
				extensionId: new ExtensionIdentifier(id), displayName: id,
				provideDocumentFormattingEdits: model => [{ range: model.getFullModelRange(), text: result }],
			}));
		}
		disposables.add(languageFeaturesService.onTypeFormattingEditProvider.register('*', {
			autoFormatTriggerCharacters: [';'],
			provideOnTypeFormattingEdits: model => [{ range: model.getFullModelRange(), text: model.getValue().toUpperCase() }],
		}));
	},
	formatDocument: async () => { await requiredEditorPart().getAction('editor.action.formatDocument')!.run(); },
	defaultFormatter: () => configurationService.getValue<string | null>('editor.defaultFormatter', { overrideIdentifier: requiredEditorPart().getModel()!.getLanguageId() }),
	apiText: apiModel.getText(),
	getControl: () => requiredEditorPart(),
	getValue: () => pane.getValue(),
	setValue: value => requiredEditorPart().setValue(value),
	save: () => pane.save(),
	enableSaveCodeActions: async () => {
		await configurationService.updateValue('editor.codeActionsOnSave', { 'source.fixAll': 'explicit', 'source.organizeImports': 'explicit' });
		disposables.add(languageFeaturesService.codeActionProvider.register('rust', {
			provideCodeActions: (document, range, context, token) => {
				const kind = context.only?.[0];
				const text = kind === 'source.fixAll'
					? document.createVersionedSnapshot().getText().replace('let unused = 1;', 'let _unused = 1;')
					: document.createVersionedSnapshot().getText().replace('use z;\nuse a;', 'use a;\nuse z;');
				return { actions: [{ title: kind!, kind, edit: { edits: [{ resource: document.uri, versionId: document.createVersionedSnapshot().version, textEdit: { range: range, text } }] } }], ...noneDisposable };
			},
		}));
	},
	getSavedText: () => files.read(resource),
	getSyntaxAnalysisCount: () => syntaxAnalysisCount,
	getBundleIds: () => [
		...EditorExtensionsRegistry.getEditorContributions().map(contribution => contribution.id),
	],
	hasClipboardContribution: () => requiredEditorPart().getContribution('editor.contrib.clipboard') !== null,
	hasPlaceholderContribution: () => requiredEditorPart().getContribution('editor.contrib.placeholderText') !== null,
	switchToOther: async () => {
		const oldEditor = requiredEditorPart();
		const oldModel = oldEditor.getModel();
		if (!oldModel) throw new Error('Workbench integration editor has no model');
		const oldDom = oldEditor.getDomNode();
		await pane.setInput({ resource: URI.parse('inmemory://editor/other.ts'), label: 'other.ts', initialText: 'fn other() {\n  answer();\n}\n' }, new AbortController().signal);
		return {
			paneOwnsEditor: pane.getControl() === requiredEditorPart(),
			oldEditorDisposed: oldEditor.isDisposed,
			oldModelDisposed: oldModel.isDisposed(),
			oldDomConnected: oldDom.isConnected,
			editorCount: services.get(ICodeEditorService).listCodeEditors().length,
			value: pane.getValue(),
		};
	},
	getSelection: () => {
		const selection = requiredEditorPart().getSelection();
		if (!selection) throw new Error('Text model integration editor has no selection');
		return {
			startLineIndex: selection.startLineNumber - 1,
			startColumnIndex: selection.startColumn - 1,
			endLineIndex: selection.endLineNumber - 1,
			endColumnIndex: selection.endColumn - 1,
		};
	},
	setCursors: (positions, primaryIndex = 0) => requiredEditorPart().setSelections(primaryFirst(
		positions.map(position => Selection.fromPositions(new Position(position.lineIndex + 1, position.columnIndex + 1))),
		primaryIndex,
	)),
	revealPosition: (lineIndex, columnIndex) => requiredEditorPart().view.revealPosition(new Position(lineIndex + 1, columnIndex + 1)),
	setScrollLeft: scrollLeft => requiredEditorPart().setScrollLeft(scrollLeft),
	setScrollbar: scrollbar => requiredEditorPart().updateOptions({ scrollbar }),
	updateOptions: options => requiredEditorPart().updateOptions(options),
	runWorkbenchCommand: id => services.get(ICommandService).executeCommand(id),
	getViewSettings: () => ({
		minimap: requiredEditorPart().getOption(EditorOption.minimap).enabled,
		renderWhitespace: requiredEditorPart().getOption(EditorOption.renderWhitespace),
		renderControlCharacters: requiredEditorPart().getOption(EditorOption.renderControlCharacters),
		wordWrap: requiredEditorPart().getOption(EditorOption.wordWrap),
		wordWrapOverride: requiredEditorPart().getOption(EditorOption.wordWrapOverride2),
		wrappingColumn: requiredEditorPart().getOption(EditorOption.wrappingInfo).wrappingColumn,
	}),
	setTheme: theme => themeService.setColorTheme({ dark: darkColorTheme, light: lightColorTheme, contrast: highContrastDarkColorTheme, contrastLight: highContrastLightColorTheme }[theme]),
	setSyntaxColor: color => {
		const scopeTheme = syntaxTheme;
		scopeTheme.setColorTheme(createColorTheme({ ...scopeTheme.getColorTheme(), semanticTokenRules: [{ selector: '*', type: '*', modifiers: [], foreground: color }] }));
	},
	setSelectionColors: colors => themeService.setColorTheme(createColorTheme({
		...themeService.getColorTheme(), id: 'text-model-selection', baseTheme: themeService.getColorTheme(), colorOverrides: colors,
	})),
	setRenderRichScreenReaderContent: enabled => requiredEditorPart().updateOptions({ renderRichScreenReaderContent: enabled }),
	showViewZone: () => {
		removeViewZone();
		const domNode = h(document, 'div');
		domNode.className = 'ash-view-zone-probe';
		domNode.textContent = 'View zone';
		requiredEditorPart().changeViewZones(accessor => {
			viewZoneId = accessor.addZone({ afterLineNumber: 1, heightInPx: 500, minWidthInPx: 1_200, suppressMouseDown: true, domNode });
		});
	},
	removeViewZone,
	showAccessibleZoneWidget: () => {
		const widget = disposables.add(new class extends ZoneWidget {
			protected override _fillContainer(container: HTMLElement): void {
				const button = h(container.ownerDocument, 'button');
				button.textContent = 'Accessible zone action';
				container.append(button);
			}

			protected override _doLayout(): void { }
		}(requiredEditorPart(), { isAccessible: true, showFrame: false, showArrow: false }));
		widget.create();
		widget.show(new Position(2, 1), 1);
	},
	showWidgets: () => {
		removeWidgets();
		const contentDomNode = h(document, 'button');
		contentDomNode.className = 'ash-content-widget-probe';
		contentDomNode.textContent = 'Content widget';
		contentWidget = {
			suppressMouseDown: true,
			getId: () => 'ash.integration.contentWidget',
			getDomNode: () => contentDomNode,
			getPosition: () => ({ position: new Position(2, 3), preference: [ContentWidgetPositionPreference.EXACT] }),
		};
		const glyphDomNode = h(document, 'button');
		glyphDomNode.className = 'ash-glyph-widget-probe';
		glyphDomNode.textContent = 'G';
		glyphWidgetLineNumber = 1;
		glyphWidget = {
			getId: () => 'ash.integration.glyphWidget',
			getDomNode: () => glyphDomNode,
			getPosition: () => ({ lane: GlyphMarginLane.Center, zIndex: 10, range: new Range(glyphWidgetLineNumber, 1, glyphWidgetLineNumber, 1) }),
		};
		const editor = requiredEditorPart();
		editor.addContentWidget(contentWidget);
		editor.addGlyphMarginWidget(glyphWidget);
		glyphDecorations = editor.createDecorationsCollection([{
			range: new Range(2, 1, 2, 1),
			options: { description: 'lower integration glyph', glyphMarginClassName: 'ash-model-glyph-lower', glyphMargin: { position: GlyphMarginLane.Center }, zIndex: 1 },
		}, {
			range: new Range(2, 1, 2, 1),
			options: { description: 'higher integration glyph', glyphMarginClassName: 'ash-model-glyph-higher', glyphMargin: { position: GlyphMarginLane.Center }, zIndex: 2 },
		}]);
	},
	moveGlyphWidget: lineIndex => {
		if (!glyphWidget) throw new Error('Glyph widget probe is not installed');
		glyphWidgetLineNumber = lineIndex + 1;
		requiredEditorPart().layoutGlyphMarginWidget(glyphWidget);
	},
	removeWidgets,
	showDiagnosticMarker: () => services.get(IMarkerService).changeOne('integration', requiredEditorPart().getModel()!.uri, [{
		severity: MarkerSeverity.Error, message: 'Theme diagnostic', startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 9,
	}]),
	showModelDecorations: () => {
		removeModelDecorations();
		modelDecorations = requiredEditorPart().createDecorationsCollection([{
			range: new Range(1, 1, 1, 3),
			options: { description: 'integration inline decoration', className: 'ash-model-decoration-inline' },
		}, {
			range: new Range(2, 1, 2, 1),
			options: { description: 'integration whole-line decoration', className: 'ash-model-decoration-whole', isWholeLine: true },
		}, {
			range: new Range(3, 1, 3, 1),
			options: { description: 'integration collapsed decoration', className: 'ash-model-decoration-collapsed', showIfCollapsed: true },
		}, {
			range: new Range(1, 1, 2, 1),
			options: {
				description: 'integration line decoration',
				linesDecorationsClassName: 'ash-model-line-decoration',
				firstLineDecorationClassName: 'ash-model-first-line-decoration',
				linesDecorationsTooltip: 'Model line decoration',
			},
		}, {
			range: new Range(2, 1, 3, 1),
			options: { description: 'integration block decoration', blockClassName: 'ash-model-block-decoration', blockPadding: [1, 2, 3, 4] },
		}]);
	},
	removeModelDecorations,
	dispose: () => {
		removeViewZone();
		removeWidgets();
		removeModelDecorations();
		disposables.dispose();
	},
};

function requiredEditorPart(): ReturnType<typeof createBrowserEditorPart> {
	if (!editorPart) throw new Error("Text model integration editor is missing");
	return editorPart;
}

function removeViewZone(): void {
	if (viewZoneId === undefined || !editorPart) return;
	const id = viewZoneId;
	viewZoneId = undefined;
	editorPart.changeViewZones(accessor => accessor.removeZone(id));
}

function removeWidgets(): void {
	if (editorPart && contentWidget) editorPart.removeContentWidget(contentWidget);
	if (editorPart && glyphWidget) editorPart.removeGlyphMarginWidget(glyphWidget);
	contentWidget = undefined;
	glyphWidget = undefined;
	glyphDecorations?.clear();
	glyphDecorations = undefined;
}

function removeModelDecorations(): void {
	modelDecorations?.clear();
	modelDecorations = undefined;
}

function primaryFirst<T>(items: readonly T[], primaryIndex: number): readonly T[] {
	if (primaryIndex === 0) return Object.freeze([...items]);
	return Object.freeze([items[primaryIndex]!, ...items.slice(0, primaryIndex), ...items.slice(primaryIndex + 1)]);
}

function requiredElement(selector: string): HTMLElement {
	const element = document.querySelector<HTMLElement>(selector);
	if (!element) throw new Error(`Missing editor integration root '${selector}'`);
	return element;
}
