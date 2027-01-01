import { OpenAgentsWindowSystemWideKeybindingTip } from './contrib/openAgentsWindow/electron-browser/openAgentsWindowKeybindingTip.js';
import { SessionsApplicationBadge } from './contrib/sessions/electron-browser/sessionsApplicationBadge.js';
import { WorktreeCreatedTaskDispatcher } from './contrib/chat/browser/worktreeCreatedTaskDispatcher.js';
import { SessionsWindowNotifier } from './contrib/sessions/browser/sessionsWindowNotifier.js';

import './contrib/sessions/electron-browser/sessions.contribution.js';
import '../workbench/contrib/remoteTunnel/electron-browser/mobileAccess.contribution.js';
import '../workbench/contrib/screenshotTool/electron-browser/screenshotTool.contribution.js';
import '../workbench/contrib/debug/electron-browser/extensionHostDebugService.js';
import { registerDevelopmentProject } from '../workbench/contrib/extensions/electron-browser/developmentProject.contribution.js';
import { ISessionsWorkspaceContextService } from '../workbench/contrib/sessions/browser/workspaceFolderManagement.js';
import './contrib/projects/electron-browser/projectMaterialFiles.contribution.js';
import '../platform/cloud/electron-browser/electronCloudHostService.js';
import './contrib/cloud/electron-browser/device.contribution.js';
import './contrib/preferences/electron-browser/worktreeSettings.contribution.js';
import './contrib/preferences/electron-browser/deviceStorageSettings.contribution.js';
import '../workbench/contrib/splash/electron-browser/nativeSplashStorageService.js';
import '../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHost.contribution.js';
import '../workbench/services/imageEditor/electron-browser/nativeImageEditorService.js';
import './contrib/agentsLauncher/electron-browser/agentsLauncher.contribution.js';
import '../workbench/contrib/modernUI/electron-browser/frostedGlass.contribution.js';
import { WindowMaterialContribution } from '../workbench/contrib/modernUI/electron-browser/windowMaterial.contribution.js';
import { SessionsConfiguration } from '../workbench/services/sessions/common/configuration.js';
import '../workbench/contrib/relauncher/browser/relauncher.contribution.js';
import { ElectronElevatedFileService } from '../workbench/services/files/electron-browser/elevatedFileService.js';
import { IElevatedFileService } from '../workbench/services/files/common/elevatedFileService.js';
import { localize2 } from '../nls.js';
import { ReloadWindowAction } from '../workbench/browser/actions/windowActions.js';
import '../workbench/electron-browser/desktop.contribution.js';
import '../workbench/contrib/browserView/electron-browser/browserView.contribution.js';
import './contrib/editor/electron-browser/browserEmptyState.contribution.js';
import './contrib/canvases/electron-browser/sessionCanvases.contribution.js';
import '../workbench/services/browserView/electron-browser/playwrightWorkbenchService.js';
import './contrib/browserView/browser/sessionBrowserView.contribution.js';
import { McpChatSessions } from '../workbench/contrib/chat/browser/chatSessions/mcpChatSessions.js';
import { registerChatWorkspace } from './contrib/chat/electron-browser/chatWorkspace.contribution.js';
export { sessionsChatContributionIds } from './sessions.common.main.js';
import '../platform/update/common/update.config.contribution.js';
import '../workbench/services/update/electron-browser/updateService.js';
import '../workbench/contrib/update/electron-browser/update.contribution.js';
import '../workbench/contrib/chat/electron-browser/actions/voiceChatActions.js';
import { registerChatDeveloperActions } from '../workbench/contrib/chat/electron-browser/actions/chatDeveloperActions.js';
import { AgentsWindowInvitationContribution } from '../workbench/contrib/chat/electron-browser/agentSessions/agentsWindowInvitation.js';
import '../workbench/contrib/chat/electron-browser/chatScreenshot.contribution.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../workbench/common/contributions.js';
import { IInstantiationService } from '../platform/instantiation/common/instantiation.js';
import '../workbench/contrib/terminal/electron-browser/terminal.contribution.js';
import '../workbench/contrib/terminalContrib/chat/browser/terminal.chat.contribution.js';
import '../workbench/services/clipboard/electron-browser/clipboardService.js';
import '../workbench/services/menubar/electron-browser/menubarService.js';
import '../workbench/services/process/electron-browser/processService.js';
import '../workbench/contrib/processExplorer/electron-browser/processExplorer.contribution.js';
import '../workbench/contrib/performance/browser/performance.contribution.js';
import './browser/parts/menubar.contribution.js';
import './contrib/openAgentsWindow/electron-browser/openAgentsWindowKeybindingTip.js';
import { registerOpenAgentsWindowCommand } from './contrib/openAgentsWindow/electron-browser/openAgentsWindowCommand.js';
import { OpenAshWindowAction, OpenSessionInAshAction } from './electron-browser/actions/ashActions.js';
import { MenuRegistry, registerAction2 } from '../platform/actions/common/actions.js';
import { Menus } from '../workbench/contrib/sessions/browser/menus.js';
import { WorktreeCleanupAction } from './contrib/sessions/browser/worktreeCleanupAction.js';
import { IHostService } from '../workbench/services/host/browser/host.js';
import { NativeHostService } from '../workbench/services/host/electron-browser/nativeHostService.js';
import { ILanguagePackStore } from '../platform/languagePacks/common/languagePackStore.js';
import { BrowserLanguagePackStore } from '../platform/languagePacks/browser/languagePackStore.js';
import { StillProcessingService } from '../platform/media/browser/stillProcessingService.js';
import { IStillProcessingService } from '../platform/media/common/stillProcessing.js';
import { IMotionExportService } from './contrib/motion/common/motionRender.js';
import { NativeMotionExportService } from './contrib/motion/electron-browser/nativeMotionExportService.js';
import { InstantiationType, registerSingleton } from '../platform/instantiation/common/extensions.js';
import { IRemoteAuthorityResolverService } from '../platform/remote/common/remoteAuthorityResolver.js';
import { RemoteAuthorityResolverService } from '../platform/remote/electron-browser/remoteAuthorityResolverService.js';

registerSingleton(IStillProcessingService, StillProcessingService, InstantiationType.Delayed);
registerSingleton(IMotionExportService, NativeMotionExportService, InstantiationType.Delayed);
registerSingleton(IHostService, NativeHostService, InstantiationType.Delayed);
registerSingleton(ILanguagePackStore, BrowserLanguagePackStore, InstantiationType.Delayed);
registerSingleton(IRemoteAuthorityResolverService, RemoteAuthorityResolverService, InstantiationType.Delayed);

registerWorkbenchContribution(WindowMaterialContribution.ID, WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(WindowMaterialContribution, SessionsConfiguration.sidebarMica));

registerWorkbenchContribution(WorktreeCreatedTaskDispatcher.ID, WorkbenchPhase.AfterRestored,
	accessor => accessor.get(IInstantiationService).createInstance(WorktreeCreatedTaskDispatcher));

export const windowContributionIds = [
	WorktreeCreatedTaskDispatcher.ID,
	WindowMaterialContribution.ID,
	SessionsApplicationBadge.ID,
	SessionsWindowNotifier.ID,
	'workbench.contrib.nativeWindow',
	OpenAgentsWindowSystemWideKeybindingTip.ID,
];

export const chatContributionIds = [...registerChatWorkspace(), McpChatSessions.ID];
registerWorkbenchContribution(McpChatSessions.ID, WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(McpChatSessions));

// The selected conversation has its own workspace and directory IDs. Keep
// development bound to the host folder that was opened by the launching IDE.
registerDevelopmentProject(accessor => {
	const workspace = accessor.get(ISessionsWorkspaceContextService);
	return () => workspace.getHostWorkspace();
});
registerChatDeveloperActions();
registerOpenAgentsWindowCommand();
registerAction2(OpenAshWindowAction);
registerAction2(OpenSessionInAshAction);
registerAction2(ReloadWindowAction);
registerAction2(WorktreeCleanupAction);
registerWorkbenchContribution(AgentsWindowInvitationContribution.ID, WorkbenchPhase.BlockStartup, accessor => accessor.get(IInstantiationService).createInstance(AgentsWindowInvitationContribution));

MenuRegistry.appendMenuItem(Menus.MenubarFileMenu, {
	command: { id: 'workbench.action.closeWindow', title: localize2({ bundle: 'ash', key: 'workbench.closeWindow' }, 'Close Window') },
	group: '6_close',
	order: 5,
});

registerSingleton(IElevatedFileService, ElectronElevatedFileService, InstantiationType.Delayed);
