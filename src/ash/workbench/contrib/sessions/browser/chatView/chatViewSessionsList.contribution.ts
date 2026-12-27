import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { SessionsWindowChats, SessionsWindowChatsContribution } from '../views/sessionsWindowChats.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { SessionsWindowScopeController } from '../views/sessionsWindowScopeController.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ISessionsListModelService, SessionsListModelService } from '../sessionsListModelService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { ISessionGroupsService, SessionGroupsService } from '../sessionGroupsService.js';
import { IAgentSessionsService } from '../../../chat/browser/agentSessions/agentSessionsService.js';
import { ChatHistoryModel } from './chatHistoryModel.js';

class EditorSessionsListModelService extends SessionsListModelService {
	override readonly windowScope: SessionsWindowScopeController;
	constructor(@IStorageService storage: IStorageService, @IWorkspaceContextService workspace: IWorkspaceContextService) {
		super(storage);
		this.windowScope = new SessionsWindowScopeController(workspace, new SessionsWindowChats(storage));
	}
}

registerSingleton(ISessionSectionOrderService, SessionSectionOrderService, InstantiationType.Delayed);
registerSingleton(ISessionGroupsService, SessionGroupsService, InstantiationType.Delayed);
registerSingleton(ISessionsListModelService, EditorSessionsListModelService, InstantiationType.Delayed);
registerSingleton(IAgentSessionsService, ChatHistoryModel, InstantiationType.Delayed);

registerWorkbenchContribution2('workbench.contrib.sessionsWindowChats', SessionsWindowChatsContribution, WorkbenchPhase.BlockRestore);
