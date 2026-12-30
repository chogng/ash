import { WebWorkerService } from '../../../../../platform/webWorker/browser/webWorkerServiceImpl.js';
import { IWebWorkerService } from '../../../../../platform/webWorker/browser/webWorkerService.js';
import { IDialogService, DialogResult, ConfirmResult, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { DialogService } from '../../../../services/dialogs/common/dialogService.js';
import { IFilesConfigurationService } from '../../../../services/filesConfiguration/common/filesConfigurationService.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { TestQuickInputService } from '../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { registerTestComponentServices } from '../../../../test/common/testEditorServices.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { h } from '../../../../../base/browser/dom.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { darkColorTheme } from '../../../../../platform/theme/common/colorTheme.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { TextEditorSelectionSource } from '../../../../../platform/editor/common/editor.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { CommandService } from '../../../../services/commands/common/commandService.js';

import { EditorPaneSelectionChangeReason } from '../../../../common/editor.js';
import { TextFileContentSource, type ResolvedTextFileContent, type TextFileResolveRequest } from '../../../../services/textfile/common/textFileService.js';
import { type ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { TestLanguageFeaturesService as LanguageFeaturesService } from '../../../../../editor/test/common/testLanguageFeaturesService.js';
import { LanguageService } from '../../../../../editor/common/services/languageService.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Event } from '../../../../../base/common/event.js';
import { type ILanguageDiagnosticsService, type LanguageDiagnosticsPublisher, type LanguageDiagnosticSnapshot } from '../../../../services/language/common/languageDiagnosticsService.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../../editor/common/config/fontInfo.js';
import type { EditorPaneOptions, EditorPanePart, EditorPanePartOptions } from '../../../../browser/parts/editor/textResourceEditor.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IFileTextModelService, ITextModelResourceService } from '../../../../services/textmodelResolver/common/textModelResourceService.js';
import { SaveParticipantsContribution } from '../../browser/saveParticipants.js';
import '../../../codeActions/browser/codeActions.contribution.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../../services/configuration/test/common/testServices.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { TextModelResolverService } from '../../../../services/textmodelResolver/common/textModelResolverService.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { ILanguageFeatureDebounceService, LanguageFeatureDebounceService } from '../../../../../editor/common/services/languageFeatureDebounce.js';
import { ILanguageConfigurationService } from '../../../../../editor/common/languages/languageConfigurationRegistry.js';
import { ILogService, NullLoggerService } from '../../../../../platform/log/common/log.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { EditorMinimapConfiguration } from '../../../../../editor/common/config/editorConfigurationSchema.js';
import { CodeEditorConfiguration } from '../../common/editorConfiguration.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { setIconResolver } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { getIconDefinition } from '../../../../../platform/theme/common/iconRegistry.js';
import { BrowserWorkingCopyService } from '../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import { IndexedDbWorkingCopyBackupService } from '../../../../services/workingCopy/browser/indexedDbWorkingCopyBackupService.js';
import { WorkingCopyBackupTracker } from '../../../../services/workingCopy/browser/workingCopyBackupTracker.js';
import { UntitledTextEditorInput } from '../../../../services/untitled/common/untitledTextEditorInput.js';
import { UntitledTextEditorModel } from '../../../../services/untitled/common/untitledTextEditorModel.js';

const uriIdentityServices = new TestUriIdentityServices();
suiteTeardown(() => uriIdentityServices.dispose());

function createTestDom(markup: string): JSDOM {
	const dom = new JSDOM(markup);
	setIconResolver(dom.window.document, icon => getIconDefinition(icon));
	return dom;
}

const browserEnvironment = createTestDom('<!doctype html><body></body>');
browserEnvironment.window.HTMLCanvasElement.prototype.getContext = () => null;
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
	InputEvent: browserEnvironment.window.InputEvent,
	ResizeObserver: class {
		observe(): void { }
		unobserve(): void { }
		disconnect(): void { }
	},
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}

await import('../../../../../editor/editor.code.all.js');
await import('../../browser/quickaccess/gotoLineQuickAccess.js');
await import('../../browser/toggleMinimap.js');
await import('../../browser/toggleRenderWhitespace.js');
await import('../../browser/toggleRenderControlCharacter.js');
const { TextResourceEditor: EditorPane } = await import('../../../../browser/parts/editor/textResourceEditor.js');
const { TextFileEditor } = await import('../../../files/browser/editors/textFileEditor.js');
const { createBrowserEditorPart } = await import('../../browser/browserEditorPart.js');
const { CodeEditorWidget } = await import('../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js');
const { createTestCodeEditor, registerCodeEditorServices } = await import('../../../../../editor/test/browser/testCodeEditor.js');
const { BrowserTextModelService } = await import('../../../../services/textmodelResolver/browser/browserTextModelService.js');
const { BrowserTextResourceStore } = await import('../../browser/browserTextResourceStore.js');
const { EditorTextDirection } = await import('../../../../../editor/browser/view.js');
const { EditorIndentationKind } = await import('../../../../../editor/common/core/misc/indentation.js');
const { EditorLineWrapping } = await import('../../../../../editor/common/config/editorOptions.js');

suiteTeardown(() => browserEnvironment.window.close());

test('Stanza editor pane loads, lays out, focuses, hides, and clears one editor part', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const textFiles = new ImmediateTextFiles('from disk');
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using languageService = new LanguageService();
	using language = languageService.registerLanguage({ id: 'typescript', extensions: ['.ts'] });
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, { languageService });
	using services = paneServices(models);
	const pane = createPane(services, resourceStore, { textDirection: EditorTextDirection.RightToLeft, fontFamily: 'Fira Code, monospace', fontSize: 16 });
	pane.create(parent);
	pane.layout({ width: 640, height: 480 });
	await pane.setInput({
		resource: URI.file('C:\\project\\main.ts'),
		label: 'main.ts',
		initialText: 'const alpha = 1;',
	}, new AbortController().signal);

	assert.equal(pane.getValue(), 'const alpha = 1;');
	const control = pane.getControl();
	assert.ok(control instanceof CodeEditorWidget);
	assert.ok(control.getContribution('editor.contrib.findController'));
	assert.ok(control.getContribution('editor.contrib.inlayHints'));
	assert.ok(control.getContribution('store.contrib.stickyScrollController'));
	assert.deepEqual(pane.getStatus(), { lineNumber: 1, columnNumber: 1, languageId: 'typescript', encoding: 'UTF-8', endOfLine: 'LF' });
	assert.equal(parent.querySelectorAll('.stanza-editor-pane').length, 1);
	assert.equal(parent.querySelectorAll('.stanza-editor').length, 1);
	const editor = parent.querySelector<HTMLElement>('.stanza-editor')!;
	const expectedFont = h(dom.window.document, 'div');
	expectedFont.style.fontFamily = `"Fira Code", monospace, ${EDITOR_FONT_DEFAULTS.fontFamily}`;
	assert.equal(editor.dir, 'rtl');
	assert.equal(editor.style.fontFamily, expectedFont.style.fontFamily);
	assert.equal(editor.style.fontSize, '16px');
	pane.focus();
	assert.equal(dom.window.document.activeElement?.classList.contains('stanza-editor-input'), true);
	assert.equal((dom.window.document.activeElement as HTMLTextAreaElement).dir, 'rtl');
	pane.setVisible(false);
	assert.equal((parent.firstElementChild as HTMLElement).hidden, true);
	pane.setVisible(true);
	assert.equal((parent.firstElementChild as HTMLElement).hidden, false);

	pane.clearInput();
	assert.equal(pane.getValue(), '');
	await assert.rejects(() => pane.saveAs(URI.file('C:\\project\\empty.ts')), /unloaded text editor/);
	assert.equal(parent.querySelectorAll('.stanza-editor').length, 0);
	pane.dispose();
	assert.equal(parent.children.length, 0);
	dom.window.close();
});

test('Stanza editor pane updates language status when contributions register after opening', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles('fn main() {}'));
	using languageService = new LanguageService();
	using languages = languageService.registerLanguages([]);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, { languageService });
	using services = paneServices(models);
	using pane = createPane(services, resourceStore, {});
	pane.create(parent);
	await pane.setInput({ resource: URI.file('/project/main.rs') }, new AbortController().signal);
	assert.equal(pane.getStatus().languageId, 'plaintext');
	const reportedLanguages: Array<string | undefined> = [];
	using listener = pane.onDidChangeStatus(() => reportedLanguages.push(pane.getStatus().languageId));

	languages.replace([{ description: { id: 'rust', extensions: ['.rs'] } }]);
	assert.equal(pane.getStatus().languageId, 'rust');
	assert.deepEqual(reportedLanguages, ['rust']);

	pane.clearInput();
	reportedLanguages.length = 0;
	languages.replace([]);
	assert.equal(pane.getStatus().languageId, undefined);
	assert.deepEqual(reportedLanguages, []);
});

test('Stanza editor pane reports cursor navigation and edit locations', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles(Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n')));
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = paneServices(models);
	using pane = createPane(services, resourceStore, {});
	pane.create(parent);
	await pane.setInput({ resource: URI.file('/project/history.ts') }, new AbortController().signal);
	const control = pane.getControl();
	assert.ok(control instanceof CodeEditorWidget);
	const reasons: EditorPaneSelectionChangeReason[] = [];
	using listener = pane.onDidChangeSelection(reason => reasons.push(reason));

	control.setSelection(new Range(2, 1, 2, 1), 'keyboard');
	pane.restoreSelection(new Range(15, 2, 15, 2), TextEditorSelectionSource.NAVIGATION);
	control.executeEdits('keyboard', [{ range: new Range(15, 2, 15, 2), text: 'x' }]);
	pane.restoreSelection(new Range(5, 1, 5, 1), TextEditorSelectionSource.PROGRAMMATIC);

	assert.equal(pane.getSelection()?.startLineNumber, 5);
	assert.ok(reasons.includes(EditorPaneSelectionChangeReason.USER));
	assert.ok(reasons.includes(EditorPaneSelectionChangeReason.NAVIGATION));
	assert.ok(reasons.includes(EditorPaneSelectionChangeReason.EDIT));
	assert.ok(reasons.includes(EditorPaneSelectionChangeReason.PROGRAMMATIC));
});

test('open code editor applies live view settings and actions without replacing its control', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles('a long line of text'));
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = paneServices(models);
	const configuration = services.get(IConfigurationService);
	await configuration.updateValue(CodeEditorConfiguration.findGlobalClipboard, false);
	await configuration.updateValue(CodeEditorConfiguration.selectionClipboard, false);
	await configuration.updateValue(CodeEditorConfiguration.lineNumbers, false);
	await configuration.updateValue(CodeEditorConfiguration.wordWrap, EditorLineWrapping.On);
	await configuration.updateValue(EditorMinimapConfiguration.enabled, false);
	await configuration.updateValue(EditorMinimapConfiguration.side, 'left');
	await configuration.updateValue(EditorMinimapConfiguration.maxColumn, 20);
	await configuration.updateValue(EditorMinimapConfiguration.scale, 2);
	await configuration.updateValue(EditorMinimapConfiguration.autohide, 'mouseover');
	await configuration.updateValue(EditorMinimapConfiguration.showMarkSectionHeaders, false);
	await configuration.updateValue(EditorMinimapConfiguration.sectionHeaderFontSize, 16);
	using pane = createPane(services, resourceStore, {});
	pane.create(parent);
	await pane.setInput({ resource: URI.file('/project/settings.ts') }, new AbortController().signal);
	const control = pane.getControl();
	assert.ok(control instanceof CodeEditorWidget);
	assert.equal(control.getOption(EditorOption.lineNumbers).renderType, 0);
	assert.equal(control.getOption(EditorOption.fontSize), EDITOR_FONT_DEFAULTS.fontSize);
	assert.equal(control.getRawOptions().lineHeight, 0);
	assert.equal(control.getOption(EditorOption.wordWrap), 'on');
	assert.equal(control.getOption(EditorOption.find).globalFindClipboard, false);
	assert.equal(control.getOption(EditorOption.selectionClipboard), false);
	assert.equal(control.getOption(EditorOption.minimap).enabled, false);
	assert.equal(control.getOption(EditorOption.minimap).side, 'left');
	assert.equal(control.getOption(EditorOption.minimap).maxColumn, 20);
	assert.equal(control.getOption(EditorOption.minimap).scale, 2);
	assert.equal(control.getOption(EditorOption.minimap).autohide, 'mouseover');
	assert.equal(control.getOption(EditorOption.minimap).showMarkSectionHeaders, false);
	assert.equal(control.getOption(EditorOption.minimap).sectionHeaderFontSize, 16);

	await configuration.updateValue(CodeEditorConfiguration.findGlobalClipboard, true);
	await configuration.updateValue(CodeEditorConfiguration.selectionClipboard, true);
	await configuration.updateValue(CodeEditorConfiguration.lineNumbers, true);
	await configuration.updateValue(CodeEditorConfiguration.wordWrap, EditorLineWrapping.Off);
	await configuration.updateValue(EditorMinimapConfiguration.enabled, true);
	await configuration.updateValue(EditorMinimapConfiguration.size, 'fit');
	await configuration.updateValue(EditorMinimapConfiguration.maxColumn, 40);
	await configuration.updateValue(EditorMinimapConfiguration.scale, 1);
	await configuration.updateValue(EditorMinimapConfiguration.autohide, 'scroll');
	await configuration.updateValue(EditorMinimapConfiguration.showRegionSectionHeaders, false);
	await configuration.updateValue(EditorMinimapConfiguration.showMarkSectionHeaders, true);
	await configuration.updateValue(EditorMinimapConfiguration.markSectionHeaderRegex, 'PART (?<label>.*)');
	await configuration.updateValue(EditorMinimapConfiguration.sectionHeaderFontSize, 12);
	await configuration.updateValue(EditorMinimapConfiguration.sectionHeaderLetterSpacing, 2);
	assert.equal(pane.getControl(), control);
	assert.equal(control.getOption(EditorOption.lineNumbers).renderType, 1);
	assert.equal(control.getOption(EditorOption.wordWrap), 'off');
	assert.equal(control.getOption(EditorOption.find).globalFindClipboard, true);
	assert.equal(control.getOption(EditorOption.selectionClipboard), true);
	assert.equal(control.getOption(EditorOption.minimap).enabled, true);
	assert.equal(control.getOption(EditorOption.minimap).size, 'fit');
	assert.equal(control.getOption(EditorOption.minimap).maxColumn, 40);
	assert.equal(control.getOption(EditorOption.minimap).scale, 1);
	assert.equal(control.getOption(EditorOption.minimap).autohide, 'scroll');
	assert.equal(control.getOption(EditorOption.minimap).showRegionSectionHeaders, false);
	assert.equal(control.getOption(EditorOption.minimap).showMarkSectionHeaders, true);
	assert.equal(control.getOption(EditorOption.minimap).markSectionHeaderRegex, 'PART (?<label>.*)');
	assert.equal(control.getOption(EditorOption.minimap).sectionHeaderFontSize, 12);
	assert.equal(control.getOption(EditorOption.minimap).sectionHeaderLetterSpacing, 2);
	assert.equal(control.getOption(EditorOption.renderWhitespace), 'selection');
	assert.equal(control.getOption(EditorOption.renderControlCharacters), true);
	await configuration.updateValue(CodeEditorConfiguration.fontFamily, 'Arial');
	await configuration.updateValue(CodeEditorConfiguration.fontSize, 18);
	await configuration.updateValue(CodeEditorConfiguration.lineHeight, 28);
	await configuration.updateValue(CodeEditorConfiguration.fontLigatures, true);
	assert.equal(pane.getControl(), control);
	assert.deepEqual({
		family: control.getOption(EditorOption.fontFamily),
		size: control.getOption(EditorOption.fontSize),
		lineHeight: control.getOption(EditorOption.lineHeight),
		ligatures: control.getOption(EditorOption.fontLigatures),
	}, { family: 'Arial', size: 18, lineHeight: 28, ligatures: '"liga" on, "calt" on' });
	await configuration.updateValue(CodeEditorConfiguration.fontFamily, '');
	await configuration.updateValue(CodeEditorConfiguration.lineHeight, 0);
	assert.equal(control.getOption(EditorOption.fontFamily), EDITOR_FONT_DEFAULTS.fontFamily);
	assert.notEqual(control.getOption(EditorOption.lineHeight), 0);
	await services.get(ICommandService).executeCommand('editor.action.toggleRenderWhitespace');
	assert.equal(configuration.getValue(CodeEditorConfiguration.renderWhitespace), 'none');
	assert.equal(control.getOption(EditorOption.renderWhitespace), 'none');
	await services.get(ICommandService).executeCommand('editor.action.toggleRenderWhitespace');
	assert.equal(control.getOption(EditorOption.renderWhitespace), 'all');
	await services.get(ICommandService).executeCommand('editor.action.toggleRenderControlCharacter');
	assert.equal(configuration.getValue(CodeEditorConfiguration.renderControlCharacters), false);
	assert.equal(control.getOption(EditorOption.renderControlCharacters), false);
	await services.get(ICommandService).executeCommand('editor.action.toggleMinimap');
	assert.equal(configuration.getValue(EditorMinimapConfiguration.enabled), false);
	assert.equal(control.getOption(EditorOption.minimap).enabled, false);
	await services.get(ICommandService).executeCommand('editor.action.toggleMinimap');
	assert.equal(configuration.getValue(EditorMinimapConfiguration.enabled), true);
	assert.equal(control.getOption(EditorOption.minimap).enabled, true);
});

test('font, wrapping, Tab completion and format-on-type settings follow resource language without replacing the control', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles('font scope'));
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using parentServices = paneServices(models);
	using services = parentServices.createChild();
	using configuration = new WorkbenchConfigurationService({
		source: JSON.stringify({
			'editor.fontSize': 17,
			'[plaintext]': {
				'editor.fontSize': 23,
				'editor.fontFamily': 'Arial',
				'editor.wordWrap': 'bounded',
				'editor.wordWrapColumn': 36,
				'editor.minimap.maxColumn': 20,
				'editor.formatOnType': true,
				'editor.tabCompletion': 'onlySnippets',
			},
			'[settings-font-other]': {
				'editor.fontSize': 29,
				'editor.minimap.maxColumn': 60,
				'editor.wordWrap': 'off',
				'editor.formatOnType': false,
				'editor.tabCompletion': 'off',
			},
		})
	});
	services.registerInstance(IConfigurationService, configuration);
	using language = services.get(ILanguageService).registerLanguage({ id: 'settings-font-other' });
	using pane = createPane(services, resourceStore, {});
	pane.create(dom.window.document.querySelector<HTMLElement>('main')!);
	await pane.setInput({ resource: URI.file('/project/scoped-font.txt'), languageId: 'plaintext' }, new AbortController().signal);
	const control = pane.getControl();
	assert.ok(control instanceof CodeEditorWidget);
	assert.deepEqual([control.getOption(EditorOption.fontSize), control.getOption(EditorOption.fontFamily)], [23, 'Arial']);
	assert.equal(control.getOption(EditorOption.wordWrap), 'bounded');
	assert.equal(control.getOption(EditorOption.wordWrapColumn), 36);
	assert.equal(control.getOption(EditorOption.minimap).maxColumn, 20);
	assert.equal(control.getOption(EditorOption.formatOnType), true);
	assert.equal(control.getOption(EditorOption.tabCompletion), 'onlySnippets');
	await configuration.updateValue('editor.fontSize', 26, { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	await configuration.updateValue('editor.wordWrap', 'on', { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	assert.equal(control.getOption(EditorOption.wordWrap), 'on');
	assert.equal(control.getOption(EditorOption.fontSize), 26);
	await configuration.updateValue('editor.minimap.maxColumn', 30, { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	assert.equal(control.getOption(EditorOption.minimap).maxColumn, 30);
	control.getModel()!.setLanguage('settings-font-other');
	assert.equal(control.getOption(EditorOption.minimap).maxColumn, 60);
	assert.equal(control.getOption(EditorOption.fontSize), 29);
	assert.equal(control.getOption(EditorOption.formatOnType), false);
	assert.equal(control.getOption(EditorOption.tabCompletion), 'off');
	assert.equal(control.getOption(EditorOption.wordWrap), 'off');
	await configuration.updateValue('editor.fontSize', 28, { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	assert.equal(control.getOption(EditorOption.fontSize), 29, 'an unrelated language cannot update this control');
	await configuration.updateValue('editor.wordWrapColumn', 48, { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	await configuration.updateValue('editor.tabCompletion', 'on', { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	assert.equal(control.getOption(EditorOption.wordWrap), 'off');
	assert.equal(control.getOption(EditorOption.tabCompletion), 'off');
	control.getModel()!.setLanguage('plaintext');
	assert.equal(control.getOption(EditorOption.fontSize), 28);
	assert.equal(control.getOption(EditorOption.wordWrap), 'on');
	assert.equal(control.getOption(EditorOption.wordWrapColumn), 48);
	assert.equal(control.getOption(EditorOption.formatOnType), true);
	assert.equal(control.getOption(EditorOption.tabCompletion), 'on');
	await configuration.updateValue('editor.tabCompletion', 'onlySnippets', { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	assert.equal(control.getOption(EditorOption.tabCompletion), 'onlySnippets');
	await configuration.updateValue('editor.formatOnType', false, { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	assert.equal(control.getOption(EditorOption.formatOnType), false);
	assert.equal(pane.getControl(), control);
	pane.clearInput();
	await configuration.updateValue('editor.fontSize', 30, { overrideIdentifier: 'plaintext' }, ConfigurationTarget.USER_LOCAL);
	assert.equal(pane.getControl(), undefined);
});

test('Workbench Go to Line command opens colon Quick Access and commits the active editor position', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles(['first', 'second', ...Array.from({ length: 100 }, () => 'line')].join('\n')));
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using parentServices = paneServices(models);
	using services = parentServices.createChild();
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	using quickInput = new TestQuickInputService({ instantiationService: services, container: dom.window.document.body });
	services.registerInstance(IQuickInputService, quickInput);
	const quickAccess = services.get(IQuickInputService).quickAccess;
	using pane = createPane(services, resourceStore, {
		createPart: options => createBrowserEditorPart(services, options),
		showUnicodeHighlights: false,
	});
	pane.create(parent);
	pane.layout({ width: 600, height: 100 });
	await pane.setInput({ resource: URI.file('/project/goto.ts') }, new AbortController().signal);
	pane.focus();

	await services.get(ICommandService).executeCommand('workbench.action.gotoLine');
	const editor = pane.getControl();
	assert.ok(editor instanceof CodeEditorWidget);
	const input = dom.window.document.querySelector<HTMLInputElement>('.ash-quick-input-host input')!;
	assert.ok(input);
	assert.equal(input.value, ':');
	assert.equal(dom.window.document.activeElement, input);
	assert.equal(parent.querySelectorAll('.stanza-editor-goto-line-widget.visible').length, 0);
	input.value = ':2:3';
	input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	assert.deepEqual(editor.getPosition(), new Position(1, 1));
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	assert.deepEqual(editor.getPosition(), new Position(2, 3));
	assert.ok(editor.hasTextFocus());

	editor.setScrollTop(0);
	await commands.executeCommand('workbench.action.gotoLine');
	const preview = dom.window.document.querySelector<HTMLInputElement>('.ash-quick-input-host input')!;
	preview.value = ':80';
	preview.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	assert.ok(editor.getScrollTop() > 0);
	preview.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal(editor.getScrollTop(), 0);
	assert.deepEqual(editor.getPosition(), new Position(2, 3));
	assert.ok(editor.hasTextFocus());

	await commands.executeCommand('workbench.action.gotoLine');
	pane.clearInput();
	assert.equal(quickInput.currentQuickInput, undefined);
});

test('Stanza editor pane switches files without leaving the old model, DOM, or keyboard focus behind', async () => {
	const dom = createTestDom('<!doctype html><body><main></main><button id="outside">Outside</button></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles('first file'));
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = paneServices(models);
	const parts: InstanceType<typeof CodeEditorWidget>[] = [];
	const pane = createPane(services, resourceStore, {
		createPart: options => {
			const part = createTestCodeEditor(options);
			parts.push(part);
			return part;
		},
	});
	try {
		pane.create(parent);
		pane.layout({ width: 640, height: 320 });
		await pane.setInput({ resource: URI.file('/project/first.ts'), label: 'first.ts' }, new AbortController().signal);
		const first = parts[0]!;
		const oldModel = first.getModel();
		assert.ok(oldModel);
		const oldDom = first.getDomNode();
		first.focus();
		assert.equal(first.hasTextFocus(), true);

		await pane.setInput({ resource: URI.file('/project/second.ts'), label: 'second.ts', initialText: 'second file' }, new AbortController().signal);

		assert.deepEqual({
			value: pane.getValue(),
			parts: parts.length,
			oldEditorDisposed: first.isDisposed,
			oldModelDisposed: oldModel.isDisposed(),
			oldDomConnected: oldDom.isConnected,
			mountedEditors: parent.querySelectorAll('.stanza-editor').length,
			newEditorFocused: parts[1]?.hasTextFocus(),
		}, {
			value: 'second file',
			parts: 2,
			oldEditorDisposed: true,
			oldModelDisposed: true,
			oldDomConnected: false,
			mountedEditors: 1,
			newEditorFocused: true,
		});

		const second = parts[1]!;
		const secondModel = second.getModel();
		assert.ok(secondModel);
		const outside = dom.window.document.querySelector<HTMLButtonElement>('#outside')!;
		outside.focus();
		assert.equal(dom.window.document.activeElement, outside);
		await pane.setInput({ resource: URI.file('/project/third.ts'), label: 'third.ts', initialText: 'third file' }, new AbortController().signal);
		assert.deepEqual({
			value: pane.getValue(),
			oldEditorDisposed: second.isDisposed,
			oldModelDisposed: secondModel.isDisposed(),
			mountedEditors: parent.querySelectorAll('.stanza-editor').length,
			focusStayedOutside: dom.window.document.activeElement === outside,
		}, {
			value: 'third file',
			oldEditorDisposed: true,
			oldModelDisposed: true,
			mountedEditors: 1,
			focusStayedOutside: true,
		});
	} finally {
		pane.dispose();
		dom.window.close();
	}
});

test('Stanza editor pane acquires the Workbench language service for its detected model', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const textFiles = new ImmediateTextFiles('const value = 1;');
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using languageService = new LanguageService();
	using language = languageService.registerLanguage({ id: 'typescript', extensions: ['.ts'] });
	using languages = new LanguageFeaturesService();
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, { languageService, languageFeaturesService: languages });
	using services = paneServices(models, languages);
	const diagnostics = new RecordingLanguageDiagnosticsService();
	const pane = createPane(services, resourceStore, { languageDiagnosticsService: diagnostics });
	pane.create(parent);
	const resource = URI.file('C:\\project\\main.ts');

	await pane.setInput({ resource }, new AbortController().signal);

	assert.deepEqual(diagnostics.acquired.map(entry => ({ resource: entry.resource.toString(), languageId: entry.languageId })), [{ resource: resource.toString(), languageId: 'typescript' }]);
	assert.equal(diagnostics.activeAcquisitions, 1);
	pane.clearInput();
	assert.equal(diagnostics.activeAcquisitions, 0);
	pane.dispose();
	dom.window.close();
});

class RecordingLanguageDiagnosticsService implements ILanguageDiagnosticsService {
	declare readonly _serviceBrand: undefined;
	readonly acquired: Array<{ readonly resource: URI; readonly languageId: string; readonly model: TextModel; }> = [];
	activeAcquisitions = 0;
	readonly onDidChangeDiagnostics = () => toDisposable(() => undefined);
	acquire(resource: URI, languageId: string, model: TextModel) {
		this.acquired.push({ resource, languageId, model });
		this.activeAcquisitions += 1;
		return toDisposable(() => { this.activeAcquisitions -= 1; });
	}
	createPublisher(): LanguageDiagnosticsPublisher { return { update: () => undefined, dispose: () => undefined, [Symbol.dispose]: () => undefined }; }
	getDiagnostics(): LanguageDiagnosticSnapshot | undefined { return undefined; }
	getAllDiagnostics(): readonly LanguageDiagnosticSnapshot[] { return []; }
	getPendingDocumentClose(): undefined { return undefined; }
	isAwaitingServerDiagnostics(): boolean { return false; }
	isDocumentSynchronized(): boolean { return false; }
}

test('Stanza editor pane releases a load cancelled before content resolution', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const pending = deferred<ResolvedTextFileContent>();
	const textFiles = { _serviceBrand: undefined, onDidSave: Event.None, onDidChangeFiles: inertFileChanges, resolve: () => pending.promise, save: async () => ({ revision: undefined }) };
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = paneServices(models);
	const pane = createPane(services, resourceStore, {});
	pane.create(parent);
	const controller = new AbortController();
	const opening = pane.setInput({ resource: URI.file('C:\\project\\slow.ts') }, controller.signal);
	controller.abort();
	pending.resolve({
		resource: URI.file('C:\\project\\slow.ts'),
		text: 'late',
		source: TextFileContentSource.FileSystem,
		revision: 'revision-1',
		encoding: 'utf8',
	});

	await assert.rejects(opening, isCancellationError);
	assert.equal(parent.querySelectorAll('.stanza-editor').length, 0);
	pane.dispose();
	dom.window.close();
});

for (const close of ['abort', 'clear', 'dispose'] as const) {
	test(`text pane releases provider content that arrives after ${close}`, async () => {
		const dom = createTestDom('<!doctype html><body><main></main></body>');
		using closeWindow = toDisposable(() => dom.window.close());
		const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles(''));
		using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
		using services = paneServices(models);
		const pending = deferred<TextModel>();
		using provider = services.get(ITextModelService).registerTextModelContentProvider('review', { provideTextContent: () => pending.promise });
		let parts = 0;
		using pane = createPane(services, resourceStore, { createPart: () => { parts++; return createInertEditorPart(); } });
		pane.create(dom.window.document.querySelector<HTMLElement>('main')!);
		const controller = new AbortController();
		const opening = pane.setInput({ resource: URI.parse('review:/late.txt') }, controller.signal);
		if (close === 'abort') controller.abort();
		if (close === 'clear') pane.clearInput();
		if (close === 'dispose') pane.dispose();
		using text = new TextModel('late content');
		pending.resolve(text);
		await assert.rejects(opening, isCancellationError);
		assert.deepEqual([parts, text.isDisposed(), pane.getControl()], [0, true, undefined]);
	});
}

test('restored untitled editor inputs retain their draft content, language and editable working copy', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles('unrelated file content'));
	using languages = new LanguageService();
	using language = languages.registerLanguage({ id: 'typescript' });
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, { languageService: languages });
	using services = paneServices(models);
	const resource = URI.parse('untitled:/Untitled-7');
	using draft = services.createInstance(UntitledTextEditorModel, resource, 'Recovered', 'recovered draft 内容', 'typescript');
	using input = new UntitledTextEditorInput(draft);
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using pane = createPane(services, resourceStore, { workingCopyService: copies });
	pane.create(dom.window.document.querySelector<HTMLElement>('main')!);
	await pane.setInput(input, new AbortController().signal);

	assert.equal(pane.getValue(), 'recovered draft 内容');
	assert.equal(pane.getStatus().languageId, 'typescript');
	assert.equal(pane.isDirty, true);
	const control = pane.getControl();
	assert.ok(control instanceof CodeEditorWidget);
	assert.equal(control.getOption(EditorOption.readOnly), false);
	assert.equal(copies.get(resource)[0], pane.workingCopy);
	assert.equal(pane.workingCopy?.backupKind, 'text');
	await draft.resolve();
	assert.equal(draft.textEditorModel, models.getModel(resource));
	pane.workingCopy!.restoreBackup('edited after recovery');
	assert.equal(draft.textEditorModel!.getValue(), 'edited after recovery');

	pane.clearInput();
	assert.deepEqual(copies.get(resource), []);
	assert.equal(draft.textEditorModel!.getValue(), 'edited after recovery');
});

test('Stanza editor pane saves and reverts its shared model reference', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const textFiles = new ImmediateTextFiles('from disk');
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = paneServices(models);
	const resource = URI.file('C:\\project\\main.ts');
	const reference = await models.acquire({ resource }, new AbortController().signal);
	const pane = createPane(services, resourceStore, {});
	pane.create(parent);
	await pane.setInput({ resource, label: 'main.ts' }, new AbortController().signal);

	reference.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (4) + 1)),
		text: 'saved',
	}]);
	assert.equal(pane.isDirty, true);
	await pane.save();
	assert.deepEqual(textFiles.savedTexts, ['saved disk']);
	assert.equal(pane.isDirty, false);

	reference.model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (5) + 1)),
		text: ' locally',
	}]);
	textFiles.setText('from disk');
	await pane.revert();
	assert.equal(pane.getValue(), 'from disk');
	assert.equal(pane.isDirty, false);

	reference.dispose();
	pane.dispose();
	dom.window.close();
});

test('acknowledged text saves cannot replay an older crash backup before the clean timer', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	const resource = URI.parse('ash-userdata:/user/keybindings.json');
	const textFiles = new ImmediateTextFiles('original');
	const store = new BrowserTextResourceStore(textFiles);
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using backups = new IndexedDbWorkingCopyBackupService('save-acknowledgement', undefined);
	const timers = new Map<number, () => void>();
	let nextTimer = 0;
	const clock = {
		setTimeout(callback: () => void): number { const id = ++nextTimer; timers.set(id, callback); return id; },
		clearTimeout(id: number): void { timers.delete(id); },
	};
	using tracker = new WorkingCopyBackupTracker(copies, backups, clock as unknown as Window);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, store, {});
	using completion = models.addSaveCompletionParticipant({ prepare: (model, signal, recovery) => tracker.prepareSave(model, signal, recovery) });
	using services = paneServices(models);
	using pane = createPane(services, store, { workingCopyService: copies, createPart: createInertEditorPart });
	try {
		pane.create(dom.window.document.querySelector<HTMLElement>('main')!);
		await pane.setInput({ resource }, new AbortController().signal);
		using reference = await models.acquire({ resource }, new AbortController().signal);
		reference.model.setValue('older dirty content');
		await tracker.flush();
		assert.equal((await backups.list())[0]?.content, 'older dirty content');

		reference.model.setValue('first saved content');
		await pane.save();
		reference.model.setValue('latest saved content');
		await pane.save();
		assert.deepEqual([textFiles.savedTexts.at(-1), pane.isDirty], ['latest saved content', false]);

		// Reload can interrupt the debounce timer after the save has already acknowledged success.
		tracker.completeShutdown();
		using restoredModels = uriIdentityServices.createInstance(BrowserTextModelService, store, {});
		using restoredServices = paneServices(restoredModels);
		using restoredPane = createPane(restoredServices, store, { createPart: createInertEditorPart });
		restoredPane.create(dom.window.document.createElement('main'));
		await restoredPane.setInput({ resource }, new AbortController().signal);
		using restoredReference = await restoredModels.acquire({ resource }, new AbortController().signal);
		for (const backup of await backups.list()) {
			restoredPane.workingCopy!.restoreBackup(backup.content);
		}
		assert.deepEqual([restoredReference.model.getText(), restoredPane.isDirty], ['latest saved content', false]);
	} finally {
		dom.window.close();
	}
});

test('editor save cancels when a participant switches the pane input without writing either dirty model', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	try {
		const textFiles = new ImmediateTextFiles('original');
		const store = new BrowserTextResourceStore(textFiles);
		using models = uriIdentityServices.createInstance(BrowserTextModelService, store, {});
		using services = paneServices(models);
		const first = URI.file('/project/first.txt');
		const second = URI.file('/project/second.txt');
		using pane = createPane(services, store, {
			createPart: options => {
				options.registerBeforeSave?.(() => pane.setInput({ resource: second }, new AbortController().signal));
				return createInertEditorPart();
			}
		});
		pane.create(dom.window.document.querySelector<HTMLElement>('main')!);
		await pane.setInput({ resource: first }, new AbortController().signal);
		using firstReference = await models.acquire({ resource: first }, new AbortController().signal);
		using secondReference = await models.acquire({ resource: second }, new AbortController().signal);
		firstReference.model.setValue('first dirty');
		secondReference.model.setValue('second dirty');
		await assert.rejects(pane.save(), isCancellationError);
		assert.deepEqual({ writes: textFiles.savedTexts, first: firstReference.isDirty, second: secondReference.isDirty }, { writes: [], first: true, second: true });
	} finally { dom.window.close(); }
});

test('Stanza editor pane saves through the shared whitespace participant', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const textFiles = new ImmediateTextFiles('alpha  \n beta\t\n');
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using parentServices = paneServices(models);
	using configuration = new WorkbenchConfigurationService();
	using services = parentServices.createChild();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IFileTextModelService, models);
	await services.get(IConfigurationService).updateValue('files.trimTrailingWhitespace', true);
	using participants = services.createInstance(SaveParticipantsContribution);
	using pane = createPane(services, resourceStore, { createPart: createInertEditorPart });
	pane.create(parent);
	await pane.setInput({ resource: URI.file('C:\\project\\trim.ts') }, new AbortController().signal);

	await pane.save();

	assert.deepEqual(textFiles.savedTexts, ['alpha\n beta\n']);
	pane.dispose();
	dom.window.close();
});

test('Stanza editor pane saves through the shared final newline participant', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const textFiles = new ImmediateTextFiles('alpha');
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using parentServices = paneServices(models);
	using configuration = new WorkbenchConfigurationService();
	using services = parentServices.createChild();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IFileTextModelService, models);
	await services.get(IConfigurationService).updateValue('files.insertFinalNewline', true);
	using participants = services.createInstance(SaveParticipantsContribution);
	using pane = createPane(services, resourceStore, { createPart: createInertEditorPart });
	pane.create(parent);
	await pane.setInput({ resource: URI.file('C:\\project\\final-newline.ts') }, new AbortController().signal);

	await pane.save();

	assert.deepEqual(textFiles.savedTexts, ['alpha\n']);
	pane.dispose();
	dom.window.close();
});

test('Stanza editor pane resolves extension first-line languages after loading an unknown file', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const textFiles = new ImmediateTextFiles("#!/usr/bin/env demo\nprint('ok')");
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using languageService = new LanguageService();
	using languages = new LanguageFeaturesService();
	using registration = languageService.registerLanguage({ id: 'demo', firstLine: '#!.*\\bdemo' }, { priority: 100 });
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, { languageService, languageFeaturesService: languages });
	using services = paneServices(models, languages);
	let languageId: string | undefined;
	const pane = createPane(services, resourceStore, {
		createPart: options => {
			languageId = options.model?.getLanguageId();
			return createInertEditorPart();
		},
	});
	pane.create(parent);

	await pane.setInput({ resource: URI.file('C:\\project\\script.cgi') }, new AbortController().signal);

	assert.equal(languageId, 'demo');
	pane.dispose();
	dom.window.close();
});

test('Stanza editor pane forwards Workbench editor preferences to each created part', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const textFiles = new ImmediateTextFiles('const value = 1;');
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = paneServices(models);
	await services.get(IConfigurationService).updateValue(CodeEditorConfiguration.colorDecoratorsLimit, 250);
	let received: EditorPanePartOptions | undefined;
	const pane = createPane(services, resourceStore, {
		fontFamily: 'Fira Code, monospace',
		fontSize: 16,
		lineHeight: 26,
		fontLigatures: true,
		experimentalGpuAcceleration: 'on',
		lineWrapping: EditorLineWrapping.On,
		minimap: { enabled: false },
		renderLineHighlight: 'none',
		renderLineHighlightOnlyWhenFocus: true,
		cursorStyle: 'block-outline',
		cursorBlinking: 'solid',
		cursorSmoothCaretAnimation: 'explicit',
		cursorWidth: 3,
		cursorHeight: 18,
		lineNumbers: 'off',
		guides: { indentation: false },
		bracketPairColorization: { enabled: false },
		matchBrackets: 'near',
		stickyScroll: { enabled: false },
		suggestions: false,
		inlineCompletions: false,
		parameterHints: false,
		inlayHints: { enabled: 'off' },
		codeLens: false,
		colorDecorators: false,
		colorDecoratorsActivatedOn: 'click',
		defaultColorDecorators: 'always',
		formatOnSave: true,
		find: {
			seedSearchStringFromSelection: 'never',
			autoFindInSelection: 'always',
			loop: false,
		},
		indentation: { kind: EditorIndentationKind.Tabs, tabSize: 2 },
		showUnicodeHighlights: false,
		createPart: options => {
			received = options;
			return createInertEditorPart();
		},
	});
	pane.create(parent);
	await pane.setInput({ resource: URI.file('C:\\project\\configured.ts'), label: 'Configured file', readOnly: true }, new AbortController().signal);

	assert.equal(received?.ariaLabel, 'Configured file');
	assert.equal(received?.readOnly, true);
	assert.equal(received?.lineWrapping, EditorLineWrapping.On);
	assert.equal(received?.fontFamily, 'Fira Code, monospace');
	assert.equal(received?.fontSize, 16);
	assert.equal(received?.lineHeight, 26);
	assert.equal(received?.fontLigatures, true);
	assert.equal(received?.experimentalGpuAcceleration, 'on');
	assert.deepEqual(received?.minimap, { enabled: false });
	assert.equal(received?.renderLineHighlight, 'none');
	assert.equal(received?.renderLineHighlightOnlyWhenFocus, true);
	assert.equal(received?.cursorStyle, 'block-outline');
	assert.equal(received?.cursorBlinking, 'solid');
	assert.equal(received?.cursorSmoothCaretAnimation, 'explicit');
	assert.equal(received?.cursorWidth, 3);
	assert.equal(received?.cursorHeight, 18);
	assert.equal(received?.lineNumbers, 'off');
	assert.deepEqual(received?.guides, { indentation: false });
	assert.deepEqual(received?.bracketPairColorization, { enabled: false });
	assert.equal(received?.matchBrackets, 'near');
	assert.deepEqual(received?.stickyScroll, { enabled: false });
	assert.equal(received?.suggestions, false);
	assert.equal(received?.inlineCompletions, false);
	assert.deepEqual(received?.parameterHints, { enabled: false });
	assert.deepEqual(received?.inlayHints, { enabled: 'off' });
	assert.equal(received?.codeLens, false);
	assert.equal(received?.colorDecorators, false);
	assert.equal(received?.colorDecoratorsActivatedOn, 'click');
	assert.equal(received?.colorDecoratorsLimit, 250);
	assert.equal(received?.defaultColorDecorators, 'always');
	assert.equal(received?.formatOnSave, true);
	assert.deepEqual(received?.find, {
		globalFindClipboard: false,
		seedSearchStringFromSelection: 'never',
		autoFindInSelection: 'always',
		loop: false,
	});
	assert.deepEqual(received?.indentation, { kind: EditorIndentationKind.Tabs, tabSize: 2 });
	assert.equal(received?.showUnicodeHighlights, false);
	pane.dispose();
	dom.window.close();
});

test('Workbench owns the code editor save shortcut and reports failures', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const textFiles = new ImmediateTextFiles('alpha');
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = paneServices(models);
	const errors: unknown[] = [];
	const failedResources: (URI | undefined)[] = [];
	const pane = createPane(services, resourceStore, {
		onSaveError: (error, resource) => { errors.push(error); failedResources.push(resource); },
	});
	pane.create(parent);
	await pane.setInput({ resource: URI.file('C:\\project\\save.ts') }, new AbortController().signal);

	const input = parent.querySelector<HTMLTextAreaElement>('.stanza-editor-input')!;
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: 's' }));
	await waitFor(() => textFiles.savedTexts.length === 1);
	assert.equal(parent.querySelector('.stanza-editor-accessibility-status')?.textContent, 'Saved');

	textFiles.failSave = true;
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: 's' }));
	await waitFor(() => errors.length === 1);
	assert.equal(failedResources[0]?.toString(), pane.workingCopy?.resource.toString());
	assert.equal(parent.querySelector('.stanza-editor-accessibility-status')?.textContent, 'Save failed: conflict');
	await assert.rejects(pane.save(), error => error instanceof Error && error.message === 'conflict' && !isCancellationError(error));

	pane.dispose();
	dom.window.close();
});

for (const configuredReadonly of [false, true]) test(`dismissing a ${configuredReadonly ? 'configured read-only' : 'failed file'} save keeps dirty content and rejects as cancellation`, async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	using browser = toDisposable(() => dom.window.close());
	const textFiles = new ImmediateTextFiles('on disk');
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using parentServices = paneServices(models);
	using services = parentServices.createChild();
	using dialogs = new DialogService();
	services.registerInstance(IDialogService, dialogs);
	let readonly = false;
	services.registerInstance(IFilesConfigurationService, { _serviceBrand: undefined, onDidChangeReadonly: Event.None, isReadonly: () => readonly });
	services.registerInstance(IFileDialogService, {
		_serviceBrand: undefined,
		pickFolderAndOpen: async () => assert.fail('Unexpected folder dialog'), pickWorkspaceAndOpen: async () => assert.fail('Unexpected workspace dialog'),
		pickFileToSave: async () => assert.fail('Unexpected Save As'), showSaveConfirm: async () => ConfirmResult.CANCEL,
		showSaveDialog: async () => assert.fail('Unexpected save dialog'), showOpenDialog: async () => assert.fail('Unexpected open dialog'),
	});
	using pane = registerTestComponentServices(services).createInstance(TextFileEditor, resourceStore, { createPart: createInertEditorPart });
	pane.create(dom.window.document.querySelector<HTMLElement>('main')!);
	const resource = URI.file('/project/readonly.txt');
	await pane.setInput({ resource }, new AbortController().signal);
	using reference = await models.acquire({ resource }, new AbortController().signal);
	reference.model.setValue('unsaved edits');
	assert.equal(pane.isDirty, true);
	textFiles.failSave = true; readonly = configuredReadonly;
	const rejected = assert.rejects(pane.save(), error => isCancellationError(error) && error.cause instanceof Error && (configuredReadonly ? /read-only/.test(error.cause.message) : error.cause.message === 'conflict'));
	await waitFor(() => dialogs.model.dialogs.length === 1);
	assert.equal(dialogs.model.dialogs[0]!.request.title, 'Could not save file');
	dialogs.model.dialogs[0]!.close({ button: DialogResult.Cancel });
	await rejected;
	assert.equal(dialogs.model.dialogs.length, 0);
	assert.equal(pane.isDirty, true); assert.equal(reference.model.getValue(), 'unsaved edits');
	assert.deepEqual(textFiles.savedTexts, []);
	// A subsequent explicit save still works; dismissing did not mark the copy saved.
	textFiles.failSave = false; readonly = false;
	await pane.save(); assert.equal(pane.isDirty, false); assert.deepEqual(textFiles.savedTexts, ['unsaved edits']);
});

class ImmediateTextFiles implements ITextFileService {
	declare readonly _serviceBrand: undefined;
	readonly onDidSave = Event.None;
	readonly savedTexts: string[] = [];
	readonly onDidChangeFiles = inertFileChanges;
	failSave = false;
	private revision = 1;

	constructor(private text: string) { }

	async resolve(request: TextFileResolveRequest): Promise<ResolvedTextFileContent> {
		return {
			resource: request.resource,
			text: request.bootstrapText ?? this.text,
			source: request.bootstrapText === undefined ? TextFileContentSource.FileSystem : TextFileContentSource.Bootstrap,
			revision: request.bootstrapText === undefined ? this.currentRevision() : undefined,
			encoding: 'utf8',
		};
	}

	async save(request: { readonly text: string; }): Promise<{ readonly revision: string | undefined; }> {
		if (this.failSave) throw new Error('conflict');
		this.savedTexts.push(request.text);
		this.text = request.text;
		this.revision += 1;
		return { revision: this.currentRevision() };
	}

	setText(text: string): void {
		this.text = text;
		this.revision += 1;
	}

	private currentRevision(): string {
		return `revision-${this.revision}`;
	}
}

async function waitFor(predicate: () => boolean, timeout = 500): Promise<void> {
	const deadline = Date.now() + timeout;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error('Timed out waiting for Workbench editor state');
		await new Promise(resolve => setTimeout(resolve, 1));
	}
}

function inertFileChanges() {
	return {
		dispose() { },
		[Symbol.dispose]() { },
	};
}

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void; } {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(resolver => {
		resolve = resolver;
	});
	return { promise, resolve };
}

test('Workbench status follows cursor movement through public editor events', async () => {
	const dom = createTestDom('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	using closeWindow = toDisposable(() => dom.window.close());
	const parent = dom.window.document.querySelector<HTMLElement>('main')!;
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles('alpha'));
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = paneServices(models);
	using pane = createPane(services, resourceStore, {});
	pane.create(parent);
	await pane.setInput({ resource: URI.file('/project/status.ts') }, new AbortController().signal);
	const columns: (number | undefined)[] = [];
	using listener = pane.onDidChangeStatus(() => columns.push(pane.getStatus().columnNumber));
	const input = parent.querySelector<HTMLTextAreaElement>('.stanza-editor-input')!;
	input.focus();
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
	assert.equal(pane.getStatus().columnNumber, 2);
	assert.ok(columns.includes(2));
});

function paneServices(models: ITextModelResourceService, languages?: LanguageFeaturesService): InstantiationService {
	const services = new InstantiationService();
	services.registerSingleton(IWebWorkerService, () => new WebWorkerService());
	services.registerSingleton(IContextKeyService, () => new ContextKeyService());
	services.registerInstance(ITextModelResourceService, models);
	services.registerSingleton(ITextModelService, () => services.createInstance(TextModelResolverService));
	services.registerSingleton(ILanguageFeatureDebounceService, () => new LanguageFeatureDebounceService());
	services.registerSingleton(IThemeService, () => new TestThemeService(darkColorTheme));
	services.registerInstance(ILogService, new NullLoggerService());
	if (languages) {
		services.registerInstance(ILanguageFeaturesService, languages);
		services.registerInstance(ILanguageConfigurationService, languages.languageConfigurationService);
	} else {
		services.registerSingleton(ILanguageFeaturesService, () => new LanguageFeaturesService());
		services.registerSingleton(ILanguageConfigurationService, accessor => (accessor.get(ILanguageFeaturesService) as LanguageFeaturesService).languageConfigurationService);
	}
	registerCodeEditorServices(services);
	return services;
}

function createPane(services: InstantiationService, resourceStore: ConstructorParameters<typeof EditorPane>[0], options: EditorPaneOptions): InstanceType<typeof EditorPane> {
	return registerTestComponentServices(services).createInstance(EditorPane, resourceStore, options);
}

function createInertEditorPart(): EditorPanePart {
	return {
		onDidChangeCursorSelection: Event.None,
		onDidChangeModelContent: Event.None,
		onDidScrollChange: Event.None,
		onDidChangeConfiguration: Event.None,
		onDidLayoutChange: Event.None,
		layout: () => { },
		focus: () => { },
		getValue: () => '',
		getModel: () => null,
		createDecorationsCollection: () => ({ onDidChange: Event.None, set: () => [], append: () => [], clear: () => { }, getRange: () => null, getRanges: () => [], has: () => false, length: 0 }),
		getScrollTop: () => 0,
		getScrollLeft: () => 0,
		getVisibleRanges: () => [],
		getTopForLineNumber: () => 0,
		getBottomForLineNumber: () => 0,
		getLayoutInfo: () => { throw new Error('Inert editor has no layout'); },
		setScrollTop: () => { },
		setScrollLeft: () => { },
		changeViewZones: () => { },
		executeEdits: () => false,
		getSelections: () => null,
		setSelection: () => { },
		updateOptions: () => { },
		dispose: () => { },
		[Symbol.dispose]: () => { },
	};
}

test('code editor creation rejects a missing language configuration registration', async () => {
	const resourceStore = new BrowserTextResourceStore(new ImmediateTextFiles('text'));
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using languages = new LanguageFeaturesService();
	using services = new InstantiationService();
	services.registerInstance(ITextModelResourceService, models);
	services.registerSingleton(ITextModelService, () => services.createInstance(TextModelResolverService));
	services.registerSingleton(IConfigurationService, () => new InMemoryConfigurationService());
	services.registerSingleton(IThemeService, () => new TestThemeService(darkColorTheme));
	services.registerInstance(ILanguageFeaturesService, languages);
	using pane = createPane(services, resourceStore, {});
	const parent = h(browserEnvironment.window.document, 'div');
	pane.create(parent);
	await assert.rejects(pane.setInput({ resource: URI.file('/project/missing-service.ts') }, new AbortController().signal), /languageConfigurationService/);
});
