import './services/imageResize/electron-browser/imageResizeService.js';
import './contrib/debug/electron-browser/extensionHostDebugService.js';
import './contrib/debug/electron-browser/extensionHostDebug.contribution.js';
import './contrib/extensions/electron-browser/extensionDevelopment.contribution.js';
import { registerDevelopmentProject } from './contrib/extensions/electron-browser/developmentProject.contribution.js';
import { IWorkspaceContextService } from '../platform/workspace/common/workspace.js';
import './contrib/screenshotTool/electron-browser/screenshotTool.contribution.js';
import './services/imageEditor/electron-browser/nativeImageEditorService.js';
import './contrib/modernUI/electron-browser/frostedGlass.contribution.js';
import './contrib/relauncher/browser/relauncher.contribution.js';
import './contrib/editSessions/browser/editSessions.contribution.js';
import './contrib/splash/electron-browser/splash.contribution.js';
import './contrib/terminal/electron-browser/terminal.contribution.js';
import { IRemoteTunnelService } from '../platform/remoteTunnel/common/remoteTunnel.js';
import { RemoteTunnelService } from '../platform/remoteTunnel/electron-browser/remoteTunnelService.js';
import { ElectronElevatedFileService } from './services/files/electron-browser/elevatedFileService.js';
import { IElevatedFileService } from './services/files/common/elevatedFileService.js';
/**
 * Electron renderer Workbench registrations.
 *
 * Add Electron-only services and contributions here. Registrations shared
 * with the browser host belong in `workbench.common.main.ts`.
 */
import '../platform/update/common/update.config.contribution.js';
import './workbench.common.main.js';
import './contrib/terminal/electron-browser/terminal.contribution.js';
import './services/tunnel/electron-browser/tunnelService.js';
import './services/clipboard/electron-browser/clipboardService.js';
import './services/menubar/electron-browser/menubarService.js';
import './services/process/electron-browser/processService.js';
import './contrib/processExplorer/electron-browser/processExplorer.contribution.js';
import './contrib/performance/browser/performance.contribution.js';
import './contrib/issue/electron-browser/issue.contribution.js';
import './contrib/codeEditor/electron-browser/selectionClipboard.js';
import './services/browserView/electron-browser/playwrightWorkbenchService.js';
import './services/update/electron-browser/updateService.js';
import './services/workspaces/electron-browser/workspacesService.js';
import './contrib/chat/electron-browser/chat.contribution.js';
import { NativeHostService } from './services/host/electron-browser/nativeHostService.js';
import { IHostService } from './services/host/browser/host.js';
import { InstantiationType, registerSingleton } from '../platform/instantiation/common/extensions.js';
import { ILanguagePackStore } from '../platform/languagePacks/common/languagePackStore.js';
import { BrowserLanguagePackStore } from '../platform/languagePacks/browser/languagePackStore.js';
import { IRemoteAuthorityResolverService } from '../platform/remote/common/remoteAuthorityResolver.js';
import { RemoteAuthorityResolverService } from '../platform/remote/electron-browser/remoteAuthorityResolverService.js';
import { IIntegrityService } from './services/integrity/common/integrity.js';
import { IntegrityService } from './services/integrity/electron-browser/integrityService.js';
import './electron-browser/desktop.contribution.js';
import './contrib/browserView/electron-browser/browserView.contribution.js';
import './contrib/canvases/electron-browser/editorCanvases.contribution.js';
import './contrib/update/electron-browser/update.contribution.js';

import { ITunnelService } from '../platform/tunnel/common/tunnel.js';
import { TunnelService } from './services/tunnel/electron-browser/tunnelService.js';

registerDevelopmentProject(accessor => {
	const workspace = accessor.get(IWorkspaceContextService);
	return () => workspace.getWorkspace();
});
registerSingleton(IHostService, NativeHostService, InstantiationType.Delayed);
registerSingleton(ILanguagePackStore, BrowserLanguagePackStore, InstantiationType.Delayed);
registerSingleton(IIntegrityService, IntegrityService, InstantiationType.Delayed);

registerSingleton(IElevatedFileService, ElectronElevatedFileService, InstantiationType.Delayed);

registerSingleton(ITunnelService, TunnelService, InstantiationType.Delayed);
registerSingleton(IRemoteAuthorityResolverService, RemoteAuthorityResolverService, InstantiationType.Delayed);

registerSingleton(IRemoteTunnelService, RemoteTunnelService, InstantiationType.Delayed);
import './contrib/remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import './contrib/remoteTunnel/electron-browser/mobileAccess.contribution.js';
