import { AppToolsHost } from '../../appTools/browser/appToolsHost.js';
import { AppServerAppToolsHost } from '../../../services/appTools/browser/appServerAppToolsHost.js';
import { IUpdateService } from '../../../../platform/update/common/updateService.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IWindowContributions, type IConversationHost, type RestoreToolTabs } from '../../../browser/windowContributions.js';
import type { IWorkbenchOptions, IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { registerConversationCommands } from '../../artifact/browser/artifactConversationActions.js';
import { registerPreferences } from '../../preferences/browser/registerPreferences.js';
import { ConversationScenes } from '../../mods/browser/conversationScenes.js';
import { IModSurfaceService } from '../../../../workbench/services/extensions/browser/modSurface.js';
import { IChatQuestionPreviews } from '../../../../workbench/contrib/chat/browser/widget/chatContentParts/chatQuestionPreview.js';
import { IChatThemePreview } from '../../../../workbench/contrib/chat/browser/widget/chatContentParts/chatMarkdownContentPart.js';
import { registerSessionsChatWindows } from '../../chatWindow/browser/chatWindow.contribution.js';
import { registerConversationNavigation } from '../../sessions/browser/conversationNavigation.js';
import { createSessionsEditorEmptyState, registerAddFileAsContextAction } from '../../editor/browser/editor.contribution.js';
import { IAgentSessionActionsService } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { SessionActionsService } from '../../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import { IChatListCatalog } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { SessionComparisonControls } from '../../chat/browser/agentHostDelegation.js';
import { IAppServerApi as AppServerApiId } from '../../../../platform/agentHost/common/appServerApi.js';
import { registerSessionSelectionActions } from '../../../../workbench/contrib/sessions/browser/sessionsActions.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { registerSessionsNavigation } from '../../sessions/browser/views/sessionsView.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { NativeChatPaneFactory } from '../../chat/browser/nativeChatPaneFactory.js';
import { registerBrowserTabActions } from '../../editor/browser/addTabActions.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { AgentWindowService } from './agentWindowService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { SessionsAccountMenu } from '../../accounts/browser/sessionsAccountMenu.js';
import { SubscriptionLogout } from '../../accounts/browser/subscriptionLogout.js';
import { IAgentWindowService, type AgentWindowMode } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { openLinkedArtifactCommand } from '../../artifact/common/artifactWorkspace.js';
import { IArtifactPinService } from '../../artifact/browser/artifactPinService.js';
import { registerSessionsTerminalContribution } from '../../terminal/browser/sessionsTerminalContribution.js';
import { restoreLegacyCodeBrowserEditors } from '../../browserView/browser/sessionBrowserView.js';
import { registerSideChatAction } from '../../chat/browser/sideChatActions.js';
import type { SessionsGridContentOptions } from '../../../../workbench/contrib/sessions/browser/parts/sessionsGridContent.js';

class WindowContributions implements IWindowContributions {
	readonly registerViews = registerSessionsNavigation;
	readonly createEmptyState = createSessionsEditorEmptyState;

	registerSessionActions(services: InstantiationService): void {
		services.registerSingleton(IAgentSessionActionsService, () => services.createInstance(SessionActionsService, services.get(IChatListCatalog)));
	}

	registerShell(services: InstantiationService, lifetime: DisposableStore, container: HTMLElement, layout: IAgentWorkbenchLayoutService, adjustContentWidth: () => void, openExtensions: IWorkbenchOptions['openIdeExtensions']) {
		const preferences = registerPreferences(services, lifetime, container, layout, adjustContentWidth, openExtensions);
		lifetime.add(services.createInstance(SubscriptionLogout));
		return preferences;
	}

	registerSidebar(services: InstantiationService, lifetime: DisposableStore, showContextMenu: (event: MouseEvent | KeyboardEvent) => void): void {
		const menu = services.createInstance(SessionsAccountMenu);
		lifetime.add(menu.registerActionViewItem(services.get(IActionViewItemService), showContextMenu));
	}

	createPanes(services: InstantiationService, lifetime: DisposableStore, createNewSession: () => void): Pick<SessionsGridContentOptions, 'createChatPane' | 'createComparisonControls'> {
		const nativeChat = lifetime.add(services.createInstance(NativeChatPaneFactory));
		return {
			createComparisonControls: container => services.createInstance(SessionComparisonControls, container),
			createChatPane: (container, panelId, selection) => nativeChat.createPane(container, panelId, selection, createNewSession),
		};
	}

	registerConversation(services: InstantiationService, lifetime: DisposableStore, primaryProviderId: string, host: IConversationHost): void {
		const scenes = lifetime.add(services.createInstance(ConversationScenes));
		services.registerInstance(IChatThemePreview, scenes);
		services.registerInstance(IChatQuestionPreviews, new Map([['mods.theme', scenes.renderThemeOption.bind(scenes)]]));
		services.registerInstance(IModSurfaceService, scenes);
		registerConversationCommands(services, lifetime, host);
		lifetime.add(registerSessionsChatWindows(services, host.sessionsPart.content, host.sessionsPart.domNode.ownerDocument));
		registerConversationNavigation(services, lifetime, primaryProviderId, host);
	}

	openLinkedArtifact(services: InstantiationService, resource: string): Promise<boolean> {
		return services.get(ICommandService).executeCommand<boolean>(openLinkedArtifactCommand, resource);
	}

	registerAgentWindow(services: InstantiationService, initialMode: AgentWindowMode | undefined): void {
		if (!services.has(IAgentWindowService)) {
			services.registerSingleton(IAgentWindowService, () => services.createInstance(AgentWindowService, initialMode));
		}
	}

	registerEditorActions(services: InstantiationService, lifetime: DisposableStore, editor: EditorParts, browsers: IBrowserViewWorkbenchService | undefined, host: IConversationHost, options: IWorkbenchOptions): RestoreToolTabs {
		if (options.appToolsClient) {
			const tools = services.createInstance(AppToolsHost, options.container.ownerDocument, options.nativeHostApi ? services.get(IUpdateService) : undefined);
			lifetime.add(new AppServerAppToolsHost(options.appToolsClient, tools));
		}
		const contextKeys = services.get(IContextKeyService);
		if (browsers) lifetime.add(registerBrowserTabActions(services, editor, browsers));
		services.get(IArtifactPinService);
		lifetime.add(registerSessionSelectionActions(host.sessionsView, contextKeys, host.layoutService, host.sessionsPart.content.hasDesktopChatSource));
		lifetime.add(registerSideChatAction(editor, contextKeys));
		lifetime.add(registerAddFileAsContextAction(host.sessionsPart.content));
		const terminal = lifetime.add(registerSessionsTerminalContribution(host.layoutService, contextKeys, editor));
		return async workspaceReady => {
			if (browsers) await restoreLegacyCodeBrowserEditors(editor, services.get(IStorageService));
			if (services.get(AppServerApiId).isAvailable && !lifetime.isDisposed) {
				await services.invokeFunction(terminal.startRestoringTabs, workspaceReady);
			}
		};
	}
}

registerSingleton(IWindowContributions, WindowContributions, InstantiationType.Delayed);
