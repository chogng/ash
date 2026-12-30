import { IWorkingCopyFileService, WorkingCopyFileService } from '../../services/workingCopy/common/workingCopyFileService.js';
import { CustomEditorLabelService, ICustomEditorLabelService } from '../../services/editor/common/customEditorLabelService.js';
import { IEditorPaneService } from '../../services/editor/common/editorPaneService.js';
import { EditorPaneService } from '../../services/editor/browser/editorPaneService.js';
import { IEditorResolverService } from '../../services/editor/common/editorResolverService.js';
import { EditorResolverService } from '../../services/editor/browser/editorResolverService.js';
import { ImageResizeService } from '../../../platform/imageResize/browser/imageResizeService.js';
import { IImageResizeService } from '../../../platform/imageResize/common/imageResizeService.js';
import { IBufferCollabService } from '../../services/collab/common/bufferCollabService.js';
import { BufferCollabService } from '../../services/collab/browser/bufferCollabService.js';
import { ICollabService } from '../../services/collab/common/collabService.js';
import { registerTestWorkbenchHostServices } from './workbenchHostTestServices.js';
import { IActionViewItemService } from '../../../platform/actions/browser/actionViewItemService.js';
import { getSingletonServiceDescriptors } from '../../../platform/instantiation/common/extensions.js';
import { IAppServerApi } from '../../../platform/agentHost/common/appServerApi.js';
import { StatusbarService } from '../../browser/parts/statusbar/statusbarPart.js';
import { IChatLayoutService } from '../../contrib/chat/common/widget/chatLayoutService.js';
import { ChatLayoutService } from '../../contrib/chat/browser/widget/chatLayoutService.js';
import { IWebWorkerService } from '../../../platform/webWorker/browser/webWorkerService.js';
import { WebWorkerService } from '../../../platform/webWorker/browser/webWorkerServiceImpl.js';
import { IActivityService } from '../../services/activity/common/activity.js';
import { ActivityService } from '../../services/activity/browser/activityService.js';
import { IStatusbarService } from '../../services/statusbar/browser/statusbar.js';
import { BrowserAuxiliaryWindowService, IAuxiliaryWindowService } from '../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { IMessageHistoryService, NullMessageHistoryService } from '../../../platform/messageHistory/common/messageHistory.js';
import { IQuickInputService } from '../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../platform/quickinput/test/browser/testQuickInputService.js';
import '../../contrib/chat/browser/chat.shared.contribution.js';
import { ChatAttachmentResolveService, IChatAttachmentResolveService } from '../../contrib/chat/browser/attachments/chatAttachmentResolveService.js';
import { IFileSearchService } from '../../../platform/search/common/fileSearch.js';
import { BrowserFileSearchService } from '../../../platform/search/browser/browserFileSearchService.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../services/configuration/test/common/testServices.js';
import type { ITextResourceStore } from '../../services/textmodelResolver/common/textResourceStore.js';
import { BrowserPathService } from '../../services/path/browser/pathService.js';
import { IPathService } from '../../../platform/path/common/pathService.js';

import { createDisconnectedRendererApi } from '../../browser/rendererApi.js';
import { IElevatedFileService } from '../../services/files/common/elevatedFileService.js';
import { BrowserElevatedFileService } from '../../services/files/browser/elevatedFileService.js';
import { FileService } from '../../../platform/files/common/fileService.js';
import { Schemas } from '../../../base/common/network.js';
import { ITextModelService } from '../../../editor/common/services/resolverService.js';
import { ITextModelResourceService } from '../../services/textmodelResolver/common/textModelResourceService.js';
import { TextModelResolverService } from '../../services/textmodelResolver/common/textModelResolverService.js';
import { ILoggerService, ILogService, NullLoggerService } from '../../../platform/log/common/log.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { ILanguageService } from '../../../editor/common/languages/language.js';
import { LanguageService } from '../../../editor/common/services/languageService.js';
import { IFileTextModelService } from '../../services/textmodelResolver/common/textModelResourceService.js';
import { BrowserTextModelService } from '../../services/textmodelResolver/browser/browserTextModelService.js';
import { noFileIconTheme, IThemeService } from '../../../platform/theme/common/themeService.js';
import { ILabelService } from '../../../platform/label/common/label.js';
import { LabelService } from '../../services/label/common/labelService.js';
import { IUntitledTextEditorService, UntitledTextEditorService } from '../../services/untitled/common/untitledTextEditorService.js';
import { IWorkingCopyService } from '../../services/workingCopy/common/workingCopyService.js';
import { BrowserWorkingCopyService } from '../../services/workingCopy/browser/browserWorkingCopyService.js';
import { IDecorationsService } from '../../services/decorations/common/decorations.js';
import { DecorationsService } from '../../services/decorations/browser/decorationsService.js';
import { Event } from '../../../base/common/event.js';
import { ITreeSitterLibraryService } from '../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IResourceIconRenderer, IResourceLabelService, ResourceLabelService } from '../../browser/labels.js';
import { TestWorkspaceService } from '../../services/configuration/test/common/testServices.js';
import { ILinkPresentationService } from '../../../platform/dataChannel/common/dataChannel.js';
import { ISessionSummaryHoverService, SessionSummaryHoverService } from '../../contrib/chat/browser/agentSessions/sessionSummaryHoverService.js';
import { LinkPresentationService } from '../../services/dataChannel/browser/dataChannelService.js';
import { darkColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../services/storage/browser/storageService.js';
import { IFileService, type IFileSystemProvider } from '../../../platform/files/common/files.js';
import { MemoryFileService } from '../../contrib/bulkEdit/test/browser/bulkEditTestServices.js';
import { IWorkbenchEnvironmentService } from '../../services/environment/common/environmentService.js';
import { BrowserWorkbenchEnvironmentService } from '../../services/environment/browser/environmentService.js';
import { mainWindow } from '../../../base/browser/window.js';
import { FilesConfigurationService, IFilesConfigurationService } from '../../services/filesConfiguration/common/filesConfigurationService.js';
import { TextFileService } from '../../services/textfile/browser/textFileService.js';
import { IWebviewService } from '../../contrib/webview/browser/webview.js';
import { WebviewService } from '../../contrib/webview/browser/webviewService.js';
import { IUriIdentityService } from '../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../platform/uriIdentity/common/uriIdentityService.js';

/** Assembles the same scheme router as the product around test-owned storage. */
export function createTestFileService(provider: IFileSystemProvider, schemes: readonly string[] = [Schemas.file, Schemas.ashRemote, Schemas.vscodeUserData]): FileService {
	return new TestFileService(provider, schemes);
}

class TestFileService extends FileService {
	constructor(provider: IFileSystemProvider, schemes: readonly string[]) {
		super();
		for (const scheme of schemes) {
			this._register(this.registerProvider(scheme, provider));
		}
	}
}

/** Owns the real file-policy dependencies for file-service tests outside a Workbench. */
export function createTestTextFileService(files: IFileSystemProvider | IFileService, configuration?: IConfigurationService): TextFileService {
	return new TestTextFileService(files, configuration);
}

class TestTextFileService extends TextFileService {
	constructor(provider: IFileSystemProvider | IFileService, suppliedConfiguration?: IConfigurationService) {
		const configuration = suppliedConfiguration ?? new WorkbenchConfigurationService();
		const workspace = new TestWorkspaceService({ id: 'test-text-files', folders: [] });
		const policy = new FilesConfigurationService(configuration, workspace);
		let ownedFiles: FileService | undefined;
		let files: IFileService;
		if ('registerProvider' in provider) files = provider;
		else files = ownedFiles = createTestFileService(provider);
		super(files, policy, new BrowserElevatedFileService(), configuration);
		if (ownedFiles) this._register(ownedFiles);
		if (!suppliedConfiguration) this._register(configuration as WorkbenchConfigurationService);
		this._register(workspace);
		this._register(policy);
	}
}

/** Uses real component services with an isolated browser-storage backend for each test scope. */
export function createTestComponentServices(storage?: IStorageService, parent?: InstantiationService, document: Document = globalThis.document): InstantiationService {
	const services = parent ? parent.createChild() : new InstantiationService();
	if (storage) {
		services.registerInstance(IStorageService, storage);
	}
	if (parent && !parent.has(IFileService)) {
		// Shadow the editor-only parent's identity descriptor in this new file-owning scope.
		services.registerSingleton(IUriIdentityService, () => services.createInstance(UriIdentityService));
	}
	return registerTestComponentServices(services, document);
}

export function registerTestComponentServices(services: InstantiationService, document: Document = globalThis.document): InstantiationService {
	if (!services.has(ICustomEditorLabelService)) services.registerSingleton(ICustomEditorLabelService, () => services.createInstance(CustomEditorLabelService));
	if (!services.has(IEditorPaneService)) services.registerSingleton(IEditorPaneService, () => services.createInstance(EditorPaneService));
	if (!services.has(IEditorResolverService)) services.registerSingleton(IEditorResolverService, () => services.createInstance(EditorResolverService));
	if (!services.has(IImageResizeService)) { services.registerSingleton(IImageResizeService, () => services.createInstance(ImageResizeService)); }
	if (!services.has(IActionViewItemService)) {
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IActionViewItemService)![1];
		services.registerSingleton(IActionViewItemService, () => services.createInstance(descriptor));
	}
	if (!services.has(ILoggerService)) services.registerInstance(ILoggerService, new NullLoggerService());
	if (!services.has(IChatLayoutService)) services.registerSingleton(IChatLayoutService, () => services.createInstance(ChatLayoutService));
	if (!services.has(IActivityService)) services.registerSingleton(IActivityService, () => services.createInstance(ActivityService));
	if (!services.has(IElevatedFileService)) { services.registerInstance(IElevatedFileService, new BrowserElevatedFileService()); }
	if (!services.has(IWorkbenchEnvironmentService)) {
		const location = document.defaultView!.location;
		services.registerInstance(IWorkbenchEnvironmentService, new BrowserWorkbenchEnvironmentService(location, `http://{{uuid}}.localhost${location.port ? `:${location.port}` : ''}`));
	}
	if (!services.has(IFileService)) {
		services.registerSingleton(IFileService, () => createTestFileService(new MemoryFileService([])));
	}
	if (!services.has(IWebviewService)) {
		services.registerSingleton(IWebviewService, () => services.createInstance(WebviewService));
	}
	if (!services.has(IUriIdentityService)) services.registerSingleton(IUriIdentityService, () => services.createInstance(UriIdentityService));
	if (!services.has(IThemeService)) {
		services.registerSingleton(IThemeService, () => new TestThemeService(darkColorTheme));
	}
	if (!services.has(ITreeSitterLibraryService)) {
		services.registerInstance(ITreeSitterLibraryService, {
			_serviceBrand: undefined,
			onDidChange: Event.None,
			supportsLanguage: () => false,
			createSession: () => { throw new Error('This fixture does not have a syntax backend'); },
		});
	}
	if (!services.has(IStorageService)) {
		services.registerSingleton(IStorageService, () => new BrowserStorageService({ ownerWindow: document.defaultView!, workspaceId: 'test-components', backend: new TestStorageBackend(), flushInterval: 0 }));
	}
	if (!services.has(IAuxiliaryWindowService)) services.registerSingleton(IAuxiliaryWindowService, () => services.createInstance(BrowserAuxiliaryWindowService, document.defaultView!, document.body));
	if (!services.has(IBufferCollabService)) services.registerSingleton(IBufferCollabService, () => services.createInstance(BufferCollabService));
	if (!services.has(ICollabService)) services.registerInstance(ICollabService, { _serviceBrand: undefined, open: async () => { throw new Error('This test host has no collaboration backend'); }, dispose() { }, [Symbol.dispose]() { } });
	return services;
}

class TestStorageBackend implements Storage {
	private readonly values = new Map<string, string>();
	public get length(): number { return this.values.size; }
	public clear(): void { this.values.clear(); }
	public getItem(key: string): string | null { return this.values.get(key) ?? null; }
	public key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
	public removeItem(key: string): void { this.values.delete(key); }
	public setItem(key: string, value: string): void { this.values.set(key, value); }
}

/** Observes the document handed to the real bootstrap across the iframe message boundary. */
export function getWebviewHtml(element: HTMLIFrameElement): string {
	const target = element.contentWindow!;
	const original = target.postMessage;
	const url = new URL(element.src);
	const channel = new URLSearchParams(url.hash.slice(1)).get('channel');
	let html: string | undefined;
	target.postMessage = (message: { type: string; html: string; }) => {
		if (message.type === 'document') html = message.html;
	};
	try {
		const ownerWindow = element.ownerDocument.defaultView!;
		ownerWindow.dispatchEvent(new mainWindow.MessageEvent('message', { source: target, origin: `${url.protocol}//${url.host}`, data: { channel, type: 'bootstrap-ready' } }));
		if (html === undefined) throw new Error('Webview did not send its current document');
		return html;
	} finally {
		target.postMessage = original;
	}
}

/** Assembles the real label owner for editor tests without an extension icon theme. */
export function createTestEditorServices(configuration?: IConfigurationService, parent?: InstantiationService, document: Document = globalThis.document, storage?: IStorageService): InstantiationService {
	const services = createTestComponentServices(storage, parent, document);
	if (!services.has(IWebWorkerService)) services.registerInstance(IWebWorkerService, new WebWorkerService());
	if (!services.has(IContextKeyService)) services.registerSingleton(IContextKeyService, () => new ContextKeyService());
	if (!services.has(ILinkPresentationService)) services.registerSingleton(ILinkPresentationService, () => services.createInstance(LinkPresentationService));
	if (!services.has(ISessionSummaryHoverService)) services.registerSingleton(ISessionSummaryHoverService, () => services.createInstance(SessionSummaryHoverService));
	if (configuration) {
		services.registerInstance(IConfigurationService, configuration);
	} else if (!services.has(IConfigurationService)) {
		services.registerSingleton(IConfigurationService, () => new InMemoryConfigurationService());
	}
	services.registerSingleton(IWorkspaceContextService, () => new TestWorkspaceService({ id: 'test-editor', folders: [] }));
	if (!services.has(IFilesConfigurationService)) services.registerSingleton(IFilesConfigurationService, () => services.createInstance(FilesConfigurationService));
	if (!services.has(IResourceIconRenderer)) services.registerInstance(IResourceIconRenderer, { _serviceBrand: undefined, onDidChangeResourceIcons: Event.None, getFileIconTheme: () => noFileIconTheme, renderFileIcon() { } });
	if (!services.has(IStatusbarService)) services.registerSingleton(IStatusbarService, () => new StatusbarService());
	if (!services.has(IMessageHistoryService)) services.registerInstance(IMessageHistoryService, NullMessageHistoryService);
	if (!services.has(IQuickInputService)) services.registerSingleton(IQuickInputService, () => new TestQuickInputService({ instantiationService: services, container: document.body, contextKeyService: services.get(IContextKeyService) }));
	if (!services.has(IAppServerApi)) registerTestWorkbenchHostServices(services, createDisconnectedRendererApi());
	if (!services.has(IPathService)) services.registerSingleton(IPathService, () => services.createInstance(BrowserPathService));
	if (!services.has(ILabelService)) services.registerSingleton(ILabelService, () => services.createInstance(LabelService));
	if (!services.has(IWorkingCopyService)) services.registerSingleton(IWorkingCopyService, () => services.createInstance(BrowserWorkingCopyService));
	if (!services.has(IWorkingCopyFileService)) services.registerSingleton(IWorkingCopyFileService, () => services.createInstance(WorkingCopyFileService));
	// File-based Chat services resolve in this host scope, alongside their file and working-copy owners.
	if (!services.has(IFileSearchService)) services.registerSingleton(IFileSearchService, () => services.createInstance(BrowserFileSearchService));
	services.registerSingleton(IChatAttachmentResolveService, () => services.createInstance(ChatAttachmentResolveService));
	if (!services.has(IUntitledTextEditorService)) services.registerSingleton(IUntitledTextEditorService, () => services.createInstance(UntitledTextEditorService));
	if (!services.has(ILogService)) services.registerInstance(ILogService, new NullLoggerService());
	if (!services.has(IDecorationsService)) services.registerSingleton(IDecorationsService, () => services.createInstance(DecorationsService, document));
	if (!services.has(ILanguageService)) services.registerSingleton(ILanguageService, () => new LanguageService());
	if (!services.has(IFileTextModelService)) services.registerSingleton(IFileTextModelService, () => services.createInstance(BrowserTextModelService, { onDidChange: Event.None, resolve: async request => ({ resource: request.resource, text: request.bootstrapText ?? '', revision: undefined }), save: async () => ({ revision: undefined }) } satisfies ITextResourceStore, {}));
	if (!services.has(ITextModelResourceService)) services.registerSingleton(ITextModelResourceService, () => services.get(IFileTextModelService));
	if (!services.has(ITextModelService)) services.registerSingleton(ITextModelService, () => services.createInstance(TextModelResolverService));
	services.registerSingleton(IResourceLabelService, () => services.createInstance(ResourceLabelService));
	return services;
}
