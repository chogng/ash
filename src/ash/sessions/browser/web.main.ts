import { AGENT_WINDOW_CONTRIBUTION_ID } from '../services/agentWindow/common/agentWindowService.js';
import '../../workbench/services/imageResize/browser/imageResizeService.js';
import '../../workbench/contrib/screenshotTool/browser/screenshotTool.web.contribution.js';
import '../../workbench/services/imageEditor/browser/imageEditor.contribution.js';
import { migrateLegacyBrowserSettings } from '../../workbench/services/userData/browser/userDataInit.js';
import { URI as SettingsURI } from '../../base/common/uri.js';
import '../../workbench/contrib/url/browser/url.contribution.js';
import '../../platform/meteredConnection/browser/meteredConnectionService.js';
import { AppToolsHost } from '../contrib/appTools/browser/appToolsHost.js';
import { AppServerAppToolsHost } from '../services/appTools/browser/appServerAppToolsHost.js';
import { IndexedDBFileSystemProvider } from '../../platform/files/browser/indexedDBFileSystemProvider.js';
import { Schemas } from '../../base/common/network.js';
import { AppServerProtocolClient } from '../../platform/agentHost/browser/appServerProtocolClient.js';
import { AppServerTextDocumentHost } from '../../workbench/services/textfile/browser/appServerTextDocumentHost.js';
import { IChatEditingService } from '../../workbench/contrib/chat/common/editing/chatEditingService.js';
import { BtwSlashCommandContribution } from '../../workbench/contrib/chat/browser/btwSlashCommand.js';
import { SideChatSlashCommandContribution } from '../../workbench/contrib/chat/browser/sideChatSlashCommand.js';
import { HTMLFileSystemProvider } from '../../platform/files/browser/htmlFileSystemProvider.js';
import { IFileService } from '../../platform/files/common/files.js';
import { IDE_EXTENSIONS_FRAGMENT } from '../../platform/extensionManagement/common/extensionManagementService.js';
import { IDialogService } from '../../platform/dialogs/common/dialogs.js';
import { IQuickInputService } from '../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../platform/workspace/common/workspace.js';
import { FileDialogService } from '../../workbench/services/dialogs/browser/fileDialogService.js';
import { installBaseUiStyles } from '../../base/browser/ui/styles.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { Disposable } from '../../base/common/lifecycle.js';
import { createDisconnectedRendererApi } from '../../workbench/browser/rendererApi.js';
import { BrowserLifecycleService } from '../../workbench/services/lifecycle/browser/lifecycleService.js';
import { BrowserHostColorSchemeService } from '../../workbench/services/themes/browser/browserHostColorSchemeService.js';
import { BrowserContextMenuService } from '../../platform/contextview/browser/contextMenuService.js';
import { connectBrowserWorkbenchHost } from '../../workbench/browser/web.host.js';
import { workspaceFromIdentifier } from '../../platform/workspace/common/workspace.js';
import type { SessionsProfile } from '../common/sessionsProfile.js';
import type { Workbench } from './workbench.js';
import { createSessionsWorkbench } from './workbenchFactory.js';
import { registerTitleService } from '../services/title/browser/titleService.js';
import { BrowserStorageService } from '../../workbench/services/storage/browser/storageService.js';
import { LogService } from '../../platform/log/common/logServiceImpl.js';
import { ConsoleLogSink } from '../../platform/log/common/consoleLogSink.js';
import { selectionFromWorkspace } from '../../workbench/services/sessions/common/workspaceSelection.js';
import { IHostService } from '../../workbench/services/host/browser/host.js';
import { BrowserHostService } from '../../workbench/services/host/browser/browserHostService.js';
import { ILanguagePackStore } from '../../platform/languagePacks/common/languagePackStore.js';
import { BrowserLanguagePackStore } from '../../platform/languagePacks/browser/languagePackStore.js';
import { InstantiationType, registerSingleton } from '../../platform/instantiation/common/extensions.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';
import { IWorkbenchEnvironmentService } from '../../workbench/services/environment/common/environmentService.js';
import { BrowserWorkbenchEnvironmentService } from '../../workbench/services/environment/browser/environmentService.js';
import { createWebUpdateProvider } from '../../workbench/services/update/browser/updateService.js';

registerSingleton(IHostService, new SyncDescriptor(BrowserHostService, [{}], true));
registerSingleton(ILanguagePackStore, BrowserLanguagePackStore, InstantiationType.Delayed);

/** Owns the browser services and Workbench created for one Sessions embedder. */
export class SessionsBrowserMain extends Disposable {
	constructor(private readonly container: HTMLElement, private readonly profile: SessionsProfile) {
		super();
	}

	public async open(): Promise<Workbench> {
		this.assertNotDisposed();
		const { container, profile } = this;
		try {
			let documentClient: AppServerProtocolClient | undefined;
			const connectedHost = await connectBrowserWorkbenchHost('agentWindow', [client => { documentClient = client; return {}; }], true, true);
			if (this.isDisposed) { connectedHost?.dispose(); this.assertNotDisposed(); }
			if (connectedHost) { this._register(connectedHost); }
			installBaseUiStyles();
			this.assertNotDisposed();
			const host = globalThis.ashWebWorkbenchHost;
			const ownerWindow = container.ownerDocument.defaultView;
			if (!ownerWindow) throw new Error('Sessions renderer requires an owner window');
			const browserFiles = host?.webWorkspaceClient ? undefined : this._register(new HTMLFileSystemProvider(ownerWindow.indexedDB, ownerWindow));
			const workbench = await createSessionsWorkbench({
				serviceCollection: new ServiceCollection([
					IWorkbenchEnvironmentService,
					new SyncDescriptor(BrowserWorkbenchEnvironmentService, [
						ownerWindow.location,
						host?.webviewEndpoint,
						{ updateProvider: host?.updateProvider ?? createWebUpdateProvider(container.ownerDocument) },
					]),
				]),
				createAppToolsHost: documentClient ? services => new AppServerAppToolsHost(documentClient!, services.createInstance(AppToolsHost, container.ownerDocument, undefined)) : undefined,
				createTextDocumentHost: documentClient ? services => {
					const editing = services.get(IChatEditingService);
					return services.createInstance(AppServerTextDocumentHost, documentClient!, { applyEdits: editing.applyEdits.bind(editing), finishTurn: editing.finishTurn.bind(editing) });
				} : undefined,
				contributionIds: [
					'workbench.contrib.bulkEditPreview',
					'sessions.artifactAutoSave',
					'sessions.docs.resourceOpener',
					'sessions.docs.backup',
					'sessions.pdfPreview.backup',
					'sessions.chat.copyActionRendering',
					'chat.queuePickerRendering',
					SideChatSlashCommandContribution.ID,
					BtwSlashCommandContribution.ID,
					'workbench.contrib.chatSideChat',
					'workbench.contrib.chatInputSessionLinks',
					'workbench.contrib.policyTelemetry',
					'workbench.contrib.limitIndicator',
					'status.languageStatus',
					'workbench.contrib.mediaPreviewStatusBar',
					'workbench.contrib.opener',
					'chatResponseResourceWorkbenchContribution',
					'workbench.contrib.chatSpeechInstructions',
					'terminalAutoReplies',
					'terminalTelemetry',
					'sessions.contrib.splash',
					'workbench.contrib.webUpdate',
					'workbench.contrib.preferences',
					'workbench.contrib.extensionRecommendations',
					'workbench.contrib.snippets',
					'workbench.contrib.defaultFormatter',
					'workbench.contrib.sessions.editorTitleMenuBridge',
					AGENT_WINDOW_CONTRIBUTION_ID,
					'sessions.contrib.sidePaneLayout',
					'sessions.contrib.filesView',
					'workbench.contrib.call',
					'workbench.contrib.memories',
					'sessions.contrib.multiDiffSource',
					'sessions.openSessionLinkOpener',
					'sessions.contrib.sharedChatInputComposer',
					'sessions.contrib.automationsCustomView',
					'sessions.contrib.titleBarWidget',
					'sessions.titlebar.breadcrumbs',
					'sessions.contrib.titleBarShare',
					'sessions.contrib.inboxOne',
					'sessions.contrib.discussions',
					'sessions.contrib.codeReview.replies',
					'workbench.contrib.sessionsMouseNavigation',
					'sessions.automationSessionsListing',
					'chat.edits.editorOverlay',
					'workbench.contrib.agentEditorComments',
					'chat.promptLanguageFeatures',
					'chat.newPromptFileActions',
					'chat.agentActions',
					'chat.runPromptActions',
					'chat.skillActions',
					'chat.promptActions',
					'workbench.contrib.chatSetup',
					'workbench.contrib.chatContextContribution',
					'workbench.contrib.chatScreenshotActions',
					'chat.contextContributions',
					'workbench.contrib.chatReferenceAttachmentWidgetFactory',
					'chat.sessionReferenceContext',
					'workbench.contrib.dataChannels',
					'workbench.contrib.output',
					'sessions.contrib.agentOutput',
					'workbench.contrib.logs',
					'workbench.contrib.workspaceTrustRequestHandler',
					'workbench.contrib.workspaceFolderManagement',
					'sessions.contrib.workspaceStatus',
					'workbench.contrib.githubLinkPresentations',
					'workbench.contrib.githubFileSystemProvider',
					'workbench.contrib.url',
					'workbench.contrib.chatAccessibilitySignals',
					'workbench.contrib.speechAccessibilitySignal',
					'workbench.contrib.saveAccessibilitySignals',
				],
				createStorageService: async storageOptions => new BrowserStorageService(storageOptions),
				createLogService: () => new LogService({ sinks: [new ConsoleLogSink()] }),
				profile,
				api: host?.api ?? createDisconnectedRendererApi(),
				workspaceSelection: () => host?.workspace ? selectionFromWorkspace(workspaceFromIdentifier(host.workspace)) : { type: 'current' },
				workspace: () => host?.workspace ? workspaceFromIdentifier(host.workspace) : { id: 'sessions', folders: [] },
				createUserDataFileSystemProvider: () => IndexedDBFileSystemProvider.create(ownerWindow.indexedDB, Schemas.vscodeUserData).then(async provider => {
					try {
						await migrateLegacyBrowserSettings(ownerWindow.indexedDB, provider, SettingsURI.from({ scheme: Schemas.vscodeUserData, path: '/user/settings.json' }));
						return provider;
					} catch (error) { provider.dispose(); throw error; }
				}),
				browserFileSystemProvider: browserFiles,
				createFileDialogService: services => {
					const common = {
						quickInput: () => services.get(IQuickInputService),
						fileService: () => services.get(IFileService),
						workspaceRoot: () => services.get(IWorkspaceContextService).getWorkspace().folders[0]?.uri,
					};
					const dialogs = () => services.get(IDialogService);
					if (host?.webWorkspaceClient) {
						return services.createInstance(FileDialogService, { ...common, kind: 'server', client: host.webWorkspaceClient }, dialogs);
					}
					return services.createInstance(FileDialogService, { ...common, kind: 'local', provider: browserFiles!, pickDirectory: (startIn?: FileSystemDirectoryHandle) => (ownerWindow as unknown as Window & { showDirectoryPicker: (options?: { startIn?: FileSystemDirectoryHandle; }) => Promise<FileSystemDirectoryHandle>; }).showDirectoryPicker(startIn ? { startIn } : undefined) }, dialogs);
				},
				createLifecycleService: services => services.createInstance(BrowserLifecycleService, { ownerWindow, onError: onUnexpectedError }),
				returnToWorkbench: () => {
					const location = container.ownerDocument.location;
					location.assign(new URL(profile.workbenchRelativePath, location.href).href);
				},
				openIdeExtensions: options => {
					const url = new URL(profile.workbenchRelativePath, ownerWindow.location.href);
					url.hash = new URLSearchParams({ [IDE_EXTENSIONS_FRAGMENT]: JSON.stringify(options) }).toString();
					ownerWindow.open(url.href, '_blank', 'noopener');
				},
				createContextMenuService: services => services.createInstance(BrowserContextMenuService),
				createHostColorSchemeService: () => new BrowserHostColorSchemeService(ownerWindow),
				registerTitleService,
				container,
			});
			if (this.isDisposed) { workbench.dispose(); this.assertNotDisposed(); }
			this._register(workbench);
			await workbench.whenRestored;
			this.assertNotDisposed();
			return workbench;
		} catch (error) {
			this.dispose();
			throw error;
		}
	}
}
