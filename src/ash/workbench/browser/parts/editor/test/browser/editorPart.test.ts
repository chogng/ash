import { PART_GRID_CLASS } from '../../partGridClass.js';
import { diffEditorsAssociationsSettingId, editorsAssociationsSettingId } from '../../../../../services/editor/common/editorResolverService.js';
import { createTestMenuToolbarServices } from '../../../../../../platform/actions/test/browser/testMenuToolbarServices.js';
import { testWorkbenchHostServices } from '../../../../../test/common/workbenchHostTestServices.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { TestHostService } from '../../../../../services/host/test/browser/testHostService.js';
import { Orientation } from '../../../../../../base/browser/ui/sash/sash.js';
import { extractEditorsDropData, LocalSelectionTransfer } from '../../../../../../platform/dnd/browser/dnd.js';
import { DraggedEditorIdentifier } from '../../editorTabDragAndDrop.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { LabelService } from '../../../../../services/label/common/labelService.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { getKeybindingLabel } from '../../../../../../base/common/keybindingLabels.js';
import { LanguageService } from '../../../../../../editor/common/services/languageService.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IHostColorSchemeService } from '../../../../../services/themes/common/hostColorSchemeService.js';
import { WorkbenchThemeService } from '../../../../../services/themes/browser/workbenchThemeService.js';
import { WindowTitle } from '../../../titlebar/windowTitle.js';
import { ILocalizationService } from '../../../../../services/localization/common/localizationService.js';
import { TestUriIdentityServices } from '../../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import {
	createTestComponentServices,
	registerTestComponentServices,
	createTestEditorServices,
	createTestTextFileService,
} from '../../../../../test/common/testEditorServices.js';
import { registerCodeEditorServices } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { MemoryFileService } from '../../../../../contrib/bulkEdit/test/browser/bulkEditTestServices.js';
import { DocumentEditorTextModelService } from '../../../../../services/documentEditor/browser/documentEditorTextModelService.js';
import { IDocumentEditorTextModelService } from '../../../../../services/documentEditor/common/documentTypes.js';
import { IWorkingCopyService } from '../../../../../services/workingCopy/common/workingCopyService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { OpenerService } from '../../../../../../editor/browser/services/openerService.js';
import { SaveReason, type IResourceEditorInput, type ISaveOptions, EditorFactoryRegistry } from '../../../../../common/editor.js';
import { WorkbenchWindowBarHeight, StatusbarHeight } from '../../../workbenchPartDimensions.js';
import { Direction } from '../../../../../../base/browser/ui/grid/grid.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { Dimension } from '../../../../../../base/browser/dom.js';
import type { IEditorPartOptions } from '../../editorPart.js';
import Severity from '../../../../../../base/common/severity.js';
import { CancellationError, errorHandler } from '../../../../../../base/common/errors.js';
import { DialogService } from '../../../../../services/dialogs/common/dialogService.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { IEditorProgressService } from '../../../../../../platform/progress/common/progress.js';
import { test, suite, suiteTeardown } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { JSDOM } from 'jsdom';
import type { IDimension } from '../../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { AccessibilityService } from '../../../../../../platform/accessibility/browser/accessibilityService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import { CodeEditorService } from '../../../../../services/editor/browser/codeEditorService.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IConfigurationResolverService } from '../../../../../services/configurationResolver/common/configurationResolver.js';
import { ConfigurationResolverService } from '../../../../../services/configurationResolver/browser/configurationResolverService.js';
import { BrowserPathService } from '../../../../../services/path/browser/pathService.js';
import { IPathService } from '../../../../../../platform/path/common/pathService.js';

import { createDisconnectedRendererApi } from '../../../../rendererApi.js';
import { ITerminalProcessService } from '../../../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { OperatingSystem } from '../../../../../../base/common/platform.js';
import { initializeTestLocalization } from '../../../../../services/localization/test/common/localizationTestUtils.js';
import { localize, resetNlsResolver } from '../../../../../../nls.js';
import { BreadcrumbsService } from '../../breadcrumbs.js';
import {
	AutoLockGroupsConfiguration,
	DefaultBinaryEditorConfiguration,
	DynamicEditorConfigurations,
	EditorLargeFileConfirmationConfiguration,
	EditorOpenErrorDialogConfiguration,
} from '../../editorConfiguration.js';
import { createDiffEditorInput } from '../../../../../common/editor/diffEditorInput.js';
import { InMemoryConfigurationService } from '../../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { EditorCloseEmptyGroupsConfiguration, EditorFocusRecentEditorAfterCloseConfiguration } from '../../../../../common/configuration.js';
import { TestWorkspaceService } from '../../../../../services/configuration/test/common/testServices.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { FileNotFoundError, IFileService } from '../../../../../../platform/files/common/files.js';
import {
	Extensions as ConfigurationExtensions,
	type IConfigurationRegistry,
} from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import {
	Keybinding,
	logicalKey,
	type ResolvedKeybinding,
	resolveKeybinding,
} from '../../../../../../base/common/keybindings.js';
import {
	Disposable,
	DisposableStore,
	toDisposable,
	type IDisposable,
} from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { AgentHostFileSystemProvider } from '../../../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { AppServerRemoteError } from '../../../../../../platform/agentHost/common/appServerError.js';
import type { FsReadPathCaseSensitivityResult } from '../../../../../../../../.build/protocol/typescript/index.js';
import { BrowserTextModelService } from '../../../../../services/textmodelResolver/browser/browserTextModelService.js';
import {
	IFileTextModelService,
	TextModelSaveCompletionError,
	type TextModelReference,
} from '../../../../../services/textmodelResolver/common/textModelResourceService.js';
import { IUntitledTextEditorService } from '../../../../../services/untitled/common/untitledTextEditorService.js';
import {
	TextResourceConflictError,
	type ITextResourceStore,
	type TextResourceResolveRequest,
	type TextResourceSaveRequest,
} from '../../../../../services/textmodelResolver/common/textResourceStore.js';
import { Position } from '../../../../../../editor/common/core/position.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { EditorOpenSource, TextEditorSelectionSource } from '../../../../../../platform/editor/common/editor.js';
import {
	createEditorOpenError,
	EditorInputCapabilities,
	EditorPaneSelectionChangeReason,
	type IEditorPaneWithSelection,
	type IEditorPane,
} from '../../../../../../workbench/common/editor.js';
import type { LocationLink } from '../../../../../../editor/common/languages.js';
import type { CommandId } from '../../../../../../platform/commands/common/commands.js';
import { type Context } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IMenuService, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import { WorkbenchContributionRegistry, WorkbenchPhase } from '../../../../../common/contributions.js';
import { IEditorPaneService } from '../../../../../services/editor/common/editorPaneService.js';
import { editorGroupToColumn } from '../../../../../services/editor/common/editorGroupColumn.js';
import { GroupDirection, IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import {
	ContextKeyService,
	IContextKeyService,
} from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { highContrastDarkColorTheme, lightColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import {
	IStorageService,
	StorageScope,
	StorageTarget,
	WillSaveStateReason,
} from '../../../../../../platform/storage/common/storage.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { BrowserStorageService } from '../../../../../../workbench/services/storage/browser/storageService.js';
import { CommandService } from '../../../../../../workbench/services/commands/common/commandService.js';
import { IHistoryService } from '../../../../../../workbench/services/history/common/history.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import {
	ConfirmResult,
	DialogResult,
	DialogSeverity,
	IDialogService,
	type IFileDialogService,
} from '../../../../../../platform/dialogs/common/dialogs.js';

import { EditorPaneMatch, EditorPane } from '../../../../../../workbench/browser/parts/editor/editorPane.js';
import type { IEditorPaneWithViewState } from '../../../../../../workbench/browser/parts/editor/editorWithViewState.js';
import { EditorPaneRegistry, EditorPanes, getBuiltinEditorPaneFactory, type IEditorPaneDescriptor } from '../../../../editor.js';
import { ImagePreviewEditorInput } from '../../../../../contrib/mediaPreview/browser/imagePreviewEditorInput.js';
import { ChatEditorInput } from '../../../../../contrib/chat/browser/widgetHosts/editor/chatEditorInput.js';
import { MediaPlayerEditorInput } from '../../../../../contrib/mediaPreview/browser/mediaPlayerEditorInput.js';
import '../../../../../contrib/mediaPreview/browser/mediaPreview.contribution.js';
import { ActiveEditorContext, IsSessionsWindowContext } from '../../../../../../workbench/common/contextkeys.js';
import { h, isHTMLElement } from '../../../../../../base/browser/dom.js';
import type { IWorkingCopy } from '../../../../../../workbench/services/workingCopy/common/workingCopy.js';
import { TextFileBinaryError } from '../../../../../../workbench/services/textfile/common/textFileService.js';
import type {
	AuxiliaryWindowBeforeUnloadEvent,
	AuxiliaryWindowOpenOptions,
	IAuxiliaryWindow,
	IAuxiliaryWindowService,
} from '../../../../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';

const uriIdentityServices = new TestUriIdentityServices();
suiteTeardown(() => uriIdentityServices.dispose());

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}

const { EditorOpenSupersededError, EditorPart, IEditorPart } =
	await import('../../../../../../workbench/browser/parts/editor/editorPart.js');
const { EditorContextKeyController } =
	await import('../../../../../../workbench/browser/parts/editor/editorContextKeys.js');
const { WorkbenchConfiguration } = await import('../../../../../common/configuration.js');

const { createTestWorkbenchContextKeysHandler } =
	await import('../../../../../../workbench/test/common/testWorkbenchContextKeys.js');
const { WorkbenchEditorContextKeysHandler } = await import('../../../../../../workbench/browser/contextkeys.js');
const { EditorGroupWatermarkEntries } =
	await import('../../../../../../workbench/browser/parts/editor/editorGroupWatermark.js');
const { SPLIT_EDITOR } = await import('../../../../../../workbench/browser/parts/editor/editorActions.js');
const { EditorService } =
	await import('../../../../../../workbench/services/editor/browser/editorService.js');
const { HistoryService } = await import('../../../../../../workbench/services/history/browser/historyService.js');
const { GoFilter } = await import('../../../../../../workbench/services/history/common/history.js');
const { EditorParts } = await import('../../../../../../workbench/browser/parts/editor/editorParts.js');
const { BrowserAuxiliaryWindowService } =
	await import('../../../../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js');
await import('../../../../../../workbench/contrib/preferences/browser/preferences.contribution.js');
await import('../../../../../../workbench/browser/workbench.contribution.js');

const editorTestServices = new DisposableStore();
suiteTeardown(() => {
	editorTestServices.dispose();
	browserEnvironment.window.close();
});

function createEditorPart(
	container: HTMLElement,
	options: IEditorPartOptions,
	parent?: InstantiationService,
): InstanceType<typeof EditorPart> {
	const services = editorTestServices.add(createTestEditorServices(options.configurationService, parent));
	const scope = options.titleActions ? editorTestServices.add(createTestMenuToolbarServices(
		options.titleActions.menuService, options.titleActions.contextMenuProvider, services,
	)) : services;
	return registerTestComponentServices(scope).createInstance(EditorPart, container, options);
}

function registerEditorGroupsService(services: InstantiationService, main: InstanceType<typeof EditorPart>): void {
	services.registerSingleton(IEditorGroupsService, () => {
		const scope = editorTestServices.add(createTestEditorServices(undefined, services, main.domNode.ownerDocument));
		return scope.createInstance(EditorParts, main, editorTestServices.add(new TestAuxiliaryWindowService()), undefined);
	});
}

function createAgentWindowEditorPart(document: Document, registry: EditorPaneRegistry) {
	const services = editorTestServices.add(createTestEditorServices(undefined, undefined, document));
	const contextKeyService = services.get(IContextKeyService);
	IsSessionsWindowContext.bindTo(contextKeyService).set(true);
	return createEditorPart(document.body, { registry, contextKeyService }, services);
}

/** Editor lifecycle tests use fixed window chrome; title calculation is exercised in the title service suite. */
function createAuxiliaryPart(
	container: HTMLElement,
	registry: EditorPaneRegistry,
	services?: InstantiationService,
	options: Omit<IEditorPartOptions, 'registry'> = {},
) {
	const element = container.ownerDocument.createElement('section');
	container.prepend(element);
	const titlebar = {
		container: element,
		element,
		height: WorkbenchWindowBarHeight,
		minimumWidth: 0,
		maximumWidth: Infinity,
		minimumHeight: WorkbenchWindowBarHeight,
		maximumHeight: WorkbenchWindowBarHeight,
		onDidChange: Event.None,
		onMenubarVisibilityChange: Event.None,
		layout() { },
		updateOptions() { },
		updateProperties() { },
		registerVariables() { },
		dispose() {
			element.remove();
		},
		[Symbol.dispose]() {
			this.dispose();
		},
	};
	return {
		part: services
			? services.createInstance(EditorPart, container, { ...options, registry })
			: createEditorPart(container, { ...options, registry }),
		titlebar,
	};
}

test('inactive editor opens keep the selected tab and its content visible', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const panes: TestEditorPane[] = [];
	const registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.inactive', '.ts', () => trackPane(panes, 'ash.test.inactive')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry });
	const first = input('C:/project/first.ts');
	const second = input('C:/project/second.ts');
	await editor.openEditor(first);
	await editor.openEditor(second, { inactive: true, pinned: true, preserveFocus: true });
	assert.equal(editor.activeInput, first);
	assert.equal(panes[1]!.visibilities.at(-1), false);
	await editor.openEditor(second);
	assert.equal(editor.activeInput, second);
	assert.equal(panes[1]!.visibilities.at(-1), true);
	dom.window.close();
});

test('closing a tab prefers remaining tabs over a more recent retained page', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using tabs = registry.registerEditorPane(descriptor('test.tab', '.ts', () => new TestEditorPane('test.tab')));
	using pages = registry.registerEditorPane(descriptor('test.page', '.page', () => Object.assign(new TestEditorPane('test.page'), { showEditorTab: false })));
	using editor = createEditorPart(dom.window.document.body, { registry });
	const first = input('C:/project/first.ts');
	const page = input('C:/project/home.page');
	const second = input('C:/project/second.ts');
	for (const item of [first, page, second]) await editor.openEditor(item, { pinned: true });
	assert.equal(editor.activeInput, second);
	await editor.activeGroup.closeEditor(second);
	assert.equal(editor.activeInput, first);
	await editor.activeGroup.closeEditor(first);
	assert.equal(editor.activeInput, page);
});

test('EditorPart switches one header menu between group and pane targets and retains detached commands', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main><aside></aside></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using contexts = new ContextKeyService();
	using services = new InstantiationService();
	using commands = new CommandService(services);
	const menuService = new MenuService(commands, contexts);
	const contextMenuProvider = { showContextMenu() { } };
	using paneServices = createTestMenuToolbarServices(menuService, contextMenuProvider, services);
	const menu = MenuId.for('test.editor.sharedTitle');
	const targets: unknown[] = [];
	const id = 'test.editor.headerTarget';
	using command = CommandsRegistry.register(id, (_accessor, target) => { targets.push(target); });
	using placement = MenuRegistry.appendMenuItem(menu, { command: { id, title: 'Target' }, group: 'navigation' });
	const documentTarget = { document: 'first' };
	class DocumentPane extends TestEditorPane {
		override create(parent: HTMLElement): void {
			super.create(parent);
			const header = this.createEditorHeader(parent, { kind: 'title' });
			this._register(header.contribute(paneServices, MenuId.EditorTitle, {
				contextKeyService: this._register(contexts.createScoped(header.element)),
				actionContext: documentTarget,
			}));
		}
	}
	const pane = new DocumentPane('test.document');
	using docRegistration = registry.registerEditorPane(descriptor(pane.id, '.doc', () => pane));
	using codeRegistration = registry.registerEditorPane(descriptor('test.code', '.ts', () => new TestEditorPane('test.code')));
	const main = dom.window.document.querySelector('main')!;
	const popup = dom.window.document.querySelector('aside')!;
	using editor = createEditorPart(main, {
		registry, contextKeyService: contexts, titleActions: { menuService, contextMenuProvider },
		groupViewOptions: { showHeader: true, showEditorToolbar: true, menuIds: { editorActions: menu } },
	});
	const code = input('/project/file.ts');
	const document = input('/project/file.doc');
	const invoke = async (host: HTMLElement, target: unknown) => {
		assert.equal(host.querySelectorAll('.ash-editor-title-actions').length, 1);
		host.querySelector<HTMLButtonElement>(`[data-action-id="${id}"] button`)!.click();
		await nextTask();
		assert.deepEqual(targets.splice(0), [target]);
	};
	await editor.openEditor(code, { pinned: true });
	const group = { groupId: editor.activeGroup.id };
	await invoke(main, group);
	await editor.openEditor(document, { pinned: true });
	await invoke(main, documentTarget);
	const contribution = pane.editorHeader!.commands!;
	using detached = contribution.detach(popup);
	await editor.openEditor(code);
	await invoke(main, group);
	await invoke(popup, documentTarget);
	detached.dispose();
	assert.equal(popup.childElementCount, 0);
	assert.equal(contribution.actions, undefined);
	await editor.openEditor(document);
	await invoke(main, documentTarget);
	await editor.openEditor(code);
	await invoke(main, group);
});

test('EditorPart keeps toolbar and content in one focus boundary when the title changes', async () => {
	const dom = new JSDOM('<!doctype html><body><button>Outside</button></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	class ToolbarPane extends TestEditorPane {
		readonly toolbar = h(dom.window.document, 'button');
		public override create(parent: HTMLElement): void {
			super.create(parent);
			const content = this.getContainer()!;
			content.tabIndex = -1;
			this.createEditorHeader(content, { kind: 'title' }).element.append(this.toolbar);
		}
	}
	const pane = new ToolbarPane('test.editorToolbar');
	const settingsPane = Object.assign(new ToolbarPane('test.settingsToolbar'), { showEditorTab: false, editorTitlePresentation: 'toolbar' as const });
	using registration = registry.registerEditorPane(descriptor(pane.id, '.ts', () => pane));
	using settingsRegistration = registry.registerEditorPane(descriptor(settingsPane.id, '.settings', () => settingsPane));
	class ToolbarEditorPart extends EditorPart {
		protected override getGroupViewOptions() { return { showHeader: true, showEditorToolbar: true }; }
	}
	const services = registerTestComponentServices(editorTestServices.add(createTestEditorServices(undefined)));
	using editor = services.createInstance(ToolbarEditorPart, dom.window.document.body, { registry });
	await editor.openEditor(input('/project/toolbar.ts'));
	const slot = editor.activeGroup.domNode.querySelector('.ash-editor-pane-toolbar-host');
	const header = pane.getTitleControl()!;
	assert.equal(header.parentElement, slot);
	assert.equal(pane.toolbar.parentElement, header);
	assert.ok(header.classList.contains('ash-editor-pane-toolbar'));
	assert.equal(pane.hasFocus(), false);
	let focusCount = 0;
	using focusListener = pane.onDidFocus(() => focusCount++);
	pane.toolbar.focus();
	assert.equal(pane.hasFocus(), true);
	const content = pane.getContainer()!;
	content.focus();
	assert.equal(pane.hasFocus(), true);
	const blurred = new Promise<void>(resolve => Event.once(pane.onDidBlur)(resolve));
	dom.window.document.body.querySelector('button')!.focus();
	await blurred;
	assert.equal(pane.hasFocus(), false);
	assert.equal(focusCount, 1);

	editor.activeGroup.setTitleVisible(false);
	assert.equal(editor.getTabsHeight(), 0);
	assert.equal(header.parentElement, content);
	editor.activeGroup.setTitleVisible(true);
	assert.equal(header.parentElement, slot);
	assert.equal(editor.activeGroup.domNode.querySelector<HTMLElement>('.ash-editor-tab-strip')!.hidden, false);

	const normalTabsHeight = editor.getTabsHeight();
	const settings = input('/project/toolbar.settings');
	await editor.openEditor(settings, { pinned: true });
	const strip = editor.activeGroup.domNode.querySelector<HTMLElement>('.ash-editor-tab-strip')!;
	assert.equal(strip.hidden, true);
	assert.equal(editor.getTabsHeight(), normalTabsHeight);
	assert.equal(settingsPane.getTitleControl()?.parentElement, slot);
	assert.equal(settingsPane.getContainer()?.hasAttribute('aria-labelledby'), false);
	editor.activeGroup.setTitleVisible(false);
	assert.equal(editor.getTabsHeight(), normalTabsHeight);
	editor.activeGroup.setTitleVisible(true);
	assert.equal(strip.hidden, true);
	await editor.activeGroup.closeEditor(settings);
	assert.equal(strip.hidden, false);
	assert.equal(header.parentElement, slot);
});

test('forceReload replaces the resolved pane while retaining one editor tab', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	const panes: TestEditorPane[] = [];
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.reload', '.ts', () => trackPane(panes, 'ash.test.reload')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry });
	const original = input('C:/project/review.ts');
	await editor.openEditor(original, { pinned: true });
	await editor.openEditor({ ...original, label: 'Selected capture' }, { pinned: true, forceReload: true });
	assert.equal(panes.length, 2);
	assert.equal(panes[0]!.disposed, true);
	assert.equal(editor.activeGroup.inputs.length, 1);
	assert.equal(editor.activeInput?.label, 'Selected capture');
});

test('single-content editor groups replace pinned and sticky content without creating another group', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const panes: TestEditorPane[] = [];
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.single', '.ts', () => trackPane(panes, 'ash.test.single')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry, editorLimit: 1 });
	const first = input('C:/project/first.ts');
	const second = input('C:/project/second.ts');
	await editor.openEditor(first, { pinned: true });
	const group = editor.activeGroup;
	group.stickEditor(first);
	const reasons: string[] = [];
	using listener = group.onDidModelChange(event => {
		if (event.kind === 'editorClosed') reasons.push(event.reason);
	});
	await editor.openEditor(second, { pinned: true });
	assert.deepEqual(
		{
			groups: editor.groups,
			inputs: group.inputs,
			active: editor.activeInput,
			disposed: panes[0]!.disposed,
			reasons,
		},
		{ groups: [group], inputs: [second], active: second, disposed: true, reasons: ['replace'] },
	);
	dom.window.close();
});

test('single-content limit preserves exempt tabs when ordinary documents are replaced', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	const panes: TestEditorPane[] = [];
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.exempt', '.ts', () => trackPane(panes, 'ash.test.exempt')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry, editorLimit: 1 });
	const files = { ...input('C:/project/files.ts'), capabilities: EditorInputCapabilities.ExcludeFromEditorLimit };
	const changes = { ...input('C:/project/changes.ts'), capabilities: EditorInputCapabilities.ExcludeFromEditorLimit };
	const first = input('C:/project/first.ts');
	const second = input('C:/project/second.ts');
	await editor.openEditor(files, { pinned: true });
	await editor.openEditor(first, { pinned: true });
	await editor.openEditor(changes, { pinned: true });
	await editor.openEditor(second, { pinned: true });
	assert.deepEqual(editor.activeGroup.inputs, [files, second, changes]);
	assert.equal(panes[1]!.disposed, true);
	assert.equal(panes[0]!.disposed, false);
	assert.equal(panes[2]!.disposed, false);
});

test('working sets close clean tabs and keep dirty and confirming panes without prompting or duplicating them', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const dirty = input('C:/project/dirty.ts');
	using copy = new TestWorkingCopy(dirty.resource);
	using registry = new EditorPaneRegistry();
	const pane = new TestEditorPane('ash.test.dirty', copy);
	registry.registerEditorPane(descriptor('ash.test.dirty', '.ts', () => pane));
	registry.registerEditorPane(descriptor('ash.test.clean', '.js', () => new TestEditorPane('ash.test.clean')));
	using editor = createEditorPart(dom.window.document.body, { registry });
	const tool = { ...input('C:/project/tool.js'), closeHandler: { showConfirm: () => true, confirm: async () => assert.fail('Unexpected close prompt') } };
	await editor.openEditor(dirty);
	copy.markDirty();
	await editor.openEditor(tool);
	const saved = editor.createState('live');
	await editor.openEditor(input('C:/project/clean.js'));
	await editor.applyState('empty', { preserveFocus: true });
	assert.deepEqual(editor.groups.flatMap(group => group.inputs), [dirty, tool]);
	await editor.applyState(saved, { preserveFocus: true });
	assert.deepEqual(editor.groups.flatMap(group => group.inputs), [dirty, tool]);
	assert.ok(copy.isDirty && !pane.disposed);
	dom.window.close();
});

test('single-content replacement retains a dirty editor when its close decision is cancelled', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const first = input('C:/project/dirty.ts');
	using workingCopy = new TestWorkingCopy(first.resource);
	workingCopy.markDirty();
	using registry = new EditorPaneRegistry();
	const pane = new TestEditorPane('ash.test.singleDirty', workingCopy);
	using registration = registry.registerEditorPane(descriptor('ash.test.singleDirty', '.ts', () => pane));
	using editor = createEditorPart(dom.window.document.body, { registry, editorLimit: 1 });
	await editor.openEditor(first);
	await assert.rejects(editor.openEditor(input('C:/project/second.ts')), /Replacing the editor was cancelled/u);
	assert.deepEqual(
		{ inputs: editor.activeGroup.inputs, dirty: workingCopy.isDirty, disposed: pane.disposed },
		{ inputs: [first], dirty: true, disposed: false },
	);
	dom.window.close();
});

test('single-content file replacement hands off the draft before retiring the source pane', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	const source = input('C:/project/original.ts');
	const target = input('C:/project/moved.ts');
	using sourceCopy = new TestWorkingCopy(source.resource);
	using targetCopy = new TestWorkingCopy(target.resource);
	sourceCopy.markDirty();
	using registry = new EditorPaneRegistry();
	const panes: TestEditorPane[] = [];
	const paneId = 'ash.test.singleHandoff';
	using registration = registry.registerEditorPane(descriptor(paneId, '.ts', () => {
		const pane = new TestEditorPane(paneId, panes.length ? targetCopy : sourceCopy);
		panes.push(pane);
		return pane;
	}));
	using editor = createEditorPart(dom.window.document.body, { registry, editorLimit: 1 });
	await editor.openEditor(source);
	const group = editor.activeGroup;

	await assert.rejects(group.replaceEditor(source, target, async () => {
		throw new Error('Draft checkpoint failed');
	}), /Draft checkpoint failed/u);
	assert.deepEqual(group.inputs, [source]);
	assert.equal(panes[0]!.disposed, false);
	assert.equal(panes[1]!.disposed, true);

	await group.replaceEditor(source, target, async pane => {
		assert.equal(panes[0]!.disposed, false);
		assert.equal(sourceCopy.isDirty, true);
		assert.equal(pane.workingCopy, targetCopy);
		targetCopy.markDirty();
	});
	assert.deepEqual(group.inputs, [target]);
	assert.equal(panes[0]!.disposed, true);
	assert.equal(targetCopy.isDirty, true);
});

test('protected tabs reject user closure while lifecycle reset can release them', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.protected', '.ts', () => new TestEditorPane('ash.test.protected')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry });
	const protectedInput = { ...input('C:/project/protected.ts'), capabilities: EditorInputCapabilities.CannotClose };
	await editor.openEditor(protectedInput);
	assert.equal(await editor.closeEditor(protectedInput), false);
	assert.equal(
		await editor.activeGroup.closeEditor(protectedInput, { reason: 'close', skipConfirmation: true }),
		false,
	);
	assert.equal(
		dom.window.document.querySelector<HTMLButtonElement>('[data-action-id="ash.tab.close"] button')?.disabled,
		true,
	);
	assert.equal(
		await editor.activeGroup.closeEditor(protectedInput, { reason: 'reset', skipConfirmation: true }),
		true,
	);
	assert.equal(editor.activeInput, undefined);
	dom.window.close();
});

test('hidden editor content keeps newly opened panes hidden and reserves the detail width', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const panes: TestEditorPane[] = [];
	const registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.docked', '.ts', () => trackPane(panes, 'ash.test.docked')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry });
	editor.layout(new Dimension(800, 600));
	await editor.openEditor(input('C:/project/first.ts'));
	const width = panes[0]!.dimension!.width;
	editor.setContentRightInset(200);
	editor.setEditorContentVisible(false);
	await editor.openEditor(input('C:/project/second.ts'));
	assert.equal(panes[1]!.dimension!.width, width - 200);
	assert.equal(panes[1]!.visibilities.at(-1), false);
	editor.setEditorContentVisible(true);
	assert.equal(panes[1]!.visibilities.at(-1), true);
	assert.equal(dom.window.document.querySelectorAll('.ash-editor-pane-host:not([hidden])').length, 1);
	dom.window.close();
});

test('standalone editor splits retain the default minimum and scrolling tab row', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('ash.test.standaloneSplit', '.ts', () => trackPane([], 'ash.test.standaloneSplit')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		editor.layout(new Dimension(400, 600));
		await editor.openEditor(input('C:/project/first.ts'));
		await editor.splitActiveGroupHorizontal();
		assert.equal(editor.groups.length, 2);
		assert.equal(editor.minimumWidth, 240);
		for (const group of editor.groups) {
			assert.equal(editor.getSize(group).width, 200);
			assert.equal(group.tabsHosted, false);
			assert.ok(group.domNode.querySelector('.ash-editor-tabs-and-actions .ash-multi-editor-tabs-control'));
			assert.equal(group.domNode.querySelector('.ash-editor-local-tabs, .ash-tab-list-menu'), null);
		}
	} finally {
		dom.window.close();
	}
});

test('split editors reserve the shared detail column only once', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const panes: TestEditorPane[] = [];
	const registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.splitDock', '.ts', () => trackPane(panes, 'ash.test.splitDock')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry });
	editor.layout(new Dimension(800, 600));
	await editor.openEditor(input('C:/project/first.ts'));
	await editor.splitActiveGroupHorizontal();
	const originalWidth = panes.reduce((width, pane) => width + pane.dimension!.width, 0);
	editor.setContentRightInset(200);
	assert.equal(
		panes.reduce((width, pane) => width + pane.dimension!.width, 0),
		originalWidth - 200,
	);
	assert.ok(panes.every(pane => pane.dimension!.width >= 120));
	editor.setContentRightInset(0);
	assert.equal(
		panes.reduce((width, pane) => width + pane.dimension!.width, 0),
		originalWidth,
	);
	dom.window.close();
});

test('EditorPart resizes its active pane once when the content inset is unchanged', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const panes: TestEditorPane[] = [];
		const registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('ash.test.resize', '.ts', () => trackPane(panes, 'ash.test.resize')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		editor.layout(new Dimension(800, 600));
		await editor.openEditor(input('C:/project/resize.ts'));
		const pane = panes[0]!;
		const layout = pane.layout.bind(pane);
		const dimensions: IDimension[] = [];
		pane.layout = dimension => {
			dimensions.push(dimension);
			layout(dimension);
		};
		editor.layout(new Dimension(820, 600));
		assert.equal(dimensions.length, 1);
		assert.equal(dimensions[0]!.width, pane.dimension!.width);
		const beforeInsetChange = dimensions.length;
		editor.setContentRightInset(100);
		assert.equal(dimensions.length - beforeInsetChange, 1);
		const afterInsetChange = dimensions.length;
		editor.setContentRightInset(100);
		assert.equal(dimensions.length, afterInsetChange);
		dimensions.length = 0;
		editor.layout(new Dimension(840, 600));
		assert.equal(dimensions.length, 1);
		assert.equal(dimensions[0]!.width, pane.dimension!.width);
	} finally {
		dom.window.close();
	}
});

test('EditorPart scopes the pane toolbar height to its editor region and modal', () => {
	const dom = new JSDOM('<!doctype html><body><main></main><aside></aside></body>');
	try {
		const { document } = dom.window;
		const paneToolbarHeight = observableValue('paneToolbarHeight', 36);
		using editor = createEditorPart(document.querySelector('main')!, { paneToolbarHeight, modalContainer: document.querySelector('aside')! });
		using otherEditor = createEditorPart(document.querySelector('main')!, {});
		const modal = document.querySelector<HTMLElement>('aside .ash-modal-editor')!;
		const height = (element: HTMLElement) => element.style.getPropertyValue('--ash-editor-toolbar-height');
		assert.equal(height(editor.domNode), '36px');
		assert.equal(height(modal), '36px');
		paneToolbarHeight.set(40, undefined);
		assert.equal(height(editor.domNode), '40px');
		assert.equal(height(modal), '40px');
		assert.equal(height(otherEditor.domNode), `${WorkbenchWindowBarHeight}px`);
	} finally {
		dom.window.close();
	}
});

test('EditorPart uses presentation borders without reading DOM dimensions', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using configurationService = new InMemoryConfigurationService();
	await configurationService.updateValue(WorkbenchConfiguration.modernUI, true);
	using editor = createEditorPart(dom.window.document.body, { configurationService });
	try {
		for (const name of ['offsetWidth', 'clientWidth', 'offsetHeight', 'clientHeight']) {
			Object.defineProperty(editor.domNode, name, {
				configurable: true,
				get: () => {
					throw new Error('Layout must use the supplied dimensions');
				},
			});
		}
		editor.layout({ width: 800, height: 600 });
		const grid = editor.domNode.querySelector<HTMLElement>('.ash-grid .ash-split-view-pane')!;
		assert.deepEqual({ width: grid.style.width, height: grid.style.height }, { width: '798px', height: '598px' });
		Object.defineProperty(dom.window, 'devicePixelRatio', { configurable: true, value: 1.25 });
		editor.layout({ width: 800, height: 600 });
		assert.deepEqual(
			{ width: grid.style.width, height: grid.style.height },
			{ width: '798.4px', height: '598.4px' },
		);
		await configurationService.updateValue(WorkbenchConfiguration.modernUI, false);
		editor.layout({ width: 800, height: 600 });
		assert.deepEqual({ width: grid.style.width, height: grid.style.height }, { width: '800px', height: '600px' });
	} finally {
		editor.dispose();
		dom.window.close();
	}
});

test('editor registry resolves defaults and explicit Open With choices', () => {
	const registry = new EditorPaneRegistry();
	const alpha = descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code'));
	const codeBlockEditorWidget = descriptor(
		'ash.editor.codeBlockEditorWidget',
		'.md',
		() => new TestEditorPane('ash.editor.codeBlockEditorWidget'),
	);
	const alphaRegistration = registry.registerEditorPane(alpha);
	const codeBlockEditorWidgetRegistration = registry.registerEditorPane(codeBlockEditorWidget);

	const typescript = input('C:\\project\\main.ts');
	const markdown = input('C:\\project\\paper.md');
	assert.equal(registry.getEditorPane(typescript), alpha);
	assert.equal(registry.getEditorPane(markdown), codeBlockEditorWidget);
	assert.deepEqual(registry.getEditorPanesForInput(markdown), [codeBlockEditorWidget, alpha]);
	assert.equal(registry.getEditorPane(markdown, { preferredEditorId: 'stanza.editor.code' }), alpha);
	assert.throws(
		() => registry.getEditorPane(markdown, { preferredEditorId: 'ash.editor.unknown' }),
		/Unknown editor pane/,
	);
	assert.throws(() => registry.registerEditorPane(alpha), /already registered/);

	codeBlockEditorWidgetRegistration.dispose();
	assert.equal(registry.getEditorPane(markdown), alpha);
	alphaRegistration.dispose();
	assert.equal(registry.getEditorPane(markdown), undefined);
});

test('registered editors update binary editor choices', () => {
	using dynamic = new DynamicEditorConfigurations();
	const configuration = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(
		DefaultBinaryEditorConfiguration,
	);
	const options = configuration?.setting?.valueType === 'select' ? configuration.setting.options : undefined;
	assert.ok(options);
	using registration = EditorPanes.registerEditorPane(
		descriptor('ash.test.dynamicBinary', '.bin', () => new TestEditorPane('ash.test.dynamicBinary')),
	);
	assert.ok(options.some(option => option.value === 'ash.test.dynamicBinary'));
	registration.dispose();
	assert.equal(
		options.some(option => option.value === 'ash.test.dynamicBinary'),
		false,
	);
});

for (const target of ['activeGroup', 'modalGroup'] as const) {
	test(`unregistered inputs report an open error in ${target}`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		dom.window.HTMLElement.prototype.scrollTo = () => undefined;
		const registry = new EditorPaneRegistry();
		const resource = input('C:/project/unregistered.txt');
		try {
			using editor = createEditorPart(dom.window.document.body, { registry });
			await assert.rejects(editor.openEditor(resource, { ignoreError: true }, target), /No editor can open/);
			assert.equal(editor.activeInput, undefined);

			const pane = await editor.openEditor(resource, {}, target);
			assert.equal(pane.id, 'workbench.editor.openError');
			assert.equal(editor.activeInput, resource);
			assert.match(
				dom.window.document.querySelector('.ash-editor-open-error')?.textContent ?? '',
				/Unable to open unregistered\.txt/,
			);
		} finally {
			dom.window.close();
		}
	});
}

test('EditorPart chooses a registered editor from file associations', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('ash.test.default', '.ts', () => new TestEditorPane('ash.test.default')));
	registry.registerEditorPane(
		descriptor('ash.test.associated', '.other', () => new TestEditorPane('ash.test.associated')),
	);
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(editorsAssociationsSettingId, { '*.ts': 'ash.test.associated' });
	const editor = createEditorPart(dom.window.document.body, { registry, configurationService: configuration });
	await editor.openEditor(input('C:\\project\\associated.ts'));
	assert.equal(editor.activePane?.id, 'ash.test.associated');
	await configuration.updateValue(editorsAssociationsSettingId, {});
	await editor.openEditor(input('C:\\project\\default.ts'));
	assert.equal(editor.activePane?.id, 'ash.test.default');
	editor.dispose();
	dom.window.close();
});

test('EditorPart prefers specific registered associations and falls back when a provider disappears', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using cleanup = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using standard = registry.registerEditorPane(descriptor('standard', '.ts', () => new TestEditorPane('standard')));
	using broad = registry.registerEditorPane(descriptor('broad', '.other', () => new TestEditorPane('broad')));
	using specific = registry.registerEditorPane(descriptor('specific', '.other', () => new TestEditorPane('specific')));
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(editorsAssociationsSettingId, { '*.test.ts': 'specific', '*.ts': 'broad' });
	using part = createEditorPart(dom.window.document.body, { registry, configurationService: configuration });
	assert.equal((await part.openEditor(input('/first.test.ts'))).id, 'specific');
	assert.equal((await part.openEditor(input('/second.test.ts'), { preferredEditorId: 'standard' })).id, 'standard');
	specific.dispose();
	assert.equal((await part.openEditor(input('/third.test.ts'))).id, 'broad');
	broad.dispose();
	assert.equal((await part.openEditor(input('/fourth.test.ts'))).id, 'standard');
	await assert.rejects(part.openEditor(input('/explicit.ts'), { preferredEditorId: 'missing', ignoreError: true }), /Unknown editor pane/);
});

test('EditorPart inherits eligible file associations for comparisons unless a diff rule applies', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using cleanup = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using standard = registry.registerEditorPane(descriptor('standard', '.unused', () => new TestEditorPane('standard')));
	using special = registry.registerEditorPane(descriptor('special', '.unused', () => new TestEditorPane('special')));
	using explicit = registry.registerEditorPane({
		...descriptor('explicit', '.unused', () => new TestEditorPane('explicit')),
		canOpen: () => EditorPaneMatch.ExplicitOnly,
	});
	using configuration = new InMemoryConfigurationService();
	using part = createEditorPart(dom.window.document.body, { registry, configurationService: configuration });
	const diff = (name: string) => createDiffEditorInput(input('/original.txt'), input(name));
	await configuration.updateValue(editorsAssociationsSettingId, { '*.ts': 'special', '*.js': 'explicit' });
	assert.equal((await part.openEditor(diff('/first.ts'))).id, 'special');
	assert.equal((await part.openEditor(diff('/second.js'))).id, 'standard');
	await configuration.updateValue(diffEditorsAssociationsSettingId, { '*.ts': 'explicit' });
	assert.equal((await part.openEditor(diff('/third.ts'))).id, 'explicit');
});

test('EditorPart applies diff editor associations to the modified resource', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('ash.test.defaultDiff', '.unused', () => new TestEditorPane('ash.test.defaultDiff')),
	);
	registry.registerEditorPane(
		descriptor('ash.test.associatedDiff', '.other', () => new TestEditorPane('ash.test.associatedDiff')),
	);
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(diffEditorsAssociationsSettingId, { '*.ts': 'ash.test.associatedDiff' });
	using contextKeys = new ContextKeyService();
	const editor = createEditorPart(dom.window.document.body, {
		registry,
		configurationService: configuration,
		contextKeyService: contextKeys,
	});
	using editorContexts = new EditorContextKeyController(contextKeys, editor, registry, undefined);
	const modified = { ...input('C:\\project\\new.ts'), languageId: 'typescript' };
	await editor.openEditor(createDiffEditorInput(input('C:\\project\\old.ts'), modified));
	assert.equal(editor.activePane?.id, 'ash.test.associatedDiff');
	assert.deepEqual(
		['resource', 'resourceScheme', 'resourceFilename', 'resourceExtname', 'resourceLangId'].map(key =>
			contextKeys.getValue(key),
		),
		[modified.resource.toString(), 'file', 'new.ts', '.ts', 'typescript'],
	);
	editor.dispose();
	dom.window.close();
});

for (const hidden of [false, true]) {
	test(`EditorPart side opens preserve a locked ${hidden ? 'hidden' : 'visible'} group`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(
				descriptor('test.side', '.ts', () => new TestEditorPane('test.side')),
			);
			using editor = createEditorPart(dom.window.document.body, { registry });
			await editor.openEditor(input('/first.ts'));
			const first = editor.activeGroup;
			const retained = editor.addGroup(first.id, GroupDirection.RIGHT);
			retained.setLocked(true);
			if (hidden) editor.setGroupVisible(retained.id, false);
			const pane = await editor.openEditor(input('/side.ts'), {}, 'sideGroup');
			assert.notEqual(editor.activeGroup, retained);
			assert.notEqual(editor.activeGroup, first);
			assert.equal(pane.group, editor.activeGroup);
			assert.equal(editor.isGroupVisible(editor.activeGroup.id), true);
			assert.deepEqual(retained.inputs, []);
			assert.equal(editor.isGroupVisible(retained.id), !hidden);
		} finally {
			dom.window.close();
		}
	});
}

test('side opens follow the configured grid direction and reuse a locked neighbor only for its own editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using cleanup = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(descriptor('test.grid', '.ts', () => new TestEditorPane('test.grid')));
	using configuration = new InMemoryConfigurationService();
	using part = createEditorPart(dom.window.document.body, { registry, configurationService: configuration });
	part.layout({ width: 1200, height: 800 });
	await part.openEditor(input('/source.ts'));
	const source = part.activeGroup;
	const right = part.addGroup(source, GroupDirection.RIGHT);
	const below = part.addGroup(source, GroupDirection.DOWN);
	const groups = part;
	const activated: number[] = [];
	using listener = groups.onDidChangeActiveGroup(group => activated.push(group.id));
	const target = input('/right.ts');
	assert.equal((await part.openEditor(target, {}, 'sideGroup')).group, right);
	assert.equal(groups.activateGroup(source), source);
	right.setLocked(true);
	assert.equal((await part.openEditor(target, { preserveFocus: true }, 'sideGroup')).group, right);
	await configuration.updateValue('workbench.editor.openSideBySideDirection', 'down');
	assert.equal((await part.openEditor(input('/below.ts'), {}, 'sideGroup')).group, below);
	assert.deepEqual(activated, [right.id, source.id, below.id]);
	assert.equal(part.count, 3);
});

test('implicit opens protect a locked last group and roll back a failed split', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using cleanup = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(descriptor('test.locked', '.ts', () => new TestEditorPane('test.locked')));
	using part = createEditorPart(dom.window.document.body, { registry });
	const original = input('/original.ts');
	await part.openEditor(original);
	const locked = part.activeGroup;
	locked.setLocked(true);
	await assert.rejects(part.openEditor(input('/failed.ts'), { preferredEditorId: 'missing', ignoreError: true }), /Unknown editor pane/);
	assert.equal(part.count, 1);
	assert.equal(part.activeGroup, locked);
	assert.equal((await part.openEditor(original)).group, locked);
	assert.notEqual((await part.openEditor(input('/new.ts'))).group, locked);
	assert.deepEqual(locked.inputs, [original]);
});

test('EditorPart routes implicit opens away from automatically locked groups', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('ash.test.locked', '.ts', () => new TestEditorPane('ash.test.locked')));
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(AutoLockGroupsConfiguration, { 'ash.test.locked': true });
	const editor = createEditorPart(dom.window.document.body, { registry, configurationService: configuration });
	const original = input('C:\\project\\original.ts');
	const next = input('C:\\project\\next.ts');
	await editor.openEditor(original);
	await editor.splitActiveGroupHorizontal();
	assert.equal(editor.activeGroup.isLocked, true);
	assert.equal(editor.activeGroup.domNode.getAttribute('aria-label'), 'Editor group, locked');
	assert.equal(
		editor.activeGroup.domNode.querySelector<HTMLElement>('.ash-editor-group-lock-indicator')?.hidden,
		false,
	);
	const lockedGroup = editor.activeGroup;
	await editor.openEditor(next);
	assert.notEqual(editor.activeGroup, lockedGroup);
	assert.deepEqual(lockedGroup.inputs, [original]);
	assert.deepEqual(editor.activeGroup.inputs, [original, next]);
	assert.equal(editor.toggleActiveGroupLock(), true);
	assert.equal(editor.activeGroup.isLocked, true);
	const saved = editor.createState('locked-groups');
	assert.equal(editor.toggleActiveGroupLock(), false);
	await editor.applyState(saved);
	assert.equal(editor.activeGroup.isLocked, true);
	assert.equal(editor.activeGroup.id, saved.groups[saved.activeGroupIndex]!.id);
	await editor.applyState(saved, { allocateNewGroupIds: true });
	assert.ok(editor.groups.every(group => !saved.groups.some(previous => previous.id === group.id)));
	assert.equal(editor.activeGroup.activeInput?.resource.path, next.resource.path);
	assert.equal(editor.activeGroup.isLocked, true);
	editor.dispose();
	dom.window.close();
});

test('EditorPart confirms a large file before changing the active editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('ash.test.large', '.ts', () => new TestEditorPane('ash.test.large')));
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(EditorLargeFileConfirmationConfiguration, 1);
	const fileService = {
		stat: async (resource: URI) => ({
			resource,
			kind: 'file',
			sizeBytes: 2 * 1024 * 1024,
			readonly: false,
			modifiedAtMillis: undefined,
		}),
	} as unknown as IFileService;
	let allow = false;
	const dialogService = { confirm: async () => ({ confirmed: allow }) } as unknown as IDialogService;
	const editor = createEditorPart(dom.window.document.body, {
		registry,
		configurationService: configuration,
		fileService,
		dialogService,
	});
	const large = input('C:\\project\\large.ts');
	await assert.rejects(editor.openEditor(large), /cancelled/);
	assert.equal(editor.activeInput, undefined);
	allow = true;
	await editor.openEditor(large);
	assert.equal(editor.activeInput, large);
	editor.dispose();
	dom.window.close();
});

test('EditorPart passes Workbench file services to pane factories', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const textFileService = {
		_serviceBrand: undefined,
		onDidSave: Event.None,
		onDidChangeFiles: () => ({ dispose() { }, [Symbol.dispose]() { } }),
		resolve: async () => {
			throw new Error('not used');
		},
		save: async () => {
			throw new Error('not used');
		},
	};
	const fileService = {} as never;
	let observedTextFileService: unknown;
	let observedFileService: unknown;
	registry.registerEditorPane({
		id: 'ash.editor.text-service-test',
		name: 'Text Service Test',
		canOpen: () => EditorPaneMatch.Default,
		create: options => {
			observedTextFileService = options.textFileService;
			observedFileService = options.fileService;
			return new TestEditorPane('ash.editor.text-service-test');
		},
	});
	const editor = createEditorPart(dom.window.document.body, { registry, fileService, textFileService });

	await editor.openEditor(input('C:\\project\\main.ts'));

	assert.equal(observedTextFileService, textFileService);
	assert.equal(observedFileService, fileService);
	editor.dispose();
	dom.window.close();
});

test('EditorPart applies empty-editor tips changes without showing them over an editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
	);
	const keybindings = new TestKeybindingService();
	using configuration = new InMemoryConfigurationService();
	using services = new InstantiationService();
	services.registerInstance(IKeybindingService, keybindings);
	services.registerInstance(IConfigurationService, configuration);
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	await assert.rejects(configuration.updateValue('workbench.tips.enabled', 'false'), /must be boolean/);
	keybindings.set('test.openEditor', Keybinding.single(logicalKey('o', { primaryKey: true })));
	const entry = EditorGroupWatermarkEntries.register({
		id: 'test.openEditor',
		label: 'Open Editor',
		command: 'test.openEditor',
	});
	const editor = createEditorPart(dom.window.document.body, { keybindingService: keybindings, registry }, services);
	dom.window.document.body.append(editor.domNode);

	assert.match(editor.domNode.textContent ?? '', /Open Editor.*(?:Ctrl|⌘)O/);
	await configuration.updateValue('workbench.tips.enabled', false);
	assert.equal(editor.domNode.querySelector('.ash-editor-group-watermark-shortcuts')?.childElementCount, 0);
	await configuration.updateValue('workbench.tips.enabled', true);
	assert.match(editor.domNode.textContent ?? '', /Open Editor.*(?:Ctrl|⌘)O/);
	await editor.openEditor(input('C:\\project\\main.ts'));
	await configuration.updateValue('workbench.tips.enabled', false);
	await configuration.updateValue('workbench.tips.enabled', true);
	assert.equal(editor.domNode.querySelector<HTMLElement>('.ash-editor-group-watermark-shortcuts')?.hidden, true);
	await editor.closeEditor(editor.activeInput!);
	assert.equal(editor.domNode.querySelector<HTMLElement>('.ash-editor-group-watermark-shortcuts')?.hidden, false);
	assert.match(editor.domNode.textContent ?? '', /Open Editor.*(?:Ctrl|⌘)O/);

	editor.dispose();
	entry.dispose();
	keybindings.dispose();
	dom.window.close();
});

test('EditorPart close tooltips follow the configured shortcut and its removal', async () => {
	using localization = toDisposable(resetNlsResolver);
	const dom = new JSDOM('<!doctype html><body></body>');
	using cleanup = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('test.closeTooltip', '.ts', () => new TestEditorPane('test.closeTooltip')),
	);
	const keybindings = new TestKeybindingService();
	using bindingCleanup = toDisposable(() => keybindings.dispose());
	using services = new InstantiationService();
	services.registerInstance(IKeybindingService, keybindings);
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	using editor = createEditorPart(dom.window.document.body, { registry, keybindingService: keybindings }, services);
	const command = 'workbench.action.closeActiveEditor';
	const document = input('/project/launch.ts');
	await editor.openEditor(document, { pinned: true });
	const closeButton = () => editor.domNode.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!;
	assert.equal(closeButton().title, 'Close');
	for (const key of ['w', 'q']) {
		keybindings.set(command, Keybinding.single(logicalKey(key, { primaryKey: true })));
		const shortcut = getKeybindingLabel(keybindings.lookupKeybinding(command)!);
		assert.equal(closeButton().title, `Close (${shortcut})`);
		assert.equal(closeButton().getAttribute('aria-label'), 'Close launch.ts');
	}
	initializeTestLocalization('zh-CN');
	keybindings.set(command, Keybinding.single(logicalKey('x', { primaryKey: true })));
	assert.equal(closeButton().title, `关闭（${getKeybindingLabel(keybindings.lookupKeybinding(command)!)}）`);
	keybindings.set(command, undefined);
	assert.equal(closeButton().title, '关闭');
	const closed = new DeferredPromise<void>();
	using closeListener = editor.onDidChangeEditors(event => {
		if (event.kind === 'groupChanged' && event.event.kind === 'editorClosed') void closed.complete(undefined);
	});
	closeButton().click();
	await closed.p;
	assert.equal(editor.activeInput, undefined);
});

test('EditorPart saves the active pane through the editor contract', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const pane = new TestEditorPane('ash.editor.save-test');
	registry.registerEditorPane(descriptor('ash.editor.save-test', '.save', () => pane));
	const editor = createEditorPart(dom.window.document.body, { registry });

	await editor.openEditor(input('C:\\project\\document.save'));
	await editor.saveActiveEditor();

	assert.equal(pane.saveCount, 1);
	editor.dispose();
	dom.window.close();
});

test('EditorPart reports explicit save and close failures through the pane while keeping its draft', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		const document = input('/project/draft.pdf');
		using copy = new TestWorkingCopy(document.resource);
		copy.markDirty();
		const conflict = new Error('Save conflict');
		copy.save = async () => { throw conflict; };
		const reported: unknown[] = [];
		const pane = new TestEditorPane('ash.editor.save-failure', copy);
		pane.save = () => copy.save();
		pane.reportSaveError = error => { reported.push(error); };
		registry.registerEditorPane(descriptor(pane.id, '.pdf', () => pane));
		using editor = createEditorPart(dom.window.document.body, {
			registry,
			fileDialogService: new TestFileDialogService(ConfirmResult.SAVE),
		});
		await editor.openEditor(document);
		await editor.saveActiveEditor();
		assert.equal(await editor.closeEditor(document), false);
		assert.deepEqual(reported, [conflict, conflict]);
		assert.equal(editor.activeInput, document);
		assert.equal(copy.isDirty, true);
	} finally {
		dom.window.close();
	}
});

test('EditorPart opens cross-resource language targets and reveals their selection', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const panes: TestEditorPane[] = [];
	let openLocation: ((location: LocationLink) => void | Promise<void>) | undefined;
	registry.registerEditorPane({
		id: 'ash.editor.navigation-test',
		name: 'Navigation Test',
		canOpen: () => EditorPaneMatch.Default,
		create: options => {
			openLocation = options.onOpenLocation!;
			return trackPane(panes, 'ash.editor.navigation-test');
		},
	});
	const editor = createEditorPart(dom.window.document.body, { registry });
	await editor.openEditor(input('C:\\project\\main.ts'));
	const target = URI.file('C:\\project\\target.ts');
	const range = Range.fromPositions(new Position(4 + 1, 1 + 1), new Position(4 + 1, 8 + 1));

	await openLocation!({ uri: target, range });

	assert.equal(editor.activeInput?.resource.toString(), target.toString());
	assert.deepEqual(panes[1]?.revealedRanges, [range]);
	const narrower = Range.fromPositions(new Position(4 + 1, 3 + 1), new Position(4 + 1, 7 + 1));
	await openLocation!({ uri: target, range, targetSelectionRange: narrower });
	assert.deepEqual(panes[1]?.revealedRanges, [range, narrower]);
	editor.dispose();
	dom.window.close();
});

test('dirty and clean notifications retain the tab and update its accessible name', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const file = input('C:/project/main.ts');
	using copy = new TestWorkingCopy(file.resource);
	using registration = registry.registerEditorPane(descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code', copy)));
	using editor = createEditorPart(dom.window.document.body, { registry });
	await editor.openEditor(file, { pinned: true });
	const tab = editor.domNode.querySelector<HTMLElement>('.ash-tab')!;
	const label = tab.querySelector<HTMLElement>('[role="tab"]')!;
	const clean = label.getAttribute('aria-label');
	copy.markDirty();
	assert.equal(tab.dataset.state, 'dirty');
	assert.match(label.getAttribute('aria-label')!, /unsaved changes/i);
	await copy.save();
	assert.equal(editor.domNode.querySelector('.ash-tab'), tab);
	assert.equal(tab.dataset.state, undefined);
	assert.equal(label.getAttribute('aria-label'), clean);
});

test('EditorPart retains tabs and switches loaded panes', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const panes: TestEditorPane[] = [];
	registry.registerEditorPane(descriptor('stanza.editor.code', '.ts', () => trackPane(panes, 'stanza.editor.code')));
	registry.registerEditorPane(
		descriptor('ash.editor.codeBlockEditorWidget', '.md', () =>
			trackPane(panes, 'ash.editor.codeBlockEditorWidget'),
		),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	dom.window.document.body.append(editor.domNode);

	const typescript = input('C:/project/main.ts');
	const alphaPane = await editor.openEditor(typescript);
	assert.equal(editor.groups.length, 1);
	assert.equal(editor.activeGroup, editor.groups[0]);
	assert.equal(editor.activePane, alphaPane);
	assert.equal(editor.activeInput, typescript);
	assert.deepEqual(editor.activeGroup.inputs, [typescript]);
	assert.equal(
		editor.domNode.querySelector('.ash-editor-pane-host:not([hidden])')?.textContent,
		'stanza.editor.code',
	);
	assert.deepEqual(panes[0]?.visibilities, [false, true]);
	const titleControl = editor.domNode.querySelector('.ash-editor-title-control');
	const tablist = titleControl?.querySelector('.ash-ordinary-editor-tabs-row .ash-action-bar');
	const toolbar = titleControl?.querySelector('.ash-editor-title-actions > .ash-action-bar');
	assert.equal(tablist?.getAttribute('role'), 'tablist');
	assert.equal(toolbar?.querySelector('button'), null);
	assert.equal(toolbar?.getAttribute('role'), 'presentation', 'An empty action bar is omitted from toolbar navigation');
	assert.equal(toolbar?.classList.contains('ash-toolbar'), true);
	assert.equal(
		titleControl
			?.querySelector('.ash-editor-tabs-control .ash-scrollable-element')
			?.getAttribute('data-scroll-direction'),
		'horizontal',
	);
	assert.equal(
		titleControl?.querySelector('.ash-editor-tabs-control .ash-tab-list')?.classList.contains('ash-tab-list-flush'),
		true,
	);
	assert.equal(titleControl?.querySelector('.ash-multi-row-editor-tabs-control ~ .ash-editor-title-actions'), toolbar?.parentElement);
	const firstTab = tablist?.querySelector<HTMLElement>("[role='tab']");
	assert.equal(firstTab?.querySelector('.ash-icon-label-text')?.textContent, 'main.ts');
	assert.equal(firstTab?.getAttribute('aria-selected'), 'true');
	const firstPanelId = firstTab?.getAttribute('aria-controls');
	assert.ok(firstPanelId);
	assert.equal(editor.domNode.querySelector(`#${firstPanelId}`)?.getAttribute('role'), 'tabpanel');

	editor.layout({ width: 800, height: 600 });
	assert.deepEqual(panes[0]?.dimension, { width: 800, height: 543 });
	editor.focus();
	assert.equal(panes[0]?.focusCount, 1);

	const markdown = input('C:/project/paper.md');
	const codeBlockEditorWidgetPane = await editor.openEditor(markdown);
	assert.equal(editor.activePane, codeBlockEditorWidgetPane);
	assert.equal(editor.activeInput, markdown);
	assert.deepEqual(editor.activeGroup.inputs, [typescript, markdown]);
	assert.equal(
		editor.domNode.querySelector('.ash-editor-pane-host:not([hidden])')?.textContent,
		'ash.editor.codeBlockEditorWidget',
	);
	assert.equal(panes[0]?.disposed, false);
	assert.deepEqual(panes[0]?.visibilities.slice(-1), [false]);
	assert.deepEqual(panes[1]?.dimension, { width: 800, height: 543 });
	const tabs = editor.domNode.querySelectorAll<HTMLElement>("[role='tab']");
	assert.equal(tabs.length, 2);
	assert.deepEqual(
		[...tabs].map(tab => tab.getAttribute('aria-selected')),
		['false', 'true'],
	);

	tabs[0]?.click();
	assert.equal(editor.activeInput, typescript);
	assert.equal(editor.activePane, alphaPane);
	assert.equal(panes[0]?.focusCount, 2);
	assert.deepEqual(
		[...editor.domNode.querySelectorAll<HTMLElement>("[role='tab']")].map(tab => tab.getAttribute('aria-selected')),
		['true', 'false'],
	);
	const closed = new DeferredPromise<void>();
	using closeListener = editor.onDidChangeEditors(event => {
		if (event.kind === 'groupChanged' && event.event.kind === 'editorClosed') void closed.complete(undefined);
	});
	editor.domNode.querySelector<HTMLButtonElement>('.ash-editor-tabs-control .ash-tab-close-action button')?.click();
	await closed.p;
	assert.equal(panes[0]?.disposed, true);
	assert.equal(editor.activeInput, markdown);
	assert.equal(editor.activePane, codeBlockEditorWidgetPane);
	assert.deepEqual(editor.activeGroup.inputs, [markdown]);
	assert.equal(editor.domNode.querySelectorAll("[role='tab']").length, 1);

	const content = h(dom.window.document, 'div');
	content.textContent = 'Welcome';
	await editor.setContent(content);
	assert.equal(editor.activePane, undefined);
	assert.equal(editor.activeInput, undefined);
	assert.equal(panes[1]?.disposed, true);
	assert.equal(editor.domNode.textContent, 'Welcome');

	editor.dispose();
	dom.window.close();
});

test('EditorPart replaces preview tabs and preserves pinned tabs', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const panes: TestEditorPane[] = [];
	registry.registerEditorPane(descriptor('stanza.editor.code', '.ts', () => trackPane(panes, 'stanza.editor.code')));
	const editor = createEditorPart(dom.window.document.body, { registry });
	dom.window.document.body.append(editor.domNode);
	const first = input('C:/project/first.ts');
	const second = input('C:/project/second.ts');
	const third = input('C:/project/third.ts');

	await editor.openEditor(first, { pinned: false });
	assert.deepEqual(editor.activeGroup.inputs, [first]);
	assert.equal(editor.domNode.querySelectorAll('.ash-tab.preview').length, 1);

	await editor.openEditor(second, { pinned: false });
	assert.deepEqual(editor.activeGroup.inputs, [second]);
	assert.equal(panes[0]?.disposed, true);
	assert.equal(editor.domNode.querySelector('.ash-tab.preview .ash-icon-label-text')?.textContent, 'second.ts');

	await editor.openEditor(second, { pinned: true });
	assert.deepEqual(editor.activeGroup.inputs, [second]);
	assert.equal(editor.domNode.querySelector('.ash-tab.preview'), null);

	await editor.openEditor(third, { pinned: false });
	assert.deepEqual(editor.activeGroup.inputs, [second, third]);
	assert.equal(editor.domNode.querySelectorAll('.ash-tab.preview').length, 1);
	assert.equal(editor.domNode.querySelector('.ash-tab.preview .ash-icon-label-text')?.textContent, 'third.ts');

	editor.dispose();
	dom.window.close();
});

test('external attachment URI drop opens its source range without treating the selection as file identity', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		const revealed = new DeferredPromise<Range>();
		using registration = registry.registerEditorPane(
			descriptor('test.attachmentDrop', '.ts', () => {
				const pane = new TestEditorPane('test.attachmentDrop');
				pane.revealRange = range => {
					void revealed.complete(range);
				};
				return pane;
			}),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		await editor.openEditor(input('/project/original.ts'));
		const transfer = {
			types: ['text/uri-list'],
			files: [],
			getData: (type: string) => (type === 'text/uri-list' ? 'file:///project/captured.ts#4,2-5,8' : ''),
		};
		const event = new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(event, 'dataTransfer', { value: transfer });
		editor.activeGroup.domNode.querySelector('.ash-tab')!.dispatchEvent(event);
		assert.deepEqual(await revealed.p, new Range(4, 2, 5, 8));
		assert.deepEqual(
			editor.activeGroup.inputs.map(input => input.resource.toString()),
			['file:///project/captured.ts', 'file:///project/original.ts'],
		);
	} finally {
		dom.window.close();
	}
});

for (const scenario of [
	{ selected: [0, 1], primary: 1, target: 4, after: false, expected: [2, 3, 0, 1, 4] },
	{ selected: [0, 2], primary: 0, target: 1, after: false, expected: [0, 2, 1, 3, 4] },
	{ selected: [1, 3], primary: 3, target: 0, after: false, expected: [1, 3, 0, 2, 4] },
	{ selected: [0, 2], primary: 2, target: 2, after: true, expected: [1, 0, 2, 3, 4] },
	{ selected: [0, 2], primary: 2, target: undefined, after: true, expected: [1, 3, 4, 0, 2] },
	{ selected: [0, 1], primary: 2, target: 0, after: false, expected: [2, 0, 1, 3, 4] },
	{ selected: [1], primary: 1, target: 4, after: true, expected: [0, 2, 3, 4, 1], copy: true },
]) {
	test(`tab drag reorders selection ${scenario.selected} from ${scenario.primary} at ${scenario.target}:${scenario.after}`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(descriptor('test.batchDrop', '.ts', () => new TestEditorPane('test.batchDrop')));
			using editor = createEditorPart(dom.window.document.body, { registry });
			const group = editor.activeGroup;
			const inputs = Array.from({ length: 5 }, (_, index) => input(`/project/${index}.ts`));
			for (const input of inputs) await group.openEditor(input, { pinned: true });
			const labels = group.domNode.querySelectorAll<HTMLElement>('[role="tab"]');
			labels[scenario.selected[0]!]!.click();
			for (const index of scenario.selected.slice(1)) labels[index]!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
			const tabs = [...group.domNode.querySelectorAll<HTMLElement>('.ash-tab')];
			tabs.forEach((tab, index) => { tab.getBoundingClientRect = () => new dom.window.DOMRect(index * 100, 0, 100, 35); });
			const data = new Map<string, string>();
			const images: Element[] = [];
			const drag = new dom.window.MouseEvent('dragstart', { bubbles: true });
			Object.defineProperty(drag, 'dataTransfer', {
				value: {
					setData: (key: string, value: string) => data.set(key, value),
					getData: (key: string) => data.get(key) ?? '',
					setDragImage: (element: Element) => images.push(element),
				}
			});
			tabs[scenario.primary]!.dispatchEvent(drag);
			const selected = scenario.selected.includes(scenario.primary) ? scenario.selected : [scenario.primary];
			assert.deepEqual(images, [tabs[scenario.primary]]);
			assert.deepEqual(group.selectedInputs, selected.map(index => inputs[index]));
			assert.deepEqual(extractEditorsDropData(drag as DragEvent).map(editor => editor.resource), group.selectedInputs.map(input => input.resource));
			const target = scenario.target === undefined ? group.domNode.querySelector('[role="tablist"]')! : tabs[scenario.target]!;
			target.dispatchEvent(new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true, clientX: scenario.target === undefined ? 600 : scenario.target * 100 + (scenario.after ? 75 : 25), altKey: 'copy' in scenario, ctrlKey: 'copy' in scenario }));
			assert.deepEqual(group.inputs, scenario.expected.map(index => inputs[index]));
			assert.deepEqual(group.selectedInputs, scenario.expected.filter(index => selected.includes(index)).map(index => inputs[index]));
			assert.equal(group.activeInput, inputs[scenario.primary]);
		} finally { dom.window.close(); }
	});
}

for (const operation of ['move', 'copy', 'singleton-copy', 'mixed-copy', 'pin-move', 'unpin-move'] as const) {
	test(`tab drag transfers selected editors across groups with ${operation}`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(descriptor('test.batchTransfer', '.ts', () => new TestEditorPane('test.batchTransfer')));
			using editor = createEditorPart(dom.window.document.body, { registry });
			const source = editor.activeGroup;
			let copies = 0;
			const first = { ...input('/project/first.ts'), ...(operation === 'singleton-copy' || operation === 'mixed-copy' ? { capabilities: EditorInputCapabilities.Singleton } : {}), copy() { copies++; return { ...this }; } };
			const second = { ...input('/project/second.ts'), copy() { copies++; return { ...this }; } };
			const retained = input('/project/retained.ts');
			for (const input of [first, second, retained]) await source.openEditor(input);
			if (operation === 'unpin-move') source.stickEditor(first);
			const target = editor.addGroup(source.id, GroupDirection.RIGHT);
			const existing = input('/project/target.ts');
			await target.openEditor(existing);
			if (operation === 'pin-move') target.stickEditor(existing);
			const labels = source.domNode.querySelectorAll<HTMLElement>('[role="tab"]');
			labels[0]!.click();
			if (operation !== 'singleton-copy') labels[1]!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
			const selected = operation === 'singleton-copy' ? [first] : [first, second];
			const sourceTab = source.domNode.querySelectorAll<HTMLElement>('.ash-tab')[operation === 'singleton-copy' ? 0 : 1]!;
			sourceTab.dispatchEvent(new dom.window.MouseEvent('dragstart', { bubbles: true }));
			target.domNode.dispatchEvent(new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true }));
			const preview = target.domNode.querySelector('.ash-editor-drop-preview')!;
			assert.equal(preview.textContent, 'Move here');
			const copyRequested = operation === 'copy' || operation === 'singleton-copy' || operation === 'mixed-copy';
			target.domNode.dispatchEvent(new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true, altKey: copyRequested, ctrlKey: copyRequested }));
			assert.equal(preview.textContent, operation === 'copy' || operation === 'mixed-copy' ? 'Copy here' : 'Move here');
			const targetTab = target.domNode.querySelector<HTMLElement>('.ash-tab')!;
			targetTab.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 100, 35);
			const transfer = { dropEffect: 'none' };
			const over = new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 25, altKey: copyRequested, ctrlKey: copyRequested });
			Object.defineProperty(over, 'dataTransfer', { value: transfer });
			targetTab.dispatchEvent(over);
			assert.equal(preview.isConnected, false);
			assert.equal(transfer.dropEffect, operation === 'copy' || operation === 'mixed-copy' ? 'copy' : 'move');
			targetTab.dispatchEvent(new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 25, altKey: copyRequested, ctrlKey: copyRequested }));
			await nextTask();
			await nextTask();
			assert.deepEqual(target.inputs.map(input => input.resource.path), [...selected, existing].map(input => input.resource.path));
			assert.deepEqual(source.inputs, operation === 'copy' ? [first, second, retained] : operation === 'singleton-copy' || operation === 'mixed-copy' ? [second, retained] : [retained]);
			assert.deepEqual(target.selectedInputs.map(input => input.resource.path), [selected[selected.length - 1]!.resource.path]);
			assert.equal(selected.every(input => target.isSticky(input)), operation === 'pin-move');
			assert.equal(target.activeInput?.resource.path, selected[selected.length - 1]!.resource.path);
			assert.equal(copies, operation === 'copy' ? 2 : operation === 'mixed-copy' ? 1 : 0);
		} finally { dom.window.close(); }
	});
}

for (const pin of [true, false]) {
	test(`tab drag ${pin ? 'pins' : 'unpins'} editors when crossing pinned tab rows`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(descriptor('test.pinnedDrop', '.ts', () => new TestEditorPane('test.pinnedDrop')));
			using editor = createEditorPart(dom.window.document.body, { registry });
			const group = editor.activeGroup;
			const first = input('/project/first.ts'), second = input('/project/second.ts'), third = input('/project/third.ts');
			for (const input of [first, second, third]) await group.openEditor(input);
			group.stickEditor(first);
			const tabs = [...group.domNode.querySelectorAll<HTMLElement>('.ash-tab')];
			const source = tabs[pin ? 2 : 0]!;
			const target = tabs[pin ? 0 : 1]!;
			target.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 100, 35);
			source.dispatchEvent(new dom.window.MouseEvent('dragstart', { bubbles: true }));
			target.dispatchEvent(new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 25 }));
			assert.equal(group.isSticky(pin ? third : first), pin);
			assert.deepEqual(group.inputs, pin ? [third, first, second] : [first, second, third]);
		} finally { dom.window.close(); }
	});
}

for (const sticky of [false, true]) test(`dropping a tab into its own content preserves order and pin state (${sticky ? 'pinned' : 'ordinary'})`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.selfContentDrop', '.ts', () => new TestEditorPane('test.selfContentDrop')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		const group = editor.activeGroup;
		const inputs = [input('/first.ts'), input('/second.ts'), input('/third.ts')];
		for (const input of inputs) await group.openEditor(input, { pinned: true });
		if (sticky) group.stickEditor(inputs[0]!);
		group.domNode.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 800, 600);
		group.domNode.querySelector('.ash-tab')!.dispatchEvent(new dom.window.MouseEvent('dragstart', { bubbles: true }));
		group.domNode.dispatchEvent(new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 795, clientY: 300 }));
		assert.equal(group.domNode.querySelector('.ash-editor-drop-label')?.textContent, 'Split right');
		for (const copy of [false, true]) {
			const over = new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 400, clientY: 300, altKey: copy, ctrlKey: copy });
			const transfer = { dropEffect: 'move' };
			Object.defineProperty(over, 'dataTransfer', { value: transfer });
			group.domNode.dispatchEvent(over);
			assert.equal(transfer.dropEffect, 'none');
			assert.equal(group.domNode.querySelector('.ash-editor-drop-preview'), null);
			assert.equal(group.domNode.dataset.editorDropDirection, undefined);
		}
		group.domNode.dispatchEvent(new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 }));
		await nextTask();
		assert.deepEqual(group.inputs, inputs);
		assert.equal(group.isSticky(inputs[0]!), sticky);
		assert.equal(editor.groups.length, 1);
		assert.equal(group.domNode.querySelector('.ash-editor-drop-overlay'), null);
	} finally { dom.window.close(); }
});

for (const scenario of [
	{ wholeGroup: false, copy: false, singleton: false, allowed: false },
	{ wholeGroup: true, copy: false, singleton: false, allowed: false },
	{ wholeGroup: false, copy: true, singleton: false, allowed: true },
	{ wholeGroup: false, copy: true, singleton: true, allowed: false },
]) test(`self split validates the drag operation ${JSON.stringify(scenario)}`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.selfSplitDrop', '.ts', () => new TestEditorPane('test.selfSplitDrop')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		editor.layout({ width: 800, height: 600 });
		const group = editor.activeGroup;
		const retained = { ...input('/retained.ts'), capabilities: scenario.singleton ? EditorInputCapabilities.Singleton : EditorInputCapabilities.None };
		await group.openEditor(retained, { pinned: true });
		group.domNode.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 800, 600);
		const source = group.domNode.querySelector(scenario.wholeGroup ? '.ash-editor-title-control' : '.ash-tab')!;
		source.dispatchEvent(new dom.window.MouseEvent('dragstart', { bubbles: true }));
		const transfer = { dropEffect: 'move' };
		const options = { bubbles: true, cancelable: true, clientX: 795, clientY: 300, altKey: scenario.copy, ctrlKey: scenario.copy };
		const over = new dom.window.MouseEvent('dragover', options);
		Object.defineProperty(over, 'dataTransfer', { value: transfer });
		group.domNode.dispatchEvent(over);
		assert.equal(transfer.dropEffect, scenario.allowed ? 'copy' : 'none');
		assert.equal(group.domNode.querySelector('.ash-editor-drop-label')?.textContent, scenario.allowed ? 'Split right' : undefined);
		assert.equal(group.domNode.dataset.editorDropDirection, scenario.allowed ? 'right' : undefined);
		group.domNode.dispatchEvent(new dom.window.MouseEvent('drop', options));
		await nextTask();
		assert.deepEqual(group.inputs, [retained]);
		assert.equal(editor.groups.length, scenario.allowed ? 2 : 1);
		assert.equal(group.domNode.querySelector('.ash-editor-drop-overlay'), null);
		if (scenario.allowed) assert.deepEqual(editor.activeGroup.inputs, [retained]);
	} finally { dom.window.close(); }
});

function tabPointer(dom: JSDOM, tab: Element, type: string, clientX: number, clientY: number, options: PointerEventInit = {}): void {
	tab.dispatchEvent(new dom.window.PointerEvent(type, {
		bubbles: true, cancelable: true, isPrimary: true, pointerType: 'mouse', pointerId: 7,
		button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY, screenX: clientX, screenY: clientY, ...options,
	}));
}

test('Agent Window tabs use the nearest split on first movement and merge in the middle half', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.agentDrop', '.ts', () => new TestEditorPane('test.agentDrop')));
		Object.defineProperty(dom.window, 'innerWidth', { value: 1200 });
		using editor = createAgentWindowEditorPart(dom.window.document, registry);
		editor.layout({ width: 1200, height: 800 });
		const source = editor.activeGroup;
		await source.openEditor(input('/source.ts'), { pinned: true });
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);
		await target.openEditor(input('/target.ts'), { pinned: true });
		const offset = editor.getTabsHeight();
		target.domNode.getBoundingClientRect = () => new dom.window.DOMRect(600, 0, 600, 720 + offset);
		dom.window.document.elementFromPoint = () => target.domNode;
		const tab = source.domNode.querySelector('[role="tab"]')!;
		assert.equal(tab.closest<HTMLElement>('.ash-tab')!.draggable, false);
		tabPointer(dom, tab, 'pointerdown', 20, 12);
		tabPointer(dom, tab, 'pointermove', 23, 12);
		assert.equal(dom.window.document.querySelector('.ash-drag-image'), null);
		for (const [x, y, hint] of [
			[150, 360, 'Split left'],
			[151, 360, 'Move here'],
			[450, 360, 'Split right'],
			[300, 180, 'Split up'],
			[300, 540, 'Split down'],
			// 120/600 is farther from the left than 130/720 is from the top.
			[120, 130, 'Split up'],
			[120, 170, 'Split left'],
			[449, 539, 'Move here'],
		] as const) {
			tabPointer(dom, tab, 'pointermove', 600 + x, offset + y);
			assert.equal(target.domNode.querySelector('.ash-editor-drop-label')?.textContent, hint, `at ${x},${y}`);
		}
		assert.equal(dom.window.document.querySelector('.ash-tab-drag-image')?.textContent, 'source.ts');
		tabPointer(dom, tab, 'pointerup', 900, offset + 360);
		await nextTask();
		assert.equal(target.domNode.querySelector('.ash-editor-drop-preview'), null);
		assert.equal(dom.window.document.querySelector('.ash-drag-image, .ash-editor-drop-overlay'), null);
		assert.deepEqual(target.inputs.map(input => input.resource.path), ['/target.ts', '/source.ts']);
	} finally { dom.window.close(); }
});

for (const single of [true, false]) test(`Agent Window keeps a live tab preview over ${single ? 'the edge of the only tab’s group' : 'the center of the source group'}`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.returnTab', '.ts', () => new TestEditorPane('test.returnTab')));
		using editor = createAgentWindowEditorPart(dom.window.document, registry);
		const group = editor.activeGroup;
		await group.openEditor(input('/first.ts'), { pinned: true });
		if (!single) await group.openEditor(input('/second.ts'), { pinned: true });
		const original = [...group.inputs];
		group.domNode.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 800, 600);
		dom.window.document.elementFromPoint = () => group.domNode;
		const tab = group.domNode.querySelector('[role="tab"]')!;
		tabPointer(dom, tab, 'pointerdown', 20, 12);
		tabPointer(dom, tab, 'pointermove', single ? 795 : 400, 300);
		assert.equal(dom.window.document.querySelector('.ash-tab-drag-image')?.textContent, 'first.ts');
		assert.equal(group.domNode.querySelector('.ash-editor-drop-preview'), null);
		tabPointer(dom, tab, 'pointerup', single ? 795 : 400, 300);
		await nextTask();
		assert.deepEqual(group.inputs, original);
		assert.equal(editor.groups.length, 1);
		assert.equal(dom.window.document.querySelector('.ash-editor-drop-overlay, .ash-drag-image'), null);
	} finally { dom.window.close(); }
});

test('Agent Window pointer reorder preserves the selected set and cancels without a drop on Escape', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.pointerReorder', '.ts', () => new TestEditorPane('test.pointerReorder')));
		using editor = createAgentWindowEditorPart(dom.window.document, registry);
		const group = editor.activeGroup;
		const inputs = [input('/a.ts'), input('/b.ts'), input('/c.ts')];
		for (const input of inputs) await group.openEditor(input, { pinned: true });
		const labels = group.domNode.querySelectorAll<HTMLElement>('[role="tab"]');
		labels[0]!.click();
		labels[1]!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
		const last = labels[2]!.closest<HTMLElement>('.ash-tab')!;
		last.getBoundingClientRect = () => new dom.window.DOMRect(200, 0, 100, 35);
		dom.window.document.elementFromPoint = () => labels[2]!;
		const start = () => {
			tabPointer(dom, labels[1]!, 'pointerdown', 120, 15);
			tabPointer(dom, labels[1]!, 'pointermove', 285, 15);
		};
		start();
		assert.equal(last.classList.contains('ash-dnd-drop-after'), true);
		const image = dom.window.document.querySelector('.ash-tab-drag-image')!;
		assert.equal(image.textContent, 'b.ts + 1');
		assert.equal(image.querySelector('button, .ash-icon, [role="tab"]'), null);
		labels[1]!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		assert.equal(dom.window.document.querySelector('.ash-drag-image, .ash-dnd-drop-after, .ash-dnd-dragging, .ash-editor-drop-overlay'), null);
		tabPointer(dom, labels[1]!, 'pointerup', 285, 15);
		assert.deepEqual(group.inputs, inputs);
		start();
		tabPointer(dom, labels[1]!, 'pointerup', 285, 15);
		assert.deepEqual(group.inputs, [inputs[2], inputs[0], inputs[1]]);
		assert.deepEqual(group.selectedInputs, inputs.slice(0, 2));
	} finally { dom.window.close(); }
});

test('Agent Window rejects the whole selection when one tab cannot move to the destination', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.blockedTab', '.ts', () => new TestEditorPane('test.blockedTab')));
		using editor = createAgentWindowEditorPart(dom.window.document, registry);
		const source = editor.activeGroup;
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);
		const first = input('/movable.ts');
		const locked = { ...input('/locked.ts'), canMove: () => 'Keep this editor in its own group' };
		await source.openEditor(first, { pinned: true });
		await source.openEditor(locked, { pinned: true });
		await target.openEditor(input('/target.ts'), { pinned: true });
		const labels = source.domNode.querySelectorAll<HTMLElement>('[role="tab"]');
		labels[0]!.click();
		labels[1]!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
		assert.deepEqual(source.selectedInputs, [first, locked]);
		source.domNode.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 500, 600);
		target.domNode.getBoundingClientRect = () => new dom.window.DOMRect(500, 0, 500, 600);
		dom.window.document.elementFromPoint = x => x > 500 ? target.domNode : source.domNode;
		tabPointer(dom, labels[0]!, 'pointerdown', 10, 15);
		tabPointer(dom, labels[0]!, 'pointermove', 30, 300);
		assert.equal(dom.window.document.querySelector('.ash-tab-drag-image')?.textContent, 'movable.ts + 1');
		assert.equal(source.domNode.querySelector('.ash-editor-drop-preview'), null);
		tabPointer(dom, labels[0]!, 'pointermove', 750, 300);
		assert.equal(target.domNode.querySelector('.ash-editor-drop-preview'), null);
		tabPointer(dom, labels[0]!, 'pointerup', 750, 300);
		await nextTask();
		assert.deepEqual(source.inputs, [first, locked]);
		assert.equal(target.inputs.length, 1);
	} finally { dom.window.close(); }
});

for (const copy of [false, true]) test(`Agent Window ${copy ? 'copies' : 'moves'} a captured tab between registered windows at the destination zoom`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const other = new JSDOM('<!doctype html><body></body>');
	try {
		const { registerWindow } = await import('../../../../../../base/browser/window.js');
		const targetWindow = other.window.document.defaultView!;
		using windowRegistration = registerWindow(targetWindow);
		Object.defineProperties(targetWindow, {
			screenX: { value: 1400 }, screenY: { value: 100 },
			innerWidth: { value: 800 }, outerWidth: { value: 1000 },
			innerHeight: { value: 600 }, outerHeight: { value: 800 },
		});
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.crossWindow', '.ts', () => new TestEditorPane('test.crossWindow')));
		using editor = createAgentWindowEditorPart(dom.window.document, registry);
		using receiver = createAgentWindowEditorPart(other.window.document, registry);
		const source = editor.activeGroup;
		const target = receiver.activeGroup;
		const moved = input('/moved.ts');
		await source.openEditor(moved, { pinned: true });
		await target.openEditor(input('/existing.ts'), { pinned: true });
		target.domNode.getBoundingClientRect = () => new other.window.DOMRect(0, 0, 800, 600);
		other.window.document.elementFromPoint = (x, y) => x === 400 && y === 300 ? target.domNode : null;
		dom.window.document.elementFromPoint = () => source.domNode;
		const tab = source.domNode.querySelector('[role="tab"]')!;
		tabPointer(dom, tab, 'pointerdown', 20, 15);
		tabPointer(dom, tab, 'pointermove', 1900, 525);
		assert.equal(dom.window.document.querySelector('.ash-drag-image'), null);
		assert.equal(other.window.document.querySelector('.ash-tab-drag-image')?.textContent, 'moved.ts');
		assert.equal(target.domNode.querySelector('.ash-editor-drop-label')?.textContent, 'Move here');
		tabPointer(dom, tab, 'pointermove', 1150, 400);
		assert.equal(other.window.document.querySelector('.ash-drag-image, .ash-editor-drop-preview'), null);
		tabPointer(dom, tab, 'pointermove', 200, 200);
		assert.equal(dom.window.document.querySelector('.ash-tab-drag-image')?.textContent, 'moved.ts');
		// Resolve the release again even if the last movement was over a different window.
		tabPointer(dom, tab, 'pointerup', 1900, 525, { ctrlKey: copy, altKey: copy });
		await nextTask();
		assert.equal(source.inputs.includes(moved), copy);
		assert.deepEqual(target.inputs.map(input => input.resource.path), ['/existing.ts', '/moved.ts']);
		for (const { window } of [dom, other]) {
			assert.equal(window.document.querySelector('.ash-editor-drop-overlay, .ash-drag-image, .ash-editor-drop-preview'), null);
		}
	} finally { dom.window.close(); other.window.close(); }
});

for (const preferred of ['right', 'down'] as const) test(`editor-area split hotzones follow the current ${preferred} preference and exclude the title`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.dropHotzones', '.ts', () => new TestEditorPane('test.dropHotzones')));
		using configuration = new InMemoryConfigurationService();
		using editor = createEditorPart(dom.window.document.body, { registry, configurationService: configuration });
		editor.layout({ width: 1200, height: 800 });
		const source = editor.activeGroup;
		await source.openEditor(input('/source.ts'), { pinned: true });
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);
		await target.openEditor(input('/target.ts'), { pinned: true });
		target.domNode.getBoundingClientRect = () => new dom.window.DOMRect(600, 0, 600, 800);
		// Read preferences while dragging rather than snapshotting configuration at construction.
		await configuration.updateValue('workbench.editor.openSideBySideDirection', preferred);
		for (const wholeGroup of [false, true]) {
			const dragSource = source.domNode.querySelector(wholeGroup ? '.ash-editor-title-control' : '.ash-tab')!;
			dragSource.dispatchEvent(new dom.window.MouseEvent('dragstart', { bubbles: true }));
			const offset = editor.getTabsHeight();
			const overlay = target.domNode.querySelector<HTMLElement>('.ash-editor-drop-overlay')!;
			assert.equal(overlay.style.top, `${offset}px`);
			assert.equal(target.domNode.querySelector('.ash-editor-drop-preview'), null);
			for (const point of [
				{ x: 0.5, y: 0.5, direction: undefined },
				{ x: 0.05, y: 0.5, direction: 'left' },
				{ x: 0.95, y: 0.5, direction: 'right' },
				{ x: 0.5, y: 0.05, direction: 'up' },
				{ x: 0.5, y: 0.95, direction: 'down' },
				{ x: 0.2, y: 0.02, direction: preferred === 'right' ? 'left' : 'up' },
				{ x: 0.8, y: 0.98, direction: preferred === 'right' ? 'right' : 'down' },
				{ x: 0.2, y: 0.5, direction: wholeGroup && preferred === 'right' ? 'left' : undefined },
				{ x: 0.5, y: 0.2, direction: wholeGroup && preferred === 'down' ? 'up' : undefined },
			]) {
				target.domNode.dispatchEvent(new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 600 + point.x * 600, clientY: offset + point.y * (800 - offset) }));
				assert.equal(target.domNode.dataset.editorDropDirection, point.direction, `${wholeGroup ? 'group' : 'tab'} at ${point.x},${point.y}`);
				const preview = target.domNode.querySelector('.ash-editor-drop-preview')!;
				assert.equal(preview.getAttribute('aria-hidden'), 'true');
				assert.equal(preview.querySelector('.ash-editor-drop-label')?.textContent, point.direction ? `Split ${point.direction}` : 'Move here');
				assert.equal(preview.querySelectorAll('[data-ash-icon-id]').length, 1);
				assert.equal(preview.querySelector('button, [role="tab"]'), null);
				assert.equal(source.domNode.querySelector('.ash-editor-drop-preview'), null);
			}
			dragSource.dispatchEvent(new dom.window.MouseEvent('dragend', { bubbles: true }));
			assert.equal(target.domNode.dataset.editorDropDirection, undefined);
			assert.equal(target.domNode.querySelector('.ash-editor-drop-preview'), null);
			assert.equal(target.domNode.querySelector('.ash-editor-drop-overlay'), null);
		}
	} finally { dom.window.close(); }
});

test('dragging a group title moves every retained pane without reopening editors', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		const panes: TestEditorPane[] = [];
		using registration = registry.registerEditorPane(descriptor('test.groupDrop', '.ts', () => trackPane(panes, 'test.groupDrop')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		editor.layout({ width: 1000, height: 700 });
		const source = editor.activeGroup;
		const first = input('/project/first.ts'), second = input('/project/second.ts');
		await source.openEditor(first, { pinned: true });
		await source.openEditor(second, { pinned: true });
		const activePane = source.activePane;
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);
		await target.openEditor(input('/project/target.ts'));
		target.domNode.getBoundingClientRect = () => new dom.window.DOMRect(500, 0, 500, 700);
		const drag = new dom.window.MouseEvent('dragstart', { bubbles: true });
		const images: Element[] = [];
		Object.defineProperty(drag, 'dataTransfer', { value: { setData() { }, setDragImage: (element: Element) => images.push(element) } });
		source.domNode.querySelector('.ash-editor-title-control')!.dispatchEvent(drag);
		assert.equal(images.length, 1);
		assert.ok(images[0]!.classList.contains('ash-drag-thumbnail'));
		assert.ok(images[0]!.querySelector('.ash-editor-title-control'));
		assert.equal(images[0]!.querySelector('.ash-drag-count')?.textContent, '+ 1');
		target.domNode.dispatchEvent(new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 750, clientY: editor.getTabsHeight() + 5 }));
		assert.equal(target.domNode.querySelector('.ash-editor-drop-label')?.textContent, 'Split up');
		target.domNode.dispatchEvent(new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true }));
		assert.equal(target.domNode.querySelector('.ash-editor-drop-preview'), null);
		assert.equal(editor.groups.length, 2);
		assert.deepEqual(source.inputs, [first, second]);
		assert.equal(source.activePane, activePane);
		assert.equal(editor.activeGroup, source);
		assert.equal(panes.length, 3);
		assert.equal(editor.serializeLayout().root.type, 'branch');
	} finally { dom.window.close(); }
});

for (const surface of ['tabs', 'content', 'split'] as const) test(`a contribution input without a source group opens through the ${surface} drop target`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const transfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.contributionDrop', '.ts', () => new TestEditorPane('test.contributionDrop')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		await editor.openEditor(input('/existing.ts'));
		const group = editor.activeGroup;
		group.domNode.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 800, 600);
		const dropped = input('/contribution.ts');
		transfer.setData([new DraggedEditorIdentifier(undefined, dropped)], DraggedEditorIdentifier.prototype);
		const target = surface === 'tabs' ? group.domNode.querySelector('.ash-tab')! : group.domNode;
		const coordinates = { clientX: 400, clientY: surface === 'split' ? editor.getTabsHeight() + 5 : 300 };
		target.dispatchEvent(new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true, ...coordinates }));
		assert.equal(group.domNode.querySelector('.ash-editor-drop-label')?.textContent, surface === 'tabs' ? undefined : surface === 'split' ? 'Split up' : 'Open here');
		target.dispatchEvent(new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true, ...coordinates }));
		await nextTask();
		assert.equal(editor.activeGroup.activeInput, dropped);
		assert.equal(editor.groups.length, surface === 'split' ? 2 : 1);
		assert.equal(group.inputs.some(input => input.resource.path === '/existing.ts'), true);
		assert.equal(transfer.hasData(DraggedEditorIdentifier.prototype), false);
	} finally { transfer.clearData(DraggedEditorIdentifier.prototype); dom.window.close(); }
});

test('dropping a tab above its group preserves the zero-valued Up direction and creates a vertical split', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.upwardDrop', '.ts', () => new TestEditorPane('test.upwardDrop')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		editor.layout({ width: 800, height: 600 });
		const source = editor.activeGroup;
		const first = input('/project/above.ts'), second = input('/project/below.ts');
		await source.openEditor(first);
		await source.openEditor(second);
		source.domNode.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 800, 600);
		const tab = source.domNode.querySelector('.ash-tab')!;
		tab.dispatchEvent(new dom.window.MouseEvent('dragstart', { bubbles: true }));
		source.domNode.dispatchEvent(new dom.window.MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 400, clientY: editor.getTabsHeight() + 5 }));
		assert.equal(source.domNode.dataset.editorDropDirection, 'up');
		source.domNode.dispatchEvent(new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true }));
		await nextTask();
		assert.equal(editor.groups.length, 2);
		assert.deepEqual(editor.activeGroup.inputs, [first]);
		assert.deepEqual(source.inputs, [second]);
		const layout = editor.createState('upward-drop').layout;
		const split = layout?.root;
		assert.equal(split?.type, 'branch');
		assert.equal(layout?.orientation, Orientation.VERTICAL);
		assert.equal(split?.type === 'branch' && split.data[0]?.type === 'leaf' && split.data[0].data.groupId, editor.activeGroup.id);
		assert.equal(source.domNode.dataset.editorDropDirection, undefined);
	} finally { dom.window.close(); }
});

for (const move of ['drop', 'moveEditorTo', 'openEditor'] as const) {
	test(`EditorPart keeps a preview after ${move} changes its position`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(
				descriptor('test.previewMove', '.ts', () => new TestEditorPane('test.previewMove')),
			);
			using editor = createEditorPart(dom.window.document.body, { registry });
			const group = editor.activeGroup;
			const first = input('/project/first.ts');
			const preview = input('/project/preview.ts');
			const last = input('/project/last.ts');
			await group.openEditor(first);
			await group.openEditor(preview, { pinned: false });
			await group.openEditor(last);
			const previewId = group.editors[1]!.instanceId;
			const changes: string[] = [];
			using listener = group.onDidModelChange(event => changes.push(event.kind));
			const movePreview = async (index: number): Promise<void> => {
				if (move === 'openEditor') await group.openEditor(preview, { index, pinned: false, inactive: true });
				else if (move === 'moveEditorTo') await group.moveEditorTo(preview, group, index);
				else {
					const source = group.domNode.querySelector(`.ash-tab[data-action-id="${previewId}"]`)!;
					const target = group.domNode.querySelectorAll('.ash-tab')[index]!;
					source.dispatchEvent(new dom.window.MouseEvent('dragstart', { bubbles: true }));
					target.dispatchEvent(new dom.window.MouseEvent('drop', { bubbles: true, cancelable: true }));
				}
			};

			// Drop indexes include the source tab; opening uses the final tab index.
			await movePreview(move === 'openEditor' ? 1 : 2);
			assert.deepEqual(group.inputs, [first, preview, last]);
			assert.equal(group.isPreview(preview), true);
			assert.deepEqual(changes, move === 'drop' ? ['activeEditorChanged'] : []);

			await movePreview(0);
			assert.deepEqual(group.inputs, [preview, first, last]);
			assert.equal(group.isPreview(preview), false);
			assert.equal(group.isSticky(preview), false);
			assert.equal(group.editors[0]!.instanceId, previewId);
			assert.equal(group.activeInput, move === 'drop' ? preview : last);
			assert.deepEqual(changes, [...(move === 'drop' ? ['activeEditorChanged'] : []), 'editorMoved', 'editorStateChanged']);
			assert.equal(group.domNode.querySelector('.ash-tab.preview'), null);

			const next = input('/project/next.ts');
			await group.openEditor(next, { pinned: false });
			assert.deepEqual(group.inputs, [preview, first, last, next]);
			assert.equal(group.isPreview(next), true);
		} finally {
			dom.window.close();
		}
	});
}

test('EditorPart keeps an existing preview when reopened at an explicit position by default', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.previewMove', '.ts', () => new TestEditorPane('test.previewMove')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const group = editor.activeGroup;
		const preview = input('/project/preview.ts');
		await group.openEditor(preview, { pinned: false });
		const instanceId = group.editors[0]!.instanceId;
		const changes: string[] = [];
		using listener = group.onDidModelChange(event => changes.push(event.kind));

		await group.openEditor(preview, { index: 0 });
		assert.equal(group.isPreview(preview), false);
		assert.equal(group.editors[0]!.instanceId, instanceId);
		assert.deepEqual(changes, ['editorStateChanged']);
		const next = input('/project/next.ts');
		await group.openEditor(next, { pinned: false });
		assert.deepEqual(group.inputs, [preview, next]);
	} finally {
		dom.window.close();
	}
});

test('EditorPart keeps a preview dragged to the end and leaves another preview untouched', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.previewMove', '.ts', () => new TestEditorPane('test.previewMove')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const group = editor.activeGroup;
		const first = input('/project/first.ts');
		const preview = input('/project/preview.ts');
		const last = input('/project/last.ts');
		await group.openEditor(first);
		await group.openEditor(last);
		await group.openEditor(preview, { pinned: false, index: 0 });

		await group.moveEditorTo(preview, group, group.inputs.length);
		assert.deepEqual(group.inputs, [first, last, preview]);
		assert.equal(group.isPreview(preview), false);
		const next = input('/project/next.ts');
		await group.openEditor(next, { pinned: false });
		await group.moveEditorTo(first, group, group.inputs.length);
		assert.deepEqual(group.inputs, [last, preview, next, first]);
		assert.equal(group.isPreview(next), true);
	} finally {
		dom.window.close();
	}
});

test('EditorPart leaves both previews intact when a cross-group move is rejected', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.previewMove', '.ts', () => new TestEditorPane('test.previewMove')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const source = editor.activeGroup;
		const preview = { ...input('/project/preview.ts'), canMove: () => 'Move rejected' };
		const destination = input('/project/destination.ts');
		await source.openEditor(preview, { pinned: false });
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);
		await target.openEditor(destination, { pinned: false });

		await assert.rejects(source.moveEditorTo(preview, target, 0), { message: 'Move rejected' });
		assert.deepEqual(source.inputs, [preview]);
		assert.deepEqual(target.inputs, [destination]);
		assert.equal(source.isPreview(preview), true);
		assert.equal(target.isPreview(destination), true);
	} finally {
		dom.window.close();
	}
});

test('EditorPart keeps the dirty source when a cross-group move opens an error page', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		const notes = input('/project/notes.md');
		using draft = new TestWorkingCopy(notes.resource);
		const missing = new FileNotFoundError(notes.resource);
		let fileWasMoved = false;
		using registration = registry.registerEditorPane(descriptor('test.markdownMove', '.md', () => {
			const pane = new TestEditorPane('test.markdownMove', draft);
			if (fileWasMoved) pane.inputError = missing;
			return pane;
		}));
		using editor = createEditorPart(dom.window.document.body, { registry });
		const source = editor.activeGroup;
		const original = await source.openEditor(notes) as TestEditorPane;
		draft.markDirty();
		source.stickEditor(notes);
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);

		fileWasMoved = true;
		await assert.rejects(source.moveEditorTo(notes, target, 0), error => error === missing);
		assert.equal(target.activePane?.id, 'workbench.editor.openError');
		assert.equal(target.isSticky(notes), false);
		assert.equal(source.activePane, original);
		assert.equal(original.disposed, false);
		assert.equal(source.isSticky(notes), true);
		assert.equal(source.editors[0]!.isDirty, true);

		fileWasMoved = false;
		await source.moveEditorTo(notes, target, 0);
		assert.deepEqual(source.inputs, []);
		assert.equal(original.disposed, true);
		assert.equal((target.activePane as TestEditorPane).workingCopy, draft);
		assert.equal(target.editors[0]!.isDirty, true);
		assert.equal(target.isSticky(notes), true);
	} finally {
		dom.window.close();
	}
});

test('EditorPart keeps the source when the destination closes before the move completes', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		const resource = input('/project/source.ts');
		using draft = new TestWorkingCopy(resource.resource);
		using registration = registry.registerEditorPane(descriptor('test.interruptedMove', '.ts', candidate =>
			new TestEditorPane('test.interruptedMove', candidate.input === resource ? draft : undefined)));
		using editor = createEditorPart(dom.window.document.body, { registry });
		const source = editor.activeGroup;
		const original = await source.openEditor(resource) as TestEditorPane;
		draft.markDirty();
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);
		const other = input('/project/other.ts');
		await target.openEditor(other);
		let destinationClose: Promise<boolean> | undefined;
		using listener = target.onDidModelChange(event => {
			if (event.kind === 'editorOpened') {
				queueMicrotask(() => { destinationClose = target.closeEditor(resource, { skipConfirmation: true }); });
			}
		});

		await assert.rejects(source.moveEditorTo(resource, target, 0), { name: 'EditorOpenSupersededError' });
		assert.equal(await destinationClose, true);
		assert.deepEqual(target.inputs, [other]);
		assert.equal(source.activePane, original);
		assert.equal(original.disposed, false);
		assert.equal(source.editors[0]!.isDirty, true);
	} finally {
		dom.window.close();
	}
});

test('EditorPart keeps a moved preview without replacing the destination preview', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.previewMove', '.ts', () => new TestEditorPane('test.previewMove')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const source = editor.activeGroup;
		const first = input('/project/first.ts');
		const preview = input('/project/preview.ts');
		const destinationPreview = input('/project/destination.ts');
		await source.openEditor(first);
		await source.openEditor(preview, { pinned: false });
		const previewId = source.editors[1]!.instanceId;
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);
		const destinationPane = (await target.openEditor(destinationPreview, { pinned: false })) as TestEditorPane;

		await source.moveEditorTo(preview, target, 0);
		assert.deepEqual(source.inputs, [first]);
		assert.deepEqual(target.inputs, [preview, destinationPreview]);
		assert.equal(target.activeInput, preview);
		assert.equal(target.isPreview(preview), false);
		assert.equal(target.isSticky(preview), false);
		assert.equal(target.editors[0]!.instanceId, previewId);
		assert.equal(target.isPreview(destinationPreview), true);
		assert.equal(destinationPane.disposed, false);

		const next = input('/project/next.ts');
		await target.openEditor(next, { pinned: false });
		assert.deepEqual(target.inputs, [preview, next]);
		assert.equal(target.isPreview(next), true);
	} finally {
		dom.window.close();
	}
});

test('EditorPart requires an explicit dirty-close decision', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const workingCopy = new TestWorkingCopy(URI.file('C:/project/dirty.ts'));
	workingCopy.markDirty();
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code', workingCopy)),
	);
	const fileDialogs = new TestFileDialogService(ConfirmResult.CANCEL, ConfirmResult.DONT_SAVE);
	const editor = createEditorPart(dom.window.document.body, { registry, fileDialogService: fileDialogs });
	const resourceInput = input('C:/project/dirty.ts');
	await editor.openEditor(resourceInput);

	assert.equal(await editor.closeEditor(resourceInput), false);
	assert.equal(editor.activeInput, resourceInput);
	assert.equal(workingCopy.isDirty, true);
	assert.equal(await editor.closeEditor(resourceInput), true);
	assert.equal(editor.activeInput, undefined);
	assert.equal(workingCopy.revertCount, 1);
	assert.deepEqual(fileDialogs.prompts, [['dirty.ts'], ['dirty.ts']]);

	editor.dispose();
	dom.window.close();
});

test('A deferred discard runs at tab removal and expires when another tab vetoes closing', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using registry = new EditorPaneRegistry();
	const paper = input('/paper.pdf');
	const other = input('/other.ts');
	using pdf = new TestWorkingCopy(paper.resource);
	using text = new TestWorkingCopy(other.resource);
	let discarded = 0;
	class PdfPane extends TestEditorPane {
		discardWorkingCopyOnClose(): void {
			assert.equal(this.disposed, false);
			discarded++;
		}
	}
	registry.registerEditorPane(descriptor('test.pdf', '.pdf', () => new PdfPane('test.pdf', pdf)));
	registry.registerEditorPane(descriptor('test.text', '.ts', () => new TestEditorPane('test.text', text)));
	const dialogs = new TestFileDialogService(ConfirmResult.DONT_SAVE, ConfirmResult.CANCEL, ConfirmResult.CANCEL, ConfirmResult.DONT_SAVE);
	using editor = createEditorPart(dom.window.document.body, { registry, fileDialogService: dialogs });
	try {
		await editor.openEditor(paper, { pinned: true });
		await editor.openEditor(other, { pinned: true });
		pdf.markDirty();
		text.markDirty();
		assert.equal(await editor.closeAllEditors(), false);
		assert.deepEqual(editor.activeGroup.inputs, [paper, other]);
		assert.equal(pdf.isDirty, true);
		assert.equal(discarded, 0);
		assert.equal(await editor.closeEditor(paper), false);
		assert.equal(discarded, 0);
		assert.equal(await editor.closeEditor(paper), true);
		assert.equal(discarded, 1);
		assert.equal(pdf.revertCount, 0);
		assert.deepEqual(editor.activeGroup.inputs, [other]);
		assert.deepEqual(dialogs.prompts, [['paper.pdf'], ['other.ts'], ['paper.pdf'], ['paper.pdf']]);
	} finally {
		editor.dispose();
		dom.window.close();
	}
});

test('multi-resource editors track late working copies, save inactive files and confirm only their last views', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using registry = new EditorPaneRegistry();
	using first = new TestWorkingCopy(URI.file('C:/project/first.ts'));
	using second = new TestWorkingCopy(URI.file('C:/project/second.ts'));
	class MultiCopyPane extends TestEditorPane {
		private readonly copiesChanged = this._register(new Emitter<void>());
		readonly onDidChangeWorkingCopies = this.copiesChanged.event;
		private readonly copies = [first];
		getWorkingCopies(): readonly IWorkingCopy[] {
			return this.copies;
		}
		addSecond(): void {
			this.copies.push(second);
			this.copiesChanged.fire();
		}
		override async save(): Promise<void> {
			for (const copy of this.copies) if (copy.isDirty) await copy.save();
		}
	}
	const multi = new MultiCopyPane('test.multi', first);
	using multiRegistration = registry.registerEditorPane(descriptor('test.multi', '.review', () => multi));
	using fileRegistration = registry.registerEditorPane(
		descriptor('test.file', '.ts', () => new TestEditorPane('test.file', second)),
	);
	const dialogs = new TestFileDialogService(ConfirmResult.CANCEL, ConfirmResult.DONT_SAVE, ConfirmResult.SAVE);
	using editor = createEditorPart(dom.window.document.body, { registry, fileDialogService: dialogs });
	const review = input('C:/project/files.review');
	const file = input('C:/project/second.ts');
	try {
		await editor.openEditor(review, { pinned: false });
		multi.addSecond();
		second.markDirty();
		assert.deepEqual(
			editor.activeGroup.editors.map(entry => ({ dirty: entry.isDirty, preview: entry.isPreview })),
			[{ dirty: true, preview: false }],
		);
		first.markDirty();
		await editor.openEditor(file, { pinned: true });
		assert.equal(await editor.activeGroup.saveEditor(review), review);
		assert.deepEqual(
			[first.isDirty, second.isDirty, first.saveCount, second.saveCount, editor.activeInput],
			[false, false, 1, 1, file],
		);
		first.markDirty();
		second.markDirty();
		assert.equal(await editor.closeEditor(review), false);
		assert.equal(await editor.closeEditor(review), true);
		assert.deepEqual([first.isDirty, second.isDirty, first.revertCount, second.revertCount], [false, true, 1, 0]);
		assert.equal(await editor.closeEditor(file), true);
		assert.deepEqual(dialogs.prompts, [['first.ts'], ['first.ts'], ['second.ts']]);
		assert.equal(second.saveCount, 2);
	} finally {
		editor.dispose();
		dom.window.close();
	}
});

test('EditorPart saves before closing and pins a dirty preview', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const copies = new Map<string, TestWorkingCopy>();
	let openedCount = 0;
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => {
			const workingCopy = new TestWorkingCopy(
				URI.file(openedCount++ === 0 ? 'C:\\project\\current.ts' : 'C:\\project\\next.ts'),
			);
			copies.set('current', workingCopy);
			return new TestEditorPane('stanza.editor.code', workingCopy);
		}),
	);
	const fileDialogs = new TestFileDialogService(ConfirmResult.SAVE);
	const editor = createEditorPart(dom.window.document.body, { registry, fileDialogService: fileDialogs });
	const current = input('C:\\project\\current.ts');
	const next = input('C:\\project\\next.ts');
	await editor.openEditor(current, { pinned: false });
	const currentWorkingCopy = copies.get('current')!;
	currentWorkingCopy.markDirty();
	await editor.openEditor(next, { pinned: false });

	assert.deepEqual(editor.activeGroup.inputs, [current, next]);
	assert.equal(editor.activeGroup.isPreview(current), false);
	editor.activateEditor(current);
	assert.equal(await editor.closeEditor(current), true);
	assert.equal(currentWorkingCopy.saveCount, 1);
	assert.equal(currentWorkingCopy.isDirty, false);

	editor.dispose();
	dom.window.close();
});

test('closing one custom view keeps the dirty document, while closing all views still requires a decision', async () => {
	const { CustomEditorInput } = await import('../../../../../contrib/customEditor/browser/customEditorInput.js');
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		const source = input('C:/project/draft.md');
		const preview = new CustomEditorInput(source, 'test.editor.preview');
		using copy = new TestWorkingCopy(source.resource);
		copy.markDirty();
		using sourceRegistration = registry.registerEditorPane(
			descriptor('stanza.editor.code', '.md', () => new TestEditorPane('stanza.editor.code', copy)),
		);
		using previewRegistration = registry.registerEditorPane({
			id: preview.editorId,
			name: 'Markdown Preview',
			canOpen: () => EditorPaneMatch.Optional,
			create: () => new TestEditorPane(preview.editorId, copy),
		});
		const dialogs = new TestFileDialogService(ConfirmResult.CANCEL, ConfirmResult.DONT_SAVE);
		using editor = createEditorPart(dom.window.document.body, { registry, fileDialogService: dialogs });
		await editor.openEditor(source);
		await editor.openEditor(preview);
		assert.deepEqual(editor.activeGroup.inputs, [source, preview]);
		assert.equal(await editor.closeEditor(preview), true);
		assert.deepEqual({ prompts: dialogs.prompts, dirty: copy.isDirty }, { prompts: [], dirty: true });
		await editor.openEditor(preview);
		assert.equal(await editor.closeAllEditors(), false);
		assert.deepEqual(editor.activeGroup.inputs, [source, preview]);
		assert.equal(await editor.closeAllEditors(), true);
		assert.deepEqual(
			{ prompts: dialogs.prompts, dirty: copy.isDirty, reverts: copy.revertCount },
			{ prompts: [['draft.md'], ['draft.md']], dirty: false, reverts: 1 },
		);
	} finally {
		dom.window.close();
	}
});

test('EditorPart keeps unguarded clean group replacement synchronous for layout consumers', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.layout', '.txt', () => new TestEditorPane('test.layout')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry, editorLimit: 1 });
		await editor.openEditor(input('C:/layout/first.txt'));
		const oldPane = (await editor.openEditor(input('C:/layout/second.txt'), {}, 'sideGroup')) as TestEditorPane;
		const oldGroup = editor.activeGroup;
		const closing = editor.removeGroup(oldGroup);
		const replacement = input('C:/layout/third.txt');
		const newPane = (await editor.openEditor(replacement, {}, 'sideGroup')) as TestEditorPane;
		assert.equal(await closing, true);
		assert.equal(oldPane.disposed, true);
		assert.equal(newPane.disposed, false);
		assert.equal(editor.activeInput, replacement);
		assert.equal(editor.groups.includes(oldGroup), false);
	} finally {
		dom.window.close();
	}
});

test('EditorPart layout observers can query every published group during removal', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using editor = createEditorPart(dom.window.document.body, {});
		editor.layout(new Dimension(900, 600));
		const remaining = editor.activeGroup;
		const removed = editor.addGroup(remaining.id, GroupDirection.RIGHT);
		const failures: unknown[] = [];
		const observed: number[][] = [];
		using listener = editor.onDidLayout(() => {
			try {
				observed.push(editor.groups.map(group => group.id));
				for (const group of editor.groups) editor.isGroupVisible(group.id);
				editor.setEditorContentVisible(true);
			} catch (error) { failures.push(error); }
		});
		assert.equal(await editor.removeGroup(removed), true);
		assert.equal(editor.isGroupVisible(removed.id), false);
		assert.deepEqual(failures, []);
		assert.ok(observed.length > 0);
		assert.ok(observed.every(ids => ids.length === 1 && ids[0] === remaining.id));
	} finally { dom.window.close(); }
});

test('EditorPart confirms an inactive dirty editor before unguarded group removal', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		const dirty = input('C:/layout/draft.txt');
		using copy = new TestWorkingCopy(dirty.resource);
		using dirtyRegistration = registry.registerEditorPane(
			descriptor('test.draft', '.txt', () => new TestEditorPane('test.draft', copy)),
		);
		using cleanRegistration = registry.registerEditorPane(
			descriptor('test.clean', '.md', () => new TestEditorPane('test.clean')),
		);
		const dialogs = new TestFileDialogService(ConfirmResult.CANCEL, ConfirmResult.DONT_SAVE);
		using editor = createEditorPart(dom.window.document.body, { registry, fileDialogService: dialogs });
		await editor.openEditor(dirty, {}, 'sideGroup');
		copy.markDirty();
		const clean = input('C:/layout/clean.md');
		await editor.openEditor(clean);
		const group = editor.activeGroup;
		assert.equal(await editor.removeGroup(group), false);
		assert.equal(editor.groups.includes(group), true);
		assert.deepEqual(group.inputs, [dirty, clean]);
		assert.equal(copy.isDirty, true);
		assert.equal(await editor.removeGroup(group), true);
		assert.equal(copy.revertCount, 1);
		assert.equal(editor.groups.includes(group), false);
	} finally {
		dom.window.close();
	}
});

for (const target of ['tab', 'modal', 'all', 'group'] as const) {
	test(`save recovery close gate waits before closing a clean ${target}`, async () => {
		using fixture = await createSaveCloseFixture(target);
		fixture.copy.restoreBackup('A');
		const saving = fixture.copy.save(new AbortController().signal);
		await fixture.completing.p;
		assert.deepEqual(
			[fixture.files.text, fixture.copy.isDirty, fixture.models.hasPendingSaveRecovery()],
			['A', false, true],
		);
		let closed = false;
		const closing = fixture.close().then(result => {
			closed = true;
			return result;
		});
		await fixture.waiting.p;
		assert.equal(closed, false);
		assert.equal(fixture.pane.disposed, false);
		await fixture.release.complete(undefined);
		await saving;
		assert.equal(await closing, true);
		assert.equal(fixture.pane.disposed, true);
		assert.equal(fixture.models.hasPendingSaveRecovery(), false);
		assert.deepEqual(fixture.dialogs.prompts, []);
	});

	test(`save recovery close gate retains a clean ${target} after checkpoint failure until retry`, async () => {
		using fixture = await createSaveCloseFixture(target, [], true);
		fixture.copy.restoreBackup('A');
		const saving = fixture.copy.save(new AbortController().signal);
		const settled = saving.then(
			() => undefined,
			error => error,
		);
		await fixture.preparing.p;
		fixture.copy.restoreBackup('B');
		await fixture.prepareRelease.complete(undefined);
		await fixture.completing.p;
		fixture.copy.restoreBackup('A');
		fixture.control.error = new Error('post-write checkpoint failed');
		await fixture.release.complete(undefined);
		const error = await settled;
		assert.ok(error instanceof TextModelSaveCompletionError && error.fileSaved);
		assert.deepEqual([fixture.files.text, fixture.copy.backup(), fixture.copy.isDirty], ['A', 'A', false]);
		assert.equal(await fixture.close(), false);
		assert.deepEqual(fixture.errors, [error]);
		assert.equal(fixture.pane.disposed, false);
		fixture.control.error = undefined;
		await fixture.copy.save(new AbortController().signal);
		assert.equal(fixture.models.hasPendingSaveRecovery(), false);
		assert.equal(await fixture.close(), true);
		assert.equal(fixture.pane.disposed, true);
	});
}

for (const decision of [ConfirmResult.CANCEL, ConfirmResult.DONT_SAVE, ConfirmResult.SAVE]) {
	test(`save recovery close gate rereads edits from another pane before close-all decision ${decision}`, async () => {
		using fixture = await createSaveCloseFixture('all', [decision]);
		await fixture.editor.openEditor(fixture.input, {}, 'sideGroup');
		const otherPane = fixture.editor.activePane as TestEditorPane;
		fixture.copy.restoreBackup('A');
		const controller = new AbortController();
		const saving = fixture.copy.save(controller.signal);
		await fixture.completing.p;
		const closing = fixture.close();
		await fixture.waiting.p;
		otherPane.workingCopy!.restoreBackup('B');
		assert.equal(fixture.copy.isDirty, true);
		await fixture.release.complete(undefined);
		await saving;
		assert.equal(await closing, decision !== ConfirmResult.CANCEL);
		assert.equal(controller.signal.aborted, false);
		assert.deepEqual(fixture.dialogs.prompts, [['file.txt']]);
		if (decision === ConfirmResult.CANCEL) {
			assert.equal(fixture.pane.disposed, false);
			assert.equal(otherPane.disposed, false);
			assert.deepEqual([fixture.files.text, fixture.copy.backup(), fixture.copy.isDirty], ['A', 'B', true]);
			await fixture.copy.save(new AbortController().signal);
			assert.equal(await fixture.close(), true);
			assert.equal(fixture.files.text, 'B');
		} else {
			assert.equal(fixture.pane.disposed, true);
			assert.equal(otherPane.disposed, true);
			assert.equal(fixture.files.text, decision === ConfirmResult.SAVE ? 'B' : 'A');
		}
	});
}

/** Uses the production shared model and editor close path; gates only persistence acknowledgements. */
async function createSaveCloseFixture(
	target: 'tab' | 'modal' | 'all' | 'group',
	decisions: ConfirmResult[] = [],
	holdPreparation = false,
) {
	const owner = new DisposableStore();
	try {
		const dom = new JSDOM('<!doctype html><body></body>');
		owner.add(toDisposable(() => dom.window.close()));
		dom.window.HTMLElement.prototype.scrollTo = () => undefined;
		const files = new CloseGateFiles();
		const models = owner.add(uriIdentityServices.createInstance(BrowserTextModelService, files, {}));
		const preparing = new DeferredPromise<void>();
		const prepareRelease = new DeferredPromise<void>();
		const completing = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const waiting = new DeferredPromise<void>();
		const control: { error?: Error; } = {};
		owner.add(
			models.addSaveCompletionParticipant({
				prepare: async (model, _signal, recovery) => {
					if (holdPreparation) {
						await preparing.complete(undefined);
						await prepareRelease.p;
					}
					recovery.acknowledge(model.version);
					return async () => {
						await completing.complete(undefined);
						await release.p;
						if (control.error) throw control.error;
						recovery.acknowledge(model.version);
					};
				},
			}),
		);
		const resource = URI.file('/close-gate/file.txt');
		const copy = owner.add(
			new CloseGateWorkingCopy(await models.acquire({ resource }, new AbortController().signal)),
		);
		const registry = new EditorPaneRegistry();
		owner.add(
			registry.registerEditorPane(
				descriptor('test.close-gate', '.txt', () => new TestEditorPane('test.close-gate', copy)),
			),
		);
		const errors: unknown[] = [];
		const dialogs = new TestFileDialogService(...decisions);
		const editor = owner.add(
			createEditorPart(dom.window.document.body, {
				registry,
				fileDialogService: dialogs,
				beforeCloseEditor: async uri => {
					await waiting.complete(undefined);
					try {
						await models.waitForSaveRecovery(uri);
						return true;
					} catch (error) {
						errors.push(error);
						return false;
					}
				},
			}),
		);
		const resourceInput = { resource };
		const pane = (await editor.openEditor(
			resourceInput,
			{},
			target === 'modal' ? 'modalGroup' : target === 'group' ? 'sideGroup' : 'activeGroup',
		)) as TestEditorPane;
		const group = editor.activeGroup;
		const close =
			target === 'all'
				? () => editor.closeAllEditors()
				: target === 'group'
					? () => editor.removeGroup(group)
					: () => editor.closeEditor(resourceInput);
		return Object.assign(owner, {
			files,
			models,
			copy,
			editor,
			pane,
			input: resourceInput,
			close,
			preparing,
			prepareRelease,
			completing,
			release,
			waiting,
			control,
			errors,
			dialogs,
		});
	} catch (error) {
		owner.dispose();
		throw error;
	}
}

class CloseGateWorkingCopy extends Disposable implements IWorkingCopy {
	readonly typeId: string = 'textFile';
	readonly backupKind = 'text' as const;
	constructor(private readonly reference: TextModelReference) {
		super();
		this._register(reference);
	}
	get resource() {
		return this.reference.resource;
	}
	get isDirty() {
		return this.reference.isDirty;
	}
	get hasExternalChange() {
		return this.reference.hasExternalChange;
	}
	get onDidChangeDirty() {
		return this.reference.onDidChangeDirty;
	}
	get onDidChangeExternalChange() {
		return this.reference.onDidChangeExternalChange;
	}
	get onDidChangeContent() {
		return Event.map(this.reference.model.onDidChangeContent, () => undefined);
	}
	backup(): string {
		return this.reference.model.getText();
	}
	restoreBackup(content: string): void {
		this.reference.model.reset(content);
	}
	save(signal: AbortSignal): Promise<void> {
		return this.reference.save(signal);
	}
	saveAs(resource: URI, signal: AbortSignal): Promise<void> {
		return this.reference.saveAs(resource, signal);
	}
	revert(signal: AbortSignal): Promise<void> {
		return this.reference.revert(signal);
	}
}

class CloseGateFiles implements ITextResourceStore {
	readonly onDidChange = Event.None;
	text = 'baseline';
	private revision = 1;
	async resolve(request: TextResourceResolveRequest) {
		return { resource: request.resource, text: this.text, revision: String(this.revision) };
	}
	async save(request: TextResourceSaveRequest) {
		if (request.expectedRevision !== String(this.revision)) throw new TextResourceConflictError(request.resource);
		this.text = request.text;
		return { revision: String(++this.revision) };
	}
}

test('EditorPart pins an already dirty working copy before opening another preview', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		let created = 0;
		using registration = registry.registerEditorPane(
			descriptor('stanza.editor.code', '.ts', () => {
				const workingCopy = new TestWorkingCopy(URI.file('C:\\project\\current.ts'));
				if (created++ === 0) workingCopy.markDirty();
				return new TestEditorPane('stanza.editor.code', workingCopy);
			}),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const dirty = input('C:\\project\\dirty.ts');
		const clean = input('C:\\project\\clean.ts');
		await editor.openEditor(dirty, { pinned: false });
		await editor.openEditor(clean, { pinned: false });
		assert.deepEqual(
			editor.activeGroup.editors.map(entry => ({
				input: entry.editor,
				preview: entry.isPreview,
				dirty: entry.isDirty,
			})),
			[
				{ input: dirty, preview: false, dirty: true },
				{ input: clean, preview: true, dirty: false },
			],
		);
	} finally {
		dom.window.close();
	}
});

test('preview replacement stops old pane status listeners before clearing its input', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const unexpectedErrors: unknown[] = [];
	const previousErrorHandler = errorHandler.getUnexpectedErrorHandler();
	errorHandler.setUnexpectedErrorHandler(error => unexpectedErrors.push(error));
	try {
		class StatusPane extends TestEditorPane {
			private readonly statusChanged = this._register(new Emitter<void>());
			readonly onDidChangeStatus = this.statusChanged.event;
			private languageId: string | undefined = 'typescript';
			hadStatusListenersWhenCleared: boolean | undefined;
			getStatus() {
				return { languageId: this.languageId };
			}
			updateLanguage(languageId: string): void {
				this.languageId = languageId;
				this.statusChanged.fire();
			}
			override clearInput(): void {
				this.hadStatusListenersWhenCleared = this.statusChanged.hasListeners();
				this.languageId = undefined;
				this.statusChanged.fire();
			}
		}
		const panes: StatusPane[] = [];
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('ash.test.status', '.ts', () => {
				const pane = new StatusPane('ash.test.status');
				panes.push(pane);
				return pane;
			}),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		using labelsChanged = new Emitter<void>();
		const first = { ...input('C:/project/first-preview.ts'), onDidChangeLabel: labelsChanged.event };
		const second = input('C:/project/second-preview.ts');
		await editor.openEditor(first, { pinned: false });
		await editor.openEditor(second, { pinned: false });
		assert.deepEqual(
			{ inputs: editor.activeGroup.inputs, active: editor.activeInput, errors: unexpectedErrors },
			{ inputs: [second], active: second, errors: [] },
		);
		const stateChanges: string[] = [];
		using listener = editor.onDidChangeEditors(event => {
			if (event.kind === 'groupChanged' && event.event.kind === 'editorStateChanged')
				stateChanges.push(event.event.editor.resource.toString());
		});
		labelsChanged.fire();
		panes[0]!.updateLanguage('python');
		panes[1]!.updateLanguage('javascript');
		assert.deepEqual(stateChanges, [second.resource.toString()]);
		await editor.closeEditor(second);
		panes[1]!.updateLanguage('rust');
		await editor.openEditor(first);
		labelsChanged.fire();
		panes[2]!.updateLanguage('json');
		assert.deepEqual(
			{
				changes: stateChanges,
				clearedListeners: panes.slice(0, 2).map(pane => pane.hadStatusListenersWhenCleared),
				active: editor.activeInput,
				errors: unexpectedErrors,
			},
			{
				changes: [second.resource.toString(), first.resource.toString(), first.resource.toString()],
				clearedListeners: [false, false],
				active: first,
				errors: [],
			},
		);
	} finally {
		errorHandler.setUnexpectedErrorHandler(previousErrorHandler);
		dom.window.close();
	}
});

test('changing editor implementation removes old pane listeners before input cleanup', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const unexpectedErrors: unknown[] = [];
	const previousErrorHandler = errorHandler.getUnexpectedErrorHandler();
	errorHandler.setUnexpectedErrorHandler(error => unexpectedErrors.push(error));
	try {
		class StatusPane extends TestEditorPane {
			private readonly statusChanged = this._register(new Emitter<void>());
			readonly onDidChangeStatus = this.statusChanged.event;
			private languageId: string | undefined = 'typescript';
			hadStatusListenersWhenCleared: boolean | undefined;
			getStatus() {
				return { languageId: this.languageId };
			}
			override clearInput(): void {
				this.hadStatusListenersWhenCleared = this.statusChanged.hasListeners();
				this.languageId = undefined;
				this.statusChanged.fire();
			}
		}
		const original = new StatusPane('ash.test.original');
		using registry = new EditorPaneRegistry();
		using firstRegistration = registry.registerEditorPane(descriptor(original.id, '.ts', () => original));
		using secondRegistration = registry.registerEditorPane(
			descriptor('ash.test.alternate', '.ts', () => new StatusPane('ash.test.alternate')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const resource = input('C:/project/implementation.ts');
		await editor.openEditor(resource, { preferredEditorId: original.id });
		await editor.openEditor(resource, { preferredEditorId: 'ash.test.alternate' });
		assert.deepEqual(
			{
				inputs: editor.activeGroup.inputs,
				pane: editor.activePane?.id,
				clearedListeners: original.hadStatusListenersWhenCleared,
				errors: unexpectedErrors,
			},
			{ inputs: [resource], pane: 'ash.test.alternate', clearedListeners: false, errors: [] },
		);
	} finally {
		errorHandler.setUnexpectedErrorHandler(previousErrorHandler);
		dom.window.close();
	}
});

test('editor contributions run once before the matching pane, independent of startup phase and other windows', async () => {
	using resources = new DisposableStore();
	const first = createModalWindowFixture(resources);
	const second = createModalWindowFixture(resources);
	using registry = new WorkbenchContributionRegistry();
	const calls: string[] = [];
	const id = 'test.lazy';
	for (const [name, fixture] of [['first', first], ['second', second]] as const) {
		resources.add(fixture.registry.registerEditorPane(descriptor(id, '.page', () => {
			calls.push('create:' + name);
			return new TestEditorPane(id);
		})));
	}
	registry.registerStatic('test.broken', { editorTypeId: id }, () => { throw new Error('Construction failed'); });
	registry.registerStatic('test.onPane', { editorTypeId: id }, accessor => {
		const name = accessor === first.services ? 'first' : 'second';
		calls.push('activate:' + name);
		return Object.assign(toDisposable(() => calls.push('dispose:' + name)), {
			onWorkspaceRestored: () => { calls.push('restored:' + name); },
		});
	});
	using firstHost = registry.createHost(first.services, (_, id) => calls.push('error:' + id));
	using secondHost = registry.createHost(second.services, error => { throw error; }, ['test.onPane']);
	await firstHost.advance(WorkbenchPhase.Eventually);
	await firstHost.workspaceRestored();
	await secondHost.advance(WorkbenchPhase.BlockStartup);
	assert.deepEqual(calls, []);
	await first.main.openEditor(input('/a.page'));
	await first.main.openEditor(input('/b.page'), {}, 'modalGroup');
	assert.deepEqual(calls, ['error:test.broken', 'activate:first', 'restored:first', 'create:first', 'create:first']);
	assert.equal(second.services.get(IEditorPaneService).didInstantiateEditorPane(id), false);
	await second.main.openEditor(input('/a.page'));
	await secondHost.workspaceRestored();
	assert.deepEqual(calls.slice(-3), ['activate:second', 'create:second', 'restored:second']);
	firstHost.dispose();
	secondHost.dispose();
	assert.deepEqual(calls.slice(-2), ['dispose:first', 'dispose:second']);
});

test('editor contributions catch up at host start and on late registration, and drop unused listeners', async () => {
	using resources = new DisposableStore();
	const { main, registry: editors, services } = createModalWindowFixture(resources);
	using registry = new WorkbenchContributionRegistry();
	using registration = editors.registerEditorPane(descriptor('test.file', '.ts', () => new TestEditorPane('test.file')));
	const calls: string[] = [];
	const record = (name: string) => () => {
		calls.push(name);
		return Disposable.None;
	};
	const trigger = { editorTypeId: 'test.file' };
	assert.throws(() => registry.registerStatic('test.invalid', { editorTypeId: ' ' }, record('invalid')), /editor type ID/);
	registry.registerStatic('test.first', trigger, record('first'));
	using host = registry.createHost(services);
	using selected = registry.createHost(services, undefined, ['test.first']);
	await main.openEditor(input('/project/file.ts'));
	assert.deepEqual(calls, []);
	await host.advance(WorkbenchPhase.BlockStartup);
	await selected.advance(WorkbenchPhase.BlockStartup);
	assert.deepEqual(calls, ['first', 'first']);
	using late = registry.register('test.late', trigger, record('late'));
	assert.deepEqual(calls, ['first', 'first', 'late']);
	const next = { editorTypeId: 'test.preview' };
	const removed = registry.register('test.removed', next, record('removed'));
	removed.dispose();
	registry.registerStatic('test.preview', next, record('preview'));
	using preview = editors.registerEditorPane(descriptor(next.editorTypeId, '.preview', () => new TestEditorPane(next.editorTypeId)));
	await main.openEditor(input('/project/file.preview'));
	assert.deepEqual(calls, ['first', 'first', 'late', 'preview']);
	registry.registerStatic('test.pending', { editorTypeId: 'test.pending' }, record('pending'));
	host.dispose();
	using pending = editors.registerEditorPane(descriptor('test.pending', '.other', () => new TestEditorPane('test.pending')));
	await main.openEditor(input('/project/test.other'));
	assert.deepEqual(calls, ['first', 'first', 'late', 'preview']);
});

test('a window reports pane construction before each factory and tracks only successful types', async () => {
	using resources = new DisposableStore();
	const { main, registry, services } = createModalWindowFixture(resources);
	const panes = services.get(IEditorPaneService);
	const calls: string[] = [];
	using listener = panes.onWillInstantiateEditorPane(({ typeId }) => calls.push('will:' + typeId + ':' + panes.didInstantiateEditorPane(typeId)));
	using files = registry.registerEditorPane(descriptor('test.file', '.ts', () => {
		calls.push('create:file');
		return new TestEditorPane('test.file');
	}));
	const gate = new DeferredPromise<TestEditorPane>();
	const started = new DeferredPromise<void>();
	using preview = registry.registerEditorPane({
		...descriptor('test.modal', '.preview', () => new TestEditorPane('test.modal')),
		create: () => {
			calls.push('create:modal');
			void started.complete();
			return gate.p;
		},
	});
	const file = input('/project/main.ts');
	main.getEditorPaneChoices(file);
	assert.equal(calls.length, 0);
	await main.openEditor(file, { pinned: true });
	await main.openEditor(file);
	assert.equal(panes.didInstantiateEditorPane('test.file'), true);
	await main.openEditor(input('/project/other.ts'));
	assert.deepEqual(calls, ['will:test.file:false', 'create:file', 'will:test.file:true', 'create:file']);

	const opening = main.openEditor(input('/project/one.preview'), {}, 'modalGroup');
	await started.p;
	assert.deepEqual(calls.slice(-2), ['will:test.modal:false', 'create:modal']);
	assert.equal(panes.didInstantiateEditorPane('test.modal'), false);
	await gate.complete(new TestEditorPane('test.modal'));
	await opening;
	assert.equal(panes.didInstantiateEditorPane('test.modal'), true);
	await main.closeModalEditors();
	assert.equal(panes.didInstantiateEditorPane('test.modal'), true);

	using failed = registry.registerEditorPane({
		...descriptor('test.failed', '.broken', () => new TestEditorPane('test.failed')),
		create: async () => { throw new Error('Factory failed'); },
	});
	const fallback = await main.openEditor(input('/project/bad.broken'));
	assert.equal(fallback.id, 'workbench.editor.openError');
	assert.equal(panes.didInstantiateEditorPane('test.failed'), false);
	assert.equal(panes.didInstantiateEditorPane(fallback.id), true);
	assert.deepEqual(calls.slice(-2), ['will:test.failed:false', 'will:workbench.editor.openError:false']);
	const wrong = new TestEditorPane('test.other');
	assert.throws(() => panes.instantiateEditorPane({ id: 'test.wrong', create: () => wrong }, {}), /Editor pane factory/);
	assert.equal(wrong.disposed, true);
	assert.equal(panes.didInstantiateEditorPane('test.wrong'), false);
});

test('Open With addresses visual columns, creates missing groups and falls back to the side', async () => {
	const { API_OPEN_WITH_EDITOR_COMMAND_ID } = await import('../../editorCommands.js');
	const dom = new JSDOM('<!doctype html><body></body>');
	using configuration = new InMemoryConfigurationService();
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	using commands = new CommandService(services);
	const registry = new EditorPaneRegistry();
	const id = 'test.columns';
	registry.registerEditorPane(descriptor(id, '.ts', () => new TestEditorPane(id)));
	using editor = createEditorPart(dom.window.document.body, { registry, configurationService: configuration }, services);
	services.registerInstance(IEditorPart, editor);
	const source = editor.activeGroup;
	const left = editor.addGroup(source, GroupDirection.LEFT);
	assert.equal(editorGroupToColumn(editor, source.id), 1);
	const open = (column: number) => commands.executeCommand(API_OPEN_WITH_EDITOR_COMMAND_ID, URI.file('/project/c' + column + '.ts').toJSON(), id, [column], source.id);
	await open(1);
	assert.equal(left.activeInput?.resource.path, '/project/c1.ts');
	await open(-1);
	assert.equal(source.activeInput?.resource.path, '/project/c-1.ts');
	await open(4);
	assert.equal(editor.count, 4);
	assert.equal(editorGroupToColumn(editor, editor.activeGroup), 3);
	assert.equal(editor.activeInput?.resource.path, '/project/c4.ts');
	await open(10);
	assert.ok(editor.count <= 5);
	assert.notEqual(editor.activeGroup, source);
	assert.equal(editor.activeInput?.resource.path, '/project/c10.ts');
	dom.window.close();
});

test('EditorPart opens beside the active group without stealing caller focus', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const panes: TestEditorPane[] = [];
	registry.registerEditorPane(descriptor('stanza.editor.code', '.ts', () => trackPane(panes, 'stanza.editor.code')));
	const editor = createEditorPart(dom.window.document.body, { registry });
	dom.window.document.body.append(editor.domNode);
	const sourceInput = input('C:\\project\\source.ts');
	const previewInput = input('C:\\project\\preview.ts');
	const pinnedInput = input('C:\\project\\pinned.ts');
	await editor.openEditor(sourceInput);
	const sourceGroup = editor.activeGroup;
	using service = new EditorService(editor);
	let groupChanges = 0;
	let activeEditorChanges = 0;
	let visibleEditorChanges = 0;
	using groupListener = editor.onDidChangeGroups(() => (groupChanges += 1));
	using activeEditorListener = service.onDidActiveEditorChange(() => (activeEditorChanges += 1));
	using visibleEditorListener = service.onDidVisibleEditorsChange(() => (visibleEditorChanges += 1));

	const opened = await service.openEditor(previewInput, { pinned: false, preserveFocus: true }, 'sideGroup');
	const previewPane = editor.groups[1]?.activePane as TestEditorPane;
	assert.equal(opened, previewPane);
	assert.equal(editor.groups.length, 2);
	assert.equal(editor.count, 2);
	assert.deepEqual(
		service.visibleEditorPanes,
		editor.groups.map(group => group.activePane),
	);
	assert.equal(editor.activeGroup, sourceGroup);
	assert.deepEqual(editor.groups[1]?.inputs, [previewInput]);
	assert.equal(previewPane.focusCount, 0);

	await service.openEditor(pinnedInput, { pinned: true, preserveFocus: false }, 'sideGroup');
	const pinnedPane = editor.groups[1]?.activePane as TestEditorPane;
	assert.equal(editor.groups.length, 2);
	assert.equal(editor.activeGroup, editor.groups[1]);
	assert.equal(editor.getGroup(editor.activeGroup.id), editor.groups[1]);
	assert.deepEqual(editor.groups[1]?.inputs, [previewInput, pinnedInput]);
	assert.equal(pinnedPane.focusCount, 1);
	assert.ok(groupChanges > 0);
	assert.ok(activeEditorChanges > 0);
	assert.ok(visibleEditorChanges > 0);

	editor.dispose();
	dom.window.close();
});

test('EditorPart omits a standalone tool header and restores tab navigation for additional editors', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		registry.registerEditorPane(
			descriptor('test.tool', '.tool', () =>
				Object.assign(new TestEditorPane('test.tool'), { editorTitlePresentation: 'hidden' as const }),
			),
		);
		registry.registerEditorPane(descriptor('test.text', '.ts', () => new TestEditorPane('test.text')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		editor.layout({ width: 800, height: 600 });
		const tool = input('/project/theme.tool');
		const text = input('/project/main.ts');
		await editor.openEditor(tool, { pinned: true });
		const header = editor.activeGroup.domNode.querySelector<HTMLElement>('.ash-editor-title-control')!;
		assert.equal(header.hidden, true);
		assert.equal(editor.getTabsHeight(), 0);
		await editor.openEditor(text, { pinned: true });
		editor.activeGroup.activateEditor(tool);
		assert.equal(header.hidden, false);
		assert.ok(editor.getTabsHeight() > 0);
		await editor.activeGroup.closeEditor(text);
		assert.equal(header.hidden, true);
		assert.equal(editor.getTabsHeight(), 0);
	} finally {
		dom.window.close();
	}
});

test('EditorPart keeps an explicitly hidden title hidden when an input label changes', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.hiddenTitle', '.ts', () => new TestEditorPane('test.hiddenTitle')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		using labelsChanged = new Emitter<void>();
		const page = { ...input('/project/page.ts'), onDidChangeLabel: labelsChanged.event };
		await editor.openEditor(page, { pinned: true });
		const group = editor.activeGroup;
		const title = group.domNode.querySelector<HTMLElement>('.ash-editor-title-control')!;
		group.setTitleVisible(false);
		labelsChanged.fire();
		assert.equal(title.hidden, true);
		assert.equal(editor.getTabsHeight(), 0);
		group.setTitleVisible(true);
		assert.equal(title.hidden, false);
	} finally {
		dom.window.close();
	}
});

test('EditorPart closes empty groups after the last tab and transfers focus to the recent group', async () => {
	const dom = new JSDOM('<!doctype html><body><button>Explorer</button></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.emptyGroups', '.ts', () => new TestEditorPane('test.emptyGroups')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		dom.window.document.body.append(editor.domNode);
		const first = input('/project/first.ts');
		const second = input('/project/second.ts');
		const third = input('/project/third.ts');
		const firstPane = (await editor.openEditor(first)) as TestEditorPane;
		const firstGroup = editor.activeGroup;
		assert.equal(firstGroup.domNode.querySelector<HTMLElement>('.ash-editor-title-control')!.hidden, false);
		await editor.openEditor(second, {}, 'sideGroup');
		const secondGroup = editor.activeGroup;
		await editor.openEditor(third, {}, 'sideGroup');
		const closingGroup = editor.activeGroup;
		const closingPane = editor.activePane as TestEditorPane;
		editor.activateGroup(firstGroup.id);
		editor.activateGroup(closingGroup.id);
		const focusCount = firstPane.focusCount;
		const events: string[] = [];
		using listener = editor.onDidChangeEditors(event =>
			events.push(event.kind === 'groupChanged' ? event.event.kind : event.kind),
		);
		assert.equal(await closingGroup.closeEditor(third), true);
		assert.deepEqual(editor.groups, [firstGroup, secondGroup]);
		assert.equal(editor.activeGroup, firstGroup);
		assert.equal(firstPane.focusCount, focusCount + 1);
		assert.equal(closingPane.disposed, true);
		assert.ok(events.indexOf('activeEditorChanged') < events.indexOf('groupRemoved'));
		assert.equal(closingGroup.domNode.isConnected, false);
		assert.equal(editor.domNode.querySelectorAll('.ash-editor-group').length, 2);
		const explorer = dom.window.document.querySelector('button')!;
		explorer.focus();
		await secondGroup.closeEditor(second);
		assert.equal(dom.window.document.activeElement, explorer);
		await firstGroup.closeEditor(first);
		assert.deepEqual(editor.groups, [firstGroup]);
		assert.equal(editor.activePane, undefined);
		assert.equal(firstGroup.domNode.querySelector<HTMLElement>('.ash-editor-title-control')!.hidden, true);
		assert.equal(firstPane.disposed, true);
	} finally {
		dom.window.close();
	}
});

test('EditorPart closes empty groups when closing all editors, including previously empty groups', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.emptyGroups', '.ts', () => new TestEditorPane('test.emptyGroups')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		await editor.openEditor(input('/project/first.ts'));
		editor.addGroup(editor.activeGroup.id, GroupDirection.RIGHT);
		await editor.openEditor(input('/project/second.ts'), {}, 'sideGroup');
		editor.addGroup(editor.activeGroup.id, GroupDirection.DOWN);
		assert.equal(editor.groups.length, 3);
		await editor.closeAllEditors();
		assert.equal(editor.groups.length, 1);
		assert.equal(editor.activeGroup.inputs.length, 0);
		assert.equal(editor.createState('closed').groups.length, 1);
		editor.addGroup(editor.activeGroup.id, GroupDirection.RIGHT);
		await editor.closeAllEditors();
		assert.equal(editor.groups.length, 1);
	} finally {
		dom.window.close();
	}
});

test('EditorPart closes empty groups according to the current setting and preserves layout resets and Sessions grids', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.emptyGroups', '.ts', () => new TestEditorPane('test.emptyGroups')),
		);
		using configuration = new InMemoryConfigurationService();
		await configuration.updateValue(EditorCloseEmptyGroupsConfiguration, false);
		using editor = createEditorPart(dom.window.document.body, { registry, configurationService: configuration });
		const first = input('/project/first.ts');
		await editor.openEditor(first);
		await editor.openEditor(input('/project/second.ts'), {}, 'sideGroup');
		await editor.closeAllEditors();
		assert.equal(editor.groups.length, 2);
		await configuration.updateValue(EditorCloseEmptyGroupsConfiguration, true);
		assert.equal(editor.groups.length, 2);
		await editor.openEditor(first);
		await editor.closeAllEditors({ reason: 'reset' });
		assert.equal(editor.groups.length, 2);
		await editor.closeAllEditors();
		assert.equal(editor.groups.length, 1);
		await editor.openEditor(first);
		const source = editor.activeGroup;
		const target = editor.addGroup(source.id, GroupDirection.RIGHT);
		await source.moveEditorTo(first, target, 0);
		assert.deepEqual(editor.groups, [target]);
		assert.deepEqual(target.inputs, [first]);
		using sessions = createEditorPart(dom.window.document.body, { registry, editorLimit: 1 });
		await sessions.openEditor(first);
		sessions.addGroup(sessions.activeGroup.id, GroupDirection.RIGHT);
		await sessions.closeAllEditors();
		assert.equal(sessions.groups.length, 2);
	} finally {
		dom.window.close();
	}
});

test('EditorPart close empty groups setting validates booleans and localizes its metadata', () => {
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	const setting = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(
		EditorCloseEmptyGroupsConfiguration,
	)!;
	assert.equal(setting.defaultValue, true);
	assert.equal(setting.parse(false), false);
	assert.throws(() => setting.parse('false'), { message: '关闭空编辑器组必须为 true 或 false。' });
	assert.equal(setting.setting?.title, '工作台 › 编辑器：关闭空编辑器组');
	assert.equal(
		setting.setting?.description,
		'关闭组内最后一个标签页时关闭该编辑器组，并在保存会话时省略空分组。保留最后一个编辑器组。',
	);
});

for (const phase of ['factory', 'input'] as const) {
	test(`EditorPart keeps an empty group while its new editor awaits ${phase}`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		const gate = new DeferredPromise<void>();
		const entered = new DeferredPromise<void>();
		try {
			using registry = new EditorPaneRegistry();
			let count = 0;
			let pendingPane: TestEditorPane | undefined;
			using registration = registry.registerEditorPane(
				descriptor('test.pendingGroup', '.ts', () => {
					const pane = new TestEditorPane('test.pendingGroup');
					if (++count !== 3) return pane;
					pendingPane = pane;
					void entered.complete();
					if (phase === 'factory') return gate.p.then(() => pane);
					pane.inputPromise = gate.p;
					return pane;
				}),
			);
			using editor = createEditorPart(dom.window.document.body, { registry });
			await editor.openEditor(input('/project/main.ts'));
			const old = input('/project/old.ts');
			await editor.openEditor(old, {}, 'sideGroup');
			const group = editor.activeGroup;
			const next = input('/project/new.ts');
			const opening = group.openEditor(next);
			await entered.p;
			await group.closeEditor(old);
			assert.equal(editor.groups.includes(group), true);
			assert.equal(pendingPane!.disposed, false);
			void gate.complete();
			assert.equal(await opening, pendingPane);
			assert.deepEqual(group.inputs, [next]);
			await group.closeEditor(next);
			assert.equal(editor.groups.includes(group), false);
		} finally {
			void gate.complete();
			dom.window.close();
		}
	});
}

for (const target of ['activeGroup', 'sideGroup'] as const) {
	test(`EditorPart retains the ${target} during pending URI identity resolution`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		const entered = new DeferredPromise<void>();
		const gate = new DeferredPromise<FsReadPathCaseSensitivityResult>();
		try {
			using workspace = new TestWorkspaceService({ id: 'project', uri: URI.file('/project') });
			const host = createDisconnectedRendererApi();
			using provider = new AgentHostFileSystemProvider({
				directories: () =>
					workspace
						.getWorkspace()
						.folders.map(folder => ({
							uri: folder.uri,
							target: { type: 'environment', dirId: folder.id },
						})),
				resourceApi: host.resource,
				api: {
					...host.fs,
					readPathCaseSensitivity: async params => {
						if (params.path === 'new.ts') {
							void entered.complete();
							return gate.p;
						}
						return { scopes: [{ path: '.', sensitivity: 'unknown' }] };
					},
				},
			});
			using files = new FileService();
			using providerRegistration = files.registerProvider('file', provider);
			using parent = new TestUriIdentityServices(files);
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(
				descriptor('test.pendingIdentity', '.ts', () => new TestEditorPane('test.pendingIdentity')),
			);
			using editor = createEditorPart(dom.window.document.body, { registry }, parent);
			await editor.openEditor(input('/project/main.ts'));
			const source = editor.activeGroup;
			const old = input('/project/old.ts');
			await editor.openEditor(old, {}, 'sideGroup');
			const group = editor.activeGroup;
			if (target === 'sideGroup') editor.activateGroup(source.id);
			const next = input('/project/new.ts');
			const opening = editor.openEditor(next, {}, target);
			await entered.p;
			await group.closeEditor(old);
			assert.equal(editor.groups.includes(group), true);
			void gate.complete({ scopes: [{ path: '.', sensitivity: 'unknown' }] });
			await opening;
			assert.deepEqual(group.inputs, [next]);
		} finally {
			void gate.complete({ scopes: [{ path: '.', sensitivity: 'unknown' }] });
			dom.window.close();
		}
	});
}

test('EditorPart rechecks an empty group after an opening is cancelled', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const gate = new DeferredPromise<void>();
	const entered = new DeferredPromise<void>();
	try {
		using registry = new EditorPaneRegistry();
		let count = 0;
		using registration = registry.registerEditorPane(
			descriptor('test.cancelledGroup', '.ts', async () => {
				if (++count === 3) {
					void entered.complete();
					await gate.p;
					throw new CancellationError();
				}
				return new TestEditorPane('test.cancelledGroup');
			}),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		await editor.openEditor(input('/project/main.ts'));
		const old = input('/project/old.ts');
		await editor.openEditor(old, {}, 'sideGroup');
		const group = editor.activeGroup;
		const opening = group.openEditor(input('/project/new.ts'));
		const rejected = assert.rejects(opening, CancellationError);
		await entered.p;
		await group.closeEditor(old);
		assert.equal(editor.groups.includes(group), true);
		void gate.complete();
		await rejected;
		assert.equal(editor.groups.includes(group), false);
		assert.equal(editor.groups.length, 1);
	} finally {
		void gate.complete();
		dom.window.close();
	}
});

for (const operation of ['split', 'move'] as const) {
	test(`EditorPart preserves pane choice and view state when editors ${operation}`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using registry = new EditorPaneRegistry();
			using defaultRegistration = registry.registerEditorPane(
				descriptor('test.defaultView', '.ts', () => new TestEditorPane('test.defaultView')),
			);
			using registration = registry.registerEditorPane(
				descriptor('test.customView', '.ts', () => new TestViewStateEditorPane('test.customView')),
			);
			using editor = createEditorPart(dom.window.document.body, { registry });
			const resource = input('/project/main.ts');
			const pane = (await editor.openEditor(resource, {
				preferredEditorId: 'test.customView',
				pinned: true,
			})) as TestViewStateEditorPane;
			pane.viewState = { cursor: 42, scrollTop: 700 };
			const source = editor.activeGroup;
			source.stickEditor(resource);
			const instanceId = source.editors[0]!.instanceId;
			if (operation === 'split') await editor.splitActiveGroupHorizontal();
			else {
				const target = editor.addGroup(source.id, GroupDirection.RIGHT);
				await source.moveEditorTo(resource, target, 0);
				editor.activateGroup(target.id);
			}
			assert.equal(editor.activePane!.id, 'test.customView');
			assert.deepEqual((editor.activePane as TestViewStateEditorPane).restoredViewState, pane.viewState);
			assert.equal(editor.activeGroup.isSticky(resource), operation === 'move');
			assert.equal(editor.activeGroup.isPreview(resource), false);
			assert.equal(editor.activeGroup.editors[0]!.instanceId === instanceId, operation === 'move');
			assert.equal(pane.disposed, operation === 'move');
		} finally {
			dom.window.close();
		}
	});
}

for (const kind of ['image', 'audio', 'video'] as const) {
	test(`EditorPart uses concrete ${kind} inputs for opening, splitting, restoring and replacing tabs`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using registry = new EditorPaneRegistry();
			const raw = input(`/project/asset.${kind === 'image' ? 'png' : kind === 'audio' ? 'wav' : 'webm'}`);
			const id = `ash.${kind === 'image' ? 'imagePreview' : kind === 'audio' ? 'audioPreview' : 'videoPreview'}`;
			const createInput = kind === 'image' ? EditorPanes.getEditorPane(raw)!.createInput! : getBuiltinEditorPaneFactory('ash.media-preview', id)!.createInput!;
			using registration = registry.registerEditorPane({
				...descriptor(id, raw.resource.path.slice(raw.resource.path.lastIndexOf('.')), () => new TestViewStateEditorPane(id)), createInput,
			});
			using text = registry.registerEditorPane(descriptor('test.text', '.txt', () => new TestEditorPane('test.text')));
			using editor = createEditorPart(dom.window.document.body, { registry });
			const pane = await editor.openEditor(raw, { pinned: true }) as TestViewStateEditorPane;
			const original = editor.activeInput!;
			const type = kind === 'image' ? ImagePreviewEditorInput : MediaPlayerEditorInput;
			assert.ok(original instanceof type);
			assert.equal(await editor.openEditor(raw), pane);
			assert.equal(editor.activeGroup.inputs.length, 1);
			await editor.activeGroup.replaceEditor(original, original.rename!(original.resource));
			assert.equal(editor.activePane, pane);
			assert.equal(editor.activeGroup.inputs.length, 1);
			pane.viewState = { scale: 2, currentTime: 0.9 };
			await editor.splitActiveGroupHorizontal();
			assert.ok(editor.activeInput instanceof type);
			assert.notEqual(editor.activeInput, original);
			assert.deepEqual((editor.activePane as TestViewStateEditorPane).restoredViewState, pane.viewState);
			(editor.activePane as TestViewStateEditorPane).viewState = pane.viewState;
			const saved = editor.createState('media');
			assert.equal(saved.groups[0]!.editors[0]!.input.typeId, kind === 'image' ? ImagePreviewEditorInput.ID : MediaPlayerEditorInput.typeId);
			await editor.applyState(JSON.parse(JSON.stringify(saved)));
			assert.ok(editor.activeInput instanceof type);
			assert.deepEqual((editor.activePane as TestViewStateEditorPane).restoredViewState, pane.viewState);
			// Older windows stored an ordinary resource plus the chosen pane ID.
			const legacy = JSON.parse(JSON.stringify(saved));
			legacy.groups[0].editors[0].input = { typeId: 'workbench.editorInput.resource', value: { resource: raw.resource.toString() } };
			await editor.applyState(legacy);
			assert.ok(editor.groups[0]!.activeInput instanceof type);
			assert.deepEqual((editor.groups[0]!.activePane as TestViewStateEditorPane).restoredViewState, pane.viewState);
			const empty = editor.addGroup(editor.activeGroup.id, GroupDirection.RIGHT);
			editor.activateGroup(empty.id);
			await editor.openEditor(raw, { revealIfOpened: true });
			assert.notEqual(editor.activeGroup, empty);
			assert.ok(editor.activeInput instanceof type);
			const beforeRename = editor.activeInput;
			const renamed = raw.resource.with({ path: raw.resource.path.replace('asset', 'renamed') });
			await editor.activeGroup.replaceEditor(beforeRename, beforeRename.rename!(renamed));
			assert.ok(editor.activeInput instanceof type);
			assert.equal(editor.activeInput.resource.toString(), renamed.toString());
			const renamedInput = editor.activeInput;
			const textResource = URI.file('/project/renamed.txt');
			await editor.activeGroup.replaceEditor(renamedInput, renamedInput.rename!(textResource));
			assert.equal(editor.activePane!.id, 'test.text');
			assert.equal(editor.activeInput!.resource.toString(), textResource.toString());
			await editor.openEditor({ resource: renamed }, { pinned: true });
			await editor.openEditor(editor.activeInput, { preferredEditorId: 'test.text', pinned: true });
			assert.equal(editor.activePane!.id, 'test.text');
			const textInput = editor.activeInput as IResourceEditorInput;
			assert.equal(textInput.editorId, undefined);
			assert.equal(textInput.readOnly, undefined);
			assert.equal(editor.activeGroup.inputs.some(candidate => candidate instanceof type), false);
		} finally {
			dom.window.close();
		}
	});
}

test('Replacing a resource carries view state only to a compatible editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using sameType = registry.registerEditorPane(descriptor('test.image', '.png', () => new TestViewStateEditorPane('test.image')));
		using otherType = registry.registerEditorPane(descriptor('test.text', '.txt', () => {
			const pane = new TestViewStateEditorPane('test.text');
			Object.defineProperty(pane, 'viewStateTypeId', { value: 'test.otherView' });
			return pane;
		}));
		using editor = createEditorPart(dom.window.document.body, { registry });
		const source = input('/project/image.png');
		const original = await editor.openEditor(source) as TestViewStateEditorPane;
		original.viewState = { scale: 2, scrollTop: 120 };
		const copy = input('/project/copy.png');
		await editor.activeGroup.replaceEditor(source, copy);
		const replacement = editor.activePane as TestViewStateEditorPane;
		assert.deepEqual(replacement.restoredViewState, original.viewState);
		replacement.viewState = original.viewState;
		await editor.activeGroup.replaceEditor(copy, input('/project/image.txt'));
		assert.equal((editor.activePane as TestViewStateEditorPane).restoredViewState, undefined);
	} finally {
		dom.window.close();
	}
});

test('Splitting captures native view state before rebuilding the editor layout', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.nativeView', '.png', () => new TestViewStateEditorPane('test.nativeView')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		const pane = await editor.openEditor(input('/project/image.png')) as TestViewStateEditorPane;
		const state = { scale: 2, scrollLeft: 200, scrollTop: 120 };
		pane.viewState = state;
		// Native DOM scrolling can be reset when the grid detaches and lays out its panes.
		pane.layout = () => { pane.viewState = null; };
		await editor.splitActiveGroupHorizontal();
		assert.deepEqual((editor.activePane as TestViewStateEditorPane).restoredViewState, state);
		assert.deepEqual(pane.restoredViewState, state);
	} finally {
		dom.window.close();
	}
});

test('EditorPart closes the active editor using recent tab history or the current neighbor setting', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.recentTab', '.ts', () => new TestEditorPane('test.recentTab')),
		);
		using configuration = new InMemoryConfigurationService();
		using editor = createEditorPart(dom.window.document.body, { registry, configurationService: configuration });
		const [first, second, third] = ['first', 'second', 'third'].map(name => input(`/project/${name}.ts`));
		for (const resource of [first!, second!, third!]) await editor.openEditor(resource, { pinned: true });
		editor.activateEditor(first!);
		editor.activateEditor(third!);
		await editor.closeEditor(third!);
		assert.equal(editor.activeInput, first);
		await editor.openEditor(third!, { pinned: true });
		editor.activateEditor(first!);
		editor.activateEditor(third!);
		await configuration.updateValue(EditorFocusRecentEditorAfterCloseConfiguration, false);
		await editor.closeEditor(third!);
		assert.equal(editor.activeInput, second);
		await configuration.updateValue(EditorFocusRecentEditorAfterCloseConfiguration, true);
		await editor.openEditor(third!, { pinned: true });
		editor.activateEditor(first!);
		editor.activateEditor(third!);
		await editor.closeEditor(third!);
		assert.equal(editor.activeInput, first);
		const setting = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(
			EditorFocusRecentEditorAfterCloseConfiguration,
		)!;
		assert.equal(setting.defaultValue, true);
		assert.throws(() => setting.parse('false'), TypeError);
		using localization = toDisposable(resetNlsResolver);
		initializeTestLocalization('zh-CN');
		assert.equal(setting.setting!.title, '工作台 › 编辑器：关闭后聚焦最近使用的编辑器');
	} finally {
		dom.window.close();
	}
});

for (const externalFocus of [true, false])
	test(`closing an active editor preserves focus ownership (external: ${externalFocus})`, async () => {
		const dom = new JSDOM('<!doctype html><body><button>Composer</button></body>');
		using browserOwner = toDisposable(() => dom.window.close());
		const panes: TestEditorPane[] = [];
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.closeFocus', '.ts', () => trackPane(panes, 'test.closeFocus')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const first = input('/project/first.ts');
		const second = input('/project/second.ts');
		await editor.openEditor(first, { pinned: true });
		await editor.openEditor(second, { pinned: true });
		const group = editor.activeGroup;
		const focusTarget = externalFocus ? dom.window.document.querySelector('button')! : group.domNode;
		focusTarget.tabIndex = 0;
		focusTarget.focus();
		const focusCount = panes[0]!.focusCount;
		await group.closeEditor(second);
		assert.equal(group.activeInput, first);
		assert.equal(panes[0]!.focusCount - focusCount, externalFocus ? 0 : 1);
		if (externalFocus) assert.equal(dom.window.document.activeElement, focusTarget);
	});

test('custom close handlers receive the exact close set after retained hosts and sticky exclusions', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.customClose', '.ts', () => new TestEditorPane('test.customClose')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const requests: unknown[] = [];
		const handler = {
			showConfirm: () => true,
			confirm: async (editors: unknown) => {
				requests.push(editors);
				return ConfirmResult.CANCEL;
			},
		};
		const shared = { ...input('/project/shared.ts'), editorId: 'custom', closeHandler: handler };
		await editor.openEditor(shared, { pinned: true });
		const first = editor.activeGroup;
		await editor.openEditor(shared, { pinned: true }, 'sideGroup');
		const second = editor.activeGroup;
		const other = { ...input('/project/other.ts'), editorId: 'other', closeHandler: handler };
		await editor.openEditor(other, { pinned: true });
		assert.equal(await first.closeEditor(shared), true);
		assert.deepEqual(requests.splice(0), []);
		assert.equal(await editor.closeAllEditors(), false);
		assert.deepEqual(requests.splice(0), [
			[
				{ editor: shared, groupId: second.id },
				{ editor: other, groupId: second.id },
			],
		]);
		second.stickEditor(shared);
		assert.equal(await editor.closeAllEditors({ excludeSticky: true }), false);
		assert.deepEqual(requests, [[{ editor: other, groupId: second.id }]]);
		assert.deepEqual(first.inputs, []);
		assert.deepEqual(second.inputs, [shared, other]);
	} finally {
		dom.window.close();
	}
});

test('Close All Editors command retains dirty sticky tabs without a confirmation and lifecycle close still closes them', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		await import('../../editorActions.js');
		using registry = new EditorPaneRegistry();
		const sticky = input('/project/sticky.ts');
		using workingCopy = new TestWorkingCopy(sticky.resource);
		workingCopy.markDirty();
		using registration = registry.registerEditorPane(
			descriptor(
				'test.closeSticky',
				'.ts',
				candidate =>
					new TestEditorPane(
						'test.closeSticky',
						candidate.input?.resource.path.endsWith('sticky.ts') ? workingCopy : undefined,
					),
			),
		);
		let confirmations = 0;
		using editor = createEditorPart(dom.window.document.body, {
			registry,
			beforeCloseEditor: async () => {
				confirmations++;
				return true;
			},
		});
		await editor.openEditor(sticky);
		editor.activeGroup.stickEditor(sticky);
		await editor.openEditor(input('/project/ordinary.ts'));
		using services = createTestEditorServices(undefined, undefined, dom.window.document);
		services.registerInstance(IEditorPart, editor);
		using commands = new CommandService(services);
		await commands.executeCommand('workbench.action.closeAllEditors');
		assert.deepEqual(editor.activeGroup.inputs, [sticky]);
		assert.equal(confirmations, 1);
		assert.equal(workingCopy.isDirty, true);
		assert.equal(await editor.closeAllEditors(), false);
		assert.equal(confirmations, 2);
		await editor.closeAllEditors({ reason: 'reset', skipConfirmation: true });
		assert.deepEqual(editor.activeGroup.inputs, []);
	} finally {
		dom.window.close();
	}
});

test('Close All Editors keeps dirty documents owned by a sticky view in another group', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		const resource = input('/project/shared.ts');
		using workingCopy = new TestWorkingCopy(resource.resource);
		using registration = registry.registerEditorPane(
			descriptor('test.sharedSticky', '.ts', () => new TestEditorPane('test.sharedSticky', workingCopy)),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		await editor.openEditor(resource);
		const retained = editor.activeGroup;
		retained.stickEditor(resource);
		await editor.openEditor(resource, {}, 'sideGroup');
		workingCopy.markDirty();
		assert.equal(await editor.closeAllEditors({ excludeSticky: true }), true);
		assert.deepEqual(editor.groups, [retained]);
		assert.deepEqual(retained.inputs, [resource]);
		assert.equal(workingCopy.isDirty, true);
		assert.equal(workingCopy.revertCount, 0);
	} finally {
		dom.window.close();
	}
});

for (const action of ['tab', 'group', 'all', 'sticky', 'cancel'] as const)
	test(`custom close confirmation preserves shared resource ownership for ${action}`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(
				descriptor('test.sharedCustom', '.ts', () => new TestEditorPane('test.sharedCustom')),
			);
			const confirmations: import('../../../../../common/editor.js').IEditorIdentifier[][] = [];
			const resource: IResourceEditorInput = {
				resource: URI.file('/project/terminal.ts'),
				editorId: 'test.sharedCustom',
				closeHandler: {
					showConfirm: () => true,
					confirm: async editors => {
						confirmations.push([...editors]);
						return action === 'cancel' ? ConfirmResult.CANCEL : ConfirmResult.DONT_SAVE;
					},
				},
			};
			using editor = createEditorPart(dom.window.document.body, { registry });
			await editor.openEditor(resource, { pinned: true });
			const first = editor.activeGroup;
			await editor.openEditor(resource, { pinned: true }, 'sideGroup');
			const second = editor.activeGroup;
			if (action === 'sticky') first.stickEditor(resource);
			if (action === 'tab') {
				assert.equal(await second.closeEditor(resource), true);
				assert.deepEqual(confirmations, []);
				assert.equal(await first.closeEditor(resource), true);
				assert.deepEqual(confirmations, [[{ editor: resource, groupId: first.id }]]);
			} else if (action === 'group') {
				assert.equal(await editor.removeGroup(second), true);
				assert.deepEqual(confirmations, []);
				assert.deepEqual(first.inputs, [resource]);
			} else {
				assert.equal(await editor.closeAllEditors({ excludeSticky: action === 'sticky' }), action !== 'cancel');
				if (action === 'sticky') {
					assert.deepEqual(confirmations, []);
					assert.deepEqual(first.inputs, [resource]);
				} else {
					assert.deepEqual(confirmations, [
						[
							{ editor: resource, groupId: first.id },
							{ editor: resource, groupId: second.id },
						],
					]);
					assert.equal(editor.groups.flatMap(group => group.inputs).length, action === 'cancel' ? 2 : 0);
				}
			}
		} finally {
			dom.window.close();
		}
	});

test('close all leaves editors opened while confirmation is pending untouched', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.pendingClose', '.ts', () => new TestEditorPane('test.pendingClose')),
		);
		const pending = new DeferredPromise<ConfirmResult>();
		const requested = new DeferredPromise<void>();
		const first: IResourceEditorInput = {
			resource: URI.file('/project/first.ts'),
			closeHandler: {
				showConfirm: () => true,
				confirm: () => {
					void requested.complete();
					return pending.p;
				},
			},
		};
		const late = input('/project/late.ts');
		using editor = createEditorPart(dom.window.document.body, { registry });
		await editor.openEditor(first, { pinned: true });
		const closing = editor.closeAllEditors();
		await requested.p;
		await editor.openEditor(late, { pinned: true });
		await pending.complete(ConfirmResult.DONT_SAVE);
		assert.equal(await closing, true);
		assert.deepEqual(editor.activeGroup.inputs, [late]);
	} finally {
		dom.window.close();
	}
});

for (const cancel of [false, true])
	test(`close all custom editors across auxiliary windows shares one exact confirmation batch (${cancel ? 'cancel' : 'accept'})`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
		try {
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(
				descriptor('test.multiWindowCustom', '.ts', () => new TestEditorPane('test.multiWindowCustom')),
			);
			using main = createEditorPart(dom.window.document.body, { registry });
			using windows = new TestAuxiliaryWindowService();
			using storage = new BrowserStorageService({
				ownerWindow: dom.window as unknown as Window,
				workspaceId: 'custom-close',
				flushInterval: 0,
			});
			using parts = createEditorParts(
				main,
				windows,
				container => createAuxiliaryPart(container, registry),
				{
					onDidChangeScreenReaderOptimized: Event.None,
					isScreenReaderOptimized: () => false,
				} as unknown as IAccessibilityService,
				storage,
			);
			const confirmations: import('../../../../../common/editor.js').IEditorIdentifier[][] = [];
			const resource: IResourceEditorInput = {
				resource: URI.file('/project/shared-terminal.ts'),
				editorId: 'test.multiWindowCustom',
				closeHandler: {
					showConfirm: () => true,
					confirm: async editors => {
						confirmations.push([...editors]);
						return cancel ? ConfirmResult.CANCEL : ConfirmResult.DONT_SAVE;
					},
				},
			};
			await main.openEditor(resource, { pinned: true });
			const auxiliary = await parts.createAuxiliaryEditorPart();
			await auxiliary.openEditor(resource, { pinned: true });
			assert.equal(await parts.closeAllEditors(), !cancel);
			assert.deepEqual(confirmations, [
				[
					{ editor: resource, groupId: main.activeGroup.id },
					{ editor: resource, groupId: auxiliary.activeGroup.id },
				],
			]);
			assert.equal(parts.groups.flatMap(group => group.inputs).length, cancel ? 2 : 0);
		} finally {
			dom.window.close();
		}
	});

test('EditorPart empty groups receive focus and a localized accessible label', async () => {
	const dom = new JSDOM('<!doctype html><body><button>Explorer</button></body>');
	try {
		using localization = toDisposable(resetNlsResolver);
		initializeTestLocalization('zh-CN');
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.emptyFocus', '.ts', () => new TestEditorPane('test.emptyFocus')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		dom.window.document.body.append(editor.domNode);
		dom.window.document.querySelector('button')!.focus();
		await editor.splitActiveGroupHorizontal();
		const group = editor.activeGroup;
		assert.equal(dom.window.document.activeElement, group.domNode);
		assert.equal(group.domNode.tabIndex, 0);
		assert.equal(group.domNode.getAttribute('aria-label'), '空编辑器组');
		await editor.openEditor(input('/project/main.ts'));
		assert.equal(group.domNode.hasAttribute('tabindex'), false);
		assert.equal(group.domNode.getAttribute('aria-label'), '编辑器组');
		await editor.closeAllEditors();
		assert.equal(editor.groups.length, 1);
		editor.focus();
		assert.equal(dom.window.document.activeElement, editor.activeGroup.domNode);
	} finally {
		dom.window.close();
	}
});

test('EditorPart restoration notifies active group subscribers and rebinds the real window title', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.restoreTitle', '.ts', () => new TestEditorPane('test.restoreTitle')),
		);
		using services = createTestEditorServices(undefined, undefined, dom.window.document);
		services.registerInstance(ILocalizationService, {
			_serviceBrand: undefined,
			whenReady: Promise.resolve(),
			translate: (_bundle, _key, fallback) => fallback,
		});
		using editor = createEditorPart(dom.window.document.body, { registry }, services);
		using title = services.createInstance(WindowTitle, dom.window as unknown as Window, 'Ash', editor);
		const activated: number[] = [];
		using listener = editor.onDidChangeActiveGroup(group => activated.push(group.id));
		await editor.openEditor(input('/project/first.ts'));
		const previousGroup = editor.activeGroup;
		const saved = editor.createState('restore');
		await editor.applyState(saved);
		assert.notEqual(editor.activeGroup, previousGroup);
		assert.deepEqual(activated, [editor.activeGroup.id]);
		assert.match(dom.window.document.title, /first.ts/u);
		await editor.openEditor(input('/project/second.ts'));
		assert.match(dom.window.document.title, /second.ts/u);
	} finally {
		dom.window.close();
	}
});

test('EditorParts restores supported editors around missing serializers and preserves the saved window state', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.missingSerializer', '.ts', () => new TestEditorPane('test.missingSerializer')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const [first, second, third] = ['first', 'second', 'third'].map(name => input(`/project/${name}.ts`));
		await editor.openEditor(first!, { pinned: true });
		await editor.openEditor(second!, { pinned: true });
		editor.activeGroup.stickEditor(second!);
		await editor.openEditor(third!, { pinned: false });
		const saved = JSON.parse(JSON.stringify(editor.createState('lastSession')));
		saved.groups[0].editors.find(
			(entry: { input: { value: { resource: string; }; }; }) =>
				entry.input.value.resource === first!.resource.toString(),
		).input.typeId = 'workbench.removedSerializer';
		using services = createTestEditorServices(undefined, undefined, dom.window.document);
		using windows = new TestAuxiliaryWindowService();
		using storage = new BrowserStorageService({
			ownerWindow: dom.window as unknown as Window,
			workspaceId: 'missing-serializer',
			flushInterval: 0,
		});
		using accessibility = new AccessibilityService({
			root: dom.window.document.body,
			contextKeyService: services.get(IContextKeyService),
			configurationService: services.get(IConfigurationService),
		});
		using parts = createEditorParts(
			editor,
			windows,
			container => createAuxiliaryPart(container, registry),
			accessibility,
			storage,
		);
		storage.store(
			'editorparts.state',
			JSON.stringify({ version: 1, active: 0, parts: [saved] }),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE,
		);
		await parts.restoreSavedState(true);
		assert.deepEqual(
			editor.activeGroup.inputs.map(resource => resource.resource.path),
			[second!.resource.path, third!.resource.path],
		);
		assert.equal(editor.activeInput!.resource.path, third!.resource.path);
		assert.equal(editor.activeGroup.isSticky(editor.activeGroup.inputs[0]!), true);
		assert.equal(editor.activeGroup.isPreview(editor.activeGroup.inputs[1]!), true);
		assert.ok(storage.get('editorparts.state', StorageScope.WORKSPACE));
		const corrupt = JSON.parse(JSON.stringify(saved));
		corrupt.groups[0].editors[0].input.value.resource = 42;
		await assert.rejects(editor.applyState(corrupt), TypeError);
		assert.equal(editor.activeInput!.resource.path, third!.resource.path);
	} finally {
		dom.window.close();
	}
});

test('EditorPart resolves the current provider after waiting for a modal to close', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	try {
		using registry = new EditorPaneRegistry();
		using modalRegistration = registry.registerEditorPane(descriptor('test.modal', '.modal', () => new TestEditorPane('test.modal')));
		using oldRegistration = registry.registerEditorPane(descriptor('test.provider', '.txt', () => assert.fail('The retired provider must not create a pane')));
		const replacement = new TestEditorPane('test.provider');
		using editor = createEditorPart(dom.window.document.body, {
			registry,
			beforeCloseEditor: async () => {
				oldRegistration.dispose();
				registry.registerStatic(descriptor('test.provider', '.txt', () => replacement));
				return true;
			},
		});
		await editor.openEditor({ resource: URI.file('/preview.modal') }, {}, 'modalGroup');
		assert.equal(await editor.openEditor({ resource: URI.file('/file.txt') }), replacement);
	} finally { dom.window.close(); }
});

test('EditorPart resolves migrated resources before routing and restoring active sticky tabs', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		const migrated = { resource: URI.file('/canonical.md'), editorId: 'test.migrated' };
		let migrations = 0;
		let inputsCreated = 0;
		registry.registerEditorPane({
			id: 'test.legacy', name: 'Legacy',
			canOpen: source => source.resource.path.endsWith('.old') ? EditorPaneMatch.Default : EditorPaneMatch.None,
			resolveInput: async () => { migrations++; return migrated; },
			create() { throw new Error('Legacy pane must never be created'); },
		});
		registry.registerEditorPane({
			id: 'test.migrated', name: 'Migrated',
			canOpen: source => source.editorId === 'test.migrated' ? EditorPaneMatch.Default : EditorPaneMatch.None,
			createInput: input => { inputsCreated++; return input; },
			create: () => new TestEditorPane('test.migrated'),
		});
		using editor = createEditorPart(dom.window.document.body, { registry });
		await editor.openEditor({ resource: URI.file('/legacy.old'), editorId: 'test.legacy' }, { preferredEditorId: 'test.legacy' });
		assert.equal(editor.activePane?.id, 'test.migrated');
		assert.equal(editor.activeInput, migrated);
		assert.deepEqual([migrations, inputsCreated], [1, 1]);
		const saved = editor.createState('legacy');
		const legacy = {
			...saved, groups: saved.groups.map(group => ({
				...group, editors: group.editors.map(entry => ({
					...entry, paneId: 'test.legacy', sticky: true, input: { typeId: 'workbench.editorInput.resource', value: { resource: 'file:///legacy.old', editorId: 'test.legacy' } },
				}))
			}))
		};
		await editor.applyState(legacy);
		assert.deepEqual([migrations, inputsCreated], [2, 2]);
		assert.equal(editor.activePane?.id, 'test.migrated');
		assert.equal(editor.activeInput?.resource.toString(), migrated.resource.toString());
		assert.equal(editor.activeGroup.isSticky(editor.activeInput!), true);
		assert.equal(editor.activeGroup.inputs.length, 1);
	} finally { dom.window.close(); }
});

test('EditorPart saves and restores groups, tabs, previews, active state, and pane ownership', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const panes: TestEditorPane[] = [];
	registry.registerEditorPane(descriptor('stanza.editor.code', '.ts', () => trackPane(panes, 'stanza.editor.code')));
	const editor = createEditorPart(dom.window.document.body, { registry });
	dom.window.document.body.append(editor.domNode);
	editor.layout({ width: 900, height: 600 });
	const first = input('C:\\project\\first.ts');
	const second = input('C:\\project\\second.ts');
	const third = input('C:\\project\\third.ts');

	await editor.openEditor(first, { pinned: true });
	await editor.openEditor(second, { pinned: false });
	await editor.splitActiveGroupHorizontal();
	await editor.openEditor(third, { pinned: true });
	editor.groups[0]!.activateEditor(first);
	editor.groups[1]!.activateEditor(third);
	const saved = editor.createState('main');
	const originalPanes = [...panes];

	const minimumWidths: number[] = [];
	using constraints = editor.onDidRemoveGroup(() => minimumWidths.push(editor.minimumWidth));
	await editor.applyState('empty', { preserveFocus: true });
	assert.ok(minimumWidths.length > 0 && minimumWidths.every(width => width > 0));
	assert.equal(editor.groups.length, 1);
	assert.deepEqual(editor.groups[0]?.inputs, []);
	assert.equal(editor.domNode.querySelectorAll('.ash-editor-pane-host').length, 0);
	assert.equal(
		originalPanes.every(pane => pane.disposed),
		true,
	);

	await editor.applyState(saved, { preserveFocus: true });
	assert.deepEqual(
		editor.groups.map(group => group.inputs.map(candidate => candidate.resource.fsPath)),
		[
			[first.resource.fsPath, second.resource.fsPath],
			[second.resource.fsPath, third.resource.fsPath],
		],
	);
	assert.equal(editor.groups[0]?.activeInput?.resource.fsPath, first.resource.fsPath);
	assert.equal(editor.groups[0]?.isPreview(editor.groups[0]!.inputs[1]!), true);
	assert.equal(editor.groups[1]?.activeInput?.resource.fsPath, third.resource.fsPath);
	assert.equal(editor.activeGroup, editor.groups[1]);
	assert.equal(editor.domNode.querySelectorAll('.ash-editor-pane-host').length, 4);

	editor.dispose();
	assert.equal(editor.domNode.querySelectorAll('.ash-editor-pane-host').length, 0);
	dom.window.close();
});

test('a working set preserves an editor opened while closing confirmation is pending', async () => {
	using lifetime = new DisposableStore();
	const dom = new JSDOM('<!doctype html><body></body>');
	lifetime.add(toDisposable(() => dom.window.close()));
	const registry = lifetime.add(new EditorPaneRegistry());
	registry.registerEditorPane(descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')));
	const confirming = new DeferredPromise<void>();
	const confirmation = new DeferredPromise<boolean>();
	const original = input('C:/project/original.ts');
	const openedDuringConfirmation = input('C:/project/concurrent.ts');
	const editor = lifetime.add(createEditorPart(dom.window.document.body, {
		registry,
		beforeCloseEditor: async resource => {
			assert.equal(resource.toString(), original.resource.toString());
			void confirming.complete(undefined);
			return confirmation.p;
		},
	}));
	await editor.openEditor(original, { pinned: true });
	const originalPane = editor.activePane as TestEditorPane;
	const applying = editor.applyState('empty');
	await confirming.p;
	let concurrentPane: IEditorPane;
	try {
		concurrentPane = await editor.openEditor(openedDuringConfirmation, { pinned: true });
	} finally {
		await confirmation.complete(true);
	}
	await applying;
	assert.deepEqual(editor.groups.flatMap(group => group.inputs), [openedDuringConfirmation]);
	assert.equal(editor.groups.find(group => group.inputs.includes(openedDuringConfirmation))?.getEditorPane(openedDuringConfirmation), concurrentPane);
	assert.equal(originalPane.disposed, true);
});

test('a file requested during startup opens after recovery and takes precedence over the fallback editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const panes: TestEditorPane[] = [];
	const registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(descriptor('ash.test.startup', '.ts', () => trackPane(panes, 'ash.test.startup')));
	using editor = createEditorPart(dom.window.document.body, { registry });
	const recovery = new DeferredPromise<void>();
	using editors = new EditorService(editor, recovery.p);
	const restored = input('C:/project/restored.ts');
	const requested = input('C:/project/requested.ts');
	await editor.openEditor(restored, { pinned: true });
	const saved = editor.createState('startup');
	await editor.closeAllEditors();
	const opening = editors.openEditor(requested, { source: EditorOpenSource.USER, pinned: true }, 'activeGroup');
	let opensFinished = false;
	const background = editors.whenPendingOpensFinish().then(() => { opensFinished = true; });
	assert.equal(await editors.openEditor(input('C:/project/fallback.ts'), { onlyWhenEmpty: true }), undefined);
	assert.equal(opensFinished, false);
	assert.equal(editor.activeGroup.inputs.length, 0);
	await editor.applyState(saved);
	assert.equal(editor.activeInput?.resource.toString(), restored.resource.toString());
	await recovery.complete();
	assert.equal(await opening, editor.activePane);
	await background;
	assert.equal(editor.activeInput, requested);
	assert.deepEqual(editor.activeGroup.inputs.map(input => input.resource.toString()), [restored.resource.toString(), requested.resource.toString()]);
	dom.window.close();
});

test('startup restores saved tabs around an explicit open without replacing its pane or stealing focus', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const delayedTab = input('C:/project/delayed.ts');
	const requested = input('C:/project/requested.ts');
	const savedTabStarted = new DeferredPromise<void>();
	const releaseSavedTab = new DeferredPromise<void>();
	let delaySavedTab = false;
	using registration = registry.registerEditorPane(descriptor('ash.test.startup', '.ts', ({ input: candidate }) => {
		const pane = new TestViewStateEditorPane('ash.test.startup');
		if (delaySavedTab && candidate?.resource.toString() === delayedTab.resource.toString()) {
			delaySavedTab = false;
			pane.inputPromise = releaseSavedTab.p;
			void savedTabStarted.complete();
		}
		return pane;
	}));
	using editor = createEditorPart(dom.window.document.body, { registry });
	try {
		await editor.openEditor(delayedTab);
		const oldTarget = await editor.openEditor(requested) as TestViewStateEditorPane;
		oldTarget.viewState = { caret: 7 };
		const saved = editor.createState('startup');
		await editor.closeAllEditors();
		delaySavedTab = true;
		let opened = false;
		const restoration = editor.applyState(saved, {
			preserveFocus: true,
			startup: {
				beforeEditors: async () => { },
				waitForOpen: async () => { },
				hasOpened: () => opened,
				ownsResource: resource => opened && resource === requested.resource.toString(),
			},
		});
		await savedTabStarted.p;
		const target = await editor.openEditor(requested);
		editor.focus();
		opened = true;
		await releaseSavedTab.complete();
		await restoration;
		assert.equal(editor.activePane, target);
		assert.deepEqual(editor.activeGroup.inputs.map(input => input.resource.toString()), [delayedTab.resource.toString(), requested.resource.toString()]);
		assert.equal((target as TestViewStateEditorPane).focusCount, 1);
		assert.equal((target as TestViewStateEditorPane).restoredViewState, undefined);
	} finally {
		void releaseSavedTab.complete();
		editor.dispose();
		dom.window.close();
	}
});

test('working-set restoration retains excluded live groups and hidden pane state', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const panes: TestEditorPane[] = [];
	const registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.retained', '.ts', () => trackPane(panes, 'ash.test.retained')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry });
	using editors = new EditorService(editor);
	editor.layout(new Dimension(1000, 600));
	const document = input('C:/project/document.ts');
	await editors.openEditor(document);
	const documentPane = editor.activePane as TestEditorPane;
	const retained = editor.addGroup(editor.activeGroup.id, GroupDirection.RIGHT);
	const page = input('C:/project/page.ts');
	await editors.openEditor(page, { pinned: true }, { groupId: retained.id });
	const pane = retained.activePane as TestEditorPane;
	editor.setGroupVisible(retained.id, false);
	assert.equal(pane.visibilities.at(-1), false);
	assert.deepEqual(editors.visibleEditors, [document]);
	editor.setContentRightInset(240);
	editor.layout(new Dimension(120, 600));
	assert.equal(documentPane.dimension!.width, 0);
	editor.layout(new Dimension(1000, 600));
	const saved = editor.createState('documents', [retained.id]);
	assert.equal(saved.groups.length, 1);
	await editor.applyState(saved, { preserveGroups: [retained.id], preserveFocus: true });
	assert.equal(
		editor.groups.find(group => group.id === retained.id),
		retained,
	);
	assert.equal(retained.activePane, pane);
	assert.equal(pane.disposed, false);
	assert.equal(pane.visibilities.at(-1), false);
	assert.deepEqual(
		editors.visibleEditors.map(input => input.resource.toString()),
		[document.resource.toString()],
	);
	editor.setGroupVisible(retained.id, true);
	assert.equal(pane.visibilities.at(-1), true);
	assert.equal(retained.activePane, pane);
	dom.window.close();
});

test('editor commands share group state for keep open, selected pins and close others', async () => {
	const prototype = browserEnvironment.window.HTMLElement.prototype;
	const scrollTo = Object.getOwnPropertyDescriptor(prototype, 'scrollTo');
	Object.defineProperty(prototype, 'scrollTo', { configurable: true, value: () => undefined });
	using scrollCleanup = toDisposable(() => {
		if (scrollTo) Object.defineProperty(prototype, 'scrollTo', scrollTo);
		else Reflect.deleteProperty(prototype, 'scrollTo');
	});
	const container = browserEnvironment.window.document.createElement('div');
	browserEnvironment.window.document.body.append(container);
	using cleanup = toDisposable(() => container.remove());
	using services = createTestEditorServices();
	const contextKeys = services.get(IContextKeyService);
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
	);
	using editor = registerTestComponentServices(services).createInstance(EditorPart, container, {
		registry,
		contextKeyService: contextKeys,
	});
	using editors = new EditorService(editor);
	services.registerInstance(IEditorPart, editor);
	registerEditorGroupsService(services, editor);
	using commands = new CommandService(services);
	using bindings = createTestWorkbenchContextKeysHandler(contextKeys, {
		editorService: editors,
		editorGroupsService: editor,
	});
	const {
		CLOSE_EDITOR_COMMAND_ID,
		KEEP_EDITOR_COMMAND_ID,
		PIN_EDITOR_COMMAND_ID,
		UNPIN_EDITOR_COMMAND_ID,
		CLOSE_OTHER_EDITORS_IN_GROUP_COMMAND_ID,
	} = await import('../../editorCommands.js');
	const menus = new MenuService(commands, contextKeys);
	using editorBindings = new EditorContextKeyController(contextKeys, editor, registry, undefined);
	const first = input('C:/project/first.ts');
	const second = input('C:/project/second.ts');
	const third = input('C:/project/third.ts');
	await editor.openEditor(first, { pinned: false });
	const group = services.get(IEditorGroupsService).activeGroup;
	assert.equal(services.get(IEditorGroupsService).getGroup(group.id), editor.activeGroup);
	await commands.executeCommand(KEEP_EDITOR_COMMAND_ID);
	assert.deepEqual(
		{ preview: group.isPreview(first), sticky: group.isSticky(first) },
		{ preview: false, sticky: false },
	);
	await editor.openEditor(second);
	await editor.openEditor(third);
	const label = (name: string) => container.querySelector<HTMLButtonElement>(`.ash-tab-label[aria-label="${name}"]`)!;
	label('first.ts').focus();
	// Keyboard commands follow the focused inactive tab, rather than the visible editor.
	await commands.executeCommand(PIN_EDITOR_COMMAND_ID);
	await commands.executeCommand(PIN_EDITOR_COMMAND_ID);
	assert.deepEqual(
		{
			sticky: group.isSticky(first),
			active: group.activeInput,
			focused: browserEnvironment.window.document.activeElement,
		},
		{ sticky: true, active: third, focused: label('first.ts') },
	);
	await commands.executeCommand(UNPIN_EDITOR_COMMAND_ID);
	assert.equal(group.isSticky(first), false);
	label('first.ts').dispatchEvent(
		new browserEnvironment.window.MouseEvent('click', { bubbles: true, ctrlKey: true }),
	);
	await commands.executeCommand(PIN_EDITOR_COMMAND_ID, { groupId: group.id, editorIndex: 0 });
	assert.deepEqual(
		group.editors.map(state => state.isSticky),
		[true, true, false],
	);
	await commands.executeCommand(CLOSE_OTHER_EDITORS_IN_GROUP_COMMAND_ID, { groupId: group.id, editorIndex: 2 });
	assert.deepEqual(group.inputs, [first, third, second]);
	await commands.executeCommand(UNPIN_EDITOR_COMMAND_ID, { groupId: group.id, editorIndex: 0 });
	await commands.executeCommand(CLOSE_OTHER_EDITORS_IN_GROUP_COMMAND_ID, { groupId: group.id, editorIndex: 2 });
	assert.deepEqual(group.inputs, [second]);
	const pin = menus
		.getMenuActions(MenuId.EditorTitleContext)
		.flatMap(([, actions]) => actions)
		.find(action => action.id === PIN_EDITOR_COMMAND_ID)!;
	await pin.run();
	assert.equal(group.isSticky(second), true);
	await editor.openEditor(third, {}, 'modalGroup');
	assert.equal(editor.isModalEditorVisible, true);
	await commands.executeCommand(CLOSE_EDITOR_COMMAND_ID);
	assert.deepEqual({ modal: editor.isModalEditorVisible, inputs: group.inputs }, { modal: false, inputs: [second] });
});

test('moving a modal editor retains the source on failure and restores state after revealing the destination', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	let failOpen = false;
	using registration = registry.registerEditorPane(descriptor('test.modalMove', '.move', () => {
		if (failOpen) throw new Error('Destination failed');
		return new TestViewStateEditorPane('test.modalMove');
	}));
	using editor = createEditorPart(dom.window.document.body, { registry });
	const source = input('C:/project/review.move');
	const modal = await editor.openEditor(source, {}, 'modalGroup') as TestViewStateEditorPane;
	const state = { activeItemId: 'second', scrollTop: 80, collapsedItemIds: ['first'] };
	modal.viewState = state;
	const group = editor.activeGroup;

	failOpen = true;
	await assert.rejects(editor.moveModalEditorTo(group, () => assert.fail('Failed destination was revealed')), /Destination failed/);
	assert.equal(editor.activePane, modal);
	assert.equal(editor.isModalEditorVisible, true);
	assert.deepEqual(group.inputs, []);

	failOpen = false;
	let revealed = false;
	assert.equal(await editor.moveModalEditorTo(group, () => {
		assert.equal(editor.isModalEditorVisible, false);
		assert.equal((group.activePane as TestViewStateEditorPane).restoredViewState, undefined);
		revealed = true;
	}), true);
	assert.equal(revealed, true);
	assert.equal(group.activeInput, source);
	assert.deepEqual((group.activePane as TestViewStateEditorPane).restoredViewState, state);
});

test('EditorParts stores named working sets separately from public handles and accepts legacy snapshots', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'named-sets', flushInterval: 0 });
		using services = createTestEditorServices(undefined, undefined, dom.window.document, storage);
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('test.namedSet', '.ts', () => new TestEditorPane('test.namedSet')));
		using main = createEditorPart(dom.window.document.body, { registry }, services);
		using windows = new TestAuxiliaryWindowService();
		using parts = services.createInstance(EditorParts, main, windows, undefined);
		const file = input('/project/saved.ts');
		await main.openEditor(file, { pinned: true });
		main.activeGroup.stickEditor(file);
		const saved = parts.saveWorkingSet('branch');
		assert.deepEqual(saved, { id: saved.id, name: 'branch' });
		const legacy = main.createState('branch');
		const imported = parts.importWorkingSet('branch', JSON.parse(JSON.stringify(legacy)));
		assert.notEqual(saved.id, imported.id);
		assert.deepEqual(parts.getWorkingSets(), [saved, imported]);
		assert.throws(() => parts.importWorkingSet('broken', { ...legacy, groups: [] }), /Invalid editor working set groups/);
		assert.ok(await parts.applyWorkingSet('empty'));
		assert.equal(main.activeGroup.inputs.length, 0);
		assert.ok(await parts.applyWorkingSet(saved));
		assert.equal(main.activeInput?.resource.toString(), file.resource.toString());
		assert.ok(main.activeGroup.isSticky(main.activeInput!));
		parts.deleteWorkingSet(saved);
		assert.equal(await parts.applyWorkingSet(saved), false);
		assert.deepEqual(parts.getWorkingSets(), [imported]);
		assert.ok(await parts.applyWorkingSet(imported));
		parts.deleteWorkingSet(imported);
		assert.equal(storage.get('editor.workingSets', StorageScope.WORKSPACE), undefined);
	} finally { dom.window.close(); }
});

for (const closeEmptyGroups of [true, false]) {
	test(`EditorParts session persistence ${closeEmptyGroups ? 'omits' : 'retains'} empty groups created by opening to the side`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
		try {
			using configuration = new InMemoryConfigurationService();
			await configuration.updateValue('workbench.editor.closeEmptyGroups', closeEmptyGroups);
			using storage = new BrowserStorageService({
				ownerWindow: dom.window as unknown as Window,
				workspaceId: 'startup-empty-groups',
				flushInterval: 0,
			});
			using services = createTestEditorServices(configuration, undefined, dom.window.document, storage);
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(
				descriptor('test.sessionGroups', '.ts', () => new TestEditorPane('test.sessionGroups')),
			);
			using editor = createEditorPart(
				dom.window.document.body,
				{ registry, configurationService: configuration },
				services,
			);
			using windows = new TestAuxiliaryWindowService();
			using accessibility = new AccessibilityService({
				root: dom.window.document.body,
				contextKeyService: services.get(IContextKeyService),
				configurationService: configuration,
			});
			services.registerInstance(IAccessibilityService, accessibility);
			using parts = services.createInstance(
				EditorParts,
				editor,
				windows,
				(container: HTMLElement) => createAuxiliaryPart(container, registry),
			);
			await parts.restoreSavedState(true);
			const file = input('/project/session.ts');
			await parts.openEditor(file, { pinned: false }, 'sideGroup');
			await parts.splitActiveGroup(Direction.Down);
			editor.activeGroup.stickEditor(file);
			const empty = editor.addGroup(editor.activeGroup.id, GroupDirection.DOWN);
			empty.focus();
			const legacy = editor.createState('lastSession');
			assert.deepEqual(
				editor.groups.map(group => group.inputs.length),
				[0, 1, 1, 0],
			);
			const panes = editor.groups.flatMap(group => (group.activePane ? [group.activePane] : []));
			await storage.flush(WillSaveStateReason.SHUTDOWN);
			const saved = JSON.parse(storage.get('editorparts.state', StorageScope.WORKSPACE)!);
			assert.deepEqual(
				saved.parts[0].groups.map((group: { editors: unknown[]; }) => group.editors.length),
				closeEmptyGroups ? [1, 1] : [0, 1, 1, 0],
			);
			assert.equal(editor.groups.length, 4);
			assert.ok(panes.every(pane => !(pane as TestEditorPane).disposed));
			// Old sessions are normalized on restore too, without a close-group command.
			storage.store(
				'editorparts.state',
				JSON.stringify({ version: 1, active: 0, parts: [legacy] }),
				StorageScope.WORKSPACE,
				StorageTarget.MACHINE,
			);
			const restoredGroupCounts: number[] = [];
			using listener = parts.onDidChangeEditors(event => {
				if (event.kind === 'groupAdded') {
					restoredGroupCounts.push(editor.groups.length);
				}
			});
			await parts.restoreSavedState(true);
			assert.deepEqual(
				editor.groups.map(group => group.inputs.length),
				closeEmptyGroups ? [1, 1] : [0, 1, 1, 0],
			);
			assert.ok(restoredGroupCounts.length > 0);
			assert.equal(Math.max(...restoredGroupCounts), closeEmptyGroups ? 2 : 4);
			const populated = editor.groups.filter(group => group.inputs.length > 0);
			assert.equal(populated[0]!.isPreview(populated[0]!.activeInput!), true);
			assert.equal(populated[1]!.isSticky(populated[1]!.activeInput!), true);
			if (closeEmptyGroups) {
				const layout = editor.createState('normalized').layout!;
				assert.equal(layout.root.type, 'branch');
				assert.equal(layout.orientation, Orientation.VERTICAL);
			}
			await storage.flush(WillSaveStateReason.SHUTDOWN);
			await parts.restoreSavedState(true);
			assert.deepEqual(
				editor.groups.map(group => group.inputs.length),
				closeEmptyGroups ? [1, 1] : [0, 1, 1, 0],
			);
			assert.equal(editor.domNode.querySelectorAll('.ash-editor-group').length, editor.groups.length);
			if (closeEmptyGroups) {
				const unsupported = JSON.parse(JSON.stringify(legacy));
				unsupported.groups[1].editors[0].input.typeId = 'workbench.removedSerializer';
				await parts.restorePartsState({ version: 1, active: 0, parts: [unsupported] });
				assert.equal(editor.groups.length, 1);
				assert.equal(editor.activeGroup.isSticky(editor.activeInput!), true);
			}
		} finally {
			dom.window.close();
		}
	});
}

test('Part grid chrome targets its default editor while overlays preserve the last active part', () => {
	using services = createTestEditorServices();
	const document = browserEnvironment.window.document;
	using main = createEditorPart(document.body, {}, services);
	using windows = new TestAuxiliaryWindowService();
	using accessibility = new AccessibilityService({ root: document.body, contextKeyService: services.get(IContextKeyService), configurationService: services.get(IConfigurationService) });
	services.registerInstance(IAccessibilityService, accessibility);
	using parts = services.createInstance(EditorParts, main, windows, undefined);
	using popup = new TestAuxiliaryWindow();
	const owner = popup.container.ownerDocument;
	const grid = owner.createElement('div');
	grid.classList.add(PART_GRID_CLASS);
	popup.container.append(grid);
	using primary = createEditorPart(grid, {}, services);
	using other = createEditorPart(grid, {}, services);
	using first = parts.registerWindowEditorPart(primary, () => primary);
	using second = parts.registerWindowEditorPart(other, () => other);
	const sash = owner.createElement('button');
	grid.append(sash);
	const overlay = owner.createElement('input');
	popup.container.append(overlay);
	other.domNode.tabIndex = -1;
	other.domNode.focus();
	assert.equal(parts.activePart, other);
	overlay.focus();
	assert.equal(parts.activePart, other);
	sash.focus();
	assert.equal(parts.activePart, primary);
	first.dispose();
	other.domNode.dispatchEvent(new owner.defaultView!.MouseEvent('pointerdown', { bubbles: true }));
	assert.equal(parts.activePart, other);
});

test('embedded editor cards route reviews separately and retain document tabs in their groups', async () => {
	using services = createTestEditorServices();
	using registry = new EditorPaneRegistry();
	using descriptorRegistration = registry.registerEditorPane(descriptor('test.embedded', '.ts', () => new TestEditorPane('test.embedded')));
	const document = browserEnvironment.window.document;
	using main = createEditorPart(document.body, { registry }, services);
	using review = createEditorPart(document.body, { registry, editorLimit: 1 }, services);
	using windows = new TestAuxiliaryWindowService();
	using accessibility = new AccessibilityService({ root: document.body, contextKeyService: services.get(IContextKeyService), configurationService: services.get(IConfigurationService) });
	services.registerInstance(IAccessibilityService, accessibility);
	using parts = services.createInstance(EditorParts, main, windows, undefined);
	let reveals = 0;
	using registration = parts.registerEditorPart(review, input => input.resource.scheme === 'ash-session-changes', () => reveals++);
	using service = new EditorService(parts);
	await review.openEditor({ resource: URI.parse('ash-session-changes:/initial.ts') }, { preserveFocus: true });
	const file = input('/project/source.ts');
	await service.openEditor(file, { pinned: true, onlyWhenEmpty: true });
	const pane = main.activePane;
	assert.ok(pane, 'embedded editors leave the main editor area available for startup content');
	const group = main.activeGroup;
	const titleHeight = main.getTabsHeight();
	assert.equal(group.domNode.querySelector('[role="tab"]')?.textContent?.includes('source.ts'), true);
	assert.equal(main.getTabsHeight(), titleHeight);
	const changes = { resource: URI.parse('ash-session-changes:/review.ts') };
	await parts.openEditor(changes, { pinned: true });
	assert.deepEqual(main.activeGroup.inputs, [file]);
	assert.deepEqual(review.activeGroup.inputs, [changes]);
	assert.equal(main.activePane, pane);
	assert.equal(reveals, 1);
	assert.equal(parts.activePart, review);
	document.body.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'F1', bubbles: true }));
	assert.equal(parts.activePart, review, 'window chrome retains the active embedded editor for global commands');
	await parts.openEditor(changes, { pinned: true });
	assert.equal(reveals, 2, 'reopening the same review reveals its closed card');
	await parts.openEditor(input('/project/second.ts'), { pinned: true });
	assert.equal(main.activeGroup.inputs.length, 2, 'opening a file from a review returns to the document host');
	assert.deepEqual(review.activeGroup.inputs, [changes]);
	const nextReview = { resource: URI.parse('ash-session-changes:/next-review.ts') };
	await review.openEditor(nextReview, { pinned: true, preserveFocus: true });
	assert.deepEqual(review.activeGroup.inputs, [nextReview]);
	assert.equal(parts.activePart, main);
	assert.equal(reveals, 2, 'a background selection update does not reveal a closed card');
	await parts.openEditor(nextReview, { pinned: true });
	assert.equal(parts.activePart, review);
	assert.equal(reveals, 3);
	assert.equal(parts.savePartsState().parts.length, 1, 'embedded cards do not restore as auxiliary windows');
	assert.equal(main.getTabsHeight(), titleHeight);
	assert.equal(group.domNode.querySelectorAll('[role="tab"]').length, 2);
	await parts.openEditor(changes, { pinned: true }, { groupId: group.id });
	assert.deepEqual(main.activeGroup.inputs.map(input => input.resource.toString()),
		[file.resource, URI.file('/project/second.ts'), changes.resource].map(resource => resource.toString()));
	assert.deepEqual(review.activeGroup.inputs, [nextReview]);
	assert.equal(parts.activePart, main);
	assert.equal(reveals, 3);
});

test('EditorParts session persistence keeps one active group when every group is empty', async () => {
	using services = createTestEditorServices();
	using editor = createEditorPart(browserEnvironment.window.document.body, {}, services);
	using windows = new TestAuxiliaryWindowService();
	using accessibility = new AccessibilityService({
		root: browserEnvironment.window.document.body,
		contextKeyService: services.get(IContextKeyService),
		configurationService: services.get(IConfigurationService),
	});
	services.registerInstance(IAccessibilityService, accessibility);
	using parts = services.createInstance(
		EditorParts,
		editor,
		windows,
		() => {
			throw new Error('No auxiliary window expected');
		},
	);
	const first = editor.activeGroup;
	const second = editor.addGroup(first.id, GroupDirection.RIGHT);
	const third = editor.addGroup(second.id, GroupDirection.DOWN);
	third.focus();
	const legacy = editor.createState('lastSession');
	assert.deepEqual(
		parts.savePartsState().parts[0]!.groups.map(group => group.id),
		[third.id],
	);
	await parts.restorePartsState({ version: 1, active: 0, parts: [legacy] });
	assert.deepEqual(
		editor.groups.map(group => group.id),
		[third.id],
	);
	assert.equal(editor.activeGroup.id, third.id);
});

test('closing a restored empty editor group preserves files and persists one group', async () => {
	const container = browserEnvironment.window.document.createElement('div');
	browserEnvironment.window.document.body.append(container);
	using cleanup = toDisposable(() => container.remove());
	using services = createTestEditorServices();
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('test.closeGroup', '.ts', () => new TestEditorPane('test.closeGroup')),
	);
	using editor = createEditorPart(container, { registry }, services);
	using editors = new EditorService(editor);
	services.registerInstance(IEditorPart, editor);
	registerEditorGroupsService(services, editor);
	using commands = new CommandService(services);
	const { CLOSE_EDITOR_GROUP_COMMAND_ID } = await import('../../editorCommands.js');
	const { resolveCommandsContext } = await import('../../editorCommandsContext.js');
	using bindings = createTestWorkbenchContextKeysHandler(services.get(IContextKeyService), {
		editorService: editors,
		editorGroupsService: editor,
	});
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	const menus = new MenuService(commands, services.get(IContextKeyService));
	const empty = editor.activeGroup;
	const documentGroup = editor.addGroup(empty.id, GroupDirection.RIGHT);
	const closeAction = menus
		.getMenuActions(MenuId.CommandPalette)
		.flatMap(([, actions]) => actions)
		.find(action => action.id === CLOSE_EDITOR_GROUP_COMMAND_ID)!;
	assert.equal(closeAction.enabled, true);
	assert.equal(localize('workbench.closeEditorGroup', 'Close Editor Group'), '关闭编辑器组');
	const file = input('/project/restored.ts');
	await editor.openEditor(file, { pinned: true }, { groupId: documentGroup.id });
	const saved = JSON.parse(JSON.stringify(editor.createState('lastSession')));
	await editor.applyState(saved, { preserveFocus: true });
	assert.deepEqual(
		editor.groups.map(group => group.inputs.map(input => input.resource.path)),
		[[], [file.resource.path]],
	);
	const pane = editor.groups[1]!.activePane;
	editor.groups[0]!.focus();
	assert.deepEqual(
		resolveCommandsContext([], editor).groupedEditors.map(({ group, editors }) => ({ id: group.id, editors })),
		[{ id: editor.groups[0]!.id, editors: [] }],
	);
	await commands.executeCommand(CLOSE_EDITOR_GROUP_COMMAND_ID);
	assert.equal(editor.groups.length, 1);
	assert.equal(editor.activePane, pane);
	assert.equal((pane as TestEditorPane).disposed, false);
	assert.equal(editor.domNode.querySelectorAll('.ash-editor-group').length, 1);
	const restored = editor.createState('lastSession');
	await editor.applyState(restored, { preserveFocus: true });
	assert.deepEqual(
		editor.groups.map(group => group.inputs.map(input => input.resource.path)),
		[[file.resource.path]],
	);
	assert.equal(editor.domNode.querySelectorAll('.ash-editor-group').length, 1);
});

test('closing an explicitly targeted empty group preserves external focus and ignores an invalid editor index', async () => {
	const container = browserEnvironment.window.document.createElement('div');
	const button = browserEnvironment.window.document.createElement('button');
	browserEnvironment.window.document.body.append(container, button);
	using cleanup = toDisposable(() => {
		container.remove();
		button.remove();
	});
	using services = createTestEditorServices();
	using editor = createEditorPart(container, {}, services);
	services.registerInstance(IEditorPart, editor);
	registerEditorGroupsService(services, editor);
	using commands = new CommandService(services);
	const { CLOSE_EDITOR_GROUP_COMMAND_ID } = await import('../../editorCommands.js');
	const first = editor.activeGroup;
	const second = editor.addGroup(first.id, GroupDirection.RIGHT);
	button.focus();
	await commands.executeCommand(CLOSE_EDITOR_GROUP_COMMAND_ID, { groupId: second.id, editorIndex: 0 });
	assert.equal(editor.groups.length, 2);
	await commands.executeCommand(CLOSE_EDITOR_GROUP_COMMAND_ID, { groupId: second.id, preserveFocus: true });
	assert.deepEqual(
		editor.groups.map(group => group.id),
		[first.id],
	);
	assert.equal(browserEnvironment.window.document.activeElement, button);
	await commands.executeCommand(CLOSE_EDITOR_GROUP_COMMAND_ID, { groupId: first.id });
	assert.equal(editor.groups.length, 1);
});

test('double-clicking a preview keeps the tab without making it sticky', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		registry.registerEditorPane(
			descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const current = input('C:/project/current.ts');
		const next = input('C:/project/next.ts');
		await editor.openEditor(current, { pinned: false });
		const group = editor.activeGroup;
		const changes: string[] = [];
		using listener = group.onDidModelChange(event => changes.push(event.kind));
		const label = group.domNode.querySelector<HTMLButtonElement>('.ash-tab-label')!;
		const tabId = label.id;
		label.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 1 }));
		const activeLabel = dom.window.document.getElementById(tabId)!;
		activeLabel.focus();
		assert.equal(activeLabel, label);
		activeLabel.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }));
		assert.deepEqual(
			{
				preview: group.isPreview(current),
				sticky: group.isSticky(current),
				focused: dom.window.document.activeElement?.id,
			},
			{ preview: false, sticky: false, focused: tabId },
		);
		assert.deepEqual(changes, ['editorStateChanged']);
		group.pinEditor();
		assert.deepEqual(changes, ['editorStateChanged']);
		await editor.openEditor(next, { pinned: false });
		assert.deepEqual(group.inputs, [current, next]);
		const saved = editor.createState('kept-preview');
		await editor.applyState(saved, { preserveFocus: true });
		assert.deepEqual(
			editor.activeGroup.editors.map(state => ({ preview: state.isPreview, sticky: state.isSticky })),
			[
				{ preview: false, sticky: false },
				{ preview: true, sticky: false },
			],
		);
	} finally {
		dom.window.close();
	}
});

test('Editor tabs keep sticky editors in their own row across working-set restore', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	const first = input('C:\\project\\first.ts');
	const second = input('C:\\project\\second.ts');
	await editor.openEditor(first);
	await editor.openEditor(second);

	const stick = editor.domNode.querySelector<HTMLButtonElement>(
		'.ash-ordinary-editor-tabs-row .ash-tab:first-child .ash-tab-label',
	);
	assert.ok(stick);
	editor.activeGroup.stickEditor(first);
	assert.equal(editor.activeGroup.isSticky(first), true);
	assert.equal(editor.activeGroup.isPreview(first), false);
	assert.equal(editor.domNode.querySelectorAll('.ash-sticky-editor-tabs-row .ash-tab').length, 1);
	assert.equal(editor.domNode.querySelectorAll('.ash-ordinary-editor-tabs-row .ash-tab').length, 1);
	assert.equal(
		editor.domNode.querySelector('.ash-editor-title-control')?.getAttribute('style'),
		'--ash-editor-tab-rows: 2;',
	);

	const saved = editor.createState('sticky');
	await editor.applyState(saved, { preserveFocus: true });
	assert.equal(editor.activeGroup.isSticky(first), true);
	assert.equal(editor.domNode.querySelectorAll('.ash-sticky-editor-tabs-row .ash-tab').length, 1);

	const unstick = editor.domNode.querySelector<HTMLButtonElement>(
		'.ash-sticky-editor-tabs-row .ash-tab .ash-tab-label',
	);
	assert.ok(unstick);
	const unpin = editor.domNode.querySelector<HTMLButtonElement>(
		'.ash-sticky-editor-tabs-row .ash-tab-primary-action button',
	)!;
	assert.equal(unpin.getAttribute('aria-label'), 'Unpin');
	assert.equal(editor.domNode.querySelector('.ash-sticky-editor-tabs-row .ash-tab-close-action'), null);
	const activeBeforeUnpin = editor.activeGroup.activeInput;
	unpin.focus();
	unpin.click();
	assert.equal(editor.activeGroup.isSticky(first), false);
	assert.deepEqual(editor.activeGroup.inputs, [first, second]);
	assert.equal(editor.activeGroup.activeInput, activeBeforeUnpin);
	assert.equal(dom.window.document.activeElement?.id, unstick.id);
	assert.equal(editor.domNode.querySelectorAll('.ash-sticky-editor-tabs-row .ash-tab').length, 0);

	editor.dispose();
	dom.window.close();
});

test('EditorPart publishes stable editor identities and working-copy state changes', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const workingCopies: TestWorkingCopy[] = [];
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => {
			const workingCopy = new TestWorkingCopy(URI.file(`C:\\project\\state-${workingCopies.length}.ts`));
			workingCopies.push(workingCopy);
			return new TestEditorPane('stanza.editor.code', workingCopy);
		}),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	const events: string[] = [];
	editor.onDidChangeEditors(event => {
		events.push(event.kind === 'groupChanged' ? event.event.kind : event.kind);
	});
	const first = input('C:\\project\\first.ts');
	const second = input('C:\\project\\second.ts');
	await editor.openEditor(first);
	await editor.openEditor(second);
	const beforeDirty = editor.getEditorState();
	const identities = beforeDirty.groups[0]!.editors.map(candidate => candidate.instanceId);

	assert.equal(new Set(identities).size, 2);
	assert.equal(beforeDirty.activeEditor?.instanceId, identities[1]);
	workingCopies[0]!.markDirty();
	assert.equal(editor.getEditorState().groups[0]!.editors[0]!.isDirty, true);
	assert.deepEqual(events.slice(0, 4), [
		'editorOpened',
		'activeEditorChanged',
		'editorOpened',
		'activeEditorChanged',
	]);
	assert.equal(events.at(-1), 'editorStateChanged');

	editor.dispose();
	dom.window.close();
});

test('EditorPart tracks MRU editors and reopens with another pane', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('test.editor.default', '.ts', () => new TestEditorPane('test.editor.default')),
	);
	registry.registerEditorPane(
		descriptor('test.editor.alternate', '.ts', () => new TestEditorPane('test.editor.alternate')),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	const first = input('C:\\project\\first.ts');
	const second = input('C:\\project\\second.ts');
	await editor.openEditor(first);
	await editor.openEditor(second);

	assert.deepEqual(
		editor.editorsMru.map(candidate => candidate.editor),
		[second, first],
	);
	editor.activateEditorMru(1);
	assert.equal(editor.activeInput, first);
	assert.deepEqual(
		editor.editorsMru.map(candidate => candidate.editor),
		[first, second],
	);
	const instanceId = editor.getEditorState().activeEditor?.instanceId;

	assert.deepEqual(
		editor.getEditorPaneChoices().map(candidate => candidate.id),
		['test.editor.default', 'test.editor.alternate'],
	);
	await editor.reopenActiveEditorWith('test.editor.alternate');
	assert.equal(editor.activePane?.id, 'test.editor.alternate');
	assert.equal(editor.getEditorState().activeEditor?.instanceId, instanceId);
	const saved = JSON.parse(JSON.stringify(editor.createState('alternate-pane')));
	assert.equal(saved.groups[0].editors[0].paneId, 'test.editor.alternate');
	await editor.applyState('empty');
	await editor.applyState(saved);
	assert.equal(editor.activePane?.id, 'test.editor.alternate');
	assert.equal(editor.activeInput?.resource.toString(), first.resource.toString());

	editor.dispose();
	dom.window.close();
});

test('a modal applies options before focus and preserves a retained pane if preview options fail', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	const document = dom.window.document;
	using registry = new EditorPaneRegistry();
	const calls: string[] = [];
	class Page extends TestEditorPane {
		setOptions(): void {
			assert.ok(this.inputSignal);
			calls.push('options');
		}
		override setVisible(visible: boolean): void {
			if (visible) calls.push('visible');
			super.setVisible(visible);
		}
		override focus(): void { calls.push('focus'); }
	}
	const page = new Page('test.page');
	const failed = new class extends Page {
		override setOptions(): void { throw new Error('Invalid options'); }
	}('test.failed');
	using pages = registry.registerEditorPane(descriptor(page.id, '.page', () => page));
	using failures = registry.registerEditorPane(descriptor(failed.id, '.failed', () => failed));
	using editor = createEditorPart(document.body, { registry });
	const resource = input('/settings.page');
	const options = { modal: { retainOnOpen: true } };
	await editor.openEditor(resource, options, 'modalGroup');
	await editor.openEditor(resource, options, 'modalGroup');
	assert.deepEqual(calls, ['options', 'visible', 'focus', 'options', 'focus']);
	await assert.rejects(editor.openEditor(input('/replacement.failed'), { ignoreError: true }, 'modalGroup'), /Invalid options/);
	assert.equal(failed.disposed, true);
	assert.equal(editor.activePane, page);
	assert.equal(page.disposed, false);
	assert.equal(document.querySelectorAll('dialog[open] .ash-modal-editor-pane-host').length, 1);
});

test('a modal preview restores the retained page, title controls, size and focus without reopening the dialog', async () => {
	const dom = new JSDOM('<!doctype html><body><button>Workspace</button></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	const document = dom.window.document;
	const workspace = document.querySelector('button')!;
	using registry = new EditorPaneRegistry();
	class Page extends TestEditorPane {
		readonly showEditorTab = false;
		readonly toolbar = h(document, 'button');
		override getTitleControl(): HTMLElement { return this.toolbar; }
	}
	const page = new Page('test.page');
	using pages = registry.registerEditorPane(descriptor(page.id, '.page', () => page));
	using previews = registry.registerEditorPane(descriptor('test.preview', '.ts', () => new TestEditorPane('test.preview')));
	using editor = createEditorPart(document.body, { registry });
	const visibility: boolean[] = [];
	const closed: string[] = [];
	using listener = editor.onDidChangeModalVisibility(visible => visibility.push(visible));
	using changes = editor.onDidChangeEditors(event => {
		if (event.kind === 'modalEditorChanged' && event.closedEditor) closed.push(event.closedEditor.paneId);
	});
	using contextKeys = new ContextKeyService();
	using editorContexts = new EditorContextKeyController(contextKeys, editor, registry, undefined);
	const canMove = () => contextKeys.getValue('editorPartModalCanMoveToEditorArea');
	const settings = { ...input('/settings.page'), getModalEditorOptions: () => ({ canMoveToEditorArea: false }) };
	const preview = input('/preview.ts');
	const edit = input('/edit.ts');
	const options = { modal: { retainOnOpen: true, size: { width: 1024, height: 800 } } };
	workspace.focus();
	await editor.openEditor(settings, options, 'modalGroup');
	const dialog = document.querySelector('dialog')!;
	assert.equal(dialog.dataset.editorPaneId, page.id);
	assert.equal(canMove(), false);
	assert.equal(dialog.querySelector('.ash-modal-editor-close')?.getAttribute('role'), 'toolbar');
	page.toolbar.focus();
	await editor.openEditor(settings, { ...options, preserveFocus: true }, 'modalGroup');
	assert.equal(document.activeElement, page.toolbar, 'reapplying options keeps the same title control mounted');
	page.toolbar.blur(); // A pending action disables its trigger before the preview opens.
	const first = await editor.openEditor(preview, {}, 'modalGroup') as TestEditorPane;
	assert.equal(dialog.dataset.editorPaneId, first.id);
	assert.deepEqual(editor.modalEditors, [preview, settings]);
	assert.equal(canMove(), false);
	assert.equal(await editor.moveModalEditorTo(editor.activeGroup, () => assert.fail('A covered page must retain its preview')), false);
	assert.equal(page.visibilities.at(-1), false);
	assert.equal(page.disposed, false);
	assert.equal(page.toolbar.isConnected, false);
	assert.equal(dialog.style.getPropertyValue('--ash-modalEditor-width'), '');
	await editor.openEditor(edit, {}, 'modalGroup');
	assert.equal(first.disposed, true);
	assert.deepEqual(editor.modalEditors, [edit, settings]);
	assert.equal(await editor.closeEditor(edit), true);
	assert.equal(editor.activePane, page);
	assert.equal(dialog.dataset.editorPaneId, page.id);
	assert.equal(canMove(), false);
	assert.equal(page.visibilities.at(-1), true);
	assert.equal(document.activeElement, page.toolbar);
	assert.equal(dialog.style.getPropertyValue('--ash-modalEditor-width'), '1024px');
	assert.deepEqual(visibility, [true]);
	await editor.openEditor(preview, {}, 'modalGroup');
	assert.equal(await editor.openEditor(settings, options, 'modalGroup'), page);
	assert.equal(await editor.moveModalEditorTo(editor.activeGroup, () => assert.fail('A settings page cannot become a tab')), false);
	assert.equal(await editor.closeEditor(settings), true);
	assert.equal(document.activeElement, workspace);
	assert.deepEqual(visibility, [true, false]);
	assert.deepEqual(closed, ['test.preview', 'test.preview', 'test.preview']);
	assert.equal(page.disposed, true);
	assert.equal(dialog.querySelector('.ash-modal-editor-pane-host'), null);
	assert.equal(dialog.dataset.editorPaneId, undefined);
	await editor.openEditor(preview, {}, 'modalGroup');
	assert.equal(canMove(), true, 'a standalone preview can move to the editor area');
});

test('closing a modal page with an open preview checks both panes before disposing either', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	using registry = new EditorPaneRegistry();
	let canLeave = false;
	let canClosePreview = false;
	using pages = registry.registerEditorPane(descriptor('test.page', '.page', () => Object.assign(new TestEditorPane('test.page'), {
		showEditorTab: false, confirmClose: () => canLeave,
	})));
	using previews = registry.registerEditorPane(descriptor('test.preview', '.ts', () => Object.assign(new TestEditorPane('test.preview'), {
		confirmClose: () => canClosePreview,
	})));
	using editor = createEditorPart(dom.window.document.body, { registry });
	const settings = input('/settings.page');
	const preview = input('/preview.ts');
	const page = await editor.openEditor(settings, { modal: { retainOnOpen: true } }, 'modalGroup') as TestEditorPane;
	const child = await editor.openEditor(preview, {}, 'modalGroup') as TestEditorPane;
	assert.equal(await editor.closeEditor(settings), false);
	canClosePreview = true;
	assert.equal(await editor.closeAllEditors(), false);
	await assert.rejects(editor.openEditor(input('/document.ts')), CancellationError);
	assert.equal(page.disposed, false);
	assert.equal(child.disposed, false);
	assert.equal(editor.activePane, child);
	canLeave = true;
	assert.equal(await editor.closeAllEditors(), true);
	assert.equal(page.disposed, true);
	assert.equal(child.disposed, true);
	assert.equal(editor.isModalEditorVisible, false);
});

test('a modal pane that fails to create is disposed without hiding or clearing uninitialized controls', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using windowLifetime = toDisposable(() => dom.window.close());
	const registry = new EditorPaneRegistry();
	const cause = new Error('Pane creation failed');
	const pane = new class extends TestEditorPane {
		override create(): void { throw cause; }
		override clearInput(): void { assert.fail('The pane never received an input'); }
	}('test.editor.broken');
	using registration = registry.registerEditorPane(descriptor(pane.id, '.ts', () => pane));
	using editor = createEditorPart(dom.window.document.body, { registry });
	await assert.rejects(editor.openEditor(input('C:/project/broken.ts'), { ignoreError: true }, 'modalGroup'), error => error === cause);
	assert.deepEqual(pane.visibilities, []);
	assert.ok(pane.disposed);
	assert.equal(dom.window.document.querySelector('.ash-modal-editor-pane-host'), null);
});

test('EditorPart reveals a replacement pane inside the active modal editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domCleanup = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('test.editor.default', '.ts', () => new TestEditorPane('test.editor.default')));
	registry.registerEditorPane(descriptor('test.editor.alternate', '.ts', () => new TestEditorPane('test.editor.alternate')));
	using editor = createEditorPart(dom.window.document.body, { registry });
	const docked = input('C:/project/docked.ts');
	const modal = input('C:/project/modal.ts');
	await editor.openEditor(docked);
	await editor.openEditor(modal, {}, 'modalGroup');
	const closeButton = dom.window.document.querySelector<HTMLButtonElement>('.ash-modal-editor button')!;
	closeButton.focus();

	const replacement = await editor.reopenActiveEditorWith('test.editor.alternate', true) as TestEditorPane;

	assert.equal(editor.activeInput, modal);
	assert.equal(editor.activePane, replacement);
	assert.equal(replacement.id, 'test.editor.alternate');
	assert.equal(replacement.visibilities.at(-1), true);
	assert.ok(replacement.dimension);
	assert.equal(dom.window.document.activeElement, closeButton);
	assert.deepEqual(editor.activeGroup.inputs, [docked]);
});

test('EditorPart does not reopen discarded untitled template content', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('test.editor.default', '', () => new TestEditorPane('test.editor.default')));
	const editor = createEditorPart(dom.window.document.body, { registry });
	const template: IResourceEditorInput = {
		resource: URI.parse('untitled:/Untitled-1'),
		label: 'Untitled-1',
		initialText: 'template body',
	};
	using historyServices = createTestEditorServices(undefined, undefined, dom.window.document);
	historyServices.registerInstance(IEditorPart, editor);
	using history = historyServices.createInstance(HistoryService);
	await editor.openEditor(template);
	assert.equal(await editor.closeEditor(template), true);
	await history.reopenLastClosedEditor();
	assert.equal(editor.activeInput, undefined);
	editor.dispose();
	dom.window.close();
});

test('EditorPart refreshes the tab when an input changes its label and custom icon', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('test.editor.default', '', () => new TestEditorPane('test.editor.default')));
	const editor = createEditorPart(dom.window.document.body, { registry });
	using labelChanges = new Emitter<void>();
	let label = 'Untitled-1';
	let icon = URI.parse('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>');
	const untitled: IResourceEditorInput = {
		resource: URI.parse('untitled:/Untitled-1'),
		get label() {
			return label;
		},
		getIcon: () => icon,
		onDidChangeLabel: labelChanges.event,
	};
	await editor.openEditor(untitled);
	assert.equal(editor.domNode.querySelector<HTMLImageElement>('.ash-icon-label-image')?.src, icon.toString());
	label = 'Scratch';
	icon = URI.parse('data:image/png;base64,aWNvbg==');
	labelChanges.fire();
	assert.equal(editor.domNode.querySelector('.ash-tab .ash-icon-label-text')?.textContent, 'Scratch');
	assert.equal(editor.domNode.querySelector<HTMLImageElement>('.ash-icon-label-image')?.src, icon.toString());
	const workingSet = JSON.parse(JSON.stringify(editor.createState('custom-icon')));
	await editor.applyState('empty');
	await editor.applyState(workingSet);
	assert.equal(editor.domNode.querySelector<HTMLImageElement>('.ash-icon-label-image')?.src, icon.toString());
	editor.dispose();
	dom.window.close();
});

test('comparison labels update in every group, survive restoration and release listeners after the last close', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('stanza.editor.diff', '', () => new TestEditorPane('stanza.editor.diff')));
	using editor = createEditorPart(dom.window.document.body, { registry });
	using changes = new Emitter<void>();
	let name = 'Before';
	const original = {
		resource: URI.file('/project/before.txt'),
		get label() {
			return name;
		},
		onDidChangeLabel: changes.event,
	};
	using comparison = createDiffEditorInput(original, { resource: URI.file('/project/after.txt'), label: 'After' });
	try {
		await editor.openEditor(comparison);
		await editor.openEditor(comparison, {}, 'sideGroup');
		name = 'Renamed';
		changes.fire();
		assert.deepEqual(
			[...editor.domNode.querySelectorAll('.ash-tab-label .ash-icon-label-text')].map(label => label.textContent),
			['Renamed ↔ After', 'Renamed ↔ After'],
		);
		await editor.groups[0]!.closeEditor(comparison);
		name = 'Still open';
		changes.fire();
		assert.equal(editor.domNode.querySelector('.ash-tab .ash-icon-label-text')?.textContent, 'Still open ↔ After');
		const workingSet = JSON.parse(JSON.stringify(editor.createState('comparison-labels')));
		await editor.closeAllEditors();
		assert.equal(changes.hasListeners(), false);
		await editor.applyState(workingSet);
		assert.equal(editor.domNode.querySelector('.ash-tab .ash-icon-label-text')?.textContent, 'Still open ↔ After');
		assert.equal(changes.isDisposed, false);
	} finally {
		editor.dispose();
		dom.window.close();
	}
});

test('working-set restoration preserves the custom editor for an untitled JSON draft', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	using defaultRegistration = registry.registerEditorPane(
		descriptor('test.text', '.json', () => new TestEditorPane('test.text')),
	);
	using customRegistration = registry.registerEditorPane({
		id: 'test.theme',
		name: 'Theme Editor',
		canOpen: input => (input.editorId === 'test.theme' ? EditorPaneMatch.Default : EditorPaneMatch.Optional),
		create: () => new TestEditorPane('test.theme'),
	});
	using editor = createEditorPart(dom.window.document.body, { registry });
	const draft: IResourceEditorInput = {
		resource: URI.parse('untitled:/theme-test.json'),
		editorId: 'test.theme',
		languageId: 'jsonc',
		label: 'Theme Copy',
		initialText: '{"name":"Theme Copy"}',
	};
	try {
		await editor.openEditor(draft, { pinned: true });
		assert.equal(editor.activePane?.id, 'test.theme');
		const workingSet = JSON.parse(JSON.stringify(editor.createState('theme-draft')));
		await editor.applyState('empty');
		await editor.applyState(workingSet);
		assert.equal(editor.activePane?.id, 'test.theme');
		assert.deepEqual(editor.activeInput, draft);
		assert.equal(editor.activeGroup.inputs.length, 1);
	} finally {
		editor.dispose();
		dom.window.close();
	}
});

test('editor input snapshots reject malformed editor IDs and accept legacy inputs', () => {
	const registry = new EditorFactoryRegistry();
	const input = { resource: URI.file('/project/theme.json') };
	const snapshot = JSON.parse(JSON.stringify(registry.serialize(input)));
	assert.deepEqual(registry.deserialize(snapshot), input);
	snapshot.value.editorId = 42;
	assert.throws(() => registry.deserialize(snapshot), /editor ID must be a string/);
});

test('retired Arkdown file views restore as source without changing Chat Docs identity', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(descriptor('stanza.editor.code', '.md', () => new TestEditorPane('stanza.editor.code')));
		using editor = createEditorPart(dom.window.document.body, { registry });
		const serializers = new EditorFactoryRegistry();
		const initialText = '# Retained draft\n\nUnsaved content';
		const input = serializers.serialize({ resource: URI.parse('untitled:/retained.md'), editorId: 'ash.editor.markdown', languageId: 'markdown', initialText });
		const saved = { id: 'retired-arkdown', activeGroupIndex: 0, groups: [{ id: 1, size: 1, activeEditorIndex: 0, editors: [{ input, paneId: 'ash.editor.markdown', preview: false }] }] };
		await editor.applyState(saved);
		assert.equal(editor.activePane?.id, 'stanza.editor.code');
		assert.equal(editor.activeInput?.editorId, 'stanza.editor.code');
		assert.equal(editor.activeInput?.initialText, initialText);
		assert.equal(editor.createState('migrated').groups[0].editors[0].paneId, 'stanza.editor.code');
		assert.equal(saved.groups[0].editors[0].paneId, 'ash.editor.markdown');
		const docs = serializers.deserialize(serializers.serialize({ resource: URI.parse('untitled:/docs.md'), editorId: 'sessions.editor.docs', initialText }));
		assert.equal(docs.editorId, 'sessions.editor.docs');
		assert.equal(docs.initialText, initialText);
	} finally { dom.window.close(); }
});

test('editor input snapshots preserve semantic icon colors and reject malformed icons', () => {
	const registry = new EditorFactoryRegistry();
	const icon = { id: 'home', color: { id: 'editor.foreground' } };
	const input: IResourceEditorInput = { resource: URI.parse('ash-welcome:/welcome'), getIcon: () => icon };
	const snapshot = JSON.parse(JSON.stringify(registry.serialize(input)));
	assert.deepEqual(registry.deserialize(snapshot).getIcon?.(), icon);
	snapshot.value.icon = { id: 'home', color: 42 };
	assert.throws(() => registry.deserialize(snapshot), /icon color must be a string/);
});

test('EditorPart keeps MRU order across groups and removes closed editors', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('test.editor.default', '.ts', () => new TestEditorPane('test.editor.default')),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	const first = input('C:\\project\\first.ts');
	const second = input('C:\\project\\second.ts');

	await editor.openEditor(first);
	const firstEditor = editor.editorsMru[0]!;
	await editor.openEditor(second, {}, 'sideGroup');
	assert.deepEqual(
		editor.editorsMru.map(candidate => candidate.editor),
		[second, first],
	);

	editor.activateEditorIdentifier(firstEditor);
	assert.deepEqual(
		editor.editorsMru.map(candidate => candidate.editor),
		[first, second],
	);
	await editor.closeEditor(first);
	assert.deepEqual(
		editor.editorsMru.map(candidate => candidate.editor),
		[second],
	);

	editor.dispose();
	dom.window.close();
});

test('EditorPart persists JSON-safe pane view state in working sets', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const panes: TestViewStateEditorPane[] = [];
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => {
			const pane = new TestViewStateEditorPane('stanza.editor.code');
			panes.push(pane);
			return pane;
		}),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	const resourceInput = { ...input('C:\\project\\view-state.ts'), showBreadcrumbs: false };
	await editor.openEditor(resourceInput);
	panes[0]!.viewState = { cursorLine: 42, scrollTop: 320 };
	const saved = editor.createState('view-state');

	assert.deepEqual(saved.groups[0]!.editors[0]!.viewState, {
		typeId: 'test.textView',
		value: { cursorLine: 42, scrollTop: 320 },
	});
	await editor.applyState('empty', { preserveFocus: true });
	await editor.applyState(saved, { preserveFocus: true });
	assert.deepEqual(panes[1]!.restoredViewState, { cursorLine: 42, scrollTop: 320 });
	assert.equal(editor.activeInput?.showBreadcrumbs, false);
	assert.equal(editor.domNode.querySelector<HTMLElement>('.ash-editor-breadcrumbs')?.hidden, true);

	editor.dispose();
	dom.window.close();
});

test('EditorPart registers and releases focusable breadcrumbs for its group', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
	);
	const breadcrumbs = new BreadcrumbsService();
	const editor = createEditorPart(dom.window.document.body, {
		registry,
		breadcrumbsService: breadcrumbs,
		showBreadcrumbPicker: () => { },
	});
	const group = editor.activeGroup;
	const control = breadcrumbs.getWidget(group.id);
	assert.ok(control);
	assert.equal(control.focus(), false);
	await editor.openEditor(input('C:/project/folder/breadcrumb.ts'));
	assert.equal(control.focus(), true);
	assert.equal(dom.window.document.activeElement?.textContent, 'breadcrumb.ts');
	await editor.closeAllEditors({ skipConfirmation: true });
	assert.equal(control.focus(), false);
	editor.dispose();
	assert.equal(breadcrumbs.getWidget(group.id), undefined);
	dom.window.close();
});

test('EditorPart diff breadcrumbs show the modified path without opening ordinary files from the comparison', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('stanza.editor.diff', '', () => new TestEditorPane('stanza.editor.diff')),
		);
		using services = createTestEditorServices(undefined, undefined, dom.window.document);
		const workspace = services.get(IWorkspaceContextService) as TestWorkspaceService;
		workspace.updateWorkspace({
			id: 'breadcrumbs',
			folders: [{ id: 'project', name: 'Project', uri: URI.file('/project'), index: 0 }],
		});
		const breadcrumbs = new BreadcrumbsService();
		const selected: string[] = [];
		using editor = registerTestComponentServices(services).createInstance(EditorPart, dom.window.document.body, {
			registry,
			breadcrumbsService: breadcrumbs,
			showBreadcrumbPicker: element => {
				selected.push(element.uri.toString());
			},
		} satisfies IEditorPartOptions);
		const modified = input('/project/src/new name.ts');
		using comparison = createDiffEditorInput(input('/old-project/old.ts'), modified, 'Renamed file');
		await editor.openEditor(comparison, { pinned: true });
		const navigation = editor.domNode.querySelector<HTMLElement>('.ash-editor-breadcrumbs')!;
		assert.deepEqual(
			[...navigation.querySelectorAll('.ash-breadcrumb-item')].map(element => element.textContent),
			['src', 'new name.ts'],
		);
		assert.equal(navigation.title, '/old-project/old.ts → /project/src/new name.ts');
		assert.equal(breadcrumbs.getWidget(editor.activeGroup.id)?.focus(), false);
		const current = navigation.querySelector<HTMLButtonElement>('.ash-breadcrumb-item.current')!;
		assert.equal(current.textContent, 'new name.ts');
		assert.equal(current.disabled, true);
		current.click();
		assert.deepEqual(selected, []);
		assert.equal(editor.activeInput, comparison);
		assert.equal(editor.activeGroup.inputs.length, 1);

		await editor.openEditor(input('/project/ordinary.ts'));
		assert.deepEqual(
			[...navigation.querySelectorAll('.ash-breadcrumb-item')].map(element => element.textContent),
			['ordinary.ts'],
		);
		await editor.closeAllEditors({ skipConfirmation: true });
		assert.equal(navigation.hidden, true);
	} finally {
		dom.window.close();
	}
});

test('HistoryService navigates backward and forward through opened editors', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('ash.test.history', '.ts', () => new TestEditorPane('ash.test.history')));
	const editor = createEditorPart(dom.window.document.body, { registry });
	using historyServices = createTestEditorServices(undefined, undefined, dom.window.document);
	const contextKeys = historyServices.get(IContextKeyService);
	historyServices.registerInstance(IEditorPart, editor);
	const history = historyServices.createInstance(HistoryService);
	const first = input('C:\\project\\first.ts');
	const second = input('C:\\project\\second.ts');
	const third = input('C:\\project\\third.ts');
	await editor.openEditor(first, { pinned: true });
	await editor.openEditor(second, { pinned: true });
	await editor.openEditor(third, { pinned: true });
	assert.equal(contextKeys.getValue('canNavigateBack'), true);
	assert.equal(contextKeys.getValue('canNavigateForward'), false);
	await history.goBack();
	assert.equal(editor.activeInput?.resource.toString(), second.resource.toString());
	await history.goBack();
	assert.equal(editor.activeInput?.resource.toString(), first.resource.toString());
	assert.equal(contextKeys.getValue('canNavigateBack'), false);
	assert.equal(contextKeys.getValue('canNavigateForward'), true);
	await history.goForward();
	assert.equal(editor.activeInput?.resource.toString(), second.resource.toString());
	await editor.openEditor(input('C:\\project\\new.ts'), { pinned: true });
	assert.equal(contextKeys.getValue('canNavigateForward'), false);
	history.dispose();
	editor.dispose();
	dom.window.close();
});

test('HistoryService excludes configured resources and updates navigation when rules change', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		registry.registerEditorPane(
			descriptor('ash.test.historyRules', '.ts', () => new TestEditorPane('ash.test.historyRules')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		using contextKeys = new ContextKeyService();
		using workspace = new TestWorkspaceService({ id: 'history', uri: URI.file('C:/project') });
		using configuration = new InMemoryConfigurationService();
		using historyServices = createTestEditorServices(undefined, undefined, dom.window.document);
		using history = new HistoryService(
			editor,
			contextKeys,
			configuration,
			workspace,
			historyServices.get(IStorageService),
		);
		const first = input('C:/project/first.ts');
		const excluded = input('C:/project/excluded.ts');
		const third = input('C:/project/third.ts');
		await configuration.updateValue('files.exclude', { '**/excluded.ts': true });
		await editor.openEditor(first, { pinned: true });
		await editor.openEditor(excluded, { pinned: true });
		assert.equal(contextKeys.getValue('canNavigateBack'), true);
		await history.goBack();
		assert.equal(editor.activeInput, first);
		await editor.openEditor(third, { pinned: true });
		await configuration.updateValue('search.exclude', { '**/third.ts': true });
		await history.goBack();
		assert.equal(editor.activeInput, first);
		assert.equal(contextKeys.getValue('canNavigateBack'), false);
		await configuration.updateValue('search.exclude', { '**/excluded.ts': false });
		await editor.openEditor(excluded, { pinned: true });
		await history.goBack();
		assert.equal(editor.activeInput, first);
		await history.goForward();
		assert.equal(editor.activeInput, excluded);
	} finally {
		dom.window.close();
	}
});

test('HistoryService restores cursor, edit, and navigation locations', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	let pane: TestSelectionPane | undefined;
	registry.registerEditorPane(
		descriptor(
			'ash.test.selectionHistory',
			'.ts',
			() => (pane = new TestSelectionPane('ash.test.selectionHistory')),
		),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	using historyServices = createTestEditorServices(undefined, undefined, dom.window.document);
	const contextKeys = historyServices.get(IContextKeyService);
	historyServices.registerInstance(IEditorPart, editor);
	const history = historyServices.createInstance(HistoryService);
	await editor.openEditor(input('C:\\project\\locations.ts'), { pinned: true });
	assert.ok(pane);
	using services = new InstantiationService();
	services.registerInstance(IHistoryService, history);
	using commands = new CommandService(services);

	const activePane = pane;
	activePane.setPosition(20, EditorPaneSelectionChangeReason.USER);
	activePane.setPosition(40, EditorPaneSelectionChangeReason.USER);
	await history.goBack();
	assert.equal(activePane.getSelection()?.startLineNumber, 20);
	await history.goBack();
	assert.equal(activePane.getSelection()?.startLineNumber, 1);
	await history.goForward();
	assert.equal(activePane.getSelection()?.startLineNumber, 20);
	assert.equal(activePane.lastRestoreSource, TextEditorSelectionSource.PROGRAMMATIC);

	activePane.setPosition(35, EditorPaneSelectionChangeReason.EDIT);
	activePane.setPosition(50, EditorPaneSelectionChangeReason.EDIT);
	activePane.setPosition(70, EditorPaneSelectionChangeReason.USER);
	assert.equal(contextKeys.getValue('canNavigateBackInEditLocations'), true);
	await commands.executeCommand('workbench.action.navigateBackInEditLocations');
	assert.equal(activePane.getSelection()?.startLineNumber, 50);
	await history.goBack(GoFilter.EDITS);
	assert.equal(activePane.getSelection()?.startLineNumber, 35);
	await commands.executeCommand('workbench.action.navigateForwardInEditLocations');
	assert.equal(activePane.getSelection()?.startLineNumber, 50);
	await history.goBack(GoFilter.EDITS);
	activePane.setPosition(36, EditorPaneSelectionChangeReason.EDIT);
	assert.equal(contextKeys.getValue('canNavigateForwardInEditLocations'), false);

	activePane.setPosition(55, EditorPaneSelectionChangeReason.USER);
	activePane.setPosition(80, EditorPaneSelectionChangeReason.JUMP);
	assert.equal(contextKeys.getValue('canNavigateBackInNavigationLocations'), true);
	await commands.executeCommand('workbench.action.navigateBackInNavigationLocations');
	assert.equal(activePane.getSelection()?.startLineNumber, 55);
	await commands.executeCommand('workbench.action.navigateForwardInNavigationLocations');
	assert.equal(activePane.getSelection()?.startLineNumber, 80);
	const nextPane = await editor.openEditor(input('C:\\project\\jump-target.ts'), {
		pinned: true,
		selection: new Range(12, 3, 12, 3),
		selectionSource: TextEditorSelectionSource.JUMP,
	});
	assert.ok(nextPane instanceof TestSelectionPane);
	assert.equal(nextPane.getSelection()?.startLineNumber, 12);
	await history.goBack(GoFilter.NAVIGATION);
	assert.equal(editor.activePane, activePane);
	assert.equal(activePane.getSelection()?.startLineNumber, 80);
	await history.goForward(GoFilter.NAVIGATION);
	assert.equal(editor.activePane, nextPane);
	assert.equal(nextPane.getSelection()?.startLineNumber, 12);

	history.dispose();
	editor.dispose();
	dom.window.close();
});

test('modal editors apply the requested selection when opening and reopening a resource', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	try {
		const registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('stanza.editor.code', '.toml', () => new TestSelectionPane('stanza.editor.code')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		const resource = input('/workspace/hooks.toml');
		const program = new Range(9, 12, 9, 16);
		const pane = await editor.openEditor(resource, { selection: program }, 'modalGroup');
		assert.ok(pane instanceof TestSelectionPane);
		assert.deepEqual(pane.getSelection(), program);
		assert.equal(pane.lastRestoreSource, TextEditorSelectionSource.NAVIGATION);
		const args = new Range(10, 9, 10, 9);
		assert.equal(await editor.openEditor(resource, { selection: args, selectionSource: TextEditorSelectionSource.JUMP }, 'modalGroup'), pane);
		assert.deepEqual(pane.getSelection(), args);
		assert.equal(pane.lastRestoreSource, TextEditorSelectionSource.JUMP);
	} finally {
		dom.window.close();
	}
});

test('singleton canvases reveal their original group and cannot create an empty split', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		dom.window.document.body.append(editor.domNode);
		editor.layout({ width: 960, height: 640 });
		const canvas = { ...input('/project/canvas.ts'), capabilities: EditorInputCapabilities.Singleton };
		const pane = await editor.openEditor(canvas);
		const original = editor.activeGroup;
		await editor.splitEditors(original.id, [canvas], Direction.Right);
		assert.equal(editor.groups.length, 1);
		const other = editor.addGroup(original.id, GroupDirection.RIGHT);
		editor.activateGroup(other.id);
		assert.equal(await editor.openEditor(canvas, {}, { groupId: other.id }), pane);
		assert.equal(editor.activeGroup, original);
		assert.deepEqual(other.inputs, []);
		assert.deepEqual(original.inputs, [canvas]);
	} finally {
		dom.window.close();
	}
});

for (const anotherWindow of [false, true]) test(`a materialized Chat input reveals its original pane from another ${anotherWindow ? 'window' : 'group'}`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor(ChatEditorInput.EditorID, '', () => new TestEditorPane(ChatEditorInput.EditorID)),
		);
		using main = createEditorPart(dom.window.document.body, { registry });
		using windows = new TestAuxiliaryWindowService();
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'chat-identity', flushInterval: 0 });
		using parts = createEditorParts(main, windows, container => createAuxiliaryPart(container, registry), {
			onDidChangeScreenReaderOptimized: Event.None, isScreenReaderOptimized: () => false,
		} as unknown as IAccessibilityService, storage);
		using draft = new ChatEditorInput('untitled:draft', 'Draft');
		const pane = await parts.openEditor(draft, { pinned: true });
		const original = main.activeGroup;
		const closeHandler = draft.closeHandler = { showConfirm: () => false, confirm: async () => ConfirmResult.DONT_SAVE };
		draft.updateSession('session:created', 'Created');
		const other = anotherWindow
			? (await parts.createAuxiliaryEditorPart()).activeGroup
			: main.addGroup(original.id, GroupDirection.RIGHT);
		if (!anotherWindow) main.activateGroup(other.id);
		using historyInput = new ChatEditorInput('session:created', 'Created');
		assert.equal(await parts.openEditor(historyInput, { pinned: true }), pane);
		assert.equal(parts.activePart, main);
		assert.equal(main.activeGroup, original);
		assert.deepEqual(original.inputs, [draft]);
		assert.deepEqual(other.inputs, []);
		assert.equal(draft.closeHandler, closeHandler);
		draft.updateSession('session:created', 'Renamed live chat');
		assert.equal(original.domNode.querySelector('[role=tab]')?.getAttribute('aria-label'), 'Renamed live chat');
	} finally {
		dom.window.close();
	}
});

test('tab split commands copy multiple inactive tabs beside their source group', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry });
		using services = new InstantiationService();
		services.registerInstance(IEditorPart, editor);
		registerEditorGroupsService(services, editor);
		using commands = new CommandService(services);
		dom.window.document.body.append(editor.domNode);
		editor.layout({ width: 960, height: 640 });
		const first = input('/project/first.ts');
		const second = input('/project/second.ts');
		const active = input('/project/active.ts');
		await editor.openEditor(first);
		await editor.openEditor(second);
		await editor.openEditor(active);
		const source = editor.activeGroup;
		const tabs = source.domNode.querySelectorAll<HTMLElement>('[role="tab"]');
		tabs[0]!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		tabs[1]!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, metaKey: true, ctrlKey: true }));
		assert.deepEqual(source.selectedInputs, [first, second]);
		await commands.executeCommand('workbench.action.splitEditorLeft', { groupId: source.id, editorIndex: 0 });
		assert.deepEqual(
			editor.groups.map(group => group.inputs),
			[
				[first, second, active],
				[first, second],
			],
		);
		assert.equal(editor.activeGroup.activeInput, second);
		assert.equal(editor.activeGroup.isPreview(first), false);
		assert.equal(editor.activeGroup.isPreview(second), false);
		const sourceBounds = source.domNode.parentElement!.style.left;
		const copiedBounds = editor.activeGroup.domNode.parentElement!.style.left;
		assert.ok(parseFloat(copiedBounds) < parseFloat(sourceBounds));
	} finally {
		dom.window.close();
	}
});

test('EditorPart restores nested horizontal and vertical Grid layouts', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	editor.layout({ width: 960, height: 640 });
	await editor.openEditor(input('C:\\project\\left.ts'));
	await editor.splitActiveGroupHorizontal();
	await editor.openEditor(input('C:\\project\\top-right.ts'));
	await editor.splitActiveGroupVertical();
	await editor.openEditor(input('C:\\project\\bottom-right.ts'));
	assert.equal(editor.domNode.querySelectorAll('.ash-split-view-separator-border').length, 2);
	const saved = editor.createState('nested-grid');

	assert.equal(saved.layout?.root.type, 'branch');
	assert.equal(saved.layout?.orientation, Orientation.HORIZONTAL);
	assert.equal(saved.layout.root.data[1]?.type, 'branch');
	const groupIds = saved.groups.map(group => group.id);

	await editor.applyState('empty', { preserveFocus: true });
	await editor.applyState(saved, { preserveFocus: true });
	assert.deepEqual(
		editor.groups.map(group => group.id),
		groupIds,
	);
	assert.equal(editor.domNode.querySelectorAll('.ash-split-view-separator-border').length, 2);
	const restored = editor.createState('nested-grid-restored');
	assert.deepEqual(restored.layout, saved.layout);

	const oldNode = (node: import('../../editorPart.js').EditorLayoutNode, orientation: number): unknown =>
		node.type === 'leaf' ? { ...node, visible: node.visible !== false, priority: 0 } :
			{ type: 'branch', priority: 0, orientation, size: node.size, children: node.data.map(child => oldNode(child, 1 - orientation)) };
	const legacy = JSON.parse(
		JSON.stringify({ ...saved, layout: oldNode(saved.layout.root, saved.layout.orientation) }, (key, value) =>
			(key === 'id' || key === 'groupId') && typeof value === 'number' ? `legacy-${value}`
				: key === 'orientation' ? value === Orientation.VERTICAL ? 'vertical' : 'horizontal'
					: key === 'priority' ? ['normal', 'low', 'high'][value] : value,
		),
	) as typeof saved;
	await editor.applyState(legacy, { preserveFocus: true });
	const migrated = editor.createState('migrated');
	assert.ok(migrated.groups.every(group => typeof group.id === 'number'));
	assert.equal(new Set(migrated.groups.map(group => group.id)).size, 3);
	assert.deepEqual(
		migrated.groups.map(group => group.editors),
		saved.groups.map(group => group.editors),
	);
	assert.equal(editor.domNode.querySelectorAll('.ash-split-view-separator-border').length, 2);
	await editor.applyState(migrated, { preserveFocus: true });
	assert.deepEqual(editor.createState('round-trip').layout, migrated.layout);

	editor.dispose();
	dom.window.close();
});

test('EditorPart validates Grid layouts before closing current editors', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	const current = input('C:\\project\\safe.ts');
	await editor.openEditor(current);
	const saved = editor.createState('safe');
	const invalid = {
		...saved,
		layout: { ...saved.layout, root: { ...saved.layout!.root, data: [{ type: 'leaf', size: 1, data: { groupId: -1 } }] } },
	} as typeof saved;

	await assert.rejects(editor.applyState(invalid), /Editor Grid/);
	assert.equal(editor.activeInput, current);

	editor.dispose();
	dom.window.close();
});

test('Diff title menu follows each group and updates layout and whitespace checks from settings', async () => {
	const {
		SET_DIFF_VIEW_MODE_INLINE,
		SET_DIFF_VIEW_MODE_SIDE_BY_SIDE,
		SET_DIFF_VIEW_MODE_AUTOMATIC,
		TOGGLE_DIFF_IGNORE_TRIM_WHITESPACE,
		DIFF_SWAP_SIDES,
	} = await import('../../diffEditorCommands.js');
	const { DIFF_EDITOR_ID } = await import('../../../../../common/editor/diffEditorInput.js');
	const { IDiffEditorCommandsService } = await import('../../diffEditorCommandsService.js');
	const dom = new JSDOM('<!doctype html><body></body>');
	using contexts = new ContextKeyService();
	using services = new InstantiationService();
	using commands = new CommandService(services);
	const configuration = new InMemoryConfigurationService();
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor(DIFF_EDITOR_ID, '.diff', () => new TestEditorPane(DIFF_EDITOR_ID)));
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
	);
	const menus = new MenuService(commands, contexts);
	let overflow: readonly import('../../../../../../base/common/actions.js').IAction[] = [];
	using editor = createEditorPart(dom.window.document.body, {
		registry,
		configurationService: configuration,
		contextKeyService: contexts,
		titleActions: {
			menuService: menus,
			contextMenuProvider: {
				showContextMenu: delegate => {
					overflow = delegate.getActions();
					delegate.onHide?.(false);
				},
			},
		},
	});
	await editor.openEditor(input('/review.diff'));
	const review = editor.activeGroup;
	using reviewContext = contexts.createScoped(
		review.domNode.querySelector<HTMLElement>('.ash-editor-title-actions')!,
	);
	const diffActions = () =>
		menus
			.getMenuActions(MenuId.EditorTitle, reviewContext, { arg: { groupId: review.id } })
			.find(([group]) => group === '1_diff')![1];
	const whitespaceButton = () => review.domNode.querySelector<HTMLButtonElement>(`[data-action-id="${TOGGLE_DIFF_IGNORE_TRIM_WHITESPACE}"] button`)!;
	const layoutActions = () =>
		menus.getMenuActions(MenuId.DiffEditorViewSubmenu, reviewContext).flatMap(([, actions]) => actions);
	const checkedLayout = () =>
		layoutActions()
			.filter(action => action.checked)
			.map(action => action.id);
	const expectedIds = [SET_DIFF_VIEW_MODE_INLINE, SET_DIFF_VIEW_MODE_SIDE_BY_SIDE, SET_DIFF_VIEW_MODE_AUTOMATIC];
	assert.deepEqual(
		layoutActions().map(action => action.id),
		expectedIds,
	);
	assert.deepEqual(
		diffActions().map(action => action.id),
		[`submenu.${MenuId.DiffEditorViewSubmenu.id}`, DIFF_SWAP_SIDES],
	);
	assert.deepEqual(checkedLayout(), [SET_DIFF_VIEW_MODE_AUTOMATIC]);
	assert.ok(whitespaceButton());
	assert.equal(whitespaceButton().getAttribute('aria-pressed'), 'false');
	review.domNode.querySelector<HTMLButtonElement>('[data-action-id="ash.toolbar.moreActions"] button')!.click();
	assert.deepEqual(
		overflow
			.filter(action => action.id !== 'separator')
			.slice(0, 2)
			.map(action => action.id),
		diffActions().map(action => action.id),
	);
	assert.equal(overflow.some(action => action.id === TOGGLE_DIFF_IGNORE_TRIM_WHITESPACE), false);
	await configuration.updateValue('diffEditor.renderSideBySide', false);
	assert.deepEqual(checkedLayout(), [SET_DIFF_VIEW_MODE_INLINE]);
	await configuration.updateValue('diffEditor.renderSideBySide', true);
	await configuration.updateValue('diffEditor.useInlineViewWhenSpaceIsLimited', false);
	assert.deepEqual(checkedLayout(), [SET_DIFF_VIEW_MODE_SIDE_BY_SIDE]);
	await configuration.updateValue('diffEditor.ignoreTrimWhitespace', false);
	assert.equal(whitespaceButton().getAttribute('aria-pressed'), 'true');
	await configuration.updateValue('diffEditor.useInlineViewWhenSpaceIsLimited', true);
	assert.deepEqual(checkedLayout(), [SET_DIFF_VIEW_MODE_AUTOMATIC]);
	await editor.splitActiveGroupHorizontal();
	await editor.openEditor(input('/code.ts'), { pinned: true });
	const code = editor.activeGroup;
	using codeContext = contexts.createScoped(
		code.domNode.querySelector<HTMLElement>('.ash-editor-title-actions')!,
	);
	assert.equal(
		menus.getMenuActions(MenuId.EditorTitle, codeContext).some(([group]) => group === '1_diff'),
		false,
	);
	assert.equal(code.domNode.querySelector(`[data-action-id="${TOGGLE_DIFF_IGNORE_TRIM_WHITESPACE}"]`), null);
	assert.equal(diffActions().length, 2);
	const invoked: unknown[] = [];
	services.registerInstance(IEditorPart, editor);
	registerEditorGroupsService(services, editor);
	services.registerInstance(IDiffEditorCommandsService, {
		setViewMode: async (mode: string) => {
			invoked.push({ group: editor.activeGroup.id, mode });
		},
		toggleDiffIgnoreTrimWhitespace: async () => {
			invoked.push({ group: editor.activeGroup.id, operation: 'whitespace' });
		},
	} as never);
	const whitespaceExecuted = new DeferredPromise<void>();
	using whitespaceListener = commands.onDidExecuteCommand(event => {
		if (event.commandId === TOGGLE_DIFF_IGNORE_TRIM_WHITESPACE) void whitespaceExecuted.complete();
	});
	whitespaceButton().click();
	await whitespaceExecuted.p;
	assert.deepEqual(invoked, [{ group: review.id, operation: 'whitespace' }]);
	assert.equal(editor.activeGroup, review);
	editor.activateGroup(code.id);
	const submenu = diffActions()[0] as import('../../../../../../base/common/actions.js').SubmenuAction;
	await submenu.actions.find(action => action.id === SET_DIFF_VIEW_MODE_INLINE)!.run();
	assert.deepEqual(invoked, [{ group: review.id, operation: 'whitespace' }, { group: review.id, mode: 'inline' }]);
	dom.window.close();
});

test('Editor title toolbar splits the active group and owns More Actions', async () => {
	const [{ MenuService }, { ContextKeyService }, { InstantiationService }, { CommandService }] = await Promise.all([
		import('../../../../../../platform/actions/common/menuService.js'),
		import('../../../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../../../workbench/services/commands/common/commandService.js'),
	]);
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const panes: TestEditorPane[] = [];
	registry.registerEditorPane(descriptor('stanza.editor.code', '.ts', () => trackPane(panes, 'stanza.editor.code')));
	const services = new InstantiationService();
	using contextKeys = new ContextKeyService();
	using commands = new CommandService(services);
	services.registerInstance(IConfigurationService, new InMemoryConfigurationService());
	const menus = new MenuService(commands, contextKeys);
	const editor = createEditorPart(dom.window.document.body, {
		registry,
		contextKeyService: contextKeys,
		titleActions: { menuService: menus, contextMenuProvider: { showContextMenu() { } } },
	});
	services.registerInstance(IEditorPart, editor);
	registerEditorGroupsService(services, editor);
	dom.window.document.body.append(editor.domNode);
	const activeInput = input('C:\\project\\main.ts');
	await editor.openEditor(activeInput);
	assert.equal(
		contextKeys.getContext(editor.activeGroup.domNode).getValue(ActiveEditorContext.key),
		'stanza.editor.code',
	);
	editor.layout({ width: 800, height: 600 });

	const toolbar = editor.domNode.querySelector('.ash-editor-title-actions > .ash-toolbar');
	assert.deepEqual(
		[...(toolbar?.querySelectorAll<HTMLElement>('[data-action-id]') ?? [])].map(item => item.dataset.actionId),
		[SPLIT_EDITOR, 'ash.toolbar.moreActions'],
	);
	assert.deepEqual(
		[...(toolbar?.querySelectorAll<HTMLButtonElement>('button') ?? [])].map(button => button.getAttribute('aria-label')),
		['Split Right', 'More Actions'],
	);

	toolbar?.querySelector<HTMLButtonElement>(`[data-action-id="${SPLIT_EDITOR}"] button`)?.click();
	await nextTask();

	assert.equal(editor.groups.length, 2);
	assert.equal(editor.activeGroup, editor.groups[1]);
	assert.deepEqual(
		editor.groups.map(group => group.inputs),
		[[activeInput], [activeInput]],
	);
	assert.equal(editor.domNode.querySelectorAll(':scope .ash-split-view > .ash-split-view-pane').length, 2);
	assert.equal(editor.domNode.querySelectorAll(':scope .ash-split-view > .ash-sash').length, 1);
	assert.deepEqual(
		panes.map(pane => pane.dimension),
		[
			{ width: 400, height: 543 },
			{ width: 400, height: 543 },
		],
	);

	editor.dispose();
	dom.window.close();
});

test('EditorPart preserves working tabs and opens a failure in its own tab', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const panes: TestEditorPane[] = [];
	registry.registerEditorPane(descriptor('ash.editor.working', '.ok', () => trackPane(panes, 'ash.editor.working')));
	registry.registerEditorPane(
		descriptor('ash.editor.failing', '.bad', () => {
			const pane = trackPane(panes, 'ash.editor.failing');
			pane.inputError = new Error('Unable to load input');
			return pane;
		}),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	dom.window.document.body.append(editor.domNode);
	const workingInput = input('C:\\project\\document.ok');
	const workingPane = await editor.openEditor(workingInput);

	const failedInput = input('C:\\project\\document.bad');
	await editor.openEditor(failedInput);
	assert.equal(editor.activePane?.id, 'workbench.editor.openError');
	assert.equal(editor.activeInput, failedInput);
	assert.deepEqual(editor.activeGroup.inputs, [workingInput, failedInput]);
	editor.activateEditor(workingInput);
	assert.equal(editor.activePane, workingPane);
	assert.equal(panes[1]?.disposed, true);

	editor.dispose();
	dom.window.close();
});

test('window editor context keys follow group switching, close and History reopening', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domCleanup = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	using services = createTestEditorServices(undefined, undefined, dom.window.document);
	const contextKeys = services.get(IContextKeyService);
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('ash.test.windowContexts', '.ts', () => new TestEditorPane('ash.test.windowContexts')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry, contextKeyService: contextKeys }, services);
	using editors = new EditorService(editor);
	services.registerInstance(IEditorPart, editor);
	using history = services.createInstance(HistoryService);
	using bindings = new WorkbenchEditorContextKeysHandler(contextKeys, editor, editors);
	const state = () => ({
		empty: contextKeys.getValue('activeEditorGroupEmpty'),
		index: contextKeys.getValue('activeEditorGroupIndex'),
		last: contextKeys.getValue('activeEditorGroupLast'),
		multiple: contextKeys.getValue('multipleEditorGroups'),
		visible: contextKeys.getValue('editorIsOpen'),
	});
	assert.deepEqual(state(), { empty: true, index: 1, last: true, multiple: false, visible: false });
	const first = input('C:/project/first-context.ts');
	const second = input('C:/project/second-context.ts');
	const firstGroup = editor.activeGroup;
	await firstGroup.openEditor(first, { pinned: true });
	const secondGroup = editor.addGroup(firstGroup.id, GroupDirection.RIGHT);
	await secondGroup.openEditor(second, { pinned: true });
	editor.activateGroup(secondGroup.id);
	assert.deepEqual(state(), { empty: false, index: 2, last: true, multiple: true, visible: true });
	editor.activateGroup(firstGroup.id);
	assert.deepEqual(state(), { empty: false, index: 1, last: false, multiple: true, visible: true });
	await firstGroup.closeEditor(first);
	assert.equal(contextKeys.getValue('editorIsOpen'), true);
	await secondGroup.closeEditor(second);
	assert.deepEqual({ empty: state().empty, visible: state().visible }, { empty: true, visible: false });
	await history.reopenLastClosedEditor();
	assert.equal(editor.activeInput?.resource.toString(), second.resource.toString());
	assert.deepEqual({ empty: state().empty, visible: state().visible }, { empty: false, visible: true });
	await editor.closeAllEditors({ skipConfirmation: true });
	assert.deepEqual({ empty: state().empty, visible: state().visible }, { empty: true, visible: false });
});

test('window editor context keys exclude hidden groups and include a visible modal editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domCleanup = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	using contextKeys = new ContextKeyService();
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('ash.test.visibleContexts', '.ts', () => new TestEditorPane('ash.test.visibleContexts')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry, contextKeyService: contextKeys });
	using editors = new EditorService(editor);
	using bindings = new WorkbenchEditorContextKeysHandler(contextKeys, editor, editors);
	const documents = editor.activeGroup;
	const document = input('C:/project/document-context.ts');
	await documents.openEditor(document, { pinned: true });
	const pages = editor.addGroup(documents.id, GroupDirection.RIGHT);
	await pages.openEditor(input('C:/project/retained-page-context.ts'), { pinned: true });
	editor.setGroupVisible(pages.id, false);
	editor.activateGroup(documents.id);
	await documents.closeEditor(document);
	assert.deepEqual(
		{
			retained: pages.inputs.length,
			visible: editors.visibleEditors.length,
			context: contextKeys.getValue('editorIsOpen'),
		},
		{ retained: 1, visible: 0, context: false },
	);
	editor.setGroupVisible(pages.id, true);
	assert.equal(contextKeys.getValue('editorIsOpen'), true);
	editor.activateGroup(pages.id);
	assert.equal(contextKeys.getValue('activeEditorGroupEmpty'), false);
	editor.setGroupVisible(pages.id, false);
	const modal = input('C:/project/modal-context.ts');
	await editor.openEditor(modal, {}, 'modalGroup');
	assert.deepEqual(
		{ visible: editors.visibleEditors, context: contextKeys.getValue('editorIsOpen') },
		{ visible: [modal], context: true },
	);
	await editor.closeEditor(modal);
	assert.deepEqual(
		{ visible: editors.visibleEditors, context: contextKeys.getValue('editorIsOpen') },
		{ visible: [], context: false },
	);
});

test('window editor context keys release subscriptions and pending readiness on disposal', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domCleanup = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	using contextKeys = new ContextKeyService();
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('ash.test.disposedContexts', '.ts', () => new TestEditorPane('ash.test.disposedContexts')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry, contextKeyService: contextKeys });
	using editors = new EditorService(editor);
	const file = input('C:/project/disposed-context.ts');
	await editor.openEditor(file, { pinned: true });
	const bindings = new WorkbenchEditorContextKeysHandler(contextKeys, editor, editors);
	assert.equal(contextKeys.getValue('editorIsOpen'), true);
	bindings.dispose();
	const keys = [
		'activeEditorGroupEmpty',
		'activeEditorGroupIndex',
		'activeEditorGroupLast',
		'multipleEditorGroups',
		'editorIsOpen',
	];
	const changes: string[][] = [];
	using listener = contextKeys.onDidChangeContext(event => {
		const changed = [...event.keys].filter(key => keys.includes(key));
		if (changed.length) changes.push(changed);
	});
	await editor.whenReady;
	await editor.closeEditor(file);
	const group = editor.addGroup(editor.activeGroup.id, GroupDirection.RIGHT);
	await group.openEditor(file, { pinned: true });
	editor.activateGroup(group.id);
	assert.deepEqual(
		keys.map(key => contextKeys.getValue(key)),
		[false, 0, false, false, false],
	);
	assert.deepEqual(changes, []);
	using nextBindings = new WorkbenchEditorContextKeysHandler(contextKeys, editor, editors);
	assert.deepEqual(
		keys.map(key => contextKeys.getValue(key)),
		[false, 2, true, true, true],
	);
});

test('editor context keys follow preview, readonly, dirty, and close transitions', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	const registry = new EditorPaneRegistry();
	const resource = URI.file('C:\\project\\readonly.ts');
	let workingCopy: TestWorkingCopy | undefined;
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => {
			workingCopy = new TestWorkingCopy(resource);
			return new TestEditorPane('stanza.editor.code', workingCopy);
		}),
	);
	using contextKeys = new ContextKeyService();
	const contextChanges: string[][] = [];
	using contextListener = contextKeys.onDidChangeContext(event => contextChanges.push([...event.keys]));
	const editor = createEditorPart(dom.window.document.body, {
		contextKeyService: contextKeys,
		fileDialogService: new TestFileDialogService(ConfirmResult.DONT_SAVE),
		registry,
	});
	const groupProjectionChanges = contextChanges.filter(keys => keys.includes('resourceSet'));
	assert.deepEqual(groupProjectionChanges, []);
	assert.equal(contextKeys.getContext(editor.activeGroup.domNode).getValue('resourceSet'), false);
	contextChanges.length = 0;
	using editorContexts = new EditorContextKeyController(contextKeys, editor, registry, undefined);
	using editorService = new EditorService(editor);
	using workbenchContexts = createTestWorkbenchContextKeysHandler(contextKeys, {
		editorGroupsService: editor,
		editorService,
	});
	assert.equal(contextKeys.getValue('activeEditorGroupIndex'), 1);
	const activeInput: IResourceEditorInput = { resource, languageId: 'typescript', readOnly: true };
	contextChanges.length = 0;
	await editor.openEditor(activeInput, { pinned: false });
	const editorProjectionChanges = contextChanges.filter(keys => keys.includes('resourceSet'));
	assert.equal(editorProjectionChanges.length, 1);
	assert.equal(editorProjectionChanges[0]?.includes('activeEditor'), true);

	assert.deepEqual(
		{
			canRevert: contextKeys.getValue('activeEditorCanRevert'),
			dirty: contextKeys.getValue('activeEditorIsDirty'),
			pinned: contextKeys.getValue('activeEditorIsNotPreview'),
			readonly: contextKeys.getValue('activeEditorIsReadonly'),
		},
		{ canRevert: true, dirty: false, pinned: false, readonly: true },
	);
	workingCopy?.markDirty();
	assert.equal(contextKeys.getValue('activeEditorIsDirty'), true);
	const groupContext = contextKeys.getContext(editor.activeGroup.domNode);
	assert.deepEqual(
		{
			dirty: groupContext.getValue('activeEditorIsDirty'),
			resource: groupContext.getValue('resource'),
			resourceSet: groupContext.getValue('resourceSet'),
		},
		{ dirty: true, resource: resource.toString(), resourceSet: true },
	);

	// Once pinned, dirty changes must update both scopes without projecting the resource again.
	const dirtyChanges: boolean[] = [];
	using dirtyListener = editor.onDidChangeEditors(change => {
		if (change.kind === 'groupChanged' && change.event.kind === 'editorStateChanged' && change.event.dirtyOnly) {
			dirtyChanges.push(change.event.isDirty);
		}
	});
	await workingCopy?.save();
	assert.equal(contextKeys.getValue('activeEditorIsDirty'), false);
	assert.equal(groupContext.getValue('activeEditorIsDirty'), false);
	workingCopy?.markDirty();
	assert.equal(contextKeys.getValue('activeEditorIsDirty'), true);
	assert.equal(groupContext.getValue('activeEditorIsDirty'), true);
	assert.deepEqual(dirtyChanges, [false, true]);

	await editor.closeEditor(activeInput);
	assert.deepEqual(
		{
			activeEditor: contextKeys.getValue('activeEditor'),
			dirty: contextKeys.getValue('activeEditorIsDirty'),
			editorIsOpen: contextKeys.getValue('editorIsOpen'),
			resource: contextKeys.getValue('resource'),
			resourceSet: contextKeys.getValue('resourceSet'),
		},
		{ activeEditor: '', dirty: false, editorIsOpen: false, resource: undefined, resourceSet: false },
	);

	await editor.openEditor(activeInput, {}, 'modalGroup');
	assert.deepEqual(
		{
			activeEditor: contextKeys.getValue('activeEditor'),
			activeEditorGroupEmpty: contextKeys.getValue('activeEditorGroupEmpty'),
			editorPartModalVisible: contextKeys.getValue('editorPartModalVisible'),
			groupEditorsCount: contextKeys.getValue('groupEditorsCount'),
			resourceSet: contextKeys.getValue('resourceSet'),
		},
		{
			activeEditor: 'stanza.editor.code',
			activeEditorGroupEmpty: false,
			editorPartModalVisible: true,
			groupEditorsCount: 0,
			resourceSet: true,
		},
	);
	await editor.closeEditor(activeInput);
	assert.equal(contextKeys.getValue('editorPartModalVisible'), false);

	editor.dispose();
	dom.window.close();
});

test('EditorPart shows a retryable placeholder when an editor cannot open', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	let attempts = 0;
	registry.registerEditorPane(
		descriptor('ash.editor.retryable', '.retry', () => {
			const pane = new TestEditorPane('ash.editor.retryable');
			attempts += 1;
			if (attempts === 1) pane.inputError = new TypeError('Cannot set properties of undefined (setting \'value\')');
			return pane;
		}),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	const retryable = input('C:/project/document.retry');

	await editor.openEditor(retryable);
	assert.equal(editor.activeInput, retryable);
	assert.equal(editor.activePane?.id, 'workbench.editor.openError');
	assert.equal(editor.createState('retryable').groups[0]!.editors[0]!.paneId, undefined);
	assert.match(editor.domNode.textContent ?? '', /Unable to open document\.retry/);
	assert.doesNotMatch(editor.domNode.textContent ?? '', /Cannot set properties/);
	const placeholder = editor.domNode.querySelector('.ash-editor-open-error');
	assert.equal(placeholder?.hasAttribute('aria-describedby'), false);
	assert.equal(placeholder?.querySelector('[role="img"]')?.getAttribute('aria-label'), 'Error');
	assert.ok(placeholder?.querySelector('.ash-icon-error'));
	editor.domNode.querySelector<HTMLButtonElement>('.ash-editor-open-error-actions button')?.click();
	await nextTask();

	assert.equal(attempts, 2);
	assert.equal(editor.activePane?.id, 'ash.editor.retryable');
	assert.equal(editor.domNode.querySelector('.ash-editor-open-error'), null);

	editor.dispose();
	dom.window.close();
});

test('Editor open error offers a registered Binary Editor for unsafe text content', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('ash.editor.text', '.txt', () => {
			const pane = new TestEditorPane('ash.editor.text');
			pane.inputError = new TextFileBinaryError(URI.file('C:\\project\\unsafe.txt'));
			return pane;
		}),
	);
	registry.registerEditorPane({
		id: 'ash.editor.binary',
		name: 'Binary Editor',
		canOpen: () => EditorPaneMatch.ExplicitOnly,
		create: () => new TestEditorPane('ash.editor.binary'),
	});
	const editor = createEditorPart(dom.window.document.body, { registry });
	await editor.openEditor(input('C:\\project\\unsafe.txt'));
	const button = [
		...editor.domNode.querySelectorAll<HTMLButtonElement>('.ash-editor-open-error-actions button'),
	].find(candidate => candidate.textContent === 'Open as Binary');
	assert.ok(button);
	button.click();
	await nextTask();
	assert.equal(editor.activePane?.id, 'ash.editor.binary');

	editor.dispose();
	dom.window.close();
});

for (const transition of ['replace', 'dispose'] as const) {
	test(`a lazy pane resolving after ${transition} is disposed before mounting`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		const registry = new EditorPaneRegistry();
		const pending = deferred<EditorPane>();
		const entered = deferred<void>();
		registry.registerEditorPane({
			...descriptor('test.lazy', '.lazy', () => new TestEditorPane('unused')),
			create: () => {
				entered.resolve();
				return pending.promise;
			},
		});
		const editor = createEditorPart(dom.window.document.body, { registry });
		const opening = editor.openEditor(input('C:/project/document.lazy'));
		await entered.promise;
		if (transition === 'replace') {
			const replacement = h(dom.window.document, 'div');
			replacement.textContent = 'Replacement';
			await editor.setContent(replacement);
		} else {
			editor.dispose();
		}
		const pane = new TestEditorPane('test.lazy');
		pending.resolve(pane);
		await assert.rejects(opening, EditorOpenSupersededError);
		assert.equal(pane.disposed, true);
		assert.equal(pane.inputSignal, undefined);
		if (transition === 'replace') {
			assert.equal(editor.domNode.textContent, 'Replacement');
			editor.dispose();
		}
		dom.window.close();
	});
}

test('EditorPart shows only slow foreground inputs and retires superseded progress immediately', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	let started: DeferredPromise<void>;
	let pending: DeferredPromise<void>;
	class SlowPane extends TestEditorPane {
		override setInput(): Promise<void> {
			void started.complete();
			return pending.p;
		}
	}
	registry.registerEditorPane(descriptor('test.progress', '.slow', () => new SlowPane('test.progress')));
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using editor = createEditorPart(dom.window.document.body, { registry });
		const bar = editor.activeGroup.domNode.querySelector<HTMLProgressElement>('.ash-editor-progress')!;
		const start = async (name: string, inactive = false) => {
			started = new DeferredPromise<void>();
			pending = new DeferredPromise<void>();
			const result = editor.openEditor(input(`/project/${name}.slow`), { inactive, ignoreError: true });
			await started.p;
			return { pending, result };
		};
		const first = await start('first');
		mock.timers.tick(799);
		assert.equal(bar.hidden, true);
		mock.timers.tick(1);
		assert.equal(bar.hidden, false);
		assert.equal(bar.hasAttribute('value'), false);
		const second = await start('second');
		assert.equal(bar.hidden, true);
		mock.timers.tick(800);
		await first.pending.complete();
		await assert.rejects(first.result, EditorOpenSupersededError);
		assert.equal(bar.hidden, false);
		await second.pending.complete();
		await second.result;
		assert.equal(bar.hidden, true);

		const background = await start('background', true);
		mock.timers.tick(4000);
		assert.equal(bar.hidden, true);
		await background.pending.complete();
		await background.result;

		const failed = await start('failure');
		mock.timers.tick(800);
		assert.equal(bar.hidden, false);
		await failed.pending.error(new Error('Failed to load'));
		await assert.rejects(failed.result, /Failed to load/);
		assert.equal(bar.hidden, true);

		const last = await start('last');
		editor.dispose();
		mock.timers.tick(800);
		assert.equal(bar.hidden, true);
		assert.equal(bar.parentElement, null);
		await last.pending.complete();
		await assert.rejects(last.result, EditorOpenSupersededError);
	} finally {
		mock.timers.reset();
		dom.window.close();
	}
});

test('Editor progress belongs to the latest reporter in the active editor of each group', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const indicators: IEditorProgressService[] = [];
	registry.registerEditorPane(descriptor('test.progress', '.txt', ({ instantiationService }) => {
		assert.ok(instantiationService);
		indicators.push(instantiationService.invokeFunction(accessor => accessor.get(IEditorProgressService)));
		return new TestEditorPane('test.progress');
	}));
	try {
		using editor = createEditorPart(dom.window.document.body, { registry });
		const first = input('/project/first.txt');
		await editor.openEditor(first);
		await editor.openEditor(input('/project/second.txt'));
		const group = editor.activeGroup;
		const bar = group.domNode.querySelector<HTMLProgressElement>('.ash-editor-progress')!;
		const progress = indicators[0];
		assert.equal(progress, indicators[1]);
		const replaced = progress.show(10);
		const current = progress.show(true);
		replaced.worked(2);
		replaced.done();
		assert.equal(bar.hasAttribute('value'), false);
		const delayed = progress.show(true, 800);
		assert.equal(bar.hidden, false);
		delayed.done();
		assert.equal(bar.hidden, true);
		current.done();

		await editor.openEditor(input('/project/side.txt'), {}, 'sideGroup');
		assert.notEqual(indicators[2], progress);
		const side = indicators[2].show(true);
		const sideBar = editor.activeGroup.domNode.querySelector<HTMLProgressElement>('.ash-editor-progress')!;
		const waiting = progress.showWhile(Promise.resolve());
		const measured = progress.show(8);
		measured.worked(2);
		await waiting;
		assert.equal(bar.value, 0.25);
		assert.equal(bar.hidden, false);
		group.activateEditor(first);
		assert.equal(bar.hidden, true);
		assert.equal(sideBar.hidden, false);
		side.done();
		assert.equal(sideBar.hidden, true);
	} finally {
		dom.window.close();
	}
});

test('EditorPart rejects an open superseded by ordinary content', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const pending = deferred<void>();
	let slowPane: TestEditorPane | undefined;
	registry.registerEditorPane(
		descriptor('ash.editor.slow', '.slow', () => {
			const pane = new TestEditorPane('ash.editor.slow');
			pane.inputPromise = pending.promise;
			slowPane = pane;
			return pane;
		}),
	);
	const editor = createEditorPart(dom.window.document.body, { registry });
	dom.window.document.body.append(editor.domNode);
	const opening = editor.openEditor(input('C:\\project\\document.slow'));
	const content = h(dom.window.document, 'div');
	content.textContent = 'Replacement';
	await editor.setContent(content);
	assert.equal(slowPane?.inputSignal?.aborted, true);
	pending.resolve(undefined);

	await assert.rejects(opening, EditorOpenSupersededError);
	assert.equal(editor.activePane, undefined);
	assert.equal(editor.domNode.textContent, 'Replacement');

	editor.dispose();
	dom.window.close();
});

test('working set restores other tabs when a saved file cannot resolve its path identity', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domCleanup = toDisposable(() => dom.window.close());
	const host = createDisconnectedRendererApi();
	using connectionChanged = new Emitter<void>();
	let denyFile = false;
	using provider = new AgentHostFileSystemProvider({
		directories: () => [{ uri: URI.file('/project'), target: { type: 'environment', dirId: 'project' } }],
		resourceApi: host.resource,
		api: {
			...host.fs,
			onDidChangeConnection: connectionChanged.event,
			async readPathCaseSensitivity({ path }) {
				if (denyFile && path === 'locked.ts') {
					throw new AppServerRemoteError(-32043, 'PermissionRequired', { kind: 'PermissionRequired' });
				}
				return { scopes: [{ path: '.', sensitivity: 'unknown' }] };
			},
		},
	});
	using files = new FileService();
	using registration = files.registerProvider('file', provider);
	using parent = new TestUriIdentityServices(files);
	const registry = new EditorPaneRegistry();
	using paneRegistration = registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry }, parent);
	const locked = input('/project/locked.ts');
	const readable = input('/project/readable.ts');
	await editor.openEditor(locked, { pinned: true });
	await editor.openEditor(readable, { pinned: true });
	editor.activeGroup.activateEditor(locked);
	const saved = editor.createState('before-permission-change');

	denyFile = true;
	connectionChanged.fire();
	await editor.applyState(saved);
	const group = editor.activeGroup;
	assert.deepEqual(group.inputs.map(input => input.resource.path), ['/project/locked.ts', '/project/readable.ts']);
	assert.equal(group.activePane?.id, 'workbench.editor.openError');
	assert.equal(group.getEditorPane(readable)?.id, 'stanza.editor.code');

	denyFile = false;
	const retry = editor.domNode.querySelector<HTMLButtonElement>('.ash-editor-open-error-actions button');
	assert.ok(retry);
	retry.click();
	await nextTask();
	assert.equal(group.activeInput?.resource.path, '/project/locked.ts');
	assert.equal(group.activePane?.id, 'stanza.editor.code');
});

test('slow directory identity cannot replace a newer editor or ordinary content', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using workspace = new TestWorkspaceService({ id: 'project', uri: URI.file('/project') });
		const host = createDisconnectedRendererApi();
		const delayed = new Map<string, DeferredPromise<FsReadPathCaseSensitivityResult>>();
		const old = new DeferredPromise<FsReadPathCaseSensitivityResult>();
		const replacement = new DeferredPromise<FsReadPathCaseSensitivityResult>();
		delayed.set('old.ts', old);
		delayed.set('replacement.ts', replacement);
		using provider = new AgentHostFileSystemProvider({
			directories: () =>
				workspace
					.getWorkspace()
					.folders.map(folder => ({ uri: folder.uri, target: { type: 'environment', dirId: folder.id } })),
			resourceApi: host.resource,
			api: {
				...host.fs,
				readPathCaseSensitivity: async params =>
					delayed.get(params.path)?.p ?? { scopes: [{ path: '.', sensitivity: 'unknown' }] },
			},
		});
		using files = new FileService();
		using registration = files.registerProvider('file', provider);
		using parent = new TestUriIdentityServices(files);
		const registry = new EditorPaneRegistry();
		using paneRegistration = registry.registerEditorPane(
			descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
		);
		using editor = createEditorPart(dom.window.document.body, { registry }, parent);
		const first = assert.rejects(editor.openEditor(input('/project/old.ts')), EditorOpenSupersededError);
		const latest = input('/project/latest.ts');
		await editor.openEditor(latest, {}, { groupId: editor.activeGroup.id });
		await first;
		await old.complete({ scopes: [{ path: '.', sensitivity: 'unknown' }] });
		assert.equal(editor.activeInput, latest);
		const pending = assert.rejects(editor.openEditor(input('/project/replacement.ts')), EditorOpenSupersededError);
		const content = h(dom.window.document, 'div');
		content.textContent = 'Replacement';
		await editor.setContent(content);
		await pending;
		await replacement.complete({ scopes: [{ path: '.', sensitivity: 'unknown' }] });
		assert.deepEqual([editor.activePane, editor.domNode.textContent], [undefined, 'Replacement']);
	} finally {
		dom.window.close();
	}
});

function createModalWindowFixture(resources: DisposableStore) {
	const dom = new JSDOM('<!doctype html><body></body>');
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	const services = resources.add(createTestEditorServices(undefined, undefined, dom.window.document));
	const registry = resources.add(new EditorPaneRegistry());
	const root = dom.window.document.body;
	const main = resources.add(createEditorPart(root, { registry }, services));
	const windows = resources.add(new TestAuxiliaryWindowService());
	const accessibility = resources.add(new AccessibilityService({ root, contextKeyService: services.get(IContextKeyService), configurationService: services.get(IConfigurationService) }));
	const parts = resources.add(createEditorParts(main, windows, container => createAuxiliaryPart(container, registry), accessibility, services.get(IStorageService)));
	resources.add(toDisposable(() => dom.window.close()));
	return { services, registry, main, windows, parts };
}

test('editor groups publish the destination once when changing windows and groups', async () => {
	using resources = new DisposableStore();
	const { registry, main, parts } = createModalWindowFixture(resources);
	using registration = registry.registerEditorPane(descriptor('test.windows', '.ts', () => new TestEditorPane('test.windows')));
	const first = main.activeGroup;
	const second = main.addGroup(first, GroupDirection.RIGHT);
	const auxiliary = await parts.createAuxiliaryEditorPart();
	const groups: IEditorGroupsService = parts;
	const activated: number[] = [];
	using listener = groups.onDidChangeActiveGroup(group => activated.push(group.id));
	assert.equal(groups.activateGroup(second.id), second);
	assert.deepEqual(activated, [second.id]);
	await auxiliary.openEditor(input('/other.ts'));
	assert.equal(groups.activeGroup, auxiliary.activeGroup);
	assert.deepEqual(activated, [second.id, auxiliary.activeGroup.id]);
	groups.activateGroup(auxiliary.activeGroup);
	assert.equal(activated.length, 2);
});

test('closing the active window modal leaves a matching tab and another window modal intact', async () => {
	using resources = new DisposableStore();
	const { services, registry, main, parts } = createModalWindowFixture(resources);
	using registration = registry.registerEditorPane(descriptor('test.preview', '.ts', () => new TestEditorPane('test.preview')));
	using editors = new EditorService(parts);
	using commands = new CommandService(services);
	services.registerInstance(IEditorPart, parts);
	services.registerInstance(IEditorGroupsService, parts);
	const tab = input('/project/shared.ts');
	const mainModal = input('/project/main.ts');
	const preview = input('/project/shared.ts');
	await parts.openEditor(tab);
	await parts.openEditor(mainModal, {}, 'modalGroup');
	const auxiliary = await parts.createAuxiliaryEditorPart();
	const pane = await parts.openEditor(preview, {}, 'modalGroup');
	assert.equal(auxiliary.activePane, pane);
	await commands.executeCommand('workbench.action.closeActiveEditor');
	assert.equal(auxiliary.isModalEditorVisible, false);
	assert.deepEqual(main.activeGroup.inputs, [tab]);
	assert.deepEqual(main.modalEditors, [mainModal]);
	assert.ok(editors.visibleEditors.includes(mainModal));
	assert.ok(editors.visibleEditorPanes.includes(main.activePane!));
});

test('window close reveals a blocking tab and only joins the transfer after the veto clears', async () => {
	using resources = new DisposableStore();
	const { registry, main, parts, windows } = createModalWindowFixture(resources);
	using files = registry.registerEditorPane(descriptor('test.file', '.ts', () => new TestEditorPane('test.file')));
	const auxiliary = await parts.createAuxiliaryEditorPart();
	let canMove = false;
	const blocked = { ...input('/project/blocked.ts'), canMove: () => canMove ? true as const : 'Busy' };
	await auxiliary.openEditor(blocked, { pinned: true });
	await auxiliary.openEditor(input('/project/active.ts'));
	const participants: Array<() => Promise<boolean>> = [];
	const window = windows.lastWindow!;
	assert.equal(window.requestBeforeUnload(close => participants.push(close)), 'Busy');
	assert.equal(auxiliary.activeInput, blocked);
	assert.equal(participants.length, 0);
	canMove = true;
	assert.equal(window.requestBeforeUnload(close => participants.push(close)), undefined);
	assert.equal(participants.length, 1);
	assert.equal(parts.parts.length, 2);
	assert.equal(await participants[0]!(), true);
	assert.deepEqual(parts.parts, [main]);
});

test('an auxiliary window honors a pending modal veto before returning any editors', async () => {
	using resources = new DisposableStore();
	const { registry, main, parts } = createModalWindowFixture(resources);
	const gate = new DeferredPromise<boolean>();
	let confirmations = 0;
	using previews = registry.registerEditorPane(descriptor('test.preview', '.preview', () => Object.assign(new TestEditorPane('test.preview'), {
		confirmClose: () => ++confirmations === 1 ? gate.p : true,
	})));
	using files = registry.registerEditorPane(descriptor('test.file', '.ts', () => new TestEditorPane('test.file')));
	const auxiliary = await parts.createAuxiliaryEditorPart();
	let allowMove = false;
	const file = { ...input('/project/one.ts'), canMove: () => allowMove ? true as const : 'Cannot move' };
	await auxiliary.openEditor(file);
	const modal = await parts.openEditor(input('/project/draft.preview'), {}, 'modalGroup') as TestEditorPane;
	assert.equal(await parts.closeAuxiliaryEditorPart(auxiliary), false);
	assert.equal(confirmations, 0);
	assert.equal(auxiliary.activePane, modal);
	allowMove = true;
	const closing = parts.closeAuxiliaryEditorPart(auxiliary);
	assert.equal(parts.closeAuxiliaryEditorPart(auxiliary), closing);
	const escape = auxiliary.closeEditor(auxiliary.activeInput!);
	await gate.complete(false);
	assert.equal(await closing, false);
	assert.equal(await escape, false);
	assert.equal(confirmations, 1);
	assert.equal(auxiliary.activePane, modal);
	assert.equal(modal.disposed, false);
	assert.deepEqual(auxiliary.activeGroup.inputs, [file]);
	assert.equal(parts.activePart, auxiliary);
	assert.equal(await parts.closeAuxiliaryEditorPart(auxiliary), true);
	assert.equal(confirmations, 2);
	assert.equal(modal.disposed, true);
	assert.deepEqual(parts.parts, [main]);
});

test('closing a window retires a pending modal factory without creating an error page', async () => {
	using resources = new DisposableStore();
	const { registry, parts, main } = createModalWindowFixture(resources);
	const started = new DeferredPromise<void>();
	const factory = new DeferredPromise<TestEditorPane>();
	using registration = registry.registerEditorPane(descriptor('test.preview', '.ts', () => {
		void started.complete();
		return factory.p;
	}));
	const auxiliary = await parts.createAuxiliaryEditorPart();
	const windowId = parts.activeWindowId;
	const preview = input('/project/pending.ts');
	const opening = assert.rejects(parts.openEditor(preview, {}, 'modalGroup'), EditorOpenSupersededError);
	await started.p;
	assert.equal(await parts.closeAuxiliaryEditorPart(auxiliary), true);
	const late = new TestEditorPane('test.preview');
	await factory.complete(late);
	await opening;
	assert.equal(late.disposed, true);
	await assert.rejects(parts.openEditor(preview, { modal: { windowId } }, 'modalGroup'), EditorOpenSupersededError);
	assert.equal(main.isModalEditorVisible, false);
});

test('a singleton modal stays with its owner while ordinary previews remain window-local', async () => {
	using resources = new DisposableStore();
	const { registry, parts, main } = createModalWindowFixture(resources);
	using registration = registry.registerEditorPane(descriptor('test.settings', '.ts', () => new TestEditorPane('test.settings')));
	let focused = 0;
	main.domNode.ownerDocument.defaultView!.focus = () => { focused++; };
	const settings = { ...input('/project/settings.ts'), capabilities: EditorInputCapabilities.Singleton };
	const original = await parts.openEditor(settings, { modal: { retainOnOpen: true } }, 'modalGroup');
	const auxiliary = await parts.createAuxiliaryEditorPart();
	const preview = input('/project/preview.ts');
	await parts.openEditor(preview, {}, 'modalGroup');
	assert.equal(await parts.openEditor({ ...settings }, {}, 'modalGroup'), original);
	assert.equal(parts.activePart, main);
	assert.equal(focused, 1);
	assert.equal(auxiliary.activeInput, preview);
	assert.equal(main.modalEditors.length, 1);
});

test('a window with multiple parts confirms its modal before opening an explicitly targeted group', async () => {
	using resources = new DisposableStore();
	const { registry, parts, main } = createModalWindowFixture(resources);
	using files = registry.registerEditorPane(descriptor('test.file', '.ts', () => new TestEditorPane('test.file')));
	let allowClose = false;
	using previews = registry.registerEditorPane(descriptor('test.preview', '.preview', () =>
		Object.assign(new TestEditorPane('test.preview'), { confirmClose: () => allowClose })));
	const chat = resources.add(main.createEditorPart(main.domNode.ownerDocument.body, { registry }));
	using attached = parts.registerWindowEditorPart(chat, () => chat);
	const preview = input('/project/one.preview');
	await chat.openEditor(preview, {}, 'modalGroup');
	const file = input('/project/two.ts');
	const target = { groupId: main.activeGroup.id };
	await assert.rejects(parts.openEditor(file, {}, target), EditorOpenSupersededError);
	assert.equal(chat.activeInput, preview);
	assert.deepEqual(main.activeGroup.inputs, []);
	allowClose = true;
	await parts.openEditor(file, {}, target);
	assert.equal(chat.isModalEditorVisible, false);
	assert.deepEqual(main.activeGroup.inputs, [file]);
});

test('a modal request waiting for startup stays in its window and leaves the foreground editor focused', async () => {
	using resources = new DisposableStore();
	const { registry, main, parts } = createModalWindowFixture(resources);
	using registration = registry.registerEditorPane(descriptor('test.preview', '.ts', () => new TestEditorPane('test.preview')));
	const startup = new DeferredPromise<void>();
	using editors = new EditorService(parts, startup.p);
	const foreground = await main.openEditor(input('/project/main.ts')) as TestEditorPane;
	const auxiliary = await parts.createAuxiliaryEditorPart();
	const preview = input('/project/preview.ts');
	const pending = editors.openEditor(preview, { source: EditorOpenSource.USER }, 'modalGroup');
	parts.activateGroup(main.activeGroup.id);
	const focusCount = foreground.focusCount;
	await startup.complete();
	await pending;
	assert.equal(parts.activePart, main);
	assert.equal(foreground.focusCount, focusCount);
	assert.deepEqual(auxiliary.modalEditors, [preview]);
	assert.equal(main.isModalEditorVisible, false);
	await editors.openEditor(input('/project/other.ts'), {}, { groupId: main.activeGroup.id });
	assert.equal(auxiliary.activeInput, preview);
	await editors.openEditor(input('/project/next.ts'), { preserveFocus: true }, { groupId: auxiliary.activeGroup.id });
	assert.equal(auxiliary.isModalEditorVisible, false);
});

test('EditorParts moves an editor to an auxiliary window without changing its instance identity', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	const registry = new EditorPaneRegistry();
	const workingCopy = new TestWorkingCopy(URI.file('C:\\project\\detached.ts'));
	registry.registerEditorPane(
		descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code', workingCopy)),
	);
	const main = createEditorPart(dom.window.document.body, { registry });
	const windows = new TestAuxiliaryWindowService();
	using storage = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace',
		flushInterval: 0,
	});
	const editorParts = createEditorParts(
		main,
		windows,
		container => createAuxiliaryPart(container, registry),
		{
			onDidChangeScreenReaderOptimized: Event.None,
			isScreenReaderOptimized: () => false,
		} as unknown as IAccessibilityService,
		storage,
	);
	using contextKeys = new ContextKeyService();
	using editorContexts = new EditorContextKeyController(contextKeys, editorParts, registry, undefined);
	let allowMove = true;
	const resourceInput = {
		...input('C:\\project\\detached.ts'),
		canMove: () => (allowMove ? (true as const) : 'Cannot move this editor'),
	};
	await editorParts.openEditor(resourceInput);
	const instanceId = editorParts.getEditorState().activeEditor?.instanceId;
	assert.equal(contextKeys.getValue('resource'), resourceInput.resource.toString());
	workingCopy.markDirty();

	const auxiliary = await editorParts.openEditorsInNewWindow([editorParts.getEditorState().activeEditor!], 'move');
	assert.ok(auxiliary);
	assert.equal(editorParts.parts.length, 2);
	assert.equal(main.groups[0]?.inputs.length, 0);
	assert.equal(auxiliary.activeInput?.resource.fsPath, resourceInput.resource.fsPath);
	assert.equal(auxiliary.getEditorState().activeEditor?.instanceId, instanceId);
	assert.equal(contextKeys.getValue('activeEditor'), 'stanza.editor.code');
	assert.equal(contextKeys.getValue('resource'), resourceInput.resource.toString());
	assert.ok(windows.lastWindow?.container.querySelector('.ash-workbench-statusbar'));
	allowMove = false;
	assert.equal(windows.lastWindow?.requestBeforeUnload(), 'Cannot move this editor');
	assert.equal(await editorParts.closeAuxiliaryEditorPart(auxiliary), false);
	allowMove = true;
	assert.equal(await editorParts.closeAuxiliaryEditorPart(auxiliary), true);
	assert.equal(workingCopy.isDirty, true);
	assert.equal(editorParts.parts.length, 1);
	assert.equal(editorParts.activePart, main);
	assert.equal(main.groups[0]?.inputs.length, 1);
	assert.equal(main.getEditorState().activeEditor?.instanceId, instanceId);
	assert.equal(main.activeInput?.resource.fsPath, resourceInput.resource.fsPath);
	const detachedAgain = await editorParts.openEditorsInNewWindow(
		[editorParts.getEditorState().activeEditor!],
		'move',
	);
	assert.ok(detachedAgain);
	assert.equal(await editorParts.closeAuxiliaryEditorPart(detachedAgain), true);
	assert.equal(editorParts.parts.length, 1);

	editorParts.dispose();
	windows.dispose();
	main.dispose();
	workingCopy.dispose();
	dom.window.close();
});

test('auxiliary editor layout precedes window completion even when completion subscribes first', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		using registry = new EditorPaneRegistry();
		using main = createEditorPart(dom.window.document.body, { registry });
		using windows = new TestAuxiliaryWindowService();
		using storage = new BrowserStorageService({
			ownerWindow: dom.window as unknown as Window,
			workspaceId: 'workspace',
			flushInterval: 0,
		});
		using listeners = new DisposableStore();
		const order: string[] = [];
		listeners.add(
			windows.onDidOpenWindow(window => listeners.add(window.onDidLayout(() => order.push('complete')))),
		);
		using parts = createEditorParts(
			main,
			windows,
			container => {
				const creation = createAuxiliaryPart(container, registry);
				const originalLayout = creation.part.layout;
				creation.part.layout = function (dimension) {
					order.push('editor');
					originalLayout.call(this, dimension);
				};
				return creation;
			},
			{
				onDidChangeScreenReaderOptimized: Event.None,
				isScreenReaderOptimized: () => false,
			} as unknown as IAccessibilityService,
			storage,
		);
		await parts.createAuxiliaryEditorPart();
		order.length = 0;
		windows.lastWindow!.layout();
		assert.deepEqual(order, ['editor', 'complete']);
	} finally {
		dom.window.close();
	}
});

test('copying a singleton canvas cannot open another window or remove its source', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		using registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('test.canvas', '.ts', () => new TestEditorPane('test.canvas')),
		);
		using main = createEditorPart(dom.window.document.body, { registry });
		using windows = new TestAuxiliaryWindowService();
		using storage = new BrowserStorageService({
			ownerWindow: dom.window as unknown as Window,
			workspaceId: 'workspace',
			flushInterval: 0,
		});
		using parts = createEditorParts(
			main,
			windows,
			container => createAuxiliaryPart(container, registry),
			{
				onDidChangeScreenReaderOptimized: Event.None,
				isScreenReaderOptimized: () => false,
			} as unknown as IAccessibilityService,
			storage,
		);
		const canvas = { ...input('/project/canvas.ts'), capabilities: EditorInputCapabilities.Singleton };
		const pane = await main.openEditor(canvas);
		assert.equal(await parts.openEditorsInNewWindow(main.activeGroup.editors, 'copy'), undefined);
		assert.equal(windows.lastWindow, undefined);
		assert.equal(main.activePane, pane);
		assert.deepEqual(main.activeGroup.inputs, [canvas]);
	} finally {
		dom.window.close();
	}
});

for (const mode of ['move', 'copy'] as const) {
	test(`EditorParts ${mode === 'move' ? 'moves' : 'copies'} selected editors into one window preserving dirty content, pane choice and view state`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
		try {
			using registry = new EditorPaneRegistry();
			using workingCopy = new TestWorkingCopy(URI.file('/project/first.ts'));
			using defaultRegistration = registry.registerEditorPane(
				descriptor('test.default', '.ts', () => new TestEditorPane('test.default')),
			);
			using customRegistration = registry.registerEditorPane(
				descriptor('test.custom', '.ts', () => new TestViewStateEditorPane('test.custom', workingCopy)),
			);
			using main = createEditorPart(dom.window.document.body, { registry });
			using windows = new TestAuxiliaryWindowService();
			using storage = new BrowserStorageService({
				ownerWindow: dom.window as unknown as Window,
				workspaceId: 'workspace',
				flushInterval: 0,
			});
			using parts = createEditorParts(
				main,
				windows,
				container => createAuxiliaryPart(container, registry),
				{
					onDidChangeScreenReaderOptimized: Event.None,
					isScreenReaderOptimized: () => false,
				} as unknown as IAccessibilityService,
				storage,
			);
			const first = input('/project/first.ts');
			const second = input('/project/second.ts');
			const remaining = input('/project/remaining.ts');
			assert.equal(await parts.openEditorsInNewWindow([], mode), undefined);
			assert.equal(windows.lastWindow, undefined);
			const pane = (await main.openEditor(first, {
				pinned: true,
				preferredEditorId: 'test.custom',
			})) as TestViewStateEditorPane;
			pane.viewState = { cursor: 42, scrollTop: 700 };
			main.activeGroup.stickEditor(first);
			await main.openEditor(second, { pinned: true });
			const selected = [...main.activeGroup.editors];
			await main.openEditor(remaining, { pinned: true });
			workingCopy.markDirty();
			const target = await parts.openEditorsInNewWindow(selected, mode);
			assert.ok(target);
			assert.equal(parts.parts.length, 2);
			assert.deepEqual(main.activeGroup.inputs, mode === 'move' ? [remaining] : [first, second, remaining]);
			assert.deepEqual(target.activeGroup.inputs, [first, second]);
			assert.equal(main.activeInput, remaining);
			const copied = target.activeGroup.editors[0]!;
			assert.equal(copied.paneId, 'test.custom');
			assert.equal(copied.isDirty, true);
			assert.equal(copied.isSticky, true);
			assert.equal(copied.isPreview, false);
			assert.equal(copied.instanceId === selected[0]!.instanceId, mode === 'move');
			const targetPane = target.activateEditor(first) as TestViewStateEditorPane;
			assert.deepEqual(targetPane.restoredViewState, pane.viewState);
			assert.equal(targetPane.workingCopy, workingCopy);
			await workingCopy.save();
			assert.equal(target.activeGroup.editors[0]!.isDirty, false);
			assert.equal(await parts.closeAuxiliaryEditorPart(target), true);
			assert.equal(parts.parts.length, 1);
		} finally {
			dom.window.close();
		}
	});
}

test('auxiliary tools hide the status bar and return its space to the editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		using registry = new EditorPaneRegistry();
		registry.registerEditorPane(
			descriptor('test.tool', '.tool', () =>
				Object.assign(new TestEditorPane('test.tool'), { prefersStatusbarHidden: true }),
			),
		);
		registry.registerEditorPane(descriptor('test.text', '.ts', () => new TestEditorPane('test.text')));
		using main = createEditorPart(dom.window.document.body, { registry });
		using windows = new TestAuxiliaryWindowService();
		using storage = new BrowserStorageService({
			ownerWindow: dom.window as unknown as Window,
			workspaceId: 'workspace',
			flushInterval: 0,
		});
		using parts = createEditorParts(
			main,
			windows,
			container => createAuxiliaryPart(container, registry),
			{
				onDidChangeScreenReaderOptimized: Event.None,
				isScreenReaderOptimized: () => false,
			} as unknown as IAccessibilityService,
			storage,
		);
		const auxiliary = await parts.createAuxiliaryEditorPart();
		const tool = input('/project/theme.tool');
		const text = input('/project/main.ts');
		const toolPane = (await auxiliary.openEditor(tool, { pinned: true })) as TestEditorPane;
		const statusbar = windows.lastWindow!.container.querySelector<HTMLElement>('.ash-workbench-statusbar')!;
		assert.equal(statusbar.hidden, true);
		const textPane = (await auxiliary.openEditor(text, { pinned: true })) as TestEditorPane;
		assert.equal(statusbar.hidden, false);
		const textHeight = textPane.dimension!.height;
		auxiliary.activateEditor(tool);
		assert.equal(statusbar.hidden, true);
		assert.equal(toolPane.dimension!.height, textHeight + StatusbarHeight);
		auxiliary.activateEditor(text);
		assert.equal(statusbar.hidden, false);
		assert.equal(textPane.dimension!.height, textHeight);
	} finally {
		dom.window.close();
	}
});

test('compact window commands hide chrome only in their target and restore navigation for another editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		using registry = new EditorPaneRegistry();
		registry.registerEditorPane(descriptor('test.text', '.ts', () => new TestEditorPane('test.text')));
		using main = createEditorPart(dom.window.document.body, { registry });
		using windows = new TestAuxiliaryWindowService();
		using storage = new BrowserStorageService({
			ownerWindow: dom.window as unknown as Window,
			workspaceId: 'workspace',
			flushInterval: 0,
		});
		using parts = createEditorParts(
			main,
			windows,
			container => createAuxiliaryPart(container, registry),
			{
				onDidChangeScreenReaderOptimized: Event.None,
				isScreenReaderOptimized: () => false,
			} as unknown as IAccessibilityService,
			storage,
		);
		const first = await parts.createAuxiliaryEditorPart();
		const firstWindow = windows.lastWindow!;
		const second = await parts.createAuxiliaryEditorPart();
		const secondWindow = windows.lastWindow!;
		await first.openEditor(input('/first.ts'), { pinned: true });
		await second.openEditor(input('/second.ts'), { pinned: true });
		using services = new InstantiationService();
		const { ILayoutService } = await import('../../../../../../platform/layout/browser/layoutService.js');
		services.registerInstance(ILayoutService, {
			_serviceBrand: undefined,
			activeContainer: firstWindow.container,
		} as import('../../../../../../platform/layout/browser/layoutService.js').ILayoutService);
		using commands = new CommandService(services);
		const status = firstWindow.container.querySelector<HTMLElement>('.ash-workbench-statusbar')!;
		const expandedHeight = (first.activePane as TestEditorPane).dimension!.height;
		await commands.executeCommand('workbench.action.enableCompactAuxiliaryWindow');
		assert.equal(first.activeGroup.domNode.querySelector<HTMLElement>('.ash-editor-title-control')!.hidden, true);
		assert.equal(status.hidden, true);
		assert.ok((first.activePane as TestEditorPane).dimension!.height > expandedHeight);
		assert.equal(secondWindow.container.querySelector<HTMLElement>('.ash-workbench-statusbar')!.hidden, false);
		assert.equal(second.activeGroup.domNode.querySelector<HTMLElement>('.ash-editor-title-control')!.hidden, false);
		await commands.executeCommand('workbench.action.disableCompactAuxiliaryWindow');
		assert.equal(status.hidden, false);
		assert.equal((first.activePane as TestEditorPane).dimension!.height, expandedHeight);

		const { getWindowId, registerWindow } = await import('../../../../../../base/browser/window.js');
		const secondStatus = secondWindow.container.querySelector<HTMLElement>('.ash-workbench-statusbar')!;
		let context: { windowId: number; };
		{
			using registration = registerWindow(secondWindow.window);
			context = { windowId: getWindowId(secondWindow.window)! };
			await commands.executeCommand('workbench.action.enableCompactAuxiliaryWindow', context);
			assert.equal(secondStatus.hidden, true);
			assert.equal(status.hidden, false);
			await commands.executeCommand('workbench.action.disableCompactAuxiliaryWindow', context);
			assert.equal(secondStatus.hidden, false);
		}
		await commands.executeCommand('workbench.action.enableCompactAuxiliaryWindow', context);
		assert.equal(status.hidden, false, 'A stale window ID must not fall back to the active window');

		await commands.executeCommand('workbench.action.toggleCompactAuxiliaryWindow');
		assert.equal(status.hidden, true);
		await first.openEditor(input('/another.ts'), { pinned: true });
		assert.equal(status.hidden, false);
		assert.equal(first.activeGroup.domNode.querySelector<HTMLElement>('.ash-editor-title-control')!.hidden, false);
		await commands.executeCommand('workbench.action.enableCompactAuxiliaryWindow');
		first.addGroup(first.activeGroup.id, GroupDirection.RIGHT);
		assert.equal(status.hidden, false);
		assert.equal(first.groups[0]!.domNode.querySelector<HTMLElement>('.ash-editor-title-control')!.hidden, false);
	} finally {
		dom.window.close();
	}
});

test('HistoryService reopens across editor windows in close order into the active part', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		const registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('ash.test.historyWindows', '.ts', () => new TestEditorPane('ash.test.historyWindows')),
		);
		using main = createEditorPart(dom.window.document.body, { registry });
		using windows = new TestAuxiliaryWindowService();
		using storage = new BrowserStorageService({
			ownerWindow: dom.window as unknown as Window,
			workspaceId: 'workspace',
			flushInterval: 0,
		});
		using parts = createEditorParts(
			main,
			windows,
			container => createAuxiliaryPart(container, registry),
			{
				onDidChangeScreenReaderOptimized: Event.None,
				isScreenReaderOptimized: () => false,
			} as unknown as IAccessibilityService,
			storage,
		);
		using services = createTestEditorServices(undefined, undefined, dom.window.document);
		services.registerInstance(IEditorPart, parts);
		using history = services.createInstance(HistoryService);
		const auxiliary = await parts.createAuxiliaryEditorPart();
		const older = input('/project/older.ts');
		const newer = input('/project/newer.ts');
		await auxiliary.openEditor(older);
		await auxiliary.closeEditor(older);
		await main.openEditor(newer);
		await main.closeEditor(newer);
		main.domNode.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
		await history.reopenLastClosedEditor();
		assert.equal(main.activeInput, newer);
		await history.reopenLastClosedEditor();
		assert.equal(main.activeInput, older);
		assert.equal(auxiliary.activeInput, undefined);
	} finally {
		dom.window.close();
	}
});

test('tab split commands route to an inactive auxiliary window by source group', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	try {
		const registry = new EditorPaneRegistry();
		using registration = registry.registerEditorPane(
			descriptor('stanza.editor.code', '.ts', () => new TestEditorPane('stanza.editor.code')),
		);
		using main = createEditorPart(dom.window.document.body, { registry });
		using windows = new TestAuxiliaryWindowService();
		using storage = new BrowserStorageService({
			ownerWindow: dom.window as unknown as Window,
			workspaceId: 'workspace',
			flushInterval: 0,
		});
		using parts = createEditorParts(
			main,
			windows,
			container => createAuxiliaryPart(container, registry),
			{
				onDidChangeScreenReaderOptimized: Event.None,
				isScreenReaderOptimized: () => false,
			} as unknown as IAccessibilityService,
			storage,
		);
		const auxiliary = await parts.createAuxiliaryEditorPart();
		const clicked = input('/project/clicked.ts');
		const active = input('/project/active.ts');
		await auxiliary.openEditor(clicked);
		await main.openEditor(active);
		main.domNode.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
		assert.equal(parts.activePart, main);
		using services = new InstantiationService();
		services.registerInstance(IEditorPart, parts);
		services.registerInstance(IEditorGroupsService, parts);
		using commands = new CommandService(services);
		const source = auxiliary.activeGroup;
		await commands.executeCommand('workbench.action.splitEditorUp', { groupId: source.id, editorIndex: 0 });
		assert.deepEqual(
			main.groups.map(group => group.inputs),
			[[active]],
		);
		assert.deepEqual(
			auxiliary.groups.map(group => group.inputs),
			[[clicked], [clicked]],
		);
		assert.equal(parts.activePart, auxiliary);
	} finally {
		dom.window.close();
	}
});

test('EditorParts restores main and auxiliary editor windows with their active part', async () => {
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('test.editor.default', '', () => new TestEditorPane('test.editor.default')));
	const accessibility = {
		onDidChangeScreenReaderOptimized: Event.None,
		isScreenReaderOptimized: () => false,
	} as unknown as IAccessibilityService;
	const firstDom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	const firstMain = createEditorPart(firstDom.window.document.body, { registry });
	using firstWindows = new TestAuxiliaryWindowService();
	using firstStorage = new BrowserStorageService({
		ownerWindow: firstDom.window as unknown as Window,
		workspaceId: 'workspace',
		flushInterval: 0,
	});
	using firstParts = createEditorParts(
		firstMain,
		firstWindows,
		container => createAuxiliaryPart(container, registry),
		accessibility,
		firstStorage,
	);
	await firstParts.restoreSavedState(true);
	const mainInput: IResourceEditorInput = { resource: URI.parse('file:///C:/project/main.txt') };
	const detachedInput: IResourceEditorInput = { resource: URI.parse('file:///C:/project/detached.txt') };
	await firstMain.openEditor(mainInput);
	const detached = await firstParts.createAuxiliaryEditorPart();
	await detached.openEditor(detachedInput);
	await firstStorage.flush(WillSaveStateReason.SHUTDOWN);
	const saved = firstStorage.get('editorparts.state', StorageScope.WORKSPACE);
	assert.ok(saved);
	firstParts.dispose();
	firstMain.dispose();
	firstDom.window.close();

	const restoredDom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	const restoredMain = createEditorPart(restoredDom.window.document.body, { registry });
	using restoredWindows = new TestAuxiliaryWindowService();
	using restoredStorage = new BrowserStorageService({
		ownerWindow: restoredDom.window as unknown as Window,
		workspaceId: 'workspace',
		flushInterval: 0,
	});
	using restoredParts = createEditorParts(
		restoredMain,
		restoredWindows,
		container => createAuxiliaryPart(container, registry),
		accessibility,
		restoredStorage,
	);
	restoredStorage.store('editorparts.state', saved, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	await restoredParts.restoreSavedState(true);
	assert.deepEqual(
		restoredParts.parts.map(part =>
			part.groups.flatMap(group => group.inputs.map(editor => editor.resource.toString())),
		),
		[[mainInput.resource.toString()], [detachedInput.resource.toString()]],
	);
	assert.equal(restoredParts.activePart, restoredParts.parts[1]);
	restoredParts.dispose();
	restoredMain.dispose();
	restoredDom.window.close();
});

test('EditorParts replaces an untitled resource in every group and window', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(descriptor('test.editor.default', '', () => new TestEditorPane('test.editor.default')));
	const main = createEditorPart(dom.window.document.body, { registry });
	using windows = new TestAuxiliaryWindowService();
	using storage = new BrowserStorageService({
		ownerWindow: dom.window as unknown as Window,
		workspaceId: 'workspace',
		flushInterval: 0,
	});
	const editorParts = createEditorParts(
		main,
		windows,
		container => createAuxiliaryPart(container, registry),
		{
			onDidChangeScreenReaderOptimized: Event.None,
			isScreenReaderOptimized: () => false,
		} as unknown as IAccessibilityService,
		storage,
	);
	const untitled: IResourceEditorInput = { resource: URI.parse('untitled:/Untitled-1'), label: 'Untitled-1' };
	const saved: IResourceEditorInput = { resource: URI.file('C:\\project\\draft.txt'), label: 'draft.txt' };
	await editorParts.openEditor(untitled);
	await main.openEditor(untitled, {}, 'sideGroup');
	const auxiliary = await editorParts.createAuxiliaryEditorPart();
	await auxiliary.openEditor(untitled);
	await editorParts.replaceEditorResource(auxiliary.activeGroup, untitled, saved);
	assert.deepEqual(
		editorParts.groups.map(group => group.inputs.map(input => input.resource.toString())),
		[[saved.resource.toString()], [saved.resource.toString()], [saved.resource.toString()]],
	);
	assert.equal(editorParts.activePart, auxiliary);
	editorParts.dispose();
	main.dispose();
	dom.window.close();
});

test('BrowserAuxiliaryWindowService opens, registers, mirrors styles, and releases a popup', async () => {
	const opener = new JSDOM('<!doctype html><head><style>.mirrored { color: red; }</style></head><body></body>', {
		url: 'https://ash.test/',
	});
	const popup = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test/auxiliary' });
	const reopenedPopup = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test/auxiliary' });
	let nextPopup = popup;
	let openFeatures = '';
	opener.window.document.documentElement.lang = 'zh-Hans';
	const root = opener.window.document.createElement('main');
	root.className = 'ash-workbench ash-reduce-motion';
	root.setAttribute('data-os', 'windows');
	root.setAttribute('data-runtime', 'electron');
	opener.window.document.body.append(root);
	Object.defineProperty(opener.window, 'open', {
		configurable: true,
		value: (_url: string, _target: string, features: string) => {
			openFeatures = features;
			return nextPopup.window;
		},
	});
	const missingServices = new InstantiationService();
	assert.throws(
		() => missingServices.createInstance(BrowserAuxiliaryWindowService, opener.window as unknown as Window, root),
		/storageService/,
	);
	missingServices.dispose();
	const services = new InstantiationService();
	using configuration = new InMemoryConfigurationService();
	using languages = new LanguageService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(ILanguageService, languages);
	services.registerInstance(IHostColorSchemeService, {
		_serviceBrand: undefined,
		dark: false,
		highContrast: false,
		onDidChangeColorScheme: Event.None,
	});
	services.registerInstance(ITelemetryService, NullTelemetryService);
	const themes = services.createInstance(WorkbenchThemeService, root);
	themes.initialize();
	await themes.setColorTheme(lightColorTheme.id, 'themePicker');
	services.registerInstance(IThemeService, themes);
	const storage = new BrowserStorageService({
		ownerWindow: opener.window as unknown as Window,
		workspaceId: 'workspace',
		backend: opener.window.localStorage,
		flushInterval: 0,
	});
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IHostService, new TestHostService());
	const service = services.createInstance(BrowserAuxiliaryWindowService, opener.window as unknown as Window, root);
	const stateKey = 'auxiliaryEditorWindowState';
	const auxiliary = await service.open({ title: 'Detached Editor', width: 640, height: 480, stateKey });

	assert.equal(auxiliary.container.getAttribute('aria-label'), 'Detached Editor');
	assert.equal(auxiliary.window.document.documentElement.lang, 'zh-Hans');
	assert.equal(auxiliary.container.ownerDocument, popup.window.document);
	assert.ok(auxiliary.container instanceof opener.window.HTMLElement);
	const child = h(auxiliary.container.ownerDocument, 'div');
	auxiliary.container.append(child);
	assert.equal(child.ownerDocument, popup.window.document);
	assert.ok(child instanceof browserEnvironment.window.HTMLElement);
	assert.ok(isHTMLElement(child));
	assert.equal(auxiliary.container.classList.contains('ash-workbench'), true);
	assert.equal(auxiliary.container.classList.contains('ash-reduce-motion'), true);
	assert.equal(auxiliary.container.getAttribute('data-os'), 'windows');
	assert.equal(auxiliary.container.getAttribute('data-color-scheme'), lightColorTheme.colorScheme);
	const rename = h(auxiliary.container.ownerDocument, 'input');
	auxiliary.container.append(rename);
	rename.focus();
	assert.equal(auxiliary.container.classList.contains('window-drag-suspended'), true);
	assert.equal(root.classList.contains('window-drag-suspended'), false);
	rename.blur();
	assert.equal(auxiliary.container.classList.contains('window-drag-suspended'), false);
	rename.remove();
	assert.equal(
		popup.window
			.getComputedStyle(popup.window.document.documentElement)
			.getPropertyValue('--ash-editor-background'),
		lightColorTheme.getColorCss('editor.background'),
	);
	assert.match(popup.window.document.head.textContent ?? '', /mirrored/);
	assert.equal(service.getWindow(auxiliary.id), auxiliary);
	Object.defineProperties(popup.window, {
		outerWidth: { configurable: true, value: 740 },
		outerHeight: { configurable: true, value: 560 },
		innerWidth: { configurable: true, value: 724 },
		innerHeight: { configurable: true, value: 521 },
		screenX: { configurable: true, value: 120 },
		screenY: { configurable: true, value: 90 },
	});
	assert.deepEqual(auxiliary.createState(), {
		width: 740,
		height: 560,
		left: 120,
		top: 90,
		featureWidthOffset: 0,
		featureHeightOffset: 0,
	});
	let closed = 0;
	auxiliary.onDidClose(() => closed++);
	await themes.setColorTheme(highContrastDarkColorTheme.id, 'themePicker');
	root.classList.remove('ash-reduce-motion');
	root.classList.add('ash-underline-links');
	await nextTask();
	assert.equal(auxiliary.container.getAttribute('data-color-scheme'), highContrastDarkColorTheme.colorScheme);
	assert.equal(
		popup.window
			.getComputedStyle(popup.window.document.documentElement)
			.getPropertyValue('--ash-editor-background'),
		highContrastDarkColorTheme.getColorCss('editor.background'),
	);
	assert.equal(auxiliary.container.classList.contains('ash-reduce-motion'), false);
	assert.equal(auxiliary.container.classList.contains('ash-underline-links'), true);

	auxiliary[Symbol.dispose]();
	assert.equal(closed, 1);
	assert.equal(service.getWindow(auxiliary.id), undefined);
	nextPopup = reopenedPopup;
	const otherFeature = await service.open({ title: 'Voice', width: 400, height: 480 });
	assert.match(openFeatures, /width=400,height=480$/);
	const prepared: string[] = [];
	const approval = new DeferredPromise<boolean>();
	let allow = false;
	otherFeature.onBeforeUnload(event => {
		event.join(async () => { prepared.push('modal'); return allow || approval.p; });
		event.join(async () => { prepared.push('owner'); return false; });
		event.join(async () => { prepared.push('cleanup'); return true; });
	});
	const tryClose = () => reopenedPopup.window.dispatchEvent(new reopenedPopup.window.Event('beforeunload', { cancelable: true }));
	assert.equal(tryClose(), false);
	assert.equal(tryClose(), false);
	await approval.complete(false);
	await nextTask();
	assert.deepEqual(prepared, ['modal']);
	allow = true;
	assert.equal(tryClose(), false);
	await nextTask();
	assert.deepEqual(prepared, ['modal', 'modal', 'owner']);
	otherFeature.dispose();
	nextPopup = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost' });
	const reopened = await service.open({ stateKey });
	assert.match(openFeatures, /width=740,height=560,x=120,y=90/);
	reopened[Symbol.dispose]();
	nextPopup.window.close();
	service.dispose();
	themes.dispose();
	storage.dispose();
	services.dispose();
	opener.window.close();
	popup.window.close();
	reopenedPopup.window.close();
});

test('saveAll saves retained inactive panes without changing selection and respects sticky and untitled filters', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using resources = new DisposableStore();
		const registry = resources.add(new EditorPaneRegistry());
		const copies: TestWorkingCopy[] = [];
		const saved: { resource: string; options?: ISaveOptions; }[] = [];
		registry.registerEditorPane({
			id: 'test.save-all',
			name: 'Save All',
			canOpen: () => EditorPaneMatch.Default,
			create: () => {
				const copy = resources.add(new TestWorkingCopy(URI.file(`/project/${copies.length}.txt`)));
				copies.push(copy);
				return Object.assign(new TestEditorPane('test.save-all', copy), {
					save: async (options?: ISaveOptions) => {
						saved.push({ resource: copy.resource.toString(), options });
						await copy.save();
					},
				});
			},
		});
		const part = resources.add(createEditorPart(dom.window.document.body, { registry }));
		const first = input('/project/first.txt');
		const second = input('/project/second.txt');
		const untitled = { resource: URI.parse('untitled:/Draft') };
		await part.openEditor(first, { pinned: true });
		await part.openEditor(second, { pinned: true });
		await part.openEditor(untitled, { pinned: true });
		part.activeGroup.stickEditor(second);
		for (const copy of copies) {
			copy.markDirty();
		}
		const active = part.activeInput;
		const service = resources.add(new EditorService(part));
		assert.deepEqual(await service.saveAll({ reason: SaveReason.AUTO, excludeSticky: true }), {
			success: true,
			editors: [first],
		});
		assert.deepEqual(
			{ saved, active: part.activeInput, dirty: copies.map(copy => copy.isDirty) },
			{
				saved: [{ resource: copies[0]!.resource.toString(), options: { reason: SaveReason.AUTO } }],
				active,
				dirty: [false, true, true],
			},
		);
		assert.deepEqual(await service.saveAll(), { success: true, editors: [second] });
	} finally {
		dom.window.close();
	}
});

test('saveAll returns the saved untitled replacement and reports a cancelled Save As', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using resources = new DisposableStore();
		const registry = resources.add(new EditorPaneRegistry());
		const untitled = { resource: URI.parse('untitled:/Draft'), label: 'Draft' };
		const destination = URI.file('/project/draft.txt');
		const copy = resources.add(new TestWorkingCopy(untitled.resource));
		copy.markDirty();
		let target: URI | undefined;
		registry.registerEditorPane({
			id: 'test.save-as',
			name: 'Save As',
			canOpen: () => EditorPaneMatch.Default,
			create: () =>
				Object.assign(new TestEditorPane('test.save-as', copy), {
					saveAs: async () => {
						await copy.saveAs();
					},
				}),
		});
		const part = resources.add(
			createEditorPart(dom.window.document.body, {
				registry,
				saveAsResource: async () => target,
				replaceEditorResource: async (group, input, replacement) => {
					await group.replaceEditor(input, replacement);
				},
			}),
		);
		await part.openEditor(untitled);
		const service = resources.add(new EditorService(part));
		assert.deepEqual(await service.saveAll({ includeUntitled: true }), { success: false, editors: [] });
		assert.equal(copy.isDirty, true);
		target = destination;
		assert.deepEqual(await service.saveAll({ includeUntitled: true }), {
			success: true,
			editors: [{ resource: destination, label: 'draft.txt' }],
		});
		assert.equal(part.activeInput?.resource.toString(), destination.toString());
	} finally {
		dom.window.close();
	}
});

test('saveAll reports a still-dirty pane and propagates pane save failures', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using registry = new EditorPaneRegistry();
		using copy = new TestWorkingCopy(URI.file('/project/dirty.txt'));
		copy.markDirty();
		const pane = new TestEditorPane('test.save-failure', copy);
		registry.registerEditorPane({
			id: pane.id,
			name: 'Save',
			canOpen: () => EditorPaneMatch.Default,
			create: () => pane,
		});
		using part = createEditorPart(dom.window.document.body, { registry });
		await part.openEditor({ resource: copy.resource });
		using service = new EditorService(part);
		assert.deepEqual(await service.saveAll(), { success: false, editors: [] });
		pane.save = async () => {
			throw new Error('Save failed');
		};
		await assert.rejects(service.saveAll(), /Save failed/);
	} finally {
		dom.window.close();
	}
});

test('workspace shutdown saves an untitled editor through Save As before accepting the transition', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const untitled: IResourceEditorInput = { resource: URI.parse('untitled:/Draft'), label: 'Draft' };
	const destination = URI.file('/project/draft.txt');
	using copy = new TestWorkingCopy(untitled.resource);
	copy.markDirty();
	let savedTo: URI | undefined;
	registry.registerEditorPane({
		id: 'test.save-as',
		name: 'Save As',
		canOpen: () => EditorPaneMatch.Default,
		create: () =>
			Object.assign(new TestEditorPane('test.save-as', copy), {
				saveAs: async (target: URI) => {
					savedTo = target;
					await copy.saveAs();
				},
			}),
	});
	using editor = createEditorPart(dom.window.document.body, {
		registry,
		fileDialogService: new TestFileDialogService(ConfirmResult.SAVE),
		saveAsResource: async () => destination,
		replaceEditorResource: async (group, input, replacement) => {
			await group.replaceEditor(input, replacement);
		},
	});
	await editor.openEditor(untitled);
	assert.equal(await editor.confirmCloseAllEditors(), true);
	assert.equal(savedTo?.toString(), destination.toString());
	assert.equal(copy.saveCount, 0);
	assert.equal(editor.activeInput?.resource.toString(), destination.toString());
	dom.window.close();
});

class TestEditorPane extends EditorPane implements IEditorPane {
	readonly visibilities: boolean[] = [];
	inputError: Error | undefined;
	inputPromise: Promise<void> | undefined;
	inputSignal: AbortSignal | undefined;
	dimension: IDimension | undefined;
	focusCount = 0;
	saveCount = 0;
	readonly revealedRanges: Range[] = [];
	get disposed(): boolean {
		return this.isDisposed;
	}

	constructor(
		readonly id: string,
		readonly workingCopy?: IWorkingCopy,
	) {
		const services = createTestComponentServices(undefined);
		super(id, services.get(IThemeService), services.get(IStorageService));
		this._register(services);
	}

	public override create(parent: HTMLElement): void {
		const element = h(parent.ownerDocument, 'div');
		element.textContent = this.id;
		parent.append(element);
		super.create(element);
	}

	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.inputSignal = signal;
		if (this.inputError) throw this.inputError;
		await this.inputPromise;
	}

	public override clearInput(): void { }

	public override layout(dimension: IDimension): void {
		this.dimension = { width: dimension.width, height: dimension.height };
	}

	public override setVisible(visibility: boolean): void {
		super.setVisible(visibility);
		this.visibilities.push(visibility);
	}

	public override focus(): void {
		this.focusCount += 1;
	}

	revealRange(range: Range): void {
		this.revealedRanges.push(range);
	}

	async save(): Promise<void> {
		this.saveCount += 1;
	}
}

class TestSelectionPane extends TestEditorPane implements IEditorPaneWithSelection {
	private readonly selectionEmitter = this._register(new Emitter<EditorPaneSelectionChangeReason>());
	readonly onDidChangeSelection = this.selectionEmitter.event;
	private selection = new Range(1, 1, 1, 1);
	lastRestoreSource: TextEditorSelectionSource | undefined;

	getSelection(): Range {
		return this.selection;
	}

	setPosition(line: number, reason: EditorPaneSelectionChangeReason): void {
		this.selection = new Range(line, 1, line, 1);
		this.selectionEmitter.fire(reason);
	}

	restoreSelection(selection: Range, source: TextEditorSelectionSource): void {
		this.selection = selection;
		this.lastRestoreSource = source;
		switch (source) {
			case TextEditorSelectionSource.JUMP:
				this.selectionEmitter.fire(EditorPaneSelectionChangeReason.JUMP);
				break;
			case TextEditorSelectionSource.NAVIGATION:
				this.selectionEmitter.fire(EditorPaneSelectionChangeReason.NAVIGATION);
				break;
			default:
				this.selectionEmitter.fire(EditorPaneSelectionChangeReason.PROGRAMMATIC);
		}
	}
}

class TestViewStateEditorPane extends TestEditorPane implements IEditorPaneWithViewState {
	readonly viewStateTypeId = 'test.textView';
	viewState: unknown = null;
	restoredViewState: unknown;

	saveViewState(): unknown {
		return this.viewState;
	}
	restoreViewState(state: unknown): void {
		this.restoredViewState = state;
	}
}

class TestWorkingCopy extends Disposable implements IWorkingCopy {
	private readonly dirtyEmitter = this._register(new Emitter<void>());
	private readonly externalChangeEmitter = this._register(new Emitter<void>());
	private readonly contentEmitter = this._register(new Emitter<void>());
	private dirty = false;
	readonly typeId: string = 'textFile';
	readonly backupKind = 'text' as const;
	readonly onDidChangeDirty = this.dirtyEmitter.event;
	readonly onDidChangeExternalChange = this.externalChangeEmitter.event;
	readonly onDidChangeContent = this.contentEmitter.event;
	readonly hasExternalChange = false;
	saveCount = 0;
	revertCount = 0;

	constructor(readonly resource: URI) {
		super();
	}

	get isDirty(): boolean {
		return this.dirty;
	}
	backup(): string {
		return 'dirty';
	}
	restoreBackup(): void {
		this.markDirty();
	}
	markDirty(): void {
		if (this.dirty) return;
		this.dirty = true;
		this.dirtyEmitter.fire();
	}
	async save(): Promise<void> {
		this.saveCount += 1;
		this.markClean();
	}
	async saveAs(): Promise<void> {
		this.markClean();
	}
	async revert(): Promise<void> {
		this.revertCount += 1;
		this.markClean();
	}
	private markClean(): void {
		if (!this.dirty) return;
		this.dirty = false;
		this.dirtyEmitter.fire();
	}
}

class TestFileDialogService implements IFileDialogService {
	declare readonly _serviceBrand: undefined;
	async pickFolderAndOpen(): Promise<void> {
		throw new Error('Unexpected folder open');
	}
	async pickWorkspaceAndOpen(): Promise<void> {
		throw new Error('Unexpected workspace open');
	}
	readonly prompts: string[][] = [];
	private readonly results: ConfirmResult[];

	constructor(...results: ConfirmResult[]) {
		this.results = [...results];
	}

	async pickFileToSave(): Promise<never> {
		throw new Error('Unexpected Save As');
	}
	async showSaveDialog(): Promise<never> {
		throw new Error('Unexpected save dialog');
	}
	async showOpenDialog(): Promise<never> {
		throw new Error('Unexpected open dialog');
	}
	async showSaveConfirm(resources: readonly (string | URI)[]): Promise<ConfirmResult> {
		this.prompts.push(resources.map(resource => (typeof resource === 'string' ? resource : resource.fsPath)));
		return this.results.shift() ?? ConfirmResult.CANCEL;
	}
}

class TestAuxiliaryWindowService extends Disposable implements IAuxiliaryWindowService {
	declare readonly _serviceBrand: undefined;
	private readonly openEmitter = this._register(new Emitter<IAuxiliaryWindow>());
	readonly onDidOpenWindow = this.openEmitter.event;
	lastWindow: TestAuxiliaryWindow | undefined;

	async open(_options?: AuxiliaryWindowOpenOptions): Promise<IAuxiliaryWindow> {
		const auxiliary = this._register(new TestAuxiliaryWindow());
		this.lastWindow = auxiliary;
		this.openEmitter.fire(auxiliary);
		return auxiliary;
	}

	getWindow(id: number): IAuxiliaryWindow | undefined {
		return this.lastWindow?.id === id ? this.lastWindow : undefined;
	}
}

class TestAuxiliaryWindow extends Disposable implements IAuxiliaryWindow {
	readonly whenStylesHaveLoaded = Promise.resolve();
	readonly id = 42;
	private readonly dom = new JSDOM('<!doctype html><body><main></main></body>');
	private readonly willLayoutEmitter = this._register(new Emitter<IDimension>());
	private readonly layoutEmitter = this._register(new Emitter<IDimension>());
	private readonly beforeUnloadEmitter = this._register(new Emitter<AuxiliaryWindowBeforeUnloadEvent>());
	private readonly closeEmitter = this._register(new Emitter<void>());
	readonly onWillLayout = this.willLayoutEmitter.event;
	readonly onDidLayout = this.layoutEmitter.event;
	readonly onBeforeUnload = this.beforeUnloadEmitter.event;
	readonly onDidClose = this.closeEmitter.event;
	readonly window = this.dom.window as unknown as Window;
	readonly container = this.dom.window.document.querySelector<HTMLElement>('main')!;
	async focus(): Promise<void> { }

	constructor() {
		super();
		this.dom.window.HTMLElement.prototype.scrollTo = () => undefined;
		this._register(
			toDisposable(() => {
				this.closeEmitter.fire();
				this.dom.window.close();
			}),
		);
	}

	layout(): void {
		this.willLayoutEmitter.fire({ width: 800, height: 600 });
		this.layoutEmitter.fire({ width: 800, height: 600 });
	}

	createState(): {
		width: number;
		height: number;
		left: number;
		top: number;
		featureWidthOffset: number;
		featureHeightOffset: number;
	} {
		return { width: 800, height: 600, left: 0, top: 0, featureWidthOffset: 0, featureHeightOffset: 0 };
	}

	requestBeforeUnload(join: AuxiliaryWindowBeforeUnloadEvent['join'] = () => { }): string | undefined {
		let reason: string | undefined;
		this.beforeUnloadEmitter.fire({
			veto: candidate => {
				reason = candidate;
			},
			join,
		});
		return reason;
	}
}

function nextTask(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}

class TestKeybindingService implements IKeybindingService {
	declare readonly _serviceBrand: undefined;
	public enableKeybindingHoldMode(): Promise<void> | undefined {
		return undefined;
	}
	registerSchemaContribution(): IDisposable {
		return Disposable.None;
	}
	getKeybindings(): [] {
		return [];
	}
	private readonly _onDidUpdateKeybindings = new Emitter<void>();
	private readonly bindings = new Map<CommandId, ResolvedKeybinding>();

	readonly inChordMode = false;
	readonly onDidUpdateKeybindings = this._onDidUpdateKeybindings.event;

	set(command: CommandId, keybinding: Keybinding | undefined): void {
		if (keybinding) this.bindings.set(command, resolveKeybinding(keybinding));
		else this.bindings.delete(command);
		this._onDidUpdateKeybindings.fire();
	}

	resolveKeybinding(keybinding: Keybinding): ResolvedKeybinding {
		return resolveKeybinding(keybinding);
	}

	resolveUserBinding(_userBinding: string): ResolvedKeybinding | undefined {
		return undefined;
	}

	lookupKeybindings(command: CommandId, _context?: Context): readonly ResolvedKeybinding[] {
		const keybinding = this.lookupKeybinding(command);
		return keybinding ? [keybinding] : [];
	}

	lookupKeybinding(command: CommandId, _context?: Context): ResolvedKeybinding | undefined {
		return this.bindings.get(command);
	}

	dispose(): void {
		this._onDidUpdateKeybindings.dispose();
	}
}

function descriptor(
	id: string,
	defaultExtension: string,
	create: IEditorPaneDescriptor['create'],
): IEditorPaneDescriptor {
	return {
		id,
		name: id,
		canOpen: candidate =>
			candidate.resource.path.endsWith(defaultExtension) ? EditorPaneMatch.Default : EditorPaneMatch.Optional,
		create,
	};
}

function input(path: string): IResourceEditorInput {
	return { resource: URI.file(path) };
}

function trackPane(panes: TestEditorPane[], id: string): TestEditorPane {
	const pane = new TestEditorPane(id);
	panes.push(pane);
	return pane;
}

function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void; } {
	let resolvePromise!: (value: T) => void;
	const promise = new Promise<T>(resolve => {
		resolvePromise = resolve;
	});
	return { promise, resolve: resolvePromise };
}

test('ignored open errors leave the active file intact and report the original error', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const failure = new Error('Access denied');
	registry.registerEditorPane(
		descriptor('test.editor.working', '.ok', () => new TestEditorPane('test.editor.working')),
	);
	registry.registerEditorPane(
		descriptor('test.editor.failed', '.bad', () => {
			const pane = new TestEditorPane('test.editor.failed');
			pane.inputError = failure;
			return pane;
		}),
	);
	try {
		using editor = createEditorPart(dom.window.document.body, { registry });
		const working = input('C:/project/working.ok');
		await editor.openEditor(working);
		await assert.rejects(
			editor.openEditor(input('C:/project/failed.bad'), { ignoreError: true }),
			error => error === failure,
		);
		assert.deepEqual(editor.activeGroup.inputs, [working]);
		assert.equal(editor.domNode.querySelector('.ash-editor-open-error'), null);
	} finally {
		dom.window.close();
	}
});

test('cancelled opens do not create an error page', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('test.editor.cancelled', '.cancelled', () => {
			const pane = new TestEditorPane('test.editor.cancelled');
			pane.inputError = new CancellationError();
			return pane;
		}),
	);
	try {
		using editor = createEditorPart(dom.window.document.body, { registry });
		await assert.rejects(editor.openEditor(input('C:/project/document.cancelled')), CancellationError);
		assert.equal(editor.activeGroup.inputs.length, 0);
		assert.equal(editor.domNode.querySelector('.ash-editor-open-error'), null);
	} finally {
		dom.window.close();
	}
});

test('error pages render severity and run the supplied action without duplicating a tab', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	let attempts = 0;
	let editor: InstanceType<typeof EditorPart>;
	const resource = input('C:/project/document.custom');
	registry.registerEditorPane(
		descriptor('test.editor.custom', '.custom', () => {
			const pane = new TestEditorPane('test.editor.custom');
			if (attempts++ === 0) {
				pane.inputError = createEditorOpenError(
					'Choose a compatible viewer',
					[
						{
							id: 'test.openViewer',
							label: 'Use viewer',
							tooltip: '',
							enabled: true,
							run: () => editor.openEditor(resource),
						},
					],
					{ forceMessage: true, forceSeverity: Severity.Info },
				);
			}
			return pane;
		}),
	);
	try {
		editor = createEditorPart(dom.window.document.body, { registry });
		using editorLifetime = editor;
		await editor.openEditor(resource);
		const page = editor.domNode.querySelector<HTMLElement>('.ash-editor-open-error');
		assert.equal(page?.getAttribute('role'), 'status');
		assert.equal(page?.querySelector('h2')?.textContent, 'Choose a compatible viewer');
		assert.equal(page?.querySelector('[role="img"]')?.getAttribute('aria-label'), 'Information');
		assert.ok(page?.querySelector('.ash-icon-info'));
		editor.focus();
		const action = page?.querySelector<HTMLButtonElement>('button');
		assert.equal(action, dom.window.document.activeElement);
		action?.click();
		await nextTask();
		assert.deepEqual(
			{ pane: editor.activePane?.id, tabs: editor.activeGroup.inputs.length, attempts },
			{ pane: 'test.editor.custom', tabs: 1, attempts: 2 },
		);
	} finally {
		dom.window.close();
	}
});

test('the error dialog preference applies immediately and automatic opens remain quiet', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	let actionRuns = 0;
	registry.registerEditorPane(
		descriptor('test.editor.dialog', '.dialog', () => {
			const pane = new TestEditorPane('test.editor.dialog');
			pane.inputError = createEditorOpenError(
				'Choose a recovery action',
				[
					{
						id: 'test.recover',
						label: 'Recover',
						tooltip: '',
						enabled: true,
						run: () => {
							actionRuns++;
						},
					},
				],
				{ forceMessage: true, forceSeverity: Severity.Warning, allowDialog: true },
			);
			return pane;
		}),
	);
	try {
		using dialogs = new DialogService();
		using configurationService = new InMemoryConfigurationService();
		using editor = createEditorPart(dom.window.document.body, {
			registry,
			dialogService: dialogs,
			configurationService,
		});
		await editor.openEditor(input('C:/project/restored.dialog'));
		assert.equal(dialogs.model.dialogs.length, 0);
		await assert.rejects(configurationService.updateValue(EditorOpenErrorDialogConfiguration, 'false'), TypeError);
		await configurationService.updateValue(EditorOpenErrorDialogConfiguration, false);
		const quietInput = input('C:/project/quiet.dialog');
		await editor.openEditor(quietInput, { source: EditorOpenSource.USER });
		assert.equal(dialogs.model.dialogs.length, 0);
		assert.equal(editor.activeInput, quietInput);
		assert.equal(editor.activePane?.id, 'workbench.editor.openError');
		await configurationService.updateValue(EditorOpenErrorDialogConfiguration, undefined);
		const opening = editor.openEditor(input('C:/project/chosen.dialog'), { source: EditorOpenSource.USER });
		await nextTask();
		const dialog = dialogs.model.dialogs[0];
		assert.equal(dialog?.request.message, 'Choose a recovery action');
		assert.equal(dialog?.request.kind, 'choice');
		if (dialog?.request.kind === 'choice') {
			assert.deepEqual(dialog.request.buttons, ['Recover']);
			assert.equal(dialog.request.cancelButton, 'Dismiss');
		}
		dialog?.close({ button: DialogResult.Primary, buttonIndex: 0 });
		await opening;
		assert.equal(actionRuns, 1);
		assert.equal(dialogs.model.dialogs.length, 0);
	} finally {
		dom.window.close();
	}
});

for (const [forceSeverity, severity] of [
	[undefined, DialogSeverity.Error],
	[Severity.Info, DialogSeverity.Info],
	[Severity.Warning, DialogSeverity.Warning],
] as const) {
	test(`editor open errors use a standard ${severity} message without enabled recovery actions`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		const registry = new EditorPaneRegistry();
		registry.registerEditorPane(
			descriptor('test.editor.dialog', '.dialog', () => {
				const pane = new TestEditorPane('test.editor.dialog');
				pane.inputError = forceSeverity !== undefined
					? createEditorOpenError(
						'Unavailable',
						[
							{
								id: 'test.recover',
								label: 'Recover',
								tooltip: '',
								enabled: false,
								run: () => assert.fail('Disabled recovery must not run'),
							},
						],
						{ allowDialog: true, forceSeverity },
					)
					: new Error('Unavailable');
				return pane;
			}),
		);
		try {
			using dialogs = new DialogService();
			using editor = createEditorPart(dom.window.document.body, { registry, dialogService: dialogs });
			const resource = input('C:/project/unavailable.dialog');
			const opening = editor.openEditor(resource, { source: EditorOpenSource.USER });
			await nextTask();
			const dialog = dialogs.model.dialogs[0];
			assert.equal(dialog?.request.kind, 'message');
			assert.equal(dialog.request.severity, severity);
			assert.equal(dialog.request.primaryButton, 'OK');
			assert.equal(dialog.request.message, 'Unable to open unavailable.dialog');
			assert.equal(dialog.request.detail, forceSeverity !== undefined ? 'Unavailable' : undefined);
			dialog?.cancel();
			await opening;
			assert.equal(dialogs.model.dialogs.length, 0);
			assert.equal(editor.activeInput, resource);
			assert.equal(editor.activePane?.id, 'workbench.editor.openError');
		} finally {
			dom.window.close();
		}
	});
}

test('modal file failures use the same retryable error page', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	const registry = new EditorPaneRegistry();
	let attempts = 0;
	registry.registerEditorPane(
		descriptor('test.editor.modalRetry', '.retry', () => {
			const pane = new TestEditorPane('test.editor.modalRetry');
			if (attempts++ === 0) pane.inputError = new Error('Temporarily unavailable');
			return pane;
		}),
	);
	try {
		using editor = createEditorPart(dom.window.document.body, { registry });
		await editor.openEditor(input('C:/project/modal.retry'), {}, 'modalGroup');
		assert.equal(editor.isModalEditorVisible, true);
		const error = dom.window.document.querySelector('.ash-modal-editor .ash-editor-open-error');
		assert.ok(error);
		error.querySelector<HTMLButtonElement>('button')?.click();
		await nextTask();
		assert.equal(editor.activePane?.id, 'test.editor.modalRetry');
		assert.equal(dom.window.document.querySelector('.ash-modal-editor .ash-editor-open-error'), null);
	} finally {
		dom.window.close();
	}
});

test('a missing file offers creation and retries into the same pinned tab', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	const missing = input('C:/project/missing.txt');
	let created = false;
	registry.registerEditorPane(
		descriptor('test.editor.missing', '.txt', () => {
			const pane = new TestEditorPane('test.editor.missing');
			if (!created) pane.inputError = new FileNotFoundError(missing.resource);
			return pane;
		}),
	);
	const files = {
		createFile: async (resource: URI, existing: string) => {
			assert.equal(resource.toString(), missing.resource.toString());
			assert.equal(existing, 'error');
			created = true;
		},
	} as unknown as IFileService;
	try {
		using editor = createEditorPart(dom.window.document.body, { registry, fileService: files });
		await editor.openEditor(missing, { pinned: false });
		const create = [...editor.domNode.querySelectorAll<HTMLButtonElement>('.ash-editor-open-error button')].find(
			button => button.textContent === 'Create file',
		);
		assert.ok(create);
		create.click();
		await nextTask();
		assert.deepEqual(
			{
				created,
				pane: editor.activePane?.id,
				count: editor.activeGroup.inputs.length,
				preview: editor.activeGroup.isPreview(missing),
			},
			{ created: true, pane: 'test.editor.missing', count: 1, preview: false },
		);
	} finally {
		dom.window.close();
	}
});

function createEditorParts(
	main: ConstructorParameters<typeof EditorParts>[0],
	windows: ConstructorParameters<typeof EditorParts>[1],
	factory: ConstructorParameters<typeof EditorParts>[2],
	accessibility: IAccessibilityService,
	storage: IStorageService,
): InstanceType<typeof EditorParts> {
	const services = editorTestServices.add(
		createTestEditorServices(undefined, undefined, main.domNode.ownerDocument, storage),
	);
	services.registerInstance(IAccessibilityService, accessibility);
	const parts = services.createInstance(EditorParts, main, windows, factory);
	services.registerSingleton(IEditorService, () => new EditorService(parts));
	services.registerSingleton(ICodeEditorService, () => services.createInstance(CodeEditorService));
	services.registerSingleton(ICommandService, () => new CommandService(services));
	registerCodeEditorServices(services);
	return parts;
}

for (const scenario of [
	{
		root: URI.file('/work/client'),
		file: URI.file('/work/client/src/first.test.ts'),
		os: OperatingSystem.Linux,
		path: '/work/client/src/first.test.ts',
		relative: 'src/first.test.ts',
		directory: 'src',
		folder: '/work/client',
		filename: 'first.test.ts',
		stem: 'first.test',
	},
	{
		root: URI.from({ scheme: 'file', path: '/C:/work/client' }),
		file: URI.from({ scheme: 'file', path: '/c:/WORK/client/src/first.test.ts' }),
		os: OperatingSystem.Windows,
		path: 'C:\\WORK\\client\\src\\first.test.ts',
		relative: 'src\\first.test.ts',
		directory: 'src',
		folder: 'C:\\work\\client',
		filename: 'first.test.ts',
		stem: 'first.test',
	},
	{
		root: URI.from({ scheme: 'file', authority: 'build', path: '/share/client' }),
		file: URI.from({ scheme: 'file', authority: 'build', path: '/share/client/src/first.test.ts' }),
		os: OperatingSystem.Windows,
		path: '\\\\build\\share\\client\\src\\first.test.ts',
		relative: 'src\\first.test.ts',
		directory: 'src',
		folder: '\\\\build\\share\\client',
		filename: 'first.test.ts',
		stem: 'first.test',
	},
	{
		root: URI.from({ scheme: 'ash-remote', authority: 'build', path: '/srv/client' }),
		file: URI.from({ scheme: 'ash-remote', authority: 'build', path: '/srv/client/src/file\\name.ts' }),
		os: OperatingSystem.Linux,
		path: '/srv/client/src/file\\name.ts',
		relative: 'src/file\\name.ts',
		directory: 'src',
		folder: '/srv/client',
		filename: 'file\\name.ts',
		stem: 'file\\name',
	},
]) {
	test(`execution file variables retain the active editor snapshot while host data awaits for ${scenario.file.toString()}`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' });
		try {
			using registry = new EditorPaneRegistry();
			using registration = registry.registerEditorPane(
				descriptor('ash.test.executionFile', '.ts', () => new TestEditorPane('ash.test.executionFile')),
			);
			using services = createTestEditorServices(undefined, undefined, dom.window.document);
			using main = createEditorPart(dom.window.document.body, { registry }, services);
			using windows = new TestAuxiliaryWindowService();
			using storage = new BrowserStorageService({
				ownerWindow: dom.window as unknown as Window,
				workspaceId: 'execution-file',
				flushInterval: 0,
			});
			using accessibility = new AccessibilityService({
				root: dom.window.document.body,
				contextKeyService: services.get(IContextKeyService),
				configurationService: services.get(IConfigurationService),
			});
			using parts = createEditorParts(
				main,
				windows,
				container => createAuxiliaryPart(container, registry),
				accessibility,
				storage,
			);
			using editors = new EditorService(parts);
			using codeEditors = new CodeEditorService(editors);
			using workspace = new TestWorkspaceService({
				id: 'execution-file',
				folders: [{ id: 'client', name: 'Client', uri: scenario.root, index: 0 }],
			});
			const base = createDisconnectedRendererApi();
			const entered = new DeferredPromise<void>();
			const environment = new DeferredPromise<Record<string, string>>();
			using executionServices = services.createChild(
				new ServiceCollection(
					...testWorkbenchHostServices({ ...base, appServer: { ...base.appServer, operatingSystem: scenario.os, isAvailable: true } }).entries(),
					[IWorkspaceContextService, workspace],
					[IEditorService, editors],
					[ICodeEditorService, codeEditors],
					[
						ITerminalProcessService,
						{
							getEnvironment: async () => {
								void entered.complete(undefined);
								return environment.p;
							},
						},
					],
				),
			);
			executionServices.registerSingleton(IPathService, () =>
				executionServices.createInstance(BrowserPathService),
			);
			executionServices.registerSingleton(ICommandService, () => new CommandService(executionServices));
			executionServices.registerSingleton(ILabelService, () => executionServices.createInstance(LabelService));
			executionServices.registerSingleton(IConfigurationResolverService, () =>
				executionServices.createInstance(ConfigurationResolverService),
			);
			const resolver = executionServices.get(IConfigurationResolverService);
			using localization = toDisposable(resetNlsResolver);
			initializeTestLocalization('zh-CN');
			await assert.rejects(resolver.resolveAsync(workspace.getWorkspace().folders[0], '${file}'), {
				message: '无法解析“file”：请在活动编辑器中打开文件。',
			});
			await editors.openEditor({ resource: scenario.file });
			const pending = resolver.resolveAsync(workspace.getWorkspace().folders[0], {
				file: '${file}',
				relative: '${relativeFile:Client}',
				directory: '${relativeFileDirname}',
				folder: '${fileWorkspaceFolder}',
				folderName: '${fileWorkspaceFolderBasename}',
				parent: '${fileDirnameBasename}',
				filename: '${fileBasename}',
				stem: '${fileBasenameNoExtension}',
				extension: '${fileExtname}',
				environment: '${env:MODE}',
			});
			await entered.p;
			await editors.openEditor({ resource: URI.joinPath(scenario.root, 'changed.ts') });
			void environment.complete({ MODE: '${file}' });
			// Nested environment values use the same expression and captured file
			// even after the active editor changes while this resolution awaits IO.
			assert.deepEqual(await pending, {
				file: scenario.path,
				relative: scenario.relative,
				directory: scenario.directory,
				folder: scenario.folder,
				folderName: 'client',
				parent: 'src',
				filename: scenario.filename,
				stem: scenario.stem,
				extension: '.ts',
				environment: scenario.path,
			});
			assert.equal(
				editors.activeEditor?.resource.toString(),
				URI.joinPath(scenario.root, 'changed.ts').toString(),
			);
			assert.equal(
				await resolver.resolveAsync(workspace.getWorkspace().folders[0], '${relativeFileDirname}'),
				'.',
			);
			await assert.rejects(resolver.resolveAsync(workspace.getWorkspace().folders[0], '${selectedText}'), {
				message: '无法解析“selectedText”：请在活动文本编辑器中选择文本或位置。',
			});
			await editors.openEditor({ resource: URI.joinPath(scenario.root, '..', 'outside.ts') });
			await assert.rejects(resolver.resolveAsync(workspace.getWorkspace().folders[0], '${fileWorkspaceFolder}'), {
				message: '无法解析“fileWorkspaceFolder”：活动文件不属于已打开的工作区文件夹。',
			});
		} finally {
			dom.window.close();
		}
	});
}

test('recent file history retains closed resources and restores workspace history', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const registry = new EditorPaneRegistry();
	registry.registerEditorPane(
		descriptor('test.editor.recentHistory', '.ts', () => new TestEditorPane('test.editor.recentHistory')),
	);
	try {
		using editor = createEditorPart(dom.window.document.body, { registry });
		using services = createTestEditorServices(undefined, undefined, dom.window.document);
		services.registerInstance(IEditorPart, editor);
		const first = input('C:\\project\\first.ts');
		const second = input('C:\\project\\second.ts');
		const history = services.createInstance(HistoryService);
		try {
			await editor.openEditor(first, { pinned: true });
			await editor.openEditor(second, { pinned: true });
			await editor.openEditor(first, { pinned: true });
			await editor.activeGroup.closeEditor(first, { skipConfirmation: true });
			assert.deepEqual(
				history.getHistory().map(entry => entry.resource.toString()),
				[second.resource.toString(), first.resource.toString()],
			);
		} finally {
			history.dispose();
		}
		using restored = services.createInstance(HistoryService);
		assert.deepEqual(
			restored.getHistory().map(entry => entry.resource.toString()),
			[second.resource.toString(), first.resource.toString()],
		);
	} finally {
		dom.window.close();
	}
});

suite('Auxiliary editor lifecycle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const outcome of ['switch tab', 'close source', 'dispose parts'] as const) {
		test(`opening an auxiliary window handles ${outcome} before popup readiness`, async () => {
			const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
			try {
				using services = createTestEditorServices(undefined, undefined, dom.window.document);
				using registry = new EditorPaneRegistry();
				using registration = registry.registerEditorPane(
					descriptor('test.detached', '.ts', () => new TestEditorPane('test.detached')),
				);
				using main = services.createInstance(EditorPart, dom.window.document.body, { registry });
				using windows = new TestAuxiliaryWindowService();
				const ready = deferred<void>();
				const open = windows.open.bind(windows);
				windows.open = async () => {
					await ready.promise;
					return open();
				};
				services.registerInstance(IAccessibilityService, {
					onDidChangeScreenReaderOptimized: Event.None,
					isScreenReaderOptimized: () => false,
				} as unknown as IAccessibilityService);
				using parts = services.createInstance(
					EditorParts,
					main,
					windows,
					(container: HTMLElement) => createAuxiliaryPart(container, registry, services),
				);
				services.registerSingleton(IEditorService, () => new EditorService(parts));
				services.registerSingleton(ICodeEditorService, () => services.createInstance(CodeEditorService));
				services.registerSingleton(ICommandService, () => new CommandService(services));
				registerCodeEditorServices(services);
				const original = input('/project/original.ts');
				const newer = input('/project/newer.ts');
				await main.openEditor(original);
				const moving = parts.openEditorsInNewWindow([parts.getEditorState().activeEditor!], 'move');
				if (outcome === 'switch tab') await main.openEditor(newer);
				else if (outcome === 'close source') await main.closeEditor(original);
				else parts.dispose();
				ready.resolve(undefined);
				if (outcome === 'dispose parts') {
					await assert.rejects(moving, /disposed while opening/);
					assert.equal(windows.lastWindow?.isDisposed, true);
					assert.deepEqual(main.activeGroup.inputs, [original]);
				} else {
					const target = await moving;
					if (outcome === 'switch tab') {
						assert.deepEqual([main.activeGroup.inputs, target?.activeGroup.inputs], [[newer], [original]]);
					} else {
						assert.equal(target, undefined);
						assert.equal(parts.parts.length, 1);
						assert.equal(windows.lastWindow?.isDisposed, true);
					}
				}
			} finally {
				dom.window.close();
			}
		});
	}

	for (const failure of ['factory', 'chrome'] as const) {
		test(`failed auxiliary ${failure} creation releases the window and editor resources`, async () => {
			const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
			try {
				using services = createTestEditorServices(undefined, undefined, dom.window.document);
				using registry = new EditorPaneRegistry();
				using main = services.createInstance(EditorPart, dom.window.document.body, { registry });
				using windows = new TestAuxiliaryWindowService();
				let failedPart: import('../../editorPart.js').IEditorPart | undefined;
				services.registerInstance(IAccessibilityService, {
					onDidChangeScreenReaderOptimized: Event.None,
					isScreenReaderOptimized: () => false,
				} as unknown as IAccessibilityService);
				using parts = services.createInstance(
					EditorParts,
					main,
					windows,
					(container: HTMLElement) => {
						if (failure === 'factory') throw new Error('Factory failed');
						const creation = createAuxiliaryPart(container, registry, services);
						failedPart = creation.part;
						creation.titlebar.updateOptions = () => {
							throw new Error('Chrome failed');
						};
						return creation;
					},
				);
				await assert.rejects(parts.createAuxiliaryEditorPart(), /failed/i);
				assert.equal(windows.lastWindow?.isDisposed, true);
				assert.deepEqual(parts.parts, [main]);
				assert.equal(parts.activePart, main);
				assert.equal(failedPart?.domNode.isConnected ?? false, false);
			} finally {
				dom.window.close();
			}
		});
	}
});

for (const target of ['activeGroup', 'modalGroup'] as const) {
	for (const replacement of ['open', 'close'] as const) {
		test(`editor service completes superseded ${target} navigation after ${replacement} without taking focus`, async () => {
			const dom = new JSDOM('<!doctype html><body><button>Origin</button></body>');
			dom.window.HTMLElement.prototype.scrollTo = () => undefined;
			using registry = new EditorPaneRegistry();
			const pending = deferred<void>();
			const started = deferred<void>();
			registry.registerEditorPane(
				descriptor('test.slow', '.slow', () => {
					const pane = new TestEditorPane('test.slow');
					pane.inputPromise = pending.promise;
					started.resolve(undefined);
					return pane;
				}),
			);
			registry.registerEditorPane(descriptor('test.ready', '.ready', () => new TestEditorPane('test.ready')));
			try {
				using editor = createEditorPart(dom.window.document.body, { registry });
				dom.window.document.body.append(editor.domNode);
				using service = new EditorService(editor);
				await service.openEditor(input('C:/project/previous.ready'), undefined, target);
				const opening = service.openEditor(
					{ resource: URI.parse('ash-agent-trace:/import.slow') },
					undefined,
					target,
				);
				// Observe the old result immediately so a deliberately rejected regression
				// does not become an unrelated unhandled rejection while replacing it.
				const result = opening.catch(error => error);
				await started.promise;
				if (replacement === 'open') await service.openEditor(input('C:/project/new.ready'), undefined, target);
				else if (target === 'modalGroup') editor.dispose();
				else await editor.setContent(h(dom.window.document, 'div'));
				const origin = dom.window.document.querySelector<HTMLButtonElement>(
					target === 'modalGroup' && replacement === 'open' ? '.ash-modal-editor button' : 'body > button',
				)!;
				origin.focus();
				pending.resolve(undefined);
				assert.equal(await result, undefined);
				assert.equal(dom.window.document.activeElement, origin);
				assert.equal(editor.domNode.querySelector('.ash-editor-open-error'), null);
			} finally {
				pending.resolve(undefined);
				dom.window.close();
			}
		});
	}
}

test('editor service keeps real failures and explicitly requested cancellation failures with its caller', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using registry = new EditorPaneRegistry();
	const failure = new Error('Real open failure');
	const cancellation = new CancellationError();
	for (const [extension, error] of [
		['bad', failure],
		['cancelled', cancellation],
	] as const) {
		registry.registerEditorPane(
			descriptor(`test.${extension}`, `.${extension}`, () => {
				const pane = new TestEditorPane(`test.${extension}`);
				pane.inputError = error;
				return pane;
			}),
		);
	}
	try {
		using editor = createEditorPart(dom.window.document.body, { registry });
		using service = new EditorService(editor);
		await assert.rejects(
			service.openEditor(input('C:/project/document.bad'), { ignoreError: true }),
			error => error === failure,
		);
		await assert.rejects(
			service.openEditor(input('C:/project/document.cancelled'), { ignoreError: true }),
			error => error === cancellation,
		);
		await service.openEditor(input('C:/project/document.cancelled'));
		assert.equal(editor.activeGroup.inputs.length, 0);
	} finally {
		dom.window.close();
	}
});

test('layout listeners observe registered groups throughout grid structure changes and restoration', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using editor = createEditorPart(dom.window.document.body, { registry });
	editor.layout(new Dimension(900, 600));
	const errors: unknown[] = [];
	const layouts: number[][] = [];
	using listener = editor.onDidLayout(() => {
		try {
			assert.ok(editor.getSize(editor.activeGroup).width >= 0);
			layouts.push(editor.groups.map(group => {
				assert.equal(typeof editor.isGroupVisible(group.id), 'boolean');
				assert.ok(editor.getSize(group).width >= 0);
				return group.id;
			}));
			editor.setEditorContentVisible(true);
		} catch (error) {
			errors.push(error);
		}
	});
	const first = editor.activeGroup;
	const second = editor.addGroup(first.id, GroupDirection.RIGHT);
	assert.deepEqual(errors, []);
	const third = editor.addGroup(second.id, GroupDirection.DOWN);
	editor.moveGroup(first, third, GroupDirection.DOWN);
	const saved = editor.createState('documents', [first.id]);
	editor.restoreLayout(saved.layout!, new Map([[second.id, second.id], [third.id, third.id]]));
	editor.activateGroup(second.id);
	await editor.removeGroup(second);
	await editor.applyState(saved, { preserveGroups: [first.id], preserveFocus: true });
	assert.deepEqual(errors, []);
	assert.ok(layouts.length > 0);
	assert.ok(layouts.every(groups => groups.length > 0));
	assert.deepEqual(layouts.at(-1), editor.groups.map(group => group.id));
});

test('EditorPart distributes equal groups and splits only the selected group after manual resizing', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using editor = createEditorPart(dom.window.document.body, { registry });
	editor.layout({ width: 1200, height: 500 });
	const first = editor.activeGroup;
	const second = editor.addGroup(first.id, GroupDirection.RIGHT);
	const third = editor.addGroup(second.id, GroupDirection.RIGHT);
	const widths = () => editor.groups.map(group => editor.getSize(group).width);
	assert.deepEqual(widths(), [400, 400, 400]);
	editor.setSize(first.id, { width: 300, height: 500 });
	editor.addGroup(third.id, GroupDirection.RIGHT);
	assert.deepEqual(widths(), [300, 400, 250, 250]);
});

test('maximizing a group preserves hidden groups, saved layout and activation recovery', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using context = new ContextKeyService();
	using editor = createEditorPart(dom.window.document.body, { registry, contextKeyService: context });
	editor.layout({ width: 900, height: 500 });
	const first = editor.activeGroup;
	const second = editor.addGroup(first.id, GroupDirection.RIGHT);
	const hidden = editor.addGroup(second.id, GroupDirection.DOWN);
	editor.setGroupVisible(hidden.id, false);
	const layout = editor.createState('before').layout;
	const pane = second.domNode.parentElement;
	editor.toggleMaximizeGroup(second);
	assert.equal(editor.hasMaximizedGroup(), true);
	assert.deepEqual(
		editor.groups.map(group => editor.isGroupVisible(group.id)),
		[false, true, false],
	);
	assert.equal(context.getContext(second.domNode).getValue('editorPartMaximizedEditorGroup'), true);
	const maximized = editor.createState('maximized').layout!;
	const column = maximized.root.data[1]!;
	assert.ok(column.type === 'branch' && column.data[0]?.type === 'leaf' && column.data[0].maximized);
	editor.toggleMaximizeGroup(second);
	assert.deepEqual(editor.createState('restored').layout, layout);
	assert.equal(second.domNode.parentElement, pane);
	assert.equal(editor.hasMaximizedGroup(), false);
	assert.deepEqual(
		editor.groups.map(group => editor.isGroupVisible(group.id)),
		[true, true, false],
	);
	editor.toggleMaximizeGroup(second);
	editor.activateGroup(first.id);
	assert.equal(editor.hasMaximizedGroup(), false);
	assert.equal(editor.isGroupVisible(first.id), true);
	editor.toggleMaximizeGroup(first);
	const created = editor.addGroup(first.id, GroupDirection.RIGHT);
	assert.equal(editor.hasMaximizedGroup(), false);
	assert.equal(editor.isGroupVisible(created.id), true);
});

test('disabling preview pins existing previews and keeps subsequent preview opens', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.previewToggle', '.ts', () => new TestEditorPane('ash.test.previewToggle')),
	);
	using configuration = new InMemoryConfigurationService();
	using context = new ContextKeyService();
	using editor = createEditorPart(dom.window.document.body, {
		registry,
		configurationService: configuration,
		contextKeyService: context,
	});
	const first = input('C:/project/preview-first.ts');
	await editor.openEditor(first, { pinned: false });
	assert.equal(editor.activeGroup.isPreview(first), true);
	await configuration.updateValue('workbench.editor.enablePreview', false);
	assert.equal(editor.activeGroup.isPreview(first), false);
	await editor.openEditor(input('C:/project/preview-second.ts'), { pinned: false });
	assert.equal(editor.activeGroup.inputs.length, 2);
	assert.equal(
		context.getContext(editor.activeGroup.domNode).getValue('config.workbench.editor.enablePreview'),
		false,
	);
	await configuration.updateValue('workbench.editor.enablePreview', true);
	const third = input('C:/project/preview-third.ts');
	await editor.openEditor(third, { pinned: false });
	assert.equal(editor.activeGroup.isPreview(third), true);
});

test('ordered editor state reads do not resolve every tab identity again', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	using registry = new EditorPaneRegistry();
	using registration = registry.registerEditorPane(
		descriptor('ash.test.orderedState', '.ts', () => new TestEditorPane('ash.test.orderedState')),
	);
	using editor = createEditorPart(dom.window.document.body, { registry });
	let resourceReads = 0;
	const inputs = Array.from({ length: 32 }, (_, index): IResourceEditorInput => {
		const value = input(`C:/project/item${index}.ts`);
		return {
			...value,
			get resource() {
				resourceReads++;
				return value.resource;
			},
		};
	});
	for (const value of inputs) await editor.openEditor(value, { pinned: true });
	resourceReads = 0;
	const states = editor.activeGroup.editors;
	assert.equal(
		resourceReads,
		0,
		'already identified entries need no repeated URI lookup to read their order and active state',
	);
	assert.deepEqual(
		states.map(state => ({ input: state.editor, index: state.index, active: state.isActive })),
		inputs.map((input, index) => ({ input, index, active: index === inputs.length - 1 })),
	);
	await editor.openEditor(inputs[3]!);
	await editor.activeGroup.moveEditorTo(inputs[3]!, editor.activeGroup, 0);
	const reordered = [inputs[3]!, ...inputs.filter((_, index) => index !== 3)];
	resourceReads = 0;
	const moved = editor.activeGroup.editors;
	assert.equal(resourceReads, 0);
	assert.deepEqual(
		moved.map(state => ({ input: state.editor, index: state.index, active: state.isActive })),
		reordered.map((input, index) => ({ input, index, active: index === 0 })),
	);
});
