import { browserDownloadsChannel } from '../../platform/browserView/electron-main/browserDownloadIpc.js';
import { BrowserDownloadMainService } from '../../platform/browserView/electron-main/browserDownloadMainService.js';
import { IBrowserDownloadService, BrowserDownloadsChannel } from '../../platform/browserView/common/browserDownloads.js';
import { SCREEN_CAPTURE_PERMISSION_REQUIRED } from '../../platform/native/common/native.js';
import { GLOBAL_KEYBINDING_TRIGGER_CHANNEL } from '../../platform/globalKeybindings/common/globalKeybindings.js';
import { TerminalWindowRecovery } from './terminalWindowRecovery.js';
import { BrowserNetworkProxy } from '../../platform/browserView/electron-main/browserNetworkProxy.js';
import { WSLRemoteAgentHostService } from '../../platform/agentHost/node/wslRemoteAgentHostService.js';
import type { TunnelAgentHostService } from '../../platform/agentHost/node/tunnelAgentHostService.js';
import { isSSHAgentHost, remoteAgentHostRoot, canonicalAgentHostConnection } from '../../platform/agentHost/common/remoteAgentHostService.js';
import { REMOTE_AGENT_HOST_WSL_DISTROS_CHANNEL } from '../../platform/remote/common/remoteConnectionIpc.js';
import { TerminalWindowLifetimeHost } from '../../platform/terminal/electron-main/terminalWindowLifetimeHost.js';
import { parseJsonc } from '../../base/common/jsonc.js';
import { parseDefaultLogLevels } from '../../workbench/services/log/common/defaultLogLevels.js';
import { LogLevelToString } from '../../platform/log/common/log.js';
import { LOCAL_APP_SERVER_DIAGNOSTICS_CHANNEL, LOCAL_APP_SERVER_RESTART_CHANNEL, type AppServerConnectionTarget, type LocalAppServerDiagnosticOperation } from '../../platform/agentHost/common/appServerTransport.js';
import { RemoteAgentHostConnectionPool } from '../../platform/remote/electron-main/remoteConnectionIpc.js';
import type { ScreenshotMainService } from '../../platform/screenshot/electron-main/screenshotMainService.js';
import { SCREENSHOT_ATTACH_CHANNEL, SCREENSHOT_CANCEL_CHANNEL, SCREENSHOT_OPEN_CHANNEL, SCREENSHOT_PIN_CHANNEL, validateScreenshotPinRequest, type ScreenshotPinRequest, validateScreenshotId, validateScreenshotRequest, type ScreenshotWindowRequest } from '../../platform/screenshot/common/screenshot.js';
import { AshWorkbenchName } from '../common/application.js';
import '../../platform/update/common/update.config.contribution.js';
import { SystemPolicyService } from '../../platform/policy/node/systemPolicyService.js';
import { FilePolicyService } from '../../platform/policy/common/filePolicyService.js';
import { PolicyChannel } from '../../platform/policy/common/policyIpc.js';
import { randomUUID } from 'node:crypto';
import { Worker, MessageChannel } from 'node:worker_threads';
import { WebviewProtocolProvider } from '../../platform/webview/electron-main/webviewProtocolProvider.js';
import { createShellCommandService, isAdmin, TerminalWindowTransferHost } from '../../platform/native/electron-main/nativeHostMainService.js';
import { ChecksumService, checksumChannel } from '../../platform/checksum/electron-main/checksumService.js';
import { ProcessMainService } from '../../platform/process/electron-main/processMainService.js';
import { NullTelemetryServiceShape } from '../../platform/telemetry/common/telemetryUtils.js';
import { GPUProcessTelemetry } from '../../platform/gpu/electron-main/gpuProcessTelemetry.js';
import type { IGPULogMessage } from '../../platform/diagnostics/common/diagnostics.js';
import { GPUCompositingState } from '../../platform/native/electron-main/gpuCompositingState.js';
import { IGPUProcessMainService } from '../../platform/gpu/electron-main/gpuProcessMainService.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { URLHandlerChannel, URLHandlerChannelClient } from '../../platform/url/common/urlIpc.js';
import type { IOpenURLOptions } from '../../platform/url/common/url.js';
import { isArtifactLink, parseArtifactLink } from '../../platform/artifactIntegrations/common/artifactLink.js';
import { pdfLocalRasterRoute } from '../../platform/pdf/electron-main/pdfLocalRaster.js';
import { IThemeMainService } from '../../platform/theme/electron-main/themeMainService.js';
import { ThemeMainService } from '../../platform/theme/electron-main/themeMainServiceImpl.js';
import { Server as MainProcessIPCServer } from '../../base/parts/ipc/electron-main/ipc.electron.js';
import { isRecord } from '../../base/common/types.js';
import { Emitter, Event } from '../../base/common/event.js';
import { BaseSecretStorageService } from '../../platform/secrets/common/secrets.js';
import { TERMINAL_REVIVE_STATE_KEY } from '../../platform/terminal/common/terminal.js';
import { OAuthCallbackHost } from '../../platform/connectors/electron-main/oauthCallbackHost.js';
import { RendererWorkspaceHost } from '../../platform/workspaces/electron-main/rendererWorkspaceHost.js';
import { AppServerBrowserHost } from '../../platform/agentHost/electron-main/appServerBrowserHost.js';
import { rendererSystemHostRoutes } from '../../platform/native/electron-main/rendererSystemHostRoutes.js';
import { nativeImage, nativeTheme, shell, systemPreferences } from 'electron';
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, Menu, Tray, powerMonitor, safeStorage, type BrowserWindowConstructorOptions, type Certificate, type Event as ElectronEvent, type MenuItemConstructorOptions, type WebContents } from 'electron/main';
import { IEncryptionMainService } from '../../platform/encryption/common/encryptionService.js';
import { IBrowserPasswordMainService, BrowserPasswordMainService, browserPasswordChannel } from '../../platform/browserView/electron-main/browserPasswordMainService.js';
import { EncryptionMainService } from '../../platform/encryption/electron-main/encryptionMainService.js';

import { basename, dirname, isAbsolute, join, parse } from 'node:path';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CancellationToken, CancellationTokenSource, throwIfCancelled } from '../../base/common/cancellation.js';
import { OPEN_IDE_EXTENSIONS_CHANNEL, validateExtensionsOpenOptions } from '../../platform/extensionManagement/common/extensionManagementService.js';
import { CancellationError, isCancellationError } from '../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, DisposableTracker, MutableDisposable, installDisposableTracker, type IDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { Lazy } from '../../base/common/lazy.js';
import { assertDefined } from '../../base/common/types.js';
import { AshApplicationId, AshApplicationName } from '../common/application.js';
import { ElectronContextMenu } from '../../base/parts/contextmenu/electron-main/contextmenu.js';
import { ContextMenuWindow } from '../../base/parts/contextmenu/electron-main/contextMenuWindow.js';
import { isContextMenuWindowName } from '../../base/parts/contextmenu/common/contextmenu.js';
import { ElectronMainClipboardService } from '../../platform/clipboard/electron-main/electronMainClipboardService.js';
import { IClipboardService } from '../../platform/clipboard/common/clipboardService.js';
import { AppServerConnectionRelay } from '../../platform/agentHost/electron-main/appServerConnectionRelay.js';
import { DevelopmentAppServerReloader } from '../../platform/app-server-daemon/electron-main/developmentAppServerReloader.js';
import { AppServerDaemonLauncher, createAppServerDaemonLauncher } from '../../platform/app-server-daemon/electron-main/appServerDaemonLauncher.js';
import { AppServerProcessDiagnostics } from '../../platform/app-server-daemon/electron-main/appServerProcessDiagnostics.js';
import { remoteExecutablePath, remoteHostExecutablePath } from '../../platform/remote/node/remotePackage.js';
import { normalizeEntryUrl, TrustedIpcRouter, type IpcRoute } from '../../platform/ipc/electron-main/trustedIpcRouter.js';
import { ipcBrowserViewChannelName } from '../../platform/browserView/common/browserView.js';
import { browserViewChannel } from '../../platform/browserView/electron-main/browserViewIpc.js';
import { isBrowserFavicon } from '../../platform/browserView/common/browserHistory.js';
import { BrowserViewMainService, IBrowserViewMainService } from '../../platform/browserView/electron-main/browserViewMainService.js';
import { artifactFilesChannel } from '../../platform/artifactCatalog/common/artifactFiles.js';
import { cloudChannelName } from '../../platform/cloud/common/cloudHost.js';
import { CloudChannel } from '../../platform/cloud/electron-main/cloudChannel.js';
import { CloudDeviceService } from '../../platform/cloud/electron-main/cloudDeviceService.js';
import { CloudDeviceProcess } from '../../platform/cloud/node/cloudDeviceProcess.js';
import { CloudMainService } from '../../platform/cloud/electron-main/cloudMainService.js';
import { AppServerProfileConnection } from '../../platform/agentHost/node/appServerProfileConnection.js';
import { AppServerArtifactStorage } from '../../platform/artifactCatalog/electron-main/appServerArtifactStorage.js';
import { ArtifactFilesChannel } from '../../platform/artifactCatalog/electron-main/artifactFilesChannel.js';
import { projectMaterialFilesChannel } from '../../platform/projects/common/projectMaterialFiles.js';
import { ProjectMaterialFilesChannel } from '../../platform/projects/electron-main/projectMaterialFilesChannel.js';
import { readFile } from 'node:fs/promises';
import { Client as MessagePortClient } from '../../base/parts/ipc/common/ipc.mp.js';
import { ProxyChannel, type IServerChannel } from '../../base/parts/ipc/common/ipc.js';
import { UtilityProcess } from '../../platform/utilityProcess/electron-main/utilityProcess.js';
import { BrowserViewGroupMainService } from '../../platform/browserView/electron-main/browserViewGroupMainService.js';
import { IPlaywrightService } from '../../platform/browserView/common/playwrightService.js';
import { WebContentsView, session as electronSession } from 'electron/main';
import { formatNlsMessage, localize, localize2, setNlsMessages } from '../../nls.js';
import { ConfigurationService } from '../../platform/configuration/common/configurationService.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { IPolicyService } from '../../platform/policy/common/policy.js';
import { FileService } from '../../platform/files/common/fileService.js';
import { IFileService } from '../../platform/files/common/files.js';
import { IMeteredConnectionService } from '../../platform/meteredConnection/common/meteredConnection.js';
import { METERED_CONNECTION_CHANNEL } from '../../platform/meteredConnection/common/meteredConnectionIpc.js';
import { MeteredConnectionMainService } from '../../platform/meteredConnection/electron-main/meteredConnectionMainService.js';
import { MeteredConnectionChannel } from '../../platform/meteredConnection/electron-main/meteredConnectionChannel.js';
import {
	NATIVE_CONTEXT_MENU_CLOSE_CHANNEL,
	NATIVE_CONTEXT_MENU_POPUP_CHANNEL,
	NATIVE_CONTEXT_MENU_PRESENT_WINDOW_CHANNEL,
	validateContextMenuWindowPresentation,
	validateNativeContextMenuClose,
	validateNativeContextMenuRequest,
	type IContextMenuWindowPresentation,
	type INativeContextMenuRequest,
} from '../../base/parts/contextmenu/common/contextmenu.js';
import { developmentArtifactsPath } from '../../platform/environment/node/developmentArtifacts.js';
import { normalizeExternalUrl } from '../../platform/opener/common/opener.js';
import { ElectronOpenerService } from '../../platform/opener/electron-main/electronOpenerService.js';
import { NativeKeyboardLayoutMainService, keyboardLayoutChannel } from '../../platform/keyboardLayout/electron-main/nativeKeyboardLayoutMainService.js';
import { UserKeyboardLayoutMainService, userKeyboardLayoutChannel } from '../../platform/keyboardLayout/electron-main/userKeyboardLayoutMainService.js';
import { NativeMenubarMainService, nativeMenubarIpcRoutes } from '../../platform/menubar/electron-main/menubarMainService.js';
import { ElectronExtensionHostDebugBroadcastChannel } from '../../platform/debug/electron-main/extensionHostDebugIpc.js';
import { clearElectronApplicationMenu, createElectronMenubarHost, Menubar } from '../../platform/menubar/electron-main/menubar.js';
import { powerMonitorChannel, gpuCompositingChannel, colorSchemeChannel, windowSplashIpcRoutes, nativeHostIpcRoutes, type INativeHostMainService } from '../../platform/native/electron-main/nativeHostIpc.js';
import { applicationBadgeIpcRoute } from '../../platform/native/electron-main/applicationBadge.js';
import type { IApplicationBadge } from '../../platform/native/common/native.js';
import { UpdateMainService } from '../../platform/update/electron-main/updateMainService.js';
import { UpdateChannel } from '../../platform/update/common/updateIpc.js';
import { NATIVE_HOST_ACCESSIBILITY_SUPPORT_CHANGED_CHANNEL, NATIVE_HOST_TERMINAL_REQUEST_CHANNEL, validateOpenAgentsWindow, type AgentWindowMode, type INativeSystemWideKeybinding } from '../../platform/native/common/nativeHost.js';
import { DialogMainService, IDialogMainService } from '../../platform/dialogs/electron-main/dialogMainService.js';
import type { DialogRequest } from '../../platform/dialogs/common/dialogs.js';
import { AGENTS_WINDOW_DISCARD_STARTUP_WORKSPACE_CHANNEL, AGENTS_WINDOW_READY_CHANNEL, AGENTS_WINDOW_STARTUP_INTENT_CHANNEL, AGENTS_WINDOW_WORKSPACE_CHANNEL, RETURN_TO_WORKBENCH_CHANNEL, validateReturnToWorkbench } from '../../sessions/common/windowNavigation.js';
import { AGENTS_WINDOW_HANDOFF_AVAILABLE_CHANNEL, AGENTS_WINDOW_HANDOFF_COMPLETE_CHANNEL, AGENTS_WINDOW_HANDOFF_TAKE_CHANNEL, validateAgentsWindowHandoffComplete, validateAgentsWindowHandoffTake, type AgentsWindowHandoff, type IAgentsWindowHandoffResult } from '../../platform/window/common/window.js';
import { GlobalKeybindingsMainService } from '../../platform/globalKeybindings/electron-main/globalKeybindingsMainService.js';
import { ScreenshotCommandId, ScreenshotShortcutId } from '../../workbench/contrib/screenshotTool/common/constants.js';
import { ChatAIDisabledSettingId } from '../../platform/chat/common/chatSettings.js';
import { OPEN_AGENTS_WINDOW_COMMAND_ID } from '../../workbench/contrib/chat/common/constants.js';
import { StateService } from '../../platform/state/node/stateService.js';
import { IStateService } from '../../platform/state/node/state.js';
import { WorkspacesHistoryMainService, workspacesHistoryChannel } from '../../platform/workspaces/electron-main/workspacesHistoryMainService.js';
import { recentWorkspaceUri, type IRecent } from '../../platform/workspaces/common/workspaces.js';
import { Schemas } from '../../base/common/network.js';
import { resolveHome } from '../../platform/home/node/home.js';
import { DiskFileSystemProviderChannel } from '../../platform/files/electron-main/diskFileSystemProviderServer.js';
import { URI } from '../../base/common/uri.js';
import { extUriBiasedIgnorePathCase } from '../../base/common/resources.js';
import { DiskFileSystemProvider } from '../../platform/files/node/diskFileSystemProvider.js';
import { DiskFileSystemProviderClient, LOCAL_FILE_SYSTEM_CHANNEL_NAME } from '../../platform/files/common/diskFileSystemProviderClient.js';
import { IWindowsMainService, type IOpenConfiguration } from '../../platform/windows/electron-main/windows.js';
import {
	DEFAULT_STARTUP_WINDOW, RESTORE_WINDOWS_SETTING, REUSE_AGENT_WINDOW_SETTING, RUN_ON_STARTUP_SETTING, STARTUP_WINDOW_SETTING, TitleBarSetting,
	parseStartupWindow, parseTitleBarStyle, type StartupWindow, type TitleBarStyleConfiguration,
} from '../../platform/window/common/window.js';
import { WindowsStateHandler, WindowSessionStateHandler, type IWindowSessionEntry, type IWindowSessionWindow } from '../../platform/windows/electron-main/windowsStateHandler.js';
import { WindowsMainService, windowOperationIpcRoute, workspaceContextIpcRoutes, workspaceRecoveryIpcRoute } from '../../platform/windows/electron-main/windowsMainService.js';
import { LifecycleMainService, ILifecycleMainService, windowCloseResponseIpcRoute } from '../../platform/lifecycle/electron-main/lifecycleMainService.js';
import { defaultWindowState, scheduleMacMainWindowRestore, WorkspaceContextMainService, type IWindowState } from '../../platform/window/electron-main/window.js';
import { type IAnyWorkspaceIdentifier, type IWorkspace, getWorkspacePrimaryFolderUri, getWorkspaceRemoteAuthority, hasWorkspaceFileExtension, isRemoteWorkspaceIdentifier, isSingleFolderWorkspaceIdentifier, isWorkspaceIdentifier, serializeWorkspace, UNKNOWN_EMPTY_WINDOW_WORKSPACE, WorkbenchState, workspaceFromIdentifier } from '../../platform/workspace/common/workspace.js';
import { createEmptyWorkspaceIdentifier, getSingleFolderWorkspaceIdentifier, getWorkspaceIdentifier } from '../../platform/workspaces/node/workspaces.js';
import { packagedRemoteRuntimeCatalogSource } from '../../platform/remote/electron-main/packagedRemoteRuntimeCatalog.js';
import { RemoteRuntimeInstaller, remoteRuntimeArtifactFromEnvironment } from '../../platform/remote/electron-main/remoteRuntimeInstaller.js';
import { RemoteRuntimeProvisioner } from '../../platform/remote/electron-main/remoteRuntimeProvisioner.js';
import { RemoteConnectionProfiles } from '../../platform/remote/electron-main/remoteConnectionProfiles.js';
import { RemoteConnections } from '../../platform/remote/electron-main/remoteConnections.js';
import { UnavailableRemoteConnectionApi, type IRemoteConnectionApi } from '../../platform/remote/common/remoteConnectionService.js';
import type { RemoteConnectionDefinition } from '../../platform/remote/common/remoteConnectionService.js';
import { createSshRemoteAuthority, createSshRemoteWorkspaceUri, getRemoteAuthority, getRemoteWorkspacePath, isRemoteResource } from '../../platform/remote/common/remote.js';
import { remotePortForwardingChannel } from '../../platform/remote/electron-main/remotePortForwardingIpc.js';
import { SshPortForwardingService } from '../../platform/remote/electron-main/sshPortForwardingService.js';
import { createRemoteRuntimeInstallProgressLogger } from '../../platform/remote/electron-main/remoteRuntimeBootstrapMainService.js';
import { RemoteRuntimeBootstrapMainService } from '../../platform/remote/electron-main/remoteRuntimeBootstrapMainService.js';
import { RemoteAppServerProcessLauncher } from '../../platform/remote/electron-main/remoteAppServerProcessLauncher.js';
import { ElectronRemoteRuntimeInstallWindow } from '../../platform/remote/electron-main/electronRemoteRuntimeInstallWindow.js';
import { electronRemoteWindowMainHost } from '../../platform/remote/electron-main/electronRemoteWindowMainHost.js';
import { RemoteWindowMainContext } from '../../platform/remote/electron-main/remoteWindowMainContext.js';
import { WORKSPACE_CONTEXT_CHANGED_CHANNEL } from '../../platform/workspace/common/workspaceIpc.js';
import { createAppServerWorkspaceTransitionAdapter, reconnectAppServerWorkspace } from '../../platform/workspaces/electron-main/appServerWorkspaceTransition.js';
import { DEVELOPMENT_DIR_PERMISSIONS, RESTRICTED_DIR_PERMISSIONS, type DirectoryPermissionRequest, type WorkspaceTrustGrant } from '../../platform/workspace/common/workspaceTrust.js';
import { type IWorkspaceTransitionFailure, type WorkspaceTransitionMainServiceOptions, WorkspaceTransitionFailureKind, WorkspaceTransitionMainService, WorkspaceTransitionStatus } from '../../platform/workspaces/electron-main/workspaceTransitionMainService.js';
import { RemoteWorkspaceFile } from '../../platform/workspaces/electron-main/remoteWorkspaceFile.js';
import { WorkspaceEditingMainService, WorkspacesManagementMainService } from '../../platform/workspaces/electron-main/workspacesManagementMainService.js';
import { WORKSPACE_EDIT_CHANNEL, WORKSPACE_EDIT_ERROR_CHANNEL, validateWorkspaceEdit, WORKSPACE_CONFIGURATION_CHANNEL, WORKSPACE_CONFIGURATION_CHANGED_CHANNEL, validateWorkspaceConfigurationRequest } from '../../platform/workspace/common/workspaceIpc.js';
import { StorageMainService, IApplicationStorageMainService } from '../../platform/storage/electron-main/storageMainService.js';
import { StorageScope, StorageTarget } from '../../platform/storage/common/storage.js';
import { AgentsWindowInvitationState, EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY, AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY, AGENTS_WINDOW_INVITATION_IMPRESSION_STORAGE_KEY, type IAgentHostEditorState } from '../../platform/chat/common/agentsWindowInvitation.js';
import { AGENT_HOST_EDITOR_STATE_CHANGED_CHANNEL, validateAgentHostEditorState } from '../../platform/native/common/nativeHost.js';
import { StorageDatabaseChannel } from '../../platform/storage/electron-main/storageIpc.js';
import { DesktopStorageChannel } from '../../platform/storage/electron-main/desktopStorageChannel.js';
import { desktopStorageChannelName } from '../../platform/storage/common/profileStorageService.js';
import { LoggerService } from '../../platform/log/electron-main/loggerService.js';
import { spawn } from 'node:child_process';
import { writableProjectFileExtensions } from '../../../../.build/builtin/agentEditorMetadata.js';
import { hostLogExecutable, hostIntegrityExecutable, imageOpenerExecutable } from '../../../../.build/desktop/hostLogs.js';
import { LoggerChannel } from '../../platform/log/electron-main/logIpc.js';
import { disposableTimeout, TimeoutTimer } from '../../base/common/async.js';
import { WorkspaceOpenTargetKind } from '../../platform/environment/common/argv.js';
import { parseLaunchArguments, parseMainProcessArgv, windowsCommandLine } from '../../platform/environment/node/argvHelper.js';
import { LaunchMainService, parseWindowLaunch, type IStartArguments } from '../../platform/launch/electron-main/launchMainService.js';
import { RemoteTunnelService } from '../../platform/remoteTunnel/node/remoteTunnelService.js';
import { mobileAccessChannel } from '../../platform/remoteTunnel/common/mobileAccess.js';
import { DesktopMobileAccess, type DesktopMobileHost } from '../../platform/remoteTunnel/node/desktopMobileAccess.js';
import { ITunnelProcessCoordinator, TunnelProcessCoordinator } from '../../platform/remoteTunnel/node/tunnelProcessCoordinator.js';
import { ILogService } from '../../platform/log/common/log.js';
import { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';
import { IAuxiliaryWindowsMainService } from '../../platform/auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { AuxiliaryWindowsMainService } from '../../platform/auxiliaryWindow/electron-main/auxiliaryWindowsMainService.js';
import { nodeWorkspacePathService } from '../../platform/workspaces/node/workspaces.js';
import { LocalizationConfiguration } from '../../workbench/services/localization/common/locale.js';
import { fallbackLanguagePackCatalog, loadProductLanguagePackCatalog } from '../../../../.build/desktop/localization/localizationCatalogLoader.js';
import { validateLanguagePackActivation } from '../../platform/languagePacks/common/languagePackActivation.js';
import type { LanguagePackCatalog } from '../../platform/languagePacks/common/languagePackContract.js';
import { NLS_CONFIGURATION_CHANNEL, NLS_ACTIVATE_CHANNEL } from '../../platform/languagePacks/common/languagePackStore.js';
import { HOST_RESTART_CHANNEL, OPEN_IDE_SESSION_CHANNEL, validateOpenIdeSessionRequest, WINDOW_OPEN_EXTERNAL_URI_CHANNEL, WINDOW_TERMINAL_TRANSFER_STARTUP_CHANNEL } from '../../platform/window/common/window.js';
import { getProviderRemoteWorkspace } from '../../platform/remote/common/remote.js';
import { parseOpenSessionLinkUri } from '../../platform/agentHost/common/openSessionLink.js';

// Packaged Main can be bundled independently of the native helpers and utility entries.
const mainOutput = app.isPackaged
	? join(app.getAppPath(), 'dist', 'main')
	: developmentArtifactsPath(app.getAppPath(), 'main');
const utilityOutput = join(mainOutput, 'src', 'ash', 'code', 'electron-utility');

export type AppServerStartupMode = 'required' | 'disabled';

export interface AshApplicationOptions {
	readonly rendererRoot: string;
	/** Selects whether this Electron process starts the App Server before opening its window. */
	readonly appServerStartupMode: AppServerStartupMode;
	/** The development supervisor owns replacement processes through its IPC lifetime. */
	readonly developmentLauncher: boolean;
}

interface PersistentServices {
	readonly state: StateService;
	readonly configuration: ConfigurationService;
	readonly userKeyboardLayout: UserKeyboardLayoutMainService;
}

interface RendererEntry {
	readonly file: string;
	readonly url: string;
	readonly useDevelopmentUrl: boolean;
}

interface WorkbenchWindowRecord {
	readonly id: number;
	readonly windowSessionId: string;
	readonly terminalRecovery: TerminalWindowRecovery;
	terminalTransferStartup: boolean;
	readonly window: BrowserWindow;
	readonly workspaceContext: WorkspaceContextMainService;
	readonly supervisor: AppServerConnectionRelay;
	readonly resources: DisposableStore;
	readonly remoteConnections: IRemoteConnectionApi;
	windowsStateHandler: WindowsStateHandler;
	windowStateTracking: IDisposable;
	openWorkspace?: (root: string) => Promise<void>;
	replaceWorkspace?: (workspace: IAnyWorkspaceIdentifier) => Promise<boolean>;
}

class SessionsWindowRecord extends Disposable {
	readonly workspaceContext: WorkspaceContextMainService;
	readonly remoteConnections: IRemoteConnectionApi;
	readonly runtimeResources = this._register(new MutableDisposable<DisposableStore>());
	readonly retention = this._register(new MutableDisposable<IDisposable>());
	readonly onDidRetain = this._register(new Emitter<void>());
	supervisor: AppServerConnectionRelay | undefined;
	windowState: { readonly window: BrowserWindow; readonly workspaceId: string; readonly handler: WindowsStateHandler; readonly tracking: IDisposable; } | undefined;

	constructor(workspaceContext: WorkspaceContextMainService, remoteConnections: IRemoteConnectionApi, private readonly onRestored: () => void) {
		super();
		this.workspaceContext = this._register(workspaceContext);
		this.remoteConnections = remoteConnections;
	}

	get workspaceId(): string { return this.workspaceContext.getWorkspace().id; }

	/** Artifact stores belong to the workspace used to create the renderer. */
	matchesWorkspace(workspace: IAnyWorkspaceIdentifier, resolvedWorkspace: IWorkspace): boolean {
		const current = this.workspaceContext.getWorkspace();
		return this.windowState?.workspaceId === workspace.id && current.id === workspace.id &&
			getWorkspaceRemoteAuthority(current) === getWorkspaceRemoteAuthority(resolvedWorkspace);
	}

	showIfRetained(): void {
		const window = this.windowState?.window;
		if (!this.retention.value || !window || window.isDestroyed()) return;
		window.show();
		// Native activation can restore visibility without a separate show event.
		if (window.isVisible()) this.didShow();
	}

	didShow(): void {
		if (!this.retention.value) return;
		this.retention.clear();
		this.onRestored();
	}
}

type WindowSessionEntry =
	| { readonly kind: 'workbench'; readonly workspace: IAnyWorkspaceIdentifier; readonly windowSessionId?: string; }
	| { readonly kind: 'sessions' | 'sessions-code'; readonly workspace: IAnyWorkspaceIdentifier; };

const agentsWindowKey = 'agents';
// Replaced at packaging time. Workspace and renderer settings cannot redirect this endpoint.
declare const __ASH_CLOUD_MOBILE_ORIGIN__: string | undefined;

const agentWindowRetentionMs = 120_000;

/** Owns the Electron application's persistent services, Workbench windows, IPC, and shutdown. */
export class AshApplication extends Disposable {
	private readonly rendererRoot: string;
	private readonly appServerStartupMode: AppServerStartupMode;
	private readonly developmentLauncher: boolean;
	private readonly disposableTracker: DisposableTracker | undefined;
	private readonly tracking: globalThis.Disposable | undefined;
	private readonly trustedIpcRouter: TrustedIpcRouter;
	private readonly mainProcessIpcServer = this._register(new MainProcessIPCServer());
	private readonly opener = new ElectronOpenerService(imageOpenerExecutable ? join(mainOutput, imageOpenerExecutable) : undefined);
	private remoteConnections: RemoteConnections | undefined;
	private readonly wslHosts = new WSLRemoteAgentHostService();
	private readonly remoteTunnel = this._register(new MutableDisposable<RemoteTunnelService>());
	private readonly windowPortForwarding = new Map<string, SshPortForwardingService>();
	private readonly browserChannels = new Map<string, { readonly view: IServerChannel<string>; readonly host: IServerChannel<string>; }>();
	private readonly secretChannels = new Map<string, IServerChannel<string>>();
	private readonly sharedProcess = this._register(new UtilityProcess({
		name: 'Ash Browser Automation',
		entryPoint: join(utilityOutput, 'sharedProcess', 'sharedProcessMain.js'),
	}));
	private updateMainService!: UpdateMainService;
	private readonly nativeKeyboardLayout: NativeKeyboardLayoutMainService;
	private readonly globalKeybindings: GlobalKeybindingsMainService;
	private readonly nativeMenubar: NativeMenubarMainService | undefined;
	private readonly profileRoot: string;
	private profileFileSystem!: DiskFileSystemProvider;
	private readonly localizationChanged = this._register(new Emitter<void>());
	private languageActivationSequence = 0;
	private activeLanguagePack: LanguagePackCatalog = fallbackLanguagePackCatalog;
	private restartRequested = false;
	private readonly developmentAppServerReloader = this._register(new MutableDisposable<DevelopmentAppServerReloader>());
	private readonly windowIconPath: string | undefined;

	// Product resources follow platform-owned windows; this map does not select or reuse windows.
	private readonly workbenchWindowData = new Map<number, WorkbenchWindowRecord>();
	private readonly openingWindowSessionIds = new Set<string>();
	private readonly shellCommands = createShellCommandService(app.isPackaged
		? join(app.getAppPath(), 'resources', 'cli')
		: join(app.getAppPath(), 'build', 'code'));
	private readonly terminalWindowTransfers = this._register(new TerminalWindowTransferHost({
		getWindow: windowId => {
			const record = this.workbenchWindowData.get(windowId);
			if (!record || record.window.isDestroyed() || record.window.webContents.isDestroyed()) return undefined;
			const workspace = record.workspaceContext.getWorkspace();
			return {
				workspaceId: workspace.id, remoteAuthority: getWorkspaceRemoteAuthority(workspace),
				requestTransfer: () => this.windowsMainService.getWindowById(windowId)?.send(NATIVE_HOST_TERMINAL_REQUEST_CHANNEL),
			};
		},
		openWindow: async sourceWindowId => {
			const source = this.workbenchWindowData.get(sourceWindowId);
			if (!source || !this.workspaces) throw new Error('Terminal source window is unavailable');
			const target = await this.openWorkspace(source.workspaceContext.getWorkspace(), this.workspaces, true, randomUUID(), true);
			if (!target) throw new Error('Terminal target window could not be opened');
			return target.id;
		},
	}));
	// Explicit extra windows have independent renderer lifetimes and share the profile channels.
	private readonly sessionsByContext = new Map<string, SessionsWindowRecord>();
	private readonly sessionsWindow = this._register(new MutableDisposable<SessionsWindowRecord>());
	private sessionsWindowOpenQueue = Promise.resolve();
	private openedSessionsWindow = false;
	private readonly sessionsApplicationBadges = new Map<number, number>();
	private readonly windowServices = this._register(new InstantiationService(new ServiceCollection([
		IAuxiliaryWindowsMainService,
		new SyncDescriptor(AuxiliaryWindowsMainService, [
			(contents: Electron.WebContents) => BrowserWindow.fromWebContents(contents),
			(bounds: Electron.Rectangle) => screen.getDisplayMatching(bounds),
		]),
	])));
	private readonly auxiliaryWindowsMainService = this.windowServices.get(IAuxiliaryWindowsMainService);
	private readonly windowsMainService: WindowsMainService<BrowserWindow> = this._register(this.windowServices.createInstance(WindowsMainService<BrowserWindow>,
		async (configuration: IOpenConfiguration | undefined, reuseWindow: BrowserWindow | undefined): Promise<BrowserWindow | undefined> => {
			const workspaces = this.workspaces;
			if (!workspaces) {
				throw new Error('Workspace service is not initialized');
			}
			const record = reuseWindow ? this.workbenchWindowData.get(reuseWindow.id) : undefined;
			if (record) {
				await this.windowsMainService.getWindowById(record.window.id)!.ready();
			}
			let workspace: IAnyWorkspaceIdentifier;
			if (!configuration?.workspace && configuration && configuration.files.length > 0) {
				const files = configuration.files.map(file => URI.parse(file.uri));
				const folders = record?.workspaceContext.getResolvedWorkspace().folders;
				if (folders && files.every(file => folders.some(folder => extUriBiasedIgnorePathCase.isEqualOrParent(file, folder.uri)))) {
					return reuseWindow;
				}
				// Rust file access belongs to a workspace. File-only launches establish that scope before opening editors.
				const root = parse(files[0]!.fsPath).root;
				if (files.some(file => !extUriBiasedIgnorePathCase.isEqual(URI.file(parse(file.fsPath).root), URI.file(root)))) {
					throw new Error('Files on separate drives require an explicit multi-root workspace');
				}
				let folder = extUriBiasedIgnorePathCase.dirname(files[0]!);
				while (!files.every(file => extUriBiasedIgnorePathCase.isEqualOrParent(file, folder))) {
					folder = extUriBiasedIgnorePathCase.dirname(folder);
				}
				workspace = await workspaces.resolveFolder(folder.fsPath);
			} else {
				workspace = await this.windowsMainService.resolveWorkspaceOpenTarget(configuration?.workspace, configuration?.cwd ?? process.cwd());
			}
			if (reuseWindow) {
				if (configuration?.workspace || configuration?.files.length) {
					if (!await record!.replaceWorkspace!(workspace)) {
						return undefined;
					}
				}
				return reuseWindow;
			}
			return (await this.openWorkspace(workspace, workspaces, configuration?.forceNewWindow))?.window;
		},
		process.platform,
		nodeWorkspacePathService,
	));
	private readonly dialogs = this._register(new DialogMainService({
		showMessageBox: (options, window) => window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options),
		showOpenDialog: (options, window) => window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options),
		showSaveDialog: (options, window) => window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options),
	}));
	private themeMainService!: ThemeMainService;
	private readonly lifecycleMainService: LifecycleMainService<BrowserWindow>;
	private startupWindowOpeningStarted = false;
	private readonly windowSessionStateHandler: WindowSessionStateHandler<WindowSessionEntry>;
	private readonly pendingWindowLaunches: IStartArguments[] = [];
	private launchMainService!: LaunchMainService;
	private workspacesHistory!: WorkspacesHistoryMainService;
	private jumpListUpdates: Promise<void> = Promise.resolve();
	private workspaces: WorkspacesManagementMainService | undefined;
	private persistentServices: PersistentServices | undefined;
	private readonly storageMainService = this._register(new StorageMainService(join(app.getPath('userData'), 'User')));
	private agentsWindowInvitations!: AgentsWindowInvitationState;
	private invitationPersistence: Promise<void> = Promise.resolve();
	private readonly loggerService = this._register(new LoggerService({
		logsHome: app.getPath('logs'),
		start: () => spawn(join(mainOutput, hostLogExecutable), [], { stdio: 'pipe', windowsHide: true }),
		appServerLog: async () => {
			if (this.appServerStartupMode === 'disabled') return undefined;
			const connection = createAppServerDaemonLauncher({
				packageLocation: { appPath: app.getAppPath(), expectedVersion: app.getVersion(), isPackaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath },
				sourceEnvironment: process.env, profileRoot: this.profileRoot, electronExecutable: process.execPath, role: 'workbench',
			});
			try { return await connection.launcher.getLogPath(); }
			catch (error) {
				this.logService.warn('logs', 'Could not resolve the Local App Server diagnostic log', error);
				return undefined;
			} finally { connection.launcher.dispose(); }
		},
	}));
	private readonly logService = this._register(this.loggerService.createLogger('main'));
	private readonly maintenance = this._register(new MutableDisposable<IDisposable>());
	private extensionHostDebug!: ElectronExtensionHostDebugBroadcastChannel;
	private artifactStorage?: { connection: AppServerProfileConnection; storage: AppServerArtifactStorage; };
	private closePersistentServicesPromise: Promise<void> | undefined;
	private localAppServerRestart: Promise<void> | undefined;
	private readonly appServerProcessDiagnostics = this._register(new AppServerProcessDiagnostics());
	private readonly slowQuit = this._register(new TimeoutTimer());
	private quitRequested = false;
	private cloudDevices?: CloudDeviceService;
	private quitAfterServicesClosed = false;
	private quitAfterStateSaved = false;
	private quitSaveStarted = false;

	constructor(
		options: AshApplicationOptions,
		private readonly stateService: StateService,
		disposableTracker: DisposableTracker | undefined,
		tracking: globalThis.Disposable | undefined,
		@IGPUProcessMainService gpuProcessMainService: IGPUProcessMainService,
		@IInstantiationService mainServices: IInstantiationService,
	) {
		super();
		this._register(mainServices);
		this.windowServices.registerInstance(IGPUProcessMainService, gpuProcessMainService);
		if (process.platform === 'darwin') {
			const desktop: typeof app & { getGPULogMessages?(): IGPULogMessage[]; } = app;
			// Desktop has no remote telemetry transport. Keep crash diagnostics in the main log.
			const log = this.logService;
			const telemetry = new class extends NullTelemetryServiceShape {
				override publicLog2(name: string, data?: unknown): void {
					log.warn('gpu', name, data);
				}
			}();
			this._register(new GPUProcessTelemetry(() => desktop.getGPULogMessages?.() ?? [], gpuProcessMainService, telemetry));
		}
		this._register(gpuProcessMainService.onDidUpdateFeatureStatus(status => {
			this.logService.info('gpu', 'GPU feature status changed', { status: status ?? null });
		}));
		this._register(gpuProcessMainService.onDidExitProcess(({ reason }) => {
			this.logService.warn('gpu', 'GPU process exited', { reason });
		}));
		this.rendererRoot = options.rendererRoot;
		this.appServerStartupMode = options.appServerStartupMode;
		this.developmentLauncher = options.developmentLauncher;
		this.disposableTracker = disposableTracker;
		this.tracking = tracking;
		this.trustedIpcRouter = this._register(new TrustedIpcRouter(ipcMain));
		this.nativeKeyboardLayout = this._register(new NativeKeyboardLayoutMainService());
		this.globalKeybindings = this._register(new GlobalKeybindingsMainService({
			shortcuts: globalShortcut,
			// Global shortcuts also run while another application has focus.
			activeWindowId: () => BrowserWindow.getFocusedWindow()?.id ?? this.windowsMainService.getLastActiveWindow()?.id,
			runCommand: (windowId, commandId, args) => {
				if (commandId !== OPEN_AGENTS_WINDOW_COMMAND_ID) return;
				const options = validateOpenAgentsWindow(args);
				const focused = BrowserWindow.fromId(windowId);
				const parentId = focused ? this.auxiliaryWindowsMainService.getWindowByWebContents(focused.webContents)?.parentId : undefined;
				const record = this.workbenchWindowData.get(parentId ?? windowId);
				if (record) return this.openSessionsWindow(record.workspaceContext.getWorkspace(), record.workspaceContext.getResolvedWorkspace(), options);
				const session = this.sessionsWindow.value;
				if (session && session.windowState?.window.id === (parentId ?? windowId)) {
					return this.openSessionsWindow(session.workspaceContext.getWorkspace(), session.workspaceContext.getResolvedWorkspace(), options);
				}
			},
			onError: error => console.error('Failed to handle a system-wide shortcut', error),
		}));
		this.nativeMenubar = process.platform === 'darwin'
			? this._register(new NativeMenubarMainService(createElectronMenubarHost()))
			: undefined;
		this.profileRoot = resolveHome();
		// Development uses the stock Electron executable; a Windows package must embed this icon in its executable.
		this.windowIconPath = process.platform === 'win32' && !app.isPackaged
			? join(app.getAppPath(), 'resources', 'win32', 'ash.ico')
			: undefined;

		this.lifecycleMainService = this._register(new LifecycleMainService<BrowserWindow>(async (window, failure) => {
			if (this.sessionsWindow.value?.windowState?.window === window) this.sessionsWindow.value.showIfRetained();
			if (failure.kind === 'unresponsive') {
				this.logService.warn('lifecycle', 'Renderer window shutdown response timed out', {
					windowId: window.id, token: failure.token, reason: failure.reason, elapsedMs: failure.elapsedMs,
				});
				// Keep Waiting and a late completion still belong to the original quit.
				await this.windowsMainService.getWindowById(window.id)?.reportWindowError(false, failure.signal);
				return;
			}
			this.cancelQuit();
			this.windowsMainService.failManagedWindowClose(window, failure.message);
			await this.dialogs.showMessageBox({ type: 'error', message: failure.message }, window);
		}, window => {
			if (this.sessionsWindow.value?.windowState?.window === window) this.sessionsWindow.value.showIfRetained();
			this.cancelQuit();
			this.windowsMainService.failManagedWindowClose(window, 'Window close was vetoed');
		}, this.stateService, app.getVersion(), () => this.quitRequested ? 'quit' : 'windowClose', window => {
			// On macOS a second BrowserWindow.close() repeats AppKit's performClose.
			// After the renderer has saved and approved, continue at Electron's
			// beforeunload step for an ordinary top-level window.
			if (process.platform === 'darwin' && window.isClosable() && !window.isFullScreen() && !window.isSimpleFullScreen()
				&& !window.getParentWindow() && !window.getChildWindows().length && !window.webContents.isDestroyed()) {
				window.webContents.close({ waitForBeforeUnload: true });
			} else {
				window.close();
			}
		}));
		this.windowServices.registerInstance(IDialogMainService, this.dialogs);
		this.windowServices.registerInstance(ILifecycleMainService, this.lifecycleMainService);
		this.windowSessionStateHandler = new WindowSessionStateHandler(this.stateService, () => this.getOpenWindowSessions(), isWindowSessionEntry);

		app.on('second-instance', this.onSecondInstance);
		app.on('open-file', this.onOpenFile);
		app.on('open-url', this.onOpenUrl);
		app.on('activate', this.onActivate);
		app.on('window-all-closed', this.onWindowAllClosed);
		this._register(toDisposable(() => {
			app.removeListener('second-instance', this.onSecondInstance);
			app.removeListener('open-file', this.onOpenFile);
			app.removeListener('open-url', this.onOpenUrl);
			app.removeListener('activate', this.onActivate);
			app.removeListener('window-all-closed', this.onWindowAllClosed);
		}));
		app.on('before-quit', this.onBeforeQuit);
		app.on('will-quit', this.onWillQuit);
		app.on('accessibility-support-changed', this.onAccessibilitySupportChanged);
		this._register(toDisposable(() => {
			app.removeListener('before-quit', this.onBeforeQuit);
			app.removeListener('will-quit', this.onWillQuit);
			app.removeListener('accessibility-support-changed', this.onAccessibilitySupportChanged);
		}));
	}

	static async create(options: AshApplicationOptions, mainServices: IInstantiationService): Promise<AshApplication> {
		const state = await StateService.create(join(app.getPath('userData'), 'User', 'globalStorage', 'storage.json'));
		const disposableTracker = app.isPackaged
			? undefined
			: new DisposableTracker();
		const tracking = disposableTracker
			? installDisposableTracker(disposableTracker)
			: undefined;
		try { return mainServices.createInstance(AshApplication, options, state, disposableTracker, tracking); }
		catch (error) {
			await state.close();
			tracking?.[Symbol.dispose]();
			throw error;
		}
	}

	startup(): Promise<void> {
		// The instance lock and profile already belong to this process. The SQLite
		// worker and log helper can start while Electron initializes the native UI.
		return this.lifecycleMainService.startup(app.whenReady(), token => this.startupAfterReady(token), [
			this.storageMainService.initialize(), this.loggerService.initialize(),
		]);
	}

	private async startupAfterReady(token: CancellationToken): Promise<void> {
		if (!app.isReady()) {
			throw new Error('Ash application startup requires Electron to be ready');
		}
		this._register(new WebviewProtocolProvider(this.rendererRoot, process.env.ASH_RENDERER_URL));
		if (process.platform !== 'darwin') {
			clearElectronApplicationMenu();
		}
		const themesDirectoryReady = mkdir(join(this.profileRoot, 'themes'), { recursive: true });
		void themesDirectoryReady.catch(() => undefined);

		let savedLevels: unknown;
		try {
			const document = parseJsonc(await readFile(join(this.profileRoot, 'argv.json'), 'utf8'), 'argv.json');
			if (!isRecord(document)) throw new TypeError(localize('logs.invalidArgv', 'The startup configuration must be a JSON object.'));
			savedLevels = document['log-level'];
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.logService.error('logs', localize('logs.readFailed', 'Could not read startup log levels.'), error);
		}
		const launch = parseLaunchArguments(this.workspaceLaunchArguments(process.argv));
		// The managed backend inherits this choice before its profile runtime opens.
		if (launch.useInMemorySecretStorage) process.env.ASH_USE_INMEMORY_SECRETSTORAGE = '1';
		let defaults = parseDefaultLogLevels(undefined);
		try { defaults = parseDefaultLogLevels(savedLevels); }
		catch (error) { this.logService.error('logs', localize('logs.parseFailed', 'Could not parse startup log levels.'), error); }
		const startupOverrides = [...(launch.verbose ? ['trace'] : []), ...(launch.log ?? [])];
		const commandLevels = parseDefaultLogLevels(startupOverrides);
		defaults = parseDefaultLogLevels(startupOverrides, defaults);
		this.logService.setLevel(defaults.default);
		this.mainProcessIpcServer.registerChannel('logger', new LoggerChannel(this.loggerService, {
			logLevel: startupOverrides.some(value => !value.includes('=')) ? LogLevelToString(commandLevels.default) : undefined,
			initialLogLevel: defaults.default,
			extensionLogLevel: commandLevels.extensions.map(([id, level]) => [id, LogLevelToString(level)]),
		}));
		this.mainProcessIpcServer.registerChannel('secretStorage', {
			call: <T>(context: string, command: string, arg: unknown) => {
				const channel = this.secretChannels.get(context);
				if (!channel) throw new Error('Window secret storage is unavailable');
				return channel.call<T>(context, command, arg);
			},
			listen: <T>(context: string, event: string, arg: unknown) => {
				const channel = this.secretChannels.get(context);
				if (!channel) throw new Error('Window secret storage is unavailable');
				return channel.listen<T>(context, event, arg);
			},
		});
		this.mainProcessIpcServer.registerChannel('browserHost', {
			call: <T>(context: string, command: string, arg: unknown) => this.getBrowserHostChannel(context).call<T>(context, command, arg),
			listen: <T>(context: string, event: string, arg: unknown) => this.getBrowserHostChannel(context).listen<T>(context, event, arg),
		});
		this.mainProcessIpcServer.registerChannel(ipcBrowserViewChannelName, {
			call: <T>(context: string, command: string, arg: unknown) => {
				const channel = this.browserChannels.get(context)?.view;
				if (!channel) { throw new Error('BrowserCapabilityUnavailable'); }
				return channel.call<T>(context, command, arg);
			},
			listen: <T>(context: string, event: string, arg: unknown) => {
				const channel = this.browserChannels.get(context)?.view;
				if (!channel) { throw new Error('BrowserCapabilityUnavailable'); }
				return channel.listen<T>(context, event, arg);
			},
		});
		this.logService.info('lifecycle', 'Desktop startup', { appServer: this.appServerStartupMode });
		await this.createPersistentServices(token);
		throwIfCancelled(token);
		this.windowServices.registerInstance(IConfigurationService, this.services.configuration);
		const meteredConnection = this._register(this.windowServices.createInstance(MeteredConnectionMainService));
		this.windowServices.registerInstance(IMeteredConnectionService, meteredConnection);
		this.mainProcessIpcServer.registerChannel(METERED_CONNECTION_CHANNEL, new MeteredConnectionChannel(meteredConnection));
		this.updateMainService = this._register(this.windowServices.createInstance(UpdateMainService,
			(version: string) => this.lifecycleMainService.prepareUpdateRestart(version), app));
		this.mainProcessIpcServer.registerChannel('remotePortForwarding', remotePortForwardingChannel(context => {
			const service = this.windowPortForwarding.get(context);
			if (!service || service.isDisposed) {
				throw new Error('Remote port-forwarding window is unavailable');
			}
			return service;
		}));
		// Runtime binaries are needed only when inbound hosting actually starts.
		// UI-only windows must not require a prepared backend package at startup.
		const remotePackage = {
			appPath: app.getAppPath(),
			isPackaged: app.isPackaged,
			platform: process.platform,
			resourcesPath: process.resourcesPath
		};
		const tunnelServices = this._register(this.windowServices.createChild(new ServiceCollection([ILogService, this.logService])));
		const coordinator = this._register(tunnelServices.createInstance(TunnelProcessCoordinator, {
			get executable() { return remoteHostExecutablePath(remotePackage); },
			get backendExecutable() { return join(dirname(remoteHostExecutablePath(remotePackage)), process.platform === 'win32' ? 'ash-app-server.exe' : 'ash-app-server'); },
			sshExecutable: process.env.ASH_SSH_PATH ?? 'ssh',
			assets: this.rendererRoot,
			environment: { ...process.env, ASH_HOME: this.profileRoot },
		}));
		tunnelServices.registerInstance(ITunnelProcessCoordinator, coordinator);
		const phoneService = app.isPackaged
			? typeof __ASH_CLOUD_MOBILE_ORIGIN__ === 'string' ? __ASH_CLOUD_MOBILE_ORIGIN__ : undefined
			: process.env.ASH_CLOUD_MOBILE_ORIGIN;
		const mobile = this._register(new DesktopMobileAccess(this.rendererRoot, context => this.mobileHost(context), process.env, coordinator, phoneService));
		this.mainProcessIpcServer.registerChannel(mobileAccessChannel, mobile);
		const remoteTunnel = tunnelServices.createInstance(RemoteTunnelService);
		this.remoteTunnel.value = remoteTunnel;
		this.mainProcessIpcServer.registerChannel('remoteTunnel', remoteTunnel.createChannel(context => {
			const record = [...this.workbenchWindowData.values()].find(candidate => `window:${candidate.id}` === context);
			if (!record || record.window.isDestroyed()) { throw new Error('Remote tunnel window is unavailable'); }
			const workspace = record.workspaceContext.getResolvedWorkspace();
			if (this.appServerStartupMode === 'disabled' || getWorkspaceRemoteAuthority(record.workspaceContext.getWorkspace()) || workspace.folders.length !== 1 || workspace.folders[0].uri.scheme !== 'file') { return undefined; }
			return workspace.folders[0].uri.fsPath;
		}));
		await themesDirectoryReady;
		throwIfCancelled(token);
		const profileFiles = this.profileFileSystem;
		this._register(profileFiles.onDidWatchError(error => this.logService.error('files', 'Failed to watch user profile files', error)));
		this._register(profileFiles.watch(URI.file(this.profileRoot), { recursive: true, excludes: ['**/*.tmp'] }));
		this.mainProcessIpcServer.registerChannel(LOCAL_FILE_SYSTEM_CHANNEL_NAME, this._register(new DiskFileSystemProviderChannel(
			profileFiles, URI.file(this.profileRoot), URI.file(app.getPath('home')),
			async (context, name) => {
				const record = [...this.workbenchWindowData.values()].find(candidate => `window:${candidate.id}` === context);
				if (!record || record.window.isDestroyed()) return undefined;
				const result = await this.dialogs.showSaveDialog({
					defaultPath: name,
					title: localize('dialog.saveFileTitle', 'Save File'),
				}, record.window);
				return !result.canceled && result.filePath ? URI.file(result.filePath) : undefined;
			},
		)));
		const artifactFiles = this._register(this.windowServices.createInstance(
			ArtifactFilesChannel, URI.file(this.profileRoot),
			(context: string) => this.isSessionsWindowContext(context),
			async (context: string, defaultPath: string) => {
				const window = this.sessionsByContext.get(context)?.windowState?.window;
				if (!window || window.isDestroyed()) return undefined;
				const result = await this.dialogs.showOpenDialog({
					title: localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifactsPick' }, 'Choose a parent folder for Artifacts'),
					defaultPath, properties: ['openDirectory', 'createDirectory'],
				}, window);
				return result.canceled ? undefined : result.filePaths[0];
			},
		));
		this.mainProcessIpcServer.registerChannel(artifactFilesChannel, artifactFiles);
		this.mainProcessIpcServer.registerChannel(projectMaterialFilesChannel, this._register(this.windowServices.createInstance(
			ProjectMaterialFilesChannel, URI.file(this.profileRoot), writableProjectFileExtensions,
			(context: string) => this.isSessionsWindowContext(context),
			async (context: string, defaultPath: string) => {
				const window = this.sessionsByContext.get(context)?.windowState?.window;
				if (!window || window.isDestroyed()) return undefined;
				const result = await this.dialogs.showOpenDialog({
					title: localize('projects.localFilesPick', 'Choose a folder for project file copies'),
					defaultPath,
					properties: ['openDirectory'],
				}, window);
				return result.canceled ? undefined : result.filePaths[0];
			},
		)));
		this.mainProcessIpcServer.registerChannel('keyboardLayout', keyboardLayoutChannel(this.nativeKeyboardLayout));
		this.mainProcessIpcServer.registerChannel('userKeyboardLayout', userKeyboardLayoutChannel(this.services.userKeyboardLayout));
		this.mainProcessIpcServer.registerChannel('update', new UpdateChannel(this.updateMainService));
		this.mainProcessIpcServer.registerChannel('process', ProxyChannel.fromService(this.windowServices.createInstance(ProcessMainService), this._store));
		const localeValue = this.services.configuration.getValue(LocalizationConfiguration.locale);
		const workbenchStatePath = join(app.getPath('userData'), 'User', 'globalStorage', 'state.vscdb');
		const storage = this.storageMainService;
		const invitationStorage = { scope: StorageScope.APPLICATION, id: 'application' };
		this.windowServices.registerInstance(IApplicationStorageMainService, storage);
		if (this.appServerStartupMode !== 'disabled') this.startArtifactStorage(artifactFiles);
		const encryption = new EncryptionMainService(safeStorage);
		this.windowServices.registerInstance(IEncryptionMainService, encryption);
		const cloud = this.windowServices.createInstance(CloudMainService, !!launch.useInMemorySecretStorage);
		const deviceHelper = new CloudDeviceProcess(() => {
			if (!app.isPackaged && process.env.ASH_CLOUD_DEVICE_BIN) return process.env.ASH_CLOUD_DEVICE_BIN;
			return join(dirname(remoteHostExecutablePath(remotePackage)), process.platform === 'win32' ? 'ash-cloud-device.exe' : 'ash-cloud-device');
		});
		const devices = this.cloudDevices = this._register(new CloudDeviceService(deviceHelper, {
			allow: async (controller, origin) => {
				const answer = await dialog.showMessageBox({
					type: 'warning', defaultId: 0, cancelId: 0,
					buttons: [localize('cloudDevice.cancel', 'Cancel'), localize('cloudDevice.trust', 'Allow until revoked')],
					message: localize('cloudDevice.allowTitle', 'Allow {0} to run commands on this computer?', controller.name),
					detail: localize('cloudDevice.allowDetail', 'Account {0} · {1}\nDevice ID {2}\nThis device can run any program with your permissions. Ash will stay in the background when windows close. Remove access in Ash Cloud settings.', controller.account, origin, controller.id),
				});
				return answer.response === 1;
			},
			project: async target => {
				const result = await dialog.showOpenDialog({
					title: localize('cloudDevice.projectTitle', 'Send a Git project to {0}', target.name),
					message: localize('cloudDevice.snapshot', 'Cloud will receive the whole repository’s tracked files, including uncommitted changes. Untracked files are excluded.'),
					buttonLabel: localize('cloudDevice.send', 'Send tracked files and run'),
					properties: ['openDirectory'],
				});
				return result.canceled ? undefined : result.filePaths[0];
			},
		}, encryption, storage, !!launch.useInMemorySecretStorage));
		this.mainProcessIpcServer.registerChannel(cloudChannelName, new CloudChannel(cloud, context => this.isSessionsWindowContext(context), devices));
		const verifyCloud = (event: ElectronEvent, contents: WebContents, url: string, error: string, certificate: Certificate, callback: (trusted: boolean) => void) => {
			const window = this.sessionsWindow.value?.windowState?.window;
			if (window && !window.isDestroyed() && window.webContents === contents && cloud.trusts(url, error, certificate.data)) {
				event.preventDefault();
				callback(true);
			}
		};
		app.on('certificate-error', verifyCloud);
		this._register(toDisposable(() => app.off('certificate-error', verifyCloud)));
		const browserPasswords = this._register(this.windowServices.createInstance(BrowserPasswordMainService, !!launch.useInMemorySecretStorage));
		this.windowServices.registerInstance(IBrowserPasswordMainService, browserPasswords);
		this.mainProcessIpcServer.registerChannel('browserPasswords', browserPasswordChannel(browserPasswords));
		this.windowServices.registerInstance(ILogService, this.logService);
		const browserDownloads = this._register(this.windowServices.createInstance(BrowserDownloadMainService));
		const [catalog, invitationSnapshot] = await Promise.all([
			loadProductLanguagePackCatalog(localeValue),
			storage.getItems(invitationStorage),
			devices.restore().catch(() => this.logService.warn('Ash Cloud', 'Could not restore device access')),
			cloud.restore().catch(() => this.logService.warn('Ash Cloud', 'Could not restore the saved connection')),
			browserDownloads.initialize().catch(error => this.logService.error('browserDownloads', error)),
		]);
		throwIfCancelled(token);
		this.activeLanguagePack = catalog;
		setNlsMessages(catalog.locale, catalog.bundles);
		const invitationItems = invitationSnapshot.entries;
		let invitationHistory: Pick<IAgentHostEditorState, 'editorSessionCount' | 'lastShown' | 'agentsWindowSessionCount' | 'lastAgentsWindowSessionCreated'> = {
			editorSessionCount: 0, lastShown: undefined, agentsWindowSessionCount: 0, lastAgentsWindowSessionCreated: undefined,
		};
		try {
			const number = (key: string): number | undefined => invitationItems[key] ? JSON.parse(invitationItems[key]!.value) as number : undefined;
			const restored = validateAgentHostEditorState({
				...invitationHistory, revision: 0, sessions: [], invitation: undefined,
				editorSessionCount: number(EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY) ?? 0,
				agentsWindowSessionCount: number(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY) ?? 0,
				lastAgentsWindowSessionCreated: number(AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY),
				lastShown: invitationItems[AGENTS_WINDOW_INVITATION_IMPRESSION_STORAGE_KEY] ? JSON.parse(invitationItems[AGENTS_WINDOW_INVITATION_IMPRESSION_STORAGE_KEY]!.value) : undefined,
			});
			invitationHistory = { editorSessionCount: restored.editorSessionCount, lastShown: restored.lastShown, agentsWindowSessionCount: restored.agentsWindowSessionCount, lastAgentsWindowSessionCreated: restored.lastAgentsWindowSessionCreated };
		} catch (error) { this.logService.error('windowInvitation', 'Ignoring invalid invitation history', error); }
		this.agentsWindowInvitations = this._register(new AgentsWindowInvitationState(Date.now, invitationHistory));
		this._register(this.agentsWindowInvitations.onDidChange(state => {
			const history = { editorSessionCount: state.editorSessionCount, lastShown: state.lastShown, agentsWindowSessionCount: state.agentsWindowSessionCount, lastAgentsWindowSessionCreated: state.lastAgentsWindowSessionCreated };
			if (JSON.stringify(history) === JSON.stringify(invitationHistory)) return;
			const previousHistory = invitationHistory;
			invitationHistory = history;
			this.invitationPersistence = this.invitationPersistence.catch(() => { }).then(async () => {
				for (const [key, value] of [
					[EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY, history.editorSessionCount],
					[AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, history.agentsWindowSessionCount],
					[AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY, history.lastAgentsWindowSessionCreated],
					[AGENTS_WINDOW_INVITATION_IMPRESSION_STORAGE_KEY, history.lastShown],
				] as const) {
					await storage.updateItems(invitationStorage, key, value === undefined ? null : { value: JSON.stringify(value), target: StorageTarget.MACHINE });
				}
			});
			void this.invitationPersistence.catch(error => {
				if (invitationHistory === history) invitationHistory = previousHistory;
				this.logService.error('windowInvitation', 'Could not persist invitation history', error);
			});
		}));
		this.windowServices.registerInstance(IBrowserDownloadService, browserDownloads);
		this.mainProcessIpcServer.registerChannel(BrowserDownloadsChannel, browserDownloadsChannel(browserDownloads));
		this.mainProcessIpcServer.registerChannel('storage', new StorageDatabaseChannel(storage));
		const sessionFolderKey = 'sessions.storage.chatFolder';
		const chatFolderRoot = () => {
			const root = this.services.state.getItem(sessionFolderKey);
			return typeof root === 'string' && isAbsolute(root) ? root : join(app.getPath('documents'), 'Ash');
		};
		this.mainProcessIpcServer.registerChannel(desktopStorageChannelName, this._register(new DesktopStorageChannel(
			app.getPath('userData'), workbenchStatePath,
			async () => [
				electronSession.defaultSession,
				...(await getPersistentBrowserSessionIds()).map(id => electronSession.fromPartition('persist:ash-browser-' + id)),
			],
			context => this.isSessionsWindowContext(context),
			() => artifactFiles.directory,
			{
				root: chatFolderRoot,
				choose: async () => {
					const window = this.sessionsWindow.value?.windowState?.window;
					if (!window || window.isDestroyed()) return undefined;
					const result = await this.dialogs.showOpenDialog({
						defaultPath: chatFolderRoot(), properties: ['openDirectory', 'createDirectory'],
					}, window);
					const folder = result.filePaths[0];
					if (result.canceled || !folder) return undefined;
					this.services.state.setItem(sessionFolderKey, folder);
					await this.services.state.flush();
					return folder;
				},
			},
			path => shell.openPath(path),
		)));
		const launchServices = this._register(new InstantiationService());
		launchServices.registerInstance(IStateService, this.services.state);
		this.workspacesHistory = this._register(launchServices.createInstance(WorkspacesHistoryMainService));
		this.mainProcessIpcServer.registerChannel('workspaces', workspacesHistoryChannel(this.workspacesHistory));
		if (process.platform === 'win32') {
			this.configureWindowsTaskbar();
		}
		this.themeMainService = this._register(new ThemeMainService(nativeTheme, this.services.state));
		this.windowServices.registerInstance(IThemeMainService, this.themeMainService);
		const compositing = this._register(this.windowServices.createInstance(GPUCompositingState));
		this.mainProcessIpcServer.registerChannel('gpuCompositing', gpuCompositingChannel(compositing));
		this.mainProcessIpcServer.registerChannel('colorScheme', colorSchemeChannel(this.themeMainService));
		this.mainProcessIpcServer.registerChannel('powerMonitor', powerMonitorChannel(powerMonitor));
		this.mainProcessIpcServer.registerChannel('checksum', checksumChannel(app.getAppPath(), app.isPackaged, this._register(new ChecksumService(join(mainOutput, hostIntegrityExecutable)))));
		const wasUpdated = this.lifecycleMainService.wasRestarted;
		const workspaces = new WorkspacesManagementMainService(undefined, new RemoteWorkspaceFile((resource, operation, signal) => this.accessRemoteWorkspaceFile(resource, operation, signal)));
		this.workspaces = workspaces;
		this.remoteConnections = this.createRemoteConnections(workspaces);
		launchServices.registerInstance(IWindowsMainService, this.windowsMainService);
		this.extensionHostDebug = launchServices.createInstance(ElectronExtensionHostDebugBroadcastChannel);
		launchServices.registerInstance(ILogService, this.logService);
		this.launchMainService = this._register(launchServices.createInstance(LaunchMainService));
		if (process.platform === 'darwin') {
			this._register(launchServices.createInstance(Menubar, () => this.mainLocalizationMessages()['taskbar.newWindow']!, this.localizationChanged.event));
			const updateRecentDocuments = (): void => {
				void this.workspacesHistory.updateMacOSRecentDocuments().catch(error => this.logService.error('workspaces', 'Failed to update Dock recent projects', error));
			};
			this._register(this.workspacesHistory.onDidChangeRecentlyOpened(updateRecentDocuments));
			updateRecentDocuments();
		}
		this.mainProcessIpcServer.registerChannel('url', new URLHandlerChannel({ handleURL: (uri, options) => this.handleProtocolUrl(uri, options) }));
		// Once windows can accept user input, finish their setup before requesting normal, vetoable shutdown.
		this.startupWindowOpeningStarted = true;
		{
			using restoration = this.windowSessionStateHandler.beginRestoration();
			await this.openStartupWindows(workspaces, wasUpdated);
		}
		if (this.windowsMainService.getWindowCount() === 0 && this.windowsMainService.managedWindowValues().length === 0) {
			if (!this.quitRequested) app.quit();
			return;
		}
		// The prepared development bundle already declares ash.icns. Replacing
		// it synchronously blocks the renderer's startup IPC on the Main thread.
		if (process.platform === 'darwin' && !app.isPackaged && !existsSync(join(process.resourcesPath, 'ash.icns'))) {
			assertDefined(app.dock, 'macOS Dock API is unavailable');
			app.dock.setIcon(join(app.getAppPath(), 'resources', 'darwin', 'ash.png'));
		}
		await this.windowSessionStateHandler.saveSession();
		this.maintenance.value = disposableTimeout(() => {
			const protectedIds = new Set(this.getOpenWindowSessions().map(window => window.entry.workspace.id));
			for (const session of this.sessionsByContext.values()) protectedIds.add(session.workspaceId);
			for (const entry of this.windowSessionStateHandler.readSession()?.windows ?? []) { protectedIds.add(entry.workspace.id); }
			void storage.cleanUpStorage(protectedIds).catch(error => this.logService.error('storage', 'Failed to clean up Desktop storage', error));
			void this.loggerService.cleanUpLogs().catch(error => this.logService.error('logs', 'Failed to clean up Desktop logs', error));
		}, 30_000);
		if (app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin')) {
			const configuration = this.services.configuration;
			const updateLoginItem = (): void => {
				try {
					app.setLoginItemSettings({ openAtLogin: configuration.getValue(RUN_ON_STARTUP_SETTING) === true });
				} catch (error) {
					this.logService.error('startup', 'Failed to update login item', error);
				}
			};
			this._register(configuration.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration(RUN_ON_STARTUP_SETTING)) updateLoginItem();
			}));
			updateLoginItem();
		}
		this.createTray();
		await this.drainPendingWindowLaunches();
		if (process.platform === 'win32') {
			const update = (): void => {
				this.jumpListUpdates = this.jumpListUpdates.then(() => this.updateWindowsJumpList()).catch(error => console.error('Failed to update Windows Jump List', error));
			};
			this._register(this.workspacesHistory.onDidChangeRecentlyOpened(update));
			this._register(this.services.configuration.onDidChangeConfiguration(update));
			update();
		}
	}

	private async openStartupWindows(workspaces: WorkspacesManagementMainService, wasUpdated: boolean): Promise<void> {
		const launchRequest = parseWindowLaunch(this.workspaceLaunchArguments(process.argv), process.cwd(), this.mainLocalizationMessages()['taskbar.invalidAgentsArguments']!);
		if (launchRequest.agentsWindow) {
			await this.startWindowLaunch(launchRequest);
			return;
		}
		const args = launchRequest.args;
		if (args.urls.length > 0) {
			this.pendingWindowLaunches.push({
				args: {
					...args,
					paths: [],
					workspace: undefined,
					newWindow: false,
					reuseWindow: false,
					wait: false,
					waitMarkerFilePath: undefined,
				},
				cwd: process.cwd(),
			});
		}
		if (args.paths.length > 0 || args.newWindow || args.reuseWindow || args.wait || args.workspace) {
			if (app.isPackaged || process.env.ASH_DEV_AGENTS_WINDOW !== '1') {
				await this.restoreWindowSession(workspaces, true, wasUpdated);
				await this.launchMainService.start({ args, cwd: process.cwd() });
				return;
			}
		}
		const launch = await this.resolveWorkspace();
		if (!app.isPackaged && process.env.ASH_DEV_AGENTS_WINDOW === '1') {
			await this.openSessionsWindow(launch.workspace, await workspaces.resolveWorkspace(launch.workspace), undefined, { promptForWorkspaceTrust: launch.explicit });
			return;
		}
		// Explicit launch targets and app restarts retain their own window intent.
		const startupWindow = launch.explicit || wasUpdated ? undefined
			: parseStartupWindow(this.services.configuration.getValue(STARTUP_WINDOW_SETTING) ?? DEFAULT_STARTUP_WINDOW);
		await this.restoreWindowSession(workspaces, launch.explicit, wasUpdated, startupWindow);
		if (launch.explicit) {
			await this.openWorkspace(launch.workspace, workspaces);
		} else if (this.windowsMainService.getWindowCount() === 0 && this.windowsMainService.managedWindowValues().length === 0) {
			if (startupWindow === 'agents') {
				await this.openSessionsWindow(launch.workspace, await workspaces.resolveWorkspace(launch.workspace));
			} else {
				await this.openWorkspace(launch.workspace, workspaces);
			}
		}
	}

	private async restoreWindowSession(workspaces: WorkspacesManagementMainService, hasExplicitTarget: boolean, wasUpdated: boolean, startupWindow?: StartupWindow): Promise<void> {
		let session = this.windowSessionStateHandler.readSession();
		if (session && startupWindow !== undefined) {
			// Filter before applying restore policy so "last active" can still restore
			// the selected window type when the other type was focused at shutdown.
			const active = session.windows[session.active];
			const windows = session.windows.filter(entry => (entry.kind === 'workbench') === (startupWindow === 'ide'));
			const activeIndex = active ? windows.indexOf(active) : -1;
			session = { windows, active: activeIndex >= 0 ? activeIndex : windows.length - 1 };
		}
		const configuredSetting = this.services.configuration.getValue(RESTORE_WINDOWS_SETTING);
		const selection = this.windowsMainService.selectWindowsToRestore(session, configuredSetting, hasExplicitTarget, wasUpdated);
		using restoration = this.windowSessionStateHandler.beginRestoration();
		// Older versions saved two Agents windows. Restore the focused one, or the last saved one.
		const agentsEntry = selection.active && selection.active.kind !== 'workbench'
			? selection.active : selection.windows.filter(entry => entry.kind !== 'workbench').at(-1);
		for (const entry of selection.windows) {
			try {
				if (entry.kind === 'workbench') {
					await this.performOpenWorkspace(entry.workspace, workspaces, true, { windowSessionId: entry.windowSessionId, restoring: true });
				} else if (entry === agentsEntry) {
					let workspace = entry.workspace;
					let resolvedWorkspace: IWorkspace;
					try {
						resolvedWorkspace = await workspaces.resolveWorkspace(workspace, { restoring: true });
					} catch (error) {
						console.warn('Could not restore the Agents workspace', error);
						workspace = createEmptyWorkspaceIdentifier();
						resolvedWorkspace = workspaceFromIdentifier(workspace);
					}
					await this.openSessionsWindow(workspace, resolvedWorkspace, entry.kind === 'sessions-code' ? { mode: 'code' } : undefined, { restoreEntry: true });
				}
			} catch (error) {
				console.error('Failed to restore window', error);
			}
		}
		const active = selection.active;
		if (active) {
			if (active.kind === 'workbench') {
				const window = active.windowSessionId
					? [...this.workbenchWindowData.values()].find(record => record.windowSessionId === active.windowSessionId)?.window
					: this.windowsMainService.findWorkspace(active.workspace);
				if (window) this.windowsMainService.getWindowById(window.id)?.focus();
			}
			else {
				const window = this.windowsMainService.managedWindow(agentsWindowKey);
				if (window) this.windowsMainService.getWindowById(window.id)?.focus();
			}
		}
	}

	private startArtifactStorage(files: ArtifactFilesChannel): void {
		const { launcher, generationFile } = createAppServerDaemonLauncher({
			packageLocation: { appPath: app.getAppPath(), expectedVersion: app.getVersion(), isPackaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath },
			sourceEnvironment: process.env, profileRoot: this.profileRoot, electronExecutable: process.execPath, role: 'agents',
		});
		this._register(launcher);
		const connection = this._register(new AppServerProfileConnection(launcher, this.profileRoot, {
			clientName: 'ash-artifact-storage', clientVersion: app.getVersion(), capabilities: { artifactStorage: 1 },
		}, (message, error) => this.logService.warn('artifactStorage', message, error)));
		const storage = this._register(new AppServerArtifactStorage(connection.client, files, this.storageMainService));
		this.artifactStorage = { connection, storage };
		if (generationFile) this._register(this.registerDevelopmentAppServerConnection(generationFile, launcher, connection));
		void connection.start().catch(error => this.logService.warn('artifactStorage', 'Application storage connection failed', error));
	}

	private createTray(): void {
		if (process.platform !== 'win32' && process.platform !== 'darwin' && !this.artifactStorage) return;
		const iconDirectory = join(app.getAppPath(), 'resources', 'tray');
		const iconSize = process.platform === 'darwin' ? 18 : 16;
		const loadIcon = (color: 'black' | 'white') => {
			const icon = nativeImage.createFromPath(join(iconDirectory, `ash-${color}-${iconSize}.png`));
			icon.addRepresentation({ scaleFactor: 1.5, buffer: readFileSync(join(iconDirectory, `ash-${color}-${iconSize * 1.5}.png`)) });
			icon.addRepresentation({ scaleFactor: 2, buffer: readFileSync(join(iconDirectory, `ash-${color}-${iconSize * 2}.png`)) });
			return icon;
		};
		const blackIcon = loadIcon('black');
		if (process.platform === 'darwin') blackIcon.setTemplateImage(true);
		const whiteIcon = process.platform === 'win32' ? loadIcon('white') : undefined;
		const tray = new Tray(whiteIcon && nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? whiteIcon : blackIcon);
		this._register(toDisposable(() => tray.destroy()));
		tray.setToolTip(AshApplicationName);
		const activate = (): void => this.handleActivate();
		tray.on('click', activate);
		tray.on('double-click', activate);
		this._register(toDisposable(() => {
			tray.removeListener('click', activate);
			tray.removeListener('double-click', activate);
		}));
		let menuUpdates: Promise<void> = Promise.resolve();
		const updateMenu = (): void => {
			menuUpdates = menuUpdates.then(async () => {
				const recents = await this.workspacesHistory.getRecentlyOpened();
				if (this.isDisposed) {
					return;
				}
				const messages = this.mainLocalizationMessages();
				const recentItems: MenuItemConstructorOptions[] = recents.workspaces.map(recent => ({
					label: this.recentProjectLabel(recent),
					click: () => this.handleLaunchArguments(this.workspacesHistory.getWorkspaceLaunchArguments(recent), process.cwd()),
				}));
				if (recentItems.length === 0) {
					recentItems.push({ label: messages['shell.noRecentProjects']!, enabled: false });
				}
				recentItems.push({ type: 'separator' }, {
					label: messages['shell.clearRecentProjects']!,
					enabled: recents.workspaces.length > 0,
					click: () => { void this.workspacesHistory.clearRecentlyOpened().catch(error => console.error('Failed to clear recent projects', error)); },
				});
				const items: MenuItemConstructorOptions[] = [
					{ label: messages['tray.showWindow']!, click: () => this.handleActivate() },
					{ label: messages['taskbar.newWindow']!, click: () => this.handleLaunchArguments(['--new-window'], process.cwd()) },
				];
				items.push({ label: messages['taskbar.agentsWindow']!, click: () => this.handleLaunchArguments(['--agents-window'], process.cwd()) });
				items.push(
					{ type: 'separator' },
					{ label: messages['shell.recentProjects']!, submenu: recentItems },
					{ type: 'separator' },
					{ label: messages['tray.quit']!, click: () => app.quit() },
				);
				tray.setContextMenu(Menu.buildFromTemplate(items));
			}).catch(error => console.error('Failed to update tray menu', error));
		};
		this._register(this.workspacesHistory.onDidChangeRecentlyOpened(updateMenu));
		this._register(this.services.configuration.onDidChangeConfiguration(updateMenu));
		this._register(this.localizationChanged.event(updateMenu));
		updateMenu();
		if (whiteIcon) {
			const updateIcon = (): void => tray.setImage(nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? whiteIcon : blackIcon);
			nativeTheme.on('updated', updateIcon);
			this._register(toDisposable(() => nativeTheme.removeListener('updated', updateIcon)));
		}
	}

	async disposeAfterStartupFailure(): Promise<void> {
		this.windowsMainService.dispose();
		this.sessionsWindow.dispose();
		try {
			await this.closePersistentServices();
		} finally {
			this.dispose();
			this.releaseDisposableTracker();
		}
	}

	private readonly onSecondInstance = (_event: ElectronEvent, arguments_: string[], cwd: string, data: unknown): void => {
		// A supervised replacement retries the lock until this instance exits;
		// forwarding each attempt would repeatedly open its files and windows here.
		if (!app.isPackaged && isRecord(data) && data.developmentLauncher === true) return;
		if (data && typeof data === 'object' && 'launchArguments' in data) {
			if (!Array.isArray(data.launchArguments) || !data.launchArguments.every((argument: unknown) => typeof argument === 'string')) {
				throw new TypeError('Invalid launch arguments from another process');
			}
			this.handleLaunchArguments(data.launchArguments, cwd);
			return;
		}
		this.handleSecondInstance(arguments_, cwd);
	};
	private readonly onOpenFile = (event: ElectronEvent, file: string): void => {
		event.preventDefault();
		this.handleLaunchArguments([`--file-uri=${pathToFileURL(file)}`], process.cwd());
	};
	private readonly onOpenUrl = (event: ElectronEvent, url: string): void => {
		event.preventDefault();
		this.handleLaunchArguments([`--open-url=${url}`], process.cwd());
	};
	private readonly onActivate = (): void => { this.handleActivate(); };
	private readonly onWindowAllClosed = (): void => { this.handleWindowAllClosed(); };

	/** Electron argv includes its executable and, in development, the app entry. */
	handleSecondInstance(arguments_: readonly string[], cwd: string): void {
		this.handleLaunchArguments(this.workspaceLaunchArguments(arguments_), cwd);
	}

	handleLaunchArguments(arguments_: readonly string[], cwd: string): void {
		let launch: IStartArguments;
		try {
			launch = parseWindowLaunch(arguments_, cwd, this.mainLocalizationMessages()['taskbar.invalidAgentsArguments']!);
		} catch (error) {
			void this.reportWindowOpenFailure(error);
			return;
		}
		if (!this.persistentServices || !this.workspaces) {
			this.pendingWindowLaunches.push(launch);
			return;
		}
		void this.startWindowLaunch(launch).catch(error => this.reportWindowOpenFailure(error));
	}

	private async startWindowLaunch(launch: IStartArguments): Promise<void> {
		if (!launch.agentsWindow) {
			const args = launch.args;
			if (args.urls.length === 0 || args.paths.length > 0 || args.workspace || args.newWindow || args.reuseWindow || args.wait) {
				await this.launchMainService.start(launch);
			}
			for (const originalUrl of args.urls) {
				await this.handleProtocolUrl(URI.parse(originalUrl), { originalUrl });
			}
			return;
		}
		const workspaces = this.workspaces;
		assertDefined(workspaces, 'Workspace service is not initialized');
		const activeWindow = this.windowsMainService.getLastActiveWindow('workbench');
		const active = activeWindow ? this.workbenchWindowData.get(activeWindow.id) : undefined;
		const retained = this.sessionsWindow.value?.retention.value ? this.sessionsWindow.value : undefined;
		const workspace = launch.args.workspace
			? await this.windowsMainService.resolveWorkspaceOpenTarget(launch.args.workspace, launch.cwd)
			: active?.workspaceContext.getWorkspace() ?? retained?.workspaceContext.getWorkspace() ?? createEmptyWorkspaceIdentifier();
		await this.openSessionsWindow(workspace, await workspaces.resolveWorkspace(workspace), undefined, { promptForWorkspaceTrust: launch.args.workspace !== undefined, newWindow: launch.args.newWindow });
	}

	private async handleProtocolUrl(uri: URI, options?: IOpenURLOptions): Promise<boolean> {
		if (isArtifactLink(uri)) {
			await this.openArtifactLink(uri);
			return true;
		}
		if (uri.scheme !== 'ash') {
			return false;
		}
		const url = new URL(uri.toString());
		const windowId = url.searchParams.get('windowId');
		if (uri.authority === 'file') {
			const arguments_: string[] = [];
			if (windowId === '_blank') {
				arguments_.push('--new-window');
			} else if (windowId) {
				const window = this.windowsMainService.getWindows().find(window => String(window.id) === windowId);
				if (!window) {
					return false;
				}
				this.windowsMainService.getWindowById(window.id)?.focus();
				arguments_.push('--reuse-window');
			}
			url.searchParams.delete('windowId');
			arguments_.push(`--open-url=${url.toString()}`);
			await this.launchMainService.start({ args: parseLaunchArguments(arguments_), cwd: process.cwd() });
			return true;
		}
		if (windowId === '_blank' || (!windowId && !this.windowsMainService.getLastActiveWindow('workbench'))) {
			await this.launchMainService.start({ args: parseLaunchArguments(['--new-window']), cwd: process.cwd() });
		}
		const window = windowId && windowId !== '_blank'
			? this.windowsMainService.getWindows().find(window => String(window.id) === windowId)
			: this.windowsMainService.getLastActiveWindow('workbench');
		if (!window) {
			return false;
		}
		// Renderer readiness guarantees that its URL handler channel has been registered.
		await this.windowsMainService.getWindowById(window.id)!.ready();
		const handler = new URLHandlerChannelClient(this.mainProcessIpcServer.getChannel('urlHandler', client => client.ctx === `window:${window.id}`));
		return handler.handleURL(uri, options);
	}

	private async openArtifactLink(uri: URI): Promise<void> {
		const link = parseArtifactLink(uri);
		if (!link) throw new Error(localize({ bundle: 'ash.artifacts', key: 'invalidLink' }, 'This artifact link is invalid.'));
		const workspaces = this.workspaces;
		assertDefined(workspaces, 'Workspace service is not initialized');
		const unavailable = () => new Error(localize({ bundle: 'ash.artifacts', key: 'linkWorkspace' }, 'The artifact’s original workspace is unavailable.'));
		const known = [...this.getOpenWindowSessions().map(({ entry }) => entry), ...(this.windowSessionStateHandler.readSession()?.windows ?? [])]
			.find(entry => entry.workspace.id === link.workspace.id)?.workspace;
		let workspace = known ?? link.workspace;
		let resolved: IWorkspace;
		try {
			if (isSingleFolderWorkspaceIdentifier(workspace) && workspace.uri.scheme === 'file') {
				workspace = await workspaces.resolveFolder(workspace.uri.fsPath);
			} else if (!known) {
				if (isWorkspaceIdentifier(workspace) && workspace.configPath.scheme === 'file' && hasWorkspaceFileExtension(workspace.configPath)) {
					workspace = getWorkspaceIdentifier(workspace.configPath, workspace.remoteAuthority);
				} else if (isSingleFolderWorkspaceIdentifier(workspace)) {
					workspace = getSingleFolderWorkspaceIdentifier(workspace.uri, workspace.sessionId);
				} else if (!/^empty-window-[0-9a-f-]{36}$/u.test(workspace.id) || isWorkspaceIdentifier(workspace)) {
					throw unavailable();
				}
			}
			if (workspace.id !== link.workspace.id) throw unavailable();
			resolved = await workspaces.resolveWorkspace(workspace);
		} catch {
			throw unavailable();
		}
		if (resolved.configuration && resolved.folders.length === 0) throw unavailable();
		await this.openSessionsWindow(workspace, resolved, { artifact: uri.toString() });
	}

	private configureWindowsTaskbar(): void {
		const iconPath = this.windowIconPath ?? process.execPath;
		// Shell shortcuts run outside the dev launcher: retain the entry and Electron data directory.
		const launchArguments = this.shellLaunchArguments();
		const configureWindow = (_event: ElectronEvent, window: BrowserWindow): void => {
			window.setAppDetails({
				appId: AshApplicationId,
				appIconPath: iconPath,
				appIconIndex: 0,
				relaunchDisplayName: AshApplicationName,
				relaunchCommand: windowsCommandLine([process.execPath, ...launchArguments, '--new-window']),
			});
		};
		app.on('browser-window-created', configureWindow);
		this._register(toDisposable(() => app.removeListener('browser-window-created', configureWindow)));
	}

	private shellLaunchArguments(): string[] {
		const arguments_ = app.isPackaged ? [] : [app.getAppPath()];
		arguments_.push(`--user-data-dir=${app.getPath('userData')}`);
		return arguments_;
	}


	private recentProjectLabel(recent: IRecent): string {
		return recent.label ?? basename(recentWorkspaceUri(recent).fsPath);
	}

	private async updateWindowsJumpList(): Promise<void> {
		if (this.isDisposed) {
			return;
		}
		const messages = this.mainLocalizationMessages();
		const iconPath = this.windowIconPath ?? process.execPath;
		const launchArguments = this.shellLaunchArguments();
		const actions = [
			{ title: messages['taskbar.newWindow']!, description: messages['taskbar.newWindowDescription']!, argument: '--new-window' },
		];
		actions.push({ title: messages['taskbar.agentsWindow']!, description: messages['taskbar.agentsWindowDescription']!, argument: '--agents-window' });
		await this.workspacesHistory.updateWindowsJumpList({
			executable: process.execPath,
			launchArguments,
			iconPath,
			recentProjectsTitle: messages['shell.recentProjects']!,
			tasks: actions,
		});
	}

	private recordRecentWorkspace(workspace: IWorkspace): void {
		let recent: IRecent;
		if (workspace.configuration?.scheme === Schemas.file) {
			recent = { workspace: { id: workspace.id, configPath: workspace.configuration }, label: workspace.name ?? basename(workspace.configuration.fsPath) };
		} else {
			const primary = getWorkspacePrimaryFolderUri(workspace);
			if (primary?.scheme !== Schemas.file) {
				return;
			}
			recent = { folderUri: primary, label: workspace.folders[0]!.name };
		}
		void this.workspacesHistory.addRecentlyOpened([recent]).catch(error => console.error('Failed to record recent project', error));
	}

	private mainLocalizationMessages(): Readonly<Record<string, string>> {
		// Main owns these system labels; use their English originals before applying
		// the active window's catalog, independently of the renderer's NLS resolver.
		const messages: Record<string, string> = {
			'taskbar.newWindow': localize2('taskbar.newWindow', 'New Window').original,
			'shell.recentProjects': localize2('shell.recentProjects', 'Recent Folders & Workspaces').original,
			'shell.noRecentProjects': localize2('shell.noRecentProjects', 'No Recent Projects').original,
			'shell.clearRecentProjects': localize2('shell.clearRecentProjects', 'Clear Recently Opened').original,
			'tray.showWindow': localize2('tray.showWindow', 'Show Ash').original,
			'tray.quit': localize2('tray.quit', 'Quit Ash').original,
			'taskbar.newWindowDescription': localize2('taskbar.newWindowDescription', 'Open a new Ash window').original,
			'taskbar.agentsWindow': localize2('taskbar.agentsWindow', 'Open Agents Window').original,
			'taskbar.agentsWindowDescription': localize2('taskbar.agentsWindowDescription', 'Open the Ash Agents window').original,
			'taskbar.invalidAgentsArguments': localize2('taskbar.invalidAgentsArguments', 'Use --agents-window to open the Agents window. Add --new-window for a separate window or --folder or --workspace to select a project. File, reuse and wait options are unavailable.').original,
		};
		// System menus consume only these labels; copying the entire product catalog
		// on every recent-project or taskbar update creates thousands of unused entries.
		const translations = this.activeLanguagePack.bundles.ash;
		for (const key of Object.keys(messages)) messages[key] = translations?.[key] ?? messages[key]!;
		return messages;
	}

	/** Focuses a live window, or recreates an empty Workbench when none remains. */
	handleActivate(): void {
		const active = this.windowsMainService.getLastActiveWindow();
		if (active) {
			this.windowsMainService.getWindowById(active.id)?.focus();
			return;
		}
		const workspaces = this.workspaces;
		if (!workspaces || !this.persistentServices) return;
		void this.openWorkspace(createEmptyWorkspaceIdentifier(), workspaces).catch(error => this.reportWindowOpenFailure(error));
	}

	/** Electron does not finish a macOS quit after the state-save retry closes the last window. */
	handleWindowAllClosed(): void {
		if ((this.artifactStorage || this.reopeningAgentsWindow || (process.platform === 'win32' && this.cloudDevices?.hosting)) && !this.quitRequested) return;
		if (this.quitRequested && !this.closePersistentServicesPromise) {
			this.logService.trace('lifecycle', 'Last native window closed during quit');
		}
		if (this.quitRequested || process.platform !== 'darwin') app.quit();
	}

	private createProfileWatcherClient(): MessagePortClient {
		const entryPoint = join(utilityOutput, 'fileWatcher', 'fileWatcherMain.js');
		if (process.platform === 'darwin') {
			// Node joins worker threads during exit. An FSEvents call can still
			// block after every window and shutdown participant has finished.
			const watcher = this._register(new UtilityProcess({ name: 'Ash File Watcher', entryPoint, args: [this.profileRoot] }));
			const port = watcher.connect('profile');
			return new MessagePortClient({
				postMessage: data => port.postMessage(data), start: () => port.start(), close: () => port.close(),
				addEventListener: (type, listener) => type === 'message' ? port.on('message', listener) : port.on('close', listener as () => void),
				removeEventListener: (type, listener) => type === 'message' ? port.off('message', listener) : port.off('close', listener as () => void),
			}, 'profile');
		}
		const watcherThread = new Worker(entryPoint, {
			argv: [this.profileRoot],
			execArgv: [],
			name: 'ash-profile-file-watcher',
		});
		const { port1: watcherPort, port2 } = new MessageChannel();
		this._register(toDisposable(() => {
			void watcherThread.terminate().catch(error => this.logService.error('files', 'Failed to stop the profile file watcher', error));
		}));
		watcherThread.once('error', error => {
			this.logService.error('files', 'Profile file watcher failed', error);
			watcherPort.close();
		});
		watcherThread.once('exit', () => watcherPort.close());
		watcherThread.postMessage({ context: 'profile', port: port2 }, [port2]);
		// Node types these as Event callbacks; the IPC boundary validates MessageEvent byte payloads.
		return new MessagePortClient({
			postMessage: data => watcherPort.postMessage(data), start: () => watcherPort.start(), close: () => watcherPort.close(),
			addEventListener: (type, listener) => watcherPort.addEventListener(type, listener as unknown as Parameters<typeof watcherPort.addEventListener>[1]),
			removeEventListener: (type, listener) => watcherPort.removeEventListener(type, listener as unknown as Parameters<typeof watcherPort.removeEventListener>[1]),
		}, 'profile');
	}

	private async createPersistentServices(token: CancellationToken): Promise<void> {
		let configuration: ConfigurationService | undefined;
		let userKeyboardLayout: UserKeyboardLayoutMainService | undefined;
		try {
			let watcher: DiskFileSystemProviderClient | undefined;
			if (process.platform !== 'win32') {
				const watcherClient = this._register(this.createProfileWatcherClient());
				const watcherChannel = watcherClient.getChannel(LOCAL_FILE_SYSTEM_CHANNEL_NAME);
				this._register(watcherChannel.listen<unknown>('watchError')(error => {
					if (typeof error !== 'string') throw new TypeError('Invalid file watcher error');
					this.logService.error('files', 'Failed to watch user profile files', error);
				}));
				watcher = this._register(new DiskFileSystemProviderClient(watcherChannel));
			}
			this.profileFileSystem = this._register(new DiskFileSystemProvider([URI.file(this.profileRoot)], watcher));
			this._register(this.profileFileSystem.onDidWatchError(error => this.logService.error('files', 'Failed to watch user profile files', error)));
			const files = this._register(new FileService());
			this._register(files.registerProvider(Schemas.file, this.profileFileSystem));
			let policies: IPolicyService;
			if (process.platform === 'linux') {
				const systemFiles = this._register(new FileService());
				const systemProvider = this._register(new DiskFileSystemProvider([URI.file('/etc')]));
				this._register(systemFiles.registerProvider(Schemas.file, systemProvider));
				policies = this._register(new FilePolicyService(URI.file('/etc/ash/policies.json'), systemFiles, this.logService));
			} else {
				policies = this._register(new SystemPolicyService(this.logService));
			}
			this.mainProcessIpcServer.registerChannel('policy', this._register(new PolicyChannel(policies)));
			this.windowServices.registerInstance(IPolicyService, policies);
			const scope = this._register(this.windowServices.createChild(new ServiceCollection([IFileService, files], [IPolicyService, policies], [ILogService, this.logService])));
			configuration = scope.createInstance(ConfigurationService, URI.file(join(this.profileRoot, 'settings.json')));
			const layoutReady = UserKeyboardLayoutMainService.create({
				filePath: join(this.profileRoot, 'keyboard-layout.json'),
				watchFile: (filePath, onChange) => {
					const resource = URI.file(filePath);
					const subscriptions = new DisposableStore();
					subscriptions.add(files.onDidChangeFiles(event => {
						if (!event.resources || event.resources.some(changed => extUriBiasedIgnorePathCase.isEqualOrParent(resource, changed))) onChange();
					}));
					try { subscriptions.add(files.watch(resource)); }
					catch (error) { subscriptions.dispose(); throw error; }
					return subscriptions;
				},
				openResource: (filePath) => shell.openPath(filePath),
				onError: (error) => {
					console.error('Failed to process user keyboard layout', error);
				},
			}).then(layout => {
				userKeyboardLayout = layout;
				return layout;
			});
			await Promise.all([configuration.initialize(), layoutReady]);
			throwIfCancelled(token);
			this.persistentServices = { state: this.stateService, configuration, userKeyboardLayout: userKeyboardLayout! };
		} catch (error) {
			await Promise.all([
				configuration?.dispose(),
				userKeyboardLayout?.close(),
			]);
			throw error;
		}
	}

	private windowConfigurationValues(): Readonly<Record<string, unknown>> {
		const configuration = this.services.configuration;
		return Object.fromEntries(configuration.keys().user.map(key => [key, configuration.getValue(key)]));
	}

	private async resolveWorkspace(): Promise<{ readonly workspace: IAnyWorkspaceIdentifier; readonly explicit: boolean; }> {
		try {
			const target = parseLaunchArguments(this.workspaceLaunchArguments(process.argv)).workspace;
			return {
				workspace: await this.windowsMainService.resolveWorkspaceOpenTarget(target, process.cwd()),
				explicit: target !== undefined,
			};
		} catch (error) {
			console.error('Failed to resolve startup workspace', error);
			return { workspace: createEmptyWorkspaceIdentifier(), explicit: true };
		}
	}

	private workspaceLaunchArguments(arguments_: readonly string[]): string[] {
		return parseMainProcessArgv({
			arguments: arguments_,
			packaging: app.isPackaged ? 'packaged' : 'development',
			appPath: app.getAppPath(),
		});
	}

	private async drainPendingWindowLaunches(): Promise<void> {
		while (this.pendingWindowLaunches.length > 0 && !this.quitRequested) {
			const launch = this.pendingWindowLaunches.shift()!;
			try {
				await this.startWindowLaunch(launch);
			} catch (error) {
				await this.reportWindowOpenFailure(error);
			}
		}
	}

	private async openWorkspace(workspace: IAnyWorkspaceIdentifier, workspaces: WorkspacesManagementMainService, forceNewWindow = false, windowSessionId?: string, terminalTransferStartup = false): Promise<WorkbenchWindowRecord | undefined> {
		if (forceNewWindow) {
			return this.performOpenWorkspace(workspace, workspaces, true, { windowSessionId, terminalTransferStartup });
		}
		const window = await this.windowsMainService.openWorkspace(workspace, async () => (await this.performOpenWorkspace(workspace, workspaces))?.window);
		return window ? this.workbenchWindowData.get(window.id) : undefined;
	}

	private async performOpenWorkspace(workspace: IAnyWorkspaceIdentifier, workspaces: WorkspacesManagementMainService, forceNewWindow = false, options: { readonly windowSessionId?: string; readonly terminalTransferStartup?: boolean; readonly restoring?: boolean; readonly terminalRecovery?: TerminalWindowRecovery; } = {}): Promise<WorkbenchWindowRecord | undefined> {
		let windowSessionId = options.windowSessionId;
		const existingWindow = this.windowsMainService.findWorkspace(workspace);
		const existing = existingWindow ? this.workbenchWindowData.get(existingWindow.id) : undefined;
		if (existing && !forceNewWindow) {
			this.windowsMainService.getWindowById(existing.window.id)?.focus();
			return existing;
		}
		const resources = new DisposableStore();
		let reservedWindowSessionId: string | undefined;
		try {
			const resolvedWorkspace = await workspaces.resolveWorkspace(workspace, options);
			if ('configPath' in workspace) workspace = { ...workspace, ...(getWorkspaceRemoteAuthority(resolvedWorkspace) ? { remoteAuthority: getWorkspaceRemoteAuthority(resolvedWorkspace) } : {}) };
			// A closed window's checkpoint can outlive the open-window session list.
			// Claim an unoccupied identity before opening yields to another launch.
			const occupied = (id: string): boolean => this.openingWindowSessionIds.has(id) || [...this.workbenchWindowData.values()].some(record => record.windowSessionId === id);
			if (!windowSessionId) {
				const saved = this.windowSessionStateHandler.readSession()?.windows.find(entry => entry.kind === 'workbench' && entry.workspace.id === workspace.id && entry.windowSessionId && !occupied(entry.windowSessionId));
				windowSessionId = saved?.kind === 'workbench' ? saved.windowSessionId : undefined;
				if (!windowSessionId) {
					const snapshot = await this.storageMainService.getItemsIfExists({ scope: StorageScope.WORKSPACE, id: workspace.id });
					const key = Object.keys(snapshot?.entries ?? {}).find(key => /^terminal\.revive\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(key) && !occupied(key.slice('terminal.revive.'.length)));
					windowSessionId = key?.slice('terminal.revive.'.length);
				}
			}
			windowSessionId ??= randomUUID();
			if (occupied(windowSessionId)) throw new Error('Window session is already open');
			this.openingWindowSessionIds.add(windowSessionId);
			reservedWindowSessionId = windowSessionId;
			const workspaceContext = resources.add(new WorkspaceContextMainService(workspace, resolvedWorkspace));
			const supervisor = resources.add(this.createAppServerConnectionRelay(workspace, resources));

			if (this.appServerStartupMode === 'required' && !await this.startAppServerWithRecovery(supervisor)) {
				resources.dispose();
				return undefined;
			}
			return await this.openWorkbenchWindow(workspaceContext, workspaces, supervisor, resources, windowSessionId, options.terminalTransferStartup ?? false, options.terminalRecovery);
		} catch (error) {
			resources.dispose();
			throw error;
		} finally {
			if (reservedWindowSessionId) this.openingWindowSessionIds.delete(reservedWindowSessionId);
		}
	}

	private contextMenuIpcRoutes(contextMenu: ElectronContextMenu, menuWindows: ContextMenuWindow): readonly IpcRoute<unknown, unknown>[] {
		// Sender trust and window-scoped registration belong to the desktop host.
		return [
			{
				channel: NATIVE_CONTEXT_MENU_PRESENT_WINDOW_CHANNEL,
				validate: validateContextMenuWindowPresentation,
				invoke: request => menuWindows.present(request as IContextMenuWindowPresentation),
			},
			{
				channel: NATIVE_CONTEXT_MENU_POPUP_CHANNEL,
				validate: validateNativeContextMenuRequest,
				invoke: request => contextMenu.popup(request as INativeContextMenuRequest),
			},
			{
				channel: NATIVE_CONTEXT_MENU_CLOSE_CHANNEL,
				validate: validateNativeContextMenuClose,
				invoke: () => contextMenu.close(),
			},
		];
	}

	private mainProcessIpcRoutes(window: BrowserWindow, localAppServer: () => AppServerConnectionRelay | undefined): readonly IpcRoute<unknown, unknown>[] {
		return [
			pdfLocalRasterRoute(() => localAppServer()?.options.enabled === true),
			{
				channel: NLS_CONFIGURATION_CHANNEL,
				validate: value => { if (value !== undefined) { throw new TypeError('Startup language takes no arguments'); } return undefined; },
				invoke: () => this.services.configuration.getValue(LocalizationConfiguration.locale) ?? 'en',
			},
			{
				channel: NLS_ACTIVATE_CHANNEL,
				validate: validateLanguagePackActivation,
				invoke: async value => {
					const request = ++this.languageActivationSequence;
					const source = value as ReturnType<typeof validateLanguagePackActivation>;
					const catalog = 'load' in source ? await source.load() : source;
					if (request !== this.languageActivationSequence || this.activeLanguagePack === catalog) return;
					this.activeLanguagePack = catalog;
					setNlsMessages(catalog.locale, catalog.bundles);
					this.localizationChanged.fire();
					if (process.platform === 'win32') { this.configureWindowsTaskbar(); }
				},
			},
			{
				channel: HOST_RESTART_CHANNEL,
				validate: value => { if (value !== undefined) { throw new TypeError('Restart takes no arguments'); } return undefined; },
				invoke: () => { this.restartRequested = true; app.quit(); },
			},
			{
				channel: LOCAL_APP_SERVER_RESTART_CHANNEL,
				validate: value => { if (value !== undefined) throw new TypeError('App Server restart takes no arguments'); return undefined; },
				invoke: () => {
					const options = localAppServer()?.options;
					if (!options?.enabled || !(options.processLauncher instanceof AppServerDaemonLauncher)) {
						throw new Error('No local App Server lifecycle is available for this window');
					}
					// One restart serves every window attached to this profile.
					return this.localAppServerRestart ??= options.processLauncher.restart().finally(() => { this.localAppServerRestart = undefined; });
				},
			},
			{
				channel: LOCAL_APP_SERVER_DIAGNOSTICS_CHANNEL,
				validate: value => {
					if (value !== 'debug' && value !== 'startProfile' && value !== 'stopProfile') {
						throw new TypeError('Invalid App Server process diagnostic operation');
					}
					return value;
				},
				invoke: value => {
					const options = localAppServer()?.options;
					if (!options?.enabled || !(options.processLauncher instanceof AppServerDaemonLauncher)) {
						throw new Error('No local App Server lifecycle is available for this window');
					}
					return this.appServerProcessDiagnostics.run(value as LocalAppServerDiagnosticOperation, options.processLauncher,
						this.dialogs.showSaveDialog.bind(this.dialogs), window);
				},
			},
			{
				channel: 'ash:ipc:window-id',
				validate: value => { if (value !== undefined) { throw new TypeError('Window ID read takes no arguments'); } return undefined; },
				invoke: () => window.id,
			},
			{
				channel: WINDOW_TERMINAL_TRANSFER_STARTUP_CHANNEL,
				validate: value => { if (value !== undefined) throw new TypeError('Terminal startup intent takes no arguments'); return undefined; },
				invoke: () => {
					const record = this.workbenchWindowData.get(window.id);
					const expected = record?.terminalTransferStartup ?? false;
					if (record) record.terminalTransferStartup = false;
					return expected;
				},
			},
		];
	}

	private terminalLifetimeRoutes(resources: DisposableStore): IpcRoute<unknown, string>[] {
		if (this.appServerStartupMode === 'disabled') return [];
		const connection = createAppServerDaemonLauncher({
			packageLocation: { appPath: app.getAppPath(), expectedVersion: app.getVersion(), isPackaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath },
			sourceEnvironment: process.env, profileRoot: this.profileRoot, electronExecutable: process.execPath, role: 'agents',
		});
		resources.add(connection.launcher);
		return resources.add(new TerminalWindowLifetimeHost(async () => {
			await connection.launcher.validate();
			return { executable: connection.launcher.environment.ASH_APP_SERVER_PATH!, profile: this.profileRoot, environment: connection.launcher.environment };
		})).routes();
	}

	private remoteAgentHostRoutes(window: BrowserWindow, entryUrl: string, windowDisposables: DisposableStore): IpcRoute<unknown, unknown>[] {
		const target = { webContents: window.webContents, allowedEntryUrls: new Set([normalizeEntryUrl(entryUrl)]) };
		const wslHosts = this.wslHosts;
		const agentHosts = windowDisposables.add(new RemoteAgentHostConnectionPool({
			list: () => this.remoteConnections?.listCurrent() ?? UnavailableRemoteConnectionApi.list(),
		}, async (connection, id, signal, ticket) => {
			const resources = new DisposableStore();
			try {
				let tunnel: TunnelAgentHostService | undefined;
				if (!isSSHAgentHost(connection) && connection.type === 'tunnel') {
					// Only a tunnel needs the WebSocket client and Web session decoder.
					const { TunnelAgentHostService } = await import('../../platform/agentHost/node/tunnelAgentHostService.js');
					tunnel = resources.add(new TunnelAgentHostService(connection.endpoint, ticket));
					connection = canonicalAgentHostConnection({ ...connection, workspace: await tunnel.acquire(signal) });
				}
				const workspace = { id: `agent-host:${id}`, uri: remoteAgentHostRoot(connection, id) };
				// SSH owns a remote Workbench connection; its directory is granted on that connection.
				const relay = resources.add(isSSHAgentHost(connection)
					? this.createAppServerConnectionRelay(workspace, resources, undefined, 'workbench', { id })
					: new AppServerConnectionRelay({ enabled: true, processLauncher: connection.type === 'wsl' ? wslHosts.createProcessLauncher(connection) : tunnel! }, { id }));
				resources.add(this.trustedIpcRouter.register(target, relay.routes(window.webContents, () => ({ workspaceId: workspace.id, workspaceRoot: connection.workspace }))));
				return Object.assign(resources, { connection });
			} catch (error) {
				resources.dispose();
				throw error;
			}
		}));
		const retireAgentHosts = (): void => agentHosts.reset();
		const contents = window.webContents;
		contents.on('did-navigate', retireAgentHosts);
		contents.on('render-process-gone', retireAgentHosts);
		windowDisposables.add(toDisposable(() => {
			if (contents.isDestroyed()) return;
			contents.removeListener('did-navigate', retireAgentHosts);
			contents.removeListener('render-process-gone', retireAgentHosts);
		}));
		return [
			...agentHosts.routes(),
			{
				channel: REMOTE_AGENT_HOST_WSL_DISTROS_CHANNEL,
				validate: (value: unknown) => {
					if (value !== undefined) throw new TypeError('Unexpected WSL discovery parameters');
					return undefined;
				},
				invoke: () => wslHosts.listDistros(),
			},
		];
	}

	private createAppServerConnectionRelay(
		workspace: IAnyWorkspaceIdentifier,
		resources: DisposableStore,
		existing?: AppServerConnectionRelay,
		role: 'workbench' | 'agents' = 'workbench',
		connectionKind: AppServerConnectionTarget = 'workspace',
	): AppServerConnectionRelay {
		if (this.appServerStartupMode === 'disabled') {
			return existing ?? new AppServerConnectionRelay({ enabled: false }, connectionKind);
		}
		// Both IDE and Agents inherit the workspace host. Only the separately named
		// local connection stays on this computer for profile-owned capabilities.
		const sessionWorkspace = isSingleFolderWorkspaceIdentifier(workspace) && !!workspace.sessionId;
		const remote = connectionKind !== 'local' && getWorkspaceRemoteAuthority(workspace)?.startsWith('ssh+') === true;
		const connection = createAppServerDaemonLauncher({
			packageLocation: { appPath: app.getAppPath(), expectedVersion: app.getVersion(), isPackaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath },
			sourceEnvironment: process.env,
			profileRoot: this.profileRoot,
			electronExecutable: process.execPath,
			workspaceRoot: !remote && !sessionWorkspace && role === 'workbench' && isSingleFolderWorkspaceIdentifier(workspace) ? workspace.uri.fsPath : undefined,
			// SSH carriers require Workbench scope; the remote runtime supplies the
			// execution host while the local Agents lease retains profile capabilities.
			role: remote ? 'workbench' : sessionWorkspace ? 'agents' : role,
		});
		resources.add(connection.launcher);
		const processLauncher = remote ? this.createRemoteAppServerProcessLauncher(workspace, resources, connection.launcher) : connection.launcher;
		const generationFile = connection.generationFile;
		const supervisor = existing ?? new AppServerConnectionRelay({
			enabled: true,
			processLauncher,
		}, connectionKind);
		if (existing) existing.replaceProcessLauncher(processLauncher);
		if (generationFile) {
			resources.add(this.registerDevelopmentAppServerConnection(generationFile, connection.launcher, supervisor));
		}
		return supervisor;
	}

	private registerDevelopmentAppServerConnection(generationFile: string, ...connection: Parameters<DevelopmentAppServerReloader['registerConnection']>): IDisposable {
		this.developmentAppServerReloader.value ??= this.windowServices.createInstance(DevelopmentAppServerReloader, { generationFile });
		return this.developmentAppServerReloader.value.registerConnection(...connection);
	}

	private async accessRemoteWorkspaceFile(resource: URI, operation: object, signal?: AbortSignal): Promise<unknown> {
		const authority = getRemoteAuthority(resource);
		if (!authority || !hasWorkspaceFileExtension(resource)) throw new TypeError('Invalid SSH workspace file');
		const deadline = AbortSignal.timeout(60_000);
		const cancellation = signal ? AbortSignal.any([signal, deadline]) : deadline;
		const existing = [...this.workbenchWindowData.values()].find(record => getWorkspaceRemoteAuthority(record.workspaceContext.getWorkspace()) === authority.authority);
		const options = existing?.supervisor.options;
		if (options?.enabled && options.processLauncher instanceof RemoteAppServerProcessLauncher) {
			return options.processLauncher.workspaceFile(resource, operation, cancellation);
		}
		// A restored or explicitly launched workspace needs its manifest before
		// any renderer starts. Use the same runtime selection and SSH settings.
		using resources = new DisposableStore();
		const workspace = getWorkspaceIdentifier(resource, authority.authority);
		const relay = resources.add(this.createAppServerConnectionRelay(workspace, resources));
		if (!relay.options.enabled || !(relay.options.processLauncher instanceof RemoteAppServerProcessLauncher)) {
			throw new Error(localize('workspace.remoteFileUnavailable', 'Remote workspace file access is unavailable.'));
		}
		const launcher = relay.options.processLauncher;
		await launcher.validate();
		return launcher.workspaceFile(resource, operation, cancellation);
	}

	private createRemoteAppServerProcessLauncher(workspace: IAnyWorkspaceIdentifier, resources: DisposableStore, carrier: AppServerDaemonLauncher): RemoteAppServerProcessLauncher {
		const remoteAuthority = getWorkspaceRemoteAuthority(workspace);
		if (!remoteAuthority) throw new Error('SSH App Server launcher requires a Remote window');
		const remoteWorkspace = isSingleFolderWorkspaceIdentifier(workspace) ? workspace.uri : createSshRemoteAuthority(remoteAuthority.slice(4));
		const sshExecutable = process.env.ASH_SSH_PATH ?? 'ssh';
		const remoteExecutable = remoteExecutablePath({
			appPath: app.getAppPath(),
			isPackaged: app.isPackaged,
			platform: process.platform,
			resourcesPath: process.resourcesPath,
		});
		const configuredRuntime = process.env.ASH_REMOTE_ASH_PATH;
		const connectionProfiles = configuredRuntime === undefined ? new RemoteConnectionProfiles({
			remoteExecutable,
			environment: { ...process.env, ASH_HOME: this.profileRoot },
		}) : undefined;
		const bootstrap = resources.add(new RemoteRuntimeBootstrapMainService({
			workspace: remoteWorkspace,
			configurationPath: isWorkspaceIdentifier(workspace) && isRemoteResource(workspace.configPath) ? getRemoteWorkspacePath(workspace.configPath) : undefined,
			sshExecutable,
			remoteExecutable: configuredRuntime ?? 'ash-remote-server',
			localEnvironment: process.env,
			carrier,
			runtimeInstaller: {
				install: (host, options) => {
					// A compatible installed runtime does not need a release catalog. Resolve
					// its trust binding only when bootstrap actually requests installation.
					const artifact = remoteRuntimeArtifactFromEnvironment(process.env);
					const installer = artifact === undefined
						? new RemoteRuntimeProvisioner({
							source: packagedRemoteRuntimeCatalogSource(
								{ appPath: app.getAppPath(), isPackaged: app.isPackaged, resourcesPath: process.resourcesPath },
								join(app.getPath('userData'), 'remote-runtime-downloads'),
							),
							remoteExecutable,
							sshExecutable,
							environment: process.env,
							installRoot: process.env.ASH_REMOTE_RUNTIME_INSTALL_ROOT,
						})
						: new RemoteRuntimeInstaller({
							remoteExecutable,
							sshExecutable,
							environment: process.env,
							artifact,
							installRoot: process.env.ASH_REMOTE_RUNTIME_INSTALL_ROOT,
						});
					return installer.install(host, options);
				},
			},
			connectionProfiles,
			logProgress: createRemoteRuntimeInstallProgressLogger(),
		}));
		resources.add(new ElectronRemoteRuntimeInstallWindow({
			productName: AshWorkbenchName,
			icon: this.windowIconPath,
			rendererEntry: this.resolveRendererEntry('remoteRuntimeInstall'),
			webPreferences: this.createSandboxWebPreferences(),
			trustedIpcRouter: this.trustedIpcRouter,
			progress: bootstrap.installProgress,
		}));
		return bootstrap.processLauncher;
	}

	private createSshPortForwardingService(getWorkspace: () => IAnyWorkspaceIdentifier): SshPortForwardingService {
		return new SshPortForwardingService({
			getWorkspace,
			forwardExecutable: () => remoteHostExecutablePath({
				appPath: app.getAppPath(),
				isPackaged: app.isPackaged,
				platform: process.platform,
				resourcesPath: process.resourcesPath,
			}),
			sshExecutable: process.env.ASH_SSH_PATH ?? 'ssh',
			localEnvironment: process.env,
		});
	}

	private async startAppServerWithRecovery(
		supervisor: AppServerConnectionRelay,
	): Promise<boolean> {
		while (!this.quitRequested) {
			try {
				await supervisor.start();
				return true;
			} catch (error) {
				console.error('App Server failed the startup gate', error);
				if (this.quitRequested) {
					return false;
				}
				if (isCancellationError(error)) {
					return false;
				}

				const message = error instanceof Error
					? error.message
					: 'The App Server failed to start';
				const diagnostics = supervisor.diagnostics().trim();
				const detail = diagnostics
					? `${message}\n\nDiagnostics:\n${diagnostics}`.slice(0, 8_000)
					: message;
				const result = await this.dialogs.showMessageBox({
					type: 'error',
					title: `${AshWorkbenchName} startup failed`,
					message: 'The App Server could not be validated.',
					detail,
					buttons: ['Retry', this.windowsMainService.getWindowCount() === 0 ? 'Quit' : 'Cancel'],
					defaultId: 0,
					cancelId: 1,
					noLink: true,
				});
				if (this.quitRequested || result.response !== 0) {
					return false;
				}
				await supervisor.stop();
			}
		}
		return false;
	}

	private async openWorkbenchWindow(
		workspaceContext: WorkspaceContextMainService,
		workspaces: WorkspacesManagementMainService,
		supervisor: AppServerConnectionRelay,
		resources: DisposableStore,
		windowSessionId: string,
		terminalTransferStartup = false,
		terminalRecovery = new TerminalWindowRecovery(resources => this.terminalLifetimeRoutes(resources)),
	): Promise<WorkbenchWindowRecord> {
		resources.add(terminalRecovery);
		const windowsStateHandler = this.createWindowsStateHandler(workspaceContext.getWorkspace());
		const windowState = this.windowsMainService.getNewWindowState(windowsStateHandler, this.windowConfigurationValues(), this.lifecycleMainService.wasRestarted);
		const titleBarStyle = this.titleBarStyle;
		// Offscreen rendering is fixed at window creation. Limit this mode to a
		// dedicated development workbench so a visible window is never replaced.
		const textureSource = !app.isPackaged && process.argv.includes('--ash-offscreen-workbench');
		// Only workbench pages need HTML-in-Canvas. The renderer also checks
		// for the experimental API before offering the interactive source.
		const capturePreferences: Electron.WebPreferences = textureSource ? {
			offscreen: { useSharedTexture: true, sharedTexturePixelFormat: 'argb' },
			backgroundThrottling: false,
			additionalArguments: ['--ash-offscreen-workbench'],
		} : process.platform === 'darwin' || process.platform === 'win32' ? { enableBlinkFeatures: 'CanvasDrawElement' } : {};
		const windowHost = this.windowsMainService.createWindow(options => new BrowserWindow({
			...options,
			webPreferences: { ...options.webPreferences, ...capturePreferences },
		}), {
			onWillReopen: () => this.cancelQuit(),
			reopen: () => terminalRecovery.reopen(async recovery => {
				const replacement = await this.performOpenWorkspace(workspaceContext.getWorkspace(), workspaces, true, { terminalRecovery: recovery });
				if (!replacement) throw new Error('Window recovery did not open a replacement');
				if (windowHost.win.isDestroyed()) {
					replacement.window.destroy();
					throw new Error('Source window closed during recovery');
				}
				replacement.window.setBounds(windowHost.getBounds());
				replacement.window.focus();
			}),
			workspace: workspaceContext.getWorkspace(),
			state: windowState,
			titleBarStyle,
			webPreferences: this.createSandboxWebPreferences(),
			title: AshWorkbenchName,
			tabbingIdentifier: process.platform === 'darwin' ? 'ash-workbench' : undefined,
			icon: this.windowIconPath,
		}, resources);
		const window = windowHost.win;
		this.trackAppServerConnection(window, supervisor, resources);
		// SSH keeps its existing workspace carrier. Devices use a separate connection to
		// the same local profile daemon already used by local and Agents windows.
		const localSupervisor = getWorkspaceRemoteAuthority(workspaceContext.getWorkspace())?.startsWith('ssh+')
			? resources.add(this.createAppServerConnectionRelay(workspaceContext.getWorkspace(), resources, undefined, 'agents', 'local'))
			: undefined;
		if (localSupervisor) this.trackAppServerConnection(window, localSupervisor, resources);

		const remoteConnections = this.remoteConnections ?? UnavailableRemoteConnectionApi;
		const windowStateTracking = windowsStateHandler.trackWindow(window);
		const record: WorkbenchWindowRecord = {
			id: window.id,
			windowSessionId,
			terminalRecovery,
			terminalTransferStartup,
			window,
			workspaceContext,
			supervisor,
			resources,
			remoteConnections,
			windowsStateHandler,
			windowStateTracking,
		};
		this.workbenchWindowData.set(record.id, record);
		this.recordRecentWorkspace(workspaceContext.getResolvedWorkspace());
		resources.add(toDisposable(() => this.globalKeybindings.removeWindow(record.id)));
		const onFocus = (): void => {
			if (!window.isDestroyed()) {
				this.windowSessionStateHandler.windowFocused(record.id);
			}
		};
		window.on('focus', onFocus);
		resources.add(toDisposable(() => window.removeListener('focus', onFocus)));
		window.once('closed', () => {
			this.workbenchWindowData.delete(record.id);
			this.windowSessionStateHandler.windowClosed({ kind: 'workbench', workspace: record.workspaceContext.getWorkspace(), windowSessionId: record.windowSessionId });
		});
		this.windowSessionStateHandler.windowOpened();

		const rendererEntry = this.resolveRendererEntry('workbench');

		const windowDisposables = resources;
		const menuWindows = this.configureWindowNavigation(window, windowDisposables, titleBarStyle);
		const workspaceHost = windowDisposables.add(new RendererWorkspaceHost(window.webContents));
		windowDisposables.add(record.windowStateTracking);
		const remotePortForwardingService = this.createSshPortForwardingService(() => workspaceContext.getWorkspace());
		const systemContextMenu = windowDisposables.add(new ElectronContextMenu(window));
		const browserServices = this.createBrowserServices(window, workspaceContext, remotePortForwardingService, windowDisposables, supervisor, systemContextMenu);
		windowDisposables.add(workspaceContext.onDidChangeWorkspace(({ previous, workspace: nextWorkspace, resolvedWorkspace }) => {
			if (window.isDestroyed() || previous === nextWorkspace) return;
			record.windowStateTracking.dispose();
			const nextWindowsStateHandler = this.createWindowsStateHandler(nextWorkspace);
			record.windowsStateHandler = nextWindowsStateHandler;
			record.windowStateTracking = windowDisposables.add(nextWindowsStateHandler.trackWindow(window));
			this.windowsMainService.updateWorkspace(record.id, nextWorkspace);
			this.recordRecentWorkspace(resolvedWorkspace);
			this.windowSessionStateHandler.windowChanged();
		}));
		let loadingWorkspace = false;
		windowDisposables.add(workspaceContext.onDidChangeWorkspace(({ resolvedWorkspace }) => {
			if (!loadingWorkspace && !window.isDestroyed()) {
				windowHost.send(WORKSPACE_CONTEXT_CHANGED_CHANNEL, serializeWorkspace(resolvedWorkspace));
			}
		}));
		const workspaceTransitions = windowDisposables.add(new WorkspaceTransitionMainService({
			workspaces,
			context: workspaceContext,
			...this.createWorkspaceTransitionRuntime(supervisor, workspaceHost),
		}));
		const remoteWindowContext = windowDisposables.add(new RemoteWindowMainContext({
			supervisor,
			workspaceContext,
			connections: record.remoteConnections,
			tunnels: remotePortForwardingService,
			host: electronRemoteWindowMainHost(window, this.dialogs),
			prepareForRuntimeReplacement: () => windowHost.send('ash:terminal:prepareReplacement'),
		}));
		const performTransitionToFolder = async (folderPath: string, selectionRequired: boolean): Promise<void> => {
			const currentWorkspace = workspaceContext.getWorkspace();
			const nextWorkspace = getWorkspaceRemoteAuthority(currentWorkspace) !== undefined
				? await this.resolveRemoteFolderWorkspace(currentWorkspace, folderPath)
				: await workspaces.resolveFolder(folderPath);
			if (nextWorkspace.id === currentWorkspace.id) return;
			const grant = await this.resolveDirGrant(workspaceHost, folderPath);
			if (grant === undefined) {
				if (selectionRequired) throw new Error(`Directory permissions were not selected for '${folderPath}'`);
				return;
			}
			await record.windowsStateHandler.saveWindowState(window);
			windowHost.send('ash:terminal:prepareReplacement');
			const transition = isRemoteWorkspaceIdentifier(nextWorkspace)
				? await workspaceTransitions.transitionToWorkspace({ workspace: nextWorkspace, root: folderPath }, grant)
				: await workspaceTransitions.transitionToFolder(folderPath, grant);
			if (transition.status === WorkspaceTransitionStatus.Blocked) {
				throw new Error('Finish the active request before opening another Workspace');
			}
			if (transition.status === WorkspaceTransitionStatus.Failed) {
				throw workspaceTransitionError(transition.failure);
			}
		};
		let workspaceOpenQueue: Promise<void> = Promise.resolve();
		const runWorkspaceOperation = <T>(operation: () => Promise<T>): Promise<T> => {
			const result = workspaceOpenQueue.then(operation);
			workspaceOpenQueue = result.then(() => undefined, () => undefined);
			return result;
		};
		const transitionToFolder = (folderPath: string, selectionRequired: boolean): Promise<void> =>
			runWorkspaceOperation(() => performTransitionToFolder(folderPath, selectionRequired));
		record.openWorkspace = (root) => transitionToFolder(root, true);
		const replaceWorkspace = (workspace: IAnyWorkspaceIdentifier, replyBeforeLoad: boolean): Promise<boolean> => {
			let accepted = false;
			let rendererLoad: Promise<void> | undefined;
			const operation = workspaceOpenQueue.then(async () => {
				const current = workspaceContext.getWorkspace();
				if (workspace.id === current.id) {
					accepted = true;
					return;
				}
				const resolvedWorkspace = await workspaces.resolveWorkspace(workspace);
				const remoteAuthority = getWorkspaceRemoteAuthority(resolvedWorkspace);
				if (remoteAuthority !== getWorkspaceRemoteAuthority(current)) {
					throw new Error('Reusing a window must preserve its Remote authority');
				}
				if (isWorkspaceIdentifier(workspace) && remoteAuthority && workspace.remoteAuthority === undefined) {
					workspace = { ...workspace, remoteAuthority };
				}
				const root = isSingleFolderWorkspaceIdentifier(workspace) && workspace.uri.scheme === 'file' ? workspace.uri.fsPath : undefined;
				const grant = root ? await this.resolveDirGrant(workspaceHost, root) : { type: 'config' as const };
				if (!grant || !await this.lifecycleMainService.unload(window)) {
					return;
				}
				const load = async (): Promise<void> => {
					try {
						await windowHost.load(this.resolveRendererEntry('workbench'));
						await windowHost.ready();
					} finally {
						loadingWorkspace = false;
					}
				};
				try {
					await record.windowsStateHandler.saveWindowState(window);
					windowHost.send('ash:terminal:prepareReplacement');
					if (this.appServerStartupMode !== 'disabled') {
						await reconnectAppServerWorkspace(supervisor, workspaceHost, root, grant, workspace.id, workspaceContext.getWorkspace().id);
					}
					loadingWorkspace = true;
					workspaceContext.updateWorkspace(workspace, resolvedWorkspace);
					accepted = true;
				} finally {
					// Unload shuts down renderer services even if changing the backend fails; a load completes that lifecycle.
					// An IPC caller must receive its reply before its renderer is replaced.
					if (replyBeforeLoad) {
						rendererLoad = new Promise<void>((resolve, reject) => setImmediate(() => { void load().then(resolve, reject); }));
					} else {
						await load();
					}
				}
			});
			workspaceOpenQueue = operation.then(async () => { await rendererLoad; }, async () => { await rendererLoad; });
			void workspaceOpenQueue.catch(error => this.reportWindowOpenFailure(error));
			return operation.then(() => accepted);
		};
		record.replaceWorkspace = workspace => replaceWorkspace(workspace, false);
		const workspaceEditing = windowDisposables.add(new WorkspaceEditingMainService(
			workspaceContext, workspaces, join(this.profileRoot, 'workspaces'), {
			resolveGrant: path => this.resolveDirGrant(workspaceHost, path),
			persistDirectoryGrant: (path, grant) => workspaceHost.persistDirectoryGrant(path, grant),
			setFolders: folders => workspaceHost.setFolders(folders),
			validateFolders: folders => workspaceHost.validateFolders(folders),
			confirmRemoteOverwrite: async resource => {
				const { response } = await this.dialogs.showMessageBox({
					type: 'warning',
					message: localize('workspace.remoteOverwrite', 'Replace the workspace file at {0} on {1}?', getRemoteWorkspacePath(resource), getRemoteAuthority(resource)!.host),
					buttons: [localize('dialog.cancel', 'Cancel'), localize('workspace.remoteReplace', 'Replace')],
					defaultId: 0, cancelId: 0, noLink: true,
				}, window);
				return response === 1;
			},
		}, error => {
			this.logService.error('workspaces', String(error));
			if (!window.isDestroyed()) windowHost.send(WORKSPACE_EDIT_ERROR_CHANNEL, error instanceof Error ? error.message : String(error));
		}, runWorkspaceOperation,
			() => { if (!window.isDestroyed()) windowHost.send(WORKSPACE_CONFIGURATION_CHANGED_CHANNEL); },
		));

		windowDisposables.add(toDisposable(() => this.dialogs.cancelWindow(window)));
		const ipcRoutes = [
			...this.mainProcessIpcRoutes(window, () => getWorkspaceRemoteAuthority(workspaceContext.getWorkspace()) ? undefined : supervisor),
			...this.extensionHostDebug.routes(window, windowDisposables, () => workspaceContext.getResolvedWorkspace().folders.map(folder => folder.uri)),
			...terminalRecovery.routes,
			...this.remoteAgentHostRoutes(window, rendererEntry.url, windowDisposables),
			...workspaceHost.routes(),
			...supervisor.routes(window.webContents, () => {
				const folder = workspaceContext.getResolvedWorkspace().folders[0]?.uri;
				return { workspaceId: workspaceContext.getWorkspace().id, workspaceRoot: folder ? folder.scheme === 'file' ? folder.fsPath : folder.path : this.profileRoot };
			}),
			...(localSupervisor?.routes(window.webContents, () => ({ workspaceId: 'local-profile', workspaceRoot: this.profileRoot })) ?? []),
			...windowDisposables.add(new OAuthCallbackHost()).routes(),
			...rendererSystemHostRoutes(window, this.auxiliaryWindowsMainService, this.opener, request => this.directoryPermissionPrompt(request)),
			...this.windowScreenshotRoutes(window, windowDisposables),
			...remoteWindowContext.ipcRoutes,
			windowOperationIpcRoute(this.windowsMainService, window),
			windowCloseResponseIpcRoute(this.lifecycleMainService, window),
			this.windowsMainService.fileOpenResponseIpcRoute(window),
			...windowSplashIpcRoutes(this.themeMainService, () => `workbench:${workspaceContext.getWorkspace().id}`, color => windowHost.setBackgroundColor(color)),
			...nativeHostIpcRoutes({
				getTitleBarStyle: () => titleBarStyle,
				...this.windowHostOperations(window, windowDisposables),
				openWindow: async options => {
					const workspace = { ...createEmptyWorkspaceIdentifier(), ...(options.remoteAuthority ? { remoteAuthority: options.remoteAuthority } : {}) };
					if (!options.forceReuseWindow) {
						await this.openWorkspace(workspace, workspaces);
						return;
					}
					if (options.remoteAuthority !== getWorkspaceRemoteAuthority(workspaceContext.getWorkspace())) throw new Error('Reusing a window must preserve its Remote authority');
					await replaceWorkspace(workspace, true);
				},
				openWorkspace: async (root, forceNewWindow) => {
					if (root.startsWith('ash-remote:')) {
						const resource = URI.parse(root, true);
						const authority = getRemoteAuthority(resource);
						if (!authority || authority.authority !== getWorkspaceRemoteAuthority(workspaceContext.getWorkspace()) || !hasWorkspaceFileExtension(resource)) {
							throw new TypeError('Workspace file must belong to the current SSH host');
						}
						getRemoteWorkspacePath(resource);
						const workspace = getWorkspaceIdentifier(resource, authority.authority);
						if (forceNewWindow) await this.openWorkspace(workspace, workspaces, true);
						else await replaceWorkspace(workspace, true);
					} else if (hasWorkspaceFileExtension(root)) {
						const workspace = await this.windowsMainService.resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.Workspace, path: root }, process.cwd());
						if (forceNewWindow) await this.openWorkspace(workspace, workspaces, true);
						else await replaceWorkspace(workspace, true);
					} else if (forceNewWindow) await this.openWorkspace(await workspaces.resolveFolder(root), workspaces, true);
					else await transitionToFolder(root, true);
				},
				openAgentsWindow: options => this.openSessionsWindow(record.workspaceContext.getWorkspace(), record.workspaceContext.getResolvedWorkspace(), options),
				syncSystemWideKeybindings: bindings => this.globalKeybindings.updateKeybindings(
					record.id,
					bindings.filter(binding => binding.commandId === OPEN_AGENTS_WINDOW_COMMAND_ID),
				),
			}),
			...workspaceContextIpcRoutes(workspaceContext),
			{
				channel: WORKSPACE_EDIT_CHANNEL, validate: validateWorkspaceEdit, invoke: (value: unknown) => {
					const request = value as ReturnType<typeof validateWorkspaceEdit>;
					if (request.operation !== 'folderLocation') return workspaceEditing.edit(request);
					return runWorkspaceOperation(async () => {
						const result = await workspaceTransitions.transitionToFolderLocation(request, async target => {
							const path = target.uri.fsPath;
							const grant = await this.resolveDirGrant(workspaceHost, path);
							if (!grant) return undefined;
							await workspaceHost.validateFolders([{ id: request.workspaceId, path, grant }]);
							windowHost.send('ash:terminal:prepareReplacement');
							return grant;
						});
						if (result.failure) throw workspaceTransitionError(result.failure);
					});
				},
			},
			{ channel: WORKSPACE_CONFIGURATION_CHANNEL, validate: validateWorkspaceConfigurationRequest, invoke: (request: unknown) => workspaceEditing.configuration(request as ReturnType<typeof validateWorkspaceConfigurationRequest>) },
			workspaceRecoveryIpcRoute(identifiers => this.windowsMainService.restoreWorkspaces(identifiers, async identifier => (await this.openWorkspace(identifier, workspaces))?.window)),
		];
		ipcRoutes.push(...this.contextMenuIpcRoutes(systemContextMenu, menuWindows));
		if (this.nativeMenubar) {
			windowDisposables.add(this.nativeMenubar.registerWindow(window));
			ipcRoutes.push(...nativeMenubarIpcRoutes(this.nativeMenubar, window));
		}
		windowDisposables.add(this.trustedIpcRouter.register(
			{
				webContents: window.webContents,
				allowedEntryUrls: new Set([normalizeEntryUrl(this.resolveRendererEntry('workbench').url)]),
			},
			ipcRoutes,
		));
		windowDisposables.add(this.mainProcessIpcServer.registerClient(window.webContents, `window:${window.id}`, new Set([normalizeEntryUrl(this.resolveRendererEntry('workbench').url)])));
		windowDisposables.add(this.lifecycleMainService.registerWindow(window));
		try {
			await windowHost.load(rendererEntry);
			return record;
		} catch (error) {
			windowHost.dispose();
			throw error;
		}
	}

	private createRemoteConnections(workspaces: WorkspacesManagementMainService): RemoteConnections | undefined {
		return this.appServerStartupMode === 'disabled'
			? undefined
			: new RemoteConnections({
				remoteExecutable: remoteExecutablePath({
					appPath: app.getAppPath(),
					isPackaged: app.isPackaged,
					platform: process.platform,
					resourcesPath: process.resourcesPath
				}),
				environment: { ...process.env, ASH_HOME: this.profileRoot },
				scheduleConnect: connection => this.openRemoteConnection(connection, workspaces),
			});
	}

	private windowScreenshotRoutes(window: BrowserWindow, lifetime: DisposableStore, agentThemeScope?: () => string): readonly IpcRoute<unknown, unknown>[] {
		let screenshotWindow: Promise<ScreenshotMainService | undefined> | undefined;
		const loadScreenshotWindow = () => {
			if (screenshotWindow) return screenshotWindow;
			const contents = window.webContents;
			// Cover navigation during the import, before the service can own cancellation.
			const invalidate = () => { screenshotWindow = undefined; };
			const navigating = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
				if (mainFrame && !inPlace) invalidate();
			};
			contents.on('did-start-navigation', navigating);
			contents.on('render-process-gone', invalidate);
			const loading = import('../../platform/screenshot/electron-main/screenshotMainService.js').then(({ ScreenshotMainService }) => {
				if (screenshotWindow !== loading || lifetime.isDisposed || window.isDestroyed() || contents.isDestroyed()) return undefined;
				// Transfer interruption ownership before the service installs its persistent listener.
				contents.off('did-start-navigation', navigating);
				contents.off('render-process-gone', invalidate);
				return lifetime.add(new ScreenshotMainService(window, {
					agentWindow: agentThemeScope !== undefined,
					entry: this.resolveRendererEntry('screenshot'), webPreferences: this.createSandboxWebPreferences(),
					router: this.trustedIpcRouter, localization: () => this.activeLanguagePack,
				}));
			}).catch(error => {
				if (screenshotWindow === loading) screenshotWindow = undefined;
				throw error;
			}).finally(() => {
				contents.off('did-start-navigation', navigating);
				contents.off('render-process-gone', invalidate);
			});
			return screenshotWindow = loading;
		};
		return [
			{
				channel: SCREENSHOT_PIN_CHANNEL,
				validate: validateScreenshotPinRequest,
				invoke: async value => {
					const request = value as ScreenshotPinRequest;
					await (await loadScreenshotWindow())?.pin(request.image, request.input);
				},
			},
			{
				channel: SCREENSHOT_OPEN_CHANNEL,
				validate: validateScreenshotRequest,
				invoke: async value => (await loadScreenshotWindow())?.show(value as ScreenshotWindowRequest),
			},
			{
				channel: SCREENSHOT_CANCEL_CHANNEL,
				validate: validateScreenshotId,
				invoke: async value => (await screenshotWindow)?.cancel(value as string),
			},
			...this.globalKeybindings.createWindowRoutes(window, lifetime, (id, commandId) => {
				if (id !== ScreenshotShortcutId || commandId !== ScreenshotCommandId) return false;
				if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') return false;
				const colorScheme = agentThemeScope
					? this.themeMainService.getWindowSplash(agentThemeScope()).baseTheme
					: nativeTheme.shouldUseHighContrastColors
						? (nativeTheme.shouldUseDarkColors ? 'hcDark' : 'hcLight') : (nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
				const hints = this.persistentServices?.configuration.getValue<boolean>('accessibility.verbosity.chatScreenshot') !== false;
				const canAttach = () => this.persistentServices?.configuration.getValue<boolean>(ChatAIDisabledSettingId) !== true;
				void loadScreenshotWindow().then(service => service?.captureDesktop(colorScheme, hints, canAttach())).then(image => {
					if (!image || !canAttach() || window.isDestroyed() || window.webContents.isDestroyed()) return;
					// Only the explicit attachment action returns the user to the owning window.
					if (window.isMinimized()) window.restore();
					window.show();
					window.webContents.send(SCREENSHOT_ATTACH_CHANNEL, image);
				}).catch(error => {
					if (String(error).includes(SCREEN_CAPTURE_PERMISSION_REQUIRED) && !window.isDestroyed() && !window.webContents.isDestroyed()) {
						window.webContents.send(GLOBAL_KEYBINDING_TRIGGER_CHANNEL, { id: ScreenshotShortcutId });
					} else this.logService.error('screenshot', 'Could not capture the desktop', error);
				});
				return true;
			}),
		];
	}

	private windowHostOperations(window: BrowserWindow, windowDisposables: DisposableStore): Omit<INativeHostMainService, 'getTitleBarStyle' | 'openWorkspace' | 'openWindow' | 'openAgentsWindow' | 'syncSystemWideKeybindings'> {
		const invitationContents = window.webContents;
		const resetRendererState = (): void => {
			this.agentsWindowInvitations.resetWindow(window.id);
			this.terminalWindowTransfers.resetWindow(window.id);
		};
		windowDisposables.add(this.windowsMainService.getWindowById(window.id)!.onWillLoad(resetRendererState));
		invitationContents.on('render-process-gone', resetRendererState);
		windowDisposables.add(this.agentsWindowInvitations.onDidChange(state => {
			this.windowsMainService.getWindowById(window.id)?.send(AGENT_HOST_EDITOR_STATE_CHANGED_CHANNEL, state);
		}));
		windowDisposables.add(toDisposable(() => {
			invitationContents.off('render-process-gone', resetRendererState);
			resetRendererState();
		}));
		return {
			moveTerminalToWindow: (transfer, targetWindowId) => this.terminalWindowTransfers.move(window.id, transfer, targetWindowId),
			takeTerminalTransfer: () => this.terminalWindowTransfers.take(window.id),
			completeTerminalTransfer: result => this.terminalWindowTransfers.complete(window.id, result),
			getAgentHostEditorState: () => this.agentsWindowInvitations.getState(),
			updateAgentHostEditorState: async update => {
				// The router binds this closure to the sender; renderer payloads never choose a window ID.
				if (this.workbenchWindowData.has(window.id)) this.agentsWindowInvitations.update(window.id, update);
				else if (update.kind === 'request') this.agentsWindowInvitations.update(undefined, update);
				await this.invitationPersistence;
			},
			claimAgentsWindowInvitation: resource => !window.isDestroyed() && window.isFocused() && this.workbenchWindowData.has(window.id) ? this.agentsWindowInvitations.claim(window.id, resource) : undefined,
			markAgentsWindowInvitationShown: async id => {
				if (!window.isDestroyed() && window.isFocused()) this.agentsWindowInvitations.markShown(window.id, id);
				await this.invitationPersistence;
			},
			releaseAgentsWindowInvitation: id => this.agentsWindowInvitations.release(window.id, id),
			isAdmin,
			...this.shellCommands,
			performDialogOperation: operation => this.dialogs.perform(window, operation),
			pickFolder: async () => {
				const result = await this.dialogs.showOpenDialog({ title: 'Add Directory', properties: ['openDirectory'] }, window);
				return result.canceled ? undefined : result.filePaths[0];
			},
			showOpenDialog: options => this.dialogs.showOpenDialog(options, window),
			showSaveDialog: options => this.dialogs.showSaveDialog(options, window),
			previewFile: async path => {
				if (process.platform !== 'darwin' || !isAbsolute(path)) throw new TypeError('Quick Look requires a local macOS file');
				if ((await stat(path)).isFile() && !window.isDestroyed()) window.previewFile(path);
			},
			revealFile: path => {
				if (!isAbsolute(path)) { throw new TypeError('File path to reveal must be absolute'); }
				shell.showItemInFolder(path);
			},
			isAccessibilitySupportEnabled: () => app.isAccessibilitySupportEnabled(),
			setWindowTheme: theme => this.windowsMainService.getWindowById(window.id)!.updateWindowControls({
				backgroundColor: theme.backgroundColor, foregroundColor: theme.symbolColor, backdropColor: theme.backdropColor,
			}),
			setWindowMaterial: options => this.windowsMainService.getWindowById(window.id)!.setWindowMaterial(options),
			setWindowDimmed: dimmed => this.windowsMainService.getWindowById(window.id)!.updateWindowControls({ dimmed }),
			toggleDeveloperTools: () => window.webContents.toggleDevTools(),
		};
	}

	private configureWindowNavigation(window: BrowserWindow, windowDisposables: DisposableStore, titleBarStyle: TitleBarStyleConfiguration, openerWindow: BrowserWindow = window): ContextMenuWindow {
		const auxiliaryWindows = windowDisposables.add(new DisposableMap<number, IDisposable>());
		const menuWindows = windowDisposables.add(new ContextMenuWindow(window, scheduleMacMainWindowRestore, () => BrowserWindow.getFocusedWindow()));
		// Apply restored popup bounds before creation; Chromium ignores its position features here.
		window.webContents.setWindowOpenHandler(details => {
			const menuOptions = menuWindows.getWindowOpenOptions(details);
			if (menuOptions) return { action: 'allow', overrideBrowserWindowOptions: menuOptions };
			if (details.url !== 'about:blank') {
				// The owning workbench selects URL rules; auxiliary windows share that owner.
				try {
					const url = normalizeExternalUrl(details.url);
					const sourceWindowName = window === openerWindow ? undefined : window.webContents.mainFrame.name;
					this.windowsMainService.getWindowById(openerWindow.id)?.send(WINDOW_OPEN_EXTERNAL_URI_CHANNEL, sourceWindowName ? { url, sourceWindowName } : url);
				}
				catch (error) { console.error('Could not request external link opening', error); }
				return { action: 'deny' };
			}
			return {
				action: 'allow',
				overrideBrowserWindowOptions: this.auxiliaryWindowsMainService.createWindow(
					details, titleBarStyle, window.webContents.getZoomLevel(), openerWindow.isAlwaysOnTop(),
				),
			};
		});
		const onDidCreateWindow = (child: BrowserWindow, details: { readonly url: string; readonly frameName: string; readonly options: BrowserWindowConstructorOptions; }): void => {
			if (details.url !== 'about:blank') return;
			if (isContextMenuWindowName(details.frameName)) { menuWindows.registerWindow(child); return; }
			const childResources = new DisposableStore();
			childResources.add(this.auxiliaryWindowsMainService.registerWindow(child.webContents, window.id, details.options));
			const auxiliaryWindow = this.auxiliaryWindowsMainService.getWindowByWebContents(child.webContents);
			assertDefined(auxiliaryWindow, 'Auxiliary window was not registered');
			this.lifecycleMainService.registerAuxWindow(auxiliaryWindow);
			auxiliaryWindows.set(child.id, childResources);
			this.configureWindowNavigation(child, childResources, titleBarStyle, openerWindow);
			child.once('closed', () => auxiliaryWindows.deleteAndDispose(child.id));
		};
		// BrowserWindow releases its webContents getter on close; cleanup owns the original emitter.
		const webContents = window.webContents;
		// Reloads replace the product document; link destinations belong to the Browser views.
		const preventNavigation = (event: ElectronEvent, url: string): void => {
			event.preventDefault();
			if (url === webContents.getURL()) {
				void this.windowsMainService.getWindowById(window.id)?.reload().catch(error => this.logService.error('window', 'Could not prepare window reload', error));
			}
		};
		webContents.on('will-navigate', preventNavigation);
		windowDisposables.add(toDisposable(() => webContents.off('will-navigate', preventNavigation)));
		webContents.on('did-create-window', onDidCreateWindow);
		windowDisposables.add(toDisposable(() => webContents.off('did-create-window', onDidCreateWindow)));
		return menuWindows;
	}

	private mobileHost(context: string): DesktopMobileHost | undefined {
		const agents = this.sessionsByContext.get(context);
		const ide = [...this.workbenchWindowData.values()].find(record => `window:${record.id}` === context);
		const window = agents?.windowState?.window ?? ide?.window;
		const owner = agents ?? ide;
		const relay = owner?.supervisor;
		if (!window || window.isDestroyed() || agents?.retention.value || !owner || relay?.state !== 'ready' || !relay.options.enabled) return undefined;
		const launcher = relay.options.processLauncher;
		const workspace = owner.workspaceContext.getResolvedWorkspace();
		if (!(launcher instanceof AppServerDaemonLauncher) || getWorkspaceRemoteAuthority(owner.workspaceContext.getWorkspace())
			|| workspace.folders.length > 1 || workspace.folders.some(folder => folder.uri.scheme !== 'file')) return undefined;

		const folder = workspace.folders[0]?.uri.fsPath;
		const root = folder ?? join(launcher.environment.ASH_HOME, 'mobile-workspace');
		return {
			root, createRoot: !folder,
			attach: (assets, signal) => launcher.attachWeb(root, assets, signal),
			onDidRetire: listener => {
				const retired = new DisposableStore();
				const stop = () => listener(undefined);
				window.on('closed', stop);
				retired.add(toDisposable(() => window.removeListener('closed', stop)));
				if (agents) retired.add(agents.onDidRetain.event(stop));
				retired.add(owner.workspaceContext.onDidChangeWorkspace(stop));
				retired.add(relay.onStateChange(state => { if (state !== 'ready') stop(); }));
				const codeWindow = this.windowsMainService.getWindowById(window.id);
				if (codeWindow) retired.add(codeWindow.onWillLoad(stop));
				return retired;
			},
			selectCertificate: async kind => {
				const title = kind === 'cert' ? localize({ bundle: 'ash.workbench', key: 'mobileAccess.cert' }, 'Choose the trusted certificate chain (PEM)')
					: localize({ bundle: 'ash.workbench', key: 'mobileAccess.key' }, 'Choose the certificate’s private key (PEM)');
				const result = await this.dialogs.showOpenDialog({ title, properties: ['openFile'] }, window);
				return result.canceled ? undefined : result.filePaths[0];
			},
			confirm: async (origin, relay) => {
				const destination = relay === 'cloud' ? localize({ bundle: 'ash.workbench', key: 'mobileAccess.cloudWarning' },
					'The phone opens {0}. Only allow a trusted site to access this profile. Session content is end-to-end encrypted between the phone and this desktop. The Ash Cloud relay can see connection times and traffic size.', origin) : relay ? localize({ bundle: 'ash.workbench', key: 'mobileAccess.relayWarning' },
						'The public HTTPS proxy can read the pairing credentials and session traffic. Only use a trusted proxy.\n\n{0} via SSH relay {1} (127.0.0.1:{2})', origin, relay.alias, relay.port) : origin;
				const result = await this.dialogs.showMessageBox({
					type: 'warning', noLink: true, defaultId: 0, cancelId: 0,
					message: localize({ bundle: 'ash.workbench', key: 'mobileAccess.confirm' }, 'Allow a phone to connect to this Ash profile?'),
					detail: localize({ bundle: 'ash.workbench', key: 'mobileAccess.authority' }, 'Anyone with the link can read and change sessions and use available tools. Only pair a trusted device. Access ends when this window closes or after eight hours.\n\n{0}\n{1}', destination,
						folder ?? localize({ bundle: 'ash.workbench', key: 'mobileAccess.empty' }, 'Phone workspace: {0}', root)),
					buttons: [localize('dialog.cancel', 'Cancel'), localize({ bundle: 'ash.workbench', key: 'mobileAccess.allow' }, 'Create Pairing Link')],
				}, window);
				return result.response === 1;
			},
		};
	}

	private getBrowserHostChannel(context: string): IServerChannel<string> {
		const channel = this.browserChannels.get(context)?.host;
		if (!channel) { throw new Error('BrowserCapabilityUnavailable'); }
		return channel;
	}

	private createBrowserServices(
		window: BrowserWindow,
		workspaceContext: WorkspaceContextMainService,
		remotePortForwardingService: SshPortForwardingService,
		windowDisposables: DisposableStore,
		supervisor: AppServerConnectionRelay,
		contextMenu: ElectronContextMenu,
	): InstantiationService {
		const context = `window:${window.id}`;
		const secrets = this.workbenchWindowData.get(window.id)?.terminalRecovery.secrets ?? windowDisposables.add(new BaseSecretStorageService());
		const windowSessionId = this.workbenchWindowData.get(window.id)?.windowSessionId;
		if (windowSessionId) void secrets.set(TERMINAL_REVIVE_STATE_KEY, `terminal.revive.${windowSessionId}`).catch(error => this.logService.error('terminal', error));
		this.secretChannels.set(context, ProxyChannel.fromService(secrets, windowDisposables));
		windowDisposables.add(toDisposable(() => this.secretChannels.delete(context)));
		this.windowPortForwarding.set(context, remotePortForwardingService);
		windowDisposables.add(toDisposable(() => {
			if (this.windowPortForwarding.get(context) === remotePortForwardingService) {
				this.windowPortForwarding.delete(context);
			}
		}));
		const browserServices = windowDisposables.add(this.windowServices.createChild(new ServiceCollection()));
		browserServices.registerInstance(IClipboardService, new ElectronMainClipboardService(window));
		const browserViewMainService = windowDisposables.add(browserServices.createInstance(BrowserViewMainService, {
			window,
			findAuxiliaryWindow: (name: string) => this.auxiliaryWindowsMainService.getWindows().find(auxiliary =>
				auxiliary.parentId === window.id && !auxiliary.win.isDestroyed() && auxiliary.win.webContents.mainFrame.name === name)?.win,
			contextMenu,
			getNlsMessages: () => this.activeLanguagePack.bundles['ash.workbench'] ?? {},
			getWorkspaceId: () => workspaceContext.getWorkspace().id,
			readPublicFavicon: async (url: URL, signal: AbortSignal) => {
				signal.throwIfAborted();
				const cancellation = new CancellationTokenSource();
				const abort = () => cancellation.cancel();
				signal.addEventListener('abort', abort, { once: true });
				try {
					const network = this.mainProcessIpcServer.getChannel('browserNetwork', client => client.ctx === context);
					const icon = await network.call<unknown>('readPublicFavicon', { url: url.href }, cancellation.token);
					return isBrowserFavicon(icon) ? icon : undefined;
				} finally {
					signal.removeEventListener('abort', abort);
					cancellation.dispose();
				}
			},
			getWindowNetwork: () => {
				const authority = getWorkspaceRemoteAuthority(workspaceContext.getWorkspace());
				return authority ? { authority } : undefined;
			},
			getRemoteNetwork: (network: import('../../platform/browserView/common/browserView.js').IBrowserViewNetwork) => ({
				authority: network.authority,
				tunnels: new BrowserNetworkProxy(this.mainProcessIpcServer.getChannel('browserNetwork', client => client.ctx === context), network),
			}),
			getPersistentSessionIds: getPersistentBrowserSessionIds,
			createSession: (partition: string) => {
				const session = electronSession.fromPartition(partition);
				return session;
			},
			createView: (session: Electron.Session) => new WebContentsView({
				webPreferences: {
					focusOnNavigation: false,
					preload: app.isPackaged
						? join(app.getAppPath(), 'dist/preload/src/ash/platform/browserView/electron-browser/preload-browserView.js')
						: developmentArtifactsPath(app.getAppPath(), 'preload', 'src/ash/platform/browserView/electron-browser/preload-browserView.js'),
					nodeIntegrationInSubFrames: true,
					contextIsolation: true,
					nodeIntegration: false,
					sandbox: true,
					webviewTag: false,
					session,
				},
			}),
		}));
		const sharing = this.mainProcessIpcServer.getChannel('browserSharing', client => client.ctx === context);
		browserServices.registerInstance(IBrowserViewMainService, browserViewMainService);
		const browserGroups = windowDisposables.add(browserServices.createInstance(BrowserViewGroupMainService));
		const browserConnection = windowDisposables.add(new DisposableStore());
		// Window creation and manual browsing need no Playwright worker. Connect only
		// when automation first reads or acts on a page, preserving window ownership.
		const playwright = new Lazy<IPlaywrightService>(() => {
			if (windowDisposables.isDisposed) { throw new Error('BrowserCapabilityUnavailable'); }
			const browserPort = this.sharedProcess.connect(context);
			const browserClient = browserConnection.add(new MessagePortClient({
				postMessage: data => browserPort.postMessage(data), start: () => browserPort.start(), close: () => browserPort.close(),
				addEventListener: (type, listener) => type === 'message' ? browserPort.on('message', listener) : browserPort.on('close', listener as () => void), removeEventListener: (type, listener) => type === 'message' ? browserPort.off('message', listener) : browserPort.off('close', listener as () => void),
			}, context));
			browserClient.registerChannel('browserViewGroup', ProxyChannel.fromService(browserGroups, browserConnection));
			// A worker crash retires its debugger leases, while the user's live pages remain in Main.
			browserPort.once('close', () => browserGroups.dispose());
			return ProxyChannel.toService<IPlaywrightService>(browserClient.getChannel('playwright'));
		});
		browserServices.registerInstance(IPlaywrightService, {
			_serviceBrand: undefined,
			getObservation: async (...args) => playwright.value.getObservation(...args),
			performAction: async (...args) => playwright.value.performAction(...args),
			// Cancellation and direct-CDP cleanup must not start an unused worker.
			cancelOperation: async id => { await playwright.rawValue?.cancelOperation(id); },
			disposeSession: async sessionId => { await playwright.rawValue?.disposeSession(sessionId); },
		});
		const appServerBrowserHost = windowDisposables.add(browserServices.createInstance(AppServerBrowserHost));
		this.browserChannels.set(context, { view: browserViewChannel(browserViewMainService, sharing), host: appServerBrowserHost.getChannel() });
		windowDisposables.add(toDisposable(() => this.browserChannels.delete(context)));
		windowDisposables.add(supervisor.onStateChange(state => {
			if (state === 'crashed' || state === 'restarting' || state === 'stopping' || state === 'stopped') appServerBrowserHost.reset();
		}));
		return browserServices;
	}

	private isSessionsWindowContext(context: string): boolean {
		return this.sessionsByContext.has(context);
	}

	private queueSessionsWindowOperation(operation: () => Promise<void>): Promise<void> {
		const result = this.sessionsWindowOpenQueue.then(operation);
		this.sessionsWindowOpenQueue = result.then(() => undefined, () => undefined);
		return result;
	}

	private releaseRetainedWindow(session: SessionsWindowRecord, retention: IDisposable): void {
		// Reopening and expiring the same renderer must never run concurrently. A
		// second close creates a new timer, even if it targets the same window.
		void this.queueSessionsWindowOperation(async () => {
			if (this.quitRequested || session.retention.value !== retention || this.sessionsWindow.value !== session) return;
			await this.windowsMainService.closeManagedWindow(agentsWindowKey);
		}).catch(error => this.logService.warn('window', 'Failed to close retained Agent window', error));
	}

	private tryHideSessionsWindow(session: SessionsWindowRecord, window: BrowserWindow): boolean {
		// A hidden writer would retain the lease while another window waits for the document.
		if (this.sessionsByContext.size > 1 || (process.platform !== 'darwin' && process.platform !== 'win32') || this.quitRequested || session.retention.value ||
			session !== this.sessionsWindow.value || session.windowState?.workspaceId !== session.workspaceId ||
			this.services.configuration.getValue(REUSE_AGENT_WINDOW_SETTING) === false ||
			!this.windowsMainService.canHideManagedWindow(agentsWindowKey, window) ||
			!window.isVisible() || window.isMinimized() || window.isFullScreen() || (process.platform === 'darwin' && window.isSimpleFullScreen()) ||
			window.getParentWindow() || window.getChildWindows().length || window.webContents.isDestroyed() ||
			window.webContents.isCurrentlyAudible() ||
			this.auxiliaryWindowsMainService.getWindows().some(child => child.parentId === window.id)) return false;

		window.hide();
		const retention = disposableTimeout(() => this.releaseRetainedWindow(session, retention), agentWindowRetentionMs);
		session.retention.value = retention;
		session.onDidRetain.fire();
		this.windowSessionStateHandler.windowClosed({ kind: 'sessions', workspace: session.workspaceContext.getWorkspace() });
		return true;
	}

	private openSessionsWindow(workspace: IAnyWorkspaceIdentifier, resolvedWorkspace: IWorkspace, request?: AgentsWindowHandoff, startup?: { readonly restoreEntry?: boolean; readonly promptForWorkspaceTrust?: boolean; readonly newWindow?: boolean; }): Promise<void> {
		if (resolvedWorkspace.configuration && resolvedWorkspace.folders.length === 0) {
			const remoteAuthority = getWorkspaceRemoteAuthority(resolvedWorkspace);
			workspace = { ...createEmptyWorkspaceIdentifier(), ...(remoteAuthority ? { remoteAuthority } : {}) };
			resolvedWorkspace = workspaceFromIdentifier(workspace);
		}
		const handoff = request?.artifact || request?.conversation || request?.draft ? request : undefined;
		const mode = request?.mode ?? (handoff && !handoff.artifact ? 'code' : undefined);
		return this.queueSessionsWindowOperation(async () => {
			const existing = this.windowsMainService.managedWindow(agentsWindowKey);
			const session = this.sessionsWindow.value;
			if (existing && request?.mode && !handoff && (!session?.retention.value || session.matchesWorkspace(workspace, resolvedWorkspace))) {
				this.windowsMainService.getWindowById(existing.id)?.focus();
				await this.deliverSessionsHandoff(existing.id, { mode: request.mode });
				return;
			}
			await this.performOpenSessionsWindow(mode, workspace, resolvedWorkspace, handoff, {
				restoreEntry: startup?.restoreEntry === true,
				newWindow: !!existing && !session?.retention.value && startup?.newWindow === true,
				promptForWorkspaceTrust: startup?.promptForWorkspaceTrust ?? !!handoff,
			});
		});
	}

	private reopeningAgentsWindow = false;

	private async performOpenSessionsWindow(mode: AgentWindowMode | undefined, workspace: IAnyWorkspaceIdentifier, resolvedWorkspace: IWorkspace, handoff: AgentsWindowHandoff | undefined, startup: { readonly restoreEntry: boolean; readonly promptForWorkspaceTrust: boolean; readonly newWindow?: boolean; }): Promise<void> {
		const workspaces = this.workspaces;
		if (!workspaces) throw new Error('Workspace service is not initialized');
		const windowKey = startup.newWindow ? `agents:${randomUUID()}` : agentsWindowKey;
		const existing = startup.newWindow ? undefined : this.sessionsWindow.value;
		if ((handoff?.artifact || existing?.retention.value) && existing?.windowState && !existing.matchesWorkspace(workspace, resolvedWorkspace)) {
			// Artifact stores are scoped to the renderer's startup workspace. Let its normal
			// shutdown save pending edits before creating a renderer in the destination.
			this.reopeningAgentsWindow = true;
			try {
				await this.windowsMainService.closeManagedWindow(windowKey);
				return await this.performOpenSessionsWindow(mode, workspace, resolvedWorkspace, handoff, startup);
			} finally {
				this.reopeningAgentsWindow = false;
			}
		}
		let sessions = existing;
		if (!sessions) {
			const remoteConnections = this.remoteConnections ?? UnavailableRemoteConnectionApi;
			const workspaceContext = new WorkspaceContextMainService(workspace, resolvedWorkspace);
			sessions = new SessionsWindowRecord(workspaceContext, remoteConnections, () => this.windowSessionStateHandler.windowOpened());
			if (!startup.newWindow) this.sessionsWindow.value = sessions;
		}
		const session = sessions;
		const sessionsEntry = this.resolveRendererEntry('sessions');
		const sessionsWindowState = this.createWindowsStateHandler(UNKNOWN_EMPTY_WINDOW_WORKSPACE, {
			storageKey: 'sessionsWindowState',
			// Agents uses the user-requested 1200 × 800 workspace default even before a project is selected.
			defaultState: defaultWindowState(WorkbenchState.WORKSPACE),
		});
		const titleBarStyle = this.titleBarStyle;
		const wasOpen = this.windowsMainService.managedWindow(windowKey) !== undefined;
		let restoreEntry = !startup.newWindow && (startup.restoreEntry || mode === 'code' || this.lifecycleMainService.wasRestarted || this.openedSessionsWindow);
		let startupMode = mode;
		await this.windowsMainService.openManagedWindow(
			windowKey,
			options => new BrowserWindow(options),
			{
				title: `${AshWorkbenchName} Sessions`,
				onWillReopen: () => this.cancelQuit(),
				onWillFocus: () => session.showIfRetained(),
				titleBarStyle,
				workspace: session.workspaceContext.getWorkspace(),
				isSessionsWindow: true,
				icon: this.windowIconPath,
				state: this.windowsMainService.getNewWindowState(sessionsWindowState, this.windowConfigurationValues(), this.lifecycleMainService.wasRestarted),
				webPreferences: this.createSandboxWebPreferences(),
				initialize: async (window, windowDisposables) => {
					const menuWindows = this.configureWindowNavigation(window, windowDisposables, titleBarStyle, window);
					const tracking = windowDisposables.add(sessionsWindowState.trackWindow(window));
					session.windowState = { window, workspaceId: session.workspaceId, handler: sessionsWindowState, tracking };
					const context = `window:${window.id}`;
					this.sessionsByContext.set(context, session);
					windowDisposables.add(toDisposable(() => { this.sessionsByContext.delete(context); }));
					const onShow = (): void => session.didShow();
					window.on('show', onShow);
					windowDisposables.add(toDisposable(() => window.off('show', onShow)));
					const configuration = this.services.configuration;
					windowDisposables.add(configuration.onDidChangeConfiguration(event => {
						if (session.retention.value && event.affectsConfiguration(REUSE_AGENT_WINDOW_SETTING) && configuration.getValue(REUSE_AGENT_WINDOW_SETTING) === false) {
							this.releaseRetainedWindow(session, session.retention.value);
						}
					}));
					windowDisposables.add(toDisposable(() => this.globalKeybindings.removeWindow(window.id)));
					windowDisposables.add(toDisposable(() => this.dialogs.cancelWindow(window)));
					const onFocus = (): void => {
						this.windowSessionStateHandler.windowFocused(window.id);
					};
					window.on('focus', onFocus);
					windowDisposables.add(toDisposable(() => window.removeListener('focus', onFocus)));
					const badgeWindowId = window.id;
					const setApplicationBadge = (badge: IApplicationBadge): void => {
						if (process.platform === 'win32') {
							if (window.isDestroyed()) return;
							const icon = badge.count && badge.iconDataURL ? nativeImage.createFromDataURL(badge.iconDataURL) : null;
							window.setOverlayIcon(icon?.isEmpty() ? null : icon, badge.description);
						} else if (process.platform === 'darwin' || process.platform === 'linux') {
							if (badge.count) this.sessionsApplicationBadges.set(badgeWindowId, badge.count);
							else this.sessionsApplicationBadges.delete(badgeWindowId);
							// Both windows track the same sessions. Closing one must preserve the other's count.
							app.setBadgeCount(Math.max(0, ...this.sessionsApplicationBadges.values()));
						}
					};
					const clearApplicationBadge = (): void => setApplicationBadge({ count: 0, description: '' });
					windowDisposables.add(toDisposable(clearApplicationBadge));
					// A replacement renderer publishes its own keybindings and attention badge.
					const clearInterruptedRendererState = (): void => {
						// Contribution leases belong to the live window and handle navigation themselves.
						this.globalKeybindings.updateKeybindings(window.id, []);
						clearApplicationBadge();
					};
					windowDisposables.add(this.windowsMainService.getWindowById(window.id)!.onWillLoad(clearInterruptedRendererState));
					window.webContents.on('render-process-gone', clearInterruptedRendererState);
					windowDisposables.add(toDisposable(() => {
						if (window.isDestroyed()) return;
						window.webContents.removeListener('render-process-gone', clearInterruptedRendererState);
					}));
					const runtimeResources = new DisposableStore();
					let sessionsRelay: AppServerConnectionRelay;
					try {
						sessionsRelay = windowDisposables.add(this.createAppServerConnectionRelay(session.workspaceContext.getWorkspace(), runtimeResources, undefined, 'agents'));
						this.trackAppServerConnection(window, sessionsRelay, windowDisposables);
						// Start before routes bind the renderer so daemon selection overlaps page loading.
						if (this.appServerStartupMode === 'required') await sessionsRelay.start();
					} catch (error) {
						runtimeResources.dispose();
						throw error;
					}
					session.supervisor = sessionsRelay;
					session.runtimeResources.value = runtimeResources;
					const localSessionsRelay = getWorkspaceRemoteAuthority(session.workspaceContext.getWorkspace())?.startsWith('ssh+')
						? windowDisposables.add(this.createAppServerConnectionRelay(session.workspaceContext.getWorkspace(), runtimeResources, undefined, 'agents', 'local'))
						: undefined;
					if (localSessionsRelay) this.trackAppServerConnection(window, localSessionsRelay, windowDisposables);

					const remotePortForwardingService = this.createSshPortForwardingService(() => session.workspaceContext.getWorkspace());
					const systemContextMenu = windowDisposables.add(new ElectronContextMenu(window));
					const browserServices = this.createBrowserServices(window, session.workspaceContext, remotePortForwardingService, windowDisposables, sessionsRelay, systemContextMenu);

					const remoteWindowContext = windowDisposables.add(new RemoteWindowMainContext({
						supervisor: sessionsRelay,
						workspaceContext: session.workspaceContext,
						connections: session.remoteConnections,
						tunnels: remotePortForwardingService,
						host: electronRemoteWindowMainHost(window, this.dialogs),
						prepareForRuntimeReplacement: () => this.windowsMainService.getWindowById(window.id)?.send('ash:terminal:prepareReplacement'),
					}));
					const themeScope = () => `sessions:${session.workspaceContext.getWorkspace().id}`;
					const ipcRoutes = [
						...this.mainProcessIpcRoutes(window, () => getWorkspaceRemoteAuthority(session.workspaceContext.getWorkspace()) ? undefined : sessionsRelay),
						...this.extensionHostDebug.projectRoutes('agents', window, windowDisposables),
						applicationBadgeIpcRoute(setApplicationBadge),
						...this.terminalLifetimeRoutes(windowDisposables),
						...this.remoteAgentHostRoutes(window, sessionsEntry.url, windowDisposables),
						...sessionsRelay.routes(window.webContents, () => ({ workspaceId: windowKey, workspaceRoot: this.profileRoot })),
						...(localSessionsRelay?.routes(window.webContents, () => ({ workspaceId: windowKey, workspaceRoot: this.profileRoot })) ?? []),
						...rendererSystemHostRoutes(window, this.auxiliaryWindowsMainService, this.opener),
						...this.windowScreenshotRoutes(window, windowDisposables, themeScope),
						...remoteWindowContext.ipcRoutes,
						windowOperationIpcRoute(this.windowsMainService, window),
						...windowSplashIpcRoutes(this.themeMainService, themeScope, color => this.windowsMainService.getWindowById(window.id)!.setBackgroundColor(color)),
						...nativeHostIpcRoutes({
							getTitleBarStyle: () => titleBarStyle,
							...this.windowHostOperations(window, windowDisposables),
							openWindow: async options => {
								if (options.forceReuseWindow) {
									const existing = this.windowsMainService.getLastActiveWindow('workbench');
									if (existing) {
										this.windowsMainService.getWindowById(existing.id)!.focus();
										return;
									}
								}
								const workspace = { ...createEmptyWorkspaceIdentifier(), ...(options.remoteAuthority ? { remoteAuthority: options.remoteAuthority } : {}) };
								// Reuse applies only to IDE windows; Agents keeps its own renderer and state.
								await this.openWorkspace(workspace, workspaces);
							},
							openWorkspace: async (root, forceNewWindow) => { await this.openWorkspace(await workspaces.resolveFolder(root), workspaces, forceNewWindow); },
							openAgentsWindow: options => this.openSessionsWindow(session.workspaceContext.getWorkspace(), session.workspaceContext.getResolvedWorkspace(), options),
							syncSystemWideKeybindings: bindings => this.globalKeybindings.updateKeybindings(window.id, bindings.filter(binding => binding.commandId === OPEN_AGENTS_WINDOW_COMMAND_ID)),
						}),
						...workspaceContextIpcRoutes(session.workspaceContext),
						{
							channel: AGENTS_WINDOW_STARTUP_INTENT_CHANNEL,
							validate: (value: unknown) => { if (value !== undefined) throw new TypeError('Agents startup intent takes no arguments'); return undefined; },
							invoke: () => {
								const intent = { mode: startupMode, restoreEntry, promptForWorkspaceTrust: startup.promptForWorkspaceTrust };
								startupMode = undefined;
								restoreEntry = true;
								return intent;
							},
						},
						{
							channel: AGENTS_WINDOW_DISCARD_STARTUP_WORKSPACE_CHANNEL,
							validate: (value: unknown) => {
								if (typeof value !== 'string' || !value || value.length > 32768) throw new TypeError('Invalid startup workspace identity');
								return value;
							},
							invoke: (workspaceId: unknown) => {
								const current = session.workspaceContext.getWorkspace();
								if (current.id !== workspaceId || session.workspaceContext.getResolvedWorkspace().folders.length === 0) return;
								const remoteAuthority = getWorkspaceRemoteAuthority(current);
								session.workspaceContext.updateWorkspace({ ...createEmptyWorkspaceIdentifier(), ...(remoteAuthority ? { remoteAuthority } : {}) });
							},
						},
						{
							channel: AGENTS_WINDOW_READY_CHANNEL,
							validate: (value: unknown) => { if (value !== undefined) throw new TypeError('Agents readiness takes no arguments'); return undefined; },
							invoke: () => this.windowsMainService.getWindowById(window.id)?.setReady(),
						},
						{
							channel: AGENTS_WINDOW_HANDOFF_TAKE_CHANNEL,
							validate: validateAgentsWindowHandoffTake,
							invoke: () => this.windowsMainService.takeManagedWindowHandoff(windowKey),
						},
						{
							channel: AGENTS_WINDOW_HANDOFF_COMPLETE_CHANNEL,
							validate: validateAgentsWindowHandoffComplete,
							invoke: (result: unknown) => this.windowsMainService.completeManagedWindowHandoff(windowKey, result as IAgentsWindowHandoffResult),
						},
						{
							channel: OPEN_IDE_SESSION_CHANNEL,
							validate: validateOpenIdeSessionRequest,
							invoke: async (value: unknown) => {
								const { folder, conversation } = value as ReturnType<typeof validateOpenIdeSessionRequest>;
								const active = this.windowsMainService.getLastActiveWindow('workbench');
								const activeWorkspace = active && this.workbenchWindowData.get(active.id)?.workspaceContext.getWorkspace();
								const runtime = folder && getProviderRemoteWorkspace(folder);
								const sessionFolder = runtime && folder && conversation
									? getSingleFolderWorkspaceIdentifier(folder, parseOpenSessionLinkUri(conversation).sessionId)
									: undefined;
								// A folderless link must not resolve against an unrelated Remote window's ambient host.
								const workspace = sessionFolder ?? (folder
									? folder.scheme === 'file' ? await workspaces.resolveFolder(folder.fsPath) : getSingleFolderWorkspaceIdentifier(folder)
									: activeWorkspace && !getWorkspaceRemoteAuthority(activeWorkspace) ? activeWorkspace : createEmptyWorkspaceIdentifier());
								const opened = await this.openWorkspace(workspace, workspaces);
								if (opened && conversation) {
									this.windowsMainService.getWindowById(opened.window.id)?.sendWhenReady(OPEN_IDE_SESSION_CHANNEL, CancellationToken.None, conversation.toString());
								}
							},
						},
						{
							channel: OPEN_IDE_EXTENSIONS_CHANNEL,
							validate: validateExtensionsOpenOptions,
							invoke: async (options: unknown) => {
								const workspace = session.workspaceContext.getWorkspace();
								const active = this.windowsMainService.getLastActiveWindow('workbench');
								const activeWorkspace = active && this.workbenchWindowData.get(active.id)?.workspaceContext.getWorkspace();
								const window = activeWorkspace && getWorkspaceRemoteAuthority(activeWorkspace) === getWorkspaceRemoteAuthority(workspace)
									? active
									: (await this.openWorkspace(workspace, workspaces))?.window;
								if (!window) return;
								const ide = this.windowsMainService.getWindowById(window.id);
								ide?.sendWhenReady(OPEN_IDE_EXTENSIONS_CHANNEL, CancellationToken.None, options);
								ide?.focus();
							},
						},
						{
							channel: RETURN_TO_WORKBENCH_CHANNEL,
							validate: validateReturnToWorkbench,
							invoke: async () => {
								// Keep one window alive when Agents is the only restored window.
								const opened = await this.openWorkspace(session.workspaceContext.getWorkspace(), workspaces);
								await this.windowsMainService.closeManagedWindow(windowKey);
								if (opened) this.windowsMainService.getWindowById(opened.window.id)?.focus();
							},
						},
						windowCloseResponseIpcRoute(this.lifecycleMainService, window),
					];
					ipcRoutes.push(...this.contextMenuIpcRoutes(systemContextMenu, menuWindows));
					if (this.nativeMenubar) {
						windowDisposables.add(this.nativeMenubar.registerWindow(window));
						ipcRoutes.push(...nativeMenubarIpcRoutes(this.nativeMenubar, window));
					}
					windowDisposables.add(this.trustedIpcRouter.register(
						{
							webContents: window.webContents,
							allowedEntryUrls: new Set([normalizeEntryUrl(sessionsEntry.url)]),
						},
						ipcRoutes,
					));
					windowDisposables.add(this.mainProcessIpcServer.registerClient(window.webContents, `window:${window.id}`, new Set([normalizeEntryUrl(this.resolveRendererEntry('sessions').url)])));
					windowDisposables.add(this.lifecycleMainService.registerWindow(window, () => {
						try {
							return this.tryHideSessionsWindow(session, window);
						} catch (error) {
							this.logService.warn('window', 'Could not retain Agent window', error);
							return false;
						}
					}));
					windowDisposables.add(session.workspaceContext.onDidChangeWorkspace(({ workspace, resolvedWorkspace }) => {
						if (!window.isDestroyed()) {
							this.windowsMainService.updateWorkspace(window.id, workspace);
							this.windowSessionStateHandler.windowChanged();
							this.windowsMainService.getWindowById(window.id)?.send(WORKSPACE_CONTEXT_CHANGED_CHANNEL, serializeWorkspace(resolvedWorkspace));
						}
					}));
					await this.windowsMainService.getWindowById(window.id)!.load(sessionsEntry);
				},
			},
			() => {
				const closedWorkspace = session.workspaceContext.getWorkspace();
				const wasRetained = !!session.retention.value;
				if (startup.newWindow) { session.dispose(); return; }
				if (this.sessionsWindow.value === session) this.sessionsWindow.clear();
				if (!wasRetained) this.windowSessionStateHandler.windowClosed({ kind: 'sessions', workspace: closedWorkspace });
			},
		);
		if (startup.newWindow) return;
		if (wasOpen) {
			if (!await this.selectSessionsWorkspace(windowKey, session, workspace, resolvedWorkspace)) {
				if (handoff) throw new CancellationError();
				return;
			}
		} else {
			this.openedSessionsWindow = true;
			this.windowSessionStateHandler.windowOpened();
		}
		if (handoff) {
			const window = this.windowsMainService.managedWindow(windowKey);
			if (!window) throw new Error('Agents Window is unavailable for handoff');
			if (!wasOpen && this.appServerStartupMode !== 'disabled') {
				await this.windowsMainService.getWindowById(window.id)!.ready();
				if (session.workspaceContext.getWorkspace().id !== workspace.id) throw new CancellationError();
			}
			await this.deliverSessionsHandoff(window.id, handoff);
		}
	}

	private deliverSessionsHandoff(windowId: number, handoff: AgentsWindowHandoff): Promise<void> {
		const completed = this.windowsMainService.enqueueManagedWindowHandoff(agentsWindowKey, handoff);
		this.windowsMainService.getWindowById(windowId)?.send(AGENTS_WINDOW_HANDOFF_AVAILABLE_CHANNEL);
		return completed;
	}

	private async selectSessionsWorkspace(windowKey: string, session: SessionsWindowRecord, workspace: IAnyWorkspaceIdentifier, resolvedWorkspace: IWorkspace): Promise<boolean> {
		const window = this.windowsMainService.managedWindow(windowKey);
		if (!window) return false;
		const host = this.windowsMainService.getWindowById(window.id)!;
		if (this.appServerStartupMode !== 'disabled') await host.ready();
		const current = session.workspaceContext.getWorkspace();
		if (getWorkspaceRemoteAuthority(current) !== getWorkspaceRemoteAuthority(resolvedWorkspace)) return false;
		if (current.id === workspace.id) return true;
		if (this.appServerStartupMode !== 'disabled' && resolvedWorkspace.folders.length > 0) {
			const channel = this.mainProcessIpcServer.getChannel(AGENTS_WINDOW_WORKSPACE_CHANNEL, client => client.ctx === `window:${window.id}`);
			if (await channel.call('authorize', serializeWorkspace(resolvedWorkspace)) !== true) return false;
			if (!host.isReady || session.workspaceContext.getWorkspace() !== current) return false;
		}
		session.workspaceContext.updateWorkspace(workspace, resolvedWorkspace);
		return true;
	}

	private resolveRendererEntry(kind: 'workbench' | 'sessions' | 'remoteRuntimeInstall' | 'screenshot'): RendererEntry {
		const entry = kind === 'screenshot' ? 'screenshot' : kind === 'workbench'
			? 'workbench'
			: kind === 'sessions'
				? 'sessions'
				: 'remoteRuntimeInstall';
		const directory = kind === 'remoteRuntimeInstall' ? 'remote-runtime-install' : kind;
		const relativePath = kind === 'sessions'
			? `sessions/electron-browser/${entry}.html`
			: `electron-browser/${directory}/${entry}.html`;
		const file = join(
			this.rendererRoot,
			relativePath,
		);
		const rendererUrl = process.env.ASH_RENDERER_URL;
		const useDevelopmentUrl = !app.isPackaged && rendererUrl !== undefined;
		const baseUrl = useDevelopmentUrl
			? new URL(`/${relativePath}`, rendererUrl).href
			: pathToFileURL(file).href;
		return {
			file,
			url: baseUrl,
			useDevelopmentUrl,
		};
	}

	private createSandboxWebPreferences() {
		return {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			v8CacheOptions: 'bypassHeatCheck' as const,
			preload: app.isPackaged
				? join(app.getAppPath(), 'dist/preload/src/ash/base/parts/sandbox/electron-browser/preload.cjs')
				: developmentArtifactsPath(app.getAppPath(), 'preload', 'src/ash/base/parts/sandbox/electron-browser/preload.cjs'),
			additionalArguments: app.isPackaged ? ['--ash-is-built'] : [],
		};
	}

	private createWorkspaceTransitionRuntime(
		supervisor: AppServerConnectionRelay,
		workspaceHost: RendererWorkspaceHost,
	): Pick<WorkspaceTransitionMainServiceOptions, 'runtime' | 'classifyRuntimeError' | 'recovery'> {
		if (this.appServerStartupMode === 'disabled') {
			return {
				runtime: {
					async switchWorkspace() {
						// UI-only development changes the window context without touching a backend runtime.
					},
				},
				classifyRuntimeError: () => WorkspaceTransitionFailureKind.RuntimeUnavailable,
			};
		}
		const appServerWorkspace = createAppServerWorkspaceTransitionAdapter(supervisor, workspaceHost);
		return {
			runtime: appServerWorkspace,
			classifyRuntimeError: (error) => appServerWorkspace.classifyRuntimeError(error),
			recovery: appServerWorkspace,
		};
	}

	private async resolveRemoteFolderWorkspace(
		currentWorkspace: IAnyWorkspaceIdentifier,
		folderPath: string,
	) {
		const remoteAuthority = getWorkspaceRemoteAuthority(currentWorkspace);
		if (!remoteAuthority) throw new Error('Remote Workspace resolution requires a Remote window');
		const authority = createSshRemoteAuthority(remoteAuthority.slice(4));
		if (!authority || authority.type !== 'ssh') throw new Error('Unsupported Remote Workspace authority');
		const workspace = await this.windowsMainService.resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.RemoteFolder, path: folderPath, sshHost: authority.host }, process.cwd());
		if (!isSingleFolderWorkspaceIdentifier(workspace) || !isRemoteWorkspaceIdentifier(workspace)) {
			throw new Error('Remote folder did not resolve to a Remote Workspace');
		}
		return workspace;
	}

	private async openRemoteConnection(connection: RemoteConnectionDefinition, workspaces: WorkspacesManagementMainService): Promise<void> {
		if (this.quitRequested) return;
		const workspace = await this.windowsMainService.resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.RemoteFolder, path: connection.workspace, sshHost: connection.host }, process.cwd());
		await this.openWorkspace(workspace, workspaces);
	}

	private async reportWindowOpenFailure(error: unknown): Promise<void> {
		console.error('Failed to open Workbench window', error);
		if (this.quitRequested) return;
		const message = error instanceof Error ? error.message : 'The requested Workspace could not be opened';
		try {
			await this.dialogs.showMessageBox({
				type: 'error',
				title: `${AshWorkbenchName} window failed`,
				message: 'The requested Workspace could not be opened.',
				detail: message.slice(0, 8_000),
				buttons: ['OK'],
				defaultId: 0,
				cancelId: 0,
				noLink: true,
			});
		} catch (dialogError) {
			console.error('Failed to report Workbench window open failure', dialogError);
		}
	}

	private readonly onBeforeQuit = (event: ElectronEvent): void => {
		if (!this.quitRequested) {
			this.slowQuit.cancelAndSet(() => {
				const phase = this.lifecycleMainService.isStarting ? 'startup' : this.quitAfterStateSaved ? 'windows' : 'window-state';
				this.logService.warn('lifecycle', 'Main quit is still waiting', {
					phase, windowIds: BrowserWindow.getAllWindows().map(window => window.id),
				});
			}, 3_000);
		}
		this.quitRequested = true;
		if (this.quitAfterStateSaved) { return; }
		if (this.lifecycleMainService.isStarting) {
			event.preventDefault();
			if (this.quitSaveStarted) { return; }
			this.quitSaveStarted = true;
			void this.lifecycleMainService.stopStartup().catch(error => {
				console.error('Failed to stop Desktop startup before quit', error);
			}).finally(() => {
				// Cancelling before any window opens must preserve the session awaiting restoration.
				if (!this.startupWindowOpeningStarted) { this.quitAfterStateSaved = true; }
				this.quitSaveStarted = false;
				app.quit();
			});
			return;
		}
		if (this.persistentServices) this.windowSessionStateHandler.stopAutomaticSaves();
		const records = [...this.workbenchWindowData.values()];
		if (!this.persistentServices) {
			return;
		}
		event.preventDefault();
		if (this.quitSaveStarted) {
			return;
		}

		this.quitSaveStarted = true;
		const sessionsState = this.sessionsWindow.value?.windowState;
		for (const record of records) record.windowsStateHandler.stopAutomaticSaves();
		sessionsState?.handler.stopAutomaticSaves();
		const activeWindowId = this.windowsMainService.getLastActiveWindow()?.id;
		void (async () => {
			try {
				await this.windowSessionStateHandler.saveSession();
				const placements = [...records.map(record => ({ window: record.window, handler: record.windowsStateHandler })), ...(sessionsState ? [sessionsState] : [])];
				// The global first-window placement follows activity, not the order that window kinds are saved.
				placements.sort((a, b) => Number(a.window.id === activeWindowId) - Number(b.window.id === activeWindowId));
				for (const placement of placements) {
					if (!placement.window.isDestroyed()) await placement.handler.saveWindowState(placement.window);
				}
			} catch (error) {
				console.error('Failed to flush application state before quit', error);
			} finally {
				this.quitAfterStateSaved = true;
				app.quit();
			}
		})();
	};

	private readonly onAccessibilitySupportChanged = (
		_event: ElectronEvent,
		enabled: boolean,
	): void => {
		for (const record of this.workbenchWindowData.values()) {
			this.windowsMainService.getWindowById(record.window.id)?.send(NATIVE_HOST_ACCESSIBILITY_SUPPORT_CHANGED_CHANNEL, enabled);
		}
		for (const window of this.windowsMainService.managedWindowValues()) {
			this.windowsMainService.getWindowById(window.id)?.send(NATIVE_HOST_ACCESSIBILITY_SUPPORT_CHANGED_CHANNEL, enabled);
		}
	};

	private cancelQuit(): void {
		if (!this.quitRequested) {
			return;
		}
		this.slowQuit.cancel();
		this.quitRequested = false;
		this.restartRequested = false;
		this.quitSaveStarted = false;
		this.quitAfterStateSaved = false;
		this.windowSessionStateHandler.resumeAutomaticSaves();
		for (const record of this.workbenchWindowData.values()) record.windowsStateHandler.resumeAutomaticSaves();
		this.sessionsWindow.value?.windowState?.handler.resumeAutomaticSaves();
	}

	private readonly onWillQuit = (event: ElectronEvent): void => {
		if (this.quitAfterServicesClosed) {
			// Schedule the new process only after every window accepted shutdown and state was saved.
			if (this.restartRequested && this.developmentLauncher) {
				event.preventDefault();
				this.restartRequested = false;
				// The watcher owns replacement and cleanup. Electron's detached
				// relaunch would escape it and keep the old development profile busy.
				if (process.connected && process.send) process.send('ash:dev:relaunch', () => app.quit());
				else app.quit();
				return;
			}
			if (this.restartRequested) { app.relaunch(); }
			this.dispose();
			this.releaseDisposableTracker();
			return;
		}
		// A window can still veto before this event. Keep its services alive until then.
		event.preventDefault();
		void this.closePersistentServices().catch(error => {
			console.error('Failed to close persistent services before quit', error);
		}).finally(() => {
			this.quitAfterServicesClosed = true;
			app.quit();
		});
	};

	private closePersistentServices(): Promise<void> {
		if (this.closePersistentServicesPromise) return this.closePersistentServicesPromise;
		const pending = new Set<string>();
		const close = async (id: string, operation: () => void | Promise<void>): Promise<void> => {
			pending.add(id);
			this.logService.trace('lifecycle', 'Closing Main service', id);
			try {
				// Publish the barrier before a synchronous disposer can reenter shutdown.
				await Promise.resolve().then(operation);
			} finally {
				pending.delete(id);
				this.logService.trace('lifecycle', 'Main service close settled', id);
			}
		};
		this.slowQuit.cancelAndSet(() => {
			this.logService.warn('lifecycle', 'Main quit is still waiting', { phase: 'services', pending: [...pending] });
		}, 3_000);
		const services = this.persistentServices;
		// The profile must drain even when a participant fails. Keep each
		// failure in the outer results for shutdown diagnostics.
		const writers = [
			close('invitations', () => this.invitationPersistence.catch(() => { })),
			close('artifactStorage', async () => {
				if (this.artifactStorage) {
					try { await this.artifactStorage.storage.close(); }
					finally { await this.artifactStorage.connection.stop(); }
				}
			}),
		];
		this.closePersistentServicesPromise = Promise.allSettled([
			close('maintenance', () => this.maintenance.clear()),
			close('extensionDevelopment', () => this.windowsMainService.closeExtensionDevelopmentWindows()),
			close('remoteTunnel', () => this.remoteTunnel.value?.stopTunnel()),
			...writers,
			Promise.allSettled(writers).then(() => close('storage', () => this.storageMainService.close())),
			close('state', () => this.stateService.close()),
			...(services ? [
				close('configuration', () => services.configuration.dispose()),
				close('userKeyboardLayout', () => services.userKeyboardLayout.close()),
			] : []),
		]).then(results => {
			const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
			for (const error of failures) {
				this.logService.error('lifecycle', 'Failed to close persistent services', error);
			}
			if (failures.length > 0) {
				throw new AggregateError(failures, 'Failed to close persistent services');
			}
		}).finally(() => {
			this.slowQuit.cancel();
			if (services) this.logService.info('lifecycle', 'Closing Main logger');
			return this.loggerService.close();
		});
		return this.closePersistentServicesPromise;
	}

	private trackAppServerConnection(window: BrowserWindow, relay: AppServerConnectionRelay, resources: DisposableStore): void {
		let phaseStarted = performance.now();
		let previousState = relay.state;
		const record = (state: typeof relay.state): void => {
			const now = performance.now();
			const detail = { windowId: window.id, generation: relay.generation, previousState, state, phaseDurationMillis: Math.round(now - phaseStarted) };
			if (state === 'crashed') { this.logService.error('app-server', 'Connection phase', detail, relay.diagnostics()); }
			else { this.logService.info('app-server', 'Connection phase', detail); }
			previousState = state;
			phaseStarted = now;
		};
		// A carrier can start before its window exists. Record its current phase before tracking the handshake.
		record(relay.state);
		resources.add(relay.onStateChange(record));
	}

	private getOpenWindowSessions(): readonly IWindowSessionWindow<WindowSessionEntry>[] {
		// A focused auxiliary editor belongs to its top-level window in the saved session.
		const activeWindowId = this.windowsMainService.getLastActiveWindow()?.id;
		const sessions = this.sessionsWindow.value;
		const sessionsWindow = sessions?.windowState?.window;
		return [
			...this.windowsMainService.getWindows().map(window => ({
				id: window.id,
				entry: { kind: 'workbench' as const, workspace: this.workbenchWindowData.get(window.id)!.workspaceContext.getWorkspace(), windowSessionId: this.workbenchWindowData.get(window.id)!.windowSessionId },
				focused: window.id === activeWindowId,
			})),
			...(sessions && sessionsWindow && !sessions.retention.value ? [{
				id: sessionsWindow.id, entry: { kind: 'sessions' as const, workspace: sessions.workspaceContext.getWorkspace() },
				focused: sessionsWindow.id === activeWindowId,
			}] : []),
		];
	}

	private async resolveDirGrant(workspaceHost: RendererWorkspaceHost, path: string): Promise<WorkspaceTrustGrant | undefined> {
		if (this.appServerStartupMode === 'disabled') return { type: 'config' };
		const persisted = await workspaceHost.readPermissions(path);
		if (persisted !== undefined) return { type: 'config' };
		const choice = await workspaceHost.selectPermissions(path);
		if (choice === 'cancel') return undefined;
		if (choice !== 'development' && choice !== 'restricted') throw new Error('Invalid directory permission selection');
		return workspaceHost.createGrant(path, choice === 'development' ? DEVELOPMENT_DIR_PERMISSIONS : RESTRICTED_DIR_PERMISSIONS);
	}

	private directoryPermissionPrompt(request: DirectoryPermissionRequest): DialogRequest {
		const translate = (key: string, english: string): string => this.activeLanguagePack.bundles.ash?.[key] ?? english;
		let detail: string;
		if (request.remoteHostLabel) {
			detail = formatNlsMessage(
				translate('workspaceTrust.remoteDetail', localize2('workspaceTrust.remoteDetail', 'Remote environment: {0}\nFolder: {1}\n\nThis choice controls Ash access to this folder in that environment. In Restricted Mode, Ash can edit and save files. Trust this folder to enable commands, project configuration, instructions, skills, MCP servers, hooks, plugins and language services there.').original),
				{ '0': request.remoteHostLabel, '1': request.path },
			);
		} else {
			detail = formatNlsMessage(
				translate('workspaceTrust.detail', localize2('workspaceTrust.detail', 'Folder: {0}\n\nYou can edit and save files in Restricted Mode. Trust this folder to enable commands, project configuration, instructions, skills, MCP servers, hooks, plugins and language services.').original),
				{ '0': request.path },
			);
		}
		return {
			kind: 'prompt',
			title: AshApplicationName,
			primaryButton: translate('workspaceTrust.restricted', localize2('workspaceTrust.restricted', 'Open in Restricted Mode').original),
			secondaryButton: translate('workspaceTrust.trust', localize2('workspaceTrust.trust', 'Trust Folder').original),
			cancelButton: translate('dialog.cancel', localize2('dialog.cancel', 'Cancel').original),
			message: translate('workspaceTrust.question', localize2('workspaceTrust.question', 'Do you trust the files in this folder?').original),
			detail,
		};
	}

	private createWindowsStateHandler(
		workspace: IAnyWorkspaceIdentifier,
		options?: { readonly storageKey: string; readonly defaultState: IWindowState; },
	): WindowsStateHandler {
		return new WindowsStateHandler({
			stateService: this.services.state,
			workspace,
			...options,
			displayService: {
				onDidChangeDisplays: listener => {
					const changed = (): void => { listener(); };
					screen.on('display-metrics-changed', changed);
					screen.on('display-added', changed);
					screen.on('display-removed', changed);
					return toDisposable(() => {
						screen.removeListener('display-metrics-changed', changed);
						screen.removeListener('display-added', changed);
						screen.removeListener('display-removed', changed);
					});
				},
				getAllDisplays: () => screen.getAllDisplays(),
				getPrimaryDisplay: () => screen.getPrimaryDisplay(),
				getDisplayMatching: (bounds) => screen.getDisplayMatching(bounds),
				getCursorDisplay: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),
			},
			onError: (error) => {
				console.error('Failed to save window state', error);
			},
		});
	}

	private get services(): PersistentServices {
		assertDefined(this.persistentServices, 'Persistent application services are not initialized');
		return this.persistentServices;
	}

	private get titleBarStyle(): TitleBarStyleConfiguration {
		const value = this.services.configuration.getValue(TitleBarSetting.TitleBarStyle);
		return parseTitleBarStyle(value ?? 'custom');
	}

	private releaseDisposableTracker(): void {
		try {
			this.disposableTracker?.assertNoLeaks();
		} finally {
			this.tracking?.[Symbol.dispose]();
		}
	}
}

async function getPersistentBrowserSessionIds(): Promise<readonly string[]> {
	try {
		const partitions = await readdir(join(app.getPath('sessionData'), 'Partitions'), { withFileTypes: true });
		return partitions.filter(entry => entry.isDirectory() && /^ash-browser-[a-f0-9]{64}$/u.test(entry.name))
			.map(entry => entry.name.slice('ash-browser-'.length));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
}

function isWindowSessionEntry(entry: IWindowSessionEntry): entry is WindowSessionEntry {
	return entry.kind === 'workbench' || entry.kind === 'sessions' || entry.kind === 'sessions-code';
}

function workspaceTransitionError(
	failure: IWorkspaceTransitionFailure | undefined,
): Error {
	if (!failure) return new Error('Workspace transition failed without a classified failure');
	if (failure.error instanceof Error) return failure.error;
	return new Error(`Workspace transition failed during ${failure.stage}`);
}
