import { mainWindow, registerWindowScreenInfo } from '../../base/browser/window.js';
import { AGENT_WINDOW_CONTRIBUTION_ID } from '../../workbench/services/sessions/common/agentWindowService.js';
import { isAgentWindowMode, NATIVE_HOST_UPDATE_WINDOW_CONTROLS_CHANNEL, type AgentWindowMode } from '../../platform/native/common/nativeHost.js';
import { IBrowserDownloadService, BrowserDownloadsChannel } from '../../platform/browserView/common/browserDownloads.js';
import '../../workbench/services/imageResize/electron-browser/imageResizeService.js';
import { CancellationError, isCancellationError } from '../../base/common/errors.js';
import { authorizeSessionFolders, createSessionFolderAllocator } from '../../workbench/services/sessions/browser/worktreeTrust.js';
import { createSessionFolderTrustRequestService } from '../browser/sessionFolderTrustRequest.js';
import { removePartsSplash } from '../../workbench/contrib/splash/browser/splash.js';
import { registerBrowserNetworkHost } from '../../platform/browserView/electron-browser/browserNetworkHost.js';
import { IAgentHostConnectionsService } from '../../platform/agentHost/common/agentHostConnectionsService.js';
import { IWorkspaceContextService } from '../../platform/workspace/common/workspace.js';
import { IBrowserViewWorkbenchService } from '../../workbench/contrib/browserView/common/browserView.js';
import { ElectronAuxiliaryWindowService } from '../../workbench/services/auxiliaryWindow/electron-browser/auxiliaryWindowService.js';
import { ILoggerService } from '../../platform/log/common/log.js';
import '../../workbench/contrib/url/browser/url.contribution.js';
import { IPolicyService } from '../../platform/policy/common/policy.js';
import { PolicyChannelClient } from '../../platform/policy/common/policyIpc.js';
import { FileUserDataProvider } from '../../platform/userData/common/fileUserDataProvider.js';
import { AppServerRemoteError } from '../../platform/agentHost/common/appServerError.js';
import { AppServerProtocolClient } from '../../platform/agentHost/browser/appServerProtocolClient.js';
import { AppServerIdeHost, confirmConversationHandoff } from '../../workbench/services/editor/browser/appServerIdeHost.js';
import { IEnvironmentVariableService } from '../../workbench/contrib/terminal/common/environmentVariable.js';
import { AppServerTextDocumentHost } from '../../workbench/services/textfile/browser/appServerTextDocumentHost.js';
import { IChatEditingService } from '../../workbench/contrib/chat/common/editing/chatEditingService.js';
import { FileDialogService } from '../../workbench/services/dialogs/electron-browser/fileDialogService.js';
import { installBaseUiStyles } from '../../base/browser/ui/styles.js';
import { URI } from '../../base/common/uri.js';
import { IFileService } from '../../platform/files/common/files.js';
import { FileService } from '../../platform/files/common/fileService.js';
import { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';
import { addDisposableListener } from '../../base/browser/dom.js';
import { DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { createElectronRendererApi, ElectronRendererLocalApi } from '../../workbench/electron-browser/rendererApi.js';
import { registerLocalTranscriptionService } from '../../workbench/services/localTranscription/electron-browser/localTranscriptionService.js';
import { throwIfCancelled, type CancellationToken } from '../../base/common/cancellation.js';
import { OPEN_IDE_EXTENSIONS_CHANNEL } from '../../platform/extensionManagement/common/extensionManagementService.js';
import { createAppServerWorkspaceTrustApi } from '../../platform/workspace/browser/workspaceTrustApi.js';
import { hasDevelopmentPermissions } from '../../platform/workspace/common/workspaceTrust.js';
import { ISessionFolderAuthorizationService } from '../../workbench/services/sessions/common/sessionFolderAuthorizationService.js';
import { WorkspaceTrustPrompt } from '../../workbench/contrib/workspace/browser/workspace.contribution.js';
import { ElectronContextMenuService } from '../../workbench/services/contextmenu/electron-browser/contextMenuService.js';
import * as nativeContextMenu from '../../base/parts/contextmenu/electron-browser/contextmenu.js';
import type { SessionsProfile } from '../../workbench/services/sessions/common/sessionsProfile.js';
import type { Workbench } from '../browser/workbench.js';
import { createSessionsWorkbench } from '../browser/workbenchFactory.js';
import { registerTitleService } from './titleService.js';
import { AGENTS_WINDOW_DISCARD_STARTUP_WORKSPACE_CHANNEL, AGENTS_WINDOW_READY_CHANNEL, AGENTS_WINDOW_STARTUP_INTENT_CHANNEL, AGENTS_WINDOW_WORKSPACE_CHANNEL, RETURN_TO_WORKBENCH_CHANNEL } from '../common/windowNavigation.js';
import { AGENTS_WINDOW_HANDOFF_AVAILABLE_CHANNEL, AGENTS_WINDOW_HANDOFF_COMPLETE_CHANNEL, AGENTS_WINDOW_HANDOFF_TAKE_CHANNEL, type AgentsWindowHandoff } from '../../platform/window/common/window.js';
import { ElectronLifecycleService } from '../../workbench/services/lifecycle/electron-browser/lifecycleService.js';
import { StartupKind } from '../../workbench/services/lifecycle/common/lifecycle.js';
import { PerfviewContrib } from '../../workbench/contrib/performance/browser/perfviewEditor.js';
import { NativeHostColorSchemeService } from '../../workbench/services/themes/electron-browser/nativeHostColorSchemeService.js';
import { invoke, subscribe } from '../../platform/ipc/electron-browser/rendererIpc.js';
import { ProxyChannel } from '../../base/parts/ipc/common/ipc.js';
import { IBrowserPasswordService } from '../../platform/browserView/common/browserPasswordService.js';
import { IBrowserViewService, ipcBrowserViewChannelName } from '../../platform/browserView/common/browserView.js';
import { artifactFilesChannel, artifactFolder } from '../../platform/artifactCatalog/common/artifactFiles.js';
import { AppServerArtifactArchives, IArtifactArchiveService } from '../../platform/artifactCatalog/browser/artifactArchiveService.js';
import { AppServerCanvasGrants } from '../../platform/artifactCatalog/browser/appServerCanvasGrants.js';
import { ICanvasGrants } from '../../platform/artifactCatalog/common/canvasGrants.js';
import { IArtifactBlockService } from '../../platform/artifactCatalog/common/artifactBlocks.js';
import { ArtifactBlockService } from '../../platform/artifactCatalog/browser/artifactBlockService.js';
import { DiskFileSystemProviderClient } from '../../platform/files/common/diskFileSystemProviderClient.js';
import { IMainProcessService } from '../../platform/ipc/common/mainProcessService.js';
import { URLHandlerChannelClient } from '../../platform/url/common/urlIpc.js';
import { ISecretStorageService } from '../../platform/secrets/common/secrets.js';
import { SecretStorageService } from '../../workbench/services/secrets/electron-browser/secretStorageService.js';
import { IArtifactWriteService } from '../../platform/artifactCatalog/common/artifactWrites.js';
import { AppServerArtifactWrites } from '../../platform/artifactCatalog/browser/appServerArtifactWrites.js';
import { WebArtifactWrites } from '../../platform/artifactCatalog/browser/webArtifactWrites.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { desktopStorageChannelName, type DesktopSessionFolder, IProfileStorageService, IProjectFolderService } from '../../platform/storage/common/profileStorageService.js';
import { DesktopProfileStorageService } from '../../platform/storage/electron-browser/desktopProfileStorageService.js';
import { ElectronIPCMainProcessService } from '../../platform/ipc/electron-browser/mainProcessService.js';
import { WINDOW_FULLSCREEN_CHANGED_CHANNEL, WINDOW_OPERATION_CHANNEL, WINDOW_ZOOM_CHANGED_CHANNEL } from '../../platform/window/common/window.js';
import { getWorkspaceRemoteAuthority, parseWorkspace } from '../../platform/workspace/common/workspace.js';
import { getRemoteWorkspacePath } from '../../platform/remote/common/remote.js';
import { selectionFromWorkspace } from '../../workbench/services/sessions/common/workspaceSelection.js';
import { NativeWorkbenchStorageService } from '../../workbench/services/storage/electron-browser/storageService.js';
import { NativeLogService } from '../../workbench/services/log/electron-browser/logService.js';
import { IPlaywrightService } from '../../platform/browserView/common/playwrightService.js';
import { registerAppServerBrowserHost } from '../../platform/agentHost/electron-browser/appServerBrowserHost.js';
import { IAgentHostCanvasCollection } from '../../workbench/contrib/canvases/common/agentHostCanvas.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { getSingletonServiceDescriptors } from '../../platform/instantiation/common/extensions.js';

/** Starts the Electron Agent Window. */
export async function main(
	profile: SessionsProfile,
	loadContributions: () => Promise<typeof import('../sessions.desktop.main.js')>,
): Promise<IDisposable> {
	installBaseUiStyles();
	const container = document.querySelector<HTMLElement>('#app');
	if (!container) throw new Error('Sessions renderer requires an #app container');
	const sessions = new DisposableStore();
	let workbench: Workbench | undefined;
	let workspaceGeneration = 0;
	let workspaceChange: Promise<void>;
	let drainRequested = false;
	let draining = false;
	const drainHandoffs = async (): Promise<void> => {
		if (draining || !workbench) return;
		draining = true;
		try {
			while (drainRequested) {
				drainRequested = false;
				let handoff: { readonly id: string; readonly options: AgentsWindowHandoff; } | undefined;
				while ((handoff = await invoke<typeof handoff>(AGENTS_WINDOW_HANDOFF_TAKE_CHANNEL))) {
					try {
						if (handoff.options.draft && !handoff.options.conversation && api.appServer.isAvailable) {
							// Main publishes the new context before delivering the handoff.
							// The composer must wait for that context's directory binding.
							const generation = workspaceGeneration;
							await workspaceChange;
							await api.whenWorkspaceDirectoriesReady();
							if (sessions.isDisposed || generation !== workspaceGeneration) throw new CancellationError();
						}
						await workbench.acceptHandoff(handoff.options);
						if (handoff.options.conversation?.handoffId && documentClient) {
							const { sessionId, threadId, handoffId } = handoff.options.conversation;
							await confirmConversationHandoff(documentClient, sessionId, threadId, handoffId);
						}
						await invoke<void>(AGENTS_WINDOW_HANDOFF_COMPLETE_CHANNEL, { id: handoff.id });
					} catch (error) {
						await invoke<void>(AGENTS_WINDOW_HANDOFF_COMPLETE_CHANNEL, { id: handoff.id, error: String(error) });
					}
				}
			}
		} finally {
			draining = false;
			if (drainRequested) void drainHandoffs().catch(onUnexpectedError);
		}
	};
	const requestDrain = (): void => {
		drainRequested = true;
		void drainHandoffs().catch(onUnexpectedError);
	};
	const handoffSubscription = subscribe<void>(AGENTS_WINDOW_HANDOFF_AVAILABLE_CHANNEL, requestDrain);
	sessions.add(toDisposable(() => handoffSubscription.dispose()));
	const permissionDialog = sessions.add(new WorkspaceTrustPrompt(container));
	const workspaceTrust = createSessionFolderTrustRequestService(container, (load, handler, signal) =>
		permissionDialog.show(async () => {
			const prompt = await load();
			removePartsSplash(container.ownerDocument);
			return prompt;
		}, handler, signal), {
		setWindowDimmed: (targetWindow, dimmed) =>
			targetWindow === mainWindow ? invoke<void>(NATIVE_HOST_UPDATE_WINDOW_CONTROLS_CHANNEL, { dimmed }) : Promise.resolve(),
	});
	const transcriptionServices = sessions.add(new InstantiationService());
	const profileServices = sessions.add(new InstantiationService());
	const serviceCollection = new ServiceCollection([IWorkbenchEnvironmentService, new ElectronWorkbenchEnvironmentService(undefined, false, sandboxProcess.isBuilt, sandboxProcess.osRelease)]);
	let logger: NativeLogService;
	let api: Awaited<ReturnType<typeof createElectronRendererApi>>;
	let documentClient: AppServerProtocolClient | undefined;
	let localBrowserClient: AppServerProtocolClient | undefined;
	let initialMode: AgentWindowMode | undefined;
	let restoreEntry: boolean;
	let promptForWorkspaceTrust: boolean;
	try {
		const [windowId, startupIntent] = await Promise.all([
			invoke<unknown>('ash:ipc:window-id'),
			invoke<{ mode?: unknown; restoreEntry?: unknown; promptForWorkspaceTrust?: unknown; } | undefined>(AGENTS_WINDOW_STARTUP_INTENT_CHANNEL),
		]);
		if (!Number.isSafeInteger(windowId) || (windowId as number) <= 0) { throw new TypeError('Invalid Main IPC window ID'); }
		if (!startupIntent || (startupIntent.mode !== undefined && !isAgentWindowMode(startupIntent.mode)) || typeof startupIntent.restoreEntry !== 'boolean' || typeof startupIntent.promptForWorkspaceTrust !== 'boolean') {
			throw new TypeError('Invalid Agents startup intent');
		}
		initialMode = isAgentWindowMode(startupIntent.mode) ? startupIntent.mode : undefined;
		({ restoreEntry, promptForWorkspaceTrust } = startupIntent);
		// Release automation dependencies before their Main IPC connection during window shutdown.
		profileServices.registerSingleton(IMainProcessService, () => profileServices.createInstance(ElectronIPCMainProcessService, windowId as number));
		const mainProcessService = profileServices.get(IMainProcessService);
		const local = sessions.add(profileServices.createInstance(ElectronRendererLocalApi));
		const urlHandler = new URLHandlerChannelClient(mainProcessService.getChannel('url'));
		const desktopStorage = mainProcessService.getChannel(desktopStorageChannelName);
		const allocate = (id: string, title?: string, projectStart?: number) => projectStart === undefined
			? desktopStorage.call<DesktopSessionFolder>('ensureSessionFolder', { id, title: title?.slice(0, 512) })
			: desktopStorage.call<DesktopSessionFolder>('ensureProjectFolder', { id, name: title, start: projectStart });
		let ensureSessionFolder = async (id: string, title?: string) => (await allocate(id, title)).path;
		// Start backend initialization before evaluating Workbench contributions or local IPC state.
		const apiReady = createElectronRendererApi([(client, _appServer, localClient) => { documentClient = client; localBrowserClient = localClient; return {}; }, (_client, _appServer, localClient) => {
			const localTrust = createAppServerWorkspaceTrustApi(localClient);
			const ensure = createSessionFolderAllocator(allocate, localTrust, listener => localClient.onStateChange(listener));
			ensureSessionFolder = ensure;
			serviceCollection.set(IProjectFolderService, {
				_serviceBrand: undefined,
				preview: (name, start) => desktopStorage.call<string>('previewProjectFolder', { name, start }),
				ensure,
			});
			serviceCollection.set(ISessionFolderAuthorizationService, {
				_serviceBrand: undefined,
				isTrusted: async path => {
					const directory = await localTrust.readDirectory(path);
					return hasDevelopmentPermissions(directory.permissions ?? directory.inheritedWorkspacePermissions);
				},
				authorize: (paths, signal, options) => {
					const host = options?.host;
					return authorizeSessionFolders(
						host?.api.workspaceTrust ?? localTrust,
						listener => {
							if (!host) return localClient.onStateChange(listener);
							const subscription = host.api.appServer.onConnectionState(listener);
							return toDisposable(() => subscription.dispose());
						},
						(missing, signal) => workspaceTrust.confirmFoldersTrust({ paths: missing.map(folder => folder.path), remoteHostLabel: host?.label }, signal),
						paths, signal, options,
					);
				},
			});
			return registerLocalTranscriptionService(transcriptionServices, localClient);
		}], { window: 'agentWindow', browser: true, textDocuments: true, appTools: true, agentHosts: true, backupClientId: 'ash-sessions' }, workspaceTrust, mainProcessService, undefined, undefined, local).then(resolved => {
			if (sessions.isDisposed) {
				resolved.dispose();
				throw new CancellationError();
			}
			return sessions.add(resolved);
		});
		const contributionsReady = loadContributions();
		const readZoomFactor = () => invoke<number>(WINDOW_OPERATION_CHANNEL, { kind: 'getZoomFactor' });
		const startupStorage = sessions.add(new MutableDisposable<NativeWorkbenchStorageService>());
		const storageReady = (async () => {
			const storage = startupStorage.value = profileServices.createInstance(NativeWorkbenchStorageService, {
				ownerWindow: window,
				workspaceId: 'sessions',
				profileId: profile.id,
			});
			await storage.initialize();
			return storage;
		})();
		const themeModuleReady = import('../../workbench/services/themes/browser/workbenchThemeService.js');
		const themesReady = Promise.all([local.paths, themeModuleReady]).then(async ([[userDataHome], { loadUserThemes }]) => {
			if (sessions.isDisposed) throw new CancellationError();
			const profileFiles = sessions.add(profileServices.createInstance(FileService));
			sessions.add(profileFiles.registerProvider(userDataHome.scheme, local.localFiles));
			profileServices.registerInstance(IFileService, profileFiles);
			const themes = await loadUserThemes(profileServices, URI.parse(userDataHome.toString().replace(/\/$/u, '') + '/themes'));
			if (sessions.isDisposed) themes.dispose();
			else sessions.add(themes);
		});
		const [
			resolvedApi,
			{ chatContributionIds, windowContributionIds, sessionsChatContributionIds },
			defaultLogLevels,
			workspaceData,
			hostColorScheme,
			fullscreen,
			zoomFactor,
			windowStorage,
		] = await Promise.all([
			apiReady,
			contributionsReady,
			mainProcessService.getChannel('logger').call('getDefaultLogLevels'),
			local.workspace.getWorkspace(),
			local.nativeHost.getOSColorScheme(),
			invoke<boolean>(WINDOW_OPERATION_CHANNEL, { kind: 'getFullscreen' }),
			readZoomFactor(),
			storageReady,
			themesReady,
		]);
		api = resolvedApi;
		const environment = new ElectronWorkbenchEnvironmentService(defaultLogLevels, false, sandboxProcess.isBuilt, sandboxProcess.osRelease);
		profileServices.registerInstance(IWorkbenchEnvironmentService, environment);
		profileServices.registerCollection(new ServiceCollection(
			...getSingletonServiceDescriptors().filter(([id]) => id === IPlaywrightService),
		));
		const playwrightService = profileServices.get(IPlaywrightService);
		serviceCollection.set(IMainProcessService, mainProcessService);
		if (localBrowserClient) {
			serviceCollection.set(ICanvasGrants, new AppServerCanvasGrants(localBrowserClient));
			serviceCollection.set(IArtifactArchiveService, new AppServerArtifactArchives(localBrowserClient));
		}
		serviceCollection.set(IArtifactBlockService, new ArtifactBlockService(api.userDataHome, mainProcessService.getChannel(artifactFilesChannel)));
		// UI-only development hosts start without an App Server. A reconnecting
		// server still owns its client and keeps the normal generation checks.
		serviceCollection.set(IArtifactWriteService, localBrowserClient
			? new AppServerArtifactWrites(localBrowserClient, api.userDataHome, mainProcessService.getChannel(artifactFilesChannel))
			: new WebArtifactWrites(mainWindow.navigator.locks));
		serviceCollection.set(ISecretStorageService, sessions.add(profileServices.createInstance(SecretStorageService)));
		serviceCollection.set(IWorkbenchEnvironmentService, environment);
		serviceCollection.set(IPolicyService, sessions.add(new PolicyChannelClient(mainProcessService.getChannel('policy'))));
		serviceCollection.set(IPlaywrightService, playwrightService);
		serviceCollection.set(IBrowserDownloadService, ProxyChannel.toService<IBrowserDownloadService>(mainProcessService.getChannel(BrowserDownloadsChannel)));
		serviceCollection.set(IBrowserPasswordService, ProxyChannel.toService<IBrowserPasswordService>(mainProcessService.getChannel('browserPasswords')));
		serviceCollection.set(IBrowserViewService, ProxyChannel.toService<IBrowserViewService>(mainProcessService.getChannel(ipcBrowserViewChannelName)));
		logger = sessions.add(profileServices.createInstance(NativeLogService, 'agents'));
		serviceCollection.set(ILoggerService, logger);
		serviceCollection.set(IProfileStorageService, new SyncDescriptor(DesktopProfileStorageService, [desktopStorage, localBrowserClient, api.userDataHome]));
		const workspaceContext = local.workspace;
		const setFullscreen = (fullscreen: boolean): void => { container.classList.toggle('ash-sessions-fullscreen', fullscreen); };
		setFullscreen(fullscreen);
		sessions.add(toDisposable(() => container.classList.remove('ash-sessions-fullscreen')));
		const fullscreenSubscription = subscribe<boolean>(WINDOW_FULLSCREEN_CHANGED_CHANNEL, setFullscreen);
		sessions.add(toDisposable(() => fullscreenSubscription.dispose()));
		const screenInfo = { zoomFactor };
		sessions.add(registerWindowScreenInfo(mainWindow, screenInfo));
		const setZoomFactor = (factor: number): void => {
			screenInfo.zoomFactor = factor;
			container.style.setProperty('--ash-inverse-zoom-factor', (1 / factor).toString());
		};
		setZoomFactor(zoomFactor);
		sessions.add(toDisposable(() => container.style.removeProperty('--ash-inverse-zoom-factor')));
		const zoomSubscription = subscribe<number>(WINDOW_ZOOM_CHANGED_CHANNEL, () => { void readZoomFactor().then(setZoomFactor).catch(onUnexpectedError); });
		sessions.add(toDisposable(() => zoomSubscription.dispose()));
		let lifecycleService!: ElectronLifecycleService;
		const initialWorkspace = parseWorkspace(workspaceData);
		const workspaceAuthority = getWorkspaceRemoteAuthority(initialWorkspace);
		mainProcessService.registerChannel(AGENTS_WINDOW_WORKSPACE_CHANNEL, {
			listen: () => { throw new Error('Agents workspace authorization has no events'); },
			call: async <T>(_context: string, command: string, value: unknown, token?: CancellationToken): Promise<T> => {
				if (command !== 'authorize') throw new TypeError('Invalid Agents workspace operation');
				const target = parseWorkspace(value);
				// The renderer's workspace connection is selected when it starts.
				if (getWorkspaceRemoteAuthority(target) !== workspaceAuthority) return false as T;
				const controller = new AbortController();
				using cancellation = token?.onCancellationRequested(() => controller.abort());
				if (token) throwIfCancelled(token);
				for (const { uri } of target.folders) {
					const accepted = await authorizeSessionFolders(
						api.workspaceTrust,
						listener => {
							const subscription = api.appServer.onConnectionState(listener);
							return toDisposable(() => subscription.dispose());
						},
						(missing, signal) => workspaceTrust.confirmFoldersTrust({ paths: missing.map(folder => folder.path), remoteHostLabel: workspaceAuthority }, signal),
						[workspaceAuthority ? getRemoteWorkspacePath(uri) : uri.fsPath],
						controller.signal,
						{ explicitGrant: true },
					);
					if (!accepted) return false as T;
				}
				return true as T;
			},
		});
		let workspace: typeof initialWorkspace = { id: initialWorkspace.id, folders: [] };
		let workspaceSelection = selectionFromWorkspace(workspace);
		const initialWorkspaceReady = api.workspaceDirectoriesReady.then(async () => {
			const state = await api.appServer.getConnectionState();
			if (sessions.isDisposed || workspaceGeneration !== 0 || state !== 'ready') return;
			const boundFolders = await Promise.all(initialWorkspace.folders.map(async folder =>
				hasDevelopmentPermissions(await api.workspaceTrust.readWorkspaceDirectory(folder.id))));
			if (!sessions.isDisposed && workspaceGeneration === 0 && boundFolders.every(Boolean)) {
				workspace = initialWorkspace;
				workspaceSelection = selectionFromWorkspace(workspace);
			}
		}).catch(error => {
			// A background turn can keep the previous workspace busy. An empty local
			// window can show profile data while draft handoffs still require a binding.
			if (!workspaceAuthority && !initialWorkspace.folders.length &&
				error instanceof AppServerRemoteError && error.errorName === 'EnvironmentBusy') return;
			throw error;
		});
		void initialWorkspaceReady.catch(() => undefined);
		workspaceChange = initialWorkspaceReady;
		const workspaceSubscription = workspaceContext.onDidChange(value => {
			const next = parseWorkspace(value);
			const generation = ++workspaceGeneration;
			workspaceChange = workspaceChange.catch(() => undefined).then(async () => {
				if (sessions.isDisposed || generation !== workspaceGeneration) return;
				await api.reloadWorkspaceDirectories();
				const state = await api.appServer.getConnectionState();
				if (sessions.isDisposed || generation !== workspaceGeneration) return;
				if (state !== 'ready') throw new CancellationError();
				workspace = next;
				workspaceSelection = selectionFromWorkspace(workspace);
			});
			void workspaceChange.catch(error => { if (!isCancellationError(error)) onUnexpectedError(error); });
		});
		sessions.add(toDisposable(() => workspaceSubscription.dispose()));
		workbench = sessions.add(
			await createSessionsWorkbench({
				serviceCollection,
				initialAgentWindowMode: initialMode,
				appToolsClient: documentClient,
				createBrowserHost: documentClient
					? services => {
						const browsers = services.get(IBrowserViewWorkbenchService);
						const networkHost = registerBrowserNetworkHost(services.get(IMainProcessService), services.get(IAgentHostConnectionsService), services.get(IWorkspaceContextService), api.localTcp, localBrowserClient);
						const browserHost = registerAppServerBrowserHost(
							documentClient!,
							services.get(IPlaywrightService),
							services.get(IMainProcessService),
							services.get(IConfigurationService),
							services.get(IAgentHostCanvasCollection),
							owner => browsers.resolveNetwork(owner),
						);
						return toDisposable(() => { browserHost.dispose(); networkHost.dispose(); });
					}
					: undefined,
				createTextDocumentHost: documentClient
					? services => {
						const editing = services.get(IChatEditingService);
						return services.createInstance(AppServerTextDocumentHost, documentClient!, {
							applyEdits: editing.applyEdits.bind(editing),
							finishTurn: editing.finishTurn.bind(editing),
						});
					}
					: undefined,
				createIdeHost: documentClient
					? services => {
						const hosts = new DisposableStore();
						const ide = hosts.add(services.createInstance(AppServerIdeHost, documentClient!));
						hosts.add(services.get(IEnvironmentVariableService).registerCollectionProvider('ash.ide', () => ide.readTerminalEnvironment()));
						return hosts;
					}
					: undefined,
				contributionIds: [
					'workbench.contrib.bulkEditPreview',
					'workbench.contrib.onboarding',
					PerfviewContrib.ID,
					'sessions.artifactAutoSave',
					'sessions.data.toolbar',
					'sessions.sheets.toolbar',
					'sessions.docs.resourceOpener',
					'sessions.docs.backup',
					'sessions.library.assetFiles',
					'sessions.projectMaterialFiles',
					...sessionsChatContributionIds,
					'workbench.contrib.policyTelemetry',
					'workbench.contrib.limitIndicator',
					'status.languageStatus',
					'workbench.contrib.mediaPreviewStatusBar',
					'workbench.contrib.opener',
					'chatResponseResourceWorkbenchContribution',
					'workbench.contrib.chatSpeechInstructions',
					'workbench.contrib.frostedGlass',
					'workbench.contrib.settingsChangeRelauncher',
					'sessions.contrib.splash',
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
					'sessions.contrib.remoteAgentHostContribution',
					'sessions.contrib.sshAgentHostContribution',
					'sessions.contrib.wslAgentHostContribution',
					'sessions.contrib.tunnelAgentHostContribution',
					'sessions.contrib.automationsCustomView',
					'sessions.projectsView',
					'sessions.customizeView',
					'sessions.libraryView',
					'sessions.contrib.meetings',
					'sessions.contrib.titleBarWidget',
					'sessions.titlebar.breadcrumbs',
					'sessions.contrib.share',
					'sessions.contrib.titleBarShare',
					'sessions.contrib.discussions',
					'workbench.contrib.sessionsMouseNavigation',
					'workbench.contrib.sessionsTelemetry',
					'sessions.automationSessionsListing',
					...windowContributionIds,
					'workbench.contrib.screenshotTool',
					'workbench.contrib.developmentProject',
					'workbench.contrib.chatScreenshot',
					'workbench.contrib.agentsWindowInvitation',
					'chat.edits.editorOverlay',
					'sessions.contrib.comments',
					'workbench.contrib.comments',
					'workbench.contrib.editorComments',
					'workbench.contrib.agentEditorComments',
					'chat.promptLanguageFeatures',
					'chat.newPromptFileActions',
					'chat.agentActions',
					'chat.runPromptActions',
					'chat.skillActions',
					'chat.promptActions',
					'workbench.contrib.chatSetup',
					'workbench.contrib.agentHostInputCompletions',
					'workbench.contrib.agentHostQuestionAnswerCompletions',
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
					'workbench.contrib.externalUriOpener',
					'workbench.contrib.browserView',
					'workbench.contrib.browserDownloads',
					'workbench.contrib.canvases',
					'sessions.contrib.canvases',
					'sessions.contrib.remoteCanvases',
					'workbench.contrib.browserView.windowZoomSynchronizer',
					'workbench.contrib.browserView.autoReload',
					'workbench.contrib.sessionBrowserNetwork',
					...chatContributionIds,
					'terminal.native',
					'terminalAutoReplies',
					'terminalTelemetry',
					'workbench.contrib.sessionBrowserViewController',
					'sessions.contrib.codeReview.replies',
					'workbench.contrib.browserView.restore',
					'workbench.contrib.chatAccessibilitySignals',
					'workbench.contrib.speechAccessibilitySignal',
					'workbench.contrib.dictationWarmup',
					'workbench.contrib.saveAccessibilitySignals',
				],
				createLogService: () => {
					// The factory owns failure cleanup and transfers the logger to the Workbench.
					sessions.delete(logger);
					return logger;
				},
				createStorageService: async () => startupStorage.clearAndLeak()!,
				profile,
				api,
				workspaceSelection: () => workspaceSelection,
				workspace: () => workspace,
				openArtifactLinkInHost: resource => urlHandler.handleURL(resource),
				bindLocalWorkspaceFolder: api.bindLocalWorkspaceFolder,
				initialWorkspaceReady,
				createFileDialogService: services => services.createInstance(FileDialogService),
				createLifecycleService: services => {
					lifecycleService = services.createInstance(ElectronLifecycleService, {
						ownerWindow: window,
						onError: onUnexpectedError,
						startupKind: restoreEntry ? StartupKind.ReopenedWindow : undefined,
					});
					sessions.add(lifecycleService.onDidShutdown(() => windowStorage.close()));
					sessions.add(
						lifecycleService.onWillShutdown(event =>
							event.join(
								logger
									.flush()
									.catch(error =>
										console.error('Could not flush Agents logs during shutdown', error),
									),
								'Agents logs flush',
							),
						),
					);
					return lifecycleService;
				},
				nativeHostApi: api.nativeHost,
				ensureSessionFolder,
				createAuxiliaryWindowService: (opener, root, services) =>
					services.createInstance(ElectronAuxiliaryWindowService, opener, root),
				keyboardLayoutProvider: api.keyboardLayout,
				userKeyboardLayoutApi: api.userKeyboardLayout,
				returnToWorkbench: () => {
					void invoke<void>(RETURN_TO_WORKBENCH_CHANNEL).catch(onUnexpectedError);
				},
				openIdeExtensions: options => invoke<void>(OPEN_IDE_EXTENSIONS_CHANNEL, options),
				createUserDataFileSystemProvider: async () =>
					new FileUserDataProvider(api.localFiles, api.userDataHome, {
						folder: artifactFolder,
						provider: sessions.add(new DiskFileSystemProviderClient(mainProcessService.getChannel(artifactFilesChannel))),
					}),
				// Keep custom styling while allowing menus to render above native page views.
				createContextMenuService: services => services.createInstance(ElectronContextMenuService, nativeContextMenu, 'custom'),
				createHostColorSchemeService: services => {
					const colors = services.createInstance(NativeHostColorSchemeService, hostColorScheme);
					void colors.initialize().catch(onUnexpectedError);
					return colors;
				},
				registerTitleService: (titlebarContainer, productName, services) =>
					registerTitleService(titlebarContainer, productName, services, sessions),
				container,
			}),
		);
		requestDrain();
		const activeWorkbench = workbench;
		sessions.add(addDisposableListener(window, 'pagehide', () => {
			void activeWorkbench.shutdown('pageHide').catch(error => console.error('Failed to shut down Sessions Workbench', error)).finally(() => sessions.dispose());
		}, { once: true }));
		await lifecycleService.initialize({ allowWindowReuse: true });
		const discardStartupWorkspace = () => invoke<void>(AGENTS_WINDOW_DISCARD_STARTUP_WORKSPACE_CHANNEL, initialWorkspace.id);
		api.startWorkspaceDirectories(promptForWorkspaceTrust
			? { onTrustDeclined: discardStartupWorkspace }
			: { discardUntrustedWorkspace: discardStartupWorkspace });
		await workbench.whenRestored;
		await invoke<void>(AGENTS_WINDOW_READY_CHANNEL);
		return sessions;
	} catch (error) {
		sessions.dispose();
		throw error;
	}
}
import { IWorkbenchEnvironmentService } from '../../workbench/services/environment/common/environmentService.js';
import { ElectronWorkbenchEnvironmentService } from '../../workbench/services/environment/electron-browser/environmentService.js';
import { sandboxProcess } from '../../base/parts/sandbox/electron-browser/globals.js';
