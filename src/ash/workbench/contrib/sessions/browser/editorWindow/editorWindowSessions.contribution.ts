import { constObservable } from '../../../../../base/common/observable.js';
import { registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType } from '../../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IAgentsChatPartFrame } from '../../../../browser/parts/chat/chatHostPart.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import '../../../../services/artifactCatalog/browser/artifactCatalog.contribution.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ISessionHost, ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import '../../../../services/sessions/common/configuration.js';
import '../../../../services/sessions/common/editorConfiguration.js';
import { ISessionPortsService } from '../../../../services/sessions/common/sessionPorts.js';
import { ForkConversationAction } from '../../../chat/browser/actions/chatForkActions.js';
import { IAgentSessionActionsService, IAgentSessionsService } from '../../../chat/browser/agentSessions/agentSessionsService.js';
import { registerChatSessionsActions } from '../../../chat/browser/chatSessions/chatSessions.contribution.js';
import '../../../chatWindow/browser/chatWindow.contribution.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import type { ISessionsProvider } from '../../common/sessionsProvider.js';
import '../../common/theme.js';
import { AgentsChatPartService, IAgentsChatPartService } from '../agentsView/agentsChatPart.js';
import { registerAgentsChatPart } from '../agentsView/agentsChatPartContribution.js';
import { AgentsChatPartFrame } from '../agentsView/agentsChatPartFrame.js';
import { EditorWindowMainSessionHost } from '../agentsView/editorWindowMainSessionHost.js';
import { EditorWindowSessionsListModelService } from '../agentsView/editorWindowSessionsList.js';
import { EditorWindowSessionsNavigationHost } from '../agentsView/editorWindowSessionsNavigationHost.js';
import '../artifactAutoSave.contribution.js';
import { ChatHistoryModel } from '../chatView/chatHistoryModel.js';
import { SessionActionsService } from '../sessionActionsService.js';
import { ISessionDraftsService, SessionDraftsService } from '../sessionDraftsService.js';
import { ISessionGroupsService, SessionGroupsService } from '../sessionGroupsService.js';
import { SessionHostService } from '../sessionHostService.js';
import { FocusedChatSessionPortsService } from '../sessionPorts/sessionPortsService.js';
import '../sessionsActions.contribution.js';
import '../sessionsCoreServices.registration.js';
import { ISessionsListModelService } from '../sessionsListModelService.js';
import { SessionsManagementService } from '../sessionsManagementService.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { SessionsWindowChatsContribution } from '../views/sessionsWindowChats.js';
import { getEditorWindowComposerTarget } from './editorWindowComposerFolders.js';
import { EditorWindowSessionsPresenterService, IEditorWindowSessionsPresenterService } from './editorWindowSessionsPresenter.js';
import { registerEditorWindowSessionsSingleton } from './editorWindowSessionsServices.js';

class EditorWindowSessionsManagementService extends SessionsManagementService {
	constructor(
		@ISessionsProvidersService providers: ISessionsProvidersService,
		@IInstantiationService services: IInstantiationService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IEditorService private readonly editors: IEditorService,
	) {
		super(LOCAL_AGENT_HOST_PROVIDER_ID, providers, undefined, undefined, undefined, undefined, undefined, undefined, services);
	}

	protected override getComposerWorkspace(provider: ISessionsProvider) {
		const current = provider.currentWorkspace();
		// Narrow only the draft. The provider still owns every folder and authority of the window.
		return provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && current.type === 'multiple'
			? getEditorWindowComposerTarget(this.workspace, this.editors) ?? current
			: current;
	}
}

registerEditorWindowSessionsSingleton(ISessionsManagementService, EditorWindowSessionsManagementService);
registerEditorWindowSessionsSingleton(ISessionPortsService, FocusedChatSessionPortsService);
registerEditorWindowSessionsSingleton(ISessionHostService, SessionHostService);
// Hosts are compared by identity when resolving a window or the focused editor.
registerEditorWindowSessionsSingleton(ISessionHost, EditorWindowMainSessionHost, InstantiationType.Eager);
registerEditorWindowSessionsSingleton(ISessionDraftsService, new SyncDescriptor(SessionDraftsService, [undefined, constObservable(false)], true));
registerEditorWindowSessionsSingleton(ISessionSectionOrderService, SessionSectionOrderService);
registerEditorWindowSessionsSingleton(ISessionGroupsService, SessionGroupsService);
registerEditorWindowSessionsSingleton(ISessionsListModelService, EditorWindowSessionsListModelService);
registerEditorWindowSessionsSingleton(IAgentSessionsService, ChatHistoryModel);
registerEditorWindowSessionsSingleton(IAgentSessionActionsService, new SyncDescriptor(SessionActionsService, [undefined], true));
registerEditorWindowSessionsSingleton(IEditorWindowSessionsPresenterService, EditorWindowSessionsPresenterService);
registerEditorWindowSessionsSingleton(IChatSessionNavigationService, EditorWindowSessionsNavigationHost);
registerEditorWindowSessionsSingleton(IAgentsChatPartFrame, AgentsChatPartFrame);
registerEditorWindowSessionsSingleton(IAgentsChatPartService, AgentsChatPartService);

registerWorkbenchContribution2('workbench.contrib.sessionsWindowChats', SessionsWindowChatsContribution, WorkbenchPhase.BlockRestore);
registerAgentsChatPart();
registerAction2(ForkConversationAction);
registerChatSessionsActions();
