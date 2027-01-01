import '../platform/actions/common/actions.contribution.js';
import '../workbench/contrib/sessions/providers/remoteAgentHost/browser/cloudSandboxPorts.contribution.js';
import { registerSessionPortsView } from '../workbench/contrib/sessions/browser/sessionPorts/sessionPorts.contribution.js';
import './browser/parts/sessionsParts.js';
import './browser/parts/sessionsPartContent.registration.js';
import './contrib/providers/agentHost/browser/agentHost.contribution.js';
import '../workbench/contrib/screenshotTool/browser/screenshotTool.contribution.js';
import './contrib/splash/browser/splash.contribution.js';
import '../workbench/contrib/remote/browser/remote.contribution.js';
import '../workbench/contrib/workspace/browser/workspace.contribution.js';
import './contrib/workspace/browser/workspace.contribution.js';
import '../workbench/services/artifactCatalog/browser/artifactCatalog.contribution.js';
import '../workbench/contrib/sessions/browser/artifactAutoSave.contribution.js';
export { sessionsChatContributionIds } from './contrib/chat/browser/chat.contribution.js';
import './contrib/chatWindow/browser/chatWindow.contribution.js';
import './contrib/sessionComparison/browser/sessionComparison.contribution.js';
import './contrib/chat/browser/sharedChatInputComposer.contribution.js';
import './contrib/github/browser/github.contribution.js';
import '../workbench/contrib/accessibility/browser/accessibility.contribution.js';
import '../workbench/contrib/debug/browser/debug.service.contribution.js';
import '../workbench/services/testing/browser/testingServiceRegistration.js';
// The shared extension host's SCM bridge requires the Timeline registry in this renderer.
import '../workbench/contrib/timeline/browser/timeline.service.contribution.js';
import '../workbench/contrib/logs/common/logs.contribution.js';
import '../workbench/contrib/debug/browser/debugAdapterManager.js';
import '../workbench/contrib/terminal/terminal.all.js';
import '../workbench/browser/actions/layoutActions.js';
import './browser/layoutActions.js';
// Register this renderer's Sessions colors before Workbench theme initialization.
import '../workbench/contrib/sessions/common/theme.js';
import '../workbench/services/sessions/common/editorConfiguration.js';
import './browser/actions/devContainerActions.js';
// The composer needs text input, completion, hover and paste. Text/diff panes
// admit the complete editor on first use, including restored document tabs.
import '../editor/editor.all.js';
import '../editor/browser/services/services.contribution.js';
import '../editor/contrib/clipboard/browser/clipboard.js';
import '../editor/contrib/dropOrPasteInto/browser/copyPasteContribution.js';
import '../editor/contrib/hover/browser/hoverContribution.js';
import '../editor/contrib/links/browser/links.js';
import '../editor/contrib/suggest/browser/suggestController.js';
import { activateEditorFeatures } from '../editor/browser/editorFeatureRegistration.js';
import '../platform/uriIdentity/common/uriIdentityService.js';
import '../workbench/contrib/commands/common/commands.contribution.js';
import '../workbench/contrib/extensions/browser/extensions.contribution.js';
import '../workbench/contrib/chat/browser/aiCustomization/customizationMarketplace.contribution.js';
import '../workbench/contrib/preferences/browser/preferences.contribution.js';
import '../workbench/contrib/onboarding/browser/onboarding.contribution.js';
import './contrib/preferences/browser/sessionsKeyboardShortcuts.contribution.js';
import '../workbench/contrib/advisor/browser/advisor.contribution.js';
import '../workbench/contrib/search/browser/grep.contribution.js';
import '../workbench/contrib/authentication/browser/authentication.contribution.js';
import '../workbench/contrib/issue/browser/issue.contribution.js';
import '../workbench/contrib/language/browser/languageServers.contribution.js';
import '../workbench/contrib/format/browser/format.contribution.js';
import '../workbench/contrib/inlineChat/browser/inlineChat.contribution.js';
import '../workbench/contrib/inlayHints/browser/inlayHintsAccessibilty.js';
import '../workbench/contrib/limitIndicator/browser/limitIndicator.contribution.js';
import '../workbench/contrib/languageStatus/browser/languageStatus.contribution.js';
import '../workbench/contrib/opener/browser/opener.contribution.js';
import '../workbench/contrib/chat/browser/chat.shared.contribution.js';
import '../workbench/contrib/sessions/browser/chat/sideChatProvider.contribution.js';
import '../workbench/contrib/webview/browser/webview.contribution.js';
import '../workbench/contrib/agentsVoice/browser/agentsVoice.contribution.js';
import '../workbench/contrib/speech/browser/speech.contribution.js';
import '../workbench/contrib/accessibilitySignals/browser/accessibilitySignal.contribution.js';
import '../workbench/services/dialogs/common/dialogService.js';
import '../workbench/services/path/browser/pathService.js';
// Terminal profiles resolve execution-side configuration in either Workbench mode.
import '../workbench/services/configurationResolver/browser/configurationResolverService.js';
import '../workbench/services/dataChannel/browser/dataChannelService.js';
import '../workbench/services/policies/browser/managedSettingsUpdateService.js';
import '../workbench/services/policies/browser/policyTelemetry.contribution.js';
import '../workbench/api/browser/mainThreadDataChannels.contribution.js';
import '../workbench/api/browser/mainThreadUriOpeners.js';
import '../workbench/contrib/chat/browser/chatSessions/chatSessions.contribution.js';
import '../workbench/contrib/github/browser/githubLinkPresentation.contribution.js';
import '../workbench/contrib/comments/browser/comments.contribution.js';
import '../workbench/contrib/share/browser/share.contribution.js';
import '../workbench/contrib/github/browser/github.contribution.js';
import '../workbench/contrib/bulkEdit/browser/bulkEditService.js';
import './contrib/comments/browser/comments.contribution.js';
import { registerBulkEditView } from '../workbench/contrib/bulkEdit/browser/preview/bulkEdit.contribution.js';
import '../workbench/contrib/trace/browser/trace.contribution.js';
import { registerOutputView } from '../workbench/contrib/output/browser/output.contribution.js';
import './contrib/files/browser/files.contribution.js';
import './contrib/fileTreeView/browser/fileTreeView.contribution.js';
import './contrib/editor/browser/editor.contribution.js';
import './contrib/editor/browser/emptyFileEditor.contribution.js';
import './contrib/editor/browser/diffEditor.sessions.contribution.js';
import './contrib/changes/browser/changes.contribution.js';
import './contrib/bot/browser/bots.contribution.js';
import './contrib/meetings/browser/meetings.contribution.js';
import './contrib/codeReview/browser/codeReview.contribution.js';
import './contrib/codeReview/browser/reviewComparison.contribution.js';
import './contrib/chatDebug/browser/chatDebug.contribution.js';
import './contrib/designSystem/browser/designSystem.contribution.js';
import './contrib/canvasEditor/browser/canvasEditor.contribution.js';
import './contrib/library/browser/library.contribution.js';
import './contrib/learning/browser/learning.contribution.js';
import './contrib/assets/browser/assets.contribution.js';
import './contrib/cloud/browser/cloud.contribution.js';
import './contrib/share/browser/share.contribution.js';
import './contrib/artifact/browser/artifact.contribution.js';
import './contrib/documentControl/browser/documentControl.contribution.js';
import './contrib/docs/browser/docs.contribution.js';
import './contrib/design/browser/design.contribution.js';
import './contrib/whiteboard/browser/whiteboard.contribution.js';
import './contrib/slides/browser/slides.contribution.js';
import './contrib/sheets/browser/sheets.contribution.js';
import './contrib/data/browser/data.contribution.js';
import './contrib/motion/browser/motion.contribution.js';
import './contrib/projects/browser/projects.contribution.js';
import './contrib/customize/browser/customize.contribution.js';
import './contrib/symphony/browser/symphony.contribution.js';
import './contrib/workflows/browser/workflows.contribution.js';
import './contrib/automations/browser/automations.contribution.js';
import './contrib/sessions/browser/sessions.contribution.js';
import './contrib/titlebarBreadcrumbs/browser/titlebarBreadcrumbs.contribution.js';
import './contrib/layout/browser/layout.contribution.js';
import './contrib/agentWindow/browser/agentWindow.contribution.js';
import './contrib/agentWindow/browser/windowContributions.js';
import '../workbench/contrib/codeEditor/browser/codeEditor.contribution.js';
import '../workbench/contrib/documentEditor/browser/documentEditor.contribution.js';
import '../workbench/contrib/markdown/browser/markdown.contribution.js';
import '../workbench/contrib/snippets/browser/snippets.contribution.js';
import '../workbench/contrib/scm/browser/scm.service.contribution.js';
import '../workbench/contrib/scm/browser/quickDiff.contribution.js';
import './contrib/search/browser/search.contribution.js';
import '../workbench/contrib/mediaPreview/browser/mediaPreview.contribution.js';
import '../workbench/contrib/multiDiffEditor/browser/multiDiffEditor.contribution.js';
// Connected App tools use the same Task owner and Terminal execution services as Code.
import '../workbench/contrib/tasks/browser/task.contribution.js';
import { registerCallActions } from '../workbench/contrib/call/browser/call.contribution.js';
import { registerMemoryManagement } from '../workbench/contrib/memories/browser/memories.contribution.js';
import { SessionsViewRegistry } from './common/views.js';
import { ViewContainerLocation } from '../workbench/common/views.js';
import { Lxicon } from '../base/common/lxicons.js';
import { MenuRegistry } from '../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../platform/contextkey/common/contextkey.js';
import { localize2 } from '../nls.js';
import { Menus } from '../workbench/contrib/sessions/browser/menus.js';
import { IsNewChatSessionContext } from '../workbench/contrib/sessions/common/contextkeys.js';
import { AgentWindowModeContext, ChatNavigationSelectedContext, CodeConversationPageContext } from '../workbench/contrib/sessions/common/sessionContextKeys.js';
import { CUSTOMIZE_SIDEBAR_COMMAND_ID } from './common/sessionCommands.js';
import { InstantiationType, registerSingleton } from '../platform/instantiation/common/extensions.js';
import { SessionsWorkspaceFolderLabelService } from '../workbench/contrib/sessions/browser/sessionsWorkspaceFolderLabelService.js';
import { IWorkspaceFolderLabelService } from '../workbench/services/workspaces/common/workspaceFolderLabelService.js';
import { IWebWorkerService } from '../platform/webWorker/browser/webWorkerService.js';
import { WebWorkerService } from '../platform/webWorker/browser/webWorkerServiceImpl.js';

// Sessions has its own renderer entry and cannot rely on Code's shared editor service registrations.
registerSingleton(IWebWorkerService, WebWorkerService, InstantiationType.Delayed);
registerSingleton(IWorkspaceFolderLabelService, SessionsWorkspaceFolderLabelService, InstantiationType.Delayed);

for (const [title, when, page] of [
	[localize2({ bundle: 'ash', key: 'sessions.activity.newChat' }, 'New Chat'), ContextKeyExpr.notEquals(AgentWindowModeContext.key, 'code'), ChatNavigationSelectedContext],
	[localize2({ bundle: 'ash', key: 'sessions.activity.newSession' }, 'New Session'), AgentWindowModeContext.isEqualTo('code'), CodeConversationPageContext],
] as const) {
	MenuRegistry.appendMenuItem(Menus.ActivityBar, {
		command: {
			id: 'sessions.newSession', title, icon: Lxicon.addLarge,
			toggled: ContextKeyExpr.and(page.isEqualTo(true), IsNewChatSessionContext.isEqualTo(true)),
		},
		group: 'navigation', order: 10,
		when,
	});
}

MenuRegistry.appendMenuItem(Menus.ActivityBar, {
	command: { id: CUSTOMIZE_SIDEBAR_COMMAND_ID, title: localize2('sessions.activity.more', 'More'), icon: Lxicon.ellipsisLarge },
	group: 'navigation', order: 100,
});

activateEditorFeatures();

registerOutputView(SessionsViewRegistry, ViewContainerLocation.AuxiliaryBar);
registerSessionPortsView(SessionsViewRegistry);
registerBulkEditView(SessionsViewRegistry, ViewContainerLocation.AuxiliaryBar);

registerCallActions();
registerMemoryManagement();
