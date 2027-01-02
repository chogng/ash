import { IArtifactWriteService } from '../../../platform/artifactCatalog/common/artifactWrites.js';
import { WebArtifactWrites } from '../../../platform/artifactCatalog/browser/webArtifactWrites.js';
import { artifactFilesRoot } from '../../../platform/artifactCatalog/common/artifactFiles.js';
import { dirname } from '../../../base/common/resources.js';
import { OperatingSystem } from '../../../base/common/platform.js';
import { BrowserKeyboardLayoutService } from '../../../workbench/services/keybinding/browser/keyboardLayoutService.js';
import { WorkbenchKeybindingService } from '../../../workbench/services/keybinding/browser/keybindingService.js';
import { testSessionPanes } from './testSessionPanes.js';
import { EXPORT_CREATED_ARTIFACT_COMMAND_ID, SHARE_CREATED_ARTIFACT_COMMAND_ID } from '../../common/sessionCommands.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import type { IShareSource } from '../../contrib/share/browser/share.js';
import { chatCreationKinds } from '../../../workbench/services/sessions/common/session.js';
import { DOCX_CONTENT_TYPE, IDocsService } from '../../contrib/docs/common/docs.js';
import { constObservable } from '../../../base/common/observable.js';
import { canvasObjectLink } from '../../contrib/canvas/common/model/canvasInteractions.js';
import { DocumentCommands } from '../../contrib/canvas/common/commands/documentCommands.js';
import { IHostService } from '../../../workbench/services/host/browser/host.js';
import { TestHostService } from '../../../workbench/services/host/test/browser/testHostService.js';
import type { CanvasShape } from '../../contrib/canvas/common/model/canvasDocument.js';
import { canvasParentDelta, flattenCanvasShapes } from '../../contrib/canvas/common/model/canvasShapes.js';
import { toCanvasVectorNetwork, withCanvasVectorNetwork } from '../../contrib/canvas/common/model/canvasVectorNetwork.js';
import { InMemoryFileSystemProvider } from '../../../platform/files/common/inMemoryFilesystemProvider.js';
import { createTestFileService } from '../../../workbench/test/common/testEditorServices.js';
import { IAssetService } from '../../../platform/assets/common/assetService.js';
import { IArtifactCatalogService, type ArtifactResource } from '../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { createTestArtifactCatalogService, createTestDocsService } from '../common/testArtifactCatalogService.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createHash } from 'node:crypto';
import { generateUuid } from '../../../base/common/uuid.js';
import { Separator } from '../../../base/common/actions.js';
import { test, setup, teardown, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { IActionViewItemService } from '../../../platform/actions/browser/actionViewItemService.js';
import { IMenuService } from '../../../platform/actions/common/actions.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { getSingletonServiceDescriptors } from '../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { ConfigurationTarget, IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { darkColorTheme, lightColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { TestConfigurationService as WorkbenchConfigurationService, TestWorkspaceService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { CanvasConfiguration } from '../../contrib/canvasEditor/common/canvasEditorConfiguration.js';
import { canvasModes, CanvasWorkspaceId } from '../../contrib/canvas/common/canvasKinds.js';
import { CanvasEditorMode, CanvasTool } from '../../contrib/canvasEditor/common/canvasEditorModes.js';
import { Emitter, Event as AshEvent, Event } from '../../../base/common/event.js';
import { URI } from '../../../base/common/uri.js';
import { ContextMenuMenuDelegate } from '../../../platform/contextview/browser/contextMenuService.js';
import type { IContextMenuDelegate } from '../../../base/browser/contextmenu.js';
import { IContextMenuService, IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../platform/contextview/browser/contextViewService.js';
import { ConfirmResult, IDialogService, IFileDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { FileKind, FileRevisionConflictError, FileNotFoundError, IFileService, type IFileChangeEvent, type IFileWriteRequest, type IFileSystemProvider, type IFileWriteOptions, type IFileWriteResult, FileSystemProviderCapabilities } from '../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { BrowserWorkingCopyService } from '../../../workbench/services/workingCopy/browser/browserWorkingCopyService.js';
import { IWorkingCopyService } from '../../../workbench/services/workingCopy/common/workingCopyService.js';

import { AbstractLifecycleService } from '../../../workbench/services/lifecycle/common/lifecycleService.js';
import { ILogService, NullLoggerService } from '../../../platform/log/common/log.js';
import { ILifecycleService, LifecyclePhase, StartupKind, type IBeforeShutdownEvent } from '../../../workbench/services/lifecycle/common/lifecycle.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { IOpenerService } from '../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { UserDataProfileService } from '../../../workbench/services/userDataProfile/browser/userDataProfileService.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { setARIAContainer } from '../../../base/browser/ui/aria/aria.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../workbench/services/notification/test/common/testNotificationService.js';
import type { ChatContextAttachment } from '../../../workbench/services/chat/common/chatContextService.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IEditorService } from '../../../workbench/services/editor/common/editorService.js';
import { IAgentWindowService } from '../../../workbench/services/sessions/common/agentWindowService.js';
import { AccessibilityService } from '../../../platform/accessibility/browser/accessibilityService.js';
import { AccessibilityConfiguration, IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { BrowserClipboardService } from '../../../platform/clipboard/browser/clipboardService.js';
import { IClipboardService } from '../../../platform/clipboard/common/clipboardService.js';
import { HoverService, IHoverService } from '../../../platform/hover/browser/hoverService.js';
import { BrowserLayoutService, ILayoutService } from '../../../platform/layout/browser/layoutService.js';
import { IQuickInputService } from '../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../platform/quickinput/test/browser/testQuickInputService.js';

const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
function mediaQuery(media: string, matches: boolean): MediaQueryList {
	return Object.assign(new browser.window.EventTarget(), { media, matches, onchange: null, addListener() { }, removeListener() { } });
}
browser.window.matchMedia = query => mediaQuery(query, false);
browser.window.HTMLElement.prototype.scrollTo = function (left: number | ScrollToOptions = {}, top?: number): void {
	this.scrollLeft = typeof left === 'number' ? left : left.left ?? this.scrollLeft;
	this.scrollTop = typeof left === 'number' ? top ?? this.scrollTop : left.top ?? this.scrollTop;
};
// jsdom has no layout. Model painted boxes for focus restoration without exposing hidden or detached nodes.
Object.defineProperty(browser.window.Element.prototype, 'getClientRects', {
	configurable: true,
	value(this: Element): readonly DOMRect[] {
		if (!this.isConnected || this.closest('[hidden]')) return [];
		for (let element: Element | null = this; element; element = element.parentElement) {
			if (browser.window.getComputedStyle(element).display === 'none') return [];
		}
		return [{ x: 0, y: 0, width: 100, height: 20, top: 0, right: 100, bottom: 20, left: 0, toJSON() { return this; } } as DOMRect];
	},
});
for (const [name, value] of Object.entries({
	window: browser.window,
	document: browser.window.document,
	Node: browser.window.Node,
	Element: browser.window.Element,
	HTMLElement: browser.window.HTMLElement,
	Event: browser.window.Event,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}

const { canvasDirectory, decodeCanvasPackage } = await import('../../contrib/canvas/common/storage/canvasPackage.js');
const { documentFromShapes, parseCanvasDocument, serializeCanvasDocument } = await import('../../contrib/canvas/common/model/canvasDocument.js');
const { InteractionEditor } = await import('../../contrib/design/browser/interactionEditor.js');
const { CanvasTextToolbar } = await import('../../contrib/canvasEditor/browser/widget/canvasTextToolbar.js');
const { CanvasEditorWidget } = await import('../../contrib/canvasEditor/browser/widget/canvasEditorWidget.js');
const { CanvasWorkingCopy } = await import('../../contrib/canvasEditor/browser/workingCopy/canvasWorkingCopy.js');
const { DesignSystemService, readDesignSystemSource } = await import('../../contrib/designSystem/browser/designSystemService.js');
const { IDesignSystemService } = await import('../../contrib/designSystem/common/designSystem.js');
const { CanvasWorkspace } = await import('../../contrib/canvasEditor/browser/canvasWorkspace.js');
const { canvasVersions } = await import('../../contrib/canvasEditor/browser/controller/canvasFileActions.js');
const { MotionEditor } = await import('../../contrib/motion/browser/motionEditor.js');
const { MOTION_EDITOR_ID, MotionEditorPane, MotionPropertiesViewPane } = await import('../../contrib/motion/browser/motionEditorPane.js');
const { IEditorPartsService } = await import('../../../workbench/browser/parts/editor/editorParts.js');
const { CanvasWorkingCopyService, ICanvasWorkingCopyService } = await import('../../contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.js');
const { CanvasEditorService, getCanvasEditor, ICanvasEditorService } = await import('../../contrib/canvasEditor/browser/canvasEditorService.js');
const { CanvasLayersViewPane } = await import('../../contrib/canvasEditor/browser/canvasLayersView.js');
const { CanvasPropertiesViewPane } = await import('../../contrib/canvasEditor/browser/canvasPropertiesView.js');
const { SessionsViewRegistry } = await import('../../common/views.js');
const { managedArtifactResource, activeModeKey } = await import('../../contrib/artifact/common/artifactStorage.js');
const { artifactPropertiesContainerId } = await import('../../contrib/artifact/common/artifactWorkspace.js');
const { EditorPanes } = await import('../../../workbench/browser/editor.js');
const { EditorPaneHeader } = await import('../../../workbench/browser/parts/editor/editorToolbar.js');
const { CanvasEditor, CanvasWorkspaceHost } = await import('../../contrib/canvasEditor/browser/canvasEditor.js');
const { LibraryView } = await import('../../contrib/library/browser/libraryView.js');
const { CustomViewNode } = await import('../../browser/parts/customViewNode.js');
const { CustomViewService } = await import('../../services/customView/browser/customViewService.js');
const { ICustomViewService } = await import('../../../workbench/contrib/sessions/browser/customView.js');
const { SyncDescriptor } = await import('../../../platform/instantiation/common/descriptors.js');
const { ArtifactPinService, IArtifactPinService } = await import('../../contrib/artifact/browser/artifactPinService.js');
const { BrowserAuxiliaryWindowService, IAuxiliaryWindowService } = await import('../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js');
const { IEditorPart } = await import('../../../workbench/browser/parts/editor/editorPart.js');
await import('../../contrib/library/browser/library.contribution.js');
const { ICloudService } = await import('../../services/cloud/browser/cloud.js');
const { CloudService } = await import('../../contrib/cloud/browser/cloudService.js');
const { BrowserCloudHostService } = await import('../../../platform/cloud/browser/browserCloudHostService.js');
const { IShareLinkService } = await import('../../contrib/share/browser/share.js');
const { ShareLinkService } = await import('../../contrib/share/browser/shareLinkService.js');
await import('../../contrib/artifact/browser/artifact.contribution.js');
await import('../../contrib/docs/browser/docsArtifactCatalog.js');
const { DesignPropertiesViewPane } = await import('../../contrib/design/browser/design.contribution.js');
await import('../../contrib/whiteboard/browser/whiteboard.contribution.js');
await import('../../contrib/slides/browser/slides.contribution.js');
const { getCanvasDocumentOptions, canvasPreviewScene } = await import('../../contrib/canvasEditor/browser/canvasDocumentOptions.js');
const slidesPages = getCanvasDocumentOptions('slides')!.publicHtmlLayout!;
const whiteboardLayout = getCanvasDocumentOptions('whiteboard')!.publicHtmlLayout!;
const websitePages = getCanvasDocumentOptions('design')!.publicHtmlLayout!;
await import('../../contrib/motion/browser/motion.contribution.js');
const { createSlides } = await import('./fixtures/artifactExampleShapes.js');
const DESIGN_EDITOR_RESOURCE = URI.parse('ash-artifacts:/design');
await import('../../contrib/canvasEditor/browser/canvasEditor.contribution.js');
const actionViewItems = getSingletonServiceDescriptors().find(([id]) => id === IActionViewItemService);
assert.ok(actionViewItems);
const services = new InstantiationService(new ServiceCollection(actionViewItems));
services.registerInstance(ILogService, new NullLoggerService());
const notifications = new TestNotificationService();
services.registerInstance(INotificationService, notifications);
setup(() => notifications.model.clear());
suiteTeardown(() => notifications.dispose());
services.registerSingleton(IUriIdentityService, () => services.createInstance(UriIdentityService));
const colorContextView = new ContextViewService(browser.window.document.body);
services.registerInstance(IContextViewService, colorContextView);
const contextKeys = new ContextKeyService();
const configuration = new WorkbenchConfigurationService();
const theme = new TestThemeService(lightColorTheme);
const commandService = services.invokeFunction(accessor => new CommandService(accessor));
services.registerInstance(ICommandService, commandService);
services.registerInstance(IContextKeyService, contextKeys);
services.registerSingleton(IWorkingCopyService, () => services.createInstance(BrowserWorkingCopyService));
services.registerInstance(IConfigurationService, configuration);
services.registerSingleton(ICloudService, () => new CloudService(services.get(IConfigurationService), new BrowserCloudHostService()));
services.registerSingleton(IShareLinkService, () => services.createInstance(ShareLinkService));
services.registerInstance(IThemeService, theme);
services.registerInstance(IWorkspaceContextService, new TestWorkspaceService({ id: 'design-test', folders: [] }));
const designStorage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: generateUuid(), flushInterval: 0 });
services.registerInstance(IStorageService, designStorage);
services.registerInstance(IMenuService, services.createInstance(MenuService));
services.registerInstance(IUserDataProfileService, new UserDataProfileService());
setup(() => designStorage.remove('artifacts.design.activeDocument', StorageScope.WORKSPACE));
const resource = URI.file('/design.ash');
const { collectBytes } = await import('../../../base/common/byteStream.js');
const { createArtifactArchive, openArtifactArchive } = await import('../../contrib/artifact/browser/artifactArchive.js');
const { decodeCanvasSource } = await import('../../contrib/canvas/browser/storage/canvasSource.js');
async function readSource(files: IFileService, resource: URI, kind: 'design' | 'slides' | 'whiteboard' | 'motion' = 'design') {
	const { bytes } = await files.readFileBytes(resource);
	assert.deepEqual([...bytes.slice(0, 4)], [80, 75, 3, 4]);
	const archive = await openArtifactArchive(bytes, new AbortController().signal);
	assert.equal(archive.kind, kind);
	return decodeCanvasSource(kind, archive.entries);
}
const binaryFiles = new Map<string, Uint8Array>();
async function readSaved(content = fileContent, files = services.get(IFileService), file = writes.at(-1)!.resource) {
	const index = canvasDirectory(content);
	if (!index) return parseCanvasDocument(content);
	return (await decodeCanvasPackage(index, async hash => (await files.readFileBytes(URI.joinPath(dirname(file), 'blocks', hash))).bytes)).document;
}
async function readPackage(files: IFileService, file: URI) {
	return readSaved((await files.readFile(file)).content, files, file);
}
const directories = new Set<string>();
let fileContent = '';
let revision = '0';
let errors: string[] = [];
let saveDecision = ConfirmResult.DONT_SAVE;
const writes: IFileWriteRequest[] = [];
const openedInteractionLinks: string[] = [];
services.registerInstance(IOpenerService, { _serviceBrand: undefined, open: async target => { openedInteractionLinks.push(target.toString()); return true; }, registerOpener: () => Disposable.None, registerValidator: () => Disposable.None, registerExternalUriResolver: () => Disposable.None, registerExternalOpener: () => Disposable.None, setDefaultExternalOpener: () => { }, resolveExternalUri: async resource => ({ ...Disposable.None, resolved: resource }) });
const unexpected = async (): Promise<never> => { throw new Error('Unexpected service call'); };
let contextMenu: IContextMenuDelegate | undefined;
services.registerInstance(IContextMenuService, {
	_serviceBrand: undefined,
	contextMenuStyle: 'custom' as const,
	onDidShowContextMenu: AshEvent.None,
	onDidHideContextMenu: AshEvent.None,
	showContextMenu: delegate => {
		contextMenu?.onHide?.(true);
		const opened = contextMenu = ContextMenuMenuDelegate.transform(delegate, services.get(IMenuService), contextKeys);
		delegate.cancellationToken?.onCancellationRequested(() => {
			if (contextMenu === opened) {
				contextMenu = undefined;
				delegate.onHide?.(true);
			}
		});
	},
	hideContextMenu: () => { contextMenu?.onHide?.(true); contextMenu = undefined; },
});
services.registerInstance(IFileDialogService, {
	_serviceBrand: undefined,
	pickFolderAndOpen: async () => { throw new Error('Unexpected folder open'); },
	pickWorkspaceAndOpen: async () => { throw new Error('Unexpected workspace open'); },
	pickFileToSave: unexpected, showSaveConfirm: async () => saveDecision, showSaveDialog: async () => resource, showOpenDialog: async () => [resource]
});
services.registerInstance(IDialogService, { _serviceBrand: undefined, onWillShowDialog: AshEvent.None, onDidShowDialog: AshEvent.None, info: unexpected, warn: unexpected, error: async message => { errors.push(message); }, confirm: unexpected, prompt: unexpected, input: unexpected, about: unexpected });
services.registerInstance(IAssetService, { _serviceBrand: undefined, getCatalog: unexpected, updateEntry: unexpected, createCollection: unexpected, deleteCollection: unexpected, importImage: unexpected, getVersion: unexpected, readVersion: unexpected });
services.registerInstance(IAgentWindowService, {
	_serviceBrand: undefined,
	...Disposable.None, conversationBrowserContext: constObservable(undefined), closeConversationEditor: unexpected, setConversationVisible: unexpected, runForCurrentEntry: unexpected,
	conversationEditors: [], isConversationEditor: () => false, isConversationBrowserGroup: () => false, resolveConversationBrowserTarget: () => undefined, openConversationBrowser: unexpected, activeSidebarFile: constObservable(undefined), openSidebarFile: unexpected, openSidebarConversation: unexpected, openSessionWorkspaceFile: unexpected,
	open: unexpected, openEntry: unexpected, whenCustomViewReady: unexpected, replaceEditorResource: unexpected, restore: unexpected,
});
const fileProvider: IFileSystemProvider = {
	capabilities: FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.FileFolderCopy,
	onDidChangeCapabilities: Event.None,
	watch: (): IDisposable => Disposable.None,

	onDidChangeFiles: AshEvent.None,
	stat: async target => {
		if (directories.has(target.toString())) { return { resource: target, kind: FileKind.Directory, sizeBytes: 0, readonly: false, modifiedAtMillis: undefined }; }
		if (binaryFiles.has(target.toString()) || !target.path.includes('/assets/') && !target.path.includes('/blocks/')) { return { resource: target, kind: FileKind.File, sizeBytes: binaryFiles.get(target.toString())?.length ?? 0, readonly: false, modifiedAtMillis: undefined }; }
		throw new FileNotFoundError(target);
	},
	readDirectory: unexpected,
	readFile: async target => {
		const bytes = binaryFiles.get(target.toString());
		if (bytes) return { resource: target, bytes, revision: 'binary' };
		if (target.path.includes('/assets/') || target.path.includes('/blocks/') || !fileContent) throw new FileNotFoundError(target);
		return { resource: target, bytes: new TextEncoder().encode(fileContent), revision };
	},
	createDirectory: async target => { directories.add(target.toString()); return { resource: target, kind: FileKind.Directory, sizeBytes: 0, readonly: false, modifiedAtMillis: undefined }; },
	createFile: unexpected, copy: unexpected, rename: unexpected, delete: unexpected,
	writeFile: async (resource: URI, bytes: Uint8Array, options: IFileWriteOptions): Promise<IFileWriteResult> => {
		// Both a new manifest and immutable media use exclusive creation.
		if (resource.path.includes('/assets/') || resource.path.includes('/blocks/') || bytes[0] === 80 && bytes[1] === 75 && resource.path.endsWith('.ash')) {
			binaryFiles.set(resource.toString(), bytes);
			return { revision: 'binary', stat: { resource, kind: FileKind.File, sizeBytes: bytes.length, readonly: false, modifiedAtMillis: undefined } };
		}
		const request = { resource, content: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), ...(options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }) };
		writes.push(request);
		if (request.expectedRevision !== undefined && request.expectedRevision !== revision) { throw new FileRevisionConflictError(resource); }
		fileContent = request.content;
		revision = `${Number(revision) + 1}`;
		return { revision, stat: { resource, kind: FileKind.File, sizeBytes: fileContent.length, readonly: false, modifiedAtMillis: undefined } };
	},
};
services.registerSingleton(IFileService, () => createTestFileService(fileProvider));
services.registerInstance(ILifecycleService, { _serviceBrand: undefined, startupKind: StartupKind.NewWindow, phase: LifecyclePhase.Ready, onDidChangePhase: AshEvent.None, willShutdown: false, onBeforeShutdown: AshEvent.None, onBeforeShutdownError: AshEvent.None, onShutdownVeto: AshEvent.None, onWillShutdown: AshEvent.None, onDidShutdownError: AshEvent.None, onDidShutdown: AshEvent.None, when: async () => { }, shutdown: async () => { } });

suiteTeardown(() => {
	colorContextView.dispose();
	designStorage.dispose();
	services.dispose();
	contextKeys.dispose();
	configuration.dispose();
	theme.dispose();
	commandService.dispose();
	browser.window.close();
});

interface ProjectedTransform { panX: number; panY: number; scale: number; }

function createPropertiesPane(instantiation: InstantiationService, host: HTMLElement, kind: 'design' | 'slides' | 'motion') {
	const [view] = SessionsViewRegistry.getViews(artifactPropertiesContainerId(kind));
	const pane = instantiation.createInstance(view.ctorDescriptor.ctor, ...view.ctorDescriptor.staticArguments, host, { id: view.id, title: view.title });
	assert.ok(pane instanceof (kind === 'motion' ? MotionPropertiesViewPane : CanvasPropertiesViewPane));
	pane.setVisible(true);
	return pane;
}

function registerCanvasWorkingCopies(child: InstantiationService) {
	const copies = child.createInstance(CanvasWorkingCopyService);
	child.registerInstance(ICanvasWorkingCopyService, copies);
	return copies;
}

class DesignEditorFixture extends Disposable {
	readonly pane: InstanceType<typeof CanvasWorkspace>;
	readonly editor: InstanceType<typeof CanvasEditorWidget>;
	readonly canvasEditors: InstanceType<typeof CanvasEditorService>;
	readonly domNode: HTMLElement;
	readonly propertiesDomNode: HTMLElement;
	readonly layersDomNode: HTMLElement;

	constructor(parent = services) {
		super();
		const child = parent.createChild();
		child.registerInstance(IStorageService, this._register(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: generateUuid(), flushInterval: 0 })));
		const copies = this._register(registerCanvasWorkingCopies(child));
		this.canvasEditors = this._register(child.createInstance(CanvasEditorService));
		child.registerInstance(ICanvasEditorService, this.canvasEditors);
		const ownerDocument = browser.window.document;
		const editorHost = ownerDocument.createElement('section');
		editorHost.dataset.part = 'editor';
		this.propertiesDomNode = ownerDocument.createElement('section');
		this.propertiesDomNode.dataset.part = 'auxiliarybar';
		this.layersDomNode = ownerDocument.createElement('section');
		this.layersDomNode.dataset.part = 'sidebar';
		ownerDocument.body.append(editorHost, this.propertiesDomNode, this.layersDomNode);
		this.pane = this._register(CanvasWorkspace.mount(child, editorHost, copies.getDocument(CanvasWorkspaceId.Design)));
		this._register(createPropertiesPane(child, this.propertiesDomNode, 'design'));
		const layers = this._register(child.createInstance(CanvasLayersViewPane, this.layersDomNode, { id: 'design.layers', title: 'Layers' }));
		layers.setVisible(true);
		this.pane.setVisible(true);
		this.editor = this.canvasEditors.activeEditor.get()!;
		this.domNode = this.editor.domNode;
		this._register(child);
		this._register(toDisposable(() => { editorHost.remove(); this.propertiesDomNode.remove(); this.layersDomNode.remove(); }));
	}
	focus(): void { this.pane.focus(); }
	layout(dimension: { width: number; height: number; }): void { this.pane.layout(dimension); }
}

function createView(): DesignEditorFixture {
	const view = new DesignEditorFixture();
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	let captured: number | undefined;
	viewport.setPointerCapture = id => { captured = id; };
	viewport.hasPointerCapture = id => captured === id;
	viewport.releasePointerCapture = pointerId => {
		captured = undefined;
		viewport.dispatchEvent(new browser.window.PointerEvent('lostpointercapture', { pointerId, bubbles: true }));
	};
	Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 100 });
	return view;
}

function projectedTransform(view: { readonly domNode: HTMLElement; }): ProjectedTransform {
	const transform = view.domNode.querySelector<HTMLElement>('.ash-canvas-world')!.style.transform;
	const match = transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/)!;
	return { panX: Number(match[1]), panY: Number(match[2]), scale: Number(match[3]) };
}

function dispatchWheel(view: { readonly domNode: HTMLElement; }, init: WheelEventInit & { clientX?: number; clientY?: number; }): void {
	view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!
		.dispatchEvent(new browser.window.WheelEvent('wheel', { cancelable: true, ...init }));
}

test('Design cursor follows configuration and theme changes and releases its subscriptions', async () => {
	const fontDescriptor = Object.getOwnPropertyDescriptor(browser.window.document, 'fonts');
	const canvasPrototype = browser.window.HTMLCanvasElement.prototype;
	const originalContext = canvasPrototype.getContext;
	const originalDataUrl = canvasPrototype.toDataURL;
	const context = { font: '', fillStyle: '', fillText() { } };
	Object.defineProperty(browser.window.document, 'fonts', { configurable: true, value: Object.assign(new browser.window.EventTarget(), { load: async () => [{}] }) });
	canvasPrototype.getContext = (() => context) as unknown as typeof originalContext;
	canvasPrototype.toDataURL = () => 'data:image/png;base64,' + Buffer.from(context.font + context.fillStyle).toString('base64');
	const settle = () => new Promise<void>(resolve => setImmediate(resolve));
	const view = createView();
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	const cursor = () => viewport.style.getPropertyValue('--ash-canvas-pointer-cursor');
	try {
		assert.equal(viewport.classList.contains('pointer-cursor'), true);
		await settle();
		assert.match(cursor(), /data:image\/png;base64,/u);
		assert.match(context.font, /24px/u);
		const initialCursor = cursor();
		theme.setColorTheme(darkColorTheme);
		await settle();
		assert.notEqual(cursor(), initialCursor);
		await configuration.updateValue(CanvasConfiguration.usePointerCursor, false);
		assert.equal(viewport.classList.contains('pointer-cursor'), false);
		assert.equal(configuration.inspect(CanvasConfiguration.usePointerCursor).userValue, false);
		using nextView = createView();
		assert.equal(nextView.domNode.querySelector('.ash-canvas-viewport')!.classList.contains('pointer-cursor'), false);
		await assert.rejects(configuration.updateValue(CanvasConfiguration.usePointerCursor, 'false'), /must be boolean/u);
		await assert.rejects(configuration.updateValue(CanvasConfiguration.usePointerCursor, false, ConfigurationTarget.WORKSPACE), /Unable to write/u);
		view.dispose();
		const disposedCursor = cursor();
		await configuration.updateValue(CanvasConfiguration.usePointerCursor, true);
		theme.setColorTheme(lightColorTheme);
		assert.equal(viewport.classList.contains('pointer-cursor'), false);
		assert.equal(cursor(), disposedCursor);
	} finally {
		view.dispose();
		await configuration.updateValue(CanvasConfiguration.usePointerCursor, undefined);
		theme.setColorTheme(lightColorTheme);
		await settle();
		canvasPrototype.getContext = originalContext;
		canvasPrototype.toDataURL = originalDataUrl;
		if (fontDescriptor) Object.defineProperty(browser.window.document, 'fonts', fontDescriptor);
		else Reflect.deleteProperty(browser.window.document, 'fonts');
	}
});

test('Markdown version restores are undoable and respect the live editor permissions', async () => {
	using fixture = new AutoSaveFixture();
	const { TextModel } = await import('../../../editor/common/model/textModel.js');
	const { markdownVersions } = await import('../../contrib/docs/browser/docsVersions.js');
	using model = new TextModel('# Edited');
	const resource = URI.joinPath(artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location), 'docs', 'draft', 'notes.md');
	let writable = true;
	let saved = '';
	const target = markdownVersions({
		resource, hasExternalChange: false,
		async save() { saved = model.getValue(); },
	}, model, () => writable);
	const history = fixture.history(resource);
	const current = target.capture();
	writable = false;
	await assert.rejects(history.restore(current, '# Initial'), /changed/u);
	writable = true;
	await history.restore(current, '# Initial');
	assert.equal(saved, '# Initial');
	assert.equal(await (await history.list())[1].read(), '# Edited');
	model.undo();
	assert.equal(model.getValue(), '# Edited');
});

test('Published document timeline isolates accounts and threads and reads the related original', async () => {
	using fixture = new AutoSaveFixture();
	const { DocsWorkingCopy } = await import('../../contrib/docs/browser/docsWorkingCopy.js');
	const { createDocsPackage } = await import('../../contrib/docs/browser/docsWriter.js');
	fixture.child.registerInstance(IHostService, new TestHostService());
	const { DocsVersions } = await import('../../contrib/docs/browser/docsVersions.js');
	const doc = browser.window.document;
	const home = artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location).joinPathSegment('documents');
	const entry = (key: string, threadId: string, accountId: string | null): ArtifactResource => ({
		id: key.repeat(64), createdAt: 1234, title: 'Report', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		resource: home.joinPathSegment(key.repeat(64) + '.docx'),
		source: { providerId: 'provider', accountId, sessionId: 'session', threadId, itemId: key, partId: 'markdown' },
	});
	const file = entry('a', 'thread', null);
	const sibling = entry('b', 'thread', null);
	await fixture.files.createDirectory(home);
	await fixture.files.writeFileBytes(file.resource, createDocsPackage('Recent', doc));
	await fixture.history(sibling.resource).record('Earlier', 'published');
	using copy = await DocsWorkingCopy.open(file.resource, fixture.files, doc, new AbortController().signal);
	using layout = new BrowserLayoutService({ root: doc.body });
	fixture.child.registerInstance(ILayoutService, layout);
	fixture.child.registerInstance(IArtifactCatalogService, {
		...createTestArtifactCatalogService(),
		files: [file, sibling, entry('c', 'thread', 'other'), entry('d', 'other', null)],
	});
	const prototype = browser.window.HTMLDialogElement.prototype;
	const original = prototype.showModal;
	prototype.showModal = function () { this.setAttribute('open', ''); };
	try {
		const shown = fixture.child.createInstance(DocsVersions).showDocument('Report', copy, () => true);
		const dialog = doc.querySelector<HTMLDialogElement>('.ash-artifact-versions')!;
		try {
			for (let i = 0; !dialog.querySelector('.version-added') && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
			assert.equal(dialog.querySelectorAll('.version-row').length, 3);
			assert.match(dialog.querySelector('.version-added')!.textContent!, /Earlier/u);
			assert.match(dialog.querySelector('.version-removed')!.textContent!, /Recent/u);
		} finally {
			dialog.removeAttribute('open');
			dialog.dispatchEvent(new browser.window.Event('close'));
			await shown;
		}
	} finally { prototype.showModal = original; }
});

test('Design canvas exposes a named focusable region and starts at identity', () => {
	const view = createView();
	try {
		assert.equal(view.domNode.getAttribute('role'), 'region');
		assert.equal(view.domNode.getAttribute('aria-label'), 'Design canvas');
		assert.equal(view.domNode.getAttribute('tabindex'), '0');
		assert.equal(projectedTransform(view).scale, 1);
		view.domNode.focus();
		assert.equal(document.activeElement, view.domNode);
	} finally {
		view.dispose();
	}
});

test('Design canvas pans with plain wheel input and keeps the camera convention', () => {
	const view = createView();
	try {
		dispatchWheel(view, { deltaX: 40, deltaY: 120 });
		assert.deepEqual(projectedTransform(view), { panX: -40, panY: -120, scale: 1 });
	} finally {
		view.dispose();
	}
});

test('Design canvas zooms toward the pointer on Ctrl+wheel', () => {
	const view = createView();
	try {
		dispatchWheel(view, { deltaY: -100, ctrlKey: true, clientX: 50, clientY: 40 });
		const { panX, panY, scale } = projectedTransform(view);
		assert.ok(Math.abs(scale - Math.exp(0.5)) < 1e-9, `unexpected scale ${scale}`);
		assert.ok(Math.abs((50 - panX) / scale - 50) < 1e-9, 'world point under the cursor moved horizontally');
		assert.ok(Math.abs((40 - panY) / scale - 40) < 1e-9, 'world point under the cursor moved vertically');
	} finally {
		view.dispose();
	}
});

test('Design canvas clamps zoom between its limits', () => {
	const view = createView();
	try {
		dispatchWheel(view, { deltaY: -1_000_000, ctrlKey: true, clientX: 0, clientY: 0 });
		assert.equal(projectedTransform(view).scale, 4);
		dispatchWheel(view, { deltaY: 1_000_000, ctrlKey: true, clientX: 0, clientY: 0 });
		assert.equal(projectedTransform(view).scale, 0.2);
	} finally {
		view.dispose();
	}
});

test('Design canvas pans and zooms from the keyboard and resets with 0', () => {
	const view = createView();
	view.layout({ width: 200, height: 100 });
	try {
		pressCanvas(view, 'ArrowLeft');
		assert.equal(projectedTransform(view).panX, 60);
		pressCanvas(view, '=');
		const { panX, panY, scale } = projectedTransform(view);
		assert.ok(Math.abs(scale - 1.2) < 1e-9, `unexpected scale ${scale}`);
		assert.ok(Math.abs(panX - (100 - (100 - 60) * 1.2)) < 1e-9, 'zoom is not anchored at the canvas center horizontally');
		assert.ok(Math.abs(panY - (50 - 50 * 1.2)) < 1e-9, 'zoom is not anchored at the canvas center vertically');
		pressCanvas(view, '0');
		assert.deepEqual(projectedTransform(view), { panX: 0, panY: 0, scale: 1 });
	} finally {
		view.dispose();
	}
});

function fireCanvasPointer(viewport: HTMLElement, type: string, x = 10, y = 10, pointerId = 1): void {
	viewport.dispatchEvent(new browser.window.PointerEvent(type, {
		pointerId, button: 0, buttons: type === 'pointerup' ? 0 : 1, isPrimary: pointerId === 1,
		clientX: x, clientY: y, bubbles: true, cancelable: true,
	}));
}

test('Design canvas pans by dragging even when pointer capture is unavailable', () => {
	using view = createView();
	const viewport = view.editor.canvasDomNode;
	viewport.setPointerCapture = () => { throw new Error('Inactive pointer'); };
	fireCanvasPointer(viewport, 'pointerdown');
	assert.ok(viewport.classList.contains('panning'));
	fireCanvasPointer(view.domNode, 'pointermove', 40, 25);
	fireCanvasPointer(view.domNode, 'pointerup', 40, 25);
	assert.deepEqual(projectedTransform(view), { panX: 30, panY: 15, scale: 1 });
	assert.ok(!viewport.classList.contains('panning'));
});

test('Design canvas restores the default shape when a drag returns to the click and Escape cancels a draft', () => {
	using view = createView();
	const { canvasDomNode: viewport, workingCopy: { model } } = view.editor;
	dispatchWheel(view, { deltaX: -10, deltaY: -20 });
	view.editor.startShape('rectangle');
	fireCanvasPointer(viewport, 'pointerdown', 130, 100);
	fireCanvasPointer(viewport, 'pointermove', 230, 150);
	fireCanvasPointer(viewport, 'pointerup', 128, 99);
	const { id, kind, x, y, width, height } = model.value.shapes[0];
	assert.deepEqual({ kind, x, y, width, height }, { kind: 'rectangle', x: 60, y: 40, width: 120, height: 80 });
	assert.equal(view.editor.currentTool, CanvasTool.Select);
	assert.deepEqual([...view.editor.selection.ids], [id]);

	view.editor.startShape('ellipse');
	fireCanvasPointer(viewport, 'pointerdown', 230, 160);
	fireCanvasPointer(viewport, 'pointermove', 290, 260);
	pressCanvas(view, 'Escape');
	fireCanvasPointer(viewport, 'pointerup', 290, 260);
	assert.equal(view.editor.currentTool, CanvasTool.Select);
	assert.deepEqual([...view.editor.selection.ids], [id]);
	assert.equal(model.value.shapes.length, 1);
	model.undo();
	assert.equal(model.canUndo, false);
});

test('Design canvas ignores secondary pointers and wheel input during a drag and commits one undo step', () => {
	using view = createView();
	const { canvasDomNode: viewport, workingCopy: { model } } = view.editor;
	view.editor.startShape('rectangle');
	dispatchWheel(view, { deltaX: -10, deltaY: -20 });
	fireCanvasPointer(viewport, 'pointerdown', 30, 40);
	fireCanvasPointer(viewport, 'pointermove', 70, 70, 2);
	fireCanvasPointer(viewport, 'pointerup', 70, 70, 2);
	dispatchWheel(view, { deltaY: 3, deltaMode: 1 });
	assert.equal(viewport.hasPointerCapture(1), true);
	assert.equal(projectedTransform(view).panY, 20);
	fireCanvasPointer(viewport, 'pointermove', 60, 60);
	assert.ok(viewport.querySelector('.ash-design-drawing-preview'));
	assert.equal(model.value.shapes.length, 0);
	fireCanvasPointer(viewport, 'pointerup', 70, 70);
	assert.equal(viewport.hasPointerCapture(1), false);
	assert.equal(viewport.querySelector('.ash-design-drawing-preview'), null);
	assert.equal(model.value.shapes.length, 1);
	const { x, y, width, height } = model.value.shapes[0];
	assert.deepEqual({ x, y, width, height }, { x: 20, y: 20, width: 40, height: 30 });
	dispatchWheel(view, { deltaY: 3, deltaMode: 1 });
	assert.equal(projectedTransform(view).panY, 20 - 48);
	model.undo();
	assert.equal(model.value.shapes.length, 0);
	assert.equal(model.canUndo, false);
});

test('Pen completion releases capture and freehand cancellation leaves no history', () => {
	using view = createView();
	const { canvasDomNode: viewport, workingCopy: { model } } = view.editor;
	view.editor.setTool(CanvasTool.Pen);
	fireCanvasPointer(viewport, 'pointerdown', 20, 40);
	fireCanvasPointer(viewport, 'pointerup', 20, 40);
	fireCanvasPointer(viewport, 'pointerdown', 80, 90);
	pressCanvas(view, 'Enter');
	assert.equal(viewport.hasPointerCapture(1), false);
	fireCanvasPointer(viewport, 'pointerup', 80, 90);
	assert.equal(model.value.shapes.length, 1);
	assert.equal(viewport.querySelector('.ash-design-drawing-preview'), null);
	model.undo();
	assert.equal(model.canUndo, false);

	view.editor.setMode(CanvasEditorMode.Draw);
	fireCanvasPointer(viewport, 'pointerdown', 15, 20);
	fireCanvasPointer(viewport, 'pointermove', 60, 80);
	pressCanvas(view, 'Escape');
	fireCanvasPointer(viewport, 'pointerup', 60, 80);
	assert.equal(model.canUndo, false);
	assert.equal(model.value.shapes.length, 0);
	fireCanvasPointer(viewport, 'pointerdown', 20, 40);
	fireCanvasPointer(viewport, 'pointermove', 30, 50);
	fireCanvasPointer(viewport, 'pointerup', 40, 60);
	const stroke = model.value.shapes[0];
	assert.ok(stroke.kind === 'path');
	assert.equal(stroke.nodes.length, 3);
	assert.deepEqual(stroke.nodes[1].incoming, { x: .5, y: .5 });
	model.undo();
	assert.equal(model.canUndo, false);
});

test('Design canvas discards the draft on cancellation, lost capture, blur and disposal', () => {
	using view = createView();
	const { canvasDomNode: viewport, workingCopy: { model } } = view.editor;
	view.editor.startShape('rectangle');
	for (const type of ['pointercancel', 'lostpointercapture', 'blur', 'dispose']) {
		fireCanvasPointer(viewport, 'pointerdown');
		fireCanvasPointer(viewport, 'pointermove', 40, 25);
		assert.ok(viewport.querySelector('.ash-design-drawing-preview'));
		if (type === 'blur') browser.window.dispatchEvent(new browser.window.Event('blur'));
		else if (type === 'dispose') view.dispose();
		else fireCanvasPointer(viewport, type);
		fireCanvasPointer(viewport, 'pointerup', 40, 25);
		assert.equal(viewport.hasPointerCapture(1), false);
		if (type !== 'dispose') assert.equal(viewport.querySelector('.ash-design-drawing-preview'), null);
		assert.equal(model.canUndo, false);
	}
});

test('Design canvas resolves its accessible name from the Chinese language pack', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	const view = createView();
	try {
		assert.equal(view.domNode.getAttribute('aria-label'), '设计画布');
	} finally {
		view.dispose();
		resetNlsResolver();
	}
});

test('Design color formats preserve alpha, reject invalid values and share document undo', () => {
	using view = createView();
	pressCanvas(view, 'r');
	const model = view.editor.workingCopy.model;
	view.propertiesDomNode.querySelector<HTMLButtonElement>('button[aria-label="Fill"]')!.click();
	const picker = browser.window.document.querySelector<HTMLElement>('.ash-color-picker')!;
	const format = picker.querySelector<HTMLSelectElement>('select')!;
	assert.deepEqual(Array.from(format.options, option => option.text), ['Hex', 'RGB', 'CSS', 'HSL', 'HSB']);
	const alpha = picker.querySelector<HTMLInputElement>('input[aria-label="Opacity (%)"]')!;
	alpha.value = '25'; alpha.dispatchEvent(new browser.window.Event('change'));
	const fill = model.value.shapes[0].fill;
	assert.equal(fill, '#80808040');
	const version = model.version;
	for (const value of ['rgb', 'css', 'hsl', 'hsb', 'hex']) {
		format.value = value; format.dispatchEvent(new browser.window.Event('change'));
		assert.equal(model.version, version);
		assert.equal(model.value.shapes[0].fill, fill);
	}
	const value = picker.querySelector<HTMLInputElement>('input[aria-label="Color value"]')!;
	value.value = 'invalid'; value.dispatchEvent(new browser.window.Event('change'));
	assert.equal(value.getAttribute('aria-invalid'), 'true');
	assert.equal(model.version, version);
	value.value = '#ff0000'; value.dispatchEvent(new browser.window.Event('change'));
	assert.equal(model.value.shapes[0].fill, '#ff000040');
	assert.equal(alpha.value, '25');
	format.value = 'hsb'; format.dispatchEvent(new browser.window.Event('change'));
	const brightness = picker.querySelector<HTMLInputElement>('input[aria-label="HSB B"]')!;
	brightness.value = '50'; brightness.dispatchEvent(new browser.window.Event('change'));
	assert.equal(model.value.shapes[0].fill, '#80000040');
	view.editor.workingCopy.model.undo();
	assert.equal(model.value.shapes[0].fill, '#ff000040');
	assert.equal(colorContextView.getContextViewElement().hidden, true);
});

test('Design color preview cancels without editing and one committed range gesture undoes once', () => {
	using view = createView();
	pressCanvas(view, 'r');
	const model = view.editor.workingCopy.model;
	const fillButton = view.propertiesDomNode.querySelector<HTMLButtonElement>('button[aria-label="Fill"]')!;
	// jsdom has no layout; model the painted trigger without making hidden or detached targets visible.
	Object.defineProperty(fillButton, 'getClientRects', {
		value(this: Element): readonly DOMRect[] {
			if (!this.isConnected || this.closest('[hidden]')) return [];
			for (let element: Element | null = this; element; element = element.parentElement) {
				if (browser.window.getComputedStyle(element).display === 'none') return [];
			}
			return [new browser.window.DOMRect(0, 0, 100, 20)];
		},
	});
	fillButton.focus(); fillButton.click();
	const picker = browser.window.document.querySelector<HTMLElement>('.ash-color-picker')!;
	const alpha = picker.querySelector<HTMLInputElement>('input[aria-label="Opacity"]')!;
	const initial = model.version;
	for (const value of ['80', '60', '40']) {
		alpha.value = value; alpha.dispatchEvent(new browser.window.Event('input'));
	}
	assert.equal(model.version, initial);
	assert.equal(view.domNode.querySelector('rect[data-shape-id]')!.getAttribute('fill'), '#80808066');
	alpha.dispatchEvent(keyDown('Escape', { bubbles: true }));
	assert.equal(model.version, initial);
	assert.equal(view.domNode.querySelector('rect[data-shape-id]')!.getAttribute('fill'), '#808080');
	assert.equal(browser.window.document.activeElement, fillButton);
	fillButton.click();
	for (const value of ['90', '70', '50']) {
		alpha.value = value;
		alpha.dispatchEvent(new browser.window.Event('input'));
	}
	alpha.dispatchEvent(new browser.window.Event('change'));
	assert.equal(model.value.shapes[0].fill, '#80808080');
	view.editor.workingCopy.model.undo();
	assert.equal(model.value.shapes[0].fill, '#808080');
	view.editor.workingCopy.model.redo();
	assert.equal(model.value.shapes[0].fill, '#80808080');
});

test('Design color picker uses Chinese labels and releases its overlay when the editor is hidden', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView();
		pressCanvas(view, 'r');
		view.propertiesDomNode.querySelector<HTMLButtonElement>('button[aria-label="填充"]')!.click();
		const picker = browser.window.document.querySelector<HTMLElement>('.ash-color-picker')!;
		assert.match(picker.getAttribute('aria-label')!, /^颜色选择器/u);
		assert.ok(picker.querySelector('[aria-label="颜色格式"]'));
		assert.ok(picker.querySelector('[aria-label="饱和度和亮度"]'));
		assert.ok(picker.querySelector('[aria-label="文档颜色"]'));
		view.pane.setVisible(false);
		assert.equal(colorContextView.getContextViewElement().hidden, true);
	} finally { resetNlsResolver(); }
});

function createText(view: DesignEditorFixture): void {
	pressCanvas(view, 't');
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	for (const type of ['pointerdown', 'pointerup']) { viewport.dispatchEvent(new browser.window.PointerEvent(type, { pointerId: 1, button: 0, isPrimary: true, clientX: 200, clientY: 50, bubbles: true })); }
	view.domNode.querySelector('[contenteditable]')?.dispatchEvent(keyDown('Escape', { bubbles: true, cancelable: true }));
}

class CanvasKeyboard extends Disposable {
	private readonly files = this._register(createTestFileService(this._register(new InMemoryFileSystemProvider())));
	private readonly bindings: WorkbenchKeybindingService;

	constructor() {
		super();
		const ownerDocument = browser.window.document;
		const child = this._register(services.createChild());
		child.registerInstance(ILayoutService, this._register(new BrowserLayoutService({ root: ownerDocument.body })));
		this.bindings = this._register(new WorkbenchKeybindingService({
			ownerDocument, contextKeyService: contextKeys, commandService: this._register(new CommandService(child)),
			keyboardLayoutService: this._register(new BrowserKeyboardLayoutService({ navigator: browser.window.navigator, operatingSystem: OperatingSystem.Windows })),
		}, notifications, this.files, child.get(IUserDataProfileService)));
	}

	async setBindings(content: string): Promise<void> {
		const resource = services.get(IUserDataProfileService).currentProfile.keybindingsResource;
		await this.files.createDirectory(dirname(resource));
		await this.files.writeFile({ resource, content });
		await this.bindings.initialize();
	}
}

let keyboard: CanvasKeyboard;
setup(() => { keyboard = new CanvasKeyboard(); });
teardown(() => keyboard.dispose());

function keyDown(key: string, options: KeyboardEventInit = {}): KeyboardEvent {
	const codes: Record<string, string> = { '=': 'Equal', '+': 'Equal', '-': 'Minus', '_': 'Minus', '[': 'BracketLeft', ']': 'BracketRight', ' ': 'Space' };
	const code = /^[a-z]$/iu.test(key) ? 'Key' + key.toUpperCase() : /^\d$/u.test(key) ? 'Digit' + key : codes[key] ?? key;
	return new browser.window.KeyboardEvent('keydown', { key, code, shiftKey: key === '+' || key === '_', ...options });
}

function pressCanvas(view: { readonly domNode: HTMLElement; }, key: string, options: KeyboardEventInit = {}): void {
	view.domNode.focus();
	view.domNode.dispatchEvent(keyDown(key, { cancelable: true, bubbles: true, ...options }));
}

async function clickAction(view: { readonly domNode: HTMLElement; }, name: string): Promise<void> {
	const button = Array.from(view.domNode.querySelectorAll('button')).find(button => button.getAttribute('aria-label') === name || button.textContent === name)!;
	button.click();
	// File-service promises are immediate in this fixture, but the action crosses several async boundaries.
	for (let index = 0; index < 20; index++) { await Promise.resolve(); }
}

function selectBoxOptions(trigger: HTMLElement): HTMLElement[] {
	assert.equal(trigger.getAttribute('role'), 'combobox', `Expected combobox trigger, got ${trigger.tagName}`);
	trigger.focus();
	trigger.click();
	const listId = trigger.getAttribute('aria-controls');
	const listbox = listId ? trigger.ownerDocument.getElementById(listId) : undefined;
	return listbox ? [...listbox.querySelectorAll<HTMLElement>('[role="option"]')] : [];
}

function readSelectBoxLabels(trigger: HTMLElement): string[] {
	const options = selectBoxOptions(trigger);
	const labels = options.map(option => option.textContent ?? '');
	if (trigger.getAttribute('aria-expanded') === 'true') trigger.click();
	return labels;
}

function chooseSelectBox(trigger: HTMLElement, choice: string | number): void {
	const options = selectBoxOptions(trigger);
	const option = typeof choice === 'number' ? options[choice] : options.find(item => item.textContent === choice);
	assert.ok(option, `Missing select option ${String(choice)} in [${options.map(item => item.textContent).join(', ')}]`);
	option.click();
}

async function exportFromProperties(view: { readonly domNode: HTMLElement; }, label: string): Promise<void> {
	const section = getCanvasEditor(view.domNode)!.properties.getExportSection();
	const format = section.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Export format"]')!;
	chooseSelectBox(format, label);
	assert.equal(format.textContent, label);
	const exportButton = [...section.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Export')!;
	assert.equal(exportButton.disabled, false);
	await clickAction({ domNode: section }, 'Export');
}

async function clickCanvasBackgroundMenu(view: { readonly domNode: HTMLElement; }, name: string): Promise<void> {
	getCanvasEditor(view.domNode)!.selectShapes([]);
	await clickCanvasMenu(view, name);
}

async function clickCanvasMenu(view: { readonly domNode: HTMLElement; }, name: string): Promise<void> {
	pressCanvas(view, 'F10', { shiftKey: true });
	const action = contextMenu!.getActions().find(action => action.label === name)!;
	assert.ok(action, name);
	assert.equal(action.enabled, true, name);
	const target = contextMenu!.getActionsContext?.();
	services.get(IContextMenuService).hideContextMenu();
	await action.run(target);
}

test('Design canvas menu keeps selection, applies edits and disappears with its editor', async () => {
	const view = createView();
	try {
		view.layout({ width: 400, height: 300 });
		assert.equal(view.domNode.querySelector('.ash-sessions-design-tools'), null);
		pressCanvas(view, 'ContextMenu');
		const items = contextMenu!.getActions().filter(action => !(action instanceof Separator));
		assert.deepEqual(items.map(action => [action.label, action.enabled]), [
			['Add frame (F)', true], ['Import image', true], ['Add comment', true], ['Ask Ash', true], ['Undo', false], ['Redo', false],
			['Select all', false], ['Paste', false], ['Open design', true],
		]);
		pressCanvas(view, 'r');
		pressCanvas(view, 'e');
		pressCanvas(view, 'ArrowRight', { shiftKey: true });
		await clickCanvasBackgroundMenu(view, 'Select all');
		const viewport = view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
		viewport.dispatchEvent(new browser.window.MouseEvent('contextmenu', { clientX: 150, clientY: 50, bubbles: true, cancelable: true }));
		assert.equal(view.domNode.querySelector('.ash-sessions-design-message')!.textContent, '2 objects selected.');
		assert.equal(contextMenu!.getActions().find(action => action.label === 'Group')!.enabled, true);
		await clickCanvasMenu(view, 'Group');
		assert.equal(view.domNode.querySelectorAll('.ash-sessions-design-shapes > svg[data-shape-id]').length, 1);
		await clickCanvasMenu(view, 'Ungroup');
		pressCanvas(view, 'Escape');
		viewport.dispatchEvent(new browser.window.MouseEvent('contextmenu', { clientX: 145, clientY: 50, bubbles: true, cancelable: true }));
		assert.equal(view.domNode.querySelector('.ash-sessions-design-message')!.textContent, '1 objects selected.');
		await clickCanvasMenu(view, 'Delete');
		assert.equal(view.domNode.querySelector('rect[data-shape-id]'), null);
		assert.equal(view.domNode.querySelectorAll('ellipse[data-shape-id]').length, 1);
		await clickCanvasMenu(view, 'Undo');
		assert.equal(view.domNode.querySelectorAll('rect[data-shape-id]').length, 1);
		pressCanvas(view, 'F10', { shiftKey: true });
		view.dispose();
		assert.equal(contextMenu, undefined);
	} finally { view.dispose(); }
});

test('Design edits render fractional geometry, keep input editing separate and undo a whole drag', () => {
	using view = createView();
	view.layout({ width: 200, height: 100 });
	pressCanvas(view, 'r');
	const rect = view.domNode.querySelector<SVGRectElement>('[data-shape-id]')!;
	const width = view.propertiesDomNode.querySelector<HTMLInputElement>('input[aria-label="Width"]')!;
	width.value = '120.5';
	width.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	width.dispatchEvent(keyDown('Backspace', { bubbles: true }));
	assert.equal(rect.getAttribute('width'), '120.5');
	pressCanvas(view, '+');
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	const fire = (type: string, x: number): void => { viewport.dispatchEvent(new browser.window.PointerEvent(type, { pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: 50, bubbles: true })); };
	const before = Number(rect.getAttribute('x'));
	fire('pointerdown', 100);
	fire('pointermove', 124);
	fire('pointermove', 148);
	fire('pointerup', 148);
	assert.equal(Number(rect.getAttribute('x')), before + 40);
	getCanvasEditor(view.domNode)!.undo();
	assert.equal(Number(rect.getAttribute('x')), before);
	getCanvasEditor(view.domNode)!.redo();
	assert.equal(Number(rect.getAttribute('x')), before + 40);
	fire('pointerdown', 148);
	fire('pointermove', 172);
	pressCanvas(view, 'Escape');
	fire('pointerup', 172);
	assert.equal(Number(rect.getAttribute('x')), before + 40);
});

test('Design saves before opening another file and rejects stale writes and invalid files', async () => {
	using view = createView();
	view.layout({ width: 200, height: 100 });
	errors = []; writes.length = 0; revision = '0';
	pressCanvas(view, 'r');
	await view.editor.saveDocument();
	assert.equal(view.domNode.classList.contains('dirty'), false);
	pressCanvas(view, 'e');
	await clickCanvasBackgroundMenu(view, 'Open design');
	assert.equal(view.domNode.querySelectorAll('[data-shape-id]').length, 2);
	const saved = fileContent;
	pressCanvas(view, 'Tab'); pressCanvas(view, 'ArrowRight');
	revision = '99';
	await view.editor.saveDocument();
	assert.equal(writes.at(-1)!.expectedRevision, '2');
	assert.equal(view.domNode.classList.contains('dirty'), true);
	assert.equal(fileContent, saved);
	assert.equal(errors.length, 1);
	await clickCanvasBackgroundMenu(view, 'Open design');
	assert.equal(view.editor.workingCopy.needsSaveRetry, true);
	assert.equal(fileContent, saved);
	revision = '2';
	assert.equal(await view.editor.workingCopy.flushAutoSave(), true);
	fileContent = '{"version":1,"shapes":[{"kind":"rectangle"}]}';
	await clickCanvasBackgroundMenu(view, 'Open design');
	assert.equal(view.domNode.querySelectorAll('[data-shape-id]').length, 2);
	assert.equal(errors.length, 2);
});

test('Design keyboard selection and Chinese properties expose the document content', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView();
		pressCanvas(view, 'r');
		pressCanvas(view, 'e');
		pressCanvas(view, 'Escape');
		pressCanvas(view, 'Tab');
		assert.equal(view.propertiesDomNode.querySelector('input[aria-label="宽度"]') !== null, true);
		assert.match(getCanvasEditor(view.domNode)!.getAccessibleContent(), /矩形[\s\S]*椭圆/u);
		pressCanvas(view, 'Delete');
		assert.equal(view.domNode.querySelector('[data-shape-id]')!.tagName, 'ellipse');
	} finally { resetNlsResolver(); }
});

test('Design edits text and path nodes, groups a selection, and exports safe SVG without changing save state', async () => {
	using view = createView();
	view.layout({ width: 400, height: 300 });
	createText(view);
	const text = view.propertiesDomNode.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text content"]')!;
	text.value = '中文 <script>alert(1)</script>\nSecond line';
	text.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.match(getCanvasEditor(view.domNode)!.getAccessibleContent(), /中文 <script>/u);
	assert.equal(view.domNode.querySelector('script'), null);
	assert.equal(view.domNode.querySelectorAll('[data-text-paragraph]').length, 2);
	view.editor.selectShape(new DocumentCommands(view.editor.workingCopy.model).addShape('path', { x: 200, y: 50 })); pressCanvas(view, 'Enter');
	const outgoing = view.propertiesDomNode.querySelector<HTMLInputElement>('input[aria-label="Outgoing handle X"]')!;
	outgoing.value = '48';
	outgoing.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.match(view.domNode.querySelector('path[data-shape-id]')!.getAttribute('d')!, /C 188 10/u);
	await clickCanvasMenu(view, 'Add node');
	assert.equal(readSelectBoxLabels(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="Path node"]')!).length, 3);
	await clickCanvasMenu(view, 'Remove node');
	const closed = view.propertiesDomNode.querySelector<HTMLInputElement>('input[aria-label="Closed path"]')!;
	closed.click();
	assert.match(view.domNode.querySelector('path[data-shape-id]')!.getAttribute('d')!, / Z$/u);
	pressCanvas(view, 'n');
	pressCanvas(view, 'g');
	assert.equal(view.domNode.querySelectorAll('svg[data-shape-id] > [data-shape-id]').length, 2);
	const width = view.propertiesDomNode.querySelector<HTMLInputElement>('input[aria-label="Width"]')!;
	width.value = '480';
	width.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.equal(view.propertiesDomNode.querySelector('input[aria-label="Height"]')!.getAttribute('type'), 'number');
	await getCanvasEditor(view.domNode)!.saveDocument();
	const saved = fileContent;
	pressCanvas(view, 'ArrowRight');
	await exportFromProperties(view, 'SVG');
	const exported = fileContent;
	assert.equal(view.domNode.classList.contains('dirty'), true);
	const svg = new browser.window.DOMParser().parseFromString(exported, 'image/svg+xml');
	assert.equal(svg.querySelector('parsererror')?.textContent, undefined);
	assert.equal(svg.querySelector('script'), null);
	assert.equal(svg.querySelector('[data-shape-id]'), null);
	assert.equal(svg.querySelector('.ash-sessions-design-selection'), null);
	assert.equal(svg.querySelector('[data-artifact-canvas-text]')!.textContent, '中文 <script>alert(1)</script>\nSecond line');
	assert.equal(svg.querySelector('[contenteditable]'), null);
	assert.match(svg.querySelector('path')!.getAttribute('d')!, / Z$/u);
	getCanvasEditor(view.domNode)!.undo();
	fileContent = saved;
	await clickCanvasBackgroundMenu(view, 'Open design');
	pressCanvas(view, 'Tab');
	pressCanvas(view, 'u');
	assert.equal(view.domNode.querySelectorAll('.ash-sessions-design-shapes > [data-shape-id]').length, 2);
	getCanvasEditor(view.domNode)!.undo();
	assert.equal(view.domNode.querySelectorAll('.ash-sessions-design-shapes > [data-shape-id]').length, 1);
});

test('Design property sections follow the selected object and path stroke edits share undo history', () => {
	using view = createView();
	const sections = (): string[] => [...view.propertiesDomNode.querySelectorAll<HTMLDetailsElement>('details.ash-design-property-section')].filter(section => !section.hidden).map(section => section.querySelector('summary')!.textContent!);
	pressCanvas(view, 'r');
	assert.deepEqual(sections(), ['Components', 'Design resources', 'Layer', 'Arrange', 'Position', 'Layout', 'Appearance', 'Effects', 'Vector tools', 'Link', 'Interactions']);
	const position = [...view.propertiesDomNode.querySelectorAll<HTMLDetailsElement>('details.ash-design-property-section')].find(section => section.querySelector('summary')?.textContent === 'Position')!;
	position.open = false;
	createText(view);
	assert.deepEqual(sections(), ['Components', 'Design resources', 'Layer', 'Arrange', 'Position', 'Layout', 'Appearance', 'Effects', 'Typography', 'Vector tools', 'Link', 'Interactions']);
	assert.equal(position.open, false);
	getCanvasEditor(view.domNode)!.focusProperties();
	assert.equal(position.open, true);
	assert.equal(browser.window.document.activeElement?.getAttribute('aria-label'), 'X');
	view.editor.selectShape(new DocumentCommands(view.editor.workingCopy.model).addShape('path', { x: 200, y: 50 })); pressCanvas(view, 'Enter');
	assert.deepEqual(sections(), ['Components', 'Design resources', 'Layer', 'Arrange', 'Position', 'Layout', 'Appearance', 'Effects', 'Bézier path', 'Vector tools', 'Link', 'Interactions']);
	const path = view.domNode.querySelector<SVGPathElement>('path[data-shape-id]')!;
	const original = path.getAttribute('stroke-width');
	const stroke = view.propertiesDomNode.querySelector<HTMLInputElement>('input[aria-label="Stroke width"]')!;
	stroke.value = '6.5';
	stroke.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.equal(path.getAttribute('stroke-width'), '6.5');
	getCanvasEditor(view.domNode)!.undo();
	assert.equal(path.getAttribute('stroke-width'), original);
	stroke.value = '-1';
	stroke.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.equal(path.getAttribute('stroke-width'), original);
	pressCanvas(view, 'f');
	assert.deepEqual(sections(), ['Components', 'Design resources', 'Layer', 'Arrange', 'Position', 'Layout', 'Appearance', 'Effects', 'Auto layout', 'Link', 'Interactions']);
	assert.equal(view.propertiesDomNode.querySelector<HTMLElement>('.ash-design-frame-properties')!.hidden, false);
});

test('Design properties switch between Page, object and multiple selection while reusing export and fill history', async () => {
	using view = createView();
	const root = view.propertiesDomNode.querySelector<HTMLElement>('.ash-sessions-design-properties')!;
	const editor = getCanvasEditor(view.domNode)!;
	const heading = (): string => root.querySelector('h2')!.textContent!;
	const visibleSections = (): string[] => [...root.querySelectorAll<HTMLDetailsElement>('details.ash-design-property-section')].filter(section => !section.hidden).map(section => section.querySelector('summary')!.textContent!);
	const exportButton = [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Export')!;
	assert.deepEqual({ heading: heading(), sections: visibleSections(), visible: root.classList.contains('visible'), exportDisabled: exportButton.disabled }, { heading: 'Page', sections: ['Design resources', 'Interactions'], visible: true, exportDisabled: true });
	pressCanvas(view, 'r');
	const rectangle = editor.workingCopy.model.value.shapes[0];
	const opacity = root.querySelector<HTMLInputElement>('input[aria-label="Fill opacity (%)"]')!;
	opacity.value = '50'; opacity.dispatchEvent(new browser.window.Event('change'));
	assert.equal(editor.workingCopy.model.value.shapes[0].fill, '#80808080');
	editor.undo();
	assert.equal(editor.workingCopy.model.value.shapes[0].fill, rectangle.fill);
	pressCanvas(view, 'e');
	editor.selectShapes(editor.workingCopy.model.value.shapes.map(shape => shape.id));
	assert.deepEqual({ heading: heading(), sections: visibleSections(), exportDisabled: exportButton.disabled }, { heading: '2 objects selected.', sections: ['Components', 'Design resources', 'Arrange', 'Vector tools', 'Interactions'], exportDisabled: false });
	editor.selectShapes([]);
	assert.equal(heading(), 'Page');
	const beforeExport = editor.workingCopy.model.value;
	await exportFromProperties(view, 'SVG');
	assert.match(writes.at(-1)!.content, /^<svg/u);
	assert.equal(editor.workingCopy.model.value, beforeExport);
});

test('Chinese Design actions and new property labels are localized', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView();
		createText(view);
		assert.equal(view.propertiesDomNode.querySelector('.ash-sessions-design-properties textarea')!.getAttribute('aria-label'), '文字内容');
		assert.deepEqual([...view.propertiesDomNode.querySelectorAll<HTMLDetailsElement>('details.ash-design-property-section')].filter(section => !section.hidden).map(section => section.querySelector('summary')!.textContent), ['组件', '设计资源', '图层', '排列', '位置', '布局', '外观', '效果', '文字排版', '矢量工具', '链接', '交互']);
		view.editor.selectShape(new DocumentCommands(view.editor.workingCopy.model).addShape('path', { x: 200, y: 50 })); pressCanvas(view, 'Enter');
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="出控制点 X"]'));
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="描边宽度"]'));
		pressCanvas(view, 'F10', { shiftKey: true });
		assert.ok(contextMenu!.getActions().some(action => action.label === chinese.bundles.ash['sessions.design.addNode']));
		assert.equal(chinese.bundles.ash['sessions.design.contextMenuHelp'].includes('Shift+F10'), true);
		pressCanvas(view, 'n');
		pressCanvas(view, 'g');
		assert.match(getCanvasEditor(view.domNode)!.getAccessibleContent(), /组合[\s\S]*文字[\s\S]*贝塞尔路径/u);
	} finally { resetNlsResolver(); }
});

test('Rust canvas previews stay local, preserve sibling SVG and commit one shared edit', async () => {
	using view = createView();
	const { editor } = view;
	const { canvasDomNode: viewport, workingCopy } = editor;
	const { model } = workingCopy;
	using second = services.createInstance(CanvasEditorWidget, browser.window.document, workingCopy);
	second.initialize();
	const a = { id: generateUuid(), kind: 'rectangle' as const, x: 10, y: 10, width: 40, height: 40, rotation: 0, fill: '#ff0000' };
	const b = { ...a, id: generateUuid(), x: 100 };
	const frame = { ...a, kind: 'frame' as const, id: generateUuid(), x: 0, y: 0, width: 200, height: 100, clip: true, children: [a, b] };
	model.replace(documentFromShapes([frame]));
	const element = (id: string, root = viewport) => root.querySelector<SVGElement>(`[data-shape-id="${id}"]`)!;
	const sibling = element(b.id);
	const observer = new browser.window.MutationObserver(() => { });
	observer.observe(sibling, { attributes: true, childList: true, subtree: true });
	const version = model.version;
	for (const stop of ['lostpointercapture', 'pointercancel', 'pointerup']) {
		fireCanvasPointer(viewport, 'pointerdown', 30, 30);
		fireCanvasPointer(viewport, 'pointermove', 35, 40);
		fireCanvasPointer(viewport, 'pointermove', 60, 50);
		assert.equal(element(a.id).getAttribute('x'), '40');
		assert.equal(element(a.id, second.canvasDomNode).getAttribute('x'), '10');
		assert.equal(model.version, version);
		assert.equal(model.canUndo, false);
		assert.equal(editor.hitTest({ x: 72, y: 52 })?.id, a.id);
		fireCanvasPointer(viewport, stop, 60, 50);
		assert.equal(element(a.id).getAttribute('x'), stop === 'pointerup' ? '40' : '10');
	}
	assert.equal(element(a.id, second.canvasDomNode).getAttribute('x'), '40');
	assert.equal(element(b.id), sibling);
	assert.equal(observer.takeRecords().length, 0);
	observer.disconnect();
	second.undo();
	assert.equal(model.canUndo, false);
	assert.equal(element(a.id).getAttribute('x'), '10');
	fireCanvasPointer(viewport, 'pointerdown', 30, 30);
	fireCanvasPointer(viewport, 'pointermove', 60, 50);
	model.applyEdit([{ ...frame, children: [b, { ...a, x: 26 }] }]);
	fireCanvasPointer(viewport, 'pointerup', 60, 50);
	assert.equal(element(a.id).getAttribute('x'), '26');
	assert.equal(element(b.id), sibling);
	assert.equal(sibling.nextElementSibling, element(a.id));
	const incremental = element(frame.id).outerHTML;
	using reopened = services.createInstance(CanvasEditorWidget, browser.window.document, workingCopy);
	reopened.initialize();
	assert.equal(element(frame.id, reopened.canvasDomNode).outerHTML, incremental);
});

test('Incremental canvas keeps root paint order through filter replacement, insert, reorder and removal', async () => {
	using view = createView();
	const { editor } = view;
	const { model } = editor.workingCopy;
	const a = { id: generateUuid(), kind: 'rectangle' as const, x: 0, y: 0, width: 30, height: 30, rotation: 0, fill: '#ff0000' };
	const b = { ...a, id: generateUuid() }, c = { ...a, id: generateUuid() };
	const roots = () => [...editor.canvasDomNode.querySelectorAll<SVGElement>('.ash-sessions-design-shapes > [data-shape-id]')];
	model.replace(documentFromShapes([a, b]));
	const sibling = roots()[1];
	const filtered = { ...a, blendMode: 'plus-darker' as const };
	for (const shapes of [[filtered, b], [c, filtered, b], [b, c, a], [b, a]]) {
		model.applyEdit(shapes);
		assert.deepEqual(roots().map(node => node.dataset.shapeId), shapes.map(shape => shape.id));
		assert.equal(roots()[shapes.indexOf(b)], sibling);
		assert.equal(editor.hitTest({ x: 15, y: 15 })?.id, shapes.at(-1)!.id);
	}
});

test('Design editors share document edits and history while keeping selection, camera and lifetime separate', () => {
	using document = services.createInstance(CanvasWorkingCopy, CanvasWorkspaceId.Design);
	using first = services.createInstance(CanvasEditorWidget, browser.window.document, document);
	using second = services.createInstance(CanvasEditorWidget, browser.window.document, document);
	for (const editor of [first, second]) {
		editor.initialize();
		editor.layout({ width: 400, height: 300 });
		browser.window.document.body.append(editor.domNode);
	}
	pressCanvas(first, 'r');
	assert.equal(second.domNode.querySelectorAll('[data-shape-id]').length, 1);
	assert.match(first.getAccessibleContent(), /Selected/u);
	assert.doesNotMatch(second.getAccessibleContent(), /Selected/u);
	pressCanvas(second, 'ArrowRight');
	assert.deepEqual(projectedTransform(first), { panX: 0, panY: 0, scale: 1 });
	assert.deepEqual(projectedTransform(second), { panX: -60, panY: 0, scale: 1 });
	pressCanvas(second, 'Tab');
	pressCanvas(second, 'ArrowRight');
	assert.equal(first.domNode.querySelector('[data-shape-id]')!.getAttribute('x'), '141');
	first.undo();
	assert.equal(second.domNode.querySelector('[data-shape-id]')!.getAttribute('x'), '140');
	first.undo();
	assert.equal(second.domNode.querySelectorAll('[data-shape-id]').length, 0);
	second.redo();
	assert.equal(first.domNode.querySelectorAll('[data-shape-id]').length, 1);
	const firstInteractionEditor = first.getContribution(InteractionEditor);
	const secondInteractionEditor = second.getContribution(InteractionEditor);
	assert.ok(firstInteractionEditor && secondInteractionEditor);
	assert.notEqual(firstInteractionEditor, secondInteractionEditor);
	first.dispose();
	assert.equal(firstInteractionEditor.isDisposed, true);
	assert.equal(first.getContribution(InteractionEditor), undefined);
	assert.equal(secondInteractionEditor.isDisposed, false);
	assert.equal(getCanvasEditor(first.domNode), undefined);
	pressCanvas(second, 'e');
	assert.equal(document.model.value.shapes.length, 2);
	assert.equal(first.domNode.querySelector('.ash-canvas-viewport'), null);
});

test('Design browser close does not show a manual save confirmation', () => {
	const page = createView();
	try {
		pressCanvas(page, 'r');
		const before = new browser.window.Event('beforeunload', { cancelable: true });
		browser.window.dispatchEvent(before);
		assert.equal(before.defaultPrevented, false);
		page.dispose();
		const after = new browser.window.Event('beforeunload', { cancelable: true });
		browser.window.dispatchEvent(after);
		assert.equal(after.defaultPrevented, false);
		assert.equal(getCanvasEditor(page.domNode), undefined);
	} finally { page.dispose(); }
});

test('Design places every shape from the shared grid and connects existing shapes by dragging', async () => {
	using view = createView();
	const { editor } = view;
	const { model } = editor.workingCopy;
	const viewport = editor.canvasDomNode;
	for (const [index, definition] of editor.shapes.entries()) {
		await clickAction(view, 'Shape tools');
		const grid = colorContextView.getContextViewElement().querySelector('.ash-canvas-shapes')!;
		const label = definition.label.value;
		grid.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
		assert.equal(editor.currentTool, CanvasTool.Select);
		await clickAction(view, label);
		assert.equal(editor.currentTool, CanvasTool.Shape);
		assert.equal(editor.preferredShape, definition);
		assert.equal(model.value.shapes.length, index);
		const x = 100 + index % 5 * 200, y = 100 + Math.floor(index / 5) * 200;
		fireCanvasPointer(viewport, 'pointerdown', x, y);
		fireCanvasPointer(viewport, 'pointerup', x, y);
		const shape = model.value.shapes[index];
		assert.equal(shape.kind, definition.id === 'rectangle' || definition.id === 'ellipse' ? definition.id : 'path');
		assert.equal(editor.currentTool, CanvasTool.Select);
		assert.deepEqual([...editor.selection.ids], [shape.id]);
	}
	await clickAction(view, 'Connector');
	fireCanvasPointer(viewport, 'pointerdown', 100, 100);
	fireCanvasPointer(viewport, 'pointerup', 300, 100);
	const [from, to] = model.value.shapes;
	const connector = model.value.shapes.at(-1)!;
	assert.ok(connector.kind === 'path');
	assert.deepEqual(connector.connector, { from: from.id, to: to.id });
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes, model.value.shapes);
	model.undo();
	assert.equal(model.value.shapes.length, 10);
});

test('Design tool contribution draws a shape at document coordinates and hand gestures preserve objects', async () => {
	using view = createView();
	view.layout({ width: 400, height: 300 });
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	const pointer = (type: string, x: number, y: number): void => {
		viewport.dispatchEvent(new browser.window.PointerEvent(type, { pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
	};
	const tools = view.domNode.querySelector('.ash-floating-toolbar')!;
	tools.querySelector<HTMLButtonElement>('button[aria-label="Rectangle"]')!.click();
	pointer('pointerdown', 40, 30);
	pointer('pointermove', 180, 90);
	assert.equal(view.domNode.querySelectorAll('[data-shape-id]').length, 0);
	pointer('pointerup', 180, 90);
	const rectangle = view.domNode.querySelector('[data-shape-id]')!;
	assert.deepEqual(['x', 'y', 'width', 'height'].map(field => rectangle.getAttribute(field)), ['40', '30', '140', '60']);
	tools.querySelector<HTMLButtonElement>('button[aria-label="Selection tools"]')!.click();
	const menu = contextMenu!;
	await menu.getActions().find(action => action.label === 'Move canvas (H)')!.run(menu.getActionsContext?.());
	menu.onHide!(false);
	pointer('pointerdown', 100, 60);
	pointer('pointermove', 120, 70);
	pointer('pointerup', 120, 70);
	assert.deepEqual(projectedTransform(view), { panX: 20, panY: 10, scale: 1 });
	assert.equal(rectangle.getAttribute('x'), '40');
	getCanvasEditor(view.domNode)!.undo();
	assert.equal(view.domNode.querySelector('[data-shape-id]'), null);
	await clickAction(view, 'Draw');
	pointer('pointerdown', 30, 20);
	pointer('pointermove', 40, 30);
	pointer('pointermove', 60, 20);
	pointer('pointerup', 60, 20);
	assert.equal(view.domNode.querySelector('path[data-shape-id]') !== null, true);
	await clickAction(view, 'Design');
	tools.querySelector<HTMLButtonElement>('button[aria-label="Pen (P)"]')!.click();
	pointer('pointerdown', 100, 20); pointer('pointerup', 100, 20);
	pointer('pointerdown', 160, 80); pointer('pointermove', 180, 90); pointer('pointerup', 180, 90);
	pressCanvas(view, 'Enter');
	assert.equal(view.domNode.querySelectorAll('path[data-shape-id]').length, 2);
	getCanvasEditor(view.domNode)!.undo();
	assert.equal(view.domNode.querySelectorAll('path[data-shape-id]').length, 1);
});

test('Registered Design tools and modes act on the originating editor and preserve grouped choices', async () => {
	using first = createView();
	using second = createView();
	const editor = getCanvasEditor(first.domNode)!;
	await commandService.executeCommand('sessions.design.tool.ellipse', editor);
	await clickAction(first, 'Pen (P)');
	await clickAction(first, 'Ellipse');
	assert.equal(first.domNode.querySelector('button[aria-label="Ellipse"]')!.getAttribute('aria-pressed'), 'true');
	await commandService.executeCommand('sessions.design.mode.draw', editor);
	assert.deepEqual(
		[first, second].map(view => view.domNode.querySelector('button[aria-label="Draw"]')!.getAttribute('aria-pressed')),
		['true', 'false'],
	);
	await clickAction(first, 'Design');
	const trigger = first.domNode.querySelector<HTMLButtonElement>('button[aria-label="Shape tools"]')!;
	trigger.click();
	const grid = colorContextView.getContextViewElement().querySelector('.ash-canvas-shapes')!;
	assert.deepEqual(Array.from(grid.querySelectorAll('button'), button => button.getAttribute('aria-label')),
		['Rectangle', 'Rounded rectangle', 'Ellipse', 'Diamond', 'Arrow right', 'Arrow left', 'Arrow up', 'Arrow down', 'Line', 'Connector']);
	grid.querySelector<HTMLButtonElement>('[aria-label="Diamond"]')!.click();
	assert.ok(first.domNode.querySelector('button[aria-label="Diamond"]'));
	assert.ok(second.domNode.querySelector('button[aria-label="Rectangle"]'));
});

test('Motion keyframes round trip, scrub without editing and undo with design identities', async () => {
	using view = createView();
	view.layout({ width: 400, height: 300 });
	pressCanvas(view, 'r');
	await clickAction(view, 'Motion');
	await clickAction(view, 'Add keyframe');
	const x = view.domNode.querySelector<HTMLInputElement>('input[aria-label="Keyframe X"]')!;
	x.value = '240';
	x.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	const opacity = view.domNode.querySelector<HTMLInputElement>('input[aria-label="Keyframe opacity"]')!;
	opacity.value = '0.5'; opacity.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	const timeline = view.domNode.querySelector<HTMLInputElement>('input[aria-label="Animation time (ms)"]')!;
	timeline.value = '500'; timeline.dispatchEvent(new browser.window.Event('input', { bubbles: true }));
	const rectangle = view.domNode.querySelector<SVGGraphicsElement>('[data-shape-id]')!;
	assert.deepEqual([rectangle.getAttribute('x'), rectangle.getAttribute('opacity')], ['190', '0.75']);
	assert.equal(view.domNode.querySelector('.ash-canvas-selection rect')!.getAttribute('x'), '190');
	assert.equal(view.domNode.querySelector('.ash-sessions-design-selection')!.classList.contains('visible'), true);
	await clickAction(view, 'Add keyframe');
	assert.equal(view.domNode.querySelector<HTMLSelectElement>('select[aria-label="Keyframe"]')!.options.length, 3);
	await getCanvasEditor(view.domNode)!.saveDocument();
	const saved = fileContent;
	assert.equal((await readSaved(saved)).shapes[0].motion!.keyframes.length, 3);
	timeline.value = '750'; timeline.dispatchEvent(new browser.window.Event('input', { bubbles: true }));
	assert.equal(view.domNode.classList.contains('dirty'), false);
	await exportFromProperties(view, 'SVG');
	assert.match(fileContent, /^<svg\b[\s\S]*<rect\b/u);
	assert.equal(view.domNode.classList.contains('dirty'), false);
	const { exportCanvasSvg } = await import('../../contrib/canvas/browser/export/canvasSvgExport.js');
	assert.match(exportCanvasSvg(getCanvasEditor(view.domNode)!.workingCopy.model.value, new Map(), 0, undefined, true), /@keyframes[\s\S]*opacity: 0\.5/u);
	fileContent = saved;
	await clickAction(view, 'Design');
	await clickCanvasBackgroundMenu(view, 'Open design');
	assert.equal(rectangle.getAttribute('x'), '140');
	pressCanvas(view, 'Tab');
	await clickAction(view, 'Motion');
	assert.equal(view.domNode.querySelector<HTMLSelectElement>('select[aria-label="Keyframe"]')!.options.length, 3);
	await clickAction(view, 'Remove animation');
	getCanvasEditor(view.domNode)!.undo();
	assert.equal(view.domNode.querySelector<HTMLSelectElement>('select[aria-label="Keyframe"]')!.options.length, 3);
});

test('Chinese tool, mode and timeline names are translated', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView();
		assert.ok(view.domNode.querySelector('button[aria-label="选择工具"]'));
		assert.ok(view.domNode.querySelector('button[aria-label="形状工具"]'));
		createText(view);
		const text = view.propertiesDomNode.querySelector<HTMLTextAreaElement>('textarea[aria-label="文字内容"]')!;
		text.value = '</script><script>alert(1)</script> 中文';
		text.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		await clickAction(view, '动效');
		await clickAction(view, '添加关键帧');
		assert.ok(view.domNode.querySelector('input[aria-label="关键帧透明度"]'));
	} finally { resetNlsResolver(); }
});


test('Design panels share the editor selection and detach when the pane hides', () => {
	using view = createView();
	pressCanvas(view, 'r');
	pressCanvas(view, 'e');
	assert.equal(view.domNode.querySelector('.ash-sessions-design-properties'), null);
	assert.equal(view.layersDomNode.querySelectorAll('[role="treeitem"]').length, 2);
	const rectangle = [...view.layersDomNode.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(element => element.textContent?.includes('Rectangle'))!;
	rectangle.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
	assert.deepEqual([...view.canvasEditors.activeEditor.get()!.selection.ids], [view.editor.workingCopy.model.value.shapes[0]!.id]);
	const ellipse = [...view.layersDomNode.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(element => element.textContent?.includes('Ellipse'))!;
	ellipse.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true, shiftKey: true }));
	assert.equal(view.canvasEditors.activeEditor.get()!.selection.ids.size, 2);
	assert.equal(view.propertiesDomNode.querySelector('.ash-sessions-design-properties')!.classList.contains('visible'), true);
	assert.equal(view.propertiesDomNode.querySelector('.ash-design-properties-heading')!.textContent, '2 objects selected.');
	rectangle.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
	assert.equal(view.propertiesDomNode.querySelector('.ash-sessions-design-properties')!.classList.contains('visible'), true);
	view.pane.setVisible(false);
	assert.equal(view.canvasEditors.activeEditor.get(), undefined);
	assert.equal(view.propertiesDomNode.querySelector('.ash-sessions-design-properties'), null);
	assert.equal(view.layersDomNode.querySelectorAll('[role="treeitem"]').length, 0);
	view.pane.setVisible(true);
	assert.equal(view.layersDomNode.querySelectorAll('[role="treeitem"]').length, 2);
	assert.equal(view.propertiesDomNode.querySelector('.ash-sessions-design-properties')!.classList.contains('visible'), true);
});

test('Design shutdown automatically saves hidden documents without asking to save', async () => {
	using child = services.createChild();
	using shutdown = new Emitter<IBeforeShutdownEvent>();
	child.registerInstance(ILifecycleService, { ...services.get(ILifecycleService), onBeforeShutdown: shutdown.event });
	using copies = registerCanvasWorkingCopies(child);
	using canvasEditors = child.createInstance(CanvasEditorService);
	child.registerInstance(ICanvasEditorService, canvasEditors);
	using page = child.createInstance(CanvasWorkspace, copies.getDocument(CanvasWorkspaceId.Design));
	const host = browser.window.document.createElement('section');
	browser.window.document.body.append(host);
	using cleanupHost = toDisposable(() => host.remove());
	browser.window.document.body.append(host);
	using hostCleanup = toDisposable(() => host.remove());
	page.create(host);
	page.setVisible(true);
	const editor = canvasEditors.activeEditor.get()!;
	const isVetoed = async (): Promise<boolean> => {
		const vetoes: (boolean | Promise<boolean>)[] = [];
		shutdown.fire({ reason: 'windowClose', veto: value => { vetoes.push(value); } });
		return (await Promise.all(vetoes)).some(Boolean);
	};
	try {
		pressCanvas(editor, 'r');
		page.setVisible(false);
		saveDecision = ConfirmResult.CANCEL;
		assert.equal(await isVetoed(), false);
		assert.equal(copies.getDocument(CanvasWorkspaceId.Design).isDirty, false);
		saveDecision = ConfirmResult.SAVE;
		assert.equal(await isVetoed(), false);
		assert.equal((await readSaved()).shapes.length, 1);
		assert.equal(copies.getDocument(CanvasWorkspaceId.Design).isDirty, false);
		assert.equal(canvasEditors.activeEditor.get(), undefined);
		page.setVisible(true);
		pressCanvas(editor, 'e');
		saveDecision = ConfirmResult.DONT_SAVE;
		assert.equal(await isVetoed(), false);
		assert.equal(services.get(IWorkingCopyService).get(DESIGN_EDITOR_RESOURCE).length, 1);
	} finally { saveDecision = ConfirmResult.DONT_SAVE; }
});

test('Design panel labels and empty states follow Chinese localization', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView();
		assert.equal(view.layersDomNode.querySelector('[role="tree"]')!.getAttribute('aria-label'), '图层');
		assert.match(view.layersDomNode.textContent!, /绘制对象后会显示对应图层。/u);
		assert.equal(view.propertiesDomNode.querySelector('.ash-design-properties-heading')!.textContent, '页面');
		assert.equal(view.propertiesDomNode.querySelector('.ash-design-page-summary'), null);
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="页面背景颜色"]'));
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="页面背景不透明度（%）"]'));
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="描边不透明度（%）"]'));
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="阴影不透明度（%）"]'));
		assert.ok(view.propertiesDomNode.querySelector('[role="combobox"][aria-label="导出格式"]'));
		assert.match(view.propertiesDomNode.textContent!, /网格 · 12 像素/u);
	} finally { resetNlsResolver(); }
});


test('Registered properties panes only borrow their own active canvas and release it while hidden', () => {
	using child = services.createChild();
	using copies = registerCanvasWorkingCopies(child);
	using editors = child.createInstance(CanvasEditorService);
	child.registerInstance(ICanvasEditorService, editors);
	const host = browser.window.document.createElement('section');
	browser.window.document.body.append(host);
	using cleanupHost = toDisposable(() => host.remove());
	browser.window.document.body.append(host);
	using cleanup = toDisposable(() => host.remove());
	using design = createPropertiesPane(child, host, 'design');
	using slides = createPropertiesPane(child, host, 'slides');
	assert.ok(design instanceof DesignPropertiesViewPane);
	using first = child.createInstance(CanvasWorkspace, copies.createArtifactDocument('slides', createSlides()));
	using second = child.createInstance(CanvasWorkspace, copies.createArtifactDocument('slides', createSlides()));
	first.create(host);
	second.create(host);
	first.setVisible(true);
	const firstControls = editors.activeEditor.get()!.properties.domNode;
	const format = firstControls.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Export format"]')!;
	assert.deepEqual(readSelectBoxLabels(format), ['PPTX', 'PDF', 'PNG', 'Ash source file (.ash)']);
	editors.activeEditor.get()!.setMode(CanvasEditorMode.Draw);
	assert.equal(editors.activeEditor.get()!.currentMode, CanvasEditorMode.Design);
	assert.doesNotMatch(slides.getPropertiesHelp(), /Vector editing|Publish library/u);
	assert.equal(slides.element.contains(firstControls), true);
	assert.equal(design.element.contains(firstControls), false);
	second.setVisible(true);
	assert.equal(host.contains(firstControls), false);
	assert.equal(slides.element.contains(editors.activeEditor.get()!.properties.domNode), true);
	assert.equal(slides.element.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Export format"]')!.textContent, 'PPTX');
	slides.setVisible(false);
	assert.equal(host.contains(editors.activeEditor.get()!.properties.domNode), false);
	first.setVisible(true);
	assert.equal(host.contains(firstControls), false);
	slides.setVisible(true);
	assert.equal(slides.element.contains(firstControls), true);
	assert.equal(slides.element.querySelector('[role="combobox"][aria-label="Export format"]'), format);
	assert.equal(format.textContent, 'PPTX');
	assert.equal(slides.element.querySelectorAll('.ash-design-page-properties').length, 1);
	assert.equal(slides.element.querySelectorAll('.ash-design-resources, .ash-interaction-properties, .ash-design-guide-row').length, 0);
});

test('Canvas editor owns the grid capability and exposes the grid switch only for modes that opt in', () => {
	using child = services.createChild();
	using copies = registerCanvasWorkingCopies(child);
	using editors = child.createInstance(CanvasEditorService);
	child.registerInstance(ICanvasEditorService, editors);
	const host = browser.window.document.createElement('section');
	browser.window.document.body.append(host);
	using cleanupHost = toDisposable(() => host.remove());
	browser.window.document.body.append(host);
	using cleanup = toDisposable(() => host.remove());

	using designPane = createPropertiesPane(child, host, 'design');
	using designWorkspace = child.createInstance(CanvasWorkspace, copies.createArtifactDocument('design', []));
	designWorkspace.create(host);
	designWorkspace.setVisible(true);
	const design = editors.activeEditor.get()!;
	assert.equal(design.hasGrid, true);
	assert.equal(design.gridSize, 12);
	assert.equal(design.showGrid, true);
	assert.equal(design.canvasDomNode.classList.contains('show-grid'), true);
	const gridSwitch = designPane.element.querySelector<HTMLInputElement>('.ash-design-guide-row input[role="switch"]')!;
	assert.ok(gridSwitch);
	assert.equal(gridSwitch.checked, true);
	gridSwitch.click();
	assert.equal(design.showGrid, false);
	assert.equal(design.canvasDomNode.classList.contains('show-grid'), false);
	gridSwitch.click();
	assert.equal(design.showGrid, true);
	assert.equal(design.canvasDomNode.classList.contains('show-grid'), true);

	for (const kind of ['whiteboard', 'slides'] as const) {
		using workspace = child.createInstance(CanvasWorkspace, copies.createArtifactDocument(kind, kind === 'slides' ? createSlides() : []));
		workspace.create(host);
		workspace.setVisible(true);
		const editor = editors.activeEditor.get()!;
		assert.equal(editor.hasGrid, false, kind);
		assert.equal(editor.showGrid, false, kind);
		assert.equal(editor.canvasDomNode.classList.contains('show-grid'), false, kind);
		assert.equal(editor.properties.layoutGuide, undefined, kind);
	}
});

test('Motion shares edits, isolates playheads and inserts assets into the displayed scene', async () => {
	using child = services.createChild();
	using copies = registerCanvasWorkingCopies(child);
	const host = browser.window.document.createElement('section');
	browser.window.document.body.append(host);
	using cleanupHost = toDisposable(() => host.remove());
	const { createMotionTemplate, motionTemplates } = await import('../../contrib/motion/common/motionTemplates.js');
	const film = () => copies.createArtifactDocument('motion', createMotionTemplate({ template: motionTemplates()[4], seconds: 5, ratio: '16:9' }));
	const doc = film();
	using first = child.createInstance(MotionEditor, browser.window.document, doc);
	using second = child.createInstance(MotionEditor, browser.window.document, doc);
	using other = child.createInstance(MotionEditor, browser.window.document, film());
	for (const pane of [first, second, other]) {
		host.append(pane.domNode);
		pane.setVisible(true);
	}
	second.domNode.querySelectorAll<HTMLButtonElement>('.ash-motion-shot')[1].click();
	assert.equal(first.currentFrame?.id, doc.model.value.shapes[0].id);
	assert.equal(second.currentFrame?.id, doc.model.value.shapes[1].id);
	await second.insertAsset({ kind: 'text', text: 'Orbits' });
	const closing = doc.model.value.shapes[1];
	assert.equal(doc.model.value.shapes.length, 2);
	assert.ok(closing.kind === 'frame' && closing.children.some(layer => layer.kind === 'text' && layer.text === 'Orbits'));
	assert.doesNotMatch(first.domNode.querySelector('.ash-motion-picture')!.textContent!, /Orbits/u);
	assert.match(second.domNode.querySelector('.ash-motion-picture')!.textContent!, /Orbits/u);
	assert.doesNotMatch(other.domNode.querySelector('.ash-motion-strip')!.textContent!, /Orbits/u);
	assert.equal(second.domNode.querySelector('.ash-canvas-viewport'), null);
	first.setVisible(false);
	doc.model.undo();
	assert.doesNotMatch(second.domNode.querySelector('.ash-motion-picture')!.textContent!, /Orbits/u);
	first.setVisible(true);
	assert.equal(first.currentFrame?.id, doc.model.value.shapes[0].id);
	assert.equal(second.currentFrame?.id, closing.id);
});

test('Motion shares only visible timed scenes, resumes split animations and omits editing metadata', async () => {
	using child = services.createChild();
	using copies = registerCanvasWorkingCopies(child);
	const { canvasHtmlPreview } = await import('../../contrib/canvasEditor/browser/export/canvasPreview.js');
	const { createMotionTemplate, motionTemplates } = await import('../../contrib/motion/common/motionTemplates.js');
	const { text } = await import('./fixtures/artifactExampleShapes.js');
	const [first, second] = createMotionTemplate({ template: motionTemplates()[4], seconds: 5, ratio: '9:16' });
	const extra = text(20, 20, 200, 'Unpublished', 15, '#000000');
	const film = copies.createArtifactDocument('motion', [
		{ ...first, scene: { ...first.scene, sourceStart: 100, sourceDuration: 1250 }, children: [...first.children, { ...extra, visible: false }] },
		{ ...second, speakerNotes: 'Secret notes', scene: { ...second.scene, caption: 'End <script>' } },
		{ ...extra, id: generateUuid() },
	]);
	const output = canvasHtmlPreview(film)!;
	const files = await output.render();
	assert.ok(Array.isArray(files));
	assert.equal(files.length, 1);
	const html = files[0].content;
	assert.match(html, /prefers-reduced-motion: no-preference/u);
	assert.match(html, /animation-delay:-200ms/u);
	assert.match(html, /scene 2500ms linear 2500ms 1 forwards/u);
	assert.match(html, /viewBox="0 0 720 1280"/u);
	assert.match(html, /End &lt;script&gt;/u);
	assert.doesNotMatch(html, /Unpublished|Secret notes|data-shape-id|<script/u);
	assert.ok(!html.includes(film.model.value.documentId));
	film.model.applyEdit([{ ...first, visible: false }, extra]);
	assert.equal(output.canRender(), false);
	assert.deepEqual(await output.render(), []);
});

test('Motion renders independently of CanvasEditor, follows reduced motion and updates properties exports', async () => {
	using child = services.createChild();
	using copies = registerCanvasWorkingCopies(child);
	const host = browser.window.document.createElement('section');
	browser.window.document.body.append(host);
	using cleanupHost = toDisposable(() => host.remove());
	using preferences = new WorkbenchConfigurationService();
	using accessibility = new AccessibilityService({ root: host, configurationService: preferences, contextKeyService: contextKeys });
	child.registerInstance(IAccessibilityService, accessibility);
	using hover = new HoverService(preferences, child.get(IContextViewService), child.get(IContextMenuService));
	child.registerInstance(IHoverService, hover);
	using pins = child.createInstance(ArtifactPinService);
	child.registerInstance(IArtifactPinService, pins);
	child.registerInstance(IEditorPartsService, {
		_serviceBrand: undefined,
		openEditorsInNewWindow: unexpected,
	} as unknown as import('../../../workbench/browser/parts/editor/editorParts.js').IEditorPartsService);
	const onDidChangeEditors = new Emitter<void>();
	let activePane: InstanceType<typeof MotionEditorPane> | undefined;
	child.registerInstance(IEditorPart, {
		onDidChangeEditors: onDidChangeEditors.event,
		get activeGroup() { return { activePane }; },
	} as unknown as import('../../../workbench/browser/parts/editor/editorPart.js').IEditorPart);
	const motionPane = child.createInstance(MotionEditorPane);
	using cleanupPane = toDisposable(() => motionPane.dispose());
	const paneContainer = browser.window.document.createElement('div');
	host.append(paneContainer);
	motionPane.create(paneContainer);
	const doc = copies.createArtifactDocument('motion', []);
	await motionPane.setInput({ resource: doc.resource, editorId: MOTION_EDITOR_ID }, new AbortController().signal);
	motionPane.setVisible(true);
	activePane = motionPane;
	using properties = createPropertiesPane(child, host, 'motion');
	const samples = paneContainer.querySelector<HTMLButtonElement>('.ash-motion-dots .ash-button')!;
	assert.equal(samples.getAttribute('aria-label'), 'Pause samples');
	await preferences.updateValue(AccessibilityConfiguration.reduceMotion, 'on');
	assert.equal(samples.getAttribute('aria-label'), 'Play samples');
	await preferences.updateValue(AccessibilityConfiguration.reduceMotion, 'off');
	assert.equal(samples.getAttribute('aria-label'), 'Pause samples');
	samples.click();
	await preferences.updateValue(AccessibilityConfiguration.reduceMotion, 'auto');
	assert.equal(samples.getAttribute('aria-label'), 'Play samples');
	assert.ok(paneContainer.querySelector('.ash-motion-editor .ash-floating-toolbar'));
	assert.equal(paneContainer.querySelector('.ash-canvas-viewport'), null);
	assert.equal(paneContainer.querySelector('.ash-sessions-design-view'), null);
	const { createMotionTemplate, motionTemplates } = await import('../../contrib/motion/common/motionTemplates.js');
	doc.model.applyEdit(createMotionTemplate({ template: motionTemplates()[4], seconds: 5, ratio: '16:9' }));
	const options = readSelectBoxLabels(properties.element.querySelector<HTMLElement>('[role="combobox"][aria-label="Export format"]')!);
	assert.ok(options.includes('Export MP4'));
	assert.ok(options.includes('Export current frame as PNG'));
	assert.match(properties.getPropertiesHelp(), /export format/u);
	onDidChangeEditors.dispose();
});

test('Design page instances share the window document and retain independent editing state', async () => {
	using child = services.createChild();
	using copies = registerCanvasWorkingCopies(child);
	using canvasEditors = child.createInstance(CanvasEditorService);
	child.registerInstance(ICanvasEditorService, canvasEditors);
	using firstPage = child.createInstance(CanvasWorkspace, copies.getDocument(CanvasWorkspaceId.Design));
	using secondPage = child.createInstance(CanvasWorkspace, copies.getDocument(CanvasWorkspaceId.Design));
	const host = browser.window.document.createElement('section');
	browser.window.document.body.append(host);
	using cleanupHost = toDisposable(() => host.remove());
	browser.window.document.body.append(host);
	using hostCleanup = toDisposable(() => host.remove());
	firstPage.create(host);
	firstPage.setVisible(true);
	const first = canvasEditors.activeEditor.get()!;
	pressCanvas(first, 'r');
	pressCanvas(first, '+');
	secondPage.create(host);
	secondPage.setVisible(true);
	const second = canvasEditors.activeEditor.get()!;
	assert.notEqual(first, second);
	assert.equal(first.workingCopy, second.workingCopy);
	assert.equal(services.get(IWorkingCopyService).get(DESIGN_EDITOR_RESOURCE).length, 1);
	assert.equal(second.domNode.querySelectorAll('[data-shape-id]').length, 1);
	assert.equal(second.selection.ids.size, 0);
	assert.equal(projectedTransform(first).scale, 1.2);
	assert.equal(projectedTransform(second).scale, 1);
	pressCanvas(second, 'e');
	assert.equal(first.workingCopy.model.value.shapes.length, 2);
	first.focus();
	assert.equal(canvasEditors.activeEditor.get(), first);
	assert.equal(first.selection.ids.size, 1);
	firstPage.dispose();
	assert.equal(canvasEditors.activeEditor.get(), second);
	assert.equal(second.workingCopy.isDisposed, false);
	using reference = await copies.acquire(second.workingCopy.resource);
	assert.equal(reference?.object, second.workingCopy);
	secondPage.dispose();
	assert.equal(canvasEditors.activeEditor.get(), undefined);
	assert.equal(second.workingCopy.model.value.shapes.length, 2);
});

function imageFixture() {
	const bytes = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64'));
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const asset = { id: generateUuid(), name: 'product.png', versions: [{ id: generateUuid(), sha256, path: `assets/${sha256}`, mediaType: 'image/png' as const, width: 1, height: 1 }] };
	const image = { id: generateUuid(), kind: 'image' as const, assetId: asset.id, assetVersionId: asset.versions[0].id, crop: { x: 0, y: 0, width: 1, height: 1 }, x: 20, y: 30, width: 200, height: 100, rotation: 0, fill: '#ffffff' };
	const frame = { id: generateUuid(), kind: 'frame' as const, clip: true, children: [image], x: 100, y: 200, width: 640, height: 480, rotation: 0, fill: '#ffffff' };
	return { bytes, sha256, asset, image, frame };
}

test('Frame image properties, package media, backup recovery and SVG export keep one editable document', async () => {
	using view = createView();
	const controller = view.editor.workingCopy;
	const { bytes, sha256, asset, image, frame } = imageFixture();
	controller.restoreBackup(JSON.stringify({ manifest: serializeCanvasDocument(documentFromShapes([frame], undefined, [asset])), media: { [sha256]: Buffer.from(bytes).toString('base64') } }));
	const editor = getCanvasEditor(view.domNode)!;
	editor.selectShape(image.id);
	assert.deepEqual([...view.propertiesDomNode.querySelectorAll<HTMLDetailsElement>('details.ash-design-property-section')].filter(section => !section.hidden).map(section => section.querySelector('summary')!.textContent), ['Components', 'Design resources', 'Layer', 'Arrange', 'Position', 'Layout', 'Appearance', 'Effects', 'Image crop', 'Constraints', 'Link', 'Interactions']);
	const crop = view.propertiesDomNode.querySelector<HTMLInputElement>('input[aria-label="Crop width (%)"]')!;
	crop.value = '50'; crop.dispatchEvent(new browser.window.Event('change'));
	assert.equal(view.domNode.querySelector('svg[data-shape-id] svg[data-shape-id]')!.getAttribute('viewBox'), '0 0 0.5 1');
	pressCanvas(view, 'ArrowRight');
	assert.equal((controller.model.value.shapes[0] as typeof frame).children[0].x, 21);
	editor.selectShape(frame.id);
	const width = view.propertiesDomNode.querySelector<HTMLInputElement>('input[aria-label="Width"]')!;
	width.value = '800'; width.dispatchEvent(new browser.window.Event('change'));
	assert.equal((controller.model.value.shapes[0] as typeof frame).children[0].width, 200);
	const beforeSave = controller.model.value;
	fileContent = ''; revision = '0'; errors = []; binaryFiles.clear();
	assert.equal(await editor.saveDocument(), true);
	assert.deepEqual(binaryFiles.get(URI.joinPath(dirname(controller.savedResource!), 'assets', sha256).toString()), bytes);
	assert.equal(writes.at(-1)!.resource.path, controller.savedResource!.path);
	assert.deepEqual(await readSaved(), beforeSave);
	assert.equal(controller.isDirty, false);
	const backup = controller.backup();
	using recovered = services.createInstance(CanvasWorkingCopy, CanvasWorkspaceId.Design);
	recovered.restoreBackup(backup);
	assert.deepEqual(recovered.readMedia(asset.versions[0]), bytes);
	assert.deepEqual(recovered.model.value, beforeSave);
	assert.equal(recovered.isDirty, true);
	await exportFromProperties(view, 'SVG');
	assert.match(fileContent, /href="data:image\/png;base64,/u);
	assert.equal(controller.isDirty, false);
	editor.selectShape(image.id);
	chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="Layer blend mode"]')!, 'Plus darker');
	const filterSource = view.domNode.querySelector('feImage')!.getAttribute('href')!;
	assert.match(decodeURIComponent(filterSource.slice(filterSource.indexOf(',') + 1)), /href="data:image\/png;base64,/u);
	controller.model.undo();
	assert.ok(await controller.exportSource());
	const source = await readSource(services.get(IFileService), resource);
	assert.deepEqual(source.document, beforeSave);
	assert.deepEqual(await collectBytes(source.media.get(sha256)!), bytes);
	const corrupt = binaryFiles.get(resource.toString())!;
	corrupt[0] ^= 1;
	await assert.rejects(readSource(services.get(IFileService), resource));
	assert.deepEqual(controller.model.value, beforeSave);
	assert.throws(() => recovered.restoreBackup(JSON.stringify({ manifest: serializeCanvasDocument(beforeSave), media: {} })), /Missing design backup media/u);
	assert.equal(recovered.model.value.documentId, beforeSave.documentId);
});

test('Canvas numbered paragraphs start at one in each text box and restart after ordinary text', async () => {
	const { renderCanvasText } = await import('../../contrib/canvas/browser/rendering/text/canvasTextRendering.js');
	const shape = {
		id: generateUuid(), kind: 'text' as const, text: 'A\nB\nC\nD', fontSize: 30, x: 0, y: 0, width: 200, height: 160, rotation: 0, fill: '#161616',
		textRuns: [{ start: 0, end: 3, style: { listType: 'number' as const } }, { start: 6, end: 7, style: { listType: 'number' as const } }],
	};
	for (const editing of [false, true]) {
		const root = renderCanvasText(browser.window.document, shape, editing);
		const counters = [...root.querySelectorAll<HTMLElement>('[data-text-paragraph]')].map(node => node.style.counterSet || '');
		assert.deepEqual(counters, ['list-item 1', 'list-item 2', '', 'list-item 1']);
	}
});

test('Canvas inline links survive rich formatting, validate on load and export as safe SVG anchors', async () => {
	const { exportCanvasSvg } = await import('../../contrib/canvas/browser/export/canvasSvgExport.js');
	const { formatCanvasText, parseCanvasTextProperties, replaceCanvasText } = await import('../../contrib/canvas/common/model/canvasText.js');
	const shape = { id: generateUuid(), kind: 'text' as const, text: 'See here', fontSize: 30, x: 0, y: 0, width: 200, height: 40, rotation: 0, fill: '#161616' };
	const linked = formatCanvasText(shape, 4, 8, { textLink: 'https://example.org/slide' });
	const edited = formatCanvasText(linked, 5, 6, { fontWeight: 700 });
	assert.deepEqual(parseCanvasTextProperties(JSON.parse(JSON.stringify(edited))).textRuns, edited.textRuns);
	assert.equal(replaceCanvasText(edited, 8, 8, '!').textRuns?.at(-1)?.end, 8);
	const svg = exportCanvasSvg(documentFromShapes([linked]));
	assert.match(svg, /<a [^>]*href="https:\/\/example.org\/slide"[^>]*><span [^>]*>here<\/span><\/a>/u);
	assert.doesNotMatch(svg, /data-canvas-text-link/u);
	for (const textLink of ['javascript:alert(1)', 'https://name:secret@example.org/', 'data:text/plain,link']) {
		const invalid = formatCanvasText(shape, 0, 3, { textLink });
		assert.throws(() => parseCanvasTextProperties({ ...invalid }), TypeError);
		assert.doesNotMatch(exportCanvasSvg(documentFromShapes([invalid])), /<a |data-canvas-text-link/u);
	}
});

test('Frame rotation keeps keyboard movement in canvas directions and unclipped exports retain overflow', async () => {
	using view = createView();
	const controller = view.editor.workingCopy;
	const child = { id: generateUuid(), kind: 'rectangle' as const, x: 20, y: 30, width: 50, height: 40, rotation: 0, fill: '#ffffff' };
	const frame = { id: generateUuid(), kind: 'frame' as const, clip: false, children: [child], x: 100, y: 200, width: 100, height: 100, rotation: 90, fill: '#ffffff' };
	controller.model.replace(documentFromShapes([frame]));
	getCanvasEditor(view.domNode)!.selectShape(child.id);
	pressCanvas(view, 'ArrowRight');
	const updated = controller.model.value.shapes[0];
	assert.equal(updated.kind, 'frame');
	if (updated.kind !== 'frame') { throw new Error('Expected frame'); }
	assert.equal(updated.children[0].x, 20);
	assert.equal(updated.children[0].y, 29);
	const { exportCanvasSvg } = await import('../../contrib/canvas/browser/export/canvasSvgExport.js');
	const overflowing = { ...frame, rotation: 0, children: [{ ...child, x: -50, y: -20 }] };
	assert.match(exportCanvasSvg(documentFromShapes([overflowing])), /viewBox="50 180 150 120"/u);
	assert.match(exportCanvasSvg(documentFromShapes([{ ...overflowing, clip: true }])), /viewBox="100 200 100 100"/u);
});

test('Saving drains later edits and exporting retains the document identity and undo history', async () => {
	fileContent = ''; revision = '0';
	const files = services.get(IFileService);
	let release: (() => void) | undefined;
	let entered: (() => void) | undefined;
	const writing = new Promise<void>(resolve => { entered = resolve; });
	const pending = new Promise<void>(resolve => { release = resolve; });
	using childServices = services.createChild();
	childServices.registerSingleton(IFileService, () => createTestFileService({
		...fileProvider, writeFile: async (resource: URI, bytes: Uint8Array, options: IFileWriteOptions): Promise<IFileWriteResult> => {
			entered!(); await pending; return files.writeFileBytes(resource, bytes, options);
		},
	}));
	using controller = childServices.createInstance(CanvasWorkingCopy, CanvasWorkspaceId.Design);
	const shape = { id: generateUuid(), kind: 'rectangle' as const, x: 0, y: 0, width: 50, height: 40, rotation: 0, fill: '#ffffff' };
	controller.model.applyEdit([shape]);
	const saving = controller.saveDocument();
	await writing;
	controller.model.applyEdit([{ ...shape, x: 20 }]);
	release!();
	assert.equal(await saving, true);
	assert.equal((await readSaved()).shapes[0].x, 20);
	assert.equal(controller.isDirty, false);
	const originalIdentity = controller.model.value.documentId;
	const target = URI.file('/copy.ash');
	assert.equal(await controller.saveDocument(target), true);
	const copied = (await readSource(files, target)).document;
	assert.equal(copied.documentId, originalIdentity);
	controller.model.undo();
	assert.equal(controller.model.value.documentId, originalIdentity);
	assert.equal(controller.model.value.shapes[0].x, 0);
	assert.equal(controller.isDirty, true);
});

test('Chinese frame and image controls use translated labels and accessible descriptions', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView();
		pressCanvas(view, 'f');
		assert.equal(view.domNode.querySelector('button[aria-label="添加画板 (F)"]') !== null, true);
		assert.equal(view.domNode.querySelector('button[aria-label="导入图片"]') !== null, true);
		assert.equal(view.propertiesDomNode.querySelector('input[aria-label="裁切画板内容"]') !== null, true);
		assert.match(getCanvasEditor(view.domNode)!.getAccessibleContent(), /画板/u);
		assert.match(chinese.bundles.ash['sessions.design.mediaHelp'], /原图保持完整/u);
	} finally { resetNlsResolver(); }
});


test('Design imports backend identity and content and replaces only the current cropped image', async () => {
	using child = services.createChild();
	const source = URI.file('/product.png');
	const original = new Uint8Array([1, 2, 3]);
	const committed = new Uint8Array([4, 5, 6]);
	let backend = { assetId: generateUuid(), versionId: generateUuid(), name: 'Library product', source, sha256: createHash('sha256').update(committed).digest('hex'), mediaType: 'image/png' as const, size: committed.length, width: 320, height: 200 };
	let onDialog: (() => void) | undefined;
	child.registerInstance(IFileDialogService, { ...services.get(IFileDialogService), showOpenDialog: async () => { onDialog?.(); return [source]; } });
	child.registerSingleton(IFileService, () => createTestFileService({
		...fileProvider, readFile: async () => ({ resource: source, bytes: original, revision: '1' })
	}));
	let imports = 0;
	child.registerInstance(IAssetService, {
		_serviceBrand: undefined,
		getCatalog: unexpected, updateEntry: unexpected, createCollection: unexpected, deleteCollection: unexpected,
		importImage: async request => { imports++; assert.deepEqual(request.bytes, original); assert.equal(request.source.toString(), source.toString()); return backend; },
		getVersion: unexpected,
		readVersion: async version => { assert.equal(version, backend); return committed; },
	});
	using fixture = new ArtifactFixture(child);
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const controller = editor.workingCopy;
	const id = await controller.imports.fromFile({ x: 500, y: 400 }, 'image');
	assert.ok(id);
	assert.equal(imports, 1);
	const asset = controller.model.value.assets[0];
	assert.equal(asset.id, backend.assetId);
	assert.equal(asset.name, backend.name);
	assert.deepEqual(asset.versions[0], { id: backend.versionId, mediaType: backend.mediaType, width: 320, height: 200, sha256: backend.sha256, path: `assets/${backend.sha256}` });
	assert.deepEqual(controller.readMedia(asset.versions[0]), committed);
	const image = controller.model.value.shapes.find(shape => shape.id === id);
	assert.ok(image?.kind === 'image');
	assert.equal(image.width, 320);
	const cropped = { ...image, crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.6 } };
	new DocumentCommands(controller.model).updateShape(cropped);
	editor.selectShape(id);
	const selected = () => controller.model.value.shapes.find(shape => shape.id === id);
	backend = { ...backend, assetId: generateUuid(), versionId: generateUuid() };
	await fixture.runCommand('sessions.canvas.image.replace', editor);
	assert.equal(imports, 2);
	assert.deepEqual(selected(), { ...cropped, assetId: backend.assetId, assetVersionId: backend.versionId });
	controller.model.undo();
	assert.deepEqual(selected(), cropped);
	await fixture.runCommand('sessions.canvas.image.resetCrop', editor);
	assert.deepEqual(selected(), image);
	controller.model.undo();
	assert.deepEqual(selected(), cropped);
	onDialog = () => fixture.showHome();
	await fixture.runCommand('sessions.canvas.image.replace', editor);
	assert.equal(imports, 2);
	await fixture.runCommand('sessions.canvas.image.resetCrop', editor);
	assert.deepEqual(selected(), cropped);
});


test('Design reuses the exact Library version without importing again or duplicating its asset entry', async () => {
	using child = services.createChild();
	const bytes = new Uint8Array([1, 2, 3]);
	const version = { assetId: generateUuid(), versionId: generateUuid(), name: 'Library image', source: URI.file('/image.png'), sha256: createHash('sha256').update(bytes).digest('hex'), mediaType: 'image/png' as const, size: bytes.length, width: 100, height: 60 };
	child.registerInstance(IAssetService, { _serviceBrand: undefined, getCatalog: unexpected, updateEntry: unexpected, createCollection: unexpected, deleteCollection: unexpected, importImage: unexpected, getVersion: unexpected, readVersion: async selected => { assert.equal(selected, version); return bytes; } });
	using controller = child.createInstance(CanvasWorkingCopy, CanvasWorkspaceId.Design);
	await controller.imports.adoptAssetVersion(version, { x: 200, y: 200 });
	await controller.imports.adoptAssetVersion(version, { x: 400, y: 400 });
	assert.equal(controller.model.value.assets.length, 1);
	assert.equal(controller.model.value.assets[0].versions.length, 1);
	assert.deepEqual(controller.model.value.shapes.map(shape => shape.kind === 'image' ? [shape.assetId, shape.assetVersionId] : undefined), [[version.assetId, version.versionId], [version.assetId, version.versionId]]);
	assert.deepEqual(controller.readMedia(controller.model.value.assets[0].versions[0]), bytes);
	controller.model.undo();
	assert.equal(controller.model.value.shapes.length, 1);
});

class ArtifactFixture extends Disposable {
	readonly clipboard = this._register(new BrowserClipboardService(undefined));
	private readonly home: InstanceType<typeof LibraryView>;
	readonly child: InstantiationService;
	private readonly workspaces = new Map<string, InstanceType<typeof CanvasWorkspaceHost>>();
	page: InstanceType<typeof LibraryView> | InstanceType<typeof CanvasWorkspaceHost>;
	private readonly commands: CommandService;
	readonly editors: InstanceType<typeof CanvasEditorService>;
	readonly copies: InstanceType<typeof CanvasWorkingCopyService>;
	constructor(parent = services) {
		super();
		setARIAContainer(browser.window.document.body);
		const child = this.child = this._register(parent.createChild());
		this.editors = this._register(child.createInstance(CanvasEditorService));
		child.registerInstance(ICanvasEditorService, this.editors);
		if (!child.has(IArtifactCatalogService)) child.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
		if (!child.has(IDocsService)) child.registerInstance(IDocsService, createTestDocsService());
		child.registerInstance(INotificationService, notifications);
		child.registerInstance(IAccessibleViewService, { _serviceBrand: undefined, getOpenAriaHint: () => 'Press Alt+F1 for help.', show: () => { throw new Error('Unexpected accessible view'); }, disableHint: unexpected, showAccessibleViewHelp: () => { throw new Error('Unexpected accessible view'); }, dispose() { }, [Symbol.dispose]() { } });
		const storage = this._register(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: generateUuid(), flushInterval: 0 }));
		child.registerInstance(IStorageService, storage);
		this.copies = this._register(registerCanvasWorkingCopies(child));
		const fixture = this;
		child.registerInstance(IEditorPart, {
			groups: [],
			onDidChangeEditors: AshEvent.None,
			get activePane() { return { page: fixture.page }; },
		} as unknown as import('../../../workbench/browser/parts/editor/editorPart.js').IEditorPart);
		child.registerInstance(IAgentWindowService, {
			_serviceBrand: undefined,
			...Disposable.None, conversationBrowserContext: constObservable(undefined), closeConversationEditor: unexpected, setConversationVisible: unexpected, runForCurrentEntry: unexpected,
			conversationEditors: [], isConversationEditor: () => false, isConversationBrowserGroup: () => false, resolveConversationBrowserTarget: () => undefined, openConversationBrowser: unexpected, activeSidebarFile: constObservable(undefined), openSidebarFile: unexpected, openSidebarConversation: unexpected, openSessionWorkspaceFile: unexpected,
			open: unexpected,
			openEntry: async (entry, initialize) => {
				if (entry.editorTool === 'artifacts') {
					const input = entry.editorInput!;
					if (input.editorId === MOTION_EDITOR_ID) {
						const host = browser.window.document.body.appendChild(browser.window.document.createElement('div'));
						this._register(toDisposable(() => host.remove()));
						const pane = this._register(this.child.createInstance(MotionEditorPane));
						pane.create(host);
						await pane.setInput(input, new AbortController().signal);
						pane.setVisible(true);
					} else {
						const reference = await this.copies.acquire(input.resource);
						assert.ok(reference);
						this.showDocument(this._register(reference).object);
					}
				}
				initialize?.();
			},
			whenCustomViewReady: unexpected,
			replaceEditorResource: unexpected, restore: unexpected,
		});
		const root = browser.window.document.body;
		const layout = this._register(new BrowserLayoutService({ root }));
		child.registerInstance(ILayoutService, Object.assign(layout, { onDidChangePartVisibility: Event.None, isPartAvailable: () => true }));
		child.registerInstance(IAccessibilityService, this._register(new AccessibilityService({ root, configurationService: configuration, contextKeyService: contextKeys })));
		child.registerInstance(IClipboardService, this.clipboard);
		child.registerInstance(IHoverService, this._register(new HoverService(configuration, child.get(IContextViewService), child.get(IContextMenuService))));
		child.registerInstance(IQuickInputService, this._register(new TestQuickInputService({ container: root, instantiationService: child, contextKeyService: contextKeys, layoutService: layout })));
		child.registerInstance(IHostService, new TestHostService());
		child.registerInstance(IAuxiliaryWindowService, this._register(child.createInstance(BrowserAuxiliaryWindowService, browser.window as unknown as Window, root)));
		child.registerInstance(IArtifactPinService, this._register(child.createInstance(ArtifactPinService)));
		child.registerInstance(IEditorPartsService, {
			_serviceBrand: undefined,
			openEditorsInNewWindow: unexpected,
		} as unknown as import('../../../workbench/browser/parts/editor/editorParts.js').IEditorPartsService);
		this.commands = this._register(new CommandService(child));
		child.registerInstance(ICustomViewService, this._register(child.createInstance(CustomViewService, undefined)));
		const homeHost = root.appendChild(root.ownerDocument.createElement('div'));
		this._register(toDisposable(() => homeHost.remove()));
		this._register(child.createInstance(CustomViewNode, homeHost, {
			id: 'artifacts.home', ctor: new SyncDescriptor(LibraryView, [{}]), layout: 'catalog', scrollHeader: true,
		}));
		this.page = this.home = LibraryView.getFocused(homeHost.querySelector<HTMLElement>('.ash-library')!)!;
		this.home.layout(1000, 720);
		this.page.setVisible(true);
	}
	createCanvasPane(): InstanceType<typeof CanvasEditor> {
		const parent = browser.window.document.body.appendChild(browser.window.document.createElement('div'));
		this._register(toDisposable(() => parent.remove()));
		const pane = this.child.createInstance(CanvasEditor);
		pane.create(parent);
		return pane;
	}
	openMode(mode: Parameters<typeof this.copies.getDocument>[0]): void {
		this.showDocument(this.copies.getDocument(mode));
	}

	showDocument(document: InstanceType<typeof CanvasWorkingCopy>): void {
		const key = document.resource.toString();
		let workspace = this.workspaces.get(key);
		if (!workspace) {
			workspace = this._register(this.child.createInstance(CanvasWorkspaceHost, new EditorPaneHeader(browser.window.document.createElement('header')), document, unexpected));
			this.workspaces.set(key, workspace);
			browser.window.document.body.append(workspace.domNode);
		}
		this.page.setVisible(false);
		if (this.page instanceof CanvasWorkspaceHost) this.page.editorToolbarElement.remove();
		this.page = workspace;
		browser.window.document.body.prepend(workspace.editorToolbarElement);
		workspace.setVisible(true);
		workspace.layout({ width: 1000, height: 720 });
	}

	showHome(): void {
		this.page.setVisible(false);
		if (this.page instanceof CanvasWorkspaceHost) this.page.editorToolbarElement.remove();
		this.page = this.home;
		this.page.setVisible(true);
	}

	runCommand(id: string, ...args: unknown[]): Promise<unknown> {
		return this.commands.executeCommand(id, ...args);
	}

	click(label: string): void {
		const roots = this.page instanceof CanvasWorkspaceHost ? [this.page.domNode, this.page.editorToolbarElement] : [this.page.domNode];
		const buttons = roots.flatMap(root => Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"]')));
		const button = buttons.find(element => (element.getAttribute('aria-label') ?? element.querySelector('.ash-button-label')?.textContent) === label && !element.closest('[hidden]'));
		assert.ok(button, label);
		button.click();
	}
}

test('Whiteboard help keeps canvas shortcuts without Design file and motion instructions', async () => {
	const { AccessibleViewRegistry } = await import('../../../platform/accessibility/browser/accessibleViewRegistry.js');
	const help = AccessibleViewRegistry.getImplementations().find(entry => entry.name === 'sessionsDesignCanvasHelp')!;
	using fixture = new ArtifactFixture();
	const content = (mode: Parameters<typeof fixture.openMode>[0]) => {
		fixture.openMode(mode);
		using provider = help.getProvider(fixture.child, fixture.editors.activeEditor.get()!.domNode)!;
		return provider.provideContent();
	};
	const design = content(CanvasWorkspaceId.Design);
	assert.match(design, /Open design accepts a package/);
	assert.match(design, /Motion opens an animation timeline/);
	const board = content(CanvasWorkspaceId.Whiteboard);
	assert.match(board, /Shift\+F10/);
	assert.match(board, /Choose a shape, then click or drag on the board/);
	assert.doesNotMatch(board, /Open design accepts a package|Motion opens an animation timeline/);
});

test('Whiteboard offers object links only on images and publishes the same destination as Slides', async () => {
	const { canvasCanLink } = await import('../../contrib/canvasEditor/browser/widget/canvasObjectContext.js');
	const { renderCanvasPages } = await import('../../contrib/canvas/browser/export/canvasHtmlRenderer.js');
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const editor = fixture.editors.activeEditor.get()!;
	const copy = editor.workingCopy;
	const { bytes, sha256, asset, image, frame } = imageFixture();
	copy.restoreBackup(JSON.stringify({ manifest: serializeCanvasDocument(documentFromShapes([image], copy.model.value, [asset])), media: { [sha256]: Buffer.from(bytes).toString('base64') } }));
	const commands = new DocumentCommands(copy.model);
	const other = commands.addShape('rectangle', { x: 300, y: 100 });
	editor.selectShape(other);
	assert.equal(editor.canRun(canvasCanLink.isEqualTo(true)), false);
	// A pasted layer can carry an interaction from another workspace.
	commands.setObjectLink(editor.selectedShapes[0], 'https://example.org/rectangle');
	editor.selectShape(image.id);
	assert.equal(editor.canRun(canvasCanLink.isEqualTo(true)), true);
	const url = 'https://example.org/photo?name=cover&v=1';
	commands.setObjectLink(editor.selectedShapes[0], url);
	const linked = editor.selectedShapes[0];
	assert.equal(canvasObjectLink(linked)?.href, url);
	const count = openedInteractionLinks.length;
	await fixture.runCommand('sessions.canvas.object.openLink', editor);
	assert.deepEqual(openedInteractionLinks.slice(count), [url]);
	const images = copy.getEmbeddedImageSources();
	const slides = documentFromShapes([{ ...frame, children: [linked] }], undefined, [asset]);
	const pages = [...renderCanvasPages(copy.model.value, images, whiteboardLayout), ...renderCanvasPages(slides, images, slidesPages)];
	assert.equal(pages.length, 2);
	for (const file of pages) {
		const page = new browser.window.DOMParser().parseFromString(file.content, 'text/html');
		assert.deepEqual(Array.from(page.querySelectorAll('svg a'), link => link.getAttribute('href')), [url]);
	}
	const stale = { isCurrent: editor.captureSelection() };
	editor.selectShape(other);
	await fixture.runCommand('sessions.canvas.object.removeLink', editor, stale);
	editor.selectShape(image.id);
	assert.equal(canvasObjectLink(editor.selectedShapes[0])?.href, url);
	await fixture.runCommand('sessions.canvas.object.removeLink', editor);
	assert.equal(editor.selectedShapes[0].interactions, undefined);
	copy.model.undo();
	assert.equal(canvasObjectLink(editor.selectedShapes[0])?.href, url);
});

test('Canvas object links preserve other triggers and never rewrite prototype actions', async () => {
	const { defaultInteractionTransition: transition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	using view = createView();
	const model = view.editor.workingCopy.model;
	const commands = new DocumentCommands(model);
	const step = { action: 'url' as const, url: 'https://example.org/a', transition };
	const hover = { id: generateUuid(), trigger: 'hover' as const, actions: [step] };
	const click = { id: generateUuid(), trigger: 'click' as const, actions: [step] };
	const shape: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 0, y: 0, width: 80, height: 30, rotation: 0, fill: '#ffffff', interactions: [hover, click] };
	model.replace(documentFromShapes([shape]));
	const url = 'https://example.org/b';
	commands.setObjectLink(shape, url);
	assert.deepEqual(model.value.shapes[0].interactions, [hover, { ...click, actions: [{ ...step, url }] }]);
	commands.setObjectLink(model.value.shapes[0], undefined);
	assert.deepEqual(model.value.shapes[0].interactions, [hover]);
	const version = model.version;
	for (const actions of [[step, step], [{ ...step, url: 'javascript:alert(1)' }], [{ action: 'navigate' as const, destination: generateUuid(), transition, resetScroll: true }], [{ ...step, transition: { ...transition, type: 'dissolve' as const } }]]) {
		const protectedShape: CanvasShape = { ...shape, interactions: [{ ...click, actions }] };
		assert.equal(canvasObjectLink(protectedShape), undefined);
		commands.setObjectLink(protectedShape, url);
	}
	assert.equal(model.version, version);
});

test('Canvas link commands at a caret follow a URL across styles and reject a stale range', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const commands = new DocumentCommands(editor.workingCopy.model);
	const id = commands.addShape('text', { x: 0, y: 0 }, 'BlueRed');
	const blue = 'https://example.org/blue';
	const red = 'https://example.org/red';
	commands.formatText(id, 0, 4, { textLink: blue });
	commands.formatText(id, 2, 4, { fontWeight: 700 });
	commands.formatText(id, 4, 7, { textLink: red });
	editor.text.edit(id);
	const target = { isCurrent: editor.captureSelection() };
	const node = editor.domNode.querySelector('[contenteditable="true"] span')!.firstChild!;
	browser.window.getSelection()!.collapse(node, 1);
	browser.window.document.dispatchEvent(new browser.window.Event('selectionchange'));
	const count = openedInteractionLinks.length;
	await fixture.runCommand('sessions.design.text.openLink', editor);
	assert.deepEqual(openedInteractionLinks.slice(count), [blue]);
	const version = editor.workingCopy.model.version;
	await fixture.runCommand('sessions.design.text.removeLink', editor, target);
	assert.equal(editor.workingCopy.model.version, version);
	await fixture.runCommand('sessions.design.text.removeLink', editor);
	const runs = commands.getTextShape(id)!.textRuns!;
	assert.deepEqual(runs.filter(run => run.style.textLink).map(run => [run.start, run.end, run.style.textLink]), [[4, 7, red]]);
	assert.equal(runs.find(run => run.start === 2)?.style.fontWeight, 700);
});

test('Design Ask Ash captures only the selected characters and rejects a changed chat draft', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const commands = new DocumentCommands(editor.workingCopy.model);
	commands.addShape('text', { x: 200, y: 0 }, 'Other object');
	const id = commands.addShape('text', { x: 10, y: 20 }, 'Blue private');
	editor.text.edit(id);
	const node = editor.domNode.querySelector('[contenteditable="true"] span')!.firstChild!;
	const range = browser.window.document.createRange();
	range.setStart(node, 0);
	range.setEnd(node, 4);
	const selection = browser.window.getSelection()!;
	selection.removeAllRanges();
	selection.addRange(range);
	// A command can run before the browser delivers the queued selectionchange event.

	const drafts: { text: string; attachment?: ChatContextAttachment; }[] = [];
	let revision = 0;
	let owner: IAgentWindowService['activeArtifactOwner'];
	let input = { resource: editor.workingCopy.resource };
	let reveal = () => { owner = { untitledSessionId: 'first' }; revision++; };
	using child = services.createChild();
	child.registerInstance(IEditorService, { get activeEditor() { return input; } } as IEditorService);
	child.registerInstance(IAgentWindowService, {
		...services.get(IAgentWindowService),
		get activeArtifactOwner() { return owner; },
		setConversationVisible: async () => reveal(),
	});
	child.registerInstance(IChatSessionNavigationService, {
		_serviceBrand: undefined,
		get revision() { return revision; },
		getActiveConversation: () => undefined,
		appendToActiveDraft: (text, _media, attachment) => drafts.push({ text, attachment }),
		getConversations: () => [], createNewConversation: unexpected, captureActiveDraft: unexpected,
		openConversation: unexpected, startVoiceConversation: unexpected,
	});
	using service = new CommandService(child);
	const ask = () => service.executeCommand('sessions.artifacts.design.ask', editor);
	await ask();
	assert.equal(drafts.length, 1);
	reveal = () => { revision++; };
	await ask();
	reveal = () => { owner = { untitledSessionId: 'second' }; };
	await ask();
	reveal = () => { input = { resource: URI.file('/other') }; };
	await ask();
	assert.equal(drafts.length, 1);
	editor.text.insertText('Green');
	const { text, attachment } = drafts[0];
	assert.equal(attachment?.kind, 'canvasSelection');
	const { content } = await attachment!.resolve();
	assert.doesNotMatch(text + content, /Other object|private|Green/);
	const data = JSON.parse(content);
	assert.equal(data.kind, 'design');
	assert.deepEqual(data.selection, [{ id, kind: 'text', label: 'Blue', range: { start: 0, end: 4 } }]);
	assert.equal(data.snapshot.length, 1);
	assert.equal(data.snapshot[0].text, 'Blue');
});

test('Canvas menu commands ignore a selection changed after the menu opened', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const design = fixture.editors.activeEditor.get()!;
	const commands = new DocumentCommands(design.workingCopy.model);
	const first = commands.addShape('rectangle', { x: 50, y: 50 });
	const second = commands.addShape('ellipse', { x: 250, y: 50 });
	design.selectShape(first);
	pressCanvas(design, 'ContextMenu');
	const actions = contextMenu!.getActions();
	const owner = contextMenu!.getActionsContext?.();
	services.get(IContextMenuService).hideContextMenu();
	design.selectShape(second);
	const version = design.workingCopy.model.version;
	for (const label of ['Add comment', 'Ask Ash', 'Cut']) {
		const action = actions.find(item => item.label === label)!;
		assert.equal(action.enabled, true, label);
		await action.run(owner);
	}
	assert.equal(design.comments.view.activeId, undefined);
	assert.equal(design.workingCopy.model.version, version);
});

test('Layout, history and toolbar actions reject stale selections and hidden canvas editors', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const toolbar = CanvasWorkspace.getFocused(editor.domNode)!.toolbar!;
	let origin: unknown;
	const listener = toolbar.actions.actionRunner.onWillRun(event => { origin = event.context; });
	toolbar.element.querySelector<HTMLButtonElement>('button[aria-label="Pen (P)"]')!.click();
	listener.dispose();
	assert.ok(origin === editor);
	assert.equal(editor.currentTool, CanvasTool.Pen);
	editor.setTool(CanvasTool.Select);
	const model = editor.workingCopy.model;
	const first = editor.commands.addShape('rectangle', { x: 50, y: 50 });
	const second = editor.commands.addShape('ellipse', { x: 250, y: 50 });
	editor.selectShape(first);
	const stale = { isCurrent: editor.captureSelection() };
	editor.selectShape(second);
	const before = model.version;
	await fixture.runCommand('sessions.design.duplicate', editor, stale);
	await fixture.runCommand('sessions.design.undo', editor, stale);
	assert.equal(model.version, before);
	await fixture.runCommand('sessions.design.duplicate', editor, { isCurrent: editor.captureSelection() });
	assert.equal(model.value.shapes.length, 3);
	await fixture.runCommand('sessions.design.undo', editor);
	assert.deepEqual(model.value.shapes.map(shape => shape.id), [first, second]);

	await fixture.runCommand('sessions.design.tool.hand', editor);
	assert.equal(editor.currentTool, CanvasTool.Hand);
	fixture.showHome();
	const mode = editor.currentMode, tool = editor.currentTool;
	await fixture.runCommand('sessions.design.tool.rectangle', editor);
	await fixture.runCommand('sessions.design.mode.draw', { canvasEditor: editor });
	assert.equal(editor.currentTool, tool);
	assert.equal(editor.currentMode, mode);
});

test('Canvas clipboard keeps objects in one document and ignores delayed edits after a selection change', async () => {
	using fixture = new ArtifactFixture();
	let text = '';
	fixture.clipboard.readText = async () => text;
	fixture.clipboard.writeText = async value => { text = value; };
	fixture.openMode(CanvasWorkspaceId.Design);
	const design = fixture.editors.activeEditor.get()!;
	const document = design.workingCopy;
	const commands = new DocumentCommands(document.model);
	const id = commands.addShape('rectangle', { x: 50, y: 50 });
	design.selectShape(id);
	await clickCanvasMenu(design, 'Copy');
	await clickCanvasBackgroundMenu(design, 'Paste');
	const [original, pasted] = document.model.value.shapes;
	assert.equal(pasted.kind, 'rectangle');
	assert.notEqual(pasted.id, original.id);
	assert.equal(pasted.x, original.x + 20);
	const pending = new DeferredPromise<void>();
	fixture.clipboard.writeText = () => pending.p;
	const cut = fixture.runCommand('sessions.canvas.object.cut', design);
	design.selectShape(id);
	pending.complete();
	await cut;
	assert.equal(document.model.value.shapes.length, 2);
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const board = fixture.editors.activeEditor.get()!;
	await fixture.runCommand('sessions.design.delete', design);
	assert.equal(document.model.value.shapes.length, 2);
	await fixture.runCommand('sessions.canvas.object.paste', board);
	const [copy] = board.selectedShapes;
	assert.equal(copy.kind, 'text');
	assert.equal(copy.text, text);
	fixture.showDocument(document);
	document.model.replace(documentFromShapes([]));
	pressCanvas(design, 'ContextMenu');
	assert.equal(contextMenu!.getActions().find(action => action.label === 'Paste')?.enabled, false);
	services.get(IContextMenuService).hideContextMenu();
});

test('Canvas text actions stay with the selected Design document and reject stale targets', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const model = editor.workingCopy.model;
	const commands = new DocumentCommands(model);
	const id = commands.addShape('text', { x: 50, y: 50 }, 'Hello');
	const shape = commands.getTextShape(id)!;
	const styleId = commands.resources.createStyle({ ...shape, fontSize: 32 }, 'text', 'Hero');
	commands.resources.applyStyle(new Set([id]), 'text', styleId);
	editor.selectShape(id);
	const bar = editor.getContribution(CanvasTextToolbar)!;
	assert.equal(editor.domNode.querySelectorAll('.ash-canvas-text-toolbar').length, 1);
	assert.ok(editor.domNode.querySelector('.ash-canvas-text-toolbar [aria-label="Hero 32"]'));
	assert.equal(bar.shape?.id, id);
	await fixture.runCommand('sessions.design.text.bold', bar);
	assert.equal(commands.getTextShape(id)?.textRuns?.[0].style.fontWeight, 700);
	await fixture.runCommand('slides.text.bold', bar);
	assert.equal(commands.getTextShape(id)?.textRuns?.[0].style.fontWeight, 700);
	editor.selectShapes([id, commands.addShape('rectangle', { x: 20, y: 30 }, '')]);
	assert.equal(editor.domNode.querySelector('.ash-canvas-text-toolbar'), null);
	await fixture.runCommand('sessions.design.text.bold', bar);
	assert.equal(commands.getTextShape(id)?.textRuns?.[0].style.fontWeight, 700);
	editor.selectShape(id);
	commands.updateShape({ ...commands.getTextShape(id)!, locked: true });
	assert.equal(bar.shape, undefined);
	assert.equal(editor.domNode.querySelector('.ash-canvas-text-toolbar'), null);
	model.undo();
	editor.selectShape(id);
	fixture.showHome();
	await fixture.runCommand('sessions.design.text.bold', bar);
	assert.equal(commands.getTextShape(id)?.textRuns?.[0].style.fontWeight, 700);
});

test('Text formatting follows ancestor visibility and locks without changing the selected text ID', () => {
	using view = createView();
	const { editor } = view;
	const { model } = editor.workingCopy;
	const id = editor.commands.addShape('text', { x: 20, y: 20 }, 'Nested label');
	const text = editor.commands.getTextShape(id)!;
	const frame: CanvasShape = { kind: 'frame', id: generateUuid(), x: 0, y: 0, width: 400, height: 300, rotation: 0, fill: '#ffffff', clip: true, children: [text] };
	model.replace(documentFromShapes([frame], model.value));
	editor.selectShape(id);
	const activeText = () => editor.getContribution(CanvasTextToolbar)?.shape?.id;
	assert.equal(activeText(), id);
	for (const fields of [{ locked: true }, { visible: false }]) {
		model.applyEdit([{ ...frame, ...fields }]);
		assert.equal(editor.selection.singleShape?.id, id);
		assert.equal(activeText(), undefined);
		model.undo();
		assert.equal(activeText(), id);
	}
	editor.selectShapes([frame.id, id]);
	assert.equal(activeText(), undefined);
});

test('Whiteboard text formatting returns from a note label to the selected note', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const editor = fixture.editors.activeEditor.get()!;
	fixture.click('Add note');
	const note = editor.workingCopy.model.value.shapes[0];
	assert.ok(note.kind === 'group');
	assert.equal(editor.domNode.querySelector('.ash-canvas-text-toolbar'), null);
	pressCanvas(editor, 'Enter');
	const bar = editor.getContribution(CanvasTextToolbar)!;
	assert.equal(bar.shape?.id, note.children[1].id);
	assert.ok(editor.domNode.querySelector('.ash-canvas-text-toolbar'));
	await fixture.runCommand('sessions.artifacts.whiteboard.finishText', bar);
	assert.deepEqual([...editor.selection.ids], [note.id]);
	assert.equal(editor.domNode.querySelector('.ash-canvas-text-toolbar'), null);
});

test('Only individual canvases and standalone Motion resources resolve to their editor panes', () => {
	const home = { resource: URI.parse('ash-artifacts:/page') };
	const canvas = { resource: DESIGN_EDITOR_RESOURCE, editorId: CanvasEditor.ID };
	const motion = { resource: managedArtifactResource('motion', generateUuid()), editorId: MOTION_EDITOR_ID };
	const wrongMotion = { resource: motion.resource, editorId: CanvasEditor.ID };
	assert.equal(EditorPanes.getEditorPane(home), undefined);
	assert.equal(EditorPanes.getEditorPane(canvas)?.id, CanvasEditor.ID);
	assert.equal(EditorPanes.getEditorPane(motion)?.id, MOTION_EDITOR_ID);
	assert.equal(EditorPanes.getEditorPane(wrongMotion), undefined);
});

test('switching Artifacts content leaves focus with the invoking control until the window requests it', () => {
	using fixture = new ArtifactFixture();
	const document = fixture.page.domNode.ownerDocument;
	const trigger = document.createElement('button');
	document.body.append(trigger);
	try {
		trigger.focus();
		fixture.openMode(CanvasWorkspaceId.Design);
		assert.equal(document.activeElement, trigger);
		fixture.showHome();
		assert.equal(document.activeElement, trigger);
		fixture.page.focus();
		assert.equal(document.activeElement, fixture.page.domNode);
	} finally {
		trigger.remove();
	}
});

test('Whiteboard shapes round trip as editable labels and export arrows without editing overlays', async () => {
	const { createWhiteboardShape, shapeNames, whiteboardLabel } = await import('../../contrib/whiteboard/browser/whiteboardShapes.js');
	const { connectShapes } = await import('../../contrib/whiteboard/browser/whiteboardConnections.js');
	const { exportCanvasSvg } = await import('../../contrib/canvas/browser/export/canvasSvgExport.js');
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const model = fixture.editors.activeEditor.get()!.workingCopy.model;
	const kinds = Object.keys(shapeNames) as (keyof typeof shapeNames)[];
	const shapes = kinds.map((kind, index) => createWhiteboardShape(kind, { x: index * 240, y: 0, width: 1, height: 1 }));
	model.applyEdit(shapes);
	const source = shapes[kinds.indexOf('rectangle')], target = shapes[kinds.indexOf('parallelogram')];
	connectShapes(model, source, target);
	const arrow = model.value.shapes.at(-1)!;
	assert.ok(arrow.kind === 'path');
	assert.ok(Math.abs(arrow.x + arrow.width - (target.x + target.width * .08)) < .01);
	const doc = parseCanvasDocument(serializeCanvasDocument(model.value));
	assert.deepEqual(doc.shapes, model.value.shapes);
	assert.equal(doc.shapes.filter(whiteboardLabel).length, kinds.length - 3);
	const svg = exportCanvasSvg(doc);
	assert.match(svg, /data-design-stroke/);
	assert.doesNotMatch(svg, /ash-whiteboard|NaN|Infinity/);
});

test('Whiteboard stores video and poster separately, rejects invalid sources and exports the poster alone', async () => {
	const { createCanvasAssetVersion } = await import('../../contrib/canvas/browser/rendering/canvasMedia.js');
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const editor = fixture.editors.activeEditor.get()!;
	const copy = editor.workingCopy;
	const poster = Buffer.from('poster');
	const movie = Buffer.alloc(1024 * 1024, 42);
	const version = await createCanvasAssetVersion({ id: generateUuid(), mediaType: 'image/png', width: 160, height: 90 }, poster, { mediaType: 'video/webm', bytes: movie });
	const { video } = version;
	assert.ok(video);
	assert.equal(version.sha256, createHash('sha256').update(poster).digest('hex'));
	assert.equal(video.sha256, createHash('sha256').update(movie).digest('hex'));
	const asset = { id: generateUuid(), name: 'Demo.webm', versions: [version] };
	const image: CanvasShape = {
		id: generateUuid(), kind: 'image', assetId: asset.id, assetVersionId: version.id, x: -80, y: -45, width: 160, height: 90,
		rotation: 0, fill: '#ffffff', crop: { x: 0, y: 0, width: 1, height: 1 },
	};
	const document = documentFromShapes([image], copy.model.value, [asset]);
	const manifest = serializeCanvasDocument(document);
	assert.throws(() => parseCanvasDocument(manifest.replace(video.path, '../clip.webm')), /Invalid design asset version/);
	assert.throws(() => parseCanvasDocument(manifest.replace('video/webm', 'text/html')), /Invalid design asset version/);
	const files = { [version.sha256]: poster.toString('base64'), [video.sha256]: movie.toString('base64') };
	copy.restoreBackup(JSON.stringify({ manifest, media: files }));
	editor.selectShape(image.id);
	assert.ok(editor.domNode.querySelector('.ash-canvas-object-toolbar'));
	assert.equal(editor.domNode.querySelector('.ash-canvas-object-toolbar [aria-label="Replace image"]'), null);
	await fixture.runCommand('sessions.canvas.image.replace', editor);
	assert.equal(editor.domNode.querySelector('.ash-canvas-play')?.getAttribute('aria-label'), 'Play Demo.webm');
	assert.equal(copy.getEmbeddedImageSources().get(version.id)?.url, `data:image/png;base64,${poster.toString('base64')}`);
	assert.deepEqual(JSON.parse(copy.backup()).media, files);
	assert.throws(() => copy.restoreBackup(JSON.stringify({ manifest, media: { [version.sha256]: files[version.sha256] } })), /Missing design backup media/);
	assert.equal(Buffer.compare(copy.readMedia(video), movie), 0);
	fileContent = ''; revision = '0'; binaryFiles.clear();
	assert.equal(await copy.saveDocument(resource), true);
	const source = await readSource(services.get(IFileService), resource, copy.kind);
	assert.equal(Buffer.compare(await collectBytes(source.media.get(video.sha256)!), movie), 0);
	assert.equal(Buffer.compare(await collectBytes(source.media.get(version.sha256)!), poster), 0);
	assert.deepEqual(source.document, document);
	using receiver = new AutoSaveFixture();
	using copies = registerCanvasWorkingCopies(receiver.child);
	const imported = await copies.importArtifactDocument(copy.kind, source);
	const saved = dirname(imported.savedResource!);
	assert.deepEqual(Buffer.from((await receiver.files.readFileBytes(URI.joinPath(saved, video.path))).bytes), movie);
	assert.deepEqual(Buffer.from((await receiver.files.readFileBytes(URI.joinPath(saved, version.path))).bytes), poster);
	assert.throws(() => imported.readMedia(video), /missing/u);
	receiver.beforeRead = async uri => { assert.ok(!uri.path.endsWith(video.path), 'Export should not buffer a cold video'); };
	assert.equal(await imported.exportSource(), true);
	assert.throws(() => imported.readMedia(video), /missing/u);
	receiver.beforeRead = undefined;
	const exported = await readSource(receiver.files, receiver.copyResource, copy.kind);
	assert.equal(Buffer.compare(await collectBytes(exported.media.get(video.sha256)!), movie), 0);
	// Repacking changes the ZIP checksum too. The independent media digest must still reject it.
	const { encodeCanvasSource } = await import('../../contrib/canvas/browser/storage/canvasSource.js');
	const parts = new Map(await encodeCanvasSource(imported));
	parts.set(video.path, Uint8Array.of(1));
	const damaged = await openArtifactArchive(await collectBytes(createArtifactArchive(copy.kind, parts)), new AbortController().signal);
	const invalid = await decodeCanvasSource(copy.kind, damaged.entries);
	await assert.rejects(copies.importArtifactDocument(copy.kind, invalid), /Could not save imported artifact/u);
	assert.equal((await receiver.files.readDirectory(dirname(saved))).length, 1);
	assert.equal(Buffer.compare(await copy.loadVideo(video), movie), 0);
	assert.equal(editor.domNode.querySelectorAll('.ash-canvas-play').length, 1);
});

test('Whiteboard preview keeps the selection, tools and presentation local to the originating pane', async () => {
	using first = new ArtifactFixture();
	using second = new ArtifactFixture();
	const copy = first.copies.getDocument(CanvasWorkspaceId.Whiteboard);
	const { home, detail, dialog } = interactionScreens();
	const note: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: -250, y: 20, width: 200, height: 150, fill: '#ffcc33', rotation: 0 };
	copy.model.replace(documentFromShapes([
		{ ...dialog, visible: false }, home, note, { ...dialog, id: generateUuid(), opacity: 0 }, { ...detail, x: 480 },
	]));
	first.showDocument(copy);
	second.showDocument(copy);
	const left = first.editors.activeEditor.get()!;
	const right = second.editors.activeEditor.get()!;
	left.selectShape(note.id);
	right.selectShape(detail.id);
	const original = copy.model.serialized;
	const chooseFrames = () => {
		first.click('Choose preview mode');
		const action = contextMenu!.getActions().find(item => item.label === 'Present frames')!;
		services.get(IContextMenuService).hideContextMenu();
		return action;
	};
	const present = chooseFrames();
	first.showHome();
	await present.run();
	assert.equal(right.domNode.inert, false);
	first.showDocument(copy);
	assert.equal(left.domNode.inert, false);
	first.click('Preview');
	const free = left.domNode.parentElement!.querySelector<HTMLElement>('.ash-whiteboard-free-preview')!;
	assert.equal(free.querySelectorAll('.ash-whiteboard-preview-scene > [data-shape-id]').length, 3);
	assert.ok(left.domNode.inert && left.properties.domNode.inert);
	assert.equal(left.canRun(undefined), false);
	assert.equal(right.canRun(undefined), true);
	first.showHome();
	assert.ok(free.hidden);
	first.showDocument(copy);
	assert.ok(!free.hidden && left.domNode.inert && left.properties.domNode.inert);
	free.dispatchEvent(keyDown('Escape', { bubbles: true }));
	assert.ok(!left.domNode.inert && !left.properties.domNode.inert);
	assert.equal(free.querySelector('.ash-whiteboard-preview-scene')!.childElementCount, 0);
	await chooseFrames().run();
	const preview = left.domNode.parentElement!.querySelector<HTMLElement>('.ash-artifacts-frame-preview')!;
	const frame = () => preview.querySelector<SVGElement>('.ash-artifacts-preview-scene > svg')!.dataset.shapeId;
	assert.equal(frame(), home.id);
	preview.dispatchEvent(keyDown('ArrowRight', { bubbles: true }));
	assert.equal(frame(), detail.id);
	preview.dispatchEvent(keyDown('Escape', { bubbles: true }));
	assert.deepEqual([...left.selection.ids], [note.id]);
	assert.deepEqual([...right.selection.ids], [detail.id]);
	assert.equal(copy.model.serialized, original);
	await chooseFrames().run();
	right.focus();
	copy.model.applyEdit([note]);
	assert.ok(preview.hidden && !left.domNode.inert);
	assert.equal(document.activeElement, right.domNode);
	first.click('Preview');
	right.focus();
	copy.model.applyEdit([]);
	assert.ok(free.hidden && !left.domNode.inert);
	assert.equal(document.activeElement, right.domNode);
});

test('Whiteboard table cells, section children and reverse elbow drags keep independent geometry', async () => {
	const { createWhiteboardShape } = await import('../../contrib/whiteboard/browser/whiteboardShapes.js');
	const { connectorRoute } = await import('../../contrib/canvas/common/model/canvasConnectors.js');
	const { hitTestCanvasShapes } = await import('../../contrib/canvas/common/engine/wasmCanvasScene.js');
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const model = fixture.editors.activeEditor.get()!.workingCopy.model;
	const section = createWhiteboardShape('section', { x: -30, y: -50, width: 400, height: 240 });
	const table = createWhiteboardShape('table', { x: 0, y: 0, width: 300, height: 150 });
	assert.ok(table.kind === 'group');
	assert.equal(table.children.filter(child => child.kind === 'text').length, 9);
	const commands = new DocumentCommands(model);
	commands.insertShape(section);
	commands.insertShape(table);
	assert.equal(model.value.shapes.length, 1);
	for (let i = 0; i < 9; i++) {
		const point = { x: 50 + 100 * (i % 3), y: 25 + 50 * Math.floor(i / 3) };
		assert.equal(hitTestCanvasShapes(model.value.shapes, point, true)?.id, table.children[i + 1].id);
	}
	const arrow = createWhiteboardShape('elbow', { x: 30, y: 10, width: 200, height: 100 }, { start: { x: 230, y: 10 }, end: { x: 30, y: 110 } });
	assert.ok(arrow.kind === 'path');
	assert.deepEqual(arrow.nodes.map(n => [n.x, n.y]), [[1, 0], [.5, 0], [.5, 1], [0, 1]]);
	assert.equal(arrow.nodes.at(-1)?.endpoint, 'triangle-arrow');
	const person = createWhiteboardShape('person', { x: 0, y: 0, width: 100, height: 150 });
	const cylinder = createWhiteboardShape('cylinder', { x: 300, y: 0, width: 180, height: 150 });
	const route = connectorRoute(person, cylinder);
	assert.ok(route[0].x > 80 && route[0].x < 100);
	assert.ok(Math.abs(route.at(-1)!.x - 300) < .01);
});

test('Whiteboard draws labeled shapes, previews adjacent nodes and connects existing ones in selection order', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const editor = fixture.editors.activeEditor.get()!;
	const model = editor.workingCopy.model;
	const viewport = editor.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	let captured: number | undefined;
	viewport.setPointerCapture = id => { captured = id; };
	viewport.hasPointerCapture = id => captured === id;
	viewport.releasePointerCapture = () => { captured = undefined; };
	const pointer = (target: Element, type: string, clientX: number, clientY: number) => target.dispatchEvent(new browser.window.PointerEvent(type, { pointerId: 1, button: 0, isPrimary: true, clientX, clientY, bubbles: true, cancelable: true }));
	fixture.click('Shape tools');
	const picker = browser.window.document.querySelector('.ash-whiteboard-shapes')!;
	assert.equal(picker.querySelectorAll('button').length, 15);
	picker.querySelector<HTMLButtonElement>('[aria-label="Decision"]')!.click();
	assert.equal(editor.currentTool, CanvasTool.Shape);
	assert.equal(editor.preferredShape?.id, 'diamond');
	pointer(viewport, 'pointerdown', 100, 100);
	pointer(viewport, 'pointermove', 280, 200);
	pointer(viewport, 'pointerup', 280, 200);
	const decision = model.value.shapes[0];
	assert.ok(decision.kind === 'group' && decision.children[0].kind === 'path');
	assert.deepEqual(decision.children[0].nodes.map(node => [node.x, node.y]), [[.5, 0], [1, .5], [.5, 1], [0, .5]]);
	assert.deepEqual([...editor.selection.ids], [decision.id]);
	const port = () => viewport.querySelector('[data-direction="ArrowRight"]')!;
	pointer(port(), 'pointerover', 294, 150);
	assert.ok(viewport.querySelector('.ash-whiteboard-ghost'));
	assert.equal(model.value.shapes.length, 1);
	pointer(port(), 'pointerdown', 294, 150);
	pointer(viewport, 'pointerup', 294, 150);
	assert.deepEqual(model.value.shapes.map(shape => shape.kind), ['group', 'group', 'path']);
	const [, next, arrow] = model.value.shapes;
	assert.ok(arrow.kind === 'path');
	assert.deepEqual(arrow.connector, { from: decision.id, to: next.id });
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes, model.value.shapes);
	model.undo();
	assert.deepEqual([...model.value.shapes], [decision]);
	model.redo();
	editor.selectShapes([next.id, decision.id]);
	fixture.click('Connect selection');
	const reverse = model.value.shapes.at(-1)!;
	assert.ok(reverse.kind === 'path');
	assert.deepEqual(reverse.connector, { from: next.id, to: decision.id });
	pressCanvas(editor, 'Enter');
	const text = viewport.querySelector('[contenteditable]')!;
	assert.ok(text);
	text.dispatchEvent(keyDown('Escape', { bubbles: true, cancelable: true }));
	assert.deepEqual([...editor.selection.ids], [decision.id]);
	pressCanvas(editor, 'ArrowDown', { altKey: true });
	assert.equal(model.value.shapes.length, 6);
});

test('Whiteboard cancels port gestures, connects by drag and reroutes the arrow before commit', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const editor = fixture.editors.activeEditor.get()!;
	const model = editor.workingCopy.model;
	const viewport = editor.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	viewport.setPointerCapture = () => { };
	viewport.hasPointerCapture = () => false;
	const commands = new DocumentCommands(model);
	const from = commands.addShape('rectangle', { x: 100, y: 100 });
	const to = commands.addShape('rectangle', { x: 400, y: 100 });
	editor.selectShape(from);
	const pointer = (type: string, clientX: number, clientY: number, target: Element = viewport) => target.dispatchEvent(new browser.window.PointerEvent(type, { pointerId: 1, button: 0, isPrimary: true, clientX, clientY, bubbles: true, cancelable: true }));
	const start = () => pointer('pointerdown', 174, 100, viewport.querySelector('[data-direction="ArrowRight"]')!);
	start();
	pointer('pointermove', 400, 100);
	assert.ok(viewport.querySelector('.ash-whiteboard-target'));
	pressCanvas(editor, 'Escape');
	pointer('pointerup', 400, 100);
	assert.equal(model.value.shapes.length, 2);
	start();
	pointer('pointerup', 400, 100);
	const arrow = model.value.shapes[2];
	assert.ok(arrow.kind === 'path');
	assert.deepEqual(arrow.connector, { from, to });
	const wire = () => viewport.querySelector(`[data-shape-id="${arrow.id}"]`)!.outerHTML;
	const before = wire();
	pointer('pointerdown', 400, 100);
	pointer('pointermove', 400, 180);
	assert.notEqual(wire(), before);
	assert.equal(model.value.shapes[2], arrow);
	pointer('pointerup', 400, 180);
	assert.equal(model.value.shapes[2].height, 80);
	model.undo();
	assert.deepEqual(model.value.shapes[2], arrow);
});

test('Artifacts offers Chat creation choices and retains each canvas document, selection and camera', () => {
	using fixture = new ArtifactFixture();
	assert.equal(fixture.page.domNode.querySelectorAll('.ash-new-artifact-button').length, 7);
	assert.equal(fixture.page instanceof LibraryView, true);
	fixture.openMode(CanvasWorkspaceId.Design);
	const design = fixture.editors.activeEditor.get()!;
	pressCanvas(design, 'r');
	pressCanvas(design, '+');
	const selected = [...design.selection.ids];
	const transform = projectedTransform(design);
	fixture.showHome();
	assert.equal(fixture.editors.activeEditor.get(), undefined);
	fixture.page.focus();
	assert.equal(fixture.page.domNode.ownerDocument.activeElement, fixture.page.domNode);
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	const whiteboardToolbar = fixture.editors.activeEditor.get()!.domNode.querySelector('.ash-floating-toolbar')!;
	assert.ok(whiteboardToolbar.querySelector('[data-action-id="sessions.artifacts.whiteboard.note"]'));
	assert.equal(whiteboardToolbar.querySelector('[data-action-id^="sessions.artifacts.slides."]'), null);
	fixture.click('Add note');
	const whiteboard = fixture.copies.getDocument(CanvasWorkspaceId.Whiteboard);
	assert.equal(whiteboard.model.value.shapes[0].kind, 'group');
	whiteboard.model.undo();
	assert.equal(whiteboard.model.value.shapes.length, 0);
	fixture.showHome();
	fixture.page.focus();
	assert.equal(fixture.page.domNode.ownerDocument.activeElement, fixture.page.domNode);
	assert.equal(design.workingCopy.model.value.shapes.length, 1);
	fixture.openMode(CanvasWorkspaceId.Slides);
	const slides = fixture.editors.activeEditor.get()!;
	assert.equal(slides.workingCopy.model.value.mode, CanvasWorkspaceId.Slides);
	assert.ok(fixture.page instanceof CanvasWorkspaceHost);
	const top = fixture.page.editorToolbarElement;
	const bottom = slides.domNode.querySelector('.ash-floating-toolbar')!;
	assert.equal(top.querySelectorAll('.ash-floating-toolbar').length, 0);
	assert.equal(top.querySelector('[data-action-id="sessions.artifacts.slides.add"]'), null);
	assert.equal(slides.domNode.querySelectorAll('.ash-floating-toolbar').length, 1);
	assert.equal(bottom.querySelector('[data-action-id="sessions.artifacts.slides.add"]'), null);
	assert.equal(bottom.querySelector('[data-action-id="sessions.artifacts.slides.table"]'), null);
	assert.ok(bottom.querySelector('[data-action-id="sessions.artifacts.toggleAsk"]'));
	assert.ok(top.querySelector('[data-action-id="sessions.artifacts.slides.present"]'));
	assert.equal(top.querySelector('[data-action-id="sessions.artifacts.whiteboard.note"]'), null);
	assert.equal(slides.workingCopy.model.value.shapes.length, 0);
	fixture.openMode(CanvasWorkspaceId.Design);
	assert.equal(fixture.editors.activeEditor.get(), design);
	assert.deepEqual([...design.selection.ids], selected);
	assert.deepEqual(projectedTransform(design), transform);
	fixture.page.setVisible(false);
	assert.equal(fixture.editors.activeEditor.get(), undefined);
	fixture.page.setVisible(true);
	assert.equal(fixture.editors.activeEditor.get(), design);
});

test('Design exports visible frames as navigable pages without embedding editable project data', async () => {
	using fixture = new ArtifactFixture();
	assert.equal(CommandsRegistry.hasCommand('sessions.artifacts.open.sites'), false);
	fixture.openMode(CanvasWorkspaceId.Design);
	const copy = fixture.copies.getDocument(CanvasWorkspaceId.Design);
	fixture.click('More Actions');
	assert.ok(!contextMenu!.getActions().some(action => action.label === 'Export'));
	services.get(IContextMenuService).hideContextMenu();
	const { artifactExportActions } = await import('../../contrib/artifact/browser/artifactExport.js');
	const { canvasExportSource, canvasCardOutput } = await import('../../contrib/canvasEditor/browser/controller/canvasFileActions.js');
	const snapshot = canvasCardOutput(fixture.child, copy).snapshot!;
	assert.equal(snapshot.canRender?.(), false);
	const website = artifactExportActions(canvasExportSource(copy)).find(action => action.id === 'sessions.artifacts.design.exportWebsite')!;
	assert.equal(website.enabled, false);
	const commands = new DocumentCommands(copy.model);
	commands.addFrame({ x: 0, y: 0 });
	commands.addFrame({ x: 1000, y: 0 });
	commands.addFrame({ x: 2000, y: 0 });
	const label = 'Details & <script>hidden</script>';
	copy.model.applyEdit(copy.model.value.shapes.map((shape, index) => index === 2 ? { ...shape, visible: false } : { ...shape, name: label }));
	assert.equal(website.enabled, true);
	assert.equal(snapshot.canRender?.(), true);
	await copy.flushAutoSave();
	await website.run();
	const html = new browser.window.DOMParser().parseFromString(fileContent, 'text/html');
	assert.deepEqual(Array.from(html.querySelectorAll('nav a'), a => a.getAttribute('href')), ['#page-1', '#page-2']);
	assert.equal(html.querySelector('nav a')?.textContent, label);
	assert.equal(html.querySelectorAll('main section > svg').length, 2);
	assert.equal(html.querySelectorAll('script').length, 0);
	assert.ok(!fileContent.includes(copy.model.value.documentId));
});

test('Design publishes only visible content with unique routes and safe click destinations', async () => {
	const { renderCanvasPages } = await import('../../contrib/canvas/browser/export/canvasHtmlRenderer.js');
	const { defaultInteractionTransition: transition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	const { text } = await import('./fixtures/artifactExampleShapes.js');
	const { home, detail, dialog } = interactionScreens();
	const label = (value: string) => text(12, 12, 120, value, 16, '#000000');
	const link = (url: string): CanvasShape => ({
		...label('Read more'), interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'url', url, transition }] }],
	});
	const snapshot = documentFromShapes([
		{
			...home, children: [
				{ ...label('Continue'), interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'navigate', destination: detail.id, transition }] }] },
				{ ...label('Private notes'), visible: false },
				{ ...dialog, id: generateUuid(), children: [{ ...label('Invisible notes'), opacity: 0 }] },
				link('https://example.org/guide'), link('javascript:alert(1)'), link('https://username:password@example.org/'),
			]
		},
		{ ...detail, name: 'More info' },
		{ ...dialog, name: 'More info' },
		{ ...home, id: generateUuid(), name: 'Hidden draft', visible: false },
		label('Outside frames'),
	]);
	const files = renderCanvasPages(snapshot, new Map(), websitePages);
	assert.deepEqual(files.map(file => file.path), ['index.html', 'more-info/index.html', 'more-info-2/index.html']);
	const html = files.map(file => new browser.window.DOMParser().parseFromString(file.content, 'text/html'));
	assert.deepEqual(Array.from(html[0].querySelectorAll('svg a'), a => a.getAttribute('href')), ['./more-info/', 'https://example.org/guide']);
	assert.deepEqual(Array.from(html[1].querySelectorAll('nav a'), a => a.getAttribute('href')), ['../', '../more-info/', '../more-info-2/']);
	assert.equal(html[1].querySelector('nav a[aria-current]')?.textContent, 'More info');
	assert.ok(!files.some(file => file.content.includes(snapshot.documentId) || /Private notes|Invisible notes|Hidden draft|Outside frames|javascript:|password|data-shape-id|<script/u.test(file.content)));
});

test('Slides paginate visible frames without notes, and Whiteboard keeps loose objects on a single page', async () => {
	const { renderCanvasPages } = await import('../../contrib/canvas/browser/export/canvasHtmlRenderer.js');
	const { text, frame } = await import('./fixtures/artifactExampleShapes.js');
	const label = (value: string, x = 0) => text(x, 12, 120, value, 16, '#000000');
	const first = frame(0, 200, 180, '#ffffff', 'First', [label('Intro'), { ...label('Hidden child'), visible: false }]);
	assert.ok(first.kind === 'frame');
	const snapshot = documentFromShapes([
		{ ...first, speakerNotes: 'Speaker only' },
		{ ...frame(220, 200, 180, '#ffffff', 'Hidden', [label('Hidden slide')]), visible: false },
		label('Loose note', -240),
		frame(440, 200, 180, '#ffffff', 'Last', [label('Closing')]),
		{ ...label('Invisible note'), opacity: 0 },
	]);
	const { exportCanvasSvg } = await import('../../contrib/canvas/browser/export/canvasSvgExport.js');
	assert.doesNotMatch(exportCanvasSvg(snapshot), /Speaker only/u);
	const slides = renderCanvasPages(snapshot, new Map(), slidesPages);
	assert.deepEqual(slides.map(file => file.path), ['index.html', 'slide-2/index.html']);
	const pages = slides.map(file => new browser.window.DOMParser().parseFromString(file.content, 'text/html'));
	assert.equal(pages[0].querySelector('a[rel="next"]')?.getAttribute('href'), './slide-2/');
	assert.equal(pages[1].querySelector('a[rel="prev"]')?.getAttribute('href'), '../');
	assert.deepEqual(pages.map(page => page.querySelector('main')?.textContent?.trim()), ['Intro', 'Closing']);
	const board = renderCanvasPages(snapshot, new Map(), whiteboardLayout);
	assert.deepEqual(board.map(file => file.path), ['index.html']);
	const page = new browser.window.DOMParser().parseFromString(board[0].content, 'text/html');
	assert.equal(page.querySelector('nav'), null);
	assert.match(page.querySelector('main')!.textContent!, /Intro.*Loose note.*Closing/su);
	assert.match(page.querySelector('main svg')!.getAttribute('viewBox')!, /^-/u);
	for (const file of [...slides, ...board]) {
		assert.ok(!file.content.includes(snapshot.documentId));
		assert.doesNotMatch(file.content, /Speaker only|Invisible note|Hidden child|Hidden slide|data-shape-id|<script/u);
	}
});

test('A legacy website resource resolves in Design without replacing its separate working copy', async () => {
	using child = services.createChild();
	using copies = registerCanvasWorkingCopies(child);
	const oldUri = URI.parse('ash-artifacts:/sites');
	using legacy = await copies.acquire(oldUri);
	const old = legacy?.object;
	assert.ok(old instanceof CanvasWorkingCopy);
	assert.equal(old.mode, CanvasWorkspaceId.Design);
	assert.equal(old.resource.toString(), oldUri.toString());
	using reference = await copies.acquire(oldUri);
	assert.equal(reference?.object, old);
	const design = copies.getDocument(CanvasWorkspaceId.Design);
	assert.notEqual(old, design);
	const { restoreArtifactMode } = await import('../../contrib/canvasEditor/browser/canvasEditorCommands.js');
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: generateUuid(), flushInterval: 0 });
	child.registerInstance(IStorageService, storage);
	let restored: string | undefined;
	child.registerInstance(IAgentWindowService, {
		...services.get(IAgentWindowService),
		openEntry: async entry => { restored = entry.editorInput?.resource.toString(); },
	});
	for (const resource of [oldUri, design.resource]) {
		storage.store(activeModeKey, resource.path.slice(1), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		await child.invokeFunction(restoreArtifactMode);
		assert.equal(restored, resource.toString());
	}
});

test('Design creates a first frame in the existing canvas and undo restores the empty view', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const model = editor.workingCopy.model;
	const world = editor.domNode.querySelector('.ash-canvas-world')!;
	const emptyView = () => editor.domNode.querySelector<HTMLElement>('.ash-design-start');
	const buttons = () => [...emptyView()!.querySelectorAll<HTMLButtonElement>('.ash-design-frame-choices button')];
	assert.equal(world.contains(emptyView()), false);
	assert.equal(model.canUndo, false);
	assert.deepEqual(buttons().map(button => button.querySelector('.ash-button-label')!.textContent), ['Desktop', 'Phone', 'Letter', 'Square', 'Portrait', 'Landscape']);
	for (const [index, [width, height]] of [[1440, 1024], [390, 844], [816, 1056], [1080, 1080], [1080, 1920], [1200, 628]].entries()) {
		assert.equal(emptyView()?.hidden, false);
		buttons()[index].click();
		assert.equal(emptyView(), null);
		assert.equal(editor.domNode.ownerDocument.activeElement, editor.domNode);
		assert.equal(editor.domNode.querySelector('.ash-canvas-world'), world);
		assert.equal(model.value.shapes.length, 1);
		const [frame] = model.value.shapes;
		assert.ok(frame.kind === 'frame');
		assert.deepEqual([frame.x, frame.y, frame.width, frame.height, frame.children.length], [0, 0, width, height, 0]);
		assert.deepEqual([...editor.selection.ids], [frame.id]);
		editor.undo();
		assert.equal(model.value.shapes.length, 0);
		assert.equal(emptyView()?.hidden, false);
		editor.redo();
		assert.equal(model.value.shapes[0].id, frame.id);
		assert.equal(emptyView(), null);
		editor.undo();
	}
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	assert.equal(fixture.page.domNode.querySelector('.ash-design-start'), null);
});

test('Design returns to the empty view only after the last frame is deleted and accepts another size', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const model = editor.workingCopy.model;
	const choices = () => editor.domNode.querySelectorAll<HTMLButtonElement>('.ash-design-frame-choices button');
	choices()[0].click();
	pressCanvas(editor, 'f');
	assert.equal(model.value.shapes.length, 2);
	pressCanvas(editor, 'Delete');
	assert.equal(model.value.shapes.length, 1);
	assert.equal(choices().length, 0);
	editor.selectShape(model.value.shapes[0].id);
	pressCanvas(editor, 'Delete');
	assert.equal(model.value.shapes.length, 0);
	assert.equal(choices().length, 6);
	choices()[1].click();
	assert.deepEqual(model.value.shapes.map(frame => [frame.width, frame.height]), [[390, 844]]);
	assert.equal(choices().length, 0);
});

test('Design leaves the canvas available for other tools and hides the empty view for unframed content', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const picker = editor.domNode.querySelector<HTMLElement>('.ash-design-start')!;
	for (const key of ['h', 't', 'p']) {
		pressCanvas(editor, key);
		assert.equal(picker.hidden, true);
		pressCanvas(editor, 'v');
		assert.equal(picker.hidden, false);
	}
	editor.setMode(CanvasEditorMode.Draw);
	pressCanvas(editor, 'v');
	assert.equal(picker.hidden, true);
	editor.setMode(CanvasEditorMode.Design);
	assert.equal(picker.hidden, false);
	pressCanvas(editor, 'r');
	assert.equal(editor.domNode.querySelector('.ash-design-start'), null);
	fixture.showHome();
	fixture.openMode(CanvasWorkspaceId.Design);
	assert.equal(editor.domNode.querySelector('.ash-design-start'), null);
	pressCanvas(editor, 'Delete');
	assert.equal(editor.domNode.querySelector<HTMLElement>('.ash-design-start')?.hidden, false);
	editor.workingCopy.model.setBackground('#234567');
	assert.equal(editor.domNode.querySelector('.ash-design-start'), null);
	editor.undo();
	assert.equal(editor.domNode.querySelector<HTMLElement>('.ash-design-start')?.hidden, false);
});

test('Design retires the independent Make entry and omits Code mode', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	assert.equal(CommandsRegistry.hasCommand('sessions.artifacts.open.make'), false);
	assert.equal(CommandsRegistry.hasCommand('sessions.design.mode.code'), false);
});

test('Artifacts opens a published file independently of the original chat', async () => {
	using scoped = services.createChild();
	using changed = new Emitter<void>();
	const file: ArtifactResource = {
		id: 'a'.repeat(64), title: 'Launch notes', resource: URI.file('/generated/launch-notes.docx'), contentType: DOCX_CONTENT_TYPE, createdAt: 1,
		source: { providerId: 'local-agent-host', accountId: null, sessionId: 'session', threadId: 'thread', itemId: 'reply', partId: 'markdown' },
	};
	let catalog: readonly ArtifactResource[] = [];
	let refreshes = 0;
	scoped.registerInstance(IArtifactCatalogService, {
		...createTestArtifactCatalogService(), onDidChange: changed.event, get files() { return catalog; },
		refresh: async () => { refreshes++; },
	});
	const opened = new DeferredPromise<URI | string>();
	scoped.registerInstance(IOpenerService, {
		...services.get(IOpenerService),
		open: async target => { await opened.complete(target); return true; },
	});
	using commands = new CommandService(scoped);
	scoped.registerInstance(ICommandService, commands);
	using fixture = new ArtifactFixture(scoped);
	assert.equal(fixture.page.domNode.querySelector('[data-artifact-resource]'), null);
	// Non-document catalog entries must not be presented as Docs.
	catalog = [{ ...file, id: 'b'.repeat(64), title: 'Chart', contentType: 'image/svg+xml', resource: URI.file('/chart.svg') }];
	changed.fire();
	assert.equal(fixture.page.domNode.querySelector('[data-artifact-resource]'), null);
	catalog = [file];
	changed.fire();
	const card = fixture.page.domNode.querySelector<HTMLButtonElement>('[data-artifact-resource]');
	assert.ok(card);
	assert.equal(card.dataset.artifactResource, file.resource.toString());
	assert.equal(card.querySelector('.ash-button-label')?.textContent, file.title);
	assert.ok(card.getAttribute('aria-label')?.startsWith(file.title));
	assert.equal(card.querySelector('time')?.dateTime, new Date(file.createdAt).toISOString());
	assert.equal(fixture.page.domNode.querySelectorAll('[data-artifact-resource]').length, 1);
	card.click();
	const target = await opened.p;
	assert.equal(refreshes, 1);
	assert.ok(URI.isUri(target));
	assert.equal(target.toString(), file.resource.toString());
	assert.equal(fixture.page.domNode.querySelector<HTMLElement>('.ash-library-home')?.hidden, false);
});

test('Artifacts reports generated file open failures and retains the published card', async () => {
	using scoped = services.createChild();
	const file: ArtifactResource = {
		id: 'b'.repeat(64), title: 'Saved document', resource: URI.file('/generated/saved-document.docx'), contentType: DOCX_CONTENT_TYPE, createdAt: 1,
		source: { providerId: 'local-agent-host', accountId: null, sessionId: 'session', threadId: 'thread', itemId: 'reply', partId: 'markdown' },
	};
	scoped.registerInstance(IArtifactCatalogService, { ...createTestArtifactCatalogService(), files: [file], refresh: async () => { throw new Error('Catalog unavailable'); } });
	using commands = new CommandService(scoped);
	scoped.registerInstance(ICommandService, commands);
	const notified = new DeferredPromise<string>();
	using listener = notifications.model.onDidAdd(notification => { void notified.complete(notification.message); });
	using fixture = new ArtifactFixture(scoped);
	const card = fixture.page.domNode.querySelector<HTMLButtonElement>('[data-artifact-resource]');
	assert.ok(card);
	card.click();
	assert.equal(await notified.p, 'Catalog unavailable');
	const retained = fixture.page.domNode.querySelectorAll<HTMLButtonElement>('[data-artifact-resource]');
	assert.equal(retained.length, 1);
	assert.equal(retained[0].dataset.artifactResource, file.resource.toString());
	assert.equal(fixture.page.domNode.querySelector<HTMLElement>('.ash-library-home')?.hidden, false);
});

test('Slides creates a single editable first slide from each quick layout and undo restores the picker', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	const editor = fixture.editors.activeEditor.get()!;
	const { model } = editor.workingCopy;
	const picker = editor.domNode.querySelector<HTMLElement>('.ash-slides-empty')!;
	const choices = [...picker.querySelectorAll('button')];
	const strip = editor.domNode.querySelector<HTMLElement>('.ash-slide-layouts')!;
	assert.deepEqual(choices.map(button => button.querySelector('.ash-button-label')?.textContent), ['Title', 'Bullets', 'Image + caption', 'Blank']);
	assert.equal(model.canUndo, false);
	for (const [index, expected] of ['Presentation title', 'Heading', 'Caption for the image.', undefined].entries()) {
		choices[index].click();
		assert.equal(picker.hidden, true);
		assert.equal(strip.hidden, !expected);
		assert.equal(model.value.shapes.length, 1);
		const [page] = model.value.shapes;
		assert.ok(page.kind === 'frame');
		assert.deepEqual([page.width, page.height, page.children.length], [1280, 720, expected ? 2 : 0]);
		assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes, model.value.shapes);
		if (expected) {
			assert.equal(editor.domNode.ownerDocument.activeElement?.getAttribute('role'), 'textbox');
			assert.equal(editor.domNode.ownerDocument.getSelection()?.toString(), expected);
		} else {
			assert.equal(editor.domNode.ownerDocument.activeElement, editor.domNode);
		}
		if (index === 1) { assert.ok(page.children[1].kind === 'text' && page.children[1].listType === 'bullet'); }
		if (index === 2) { assert.ok(page.children[0].kind === 'rectangle' && page.children[0].imagePlaceholder); }
		editor.undo();
		assert.equal(model.value.shapes.length, 0);
		assert.equal(picker.hidden, false);
		assert.equal(strip.hidden, true);
		editor.redo();
		assert.deepEqual(model.value.shapes, [page]);
		assert.equal(picker.hidden, true);
		editor.undo();
	}
});

test('Slides switches layouts on an untouched first slide and never replaces later edits', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	const editor = fixture.editors.activeEditor.get()!;
	const { model } = editor.workingCopy;
	fixture.click('Title');
	const id = model.value.shapes[0].id;
	const strip = editor.domNode.querySelector<HTMLElement>('.ash-slide-layouts')!;
	const buttons = [...strip.querySelectorAll('button')];
	assert.deepEqual(buttons.map(button => button.querySelector('.ash-button-label')?.textContent), ['Title', 'Title + body', 'Bullets', 'Two columns', 'Image + caption', 'Blank']);
	for (const [index, count] of [2, 2, 2, 5, 2, 0].entries()) {
		buttons[index].click();
		assert.equal(model.value.shapes.length, 1);
		assert.equal(model.value.shapes[0].id, id);
		assert.equal(editor.editableShapes.length, count);
		assert.equal(strip.hidden, count === 0);
	}
	editor.undo();
	assert.equal(model.value.shapes.length, 0);
	fixture.click('Bullets');
	const heading = editor.editableShapes[0];
	assert.ok(heading.kind === 'text');
	new DocumentCommands(model).updateShape({ ...heading, text: 'Launch' });
	assert.equal(strip.hidden, true);
	buttons[5].click();
	const saved = editor.editableShapes[0];
	assert.ok(saved.kind === 'text' && saved.text === 'Launch');
});

test('Rust canvas indexes off-page objects on the active slide and excludes hidden slides', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	const editor = fixture.editors.activeEditor.get()!;
	fixture.click('Blank');
	const { model } = editor.workingCopy;
	const [first] = model.value.shapes;
	assert.ok(first.kind === 'frame');
	const outside = { id: generateUuid(), kind: 'rectangle' as const, x: -70, y: 20, width: 40, height: 40, rotation: 0, fill: '#ff0000' };
	const point = { x: first.x - 50, y: first.y + 40 };
	model.applyEdit([{ ...first, children: [outside] }]);
	assert.equal(editor.hitTest(point)?.id, outside.id);
	const scene = editor.beginSceneDrag([outside]);
	assert.ok(scene);
	fixture.click('Add slide');
	assert.equal(scene.endDrag(editor.sceneVersion), false);
	assert.equal(editor.hitTest(point), undefined);
	assert.equal(editor.canvasDomNode.querySelector(`[data-shape-id="${outside.id}"]`), null);
	editor.undo();
	assert.equal(editor.hitTest(point)?.id, outside.id);
});

test('Slides gives each added slide its own layout choices and undo step', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	const editor = fixture.editors.activeEditor.get()!;
	const { model } = editor.workingCopy;
	const strip = editor.domNode.querySelector<HTMLElement>('.ash-slide-layouts')!;
	fixture.click('Title');
	const [first] = model.value.shapes;
	fixture.click('Add slide');
	assert.equal(strip.hidden, false);
	assert.equal(strip.querySelectorAll('button').length, 6);
	assert.equal(strip.querySelector('[aria-pressed="true"]'), null);
	assert.equal(editor.editableShapes.length, 0);
	const id = model.value.shapes[1].id;
	fixture.click('Title + body');
	fixture.click('Two columns');
	assert.equal(editor.editableShapes.length, 5);
	assert.equal(model.value.shapes.length, 2);
	assert.equal(model.value.shapes[1].id, id);
	assert.deepEqual(model.value.shapes[0], first);
	const second = model.value.shapes[1];
	fixture.click('Add slide');
	fixture.click('Blank');
	assert.equal(strip.hidden, true);
	assert.equal(editor.editableShapes.length, 0);
	editor.undo();
	assert.deepEqual(model.value.shapes, [first, second]);
	editor.undo();
	assert.deepEqual(model.value.shapes, [first]);
	editor.redo();
	assert.deepEqual(model.value.shapes, [first, second]);
});

test('Slides fills the image placeholder in place and undo restores it with the caption', async () => {
	using child = services.createChild();
	const source = URI.file('/photo.png');
	const bytes = new Uint8Array([1, 2, 3]);
	const asset = { assetId: generateUuid(), versionId: generateUuid(), name: 'Photo', source, sha256: createHash('sha256').update(bytes).digest('hex'), mediaType: 'image/png' as const, size: bytes.length, width: 800, height: 600 };
	child.registerInstance(IFileDialogService, { ...services.get(IFileDialogService), showOpenDialog: async () => [source] });
	child.registerSingleton(IFileService, () => createTestFileService({
		...fileProvider, readFile: async () => ({ resource: source, bytes, revision: '1' }),
	}));
	child.registerInstance(IAssetService, { ...services.get(IAssetService), importImage: async () => asset, readVersion: async () => bytes });
	using fixture = new ArtifactFixture(child);
	fixture.openMode(CanvasWorkspaceId.Slides);
	fixture.click('Image + caption');
	const editor = fixture.editors.activeEditor.get()!;
	const { model } = editor.workingCopy;
	const before = editor.editableShapes;
	const [slot, caption] = before;
	// The insert action restores selection after the working copy leaves its busy state.
	const done = new Promise<void>(resolve => {
		const listener = editor.onDidChangeView(() => {
			if (!editor.workingCopy.isBusy && editor.selection.ids.has(slot.id) && editor.editableShapes[0].kind === 'image') {
				listener.dispose();
				resolve();
			}
		});
	});
	fixture.click('Import image');
	await done;
	const [image, text] = editor.editableShapes;
	assert.ok(image.kind === 'image');
	assert.deepEqual([image.id, image.x, image.y, image.width, image.height], [slot.id, slot.x, slot.y, slot.width, slot.height]);
	assert.deepEqual(text, caption);
	assert.equal(model.value.assets[0].id, asset.assetId);
	assert.equal(editor.domNode.querySelector('.ash-slide-import-image'), null);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes, model.value.shapes);
	editor.undo();
	assert.deepEqual(editor.editableShapes, before);
	assert.equal(model.value.assets.length, 0);
	assert.ok(editor.domNode.querySelector('.ash-slide-import-image'));

	// In a browser the resize observer supplies the page bounds.
	editor.layoutPage({ x: 0, y: 0, width: 1000, height: 720 });
	editor.selectShape(slot.id);
	editor.duplicateSelected();
	const [second] = editor.selectedShapes;
	assert.ok(second.id !== slot.id && second.kind === 'rectangle' && second.imagePlaceholder);
	assert.equal(editor.objectContext.toolbarSelection?.[0].id, second.id);
	await fixture.runCommand('sessions.artifacts.slides.fillPlaceholder', editor);
	assert.equal(editor.selectedShapes[0]?.id, second.id);
	assert.deepEqual(editor.editableShapes[0], slot);
	assert.equal(editor.editableShapes[1].id, second.id);
	assert.equal(editor.editableShapes[1].kind, 'image');
	editor.undo();
	assert.deepEqual(editor.editableShapes[1], second);
});

test('Slides discards an image import if its editor is hidden while the file dialog is open', async () => {
	using child = services.createChild();
	const messages: string[] = [];
	child.registerInstance(IDialogService, { ...services.get(IDialogService), error: async message => { messages.push(message); } });
	child.registerInstance(IFileDialogService, {
		...services.get(IFileDialogService),
		showOpenDialog: async () => { fixture.openMode(CanvasWorkspaceId.Whiteboard); return [URI.file('/photo.png')]; },
	});
	using fixture = new ArtifactFixture(child);
	fixture.openMode(CanvasWorkspaceId.Slides);
	fixture.click('Image + caption');
	const { workingCopy } = fixture.editors.activeEditor.get()!;
	const original = workingCopy.model.value;
	const done = new Promise<void>(resolve => {
		const listener = workingCopy.onDidChange(() => {
			if (!workingCopy.isBusy) { listener.dispose(); resolve(); }
		});
	});
	fixture.click('Import image');
	await done;
	assert.equal(fixture.editors.activeEditor.get()?.workingCopy.mode, CanvasWorkspaceId.Whiteboard);
	assert.equal(workingCopy.model.value, original);
	assert.deepEqual(messages, []);
});

test('Slides attaches inserted objects to the slide even when a nested frame covers the center', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	fixture.click('Blank');
	const editor = fixture.editors.activeEditor.get()!;
	const { model } = editor.workingCopy;
	const [slide] = model.value.shapes;
	assert.ok(slide.kind === 'frame');
	const nested = { ...slide, id: generateUuid() };
	model.applyEdit([{ ...slide, children: [nested] }]);
	await editor.insertAsset({ kind: 'image', id: generateUuid(), title: 'Photo', width: 320, height: 240, mediaType: 'image/png', blob: new Blob([new Uint8Array([1, 2, 3])]) });
	assert.equal(editor.editableShapes[1].kind, 'image');
	editor.undo();
	const { panX, panY, scale } = editor.viewport;
	const x = panX + (slide.x + slide.width / 2) * scale;
	const y = panY + (slide.y + slide.height / 2) * scale;
	fixture.click('Rectangle');
	assert.equal(editor.currentTool, CanvasTool.Shape);
	assert.equal(editor.preferredShape?.id, 'rectangle');
	assert.deepEqual(editor.editableShapes, [nested]);
	fireCanvasPointer(editor.canvasDomNode, 'pointerdown', x, y);
	fireCanvasPointer(editor.canvasDomNode, 'pointerup', x, y);
	const shape = editor.editableShapes[1];
	assert.equal(shape.kind, 'rectangle');
	assert.equal(shape.x + shape.width / 2, slide.width / 2);
	assert.equal(shape.y + shape.height / 2, slide.height / 2);
	assert.deepEqual([...editor.selection.ids], [shape.id]);
	assert.equal(editor.currentTool, CanvasTool.Select);
	editor.undo();
	assert.deepEqual(editor.editableShapes, [nested]);
});

test('Slides inserts editable tables on the current page and preserves all ten shapes across save and undo', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	fixture.click('Blank');
	fixture.click('Add slide');
	const editor = fixture.editors.activeEditor.get()!;
	const model = editor.workingCopy.model;
	fixture.click('Table');
	const [first, second] = model.value.shapes;
	assert.ok(first.kind === 'frame' && second.kind === 'frame');
	assert.equal(first.children.length, 0);
	const table = second.children[0];
	assert.ok(table.kind === 'group');
	assert.equal(table.children.filter(cell => cell.kind === 'text').length, 9);
	assert.deepEqual([...editor.selection.ids], [table.id]);
	model.undo();
	assert.equal(model.value.shapes.flatMap(item => item.kind === 'frame' ? item.children : []).length, 0);
	const draw = (kind: string, x: number, y: number, width: number, height: number) => {
		const { panX, panY, scale } = editor.viewport;
		editor.startShape(kind);
		fireCanvasPointer(editor.canvasDomNode, 'pointerdown', panX + (second.x + x) * scale, panY + (second.y + y) * scale);
		fireCanvasPointer(editor.canvasDomNode, 'pointerup', panX + (second.x + x + width) * scale, panY + (second.y + y + height) * scale);
	};
	assert.equal(editor.shapes.length, 10);
	for (const [index, { id: kind }] of editor.shapes.entries()) {
		draw(kind, 50 + (index % 5) * 200, 100 + Math.floor(index / 5) * 250, 100, 80);
	}
	const items = flattenCanvasShapes(model.value.shapes).filter(item => item.kind !== 'frame');
	assert.equal(items.length, 10);
	draw('connector', 100, 140, 200, 0);
	const connector = editor.editableShapes.at(-1)!;
	assert.ok(connector.kind === 'path');
	assert.deepEqual(connector.connector, { from: items[0].id, to: items[1].id });
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes, model.value.shapes);
	model.undo();
	assert.equal(flattenCanvasShapes(model.value.shapes).length, 12);
	const notes = editor.domNode.querySelector<HTMLTextAreaElement>('textarea.ash-slide-notes')!;
	notes.value = 'Show the connections';
	notes.dispatchEvent(new browser.window.Event('input'));
	const restored = parseCanvasDocument(serializeCanvasDocument(model.value)).shapes;
	assert.ok(restored[0].kind === 'frame' && restored[1].kind === 'frame');
	assert.equal(restored[0].speakerNotes, undefined);
	assert.equal(restored[1].speakerNotes, notes.value);
	model.undo();
	assert.equal(notes.value, '');
});

test('Slides scrolls one page per trackpad gesture or wheel notch without editing the deck', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	fixture.click('Blank');
	for (let index = 1; index < 4; index++) fixture.click('Add slide');
	const editor = fixture.editors.activeEditor.get()!;
	const model = editor.workingCopy.model;
	const version = model.version;
	const ids = model.value.shapes.map(shape => shape.id);
	const current = () => editor.domNode.querySelector('.ash-sessions-design-shapes > svg')!.getAttribute('data-shape-id');
	const viewport = editor.domNode.querySelector('.ash-canvas-viewport')!;
	const scroll = (timeStamp: number, deltaY: number, init: WheelEventInit = {}) => {
		const event = new browser.window.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, ...init });
		Object.defineProperty(event, 'timeStamp', { value: timeStamp });
		viewport.dispatchEvent(event);
		assert.equal(event.defaultPrevented, true);
	};
	scroll(0, 120);
	scroll(10, -120, { shiftKey: true });
	scroll(20, -120, { ctrlKey: true });
	scroll(30, -60, { deltaX: 100 });
	scroll(40, -3);
	assert.equal(current(), ids[3]);
	scroll(50, -12);
	scroll(60, -13);
	assert.equal(current(), ids[2]);
	for (const [i, delta] of [-17, -40, -40, -24, -18, -8, -2].entries()) scroll(70 + i * 20, delta);
	assert.equal(current(), ids[2]);
	scroll(400, -32);
	assert.equal(current(), ids[1]);
	scroll(410, 30);
	assert.equal(current(), ids[2]);
	for (const index of [1, 0, 0]) {
		scroll(500, -1, { deltaMode: 1 });
		assert.equal(current(), ids[index]);
	}
	assert.equal(model.version, version);
	assert.deepEqual(model.value.shapes.map(shape => shape.id), ids);
});

test('Design creates editable size variants in one undo step and rejects a stale selection', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const editor = fixture.editors.activeEditor.get()!;
	const model = editor.workingCopy.model;
	const { frame, text } = await import('./fixtures/artifactExampleShapes.js');
	const heading = text(10, 10, 160, 'Launch', 24, '#111111');
	const original = frame(0, 200, 100, '#ffffff', 'Campaign', [heading]);
	model.replace(documentFromShapes([original]));
	editor.selectShape(original.id);
	const command = 'sessions.design.createSizeVariants';
	const target = { isCurrent: editor.captureSelection() };
	await fixture.runCommand(command, editor, target);
	const variants = model.value.shapes.slice(1);
	assert.deepEqual(variants.map(f => [f.width, f.height]), [[1080, 1080], [1080, 1920], [1200, 628]]);
	for (const variant of variants) {
		assert.ok(variant.kind === 'frame');
		const [group] = variant.children;
		assert.ok(group.kind === 'group');
		assert.equal(group.width / group.height, 2);
		assert.equal(group.x * 2 + group.width, variant.width);
		assert.equal(group.y * 2 + group.height, variant.height);
		assert.ok(group.children[0].kind === 'text');
		assert.equal(group.children[0].text, 'Launch');
	}
	const saved = parseCanvasDocument(serializeCanvasDocument(model.value));
	assert.equal(saved.mode, CanvasWorkspaceId.Design);
	assert.equal(new Set(flattenCanvasShapes(saved.shapes).map(shape => shape.id)).size, 11);
	// The revealed copy is eligible too, but the previous menu still addresses the original.
	await fixture.runCommand(command, editor, target);
	assert.equal(model.value.shapes.length, 4);
	model.undo();
	assert.deepEqual(model.value.shapes, [original]);
	editor.selectShape(original.id);
	fixture.openMode(CanvasWorkspaceId.Whiteboard);
	await fixture.runCommand(command, editor);
	assert.deepEqual(model.value.shapes, [original]);
});

test('Slides resolves fixed and relative links independently after reorder in editing, presentation and published pages', async () => {
	const { renderCanvasPages } = await import('../../contrib/canvas/browser/export/canvasHtmlRenderer.js');
	const { frameHref, relativePageHref } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	const { canvasLinkTargets } = await import('../../contrib/canvasEditor/browser/canvasFrameNavigator.js');
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	const editor = fixture.editors.activeEditor.get()!;
	const { model } = editor.workingCopy;
	const { home, detail, dialog } = interactionScreens();
	const hidden = { ...detail, id: generateUuid(), visible: false, name: 'Hidden' };
	model.replace(documentFromShapes([home, hidden, detail, dialog], model.value));
	editor.revealPage(home.id);
	const commands = new DocumentCommands(model, () => home.id);
	const button = commands.addShape('rectangle', { x: 90, y: 80 });
	const text = commands.addShape('text', { x: 180, y: 220 }, 'Next');
	commands.formatText(text, 0, 4, { textLink: relativePageHref('next') });
	editor.selectShape(button);
	const targets = canvasLinkTargets.getTargets(editor);
	assert.deepEqual(targets.groups.map(group => group.label), ['Navigation', 'Slides']);
	assert.equal(targets.find(frameHref(hidden.id)), undefined);
	commands.setObjectLink(editor.selectedShapes[0], frameHref(detail.id));
	const current = () => flattenCanvasShapes(model.value.shapes).find(item => item.id === button)!;
	const wire = current().interactions![0];
	assert.equal(wire.actions[0].destination, detail.id);
	commands.setObjectLink(current(), relativePageHref('last'));
	assert.equal(current().interactions![0].id, wire.id);
	assert.equal(current().interactions![0].actions[0].relative, 'last');
	assert.equal(current().interactions![0].actions[0].destination, undefined);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)).shapes, model.value.shapes);
	model.undo();
	commands.placeFrame(dialog.id, detail.id, 'before');
	assert.equal(canvasObjectLink(current())?.href, frameHref(detail.id));
	const files = renderCanvasPages(model.value, new Map(), slidesPages);
	const front = new browser.window.DOMParser().parseFromString(files[0].content, 'text/html');
	assert.deepEqual([...front.querySelectorAll('main a')].map(link => link.getAttribute('href')).sort(), ['./slide-2/', './slide-3/']);
	assert.equal(front.querySelectorAll('nav a').length, 2);
	assert.equal(front.querySelector('nav [aria-current]')?.textContent, '1 / 3');
	assert.equal(front.querySelector('nav a[href="./slide-3/"]'), null);
	const middle = new browser.window.DOMParser().parseFromString(files[1].content, 'text/html');
	assert.deepEqual([...middle.querySelectorAll<HTMLAnchorElement>('nav a')].map(link => [link.rel, link.textContent]),
		[['prev', 'Slide 1'], ['', '2 / 3'], ['next', 'Slide 3']]);
	assert.ok(!files[0].content.includes(detail.id) && !files[0].content.includes('#slide-next'));
	editor.selectShape(button);
	await fixture.runCommand('sessions.canvas.object.openLink', editor);
	assert.equal(editor.currentPage?.id, detail.id);
	editor.revealPage(home.id);
	const version = model.version;
	const count = openedInteractionLinks.length;
	fixture.click('Present');
	const preview = fixture.page.domNode.querySelector<HTMLElement>('.ash-artifacts-frame-preview')!;
	const counter = preview.querySelector('[role="status"]')!;
	assert.equal(counter.textContent, '1 of 3');
	const jump = preview.querySelector('[role="link"][aria-label="Slide 3"]')!;
	jump.dispatchEvent(keyDown('Enter', { bubbles: true, cancelable: true }));
	assert.equal(editor.currentPage?.id, detail.id);
	assert.equal(browser.window.document.activeElement, preview);
	assert.equal(counter.textContent, '3 of 3');
	editor.revealPage(home.id);
	preview.querySelector('[data-canvas-text-link]')!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true, cancelable: true }));
	assert.equal(editor.currentPage?.id, dialog.id);
	assert.equal(counter.textContent, '2 of 3');
	preview.dispatchEvent(keyDown('ArrowLeft', { bubbles: true }));
	assert.equal(editor.currentPage?.id, home.id);
	assert.equal(model.version, version);
	assert.equal(openedInteractionLinks.length, count);
});

test('Design text and object links share prototype navigation, Back and public artboard targets', async () => {
	const { renderCanvasPages } = await import('../../contrib/canvas/browser/export/canvasHtmlRenderer.js');
	const { generateStandaloneWebsite } = await import('../../contrib/design/browser/designExport.js');
	const { frameHref } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	const { canvasLinkTargets } = await import('../../contrib/canvasEditor/browser/canvasFrameNavigator.js');
	using view = createView();
	const { editor } = view;
	const model = editor.workingCopy.model;
	const { home, detail } = interactionScreens();
	model.replace(documentFromShapes([home, detail]));
	const commands = new DocumentCommands(model, () => home.id);
	const id = commands.addShape('text', { x: 120, y: 50 }, 'Read');
	commands.formatText(id, 0, 4, { textLink: frameHref(detail.id) });
	const button = commands.addShape('rectangle', { x: 100, y: 200 });
	editor.selectShape(button);
	commands.setObjectLink(editor.selectedShapes[0], frameHref(detail.id));
	const targets = canvasLinkTargets.getTargets(editor);
	assert.deepEqual(targets.groups.map(group => group.label), ['Artboards']);
	targets.find(frameHref(detail.id))!.open();
	assert.equal(editor.selectedShapes[0].id, detail.id);
	const html = renderCanvasPages(model.value, new Map(), websitePages)[0].content;
	for (const [source, href] of [[html, './detail/'], [generateStandaloneWebsite(model.value, new Map())!, '#page-2']]) {
		const doc = new browser.window.DOMParser().parseFromString(source, 'text/html');
		assert.deepEqual([...doc.querySelectorAll('main a')].map(link => link.getAttribute('href')), [href, href]);
		assert.ok(!source.includes(detail.id));
	}
	editor.selectShape(home.id);
	editor.getContribution(InteractionEditor)!.showPreview();
	const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!;
	const scene = preview.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!;
	scene.querySelector('[data-canvas-text-link][role="link"]')!.dispatchEvent(keyDown(' ', { bubbles: true }));
	assert.equal(scene.dataset.screenId, detail.id);
	[...preview.querySelectorAll('button')].find(item => item.textContent === 'Back')!.click();
	assert.equal(scene.dataset.screenId, home.id);
	scene.querySelector(`[data-shape-id="${button}"]`)!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
	assert.equal(scene.dataset.screenId, detail.id);
});

test('Slides opens an object web link with mouse or keyboard without advancing the presentation', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	fixture.click('Blank');
	fixture.click('Add slide');
	const editor = fixture.editors.activeEditor.get()!;
	const page = editor.currentPage!;
	const commands = new DocumentCommands(editor.workingCopy.model, () => page.id);
	const id = commands.addShape('rectangle', { x: 100, y: 100 });
	editor.selectShape(id);
	const url = 'https://example.org/slide';
	commands.setObjectLink(editor.selectedShapes[0], url);
	const count = openedInteractionLinks.length;
	fixture.click('Present');
	const preview = fixture.page.domNode.querySelector<HTMLElement>('.ash-artifacts-frame-preview')!;
	const link = preview.querySelector('[role="link"]')!;
	assert.equal(link.getAttribute('aria-label'), url);
	link.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
	for (const key of ['Enter', ' ']) link.dispatchEvent(keyDown(key, { bubbles: true }));
	assert.deepEqual(openedInteractionLinks.slice(count), [url, url, url]);
	assert.equal(preview.hidden, false);
	assert.ok(preview.contains(link));
});

test('Slides restores the original order in one undo step', async () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Slides);
	assert.ok(fixture.page instanceof CanvasWorkspaceHost);
	const toolbar = fixture.page.editorToolbarElement;
	fixture.click('Blank');
	fixture.click('Add slide');
	const editor = fixture.editors.activeEditor.get()!;
	assert.equal(toolbar.querySelector('[data-action-id="sessions.artifacts.slides.earlier"], [data-action-id="sessions.artifacts.slides.later"]'), null);
	const slides = fixture.copies.getDocument(CanvasWorkspaceId.Slides).model;
	const order = slides.value.shapes.map(shape => shape.id);
	assert.deepEqual(slides.value.shapes.map(shape => [shape.width, shape.height]), [[1280, 720], [1280, 720]]);
	await fixture.runCommand('sessions.artifacts.slides.earlier', editor);
	assert.deepEqual(slides.value.shapes.map(shape => shape.id), [...order].reverse());
	await fixture.runCommand('sessions.artifacts.slides.earlier', editor);
	assert.deepEqual(slides.value.shapes.map(shape => shape.id), [...order].reverse());
	fixture.click('Present');
	const preview = fixture.page.domNode.querySelector<HTMLElement>('.ash-artifacts-frame-preview')!;
	preview.dispatchEvent(keyDown('ArrowRight'));
	preview.dispatchEvent(keyDown('Escape'));
	assert.equal(preview.hidden, true);
	assert.equal(editor.domNode.querySelector('.ash-sessions-design-shapes > svg')!.getAttribute('data-shape-id'), order[0]);
	slides.undo();
	assert.deepEqual(slides.value.shapes.map(shape => shape.id), order);
	assert.equal(slides.value.shapes.length, 2);
});

test('Artifacts menu commands use their originating workspace and reject hidden workspaces', async () => {
	using first = new ArtifactFixture();
	using second = new ArtifactFixture();
	first.openMode(CanvasWorkspaceId.Slides);
	second.openMode(CanvasWorkspaceId.Slides);
	const firstDocument = first.copies.getDocument(CanvasWorkspaceId.Slides);
	const firstSlides = firstDocument.model;
	const secondSlides = second.copies.getDocument(CanvasWorkspaceId.Slides).model;
	const addSlide = 'sessions.artifacts.slides.add';
	let source: unknown;
	using listener = commandService.onWillExecuteCommand(event => {
		if (event.commandId === addSlide) source = event.args[0];
	});
	first.click('Blank');
	first.click('Add slide');
	assert.ok(source);
	assert.equal(firstSlides.value.shapes.length, 2);
	assert.equal(secondSlides.value.shapes.length, 0);

	first.click('More Actions');
	const menu = contextMenu!;
	const actions = menu.getActions();
	assert.deepEqual(actions.map(action => action instanceof Separator ? 'separator' : action.label), ['Open in new window', 'separator', 'Open document']);
	const menuContext = menu.getActionsContext?.();
	assert.equal(menuContext, source);
	services.get(IContextMenuService).hideContextMenu();
	assert.equal(await firstDocument.flushAutoSave(), true);
	assert.equal(firstDocument.isDirty, false);
	assert.equal((await readSaved()).documentId, firstSlides.value.documentId);

	first.click('More Actions');
	assert.ok(contextMenu);
	first.openMode(CanvasWorkspaceId.Whiteboard);
	assert.equal(contextMenu, undefined);
	await commandService.executeCommand(addSlide, source);
	await commandService.executeCommand(addSlide);
	assert.ok(first.page instanceof CanvasWorkspaceHost);
	assert.equal(first.page.editorToolbarElement.querySelector(`[data-action-id="${addSlide}"]`), null);
	assert.equal(first.page.domNode.querySelector('[data-action-id^="sessions.artifacts.slides."]'), null);
	assert.equal(firstSlides.value.shapes.length, 2);
	assert.equal(secondSlides.value.shapes.length, 0);
	second.click('Blank');
	assert.equal(secondSlides.value.shapes.length, 1);

	// A stale explicit source cannot redirect a shape action to the focused deck.
	const focused = second.editors.activeEditor.get()!;
	focused.focus();
	const rectangle = 'sessions.artifacts.slides.rectangle';
	await second.runCommand(rectangle, menuContext);
	const whiteboard = first.editors.activeEditor.get();
	assert.ok(whiteboard);
	await second.runCommand(rectangle, whiteboard);
	assert.equal(focused.currentTool, CanvasTool.Select);
	assert.equal(focused.editableShapes.length, 0);
	await second.runCommand(rectangle);
	assert.equal(focused.currentTool, CanvasTool.Shape);
	assert.equal(focused.preferredShape?.id, 'rectangle');
	assert.equal(focused.editableShapes.length, 0);
});

test('Opening a Slides source from Design imports a separate deck and leaves Design intact', async () => {
	using fixture = new AutoSaveFixture();
	using view = new ArtifactFixture(fixture.child);
	const slides = view.copies.getDocument(CanvasWorkspaceId.Slides);
	new DocumentCommands(slides.model).addFrame({ x: 0, y: 0 });
	assert.ok(await slides.exportSource());
	const design = view.copies.getDocument(CanvasWorkspaceId.Design);
	const before = design.model.value;
	await design.openDocument();
	assert.equal(design.model.value, before);
	const imported = view.copies.managedDocuments.find(item => item.artifactKind === 'slides');
	assert.ok(imported);
	assert.notEqual(imported.model.value.documentId, slides.model.value.documentId);
	assert.deepEqual(imported.model.value.shapes, slides.model.value.shapes);
	assert.throws(() => design.restoreBackup(slides.backup()), /belongs to Slides/);
	assert.equal(design.model.value, before);
});

test('Artifacts shutdown automatically saves dirty documents in hidden modes', async () => {
	using child = services.createChild();
	using shutdown = new Emitter<IBeforeShutdownEvent>();
	child.registerInstance(ILifecycleService, { ...services.get(ILifecycleService), onBeforeShutdown: shutdown.event });
	using copies = child.createInstance(CanvasWorkingCopyService);
	copies.getDocument(CanvasWorkspaceId.Design);
	const slides = copies.getDocument(CanvasWorkspaceId.Slides);
	const { DocumentCommands } = await import('../../contrib/canvas/common/commands/documentCommands.js');
	new DocumentCommands(slides.model).addFrame({ x: 0, y: 0 });
	try {
		saveDecision = ConfirmResult.CANCEL;
		const vetoes: (boolean | Promise<boolean>)[] = [];
		shutdown.fire({ reason: 'windowClose', veto: value => { vetoes.push(value); } });
		assert.equal((await Promise.all(vetoes)).some(Boolean), false);
		assert.equal(slides.isDirty, false);
	} finally { saveDecision = ConfirmResult.DONT_SAVE; }
});
import { IUriIdentityService } from '../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../platform/uriIdentity/common/uriIdentityService.js';

test('Design layout properties edit nested geometry, rename layers and save the same resolved document', async () => {
	using view = createView();
	const model = view.editor.workingCopy.model;
	pressCanvas(view, 'r');
	pressCanvas(view, 'e');
	pressCanvas(view, 'a', { ctrlKey: true });
	pressCanvas(view, 'A', { shiftKey: true });
	const editor = getCanvasEditor(view.domNode)!;
	const input = (label: string): HTMLInputElement => view.propertiesDomNode.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
	const select = (label: string, choice: string): void => {
		chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>(`[role="combobox"][aria-label="${label}"]`)!, choice);
	};
	input('Layer name').value = 'Navigation';
	input('Layer name').dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.match(view.layersDomNode.textContent!, /Navigation/u);
	select('Layout flow', 'Vertical');
	input('Gap').value = '24';
	input('Gap').dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	const frame = model.value.shapes[0];
	assert.equal(frame.kind, 'frame');
	if (frame.kind !== 'frame') { return; }
	assert.deepEqual([frame.width, frame.height, frame.children[1].y], [144, 208, 116]);
	assert.match(editor.getAccessibleContent(), /Navigation[\s\S]*Vertical auto layout; gap 24/u);
	editor.selectShape(frame.children[0].id);
	select('Width sizing', 'Fill container');
	assert.equal(input('X').disabled, true, 'auto layout owns child position');
	const filled = model.value.shapes[0] as typeof frame;
	assert.equal(filled.autoLayout!.width, 'fixed');
	assert.equal(filled.children[0].sizing!.width, 'fill');
	editor.selectShape(frame.id);
	input('Width').value = '300'; input('Width').dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.equal((model.value.shapes[0] as typeof frame).children[0].width, 276);
	await view.editor.workingCopy.saveDocument();
	assert.deepEqual(await readSaved(), model.value);
	assert.equal(view.editor.workingCopy.isDirty, false);
	editor.undo();
	assert.equal((model.value.shapes[0] as typeof frame).children[0].width, 120);
	editor.redo();
	assert.equal(view.editor.workingCopy.isDirty, false);
	select('Layout flow', 'Free layout');
	assert.equal((model.value.shapes[0] as typeof frame).autoLayout, undefined);
	editor.selectShape(frame.children[0].id);
	select('Horizontal constraint', 'Right');
	editor.selectShape(frame.id);
	input('Width').value = '400'; input('Width').dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.equal((model.value.shapes[0] as typeof frame).children[0].x, 112);
});

test('Vector menu actions expire when the selection or document changes', async () => {
	using view = createView();
	const { editor } = view;
	const { properties, commands, workingCopy } = editor;
	const first = commands.addShape('path', { x: 200, y: 50 });
	const second = commands.addShape('rectangle', { x: 600, y: 50 });
	editor.selectShape(first);
	const action = () => properties.getActions().find(item => item.id === 'sessions.design.addNode')!;
	const add = action();
	const version = workingCopy.model.version;
	editor.selectShape(second);
	await add.run();
	assert.equal(workingCopy.model.version, version);
	editor.selectShape(first);
	editor.selection.selectNode(0, 0);
	const beforeMove = action();
	editor.selection.selectNode(0, 1);
	await beforeMove.run();
	assert.equal(workingCopy.model.version, version);
	const stale = action();
	commands.addShape('ellipse', { x: 100, y: 50 });
	const changed = workingCopy.model.version;
	await stale.run();
	assert.equal(workingCopy.model.version, changed);
	await action().run();
	assert.notEqual(workingCopy.model.version, changed);
});

test('Canvas image sources are shared across repaints and refreshed with the working copy', () => {
	using view = createView();
	const { editor } = view;
	const copy = editor.workingCopy;
	const { bytes, sha256, asset, image } = imageFixture();
	const duplicate = { ...image, id: generateUuid() };
	const manifest = serializeCanvasDocument(documentFromShapes([image, duplicate], copy.model.value, [asset]));
	copy.restoreBackup(JSON.stringify({ manifest, media: { [sha256]: Buffer.from(bytes).toString('base64') } }));
	const images = editor.imageSources;
	assert.equal(images.size, 1);
	const source = images.get(asset.versions[0].id)!;
	editor.selectShape(image.id);
	editor.renderShapes();
	assert.equal(editor.imageSources, images);
	editor.commands.removeShapes(new Set([image.id]));
	assert.equal(editor.imageSources.get(asset.versions[0].id)?.url, source.url);
	editor.commands.removeShapes(new Set([duplicate.id]));
	assert.equal(editor.imageSources.size, 0);
	editor.undo();
	assert.equal(editor.imageSources.size, 1);
	assert.notEqual(editor.imageSources.get(asset.versions[0].id)?.url, source.url);
});

test('Paint regions shortcut is scoped to editing a vector network', () => {
	using view = createView();
	const { commands, selection, workingCopy } = view.editor;
	const id = commands.addShape('path', { x: 200, y: 50 });
	view.editor.selectShape(id);
	const paint = () => pressCanvas(view, 'b', { shiftKey: true });
	pressCanvas(view, 'Enter');
	paint();
	assert.equal(selection.paintingVector, false);
	const path = workingCopy.model.getShapeEntry(id)?.shape;
	assert.ok(path?.kind === 'path');
	commands.vector.update(withCanvasVectorNetwork(path, toCanvasVectorNetwork(path)));
	paint();
	assert.equal(selection.paintingVector, true);
	pressCanvas(view, 'Escape');
	paint();
	assert.equal(selection.paintingVector, false);
});

test('Removing a canvas shortcut stops dispatch from the surface and the Layers tree', async () => {
	using view = createView();
	await keyboard.setBindings(JSON.stringify([
		{ key: 'r', command: '-sessions.design.addRectangle' },
		{ key: 'x', command: 'sessions.design.addRectangle', when: 'sessionsDesignCanvasActive' },
		{ key: 'ctrl+d', command: '-sessions.design.duplicate' },
		{ key: 'ctrl+q', command: 'sessions.design.duplicate', when: 'sessionsDesignCanvasActive' },
	]));
	pressCanvas(view, 'r');
	assert.equal(view.editor.workingCopy.model.value.shapes.length, 0);
	pressCanvas(view, 'x');
	const tree = view.layersDomNode.querySelector<HTMLElement>('[role="tree"]')!;
	for (const target of [view.domNode, tree]) {
		pressCanvas({ domNode: target }, 'd', { ctrlKey: true });
		assert.equal(view.editor.workingCopy.model.value.shapes.length, 1);
	}
	pressCanvas(view, 'q', { ctrlKey: true });
	assert.equal(view.editor.workingCopy.model.value.shapes.length, 2);
});

test('Design layer shortcuts duplicate containers and reorder children through the shared history', () => {
	using view = createView();
	pressCanvas(view, 'r'); pressCanvas(view, 'e');
	pressCanvas(view, 'a', { ctrlKey: true }); pressCanvas(view, 'A', { shiftKey: true });
	const editor = getCanvasEditor(view.domNode)!;
	const model = view.editor.workingCopy.model;
	const frame = model.value.shapes[0];
	if (frame.kind !== 'frame') { assert.fail('Expected auto layout frame'); }
	pressCanvas(view, 'd', { ctrlKey: true });
	assert.equal(model.value.shapes.length, 2);
	const copy = model.value.shapes[1];
	assert.notEqual(copy.id, frame.id);
	assert.equal(editor.selection.ids.has(copy.id), true);
	pressCanvas(view, '[', { ctrlKey: true });
	assert.deepEqual(model.value.shapes.map(shape => shape.id), [copy.id, frame.id]);
	editor.selectShape(frame.children[0].id);
	const tree = view.layersDomNode.querySelector<HTMLElement>('[role="tree"]')!;
	pressCanvas({ domNode: tree }, ']', { ctrlKey: true });
	assert.deepEqual((model.value.shapes[1] as typeof frame).children.map(shape => shape.id), [frame.children[1].id, frame.children[0].id]);
	editor.undo();
	assert.deepEqual((model.value.shapes[1] as typeof frame).children.map(shape => shape.id), frame.children.map(shape => shape.id));
});

test('Chinese Design layout controls and accessibility help describe the editing behavior', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView();
		pressCanvas(view, 'r'); pressCanvas(view, 'A', { shiftKey: true });
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="图层名称"]'));
		assert.ok(view.propertiesDomNode.querySelector('[role="combobox"][aria-label="布局方向"]'));
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="间距"]'));
		assert.match(view.propertiesDomNode.textContent!, /适应内容/u);
		assert.ok(view.propertiesDomNode.querySelector('[role="combobox"][aria-label="自动换行"]'));
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="最小宽度"]'));
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="列数"]'));
		assert.match(chinese.bundles.ash['sessions.design.responsiveLayoutHelp'], /跨越单元格[\s\S]*尺寸限制/u);
		assert.match(chinese.bundles.ash['sessions.design.layoutHelp'], /Shift\+A[\s\S]*约束/u);
		assert.match(getCanvasEditor(view.domNode)!.getAccessibleContent(), /横向自动布局/u);
	} finally { resetNlsResolver(); }
});

test('Automatic tracks and manual placement skip hidden and absolutely positioned grid children', () => {
	using view = createView();
	for (let i = 0; i < 4; i++) pressCanvas(view, 'r');
	pressCanvas(view, 'a', { ctrlKey: true });
	pressCanvas(view, 'A', { shiftKey: true });
	const editor = getCanvasEditor(view.domNode)!;
	const frame = () => editor.workingCopy.model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	const field = (label: string) => view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="' + label + '"]')!;
	const select = (label: string, choice: string) => chooseSelectBox(field(label), choice);
	select('Layout flow', 'Grid');
	const [hidden, overlay, ...visible] = frame().children;
	editor.commands.updateShape({ ...frame(), children: [{ ...hidden, visible: false }, { ...overlay, layoutPositioning: 'absolute' }, ...visible] });
	assert.equal(readSelectBoxLabels(field('Row track')).length, 1);
	const positions = frame().children.slice(2).map(child => [child.x, child.y]);
	select('Cell positioning', 'Manual');
	assert.deepEqual(frame().children.slice(0, 2).map(child => child.gridCell), [undefined, undefined]);
	assert.deepEqual(frame().children.slice(2).map(child => child.gridCell), [{ column: 1, row: 1 }, { column: 2, row: 1 }]);
	assert.deepEqual(frame().children.slice(2).map(child => [child.x, child.y]), positions);
});

test('Design grid, wrapping and size limits edit one undoable document and reject conflicting bounds', async () => {
	using view = createView();
	pressCanvas(view, 'r'); pressCanvas(view, 'e'); pressCanvas(view, 'r');
	pressCanvas(view, 'a', { ctrlKey: true }); pressCanvas(view, 'A', { shiftKey: true });
	const editor = getCanvasEditor(view.domNode)!;
	const model = view.editor.workingCopy.model;
	const frame = (): Extract<CanvasShape, { kind: 'frame'; }> => model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	const input = (name: string): HTMLInputElement => view.propertiesDomNode.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
	const number = (name: string, value: string): void => { const field = input(name); field.value = value; field.dispatchEvent(new browser.window.Event('change', { bubbles: true })); };
	const select = (name: string, choice: string): void => { chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>(`[role="combobox"][aria-label="${name}"]`)!, choice); };
	select('Wrap', 'Wrap'); number('Width', '300'); number('Line gap', '16');
	assert.deepEqual(frame().children.map(child => [child.x, child.y]), [[12, 12], [144, 12], [12, 108]]);
	assert.equal(frame().height, 200);
	number('Max width', '280');
	assert.equal(frame().width, 280);
	number('Min width', '300');
	assert.equal(input('Min width').getAttribute('aria-invalid'), 'true');
	assert.equal(frame().sizeLimits?.minWidth, undefined);
	number('Min width', '200'); number('Max width', '');
	assert.deepEqual(frame().sizeLimits, { minWidth: 200 });
	select('Layout flow', 'Grid');
	assert.equal(frame().autoLayout?.wrap, false);
	assert.equal(frame().autoLayout?.grid?.columns.length, 2);
	number('Columns', '3'); number('Rows', '2');
	select('Column track', '2'); select('Column sizing', 'Fixed'); number('Column pixels / fraction', '50');
	assert.deepEqual(frame().autoLayout?.grid?.columns[1], { sizing: 'fixed', value: 50 });
	number('Rows', '');
	assert.equal(frame().autoLayout?.grid?.autoRows, true);
	select('Cell positioning', 'Manual');
	const child = frame().children[0];
	editor.selectShape(child.id);
	number('Column span', '2'); number('Row', '2');
	assert.equal(frame().children[0].sizing?.width, 'fill');
	assert.deepEqual(frame().children[0].gridCell, { column: 1, row: 2, columnSpan: 2 });
	select('Horizontal cell alignment', 'End');
	number('Max width', '80');
	assert.equal(frame().children[0].width, 80);
	assert.match(editor.getAccessibleContent(), /Grid auto layout[\s\S]*Column span 2[\s\S]*Width limits: None to 80/u);
	const version = model.version;
	number('Column span', '4');
	assert.equal(model.version, version, 'spans larger than the current column count are rejected by the field');
	editor.undo();
	assert.equal(frame().children[0].sizeLimits, undefined);
	editor.redo();
	assert.equal(frame().children[0].sizeLimits?.maxWidth, 80);
	await view.editor.workingCopy.saveDocument();
	assert.deepEqual(await readSaved(), model.value);
	editor.selectShape(frame().id);
	assert.equal(input('Column pixels / fraction').value, '1', 'returning to the frame resets the track picker and its value together');
	number('Columns', '1'); number('Rows', '1');
	assert.equal(frame().children.length, 3);
	assert.deepEqual(frame().children[0].gridCell, { column: 1, row: 1, columnSpan: 1, horizontal: 'end' });
	editor.undo(); editor.undo();
	assert.equal(frame().children[0].gridCell?.columnSpan, 2);
});

test('Design component controls create variants, preserve text overrides, reset, detach and save through one document', async () => {
	using view = createView();
	const editor = getCanvasEditor(view.domNode)!; const model = view.editor.workingCopy.model;
	const button = (label: string): void => { const button = [...view.propertiesDomNode.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label)!; assert.ok(button, label); button.click(); };
	const field = (label: string, value: string): void => { const input = view.propertiesDomNode.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!; input.value = value; input.dispatchEvent(new browser.window.Event('change', { bubbles: true })); };
	createText(view); pressCanvas(view, 'k', { ctrlKey: true, altKey: true });
	const source = model.value.shapes[0]; assert.equal(source.kind === 'frame' && source.component?.kind, 'main');
	button('Add variant'); const set = model.value.shapes[0]; assert.equal(set.kind === 'frame' && set.component?.kind, 'set');
	field('Value: State', 'Hover'); button('Add variant property'); field('Property name: Property 2', 'Size');
	button('Create instance');
	const instance = model.value.shapes[1]; if (instance.kind !== 'frame') { assert.fail('Expected instance'); }
	assert.equal(instance.instance?.componentId, set.kind === 'frame' ? set.children[1].id : undefined);
	const commands = new DocumentCommands(model);
	assert.equal(commands.components.isInstanceChild(instance.children[0].id), true);
	editor.selectShape(instance.children[0].id);
	assert.equal(editor.domNode.querySelector('.ash-canvas-resize-handles')?.hasAttribute('hidden'), true);
	const content = view.propertiesDomNode.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text content"]')!;
	content.value = 'Custom instance'; content.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.equal(view.propertiesDomNode.querySelector<HTMLInputElement>('input[aria-label="X"]')!.disabled, true);
	editor.selectShape(instance.id);
	chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="Variant: State"]')!, 'Variant 1');
	assert.match(editor.getAccessibleContent(), /Instance of[\s\S]*Custom instance/u);
	button('Reset all overrides'); assert.doesNotMatch(editor.getAccessibleContent(), /Custom instance/u);
	editor.undo(); assert.match(editor.getAccessibleContent(), /Custom instance/u);
	await view.editor.workingCopy.saveDocument(); assert.deepEqual(await readSaved(), model.value);
	pressCanvas(view, 'b', { ctrlKey: true, altKey: true });
	assert.equal((model.value.shapes[1] as typeof instance).instance, undefined);
	const child = (model.value.shapes[1] as typeof instance).children[0].id;
	assert.equal(commands.components.isInstanceChild(child), false);
	editor.undo(); assert.ok((model.value.shapes[1] as typeof instance).instance);
	assert.equal(commands.components.isInstanceChild(child), true);
	button('Go to main component'); assert.equal(editor.selection.ids.has(source.id), true);
});

test('Chinese component labels, variants and accessibility instructions use the product language pack', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView();
		pressCanvas(view, 'r'); pressCanvas(view, 'k', { ctrlKey: true, altKey: true });
		[...view.propertiesDomNode.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '添加变体')!.click();
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="属性名称：状态"]'));
		[...view.propertiesDomNode.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '创建实例')!.click();
		assert.ok(view.propertiesDomNode.querySelector('[role="combobox"][aria-label="变体：状态"]'));
		assert.ok([...view.propertiesDomNode.querySelectorAll('button')].find(button => button.textContent === '重置全部覆盖'));
		assert.match(getCanvasEditor(view.domNode)!.getAccessibleContent(), /主组件[\s\S]*的实例/u);
		assert.match(chinese.bundles.ash['sessions.design.componentsHelp'], /嵌套实例[\s\S]*撤销/u);
	} finally { resetNlsResolver(); }
});

test('Design resource controls bind modes, reject invalid values, create styles and preserve keyboard focus and saved references', async () => {
	using view = createView(); const editor = getCanvasEditor(view.domNode)!; const model = editor.workingCopy.model;
	pressCanvas(view, 'r'); const id = model.value.shapes[0].id;
	const button = (name: string): HTMLButtonElement => [...view.propertiesDomNode.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === name)!;
	const control = (key: string): HTMLElement => view.propertiesDomNode.querySelector<HTMLElement>(`[data-resource-control="${key}"]`)!;
	const input = (key: string): HTMLInputElement => control(key) as HTMLInputElement;
	const change = (key: string, value: string): void => {
		const field = control(key);
		if (field.getAttribute('role') === 'combobox') { chooseSelectBox(field, value); return; }
		field.focus(); (field as HTMLInputElement).value = value; field.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	};
	button('Create collection').click(); change('collectionName', 'Theme'); button('Add mode').click();
	const collection = model.value.resources!.collections[0]; const light = collection.defaultMode; const dark = collection.modes[1].id;
	change(`modeName:${dark}`, 'Dark'); button('Create variable').click(); change('variableName', 'Brand');
	const variable = model.value.resources!.variables[0].id;
	change(`value:${light}`, '#abcdef'); assert.equal(browser.window.document.activeElement?.getAttribute('data-resource-control'), `value:${light}`);
	const version = model.version; change(`value:${light}`, 'bad color'); assert.equal(model.version, version); assert.ok(input(`value:${light}`).validationMessage);
	change(`value:${light}`, '#abcdef'); change(`value:${dark}`, '#123456'); change('binding', 'Brand');
	assert.equal(model.value.shapes[0].fill, '#abcdef'); change(`mode:${collection.id}`, 'Dark'); assert.equal(model.value.shapes[0].fill, '#123456');
	button('Create style from selection').click(); assert.equal(model.value.resources!.styles.length, 1); assert.equal(model.value.resources!.styles[0].bindings?.fill, variable);
	assert.equal(control('binding').textContent, 'From style: Brand');
	change('binding', 'Literal value'); assert.equal(model.value.shapes[0].fill, '#123456'); assert.equal(model.value.shapes[0].styleBindings?.fill, undefined); editor.undo();
	assert.match(editor.getAccessibleContent(), /Brand/u);
	await editor.workingCopy.saveDocument(); const saved = await readSaved(); assert.equal(saved.shapes[0].id, id); assert.equal(saved.shapes[0].styleBindings?.fill, saved.resources!.styles[0].id);
	editor.undo(); assert.equal(model.value.resources!.styles.length, 0); editor.redo(); assert.equal(model.value.resources!.styles.length, 1);
});

test('Design system catalog copies folder data, retains bindings through profile changes and protects accepted documents', async () => {
	using fixture = new AutoSaveFixture();
	using systems = fixture.child.createInstance(DesignSystemService);
	fixture.child.registerInstance(IDesignSystemService, systems);
	const root = URI.file('/Studio');
	await fixture.files.createDirectory(root);
	const source = (value: string) => ({ version: 1, color: { tokens: [{ name: 'surface', value }] } });
	await fixture.files.writeFile({ resource: root.joinPathSegment('tokens.json'), content: JSON.stringify(source('#f80')) });
	await fixture.files.writeFile({ resource: root.joinPathSegment('README.md'), content: 'Use the warm surface.' });
	await fixture.files.writeFile({ resource: root.joinPathSegment('components.js'), content: 'never read' });
	const reads: string[] = [];
	fixture.beforeRead = async file => { reads.push(file.path); };
	const input = await readDesignSystemSource(fixture.files, root);
	assert.deepEqual(reads, ['/Studio/tokens.json', '/Studio/README.md']);
	const studio = await systems.save(input);
	const other = await systems.save({ name: 'Alphabet', tokens: source('#555') });
	await systems.setDefault(studio.library);
	await fixture.files.delete(root, 'error', 'recursive');
	using second = fixture.child.createInstance(DesignSystemService);
	const catalog = await second.load();
	assert.deepEqual(catalog.systems.map(item => item.library.name), ['Studio', 'Alphabet']);
	assert.equal(catalog.defaultId, studio.library.id);
	assert.equal(catalog.systems[0].library.guidance, input.guidance);
	using copy = fixture.createDocument();
	await copy.ready;
	const { DocumentCommands } = await import('../../contrib/canvas/common/commands/documentCommands.js');
	const { createDesignSystemFrame } = await import('../../contrib/design/common/designSystemFrame.js');
	const commands = new DocumentCommands(copy.model);
	const frame = createDesignSystemFrame(studio.library, studio.library.document.resources!)!;
	commands.resources.installDesignSystems([studio.library], frame);
	copy.model.undo();
	assert.equal(copy.model.value.resources?.libraries.length ?? 0, 0);
	assert.equal(copy.model.value.shapes.length, 0);
	copy.model.redo();
	const revised = await second.save({ ...input, name: 'Renamed', tokens: source('#248') }, studio.library);
	assert.equal(revised.library.id, studio.library.id);
	assert.notEqual(revised.library.version, studio.library.version);
	await assert.rejects(systems.remove(studio.library), /changed or was removed/);
	await copy.libraries.checkUpdate(studio.library.id);
	assert.equal(copy.model.value.shapes[0].fill, '#ff8800');
	copy.libraries.acceptUpdate(studio.library.id);
	assert.equal(copy.model.value.shapes[0].fill, '#224488');
	assert.equal(copy.model.value.resources?.libraries[0].name, 'Renamed');
	await systems.remove(revised.library);
	const remaining = await second.load(true);
	assert.equal(remaining.defaultId, undefined);
	assert.deepEqual(remaining.systems.map(item => item.library.id), [other.library.id]);
	const saved = copy.backup();
	assert.doesNotMatch(saved, /\/Studio|design-systems.json/);
	copy.restoreBackup(saved);
	assert.equal(copy.model.value.shapes[0].fill, '#224488');
	assert.equal(copy.model.value.resources?.libraries[0].guidance, input.guidance);
});

test('Design system archives carry only the manifest and notes and require a single unambiguous source', async () => {
	using fixture = new AutoSaveFixture();
	const { designSystemArchive } = await import('../../contrib/designSystem/browser/designSystemService.js');
	const { VSBuffer } = await import('../../../base/common/buffer.js');
	const { createZip } = await import('../../../base/common/zip.js');
	const { unzipFiles } = await import('../../../base/browser/zip.js');
	const tokens = { version: 1, color: { tokens: [{ name: 'paper', value: '#fef' }] } };
	const source = { name: 'Ridge', tokens, guidance: 'For covers.' };
	const archive = designSystemArchive(source);
	const signal = new AbortController().signal;
	const archiveFiles = await unzipFiles(archive.bytes, signal);
	assert.deepEqual([...archiveFiles.keys()], ['Ridge/tokens.json', 'Ridge/README.md']);
	assert.equal(designSystemArchive({ ...source, name: '../unsafe' }).filename, 'design-system.zip');
	const file = URI.file('/export.zip');
	const write = (bytes: Uint8Array) => fixture.files.writeFileBytes(file, bytes, { create: true, overwrite: true });
	await write(archive.bytes);
	assert.deepEqual(await readDesignSystemSource(fixture.files, file), source);
	const contents = VSBuffer.fromString(JSON.stringify(tokens));
	await write(createZip([{ path: 'A/tokens.json', contents }, { path: 'B/tokens.json', contents }]).buffer);
	await assert.rejects(readDesignSystemSource(fixture.files, file), /design system name/u);
	await write(createZip([{ path: 'tokens.json', contents }, { path: 'script.js', contents }]).buffer);
	assert.deepEqual(await readDesignSystemSource(fixture.files, file), { name: 'export', tokens });
});

test('Design system review shows guidance, usage and changes confined to the secondary theme', async () => {
	using fixture = new AutoSaveFixture();
	using systems = fixture.child.createInstance(DesignSystemService);
	fixture.child.registerInstance(IDesignSystemService, systems);
	using view = new DesignEditorFixture(fixture.child);
	const copy = view.editor.workingCopy;
	await copy.ready;
	const source = (guidance: string, usage: string, night: string) => ({
		name: 'Horizon', guidance,
		tokens: {
			version: 1, color: { themes: [{ id: 'day' }, { id: 'night' }], tokens: [{ name: 'ink', value: '#112233', usage }] },
			shadow: { tokens: [{ name: 'raised', value: { day: '0 4px 8px #0002', night } }] },
		},
	});
	const first = await systems.save(source('Use for covers.', 'Title only', 'none'));
	const { DocumentCommands } = await import('../../contrib/canvas/common/commands/documentCommands.js');
	new DocumentCommands(copy.model).resources.installDesignSystems([first.library]);
	const second = await systems.save(source('Use for articles.', 'All headings', '0 4px 12px #0008'), first.library);
	await copy.libraries.checkUpdate(first.library.id);
	const changes = [...view.propertiesDomNode.querySelectorAll('.ash-design-resource-change')].map(node => node.textContent);
	assert.equal(changes.length, 3);
	assert.ok(changes.some(text => /Use for covers\.[\s\S]*Use for articles\./u.test(text)));
	assert.ok(changes.some(text => /Title only[\s\S]*All headings/u.test(text)));
	assert.ok(changes.some(text => /night: none[\s\S]*night: 0px 4px 12px/u.test(text)));
	assert.equal(copy.model.value.resources?.libraries[0].version, first.library.version);
	copy.libraries.acceptUpdate(first.library.id);
	assert.equal(copy.model.value.resources?.libraries[0].version, second.library.version);
	copy.model.undo();
	assert.equal(copy.model.value.resources?.libraries[0].guidance, first.library.guidance);
});

test('Design system writes reject aborted or invalid drafts and concurrent profile edits', async () => {
	using fixture = new AutoSaveFixture();
	using first = fixture.child.createInstance(DesignSystemService);
	using second = fixture.child.createInstance(DesignSystemService);
	const tokens = { version: 1, spacing: { tokens: [{ name: 'inset', value: '20px' }] } };
	const source = { name: 'System', tokens };
	const saved = await first.save(source);
	tokens.spacing.tokens[0].value = '64px';
	assert.deepEqual(saved.source.tokens, { version: 1, spacing: { tokens: [{ name: 'inset', value: '20px' }] } });
	assert.ok(Object.isFrozen(saved.source.tokens) && Object.isFrozen(saved.library.document.resources?.variables[0].values));
	const stop = new AbortController();
	stop.abort();
	await assert.rejects(second.save(source, undefined, stop.signal));
	await assert.rejects(second.save({ name: 'Broken', tokens: {} }, saved.library));
	const gate = new DeferredPromise<void>();
	const entered = new DeferredPromise<void>();
	fixture.beforeWrite = async resource => {
		if (resource.path.endsWith('design-systems.json')) {
			fixture.beforeWrite = undefined;
			await entered.complete();
			await gate.p;
		}
	};
	const replace = first.save({ ...source, name: 'Obsolete' }, saved.library);
	await entered.p;
	await second.save({ ...source, name: 'Current' }, saved.library);
	await gate.complete();
	await assert.rejects(replace, /changed/);
	assert.deepEqual((await first.load(true)).systems.map(item => item.library.name), ['Current']);
});

for (const kind of ['design', 'slides'] as const) test('Design system grants create and edit bound ' + kind + ' layers without exposing the catalog', async () => {
	using fixture = new AutoSaveFixture();
	const { artifactDraftProvider } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	const { IDesignSystemContextService } = await import('../../contrib/designSystem/common/designSystem.js');
	const { DesignSystemContextService } = await import('../../contrib/designSystem/browser/designSystemContext.js');
	const { IDesignSystemTools } = await import('../../services/artifact/common/artifactHost.js');
	const { DesignSystemTools } = await import('../../contrib/design/browser/designSystemTools.js');
	using profiles = fixture.child.createInstance(DesignSystemService);
	fixture.child.registerInstance(IDesignSystemService, profiles);
	using context = fixture.child.createInstance(DesignSystemContextService);
	fixture.child.registerInstance(IDesignSystemContextService, context);
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	fixture.child.registerInstance(IDesignSystemTools, fixture.child.createInstance(DesignSystemTools));
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const target = { sessionId: 'design-session', threadId: 'design-thread', kind };
	const tokens = {
		version: 1, color: {
			themes: [{ id: 'day' }, { id: 'night' }], tokens: [
				{ name: 'ink', value: { day: '#123', night: '#fff' } }, { name: 'title', value: '{ink}' },
				...Array.from({ length: 39 }, (_, index) => ({ name: 'token' + index, value: '#123456' })),
			]
		},
		type: { groups: [{ styles: [{ name: 'heading', fontSize: 36, fontWeight: 600 }] }] },
		size: { tokens: [{ name: 'column', value: { day: '320px', night: '280px' }, usage: 'Article width' }] },
		shadow: { tokens: [{ name: 'raised', value: { day: '0 2px 4px #0002, 0 4px 8px -2px #00336666', night: 'none' } }] },
	};
	const shared = await profiles.save({ name: 'Ocean', tokens, guidance: 'Use headings sparingly.' });
	const privateSystem = await profiles.save({ name: 'Confidential', tokens });
	await profiles.setDefault(privateSystem.library);
	const system = shared.library.id;
	const draft = { kind, draftId: 'draft' };
	context.select(draft, [system]);
	const prepare = context.capture(draft);
	context.select(draft, []);
	await profiles.remove(shared.library);
	const designSystemGrant = await prepare(target.sessionId, target.threadId, signal);
	assert.ok(designSystemGrant);
	assert.deepEqual(context.choice(target), [system]);
	await assert.rejects(context.capture(target)(target.sessionId, target.threadId), /unavailable/u);
	const caller = { ...target, turnId: 'new', artifact: { type: 'create', kind, designSystemGrant } as const };
	const list = { type: 'listDesignSystems' as const, offset: 0 };
	const page = await tools.designSystems(caller, list, signal) as { systems: { variables: { values: unknown; }[]; guidance: string; }[]; nextOffset: number; };
	assert.equal(page.nextOffset, 40);
	assert.equal(page.systems.length, 1);
	assert.deepEqual(page.systems[0].variables[1].values, { day: '#112233', night: '#ffffff' });
	assert.equal(page.systems[0].guidance, shared.source.guidance);
	assert.doesNotMatch(JSON.stringify(page), /Confidential|ash-design-system|file:\//u);
	const rest = await tools.designSystems(caller, { ...list, offset: page.nextOffset }, signal);
	assert.match(JSON.stringify(rest), /heading/u);
	assert.match(JSON.stringify(rest), /Article width/u);
	assert.match(JSON.stringify(rest), /raised/u);
	assert.doesNotMatch(JSON.stringify(rest), /sparingly/u);
	for (const bad of [{ turnId: 'other' }, { threadId: 'other' }, { sessionId: 'other' }, { artifact: { ...caller.artifact, designSystemGrant: generateUuid() } }]) {
		await assert.rejects(tools.designSystems({ ...caller, ...bad }, list, signal), /unavailable/u);
	}
	const bounds = { x: 0, y: 0, width: 400, height: 200 };
	const parent = generateUuid(), id = generateUuid();
	const created = await fixture.child.invokeFunction(artifactDraftProvider(kind).create, {
		type: 'canvas', edits: [
			{ type: 'add', id: parent, parent: null, shape: { kind: 'frame', bounds, fill: '#ffffff', clip: true } },
			{ type: 'add', id, parent, shape: { kind: 'text', bounds, text: 'Hello', font: 16, fill: '#000000' } },
			{ type: 'bindDesign', id: parent, system, mode: 'night' },
			{ type: 'bindDesign', id, system, color: 'title', style: 'heading', effect: 'raised', measurement: { property: 'width', token: 'column' } },
		],
	}, 'Ocean board', caller);
	using ref = await canvases.acquire(created.resource);
	const document = ref!.object;
	assert.equal(document.model.value.resources?.libraries.length, 1);
	assert.equal(document.model.value.resources?.libraries[0].id, system);
	const heading = () => {
		const frame = document.model.value.shapes[0];
		assert.ok(frame.kind === 'frame' && frame.children[0].kind === 'text');
		return frame.children[0];
	};
	assert.equal(heading().fill, '#ffffff');
	assert.equal(heading().fontSize, 36);
	assert.equal(heading().width, 280);
	assert.deepEqual(heading().effects, []);
	assert.ok(heading().styleBindings?.text && heading().bindings?.fill);
	const bindingId = generateUuid();
	await saveArtifactSessionBinding(fixture.storage, { ...target, resource: created.resource, bindingId });
	const bound = { ...target, turnId: 'edit', artifact: { type: 'bound', kind, bindingId, origin: 'chat' } as const };
	assert.deepEqual(await tools.designSystems(bound, list, signal), page);
	await assert.rejects(tools.designSystems({ ...bound, artifact: { ...bound.artifact, origin: 'code' } }, list, signal));
	await assert.rejects(tools.designSystems({ ...bound, artifact: { ...bound.artifact, bindingId: 'old' } }, list, signal));
	const read = () => tools.execute(bound, { type: 'readBoundArtifact' }, signal) as Promise<{ revision: string; content: string; }>;
	const initial = await read();
	assert.doesNotMatch(initial.content, /ash-design-system|sparingly/u);
	const edit = (color: string, revision = initial.revision) => tools.execute(bound, {
		type: 'editBoundCanvas', revision, edits: [{ type: 'bindDesign', id, system, mode: 'day', color }],
	}, signal);
	const before = document.model.value;
	await assert.rejects(edit('unknown'), /enabled design system/u);
	await assert.rejects(tools.execute(bound, {
		type: 'editBoundCanvas', revision: initial.revision, edits: [
			{ type: 'bindDesign', id: parent, system, mode: 'day' },
			{ type: 'bindDesign', id: parent, system, measurement: { property: 'paddingLeft', token: 'column' } },
		],
	}, signal), /auto layout frame/u);
	assert.equal(document.model.value, before);
	await edit('ink');
	assert.equal(heading().fill, '#112233');
	assert.equal(heading().fontSize, 36);
	assert.equal(heading().width, 320);
	const shadow = heading().effects;
	assert.ok(Array.isArray(shadow) && shadow.length === 2 && shadow[1].spread === -2);
	const restored = parseCanvasDocument(serializeCanvasDocument(document.model.value));
	assert.deepEqual(restored.resources, document.model.value.resources);
	await assert.rejects(edit('ink'), /changed/u);
	await tools.execute(bound, {
		type: 'editBoundCanvas', revision: (await read()).revision, edits: [
			{ type: 'update', id, fields: { width: 200 } },
		]
	}, signal);
	assert.equal(heading().width, 200);
	assert.equal(heading().bindings?.width, undefined);
	assert.ok(heading().bindings?.fill && heading().styleBindings?.effect && heading().styleBindings?.text);
	document.model.undo();
	assert.equal(heading().width, 320);
	document.model.undo();
	assert.equal(heading().fill, '#ffffff');
	new DocumentCommands(document.model).resources.setLibraryEnabled(system, false);
	assert.deepEqual(await tools.designSystems(bound, list, signal), { systems: [], nextOffset: null });
	const disabled = await read();
	assert.doesNotMatch(disabled.content, /"Ocean"|sparingly/u);
	await assert.rejects(edit('ink', disabled.revision), /enabled design system/u);
});

test('Design system imports stage changes, preserve accepted tokens offline and ignore abandoned pickers', async () => {
	using fixture = new AutoSaveFixture();
	const resource = URI.file('/Studio/tokens.json');
	await fixture.files.createDirectory(dirname(resource));
	const put = async (value: string) => {
		await fixture.files.writeFile({ resource, content: JSON.stringify({ version: 1, color: { tokens: [{ name: 'surface', value }] } }) });
	};
	await put('#123456');
	using child = fixture.child.createChild();
	child.registerInstance(IFileDialogService, { ...fixture.child.get(IFileDialogService), showOpenDialog: async () => [resource] });
	using view = new ArtifactFixture(child);
	view.openMode(CanvasWorkspaceId.Design);
	const editor = view.editors.activeEditor.get()!;
	const copy = editor.workingCopy;
	await copy.ready;
	const initial = copy.model.value;
	fixture.beforeRead = async file => { if (file.toString() === resource.toString()) view.showHome(); };
	const completed = new DeferredPromise<void>();
	const listener = copy.onDidChange(() => { if (!copy.isBusy) void completed.complete(); });
	view.click('Import design system');
	await completed.p;
	listener.dispose();
	assert.equal(view.editors.activeEditor.get(), undefined);
	assert.equal(copy.model.value, initial);
	fixture.beforeRead = undefined;
	view.openMode(CanvasWorkspaceId.Design);
	await copy.libraries.add();
	const library = copy.model.value.resources!.libraries[0];
	assert.equal(library.name, 'Studio');
	view.click('Studio');
	const surface = () => copy.model.value.shapes[0].fill;
	assert.equal(surface(), '#123456');
	await put('#fedcba');
	await copy.libraries.checkUpdate(library.id);
	assert.ok(copy.libraries.getUpdate(library));
	assert.equal(surface(), '#123456');
	copy.libraries.acceptUpdate(library.id);
	assert.equal(surface(), '#fedcba');
	copy.model.undo();
	assert.equal(surface(), '#123456');
	copy.model.redo();
	const saved = copy.backup();
	fixture.beforeRead = async file => { assert.notEqual(file.toString(), resource.toString()); };
	copy.restoreBackup(saved);
	assert.equal(surface(), '#fedcba');
	assert.equal(copy.libraries.getUpdate(library), undefined);
});

test('Design library files publish media and review updates before changing consumers, preserving overrides and undo', async () => {
	errors = [];
	// Publication and both autosaved drafts must retain distinct contents and revisions.
	using fixture = new AutoSaveFixture();
	const publisher = fixture.createDocument();
	const readPublication = async () => (await fixture.files.readFile(fixture.copyResource)).content;
	const { DocumentCommands } = await import('../../contrib/canvas/common/commands/documentCommands.js');
	const author = new DocumentCommands(publisher.model);
	const label: CanvasShape = { id: generateUuid(), kind: 'text', text: 'Initial', fontSize: 16, x: 0, y: 0, width: 100, height: 24, fill: '#123456', rotation: 0 };
	const bytes = new Uint8Array([137, 80, 78, 71]); const sha256 = createHash('sha256').update(bytes).digest('hex');
	const assetId = generateUuid(); const versionId = generateUuid();
	const picture: CanvasShape = { id: generateUuid(), kind: 'image', assetId, assetVersionId: versionId, x: 110, y: 0, width: 20, height: 20, rotation: 0, fill: '#ffffff', crop: { x: 0, y: 0, width: 1, height: 1 } };
	const main: CanvasShape = { id: generateUuid(), kind: 'frame', name: 'Button', x: 0, y: 0, width: 140, height: 40, rotation: 0, fill: '#ffffff', clip: false, children: [label, picture], component: { kind: 'main' } };
	publisher.restoreBackup(JSON.stringify({ manifest: serializeCanvasDocument(documentFromShapes([main], undefined, [{ id: assetId, name: 'Icon', versions: [{ id: versionId, sha256, path: `assets/${sha256}`, mediaType: 'image/png', width: 20, height: 20 }] }])), media: { [sha256]: Buffer.from(bytes).toString('base64') } }));
	author.insertShape({ ...label, id: generateUuid(), text: 'Unpublished notes', x: 1000 });
	await publisher.libraries.publish(); const initialPublication = await readPublication();
	assert.equal(JSON.parse(initialPublication).kind, 'ash-design-library');
	assert.equal(JSON.stringify(JSON.parse(initialPublication).document).includes('Unpublished notes'), false);
	using view = new DesignEditorFixture(fixture.child); const consumer = view.editor.workingCopy; const commands = new DocumentCommands(consumer.model);
	await consumer.libraries.add(); assert.equal(consumer.model.value.resources!.libraries.length, 1);
	const id = commands.components.createInstance(main.id)!; const current = () => consumer.model.value.shapes[0] as Extract<CanvasShape, { kind: 'frame'; }>;
	const child = current().children[0]; assert.equal(current().instance!.componentId, main.id);
	commands.updateShape({ ...child, kind: 'text', text: 'My label', fontSize: 16 });
	author.updateShape({ ...label, text: 'Published', fill: '#ff0000' }); await publisher.libraries.publish();
	assert.notEqual(await readPublication(), initialPublication); await consumer.libraries.checkUpdate(publisher.model.value.documentId);
	assert.equal(current().children[0].fill, '#123456'); assert.ok(consumer.libraries.getUpdate(consumer.model.value.resources!.libraries[0]));
	assert.match(view.propertiesDomNode.textContent!, /Review the published changes/u);
	const accept = [...view.propertiesDomNode.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.startsWith('Accept update:'))!; accept.click();
	assert.equal(current().children[0].fill, '#ff0000'); assert.equal((current().children[0] as Extract<CanvasShape, { kind: 'text'; }>).text, 'My label');
	consumer.model.undo(); assert.equal(current().children[0].fill, '#123456'); consumer.model.redo();
	assert.equal(await consumer.flushAutoSave(), true);
	assert.equal(await consumer.saveDocument(), true);
	const saved = (await readPackage(fixture.files, consumer.savedResource!));
	assert.deepEqual(saved, consumer.model.value);
	assert.equal(saved.resources!.libraries[0].document.shapes[0].id, main.id);
	assert.deepEqual(consumer.readMedia(saved.assets[0].versions[0]), bytes); assert.deepEqual(errors, []);
});

test('Failed media edits roll back staged bytes and retain existing content', () => {
	using fixture = new ArtifactFixture();
	fixture.openMode(CanvasWorkspaceId.Design);
	const copy = fixture.editors.activeEditor.get()!.workingCopy;
	const source = (sha256: string) => ({ sha256, mediaType: 'video/mp4' as const, path: 'assets/' + sha256 });
	const saved = source('a'.repeat(64)), staged = source('b'.repeat(64));
	const bytes = Uint8Array.of(1);
	copy.installMedia(new Map([[saved.sha256, bytes]]));
	const media = new Map([[saved.sha256, Uint8Array.of(2)], [staged.sha256, Uint8Array.of(3)]]);
	assert.throws(() => copy.applyWithMedia(media, () => {
		assert.equal(copy.readMedia(staged), media.get(staged.sha256));
		throw new Error('Rejected edit');
	}), /Rejected edit/u);
	assert.equal(copy.readMedia(saved), bytes);
	assert.throws(() => copy.readMedia(staged), /Media data is missing/u);
});

test('Design library imports reject corrupt media without changing the active document', async () => {
	errors = [];
	using view = createView(); const controller = view.editor.workingCopy; pressCanvas(view, 'r'); const before = serializeCanvasDocument(controller.model.value);
	const assetId = generateUuid(); const versionId = generateUuid(); const hash = '0'.repeat(64);
	const snapshot = documentFromShapes([], undefined, [{ id: assetId, name: 'Corrupt', versions: [{ id: versionId, sha256: hash, path: `assets/${hash}`, mediaType: 'image/png', width: 10, height: 10 }] }]);
	fileContent = JSON.stringify({ kind: 'ash-design-library', name: 'Broken', document: JSON.parse(serializeCanvasDocument(snapshot)), media: { [hash]: 'YWJj' } });
	await controller.libraries.add(); assert.equal(serializeCanvasDocument(controller.model.value), before); assert.deepEqual(errors, ['Could not update the design library.']); errors = [];
});

test('Design text, effect and layout guide styles render safely and artwork exports omit guides', async () => {
	using view = createView(); const controller = view.editor.workingCopy;
	const label: CanvasShape = { id: generateUuid(), kind: 'text', x: 0, y: 0, width: 100, height: 80, rotation: 0, fill: '#abcdef', text: 'First\nSecond', fontSize: 20, fontFamily: 'serif', fontWeight: 700, lineHeight: 30, letterSpacing: 2, effects: { x: 0, y: 4, blur: 8, color: '#00000080' } };
	controller.model.applyEdit([{ id: generateUuid(), kind: 'frame', x: 0, y: 0, width: 200, height: 100, rotation: 0, fill: '#ffffff', clip: false, children: [label], layoutGuide: { size: 8, color: '#ff000040' } }]);
	const text = view.domNode.querySelector<HTMLElement>('[data-artifact-canvas-text]')!; assert.equal(text.style.fontFamily, 'serif'); assert.equal(text.style.fontWeight, '700'); assert.equal((text.children[1] as HTMLElement).style.lineHeight, '30px'); assert.ok(view.domNode.querySelector('[data-layout-guide]'));
	const { exportCanvasSvg } = await import('../../contrib/canvas/browser/export/canvasSvgExport.js'); const svg = exportCanvasSvg(controller.model.value); assert.ok(!svg.includes('data-layout-guide')); assert.match(svg, /drop-shadow/u); assert.match(svg, /letter-spacing: 2px/u);
});

test('Chinese Design resource controls and accessibility help use translated names', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView(); pressCanvas(view, 'r');
		assert.match(view.propertiesDomNode.textContent!, /设计资源/u); assert.match(view.propertiesDomNode.textContent!, /发布组件库/u);
		const button = [...view.propertiesDomNode.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '创建集合')!; button.click();
		assert.ok(view.propertiesDomNode.querySelector('input[aria-label="集合名称"]'));
		assert.ok(view.propertiesDomNode.querySelector('[role="combobox"][aria-label="变量类型"]'));
		assert.match(chinese.bundles.ash['sessions.design.resourcesHelp'], /接受更新.*保留实例覆盖/u);
	} finally { resetNlsResolver(); }
});

function interactionScreens(): { home: Extract<CanvasShape, { kind: 'frame'; }>; detail: Extract<CanvasShape, { kind: 'frame'; }>; dialog: Extract<CanvasShape, { kind: 'frame'; }>; } {
	const frame = (name: string): Extract<CanvasShape, { kind: 'frame'; }> => ({ id: generateUuid(), kind: 'frame', name, x: 0, y: 0, width: 390, height: 844, rotation: 0, fill: '#ffffff', clip: true, children: [] });
	return { home: frame('Home'), detail: frame('Detail'), dialog: { ...frame('Dialog'), width: 160, height: 100 } };
}

test('Header preview actions stay with their originating pane when two panes share a design', async () => {
	using first = new ArtifactFixture();
	using second = new ArtifactFixture();
	const copy = first.copies.getDocument(CanvasWorkspaceId.Design);
	const { home, detail } = interactionScreens();
	copy.model.replace(documentFromShapes([home, detail]));
	first.showDocument(copy);
	second.showDocument(copy);
	const left = first.editors.activeEditor.get()!;
	const right = second.editors.activeEditor.get()!;
	left.selectShape(home.id);
	right.selectShape(detail.id);
	const preview = (editor: typeof left) => editor.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!;
	const play = (fixture: ArtifactFixture) => {
		assert.ok(fixture.page instanceof CanvasWorkspaceHost);
		const button = fixture.page.editorToolbarElement.querySelector<HTMLButtonElement>('button[aria-label="Play"]');
		assert.ok(button && !button.disabled);
		button.click();
	};
	right.focus();
	play(first);
	assert.equal(preview(left).hidden, false, 'first pane');
	assert.equal(preview(left).querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!.dataset.screenId, home.id);
	assert.equal(preview(right).hidden, true);
	preview(left).dispatchEvent(keyDown('Escape', { bubbles: true }));

	first.click('Choose artboard to play');
	const choice = contextMenu!.getActions().find(action => action.label === 'Detail')!;
	first.showHome();
	right.focus();
	await choice.run();
	await second.runCommand('sessions.artifacts.design.play', left);
	assert.equal(preview(left).hidden, true);
	assert.equal(preview(right).hidden, true);
	play(second);
	assert.equal(preview(right).hidden, false, 'second pane');
	assert.equal(preview(right).querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!.dataset.screenId, detail.id);
});

test('Design plays an interactive frame in place without changing the selection or document', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	using view = createView();
	const { editor } = view;
	const { model } = editor.workingCopy;
	const { home, detail, dialog } = interactionScreens();
	const hotspot: CanvasShape = {
		...dialog, id: generateUuid(), name: 'Continue', interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'navigate', destination: detail.id, transition: defaultInteractionTransition }] }],
	};
	model.replace(documentFromShapes([
		{ ...home, x: 40, y: 80, children: [hotspot] },
		{ ...detail, x: 500, y: 80, children: [{ ...hotspot, id: generateUuid(), visible: false }] },
		{ ...dialog, visible: false, flowStart: 'Hidden' },
	]));
	assert.equal(CommandsRegistry.hasCommand('sessions.artifacts.open.prototype'), false);
	assert.equal(SessionsViewRegistry.getViewContainer('workbench.sessions.auxiliaryBar.prototypeProperties'), undefined);
	assert.equal(view.propertiesDomNode.querySelector<HTMLDetailsElement>('.ash-interaction-properties')!.open, false);
	editor.selectShape(detail.id);
	const version = model.version;
	const buttons = () => [...view.domNode.querySelectorAll<HTMLButtonElement>('.ash-artboard-play-buttons button')];
	assert.deepEqual(buttons().map(button => button.ariaLabel), ['Play Home on canvas']);
	const [play] = buttons();
	play.focus();
	play.click();
	const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!;
	const scene = preview.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!;
	assert.equal(scene.dataset.screenId, home.id);
	assert.equal(scene.style.left, '40px');
	assert.equal(scene.style.top, '80px');
	scene.querySelector('[role="button"]')!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
	assert.equal(scene.dataset.screenId, detail.id);
	preview.querySelector<HTMLButtonElement>('[aria-label="Restart flow"]')!.click();
	assert.equal(scene.dataset.screenId, home.id);
	preview.dispatchEvent(keyDown('Escape', { bubbles: true }));
	assert.equal(browser.window.document.activeElement, play);
	assert.deepEqual([...editor.selection.ids], [detail.id]);
	assert.equal(model.version, version);
	play.click();
	editor.setMode(CanvasEditorMode.Draw);
	assert.equal(preview.hidden, true);
	assert.equal(buttons().length, 0);
	editor.setMode(CanvasEditorMode.Design);
	buttons()[0].click();
	model.replace(documentFromShapes([]));
	assert.equal(preview.hidden, true);
	assert.equal(buttons().length, 0);
});

test('Editing interactions and transitions supports saving, undo and keyboard focus', async () => {
	using view = createView(); const editor = view.editor; const controller = view.editor.workingCopy; const { home, detail } = interactionScreens();
	controller.model.replace(documentFromShapes([home, detail])); editor.selectShape(home.id);
	const root = view.propertiesDomNode.querySelector<HTMLDetailsElement>('.ash-interaction-properties')!; root.open = true;
	const click = (name: string): void => { const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === name); assert.ok(button, name); button.click(); };
	const change = (name: string, value: string): void => {
		const field = root.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
		if (field.getAttribute('role') === 'combobox') { chooseSelectBox(field, value); return; }
		field.focus(); (field as HTMLInputElement).value = value; field.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	};
	click('Add interaction'); assert.equal(controller.model.value.shapes[0].flowStart, 'Flow 1');
	change('Transition', 'Smart animate'); change('Duration (ms)', '450'); change('Easing', 'Ease in and out');
	assert.equal(browser.window.document.activeElement?.getAttribute('aria-label'), 'Easing');
	assert.deepEqual(controller.model.value.shapes[0].interactions![0].actions[0].transition, { type: 'smart', duration: 450, easing: 'easeInOut', direction: 'left' });
	editor.undo(); assert.equal(controller.model.value.shapes[0].interactions![0].actions[0].transition.easing, 'easeOut'); editor.redo();
	await controller.saveDocument(); assert.deepEqual(await readSaved(), controller.model.value);
	click('Remove interaction'); assert.equal(controller.model.value.shapes[0].interactions?.length, 0); editor.undo();
	assert.equal(controller.model.value.shapes[0].interactions?.length, 1);
});

test('Interaction preview follows hotspot branches, overlay dismissal and Back, leaving the saved document unchanged', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	using view = createView(); const editor = view.editor; const model = view.editor.workingCopy.model; const { home, detail, dialog } = interactionScreens();
	const wire = (action: 'navigate' | 'overlay' | 'close', destination?: string) => ({ id: generateUuid(), trigger: 'click' as const, actions: [{ action, destination, transition: defaultInteractionTransition }] });
	model.replace(documentFromShapes([{ ...home, interactions: [wire('navigate', detail.id)] }, { ...detail, interactions: [wire('overlay', dialog.id)] }, { ...dialog, interactions: [wire('close')] }]));
	editor.selectShape(home.id); editor.focus(); const version = model.version; const saved = serializeCanvasDocument(model.value);
	editor.getContribution(InteractionEditor)!.showPreview();
	const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!;
	const scene = preview.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!;
	const activate = (id: string): void => { const button = scene.querySelector<SVGElement>(`[data-shape-id="${id}"]`)!; assert.equal(button.getAttribute('role'), 'button'); assert.equal(button.closest('[aria-hidden="true"]'), null); button.dispatchEvent(keyDown('Enter', { bubbles: true })); };
	activate(home.id); assert.equal(scene.dataset.screenId, detail.id);
	activate(detail.id); assert.equal(scene.dataset.screenId, dialog.id);
	assert.match(editor.getAccessibleContent(), /Current screen: Dialog/u);
	preview.dispatchEvent(keyDown('Escape', { bubbles: true }));
	assert.equal(scene.dataset.screenId, detail.id); assert.equal(preview.hidden, false);
	const back = [...preview.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Back')!; back.click(); assert.equal(scene.dataset.screenId, home.id);
	preview.dispatchEvent(keyDown('Escape', { bubbles: true }));
	assert.equal(preview.hidden, true); assert.equal(browser.window.document.activeElement, editor.domNode);
	assert.equal(model.version, version); assert.equal(serializeCanvasDocument(model.value), saved);
});

test('Interaction hover and press restore temporary navigation while mouse enter is permanent', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	for (const trigger of ['hover', 'press', 'enter'] as const) {
		using view = createView(); const editor = view.editor; const { home, detail } = interactionScreens();
		editor.workingCopy.model.replace(documentFromShapes([{ ...home, interactions: [{ id: generateUuid(), trigger, actions: [{ action: 'navigate', destination: detail.id, transition: defaultInteractionTransition }] }] }, detail]));
		editor.selectShape(home.id); editor.getContribution(InteractionEditor)!.showPreview();
		const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!; const scene = preview.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!;
		scene.querySelector(`[data-shape-id="${home.id}"]`)!.dispatchEvent(new browser.window.MouseEvent(trigger === 'press' ? 'pointerdown' : 'pointerover', { bubbles: true, button: 0 }));
		assert.equal(scene.dataset.screenId, detail.id);
		if (trigger === 'press') { browser.window.document.dispatchEvent(new browser.window.MouseEvent('pointerup', { bubbles: true })); } else { preview.dispatchEvent(new browser.window.MouseEvent('pointerleave')); }
		assert.equal(scene.dataset.screenId, trigger === 'enter' ? detail.id : home.id);
	}
});

test('Interaction preview cancels delayed transitions when hidden and renders animation frames without edits', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	using view = createView(); const editor = view.editor; const { home, detail } = interactionScreens();
	const callbacks = new Map<number, FrameRequestCallback>(); let next = 0;
	const previousRequest = browser.window.requestAnimationFrame, previousCancel = browser.window.cancelAnimationFrame;
	browser.window.requestAnimationFrame = callback => { callbacks.set(++next, callback); return next; };
	browser.window.cancelAnimationFrame = id => { callbacks.delete(id); };
	try {
		editor.workingCopy.model.replace(documentFromShapes([{ ...home, interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'navigate', destination: detail.id, transition: { ...defaultInteractionTransition, type: 'dissolve', duration: 1000, easing: 'linear' } }] }] }, detail]));
		editor.selectShape(home.id); const version = editor.workingCopy.model.version; editor.getContribution(InteractionEditor)!.showPreview();
		const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!;
		preview.querySelector(`[data-shape-id="${home.id}"]`)!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
		assert.equal(callbacks.size, 1); const [id, tick] = [...callbacks][0]; callbacks.delete(id); tick(browser.window.performance.now() + 500);
		assert.equal(preview.querySelectorAll('.ash-interaction-preview-scene > g').length, 2);
		const opacity = Number(preview.querySelector('.ash-interaction-preview-scene > g')!.getAttribute('opacity')); assert.ok(opacity > 0.4 && opacity < 0.6);
		editor.setVisible(false); assert.equal(callbacks.size, 0); assert.equal(preview.hidden, true); assert.equal(editor.workingCopy.model.version, version);
	} finally { browser.window.requestAnimationFrame = previousRequest; browser.window.cancelAnimationFrame = previousCancel; }
	const timers = new Map<number, () => void>(); const previousSet = browser.window.setTimeout, previousClear = browser.window.clearTimeout;
	browser.window.setTimeout = ((handler: TimerHandler) => { assert.equal(typeof handler, 'function'); timers.set(++next, handler as () => void); return next; }) as typeof browser.window.setTimeout;
	browser.window.clearTimeout = id => { timers.delete(id!); };
	try {
		editor.workingCopy.model.replace(documentFromShapes([{ ...home, interactions: [{ id: generateUuid(), trigger: 'delay', delay: 800, actions: [{ action: 'navigate', destination: detail.id, transition: defaultInteractionTransition }] }] }, detail]));
		await editor.workingCopy.flushAutoSave();
		editor.selectShape(home.id); editor.getContribution(InteractionEditor)!.showPreview(); assert.equal(timers.size, 1);
		const fire = [...timers.values()][0]; fire(); assert.equal(view.domNode.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!.dataset.screenId, detail.id);
		editor.setVisible(false); assert.equal(timers.size, 0);
		editor.getContribution(InteractionEditor)!.showPreview(); assert.equal(timers.size, 1); editor.setVisible(false); assert.equal(timers.size, 0);
	} finally { browser.window.setTimeout = previousSet; browser.window.clearTimeout = previousClear; }
});

test('Chinese interaction properties, triggers and accessible descriptions use translated names', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView(); const { home, detail } = interactionScreens(); view.editor.workingCopy.model.replace(documentFromShapes([home, detail])); view.editor.selectShape(home.id);
		const root = view.propertiesDomNode.querySelector('.ash-interaction-properties')!;
		assert.equal(root.querySelector('summary')!.textContent, '交互');
		assert.ok([...root.querySelectorAll('button')].some(button => button.textContent === '播放预览'));
		[...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '添加交互')!.click();
		assert.ok(root.querySelector('[role="combobox"][aria-label="触发器"]')); assert.ok(root.querySelector('[role="combobox"][aria-label="过渡"]'));
		assert.match(view.editor.getAccessibleContent(), /点击／轻触时.*跳转至/u);
		const play = view.domNode.querySelector<HTMLButtonElement>('[aria-label="在画布上播放“Home”"]');
		assert.ok(play);
		play.click();
		assert.ok(view.domNode.querySelector('[aria-label="停止播放"]'));
		assert.match(chinese.bundles.ash['sessions.design.interactions.help'], /智能动画.*未匹配图层溶解/u);
	} finally { resetNlsResolver(); }
});

test('Interaction key, pointer and link triggers use the preview and repeated preview opens restore canvas input', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	for (const trigger of ['key', 'drag', 'down', 'up', 'leave'] as const) {
		using view = createView(); const editor = view.editor; const { home, detail } = interactionScreens();
		editor.workingCopy.model.replace(documentFromShapes([{ ...home, interactions: [{ id: generateUuid(), trigger, key: 'k', actions: [{ action: 'navigate', destination: detail.id, transition: defaultInteractionTransition }] }] }, detail]));
		editor.selectShape(home.id); editor.getContribution(InteractionEditor)!.showPreview(); editor.getContribution(InteractionEditor)!.showPreview();
		const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!; const scene = preview.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!; const hotspot = scene.querySelector(`[data-shape-id="${home.id}"]`)!;
		if (trigger === 'key') { preview.dispatchEvent(keyDown('k', { bubbles: true })); }
		else if (trigger === 'drag') { hotspot.dispatchEvent(new browser.window.MouseEvent('pointerdown', { button: 0, clientX: 1, clientY: 1, bubbles: true })); preview.dispatchEvent(new browser.window.MouseEvent('pointermove', { clientX: 30, clientY: 1, bubbles: true })); }
		else { hotspot.dispatchEvent(new browser.window.MouseEvent(trigger === 'down' ? 'pointerdown' : trigger === 'up' ? 'pointerup' : 'pointerout', { button: 0, bubbles: true })); }
		assert.equal(scene.dataset.screenId, detail.id, trigger);
		preview.dispatchEvent(keyDown('Escape', { bubbles: true }));
		assert.equal(!!view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!.inert, false);
	}
	using view = createView(); const { home } = interactionScreens();
	view.editor.workingCopy.model.replace(documentFromShapes([{ ...home, interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'url', url: 'https://example.com/interaction', transition: defaultInteractionTransition }] }] }]));
	view.editor.getContribution(InteractionEditor)!.showPreview();
	const count = openedInteractionLinks.length;
	view.domNode.querySelector(`.ash-interaction-preview [data-shape-id="${home.id}"]`)!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
	assert.deepEqual(openedInteractionLinks.slice(count), ['https://example.com/interaction']);
});

test('Change to authoring and preview preserve editable component instances', async () => {
	const { DocumentCommands } = await import('../../contrib/canvas/common/commands/documentCommands.js');
	using view = createView(); const editor = view.editor; const model = view.editor.workingCopy.model; const commands = new DocumentCommands(model); const { home } = interactionScreens();
	const main: Extract<CanvasShape, { kind: 'frame'; }> = { ...home, name: 'Button', component: { kind: 'main' }, width: 120, height: 40 };
	model.replace(documentFromShapes([main])); const variant = commands.components.addVariant(main.id)!;
	commands.updateShape({ ...model.value.shapes.flatMap(shape => shape.kind === 'frame' ? shape.children : []).find(shape => shape.id === variant)!, fill: '#ff0000' });
	editor.selectShape(main.id);
	const properties = view.propertiesDomNode.querySelector('.ash-interaction-properties')!;
	[...properties.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Add interaction')!.click();
	assert.equal(properties.querySelector<HTMLElement>('[role="combobox"][aria-label="Action"]')!.textContent, 'Change to');
	const instanceId = commands.components.createInstance(main.id)!; const instance = model.value.shapes.find(shape => shape.id === instanceId)!;
	const page = { ...home, id: generateUuid(), children: [instance] };
	model.applyEdit([...model.value.shapes.filter(shape => shape.id !== instanceId), page]); editor.selectShape(page.id); const saved = serializeCanvasDocument(model.value);
	editor.getContribution(InteractionEditor)!.showPreview(); const scene = view.domNode.querySelector('.ash-interaction-preview-scene')!;
	scene.querySelector(`[data-shape-id="${instanceId}"]`)!.dispatchEvent(keyDown('Enter', { bubbles: true }));
	assert.equal(scene.querySelector(`[data-shape-id="${instanceId}"]`)!.getAttribute('fill'), '#ff0000');
	assert.equal(serializeCanvasDocument(model.value), saved);
});

test('The interaction editor supports expressions, branches and custom springs, reorders with undo, and saves stable references', async () => {
	const { DocumentCommands } = await import('../../contrib/canvas/common/commands/documentCommands.js');
	using view = createView(); const editor = view.editor, model = view.editor.workingCopy.model, { home, detail, dialog } = interactionScreens();
	model.replace(documentFromShapes([home, detail, dialog])); const commands = new DocumentCommands(model);
	const collection = commands.resources.addCollection('State'), variable = commands.resources.addVariable(collection, 'count', 'number');
	editor.selectShape(home.id); const root = view.propertiesDomNode.querySelector<HTMLDetailsElement>('.ash-interaction-properties')!; root.open = true;
	const control = (key: string) => { const node = root.querySelector<HTMLElement>(`[data-interaction-control="${key}"]`); assert.ok(node, key); return node; };
	const change = (key: string, value: string): void => {
		const field = control(key);
		if (field.getAttribute('role') === 'combobox') { chooseSelectBox(field, value); return; }
		field.focus(); (field as HTMLInputElement).value = value; field.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	};
	control('add').click(); change('actions.0.action', 'Set variable'); change('actions.0.value', 'count + 1');
	assert.equal(model.value.shapes[0].interactions![0].actions[0].variableId, variable);
	const version = model.version; change('actions.0.value', 'count + true'); assert.equal(model.version, version); assert.equal(control('actions.0.value').getAttribute('aria-invalid'), 'true'); assert.match(root.querySelector('[role="alert"]:not([hidden])')!.textContent!, /expression/u);
	change('actions.0.value', 'count + 1'); control('actions.add').click(); change('actions.1.action', 'Conditional'); change('actions.1.branch.0.condition', 'count >= 1 and count < 4');
	control('actions.1.branch.0.add').click(); change('actions.1.branch.0.0.action', 'Navigate to'); change('actions.1.branch.0.0.destination', 'Detail'); change('actions.1.branch.0.0.transition', 'Smart animate'); change('actions.1.branch.0.0.easing', 'Custom spring'); change('actions.1.branch.0.0.mass', '1.5'); change('actions.1.branch.0.0.damping', '9');
	assert.equal(browser.window.document.activeElement, control('actions.1.branch.0.0.damping'));
	assert.match(root.querySelector('.ash-interaction-spring')!.getAttribute('aria-label')!, /mass 1.5.*damping 9/u);
	control('actions.1.branch.1.add').click(); change('actions.1.branch.1.0.action', 'Navigate to'); change('actions.1.branch.1.0.destination', 'Dialog');
	control('actions.1.elseIf').click(); change('actions.1.branch.1.condition', 'count == 4');
	assert.equal(model.value.shapes[0].interactions![0].actions[1].branches!.length, 3);
	control('actions.1.branch.1.remove').click(); control('actions.1.up').click(); assert.equal(model.value.shapes[0].interactions![0].actions[0].action, 'conditional');
	editor.undo(); assert.equal(model.value.shapes[0].interactions![0].actions[0].action, 'setVariable');
	commands.resources.renameVariable(variable, 'cart count'); assert.equal((control('actions.0.value') as HTMLInputElement).value, '(`cart count` + 1)');
	await view.editor.workingCopy.saveDocument(); assert.deepEqual(await readSaved(), model.value);
	assert.match(editor.getAccessibleContent(), /Set variable.*Conditional.*Navigate to/u);
});

test('Interaction animated chains defer later effects and cancel the entire continuation when closed or restarted', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	using view = createView(); const editor = view.editor, model = view.editor.workingCopy.model, { home, detail, dialog } = interactionScreens();
	model.replace(documentFromShapes([{
		...home, interactions: [{
			id: generateUuid(), trigger: 'click', actions: [
				{ action: 'navigate', destination: detail.id, transition: { ...defaultInteractionTransition, type: 'smart', easing: 'spring', spring: { mass: 1, stiffness: 100, damping: 8, initialVelocity: 0 } } },
				{ action: 'url', url: 'https://example.com/after-animation', transition: defaultInteractionTransition },
				{ action: 'overlay', destination: dialog.id, transition: { ...defaultInteractionTransition, type: 'dissolve', duration: 300 } },
			]
		}]
	}, detail, dialog]));
	const saved = serializeCanvasDocument(model.value), callbacks = new Map<number, FrameRequestCallback>(); let next = 0;
	const request = browser.window.requestAnimationFrame, cancel = browser.window.cancelAnimationFrame;
	browser.window.requestAnimationFrame = callback => { callbacks.set(++next, callback); return next; }; browser.window.cancelAnimationFrame = id => { callbacks.delete(id); };
	try {
		editor.selectShape(home.id); editor.getContribution(InteractionEditor)!.showPreview(); const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!;
		const click = () => preview.querySelector(`[data-shape-id="${home.id}"]`)!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
		const tick = () => { assert.equal(callbacks.size, 1); const [id, run] = [...callbacks][0]; callbacks.delete(id); run(browser.window.performance.now() + 100000); };
		const opened = openedInteractionLinks.length; click(); assert.equal(openedInteractionLinks.length, opened); tick(); assert.equal(openedInteractionLinks.length, opened + 1); assert.equal(callbacks.size, 1); tick();
		assert.equal(preview.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!.dataset.screenId, dialog.id);
		const restart = [...preview.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Restart flow')!;
		restart.click(); click(); assert.equal(callbacks.size, 1); restart.click(); assert.equal(callbacks.size, 0); assert.equal(openedInteractionLinks.length, opened + 1);
		click(); editor.setVisible(false); assert.equal(callbacks.size, 0); assert.equal(openedInteractionLinks.length, opened + 1); assert.equal(serializeCanvasDocument(model.value), saved);
	} finally { browser.window.requestAnimationFrame = request; browser.window.cancelAnimationFrame = cancel; }
});

test('Chinese action chains, condition errors and spring parameters use localized controls and help', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView(); const { home, detail } = interactionScreens(); view.editor.workingCopy.model.replace(documentFromShapes([home, detail])); view.editor.selectShape(home.id);
		const root = view.propertiesDomNode.querySelector('.ash-interaction-properties')!;
		const click = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!.click();
		const change = (label: string, value: string) => {
			const field = root.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
			if (field.getAttribute('role') === 'combobox') { chooseSelectBox(field, value); return; }
			(field as HTMLInputElement).value = value; field.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		};
		click('添加交互'); change('过渡', '智能动画'); change('缓动', '自定义弹簧'); assert.ok(root.querySelector('[aria-label="刚度"]')); assert.match(root.querySelector('.ash-interaction-spring')!.getAttribute('aria-label')!, /收敛时长/u);
		change('操作', '条件判断'); change('条件', '2'); assert.match(root.querySelector('[role="alert"]:not([hidden])')!.textContent!, /布尔值/u); assert.ok([...root.querySelectorAll('button')].some(button => button.textContent === '添加否则如果'));
		assert.match(chinese.bundles.ash['sessions.design.interactions.help'], /动画依次播放.*自定义弹簧/u);
	} finally { resetNlsResolver(); }
});

test('Interaction scroll controls save undoable settings and preview handles wheel, keyboard and drag without document edits', async () => {
	using view = createView(); const editor = view.editor, model = view.editor.workingCopy.model, { home } = interactionScreens();
	const target: CanvasShape = { id: generateUuid(), kind: 'rectangle', name: 'Destination', x: 20, y: 800, width: 100, height: 60, rotation: 0, fill: '#ff0000' };
	const fixed: CanvasShape = { ...target, id: generateUuid(), name: 'Toolbar', y: 10, height: 30 };
	model.replace(documentFromShapes([{ ...home, height: 200, children: [fixed, target] }])); editor.selectShape(home.id);
	const root = view.propertiesDomNode.querySelector('.ash-interaction-properties')!;
	const control = (key: string) => root.querySelector<HTMLElement>(`[data-interaction-control="${key}"]`)!;
	const change = (key: string, value: string) => {
		const field = control(key);
		if (field.getAttribute('role') === 'combobox') { chooseSelectBox(field, value); return; }
		field.focus(); (field as HTMLInputElement).value = value; field.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	};
	change('overflow', 'Vertical'); editor.selectShape(fixed.id); change('scrollPosition', 'Fixed');
	assert.match(view.layersDomNode.textContent!, /Toolbar \(Fixed\)/u);
	control('add').click(); change('actions.0.action', 'Scroll to'); change('actions.0.destination', 'Destination'); change('actions.0.transition', 'Animate');
	assert.equal(control('actions.0.direction'), null); assert.equal(browser.window.document.activeElement, control('actions.0.transition'));
	editor.undo(); assert.equal(control('actions.0.transition').textContent, 'Instant');
	await editor.workingCopy.saveDocument(); assert.deepEqual(await readSaved(), model.value);
	const saved = serializeCanvasDocument(model.value), version = model.version;
	editor.getContribution(InteractionEditor)!.showPreview(); const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!, scene = preview.querySelector('.ash-interaction-preview-scene')!;
	const frame = () => scene.querySelector<SVGGraphicsElement>(`[data-shape-id="${home.id}"]`)!;
	const wheel = new browser.window.WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }); frame().dispatchEvent(wheel);
	assert.equal(wheel.defaultPrevented, true); assert.equal(frame().dataset.scrollY, '120'); assert.equal(scene.querySelector(`[data-shape-id="${fixed.id}"]`)!.getAttribute('y'), '10');
	frame().focus(); frame().dispatchEvent(keyDown('End', { bubbles: true })); assert.equal(frame().dataset.scrollY, '660'); assert.equal(browser.window.document.activeElement, frame());
	frame().dispatchEvent(keyDown('Home', { bubbles: true })); assert.equal(frame().dataset.scrollY, '0');
	frame().dispatchEvent(new browser.window.MouseEvent('pointerdown', { button: 0, clientX: 100, clientY: 180, bubbles: true }));
	scene.dispatchEvent(new browser.window.MouseEvent('pointermove', { clientX: 100, clientY: 80, bubbles: true })); browser.window.document.dispatchEvent(new browser.window.MouseEvent('pointerup', { bubbles: true })); assert.equal(frame().dataset.scrollY, '100');
	// Consume the synthetic click that follows a drag before activating a hotspot.
	scene.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
	scene.querySelector(`[data-shape-id="${fixed.id}"]`)!.dispatchEvent(keyDown('Enter', { bubbles: true })); assert.equal(frame().dataset.scrollY, '660');
	assert.match(editor.getAccessibleContent(), /Home: scroll position 0, 660/u);
	[...preview.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Restart flow')!.click(); assert.equal(frame().dataset.scrollY, '0');
	assert.equal(model.version, version); assert.equal(serializeCanvasDocument(model.value), saved);
});

test('Interaction scroll animation recomputes fixed and sticky positions per frame, sequences actions and cancels on close', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	using view = createView(); const editor = view.editor, model = view.editor.workingCopy.model, { home } = interactionScreens();
	const target: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 0, y: 800, width: 100, height: 60, rotation: 0, fill: '#ff0000' }, sticky: CanvasShape = { ...target, id: generateUuid(), y: 100, scrollPosition: 'sticky' }, fixed: CanvasShape = { ...target, id: generateUuid(), y: 10, scrollPosition: 'fixed' };
	model.replace(documentFromShapes([{ ...home, height: 200, overflowDirection: 'vertical', children: [target, sticky, fixed], interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'scrollTo', destination: target.id, transition: { ...defaultInteractionTransition, type: 'scroll', duration: 1000, easing: 'linear' } }, { action: 'url', url: 'https://example.com/scrolled', transition: defaultInteractionTransition }] }] }]));
	const callbacks = new Map<number, FrameRequestCallback>(); let next = 0;
	const request = browser.window.requestAnimationFrame, cancel = browser.window.cancelAnimationFrame;
	browser.window.requestAnimationFrame = callback => { callbacks.set(++next, callback); return next; }; browser.window.cancelAnimationFrame = id => { callbacks.delete(id); };
	try {
		editor.selectShape(home.id); editor.getContribution(InteractionEditor)!.showPreview(); const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!, scene = preview.querySelector('.ash-interaction-preview-scene')!;
		const click = () => scene.querySelector(`[data-shape-id="${home.id}"]`)!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true }));
		const tick = (offset: number) => { const [id, callback] = [...callbacks][0]; callbacks.delete(id); callback(browser.window.performance.now() + offset); };
		const opened = openedInteractionLinks.length; click(); tick(500);
		assert.equal(scene.querySelector(`[data-shape-id="${fixed.id}"]`)!.getAttribute('y'), '10'); assert.equal(scene.querySelector(`[data-shape-id="${sticky.id}"]`)!.getAttribute('y'), '0'); assert.equal(openedInteractionLinks.length, opened);
		tick(1500); assert.equal(openedInteractionLinks.length, opened + 1); assert.equal(scene.querySelector<SVGElement>(`[data-shape-id="${home.id}"]`)!.dataset.scrollY, '660');
		[...preview.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Restart flow')!.click(); click(); assert.equal(callbacks.size, 1); editor.setVisible(false); assert.equal(callbacks.size, 0);
	} finally { browser.window.requestAnimationFrame = request; browser.window.cancelAnimationFrame = cancel; }
});

test('Chinese interaction overflow, fixed positioning, Scroll to and keyboard help use translated controls', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView(); const editor = view.editor, { home } = interactionScreens();
		const target: CanvasShape = { id: generateUuid(), kind: 'rectangle', name: '页脚', x: 0, y: 900, width: 100, height: 60, rotation: 0, fill: '#ff0000' };
		view.editor.workingCopy.model.replace(documentFromShapes([{ ...home, overflowDirection: 'vertical', children: [target] }])); editor.selectShape(home.id);
		const root = view.propertiesDomNode.querySelector('.ash-interaction-properties')!; assert.ok(root.querySelector('[aria-label="溢出滚动"]'));
		editor.selectShape(target.id); const field = root.querySelector<HTMLElement>('[role="combobox"][aria-label="滚动定位"]')!; assert.deepEqual(readSelectBoxLabels(field), ['随父层滚动', '固定', '粘性']);
		assert.match(chinese.bundles.ash['sessions.design.interactions.scrollHelp'], /粘性.*直接父层边界/u);
		editor.getContribution(InteractionEditor)!.showPreview(); assert.match(view.domNode.querySelector('.ash-interaction-preview [data-scroll-y]')!.getAttribute('aria-label')!, /垂直滚动位置/u);
	} finally { resetNlsResolver(); }
});

test('Scrolling preview keeps pending delay deadlines and respects reduced motion for Scroll to', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	using view = createView(); const editor = view.editor, { home } = interactionScreens();
	const target: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 0, y: 800, width: 100, height: 60, rotation: 0, fill: '#ff0000' };
	view.editor.workingCopy.model.replace(documentFromShapes([{ ...home, height: 200, overflowDirection: 'vertical', children: [target], interactions: [{ id: generateUuid(), trigger: 'delay', delay: 5000, actions: [{ action: 'scrollTo', destination: target.id, transition: { ...defaultInteractionTransition, type: 'scroll' } }] }] }]));
	const timers = new Map<number, () => void>(); let next = 0;
	const timeout = browser.window.setTimeout, clear = browser.window.clearTimeout, media = browser.window.matchMedia;
	browser.window.setTimeout = ((callback: () => void) => { timers.set(++next, callback); return next; }) as typeof timeout; browser.window.clearTimeout = id => { if (id !== undefined) { timers.delete(id); } };
	browser.window.matchMedia = query => mediaQuery(query, true);
	try {
		editor.selectShape(home.id); editor.getContribution(InteractionEditor)!.showPreview(); const preview = view.domNode.querySelector<HTMLElement>('.ash-interaction-preview')!, frame = () => preview.querySelector<SVGElement>(`[data-shape-id="${home.id}"]`)!;
		const pending = [...timers.keys()]; assert.equal(pending.length, 1);
		frame().dispatchEvent(new browser.window.WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true })); assert.deepEqual([...timers.keys()], pending);
		timers.get(pending[0])!(); assert.equal(frame().dataset.scrollY, '660'); assert.equal(timers.size, 0);
	} finally { browser.window.setTimeout = timeout; browser.window.clearTimeout = clear; browser.window.matchMedia = media; }
});

test('Design inline text commits composition, formats selections and groups typing undo', () => {
	using view = createView();
	view.layout({ width: 400, height: 300 });
	createText(view); pressCanvas(view, 'Enter');
	const editor = () => view.domNode.querySelector<HTMLElement>('[contenteditable="true"]')!;
	assert.equal(browser.window.document.activeElement, editor());
	const input = (text: string) => editor().dispatchEvent(new browser.window.InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true }));
	input('Hello'); input(' world');
	assert.equal(editor().textContent, 'Hello world');
	view.editor.workingCopy.model.undo(); assert.equal(editor().textContent, 'Text');
	view.editor.workingCopy.model.redo(); assert.equal(editor().textContent, 'Hello world');
	editor().dispatchEvent(new browser.window.CompositionEvent('compositionstart', { bubbles: true }));
	editor().textContent = '你好 world';
	editor().dispatchEvent(new browser.window.InputEvent('input', { bubbles: true, isComposing: true }));
	assert.equal((view.editor.workingCopy.model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>).text, 'Hello world');
	editor().dispatchEvent(new browser.window.CompositionEvent('compositionend', { bubbles: true, data: '你好' }));
	assert.equal((view.editor.workingCopy.model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>).text, '你好 world');
	const range = browser.window.document.createRange(); const node = editor().querySelector('span')!.firstChild!;
	range.setStart(node, 0); range.setEnd(node, 2); const selection = browser.window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
	editor().dispatchEvent(keyDown('b', { ctrlKey: true, bubbles: true, cancelable: true }));
	const shape = view.editor.workingCopy.model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>;
	assert.deepEqual(shape.textRuns, [{ start: 0, end: 2, style: { fontWeight: 700 } }]);
	editor().dispatchEvent(keyDown('Escape', { bubbles: true, cancelable: true }));
	assert.equal(editor(), null);
	assert.equal(view.domNode.querySelector('[data-shape-id]')?.getAttribute('visibility'), null);
});

test('Design character controls keep canvas selection, report mixed values and preserve clipboard typography safely', async () => {
	using view = createView(); view.layout({ width: 400, height: 300 }); createText(view); pressCanvas(view, 'Enter');
	const editor = () => view.domNode.querySelector<HTMLElement>('[contenteditable="true"]')!;
	editor().dispatchEvent(new browser.window.InputEvent('beforeinput', { inputType: 'insertText', data: 'Hello world', bubbles: true, cancelable: true }));
	const range = browser.window.document.createRange(); const node = editor().querySelector('span')!.firstChild!; range.setStart(node, 0); range.setEnd(node, 5);
	const selection = browser.window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); browser.window.document.dispatchEvent(new browser.window.Event('selectionchange'));
	const size = view.propertiesDomNode.querySelector<HTMLInputElement>('[aria-label="Font size"]')!; size.focus(); size.value = '36'; size.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	const shape = view.editor.workingCopy.model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>;
	assert.equal(shape.fontSize, 24); assert.deepEqual(shape.textRuns, [{ start: 0, end: 5, style: { fontSize: 36 } }]);
	editor().focus(); view.editor.selectAll(); assert.equal(size.value, ''); assert.equal(size.placeholder, 'Mixed');
	const data = new Map<string, string>();
	const clipboard = (type: string) => { const event = new browser.window.Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, 'clipboardData', { value: { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? '' } }); editor().dispatchEvent(event); };
	clipboard('copy'); assert.equal(data.get('text/plain'), 'Hello world'); assert.ok(data.get('text/html')?.includes('36px'));
	clipboard('paste'); assert.equal((view.editor.workingCopy.model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>).textRuns?.[0].style.fontSize, 36);
	data.clear(); data.set('text/html', '<p><b>Safe</b> <i>text</i><img src="https://invalid.test/image" onerror="alert(1)"><script>bad()</script></p>');
	view.editor.selectAll(); clipboard('paste');
	const pasted = view.editor.workingCopy.model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>;
	assert.equal(pasted.text, 'Safe text'); assert.equal(pasted.textRuns?.[0].style.fontWeight, 700); assert.equal(pasted.textRuns?.at(-1)?.style.fontStyle, 'italic'); assert.equal(editor().querySelector('script, img'), null);
	assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(view.editor.workingCopy.model.value)), view.editor.workingCopy.model.value);
	const { readCanvasTextHtml } = await import('../../contrib/canvasEditor/browser/widget/canvasClipboard.js');
	assert.equal(readCanvasTextHtml(browser.window.document, '<div><div>A</div>\n<div>B</div></div>').text, 'A\nB');
	const rich = readCanvasTextHtml(browser.window.document, '<span style="color: rgba(32, 100, 255, 0.5); line-height: 1.5em; text-decoration: underline line-through">Ink</span>');
	assert.deepEqual(rich.runs[0].style, { fill: '#2064ff80', lineHeight: 150, lineHeightUnit: 'percent', textDecoration: 'underline line-through' });
});

test('Replacing a document cancels an unfinished text composition without writing into the replacement', () => {
	using view = createView(); view.layout({ width: 400, height: 300 }); createText(view); pressCanvas(view, 'Enter');
	const editor = view.domNode.querySelector<HTMLElement>('[contenteditable]')!; editor.dispatchEvent(new browser.window.CompositionEvent('compositionstart', { bubbles: true })); editor.textContent = '尚未提交';
	const model = view.editor.workingCopy.model; const original = model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>;
	model.replace(documentFromShapes([{ ...original, text: 'Replacement' }]));
	assert.equal((model.value.shapes[0] as typeof original).text, 'Replacement'); assert.equal(model.canUndo, false); assert.equal(view.domNode.querySelector('[contenteditable]'), null);
});

test('Chinese text typography controls and inline editing use the Design accessibility help', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView(); view.layout({ width: 400, height: 300 }); createText(view); pressCanvas(view, 'Enter');
		assert.ok(view.domNode.querySelector('[aria-label="编辑文本"]'));
		for (const label of ['文本尺寸', '字距单位', '垂直对齐', 'OpenType 特性', '可变字体轴', '最大行数', '换行样式']) { assert.ok(view.propertiesDomNode.querySelector(`[aria-label="${label}"]`), label); }
		view.propertiesDomNode.querySelector<HTMLElement>('[aria-label="可变字体轴"]')!.focus();
		assert.match(chinese.bundles.ash['sessions.design.textEditingHelp'], /输入法.*自动宽度/u);
		assert.match(view.domNode.querySelector('[contenteditable]')!.getAttribute('aria-description')!, /文本编辑帮助/u);
	} finally { resetNlsResolver(); }
});

test('Design edits text inside scaled rotated groups and keeps the character editor in local coordinates', () => {
	using view = createView(); view.layout({ width: 600, height: 400 });
	const label: Extract<CanvasShape, { kind: 'text'; }> = { id: generateUuid(), kind: 'text', text: 'Grouped', fontSize: 20, x: 10, y: 5, width: 100, height: 30, rotation: 0, fill: '#000000', lineHeight: 25, textRuns: [{ start: 0, end: 3, style: { fontSize: 30, letterSpacing: 2 } }] };
	const group: CanvasShape = { id: generateUuid(), kind: 'group', x: 100, y: 80, width: 240, height: 120, contentWidth: 120, contentHeight: 60, rotation: 30, fill: '#808080', children: [label] };
	const model = view.editor.workingCopy.model; model.replace(documentFromShapes([group]));
	// The text centre is (220, 120) before the parent's rotation around (220, 140).
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	viewport.dispatchEvent(new browser.window.MouseEvent('dblclick', { clientX: 230, clientY: 140 - 20 * Math.cos(Math.PI / 6), bubbles: true }));
	const editor = view.domNode.querySelector<HTMLElement>('[contenteditable]')!; assert.ok(editor);
	const overlay = editor.closest('.ash-sessions-design-text-editor')!; assert.match(overlay.getAttribute('transform')!, /rotate\(30\) scale\(2\)/u); assert.equal(overlay.getAttribute('width'), '100');
	editor.dispatchEvent(new browser.window.InputEvent('beforeinput', { inputType: 'insertText', data: 'Edited', bubbles: true, cancelable: true }));
	const updated = (model.value.shapes[0] as Extract<CanvasShape, { kind: 'group'; }>).children[0] as typeof label;
	assert.equal(updated.text, 'Edited'); assert.equal(updated.fontSize, 20); assert.equal(updated.x, 10); assert.equal(updated.y, 5);
	view.domNode.querySelector('[contenteditable]')!.dispatchEvent(keyDown('Escape', { bubbles: true }));
	view.editor.selectShape(group.id); pressCanvas(view, 'u');
	const ungrouped = model.value.shapes[0] as typeof label;
	assert.equal(ungrouped.fontSize, 40); assert.equal(ungrouped.lineHeight, 50); assert.equal(ungrouped.textRuns?.[0].style.fontSize, 60); assert.equal(ungrouped.textRuns?.[0].style.letterSpacing, 4);
	model.undo(); assert.equal(model.value.shapes[0].kind, 'group');
});

test('Design font picker queries installed families only on request and accepts a chosen font', async () => {
	using view = createView(); view.layout({ width: 400, height: 300 }); createText(view);
	let calls = 0; const previous = Object.getOwnPropertyDescriptor(browser.window, 'queryLocalFonts');
	Object.defineProperty(browser.window, 'queryLocalFonts', { configurable: true, value: async () => { calls++; return [{ family: 'Test Serif' }, { family: 'Test Sans' }, { family: 'Test Serif' }]; } });
	try {
		assert.equal(calls, 0);
		const button = [...view.propertiesDomNode.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Load installed fonts')!; button.click();
		await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(calls, 1);
		const input = view.propertiesDomNode.querySelector<HTMLInputElement>('[aria-label="Font family"]')!; assert.ok(input.list); assert.deepEqual([...input.list.options].map(option => option.value).filter(value => value.startsWith('Test')), ['Test Sans', 'Test Serif']);
		input.value = 'Test Serif'; input.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		assert.equal((view.editor.workingCopy.model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>).fontFamily, 'Test Serif');
	} finally { if (previous) { Object.defineProperty(browser.window, 'queryLocalFonts', previous); } else { Reflect.deleteProperty(browser.window, 'queryLocalFonts'); } }
});

test('Linked text styles stay within the character selection and preserve subsequent caret emphasis', () => {
	using view = createView();
	view.layout({ width: 400, height: 300 }); createText(view);
	const model = view.editor.workingCopy.model; const commands = new DocumentCommands(model);
	const original = model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>;
	const styleId = commands.resources.createStyle({ ...original, id: generateUuid(), fontSize: 32, fontWeight: 400, paragraphSpacing: 8 }, 'text', 'Body');
	pressCanvas(view, 'Enter');
	const editor = () => view.domNode.querySelector<HTMLElement>('[contenteditable]')!;
	const input = (text: string) => editor().dispatchEvent(new browser.window.InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true }));
	input('Hello world');
	const select = (start: number, end: number) => {
		editor().focus(); const node = editor().querySelector('span')!.firstChild!; const range = browser.window.document.createRange(); range.setStart(node, start); range.setEnd(node, end);
		const selection = browser.window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); browser.window.document.dispatchEvent(new browser.window.Event('selectionchange'));
	};
	const applyStyle = () => { chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="Text selection style"]')!, 'Body'); };
	select(0, 5); applyStyle();
	let shape = model.value.shapes[0] as typeof original;
	assert.deepEqual(shape.textRuns?.map(run => [run.start, run.end, run.styleId]), [[0, 5, styleId]]);
	assert.equal(shape.textRuns![0].style.fontSize, 32); assert.equal(shape.fontSize, original.fontSize);
	select(5, 5); assert.match(view.editor.getAccessibleContent(), /Text selection 5–5/u, 'selected caret');
	assert.ok(view.domNode.querySelector('.ash-canvas-text-toolbar [aria-label="Body 32"]'));
	assert.equal(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="Text selection style"]')!.textContent, 'Body');
	applyStyle();
	assert.match(view.editor.getAccessibleContent(), /Text selection 5–5/u, 'style preserves caret');
	// JSDOM collapses DOM selection after focusin; place the browser caret explicitly.
	select(5, 5); editor().dispatchEvent(keyDown('b', { ctrlKey: true, bubbles: true, cancelable: true })); input('!');
	shape = model.value.shapes[0] as typeof original;
	assert.equal(shape.text, 'Hello! world');
	const inserted = shape.textRuns!.find(run => run.start === 5)!; assert.equal(inserted.styleId, styleId); assert.equal(inserted.style.fontWeight, 700); assert.ok(inserted.overrides?.includes('fontWeight'));
	commands.resources.updateStyle(styleId, { ...original, fontWeight: 300, fontSize: 40 });
	shape = model.value.shapes[0] as typeof original;
	assert.equal(shape.textRuns!.find(run => run.start === 5)!.style.fontWeight, 700); assert.equal(shape.textRuns!.find(run => run.start === 5)!.style.fontSize, 40);
});

test('IME emoji replacement preserves Unicode boundaries and the surrounding rich text', () => {
	using view = createView(); view.layout({ width: 400, height: 300 }); createText(view);
	const model = view.editor.workingCopy.model; const commands = new DocumentCommands(model); const id = model.value.shapes[0].id;
	commands.replaceText(id, 0, 4, 'A😀tail'); commands.formatText(id, 3, 7, { fontWeight: 700 }); pressCanvas(view, 'Enter');
	const editor = view.domNode.querySelector<HTMLElement>('[contenteditable]')!;
	editor.dispatchEvent(new browser.window.CompositionEvent('compositionstart', { bubbles: true })); editor.textContent = 'A😃tail'; editor.dispatchEvent(new browser.window.CompositionEvent('compositionend', { bubbles: true, data: '😃' }));
	const shape = model.value.shapes[0] as Extract<CanvasShape, { kind: 'text'; }>;
	assert.equal(shape.text, 'A😃tail'); assert.deepEqual(shape.textRuns, [{ start: 3, end: 7, style: { fontWeight: 700 } }]); assert.deepEqual(parseCanvasDocument(serializeCanvasDocument(model.value)), model.value);
});

test('Vector compound paths save, open and recover with editable handles and localized controls', async () => {
	const { canvasShapeContours } = await import('../../contrib/canvas/common/model/canvasVector.js');
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView(); const controller = view.editor.workingCopy;
		const base: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 10, y: 20, width: 200, height: 100, rotation: 30, fill: '#123456' };
		const contour = canvasShapeContours(base)[0];
		const path: CanvasShape = { ...base, kind: 'path', ...contour, strokeWidth: 4, strokeCap: 'round', strokeJoin: 'bevel', dashArray: [12, 4], subpaths: [{ ...contour, nodes: contour.nodes.map(node => ({ ...node, x: node.x / 2, incoming: { x: -1, y: node.y } })) }] };
		controller.model.replace(documentFromShapes([path])); view.editor.selectShape(path.id);
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="控制柄镜像"]')); assert.ok(view.propertiesDomNode.querySelector('[aria-label="描边端点"]'));
		chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="轮廓"]')!, '2');
		assert.equal(view.propertiesDomNode.querySelector<HTMLInputElement>('[aria-label="入控制点 X"]')!.value, '-200');
		assert.match(chinese.bundles.ash['sessions.design.vectorHelp'], /原始图层仍可编辑/u);
		view.editor.selectShape(new DocumentCommands(controller.model).addShape('rectangle', { x: 300, y: 300 })); view.editor.selectShapes(controller.model.value.shapes.map(shape => shape.id));
		assert.ok([...view.propertiesDomNode.querySelectorAll('button')].some(button => button.textContent === '联集')); assert.ok([...view.propertiesDomNode.querySelectorAll('button')].some(button => button.textContent === '减去顶层'));
		await controller.saveDocument(); const saved = await readSaved(); assert.deepEqual(saved, controller.model.value);
		const backup = controller.backup(); controller.model.replace(documentFromShapes([])); controller.restoreBackup(backup); assert.deepEqual(controller.model.value, saved);
		view.editor.selectShape(path.id); await clickAction({ domNode: view.propertiesDomNode }, '转换为矢量网络');
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="网络线段"]')); assert.ok(view.propertiesDomNode.querySelector('[aria-label="填充此区域"]')); assert.ok(view.propertiesDomNode.querySelector('[aria-label="区域颜色"]'));
		await controller.saveDocument(); assert.deepEqual(await readSaved(), controller.model.value);
		assert.match(chinese.bundles.ash['sessions.design.networkHelp'], /共享节点/u);
		assert.match(chinese.bundles.ash['sessions.design.vectorTopologyHelp'], /Shift\+Delete/u);
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="节点圆角半径"]'));
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="宽度轮廓"]'));
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="圆角平滑度（%）"]'));
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="填充类型"]')); assert.ok(view.propertiesDomNode.querySelector('[aria-label="图层混合模式"]'));
		assert.match(chinese.bundles.ash['sessions.design.paintHelp'], /渐变/u);
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="添加效果"]'));
		assert.match(chinese.bundles.ash['sessions.design.effectsHelp'], /背景模糊/u);
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="描边对齐"]'));
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="端点样式"]'));
		assert.match(chinese.bundles.ash['sessions.design.vectorAppearanceHelp'], /开放端点/u);
		assert.match(chinese.bundles.ash['sessions.design.vectorAppearanceHelp'], /可变宽度工具/u);
		assert.ok([...view.propertiesDomNode.querySelectorAll('button')].some(button => button.textContent === '偏移矢量'));
		assert.ok(view.propertiesDomNode.querySelector('[aria-label="简化程度"]'));
		assert.ok([...view.propertiesDomNode.querySelectorAll('button')].some(button => button.textContent === '简化矢量'));
	} finally { resetNlsResolver(); }
});

test('Delete and Backspace defer to the active path node or gradient stop, then return to the whole shape', async () => {
	const { KeybindingsRegistry, KeybindingRuleKind } = await import('../../../platform/keybinding/common/keybindingsRegistry.js');
	const rules = KeybindingsRegistry.getKeybindings().filter(rule => rule.kind === KeybindingRuleKind.Command && rule.command === 'sessions.design.delete');
	assert.equal(rules.length, 2);
	using view = createView();
	view.layout({ width: 800, height: 600 });
	const model = view.editor.workingCopy.model;
	const commands = new DocumentCommands(model);
	const id = commands.addShape('rectangle', { x: 100, y: 100 });
	commands.vector.convert(model.value.shapes[0]);
	view.editor.selectShape(id);
	const canDeleteShape = () => {
		view.domNode.focus();
		return rules.map(rule => view.editor.canRun(rule.when));
	};
	assert.deepEqual(canDeleteShape(), [true, true]);
	pressCanvas(view, 'Enter');
	assert.deepEqual(canDeleteShape(), [false, false]);
	pressCanvas(view, 'Delete');
	const path = model.value.shapes[0];
	assert.ok(path.kind === 'path');
	assert.equal(path.nodes.length, 3);
	pressCanvas(view, 'Escape');
	assert.deepEqual(canDeleteShape(), [true, true]);

	chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="Fill type"]')!, 'Linear gradient');
	await clickAction({ domNode: view.propertiesDomNode }, 'Add gradient stop');
	assert.deepEqual(canDeleteShape(), [false, false]);
	pressCanvas(view, 'Backspace');
	const paint = model.value.shapes[0].fills![0];
	assert.ok(paint.type === 'linear');
	assert.equal(paint.stops.length, 2);
	pressCanvas(view, 'Escape');
	assert.deepEqual(canDeleteShape(), [true, true]);
	pressCanvas(view, 'Delete');
	assert.equal(model.value.shapes.length, 0);
});

test('SVG gradients preserve the color on each side of a transparent stop', async () => {
	const { renderCanvasShape } = await import('../../contrib/canvas/browser/rendering/svg/canvasSvgRenderer.js');
	for (const type of ['linear', 'radial'] as const) {
		const stops = ['#ff0000', '#ffffff00', '#0000ff'].map((color, index) => ({ color, position: index / 2, id: generateUuid() }));
		const fills = [{ type, id: generateUuid(), stops, handles: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }] as const }];
		const element = renderCanvasShape({ kind: 'rectangle', id: generateUuid(), x: 0, y: 0, rotation: 0, width: 40, height: 40, fill: '#ffffff', fills });
		const edge = [...element.querySelectorAll('stop[offset="0.5"]')];
		assert.equal(edge[0].getAttribute('stop-color'), '#ff0000');
		assert.equal(edge.at(-1)!.getAttribute('stop-color'), '#0000ff');
		assert.ok(edge.every(stop => stop.getAttribute('stop-opacity') === '0'));
		assert.equal(stops.length, 3);
	}
});

test('Gradient properties commit stacks and keyboard edits atomically and persist their SVG appearance', async () => {
	using view = createView(); view.layout({ width: 800, height: 600 });
	const controller = view.editor.workingCopy, commands = new DocumentCommands(controller.model), id = commands.addShape('rectangle', { x: 100, y: 100 }); view.editor.selectShape(id);
	const select = (label: string, choice: string) => chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>(`[role="combobox"][aria-label="${label}"]`)!, choice);
	select('Fill type', 'Linear gradient'); assert.equal(controller.model.value.shapes[0].fills?.[0].type, 'linear'); assert.equal(view.domNode.querySelectorAll('linearGradient').length, 1);
	await clickAction({ domNode: view.propertiesDomNode }, 'Add gradient stop'); const before = controller.model.value.shapes[0];
	pressCanvas(view, 'ArrowRight'); const paint = controller.model.value.shapes[0].fills![0]; assert.equal(paint.stops[1].position, .11);
	controller.model.undo(); assert.deepEqual(controller.model.value.shapes[0], before);
	await clickAction({ domNode: view.propertiesDomNode }, 'Duplicate fill'); select('Fill blend mode', 'Multiply');
	assert.equal(controller.model.value.shapes[0].fills!.length, 2); assert.equal(controller.model.value.shapes[0].fills![0].blendMode, 'multiply');
	await controller.saveDocument(); assert.deepEqual(await readSaved(), controller.model.value);
	const backup = controller.backup(); controller.model.replace(documentFromShapes([])); controller.restoreBackup(backup); view.editor.selectShape(id);
	assert.equal(view.domNode.querySelectorAll('linearGradient').length, 2);
	await exportFromProperties(view, 'SVG'); assert.match(fileContent, /linearGradient/u); assert.match(fileContent, /mix-blend-mode: multiply/u);
	view.editor.selectShape(id);
	select('Layer blend mode', 'Normal'); assert.equal(view.domNode.querySelector<SVGElement>('.ash-sessions-design-shapes > [data-shape-id]')!.style.isolation, 'isolate');
	await clickAction({ domNode: view.propertiesDomNode }, 'Remove fill'); await clickAction({ domNode: view.propertiesDomNode }, 'Remove fill');
	assert.deepEqual(controller.model.value.shapes[0].fills, []); assert.equal(view.domNode.querySelectorAll('[data-paint-id]').length, 0);
});


test('Plus darker containers retain clipped child interaction hotspots and keyboard navigation', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	using view = createView(); const editor = view.editor, model = view.editor.workingCopy.model, { home, detail } = interactionScreens();
	const button: CanvasShape = { id: generateUuid(), kind: 'rectangle', name: 'Continue', x: 10, y: 20, width: 80, height: 30, rotation: 15, fill: '#c0c0c0', interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'navigate', destination: detail.id, transition: defaultInteractionTransition }] }] };
	model.replace(documentFromShapes([{ ...home, blendMode: 'plus-darker', clip: true, children: [button] }, detail]));
	editor.selectShape(home.id); const version = model.version; editor.getContribution(InteractionEditor)!.showPreview();
	const scene = view.domNode.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!, hotspot = scene.querySelector<SVGElement>(`[data-shape-id="${button.id}"]`)!;
	assert.equal(hotspot.getAttribute('role'), 'button'); assert.equal(hotspot.getAttribute('tabindex'), '0'); assert.equal(hotspot.parentElement!.getAttribute('overflow'), 'hidden');
	assert.equal(hotspot.getAttribute('transform'), 'rotate(15 50 35)'); assert.equal(hotspot.getAttribute('opacity'), null);
	hotspot.dispatchEvent(keyDown('Enter', { bubbles: true })); assert.equal(scene.dataset.screenId, detail.id); assert.equal(model.version, version);
});

test('Effect properties save complete stacks, reject invalid input and retain one set of interactive layer IDs', async () => {
	using view = createView(); view.layout({ width: 800, height: 600 });
	const controller = view.editor.workingCopy, commands = new DocumentCommands(controller.model);
	const id = commands.addShape('rectangle', { x: 100, y: 100 }); view.editor.selectShape(id);
	const select = (label: string, choice: string) => chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>(`[role="combobox"][aria-label="${label}"]`)!, choice);
	const number = (label: string, value: string) => { const input = view.propertiesDomNode.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!; input.value = value; input.dispatchEvent(new browser.window.Event('change', { bubbles: true })); };
	await clickAction({ domNode: view.propertiesDomNode }, 'Add effect');
	const before = serializeCanvasDocument(controller.model.value);
	number('Effect blur', '-1'); assert.equal(serializeCanvasDocument(controller.model.value), before);
	number('Effect blur', '12'); number('Shadow spread', '-4');
	await clickAction({ domNode: view.propertiesDomNode }, 'Duplicate effect');
	select('Effect type', 'Inner shadow');
	await clickAction({ domNode: view.propertiesDomNode }, 'Add effect'); select('Effect type', 'Layer blur');
	assert.equal(view.propertiesDomNode.querySelector<HTMLButtonElement>('[aria-label="Duplicate effect"]')!.disabled, true);
	await clickAction({ domNode: view.propertiesDomNode }, 'Add effect'); select('Effect type', 'Background blur');
	const { canvasEffects } = await import('../../contrib/canvas/common/model/canvasEffects.js');
	const effects = canvasEffects(controller.model.value.shapes[0]);
	assert.deepEqual(effects.map(effect => effect.type), ['background-blur', 'layer-blur', 'inner-shadow', 'drop-shadow']);
	assert.equal(view.domNode.querySelectorAll(`.ash-sessions-design-shapes [data-shape-id="${id}"]`).length, 1);
	await controller.saveDocument(); assert.deepEqual((await readSaved()).shapes[0].effects, effects);
	await exportFromProperties(view, 'SVG');
	assert.match(fileContent, /feGaussianBlur/u); assert.match(fileContent, /shadow-cutout-/u); assert.match(fileContent, /background-mask-/u);
	assert.ok(!fileContent.includes('data-shape-id'));
	controller.model.undo(); assert.equal(canvasEffects(controller.model.value.shapes[0])[0].type, 'drop-shadow');
	controller.model.redo(); assert.deepEqual(canvasEffects(controller.model.value.shapes[0]), effects);
});

test('Shadow and blur containers preserve nested interactive keyboard hotspots without duplicating them in masks', async () => {
	const { defaultInteractionTransition } = await import('../../contrib/canvas/common/model/canvasInteractions.js');
	const { createCanvasEffect } = await import('../../contrib/canvas/common/model/canvasEffects.js');
	using view = createView(); const editor = view.editor, model = view.editor.workingCopy.model, { home, detail } = interactionScreens();
	const button: CanvasShape = { id: generateUuid(), kind: 'rectangle', name: 'Continue', x: 10, y: 20, width: 80, height: 30, rotation: 15, fill: '#ffffff80', effects: [{ id: generateUuid(), type: 'background-blur', blur: 24, progressive: { startBlur: 0, start: { x: 0, y: .5 }, end: { x: 1, y: .5 } } }, createCanvasEffect('inner-shadow')], interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'navigate', destination: detail.id, transition: defaultInteractionTransition }] }] };
	model.replace(documentFromShapes([{ ...home, clip: true, children: [button], effects: [createCanvasEffect('drop-shadow'), { id: generateUuid(), type: 'layer-blur', blur: 8, progressive: { startBlur: 0, start: { x: .5, y: 0 }, end: { x: .5, y: 1 } } }] }, detail]));
	editor.selectShape(home.id); const version = model.version; editor.getContribution(InteractionEditor)!.showPreview();
	const scene = view.domNode.querySelector<SVGSVGElement>('.ash-interaction-preview-scene')!;
	assert.equal(scene.querySelectorAll(`[data-shape-id="${button.id}"]`).length, 1);
	const hotspot = scene.querySelector<SVGElement>(`[data-shape-id="${button.id}"]`)!;
	assert.equal(hotspot.getAttribute('role'), 'button'); assert.equal(hotspot.getAttribute('tabindex'), '0');
	hotspot.dispatchEvent(keyDown('Enter', { bubbles: true }));
	assert.equal(scene.dataset.screenId, detail.id); assert.equal(model.version, version);
});

test('Effect SVG export includes shadows cast by outside strokes and excludes duplicate layer IDs from backdrop images', async () => {
	const { canvasShapeContours } = await import('../../contrib/canvas/common/model/canvasVector.js');
	const { exportCanvasSvg } = await import('../../contrib/canvas/browser/export/canvasSvgExport.js');
	const { createCanvasEffect } = await import('../../contrib/canvas/common/model/canvasEffects.js');
	const base: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 0, y: 0, width: 100, height: 100, rotation: 0, fill: '#ffffff' };
	const path: CanvasShape = { ...base, kind: 'path', ...canvasShapeContours(base)[0], strokeWidth: 20, strokeAlignment: 'outside', effects: [{ id: generateUuid(), type: 'drop-shadow', x: -100, y: 0, blur: 0, color: '#ff0000' }] };
	const glass: CanvasShape = { ...base, id: generateUuid(), fill: '#ffffff20', effects: [createCanvasEffect('background-blur')] };
	const text = exportCanvasSvg(documentFromShapes([path, glass]));
	const svg = new browser.window.DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
	const [left, top, width, height] = svg.getAttribute('viewBox')!.split(' ').map(Number);
	assert.ok(left <= -120 && left + width >= 120 && top <= -20 && top + height >= 120);
	assert.ok(!decodeURIComponent(text).includes('data-shape-id'));
});

test('Progressive blur edits normalized positions with keyboard and cancels a drag inside a rotated scaled group', async () => {
	const { canvasEffects } = await import('../../contrib/canvas/common/model/canvasEffects.js');
	using view = createView(); view.layout({ width: 800, height: 600 });
	const model = view.editor.workingCopy.model;
	const effect = { id: generateUuid(), type: 'layer-blur' as const, blur: 24, progressive: { startBlur: 0, start: { x: .5, y: 0 }, end: { x: .5, y: 1 } } };
	const child: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 10, y: 10, width: 100, height: 50, rotation: 0, fill: '#00000080', effects: [effect] };
	const group: CanvasShape = { id: generateUuid(), kind: 'group', x: 100, y: 80, width: 240, height: 140, contentWidth: 120, contentHeight: 70, rotation: 90, fill: '#ffffff', children: [child] };
	model.replace(documentFromShapes([group])); view.editor.selectShape(child.id);
	await clickAction({ domNode: view.propertiesDomNode }, 'Edit blur on canvas');
	assert.equal(view.domNode.querySelectorAll('[data-blur-handle]').length, 3);
	const read = () => canvasEffects(flattenCanvasShapes(model.value.shapes).find(shape => shape.id === child.id)!)[0];
	pressCanvas(view, 'ArrowRight');
	assert.deepEqual(read(), { ...effect, progressive: { ...effect.progressive, end: { x: .51, y: 1 } } });
	pressCanvas(view, 'Enter'); pressCanvas(view, 'ArrowUp', { shiftKey: true });
	assert.deepEqual(read(), { ...effect, progressive: { ...effect.progressive, start: { x: .5, y: -.2 }, end: { x: .51, y: 1 } } });
	model.undo(); model.undo(); assert.deepEqual(read(), effect);
	const viewport = view.domNode.querySelector<HTMLElement>('.ash-canvas-viewport')!;
	const begin = (handle = 'end') => view.domNode.querySelector(`[data-blur-handle="${handle}"]`)!.dispatchEvent(new browser.window.PointerEvent('pointerdown', {
		pointerId: 1, button: 0, isPrimary: true, clientX: 170, clientY: 150, bubbles: true
	}));
	const move = () => viewport.dispatchEvent(new browser.window.PointerEvent('pointermove', {
		pointerId: 1, button: 0, isPrimary: true, clientX: 150, clientY: 190, bubbles: true
	}));
	const before = serializeCanvasDocument(model.value);
	begin(); move(); assert.equal(serializeCanvasDocument(model.value), before);
	pressCanvas(view, 'Escape'); assert.equal(serializeCanvasDocument(model.value), before);
	assert.equal(view.domNode.querySelectorAll('[data-blur-handle]').length, 0);
	await clickAction({ domNode: view.propertiesDomNode }, 'Edit blur on canvas');
	begin(); move();
	viewport.dispatchEvent(new browser.window.PointerEvent('pointerup', { pointerId: 1, button: 0, isPrimary: true, clientX: 150, clientY: 190, bubbles: true }));
	assert.deepEqual(read(), { ...effect, progressive: { ...effect.progressive, end: { x: .7, y: 1.2 } } });
	model.undo(); assert.equal(serializeCanvasDocument(model.value), before);
	begin('axis'); move();
	viewport.dispatchEvent(new browser.window.PointerEvent('pointerup', { pointerId: 1, button: 0, isPrimary: true, clientX: 150, clientY: 190, bubbles: true }));
	const moved = read();
	assert.ok('progressive' in moved && moved.progressive);
	for (const [actual, expected] of [
		[moved.progressive.start.x, .7], [moved.progressive.start.y, .2],
		[moved.progressive.end.x, .7], [moved.progressive.end.y, 1.2]
	]) { assert.ok(Math.abs(actual - expected) < 1e-12); }
	model.undo(); assert.equal(serializeCanvasDocument(model.value), before);
	const invalid = view.propertiesDomNode.querySelector<HTMLInputElement>('[aria-label="Start blur"]')!;
	invalid.value = '-5'; invalid.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
	assert.equal(serializeCanvasDocument(model.value), before);
	chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="Effect type"]')!, 'Background blur');
	assert.deepEqual(read(), { ...effect, type: 'background-blur' });
	await view.editor.workingCopy.saveDocument();
	assert.deepEqual(await readSaved(), model.value);
});

test('Chinese progressive blur fields, descriptions and keyboard help are localized', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	const { describeCanvasEffect } = await import('../../contrib/canvas/common/model/canvasEffects.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using view = createView(); view.layout({ width: 400, height: 300 });
		const effect = { id: generateUuid(), type: 'layer-blur' as const, blur: 20, progressive: { startBlur: 0, start: { x: .5, y: 0 }, end: { x: .5, y: 1 } } };
		const shape: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 0, y: 0, width: 100, height: 100, rotation: 0, fill: '#000000', effects: [effect] };
		view.editor.workingCopy.model.replace(documentFromShapes([shape])); view.editor.selectShape(shape.id);
		for (const label of ['模糊模式', '起点模糊', '终点模糊', '模糊起点 X（%）', '模糊终点 Y（%）', '在画布上编辑模糊']) {
			assert.ok(view.propertiesDomNode.querySelector(`[aria-label="${label}"]`), label);
		}
		assert.match(describeCanvasEffect(effect), /渐进式模糊：0 至 20/u);
		assert.match(chinese.bundles.ash['sessions.design.effectsHelp'], /渐进式.*Enter.*Escape/u);
	} finally { resetNlsResolver(); }
});


await import('../../contrib/docs/browser/docsDrafts.js');
await import('../../contrib/data/browser/dataDraft.js');
await import('../../contrib/sheets/browser/sheetDraft.js');
const { ArtifactDraftService } = await import('../../contrib/artifact/browser/artifactDraftService.js');
const { ArtifactVersionHistory } = await import('../../contrib/artifact/browser/artifactVersionHistory.js');
const { workbookVersions } = await import('../../contrib/sheets/browser/sheetDraft.js');

class AutoSaveFixture extends Disposable {
	history(resource: URI) {
		return new ArtifactVersionHistory(this.files, artifactFilesRoot(this.child.get(IUserDataProfileService).currentProfile.location), resource);
	}
	readonly storage = this._register(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: generateUuid(), flushInterval: 0 }));
	beforeWrite: ((resource: URI) => Promise<void>) | undefined;
	beforeRead: ((resource: URI) => Promise<void>) | undefined;
	afterRead: (() => Promise<void>) | undefined;
	beforeReadDirectory: ((resource: URI) => void) | undefined;
	readonly fileChanges = this._register(new Emitter<IFileChangeEvent>());
	readonly files: IFileService;
	readonly child = this._register(services.createChild());
	readonly copyResource = URI.file('/design-copy.ash');
	confirmations = 0;
	saveDialogs = 0;
	constructor() {
		super();
		const fixture = this;
		const provider = this._register(new class extends InMemoryFileSystemProvider {
			override async readDirectory(resource: URI) {
				fixture.beforeReadDirectory?.(resource);
				return super.readDirectory(resource);
			}

			override async readFile(resource: URI) {
				await fixture.beforeRead?.(resource);
				const result = await super.readFile(resource);
				await fixture.afterRead?.();
				return result;
			}

			override async writeFile(resource: URI, bytes: Uint8Array, options: IFileWriteOptions): Promise<IFileWriteResult> {
				await fixture.beforeWrite?.(resource);
				return super.writeFile(resource, bytes, options);
			}
		}());
		this.files = this._register(createTestFileService(Object.assign(provider, {
			onDidChangeFiles: Event.any(provider.onDidChangeFiles, this.fileChanges.event),
		})));
		this.child.registerInstance(IFileService, this.files);
		this.child.registerInstance(IStorageService, this.storage);
		this.child.registerInstance(IFileDialogService, {
			_serviceBrand: undefined,
			pickFolderAndOpen: async () => { throw new Error('Unexpected folder open'); },
			pickWorkspaceAndOpen: async () => { throw new Error('Unexpected workspace open'); },

			pickFileToSave: unexpected,
			showSaveConfirm: async () => { this.confirmations++; throw new Error('Automatic saving must not ask to save'); },
			showSaveDialog: async () => { this.saveDialogs++; return this.copyResource; },
			showOpenDialog: async () => [this.copyResource],
		});
	}
	createDocument(): InstanceType<typeof CanvasWorkingCopy> { return this._register(this.child.createInstance(CanvasWorkingCopy, CanvasWorkspaceId.Design)); }
	get activeResource(): URI { return URI.parse(this.storage.get('artifacts.design.activeDocument', StorageScope.WORKSPACE)!); }
	async readActive(): Promise<ReturnType<typeof parseCanvasDocument>> { return readPackage(this.files, URI.joinPath(this.activeResource, 'manifest.json')); }
}

for (const kind of ['whiteboard', 'design', 'slides', 'motion'] as const) {
	test('One Ash file imports twice as separate editable ' + kind + ' artifacts', async () => {
		const { importArtifactSource } = await import('../../contrib/artifact/browser/artifactSource.js');
		using fixture = new AutoSaveFixture();
		using view = new ArtifactFixture(fixture.child);
		const frame: CanvasShape = { id: generateUuid(), kind: 'frame', clip: true, ...(kind === 'motion' && { scene: { duration: 2400 } }), children: [], fill: '#ffffff', x: 0, y: 0, width: 300, height: 180, rotation: 0 };
		const original = view.copies.createArtifactDocument(kind, [frame], 'Sender');
		assert.ok(await original.exportSource());
		const { bytes } = await fixture.files.readFileBytes(fixture.copyResource);
		const signal = new AbortController().signal;
		await importArtifactSource(view.child, bytes, signal);
		const { openLibraryAsset } = await import('../../contrib/assets/browser/assetEditor.js');
		await view.child.invokeFunction(openLibraryAsset, {
			kind: 'file', id: generateUuid(), title: 'Sender', fileName: 'Sender.ash', addedAt: Date.now(), pinned: false,
			blob: new Blob([new Uint8Array(bytes)]),
		}, [], signal);
		const copies = view.copies.managedDocuments.filter(item => item !== original && item.artifactKind);
		assert.equal(copies.length, 2);
		assert.equal(new Set([original, ...copies].map(item => item.model.value.documentId)).size, 3);
		assert.equal(new Set([original, ...copies].map(item => item.model.value.artifactId)).size, 3);
		for (const copy of copies) {
			assert.equal(copy.kind, kind);
			assert.ok(copy.savedResource!.path.endsWith('/' + kind + '/' + copy.model.value.documentId + '/manifest.json'));
			assert.deepEqual((await readPackage(fixture.files, copy.savedResource!)).shapes, original.model.value.shapes);
		}
		await copies[0].rename('Receiver');
		assert.equal(copies[1].name, 'Sender');
		assert.equal(original.name, 'Sender');
		assert.deepEqual((await fixture.files.readFileBytes(fixture.copyResource)).bytes, bytes);
	});

	test('Rust canvas is the default and hands a saved ' + kind + ' package to the next window', async () => {
		using fixture = new AutoSaveFixture();
		fixture.child.registerInstance(IArtifactWriteService, new WebArtifactWrites(navigator.locks));
		const id = generateUuid();
		const resource = URI.joinPath(artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location), kind, id);
		const frame: CanvasShape = { id: generateUuid(), kind: 'frame', clip: true, ...(kind === 'motion' && { scene: { duration: 2400 } }), children: [], fill: '#ffffff', x: 0, y: 0, width: 300, height: 180, rotation: 0 };
		using owner = fixture.child.createInstance(CanvasWorkingCopy, { kind, id, resource, shapes: [frame] });
		assert.equal(await owner.flushAutoSave(), true);
		using scope = contextKeys.createScoped(browser.window.document.createElement('section'));
		fixture.child.registerInstance(IContextKeyService, scope);
		using editor = fixture.child.createInstance(CanvasEditorWidget, browser.window.document, owner);
		assert.equal(editor.canvasDomNode.dataset.canvasEngine, 'rust');
		using reader = fixture.child.createInstance(CanvasWorkingCopy, { kind, id, resource });
		await reader.ready;
		assert.equal(reader.isReadOnly, true);
		assert.equal(reader.isDirty, false);
		assert.equal(reader.model.serialized, owner.model.serialized);
		assert.throws(() => reader.model.setTitle('Blocked'), /another window/);
		await assert.rejects(reader.deleteManagedArtifact(unexpected), /Read-only/);
		using pending = owner.model.prepareToolEdit(owner.model.version, kind, [{ type: 'update', id: frame.id, fields: { x: 30 } }], new Map());
		await owner.commitToolEdit(pending, new Map());
		owner.model.setTitle('Saved before handoff');
		assert.ok(await owner.flushAutoSave());
		const saved = owner.model.serialized;
		await reader.retryWriteAccess();
		assert.ok(reader.isReadOnly);
		editor.dispose();
		owner.dispose();
		await reader.retryWriteAccess();
		assert.equal(reader.isReadOnly, false);
		assert.equal(reader.model.serialized, saved);
		assert.equal(reader.model.canUndo, false);
		assert.equal(reader.model.getShapeEntry(frame.id)?.shape.x, 30);
		reader.model.setTitle('Next window');
		assert.ok(await reader.flushAutoSave());
		const reopened = (await readPackage(fixture.files, reader.savedResource!));
		assert.equal(reopened.title, 'Next window');
		assert.equal(reopened.documentId, id);
	});
}

test('A native release during the first canvas read reloads the committed revision before editing', async () => {
	using fixture = new AutoSaveFixture();
	const id = generateUuid();
	const resource = URI.joinPath(artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location), 'design', id);
	const writers = new WebArtifactWrites(navigator.locks);
	using released = new Emitter<void>();
	fixture.child.registerInstance(IArtifactWriteService, {
		onDidReconnect: Event.None,
		onNativeRelease(target, listener) {
			assert.equal(target.toString(), resource.toString());
			return released.event(listener);
		},
		acquire: target => writers.acquire(target),
	});
	const shape: CanvasShape = { kind: 'rectangle', id: generateUuid(), fill: '#446688', x: 1, y: 2, width: 100, height: 40, rotation: 0 };
	using owner = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource, shapes: [shape] });
	assert.ok(await owner.flushAutoSave());
	const read = new DeferredPromise<void>(), resume = new DeferredPromise<void>();
	fixture.afterRead = async () => {
		fixture.afterRead = undefined;
		await read.complete();
		await resume.p;
	};
	using reader = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource });
	const writable = new DeferredPromise<void>();
	using listener = reader.onDidChangeLabel(() => { if (!reader.isReadOnly) void writable.complete(); });
	try {
		await read.p;
		owner.model.setTitle('Native commit');
		assert.ok(await owner.flushAutoSave());
		owner.dispose();
		released.fire();
	} finally {
		await resume.complete();
	}
	await reader.ready;
	if (reader.isReadOnly) await writable.p;
	assert.equal(reader.isReadOnly, false);
	assert.equal(reader.model.value.title, 'Native commit');
	assert.equal(reader.model.canUndo, false);
	reader.model.setTitle('Window commit');
	assert.ok(await reader.flushAutoSave());
	assert.equal((await readPackage(fixture.files, reader.savedResource!)).title, 'Window commit');
});

test('Closing the last canvas reference drains the save and releases ownership while retaining local undo', async () => {
	using fixture = new AutoSaveFixture();
	const writers = new WebArtifactWrites(navigator.locks);
	fixture.child.registerInstance(IArtifactWriteService, writers);
	using copies = registerCanvasWorkingCopies(fixture.child);
	const copy = copies.createArtifactDocument('design', []);
	using first = await copies.acquire(copy.resource);
	using second = await copies.acquire(copy.resource);
	assert.ok(first && second);
	new DocumentCommands(copy.model).addShape('rectangle', { x: 10, y: 20 });
	assert.ok(await copy.flushAutoSave());
	const root = dirname(copy.savedResource!);
	first.dispose();
	assert.equal(await writers.acquire(root), undefined);
	copy.model.setTitle('Last edit');
	second.dispose();
	await copies.resolveArtifact(copy.resource);
	assert.equal(copy.isDirty, false);
	assert.equal(copy.isReadOnly, true);
	using next = await writers.acquire(root);
	assert.ok(next);
	assert.equal((await readPackage(fixture.files, copy.savedResource!)).title, 'Last edit');
	next.dispose();
	using reopened = await copies.acquire(copy.resource);
	assert.equal(reopened?.object, copy);
	assert.equal(copy.isReadOnly, false);
	assert.equal(copy.model.canUndo, true);
});

test('Cancelling a retained canvas during writer recovery releases the reacquired package', async () => {
	using fixture = new AutoSaveFixture();
	const writers = new WebArtifactWrites(navigator.locks);
	fixture.child.registerInstance(IArtifactWriteService, writers);
	using copies = registerCanvasWorkingCopies(fixture.child);
	const copy = copies.createArtifactDocument('design', []);
	using first = await copies.acquire(copy.resource);
	assert.ok(first);
	new DocumentCommands(copy.model).addShape('rectangle', { x: 10, y: 20 });
	copy.model.setTitle('Keep this revision');
	assert.ok(await copy.flushAutoSave());
	assert.ok(copy.savedRevision);
	first.dispose();
	await copies.resolveArtifact(copy.resource);
	assert.equal(copy.isReadOnly, true);
	const abort = new AbortController();
	fixture.beforeRead = async resource => {
		if (resource.toString() === copy.savedResource!.toString()) abort.abort();
	};
	await assert.rejects(copies.acquire(copy.resource, abort.signal), { name: 'CancellationError' });
	assert.equal(copy.isReadOnly, true);
	using next = await writers.acquire(dirname(copy.savedResource!));
	assert.ok(next);
	assert.equal(copy.model.value.title, 'Keep this revision');
});

test('Standalone canvas ownership follows the pane across a close and reopen', async () => {
	using fixture = new AutoSaveFixture();
	fixture.child.registerInstance(IArtifactWriteService, new WebArtifactWrites(navigator.locks));
	using copies = registerCanvasWorkingCopies(fixture.child);
	const copy = copies.getDocument(CanvasWorkspaceId.Design);
	using first = await copies.acquire(copy.resource);
	assert.ok(first);
	copy.model.setTitle('Window one');
	assert.ok(await copy.flushAutoSave());
	first.dispose();
	using second = await copies.acquire(copy.resource);
	assert.ok(second);
	assert.equal(copy.isReadOnly, false, 'Same window reopens for editing');
	assert.equal(copy.model.canUndo, true);
	second.dispose();
	using next = fixture.createDocument();
	await next.ready;
	await next.retryWriteAccess();
	assert.equal(next.isReadOnly, false, 'Second window takes over after close');
	assert.equal(next.model.value.title, 'Window one');
	next.model.setTitle('Window two');
	assert.ok(await next.flushAutoSave());
	next.dispose();
	using back = await copies.acquire(copy.resource);
	assert.equal(back?.object.model.value.title, 'Window two');
	assert.equal(copy.model.canUndo, false);
});

test('A backup from an earlier save cannot replace a newer revision on reopen', async () => {
	using fixture = new AutoSaveFixture();
	const copy = fixture.createDocument();
	copy.model.setTitle('First');
	assert.ok(await copy.flushAutoSave());
	copy.model.setTitle('Unsaved');
	const backup = copy.backup();
	copy.model.setTitle('Latest');
	assert.ok(await copy.flushAutoSave());
	const reopened = fixture.createDocument();
	await reopened.ready;
	assert.throws(() => reopened.restoreBackup(backup));
	assert.equal(reopened.model.value.title, 'Latest');
	assert.equal(reopened.isDirty, false);
});

test('Reconnecting a writer checks the saved revision and keeps a dirty backup on conflict', async () => {
	using fixture = new AutoSaveFixture();
	using disconnected = new Emitter<void>();
	using reconnected = new Emitter<void>();
	let connected = true;
	let confirmed = false;
	fixture.child.registerInstance(IDialogService, { ...services.get(IDialogService), confirm: async () => ({ confirmed }) });
	fixture.child.registerInstance(IArtifactWriteService, {
		onDidReconnect: reconnected.event,
		async acquire() {
			if (!connected) return undefined;
			return Object.assign(toDisposable(() => { }), { valid: true, onDidLose: disconnected.event });
		},
	});
	const document = fixture.createDocument();
	document.model.setTitle('Baseline');
	assert.ok(await document.flushAutoSave());
	document.model.setTitle('Offline edit');
	connected = false;
	disconnected.fire();
	assert.ok(document.isReadOnly);
	assert.equal(await document.flushAutoSave(), false);
	const backup = document.backup();
	const external = serializeCanvasDocument({ ...document.model.value, title: 'Another owner' });
	await fixture.files.writeFile({ resource: document.savedResource!, content: external });
	connected = true;
	reconnected.fire();
	await document.retryWriteAccess();
	assert.ok(document.isReadOnly);
	assert.ok(document.hasExternalChange);
	assert.equal(document.backup(), backup);
	assert.equal(await document.flushAutoSave(), false);
	assert.equal((await fixture.files.readFile(document.savedResource!)).content, external);
	assert.equal(await document.confirmDiscard(), true);
	assert.equal(document.backup(), backup);
	confirmed = true;
	assert.equal(await document.confirmDiscard(), false);
	const recovered = await readSource(fixture.files, fixture.copyResource);
	assert.equal(recovered.document.title, 'Offline edit');
	assert.equal((await fixture.files.readFile(document.savedResource!)).content, external);
	assert.equal(document.isDirty, false);
});

test('Invalid Ash archives fail before creating any artifact or directory', async () => {
	const { importArtifactSource } = await import('../../contrib/artifact/browser/artifactSource.js');
	const { encodeCanvasSource } = await import('../../contrib/canvas/browser/storage/canvasSource.js');
	using fixture = new AutoSaveFixture();
	using view = new ArtifactFixture(fixture.child);
	const copy = fixture.createDocument();
	new DocumentCommands(copy.model).addShape('rectangle', { x: 10, y: 10 });
	const parts = await encodeCanvasSource(copy);
	const bad = new Map(parts);
	const block = [...parts.keys()].find(key => key.startsWith('blocks/'))!;
	bad.set(block, new Uint8Array((parts.get(block) as Uint8Array).length));
	const signal = new AbortController().signal;
	for (const bytes of [
		new TextEncoder().encode(copy.model.serialized),
		createArtifactArchive('unknown', parts), createArtifactArchive('slides', parts),
		createArtifactArchive('design', bad), createArtifactArchive('design', new Map([...parts, ['extra', new Uint8Array()]])),
	]) await assert.rejects(importArtifactSource(view.child, ArrayBuffer.isView(bytes) ? bytes : await collectBytes(bytes), signal));
	assert.equal(view.copies.artifacts.get().size, 0);
	const home = artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location);
	await assert.rejects(fixture.files.stat(home.joinPathSegment('design')), FileNotFoundError);
});

test('A failed Ash import removes partial blocks and leaves the source intact', async () => {
	const { importArtifactSource } = await import('../../contrib/artifact/browser/artifactSource.js');
	using fixture = new AutoSaveFixture();
	using view = new ArtifactFixture(fixture.child);
	const copy = fixture.createDocument();
	new DocumentCommands(copy.model).addShape('rectangle', { x: 10, y: 10 });
	assert.ok(await copy.exportSource());
	const { bytes } = await fixture.files.readFileBytes(fixture.copyResource);
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(importArtifactSource(view.child, bytes, controller.signal));
	fixture.beforeWrite = async uri => {
		if (uri.path.includes('/design/') && uri.path.endsWith('/manifest.json')) throw new Error('Disk full');
	};
	await assert.rejects(importArtifactSource(view.child, bytes, new AbortController().signal), /Could not save imported artifact/u);
	assert.equal(view.copies.artifacts.get().size, 0);
	const home = artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location);
	assert.deepEqual(await fixture.files.readDirectory(home.joinPathSegment('design')), []);
	assert.deepEqual((await fixture.files.readFileBytes(fixture.copyResource)).bytes, bytes);
});

test('Direct canvas opens share one model and read only the requested package', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	using copies = registerCanvasWorkingCopies(fixture.child);
	const resource = URI.parse('ash-artifacts:/slides/' + fixtureCanvasIds.slides);
	const directories: string[] = [];
	const reads: string[] = [];
	fixture.beforeReadDirectory = uri => directories.push(uri.path);
	fixture.beforeRead = async uri => { reads.push(uri.path); };
	for (const invalid of [resource.with({ query: 'extra' }), resource.with({ fragment: 'extra' }), resource.with({ path: resource.path + '/extra' }), resource.with({ path: '/invalid/' + fixtureCanvasIds.slides })]) {
		assert.equal(await copies.acquire(invalid), undefined);
	}
	assert.deepEqual(reads, []);
	using references = new DisposableStore();
	const [copy, same, byId] = (await Promise.all([copies.acquire(resource), copies.acquire(resource), copies.acquire(fixtureCanvasIds.slides)])).map(reference => reference && references.add(reference).object);
	assert.ok(copy && copy.kind === 'slides');
	assert.strictEqual(copy, same);
	assert.strictEqual(copy, byId);
	assert.deepEqual(directories, []);
	assert.deepEqual(reads, [copy.savedResource!.path]);
	assert.deepEqual(copies.managedDocuments, [copy]);
	assert.deepEqual(fixture.child.get(IWorkingCopyService).get(resource), [copy]);
	references.clear();
	assert.ok(copy.isDisposed);
	assert.deepEqual(copies.managedDocuments, []);
	assert.deepEqual(fixture.child.get(IWorkingCopyService).get(resource), []);
});

test('Reopening a PowerPoint asset keeps edits to its saved deck and shares the live working copy', async () => {
	const { openPresentation } = await import('../../contrib/slides/browser/slidesImportExport.js');
	using fixture = new AutoSaveFixture();
	const id = generateUuid();
	const [slide] = createSlides();
	{
		using view = new ArtifactFixture(fixture.child);
		const deck = view.copies.createArtifactDocument('slides', createSlides(), 'Edited deck', { id });
		assert.throws(() => view.copies.createArtifactDocument('slides', [], 'Duplicate', { id }), /duplicate/);
		deck.model.applyEdit([slide]);
		assert.ok(await deck.flushAutoSave());
	}
	using view = new ArtifactFixture(fixture.child);
	const file = { kind: 'file' as const, id, fileName: 'Original.pptx', title: 'Renamed.pptx', blob: new Blob(), addedAt: 0, pinned: false };
	const open = () => openPresentation(view.child, file, new AbortController().signal);
	await open();
	const saved = view.editors.activeEditor.get()!.workingCopy;
	assert.equal(saved.name, 'Edited deck');
	assert.deepEqual(saved.model.value.shapes, [slide]);
	await open();
	assert.equal(view.editors.activeEditor.get()!.workingCopy, saved);
	assert.deepEqual(view.copies.managedDocuments, [saved]);
});

test('Artifact export follows the document kind for Design, Slides, Whiteboard and Motion', async () => {
	const { artifactExportActions } = await import('../../contrib/artifact/browser/artifactExport.js');
	const { canvasExportSource } = await import('../../contrib/canvasEditor/browser/controller/canvasFileActions.js');
	const { createMotionTemplate, motionTemplates } = await import('../../contrib/motion/common/motionTemplates.js');
	using fixture = new AutoSaveFixture();
	using copies = registerCanvasWorkingCopies(fixture.child);
	const examples = [
		['design', ['Export SVG', 'Export PNG', 'Export website'], ['svg', 'png', 'sessions.artifacts.design.exportWebsite']],
		['whiteboard', ['Export PNG', 'Export SVG'], ['png', 'svg']],
		['slides', ['Export PPTX', 'Export PDF', 'Export PNG'], ['pptx', 'pdf', 'png']],
		['motion', ['Export MP4', 'Export animated GIF', 'Export cover as PNG', 'Export SVG'], ['sessions.motion.export.mp4', 'sessions.motion.export.gif', 'sessions.motion.export.png', 'svg']],
	] as const;
	for (const [kind, labels] of examples) {
		const shapes = kind === 'motion' ? createMotionTemplate({ template: motionTemplates()[4], seconds: 5, ratio: '16:9' }) : createSlides();
		const document = copies.createArtifactDocument(kind, shapes);
		const source = canvasExportSource(document);
		assert.deepEqual(artifactExportActions(source).map(action => action.label), [...labels, 'Ash source file (.ash)'], kind);
		const { ArtifactExportSection } = await import('../../contrib/artifact/browser/artifactExportSection.js');
		using section = new ArtifactExportSection(browser.window.document);
		browser.window.document.body.append(section.element);
		using cleanupSection = toDisposable(() => section.element.remove());
		section.update(source);
		const expected = source.formats.map(format => format.property?.label ?? format.label);
		assert.deepEqual(readSelectBoxLabels(section.element.querySelector<HTMLElement>('[role="combobox"][aria-label="Export format"]')!), expected, kind);
	}
});

test('Artifact export rechecks both a retained action and a pending card choice after replacement', async () => {
	const { artifactExportActions, exportArtifact } = await import('../../contrib/artifact/browser/artifactExport.js');
	const { canvasExportSource } = await import('../../contrib/canvasEditor/browser/controller/canvasFileActions.js');
	using fixture = new AutoSaveFixture();
	using copies = registerCanvasWorkingCopies(fixture.child);
	const document = copies.createArtifactDocument('design', createSlides());
	await document.flushAutoSave();
	const source = canvasExportSource(document);
	const svg = artifactExportActions(source).find(action => action.label === 'Export SVG')!;
	assert.ok(svg.enabled);
	fixture.child.registerInstance(IQuickInputService, {
		pick: async (items: { label: string; }[]) => {
			const choice = items.find(item => item.label === svg.label);
			assert.ok(choice);
			document.model.replace({ ...document.model.value, documentId: generateUuid() });
			return choice;
		},
	} as unknown as IQuickInputService);
	await exportArtifact(fixture.child, source);
	assert.equal(svg.enabled, false);
	await svg.run();
	assert.equal(fixture.saveDialogs, 0);
});

test('Slides previews fall back to the first visible slide and restore the selected cover when shown again', () => {
	const [first, second] = createSlides();
	const deck = documentFromShapes([first, second], { mode: CanvasWorkspaceId.Slides, documentId: generateUuid(), artifactId: generateUuid(), coverFrameId: second.id });
	assert.equal(canvasPreviewScene(deck).shapes[0].id, second.id);
	const hidden = { ...deck, shapes: [first, { ...second, visible: false }] };
	assert.equal(canvasPreviewScene(hidden).shapes[0].id, first.id);
	assert.equal(hidden.coverFrameId, second.id);
	assert.equal(canvasPreviewScene({ ...hidden, shapes: deck.shapes }).shapes[0].id, second.id);
});

test('Slides PNG loads only the selected page or the library cover and ignores a removed target', async () => {
	const { artifactExportActions } = await import('../../contrib/artifact/browser/artifactExport.js');
	const { canvasExportSource } = await import('../../contrib/canvasEditor/browser/controller/canvasFileActions.js');
	using fixture = new AutoSaveFixture();
	const dialogs: string[] = [];
	fixture.child.get(IFileDialogService).showSaveDialog = async options => {
		dialogs.push(options.filters![0].extensions[0]);
		return undefined;
	};
	using view = new ArtifactFixture(fixture.child);
	const [first, second] = createSlides();
	assert.ok(second.kind === 'frame');
	const pending = [1, 2, 3].map(sourcePage => ({ ...second, id: generateUuid(), sourcePage, children: [], x: 1320 * sourcePage }));
	const deck = view.copies.createArtifactDocument('slides', [first, ...pending]);
	deck.model.setCoverFrame(pending[1].id);
	const reads: number[] = [];
	deck.setPageReader({
		...Disposable.None,
		async read(indices) {
			reads.push(...indices);
			return { frames: indices.map(() => createSlides()[1]), assets: [], media: new Map() };
		},
	});
	let current = first.id;
	const { slidesExports } = await import('../../contrib/slides/browser/slidesActions.js');
	const png = artifactExportActions({ ...canvasExportSource(deck), formats: slidesExports(deck, () => current) }).find(action => action.label === 'Export PNG')!;
	current = pending[0].id;
	await png.run();
	assert.deepEqual(reads, [1]);
	await artifactExportActions(canvasExportSource(deck)).find(action => action.label === 'Export PNG')!.run();
	assert.deepEqual(reads, [1, 2]);
	current = pending[2].id;
	deck.model.applyEdit(deck.model.value.shapes.slice(0, -1));
	await png.run();
	assert.deepEqual(reads, [1, 2]);
	assert.deepEqual(dialogs, ['png', 'png']);
});

test('Slides export includes deferred pages and removing the PowerPoint source preserves deleted pages for undo', async () => {
	const { finishPresentationImport } = await import('../../contrib/slides/browser/slidesImportExport.js');
	using fixture = new AutoSaveFixture();
	using view = new ArtifactFixture(fixture.child);
	const [first, second] = createSlides();
	assert.ok(second.kind === 'frame');
	const pending = { ...second, children: [], sourcePage: 1 };
	const deleted = { ...pending, id: generateUuid(), x: 2640, sourcePage: 2 };
	const deck = view.copies.createArtifactDocument('slides', [first, pending, deleted]);
	const reads: number[] = [];
	deck.setPageReader({
		...Disposable.None,
		async read(indices) {
			reads.push(...indices);
			return { frames: indices.map(() => createSlides()[1]), assets: [], media: new Map() };
		},
	});
	deck.model.applyEdit([first, pending]);
	await deck.exportSource();
	const { document: exported } = await readSource(fixture.files, fixture.copyResource, 'slides');
	assert.deepEqual(reads, [1]);
	assert.deepEqual(exported.shapes.map(shape => shape.id), [first.id, second.id]);
	const page = exported.shapes[1];
	assert.ok(page.kind === 'frame' && page.sourcePage === undefined && page.children.length > 0);

	await finishPresentationImport(view.child, deck.model.value.documentId);
	assert.deepEqual(reads, [1, 2]);
	assert.equal(deck.isDirty, false);
	deck.model.undo();
	const restored = deck.model.value.shapes[2];
	assert.ok(restored.kind === 'frame' && restored.id === deleted.id && restored.children.length > 0);
	assert.equal(deck.model.canUndo, false);
});

test('Canvas lookup rejects an ambiguous legacy ID and checks the package identity and mode before publishing', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	const profile = fixture.child.get(IUserDataProfileService).currentProfile.location;
	await prepareArtifactFixtures(fixture.files, profile);
	const home = artifactFilesRoot(profile);
	const id = fixtureCanvasIds.design;
	const wrongId = generateUuid();
	const source = URI.joinPath(home, 'design', id);
	await fixture.files.copy(source, URI.joinPath(home, 'motion', id));
	await fixture.files.copy(source, URI.joinPath(home, 'slides', id));
	await fixture.files.copy(source, URI.joinPath(home, 'design', wrongId));
	using copies = registerCanvasWorkingCopies(fixture.child);
	for (const target of [id, managedArtifactResource('slides', id), managedArtifactResource('design', wrongId)]) {
		assert.equal(await copies.resolveArtifact(target), undefined);
		assert.equal(await copies.acquire(target), undefined);
	}
	assert.equal(copies.artifacts.get().size, 0);
	assert.deepEqual(copies.managedDocuments, []);
	using valid = await copies.acquire(managedArtifactResource('design', id));
	assert.equal(valid?.object.model.value.documentId, id);
});

test('The Library ignores non-package restore targets and observes a later standalone edit', async () => {
	using fixture = new AutoSaveFixture();
	fixture.storage.store('artifacts.design.activeDocument', URI.file('/other.tmp').toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = new ArtifactFixture(fixture.child);
	await view.copies.listArtifacts();
	assert.equal(view.copies.observeDocument(CanvasWorkspaceId.Design).document.get(), undefined);
	assert.deepEqual(view.copies.managedDocuments, []);
	const design = view.copies.getDocument(CanvasWorkspaceId.Design);
	new DocumentCommands(design.model).addFrame({ x: 0, y: 0 });
	assert.ok(await design.flushAutoSave());
	assert.equal(view.page.domNode.querySelectorAll('.ash-artifacts-card.design').length, 1);
	assert.deepEqual(view.copies.managedDocuments, [design]);

	fixture.storage.store('artifacts.design.activeDocument', dirname(design.savedResource!).toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	view.dispose();
	using restored = registerCanvasWorkingCopies(fixture.child);
	const current = restored.observeDocument(CanvasWorkspaceId.Design);
	await current.ready;
	const copy = current.document.get();
	assert.ok(copy);
	await copy.ready;
	assert.equal(copy.model.value.shapes.length, 1);
	assert.deepEqual(restored.managedDocuments, [copy]);
});

test('Browsing forty packages reads manifests without opening models or their media', async () => {
	using fixture = new AutoSaveFixture();
	const profile = fixture.child.get(IUserDataProfileService).currentProfile.location;
	const { fixtureCanvasIds, prepareArtifactFixtures } = await import('./fixtures/artifactExamples.contribution.js');
	await prepareArtifactFixtures(fixture.files, profile);
	const home = artifactFilesRoot(profile).joinPathSegment('design');
	const bytes = new Uint8Array([4, 2, 6]);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const version = { id: generateUuid(), sha256, path: 'assets/' + sha256, mediaType: 'image/png' as const, width: 1, height: 1 };
	const original = parseCanvasDocument((await fixture.files.readFile(URI.joinPath(home, fixtureCanvasIds.design, 'manifest.json'))).content);
	for (let index = 0; index < 36; index++) {
		const documentId = generateUuid();
		const folder = home.joinPathSegment(documentId);
		await fixture.files.createDirectory(folder);
		// Two distinct version IDs use the same verified package bytes.
		const assets = index ? [] : [{ id: generateUuid(), name: 'Cover', versions: [version, { ...version, id: generateUuid() }] }];
		if (!index) {
			await fixture.files.createDirectory(folder.joinPathSegment('assets'));
			await fixture.files.writeFileBytes(URI.joinPath(folder, version.path), bytes);
		}
		await fixture.files.writeFile({
			resource: folder.joinPathSegment('manifest.json'),
			content: serializeCanvasDocument({ ...original, documentId, title: 'Copy ' + index, assets }),
		});
	}

	const reads: string[] = [];
	const directories: string[] = [];
	fixture.beforeRead = async resource => { reads.push(resource.path); };
	fixture.beforeReadDirectory = directory => directories.push(directory.path);
	{
		using cold = fixture.child.createInstance(CanvasWorkingCopyService);
		using slides = await cold.acquire(managedArtifactResource('slides', fixtureCanvasIds.slides));
		assert.ok(slides);
		await fixture.files.writeFile({ resource: URI.file('/unrelated.txt'), content: 'unchanged' });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepEqual(directories, []);
		assert.deepEqual(reads, [slides.object.savedResource!.path]);
		assert.deepEqual(cold.managedDocuments, [slides.object]);
	}
	reads.length = 0;
	using copies = registerCanvasWorkingCopies(fixture.child);
	const workingCopies = fixture.child.get(IWorkingCopyService);
	const registered: string[] = [];
	using listener = workingCopies.onDidRegister(copy => registered.push(copy.resource.path));
	const entries = await copies.listArtifacts();
	assert.equal(entries.length, 40);
	assert.equal(directories.length, 4);
	assert.equal(reads.length, 40);
	assert.ok(reads.every(path => path.endsWith('/manifest.json')));
	assert.deepEqual(registered, []);
	assert.deepEqual(copies.managedDocuments, []);
	const cover = entries.find(entry => entry.name === 'Copy 0')!;
	reads.length = 0;
	const { restoreArtifactEntry } = await import('../../common/artifactEditors.js');
	const restored = await restoreArtifactEntry(fixture.child, { resource: cover.resource, editorId: CanvasEditor.ID });
	assert.equal(restored?.editorInput?.label, cover.name);
	assert.equal(reads.length, 0);
	assert.equal(registered.length, 0);
	using ref = await copies.acquire(cover.resource);
	assert.deepEqual(ref?.object.readMedia(version), bytes);
	assert.equal(reads.length, 2);
	assert.ok(reads.every(path => path.includes(cover.id)));
	assert.deepEqual(registered, [cover.resource.path]);
});

test('A pinned canvas restores its own label without listing other artifacts or retaining a model', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	using copies = registerCanvasWorkingCopies(fixture.child);
	using accessibility = new AccessibilityService({ root: browser.window.document.body, configurationService: configuration, contextKeyService: contextKeys });
	fixture.child.registerInstance(IAccessibilityService, accessibility);
	const reads: string[] = [];
	const directories: string[] = [];
	fixture.beforeReadDirectory = uri => directories.push(uri.path);
	fixture.beforeRead = async uri => { reads.push(uri.path); };
	const id = fixtureCanvasIds.slides;
	fixture.storage.store('sessions.artifacts.pinned', JSON.stringify(['canvas:' + id]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const ready = new DeferredPromise<void>();
	using observed = copies.artifacts.onDidChange(() => { if (copies.artifacts.get().has(id)) void ready.complete(); });
	using pins = fixture.child.createInstance(ArtifactPinService);
	await ready.p;
	assert.deepEqual(directories, []);
	assert.equal(reads.length, 1);
	assert.ok(reads[0].endsWith('/slides/' + id + '/manifest.json'));
	assert.deepEqual(copies.managedDocuments, []);
	assert.ok(CommandsRegistry.hasCommand('sessions.artifacts.pinned.canvas.' + id));
	pins.setPinned({ type: 'canvas', id }, false);
	assert.ok(!CommandsRegistry.hasCommand('sessions.artifacts.pinned.canvas.' + id));
});

test('A canvas card holds its model for Export and Share and releases it on cancellation or failure', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	using copies = registerCanvasWorkingCopies(fixture.child);
	const { createArtifactCatalogSources } = await import('../../contrib/artifact/browser/artifactCatalog.js');
	const id = fixtureCanvasIds.slides;
	const [source] = createArtifactCatalogSources(fixture.child, [{ type: 'canvas', id }]);
	const entry = await copies.resolveArtifact(id);
	const [card] = source.cards.get();
	assert.equal(card.editorResource?.toString(), entry?.resource.toString());
	assert.deepEqual(copies.managedDocuments, []);
	assert.ok(card.export);
	let picked = false;
	fixture.child.registerInstance(IQuickInputService, {
		pick: async (items: { label: string; }[]) => {
			picked = true;
			assert.equal(copies.managedDocuments.length, 1);
			assert.deepEqual(items.map(item => item.label), ['Export PPTX', 'Export PDF', 'Export PNG', 'Ash source file (.ash)']);
			return undefined;
		},
	} as unknown as IQuickInputService);
	await card.export();
	assert.ok(picked);
	assert.equal(fixture.saveDialogs, 0);
	assert.deepEqual(copies.managedDocuments, []);
	assert.ok(card.shareSource && 'withSource' in card.shareSource);
	await assert.rejects(card.shareSource.withSource(async share => {
		assert.equal(share.resource.toString(), card.shareSource?.resource.toString());
		assert.equal(share.title, card.title);
		assert.equal(share.isCurrent?.(), true);
		using second = await copies.acquire(id);
		assert.deepEqual(copies.managedDocuments, [second?.object]);
		throw new Error('Share failed');
	}), /Share failed/u);
	assert.deepEqual(copies.managedDocuments, []);
	const abort = new AbortController();
	fixture.beforeRead = async () => abort.abort();
	await assert.rejects(async () => card.createPreview!(browser.window.document, abort.signal), { name: 'CancellationError' });
	assert.deepEqual(copies.managedDocuments, []);
	assert.deepEqual(fixture.child.get(IWorkingCopyService).get(entry!.resource), []);
});

test('A cancelled canvas read cannot hold up another editor or publish the unfinished model', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	using copies = registerCanvasWorkingCopies(fixture.child);
	const resource = managedArtifactResource('slides', fixtureCanvasIds.slides);
	const blocked = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const abort = new AbortController();
	fixture.beforeRead = async () => {
		fixture.beforeRead = undefined;
		await blocked.complete();
		await release.p;
	};
	const pending = copies.acquire(resource, abort.signal);
	await blocked.p;
	try {
		const editor = copies.acquire(resource);
		abort.abort();
		await assert.rejects(pending, { name: 'CancellationError' });
		using reference = await editor;
		assert.ok(reference);
		assert.deepEqual(fixture.child.get(IWorkingCopyService).get(resource), [reference.object]);
	} finally { await release.complete(); }
	assert.deepEqual(copies.managedDocuments, []);
});

test('A failed canvas mount releases the toolbar and document before the pane is reused', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	const { ArtifactEditorTitle } = await import('../../contrib/artifact/browser/artifactEditorTitle.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	using view = new ArtifactFixture(fixture.child);
	using pane = view.createCanvasPane();
	const input = { resource: managedArtifactResource('design', fixtureCanvasIds.design), editorId: CanvasEditor.ID };
	const signal = new AbortController().signal;
	const setTitleActions = ArtifactEditorTitle.prototype.setTitleActions;
	let header: HTMLElement | undefined;
	ArtifactEditorTitle.prototype.setTitleActions = function () {
		header = this.domNode;
		throw new Error('Toolbar mount failed');
	};
	try {
		await assert.rejects(pane.setInput(input, signal), /Toolbar mount failed/u);
	} finally {
		ArtifactEditorTitle.prototype.setTitleActions = setTitleActions;
	}
	assert.ok(header);
	assert.equal(header.childElementCount, 0);
	assert.equal(CanvasWorkspace.getFocused(header), undefined);
	assert.deepEqual(fixture.child.get(IWorkingCopyService).get(input.resource), []);
	await pane.setInput(input, signal);
	assert.strictEqual(pane.getTitleControl(), header);
});

test('Canvas pane references survive hiding, share edits and release clean inputs on reuse', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	using view = new ArtifactFixture(fixture.child);
	view.child.registerSingleton(IShareLinkService, () => { throw new Error('Editing a canvas must not resolve the sharing service'); });
	const slides = { resource: managedArtifactResource('slides', fixtureCanvasIds.slides), editorId: CanvasEditor.ID };
	const design = { resource: managedArtifactResource('design', fixtureCanvasIds.design), editorId: CanvasEditor.ID };
	const signal = new AbortController().signal;
	using first = view.createCanvasPane();
	using second = view.createCanvasPane();
	await Promise.all([first.setInput(slides, signal), second.setInput(slides, signal)]);
	first.setVisible(true);
	const initial = view.editors.activeEditor.get()!;
	second.setVisible(true);
	assert.notEqual(initial, view.editors.activeEditor.get());
	const deck = initial.workingCopy;
	assert.strictEqual(deck, view.editors.activeEditor.get()?.workingCopy);
	first.setVisible(false);
	second.clearInput();
	assert.equal(deck.isDisposed, false);
	first.setVisible(true);
	assert.strictEqual(view.editors.activeEditor.get(), initial);
	const header = first.getTitleControl();
	await first.setInput(design, signal);
	assert.strictEqual(first.getTitleControl(), header);
	assert.equal(deck.isDisposed, true);
	assert.deepEqual(fixture.child.get(IWorkingCopyService).get(slides.resource), []);
	first.setVisible(true);
	const edited = view.editors.activeEditor.get()!.workingCopy;
	const shapes = edited.model.value.shapes;
	new DocumentCommands(edited.model).addFrame({ x: 0, y: 0 });
	first.clearInput();
	assert.equal(edited.isDisposed, false);
	assert.ok(await edited.flushAutoSave());
	await second.setInput(design, signal);
	second.setVisible(true);
	assert.strictEqual(view.editors.activeEditor.get()?.workingCopy, edited);
	edited.model.undo();
	assert.deepEqual(edited.model.value.shapes, shapes);
	assert.ok(await edited.flushAutoSave());
});

test('Canvas discovery tolerates a failed directory, retries it and never republishes a deleted entry', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	using copies = registerCanvasWorkingCopies(fixture.child);
	fixture.beforeReadDirectory = uri => {
		if (uri.path.endsWith('/design')) throw new Error('Design offline');
	};
	const blocked = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	fixture.beforeRead = async uri => {
		if (uri.path.includes(fixtureCanvasIds.whiteboard)) { await blocked.complete(); await release.p; }
	};
	const listing = copies.listArtifacts();
	await blocked.p;
	try {
		assert.equal(copies.isRestoring.get(), true);
		using current = await copies.acquire(managedArtifactResource('motion', fixtureCanvasIds.motion));
		assert.ok(current);
		await copies.deleteArtifactDocument(current.object);
		assert.equal(current.object.isDisposed, true);
		assert.equal(await copies.acquire(current.object.resource), undefined);
	} finally {
		await release.complete();
	}
	assert.deepEqual((await listing).map(item => item.kind).sort(), ['slides', 'whiteboard']);
	assert.equal(copies.isRestoring.get(), false);
	fixture.beforeReadDirectory = undefined;
	assert.deepEqual((await copies.listArtifacts()).map(item => item.kind).sort(), ['design', 'slides', 'whiteboard']);
	assert.deepEqual(copies.managedDocuments, []);
});

test('An unavailable Design directory does not prevent opening a Motion document', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureCanvasIds } = await import('./fixtures/artifactExamples.contribution.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	fixture.beforeReadDirectory = uri => {
		if (uri.path.endsWith('/design')) throw new Error('Design directory unavailable');
	};
	using copies = registerCanvasWorkingCopies(fixture.child);
	using reference = await copies.acquire(fixtureCanvasIds.motion);
	const copy = reference?.object;
	assert.equal(copy?.kind, 'motion');
	assert.equal(copy?.mode, CanvasWorkspaceId.Motion);
});

test('External writes recheck only the affected canvas manifest', async () => {
	using fixture = new AutoSaveFixture();
	using copies = registerCanvasWorkingCopies(fixture.child);
	const first = copies.createArtifactDocument('slides', createSlides());
	const second = copies.createArtifactDocument('slides', createSlides());
	assert.ok(await first.flushAutoSave());
	assert.ok(await second.flushAutoSave());
	const reads: string[] = [];
	fixture.beforeRead = async uri => { reads.push(uri.path); };
	await fixture.files.writeFile({ resource: URI.file('/unrelated.txt'), content: 'unrelated' });
	const changed = new DeferredPromise<void>();
	using listener = Event.once(first.onDidChangeExternalChange)(() => changed.complete());
	await fixture.files.writeFile({ resource: first.savedResource!, content: serializeCanvasDocument({ ...first.model.value, title: 'External title' }) });
	await changed.p;
	assert.deepEqual(reads, [first.savedResource!.path]);
	assert.equal(first.hasExternalChange, true);
	assert.equal(second.hasExternalChange, false);
});

test('External canvas checks coalesce package moves and include all saved copies for unscoped events', async () => {
	using fixture = new AutoSaveFixture();
	using copies = registerCanvasWorkingCopies(fixture.child);
	const first = copies.createArtifactDocument('slides', createSlides());
	const second = copies.createArtifactDocument('slides', createSlides());
	assert.ok(await first.flushAutoSave());
	assert.ok(await second.flushAutoSave());
	const packageRoot = dirname(first.savedResource!);
	const reads: string[] = [];
	fixture.beforeRead = async uri => { reads.push(uri.path); };
	const changed = new DeferredPromise<void>();
	using listener = Event.once(first.onDidChangeExternalChange)(() => changed.complete());
	await fixture.files.rename(packageRoot, URI.joinPath(dirname(packageRoot), 'moved'), 'error');
	fixture.fileChanges.fire({ resources: [packageRoot] });
	fixture.fileChanges.fire({ resources: [first.savedResource!] });
	await changed.p;
	assert.deepEqual(reads, [first.savedResource!.path]);
	assert.equal(first.hasExternalChange, true);
	assert.equal(second.hasExternalChange, false);

	reads.length = 0;
	fixture.fileChanges.fire({ resources: undefined });
	fixture.fileChanges.fire({ resources: undefined });
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(reads.sort(), [first.savedResource!.path, second.savedResource!.path].sort());
});

test('External canvas checks disregard stale reads after a later conflict', async () => {
	using fixture = new AutoSaveFixture();
	using copies = registerCanvasWorkingCopies(fixture.child);
	const copy = copies.createArtifactDocument('slides', createSlides());
	assert.ok(await copy.flushAutoSave());
	const started = new DeferredPromise<void>();
	const resume = new DeferredPromise<void>();
	fixture.afterRead = async () => {
		fixture.afterRead = undefined;
		await started.complete();
		await resume.p;
	};
	fixture.fileChanges.fire({ resources: [copy.savedResource!] });
	await started.p;
	const changed = new DeferredPromise<void>();
	using listener = Event.once(copy.onDidChangeExternalChange)(() => changed.complete());
	await fixture.files.writeFile({ resource: copy.savedResource!, content: serializeCanvasDocument({ ...copy.model.value, title: 'Changed' }) });
	await changed.p;
	await resume.complete();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(copy.hasExternalChange, true);
});

test('Canvas working copies resolve by resource and survive a page hide without a mounted editor', async () => {
	using fixture = new AutoSaveFixture();
	using copies = registerCanvasWorkingCopies(fixture.child);
	const design = copies.createArtifactDocument('design', []);
	const motion = copies.createArtifactDocument('motion', []);
	const standalone = copies.getDocument(CanvasWorkspaceId.Design);
	assert.equal(motion.mode, CanvasWorkspaceId.Motion);
	assert.equal(motion.kind, 'motion');
	assert.notEqual(motion, design);
	assert.notEqual(standalone, design);
	for (const copy of [standalone, design, motion]) {
		using reference = await copies.acquire(copy.resource);
		assert.equal(reference?.object, copy);
		assert.deepEqual(fixture.child.get(IWorkingCopyService).get(copy.resource), [copy]);
	}
	assert.equal(await copies.acquire(design.resource.with({ path: '/motion/' + design.model.value.documentId })), undefined);
	assert.equal(await copies.acquire(design.resource.with({ scheme: 'file' })), undefined);
	new DocumentCommands(design.model).addFrame({ x: 0, y: 0 });
	const reload = new browser.window.Event('beforeunload', { cancelable: true });
	browser.window.dispatchEvent(reload);
	assert.ok(reload.defaultPrevented);
	// Capture the pagehide flush before the normal autosave timer can run.
	const flush = design.flushAutoSave.bind(design);
	let pending: Promise<boolean> | undefined;
	design.flushAutoSave = () => pending = flush();
	browser.window.dispatchEvent(new browser.window.Event('pagehide'));
	assert.equal(await pending, true);
	assert.ok(design.savedRevision);
	assert.equal(design.isDirty, false);
	const afterSave = new browser.window.Event('beforeunload', { cancelable: true });
	browser.window.dispatchEvent(afterSave);
	assert.equal(afterSave.defaultPrevented, false);
	using reopened = await copies.acquire(design.resource);
	assert.equal(reopened?.object, design);
	copies.dispose();
	assert.equal(design.isDisposed, true);
	assert.deepEqual(fixture.child.get(IWorkingCopyService).get(design.resource), []);
});

test('Artifact fixtures restore as ordinary editable documents and never overwrite edits or deleted work', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures, fixtureDraftIds } = await import('./fixtures/artifactExamples.contribution.js');
	const profile = fixture.child.get(IUserDataProfileService).currentProfile.location;
	const home = artifactFilesRoot(profile);
	const docsFolder = home.joinPathSegment('docs').joinPathSegment(fixtureDraftIds.docs);
	await fixture.files.createDirectory(docsFolder);
	const existing = docsFolder.joinPathSegment('studio-launch.docx');
	const { createDocsPackage } = await import('../../contrib/docs/browser/docsWriter.js');
	const content = createDocsPackage('# Edited launch brief\n\nExisting Docs edits\n', browser.window.document);
	await fixture.files.writeFileBytes(existing, content);
	const docs = await prepareArtifactFixtures(fixture.files, profile);
	assert.equal(docs.toString(), existing.toString());
	assert.deepEqual((await fixture.files.readFileBytes(docs)).bytes, content);
	using view = new ArtifactFixture(fixture.child);
	const entries = await view.copies.listArtifacts();
	assert.deepEqual(entries.map(entry => entry.kind).sort(), ['design', 'motion', 'slides', 'whiteboard']);
	assert.equal(view.page.domNode.querySelectorAll('.ash-artifacts-work-grid').length, 1);
	const slides = entries.find(entry => entry.kind === 'slides')!;
	await view.runCommand('sessions.artifacts.openCanvasArtifact', slides.id);
	const deck = view.editors.activeEditor.get()!.workingCopy;
	view.click('Add slide');
	await deck.flushAutoSave();
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	await Promise.all([draftService.forKind('sheet').ready, draftService.forKind('data').ready]);
	const sheet = [...draftService.forKind('sheet').drafts.get().values()].find(draft => draft.kind === 'sheet')!;
	sheet.setCell(1, 0, 'Edited fixture');
	await draftService.rename(sheet, 'Saved budget');
	const data = [...draftService.forKind('data').drafts.get().values()].find(draft => draft.kind === 'data')!;
	await draftService.delete(data);
	await prepareArtifactFixtures(fixture.files, profile);
	using restored = new ArtifactFixture(fixture.child);
	assert.equal((await restored.copies.listArtifacts()).length, 4);
	using restoredDeck = await restored.copies.acquire(slides.resource);
	assert.equal(restoredDeck?.object.model.value.shapes.length, 3);
	using restoredDrafts = fixture.child.createInstance(ArtifactDraftService);
	await Promise.all([restoredDrafts.forKind('sheet').ready, restoredDrafts.forKind('data').ready]);
	assert.equal(restoredDrafts.forKind('data').drafts.get().size, 0);
	assert.equal(restoredDrafts.forKind('sheet').drafts.get().size, 1);
	assert.equal(restoredDrafts.forKind('sheet').drafts.get().get(sheet.id)!.rows[1][0], 'Edited fixture');
	assert.equal(restoredDrafts.forKind('sheet').drafts.get().get(sheet.id)!.title.get(), 'Saved budget');
	assert.equal(typeof sheet.createdAt, 'number');
	assert.equal(restoredDrafts.forKind('sheet').drafts.get().get(sheet.id)!.createdAt, sheet.createdAt);
});

test('A blank Design artifact saves only the chosen frame and reopens without the picker', async () => {
	using fixture = new AutoSaveFixture();
	using view = new ArtifactFixture(fixture.child);
	const draft = view.copies.createArtifactDocument('design', []);
	const id = draft.model.value.documentId;
	await view.runCommand('sessions.artifacts.openCanvasArtifact', id);
	const picker = view.page.domNode.querySelector<HTMLElement>('.ash-design-start')!;
	assert.equal(picker.hidden, false);
	assert.equal(draft.isDirty, false);
	picker.querySelector('button')!.click();
	const [frame] = draft.model.value.shapes;
	assert.equal(frame.kind, 'frame');
	assert.ok(await draft.flushAutoSave());
	view.dispose();

	using reopened = new ArtifactFixture(fixture.child);
	await reopened.runCommand('sessions.artifacts.openCanvasArtifact', id);
	assert.deepEqual(reopened.editors.activeEditor.get()!.workingCopy.model.value.shapes, [frame]);
	assert.equal(reopened.page.domNode.querySelector('.ash-design-start'), null);
});

test('Slides imports target the active placeholder and stop following it after a page change', async () => {
	using view = new ArtifactFixture();
	const [first, second] = createSlides();
	assert.ok(first.kind === 'frame');
	const slot: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 10, y: 20, width: 400, height: 200, rotation: 0, fill: '#cccccc', imagePlaceholder: true };
	const deck = view.copies.createArtifactDocument('slides', [{ ...first, children: [slot] }, second]);
	const open = (id: string) => view.runCommand('sessions.artifacts.openCanvasArtifact', deck.model.value.documentId, undefined, id);
	await open(first.id);
	const editor = view.editors.activeEditor.get()!;
	const targets: Parameters<typeof deck.imports.fromFile>[0][] = [];
	deck.imports.fromFile = async (target, kind) => {
		assert.equal(kind, 'image');
		targets.push(target);
		return undefined;
	};
	pressCanvas(editor, 'i');
	assert.equal(targets.length, 1, 'Keyboard shortcut must target the current page');
	await clickCanvasMenu(editor, 'Import image');
	assert.equal(targets.length, 2);
	for (const target of targets) {
		assert.ok('placeholderId' in target && target.placeholderId === slot.id);
		assert.equal(target.isCurrent?.(), true);
	}
	await open(second.id);
	assert.equal(targets[0].isCurrent?.(), false);
	pressCanvas(editor, 'i');
	assert.ok('frameId' in targets[2] && targets[2].frameId === second.id);
});

test('Slides keep locked and unlocked shapes intact under Design shortcuts', async () => {
	using view = new ArtifactFixture();
	const [first] = createSlides();
	assert.ok(first.kind === 'frame');
	const shape: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 10, y: 20, width: 400, height: 200, rotation: 0, fill: '#cccccc' };
	const locked = { ...shape, id: generateUuid(), locked: true };
	const deck = view.copies.createArtifactDocument('slides', [{ ...first, children: [shape, locked] }]);
	await view.runCommand('sessions.artifacts.openCanvasArtifact', deck.model.value.documentId);
	const editor = view.editors.activeEditor.get()!;
	const original = deck.model.value;
	pressCanvas(editor, 'p');
	assert.equal(editor.currentTool, CanvasTool.Select);
	for (const target of [locked, shape]) {
		editor.selectShape(target.id);
		pressCanvas(editor, 'e', { ctrlKey: true });
		pressCanvas(editor, 'f', { altKey: true, shiftKey: true });
		pressCanvas(editor, 'a', { shiftKey: true });
		pressCanvas(editor, 'k', { ctrlKey: true, altKey: true });
		pressCanvas(editor, 'b', { ctrlKey: true, altKey: true });
		assert.strictEqual(deck.model.value, original);
		assert.deepEqual(editor.selectedShapes, [target]);
		assert.equal(editor.properties.getActions().length, 0);
	}
});

test('Opening a slide link follows the same page after reordering the deck', async () => {
	using view = new ArtifactFixture();
	const deck = view.copies.createArtifactDocument('slides', createSlides());
	const { documentId, shapes } = deck.model.value;
	const open = (id: string) => view.runCommand('sessions.artifacts.openCanvasArtifact', documentId, undefined, id);
	assert.equal(await open(shapes[1].id), true);
	const current = () => view.editors.activeEditor.get()!.domNode.querySelector('.ash-sessions-design-shapes > svg')?.getAttribute('data-shape-id');
	assert.equal(current(), shapes[1].id);
	deck.model.applyEdit([shapes[1], shapes[0]]);
	assert.equal(await open(shapes[0].id), true);
	assert.equal(current(), shapes[0].id);
	assert.equal(await open(shapes[1].id), true);
	assert.equal(current(), shapes[1].id);
	assert.equal(await open(generateUuid()), false);
});

function toolDocument(shapes: readonly CanvasShape[], kind: keyof typeof canvasModes = 'slides'): string {
	return serializeCanvasDocument({ ...documentFromShapes(shapes), mode: canvasModes[kind] });
}

test('Slides tool edits retain the editable direction and later exit until motion is explicitly cleared', async () => {
	const { canvasEdits } = await import('../../contrib/canvas/common/commands/canvasEdits.js');
	const { animationRows, changeDirection, slideSteps } = await import('../../contrib/slides/common/slideAnimation.js');
	const [row] = animationRows(slideSteps(createSlides()));
	const { shape } = row;
	assert.ok(shape.motion.out);
	for (const motion of [shape.motion, changeDirection(shape, true, 3)]) {
		const saved = toolDocument([{ ...shape, motion }]);
		const next = canvasEdits('slides', saved, [{ type: 'motion', id: shape.id, duration: 715 }]);
		assert.deepEqual(next.shapes[0].motion, { ...motion, duration: 715 });
		const cleared = canvasEdits('slides', serializeCanvasDocument(next), [{ type: 'clearMotion', id: shape.id }]);
		assert.equal(cleared.shapes[0].motion, undefined);
	}
});

test('Slides appends an exit only on request and keeps identical layers independent', async () => {
	const { canvasEdits } = await import('../../contrib/canvas/common/commands/canvasEdits.js');
	const { animationRows, changeDirection, presetMotion, slideSteps } = await import('../../contrib/slides/common/slideAnimation.js');
	const [{ shape }] = animationRows(slideSteps(createSlides()));
	const primary = { ...presetMotion(shape, 'left', false), duration: 925 };
	const original = { ...shape, motion: primary };
	const other = { ...original, id: generateUuid() };
	const content = toolDocument([original, other]);
	const add = { type: 'slideExit', action: 'add', id: other.id, effect: 'grow' } as const;
	const update = { ...add, action: 'update', effect: 'pop', duration: 650 } as const;
	assert.throws(() => canvasEdits('slides', content, [update]), /separate exit/);
	assert.throws(() => canvasEdits('slides', content, [{ ...add, effect: null }]), /exit effect/);
	const next = canvasEdits('slides', content, [add]);
	assert.deepEqual(next.shapes[0].motion, primary);
	assert.deepEqual(next.shapes[1].motion, {
		...primary, out: { effect: 'grow', exit: true, step: 2, index: 0, after: false, duration: 380, delay: 0 },
	});
	assert.equal(animationRows(slideSteps(next.shapes)).length, 2);
	const saved = serializeCanvasDocument(next);
	assert.throws(() => canvasEdits('slides', saved, [add]), /no separate exit/);
	assert.throws(() => canvasEdits('slides', saved, [{ ...update, step: 1 }]), /after the primary/);
	const steps = slideSteps(canvasEdits('slides', saved, [update]).shapes);
	assert.deepEqual(steps[1].shapes.map(item => item.motion.cue?.effect), ['left', 'left']);
	assert.deepEqual(steps[2].exits?.map(item => [item.id, item.motion.cue?.effect, item.motion.duration]), [[other.id, 'pop', 650]]);
	const exitOnly = toolDocument([{ ...other, motion: changeDirection(other, true, 2) }]);
	assert.throws(() => canvasEdits('slides', exitOnly, [add]), /no separate exit/);
	assert.throws(() => canvasEdits('slides', exitOnly, [update]), /separate exit/);
});

test('Slides can edit the original exit while Type temporarily hides it', async () => {
	const { canvasEdits } = await import('../../contrib/canvas/common/commands/canvasEdits.js');
	const { animationRows, changeDirection, scheduleSlide, slideSteps } = await import('../../contrib/slides/common/slideAnimation.js');
	const [{ shape }] = animationRows(slideSteps(createSlides()));
	const motion = changeDirection(shape, true, 3);
	assert.ok(motion.out);
	const content = toolDocument([{ ...shape, motion }]);
	const edit = { type: 'slideExit' as const, action: 'update' as const, id: shape.id, duration: 680, delay: 0, easing: 'default' as const };
	const next = canvasEdits('slides', content, [edit]);
	const reopened = parseCanvasDocument(serializeCanvasDocument(next));
	const [{ shape: updated }] = animationRows(slideSteps(reopened.shapes));
	const { easing: _easing, ...previous } = motion.out;
	assert.deepEqual(updated.motion, { ...motion, out: { ...previous, duration: 680, delay: 0 } });
	assert.equal(scheduleSlide(slideSteps(reopened.shapes)).length, 1);
	const restored = changeDirection(updated, false, 3);
	const events = scheduleSlide(slideSteps([{ ...updated, motion: restored }]));
	assert.deepEqual(events.map(({ shape, click, offset }) => [shape.motion.cue?.effect, shape.motion.duration, click, offset]), [
		['rise', 380, 1, 125], ['fade', 680, 2, 0],
	]);
	for (const kind of ['motion', 'design', 'whiteboard'] as const) {
		assert.throws(() => canvasEdits(kind, toolDocument([{ ...shape, motion }], kind), [edit]), /separate exit/);
	}
	assert.throws(() => canvasEdits('slides', content, [{ ...edit, step: 1 }]), /after the primary/);
	assert.throws(() => canvasEdits('slides', content, [{ ...edit, duration: 0 }]));
	assert.throws(() => canvasEdits('slides', content, [{ type: 'clearMotion', id: shape.id }, edit]), /separate exit/);
});

test('Removing a separate Slides exit preserves the primary motion and every other layer', async () => {
	const { canvasEdits } = await import('../../contrib/canvas/common/commands/canvasEdits.js');
	const { animationRows, changeDirection, scheduleSlide, slideSteps } = await import('../../contrib/slides/common/slideAnimation.js');
	const [{ shape }] = animationRows(slideSteps(createSlides()));
	const other = { ...shape, id: generateUuid() };
	const remove = { type: 'slideExit', action: 'remove', id: shape.id } as const;
	for (const motion of [shape.motion, changeDirection(shape, true, 3)]) {
		const { out, ...primary } = motion;
		assert.ok(out);
		const content = toolDocument([{ ...shape, motion }, other]);
		const edited = canvasEdits('slides', content, [{ ...remove, effect: null, after: null }]);
		const saved = serializeCanvasDocument(edited);
		const [target, sibling] = parseCanvasDocument(saved).shapes;
		assert.deepEqual(target.motion, primary);
		assert.deepEqual(sibling, other);
		const entrance = changeDirection({ ...target, motion: target.motion }, false, 3);
		const schedule = scheduleSlide(slideSteps([{ ...target, motion: entrance }]));
		assert.deepEqual(schedule.map(({ shape, click, offset }) => [shape.motion.cue?.effect, click, offset]), [['rise', 1, 125]]);
		assert.throws(() => canvasEdits('slides', saved, [remove]), /separate exit/);
		assert.throws(() => canvasEdits('slides', content, [{ ...remove, after: false }]), /omit the effect/);
		assert.throws(() => canvasEdits('slides', content, [{ ...remove, duration: 100 }]), /omit the effect/);
		assert.throws(() => canvasEdits('motion', toolDocument([{ ...shape, motion }, other], 'motion'), [remove]), /separate exit/);
	}
});

test('Slides documents autosave, export and reopen through the artifact catalog', async () => {
	using fixture = new AutoSaveFixture();
	using lifecycle = new class extends AbstractLifecycleService { }(StartupKind.NewWindow, new NullLoggerService(), fixture.storage);
	fixture.child.registerInstance(ILifecycleService, lifecycle);
	using view = new ArtifactFixture(fixture.child);
	await view.runCommand('sessions.artifacts.openCanvasArtifact', view.copies.createArtifactDocument('slides', createSlides()).model.value.documentId);
	const deck = view.editors.activeEditor.get()!.workingCopy;
	const id = deck.model.value.documentId;
	assert.equal(deck.model.value.shapes.length, 2);
	assert.deepEqual(fixture.child.get(IWorkingCopyService).get(deck.resource), [deck]);

	const saved = new Promise<void>(resolve => {
		const listener = deck.onDidChange(() => {
			if (!deck.isDirty) {
				listener.dispose();
				resolve();
			}
		});
	});
	assert.equal(deck.isDirty, true);
	await saved;
	assert.equal(fixture.saveDialogs, 0);

	view.click('More Actions');
	assert.ok(!contextMenu!.getActions().some(action => action.label === 'Export'));
	services.get(IContextMenuService).hideContextMenu();
	await deck.exportSource();
	const { document: exported } = await readSource(fixture.files, fixture.copyResource, 'slides');
	assert.equal(exported.documentId, id);
	assert.deepEqual(exported.shapes, deck.model.value.shapes);

	view.click('Add slide');
	const unload = new browser.window.Event('beforeunload', { cancelable: true });
	browser.window.dispatchEvent(unload);
	assert.equal(unload.defaultPrevented, true);
	view.showHome();
	view.page.focus();
	assert.equal(view.page.domNode.ownerDocument.activeElement?.getAttribute('data-artifact-workspace'), `canvas:${id}`);
	await view.runCommand('sessions.artifacts.openCanvasArtifact', view.copies.createArtifactDocument('slides', createSlides()).model.value.documentId);
	const second = view.editors.activeEditor.get()!.workingCopy;
	assert.notEqual(second.model.value.documentId, id);
	assert.equal(second.model.value.shapes.length, 2);
	await lifecycle.shutdown('windowClose');
	assert.equal(deck.isDirty, false);
	assert.equal(second.isDirty, false);
	assert.equal(fixture.confirmations, 0);
	assert.deepEqual((await readSource(fixture.files, fixture.copyResource, 'slides')).document, exported);

	const expected = deck.model.value;
	view.dispose();
	using restarted = new ArtifactFixture(fixture.child);
	await restarted.copies.listArtifacts();
	assert.equal(restarted.page.domNode.querySelectorAll('.ash-artifacts-card.slides[data-artifact-workspace]').length, 2);
	using reference = await restarted.copies.acquire(id);
	const restored = reference!.object;
	await restarted.runCommand('sessions.artifacts.openCanvasArtifact', id);
	assert.equal(restarted.editors.activeEditor.get()?.workingCopy, restored);
	assert.deepEqual(restored.model.value, expected);
});

test('Artifacts accepts only standalone Ash files and rejects loose JSON', async () => {
	using fixture = new AutoSaveFixture();
	using child = fixture.child.createChild();
	const dialogs = child.get(IFileDialogService);
	const loose = URI.file('/slides.json');
	let selected = loose;
	let errorDetail: string | undefined;
	child.registerInstance(IFileDialogService, {
		...dialogs,
		showOpenDialog: async options => {
			assert.equal(options.canSelectFiles, true);
			assert.equal(options.canSelectFolders, false);
			assert.deepEqual(options.filters?.[0].extensions, ['ash']);
			return [selected];
		},
	});
	child.registerInstance(IDialogService, {
		...services.get(IDialogService),
		error: async (_message, detail) => { errorDetail = detail; },
	});
	using source = child.createInstance(CanvasWorkingCopy, CanvasWorkspaceId.Slides);
	assert.equal(source.copyTitle.value, 'Save a copy');
	new DocumentCommands(source.model).addFrame({ x: 0, y: 0 });
	await fixture.files.createDirectory(URI.file('/'));
	await fixture.files.writeFile({ resource: loose, content: serializeCanvasDocument(source.model.value) });
	assert.equal(await source.saveDocument(fixture.copyResource), true);
	using opened = child.createInstance(CanvasWorkingCopy, CanvasWorkspaceId.Slides);
	await opened.ready;
	const before = opened.model.value;
	await opened.openDocument();
	assert.match(errorDetail!, /must use the \.ash extension/u);
	assert.deepEqual(opened.model.value, before);
	selected = URI.file('/renamed.tmp');
	assert.equal(await source.saveDocument(selected), false);
	assert.match(errorDetail!, /must use the \.ash extension/u);
	await assert.rejects(fixture.files.stat(selected), FileNotFoundError);
	await fixture.files.copy(fixture.copyResource, selected);
	errorDetail = undefined;
	await opened.openDocument();
	assert.match(errorDetail!, /must use the \.ash extension/u);
	assert.deepEqual(opened.model.value, before);
	selected = URI.file('/folder.ash');
	await fixture.files.createDirectory(selected);
	errorDetail = undefined;
	await opened.openDocument();
	assert.ok(errorDetail);
	assert.deepEqual(opened.model.value, before);
});

test('Directory names ending in .ash are ignored by canvas discovery and standalone restoration', async () => {
	using fixture = new AutoSaveFixture();
	const first = fixture.createDocument();
	new DocumentCommands(first.model).addShape('rectangle', { x: 0, y: 0 });
	await first.flushAutoSave();
	const home = artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location);
	const name = first.model.value.documentId + '.ash';
	const folder = home.joinPathSegment(name);
	await fixture.files.rename(fixture.activeResource, folder, 'error');
	await fixture.files.createDirectory(home.joinPathSegment('design'));
	await fixture.files.copy(folder, URI.joinPath(home, 'design', name));
	fixture.storage.store('artifacts.design.activeDocument', folder.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const restored = fixture.createDocument();
	await restored.ready;
	assert.equal(restored.model.value.shapes.length, 0);
	assert.equal(restored.needsSaveRetry, false);
	using copies = registerCanvasWorkingCopies(fixture.child);
	assert.deepEqual(await copies.listArtifacts(), []);
});

test('Artifacts migrates a legacy Design draft pointer without relocating the saved package', async () => {
	using fixture = new AutoSaveFixture();
	const first = fixture.createDocument();
	await first.ready;
	new DocumentCommands(first.model).addShape('rectangle', { x: 0, y: 0 });
	assert.equal(await first.flushAutoSave(), true);
	const resource = fixture.activeResource.toString();
	fixture.storage.remove('artifacts.design.activeDocument', StorageScope.WORKSPACE);
	fixture.storage.store('creator.design.activeDocument', resource, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const restored = fixture.createDocument();
	await restored.ready;
	assert.equal(restored.model.value.shapes.length, 1);
	assert.equal(fixture.activeResource.toString(), resource);
	assert.equal(fixture.storage.get('creator.design.activeDocument', StorageScope.WORKSPACE), undefined);
});

test('Design automatically saves an untitled draft and restores its document and image bytes after reopening', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	const bytes = new Uint8Array([1, 2, 3]);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const asset = { id: generateUuid(), name: 'draft.png', versions: [{ id: generateUuid(), sha256, path: `assets/${sha256}`, mediaType: 'image/png' as const, width: 1, height: 1 }] };
	const image = { id: generateUuid(), kind: 'image' as const, assetId: asset.id, assetVersionId: asset.versions[0].id, crop: { x: 0, y: 0, width: 1, height: 1 }, x: 0, y: 0, width: 1, height: 1, rotation: 0, fill: '#ffffff' };
	document.restoreBackup(JSON.stringify({ manifest: serializeCanvasDocument(documentFromShapes([image], document.model.value, [asset])), media: { [sha256]: Buffer.from(bytes).toString('base64') } }));
	const saved = new Promise<void>(resolve => {
		const listener = document.onDidChange(() => { if (!document.isDirty) { listener.dispose(); resolve(); } });
	});
	await saved;
	assert.equal(document.name, 'Untitled design');
	assert.match(fixture.activeResource.path, /Artifacts\/[a-f0-9-]{36}$/u);
	assert.deepEqual(await fixture.readActive(), document.model.value);
	assert.equal(document.saveStatus, 'All changes saved');
	assert.deepEqual([fixture.confirmations, fixture.saveDialogs], [0, 0]);
	const original = document.model.value;
	document.dispose();
	const restored = fixture.createDocument();
	await restored.ready;
	assert.deepEqual(restored.model.value, original);
	assert.deepEqual(restored.readMedia(asset.versions[0]), bytes);
	assert.equal(restored.isDirty, false);
	assert.equal(restored.name, 'Untitled design');
	new DocumentCommands(restored.model).addShape('rectangle', { x: 10, y: 20 });
	assert.equal(await restored.flushAutoSave(), true);
	assert.equal((await fixture.readActive()).shapes.length, 2);
});

test('Design compares the saved document across edits, undo, redo and revert', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	await document.ready;
	document.model.setTitle('Original');
	assert.equal(await document.flushAutoSave(), true);
	document.model.setTitle('Modified');
	assert.equal(document.isDirty, true);
	document.model.undo();
	assert.equal(document.isDirty, false);
	document.model.redo();
	assert.equal(document.isDirty, true);
	document.model.setTitle('Original');
	assert.equal(document.isDirty, false);
	document.model.setTitle('Discard');
	await document.revert(new AbortController().signal);
	assert.equal(document.model.value.title, 'Original');
	assert.equal(document.isDirty, false);
	assert.equal(document.model.canUndo, false);
});

test('An interrupted binary save leaves the previous directory and its referenced blocks readable', async () => {
	using fixture = new AutoSaveFixture();
	const copy = fixture.createDocument();
	new DocumentCommands(copy.model).addShape('rectangle', { x: 12, y: 15 });
	assert.ok(await copy.flushAutoSave());
	const original = copy.model.value;
	const revision = copy.savedRevision;
	const before = (await fixture.files.readFile(copy.savedResource!)).content;
	assert.ok(canvasDirectory(before));
	copy.model.setTitle('Changed');
	fixture.beforeWrite = async file => { if (file.path.includes('/blocks/')) throw new Error('Interrupted transfer'); };
	assert.equal(await copy.flushAutoSave(), false);
	assert.equal(copy.savedRevision, revision);
	assert.equal((await fixture.files.readFile(copy.savedResource!)).content, before);
	assert.deepEqual(await fixture.readActive(), original);
	fixture.beforeWrite = undefined;
	assert.ok(await copy.flushAutoSave());
	assert.equal((await fixture.readActive()).title, 'Changed');
});

test('Viewport reads preserve offscreen paint order, sparse edits, exact picking, undo and block collection', async () => {
	using fixture = new AutoSaveFixture();
	const id = generateUuid();
	const resource = URI.joinPath(artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location), 'design', id);
	const shapes = Array.from({ length: 256 }, (_, n) => ({
		kind: 'rectangle' as const, id: generateUuid(), x: n * 100, y: 0, width: 50, height: 50, rotation: 0, fill: '#008888',
	}));
	using owner = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource, shapes });
	assert.ok(await owner.flushAutoSave());
	const manifest = owner.savedResource!;
	const directory = async () => canvasDirectory((await fixture.files.readFile(manifest)).content)!;
	const first = await directory();
	assert.equal(first.tiles?.length, 4);
	owner.dispose();
	const reads: string[] = [], writes: string[] = [];
	fixture.beforeRead = async file => { if (file.path.includes('/blocks/')) reads.push(file.path.split('/').at(-1)!); };
	fixture.beforeWrite = async file => { if (file.path.includes('/blocks/')) writes.push(file.path.split('/').at(-1)!); };
	using copy = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource });
	copy.setViewport({ x: 0, y: 0, width: 400, height: 300 });
	await copy.ready;
	assert.deepEqual(copy.model.value.shapes, shapes.slice(0, 64));
	assert.deepEqual(reads.sort(), first.blocks.slice(0, 2).map(b => b[0]).sort());
	const edit = new DocumentCommands(copy.model);
	edit.updateShape({ ...shapes[4], x: 401 });
	assert.ok(await copy.flushAutoSave());
	assert.ok(copy.hasPendingTiles);
	assert.equal(writes.length, 1);
	assert.ok(!reads.includes(first.blocks[3][0]));
	const second = await directory();
	assert.deepEqual(second.blocks.slice(2), first.blocks.slice(2));
	edit.updateShape({ ...shapes[4], x: 402 });
	assert.ok(await copy.flushAutoSave());
	assert.equal(writes.length, 2);
	const block = (digest: string) => URI.joinPath(resource, 'blocks', digest);
	await assert.rejects(fixture.files.stat(block(first.blocks[1][0])));
	assert.ok(await fixture.files.stat(block(second.blocks[1][0])));
	using editor = fixture.child.createInstance(CanvasEditorWidget, browser.window.document, copy);
	const target = { x: shapes[143].x + 5, y: 15 };
	assert.ok(copy.needsPoint(target));
	await copy.loadBoard({ ...target, width: 0, height: 0 });
	assert.equal(editor.hitTest(target, true)?.id, shapes[143].id);
	assert.ok(!copy.needsPoint(target));
	assert.ok(copy.hasPendingTiles);
	assert.equal(copy.isDirty, false);
	assert.ok(!reads.includes(first.blocks[4][0]));
	copy.model.undo();
	copy.model.undo();
	assert.equal(copy.model.value.shapes[4].x, shapes[4].x);
	const committing = new DeferredPromise<void>(), release = new DeferredPromise<void>();
	fixture.beforeWrite = async file => {
		if (file.toString() !== manifest.toString()) return;
		await committing.complete();
		await release.p;
	};
	const saving = copy.flushAutoSave();
	await committing.p;
	const expand = copy.loadBoard();
	try {
		assert.ok(copy.hasPendingTiles);
		assert.ok(!reads.includes(first.blocks[4][0]));
	} finally { await release.complete(); }
	assert.ok(await saving);
	await expand;
	assert.equal(copy.hasPendingTiles, false);
	assert.deepEqual(copy.model.value.shapes, shapes);
	assert.deepEqual((await readPackage(fixture.files, manifest)).shapes, shapes);
	assert.equal(copy.isDirty, false);
});

test('Camera movement starts a nested read before demand and never publishes from a late prediction', async () => {
	using fixture = new AutoSaveFixture();
	const id = generateUuid();
	const resource = URI.joinPath(artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location), 'design', id);
	const children = Array.from({ length: 192 }, (_, n) => ({
		kind: 'rectangle' as const, id: generateUuid(), x: n * 100, y: 0, width: 50, height: 50, rotation: 0, fill: '#008888',
	}));
	const group = {
		kind: 'group' as const, id: generateUuid(), x: 0, y: 0, width: 19200, height: 200,
		contentWidth: 19200, contentHeight: 200, rotation: 0, fill: '#ffffff', children,
	};
	using owner = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource, shapes: [group] });
	assert.ok(await owner.flushAutoSave());
	owner.dispose();
	using copy = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource });
	const view = (x: number) => ({ x, y: 0, width: 400, height: 200 });
	copy.setViewport(view(5000));
	await copy.ready;
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	let reads = 0;
	fixture.beforeRead = async file => {
		if (!file.path.includes('/blocks/')) return;
		reads++;
		void entered.complete();
		await release.p;
	};
	copy.setViewport(view(5300));
	await new Promise(resolve => setTimeout(resolve, 1));
	copy.setViewport(view(6000));
	try {
		await entered.p;
		assert.equal(copy.model.getShapeEntry(children[66].id), undefined);
		assert.ok(copy.needsPoint(children[66]));
	} finally { void release.complete(); }
	copy.setViewport(view(6500));
	await copy.loadBoard(view(6500));
	assert.equal(reads, 1);
	assert.ok(copy.model.getShapeEntry(children[66].id));
	assert.equal(copy.isDirty, false);
	assert.equal(copy.model.canUndo, false);
	await copy.loadBoard();
	assert.deepEqual(copy.model.value.shapes, [group]);
});

test('Panning evicts cold ranges but keeps selection, edits, undo and redo across saves', async () => {
	using fixture = new AutoSaveFixture();
	const id = generateUuid();
	const resource = URI.joinPath(artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location), 'design', id);
	const shapes = Array.from({ length: 640 }, (_, n) => ({
		kind: 'rectangle' as const, id: generateUuid(), x: n * 100, y: 0, width: 50, height: 50, rotation: 0, fill: '#008888',
	}));
	using owner = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource, shapes });
	assert.ok(await owner.flushAutoSave());
	const manifest = owner.savedResource!;
	const directory = canvasDirectory((await fixture.files.readFile(manifest)).content)!;
	owner.dispose();
	const reads: string[] = [];
	fixture.beforeRead = async file => { if (file.path.includes('/blocks/')) reads.push(file.path.split('/').at(-1)!); };
	using copy = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource });
	const view = (slot: number) => ({ x: slot * 6400 + 10, y: 0, width: 300, height: 250 });
	const pinned = new Set([shapes[0].id]);
	copy.setViewport(view(0), pinned);
	await copy.ready;
	const initial = copy.model.value.shapes[0];
	const pan = async (slot: number) => {
		const bounds = view(slot);
		copy.setViewport(bounds, pinned);
		await copy.loadBoard(bounds);
		assert.ok(copy.model.value.shapes.length <= 256);
		assert.ok(copy.model.getShapeEntry(shapes[slot * 64].id));
	};
	await pan(1);
	assert.equal(copy.model.value.shapes[0], initial);
	new DocumentCommands(copy.model).updateShape({ ...shapes[64], y: 5 });
	assert.ok(await copy.flushAutoSave());
	for (let i = 2; i < 8; i++) await pan(i);
	assert.equal(copy.model.getShapeEntry(shapes[64].id)?.shape.y, 5);
	assert.equal(copy.model.value.shapes[0].id, shapes[0].id);
	assert.ok(!copy.model.getShapeEntry(shapes[128].id));
	assert.ok(!copy.isDirty);
	copy.model.undo();
	await pan(8);
	assert.equal(copy.model.getShapeEntry(shapes[64].id)?.shape.y, 0);
	copy.model.redo();
	assert.ok(!copy.isDirty);
	await pan(2);
	assert.equal(reads.filter(hash => hash === directory.blocks[3][0]).length, 2);
	pinned.clear();
	await pan(9);
	assert.ok(!copy.model.getShapeEntry(shapes[0].id));
	await copy.loadBoard();
	assert.deepEqual(copy.model.value.shapes, shapes.map((s, n) => n === 64 ? { ...s, y: 5 } : s));
	assert.ok(!copy.isDirty);
});

test('Recovery uses the edited ranges from the backup even when the camera moved', async () => {
	using fixture = new AutoSaveFixture();
	const id = generateUuid();
	const resource = URI.joinPath(artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location), 'design', id);
	const shapes = Array.from({ length: 192 }, (_, n) => ({
		kind: 'rectangle' as const, id: generateUuid(), x: n * 100, y: 0, width: 50, height: 50, rotation: 0, fill: '#008888',
	}));
	using owner = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource, shapes });
	assert.ok(await owner.flushAutoSave());
	owner.dispose();
	using copy = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource });
	copy.setViewport({ x: 0, y: 0, width: 400, height: 300 });
	await copy.ready;
	new DocumentCommands(copy.model).updateShape({ ...shapes[2], y: 12 });
	const backup = copy.backup();
	copy.dispose();
	using recovered = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'design', id, resource });
	recovered.setViewport({ x: 15100, y: 0, width: 400, height: 300 });
	await recovered.ready;
	assert.equal(recovered.model.value.shapes[0].id, shapes[128].id);
	await recovered.restoreBackup(backup);
	await recovered.loadBoard();
	assert.deepEqual(recovered.model.value.shapes, shapes.map((shape, n) => n === 2 ? { ...shape, y: 12 } : shape));
	assert.ok(recovered.isDirty);
});

test('Native slide hydration does not dirty an untouched deck or lose pending slides on save', async () => {
	using fixture = new AutoSaveFixture();
	const id = generateUuid();
	const folder = URI.joinPath(artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location), 'slides', id);
	const shapes = Array.from({ length: 3 }, (_, n) => ({
		kind: 'frame' as const, id: generateUuid(), x: n * 1200, y: 0, width: 1100, height: 700, rotation: 0, clip: true, fill: '#ffffff',
		children: Array.from({ length: 160 }, (_, i) => ({ kind: 'rectangle' as const, id: generateUuid(), x: i, y: i, width: 20, height: 30, rotation: 0, fill: '#008888' })),
	}));
	using owner = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'slides', id, resource: folder, shapes });
	assert.ok(await owner.flushAutoSave());
	owner.dispose();
	const reads: string[] = [];
	fixture.beforeRead = async resource => { reads.push(resource.path); };
	using reader = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'slides', id, resource: folder });
	await reader.ready;
	assert.deepEqual(reader.model.pendingPages(), [0, 1]);
	assert.equal(reads.length, 2);
	assert.ok(await reader.loadPage(shapes[2].id));
	assert.deepEqual(reader.model.pendingPages(), [0]);
	assert.equal(reads.length, 3);
	assert.equal(reader.model.canUndo, false);
	assert.equal(reader.isDirty, false);
	reader.model.setTitle('Unsaved');
	assert.ok(await reader.loadPage(shapes[1].id));
	assert.equal(reader.isDirty, true);
	reader.model.undo();
	assert.equal(reader.isDirty, false);
	assert.deepEqual(reader.model.value.shapes, shapes);
	// Reopen with both placeholders to exercise the save path as well.
	reader.dispose();
	using editing = fixture.child.createInstance(CanvasWorkingCopy, { kind: 'slides', id, resource: folder });
	await editing.ready;
	assert.deepEqual(editing.model.pendingPages(), [0, 1]);
	editing.model.applyEdit(editing.model.value.shapes.map((shape, i) => i === 1 ? { ...shape, speakerNotes: 'Updated' } : shape));
	assert.ok(await editing.flushAutoSave());
	const saved = await readPackage(fixture.files, editing.savedResource!);
	assert.deepEqual(saved.shapes, shapes.map((shape, i) => i === 1 ? { ...shape, speakerNotes: 'Updated' } : shape));
	editing.model.undo();
	assert.deepEqual(editing.model.value.shapes, shapes);
});

test('Design drains edits made during saving without interrupting editing or asking for a path', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	let enter!: () => void;
	let release!: () => void;
	const entered = new Promise<void>(resolve => { enter = resolve; });
	const gate = new Promise<void>(resolve => { release = resolve; });
	let writes = 0;
	fixture.beforeWrite = async file => { if (file.path.endsWith('/manifest.json') && ++writes === 1) { enter(); await gate; } };
	const saving = document.flushAutoSave();
	await entered;
	assert.equal(document.isBusy, false);
	new DocumentCommands(document.model).addShape('ellipse', { x: 30, y: 40 });
	const closing = document.confirmDiscard();
	release();
	assert.deepEqual(await Promise.all([saving, closing]), [true, false]);
	assert.deepEqual(await fixture.readActive(), document.model.value);
	assert.equal(writes, 2);
	assert.equal(document.isDirty, false);
	assert.deepEqual([fixture.confirmations, fixture.saveDialogs], [0, 0]);
});

test('Design retains failed edits, refuses to close on failure and retries without a save dialog', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	using editor = fixture.child.createInstance(CanvasEditorWidget, browser.window.document, document);
	new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	fixture.beforeWrite = async () => { throw new Error('Disk full'); };
	assert.equal(await document.flushAutoSave(), false);
	assert.equal(await document.confirmDiscard(), true);
	assert.equal(document.needsSaveRetry, true);
	assert.ok(notifications.model.getNotifications().some(notification => notification.message === document.saveStatus));
	assert.equal(document.isDirty, true);
	assert.equal(document.model.value.shapes.length, 1);
	fixture.beforeWrite = undefined;
	assert.equal(await document.flushAutoSave(), true);
	assert.equal(document.needsSaveRetry, false);
	assert.equal(document.isDirty, false);
	assert.deepEqual([fixture.confirmations, fixture.saveDialogs], [0, 0]);
});

test('Design autosave preserves an externally changed package instead of overwriting it', async () => {
	using fixture = new AutoSaveFixture();
	let recoveryPrompt = false;
	fixture.child.registerInstance(IDialogService, {
		...services.get(IDialogService),
		async confirm(options) {
			assert.equal(options.primaryButton, 'Save a copy');
			recoveryPrompt = true;
			return { confirmed: false };
		},
	});
	const document = fixture.createDocument();
	new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	await document.flushAutoSave();
	const manifest = URI.joinPath(fixture.activeResource, 'manifest.json');
	const external = serializeCanvasDocument(documentFromShapes([], document.model.value));
	await fixture.files.writeFile({ resource: manifest, content: external });
	new DocumentCommands(document.model).addShape('ellipse', { x: 0, y: 0 });
	assert.equal(await document.flushAutoSave(), false);
	assert.equal((await fixture.files.readFile(manifest)).content, external);
	assert.equal(document.model.value.shapes.length, 2);
	assert.equal(document.isDirty, true);
	assert.equal(await document.confirmDiscard(), true);
	assert.equal(recoveryPrompt, true);
	assert.equal(fixture.confirmations, 0);
});

test('Cancelling a generated canvas export clears progress, writes nothing and releases the file operation', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	const progress: (number | undefined)[] = [];
	using listener = document.onDidChangeExportProgress(value => progress.push(value));
	await document.exportDocument({
		title: 'Export', filename: 'sample.bin', extension: 'bin',
		async generate(signal, report) {
			report(0.5);
			document.cancelExport();
			signal.throwIfAborted();
			return new Uint8Array([1]);
		},
	});
	assert.deepEqual(progress, [0, 0.5, undefined]);
	assert.equal(document.isFileBusy, false);
	await assert.rejects(fixture.files.readFile(fixture.copyResource), FileNotFoundError);
	await document.exportDocument({ title: 'Export', filename: 'sample.svg', extension: 'svg', content: '<svg />' });
	assert.equal((await fixture.files.readFile(fixture.copyResource)).content, '<svg />');
});

test('Design source export writes a single file and keeps the automatically saved document active', async () => {
	const { artifactExportActions } = await import('../../contrib/artifact/browser/artifactExport.js');
	const { canvasExportSource } = await import('../../contrib/canvasEditor/browser/controller/canvasFileActions.js');
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	await document.flushAutoSave();
	const active = fixture.activeResource;
	const original = document.model.value;
	assert.equal(fixture.saveDialogs, 0);
	const action = artifactExportActions(canvasExportSource(document)).find(item => item.label === 'Ash source file (.ash)')!;
	assert.ok(action.enabled);
	await action.run();
	const { document: copy } = await readSource(fixture.files, fixture.copyResource);
	assert.equal(copy.documentId, original.documentId);
	assert.deepEqual(copy.shapes, original.shapes);
	assert.deepEqual(document.model.value, original);
	assert.equal(fixture.activeResource.toString(), active.toString());
	await document.exportDocument({ title: 'Export SVG', filename: 'design.svg', extension: 'svg', content: '<svg />' });
	assert.equal(fixture.saveDialogs, 2);
	assert.equal(document.isDirty, false);
	assert.deepEqual(await fixture.readActive(), original);
});

test('cancelling a generated stream preserves the previous file and releases its temporary data', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	const original = Uint8Array.of(7);
	await fixture.files.writeFileBytes(fixture.copyResource, original, { create: true, overwrite: true });
	let disposed = false;
	let started = false;
	await document.exportDocument({
		title: 'Export MP4', filename: 'film.mp4', extension: 'mp4',
		generate: async () => ({
			size: 2,
			async *stream() {
				started = true;
				yield Uint8Array.of(1);
				document.cancelExport();
				yield Uint8Array.of(2);
			},
			async dispose() { disposed = true; },
		}),
	});
	assert.ok(started && disposed);
	assert.deepEqual((await fixture.files.readFileBytes(fixture.copyResource)).bytes, original);
	assert.equal(document.isBusy, false);
});

test('Design failed restoration keeps the original pointer and blocks replacement until retry succeeds', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	await document.flushAutoSave();
	const resource = fixture.activeResource;
	const manifest = URI.joinPath(resource, 'manifest.json');
	const original = await fixture.files.readFile(manifest);
	document.dispose();
	await fixture.files.writeFile({ resource: manifest, content: '{broken' });
	const restored = fixture.createDocument();
	await restored.ready;
	assert.equal(restored.needsSaveRetry, true);
	assert.equal(await restored.confirmDiscard(), true);
	assert.equal(fixture.activeResource.toString(), resource.toString());
	assert.equal((await fixture.files.readFile(manifest)).content, '{broken');
	using editor = fixture.child.createInstance(CanvasEditorWidget, browser.window.document, restored);
	editor.initialize();
	pressCanvas(editor, 'ContextMenu');
	assert.deepEqual(contextMenu!.getActions().map(action => action.label), ['Retry saving']);
	await fixture.files.writeFile({ resource: manifest, content: original.content });
	await clickCanvasMenu(editor, 'Retry saving');
	assert.equal(restored.needsSaveRetry, false);
	assert.deepEqual(restored.model.value, await readSaved(original.content, fixture.files, manifest));
});

test('Design tool menus switch language without changing the selected tool', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { setNlsMessages, resetNlsResolver } = await import('../../../nls.js');
	using view = createView();
	try {
		assert.ok(view.domNode.querySelector('button[aria-label="Selection tools"]'));
		setNlsMessages('zh-CN', productLanguagePackCatalogs.find(pack => pack.locale === 'zh-CN')!.bundles);
		assert.ok(view.domNode.querySelector('button[aria-label="选择工具"]'));
		setNlsMessages('en', {});
		assert.ok(view.domNode.querySelector('button[aria-label="Selection tools"]'));
	} finally {
		resetNlsResolver();
	}
});

test('Design autosave status and Slides artifact export use Chinese localization', async () => {
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { setNlsMessages, resetNlsResolver } = await import('../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsMessages('zh-CN', chinese.bundles);
	try {
		using fixture = new AutoSaveFixture();
		const document = fixture.createDocument();
		new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
		assert.equal(document.saveStatus, '正在保存…');
		await document.flushAutoSave();
		assert.equal(document.saveStatus, '所有更改已保存');
		using view = createView();
		assert.match(view.editor.getAccessibleContent(), /所有更改已保存/u);
		using creator = new ArtifactFixture(fixture.child);
		await creator.runCommand('sessions.artifacts.openCanvasArtifact', creator.copies.createArtifactDocument('slides', createSlides()).model.value.documentId);
		assert.match(creator.page.getAccessibleContent(), /工作室发布/u);
		const canvas = creator.editors.activeEditor.get()!;
		canvas.selectShapes([]);
		assert.equal(canvas.isCanvasEditing, true);
		pressCanvas(canvas, 'F10', { shiftKey: true });
		const labels = contextMenu!.getActions().map(action => action.label);
		assert.ok(!labels.includes('保存副本'));
		assert.deepEqual(labels.filter(label => label.startsWith('导出 ')), []);
		const section = canvas.properties.getExportSection();
		browser.window.document.body.append(section);
		using cleanupSection = toDisposable(() => section.remove());
		assert.equal(section.getAttribute('aria-label'), '导出');
		assert.deepEqual(readSelectBoxLabels(section.querySelector<HTMLElement>('[role="combobox"]')!), ['PPTX', 'PDF', 'PNG', 'Ash 源文件 (.ash)']);
		services.get(IContextMenuService).hideContextMenu();
	} finally { resetNlsResolver(); }
});


test('Design close drains edits from final lifecycle joins without confirming save', async () => {
	using fixture = new AutoSaveFixture();
	using lifecycle = new class extends AbstractLifecycleService { }(StartupKind.NewWindow, new NullLoggerService(), fixture.storage);
	fixture.child.registerInstance(ILifecycleService, lifecycle);
	using copies = fixture.child.createInstance(CanvasWorkingCopyService);
	const document = copies.getDocument(CanvasWorkspaceId.Design);
	const commands = new DocumentCommands(document.model);
	commands.addShape('rectangle', { x: 0, y: 0 });
	// A later shutdown participant can still commit an edit after the initial flush.
	using lateEdit = lifecycle.onWillShutdown(event => event.join(Promise.resolve().then(() => { commands.addShape('ellipse', { x: 10, y: 20 }); }), 'Finish pending edit'));
	await lifecycle.shutdown('windowClose');
	assert.equal(document.isDirty, false);
	assert.deepEqual(await fixture.readActive(), document.model.value);
	assert.equal(document.model.value.shapes.length, 2);
	assert.equal(fixture.confirmations, 0);
});

test('Design publishes a library only when explicitly requested', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	await document.flushAutoSave();
	assert.equal(fixture.saveDialogs, 0);
	await fixture.files.createDirectory(URI.file('/'));
	await document.libraries.publish();
	assert.equal(fixture.saveDialogs, 1);
	const published = JSON.parse((await fixture.files.readFile(fixture.copyResource)).content);
	assert.equal(published.kind, 'ash-design-library');
	assert.equal(published.document.documentId, document.model.value.documentId);
	assert.deepEqual(await fixture.readActive(), document.model.value);
});

test('Ash source export cancels when the document is replaced while choosing a destination', async () => {
	const { artifactExportActions } = await import('../../contrib/artifact/browser/artifactExport.js');
	const { canvasExportSource } = await import('../../contrib/canvasEditor/browser/controller/canvasFileActions.js');
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	await document.flushAutoSave();
	const action = artifactExportActions(canvasExportSource(document)).find(item => item.id === 'sessions.artifacts.exportSource')!;
	fixture.child.get(IFileDialogService).showSaveDialog = async options => {
		assert.equal(options.title, 'Ash source file (.ash)');
		assert.deepEqual(options.filters?.[0].extensions, ['ash']);
		document.model.replace({ ...document.model.value, documentId: generateUuid() });
		return fixture.copyResource;
	};
	assert.equal(await action.run(), false);
	assert.equal(action.enabled, false);
	await assert.rejects(fixture.files.stat(fixture.copyResource), FileNotFoundError);
});

test('Design source export rejects the internal directory as its destination', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	await document.flushAutoSave();
	const original = await fixture.readActive();
	assert.equal(await document.saveDocument(fixture.activeResource), false);
	assert.deepEqual(await fixture.readActive(), original);
	assert.deepEqual(document.model.value, original);
});

test('Page and fill color widgets preserve alpha, validate edits and restore their shared document history', async () => {
	using fixture = new AutoSaveFixture();
	const document = fixture.createDocument();
	using editor = fixture.child.createInstance(CanvasEditorWidget, browser.window.document, document);
	editor.initialize();
	using editors = fixture.child.createInstance(CanvasEditorService);
	fixture.child.registerInstance(ICanvasEditorService, editors);
	using pane = createPropertiesPane(fixture.child, browser.window.document.createElement('section'), 'design');
	editors.setActiveEditor(editor);
	const properties = pane.element;
	const field = (label: string): HTMLInputElement => properties.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
	const change = (label: string, value: string): void => { const input = field(label); input.value = value; input.dispatchEvent(new browser.window.Event('change')); };
	assert.equal(properties.querySelector('.ash-design-page-name, .ash-design-page-summary'), null);
	assert.equal(field('Page background color').value, 'FFFFFF');
	change('Page background color', '112233');
	change('Page background opacity (%)', '25');
	assert.equal(document.model.value.background, '#11223340');
	document.model.undo();
	assert.equal(document.model.value.background, '#112233');
	document.model.undo();
	assert.equal(document.model.value.background, undefined);
	document.model.redo(); document.model.redo();
	const version = document.model.version;
	change('Page background color', 'invalid');
	change('Page background opacity (%)', '101');
	assert.equal(document.model.version, version);
	assert.equal(field('Page background color').getAttribute('aria-invalid'), 'true');
	assert.equal(field('Page background opacity (%)').getAttribute('aria-invalid'), 'true');
	change('Page background color', 'ABCDEF');
	assert.equal(document.model.value.background, '#abcdef40');
	const id = new DocumentCommands(document.model).addShape('rectangle', { x: 0, y: 0 });
	editor.selectShape(id);
	change('Fill color', 'AABBCC');
	change('Fill opacity (%)', '40');
	assert.equal(document.model.value.shapes[0].fill, '#aabbcc66');
	assert.equal(document.model.value.background, '#abcdef40');
	assert.equal(await document.flushAutoSave(), true);
	using restored = fixture.createDocument();
	await restored.ready;
	assert.equal(restored.model.value.background, '#abcdef40');
	assert.equal(restored.model.value.shapes[0].fill, '#aabbcc66');
	const serialized = JSON.parse(serializeCanvasDocument(restored.model.value));
	serialized.artifacts[restored.model.value.artifactId].background = 'url(untrusted)';
	assert.throws(() => parseCanvasDocument(JSON.stringify(serialized)), /Invalid design composition/u);
});

test('Stroke and both shadow types share color controls, keep alpha and close pickers on selection changes', () => {
	using view = createView();
	const editor = getCanvasEditor(view.domNode)!;
	const model = editor.workingCopy.model;
	const commands = new DocumentCommands(model);
	const pathId = commands.addShape('path', { x: 0, y: 0 }); editor.selectShape(pathId);
	const field = (label: string): HTMLInputElement => view.propertiesDomNode.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
	const change = (label: string, value: string): void => { const input = field(label); input.value = value; input.dispatchEvent(new browser.window.Event('change')); };
	const button = (label: string): HTMLButtonElement => [...view.propertiesDomNode.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === label || button.textContent === label)!;
	change('Stroke color', '336699'); change('Stroke opacity (%)', '40');
	assert.equal((model.value.shapes[0] as Extract<CanvasShape, { kind: 'path'; }>).stroke, '#33669966');
	editor.undo(); assert.equal((model.value.shapes[0] as Extract<CanvasShape, { kind: 'path'; }>).stroke, '#336699');
	editor.redo(); button('Use fill color for stroke').click();
	assert.equal((model.value.shapes[0] as Extract<CanvasShape, { kind: 'path'; }>).stroke, undefined);
	button('Stroke color').click(); assert.ok(browser.window.document.querySelector('.ash-color-picker'));
	pressCanvas(view, 'r'); assert.equal(browser.window.document.querySelector('.ash-color-picker'), null);
	button('Add effect').click();
	for (const type of ['Drop shadow', 'Inner shadow']) {
		chooseSelectBox(view.propertiesDomNode.querySelector<HTMLElement>('[role="combobox"][aria-label="Effect type"]')!, type);
		change('Shadow color', '123456'); change('Shadow opacity (%)', '40');
		const effects = model.value.shapes[1].effects; assert.ok(Array.isArray(effects));
		assert.equal(effects[0].color, '#12345666');
		assert.ok(field('Shadow color').closest('.ash-color-picker-input'));
		button('Choose shadow color').click(); assert.ok(browser.window.document.querySelector('.ash-color-picker'));
		editor.setVisible(false); assert.equal(browser.window.document.querySelector('.ash-color-picker'), null);
		editor.setVisible(true);
	}
});

test('Data previews source values read-only and follows source changes without modifying the dashboard', async () => {
	using fixture = new AutoSaveFixture();
	const { DataSourcePreview } = await import('../../contrib/data/browser/dataSourcePreview.js');
	using store = fixture.child.createInstance(ArtifactDraftService);
	const data = await store.create('data');
	data.replaceSource({ rows: [['Team', 'Amount'], ['=B2', '12']] });
	const version = data.version.get();
	using preview = new DataSourcePreview(browser.window.document, data);
	assert.equal(preview.domNode.querySelector('textarea, input, [contenteditable]'), null);
	assert.equal(preview.getAccessibleContent(), 'Team\tAmount\n=B2\t12');
	assert.equal(data.version.get(), version);
	data.replaceSource({ rows: [['Other'], ['99']] }, true);
	assert.equal(preview.getAccessibleContent(), 'Other\n99');
	assert.equal(preview.domNode.querySelector('table')?.textContent, 'Other99');
	const rows = Array.from({ length: 102 }, (_, row) => Array.from({ length: 33 }, (_, column) => row ? String(row * 100 + column) : 'Field ' + column));
	data.replaceSource({ rows, header: true });
	const next = (axis: number) => preview.domNode.querySelectorAll<HTMLButtonElement>('.ash-data-pages button')[axis * 2 + 1].click();
	next(0);
	next(1);
	assert.equal(preview.getAccessibleContent(), 'Field 32\n10032\n10132');
	assert.equal(preview.domNode.querySelector('th')?.textContent, 'Field 32');
});

test('Untitled artifacts stay in memory until edited and closing only discards pristine copies', async () => {
	using fixture = new AutoSaveFixture();
	using store = fixture.child.createInstance(ArtifactDraftService);
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	const { discardUntitledArtifact, isUntitledArtifact } = await import('../../../workbench/contrib/sessions/common/untitledArtifact.js');
	const { artifactBindingKey, saveArtifactSessionBinding, readArtifactSessionBindings } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { storage, files } = fixture;
	let writes = 0;
	fixture.beforeWrite = async () => { writes++; };
	for (const kind of ['slides', 'motion', 'whiteboard', 'design'] as const) {
		const copy = canvases.createArtifactDocument(kind, []);
		await copy.rename('Title only');
		assert.ok(await copy.flushAutoSave());
		assert.equal(copy.savedRevision, undefined);
		discardUntitledArtifact(storage, copy.resource);
		assert.equal(canvases.artifacts.get().size, 0);
	}
	for (const kind of ['sheet', 'data'] as const) {
		const blank = await store.create(kind);
		if (blank.kind === 'sheet') {
			blank.toggleGridlines();
			blank.setCell(0, 0, 'Undo');
			blank.setCell(0, 0, '');
		} else blank.setHeader(true);
		await store.save(blank);
		const resource = store.resource(blank);
		await saveArtifactSessionBinding(storage, { sessionId: 'chat', threadId: 'main', kind, resource });
		assert.equal(readArtifactSessionBindings(storage).length, 1);
		assert.equal(storage.get(artifactBindingKey('chat', 'main'), StorageScope.WORKSPACE), undefined);
		discardUntitledArtifact(storage, resource);
		assert.equal(readArtifactSessionBindings(storage).length, 0);
		assert.equal(store.forKind(kind).drafts.get().size, 0);
	}
	assert.equal(writes, 0);
	const sheet = await store.create('sheet');
	const resource = store.resource(sheet);
	await saveArtifactSessionBinding(storage, { sessionId: 'chat', threadId: 'main', kind: 'sheet', resource });
	sheet.setCell(0, 0, '=1+1');
	discardUntitledArtifact(storage, resource);
	await store.save(sheet);
	assert.ok(!isUntitledArtifact(storage, resource));
	assert.ok(storage.get(artifactBindingKey('chat', 'main'), StorageScope.WORKSPACE)?.includes(sheet.id));
	sheet.setCell(0, 0, '');
	await store.save(sheet);
	assert.equal(JSON.parse((await files.readFile(resource)).content).rows[0][0], '');
	const data = await store.create('data');
	data.replaceSource({ rows: [['Amount'], ['42']] });
	await store.save(data);
	assert.match((await files.readFile(store.resource(data))).content, /Amount/u);
});

test('Restoring Artifacts skips old Data files without rewriting them or affecting Sheets', async () => {
	using fixture = new AutoSaveFixture();
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	const sheet = await draftService.create('sheet', [['Sheet content']]);
	const { newData } = await import('../../contrib/data/common/dataDocument.js');
	const data = await draftService.create('data', newData({ rows: [['Data']] }));
	const resource = draftService.resource(data);
	const content = JSON.stringify({ kind: 'data', rows: [['Old data']], dashboard: { visuals: [] } });
	await fixture.files.writeFile({ resource, content });
	using restored = fixture.child.createInstance(ArtifactDraftService);
	await Promise.all([restored.forKind('sheet').ready, restored.forKind('data').ready]);
	assert.equal(restored.forKind('data').drafts.get().has(data.id), false);
	assert.equal(restored.forKind('sheet').drafts.get().get(sheet.id)?.rows[0][0], 'Sheet content');
	assert.equal((await fixture.files.readFile(resource)).content, content);
});

test('Creating a sheet skips unrelated drafts and survives later library enumeration', async () => {
	using fixture = new AutoSaveFixture();
	using initial = fixture.child.createInstance(ArtifactDraftService);
	const saved = await initial.create('sheet', Array.from({ length: 4096 }, () => ['1', '=A1+1']));
	const reads: URI[] = [];
	fixture.beforeRead = async uri => { reads.push(uri); };
	using next = fixture.child.createInstance(ArtifactDraftService);
	const blank = await next.create('sheet');
	assert.equal(reads.length, 0);
	const catalog = next.forKind('sheet');
	assert.equal(await catalog.resolve(blank.id), blank);
	await catalog.ready;
	assert.equal(catalog.drafts.get().get(blank.id), blank);
	assert.deepEqual(catalog.drafts.get().get(saved.id)?.rows, saved.rows);
});

test('A direct Sheets open reads only its head and snapshot, preserving identity across concurrent library loads', async () => {
	using fixture = new AutoSaveFixture();
	using initial = fixture.child.createInstance(ArtifactDraftService);
	const first = await initial.create('sheet', Array.from({ length: 4096 }, () => ['1', '=A1+1']));
	const second = await initial.create('sheet', [['other']]);
	const file = initial.resource(first);
	const reads: URI[] = [];
	fixture.beforeRead = async uri => { reads.push(uri); };
	using direct = fixture.child.createInstance(ArtifactDraftService);
	const catalog = direct.forKind('sheet');
	assert.equal(await catalog.resolve(file.with({ path: '/outside/' + first.id + '.json' })), undefined);
	assert.equal(await catalog.resolve(file.with({ query: 'unexpected' })), undefined);
	assert.equal(await catalog.resolve('../' + first.id), undefined);
	assert.equal(reads.length, 0);
	const [book, same] = await Promise.all([catalog.resolve(file), catalog.resolve(first.id)]);
	assert.ok(book && book.kind === 'sheet');
	assert.strictEqual(book, same);
	assert.equal(reads.length, 2);
	assert.ok(reads.every(uri => uri.path.includes(first.id)));
	book.setCell(0, 0, '9');
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	fixture.beforeRead = async uri => {
		reads.push(uri);
		if (uri.path.includes(second.id)) { await entered.complete(); await release.p; }
	};
	const ready = catalog.ready;
	await entered.p;
	const pending = catalog.resolve(second.id);
	try {
		assert.strictEqual(await catalog.resolve(first.id), book);
		await direct.save(book);
		assert.equal(book.calculation.display(0, 1), '10');
		await direct.delete(book);
	} finally { await release.complete(); }
	await ready;
	assert.ok(!catalog.drafts.get().has(first.id));
	assert.strictEqual(await pending, catalog.drafts.get().get(second.id));
	assert.equal(reads.filter(uri => uri.path.includes(second.id)).length, 1);
});

test('Sheets expedite committed edits while coalescing typing without resaving a clean model', async () => {
	using fixture = new AutoSaveFixture();
	using store = fixture.child.createInstance(ArtifactDraftService);
	const sheet = await store.create('sheet', [['1']]);
	let writes = 0;
	fixture.beforeWrite = async () => { writes++; };
	sheet.setCell(0, 0, '2');
	sheet.setCell(0, 0, '23');
	assert.equal(writes, 0);
	sheet.finishEdit();
	sheet.setCell(0, 0, '234');
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(writes, 1);
	await store.save(sheet);
	assert.equal(JSON.parse((await fixture.files.readFile(store.resource(sheet))).content).rows[0][0], '234');
	sheet.finishEdit();
	await store.save(sheet);
	assert.equal(writes, 1);
});

test('Continuous typing in Sheets cannot starve persistence or leave a second scheduled save', async () => {
	using fixture = new AutoSaveFixture();
	using store = fixture.child.createInstance(ArtifactDraftService);
	const sheet = await store.create('sheet', [['start']]);
	mock.timers.enable({ apis: ['setTimeout'] });
	using timers = toDisposable(() => mock.timers.reset());
	let writes = 0;
	fixture.beforeWrite = async () => { writes++; };
	for (let i = 1; i <= 10; i++) {
		sheet.setCell(0, 0, String(i));
		assert.equal(writes, 0);
		mock.timers.tick(100);
	}
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(writes, 1);
	await store.save(sheet);
	assert.equal(JSON.parse((await fixture.files.readFile(store.resource(sheet))).content).rows[0][0], '10');
	mock.timers.tick(2000);
	assert.equal(writes, 1);
	sheet.setCell(0, 0, '11');
	mock.timers.tick(149);
	assert.equal(writes, 1);
	mock.timers.tick(1);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(writes, 2);
	await store.save(sheet);
});

test('Large Sheets migrate once, persist only changed cells across reopen and remove their snapshots', async () => {
	using fixture = new AutoSaveFixture();
	const { files } = fixture;
	const directory = artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location).joinPathSegment('sheets');
	await files.createDirectory(directory);
	const id = generateUuid();
	const resource = directory.joinPathSegment(id + '.json');
	const rows = Array.from({ length: 5000 }, (_, i) => [String(i), '=A' + (i + 1) + '*2']);
	await files.writeFile({ resource, content: JSON.stringify({ kind: 'sheet', rows }) });
	using store = fixture.child.createInstance(ArtifactDraftService);
	await store.forKind('sheet').ready;
	const book = store.forKind('sheet').drafts.get().get(id)!;
	assert.equal(book.kind, 'sheet');
	book.setCell(0, 0, '10');
	await store.save(book);
	const head = async () => JSON.parse((await files.readFile(resource)).content);
	const { snapshot } = await head();
	const baseline = directory.joinPathSegment(id + '.' + snapshot.id + '.snapshot');
	const writes: string[] = [];
	fixture.beforeWrite = async uri => { writes.push(uri.toString()); };
	book.setCell(4999, 0, '11');
	book.setCell(4999, 0, '12');
	await store.rename(book, 'Forecast');
	assert.deepEqual(writes, [resource.toString()]);
	assert.deepEqual((await head()).layout.sheets[0].changes, [9998, '12']);
	assert.ok((await files.readFile(resource)).content.length < 1024);
	assert.equal((await files.readFile(baseline)).revision, snapshot.revision);
	using reopened = fixture.child.createInstance(ArtifactDraftService);
	await reopened.forKind('sheet').ready;
	const next = reopened.forKind('sheet').drafts.get().get(id)!;
	assert.equal(next.kind, 'sheet');
	assert.equal(next.title.get(), 'Forecast');
	assert.equal(next.calculation.display(4999, 1), '24');
	next.setCell(4, 0, 'changed');
	await reopened.save(next);
	assert.deepEqual((await head()).snapshot, snapshot);
	next.insertLine('row', 4);
	await reopened.save(next);
	await assert.rejects(files.readFile(baseline), FileNotFoundError);
	assert.equal((await files.readDirectory(directory)).length, 2);
	await reopened.delete(next);
	assert.deepEqual(await files.readDirectory(directory), []);
});

test('Failed checkpoint publication leaves a readable head and retry includes edits during the next write', async () => {
	using fixture = new AutoSaveFixture();
	using store = fixture.child.createInstance(ArtifactDraftService);
	const sheet = await store.create('sheet', Array.from({ length: 8200 }, () => ['seed']));
	const resource = store.resource(sheet);
	const head = await fixture.files.readFile(resource);
	const directory = artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location).joinPathSegment('sheets');
	sheet.insertLine('row', 1);
	fixture.beforeWrite = async uri => { if (uri.path === resource.path) throw new Error('Disk full'); };
	await assert.rejects(store.save(sheet), /Disk full/u);
	assert.equal((await fixture.files.readFile(resource)).content, head.content);
	assert.equal((await fixture.files.readDirectory(directory)).length, 2);
	using previous = fixture.child.createInstance(ArtifactDraftService);
	await previous.forKind('sheet').ready;
	assert.equal(previous.forKind('sheet').drafts.get().get(sheet.id)?.rows.length, 8200);
	let staged = 0;
	fixture.beforeWrite = async uri => {
		if (uri.path.endsWith('.snapshot')) {
			staged++;
			sheet.setCell(1, 0, 'during');
		}
	};
	await store.save(sheet);
	assert.equal(staged, 1);
	assert.deepEqual(JSON.parse((await fixture.files.readFile(resource)).content).layout.sheets[0].changes, [1, 'during']);
	assert.equal((await fixture.files.readDirectory(directory)).length, 2);
	using reopened = fixture.child.createInstance(ArtifactDraftService);
	await reopened.forKind('sheet').ready;
	const saved = reopened.forKind('sheet').drafts.get().get(sheet.id)!;
	assert.equal(saved.rows.length, 8201);
	assert.equal(saved.rows[1][0], 'during');
});

test('Competing sheet writers cannot replace or delete a newer journal or leave a staged snapshot', async () => {
	using fixture = new AutoSaveFixture();
	using store = fixture.child.createInstance(ArtifactDraftService);
	const sheet = await store.create('sheet', Array.from({ length: 8192 }, () => ['seed']));
	using other = fixture.child.createInstance(ArtifactDraftService);
	await other.forKind('sheet').ready;
	const stale = other.forKind('sheet').drafts.get().get(sheet.id)!;
	assert.equal(stale.kind, 'sheet');
	sheet.setCell(0, 0, 'winner');
	await store.save(sheet);
	stale.setCell(1, 0, 'loser');
	await assert.rejects(other.save(stale), FileRevisionConflictError);
	stale.insertLine('row', 1);
	await assert.rejects(other.save(stale), FileRevisionConflictError);
	await assert.rejects(other.delete(stale), FileRevisionConflictError);
	const directory = artifactFilesRoot(fixture.child.get(IUserDataProfileService).currentProfile.location).joinPathSegment('sheets');
	assert.equal((await fixture.files.readDirectory(directory)).length, 2);
	using reopened = fixture.child.createInstance(ArtifactDraftService);
	await reopened.forKind('sheet').ready;
	assert.deepEqual(reopened.forKind('sheet').drafts.get().get(sheet.id)?.rows.slice(0, 2), [['winner'], ['seed']]);
});

test('Sheets and Data can save, reopen and delete different drafts with the same UUID', async () => {
	using fixture = new AutoSaveFixture();
	using store = fixture.child.createInstance(ArtifactDraftService);
	const sheet = await store.create('sheet', [['Budget']]);
	const { newData } = await import('../../contrib/data/common/dataDocument.js');
	const data = await store.create('data', newData({ rows: [['Data']] }));
	assert.ok(store.resource(sheet).path.endsWith('/sheets/' + sheet.id + '.json'));
	assert.ok(store.resource(data).path.endsWith('/data/' + data.id + '.json'));
	const resource = store.resource(data).with({ path: store.resource(data).path.replace(data.id, sheet.id) });
	await fixture.files.writeFile({ resource, content: (await fixture.files.readFile(store.resource(data))).content });
	using reopened = fixture.child.createInstance(ArtifactDraftService);
	await Promise.all([reopened.forKind('sheet').ready, reopened.forKind('data').ready]);
	const budget = reopened.forKind('sheet').drafts.get().get(sheet.id)!;
	const dashboard = reopened.forKind('data').drafts.get().get(sheet.id)!;
	assert.equal(budget.kind, 'sheet');
	assert.equal(dashboard.kind, 'data');
	await Promise.all([reopened.rename(budget, 'Expenses'), reopened.rename(dashboard, 'Overview')]);
	await reopened.delete(budget);
	assert.equal(JSON.parse((await fixture.files.readFile(resource)).content).title, 'Overview');
	await assert.rejects(fixture.files.readFile(store.resource(sheet)), FileNotFoundError);
});

test('Sheets and Data commands restore their own editor and reject each other’s resources', async () => {
	using fixture = new AutoSaveFixture();
	const { prepareArtifactFixtures } = await import('./fixtures/artifactExamples.contribution.js');
	const { IArtifactDraftService } = await import('../../contrib/artifact/common/artifactDraftService.js');
	await import('../../contrib/sheets/browser/sheets.contribution.js');
	await import('../../contrib/data/browser/data.contribution.js');
	await prepareArtifactFixtures(fixture.files, fixture.child.get(IUserDataProfileService).currentProfile.location);
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	fixture.child.registerInstance(IArtifactDraftService, draftService);
	const entries: import('../../../workbench/services/sessions/common/agentWindowService.js').IAgentWindowEntry[] = [];
	fixture.child.registerInstance(IAgentWindowService, {
		_serviceBrand: undefined,
		...Disposable.None, conversationBrowserContext: constObservable(undefined), closeConversationEditor: unexpected, setConversationVisible: unexpected, runForCurrentEntry: unexpected,
		conversationEditors: [], isConversationEditor: () => false, isConversationBrowserGroup: () => false, resolveConversationBrowserTarget: () => undefined, openConversationBrowser: unexpected, activeSidebarFile: constObservable(undefined), openSidebarFile: unexpected, openSidebarConversation: unexpected, openSessionWorkspaceFile: unexpected,
		open: unexpected, replaceEditorResource: unexpected, restore: unexpected,
		openEntry: async (entry, initialize) => { entries.push(entry); initialize?.(); },
		whenCustomViewReady: unexpected,
	});
	using commands = new CommandService(fixture.child);
	for (const kind of ['sheet', 'data'] as const) {
		const catalog = draftService.forKind(kind);
		await catalog.ready;
		const [source] = catalog.drafts.get().values();
		const resource = draftService.resource(source).toString();
		const command = kind === 'sheet' ? 'sessions.artifacts.openSheets' : 'sessions.artifacts.openData';
		const other = kind === 'sheet' ? 'sessions.artifacts.openData' : 'sessions.artifacts.openSheets';
		assert.equal(await commands.executeCommand(command, resource), true);
		assert.equal(await commands.executeCommand(command, source.id), true);
		assert.equal(await commands.executeCommand(command, `${kind}:${source.id}`), true);
		assert.equal(await commands.executeCommand(other, resource), false);
		assert.equal(await commands.executeCommand(other, `${kind}:${source.id}`), false);
		assert.equal(entries.length, 3);
		for (const entry of entries.splice(0)) {
			assert.equal(entry.editorInput?.resource.toString(), resource);
			assert.equal(entry.editorInput?.editorId, kind === 'sheet' ? 'sessions.editor.sheets' : 'sessions.editor.data');
			assert.equal(entry.detailsContainerId, `workbench.sessions.auxiliaryBar.${kind}Properties`);
			assert.equal(entry.restoreCommand, kind === 'sheet' ? 'sessions.restore.artifactsSheets' : 'sessions.restore.artifactsData');
			entry.onDidActivateEditor?.(entry.editorInput!);
		}
	}
	await commands.executeCommand('sessions.restore.artifactsSheets');
	await commands.executeCommand('sessions.restore.artifactsData');
	assert.deepEqual(entries.splice(0).map(entry => entry.editorInput?.editorId), ['sessions.editor.sheets', 'sessions.editor.data']);
	assert.equal(await commands.executeCommand('sessions.artifacts.openSheets', URI.file('/unrelated.json').toString()), false);
	assert.equal(entries.length, 0);
});

test('Connected Word documents use the live editor for bound tools and revoke access on close', async () => {
	using fixture = new AutoSaveFixture();
	const { IArtifactAutoSaveService } = await import('../../../workbench/services/sessions/common/artifactAutoSaveService.js');
	const { ArtifactAutoSaveService } = await import('../../../workbench/services/sessions/browser/artifactAutoSaveService.js');
	const { openWordDocument } = await import('../../../../../extensions/office/browser/word/api.js');
	fixture.child.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	using autoSave = fixture.child.createInstance(ArtifactAutoSaveService);
	fixture.child.registerInstance(IArtifactAutoSaveService, autoSave);
	const { docx } = await import('../../contrib/docs/test/browser/docsFixture.js');
	const { DocsWorkingCopy } = await import('../../contrib/docs/browser/docsWorkingCopy.js');
	const { IWorkingCopyBackupService, InMemoryWorkingCopyBackupService } = await import('../../../workbench/services/workingCopy/common/workingCopyBackupService.js');
	const { IFileTextModelService } = await import('../../../workbench/services/textmodelResolver/common/textModelResourceService.js');
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	using accessibility = new AccessibilityService({ root: browser.window.document.body, configurationService: configuration, contextKeyService: contextKeys });
	using hover = new HoverService(configuration, fixture.child.get(IContextViewService), fixture.child.get(IContextMenuService));
	fixture.child.registerInstance(IAccessibilityService, accessibility);
	fixture.child.registerInstance(IHoverService, hover);
	fixture.child.registerInstance(IWorkingCopyBackupService, new InMemoryWorkingCopyBackupService('docx'));
	fixture.child.registerInstance(IFileTextModelService, { acquire: unexpected } as unknown as import('../../../workbench/services/textmodelResolver/common/textModelResourceService.js').IFileTextModelService);
	const resource = URI.file('/example.docx');
	const address = { sessionId: 'session', threadId: 'docx-thread' };
	const caller = { ...address, turnId: 'edit', artifact: { type: 'bound', kind: 'docs', origin: 'chat', bindingId: 'docx' } as const };
	await fixture.files.writeFileBytes(resource, docx());
	await saveArtifactSessionBinding(fixture.storage, { ...address, resource, kind: 'docs', bindingId: 'docx' });
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const read = async () => await tools.execute(caller, { type: 'readBoundArtifact' }, signal) as { revision: string; content: string; format: string; };
	await assert.rejects(read());
	using copy = await DocsWorkingCopy.open(resource, fixture.files, browser.window.document, signal);
	const copies = fixture.child.get(IWorkingCopyService);
	using registration = copies.register(copy);
	using managed = autoSave.register(copy);
	const first = await read();
	assert.equal(first.format, 'docx');
	assert.equal(first.content, 'Friday report');
	await tools.execute(caller, { type: 'editBoundDocument', revision: first.revision, edits: [{ type: 'replace', old: 'Friday', text: 'Monday' }] }, signal);
	assert.equal(copy.model.getValue(), 'Monday report');
	assert.equal(copy.isDirty, false);
	await assert.rejects(tools.execute(caller, { type: 'editBoundDocument', revision: first.revision, edits: [{ type: 'append', text: 'Stale' }] }, signal));
	const diskText = async () => (await openWordDocument((await fixture.files.readFileBytes(resource)).bytes, browser.window.document, signal)).text;
	assert.ok(copies.isAutoSaveManaged(copy));
	copy.model.undo();
	assert.ok(copy.isDirty);
	await new Promise<void>(resolve => AshEvent.once(copy.onDidChangeDirty)(resolve));
	assert.equal(await diskText(), 'Friday report');
	copy.model.redo();
	await autoSave.flush(resource);
	assert.equal(await diskText(), 'Monday report');
	copy.model.applyOperations([{ range: copy.model.getRangeAt(0, 6), text: 'Sunday' }]);
	await autoSave.flush(resource);
	assert.equal(await diskText(), 'Sunday report');
	assert.equal(fixture.confirmations, 0);
	assert.equal(fixture.saveDialogs, 0);
	managed.dispose();
	registration.dispose();
	assert.equal(copies.isAutoSaveManaged(copy), false);
	await assert.rejects(read());
});

test('Artifact creation saves the first content and supports immediate versioned edits without opening a background chat', async () => {
	using fixture = new AutoSaveFixture();
	await import('../../contrib/canvasEditor/browser/agent/canvasDrafts.js');
	const { IArtifactDraftService } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	const { ISessionsService } = await import('../../../workbench/contrib/sessions/browser/sessionsService.js');
	const { writePendingCreationKind } = await import('../../../workbench/contrib/sessions/common/newChatDraftState.js');
	const { getActiveArtifactBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(IArtifactDraftService, draftService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	fixture.child.registerInstance(ISessionsService, { ...testSessionPanes({}), chatSelection: constObservable(undefined) } as unknown as import('../../../workbench/contrib/sessions/browser/sessionsService.js').ISessionsService);
	fixture.child.registerInstance(ICommandService, { executeCommand: unexpected } as unknown as ICommandService);
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	for (const kind of ['sheet', 'data', 'slides', 'design', 'whiteboard', 'motion'] as const) {
		const caller = { sessionId: 'session', threadId: kind, turnId: 'create', artifact: { type: 'create', kind } as const };
		const target = { session: { sessionId: caller.sessionId }, threadId: kind };
		const title = 'Example ' + kind;
		const table = kind === 'sheet' || kind === 'data';
		const id = generateUuid();
		const titleId = generateUuid();
		const animation = kind === 'motion' ? [
			{ type: 'scene' as const, id, name: 'Introduction', duration: 4200 },
			{ type: 'add' as const, id: titleId, parent: id, shape: { kind: 'text' as const, text: 'Open house', bounds: { x: 120, y: 180, width: 900, height: 240 }, fill: '#112233', font: 96 } },
			{
				type: 'motion' as const, id: titleId, duration: 1000, repeat: false, keyframes: [
					{ offset: 0, x: 120, y: 260, rotation: 0, opacity: 0 }, { offset: 1, x: 120, y: 180, rotation: 0, opacity: 1 },
				]
			},
		] : [];
		const request = {
			type: 'createArtifact', kind, title,
			content: kind === 'data' ? { type: 'data' as const, rows: [['Cost'], ['12']], header: true, queries: null, widgets: null }
				: kind === 'sheet' ? { type: 'sheet' as const, rows: [['Cost'], ['12']] } : {
					type: 'canvas' as const, edits: [{
						type: 'add' as const, id, parent: null, shape: { kind: 'frame' as const, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, fill: '#ffffff', clip: true },
					}, ...animation]
				},
		} as const;
		writePendingCreationKind(fixture.storage, target, kind);
		await assert.rejects(tools.execute(caller, { ...request, content: { type: 'sheet', rows: [['']] } }, signal));
		await assert.rejects(tools.execute(caller, request, AbortSignal.abort()));
		assert.equal(getActiveArtifactBinding(fixture.storage, 'session', kind), undefined);
		const result = await tools.execute(caller, request, signal) as { artifactId: string; revision: string; saved: boolean; };
		assert.equal(result.saved, true);
		assert.equal(getActiveArtifactBinding(fixture.storage, 'session', kind)?.creation?.id, result.artifactId);
		await assert.rejects(tools.execute(caller, request, signal));
		const read = async () => await tools.execute(caller, kind === 'data' ? { type: 'readBoundData', offset: 0 } : { type: 'readBoundArtifact' }, signal) as { content: string; revision: string; };
		assert.match(JSON.stringify(await read()), new RegExp(table ? 'Cost' : id));
		if (kind === 'motion') {
			const outline = JSON.parse((await read()).content);
			assert.equal(outline.duration, 4200);
			assert.equal(outline.scenes[0].texts[0].id, titleId);
			const detail = await tools.execute(caller, { type: 'readBoundArtifact', objectId: titleId }, signal) as { content: string; };
			assert.equal(JSON.parse(detail.content).motion.keyframes[1].y, 180);
		}
		const edit = await tools.execute(caller, table
			? kind === 'data' ? { type: 'editBoundData', revision: result.revision, edits: [{ type: 'setHeader', header: true }] }
				: { type: 'editBoundSheet', revision: result.revision, edits: [{ type: 'cells', row: 2, column: 1, rows: [['14']] }] }
			: { type: 'editBoundCanvas', revision: result.revision, edits: [{ type: 'update', id, fields: { fill: '#112233' } }] }, signal) as { revision: string; };
		assert.notEqual(edit.revision, result.revision);
		assert.equal(edit.revision, (await read()).revision);
		const renamed = 'Renamed ' + kind;
		if (table) await draftService.rename([...draftService.forKind(kind).drafts.get().values()].find(item => item.kind === kind)!, renamed);
		else await canvases.managedDocuments.find(item => item.artifactKind === kind)!.rename(renamed);
		assert.equal(getActiveArtifactBinding(fixture.storage, 'session', kind)?.creation?.title, renamed);
		assert.equal((await read() as { title?: string; }).title, renamed);
	}
	assert.equal(draftService.forKind('sheet').drafts.get().size, 1);
	assert.equal(draftService.forKind('data').drafts.get().size, 1);
	assert.equal(canvases.artifacts.get().size, 4);
});

test('Data chat edits preserve dashboard settings, reject stale changes and require the new format for history', async () => {
	using fixture = new AutoSaveFixture();
	const { IArtifactDraftService } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { IFileTextModelService } = await import('../../../workbench/services/textmodelResolver/common/textModelResourceService.js');
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(IArtifactDraftService, draftService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	fixture.child.registerInstance(IFileTextModelService, { acquire: unexpected } as unknown as import('../../../workbench/services/textmodelResolver/common/textModelResourceService.js').IFileTextModelService);
	const { dataVersions } = await import('../../contrib/data/browser/dataDraft.js');
	const { newData, baseQuery } = await import('../../contrib/data/common/dataDocument.js');
	const data = await draftService.create('data', newData({ rows: [['Team', 'Visits'], ['North', '42']] }));
	const resource = draftService.resource(data);
	const address = { sessionId: 'session', threadId: 'thread' };
	await saveArtifactSessionBinding(fixture.storage, { ...address, resource, kind: 'data', bindingId: 'first' });
	const caller = { ...address, turnId: 'edit', artifact: { type: 'bound', kind: 'data', origin: 'chat', bindingId: 'first' } as const };
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const { dataPage } = await import('../../contrib/data/browser/dataEdits.js');
	const read = async () => {
		const result = await tools.execute(caller, { type: 'readBoundData', offset: 0 }, signal);
		assert.ok('format' in result && result.format === 'data-dashboard-json');
		const page = dataPage(data, 0);
		assert.deepEqual(result, { kind: 'data', title: undefined, revision: result.revision, format: result.format, ...page });
		return { revision: result.revision, ...page };
	};
	const edit = (revision: string) => tools.execute(caller, { type: 'editBoundData', revision, edits: [{ type: 'setHeader', header: true }] }, signal);
	const original = await read();
	await assert.rejects(tools.execute(caller, { type: 'readBoundArtifact' }, signal));
	await assert.rejects(tools.execute(caller, { type: 'editBoundSheet', revision: original.revision, edits: [{ type: 'deleteColumns', column: 1, count: 1 }] }, signal));
	const query = baseQuery(data.current.id, data.analysis);
	data.setDashboard([query], [{ id: 'byTeam', queryId: query.id, type: 'bar', title: 'Visits by team' }]);
	const layout = data.dashboard;
	await assert.rejects(edit(original.revision), /changed/u);
	await edit((await read()).revision);
	assert.equal(data.rows[1][1], '42');
	assert.deepEqual(data.dashboard, layout);
	using restored = fixture.child.createInstance(ArtifactDraftService);
	await restored.forKind('data').ready;
	const reopened = restored.forKind('data').drafts.get().get(data.id);
	assert.ok(reopened?.kind === 'data');
	assert.deepEqual(reopened.dashboard, layout);
	assert.equal(reopened.rows[1][1], '42');
	const target = dataVersions(draftService, data);
	const history = fixture.history(resource);
	const before = await (await history.list())[1].read();
	await assert.rejects(history.restore(target.capture(), JSON.stringify(original.rows)), /damaged/);
	assert.equal(data.rows[1][1], '42');
	await history.restore(target.capture(), before);
	assert.deepEqual(data.dashboard, layout);
	const updated = await tools.execute(caller, {
		type: 'editBoundData', revision: (await read()).revision, edits: [
			{ type: 'setFilters', filters: [{ type: 'in', column: 1, values: ['North'] }] },
			{
				type: 'setDashboard', queries: [{ ...query, group: null }],
				widgets: [{ id: 'north', type: 'metric', queryId: query.id, title: 'North visits' }]
			},
		],
	}, signal) as { revision: string; };
	const page = await read();
	assert.equal(page.revision, updated.revision);
	assert.equal(page.widgets[0].title, 'North visits');
	assert.equal(page.results[0].series[0].preview[0].value, 42);
	await assert.rejects(tools.execute(caller, {
		type: 'editBoundData', revision: page.revision, edits: [
			{ type: 'setFilters', filters: [] }, { type: 'setFilters', filters: [{ type: 'in', column: 7, values: ['East'] }] },
		]
	}, signal));
	assert.equal((await read()).revision, page.revision);
});

test('Data refresh asks before reading the linked file and preserves history, bindings and other sources', async () => {
	using fixture = new AutoSaveFixture();
	const { IArtifactDraftService } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	const { fileDataset } = await import('../../contrib/data/browser/dataRefresh.js');
	const { dataVersions } = await import('../../contrib/data/browser/dataDraft.js');
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(IArtifactDraftService, draftService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	const file = URI.file('/imports/metrics.tsv');
	await fixture.files.createDirectory(URI.file('/imports'));
	await fixture.files.writeFile({ resource: file, content: 'Team\tCost\nEast\t30' });
	const { newData } = await import('../../contrib/data/common/dataDocument.js');
	const data = await draftService.create('data', newData({ rows: [['old']] }));
	data.replaceSource(await fileDataset(fixture.files, file), true);
	data.setFilters([{ type: 'in', column: 1, values: ['East'] }]);
	const resource = draftService.resource(data);
	const target = { sessionId: 'session', threadId: 'refresh' };
	await saveArtifactSessionBinding(fixture.storage, { ...target, resource, kind: 'data', bindingId: 'first' });
	const caller = { ...target, turnId: 'edit', artifact: { type: 'bound', kind: 'data', origin: 'chat', bindingId: 'first' } as const };
	let confirmations = 0;
	fixture.child.registerInstance(IDialogService, {
		...services.get(IDialogService),
		confirm: async options => {
			assert.ok(options.detail?.includes(file.fsPath));
			return { confirmed: ++confirmations > 1 };
		},
	});
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const read = async () => await tools.execute(caller, { type: 'readBoundData', offset: 0 }, signal) as { revision: string; };
	const original = await read();
	assert.ok(!JSON.stringify(original).includes('/imports/'));
	const refresh = () => tools.execute(caller, { type: 'editBoundData', revision: original.revision, edits: [{ type: 'refresh' }] }, signal);
	await fixture.files.writeFile({ resource: file, content: 'Cost\tTeam\n70\tEast' });
	await assert.rejects(refresh(), /cancelled/);
	assert.equal(data.rows[1][1], '30');
	await refresh();
	assert.equal(data.analysis.filters[0].column, 2);
	assert.equal(data.content.queries.find(q => q.sourceId === data.current.id && q.aggregate === 'sum')?.field, 1);
	assert.equal(data.rows[1][0], '70');
	await assert.rejects(refresh(), /changed/);
	assert.equal(confirmations, 2);
	using other = fixture.child.createInstance(ArtifactDraftService);
	await other.forKind('data').ready;
	const saved = other.forKind('data').drafts.get().get(data.id);
	assert.ok(saved?.kind === 'data');
	assert.equal(saved.current.id, data.current.id);
	assert.equal(saved.current.source?.uri, file.toString());
	assert.equal(saved.datasets[0].rows[0][0], 'old');
	const history = fixture.history(resource);
	await history.restore(dataVersions(draftService, data).capture(), await (await history.list())[1].read());
	assert.equal(data.rows[1][1], '30');
	const restored = await read();
	await fixture.files.delete(file, 'error', 'fileOrEmptyDirectory');
	await assert.rejects(tools.execute(caller, { type: 'editBoundData', revision: restored.revision, edits: [{ type: 'refresh' }] }, signal),
		(error: Error) => /Could not read the source file/.test(error.message) && !error.message.includes('/imports/'));
	assert.deepEqual(await read(), restored);
});

test('Bound sheet pages and small edits share one live revision above the artifact size limit', async () => {
	using fixture = new AutoSaveFixture();
	const { IArtifactDraftService } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	using drafts = fixture.child.createInstance(ArtifactDraftService);
	fixture.child.registerInstance(IArtifactDraftService, drafts);
	const rows = Array.from({ length: 200 }, (_, index) => ['x'.repeat(3000), String(index), '=B1+1']);
	const draft = await drafts.create('sheet', rows);
	const resource = drafts.resource(draft);
	const address = { sessionId: 'session', threadId: 'thread' };
	await saveArtifactSessionBinding(fixture.storage, { ...address, resource, kind: 'sheet', bindingId: 'large' });
	const caller = { ...address, turnId: 'read', artifact: { type: 'bound', kind: 'sheet', origin: 'chat', bindingId: 'large' } as const };
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const read = async (sheet?: import('../../../platform/agentHost/common/appServerApi.js').ArtifactSheetRead) => {
		const result = await tools.execute(caller, { type: 'readBoundArtifact', sheet }, signal);
		assert.ok('format' in result && result.content && result.sheet);
		return { revision: result.revision, page: result.sheet, rows: JSON.parse(result.content) };
	};
	const first = await read();
	assert.ok(first.page.next);
	assert.deepEqual(first.rows, rows.slice(0, first.page.next.offset));
	const selected = await read({ range: 'B2:C4', limit: 2 });
	assert.equal(selected.revision, first.revision);
	assert.deepEqual(selected.rows, [['1', '=B1+1'], ['2', '=B1+1']]);
	assert.ok(selected.page.next);
	assert.deepEqual((await read(selected.page.next)).rows, [['3', '=B1+1']]);
	assert.deepEqual(await fixture.history(resource).list(), []);
	draft.setCell(199, 1, 'outside');
	await assert.rejects(read(selected.page.next), /changed/u);
	const dirty = await read({ range: 'B200' });
	assert.deepEqual(dirty.rows, [['outside']]);
	const result = await tools.execute(caller, {
		type: 'editBoundSheet', revision: dirty.revision,
		edits: [{ type: 'cells', row: 200, column: 2, rows: [['saved']] }]
	}, signal);
	assert.ok('saved' in result && result.saved);
	assert.equal((await read()).revision, result.revision);
	assert.equal(draft.rows[199][1], 'saved');
	const [after, before] = await fixture.history(resource).list();
	assert.equal(JSON.parse(await before.read())[199][1], 'outside');
	assert.deepEqual(JSON.parse(await after.read()), draft.rows);
	await assert.rejects(read(first.page.next), /changed/u);
	const pending = (await read()).page.next;
	draft.addSheet([['different']]);
	await assert.rejects(read(pending), /changed/u);
	await assert.rejects(tools.execute(caller, { type: 'readBoundArtifact', objectId: 'invalid' }, signal), /does not match/u);
});

test('Bound artifact tools update the same table and reject stale and unrelated calls', async () => {
	using fixture = new AutoSaveFixture();
	const { IArtifactDraftService } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { IFileTextModelService } = await import('../../../workbench/services/textmodelResolver/common/textModelResourceService.js');
	const { removeArtifactSessionBindings, saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(IArtifactDraftService, draftService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	fixture.child.registerInstance(IFileTextModelService, { acquire: unexpected } as unknown as import('../../../workbench/services/textmodelResolver/common/textModelResourceService.js').IFileTextModelService);
	const draft = await draftService.create('sheet');
	const resource = draftService.resource(draft);
	const address = { sessionId: 'session', threadId: 'thread' };
	await saveArtifactSessionBinding(fixture.storage, { ...address, resource, kind: 'sheet', bindingId: 'first' });
	const caller = { ...address, turnId: 'edit', artifact: { type: 'bound', kind: 'sheet', origin: 'chat', bindingId: 'first' } as const };
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const read = async () => {
		const result = await tools.execute(caller, { type: 'readBoundArtifact' }, signal);
		assert.ok('format' in result && result.format === 'sheet-rows-json' && result.content !== undefined);
		assert.ok(!('instructions' in result));
		return { ...result, content: result.content };
	};
	const first = await read();
	assert.equal(first.content, '[[""]]');
	const delayed = { ...caller, turnId: 'queued-before-tab-switch' };
	const other = await draftService.create('sheet');
	await saveArtifactSessionBinding(fixture.storage, { ...address, resource: draftService.resource(other), kind: 'sheet', bindingId: 'second' });
	assert.deepEqual(await tools.execute(delayed, { type: 'readBoundArtifact' }, signal), first);
	const otherCaller = { ...caller, artifact: { ...caller.artifact, bindingId: 'second' } };
	await assert.rejects(tools.execute(otherCaller, { type: 'editBoundSheet', revision: first.revision, edits: [{ type: 'cells', row: 1, column: 1, rows: [['Wrong tab']] }] }, signal), /changed/u);
	await assert.rejects(tools.execute({ ...caller, artifact: { ...caller.artifact, bindingId: 'retired' } }, { type: 'readBoundArtifact' }, signal), /no bound artifact/u);
	assert.deepEqual(other.rows, [['']]);
	await saveArtifactSessionBinding(fixture.storage, { ...address, resource, kind: 'sheet' });
	await tools.execute(caller, { type: 'editBoundSheet', revision: first.revision, edits: [{ type: 'cells', row: 1, column: 1, rows: [['Generated']] }] }, signal);
	assert.deepEqual(draft.rows, [['Generated']]);
	const second = await read();
	draft.setCell(0, 0, 'Manual edit');
	await assert.rejects(tools.execute(caller, { type: 'editBoundSheet', revision: second.revision, edits: [{ type: 'cells', row: 1, column: 1, rows: [['Stale']] }] }, signal), /changed/u);
	await assert.rejects(tools.execute({ ...caller, threadId: 'unrelated' }, { type: 'readBoundArtifact' }, signal), /no bound artifact/u);
	const third = await read();
	await assert.rejects(tools.execute(caller, {
		type: 'editBoundSheet', revision: third.revision, edits: [
			{ type: 'cells', row: 1, column: 1, rows: [['Uncommitted']] },
			{ type: 'deleteRows', row: 1, count: 1 },
		],
	}, signal), /rectangular cell range/u);
	assert.deepEqual(draft.rows, [['Manual edit']]);
	await assert.rejects(tools.execute(caller, {
		type: 'editBoundDocument', revision: third.revision, edits: [{ type: 'append', text: 'Wrong artifact type' }],
	}, signal), /does not match/u);
	await tools.execute(caller, { type: 'editBoundSheet', revision: third.revision, edits: [{ type: 'cells', row: 2, column: 1, rows: [['Follow-up']] }] }, signal);
	assert.deepEqual(JSON.parse((await fixture.files.readFile(resource)).content).rows, [['Manual edit'], ['Follow-up']]);
	const entries = await fixture.history(resource).list();
	assert.deepEqual(entries.map(entry => entry.origin), ['chat', 'before', 'chat', 'before']);
	const history = fixture.history(resource);
	const target = workbookVersions(draftService, draft);
	const original = await entries[2].read();
	assert.equal(original, '[["Generated"]]');
	const stale = target.capture();
	draft.setCell(0, 0, 'Typing');
	await assert.rejects(history.restore(stale, original), /changed/u);
	assert.equal(draft.rows[0][0], 'Typing');
	await history.restore(target.capture(), original);
	assert.deepEqual(draft.rows, [['Generated']]);
	const restored = await fixture.history(resource).list();
	assert.deepEqual(restored.map(entry => entry.origin), ['restore', 'before', 'chat', 'before', 'chat', 'before']);
	assert.equal(await restored[1].read(), '[["Typing"],["Follow-up"]]');
	await history.checkpoint(target.capture(), 'manual');
	assert.equal((await history.list()).length, restored.length);
	await history.restore(target.capture(), await restored[1].read());
	assert.deepEqual(JSON.parse((await fixture.files.readFile(resource)).content).rows, [['Typing'], ['Follow-up']]);
	// Switching between identical worksheets must invalidate an earlier edit target.
	draft.addSheet(draft.rows.map(row => [...row]));
	const { CellFormat, fontSizeFormat } = await import('../../contrib/sheets/common/sheetFormats.js');
	const formats = { A1: CellFormat.Bold | CellFormat.Strikethrough | CellFormat.Wrap | fontSizeFormat(16), C3: CellFormat.BorderBottom };
	const colors = { A1: { text: '#2563c4', fill: '#fff0b5' }, B2: { fill: '#fbdad7' } };
	const borders = { C3: { bottom: { line: 'double', color: '#2563c4' } } } as const;
	const rules = [{ kind: 'highlight', condition: 'contains', value: 'Typing', color: '#fff0b5', range: { top: 0, left: 0, bottom: 1, right: 0 } }] as const;
	draft.setConditionalFormats(rules);
	const charts = [{ type: 'bar', title: 'Views', range: rules[0].range, x: 12, y: 80, width: 360, height: 240 }] as const;
	draft.setCharts(charts);
	assert.ok(target.lines?.(target.capture().content).includes('Bar chart · Views · A1:A2 · 12, 80 · 360 × 240'));
	draft.setFormats(formats, colors, borders);
	draft.toggleGridlines();
	draft.setColumnWidth(0, 156);
	draft.setRowHeight(1, 53);
	assert.ok(target.lines?.(target.capture().content).includes('Row 2 height · 53 px'));
	assert.ok(target.lines?.(target.capture().content).some(line => line.includes('156 px')));
	assert.ok(target.lines?.(target.capture().content).includes('A1 · Bold · Strikethrough · 16 pt · Wrap · Text color #2563c4 · Fill color #fff0b5'));
	assert.ok(target.lines?.(target.capture().content).includes('B2 · Fill color #fbdad7'));
	assert.ok(target.lines?.(target.capture().content).includes('C3 · Bottom border Double #2563c4'));
	assert.ok(target.lines?.(target.capture().content).includes('Gridlines hidden'));
	assert.ok(target.lines?.(target.capture().content).includes('A1:A2 · Text contains Typing · #fff0b5'));
	const onSecond = await read();
	draft.selectSheet(0);
	await assert.rejects(tools.execute(caller, {
		type: 'editBoundSheet', revision: onSecond.revision, edits: [
			{ type: 'cells', row: 1, column: 1, rows: [['Wrong sheet']] },
		]
	}, signal), /changed/u);
	draft.selectSheet(1);
	const updated = await tools.execute(caller, {
		type: 'editBoundSheet', revision: (await read()).revision, edits: [
			{ type: 'cells', row: 1, column: 1, rows: [['New']] },
		]
	}, signal) as { revision: string; };
	assert.equal(updated.revision, (await read()).revision);
	assert.equal(draft.sheets[0].rows[0][0], 'Typing');
	using reopened = fixture.child.createInstance(ArtifactDraftService);
	await reopened.forKind('sheet').ready;
	assert.deepEqual(reopened.forKind('sheet').drafts.get().get(draft.id)?.content, draft.content);
	const [savedWorkbook, priorWorkbook] = await history.list();
	assert.deepEqual(JSON.parse(await savedWorkbook.read()), draft.content);
	const savedSheet = await priorWorkbook.read();
	const area = { top: 0, left: 0, bottom: 1, right: 0 };
	draft.merge(area, 'all');
	assert.ok(target.lines?.(target.capture().content).some(line => line.includes('A1:A2')));
	await draftService.save(draft);
	using merged = fixture.child.createInstance(ArtifactDraftService);
	await merged.forKind('sheet').ready;
	const restoredBook = merged.forKind('sheet').drafts.get().get(draft.id);
	assert.ok(restoredBook?.kind === 'sheet');
	assert.deepEqual(restoredBook.merges.at(1, 0), area);
	await history.restore(target.capture(), savedSheet);
	assert.equal(draft.merges.at(1, 0), undefined);
	assert.equal(draft.activeSheet, 1);
	assert.equal(draft.rows[0][0], 'Typing');
	assert.deepEqual(draft.sheet.formats, formats);
	assert.deepEqual(draft.sheet.colors, colors);
	assert.deepEqual(draft.sheet.borderStyles, borders);
	assert.deepEqual(draft.sheet.conditionalFormats, rules);
	assert.deepEqual(draft.sheet.charts, charts);
	assert.equal(draft.sheet.gridlines, false);
	assert.equal(draft.sheet.widths[0], 156);
	assert.deepEqual(draft.sheet.heights, { 1: 53 });
	draft.toggleProtection(draft.sheet);
	const protectedSheet = await read();
	assert.equal(protectedSheet.readOnly, true);
	await assert.rejects(tools.execute(caller, {
		type: 'editBoundSheet', revision: protectedSheet.revision,
		edits: [{ type: 'cells', row: 1, column: 1, rows: [['Blocked']] }],
	}, signal), /protected/u);
	assert.deepEqual(await read(), protectedSheet);
	await draftService.delete(draft);
	assert.deepEqual(await history.list(), []);
	removeArtifactSessionBindings(fixture.storage, address.sessionId, new Set([resource.toString()]));
	await saveArtifactSessionBinding(fixture.storage, { ...address, resource, kind: 'sheet' });
	await assert.rejects(read(), /no bound artifact/u);
});

for (const kind of ['slides', 'design', 'whiteboard', 'motion'] as const) test(`Artifact chat inserts selected library originals and editable text in new and existing ${kind} canvases`, async () => {
	using fixture = new AutoSaveFixture();
	const { artifactDraftProvider } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	const { IArtifactAssetContextService, ArtifactAssetContextService } = await import('../../contrib/assets/browser/artifactAssetContextService.js');
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRroAAAAASUVORK5CYII=', 'base64');
	const image = {
		id: generateUuid(), title: 'Coast.png', kind: 'image' as const, width: 1, height: 1,
		blob: new Blob([new Uint8Array(bytes)]), mediaType: 'image/png' as const, pinned: false, addedAt: 1,
	};
	const other = { ...image, id: generateUuid(), title: 'Other.png' };
	const group = { name: 'Trip', id: 'trip', assetIds: new Set([image.id]) };
	const pins = new Map<string, string>();
	using access = new ArtifactAssetContextService({
		_serviceBrand: undefined,
		getChatDefaultCollectionId: async id => pins.get(id),
		snapshot: async () => ({ assets: [image, other], collections: [group], pins }),
	});
	fixture.child.registerInstance(IArtifactAssetContextService, access);
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const target = { sessionId: 'session', threadId: 'main', kind };
	const grant = await access.prepare(target, 'Use @「Coast.png」', signal, [image.id]);
	const parent = kind === 'slides' ? generateUuid() : null;
	const bounds = { x: 0, y: 0, width: 320, height: 180 };
	const photo = (asset: string) => ({ type: 'add' as const, id: generateUuid(), parent, shape: { kind: 'libraryImage' as const, bounds, asset } });
	const created = await fixture.child.invokeFunction(artifactDraftProvider(kind).create, {
		type: 'canvas', edits: [
			...(parent ? [{ type: 'add' as const, id: parent, shape: { kind: 'frame' as const, bounds, fill: '#ffffff', clip: true } }] : []),
			photo(image.id),
		]
	}, 'Trip', { ...target, turnId: 'new', artifact: { type: 'create', kind, assetGrant: grant } });
	using reference = await canvases.acquire(created.resource);
	const document = reference?.object;
	assert.ok(document);
	const verifyImage = () => {
		assert.equal(document.model.value.assets.length, 1);
		assert.equal(document.model.value.assets[0].id, image.id);
		assert.deepEqual(Buffer.from(document.readMedia(document.model.value.assets[0].versions[0])), bytes);
	};
	verifyImage();
	const documentId = document.model.value.documentId;
	const bindingId = 'bound';
	await saveArtifactSessionBinding(fixture.storage, { ...target, resource: document.resource, kind, bindingId });
	pins.set(documentId, group.id);
	const assetGrant = await access.prepare({ ...target, bindingId, documentId }, 'Edit the canvas', signal);
	const caller = { ...target, turnId: 'edit', artifact: { type: 'bound', kind, origin: 'chat', bindingId, assetGrant } as const };
	assert.deepEqual(await tools.searchArtifactAssets(caller, 'Other', 0, signal), { items: [], nextOffset: undefined });
	const read = await tools.execute(caller, { type: 'readBoundArtifact' }, signal) as { revision: string; };
	const before = document.model.value;
	await assert.rejects(tools.execute(caller, { type: 'editBoundCanvas', revision: read.revision, edits: [photo(other.id)] }, signal), /unavailable/u);
	assert.equal(document.model.value, before);
	await tools.execute(caller, {
		type: 'editBoundCanvas', revision: read.revision, edits: [
			photo(image.id),
			{ type: 'add', id: generateUuid(), parent, shape: { kind: 'text', bounds, text: 'Editable', font: 20, fill: '#000000' } },
		]
	}, signal);
	verifyImage();
	const shapes = document.model.value.shapes;
	const children = shapes[0].kind === 'frame' ? shapes[0].children : shapes;
	assert.deepEqual(children.map(child => child.kind), ['image', 'image', 'text']);
	assert.ok(children[2].kind === 'text' && children[2].text === 'Editable');
	group.assetIds.clear();
	await assert.rejects(access.resolveImages(caller, new Set([image.id])), /unavailable/u);
	verifyImage();
});

test('Bound Slides edits change only the targeted later exit and undo in one step', async () => {
	using fixture = new AutoSaveFixture();
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	const { animationRows, scheduleSlide, slideSteps } = await import('../../contrib/slides/common/slideAnimation.js');
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	const document = canvases.createArtifactDocument('slides', createSlides());
	assert.equal(await document.flushAutoSave(), true);
	const target = { sessionId: 'session-deck', threadId: 'thread-deck' };
	await saveArtifactSessionBinding(fixture.storage, { ...target, resource: document.resource, kind: 'slides', bindingId: 'deck' });
	const caller = { ...target, turnId: 'edit', artifact: { type: 'bound', kind: 'slides', origin: 'chat', bindingId: 'deck' } as const };
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const read = async () => await tools.execute(caller, { type: 'readBoundArtifact' }, signal) as { content: string; revision: string; };
	const before = await read();
	const [{ shape }] = animationRows(slideSteps(parseCanvasDocument(before.content).shapes));
	assert.ok(shape.motion.out);
	const edit = { type: 'slideExit' as const, action: 'update' as const, id: shape.id, effect: 'right' as const, duration: 600, easing: 'ease-out' as const, after: true };
	const update = () => tools.execute(caller, { type: 'editBoundCanvas', revision: before.revision, edits: [edit] }, signal);
	const saved = await update();
	await assert.rejects(update(), /changed/);
	const current = await read();
	assert.equal(current.revision, saved.revision);
	assert.equal(document.isDirty, false);
	const steps = slideSteps(parseCanvasDocument(current.content).shapes);
	const rows = animationRows(steps);
	assert.equal(rows.length, 1);
	assert.deepEqual(rows[0].shape.motion, {
		...shape.motion, out: { ...shape.motion.out, effect: 'right', duration: 600, easing: 'ease-out', after: true },
	});
	assert.deepEqual(scheduleSlide(steps).map(({ shape, click, offset }) => [shape.motion.cue?.effect, click, offset]), [
		['rise', 1, 125], ['right', 1, 780],
	]);
	const remove = (revision: string) => tools.execute(caller, {
		type: 'editBoundCanvas', revision, edits: [{ type: 'slideExit', action: 'remove', id: shape.id }],
	}, signal);
	await assert.rejects(remove(before.revision), /changed/);
	await remove(current.revision);
	const removed = await read();
	assert.equal(document.isDirty, false);
	const remaining = scheduleSlide(slideSteps(parseCanvasDocument(removed.content).shapes));
	assert.equal(remaining.length, 1);
	const { out: _out, ...entrance } = shape.motion;
	assert.deepEqual(remaining[0].shape.motion, entrance);
	document.model.undo();
	assert.equal((await read()).content, current.content);
	document.model.redo();
	assert.equal((await read()).content, removed.content);
	document.model.undo();
	document.model.undo();
	assert.equal((await read()).content, before.content);
});

test('Bound Motion tools read a large film by scene and still detect edits outside the outline', async () => {
	using fixture = new AutoSaveFixture();
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	const { createMotionTemplate, motionTemplates } = await import('../../contrib/motion/common/motionTemplates.js');
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	const film = () => createMotionTemplate({ template: motionTemplates()[0], ratio: '16:9', seconds: 15 });
	const document = canvases.createArtifactDocument('motion', [...film(), film()[0]]);
	assert.equal(await document.flushAutoSave(), true);
	assert.ok(serializeCanvasDocument(document.model.value).length > 512 * 1024);
	const target = { sessionId: 'session-film', threadId: 'thread-film' };
	await saveArtifactSessionBinding(fixture.storage, { ...target, resource: document.resource, kind: 'motion', bindingId: 'film' });
	const caller = { ...target, turnId: 'edit', artifact: { type: 'bound', kind: 'motion', origin: 'chat', bindingId: 'film' } as const };
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const read = async (objectId?: string) => await tools.execute(caller, { type: 'readBoundArtifact', objectId }, signal) as { content: string; format: string; revision: string; };
	await assert.rejects(tools.execute(caller, { type: 'readBoundArtifact', sheet: { range: 'A1' } }, signal), /does not match/u);
	const outline = await read();
	assert.equal(outline.format, 'ash-motion-json');
	assert.ok(outline.content.length < 8192);
	const { scenes } = JSON.parse(outline.content);
	assert.equal(scenes.length, 6);
	const q3 = scenes[1];
	assert.equal(q3.texts[0].text, '18%');
	assert.equal(q3.chart.headline, q3.texts[0].id);
	const frame = await read(q3.id);
	assert.equal(frame.revision, outline.revision);
	assert.equal(JSON.parse(frame.content).scene.duration, 3500);
	const group = await read(JSON.parse(frame.content).children[0].id);
	assert.ok(JSON.parse(group.content).children.length);
	await assert.rejects(read(generateUuid()), /layer is no longer available/);
	const animated = flattenCanvasShapes(document.model.value.shapes).find(layer => layer.motion && layer.kind !== 'text');
	assert.ok(animated?.motion);
	assert.deepEqual(JSON.parse((await read(animated.id)).content).motion.keyframes, animated.motion.keyframes);
	new DocumentCommands(document.model).updateShape({ ...animated, x: animated.x + 1 });
	const changed = await read();
	assert.equal(changed.content, outline.content);
	assert.notEqual(changed.revision, outline.revision);
	const adjust = (revision: string) => tools.execute(caller, {
		type: 'editBoundCanvas', revision, edits: [
			{ type: 'scene', id: q3.id, duration: 5000, caption: 'Updated commute data' },
			{ type: 'update', id: q3.chart.headline, fields: { text: '24%' } },
		],
	}, signal);
	await assert.rejects(adjust(outline.revision), /changed/);
	const saved = await adjust(changed.revision);
	const current = await read();
	assert.equal(current.revision, saved.revision);
	const updated = JSON.parse(current.content).scenes;
	assert.equal(updated[1].duration, 5000);
	assert.equal(updated[1].caption, 'Updated commute data');
	assert.equal(updated[2].texts[0].text, '24 in');
	assert.equal(document.isDirty, false);
	document.model.undo();
	assert.equal((await read()).revision, changed.revision);
});

test('The editor and bound tool save the same rotated-frame edit and artifact revision', async () => {
	using fixture = new AutoSaveFixture();
	await import('../../contrib/canvasEditor/browser/agent/canvasDrafts.js');
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	const id = generateUuid();
	const child: CanvasShape = { id, kind: 'rectangle', x: 20, y: 30, width: 12, height: 12, rotation: 0, fill: '#000000' };
	const document = canvases.createArtifactDocument('design', [{
		id: generateUuid(), kind: 'frame', x: 0, y: 0, width: 240, height: 180, rotation: 90, fill: '#ffffff', clip: true, children: [child],
	}]);
	assert.equal(await document.flushAutoSave(), true);
	const target = { sessionId: 'session-design', threadId: 'thread-design' };
	await saveArtifactSessionBinding(fixture.storage, { ...target, resource: document.resource, kind: 'design', bindingId: 'frame' });
	const caller = { ...target, turnId: 'edit', artifact: { type: 'bound', kind: 'design', origin: 'chat', bindingId: 'frame' } as const };
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	const files: string[] = [];
	const remember = (revision: string) => { files.push(revision); };
	const read = async () => await tools.execute(caller, { type: 'readBoundArtifact' }, signal, remember) as { revision: string; };
	const original = await read();
	assert.deepEqual(files, [document.savedRevision]);
	assert.ok(!('artifactFileRevision' in original));
	const { model } = document;
	const entry = model.getShapeEntry(id)!;
	const delta = canvasParentDelta(entry, { x: 12, y: 0 });
	new DocumentCommands(model).updateShapes([{ ...entry.shape, x: entry.shape.x + delta.x, y: entry.shape.y + delta.y }]);
	assert.equal(await document.flushAutoSave(), true);
	const edited = model.serialized;
	const gesture = await read();
	assert.notEqual(gesture.revision, original.revision);
	assert.notEqual(files[1], files[0]);
	assert.equal(files[1], document.savedRevision);
	model.undo();
	const saved = await tools.execute(caller, {
		type: 'editBoundCanvas', revision: original.revision, edits: [{ type: 'update', id, fields: { y: 18 } }],
	}, signal, remember);
	assert.equal(files[2], document.savedRevision);
	assert.equal(saved.revision, gesture.revision);
	assert.equal(model.serialized, edited);
	assert.equal(document.isDirty, false);
	model.undo();
	assert.equal((await read()).revision, original.revision);
	new DocumentCommands(model).updateShape({ ...entry.parent!, locked: true });
	assert.ok(await document.flushAutoSave());
	const locked = await read();
	const snapshot = model.snapshot();
	const disk = (await fixture.files.readFile(document.savedResource!)).content;
	await assert.rejects(tools.execute(caller, {
		type: 'editBoundCanvas', revision: locked.revision, edits: [{ type: 'update', id, fields: { x: 27 } }],
	}, signal), /Unlock/);
	assert.deepEqual(model.snapshot(), snapshot);
	assert.equal((await read()).revision, locked.revision);
	assert.equal((await fixture.files.readFile(document.savedResource!)).content, disk);
});

test('A tool saves its accepted batch even when an editor immediately publishes another change', async () => {
	using fixture = new AutoSaveFixture();
	await import('../../contrib/canvasEditor/browser/agent/canvasDrafts.js');
	const { artifactDraftProvider } = await import('../../contrib/artifact/common/artifactDraftService.js');
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	const shape = { id: generateUuid(), kind: 'rectangle' as const, x: 10, y: 10, width: 30, height: 30, rotation: 0, fill: '#112233' };
	const document = canvases.createArtifactDocument('design', [shape]);
	assert.ok(await document.flushAutoSave());
	const { model } = document;
	const original = model.serialized;
	const writes: string[] = [];
	fixture.beforeWrite = async resource => {
		if (resource.toString() === document.savedResource!.toString()) writes.push(serializeCanvasDocument(await readPackage(fixture.files, resource)));
	};
	let accepted: string | undefined;
	using listener = model.onDidChange(() => {
		if (accepted !== undefined) return;
		accepted = model.serialized;
		model.setTitle('Later edit');
	});
	await fixture.child.invokeFunction(accessor => artifactDraftProvider('design').withContent(accessor, {
		resource: document.resource, createdThisTurn: false, signal: new AbortController().signal,
		recordBefore: async before => assert.equal(before, original),
		recordSaved: async after => assert.equal(after, accepted),
	}, async target => {
		const result = await target!.commit({
			type: 'editBoundCanvas', revision: 'checked', edits: [
				{ type: 'update', id: shape.id, fields: { x: 20 } }, { type: 'update', id: shape.id, fields: { y: 30 } },
			]
		});
		assert.equal(result.content, accepted);
		return { kind: 'design', saved: true, revision: 'checked' };
	}));
	assert.deepEqual(writes, [original, accepted]);
	assert.equal(serializeCanvasDocument(await readPackage(fixture.files, document.savedResource!)), model.serialized);
	assert.equal(model.value.title, 'Later edit');
	model.undo();
	assert.equal(model.serialized, accepted);
	model.undo();
	assert.equal(model.serialized, original);
	assert.equal(model.canUndo, false);
	model.redo();
	assert.equal(model.serialized, accepted);
});

test('A bound canvas edit cannot commit across a user edit and undo during archival', async () => {
	using fixture = new AutoSaveFixture();
	await import('../../contrib/canvasEditor/browser/agent/canvasDrafts.js');
	const { artifactDraftProvider } = await import('../../contrib/artifact/common/artifactDraftService.js');
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	const id = generateUuid();
	const document = canvases.createArtifactDocument('design', [{ id, kind: 'rectangle', x: 0, y: 0, width: 40, height: 40, rotation: 0, fill: '#000000' }]);
	assert.equal(await document.flushAutoSave(), true);
	const { model } = document;
	const original = model.value;
	const base = model.version;
	await assert.rejects(fixture.child.invokeFunction(accessor => artifactDraftProvider('design').withContent(accessor, {
		resource: document.resource, createdThisTurn: false, signal: new AbortController().signal,
		recordBefore: async () => {
			new DocumentCommands(model).updateShape({ ...original.shapes[0], y: 1 });
			model.undo();
			assert.equal(model.value, original);
		},
		recordSaved: unexpected,
	}, async target => {
		await target!.commit({ type: 'editBoundCanvas', revision: 'checked', edits: [{ type: 'update', id, fields: { x: 10 } }] });
		throw new Error('Unexpected commit');
	})), /bound artifact changed/);
	assert.notEqual(model.version, base);
	assert.equal(model.value, original);
	assert.equal(model.canRedo, true);
});

test('Bound artifact tools preserve the canvas identity across all creation types', async () => {
	using fixture = new AutoSaveFixture();
	const { IArtifactDraftService } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { IFileTextModelService } = await import('../../../workbench/services/textmodelResolver/common/textModelResourceService.js');
	const { saveArtifactSessionBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { ArtifactHost } = await import('../../contrib/artifact/browser/artifactHost.js');
	using canvases = fixture.child.createInstance(CanvasWorkingCopyService);
	fixture.child.registerInstance(ICanvasWorkingCopyService, canvases);
	fixture.child.registerInstance(IArtifactDraftService, { create: unexpected } as unknown as import('../../contrib/artifact/common/artifactDraftService.js').IArtifactDraftService);
	fixture.child.registerInstance(IFileTextModelService, { acquire: unexpected } as unknown as import('../../../workbench/services/textmodelResolver/common/textModelResourceService.js').IFileTextModelService);
	const tools = fixture.child.createInstance(ArtifactHost);
	const signal = new AbortController().signal;
	for (const kind of ['slides', 'design', 'whiteboard', 'motion'] as const) {
		const document = canvases.createArtifactDocument(kind, []);
		assert.equal(await document.flushAutoSave(), true);
		const identity = document.model.value;
		const target = { sessionId: `session-${kind}`, threadId: `thread-${kind}` };
		await saveArtifactSessionBinding(fixture.storage, { ...target, resource: document.resource, kind, bindingId: 'first' });
		const caller = { ...target, turnId: 'edit', artifact: { type: 'bound', kind, origin: 'chat', bindingId: 'first' } as const };
		const read = await tools.execute(caller, { type: 'readBoundArtifact' }, signal) as { content: string; revision: string; };
		assert.equal(parseCanvasDocument(read.content).shapes.length, 0);
		await assert.rejects(tools.execute(caller, { type: 'readBoundArtifact', objectId: generateUuid() }, signal), /does not match/);
		const id = generateUuid();
		const sibling = generateUuid();
		const bounds = { x: 0, y: 0, width: 100, height: 100 };
		await tools.execute(caller, {
			type: 'editBoundCanvas', revision: read.revision, edits: [
				{ type: 'add', id, shape: { kind: 'rectangle', bounds, fill: '#336699' } },
				{ type: 'add', id: sibling, shape: { kind: 'text', bounds, fill: '#000000', text: 'Keep me', font: 20 } },
			],
		}, signal);
		const generated = await tools.execute(caller, { type: 'readBoundArtifact' }, signal) as { revision: string; };
		const unchanged = document.model.value.shapes[1];
		await tools.execute(caller, {
			type: 'editBoundCanvas', revision: generated.revision, edits: [{ type: 'update', id, fields: { x: 25 } }],
		}, signal);
		assert.equal(document.model.value.documentId, identity.documentId);
		assert.equal(document.model.value.artifactId, identity.artifactId);
		assert.equal(document.model.value.shapes[0]?.id, id);
		assert.equal(document.model.value.shapes[0]?.x, 25);
		assert.deepEqual(document.model.value.shapes[1], unchanged);
		const history = fixture.history(document.resource);
		const versions = await history.list();
		assert.deepEqual(versions.map(version => version.origin), ['chat', 'chat', 'before']);
		const stale = canvasVersions(document).capture();
		document.model.setTitle('Temporary title');
		document.model.undo();
		assert.equal(document.model.serialized, stale.content);
		assert.throws(() => stale.check(), /artifact changed/);
		await assert.rejects(stale.restore(await versions[1].read()), /artifact changed/);
		await history.restore(canvasVersions(document).capture(), await versions[1].read());
		assert.equal(document.model.value.documentId, identity.documentId);
		assert.equal(document.model.value.shapes[0]?.x, 0);
		assert.equal(document.isDirty, false);
		assert.equal((await history.list())[0].origin, 'restore');
	}
});

test('Artifact history checks integrity and never replaces content when the safety copy fails', async () => {
	using fixture = new AutoSaveFixture();
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	const draft = await draftService.create('data');
	const { dataVersions } = await import('../../contrib/data/browser/dataDraft.js');
	const target = dataVersions(draftService, draft);
	const history = fixture.history(target.resource);
	let path: URI | undefined;
	fixture.beforeWrite = async file => { if (file.path.includes('/history/')) path = file; };
	await history.checkpoint(target.capture(), 'manual');
	assert.ok(path);
	const [entry] = await history.list();
	await fixture.files.writeFile({ resource: path, content: 'edited' });
	await assert.rejects(entry.read(), /damaged/u);
	draft.replaceSource({ rows: [['Local']] });
	fixture.beforeWrite = async file => { if (file.path.includes('/history/')) throw new Error('No space'); };
	const { newData } = await import('../../contrib/data/common/dataDocument.js');
	await assert.rejects(history.restore(target.capture(), JSON.stringify(newData({ rows: [['Historical']] }))), /No space/u);
	assert.equal(draft.rows[0][0], 'Local');
});

test('Artifact timeline compares two saved versions, confirms and restores the previewed one', async () => {
	using fixture = new AutoSaveFixture();
	using draftService = fixture.child.createInstance(ArtifactDraftService);
	const draft = await draftService.create('sheet');
	const target = workbookVersions(draftService, draft);
	const history = fixture.history(target.resource);
	for (const text of ['First', 'Second', 'Third']) {
		draft.setCell(0, 0, text);
		await history.checkpoint(target.capture(), 'manual');
	}
	const { ArtifactVersionDialog } = await import('../../contrib/artifact/browser/artifactVersionDialog.js');
	const doc = browser.window.document;
	const container = doc.createElement('div');
	doc.body.append(container);
	let confirmations = 0;
	using dialog = new ArtifactVersionDialog(container, 'Report', history, target, [], {
		...services.get(IDialogService), confirm: async () => ({ confirmed: ++confirmations > 1 }),
	});
	const element = container.querySelector('dialog')!;
	element.showModal = () => element.setAttribute('open', '');
	const shown = dialog.show();
	const until = async (condition: () => boolean) => {
		for (let i = 0; !condition() && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
		assert.ok(condition(), container.textContent ?? '');
	};
	try {
		await until(() => container.querySelectorAll('.version-row').length === 5);
		container.querySelectorAll<HTMLInputElement>('input[name=artifact-version-base]')[2].click();
		container.querySelectorAll<HTMLInputElement>('input[name=artifact-version-target]')[3].click();
		await until(() => !!container.querySelector('.version-added'));
		assert.match(container.querySelector('.version-added')!.textContent!, /First/u);
		assert.match(container.querySelector('.version-removed')!.textContent!, /Second/u);
		const restore = container.querySelector<HTMLButtonElement>('.version-actions button:last-child')!;
		restore.click();
		await until(() => confirmations === 1 && !restore.disabled);
		assert.equal(draft.rows[0][0], 'Third');
		restore.click();
		await until(() => !!container.textContent?.includes('Version restored.'));
		assert.equal(draft.rows[0][0], 'First');
		assert.equal((await history.list()).length, 4);
	} finally {
		element.removeAttribute('open');
		element.dispatchEvent(new browser.window.Event('close'));
		await shown;
		container.remove();
	}
});

async function artifactCleanupFixture() {
	await import('../../contrib/sheets/browser/sheets.contribution.js');
	const fixture = new AutoSaveFixture();
	const { onDidResolveUntitledArtifact } = await import('../../../workbench/contrib/sessions/common/untitledArtifact.js');
	const { IArtifactDraftService } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { IWorkingCopyBackupService, InMemoryWorkingCopyBackupService } = await import('../../../workbench/services/workingCopy/common/workingCopyBackupService.js');
	const { ISessionsManagementService } = await import('../../../workbench/contrib/sessions/common/sessionsManagement.js');
	const { ArtifactSessionBindings } = await import('../../contrib/artifact/browser/artifactSessionBindings.js');
	const { saveArtifactSessionBinding, readArtifactSessionBindings } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { child, storage } = fixture;
	const draftService = child.createInstance(ArtifactDraftService);
	const canvases = child.createInstance(CanvasWorkingCopyService);
	child.registerInstance(IArtifactDraftService, draftService);
	child.registerInstance(ICanvasWorkingCopyService, canvases);
	child.registerInstance(IEditorPart, { groups: [], domNode: browser.window.document.body } as unknown as import('../../../workbench/browser/parts/editor/editorPart.js').IEditorPart);
	child.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	child.registerInstance(IArtifactPinService, { _serviceBrand: undefined, has: () => false, setPinned: () => { } });
	const backups = new InMemoryWorkingCopyBackupService('artifacts');
	child.registerInstance(IWorkingCopyBackupService, backups);
	const deleted = new Emitter<string>();
	const changed = new Emitter<import('../../../workbench/contrib/sessions/common/sessionsProvider.js').ISessionChangeEvent>();
	child.registerInstance(IAccessibilityService, { status: () => { } } as unknown as IAccessibilityService);
	child.registerInstance(IDocsService, createTestDocsService());
	const sessions = {
		onDidChangeSessions: changed.event,
		primaryCatalogReady: false,
		onDidChange: Event.None, onDidDeleteSession: deleted.event,
		getSession: () => undefined,
	};
	child.registerInstance(ISessionsManagementService, sessions as unknown as import('../../../workbench/contrib/sessions/common/sessionsManagement.js').ISessionsManagementService);
	return {
		fixture, storage, child, draftService, canvases, deleted, changed, sessions, backups,
		start: () => child.createInstance(ArtifactSessionBindings),
		async deleteSession(id: string, expected: number) {
			const discarded: URI[] = [];
			const done = new DeferredPromise<void>();
			using listener = onDidResolveUntitledArtifact(event => {
				if (event.storage !== storage || event.saved) return;
				discarded.push(event.resource);
				if (discarded.length === expected) void done.complete();
			});
			deleted.fire(id);
			await done.p;
			return discarded;
		},
		bind: (binding: import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js').ArtifactSessionBinding) => saveArtifactSessionBinding(storage, binding),
		bindings: () => readArtifactSessionBindings(storage),
		[Symbol.dispose]() { changed.dispose(); deleted.dispose(); backups.dispose(); canvases.dispose(); draftService.dispose(); fixture.dispose(); },
	};
}

test('Export and Share on a creation card target its own artifact even after another tab is selected', async () => {
	using f = await artifactCleanupFixture();
	const { createDocsDraftFile } = await import('../../contrib/docs/browser/documentActions.js');
	const { getActiveArtifactBinding, removeArtifactSessionBindings } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const { shareCommand } = await import('../../contrib/share/browser/share.js');
	using commands = new CommandService(f.child);
	f.child.registerInstance(ICommandService, commands);
	const menus = f.child.createInstance(MenuService);
	const sources: IShareSource[] = [];
	const exports: string[] = [];
	f.child.registerInstance(IQuickInputService, {
		pick: async (_items: unknown, options: { title: string; }) => { exports.push(options.title); },
	} as unknown as IQuickInputService);
	f.child.get(IFileDialogService).showSaveDialog = async options => { exports.push(options.title!); return undefined; };
	using share = CommandsRegistry.register(shareCommand.id, (_accessor, source) => sources.push(source as IShareSource));
	const owner = { sessionId: 'chat', threadId: 'main' };
	const other = f.draftService.resource(await f.draftService.create('sheet', [['Other']]));
	for (const kind of chatCreationKinds) {
		const title = 'Created ' + kind;
		let resource: URI;
		let canvasId: string | undefined;
		if (kind === 'docs') resource = await f.child.invokeFunction(createDocsDraftFile, 'document.docx', title);
		else if (kind === 'sheet' || kind === 'data') resource = f.draftService.resource(await f.draftService.create(kind, undefined, title));
		else {
			const document = f.canvases.createArtifactDocument(kind, createSlides(), title);
			assert.ok(await document.flushAutoSave());
			resource = document.resource;
			canvasId = document.model.value.documentId;
		}
		const creation = { id: generateUuid(), title, turnId: kind };
		await f.bind({ ...owner, kind, resource, creation });
		await f.bind({ ...owner, kind: 'sheet', resource: other });
		const actions = menus.getMenuActions(Menus.ChatArtifactCardToolbar, f.child.get(IContextKeyService), { args: [owner.sessionId, owner.threadId, creation.id] });
		const exportAction = actions.flatMap(([, items]) => items).find(item => item.id === EXPORT_CREATED_ARTIFACT_COMMAND_ID);
		assert.ok(exportAction);
		await exportAction.run();
		assert.deepEqual(exports.splice(0), [kind === 'sheet' || kind === 'data' ? 'Export CSV' : 'Export ' + title]);
		assert.equal(sources.length, 0);
		const action = actions.flatMap(([, items]) => items).find(item => item.id === SHARE_CREATED_ARTIFACT_COMMAND_ID);
		assert.ok(action);
		await action.run();
		const source = sources.pop()!;
		assert.equal(source.title, title);
		assert.equal(source.resource.with({ fragment: '' }).toString(), resource.toString());
		if (canvasId) {
			const { resolveArtifactCards } = await import('../../contrib/artifact/browser/artifactCatalog.js');
			const [card] = await resolveArtifactCards(f.child, [{ type: 'canvas', id: canvasId }]);
			assert.equal(source.resource.fragment, canvasId);
			assert.equal(card.shareSource?.resource.toString(), source.resource.toString());
		}
		assert.equal('exportActions' in source, false);
		assert.ok(source.isCurrent?.());
		assert.deepEqual(getActiveArtifactBinding(f.storage, owner.sessionId, owner.threadId)?.resource, other);
		removeArtifactSessionBindings(f.storage, owner.sessionId, new Set([resource.toString()]));
		assert.equal(source.isCurrent?.(), false);
		await assert.rejects(async () => action.run(), /unavailable/);
		await assert.rejects(async () => exportAction.run(), /unavailable/);
		assert.equal(exports.length, 0);
		assert.equal(sources.length, 0);
	}
});

test('CSV export writes the selected sheet and rejects the source or a removed creation binding', async () => {
	using f = await artifactCleanupFixture();
	const { createArtifactCatalogSources } = await import('../../contrib/artifact/browser/artifactCatalog.js');
	const { runChatArtifactAction } = await import('../../contrib/artifact/browser/newArtifactAction.js');
	const { removeArtifactSessionBindings } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const sheet = await f.draftService.create('sheet', [['First', 'Second']]);
	const resource = f.draftService.resource(sheet);
	const creation = { id: generateUuid(), title: 'Data', turnId: 'one' };
	await f.bind({ sessionId: 'chat', threadId: 'main', kind: 'sheet', resource, creation });
	const [source] = createArtifactCatalogSources(f.child, [{ type: 'sheet', id: sheet.id }]);
	const [card] = source.cards.get();
	assert.ok(card.export);
	const dialogs = f.child.get(IFileDialogService);
	dialogs.showSaveDialog = async () => resource;
	await assert.rejects(card.export(), /separate output file/u);
	const target = URI.file('/selected.csv');
	dialogs.showSaveDialog = async () => target;
	await card.export();
	assert.equal((await f.fixture.files.readFile(target)).content, '"First","Second"');
	sheet.setCell(0, 0, 'Changed');
	dialogs.showSaveDialog = async () => {
		removeArtifactSessionBindings(f.storage, 'chat', new Set([resource.toString()]));
		return target;
	};
	await f.child.invokeFunction(runChatArtifactAction, 'export', 'chat', 'main', creation.id);
	assert.equal((await f.fixture.files.readFile(target)).content, '"First","Second"');
});

test('Docs card export reads unsaved content and cancels a choice when the card disappears', async () => {
	using fixture = new AutoSaveFixture();
	const { docx } = await import('../../contrib/docs/test/browser/docsFixture.js');
	const { DocsWorkingCopy, readDocsSource, documentBytes } = await import('../../contrib/docs/browser/docsWorkingCopy.js');
	const { exportDocsCard } = await import('../../contrib/docs/browser/docsExport.js');
	const { openWordDocument } = await import('../../../../../extensions/office/browser/word/api.js');
	const signal = new AbortController().signal;
	const resource = URI.file('/unsaved.docx');
	const owner = browser.window.document;
	await fixture.files.writeFileBytes(resource, docx());
	using copy = await DocsWorkingCopy.open(resource, fixture.files, owner, signal);
	using registration = fixture.child.get(IWorkingCopyService).register(copy);
	copy.model.applyOperations([{ range: copy.model.getRangeAt(0, 6), text: 'Sunday' }]);
	assert.equal(await readDocsSource(fixture.child, resource, owner, signal), 'Sunday report');
	const bytes = await documentBytes(fixture.child, resource, signal);
	assert.equal((await openWordDocument(bytes, owner, signal)).text, 'Sunday report');
	assert.ok(copy.isDirty);
	let current = true;
	fixture.child.registerInstance(IQuickInputService, {
		pick: async (items: { label: string; }[]) => {
			current = false;
			return items[0];
		},
	} as unknown as IQuickInputService);
	await exportDocsCard(fixture.child, resource, 'Unsaved', () => current);
	assert.equal(current, false);
	assert.equal(fixture.saveDialogs, 0);
	assert.ok(copy.isDirty);
});

test('Session artifact archive hides only the selected saved cards and restores them on undo or ordinary deletion', async () => {
	using f = await artifactCleanupFixture();
	const { createArtifactCatalogSources } = await import('../../contrib/artifact/browser/artifactCatalog.js');
	const { createSession, copySession } = await import('../../../workbench/contrib/sessions/common/sessionModel.js');
	const archived = createSession({ sessionId: 'chat', title: 'Report', status: 'archived', nextApprovalMode: 'manual', chats: [] });
	Object.assign(f.sessions, { getSession: () => archived });
	using actions = f.start();
	const sheet = await f.draftService.create('sheet', [['Report']]);
	const resource = f.draftService.resource(sheet);
	await f.bind({ sessionId: 'chat', threadId: 'main', kind: 'sheet', resource });
	const [source] = createArtifactCatalogSources(f.child, [{ type: 'sheet', id: sheet.id }]);
	const choice = await actions.prepare(['chat'], 'archive');
	assert.deepEqual(choice?.checkbox, { checked: false, label: 'Archive linked artifacts' });
	assert.equal(source.cards.get().length, 1);
	await choice!.apply('chat');
	assert.equal(source.cards.get().length, 0);
	assert.equal(f.bindings().length, 1);
	assert.equal((await actions.prepare(['chat'], 'delete'))?.checkbox.checked, false);
	f.changed.fire({ added: [], changed: [copySession(archived, { status: 'active' })], removed: [] });
	assert.equal(source.cards.get().length, 1);
	await (await actions.prepare(['chat'], 'archive'))!.apply('chat');
	assert.equal(source.cards.get().length, 0);
	f.deleted.fire('chat');
	assert.equal(source.cards.get().length, 1);
	assert.equal(f.bindings().length, 0);
});

test('Session artifact deletion uses managed cards, ignores shared and external files and rechecks changes after confirmation', async () => {
	using f = await artifactCleanupFixture();
	using actions = f.start();
	const owner = { sessionId: 'code', threadId: 'main' };
	const bind = async (title: string) => {
		const sheet = await f.draftService.create('sheet', [[title]]);
		const resource = f.draftService.resource(sheet);
		await f.bind({ ...owner, kind: 'sheet', resource });
		return resource;
	};
	await f.bind({ ...owner, kind: 'docs', resource: URI.file('/project/report.docx') });
	const shared = await bind('Shared');
	await f.bind({ ...owner, sessionId: 'chat', kind: 'sheet', resource: shared });
	const draft = f.draftService.resource(await f.draftService.create('sheet'));
	await f.bind({ ...owner, kind: 'sheet', resource: draft });
	assert.equal(await actions.prepare(['code', 'chat'], 'delete'), undefined);
	assert.equal(await actions.prepare(['code'], 'archive'), undefined);
	const remove = await bind('Delete');
	const keep = await bind('Edited');
	const linked = await bind('Linked later');
	const choice = await actions.prepare(['code'], 'delete');
	assert.deepEqual(choice?.checkbox, { checked: false, label: 'Permanently delete linked artifacts' });
	await f.fixture.files.writeFile({ resource: keep, content: 'New content from another window' });
	await f.bind({ ...owner, sessionId: 'other', resource: linked, kind: 'sheet' });
	const later = await bind('Created later');
	f.deleted.fire('code');
	await choice!.apply('code');
	await assert.rejects(f.fixture.files.stat(remove));
	for (const resource of [shared, linked, keep, later]) assert.ok(await f.fixture.files.stat(resource));
	assert.equal((await f.fixture.files.readFile(keep)).content, 'New content from another window');
});

test('Session artifact deletion discards only pristine untitled drafts across threads', async () => {
	using f = await artifactCleanupFixture();
	using lifecycle = f.start();
	const { createDocsPackage } = await import('../../contrib/docs/browser/docsWriter.js');
	const home = artifactFilesRoot(f.child.get(IUserDataProfileService).currentProfile.location);
	const owner = { sessionId: 'chat', threadId: 'main' };
	const docs = [];
	for (const content of ['', 'A real document']) {
		const folder = URI.joinPath(home, 'docs', generateUuid());
		await f.fixture.files.createDirectory(folder);
		const resource = URI.joinPath(folder, 'document.docx');
		await f.fixture.files.writeFileBytes(resource, createDocsPackage(content, browser.window.document));
		await f.bind({ ...owner, resource, kind: 'docs' });
		docs.push(resource);
	}
	for (const kind of ['motion', 'design', 'slides', 'whiteboard'] as const) {
		const canvas = f.canvases.createArtifactDocument(kind, []);
		assert.ok(await canvas.flushAutoSave());
		if (kind === 'design') {
			canvas.model.applyEdit([{ id: generateUuid(), kind: 'frame', x: 0, y: 0, width: 200, height: 100, rotation: 0, fill: '#ffffff', clip: false, children: [] }]);
			await canvas.rename('Kept');
		}
		await f.bind({ ...owner, resource: canvas.resource, kind });
	}
	const blank = await f.draftService.create('sheet');
	const filled = await f.draftService.create('data');
	filled.replaceSource({ rows: [['42']] });
	await f.draftService.save(filled);
	const historic = await f.draftService.create('sheet');
	await f.fixture.history(f.draftService.resource(historic)).record('Earlier content', 'manual');
	for (const table of [blank, filled, historic]) await f.bind({ ...owner, threadId: 'other', resource: f.draftService.resource(table), kind: table.kind });
	const { createDocsDraftFile } = await import('../../contrib/docs/browser/documentActions.js');
	const empty = await f.child.invokeFunction(createDocsDraftFile, 'document.docx');
	await f.bind({ ...owner, kind: 'docs', resource: empty });
	const discarded = await f.deleteSession('chat', 5);
	assert.ok(discarded.some(resource => resource.toString() === empty.toString()));
	assert.deepEqual(f.bindings(), []);
	assert.deepEqual([...f.canvases.artifacts.get().values()].map(doc => doc.name), ['Kept']);
	assert.deepEqual([...f.draftService.forKind('data').drafts.get().keys()], [filled.id]);
	assert.deepEqual([...f.draftService.forKind('sheet').drafts.get().keys()], [historic.id]);
	assert.ok((await f.fixture.files.readFileBytes(docs[0])).bytes.length);
	assert.ok((await f.fixture.files.readFileBytes(docs[1])).bytes.length);
	assert.ok(!f.storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE).some(key => key.startsWith('sessions.artifacts.activeResource.')));
});

test('Session artifact migration drops mode markers while retaining the binding and saved content', async () => {
	using f = await artifactCleanupFixture();
	const { artifactBindingKey, getActiveArtifactBinding } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const key = artifactBindingKey('code', 'main');
	const marker = 'sessions.artifacts.codeThread."code".main';
	const table = await f.draftService.create('data');
	table.replaceSource({ rows: [['Build report']] });
	await f.draftService.save(table);
	const resource = f.draftService.resource(table);
	const binding = { sessionId: 'code', threadId: 'main', bindingId: 'report', kind: 'data', resource: resource.toString() };
	f.storage.store(marker, 'code', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	f.storage.store(key, JSON.stringify([{ ...binding, owner: 'code' }]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using lifecycle = f.start();
	assert.equal(f.storage.get(marker, StorageScope.WORKSPACE), undefined);
	assert.deepEqual(JSON.parse(f.storage.get(key, StorageScope.WORKSPACE)!), [binding]);
	assert.equal(getActiveArtifactBinding(f.storage, 'code', 'main')?.bindingId, 'report');
	f.deleted.fire('code');
	assert.deepEqual(f.bindings(), []);
	assert.match((await f.fixture.files.readFile(resource)).content, /Build report/u);
});

test('Session artifact deletion preserves shared, pinned and edited blank drafts, including edits during cleanup', async () => {
	using f = await artifactCleanupFixture();
	using lifecycle = f.start();
	const owner = { sessionId: 'code', threadId: 'main', kind: 'sheet' as const };
	const shared = await f.draftService.create('sheet');
	const pinned = await f.draftService.create('sheet');
	const edited = await f.draftService.create('sheet');
	const changed = await f.draftService.create('sheet');
	const empty = await f.draftService.create('sheet');
	assert.ok(edited.kind === 'sheet' && changed.kind === 'sheet');
	edited.setCell(0, 0, 'Undo');
	edited.setCell(0, 0, '');
	f.child.get(IArtifactPinService).has = identity => identity.id === pinned.id;
	const { artifactSelectionKey } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	await f.bind({ ...owner, resource: URI.file('/project/data.csv') });
	await f.bind({ ...owner, sessionId: 'chat', resource: f.draftService.resource(shared) });
	for (const table of [shared, pinned, edited, empty, changed]) await f.bind({ ...owner, resource: f.draftService.resource(table) });
	const discarded = f.deleteSession('code', 1);
	changed.setCell(0, 0, 'Keep');
	assert.deepEqual(await discarded, [f.draftService.resource(empty)]);
	await f.draftService.save(changed);
	assert.equal(f.storage.get(artifactSelectionKey('code', 'main'), StorageScope.WORKSPACE), undefined);
	assert.deepEqual([...f.draftService.forKind('sheet').drafts.get().keys()], [shared.id, pinned.id, edited.id, changed.id]);
	assert.deepEqual(f.bindings().map(item => item.sessionId), ['chat']);
});

test('Session artifact reconciliation verifies each legacy owner independently before clearing its draft', async () => {
	using f = await artifactCleanupFixture();
	const { artifactSessionBindingKeyPrefix } = await import('../../../workbench/contrib/sessions/common/artifactSessionBinding.js');
	const ids = ['archived', 'offline', 'gone'];
	for (const id of ids) {
		const resource = f.draftService.resource(await f.draftService.create('sheet', [['Saved']]));
		f.storage.store(artifactSessionBindingKeyPrefix + id, JSON.stringify({ resource: resource.toString(), kind: 'sheet', sessionId: id, threadId: id }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
	const checked: string[] = [];
	const allChecked = new DeferredPromise<void>();
	Object.assign(f.sessions, {
		primaryCatalogReady: true, getSession: () => undefined,
		async readCatalog(id: string) {
			checked.push(id);
			if (checked.length === ids.length) void allChecked.complete();
			if (id === 'offline') throw new Error('Offline');
			return id === 'archived' ? { isArchived: constObservable(true) } : undefined;
		},
	});
	const done = new DeferredPromise<void>();
	using listener = f.storage.onDidChangeValue(() => {
		if (checked.includes('gone') && !f.bindings().some(item => item.sessionId === 'gone')) void done.complete();
	});
	using lifecycle = f.start();
	await Promise.all([allChecked.p, done.p]);
	assert.deepEqual(checked.sort(), ids.sort());
	assert.deepEqual(f.bindings().map(item => item.sessionId).sort(), ['archived', 'offline']);
	assert.equal(f.draftService.forKind('sheet').drafts.get().size, 3);
});

test('Session artifact cleanup keeps recoverable drafts and a table changed by another window', async () => {
	using f = await artifactCleanupFixture();
	using lifecycle = f.start();
	const first = await f.draftService.create('sheet');
	const second = await f.draftService.create('sheet', [['Existing']]);
	for (const draft of [first, second]) {
		await f.bind({ kind: 'sheet', sessionId: 'chat', threadId: 'main', resource: f.draftService.resource(draft) });
	}
	await f.backups.store({ resource: f.draftService.resource(first), content: 'Recovery', kind: 'text', updatedAt: 1 });
	const empty = await f.draftService.create('sheet');
	await f.bind({ kind: 'sheet', sessionId: 'chat', threadId: 'main', resource: f.draftService.resource(empty) });
	await f.fixture.files.writeFile({ resource: f.draftService.resource(second), content: JSON.stringify({ kind: 'sheet', rows: [['Updated']] }) });
	const discarded = f.deleteSession('chat', 1);
	assert.deepEqual(await discarded, [f.draftService.resource(empty)]);
	assert.equal(f.draftService.forKind('sheet').drafts.get().size, 2);
	assert.match((await f.fixture.files.readFile(f.draftService.resource(second))).content, /Updated/u);
	assert.deepEqual(f.bindings(), []);
});

test('Session artifact actions skip shared links and recovery backups, and use the card provider for saved canvases', async () => {
	using f = await artifactCleanupFixture();
	const owner = { sessionId: 'chat', threadId: 'main' };
	const canvas = f.canvases.createArtifactDocument('slides', createSlides(), 'Report');
	assert.ok(await canvas.flushAutoSave());
	await f.bind({ ...owner, resource: canvas.resource, kind: 'slides' });
	let shared = true;
	f.child.registerInstance(IShareLinkService, {
		getShareLink: async () => shared ? { id: 'link' } : undefined,
	} as unknown as import('../../contrib/share/browser/share.js').IShareLinkService);
	using actions = f.start();
	assert.equal(await actions.prepare(['chat'], 'archive'), undefined);
	assert.equal(await actions.prepare(['chat'], 'delete'), undefined);
	shared = false;
	const backedUp = f.draftService.resource(await f.draftService.create('sheet', [['Recovery']]));
	await f.bind({ ...owner, resource: backedUp, kind: 'sheet' });
	await f.backups.store({ resource: backedUp, content: 'Unsaved text', kind: 'text', updatedAt: 1 });
	const choice = await actions.prepare(['chat'], 'delete');
	assert.ok(choice);
	f.deleted.fire('chat');
	await choice.apply('chat');
	assert.equal(f.canvases.artifacts.get().size, 0);
	assert.ok(await f.fixture.files.stat(backedUp));
});

test('Only a native published document matching its profile and session participates in deletion', async () => {
	using f = await artifactCleanupFixture();
	const id = 'a'.repeat(64);
	const home = URI.joinPath(f.child.get(IUserDataProfileService).currentProfile.location, 'documents');
	const resource = URI.joinPath(home, id + '.docx');
	await f.fixture.files.createDirectory(home);
	await f.fixture.files.writeFile({ resource, content: 'Saved document' });
	const file: ArtifactResource = {
		id, resource, title: 'Report', contentType: DOCX_CONTENT_TYPE, createdAt: 1,
		source: { providerId: 'local-agent-host', accountId: null, sessionId: 'code', threadId: 'main', itemId: 'reply', partId: 'markdown' },
	};
	const removed: string[][] = [];
	const files = [{ ...file, resource: URI.file('/project/report.docx') }];
	Object.assign(f.child.get(IArtifactCatalogService), {
		files, removeDocument: async (sessionId: string, documentId: string) => {
			removed.push([sessionId, documentId]);
			return true;
		},
	});
	using actions = f.start();
	assert.equal(await actions.prepare(['code'], 'delete'), undefined);
	files[0] = file;
	assert.equal(await actions.prepare(['chat'], 'delete'), undefined);
	const choice = await actions.prepare(['code'], 'delete');
	assert.ok(choice);
	f.deleted.fire('code');
	assert.deepEqual(removed, []);
	await choice.apply('code');
	assert.deepEqual(removed, [['code', id]]);
});

test('Session deletion notifications alone do not load or remove published documents', async () => {
	using f = await artifactCleanupFixture();
	const calls: string[] = [];
	Object.assign(f.child.get(IArtifactCatalogService), {
		loading: true,
		refresh: async () => calls.push('refresh'),
		removeDocument: async () => calls.push('remove'),
	});
	using lifecycle = f.start();
	for (const sessionId of ['chat', 'code']) {
		await f.bind({ sessionId, threadId: 'main', kind: 'docs', resource: URI.file('/project/report.docx') });
		f.deleted.fire(sessionId);
	}
	assert.deepEqual(f.bindings(), []);
	assert.deepEqual(calls, []);
});
